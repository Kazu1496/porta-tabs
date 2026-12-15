"""Disposable native tests for same-origin, server-only Cookie observations."""
import os
from pathlib import Path
import runpy
import threading


class SessionProbe:
    checks = (
        (None, 'personal'), (None, 'work'), (None, 'temporary'),
        ('personal', 'second'), ('second', None), ('work', None),
        ('second', 'keyboard'), ('keyboard', 'remaining'), ('remaining', None),
        ('temporary', 'temporary-child'), ('temporary-child', None),
        (None, 'fresh'), ('work', None),
    )

    def __init__(self, *, keyboard=True):
        self.keyboard = keyboard
        self.index = 0
        self.lock = threading.Lock()
        self.key_requested = False

    def handle(self, handler, result, action):
        with self.lock:
            if action == 'ctrl-t':
                if not self.keyboard:
                    return handler.reply(400)
                if self.index != 6 or self.key_requested:
                    return handler.reply(400)
                self.key_requested = True
                handler.reply(200)
                result.put('ctrl-t')
                return
            if action == 'cookie':
                values = [field.strip()[len('probe='):] for field in handler.headers.get('Cookie', '').split(';')
                          if field.strip().startswith('probe=')]
                if self.index >= len(self.checks):
                    return handler.reply(400)
                expected, replacement = self.checks[self.index]
                if values != ([] if expected is None else [expected]):
                    result.put('fail-cookie-' + str(self.index + 1))
                    return handler.reply(403)
                self.index += 1
                body = f'<!doctype html><title>probe-{self.index}</title>'.encode()
                cookie = f'probe={replacement}; Path=/; HttpOnly; SameSite=Lax' if replacement else None
                return handler.reply(200, body, 'text/html', cookie)
            if action == 'pass' and (self.index != len(self.checks) or (self.keyboard and not self.key_requested)):
                result.put('fail-incomplete-cookie-test')
                return handler.reply(403)
            return False


def press_ctrl_t(proc, profile):
    # No debugging port on the frame test. Verify the entire launch record
    # against our direct child (Chromium can combine argv into one title).
    keys = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'tests/partitions/tab_key.py'))
    display = keys['private_display']()
    args = list(map(str, proc.args))
    observed, parent = keys['process'](proc.pid)
    if (parent != os.getpid() or proc.poll() is not None or observed not in (args, [' '.join(args)])
            or not profile.is_absolute() or profile.name != 'profile'
            or not profile.parent.name.startswith('porta-tabs-')
            or '--user-data-dir=' + str(profile) not in args or '--ozone-platform=x11' not in args
            or '--porta-independent-tabs' not in args or '--porta-frame-test' not in args):
        raise RuntimeError('Expected the disposable frame test browser')
    keys['send_ctrl_t'](display, proc.pid)
