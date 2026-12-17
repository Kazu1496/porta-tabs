"""Exercise the Windows resume entry point with a synthetic interrupted build."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import build
import node_tools


class ResumeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name) / 'Windows-x64' / build.VERSION
        self.enterContext(patch.object(sys, 'argv', ['build.py', 'build', '--resume', '--jobs', '2']))
        self.enterContext(patch.object(build.launcher, 'host', return_value='win32'))
        self.enterContext(patch.object(build, 'location', return_value=self.work))

    def test_resume_requires_porta_build_before_tool_setup(self):
        with patch.object(build, 'doctor') as doctor:
            with self.assertRaisesRegex(RuntimeError, '再開できるビルド'):
                build.main()
            self.assertFalse(self.work.exists())
            build.claim(self.work, 'win32')
            with self.assertRaisesRegex(RuntimeError, '再開できるビルド'):
                build.main()
            doctor.assert_not_called()

    def existing(self, system):
        build.claim(self.work, system)
        (self.work / '.synced').touch()
        (self.work / '.gclient').touch()
        out = self.work / 'src/out/Porta'
        (out / 'obj').mkdir(parents=True)
        obj = out / 'obj' / ('keep.obj' if system == 'win32' else 'keep.o')
        obj.write_bytes(b'keep')
        (out / 'obj' / 'empty').mkdir()
        (out / 'args.gn').write_text(build.gn_args(system), encoding='ascii')
        (out / 'build.ninja').touch()
        binary = build.launcher.browser(out, system)
        binary.parent.mkdir(exist_ok=True, parents=True)
        binary.touch()
        return binary

    def test_update_refuses_missing_incomplete_or_changed_build_before_setup(self):
        with patch.object(sys, 'argv', ['build.py', 'update']), \
                patch.object(build, 'doctor') as doctor, patch.object(build.node_tools, 'use') as node, \
                patch.object(build.common, 'check_revision', side_effect=RuntimeError('different revision')), \
                patch.object(build.sources, 'patch_checkout') as apply:
            with self.assertRaisesRegex(RuntimeError, 'PORTA_NATIVE_HOME'):
                build.main()
            self.assertFalse(self.work.exists())
            binary = self.existing('win32')
            out = binary.parent
            for target in (self.work / '.synced', self.work / '.gclient', out / 'args.gn',
                           out / 'build.ninja', binary, out / 'obj', out / 'obj/keep.obj'):
                with self.subTest(missing=target.name):
                    other = self.work / 'held'
                    target.rename(other)
                    with self.assertRaisesRegex(RuntimeError, '差分更新'):
                        build.main()
                    other.rename(target)
            with self.assertRaisesRegex(RuntimeError, 'different revision'):
                build.main()
            (out / 'args.gn').write_text('changed')
            with self.assertRaisesRegex(RuntimeError, '設定が異なります'):
                build.main()
            doctor.assert_not_called()
            node.assert_not_called()
            apply.assert_not_called()

    def test_update_relinks_without_sync_and_tests_exactly_once(self):
        for system, jobs in (('win32', 2), ('darwin', None)):
            with self.subTest(system=system), tempfile.TemporaryDirectory() as temp, \
                    patch.object(sys, 'argv', ['build.py', 'update']), \
                    patch.object(build.launcher, 'host', return_value=system), \
                    patch.object(build, 'location', return_value=Path(temp)), \
                    patch.object(build.common, 'check_revision') as revision, \
                    patch.object(build.common, 'checkout') as checkout, \
                    patch.object(build.common, 'run') as commands, \
                    patch.object(build, 'doctor', return_value={}), patch.object(build.node_tools, 'use'), \
                    patch.object(build.sources, 'patch_checkout') as apply, patch.object(build, 'run_ninja') as ninja, \
                    patch.object(build, 'verify_browser') as verify, patch.object(build, 'check') as check:
                self.work = Path(temp)
                binary = self.existing(system)
                build.main()
                self.assertEqual([call.args[1] for call in revision.call_args_list],
                                 [build.common.DEPOT, build.common.REVISION])
                checkout.assert_not_called()
                commands.assert_called_once()
                self.assertEqual(commands.call_args.args[2:], ('gen', 'out/Porta'))
                apply.assert_called_once_with(self.work / 'src', system)
                ninja.assert_called_once()
                self.assertEqual(ninja.call_args.args[-2:], (system, jobs))
                verify.assert_called_once_with(binary, system)
                check.assert_called_once()
                self.assertEqual(check.call_args.args, (self.work, binary, system))
                obj = self.work / 'src/out/Porta/obj' / ('keep.obj' if system == 'win32' else 'keep.o')
                self.assertEqual(obj.read_bytes(), b'keep')

    def test_reuse_cached_node_and_objects_then_test_after_retry(self):
        build.claim(self.work, 'win32')
        (self.work / '.synced').touch()
        (self.work / '.gclient').touch()
        out = self.work / 'src/out/Porta'
        out.mkdir(parents=True)
        (out / 'args.gn').write_text(build.gn_args('win32'), encoding='ascii')
        obj = out / 'keep.obj'
        obj.write_bytes(b'keep')
        node, npm = node_tools.executables(node_tools.folder(self.work, 'win32'), 'win32')
        node.parent.mkdir()
        node.touch()
        npm.touch()
        attempts = []
        def run(root, exe, *args):
            if Path(exe).name == 'autoninja.bat':
                attempts.append(args)
                if len(attempts) == 1:
                    (out / 'siso_output').write_bytes(
                        b'FAILED: bp_video.obj\nerr: exit=1\nstderr:\nLLVM ERROR: out of memory\nAllocation failed')
                    raise subprocess.CalledProcessError(1, args)

        with patch.object(build, 'windows_tools', return_value={}), \
                patch.object(build.shutil, 'which', return_value='git'), \
                patch.object(node_tools, 'available', return_value=True), patch.object(node_tools, 'install') as install, \
                patch.object(build.common, 'checkout'), patch.object(build.sources, 'patch_checkout') as apply, \
                patch.object(build.common, 'run', side_effect=run) as commands, patch.object(build, 'verify_browser'), \
                patch.object(build, 'check') as check:
            build.main()
        install.assert_not_called()
        apply.assert_called_once()
        self.assertEqual(sum('gen' in c.args for c in commands.call_args_list), 1)
        self.assertFalse(any('sync' in c.args for c in commands.call_args_list))
        self.assertEqual(attempts, [('-C', 'out/Porta', '-j', count, 'mini_installer') for count in ('2', '1')])
        check.assert_called_once_with(self.work, out / 'chrome.exe', 'win32', npm=npm, worker_only=False)
        self.assertEqual(obj.read_bytes(), b'keep')


    def test_worker_retry_validates_existing_build_and_skips_rebuild_and_frame(self):
        build.claim(self.work, 'win32')
        binary = self.work / 'src/out/Porta/chrome.exe'
        lab = self.work / 'lab'
        with patch.object(sys, 'argv', ['build.py', 'test', '--worker-only']), \
                patch.object(build.node_tools, 'use'), patch.object(build, 'compile_browser') as compile_browser, \
                patch.object(build, 'verify_browser') as validate, \
                patch.object(build.common, 'copy_lab', return_value=lab), patch.object(build.common, 'run') as command:
            build.main()
        validate.assert_called_once_with(binary, 'win32')
        compile_browser.assert_not_called()
        command.assert_called_once_with(lab, sys.executable, '-B', 'tests/partitions/run.py', '--isolated',
                                        binary, '--worker-only')
