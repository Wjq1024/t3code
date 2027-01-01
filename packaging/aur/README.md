# AUR packaging

This directory contains Arch User Repository recipes used for the trulyopen fork's
[`t3code-bin`](https://aur.archlinux.org/packages/t3code-bin) package. The recipes repackage
the stable x86_64 and ARM64 AppImages published in the fork's GitHub Releases
(`Wjq1024/t3code`).

The fork publishes stable releases only. `t3code-nightly-bin` is retained from upstream for
recipe compatibility, but the fork does not publish nightly desktop builds.

## Publishing

The release workflow updates the stable package's version and both architectures' asset names
and checksums, builds it for the host architecture, regenerates `.SRCINFO`, and pushes it to
the AUR.

To validate a stable release on Arch Linux, install the build tools, authenticate with
`gh auth login`, and run `packaging/aur/scripts/release.sh` with `RELEASE_TAG` set to the
stable release tag.
