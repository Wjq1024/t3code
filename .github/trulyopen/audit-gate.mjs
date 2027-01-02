#!/usr/bin/env node
// Deterministic validation/sanitization/state machine for the trulyopen multi-round audit loop.
// Runs without dependencies. Never prints report contents or secrets.

import * as NodeChildProcess from "node:child_process";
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
const HEX64_RE = /^[0-9a-f]{64}$/;
const RUN_ID_RE = /^[1-9][0-9]{0,19}$/;
const AUDIT_STATUSES = new Set(["in_progress", "clean", "exhausted"]);
const METADATA_LEGACY_KEYS = [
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
];
const METADATA_EXTENDED_KEYS = [
  ...METADATA_LEGACY_KEYS,
  "audit_status",
  "exhausted",
  "release_eligible",
  "resume_from_round",
  "resume_run_id",
];
const RESUME_KEYS = ["automation_runtime", "automation_sha", "from_round", "head_sha", "run_id"];
const MAX_RESUME_ENTRIES = 32;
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

const parseBooleanArg = (value, label) => {
  if (value === undefined) return false;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`invalid --${label}`);
};

const validateStateArtifactFiles = ({
  stateFile,
  metadataFile,
  expectedRound,
  expectedHead,
  target,
  max,
  expectedAutomationSha,
  expectedAutomationRuntime,
  allowHistoricalAutomation = false,
  upstreamTag,
  upstreamBaseSha,
  initialSha,
}) => {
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
    ["automation-sha", expectedAutomationSha],
    ["automation-runtime", expectedAutomationRuntime],
  ]) {
    if (!HEX64_RE.test(value)) throw new Error(`invalid --${label}`);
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
  const metadataKeys = Object.keys(metadata).sort();
  const legacyMatch = deepEqualJson(metadataKeys, [...METADATA_LEGACY_KEYS].sort());
  const extendedMatch = deepEqualJson(metadataKeys, [...METADATA_EXTENDED_KEYS].sort());
  if (!legacyMatch && !extendedMatch) {
    throw new Error("metadata.json contains unsupported or missing fields");
  }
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
  if (!HEX64_RE.test(metadata.automation_sha) || !HEX64_RE.test(metadata.automation_runtime)) {
    throw new Error("metadata.json automation hashes are invalid");
  }
  if (
    !allowHistoricalAutomation &&
    (metadata.automation_sha !== expectedAutomationSha ||
      metadata.automation_runtime !== expectedAutomationRuntime)
  ) {
    throw new Error("metadata.json automation hashes mismatch");
  }
  if (!SHA_RE.test(metadata.head_sha) || !SHA_RE.test(metadata.audited_sha)) {
    throw new Error("metadata.json SHA fields are invalid");
  }
  if (metadata.head_sha !== expectedHead) {
    throw new Error("metadata.json head SHA does not match the previous round output");
  }
  const summary = deriveStateSummary(state);
  if (extendedMatch) {
    if (
      !AUDIT_STATUSES.has(metadata.audit_status) ||
      metadata.audit_status !== summary.audit_status ||
      typeof metadata.release_eligible !== "boolean" ||
      metadata.release_eligible !== summary.release_eligible ||
      typeof metadata.exhausted !== "boolean" ||
      metadata.exhausted !== summary.exhausted
    ) {
      throw new Error("metadata.json terminal audit status disagrees with loop state");
    }
    const latest = latestResume(state);
    if (
      typeof metadata.resume_run_id !== "string" ||
      metadata.resume_run_id !== (latest ? latest.run_id : "") ||
      !Number.isInteger(metadata.resume_from_round) ||
      metadata.resume_from_round !== (latest ? latest.from_round : 0)
    ) {
      throw new Error("metadata.json resume provenance disagrees with loop state");
    }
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
      (state.exhausted !== undefined && state.exhausted !== false) ||
      (state.audit_status !== undefined && state.audit_status !== "in_progress") ||
      (state.release_eligible !== undefined && state.release_eligible !== false) ||
      metadata.head_sha !== initialSha ||
      metadata.audited_sha !== initialSha
    ) {
      throw new Error("initial round state or metadata is inconsistent");
    }
    return { state, metadata, summary };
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
  if (expectedRound > max) {
    throw new Error("audit loop state exceeds the configured maximum rounds");
  }
  if (last.automation_sha !== undefined) {
    if (
      !HEX64_RE.test(last.automation_sha) ||
      !HEX64_RE.test(last.automation_runtime) ||
      last.automation_sha !== metadata.automation_sha ||
      last.automation_runtime !== metadata.automation_runtime
    ) {
      throw new Error("recorded round automation hashes disagree with metadata");
    }
  }
  return { state, metadata, summary };
};

const commandValidateState = (args) => {
  const allowHistoricalAutomation = parseBooleanArg(
    args["allow-historical-automation"],
    "allow-historical-automation",
  );
  validateStateArtifactFiles({
    stateFile: requiredArg(args, "state"),
    metadataFile: requiredArg(args, "metadata"),
    expectedRound: Number(requiredArg(args, "expected-round")),
    expectedHead: requiredArg(args, "expected-head"),
    target: Number(requiredArg(args, "target")),
    max: Number(requiredArg(args, "max")),
    expectedAutomationSha: requiredArg(args, "automation-sha"),
    expectedAutomationRuntime: requiredArg(args, "automation-runtime"),
    allowHistoricalAutomation,
    upstreamTag: requiredArg(args, "upstream-tag"),
    upstreamBaseSha: requiredArg(args, "upstream-base-sha"),
    initialSha: requiredArg(args, "initial-sha"),
  });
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
    exhausted: false,
    audit_status: "in_progress",
    release_eligible: false,
    pending_round: null,
    resumes: [],
    history: [],
  };
}

export function deriveStateSummary(state) {
  const history = Array.isArray(state?.history) ? state.history : [];
  const last = history[history.length - 1] ?? null;
  const lastClean = Boolean(last && last.issues_found === false);
  const cleanRound = lastClean ? last.round : null;
  const cleanSha = lastClean ? last.head_sha : null;
  const passed = Boolean(lastClean && last.round >= state.target);
  const exhausted = Boolean(last && last.issues_found === true && last.round === state.max);
  const stopped = passed || exhausted;
  const auditStatus = passed ? "clean" : exhausted ? "exhausted" : "in_progress";
  return {
    last,
    lastClean,
    clean_round: cleanRound,
    clean_sha: cleanSha,
    last_round_clean: lastClean,
    passed,
    exhausted,
    stopped,
    audit_status: auditStatus,
    release_eligible: passed || exhausted,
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
  validatePruneState(state);
  if (!Array.isArray(state.resumes)) state.resumes = [];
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
  const hasAutomationSha = input.automationSha !== undefined;
  const hasAutomationRuntime = input.automationRuntime !== undefined;
  if (hasAutomationSha !== hasAutomationRuntime) {
    throw new Error("audit round automation hashes must be provided together");
  }
  if (
    hasAutomationSha &&
    (!HEX64_RE.test(input.automationSha) || !HEX64_RE.test(input.automationRuntime))
  ) {
    throw new Error("audit round automation hashes are invalid");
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
  if (hasAutomationSha) {
    entry.automation_sha = input.automationSha;
    entry.automation_runtime = input.automationRuntime;
  }
  state.history.push(entry);
  const summary = deriveStateSummary(state);
  state.clean_round = summary.clean_round;
  state.clean_sha = summary.clean_sha;
  state.last_round_clean = summary.last_round_clean;
  state.passed = summary.passed;
  state.exhausted = summary.exhausted;
  state.audit_status = summary.audit_status;
  state.release_eligible = summary.release_eligible;
  state.stopped = summary.stopped;
  return { state, continueLoop: !summary.stopped };
}

export function finalGate(state, head, reportRoot) {
  const errors = [];
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    return ["audit loop state is missing"];
  }
  try {
    validatePruneState(state);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
  if (!SHA_RE.test(head)) errors.push("final head must be a 40-character commit SHA");
  const summary = deriveStateSummary(state);
  const terminal = summary.audit_status;
  const history = Array.isArray(state.history) ? state.history : [];
  if (terminal === "in_progress") {
    errors.push("audit loop did not pass; final audit state is in_progress");
  } else if (terminal === "clean") {
    if (
      state.stopped !== true ||
      state.passed !== true ||
      state.exhausted === true ||
      (state.audit_status !== undefined && state.audit_status !== "clean") ||
      (state.release_eligible !== undefined && state.release_eligible !== true)
    ) {
      errors.push("audit loop did not pass");
    }
    if (!state.last_round_clean) errors.push("final audit round was not clean");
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
  } else if (terminal === "exhausted") {
    if (
      state.stopped !== true ||
      state.passed !== false ||
      state.exhausted !== true ||
      state.audit_status !== "exhausted" ||
      state.release_eligible !== true
    ) {
      errors.push(
        "exhausted audit state must explicitly record exhausted status and release eligibility",
      );
    }
    if (state.last_round_clean !== false) {
      errors.push("exhausted audit state must not claim a clean final round");
    }
    if (state.clean_round !== null || state.clean_sha !== null) {
      errors.push("exhausted audit state must not record clean_round or clean_sha");
    }
    if (state.rounds_completed !== state.max) {
      errors.push(
        "exhausted audit state must have completed exactly the configured maximum rounds",
      );
    }
    if (state.last_head_sha !== head) errors.push("audit loop head SHA does not match candidate");
    const last = history[history.length - 1];
    if (
      !last ||
      last.issues_found !== true ||
      last.round !== state.rounds_completed ||
      last.head_sha !== head ||
      last.audited_sha === head ||
      last.committed_sha !== head ||
      last.clean_sha !== null
    ) {
      errors.push("last audit round is not a valid exhausted repair round for the final candidate");
    }
    if (!last || state.last_audited_sha !== last.audited_sha) {
      errors.push("audit loop audited SHA does not match the final exhausted round");
    }
  } else {
    errors.push("audit loop terminal state is invalid");
  }
  if (state.last_head_sha !== head) {
    // Keep the precise error above; this only guards legacy/clean variants.
  }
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
  if (terminal === "clean") {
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
        const summaryReport = readReportFile(NodePath.join(roundDir, "summary.json"));
        if (
          summaryReport.round !== entry.round ||
          summaryReport.candidate_sha !== entry.audited_sha ||
          summaryReport.issues_found !== entry.issues_found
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
  const automationSha = args["automation-sha"];
  const automationRuntime = args["automation-runtime"];
  if ((automationSha === undefined) !== (automationRuntime === undefined)) {
    throw new Error("--automation-sha and --automation-runtime must be provided together");
  }
  if (
    automationSha !== undefined &&
    (!HEX64_RE.test(automationSha) || !HEX64_RE.test(automationRuntime))
  ) {
    throw new Error("invalid automation hashes");
  }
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
    ...(automationSha !== undefined ? { automationSha, automationRuntime } : {}),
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
    exhausted: result.state.exhausted ? "true" : "false",
    audit_status: result.state.audit_status,
    release_eligible: result.state.release_eligible ? "true" : "false",
  });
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

const validateResumeEntries = (resumes) => {
  if (!Array.isArray(resumes)) throw new Error("audit loop state resumes is invalid");
  if (resumes.length > MAX_RESUME_ENTRIES)
    throw new Error("audit loop state has too many resume entries");
  resumes.forEach((entry, index) => {
    const label = `audit loop state resumes[${index}]`;
    assertExactKeys(entry, RESUME_KEYS, label);
    if (typeof entry.run_id !== "string" || !RUN_ID_RE.test(entry.run_id)) {
      throw new Error(`${label}.run_id is invalid`);
    }
    if (
      !Number.isInteger(entry.from_round) ||
      entry.from_round < 0 ||
      entry.from_round > MAX_AUDIT_ROUNDS
    ) {
      throw new Error(`${label}.from_round is invalid`);
    }
    if (
      !SHA_RE.test(entry.head_sha) ||
      !HEX64_RE.test(entry.automation_sha) ||
      !HEX64_RE.test(entry.automation_runtime)
    ) {
      throw new Error(`${label} SHA or automation hashes are invalid`);
    }
  });
};

export function latestResume(state) {
  const resumes = Array.isArray(state?.resumes) ? state.resumes : [];
  return resumes.length > 0 ? resumes[resumes.length - 1] : null;
}

const validatePruneState = (state) => {
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("audit loop state is invalid");
  }
  if (!Array.isArray(state.history)) throw new Error("audit loop state history is invalid");
  if (
    !Number.isInteger(state.target) ||
    state.target < MIN_AUDIT_ROUNDS ||
    state.target > MAX_TARGET_ROUNDS
  ) {
    throw new Error("audit loop state target is invalid");
  }
  if (!Number.isInteger(state.max) || state.max < state.target || state.max > MAX_AUDIT_ROUNDS) {
    throw new Error("audit loop state max is invalid");
  }
  if (
    !Number.isInteger(state.rounds_completed) ||
    state.rounds_completed < 0 ||
    state.rounds_completed > state.max ||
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
    "automation_sha",
    "automation_runtime",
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
    const hasAutomationSha = entry.automation_sha !== undefined;
    const hasAutomationRuntime = entry.automation_runtime !== undefined;
    if (hasAutomationSha !== hasAutomationRuntime) {
      throw new Error(`audit loop state history[${index}] has incomplete automation hashes`);
    }
    if (
      hasAutomationSha &&
      (!HEX64_RE.test(entry.automation_sha) || !HEX64_RE.test(entry.automation_runtime))
    ) {
      throw new Error(`audit loop state history[${index}] has invalid automation hashes`);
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
  if (state.resumes !== undefined) validateResumeEntries(state.resumes);
  const summary = deriveStateSummary(state);
  const last = summary.last;
  if (
    state.clean_round !== summary.clean_round ||
    state.clean_sha !== summary.clean_sha ||
    state.last_round_clean !== summary.last_round_clean ||
    state.passed !== summary.passed ||
    state.stopped !== summary.stopped ||
    state.last_head_sha !== (last ? last.head_sha : null) ||
    state.last_audited_sha !== (last ? last.audited_sha : null)
  ) {
    throw new Error("audit loop state terminal fields are inconsistent with history");
  }
  const terminalFields = ["exhausted", "audit_status", "release_eligible"];
  const presentTerminalFields = terminalFields.filter((field) =>
    Object.prototype.hasOwnProperty.call(state, field),
  );
  if (
    presentTerminalFields.length !== 0 &&
    presentTerminalFields.length !== terminalFields.length
  ) {
    throw new Error("audit loop state terminal status fields are incomplete");
  }
  if (presentTerminalFields.length === terminalFields.length) {
    if (
      state.exhausted !== summary.exhausted ||
      state.audit_status !== summary.audit_status ||
      !AUDIT_STATUSES.has(state.audit_status) ||
      state.release_eligible !== summary.release_eligible
    ) {
      throw new Error("audit loop state terminal status fields are inconsistent");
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
  const summary = deriveStateSummary(state);
  if (!summary.release_eligible) throw new Error("audit state is not release eligible");
  const auditedSha = summary.audit_status === "clean" ? state.clean_sha : state.last_head_sha;
  if (!SHA_RE.test(auditedSha) || auditedSha !== head) {
    throw new Error("final audited SHA does not match final candidate");
  }
  writeText(NodePath.join(reportRoot, "index.json"), `${JSON.stringify(state, null, 2)}\n`);
  appendGithubOutput(githubOutput, {
    audited_sha: auditedSha,
    rounds_completed: state.rounds_completed,
    clean_round: summary.clean_round ?? "",
    clean_sha: summary.clean_sha ?? "",
    passed: state.passed ? "true" : "false",
    exhausted: summary.exhausted ? "true" : "false",
    audit_status: summary.audit_status,
    release_eligible: "true",
    audit_max_rounds: state.max,
    audit_target_rounds: state.target,
  });
};

const MAX_STATE_JSON_BYTES = 4 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 250 * 1024 * 1024;
const MAX_ARTIFACT_FILES = 20000;

const readBoundedJsonFile = (file, label, maxBytes = MAX_STATE_JSON_BYTES) => {
  if (!NodeFS.existsSync(file)) throw new Error(`${label} is missing`);
  const stat = NodeFS.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
    throw new Error(`${label} is not a regular JSON file under ${maxBytes} bytes`);
  }
  let parsed;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  assertSafeOutputValue(parsed, label);
  return parsed;
};

const assertSafeDirectoryTree = (root, label) => {
  if (!NodeFS.existsSync(root)) throw new Error(`${label} is missing`);
  const rootStat = NodeFS.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error(`${label} must be a real directory`);
  }
  let count = 0;
  const walk = (dir) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const full = NodePath.join(dir, entry.name);
      const stat = NodeFS.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error(`${label} contains a symlink: ${entry.name}`);
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      if (!stat.isFile()) throw new Error(`${label} contains a non-regular file: ${entry.name}`);
      count += 1;
      if (count > MAX_ARTIFACT_FILES) throw new Error(`${label} contains too many files`);
    }
  };
  walk(root);
};

const directoryTreeEntries = (root, label) => {
  assertSafeDirectoryTree(root, label);
  const entries = new Map();
  const walk = (dir, prefix) => {
    for (const name of NodeFS.readdirSync(dir).sort()) {
      const full = NodePath.join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = NodeFS.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error(`${label} contains a symlink: ${rel}`);
      if (stat.isDirectory()) {
        walk(full, rel);
      } else if (stat.isFile()) {
        entries.set(rel, NodeFS.readFileSync(full));
      } else {
        throw new Error(`${label} contains a non-regular file: ${rel}`);
      }
    }
  };
  walk(root, "");
  return entries;
};

const compareDirectoryTrees = (left, right, label) => {
  const leftEntries = directoryTreeEntries(left, `${label} left`);
  const rightEntries = directoryTreeEntries(right, `${label} right`);
  const leftKeys = [...leftEntries.keys()].sort();
  const rightKeys = [...rightEntries.keys()].sort();
  if (!deepEqualJson(leftKeys, rightKeys)) {
    throw new Error(`${label} file lists disagree`);
  }
  for (const key of leftKeys) {
    if (!leftEntries.get(key).equals(rightEntries.get(key))) {
      throw new Error(`${label} content disagrees for ${key}`);
    }
  }
};

const copyDirectoryTree = (source, destination, label) => {
  assertSafeDirectoryTree(source, label);
  NodeFS.rmSync(destination, { recursive: true, force: true });
  NodeFS.mkdirSync(destination, { recursive: true });
  const copy = (src, dst) => {
    for (const name of NodeFS.readdirSync(src).sort()) {
      const srcPath = NodePath.join(src, name);
      const dstPath = NodePath.join(dst, name);
      const stat = NodeFS.lstatSync(srcPath);
      if (stat.isSymbolicLink()) throw new Error(`${label} contains a symlink: ${name}`);
      if (stat.isDirectory()) {
        NodeFS.mkdirSync(dstPath, { recursive: true });
        copy(srcPath, dstPath);
      } else if (stat.isFile()) {
        NodeFS.copyFileSync(srcPath, dstPath);
      } else {
        throw new Error(`${label} contains a non-regular file: ${name}`);
      }
    }
  };
  copy(source, destination);
};

const bundleHeadSha = (bundlePath, label) => {
  if (!NodeFS.existsSync(bundlePath)) throw new Error(`${label} is missing`);
  const stat = NodeFS.lstatSync(bundlePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BUNDLE_BYTES) {
    throw new Error(`${label} is not a regular bundle under ${MAX_BUNDLE_BYTES} bytes`);
  }
  let output;
  try {
    output = NodeChildProcess.execFileSync("git", ["bundle", "list-heads", bundlePath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error(`${label} is not a valid git bundle`);
  }
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length !== 1) throw new Error(`${label} must contain exactly one head`);
  const match = /^([0-9a-f]{40})\s+\S+$/.exec(lines[0]);
  if (!match) throw new Error(`${label} has an invalid head entry`);
  return match[1];
};

const listNamedArtifactDirs = (root, pattern, label) => {
  assertSafeDirectoryTree(root, label);
  const map = new Map();
  for (const entry of NodeFS.readdirSync(root, { withFileTypes: true })) {
    const full = NodePath.join(root, entry.name);
    const stat = NodeFS.lstatSync(full);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`${label} contains an unexpected non-directory entry`);
    }
    const match = pattern.exec(entry.name);
    if (!match) throw new Error(`${label} contains an unexpected artifact directory`);
    const round = Number(match[1]);
    if (map.has(round)) throw new Error(`${label} contains duplicate round ${round}`);
    map.set(round, full);
  }
  return map;
};

const RESUME_PROVENANCE_KEYS = [
  "audit_status",
  "automation_runtime_current",
  "automation_sha_current",
  "exhausted",
  "from_round",
  "head_sha",
  "initial_candidate_sha",
  "max",
  "release_eligible",
  "release_tag",
  "source_rounds",
  "source_run_id",
  "target",
  "upstream_base_sha",
  "upstream_tag",
];
const RESUME_PROVENANCE_ROUND_KEYS = ["automation_runtime", "automation_sha", "round"];
const VERSION_TAG_RE = /^v[0-9]+\.[0-9]+\.[0-9]+(?:-nightly\.[0-9]{8}\.[0-9]+)?$/;

const validateSourceResumeHistory = (root, expected) => {
  assertSafeDirectoryTree(root, "source resume history artifact");
  const entries = NodeFS.readdirSync(root).sort();
  const provenanceFile = NodePath.join(root, "provenance.json");
  if (!entries.includes("provenance.json")) {
    throw new Error("source resume history artifact is missing provenance.json");
  }
  const provenance = readBoundedJsonFile(
    provenanceFile,
    "source resume history provenance",
    MAX_STATE_JSON_BYTES,
  );
  assertExactKeys(provenance, RESUME_PROVENANCE_KEYS, "source resume history provenance");
  if (!RUN_ID_RE.test(provenance.source_run_id)) {
    throw new Error("source resume history provenance source_run_id is invalid");
  }
  if (
    !Number.isInteger(provenance.from_round) ||
    provenance.from_round < 0 ||
    provenance.from_round > MAX_AUDIT_ROUNDS
  ) {
    throw new Error("source resume history provenance from_round is invalid");
  }
  if (
    !SHA_RE.test(provenance.head_sha) ||
    !SHA_RE.test(provenance.initial_candidate_sha) ||
    !SHA_RE.test(provenance.upstream_base_sha)
  ) {
    throw new Error("source resume history provenance SHA fields are invalid");
  }
  if (
    !VERSION_TAG_RE.test(provenance.upstream_tag) ||
    provenance.release_tag !== provenance.upstream_tag
  ) {
    throw new Error("source resume history provenance tags are invalid");
  }
  if (
    !Number.isInteger(provenance.target) ||
    !Number.isInteger(provenance.max) ||
    provenance.target !== expected.target ||
    provenance.max !== expected.max ||
    provenance.upstream_tag !== expected.upstreamTag ||
    provenance.release_tag !== expected.releaseTag ||
    provenance.upstream_base_sha !== expected.upstreamBaseSha
  ) {
    throw new Error("source resume history provenance is incompatible with this run");
  }
  if (
    !AUDIT_STATUSES.has(provenance.audit_status) ||
    typeof provenance.release_eligible !== "boolean" ||
    typeof provenance.exhausted !== "boolean" ||
    provenance.release_eligible !== (provenance.audit_status !== "in_progress") ||
    provenance.exhausted !== (provenance.audit_status === "exhausted")
  ) {
    throw new Error("source resume history provenance terminal fields are invalid");
  }
  if (
    !HEX64_RE.test(provenance.automation_sha_current) ||
    !HEX64_RE.test(provenance.automation_runtime_current)
  ) {
    throw new Error("source resume history provenance automation hashes are invalid");
  }
  if (
    !Array.isArray(provenance.source_rounds) ||
    provenance.source_rounds.length !== provenance.from_round + 1
  ) {
    throw new Error("source resume history provenance source_rounds is invalid");
  }
  provenance.source_rounds.forEach((entry, index) => {
    assertExactKeys(
      entry,
      RESUME_PROVENANCE_ROUND_KEYS,
      `source resume history provenance source_rounds[${index}]`,
    );
    if (
      entry.round !== index ||
      !HEX64_RE.test(entry.automation_sha) ||
      !HEX64_RE.test(entry.automation_runtime)
    ) {
      throw new Error(`source resume history provenance source_rounds[${index}] is invalid`);
    }
  });
  const expectedTop =
    provenance.from_round > 0 ? ["provenance.json", "reports", "states"] : ["provenance.json"];
  if (!deepEqualJson(entries, [...expectedTop].sort())) {
    throw new Error("source resume history artifact has unexpected or missing entries");
  }
  if (provenance.from_round > 0) {
    const statesRoot = NodePath.join(root, "states");
    const reportsRoot = NodePath.join(root, "reports");
    for (const [label, dir] of [
      ["states", statesRoot],
      ["reports", reportsRoot],
    ]) {
      if (!NodeFS.existsSync(dir))
        throw new Error(`source resume history ${label} directory is missing`);
      const stat = NodeFS.lstatSync(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error(`source resume history ${label} directory is invalid`);
      }
    }
    const stateNames = NodeFS.readdirSync(statesRoot).sort();
    const expectedStateNames = Array.from(
      { length: provenance.from_round },
      (_, index) => `trulyopen-state-after-round-${index}`,
    ).sort();
    if (!deepEqualJson(stateNames, expectedStateNames)) {
      throw new Error("source resume history state directories do not match its provenance");
    }
    const reportNames = NodeFS.readdirSync(reportsRoot).sort();
    const expectedReportNames = Array.from(
      { length: provenance.from_round },
      (_, index) => `trulyopen-audit-report-round-${index + 1}`,
    ).sort();
    if (!deepEqualJson(reportNames, expectedReportNames)) {
      throw new Error("source resume history report directories do not match its provenance");
    }
    for (const [label, rootDir, names] of [
      ["state", statesRoot, stateNames],
      ["report", reportsRoot, reportNames],
    ]) {
      for (const name of names) {
        const full = NodePath.join(rootDir, name);
        const stat = NodeFS.lstatSync(full);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          throw new Error(`source resume history ${label} ${name} is invalid`);
        }
      }
    }
  }
  return provenance;
};

const commandResumeValidate = (args) => {
  const sourceStateRoot = requiredArg(args, "source-state-dir");
  const sourceReportRoot = requiredArg(args, "source-report-dir");
  const sourceHistoryArg = args["source-history-dir"];
  const stateOut = requiredArg(args, "state-out");
  const historyOut = requiredArg(args, "history-out");
  const githubOutput = args["github-output"];
  const runId = requiredArg(args, "run-id");
  const upstreamTag = requiredArg(args, "upstream-tag");
  const releaseTag = requiredArg(args, "release-tag");
  const upstreamBaseSha = requiredArg(args, "upstream-base-sha");
  const target = Number(requiredArg(args, "target"));
  const max = Number(requiredArg(args, "max"));
  const currentAutomationSha = requiredArg(args, "automation-sha");
  const currentAutomationRuntime = requiredArg(args, "automation-runtime");
  if (!RUN_ID_RE.test(runId)) throw new Error("invalid --run-id");
  if (!VERSION_TAG_RE.test(upstreamTag)) throw new Error("invalid --upstream-tag");
  if (!VERSION_TAG_RE.test(releaseTag)) throw new Error("invalid --release-tag");
  if (releaseTag !== upstreamTag) throw new Error("release tag does not match upstream tag");
  if (!SHA_RE.test(upstreamBaseSha)) throw new Error("invalid --upstream-base-sha");
  if (!Number.isInteger(target) || target < MIN_AUDIT_ROUNDS || target > MAX_TARGET_ROUNDS) {
    throw new Error("invalid --target");
  }
  if (!Number.isInteger(max) || max < target || max > MAX_AUDIT_ROUNDS) {
    throw new Error("invalid --max");
  }
  if (!HEX64_RE.test(currentAutomationSha) || !HEX64_RE.test(currentAutomationRuntime)) {
    throw new Error("invalid current automation hashes");
  }

  let sourceResumeHistory = null;
  if (sourceHistoryArg !== undefined && sourceHistoryArg !== "") {
    if (!NodeFS.existsSync(sourceHistoryArg)) {
      throw new Error("source resume history directory is missing");
    }
    const historyStat = NodeFS.lstatSync(sourceHistoryArg);
    if (!historyStat.isDirectory() || historyStat.isSymbolicLink()) {
      throw new Error("source resume history directory is invalid");
    }
    if (NodeFS.readdirSync(sourceHistoryArg).length > 0) {
      sourceResumeHistory = validateSourceResumeHistory(sourceHistoryArg, {
        upstreamTag,
        releaseTag,
        upstreamBaseSha,
        target,
        max,
      });
      const restoredRound = sourceResumeHistory.from_round;
      const restoredDir = NodePath.join(
        sourceStateRoot,
        `trulyopen-state-after-round-${restoredRound}`,
      );
      if (!NodeFS.existsSync(restoredDir)) {
        throw new Error("source resume history does not match a restored state artifact");
      }
      const restoredStat = NodeFS.lstatSync(restoredDir);
      if (!restoredStat.isDirectory() || restoredStat.isSymbolicLink()) {
        throw new Error("source resume history restored state artifact is invalid");
      }
      const restoredMetadata = readBoundedJsonFile(
        NodePath.join(restoredDir, "metadata.json"),
        "source resume history restored metadata",
        MAX_STATE_JSON_BYTES,
      );
      if (
        restoredMetadata.resume_run_id !== sourceResumeHistory.source_run_id ||
        restoredMetadata.resume_from_round !== sourceResumeHistory.from_round ||
        restoredMetadata.head_sha !== sourceResumeHistory.head_sha ||
        restoredMetadata.initial_candidate_sha !== sourceResumeHistory.initial_candidate_sha ||
        restoredMetadata.upstream_tag !== sourceResumeHistory.upstream_tag ||
        restoredMetadata.upstream_base_sha !== sourceResumeHistory.upstream_base_sha ||
        restoredMetadata.target !== sourceResumeHistory.target ||
        restoredMetadata.max !== sourceResumeHistory.max ||
        restoredMetadata.audit_status !== sourceResumeHistory.audit_status ||
        restoredMetadata.release_eligible !== sourceResumeHistory.release_eligible ||
        restoredMetadata.exhausted !== sourceResumeHistory.exhausted
      ) {
        throw new Error(
          "source resume history provenance disagrees with the restored state artifact",
        );
      }
      if (restoredRound > 0) {
        const historyStatesRoot = NodePath.join(sourceHistoryArg, "states");
        const historyReportsRoot = NodePath.join(sourceHistoryArg, "reports");
        for (let round = 0; round < restoredRound; round += 1) {
          const name = `trulyopen-state-after-round-${round}`;
          const source = NodePath.join(historyStatesRoot, name);
          const destination = NodePath.join(sourceStateRoot, name);
          if (NodeFS.existsSync(destination)) {
            throw new Error(`source resume history state ${name} conflicts with source artifacts`);
          }
          copyDirectoryTree(source, destination, `source resume history state ${name}`);
        }
        for (let round = 1; round <= restoredRound; round += 1) {
          const name = `trulyopen-audit-report-round-${round}`;
          const source = NodePath.join(historyReportsRoot, name);
          const destination = NodePath.join(sourceReportRoot, name);
          if (NodeFS.existsSync(destination)) {
            throw new Error(`source resume history report ${name} conflicts with source artifacts`);
          }
          copyDirectoryTree(source, destination, `source resume history report ${name}`);
        }
      }
    }
  }

  const stateDirs = listNamedArtifactDirs(
    sourceStateRoot,
    /^trulyopen-state-after-round-(0|[1-9]|1[0-5])$/,
    "source state artifacts",
  );
  if (stateDirs.size === 0) throw new Error("source run has no state artifacts");
  const rounds = [...stateDirs.keys()].sort((a, b) => a - b);
  if (rounds[0] !== 0) throw new Error("source state artifacts are missing round 0");
  const highestRound = rounds[rounds.length - 1];
  if (rounds.length !== highestRound + 1) {
    throw new Error("source state artifacts are not contiguous from round 0");
  }
  for (let index = 0; index < rounds.length; index += 1) {
    if (rounds[index] !== index) throw new Error("source state artifacts are not contiguous");
  }

  const reportDirs = listNamedArtifactDirs(
    sourceReportRoot,
    /^trulyopen-audit-report-round-([1-9]|1[0-5])$/,
    "source report artifacts",
  );
  for (let round = 1; round <= highestRound; round += 1) {
    if (!reportDirs.has(round)) {
      throw new Error(`source run is missing sanitized report artifact round ${round}`);
    }
  }

  const states = new Map();
  const metadatas = new Map();
  let initialSha = "";
  let previousHistory = [];

  const validateStateDirectory = (round) => {
    const dir = stateDirs.get(round);
    const topEntries = NodeFS.readdirSync(dir).sort();
    const expectedTop = ["audit-report", "candidate.bundle", "loop-state.json", "metadata.json"];
    if (!deepEqualJson(topEntries, expectedTop)) {
      throw new Error(`source state artifact round ${round} has unexpected or missing entries`);
    }
    assertSafeDirectoryTree(dir, `source state artifact round ${round}`);
    const reportDir = NodePath.join(dir, "audit-report");
    if (!NodeFS.lstatSync(reportDir).isDirectory()) {
      throw new Error(`source state artifact round ${round} audit-report is invalid`);
    }
    const stateFile = NodePath.join(dir, "loop-state.json");
    const metadataFile = NodePath.join(dir, "metadata.json");
    const metadata = readBoundedJsonFile(metadataFile, `round ${round} metadata.json`);
    const metadataKeys = Object.keys(metadata).sort();
    const legacyMatch = deepEqualJson(metadataKeys, [...METADATA_LEGACY_KEYS].sort());
    const extendedMatch = deepEqualJson(metadataKeys, [...METADATA_EXTENDED_KEYS].sort());
    if (!legacyMatch && !extendedMatch) {
      throw new Error(`source state artifact round ${round} metadata has an invalid schema`);
    }
    if (!Number.isInteger(metadata.round) || metadata.round !== round) {
      throw new Error(`source state artifact round ${round} metadata round mismatch`);
    }
    if (metadata.target !== target || metadata.max !== max) {
      throw new Error(`source state artifact round ${round} target/max is incompatible`);
    }
    if (metadata.upstream_tag !== upstreamTag || metadata.upstream_tag !== releaseTag) {
      throw new Error(`source state artifact round ${round} upstream tag is incompatible`);
    }
    if (metadata.upstream_base_sha !== upstreamBaseSha) {
      throw new Error(`source state artifact round ${round} upstream base SHA is incompatible`);
    }
    if (!SHA_RE.test(metadata.initial_candidate_sha)) {
      throw new Error(`source state artifact round ${round} initial candidate SHA is invalid`);
    }
    if (round === 0) {
      initialSha = metadata.initial_candidate_sha;
      if (!SHA_RE.test(metadata.head_sha) || !SHA_RE.test(metadata.audited_sha)) {
        throw new Error("source initial metadata SHA fields are invalid");
      }
    } else if (metadata.initial_candidate_sha !== initialSha) {
      throw new Error(`source state artifact round ${round} initial candidate mismatch`);
    }
    if (!SHA_RE.test(metadata.head_sha) || !SHA_RE.test(metadata.audited_sha)) {
      throw new Error(`source state artifact round ${round} metadata SHA fields are invalid`);
    }
    const expectedHead = round === 0 ? initialSha : metadata.head_sha;
    const validated = validateStateArtifactFiles({
      stateFile,
      metadataFile,
      expectedRound: round,
      expectedHead,
      target,
      max,
      expectedAutomationSha: currentAutomationSha,
      expectedAutomationRuntime: currentAutomationRuntime,
      allowHistoricalAutomation: true,
      upstreamTag,
      upstreamBaseSha,
      initialSha,
    });
    if (round > 0) {
      if (
        !deepEqualJson(validated.state.history.slice(0, previousHistory.length), previousHistory)
      ) {
        throw new Error(`source state artifact round ${round} history is not contiguous`);
      }
    }
    previousHistory = validated.state.history;
    const bundleHead = bundleHeadSha(
      NodePath.join(dir, "candidate.bundle"),
      `source state artifact round ${round} candidate bundle`,
    );
    if (bundleHead !== metadata.head_sha) {
      throw new Error(`source state artifact round ${round} candidate bundle head mismatch`);
    }
    commandPrune({
      dir: reportDir,
      state: stateFile,
      "fail-on-removed": "true",
    });
    if (round >= 1) {
      const reportArtifactDir = reportDirs.get(round);
      compareDirectoryTrees(
        reportArtifactDir,
        NodePath.join(reportDir, `round-${round}`),
        `source round ${round} report artifact`,
      );
    } else {
      const initialEntries = NodeFS.readdirSync(reportDir).sort();
      if (!deepEqualJson(initialEntries, ["index.json"])) {
        throw new Error("source initial audit-report must contain only index.json");
      }
    }
    states.set(round, validated.state);
    metadatas.set(round, metadata);
  };

  validateStateDirectory(0);
  for (let round = 1; round <= highestRound; round += 1) {
    validateStateDirectory(round);
  }
  if (sourceResumeHistory) {
    if (sourceResumeHistory.from_round > highestRound) {
      throw new Error("source resume history round exceeds source state artifacts");
    }
    if (sourceResumeHistory.initial_candidate_sha !== initialSha) {
      throw new Error("source resume history provenance initial candidate disagrees");
    }
    for (let round = 0; round <= sourceResumeHistory.from_round; round += 1) {
      const metadata = metadatas.get(round);
      const entry = sourceResumeHistory.source_rounds[round];
      if (
        !metadata ||
        metadata.automation_sha !== entry.automation_sha ||
        metadata.automation_runtime !== entry.automation_runtime
      ) {
        throw new Error(
          "source resume history provenance automation hashes disagree with state artifacts",
        );
      }
    }
  }

  const selectedState = structuredClone(states.get(highestRound));
  const selectedMetadata = metadatas.get(highestRound);
  const selectedHeadSha = selectedMetadata.head_sha;
  selectedState.resumes = Array.isArray(selectedState.resumes)
    ? structuredClone(selectedState.resumes)
    : [];
  selectedState.resumes.push({
    run_id: runId,
    from_round: highestRound,
    head_sha: selectedHeadSha,
    automation_sha: selectedMetadata.automation_sha,
    automation_runtime: selectedMetadata.automation_runtime,
  });
  if (selectedState.resumes.length > MAX_RESUME_ENTRIES) {
    throw new Error("audit loop state has too many resume entries");
  }
  const selectedSummary = deriveStateSummary(selectedState);
  selectedState.clean_round = selectedSummary.clean_round;
  selectedState.clean_sha = selectedSummary.clean_sha;
  selectedState.last_round_clean = selectedSummary.last_round_clean;
  selectedState.passed = selectedSummary.passed;
  selectedState.exhausted = selectedSummary.exhausted;
  selectedState.audit_status = selectedSummary.audit_status;
  selectedState.release_eligible = selectedSummary.release_eligible;
  selectedState.stopped = selectedSummary.stopped;
  validatePruneState(selectedState);

  const enrichedMetadata = {
    ...selectedMetadata,
    audit_status: selectedState.audit_status,
    release_eligible: selectedState.release_eligible,
    exhausted: selectedState.exhausted,
    resume_run_id: runId,
    resume_from_round: highestRound,
  };
  assertExactKeys(enrichedMetadata, METADATA_EXTENDED_KEYS, "restored metadata.json");
  assertSafeOutputValue(enrichedMetadata, "restored metadata.json");

  NodeFS.rmSync(stateOut, { recursive: true, force: true });
  NodeFS.mkdirSync(stateOut, { recursive: true });
  copyDirectoryTree(
    NodePath.join(stateDirs.get(highestRound), "audit-report"),
    NodePath.join(stateOut, "audit-report"),
    "source selected audit-report",
  );
  NodeFS.copyFileSync(
    NodePath.join(stateDirs.get(highestRound), "candidate.bundle"),
    NodePath.join(stateOut, "candidate.bundle"),
  );
  atomicWriteText(
    NodePath.join(stateOut, "loop-state.json"),
    `${JSON.stringify(selectedState, null, 2)}\n`,
  );
  atomicWriteText(
    NodePath.join(stateOut, "audit-report", "index.json"),
    `${JSON.stringify(selectedState, null, 2)}\n`,
  );
  atomicWriteText(
    NodePath.join(stateOut, "metadata.json"),
    `${JSON.stringify(enrichedMetadata, null, 2)}\n`,
  );
  assertSafeDirectoryTree(stateOut, "restored state directory");
  commandPrune({
    dir: NodePath.join(stateOut, "audit-report"),
    state: NodePath.join(stateOut, "loop-state.json"),
    "fail-on-removed": "true",
  });
  validateStateArtifactFiles({
    stateFile: NodePath.join(stateOut, "loop-state.json"),
    metadataFile: NodePath.join(stateOut, "metadata.json"),
    expectedRound: highestRound,
    expectedHead: selectedHeadSha,
    target,
    max,
    expectedAutomationSha: selectedMetadata.automation_sha,
    expectedAutomationRuntime: selectedMetadata.automation_runtime,
    allowHistoricalAutomation: true,
    upstreamTag,
    upstreamBaseSha,
    initialSha,
  });
  if (
    bundleHeadSha(NodePath.join(stateOut, "candidate.bundle"), "restored candidate bundle") !==
    selectedHeadSha
  ) {
    throw new Error("restored candidate bundle head mismatch");
  }

  NodeFS.rmSync(historyOut, { recursive: true, force: true });
  NodeFS.mkdirSync(historyOut, { recursive: true });
  if (highestRound > 0) {
    const historyStates = NodePath.join(historyOut, "states");
    const historyReports = NodePath.join(historyOut, "reports");
    NodeFS.mkdirSync(historyStates, { recursive: true });
    NodeFS.mkdirSync(historyReports, { recursive: true });
    for (let round = 0; round < highestRound; round += 1) {
      copyDirectoryTree(
        stateDirs.get(round),
        NodePath.join(historyStates, `trulyopen-state-after-round-${round}`),
        `source state artifact round ${round}`,
      );
    }
    for (let round = 1; round <= highestRound; round += 1) {
      copyDirectoryTree(
        reportDirs.get(round),
        NodePath.join(historyReports, `trulyopen-audit-report-round-${round}`),
        `source report artifact round ${round}`,
      );
    }
  }
  const provenance = {
    source_run_id: runId,
    from_round: highestRound,
    head_sha: selectedHeadSha,
    initial_candidate_sha: initialSha,
    upstream_tag: upstreamTag,
    release_tag: releaseTag,
    upstream_base_sha: upstreamBaseSha,
    target,
    max,
    audit_status: selectedState.audit_status,
    release_eligible: selectedState.release_eligible,
    exhausted: selectedState.exhausted,
    automation_sha_current: currentAutomationSha,
    automation_runtime_current: currentAutomationRuntime,
    source_rounds: rounds.map((round) => ({
      round,
      automation_sha: metadatas.get(round).automation_sha,
      automation_runtime: metadatas.get(round).automation_runtime,
    })),
  };
  assertSafeOutputValue(provenance, "resume provenance");
  atomicWriteText(
    NodePath.join(historyOut, "provenance.json"),
    `${JSON.stringify(provenance, null, 2)}\n`,
  );
  assertSafeDirectoryTree(historyOut, "resume history directory");

  appendGithubOutput(githubOutput, {
    resume_run_id: runId,
    resume_from_round: highestRound,
    resume_head_sha: selectedHeadSha,
    initial_candidate_sha: initialSha,
    upstream_base_sha: upstreamBaseSha,
    continue: selectedState.stopped ? "false" : "true",
    release_eligible: selectedState.release_eligible ? "true" : "false",
    audit_status: selectedState.audit_status,
    exhausted: selectedState.exhausted ? "true" : "false",
    audit_rounds_completed: selectedState.rounds_completed,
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
    case "resume-validate":
      commandResumeValidate(args);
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
