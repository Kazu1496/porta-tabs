"""Build Porta on the target desktop, without WSL or cross-compilation."""
import argparse
from contextlib import contextmanager
from functools import partial
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests/partitions"))
import build_local as common
import launcher
import node_tools
import sources
from run import VERSION

TARGET = {"win32": "x64", "darwin": "arm64"}
LABEL = {"win32": "Windows-x64", "darwin": "macOS-arm64"}
GB = 10 ** 9


def location(system, home):
    if not home:
        home = Path("F:/PortaNative") if system == "win32" and Path("F:/").is_dir() else Path.home() / "PortaNative"
    path = Path(home).expanduser()
    if not path.is_absolute() or not path.anchor:
        raise RuntimeError("作業フォルダーには絶対パスを指定してください。")
    path = path.resolve()
    if not re.fullmatch(r"[a-zA-Z0-9_./:-]+", path.as_posix()) or path.as_posix().startswith("//"):
        raise RuntimeError("ビルド用に空白のない半角英数字のローカルパスを指定してください。")
    return path / LABEL[system] / VERSION


def identity(system):
    return LABEL[system] + " " + common.REVISION


def owned(work, system):
    marker = work / ".porta-native"
    if work.is_symlink() or marker.is_symlink():
        raise RuntimeError("作業先がシンボリックリンクです。")
    if marker.is_file() and marker.read_text(encoding="ascii") == identity(system):
        return True
    if work.exists() and any(work.iterdir()):
        raise RuntimeError(f"別の作業フォルダーを指定してください。{work}")
    return False


def claim(work, system):
    if not owned(work, system):
        work.mkdir(parents=True, exist_ok=True)
        with (work / ".porta-native").open("x", encoding="ascii") as file:
            file.write(identity(system))


def windows_kits(base):
    import winreg
    for view in (winreg.KEY_WOW64_32KEY, winreg.KEY_WOW64_64KEY):
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows Kits\Installed Roots",
                                0, winreg.KEY_READ | view) as key:
                return Path(winreg.QueryValueEx(key, "KitsRoot10")[0])
        except FileNotFoundError:
            continue
    return base / "Windows Kits/10"


def windows_tools():
    missing = []
    base = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
    vs = base / "Microsoft Visual Studio/Installer/vswhere.exe"
    if not vs.is_file() or not subprocess.check_output([
            vs, "-latest", "-products", "*", "-version", "[18.0,19.0)", "-requires",
            "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "Microsoft.VisualStudio.Component.VC.ATLMFC",
            "-property", "installationPath"]).strip():
        missing.append("Visual Studio 2026 の「C++ によるデスクトップ開発」と x64/x86 用 MFC・ATL")
    kits = windows_kits(base)
    if not any((kits / "Include").glob("10.0.28000.*/um/Windows.h")):
        missing.append("Windows 11 SDK 10.0.28000.2270")
    if not (kits / "Debuggers/x64/cdb.exe").is_file():
        missing.append("Debugging Tools for Windows（Windows SDK の追加機能）")
    if missing:
        raise RuntimeError("次の開発ツールが見つかりません。\n・" + "\n・".join(missing))


def doctor(work, system):
    existing = owned(work, system)
    disk = next(p for p in [work, *work.parents] if p.exists())
    free = shutil.disk_usage(disk).free / GB
    print(f"{LABEL[system]}   Chromium {VERSION}\n{work}\n空き容量 {free:.1f} GB", flush=True)
    if not existing and free < 100:
        raise RuntimeError("初回ビルド用に空き容量 100 GB 以上のドライブを指定してください。")
    if free < 250:
        print("大規模ビルドのため残容量に注意してください。")
    if not shutil.which("git"):
        raise RuntimeError("Git をインストールしてください。")
    tools = node_tools.find(work, system)
    if tools:
        print(f"テスト用 Node.js 24 と npm を確認しました。{tools[0]}")
    else:
        print(f"利用できる Node.js 24 と npm がないため、ビルド時に自動取得します。{node_tools.folder(work, system)}")
    if system == "win32":
        windows_tools()
    else:
        common.run(work if existing else disk, "xcodebuild", "-version")
        common.run(work if existing else disk, "xcrun", "--sdk", "macosx", "--show-sdk-version")
    print("PASS 基本環境の確認。ビルドや実行の検証はこれからです。")


@contextmanager
def build_environment(work, system):
    original = dict(os.environ)
    try:
        os.environ.update(DEPOT_TOOLS_UPDATE="0", PATH=str(work / "depot_tools") + os.pathsep + original["PATH"])
        if system == "win32":
            os.environ["DEPOT_TOOLS_WIN_TOOLCHAIN"] = "0"
        count = int(original.get("GIT_CONFIG_COUNT", "0"))
        for key, value in (("core.autocrlf", "false"), ("core.longpaths", "true")):
            os.environ[f"GIT_CONFIG_KEY_{count}"] = key
            os.environ[f"GIT_CONFIG_VALUE_{count}"] = value
            count += 1
        os.environ["GIT_CONFIG_COUNT"] = str(count)
        yield
    finally:
        os.environ.clear()
        os.environ.update(original)


def gn_args(system):
    return ('is_debug = false\nis_component_build = false\nsymbol_level = 0\n'
            'use_thin_lto = false\ntarget_cpu = "' + TARGET[system] + '"\n')


def compile_browser(work, system, jobs):
    depot, src = work / "depot_tools", work / "src"
    win = system == "win32"
    def tool(name):
        return depot / (name + (".bat" if win else ""))

    common.checkout(depot, common.UPSTREAM + "tools/depot_tools.git", common.DEPOT, common.DEPOT)
    with build_environment(work, system):
        # A fixed depot_tools checkout skips its normal self-update and bootstrap.
        if win:
            common.run(depot, tool("cipd_bin_setup"))
            common.run(depot, tool("bootstrap/win_tools"))
        elif not (depot / "python3_bin_reldir.txt").is_file():
            common.run(depot, tool("ensure_bootstrap"))
        common.run(depot, tool("gclient"), "--version")
        url = common.UPSTREAM + "src.git"
        if not (work / ".gclient").exists():
            common.run(work, tool("gclient"), "config", "--name", "src", "--unmanaged", url)
        common.checkout(src, url, common.REVISION, "refs/tags/" + VERSION)
        synced = work / ".synced"
        if not synced.exists():
            common.run(work, tool("gclient"), "sync", "--no-history", "--revision",
                       "src@" + common.REVISION, "--nohooks")
            common.check_revision(src, common.REVISION)
            common.run(work, tool("gclient"), "runhooks")
            synced.touch()
        sources.patch_checkout(src)
        out = src / "out/Porta"
        out.mkdir(parents=True, exist_ok=True)
        args = out / "args.gn"
        if not args.exists():
            args.write_text(gn_args(system), encoding="ascii")
        elif args.read_text(encoding="ascii") != gn_args(system):
            raise RuntimeError(f"既存のビルド設定が異なります。{args}")
        common.run(src, tool("gn"), "gen", "out/Porta")
        common.run(src, tool("autoninja"), "-C", "out/Porta", "-j", str(jobs),
                   "mini_installer" if win else "chrome")
        verify_browser(launcher.browser(out, system), system)


def verify_browser(binary, system):
    launcher.validate(binary, system)
    launcher.workspace.capabilities(binary, system)


def check(work, binary, system, *, npm):
    verify_browser(binary, system)
    lab = common.copy_lab(work, npm)
    common.run(ROOT, sys.executable, "-B", ROOT / "browser/frame_test.py", binary)
    common.run(lab, sys.executable, "-B", "tests/partitions/run.py", "--isolated", binary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["doctor", "build", "test", "run", "passkey", "package", "check-patches"])
    parser.add_argument("--home", type=Path, default=os.environ.get("PORTA_NATIVE_HOME"))
    parser.add_argument("--jobs", type=int, default=max(1, min(6, (os.cpu_count() or 2) - 1)))
    args = parser.parse_args()
    if args.action == "check-patches":
        return sources.verify()
    if args.jobs < 1:
        parser.error("--jobs must be positive")
    system = launcher.host()
    work = location(system, args.home)
    binary = launcher.browser(work / "src/out/Porta", system)
    if args.action in ("doctor", "build"):
        doctor(work, system)
        if args.action == "doctor":
            return
        claim(work, system)
    elif not owned(work, system):
        raise RuntimeError(f"ビルドがありません。先に build を実行してください。{work}")
    with launcher.exclusive(work / ".build.lock"):
        if args.action == "run":
            return launcher.start(binary)
        with node_tools.use(work, system) as npm:
            if args.action == "build":
                compile_browser(work, system, args.jobs)
            elif args.action == "passkey":
                verify_browser(binary, system)
                lab = common.copy_lab(work, npm)
                return common.run(lab, "node", "tests/partitions/manual.cjs", binary, work / "manual-profile")
            elif args.action == "package":
                import bundle
                return bundle.package(work, system, LABEL[system], partial(check, npm=npm))
            check(work, binary, system, npm=npm)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Porta の処理を停止しました。{error}")
