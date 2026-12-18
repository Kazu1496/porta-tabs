"""Fast-forward a clean Porta clone only after testing the requested snapshot."""
from dataclasses import dataclass
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

from updates import REPOSITORY, UpdateError

REMOTE = f"https://github.com/{REPOSITORY}.git"
ALLOWED = {REMOTE, REMOTE[:-4], f"git@github.com:{REPOSITORY}.git",
           f"ssh://git@github.com/{REPOSITORY}.git"}


@dataclass(frozen=True)
class Revision:
    current: str
    target: str
    remote: str

    @property
    def label(self):
        return "main · " + self.target[:10]


class SourceUpdate:
    channel = "main"

    def __init__(self, root, home):
        self.root = root
        self.home = home

    def git(self, *args):
        try:
            result = subprocess.run(
                ["git", "-C", self.root, *args],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"},
                timeout=120, check=True)
            return result.stdout.decode("utf-8").strip()
        except (OSError, UnicodeError, subprocess.SubprocessError) as exc:
            raise UpdateError("Git で更新できません。GitHub への接続、認証、main の履歴を確認してください。") from exc

    def local(self):
        remote = self.git("remote", "get-url", "origin")
        if remote not in ALLOWED or self.git("branch", "--show-current") != "main":
            raise UpdateError("Kazu1496/porta-tabs の main ブランチで更新できます。")
        if self.git("status", "--porcelain", "--untracked-files=normal"):
            raise UpdateError("作業中の変更があります。コミットまたは退避してから再確認してください。")
        return self.git("rev-parse", "HEAD"), remote

    def check(self):
        current, remote = self.local()
        result = self.git("ls-remote", "--exit-code", "--refs", remote, "refs/heads/main")
        match = re.fullmatch(r"([a-f0-9]{40})\trefs/heads/main", result)
        if not match:
            raise UpdateError("GitHub の main を確認できませんでした。")
        target = match[1]
        return Revision(current, target, remote) if target != current else None

    def validate(self, revision):
        if self.local() != (revision.current, revision.remote):
            raise UpdateError("確認後に作業フォルダーが変更されました。もう一度確認してください。")

    def download(self, revision):
        self.validate(revision)
        self.git("fetch", "--no-tags", "--no-recurse-submodules", revision.remote, "refs/heads/main")
        if self.git("rev-parse", "FETCH_HEAD") != revision.target:
            raise UpdateError("確認後に main が更新されました。もう一度確認してください。")
        self.git("merge-base", "--is-ancestor", revision.current, revision.target)

    def apply(self, revision):
        # The launcher and build locks have been released. Exercise the new
        # code in a separate directory before moving the user's checkout.
        self.validate(revision)
        env = {**os.environ, "PORTA_NATIVE_HOME": str(self.home)}
        python = [sys.executable, "-X", "utf8", "-B"]
        with tempfile.TemporaryDirectory(prefix="porta-update-") as temp:
            stage = Path(temp)
            archive = stage / "source.zip"
            self.git("archive", "--format=zip", "-o", archive, revision.target)
            with zipfile.ZipFile(archive) as package:
                package.extractall(stage / "src")
            print("新しい main で差分ビルドと自動試験を実行します。", flush=True)
            subprocess.run([*python, "tests/acceptance/run.py", "--native", "--update",
                            "--out", self.root / "out/acceptance-update"],
                           env=env, cwd=stage / "src", check=True)
        self.validate(revision)
        self.git("merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", revision.target)
        if self.git("rev-parse", "HEAD") != revision.target:
            raise UpdateError("main の反映を確認できませんでした。")
        subprocess.run([*python, "native/build.py", "run"], env=env, cwd=self.root, check=True)
