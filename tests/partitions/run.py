"""Stock Chrome for Testing control or strict acceptance test of a local build."""
import argparse
import base64
import hashlib
import posixpath
from pathlib import Path
import platform
import runpy
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
VERSION = "156.0.8078.80"
SOURCES = {
    "../extensions/extension_tab_util.cc": "33fd97e60845e9fbbef192e04e874fe115a7f07d7fcfba0e29e7fd53c8907815",
    "browser_commands.cc": "de20f2ef2252b2511e0a5a50dac1341e462b0be91beb6bc666dac515c603f10a",
    "browser_tabstrip.h": "5922f9df86d514895e01eff0ae08fa3467f7abadc24ca44e3a3e94f48fd50565",
    "views/frame/layout/browser_view_layout_delegate_impl.cc": "608453bf6a67f0f6eea0fb5d08b80d6177a7ec8983b54b2934fcd899f8574b60",
    "views/frame/browser_view.h": "0672990c45e87d45d3b0918a1fa46d14b1de078203f93c9d8ba0bd42036af766",
    "views/frame/browser_view.cc": "1f50fd9bd07c94240a180e004fdec4469356f256fc936936363541f740942e0a",
    "browser_tabstrip.cc": "1c881d1189eaaaa91ce7c24c432b67ddb1fb802655a8c5c17c19b7a40d55e5c8",
    "navigator/browser_navigator.cc": "97e34edc3add4fa7fdebee8250ff6148c86b2db14af83202109a1fe48e4ee166",
    "navigator/browser_navigator_params.h": "4b8c40a70ecc29d49eb2c0018a5ce05967eab2d610f7118c4c421030679b35b9",
    "startup/startup_browser_creator_impl.cc": "c91a60167e21e1cc78d724306d724e586bb872f24adb8efb7a9655b1791c4c3d",
}
TARGETS = {
    ("win32", "amd64"): ("win64", "16edb57d6107bf1c48a7c149b8d78b155fe614410093796dd72441fd6640540f", "chrome.exe"),
    ("darwin", "arm64"): ("mac-arm64", "8bc590d1b1acac042a000234c768f31830f25a3983a83ed5e067114c87c4cad1",
                          "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
    ("linux", "x86_64"): ("linux64", "b711c720f774be355197f32edf37e0651418ba036d92446ee2da19ac017540a7", "chrome"),
}


def download(url, path, digest, encoded=False):
    subprocess.run(["curl", "--proto", "=https", "--retry", "2", "--max-time", "180",
                    "-fsSL", url, "-o", path], check=True)
    if encoded:
        path.write_bytes(base64.b64decode(path.read_bytes()))
    with path.open("rb") as src:
        checksum = hashlib.sha256()
        for chunk in iter(lambda: src.read(1024 * 1024), b""):
            checksum.update(chunk)
        if checksum.hexdigest() != digest:
            raise RuntimeError(f"Unexpected download: {path.name}")


def check_patch(root):
    origin = f"https://chromium.googlesource.com/chromium/src/+/refs/tags/{VERSION}/"
    for name, digest in SOURCES.items():
        path = posixpath.normpath("chrome/browser/ui/" + name)
        dest = root / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        download(origin + path + "?format=TEXT", dest, digest, encoded=True)
    patches = [HERE / "chromium.patch", HERE / "independent-tabs.patch", HERE / "porta-shell.patch",
               HERE / "session-tabs.patch"]
    for patch in patches:
        subprocess.run(["git", "apply", "--check", patch], cwd=root, check=True)
        subprocess.run(["git", "apply", patch], cwd=root, check=True)
    for patch in reversed(patches):
        subprocess.run(["git", "apply", "--reverse", "--check", patch], cwd=root, check=True)
        subprocess.run(["git", "apply", "--reverse", patch], cwd=root, check=True)
    for name, digest in SOURCES.items():
        if hashlib.sha256((root / "chrome/browser/ui" / name).read_bytes()).hexdigest() != digest:
            raise RuntimeError(f"Patch reversal did not restore {name}")
    print(f"PASS all four patches apply and reverse on {VERSION} (source check only)", flush=True)


def check_session_upgrade(root):
    from build_local import apply_patches

    def snapshot():
        return {name: (root / "chrome/browser/ui" / name).read_bytes() for name in SOURCES}

    apply_patches(root)
    expected = snapshot()
    subprocess.run(["git", "apply", "--reverse", HERE / "session-tabs.patch"], cwd=root, check=True)
    apply_patches(root)
    if snapshot() != expected:
        raise RuntimeError("Session upgrade differs from clean install")
    apply_patches(root)
    if snapshot() != expected:
        raise RuntimeError("Session patch reapplication changed the source")
    print("PASS session upgrade and reapplication (source check only)", flush=True)


def stock(root):
    target, digest, executable = TARGETS[(sys.platform, platform.machine().lower())]
    url = f"https://storage.googleapis.com/chrome-for-testing-public/{VERSION}/{target}/chrome-{target}.zip"
    archive = root / "browser.zip"
    download(url, archive, digest)
    if sys.platform == "win32":
        with zipfile.ZipFile(archive) as package:
            package.extractall(root)
        # Python 3.13 restricts temporary folders on Windows. Only the unpacked
        # browser needs AppContainer read/execute access, never its profile.
        subprocess.run(["icacls", root / f"chrome-{target}", "/grant",
                        "*S-1-15-2-1:(OI)(CI)RX", "*S-1-15-2-2:(OI)(CI)RX"],
                       check=True)
    else:
        subprocess.run(["unzip", "-q", archive, "-d", root], check=True)
    return root / f"chrome-{target}" / executable


def install_official(root):
    # Use the same pinned CRX verifier as the Electron lab. Both scripts are
    # named run.py, so importing by basename can silently load this module.
    verifier = runpy.run_path(str(HERE.parent / "extension/run.py"))
    verifier["unpack"](root)


def check_browser(root, binary, mode, core_only=False):
    # Each invocation creates its own disposable profile, including a restart.
    command = ["node", HERE / "check.cjs", mode, binary]
    subprocess.run([*command, "--core-only"], timeout=180, check=True)
    print(f"PASS {mode} core (1Password not loaded)", flush=True)
    if core_only:
        return
    print("Checking pinned 1Password distribution before the second run", flush=True)
    install_official(root)
    subprocess.run([*command, root / "unpacked"], timeout=180, check=True)
    print(f"PASS {mode} with 1Password worker (vault authentication not tested)", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--check-patch", action="store_true")
    modes.add_argument("--kit", action="store_true")
    modes.add_argument("--stock", action="store_true")
    modes.add_argument("--isolated", type=Path, metavar="PATCHED_CHROMIUM")
    parser.add_argument("--core-only", action="store_true",
                        help="Check storage, popups and virtual WebAuthn without the Web Store")
    args = parser.parse_args()
    if args.core_only and not (args.isolated or args.stock):
        parser.error("--core-only requires --stock or --isolated")
    with tempfile.TemporaryDirectory(prefix="porta-chromium-") as tmp:
        root = Path(tmp).resolve()
        if args.check_patch:
            check_patch(root)
            if sys.platform == "linux":
                check_session_upgrade(root)
        elif args.kit:
            subprocess.run(["node", HERE.parent / "passkey-lab/ui-test.cjs", stock(root)],
                           timeout=90, check=True)
        else:
            binary = stock(root) if args.stock else args.isolated.resolve(strict=True)
            check_browser(root, binary, "stock" if args.stock else "isolated", args.core_only)
