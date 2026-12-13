"""Offline Electron compatibility observations. Use a disposable machine without accounts."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

repo = Path(__file__).resolve().parents[2]
electron = Path(subprocess.check_output(["node", "-p", "require('electron')"], cwd=repo, text=True).strip().splitlines()[-1])
url = ("https://clients2.google.com/service/update2/crx?response=redirect&prodversion=156.0.8078.129"
       "&acceptformat=crx3&x=id%3Daeblfdkhhhdcdjpifhhbdiojplfjncoa%26installsource%3Dondemand%26uc")
digest = "d4100ee3b68a85f0a8b31a90943c41e9ea76a073929c7bd4a466460242a96e65"

with tempfile.TemporaryDirectory(prefix="porta-extension-") as directory:
    root = Path(directory)
    for mode in ("control", "standard", "adapter", "namespaces"):
        if mode == "standard":
            crx = root / "extension.crx"
            subprocess.run(["curl", "-fsSL", "--proto", "=https", "--max-time", "90",
                            "--max-filesize", "30000000", "-o", str(crx), url], check=True)
            if hashlib.sha256(crx.read_bytes()).hexdigest() != digest:
                raise RuntimeError("Unreviewed Web Store download. Stopping before extraction.")
            with zipfile.ZipFile(crx) as package:
                package.extractall(root / "unpacked")
        (root / mode).mkdir()
        print("Starting", mode, flush=True)
        env = {**os.environ, "PORTA_EXTENSION_LAB": json.dumps(dict(mode=mode, root=directory))}
        run = subprocess.run([str(electron), "--disable-background-networking",
                              "--host-resolver-rules=MAP * ~NOTFOUND", "--user-data-dir="+str(root/mode),
                              str(Path(__file__).with_name("probe.cjs").resolve())],
                             cwd=repo, env=env, timeout=90, capture_output=True, text=True, errors="replace")
        for line in (run.stdout+"\n"+run.stderr).splitlines():
            if line.startswith(("CONTROL:", "OBSERVATION ")) or "Service worker registration failed" in line or "Permission '" in line:
                print(line.strip())
        if run.returncode:
            print(run.stderr[-1500:])
            run.check_returncode()
