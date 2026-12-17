"""The packaged launcher and source previews share one isolated profile per OS."""
from contextlib import contextmanager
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


def start(binary):
    system = host()
    validate(binary, system)
    root = profile_dir(system)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with exclusive(root / ".launcher.lock"):
        workspace.launch(binary, root / "tabs-profile")


def smoke():
    # Exercise bundled resources without opening a real or existing profile.
    with tempfile.TemporaryDirectory() as directory, workspace.serve(True, shell=True) as origin:
        profile = Path(directory).resolve() / "profile"
        folder = workspace.sidebar.prepare(profile, origin, True, shell=True)
        if not (folder / "tabbar.html").is_file() or not (folder / "panel.html").is_file():
            raise RuntimeError("Porta UI が見つかりません。")


def main():
    if sys.argv[1:] == ["--check-assets"]:
        return smoke()
    try:
        system = host()
        if system == "win32":
            # Don't let the PyInstaller loader change DLL resolution in Chromium.
            import ctypes
            if not ctypes.windll.kernel32.SetDllDirectoryW(None):
                raise ctypes.WinError()
        start(packaged(Path(sys.executable).resolve(), system))
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        message = f"Porta を起動できませんでした。\n{error}"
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
