#!/usr/bin/env bash
# Runs the full verification suite for a trulyopen release checkout.
# Usage: verify-repo.sh <repo-root> <verify-script>
set -euo pipefail

repo_root="${1:-.}"
verify_script="${2:?usage: verify-repo.sh <repo-root> <verify-script>}"

cd "$repo_root"
node "$verify_script" --root .
./node_modules/.bin/vp run check \
  apps/server/src \
  apps/web/src \
  apps/desktop/src \
  apps/mobile/src \
  packages/shared/src \
  packages/client-runtime/src \
  packages/contracts/src
node scripts/i18n-check.ts apps/web
node scripts/knip-check.ts
./node_modules/.bin/vp fmt --check
PATH="$PWD/node_modules/.bin:$PATH" ./node_modules/.bin/vp test run \
  scripts/lib/public-config.test.ts \
  scripts/build-desktop-artifact.test.ts \
  apps/web/src/lib/backgroundActivityReporter.test.ts \
  packages/shared/src/cliRelease.test.ts \
  apps/server/src/cli/update.test.ts \
  apps/desktop/src/updates/DesktopUpdates.test.ts
