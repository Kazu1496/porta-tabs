'use strict';
const { WebContentsView, session, Menu } = require('electron');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { visiblePage, displayAddress, preferences, opening, address, safe, destination } = require('./pages');
const { bindPasskeys } = require('./onepassword');
const { observe } = require('./favicon');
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
      for (const t of this.items.values()) {
        if (t.popup && !t.popup.wc.isDestroyed()) t.popup.wc.close();
        if (!t.wc.isDestroyed()) t.wc.close();
      }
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
        const tab = this.items.get(this.current);
        if (key === 'w') {
          if (tab?.popup) return this.closePopup(tab);
          return tab ? this.close(this.current) : this.win.close();
        }
        if (key === 'r') return visiblePage(tab)?.wc.reload();
        const id = [...this.items.keys()][Number(key) - 1];
        if (id) this.select(id);
      });
    });
  }
  snapshot() {
    return {
      current: this.current,
      shared: this.store.shared,
      tabs: [...this.items.values()].map((t) => {
        const page = visiblePage(t);
        return {
          id: t.row.id,
          name: t.row.name,
          temp: t.row.temp,
          theme: t.row.theme,
          icon: t.icon,
          title: t.wc.getTitle().slice(0, 200),
          popup: !!t.popup,
          url: displayAddress(t),
          loading: page.wc.isLoading(),
          back: page.wc.navigationHistory.canGoBack(),
          forward: page.wc.navigationHistory.canGoForward(),
          error: page.error,
        };
      }),
    };
  }
  send(action) {
    if (!this.win.isDestroyed()) this.win.webContents.send('tabs', this.snapshot(), action);
  }
  layout() {
    if (this.win.isDestroyed()) return;
    const [width, h] = this.win.getContentSize();
    for (const [id, t] of this.items) {
      const page = visiblePage(t);
      if (t.popup) t.view.setVisible(false);
      page.view.setVisible(this.current === id && !!page.initial && !page.error);
      if (this.current === id)
        page.view.setBounds({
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
    const t = visiblePage(this.items.get(id));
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
    // A guest created by window.open can already exist when we adopt it.
    // Register once on this tab's session, before either document is loaded.
    if (!ses.getPreloadScripts().some((script) => script.id === 'porta-login')) {
      ses.registerPreloadScript({
        type: 'frame',
        id: 'porta-login',
        matches: ['https://*/*'],
        filePath: join(__dirname, 'login-preload.js'),
      });
    }
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    const view = new WebContentsView({ webPreferences: preferences(ses) });
    const wc = view.webContents;
    const t = { row, view, wc, initial: '', error: '' };
    this.items.set(row.id, t);
    bindPasskeys(this, t);
    observe(t, this.store, () => {
      if (this.items.get(row.id) === t) this.send('icon');
    });
    this.attach(t, t);
    if (url) this.navigate(t, url);
    this.select(row.id);
  }
  closePopup(tab) {
    const page = tab?.popup;
    if (!page) return;
    delete tab.popup;
    this.win.contentView.removeChildView(page.view);
    if (!page.wc.isDestroyed()) page.wc.close();
    if (this.items.get(tab.row.id) !== tab) return;
    if (this.current === tab.row.id) {
      this.selection++;
      this.select(tab.row.id);
    } else this.send();
  }
  attach(tab, t) {
    const { row } = tab;
    const { wc, view } = t;
    const live = () => this.items.get(row.id) === tab && (t === tab || tab.popup === t);
    const active = () => live() && this.current === row.id && visiblePage(tab) === t;
    this.keys(wc);
    this.win.contentView.addChildView(view);
    wc.setWindowOpenHandler((details) => {
      if (!active() || t !== tab) return { action: 'deny' };
      const target = opening(details);
      if (target === 'popup') {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: { webPreferences: preferences(wc.session) },
          createWindow: ({ webContents: child }) => {
            // Adopt Electron's guest to preserve the opener and browser navigation.
            if (!active() || child.session !== wc.session) {
              child.setWindowOpenHandler(() => ({ action: 'deny' }));
              setImmediate(() => {
                if (!child.isDestroyed()) child.close();
              });
              return child;
            }
            const popup = {
              wc: child,
              view: new WebContentsView({ webContents: child }),
              initial: details.url,
              error: '',
            };
            tab.popup = popup;
            this.selection++;
            this.attach(tab, popup);
            this.select(row.id);
            return child;
          },
        };
      }
      if (target === 'independent') this.queue(() => active() && this.temp(details.url));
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
        if (live()) this.send();
      });
    wc.on('did-fail-load', (_, code, desc, failed, isMain) => {
      if (!isMain || code === -3 || !live()) return;
      t.error = 'ページを開けませんでした。 ' + desc;
      this.layout();
      this.send();
    });
    wc.on('render-process-gone', () => {
      if (live()) {
        t.error = 'ページが停止しました。再読み込みしてください。';
        this.layout();
        this.send();
      }
    });
    wc.on('destroyed', () => {
      if (!live() || this.win.isDestroyed()) return;
      if (t !== tab) this.closePopup(tab);
      else this.queue(() => (live() ? this.close(row.id) : undefined));
    });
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
      this.closePopup(t);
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
    const tab = this.items.get(id);
    const t = visiblePage(tab);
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
      case 'closePopup':
        if (this.current === id) this.closePopup(tab);
        return;
      case 'close':
        return this.close(id);
      case 'delete':
        return this.close(id, true);
      case 'switch':
      case 'open':
        if (row) return this.open(row);
        break;
      case 'navigate':
        if (tab?.popup) return;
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
        if (op === 'edit' && tab?.icon && new URL(tab.wc.getURL()).origin === new URL(row.url).origin) {
          row.icon = tab.icon;
          this.store.save();
        }
        this.send('changed');
        return;
    }
    throw Error('タブが見つかりません。');
  }
}
module.exports = { Tabs };
