"""Exercise the Windows compatibility switches with pinned Linux Chrome under private Xvfb."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

import workspace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tests/partitions'))
import tab_key


def check(binary):
    display = tab_key.private_display()
    ready, done = threading.Event(), threading.Event()

    class Home(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path not in ('/start', '/done'):
                return self.send_error(404)
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.end_headers()
            self.wfile.write(b'<!doctype html><title>Porta test</title>')
            (done if self.path == '/done' else ready).set()

    with ThreadingHTTPServer(('127.0.0.1', 0), Home) as server, \
            tempfile.TemporaryDirectory(prefix='porta-tabs-') as tmp:
        profile = Path(tmp).resolve() / 'profile'
        port = server.server_port
        args = [str(binary), '--user-data-dir=' + str(profile), '--ozone-platform=x11',
                '--no-first-run', '--no-default-browser-check', '--disable-background-mode',
                '--disable-background-networking', '--proxy-server=http://127.0.0.1:1',
                '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
                *workspace.omnibox_switches('win32'), f'http://localhost:{port}/start']
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with subprocess.Popen(args) as proc:
                try:
                    if not ready.wait(15):
                        raise RuntimeError(f'Omnibox fixture did not load (exit {proc.poll()})')
                    time.sleep(.6)  # Allow the initial browser window to be mapped.
                    observed, parent = tab_key.process(proc.pid)
                    if (proc.poll() is not None or parent != os.getpid()
                            or observed not in (args, [' '.join(args)]) or done.is_set()):
                        raise RuntimeError('Expected only the disposable browser we launched')
                    tab_key.send_test_keys(display, proc.pid, link_menu=False, omnibox_port=port)
                    if not done.wait(10) or proc.poll() is not None:
                        raise RuntimeError(f'Omnibox navigation failed (exit {proc.poll()})')
                finally:
                    if proc.poll() is None:
                        proc.terminate()
                        try:
                            proc.wait(timeout=6)
                        except subprocess.TimeoutExpired:
                            proc.kill()
        finally:
            server.shutdown()
    print('PASS stock Chrome: edit a search, dismiss, enter loopback URL and navigate')


if __name__ == '__main__':
    check(Path(sys.argv[1]).resolve(strict=True))
