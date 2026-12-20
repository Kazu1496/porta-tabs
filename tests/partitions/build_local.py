"""Build the Chromium partition experiment on Linux or WSL2."""
import argparse
import hashlib
import json
import mmap
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

from run import FRAME, FRAME_V1, HERE, VERSION, download

DEPOT = "6f354aad03b5f78cb9377016f86bf928abbaa80c"
REVISION = "fb096c0011f9d50f0a264a9376420cdea9c421e3"
UPSTREAM = "https://chromium.googlesource.com/chromium/"
NODE = "node-v24.22.3-linux-x64"
NODE_SHA = "4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb"
GB = 10**9
MARKER = ".porta-build"
REPO = HERE.parents[1]


def run(root, *args):
    print("+", *args)
    subprocess.run(args, cwd=root, check=True)


def windows_free(distro):
    # The virtual disk can report more free space than its Windows volume.
    script = r"""
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $volumes = @{}
    Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' |
      ForEach-Object {
        $item = Get-ItemProperty $_.PSPath
        if ($item.BasePath) {
          $path = $item.BasePath.Replace('\\?\', '')
          $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($path))
          $volumes[$item.DistributionName] = $drive.AvailableFreeSpace
        }
      }
    ConvertTo-Json -Compress $volumes
    """
    try:
        data = subprocess.check_output(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
            timeout=15, stderr=subprocess.DEVNULL)
        return json.loads(data)[distro]
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        print("Windows の空き容量を取得できません。Ubuntu の保存ドライブも確認してください。")
        return None


def budget(free, host, used):
    needed = max(10 * GB, 100 * GB - used)
    available = free if host is None else min(free, host)
    if available < needed:
        raise RuntimeError(f"空き容量が不足しています。必要な空き {needed / GB:.1f} GB 以上")


def available_ram(limit_file=Path("/sys/fs/cgroup/memory.max")):
    physical = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
    try:
        return min(physical, int(limit_file.read_text()))
    except (OSError, ValueError):  # cgroup v1, or an unlimited cgroup ("max")
        return physical


def preflight(work, action, requested_jobs=None):
    if sys.platform != "linux" or platform.machine() != "x86_64" or os.getuid() == 0:
        raise RuntimeError("Linux x86-64 の一般ユーザーで実行してください。")
    if sys.version_info < (3, 10):
        raise RuntimeError("Python 3.10 以上が必要です。Ubuntu 24.04 を推奨します。")
    on_drive = len(work.parts) >= 3 and work.parts[1] == "mnt" and len(work.parts[2]) == 1
    if on_drive or any(ch.isspace() for ch in str(work)):
        raise RuntimeError("作業先には空白を含まない Linux ホーム配下のパスを指定してください。")
    probe = next(p for p in (work, *work.parents) if p.exists())
    distro = os.getenv("WSL_DISTRO_NAME")
    if distro:
        if "wsl2" not in platform.release().lower() or platform.freedesktop_os_release()["ID"] != "ubuntu":
            raise RuntimeError("wsl -l -v で Ubuntu / VERSION 2 を確認してください。")
        fs = subprocess.check_output(["stat", "-f", "-c", "%T", probe], text=True).strip()
        if fs in ("9p", "drvfs", "v9fs"):
            raise RuntimeError("Windows 側のファイルシステムではビルドできません。")
    owned = work / MARKER
    if work.exists() and any(work.iterdir()) and (
            not owned.is_file() or owned.read_text() != REVISION):
        raise RuntimeError(f"別の用途のフォルダーを保護するため停止します: {work}")
    if action in ("test-only", "manual", "tabs", "home", "core-only") and not (work / "src/out/Porta/chrome").is_file():
        raise RuntimeError("検証版が見つかりません。先にビルドを完了してください。")
    ram = available_ram()
    jobs = requested_jobs or max(1, min(8, len(os.sched_getaffinity(0)) // 2, ram // (2 * 1024**3)))
    print(f"Linux x64  {distro or ''}  RAM {ram / 1024**3:.1f} GiB  並列数 {jobs}\n保存先 {work}")
    if action in ("test-only", "manual", "tabs", "home", "core-only"):
        return jobs
    free = shutil.disk_usage(probe).free
    host = windows_free(distro) if distro else None
    print(f"Linux 空き {free / GB:.1f} GB")
    if host is not None:
        print(f"Windows 空き {host / GB:.1f} GB")
    used = 0
    if owned.exists() and min(free, host if host is not None else free) < 100 * GB:
        used = int(subprocess.check_output(["du", "-s", "-B1", work]).split()[0])
    budget(free, host, used)
    if ram < 8 * GB:
        raise RuntimeError("ビルド環境に 8 GB 以上のメモリを割り当ててください。")
    return jobs


def checkout(path, url, revision, ref):
    if not (path / ".git").exists():
        run(path.parent, "git", "init", "-q", path.name)
    git = ["git", "-C", str(path)]
    if "origin" not in subprocess.check_output([*git, "remote"], text=True).split():
        run(path, *git, "remote", "add", "origin", url)
    if subprocess.check_output([*git, "remote", "get-url", "origin"], text=True).strip() != url:
        raise RuntimeError(f"Unexpected origin: {path}")
    if subprocess.run([*git, "rev-parse", "--verify", "--quiet", "HEAD"],
                      stdout=subprocess.DEVNULL).returncode:
        run(path, *git, "fetch", "--depth=1", "origin", ref)
        run(path, *git, "checkout", "--detach", revision)
    check_revision(path, revision)


def check_revision(path, revision):
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=path, text=True).strip()
    if head != revision:
        raise RuntimeError(f"リビジョンが一致しません。変更せずに停止します: {path}")


def apply_patch(src, patch):
    cmd = ["git", "apply", "--reverse", "--check", patch]
    if subprocess.run(cmd, cwd=src, stderr=subprocess.DEVNULL).returncode:
        run(src, "git", "apply", "--check", patch)
        run(src, "git", "apply", patch)
    run(src, *cmd)


def apply_shell(src):
    frame = src / FRAME
    if frame.is_file() and hashlib.sha256(frame.read_bytes()).hexdigest() == FRAME_V1:
        apply_patch(src, HERE / "porta-frame-upgrade.patch")
    apply_patch(src, HERE / "porta-shell.patch")


# The session patch overlaps two earlier patches. Accept only the exact
# completed files on repeat builds, and preserve an installed newer frame.
SESSION_FRAME = "674e6679578330d3ee89490f5d0beea7fc4c34c7425a0d60cf54828558943fb7"
PREVIEW_SESSION_FRAMES = {
    "f4772e9fb8d38069e9b84f44e2654930e9d4f856d1fa3439202c598a894b0909",
    "a931d9760ce4510ff263904f05cbd3b4b8a68619a0caf8430b45262b16c2c7eb",
}
SESSION_STRIP = "c8413cc6980dba7995b5bcd2416d4cbd62cd2a8ce0197704a2abd81e66da1c10"


def source_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None


# The last patch touches two previously patched translation units. Validate
# their exact final contents before checking the rest of each earlier patch.
LINK_OVERLAPS = {
    "chromium.patch": ("chrome/browser/ui/navigator/browser_navigator.cc",
                       "c346495ceef6a4c3bd9d29b47fc01fed874c24c7e67396d7a1a6230259542e3a"),
    "session-tabs.patch": ("chrome/browser/ui/browser_commands.cc",
                           "16d96896ef187f710891d6308c085e7ff8318fee7766715cec85829b32631327"),
}


def apply_before_links(src, name):
    path, final = LINK_OVERLAPS[name]
    if source_hash(src / path) == final:
        run(src, "git", "apply", "--reverse", "--check", "--exclude=" + path, HERE / name)
    else:
        apply_patch(src, HERE / name)


# v6.2 changes three files from the earlier shell and session patches.
# Only exempt those exact final files from the earlier reverse checks.
BAR_FILES = {
    FRAME: "cdce3fbf7bb11c747f7ed8d89554de7cf8b05be74bcf2f204b4b5defe5107f34",
    FRAME.parent / "layout/browser_view_layout_delegate_impl.cc":
        "cd37c78aa9eecd74619ce7fa389c0a3c6e1492debe5792c6b0fb7702375dc44b",
    Path("chrome/browser/ui/browser_commands.cc"):
        "bf306ccf07a5ad46720d8ce3973a73b096b540ed5950eef503c0275d43e749c4",
}


CAPTION_FRAME = "41afd7d010734e2a38829e34885b9d49ac04ee89e5214677853c005bf275f0c8"
COMPACT_FILES = {
    **BAR_FILES,
    FRAME: "5609b698a144d6d3d46ddb5475264ee95d16c1c1c7f717f3260aeccb490490ad",
    FRAME.parent / "layout/browser_view_layout_delegate_impl.cc":
        "e432256711b9be96bd44e959de715332625420d8bf1a8a5c312cbd3ec946fb45",
}


SIDEBAR_FRAME = "01f71b8e34dd2292e376f0ec851c6996fcd3e09740c607fbf3c3b843409ea1cd"


def apply_patches(src):
    frame = source_hash(src / FRAME)
    if frame in PREVIEW_SESSION_FRAMES:
        raise RuntimeError("旧試作版の session-tabs.patch が残っています。旧版のパッチを取り消してから再実行してください。")
    # A stopped upgrade can also leave the caption patch installed alone.
    has_sidebar = frame == SIDEBAR_FRAME
    has_compact = has_sidebar or frame == COMPACT_FILES[FRAME]
    has_caption = has_compact or frame == CAPTION_FRAME
    has_bar = has_caption or frame == BAR_FILES[FRAME]
    expected = {**(COMPACT_FILES if has_compact else BAR_FILES), FRAME: frame}
    if has_bar and any(source_hash(src / path) != digest for path, digest in expected.items()):
        raise RuntimeError("タブ列の変更ファイルが一致しません。上書きせず停止します。")
    apply_before_links(src, "chromium.patch")
    if source_hash(src / "chrome/browser/ui/browser_tabstrip.cc") != SESSION_STRIP:
        apply_patch(src, HERE / "independent-tabs.patch")
    if has_bar:
        run(src, "git", "apply", "--reverse", "--check",
            *("--exclude=" + path.as_posix() for path in BAR_FILES), HERE / "porta-shell.patch")
    elif frame == SESSION_FRAME:
        run(src, "git", "apply", "--reverse", "--check", "--exclude=" + FRAME.as_posix(),
            HERE / "porta-shell.patch")
    else:
        apply_shell(src)
    apply_patch(src, HERE / "porta-window-controls.patch")
    if has_bar:
        run(src, "git", "apply", "--reverse", "--check",
            *("--exclude=" + path.as_posix() for path in BAR_FILES), HERE / "session-tabs.patch")
    else:
        apply_before_links(src, "session-tabs.patch")
    apply_patch(src, HERE / "session-links.patch")
    if not has_caption:
        apply_patch(src, HERE / "session-bar.patch")
        apply_patch(src, HERE / "caption.patch")
    if not has_sidebar:
        apply_patch(src, HERE / "compact-frame.patch")
    apply_patch(src, HERE / "sidebar.patch")


def build(work, setup, jobs):
    src = work / "src"
    if setup:
        run(work, "sudo", "apt-get", "update")
        run(work, "sudo", "apt-get", "install", "ca-certificates", "curl", "git", "xz-utils",
            "lsb-release", "xvfb", "xauth", "unzip", "python3")
    checkout(work / "depot_tools", UPSTREAM + "tools/depot_tools.git", DEPOT, DEPOT)
    os.environ["DEPOT_TOOLS_UPDATE"] = "0"
    os.environ["PATH"] = str(work / "depot_tools") + ":" + os.environ["PATH"]
    url = UPSTREAM + "src.git"
    if not (work / "depot_tools/python3_bin_reldir.txt").exists():
        # DEPOT_TOOLS_UPDATE=0 skips the bootstrap required by gn and autoninja.
        run(work, "ensure_bootstrap")
        run(work, work / "depot_tools/python-bin/python3", "--version")
    if not (work / ".gclient").exists():
        run(work, "gclient", "config", "--name", "src", "--unmanaged", url)
    checkout(src, url, REVISION, "refs/tags/" + VERSION)
    if setup:
        run(src, "bash", "build/install-build-deps.sh", "--no-arm", "--no-chromeos-fonts")
    synced = work / ".synced"
    if not synced.exists():
        run(work, "gclient", "sync", "--no-history", "--revision", "src@" + REVISION, "--nohooks")
        check_revision(src, REVISION)
        run(work, "gclient", "runhooks")
        synced.touch()
    apply_patches(src)
    run(src, "gn", "gen", "out/Porta",
        "--args=is_debug=false symbol_level=0 is_component_build=false use_thin_lto=false")
    run(src, "autoninja", "-C", "out/Porta", "-j", str(jobs), "chrome")


def prepare_tests(work):
    # Keep Linux modules off the Windows checkout. npm ci replaces node_modules.
    node, npm = shutil.which("node"), shutil.which("npm")
    if not (node and npm and not node.startswith("/mnt/") and not npm.startswith("/mnt/") and
            subprocess.check_output([node, "--version"], text=True).startswith("v24.")):
        folder = work / NODE
        if not (folder / ".installed").exists():
            archive = work / (NODE + ".tar.xz")
            download("https://nodejs.org/dist/v24.22.3/" + archive.name, archive, NODE_SHA)
            run(work, "tar", "-xJf", archive)
            (folder / ".installed").touch()
        os.environ["PATH"] = str(folder / "bin") + ":" + os.environ["PATH"]
    return copy_lab(work)


def copy_lab(work, npm="npm"):
    lab = work / "lab"
    for sub, patterns in {
        ".": ["package*.json"],
        "tests/extension": ["run.py"],
        "tests/partitions": ["run.py", "tab_key.py", "*.cjs", "*.js"],
        "tests/passkey-lab": ["package*.json", "*.cjs", "*.js", "*.html", "*.css"],
    }.items():
        dest = lab / sub
        dest.mkdir(parents=True, exist_ok=True)
        for pattern in patterns:
            for source in (REPO / sub).glob(pattern):
                shutil.copyfile(source, dest / source.name)
    for folder in (lab, lab / "tests/passkey-lab"):
        run(folder, npm, "ci", "--ignore-scripts", "--no-audit", "--no-fund")
    return lab


def require_independent_tabs(binary):
    # Read in chunks: the Chromium executable can be several hundred MB.
    marker = b"porta-independent-tabs"
    tail = b""
    with binary.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            data = tail + chunk
            if marker in data:
                return
            tail = data[-(len(marker) - 1):]
    raise RuntimeError("この検証版は独立タブに未対応です。追加パッチを含めて再ビルドしてください。")


def execute(work, action, jobs):
    import fcntl
    work.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (work / MARKER).open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("別のビルドまたはテストが実行中です。") from None
        if not lock.tell():
            lock.write(REVISION)
            lock.flush()
        if action in ("setup", "build", "compile-only"):
            original_path = os.environ["PATH"]
            build(work, action == "setup", jobs)
            os.environ["PATH"] = original_path
        binary = work / "src/out/Porta/chrome"
        if not os.access(binary, os.X_OK):
            raise RuntimeError(f"起動できません: {binary}")
        if action == "compile-only":
            print(f"ビルド完了: {binary} (テスト未実施)")
            return
        if action in ("manual", "tabs", "home") and not (os.getenv("DISPLAY") or os.getenv("WAYLAND_DISPLAY")):
            raise RuntimeError("画面がありません。WSLg の設定を確認してください。")
        if action == "home":
            run(work, sys.executable, "-B", REPO / "browser/workspace.py", binary, work / "tabs-profile")
            return
        if action == "tabs":
            require_independent_tabs(binary)
            print("独立タブの検証モード: 起動時の通常タブは共有領域です。"
                  "Ctrl+T または ＋ で新しい独立タブを開き、Ctrl+L で URL を入力してください。"
                  "独立タブの保存領域は一時的で、復元には対応していません。")
            run(work, binary, "--user-data-dir=" + str(work / "tabs-profile"),
                "--porta-independent-tabs", "--no-first-run", "--no-default-browser-check", "about:blank")
            return
        lab = prepare_tests(work)
        if action == "manual":
            run(lab, "node", "tests/partitions/manual.cjs", binary, work / "manual-profile")
        else:
            # Older fixed-slot builds have no shell. A newly built binary
            # must prove that the real Views frame and extension cooperate.
            shell = action in ("build", "setup")
            if not shell and binary.stat().st_size:
                with binary.open("rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as image:
                    shell = image.find(b"porta-shell-extension") != -1
            if shell:
                run(lab, "xvfb-run", "-a", "env", "PORTA_LIVE_TABS=1", sys.executable,
                    "-B", REPO / "browser/frame_test.py", binary)
            command = ["xvfb-run", "-a", "env", "PORTA_LIVE_TABS=1", sys.executable,
                       "tests/partitions/run.py", "--isolated", binary]
            if action == "core-only":
                run(lab, *command, "--core-only")
                print("基本テストが完了しました。公式拡張は未検証です。")
                return
            run(lab, *command)
            print("PASS isolated E2E — Cookie 分離・仮想 WebAuthn 完了。実際の 1Password はメニュー 5 で確認してください。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    for mode in ("menu", "preflight", "setup", "compile-only", "test-only", "manual", "tabs", "home", "core-only", "stock-control"):
        modes.add_argument("--" + mode, dest="action", action="store_const", const=mode)
    parser.add_argument("--jobs", type=int)
    args = parser.parse_args()
    if args.jobs is not None and args.jobs < 1:
        parser.error("--jobs must be positive")
    action = args.action or "build"
    if action == "menu":
        print(f"""
Porta   Chromium {VERSION} / Linux 検証版
  1   空き容量とメモリを確認
  2   初回セットアップ (Ubuntu に sudo で依存パッケージを導入) → ビルド → 自動テスト
  3   ビルドを再開 → 自動テスト
  4   自動テストのみ
  5   1Password パスキーを手動確認 (WSLg・テスト用保管庫)
  6   基本テストのみ (1Password 公式拡張の取得を省略)
  7   独立タブを手動確認 (WSLg・Ctrl+T / ＋・専用プロファイル)
  8   Porta を開く (個人用・仕事用の保存タブ / WSLg)
  0   終了
""")
        choice = input("番号を入力してください > ").strip()
        if choice in ("", "0"):
            return
        action = {"1": "preflight", "2": "setup", "3": "build", "4": "test-only",
                  "5": "manual", "6": "core-only", "7": "tabs", "8": "home"}.get(choice)
        if not action:
            parser.error("0 ～ 8 を選んでください。")
    if action == "stock-control":
        # Exercise the container's browser sandbox before a long compilation.
        # This control must never reuse the isolated build's profile or files.
        with tempfile.TemporaryDirectory(prefix="porta-stock-") as tmp:
            lab = prepare_tests(Path(tmp))
            run(lab, "xvfb-run", "-a", "env", "PORTA_LIVE_TABS=1", sys.executable,
                "tests/partitions/run.py", "--stock", "--core-only")
        return
    if os.getenv("GITHUB_ACTIONS") == "true":
        work = Path(tempfile.mkdtemp(prefix="porta-build.", dir=os.environ["RUNNER_TEMP"]))
    else:
        work = Path.home() / "porta-chromium" / VERSION
    work = work.resolve()
    jobs = preflight(work, action, args.jobs)
    if action == "preflight":
        print("Linux の容量とメモリの確認が完了しました。初回はメニュー 2 で開始できます。")
        return
    if os.getenv("WSL_DISTRO_NAME"):
        # Keep Windows tools and directories out of the Linux build.
        os.environ["PATH"] = ":".join(p for p in os.environ["PATH"].split(":") if p and not p.startswith("/mnt/"))
    execute(work, action, jobs)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(f"停止しました: {error}")
    except KeyboardInterrupt:
        sys.exit("中断しました。セットアップ終了後はメニュー 3 で再開できます。")
