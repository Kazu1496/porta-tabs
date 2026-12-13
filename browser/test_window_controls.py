import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import workspace


class WindowControlsTest(unittest.TestCase):
    @patch("workspace.subprocess.run")
    @patch("workspace.serve")
    def test_integrated_controls_require_a_compatible_shell_and_respect_opt_out(self, serve, run):
        serve.return_value.__enter__.return_value = "localhost:12345"
        with tempfile.TemporaryDirectory() as tmp:
            binary = Path(tmp) / "chrome"
            profile = Path(tmp) / "tabs-profile"
            prefs = profile / "Default" / "Preferences"
            prefs.parent.mkdir(parents=True)
            original = b'{"browser":{"custom_chrome_frame":false},"other":1}'
            prefs.write_bytes(original)
            for shell, controls, fallback, enabled in [
                (True, True, False, True),
                (True, True, True, False),
                (True, False, False, False),
                (False, True, False, False),
            ]:
                with self.subTest(shell=shell, controls=controls, fallback=fallback), patch.dict(os.environ):
                    binary.write_bytes(b"porta-lab-port\0" +
                                       (b"porta-shell-extension\0" if shell else b"") +
                                       (b"porta-window-controls\0" if controls else b""))
                    os.environ.pop("PORTA_SYSTEM_FRAME", None)
                    if fallback:
                        os.environ["PORTA_SYSTEM_FRAME"] = "1"
                    run.reset_mock()
                    workspace.launch(binary, profile)
                    run.assert_called_once()
                    command = run.call_args.args[0]
                    self.assertEqual(command.count("--porta-window-controls"), int(enabled))
                    self.assertEqual(any(arg.startswith("--porta-shell-extension=") for arg in command[1:]), shell)
                    self.assertIn("--user-data-dir=" + str(profile), command)
                    self.assertEqual(prefs.read_bytes(), original)
