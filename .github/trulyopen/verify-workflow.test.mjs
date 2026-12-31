import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { MAX_AUDIT_ROUNDS, MIN_AUDIT_ROUNDS, validateWorkflowText } from "./verify-workflow.mjs";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const workflowPath =
  process.env.TRULYOPEN_WORKFLOW_FILE ||
  [
    NodePath.join(here, "trulyopen-release.yml"),
    NodePath.resolve(here, "../workflows/trulyopen-release.yml"),
    NodePath.resolve(here, "../../.github/workflows/trulyopen-release.yml"),
  ].find((candidate) => NodeFS.existsSync(candidate));
if (!workflowPath) throw new Error("could not locate trulyopen-release.yml");
const baseWorkflow = NodeFS.readFileSync(workflowPath, "utf8");

const mutate = (oldText, newText, source = baseWorkflow) => {
  NodeAssert.ok(source.includes(oldText), `mutation source not found: ${oldText.slice(0, 80)}`);
  return source.replace(oldText, newText);
};
const errorsFor = (text) => validateWorkflowText(text);
const expectError = (text, needle) => {
  const errors = errorsFor(text);
  NodeAssert.ok(
    errors.some((error) => error.includes(needle)),
    `expected an error containing ${JSON.stringify(needle)}, got:\n${errors.join("\n")}`,
  );
};

NodeTest.test("real workflow passes all static audit-round and security invariants", () => {
  NodeAssert.deepEqual(validateWorkflowText(baseWorkflow), []);
  NodeAssert.ok(baseWorkflow.match(/^      - id: r\d+_audit$/gm).length >= MAX_AUDIT_ROUNDS);
  NodeAssert.ok(MIN_AUDIT_ROUNDS >= 5);
});

NodeTest.test("fewer than 5 rounds or a target below 5 cannot satisfy the workflow gate", () => {
  const fourRounds = baseWorkflow.replace(/        default: "5"/, '        default: "4"');
  expectError(fourRounds, 'audit_rounds input must default to "5"');

  const lowValidation = mutate("(( audit_rounds < 5 ))", "(( audit_rounds < 4 ))");
  expectError(lowValidation, "audit_rounds validation must reject values below 5");

  const removedRound5 = mutate("      - id: r5_audit", "      - id: disabled_r5_audit");
  expectError(removedRound5, "missing audit round 5 step r5_audit");

  const loweredFinalGate = mutate(
    `if [[ ! "\${AUDIT_ROUNDS_COMPLETED:-}" =~ ^[0-9]+$ ]] || (( AUDIT_ROUNDS_COMPLETED < 5 )); then
            echo "::error::Only \${AUDIT_ROUNDS_COMPLETED:-0} independent audit rounds completed; at least 5 are required."`,
    `if [[ ! "\${AUDIT_ROUNDS_COMPLETED:-}" =~ ^[0-9]+$ ]] || (( AUDIT_ROUNDS_COMPLETED < 1 )); then
            echo "::error::Only \${AUDIT_ROUNDS_COMPLETED:-0} independent audit rounds completed; at least 1 are required."`,
  );
  expectError(loweredFinalGate, "finalize must require at least 5 audit rounds");
});

NodeTest.test(
  "any round finding issues or failing verification is gated and cannot bypass later rounds",
  () => {
    const repairWithoutIssuesGate = mutate(
      "if: steps.audit_loop_init.outputs.continue == 'true' && steps.r1_validate.outputs.issues_found == 'true'\n        shell: bash\n        timeout-minutes: 30",
      "if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 30",
    );
    expectError(repairWithoutIssuesGate, "r1_repair must be gated on the audit loop condition");

    const missingVerify = mutate(
      '          bash "$AUTOMATION_DIR/verify-repo.sh" . "$AUTOMATION_DIR/verify.mjs"\n          pnpm_config_registry=https://registry.npmjs.org ./node_modules/.bin/vp run check:changed base --compact',
      "          true\n          pnpm_config_registry=https://registry.npmjs.org ./node_modules/.bin/vp run check:changed base --compact",
    );
    expectError(missingVerify, "r1_verify must run verify-repo.sh");

    const verifyCandidateNoRounds = mutate(
      '          if [[ ! "${AUDIT_ROUNDS_COMPLETED:-}" =~ ^[0-9]+$ ]] || (( AUDIT_ROUNDS_COMPLETED < 5 )); then\n            echo "::error::At least 5 independent audit rounds are required; got ${AUDIT_ROUNDS_COMPLETED:-0}."',
      '          if [[ ! "${AUDIT_ROUNDS_COMPLETED:-}" =~ ^[0-9]+$ ]] || (( AUDIT_ROUNDS_COMPLETED < 1 )); then\n            echo "::error::At least 1 independent audit round is required; got ${AUDIT_ROUNDS_COMPLETED:-0}."',
    );
    expectError(verifyCandidateNoRounds, "verify_candidate must require at least 5 audit rounds");

    const publishNoRounds = mutate(
      '          if [[ ! "${AUDIT_ROUNDS_COMPLETED:-}" =~ ^[0-9]+$ ]] || (( AUDIT_ROUNDS_COMPLETED < 5 )); then\n            echo "::error::Publishing blocked: need at least 5 completed audit rounds."',
      '          if [[ ! "${AUDIT_ROUNDS_COMPLETED:-}" =~ ^[0-9]+$ ]] || (( AUDIT_ROUNDS_COMPLETED < 1 )); then\n            echo "::error::Publishing blocked: need at least 1 completed audit round."',
    );
    expectError(publishNoRounds, "publish must require at least 5 audit rounds");
  },
);

NodeTest.test(
  "round 5 findings automatically continue to extra rounds and cannot stop at 5",
  () => {
    NodeAssert.match(
      baseWorkflow,
      /      - id: r6_audit\n        name: Audit round 6[\s\S]{0,200}?if: steps\.r5_finalize\.outputs\.continue == 'true'/,
    );
    const brokenChain = mutate(
      "      - id: r6_audit\n        name: Audit round 6 (parallel A/B/C/D independent reviewers)\n        if: steps.r5_finalize.outputs.continue == 'true'",
      "      - id: r6_audit\n        name: Audit round 6 (parallel A/B/C/D independent reviewers)\n        if: steps.audit_loop_init.outputs.continue == 'true'",
    );
    expectError(brokenChain, "r6_audit must be gated on the audit loop condition");

    const removedRound6 = mutate("      - id: r6_finalize", "      - id: disabled_r6_finalize");
    expectError(removedRound6, "missing audit round 6 step r6_finalize");

    const maxTooSmall = mutate(
      "if (( audit_max_rounds > 15 )); then audit_max_rounds=15; fi",
      "if (( audit_max_rounds > 5 )); then audit_max_rounds=5; fi",
    );
    expectError(maxTooSmall, "resolve must cap audit_max_rounds at 15");
  },
);

NodeTest.test(
  "commits after the last audit invalidate the audit and SHA equality is enforced everywhere",
  () => {
    const finalizeNoCompare = mutate(
      'if [[ -z "${AUDITED_SHA:-}" || "${AUDITED_SHA}" != "${sha}" ]]; then',
      "if false; then",
    );
    expectError(
      finalizeNoCompare,
      "finalize must reject candidates that differ from the audited SHA",
    );

    const publishNoCompare = mutate(
      'if [[ -z "${AUDITED_SHA:-}" || "${AUDITED_SHA}" != "${SOURCE_SHA}" ]]; then\n            echo "::error::Publishing blocked: SOURCE_SHA ${SOURCE_SHA:-missing} differs from last audited SHA ${AUDITED_SHA:-missing}."',
      'if false; then\n            echo "::error::Publishing blocked: SOURCE_SHA ${SOURCE_SHA:-missing} differs from last audited SHA ${AUDITED_SHA:-missing}."',
    );
    expectError(publishNoCompare, "publish must require AUDITED_SHA == SOURCE_SHA");

    const verifyNoCompare = mutate(
      'if [[ -z "${AUDITED_SHA:-}" || "${AUDITED_SHA}" != "${SOURCE_SHA}" ]]; then\n            echo "::error::Candidate ${SOURCE_SHA:-missing} does not match the last audited SHA ${AUDITED_SHA:-missing}."',
      'if false; then\n            echo "::error::Candidate ${SOURCE_SHA:-missing} does not match the last audited SHA ${AUDITED_SHA:-missing}."',
    );
    expectError(verifyNoCompare, "verify_candidate must compare audited SHA to source SHA");

    const buildNoCompare = mutate(
      'if [[ -z "${AUDITED_SHA:-}" || "${AUDITED_SHA}" != "${SOURCE_SHA}" ]]; then\n            echo "::error::Refusing to build a candidate that does not match the last clean audit."',
      'if false; then\n            echo "::error::Refusing to build a candidate that does not match the last clean audit."',
    );
    expectError(buildNoCompare, "build_bundle must gate on audited SHA");

    const pushNoCompare = mutate(
      'if [[ -z "${AUDITED_SHA:-}" || "${AUDITED_SHA}" != "${SOURCE_SHA}" ]]; then\n            echo "::error::Refusing to push an unaudited candidate SHA."',
      'if false; then\n            echo "::error::Refusing to push an unaudited candidate SHA."',
    );
    expectError(pushNoCompare, "push_source must require AUDITED_SHA == SOURCE_SHA");

    const publishNoClean = mutate(
      'if [[ "${AUDIT_CLEAN_ROUND:-}" != "${AUDIT_ROUNDS_COMPLETED}" ]]; then\n            echo "::error::Publishing blocked: final audit round was not clean."',
      'if false; then\n            echo "::error::Publishing blocked: final audit round was not clean."',
    );
    expectError(publishNoClean, "publish must require the final clean round");
  },
);

NodeTest.test(
  "secret isolation, env sanitization and protected-path checks cannot be removed",
  () => {
    const secretInVerifyCandidate = mutate(
      "  verify_candidate:\n    name: Verify candidate in clean checkout",
      "  verify_candidate:\n    name: Verify candidate in clean checkout\n    env:\n      TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
    );
    expectError(
      secretInVerifyCandidate,
      "verify_candidate must not receive agent or GitHub secrets",
    );

    const secretInRoundVerify = mutate(
      "      - id: r1_verify\n        name: Verify round 1 candidate (clean environment, no secret)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 30\n        env:",
      "      - id: r1_verify\n        name: Verify round 1 candidate (clean environment, no secret)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 30\n        env:\n          TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
    );
    expectError(secretInRoundVerify, "r1_verify must not receive agent secrets");

    const secretInPublish = mutate(
      "    runs-on: ubuntu-24.04\n    timeout-minutes: 30\n    permissions:\n      actions: read\n      contents: write\n      issues: write\n    steps:\n      - name: Enforce final audit gate before release",
      "    runs-on: ubuntu-24.04\n    timeout-minutes: 30\n    permissions:\n      actions: read\n      contents: write\n      issues: write\n    steps:\n      - name: Enforce final audit gate before release\n        env:\n          TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
    );
    expectError(secretInPublish, "publish must not receive the agent secret");

    const auditWithoutEnvIsolation = mutate(
      "          ( timeout --kill-after=30 1800 env -i \\",
      "          ( timeout --kill-after=30 720 \\",
    );
    expectError(auditWithoutEnvIsolation, "r1_audit must use env -i and a fresh HOME/config");

    const auditWithoutSecret = mutate(
      "          TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}\n          TRULYOPEN_AGENT_MODEL_ID: ${{ steps.configure.outputs.model_id }}\n          OPENCODE_BIN: ${{ steps.toolchain.outputs.opencode_bin }}\n          AUTOMATION_DIR: ${{ runner.temp }}/trulyopen\n          EXPECTED_AUTOMATION_SHA: ${{ steps.automation_hash.outputs.tree }}\n        run: |\n          set -euo pipefail\n          unset OPENCODE_CONFIG_CONTENT OPENCODE_CONFIG_DIR OPENCODE_CONFIG\n          check_automation() {",
      "          TRULYOPEN_AGENT_MODEL_ID: ${{ steps.configure.outputs.model_id }}\n          OPENCODE_BIN: ${{ steps.toolchain.outputs.opencode_bin }}\n          AUTOMATION_DIR: ${{ runner.temp }}/trulyopen\n          EXPECTED_AUTOMATION_SHA: ${{ steps.automation_hash.outputs.tree }}\n        run: |\n          set -euo pipefail\n          unset OPENCODE_CONFIG_CONTENT OPENCODE_CONFIG_DIR OPENCODE_CONFIG\n          check_automation() {",
    );
    expectError(auditWithoutSecret, "r1_audit must receive the controlled agent API key");

    const noNoRename = baseWorkflow.replaceAll(
      "git diff --cached --no-renames --name-only -z",
      "git diff --cached --name-only",
    );
    expectError(noNoRename, "r1_commit must reject protected paths with null-safe no-renames diff");

    const noAssumeUnchanged = baseWorkflow.replaceAll(
      "Tracked files have hidden index flags (assume-unchanged/skip-worktree).",
      "Tracked files have hidden index flags.",
    );
    expectError(noAssumeUnchanged, "r1_commit must reject assume-unchanged/skip-worktree flags");

    const hooksEnabled = mutate(
      'git -c core.hooksPath=/dev/null commit -m "chore(trulyopen): audit round 1 fixes for ${UPSTREAM_TAG}"',
      'git commit -m "chore(trulyopen): audit round 1 fixes for ${UPSTREAM_TAG}"',
    );
    expectError(hooksEnabled, "r1_commit must disable git hooks");

    const unpinnedAction = mutate(
      "uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0",
      "uses: actions/checkout@v6 # v6.1.0",
    );
    expectError(unpinnedAction, "action is not pinned to a full commit SHA");

    const unguardedConfigPaths = baseWorkflow.replaceAll(
      '|| [[ "$path" =~ (^|/)(\\.opencode/|\\.agents/|\\.claude/|opencode\\.jsonc?$|AGENTS\\.md$|CLAUDE\\.md$) ]]',
      "|| false",
    );
    expectError(
      unguardedConfigPaths,
      "r1_commit must protect project OpenCode/instructions config paths",
    );

    const phaseBypass = mutate(
      "      - id: r1_audit\n        name: Audit round 1 (parallel A/B/C/D independent reviewers)\n        if: steps.audit_loop_init.outputs.continue == 'true'",
      "      - id: r1_audit\n        name: Audit round 1 (parallel A/B/C/D independent reviewers)\n        if: steps.audit_loop_init.outputs.continue == 'true' && needs.resolve.outputs.skip_agent != 'true'",
    );
    expectError(phaseBypass, "r1_audit must be gated on the audit loop condition");
  },
);

NodeTest.test(
  "audit timeout, baseline env and failure diagnostics diagnostics cannot regress",
  () => {
    const loweredSubagentTimeout = baseWorkflow.replaceAll(
      "timeout --kill-after=30 1800 env -i",
      "timeout --kill-after=30 720 env -i",
    );
    expectError(loweredSubagentTimeout, "r1_audit must timeout each subagent at 1800 seconds");

    const loweredAuditStepTimeout = mutate(
      "      - id: r1_audit\n        name: Audit round 1 (parallel A/B/C/D independent reviewers)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 45",
      "      - id: r1_audit\n        name: Audit round 1 (parallel A/B/C/D independent reviewers)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 25",
    );
    expectError(loweredAuditStepTimeout, "r1_audit step timeout must be 45 minutes");

    const missingShell = baseWorkflow.replaceAll(
      "SHELL=/bin/bash USER=runner LOGNAME=runner TERM=dumb TMPDIR=",
      "TMPDIR=",
    );
    expectError(missingShell, "r1_audit env -i must set SHELL=/bin/bash");

    const forbiddenGithubEnv = baseWorkflow.replaceAll(
      "                OPENCODE_DISABLE_FREE_MODELS=1 \\\n                TRULYOPEN_VERIFY_SCRIPT=",
      '                OPENCODE_DISABLE_FREE_MODELS=1 \\\n                GITHUB_TOKEN="$GH_TOKEN" \\\n                TRULYOPEN_VERIFY_SCRIPT=',
    );
    expectError(forbiddenGithubEnv, "r1_audit env -i must not receive GITHUB_");

    const missingDiagnostics = mutate(
      '          node "$AUTOMATION_DIR/audit-gate.mjs" diagnostics --dir "$diag_dir" --out "$report_dir/diagnostics.json" --sha "$sha" --round 1\n',
      "",
    );
    expectError(
      missingDiagnostics,
      "r1_audit must write sanitized failure diagnostics before exiting",
    );

    const missingTimingField = baseWorkflow.replaceAll('"duration_seconds":%d', '"duration":%d');
    expectError(missingTimingField, "r1_audit must record per-dimension duration_seconds");

    const unsafePrepareTimeout = mutate(
      "    timeout-minutes: 360\n    permissions:\n      actions: read\n      contents: read\n    outputs:",
      "    timeout-minutes: 420\n    permissions:\n      actions: read\n      contents: read\n    outputs:",
    );
    expectError(
      unsafePrepareTimeout,
      "prepare job timeout must not exceed the 360-minute GitHub-hosted job cap",
    );
  },
);
