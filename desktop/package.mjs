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
    /^\/(?!app(?:\/|$)|desktop(?:\/|$)|package\.json$)/,
    /^\/desktop\/(assets|package\.mjs)/,
    /^\/app\/(manifest\.json|background\.js)$/,
  ],
});
console.log(result);
