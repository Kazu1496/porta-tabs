'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { starter, validate } = require('../app/model');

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
function running(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH';
  }
}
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
class Profiles {
  constructor(root, notify, find = detect, start = launch) {
    this.notify = notify;
    this.find = find;
    this.start = start;
    this.file = path.join(root, 'sessions.json');
    this.base = path.join(root, 'BrowserProfiles');
    fs.mkdirSync(this.base, { recursive: true, mode: 0o700 });
    if (fs.existsSync(this.file)) this.rows = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    else {
      const browser = this.available()[0] || 'chrome';
      this.rows = starter.map((a) => ({ ...a, id: randomUUID(), browser }));
      this.save();
    }
    const ids = new Set();
    for (const row of this.rows) {
      if (
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.id) ||
        ids.has(row.id) ||
        !Object.hasOwn(browsers, row.browser)
      )
        throw Error('セッションの設定を読み込めません。');
      ids.add(row.id);
    }
  }
  available() {
    return Object.keys(browsers).filter((k) => this.find(k));
  }
  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.rows), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }
  folder(row) {
    return path.join(this.base, row.id);
  }
  read() {
    const available = this.available();
    return this.rows.map((row) => ({
      ...row,
      available,
      store: fs.existsSync(this.folder(row)),
      count: running(row.pid) ? 1 : 0,
    }));
  }
  remove(row) {
    if (running(row.pid))
      throw Error('このセッションのブラウザを完全に終了してから削除してください。');
    const folder = this.folder(row);
    if (fs.existsSync(folder)) {
      if (fs.lstatSync(folder).isSymbolicLink())
        throw Error('保存先がリンクのため削除できません。');
      try {
        fs.rmSync(folder, { recursive: true, force: true });
      } catch {
        throw Error('削除できません。ブラウザを完全に終了してから再試行してください。');
      }
    }
    this.rows = this.rows.filter((r) => r !== row);
    this.save();
  }
  cleanup() {
    for (const row of this.rows.filter((r) => r.temp && r.pid && !running(r.pid))) {
      try {
        this.remove(row);
      } catch {
        /* Keep the entry visible for manual retry. */
      }
    }
  }
  async open(row, install = false) {
    const exe = this.find(row.browser);
    if (!exe)
      throw Error(
        browsers[row.browser].name + ' が見つかりません。ブラウザをインストールしてください。',
      );
    const url = install ? browsers[row.browser].store : row.url ? validate(row).url : '';
    const folder = this.folder(row);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(folder).isSymbolicLink()) throw Error('プロファイルの保存先が不正です。');
    const child = await this.start(exe, folder, url);
    // A second invocation hands its URL to the original browser process, then exits.
    if (!running(row.pid)) row.pid = child.pid;
    this.save();
    child.once('exit', (code) => {
      if (row.pid !== child.pid || !this.rows.includes(row)) return;
      this.notify(
        code && code !== 0 ? 'ブラウザが終了しました。インストールと設定を確認してください。' : '',
      );
    });
  }
  async execute({ op, id, data }) {
    if (op === 'read') return this.read();
    if (op === 'available') return this.available();
    const row = this.rows.find((r) => r.id === id);
    if (op === 'add' || op === 'edit') {
      const fields = validate(data);
      if (
        this.rows.some((r) => r.id !== id && r.service === fields.service && r.name === fields.name)
      )
        throw Error('このサービスではすでに同じ名前が使われています。');
      if (!Object.hasOwn(browsers, data.browser) || !this.find(data.browser))
        throw Error('インストール済みのブラウザを選んでください。');
      if (op === 'edit') {
        if (!row) throw Error('セッションがありません。');
        if (row.browser !== data.browser && fs.existsSync(this.folder(row)))
          throw Error('別のブラウザを使う場合はセッションを追加してください。');
        Object.assign(row, fields, { browser: data.browser, temp: false });
      } else
        this.rows.push({ ...fields, id: randomUUID(), browser: data.browser, favorite: false });
      this.save();
      return;
    }
    if (op === 'temp') {
      const browser = data?.browser || this.available()[0];
      if (!Object.hasOwn(browsers, browser) || !this.find(browser))
        throw Error('Chrome または Edge をインストールしてください。');
      const temp = {
        id: randomUUID(),
        name: '独立ウィンドウ ' + (this.rows.length + 1),
        theme: this.rows.length % 6,
        browser,
        service: 'custom',
        url: data?.url || '',
        temp: true,
      };
      if (temp.url) validate(temp);
      this.rows.push(temp);
      try {
        await this.open(temp);
      } catch (e) {
        if (!temp.pid) this.remove(temp);
        throw e;
      }
      return;
    }
    if (!row) throw Error('セッションが見つかりません。');
    if (op === 'delete') return this.remove(row);
    if (op === 'favorite') {
      row.favorite = !row.favorite;
      this.save();
      return;
    }
    if (op === 'open' || op === 'switch' || op === 'install')
      return this.open(row, op === 'install');
    throw Error('未対応の操作です。');
  }
}
module.exports = { Profiles, candidates, browsers, launch };
