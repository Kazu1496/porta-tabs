"""Native shell smoke test. Uses only a disposable profile and extension."""
from contextlib import nullcontext
from pathlib import Path
import queue
import re
import secrets
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

import session_test
import sidebar
import workspace


def await_result(proc, result, deadline, profile):
    last = 'startup'
    milestones = {}
    while time.monotonic() < deadline:
        if proc.poll() is not None and (proc.returncode or result.empty()):
            raise RuntimeError(f'Porta stopped at {last} (exit {proc.returncode})')
        try:
            status = result.get(timeout=.5)
        except queue.Empty:
            continue
        if status == 'ctrl-t':
            session_test.press_ctrl_t(proc, profile)
            continue
        if status == 'step-restart':
            milestones['restart'] = True
            return milestones
        if status == 'pass':
            action = 'Ctrl+T' if sys.platform == 'linux' else 'tab button'
            print(f'PASS Porta native frame, session tab bar, wide/rail content resize, A/B routing, {action} and session HttpOnly cookies', flush=True)
            return milestones
        if status == 'fail-old-frame':
            raise RuntimeError('旧レイアウトのブラウザです。コンパクト表示への差分更新を実行してください。')
        if status.startswith('fail-'):
            raise RuntimeError('Native frame check failed at ' + status[5:])
        if status.startswith('step-'):
            last = status[5:]
            if re.fullmatch(r'ui-[0-9a-f]{12}', last):
                print('Porta UI ' + last[3:], flush=True)
        # The driver enters layout only after finding both saved session
        # rows. Observe existing events without adding another browser probe.
        if status in ('cookies-ready', 'step-layout') and status not in milestones:
            milestones[status] = time.monotonic()
        print('[Porta frame] ' + status, flush=True)
    raise RuntimeError('Native frame timeout at ' + last)


def check(binary):
    result = queue.Queue()
    keyboard = sys.platform == 'linux'
    sessions = session_test.SessionProbe(keyboard=keyboard)
    prefix = '/frame-' + secrets.token_hex(16) + '/'
    restarted = False

    class TestHome(workspace.Home):
        def do_GET(self):
            if (self.headers.get_all('Host') == [f'127.0.0.1:{self.server.server_port}'] and
                    self.path in (prefix + 'saved-1', prefix + 'saved-2')):
                # An ordinary local web origin, distinct from the Porta home.
                number = self.path[-1]
                first = not restarted and number == '1'
                present = 'saved=ok' in self.headers.get('Cookie', '').split('; ')
                if present == first:
                    result.put('fail-saved-cookie')
                    return self.reply(403)
                cookie = 'saved=ok; Path=/; Max-Age=600; HttpOnly; SameSite=Lax' if first else None
                title = ('restored-' if restarted else 'created-') + number
                return self.reply(200, f'<title>{title}</title>'.encode(), 'text/html', cookie)
            if self.valid_host() and self.path.startswith(prefix):
                status = self.path[len(prefix):]
                origins = self.headers.get_all('Origin')
                if origins and origins != [panel_origin]:
                    return self.reply(403)
                if status == 'step-restart' and not origins:
                    return self.reply(403)
                if sessions.handle(self, result, status) is not False:
                    return
                if not re.fullmatch(r'pass|(?:step|fail)-[a-z0-9-]{1,48}', status):
                    return self.reply(400)
                if status == 'pass':
                    probe = self.server.probe
                    with probe.lock:
                        if probe.failed or len(probe.verified) != len(workspace.SLOTS):
                            status = 'fail-isolation'
                if status == 'step-restart':
                    self.server.probe = workspace.Probe()
                    self.server.reported = False
                self.reply(200, b'Porta frame test', origin=panel_origin if origins else None)
                result.put(status)
                return
            if self.path in ('/a', '/b'):
                print('[Porta frame] home-' + self.path[1], flush=True)
            super().do_GET()

        def do_POST(self):
            super().do_POST()
            if self.path in ('/check/a', '/check/b'):
                probe = self.server.probe
                with probe.lock:
                    if probe.failed:
                        result.put('fail-isolation')
                    elif len(probe.verified) == len(workspace.SLOTS) and not getattr(self.server, 'reported', False):
                        self.server.reported = True
                        result.put('cookies-ready')

    with tempfile.TemporaryDirectory(prefix='porta-tabs-') as tmp, patch.object(workspace, 'Home', TestHome), \
            workspace.serve(True, shell=True) as host:
        profile = Path(tmp).resolve() / 'profile'
        folder = sidebar.prepare(profile, host, True, shell=True)
        panel_origin = 'chrome-extension://' + sidebar.extension_id(folder)
        # Only the disposable extension gets this driver. No CDP or real vault.
        bar = folder / 'tabbar.html'
        bar.write_bytes(bar.read_bytes().replace(
            b'</head>', b'<script defer src="tabbar_test.js"></script></head>'))
        (folder / 'tabbar_test.js').write_bytes(Path(__file__).with_name('tabbar_test.js').read_bytes())
        panel = folder / 'panel.html'
        panel.write_bytes(panel.read_bytes().replace(
            b'</head>', b'<script defer src="frame_test.js"></script></head>'))
        driver = Path(__file__).with_suffix('.js').read_text(encoding='utf8')
        driver = Path(__file__).with_name('session_test.js').read_text(encoding='utf8') + '\n' + driver
        if not keyboard:
            # Never send system-wide keyboard events to a user's desktop.
            driver = 'globalThis.portaUseTabButton = true;\n' + driver
        (folder / 'frame_test.js').write_text(
            driver.replace('@endpoint@', 'http://' + host + prefix) + '\nrunNativeFrame();\n', encoding='utf8')
        with (folder / 'worker.js').open('a', encoding='utf8') as worker:
            worker.write(f"\nfetch('http://{host}{prefix}step-worker', "
                         "{mode:'no-cors', credentials:'omit'}).catch(() => {});\n")
        command = [binary, '--no-first-run', '--no-default-browser-check', '--disable-background-mode',
                   *workspace.omnibox_switches(sys.platform),
                   '--user-data-dir=' + str(profile), '--window-size=1280,820',
                   '--disable-background-networking', '--proxy-server=http://127.0.0.1:1',
                   '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
                   '--load-extension=' + str(folder), '--disable-extensions-except=' + str(folder),
                   *(['--ozone-platform=x11', '--porta-window-controls'] if keyboard else []),
                   '--porta-lab-port=' + host.split(':')[1], '--porta-independent-tabs',
                   '--porta-frame-test', '--porta-shell-extension=' + sidebar.extension_id(folder),
                   f'http://{host}/a', f'http://{host}/b']
        started = time.monotonic()
        # Match the Windows launcher. A redirected temporary file also works
        # before the extension has sent its first callback. Never enable
        # Chromium's console logging or print raw stderr/profile paths.
        windows = sys.platform == 'win32'
        if windows:
            command.insert(1, '--log-level=3')
        while True:
            if not run_frame(command, result, profile, started, windows):
                break
            if restarted or not windows:
                raise RuntimeError('Unexpected restart request')
            restarted = True
            print('[Porta frame] restart with saved sessions', flush=True)
            started = time.monotonic()


def run_frame(command, result, profile, started, windows):
    with (tempfile.TemporaryFile() if windows else nullcontext()) as diagnostics, \
            subprocess.Popen(command, stderr=diagnostics) as proc:
        try:
            milestones = await_result(proc, result, time.monotonic() + 105, profile)
            restart = milestones.pop('restart', False)
            for name, observed in milestones.items():
                print(f'Porta startup {name} {round((observed - started) * 1000)} ms', flush=True)
            if restart:
                try:
                    if proc.wait(timeout=20) != 0:
                        raise RuntimeError('Porta failed to close cleanly')
                except subprocess.TimeoutExpired:
                    raise RuntimeError('Porta did not close for the restart check') from None
            return restart
        except RuntimeError as error:
            if diagnostics is None or not proc.poll():
                raise
            location = workspace.fatal_location(diagnostics)
            detail = f'0x{proc.returncode & 0xffffffff:08X}'
            if location:
                detail += f' 停止箇所 {location}'
            raise RuntimeError(f'{error} {detail}') from None
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()


if __name__ == '__main__':
    try:
        check(Path(sys.argv[1]).resolve(strict=True))
    except (OSError, RuntimeError) as error:
        sys.exit(f'[Porta frame] {error}')
