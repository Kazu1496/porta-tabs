"""Produce a personal installer from a tested, self-contained Porta bundle."""
import importlib.util
import mmap
from pathlib import Path
import plistlib
import shutil
import struct
import subprocess
import sys
import zipfile

import launcher
from updates import APP_VERSION

HERE = Path(__file__).parent
NSIS_URL = "https://downloads.sourceforge.net/project/nsis/NSIS%203/3.11/nsis-3.11.zip"
NSIS_SHA256 = "c7d27f780ddb6cffb4730138cd1591e841f4b7edb155856901cdf5f214394fa1"


def packaging_python(stage, system):
    if importlib.util.find_spec("PyInstaller"):
        return Path(sys.executable)
    print("パッケージ作成用の Python 環境を一時フォルダーに準備します。", flush=True)
    env = stage / "packaging"
    subprocess.run([sys.executable, "-m", "venv", env], check=True)
    python = env / ("Scripts/python.exe" if system == "win32" else "bin/python3")
    subprocess.run([python, "-m", "pip", "install", "--disable-pip-version-check",
                    "--only-binary=:all:", "-r", HERE / "requirements.txt"], check=True)
    return python


def verify_icons(exe, system):
    binary = launcher.packaged(exe, system)
    if system == "win32":
        # RC embeds the 256 px PNG from the ICO verbatim. Check the launcher,
        # the browser executable and the DLL used for window and Alt+Tab icons.
        ico = (HERE / "assets/porta.ico").read_bytes()
        size, offset = struct.unpack_from("<II", ico, 14)
        png = ico[offset:offset + size]
        if not png.startswith(b"\x89PNG\r\n\x1a\n") or len(png) != size:
            raise RuntimeError("Porta の ICO が不正です。")
        for path in (exe, binary, launcher.workspace.engine_image(binary, system)):
            with path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as image:
                if image.find(png) < 0:
                    raise RuntimeError(f"{path.name} のアイコンが古いため、メニュー I で差分更新してください。")
    else:
        icon = (HERE / "assets/porta.icns").read_bytes()
        for program in (exe, binary):
            contents = program.parents[1]
            info = plistlib.loads((contents / "Info.plist").read_bytes())
            name = info.get("CFBundleIconFile")
            if (info.get("CFBundleIconName") or not name or Path(name).name != name or
                    (contents / "Resources" / name).read_bytes() != icon):
                raise RuntimeError("Mac のアイコンが古いため、メニュー I で差分更新してください。")
    print("PASS Porta ランチャーと内蔵 Chromium のアイコン")


def compiler(stage):
    from run import download
    package = stage / "nsis.zip"
    download(NSIS_URL, package, NSIS_SHA256)
    with zipfile.ZipFile(package) as archive:
        archive.extractall(stage)
    return stage / "nsis-3.11/Bin/makensis.exe"


def removal_list(app):
    # Delete only paths shipped in the installer. Never recurse into a user's
    # installation folder or touch the separate ChromiumPreview profile.
    lines = []
    for path in sorted(app.rglob("*"), reverse=True):
        rel = str(path.relative_to(app)).replace("/", "\\")
        if path.is_symlink() or any(c in rel for c in '"$*?\r\n'):
            raise ValueError("パッケージに未対応のファイル名またはリンクが含まれています。")
        action = "RMDir" if path.is_dir() else "Delete"
        lines.append(f'{action} "$INSTDIR\\{rel}"')
    return "\n".join(lines) + "\n"


def windows(stage, app):
    script = stage / "setup.nsi"
    shutil.copyfile(HERE / "setup.nsi", script)
    shutil.copyfile(HERE / "assets/porta.ico", stage / "porta.ico")
    (stage / "remove.nsh").write_text(removal_list(app), encoding="utf-8-sig")
    print("Windows インストーラーの作成ツール（NSIS）を取得・検証しています。", flush=True)
    makensis = compiler(stage)
    print("Porta を圧縮してインストーラーを作成しています。完了まで数分かかる場合があります。", flush=True)
    # Use paths relative to the staging directory even for a Japanese source path.
    subprocess.run([makensis, "/INPUTCHARSET", "UTF8", "/V2", f"/DPORTA_VERSION={APP_VERSION}", script.name], cwd=stage, check=True)
    return stage / "Porta-Setup-Windows-x64.exe"


def mac(stage, app):
    # Only expose the finished app and the Applications link, not PyInstaller's
    # other dist output, the virtual environment, or any local profile.
    contents = stage / "image"
    contents.mkdir()
    app.rename(contents / "Porta.app")
    (contents / "Applications").symlink_to("/Applications", target_is_directory=True)
    output = stage / "Porta-macOS-arm64.dmg"
    subprocess.run(["hdiutil", "create", "-volname", "Porta", "-srcfolder", contents,
                    "-format", "UDZO", "-fs", "HFS+", output], check=True)
    subprocess.run(["hdiutil", "verify", output], check=True)
    return output


def create(stage, app, system):
    artifact = windows(stage, app) if system == "win32" else mac(stage, app)
    if not artifact.is_file() or not artifact.stat().st_size:
        raise RuntimeError("インストーラーが作成されませんでした。")
    return artifact
