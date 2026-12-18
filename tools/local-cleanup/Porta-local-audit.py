#!/usr/bin/env python3
"""Explicit repository-only dependency audit / reversible retirement. No network."""
import argparse
import json
import os
from pathlib import Path
import shutil
import ctypes
import sys
import uuid

# Format 1 stores directories by position. Keep slot 1 for older backups only.
REL = ('node_modules', 'tests/extension/node_modules', 'tests/passkey-lab/node_modules')
ACTIVE = (REL[0], REL[2])
PREFIX = '.porta-deps-retired-'

def fail(message):
    raise ValueError(message)

def plain(path):
    # Refuse symlinks/junctions in all existing ancestors.
    for part in (path, *path.parents):
        if part.is_symlink() or (hasattr(part, 'is_junction') and part.is_junction()) or (os.name == 'nt' and part.exists() and getattr(part.lstat(), 'st_file_attributes', 0) & 0x400):
            fail('Symlink/junction is not supported: ' + str(part))
    return path

def native_filesystem(path):
    if os.name == 'nt':
        if ctypes.windll.kernel32.GetDriveTypeW(str(path.anchor)) != 3:
            fail('Only a native local fixed drive is supported; no network/WSL shares.')
        return
    if not sys.platform.startswith('linux'):
        fail('This helper supports native Windows or Linux/WSL filesystems only.')
    mounts = []
    for line in Path('/proc/self/mountinfo').read_text().splitlines():
        left, right = line.split(' - ', 1)
        location = Path(left.split()[4].replace(r'\040', ' ').replace(r'\134', chr(92)))
        mounts.append((location, right.split()[0]))
    matching = [(m, fs) for m, fs in mounts if path == m or m in path.parents]
    _, fs = max(matching, key=lambda row: len(str(row[0])))
    if fs not in ('ext4', 'ext3', 'ext2', 'btrfs', 'xfs', 'overlay', 'tmpfs'):
        fail('Unsupported/non-native filesystem. Use native Windows Python for Windows dependencies.')
    if any(path in m.parents for m, _ in mounts):
        fail('Nested mounts are not supported inside the repository.')

def repo_path(value):
    path = plain(Path(os.path.abspath(value)))
    if 'porta-chromium' in (p.lower() for p in path.parts):
        fail('The Chromium build and lab tree is protected.')
    native_filesystem(path)
    if not path.is_dir():
        fail('Repository directory not found.')
    plain(path / 'package.json')
    plain(path / 'package-lock.json')
    if not (path / 'package-lock.json').is_file():
        fail('A package-lock.json is required.')
    if json.loads((path / 'package.json').read_text(encoding='utf-8')).get('name') != 'porta-tabs':
        fail('Expected the porta-tabs repository root.')
    return path

def tree_info(path):
    count = size = 0
    for folder, dirs, files in os.walk(path, followlinks=False):
        # node_modules commonly contains symlinks. Count only regular entries;
        # never traverse links/junctions, including Windows directory junctions.
        dirs[:] = [d for d in dirs if not (Path(folder)/d).is_symlink() and not
                   (hasattr(Path(folder)/d, 'is_junction') and (Path(folder)/d).is_junction())]
        for name in files:
            f = Path(folder) / name
            if not f.is_symlink():
                size += f.stat().st_size
                count += 1
    return count, size

def validate_retired(value):
    retired = plain(Path(os.path.abspath(value)))
    suffix = retired.name.removeprefix(PREFIX)
    if not retired.name.startswith(PREFIX) or len(suffix) != 32 or any(c not in '0123456789abcdef' for c in suffix):
        fail('Not a retirement directory created by this tool.')
    root = repo_path(retired.parent)
    manifest = plain(retired / 'manifest.json')
    data = json.loads(manifest.read_text(encoding='utf-8'))
    if data.get('format') != 1 or data.get('repo') != str(root):
        fail('Invalid retirement manifest or repository moved.')
    entries = data.get('entries')
    if not isinstance(entries, list) or not entries or len(set(entries)) != len(entries) or any(r not in REL for r in entries):
        fail('Invalid retirement entries.')
    if set(p.name for p in retired.iterdir()) != {'manifest.json', *[str(REL.index(r)) for r in entries]}:
        fail('Unexpected content in retirement directory.')
    for r in entries:
        if not plain(retired / str(REL.index(r))).is_dir():
            fail('Retired dependency directory missing.')
    return retired, root, entries

def main():
    if sys.version_info < (3, 12):
        fail("Python 3.12 or later is required for Windows junction checks.")
    p = argparse.ArgumentParser(description=__doc__)
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument('--repo', help='Exact local porta-tabs repository root; default is dry-run')
    mode.add_argument('--restore', help='Retirement directory printed by --stage')
    mode.add_argument('--purge', help='Retirement directory; permanently deletes ONLY retired dependencies')
    p.add_argument('--stage', action='store_true', help='Move candidate directories into a retirement directory')
    p.add_argument('--confirm-retired-only', action='store_true', help='Required with --purge')
    a = p.parse_args()
    if a.stage and not a.repo:
        fail('--stage requires --repo')
    if a.confirm_retired_only and not a.purge:
        fail('--confirm-retired-only requires --purge')
    if a.repo:
        root = repo_path(a.repo)
        entries = []
        for rel in ACTIVE:
            target = plain(root / rel)
            if not target.exists():
                print('ABSENT', rel)
                continue
            if not target.is_dir() or not plain(target.parent / 'package-lock.json').is_file():
                fail('Expected dependency directory and adjacent lockfile: ' + rel)
            count, size = tree_info(target)
            print(f'CANDIDATE {rel}: {size / 1024**2:.1f} MiB logical size, {count} regular files')
            entries.append(rel)
        if not a.stage or not entries:
            print('DRY RUN: no files changed.' if not a.stage else 'Nothing to stage.')
            return
        retired = root / (PREFIX + uuid.uuid4().hex)
        retired.mkdir(mode=0o700)
        moved = []
        try:
            for rel in entries:
                (root / rel).rename(retired / str(REL.index(rel)))
                moved.append(rel)
            (retired / 'manifest.json').write_text(json.dumps({'format': 1, 'repo': str(root), 'entries': moved}, indent=2), encoding='utf-8')
        except Exception:
            for rel in reversed(moved):
                (retired / str(REL.index(rel))).rename(root / rel)
            raise
        print('STAGED:', retired)
        print('Keep this path for --restore or --purge. No dependencies were deleted.')
        return
    retired, root, entries = validate_retired(a.restore or a.purge)
    if a.restore:
        for rel in entries:
            target = plain(root / rel)
            if target.exists():
                fail('Restore would overwrite an existing path: ' + str(target))
        for rel in entries:
            (retired / str(REL.index(rel))).rename(root / rel)
        (retired / 'manifest.json').unlink()
        retired.rmdir()
        print('RESTORED:', root)
    else:
        if not a.confirm_retired_only:
            fail('Purge requires --confirm-retired-only after you have checked Docker and rollback needs.')
        for rel in entries:
            shutil.rmtree(retired / str(REL.index(rel)))
        (retired / 'manifest.json').unlink()
        retired.rmdir()
        print('PURGED retired dependencies only:', retired)

if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print('STOP:', exc, file=sys.stderr)
        sys.exit(2)
