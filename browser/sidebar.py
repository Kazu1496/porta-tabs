"""Package the original Porta sidebar for a single local Chromium launch."""
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(sys._MEIPASS) / 'browser' if getattr(sys, 'frozen', False) else Path(__file__).resolve().parent
ASSETS = {
    'style.css': ROOT / 'style.css',
    'home.css': ROOT / 'home.css',
    'compact.css': ROOT / 'compact.css',
    'compact.js': ROOT / 'compact.js',
    'strip.js': ROOT / 'strip.js',
    'porta.svg': ROOT / 'porta.svg',
    'key.svg': ROOT / 'key.svg',
}
SLOTS = {"a": "個人用", "b": "仕事用"}


def template(name, temporary, *, shell=False):
    html = (ROOT / name).read_text(encoding='utf-8')
    if name == 'home.html':
        legacy = '' if shell else (ROOT / 'legacy.html').read_text(encoding='utf-8')
        html = (html.replace('@legacy@', legacy)
                .replace('@frame@', ' external framed' if shell else '')
                .replace('@initial-title@', 'Porta' if shell else '@label@ — Porta'))
    strip = (ROOT / 'strip.html').read_text(encoding='utf-8') if '@strip@' in html else ''
    return html.replace('@strip@', strip).replace('@temporary@', 'yes' if temporary else 'no')


def extension_id(folder):
    return path_id(str(folder.resolve()), sys.platform)


def ui_id(files):
    # Only the shipped sidebar and tab strip. Do not include the profile
    # path, launch port, platform, or the synthetic test drivers.
    digest = hashlib.sha256()
    for name, data in sorted(files.items()):
        digest.update(name.encode() + b'\0')
        digest.update(hashlib.sha256(data.replace(b'\r\n', b'\n')).digest())
    return digest.hexdigest()[:12]


def path_id(path, platform):
    # crx_file::id_util::GenerateIdForPath hashes the native FilePath bytes.
    if platform == "win32" and len(path) >= 2 and path[1] == ":" and "a" <= path[0] <= "z":
        path = path[0].upper() + path[1:]
    data = path.encode("utf-16-le" if platform == "win32" else "utf-8", errors="surrogateescape")
    digest = hashlib.sha256(data).hexdigest()[:32]
    return digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def prepare(profile, host, temporary, *, shell=False, updates=None):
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
    config = {'origin': origin}
    if shell:
        # BrowserView already hosts panel.html. No second action panel or
        # injected home controls, even on a reused profile with a new port.
        manifest['version'] = '1.1'
        del manifest['content_scripts'], manifest['action']
        config['homeTitles'] = {slot: label + ' — Porta' for slot, label in SLOTS.items()}
    files = {name: path.read_bytes() for name, path in ASSETS.items()}
    for script in ('sections.js', 'section-editor.js', 'sessions.js', 'restore.js', 'tabbar.html', 'tabbar.css', 'tabbar.js'):
        files[script] = (ROOT / script).read_bytes()
    files['worker.js'] = (ROOT / 'worker.js').read_bytes()
    files['panel.html'] = template('panel.html', temporary).encode()
    files['manifest.json'] = json.dumps(manifest).encode()
    if shell:
        config.update(uiId=ui_id(files), platform=sys.platform, packaged=bool(getattr(sys, 'frozen', False)))
        if updates:
            config['updates'] = updates.config()
    files['config.js'] = ('const config = ' + json.dumps(config) + ';').encode()
    for name, data in files.items():
        target = folder / name
        if target.is_symlink():
            raise RuntimeError('サイドバーの保存先を確認してください。')
        # Avoid dirtying unchanged extension files on the WSL virtual disk.
        if not target.is_file() or target.read_bytes() != data:
            target.write_bytes(data)
    # Don't rewrite a user's existing Chromium preferences.
    if not profile.exists():
        default = profile / 'Default'
        default.mkdir(mode=0o700, parents=True)
        with (default / 'Preferences').open('x', encoding='utf-8') as output:
            json.dump({'side_panel': {'is_right_aligned': False}}, output)
    return folder
