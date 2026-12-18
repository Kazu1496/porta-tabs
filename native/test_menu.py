"""Launcher checks never use a real browser, build directory or installer."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import menu


class LauncherTests(unittest.TestCase):
    def choose(self, system, inputs, code=0):
        with patch.object(sys, "platform", system), patch("builtins.input", side_effect=inputs), \
                patch.object(sys, "stdin", StringIO()), redirect_stdout(StringIO()) as output, \
                patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], code)) as run:
            result = menu.main()
        self.assertEqual(result, code)
        return run, output.getvalue()

    def test_native_routes(self):
        build, tests = "native/build.py", "tests/acceptance/run.py"
        for system in ("win32", "darwin"):
            cases = {
                "": [build, "run"],
                "4": [build, "run"],
                " u ": [tests, "--native", "--update", "--open-on-success"],
                "3": [tests, "--native"],
                "r": [tests, "--native", "--worker-only"],
                "5": [build, "passkey"],
                "i": [build, "installer", "--open-installer"],
                "1": [build, "doctor"],
                "2": [build, "build"],
                "6": [build, "package"],
            }
            if system == "win32":
                cases["s"] = ["native/win_tools.py"]
                cases["b"] = [build, "build", "--resume", "--jobs", "2"]
            for key, args in cases.items():
                with self.subTest(system=system, key=key):
                    run, output = self.choose(system, [key])
                    self.assertTrue((menu.ROOT / args[0]).is_file())
                    run.assert_called_once_with([sys.executable, "-X", "utf8", "-B", *args], cwd=menu.ROOT)
                    self.assertIn("Enter / 4", output)
                    self.assertIn("[U]", output)
                    self.assertEqual("[S]" in output, system == "win32")
                    self.assertEqual("[B]" in output, system == "win32")

    def test_invalid_or_cancelled_selection_never_starts_a_command(self):
        for system, keys in (("darwin", ["S", "B", "7"]), ("win32", ["U & exit", "42", "q"]),
                             ("win32", ["7"]), ("darwin", ["Q"])):
            with self.subTest(system=system, keys=keys):
                run, _ = self.choose(system, keys)
                run.assert_not_called()
        self.choose("linux", [], 1)[0].assert_not_called()

    def test_failure_is_propagated_without_retry_or_open(self):
        for key in ("U", "3", "R", "2", "4", "B", "S", "I"):
            with self.subTest(key=key):
                run, _ = self.choose("win32", [key], 23)
                run.assert_called_once()

    def test_one_native_entry_per_platform(self):
        names = {p.name for p in menu.ROOT.iterdir() if p.suffix.lower() in (".cmd", ".bat", ".command")}
        self.assertEqual(names, {"Porta.cmd", "Porta.command"})
        win = (menu.ROOT / "Porta.cmd").read_text(encoding="ascii")
        self.assertIn('pushd "%~dp0"', win)
        self.assertIn(r'py -3 -X utf8 -B native\menu.py', win)
        self.assertIn(r'".venv\Scripts\python.exe" -X utf8 -B native\menu.py', win)
        self.assertIn("exit /b %result%", win)
        self.assertNotIn("wsl.exe", win.lower())

    @unittest.skipIf(sys.platform == "win32", "Mac shell entry point")
    def test_shell_entry_preserves_directory_interpreter_and_failure_status(self):
        with tempfile.TemporaryDirectory(prefix="Porta 展開 ") as directory:
            root = Path(directory)
            (root / "native").mkdir()
            (root / "native/menu.py").write_text("raise SystemExit(19)", encoding="utf8")
            launcher = root / "Porta.command"
            launcher.write_bytes((menu.ROOT / launcher.name).read_bytes())
            for venv, expected in ((False, 19), (True, 23)):
                if venv:
                    python = root / ".venv/bin/python"
                    python.parent.mkdir(parents=True)
                    python.write_text('#!/bin/sh\n[ "$4" = "native/menu.py" ] && exit 23\nexit 1\n')
                    python.chmod(0o755)
                with self.subTest(venv=venv):
                    result = subprocess.run(["bash", launcher], cwd=root.parent)
                    self.assertEqual(result.returncode, expected)


if __name__ == "__main__":
    unittest.main()
