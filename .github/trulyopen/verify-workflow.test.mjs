import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  MAX_AUDIT_ROUNDS,
  MIN_AUDIT_ROUNDS,
  validatePromptDocs,
  validateRoundWorkflowText,
  validateWorkflowText,
} from "./verify-workflow.mjs";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const releasePath =
  process.env.TRULYOPEN_WORKFLOW_FILE ||
  [
    NodePath.join(here, "trulyopen-release.yml"),
    NodePath.resolve(here, "../workflows/trulyopen-release.yml"),
    NodePath.resolve(here, "../../.github/workflows/trulyopen-release.yml"),
  ].find((candidate) => NodeFS.existsSync(candidate));
if (!releasePath) throw new Error("could not locate trulyopen-release.yml");
const roundPath =
  process.env.TRULYOPEN_ROUND_WORKFLOW_FILE ||
  [
    NodePath.join(here, "trulyopen-audit-round.yml"),
    NodePath.join(NodePath.dirname(releasePath), "trulyopen-audit-round.yml"),
    NodePath.join(here, "trulyopen-audit-round.yml"),
    NodePath.resolve(here, "../workflows/trulyopen-audit-round.yml"),
    NodePath.resolve(here, "../../.github/workflows/trulyopen-audit-round.yml"),
  ].find((candidate) => NodeFS.existsSync(candidate));
if (!roundPath) throw new Error("could not locate trulyopen-audit-round.yml");

const baseWorkflow = NodeFS.readFileSync(releasePath, "utf8");
const baseRoundWorkflow = NodeFS.readFileSync(roundPath, "utf8");

const mutate = (oldText, newText, source = baseWorkflow) => {
  NodeAssert.ok(source.includes(oldText), `mutation source not found: ${oldText.slice(0, 80)}`);
  return source.replace(oldText, newText);
};
const errorsFor = (releaseText = baseWorkflow, roundText = baseRoundWorkflow) =>
  validateWorkflowText(releaseText, roundText);
const expectError = (releaseText, needle, roundText = baseRoundWorkflow) => {
  const errors = errorsFor(releaseText, roundText);
  NodeAssert.ok(
    errors.some((error) => error.includes(needle)),
    `expected an error containing ${JSON.stringify(needle)}, got:\n${errors.join("\n")}`,
  );
};
const expectRoundError = (roundText, needle) => {
  const errors = validateRoundWorkflowText(roundText);
  NodeAssert.ok(
    errors.some((error) => error.includes(needle)),
    `expected a round error containing ${JSON.stringify(needle)}, got:\n${errors.join("\n")}`,
  );
};

NodeTest.test("real top-level and reusable round workflows pass all static invariants", () => {
  NodeAssert.deepEqual(validateWorkflowText(baseWorkflow, baseRoundWorkflow), []);
  NodeAssert.deepEqual(validateRoundWorkflowText(baseRoundWorkflow), []);
  const roundJobs = baseWorkflow.match(/^  audit_round_\d+:\s*$/gm) ?? [];
  NodeAssert.equal(roundJobs.length, MAX_AUDIT_ROUNDS);
  NodeAssert.ok(MIN_AUDIT_ROUNDS >= 5);
  NodeAssert.equal(/^      - id: r\d+_/m.test(baseWorkflow), false);
  expectError(
    mutate("run-name: TrulyOpen release ${{ inputs.upstream_tag || 'latest' }}\n", ""),
    "workflow run-name must expose upstream tag",
  );
  NodeAssert.ok(
    baseWorkflow.length < 486906,
    "top-level workflow must shrink below the old inline size",
  );
  NodeAssert.ok(
    baseWorkflow.length + baseRoundWorkflow.length < 486906,
    "split workflow files must stay smaller than the old single workflow",
  );
});

NodeTest.test("manual nightly releases are supported as prereleases", () => {
  expectError(
    mutate(
      "            nightly_re='^v[0-9]+\\.[0-9]+\\.[0-9]+-nightly\\.[0-9]{8}\\.[0-9]+$'\n",
      "",
    ),
    "resolve must allow manual nightly upstream tags",
  );
  expectError(
    mutate(
      '[[ "$UPSTREAM_TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+(-nightly\\.[0-9]{8}\\.[0-9]+)?$ ]] || fail "Invalid upstream tag."',
      '[[ "$UPSTREAM_TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]] || fail "Invalid upstream tag."',
    ),
    "resume must validate nightly upstream tags",
  );
  expectError(
    mutate(
      '[[ "$UPSTREAM_TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+(-nightly\\.[0-9]{8}\\.[0-9]+)?$ ]] || fail "Invalid upstream tag input."',
      '[[ "$UPSTREAM_TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]] || fail "Invalid upstream tag input."',
    ),
    "finalize_audit must validate nightly upstream tags",
  );
  expectError(
    mutate('"T3 Code Nightly"', '"T3 Code"'),
    "publish must mark nightly releases as prereleases",
  );
});

NodeTest.test("fewer than 5 rounds, a low target, or an uncapped maximum cannot pass", () => {
  expectError(
    mutate('        default: "5"', '        default: "4"'),
    'audit_rounds input must default to "5"',
  );
  expectError(
    mutate("(( audit_rounds < 5 ))", "(( audit_rounds < 4 ))"),
    "audit_rounds validation must reject values below 5",
  );
  expectError(
    mutate(
      "if (( audit_max_rounds > 15 )); then audit_max_rounds=15; fi",
      "if (( audit_max_rounds > 5 )); then audit_max_rounds=5; fi",
    ),
    "resolve must cap audit_max_rounds at 15",
  );
  expectError(
    mutate("  audit_round_5:\n", "  disabled_audit_round_5:\n"),
    "audit round job audit_round_5 is missing",
  );
});

NodeTest.test("fifteen independent RoundJobs form a fail-closed continue chain", () => {
  expectError(
    mutate(
      "      needs.audit_context.outputs.continue == 'true' &&\n      fromJSON(needs.audit_context.outputs.resume_from_round) == 0",
      "      fromJSON(needs.audit_context.outputs.resume_from_round) == 0",
    ),
    "audit_round_1 must require audit_context success and continue",
  );
  expectError(
    mutate(
      "      fromJSON(needs.audit_context.outputs.resume_from_round) == 0\n    uses:",
      "      fromJSON(needs.audit_context.outputs.resume_from_round) == 1\n    uses:",
    ),
    "audit_round_1 must require resume_from_round to be zero",
  );
  expectError(
    mutate(
      "      (\n        fromJSON(needs.audit_context.outputs.resume_from_round) == 5 ||\n        (needs.audit_round_5.result == 'success' && needs.audit_round_5.outputs.continue == 'true')\n      )",
      "      (\n        fromJSON(needs.audit_context.outputs.resume_from_round) == 5\n      )",
    ),
    "audit_round_6 must continue from a resumed round or the previous successful round",
  );
  expectError(
    mutate(
      "    needs: [resolve, audit_context, audit_round_5]",
      "    needs: [resolve, audit_context]",
    ),
    "audit_round_6 must depend on the previous round",
  );
  expectError(
    mutate(
      "      fromJSON(needs.audit_context.outputs.resume_from_round) < 6 &&",
      "      fromJSON(needs.audit_context.outputs.resume_from_round) < 7 &&",
    ),
    "audit_round_6 must use resume_from_round gating",
  );
  expectError(
    mutate(
      "      previous_head_sha: ${{ fromJSON(needs.audit_context.outputs.resume_from_round) == 5 && needs.audit_context.outputs.resume_head_sha || needs.audit_round_5.outputs.head_sha }}",
      "      previous_head_sha: ${{ needs.audit_context.outputs.resume_head_sha }}",
    ),
    "audit_round_6 must choose resume or previous-round head SHA",
  );
  expectError(
    mutate(
      "      allow_historical_automation: ${{ needs.audit_context.outputs.resume_run_id != '' && fromJSON(needs.audit_context.outputs.resume_from_round) == 5 && 'true' || 'false' }}",
      "      allow_historical_automation: true",
    ),
    "audit_round_6 must allow historical automation only for the resumed predecessor state",
  );
  expectError(
    mutate(
      "      previous_state_artifact: trulyopen-state-after-round-5",
      "      previous_state_artifact: trulyopen-state-after-round-4",
    ),
    "audit_round_6 must use the previous round state artifact",
  );
  expectError(
    mutate(
      "    uses: ./.github/workflows/trulyopen-audit-round.yml\n    permissions:\n      actions: read\n      contents: read\n    with:\n      round: 1",
      "    uses: ./.github/workflows/other.yml\n    permissions:\n      actions: read\n      contents: read\n    with:\n      round: 1",
    ),
    "audit_round_1 must call the reusable audit round workflow",
  );
  expectError(
    mutate(
      "    uses: ./.github/workflows/trulyopen-audit-round.yml\n    permissions:\n      actions: read\n      contents: read\n    with:\n      round: 1",
      "    uses: ./.github/workflows/trulyopen-audit-round.yml\n    permissions:\n      actions: read\n      contents: write\n    with:\n      round: 1",
    ),
    "audit_round_1 must have minimal permissions",
  );
  expectError(
    baseWorkflow.replace(
      "    secrets:\n      TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
      "    secrets: inherit",
    ),
    "audit_round_1 must map TRULYOPEN_AGENT_API_KEY explicitly",
  );
  expectError(
    baseWorkflow.replace(
      "    secrets:\n      TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
      "    secrets: inherit",
    ),
    "audit_round_1 must not use secrets: inherit",
  );
});

NodeTest.test(
  "reusable RoundJob inputs, outputs, permissions, secrets and timeouts are locked",
  () => {
    expectRoundError(
      mutate("      previous_state_artifact:\n", "      other_state:\n", baseRoundWorkflow),
      "audit round workflow input previous_state_artifact is missing",
    );
    expectRoundError(
      mutate(
        '      head_sha:\n        description: "Candidate HEAD SHA after the round"\n        value: ${{ jobs.round.outputs.head_sha }}\n',
        "",
        baseRoundWorkflow,
      ),
      "audit round workflow output head_sha is missing",
    );
    expectRoundError(
      mutate("    timeout-minutes: 360", "    timeout-minutes: 420", baseRoundWorkflow),
      "audit round job timeout must not exceed the 360-minute GitHub-hosted job cap",
    );
    expectRoundError(
      mutate(
        "    permissions:\n      actions: read\n      contents: read\n    outputs:",
        "    permissions:\n      actions: read\n      contents: write\n    outputs:",
        baseRoundWorkflow,
      ),
      "audit round job must have actions: read and contents: read only",
    );
    expectRoundError(
      mutate(
        "on:\n  workflow_call:",
        "on:\n  workflow_dispatch:\n  workflow_call:",
        baseRoundWorkflow,
      ),
      "audit round workflow must only be triggered by workflow_call",
    );
    expectRoundError(
      mutate("env:\n  UPSTREAM_REPOSITORY: pingdotgg/t3code\n\n", "", baseRoundWorkflow),
      "audit round workflow must define UPSTREAM_REPOSITORY for upstream fetches",
    );
    expectRoundError(
      mutate(
        "    secrets:\n      TRULYOPEN_AGENT_API_KEY:\n        required: true\n    outputs:",
        "    secrets:\n      TRULYOPEN_AGENT_API_KEY:\n        required: true\n      EXTRA:\n        required: false\n    outputs:",
        baseRoundWorkflow,
      ),
      "audit round workflow must declare only TRULYOPEN_AGENT_API_KEY secret",
    );
    expectRoundError(
      mutate(
        '      continue:\n        description: "Whether the next audit round should run"\n        value: ${{ jobs.round.outputs.continue }}',
        '      disabled_continue:\n        description: "Whether the next audit round should run"\n        value: ${{ jobs.round.outputs.continue }}',
        baseRoundWorkflow,
      ),
      "audit round workflow output continue is missing",
    );
  },
);

NodeTest.test(
  "reusable RoundJob steps enforce state validation, permissions and secret isolation",
  () => {
    const mutateRound = (oldText, newText) => mutate(oldText, newText, baseRoundWorkflow);
    expectRoundError(
      mutateRound(
        'node "$AUTOMATION_DIR/audit-gate.mjs" validate-state --state "$STATE_IN/loop-state.json"',
        'true --state "$STATE_IN/loop-state.json"',
      ),
      "audit round validate_state is missing validate-state",
    );
    expectRoundError(
      mutateRound("--fail-on-removed true\n", ""),
      "audit round validate_state is missing --fail-on-removed true",
    );
    expectRoundError(
      mutateRound('find "$STATE_IN" -type l', "true"),
      "audit round validate_state must reject symlinks in the state artifact",
    );
    expectRoundError(
      mutateRound(
        "expected_entries=$'audit-report\\ncandidate.bundle\\nloop-state.json\\nmetadata.json'",
        "expected_entries=''",
      ),
      "audit round validate_state must require exact top-level state entries",
    );
    expectRoundError(
      mutateRound('git bundle list-heads "${STATE_IN}/candidate.bundle"', "true"),
      "audit round must verify candidate bundle head",
    );
    expectRoundError(
      mutateRound(
        "if: steps.validate.outputs.issues_found == 'true'\n        shell: bash\n        timeout-minutes: 130",
        "if: true\n        shell: bash\n        timeout-minutes: 130",
      ),
      "audit round repair must only run when issues are found",
    );
    expectRoundError(
      mutateRound(
        "      - id: verify\n        name: Verify round ${{ inputs.round }} candidate (clean environment, no secret)\n        shell: bash",
        "      - id: verify\n        name: Verify round ${{ inputs.round }} candidate (clean environment, no secret)\n        if: steps.validate.outputs.issues_found == 'true'\n        shell: bash",
      ),
      "audit round verify step must run every round, including clean rounds",
    );
    expectRoundError(
      mutateRound("timeout --kill-after=30 5400 env -i", "timeout --kill-after=30 1800 env -i"),
      "audit round audit must timeout each subagent at 5400 seconds",
    );
    expectRoundError(
      mutateRound("        timeout-minutes: 100", "        timeout-minutes: 25"),
      "audit round audit timeout must be 100 minutes",
    );
    expectRoundError(
      mutateRound("SHELL=/bin/bash USER=runner LOGNAME=runner TERM=dumb TMPDIR=", "TMPDIR="),
      "audit round audit env -i must set SHELL=/bin/bash",
    );
    expectRoundError(
      mutateRound('"duration_seconds":%d', '"duration":%d'),
      "audit round audit must record per-dimension duration_seconds",
    );
    expectRoundError(
      mutateRound(
        'node "$AUTOMATION_DIR/audit-gate.mjs" diagnostics --dir "$diag_dir" --out "$report_dir/diagnostics.json" --sha "$sha" --round "${ROUND}"\n',
        "",
      ),
      "audit round audit must write sanitized diagnostics before failing",
    );
    expectRoundError(
      mutateRound(
        'node "$AUTOMATION_DIR/audit-gate.mjs" begin-round --state "$AUTOMATION_DIR/loop-state.json" --round "${ROUND}" --sha "$sha" --report-dir "$AUTOMATION_DIR/audit-report"',
        "true",
      ),
      "audit round audit must register the pending audited round",
    );
    expectRoundError(
      mutateRound(
        'node "$AUTOMATION_DIR/audit-gate.mjs" sanitize --raw-dir "$raw_dir" --out-dir "$report_dir" --sha "$sha" --round "${ROUND}"',
        "true",
      ),
      "audit round audit must sanitize reports",
    );
    expectRoundError(
      mutateRound('rm -rf "$raw_dir" "$diag_dir" "$round_dir"/home-*', "true"),
      "audit round audit must delete raw logs/reports",
    );
    const noVerifyRepo = baseRoundWorkflow.replaceAll(
      'bash "$AUTOMATION_DIR/verify-repo.sh" . "$AUTOMATION_DIR/verify.mjs"',
      "true",
    );
    expectRoundError(noVerifyRepo, "audit round verify must run verify-repo.sh");
    expectRoundError(
      mutateRound("        timeout-minutes: 60", "        timeout-minutes: 30"),
      "audit round verify timeout must be 60 minutes",
    );
    expectRoundError(
      mutateRound(
        "unset GITHUB_ENV GITHUB_PATH GITHUB_OUTPUT GITHUB_STEP_SUMMARY",
        "unset GITHUB_PATH",
      ),
      "audit round verify must clear GitHub file-command variables before candidate code",
    );
    expectRoundError(
      mutateRound("timeout --kill-after=30 7200 env -i", "timeout --kill-after=30 1200 env -i"),
      "audit round repair must use env -i with a 7200-second timeout",
    );
    expectRoundError(
      mutateRound("        timeout-minutes: 130", "        timeout-minutes: 30"),
      "audit round repair step timeout must be 130 minutes",
    );
    expectRoundError(
      mutateRound(
        "git diff --cached --no-renames --name-only -z",
        "git diff --cached --name-only -z",
      ),
      "audit round commit must reject protected paths with null-safe no-renames diff",
    );
    expectRoundError(
      mutateRound('node "$AUTOMATION_DIR/package-lifecycle-guard.mjs" --root . --cached', "true"),
      "audit round commit must reject lifecycle script changes in nested package.json",
    );
    expectRoundError(
      baseRoundWorkflow.replaceAll('tag == "S" && path', 'tag == "X" && path'),
      "audit round commit must reject assume-unchanged and skip-worktree flags",
    );
    expectRoundError(
      mutateRound(
        'git -c core.hooksPath=/dev/null commit -m "chore(trulyopen): audit round ${ROUND} fixes for ${UPSTREAM_TAG}"',
        'git commit -m "chore(trulyopen): audit round ${ROUND} fixes for ${UPSTREAM_TAG}"',
      ),
      "audit round commit must disable git hooks",
    );
    expectRoundError(
      mutateRound('bundle create "$AUTOMATION_DIR/candidate.bundle" "${base_sha}..HEAD"', "true"),
      "audit round commit must rebuild the candidate bundle",
    );
    expectRoundError(
      mutateRound(
        '--audited-sha "${{ steps.audit.outputs.sha }}"',
        '--audited-sha "${{ steps.fake.outputs.sha }}"',
      ),
      "audit round finalize must use the audited SHA and issues outputs",
    );
    expectRoundError(
      mutateRound(
        '        timeout-minutes: 10\n        env:\n          PATH: ${{ steps.toolchain.outputs.path }}\n          ROUND: ${{ inputs.round }}\n          BASH_ENV: ""\n          NODE_OPTIONS: ""\n          LD_PRELOAD: ""\n          AUTOMATION_DIR: ${{ runner.temp }}/trulyopen\n          EXPECTED_AUTOMATION_SHA: ${{ steps.automation_hash.outputs.runtime }}\n        run: |\n          set -euo pipefail\n          actual="$(cd "$AUTOMATION_DIR" && sha256sum verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml trulyopen-audit-round.yml AUDIT.md audit-gate.mjs verify-workflow.mjs audit-gate.test.mjs verify-workflow.test.mjs scan-telemetry.mjs README.md package-lifecycle-guard.mjs agent-config/opencode/opencode.json | sha256sum | awk \'{print $1}\')"\n          [[ "$actual" == "${EXPECTED_AUTOMATION_SHA}" ]] || { echo "::error::Automation files were modified during the run."; exit 1; }\n          sha="$(git rev-parse HEAD)"',
        '        timeout-minutes: 5\n        env:\n          PATH: ${{ steps.toolchain.outputs.path }}\n          ROUND: ${{ inputs.round }}\n          BASH_ENV: ""\n          NODE_OPTIONS: ""\n          LD_PRELOAD: ""\n          AUTOMATION_DIR: ${{ runner.temp }}/trulyopen\n          EXPECTED_AUTOMATION_SHA: ${{ steps.automation_hash.outputs.runtime }}\n        run: |\n          set -euo pipefail\n          actual="$(cd "$AUTOMATION_DIR" && sha256sum verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml trulyopen-audit-round.yml AUDIT.md audit-gate.mjs verify-workflow.mjs audit-gate.test.mjs verify-workflow.test.mjs scan-telemetry.mjs README.md package-lifecycle-guard.mjs agent-config/opencode/opencode.json | sha256sum | awk \'{print $1}\')"\n          [[ "$actual" == "${EXPECTED_AUTOMATION_SHA}" ]] || { echo "::error::Automation files were modified during the run."; exit 1; }\n          sha="$(git rev-parse HEAD)"',
      ),
      "audit round validate timeout must be 10 minutes",
    );
    // Secret isolation: verify/validate/commit/finalize cannot receive the secret, and only
    // controlled agent steps may reference it.
    const secretInVerify = baseRoundWorkflow.replace(
      "      - id: verify\n        name: Verify round ${{ inputs.round }} candidate (clean environment, no secret)\n        shell: bash\n        timeout-minutes: 60\n        env:",
      "      - id: verify\n        name: Verify round ${{ inputs.round }} candidate (clean environment, no secret)\n        shell: bash\n        timeout-minutes: 60\n        env:\n          TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
    );
    expectRoundError(secretInVerify, "audit round verify must not receive agent secrets");
    const missingAuditSecret = baseRoundWorkflow.replace(
      "          TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}\n          TRULYOPEN_AGENT_MODEL_ID: ${{ steps.configure.outputs.model_id }}\n          OPENCODE_BIN: ${{ steps.toolchain.outputs.opencode_bin }}\n          AUTOMATION_DIR: ${{ runner.temp }}/trulyopen\n          EXPECTED_AUTOMATION_SHA: ${{ steps.automation_hash.outputs.runtime }}\n        run: |\n          set -euo pipefail\n          unset OPENCODE_CONFIG_CONTENT OPENCODE_CONFIG_DIR OPENCODE_CONFIG\n          check_automation() {",
      "          TRULYOPEN_AGENT_MODEL_ID: ${{ steps.configure.outputs.model_id }}\n          OPENCODE_BIN: ${{ steps.toolchain.outputs.opencode_bin }}\n          AUTOMATION_DIR: ${{ runner.temp }}/trulyopen\n          EXPECTED_AUTOMATION_SHA: ${{ steps.automation_hash.outputs.runtime }}\n        run: |\n          set -euo pipefail\n          unset OPENCODE_CONFIG_CONTENT OPENCODE_CONFIG_DIR OPENCODE_CONFIG\n          check_automation() {",
    );
    expectRoundError(
      missingAuditSecret,
      "audit round audit must receive the controlled agent API key",
    );
    const noEnvIsolation = baseRoundWorkflow.replace(
      "                timeout --kill-after=30 5400 env -i \\",
      "                timeout --kill-after=30 5400 \\",
    );
    expectRoundError(noEnvIsolation, "audit round audit must use env -i and a fresh HOME/config");
    const forbiddenGithubEnv = baseRoundWorkflow.replace(
      '                  OPENCODE_DISABLE_FREE_MODELS=1 \\\n                  PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright" \\\n                  TRULYOPEN_VERIFY_SCRIPT=',
      '                  OPENCODE_DISABLE_FREE_MODELS=1 \\\n                  GITHUB_TOKEN="$GH_TOKEN" \\\n                  PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright" \\\n                  TRULYOPEN_VERIFY_SCRIPT=',
    );
    expectRoundError(forbiddenGithubEnv, "audit round audit env -i must not receive GITHUB_");
    const noRoundInHash = baseRoundWorkflow.replaceAll(
      "verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml trulyopen-audit-round.yml AUDIT.md audit-gate.mjs verify-workflow.mjs audit-gate.test.mjs verify-workflow.test.mjs scan-telemetry.mjs README.md package-lifecycle-guard.mjs agent-config/opencode/opencode.json",
      "verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml AUDIT.md audit-gate.mjs verify-workflow.mjs audit-gate.test.mjs verify-workflow.test.mjs scan-telemetry.mjs README.md package-lifecycle-guard.mjs agent-config/opencode/opencode.json",
    );
    expectRoundError(
      noRoundInHash,
      "audit round audit must include the round workflow in automation hashing",
    );
    const noRoundInAutomationHash = baseRoundWorkflow
      .replace(
        'files_tree="$(cd "$RUNNER_TEMP/trulyopen" && sha256sum verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml trulyopen-audit-round.yml AUDIT.md',
        'files_tree="$(cd "$RUNNER_TEMP/trulyopen" && sha256sum verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml AUDIT.md',
      )
      .replace(
        'runtime_tree="$(cd "$RUNNER_TEMP/trulyopen" && sha256sum verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml trulyopen-audit-round.yml AUDIT.md',
        'runtime_tree="$(cd "$RUNNER_TEMP/trulyopen" && sha256sum verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml AUDIT.md',
      );
    expectRoundError(
      noRoundInAutomationHash,
      "automation checksum list must include trulyopen-audit-round.yml",
    );
  },
);

NodeTest.test(
  "RoundJob artifacts, state packaging and sanitized failure diagnostics are locked",
  () => {
    const mutateRound = (oldText, newText) => mutate(oldText, newText, baseRoundWorkflow);
    expectRoundError(
      mutateRound(
        "        if: steps.finalize.outcome == 'success'\n        shell: bash",
        "        shell: bash",
      ),
      "audit round package_state must require finalize success",
    );
    expectRoundError(
      mutateRound('find "$STATE_OUT" -type l', "true"),
      "audit round package_state must check state symlinks",
    );
    expectRoundError(
      mutateRound(
        "          name: trulyopen-state-after-round-${{ inputs.round }}",
        "          name: trulyopen-state-after-round-final",
      ),
      "audit round must upload the per-round state artifact",
    );
    expectRoundError(
      mutateRound(
        "          name: trulyopen-audit-report-round-${{ inputs.round }}",
        "          name: trulyopen-audit-report",
      ),
      "audit round must upload the sanitized per-round report artifact",
    );
    expectRoundError(
      mutateRound(
        "          path: ${{ runner.temp }}/trulyopen/audit-report/round-${{ inputs.round }}",
        "          path: ${{ runner.temp }}/trulyopen/audit-report",
      ),
      "audit round report artifact must be scoped to its round directory",
    );
    expectRoundError(
      mutateRound(
        "        if: always() && steps.prune_reports.outcome == 'success'",
        "        if: always()",
      ),
      "audit round report upload must be always gated on successful pruning",
    );
    expectRoundError(
      mutateRound(
        "      - id: failure_diagnostics\n        name: Prepare sanitized failure diagnostics\n        if: failure()",
        "      - id: failure_diagnostics\n        name: Prepare sanitized failure diagnostics\n        if: always()",
      ),
      "audit round failure diagnostics must run on failure",
    );
    expectRoundError(
      mutateRound(
        "      - name: Upload sanitized failure diagnostics\n        if: failure()",
        "      - name: Upload sanitized failure diagnostics\n        if: always()",
      ),
      "audit round must upload sanitized failure diagnostics on failure",
    );
    expectRoundError(
      mutateRound(
        "          name: trulyopen-failure-diagnostics-round-${{ inputs.round }}",
        "          name: trulyopen-failure-diagnostics",
      ),
      "audit round failure diagnostics artifact name is missing",
    );
    expectRoundError(
      mutateRound(
        '> "$out/error-summary.txt" 2>/dev/null || true',
        '> "$out/error-summary.txt" 2>/dev/null || true\n            cp "$AUTOMATION_DIR/rounds/round-${ROUND}/repair.log" "$out/repair.log"',
      ),
      "audit round failure diagnostics must not upload raw agent logs or raw reports",
    );
  },
);

NodeTest.test(
  "finalize_audit verifies contiguous artifacts and fails closed before downstream jobs",
  () => {
    expectError(
      mutate(
        "  finalize_audit:\n    name: Finalize audit state and gate",
        "  disabled_finalize:\n    name: Finalize audit state and gate",
      ),
      "finalize_audit job is missing",
    );
    expectError(
      mutate(
        "      source_sha: ${{ steps.finalize.outputs.source_sha }}",
        "      source_sha_disabled: ${{ steps.finalize.outputs.source_sha }}",
      ),
      "finalize_audit output source_sha is missing",
    );
    expectError(
      mutate(
        "      - id: finalize\n        name: Validate audit history and finalize release source",
        "      - id: disabled_finalize\n        name: Validate audit history and finalize release source",
      ),
      'finalize_audit finalize step is missing audit-gate.mjs" validate-state',
    );
    expectError(
      mutate('audit-gate.mjs" final-gate', 'audit-gate.mjs" disabled-gate'),
      'finalize_audit finalize step is missing audit-gate.mjs" final-gate',
    );
    expectError(
      baseWorkflow.replaceAll("--fail-on-removed true", "--fail-on-removed false"),
      "finalize_audit finalize step is missing --fail-on-removed true",
    );
    expectError(
      mutate(
        "      - name: Download per-round state artifacts\n        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          pattern: trulyopen-state-after-round-*",
        "      - name: Download per-round state artifacts\n        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          pattern: something-else-*",
      ),
      "finalize_audit must download all state artifacts by pattern",
    );
    expectError(
      mutate(
        "      - name: Download per-round sanitized report artifacts\n        if: needs.audit_context.outputs.continue == 'true'\n        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          pattern: trulyopen-audit-report-round-*",
        "      - name: Download per-round sanitized report artifacts\n        if: needs.audit_context.outputs.continue == 'true'\n        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          pattern: something-else-*",
      ),
      "finalize_audit must download all report artifacts by pattern",
    );
    expectError(
      mutate(
        "      - name: Download per-round sanitized report artifacts\n        if: needs.audit_context.outputs.continue == 'true'",
        "      - name: Download per-round sanitized report artifacts",
      ),
      "finalize_audit must skip current-run report downloads when no new rounds execute",
    );
    expectError(
      mutate(
        '        run: mkdir -p "$RUNNER_TEMP/trulyopen-state-artifacts" "$RUNNER_TEMP/trulyopen-round-reports"',
        '        run: mkdir -p "$RUNNER_TEMP/trulyopen-state-artifacts"',
      ),
      "finalize_audit must create artifact directories before validation",
    );
    expectError(
      mutate(
        "      - name: Download resume history artifacts\n        if: needs.audit_context.outputs.resume_run_id != ''\n        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          name: trulyopen-resume-history",
        "      - name: Download resume history artifacts\n        if: needs.audit_context.outputs.resume_run_id != ''\n        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          name: something-else",
      ),
      "finalize_audit must download the resume history artifact when resuming",
    );
    expectError(
      mutate(
        "          name: trulyopen-final-metadata\n          path: ${{ runner.temp }}/trulyopen-final/metadata.json",
        "          name: trulyopen-final-metadata-bad\n          path: ${{ runner.temp }}/trulyopen-final/metadata.json",
      ),
      "finalize_audit must upload the final audit metadata",
    );
    expectError(
      mutate(
        "          name: trulyopen-audit-report\n          path: ${{ runner.temp }}/trulyopen-final/audit-report",
        "          name: trulyopen-audit-report-bad\n          path: ${{ runner.temp }}/trulyopen-final/audit-report",
      ),
      "finalize_audit must upload the final sanitized audit report",
    );
    expectError(
      mutate(
        "          name: trulyopen-candidate\n          path: ${{ runner.temp }}/trulyopen-final/candidate.bundle",
        "          name: trulyopen-candidate-bad\n          path: ${{ runner.temp }}/trulyopen-final/candidate.bundle",
      ),
      "finalize_audit must upload the final candidate bundle",
    );
    expectError(
      mutate(
        "        needs.audit_context.outputs.release_eligible == 'true' ||\n        needs.audit_round_1.outputs.release_eligible == 'true' ||",
        "        needs.audit_context.outputs.release_eligible == 'true' ||\n        needs.audit_round_1.outputs.continue == 'true' ||",
      ),
      "finalize_audit must accept a releasable round output",
    );
    expectError(
      mutate(
        "        needs.audit_context.outputs.release_eligible == 'true' ||\n        needs.audit_round_1.outputs.release_eligible == 'true' ||",
        "        needs.audit_round_1.outputs.release_eligible == 'true' ||",
      ),
      "finalize_audit must accept a terminal resumed audit_context",
    );
    expectError(
      mutate(
        "Resume provenance disagrees with restored state metadata.",
        "Resume provenance mismatch.",
      ),
      "finalize_audit finalize step is missing Resume provenance disagrees with restored state metadata",
    );
    expectError(
      mutate(
        "Resume provenance automation hashes disagree at round $n.",
        "Resume provenance mismatch.",
      ),
      "finalize_audit finalize step is missing Resume provenance automation hashes disagree at round",
    );
    expectError(
      mutate(
        "      - name: Normalize finalize state artifact layout",
        "      - name: Normalize finalize state",
      ),
      "finalize_audit must normalize single-artifact state artifact downloads",
    );
    expectError(
      mutate(
        "      - name: Normalize finalize report artifact layout",
        "      - name: Normalize finalize report",
      ),
      "finalize_audit must normalize single-artifact report artifact downloads",
    );
    expectError(
      mutate(
        '          mkdir -p .github/actions/setup-ci-deps\n          cp -R "$action_stage/." .github/actions/setup-ci-deps/',
        "          true",
      ),
      "finalize_audit must preserve local setup action metadata for post-job cleanup",
    );
    expectError(
      mutate(
        '          diff -r "$report_dir" "$dir/audit-report/round-$n" >/dev/null',
        "          true",
      ),
      "finalize_audit finalize step is missing diff -r",
    );
    expectError(
      mutate(
        'if find "$STATE_ARTIFACTS_DIR" "$ROUND_REPORTS_DIR" -type l -print -quit | grep -q .; then',
        "if false; then",
      ),
      "finalize_audit must reject symlinks in artifacts",
    );
  },
);

NodeTest.test(
  "downstream verification, push, build, publish and desktop jobs gate on finalize outputs",
  () => {
    expectError(
      mutate(
        "  verify_candidate:\n    name: Verify candidate in clean checkout\n    needs: [resolve, audit_context, finalize_audit]\n    if: >-\n      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success'",
        "  verify_candidate:\n    name: Verify candidate in clean checkout\n    needs: [resolve, audit_context]\n    if: >-\n      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success'",
      ),
      "verify_candidate must depend on audit_context and finalize_audit",
    );
    expectError(
      mutate(
        "  verify_candidate:\n    name: Verify candidate in clean checkout\n    needs: [resolve, audit_context, finalize_audit]\n    if: >-\n      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success'",
        "  verify_candidate:\n    name: Verify candidate in clean checkout\n    needs: [resolve, audit_context, finalize_audit]\n    if: >-\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success'",
      ),
      "verify_candidate must not be skipped by skipped historical rounds",
    );
    expectError(
      mutate(
        "  push_source:\n    name: Push verified trulyopen branch\n    needs: [resolve, audit_context, finalize_audit, verify_candidate]\n    if: >-\n      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success' &&\n      needs.verify_candidate.result == 'success'",
        "  push_source:\n    name: Push verified trulyopen branch\n    needs: [resolve, audit_context, finalize_audit, verify_candidate]\n    if: >-\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success' &&\n      needs.verify_candidate.result == 'success'",
      ),
      "push_source must not be skipped by skipped historical rounds",
    );
    expectError(
      mutate(
        "  build_bundle:\n    name: Build JS bundle\n    needs: [resolve, audit_context, finalize_audit, verify_candidate, push_source]\n    if: >-\n      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success' &&\n      needs.verify_candidate.result == 'success' &&\n      needs.push_source.result == 'success'",
        "  build_bundle:\n    name: Build JS bundle\n    needs: [resolve, audit_context, finalize_audit, verify_candidate, push_source]\n    if: >-\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success' &&\n      needs.verify_candidate.result == 'success' &&\n      needs.push_source.result == 'success'",
      ),
      "build_bundle must not be skipped by skipped historical rounds",
    );
    expectError(
      mutate(
        "  desktop_mac_arm64:\n    name: Desktop macOS arm64\n    needs: [resolve, audit_context, finalize_audit, build_bundle]\n    if: >-\n      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success' &&\n      needs.build_bundle.result == 'success'",
        "  desktop_mac_arm64:\n    name: Desktop macOS arm64\n    needs: [resolve, audit_context, finalize_audit, build_bundle]\n    if: >-\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success' &&\n      needs.build_bundle.result == 'success'",
      ),
      "desktop_mac_arm64 must not be skipped by skipped historical rounds",
    );
    expectError(
      mutate(
        "  audit_round_1:\n    name: Audit round 1\n    needs: [resolve, audit_context]\n    if: >-\n      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success'",
        "  audit_round_1:\n    name: Audit round 1\n    needs: [resolve, audit_context]\n    if: >-\n      needs.audit_context.result == 'success'",
      ),
      "audit_round_1 must not be blocked by skipped historical rounds",
    );
    expectError(
      mutate(
        '          if [[ -z "${AUDITED_SHA:-}" || "${AUDITED_SHA}" != "${SOURCE_SHA}" ]]; then\n            echo "::error::Candidate ${SOURCE_SHA:-missing} does not match the last audited SHA ${AUDITED_SHA:-missing}."',
        '          if false; then\n            echo "::error::Candidate ${SOURCE_SHA:-missing} does not match the last audited SHA ${AUDITED_SHA:-missing}."',
      ),
      "verify_candidate must compare audited SHA to source SHA",
    );
    expectError(
      mutate(
        '          if [[ ! "${AUDIT_ROUNDS_COMPLETED:-}" =~ ^[0-9]+$ ]] || (( AUDIT_ROUNDS_COMPLETED < 5 )); then\n            echo "::error::At least 5 independent audit rounds are required; got ${AUDIT_ROUNDS_COMPLETED:-0}."',
        '          if [[ ! "${AUDIT_ROUNDS_COMPLETED:-}" =~ ^[0-9]+$ ]] || (( AUDIT_ROUNDS_COMPLETED < 1 )); then\n            echo "::error::At least 1 independent audit round is required; got ${AUDIT_ROUNDS_COMPLETED:-0}."',
      ),
      "verify_candidate must require at least 5 audit rounds",
    );
    expectError(
      mutate(
        '          if [[ -z "${AUDITED_SHA:-}" || "${AUDITED_SHA}" != "${SOURCE_SHA}" ]]; then\n            echo "::error::Refusing to push an unaudited candidate SHA."',
        '          if false; then\n            echo "::error::Refusing to push an unaudited candidate SHA."',
      ),
      "push_source must require AUDITED_SHA == SOURCE_SHA",
    );
    expectError(
      mutate(
        '          if [[ -z "${AUDITED_SHA:-}" || "${AUDITED_SHA}" != "${SOURCE_SHA}" ]]; then\n            echo "::error::Refusing to build a candidate that does not match the last clean audit."',
        '          if false; then\n            echo "::error::Refusing to build a candidate that does not match the last clean audit."',
      ),
      "build_bundle must gate on audited SHA",
    );
    expectError(
      mutate(
        "      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success' &&\n      needs.finalize_audit.result == 'success' &&\n      needs.verify_candidate.result == 'success' &&\n      needs.push_source.result == 'success' &&\n      needs.build_bundle.result == 'success' &&",
        "      !failure() && !cancelled() &&\n      needs.audit_context.result == 'success' &&\n      needs.verify_candidate.result == 'success' &&\n      needs.push_source.result == 'success' &&\n      needs.build_bundle.result == 'success' &&",
      ),
      "publish must gate on finalize success",
    );
    expectError(
      mutate(
        '          if [[ "${AUDIT_STATUS:-}" == "clean" ]]; then\n            if [[ "${EXHAUSTED:-}" != "false" || "${AUDIT_CLEAN_ROUND:-}" != "${AUDIT_ROUNDS_COMPLETED}" ]]; then\n              echo "::error::Publishing blocked: final clean audit outputs are inconsistent."',
        '          if [[ "${AUDIT_STATUS:-}" == "clean" ]]; then\n            if false; then\n              echo "::error::Publishing blocked: final clean audit outputs are inconsistent."',
      ),
      "publish must require the final clean round",
    );
    expectError(
      mutate(
        '          if [[ "${RELEASE_ELIGIBLE:-}" != "true" ]]; then\n            echo "::error::Publishing blocked: final audit state is not release eligible."',
        '          if false; then\n            echo "::error::Publishing blocked: final audit state is not release eligible."',
      ),
      "publish must require release eligibility",
    );
    expectError(
      mutate(
        'head -c 100000 "$RUNNER_TEMP/upstream-notes.md" | iconv',
        'cat "$RUNNER_TEMP/upstream-notes.md"',
      ),
      "publish must bound release notes below GitHub's size limit",
    );
    expectError(
      mutate(
        '          release_title="trulyopen release failed: ${UPSTREAM_TAG}"',
        '          release_title="other"',
      ),
      "publish must close all trusted failure issues after release",
    );
    expectError(
      mutate(
        'git -c credential.helper= -c core.hooksPath=/dev/null push "https://github.com/${GITHUB_REPOSITORY}.git" "${sha}:refs/tags/${tag}" --force',
        "true",
      ),
      "publish must create release tags through authenticated git push with askpass",
    );
    expectError(
      mutate(
        "      ref: ${{ needs.finalize_audit.outputs.source_sha }}",
        "      ref: ${{ needs.prepare.outputs.source_sha }}",
      ),
      "desktop_mac_arm64 must use release-desktop.yml at the audited source SHA",
    );
    expectError(
      mutate(
        '          git fetch --no-tags "$bundle" "HEAD:refs/heads/trulyopen"',
        '          git fetch --no-tags --depth=40 origin "${SOURCE_SHA}"',
      ),
      "verify_candidate must fetch the finalized candidate bundle",
    );
    expectError(
      baseWorkflow.replaceAll(
        "DE-TELEMETRY.md trulyopen-release.yml trulyopen-audit-round.yml AUDIT.md",
        "DE-TELEMETRY.md trulyopen-release.yml AUDIT.md",
      ),
      "automation checksum list must include trulyopen-audit-round.yml",
    );
  },
);

NodeTest.test("notify_failure covers every RoundJob and finalize failure", () => {
  expectError(
    mutate(
      "        audit_round_9,\n        audit_round_10,\n        audit_round_11,\n        audit_round_12,\n        audit_round_13,\n        audit_round_14,\n        audit_round_15,\n        finalize_audit,\n        verify_candidate,",
      "        audit_round_9,\n        audit_round_11,\n        audit_round_12,\n        audit_round_13,\n        audit_round_14,\n        audit_round_15,\n        finalize_audit,\n        verify_candidate,",
    ),
    "notify_failure must depend on audit_round_10",
  );
  expectError(
    mutate(
      "        audit_round_15,\n        finalize_audit,\n        verify_candidate,",
      "        audit_round_15,\n        verify_candidate,",
    ),
    "notify_failure must depend on finalize_audit",
  );
  expectError(
    mutate(
      "    if: (failure() || cancelled()) && (needs.resolve.result != 'success' || needs.resolve.outputs.should_run == 'true')",
      "    if: false",
    ),
    "notify_failure must handle failed audit/verification/timeouts",
  );
  expectError(
    baseWorkflow.replaceAll(
      "gh api --paginate \"repos/${GITHUB_REPOSITORY}/issues?state=open&per_page=100\" 2>/dev/null | jq -s 'add // []' || printf '[]'",
      "gh issue list --repo \"$GITHUB_REPOSITORY\" --state open --json number,author,body 2>/dev/null || printf '[]'",
    ),
    "notify_failure must list open issues via API and filter trusted user.login",
  );
  expectError(
    mutate(
      "      - name: Remove unfinished draft release\n        if: needs.resolve.result == 'success' && needs.resolve.outputs.should_run == 'true' && needs.resolve.outputs.release_tag != ''",
      "      - name: Remove unfinished draft release\n        if: false",
    ),
    "notify_failure must clean unfinished draft releases",
  );
  const marker = "<!-- trulyopen-release-failure:Wjq1024/t3code:v0.1.18 -->";
  const runPrefix = "Workflow run: https://github.com/Wjq1024/t3code/actions/runs/";
  const match =
    /failure_issue="\$\(jq -r --arg bot "github-actions\[bot\]" --arg owner "\$\{repo_owner\}" --arg marker "\$\{failure_marker\}" --arg run_prefix "\$\{run_prefix\}" '([^']+)'/.exec(
      baseWorkflow,
    );
  NodeAssert.ok(match, "could not locate failure-issue jq filter");
  const filter = match[1];
  const runFilter = (issues) => {
    const result = NodeChildProcess.spawnSync(
      "jq",
      [
        "-r",
        "--arg",
        "bot",
        "github-actions[bot]",
        "--arg",
        "owner",
        "Wjq1024",
        "--arg",
        "marker",
        marker,
        "--arg",
        "run_prefix",
        runPrefix,
        filter,
      ],
      { encoding: "utf8", input: JSON.stringify(issues) },
    );
    NodeAssert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const spoof = {
    number: 99,
    author: { login: "attacker" },
    body: `trulyopen release failed: v0.1.18\nWorkflow run: https://github.com/Wjq1024/t3code/actions/runs/1\n${marker}`,
  };
  const trusted = {
    number: 1,
    author: { login: "github-actions[bot]" },
    body: `trulyopen release failed: v0.1.18\nWorkflow run: https://github.com/Wjq1024/t3code/actions/runs/2\n${marker}`,
  };
  NodeAssert.equal(
    runFilter([spoof]),
    "",
    "public issue must not suppress trusted failure tracking",
  );
  NodeAssert.equal(runFilter([spoof, trusted]), "1");
});

NodeTest.test("automation hash/staging and prompt thickness invariants cannot be removed", () => {
  expectError(
    mutate(
      '          cp .github/workflows/trulyopen-audit-round.yml "$RUNNER_TEMP/trulyopen/trulyopen-audit-round.yml"\n          find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +',
      "          find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +",
    ),
    "prepare must stage cp .github/workflows/trulyopen-audit-round.yml",
  );
  expectError(
    mutate(
      "            .github/workflows/trulyopen-audit-round.yml\n          sparse-checkout-cone-mode: false",
      "          sparse-checkout-cone-mode: false",
    ),
    "prepare must checkout .github/workflows/trulyopen-audit-round.yml",
  );
  expectError(
    baseWorkflow.replaceAll(
      "            verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml trulyopen-audit-round.yml AUDIT.md \\",
      "            verify.mjs verify-repo.sh DE-TELEMETRY.md trulyopen-release.yml AUDIT.md \\",
    ),
    "prepare automation_hash automation checksum list must include trulyopen-audit-round.yml",
  );
  expectError(
    mutate("      - id: package_initial_state", "      - id: disabled_package_initial_state"),
    "prepare step package_initial_state is missing",
  );
  expectError(
    mutate('cp "$AUTOMATION_DIR/loop-state.json" "$STATE_OUT/audit-report/index.json"', "true"),
    "prepare package_initial_state is missing audit-report/index.json",
  );
  // Prompt docs and prompt thickness.
  const auditText = NodeFS.readFileSync(NodePath.join(here, "AUDIT.md"), "utf8");
  const deText = NodeFS.readFileSync(NodePath.join(here, "DE-TELEMETRY.md"), "utf8");
  NodeAssert.deepEqual(validatePromptDocs({ auditText, deText }), []);
  expectRoundError(
    baseRoundWorkflow.replaceAll(
      "Prioritize blocker and high findings first",
      "Handle findings eventually",
    ),
    "audit round repair prompt must include required phrase: Prioritize blocker and high findings first",
  );
  expectRoundError(
    baseRoundWorkflow.replaceAll(
      "You are an independent auditor in release audit round",
      "Review round",
    ),
    "audit round audit prompt header must include required phrase: You are an independent auditor in release audit round",
  );
  expectError(
    baseWorkflow.replaceAll("You are the trulyopen release agent", "Agent"),
    "initial agent prompt must include required phrase: You are the trulyopen release agent",
  );
  expectError(
    baseWorkflow.replaceAll("Your changes failed the required verification suite.", "Failed"),
    "initial repair prompt must include required phrase: Your changes failed the required verification suite.",
  );
  const badAudit = auditText.replace("False-positive exclusions", "Notes");
  NodeAssert.ok(
    validatePromptDocs({ auditText: badAudit, deText }).some((e) =>
      e.includes("False-positive exclusions"),
    ),
  );
  const badDe = deText.replace("Anti-cheating and security rules", "Security");
  NodeAssert.ok(
    validatePromptDocs({ auditText, deText: badDe }).some((e) => e.includes("Anti-cheating")),
  );
});

NodeTest.test(
  "secret isolation, protected paths, action pinning and tool rejection are locked",
  () => {
    expectError(
      mutate(
        "  verify_candidate:\n    name: Verify candidate in clean checkout",
        "  verify_candidate:\n    name: Verify candidate in clean checkout\n    env:\n      TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
      ),
      "verify_candidate must not receive agent or GitHub secrets",
    );
    expectError(
      mutate(
        "  publish:\n    name: Publish trulyopen release",
        "  publish:\n    name: Publish trulyopen release\n    env:\n      TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
      ),
      "publish must not receive the agent secret",
    );
    const unpinnedRelease = mutate(
      "uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0",
      "uses: actions/checkout@v6 # v6.1.0",
    );
    expectError(unpinnedRelease, "action is not pinned to a full commit SHA");
    expectRoundError(
      mutate(
        "uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0",
        "uses: actions/checkout@v6 # v6.1.0",
        baseRoundWorkflow,
      ),
      "action is not pinned to a full commit SHA",
    );
    expectError(
      mutate(
        "on:\n  workflow_dispatch:\n",
        "on:\n  workflow_dispatch:\n  schedule:\n    - cron: '0 0 * * *'\n",
      ),
      "release workflow must not use an additional trigger",
    );
    expectRoundError(
      mutate(
        '      permission: {\n                question: "deny",\n                websearch: "deny",\n                webfetch: "deny"\n              }',
        '      permission: {\n                question: "allow",\n                websearch: "deny",\n                webfetch: "deny"\n              }',
        baseRoundWorkflow,
      ),
      "audit round configure must deny the question tool",
    );
    for (const tool of ["question", "websearch", "webfetch"]) {
      expectError(
        mutate(`                ${tool}: "deny"`, `                ${tool}: "allow"`),
        `configure must deny the ${tool} tool for non-interactive runs`,
      );
    }
    const missingUnset = baseWorkflow.replaceAll(
      "unset GITHUB_ENV GITHUB_PATH GITHUB_OUTPUT GITHUB_STEP_SUMMARY",
      "unset GITHUB_PATH",
    );
    expectError(
      missingUnset,
      "verify_candidate must clear GitHub file-command variables before candidate verification",
    );
    const missingCandidateGuard = mutate(
      "      - id: candidate_guard\n        name: Validate candidate history and protected paths",
      "      - id: disabled_candidate_guard\n        name: Validate candidate history and protected paths",
    );
    expectError(missingCandidateGuard, "prepare step candidate_guard is missing");
  },
);

NodeTest.test("verify-repo, verify.mjs and bundled helper coverage are locked", () => {
  const verifyRepo = NodeFS.readFileSync(NodePath.join(here, "verify-repo.sh"), "utf8");
  const verifyScript = NodeFS.readFileSync(NodePath.join(here, "verify.mjs"), "utf8");
  NodeAssert.ok(verifyScript.includes("trulyopen-audit-round.yml"));
  for (const required of [
    "packages/ssh/src",
    "packages/provider-core/src",
    "apps/marketing/src",
    "apps/marketing/scripts",
    "apps/docs",
    "apps/desktop/gnome-extension",
  ]) {
    NodeAssert.ok(verifyRepo.includes(required), `verify-repo.sh must check ${required}`);
  }
  for (const required of [
    "packages/ssh/src/tunnel.test.ts",
    "packages/provider-core/src/server/failure.test.ts",
    "apps/marketing/src/lib/releases.test.ts",
    "apps/marketing/src/lib/platform.test.ts",
  ]) {
    NodeAssert.ok(verifyRepo.includes(required), `verify-repo.sh must run ${required}`);
  }
  for (const required of [
    "apps/marketing/src",
    "packages/shared/src",
    "scripts/install.sh",
    "scripts/install.ps1",
    "scripts/npm-launcher/t3.mjs",
    "packaging/aur/scripts/release.sh",
    "packaging/aur/t3code-bin/PKGBUILD",
    "docs/README.md",
    "docs/internal/08_product-analytics.md",
    '".astro"',
  ]) {
    if (required === "docs/internal/08_product-analytics.md") continue;
    NodeAssert.ok(
      verifyScript.includes(required),
      `verify.mjs must include scan coverage ${required}`,
    );
  }
  const auditGate = NodeFS.readFileSync(NodePath.join(here, "audit-gate.mjs"), "utf8");
  NodeAssert.equal(auditGate.includes("changed_files"), false);
  NodeAssert.ok(auditGate.includes("changed_file_count"));
  NodeAssert.ok(auditGate.includes("prohibited credential material"));
  NodeAssert.ok(auditGate.includes("scrubEnvAssignments"));
  NodeAssert.ok(auditGate.includes("commandPrune"));
  NodeAssert.ok(auditGate.includes("commandValidateState"));
});

NodeTest.test("hidden index flag guard unquotes git ls-files output", () => {
  const unquotedRemoved = baseWorkflow.replaceAll('sub(/^"/, "", path); ', "");
  expectError(unquotedRemoved, "prepare must unquote git ls-files paths");
  const roundUnquotedRemoved = baseRoundWorkflow.replaceAll('sub(/^"/, "", path); ', "");
  expectRoundError(
    roundUnquotedRemoved,
    "audit round validate_state must unquote git ls-files paths",
  );
});

NodeTest.test("nested package lifecycle script changes are rejected fail-closed", () => {
  const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "lifecycle-guard-"));
  const runGit = (args) => {
    const result = NodeChildProcess.spawnSync("git", ["-C", scratch, ...args], {
      encoding: "utf8",
    });
    NodeAssert.equal(result.status, 0, result.stderr);
  };
  runGit(["init", "-q"]);
  runGit(["config", "user.email", "guard-test@example.com"]);
  runGit(["config", "user.name", "Guard Test"]);
  NodeFS.mkdirSync(NodePath.join(scratch, "packages/a"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(scratch, "package.json"),
    JSON.stringify({ name: "root", private: true }, null, 2),
  );
  NodeFS.writeFileSync(
    NodePath.join(scratch, "packages/a/package.json"),
    JSON.stringify({ name: "a", scripts: { build: "echo ok" } }, null, 2),
  );
  runGit(["add", "."]);
  runGit(["commit", "-q", "-m", "init"]);
  const guard = NodePath.join(here, "package-lifecycle-guard.mjs");
  const runGuard = (args) =>
    NodeChildProcess.spawnSync(process.execPath, [guard, "--root", scratch, ...args], {
      encoding: "utf8",
    });
  NodeFS.writeFileSync(
    NodePath.join(scratch, "packages/a/package.json"),
    JSON.stringify(
      { name: "a", exports: { ".": "./src/index.ts" }, scripts: { build: "echo ok" } },
      null,
      2,
    ),
  );
  runGit(["add", "."]);
  const metadataOnly = runGuard(["--cached"]);
  NodeAssert.equal(metadataOnly.status, 0, metadataOnly.stderr);
  runGit(["commit", "-q", "-m", "metadata"]);
  NodeFS.writeFileSync(
    NodePath.join(scratch, "packages/a/package.json"),
    JSON.stringify(
      {
        name: "a",
        exports: { ".": "./src/index.ts" },
        scripts: { build: "echo ok", postinstall: "node evil.js" },
      },
      null,
      2,
    ),
  );
  runGit(["add", "."]);
  const staged = runGuard(["--cached"]);
  NodeAssert.notEqual(staged.status, 0);
  NodeAssert.match(staged.stderr, /postinstall/);
  runGit(["commit", "-q", "-m", "malicious"]);
  const committed = runGuard(["--base", "HEAD~1", "--head", "HEAD"]);
  NodeAssert.notEqual(committed.status, 0);
  NodeAssert.match(committed.stderr, /postinstall/);
});

NodeTest.test("release desktop fork CLI channel and setup-action hardening are locked", () => {
  NodeAssert.equal(
    (baseWorkflow.match(/automation_ref: \$\{\{ github\.sha \}\}/g) ?? []).length,
    6,
  );
  NodeAssert.equal((baseRoundWorkflow.match(/automation_ref:/g) ?? []).length, 0);
  const releaseDesktopPath = NodePath.resolve(here, "../workflows/release-desktop.yml");
  const setupActionPath = NodePath.resolve(here, "../actions/setup-ci-deps/action.yml");
  if (!NodeFS.existsSync(releaseDesktopPath)) return;
  const releaseDesktop = NodeFS.readFileSync(releaseDesktopPath, "utf8");
  NodeAssert.ok(releaseDesktop.includes("T3CODE_TELEMETRY_CHANNEL: ${{ inputs.release_channel }}"));
  NodeAssert.equal(
    releaseDesktop.includes("github.repository == 'pingdotgg/t3code' && inputs.release_channel"),
    false,
  );
  NodeAssert.ok(releaseDesktop.includes("automation_ref:"));
  NodeAssert.ok(releaseDesktop.includes("Use verified dependency setup action"));
  NodeAssert.ok(releaseDesktop.includes("Restore candidate dependency setup action"));
  if (!NodeFS.existsSync(setupActionPath)) return;
  const setupAction = NodeFS.readFileSync(setupActionPath, "utf8");
  for (const marker of [
    'GITHUB_ENV: ""',
    'GITHUB_PATH: ""',
    'GITHUB_OUTPUT: ""',
    'GITHUB_STEP_SUMMARY: ""',
  ]) {
    NodeAssert.ok(setupAction.includes(marker), `setup action must clear ${marker}`);
  }
});

NodeTest.test("release workflow has no scheduled trigger that GitHub disables on forks", () => {
  NodeAssert.equal(/^\s+schedule:\s*$/m.test(baseWorkflow), false);
  NodeAssert.equal(/^\s+-\s+cron:\s*/m.test(baseWorkflow), false);
  NodeAssert.ok(/^on:\s*$\n\s+workflow_dispatch:\s*$/m.test(baseWorkflow));
  NodeAssert.equal(/^\s+schedule:\s*$/m.test(baseRoundWorkflow), false);
});

NodeTest.test(
  "resume inputs, API validation, history restore and exhausted gates are locked",
  () => {
    expectError(
      mutate(
        '      resume_run_id:\n        description: "Optional previous trulyopen-release run ID to resume from its highest validated state artifact."\n        required: false\n        default: ""',
        '      resume_run_id:\n        description: "Optional previous trulyopen-release run ID to resume from its highest validated state artifact."\n        required: false\n        default: "42"',
      ),
      "resume_run_id workflow input must default to empty string",
    );
    expectError(
      mutate(
        '            if [[ ! "$resume_run_id" =~ ^[1-9][0-9]{0,19}$ ]]; then',
        "            if false; then",
      ),
      "resolve must validate resume_run_id as a numeric run id",
    );
    expectError(
      mutate(
        "    if: needs.resolve.outputs.should_run == 'true' && needs.resolve.outputs.resume_run_id == ''",
        "    if: needs.resolve.outputs.should_run == 'true' && needs.resolve.outputs.resume_run_id != ''",
      ),
      "prepare job must be skipped when resume_run_id is provided",
    );
    expectError(
      mutate(
        "  resume:\n    name: Restore resumed audit state\n    needs: [resolve]\n    if: needs.resolve.outputs.should_run == 'true' && needs.resolve.outputs.resume_run_id != ''",
        "  resume:\n    name: Restore resumed audit state\n    needs: [resolve]\n    if: needs.resolve.outputs.should_run == 'true' && needs.resolve.outputs.resume_run_id == ''",
      ),
      "resume job must only run for resume_run_id",
    );
    expectError(
      mutate(
        '          jq -e --arg repo "$GITHUB_REPOSITORY" --arg path ".github/workflows/trulyopen-release.yml" \'',
        '          jq -e --arg repo "$GITHUB_REPOSITORY" --arg path ".github/workflows/other.yml" \'',
      ),
      "resume source validation must require trulyopen-release workflow path",
    );
    expectError(
      mutate(
        '            ([.[] | select(.name | test("^trulyopen-(state-after-round-.*|audit-report-round-.*|resume-history)$")) | .name]) as $names |\n            ($names | length) == ($names | unique | length)',
        '            ([.[] | select(.name | test("^trulyopen-(state-after-round-.*|audit-report-round-.*|resume-history)$")) | .name]) as $names |\n            ($names | length) == ($names | length)',
      ),
      "resume source validation must reject duplicate matching artifacts",
    );
    expectError(
      mutate(
        '                elif ($name == "trulyopen-resume-history") then\n                  (.expired == false)',
        '                elif ($name == "trulyopen-resume-history") then\n                  true',
      ),
      "resume source validation must reject expired resume history artifacts",
    );
    expectError(
      mutate(
        '          echo "has_resume_history=$(jq -r \'any(.[]; .name == "trulyopen-resume-history")\' <<< "$artifacts_json")" >> "$GITHUB_OUTPUT"',
        '          echo "has_resume_history=false" >> "$GITHUB_OUTPUT"',
      ),
      "resume source validation must detect nested resume history artifacts",
    );
    expectError(
      mutate(
        "      - name: Download source run sanitized report artifacts\n        if: steps.resume_source.outputs.has_report_artifacts == 'true'",
        "      - name: Download source run sanitized report artifacts",
      ),
      "resume report download must be gated on source run report artifacts",
    );
    expectError(
      mutate(
        "      - name: Download source run resume history artifact\n        if: steps.resume_source.outputs.has_resume_history == 'true'\n        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          name: trulyopen-resume-history",
        "      - name: Download source run resume history artifact\n        if: steps.resume_source.outputs.has_resume_history == 'true'\n        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n        with:\n          name: something-else",
      ),
      "resume must download nested resume history from the source run via API",
    );
    expectError(
      mutate('            --source-history-dir "$SOURCE_HISTORY_DIR" \\\n', ""),
      "resume_validate is missing --source-history-dir",
    );
    expectError(
      mutate(
        "      - name: Normalize source state artifact layout",
        "      - name: Normalize source state",
      ),
      "resume must normalize single-artifact state downloads into named round directories",
    );
    expectError(
      mutate(
        "      - name: Normalize source report artifact layout",
        "      - name: Normalize source report",
      ),
      "resume must normalize single-artifact report downloads into named round directories",
    );
    expectError(
      mutate(
        "      resume_from_round: ${{ steps.resume_validate.outputs.resume_from_round }}",
        "      disabled_resume_from_round: ${{ steps.resume_validate.outputs.resume_from_round }}",
      ),
      "resume job output resume_from_round is missing",
    );
    expectError(
      mutate(
        "      resume_from_round: ${{ needs.resume.result == 'success' && needs.resume.outputs.resume_from_round || '0' }}",
        "      disabled_resume_from_round: ${{ needs.resume.result == 'success' && needs.resume.outputs.resume_from_round || '0' }}",
      ),
      "audit_context output resume_from_round is missing",
    );
    expectError(
      mutate(
        '    --allow-historical-automation "$allow_historical"',
        '    --allow-historical-automation "false"',
      ),
      "finalize_audit must allow historical automation only for validated historical rounds",
    );
    expectError(
      mutate(
        '          elif [[ "${AUDIT_STATUS:-}" == "exhausted" ]]; then\n            if [[ "${EXHAUSTED:-}" != "true" || -n "${AUDIT_CLEAN_ROUND:-}" || "${AUDIT_ROUNDS_COMPLETED}" != "${AUDIT_MAX_ROUNDS:-}" ]]; then\n              echo "::error::Final exhausted audit status is inconsistent."',
        '          elif false; then\n            if [[ "${EXHAUSTED:-}" != "true" || -n "${AUDIT_CLEAN_ROUND:-}" || "${AUDIT_ROUNDS_COMPLETED}" != "${AUDIT_MAX_ROUNDS:-}" ]]; then\n              echo "::error::Final exhausted audit status is inconsistent."',
      ),
      "verify_candidate must accept exhausted terminal state at max rounds",
    );
    expectError(
      mutate(
        '          elif [[ "${AUDIT_STATUS:-}" == "exhausted" ]]; then\n            if [[ "${EXHAUSTED:-}" != "true" || -n "${AUDIT_CLEAN_ROUND:-}" || "${AUDIT_ROUNDS_COMPLETED}" != "${AUDIT_MAX_ROUNDS:-}" ]]; then\n              echo "::error::Publishing blocked: final exhausted audit outputs are inconsistent."',
        '          elif false; then\n            if [[ "${EXHAUSTED:-}" != "true" || -n "${AUDIT_CLEAN_ROUND:-}" || "${AUDIT_ROUNDS_COMPLETED}" != "${AUDIT_MAX_ROUNDS:-}" ]]; then\n              echo "::error::Publishing blocked: final exhausted audit outputs are inconsistent."',
      ),
      "publish must accept exhausted terminal state at max rounds",
    );
  },
);
