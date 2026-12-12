'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const browsers = {
  chrome: {
    name: 'Chrome',
    mac: 'Google Chrome',
    windows: 'Google/Chrome/Application/chrome.exe',
    store: 'https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa',
  },
  edge: {
    name: 'Edge',
    mac: 'Microsoft Edge',
    windows: 'Microsoft/Edge/Application/msedge.exe',
    store: 'https://microsoftedge.microsoft.com/addons/detail/dppgmdbiimibapkepcbdbmkaabgiofem',
  },
};
function candidates(key, platform = process.platform, env = process.env) {
  const b = browsers[key];
  if (platform === 'darwin')
    return ['/Applications', path.posix.join(env.HOME, 'Applications')].map((base) =>
      path.posix.join(base, b.mac + '.app', 'Contents', 'MacOS', b.mac),
    );
  if (platform === 'win32')
    return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]
      .filter(Boolean)
      .map((base) => path.win32.join(base, b.windows));
  return key === 'chrome'
    ? ['/usr/bin/google-chrome', '/usr/bin/chromium']
    : ['/usr/bin/microsoft-edge'];
}
const detect = (key) => candidates(key).find((file) => fs.existsSync(file));
function launch(exe, dir, url) {
  const args = [
    '--user-data-dir=' + dir,
    '--profile-directory=Default',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    '--new-window',
  ];
  if (url) args.push(url);
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { shell: false, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve(child);
    });
  });
}

// A single optional companion profile for the official extension. Only the HTTPS origin can be forwarded.
async function companion(root, key, origin, find = detect, start = launch) {
  if (!Object.hasOwn(browsers, key) || !find(key))
    throw Error('共通設定からインストール済みのブラウザを選択してください。');
  const dir = path.join(root, 'OnePasswordBrowser', key);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = origin ? new URL(origin) : null;
  if (target && target.protocol !== 'https:') throw Error('HTTPS サイトでのみ利用できます。');
  await start(find(key), dir, target ? target.origin + '/' : browsers[key].store);
}
module.exports = { candidates, browsers, launch, detect, companion };
