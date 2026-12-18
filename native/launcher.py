"""The packaged launcher and source previews share one isolated profile per OS."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import platform
import struct
import subprocess
import sys
import tempfile

if not getattr(sys, "frozen", False):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "browser"))
import workspace
from updates import Updates
from release_update import ReleaseUpdate


def host():
    machine = platform.machine().lower()
    if sys.platform == "win32" and machine in ("amd64", "x86_64") and sys.maxsize > 2**32:
        return "win32"
    if sys.platform == "darwin" and machine == "arm64":
        return "darwin"
    raise RuntimeError("Windows x64 または Apple シリコン Mac のネイティブ環境で実行してください。")


def browser(root, system):
    if system == "win32":
        return root / "chrome.exe"
    return root / "Chromium.app/Contents/MacOS/Chromium"


def packaged(exe, system):
    root = exe.parent / "engine" if system == "win32" else exe.parents[1] / "Frameworks"
    return browser(root, system)


def profile_dir(system):
    if system == "win32":
        root = Path(os.environ.get("LOCALAPPDATA", ""))
        if not root.is_absolute():
            raise RuntimeError("LOCALAPPDATA を確認してください。")
    else:
        root = Path.home() / "Library/Application Support"
    return (root / "Porta/ChromiumPreview").resolve()


def validate(binary, system):
    # The builds are deliberately single-architecture. Reject x86 and Rosetta.
    with binary.open("rb") as stream:
        if system == "win32":
            header = stream.read(64)
            if len(header) == 64 and header.startswith(b"MZ"):
                stream.seek(struct.unpack_from("<I", header, 60)[0])
                if stream.read(6) == b"PE\0\0\x64\x86":
                    return
        elif stream.read(8) == struct.pack("<II", 0xfeedfacf, 0x0100000c):
            return
    raise RuntimeError(f"実行ファイルの形式または CPU が一致しません。{binary}")


@contextmanager
def exclusive(path):
    # Lock before regenerating config.js. Chromium's own profile lock comes later.
    with path.open("a+b") as lock:
        try:
            if sys.platform == "win32":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError("Porta が使用中です。既存のウィンドウやビルドを確認してください。") from error
        yield


def start(binary, *, provider=None):
    system = host()
    validate(binary, system)
    root = profile_dir(system)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    updates = Updates(provider) if provider else None
    with exclusive(root / ".launcher.lock"):
        try:
            workspace.launch(binary, root / "tabs-profile", updates=updates)
        except BaseException:
            if updates:
                updates.close(False)
            raise
        return updates.close(True) if updates else None


def smoke():
    # Exercise bundled resources without opening a real or existing profile.
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory).resolve()
        updates = Updates(ReleaseUpdate(sys.platform, root / "Updates"))
        extension = workspace.sidebar.extension_id(root / "porta-sidebar")
        with workspace.serve(True, shell=True, updates=updates, extension_id=extension) as origin:
            folder = workspace.sidebar.prepare(root / "profile", origin, True, shell=True, updates=updates)
            config = (folder / "config.js").read_text(encoding="utf-8")
            data = json.loads(config.removeprefix("const config = ").removesuffix(";"))
            if (not (folder / "tabbar.html").is_file()
                    or b'id="updateAction"' not in (folder / "panel.html").read_bytes()
                    or data.get("updates") != updates.config()):
                raise RuntimeError("Porta UI または更新機能が見つかりません。")


def main():
    if sys.argv[1:] == ["--check-assets"]:
        return smoke()
    step = "起動"
    try:
        system = host()
        if system == "win32":
            # Don't let the PyInstaller loader change DLL resolution in Chromium.
            import ctypes
            if not ctypes.windll.kernel32.SetDllDirectoryW(None):
                raise ctypes.WinError()
        provider = ReleaseUpdate(system, profile_dir(system).parent / "Updates")
        candidate = start(packaged(Path(sys.executable).resolve(), system), provider=provider)
        if candidate:
            step = "更新"
            provider.apply(candidate)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        message = f"Porta を{step}できませんでした。\n{error}"
        if sys.platform == "win32":
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, message, "Porta", 0x10)
        elif sys.platform == "darwin":
            subprocess.run(["/usr/bin/osascript", "-e", "on run argv", "-e",
                            'display alert "Porta" message (item 1 of argv) as critical',
                            "-e", "end run", message], check=False)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
