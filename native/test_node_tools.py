"""Exercise native menu selection without starting a Chromium build."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

import build
import node_tools


class TestNodeTools(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name).resolve()

    def test_missing_incompatible_and_broken_tools(self):
        for node, npm, responses, expected in (
                (None, "npm", [], False), ("node", None, [], False),
                ("node", "npm", ["v22.15.0"], False),
                ("node", "npm", ["v24.22.3", OSError()], False),
                ("node", "npm", ["v24.0.0", subprocess.TimeoutExpired("npm", 15)], False),
                ("node", "npm", ["v24.0.0", "11.0.0"], True)):
            with self.subTest(node=node, npm=npm, responses=responses), \
                    patch.object(subprocess, "check_output", side_effect=responses):
                self.assertEqual(node_tools.available(node, npm), expected)

    def test_usable_system_install_is_reused(self):
        for system in build.TARGET:
            node, npm = node_tools.executables(self.work / "system", system)
            with self.subTest(system=system), patch("shutil.which", side_effect=[str(node), str(npm)]), \
                    patch.object(node_tools, "available", return_value=True), patch.object(node_tools, "download") as get:
                before = os.environ["PATH"]
                with node_tools.use(self.work, system) as selected:
                    self.assertEqual(selected, npm)
                    self.assertEqual(os.environ["PATH"].split(os.pathsep)[0], str(node.parent))
                self.assertEqual(os.environ["PATH"], before)
                get.assert_not_called()

    def archive(self, url, archive, digest):
        system = "win32" if archive.suffix == ".zip" else "darwin"
        self.assertEqual(url, f"https://nodejs.org/dist/v{node_tools.VERSION}/{archive.name}")
        self.assertEqual(digest, node_tools.RELEASES[system][2])
        root = node_tools.folder(Path("."), system)
        if system == "win32":
            with zipfile.ZipFile(archive, "w") as package:
                for item in node_tools.executables(root, system):
                    package.writestr(item.as_posix(), b"fixture")
        else:
            with tarfile.open(archive, "w:gz") as package:
                for item in node_tools.executables(root, system):
                    package.addfile(tarfile.TarInfo(item.as_posix()))

    def test_install_once_and_restore_path_even_on_failure(self):
        def valid(node, npm):
            return bool(node and npm and node.is_file() and npm.is_file())
        for system in build.TARGET:
            with self.subTest(system=system), patch.dict(os.environ), patch("shutil.which", return_value=None), \
                    patch.object(node_tools, "download", side_effect=self.archive) as get, \
                    patch.object(node_tools, "available", side_effect=valid):
                before = os.environ["PATH"]
                os.environ.pop("npm_config_cache", None)
                root = node_tools.folder(self.work, system)
                node, npm = node_tools.executables(root, system)
                with self.assertRaisesRegex(RuntimeError, "stopped"), node_tools.use(self.work, system) as selected:
                    self.assertEqual(selected, npm)
                    self.assertTrue(node.is_file())
                    self.assertTrue(npm.is_file())
                    self.assertEqual(os.environ["PATH"].split(os.pathsep)[0], str(node.parent))
                    self.assertEqual(os.environ["npm_config_cache"], str(self.work / "npm-cache"))
                    raise RuntimeError("stopped")
                self.assertNotIn("npm_config_cache", os.environ)
                self.assertEqual(os.environ["PATH"], before)
                with node_tools.use(self.work, system) as selected:
                    self.assertEqual(selected, npm)
                get.assert_called_once()

    def test_invalid_download_is_not_installed(self):
        for system in build.TARGET:
            with self.subTest(system=system), patch("subprocess.run") as run:
                def corrupt(*args, **kwargs):
                    Path(args[0][-1]).write_bytes(b"unexpected")
                run.side_effect = corrupt
                with self.assertRaisesRegex(RuntimeError, "Unexpected download"):
                    node_tools.install(self.work, system)
                self.assertFalse(list(self.work.iterdir()))

    def test_incomplete_install_is_not_overwritten(self):
        root = node_tools.folder(self.work, "win32")
        root.mkdir()
        (root / "notes").write_bytes(b"keep")
        with self.assertRaises(RuntimeError), node_tools.use(self.work, "win32"):
            self.fail("should not start")
        self.assertEqual((root / "notes").read_bytes(), b"keep")

    def test_doctor_then_build_without_installed_node(self):
        work = self.work / "Windows-x64"
        def which(name):
            return "git" if name == "git" else None
        def version(args, **kwargs):
            return "v24.22.3" if Path(args[0]).name == "node.exe" else "11.19.1"
        output = io.StringIO()
        with patch.object(build.launcher, "host", return_value="win32"), \
                patch.object(build, "location", return_value=work), patch.object(build, "windows_tools", return_value={}), \
                patch("shutil.which", side_effect=which), patch("shutil.disk_usage", return_value=Mock(free=667*build.GB)), \
                patch.object(node_tools, "download", side_effect=self.archive) as get, \
                patch.object(subprocess, "check_output", side_effect=version), \
                patch.object(build, "compile_browser", return_value=None) as compile_browser, patch.object(build, "check") as check, \
                redirect_stdout(output):
            with patch.object(sys, "argv", ["build.py", "doctor"]):
                build.main()
            get.assert_not_called()
            self.assertFalse(work.exists())
            self.assertIn("自動取得", output.getvalue())
            with patch.object(sys, "argv", ["build.py", "build", "--jobs", "4"]):
                build.main()
            get.assert_called_once()
            compile_browser.assert_called_once_with(work, "win32", 4, {})
            self.assertEqual(check.call_args.kwargs["npm"], node_tools.folder(work, "win32") / "npm.cmd")

    def test_windows_reports_all_missing_components(self):
        with patch.dict(os.environ, {"ProgramFiles(x86)": str(self.work)}), \
                patch("win_tools.windows_kits", return_value=self.work), self.assertRaises(RuntimeError) as error:
            build.windows_tools()
        for name in ("Visual Studio 2026", "MFC", "Windows 11 SDK", "Debugging Tools"):
            self.assertIn(name, str(error.exception))
