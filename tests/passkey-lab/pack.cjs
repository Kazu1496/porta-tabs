// Build an offline kit for the current OS, including the official setup-node runtime.
const { copyFileSync, cpSync, mkdirSync, writeFileSync, existsSync } = require('node:fs');
const { join, dirname, resolve } = require('node:path');
const { execFileSync } = require('node:child_process');
const win = process.platform === 'win32';
const out = resolve('out/Porta-Check');
mkdirSync(out, { recursive: true });
for (const file of [
  'serve.cjs',
  'rp.cjs',
  'client.js',
  'index.html',
  'style.css',
  'package.json',
  'package-lock.json',
  'README.md',
])
  copyFileSync(join(__dirname, file), join(out, file));
cpSync(join(__dirname, 'node_modules'), join(out, 'node_modules'), { recursive: true });
const binary = join(out, win ? 'node.exe' : 'node');
copyFileSync(process.execPath, binary);
const license = join(dirname(process.execPath), win ? '.' : '..', 'LICENSE');
const target = join(out, 'LICENSE-node.txt');
if (existsSync(license)) copyFileSync(license, target);
else
  execFileSync('curl', [
    '--proto',
    '=https',
    '-fsSL',
    '--retry',
    '2',
    'https://raw.githubusercontent.com/nodejs/node/' + process.version + '/LICENSE',
    '-o',
    target,
  ]);
if (win)
  writeFileSync(
    join(out, 'Porta-Check.cmd'),
    '@echo off\r\ncd /d "%~dp0"\r\n"%~dp0node.exe" "%~dp0serve.cjs" --open\r\nif errorlevel 1 pause\r\n',
  );
else
  writeFileSync(
    join(out, 'Porta-Check.command'),
    '#!/bin/sh\ncd "$(dirname "$0")" || exit 1\nexec ./node serve.cjs --open\n',
    { mode: 0o755 },
  );
execFileSync(binary, ['--test', join(__dirname, 'lab.test.cjs')], { stdio: 'inherit' });
execFileSync(binary, ['-e', "require('./serve.cjs').start().then(({server})=>server.close())"], {
  cwd: out,
  stdio: 'inherit',
});
