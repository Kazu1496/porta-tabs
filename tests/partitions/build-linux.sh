#!/usr/bin/env bash
# Run in a dedicated, ephemeral Linux x86-64 environment with Chromium build deps.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
base=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
work=$(mktemp -d "$base/porta-build.XXXXXXXX")
echo "Dedicated build directory: $work"
cd "$work"
python3 - <<'PY'
import platform
import shutil
import sys
free = shutil.disk_usage(".").free
print(f"Free disk {free / 10**9:.1f} GB")
if (sys.platform, platform.machine()) != ("linux","x86_64") or free < 100_000_000_000:
    raise SystemExit("Requires Linux x86-64 with at least 100 GB free")
PY
if [[ ${1:-} == --preflight ]]; then exit 0; fi
for tool in git python3 node xvfb-run curl; do command -v "$tool"; done
depot=6f354aad03b5f78cb9377016f86bf928abbaa80c
revision=fb096c0011f9d50f0a264a9376420cdea9c421e3
version=156.0.8078.80
git init -q depot_tools
git -C depot_tools fetch --depth=1 https://chromium.googlesource.com/chromium/tools/depot_tools.git "$depot"
git -C depot_tools checkout --detach "$depot"
export DEPOT_TOOLS_UPDATE=0 PATH="$work/depot_tools:$PATH"
url=https://chromium.googlesource.com/chromium/src.git
gclient config --name src --unmanaged "$url"
git init -q src
git -C src remote add origin "$url"
git -C src fetch --depth=1 origin "refs/tags/$version"
git -C src checkout --detach FETCH_HEAD
test "$(git -C src rev-parse HEAD)" = "$revision"
gclient sync --no-history --revision "src@$revision" --nohooks
gclient runhooks
cd src
test "$(git rev-parse HEAD)" = "$revision"
git apply --check "$repo/tests/partitions/chromium.patch"
git apply "$repo/tests/partitions/chromium.patch"
gn gen out/Porta --args='is_debug=false symbol_level=0 is_component_build=false use_thin_lto=false'
autoninja -C out/Porta chrome
xvfb-run -a python3 "$repo/tests/partitions/run.py" --isolated "$PWD/out/Porta/chrome"
