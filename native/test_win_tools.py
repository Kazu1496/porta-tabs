"""Offline tests for Windows discovery and interactive setup, with no real installs."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import build
import win_tools


class WindowsToolsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.installer = self.work / 'Microsoft Visual Studio/Installer'
        self.installer.mkdir(parents=True)
        self.vs = self.work / '開発ツール/Build Tools'
        self.kits = self.work / 'Windows Kits/10'
        self.tools = win_tools.Tools(self.installer, self.vs, self.kits)
        self.files = [*win_tools.SDK_FILES, 'Debuggers/x64/dbghelp.dll']

    def create_files(self, *files):
        for name in files:
            path = self.kits / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()

    def test_sdk_components_and_debug_dll_are_required_individually(self):
        for i, absent in enumerate(self.files):
            with self.subTest(absent=absent):
                self.kits = self.work / str(i)
                candidate = win_tools.Tools(self.installer, self.vs, self.kits)
                self.create_files(*(name for name in self.files if name != absent), 'Debuggers/x64/cdb.exe')
                message = 'Debugging Tools' if 'dbghelp' in absent else 'Windows 11 SDK'
                with self.assertRaisesRegex(RuntimeError, message):
                    candidate.require()

    def test_non_default_locations_reach_chromium_only_during_build(self):
        self.create_files(*self.files)
        old = dict(os.environ)
        with build.build_environment(self.work, 'win32', self.tools.require()):
            self.assertEqual(os.environ['WINDOWSSDKDIR'], str(self.kits))
            for name in ('GYP_MSVS_OVERRIDE_PATH', 'vs2026_install'):
                self.assertEqual(os.environ[name], str(self.vs))
        self.assertEqual(dict(os.environ), old)

    def test_vswhere_queries_2026_for_desktop_and_build_tools(self):
        (self.installer / 'vswhere.exe').touch()
        with patch.object(subprocess, 'check_output', return_value=str(self.vs) + '\r\n') as run:
            self.assertEqual(win_tools.installation(self.installer, require_cpp=True), self.vs)
        args = run.call_args.args[0]
        self.assertIn('[18.0,19.0)', args)
        self.assertEqual(args[args.index('-products') + 1], '*')
        self.assertTrue(set(win_tools.CPP).issubset(args))

    def test_modify_or_install_only_the_expected_components(self):
        for current in (None, self.vs):
            with self.subTest(current=current), patch.object(win_tools, 'installation', return_value=current):
                exe, args = win_tools.visual_studio_setup(self.tools)
                if current:
                    self.assertEqual(exe, self.installer / 'setup.exe')
                    self.assertEqual(args[:3], ['modify', '--installPath', str(current)])
                else:
                    self.assertEqual(exe, win_tools.VS_URL)
                    self.assertIn('Microsoft.VisualStudio.Workload.VCTools', args)
                self.assertTrue(set(win_tools.CPP).issubset(args))
                self.assertTrue({'--passive', '--quiet', '--remove'}.isdisjoint(args))

    def test_no_installer_without_confirmation(self):
        with patch('builtins.input', return_value=''), patch.object(subprocess, 'run') as run:
            self.assertFalse(win_tools.open_installer(win_tools.SDK_URL, []))
            run.assert_not_called()

    def test_signature_failure_or_reboot_stops_progress(self):
        for code in (0, 3010, 1641, 1):
            with self.subTest(code=code), patch.dict(os.environ, SystemRoot=str(self.work)), \
                    patch('builtins.input', return_value='y'), \
                    patch.object(subprocess, 'run', return_value=Mock(returncode=code)) as run:
                if code == 1:
                    with self.assertRaises(RuntimeError):
                        win_tools.open_installer(win_tools.SDK_URL, [])
                else:
                    self.assertEqual(win_tools.open_installer(win_tools.SDK_URL, []), code == 0)
                self.assertIn(win_tools.SDK_URL, run.call_args_list[0].args[0])
                script = run.call_args.args[0][-1]
                self.assertLess(script.index('Get-AuthenticodeSignature'), script.index('Start-Process'))
                self.assertIn('Microsoft Corporation', script)
                self.assertNotIn('ExecutionPolicy', script)

    def test_already_installed_skips_both_installers(self):
        self.create_files(*self.files)
        with patch.object(win_tools, 'detect', return_value=self.tools), patch.object(win_tools, 'open_installer') as run:
            win_tools.setup()
            run.assert_not_called()

    def test_new_setup_rechecks_each_stage(self):
        missing = win_tools.Tools(self.installer, None, self.kits)
        def install(program, args):
            if program == win_tools.SDK_URL:
                self.create_files(*self.files)
            return True
        with patch.object(win_tools, 'detect', side_effect=[missing, self.tools, self.tools]), \
                patch.object(win_tools, 'open_installer', side_effect=install) as run:
            win_tools.setup()
            self.assertEqual([entry.args[0] for entry in run.call_args_list], [win_tools.VS_URL, win_tools.SDK_URL])

    def test_only_debuggers_missing_opens_control_panel_on_request(self):
        self.create_files(*win_tools.SDK_FILES)
        with patch.dict(os.environ, SystemRoot=str(self.work)), patch('builtins.input', return_value='y'), \
                patch.object(win_tools, 'detect', return_value=self.tools), patch.object(win_tools, 'open_installer') as run, \
                patch.object(os, 'startfile', create=True) as start:
            win_tools.setup()
            run.assert_not_called()
            start.assert_called_once_with(str(self.work / 'System32/appwiz.cpl'))
