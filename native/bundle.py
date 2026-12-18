"""Stage the platform runtime, check the actual staged browser, then archive it."""
import argparse
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile

import installer
import launcher
from updates import APP_VERSION

ROOT = Path(__file__).resolve().parents[1]


def resources():
    for name in ("home.html", "home.js", "legacy.html", "panel.html", "strip.html",
                 "sections.js", "section-editor.js", "sessions.js", "restore.js", "tabbar.html", "tabbar.css",
                 "tabbar.js", "worker.js"):
        yield ROOT / "browser" / name
    yield from launcher.workspace.sidebar.ASSETS.values()


def freeze(stage, system, python=None):
    win = system == "win32"
    command = [python or sys.executable, "-m", "PyInstaller", "--onedir", "--windowed", "--noupx",
               "--name", "Porta", "--paths", ROOT / "browser",
               "--icon", ROOT / "native/assets" / ("porta.ico" if win else "porta.icns")]
    if system == "darwin":
        command.extend(["--osx-bundle-identifier", "io.porta.chromium.preview", "--target-arch", "arm64"])
    for path in resources():
        command.extend(["--add-data", f"{path}:{path.parent.relative_to(ROOT).as_posix()}"])
    subprocess.run([*command, ROOT / "native/launcher.py"], cwd=stage, check=True)
    path = stage / "dist" / ("Porta.app" if system == "darwin" else "Porta")
    if system == "darwin":
        return path, path / "Contents/MacOS/Porta"
    return path, path / ("Porta.exe" if win else "Porta")


def smoke(exe):
    subprocess.run([exe, "--check-assets"], timeout=45, check=True)
    print("PASS packaged Porta home, sidebar and session tab resources")


def package(work, system, label, check, *, setup=False):
    src = work / "src"
    out = src / "out/Porta"
    win = system == "win32"
    with tempfile.TemporaryDirectory(dir=work, prefix="staging-") as tmp:
        stage = Path(tmp)
        python = installer.packaging_python(stage, system) if setup else None
        app, exe = freeze(stage, system, python)
        if win:
            # Use the same runtime manifest and archiver as Chromium's installer.
            extractor = src / "third_party/lzma_sdk/bin/host_platform/7za.exe"
            subprocess.run([extractor, "x", out / "chrome.7z", "-o" + str(stage)], check=True)
            (stage / "Chrome-bin").rename(app / "engine")
        else:
            subprocess.run(["ditto", out / "Chromium.app", app / "Contents/Frameworks/Chromium.app"], check=True)
            info = app / "Contents/Info.plist"
            plist = plistlib.loads(info.read_bytes())
            plist["CFBundleShortVersionString"] = plist["CFBundleVersion"] = APP_VERSION
            plist["LSUIElement"] = True  # Chromium owns the visible app window.
            info.write_bytes(plistlib.dumps(plist))
            subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
            subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
        installer.verify_icons(exe, system)
        smoke(exe)
        if win:
            launcher.prepare_windows_engine(exe)
            print("PASS Porta Windows AppContainer access (engine)", flush=True)
        check(work, launcher.packaged(exe, system), system)
        if setup:
            artifact = installer.create(stage, app, system)
            output = artifact.replace(work / artifact.name)
            print("インストーラーを作成しました。", output, flush=True)
            return output
        archive = stage / f"Porta-Native-{label}.zip"
        if win:
            (app / ".porta-portable").touch()
            shutil.make_archive(str(archive.with_suffix("")), "zip", app.parent, app.name)
        else:
            subprocess.run(["ditto", "-c", "-k", "--keepParent", app, archive], check=True)
        archive.replace(work / archive.name)
        print("開発用 ZIP", work / archive.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--smoke", action="store_true", required=True)
    parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="porta-pack-") as tmp:
        smoke(freeze(Path(tmp), sys.platform)[1])
