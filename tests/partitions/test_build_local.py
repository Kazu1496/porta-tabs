import contextlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import build_local as builder
from build_local import GB


class LocalBuildTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        # The suite runs natively on ARM too. Exercise the x64 builder's
        # conditions explicitly so earlier architecture checks cannot mask errors.
        machine = patch("platform.machine", return_value="x86_64")
        machine.start()
        self.addCleanup(machine.stop)
        os.environ.pop("WSL_DISTRO_NAME", None)
        os.environ.pop("GITHUB_ACTIONS", None)

    @patch("os.getuid", return_value=1000)
    def test_builder_rejects_native_arm_before_checkout(self, _):
        with patch("platform.machine", return_value="aarch64"), self.assertRaisesRegex(RuntimeError, "x86-64"):
            builder.preflight(self.root, "compile-only")

    def test_container_memory_limits(self):
        limit = self.root / "memory.max"
        with patch("os.sysconf", side_effect=lambda k: 4 if k == "SC_PAGE_SIZE" else 4 * GB):
            for value, expected in [(None, 16), ("max", 16), ("6000000000", 6), ("32000000000", 16)]:
                with self.subTest(limit=value):
                    if value is not None:
                        limit.write_text(value)
                    self.assertEqual(builder.available_ram(limit), expected * GB)

    def test_compile_only_requires_output_without_launching_browser(self):
        binary = self.root / "src/out/Porta/chrome"
        with patch.object(builder, "build") as build, patch.object(builder, "prepare_tests") as prepare:
            with self.assertRaises(RuntimeError):
                builder.execute(self.root, "compile-only", 3)
            binary.parent.mkdir(parents=True)
            binary.touch(mode=0o700)
            builder.execute(self.root, "compile-only", 3)
            build.assert_called_with(self.root, False, 3)
            prepare.assert_not_called()

    def test_stock_control_never_uses_or_creates_a_patched_build(self):
        with patch("sys.argv", ["build", "--stock-control"]), patch.object(builder, "run") as run, \
                patch.object(builder, "prepare_tests", return_value=self.root) as prepare, \
                patch.object(builder, "execute") as execute:
            builder.main()
            self.assertFalse(prepare.call_args.args[0].exists())
            self.assertEqual(run.call_args.args[-2:], ("--stock", "--core-only"))
            execute.assert_not_called()

    def test_free_space(self):
        for linux, host, used, enough in [
            (100, None, 0, True), (99, 200, 0, False), (200, 99, 0, False),
            (42, 40, 60, True), (42, 39, 60, False), (9, 120, 105, False),
        ]:
            with self.subTest(linux=linux, host=host, used=used):
                with contextlib.nullcontext() if enough else self.assertRaises(RuntimeError):
                    builder.budget(linux * GB, host and host * GB, used * GB)

    def test_vhd_drive_lookup(self):
        with patch("subprocess.check_output", return_value=b'{"Ubuntu":100, "Ubuntu-24.04":500}'):
            self.assertEqual(builder.windows_free("Ubuntu-24.04"), 500)
            self.assertIsNone(builder.windows_free("unknown"))
        with patch("subprocess.check_output", side_effect=FileNotFoundError):
            self.assertIsNone(builder.windows_free("Ubuntu"))

    @patch("os.getuid", return_value=1000)
    def test_reject_unsafe_paths_and_missing_binary(self, _):
        (self.root / "unrelated").touch()
        for path in [self.root, self.root / "a b", Path("/mnt/c/work"), self.root / "missing"]:
            with self.subTest(path=path), self.assertRaises(RuntimeError):
                builder.preflight(path, "test-only")
        self.assertEqual(list(self.root.iterdir()), [self.root / "unrelated"])

    @patch("os.getuid", return_value=1000)
    def test_preflight_does_not_create_workspace_or_start_build(self, _):
        with patch("pathlib.Path.home", return_value=self.root), patch("sys.argv", ["build", "--preflight"]), \
                patch("shutil.disk_usage") as disk, patch.object(builder, "available_ram", return_value=16 * GB), \
                patch.object(builder, "execute") as execute:
            disk.return_value.free = 100 * GB
            builder.main()
            execute.assert_not_called()
        self.assertFalse(any(self.root.iterdir()))

    def test_build_tools_bootstrap_before_checkout(self):
        with patch.object(builder, "checkout"), patch.object(builder, "check_revision"), \
                patch.object(builder, "apply_patch"), patch.object(builder, "run") as run:
            builder.build(self.root, False, 1)
            calls = [c.args[1] for c in run.call_args_list]
            self.assertEqual(calls[:3], ["ensure_bootstrap",
                                          self.root / "depot_tools/python-bin/python3", "gclient"])
            self.assertNotIn("sudo", calls)

    def test_pinned_checkout_and_resume(self):
        upstream = self.root / "origin"
        subprocess.run(["git", "init", "-q", upstream], check=True)
        subprocess.run(["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid",
                        "commit", "-qm", "fixture", "--allow-empty"], cwd=upstream, check=True)
        revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=upstream, text=True).strip()
        args = self.root / "src", upstream.as_uri(), revision, "HEAD"
        builder.checkout(*args)
        with patch.object(builder, "run") as run:
            builder.checkout(*args)
            with self.assertRaises(RuntimeError):
                builder.checkout(*args[:2], "0" * 40, "HEAD")
            run.assert_not_called()

    def test_apply_once_and_refuse_conflict(self):
        target = self.root / "file"
        diff = self.root / "change.patch"
        target.write_text("before\n")
        diff.write_text("--- a/file\n+++ b/file\n@@ -1 +1 @@\n-before\n+after\n")
        for _ in range(2):
            builder.apply_patch(self.root, diff)
            self.assertEqual(target.read_text(), "after\n")
        target.write_text("my changes\n")
        with self.assertRaises(subprocess.CalledProcessError):
            builder.apply_patch(self.root, diff)
        self.assertEqual(target.read_text(), "my changes\n")

    def test_retry_failed_sync_and_reuse_successful_sync(self):
        (self.root / ".gclient").touch()
        (self.root / "depot_tools").mkdir()
        (self.root / "depot_tools/python3_bin_reldir.txt").touch()
        with patch.object(builder, "checkout"), patch.object(builder, "check_revision"), \
                patch.object(builder, "apply_patch"), patch.object(builder, "run") as run:
            run.side_effect = subprocess.CalledProcessError(1, "sync")
            with self.assertRaises(subprocess.CalledProcessError):
                builder.build(self.root, False, 2)
            self.assertFalse((self.root / ".synced").exists())
            run.side_effect = None
            builder.build(self.root, False, 2)
            self.assertTrue((self.root / ".synced").exists())
            run.reset_mock()
            builder.build(self.root, False, 2)
            self.assertEqual([c.args[1] for c in run.call_args_list], ["gn", "autoninja"])
            self.assertEqual(run.call_args.args[-3:], ("-j", "2", "chrome"))

    def test_test_modes_never_build_or_fall_back_to_stock(self):
        binary = self.root / "src/out/Porta/chrome"
        binary.parent.mkdir(parents=True)
        binary.touch(mode=0o700)
        os.environ["DISPLAY"] = ":1"
        with patch.object(builder, "build") as build, patch.object(builder, "run") as run, \
                patch.object(builder, "prepare_tests", return_value=self.root):
            builder.execute(self.root, "test-only", 1)
            self.assertEqual(run.call_args.args[-2:], ("--isolated", binary))
            builder.execute(self.root, "core-only", 1)
            self.assertEqual(run.call_args.args[-3:], ("--isolated", binary, "--core-only"))
            builder.execute(self.root, "manual", 1)
            self.assertEqual(run.call_args.args[-2:], (binary, self.root / "manual-profile"))
            build.assert_not_called()
