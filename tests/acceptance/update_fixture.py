"""Exercise the real loopback boundary, with no network or application install."""
import json
from pathlib import Path
import sys
from types import SimpleNamespace

root = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(root / "browser"), str(root / "native")]
import sidebar
import workspace
from updates import Updates, UpdateError


class Fixture:
    channel = "release"

    def __init__(self):
        self.checks = 0

    def check(self):
        self.checks += 1
        if self.checks == 1:
            raise UpdateError("テスト用の一時エラー")
        return SimpleNamespace(label="v1.2.3")

    def download(self, candidate):
        assert candidate.label == "v1.2.3"


if __name__ == "__main__":
    updates = Updates(Fixture())
    ident = sidebar.extension_id(Path(sys.argv[1]))
    with workspace.serve(shell=True, updates=updates, extension_id=ident) as host:
        print(json.dumps(dict(origin="http://" + host, updates=updates.config())), flush=True)
        sys.stdin.read()
