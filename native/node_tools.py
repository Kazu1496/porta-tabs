"""Node and npm for the native test harness, scoped to this Porta invocation."""
from contextlib import contextmanager
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

from run import download

VERSION = "24.22.3"
# https://nodejs.org/dist/v24.22.3/SHASUMS256.txt
RELEASES = {
    "win32": ("win-x64", ".zip", "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f"),
    "darwin": ("darwin-arm64", ".tar.gz", "ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd"),
}


def folder(work, system):
    return work / f"node-v{VERSION}-{RELEASES[system][0]}"


def executables(root, system):
    if system == "win32":
        return root / "node.exe", root / "npm.cmd"
    return root / "bin/node", root / "bin/npm"


def available(node, npm):
    if not node or not npm:
        return False
    env = {**os.environ, "PATH": str(Path(node).parent) + os.pathsep + os.environ.get("PATH", "")}

    def version(program):
        return subprocess.check_output([program, "--version"], env=env, stderr=subprocess.DEVNULL,
                                       text=True, timeout=15).strip()

    try:
        return version(node).startswith("v24.") and version(npm).split(".")[0].isdigit()
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return False


def find(work, system):
    root = folder(work, system)
    if root.exists():
        node, npm = executables(root, system)
        if not root.is_symlink() and node.is_file() and npm.is_file() and available(node, npm):
            return node, npm
        raise RuntimeError(f"Porta 専用 Node.js を確認できません。次のフォルダーを別名で退避して再実行してください。{root}")
    node = shutil.which("node.exe" if system == "win32" else "node")
    npm = shutil.which("npm.cmd" if system == "win32" else "npm")
    if available(node, npm):
        return Path(node), Path(npm)
    return None


def install(work, system):
    target = folder(work, system)
    _, extension, digest = RELEASES[system]
    name = target.name + extension
    print(f"テスト用に公式 Node.js {VERSION} と npm を取得します。保存先 {target}", flush=True)
    # The caller holds the build lock. Publish only a complete, verified tree.
    with tempfile.TemporaryDirectory(dir=work, prefix="node-") as tmp:
        stage = Path(tmp)
        archive = stage / name
        try:
            download(f"https://nodejs.org/dist/v{VERSION}/{name}", archive, digest)
        except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
            raise RuntimeError("Node.js の取得または照合に失敗しました。nodejs.org への接続を確認して再実行するか、"
                               f"既存の Node.js 24 と npm を利用できる環境で実行してください。{error}") from error
        if system == "win32":
            with zipfile.ZipFile(archive) as package:
                package.extractall(stage)
        else:
            with tarfile.open(archive, "r:gz") as package:
                package.extractall(stage, filter="data")
        unpacked = stage / target.name
        if not available(*executables(unpacked, system)):
            raise RuntimeError("取得した Node.js または npm を起動できません。実行環境を確認してください。")
        unpacked.rename(target)
    return executables(target, system)


@contextmanager
def use(work, system):
    node, npm = find(work, system) or install(work, system)
    print(f"テスト用 Node.js   {node}\nnpm   {npm}", flush=True)
    # Nested Python and Node test runners also invoke node by name.
    previous = {key: os.environ.get(key) for key in ("PATH", "npm_config_cache")}
    os.environ["PATH"] = str(node.parent) + os.pathsep + (previous["PATH"] or "")
    os.environ.setdefault("npm_config_cache", str(work / "npm-cache"))
    try:
        yield npm
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
