"""Offline tests of the runner's release decisions. Never run a real installer."""
import hashlib
import io
import json
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import windows_release as win


class WindowsReleaseTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.output = self.root / "outputs"
        self.target = win.Target("v0.7.2", "b" * 40, 11)
        self.data = dict(id=11, tag_name=self.target.tag, draft=False, prerelease=False, assets=[])
        self.enterContext(patch.dict(os.environ, dict(
            GITHUB_OUTPUT=str(self.output), GITHUB_STEP_SUMMARY=str(self.root / "summary"),
            RUNNER_TEMP=str(self.root), GITHUB_RUN_ID="8", GITHUB_RUN_ATTEMPT="1",
            GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_REF="refs/heads/main",
            PORTA_COMMIT=self.target.commit, PORTA_TAG=self.target.tag, PORTA_RELEASE_ID="11",
            GH_TOKEN="secret"), clear=False))
        self.payload = b"MZ" + bytes(58) + (64).to_bytes(4, "little") + b"PE\0\0test"
        self.digest = hashlib.sha256(self.payload).hexdigest()
        os.environ["PORTA_DIGEST"] = self.digest
        self.asset = dict(name=win.NAME, size=len(self.payload), id=123, state="uploaded",
                          digest="sha256:" + self.digest)
        win.pending().parent.mkdir()
        win.pending().write_bytes(self.payload)

    def mock_refs(self, version="0.7.2"):
        ref = {"ref": "refs/tags/v0.7.2", "object": {"sha": "a" * 40}}
        self.enterContext(patch.object(win, "request", side_effect=[self.data, ref]))
        return self.enterContext(patch.object(win, "git", side_effect=[
            b"a" * 40, self.target.commit.encode(), b"", f'APP_VERSION = "{version}"\n'.encode()]))

    def test_resolve_manual(self):
        git = self.mock_refs()
        self.assertEqual(win.resolve(), (self.target, self.data))
        self.assertEqual(git.call_args_list[2].args, ("merge-base", "--is-ancestor", self.target.commit, "HEAD"))

    def test_release_event(self):
        event = self.root / "event"
        event.write_text(json.dumps(dict(release=self.data)))
        os.environ.update(GITHUB_EVENT_NAME="release", GITHUB_EVENT_PATH=str(event),
                          GITHUB_SHA=self.target.commit, GITHUB_REF="refs/tags/v0.7.2")
        self.mock_refs()
        self.assertEqual(win.resolve()[0], self.target)

    def test_wrong_release_event(self):
        event = self.root / "event"
        event.write_text('{"release":{"id":10}}')
        os.environ.update(GITHUB_EVENT_NAME="release", GITHUB_EVENT_PATH=str(event))
        self.mock_refs()
        with self.assertRaisesRegex(RuntimeError, "no longer latest"):
            win.resolve()

    def test_wrong_version(self):
        self.mock_refs("0.7.1")
        with self.assertRaisesRegex(RuntimeError, "version"):
            win.resolve()

    def test_unsafe_release(self):
        for change in [dict(draft=True), dict(prerelease=True), dict(tag_name="v1.1.1-rc"),
                       dict(tag_name="v0.7.2\nname=value"), dict(tag_name="main")]:
            with self.subTest(change=change), patch.object(win, "request", return_value=self.data | change), \
                    patch.object(win, "git") as git, self.assertRaises(RuntimeError):
                win.resolve()
            git.assert_not_called()

    def test_plan(self):
        for assets, build in [([], "yes"), ([self.asset], "no"), ([{"name": "Porta.dmg"}], "yes")]:
            with self.subTest(assets=assets), patch.object(win, "resolve", return_value=(
                    self.target, self.data | dict(assets=assets))):
                self.output.write_text("")
                win.plan()
                self.assertIn("build=" + build, self.output.read_text().splitlines())
                self.assertEqual("commit=" in self.output.read_text(), build == "yes")

    def test_failed_asset_is_never_replaced(self):
        self.data["assets"] = [self.asset | dict(state="starter")]
        with patch.object(win, "resolve", return_value=(self.target, self.data)), \
                patch.object(win, "request") as upload, self.assertRaises(win.UpdateError):
            win.publish()
        upload.assert_not_called()

    def test_release_race(self):
        for other in [win.Target("v0.7.3", self.target.commit, 11),
                      win.Target("v0.7.2", "c" * 40, 11), win.Target("v0.7.2", self.target.commit, 12)]:
            with self.subTest(other=other), patch.object(win, "resolve", return_value=(other, self.data)), \
                    patch.object(win, "request") as upload, self.assertRaises(RuntimeError):
                win.publish()
            upload.assert_not_called()

    def test_changed_installer(self):
        for content in [b"", b"other", b"MZ", self.payload + b"tamper"]:
            win.pending().write_bytes(content)
            with self.subTest(size=len(content)), patch.object(win, "request") as api, self.assertRaises(RuntimeError):
                win.publish()
            api.assert_not_called()

    def test_upload_and_update_detection(self):
        def upload(path, stream, size):
            self.assertEqual(path, "/releases/11/assets?name=Porta-Setup-Windows-x64.exe")
            self.assertEqual(size, len(self.payload))
            self.assertEqual(stream.read(), self.payload)
            self.data["assets"].append(self.asset)
            return self.asset
        with patch.object(win, "resolve", return_value=(self.target, self.data)), \
                patch.object(win, "request", side_effect=upload) as call:
            win.publish()
            win.publish()
            call.assert_called_once()
        self.assertIn(self.digest, (self.root / "summary").read_text())
        self.assertEqual(win.updater.select_release(self.data, "win32", current="0.7.1").sha256, self.digest)

    def test_check_uploaded_metadata(self):
        for change in [dict(digest="sha256:" + "0" * 64), dict(size=9), dict(id=99)]:
            after = self.data | dict(assets=[self.asset | change])
            with self.subTest(change=change), patch.object(win, "resolve", side_effect=[
                    (self.target, self.data), (self.target, after)]), patch.object(win, "request", return_value=self.asset), \
                    self.assertRaises(RuntimeError):
                win.publish()

    def test_streaming_endpoint(self):
        with patch.object(win.urllib.request, "build_opener") as factory:
            opener = factory.return_value
            opener.open.return_value.__enter__.return_value = SimpleNamespace(
                status=201, read=lambda limit: b'{"id":1}')
            source = io.BytesIO(self.payload)
            win.request("/releases/11/assets?name=" + win.NAME, stream=source, size=len(self.payload))
            req = opener.open.call_args.args[0]
            self.assertEqual(req.host, "uploads.github.com")
            self.assertEqual(req.get_method(), "POST")
            self.assertIs(req.data, source)
            self.assertEqual(req.get_header("Content-length"), str(len(self.payload)))
            self.assertIsNone(factory.call_args.args[0].redirect_request(None))

    def test_build_gate(self):
        for code, marks, fresh in [(0, win.STAGES, True), (1, win.STAGES, True), (0, win.STAGES, False),
                                   *((0, win.STAGES[:i] + win.STAGES[i+1:], True) for i in range(len(win.STAGES)))]:
            with self.subTest(code=code, marks=marks, fresh=fresh), patch.object(win.subprocess, "Popen") as run:
                proc = run.return_value.__enter__.return_value
                proc.stdout, proc.returncode = list(marks), code
                def spawn(cmd, **opts):
                    self.assertNotIn("GH_TOKEN", opts["env"])
                    self.assertNotIn("GITHUB_OUTPUT", opts["env"])
                    self.assertNotIn("--open-installer", cmd)
                    if fresh:
                        tmp = self.root / "new"
                        tmp.write_bytes(self.payload)
                        tmp.replace(win.pending())
                    return run.return_value
                run.side_effect = spawn
                if code == 0 and marks == win.STAGES and fresh:
                    win.staged_build(self.root, win.pending())
                else:
                    with self.assertRaises(RuntimeError):
                        win.staged_build(self.root, win.pending())

    def test_local_release_checks_main(self):
        ref = {"ref": "refs/tags/v0.7.2", "object": {"sha": "a" * 40}}
        for branch, head, changes in [(b"main", b"c", b""), (b"main", b"d", b""),
                                      (b"fork", b"c", b""), (b"main", b"c", b"M file")]:
            with self.subTest(branch=branch, head=head, changes=changes), \
                    patch.object(win, "local_query", side_effect=[self.data, ref, {"sha": "c" * 40}]), \
                    patch.object(win, "git", side_effect=[b"a" * 40, self.target.commit.encode(), b"",
                                 b'APP_VERSION = "0.7.2"', branch, head * 40, changes]):
                if branch == b"main" and head == b"c" and not changes:
                    self.assertEqual(win.resolve(local=True), (self.target, self.data))
                else:
                    with self.assertRaisesRegex(RuntimeError, "checkout"):
                        win.resolve(local=True)

    def test_local_requires_owner_confirmation(self):
        for actor, actions, answer, exists in [("other", "", "v0.7.2", False), ("Kazu1496", "true", "v0.7.2", False),
                                               ("Kazu1496", "", "", False), ("Kazu1496", "", "", True)]:
            data = self.data | dict(assets=[self.asset] if exists else [])
            with self.subTest(actor=actor, actions=actions, answer=answer, exists=exists), \
                    patch.dict(os.environ, GITHUB_ACTIONS=actions), \
                    patch.object(win, "local_query", return_value={"login": actor}), \
                    patch.object(win, "resolve", return_value=(self.target, data)), \
                    patch("builtins.input", return_value=answer), patch.object(win, "build_installer") as build, \
                    patch.object(win, "publish_installer") as publish:
                if exists:
                    win.local_release()
                else:
                    with self.assertRaises(RuntimeError):
                        win.local_release()
                build.assert_not_called()
                publish.assert_not_called()

    def test_local_release_no_overwrite_and_verified_digest(self):
        for corrupt in (False, True):
            after = self.data | dict(assets=[self.asset | ({"size": 1} if corrupt else {})])
            def stage(commit, tag, path):
                self.assertEqual((commit, tag), (self.target.commit, self.target.tag))
                path.write_bytes(self.payload)
                return self.digest
            with self.subTest(corrupt=corrupt), patch.dict(os.environ, GITHUB_ACTIONS=""), \
                    patch.object(win, "local_query", return_value={"login": "Kazu1496"}), \
                    patch.object(win, "resolve", side_effect=[(self.target, self.data)] * 2 + [(self.target, after)]), \
                    patch.object(win.updater, "github_cli", return_value="gh"), patch.object(win, "request") as api, \
                    patch.object(win, "build_installer", side_effect=stage), patch("builtins.input", return_value="v0.7.2"), \
                    patch.object(win.subprocess, "run") as run:
                if corrupt:
                    with self.assertRaisesRegex(RuntimeError, "does not match"):
                        win.local_release()
                else:
                    win.local_release()
                run.assert_called_once()
                args = run.call_args.args[0]
                self.assertEqual(args, ["gh", "release", "upload", "v0.7.2", args[4],
                                        "--repo", "github.com/Kazu1496/porta-tabs"])
                self.assertEqual(Path(args[4]).name, win.NAME)
                self.assertFalse(Path(args[4]).exists())
                api.assert_not_called()
