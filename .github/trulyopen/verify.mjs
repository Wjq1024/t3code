#!/usr/bin/env node
// Deterministic privacy gates for the trulyopen fork. Runs without dependencies.
//
//   node verify.mjs [--root <repo-root>]
//
// The workflow runs this after the agent edits the upstream release checkout and fails the
// release when any gate reports a problem.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { validatePromptDocs, validateWorkflowText } from "./verify-workflow.mjs";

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

const scanDirs = [
  "apps/server/src",
  "apps/server/testkit",
  "apps/server/stories",
  "apps/server/scripts",
  "apps/web/src",
  "apps/web/scripts",
  "apps/desktop/src",
  "apps/desktop/scripts",
  "apps/desktop/resources",
  "apps/mobile/src",
  "apps/mobile/scripts",
  "apps/mobile-nitro/src",
  "apps/mobile-nitro/scripts",
  "apps/marketing/src",
  "apps/marketing/scripts",
  "apps/desktop/gnome-extension",
  "apps/docs",
  "infra/relay/src",
];
const packagesRoot = abs("packages");
if (NodeFS.existsSync(packagesRoot)) {
  for (const entry of NodeFS.readdirSync(packagesRoot, { withFileTypes: true })) {
    for (const subdir of ["src", "testkit", "stories", "scripts"]) {
      if (entry.isDirectory() && NodeFS.existsSync(abs(`packages/${entry.name}/${subdir}`))) {
        scanDirs.push(`packages/${entry.name}/${subdir}`);
      }
    }
  }
}
const scanFiles = [
  "apps/server/vite.config.ts",
  "apps/web/vite.config.ts",
  "apps/desktop/vite.config.ts",
  "scripts/lib/public-config.ts",
  "scripts/build-desktop-artifact.ts",
  "scripts/install.sh",
  "scripts/install.ps1",
  "scripts/npm-launcher/t3.mjs",
  "packaging/aur/scripts/release.sh",
  "packaging/aur/t3code-bin/PKGBUILD",
  "packaging/aur/t3code-nightly-bin/PKGBUILD",
  "apps/mobile/app.config.ts",
];
const codeExtensions = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".astro",
]);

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

const nativeExtensions = new Set([".swift", ".kt", ".java", ".m", ".mm", ".h"]);
function walkNative(relDir) {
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
        if (entry.name === "node_modules" || entry.name === "build" || entry.name === "dist") {
          continue;
        }
        stack.push(full);
      } else if (entry.isFile()) {
        const dot = entry.name.lastIndexOf(".");
        if (dot !== -1 && nativeExtensions.has(entry.name.slice(dot))) out.push(rel);
      }
    }
  }
  return out.sort();
}
const nativeFiles = [
  ...walkNative("apps/mobile-nitro/Modules"),
  ...walkNative("apps/mobile-nitro/ios"),
  ...walkNative("apps/mobile-nitro/android"),
  ...walkNative("apps/mobile/modules"),
];
const scanned = [];
for (const dir of scanDirs) scanned.push(...walk(dir));
for (const file of scanFiles) {
  if (NodeFS.existsSync(abs(file))) scanned.push(file);
}

const forbiddenPatterns = [
  { label: "product analytics ingest host", re: /ingest\.t3\.codes/i },
  { label: "telemetry ingest override", re: /T3CODE_TELEMETRY_HOST/ },
  { label: "relay tracing env (server)", re: /T3CODE_RELAY_CLIENT_OTLP_TRACES/ },
  { label: "relay tracing env (web)", re: /VITE_RELAY_OTLP_TRACES/ },
  { label: "mobile OTLP tracing env (server)", re: /T3CODE_MOBILE_OTLP_TRACES/ },
  { label: "mobile OTLP tracing env (expo)", re: /EXPO_PUBLIC_OTLP_TRACES/ },
  { label: "relay tracing Axiom dataset header", re: /X-Axiom-Dataset/i },
  { label: "Axiom collector endpoint", re: /api\.axiom\.co/i },
  { label: "PostHog reference", re: /posthog/i },
  { label: "telemetry anonymous id file", re: /anonymous-id/ },
  {
    label: "analytics device id storage",
    re: /t3code\.analytics\.device-id|t3code:analytics-device-id/,
  },
  { label: "web telemetry fleet", re: /telemetryFleet/ },
  { label: "web client error reporting", re: /clientErrorReporting/ },
];
const tracingEnvLabels = new Set([
  "relay tracing env (server)",
  "relay tracing env (web)",
  "mobile OTLP tracing env (server)",
  "mobile OTLP tracing env (expo)",
]);

for (const rel of scanned) {
  const text = read(rel);
  const lines = text.split("\n");
  for (const { label, re } of forbiddenPatterns) {
    // The build-config loader must strip these prefixes, so it is the one file allowed to name them.
    if (rel === "scripts/lib/public-config.ts" && tracingEnvLabels.has(label)) continue;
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
for (const rel of nativeFiles) {
  const text = read(rel);
  const match =
    /clientSurface|clientDeviceType|clientOs|connectionMethod|AnalyticsDevice|t3code\.analytics\.device-id/.exec(
      text,
    );
  if (match !== null) {
    fail("mobile-native-analytics", `${rel} still contains analytics identifier: ${match[0]}`);
  }
}
if (!failures.some((message) => message.startsWith("[mobile-native-analytics]"))) {
  pass(`no native mobile analytics identifiers in ${nativeFiles.length} files`);
}

const mustNotExist = [
  "apps/web/src/lib/telemetryFleet.ts",
  "apps/web/src/lib/telemetryFleet.logic.ts",
  "apps/web/src/lib/clientErrorReporting.ts",
  "apps/web/src/components/settings/TelemetrySettings.tsx",
  "apps/server/src/telemetry/Identify.ts",
  "apps/server/src/telemetry/HealthTelemetry.ts",
  "apps/server/src/telemetry/DelegatedTaskAnalytics.ts",
  "apps/server/src/telemetry/FeatureUsage.ts",
  "apps/server/src/telemetry/AnalyticsService.test.ts",
  "apps/server/src/telemetry/ProviderUsageAnalytics.test.ts",
  "apps/server/src/telemetry/Identify.test.ts",
  "apps/server/src/telemetry/HealthTelemetry.test.ts",
  "packages/shared/src/telemetryId.test.ts",
  "apps/server/src/cloud/relayTracing.test.ts",
  "packages/shared/src/relayTracing.test.ts",
  "packages/shared/src/telemetryId.ts",
];
for (const rel of mustNotExist) {
  if (NodeFS.existsSync(abs(rel))) fail("remove-telemetry-ui", `${rel} must be removed`);
}
if (!failures.some((message) => message.startsWith("[remove-telemetry-ui]"))) {
  pass("web telemetry settings, fleet sync and client error reporting files are absent");
}
if (NodeFS.existsSync(abs("apps/web/src/lib/runtime.test.ts"))) {
  expectAbsent(
    "apps/web/src/lib/runtime.test.ts",
    [["relay tracing test", /RelayTracing|relayTracingConsent|relayTelemetry/]],
    "remove-telemetry-ui",
  );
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
function expectAbsentIfPresent(rel, patterns, check) {
  if (!NodeFS.existsSync(abs(rel))) return;
  expectAbsent(rel, patterns, check);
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
    [
      "stale telemetry legal copy",
      /pseudonymous product usage|product usage data|managedTelemetryOffMessage/,
    ],
  ],
  "web-settings-ui",
);
expectPresent(
  "apps/web/src/components/settings/SettingsPanels.tsx",
  /How we handle your data\./,
  "web-settings-ui",
  "neutral privacy row copy",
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
      ["generic outbound transport", /node:https?|undici|XMLHttpRequest|WebSocket/],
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
  expectPresent(
    analyticsPath,
    /configuredTier:\s*["']off["']/,
    "server-analytics",
    "configured tier off",
  );
  expectPresent(
    analyticsPath,
    /statusChanges:\s*Stream\.empty/,
    "server-analytics",
    "empty status stream",
  );
  expectPresent(
    analyticsPath,
    /record[\s\S]{0,500}?Effect\.succeed\(\s*false\s*\)/,
    "server-analytics",
    "record returning false",
  );
  expectPresent(
    analyticsPath,
    /recordError[\s\S]{0,500}?Effect\.succeed\(\s*false\s*\)/,
    "server-analytics",
    "recordError returning false",
  );
  expectPresent(analyticsPath, /TelemetryLockedError/, "server-analytics", "locked setTier error");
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
expectPresent(
  "packages/shared/src/relayTracing.ts",
  /Layer\.succeed\(\s*RelayClientTracer\s*,\s*Option\.none\(\)\s*\)/,
  "relay-tracing",
  "no-op layer()",
);
expectPresent(
  "packages/shared/src/relayTracing.ts",
  /withRelayClientTracing[\s\S]{0,500}?(?:=>\s*effect|\{\s*return\s+effect;\s*\})/,
  "relay-tracing",
  "identity withRelayClientTracing",
);
expectPresent(
  "packages/shared/src/relayTracing.ts",
  /withLocalTracing[\s\S]{0,500}?(?:=>\s*effect|\{\s*return\s+effect;\s*\})/,
  "relay-tracing",
  "identity withLocalTracing",
);
expectPresent(
  "packages/shared/src/relayTracing.ts",
  /makeConsent[\s\S]{0,500}?current:\s*\(\)\s*=>\s*null/,
  "relay-tracing",
  "makeConsent returning no allowed interval",
);
expectAbsent(
  "packages/shared/src/relayTracing.ts",
  [
    ["OTLP tracer exporter", /OtlpTracer|OtlpExporter|OtlpSerialization/],
    ["Axiom dataset header", /X-Axiom-Dataset/],
    [
      "trace upload HTTP",
      /HttpClientRequest|HttpClientResponse|HttpClient\.(?:execute|get)|\bfetch\s*\(/,
    ],
  ],
  "relay-tracing",
);
expectPresent(
  "apps/server/src/cloud/relayTracing.ts",
  /allowedFor[\s\S]{0,600}?(?:=>\s*false|\{\s*return\s+false;\s*\})/,
  "relay-tracing",
  "allowedFor() returning false",
);
expectPresent(
  "apps/server/src/cloud/relayTracing.ts",
  /layerHeadlessRelayClient\s*=\s*Layer\.empty/,
  "relay-tracing",
  "empty headless layer",
);
expectPresent(
  "apps/server/src/cloud/relayTracing.ts",
  /layerServerRelayBroker\s*=\s*Layer\.empty/,
  "relay-tracing",
  "empty server relay broker layer",
);
pass("shared and server relay tracing layers install no exporter");

const analyticsParams = [
  "clientSurface",
  "clientAppVersion",
  "clientDeviceType",
  "clientOs",
  "clientWebDeployment",
  "clientBrowser",
  "clientOsMajorVersion",
  "clientDeviceModel",
  "connectionMethod",
  "clientLabs",
  "clientOwner",
  "clientDevice",
];
expectAbsent(
  "packages/client-runtime/src/authorization/remote.ts",
  [
    ["client analytics capability", /ClientCapabilities\.AnalyticsDevice|AnalyticsDevice/],
    ["hashed telemetry identity", /hashTelemetryId|telemetryId/],
  ],
  "client-analytics-params",
);
{
  const remote = read("packages/client-runtime/src/authorization/remote.ts");
  for (const name of analyticsParams) {
    if (!remote.includes(`"${name}"`)) {
      fail("client-analytics-params", `remote.ts does not strip analytics parameter ${name}`);
    }
  }
  const appendMatch = /export const appendClientAnalyticsParams[\s\S]*?;\n/.exec(remote);
  if (appendMatch === null || !/Effect\.void/.test(appendMatch[0])) {
    fail(
      "client-analytics-params",
      "appendClientAnalyticsParams must be a no-op returning Effect.void",
    );
  }
  if (appendMatch !== null && /searchParams\.set\s*\(/.test(appendMatch[0])) {
    fail(
      "client-analytics-params",
      "appendClientAnalyticsParams still writes analytics query parameters",
    );
  }
}
expectAbsent(
  "apps/web/src/connection/platform.ts",
  [
    ["analytics device context", /AnalyticsDevice|analyticsDevice/],
    ["analytics device storage key", /analytics-device-id/],
  ],
  "web-analytics-device",
);
pass("client connection URLs and browser storage carry no analytics identity");

const desktopConfigPath = "apps/desktop/src/app/DesktopConfig.ts";
const desktopConfigText = NodeFS.existsSync(abs(desktopConfigPath)) ? read(desktopConfigPath) : "";
const disableAutoUpdateRequired =
  /disableAutoUpdate:\s*Config\.succeed\(\s*true\s*\)/.test(desktopConfigText) ||
  /disableAutoUpdate:\s*Config\.all\(\{[\s\S]{0,400}?optionalBoolean\("T3CODE_DISABLE_AUTO_UPDATE"\)[\s\S]{0,400}?optionalBoolean\("T3CODE_DESKTOP_MOCK_UPDATES"\)[\s\S]{0,400}?=>\s*explicit\s*\|\|\s*!mockUpdates/.test(
    desktopConfigText,
  );
if (!disableAutoUpdateRequired) {
  fail(
    "desktop-auto-update",
    `${desktopConfigPath} must disable auto-updates in production (Config.succeed(true) or the guarded mock-update exception)`,
  );
}
expectPresent(
  "apps/desktop/src/updates/DesktopUpdates.ts",
  /disabledByEnv:\s*config\.disableAutoUpdate/,
  "desktop-auto-update",
  "disabledByEnv wiring",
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
  const end = start === -1 ? -1 : text.indexOf("export const getSystemLocale", start);
  if (start === -1)
    fail("desktop-relay-ipc", `${windowIpc} is missing installRelayTelemetryEnabled`);
  else if (
    !/handler:\s*\(\)\s*=>\s*Effect\.succeed\(\s*false\s*\)/.test(
      text.slice(start, end === -1 ? undefined : end),
    )
  ) {
    fail("desktop-relay-ipc", `${windowIpc} relay telemetry handler must always return false`);
  }
}
pass("desktop auto-updates are disabled and relay telemetry IPC always answers false");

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

expectPresent(
  "packages/shared/src/cliRelease.ts",
  /CLI_RELEASE_REPOSITORY\s*=\s*["']Wjq1024\/t3code["']/,
  "fork-update-source",
  "fork release repository",
);
expectAbsent(
  "packages/shared/src/cliRelease.ts",
  [["upstream release repository", /pingdotgg\/t3code/]],
  "fork-update-source",
);
expectPresent(
  "packages/shared/src/cliRelease.ts",
  /export function desktopDownloadPage[\s\S]{0,300}?CLI_RELEASES_PAGE_URL\}\s*\/latest/,
  "fork-update-source",
  "fork desktop download page",
);
for (const rel of [
  "scripts/install.sh",
  "scripts/install.ps1",
  "scripts/npm-launcher/t3.mjs",
  "packaging/aur/scripts/release.sh",
  "packaging/aur/t3code-bin/PKGBUILD",
  "packaging/aur/t3code-nightly-bin/PKGBUILD",
]) {
  expectPresent(rel, /Wjq1024\/t3code/, "fork-update-source", "fork release repository");
  expectAbsent(
    rel,
    [
      ["upstream release repository", /pingdotgg\/t3code/],
      ["upstream install/download site", /t3\.codes\/(?:install|download)/],
    ],
    "fork-update-source",
  );
}
expectPresent(
  "apps/web/src/components/desktopUpdate.logic.ts",
  /DEFAULT_DESKTOP_RELEASE_REPOSITORY\s*=\s*["']Wjq1024\/t3code["']/,
  "fork-update-source",
  "fork desktop release repository",
);
expectAbsent(
  "apps/web/src/components/desktopUpdate.logic.ts",
  [
    [
      "upstream desktop release repository",
      /DEFAULT_DESKTOP_RELEASE_REPOSITORY\s*=\s*["']pingdotgg/,
    ],
    ["upstream desktop link", /pingdotgg\/t3code|t3\.codes\/download/],
  ],
  "fork-update-source",
);
expectPresent(
  "apps/desktop/src/app/DesktopStartupRecovery.ts",
  /https:\/\/github\.com\/Wjq1024\/t3code\/releases/,
  "fork-update-source",
  "fork recovery release URL",
);
expectAbsent(
  "apps/desktop/src/app/DesktopStartupRecovery.ts",
  [["upstream recovery URLs", /pingdotgg\/t3code|t3\.codes/]],
  "fork-update-source",
);
expectPresent(
  "apps/web/src/branding.ts",
  /DESKTOP_DOWNLOAD_URL\s*=\s*["']https:\/\/github\.com\/Wjq1024\/t3code\/releases\/latest["']/,
  "fork-update-source",
  "fork desktop download URL",
);
expectPresent(
  "apps/server/src/provider/ModelManifest.ts",
  /https:\/\/raw\.githubusercontent\.com\/Wjq1024\/t3code\/trulyopen\/apps\/server\/src\/provider\/model-manifest\.json/,
  "fork-update-source",
  "fork model manifest URL",
);
expectAbsent(
  "apps/server/src/provider/ModelManifest.ts",
  [["upstream model manifest URL", /raw\.githubusercontent\.com\/pingdotgg\/t3code/]],
  "fork-update-source",
);
expectPresent(
  "apps/web/src/lib/bootError.ts",
  /Wjq1024\/t3code\/releases\/latest/,
  "fork-install-links",
  "fork desktop download URL",
);
expectAbsent(
  "apps/web/src/lib/bootError.ts",
  [
    ["upstream download site", /t3\.codes\/download/],
    ["upstream repository", /pingdotgg\/t3code/],
  ],
  "fork-install-links",
);
for (const rel of [
  "apps/web/src/components/InstallT3Commands.tsx",
  "apps/server/src/cli/install.ts",
  "apps/server/src/cloud/servicePreflight.ts",
  "packages/ssh/src/tunnel.ts",
]) {
  expectPresent(
    rel,
    /raw\.githubusercontent\.com\/Wjq1024\/t3code\/trulyopen\/scripts\/install\.(?:sh|ps1)/,
    "fork-install-links",
    "fork install script URL",
  );
  expectAbsent(
    rel,
    [
      ["upstream install script", /t3\.codes\/install\.(?:sh|ps1)/],
      ["upstream repository", /pingdotgg\/t3code/],
    ],
    "fork-install-links",
  );
}
expectAbsent(
  "apps/server/src/cli/update.ts",
  [["upstream release repository", /pingdotgg\/t3code/]],
  "fork-update-source",
);
expectPresent(
  "apps/server/src/cloud/npmRelease.ts",
  /cliReleaseIndexPageUrl/,
  "fork-release-metadata",
  "fork GitHub Releases index lookup",
);
expectPresent(
  "apps/server/src/cloud/npmRelease.ts",
  /cliReleaseTagUrl/,
  "fork-release-metadata",
  "fork tag URL lookup",
);
expectPresent(
  "apps/server/src/cloud/npmRelease.ts",
  /newestCliReleaseVersion/,
  "fork-release-metadata",
  "fork release channel selection",
);
expectAbsent(
  "apps/server/src/cloud/npmRelease.ts",
  [
    ["upstream npm registry", /registry\.npmjs\.org/],
    ["npm CLI lookup", /"view"|npm view/],
    ["upstream npm package metadata", /t3@\$\{/],
    ["upstream repository URL", /pingdotgg\/t3code/],
  ],
  "fork-release-metadata",
);
expectAbsent(
  "apps/web/src/state/npmRelease.ts",
  [["stale npm registry copy", /npm registry|registry lookup|registry settings/i]],
  "fork-release-metadata",
);
expectAbsent(
  "apps/web/src/components/settings/UpdateTrackSwitchDialog.tsx",
  [["stale npm registry copy", /npm registry/i]],
  "fork-release-metadata",
);
expectAbsent(
  "packages/contracts/src/server.ts",
  [["stale npm registry error copy", /Could not check the configured npm registry/]],
  "fork-release-metadata",
);
pass("CLI/server/SSH/installer downloads and links resolve to the fork repository");

expectAbsent(
  "scripts/lib/public-config.ts",
  [
    ["relay OTLP config field", /relayClientOtlpTraces/i],
    ["mobile OTLP config field", /mobileOtlpTraces/i],
  ],
  "build-public-config",
);
for (const prefix of [
  "VITE_RELAY_OTLP_TRACES_",
  "T3CODE_RELAY_CLIENT_OTLP_TRACES_",
  "T3CODE_MOBILE_OTLP_TRACES_",
  "EXPO_PUBLIC_OTLP_TRACES_",
]) {
  expectPresent(
    "scripts/lib/public-config.ts",
    new RegExp(prefix),
    "build-public-config",
    `OTLP tracing env prefix ${prefix}`,
  );
}
expectPresent(
  "scripts/lib/public-config.ts",
  /FORBIDDEN_OTLP_TRACING_ENV\.test\(name\)/,
  "build-public-config",
  "OTLP tracing env filter usage",
);
expectPresent(
  "scripts/lib/public-config.test.ts",
  /never propagates upstream OTLP tracing env/,
  "build-public-config",
  "OTLP tracing env regression test",
);
pass("build environment loading drops upstream OTLP tracing variables");

expectPresent(
  "scripts/build-desktop-artifact.ts",
  /buildConfig\.publish\s*=\s*null/,
  "desktop-publish-config",
  "buildConfig.publish = null",
);
expectAbsent(
  "scripts/build-desktop-artifact.ts",
  [
    ["GitHub publish feed resolution", /resolveGitHubPublishConfig|isDesktopPreviewVersion/],
    ["GitHub publish provider", /provider:\s*["']github["']/],
    ["GitHub publish config helper", /publishConfig/],
    ["GitHub publish feed assignment", /buildConfig\.publish\s*=\s*\[\s*publishConfig\s*\]/],
  ],
  "desktop-publish-config",
);
pass("desktop packaging never embeds an electron-updater publish feed");

expectAbsent(
  "apps/web/src/lib/backgroundActivityReporter.ts",
  [
    ["persistent browser identity", /localStorage|sessionStorage|t3\.backgroundActivity\.clientId/],
    ["CLIENT_ID_STORAGE_KEY", /CLIENT_ID_STORAGE_KEY/],
  ],
  "background-activity-client-id",
);
expectPresent(
  "apps/web/src/lib/backgroundActivityReporter.ts",
  /randomUUID\s*\(/,
  "background-activity-client-id",
  "in-memory randomUUID client id",
);
pass("background activity reporting uses an ephemeral per-page client id");

expectPresent(
  "packages/contracts/src/settings.ts",
  /DEFAULT_TELEMETRY_TIER:\s*TelemetryTier\s*=\s*["']off["']/,
  "telemetry-defaults",
  "off telemetry default",
);
expectAbsent(
  "apps/server/src/environment/ServerEnvironment.ts",
  [["telemetry tier capability", /telemetryTiers:\s*true/]],
  "telemetry-defaults",
);
pass("server telemetry defaults are off and no longer advertise tiers");

expectAbsent(
  "apps/server/src/server.ts",
  [["ProviderUsageAnalytics layer", /ProviderUsageAnalytics\.layer/]],
  "server-analytics-mount",
);
expectAbsent(
  "infra/relay/src/agentActivity/fcmPayloads.ts",
  [["removed telemetryId import", /@t3tools\/shared\/telemetryId/]],
  "server-analytics-mount",
);
const providerAnalyticsPath = "apps/server/src/telemetry/ProviderUsageAnalytics.ts";
if (NodeFS.existsSync(abs(providerAnalyticsPath))) {
  expectAbsent(
    providerAnalyticsPath,
    [
      ["analytics transport", /AnalyticsService|analytics\.record|analytics\.recordError/],
      ["provider analytics layer", /export const layer\s*=\s*Layer\.effect|RequestUsageLedger/],
    ],
    "provider-analytics-module",
  );
  expectPresent(
    providerAnalyticsPath,
    /export class ProviderTurnAnalytics extends Context\.Reference/,
    "provider-analytics-module",
    "inert Context.Reference",
  );
  pass("provider turn analytics module is an inert no-op reference");
} else {
  pass("provider turn analytics module is removed");
}

expectAbsent(
  "apps/mobile/src/features/observability/observe.ts",
  [
    ["Observe dispatch", /Observe\.dispatchEvents|dispatchEvents\s*\(/],
    ["crash reporting availability", /crashReportingAvailable\s*=\s*typeof/],
  ],
  "mobile-crash-reports",
);
expectPresent(
  "apps/mobile/src/features/observability/observe.ts",
  /crashReportingAvailable\s*=\s*false/,
  "mobile-crash-reports",
  "crashReportingAvailable = false",
);
expectPresent(
  "apps/mobile/src/features/observability/observe.ts",
  /dispatchingEnabled:\s*false/,
  "mobile-crash-reports",
  "dispatchingEnabled: false",
);
expectPresent(
  "apps/mobile/src/features/observability/observe.ts",
  /errorHandlingEnabled:\s*false/,
  "mobile-crash-reports",
  "errorHandlingEnabled: false",
);
expectAbsent(
  "apps/mobile/src/components/RenderErrorBoundary.tsx",
  [["Observe reportError", /Observe\.reportError|expo-observe/]],
  "mobile-crash-reports",
);
expectAbsent(
  "apps/mobile/app.config.ts",
  [
    ["mobile OTLP tracing config", /api\.axiom\.co|EXPO_PUBLIC_OTLP_TRACES/],
    ["upstream Expo OTA feed", /u\.expo\.dev|o\.expo\.dev|d763fcb8/],
    ["upstream Expo owner", /owner:\s*["']pingdotgg["']/],
    ["Expo EAS project id", /projectId\s*:/],
    [
      "relay-derived Observe endpoint",
      /observeEndpointUrl[\s\S]{0,300}?T3CODE_RELAY_URL|T3CODE_RELAY_URL[\s\S]{0,300}?observeEndpointUrl/,
    ],
  ],
  "mobile-ota-config",
);
expectPresent(
  "apps/mobile/app.config.ts",
  /updates:\s*\{[\s\S]{0,300}?enabled:\s*false/,
  "mobile-ota-config",
  "disabled OTA updates",
);
expectPresent(
  "apps/mobile/app.config.ts",
  /checkAutomatically:\s*["']NEVER["']/,
  "mobile-ota-config",
  "NEVER update checks",
);
expectPresent(
  "apps/mobile/app.config.ts",
  /tracesUrl:\s*null/,
  "mobile-tracing-config",
  "disabled tracesUrl",
);
expectPresent(
  "apps/mobile/app.config.ts",
  /tracesDataset:\s*null/,
  "mobile-tracing-config",
  "disabled tracesDataset",
);
expectPresent(
  "apps/mobile/app.config.ts",
  /tracesToken:\s*null/,
  "mobile-tracing-config",
  "disabled tracesToken",
);
expectPresent(
  "apps/mobile/app.config.ts",
  /observeEndpointUrl\s*=\s*["']https:\/\/observe\.invalid["']/,
  "mobile-tracing-config",
  "non-resolving Observe endpoint",
);
expectAbsent(
  "apps/mobile/src/connection/platform.ts",
  [["mobile analytics capability", /AnalyticsDevice/]],
  "mobile-analytics-device",
);
expectAbsent(
  "apps/mobile-nitro/src/connection/platform.ts",
  [["mobile analytics capability", /AnalyticsDevice/]],
  "mobile-analytics-device",
);
expectAbsent(
  "packages/client-runtime/src/platform/capabilities.ts",
  [["analytics device capability", /AnalyticsDevice/]],
  "mobile-analytics-device",
);
expectAbsent(
  "apps/mobile/src/persistence/mobile-storage.ts",
  [
    [
      "analytics device storage",
      /ANALYTICS_DEVICE_ID_KEY|loadOrCreateAnalyticsDeviceId|t3code\.analytics\.device-id/,
    ],
  ],
  "mobile-analytics-device",
);
expectAbsent(
  "apps/mobile-nitro/Modules/T3Platform/ios/T3StartupPrefetch.swift",
  [["native analytics query params", /clientSurface|clientDeviceType|clientOs|connectionMethod/]],
  "mobile-native-analytics",
);
expectAbsent(
  "apps/mobile-nitro/src/features/settings/AboutScreens.tsx",
  [["no-op connection traces toggle", /Send connection traces|connection-traces/]],
  "mobile-native-analytics",
);
for (const rel of [
  "README.md",
  "docs/user/install.md",
  "docs/user/cli.md",
  "docs/user/updating.md",
  "docs/user/triage.md",
  "apps/marketing/src/pages/[...locale]/download.astro",
  "apps/marketing/src/components/home/DownloadButtons.astro",
  "apps/marketing/src/lib/releases.ts",
  "apps/marketing/src/lib/site.ts",
  "apps/marketing/src/pages/llms.txt.ts",
  "apps/docs/blume.config.ts",
]) {
  expectAbsent(
    rel,
    [
      ["upstream installer/download link", /t3\.codes\/(?:install|download)/],
      ["upstream repository link", /pingdotgg\/t3code/],
      ["upstream npx package", /\bnpx\s+t3(?:@|\b)/],
      ["upstream npm global package", /\bnpm\s+(?:install|i)\s+(?:-g\s+)?t3(?:@|\b)/],
    ],
    "fork-docs-links",
  );
}
for (const rel of [
  "apps/web/src/hooks/useStartTriage.ts",
  "apps/web/src/lib/bootError.ts",
  "apps/web/src/versionSkew.ts",
  "apps/server/src/serverOwnership.ts",
  "apps/server/src/cli/pair.ts",
  "apps/server/src/cli/install.ts",
  "apps/server/src/preview/ServerBrowserStream.ts",
  "apps/server/src/triage/triagePrompt.ts",
  "packages/client-runtime/src/preview/serverBrowserStream.ts",
  "apps/desktop/src/backend/DesktopHomeOwner.ts",
  "apps/desktop/src/wsl/DesktopWslBackend.ts",
  "apps/mobile/src/features/triage/useStartTriage.ts",
  "apps/mobile-nitro/src/features/triage/useStartTriage.ts",
  "apps/web/src/components/settings/MobileAppSettingsRow.tsx",
]) {
  expectAbsent(
    rel,
    [
      ["upstream npx package guidance", /\bnpx\s+t3(?:@|\b)/],
      ["upstream installer/download link", /t3\.codes\/(?:install|download)/],
    ],
    "fork-docs-links",
  );
}
expectAbsent(
  "docs/user/telemetry.md",
  [
    [
      "stale telemetry claims",
      /ingest\.t3\.codes|anonymous-id|PostHog|api\.axiom\.co|Minimal.*Full/,
    ],
  ],
  "docs-telemetry",
);
expectPresent(
  "docs/user/telemetry.md",
  /Export diagnostics to your own OpenTelemetry receiver/,
  "docs-telemetry",
  "OTLP export heading anchor",
);
for (const rel of [
  "docs/user/faq.md",
  "docs/user/README.md",
  "docs/user/managed-policy.md",
  "docs/README.md",
]) {
  expectAbsent(
    rel,
    [["stale telemetry copy", /Product usage data|product usage data|telemetry opt-outs/i]],
    "docs-telemetry",
  );
}
expectAbsent(
  "apps/marketing/src/pages/privacy-policy.astro",
  [
    ["stale analytics processor", /PostHog|Axiom|posthog\.com|api\.axiom\.co/i],
    [
      "stale telemetry tiers or usage claims",
      /Product usage data|three telemetry levels|telemetry levels|Minimal[\s\S]*Full/,
    ],
    [
      "stale mobile crash or connection claims",
      /sends crash and error reports|connection traces|Send crash reports|Send connection traces/i,
    ],
    [
      "stale telemetry switch copy",
      /Privacy &amp; telemetry|Privacy & telemetry|T3CODE_TELEMETRY_ENABLED/,
    ],
  ],
  "privacy-policy",
);
expectPresent(
  "apps/marketing/src/pages/privacy-policy.astro",
  /privacy/i,
  "privacy-policy",
  "privacy policy copy",
);
for (const rel of [
  "apps/web/src/legalLinks.ts",
  "apps/mobile/src/features/settings/lib/legal-document-url.ts",
]) {
  expectAbsent(rel, [["upstream t3.codes legal target", /t3\.codes/]], "privacy-policy");
}
expectAbsentIfPresent(
  "docs/internals/08_product-analytics.md",
  [
    [
      "stale internal analytics claims",
      /telemetryFleet\.logic\.ts|HealthTelemetry\.ts|telemetryId\.ts|T3CODE_TELEMETRY_ENABLED|Fleet sync only lowers|posts batches to/,
    ],
  ],
  "docs-telemetry",
);
expectAbsentIfPresent(
  "docs/operations/05_relay-observability.md",
  [["stale mobile telemetry claims", /expo-observe|mobileTelemetry|mobile app sends/i]],
  "docs-telemetry",
);
expectPresent(
  "apps/server/src/policy/policyTemplates.ts",
  /id:\s*["']Telemetry["'][\s\S]{0,600}?(?:ignored in trulyopen|no effect)/i,
  "telemetry-policy-copy",
  "Telemetry policy marked ignored",
);
expectAbsent(
  "apps/web/src/components/settings/settingsSearch.ts",
  [["removed telemetry settings search entry", /id:\s*["']telemetry["']/]],
  "telemetry-policy-copy",
);
expectPresent(
  "apps/web/src/components/settings/settingsSearch.ts",
  /id:\s*["']telemetry-export["']/,
  "telemetry-policy-copy",
  "user OTLP export search entry",
);
expectAbsent(
  "packages/shared/src/otelEnvironment.ts",
  [["dead telemetry status helpers", /resolveTelemetryStatus|isRelayTracingEnabled/]],
  "telemetry-policy-copy",
);
expectPresent(
  "docs/user/telemetry.md",
  /OpenTelemetry/,
  "docs-telemetry",
  "user OTLP export documentation",
);
pass(
  "mobile OTA, crash reports, Axiom tracing defaults, analytics ids and device capabilities are disabled",
);
pass("telemetry documentation matches removed telemetry and preserves OTLP export");

// The release workflow must keep at least five independent audit rounds and gate every
// downstream push/build/publish on the last clean audit SHA.
const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const workflowPath = [
  NodePath.join(scriptDir, "trulyopen-release.yml"),
  NodePath.resolve(root, ".github/workflows/trulyopen-release.yml"),
].find((candidate) => NodeFS.existsSync(candidate));
const roundWorkflowPath = [
  NodePath.join(scriptDir, "trulyopen-audit-round.yml"),
  NodePath.resolve(root, ".github/workflows/trulyopen-audit-round.yml"),
].find((candidate) => NodeFS.existsSync(candidate));
if (!workflowPath || !roundWorkflowPath) {
  fail(
    "audit-workflow",
    "could not locate .github/workflows/trulyopen-release.yml and trulyopen-audit-round.yml",
  );
} else {
  const workflowErrors = validateWorkflowText(
    NodeFS.readFileSync(workflowPath, "utf8"),
    NodeFS.readFileSync(roundWorkflowPath, "utf8"),
  );
  for (const error of workflowErrors) fail("audit-workflow", error);
  const promptErrors = validatePromptDocs({
    auditText: NodeFS.readFileSync(NodePath.join(scriptDir, "AUDIT.md"), "utf8"),
    deText: NodeFS.readFileSync(NodePath.join(scriptDir, "DE-TELEMETRY.md"), "utf8"),
  });
  for (const error of promptErrors) fail("audit-prompts", error);
  if (workflowErrors.length === 0 && promptErrors.length === 0) {
    pass(
      "release workflow enforces 5+ audit rounds, final SHA equality, secret isolation, protected paths and detailed prompts",
    );
  }
}
for (const rel of [
  "AUDIT.md",
  "audit-gate.mjs",
  "verify-workflow.mjs",
  "audit-gate.test.mjs",
  "verify-workflow.test.mjs",
  "scan-telemetry.mjs",
  "package-lifecycle-guard.mjs",
  "README.md",
  "DE-TELEMETRY.md",
]) {
  if (!NodeFS.existsSync(NodePath.join(scriptDir, rel))) {
    fail("audit-assets", `automation file ${rel} is missing`);
  }
}
for (const [rel, patterns] of [
  [
    "DE-TELEMETRY.md",
    [
      ["mandatory audit rounds", /at least 5 independent audit rounds/i],
      ["final audited SHA gate", /SOURCE_SHA/],
      ["audit_rounds input", /audit_rounds/],
      ["sanitized per-dimension diagnostics", /diagnostics\.json/],
    ],
  ],
  [
    "README.md",
    [
      ["audit_rounds input", /audit_rounds/],
      ["5-round gate", /5 independent audit rounds|five independent audit rounds|5 audit rounds/i],
      ["audit report artifact", /trulyopen-audit-report/],
      ["sanitized per-dimension diagnostics", /diagnostics\.json/],
      ["compatible release naming", /vX\.Y\.Z/],
    ],
  ],
  [
    "AUDIT.md",
    [
      ["dimensions A-D", /A — Telemetry and outbound-data regression/],
      ["evidence and retained justification", /justification/],
      ["clean/issues_found status", /issues_found/],
    ],
  ],
]) {
  const text = NodeFS.readFileSync(NodePath.join(scriptDir, rel), "utf8");
  for (const [label, pattern] of patterns) {
    if (!pattern.test(text)) fail("audit-docs", `${rel} is missing ${label}`);
  }
}
if (!failures.some((message) => message.startsWith("[audit-docs]"))) {
  pass("audit workflow, spec, README and report template documentation are present");
}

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
