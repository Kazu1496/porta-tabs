"""Measure extension startup on a disposable runner without a logged-in account."""

import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

REPO = Path(__file__).resolve().parents[2]
URL = (
    "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=156.0.8078.129"
    "&acceptformat=crx3&x=id%3Daeblfdkhhhdcdjpifhhbdiojplfjncoa%26installsource%3Dondemand%26uc"
)
# Only exact CRX3 files with reviewed signatures and developer IDs are accepted.
REVIEWED_CRXS = {
    "d4100ee3b68a85f0a8b31a90943c41e9ea76a073929c7bd4a466460242a96e65": "8.12.48.25",
    "41b762541688473827161d97fc39f446e8806e46879a49bba49555375309ae89": "8.12.50.20",
}


def unpack(root):
    crx = root / "extension.crx"
    subprocess.run(
        ["curl", "-fsSL", "--proto", "=https", "--max-time", "90",
         "--max-filesize", "30000000", "-o", str(crx), URL],
        check=True,
    )
    return unpack_verified(crx, root)


def unpack_verified(crx, root):
    data = crx.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    version = REVIEWED_CRXS.get(digest)
    if not version:
        raise RuntimeError(f"Unreviewed Web Store download. Stopping before extraction. SHA-256 {digest}")
    # Extract exactly the bytes we verified, even for a cached CRX.
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        if json.loads(package.read("manifest.json"))["version"] != version:
            raise RuntimeError("Unexpected 1Password manifest version")
        package.extractall(root / "unpacked")
    print(f"Verified 1Password CRX {version}", flush=True)
    return version


def observe(electron, root, mode):
    profile = root / mode
    profile.mkdir()
    print("Starting", mode, flush=True)
    config = json.dumps(dict(mode=mode, root=str(root)))
    run = subprocess.run(
        [electron, "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND",
         f"--user-data-dir={profile}", Path(__file__).with_name("probe.cjs").resolve()],
        cwd=REPO, env={**os.environ, "PORTA_EXTENSION_LAB": config},
        timeout=90, capture_output=True, text=True, errors="replace",
    )
    # Do not upload browser profiles or raw application/extension logs.
    marker = "CONTROL:" if mode == "control" else "OBSERVATION "
    messages = [line for line in (run.stdout + "\n" + run.stderr).splitlines() if line.startswith(marker)]
    if run.returncode or len(messages) != 1:
        raise RuntimeError(f"No complete observation for {mode} (exit {run.returncode})")
    print(messages[0])
    if "Service worker registration failed. Status code: 15" in run.stderr:
        print("Worker registration failed (15)")


def main():
    # A clean npm install can print download progress before the executable path.
    electron = subprocess.check_output(
        ["node", "-p", "require('electron')"], cwd=REPO, text=True
    ).strip().splitlines()[-1]
    with tempfile.TemporaryDirectory(prefix="porta-extension-") as directory:
        root = Path(directory)
        observe(electron, root, "control")
        unpack(root)
        for mode in ("standard", "adapter", "namespaces"):
            observe(electron, root, mode)


if __name__ == "__main__":
    main()
