import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

with patch.object(sys, "path", [str(Path(__file__).resolve().parents[2] / "browser"), *sys.path]):
    from workspace import launch


WSLG = {"WSL_DISTRO_NAME": "Ubuntu", "DISPLAY": ":0", "WAYLAND_DISPLAY": "wayland-0",
        "XCURSOR_SIZE": "64"}


class CursorTest(unittest.TestCase):
    def launch_porta(self, environment, socket=True, wayland=False):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, environment, clear=True), \
                patch("workspace.serve") as server, patch("workspace.subprocess.run") as run, \
                patch.object(Path, "is_socket", autospec=True,
                             side_effect=lambda p: (socket and p == Path("/mnt/wslg/.X11-unix/X0")) or
                             (wayland and p == Path("/run/user/1000/wayland-0"))):
            binary = Path(tmp) / "chrome"
            binary.write_bytes(b"porta-lab-port porta-independent-tabs porta-shell-extension")
            profile = Path(tmp) / "tabs-profile"
            server.return_value.__enter__.return_value = "localhost:12345"
            launch(binary, profile)
            self.assertEqual(dict(os.environ), environment)
            command = run.call_args.args[0]
            self.assertEqual(command[0], binary)
            self.assertEqual([arg for arg in command[1:] if arg.startswith("--user-data-dir=")],
                             ["--user-data-dir=" + str(profile)])
            self.assertEqual(command[-2:], ["http://localhost:12345/a", "http://localhost:12345/b"])
            child_env = run.call_args.kwargs.get("env")
            return command, dict(os.environ) if child_env is None else child_env

    def test_wslg_cursor(self):
        command, child_env = self.launch_porta(WSLG)
        self.assertEqual(child_env, {**WSLG, "XCURSOR_SIZE": "18"})
        self.assertIn("--ozone-platform=x11", command)

    def test_opt_in_wayland_requires_a_live_wslg_socket(self):
        request = {**WSLG, "XDG_RUNTIME_DIR": "/run/user/1000", "PORTA_WSLG_WAYLAND": "1"}
        for options, socket, backend in [
            (request, True, "wayland"),
            (request, False, "x11"),
            ({**request, "WAYLAND_DISPLAY": "other"}, True, "x11"),
            ({**request, "XDG_RUNTIME_DIR": ""}, True, "x11"),
            ({**request, "PORTA_WSLG_WAYLAND": "0"}, True, "x11"),
        ]:
            with self.subTest(options=options, socket=socket):
                command, child = self.launch_porta(options, wayland=socket)
                self.assertEqual([a for a in command[1:] if a.startswith("--ozone-platform=")],
                                 ["--ozone-platform=" + backend])
                self.assertEqual(child["XCURSOR_SIZE"], "18")
                self.assertNotIn("--disable-gpu", command)
                self.assertNotIn("--no-sandbox", command)

    def test_custom_size(self):
        for size in ("1", "16", "24", "128"):
            with self.subTest(size=size):
                _, child_env = self.launch_porta({**WSLG, "DISPLAY": ":0.0", "PORTA_CURSOR_SIZE": size})
                self.assertEqual(child_env["XCURSOR_SIZE"], size)

    def test_invalid_size_uses_default(self):
        for size in ("", "0", "-1", "129", "１", "16px", "1" * 5000):
            with self.subTest(size=size[:10]):
                _, child_env = self.launch_porta({**WSLG, "PORTA_CURSOR_SIZE": size})
                self.assertEqual(child_env["XCURSOR_SIZE"], "18")

    def test_other_displays_keep_their_settings(self):
        for display, socket in (({"DISPLAY": ":0"}, True),
                                ({"WSL_DISTRO_NAME": "Ubuntu", "WAYLAND_DISPLAY": "wayland-0"}, True),
                                ({**WSLG, "DISPLAY": "localhost:10.0"}, True), (WSLG, False)):
            with self.subTest(display=display, socket=socket):
                environment = {**display, "XCURSOR_SIZE": "48", "PORTA_CURSOR_SIZE": "16"}
                command, child_env = self.launch_porta(environment, socket)
                self.assertEqual(child_env, environment)
                self.assertNotIn("--ozone-platform=x11", command)
