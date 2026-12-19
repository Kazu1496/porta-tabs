"""Exercise launcher updates without a GitHub account, native builds or real profiles."""
import hashlib
import io
import urllib.error
import urllib.request
import http.client
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import launcher
import release_update as release
import source_update as source
from updates import APP_VERSION, UpdateError, Updates


def metadata(system="win32", tag="v1.2.3", data=b"approved"):
    return {"tag_name": tag, "draft": False, "prerelease": False, "assets": [{
        "id": 42, "name": release.ARTIFACTS[system], "state": "uploaded",
        "size": len(data), "digest": "sha256:" + hashlib.sha256(data).hexdigest(),
        "browser_download_url": "https://example.invalid/ignore-this",
    }]}


class TempTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()


class ReleaseTests(TempTest):
    def test_gh_cli_stream_is_bounded_and_errors_are_private(self):
        import io
        for body, code, ok in ((b'raw\x00', 0, True), (b'oversize', 0, False), (b'', 1, False)):
            with self.subTest(code=code, ok=ok), patch.object(release, "github_cli", return_value="gh"), \
                    patch.object(subprocess, "Popen") as popen:
                child = popen.return_value.__enter__.return_value
                child.stdout = io.BytesIO(body)
                child.wait.return_value = code
                output = io.BytesIO()
                if ok:
                    release.github_authenticated("repos/Kazu1496/porta-tabs/releases/assets/42", 7, output)
                    self.assertEqual(output.getvalue(), body)
                else:
                    with self.assertRaises(UpdateError):
                        release.github_authenticated("repos/Kazu1496/porta-tabs/releases/assets/42", 7, output)
                    self.assertFalse(output.getvalue())
                args = popen.call_args
                self.assertEqual(args.args[0][:4], ["gh", "api", "--hostname", "github.com"])
                self.assertIn("Accept: application/octet-stream", args.args[0])
                self.assertEqual(args.kwargs["stderr"], subprocess.DEVNULL)
                self.assertEqual(args.kwargs["env"]["GH_PROMPT_DISABLED"], "1")

    def test_gh_json_and_missing_cli(self):
        import io
        with patch.object(release, "github_cli", return_value="gh"), patch.object(subprocess, "Popen") as popen:
            child = popen.return_value.__enter__.return_value
            child.stdout = io.BytesIO(json.dumps(metadata()).encode())
            child.wait.return_value = 0
            url = "https://api.github.com/" + release.PREFIX + "/latest"
            with patch.object(urllib.request, "build_opener") as http:
                http.return_value.open.side_effect = urllib.error.HTTPError(url, 404, "", {}, io.BytesIO())
                self.assertEqual(release.ReleaseUpdate("win32", self.root).check().asset_id, 42)
            self.assertEqual(popen.call_args.args[0][-1], "repos/Kazu1496/porta-tabs/releases/latest")
        with patch.object(os, "get_exec_path", return_value=["."]), patch.object(Path, "is_file", return_value=False):
            with self.assertRaisesRegex(UpdateError, "GitHub CLI"):
                release.github_cli()

    def test_public_installation_without_gh(self):
        with patch.object(urllib.request, "build_opener") as http, patch.object(release, "github_cli") as cli:
            payload = b"approved"
            responses = [io.BytesIO(raw) for raw in (json.dumps(metadata()).encode(), payload)]
            for response in responses:
                response.status = 200
            http.return_value.open.side_effect = responses
            provider = release.ReleaseUpdate("win32", self.root)
            candidate = provider.check()
            provider.download(candidate)
            self.assertEqual(provider.path.read_bytes(), payload)
            cli.assert_not_called()
            for call, suffix in zip(http.return_value.open.call_args_list, ["/latest", "/assets/42"]):
                req = call.args[0]
                self.assertEqual(req.full_url, "https://api.github.com/" + release.PREFIX + suffix)
                self.assertFalse(req.has_header("Authorization"))

    def test_public_download_constraints(self):
        for content, status in [(b"truncated", 200), (b"x" * 11, 200), (b"x" * 10, 206)]:
            with self.subTest(content=content), patch.object(urllib.request, "build_opener") as http, \
                    patch.object(release, "github_cli") as cli, self.assertRaises(UpdateError):
                response = io.BytesIO(content)
                response.status = status
                http.return_value.open.return_value = response
                release.github(release.PREFIX + "/assets/42", 10, io.BytesIO())
            cli.assert_not_called()

    def test_public_rejects_untrusted_paths_and_redirects(self):
        req = urllib.request.Request("https://api.github.com/test", headers={"Accept": "application/octet-stream"})
        handler = release.AssetRedirect()
        good = "https://release-assets.githubusercontent.com/file"
        self.assertEqual(handler.redirect_request(req, None, 302, "", {}, good).full_url, good)
        for url in ["http://release-assets.githubusercontent.com/file", good.replace(".com/", ".com.other/"),
                    "https://example.org/file", "https://user@objects.githubusercontent.com/file"]:
            with self.subTest(url=url), self.assertRaises(UpdateError):
                handler.redirect_request(req, None, 302, "", {}, url)
        with self.assertRaises(UpdateError):
            handler.redirect_request(urllib.request.Request("https://api.github.com/test"), None, 302, "", {}, good)
        with self.assertRaises(UpdateError):
            release.github("repos/other/project/releases/latest", 100)

    def test_public_errors_do_not_trigger_credentialed_retry_on_redirect(self):
        for url, code in [("https://release-assets.githubusercontent.com/test", 403),
                          ("https://api.github.com/" + release.PREFIX + "/latest", 500)]:
            with self.subTest(url=url), patch.object(urllib.request, "build_opener") as http, \
                    patch.object(release, "github_cli") as cli, self.assertRaises(UpdateError):
                http.return_value.open.side_effect = urllib.error.HTTPError(url, code, "", {}, io.BytesIO())
                release.github(release.PREFIX + "/latest", 1024)
            cli.assert_not_called()

    def test_stable_numeric_versions_and_platform_filter(self):
        for system in release.ARTIFACTS:
            for tag, expected in (("v0.7.10", True), ("v0.7.9", False), ("v0.6.99", False),
                                  ("v0.8.0", True), ("v1.0.0", True)):
                with self.subTest(system=system, tag=tag):
                    data = metadata(system, tag)
                    other = "darwin" if system == "win32" else "win32"
                    data["assets"].insert(0, dict(metadata(other)["assets"][0], id=100))
                    version = release.select_release(data, system, "0.7.9")
                    self.assertEqual(version is not None, expected)
                    if version:
                        self.assertEqual(version.asset_id, 42)
                        self.assertEqual(version.label, tag)
        self.assertIsNone(release.select_release(metadata(tag="v" + APP_VERSION), "win32"))

    def test_never_select_an_unverified_asset(self):
        asset = metadata()["assets"][0]
        changes = [
            {"draft": True}, {"prerelease": True}, {"assets": []}, {"assets": None},
            {"assets": [asset, asset]}, {"assets": [None]}, {"tag_name": 1},
            *({"tag_name": tag} for tag in ("v9.9.0-rc.1", "9.9.0", "v02.2.1", "v9.1.1/other", "v1.2.3\n")),
            *({"assets": [{**asset, **bad}]} for bad in (
                {"id": "../other"}, {"id": True}, {"name": release.ARTIFACTS["darwin"]},
                {"name": "../" + asset["name"]}, {"state": "open"}, {"size": 0},
                {"size": release.MAX_SIZE + 1}, {"digest": "md5:abc"}, {"digest": None})),
        ]
        for change in changes:
            with self.subTest(change=change), self.assertRaises(UpdateError):
                release.select_release({**metadata(), **change}, "win32")

    def test_download_is_atomic_rechecked_and_uses_only_asset_id(self):
        for system in release.ARTIFACTS:
            with self.subTest(system=system):
                provider = release.ReleaseUpdate(system, self.root / system)
                provider.cache.mkdir()
                provider.path.write_bytes(b"previous")
                payload = b"spoofed!"
                def github(endpoint, limit, output=None):
                    if output is None:
                        self.assertEqual(endpoint, "repos/Kazu1496/porta-tabs/releases/latest")
                        return metadata(system)
                    self.assertEqual(endpoint, "repos/Kazu1496/porta-tabs/releases/assets/42")
                    self.assertEqual(limit, 8)
                    output.write(payload)
                with patch.object(release, "github", github):
                    candidate = provider.check()
                    for payload in (b"short", b"spoofed!", b"approved extra"):
                        with self.assertRaises(UpdateError):
                            provider.download(candidate)
                        self.assertEqual(provider.path.read_bytes(), b"previous")
                    payload = b"approved"
                    provider.download(candidate)
                    self.assertEqual(provider.path.read_bytes(), payload)
                provider.path.write_bytes(b"tampered")
                with patch.object(os, "startfile", create=True) as start, patch.object(release, "install_mac") as mac:
                    with self.assertRaises(UpdateError):
                        provider.apply(candidate)
                    start.assert_not_called()
                    mac.assert_not_called()

    def test_installed_windows_launches_only_verified_updater(self):
        provider = release.ReleaseUpdate("win32", self.root)
        candidate = release.select_release(metadata(), "win32", "0.1.0")
        provider.path.write_bytes(b"approved")
        for exe, flag in (("Programs/Porta/Porta.exe", "/PORTAUPDATE=1.2.3 /S"), ("portable.exe", "")):
            with patch.dict(os.environ, LOCALAPPDATA=str(self.root)), patch.object(os, "startfile", create=True) as start, \
                    patch.object(sys, "executable", str(self.root / exe)):
                provider.apply(candidate)
                start.assert_called_once_with(str(provider.path), arguments=flag, cwd=str(self.root))

    def test_mac_swap_and_rollback(self):
        home = self.root
        app = home / "Applications/Porta.app"
        app.mkdir(parents=True)
        (app / "old").touch()
        def swap(first, second):
            tmp = home / "swap"
            first.rename(tmp)
            second.rename(first)
            tmp.rename(second)
        def run(command, **kwargs):
            self.assertTrue(kwargs["check"])
            if "attach" in command:
                (command[-2] / "Porta.app").mkdir()
            elif command[0] == "/usr/bin/ditto":
                contents = command[-1] / "Contents"
                contents.mkdir(parents=True)
                (contents / "Info.plist").write_bytes(plistlib.dumps({
                    "CFBundleIdentifier": "io.porta.chromium.preview", "CFBundleExecutable": "Porta",
                    "CFBundleShortVersionString": "1.2.3"}))
            elif command[0] == fail or (fail == "smoke" and "--check-assets" in command):
                raise subprocess.CalledProcessError(1, command)
        with patch.object(Path, "home", return_value=home), patch.object(release, "swap_apps", swap), \
                patch.object(subprocess, "run", side_effect=run):
            for fail in ("/usr/bin/codesign", "smoke", "/usr/bin/open"):
                with self.subTest(fail=fail), self.assertRaises(subprocess.CalledProcessError):
                    release.install_mac(self.root / "update.dmg", "v1.2.3", app)
                self.assertTrue((app / "old").is_file())
            with self.assertRaises(UpdateError):
                release.install_mac(self.root / "update.dmg", "v1.2.4", app)
            self.assertTrue((app / "old").is_file())
            fail = None
            release.install_mac(self.root / "update.dmg", "v1.2.3", app)
            self.assertTrue((app / "Contents/Info.plist").is_file())

    def test_mac_unwritable_install_uses_system_ui(self):
        with patch("os.access", return_value=False), patch.object(subprocess, "run") as run:
            image = self.root / "update.dmg"
            release.install_mac(image, "v1.2.3", Path("/Applications/Porta.app"))
            run.assert_called_once_with(["/usr/bin/open", image], check=True)


class LauncherTests(TempTest):
    def test_only_apply_explicitly_scheduled_on_clean_exit(self):
        for clean, cancel in ((True, True), (False, False), (True, False)):
            provider = Mock(channel="main")
            provider.check.return_value = SimpleNamespace(label="v1")
            control = Updates(provider)
            for action in ("download", "schedule", "cancel", "http://example.invalid"):
                with self.assertRaises(ValueError):
                    control.request(action)
            for action, busy, done in (("check", "checking", "available"), ("download", "downloading", "ready")):
                self.assertEqual(control.request(action)["state"], busy)
                control.thread.join(3)
                self.assertEqual(control.request("status")["state"], done)
            self.assertEqual(control.request("schedule")["state"], "scheduled")
            with self.assertRaises(ValueError):
                control.request("schedule")
            if cancel:
                self.assertEqual(control.request("cancel")["state"], "ready")
            self.assertEqual(control.close(clean), provider.check.return_value if clean and not cancel else None)
            with self.assertRaises(ValueError):
                control.request("check")

    def test_parallel_actions_are_rejected_errors_are_redacted(self):
        provider = Mock(channel="main")
        waiting = threading.Event()
        def check():
            waiting.wait(3)
            raise OSError("SECRET")
        provider.check.side_effect = check
        control = Updates(provider)
        control.request("check")
        for action in ("check", "download", "schedule"):
            with self.assertRaises(ValueError):
                control.request(action)
        waiting.set()
        control.thread.join(3)
        result = control.request("status")
        self.assertEqual(result["state"], "error")
        self.assertNotIn("SECRET", str(result))
        provider.check.side_effect = None
        provider.check.return_value = None
        control.request("check")
        control.thread.join(3)
        self.assertEqual(control.request("status")["state"], "current")

    def test_loopback_requires_host_extension_and_per_launch_token(self):
        provider = Mock(channel="main")
        control = Updates(provider)
        extension = "a" * 32
        origin = "chrome-extension://" + extension
        with launcher.workspace.serve(shell=True, updates=control, extension_id=extension) as host:
            def send(body, headers=None, method="POST"):
                client = http.client.HTTPConnection(host, timeout=3)
                try:
                    client.request(method, "/update", body=body, headers={
                        "Content-Type":"text/plain", "Origin":origin, **(headers or {})})
                    response = client.getresponse()
                    content = response.read()
                    self.assertNotIn(control.token.encode(), content)
                    return response.status, response.getheader("Access-Control-Allow-Origin")
                finally:
                    client.close()
            body = control.token + ":check"
            for bad in ({"Host":"example.org"}, {"Origin":"http://" + host}, {"Origin":"null"},
                        {"Content-Type":"application/json"}, {"Origin":"chrome-extension://" + "b"*32}):
                self.assertEqual(send(body, bad), (403, None))
            self.assertEqual(send(body, method="GET"), (404, None))
            self.assertEqual(send(Updates(provider).token + ":check"), (403, None))
            self.assertEqual(send(control.token + ":schedule"), (409, origin))
            self.assertEqual(send(control.token + ":status"), (200, origin))
            provider.check.assert_not_called()


class SourceTests(TempTest):
    def setUp(self):
        super().setUp()
        self.repo = self.root / "origin"
        self.clone = self.root / "clone"
        self.repo.mkdir()
        self.remote = self.repo.as_uri()
        self.enterContext(patch.object(source, "ALLOWED", {self.remote}))
        self.enterContext(patch.dict(os.environ, GIT_AUTHOR_NAME="test", GIT_AUTHOR_EMAIL="test@example.invalid",
                                     GIT_COMMITTER_NAME="test", GIT_COMMITTER_EMAIL="test@example.invalid"))
        self.git(self.repo, "init", "-b", "main")
        self.commit(0)
        self.git(self.root, "clone", self.remote, str(self.clone))
        self.provider = source.SourceUpdate(self.clone, self.root / "work")

    def git(self, directory, *args):
        return subprocess.check_output(["git", "-C", directory, *args], stderr=subprocess.DEVNULL,
                                       encoding="utf-8").strip()

    def commit(self, result):
        for folder in ("native", "tests/acceptance"):
            (self.repo / folder).mkdir(exist_ok=True, parents=True)
        (self.repo / "tests/acceptance/run.py").write_text(
            "import sys\nassert sys.argv[1:4] == ['--native','--update','--out']\n"
            f"raise SystemExit({result})\n")
        (self.repo / "native/build.py").write_text(
            "from pathlib import Path\nimport sys\nassert sys.argv[1:] == ['run']\nPath('opened').touch()\n")
        self.git(self.repo, "add", ".")
        self.git(self.repo, "commit", "--allow-empty", "-m", "iteration")

    def test_failed_checks_keep_checkout_then_verified_update_restarts(self):
        self.assertIsNone(self.provider.check())
        self.commit(1)
        candidate = self.provider.check()
        self.provider.download(candidate)
        with self.assertRaises(subprocess.CalledProcessError):
            self.provider.apply(candidate)
        self.assertEqual(self.git(self.clone, "rev-parse", "HEAD"), candidate.current)
        self.assertFalse((self.clone / "opened").exists())
        self.commit(0)
        candidate = self.provider.check()
        self.provider.download(candidate)
        self.provider.apply(candidate)
        self.assertEqual(self.git(self.clone, "rev-parse", "HEAD"), candidate.target)
        self.assertTrue((self.clone / "opened").is_file())

    def test_never_replace_dirty_diverged_or_switched_checkout(self):
        self.commit(0)
        candidate = self.provider.check()
        self.provider.download(candidate)
        change = self.clone / "new.txt"
        change.write_text("user")
        with self.assertRaises(UpdateError):
            self.provider.apply(candidate)
        self.assertEqual(change.read_text(), "user")
        self.git(self.clone, "add", ".")
        self.git(self.clone, "commit", "-m", "diverged")
        with self.assertRaises(UpdateError):
            self.provider.download(self.provider.check())
        self.git(self.clone, "switch", "-c", "other")
        with self.assertRaises(UpdateError):
            self.provider.check()

    def test_changed_remote_head_and_foreign_repository_are_rejected(self):
        self.commit(0)
        candidate = self.provider.check()
        self.commit(0)
        with self.assertRaises(UpdateError):
            self.provider.download(candidate)
        self.git(self.clone, "remote", "set-url", "origin", "https://example.invalid/a")
        with self.assertRaises(UpdateError):
            self.provider.check()
