#!/bin/bash
set -eu
cd "$(dirname "$0")"
echo "Porta Native — Apple シリコン Mac"
printf '%s\n' "1. 事前チェック" "2. ビルドとテスト" "3. 再テスト" "4. Porta を起動" "5. 別プロファイルで 1Password のパスキーを確認" "6. パッケージ作成と再テスト" "7. 終了"
read -r -p "選択 [1-7] " choice
case "$choice" in
  1) action=doctor ;;
  2) action=build ;;
  3) action=test ;;
  4) action=run ;;
  5) action=passkey ;;
  6) action=package ;;
  7) exit 0 ;;
  *) exit 1 ;;
esac
python=python3
if [[ -x .venv/bin/python ]]; then python=.venv/bin/python; fi
exec "$python" -B native/build.py "$action"
