import http.client
from io import BytesIO
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from workspace import Home, Probe, launch, serve


class HomeTest(unittest.TestCase):
    def test_idle_reset_closes_only_the_unused_connection(self):
        handler = Home.__new__(Home)
        handler.rfile = Mock()
        handler.rfile.readline.side_effect = ConnectionResetError(10054, 'peer reset')
        handler.raw_requestline = b'previous request'
        handler.close_connection = False
        handler.handle_one_request()
        self.assertTrue(handler.close_connection)
        handler.rfile.readline.side_effect = OSError('unexpected read error')
        with self.assertRaisesRegex(OSError, 'unexpected read error'):
            handler.handle_one_request()

    def test_reset_during_an_active_request_is_still_reported(self):
        handler = Home.__new__(Home)
        handler.rfile = BytesIO(b'GET /a HTTP/1.1\r\nHost: localhost\r\n\r\n')
        handler.do_GET = Mock(side_effect=ConnectionResetError(10054, 'peer reset'))
        with self.assertRaises(ConnectionResetError):
            handler.handle_one_request()
        handler.do_GET.assert_called_once()

    def test_ui_id_is_stable_across_launches_and_sensitive_to_assets(self):
        import json
        import sidebar

        def version(profile, port):
            profile.parent.mkdir(exist_ok=True)
            folder = sidebar.prepare(profile, 'localhost:' + str(port), True, shell=True)
            config = (folder / 'config.js').read_text()
            return json.loads(config.removeprefix('const config = ').removesuffix(';'))['uiId']

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            initial = version(root / 'one/profile', 9091)
            self.assertRegex(initial, '^[a-f0-9]{12}$')
            self.assertEqual(initial, version(root / 'two/profile', 9092))
            css = root / 'compact.css'
            content = sidebar.ASSETS['compact.css'].read_text(encoding='utf-8')
            css.write_bytes(content.replace('\n', '\r\n').encode())
            with patch.dict(sidebar.ASSETS, {'compact.css': css}):
                self.assertEqual(initial, version(root / 'one/profile', 9093))
                css.write_bytes((content + '/* new */').encode())
                self.assertNotEqual(initial, version(root / 'one/profile', 9094))

    def test_only_packaged_bar_scripts_in_normal_profile(self):
        import sidebar
        with tempfile.TemporaryDirectory() as root:
            folder = sidebar.prepare(Path(root) / 'profile', 'localhost:9091', True, shell=True)
            bar = (folder / 'tabbar.html').read_text(encoding='utf8')
            for name in ['tabbar.js', 'tabbar.css', 'sessions.js']:
                with self.subTest(name=name):
                    self.assertIn(name, bar)
                    self.assertEqual((folder / name).read_bytes(), (sidebar.ROOT / name).read_bytes())
            self.assertNotIn('tabbar_test', bar)
            self.assertFalse((folder / 'tabbar_test.js').exists())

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

    def test_frame_owns_all_navigation_before_scripts_start(self):
        for shell in (True, False):
            with self.subTest(shell=shell), serve(True, shell=shell) as host:
                for slot in ('a', 'b'):
                    client = http.client.HTTPConnection(host, timeout=3)
                    try:
                        client.request('GET', '/' + slot)
                        html = client.getresponse().read().decode()
                    finally:
                        client.close()
                    for marker in ('id="strip"', 'id="controls"', 'src="/strip.js"', 'id="address"'):
                        self.assertEqual(html.count(marker), int(not shell), marker)
                    self.assertEqual(html.count('id="destination"'), 1)
                    self.assertEqual('class="desktop external framed"' in html, shell)
                    self.assertEqual('<title>Porta</title>' in html, shell)
                    for marker in ('@legacy@', '@strip@', '@frame@', '@initial-title@'):
                        self.assertNotIn(marker, html)

    @patch('workspace.subprocess.run')
    @patch('workspace.serve')
    def test_old_and_incremental_build(self, server, run):
        server.return_value.__enter__.return_value = 'localhost:12345'
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / 'chrome'
            binary.write_bytes(b'stock')
            with self.assertRaises(RuntimeError):
                launch(binary, Path(tmp) / "tabs-profile")
            run.assert_not_called()
            for temporary in (False, True):
                binary.write_bytes(b'porta-lab-port' + (b' porta-independent-tabs' if temporary else b''))
                launch(binary, Path(tmp) / "tabs-profile")
                command = run.call_args.args[0]
                self.assertEqual(command[-2:], ['http://localhost:12345/a', 'http://localhost:12345/b'])
                self.assertIn('--porta-lab-port=12345', command)
                self.assertEqual('--porta-independent-tabs' in command, temporary)
                self.assertFalse(any('remote-debugging' in str(item) or 'no-sandbox' in str(item) for item in command))

    def test_sidebar_is_scoped_to_launch_and_leaves_existing_preferences_intact(self):
        import json
        from sidebar import prepare
        with tempfile.TemporaryDirectory() as tmp:
            profile = Path(tmp) / 'tabs-profile'
            folder = prepare(profile, 'localhost:12345', True)
            prefs = profile / 'Default/Preferences'
            self.assertFalse(json.loads(prefs.read_text())['side_panel']['is_right_aligned'])
            prefs.write_text('{"existing":true}')
            modified = (folder / 'strip.js').stat().st_mtime_ns
            self.assertEqual(folder, prepare(profile, 'localhost:12346', False))
            self.assertEqual((folder / 'strip.js').stat().st_mtime_ns, modified)
            self.assertEqual(prefs.read_text(), '{"existing":true}')
            manifest = json.loads((folder / 'manifest.json').read_text())
            self.assertNotIn('externally_connectable', manifest)
            self.assertNotIn('host_permissions', manifest)
            self.assertNotIn('cookies', manifest['permissions'])
            self.assertNotIn('management', manifest['permissions'])
            self.assertNotIn('management', manifest.get('optional_permissions', []))
            self.assertEqual(manifest['content_scripts'][0]['include_globs'],
                             ['http://localhost:12346/a', 'http://localhost:12346/b'])
            self.assertNotIn('12345', (folder / 'config.js').read_text())
            self.assertIn('data-temporary="no"', (folder / 'panel.html').read_text())

    @patch('workspace.subprocess.run')
    @patch('workspace.serve')
    def test_shell_is_opt_in_and_only_sent_to_a_supporting_build(self, server, run):
        import json
        from sidebar import extension_id
        server.return_value.__enter__.return_value = 'localhost:12345'
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / 'chrome'
            for supported in (False, True):
                with self.subTest(supported=supported):
                    binary.write_bytes(b'porta-lab-port porta-independent-tabs' +
                                       (b' porta-shell-extension' if supported else b''))
                    launch(binary, Path(tmp) / 'tabs-profile')
                    server.assert_called_with(True, shell=supported)
                    folder = Path(tmp) / 'porta-sidebar'
                    manifest = json.loads((folder / 'manifest.json').read_text())
                    self.assertEqual('content_scripts' in manifest, not supported)
                    self.assertEqual('action' in manifest, not supported)
                    self.assertEqual('homeTitles' in (folder / 'config.js').read_text(), supported)
                    args = run.call_args.args[0]
                    switches = [s for s in args[1:] if s.startswith('--porta-shell-extension=')]
                    expected = '--porta-shell-extension=' + extension_id(Path(tmp) / 'porta-sidebar')
                    self.assertEqual(switches, [expected] if supported else [])
                    self.assertFalse((Path(tmp) / 'porta-sidebar/frame_test.js').exists())
                    self.assertFalse(any('remote-debugging' in arg for arg in args[1:]))
