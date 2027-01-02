# TrulyOpen release automation

This directory, `.github/workflows/trulyopen-release.yml` and the reusable
`.github/workflows/trulyopen-audit-round.yml` implement the fork's automatic release pipeline:

1. On manual `workflow_dispatch` (or a workflow dispatched by an external scheduler), the
   workflow asks GitHub for the latest stable release of `pingdotgg/t3code` (`vX.Y.Z`, excluding
   nightly/preview prereleases). Operators may also pass an explicit `upstream_tag`, including a
   one-off nightly tag such as `v0.1.19-nightly.20270102.7171`; nightly runs go through the same
   de-telemetry, audit, verification and build gates and publish as a GitHub prerelease with
   `make_latest=false`, so they never move the fork's latest stable release. The scheduler
   automatically selects stable releases only.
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
   round or the configured maximum is reached). The loop is split into independent GitHub
   Actions jobs: `prepare` packages the initial candidate and `trulyopen-state-after-round-0`
   artifact, then `audit_round_1` through `audit_round_15` each call the reusable
   `.github/workflows/trulyopen-audit-round.yml` workflow, and `finalize_audit` gates the
   release. A failed chain can be resumed with `resume_run_id` (see below) through the `resume`
   job and `audit_context` normalization job; resume skips `prepare` and rounds 1 through K. Each RoundJob runs on a fresh runner with
   only `actions: read`, `contents: read` and the explicitly mapped
   `TRULYOPEN_AGENT_API_KEY` secret. A RoundJob downloads the previous
   `trulyopen-state-after-round-(N-1)` artifact (`loop-state.json`, `candidate.bundle`,
   cumulative sanitized `audit-report/`, `metadata.json`), validates its shape, symlinks,
   automation hashes, metadata and report history, checks out the candidate bundle, and
   revalidates HEAD, ancestry, linear history, commit count 1-20, protected paths, lifecycle
   scripts, hidden index flags and a clean tree before running anything. It starts with a clean
   tree and launches fresh OpenCode sessions in parallel for four independent review
   dimensions—A telemetry/outbound regression, B backdoors/supply chain, C Actions
   security/correctness, and D gates/docs consistency—using the fixed prompt in
   `.github/trulyopen/AUDIT.md`. Findings need evidence and are classified as real, fixed, or
   retained (with justification). Any real finding is repaired within the protected allowlist,
   verified with the full `verify-repo.sh` + focused tests + `vp run check:changed base
   --compact`, and committed as a new candidate. Every RoundJob verifies the candidate,
   clean-round or repaired, in a no-secret clean environment before recording state. A clean
   round on the final candidate stops the chain (`continue=false`); findings automatically
   continue to the next RoundJob until the target/max policy is met. Reaching the configured
   maximum with real findings after complete repair/verification/commit/state recording is a
   terminal `exhausted` state (`audit_status=exhausted`, `exhausted=true`, `passed=false`,
   `release_eligible=true`, `clean_round=null`, `clean_sha=null`) and is releasable without
   pretending a clean audit occurred; report, verification, infrastructure, or incomplete-state
   failures still fail closed and are never converted to `exhausted`. State records
   `exhausted`, `audit_status` (`in_progress|clean|exhausted`), `release_eligible` and
   `resumes[]`, while metadata records the same terminal fields plus `resume_run_id` and
   `resume_from_round`; historical clean/pass metadata remains accepted. Each RoundJob uploads a
   unique cumulative state artifact `trulyopen-state-after-round-N` and a per-round sanitized
   report artifact `trulyopen-audit-report-round-N`; sanitized reports contain candidate SHA,
   round, findings, repair summary, retained justifications and status (never API keys, tokens,
   environment dumps, or raw logs). Each round writes sanitized `round-N/diagnostics.json` with
   per-dimension A/B/C/D start/end times, duration, exit code, timeout flag and short error
   category before failing, and failed RoundJobs always upload a sanitized
   `trulyopen-failure-diagnostics-round-N` artifact (status, diagnostics, sanitized error
   summary and loop state; never raw logs or secrets). Environment-variable assignment lines in
   report analysis/evidence text are scrubbed to `[REDACTED_ENV]` before validation, while
   actual tokens, API keys, private keys and Bearer credentials reject the report fail-closed.
   Before upload, `audit-gate.mjs prune` validates every allowlisted report/summary/repair/
   diagnostic/index file against the loop state, rejects symlinks and extra/missing/forged
   files, and rewrites canonical sanitized content.
5. `finalize_audit` downloads every state and per-round report artifact (and, for resumed runs,
   the `trulyopen-resume-history` artifact), verifies contiguous round history, SHA linkage,
   target/max limits, metadata and automation hashes, cross-checks per-round reports against
   the cumulative state, rejects symlinks/extra/missing files, re-runs `audit-gate.mjs prune`
   and `audit-gate.mjs final-gate`, and publishes the final `trulyopen-audit-report`,
   `trulyopen-candidate` and `trulyopen-final-metadata` artifacts plus `source_sha`, `audit_sha`,
   `audit_rounds_completed`, `audit_clean_round`, `audit_status`, `release_eligible`,
   `exhausted`, `audit_max_rounds`, `audit_target_rounds`, `resume_run_id`, `resume_from_round`,
   `candidate`, `automation_sha` and `automation_runtime` outputs. The final gate accepts either
   a clean pass at or above the target (with `clean_round == rounds_completed`
   and `exhausted=false`) or an explicit exhausted terminal at exactly `max` with real findings
   (`rounds_completed == max`, `clean_round` empty, `exhausted=true`) and requires
   `audit_sha == SOURCE_SHA` in both cases. Historical rounds keep their original recorded
   automation hashes and metadata while rounds executed after a resume use the current
   automation; `finalize_audit` validates historical rounds without assuming current-run job
   outputs exist and validates current rounds strictly. Any commit after the last audit
   invalidates it, and report, verification, infrastructure, or state failures remain
   fail-closed so no push/build/publish can start. Downstream `verify_candidate`, `push_source`,
   `build_bundle`, desktop build and `publish` gates require `release_eligible=true` and a
   consistent clean or exhausted terminal state. A separate `verify_candidate` job then
   re-runs the full verification suite on a clean checkout from the finalized candidate bundle
   in a fresh runner (no secrets) and re-checks the audit/SHA gate. Only after that passes does
   `push_source` push the verified commit from a clean repository with no hooks and an askpass
   credential helper. Builds then produce Windows (x64/arm64), macOS (arm64/x64) and Linux
   (x64/arm64) desktop artifacts plus CLI archives via
   `.github/workflows/release-desktop.yml`.
6. `publish` stages the same integrity-checked automation files (including the reusable round
   workflow), re-checks the finalize_audit outputs and final audit gate,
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
- **Nightly prerelease:** dispatch with `upstream_tag: vX.Y.Z-nightly.YYYYMMDD.NNNN`. The
  workflow accepts the matching upstream nightly prerelease, runs the full pipeline, marks the
  fork release as a prerelease, and does not change `latest`. Because `GITHUB_TOKEN` in this fork
  cannot create tags for commits whose workflow tree differs from `main`, either pre-create the
  tag at the audited candidate SHA or let the scheduler token helper create it after
  `push_source` succeeds; the publish job reuses an existing matching tag.
- **Re-run the agent for a tag / replace a release:** dispatch with `force: true` (the audit loop
  still runs in full before anything is pushed, built or published).
- **Resume a failed or interrupted audit chain:** dispatch with `resume_run_id: "<run-id>"` (the
  numeric GitHub Actions run id of a completed `trulyopen-release.yml` run in this repository;
  non-numeric/missing run ids are rejected). The `resume` job validates the source run's path
  (`.github/workflows/trulyopen-release.yml`), repository and completed status through the
  GitHub API, lists its artifacts with pagination, rejects missing, duplicate, expired,
  malformed or mismatched state/report/history artifacts, downloads the
  `trulyopen-state-after-round-*` and `trulyopen-audit-report-round-*` artifacts plus (for a
  chained resume) `trulyopen-resume-history`, merges and validates the contiguous chain,
  checks the source base/tag/target/max compatibility, verifies the restored candidate's
  ancestry/protected paths/lifecycle scripts/hidden flags, and restores the highest validated
  state K as `trulyopen-state-after-round-K` plus `trulyopen-resume-history`. The initial agent
  (`prepare`) and successful rounds `1..K` are skipped, round `K+1` is rerun when no state
  `K+1` exists, and a terminal source state (clean or exhausted) proceeds directly to
  `finalize_audit` after restore. Resume never silently falls back to a fresh run: any source
  validation or artifact failure stops the run. `trulyopen-resume-history` carries provenance
  and historical states/reports so that multiple chained resumes preserve every historical
  automation hash/metadata while new rounds record the current automation; provenance is
  recorded in state `resumes[]`, metadata, and final records. Source artifacts expire with the
  workflow's 7-day artifact retention.

## Automatic upstream release scheduling

A separate private repository, `Wjq1024/trulyopen-scheduler`, runs
`.github/workflows/auto-release.yml` on a GitHub Actions `schedule` (every 30 minutes) plus manual
`workflow_dispatch`. It owns the external automation that cannot live in this fork workflow:

- Detects the latest stable upstream release and dispatches `TrulyOpen release` on `main` with an
  explicit `upstream_tag` and default `audit_rounds: "5"`; concurrent dispatches are skipped while
  a release run is active.
- Creates or updates the fork's `vX.Y.Z` tag at the audited candidate SHA using the scheduler
  repository secret `TRULYOPEN_SCHEDULER_TOKEN` (a fine-grained PAT or GitHub App token with
  `Contents: write`, `Workflows: write`, `Issues: write`, and `Actions: write`). This is required
  because `GITHUB_TOKEN` in this fork cannot obtain the `workflows` scope when the candidate commit
  workflow tree differs from the default branch. The fork publish job reuses an existing matching
  tag (`retarget_tag` skips the push); if the scheduler runs after a tag-related publish failure,
  it creates the tag and reruns the failed jobs.
- Retries transient failures by `rerun-failed-jobs` on the same `main` SHA (up to 3 attempts with
  backoff, covering model endpoint errors, runner capacity, and test flakes). When `main` changes,
  the retry budget resets and the scheduler dispatches a fresh resume using `resume_run_id` from the
  latest run with validated state artifacts, so fixes pushed to `main` continue from the latest
  state instead of rerunning completed rounds.
- Re-enables repository Actions and the `TrulyOpen release` workflow if GitHub disables them, and
  closes all trusted `trulyopen release failed: vX.Y.Z` issues with the release link after publish
  success.
- Workflow runs use `run-name: TrulyOpen release <tag>` so the scheduler can identify runs for a
  release from the GitHub API without relying on local state.

Rotate or replace `TRULYOPEN_SCHEDULER_TOKEN` in the scheduler repository when needed; never commit
it to either repository. Manual dispatches of `TrulyOpen release` remain supported and bypass the
scheduler.

## Failure handling

If the initial agent, any audit RoundJob, report validation, repair, per-round verification,
`resume` validation, `audit_context`, `finalize_audit`, clean verification or any build fails
(including a job timeout/cancellation), `notify_failure` opens (or comments on) an issue titled
`trulyopen release failed: vX.Y.Z` (or `resolve` if resolution fails). Nothing is built or
published on failure, and exhausted terminals are only accepted at the configured maximum with
complete validated state; infrastructure/report/verify failures still fail closed. Failed
RoundJobs always upload sanitized failure diagnostics and the per-round sanitized report artifact;
the final `trulyopen-audit-report` and `trulyopen-final-metadata` artifacts are uploaded after
the audit history is finalized. Fix the problem, close the issue, and dispatch manually
(`force: true` if a published release already exists), or use `resume_run_id` to continue from
a completed run's validated state when artifacts are still retained. A leftover draft release from a partial publish is deleted by `notify_failure` and
replaced automatically on the next attempt; a `force` replacement uploads and verifies its
staged draft before deleting the old published release. A successful publish closes the matching
issue.

## Notes

- The workflow intentionally declares only `workflow_dispatch` (no `schedule` trigger): GitHub
  disables scheduled workflows on forked public repositories by default and has also disabled
  fork workflows whose files keep a `schedule` trigger shortly after they are enabled, which
  interrupts long release runs. Trigger it from an external scheduler with the REST dispatch API
  or from the **Actions** tab; keep the `TrulyOpen release` workflow enabled there.
- Release naming stays compatible: the published Git tag is the upstream tag (`vX.Y.Z` for
  stable, or `vX.Y.Z-nightly.YYYYMMDD.NNNN` for a manual nightly run) and the release title is
  `T3 Code X.Y.Z (trulyopen)` for stable or `T3 Code Nightly X.Y.Z-nightly... (trulyopen)` for
  nightly; it is intentionally not renamed to `vX.Y.Z-trulyopen`, because built-in CLI/server
  version discovery, update URLs and install scripts resolve assets by the upstream-compatible
  tag.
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
  `DE-TELEMETRY.md`) and every initial/repair and reusable round prompt are intentionally
  detailed and locked by static tests. Timeouts: each independent RoundJob is capped at GitHub's
  360-minute job timeout and runs one audit step at a time (5400 s / 90 min per subagent inside
  a 100-minute audit step; 7200 s / 120 min per repair subagent inside a 130-minute repair step;
  verification 60 min; commit 15 min; validate/finalize/package/prune 10 min; prepare and
  finalize_audit each bounded well under the 360-minute cap). Splitting every round into its own
  job and runner means a repaired or clean round can be retried independently without rerunning
  earlier completed rounds, while state/report transfer is artifact-based and integrity-checked.
  Any step or job exceeding its cap fails closed and blocks push/build/publish—no gate is
  skipped and the run must be dispatched again after addressing the cause. At most 15 rounds
  total (5-10 target plus extra rounds) and one repair pass per round bound execution.
- Artifact/state flow: `prepare` uploads `trulyopen-state-after-round-0`; each RoundJob downloads
  the previous state, uploads the cumulative `trulyopen-state-after-round-N` plus its
  `trulyopen-audit-report-round-N` report (and sanitized failure diagnostics on failure);
  a `resume` run uploads restored `trulyopen-state-after-round-K` and
  `trulyopen-resume-history` (provenance, prior states/reports); `finalize_audit` downloads all
  state/report artifacts plus resume history, merges and validates the contiguous chain, and
  uploads `trulyopen-audit-report`, `trulyopen-final-metadata` and `trulyopen-candidate` for
  `verify_candidate` and later jobs. Every RoundJob call maps only the controlled agent secret
  explicitly (no `secrets: inherit`) and runs with read-only `actions`/`contents` permissions;
  `prepare`/`resume`/`audit_context` never receive the agent secret.
