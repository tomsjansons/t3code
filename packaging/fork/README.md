# t3code-keyboard-bin (fork package)

This fork (`tomsjansons/t3code`, branch `keyboard`) adds keyboard hints (`Ctrl+Shift+F`) and vim
mode in the composer. `.github/workflows/fork-release.yml` releases every push to `keyboard`:

1. Builds the Linux x64 AppImage as `v<upstream version>-kb.<run>`, e.g. `v0.1.16-kb.7`.
2. Builds the Arch package from `packaging/fork/PKGBUILD` with the new version and checksums.
3. Publishes a GitHub release with the AppImage, the `.pkg.tar.zst` and the PKGBUILD.
4. Pushes the PKGBUILD and `.SRCINFO` to
   [`tomsjansons/t3code-keyboard-pkg`](https://github.com/tomsjansons/t3code-keyboard-pkg).

The PKGBUILD lives in that small repository because paru clones a PKGBUILD repository whole, and
this fork's history is well over a gigabyte.

## Install with paru

Updates come with `paru -Syu`. Add this to `~/.config/paru/paru.conf`:

```ini
[t3code-keyboard]
Url = https://github.com/tomsjansons/t3code-keyboard-pkg
```

then `paru -Sya && paru -S t3code-keyboard-bin`. It replaces `t3code-bin` if installed, and installs
`/usr/bin/t3code` and the T3 Code desktop entry. The app never updates itself from `/opt`; new
versions come only through paru.

One-off: `sudo pacman -U <url of the .pkg.tar.zst on the release page>`.

## Setup the release workflow needs

- Actions enabled on the fork.
- Repository secret `PKGBUILD_REPO_DEPLOY_KEY`: the private half of an SSH deploy key that has
  write access to `tomsjansons/t3code-keyboard-pkg`.
- Optional repository variable `PKGBUILD_REPOSITORY` to push somewhere else.

## Keeping up with upstream

```sh
git fetch upstream
git rebase upstream/main keyboard
git push --force-with-lease origin keyboard   # releases the rebased build
```

Fork builds carry no T3 Connect (relay) configuration, since upstream's comes from its own release
secrets; local and LAN/Tailscale connections work as usual.
