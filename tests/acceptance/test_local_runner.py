from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
import runpy
import sys
import unittest


class LocalRunnerTest(unittest.TestCase):
    def test_early_failure_is_not_masked_by_later_success(self):
        run = runpy.run_path(str(Path(__file__).resolve().parents[2] / "tools/check_local.py"))["run"]
        for code in (0, 1, 17):
            with self.subTest(code=code), redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
                result = run({"first": [sys.executable, "-c", f"raise SystemExit({code})"],
                              "last": [sys.executable, "-c", "pass"]})
                self.assertIn("Running last", out.getvalue())
                self.assertEqual(result, int(bool(code)))
                self.assertEqual("Failed suites first" in err.getvalue(), bool(code))
