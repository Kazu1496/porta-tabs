import importlib.util
from pathlib import Path
import tempfile
from unittest.mock import patch

def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).resolve().parents[1] / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

audit = load('Porta-local-audit')
check = load('Porta-local-check')
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    assert 'not a Porta checkout' in check.check_repo(root)
    for filename, content in [('compose.yaml',''), ('package.json','{"name":"porta-tabs"}')]:
        (root/filename).write_text(content)
    assert 'not a Porta checkout' in check.check_repo(root)
    for name in ('Porta.cmd', 'Porta-Build.cmd', 'portabuild.cmd'):
        (root/name).touch()
        assert 'existence checks only' in check.check_repo(root)
        (root/name).unlink()
    with patch.object(Path, 'read_text', return_value='1 0 0:1 / / rw - ext4 /dev/root rw\n2 1 0:2 / /mnt/c rw - 9p drvfs rw\n'):
        try:
            audit.native_filesystem(Path('/mnt/c/porta-tabs'))
            raise AssertionError('Windows mount must be refused')
        except ValueError:
            pass
    with patch.object(Path, 'read_text', return_value=f'1 0 0:1 / / rw - ext4 /dev/root rw\n2 1 0:2 / {root}/node_modules/child rw - ext4 /dev/other rw\n'):
        try:
            audit.native_filesystem(root)
            raise AssertionError('Nested mount must be refused')
        except ValueError:
            pass
print('PASS: repo identification, existence-only check, Windows mount refusal, nested mount refusal')
