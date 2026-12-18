"""Offline tests shared by the hosted Windows, Apple silicon and Linux jobs."""
import os
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import queue
import struct
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import build
import bundle
import launcher
import sources
import frame_test
import sidebar
import workspace

MARKERS = b"porta-lab-port porta-shell-extension porta-independent-tabs /tabbar.html?window= porta-window-controls"


class NativeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def fixture(self, system, versioned=False):
        binary = launcher.browser(self.root / system, system)
        binary.parent.mkdir(parents=True, exist_ok=True)
        if system == "win32":
            binary.write_bytes(b"MZ" + bytes(58) + struct.pack("<I", 64) + b"PE\0\0\x64\x86")
            dll = binary.parent / build.VERSION if versioned else binary.parent
            image = dll / "chrome.dll"
        else:
            binary.write_bytes(struct.pack("<II", 0xfeedfacf, 0x0100000c))
            image = binary.parents[1] / "Frameworks/Chromium Framework.framework/Chromium Framework"
        image.parent.mkdir(parents=True, exist_ok=True)
        image.write_bytes(MARKERS)
        return binary, image

    def test_target_hosts(self):
        for system, cpu, valid in (("win32", "AMD64", True), ("darwin", "arm64", True),
                                   ("linux", "x86_64", False), ("win32", "ARM64", False),
                                   ("darwin", "x86_64", False)):
            with self.subTest(system=system, cpu=cpu), patch.object(sys, "platform", system), \
                    patch("platform.machine", return_value=cpu):
                if valid:
                    self.assertEqual(launcher.host(), system)
                else:
                    with self.assertRaises(RuntimeError):
                        launcher.host()

    def test_native_executable_and_shared_library(self):
        for system in build.TARGET:
            with self.subTest(system=system):
                binary, image = self.fixture(system)
                build.verify_browser(binary, system)
                self.assertEqual(workspace.capabilities(binary, system), (True, False, True))
                for marker in MARKERS.split()[:4]:
                    image.write_bytes(MARKERS.replace(marker, b""))
                    with self.assertRaises(RuntimeError):
                        build.verify_browser(binary, system)
                image.write_bytes(MARKERS)
                binary.write_bytes(b"MZ" if system == "win32" else b"\xcf\xfa\xed\xfe\x07\0\0\x01")
                with self.assertRaises(RuntimeError):
                    build.verify_browser(binary, system)

    def test_versioned_windows_runtime_has_exactly_one_version(self):
        binary, _ = self.fixture("win32", True)
        build.verify_browser(binary, "win32")
        other = binary.parent / "1.0.0.0"
        other.mkdir()
        (other / "chrome.dll").write_bytes(MARKERS)
        with self.assertRaises(RuntimeError):
            build.verify_browser(binary, "win32")

    def test_packaged_layout(self):
        for system, entry, expected in (
            ("win32", "Porta.exe", "engine/chrome.exe"),
            ("darwin", "Contents/MacOS/Porta", "Contents/Frameworks/Chromium.app/Contents/MacOS/Chromium"),
        ):
            with self.subTest(system=system):
                self.assertEqual(launcher.packaged(self.root / entry, system), self.root / expected)

    def test_extension_ids_use_chromium_path_encoding(self):
        for system, path, expected in (
            ("win32", r"c:\Users\日本語\Porta", "pegnjabagcoenbjcbkjnpmmdelcfcahb"),
            ("win32", r"C:\Users\日本語\Porta", "pegnjabagcoenbjcbkjnpmmdelcfcahb"),
            ("darwin", "/Users/テスト", "iichoooemhhefkgmnlmilabbdjeaofmc"),
        ):
            with self.subTest(path=path):
                self.assertEqual(sidebar.path_id(path, system), expected)

    def test_profile_lock_rejects_second_writer_and_releases(self):
        path = self.root / "lock"
        with launcher.exclusive(path):
            with self.assertRaises(RuntimeError), launcher.exclusive(path):
                self.fail("second writer")
        with launcher.exclusive(path):
            pass

    def test_build_ownership(self):
        for system in build.TARGET:
            with self.subTest(system=system):
                work = self.root / system
                work.mkdir()
                other = work / "notes"
                other.write_text("keep")
                with self.assertRaises(RuntimeError):
                    build.claim(work, system)
                self.assertEqual(other.read_text(), "keep")
                build.claim(work / "sub", system)
                build.claim(work / "sub", system)
                with self.assertRaises(RuntimeError):
                    build.claim(work / "sub", "darwin" if system == "win32" else "win32")

    def test_compile_targets_and_local_toolchain(self):
        original = dict(os.environ)
        for system, cpu, target in (("win32", "x64", "mini_installer"), ("darwin", "arm64", "chrome")):
            work = self.root / system
            work.mkdir()
            with self.subTest(system=system), patch.object(build.common, "run") as run, \
                    patch.object(build.common, "checkout"), patch.object(build.common, "check_revision"), \
                    patch.object(sources, "patch_checkout"), patch.object(build, "verify_browser"):
                build.compile_browser(work, system, 3)
                command = run.call_args.args
                self.assertEqual(command[-5:], ("-C", "out/Porta", "-j", "3", target))
                self.assertIn(f'target_cpu = "{cpu}"', (work / "src/out/Porta/args.gn").read_text())
                self.assertEqual(dict(os.environ), original)
                self.assertTrue(any("src@" + build.common.REVISION in call.args for call in run.call_args_list))
                self.assertTrue(all("sudo" not in call.args for call in run.call_args_list))

    def test_patch_install_preserves_unknown_edits_and_ninja_timestamps(self):
        clean = self.root / "clean"
        clean.mkdir()
        originals = {"one": b"original", "two": b"original"}
        for name in originals:
            (self.root / name).write_bytes(b"original")
            (clean / name).write_bytes(b"final")
        (self.root / "two").write_bytes(b"user edit")
        with self.assertRaises(RuntimeError):
            sources.install(self.root, clean, originals)
        self.assertEqual((self.root / "one").read_bytes(), b"original")
        (self.root / "two").write_bytes(b"original")
        self.assertEqual(sources.install(self.root, clean, originals), 2)
        before = (self.root / "one").stat().st_mtime_ns
        self.assertEqual(sources.install(self.root, clean, originals), 0)
        self.assertEqual((self.root / "one").stat().st_mtime_ns, before)

    def test_patch_files_are_pinned_and_omit_linux_controls(self):
        self.assertTrue(set(sources.files()) <= sources.HASHES.keys())
        self.assertNotIn("porta-window-controls.patch", [p.name for p in sources.PATCHES])
        self.assertIn("caption.patch", [p.name for p in sources.PATCHES])

    def test_no_x11_or_system_wide_keyboard_on_native(self):
        for system in build.TARGET:
            with self.subTest(system=system), patch.object(sys, "platform", system), \
                    patch.object(frame_test.subprocess, "Popen") as start, \
                    patch.object(frame_test, "await_result") as wait:
                def check(proc, events, deadline, profile):
                    args = start.call_args.args[0]
                    self.assertNotIn("--porta-window-controls", args)
                    self.assertFalse(any(str(arg).startswith("--ozone-platform") for arg in args))
                    js = (profile.parent / "porta-sidebar/frame_test.js").read_text(encoding="utf8")
                    self.assertIn("globalThis.portaUseTabButton = true", js)
                    return {"cookies-ready": deadline - 104, "step-layout": deadline - 103}
                wait.side_effect = check
                with redirect_stdout(StringIO()) as output:
                    frame_test.check(Path("fixture"))
                self.assertRegex(output.getvalue(), r"Porta startup cookies-ready \d+ ms")
                self.assertRegex(output.getvalue(), r"Porta startup step-layout \d+ ms")
                wait.assert_called_once()

    def test_native_test_rejects_keys_and_incomplete_cookie_sequence(self):
        probe = frame_test.session_test.SessionProbe(keyboard=False)
        handler, events = Mock(), queue.Queue()
        probe.handle(handler, events, "ctrl-t")
        handler.reply.assert_called_with(400)
        self.assertTrue(events.empty())
        probe.handle(handler, events, "pass")
        self.assertEqual(events.get_nowait(), "fail-incomplete-cookie-test")
        probe.index = len(probe.checks)
        self.assertFalse(probe.handle(handler, events, "pass"))

    def test_launcher_assets_are_present_without_test_drivers(self):
        assets = list(bundle.resources())
        self.assertTrue(all(p.is_file() and "test" not in p.name for p in assets))
        self.assertTrue({"style.css", "porta.svg", "key.svg", "restore.js"} <= {p.name for p in assets})
        self.assertEqual({p.parent for p in assets}, {bundle.ROOT / "browser"})
        launcher.smoke()

    def test_freeze_includes_browser_resources_and_platform_icon(self):
        for system, suffix in (("win32", "ico"), ("darwin", "icns")):
            with self.subTest(system=system), patch.object(bundle.subprocess, "run") as invoke:
                bundle.freeze(self.root, system)
                command = invoke.call_args.args[0]
                icon = command[command.index("--icon") + 1]
                self.assertEqual(icon, bundle.ROOT / "native/assets" / f"porta.{suffix}")
                self.assertTrue(icon.is_file())
                data = [command[i + 1] for i, arg in enumerate(command) if arg == "--add-data"]
                self.assertCountEqual(data, [f"{path}:browser" for path in bundle.resources()])
