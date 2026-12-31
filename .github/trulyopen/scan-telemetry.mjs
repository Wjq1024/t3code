#!/usr/bin/env node
// Precise CLI archive scanner. Candidate-owned outputs scan all patterns including PostHog;
// third-party node_modules skip generic PostHog literals (e.g. @cursor/sdk allowlist).

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const MAX_FILE_BYTES = 512 * 1024 * 1024;

export const T3_TELEMETRY_PATTERNS = [
  ["T3 analytics ingest host", /ingest\.t3\.codes/i],
  ["telemetry ingest override", /T3CODE_TELEMETRY_HOST/],
  ["relay tracing env (server)", /T3CODE_RELAY_CLIENT_OTLP_TRACES/],
  ["relay tracing env (web)", /VITE_RELAY_OTLP_TRACES/],
  ["mobile OTLP tracing env (server)", /T3CODE_MOBILE_OTLP_TRACES/],
  ["mobile OTLP tracing env (expo)", /EXPO_PUBLIC_OTLP_TRACES/],
  ["relay tracing Axiom dataset header", /X-Axiom-Dataset/i],
  ["Axiom collector endpoint", /api\.axiom\.co/i],
  ["telemetry anonymous id file", /anonymous-id/],
  ["analytics device id storage", /t3code\.analytics\.device-id|t3code:analytics-device-id/],
];
export const CANDIDATE_OWNED_EXTRA_PATTERNS = [["PostHog reference", /posthog/i]];

const isThirdPartyPath = (relPath) => relPath.split("/").includes("node_modules");

export function scanTelemetry(root) {
  const matches = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = NodeFS.readdirSync(current, { withFileTypes: true });
    } catch (error) {
      matches.push({
        path: NodePath.relative(root, current).split("\\").join("/") || ".",
        label: "unreadable-directory",
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    for (const entry of entries) {
      const full = NodePath.join(current, entry.name);
      const rel = NodePath.relative(root, full).split("\\").join("/");
      const stat = NodeFS.lstatSync(full);
      if (stat.isSymbolicLink()) {
        matches.push({ path: rel, label: "symlink-in-archive" });
        continue;
      }
      if (stat.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!stat.isFile()) continue;
      if (stat.size > MAX_FILE_BYTES) {
        matches.push({ path: rel, label: "file-too-large-to-scan" });
        continue;
      }
      const text = NodeFS.readFileSync(full).toString("latin1");
      const patterns = isThirdPartyPath(rel)
        ? T3_TELEMETRY_PATTERNS
        : [...T3_TELEMETRY_PATTERNS, ...CANDIDATE_OWNED_EXTRA_PATTERNS];
      for (const [label, pattern] of patterns) {
        if (pattern.test(text)) matches.push({ path: rel, label });
      }
    }
  }
  return matches;
}

const main = () => {
  const args = process.argv.slice(2);
  let root = process.cwd();
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--root") {
      root = args[index + 1];
      index += 1;
    } else {
      throw new Error(`unexpected argument: ${args[index]}`);
    }
  }
  if (!root || !NodeFS.existsSync(root)) throw new Error("scan root does not exist");
  const rootStat = NodeFS.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("scan root must be a real directory");
  }
  const matches = scanTelemetry(root);
  if (matches.length > 0) {
    for (const match of matches) {
      console.log(`${match.path}: ${match.label}`);
    }
    console.error(`telemetry scan failed: ${matches.length} finding(s)`);
    process.exit(1);
  }
  console.log("telemetry scan passed");
};

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
