"""User-approved updates from the Porta repository's stable releases."""
import ctypes
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request

from updates import APP_VERSION, REPOSITORY, UpdateError

ARTIFACTS = {"win32": "Porta-Setup-Windows-x64.exe", "darwin": "Porta-macOS-arm64.dmg"}
MAX_SIZE = 2 * 1024**3
PREFIX = f"repos/{REPOSITORY}/releases"
INVALID = "GitHub の配布情報を検証できませんでした。更新を中止しました。"


@dataclass(frozen=True)
class Release:
    label: str
    asset_id: int
    size: int
    sha256: str


def version(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,7})(?:\.(?:0|[1-9][0-9]{0,7})){2}", value):
        raise UpdateError(INVALID)
    return tuple(map(int, value.split(".")))


def select_release(data, system, current=APP_VERSION):
    if not isinstance(data, dict) or data.get("draft") is not False or data.get("prerelease") is not False:
        raise UpdateError(INVALID)
    tag = data.get("tag_name")
    if not isinstance(tag, str) or not tag.startswith("v"):
        raise UpdateError(INVALID)
    if version(tag[1:]) <= version(current):
        return None
    assets = data.get("assets")
    if not isinstance(assets, list) or not all(isinstance(a, dict) for a in assets):
        raise UpdateError(INVALID)
    matches = [a for a in assets if a.get("name") == ARTIFACTS[system]]
    if not matches:
        raise UpdateError("新しいリリースがありますが、この OS 用のファイルはまだ配布されていません。")
    asset = matches[0]
    digest = asset.get("digest")
    if (len(matches) != 1 or asset.get("state") != "uploaded"
            or type(asset.get("id")) is not int or asset["id"] <= 0
            or type(asset.get("size")) is not int or not 0 < asset["size"] <= MAX_SIZE
            or not isinstance(digest, str) or not re.fullmatch("sha256:[0-9a-f]{64}", digest)):
        raise UpdateError(INVALID)
    return Release(tag, asset["id"], asset["size"], digest[7:])


def github_cli():
    # Finder doesn't use the shell's Homebrew PATH. Don't search the current directory.
    paths = [d for d in os.get_exec_path() if os.path.isabs(d)]
    if sys.platform == "darwin":
        paths += ["/opt/homebrew/bin", "/usr/local/bin"]
    name = "gh.exe" if sys.platform == "win32" else "gh"
    for folder in paths:
        exe = Path(folder) / name
        if exe.is_file() and os.access(exe, os.X_OK):
            return exe
    raise UpdateError("公開版の取得が制限されています。公開状況やアクセス制限を確認してください。認証には GitHub CLI と gh auth login が必要です。")


class AssetRedirect(urllib.request.HTTPRedirectHandler):
    """Follow only HTTPS redirects to GitHub's asset hosts, without credentials."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        if (req.get_header("Accept") != "application/octet-stream" or target.scheme != "https"
                or target.netloc not in {"release-assets.githubusercontent.com", "objects.githubusercontent.com"}):
            raise UpdateError(INVALID)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def github(endpoint, limit, output=None):
    # Public installations need no CLI, credentials or local Git checkout.
    binary = output is not None
    expected = r"/assets/[1-9][0-9]*" if binary else "/latest"
    if not re.fullmatch(re.escape(PREFIX) + expected, endpoint):
        raise UpdateError(INVALID)
    req = urllib.request.Request("https://api.github.com/" + endpoint, headers={
        "Accept": "application/octet-stream" if binary else "application/vnd.github+json",
        "User-Agent": "Porta/" + APP_VERSION,
    })
    try:
        response = urllib.request.build_opener(AssetRedirect).open(req, timeout=60 if binary else 30)
    except urllib.error.HTTPError as error:
        # Only a private or rate-limited GitHub API request can need the
        # previous signed-in CLI transport. Never replay a partial download.
        with error:
            if error.url == req.full_url and error.code in (403, 404, 429):
                return github_authenticated(endpoint, limit, output)
        raise UpdateError("GitHub で配布状況を確認できませんでした。") from None
    except urllib.error.URLError:
        raise UpdateError("GitHub に接続できません。ネットワークを確認してください。") from None
    with response:
        if response.status != 200:
            raise UpdateError(INVALID)
        if not binary:
            raw = response.read(limit + 1)
            if len(raw) > limit:
                raise UpdateError(INVALID)
            return json.loads(raw)
        remaining = limit
        while chunk := response.read(min(256 * 1024, remaining + 1)):
            remaining -= len(chunk)
            if remaining < 0:
                raise UpdateError(INVALID)
            output.write(chunk)
        if remaining:
            raise UpdateError(INVALID)


def github_authenticated(endpoint, limit, output=None):
    # Let gh handle the private repo, authentication and asset redirects. Never
    # put a token into the browser, a URL, a command-line argument or a log.
    binary = output is not None
    mime = "application/octet-stream" if binary else "application/vnd.github+json"
    command = [github_cli(), "api", "--hostname", "github.com", "-H", "Accept: " + mime, endpoint]
    env = {**os.environ, "GH_PROMPT_DISABLED": "1", "GH_NO_UPDATE_NOTIFIER": "1"}
    with subprocess.Popen(command, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as child:
        timer = threading.Timer(900 if binary else 30, child.kill)
        timer.daemon = True
        timer.start()
        try:
            remaining = limit
            result = bytearray()
            while chunk := child.stdout.read(256 * 1024):
                remaining -= len(chunk)
                if remaining < 0:
                    raise UpdateError(INVALID)
                if binary:
                    output.write(chunk)
                else:
                    result.extend(chunk)
            if child.wait():
                raise UpdateError("GitHub に接続できません。ネットワークと gh auth status でリポジトリへのアクセスを確認してください。")
        finally:
            timer.cancel()
            if child.poll() is None:
                child.kill()
    if not binary:
        return json.loads(result)


def verify(path, release):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != release.size:
        raise UpdateError(INVALID)
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != release.sha256:
            raise UpdateError("SHA-256 が一致しません。ファイルを実行せずに停止しました。")


def swap_apps(first, second):
    # RENAME_SWAP is atomic on APFS. Keep the previous bundle intact until
    # the replacement passes its checks and Launch Services accepts the launch.
    swap = ctypes.CDLL(None, use_errno=True).renamex_np
    swap.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
    if swap(os.fsencode(first), os.fsencode(second), 2) != 0:
        raise OSError(ctypes.get_errno(), "Porta.app を置き換えられませんでした。")


def install_mac(image, tag, app):
    if (app not in (Path("/Applications/Porta.app"), Path.home() / "Applications/Porta.app")
            or app.is_symlink() or not os.access(app.parent, os.W_OK)):
        # Never elevate privileges or change a managed Mac's security policy.
        subprocess.run(["/usr/bin/open", image], check=True)
        return
    # Keep the backup if even the rollback fails. Never recursively remove a
    # mount point when hdiutil reports a detach failure.
    stage = Path(tempfile.mkdtemp(prefix=".porta-", dir=app.parent))
    cleanup = True
    try:
        mount, pending = stage / "volume", stage / "Porta.app"
        mount.mkdir()
        subprocess.run(["/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint",
                        mount, image], check=True)
        try:
            source = mount / "Porta.app"
            if source.is_symlink() or not source.is_dir():
                raise UpdateError(INVALID)
            subprocess.run(["/usr/bin/ditto", source, pending], check=True)
        finally:
            cleanup = False
            subprocess.run(["/usr/bin/hdiutil", "detach", mount], check=True)
            cleanup = True
        info = plistlib.loads((pending / "Contents/Info.plist").read_bytes())
        if (info.get("CFBundleIdentifier") != "io.porta.chromium.preview"
                or info.get("CFBundleExecutable") != "Porta"
                or info.get("CFBundleShortVersionString") != tag[1:]):
            raise UpdateError(INVALID)
        subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", pending], check=True)
        subprocess.run([pending / "Contents/MacOS/Porta", "--check-assets"], timeout=45, check=True,
                       env={**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"})
        swap_apps(app, pending)
        try:
            subprocess.run(["/usr/bin/open", "-n", app], check=True)
        except (OSError, subprocess.SubprocessError):
            cleanup = False
            swap_apps(app, pending)
            cleanup = True
            raise
    finally:
        if cleanup:
            shutil.rmtree(stage, ignore_errors=True)


class ReleaseUpdate:
    channel = "release"

    def __init__(self, system, cache):
        self.system = system
        self.cache = cache

    @property
    def path(self):
        return self.cache / ARTIFACTS[self.system]

    def check(self):
        return select_release(github(PREFIX + "/latest", 1024 * 1024), self.system)

    def download(self, release):
        self.cache.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.cache.is_symlink():
            raise UpdateError(INVALID)
        # One bounded cache outside both the installation and the profile.
        with tempfile.TemporaryDirectory(dir=self.cache) as tmp:
            pending = Path(tmp) / self.path.name
            with pending.open("xb") as stream:
                github(f"{PREFIX}/assets/{release.asset_id}", release.size, stream)
            verify(pending, release)
            if self.system == "win32":
                Path(str(pending) + ":Zone.Identifier").write_text("[ZoneTransfer]\r\nZoneId=3\r\n",
                                                                  encoding="ascii", newline="")
            pending.replace(self.path)

    def apply(self, release):
        verify(self.path, release)
        exe = Path(sys.executable).resolve()
        if self.system == "win32":
            # Use the normal OS launch path and leave SmartScreen in control.
            installed = Path(os.environ["LOCALAPPDATA"]) / "Programs/Porta/Porta.exe"
            args = f"/PORTAUPDATE={release.label[1:]} /S" if exe == installed else ""
            os.startfile(str(self.path), arguments=args, cwd=str(self.cache))
        else:
            install_mac(self.path, release.label, exe.parents[2])
