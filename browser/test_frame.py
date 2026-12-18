import http.client
from pathlib import Path
import queue
import sys
import time
import unittest
from unittest.mock import Mock, patch

import frame_test


class FrameTest(unittest.TestCase):
    def test_persistent_cookie_must_reach_both_pages_after_restart(self):
        def observe(proc, events, deadline, profile):
            nonlocal launched
            launched += 1
            driver = (profile.parent / 'porta-sidebar/frame_test.js').read_text(encoding='utf8')
            endpoint = driver.split("const endpoint = 'http://")[1].split("'")[0]
            host, prefix = endpoint.split('/', 1)

            def request(name, headers=None):
                address = host if name == 'step-restart' else host.replace('localhost:', '127.0.0.1:')
                client = http.client.HTTPConnection(address, timeout=3)
                try:
                    client.request('GET', '/' + prefix + name, headers=headers or {})
                    response = client.getresponse()
                    return response.status, response.getheader('Set-Cookie'), response.read()
                finally:
                    client.close()

            cookie = {'Cookie': 'saved=ok'}
            if launched == 1:
                status, header, body = request('saved-1')
                self.assertEqual(status, 200)
                self.assertIn('HttpOnly', header)
                self.assertIn('Max-Age=600', header)
                self.assertIn(b'created-1', body)
                self.assertIn(b'created-2', request('saved-2', cookie)[2])
                extension = frame_test.sidebar.extension_id(profile.parent / 'porta-sidebar')
                self.assertEqual(request('step-restart')[0], 403)
                self.assertEqual(request('step-restart', {'Origin': 'chrome-extension://' + extension})[0], 200)
                return receive(proc, events, deadline, profile)
            for name in ('1', '2'):
                self.assertEqual(request('saved-' + name)[0], 403)
                self.assertEqual(events.get(timeout=1), 'fail-saved-cookie')
                status, header, body = request('saved-' + name, cookie)
                self.assertEqual(status, 200)
                self.assertIsNone(header)
                self.assertIn(('restored-' + name).encode(), body)
            self.assertTrue(events.empty())
            return {}

        receive = frame_test.await_result
        launched = 0
        with patch.object(sys, 'platform', 'win32'), patch.object(frame_test.subprocess, 'Popen') as start, \
                patch.object(frame_test, 'await_result', side_effect=observe):
            proc = start.return_value.__enter__.return_value
            proc.poll.return_value = proc.returncode = proc.wait.return_value = 0
            frame_test.check(Path('test-browser'))
            self.assertEqual(launched, 2)

    def test_windows_restart_reuses_only_the_disposable_profile(self):
        for outcome, message in ((0, None), (1, 'failed to close cleanly'),
                                 (frame_test.subprocess.TimeoutExpired('browser', 20), 'did not close')):
            with self.subTest(outcome=outcome), patch.object(sys, 'platform', 'win32'), \
                    patch.object(frame_test.subprocess, 'Popen') as start, \
                    patch.object(frame_test, 'await_result', side_effect=[{'restart': True}, {}]) as observe:
                proc = start.return_value.__enter__.return_value
                proc.poll.return_value = 0
                proc.wait.side_effect = [outcome]
                if message:
                    with self.assertRaisesRegex(RuntimeError, message):
                        frame_test.check(Path('test-browser'))
                    start.assert_called_once()
                    continue
                frame_test.check(Path('test-browser'))
                self.assertEqual(start.call_count, 2)
                self.assertEqual(start.call_args_list[0].args, start.call_args_list[1].args)
                profile = observe.call_args_list[0].args[-1]
                self.assertEqual(profile, observe.call_args_list[1].args[-1])
                self.assertTrue(profile.parent.name.startswith('porta-tabs-'))
                self.assertFalse(profile.exists())
                proc.wait.assert_called_once_with(timeout=20)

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
            self.assertTrue(driver.rstrip().endswith('runNativeFrame();'))
            endpoint = driver.split("const endpoint = 'http://")[1].split("'")[0]
            host, prefix = endpoint.split('/', 1)
            panel = 'chrome-extension://' + frame_test.sidebar.extension_id(folder)
            for origin, expected in ((panel, 200), ('https://example.test', 403), ('null', 403)):
                client = http.client.HTTPConnection(host, timeout=3)
                try:
                    client.request('GET', '/' + prefix + 'step-wide-panel', headers={'Origin': origin})
                    response = client.getresponse()
                    self.assertEqual(response.status, expected)
                    self.assertEqual(response.getheader('Access-Control-Allow-Origin'),
                                     panel if expected == 200 else None)
                finally:
                    client.close()
            self.assertEqual(events.get(timeout=1), 'step-wide-panel')
            self.assertTrue(events.empty())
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
