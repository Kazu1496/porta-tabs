"""Native marker checks must always inspect the currently selected engine."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import launcher
from launcher import workspace


class Image(bytes):
    scans = 0

    def find(self, marker):
        self.scans += 1
        return super().find(marker)


class OffsetsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.hint = self.root / "engine-offsets.bin"
        self.data = b"\x00".join(workspace.NATIVE_MARKERS)

    def test_second_check_reads_positions_only_and_relocates(self):
        for prefix in (b"", b"relocated"):
            with self.subTest(prefix=prefix):
                image = Image(prefix + self.data)
                workspace.native_offsets(image, self.hint)
                self.assertEqual(self.hint.stat().st_size, 32)
                self.assertEqual(image.scans, 4)
                workspace.native_offsets(image, self.hint)
                self.assertEqual(image.scans, 4)

    def test_corrupt_and_out_of_range_hints_fall_back(self):
        for corrupt in (b"", b"x" * 31, b"\xff" * 32, b"\x00" * 32, b"x" * 33):
            with self.subTest(size=len(corrupt)):
                self.hint.write_bytes(corrupt)
                image = Image(self.data)
                workspace.native_offsets(image, self.hint)
                self.assertEqual(image.scans, 4)
                self.assertEqual(self.hint.stat().st_size, 32)

    def test_no_follow_and_cache_write_failure(self):
        with patch.object(Path, "replace", side_effect=PermissionError):
            workspace.native_offsets(self.data, self.hint)
        self.assertEqual(list(self.root.iterdir()), [])
        outside = self.root / "other"
        outside.write_bytes(b"keep")
        try:
            self.hint.symlink_to(outside)
        except OSError:
            self.skipTest("symlinks unavailable")
        workspace.native_offsets(self.data, self.hint)
        self.assertTrue(self.hint.is_symlink())
        self.assertEqual(outside.read_bytes(), b"keep")

    def test_same_size_and_mtime_never_hide_missing_capabilities(self):
        for system in ("win32", "darwin"):
            binary = launcher.browser(self.root, system)
            binary.parent.mkdir(parents=True, exist_ok=True)
            binary.touch()
            if system == "win32":
                binary.with_name("chrome.dll").touch()
            image = workspace.engine_image(binary, system)
            image.parent.mkdir(parents=True, exist_ok=True)
            image.write_bytes(self.data)
            stamp = image.stat()
            self.assertEqual(workspace.capabilities(binary, system, hint=self.hint), (True, False, True))
            for key in workspace.NATIVE_MARKERS:
                with self.subTest(system=system, key=key):
                    image.write_bytes(self.data.replace(key, b"x" * len(key)))
                    os.utime(image, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
                    with self.assertRaisesRegex(RuntimeError, "対応.*ビルド"):
                        workspace.capabilities(binary, system, hint=self.hint)
