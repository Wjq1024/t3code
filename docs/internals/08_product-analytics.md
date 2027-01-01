# Product analytics

This trulyopen fork removes T3 Code's product analytics, automatic error reporting, relay
tracing and mobile crash reporting from the shipped product.

- `apps/server/src/telemetry/AnalyticsService.ts` keeps the service shape callers compile
  against, but it is permanently off: `status` reports `effectiveTier: "off"` and
  `configuredTier: "off"`, `record` and `recordError` return `false`, and `setTier` fails with
  `TelemetryLockedError`.
- There is no ingest host, HTTP client, event queue, startup heartbeat, anonymous install ID
  file, owner tracking or telemetry UI. Upgraded installs may retain legacy local telemetry
  identifiers until cleared; the fork does not read or send them.
- Agent feedback stays local on the machine running the server. The feedback UI and card only
  show and store reports locally; no upload transport is wired.
- Relay routing for T3 Connect remains, but relay tracing and mobile telemetry forwarding are
  removed.
- User-configured OpenTelemetry export, local logs, local resource monitoring and local
  diagnostics remain available. See [Privacy and diagnostics](../user/telemetry.md).
