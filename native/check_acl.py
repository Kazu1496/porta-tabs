"""Exercise the pinned set_lpac_acls code with a simulated Windows tool."""
import logging
from pathlib import Path
import runpy
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import patch


def check(path):
    # Only called on the verified source in the temporary patch check.
    with patch.dict(sys.modules, {"test_env": SimpleNamespace(), "xvfb": SimpleNamespace()}):
        common = runpy.run_path(str(path))
    read = ["icacls", "directory"]
    grant = [*read, "/grant", "*S-1-15-2-2:(OI)(CI)(RX)"]
    check_output = subprocess.check_output
    for acl in [*common["CORRECT_ACL_VARIANTS"], ""]:
        for encoding in ("cp932", "utf-8"):
            # Match the reported CP932 failure at offset 732 (0x8c).
            output = acl.encode("ascii").ljust(732) + "結果".encode(encoding)
            calls = []

            def tool(cmd, **kwargs):
                calls.append(cmd)
                if cmd == read:
                    # Preserve the actual subprocess decoding semantics.
                    return check_output([sys.executable, "-c",
                                         f"import sys; sys.stdout.buffer.write({output!r})"], **kwargs)
                if cmd != grant:
                    raise AssertionError(f"Unexpected ACL operation {cmd}")
                return b""

            with patch.object(subprocess, "check_output", side_effect=tool):
                common["set_lpac_acls"]("directory")
            if calls != ([read] if acl else [read, grant]):
                raise AssertionError(f"Unexpected ACL calls {calls}")

    for failed in (read, grant):
        error = subprocess.CalledProcessError(5, failed)
        with patch.object(logging, "error"), patch.object(subprocess, "check_output",
                side_effect=[error] if failed == read else [b"", error]):
            try:
                common["set_lpac_acls"]("directory")
            except SystemExit as exc:
                if exc.code == 5:
                    continue
                raise
            raise AssertionError("A failed icacls operation must still fail the build")
    print("PASS Windows ACL check with CP932 and UTF-8, inherited/explicit rights and tool failures")


if __name__ == "__main__":
    with patch.object(sys, "getwindowsversion", return_value=SimpleNamespace(build=26300), create=True):
        check(Path(sys.argv[1]))
