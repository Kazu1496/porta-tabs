"""Package the original Porta sidebar for a single local Chromium launch."""
import hashlib
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
APP = ROOT.parent / 'app'
ASSETS = {
    'style.css': APP / 'style.css',
    'home.css': ROOT / 'home.css',
    'strip.js': ROOT / 'strip.js',
    'porta.svg': APP / 'icons/porta.svg',
    'key.svg': APP / 'icons/key.svg',
}


def template(name, temporary):
    html = (ROOT / name).read_text(encoding='utf-8')
    strip = (ROOT / 'strip.html').read_text(encoding='utf-8')
    return html.replace('@strip@', strip).replace('@temporary@', 'yes' if temporary else 'no')


def extension_id(folder):
    # Chromium crx_file::id_util::GenerateIdForPath, for the Linux/WSL build.
    digest = hashlib.sha256(os.fsencode(folder.resolve())).hexdigest()[:32]
    return digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def prepare(profile, host, temporary):
    # Keep a stable path for the extension ID and saved bookmarks. The build
    # lock in build_local.py excludes simultaneous launches of this profile.
    folder = profile.parent / 'porta-sidebar'
    folder.mkdir(mode=0o700, exist_ok=True)
    if folder.is_symlink() or ',' in str(folder):
        raise RuntimeError('サイドバーの保存先を確認してください。')
    origin = 'http://' + host
    manifest = {
        'manifest_version': 3, 'name': 'Porta', 'version': '1.0',
        'permissions': ['sidePanel', 'storage', 'tabs', 'favicon'],
        'side_panel': {'default_path': 'panel.html'},
        'action': {'default_title': 'Porta のサイドバーを表示'},
        'background': {'service_worker': 'worker.js'},
        'content_scripts': [{
            'matches': ['http://localhost/a', 'http://localhost/b'],
            'include_globs': [origin + '/a', origin + '/b'],
            'js': ['config.js', 'strip.js'], 'run_at': 'document_end',
        }],
    }
    files = {name: path.read_bytes() for name, path in ASSETS.items()}
    files['config.js'] = ('const config = ' + json.dumps({'origin': origin}) + ';').encode()
    files['sessions.js'] = (ROOT / 'sessions.js').read_bytes()
    files['worker.js'] = (ROOT / 'worker.js').read_bytes()
    files['panel.html'] = template('panel.html', temporary).encode()
    files['manifest.json'] = json.dumps(manifest).encode()
    for name, data in files.items():
        target = folder / name
        if target.is_symlink():
            raise RuntimeError('サイドバーの保存先を確認してください。')
        target.write_bytes(data)
    # Don't rewrite a user's existing Chromium preferences.
    if not profile.exists():
        default = profile / 'Default'
        default.mkdir(mode=0o700, parents=True)
        with (default / 'Preferences').open('x', encoding='utf-8') as output:
            json.dump({'side_panel': {'is_right_aligned': False}}, output)
    return folder
