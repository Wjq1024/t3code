import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { scanTelemetry } from "./scan-telemetry.mjs";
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
        changed_file_count: 1,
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

NodeTest.test("sanitize scrubs environment assignments and accepts the report", () => {
  const scratch = makeTemp();
  const rawDir = NodePath.join(scratch, "raw");
  const outDir = NodePath.join(scratch, "out");
  for (const dimension of DIMENSIONS) {
    writeJson(
      NodePath.join(rawDir, `report-${dimension}.json`),
      makeReport({
        dimension,
        summary:
          dimension === "A"
            ? "checked command output; PATH=/usr/bin:/bin\nHOME=/root\nTRULYOPEN_AGENT_API_KEY=redacted-value"
            : "Independent review completed.",
        verification:
          dimension === "A"
            ? ["env output: GITHUB_TOKEN=value-for-test", "node verify.mjs --root .: passed"]
            : ["node verify.mjs --root .: passed"],
      }),
    );
  }
  const result = runCli(
    ["sanitize", "--raw-dir", rawDir, "--out-dir", outDir, "--sha", SHA_A, "--round", "1"],
    { TRULYOPEN_AGENT_API_KEY: "sk-test-super-secret-api-key-123456" },
  );
  NodeAssert.equal(result.status, 0, result.stderr);
  for (const dimension of DIMENSIONS) {
    const rawFile = NodePath.join(rawDir, `report-${dimension}.json`);
    NodeAssert.equal(NodeFS.existsSync(rawFile), false, "raw report files must be removed");
    const text = NodeFS.readFileSync(NodePath.join(outDir, `report-${dimension}.json`), "utf8");
    NodeAssert.equal(/PATH=|HOME=|TRULYOPEN_AGENT_API_KEY=|GITHUB_TOKEN=/.test(text), false);
    const parsed = JSON.parse(text);
    NodeAssert.equal(parsed.candidate_sha, SHA_A);
    NodeAssert.equal(parsed.round, 1);
  }
  const reportA = JSON.parse(NodeFS.readFileSync(NodePath.join(outDir, "report-A.json"), "utf8"));
  NodeAssert.match(reportA.summary, /\[REDACTED_ENV\]/);
  NodeAssert.match(reportA.summary, /checked command output/);
  NodeAssert.match(reportA.verification[0], /\[REDACTED_ENV\]/);
  NodeAssert.equal(reportA.verification[1], "node verify.mjs --root .: passed");

  // A dumped environment line containing a real credential is scrubbed as a whole line,
  // never copied into the artifact and never rejects an otherwise valid report.
  const scratch2 = makeTemp();
  const rawDir2 = NodePath.join(scratch2, "raw");
  const outDir2 = NodePath.join(scratch2, "out");
  const realToken = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
  for (const dimension of DIMENSIONS) {
    writeJson(
      NodePath.join(rawDir2, `report-${dimension}.json`),
      makeReport({
        dimension,
        verification:
          dimension === "B"
            ? [`GITHUB_TOKEN=${realToken}`, "node verify.mjs --root .: passed"]
            : ["ok"],
      }),
    );
  }
  const scrubbedResult = runCli([
    "sanitize",
    "--raw-dir",
    rawDir2,
    "--out-dir",
    outDir2,
    "--sha",
    SHA_A,
    "--round",
    "1",
  ]);
  NodeAssert.equal(scrubbedResult.status, 0, scrubbedResult.stderr);
  for (const dimension of DIMENSIONS) {
    const text = NodeFS.readFileSync(NodePath.join(outDir2, `report-${dimension}.json`), "utf8");
    NodeAssert.equal(text.includes(realToken), false);
  }
  NodeAssert.match(
    JSON.parse(NodeFS.readFileSync(NodePath.join(outDir2, "report-B.json"), "utf8"))
      .verification[0],
    /\[REDACTED_ENV\]/,
  );
});

NodeTest.test("real credentials are rejected fail-closed and never enter the artifact", () => {
  const cases = [
    ["ghp", "ghp_0123456789abcdefghijklmnopqrstuvwxyz"],
    ["github_pat", "github_pat_1234567890abcdefghijklmnopqrstuvwxyz"],
    ["sk", "sk-test-super-secret-api-key-123456"],
    [
      "private key",
      "-----BEGIN PRIVATE KEY-----\nMIIBVgIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----",
    ],
    ["bearer", "Bearer abcdefghijklmnopqrstuvwxyz123456"],
  ];
  for (const [label, secret] of cases) {
    const scratch = makeTemp();
    const rawDir = NodePath.join(scratch, "raw");
    const outDir = NodePath.join(scratch, "out");
    for (const dimension of DIMENSIONS) {
      writeJson(
        NodePath.join(rawDir, `report-${dimension}.json`),
        makeReport({
          dimension,
          summary: dimension === "B" ? `found ${secret}` : "clean",
        }),
      );
    }
    const result = runCli(
      ["sanitize", "--raw-dir", rawDir, "--out-dir", outDir, "--sha", SHA_A, "--round", "1"],
      { TRULYOPEN_AGENT_API_KEY: secret.startsWith("sk-") ? secret : "unused-key" },
    );
    NodeAssert.notEqual(result.status, 0, `${label} must be rejected`);
    NodeAssert.match(result.stderr, /prohibited credential material/);
    NodeAssert.equal(result.stderr.includes(secret), false, "error must not echo credentials");
    if (NodeFS.existsSync(outDir)) {
      NodeAssert.equal(NodeFS.readdirSync(outDir).length, 0, "no artifact report may be written");
    }
  }

  const scratch = makeTemp();
  const rawDir = NodePath.join(scratch, "raw");
  const outDir = NodePath.join(scratch, "out");
  const apiKey = "custom-secret-value-not-matching-token-prefixes";
  for (const dimension of DIMENSIONS) {
    writeJson(
      NodePath.join(rawDir, `report-${dimension}.json`),
      makeReport({
        dimension,
        summary: dimension === "C" ? `verbatim ${apiKey}` : "clean",
      }),
    );
  }
  const result = runCli(
    ["sanitize", "--raw-dir", rawDir, "--out-dir", outDir, "--sha", SHA_A, "--round", "1"],
    { TRULYOPEN_AGENT_API_KEY: apiKey },
  );
  NodeAssert.notEqual(result.status, 0);
  NodeAssert.match(result.stderr, /prohibited credential material/);
  if (NodeFS.existsSync(outDir)) NodeAssert.equal(NodeFS.readdirSync(outDir).length, 0);
});

NodeTest.test(
  "sanitize rejects invalid JSON, missing fields, symlinks and oversized reports atomically",
  () => {
    const runCase = (mutateDimension) => {
      const scratch = makeTemp();
      const rawDir = NodePath.join(scratch, "raw");
      const outDir = NodePath.join(scratch, "out");
      for (const dimension of DIMENSIONS) {
        writeJson(
          NodePath.join(rawDir, `report-${dimension}.json`),
          makeReport({ dimension, status: "clean", findings: [] }),
        );
      }
      mutateDimension(rawDir, outDir);
      return {
        result: runCli([
          "sanitize",
          "--raw-dir",
          rawDir,
          "--out-dir",
          outDir,
          "--sha",
          SHA_A,
          "--round",
          "1",
        ]),
        outDir,
      };
    };

    const invalidJson = runCase((rawDir) =>
      NodeFS.writeFileSync(NodePath.join(rawDir, "report-B.json"), "{not json"),
    );
    NodeAssert.notEqual(invalidJson.result.status, 0);
    NodeAssert.equal(NodeFS.existsSync(invalidJson.outDir), false);

    const missingField = runCase((rawDir) => {
      const report = makeReport({ dimension: "B", status: "clean", findings: [] });
      delete report.summary;
      writeJson(NodePath.join(rawDir, "report-B.json"), report);
    });
    NodeAssert.notEqual(missingField.result.status, 0);
    NodeAssert.equal(NodeFS.existsSync(missingField.outDir), false);

    const oversized = runCase((rawDir) =>
      NodeFS.writeFileSync(NodePath.join(rawDir, "report-B.json"), "x".repeat(1024 * 1024 + 1)),
    );
    NodeAssert.notEqual(oversized.result.status, 0);
    NodeAssert.match(oversized.result.stderr, /not a regular file under/);
    NodeAssert.equal(NodeFS.existsSync(oversized.outDir), false);

    const symlink = runCase((rawDir, outDir) => {
      const real = NodePath.join(outDir, "real-report-B.json");
      writeJson(real, makeReport({ dimension: "B", status: "clean", findings: [] }));
      NodeFS.rmSync(NodePath.join(rawDir, "report-B.json"));
      NodeFS.symlinkSync(real, NodePath.join(rawDir, "report-B.json"));
    });
    NodeAssert.notEqual(symlink.result.status, 0);
    NodeAssert.equal(NodeFS.existsSync(symlink.outDir), true);
    NodeAssert.equal(
      NodeFS.readdirSync(symlink.outDir).some((name) => name.startsWith("report-")),
      false,
    );
  },
);

NodeTest.test(
  "prune removes unexpected files/symlinks and validates retained report content",
  () => {
    const scratch = makeTemp();
    const reportDir = NodePath.join(scratch, "audit-report");
    const roundDir = NodePath.join(reportDir, "round-1");
    const stateFile = NodePath.join(scratch, "loop-state.json");
    NodeFS.mkdirSync(NodePath.join(roundDir, "evil-dir"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(reportDir, "unexpected-dir"), { recursive: true });
    const realFinding = {
      severity: "high",
      status: "real",
      summary: "A real issue was fixed",
      evidence: "apps/example.ts:1",
      fix: "Fix it",
    };
    const allowed = [
      "index.json",
      "round-1/report-A.json",
      "round-1/report-B.json",
      "round-1/report-C.json",
      "round-1/report-D.json",
      "round-1/summary.json",
      "round-1/summary.md",
      "round-1/repair-summary.json",
      "round-1/diagnostics.json",
    ];
    for (const dimension of DIMENSIONS) {
      writeJson(
        NodePath.join(roundDir, `report-${dimension}.json`),
        makeReport({
          round: 1,
          dimension,
          sha: SHA_A,
          status: "issues_found",
          findings: [realFinding],
        }),
      );
    }
    runEvaluate(roundDir, 1, SHA_A, scratch);
    writeJson(NodePath.join(roundDir, "diagnostics.json"), {
      round: 1,
      candidate_sha: SHA_A,
      generated_at: "2027-01-01T00:00:00Z",
      all_succeeded: true,
      dimensions: DIMENSIONS.map((dimension) => ({
        dimension,
        started_at: "2027-01-01T00:00:00Z",
        ended_at: "2027-01-01T00:00:01Z",
        duration_seconds: 1,
        exit_code: 0,
        timed_out: false,
        status: "ok",
        category: "ok",
      })),
    });
    const repairFiles = NodePath.join(scratch, "repaired-files.txt");
    NodeFS.writeFileSync(repairFiles, "apps/example.ts\n");
    const recorded = runRecordRound({
      stateFile,
      reportRoot: reportDir,
      round: 1,
      target: 5,
      max: 10,
      auditedSha: SHA_A,
      head: SHA_B,
      issues: true,
      repairFiles,
      githubOutput: NodePath.join(scratch, "record.out"),
    });
    NodeAssert.equal(recorded.status, 0, recorded.stderr);
    const state = JSON.parse(NodeFS.readFileSync(stateFile, "utf8"));
    NodeFS.writeFileSync(NodePath.join(roundDir, "agent.log"), "RAW");
    NodeFS.writeFileSync(NodePath.join(roundDir, "evil-dir/secret.txt"), "RAW");
    NodeFS.writeFileSync(NodePath.join(reportDir, "unexpected-dir/file.txt"), "RAW");
    NodeFS.writeFileSync(NodePath.join(reportDir, "extra.json"), "RAW");
    NodeFS.symlinkSync(
      NodePath.join(roundDir, "agent.log"),
      NodePath.join(roundDir, "report-X.json"),
    );
    const result = runCli(["prune", "--dir", reportDir, "--state", stateFile]);
    NodeAssert.equal(result.status, 0, result.stderr);
    NodeAssert.deepEqual(NodeFS.readdirSync(reportDir).sort(), ["index.json", "round-1"]);
    NodeAssert.deepEqual(
      NodeFS.readdirSync(roundDir).sort(),
      allowed
        .filter((rel) => rel.startsWith("round-1/"))
        .map((rel) => rel.slice("round-1/".length))
        .sort(),
    );
    for (const rel of allowed) {
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(reportDir, rel)), true, rel);
    }

    // A forged allowlisted report with credential material fails closed.
    writeJson(
      NodePath.join(roundDir, "report-A.json"),
      makeReport({
        round: 1,
        dimension: "A",
        sha: SHA_A,
        summary: "leaked ghp_0123456789abcdefghijklmnopqrstuvwxyz",
      }),
    );
    const forged = runCli(["prune", "--dir", reportDir, "--state", stateFile]);
    NodeAssert.notEqual(forged.status, 0);
    NodeAssert.match(forged.stderr, /credential material/);
    // Restore the canonical report so subsequent prune checks can proceed.
    writeJson(
      NodePath.join(roundDir, "report-A.json"),
      makeReport({
        round: 1,
        dimension: "A",
        sha: SHA_A,
        status: "issues_found",
        findings: [realFinding],
      }),
    );

    // ANSI-split credentials are rejected fail-closed and never echoed.
    const ansiSecret = "sk-test-ansi-secret-1234567890abcdef";
    writeJson(
      NodePath.join(roundDir, "report-B.json"),
      makeReport({
        round: 1,
        dimension: "B",
        sha: SHA_A,
        summary: "leaked sk-test-ansi-\u001b[31msecret-1234567890abcdef",
      }),
    );
    const ansiForged = runCli(["prune", "--dir", reportDir, "--state", stateFile]);
    NodeAssert.notEqual(ansiForged.status, 0);
    NodeAssert.match(ansiForged.stderr, /control characters/);
    NodeAssert.equal(ansiForged.stderr.includes(ansiSecret), false);
    writeJson(
      NodePath.join(roundDir, "report-B.json"),
      makeReport({
        round: 1,
        dimension: "B",
        sha: SHA_A,
        status: "issues_found",
        findings: [realFinding],
      }),
    );

    // Altered summary.md/index/diagnostics fail closed instead of being uploaded.
    const summaryPath = NodePath.join(roundDir, "summary.md");
    const originalSummary = NodeFS.readFileSync(summaryPath, "utf8");
    NodeFS.writeFileSync(summaryPath, `${originalSummary}\nInjected content.\n`);
    const badSummary = runCli(["prune", "--dir", reportDir, "--state", stateFile]);
    NodeAssert.notEqual(badSummary.status, 0);
    NodeAssert.match(badSummary.stderr, /summary\.md disagrees/);
    NodeFS.writeFileSync(summaryPath, originalSummary);
    writeJson(NodePath.join(reportDir, "index.json"), { ...state, passed: true });
    const badIndex = runCli(["prune", "--dir", reportDir, "--state", stateFile]);
    NodeAssert.notEqual(badIndex.status, 0);
    NodeAssert.match(badIndex.stderr, /index\.json disagrees/);
    writeJson(NodePath.join(reportDir, "index.json"), state);
    writeJson(NodePath.join(roundDir, "diagnostics.json"), {
      round: 1,
      candidate_sha: SHA_A,
      generated_at: "2027-01-01T00:00:00Z",
      all_succeeded: true,
      dimensions: DIMENSIONS.map((dimension) => ({ dimension })),
    });
    const badDiagnostics = runCli(["prune", "--dir", reportDir, "--state", stateFile]);
    NodeAssert.notEqual(badDiagnostics.status, 0);
    NodeAssert.match(badDiagnostics.stderr, /unsupported or missing fields/);
    writeJson(NodePath.join(roundDir, "diagnostics.json"), {
      round: 1,
      candidate_sha: SHA_A,
      generated_at: "2027-01-01T00:00:00Z",
      all_succeeded: true,
      dimensions: DIMENSIONS.map((dimension) => ({
        dimension,
        started_at: "2027-01-01T00:00:00Z",
        ended_at: "2027-01-01T00:00:01Z",
        duration_seconds: 1,
        exit_code: 0,
        timed_out: false,
        status: "ok",
        category: "ok",
      })),
    });

    // An unrecorded future round report is removed rather than uploaded.
    writeJson(
      NodePath.join(reportDir, "round-2/report-A.json"),
      makeReport({ round: 2, dimension: "A", sha: SHA_A }),
    );
    const pruned2 = runCli(["prune", "--dir", reportDir, "--state", stateFile]);
    NodeAssert.equal(pruned2.status, 0, pruned2.stderr);
    NodeAssert.equal(NodeFS.existsSync(NodePath.join(reportDir, "round-2")), false);
    NodeAssert.equal(NodeFS.existsSync(summaryPath), true);

    // Missing state with report files fails closed.
    const stateMissingDir = makeTemp();
    NodeFS.mkdirSync(NodePath.join(stateMissingDir, "round-1"), { recursive: true });
    writeJson(
      NodePath.join(stateMissingDir, "round-1/report-A.json"),
      makeReport({ round: 1, dimension: "A", sha: SHA_A }),
    );
    const missingState = runCli([
      "prune",
      "--dir",
      stateMissingDir,
      "--state",
      NodePath.join(scratch, "no-state.json"),
    ]);
    NodeAssert.notEqual(missingState.status, 0);
    NodeAssert.match(missingState.stderr, /state is missing/);
  },
);

NodeTest.test(
  "scan-telemetry ignores pinned @cursor/sdk posthog allowlist but catches real T3 telemetry",
  () => {
    const scratch = makeTemp();
    const root = NodePath.join(scratch, "archive");
    const vendor = NodePath.join(root, "node_modules/@cursor/sdk/dist/cjs");
    NodeFS.mkdirSync(vendor, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(vendor, "858.js"), 'const allow = ["posthog.com"];\n');
    NodeAssert.deepEqual(scanTelemetry(root), []);

    const own = NodePath.join(root, "resources/app");
    NodeFS.mkdirSync(own, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(own, "index.js"), 'fetch("https://posthog.com/x");\n');
    const ownMatches = scanTelemetry(root);
    NodeAssert.ok(ownMatches.some((m) => m.path === "resources/app/index.js"));
    const ownCli = runCli(["scan-telemetry.mjs", "--root", root]);
    NodeAssert.notEqual(ownCli.status, 0);

    NodeFS.rmSync(own, { recursive: true, force: true });
    NodeFS.writeFileSync(
      NodePath.join(vendor, "t3.js"),
      'const host = "https://ingest.t3.codes/v1";\n',
    );
    const depMatches = scanTelemetry(root);
    NodeAssert.ok(depMatches.some((m) => m.path === "node_modules/@cursor/sdk/dist/cjs/t3.js"));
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
    NodeAssert.equal(repairSummary.changed_file_count, 2);
    NodeAssert.equal(repairSummary.changed_files, undefined);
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

NodeTest.test("error-summary emits only sanitized bounded error details", () => {
  const scratch = makeTemp();
  const rawDir = NodePath.join(scratch, "raw");
  NodeFS.mkdirSync(rawDir, { recursive: true });
  const secret = "sk-test-super-secret-api-key-123456";
  const token = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
  NodeFS.writeFileSync(
    NodePath.join(rawDir, "agent-B.log"),
    [
      "normal progress line",
      `GITHUB_TOKEN=${token}`,
      `TRULYOPEN_AGENT_API_KEY=${secret}`,
      "Error: model request failed with status 500 and rate limit",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456",
    ].join("\n"),
  );
  const result = runCli(["error-summary", "--raw-dir", rawDir, "--round", "1"], {
    TRULYOPEN_AGENT_API_KEY: secret,
  });
  NodeAssert.equal(result.status, 0, result.stderr);
  NodeAssert.match(result.stdout, /dimension B error summary/);
  NodeAssert.match(result.stdout, /rate limit/);
  NodeAssert.equal(result.stdout.includes(secret), false);
  NodeAssert.equal(result.stdout.includes(token), false);
  NodeAssert.equal(/Bearer\s+abcdefghijklmnopqrstuvwxyz123456/.test(result.stdout), false);
  NodeAssert.ok(result.stdout.length < 2000);
});

NodeTest.test(
  "ANSI-split credentials are stripped before redaction and rejected in reports",
  () => {
    const scratch = makeTemp();
    const rawDir = NodePath.join(scratch, "raw");
    const outDir = NodePath.join(scratch, "out");
    const secret = "sk-test-super-secret-api-key-123456";
    const splitSecret = "sk-test-super-\u001b[31msecret-api-key-123456";
    for (const dimension of DIMENSIONS) {
      writeJson(
        NodePath.join(rawDir, `report-${dimension}.json`),
        makeReport({
          dimension,
          summary: dimension === "B" ? `found ${splitSecret}` : "clean",
        }),
      );
    }
    const sanitizeResult = runCli(
      ["sanitize", "--raw-dir", rawDir, "--out-dir", outDir, "--sha", SHA_A, "--round", "1"],
      { TRULYOPEN_AGENT_API_KEY: secret },
    );
    NodeAssert.notEqual(sanitizeResult.status, 0);
    NodeAssert.match(sanitizeResult.stderr, /control characters/);
    NodeAssert.equal(sanitizeResult.stderr.includes(secret), false);
    NodeAssert.equal(sanitizeResult.stderr.includes("\u001b"), false);
    if (NodeFS.existsSync(outDir)) {
      NodeAssert.equal(NodeFS.readdirSync(outDir).length, 0);
    }

    const logDir = NodePath.join(scratch, "logs");
    NodeFS.mkdirSync(logDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(logDir, "agent-C.log"),
      `Error: auth failed with ${splitSecret} and rate limit\n`,
    );
    const summary = runCli(["error-summary", "--raw-dir", logDir, "--round", "1"], {
      TRULYOPEN_AGENT_API_KEY: secret,
    });
    NodeAssert.equal(summary.status, 0, summary.stderr);
    NodeAssert.match(summary.stdout, /rate limit/);
    NodeAssert.equal(summary.stdout.includes(secret), false);
    NodeAssert.equal(summary.stdout.includes("secret-api-key-123456"), false);
    NodeAssert.equal(summary.stdout.includes("\u001b"), false);
  },
);

NodeTest.test("pending rounds are registered before audit and must match record-round", () => {
  const scratch = makeTemp();
  const stateFile = NodePath.join(scratch, "loop-state.json");
  const reportRoot = NodePath.join(scratch, "audit-report");
  const init = runCli(["init-state", "--state", stateFile, "--target", "5", "--max", "10"]);
  NodeAssert.equal(init.status, 0, init.stderr);
  const begin = runCli([
    "begin-round",
    "--state",
    stateFile,
    "--round",
    "1",
    "--sha",
    SHA_A,
    "--report-dir",
    reportRoot,
  ]);
  NodeAssert.equal(begin.status, 0, begin.stderr);
  const state = JSON.parse(NodeFS.readFileSync(stateFile, "utf8"));
  NodeAssert.deepEqual(state.pending_round, { round: 1, audited_sha: SHA_A });
  NodeAssert.deepEqual(
    JSON.parse(NodeFS.readFileSync(NodePath.join(reportRoot, "index.json"), "utf8")),
    state,
  );
  const duplicate = runCli([
    "begin-round",
    "--state",
    stateFile,
    "--round",
    "1",
    "--sha",
    SHA_A,
    "--report-dir",
    reportRoot,
  ]);
  NodeAssert.notEqual(duplicate.status, 0);
  const cleanup = runCli(["begin-round", "--state", stateFile, "--round", "2", "--sha", SHA_A]);
  NodeAssert.notEqual(cleanup.status, 0);
});

NodeTest.test(
  "validate-state enforces round zero and per-round metadata, automation hashes and state consistency",
  () => {
    const scratch = makeTemp();
    const automationSha = "1".repeat(64);
    const automationRuntime = "2".repeat(64);
    const baseArgs = ({
      stateFile,
      metadataFile,
      expectedRound,
      expectedHead,
      target = 5,
      max = 10,
      sSha = automationSha,
      rSha = automationRuntime,
      upstreamTag = "v0.1.18",
      upstreamBaseSha = SHA_A,
      initialSha = SHA_B,
    }) => [
      "validate-state",
      "--state",
      stateFile,
      "--metadata",
      metadataFile,
      "--expected-round",
      String(expectedRound),
      "--expected-head",
      expectedHead,
      "--target",
      String(target),
      "--max",
      String(max),
      "--automation-sha",
      sSha,
      "--automation-runtime",
      rSha,
      "--upstream-tag",
      upstreamTag,
      "--upstream-base-sha",
      upstreamBaseSha,
      "--initial-sha",
      initialSha,
    ];
    const metadata = (round, headSha, auditedSha) => ({
      round,
      target: 5,
      max: 10,
      upstream_tag: "v0.1.18",
      upstream_base_sha: SHA_A,
      initial_candidate_sha: SHA_B,
      head_sha: headSha,
      audited_sha: auditedSha,
      automation_sha: automationSha,
      automation_runtime: automationRuntime,
    });

    // Round zero is the initial candidate state; metadata head/audited must agree.
    const initialPath = NodePath.join(scratch, "state-0.json");
    const initialMeta = NodePath.join(scratch, "metadata-0.json");
    writeJson(initialPath, initialState(5, 10));
    writeJson(initialMeta, metadata(0, SHA_B, SHA_B));
    const initialResult = runCli(
      baseArgs({
        stateFile: initialPath,
        metadataFile: initialMeta,
        expectedRound: 0,
        expectedHead: SHA_B,
      }),
    );
    NodeAssert.equal(initialResult.status, 0, initialResult.stderr);
    writeJson(initialMeta, metadata(0, SHA_B, SHA_A));
    NodeAssert.notEqual(
      runCli(
        baseArgs({
          stateFile: initialPath,
          metadataFile: initialMeta,
          expectedRound: 0,
          expectedHead: SHA_B,
        }),
      ).status,
      0,
    );

    // A clean round 1 state is valid and tampering fails closed.
    const roundStatePath = NodePath.join(scratch, "state-1.json");
    const roundMeta = NodePath.join(scratch, "metadata-1.json");
    const state = recordRound(initialState(5, 10), {
      target: 5,
      max: 10,
      round: 1,
      auditedSha: SHA_B,
      head: SHA_B,
      issuesFound: false,
    }).state;
    writeJson(roundStatePath, state);
    writeJson(roundMeta, metadata(1, SHA_B, SHA_B));
    const valid = runCli(
      baseArgs({
        stateFile: roundStatePath,
        metadataFile: roundMeta,
        expectedRound: 1,
        expectedHead: SHA_B,
      }),
    );
    NodeAssert.equal(valid.status, 0, valid.stderr);
    NodeAssert.notEqual(
      runCli(
        baseArgs({
          stateFile: roundStatePath,
          metadataFile: roundMeta,
          expectedRound: 1,
          expectedHead: SHA_B,
          sSha: "3".repeat(64),
        }),
      ).status,
      0,
    );
    writeJson(roundMeta, metadata(1, SHA_B, SHA_C));
    NodeAssert.notEqual(
      runCli(
        baseArgs({
          stateFile: roundStatePath,
          metadataFile: roundMeta,
          expectedRound: 1,
          expectedHead: SHA_B,
        }),
      ).status,
      0,
    );
    writeJson(roundMeta, metadata(1, SHA_B, SHA_B));
    const forgedState = { ...state, passed: true, stopped: true };
    writeJson(roundStatePath, forgedState);
    NodeAssert.notEqual(
      runCli(
        baseArgs({
          stateFile: roundStatePath,
          metadataFile: roundMeta,
          expectedRound: 1,
          expectedHead: SHA_B,
        }),
      ).status,
      0,
    );
    const extraHistory = {
      ...state,
      history: [{ ...state.history[0], unexpected: true }],
    };
    writeJson(roundStatePath, extraHistory);
    NodeAssert.notEqual(
      runCli(
        baseArgs({
          stateFile: roundStatePath,
          metadataFile: roundMeta,
          expectedRound: 1,
          expectedHead: SHA_B,
        }),
      ).status,
      0,
    );
  },
);

NodeTest.test(
  "prune fail-on-removed rejects unexpected files instead of silently accepting them",
  () => {
    const scratch = makeTemp();
    const reportDir = NodePath.join(scratch, "audit-report");
    const stateFile = NodePath.join(scratch, "loop-state.json");
    NodeFS.mkdirSync(reportDir, { recursive: true });
    writeJson(stateFile, initialState(5, 10));
    NodeFS.writeFileSync(NodePath.join(reportDir, "extra.txt"), "unexpected");
    NodeAssert.equal(runCli(["prune", "--dir", reportDir, "--state", stateFile]).status, 0);
    NodeFS.writeFileSync(NodePath.join(reportDir, "extra.txt"), "unexpected");
    const strict = runCli([
      "prune",
      "--dir",
      reportDir,
      "--state",
      stateFile,
      "--fail-on-removed",
      "true",
    ]);
    NodeAssert.notEqual(strict.status, 0);
    NodeAssert.match(strict.stderr, /non-allowlisted files or symlinks/);
    NodeFS.rmSync(NodePath.join(reportDir, "extra.txt"), { force: true });
    const clean = runCli([
      "prune",
      "--dir",
      reportDir,
      "--state",
      stateFile,
      "--fail-on-removed",
      "true",
    ]);
    NodeAssert.equal(clean.status, 0, clean.stderr);
  },
);

NodeTest.test(
  "prune accepts a round whose real findings are reported in only some dimensions",
  () => {
    const scratch = makeTemp();
    const reportRoot = NodePath.join(scratch, "audit-report");
    const roundDir = writeRoundReports(reportRoot, 1, SHA_A, { issues: true });
    runEvaluate(roundDir, 1, SHA_A, scratch);
    writeJson(NodePath.join(roundDir, "diagnostics.json"), {
      round: 1,
      candidate_sha: SHA_A,
      generated_at: "2027-01-01T00:00:00Z",
      all_succeeded: true,
      dimensions: DIMENSIONS.map((dimension) => ({
        dimension,
        started_at: "2027-01-01T00:00:00Z",
        ended_at: "2027-01-01T00:00:01Z",
        duration_seconds: 1,
        exit_code: 0,
        timed_out: false,
        status: "ok",
        category: "ok",
      })),
    });
    const stateFile = NodePath.join(scratch, "loop-state.json");
    const repairFiles = NodePath.join(scratch, "repaired-files.txt");
    NodeFS.writeFileSync(repairFiles, "apps/example.ts\n");
    const recorded = runRecordRound({
      stateFile,
      reportRoot,
      round: 1,
      target: 5,
      max: 10,
      auditedSha: SHA_A,
      head: SHA_B,
      issues: true,
      repairFiles,
      githubOutput: NodePath.join(scratch, "record.out"),
    });
    NodeAssert.equal(recorded.status, 0, recorded.stderr);
    const pruned = runCli([
      "prune",
      "--dir",
      reportRoot,
      "--state",
      stateFile,
      "--fail-on-removed",
      "true",
    ]);
    NodeAssert.equal(pruned.status, 0, pruned.stderr);
    const summary = JSON.parse(
      NodeFS.readFileSync(NodePath.join(roundDir, "summary.json"), "utf8"),
    );
    NodeAssert.equal(summary.issues_found, true);
  },
);
