"""Search compatibility, launch isolation and redacted crash reporting."""
from io import BytesIO
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import launcher
import workspace


class OmniboxTest(unittest.TestCase):
    def test_pinned_flags_only_used_in_windows_browser(self):
        self.assertEqual(workspace.omnibox_switches("darwin"), [])
        self.assertEqual(workspace.omnibox_switches("linux"), [])
        switches = workspace.omnibox_switches("win32")
        self.assertEqual(len(switches), 2)
        self.assertEqual(switches[0], "--enable-features=WebUIOmniboxFullPopup")
        self.assertTrue(switches[1].startswith("--disable-features="))
        self.assertEqual(set(switches[1].split("=")[1].split(",")), {
            "Prewarm", "SearchPrefetchServicePrefetching", "OmniboxDuiPrerendering",
            "DsePreload2", "WebUIOmniboxAimPopup",
        })

    def test_existing_profile_and_two_fixed_sessions_survive_switches(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(workspace, "serve") as serve, \
                patch.object(workspace, "capabilities", return_value=(True, False, True)), \
                patch.object(workspace.subprocess, "run") as run, patch.object(sys, "platform", "win32"):
            serve.return_value.__enter__.return_value = "localhost:32145"
            run.return_value.returncode = 0
            profile = Path(tmp) / "tabs-profile"
            profile.mkdir()
            marker = profile / "existing"
            marker.write_bytes(b"preserve")
            workspace.launch(Path(tmp) / "chrome.exe", profile)
            run.assert_called_once()
            args = run.call_args.args[0]
            self.assertEqual(args[-2:], ["http://localhost:32145/a", "http://localhost:32145/b"])
            self.assertIn("--user-data-dir=" + str(profile), args)
            self.assertIn("--porta-independent-tabs", args)
            self.assertIn("--porta-lab-port=32145", args)
            self.assertTrue(any(arg.startswith("--porta-shell-extension=") for arg in args[1:]))
            for switch in workspace.omnibox_switches("win32"):
                self.assertEqual(args.count(switch), 1)
            self.assertFalse(any(arg.split("=")[0] in {"--enable-logging", "--log-file"}
                                 for arg in args[1:]))
            self.assertEqual(args.count("--log-level=3"), 1)
            self.assertNotIn("--no-sandbox", args)
            self.assertNotIn("--disable-extensions", args)
            self.assertEqual(marker.read_bytes(), b"preserve")
            self.assertTrue(run.call_args.kwargs["stderr"].closed)

    def test_windows_browser_only_adds_severity_filter_and_redirects_stderr(self):
        command = ["chrome.exe", "--user-data-dir=profile", "--porta-independent-tabs"]
        env = {"PORTA_EXAMPLE": "fixture"}
        with patch.object(sys, "platform", "win32"), patch.object(subprocess, "run") as run:
            run.return_value.returncode = 0
            workspace.run_browser(command, env)
        run.assert_called_once()
        self.assertEqual(run.call_args.args[0], [command[0], "--log-level=3", *command[1:]])
        self.assertEqual(run.call_args.kwargs["env"], env)
        self.assertTrue(run.call_args.kwargs["stderr"].closed)

    def test_extract_source_without_message_or_path(self):
        for line, location in (
            (b"[345:15:1212/010203.456:FATAL:chrome\\browser\\test.cc:321] secret", "test.cc:321"),
            (b"[1:2:1223/001234.999000:FATAL:src/other.h:9] secret", "other.h:9"),
            (b"[120:23:1217/172335.300:FATAL:chrome\\browser\\ui\\views\\location_bar\\location_bar_view.cc:1972] "
             b"Widget state mismatch in kNone: classic=1 aim=0", "location_bar_view.cc:1972"),
            (b"[FATAL:old.cc:1]\n[FATAL:current.cc:2]", "current.cc:2"),
            (b"[FATAL:discard.cc:11]\n" + b"x" * 300000, None),
            (b"some unrelated text [FATAL:fake.cc:44]", None),
            (b"[FATAL:https://private.example/page:5]", None),
            (b"[12:25:ERROR:bad.cc:2] secret", None),
            (b"\xff\xff", None),
        ):
            with self.subTest(location=location):
                self.assertEqual(workspace.fatal_location(BytesIO(line)), location)

    def test_report_breakpoint_without_raw_command_even_without_fatal_line(self):
        for status, line in ((2147483651, b"[FATAL:browser/test.cc:321] secret"), (-2147483645, b"")):
            def crash(command, *, env, stderr):
                self.assertNotIn("--enable-logging=stderr", command)
                self.assertIn("--log-level=3", command)
                stderr.write(line)
                return subprocess.CompletedProcess(command, status)
            with self.subTest(status=status), patch.object(sys, "platform", "win32"), \
                    patch.object(subprocess, "run", side_effect=crash) as run, \
                    self.assertRaisesRegex(RuntimeError, "0x80000003") as caught:
                workspace.run_browser(["chrome.exe", "--user-data-dir=private", "https://secret"], None)
            run.assert_called_once()
            self.assertEqual("test.cc:321" in str(caught.exception), bool(line))
            for value in ("secret", "private", "chrome.exe"):
                self.assertNotIn(value, str(caught.exception))
            self.assertTrue(run.call_args.kwargs["stderr"].closed)
