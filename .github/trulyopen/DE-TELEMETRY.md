# trulyopen de-telemetry task

You are working in a clean checkout of an official stable T3 Code release (`pingdotgg/t3code`,
tag `vX.Y.Z`). The fork keeps T3 Code's features but removes telemetry, outbound diagnostics and
auto-updates from the shipped web/server/desktop product. Apply the changes below to this
checkout. The workflow commits and builds your result; do not commit, push, or edit git history.

Dependencies are already installed (`node_modules` exists, `./node_modules/.bin/vp` works). The
task is complete only when every gate in "Verification" passes.

## Required outcomes

### 1. Product analytics, error reports and feedback transport are gone

Shipped server/web/desktop code must not contain any product analytics, automatic error report,
feedback upload or relay tracing transport, and must not persist a telemetry anonymous id.

Reference approach that satisfies the gates:

- `apps/server/src/telemetry/AnalyticsService.ts`: replace the real service with an inert
  implementation that keeps the `Context.Service` shape callers compile against:
  - `status` returns a constant `ServerTelemetryStatus` with `effectiveTier: "off"` and
    `configuredTier: "off"` (for example `lockedBy: "environment"`, `lockDetail: "trulyopen"`).
  - `statusChanges` is `Stream.empty`.
  - `record` / `recordError` return `Effect.succeed(false)` (wrapped with `Effect.fn(...)` to
    satisfy the Effect lint rules).
  - `setTier` fails with `new TelemetryLockedError({ lockedBy: "environment", lockDetail: "trulyopen", effectiveTier: "off" })`.
  - `flush`, `recordOwners`, `watchOwners` are no-ops.
  - Keep exported types (`AnalyticsErrorReport`, `TelemetryOwner`) used by callers; remove all
    config, HTTP client, buffering, retry and identity-file code. Never reference an ingest host.
- Delete transport-only modules and their tests:
  - `apps/server/src/telemetry/Identify.ts` (anonymous-id file and owner reads)
  - `apps/server/src/telemetry/HealthTelemetry.ts` (+ `.test.ts`)
  - `apps/server/src/telemetry/DelegatedTaskAnalytics.ts`
  - `apps/server/src/telemetry/FeatureUsage.ts`
  - `apps/server/src/telemetry/AnalyticsService.test.ts`
- `apps/server/src/server.ts`: remove layers/imports for `DelegatedTaskAnalytics`,
  `HealthTelemetry`, and `ProviderUsageAnalytics.layer` (its `Context.Reference` has a no-op
  default, so callers keep compiling). Keep `AnalyticsService.layer` (the inert service).
- `apps/server/src/serverRuntimeStartup.ts`: remove the startup heartbeat analytics block
  (`recordStartupHeartbeat`), `fullStartupProperties`, `HealthTelemetry`/`Identify` usage and
  their now-unused imports. Keep `const updateOutcome = yield* launcher.prepareTrial(...)`.
- `apps/server/src/ws.ts`: remove client analytics query parsing (`readClientAnalyticsProps`,
  `readClientOwners`), feature-usage tracking, owner watching and `analytics.record(...)` calls
  from command/thread dispatch. Keep the telemetry status RPC and client error RPC wired to the
  inert service (or return safely), and pass `surface: undefined` to
  `RpcInstrumentation.makeRpcInstrumentationLayer`.
- `apps/server/src/config.ts` and `apps/server/testkit/ProviderReplayHarness.ts`: remove
  `anonymousIdPath` and its directory setup.
- `apps/server/src/telemetry/AnalyticsService.ts` is allowed to keep event helper files
  (`eventProjection.ts`, `toolNames.ts`, `ProviderDimensions.ts`, `ProviderUsageAnalytics.ts`)
  only if needed to compile. Never call a network client from them.

### 2. Telemetry UI and web client collection are removed

- Delete:
  - `apps/web/src/components/settings/TelemetrySettings.tsx`
  - `apps/web/src/lib/telemetryFleet.ts` and `apps/web/src/lib/telemetryFleet.logic.ts` (+ tests)
  - `apps/web/src/lib/clientErrorReporting.ts` (+ test)
  - `apps/web/src/lib/runtime.test.ts` if it only tests relay telemetry policy
- `apps/web/src/appInit.tsx`: remove `startTelemetry`, `startClientErrorReporting`,
  `setServerRelayTelemetry`, the `primaryRelayTracingAllowedAtom` subscription and imports.
- Remove `reportClientError` wiring from `apps/web/src/components/RenderErrorBoundary.tsx` and
  `apps/web/src/routes/__root.tsx`.
- `apps/web/src/components/settings/SettingsPanels.tsx`: remove the `Privacy & telemetry`
  section and `TelemetrySettings` import; simplify the legal row copy to `How we handle your
  data.` (keep translations updated, see below).
- `apps/web/src/components/settings/settingsSearch.ts`: remove the `telemetry` search entry
  (keep the user-configured OTel export entry).
- `apps/web/src/components/onboarding/WelcomePage.tsx`: remove `TelemetryNotice` and its
  telemetry copy/imports.
- `apps/web/src/state/server.ts`: remove `primaryRelayTracingSessionAtom` and
  `primaryRelayTracingAllowedAtom`; update `apps/web/src/state/server.test.ts` accordingly.
- `apps/web/src/connection/platform.ts`: remove the analytics device capability, the
  `t3code:analytics-device-id` localStorage id and `AnalyticsDevice` context wiring.
- `apps/web/src/cloud/publicConfig.ts`: keep Clerk/relay URL resolution, `hasCloudPublicConfig`
  and `resolveRelayClerkTokenOptions`; remove relay-tracing config/consent and client telemetry
  tier/labs readers.
- `apps/web/src/lib/runtime.ts`: do not mount a relay tracing layer.
- `packages/client-runtime/src/authorization/remote.ts`: `appendClientAnalyticsParams` becomes
  a no-op and `currentClientAnalyticsParams` only strips the known analytics query parameters
  (`clientSurface`, `clientAppVersion`, `clientDeviceType`, `clientOs`, `clientWebDeployment`,
  `clientBrowser`, `clientOsMajorVersion`, `clientDeviceModel`, `connectionMethod`,
  `clientLabs`, `clientOwner`, `clientDevice`). Remove analytics capability/telemetryId usage.
  Update `remote.test.ts` to expect no client analytics parameters and no analytics id reads.
- Agent feedback stays entirely local: do not wire any delivery transport. Leave feedback
  records local (the inert analytics service returns `false`).

### 3. Relay tracing is removed

- `packages/shared/src/relayTracing.ts`: keep the exported types and helper names
  (`RelayClientTracer`, `withRelayClientTracing`, `withLocalTracing`, `makeConsent`, `layer`)
  but make them inert: no `OtlpTracer`/`OtlpExporter`/`OtlpSerialization`, no `X-Axiom-Dataset`
  header, no HTTP client calls. `withRelayClientTracing`/`withLocalTracing` return the effect
  unchanged; `makeConsent` reports no allowed interval; `layer` returns
  `Layer.succeed(RelayClientTracer, Option.none())`.
- `apps/server/src/cloud/relayTracing.ts`: `allowedFor` always returns `false`; exports
  `layerHeadlessRelayClient = Layer.empty` and `layerServerRelayBroker = Layer.empty`.
- `apps/server/src/cloud/publicConfig.ts`: remove `resolveRelayClientTracingConfig`, the
  build-time tracing defines and `isRelayTracingEnabled` import.
- `apps/server/vite.config.ts` and `apps/web/vite.config.ts`: remove the relay tracing
  `__T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES__*` / `VITE_RELAY_OTLP_TRACES_*` defines and
  constants. Remove the `vite-env.d.ts` declarations.
- `apps/desktop/src/ipc/methods/window.ts`: `installRelayTelemetryEnabled` always registers a
  handler returning `Effect.succeed(false)`; remove `isRelayTracingEnabled`, policy and shell
  environment reads. Update `window.test.ts` accordingly.
- Delete `apps/server/src/cloud/relayTracing.test.ts` and
  `packages/shared/src/relayTracing.test.ts`.

### 4. Auto-updates are hard-disabled

- `apps/desktop/src/app/DesktopConfig.ts`: set
  `disableAutoUpdate: Config.succeed(true)` (keep `mockUpdates` behavior). Packaged fork builds
  are unsigned and must never poll or apply an updater feed. Do not change any other config
  field.

### 5. Keep these working (do not remove)

- T3 Connect / relay auth, Clerk public config, relay URL, mobile pairing and remote features.
- User-configured OTLP export (Settings → Maintenance → Diagnostics) and local tracing.
- Local resource monitor/telemetry, local logs, local feedback storage, MCP, providers, agents.
- Existing public exports other packages and tests import, except where the removed telemetry
  code above is the only consumer (knip must pass).

### 6. Translations and formatting

User-facing copy removals must update the web catalogs. Do not leave stale keys. If you add or
change English copy, update every locale:

```bash
cd apps/web
../../node_modules/.bin/vp run i18n:generate
../../node_modules/.bin/vp fmt src/i18n/translations
```

Then translate any new/changed keys in every `apps/web/src/i18n/translations/*.json` file.
Do not use `vp fmt` on the whole repo; only format the files you changed (or let the workflow's
format check tell you which files need it).

### 7. Hard constraints

- Never edit `.github/trulyopen/**`, `.github/workflows/**` or `.repos/**`.
- Never add network calls, analytics endpoints, publish config, or weaken verification.
- Keep the diff scoped to the items above; do not reformat unrelated files or rewrite docs.
- Do not modify `.github/trulyopen/verify.mjs`, the workflow files, or the agent configuration.
- If upstream has moved or renamed a file, find the equivalent implementation by searching for
  the symbols/strings in the gates and preserve the required outcome.

## Verification (required before finishing)

Run all of these from the repository root and fix every failure:

```bash
node "$TRULYOPEN_VERIFY_SCRIPT" --root .
./node_modules/.bin/vp run check apps/server/src apps/web/src apps/desktop/src packages/shared/src packages/client-runtime/src packages/contracts/src
node scripts/i18n-check.ts apps/web
node scripts/knip-check.ts
./node_modules/.bin/vp fmt --check
```

If a check reports formatting, run `./node_modules/.bin/vp fmt <files-it-listed>` and re-run.
If `i18n-check` reports drift, run `i18n:generate` in `apps/web`, format the catalogs and
translate new keys. If `knip` finds unused exports left by the removals, delete the dead
exports/tests rather than re-exporting them. Never modify verification scripts or checks to
make them pass.
