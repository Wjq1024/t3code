# Privacy and diagnostics

This trulyopen build removes T3 Code's product telemetry. It sends no product analytics, automatic error reports, relay connection traces or mobile crash reports, and it does not create or persist an anonymous install ID. If you used an earlier upstream build, legacy local analytics identifiers may remain in local browser or app storage until you clear them; this fork does not read or send them. **Settings → General → Privacy & telemetry** is gone, and the server's telemetry service is permanently off.

The upstream hosted web app at `app.t3.codes` is a separate upstream deployment that retains upstream telemetry and is not a fork build. Use the fork's local web app or self-host the web build instead.

T3's own agent feedback records and the feedback report card stay on your machine and are never uploaded by this fork. The Codex provider's `/feedback` slash command is a separate provider feature: when you explicitly invoke it, Codex sends that thread and its logs to OpenAI. Agent activity publishing for mobile notifications is a separate feature you control under **Settings → Sharing & access → Publish agent activity**.

## Local diagnostics

Local logs, the resource monitor and process diagnostics remain available under **Settings → Maintenance → Diagnostics**. They stay on your machine unless you configure your own OpenTelemetry receiver below.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is opt-in and has no default endpoint.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`T3CODE_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
