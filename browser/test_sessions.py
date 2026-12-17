import contextlib
import http.cookiejar
import queue
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import session_test
import workspace


class SessionCookieTest(unittest.TestCase):
    def setUp(self):
        self.result = queue.Queue()
        probe, result = session_test.SessionProbe(), self.result

        class TestHome(workspace.Home):
            def do_GET(self):
                if probe.handle(self, result, self.path[1:]) is False:
                    self.reply(200)

        with patch.object(workspace, 'Home', TestHome):
            stack = contextlib.ExitStack()
            self.addCleanup(stack.close)
            self.origin = 'http://' + stack.enter_context(workspace.serve())

    def visit(self, client, path='cookie'):
        with client.open(self.origin + '/' + path, timeout=3) as response:
            if response.headers.get('Set-Cookie'):
                self.assertIn('HttpOnly', response.headers['Set-Cookie'])
            return response.read()

    def client(self):
        return urllib.request.build_opener(urllib.request.ProxyHandler({}),
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def test_correct_cookie_sequence_at_one_url(self):
        personal, work, temporary, fresh = [self.client() for _ in range(4)]
        for number, client in enumerate([personal, work, temporary, personal, personal, work,
                                         personal, personal, personal, temporary, temporary, fresh, work], 1):
            if number == 7:
                self.visit(personal, 'ctrl-t')
                self.assertEqual(self.result.get(timeout=3), 'ctrl-t')
            self.assertIn(f'<title>probe-{number}</title>'.encode(), self.visit(client))
        self.visit(work, 'pass')
        self.assertTrue(self.result.empty())

    def test_reject_shared_cookie_between_personal_and_work(self):
        shared = self.client()
        self.visit(shared)
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.visit(shared)
        self.assertEqual(error.exception.code, 403)
        self.assertEqual(self.result.get_nowait(), 'fail-cookie-2')

    def test_reject_unshared_cookie_within_one_session(self):
        for _ in range(3):
            self.visit(self.client())
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.visit(self.client())
        self.assertEqual(error.exception.code, 403)
        self.assertEqual(self.result.get_nowait(), 'fail-cookie-4')

    def test_reject_premature_success(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.visit(self.client(), 'pass')
        self.assertEqual(error.exception.code, 403)
        self.assertEqual(self.result.get_nowait(), 'fail-incomplete-cookie-test')
