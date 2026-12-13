"""Native shell smoke test. Only runs against a temporary profile on Xvfb."""
from pathlib import Path
import queue
import secrets
import subprocess
import sys
import tempfile
from unittest.mock import patch

import session_test
import sidebar
import workspace


def check(binary):
    result = queue.Queue()
    sessions = session_test.SessionProbe()
    prefix = '/frame-' + secrets.token_hex(16) + '/'

    class TestHome(workspace.Home):
        def do_GET(self):
            if self.valid_host() and self.path.startswith(prefix):
                action = self.path[len(prefix):]
                if sessions.handle(self, result, action) is not False:
                    return
                result.put(action)
                return self.reply(200, b'Porta frame test')
            super().do_GET()

    with tempfile.TemporaryDirectory(prefix='porta-tabs-') as tmp, patch.object(workspace, 'Home', TestHome), \
            workspace.serve(True) as host:
        profile = Path(tmp) / 'profile'
        folder = sidebar.prepare(profile, host, True)
        # Only the disposable extension gets this driver. No CDP or real vault.
        panel = folder / 'panel.html'
        panel.write_bytes(panel.read_bytes().replace(
            b'</head>', b'<script defer src="frame_test.js"></script></head>'))
        driver = Path(__file__).with_suffix('.js').read_text(encoding='utf8')
        driver = Path(__file__).with_name('session_test.js').read_text(encoding='utf8') + '\n' + driver
        (folder / 'frame_test.js').write_text(driver.replace('@result@', prefix), encoding='utf8')
        command = [binary, '--no-first-run', '--no-default-browser-check', '--disable-background-mode',
                   '--user-data-dir=' + str(profile), '--ozone-platform=x11', '--window-size=1280,820',
                   '--disable-background-networking', '--proxy-server=http://127.0.0.1:1',
                   '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
                   '--load-extension=' + str(folder), '--disable-extensions-except=' + str(folder),
                   '--porta-lab-port=' + host.split(':')[1], '--porta-independent-tabs',
                   '--porta-frame-test', '--porta-shell-extension=' + sidebar.extension_id(folder),
                   f'http://{host}/a', f'http://{host}/b']
        with subprocess.Popen(command) as proc:
            try:
                for _ in range(100):
                    if proc.poll() is not None:
                        raise RuntimeError('Porta stopped before the native frame was ready')
                    try:
                        status = result.get(timeout=.5)
                    except queue.Empty:
                        continue
                    if status == 'ctrl-t':
                        session_test.press_ctrl_t(proc, profile)
                        continue
                    if status != 'pass':
                        raise RuntimeError('Native frame check failed at ' + status)
                    print('PASS Porta native frame, wide/rail content resize, A/B routing, Ctrl+T and session HttpOnly cookies')
                    return
                raise RuntimeError('Native frame never reported readiness')
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        proc.kill()


if __name__ == '__main__':
    check(Path(sys.argv[1]).resolve(strict=True))
