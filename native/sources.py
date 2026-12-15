"""Assemble the desktop patch series against the pinned, unmodified Git blobs."""
import hashlib
from pathlib import Path
import posixpath
import subprocess
import sys
import tempfile

from run import HERE, SOURCES, VERSION, download

PATCHES = [HERE / (name + ".patch") for name in (
    "chromium", "independent-tabs", "porta-shell", "session-tabs", "session-links", "session-bar"
)] + [Path(__file__).with_name("caption.patch")]
WINDOWS_PATCHES = [*PATCHES, Path(__file__).with_name("windows-acl.patch")]
HASHES = {posixpath.normpath("chrome/browser/ui/" + key): value for key, value in SOURCES.items()}
HASHES["testing/scripts/common.py"] = "5260da3b661b5ec14ae76064d74ea183f7a4dcffa158ba68e8a98bce045c318d"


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
    return originals


def install(src, clean, originals):
    changes = {}
    for name, original in originals.items():
        target = src / name
        actual, wanted = target.read_bytes(), (clean / name).read_bytes()
        if target.is_symlink() or actual not in (original, wanted):
            raise RuntimeError(f"既存の変更を保護するため停止しました。{target}")
        if actual != wanted:
            changes[target] = wanted
    for target, content in changes.items():
        target.write_bytes(content)
    return len(changes)


def patch_checkout(src, system):
    with tempfile.TemporaryDirectory(prefix="porta-patch-") as directory:
        clean = Path(directory)
        originals = assemble(clean, src, patches=WINDOWS_PATCHES if system == "win32" else PATCHES)
        print("更新ファイル数", install(src, clean, originals))


def verify():
    with tempfile.TemporaryDirectory(prefix="porta-patch-") as directory:
        clean = Path(directory)
        originals = assemble(clean, patches=WINDOWS_PATCHES)
        subprocess.run([sys.executable, "-X", "utf8", "-B", Path(__file__).with_name("check_acl.py"),
                        clean / "testing/scripts/common.py"], check=True)
        for patch in reversed(WINDOWS_PATCHES):
            subprocess.run(["git", "apply", "--reverse", patch], cwd=clean, check=True)
        if any((clean / name).read_bytes() != data for name, data in originals.items()):
            raise RuntimeError("Native patch reversal failed")
        print(f"PASS native patches on Chromium {VERSION} ({len(originals)} files, source only)")
