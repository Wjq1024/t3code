#!/usr/bin/env node
// Deterministic privacy gates for the trulyopen fork. Runs without dependencies.
//
//   node verify.mjs [--root <repo-root>]
//
// The workflow runs this after the agent edits the upstream release checkout and fails the
// release when any gate reports a problem.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const args = process.argv.slice(2);
let root = process.cwd();
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--root") {
    root = args[index + 1];
    index += 1;
  }
}

const failures = [];
const checks = [];
const fail = (check, message) => failures.push(`[${check}] ${message}`);
const pass = (check) => checks.push(check);
const abs = (rel) => NodePath.join(root, rel);
const read = (rel) => NodeFS.readFileSync(abs(rel), "utf8");

// Files and directories compiled into the Windows/macOS/Linux desktop builds.
const scanDirs = [
  "apps/server/src",
  "apps/web/src",
  "apps/desktop/src",
  "packages/shared/src",
  "packages/client-runtime/src",
  "packages/contracts/src",
];
const scanFiles = ["apps/server/vite.config.ts", "apps/web/vite.config.ts"];
const codeExtensions = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

function shouldScan(relPath, name) {
  if (
    name.includes(".test.") ||
    name.includes(".spec.") ||
    relPath.split("/").includes("__tests__")
  ) {
    return false;
  }
  const dot = name.lastIndexOf(".");
  return dot !== -1 && codeExtensions.has(name.slice(dot));
}

function walk(relDir) {
  const start = abs(relDir);
  if (!NodeFS.existsSync(start)) return [];
  const out = [];
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const full = NodePath.join(current, entry.name);
      const rel = NodePath.relative(root, full).split("\\").join("/");
      if (entry.isDirectory()) {
        if (
          entry.name === "node_modules" ||
          entry.name === "dist" ||
          entry.name === "dist-electron"
        ) {
          continue;
        }
        stack.push(full);
      } else if (entry.isFile() && shouldScan(rel, entry.name)) {
        out.push(rel);
      }
    }
  }
  return out.sort();
}

const scanned = [];
for (const dir of scanDirs) scanned.push(...walk(dir));
for (const file of scanFiles) {
  if (NodeFS.existsSync(abs(file))) scanned.push(file);
}

//    strings in shipped source.
const forbiddenPatterns = [
  { label: "product analytics ingest host", re: /ingest\.t3\.codes/i },
  { label: "telemetry ingest override", re: /T3CODE_TELEMETRY_HOST/ },
  { label: "relay tracing env (server)", re: /T3CODE_RELAY_CLIENT_OTLP_TRACES/ },
  { label: "relay tracing env (web)", re: /VITE_RELAY_OTLP_TRACES/ },
  { label: "relay tracing Axiom dataset header", re: /X-Axiom-Dataset/i },
  { label: "Axiom collector endpoint", re: /api\.axiom\.co/i },
  { label: "PostHog reference", re: /posthog/i },
  { label: "telemetry anonymous id file", re: /anonymous-id/ },
  { label: "web telemetry fleet", re: /telemetryFleet/ },
  { label: "web client error reporting", re: /clientErrorReporting/ },
];

for (const rel of scanned) {
  const text = read(rel);
  const lines = text.split("\n");
  for (const { label, re } of forbiddenPatterns) {
    const index = lines.findIndex((line) => re.test(line));
    if (index !== -1) {
      fail(
        "forbidden-source",
        `${rel}:${index + 1} still contains ${label}: ${lines[index].trim().slice(0, 140)}`,
      );
    }
  }
}
if (!failures.some((message) => message.startsWith("[forbidden-source]"))) {
  pass(`no forbidden telemetry strings in ${scanned.length} shipped source files`);
}

const mustNotExist = [
  "apps/web/src/lib/telemetryFleet.ts",
  "apps/web/src/lib/telemetryFleet.logic.ts",
  "apps/web/src/lib/clientErrorReporting.ts",
  "apps/web/src/components/settings/TelemetrySettings.tsx",
];
for (const rel of mustNotExist) {
  if (NodeFS.existsSync(abs(rel))) fail("remove-telemetry-ui", `${rel} must be removed`);
}
if (!failures.some((message) => message.startsWith("[remove-telemetry-ui]"))) {
  pass("web telemetry settings, fleet sync and client error reporting files are absent");
}

function expectAbsent(rel, patterns, check) {
  if (!NodeFS.existsSync(abs(rel))) {
    fail(check, `${rel} is missing`);
    return;
  }
  const text = read(rel);
  for (const [label, re] of patterns) {
    if (re.test(text)) fail(check, `${rel} still contains ${label}`);
  }
}
function expectPresent(rel, re, check, label) {
  if (!NodeFS.existsSync(abs(rel))) {
    fail(check, `${rel} is missing`);
    return;
  }
  if (!re.test(read(rel))) fail(check, `${rel} does not match required ${label}`);
}

// appInit must no longer start telemetry, client error reporting or relay-tracing consent.
expectAbsent(
  "apps/web/src/appInit.tsx",
  [
    ["startTelemetry(", /startTelemetry\s*\(/],
    ["startClientErrorReporting(", /startClientErrorReporting\s*\(/],
    ["setServerRelayTelemetry", /setServerRelayTelemetry/],
    ["primaryRelayTracingAllowedAtom", /primaryRelayTracingAllowedAtom/],
  ],
  "web-wiring",
);
pass("web app init no longer starts telemetry reporting");

expectAbsent(
  "apps/web/src/components/settings/SettingsPanels.tsx",
  [
    ["Privacy & telemetry section", /Privacy & telemetry|Privacy &amp; telemetry/],
    ["TelemetrySettings", /TelemetrySettings/],
  ],
  "web-settings-ui",
);
pass("settings no longer exposes the privacy & telemetry panel");

expectAbsent(
  "apps/web/src/components/onboarding/WelcomePage.tsx",
  [["telemetry notice", /TelemetryNotice|useTelemetryLockedOffMessage|pseudonymous product usage/]],
  "web-welcome",
);
expectAbsent(
  "apps/web/src/state/server.ts",
  [
    [
      "primaryRelayTracingAllowedAtom",
      /primaryRelayTracingAllowedAtom|primaryRelayTracingSessionAtom/,
    ],
  ],
  "web-state",
);
expectAbsent(
  "apps/web/src/cloud/publicConfig.ts",
  [
    ["relay tracing config", /relayTracing|resolveRelayTracingConfig|relayTelemetryEnabled/],
    [
      "client telemetry tier",
      /getClientTelemetryTier|setClientTelemetryTier|getClientLabs|setClientLabsReader/,
    ],
  ],
  "web-public-config",
);

const analyticsPath = "apps/server/src/telemetry/AnalyticsService.ts";
if (NodeFS.existsSync(abs(analyticsPath))) {
  expectAbsent(
    analyticsPath,
    [
      ["HTTP client", /HttpClient/],
      ["fetch call", /\bfetch\s*\(/],
      ["network config", /T3CODE_TELEMETRY|ingestHost|maxBufferedEvents|retryDelay/],
      ["anonymous identity", /getTelemetryIdentity|getServerOwners/],
      ["Otlp exporter", /Otlp/],
    ],
    "server-analytics",
  );
  expectPresent(
    analyticsPath,
    /effectiveTier:\s*["']off["']/,
    "server-analytics",
    "permanently-off status",
  );
  pass("server analytics service is an inert off-only implementation");
} else {
  // Deletion is allowed only when nothing imports the old module.
  const importers = scanned.filter((rel) => /telemetry\/AnalyticsService/.test(read(rel)));
  if (importers.length > 0) {
    fail(
      "server-analytics",
      `AnalyticsService.ts is missing but still imported by ${importers.join(", ")}`,
    );
  } else {
    pass("server analytics module is removed");
  }
}

expectAbsent(
  "apps/server/src/cloud/publicConfig.ts",
  [
    ["relay tracing config", /resolveRelayClientTracingConfig|isRelayTracingEnabled/],
    ["relay tracing build defines", /__T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES/],
  ],
  "server-public-config",
);
expectAbsent(
  "apps/server/src/cloud/relayTracing.ts",
  [
    ["relay tracing exporter", /Otlp|RelayTracing\.layer\(|resolveRelayClientTracingConfig/],
    ["relay tracing enablement", /isRelayTracingEnabled/],
  ],
  "server-relay-tracing",
);
expectAbsent(
  "apps/server/vite.config.ts",
  [
    [
      "relay tracing build define",
      /__T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES__|T3CODE_RELAY_CLIENT_OTLP_TRACES/,
    ],
  ],
  "server-vite",
);
pass("server relay tracing transport and build defines are removed");

expectPresent(
  "packages/shared/src/relayTracing.ts",
  /export function layer\s*\(/,
  "relay-tracing",
  "layer() export",
);
expectAbsent(
  "packages/shared/src/relayTracing.ts",
  [
    ["OTLP tracer exporter", /OtlpTracer|OtlpExporter|OtlpSerialization/],
    ["Axiom dataset header", /X-Axiom-Dataset/],
    ["trace upload HTTP", /HttpClientRequest|HttpClientResponse/],
  ],
  "relay-tracing",
);
pass("shared relay tracing layer installs no exporter");

expectAbsent(
  "packages/client-runtime/src/authorization/remote.ts",
  [
    ["client analytics capability", /ClientCapabilities\.AnalyticsDevice|AnalyticsDevice/],
    ["hashed telemetry identity", /hashTelemetryId|telemetryId/],
    [
      "analytics query write",
      /searchParams\.set\(\s*["'](?:clientSurface|clientOwner|clientDevice|clientLabs|connectionMethod)["']/,
    ],
  ],
  "client-analytics-params",
);
expectAbsent(
  "apps/web/src/connection/platform.ts",
  [
    ["analytics device context", /AnalyticsDevice|analyticsDevice/],
    ["analytics device storage key", /analytics-device-id/],
  ],
  "web-analytics-device",
);
pass("client connection URLs and browser storage carry no analytics identity");

//    always reports off.
expectPresent(
  "apps/desktop/src/app/DesktopConfig.ts",
  /disableAutoUpdate:\s*Config\.succeed\(\s*true\s*\)/,
  "desktop-auto-update",
  "disableAutoUpdate: Config.succeed(true)",
);
expectAbsent(
  "apps/desktop/src/ipc/methods/window.ts",
  [["relay tracing policy import", /isRelayTracingEnabled/]],
  "desktop-relay-ipc",
);
const windowIpc = "apps/desktop/src/ipc/methods/window.ts";
if (NodeFS.existsSync(abs(windowIpc))) {
  const text = read(windowIpc);
  const start = text.indexOf("installRelayTelemetryEnabled");
  if (start === -1)
    fail("desktop-relay-ipc", `${windowIpc} is missing installRelayTelemetryEnabled`);
  else if (!/handler:\s*\(\)\s*=>\s*Effect\.succeed\(\s*false\s*\)/.test(text)) {
    fail("desktop-relay-ipc", `${windowIpc} relay telemetry handler must always return false`);
  }
}
pass("desktop auto-updates are disabled and relay telemetry IPC always answers false");

//    removed telemetry behavior in the primary surfaces.
expectAbsent(
  "apps/web/src/lib/runtime.ts",
  [
    [
      "relay tracing layer",
      /RelayTracing|layerRelayTracing|relayTracingConsent|resolveRelayTracingConfig/,
    ],
  ],
  "web-runtime",
);
pass("web runtime no longer mounts a relay tracing layer");

if (failures.length > 0) {
  console.error(
    `trulyopen verification failed (${failures.length} problem${failures.length === 1 ? "" : "s"}):`,
  );
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `trulyopen verification passed (${checks.length} checks, ${scanned.length} files scanned):`,
);
for (const check of checks) console.log(`  ✓ ${check}`);
