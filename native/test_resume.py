"""Exercise the Windows resume entry point with a synthetic interrupted build."""
import os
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
        check.assert_called_once_with(self.work, out / 'chrome.exe', 'win32', npm=npm, worker_only=False, crx=None)
        self.assertEqual(obj.read_bytes(), b'keep')

    def engine(self, system):
        binary = self.existing(system)
        binary.write_bytes(b'launcher')
        image = (binary.with_name('chrome.dll') if system == 'win32' else
                 build.launcher.workspace.engine_image(binary, system))
        image.parent.mkdir(exist_ok=True, parents=True)
        image.write_bytes(b'engine')
        for name, asset in build.sources.icons(build.sources.series(system)).items():
            path = self.work / "src" / name
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(asset.read_bytes())
        for name in build.sources.files(build.sources.series(system)):
            source = self.work / 'src' / name
            source.parent.mkdir(exist_ok=True, parents=True)
            source.write_bytes(b'patched')
        return binary, image, source

    def test_only_a_successful_build_can_enable_reuse_and_tests_still_run(self):
        for system in ('win32', 'darwin'):
            with self.subTest(system=system), tempfile.TemporaryDirectory() as temp, \
                    patch.object(sys, 'argv', ['build.py', 'update']), \
                    patch.object(build.launcher, 'host', return_value=system), \
                    patch.object(build, 'location', return_value=Path(temp)), \
                    patch.object(build.common, 'check_revision') as revision, \
                    patch.object(build.common, 'run') as commands, \
                    patch.object(build, 'doctor', return_value={}) as doctor, patch.object(build.node_tools, 'use'), \
                    patch.object(build.sources, 'patch_checkout') as apply, patch.object(build, 'run_ninja') as ninja, \
                    patch.object(build, 'verify_browser') as verify, patch.object(build.common, 'copy_lab'):
                self.work = Path(temp)
                self.engine(system)
                with patch.object(build, 'check', side_effect=RuntimeError('AC07 failed')), \
                        self.assertRaisesRegex(RuntimeError, 'AC07 failed'):
                    build.main()
                self.assertFalse((self.work / build.RECEIPT).exists())
                # Run the real check() through mocked commands after the failure.
                build.main()
                self.assertTrue((self.work / build.RECEIPT).is_file())
                commands.reset_mock()
                verify.reset_mock()
                build.main()
                self.assertEqual(revision.call_count, 6)
                self.assertEqual([m.call_count for m in (doctor, apply, ninja)], [2, 2, 2])
                verify.assert_called_once()
                self.assertEqual(commands.call_count, 2)
                self.assertIn('frame_test.py', str(commands.call_args_list[0]))
                self.assertIn('--isolated', commands.call_args_list[1].args)
                with patch.object(build, 'verify_browser', side_effect=RuntimeError('bad CPU')), \
                        self.assertRaisesRegex(RuntimeError, 'bad CPU'):
                    build.main()

    def test_reuse_rejects_stale_inputs_and_corrupt_receipts(self):
        system = 'win32'
        binary, image, source = self.engine(system)
        receipt = build.tested_engine(binary, system, build.build_inputs(self.work, system))
        build.record_engine(self.work, receipt)
        self.assertTrue(build.can_reuse(self.work, binary, system))
        for path in (binary, image, source):
            with self.subTest(file=path.name):
                data = path.read_bytes()
                stamp = path.stat()
                path.write_bytes(b'x' * len(data))
                os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
                self.assertFalse(build.can_reuse(self.work, binary, system))
                path.write_bytes(data)
        for obj, key, value in ((build.common, 'DEPOT', 'next'), (build.common, 'REVISION', 'other'),
                                (build, 'gn_args', lambda _: 'changed'),
                                (build.sources, 'WINDOWS_PATCHES', build.sources.PATCHES)):
            with self.subTest(key=key), patch.object(obj, key, value):
                self.assertFalse(build.can_reuse(self.work, binary, system))
        self.assertTrue(build.can_reuse(self.work, binary, system))
        for data in (b'', receipt[:-1], receipt + b'x', bytes(len(receipt))):
            with self.subTest(size=len(data)):
                (self.work / build.RECEIPT).write_bytes(data)
                self.assertFalse(build.can_reuse(self.work, binary, system))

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

    def test_local_crx_resolves_before_changing_to_the_lab(self):
        build.claim(self.work, 'win32')
        path = Path('資料 1Password.crx')
        for retry in ([], ['--worker-only']):
            with self.subTest(retry=retry), \
                    patch.object(sys, 'argv', ['build.py', 'test', *retry, '--crx', str(path)]), \
                    patch.object(build.node_tools, 'use'), patch.object(build, 'verify_browser'), \
                    patch.object(build.common, 'copy_lab', return_value=self.work / 'lab'), \
                    patch.object(build.common, 'run') as command:
                build.main()
                self.assertEqual(command.call_count, 1 if retry else 2)
                self.assertEqual(command.call_args.args[0], self.work / 'lab')
                self.assertEqual(command.call_args.args[6:], (*retry, '--crx', path.resolve()))
                if not retry:
                    self.assertNotIn('--crx', command.call_args_list[0].args)
