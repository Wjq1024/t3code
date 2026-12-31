import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  DIMENSIONS,
  MIN_AUDIT_ROUNDS,
  finalGate,
  initialState,
  recordRound,
  validateReport,
} from "./audit-gate.mjs";

const SCRIPT = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "audit-gate.mjs",
);
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

const makeTemp = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "trulyopen-audit-"));

const writeJson = (file, value) => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

const makeReport = ({
  round = 1,
  dimension = "A",
  sha = SHA_A,
  status = "clean",
  findings = [],
  summary = "Independent review completed with sanitized evidence.",
  verification = ["node .github/trulyopen/verify.mjs --root .: passed"],
} = {}) => ({
  round,
  dimension,
  candidate_sha: sha,
  status,
  summary,
  verification,
  findings,
});

const runCli = (args, env = {}) =>
  NodeChildProcess.spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });

const writeRoundReports = (reportRoot, round, sha, { issues = false, secret = "" } = {}) => {
  const roundDir = NodePath.join(reportRoot, `round-${round}`);
  NodeFS.mkdirSync(roundDir, { recursive: true });
  for (const dimension of DIMENSIONS) {
    const findings =
      issues && dimension === "B"
        ? [
            {
              severity: "high",
              status: "real",
              summary: `Real issue${secret ? ` leaked ${secret}` : ""}`,
              evidence: "apps/example.ts:10",
              fix: "Remove the issue in this round.",
            },
          ]
        : [
            {
              severity: "low",
              status: "retained",
              summary: "User-configured local OTLP export is intentionally retained.",
              evidence: "docs/user/telemetry.md:1",
              justification: "Explicit user-configured diagnostic export is allowed.",
            },
          ];
    writeJson(
      NodePath.join(roundDir, `report-${dimension}.json`),
      makeReport({
        round,
        dimension,
        sha,
        status: issues && dimension === "B" ? "issues_found" : "clean",
        findings,
      }),
    );
  }
  return roundDir;
};

const runEvaluate = (reportDir, round, sha, scratch) => {
  const findingsOut = NodePath.join(scratch, `findings-${round}.md`);
  const githubOutput = NodePath.join(scratch, `evaluate-${round}.out`);
  const result = runCli([
    "evaluate",
    "--report-dir",
    reportDir,
    "--sha",
    sha,
    "--round",
    String(round),
    "--findings-out",
    findingsOut,
    "--summary-dir",
    reportDir,
    "--github-output",
    githubOutput,
  ]);
  NodeAssert.equal(result.status, 0, result.stderr);
  return { findingsOut, githubOutput };
};

const runRecordRound = ({
  stateFile,
  reportRoot,
  round,
  target,
  max,
  auditedSha,
  head,
  issues,
  repairFiles,
  githubOutput,
}) => {
  const args = [
    "record-round",
    "--state",
    stateFile,
    "--round",
    String(round),
    "--target",
    String(target),
    "--max",
    String(max),
    "--audited-sha",
    auditedSha,
    "--head",
    head,
    "--issues",
    issues ? "true" : "false",
    "--report-dir",
    reportRoot,
    "--repair-files",
    repairFiles,
    "--github-output",
    githubOutput,
  ];
  return runCli(args);
};

NodeTest.test(
  "validateReport enforces schema, status consistency and retained justification",
  () => {
    const clean = validateReport(makeReport(), { sha: SHA_A, round: 1, dimension: "A" });
    NodeAssert.deepEqual(clean.errors, []);
    NodeAssert.equal(clean.issuesFound, false);

    const wrongSha = validateReport(makeReport({ sha: SHA_B }), {
      sha: SHA_A,
      round: 1,
      dimension: "A",
    });
    NodeAssert.ok(wrongSha.errors.some((error) => error.includes("does not match audited")));

    const wrongRound = validateReport(makeReport({ round: 2 }), {
      sha: SHA_A,
      round: 1,
      dimension: "A",
    });
    NodeAssert.ok(wrongRound.errors.some((error) => error.includes("round must be 1")));

    const wrongDimension = validateReport(makeReport({ dimension: "C" }), {
      sha: SHA_A,
      round: 1,
      dimension: "A",
    });
    NodeAssert.ok(wrongDimension.errors.some((error) => error.includes("dimension must be A")));

    const cleanWithReal = validateReport(
      makeReport({
        findings: [{ severity: "medium", status: "real", summary: "real", evidence: "file.ts:1" }],
      }),
      { sha: SHA_A, round: 1, dimension: "A" },
    );
    NodeAssert.ok(
      cleanWithReal.errors.some((error) => error.includes("clean report cannot contain real")),
    );

    const issuesWithoutReal = validateReport(makeReport({ status: "issues_found" }), {
      sha: SHA_A,
      round: 1,
      dimension: "A",
    });
    NodeAssert.ok(
      issuesWithoutReal.errors.some((error) => error.includes("issues_found report must contain")),
    );

    const unjustified = validateReport(
      makeReport({
        findings: [
          { severity: "low", status: "retained", summary: "retained", evidence: "file.ts:1" },
        ],
      }),
      { sha: SHA_A, round: 1, dimension: "A" },
    );
    NodeAssert.ok(unjustified.errors.some((error) => error.includes("justification is required")));

    const highRetained = validateReport(
      makeReport({
        findings: [
          {
            severity: "high",
            status: "retained",
            summary: "high retained",
            evidence: "file.ts:1",
            justification: "unsafe",
          },
        ],
      }),
      { sha: SHA_A, round: 1, dimension: "A" },
    );
    NodeAssert.ok(highRetained.errors.some((error) => error.includes("cannot be retained")));

    const envDump = validateReport(makeReport({ summary: "PATH=/usr/bin\nHOME=/root" }), {
      sha: SHA_A,
      round: 1,
      dimension: "A",
    });
    NodeAssert.ok(envDump.errors.some((error) => error.includes("raw environment variable dump")));
  },
);

NodeTest.test(
  "recordRound rejects targets below 5 and requires every round to start from the previous candidate",
  () => {
    NodeAssert.throws(
      () =>
        recordRound(initialState(SHA_A, 10), {
          target: MIN_AUDIT_ROUNDS - 1,
          max: 10,
          round: 1,
          auditedSha: SHA_A,
          head: SHA_A,
          issuesFound: false,
        }),
      /at least 5/,
    );

    NodeAssert.throws(
      () =>
        recordRound(initialState(SHA_A, 4), {
          target: 5,
          max: 4,
          round: 1,
          auditedSha: SHA_A,
          head: SHA_A,
          issuesFound: false,
        }),
      /invalid audit max rounds/,
    );

    let state = null;
    for (let round = 1; round <= MIN_AUDIT_ROUNDS; round += 1) {
      const result = recordRound(state, {
        target: MIN_AUDIT_ROUNDS,
        max: 10,
        round,
        auditedSha: SHA_A,
        head: SHA_A,
        issuesFound: false,
      });
      state = result.state;
      NodeAssert.equal(result.state.passed, round >= MIN_AUDIT_ROUNDS);
    }
    NodeAssert.deepEqual(finalGate(state, SHA_A), []);
    NodeAssert.ok(finalGate(state, SHA_B).some((error) => error.includes("does not match")));

    const first = recordRound(null, {
      target: 5,
      max: 10,
      round: 1,
      auditedSha: SHA_A,
      head: SHA_B,
      issuesFound: true,
    });
    NodeAssert.throws(
      () =>
        recordRound(first.state, {
          target: 5,
          max: 10,
          round: 2,
          auditedSha: SHA_A,
          head: SHA_A,
          issuesFound: false,
        }),
      /must start from the previous round candidate/,
    );
    NodeAssert.throws(
      () =>
        recordRound(null, {
          target: 5,
          max: 10,
          round: 1,
          auditedSha: SHA_A,
          head: SHA_A,
          issuesFound: true,
        }),
      /no new candidate commit/,
    );
    NodeAssert.throws(
      () =>
        recordRound(null, {
          target: 5,
          max: 10,
          round: 1,
          auditedSha: SHA_A,
          head: SHA_B,
          issuesFound: false,
        }),
      /candidate changed after audit/,
    );
  },
);

NodeTest.test(
  "round 5 findings require an extra round 6 and only a clean final candidate passes",
  () => {
    let state = null;
    for (let round = 1; round <= 4; round += 1) {
      state = recordRound(state, {
        target: 5,
        max: 10,
        round,
        auditedSha: SHA_A,
        head: SHA_A,
        issuesFound: false,
      }).state;
    }
    const round5 = recordRound(state, {
      target: 5,
      max: 10,
      round: 5,
      auditedSha: SHA_A,
      head: SHA_B,
      issuesFound: true,
      repairSummary: {
        round: 5,
        commit: SHA_B,
        changed_files: ["apps/example.ts"],
        fixed_findings: [{ dimension: "B", severity: "high", summary: "Real issue" }],
      },
    });
    NodeAssert.equal(round5.continueLoop, true);
    NodeAssert.equal(round5.state.passed, false);
    NodeAssert.equal(round5.state.rounds_completed, 5);
    NodeAssert.equal(round5.state.clean_round, null);
    NodeAssert.ok(finalGate(round5.state, SHA_B).some((error) => error.includes("did not pass")));

    const round6 = recordRound(round5.state, {
      target: 5,
      max: 10,
      round: 6,
      auditedSha: SHA_B,
      head: SHA_B,
      issuesFound: false,
    });
    NodeAssert.equal(round6.continueLoop, false);
    NodeAssert.equal(round6.state.passed, true);
    NodeAssert.equal(round6.state.clean_round, 6);
    NodeAssert.equal(round6.state.clean_sha, SHA_B);
    NodeAssert.deepEqual(finalGate(round6.state, SHA_B), []);
    NodeAssert.ok(finalGate(round6.state, SHA_A).some((error) => error.includes("does not match")));
  },
);

NodeTest.test("exceeding the configured maximum without a clean round fails closed", () => {
  let state = null;
  let previous = SHA_A;
  for (let round = 1; round <= 6; round += 1) {
    const next = String(round + 1)
      .repeat(40)
      .slice(0, 40);
    const result = recordRound(state, {
      target: 5,
      max: 6,
      round,
      auditedSha: previous,
      head: next,
      issuesFound: true,
    });
    state = result.state;
    previous = next;
    if (round < 6) {
      NodeAssert.equal(result.continueLoop, true);
      NodeAssert.equal(result.error, undefined);
    } else {
      NodeAssert.equal(result.continueLoop, false);
      NodeAssert.match(result.error, /no clean audit round after 6 rounds/);
      NodeAssert.equal(result.state.stopped, true);
      NodeAssert.equal(result.state.passed, false);
      NodeAssert.ok(finalGate(result.state, previous).length > 0);
    }
  }
});

NodeTest.test(
  "sanitize redacts secrets/tokens, strips raw logs and rejects environment dumps",
  () => {
    const scratch = makeTemp();
    const rawDir = NodePath.join(scratch, "raw");
    const outDir = NodePath.join(scratch, "out");
    const apiKey = "sk-test-super-secret-api-key-123456";
    const leakedToken = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
    for (const dimension of DIMENSIONS) {
      writeJson(
        NodePath.join(rawDir, `report-${dimension}.json`),
        makeReport({
          dimension,
          status: dimension === "B" ? "issues_found" : "clean",
          summary: dimension === "A" ? `summary contains ${apiKey} and ${leakedToken}` : "ok",
          findings:
            dimension === "B"
              ? [
                  {
                    severity: "high",
                    status: "real",
                    summary: `leaked ${apiKey}`,
                    evidence: `token ${leakedToken}`,
                    fix: "rotate",
                  },
                ]
              : [],
        }),
      );
    }
    const result = runCli(
      ["sanitize", "--raw-dir", rawDir, "--out-dir", outDir, "--sha", SHA_A, "--round", "1"],
      { TRULYOPEN_AGENT_API_KEY: apiKey },
    );
    NodeAssert.equal(result.status, 0, result.stderr);
    for (const dimension of DIMENSIONS) {
      const rawFile = NodePath.join(rawDir, `report-${dimension}.json`);
      NodeAssert.equal(NodeFS.existsSync(rawFile), false, "raw report files must be removed");
      const text = NodeFS.readFileSync(NodePath.join(outDir, `report-${dimension}.json`), "utf8");
      NodeAssert.equal(text.includes(apiKey), false);
      NodeAssert.equal(text.includes(leakedToken), false);
      const parsed = JSON.parse(text);
      NodeAssert.equal(parsed.candidate_sha, SHA_A);
      NodeAssert.equal(parsed.round, 1);
    }
    const reportA = NodeFS.readFileSync(NodePath.join(outDir, "report-A.json"), "utf8");
    NodeAssert.match(reportA, /\[REDACTED_API_KEY\]/);
    NodeAssert.match(reportA, /\[REDACTED_TOKEN\]/);

    const envRaw = NodePath.join(scratch, "env-raw");
    const envOut = NodePath.join(scratch, "env-out");
    for (const dimension of DIMENSIONS) {
      writeJson(
        NodePath.join(envRaw, `report-${dimension}.json`),
        makeReport({
          dimension,
          summary: dimension === "C" ? "PATH=/usr/bin\nHOME=/root" : "ok",
        }),
      );
    }
    const envResult = runCli([
      "sanitize",
      "--raw-dir",
      envRaw,
      "--out-dir",
      envOut,
      "--sha",
      SHA_A,
      "--round",
      "1",
    ]);
    NodeAssert.notEqual(envResult.status, 0);
    NodeAssert.match(envResult.stderr, /raw environment variable dump/);
  },
);

NodeTest.test(
  "CLI loop records sanitized reports, repair summaries and enforces the final SHA gate",
  () => {
    const scratch = makeTemp();
    const stateFile = NodePath.join(scratch, "loop-state.json");
    const reportRoot = NodePath.join(scratch, "audit-report");
    const githubOutput = NodePath.join(scratch, "record.out");
    const repairFiles = NodePath.join(scratch, "repaired-files.txt");
    NodeFS.writeFileSync(repairFiles, "apps/example.ts\nscripts/install.sh\n");

    // Rounds 1-4 are clean on SHA_A; round 5 finds a real issue and repairs to SHA_B.
    for (let round = 1; round <= 4; round += 1) {
      const roundDir = writeRoundReports(reportRoot, round, SHA_A);
      runEvaluate(roundDir, round, SHA_A, scratch);
      const record = runRecordRound({
        stateFile,
        reportRoot,
        round,
        target: 5,
        max: 10,
        auditedSha: SHA_A,
        head: SHA_A,
        issues: false,
        repairFiles,
        githubOutput,
      });
      NodeAssert.equal(record.status, 0, record.stderr);
      NodeAssert.match(NodeFS.readFileSync(githubOutput, "utf8"), /passed=false/);
    }
    const round5Dir = writeRoundReports(reportRoot, 5, SHA_A, { issues: true });
    runEvaluate(round5Dir, 5, SHA_A, scratch);
    const record5 = runRecordRound({
      stateFile,
      reportRoot,
      round: 5,
      target: 5,
      max: 10,
      auditedSha: SHA_A,
      head: SHA_B,
      issues: true,
      repairFiles,
      githubOutput,
    });
    NodeAssert.equal(record5.status, 0, record5.stderr);
    NodeAssert.match(NodeFS.readFileSync(githubOutput, "utf8"), /continue=true/);
    const repairSummary = JSON.parse(
      NodeFS.readFileSync(NodePath.join(round5Dir, "repair-summary.json"), "utf8"),
    );
    NodeAssert.equal(repairSummary.commit, SHA_B);
    NodeAssert.deepEqual(repairSummary.changed_files, ["apps/example.ts", "scripts/install.sh"]);
    NodeAssert.equal(repairSummary.fixed_findings.length, 1);
    NodeAssert.match(
      NodeFS.readFileSync(NodePath.join(round5Dir, "summary.md"), "utf8"),
      /Repair summary/,
    );

    const round6Dir = writeRoundReports(reportRoot, 6, SHA_B);
    runEvaluate(round6Dir, 6, SHA_B, scratch);
    const record6 = runRecordRound({
      stateFile,
      reportRoot,
      round: 6,
      target: 5,
      max: 10,
      auditedSha: SHA_B,
      head: SHA_B,
      issues: false,
      repairFiles,
      githubOutput,
    });
    NodeAssert.equal(record6.status, 0, record6.stderr);
    NodeAssert.match(NodeFS.readFileSync(githubOutput, "utf8"), /passed=true/);

    const finalOutput = NodePath.join(scratch, "final.out");
    const finalResult = runCli([
      "final-gate",
      "--state",
      stateFile,
      "--head",
      SHA_B,
      "--report-dir",
      reportRoot,
      "--github-output",
      finalOutput,
    ]);
    NodeAssert.equal(finalResult.status, 0, finalResult.stderr);
    const finalOut = NodeFS.readFileSync(finalOutput, "utf8");
    NodeAssert.match(finalOut, new RegExp(`audited_sha=${SHA_B}`));
    NodeAssert.match(finalOut, /rounds_completed=6/);
    NodeAssert.match(finalOut, /clean_round=6/);

    const wrongHead = runCli([
      "final-gate",
      "--state",
      stateFile,
      "--head",
      SHA_C,
      "--report-dir",
      reportRoot,
    ]);
    NodeAssert.notEqual(wrongHead.status, 0);
    NodeAssert.match(wrongHead.stderr, /does not match the last clean audit SHA/);

    // Missing repair summary for the fixed issue round invalidates the audit record.
    NodeFS.rmSync(NodePath.join(reportRoot, "round-5", "repair-summary.json"));
    const missingRepair = runCli([
      "final-gate",
      "--state",
      stateFile,
      "--head",
      SHA_B,
      "--report-dir",
      reportRoot,
    ]);
    NodeAssert.notEqual(missingRepair.status, 0);
    NodeAssert.match(missingRepair.stderr, /repair-summary\.json/);
  },
);

NodeTest.test("diagnostics command emits only sanitized per-dimension timing/exit metadata", () => {
  const scratch = makeTemp();
  const diagDir = NodePath.join(scratch, "diagnostics");
  NodeFS.mkdirSync(diagDir, { recursive: true });
  const rows = {
    A: { exit_code: 0, timed_out: false, duration_seconds: 21 },
    B: { exit_code: 124, timed_out: true, duration_seconds: 1800 },
    C: { exit_code: 1, timed_out: false, duration_seconds: 7 },
    D: { exit_code: 127, timed_out: false, duration_seconds: 2 },
  };
  for (const [dimension, row] of Object.entries(rows)) {
    writeJson(NodePath.join(diagDir, `dim-${dimension}.json`), {
      dimension,
      started_at: "2027-01-01T00:00:00Z",
      ended_at: "2027-01-01T00:01:00Z",
      ...row,
    });
  }
  const out = NodePath.join(scratch, "diagnostics.json");
  const result = runCli([
    "diagnostics",
    "--dir",
    diagDir,
    "--out",
    out,
    "--sha",
    SHA_A,
    "--round",
    "1",
  ]);
  NodeAssert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(NodeFS.readFileSync(out, "utf8"));
  NodeAssert.deepEqual(Object.keys(summary).sort(), [
    "all_succeeded",
    "candidate_sha",
    "dimensions",
    "generated_at",
    "round",
  ]);
  NodeAssert.equal(summary.round, 1);
  NodeAssert.equal(summary.candidate_sha, SHA_A);
  NodeAssert.equal(summary.all_succeeded, false);
  const byDim = Object.fromEntries(summary.dimensions.map((entry) => [entry.dimension, entry]));
  NodeAssert.equal(byDim.A.status, "ok");
  NodeAssert.equal(byDim.A.category, "ok");
  NodeAssert.equal(byDim.B.status, "timed_out");
  NodeAssert.equal(byDim.B.timed_out, true);
  NodeAssert.equal(byDim.B.category, "timeout");
  NodeAssert.equal(byDim.C.status, "failed");
  NodeAssert.equal(byDim.C.category, "agent_error");
  NodeAssert.equal(byDim.D.category, "command_not_found");
  for (const entry of summary.dimensions) {
    NodeAssert.deepEqual(Object.keys(entry).sort(), [
      "category",
      "dimension",
      "duration_seconds",
      "ended_at",
      "exit_code",
      "started_at",
      "status",
      "timed_out",
    ]);
  }

  // Extra fields (such as raw logs or prompt fragments) are rejected rather than copied.
  writeJson(NodePath.join(diagDir, "dim-A.json"), {
    dimension: "A",
    started_at: "2027-01-01T00:00:00Z",
    ended_at: "2027-01-01T00:01:00Z",
    duration_seconds: 1,
    exit_code: 0,
    timed_out: false,
    raw_log: "must not be accepted",
  });
  const extra = runCli([
    "diagnostics",
    "--dir",
    diagDir,
    "--out",
    out,
    "--sha",
    SHA_A,
    "--round",
    "1",
  ]);
  NodeAssert.notEqual(extra.status, 0);
  NodeAssert.match(extra.stderr, /unsupported fields/);

  // Symlinked diagnostic files are rejected.
  const real = NodePath.join(scratch, "real-dim-A.json");
  writeJson(real, {
    dimension: "A",
    started_at: "2027-01-01T00:00:00Z",
    ended_at: "2027-01-01T00:01:00Z",
    duration_seconds: 1,
    exit_code: 0,
    timed_out: false,
  });
  NodeFS.rmSync(NodePath.join(diagDir, "dim-A.json"));
  NodeFS.symlinkSync(real, NodePath.join(diagDir, "dim-A.json"));
  const symlink = runCli([
    "diagnostics",
    "--dir",
    diagDir,
    "--out",
    out,
    "--sha",
    SHA_A,
    "--round",
    "1",
  ]);
  NodeAssert.notEqual(symlink.status, 0);
  NodeAssert.match(symlink.stderr, /regular diagnostic file/);
});
