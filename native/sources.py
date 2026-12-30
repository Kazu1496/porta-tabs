"""Assemble the desktop patch series against the pinned, unmodified Git blobs."""
import hashlib
from pathlib import Path
import posixpath
import subprocess
import sys
import tempfile

from run import HERE, SOURCES, VERSION, download

PATCHES = [HERE / (name + ".patch") for name in (
    "chromium", "independent-tabs", "porta-shell", "session-tabs", "session-links", "session-bar",
    "caption", "compact-frame",
)]
NATIVE = Path(__file__).parent
SAVED = NATIVE / "saved-sessions.patch"
STARTUP = NATIVE / "startup-frame.patch"
WIN_ICON = NATIVE / "windows-icon.patch"
MAC_ICON = NATIVE / "mac-icon.patch"
SIDEBAR = HERE / "sidebar.patch"
WINDOWS_PATCHES = [*PATCHES, SAVED, STARTUP, SIDEBAR, NATIVE / "windows-acl.patch", WIN_ICON]
MAC_PATCHES = [*PATCHES, SAVED, STARTUP, SIDEBAR, MAC_ICON]
ICON_INPUTS = {
    WIN_ICON: "chrome/app/porta.ico",
    MAC_ICON: "chrome/app/porta.icns",
}

HASHES = {posixpath.normpath("chrome/browser/ui/" + key): value for key, value in SOURCES.items()}
HASHES["testing/scripts/common.py"] = "5260da3b661b5ec14ae76064d74ea183f7a4dcffa158ba68e8a98bce045c318d"


HASHES.update({
    "chrome/app/chrome_exe.rc": "2ad48370adfcc2a4406132ca559773ec75cbc04a84e66111b5b0133cd9e1dca0",
    "chrome/app/chrome_dll.rc": "a9c034c151c9aaba5f3b2a60669b73ecfc2ec119613d669fc1cbf68987ecf399",
    "chrome/browser/ui/views/frame/browser_window_property_manager_win.cc": "1cfde103e2e5b602519e10ba9d123932e10a4b7a922da05cc6ba5bd2d96ea92a",
    "chrome/BUILD.gn": "2948066d8d6f3a5de35a6bf1ced0edc8274e862b4b4da525f0afa59a0f56cb6b",
    "chrome/app/chrome_main_mac.mm": "4c6d0561bd0dcca14f2b9f78dba76002e76e0b472933c3ccee00546bc7e2b250",
    "chrome/app/app-Info.plist": "b9086affccae0673758bbf886e836ad637e4bc9b37849498498a06f69c8edba5",
})


def series(system):
    return WINDOWS_PATCHES if system == "win32" else MAC_PATCHES


def icons(patches):
    return {name: NATIVE / "assets" / Path(name).name
            for patch, name in ICON_INPUTS.items() if patch in patches}


def files(patches=PATCHES):
    return sorted({line.split(" b/")[1] for patch in patches
                   for line in patch.read_text(encoding="utf8").splitlines()
                   if line.startswith("diff --git a/")})


def assemble(clean, src=None, *, patches=PATCHES):
    originals = {}
    for name in files(patches):
        expected = HASHES[name]
        path = clean / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if src is None:
            url = f"https://chromium.googlesource.com/chromium/src/+/refs/tags/{VERSION}/{name}?format=TEXT"
            download(url, path, expected, encoded=True)
        else:
            blob = subprocess.check_output(["git", "show", "HEAD:" + name], cwd=src)
            if hashlib.sha256(blob).hexdigest() != expected:
                raise RuntimeError(f"Chromium のソースが一致しません。{name}")
            path.write_bytes(blob)
        originals[name] = path.read_bytes()
    for patch in patches:
        subprocess.run(["git", "apply", "--whitespace=error", patch], cwd=clean, check=True)
    # Stage dedicated resources next to the .rc inputs. Never overwrite the
    # upstream icons, nor a file from an unrelated checkout.
    for name, asset in icons(patches).items():
        (clean / name).write_bytes(asset.read_bytes())
        originals[name] = None
    return originals


# The only previous desktop files that overlap the compact frame patch.
# Permit incremental builds from the released source, never arbitrary edits.
PREVIOUS_FRAME = {
    "chrome/browser/ui/views/frame/browser_view.cc":
        "41afd7d010734e2a38829e34885b9d49ac04ee89e5214677853c005bf275f0c8",
    "chrome/browser/ui/views/frame/layout/browser_view_layout_delegate_impl.cc":
        "cd37c78aa9eecd74619ce7fa389c0a3c6e1492debe5792c6b0fb7702375dc44b",
}
COMPACT_FRAME = {
    "chrome/browser/ui/browser_tabstrip.cc": "c8413cc6980dba7995b5bcd2416d4cbd62cd2a8ce0197704a2abd81e66da1c10",
    "chrome/browser/ui/browser_tabstrip.h": "c82f7e210a307d0bd0d519469d9e76777a33bc093000d2df65d832734bf08d46",
    "chrome/browser/ui/views/frame/browser_view.cc": "5609b698a144d6d3d46ddb5475264ee95d16c1c1c7f717f3260aeccb490490ad",
    "chrome/browser/ui/navigator/browser_navigator_params.h": "551649c191abf4a0ea22da4c371eed277217dfec75bf5d5631d902c240cd3d25",
}
SAVED_FRAME = {
    "chrome/browser/ui/views/frame/browser_view.cc": "f05e98ae0fc49de81fd4eebe33e2abfe806cf8b3a5a7f29cb09a8b22127ad00b",
}


STARTUP_FRAME = {
    "chrome/browser/ui/views/frame/browser_view.cc": "58b2ccf54bb470ed6526cb91b2cc4b1014981fb7960ae84c8710dfb81d9d89f8",
}


def install(src, clean, originals):
    changes = {}
    for name, original in originals.items():
        target = src / name
        actual = target.read_bytes() if original is not None or target.exists() else None
        wanted = (clean / name).read_bytes()
        if target.is_symlink() or (actual not in (original, wanted) and
                                   hashlib.sha256(actual).hexdigest() not in
                                   (PREVIOUS_FRAME.get(name), COMPACT_FRAME.get(name), SAVED_FRAME.get(name),
                                    STARTUP_FRAME.get(name))):
            raise RuntimeError(f"既存の変更を保護するため停止しました。{target}")
        if actual != wanted:
            changes[target] = wanted
    for target, content in changes.items():
        target.write_bytes(content)
    return len(changes)


def patch_checkout(src, system):
    with tempfile.TemporaryDirectory(prefix="porta-patch-") as directory:
        clean = Path(directory)
        originals = assemble(clean, src, patches=series(system))
        print("更新ファイル数", install(src, clean, originals))


def verify():
    with tempfile.TemporaryDirectory(prefix="porta-patch-") as directory:
        clean = Path(directory)
        combined = [*WINDOWS_PATCHES, MAC_ICON]
        originals = assemble(clean, patches=combined)
        subprocess.run([sys.executable, "-X", "utf8", "-B", Path(__file__).with_name("check_acl.py"),
                        clean / "testing/scripts/common.py"], check=True)
        if sys.platform == "linux":
            subprocess.run([sys.executable, "-B", NATIVE.parent / "browser/startup_frame_test.py",
                            clean / "chrome/browser/ui/views/frame/browser_view.cc"], check=True)
        # Reconstruct each supported predecessor without touching a user's checkout.
        for version, patches in (("startup", []), ("saved", [STARTUP]), ("compact", [STARTUP, SAVED]),
                                 ("classic", [STARTUP, SAVED, HERE / "compact-frame.patch"])):
            previous = clean / version
            subset = {name: originals[name] for name in COMPACT_FRAME.keys() | PREVIOUS_FRAME.keys() | set(files([SIDEBAR]))}
            for name in subset:
                path = previous / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes((clean / name).read_bytes())
            for patch in [SIDEBAR, *patches]:
                subprocess.run(["git", "apply", "--reverse", patch], cwd=previous, check=True)
            expected = sum((previous / name).read_bytes() != (clean / name).read_bytes() for name in subset)
            if (not expected or install(previous, clean, subset) != expected or
                    install(previous, clean, subset) != 0):
                raise RuntimeError("Incremental frame upgrade failed")
            print("PASS native frame upgrade and repeat install")
        for name, asset in icons(combined).items():
            if (clean / name).read_bytes() != asset.read_bytes():
                raise RuntimeError(f"Icon staging failed: {name}")
            del originals[name]
        for patch in reversed(combined):
            subprocess.run(["git", "apply", "--reverse", patch], cwd=clean, check=True)
        if any((clean / name).read_bytes() != data for name, data in originals.items()):
            raise RuntimeError("Native patch reversal failed")
        print(f"PASS native patches on Chromium {VERSION} ({len(originals)} files, source only)")
