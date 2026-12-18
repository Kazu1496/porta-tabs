"""Build Porta on the target desktop, without WSL or cross-compilation."""
import argparse
from contextlib import contextmanager, suppress
from functools import partial
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests/partitions"))
import build_local as common
import launcher
import node_tools
import sources
from source_update import SourceUpdate
from run import VERSION
from win_tools import windows_tools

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
    paths = {}
    if system == "win32":
        paths = windows_tools()
    else:
        common.run(work if existing else disk, "xcodebuild", "-version")
        common.run(work if existing else disk, "xcrun", "--sdk", "macosx", "--show-sdk-version")
    print("PASS 基本環境の確認。ビルドや実行の検証はこれからです。")
    return paths


@contextmanager
def build_environment(work, system, paths=None):
    original = dict(os.environ)
    try:
        os.environ.update(DEPOT_TOOLS_UPDATE="0", PATH=str(work / "depot_tools") + os.pathsep + original["PATH"])
        if system == "win32":
            os.environ["DEPOT_TOOLS_WIN_TOOLCHAIN"] = "0"
            os.environ.update(paths or {})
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


def log_stamp(path):
    try:
        info = path.stat()
        return info.st_mtime_ns, info.st_size
    except OSError:
        return None


# Match diagnostics only. Paths, commands and response files can contain
# Chromium targets and switches that also mention out-of-memory conditions.
MEMORY_ERROR = re.compile(
    r"LLVM ERROR:\s*out of memory\b|(?:fatal )?error:\s*out of memory\b"
    r"|\b(?:WinError 1455|ERROR_COMMITMENT_LIMIT|fatal error (?:C1060|LNK1102))\b"
    r"|paging file is too small|ページング\s*ファイルが小さすぎ",
    re.IGNORECASE,
)


def failed_step(path):
    # Siso separates commands with form feeds. Skip the full command lines,
    # response files, successful steps and unrelated environment information.
    try:
        with path.open("rb") as stream:
            stream.seek(max(0, os.fstat(stream.fileno()).st_size - 1024 * 1024))
            data = stream.read(1024 * 1024)
    except OSError:
        return ""
    for entry in reversed(data.split(b"\f")):
        entry = entry.lstrip()
        if not re.match(rb"FAILED(?:\[[^\]]*\])?:", entry):
            continue
        try:
            text = entry.decode("utf-8")
        except UnicodeDecodeError:
            text = entry.decode("cp932", errors="replace")
        lines = text.splitlines()
        detail = []
        output = False
        for line in lines[1:]:
            if line in ("stdout:", "stderr:"):
                output = True
            elif line == "auxiliary outputs:":
                break
            elif output and line.strip():
                detail.append(line)
        if not detail:
            detail = [line for line in lines[1:] if line.startswith("err: ")]
        if len(detail) > 20:
            # Keep the cause even when a long clang stack trace surrounds it.
            middle = next((line for line in detail[6:-13] if MEMORY_ERROR.search(line)), "...")
            detail = detail[:6] + [middle] + detail[-13:]
        return "\n".join(re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", line[:400])
                         for line in [lines[0], *detail])
    return ""


def memory_failure(excerpt):
    # Skip the FAILED header, which includes the name of the build target.
    return bool(MEMORY_ERROR.search(excerpt.partition("\n")[2]))


def run_ninja(src, exe, system, jobs):
    log = src / "out/Porta/siso_output"
    win = system == "win32"
    if jobs is None:
        jobs = max(1, min(6, (os.cpu_count() or 2) - 1))
        if win and jobs > 2 and memory_failure(failed_step(log)):
            print("前回のビルドでメモリ不足を検出しました。並列数を 2 に抑えて再開します。", flush=True)
            jobs = 2
    while True:
        previous = log_stamp(log)
        try:
            common.run(src, exe, "-C", "out/Porta", "-j", str(jobs),
                       "mini_installer" if win else "chrome")
            return
        except subprocess.CalledProcessError as error:
            excerpt = failed_step(log) if log_stamp(log) != previous else ""
            if excerpt:
                print("\nPorta ビルドで失敗した処理\n" + excerpt, file=sys.stderr)
            print(f"ビルドログ  {log}", file=sys.stderr)
            if not win or error.returncode != 1 or not memory_failure(excerpt):
                raise
            if jobs == 1:
                print("並列数 1 でもメモリが不足しました。不要なアプリを閉じ、Windows の仮想メモリ"
                      "（ページング ファイル）の設定を確認してください。", file=sys.stderr)
                raise
            # Retry only the incremental build, never checkout, GN or tests.
            jobs = 2 if jobs > 2 else 1
            print(f"Windows のメモリ不足を検出しました。並列数を {jobs} に下げて再開します。", flush=True)


RECEIPT = ".porta-tested-engine"
DIGEST_SIZE = hashlib.sha256().digest_size
RECEIPT_SIZE = 3 * DIGEST_SIZE  # managed inputs, launcher, engine


def build_inputs(work, system):
    # Only Porta's managed inputs are covered. A manual toolchain or upstream
    # change outside this set requires an explicit build (menu option 2).
    patches = sources.series(system)
    digest = hashlib.sha256()
    for value in ("v1", identity(system), VERSION, common.DEPOT, gn_args(system)):
        digest.update(value.encode("ascii") + b"\0")
    try:
        for patch in patches:
            digest.update(patch.name.encode() + b"\0" + hashlib.sha256(patch.read_bytes()).digest())
        for name, asset in sources.icons(patches).items():
            path = work / "src" / name
            content = asset.read_bytes()
            if path.is_symlink() or path.read_bytes() != content:
                return None
            digest.update(name.encode() + b"\0" + hashlib.sha256(content).digest())
        for name in sources.files(patches):
            path = work / "src" / name
            if path.is_symlink() or not path.is_file():
                return None
            digest.update(name.encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    except OSError:
        return None
    return digest.digest()


def tested_engine(binary, system, inputs):
    if inputs is None:
        return None
    try:
        hashes = [inputs]
        for path in (binary, launcher.workspace.engine_image(binary, system)):
            if not path.is_file():
                return None
            with path.open("rb") as stream:
                hashes.append(hashlib.file_digest(stream, "sha256").digest())
        return b"".join(hashes)
    except (OSError, RuntimeError):
        return None


def can_reuse(work, binary, system):
    # An optimization only. 'check' still checks the CPU, live capabilities
    # and all native test stages, even when the local receipt matches.
    path = work / RECEIPT
    with suppress(OSError):
        if not path.is_symlink() and path.is_file():
            with path.open("rb") as stream:
                saved = stream.read(RECEIPT_SIZE + 1)
            if len(saved) == RECEIPT_SIZE:
                inputs = build_inputs(work, system)
                return saved[:DIGEST_SIZE] == inputs and saved == tested_engine(binary, system, inputs)
    return False


def record_engine(work, receipt):
    if receipt is None:
        return
    path = work / RECEIPT
    try:
        if not path.is_symlink():
            with tempfile.TemporaryDirectory(dir=work) as temp:
                pending = Path(temp) / RECEIPT
                pending.write_bytes(receipt)
                pending.replace(path)
    except OSError:
        print("ビルドの照合情報を保存できませんでした。次回は差分ビルドします。")


def prepare_update(work, system):
    # Never initialize a checkout or run gclient sync on the update path.
    out = work / "src/out/Porta"
    for path in (work / ".synced", work / ".gclient", out / "args.gn", out / "build.ninja",
                 launcher.browser(out, system)):
        if not path.is_file():
            raise RuntimeError(f"差分更新に必要なファイルがありません。以前の作業先を確認してください。{path}")
    # An interrupted cleanup can leave just the directory hierarchy.
    objects = (out / "obj").rglob("*.obj" if system == "win32" else "*.o")
    if not any(obj.is_file() and obj.stat().st_size for obj in objects):
        raise RuntimeError("ビルド済みの obj が見つからないため、差分更新を中止しました。")
    if (out / "args.gn").read_text(encoding="ascii") != gn_args(system):
        raise RuntimeError(f"既存のビルド設定が異なります。{out / 'args.gn'}")
    for name, revision in (("depot_tools", common.DEPOT), ("src", common.REVISION)):
        common.check_revision(work / name, revision)


def compile_browser(work, system, jobs, paths=None):
    depot, src = work / "depot_tools", work / "src"
    win = system == "win32"
    def tool(name):
        return depot / (name + (".bat" if win else ""))

    common.checkout(depot, common.UPSTREAM + "tools/depot_tools.git", common.DEPOT, common.DEPOT)
    with build_environment(work, system, paths):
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
        out = src / "out/Porta"
        out.mkdir(parents=True, exist_ok=True)
        args = out / "args.gn"
        if not args.exists():
            args.write_text(gn_args(system), encoding="ascii")
        elif args.read_text(encoding="ascii") != gn_args(system):
            raise RuntimeError(f"既存のビルド設定が異なります。{args}")
        return rebuild(work, system, jobs)


def rebuild(work, system, jobs):
    src = work / "src"
    suffix = ".bat" if system == "win32" else ""
    sources.patch_checkout(src, system)
    inputs = build_inputs(work, system)
    common.run(src, work / "depot_tools" / ("gn" + suffix), "gen", "out/Porta")
    run_ninja(src, work / "depot_tools" / ("autoninja" + suffix), system, jobs)
    binary = launcher.browser(src / "out/Porta", system)
    verify_browser(binary, system)
    return tested_engine(binary, system, inputs)


def verify_browser(binary, system):
    launcher.validate(binary, system)
    launcher.workspace.capabilities(binary, system)


def check(work, binary, system, *, npm, worker_only=False, crx=None):
    verify_browser(binary, system)
    lab = common.copy_lab(work, npm)
    if not worker_only:
        common.run(ROOT, sys.executable, "-B", ROOT / "browser/frame_test.py", binary)
    common.run(lab, sys.executable, "-B", "tests/partitions/run.py", "--isolated", binary,
               *(["--worker-only"] if worker_only else []),
               *(["--crx", crx.resolve()] if crx else []))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["doctor", "build", "update", "test", "run", "passkey", "package", "installer", "check-patches"])
    parser.add_argument("--home", type=Path, default=os.environ.get("PORTA_NATIVE_HOME"))
    parser.add_argument("--jobs", type=int, help="Maximum parallel build jobs")
    parser.add_argument("--resume", action="store_true", help="Require an existing build directory")
    parser.add_argument("--worker-only", action="store_true", help="Retry AC07-07 only")
    parser.add_argument("--crx", type=Path, help="Local reviewed 1Password package for test or update")
    parser.add_argument("--open-installer", action="store_true", help="Open the newly built installer")
    args = parser.parse_args()
    if args.open_installer and args.action != "installer":
        parser.error("--open-installer requires installer")
    if args.worker_only and args.action != "test":
        parser.error("--worker-only requires test")
    if args.crx and args.action not in ("test", "update", "installer"):
        parser.error("--crx requires test, update or installer")
    if args.action == "check-patches":
        return sources.verify()
    if args.jobs is not None and args.jobs < 1:
        parser.error("--jobs must be positive")
    system = launcher.host()
    work = location(system, args.home)
    binary = launcher.browser(work / "src/out/Porta", system)
    if args.resume:
        if args.action != "build":
            parser.error("--resume requires build")
        if not owned(work, system) or not (work / "src/out/Porta/args.gn").is_file():
            raise RuntimeError(f"再開できるビルドが見つかりません。以前の作業先を確認してください。{work}")
    if args.action in ("doctor", "build"):
        paths = doctor(work, system)
        if args.action == "doctor":
            return
        claim(work, system)
    elif not owned(work, system):
        if args.action in ("update", "installer"):
            raise RuntimeError(f"既存のビルドが見つかりません。PORTA_NATIVE_HOME を確認してください。{work}")
        raise RuntimeError(f"ビルドがありません。先に build を実行してください。{work}")
    if args.action == "run":
        provider = SourceUpdate(ROOT, work.parents[1]) if (ROOT / ".git").exists() else None
        with launcher.exclusive(work / ".build.lock"):
            candidate = launcher.start(binary, provider=provider)
        if candidate:
            provider.apply(candidate)
        return
    with launcher.exclusive(work / ".build.lock"):
        receipt = None
        if args.action in ("update", "installer"):
            prepare_update(work, system)
            reuse = can_reuse(work, binary, system)
            if not reuse:
                paths = doctor(work, system)
        with node_tools.use(work, system) as npm:
            if args.action == "build":
                receipt = compile_browser(work, system, args.jobs, paths)
            elif args.action in ("update", "installer"):
                if reuse:
                    print("前回の試験に合格したブラウザと一致しました。再ビルドを省き、自動試験を実行します。")
                else:
                    with build_environment(work, system, paths):
                        receipt = rebuild(work, system, args.jobs or (2 if system == "win32" else None))
                if args.action == "installer":
                    import bundle
                    check_staged = partial(check, npm=npm, crx=args.crx)
                    output = bundle.package(work, system, LABEL[system], check_staged, setup=True)
                    record_engine(work, receipt)
                    if args.open_installer:
                        if system == "win32":
                            os.startfile(str(output))
                        else:
                            subprocess.run(["open", output], check=True)
                    return
                print("Porta AC07 BEGIN", flush=True)
                print("Porta engine " + ("reused" if reuse else "rebuilt"), flush=True)
            elif args.action == "passkey":
                verify_browser(binary, system)
                lab = common.copy_lab(work, npm)
                return common.run(lab, "node", "tests/partitions/manual.cjs", binary, work / "manual-profile")
            elif args.action == "package":
                import bundle
                return bundle.package(work, system, LABEL[system], partial(check, npm=npm))
            check(work, binary, system, npm=npm, worker_only=args.worker_only, crx=args.crx)
            record_engine(work, receipt)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Porta の処理を停止しました。{error}")
