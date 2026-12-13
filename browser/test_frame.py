import http.client
from pathlib import Path
import queue
import time
import unittest
from unittest.mock import Mock, patch

import frame_test


class FrameTest(unittest.TestCase):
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
                    frame_test.await_result(proc, events, deadline)
                else:
                    reason = 'stopped at panel' if status == 'exit' else status[5:]
                    with self.assertRaisesRegex(RuntimeError, reason):
                        frame_test.await_result(proc, events, deadline)

    def test_timeout_keeps_last_panel_step(self):
        proc = Mock()
        proc.poll.return_value = None
        events = queue.Queue()
        events.put('step-rail')
        events.put('cookies-ready')
        with patch.object(frame_test.time, 'monotonic', side_effect=[1, 2, 3]), \
                self.assertRaisesRegex(RuntimeError, 'timeout at rail'):
            frame_test.await_result(proc, events, 3)

    def test_callback_cannot_pass_before_cookie_check(self):
        def verify(proc, events, deadline):
            args = start.call_args.args[0]
            self.assertIn('--porta-frame-test', args)
            folder = Path(next(arg.split('=', 1)[1] for arg in args[1:] if arg.startswith('--load-extension=')))
            driver = (folder / 'frame_test.js').read_text(encoding='utf8')
            endpoint = driver.split("const endpoint = 'http://")[1].split("'")[0]
            host, prefix = endpoint.split('/', 1)
            for event, expected in (('step-panel', 200), ('bad/status', 400), ('pass', 200)):
                client = http.client.HTTPConnection(host, timeout=3)
                try:
                    client.request('GET', '/' + prefix + event)
                    self.assertEqual(client.getresponse().status, expected)
                finally:
                    client.close()
            self.assertEqual(events.get(timeout=1), 'step-panel')
            self.assertEqual(events.get(timeout=1), 'fail-isolation')
            self.assertTrue(events.empty())

        with patch.object(frame_test.subprocess, 'Popen') as start, \
                patch.object(frame_test, 'await_result', side_effect=verify):
            frame_test.check(Path('test-browser'))
