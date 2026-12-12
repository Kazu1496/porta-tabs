'use strict';
const { join, dirname, basename } = require('node:path');
const fs = require('node:fs');
const { promisify } = require('node:util');
const { spawn, execFile } = require('node:child_process');
const { once } = require('node:events');
const exec = promisify(execFile);
const mac = process.platform === 'darwin';
const bundle = mac ? 'Porta.app' : 'Porta-win32-x64';
const exe = mac ? 'Contents/MacOS/Porta' : 'Porta.exe';
const asar = mac ? 'Contents/Resources/app.asar' : 'resources/app.asar';
function checkLocation(binary) {
  const dir = mac ? dirname(dirname(dirname(binary))) : dirname(binary);
  if (
    basename(dir) !== bundle ||
    join(dir, exe) !== binary ||
    fs.lstatSync(dir).isSymbolicLink() ||
    !fs.existsSync(join(dir, asar))
  )
    throw Error('配布時のフォルダ名と構成のまま、書き込み可能な場所で起動してください。');
  return dir;
}
async function extract(stage, version) {
  const zip = join(stage, 'update.zip');
  const next = join(stage, bundle);
  if (mac) {
    await exec('/usr/bin/ditto', ['-x', '-k', zip, stage]);
    await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', next]);
  } else await exec(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', stage]);
  for (const file of [next, join(next, exe), join(next, asar)])
    if (fs.lstatSync(file).isSymbolicLink()) throw Error('不正な更新ファイルです。');
  // Electron's fs can read package.json directly inside an asar.
  const pkg = JSON.parse(fs.readFileSync(join(next, asar, 'package.json'), 'utf8'));
  if (
    pkg.name !== 'porta-tabs' ||
    pkg.version !== version ||
    !fs.statSync(join(next, exe)).isFile()
  )
    throw Error('更新版の内容が一致しません。');
  fs.unlinkSync(zip);
}
// Paths are passed only as environment variables. Keep the old version until
// the new process has started. The helper runs outside both application folders.
const shellScript = `
set -eu
for i in {1..120}; do
  if ! kill -0 "$PORTA_PID" 2>/dev/null; then break; fi
  sleep 0.5
done
if kill -0 "$PORTA_PID" 2>/dev/null; then exit 1; fi
mv "$PORTA_DEST" "$PORTA_STAGE/previous" || { /usr/bin/open "$PORTA_DEST"; exit 1; }
if ! mv "$PORTA_STAGE/Porta.app" "$PORTA_DEST" || ! /usr/bin/open "$PORTA_DEST"; then
  if [ -e "$PORTA_DEST" ]; then mv "$PORTA_DEST" "$PORTA_STAGE/failed"; fi
  mv "$PORTA_STAGE/previous" "$PORTA_DEST"
  /usr/bin/open "$PORTA_DEST"
  exit 1
fi
`;
const powerScript = `
$ErrorActionPreference = 'Stop'
$old = Join-Path $env:PORTA_STAGE 'previous'
$new = Join-Path $env:PORTA_STAGE 'Porta-win32-x64'
$dest = $env:PORTA_DEST
$parent = Get-Process -Id $env:PORTA_PID -ErrorAction SilentlyContinue
if ($parent -and !$parent.WaitForExit(60000)) { exit 1 }
try {
  for ($i=0; $i -lt 50; $i++) {
    try { [IO.Directory]::Move($dest, $old); break }
    catch { if ($i -eq 49) { throw }; Start-Sleep -Milliseconds 300 }
  }
  [IO.Directory]::Move($new, $dest)
  Start-Process -FilePath (Join-Path $dest 'Porta.exe') -WorkingDirectory $dest
} catch {
  if (Test-Path -LiteralPath $old) {
    if (Test-Path -LiteralPath $dest) { [IO.Directory]::Move($dest, (Join-Path $env:PORTA_STAGE 'failed')) }
    [IO.Directory]::Move($old, $dest)
  }
  Start-Process -FilePath (Join-Path $dest 'Porta.exe') -WorkingDirectory $dest
  exit 1
}
`;
async function replace(dest, stage) {
  const command = mac
    ? '/bin/bash'
    : join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = mac
    ? ['-c', shellScript]
    : ['-NoProfile', '-NonInteractive', '-Command', powerScript];
  const child = spawn(command, args, {
    cwd: dirname(dest),
    windowsHide: true,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, PORTA_DEST: dest, PORTA_PID: String(process.pid), PORTA_STAGE: stage },
  });
  await once(child, 'spawn');
  child.unref();
}
module.exports = { checkLocation, extract, replace, bundle, exe };
