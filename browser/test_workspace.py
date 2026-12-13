import http.client
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from workspace import Probe, launch, serve


class HomeTest(unittest.TestCase):
    def test_both_tabs_must_acknowledge_then_recheck(self):
        for order in ('ab', 'ba'):
            with self.subTest(order=order):
                probe = Probe()
                cookies = {s: probe.check(s, '')[1].split(';')[0] for s in order}
                x, y = order
                self.assertNotEqual(cookies[x], cookies[y])
                for slot in (x, x, y, y):
                    self.assertEqual(probe.check(slot, cookies[slot]), ('wait', None))
                for slot in order:
                    self.assertEqual(probe.check(slot, cookies[slot]), ('ready', None))
                self.assertEqual(probe.check(y, cookies[x]), ('blocked', None))
                self.assertEqual(probe.check(x, cookies[x]), ('blocked', None))

    def test_shared_blocked_missing_and_ambiguous_cookies(self):
        for wrong in ('shared', 'missing', 'duplicate'):
            probe = Probe()
            a, b = (probe.check(s, '')[1].split(';')[0] for s in 'ab')
            cookie = {'shared': b, 'missing': '', 'duplicate': a + '; ' + a}[wrong]
            with self.subTest(wrong=wrong):
                self.assertEqual(probe.check('a', cookie)[0], 'blocked')
                self.assertEqual(probe.check('b', b)[0], 'blocked')

    def test_restrict_loopback_and_origin(self):
        with serve() as host:
            client = http.client.HTTPConnection(host, timeout=3)
            self.addCleanup(client.close)
            headers = {'Origin': 'http://' + host, 'X-Porta-Check': '1'}
            for method, path, extra, status in [
                ('GET', '/a', {}, 200), ('GET', '/b', {'Host':'example.org'}, 403),
                ('GET', '/workspace.py', {}, 404), ('GET', '/a?foo', {}, 404),
                ('GET', '/check/a', {}, 404), ('POST', '/check/b', {}, 403),
                ('POST', '/check/a', {**headers, 'Origin':'https://example.org'}, 403),
                ('POST', '/check/a', {**headers, 'Host':'example.org'}, 403),
                ('POST', '/check/a', headers, 200)]:
                with self.subTest(method=method, path=path, status=status):
                    client.request(method, path, headers=extra)
                    response = client.getresponse()
                    response.read()
                    self.assertEqual(response.status, status)
                    self.assertEqual(response.getheader('Cache-Control'), 'no-store')
                    self.assertIn("frame-ancestors 'none'", response.getheader('Content-Security-Policy'))
                    if method == 'POST' and status == 200:
                        self.assertIn('HttpOnly; SameSite=Strict', response.getheader('Set-Cookie'))
                    else:
                        self.assertIsNone(response.getheader('Set-Cookie'))

    @patch('workspace.subprocess.run')
    @patch('workspace.serve')
    def test_old_and_incremental_build(self, server, run):
        server.return_value.__enter__.return_value = 'localhost:12345'
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / 'chrome'
            binary.write_bytes(b'stock')
            with self.assertRaises(RuntimeError):
                launch(binary, Path(tmp))
            run.assert_not_called()
            for temporary in (False, True):
                binary.write_bytes(b'porta-lab-port' + (b' porta-independent-tabs' if temporary else b''))
                launch(binary, Path(tmp))
                command = run.call_args.args[0]
                self.assertEqual(command[-2:], ['http://localhost:12345/a', 'http://localhost:12345/b'])
                self.assertIn('--porta-lab-port=12345', command)
                self.assertEqual('--porta-independent-tabs' in command, temporary)
                self.assertFalse(any('remote-debugging' in str(item) or 'no-sandbox' in str(item) for item in command))
