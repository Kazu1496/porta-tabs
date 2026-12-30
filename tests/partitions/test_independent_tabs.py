"""Offline contracts for the opt-in independent-tab prototype; never press keys."""
import contextlib
import ctypes
import io
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, call, patch

import build_local as builder
import run as probes
import tab_key


class OfflineCase(unittest.TestCase):
    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.stack.enter_context(patch.dict(os.environ, {"PATH": "/usr/bin:/bin"}, clear=True))
        self.stack.enter_context(patch("subprocess.Popen", side_effect=AssertionError("No processes in these tests")))
        self.stack.enter_context(patch("socket.socket", side_effect=AssertionError("No network in these tests")))
        self.library = self.stack.enter_context(patch.object(ctypes, "CDLL", side_effect=AssertionError("No native input")))
        self.real_build, self.real_prepare = builder.build, builder.prepare_tests
        self.build = self.stack.enter_context(patch.object(builder, "build"))
        self.prepare = self.stack.enter_context(patch.object(builder, "prepare_tests", return_value=self.root / "lab"))
        self.execute_command = self.stack.enter_context(patch.object(builder, "run"))
        self.stdout = io.StringIO()
        self.stack.enter_context(contextlib.redirect_stdout(self.stdout))

    def binary(self, content=b"\x00porta-independent-tabs\x00"):
        binary = self.root / "src/out/Porta/chrome"
        binary.parent.mkdir(parents=True, exist_ok=True)
        binary.write_bytes(content)
        binary.chmod(0o700)
        return binary


class IndependentTabsLaunchTest(OfflineCase):
    def test_cli_and_menu_seven_choose_tabs_without_building(self):
        for arguments, choice in ((["--tabs"], None), (["--menu"], "7")):
            with self.subTest(arguments=arguments), patch.object(sys, "argv", ["build", *arguments]), \
                    patch("builtins.input", return_value=choice), patch.object(Path, "home", return_value=self.root), \
                    patch.object(builder, "preflight", return_value=2) as preflight, \
                    patch.object(builder, "execute") as execute:
                builder.main()
                work = (self.root / "porta-chromium" / builder.VERSION).resolve()
                preflight.assert_called_once_with(work, "tabs", None)
                execute.assert_called_once_with(work, "tabs", 2)
                self.build.assert_not_called()

    def test_tabs_launches_only_the_selected_binary_on_wslg(self):
        binary = self.binary()
        for display in ({"DISPLAY": ":0"}, {"WAYLAND_DISPLAY": "wayland-0"}):
            with self.subTest(display=display), patch.dict(os.environ, display):
                self.execute_command.reset_mock()
                builder.execute(self.root, "tabs", 1)
                self.build.assert_not_called()
                self.prepare.assert_not_called()
                self.assertEqual(self.execute_command.call_count, 1)
                command = list(map(str, self.execute_command.call_args.args))
                self.assertIn(str(binary), command)
                self.assertIn("--porta-independent-tabs", command)
                self.assertIn("about:blank", command)
                profiles = [arg for arg in command if arg.startswith("--user-data-dir=")]
                self.assertEqual(len(profiles), 1)
                profile = Path(profiles[0].split("=", 1)[1])
                self.assertTrue(profile.is_relative_to(self.root))
                self.assertNotEqual(profile, self.root / "manual-profile")
                self.assertNotIn("--no-sandbox", command)
                self.assertNotIn("PORTA_LIVE_TABS=1", command)
                self.assertNotIn("PORTA_LIVE_TABS", os.environ)
                self.assertIn("Ctrl+T", self.stdout.getvalue())

    def test_missing_old_and_nonexecutable_binary_refuse_without_build(self):
        for content, executable in ((None, True), (b"old-fixed-ab-build", True),
                                    (b"porta-independent-tabs", False)):
            with self.subTest(content=content, executable=executable), patch.dict(os.environ, {"DISPLAY": ":0"}):
                binary = self.root / "src/out/Porta/chrome"
                if binary.exists():
                    binary.unlink()
                if content is not None:
                    binary = self.binary(content)
                    if not executable:
                        binary.chmod(0o600)
                with self.assertRaises(RuntimeError):
                    builder.execute(self.root, "tabs", 1)
                self.build.assert_not_called()
                self.prepare.assert_not_called()
                self.execute_command.assert_not_called()

    def test_binary_feature_marker_is_detected_across_read_boundaries(self):
        marker = b"porta-independent-tabs"
        for offset in (0, 1024 * 1024 - 1, 1024 * 1024 - len(marker) + 1, 1024 * 1024):
            with self.subTest(offset=offset):
                builder.require_independent_tabs(self.binary(b"x" * offset + marker))
        for content in (b"", b"porta-independent-tab", b"independent-tabs"):
            with self.subTest(content=content), self.assertRaises(RuntimeError):
                builder.require_independent_tabs(self.binary(content))
        self.execute_command.assert_not_called()

    def test_tabs_without_display_refuses_before_launch(self):
        self.binary()
        with self.assertRaisesRegex(RuntimeError, "WSLg|画面"):
            builder.execute(self.root, "tabs", 1)
        self.build.assert_not_called()
        self.prepare.assert_not_called()
        self.execute_command.assert_not_called()

    def test_tabs_preflight_requires_existing_binary_without_disk_budget(self):
        (self.root / builder.MARKER).write_text(builder.REVISION)
        with patch.object(sys, "platform", "linux"), patch("platform.machine", return_value="x86_64"), \
                patch("os.getuid", return_value=1000), patch.object(builder, "available_ram", return_value=4 * builder.GB), \
                patch.object(builder, "budget") as budget:
            with self.assertRaises(RuntimeError):
                builder.preflight(self.root, "tabs", 1)
            self.binary()
            self.assertEqual(builder.preflight(self.root, "tabs", 1), 1)
            budget.assert_not_called()

    def test_real_shell_check_precedes_isolation_checks(self):
        for supported in (False, True):
            with self.subTest(supported=supported):
                binary = self.binary(b"porta-shell-extension" if supported else b"old")
                self.execute_command.reset_mock()
                builder.execute(self.root, "core-only", 1)
                calls = self.execute_command.call_args_list
                self.assertEqual(len(calls), 2 if supported else 1)
                if supported:
                    self.assertEqual(calls[0].args[1:5], ("xvfb-run", "-a", "env", "PORTA_LIVE_TABS=1"))
                    self.assertEqual(calls[0].args[-2:], (builder.REPO / "browser/frame_test.py", binary))
                self.assertIn("--isolated", calls[-1].args)

    def test_windows_frame_launcher_opts_in_only_inside_private_xvfb(self):
        script = (builder.REPO / "tests/partitions/Porta-WSL.cmd").read_text(encoding="ascii")
        frame = script.split("\n:frame\n")[1].split("\n:retest\n")[0]
        self.assertEqual(script.count("PORTA_LIVE_TABS"), 1)
        self.assertEqual([line for line in frame.splitlines() if "--exec" in line], [
            '"%wslExe%" -d Ubuntu-24.04 -u porta --exec /usr/bin/xvfb-run -a '
            '/usr/bin/env PORTA_LIVE_TABS=1 /usr/bin/python3 -Bu browser/frame_test.py "/home/porta/%binary%" || goto failed'
        ])
        self.assertNotIn("build-linux.sh", frame)
        self.assertNotIn("PORTA_LIVE_TABS", (builder.REPO / "Porta.cmd").read_text())

    def test_live_tab_keys_are_opted_in_only_inside_xvfb(self):
        self.binary()
        for action in ("test-only", "core-only"):
            with self.subTest(action=action):
                self.execute_command.reset_mock()
                builder.execute(self.root, action, 1)
                command = list(map(str, self.execute_command.call_args.args))
                self.assertIn("xvfb-run", command)
                self.assertIn("PORTA_LIVE_TABS=1", command)
                self.assertLess(command.index("xvfb-run"), command.index("PORTA_LIVE_TABS=1"))
                self.assertNotIn("PORTA_LIVE_TABS", os.environ)
                self.build.assert_not_called()
        with patch.object(sys, "argv", ["build", "--stock-control"]):
            self.execute_command.reset_mock()
            builder.main()
            command = list(map(str, self.execute_command.call_args.args))
            self.assertLess(command.index("xvfb-run"), command.index("PORTA_LIVE_TABS=1"))
            self.assertIn("--stock", command)
            self.assertNotIn("PORTA_LIVE_TABS", os.environ)


class IndependentTabsPatchTest(OfflineCase):
    def test_source_check_pins_tabstrip_and_checks_all_patches(self):
        self.assertEqual(probes.SOURCES["browser_tabstrip.cc"],
                         "1c881d1189eaaaa91ce7c24c432b67ddb1fb802655a8c5c17c19b7a40d55e5c8")
        fixture = b"// pinned source fixture\n"
        digests = {name: hashlib.sha256(fixture).hexdigest() for name in probes.SOURCES}
        with patch.object(probes, "FRAME_V1", hashlib.sha256(fixture).hexdigest()), patch.object(probes, "SOURCES", digests), \
                patch.object(probes, "download", side_effect=lambda url, dest, digest, **kw: dest.write_bytes(fixture)) as download, \
                patch("subprocess.run") as execute:
            probes.check_patch(self.root)
            downloads = [c for c in download.call_args_list if "browser_tabstrip.cc" in c.args[0]]
            self.assertEqual(len(downloads), 1)
            self.assertIn("refs/tags/156.0.8078.80/", downloads[0].args[0])
            self.assertTrue(downloads[0].kwargs["encoded"])
            commands = [list(c.args[0]) for c in execute.call_args_list]
            for name in ("chromium.patch", "independent-tabs.patch", "porta-shell.patch",
                         "porta-frame-upgrade.patch", "porta-window-controls.patch", "session-tabs.patch", "session-links.patch", "session-bar.patch",
                         "caption.patch", "compact-frame.patch", "sidebar.patch"):
                file = probes.HERE / name
                for options in (("--check",), (), ("--reverse", "--check"), ("--reverse",)):
                    self.assertIn(["git", "apply", *options, file], commands)
            self.assertLess(commands.index(["git", "apply", probes.HERE / "chromium.patch"]),
                            commands.index(["git", "apply", probes.HERE / "independent-tabs.patch"]))
            self.assertTrue(all(c.kwargs["check"] for c in execute.call_args_list))

    def test_upgrade_only_for_exact_previous_frame(self):
        frame = self.root / probes.FRAME
        frame.parent.mkdir(parents=True)
        for contents in (b"upstream", b"previous", b"previous-edited", b"updated"):
            with self.subTest(contents=contents), patch.object(builder, "apply_patch") as apply, \
                    patch.object(builder, "FRAME_V1", hashlib.sha256(b"previous").hexdigest()):
                frame.write_bytes(contents)
                builder.apply_shell(self.root)
                expected = [call(self.root, probes.HERE / "porta-shell.patch")]
                if contents == b"previous":
                    expected.insert(0, call(self.root, probes.HERE / "porta-frame-upgrade.patch"))
                self.assertEqual(apply.call_args_list, expected)

    def test_preview_session_frames_stop_before_touching_sources(self):
        for digest in builder.PREVIEW_SESSION_FRAMES:
            with self.subTest(digest=digest), patch.object(builder, "source_hash", return_value=digest), \
                    patch.object(builder, "apply_patch") as apply:
                with self.assertRaisesRegex(RuntimeError, "旧試作版の session-tabs.patch"):
                    builder.apply_patches(self.root)
                apply.assert_not_called()
                self.execute_command.assert_not_called()

    def test_source_integrity_failure_stops_before_patch(self):
        with patch.object(probes, "download", side_effect=RuntimeError("checksum mismatch")), \
                patch("subprocess.run") as execute:
            with self.assertRaisesRegex(RuntimeError, "checksum"):
                probes.check_patch(self.root)
            execute.assert_not_called()

    def test_checksum_verifies_decoded_source_bytes(self):
        import base64
        import hashlib
        source = b"// local fixture, no fetch\n"
        path = self.root / "source.cc"
        for digest, passes in ((hashlib.sha256(source).hexdigest(), True), ("0" * 64, False)):
            with self.subTest(passes=passes), patch("subprocess.run", side_effect=lambda *a, **k: path.write_bytes(base64.b64encode(source))):
                if passes:
                    probes.download("https://example.invalid/fixture", path, digest, encoded=True)
                    self.assertEqual(path.read_bytes(), source)
                else:
                    with self.assertRaises(RuntimeError):
                        probes.download("https://example.invalid/fixture", path, digest, encoded=True)

    def test_build_applies_incremental_patch_after_original(self):
        # Invoke the real orchestration, with every tool and checkout mocked.
        # A separate temporary workspace keeps this test independent of launch fixtures.
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ), \
                patch.object(builder, "checkout"), patch.object(builder, "check_revision"), \
                patch.object(builder, "apply_patch") as apply, patch.object(builder, "run"):
            work = Path(folder)
            self.real_build(work, False, 1)
            self.assertEqual(apply.call_args_list, [call(work / "src", probes.HERE / "chromium.patch"),
                                                   call(work / "src", probes.HERE / "independent-tabs.patch"),
                                                   call(work / "src", probes.HERE / "porta-shell.patch"),
                                                   call(work / "src", probes.HERE / "porta-window-controls.patch"),
                                                   call(work / "src", probes.HERE / "session-tabs.patch"),
                                                   call(work / "src", probes.HERE / "session-links.patch"),
                                                   call(work / "src", probes.HERE / "session-bar.patch"),
                                                   call(work / "src", probes.HERE / "caption.patch"),
                                                   call(work / "src", probes.HERE / "compact-frame.patch"),
                                                   call(work / "src", probes.HERE / "sidebar.patch")])

    def test_reapply_checks_earlier_patch_unless_overlapping_file_is_exact(self):
        for name, (path, digest) in builder.LINK_OVERLAPS.items():
            for actual in (None, "edited", digest):
                with self.subTest(name=name, actual=actual), patch.object(builder, "source_hash", return_value=actual), \
                        patch.object(builder, "apply_patch") as apply, patch.object(builder, "run") as run:
                    builder.apply_before_links(self.root, name)
                    if actual == digest:
                        apply.assert_not_called()
                        run.assert_called_once_with(self.root, "git", "apply", "--reverse", "--check",
                                                    "--exclude=" + path, probes.HERE / name)
                    else:
                        run.assert_not_called()
                        apply.assert_called_once_with(self.root, probes.HERE / name)

    def test_partial_bar_stops_before_writing(self):
        for edited in set(builder.BAR_FILES) - {builder.FRAME}:
            def digest(path):
                key = path.relative_to(self.root)
                return "edited" if key == edited else builder.BAR_FILES[key]
            with self.subTest(path=edited), patch.object(builder, "source_hash", side_effect=digest):
                with self.assertRaisesRegex(RuntimeError, "タブ列"):
                    builder.apply_patches(self.root)
                self.execute_command.assert_not_called()

    def test_additional_patch_conflict_never_reaches_compiler(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ), \
                patch.object(builder, "checkout"), patch.object(builder, "check_revision"), \
                patch.object(builder, "apply_patch", side_effect=[None, subprocess.CalledProcessError(1, "patch")]), \
                patch.object(builder, "run") as execute:
            with self.assertRaises(subprocess.CalledProcessError):
                self.real_build(Path(folder), False, 1)
            self.assertFalse(any(c.args[1] in ("gn", "autoninja") for c in execute.call_args_list))

    def test_additional_patch_reuse_and_conflict_are_fail_closed(self):
        patch_file = probes.HERE / "independent-tabs.patch"
        for already_applied in (True, False):
            with self.subTest(already_applied=already_applied), \
                    patch("subprocess.run", return_value=Mock(returncode=0 if already_applied else 1)):
                self.execute_command.reset_mock()
                builder.apply_patch(self.root, patch_file)
                expected = [] if already_applied else [call(self.root, "git", "apply", "--check", patch_file),
                                                       call(self.root, "git", "apply", patch_file)]
                expected.append(call(self.root, "git", "apply", "--reverse", "--check", patch_file))
                self.assertEqual(self.execute_command.call_args_list, expected)
        with patch("subprocess.run", return_value=Mock(returncode=1)):
            self.execute_command.reset_mock()
            self.execute_command.side_effect = subprocess.CalledProcessError(1, "patch check")
            with self.assertRaises(subprocess.CalledProcessError):
                builder.apply_patch(self.root, patch_file)
            self.execute_command.assert_called_once_with(self.root, "git", "apply", "--check", patch_file)

    def test_prepare_tests_copies_keyboard_helper(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ), \
                patch("shutil.which", side_effect=lambda name: "/usr/bin/" + name), \
                patch("subprocess.check_output", return_value="v24.0.0"), \
                patch.object(builder, "download") as download, patch.object(builder, "run"):
            work = Path(folder)
            lab = self.real_prepare(work)
            self.assertEqual((lab / "tests/partitions/tab_key.py").read_bytes(),
                             (probes.HERE / "tab_key.py").read_bytes())
            for name in ("link-tabs.cjs", "marker-lifecycle.cjs"):
                self.assertEqual((lab / "tests/partitions" / name).read_bytes(),
                                 (probes.HERE / name).read_bytes())
            download.assert_not_called()


class IndependentTabsInputSafetyTest(OfflineCase):
    def isolated_display(self):
        authority = self.root / "xvfb-run.a1B2" / "Xauthority"
        authority.parent.mkdir(mode=0o700)
        authority.write_bytes(b"dummy; never read")
        authority.chmod(0o600)
        os.environ.update(PORTA_LIVE_TABS="1", DISPLAY=":99", XAUTHORITY=str(authority))
        self.stack.enter_context(patch.object(sys, "platform", "linux"))
        self.stack.enter_context(patch.object(os, "getppid", return_value=300))
        self.processes = {
            100: (["/usr/bin/Xvfb", ":99", "-auth", str(authority)], 200),
            200: (["/bin/sh", "/usr/bin/xvfb-run", "-a"], 1),
            300: (["node", "check.cjs"], 200),
        }
        self.stack.enter_context(patch.object(tab_key, "process", side_effect=lambda pid: self.processes[pid]))
        original = Path.read_text
        self.stack.enter_context(patch.object(Path, "read_text", lambda path, *a, **kw:
                                              "100" if str(path) == "/tmp/.X99-lock" else original(path, *a, **kw)))
        return authority

    def test_explicit_private_xvfb_is_accepted_without_native_input(self):
        self.isolated_display()
        for display in (":99", ":99.0"):
            with self.subTest(display=display), patch.dict(os.environ, {"DISPLAY": display}):
                self.assertEqual(tab_key.private_display(), display)
        self.library.assert_not_called()

    def test_desktop_and_untrusted_environment_are_refused_before_native_input(self):
        authority = self.isolated_display()
        for change in ({"PORTA_LIVE_TABS": ""}, {"PORTA_LIVE_TABS": "0"}, {"DISPLAY": ""},
                       {"DISPLAY": ":0"}, {"DISPLAY": "localhost:99"}, {"DISPLAY": ":99.1"},
                       {"XAUTHORITY": ""}, {"XAUTHORITY": str(self.root / ".Xauthority")},
                       {"XAUTHORITY": "xvfb-run.test/Xauthority"}):
            with self.subTest(change=change), patch.dict(os.environ, change), self.assertRaises(RuntimeError):
                tab_key.private_display()
        for path, unsafe, safe in ((authority, 0o644, 0o600), (authority.parent, 0o755, 0o700)):
            with self.subTest(path=path):
                path.chmod(unsafe)
                with self.assertRaises(RuntimeError):
                    tab_key.private_display()
                path.chmod(safe)
        with patch.object(sys, "platform", "darwin"), self.assertRaises(RuntimeError):
            tab_key.private_display()
        self.library.assert_not_called()

    def test_symlink_authority_is_refused(self):
        authority = self.isolated_display()
        target = self.root / "cookie"
        authority.rename(target)
        authority.symlink_to(target)
        with self.assertRaises(RuntimeError):
            tab_key.private_display()
        self.library.assert_not_called()

    def test_matching_display_name_alone_cannot_authorize_a_foreign_server(self):
        authority = self.isolated_display()
        original = self.processes[100]
        for entry in ((["Xorg", ":99", "-auth", str(authority)], 200),
                      (["Xvfb", ":98", "-auth", str(authority)], 200),
                      (["Xvfb", ":99", "-auth", str(self.root / "other")], 200),
                      (["Xvfb", ":99", "-auth"], 200),
                      (["Xvfb", ":99", "-auth", str(authority)], 999)):
            with self.subTest(entry=entry):
                self.processes[100] = entry
                with self.assertRaises(RuntimeError):
                    tab_key.private_display()
        self.processes[100] = original
        self.processes[200] = (["unrelated-process"], 1)
        with self.assertRaises(RuntimeError):
            tab_key.private_display()
        self.library.assert_not_called()

    def test_browser_must_be_direct_child_with_all_disposable_test_flags(self):
        profile = self.root / "porta-tabs-fixture" / "profile"
        args = ["/fake/chrome", "--user-data-dir=" + str(profile), "--remote-debugging-port=0",
                "--ozone-platform=x11", "--porta-independent-tabs"]
        with patch.object(os, "getppid", return_value=300), patch.object(tab_key, "process") as process:
            for invalid_args, parent in [(args, 301), *[(args[:i] + args[i + 1:], 300) for i in range(1, len(args))],
                                         (args + ["--user-data-dir=/other"], 300), (args + ["--type=renderer"], 300),
                                         (args + ["--ozone-platform=wayland"], 300), (args + ["--"], 300)]:
                os.environ["PORTA_TEST_BROWSER_ARGV"] = json.dumps(invalid_args)
                for observed in (invalid_args, [" ".join(invalid_args)]):
                    with self.subTest(args=observed, parent=parent):
                        process.return_value = observed, parent
                        with self.assertRaises(RuntimeError):
                            tab_key.browser_process(400, str(profile))
        self.library.assert_not_called()

    def test_linux_chromium_process_title_matches_complete_harness_launch(self):
        profile = self.root / "porta-tabs-toIA8P" / "profile"
        args = ["/fake/chrome", "--user-data-dir=" + str(profile), "--remote-debugging-port=0",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
                "--ozone-platform=x11", "--porta-independent-tabs", "http://localhost:1234/a"]
        title = " ".join(args)
        os.environ["PORTA_TEST_BROWSER_ARGV"] = json.dumps(args)
        with patch.object(os, "getppid", return_value=300), patch.object(tab_key, "process") as process:
            for observed in (args, [title]):
                with self.subTest(fields=len(observed)):
                    process.return_value = observed, 300
                    tab_key.browser_process(400, str(profile))
            for observed in ([], [title[:-1]], [title + " --unknown"], [title.replace("chrome", "other")],
                             [title.replace("profile", "foreign")], title.split(" "), [title, "--extra"]):
                with self.subTest(observed=observed):
                    process.return_value = observed, 300
                    with self.assertRaisesRegex(RuntimeError, "launch record mismatch"):
                        tab_key.browser_process(400, str(profile))
            process.return_value = [title], 300
            # An option embedded in a different argument cannot satisfy the guard.
            combined = args[:3] + [" ".join(args[3:6])] + args[6:]
            for record in ("null", "[]", "[1]", json.dumps([title]), json.dumps(combined)):
                with self.subTest(record=record), patch.dict(os.environ, PORTA_TEST_BROWSER_ARGV=record):
                    with self.assertRaises(RuntimeError):
                        tab_key.browser_process(400, str(profile))
        self.library.assert_not_called()

    def test_check_only_and_guard_failure_never_inject_keys(self):
        self.isolated_display()
        with patch.object(sys, "argv", ["tab_key", "--check-only"]), patch.object(tab_key, "send_ctrl_t") as send:
            tab_key.main()
            send.assert_not_called()
        with patch.object(sys, "argv", ["tab_key", "--browser-pid", "400", "--profile", "/tmp/not-a-test"]), \
                patch.object(tab_key, "browser_process", side_effect=RuntimeError("wrong browser")), \
                patch.object(tab_key, "send_ctrl_t") as send:
            with self.assertRaisesRegex(RuntimeError, "wrong browser"):
                tab_key.main()
            send.assert_not_called()
        self.library.assert_not_called()

    def test_link_menu_checks_display_and_target_before_input(self):
        self.isolated_display()
        profile = "/tmp/porta-tabs-fixture/profile"
        argv = ["tab_key", "--link-menu", "--browser-pid", "400", "--profile", profile]
        with patch.object(tab_key, "send_test_keys") as send, patch.object(tab_key, "browser_process") as guard:
            with patch.object(sys, "argv", argv + ["--check-only"]):
                tab_key.main()
                guard.assert_not_called()
                send.assert_not_called()
            with patch.object(sys, "argv", argv):
                guard.side_effect = RuntimeError("wrong browser")
                with self.assertRaisesRegex(RuntimeError, "wrong browser"):
                    tab_key.main()
                send.assert_not_called()
                guard.side_effect = None
                tab_key.main()
                self.assertEqual(guard.call_args_list, [call(400, profile)] * 2)
                send.assert_called_once_with(":99", 400, link_menu=True)
        self.library.assert_not_called()

    def test_native_connection_failure_never_emits_key_events(self):
        # Even the libraries are Python mocks; no X11 connection can be made.
        x11, xtst = Mock(), Mock()
        x11.XOpenDisplay.return_value = None
        with patch.object(ctypes, "CDLL", side_effect=[x11, xtst]):
            with self.assertRaises(RuntimeError):
                tab_key.send_ctrl_t(":99", 400)
        xtst.XTestFakeKeyEvent.assert_not_called()


class HomeLaunchTest(OfflineCase):
    def test_home_never_builds_or_installs_node_dependencies(self):
        binary = self.binary(b'porta-lab-port')
        with patch.dict(os.environ, {'DISPLAY': ':0'}):
            builder.execute(self.root, 'home', 1)
        self.execute_command.assert_called_once_with(
            self.root, sys.executable, '-B', builder.REPO / 'browser/workspace.py',
            binary, self.root / 'tabs-profile')
        self.prepare.assert_not_called()
        self.build.assert_not_called()

    def test_home_rejects_missing_display(self):
        self.binary()
        with self.assertRaisesRegex(RuntimeError, 'WSLg'):
            builder.execute(self.root, 'home', 1)
        self.execute_command.assert_not_called()

    def test_wsl_menu_guards_build_and_retest_paths(self):
        script = (builder.REPO / "tests/partitions/Porta-WSL.cmd").read_text(encoding="ascii")
        self.assertIn('pushd "%~dp0..\\.."', script)
        for key, action in enumerate(("home", "update", "retest", "frame", "wayland", "menu", "done"), 1):
            with self.subTest(key=key):
                self.assertIn(f"if errorlevel {key} goto {action}", script)
                self.assertIn(f"\n:{action}\n", script)
        self.assertIn('set "testOnly=--test-only"\ngoto verify', script)
        self.assertIn('set "testOnly="\n\n:verify', script)
        verify = script.split("\n:verify\n")[1].split("\n:wayland\n")[0]
        self.assertIn('test -x "/home/porta/%binary%" || goto unbuilt', verify)
        self.assertIn('test -f "/home/porta/%work%/.synced" || goto unbuilt', verify)
        self.assertIn('build-linux.sh %testOnly% || goto failed\ngoto launch', verify)

    def test_windows_launcher_only_probes_and_runs_home(self):
        script = (builder.REPO / "tests/partitions/Porta-WSL.cmd").read_text(encoding="ascii")
        self.assertIn('set "work=porta-chromium/' + probes.VERSION + '"', script)
        self.assertIn('set "binary=%work%/src/out/Porta/chrome"', script)
        script = script.split("\n:home\n")[1]
        known = '-d Ubuntu-24.04 -u porta --exec '
        probe = known + '/usr/bin/stat -c %%n /home/porta/%binary%'
        launch = known + '/bin/bash tests/partitions/build-linux.sh --home'
        self.assertLess(script.index(probe), script.index(launch))
        self.assertLess(script.index(launch), script.index('call :probe Ubuntu-24.04'))
        self.assertIn('call :probe Ubuntu -u porta', script)
        self.assertIn(launch + '\ngoto result', script)
        for text in ('--setup', '--menu', 'docker-desktop', 'PORTA_WSL_DISTRO',
                     'WSLENV', '--cd', '>nul', '2>&1', '-d "'):
            with self.subTest(text=text):
                self.assertNotIn(text, script)


if __name__ == "__main__":
    unittest.main()
