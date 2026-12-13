#!/usr/bin/env bash
# Build on the local Docker engine. Only the Mac host signs the local app.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(uname -s) != Darwin || $(sysctl -n hw.optional.arm64) != 1 ]]; then
  echo "Apple シリコン搭載の Mac で実行してください。" >&2
  exit 1
fi
mkdir -p out
dest=$(mktemp -d out/mac.XXXXXXXX)
docker build --target mac --output "type=local,dest=$dest" .
tar -xzf "$dest/Porta-macOS-arm64.tar.gz" -C "$dest"
app="$dest/Porta.app"
test -s "$app/Contents/Resources/app.asar"
lipo "$app/Contents/MacOS/Porta" -verify_arch arm64
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
printf 'ローカル検証用アプリを作成しました。起動コマンドは次のとおりです。\nopen "%s"\n' "$app"
