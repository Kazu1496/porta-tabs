'use strict';
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const page = join(__dirname, '../app/chooser.html');
const pending = new WeakSet();
// A separate sandboxed child prevents page content obscuring the trusted prompt.
// Pass only display data to this renderer. Resolve a validated row index here.
function present(parent, model, tools = {}) {
  const { BrowserWindow } = require('electron');
  if (!parent || parent.isDestroyed() || pending.has(parent)) return Promise.resolve(null);
  const child = new BrowserWindow({
    parent,
    modal: true,
    frame: false,
    show: false,
    resizable: false,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    width: 470,
    height: 440,
    backgroundColor: '#ffffff',
    title: 'Porta',
    webPreferences: {
      preload: join(__dirname, 'chooser-preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      spellcheck: false,
    },
  });
  pending.add(parent);
  const wc = child.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  if (process.platform !== 'darwin') child.setMenu(null);
  child.setContentProtection(true);
  return new Promise((resolve) => {
    let result = null,
      busy = false,
      shown = false;
    function close() {
      if (!child.isDestroyed()) child.destroy();
    }
    const timer = setTimeout(close, 120000);
    const source = tools.source;
    source?.on('did-start-navigation', closeOnNavigation);
    function closeOnNavigation(event) {
      if (event.isMainFrame) close();
    }
    source?.once('destroyed', close);
    child.once('closed', () => {
      clearTimeout(timer);
      pending.delete(parent);
      if (source && !source.isDestroyed()) {
        source.off('did-start-navigation', closeOnNavigation);
        source.off('destroyed', close);
      }
      resolve(result);
    });
    wc.once('render-process-gone', close);
    function send(data) {
      if (!wc.isDestroyed()) wc.send('picker:state', data);
    }
    async function check() {
      if (busy) return;
      busy = true;
      send({ status: 'checking' });
      try {
        send({ status: await tools.check() });
      } catch {
        send({ status: 'unknown' });
      } finally {
        busy = false;
      }
    }
    wc.ipc.on('picker:action', async (event, action) => {
      if (
        wc.isDestroyed() ||
        event.sender !== wc ||
        event.senderFrame !== wc.mainFrame ||
        event.senderFrame.url !== pathToFileURL(page).href
      )
        return;
      if (action === 'cancel') return close();
      if (!shown && Number.isInteger(action?.height)) {
        shown = true;
        const { screen } = require('electron');
        const max = screen.getDisplayMatching(parent.getBounds()).workArea.height - 36;
        child.setContentSize(470, Math.min(max, Math.max(310, Math.min(620, action.height))));
        const { x, y, width, height } = parent.getBounds();
        const [w, h] = child.getSize();
        if (process.platform !== 'darwin')
          child.setPosition(Math.round(x + (width - w) / 2), Math.round(y + (height - h) / 2));
        child.show();
        if (tools.check) check();
        return;
      }
      if (!shown) return;
      if (Number.isInteger(action) && action >= 0 && action < model.rows?.length) {
        result = action;
        close();
        return;
      }
      if (!tools.check) return;
      if (action === 'check') return check();
      if (action === 'settings' || action === 'unlock') {
        try {
          await tools[action]();
        } catch {
          send({ error: '開けませんでした。Windows または 1Password の設定を確認してください。' });
        }
      }
    });
    child.on('focus', () => {
      if (shown && tools.check) check();
    });
    child
      .loadFile(page)
      .then(() => send(model))
      .catch(close);
  });
}
module.exports = { present };
