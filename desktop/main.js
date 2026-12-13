const { app, BrowserWindow, ipcMain, Menu, dialog, shell } = require('electron');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { companion, detect } = require('./profiles');
const { present } = require('./chooser');
const { passkeyStatus } = require('./passkey-status');
const { Autofill } = require('./onepassword');
const { Updater } = require('./updater');
const { Store } = require('./store');
const { visiblePage } = require('./pages');
const { Tabs } = require('./tabs');
const page = join(__dirname, '../app/index.html');
let win;
function createWindow(store, enqueue) {
  win = new BrowserWindow({
    width: 1300,
    height: 860,
    minWidth: 930,
    minHeight: 620,
    title: 'Porta',
    backgroundColor: '#f7f8fc',
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(__dirname, 'preload.js'),
    },
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event) => event.preventDefault());
  wc.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  win.on('closed', () => {
    win = null;
  });
  const tabs = new Tabs(win, store, enqueue);
  return { tabs, loaded: win.loadFile(page) };
}
function show() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
async function boot(opts = {}) {
  const root = app.getPath('userData');
  const store = new Store(root);
  const updater =
    opts.updater ||
    new Updater(root, (percent) => {
      if (win && !win.isDestroyed()) win.webContents.send('update-progress', percent);
    });
  const find = opts.find || detect;
  const launchPassword = opts.launchPassword || (() => shell.openExternal('onepassword://'));
  let queue = Promise.resolve();
  function enqueue(job) {
    const result = queue.then(job);
    queue = result.catch(() => {});
    return result;
  }
  ipcMain.handle('porta', async (event, msg) => {
    if (
      !win ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href
    )
      throw Error('Invalid request');
    try {
      if (msg.op === 'vaults') return { result: await autofill.vaults(msg.data) };
      if (msg.op === 'fill') return { result: await autofill.fill(msg.id) };
      if (msg.op === 'platform') return { result: process.platform };
      if (msg.op === 'passkeySettings' && process.platform === 'win32') {
        const wc = visiblePage(tabs.items.get(tabs.current))?.wc;
        const url = wc?.getURL();
        const host = url?.startsWith('https://') ? new URL(url).host : '';
        await present(
          win,
          { kind: 'provider', host },
          {
            source: wc,
            check: () => passkeyStatus(),
            settings: () => shell.openExternal('ms-settings:savedpasskeys'),
            unlock: launchPassword,
          },
        );
        return { result: true };
      }
      if (msg.op === 'update') return { result: await updater.execute(msg.id, msg.data) };
      return {
        result: await enqueue(async () => {
          if (msg.op === 'available') return ['chrome', 'edge'].filter((key) => find(key));
          if (msg.op === 'password') {
            try {
              await launchPassword();
            } catch {
              throw Error(
                '1Password を起動できません。デスクトップ版のインストールを確認してください。',
              );
            }
            return;
          }
          if (msg.op === 'install' || msg.op === 'external') {
            const tab = tabs.items.get(tabs.current);
            if (msg.op === 'external' && tab?.popup) throw Error('ポップアップを閉じてください。');
            const url = msg.op === 'external' ? tab?.wc.getURL() : null;
            if (msg.op === 'external' && !url?.startsWith('https://'))
              throw Error('HTTPS サイトを開いてください。');
            return companion(root, store.shared.browser, url, find, opts.start);
          }
          return tabs.execute(msg);
        }),
      };
    } catch (err) {
      return { error: err.message };
    }
  });
  if (process.platform === 'darwin')
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
    );
  else Menu.setApplicationMenu(null);
  const { tabs, loaded } = createWindow(store, enqueue);
  const autofill = new Autofill(tabs, opts.client, opts.choose);
  await loaded;
  app.on('activate', show);
  return { win, tabs, store };
}
if (require.main === module) {
  if (!app.requestSingleInstanceLock()) app.quit();
  else {
    app.on('second-instance', () => {
      if (app.isReady() && win) show();
    });
    app.on('window-all-closed', () => app.quit());
    app
      .whenReady()
      .then(() => boot())
      .catch((e) => {
        dialog.showErrorBox('Porta', e.message);
        app.quit();
      });
  }
}
module.exports = { boot };
