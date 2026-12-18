"""Exercise distribution gates without signing, submitting or executing any files."""
from contextlib import redirect_stdout
from io import StringIO
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import signing


HASH = "A1" * 20
TEAM = "ABCD123456"


class SigningTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="Porta 検証 ")
        self.addCleanup(tmp.cleanup)
        self.app = Path(tmp.name).resolve()
        self.tool = self.app / "sdk/signtool.exe"

    def files(self, *names):
        for name in names:
            path = self.app / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()

    def test_windows_identity_probe_only_requests_current_code_signing_keys(self):
        with patch.object(signing, "capture", return_value=(HASH.lower()+"\r\n"+HASH+"\r\n").encode()) as run:
            self.assertEqual(signing.identities("win32"), {HASH})
            args = run.call_args.args[0]
            self.assertIn("-NonInteractive", args)
            self.assertIn("-NoProfile", args)
            for part in (r"Cert:\CurrentUser\My", "-CodeSigningCert", "HasPrivateKey", "NotAfter", "NotBefore"):
                self.assertIn(part, args[-1])
            self.assertNotIn("Export", args[-1])

    def test_windows_readiness_does_not_print_identifiers_or_command_output(self):
        for data, installed, result in [(HASH, True, 0), ("", True, 1), ("private detail", True, 1), (HASH, False, 1)]:
            with self.subTest(data=data, installed=installed), patch.object(signing, "signtool", return_value=self.tool), \
                    patch.object(signing, "capture", return_value=data.encode()), redirect_stdout(StringIO()) as out:
                self.tool.parent.mkdir(exist_ok=True)
                if installed:
                    self.tool.touch()
                else:
                    self.tool.unlink(missing_ok=True)
                self.assertEqual(signing.doctor("win32"), result)
                self.assertNotIn(HASH, out.getvalue())
                self.assertNotIn("private detail", out.getvalue())

    def test_mac_only_counts_valid_developer_id_application(self):
        for cert, result in (("Developer ID Application", 0), ("Developer ID Installer", 1),
                             ("Apple Development", 1), ("Apple Distribution", 1)):
            log = f'  1) {HASH} "{cert}: Private User ({TEAM})"\n 1 valid identities found'
            with self.subTest(cert=cert), patch.object(Path, "is_file", return_value=True), \
                    patch.object(signing, "capture", side_effect=[b"path", b"path", log.encode()]) as run, \
                    redirect_stdout(StringIO()) as out:
                self.assertEqual(signing.doctor("darwin"), result)
                self.assertEqual([c.args[0] for c in run.call_args_list],
                                 [["/usr/bin/xcrun", "--find", t] for t in ("notarytool", "stapler")] +
                                 [["/usr/bin/security", "find-identity", "-v", "-p", "codesigning"]])
                for secret in (HASH, TEAM, "Private User"):
                    self.assertNotIn(secret, out.getvalue())

    def test_missing_tool_or_unavailable_store_does_not_pass(self):
        for failure in (OSError(), subprocess.TimeoutExpired("check", 60), subprocess.CalledProcessError(1, "check")):
            with self.subTest(error=failure), patch.object(signing, "capture", side_effect=failure), \
                    redirect_stdout(StringIO()) as out:
                self.assertEqual(signing.doctor("darwin"), 1)
                self.assertIn("照会できません", out.getvalue())
                self.assertIn("未検出 notarytool", out.getvalue())

    def windows(self):
        self.files("Porta.exe", "engine/chrome.exe", "engine/156.0.8078.80/chrome.dll",
                   "engine/chrome_elf.DLL", "_internal/tool.pyd", "_internal/data.txt")

    def test_windows_checks_all_executables_and_pins_three_publishers(self):
        self.windows()
        with patch.object(signing, "signtool", return_value=self.tool), \
                patch.object(signing, "capture", return_value=HASH.encode()+b"\r\n") as run:
            signing.verify_windows(self.app, HASH.lower())
            verified, pinned = [], []
            for call in run.call_args_list:
                args = call.args[0]
                if args[0] == self.tool:
                    self.assertEqual(args[1:-1], ["verify", "/pa", "/all", "/tw"])
                    verified.append(args[-1].name)
                else:
                    self.assertIn("Get-AuthenticodeSignature -LiteralPath", args[-1])
                    pinned.append(Path(call.kwargs["env"]["PORTA_CHECK_FILE"]).name)
            self.assertCountEqual(pinned, ["Porta.exe", "chrome.exe", "chrome.dll"])
            self.assertCountEqual(verified, [*pinned, "chrome_elf.DLL", "tool.pyd"])

    def test_windows_refuses_missing_changed_or_invalid_files(self):
        self.windows()
        with patch.object(signing, "signtool", return_value=self.tool), \
                patch.object(signing, "capture", return_value=HASH.encode()) as run:
            for value in ("", "x"*40, "F"*40, HASH + " "):
                with self.subTest(value=value), self.assertRaises(ValueError):
                    signing.verify_windows(self.app, value)
            for code in (1, 2):
                run.side_effect = subprocess.CalledProcessError(code, "verify")
                with self.subTest(status=code), self.assertRaises(RuntimeError):
                    signing.verify_windows(self.app, HASH)
            run.side_effect = None
            (self.app / "Porta.exe").unlink()
            with self.assertRaises(ValueError):
                signing.verify_windows(self.app, HASH)
            self.files("Porta.exe", "engine/chrome.dll")
            with self.assertRaises(ValueError):
                signing.verify_windows(self.app, HASH)

    @unittest.skipIf(os.name == "nt", "symlink creation can require an elevated token")
    def test_windows_rejects_links(self):
        self.windows()
        (self.app / "linked.dll").symlink_to(self.app / "Porta.exe")
        with patch.object(signing, "signtool", return_value=self.tool), \
                patch.object(signing, "capture", return_value=HASH.encode()), self.assertRaisesRegex(ValueError, "リンク"):
            signing.verify_windows(self.app, HASH)

    def mac(self):
        self.files("Contents/MacOS/Porta", "Contents/Frameworks/Chromium.app/Contents/MacOS/Chromium")

    def test_mac_checks_engine_and_app_then_ticket_and_gatekeeper(self):
        self.mac()
        with patch.object(signing, "capture") as run:
            signing.verify_mac(self.app, TEAM)
            engine, app, ticket, gate = [c.args[0] for c in run.call_args_list]
            self.assertEqual(engine[-1], self.app/"Contents/Frameworks/Chromium.app")
            self.assertEqual(app[-1], self.app)
            for args in (engine, app):
                self.assertIn("--deep", args)
                self.assertIn("--strict", args)
                self.assertIn("--verify", args)
                self.assertNotIn("--sign", args)
                rule = args[args.index("-R")+1]
                self.assertTrue(rule.startswith("=anchor apple generic"))
                self.assertIn("1.2.840.113635.100.6.1.13", rule)
                self.assertIn(TEAM, rule)
            self.assertEqual(ticket, ["/usr/bin/xcrun", "stapler", "validate", self.app])
            self.assertEqual(gate, ["/usr/sbin/spctl", "--assess", "--type", "execute", self.app])

    def test_mac_failures_stop_at_each_stage(self):
        self.mac()
        for step in range(4):
            failure = subprocess.CalledProcessError(1, "check")
            with self.subTest(step=step), patch.object(signing, "capture", side_effect=[b""]*step+[failure]) as run, \
                    self.assertRaises(RuntimeError):
                signing.verify_mac(self.app, TEAM)
            self.assertEqual(run.call_count, step+1)

    def test_mac_rejects_invalid_team_and_missing_engines_before_tools(self):
        with patch.object(signing, "capture") as run:
            for value in ("", TEAM, '123" or true', "TOO-SHORT"):
                with self.subTest(team=value), self.assertRaises(ValueError):
                    signing.verify_mac(self.app, value)
            run.assert_not_called()

    def test_menu_default_is_read_only(self):
        with patch.object(sys, "argv", ["signing.py"]), patch.object(signing.launcher, "host", return_value="darwin"), \
                patch.object(signing, "doctor", return_value=1) as doctor, patch.object(signing, "capture") as call:
            self.assertEqual(signing.main(), 1)
            doctor.assert_called_once_with("darwin")
            call.assert_not_called()
