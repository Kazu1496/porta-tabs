import http.client
from pathlib import Path
import queue
import sys
import time
import unittest
from unittest.mock import Mock, patch

import frame_test


class FrameTest(unittest.TestCase):
    def test_windows_startup_failure_is_redacted_and_closes_diagnostics(self):
        for status, output, location in (
            (2147483651, b'[14:12:FATAL:chrome\\browser\\example.cc:123] private https://secret', 'example.cc:123'),
            (-2147483645, b'unrelated private data', None),
        ):
            with self.subTest(status=status), patch.object(sys, 'platform', 'win32'), \
                    patch.object(frame_test.subprocess, 'Popen') as start:
                def launch(command, *, stderr):
                    self.assertEqual(command.count('--log-level=3'), 1)
                    self.assertNotIn('--no-sandbox', command)
                    self.assertFalse(any(str(s).startswith('--enable-logging') for s in command))
                    stderr.write(output)
                    proc = start.return_value.__enter__.return_value
                    proc.returncode = proc.poll.return_value = status
                    return start.return_value
                start.side_effect = launch
                with self.assertRaisesRegex(RuntimeError, 'stopped at startup.*0x80000003') as caught:
                    frame_test.check(Path('test-browser'))
                message = str(caught.exception)
                if location:
                    self.assertIn(location, message)
                else:
                    self.assertNotIn('停止箇所', message)
                self.assertNotRegex(message, r'private|secret|chrome|test-browser|porta-tabs-')
                self.assertTrue(start.call_args.kwargs['stderr'].closed)
                start.assert_called_once()

    def test_observe_only_the_first_cookie_and_session_row_events(self):
        proc = Mock(**{'poll.return_value': None})
        events = queue.Queue()
        for value in ('step-binding', 'cookies-ready', 'cookies-ready', 'step-layout', 'step-work', 'pass'):
            events.put(value)
        with patch.object(frame_test.time, 'monotonic', side_effect=range(1, 10)):
            observed = frame_test.await_result(proc, events, 100, Path('profile'))
        self.assertEqual(observed, {'cookies-ready': 3, 'step-layout': 6})

    def test_old_binary_explains_how_to_upgrade_without_waiting_for_timeout(self):
        events = queue.Queue()
        events.put('fail-old-frame')
        with self.assertRaisesRegex(RuntimeError, '差分更新'):
            frame_test.await_result(Mock(**{'poll.return_value': None}), events, time.monotonic() + 1, Path('profile'))

    def test_reports_terminal_state_and_stops_on_exit(self):
        for status in ('pass', 'fail-isolation', 'fail-binding-0', 'fail-layout-900', 'exit'):
            with self.subTest(status=status):
                proc = Mock(returncode=9)
                proc.poll.side_effect = [None, 9 if status == 'exit' else None]
                events = queue.Queue()
                events.put('step-panel')
                events.put(status)
                deadline = time.monotonic() + 1
                if status == 'pass':
                    frame_test.await_result(proc, events, deadline, Path('profile'))
                else:
                    reason = 'stopped at panel' if status == 'exit' else status[5:]
                    with self.assertRaisesRegex(RuntimeError, reason):
                        frame_test.await_result(proc, events, deadline, Path('profile'))

    def test_timeout_keeps_last_panel_step(self):
        proc = Mock()
        proc.poll.return_value = None
        events = queue.Queue()
        events.put('step-rail')
        events.put('cookies-ready')
        with patch.object(frame_test.time, 'monotonic', side_effect=[1, 2, 2.5, 3]), \
                self.assertRaisesRegex(RuntimeError, 'timeout at rail'):
            frame_test.await_result(proc, events, 3, Path('profile'))

    def test_dispatches_ctrl_t_only_to_the_test_browser(self):
        proc = Mock()
        proc.poll.return_value = None
        events = queue.Queue()
        events.put('ctrl-t')
        events.put('pass')
        profile = Path('profile')
        with patch.object(frame_test.session_test, 'press_ctrl_t') as press:
            frame_test.await_result(proc, events, time.monotonic() + 1, profile)
            press.assert_called_once_with(proc, profile)

    def test_callback_cannot_pass_before_cookie_check(self):
        def verify(proc, events, deadline, profile):
            args = start.call_args.args[0]
            self.assertIn('--porta-frame-test', args)
            self.assertIn('--porta-window-controls', args)
            self.assertIn('--user-data-dir=' + str(profile), args)
            self.assertTrue(profile.parent.name.startswith('porta-tabs-'))
            folder = Path(next(arg.split('=', 1)[1] for arg in args[1:] if arg.startswith('--load-extension=')))
            self.assertIn('tabbar_test.js', (folder / 'tabbar.html').read_text(encoding='utf8'))
            self.assertTrue((folder / 'tabbar_test.js').is_file())
            driver = (folder / 'frame_test.js').read_text(encoding='utf8')
            self.assertIn('async function checkSessions', driver)
            self.assertIn('await checkSessions(', driver)
            endpoint = driver.split("const endpoint = 'http://")[1].split("'")[0]
            host, prefix = endpoint.split('/', 1)
            for event, expected in (('step-panel', 200), ('bad/status', 400), ('pass', 403)):
                client = http.client.HTTPConnection(host, timeout=3)
                try:
                    client.request('GET', '/' + prefix + event)
                    self.assertEqual(client.getresponse().status, expected)
                finally:
                    client.close()
            self.assertEqual(events.get(timeout=1), 'step-panel')
            self.assertEqual(events.get(timeout=1), 'fail-incomplete-cookie-test')
            # Completing the new test must not bypass the original startup gate.
            with patch.object(frame_test.session_test.SessionProbe, 'handle', return_value=False):
                client = http.client.HTTPConnection(host, timeout=3)
                try:
                    client.request('GET', '/' + prefix + 'pass')
                    self.assertEqual(client.getresponse().status, 200)
                finally:
                    client.close()
                self.assertEqual(events.get(timeout=1), 'fail-isolation')
            self.assertTrue(events.empty())
            return {}

        with patch.object(frame_test.subprocess, 'Popen') as start, \
                patch.object(frame_test, 'await_result', side_effect=verify):
            frame_test.check(Path('test-browser'))
