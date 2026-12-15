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
        self.assertEqual(set(sources.files(sources.WINDOWS_PATCHES)) - set(sources.files()), {name})
