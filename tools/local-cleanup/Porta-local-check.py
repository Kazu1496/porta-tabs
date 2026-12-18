#!/usr/bin/env python3
"""Read-only Windows/WSL inventory. No package managers, builds or network."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess

def report(title, action):
    try:
        print(title + ': ' + str(action()), flush=True)
    except Exception:
        print(title + ': unavailable (continuing)', flush=True)

def winpath(value):
    result = subprocess.run(['wslpath', '-u', value], capture_output=True, text=True, timeout=10, check=True)
    return Path(result.stdout.strip())

def check_repo(root):
    # Do not recurse or calculate size on Windows filesystems from WSL.
    required = [root/'compose.yaml', root/'package.json']
    # The standalone audit also accepts earlier checkouts.
    launcher = any((root/name).is_file() for name in ('Porta.cmd', 'Porta-Build.cmd', 'portabuild.cmd'))
    if not launcher or not all(f.is_file() for f in required):
        return 'not a Porta checkout (choose the folder containing Porta.cmd, compose.yaml, package.json)'
    if json.loads((root/'package.json').read_text(encoding='utf-8')).get('name') != 'porta-tabs':
        return 'package name mismatch'
    print('Selected Windows repo: Porta checkout detected; path hidden')
    for rel in ('node_modules', 'tests/passkey-lab/node_modules'):
        print('  ' + rel + ': ' + ('present; usage must be confirmed' if (root/rel).exists() else 'absent'))
    return 'existence checks only; Windows links are not recursively traversed'

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--windows-repo', required=True)
    a = p.parse_args()
    if os.getenv('WSL_DISTRO_NAME') != 'Ubuntu-24.04' or 'microsoft' not in Path('/proc/sys/kernel/osrelease').read_text().lower():
        print('STOP: this checker requires local WSL Ubuntu-24.04.')
        return 2
    report('Windows repository', lambda: check_repo(winpath(a.windows_repo)))
    for tool in ('python3', 'node', 'npm', 'git', 'clang', 'gcc', 'ninja', 'docker'):
        # Windows commands on the WSL PATH must not count as WSL dependencies.
        path = shutil.which(tool)
        state = 'present' if path and not path.startswith('/mnt/') else 'not found on Linux PATH'
        print('WSL tool ' + tool + ': ' + state)
    binary = Path('/home/porta/porta-chromium/156.0.8078.80/src/out/Porta/chrome')
    report('Protected WSL Chromium executable', lambda: 'present (not launched)' if binary.is_file() else 'not found at expected location')
    print('Current Chromium lab, source, profiles, global tools and Docker data remain protected.')
    print('No changes made. No package manager, Chromium or network client was run.')
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
