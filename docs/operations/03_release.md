# Release Runbook

This fork uses `.github/workflows/trulyopen-release.yml` and its reusable
`.github/workflows/trulyopen-audit-round.yml` workflow. It publishes stable `vX.Y.Z` GitHub
Releases only. Upstream `.github/workflows/release.yml`, nightly channels, npm launcher
publishing, hosted web aliases, mobile OTA builds, and AUR automation are not part of this fork's
release pipeline.

## Channels and triggers

- **Stable only (`workflow_dispatch`):** The workflow resolves an upstream stable release
  (`vX.Y.Z`, excluding nightly and preview prereleases), de-telemetries it (or reuses an existing
  `trulyopen` candidate), runs the independent audit loop, verifies the final candidate, and
  publishes the fork's telemetry-free desktop and CLI artifacts under the same `vX.Y.Z` tag.
- **Inputs:** `upstream_tag` (optional stable tag; defaults to the latest upstream stable release),
  `skip_agent` and `source_ref` (audit an existing candidate and still run the full audit loop),
  `force` (replace a published `vX.Y.Z` release after a full audit and verification),
  `audit_rounds` (5 to 10; defaults to 5; extra rounds run automatically up to the 15-round cap
  until a clean round or the exhausted terminal), `resume_run_id` (optional numeric ID of a
  completed `trulyopen-release.yml` run in this repository; resumes from its highest validated
  contiguous state/report artifacts, skips the initial agent and already completed rounds, and
  never falls back to a fresh run), `model`, and `variant`.
- **No scheduled trigger:** GitHub disables scheduled workflows on forks, so run it manually or
  dispatch it from an external scheduler with the GitHub REST dispatch API.
- **No nightly or preview channel:** This fork does not publish nightly desktop builds, nightly
  CLI archives, preview update tracks, npm launcher packages, hosted web aliases, mobile app
  builds, or OTA updates. Desktop auto-updates are hard-disabled; users download new desktop builds
  manually from the fork's GitHub Releases.

## Critical release invariants

- **Audit gate:** At least 5 independent audit rounds (dimensions A/B/C/D) must complete. The audit
  may end in either a clean final round on the final candidate commit or, when the configured
  maximum round count is reached with real findings after complete repair, verification, commit,
  and state recording, an explicit exhausted terminal (`audit_status=exhausted`, `exhausted=true`,
  `passed=false`, `release_eligible=true`, `clean_round=null`, `clean_sha=null`).
  - In the clean terminal, the audited SHA equals the final source SHA that is verified, built,
    and published.
  - In the exhausted terminal, the final source is the last verified repair commit produced after
    the last audit. The last round records the previous audited SHA in `last.audited_sha`, and
    the final gate maps the `audit_sha` output to the final head SHA. Only commits or source
    changes after the recorded final state invalidate the run.

  Report, verification, infrastructure, and incomplete-state failures remain fail-closed and are
  never converted to exhausted.

- **Protected paths and audit loop:** Candidate edits must stay within the allowlist in
  `DE-TELEMETRY.md`. The workflow rejects protected-path or history changes, reruns the full
  `verify-repo.sh` suite (static, audit, type/lint, i18n, knip, format, and focused tests) on the
  final candidate in a clean checkout, and runs `vp run check:changed base --compact` during each
  round repair verification. It fails closed on failed repairs, invalid reports, timeouts, or
  mismatched audit state.
- **No updater feed or embedded publish config:** Packaged desktop builds are unsigned and must
  carry no `app-update.yml`, `latest.yml`, or other electron-updater metadata. Server, CLI, and
  SSH runner updates resolve from the fork's `vX.Y.Z` GitHub Releases
  (`CLI_RELEASE_REPOSITORY = "Wjq1024/t3code"`), not npm or upstream package managers.
- **Publishing is all or nothing:** The publish job validates the final audit gate, checks the
  expected asset set and `SHA256SUMS`, scans extracted CLI archives for telemetry, creates or
  retargets the fork's `vX.Y.Z` tag at the verified source, stages a draft release, then makes it
  public. A release that is already public is never changed; `force=true` stages replacements under
  a temporary draft tag and verifies them before removing the old release.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact
  (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported
  there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to
  verify forward migrations on packaged builds. Never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy
  snapshots from shipped releases. Never edit or delete their keys on schema changes. On each
  stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze
  any new Windows Group Policy names in
  `apps/server/src/policy/policyTemplates.test.ts`.
- **Marketing and docs:** Marketing/docs metadata must keep pointing at fork-owned resources
  (`Wjq1024/t3code`, fork Releases, and fork legal pages), not upstream `t3.codes` installers.
  Hosted `app.t3.codes` is a separate upstream hosted web client that retains upstream
  telemetry and is not a fork build; user docs warn about it and direct users to the local or
  self-hosted web app instead.

## Update behavior

- **Desktop:** Auto-updates are disabled in production builds. Users install newer fork builds
  manually from the fork's GitHub Releases.
- **CLI and background service:** `t3 update` and the server update UI resolve stable releases
  from the fork's GitHub Releases index. There is no npm registry lookup, nightly channel, or
  cross-track update.
- **Providers:** Provider CLI installation and updates remain available per environment and are
  independent of the T3 Code release channel.

## T3 Connect relay deployment

The upstream `.github/workflows/deploy-relay.yml` workflow is gated to `pingdotgg/t3code` and does
not deploy from this fork. Fork operators deploy or self-host the relay manually with
`vp run --filter t3code-relay deploy`; see
[infra/relay/README.md](../../infra/relay/README.md#deployment) and its
[Deployment CI](../../infra/relay/README.md#deployment-ci) section for required variables and
secrets. Keep public relay settings in `production`/`production`-like environments in sync
manually when self-hosting. The upstream relay preview workflow (`relay:preview`) is likewise not
part of the fork release pipeline.

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`,
or `enabled` and take effect on the next relay deploy (without `force`). To stop cleanup during an
incident, set the mode to `off` and redeploy the relay.

## Upstream-only release notes (not applicable to this fork)

The following upstream release behavior is intentionally not used here. Keep these notes only as
reference for upstream workflows that may still exist in the repository:

- **Nightly/preview channels:** Upstream `.github/workflows/release.yml` publishes nightly and
  preview releases, npm `t3` launcher dist-tags, hosted web aliases, and marketing deployments.
  This fork runs none of those jobs. The upstream hosted web app at `app.t3.codes` retains
  upstream telemetry and is not a fork build.
- **Mobile releases:** Upstream iOS TestFlight/App Store builds, Android APK mirroring, and EAS OTA
  updates are not published by this fork. Upstream mobile store apps retain upstream telemetry.
- **AUR publishing:** `.github/workflows/publish-aur.yml` is gated to `pingdotgg/t3code`. Fork AUR
  recipes under `packaging/aur` are manual, optional tools and are not invoked by
  `trulyopen-release.yml`.
- **npm OIDC trusted publishing:** The fork does not publish the `t3` npm launcher.
- **Apple signing and notarization / Azure Trusted Signing:** The fork release workflow builds
  unsigned preview-channel desktop artifacts. Configure and enable signing only if a future fork
  policy explicitly adds it.

## Windows payload topology

Windows packages the bundled server in `resources/server.asar`, with native modules and large web
assets in `server.asar.unpacked`, and embeds the matching-architecture Linux CLI archive as
`resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package
smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded).
`scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at
build time.

## Ongoing stable release checklist

1. Dispatch **TrulyOpen release** from the fork's Actions tab with the desired stable upstream tag
   and at least 5 audit rounds (or `skip_agent` with `source_ref=trulyopen` for an already prepared
   candidate). To continue a failed or interrupted run from retained artifacts, supply
   `resume_run_id` with a completed run ID for this repository instead of starting over.
2. Confirm at least 5 audit rounds complete and that the audit gate is satisfied either by a clean
   final round or by the explicit exhausted terminal state at the configured maximum. In the clean
   terminal the audited SHA equals the verified source SHA; in the exhausted terminal the verified
   source is the last verified repair commit recorded after the last audit, and the gate's
   `audit_sha` output maps to that final head SHA. Confirm the clean verification and push jobs
   succeed.
3. Confirm the fork's `vX.Y.Z` GitHub release is published with desktop installers, CLI archives,
   and `SHA256SUMS`, and with no updater metadata assets.
4. Smoke-test the published artifacts: desktop launch, CLI install/update, T3 Connect login, and a
   forward database migration from the previous release.
