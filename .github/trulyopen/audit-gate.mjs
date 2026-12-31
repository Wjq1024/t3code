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
    if (secret && secret.length >= 8 && value.includes(secret)) return "protected API key";
    for (const [label, pattern] of CREDENTIAL_PATTERNS) {
      if (pattern.test(value)) return label;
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
  let text = scrubEnvAssignments(value);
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
  const issuesFound = reports.some((report) =>
    report.findings.some((finding) => finding.status === "real"),
  );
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
  const retained = reports.flatMap((report) =>
    report.findings
      .filter((finding) => finding.status === "retained")
      .map((finding) => ({ dimension: report.dimension, ...finding })),
  );
  const summary = {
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
  writeText(NodePath.join(summaryDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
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
  writeText(NodePath.join(summaryDir, "summary.md"), `${lines.join("\n")}\n`);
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
  if (issuesFound) {
    if (!SHA_RE.test(auditedSha) || !SHA_RE.test(head))
      throw new Error("invalid SHA for repair summary");
    const fixedFindings = [];
    for (const dimension of DIMENSIONS) {
      const report = validateReport(
        readReportFile(NodePath.join(roundDir, `report-${dimension}.json`)),
        { sha: auditedSha, round, dimension },
      );
      if (report.errors.length > 0) {
        throw new Error(`round ${round} report-${dimension}: ${report.errors.join("; ")}`);
      }
      for (const finding of report.report.findings) {
        if (finding.status === "real") {
          fixedFindings.push({
            dimension,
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
  writeText(stateFile, `${JSON.stringify(result.state, null, 2)}\n`);
  writeText(NodePath.join(reportRoot, "index.json"), `${JSON.stringify(result.state, null, 2)}\n`);
  if (repairSummary) {
    const safeRepair = sanitizeValue(repairSummary, process.env.TRULYOPEN_AGENT_API_KEY ?? "");
    writeText(
      NodePath.join(roundDir, "repair-summary.json"),
      `${JSON.stringify(safeRepair, null, 2)}\n`,
    );
    const summaryPath = NodePath.join(roundDir, "summary.md");
    if (NodeFS.existsSync(summaryPath)) {
      const repairLines = [
        "",
        "## Repair summary",
        "",
        `- repair commit: ${safeRepair.commit}`,
        `- changed files count: ${safeRepair.changed_file_count}`,
        "",
      ];
      NodeFS.appendFileSync(summaryPath, repairLines.join("\n"));
    }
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
    const credential = findCredentialMaterial(value, "");
    if (credential) throw new Error(`${label} contains credential material (${credential})`);
    if (RAW_ENV_DUMP_RE.test(value)) throw new Error(`${label} contains an environment assignment`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertSafeOutputValue(entry, `${label}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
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

const validatePrunedReportFile = (rel, full, state) => {
  const history = new Map(
    (Array.isArray(state?.history) ? state.history : []).map((entry) => [entry.round, entry]),
  );
  if (rel === "index.json") {
    const parsed = readPrunedJson(full, rel);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("index.json must be a JSON object");
    }
    return "keep";
  }
  const roundMatch = /^round-(\d+)\/(.+)$/.exec(rel);
  if (!roundMatch) throw new Error(`unexpected report path ${rel}`);
  const round = Number(roundMatch[1]);
  const name = roundMatch[2];
  const entry = history.get(round);
  if (name === "diagnostics.json") {
    const parsed = readPrunedJson(full, rel);
    if (parsed.round !== round || !SHA_RE.test(parsed.candidate_sha)) {
      throw new Error(`${rel} has invalid round/candidate_sha`);
    }
    if (!Array.isArray(parsed.dimensions) || parsed.dimensions.length !== DIMENSIONS.length) {
      throw new Error(`${rel} has invalid dimensions`);
    }
    if (state && entry && parsed.candidate_sha !== entry.audited_sha) {
      throw new Error(`${rel} candidate_sha does not match recorded round`);
    }
    return "keep";
  }
  if (state && !entry) return "remove";
  if (/^report-[A-D]\.json$/.test(name)) {
    const dimension = name.slice("report-".length, "report-".length + 1);
    const parsed = readPrunedJson(full, rel);
    if (typeof parsed.candidate_sha !== "string" || !SHA_RE.test(parsed.candidate_sha)) {
      throw new Error(`${rel} has invalid candidate_sha`);
    }
    const checked = validateReport(parsed, {
      sha: parsed.candidate_sha,
      round,
      dimension,
    });
    if (checked.errors.length > 0) throw new Error(`${rel} invalid: ${checked.errors.join("; ")}`);
    if (entry) {
      if (parsed.candidate_sha !== entry.audited_sha) {
        throw new Error(`${rel} candidate_sha does not match recorded round`);
      }
      if (checked.issuesFound !== entry.issues_found) {
        throw new Error(`${rel} finding status disagrees with recorded round`);
      }
    }
    return "keep";
  }
  if (name === "summary.json") {
    const parsed = readPrunedJson(full, rel);
    if (
      parsed.round !== round ||
      typeof parsed.candidate_sha !== "string" ||
      !SHA_RE.test(parsed.candidate_sha) ||
      typeof parsed.issues_found !== "boolean"
    ) {
      throw new Error(`${rel} has invalid summary fields`);
    }
    if (entry) {
      if (parsed.candidate_sha !== entry.audited_sha) {
        throw new Error(`${rel} candidate_sha does not match recorded round`);
      }
      if (parsed.issues_found !== entry.issues_found) {
        throw new Error(`${rel} issues_found disagrees with recorded round`);
      }
    }
    return "keep";
  }
  if (name === "repair-summary.json") {
    const parsed = readPrunedJson(full, rel);
    if (
      parsed.round !== round ||
      typeof parsed.audited_sha !== "string" ||
      !SHA_RE.test(parsed.audited_sha) ||
      typeof parsed.head_sha !== "string" ||
      !SHA_RE.test(parsed.head_sha)
    ) {
      throw new Error(`${rel} has invalid repair summary fields`);
    }
    if (entry) {
      if (
        entry.issues_found !== true ||
        parsed.audited_sha !== entry.audited_sha ||
        parsed.head_sha !== entry.head_sha
      ) {
        throw new Error(`${rel} disagrees with recorded round`);
      }
    }
    return "keep";
  }
  if (name === "summary.md") {
    const stat = NodeFS.lstatSync(full);
    if (!stat.isFile() || stat.size > MAX_REPORT_BYTES) {
      throw new Error(`${rel} is not a regular report file under ${MAX_REPORT_BYTES} bytes`);
    }
    const text = NodeFS.readFileSync(full, "utf8");
    assertSafeOutputValue(text, rel);
    if (text.trim().length === 0) throw new Error(`${rel} is empty`);
    return "keep";
  }
  throw new Error(`unexpected report file ${rel}`);
};

const commandErrorSummary = (args) => {
  const rawDir = requiredArg(args, "raw-dir");
  const round = Number(requiredArg(args, "round"));
  if (!Number.isInteger(round) || round < 1) throw new Error("invalid --round");
  if (!NodeFS.existsSync(rawDir)) return;
  const secret = process.env.TRULYOPEN_AGENT_API_KEY ?? "";
  const stripAnsi = (line) => line.replace(/\u001b\[[0-9;]*m/g, "");
  for (const dimension of DIMENSIONS) {
    const file = NodePath.join(rawDir, `agent-${dimension}.log`);
    if (!NodeFS.existsSync(file)) continue;
    const stat = NodeFS.lstatSync(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) continue;
    const raw = NodeFS.readFileSync(file, "utf8");
    const text = redactString(scrubEnvAssignments(raw), secret);
    const lines = text
      .split(/\r?\n/)
      .map((line) => stripAnsi(line).trim())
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
  if (!NodeFS.existsSync(dir)) throw new Error("audit report directory is missing");
  const rootStat = NodeFS.lstatSync(dir);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("audit report directory must be a real directory");
  }
  const state = args.state && NodeFS.existsSync(args.state) ? readState(args.state) : null;
  const removed = [];
  const removePath = (full) => {
    NodeFS.rmSync(full, { recursive: true, force: true });
    removed.push(full);
  };
  const prune = (current, prefix) => {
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
        prune(full, rel);
        if (NodeFS.readdirSync(full).length === 0) removePath(full);
        continue;
      }
      if (!stat.isFile() || !REPORT_FILE_PATTERN.test(rel)) {
        removePath(full);
        continue;
      }
      if (validatePrunedReportFile(rel, full, state) === "remove") {
        removePath(full);
      }
    }
  };
  prune(dir, "");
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
