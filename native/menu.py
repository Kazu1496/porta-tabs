"""Interactive entry point shared by the Windows and Mac source launchers."""
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
BUILD = "native/build.py"
ACCEPT = ("tests/acceptance/run.py", "--native")


def actions(system):
    # Keep the familiar keys of the previous native menu on both platforms.
    items = {
        "4": ("Porta を起動", (BUILD, "run")),
        "U": ("差分更新して起動（自動試験 7 件に合格後）", (*ACCEPT, "--update", "--open-on-success")),
        "3": ("自動試験 7 件（ビルドなし）", ACCEPT),
        "R": ("1Password 拡張の再試験だけ（ビルドなし）", (*ACCEPT, "--worker-only")),
        "5": ("1Password のパスキーを手動確認（別プロファイル）", (BUILD, "passkey")),
        "I": ("アプリをインストール（差分更新・テスト後にセットアップを開く）",
              (BUILD, "installer", "--open-installer")),
        "1": ("開発環境を確認", (BUILD, "doctor")),
        "2": ("ビルドとテスト", (BUILD, "build")),
        "6": ("パッケージ作成と再テスト", (BUILD, "package")),
    }
    if system == "win32":
        items["S"] = ("Windows 開発ツールのセットアップ", ("native/win_tools.py",))
        items["B"] = ("中断したビルドを再開（最大 2 並列）", (BUILD, "build", "--resume", "--jobs", "2"))
    return items


def main():
    platform = {"win32": "Windows x64", "darwin": "Apple シリコン Mac"}.get(sys.platform)
    if not platform:
        print("Windows または Mac で開いてください。Linux・WSL の手順は tests/partitions/WSL.md を参照してください。")
        return 1
    items = actions(sys.platform)
    print(f"\nPorta  /  {platform}")
    for key, (label, _) in items.items():
        if key == "3":
            print("\n動作確認")
        if key == "I":
            print("\nインストール")
        if key == "1":
            print("\n開発ツール")
        print(f"  [{'Enter / 4' if key == '4' else key}]  {label}")
    print("\n  [7]  終了")
    while True:
        key = input("\nキーを入力して Enter（そのまま Enter で起動） > ").strip().upper() or "4"
        if key in ("7", "Q"):
            return 0
        if key in items:
            break
        print("表示されているキーを選んでください。")

    label, args = items[key]
    print(f"\n{label}\n", flush=True)
    # Never interpolate user input into a shell command. The child inherits
    # the selected interpreter, terminal and any PORTA_NATIVE_HOME override.
    status = subprocess.run([sys.executable, "-X", "utf8", "-B", *args], cwd=ROOT).returncode
    if status == 0 and key not in ("4", "U") and sys.stdin.isatty():
        input("\nEnter で閉じる")
    return status


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (EOFError, KeyboardInterrupt):
        sys.exit(130)
