#!/usr/bin/env bash
# Read-only inventory for the user's WSL; never runs package managers or Docker.
set -eu
if ! grep -qi microsoft /proc/sys/kernel/osrelease 2>/dev/null || [ "${WSL_DISTRO_NAME:-}" != Ubuntu-24.04 ] || [ "$(id -un)" != porta ]; then
  printf '%s\n' 'STOP: run inside local WSL Ubuntu-24.04 as porta. Cloud execution is not a local audit.' >&2
  exit 2
fi
printf '%s\n' 'Local WSL Ubuntu-24.04 / porta; read-only inventory'
printf '%s\n' 'Protected: /home/porta/porta-chromium/156.0.8078.80 (whole tree)'
if [ -x /home/porta/porta-chromium/156.0.8078.80/src/out/Porta/chrome ]; then
  printf '%s\n' 'Protected Chromium executable: present (not launched)'
else
  printf '%s\n' 'Protected Chromium executable: not found/executable; verify environment before cleanup'
fi
printf '%s\n' 'Shared caches: sizes only, NOT deletion authorization'
for p in /home/porta/.npm/_cacache /home/porta/.cache/electron /home/porta/.cache/ms-playwright /var/cache/apt/archives; do
  if [ -L "$p" ]; then printf 'SKIP symlink: %s\n' "$p"
  elif [ -d "$p" ]; then du -sxh -- "$p"
  else printf 'ABSENT: %s\n' "$p"; fi
done
printf '%s\n' 'Tool command locations (no execution, install, uninstall or config read)'
for tool in node npm python3 git clang gcc ninja docker; do
  command -v "$tool" || true
done
