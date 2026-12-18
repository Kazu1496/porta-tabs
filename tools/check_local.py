"""Run the Linux unit suites independently and retain every failure."""
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PYTHON = [sys.executable, "-B"]
SUITES = {
    **{path: [*PYTHON, "-m", "unittest", "discover", "-s", path, "-b"]
       for path in ("tests/partitions", "browser", "native", "tests/acceptance")},
    "cleanup audit": [*PYTHON, "tools/local-cleanup/tests/test_audit.py"],
    "cleanup check": [*PYTHON, "tools/local-cleanup/tests/test_check.py"],
    "browser-js": ["npm", "run", "test:unit"],
    "passkeys": ["npm", "test", "--prefix", "tests/passkey-lab"],
}


def run(suites):
    failed = []
    for name, command in suites.items():
        print(f"Running {name}", flush=True)
        try:
            subprocess.run(command, cwd=ROOT, check=True)
        except (subprocess.CalledProcessError, OSError) as error:
            print(f"FAIL {name} ({error})", file=sys.stderr, flush=True)
            failed.append(name)
    if failed:
        print("Failed suites", ", ".join(failed), file=sys.stderr)
        return 1
    print(f"PASS {len(suites)} local suites")
    return 0


if __name__ == "__main__":
    sys.exit(run(SUITES))
