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
  validateWorkflowText,
} from "./verify-workflow.mjs";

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
      "if: steps.audit_loop_init.outputs.continue == 'true' && steps.r1_validate.outputs.issues_found == 'true'\n        shell: bash\n        timeout-minutes: 130",
      "if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 130",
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
      "      - id: r1_verify\n        name: Verify round 1 candidate (clean environment, no secret)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 60\n        env:",
      "      - id: r1_verify\n        name: Verify round 1 candidate (clean environment, no secret)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 60\n        env:\n          TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
    );
    expectError(secretInRoundVerify, "r1_verify must not receive agent secrets");

    const secretInPublish = mutate(
      "  publish:\n    name: Publish trulyopen release",
      "  publish:\n    name: Publish trulyopen release\n    env:\n      TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}",
    );
    expectError(secretInPublish, "publish must not receive the agent secret");

    const auditWithoutEnvIsolation = mutate(
      "                timeout --kill-after=30 5400 env -i \\",
      "                timeout --kill-after=30 5400 \\",
    );
    expectError(auditWithoutEnvIsolation, "r1_audit must use env -i and a fresh HOME/config");

    const auditWithoutSecret = mutate(
      "          TRULYOPEN_AGENT_API_KEY: ${{ secrets.TRULYOPEN_AGENT_API_KEY }}\n          TRULYOPEN_AGENT_MODEL_ID: ${{ steps.configure.outputs.model_id }}\n          OPENCODE_BIN: ${{ steps.toolchain.outputs.opencode_bin }}\n          AUTOMATION_DIR: ${{ runner.temp }}/trulyopen\n          EXPECTED_AUTOMATION_SHA: ${{ steps.automation_hash.outputs.runtime }}\n        run: |\n          set -euo pipefail\n          unset OPENCODE_CONFIG_CONTENT OPENCODE_CONFIG_DIR OPENCODE_CONFIG\n          check_automation() {",
      "          TRULYOPEN_AGENT_MODEL_ID: ${{ steps.configure.outputs.model_id }}\n          OPENCODE_BIN: ${{ steps.toolchain.outputs.opencode_bin }}\n          AUTOMATION_DIR: ${{ runner.temp }}/trulyopen\n          EXPECTED_AUTOMATION_SHA: ${{ steps.automation_hash.outputs.runtime }}\n        run: |\n          set -euo pipefail\n          unset OPENCODE_CONFIG_CONTENT OPENCODE_CONFIG_DIR OPENCODE_CONFIG\n          check_automation() {",
    );
    expectError(auditWithoutSecret, "r1_audit must receive the controlled agent API key");

    const noNoRename = baseWorkflow.replaceAll(
      "git diff --cached --no-renames --name-only -z",
      "git diff --cached --name-only",
    );
    expectError(noNoRename, "r1_commit must reject protected paths with null-safe no-renames diff");

    const noAssumeUnchanged = baseWorkflow.replaceAll('tag == "S" && path', 'tag == "X" && path');
    expectError(
      noAssumeUnchanged,
      "r1_commit must reject assume-unchanged and skip-worktree flags",
    );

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
      "opencode\\.jsonc?$",
      "no-opencode-json-config",
    );
    expectError(
      unguardedConfigPaths,
      "r1_commit must protect project OpenCode/instructions and pnpm config paths",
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
      "timeout --kill-after=30 5400 env -i",
      "timeout --kill-after=30 1800 env -i",
    );
    expectError(loweredSubagentTimeout, "r1_audit must timeout each subagent at 5400 seconds");

    const loweredAuditStepTimeout = mutate(
      "      - id: r1_audit\n        name: Audit round 1 (parallel A/B/C/D independent reviewers)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 100",
      "      - id: r1_audit\n        name: Audit round 1 (parallel A/B/C/D independent reviewers)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 25",
    );
    expectError(loweredAuditStepTimeout, "r1_audit step timeout must be 100 minutes");

    const missingShell = baseWorkflow.replaceAll(
      "SHELL=/bin/bash USER=runner LOGNAME=runner TERM=dumb TMPDIR=",
      "TMPDIR=",
    );
    expectError(missingShell, "r1_audit env -i must set SHELL=/bin/bash");

    const forbiddenGithubEnv = baseWorkflow.replaceAll(
      '                  OPENCODE_DISABLE_FREE_MODELS=1 \\\n                  PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright" \\\n                  TRULYOPEN_VERIFY_SCRIPT=',
      '                  OPENCODE_DISABLE_FREE_MODELS=1 \\\n                  GITHUB_TOKEN="$GH_TOKEN" \\\n                  PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright" \\\n                  TRULYOPEN_VERIFY_SCRIPT=',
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

NodeTest.test("C/D security and gate fixes are locked by static invariants", () => {
  const configOutsideHash = baseWorkflow.replaceAll(
    "agent-config/opencode/opencode.json",
    "not-the-agent-config.json",
  );
  expectError(configOutsideHash, "automation_hash must hash the generated agent provider config");

  const hashBeforeConfigure = mutate(
    "      - id: automation_hash\n        name: Record automation checksums",
    "      - id: moved_hash\n        name: Record automation checksums",
  );
  expectError(
    hashBeforeConfigure,
    "automation_hash must run after configure/preflight (so agent-config is hashed) and before any agent/audit step",
  );

  const missingGithubUnset = baseWorkflow.replaceAll(
    "unset GITHUB_ENV GITHUB_PATH GITHUB_OUTPUT GITHUB_STEP_SUMMARY",
    "unset GITHUB_PATH",
  );
  expectError(
    missingGithubUnset,
    "r1_verify must clear GitHub file-command variables before candidate code",
  );

  const missingCandidateGuard = mutate(
    "      - id: candidate_guard\n        name: Validate candidate history and protected paths",
    "      - id: disabled_candidate_guard\n        name: Validate candidate history and protected paths",
  );
  expectError(missingCandidateGuard, "prepare step candidate_guard is missing");

  const candidateGuardNoProtected = mutate(
    '          done < <(git diff --no-renames --name-only -z "${base_sha}..${head_sha}")',
    "          done < <(true)",
  );
  expectError(
    candidateGuardNoProtected,
    "candidate_guard must enforce protected path allowlist over the full candidate diff",
  );

  const missingPruneStep = mutate(
    "      - id: prune_reports\n        name: Prune sanitized audit report directory",
    "      - id: disabled_prune_reports\n        name: Prune sanitized audit report directory",
  );
  expectError(missingPruneStep, "prune_reports step is missing");

  const uploadIgnoresPrune = mutate(
    "        if: always() && steps.prune_reports.outcome == 'success'",
    "        if: always()",
  );
  expectError(
    uploadIgnoresPrune,
    "sanitized audit report upload must use if: always() gated on successful report pruning",
  );

  const verifyCandidateNoDepth = mutate(
    '            git fetch --no-tags --depth=40 origin "${SOURCE_SHA}"',
    '            git fetch --no-tags --depth=1 origin "${SOURCE_SHA}"',
  );
  expectError(
    verifyCandidateNoDepth,
    "verify_candidate must enforce strict ancestry/count/linearity for both candidate modes",
  );

  const verifyCandidateNoProtected = mutate(
    '          done < <(git diff --no-renames --name-only -z "${base_sha}..${SOURCE_SHA}")',
    "          done < <(true)",
  );
  expectError(
    verifyCandidateNoProtected,
    "verify_candidate must enforce protected paths for both candidate modes",
  );

  const pushSourceNoProtected = mutate(
    '          done < <(git diff --no-renames --name-only -z "${upstream_sha}..${SOURCE_SHA}")',
    "          done < <(true)",
  );
  expectError(pushSourceNoProtected, "push_source must re-check protected paths before pushing");
});

NodeTest.test(
  "verify-repo and verify.mjs include the audit-mandated package and scan coverage",
  () => {
    const verifyRepo = NodeFS.readFileSync(NodePath.join(here, "verify-repo.sh"), "utf8");
    const verifyScript = NodeFS.readFileSync(NodePath.join(here, "verify.mjs"), "utf8");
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
      "apps/marketing/scripts",
      "apps/desktop/gnome-extension",
      "apps/docs",
      "infra/relay/src",
      "apps/mobile/modules",
      "apps/mobile-nitro/ios",
      "apps/mobile-nitro/android",
      "scripts/install.sh",
      "scripts/install.ps1",
      "scripts/npm-launcher/t3.mjs",
      "packaging/aur/scripts/release.sh",
      "packaging/aur/t3code-bin/PKGBUILD",
      "apps/marketing/src/pages/privacy-policy.astro",
      "apps/web/src/legalLinks.ts",
      "apps/mobile/src/features/settings/lib/legal-document-url.ts",
      "docs/README.md",
      "docs/internals/08_product-analytics.md",
      "docs/operations/05_relay-observability.md",
      '".astro"',
    ]) {
      NodeAssert.ok(
        verifyScript.includes(required),
        `verify.mjs must include scan coverage ${required}`,
      );
    }
    NodeAssert.equal(
      verifyScript.includes(
        'if (relPath === "apps/marketing/src/pages/privacy-policy.astro") return false;',
      ),
      false,
      "privacy policy must be scanned with targeted legal assertions instead of excluded",
    );
    const auditGate = NodeFS.readFileSync(NodePath.join(here, "audit-gate.mjs"), "utf8");
    NodeAssert.equal(
      auditGate.includes("changed_files"),
      false,
      "repair summary must not record raw file names",
    );
    NodeAssert.ok(auditGate.includes("changed_file_count"));
    NodeAssert.ok(auditGate.includes("prohibited credential material"));
    NodeAssert.ok(auditGate.includes("scrubEnvAssignments"));
    NodeAssert.ok(auditGate.includes("commandPrune"));
  },
);

NodeTest.test("hidden index flag guard unquotes git ls-files output", () => {
  const unquotedRemoved = baseWorkflow.replaceAll('sub(/^"/, "", path); ', "");
  expectError(unquotedRemoved, "hidden index flag checks must unquote git ls-files paths");
});

NodeTest.test(
  "publish scanner, protected pnpm config and verify_candidate isolation are locked",
  () => {
    const missingScanner = baseWorkflow.replaceAll(
      'node "$AUTOMATION_DIR/scan-telemetry.mjs" --root "$scan_dir"',
      'grep -ralE "posthog\\.com" "$scan_dir"',
    );
    expectError(missingScanner, "publish must run the precise scan-telemetry.mjs scanner");

    const missingPnpmConfig = baseWorkflow.replaceAll(
      "|\\.pnpmfile\\.cjs$|pnpmfile\\.cjs$|\\.npmrc$",
      "",
    );
    expectError(
      missingPnpmConfig,
      "r1_commit must protect project OpenCode/instructions and pnpm config paths",
    );

    const missingTrustedPath = mutate(
      "      - name: Verify clean checkout\n        shell: bash\n        env:\n          PATH: ${{ steps.toolchain.outputs.path }}:${{ github.workspace }}/node_modules/.bin",
      "      - name: Verify clean checkout\n        shell: bash\n        env:",
    );
    expectError(missingTrustedPath, "verify_candidate clean verification must use trusted PATH");

    const verifyCandidateStart = baseWorkflow.indexOf("  verify_candidate:\n");
    const missingToolchainStep =
      baseWorkflow.slice(0, verifyCandidateStart) +
      baseWorkflow
        .slice(verifyCandidateStart)
        .replace(
          "      - id: toolchain\n        name: Capture trusted tool paths",
          "      - id: broken_toolchain\n        name: Capture trusted tool paths",
        );
    expectError(
      missingToolchainStep,
      "verify_candidate must capture a trusted toolchain before installing dependencies",
    );

    const missingPruneState = mutate(
      'node "$AUTOMATION_DIR/audit-gate.mjs" prune --dir "$AUTOMATION_DIR/audit-report" --state "$AUTOMATION_DIR/loop-state.json"',
      'node "$AUTOMATION_DIR/audit-gate.mjs" prune --dir "$AUTOMATION_DIR/audit-report"',
    );
    expectError(
      missingPruneState,
      "prune_reports must remove non-allowlisted files via audit-gate prune with state",
    );

    const untrustedIssueFilter = baseWorkflow.replaceAll(
      "--json number,author,body",
      "--json number",
    );
    expectError(
      untrustedIssueFilter,
      "resolve failure-issue skip check must inspect author and body",
    );

    const loweredRepairTimeout = baseWorkflow.replaceAll(
      "timeout --kill-after=30 7200 env -i",
      "timeout --kill-after=30 1200 env -i",
    );
    expectError(loweredRepairTimeout, "r1_repair must use env -i with a 7200-second timeout");

    const loweredVerifyTimeout = mutate(
      "      - id: r1_verify\n        name: Verify round 1 candidate (clean environment, no secret)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 60",
      "      - id: r1_verify\n        name: Verify round 1 candidate (clean environment, no secret)\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 30",
    );
    expectError(loweredVerifyTimeout, "r1_verify timeout must be 60 minutes");
  },
);

NodeTest.test("thickened prompt documents and all 15 repair prompts are locked", () => {
  const auditText = NodeFS.readFileSync(NodePath.join(here, "AUDIT.md"), "utf8");
  const deText = NodeFS.readFileSync(NodePath.join(here, "DE-TELEMETRY.md"), "utf8");
  NodeAssert.deepEqual(validatePromptDocs({ auditText, deText }), []);
  expectError(
    baseWorkflow.replaceAll(
      "Prioritize blocker and high findings first",
      "Handle findings eventually",
    ),
    "r1_repair prompt must include required phrase: Prioritize blocker and high findings first",
  );
  expectError(
    baseWorkflow.replaceAll(
      "You are an independent auditor in release audit round",
      "Review round",
    ),
    "r1_audit prompt header must include required phrase: You are an independent auditor in release audit round",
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
  "audit report reset ordering and trusted failure-issue filtering are enforced",
  () => {
    const reversedReset = baseWorkflow.replaceAll(
      '          rm -rf "$report_dir"\n          mkdir -p "$report_dir"\n          node "$AUTOMATION_DIR/audit-gate.mjs" begin-round --state "$AUTOMATION_DIR/loop-state.json" --round 1 --sha "$sha" --report-dir "$AUTOMATION_DIR/audit-report"\n          check_automation\n          node "$AUTOMATION_DIR/audit-gate.mjs" diagnostics',
      '          check_automation\n          rm -rf "$report_dir"\n          mkdir -p "$report_dir"\n          node "$AUTOMATION_DIR/audit-gate.mjs" begin-round --state "$AUTOMATION_DIR/loop-state.json" --round 1 --sha "$sha" --report-dir "$AUTOMATION_DIR/audit-report"\n          node "$AUTOMATION_DIR/audit-gate.mjs" diagnostics',
    );
    expectError(
      reversedReset,
      "r1_audit must clear the report directory before check_automation/diagnostics",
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
    NodeAssert.equal(runFilter([spoof]), "", "public issue must not suppress scheduled runs");
    NodeAssert.equal(runFilter([spoof, trusted]), "1");
  },
);

NodeTest.test("verify_candidate setup env and published prompt/scan files are locked", () => {
  const missingSetupEnv = baseWorkflow.replaceAll(
    '          BASH_ENV: ""\n          NODE_OPTIONS: ""\n          LD_PRELOAD: ""\n          GITHUB_ENV: ""',
    '          GITHUB_ENV: ""',
  );
  expectError(
    missingSetupEnv,
    "verify_candidate Setup dependencies must clear BASH_ENV/NODE_OPTIONS/LD_PRELOAD",
  );
  const missingFileCommandIsolation = baseWorkflow.replaceAll('GITHUB_ENV: ""', "");
  expectError(
    missingFileCommandIsolation,
    "verify_candidate dependency install must isolate GitHub file-command variables",
  );
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(here, "scan-telemetry.mjs")));
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(here, "package-lifecycle-guard.mjs")));
});

NodeTest.test("audit subagent retry and sanitized error summary are locked", () => {
  expectError(
    baseWorkflow.replaceAll("attempt <= 2", "attempt <= 1"),
    "r1_audit must retry failed subagents once",
  );
  expectError(
    baseWorkflow.replaceAll(
      'node "$AUTOMATION_DIR/audit-gate.mjs" error-summary --raw-dir "$raw_dir" --round 1 || true',
      "true",
    ),
    "r1_audit must emit a sanitized error summary on failure",
  );
});

NodeTest.test("non-interactive agent tools are denied in generated provider config", () => {
  for (const tool of ["question", "websearch", "webfetch"]) {
    expectError(
      mutate(`                ${tool}: "deny"`, `                ${tool}: "allow"`),
      `configure must deny the ${tool} tool for non-interactive runs`,
    );
  }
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
  const releaseDesktopPath = NodePath.resolve(here, "../workflows/release-desktop.yml");
  const setupActionPath = NodePath.resolve(here, "../actions/setup-ci-deps/action.yml");
  // The workflow self-test staging directory contains only automation files, not the other
  // repository workflows/actions; validate them when present in the repository checkout.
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

NodeTest.test("pending audit round registration and lifecycle guards cannot be removed", () => {
  expectError(
    baseWorkflow.replaceAll(
      'node "$AUTOMATION_DIR/package-lifecycle-guard.mjs" --root . --cached',
      "true",
    ),
    "r1_commit must reject lifecycle script changes in nested package.json",
  );
  expectError(
    mutate(
      "      - id: r1_validate\n        name: Validate audit round 1 reports\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 10",
      "      - id: r1_validate\n        name: Validate audit round 1 reports\n        if: steps.audit_loop_init.outputs.continue == 'true'\n        shell: bash\n        timeout-minutes: 5",
    ),
    "r1_validate timeout must be 10 minutes",
  );
  expectError(
    baseWorkflow.replace(
      'node "$AUTOMATION_DIR/audit-gate.mjs" begin-round --state "$AUTOMATION_DIR/loop-state.json" --round 1 --sha "$sha" --report-dir "$AUTOMATION_DIR/audit-report"',
      "true",
    ),
    "r1_audit must register the pending audited round before launching agents",
  );
});

NodeTest.test("release workflow has no scheduled trigger that GitHub disables on forks", () => {
  NodeAssert.equal(/^\s+schedule:\s*$/m.test(baseWorkflow), false);
  NodeAssert.equal(/^\s+-\s+cron:\s*/m.test(baseWorkflow), false);
  NodeAssert.ok(/^on:\s*$\n\s+workflow_dispatch:\s*$/m.test(baseWorkflow));
});
