# AUR packaging

This directory contains Arch User Repository recipes that repackage the stable x86_64 and ARM64
AppImages published in the fork's GitHub Releases (`Wjq1024/t3code`).

The fork publishes stable releases only. `t3code-nightly-bin` is retained from upstream for
recipe compatibility, but the fork does not publish nightly desktop builds.

## Publishing

The fork's release workflow (`.github/workflows/trulyopen-release.yml`) does not invoke AUR
publication, and the upstream `.github/workflows/publish-aur.yml` workflow is gated to
`pingdotgg/t3code`. Publishing these recipes to the AUR is a manual maintainer action outside the
fork release workflow. The `t3code-bin` and `t3code-nightly-bin` entries on the AUR are separate
from this repository unless their maintainers publish these recipes; check the source URLs in an
AUR PKGBUILD before installing to confirm whether it downloads upstream or fork builds.

To validate a fork stable release on Arch Linux, install the build tools, authenticate with
`gh auth login`, and run `packaging/aur/scripts/release.sh` with `RELEASE_TAG` set to the
stable release tag. The script builds the recipes and only pushes to the AUR when
`AUR_SSH_PRIVATE_KEY` is set for an AUR package you maintain.
