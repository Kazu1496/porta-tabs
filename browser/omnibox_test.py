"""Exercise the Windows compatibility switches with pinned Linux Chrome under private Xvfb."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import queue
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
    reports = queue.Queue()

    class Home(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path not in ('/start', '/second', '/done'):
                return self.send_error(404)
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            # Confirm the actual tab after navigation, not just an HTTP request.
            self.wfile.write(b'''<!doctype html><title>Porta test</title><script>
              if (location.pathname === '/start') sessionStorage.setItem('first', 'yes');
              const tab = sessionStorage.getItem('first') === 'yes' ? 'first' : 'other';
              fetch('/report' + location.pathname + '/' + tab, {method: 'POST'});
            </script>''')

        def do_POST(self):
            if not self.path.startswith('/report/'):
                return self.send_error(404)
            self.send_response(204)
            self.end_headers()
            reports.put(self.path)

    def expect(proc, report):
        try:
            actual = reports.get(timeout=15)
        except queue.Empty:
            raise RuntimeError(f'Omnibox timeout at {report} (exit {proc.poll()})') from None
        if actual != report or proc.poll() is not None:
            raise RuntimeError(f'Omnibox expected {report}, got {actual} (exit {proc.poll()})')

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
                    expect(proc, '/report/start/first')
                    for step, report in (('second', '/report/second/other'), ('return', '/report/done/first')):
                        time.sleep(.6)  # Allow the page to be presented before changing focus.
                        observed, parent = tab_key.process(proc.pid)
                        if (proc.poll() is not None or parent != os.getpid()
                                or observed not in (args, [' '.join(args)]) or not reports.empty()):
                            raise RuntimeError('Expected only the disposable browser we launched')
                        tab_key.send_test_keys(display, proc.pid, link_menu=False,
                                               omnibox_port=port, omnibox_step=step)
                        expect(proc, report)
                finally:
                    if proc.poll() is None:
                        proc.terminate()
                        try:
                            proc.wait(timeout=6)
                        except subprocess.TimeoutExpired:
                            proc.kill()
        finally:
            server.shutdown()
    print('PASS stock Chrome: edit, Escape, Ctrl+T, switch with Ctrl+1, navigate in the intended tab')


if __name__ == '__main__':
    check(Path(sys.argv[1]).resolve(strict=True))
