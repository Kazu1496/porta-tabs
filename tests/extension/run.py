"""Verify and extract a pinned official 1Password CRX for disposable browser tests."""

import hashlib
import io
import json
import subprocess
import zipfile

URL = (
    "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=156.0.8078.129"
    "&acceptformat=crx3&x=id%3Daeblfdkhhhdcdjpifhhbdiojplfjncoa%26installsource%3Dondemand%26uc"
)
# Only exact CRX3 files with reviewed signatures and developer IDs are accepted.
REVIEWED_CRXS = {
    "d4100ee3b68a85f0a8b31a90943c41e9ea76a073929c7bd4a466460242a96e65": "8.12.48.25",
    "41b762541688473827161d97fc39f446e8806e46879a49bba49555375309ae89": "8.12.50.20",
}
MAX_BYTES = 30_000_000


def unpack(root):
    crx = root / "extension.crx"
    subprocess.run(
        ["curl", "-fsSL", "--proto", "=https", "--max-time", "90",
         "--max-filesize", str(MAX_BYTES), "-o", str(crx), URL],
        check=True,
    )
    return unpack_verified(crx, root)


def unpack_verified(crx, root):
    if not crx.is_file():
        raise RuntimeError("1Password CRX file not found")
    with crx.open("rb") as source:
        data = source.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise RuntimeError("1Password CRX exceeds the test package size limit")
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
