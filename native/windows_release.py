"""Build a tagged Windows installer and publish it once to its stable release."""
import argparse
import ctypes
from dataclasses import dataclass
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))
import release_update as updater
from updates import REPOSITORY, UpdateError

NAME = updater.ARTIFACTS["win32"]
PREFIX = f"/repos/{REPOSITORY}"
STAGES = (
    "PASS packaged Porta home, sidebar and session tab resources",
    "PASS Porta Windows AppContainer access (engine)",
    "PASS Porta native frame,",
    "PASS isolated core (1Password not loaded)",
    "PASS isolated with 1Password worker (vault authentication not tested)",
)


@dataclass(frozen=True)
class Target:
    tag: str
    commit: str
    release_id: int


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, stderr=subprocess.DEVNULL)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def request(path, *, stream=None, size=None):
    """Stream directly to GitHub. Never send the token to an API-supplied URL."""
    upload = stream is not None
    host = "uploads.github.com" if upload else "api.github.com"
    headers = {"Authorization": "Bearer " + os.environ["GH_TOKEN"],
               "User-Agent": "Porta-Windows-Release", "Accept": "application/vnd.github+json"}
    if upload:
        headers.update({"Content-Type": "application/octet-stream", "Content-Length": str(size)})
    req = urllib.request.Request("https://" + host + PREFIX + path, data=stream, headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=900 if upload else 45) as response:
            require(response.status == (201 if upload else 200), "Unexpected GitHub response.")
            return json.loads(response.read(2 * 1024 * 1024))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"GitHub HTTP {exc.code} on {path}. Check the release before retrying.") from None


def value_at(commit, file, key):
    data = git("show", f"{commit}:{file}").decode("utf-8")
    match = re.findall(r'^' + key + r' = "([0-9.]+)"$', data, re.MULTILINE)
    require(len(match) == 1, f"Missing or ambiguous {key} in tagged source.")
    return match[0]


def local_query(path):
    result = subprocess.check_output([updater.github_cli(), "api", "--hostname", "github.com", path],
                                     cwd=ROOT, timeout=45)
    return json.loads(result)


def resolve(*, local=False):
    query = (lambda path: local_query(PREFIX + path)) if local else request
    data = query("/releases/latest")
    tag = data.get("tag_name")
    require(data.get("draft") is False and data.get("prerelease") is False
            and type(data.get("id")) is int and data["id"] > 0
            and isinstance(tag, str) and tag.startswith("v"), "Expected the latest stable release.")
    updater.version(tag[1:])
    ref = "refs/tags/" + tag
    obj = query("/git/ref/tags/" + tag)
    require(obj["ref"] == ref and obj["object"]["sha"] == git("rev-parse", ref).decode().strip(),
            "Tag changed since checkout.")
    commit = git("rev-parse", ref + "^{commit}").decode().strip()
    require(re.fullmatch("[0-9a-f]{40}", commit), "Invalid tagged commit.")
    # The workflow checks out main, including history. Refuse unrelated tags.
    git("merge-base", "--is-ancestor", commit, "HEAD")
    require(tag == "v" + value_at(commit, "native/updates.py", "APP_VERSION"),
            "Tag does not match the packaged Porta version.")
    if local:
        require(git("symbolic-ref", "--short", "HEAD").strip() == b"main"
                and git("rev-parse", "HEAD").decode().strip() == query("/commits/main")["sha"]
                and not git("status", "--porcelain", "--untracked-files=no"),
                "Use an unmodified checkout of the latest upstream main.")
    elif os.environ["GITHUB_EVENT_NAME"] == "release":
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
        require(event["release"]["id"] == data["id"] and os.environ["GITHUB_REF"] == ref
                and os.environ["GITHUB_SHA"] == commit, "Published release is no longer latest.")
    else:
        require(os.environ["GITHUB_EVENT_NAME"] == "workflow_dispatch"
                and os.environ["GITHUB_REF"] == "refs/heads/main", "Expected a main dispatch.")
    return Target(tag, commit, data["id"]), data


def existing(data):
    if any(a["name"].casefold() == NAME.casefold() for a in data["assets"]):
        return updater.select_release(data, "win32", current="0.0.0")
    return None


def output(**fields):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        for name, value in fields.items():
            print(f"{name}={value}", file=f)


def plan():
    target, data = resolve()
    print("Latest release", target.tag, target.commit)
    if existing(data):
        print("Existing Windows asset found. Skipping build and upload.")
        output(build="no")
        return
    require(not data.get("immutable"), "This release cannot accept new assets.")
    output(build="yes", tag=target.tag, commit=target.commit, release_id=target.release_id)


def checked_file(path):
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= updater.MAX_SIZE,
            "Missing or invalid Windows installer.")
    with path.open("rb") as stream:
        require(stream.read(2) == b"MZ", "Not a Windows executable.")
        stream.seek(60)
        stream.seek(int.from_bytes(stream.read(4), "little"))
        require(stream.read(4) == b"PE\0\0", "Invalid PE signature.")
        stream.seek(0)
        return hashlib.file_digest(stream, "sha256").hexdigest()


def staged_build(source, installer):
    before = installer.stat() if installer.exists() else None
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"}
    for name in ("GH_TOKEN", "GITHUB_TOKEN", "GITHUB_ENV", "GITHUB_OUTPUT", "GITHUB_PATH",
                 "GITHUB_STATE", "GITHUB_STEP_SUMMARY"):
        env.pop(name, None)
    # Do not run the installer. All tests use the staged browser and disposable profiles.
    cmd = [sys.executable, "-B", "native/build.py", "installer", "--jobs", "2"]
    stage = 0
    with subprocess.Popen(cmd, cwd=source, env=env, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, encoding="utf-8", errors="replace") as proc:
        for line in proc.stdout:
            if stage < len(STAGES) and line.startswith(STAGES[stage]):
                print(STAGES[stage], flush=True)
                stage += 1
            elif "Unreviewed Web Store download" in line:
                print("Unreviewed 1Password download. Do not bypass verification.", flush=True)
            elif "Virtual WebAuthn focus timeout" in line:
                print("Virtual WebAuthn lost focus. Keep the desktop unlocked.", flush=True)
    require(proc.returncode == 0 and stage == len(STAGES),
            f"Installer build failed or incomplete after {stage}/{len(STAGES)} checks.")
    require(installer.is_file() and (not before or before.st_ino != installer.stat().st_ino),
            "No fresh installer was produced.")


def pending():
    return Path(os.environ["RUNNER_TEMP"]) / f"porta-{os.environ['GITHUB_RUN_ID']}-{os.environ['GITHUB_RUN_ATTEMPT']}" / NAME


def build():
    digest = build_installer(os.environ["PORTA_COMMIT"], os.environ["PORTA_TAG"], pending())
    output(digest=digest)


def build_installer(commit, tag, asset):
    require(sys.platform == "win32" and platform.machine().upper() == "AMD64" and sys.maxsize > 2**32,
            "Windows x64 and 64-bit Python required.")
    require(not ctypes.windll.shell32.IsUserAnAdmin() and ctypes.windll.user32.GetForegroundWindow(),
            "Use the non-elevated runner on an unlocked desktop.")
    require(re.fullmatch("[0-9a-f]{40}", commit), "Missing target commit.")
    require(tag == "v" + value_at(commit, "native/updates.py", "APP_VERSION"),
            "Unexpected application version.")
    engine = value_at(commit, "tests/partitions/run.py", "VERSION")
    folder = Path(os.environ["PORTA_NATIVE_HOME"]) / "Windows-x64" / engine
    require((folder / ".porta-native").is_file(), "No existing Porta build on F:.")
    with tempfile.TemporaryDirectory(prefix="porta-src-") as tmp:
        # Keep the release tooling on main and build only the exact tag, including for v0.7.2.
        with zipfile.ZipFile(io.BytesIO(git("archive", "--format=zip", commit))) as source:
            source.extractall(tmp)
        staged_build(Path(tmp), folder / NAME)
    asset.parent.mkdir(exist_ok=True)
    require(not asset.exists() and not asset.is_symlink(), "Unexpected installer in staging.")
    require(not (folder / NAME).is_symlink(), "Refusing a linked installer.")
    shutil.copyfile(folder / NAME, asset)
    return checked_file(asset)


def publish():
    target = Target(os.environ["PORTA_TAG"], os.environ["PORTA_COMMIT"], int(os.environ["PORTA_RELEASE_ID"]))
    publish_installer(target, pending(), os.environ["PORTA_DIGEST"])


def publish_installer(target, path, digest, *, local=False):
    require(checked_file(path) == digest, "Installer changed after the build.")
    size = path.stat().st_size
    latest, data = resolve(local=local)
    require(target == latest and not data.get("immutable"), "Release changed during the build.")
    asset = existing(data)
    if asset is None and local:
        # gh refuses a collision by default. Never pass --clobber.
        subprocess.run([updater.github_cli(), "release", "upload", target.tag, str(path),
                        "--repo", "github.com/" + REPOSITORY], cwd=ROOT, check=True)
        asset_id = None
    elif asset is None:
        # Do not follow redirects or replace a same-name asset. A collision returns HTTP 422.
        with path.open("rb") as stream:
            result = request(f"/releases/{target.release_id}/assets?name={NAME}", stream=stream, size=size)
        asset_id = result["id"]
    else:
        asset_id = asset.asset_id
    latest, data = resolve(local=local)
    selected = updater.select_release(data, "win32", current="0.0.0")
    if asset_id is None:
        asset_id = selected.asset_id
    require(latest == target and selected == updater.Release(target.tag, asset_id, size, digest),
            "Latest release does not match the tested installer. Inspect the asset before retrying.")
    require(updater.select_release(data, "win32", current=target.tag[1:]) is None,
            "The current application would incorrectly update itself.")
    print("Verified Windows update", target.tag, NAME, size, digest)
    if local:
        return
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
        print(f"## [Porta {target.tag}](https://github.com/{REPOSITORY}/releases/tag/{target.tag})\n"
              f"\n- Commit `{target.commit}`\n- `{NAME}` ({size} bytes)\n- SHA-256 `{digest}`\n"
              "- Staged browser tests and Windows update metadata verified.", file=f)


def local_release():
    """Owner-operated alternative to connecting a personal PC to a public repository."""
    require(not os.environ.get("GITHUB_ACTIONS"), "Run locally, outside GitHub Actions.")
    require(local_query("/user")["login"] == REPOSITORY.split("/")[0], "Sign in as the owner.")
    target, data = resolve(local=True)
    if existing(data):
        print("Existing Windows asset found. Skipping build and upload.")
        return
    require(not data.get("immutable"), "This release cannot accept new assets.")
    print("Build, test and attach", NAME, "to", REPOSITORY, target.tag, target.commit)
    require(input("Type the release tag to continue: ").strip() == target.tag, "Cancelled.")
    os.environ.setdefault("PORTA_NATIVE_HOME", r"F:\PortaNative")
    with tempfile.TemporaryDirectory(prefix="porta-upload-") as directory:
        path = Path(directory) / NAME
        digest = build_installer(target.commit, target.tag, path)
        publish_installer(target, path, digest, local=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    actions = {"plan": plan, "build": build, "publish": publish, "local": local_release}
    parser.add_argument("action", choices=actions)
    args = parser.parse_args()
    try:
        actions[args.action]()
    except (RuntimeError, UpdateError) as exc:
        sys.exit(str(exc))
    except (OSError, EOFError, subprocess.SubprocessError, http.client.HTTPException, ValueError, KeyError) as exc:
        sys.exit(f"Windows release {args.action} failed ({type(exc).__name__}).")
