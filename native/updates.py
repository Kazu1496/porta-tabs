"""One update decision per launcher. No URLs, paths or commands from the UI."""
import secrets
import threading

# Increment before packaging a stable release. This is independent of Chromium.
APP_VERSION = "0.7.1"
REPOSITORY = "Kazu1496/porta-tabs"


class UpdateError(RuntimeError):
    """Only fixed, user-safe messages may be exposed to the panel."""


class Updates:
    def __init__(self, provider):
        self.provider = provider
        self.token = secrets.token_hex(32)
        self.lock = threading.Lock()
        self.state = "idle"
        self.candidate = None
        self.error = ""
        self.closed = False
        self.thread = None

    def config(self):
        return dict(token=self.token, version=APP_VERSION, channel=self.provider.channel)

    def request(self, action):
        with self.lock:
            if self.closed:
                raise ValueError("closed")
            if action == "check" and self.state in ("idle", "current", "available", "error"):
                self.candidate = None
                self.error = ""
                self._start("checking")
            elif action == "download" and self.state == "available":
                self._start("downloading")
            elif action == "schedule" and self.state == "ready":
                self.state = "scheduled"
            elif action == "cancel" and self.state == "scheduled":
                self.state = "ready"
            elif action != "status":
                raise ValueError("invalid transition")
            return dict(state=self.state, message=self.error,
                        target=self.candidate.label if self.candidate else "")

    def _start(self, phase):
        self.state = phase
        self.thread = threading.Thread(target=self._run, args=(phase,), daemon=True)
        self.thread.start()

    def _run(self, phase):
        candidate = self.candidate
        error = ""
        try:
            if phase == "checking":
                candidate = self.provider.check()
                state = "available" if candidate else "current"
            else:
                self.provider.download(candidate)
                state = "ready"
        except UpdateError as exc:
            error = str(exc)
            state = "error"
        except Exception:
            # Never echo subprocess output, credentials or paths to the browser.
            error = "更新できませんでした。接続と空き容量を確認して再試行してください。"
            state = "error"
        with self.lock:
            self.candidate, self.state, self.error = candidate, state, error

    def close(self, clean_exit):
        # No persisted 'pending' flag. A crash, cancellation or incomplete
        # download must never trigger an unattended install on the next run.
        with self.lock:
            self.closed = True
            if clean_exit and self.state == "scheduled":
                return self.candidate
        return None
