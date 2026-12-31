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

const scanDirs = [
  "apps/server/src",
  "apps/web/src",
  "apps/desktop/src",
  "apps/mobile/src",
  "apps/mobile-nitro/src",
];
const packagesRoot = abs("packages");
if (NodeFS.existsSync(packagesRoot)) {
  for (const entry of NodeFS.readdirSync(packagesRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && NodeFS.existsSync(abs(`packages/${entry.name}/src`))) {
      scanDirs.push(`packages/${entry.name}/src`);
    }
  }
}
const scanFiles = [
  "apps/server/vite.config.ts",
  "apps/web/vite.config.ts",
  "apps/desktop/vite.config.ts",
  "scripts/lib/public-config.ts",
  "scripts/build-desktop-artifact.ts",
];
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
  "apps/server/src/cloud/relayTracing.test.ts",
  "packages/shared/src/relayTracing.test.ts",
  "packages/shared/src/telemetryId.ts",
  "apps/web/src/lib/runtime.test.ts",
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
expectPresent(
  "packages/shared/src/relayTracing.ts",
  /Layer\.succeed\(\s*RelayClientTracer\s*,\s*Option\.none\(\)\s*\)/,
  "relay-tracing",
  "no-op layer()",
);
expectPresent(
  "packages/shared/src/relayTracing.ts",
  /withRelayClientTracing[\s\S]{0,200}?=>\s*effect/,
  "relay-tracing",
  "identity withRelayClientTracing",
);
expectAbsent(
  "packages/shared/src/relayTracing.ts",
  [
    ["OTLP tracer exporter", /OtlpTracer|OtlpExporter|OtlpSerialization/],
    ["Axiom dataset header", /X-Axiom-Dataset/],
    ["trace upload HTTP", /HttpClientRequest|HttpClientResponse|HttpClient\.(?:execute|get)/],
  ],
  "relay-tracing",
);
expectPresent(
  "apps/server/src/cloud/relayTracing.ts",
  /allowedFor[\s\S]{0,400}?=>\s*false/,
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
for (const rel of [
  "scripts/install.sh",
  "scripts/install.ps1",
  "scripts/npm-launcher/t3.mjs",
  "packaging/aur/scripts/release.sh",
  "packaging/aur/t3code-bin/PKGBUILD",
  "packaging/aur/t3code-nightly-bin/PKGBUILD",
]) {
  expectPresent(rel, /Wjq1024\/t3code/, "fork-update-source", "fork release repository");
  expectAbsent(rel, [["upstream release repository", /pingdotgg\/t3code/]], "fork-update-source");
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
  ],
  "fork-update-source",
);
expectPresent(
  "apps/desktop/src/app/DesktopStartupRecovery.ts",
  /https:\/\/github\.com\/Wjq1024\/t3code\/releases/,
  "fork-update-source",
  "fork recovery release URL",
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
expectAbsent(
  "apps/server/src/cloud/npmRelease.ts",
  [
    ["upstream npm registry", /registry\.npmjs\.org/],
    ["npm CLI lookup", /"view"|npm view/],
    ["upstream npm package metadata", /t3@\$\{/],
  ],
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
expectPresent(
  "scripts/lib/public-config.ts",
  /OTLP_TRACES_/,
  "build-public-config",
  "OTLP tracing env denylist",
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
    ["GitHub publish feed resolution", /resolveGitHubPublishConfig/],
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
  ],
  "mobile-ota-config",
);
expectPresent(
  "apps/mobile/app.config.ts",
  /updates:\s*\{[\s\S]{0,120}?enabled:\s*false/,
  "mobile-ota-config",
  "disabled OTA updates",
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
  /OpenTelemetry/,
  "docs-telemetry",
  "user OTLP export documentation",
);
pass(
  "mobile OTA, crash reports, Axiom tracing defaults, analytics ids and device capabilities are disabled",
);
pass("telemetry documentation matches removed telemetry and preserves OTLP export");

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
