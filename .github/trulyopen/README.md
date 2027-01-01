# TrulyOpen release automation

This directory and `.github/workflows/trulyopen-release.yml` implement the fork's automatic
release pipeline:

1. On manual `workflow_dispatch` (or a workflow dispatched by an external scheduler), the
   workflow asks GitHub for the latest stable release of `pingdotgg/t3code` (`vX.Y.Z`, excluding
   nightly/preview prereleases).
2. If `vX.Y.Z` does not exist in this fork yet, a GitHub Actions job checks out the upstream
   release tag and runs an OpenCode agent against `.github/trulyopen/DE-TELEMETRY.md` (or checks
   out a previously generated `trulyopen` commit / `source_ref`; the independent audit rounds still
   run on it).
3. The initial agent removes product analytics/telemetry, client error reporting, relay tracing and
   auto-updates, and updates the i18n catalogs. Deterministic gates in
   `.github/trulyopen/verify.mjs`, package type checks, i18n, knip, formatting and focused tests
   (`.github/trulyopen/verify-repo.sh`) must pass; a failed verification triggers one automated
   repair attempt. The agent job has `contents: read`, strips project OpenCode/instructions files,
   uses a captured trusted toolchain/PATH for secret-bearing steps, and enforces an exact
   protected-path allowlist after a null-safe, no-rename diff check.
4. **At least 5 independent audit rounds** follow by default (`audit_rounds` defaults to `5`,
   accepted 5-10; the workflow also runs up to 5 extra rounds, capped at 15 total, until a clean
   round). Each round starts on the current candidate with a clean tree and launches fresh
   OpenCode sessions in parallel for four independent review dimensions—A telemetry/outbound
   regression, B backdoors/supply chain, C Actions security/correctness, and D gates/docs
   consistency—using the fixed prompt in `.github/trulyopen/AUDIT.md`. Findings need evidence and
   are classified as real, fixed, or retained (with justification). Any real finding is repaired
   within the protected allowlist, verified with the full `verify-repo.sh` + focused tests +
   `vp run check:changed base --compact`, committed as a new candidate, and the next round starts
   from that new SHA. Every round must pass verification; failed repair, invalid reports,
   timeouts, or unexplained differences block the run. Round 5 findings automatically continue
   into rounds 6+ until a complete round is clean on the final candidate. Sanitized reports
   (candidate SHA, round, findings, repair summary, retained justifications; never API keys,
   tokens, environment dumps, or raw logs) are uploaded as the `trulyopen-audit-report` artifact.
   Each round also writes sanitized `round-N/diagnostics.json` with per-dimension A/B/C/D
   start/end times, duration, exit code, timeout flag and short error category; this file is
   generated before failing an audit step, so the always-uploaded artifact contains safe failure
   diagnostics even when a subagent times out or crashes. Environment-variable assignment lines
   in report analysis/evidence text are scrubbed to `[REDACTED_ENV]` before validation, while
   actual tokens, API keys, private keys and Bearer credentials reject the report fail-closed.
   Before upload, `audit-gate.mjs prune` removes every file outside the explicit report allowlist
   (round reports, summaries, repair summary, diagnostics, index) and rejects/removes symlinks.
5. The final audit gate requires at least 5 successful rounds, a clean last round, and
   `audit_sha == SOURCE_SHA`; any commit after the last audit invalidates it. A separate
   `verify_candidate` job then re-runs the full verification suite on a clean checkout in a fresh
   runner (no secrets) and re-checks the audit/SHA gate. Only after that passes does `push_source`
   push the verified commit from a clean repository with no hooks and an askpass credential
   helper. Builds then produce Windows (x64/arm64), macOS (arm64/x64) and Linux (x64/arm64)
   desktop artifacts plus CLI archives via `.github/workflows/release-desktop.yml`.
6. `publish` stages the same integrity-checked automation files, re-checks the final audit gate,
   validates the exact expected asset set, scans extracted CLI archives with the precise
   `scan-telemetry.mjs` scanner (candidate-owned outputs are checked for all patterns including
   PostHog; third-party `node_modules` files are checked for T3-specific endpoints/identifiers but
   not generic PostHog literals such as the pinned `@cursor/sdk` domain allowlist), verifies
   `SHA256SUMS` and uploaded asset size/digest/state, explicitly creates/retargets the `vX.Y.Z`
   tag at the verified source before creating the draft (drafts do not create git tags), stages
   `force` replacements under a temporary draft tag before deleting the old release, and verifies
   the final tag/release. Reusing the upstream tag keeps built-in CLI, server and SSH
   update/download URLs (`/releases/download/vX.Y.Z/...`) resolving to this fork's telemetry-free
   archives.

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

- **Normal run:** dispatch the workflow with default inputs (`audit_rounds: "5"`).
- **Raise the number of independent audit rounds:** dispatch with `audit_rounds: "6"`…`"10"`
  (values below 5 are rejected; default 5). Extra rounds still run automatically if the last
  required round finds real issues.
- **First build of the locally prepared `trulyopen` branch (skip initial agent):** dispatch with
  `skip_agent: true`, `source_ref: trulyopen`, `upstream_tag: vX.Y.Z` (the tag the branch is
  based on). The workflow checks that the ref descends from the upstream tag and still runs all
  independent audit rounds, final SHA gate, and clean verification before building.
- **Re-run the agent for a tag / replace a release:** dispatch with `force: true` (the audit loop
  still runs in full before anything is pushed, built or published).

## Failure handling

If the initial agent, any audit round, report validation, repair, per-round verification, the
final SHA gate, clean verification or any build fails, `notify_failure` opens (or comments on) an
issue titled `trulyopen release failed: vX.Y.Z` (or `resolve` if resolution fails). Nothing is
built or published on failure; scheduled runs skip that tag only when an open issue is authored
by `github-actions[bot]` (or the repository owner) and carries the workflow run marker/body used
by `notify_failure`, preventing public title spoofing from suppressing automatic releases. Fix
the problem, close the issue, and dispatch manually (`force: true` if a published release already
exists). A leftover draft release from a partial publish is
deleted by `notify_failure` and replaced automatically on the next attempt; a `force`
replacement uploads and verifies its staged draft before deleting the old published release. A successful publish closes
the matching issue. The sanitized `trulyopen-audit-report` artifact is uploaded even for failed
runs so the failing round's safe report or `diagnostics.json` summary can be inspected without
exposing secrets or raw logs.

## Notes

- The workflow intentionally declares only `workflow_dispatch` (no `schedule` trigger): GitHub
  disables scheduled workflows on forked public repositories by default and has also disabled
  fork workflows whose files keep a `schedule` trigger shortly after they are enabled, which
  interrupts long release runs. Trigger it from an external scheduler with the REST dispatch API
  or from the **Actions** tab; keep the `TrulyOpen release` workflow enabled there.
- Release naming stays compatible: the published Git tag is `vX.Y.Z` (for example `v0.1.18`)
  and the release title is `T3 Code X.Y.Z (trulyopen)`; it is intentionally not renamed to
  `vX.Y.Z-trulyopen`, because built-in CLI/server version discovery, update URLs and install
  scripts resolve assets by the upstream-compatible `vX.Y.Z` tag.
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
- Security boundary: only the controlled `prepare` agent/audit/repair/preflight steps receive
  `TRULYOPEN_AGENT_API_KEY`; every verification step and repair verification run with no secret,
  and agent raw logs/report inputs are never uploaded as artifacts (only sanitized round reports
  are uploaded). Agent processes run under `env -i` with fresh per-invocation HOME/config
  directories so sessions are independent and do not inherit GitHub output/environment files.
  Automation files (including `scan-telemetry.mjs`) plus the generated provider config are
  integrity-hashed after configure and checked before/after agent and verification steps.
  Verification steps unset `GITHUB_ENV`/`GITHUB_PATH`/`GITHUB_OUTPUT`/`GITHUB_STEP_SUMMARY`
  before running candidate code; `verify_candidate` captures a trusted toolchain before installing
  dependencies, clears `BASH_ENV`/`NODE_OPTIONS`/`LD_PRELOAD` for install and clean verification,
  and uses the captured PATH for the final no-secret verification. Each round and the initial
  candidate guard enforce the protected-path allowlist with null-safe `--no-renames` diffing,
  strict ancestry/linearity/commit-count checks for skip_agent/reuse refs, and hidden-index-flag
  checks including uppercase `S` skip-worktree (allowing only known sparse-excluded config
  paths). Protected paths include `.pnpmfile.cjs`, `pnpmfile.cjs` and `.npmrc` in addition to
  `.github/**`, `.env.example`, root package/lock/workspace files, config/instruction files and
  non-allowlisted scripts. Commit hooks are disabled and history changes are rejected. Repair
  summaries record a file count and fixed-finding summaries rather than untrusted file names.
  Nested workspace `package.json` files cannot add or modify npm/pnpm lifecycle scripts:
  `package-lifecycle-guard.mjs` validates every candidate stage/commit and fails closed before
  dependency installation. Dependency installs in prepare/verify_candidate/build_bundle run with
  `vp install --frozen-lockfile`, cleared `GITHUB_ENV`/`GITHUB_PATH`/`GITHUB_OUTPUT`/
  `GITHUB_STEP_SUMMARY`, `BASH_ENV`/`NODE_OPTIONS`/`LD_PRELOAD` and the captured trusted PATH;
  `automation_hash` is recorded before candidate dependency installation. Desktop jobs overlay the
  hardened setup action from the workflow commit for their install and restore it afterwards.
  Before upload, `audit-gate.mjs prune` requires the initialized loop state (and pending-round
  marker written before each audit), removes non-allowlisted files/symlinks, validates exact
  report/diagnostics/repair-summary/index schemas and cryptographic SHA/round linkage, and rewrites
  canonical sanitized report JSON/markdown and summary files, failing closed on any inconsistency.
  The same gate strips ANSI/control sequences before credential matching/redaction and rejects
  control characters in reports. Report directories are cleared before integrity checks. Chromium
  headless shell is cached and installed for browser tests before `check:changed` runs. The fresh
  `verify_candidate` job and clean `push_source` job run no untrusted agent code; push credentials
  use an askpass helper and never appear in URLs/argv/logs. Build jobs receive no signing secrets
  (`release-desktop.yml` is called without `secrets:`), and the fork CLI build uses
  `inputs.release_channel` directly so preview releases never embed the dev telemetry channel.
  Audit subagents run under `env -i` with baseline `SHELL=/bin/bash`, `USER`, `LOGNAME`, `TERM`,
  `TMPDIR` and `LANG`, their fresh HOME/config directories, and only the controlled model API
  key—never `GITHUB_*`, `OPENCODE_CONFIG*` or GitHub tokens. The generated OpenCode config
  denies the interactive `question` tool and network `websearch`/`webfetch` tools so unattended
  runs cannot stall on input forms (for example an unconfigured Web Search provider choice) or
  send repository data to arbitrary URLs. Prompt documents (`AUDIT.md`,
  `DE-TELEMETRY.md`) and every inline initial/repair prompt are intentionally detailed and locked
  by static tests. Timeouts: 5400 s (90 min) per audit subagent inside a 100-minute audit step;
  7200 s (120 min) per repair subagent inside a 130-minute repair step; initial agent/repair also
  7200 s/130 min; 60 min per round verification and for final clean verification; 15 min per
  round commit; 10 min for validate/finalize/final-gate/prune; `prepare` remains at GitHub's
  hard 360-minute (6 h) job cap. The loop stays in the single `prepare` job (no job split) so
  state, reports, candidate bundle and secret isolation remain in one runner; observed clean
  audits take roughly 7–17 minutes each, so five rounds normally fit the 6-hour cap. Any step or
  the whole job exceeding its cap fails closed and blocks push/build/publish—no gate is skipped
  and the run must be dispatched again after addressing the cause. At most 15 rounds total
  (5-10 target plus extra rounds) and one repair pass per round bound execution.
