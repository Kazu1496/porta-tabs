const { app, BrowserWindow, ipcMain, Menu, dialog } = require('electron');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { Profiles } = require('./profiles');
const page = join(__dirname, '../app/index.html');
let win;
function createWindow() {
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
  return win.loadFile(page);
}
function show() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
async function boot(opts = {}) {
  const notify = (message) => win?.webContents.send('sessions-changed', message);
  const profiles = new Profiles(app.getPath('userData'), notify, opts.find, opts.start);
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
      return { result: await enqueue(() => profiles.execute(msg)) };
    } catch (err) {
      return { error: err.message };
    }
  });
  const clean = () =>
    enqueue(() => {
      const size = profiles.rows.length;
      profiles.cleanup();
      if (size !== profiles.rows.length) notify('');
    });
  await clean();
  setInterval(clean, 5000).unref();
  if (process.platform === 'darwin')
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
    );
  else Menu.setApplicationMenu(null);
  await createWindow();
  app.on('activate', show);
  return { win, profiles };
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
