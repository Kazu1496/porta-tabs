"""Check errors presented when an incremental Chromium build fails."""
from contextlib import redirect_stderr
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import build
import sources


class BuildFailureTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.log = self.work / 'src/out/Porta/siso_output'
        self.log.parent.mkdir(parents=True)

    def test_failed_step_reports_only_output_from_failed_command(self):
        for encoding in ('cp932', 'utf-8'):
            with self.subTest(encoding=encoding):
                self.log.write_bytes(('SUCCESS: ignored\n\f\nFAILED[local]: set_appcontainer_acls\r\n'
                                      'err: exit=1\nbuild step: tool\ncommand --private\n'
                                      'tool.rsp="flags"\nstdout:\n結果\nstderr:\n'
                                      'UnicodeDecodeError: 0x8c\nauxiliary outputs:\nother\n\f\n'
                                      'SUCCESS: later\nstdout:\nnot relevant\n').encode(encoding))
                self.assertEqual(build.failed_step(self.log),
                                 'FAILED[local]: set_appcontainer_acls\n結果\nUnicodeDecodeError: 0x8c')

    def test_missing_empty_and_long_output(self):
        self.assertEqual(build.failed_step(self.log), '')
        self.log.write_bytes(b'FAILED: action\nerr: exit=2\ncommand\n')
        self.assertEqual(build.failed_step(self.log), 'FAILED: action\nerr: exit=2')
        self.log.write_bytes(b'FAILED: action\nstderr:\n' + b'x' * 10000 + b'\nline' * 80 + b'\nlast\n')
        excerpt = build.failed_step(self.log)
        self.assertLess(len(excerpt), 1000)
        self.assertTrue(excerpt.endswith('last'))

    def test_compiler_errors_propagate_without_echoing_old_failures(self):
        for fresh in (True, False):
            self.log.write_text('FAILED: stale\nstderr:\nold failure\n')
            def run(root, exe, *args):
                if Path(exe).name == 'autoninja.bat':
                    if fresh:
                        self.log.write_text('FAILED: acl\nstderr:\nUnicodeDecodeError: invalid byte\n')
                    raise subprocess.CalledProcessError(1, args)
            output = io.StringIO()
            with self.subTest(fresh=fresh), patch.object(build.common, 'run', side_effect=run), \
                    patch.object(build.common, 'checkout'), patch.object(build.common, 'check_revision'), \
                    patch.object(sources, 'patch_checkout') as apply, redirect_stderr(output), \
                    self.assertRaises(subprocess.CalledProcessError):
                build.compile_browser(self.work, 'win32', 6)
            apply.assert_called_once_with(self.work / 'src', 'win32')
            self.assertIn(str(self.log), output.getvalue())
            self.assertNotIn('old failure', output.getvalue())
            self.assertEqual('UnicodeDecodeError' in output.getvalue(), fresh)

    def test_acl_patch_is_pinned_and_only_applies_to_windows(self):
        name = 'testing/scripts/common.py'
        self.assertIn(name, sources.HASHES)
        self.assertNotIn(name, sources.files(sources.PATCHES))
        self.assertIn(name, sources.files(sources.WINDOWS_PATCHES))
        self.assertNotIn(name, sources.files(sources.MAC_PATCHES))

    def test_out_of_memory_diagnostics(self):
        for text, expected in (
            ('LLVM ERROR: out of memory\r\nAllocation failed\r\nStack dump:', True),
            ('clang-cl: error: the paging file is too small for this operation to complete.', True),
            ('ページング ファイルが小さすぎるため、この操作を完了できません。', True),
            ('[WinError 1455] Windows error', True),
            ('fatal error C1060: compiler is out of heap space', True),
            ('frame\n' * 25 + 'LLVM ERROR: out of memory\n' + 'trace\n' * 35, True),
            ('UnicodeDecodeError: invalid byte', False),
            ('clang-cl: error: no such file: out_of_memory.cpp', False),
            ('error: undefined symbol\nauxiliary outputs:\nLLVM ERROR: out of memory', False),
        ):
            for encoding in ('cp932', 'utf-8'):
                with self.subTest(text=text[:30], encoding=encoding):
                    self.log.write_bytes(('FAILED[local]: bp_video.obj\nclang "LLVM ERROR: out of memory"\n'
                                          'stderr:\n' + text).encode(encoding))
                    self.assertEqual(build.memory_failure(build.failed_step(self.log)), expected)

    def test_parallelism_after_previous_failure(self):
        for system, jobs, prior, expected in (
            ('win32', None, 'LLVM ERROR: out of memory', '2'),
            ('win32', None, 'compilation failed', '6'),
            ('win32', 4, 'LLVM ERROR: out of memory', '4'),
            ('win32', 1, 'LLVM ERROR: out of memory', '1'),
            ('darwin', None, 'LLVM ERROR: out of memory', '6'),
        ):
            with self.subTest(system=system, jobs=jobs, prior=prior), \
                    patch.object(build.os, 'cpu_count', return_value=16), patch.object(build.common, 'run') as run:
                self.log.write_text('FAILED: old\nstderr:\n' + prior)
                build.run_ninja(self.work / 'src', 'autoninja', system, jobs)
                self.assertEqual(run.call_args.args[-2], expected)
                run.assert_called_once()

    def test_retry_only_fresh_windows_oom_and_only_until_one_job(self):
        for system, jobs, fresh, code, expected in (
            ('win32', 6, True, 1, ['6', '2', '1']),
            ('win32', 2, True, 1, ['2', '1']),
            ('win32', 1, True, 1, ['1']),
            ('win32', 6, False, 1, ['6']),
            ('win32', 6, True, 130, ['6']),
            ('darwin', 6, True, 1, ['6']),
        ):
            attempts = []
            self.log.write_text('FAILED: old\nstderr:\nLLVM ERROR: out of memory')
            def fail(root, exe, *args):
                attempts.append(args[-2])
                if fresh:
                    self.log.write_text('FAILED: bp_video.obj\nstderr:\nLLVM ERROR: out of memory\n'
                                        + 'frame\n' * len(attempts))
                raise subprocess.CalledProcessError(code, args)
            output = io.StringIO()
            with self.subTest(system=system, jobs=jobs, fresh=fresh, code=code), \
                    patch.object(build.common, 'run', side_effect=fail), redirect_stderr(output), \
                    self.assertRaises(subprocess.CalledProcessError):
                build.run_ninja(self.work / 'src', 'autoninja', system, jobs)
            self.assertEqual(attempts, expected)
            self.assertEqual('仮想メモリ' in output.getvalue(), expected[-1] == '1')
            self.assertNotIn('FAILED: old', output.getvalue())
