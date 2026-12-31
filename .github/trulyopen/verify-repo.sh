#!/usr/bin/env bash
# Runs the full verification suite for a trulyopen release checkout.
# Usage: verify-repo.sh <repo-root> <verify-script>
set -euo pipefail

repo_root="${1:-.}"
verify_script="${2:?usage: verify-repo.sh <repo-root> <verify-script>}"

cd "$repo_root"
verify_script_abs="$(cd "$(dirname "$verify_script")" && pwd)/$(basename "$verify_script")"
audit_script_dir="$(dirname "$verify_script_abs")"
node "$verify_script_abs" --root .
TRULYOPEN_WORKFLOW_FILE="${TRULYOPEN_WORKFLOW_FILE:-}" node --test \
  "$audit_script_dir/audit-gate.test.mjs" \
  "$audit_script_dir/verify-workflow.test.mjs"
./node_modules/.bin/vp run check \
  apps/server/src \
  apps/server/testkit \
  apps/server/stories \
  apps/web/src \
  apps/desktop/src \
  apps/mobile/src \
  apps/mobile-nitro/src \
  apps/marketing/src \
  apps/marketing/scripts \
  apps/docs \
  apps/desktop/gnome-extension \
  packages/shared/src \
  packages/client-runtime/src \
  packages/client-runtime/stories \
  packages/client-runtime/testkit \
  packages/contracts/src \
  packages/ssh/src \
  packages/provider-core/src \
  infra/relay/src \
  scripts \
  apps/server/vite.config.ts \
  apps/web/vite.config.ts \
  apps/desktop/vite.config.ts
node scripts/i18n-check.ts apps/web apps/mobile apps/desktop
node scripts/knip-check.ts
./node_modules/.bin/vp fmt --check
PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/vp test run \
  scripts/lib/public-config.test.ts \
  scripts/build-desktop-artifact.test.ts \
  scripts/install.test.ts \
  scripts/aur-release.test.ts \
  apps/server/src/cloud/npmRelease.test.ts \
  apps/web/src/state/npmRelease.test.ts \
  apps/web/src/lib/backgroundActivityReporter.test.ts \
  apps/web/src/lib/bootError.test.ts \
  packages/shared/src/cliRelease.test.ts \
  packages/shared/src/otelEnvironment.test.ts \
  packages/client-runtime/src/authorization/remote.test.ts \
  apps/server/src/cli/update.test.ts \
  apps/server/src/cloud/publicConfig.test.ts \
  apps/server/src/cloud/servicePreflight.test.ts \
  apps/server/src/provider/ModelManifest.test.ts \
  apps/server/src/serverSettings.test.ts \
  apps/server/src/policy/policyTemplates.test.ts \
  apps/web/src/state/server.test.ts \
  apps/web/src/cloud/publicConfig.test.ts \
  apps/desktop/src/ipc/methods/window.test.ts \
  apps/desktop/src/app/DesktopStartupRecovery.test.ts \
  apps/desktop/src/updates/DesktopUpdates.test.ts \
  apps/mobile/app.config.test.ts \
  apps/mobile/src/features/settings/environment-maintenance.test.ts \
  apps/mobile/src/features/observability/tracing.test.ts \
  apps/mobile/src/persistence/mobile-storage.test.ts \
  apps/mobile/src/features/cloud/linkEnvironment.test.ts \
  apps/mobile/src/features/agent-awareness/remoteRegistration.test.ts \
  packages/ssh/src/tunnel.test.ts \
  packages/provider-core/src/server/failure.test.ts \
  apps/marketing/src/lib/releases.test.ts \
  apps/marketing/src/lib/platform.test.ts
