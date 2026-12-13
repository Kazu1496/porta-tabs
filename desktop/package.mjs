import { execFileSync } from 'node:child_process';
import { packager } from '@electron/packager';
import { resolve } from 'node:path';
const platform = process.argv[2] || process.platform;
if (!['win32', 'darwin'].includes(platform)) throw Error('Specify win32 or darwin');
const result = await packager({
  dir: '.',
  name: 'Porta',
  appBundleId: 'io.github.kazu1496.porta',
  platform,
  arch: platform === 'win32' ? 'x64' : 'arm64',
  out: 'out',
  icon: resolve('desktop/assets/porta'),
  asar: true,
  overwrite: true,
  electronZipDir: process.env.ELECTRON_ZIP_DIR,
  ignore: [
    /^\/(?!app(?:\/|$)|desktop(?:\/|$)|package\.json$|node_modules(?:\/|$))/,
    /^\/node_modules\/(?!@1password(?:\/|$))/,
    /^\/desktop\/(assets|(?:PortaUpdate|PasskeyStatus)\.cs|package\.mjs)/,
    /^\/app\/(manifest\.json|background\.js)$/,
  ],
});
if (platform === 'win32') {
  if (process.platform !== 'win32')
    throw Error('Build Windows packages on Windows to compile the updater.');
  const compiler = resolve(
    process.env.SystemRoot,
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  for (const [name, target] of [
    ['PortaUpdate', 'winexe'],
    ['PasskeyStatus', 'exe'],
  ])
    execFileSync(
      compiler,
      [
        '/nologo',
        '/target:' + target,
        '/optimize+',
        '/out:' + resolve(result[0], 'resources', name + '.exe'),
        resolve('desktop/' + name + '.cs'),
      ],
      { stdio: 'inherit' },
    );
}
console.log(result);
