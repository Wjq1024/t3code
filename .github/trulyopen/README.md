# TrulyOpen release automation

This directory and `.github/workflows/trulyopen-release.yml` implement the fork's automatic
release pipeline:

1. Every two hours (and on manual `workflow_dispatch`), the workflow asks GitHub for the latest
   stable release of `pingdotgg/t3code` (`vX.Y.Z`, excluding nightly/preview prereleases).
2. If `vX.Y.Z-trulyopen` does not exist in this fork yet, a GitHub Actions job checks out the
   upstream release tag and runs an OpenCode agent against `.github/trulyopen/DE-TELEMETRY.md`.
3. The agent removes product analytics/telemetry, client error reporting, relay tracing and
   auto-updates, and updates the i18n catalogs. Deterministic gates in
   `.github/trulyopen/verify.mjs`, package type checks, i18n, knip and formatting must pass; a
   failed verification triggers one automated repair attempt.
4. The verified source is pushed to the `trulyopen` branch, built for Windows (x64/arm64),
   macOS (arm64/x64) and Linux (x64/arm64) via the existing reusable
   `.github/workflows/release-desktop.yml`, and published as a GitHub Release tagged
   `vX.Y.Z-trulyopen` in this fork. The packages are unsigned and auto-updates are disabled.

## Required repository configuration

Set these under **Settings → Secrets and variables → Actions** in the fork:

| Kind     | Name                       | Value                                                                                                                                                                                                                                                                      |
| -------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Variable | `TRULYOPEN_AGENT_PROTOCOL` | `anthropic` (default) for Claude Messages API compatible endpoints, or `openai` for OpenAI Chat Completions compatible endpoints                                                                                                                                           |
| Variable | `TRULYOPEN_AGENT_BASE_URL` | API base URL. Anthropic: `https://api.anthropic.com/v1` (include `/v1`; OpenCode appends `/messages`). For the Alibaba Token Plan endpoint use `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1`. OpenAI-compatible: `https://api.deepseek.com/v1`, etc. |
| Variable | `TRULYOPEN_AGENT_MODEL`    | Model id at that endpoint, for example `deepseek-v4.1-flash-1214` (models.dev metadata supplies its 1M context, 384k output, image input and reasoning effort levels) or `claude-sonnet-4-5`                                                                               |
| Variable | `TRULYOPEN_AGENT_VARIANT`  | Optional Anthropic thinking variant: `off` (disabled), `low`, `high` or `max` (`output_config.effort`). Unset uses the provider default.                                                                                                                                   |
| Secret   | `TRULYOPEN_AGENT_API_KEY`  | API key for that endpoint (sent to OpenCode as `TRULYOPEN_AGENT_API_KEY`)                                                                                                                                                                                                  |

When `TRULYOPEN_AGENT_PROTOCOL` is unset the workflow uses Anthropic's Claude Messages
protocol (`@opencode/ai/providers/anthropic-compatible`). Set it to `openai` to use an
OpenAI-compatible provider instead. For the Anthropic protocol, the base URL must include `/v1`
(for example `https://api.anthropic.com/v1` or a Claude-compatible gateway URL ending in `/v1`).

Enable GitHub Actions for the fork and give `GITHUB_TOKEN` read/write permissions
(**Settings → Actions → General → Workflow permissions → Read and write permissions**). A
manual dispatch can override the model per run.

## Manual runs

- **Normal auto run:** do nothing; wait for the schedule, or dispatch with default inputs.
- **First build of the locally prepared `trulyopen` branch (no agent):** dispatch with
  `skip_agent: true`, `source_ref: trulyopen`, `upstream_tag: vX.Y.Z` (the tag the branch is
  based on), optionally `force: true`.
- **Re-run the agent for a tag / replace a release:** dispatch with `force: true`.

## Notes

- Forked public repositories have scheduled workflows disabled by default. Enable the
  `TrulyOpen release` workflow once under the **Actions** tab. GitHub also disables scheduled
  workflows after 60 days without repository activity; each release publishes a release and
  pushes a branch, which keeps the repository active, but re-enable the workflow if it ever
  stops on inactivity.
- The upstream tag is built with `release_channel: preview` to skip upstream signing
  requirements; macOS and Windows installers are therefore unsigned. Auto-updates are disabled
  in the de-telemetry patch so these builds never follow an update feed.
- T3 Connect / relay login is kept working by reading the public Clerk/relay identifiers from the
  upstream `.env.example` at build time.
