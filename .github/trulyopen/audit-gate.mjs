#!/usr/bin/env node
// Deterministic validation/sanitization/state machine for the trulyopen multi-round audit loop.
// Runs without dependencies. Never prints report contents or secrets.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const DIMENSIONS = ["A", "B", "C", "D"];
export const MIN_AUDIT_ROUNDS = 5;
export const MAX_TARGET_ROUNDS = 10;
export const MAX_EXTRA_ROUNDS = 5;
export const MAX_AUDIT_ROUNDS = MAX_TARGET_ROUNDS + MAX_EXTRA_ROUNDS;
const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_DIAGNOSTIC_BYTES = 8 * 1024;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const DIAGNOSTIC_KEYS = [
  "dimension",
  "duration_seconds",
  "ended_at",
  "exit_code",
  "started_at",
  "timed_out",
];

const SEVERITIES = new Set(["blocker", "high", "medium", "low", "info"]);
const FINDING_STATUSES = new Set(["real", "fixed", "retained"]);
const REPORT_STATUSES = new Set(["clean", "issues_found"]);
const SHA_RE = /^[0-9a-f]{40}$/;
const REPORT_FILE_PATTERN =
  /^(?:index\.json|round-\d+\/(?:report-[A-D]\.json|summary\.json|summary\.md|repair-summary\.json|diagnostics\.json))$/;
const CREDENTIAL_PATTERNS = [
  ["GitHub token", /gh[pousr]_[A-Za-z0-9]{20,}/],
  ["GitHub fine-grained token", /github_pat_[A-Za-z0-9_]{20,}/],
  ["API key", /sk-[A-Za-z0-9_-]{20,}/],
  ["AWS access key", /AKIA[0-9A-Z]{16}/],
  ["Bearer credential", /Bearer\s+[A-Za-z0-9._~+/=-]{10,}/i],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

const ANSI_ESCAPE_RE =
  /(?:\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)|\u009b[0-?]*[ -/]*[@-~])/g;
const FORBIDDEN_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const ZERO_WIDTH_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const REPORT_KEYS = new Set([
  "round",
  "dimension",
  "candidate_sha",
  "status",
  "summary",
  "verification",
  "findings",
]);
const FINDING_KEYS = new Set(["severity", "status", "summary", "evidence", "justification", "fix"]);

const stripTerminalControls = (value) =>
  String(value).replace(ANSI_ESCAPE_RE, "").replace(/\r/g, "").replace(FORBIDDEN_CONTROL_RE, "");
const normalizeForSecretScan = (value) => stripTerminalControls(value).replace(ZERO_WIDTH_RE, "");
const assertNoControlCharacters = (value, label) => {
  if (typeof value === "string") {
    if (ANSI_ESCAPE_RE.test(value) || FORBIDDEN_CONTROL_RE.test(value)) {
      throw new Error(`${label} contains control characters`);
    }
    ANSI_ESCAPE_RE.lastIndex = 0;
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoControlCharacters(entry, `${label}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (ANSI_ESCAPE_RE.test(key) || FORBIDDEN_CONTROL_RE.test(key)) {
        throw new Error(`${label} contains control characters in a field name`);
      }
      ANSI_ESCAPE_RE.lastIndex = 0;
      assertNoControlCharacters(entry, `${label}.${key}`);
    }
  }
};
const sortedJson = (value) => {
  const sort = (entry) => {
    if (Array.isArray(entry)) return entry.map(sort);
    if (entry && typeof entry === "object") {
      return Object.fromEntries(
        Object.keys(entry)
          .sort()
          .map((key) => [key, sort(entry[key])]),
      );
    }
    return entry;
  };
  return JSON.stringify(sort(value));
};
const deepEqualJson = (left, right) => sortedJson(left) === sortedJson(right);
const atomicWriteText = (file, value) => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  NodeFS.writeFileSync(temp, value);
  NodeFS.renameSync(temp, file);
};

const parseArgs = (argv) => {
  const out = {};
  for (let i = 3; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${arg}`);
    out[key] = value;
    i += 1;
  }
  return out;
};

const requiredArg = (args, name) => {
  const value = args[name];
  if (!value) throw new Error(`missing --${name}`);
  return value;
};

const readText = (file) => NodeFS.readFileSync(file, "utf8");
const readReportFile = (file) => {
  if (!NodeFS.existsSync(file)) throw new Error(`missing ${NodePath.basename(file)}`);
  const stat = NodeFS.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_REPORT_BYTES) {
    throw new Error(
      `${NodePath.basename(file)} is not a regular file under ${MAX_REPORT_BYTES} bytes`,
    );
  }
  return extractJson(NodeFS.readFileSync(file, "utf8"));
};
const readDiagnosticFile = (file) => {
  if (!NodeFS.existsSync(file))
    throw new Error(`missing diagnostic file ${NodePath.basename(file)}`);
  const stat = NodeFS.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_DIAGNOSTIC_BYTES) {
    throw new Error(
      `${NodePath.basename(file)} is not a regular diagnostic file under ${MAX_DIAGNOSTIC_BYTES} bytes`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${NodePath.basename(file)} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${NodePath.basename(file)} must be a JSON object`);
  }
  return parsed;
};
const scrubEnvAssignments = (value) =>
  String(value)
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (/^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=/.test(trimmed)) return "[REDACTED_ENV]";
      return line.replace(/\b[A-Z][A-Z0-9_]{2,}\s*=\s*[^\s"'`;,]+/g, "[REDACTED_ENV]");
    })
    .join("\n");

const scrubEnvValue = (value) => {
  if (typeof value === "string") return scrubEnvAssignments(value);
  if (Array.isArray(value)) return value.map((entry) => scrubEnvValue(entry));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, scrubEnvValue(entry)]),
    );
  }
  return value;
};
const findCredentialMaterial = (value, secret) => {
  if (typeof value === "string") {
    const candidates = [value, normalizeForSecretScan(value)];
    for (const candidate of candidates) {
      if (secret && secret.length >= 8 && candidate.includes(secret)) {
        return "protected API key";
      }
      for (const [label, pattern] of CREDENTIAL_PATTERNS) {
        if (pattern.test(candidate)) return label;
      }
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findCredentialMaterial(entry, secret);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) {
      const found = findCredentialMaterial(entry, secret);
      if (found) return found;
    }
  }
  return null;
};
const normalizeRawInput = (value, secret) => sanitizeValue(value, secret ?? "");
const writeText = (file, value) => {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, value);
};

const extractJson = (raw) => {
  const text = raw.trim();
  try {
    return JSON.parse(text);
  } catch {
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
    if (fenced) return JSON.parse(fenced[1]);
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error("report is not valid JSON");
  }
};

const redactString = (value, secret) => {
  let text = scrubEnvAssignments(normalizeForSecretScan(value));
  if (secret) text = text.split(secret).join("[REDACTED_API_KEY]");
  text = text
    .replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, "[REDACTED_TOKEN]")
    .replace(/github_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED_TOKEN]")
    .replace(/sk-[A-Za-z0-9_-]{20,}/g, "[REDACTED_TOKEN]")
    .replace(/AKIA[0-9A-Z]{16}/g, "[REDACTED_TOKEN]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{10,}/gi, "Bearer [REDACTED_TOKEN]")
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    );
  return text;
};

const sanitizeValue = (value, secret) => {
  if (typeof value === "string") return redactString(value, secret);
  if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, secret));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, sanitizeValue(entry, secret)]),
    );
  }
  return value;
};

const stringField = (
  errors,
  label,
  value,
  { required = true, max = 5000, allowEmpty = false } = {},
) => {
  if (typeof value !== "string") {
    if (required) errors.push(`${label} must be a string`);
    return "";
  }
  if (FORBIDDEN_CONTROL_RE.test(value) || ANSI_ESCAPE_RE.test(value)) {
    errors.push(`${label} contains control characters`);
  }
  ANSI_ESCAPE_RE.lastIndex = 0;
  const text = value.trim();
  if (!allowEmpty && text.length === 0 && required) errors.push(`${label} must not be empty`);
  if (text.length > max) errors.push(`${label} exceeds ${max} characters`);
  if (
    /(?:^|\n)(?:PATH|HOME|PWD|USER|SHELL|NODE_OPTIONS|BASH_ENV|LD_PRELOAD|RUNNER_[A-Z_]+|GITHUB_[A-Z_]+|TRULYOPEN_[A-Z_]+|GH_TOKEN|GITHUB_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY)=/m.test(
      text,
    )
  ) {
    errors.push(`${label} contains a raw environment variable dump`);
  }
  return text;
};

export function validateReport(input, expected) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { errors: ["report must be a JSON object"], issuesFound: false };
  }
  for (const key of Object.keys(input)) {
    if (!REPORT_KEYS.has(key)) errors.push(`report contains unsupported field ${key}`);
  }
  if (!Number.isInteger(input.round) || input.round !== expected.round) {
    errors.push(`round must be ${expected.round}`);
  }
  if (!DIMENSIONS.includes(input.dimension) || input.dimension !== expected.dimension) {
    errors.push(`dimension must be ${expected.dimension}`);
  }
  if (typeof input.candidate_sha !== "string" || !SHA_RE.test(input.candidate_sha)) {
    errors.push("candidate_sha must be a 40-character lowercase commit SHA");
  } else if (expected.sha && input.candidate_sha !== expected.sha) {
    errors.push(`candidate_sha ${input.candidate_sha} does not match audited ${expected.sha}`);
  }
  if (!REPORT_STATUSES.has(input.status)) errors.push("status must be clean or issues_found");
  const summary = stringField(errors, "summary", input.summary, { max: 4000 });
  const verification = Array.isArray(input.verification)
    ? input.verification.map((entry, index) =>
        stringField(errors, `verification[${index}]`, entry, { max: 4000 }),
      )
    : [];
  if (!Array.isArray(input.verification)) errors.push("verification must be an array");
  if (!Array.isArray(input.findings)) errors.push("findings must be an array");
  const findings = [];
  if (Array.isArray(input.findings)) {
    if (input.findings.length > 50) errors.push("findings must contain at most 50 entries");
    input.findings.forEach((finding, index) => {
      const prefix = `findings[${index}]`;
      if (!finding || typeof finding !== "object" || Array.isArray(finding)) {
        errors.push(`${prefix} must be an object`);
        return;
      }
      for (const key of Object.keys(finding)) {
        if (!FINDING_KEYS.has(key)) errors.push(`${prefix} contains unsupported field ${key}`);
      }
      const severity = finding.severity;
      if (!SEVERITIES.has(severity)) errors.push(`${prefix}.severity is invalid`);
      const status = finding.status;
      if (!FINDING_STATUSES.has(status)) errors.push(`${prefix}.status is invalid`);
      const findingSummary = stringField(errors, `${prefix}.summary`, finding.summary, {
        max: 2000,
      });
      const evidence = stringField(errors, `${prefix}.evidence`, finding.evidence, { max: 5000 });
      const justification =
        finding.justification === undefined
          ? ""
          : stringField(errors, `${prefix}.justification`, finding.justification, {
              required: false,
              max: 2000,
            });
      const fix =
        finding.fix === undefined
          ? undefined
          : stringField(errors, `${prefix}.fix`, finding.fix, { required: false, max: 2000 });
      if (status === "retained" && !justification) {
        errors.push(`${prefix}.justification is required for retained findings`);
      }
      if (status === "retained" && (severity === "blocker" || severity === "high")) {
        errors.push(`${prefix} high/blocker findings cannot be retained; fix them or mark real`);
      }
      findings.push({
        severity,
        status,
        summary: findingSummary,
        evidence,
        ...(justification ? { justification } : {}),
        ...(fix ? { fix } : {}),
      });
    });
  }
  const hasReal = findings.some((finding) => finding.status === "real");
  if (input.status === "clean" && hasReal) {
    errors.push("clean report cannot contain real findings");
  }
  if (input.status === "issues_found" && !hasReal) {
    errors.push("issues_found report must contain at least one real finding");
  }
  return {
    errors,
    issuesFound: input.status === "issues_found" || hasReal,
    report: {
      round: input.round,
      dimension: input.dimension,
      candidate_sha: input.candidate_sha,
      status: input.status,
      summary,
      verification,
      findings,
    },
  };
}

const computeIssuesFound = (reports) =>
  reports.some((report) => report.findings.some((finding) => finding.status === "real"));

const buildSummaryObject = (reportsInput, round, sha) => {
  const reports = DIMENSIONS.map((dimension) =>
    reportsInput.find((report) => report.dimension === dimension),
  );
  if (reports.some((report) => !report))
    throw new Error("summary requires all four dimension reports");
  const issuesFound = computeIssuesFound(reports);
  const realFindings = reports.flatMap((report) =>
    report.findings
      .filter((finding) => finding.status === "real")
      .map((finding) => ({ dimension: report.dimension, ...finding })),
  );
  const retained = reports.flatMap((report) =>
    report.findings
      .filter((finding) => finding.status === "retained")
      .map((finding) => ({ dimension: report.dimension, ...finding })),
  );
  return {
    round,
    candidate_sha: sha,
    dimensions: reports.map((report) => ({
      dimension: report.dimension,
      status: report.status,
      findings: report.findings.length,
    })),
    issues_found: issuesFound,
    real_findings: realFindings.length,
    retained_findings: retained.length,
    summary: reports.map((report) => ({ dimension: report.dimension, summary: report.summary })),
  };
};

const buildSummaryMarkdown = (reportsInput, round, sha, repairSummary) => {
  const reports = DIMENSIONS.map((dimension) =>
    reportsInput.find((report) => report.dimension === dimension),
  );
  if (reports.some((report) => !report))
    throw new Error("summary requires all four dimension reports");
  const issuesFound = computeIssuesFound(reports);
  const realFindings = reports.flatMap((report) =>
    report.findings
      .filter((finding) => finding.status === "real")
      .map((finding) => ({ dimension: report.dimension, ...finding })),
  );
  const retained = reports.flatMap((report) =>
    report.findings
      .filter((finding) => finding.status === "retained")
      .map((finding) => ({ dimension: report.dimension, ...finding })),
  );
  const lines = [
    `# Audit round ${round} — candidate ${sha}`,
    "",
    "## Result",
    "",
    `- issues_found: ${issuesFound ? "true" : "false"}`,
    `- real_findings: ${realFindings.length}`,
    `- retained_findings: ${retained.length}`,
    "",
    "## Dimension summaries",
    "",
    ...reports.flatMap((report) => [
      `### ${report.dimension}`,
      "",
      report.summary,
      "",
      ...report.verification.map((entry) => `- ${entry}`),
      "",
    ]),
    "## Real findings",
    "",
    ...(realFindings.length === 0
      ? ["None.", ""]
      : realFindings.flatMap((finding) => [
          `- [${finding.severity}] ${finding.summary} (${finding.dimension})`,
          `  - evidence: ${finding.evidence}`,
          "",
        ])),
    "## Retained findings",
    "",
    ...(retained.length === 0
      ? ["None.", ""]
      : retained.flatMap((finding) => [
          `- [${finding.severity}] ${finding.summary} (${finding.dimension})`,
          `  - evidence: ${finding.evidence}`,
          `  - justification: ${finding.justification}`,
          "",
        ])),
  ];
  if (repairSummary) {
    lines.push(
      "",
      "## Repair summary",
      "",
      `- repair commit: ${repairSummary.commit}`,
      `- changed files count: ${repairSummary.changed_file_count}`,
      "",
    );
  }
  return `${lines.join("\n")}\n`;
};

const commandValidateState = (args) => {
  const stateFile = requiredArg(args, "state");
  const metadataFile = requiredArg(args, "metadata");
  const expectedRound = Number(requiredArg(args, "expected-round"));
  const expectedHead = requiredArg(args, "expected-head");
  const target = Number(requiredArg(args, "target"));
  const max = Number(requiredArg(args, "max"));
  const automationSha = requiredArg(args, "automation-sha");
  const automationRuntime = requiredArg(args, "automation-runtime");
  const upstreamTag = requiredArg(args, "upstream-tag");
  const upstreamBaseSha = requiredArg(args, "upstream-base-sha");
  const initialSha = requiredArg(args, "initial-sha");
  if (!Number.isInteger(expectedRound) || expectedRound < 0 || expectedRound > MAX_AUDIT_ROUNDS) {
    throw new Error("invalid --expected-round");
  }
  if (!Number.isInteger(target) || target < MIN_AUDIT_ROUNDS || target > MAX_TARGET_ROUNDS) {
    throw new Error("invalid --target");
  }
  if (!Number.isInteger(max) || max < target || max > MAX_AUDIT_ROUNDS) {
    throw new Error("invalid --max");
  }
  for (const [label, value] of [
    ["expected-head", expectedHead],
    ["upstream-base-sha", upstreamBaseSha],
    ["initial-sha", initialSha],
  ]) {
    if (!SHA_RE.test(value)) throw new Error(`invalid --${label}`);
  }
  for (const [label, value] of [
    ["automation-sha", automationSha],
    ["automation-runtime", automationRuntime],
  ]) {
    if (!/^[0-9a-f]{64}$/.test(value)) throw new Error(`invalid --${label}`);
  }
  const state = readState(stateFile);
  if (!state) throw new Error("audit loop state is missing");
  validatePruneState(state);
  if (state.target !== target || state.max !== max) {
    throw new Error("audit loop state target/max does not match the workflow inputs");
  }
  if (state.rounds_completed !== expectedRound) {
    throw new Error("audit loop state round does not match the expected previous round");
  }
  if (state.pending_round !== undefined && state.pending_round !== null) {
    throw new Error("audit loop state has a pending round");
  }
  if (state.history.length !== expectedRound) {
    throw new Error("audit loop state history length is inconsistent");
  }
  const metadata = readPrunedJson(metadataFile, "metadata.json");
  assertExactKeys(
    metadata,
    [
      "audited_sha",
      "automation_runtime",
      "automation_sha",
      "head_sha",
      "initial_candidate_sha",
      "max",
      "round",
      "target",
      "upstream_base_sha",
      "upstream_tag",
    ],
    "metadata.json",
  );
  if (!Number.isInteger(metadata.round) || metadata.round !== expectedRound) {
    throw new Error("metadata.json round does not match the expected previous round");
  }
  if (metadata.target !== target || metadata.max !== max) {
    throw new Error("metadata.json target/max does not match the workflow inputs");
  }
  if (metadata.upstream_tag !== upstreamTag) {
    throw new Error("metadata.json upstream_tag mismatch");
  }
  if (
    metadata.upstream_base_sha !== upstreamBaseSha ||
    metadata.initial_candidate_sha !== initialSha
  ) {
    throw new Error("metadata.json upstream base or initial candidate mismatch");
  }
  if (
    metadata.automation_sha !== automationSha ||
    metadata.automation_runtime !== automationRuntime
  ) {
    throw new Error("metadata.json automation hashes mismatch");
  }
  if (!SHA_RE.test(metadata.head_sha) || !SHA_RE.test(metadata.audited_sha)) {
    throw new Error("metadata.json SHA fields are invalid");
  }
  if (metadata.head_sha !== expectedHead) {
    throw new Error("metadata.json head SHA does not match the previous round output");
  }
  if (expectedRound === 0) {
    if (expectedHead !== initialSha) {
      throw new Error("initial audited head does not match the initial candidate");
    }
    if (
      state.rounds_completed !== 0 ||
      state.last_head_sha !== null ||
      state.last_audited_sha !== null ||
      state.clean_round !== null ||
      state.clean_sha !== null ||
      state.last_round_clean !== false ||
      state.passed !== false ||
      state.stopped !== false ||
      metadata.head_sha !== initialSha ||
      metadata.audited_sha !== initialSha
    ) {
      throw new Error("initial round state or metadata is inconsistent");
    }
    return;
  }
  const last = state.history[state.history.length - 1];
  if (!last || last.round !== expectedRound) {
    throw new Error("audit loop state history is missing the expected round");
  }
  if (
    state.last_head_sha !== last.head_sha ||
    state.last_audited_sha !== last.audited_sha ||
    state.last_head_sha !== expectedHead ||
    metadata.head_sha !== state.last_head_sha ||
    metadata.audited_sha !== state.last_audited_sha ||
    last.head_sha !== metadata.head_sha ||
    last.audited_sha !== metadata.audited_sha
  ) {
    throw new Error("metadata.json does not match the recorded state history");
  }
  const lastClean = last.issues_found === false;
  const expectedPassed = lastClean && expectedRound >= target;
  const expectedStopped = expectedPassed || (!lastClean && expectedRound >= max);
  if (expectedRound > max) {
    throw new Error("audit loop state exceeds the configured maximum rounds");
  }
  if (lastClean) {
    if (
      state.clean_round !== expectedRound ||
      state.clean_sha !== last.head_sha ||
      state.last_round_clean !== true ||
      state.passed !== expectedPassed ||
      state.stopped !== expectedStopped
    ) {
      throw new Error("audit loop state clean run fields are inconsistent");
    }
  } else if (
    state.clean_round !== null ||
    state.clean_sha !== null ||
    state.last_round_clean !== false ||
    state.passed !== false ||
    state.stopped !== expectedStopped
  ) {
    throw new Error("audit loop state finding run fields are inconsistent");
  }
};

const commandInitState = (args) => {
  const stateFile = requiredArg(args, "state");
  const target = Number(requiredArg(args, "target"));
  const max = Number(requiredArg(args, "max"));
  if (!Number.isInteger(target) || target < MIN_AUDIT_ROUNDS) {
    throw new Error(`target audit rounds must be at least ${MIN_AUDIT_ROUNDS}`);
  }
  if (target > MAX_TARGET_ROUNDS) {
    throw new Error(`target audit rounds must not exceed ${MAX_TARGET_ROUNDS}`);
  }
  if (!Number.isInteger(max) || max < target || max > MAX_AUDIT_ROUNDS) {
    throw new Error("invalid audit max rounds");
  }
  atomicWriteText(stateFile, `${JSON.stringify(initialState(target, max), null, 2)}\n`);
};

const commandBeginRound = (args) => {
  const stateFile = requiredArg(args, "state");
  const round = Number(requiredArg(args, "round"));
  const sha = requiredArg(args, "sha");
  const reportRoot = args["report-dir"];
  if (!Number.isInteger(round) || round < 1) throw new Error("invalid --round");
  if (!SHA_RE.test(sha)) throw new Error("invalid --sha");
  const state = readState(stateFile);
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("audit loop state is missing or invalid");
  }
  if (state.passed || state.stopped) throw new Error("audit loop already stopped");
  if (state.pending_round !== undefined && state.pending_round !== null) {
    throw new Error("audit loop already has a pending round");
  }
  if (round !== state.rounds_completed + 1) {
    throw new Error(`unexpected audit round ${round}; expected ${state.rounds_completed + 1}`);
  }
  const previous = Array.isArray(state.history)
    ? state.history[state.history.length - 1]
    : undefined;
  if (previous && previous.head_sha !== sha) {
    throw new Error(`audit round ${round} does not start from the previous candidate`);
  }
  const next = { ...state, pending_round: { round, audited_sha: sha } };
  atomicWriteText(stateFile, `${JSON.stringify(next, null, 2)}\n`);
  if (reportRoot) {
    atomicWriteText(NodePath.join(reportRoot, "index.json"), `${JSON.stringify(next, null, 2)}\n`);
  }
};

const commandSanitize = (args) => {
  const rawDir = requiredArg(args, "raw-dir");
  const outDir = requiredArg(args, "out-dir");
  const sha = requiredArg(args, "sha");
  const round = Number(requiredArg(args, "round"));
  if (!SHA_RE.test(sha)) throw new Error("invalid --sha");
  if (!Number.isInteger(round) || round < 1) throw new Error("invalid --round");
  const secret = process.env.TRULYOPEN_AGENT_API_KEY ?? "";
  const failures = [];
  const sanitizedReports = new Map();
  for (const dimension of DIMENSIONS) {
    const rawFile = NodePath.join(rawDir, `report-${dimension}.json`);
    try {
      const rawParsed = readReportFile(rawFile);
      assertNoControlCharacters(rawParsed, `report-${dimension}`);
      const scrubbed = scrubEnvValue(rawParsed);
      const credential = findCredentialMaterial(scrubbed, secret);
      if (credential) {
        throw new Error(
          `report-${dimension} contains prohibited credential material (${credential})`,
        );
      }
      const parsed = normalizeRawInput(scrubbed, secret);
      if (secret && JSON.stringify(parsed).includes(secret)) {
        throw new Error(`report-${dimension} still contains protected secret material`);
      }
      const checked = validateReport(parsed, { sha, round, dimension });
      if (checked.errors.length > 0) {
        throw new Error(`report-${dimension} invalid: ${checked.errors.join("; ")}`);
      }
      sanitizedReports.set(dimension, sanitizeValue(checked.report, secret));
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
  for (const dimension of DIMENSIONS) {
    writeText(
      NodePath.join(outDir, `report-${dimension}.json`),
      `${JSON.stringify(sanitizedReports.get(dimension), null, 2)}\n`,
    );
  }
  // Raw agent output and unsanitized reports must never be uploaded or kept alongside reports.
  for (const dimension of DIMENSIONS) {
    NodeFS.rmSync(NodePath.join(rawDir, `report-${dimension}.json`), { force: true });
  }
};

const appendGithubOutput = (file, values) => {
  if (!file) return;
  const output = Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  NodeFS.appendFileSync(file, `${output}\n`);
};

const readState = (file) => {
  if (!NodeFS.existsSync(file)) return null;
  return JSON.parse(readText(file));
};

export function initialState(target, max) {
  return {
    target,
    max,
    rounds_completed: 0,
    clean_round: null,
    clean_sha: null,
    last_audited_sha: null,
    last_head_sha: null,
    last_round_clean: false,
    passed: false,
    stopped: false,
    pending_round: null,
    history: [],
  };
}

export function recordRound(stateInput, input) {
  if (!Number.isInteger(input.target) || input.target < MIN_AUDIT_ROUNDS) {
    throw new Error(`target audit rounds must be at least ${MIN_AUDIT_ROUNDS}`);
  }
  if (input.target > MAX_TARGET_ROUNDS) {
    throw new Error(`target audit rounds must not exceed ${MAX_TARGET_ROUNDS}`);
  }
  if (!Number.isInteger(input.max) || input.max < input.target || input.max > MAX_AUDIT_ROUNDS) {
    throw new Error("invalid audit max rounds");
  }
  const state = stateInput ? structuredClone(stateInput) : initialState(input.target, input.max);
  if (state.target !== input.target || state.max !== input.max) {
    throw new Error("audit round target/max changed during a run");
  }
  if (state.passed || state.stopped) throw new Error("audit loop already stopped");
  if (state.pending_round !== undefined && state.pending_round !== null) {
    if (
      !state.pending_round ||
      typeof state.pending_round !== "object" ||
      state.pending_round.round !== input.round ||
      state.pending_round.audited_sha !== input.auditedSha
    ) {
      throw new Error(`audit round ${input.round} does not match the pending audited round`);
    }
  }
  if (!Number.isInteger(input.round) || input.round !== state.rounds_completed + 1) {
    throw new Error(
      `unexpected audit round ${input.round}; expected ${state.rounds_completed + 1}`,
    );
  }
  if (input.round > state.max) throw new Error("audit round exceeds configured maximum");
  if (!SHA_RE.test(input.auditedSha) || !SHA_RE.test(input.head)) {
    throw new Error("audited and head SHAs must be 40-character commit SHAs");
  }
  const previous = state.history[state.history.length - 1];
  if (previous && input.auditedSha !== previous.head_sha) {
    throw new Error(
      `audit round ${input.round} must start from the previous round candidate ${previous.head_sha}`,
    );
  }
  if (input.issuesFound) {
    if (input.head === input.auditedSha) {
      throw new Error("audit found issues but repair produced no new candidate commit");
    }
  } else if (input.head !== input.auditedSha) {
    throw new Error("candidate changed after audit; the clean audit is invalidated");
  }
  if (!input.issuesFound && input.repairSummary) {
    throw new Error("clean audit round cannot carry a repair summary");
  }
  state.rounds_completed = input.round;
  state.last_audited_sha = input.auditedSha;
  state.last_head_sha = input.head;
  state.pending_round = null;
  const entry = {
    round: input.round,
    audited_sha: input.auditedSha,
    head_sha: input.head,
    issues_found: input.issuesFound,
    committed_sha: input.issuesFound ? input.head : null,
    clean_sha: input.issuesFound ? null : input.head,
  };
  if (input.issuesFound && input.repairSummary) entry.repair_summary = input.repairSummary;
  state.history.push(entry);
  if (input.issuesFound) {
    state.clean_round = null;
    state.clean_sha = null;
    state.last_round_clean = false;
    state.passed = false;
    state.stopped = false;
    if (input.round >= state.max) {
      state.stopped = true;
      return {
        state,
        continueLoop: false,
        error: `no clean audit round after ${state.max} rounds (cost/round limit reached)`,
      };
    }
    return { state, continueLoop: true };
  }
  state.clean_round = input.round;
  state.clean_sha = input.head;
  state.last_round_clean = true;
  state.passed = input.round >= state.target;
  state.stopped = state.passed;
  return { state, continueLoop: !state.passed };
}

export function finalGate(state, head, reportRoot) {
  const errors = [];
  if (!state || typeof state !== "object") {
    return ["audit loop state is missing"];
  }
  if (!SHA_RE.test(head)) errors.push("final head must be a 40-character commit SHA");
  if (state.stopped !== true || state.passed !== true) errors.push("audit loop did not pass");
  if (state.pending_round !== undefined && state.pending_round !== null) {
    errors.push("audit loop has an unfinalized pending round");
  }
  if (!state.last_round_clean) errors.push("final audit round was not clean");
  if (!Number.isInteger(state.target) || state.target < MIN_AUDIT_ROUNDS) {
    errors.push(`target audit rounds must be at least ${MIN_AUDIT_ROUNDS}`);
  }
  if (!Number.isInteger(state.target) || state.target > MAX_TARGET_ROUNDS) {
    errors.push(`target audit rounds must not exceed ${MAX_TARGET_ROUNDS}`);
  }
  if (!Number.isInteger(state.max) || state.max < state.target || state.max > MAX_AUDIT_ROUNDS) {
    errors.push("audit max rounds is invalid");
  }
  if (!Number.isInteger(state.rounds_completed) || state.rounds_completed < MIN_AUDIT_ROUNDS) {
    errors.push(
      `only ${state.rounds_completed} audit rounds completed; need at least ${MIN_AUDIT_ROUNDS}`,
    );
  }
  if (state.rounds_completed < state.target) {
    errors.push(`only ${state.rounds_completed} audit rounds completed; required ${state.target}`);
  }
  if (state.rounds_completed > state.max) errors.push("audit rounds exceeded configured maximum");
  if (state.clean_round !== state.rounds_completed) {
    errors.push("final audit round is not the latest clean round");
  }
  if (!state.clean_sha || state.clean_sha !== head) {
    errors.push("final candidate SHA does not match the last clean audit SHA");
  }
  if (state.last_audited_sha !== head) {
    errors.push("candidate changed after the last audit");
  }
  if (state.last_head_sha !== head) errors.push("audit loop head SHA does not match candidate");
  const history = Array.isArray(state.history) ? state.history : [];
  if (history.length !== state.rounds_completed) {
    errors.push("audit history length does not match completed rounds");
  }
  for (let index = 0; index < history.length; index += 1) {
    const entry = history[index];
    const expectedRound = index + 1;
    if (!entry || typeof entry !== "object") {
      errors.push(`history[${index}] is invalid`);
      continue;
    }
    if (entry.round !== expectedRound)
      errors.push(`history[${index}].round must be ${expectedRound}`);
    if (!SHA_RE.test(entry.audited_sha) || !SHA_RE.test(entry.head_sha)) {
      errors.push(`history[${index}] has an invalid SHA`);
      continue;
    }
    if (index > 0 && entry.audited_sha !== history[index - 1].head_sha) {
      errors.push(`audit round ${expectedRound} did not start from the previous round head`);
    }
    if (entry.issues_found === true) {
      if (entry.head_sha === entry.audited_sha) {
        errors.push(`audit round ${expectedRound} found issues without a new candidate commit`);
      }
      if (entry.committed_sha !== entry.head_sha || entry.clean_sha !== null) {
        errors.push(`audit round ${expectedRound} has inconsistent repair fields`);
      }
    } else if (entry.issues_found === false) {
      if (entry.head_sha !== entry.audited_sha) {
        errors.push(`audit round ${expectedRound} was clean but candidate changed`);
      }
      if (entry.committed_sha !== null || entry.clean_sha !== entry.head_sha) {
        errors.push(`audit round ${expectedRound} has inconsistent clean fields`);
      }
    } else {
      errors.push(`history[${index}].issues_found is invalid`);
    }
  }
  const last = history[history.length - 1];
  if (
    !last ||
    last.issues_found !== false ||
    last.round !== state.rounds_completed ||
    last.head_sha !== head ||
    last.audited_sha !== head ||
    last.clean_sha !== head
  ) {
    errors.push("last audit round is not a clean full audit of the final candidate");
  }
  if (typeof reportRoot === "string" && reportRoot.length > 0) {
    if (!NodeFS.existsSync(reportRoot)) {
      errors.push("audit report directory is missing");
      return errors;
    }
    const reportRounds = NodeFS.readdirSync(reportRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^round-\d+$/.test(entry.name))
      .map((entry) => Number(entry.name.slice("round-".length)))
      .sort((a, b) => a - b);
    if (reportRounds.length !== history.length) {
      errors.push(
        `expected ${history.length} audit report round directories, found ${reportRounds.length}`,
      );
    }
    for (let index = 0; index < history.length; index += 1) {
      const entry = history[index];
      if (!entry || !SHA_RE.test(entry.audited_sha)) continue;
      const roundDir = NodePath.join(reportRoot, `round-${entry.round}`);
      const reports = [];
      for (const dimension of DIMENSIONS) {
        try {
          const raw = readReportFile(NodePath.join(roundDir, `report-${dimension}.json`));
          const checked = validateReport(raw, {
            sha: entry.audited_sha,
            round: entry.round,
            dimension,
          });
          if (checked.errors.length > 0) {
            errors.push(`round ${entry.round} report-${dimension}: ${checked.errors.join("; ")}`);
          } else {
            reports.push(checked.report);
          }
        } catch (error) {
          errors.push(
            `round ${entry.round}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (reports.length === DIMENSIONS.length) {
        const issuesFound = reports.some((report) =>
          report.findings.some((finding) => finding.status === "real"),
        );
        if (issuesFound !== entry.issues_found) {
          errors.push(`round ${entry.round} report findings disagree with state history`);
        }
      }
      try {
        const summary = readReportFile(NodePath.join(roundDir, "summary.json"));
        if (
          summary.round !== entry.round ||
          summary.candidate_sha !== entry.audited_sha ||
          summary.issues_found !== entry.issues_found
        ) {
          errors.push(`round ${entry.round} summary.json disagrees with state history`);
        }
      } catch (error) {
        errors.push(
          `round ${entry.round}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (entry.issues_found) {
        try {
          const repair = readReportFile(NodePath.join(roundDir, "repair-summary.json"));
          if (
            repair.round !== entry.round ||
            repair.audited_sha !== entry.audited_sha ||
            repair.head_sha !== entry.head_sha
          ) {
            errors.push(`round ${entry.round} repair-summary.json disagrees with state history`);
          }
        } catch (error) {
          errors.push(
            `round ${entry.round}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  }
  return errors;
}

const commandEvaluate = (args) => {
  const reportDir = requiredArg(args, "report-dir");
  const sha = requiredArg(args, "sha");
  const round = Number(requiredArg(args, "round"));
  const findingsOut = requiredArg(args, "findings-out");
  const summaryDir = requiredArg(args, "summary-dir");
  const githubOutput = args["github-output"];
  if (!SHA_RE.test(sha)) throw new Error("invalid --sha");
  const reports = [];
  const errors = [];
  for (const dimension of DIMENSIONS) {
    const file = NodePath.join(reportDir, `report-${dimension}.json`);
    try {
      const raw = readReportFile(file);
      const checked = validateReport(raw, { sha, round, dimension });
      if (checked.errors.length > 0) {
        errors.push(`report-${dimension}: ${checked.errors.join("; ")}`);
      } else {
        reports.push(checked.report);
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (errors.length > 0) throw new Error(errors.join("\n"));
  const issuesFound = computeIssuesFound(reports);
  // Keep status and findings consistent.
  for (const report of reports) {
    const hasReal = report.findings.some((finding) => finding.status === "real");
    if (hasReal && report.status === "clean") {
      throw new Error(`report-${report.dimension} has real findings but status clean`);
    }
    if (!hasReal && report.status === "issues_found") {
      throw new Error(`report-${report.dimension} status issues_found lacks real findings`);
    }
  }
  const realFindings = reports.flatMap((report) =>
    report.findings
      .filter((finding) => finding.status === "real")
      .map((finding) => ({ dimension: report.dimension, ...finding })),
  );
  const summary = buildSummaryObject(reports, round, sha);
  atomicWriteText(
    NodePath.join(summaryDir, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  atomicWriteText(
    NodePath.join(summaryDir, "summary.md"),
    buildSummaryMarkdown(reports, round, sha),
  );
  const findingLines = [
    `Audit round ${round} found ${realFindings.length} real issue(s) on candidate ${sha}.`,
    "",
    ...realFindings.flatMap((finding) => [
      `- [${finding.severity}] (${finding.dimension}) ${finding.summary}`,
      `  - evidence: ${finding.evidence}`,
      finding.fix ? `  - suggested fix: ${finding.fix}` : "",
      "",
    ]),
    "Fix every real finding without editing protected paths. Run the full verification suite before finishing.",
    "",
  ];
  writeText(findingsOut, `${findingLines.join("\n")}\n`);
  appendGithubOutput(githubOutput, { issues_found: issuesFound ? "true" : "false" });
};

const commandRecordRound = (args) => {
  const stateFile = requiredArg(args, "state");
  const round = Number(requiredArg(args, "round"));
  const target = Number(requiredArg(args, "target"));
  const max = Number(requiredArg(args, "max"));
  const auditedSha = requiredArg(args, "audited-sha");
  const head = requiredArg(args, "head");
  const issuesFound = requiredArg(args, "issues") === "true";
  const reportRoot = requiredArg(args, "report-dir");
  const githubOutput = args["github-output"];
  const repairFilesArg = args["repair-files"];
  if (!Number.isInteger(round) || round < 1) throw new Error("invalid --round");
  if (!Number.isInteger(target) || target < MIN_AUDIT_ROUNDS) {
    throw new Error(`target audit rounds must be at least ${MIN_AUDIT_ROUNDS}`);
  }
  if (target > MAX_TARGET_ROUNDS)
    throw new Error(`target audit rounds must not exceed ${MAX_TARGET_ROUNDS}`);
  if (!Number.isInteger(max) || max < target || max > MAX_AUDIT_ROUNDS) {
    throw new Error("invalid audit max rounds");
  }
  const state = readState(stateFile);
  if (issuesFound) {
    if (!repairFilesArg || !NodeFS.existsSync(repairFilesArg)) {
      throw new Error("--repair-files is required when issues were found");
    }
  }
  const roundDir = NodePath.join(reportRoot, `round-${round}`);
  let repairSummary;
  const validatedReports = [];
  for (const dimension of DIMENSIONS) {
    const report = validateReport(
      readReportFile(NodePath.join(roundDir, `report-${dimension}.json`)),
      {
        sha: auditedSha,
        round,
        dimension,
      },
    );
    if (report.errors.length > 0) {
      throw new Error(`round ${round} report-${dimension}: ${report.errors.join("; ")}`);
    }
    validatedReports.push(report.report);
  }
  if (issuesFound) {
    if (!SHA_RE.test(auditedSha) || !SHA_RE.test(head))
      throw new Error("invalid SHA for repair summary");
    const fixedFindings = [];
    for (const report of validatedReports) {
      for (const finding of report.findings) {
        if (finding.status === "real") {
          fixedFindings.push({
            dimension: report.dimension,
            severity: finding.severity,
            summary: finding.summary,
            ...(finding.fix ? { suggested_fix: finding.fix } : {}),
          });
        }
      }
    }
    const repairFilesRaw = NodeFS.existsSync(repairFilesArg) ? readText(repairFilesArg) : "";
    const changedFileCount = repairFilesRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(0, 1000).length;
    repairSummary = sanitizeValue(
      {
        round,
        audited_sha: auditedSha,
        head_sha: head,
        commit: head,
        changed_file_count: changedFileCount,
        fixed_findings: fixedFindings.slice(0, 50),
      },
      process.env.TRULYOPEN_AGENT_API_KEY ?? "",
    );
  }
  const result = recordRound(state, {
    target,
    max,
    round,
    auditedSha,
    head,
    issuesFound,
    ...(repairSummary ? { repairSummary } : {}),
  });
  atomicWriteText(stateFile, `${JSON.stringify(result.state, null, 2)}\n`);
  atomicWriteText(
    NodePath.join(reportRoot, "index.json"),
    `${JSON.stringify(result.state, null, 2)}\n`,
  );
  if (repairSummary) {
    const safeRepair = sanitizeValue(repairSummary, process.env.TRULYOPEN_AGENT_API_KEY ?? "");
    atomicWriteText(
      NodePath.join(roundDir, "repair-summary.json"),
      `${JSON.stringify(safeRepair, null, 2)}\n`,
    );
    atomicWriteText(
      NodePath.join(roundDir, "summary.md"),
      buildSummaryMarkdown(validatedReports, round, auditedSha, safeRepair),
    );
  }
  appendGithubOutput(githubOutput, {
    continue: result.continueLoop ? "true" : "false",
    rounds_completed: result.state.rounds_completed,
    clean_round: result.state.clean_round ?? "",
    clean_sha: result.state.clean_sha ?? "",
    passed: result.state.passed ? "true" : "false",
  });
  if (result.error) throw new Error(result.error);
};

const RAW_ENV_DUMP_RE =
  /(?:^|\n)(?:PATH|HOME|PWD|USER|SHELL|NODE_OPTIONS|BASH_ENV|LD_PRELOAD|RUNNER_[A-Z_]+|GITHUB_[A-Z_]+|TRULYOPEN_[A-Z_]+|GH_TOKEN|GITHUB_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY)=/m;

const assertSafeOutputValue = (value, label) => {
  if (typeof value === "string") {
    if (FORBIDDEN_CONTROL_RE.test(value) || ANSI_ESCAPE_RE.test(value)) {
      throw new Error(`${label} contains control characters`);
    }
    ANSI_ESCAPE_RE.lastIndex = 0;
    const credential = findCredentialMaterial(value, "");
    if (credential) throw new Error(`${label} contains credential material (${credential})`);
    if (RAW_ENV_DUMP_RE.test(normalizeForSecretScan(value))) {
      throw new Error(`${label} contains an environment assignment`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertSafeOutputValue(entry, `${label}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_CONTROL_RE.test(key) || ANSI_ESCAPE_RE.test(key)) {
        throw new Error(`${label} contains control characters in a field name`);
      }
      ANSI_ESCAPE_RE.lastIndex = 0;
      assertSafeOutputValue(entry, `${label}.${key}`);
    }
  }
};

const readPrunedJson = (full, label) => {
  const stat = NodeFS.lstatSync(full);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_REPORT_BYTES) {
    throw new Error(`${label} is not a regular report file under ${MAX_REPORT_BYTES} bytes`);
  }
  let parsed;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(full, "utf8"));
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  assertSafeOutputValue(parsed, label);
  return parsed;
};

const readPrunedText = (full, label) => {
  const stat = NodeFS.lstatSync(full);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_REPORT_BYTES) {
    throw new Error(`${label} is not a regular report file under ${MAX_REPORT_BYTES} bytes`);
  }
  const text = NodeFS.readFileSync(full, "utf8");
  assertSafeOutputValue(text, label);
  return text;
};

const assertExactKeys = (value, expectedKeys, label) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  const actual = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} contains unsupported or missing fields`);
  }
};

const validatePruneState = (state) => {
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("audit loop state is invalid");
  }
  if (!Array.isArray(state.history)) throw new Error("audit loop state history is invalid");
  if (
    !Number.isInteger(state.rounds_completed) ||
    state.rounds_completed < 0 ||
    state.history.length !== state.rounds_completed
  ) {
    throw new Error("audit loop state rounds/history is inconsistent");
  }
  const allowedHistoryKeys = new Set([
    "round",
    "audited_sha",
    "head_sha",
    "issues_found",
    "committed_sha",
    "clean_sha",
    "repair_summary",
  ]);
  state.history.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`audit loop state history[${index}] is invalid`);
    }
    if (Object.keys(entry).some((key) => !allowedHistoryKeys.has(key))) {
      throw new Error(`audit loop state history[${index}] contains unsupported fields`);
    }
    if (entry.round !== index + 1) {
      throw new Error(`audit loop state history[${index}].round is invalid`);
    }
    if (!SHA_RE.test(entry.audited_sha) || !SHA_RE.test(entry.head_sha)) {
      throw new Error(`audit loop state history[${index}] has an invalid SHA`);
    }
    if (typeof entry.issues_found !== "boolean") {
      throw new Error(`audit loop state history[${index}].issues_found is invalid`);
    }
    if (index > 0 && entry.audited_sha !== state.history[index - 1].head_sha) {
      throw new Error(`audit loop state history[${index}] does not start from the previous head`);
    }
    if (entry.issues_found) {
      if (
        entry.head_sha === entry.audited_sha ||
        entry.committed_sha !== entry.head_sha ||
        entry.clean_sha !== null
      ) {
        throw new Error(`audit loop state history[${index}] has inconsistent repair fields`);
      }
    } else if (
      entry.head_sha !== entry.audited_sha ||
      entry.committed_sha !== null ||
      entry.clean_sha !== entry.head_sha
    ) {
      throw new Error(`audit loop state history[${index}] has inconsistent clean fields`);
    }
  });
  if (state.pending_round !== undefined && state.pending_round !== null) {
    const pending = state.pending_round;
    assertExactKeys(pending, ["round", "audited_sha"], "audit loop pending_round");
    if (pending.round !== state.rounds_completed + 1) {
      throw new Error("audit loop pending round is out of sequence");
    }
    if (!SHA_RE.test(pending.audited_sha)) {
      throw new Error("audit loop pending round has an invalid SHA");
    }
    const previous = state.history[state.history.length - 1];
    if (previous && previous.head_sha !== pending.audited_sha) {
      throw new Error("audit loop pending round does not start from the previous candidate");
    }
  }
};

const DIAGNOSTIC_OUTPUT_KEYS = [
  "category",
  "dimension",
  "duration_seconds",
  "ended_at",
  "exit_code",
  "started_at",
  "status",
  "timed_out",
];

const validateDiagnosticsObject = (parsed, { round, sha, label }) => {
  assertExactKeys(
    parsed,
    ["all_succeeded", "candidate_sha", "dimensions", "generated_at", "round"],
    label,
  );
  if (parsed.round !== round) throw new Error(`${label} round mismatch`);
  if (parsed.candidate_sha !== sha || !SHA_RE.test(parsed.candidate_sha)) {
    throw new Error(`${label} candidate_sha does not match recorded round`);
  }
  if (typeof parsed.generated_at !== "string" || !ISO_TIMESTAMP_RE.test(parsed.generated_at)) {
    throw new Error(`${label} generated_at is invalid`);
  }
  if (typeof parsed.all_succeeded !== "boolean") {
    throw new Error(`${label} all_succeeded must be a boolean`);
  }
  if (!Array.isArray(parsed.dimensions) || parsed.dimensions.length !== DIMENSIONS.length) {
    throw new Error(`${label} has invalid dimensions`);
  }
  const dimensions = parsed.dimensions.map((entry, index) => {
    const entryLabel = `${label} dimensions[${index}]`;
    assertExactKeys(entry, DIAGNOSTIC_OUTPUT_KEYS, entryLabel);
    const dimension = DIMENSIONS[index];
    if (entry.dimension !== dimension) throw new Error(`${entryLabel} dimension mismatch`);
    if (typeof entry.started_at !== "string" || !ISO_TIMESTAMP_RE.test(entry.started_at)) {
      throw new Error(`${entryLabel} started_at is invalid`);
    }
    if (typeof entry.ended_at !== "string" || !ISO_TIMESTAMP_RE.test(entry.ended_at)) {
      throw new Error(`${entryLabel} ended_at is invalid`);
    }
    if (
      !Number.isInteger(entry.duration_seconds) ||
      entry.duration_seconds < 0 ||
      entry.duration_seconds > 24 * 60 * 60
    ) {
      throw new Error(`${entryLabel} duration_seconds is invalid`);
    }
    if (!Number.isInteger(entry.exit_code) || entry.exit_code < 0 || entry.exit_code > 255) {
      throw new Error(`${entryLabel} exit_code is invalid`);
    }
    if (typeof entry.timed_out !== "boolean") {
      throw new Error(`${entryLabel} timed_out must be a boolean`);
    }
    const timedOut = entry.timed_out || entry.exit_code === 124 || entry.exit_code === 137;
    if (entry.timed_out !== timedOut) throw new Error(`${entryLabel} timed_out is inconsistent`);
    const status = timedOut ? "timed_out" : entry.exit_code === 0 ? "ok" : "failed";
    const category = timedOut
      ? "timeout"
      : entry.exit_code === 0
        ? "ok"
        : entry.exit_code === 127
          ? "command_not_found"
          : "agent_error";
    if (entry.status !== status || entry.category !== category) {
      throw new Error(`${entryLabel} status/category is inconsistent`);
    }
    return {
      dimension,
      started_at: entry.started_at,
      ended_at: entry.ended_at,
      duration_seconds: entry.duration_seconds,
      exit_code: entry.exit_code,
      timed_out: entry.timed_out,
      status,
      category,
    };
  });
  if (parsed.all_succeeded !== dimensions.every((entry) => entry.status === "ok")) {
    throw new Error(`${label} all_succeeded is inconsistent`);
  }
  return {
    round,
    candidate_sha: sha,
    generated_at: parsed.generated_at,
    all_succeeded: parsed.all_succeeded,
    dimensions,
  };
};

const validateRepairSummaryObject = (parsed, label) => {
  assertExactKeys(
    parsed,
    ["audited_sha", "changed_file_count", "commit", "fixed_findings", "head_sha", "round"],
    label,
  );
  if (!Number.isInteger(parsed.round) || parsed.round < 1) {
    throw new Error(`${label} round is invalid`);
  }
  if (
    !SHA_RE.test(parsed.audited_sha) ||
    !SHA_RE.test(parsed.head_sha) ||
    !SHA_RE.test(parsed.commit) ||
    parsed.commit !== parsed.head_sha
  ) {
    throw new Error(`${label} SHA fields are invalid`);
  }
  if (
    !Number.isInteger(parsed.changed_file_count) ||
    parsed.changed_file_count < 0 ||
    parsed.changed_file_count > 1000
  ) {
    throw new Error(`${label} changed_file_count is invalid`);
  }
  if (!Array.isArray(parsed.fixed_findings) || parsed.fixed_findings.length > 50) {
    throw new Error(`${label} fixed_findings is invalid`);
  }
  const fixedFindings = parsed.fixed_findings.map((entry, index) => {
    const entryLabel = `${label} fixed_findings[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`${entryLabel} must be an object`);
    }
    const keys = Object.keys(entry);
    if (
      keys.some((key) => !["dimension", "severity", "summary", "suggested_fix"].includes(key)) ||
      !keys.includes("dimension") ||
      !keys.includes("severity") ||
      !keys.includes("summary")
    ) {
      throw new Error(`${entryLabel} contains unsupported or missing fields`);
    }
    if (!DIMENSIONS.includes(entry.dimension))
      throw new Error(`${entryLabel} dimension is invalid`);
    if (!SEVERITIES.has(entry.severity)) throw new Error(`${entryLabel} severity is invalid`);
    if (
      typeof entry.summary !== "string" ||
      entry.summary.trim().length === 0 ||
      entry.summary.length > 2000
    ) {
      throw new Error(`${entryLabel} summary is invalid`);
    }
    if (
      entry.suggested_fix !== undefined &&
      (typeof entry.suggested_fix !== "string" || entry.suggested_fix.length > 2000)
    ) {
      throw new Error(`${entryLabel} suggested_fix is invalid`);
    }
    return {
      dimension: entry.dimension,
      severity: entry.severity,
      summary: entry.summary,
      ...(entry.suggested_fix !== undefined ? { suggested_fix: entry.suggested_fix } : {}),
    };
  });
  return {
    round: parsed.round,
    audited_sha: parsed.audited_sha,
    head_sha: parsed.head_sha,
    commit: parsed.commit,
    changed_file_count: parsed.changed_file_count,
    fixed_findings: fixedFindings,
  };
};

const commandErrorSummary = (args) => {
  const rawDir = requiredArg(args, "raw-dir");
  const round = Number(requiredArg(args, "round"));
  if (!Number.isInteger(round) || round < 1) throw new Error("invalid --round");
  if (!NodeFS.existsSync(rawDir)) return;
  const secret = process.env.TRULYOPEN_AGENT_API_KEY ?? "";
  for (const dimension of DIMENSIONS) {
    const file = NodePath.join(rawDir, `agent-${dimension}.log`);
    if (!NodeFS.existsSync(file)) continue;
    const stat = NodeFS.lstatSync(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) continue;
    const raw = NodeFS.readFileSync(file, "utf8");
    const cleaned = raw
      .split(/\r?\n/)
      .map((line) => stripTerminalControls(line))
      .join("\n");
    const text = redactString(scrubEnvAssignments(cleaned), secret);
    const lines = text
      .split(/\r?\n/)
      .map((line) => stripTerminalControls(line).trim())
      .filter((line) => line.length > 0);
    const interesting = lines
      .filter((line) =>
        /(error|fail|exception|timeout|timed out|rate.?limit|429|5\d\d|context|token|usag|quota|refus|denied|invalid|panic|unauthorized|forbidden)/i.test(
          line,
        ),
      )
      .slice(-10);
    const selected = interesting.length > 0 ? interesting : lines.slice(-3);
    const excerpt = selected.join(" | ").slice(0, 1400);
    if (excerpt.length > 0) {
      console.log(`round ${round} dimension ${dimension} error summary: ${excerpt}`);
    }
  }
};

const commandPrune = (args) => {
  const dir = requiredArg(args, "dir");
  const stateFile = requiredArg(args, "state");
  if (!NodeFS.existsSync(dir)) throw new Error("audit report directory is missing");
  const rootStat = NodeFS.lstatSync(dir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("audit report directory must be a real directory");
  }
  let state = null;
  if (NodeFS.existsSync(stateFile)) {
    try {
      state = readState(stateFile);
    } catch {
      throw new Error("audit loop state is not valid JSON");
    }
    validatePruneState(state);
  }
  const removed = [];
  const kept = [];
  const removePath = (full) => {
    NodeFS.rmSync(full, { recursive: true, force: true });
    removed.push(full);
  };
  const pruneWalk = (current, prefix) => {
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const full = NodePath.join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const stat = NodeFS.lstatSync(full);
      if (stat.isSymbolicLink()) {
        removePath(full);
        continue;
      }
      if (stat.isDirectory()) {
        if (prefix !== "" || !/^round-\d+$/.test(entry.name)) {
          removePath(full);
          continue;
        }
        pruneWalk(full, rel);
        continue;
      }
      if (!stat.isFile() || !REPORT_FILE_PATTERN.test(rel)) {
        removePath(full);
        continue;
      }
      kept.push({ rel, full });
    }
  };
  pruneWalk(dir, "");
  if (!state) {
    if (kept.length > 0) throw new Error("audit loop state is missing");
    if (args["fail-on-removed"] === "true" && removed.length > 0) {
      throw new Error("audit report directory contains non-allowlisted files or symlinks");
    }
    return removed.length;
  }
  const canonicalStateJson = `${JSON.stringify(state, null, 2)}\n`;
  const indexFile = NodePath.join(dir, "index.json");
  if (NodeFS.existsSync(indexFile)) {
    const parsed = readPrunedJson(indexFile, "index.json");
    if (!deepEqualJson(parsed, state)) throw new Error("index.json disagrees with loop state");
    atomicWriteText(indexFile, canonicalStateJson);
  } else if (kept.length > 0) {
    throw new Error("index.json is missing from audit report");
  }
  const history = new Map(
    (Array.isArray(state.history) ? state.history : []).map((entry) => [entry.round, entry]),
  );
  const pending = state.pending_round ?? null;
  const byRound = new Map();
  for (const file of kept) {
    if (file.rel === "index.json") continue;
    const match = /^round-(\d+)\/(.+)$/.exec(file.rel);
    if (!match) throw new Error(`unexpected report path ${file.rel}`);
    const round = Number(match[1]);
    if (!byRound.has(round)) byRound.set(round, new Map());
    byRound.get(round).set(match[2], file);
  }
  for (const round of [...byRound.keys()].sort((a, b) => a - b)) {
    const files = byRound.get(round);
    const roundDir = NodePath.join(dir, `round-${round}`);
    const entry = history.get(round);
    const pendingRound = pending && pending.round === round ? pending : null;
    if (!entry && !pendingRound) {
      removePath(roundDir);
      continue;
    }
    const expectedSha = entry ? entry.audited_sha : pendingRound.audited_sha;
    const presentDimensions = DIMENSIONS.filter((dimension) =>
      files.has(`report-${dimension}.json`),
    );
    if (presentDimensions.length > 0 && presentDimensions.length !== DIMENSIONS.length) {
      throw new Error(`round ${round} report files are incomplete`);
    }
    if (entry && presentDimensions.length === 0) {
      throw new Error(`round ${round} report files are missing`);
    }
    const reports = [];
    for (const dimension of presentDimensions) {
      const name = `report-${dimension}.json`;
      const rel = `round-${round}/${name}`;
      const file = files.get(name).full;
      const parsed = readPrunedJson(file, rel);
      const checked = validateReport(parsed, { sha: expectedSha, round, dimension });
      if (checked.errors.length > 0)
        throw new Error(`${rel} invalid: ${checked.errors.join("; ")}`);
      if (entry && checked.issuesFound !== entry.issues_found) {
        throw new Error(`${rel} finding status disagrees with recorded round`);
      }
      reports.push(checked.report);
      atomicWriteText(file, `${JSON.stringify(checked.report, null, 2)}\n`);
    }
    if (reports.length === DIMENSIONS.length) {
      const issuesFound = computeIssuesFound(reports);
      if (entry && issuesFound !== entry.issues_found) {
        throw new Error(`round ${round} report findings disagree with state history`);
      }
      const expectedSummary = buildSummaryObject(reports, round, expectedSha);
      const summaryJsonName = "summary.json";
      if (!files.has(summaryJsonName)) throw new Error(`round-${round}/summary.json is missing`);
      const summaryJson = readPrunedJson(
        files.get(summaryJsonName).full,
        `round-${round}/summary.json`,
      );
      assertExactKeys(
        summaryJson,
        [
          "candidate_sha",
          "dimensions",
          "issues_found",
          "real_findings",
          "retained_findings",
          "round",
          "summary",
        ],
        `round-${round}/summary.json`,
      );
      if (!deepEqualJson(summaryJson, expectedSummary)) {
        throw new Error(`round-${round}/summary.json disagrees with validated reports`);
      }
      atomicWriteText(
        files.get(summaryJsonName).full,
        `${JSON.stringify(expectedSummary, null, 2)}\n`,
      );
      let repairSummary = null;
      const repairName = "repair-summary.json";
      if (entry && entry.issues_found === true) {
        if (!files.has(repairName)) {
          throw new Error(`round-${round}/repair-summary.json is missing`);
        }
        const parsed = readPrunedJson(
          files.get(repairName).full,
          `round-${round}/repair-summary.json`,
        );
        const canonical = validateRepairSummaryObject(parsed, `round-${round}/repair-summary.json`);
        if (!entry.repair_summary || !deepEqualJson(parsed, entry.repair_summary)) {
          throw new Error(`round-${round}/repair-summary.json disagrees with state history`);
        }
        if (!deepEqualJson(canonical, parsed)) {
          throw new Error(`round-${round}/repair-summary.json contains unsupported fields`);
        }
        atomicWriteText(files.get(repairName).full, `${JSON.stringify(canonical, null, 2)}\n`);
        repairSummary = canonical;
      } else if (files.has(repairName)) {
        throw new Error(`round-${round}/repair-summary.json is unexpected`);
      }
      const summaryMdName = "summary.md";
      if (!files.has(summaryMdName)) throw new Error(`round-${round}/summary.md is missing`);
      const summaryText = readPrunedText(
        files.get(summaryMdName).full,
        `round-${round}/summary.md`,
      );
      const expectedMarkdown = buildSummaryMarkdown(reports, round, expectedSha, repairSummary);
      if (summaryText !== expectedMarkdown) {
        throw new Error(`round-${round}/summary.md disagrees with validated reports`);
      }
      atomicWriteText(files.get(summaryMdName).full, expectedMarkdown);
    } else {
      for (const unexpected of ["summary.json", "summary.md", "repair-summary.json"]) {
        if (files.has(unexpected)) {
          throw new Error(`round-${round}/${unexpected} is present without reports`);
        }
      }
    }
    const diagnosticsName = "diagnostics.json";
    if (files.has(diagnosticsName)) {
      const parsed = readPrunedJson(
        files.get(diagnosticsName).full,
        `round-${round}/diagnostics.json`,
      );
      const canonical = validateDiagnosticsObject(parsed, {
        round,
        sha: expectedSha,
        label: `round-${round}/diagnostics.json`,
      });
      if (!deepEqualJson(canonical, parsed)) {
        throw new Error(`round-${round}/diagnostics.json contains unsupported fields`);
      }
      atomicWriteText(files.get(diagnosticsName).full, `${JSON.stringify(canonical, null, 2)}\n`);
    } else if (entry || reports.length > 0) {
      throw new Error(`round-${round}/diagnostics.json is missing`);
    }
  }
  if (args["fail-on-removed"] === "true" && removed.length > 0) {
    throw new Error("audit report directory contains non-allowlisted files or symlinks");
  }
  return removed.length;
};

const commandDiagnostics = (args) => {
  const dir = requiredArg(args, "dir");
  const out = requiredArg(args, "out");
  const sha = requiredArg(args, "sha");
  const round = Number(requiredArg(args, "round"));
  if (!SHA_RE.test(sha)) throw new Error("invalid --sha");
  if (!Number.isInteger(round) || round < 1) throw new Error("invalid --round");
  if (!NodeFS.existsSync(dir)) throw new Error("diagnostic input directory is missing");
  const dirStat = NodeFS.lstatSync(dir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new Error("diagnostic input directory must be a real directory");
  }
  const entries = [];
  for (const dimension of DIMENSIONS) {
    const raw = readDiagnosticFile(NodePath.join(dir, `dim-${dimension}.json`));
    const keys = Object.keys(raw).sort();
    if (
      keys.length !== DIAGNOSTIC_KEYS.length ||
      keys.some((key, index) => key !== DIAGNOSTIC_KEYS[index])
    ) {
      throw new Error(`dim-${dimension}.json contains unsupported fields`);
    }
    if (raw.dimension !== dimension) throw new Error(`dim-${dimension}.json dimension mismatch`);
    if (typeof raw.started_at !== "string" || !ISO_TIMESTAMP_RE.test(raw.started_at)) {
      throw new Error(`dim-${dimension}.json started_at is invalid`);
    }
    if (typeof raw.ended_at !== "string" || !ISO_TIMESTAMP_RE.test(raw.ended_at)) {
      throw new Error(`dim-${dimension}.json ended_at is invalid`);
    }
    if (
      !Number.isInteger(raw.duration_seconds) ||
      raw.duration_seconds < 0 ||
      raw.duration_seconds > 24 * 60 * 60
    ) {
      throw new Error(`dim-${dimension}.json duration_seconds is invalid`);
    }
    if (!Number.isInteger(raw.exit_code) || raw.exit_code < 0 || raw.exit_code > 255) {
      throw new Error(`dim-${dimension}.json exit_code is invalid`);
    }
    if (typeof raw.timed_out !== "boolean") {
      throw new Error(`dim-${dimension}.json timed_out must be a boolean`);
    }
    const timedOut = raw.timed_out || raw.exit_code === 124 || raw.exit_code === 137;
    const status = timedOut ? "timed_out" : raw.exit_code === 0 ? "ok" : "failed";
    const category = timedOut
      ? "timeout"
      : raw.exit_code === 0
        ? "ok"
        : raw.exit_code === 127
          ? "command_not_found"
          : "agent_error";
    entries.push({
      dimension,
      started_at: raw.started_at,
      ended_at: raw.ended_at,
      duration_seconds: raw.duration_seconds,
      exit_code: raw.exit_code,
      timed_out: timedOut,
      status,
      category,
    });
  }
  const summary = {
    round,
    candidate_sha: sha,
    generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    all_succeeded: entries.every((entry) => entry.status === "ok"),
    dimensions: entries,
  };
  writeText(out, `${JSON.stringify(summary, null, 2)}\n`);
};

const commandFinalGate = (args) => {
  const stateFile = requiredArg(args, "state");
  const head = requiredArg(args, "head");
  const reportRoot = requiredArg(args, "report-dir");
  const githubOutput = args["github-output"];
  const state = readState(stateFile);
  const errors = finalGate(state, head, reportRoot);
  if (errors.length > 0) throw new Error(errors.join("; "));
  writeText(NodePath.join(reportRoot, "index.json"), `${JSON.stringify(state, null, 2)}\n`);
  appendGithubOutput(githubOutput, {
    audited_sha: state.clean_sha,
    rounds_completed: state.rounds_completed,
    clean_round: state.clean_round,
  });
};

const main = () => {
  const command = process.argv[2];
  const args = parseArgs(process.argv);
  switch (command) {
    case "init-state":
      commandInitState(args);
      break;
    case "validate-state":
      commandValidateState(args);
      break;
    case "begin-round":
      commandBeginRound(args);
      break;
    case "sanitize":
      commandSanitize(args);
      break;
    case "evaluate":
      commandEvaluate(args);
      break;
    case "record-round":
      commandRecordRound(args);
      break;
    case "final-gate":
      commandFinalGate(args);
      break;
    case "prune":
      commandPrune(args);
      break;
    case "error-summary":
      commandErrorSummary(args);
      break;
    case "diagnostics":
      commandDiagnostics(args);
      break;
    default:
      throw new Error(`unknown command: ${command ?? ""}`);
  }
};

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
