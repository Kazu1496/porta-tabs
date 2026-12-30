"""Start Porta's two persistent Chromium tabs. No CDP or access to site data."""
from contextlib import contextmanager, suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mmap
import os
from pathlib import Path
import re
import secrets
import struct
import subprocess
import sys
import tempfile
import threading

import sidebar

ROOT = sidebar.ROOT
SLOTS = sidebar.SLOTS


class Probe:
    """Both writes must finish before either read can count as proof of isolation."""

    def __init__(self):
        self.name = "porta_" + secrets.token_hex(12)
        self.values = {slot: secrets.token_hex(16) for slot in SLOTS}
        self.issued = set()
        self.arrived = set()
        self.verified = set()
        self.failed = False
        self.lock = threading.Lock()

    def check(self, slot, cookies):
        with self.lock:
            if self.failed:
                return "blocked", None
            prefix = self.name + "="
            values = [item.strip()[len(prefix):] for item in cookies.split(";")
                      if item.strip().startswith(prefix)]
            if slot not in self.issued:
                self.issued.add(slot)
                return "wait", f"{prefix}{self.values[slot]}; Path=/check/; HttpOnly; SameSite=Strict"
            if values != [self.values[slot]]:
                self.failed = True
                return "blocked", None
            self.arrived.add(slot)
            if len(self.arrived) == len(SLOTS):
                self.verified.add(slot)
            return ("ready" if len(self.verified) == len(SLOTS) else "wait"), None


class Home(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def handle_one_request(self):
        # Chromium may reset an unused localhost connection on shutdown.
        # Once a request line arrives, keep reporting all handler failures.
        self.raw_requestline = None
        try:
            super().handle_one_request()
        except ConnectionResetError:
            if self.raw_requestline is not None:
                raise
            self.close_connection = True

    def reply(self, status, content=b"", mime="text/plain", cookie=None, *, origin=None):
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; "
                         "style-src 'self'; connect-src 'self'; img-src 'self'; "
                         "frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def valid_host(self):
        return self.headers.get_all("Host") == [self.server.host]

    def do_GET(self):
        if not self.valid_host():
            return self.reply(403)
        if self.path in ("/a", "/b"):
            slot = self.path[1]
            html = self.server.template.replace("@slot@", slot).replace("@label@", SLOTS[slot])
            return self.reply(200, html.encode(), "text/html")
        if self.path in self.server.assets:
            return self.reply(200, *self.server.assets[self.path])
        self.reply(404)

    def update_request(self):
        # Only the launcher-generated extension knows this launch's capability.
        # A text/plain POST avoids granting the extension any host permissions.
        updates = self.server.updates
        origin = self.server.update_origin
        lengths = self.headers.get_all("Content-Length", [])
        if (not updates or not self.valid_host() or self.headers.get_all("Origin") != [origin]
                or self.headers.get_content_type() != "text/plain"
                or self.headers.get("Transfer-Encoding") is not None or len(lengths) != 1
                or not re.fullmatch(r"[0-9]{1,3}", lengths[0]) or int(lengths[0]) > 96):
            return self.reply(403)
        token, _, action = self.rfile.read(int(lengths[0])).partition(b":")
        if not secrets.compare_digest(token, updates.token.encode()):
            return self.reply(403)
        try:
            result = updates.request(action.decode("ascii"))
        except ValueError:
            return self.reply(409, origin=origin)
        self.reply(200, json.dumps(result).encode(), "application/json", origin=origin)

    def do_POST(self):
        if self.path == "/update":
            return self.update_request()
        if (not self.valid_host() or self.headers.get_all("Origin") != ["http://" + self.server.host]
                or self.headers.get("X-Porta-Check") != "1" or self.path not in ("/check/a", "/check/b")):
            return self.reply(403)
        state, cookie = self.server.probe.check(self.path[-1], self.headers.get("Cookie", ""))
        self.reply(200, state.encode(), cookie=cookie)


@contextmanager
def serve(temporary=False, *, shell=False, updates=None, extension_id=None):
    with ThreadingHTTPServer(("127.0.0.1", 0), Home) as server:
        server.host = f"localhost:{server.server_port}"
        server.template = sidebar.template("home.html", temporary, shell=shell)
        types = {".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml"}
        assets = {**sidebar.ASSETS, "home.js": ROOT / "home.js"}
        server.assets = {"/" + name: (path.read_bytes(), types[path.suffix]) for name, path in assets.items()}
        server.probe = Probe()
        server.updates = updates if shell and extension_id else None
        server.update_origin = "chrome-extension://" + (extension_id or "")
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.host
        finally:
            server.shutdown()
            thread.join()


def engine_image(binary, system):
    if system == "win32":
        dll = binary.with_name("chrome.dll")
        if dll.is_file():
            return dll
        # Chromium's mini_installer puts the DLL in a versioned subdirectory.
        versions = list(binary.parent.glob("[0-9]*.*.*.*/chrome.dll"))
        if len(versions) != 1:
            raise RuntimeError("Porta の chrome.dll を特定できません。")
        return versions[0]
    if system == "darwin":
        return binary.parents[1] / "Frameworks/Chromium Framework.framework/Chromium Framework"
    return binary


NATIVE_MARKERS = (b"porta-lab-port", b"porta-shell-extension", b"porta-independent-tabs", b"/tabbar.html?window=")
OFFSETS = struct.Struct("<4Q")


def native_offsets(image, hint):
    # Hints are byte positions, never a cached capability decision. Even if
    # the file timestamp and size haven't changed, check every live marker.
    with suppress(OSError, struct.error):
        if hint is not None and not hint.is_symlink() and hint.is_file():
            with hint.open("rb") as stream:
                positions = OFFSETS.unpack(stream.read(OFFSETS.size + 1))
            if all(pos + len(key) <= len(image) and image[pos:pos + len(key)] == key
                   for key, pos in zip(NATIVE_MARKERS, positions)):
                return
    positions = []
    for marker in NATIVE_MARKERS:
        offset = image.find(marker)
        if offset < 0:
            if not positions:
                raise RuntimeError("Porta の固定タブ対応ビルドが必要です。")
            raise RuntimeError("セッションと横タブ対応の Porta ビルドが必要です。")
        positions.append(offset)
    # Cache failures should not prevent a valid browser from starting.
    with suppress(OSError):
        if hint is None or hint.is_symlink():
            return
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=hint.parent, delete=False) as stream:
                temp = Path(stream.name)
                stream.write(OFFSETS.pack(*positions))
            temp.replace(hint)
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)


def capabilities(binary, system, *, hint=None):
    if not binary.is_file():
        raise RuntimeError(f"ブラウザが見つかりません。{binary}")
    native = system in ("win32", "darwin")
    with engine_image(binary, system).open("rb") as stream, mmap.mmap(
            stream.fileno(), 0, access=mmap.ACCESS_READ) as image:
        if native:
            native_offsets(image, hint)
            return True, False, True
        if image.find(b"porta-lab-port") == -1:
            raise RuntimeError("Porta の固定タブ対応ビルドが必要です。")
        shell = image.find(b"porta-shell-extension") != -1
        controls = (shell and os.getenv("PORTA_SYSTEM_FRAME") != "1"
                    and image.find(b"porta-window-controls") != -1)
        temporary = image.find(b"porta-independent-tabs") != -1
        return shell, controls, temporary


def omnibox_switches(system):
    if system != "win32":
        return []
    # Chromium 156 validates the classic popup's widget separately from the
    # controller (location_bar_view.cc:1972). The full omnibox owns its editor
    # and suggestions together. Retain the search preload restrictions.
    disabled = ("WebUIOmniboxAimPopup", "Prewarm", "SearchPrefetchServicePrefetching",
                "DsePreload2", "OmniboxDuiPrerendering")
    return ["--enable-features=WebUIOmniboxFullPopup", "--disable-features=" + ",".join(disabled)]


def fatal_location(stream):
    # Only emit a source basename and line. Messages, paths, stacks and
    # command lines can contain a query, a profile path or other user data.
    stream.seek(0, os.SEEK_END)
    stream.seek(max(0, stream.tell() - 256 * 1024))
    locations = re.findall(
        rb"(?m)^\[(?:[0-9./:]+:)?FATAL:(?:[a-zA-Z0-9_.-]+[/\\])*"
        rb"([a-zA-Z0-9_-]{1,100}\.(?:cc|cpp|c|h|mm|rs):[0-9]{1,8})\]", stream.read(256 * 1024))
    return locations[-1].decode("ascii") if locations else None


def run_browser(command, env):
    if sys.platform != "win32":
        return subprocess.run(command, check=True, env=env)
    # Chromium 156 forwards --enable-logging=stderr to child processes on
    # non-official Windows builds. RouteStdioToConsole can then create a
    # foreground console. FATAL still reaches redirected stderr with LOG_NONE.
    # Keep the stream temporary and never expose the raw command or log.
    with tempfile.TemporaryFile() as diagnostics:
        result = subprocess.run([command[0], "--log-level=3", *command[1:]], stderr=diagnostics, env=env)
        if result.returncode:
            code = result.returncode & 0xffffffff
            location = fatal_location(diagnostics)
            message = f"Porta のブラウザが終了しました（0x{code:08X}）。"
            if location:
                message += f" 停止箇所 {location}"
            raise RuntimeError(message)


def launch(binary, profile, *, updates=None):
    shell, controls, temporary = capabilities(binary, sys.platform, hint=profile.parent / "engine-offsets.bin")
    options = {}
    if updates and shell:
        options = dict(updates=updates, extension_id=sidebar.extension_id(profile.parent / "porta-sidebar"))
    with serve(temporary, shell=shell, **options) as host:
        print("個人用・仕事用の両方で Cookie 分離を確認してから、テスト用アカウントでお試しください。", flush=True)
        folder = sidebar.prepare(profile, host, temporary, shell=shell, updates=updates)
        if shell:
            print("Porta の常設サイドバーを起動します。", flush=True)
        else:
            print("旧ビルドのためホームとサイドパネルを使います。常設表示には差分ビルドが必要です。", flush=True)
        wslg = (sys.platform == "linux" and os.getenv("WSL_DISTRO_NAME") and os.getenv("DISPLAY") in (":0", ":0.0")
                and Path("/mnt/wslg/.X11-unix/X0").is_socket())
        env = None
        backend = "x11"
        if wslg:
            size = os.getenv("PORTA_CURSOR_SIZE", "18")
            if not (len(size) <= 3 and size.isascii() and size.isdecimal() and 1 <= int(size) <= 128):
                size = "18"
            env = {**os.environ, "XCURSOR_SIZE": size}
            if os.getenv("PORTA_WSLG_WAYLAND") == "1":
                runtime = Path(os.getenv("XDG_RUNTIME_DIR", ""))
                if (os.getenv("WAYLAND_DISPLAY") == "wayland-0" and runtime.is_absolute()
                        and (runtime / "wayland-0").is_socket()):
                    backend = "wayland"
                else:
                    print("WSLg の Wayland ソケットが見つからないため X11 を使います。", flush=True)
            print(f"Porta WSLg / {backend}", flush=True)
        if sys.platform == "win32":
            print("Windows 検索互換モード v3 で起動します。", flush=True)
        command = [binary, "--load-extension=" + str(folder), "--user-data-dir=" + str(profile), "--no-first-run",
                   "--no-default-browser-check", "--disable-background-mode",
                   *omnibox_switches(sys.platform),
                   *(["--ozone-platform=" + backend] if wslg else []),
                   "--porta-lab-port=" + host.split(":")[1],
                   *(["--porta-shell-extension=" + sidebar.extension_id(folder)] if shell else []),
                   *(["--porta-window-controls"] if controls else []),
                   *(["--porta-independent-tabs"] if temporary else []),
                   *(f"http://{host}/{slot}" for slot in SLOTS)]
        run_browser(command, env)


if __name__ == "__main__":
    try:
        launch(Path(sys.argv[1]), Path(sys.argv[2]))
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(f"Porta を起動できませんでした。{error}")
