# TrulyOpen release automation

This directory and `.github/workflows/trulyopen-release.yml` implement the fork's automatic
release pipeline:

1. Every two hours (and on manual `workflow_dispatch`), the workflow asks GitHub for the latest
   stable release of `pingdotgg/t3code` (`vX.Y.Z`, excluding nightly/preview prereleases).
2. If `vX.Y.Z` does not exist in this fork yet, a GitHub Actions job checks out the upstream
   release tag and runs an OpenCode agent against `.github/trulyopen/DE-TELEMETRY.md` (or reuses
   a previously verified `trulyopen` commit for the same tag).
3. The agent removes product analytics/telemetry, client error reporting, relay tracing and
   auto-updates, and updates the i18n catalogs. Deterministic gates in
   `.github/trulyopen/verify.mjs`, package type checks, i18n, knip, formatting and focused tests
   (`.github/trulyopen/verify-repo.sh`) must pass; a failed verification triggers one automated
   repair attempt. The agent job has `contents: read`, strips project OpenCode/instructions files,
   uses a captured trusted toolchain/PATH for secret-bearing steps, and enforces an exact
   protected-path allowlist after a null-safe, no-rename diff check.
4. A separate `verify_candidate` job re-runs the full verification suite on a clean checkout in a
   fresh runner (no secrets) for the committed candidate. Only after that passes does
   `push_source` push the verified commit from a clean repository with no hooks and an askpass
   credential helper. Builds then produce Windows (x64/arm64), macOS (arm64/x64) and Linux
   (x64/arm64) desktop artifacts plus CLI archives via `.github/workflows/release-desktop.yml`.
5. `publish` validates the exact expected asset set, scans extracted CLI archives for forbidden
   telemetry strings, verifies `SHA256SUMS` and uploaded asset size/digest/state, explicitly
   creates/retargets the `vX.Y.Z` tag at the verified source before creating the draft (drafts do
   not create git tags), stages `force` replacements under a temporary draft tag before deleting
   the old release, and verifies the final tag/release. Reusing the upstream tag keeps built-in
   CLI, server and SSH update/download URLs (`/releases/download/vX.Y.Z/...`) resolving to this
   fork's telemetry-free archives.

## Required repository configuration

Set these under **Settings → Secrets and variables → Actions** in the fork:

| Kind     | Name                       | Value                                                                                                                                                                                                                                                                      |
| -------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Variable | `TRULYOPEN_AGENT_PROTOCOL` | `anthropic` (default) for Claude Messages API compatible endpoints, or `openai` for OpenAI Chat Completions compatible endpoints                                                                                                                                           |
| Variable | `TRULYOPEN_AGENT_BASE_URL` | API base URL. Anthropic: `https://api.anthropic.com/v1` (include `/v1`; OpenCode appends `/messages`). For the Alibaba Token Plan endpoint use `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1`. OpenAI-compatible: `https://api.deepseek.com/v1`, etc. |
| Variable | `TRULYOPEN_AGENT_MODEL`    | Model id at that endpoint, for example `deepseek-v4.1-flash-1214` or `claude-sonnet-4-5`                                                                                                                                                                                   |
| Variable | `TRULYOPEN_AGENT_VARIANT`  | Optional Anthropic thinking variant: `off` (disabled), `low`, `high` or `max` (`output_config.effort`). Unset uses the provider default.                                                                                                                                   |
| Secret   | `TRULYOPEN_AGENT_API_KEY`  | API key for that endpoint (sent to OpenCode as `TRULYOPEN_AGENT_API_KEY`)                                                                                                                                                                                                  |

When `TRULYOPEN_AGENT_PROTOCOL` is unset the workflow uses Anthropic's Claude Messages
protocol (`@opencode/ai/providers/anthropic-compatible`). Set it to `openai` to use an
OpenAI-compatible provider instead. For the Anthropic protocol the base URL must end with `/v1`
(for example `https://api.anthropic.com/v1` or a Claude-compatible gateway URL ending in `/v1`).

For `deepseek-v4.1-flash-1214` the workflow embeds metadata from `anomalyco/models.dev`
(1M context, 384k output, text+image input, temperature, reasoning effort `low|high|max` and an
`off` toggle). Other models get generic 200k/32k defaults. The thinking variants send Anthropic
Messages `thinking` + `output_config.effort` fields; verify they are accepted before changing to
a different gateway or model.

Enable GitHub Actions for the fork and give `GITHUB_TOKEN` read/write permissions
(**Settings → Actions → General → Workflow permissions → Read and write permissions**). A
manual dispatch can override the model/variant per run. Keep the fork **public**: the build
jobs fetch source and release assets without credentials.

## Manual runs

- **Normal auto run:** do nothing; wait for the schedule, or dispatch with default inputs.
- **First build of the locally prepared `trulyopen` branch (no agent):** dispatch with
  `skip_agent: true`, `source_ref: trulyopen`, `upstream_tag: vX.Y.Z` (the tag the branch is
  based on). The workflow checks that the ref descends from the upstream tag and runs the full
  verification suite before building.
- **Re-run the agent for a tag / replace a release:** dispatch with `force: true`.

## Failure handling

If the agent, verification or any build fails, `notify_failure` opens (or comments on) an issue
titled `trulyopen release failed: vX.Y.Z` (or `resolve` if resolution fails). Scheduled runs skip
that tag while the issue is open to avoid repeated agent/API spend; fix the problem, close the
issue, and dispatch manually (`force: true` if a published release already exists). A leftover
draft release from a partial publish is deleted and replaced automatically on the next attempt;
a `force` replacement uploads and verifies its staged draft before deleting the old published
release. A successful publish closes the matching issue.

## Notes

- Forked public repositories have scheduled workflows disabled by default. Enable the
  `TrulyOpen release` workflow once under the **Actions** tab. GitHub also disables scheduled
  workflows after 60 days without repository activity; each release publishes a release and
  pushes a branch, which keeps the repository active, but re-enable the workflow if it ever
  stops on inactivity.
- The upstream tag is built with `release_channel: preview` to skip upstream signing
  requirements; macOS and Windows installers are therefore unsigned and carry no updater feed.
  Desktop auto-updates are hard-disabled in production (only the explicit local
  `T3CODE_DESKTOP_MOCK_UPDATES` test harness exception can enable the mock server);
  CLI/server/SSH updates and installers resolve from this fork's `vX.Y.Z` releases via
  `CLI_RELEASE_REPOSITORY = "Wjq1024/t3code"`. Before publishing, the workflow explicitly creates
  or retargets the fork's `vX.Y.Z` tag to the verified source commit (fork clones inherit
  upstream tags).
- T3 Connect / relay login is kept working by reading the public Clerk/relay identifiers from the
  upstream `.env.example` at build time.
- Update version discovery (`server.getNpmRelease` / “Update everything” / track switching)
  reads the fork's GitHub Releases index instead of the upstream npm `t3` package. The fork
  publishes stable release versions only: `databaseMigration` metadata is intentionally not
  returned, nightly lookups return nothing, and cross-track (Stable↔Nightly) switches are
  conservatively blocked; same-track server updates still work. The RPC and
  `npmReleaseLookup` capability names are kept for wire compatibility.
- Security boundary: only the `prepare` agent steps receive `TRULYOPEN_AGENT_API_KEY`; verification
  and repair verification run with no secret, and agent logs are not uploaded as artifacts. The
  fresh `verify_candidate` job and clean `push_source` job run no untrusted agent code. Build jobs
  receive no signing secrets (`release-desktop.yml` is called without `secrets:`).
