# Relay observability

The relay Alchemy stack (`infra/relay`) still provisions its own operational traces dataset,
scoped ingest tokens and health dashboard for the relay Worker. The trulyopen fork removes
mobile app telemetry forwarding and client relay tracing, so the relay no longer provisions
mobile Axiom datasets or client tracing tokens, and the `/v1/mobile/observe` route is inert
(rate-limited and discarded without forwarding or storing payloads).

Prefer Axiom dashboards and APL queries over tailing the Cloudflare Worker. Scripted queries use account-level `AXIOM_TOKEN` + `AXIOM_ORG_ID` (runtime ingest tokens are write-only). Effect HTTP attributes live under `attributes.http.*`, and relay custom annotations live under `attributes.custom`.

## Alerts

Threshold monitors in [`infra/relay/src/monitoring.ts`](../../infra/relay/src/monitoring.ts) activate when `RELAY_ALERT_NOTIFIER_ID` is set (optional warnings go to `RELAY_WARNING_NOTIFIER_ID`). Monitors count HTTP status codes, not span errors—a 9 s relay timeout returns 504 even without a span error flag, and `/connect` 502s are normal for offline hosts.

- **Links / tunnel recovery failing / Cloudflare 429s:** Check "Link failures by reason" and Cloudflare API status on the relay health dashboard. Sustained 429s indicate Cloudflare API rate limiting or a recovery loop; slow Postgres points at DB/Hyperdrive.
- **Environments unreachable:** Check Cloudflare Tunnel status and recent relay deploys before blaming hosts.
- **Push delivery failing:** Inspect `relay.apns_deliveries.process_signed_job` or `relay.fcm.process` errors—an expired APNs key or FCM service account fails every job.
- **Traffic dropped:** Check `https://relay.t3.codes/health` first.
- **Tunnel cleanup stopped / stalled / deletions failing:** The 1-minute sweep lists expired tunnels and queues their deletion on `RelayTunnelReleaseQueue`; the queue consumer deletes them. Check `relay.managed_endpoint_reaper.sweep` spans (`enqueued`, listing time), `relay.managed_endpoint_reaper.release_batch` spans (`deleted`, `failed`, `rateLimited`), and Cloudflare API errors. Jobs that keep failing land in `RelayTunnelReleaseDeadLetterQueue`. To pause cleanup during an incident, set `RELAY_TUNNEL_CLEANUP_MODE=off` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE=off`, then redeploy the relay (see [Managed tunnel cleanup rollout](./03_release.md#managed-tunnel-cleanup-rollout)); the consumer then drops jobs already queued.
- **Database queries waiting / CPU high / Hyperdrive clients waiting:** The 5-minute cron records primary CPU (from PlanetScale's metrics endpoint) and Hyperdrive pool peaks (from Cloudflare GraphQL Analytics) on `relay.database_health.sample`. Brief bursts of waiting clients are normal, so the Hyperdrive alert pages only when every reading in 15 min shows queueing. Sustained waiting clients with CPU well below 100% means Hyperdrive's origin connection limit in [`db.ts`](../../infra/relay/src/db.ts) is too low. CPU pinned near 100% means the queries are the problem: raising the limit only adds load. Hyperdrive goes directly to Postgres; PlanetScale advises against putting a PgBouncer behind it.
- **Database metrics missing:** The PlanetScale service token in `PLANETSCALE_METRICS_TOKEN_ID` / `PLANETSCALE_METRICS_TOKEN` (org permission `read_metrics_endpoints`) expires after 90 days. Create a new one, update both GitHub secrets, and redeploy. `relay.database_health.planetscale_failed` and `hyperdrive_failed` on the sample span, with a matching warning log, show which source broke.
- **Account deletions failing:** A Clerk account deletion keeps failing. `select * from relay_account_deletions where completed_at is null order by attempts desc` shows which, and the failed `relay.account_deletion.delete_account` span under each `relay.account_deletion.process_pending` sweep names the stage (usually Cloudflare tunnel teardown). The row stays and retries every 5 minutes until it succeeds.

## Mobile telemetry

The trulyopen fork does not accept, forward or store mobile app telemetry. The relay's
`/v1/mobile/observe` endpoint remains only for API compatibility and discards valid requests
without any outbound HTTP call, storage, or span annotation of project identifiers, signal names,
outcomes or payload sizes.
