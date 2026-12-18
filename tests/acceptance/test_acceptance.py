"""The report should never promote controls or unfinished tests to native passes."""
from contextlib import redirect_stderr, redirect_stdout
import hashlib
from io import StringIO
import json
from pathlib import Path
import tempfile
import runpy
import sys
import unittest
from unittest.mock import patch
import zipfile

import run


class AcceptanceTests(unittest.TestCase):
    def setUp(self):
        self.source = run.CRITERIA.read_text(encoding="utf8")
        self.cases = run.scenarios(self.source)

    def test_scope(self):
        self.assertEqual(len(self.cases), 44)
        for keys, count in ((run.PROOFS, 31), (run.NATIVE, 7), (run.OPEN, 6)):
            with self.subTest(count=count):
                self.assertEqual(sum(c["suite"] in keys for c in self.cases), count)

    def test_broken_matrix(self):
        row = next(line for line in self.source.splitlines() if line.startswith("| AC03-05 "))
        for new in ("", row + "\n" + row, row.replace(" bar ", " sidebar "),
                    row.replace("P1", "P2"), row.replace("AC03-05", "AC03-99")):
            with self.subTest(new=new), self.assertRaises(ValueError):
                run.scenarios(self.source.replace(row, new))

    def test_incomplete_or_nonzero(self):
        with redirect_stderr(StringIO()):
            for key, proof in run.PROOFS.items():
                with self.subTest(suite=key):
                    self.assertEqual(run.verdict(key, 1, "\n".join(proof), 3)["status"], "FAIL")
                    self.assertEqual(run.verdict(key, 0, "\n".join(proof[:-1]), 3)["status"], "FAIL")

    def test_measurement_requires_zero_full_refreshes(self):
        sample = dict(queries=0, reads=0, rebuilds=0, lookups=120, medianMs=2, p95Ms=4, unwanted=99)
        def output_for(batch=None, payload=None):
            return "\n".join(p if p.startswith("PASS") else p + " " +
                             (payload if p == batch else json.dumps(sample)) for p in run.PROOFS["bar"])
        valid = run.verdict("bar", 0, output_for(), 1)
        self.assertEqual(valid["status"], "PASS")
        self.assertEqual(set(valid["metrics"]), set(run.BAR_BATCHES))
        for value in (None, True, -1, 120.1, 121):
            with self.subTest(lookups=value):
                bad = output_for("24 tab cycles", json.dumps(dict(sample, lookups=value)))
                self.assertEqual(run.verdict("bar", 0, bad, 1)["status"], "FAIL")
        for batch in run.BAR_BATCHES:
            self.assertNotIn("unwanted", valid["metrics"][batch])
            for payload in ("{}", "bad", *(json.dumps({**sample, k: v}) for k, v in
                                         (("queries", 1), ("reads", False), ("rebuilds", 1)))):
                with self.subTest(batch=batch, payload=payload):
                    self.assertEqual(run.verdict("bar", 0, output_for(batch, payload), 1)["status"], "FAIL")
            if batch != "24 title updates":
                for value in (None, True, -1, 1, float("nan"), float("inf")):
                    with self.subTest(batch=batch, p95=value):
                        bad = output_for(batch, json.dumps(dict(sample, p95Ms=value)))
                        self.assertEqual(run.verdict("bar", 0, bad, 1)["status"], "FAIL")

    def test_suite_profiles_are_disposable_on_success_and_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            marker = root / "keep"
            marker.touch()
            profiles = []

            def execute(command, timeout, env):
                home = Path(env["HOME"])
                self.assertEqual(env["HOME"], env["TMPDIR"])
                self.assertEqual(home.parent, root)
                self.assertNotIn(home, profiles)
                profiles.append(home)
                (home / "synthetic-profile").mkdir()
                if len(profiles) == 2:
                    raise OSError("fixture")
                return 0, "\n".join(run.PROOFS["home"]), 1

            with patch.object(run.subprocess, "check_output", return_value="Chrome " + run.PIN), \
                    patch.object(run, "execute", side_effect=execute), redirect_stdout(StringIO()), \
                    redirect_stderr(StringIO()):
                suites = run.linux_suites("chrome", None, root / "porta-acceptance-fixture")
                for status in ("PASS", "BLOCKED"):
                    self.assertEqual(next(suites)[1]["status"], status)
                    self.assertEqual(list(root.iterdir()), [marker])

    def test_native_stages(self):
        frame, core, worker = run.NATIVE.values()
        verified = "Verified 1Password CRX 8.12.50.20"
        for code, markers, expected in (
            (0, [frame, core, verified, worker], ["PASS"] * 3),
            (0, [frame, verified, core, worker], ["PASS", "PASS", "FAIL"]),
            (0, [frame, core, worker], ["PASS", "PASS", "FAIL"]),
            (0, [frame, core, verified, "NOT " + worker], ["PASS", "PASS", "FAIL"]),
            (1, [], ["BLOCKED"] * 3),
            (0, [], ["FAIL", "BLOCKED", "BLOCKED"]),
            (1, [frame], ["PASS", "FAIL", "BLOCKED"]),
            (1, [frame, core], ["PASS", "PASS", "FAIL"]),
            (1, [frame, core, worker], ["PASS", "PASS", "FAIL"]),
            (0, [frame, worker, core], ["PASS", "PASS", "FAIL"]),
        ):
            with self.subTest(markers=markers, code=code):
                actual = dict(run.native_results(code, "\n".join(markers), 2))
                self.assertEqual([v["status"] for v in actual.values()], expected)

    def test_native_timing_diagnostics_cannot_replace_or_leak_into_other_checks(self):
        lines = ["Porta UI 123456789abc PRIVATE", "Porta UI f00000000001",
                 "Porta startup cookies-ready 700 ms", "Porta startup step-layout 1000 ms",
                 "Porta startup step-layout 2000 ms", "Porta startup step-layout 34 ms PRIVATE",
                 "Porta startup other 9 ms"]
        for code, markers, retry, measured in ((0, [], False, False), (0, [*run.NATIVE.values()], False, True),
                                               (1, [run.NATIVE["frame"]], False, True),
                                               (0, [run.NATIVE["native-worker"]], True, False)):
            with self.subTest(code=code, retry=retry, markers=markers):
                output = "\n".join(markers + lines)
                stages = dict(run.native_results(code, output, 4, worker_only=retry))
                self.assertEqual(stages["frame"].get("startup_ms"),
                                 {"cookies-ready": 700, "step-layout": 1000} if measured else None)
                self.assertNotIn("PRIVATE", json.dumps(stages))
                self.assertEqual(stages["frame"].get("ui_id"), "f00000000001" if measured else None)
                self.assertNotIn("startup_ms", stages["native-worker"])

    def test_incremental_update_only_uses_the_current_test_phase(self):
        frame, core, worker = run.NATIVE.values()
        begin = 'Porta AC07 BEGIN'
        verified = 'Verified 1Password CRX 8.12.50.20'
        for code, lines, passed, blocked in (
            (1, [], 0, 7),
            (0, [frame, core, worker], 0, 5),
            (1, [begin, 'frame_test.py failed'], 0, 5),
            (1, [begin, frame, core, 'Unreviewed Web Store download'], 6, 1),
            (1, [begin, frame, core, worker], 6, 0),
            (0, [begin, frame, core, verified, begin, worker], 0, 5),
            (0, ["Porta engine rebuilt", "Porta startup step-layout 1 ms", begin,
                 "Porta engine reused", "Porta UI abc123000000", frame, "Porta startup step-layout 1234 ms",
                 core, verified, worker], 7, 0),
        ):
            with self.subTest(code=code, lines=lines), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(run, 'ROOT', Path(tmp)), patch.object(sys, 'platform', 'win32'), \
                    patch.object(sys, 'argv', ['run.py', '--native', '--update', '--open-on-success']), \
                    redirect_stdout(StringIO()) as console:
                # Exercise the real streaming subprocess boundary with a fake engine.
                folder = Path(tmp) / 'native'
                folder.mkdir()
                (folder / 'build.py').write_text(
                    "import sys, pathlib\n"
                    "if sys.argv[1:] == ['run']:\n"
                    "    assert pathlib.Path('out/acceptance-update/results.json').is_file()\n"
                    "    pathlib.Path('launched').touch()\n"
                    "    sys.exit(0)\n"
                    "assert sys.argv[1:] == ['update']\n"
                    "print('PRIVATE_BUILD_OUTPUT')\n"
                    f"for line in {lines!r}: print(line)\nraise SystemExit({code})\n", encoding='utf8')
                self.assertEqual(run.main(), 0 if passed == 7 else 1)
                self.assertEqual((Path(tmp) / 'launched').exists(), passed == 7)
                self.assertIn('PRIVATE_BUILD_OUTPUT', console.getvalue())
                out = Path(tmp) / 'out/acceptance-update'
                report = (out / 'results.json').read_text(encoding='utf8')
                html = (out / 'index.html').read_text(encoding='utf8')
                self.assertNotIn('PRIVATE_BUILD_OUTPUT', report + html)
                self.assertIn(f'対象 7 件中 {passed} 件合格', html)
                if passed == 7:
                    self.assertIn('Chromium 本体を再利用', html)
                    self.assertIn('UI ID abc123000000', html)
                    self.assertIn('"reused"', report)
                    self.assertIn('保存済みセッション 2 行の検出', html)
                    self.assertIn('1,234 ms', html)
                result = json.loads(report)
                self.assertTrue(result['update'])
                self.assertEqual(result['counts'].get('PASS', 0), passed)
                self.assertEqual(result['counts']['BLOCKED'], 31 + blocked)
                self.assertEqual(result['suites']['frame']['test'], 'native/build.py update')
                self.assertFalse((Path(tmp) / 'out/acceptance').exists())

    def test_engine_diagnostics_cannot_prove_a_pass(self):
        for output, mode in (("Porta engine rebuilt", "rebuilt"), ("Porta engine reused", "reused"),
                             ("Porta engine reused PRIVATE", None),
                             ("Porta engine rebuilt\nPorta engine reused", None)):
            with self.subTest(output=output):
                frame = dict(run.native_results(1, output, 3, update=True))['frame']
                self.assertEqual(frame.get('engine'), mode)
                self.assertEqual(frame['status'], 'BLOCKED')
                self.assertNotIn("PRIVATE", str(frame))

    def test_update_never_counts_worker_only_or_control_runs(self):
        for flags in (['--native', '--worker-only'], ['--stock', 'chrome'], ['--check']):
            with self.subTest(flags=flags), patch.object(sys, 'argv', ['run.py', '--update', *flags]), \
                    redirect_stderr(StringIO()), self.assertRaises(SystemExit) as error:
                run.main()
            self.assertEqual(error.exception.code, 2)

    def test_open_requires_update(self):
        with patch.object(sys, 'argv', ['run.py', '--native', '--open-on-success']), \
                redirect_stderr(StringIO()), self.assertRaises(SystemExit) as error:
            run.main()
        self.assertEqual(error.exception.code, 2)

    def test_native_local_crx_reaches_only_the_tests_and_never_the_reports(self):
        frame, core, worker = run.NATIVE.values()
        path = Path("PRIVATE 資料.crx")
        for flags, command in (([], ["test"]), (["--worker-only"], ["test", "--worker-only"]),
                               (["--update", "--open-on-success"], ["update"])):
            with self.subTest(flags=flags), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(run, "ROOT", Path(tmp)), patch.object(sys, "platform", "darwin"), \
                    patch.object(sys, "argv", ["run.py", "--native", *flags, "--crx", str(path)]), \
                    redirect_stdout(StringIO()):
                folder = Path(tmp) / "native"
                folder.mkdir()
                lines = ["Porta AC07 BEGIN", frame, core] if "--worker-only" not in flags else []
                lines += ["Verified 1Password CRX 8.12.50.20", worker]
                expected = [*command, "--crx", str(path.resolve())]
                (folder / "build.py").write_text(
                    "import sys\n"
                    "if sys.argv[1] == 'run':\n"
                    "    assert sys.argv[1:] == ['run']\n"
                    "    sys.exit(0)\n"
                    f"assert sys.argv[1:] == {expected!r}\n"
                    f"for line in {lines!r}: print(line)\n", encoding="utf8")
                self.assertEqual(run.main(), 0)
                files = list((Path(tmp) / "out").glob("acceptance*/*"))
                self.assertEqual({p.name for p in files}, {"results.json", "index.html"})
                for report in files:
                    data = report.read_text(encoding="utf8")
                    self.assertNotIn("PRIVATE", data)
                    self.assertIn("8.12.50.20", data)

    def test_worker_retry_never_counts_the_other_six_as_passed(self):
        marker = run.NATIVE["native-worker"]
        verified = "Verified 1Password CRX 8.12.50.20"
        for code, output, status in (
            (1, "Unreviewed Web Store download. Stopping before extraction.", "BLOCKED"),
            (0, "Verified 1Password CRX 8.12.50.20", "FAIL"),
            (1, marker, "FAIL"),
            (0, marker, "FAIL"),
            (0, marker + "\n" + verified, "FAIL"),
            (0, verified + "\n" + verified + "\n" + marker, "FAIL"),
            (0, "Verified 1Password CRX 99.99.99\n" + marker, "FAIL"),
            (0, verified + " PRIVATE\n" + marker, "FAIL"),
            (0, verified + "\n" + marker, "PASS"),
        ):
            with self.subTest(output=output):
                results = dict(run.native_results(code, output, 12, worker_only=True))
                self.assertEqual([v["status"] for v in results.values()], ["BLOCKED", "BLOCKED", status])
                if status == "PASS":
                    self.assertIn("8.12.50.20", results["native-worker"]["note"])

    def test_reject_unknown_crx_before_extraction(self):
        verifier = runpy.run_path(str(run.ROOT / "tests/extension/run.py"))
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            crx = root / "extension.crx"
            crx.write_bytes(b"unverified")
            with self.assertRaisesRegex(RuntimeError, "Unreviewed Web Store download"):
                verifier["unpack_verified"](crx, root)
            self.assertFalse((root / "unpacked").exists())

    def test_package_size_and_manifest_checked_before_extraction(self):
        verifier = runpy.run_path(str(run.ROOT / "tests/extension/run.py"))
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "test.crx"
            with zipfile.ZipFile(path, "w") as package:
                package.writestr("manifest.json", json.dumps({"version": "1.0"}))
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            with patch.dict(verifier["REVIEWED_CRXS"], {digest: "2.0"}), self.assertRaisesRegex(RuntimeError, "manifest"):
                verifier["unpack_verified"](path, root)
            with path.open("wb") as file:
                file.truncate(verifier["MAX_BYTES"] + 1)
            with self.assertRaisesRegex(RuntimeError, "size limit"):
                verifier["unpack_verified"](path, root)
            self.assertFalse((root / "unpacked").exists())

    def test_report_excludes_browser_output_and_escapes_labels(self):
        marker = "SYNTHETIC_RAW_BROWSER_OUTPUT"
        suites = {k: run.result("BLOCKED", "未実行") for k in (*run.NATIVE, *run.PROOFS)}
        suites.update({k: run.result(*v) for k, v in run.OPEN.items()})
        suites["home"] = run.verdict("home", 0, marker + "\n" + "\n".join(run.PROOFS["home"]), 1)
        self.cases[0]["label"] = "<script>example</script>"
        data = dict(started="2026-12-17T00:00:00", host="Linux", version=run.PIN,
                    target="stock", suites=suites, cases=self.cases)
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            run.write_report(folder, data)
            html = (folder / "index.html").read_text(encoding="utf8")
            raw = (folder / "results.json").read_text(encoding="utf8")
        self.assertNotIn(marker, html + raw)
        self.assertNotIn("<script>example", html)
        self.assertIn("&lt;script&gt;example", html)
        report = json.loads(raw)
        self.assertEqual(report["counts"], dict(PASS=5, BLOCKED=33, MANUAL=5, GAP=1))
        self.assertEqual([c["status"] for c in report["cases"] if c["id"].startswith("AC07")],
                         ["BLOCKED"] * 7)


if __name__ == "__main__":
    unittest.main()
