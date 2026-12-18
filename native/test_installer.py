"""Exercise packaging boundaries without a user's build or desktop profile."""
import hashlib
from pathlib import Path
import os
import plistlib
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

import build
import bundle
import installer
import launcher
import sources


class InstallerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="Porta 導入 ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def test_icon_sizes(self):
        ico = (installer.HERE / "assets/porta.ico").read_bytes()
        reserved, kind, count = struct.unpack_from("<HHH", ico)
        self.assertEqual((reserved, kind), (0, 1))
        sizes = set()
        for i in range(count):
            width, height, size, offset = struct.unpack_from("<BB6xII", ico, 6 + 16*i)
            self.assertEqual(width, height)
            self.assertLessEqual(offset + size, len(ico))
            sizes.add(width or 256)
        self.assertTrue({16, 20, 24, 32, 40, 48, 64, 128, 256} <= sizes)
        icns = (installer.HERE / "assets/porta.icns").read_bytes()
        self.assertEqual(struct.unpack_from(">4sI", icns), (b"icns", len(icns)))
        cursor, entries = 8, {}
        while cursor < len(icns):
            tag, size = struct.unpack_from(">4sI", icns, cursor)
            self.assertGreater(size, 32)
            self.assertEqual(icns[cursor+8:cursor+12], b"\x89PNG")
            entries[tag] = struct.unpack_from(">II", icns, cursor+24)
            cursor += size
        self.assertEqual(cursor, len(icns))
        self.assertEqual(entries[b"ic10"], (1024, 1024))
        self.assertTrue({(n, n) for n in (16, 32, 64, 128, 256, 512)} <= set(entries.values()))

    def test_icon_inputs_are_platform_specific_and_protect_unknown_files(self):
        for system, suffix in (("win32", ".ico"), ("darwin", ".icns")):
            with self.subTest(system=system):
                icons = sources.icons(sources.series(system))
                self.assertEqual(len(icons), 1)
                name, asset = next(iter(icons.items()))
                self.assertTrue(name.endswith(suffix))
                clean, src = self.root / "clean", self.root / "src"
                for root in (clean, src):
                    (root / name).parent.mkdir(parents=True, exist_ok=True)
                (clean / name).write_bytes(asset.read_bytes())
                self.assertEqual(sources.install(src, clean, {name: None}), 1)
                self.assertEqual(sources.install(src, clean, {name: None}), 0)
                (src / name).write_bytes(b"user")
                with self.assertRaises(RuntimeError):
                    sources.install(src, clean, {name: None})
                self.assertEqual((src / name).read_bytes(), b"user")

    def test_windows_icon_required_in_launcher_and_both_engine_files(self):
        exe = self.root / "Porta.exe"
        engine = launcher.packaged(exe, "win32")
        dll = engine.parent / build.VERSION / "chrome.dll"
        dll.parent.mkdir(parents=True)
        for path in (exe, engine, dll):
            shutil.copyfile(installer.HERE / "assets/porta.ico", path)
        installer.verify_icons(exe, "win32")
        for path in (exe, engine, dll):
            with self.subTest(name=path):
                path.write_bytes(b"old icon")
                with self.assertRaisesRegex(RuntimeError, path.name):
                    installer.verify_icons(exe, "win32")
                shutil.copyfile(installer.HERE / "assets/porta.ico", path)

    def test_only_engine_gets_chromium_install_capabilities(self):
        exe = self.root / "Porta.exe"
        engine = self.root / "engine"
        engine.mkdir()
        (engine / "chrome.exe").touch()
        # Windows capability SIDs derive from the uppercase UTF-16 name.
        expected = [self.root / "System32/icacls.exe", engine]
        for name in ("chromeInstallFiles", "lpacChromeInstallFiles"):
            digest = hashlib.sha256(name.upper().encode("utf-16-le")).digest()
            suffix = "-".join(map(str, struct.unpack("<8I", digest)))
            expected += ["/grant", f"*S-1-15-3-1024-{suffix}:(OI)(CI)(RX)"]
        with patch.dict(os.environ, SystemRoot=str(self.root)), patch.object(subprocess, "run") as run:
            run.return_value.returncode = 0
            launcher.prepare_windows_engine(exe)
            self.assertEqual(run.call_args.args[0], [*expected, "/q"])
            self.assertEqual(run.call_args.kwargs["stdout"], subprocess.DEVNULL)
            run.return_value.returncode = 5
            with self.assertRaisesRegex(RuntimeError, "icacls 5"):
                launcher.prepare_windows_engine(exe)

    @unittest.skipIf(sys.platform == "win32", "Creating symlinks may require elevation")
    def test_engine_access_refuses_missing_or_redirected_runtime(self):
        profile = self.root / "profile"
        profile.mkdir()
        (profile / "chrome.exe").touch()
        with patch.object(subprocess, "run") as run:
            for kind in ("missing", "redirected"):
                if kind == "redirected":
                    (self.root / "engine").symlink_to(profile, target_is_directory=True)
                with self.subTest(kind=kind), self.assertRaisesRegex(RuntimeError, "engine"):
                    launcher.prepare_windows_engine(self.root / "Porta.exe")
            run.assert_not_called()

    def test_windows_setup_prepares_new_payload_before_swap_without_opening_profile(self):
        script = (installer.HERE / "setup.nsi").read_text(encoding="utf8")
        prepare = script.index('ExecWait \'"$Pending\\Porta.exe" --prepare-install\' $0')
        swap = script.index('Rename "$INSTDIR" "$Previous"')
        self.assertLess(script.index('File /r "dist\\Porta\\*"'), prepare)
        self.assertIn("IfErrors fail\n  StrCmp $0 0 0 fail", script[prepare:swap])
        exe = self.root / "Porta.exe"
        with patch.object(launcher, "host", return_value="win32"), patch("ctypes.windll", create=True), \
                patch.object(sys, "executable", str(exe)), patch.object(sys, "argv", [str(exe), "--prepare-install"]), \
                patch.object(launcher, "prepare_windows_engine") as access, patch.object(launcher, "smoke") as smoke, \
                patch.object(launcher, "profile_dir") as profile, patch.object(launcher, "start") as start:
            launcher.main()
            access.assert_called_once_with(exe)
            smoke.assert_called_once_with()
            access.side_effect = RuntimeError("icacls 5")
            with self.assertRaises(SystemExit) as stopped:
                launcher.main()
            self.assertEqual(stopped.exception.code, 1)
            smoke.assert_called_once_with()
            profile.assert_not_called()
            start.assert_not_called()

    def test_only_development_zip_reapplies_access_on_launch(self):
        def freeze(stage, *args):
            app = stage / "dist/Porta"
            app.mkdir(parents=True)
            (app / "Porta.exe").touch()
            (stage / "Chrome-bin").mkdir()
            (stage / "Chrome-bin/chrome.exe").touch()
            return app, app / "Porta.exe"

        with patch.object(bundle, "freeze", side_effect=freeze), patch.object(subprocess, "run"), \
                patch.object(installer, "verify_icons"), patch.object(bundle, "smoke"), \
                patch.object(launcher, "prepare_windows_engine") as access:
            bundle.package(self.root, "win32", "Windows-x64", lambda *args: None)
            access.assert_called_once()
        with zipfile.ZipFile(self.root / "Porta-Native-Windows-x64.zip") as archive:
            archive.extractall(self.root)
        exe = self.root / "Porta/Porta.exe"
        with patch.object(launcher, "host", return_value="win32"), patch("ctypes.windll", create=True), \
                patch.object(sys, "executable", str(exe)), patch.object(sys, "argv", [str(exe)]), \
                patch.object(launcher, "prepare_windows_engine") as access, \
                patch.object(launcher, "profile_dir", return_value=self.root / "profile"), \
                patch.object(launcher, "start", return_value=None) as start:
            launcher.main()
            access.assert_called_once_with(exe)
            (exe.parent / ".porta-portable").unlink()
            launcher.main()
            access.assert_called_once()
            self.assertEqual(start.call_count, 2)

    def test_mac_rejects_old_icon_or_asset_catalog_override(self):
        exe = self.root / "Porta.app/Contents/MacOS/Porta"
        engine = launcher.packaged(exe, "darwin")
        info = {"CFBundleIconFile": "app.icns"}
        for program in (exe, engine):
            contents = program.parents[1]
            (contents / "Resources").mkdir(parents=True)
            shutil.copyfile(installer.HERE / "assets/porta.icns", contents / "Resources/app.icns")
            (contents / "Info.plist").write_bytes(plistlib.dumps(info))
        installer.verify_icons(exe, "darwin")
        plist = engine.parents[1] / "Info.plist"
        plist.write_bytes(plistlib.dumps({**info, "CFBundleIconName": "AppIcon"}))
        with self.assertRaises(RuntimeError):
            installer.verify_icons(exe, "darwin")
        plist.write_bytes(plistlib.dumps(info))
        (exe.parents[1] / "Resources/app.icns").write_bytes(b"stale")
        with self.assertRaises(RuntimeError):
            installer.verify_icons(exe, "darwin")

    def test_installer_never_initializes_a_new_chromium_checkout(self):
        with patch.object(build.launcher, "host", return_value="win32"), \
                patch.object(build, "location", return_value=self.root), \
                patch.object(sys, "argv", ["build.py", "installer", "--open-installer"]), \
                patch.object(build, "compile_browser") as compile_browser, patch.object(bundle, "package") as package:
            with self.assertRaisesRegex(RuntimeError, "既存のビルド"):
                build.main()
            compile_browser.assert_not_called()
            package.assert_not_called()

    def test_only_open_a_newly_built_installer_when_requested(self):
        for system in build.TARGET:
            for should_open in (True, False):
                args = ["build.py", "installer", "--crx", "checked.crx"]
                if should_open:
                    args.append("--open-installer")
                with self.subTest(system=system, show=should_open), patch.object(sys, "argv", args), \
                        patch.object(launcher, "host", return_value=system), \
                        patch.object(build, "location", return_value=self.root), \
                        patch.object(build, "owned", return_value=True), patch.object(build, "prepare_update"), \
                        patch.object(build, "can_reuse", return_value=True), patch.object(build, "rebuild") as rebuild, \
                        patch.object(build.node_tools, "use"), patch.object(subprocess, "run") as run, \
                        patch.object(os, "startfile", create=True) as start, \
                        patch.object(bundle, "package", return_value=self.root / "result") as package:
                    build.main()
                    rebuild.assert_not_called()
                    self.assertTrue(package.call_args.kwargs["setup"])
                    self.assertEqual(package.call_args.args[3].keywords["crx"], Path("checked.crx"))
                    self.assertEqual(start.call_count, int(system == "win32" and should_open))
                    self.assertEqual(run.call_count, int(system == "darwin" and should_open))
                    if run.called:
                        self.assertEqual(run.call_args.args[0], ["open", self.root / "result"])

    def test_failures_leave_previous_installer_intact(self):
        previous = self.root / "Porta-Setup-Windows-x64.exe"
        previous.write_bytes(b"previous")

        def freeze(stage, *args):
            app = stage / "dist/Porta"
            app.mkdir(parents=True)
            (stage / "Chrome-bin").mkdir()
            return app, app / "Porta.exe"

        stages = ["icons", "smoke", "access", "check", "create"]
        for step in stages:
            calls = []

            def gate(name):
                def call(*args):
                    calls.append(name)
                    if step == name:
                        raise RuntimeError(step)
                return call

            with self.subTest(step=step), patch.object(installer, "packaging_python"), \
                    patch.object(bundle, "freeze", side_effect=freeze), patch.object(subprocess, "run"), \
                    patch.object(installer, "verify_icons", side_effect=gate("icons")), \
                    patch.object(bundle, "smoke", side_effect=gate("smoke")), \
                    patch.object(launcher, "prepare_windows_engine", side_effect=gate("access")), \
                    patch.object(installer, "create", side_effect=gate("create")) as create:
                with self.assertRaisesRegex(RuntimeError, step):
                    bundle.package(self.root, "win32", "Windows-x64", gate("check"), setup=True)
                self.assertEqual(calls, stages[:stages.index(step) + 1])
                self.assertEqual(create.call_count, int(step == "create"))
                self.assertEqual(list(self.root.iterdir()), [previous])
                self.assertEqual(previous.read_bytes(), b"previous")

    def test_temporary_packaging_environment_only_when_needed(self):
        for system, python in (("win32", "Scripts/python.exe"), ("darwin", "bin/python3")):
            for found in (True, False):
                with self.subTest(system=system, existing=found), patch.object(subprocess, "run") as run, \
                        patch("importlib.util.find_spec", return_value=True if found else None):
                    selected = installer.packaging_python(self.root, system)
                    if found:
                        run.assert_not_called()
                        self.assertEqual(selected, Path(sys.executable))
                    else:
                        self.assertEqual(selected, self.root / "packaging" / python)
                        self.assertEqual(run.call_args_list[0].args[0][1:3], ["-m", "venv"])
                        self.assertEqual(run.call_args.args[0][0], selected)
                        self.assertTrue(run.call_args.kwargs["check"])

    def test_uninstaller_deletes_only_known_paths_and_rejects_wildcards(self):
        folder = self.root / "engine/日本語"
        folder.mkdir(parents=True)
        (folder / "chrome.dll").touch()
        self.assertEqual(installer.removal_list(self.root).splitlines(), [
            r'Delete "$INSTDIR\engine\日本語\chrome.dll"', r'RMDir "$INSTDIR\engine\日本語"',
            r'RMDir "$INSTDIR\engine"'])
        (folder / "$TEMP").touch()
        with self.assertRaises(ValueError):
            installer.removal_list(self.root)

    def test_nsis_download_must_be_verified_before_compilation(self):
        with patch("run.download", side_effect=RuntimeError("Unexpected download")) as get, \
                patch.object(subprocess, "run") as run, self.assertRaises(RuntimeError):
            installer.windows(self.root, self.root / "dist/Porta")
        get.assert_called_once_with(installer.NSIS_URL, self.root / "nsis.zip", installer.NSIS_SHA256)
        run.assert_not_called()

    @unittest.skipIf(sys.platform == "win32", "Mac disk image uses a symlink")
    def test_dmg_contains_only_the_app_and_install_target(self):
        app = self.root / "dist/Porta.app"
        app.mkdir(parents=True)
        (app.parent / "not-shipped").touch()
        with patch.object(subprocess, "run") as run:
            result = installer.mac(self.root, app)
            self.assertEqual({p.name for p in (self.root / "image").iterdir()}, {"Porta.app", "Applications"})
            self.assertEqual((self.root / "image/Applications").readlink(), Path("/Applications"))
            self.assertEqual(run.call_args.args[0], ["hdiutil", "verify", result])
            self.assertTrue(run.call_args.kwargs["check"])
