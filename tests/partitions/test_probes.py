from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import run


class PartitionProbeTest(unittest.TestCase):
    def test_stages(self):
        root = Path("scratch")
        for mode in ("stock", "isolated"):
            for core_only in (True, False):
                with self.subTest(mode=mode, core_only=core_only), \
                        patch.object(run, "install_official") as install, \
                        patch("subprocess.run") as execute:
                    run.check_browser(root, "browser", mode, core_only)
                    expected = ["--core-only"] if core_only else ["--core-only", root / "unpacked"]
                    self.assertEqual([c.args[0][-1] for c in execute.call_args_list], expected)
                    for call in execute.call_args_list:
                        self.assertEqual(call.args[0][2:4], [mode, "browser"])
                        self.assertTrue(call.kwargs["check"])
                    self.assertEqual(install.call_count, int(not core_only))

    def test_extension_failure_is_not_a_full_pass(self):
        with patch.object(run, "install_official", side_effect=RuntimeError("unreviewed")), \
                patch("subprocess.run") as execute:
            with self.assertRaisesRegex(RuntimeError, "unreviewed"):
                run.check_browser(Path("."), "browser", "isolated")
            self.assertEqual(execute.call_count, 1)
            self.assertEqual(execute.call_args.args[0][-1], "--core-only")

    def test_core_failure_stops_before_extension_download(self):
        with patch.object(run, "install_official") as install, \
                patch("subprocess.run", side_effect=subprocess.CalledProcessError(1, "test")):
            with self.assertRaises(subprocess.CalledProcessError):
                run.check_browser(Path("."), "browser", "isolated")
            install.assert_not_called()


    def test_worker_retry_runs_verified_extension_only(self):
        root = Path("scratch")
        with patch.object(run, "install_official") as install, patch("subprocess.run") as execute:
            run.check_browser(root, "browser", "isolated", worker_only=True)
            install.assert_called_once_with(root, None)
            execute.assert_called_once()
            self.assertEqual(execute.call_args.args[0][2:], ["isolated", "browser", root / "unpacked"])
            self.assertTrue(execute.call_args.kwargs["check"])
            with self.assertRaises(ValueError):
                run.check_browser(root, "browser", "isolated", core_only=True, worker_only=True)

    def test_invalid_local_package_never_falls_back_to_the_store_or_starts_the_worker(self):
        with tempfile.TemporaryDirectory() as folder, patch("subprocess.run") as execute:
            root = Path(folder)
            path = root / "資料 1Password.crx"
            for data, reason in ((None, "not found"), (b"unreviewed", "Unreviewed")):
                with self.subTest(reason=reason):
                    if data:
                        path.write_bytes(data)
                    with self.assertRaisesRegex(RuntimeError, reason):
                        run.check_browser(root, "browser", "isolated", worker_only=True, crx=path)
                    self.assertFalse((root / "unpacked").exists())
                    execute.assert_not_called()
