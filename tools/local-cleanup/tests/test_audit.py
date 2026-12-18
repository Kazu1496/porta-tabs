import json
from pathlib import Path
import subprocess
import sys
import tempfile

SCRIPT = Path(__file__).resolve().parents[1] / 'Porta-local-audit.py'

def run(*args, ok=True):
    result = subprocess.run([sys.executable, '-B', SCRIPT, *map(str,args)], capture_output=True, text=True)
    assert (result.returncode == 0) == ok, result.stdout + result.stderr
    return result

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp) / 'repo'
    root.mkdir()
    (root/'package.json').write_text('{"name":"porta-tabs"}')
    (root/'package-lock.json').write_text('{}')
    modules = root/'node_modules'
    modules.mkdir()
    (modules/'fixture').write_text('dependency')
    # The previous checkout's extension modules have no current lockfile.
    # Leave them untouched and keep format 1 backup slot numbers stable.
    old = root/'tests/extension/node_modules'
    old.mkdir(parents=True)
    (old/'keep').write_text('previous')
    kit = root/'tests/passkey-lab/node_modules'
    kit.mkdir(parents=True)
    (kit.parent/'package-lock.json').write_text('{}')
    (kit/'fixture').write_text('passkeys')
    outside = Path(tmp)/'outside'
    outside.mkdir()
    (outside/'keep').write_text('never delete')
    (modules/'linked').symlink_to(outside, target_is_directory=True)
    run('--repo', root)
    assert (modules/'fixture').read_text() == 'dependency'
    assert not list(root.glob('.porta-deps-retired-*'))
    run('--repo', root, '--stage')
    retired, = root.glob('.porta-deps-retired-*')
    assert not modules.exists()
    assert (old/'keep').read_text() == 'previous'
    assert (retired/'2/fixture').read_text() == 'passkeys'
    assert not (retired/'1').exists()
    run('--purge', retired, ok=False)
    # Restore a backup produced before the third-party extension lab retired.
    old.rename(retired/'1')
    manifest = retired/'manifest.json'
    data = json.loads(manifest.read_text())
    data['entries'].insert(1, old.relative_to(root).as_posix())
    manifest.write_text(json.dumps(data), encoding='utf-8')
    run('--restore', retired)
    assert (old/'keep').read_text() == 'previous'
    assert (kit/'fixture').read_text() == 'passkeys'
    assert (modules/'fixture').read_text() == 'dependency'
    run('--repo', root, '--stage')
    retired, = root.glob('.porta-deps-retired-*')
    modules.mkdir()
    run('--restore', retired, ok=False)
    modules.rmdir()
    run('--purge', retired, '--confirm-retired-only')
    assert (old/'keep').read_text() == 'previous'
    assert (outside/'keep').read_text() == 'never delete'
    modules.symlink_to(outside, target_is_directory=True)
    run('--repo', root, '--stage', ok=False)
    linked = Path(tmp)/'linked-root'
    linked.symlink_to(root, target_is_directory=True)
    run('--repo', linked, ok=False)
    protected = Path(tmp)/'porta-chromium'/'lab'
    protected.mkdir(parents=True)
    run('--repo', protected, '--stage', ok=False)
    forged = root / ('.porta-deps-retired-' + '0'*32)
    forged.mkdir()
    (forged/'manifest.json').write_text(json.dumps({'format':1,'repo':str(root),'entries':['../outside']}))
    run('--purge', forged, '--confirm-retired-only', ok=False)
print('PASS: dry-run, stage, restore, purge guard, overwrite guard, external symlink preservation, target/root symlink refusal, Chromium protection, forged manifest refusal.')
