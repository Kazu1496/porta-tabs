'use strict';
const { WebContentsView, session, Menu } = require('electron');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');
const { bindPasskeys } = require('./onepassword');
const { observe } = require('./favicon');
const { address, safe, destination } = require('./store');
const height = 58,
  side = 224;
class Tabs {
  constructor(win, store, enqueue) {
    this.win = win;
    this.store = store;
    this.queue = enqueue;
    this.items = new Map();
    this.current = null;
    this.serial = 0;
    this.selection = 0;
    win.on('resize', () => this.layout());
    win.on('closed', () => {
      for (const t of this.items.values()) if (!t.wc.isDestroyed()) t.wc.close();
      this.items.clear();
    });
    this.keys(win.webContents);
  }
  keys(wc) {
    wc.on('before-input-event', (e, input) => {
      if (
        input.type !== 'keyDown' ||
        input.isAutoRepeat ||
        input.alt ||
        !(process.platform === 'darwin' ? input.meta : input.control)
      )
        return;
      const key = input.key.toLowerCase();
      if (!['t', 'l', 'w', 'r', 'k', '1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(key))
        return;
      e.preventDefault();
      this.queue(async () => {
        if (key === 't') return this.temp();
        if (key === 'k') {
          this.win.webContents.focus();
          this.send('quick');
          return;
        }
        if (key === 'l') {
          this.win.webContents.focus();
          this.send('address');
          return;
        }
        if (key === 'w') return this.current ? this.close(this.current) : this.win.close();
        if (key === 'r') return this.items.get(this.current)?.wc.reload();
        const id = [...this.items.keys()][Number(key) - 1];
        if (id) this.select(id);
      });
    });
  }
  snapshot() {
    return {
      current: this.current,
      shared: this.store.shared,
      tabs: [...this.items.values()].map((t) => ({
        id: t.row.id,
        name: t.row.name,
        temp: t.row.temp,
        theme: t.row.theme,
        icon: t.icon,
        title: t.wc.getTitle().slice(0, 200),
        url: t.wc.getURL() || t.initial,
        loading: t.wc.isLoading(),
        back: t.wc.navigationHistory.canGoBack(),
        forward: t.wc.navigationHistory.canGoForward(),
        error: t.error,
      })),
    };
  }
  send(action) {
    if (!this.win.isDestroyed()) this.win.webContents.send('tabs', this.snapshot(), action);
  }
  layout() {
    if (this.win.isDestroyed()) return;
    const [width, h] = this.win.getContentSize();
    for (const [id, t] of this.items) {
      t.view.setVisible(this.current === id && !!t.initial && !t.error);
      if (this.current === id)
        t.view.setBounds({
          x: side,
          y: height,
          width: width - side,
          height: Math.max(1, h - height),
        });
    }
  }
  select(id) {
    if (id && !this.items.has(id)) return;
    if (id !== this.current) this.selection++;
    this.current = id;
    this.layout();
    const t = this.items.get(id);
    if (t?.initial && !t.error) t.wc.focus();
    else this.win.webContents.focus();
    this.send(t && !t.initial ? 'address' : 'selected');
  }
  navigate(t, input) {
    const url = address(input);
    t.error = '';
    t.initial = url;
    this.layout();
    t.wc.loadURL(url).catch(() => {
      /* did-fail-load updates the error surface */
    });
    t.wc.focus();
    this.send('selected');
  }
  temp(input) {
    const url = input ? address(input) : '';
    const row = {
      id: randomUUID(),
      name: '独立タブ ' + ++this.serial,
      service: 'custom',
      theme: (this.serial - 1) % 6,
      temp: true,
      url: '',
    };
    this.store.rows.push(row);
    try {
      this.open(row, url);
    } catch (error) {
      this.store.rows = this.store.rows.filter((r) => r !== row);
      throw error;
    }
  }
  open(row, url = row.url) {
    if (this.items.has(row.id)) return this.select(row.id);
    const ses = session.fromPath(this.store.folder(row.id));
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        preload: join(__dirname, 'login-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        disableDialogs: true,
      },
    });
    const wc = view.webContents;
    const t = { row, view, wc, initial: '', error: '' };
    this.items.set(row.id, t);
    bindPasskeys(this, t);
    observe(t, this.store, () => {
      if (this.items.get(row.id) === t) this.send('icon');
    });
    this.keys(wc);
    this.win.contentView.addChildView(view);
    wc.setWindowOpenHandler(({ url }) => {
      if (safe(url) && this.current === row.id) this.queue(() => this.temp(url));
      return { action: 'deny' };
    });
    const guard = (e) => {
      if (e.isMainFrame && !safe(e.url)) e.preventDefault();
    };
    wc.on('will-frame-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('context-menu', (_, params) => {
      const template = [];
      if (safe(params.linkURL))
        template.push({
          label: '新しい独立タブで開く',
          click: () => this.queue(() => this.temp(params.linkURL)),
        });
      if (params.isEditable)
        template.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
      else if (params.selectionText) template.push({ role: 'copy' });
      if (template.length) Menu.buildFromTemplate(template).popup({ window: this.win });
    });
    for (const event of [
      'did-start-loading',
      'did-stop-loading',
      'did-navigate',
      'did-navigate-in-page',
      'page-title-updated',
    ])
      wc.on(event, () => {
        if (this.items.get(row.id) === t) this.send();
      });
    wc.on('did-fail-load', (_, code, desc, failed, isMain) => {
      if (!isMain || code === -3 || this.items.get(row.id) !== t) return;
      t.error = 'ページを開けませんでした。 ' + desc;
      this.layout();
      this.send();
    });
    wc.on('render-process-gone', () => {
      if (this.items.get(row.id) === t) {
        t.error = 'ページが停止しました。再読み込みしてください。';
        this.layout();
        this.send();
      }
    });
    wc.on('destroyed', () => {
      if (this.items.get(row.id) === t && !this.win.isDestroyed())
        this.queue(() => (this.items.get(row.id) === t ? this.close(row.id) : undefined));
    });
    if (url) this.navigate(t, url);
    this.select(row.id);
  }
  async close(id, remove = false) {
    const t = this.items.get(id);
    const row = this.store.rows.find((r) => r.id === id);
    if (!row) return;
    const clear = remove || row.temp;
    if (t) {
      const order = [...this.items.keys()],
        n = order.indexOf(id);
      this.items.delete(id);
      this.win.contentView.removeChildView(t.view);
      if (!t.wc.isDestroyed()) {
        if (!clear) t.wc.session.flushStorageData();
        t.wc.close();
      }
      if (this.current === id) this.select(order[n + 1] || order[n - 1] || null);
    }
    if (clear) {
      const ses = session.fromPath(this.store.folder(id));
      this.store.change('delete', id);
      await Promise.all([ses.clearData(), ses.clearCache(), ses.closeAllConnections()]);
    }
    this.send('changed');
  }
  async execute({ op, id, data }) {
    const row = this.store.rows.find((r) => r.id === id);
    const t = this.items.get(id);
    switch (op) {
      case 'read':
        return this.store.rows.map((r) => {
          const view = this.items.get(r.id);
          const url = view?.wc.getURL();
          return {
            ...r,
            icon: view?.icon || r.icon,
            name: r.temp && view?.wc.getTitle() ? view.wc.getTitle().slice(0, 40) : r.name,
            store: !!view,
            count: view ? 1 : 0,
            url: r.temp && url?.startsWith('https://') ? new URL(url).origin + '/' : r.url,
          };
        });
      case 'state':
        return this.snapshot();
      case 'search':
        return this.temp(destination(data.url));
      case 'temp':
        return this.temp(data?.url);
      case 'home':
        return this.select(null);
      case 'select':
        return this.select(id);
      case 'close':
        return this.close(id);
      case 'delete':
        return this.close(id, true);
      case 'switch':
      case 'open':
        if (row) return this.open(row);
        break;
      case 'navigate':
        if (t) return this.navigate(t, destination(data.url));
        break;
      case 'back':
      case 'forward':
        if (t) {
          t.error = '';
          this.layout();
          const h = t.wc.navigationHistory;
          op === 'back' ? h.goBack() : h.goForward();
          return;
        }
        break;
      case 'reload':
        if (t) {
          if (t.error) return this.navigate(t, t.wc.getURL() || t.initial);
          t.wc.reload();
          return;
        }
        break;
      default:
        this.store.change(op, id, data);
        if (op === 'edit' && t?.icon && new URL(t.wc.getURL()).origin === new URL(row.url).origin) {
          row.icon = t.icon;
          this.store.save();
        }
        this.send('changed');
        return;
    }
    throw Error('タブが見つかりません。');
  }
}
module.exports = { Tabs };
