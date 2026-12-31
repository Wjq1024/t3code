#!/usr/bin/env node
// Rejects candidate changes that add or modify npm/pnpm lifecycle scripts in any package.json.
// The root manifest is fully protected by the workflow; nested workspace manifests remain
// editable for metadata/exports changes, but must never gain an install-time execution hook.

import * as NodeChildProcess from "node:child_process";

const LIFECYCLE_SCRIPTS = new Set([
  "preinstall",
  "install",
  "postinstall",
  "prepublish",
  "preprepare",
  "prepare",
  "postprepare",
  "prepack",
  "postpack",
  "preuninstall",
  "uninstall",
  "postuninstall",
  "preversion",
  "version",
  "postversion",
  "prepublishOnly",
  "premerge",
  "postmerge",
  "prepush",
  "postpush",
  "prerelease",
  "postrelease",
]);

const parseArgs = (argv) => {
  const args = { cached: false, root: ".", base: "", head: "" };
  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--cached") {
      args.cached = true;
      continue;
    }
    if (arg === "--root" || arg === "--base" || arg === "--head") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`missing value for ${arg}`);
      args[arg.slice(2)] = value;
      index += 1;
      continue;
    }
    throw new Error(`unexpected argument: ${arg}`);
  }
  if (!args.cached && (!args.base || !args.head)) {
    throw new Error(
      "usage: package-lifecycle-guard.mjs --root <dir> (--cached | --base <rev> --head <rev>)",
    );
  }
  return args;
};

const git = (root, gitArgs, { optional = false } = {}) => {
  try {
    return NodeChildProcess.execFileSync(
      "git",
      ["-C", root, "-c", "core.hooksPath=/dev/null", ...gitArgs],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch (error) {
    if (optional) return null;
    throw error;
  }
};

const changedPaths = (args) => {
  const output = args.cached
    ? git(args.root, ["diff", "--cached", "--no-renames", "--name-only", "-z"])
    : git(args.root, ["diff", "--no-renames", "--name-only", "-z", `${args.base}..${args.head}`]);
  return output
    .split("\0")
    .filter(
      (path) => path.length > 0 && (path === "package.json" || path.endsWith("/package.json")),
    )
    .sort();
};

const readManifestSpec = (root, spec) => {
  const text = git(root, ["show", spec], { optional: true });
  return text === null ? null : text;
};

const lifecycleScripts = (text, label) => {
  if (text === null) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must contain a JSON object`);
  }
  if (parsed.scripts === undefined) return {};
  if (!parsed.scripts || typeof parsed.scripts !== "object" || Array.isArray(parsed.scripts)) {
    throw new Error(`${label} scripts must be a JSON object`);
  }
  const out = {};
  for (const name of LIFECYCLE_SCRIPTS) {
    if (parsed.scripts[name] === undefined) continue;
    if (typeof parsed.scripts[name] !== "string") {
      throw new Error(`${label} lifecycle script ${name} must be a string`);
    }
    out[name] = parsed.scripts[name];
  }
  return out;
};

const args = parseArgs(process.argv);
const violations = [];
for (const path of changedPaths(args)) {
  const baseRevision = args.cached ? "HEAD" : args.base;
  const baseText = readManifestSpec(args.root, `${baseRevision}:${path}`);
  const headText = args.cached
    ? readManifestSpec(args.root, `:${path}`)
    : readManifestSpec(args.root, `${args.head}:${path}`);
  if (headText === null) continue;
  const baseScripts = lifecycleScripts(baseText, `${path} (${baseRevision})`);
  const headScripts = lifecycleScripts(headText, `${path} (candidate)`);
  for (const [name, command] of Object.entries(headScripts)) {
    if (baseScripts[name] !== command) {
      violations.push(
        `${path} adds or changes lifecycle script ${name} (${JSON.stringify(command).slice(0, 120)})`,
      );
    }
  }
}

if (violations.length > 0) {
  for (const violation of violations) {
    console.error(`package-lifecycle-guard: ${violation}`);
  }
  process.exit(1);
}
