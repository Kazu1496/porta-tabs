'use strict';
const { visiblePage } = require('./pages');
const { version } = require('../package.json');
const { domainToASCII } = require('node:url');
const sdkError =
  '1Password で承認できませんでした。アプリのロック、アカウント名、開発者設定の SDK 連携を確認してください。';
function profile(data) {
  if (!data) return null;
  const account = data.account?.trim(),
    vault = data.vault?.trim();
  if (!account || account.length > 160 || !vault || vault.length > 100)
    throw Error('アカウント名を入力し、保管庫を選択してください。');
  return { account, vault, label: displayName(data.label || '設定済みの保管庫') };
}
async function connect(account) {
  const sdk = require('@1password/sdk');
  return sdk.createClient({
    auth: new sdk.DesktopAuth(account),
    integrationName: 'Porta',
    integrationVersion: version,
  });
}
function matches(item, origin, vault) {
  if (
    item.category !== 'Login' ||
    item.vaultId !== vault ||
    !item.id ||
    !Array.isArray(item.websites)
  )
    return false;
  const rules = item.websites.filter((site) => {
    try {
      const u = new URL(site.url);
      return u.protocol === 'https:' && !u.username && !u.password && u.origin === origin;
    } catch {
      return false;
    }
  });
  return (
    rules.length > 0 &&
    rules.every((r) => ['ExactDomain', 'AnywhereOnWebsite'].includes(r.autofillBehavior))
  );
}
function displayName(text) {
  return String(text || '名前なし')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, 100);
}
// Restrict the isolated picker to presentation metadata and an array index.
async function choose(win, host, items, passkey = false, context = {}) {
  const { present } = require('./chooser');
  const kind = passkey ? 'passkey' : context.confirmUser ? 'verify' : 'login';
  const rows = items.map((item, i) => {
    const title = displayName(passkey ? item.name || item.displayName : item.title);
    const duplicate = !passkey && items.some((other, n) => n !== i && other.title === item.title);
    const subtitle = passkey
      ? item.name && item.displayName
        ? displayName(item.displayName)
        : ''
      : duplicate
        ? '候補 ' + (i + 1) + ' · 選択後にユーザー名を確認'
        : context.confirmUser
          ? displayName(context.confirmUser)
          : '';
    return { title, subtitle };
  });
  const index = await present(
    win,
    {
      kind,
      host,
      rows,
      context: passkey
        ? 'このサイトで利用できるパスキー'
        : displayName(context.vault || '1Password'),
    },
    { source: context.source },
  );
  return index === null ? null : items[index];
}
async function sdkCall(fn) {
  try {
    return await fn();
  } catch {
    throw Error(sdkError);
  }
}
function fields(item, need) {
  const result = {};
  for (const key of ['username', 'password']) {
    if (!need[key]) continue;
    const field = item.fields.find((f) => f.id === key && !f.sectionId);
    if (
      field?.value &&
      (key === 'password'
        ? field.fieldType === 'Concealed'
        : ['Text', 'Email'].includes(field.fieldType))
    )
      result[key] = field.value;
  }
  if (!Object.keys(result).length) throw Error('このログインには入力できる項目がありません。');
  return result;
}
const stale = 'タブまたはページが変わったため、入力を中止しました。';
const noForm = '入力可能なログイン欄が見つかりません。ログイン画面を確認してください。';
function exchange(port, message) {
  return new Promise((resolve, reject) => {
    function done(event) {
      clearTimeout(timer);
      port.off('message', done);
      port.off('close', done);
      if (event?.data) resolve(event.data);
      else reject(Error(stale));
    }
    const timer = setTimeout(done, 5000);
    port.once('close', done);
    port.once('message', done);
    if (message) port.postMessage(message);
    port.start();
  });
}
class Autofill {
  constructor(tabs, client = connect, select = choose) {
    this.tabs = tabs;
    this.client = client;
    this.select = select;
  }
  async vaults(account) {
    if (typeof account !== 'string' || !account.trim() || account.length > 160)
      throw Error('1Password のアカウント名を入力してください。');
    const list = await sdkCall(async () => (await this.client(account.trim())).vaults.list());
    return list.map(({ id, title }) => ({ id, title }));
  }
  async fill(id) {
    if (this.busy) throw Error('1Password の確認を完了してください。');
    this.busy = true;
    try {
      return await this.perform(id);
    } finally {
      this.busy = false;
    }
  }
  async perform(id) {
    const tabs = this.tabs,
      t = visiblePage(tabs.items.get(id));
    const options = tabs.store.shared.autofill;
    if (!options || !t || tabs.current !== id || t.error)
      throw Error('1Password 設定を確認してください。');
    const wc = t.wc,
      frame = wc.mainFrame,
      url = wc.getURL();
    if (!url.startsWith('https://')) throw Error('自動入力は HTTPS サイトでのみ利用できます。');
    const { origin, host } = new URL(url);
    const epoch = tabs.selection;
    const verify = () => {
      if (
        tabs.current !== id ||
        tabs.selection !== epoch ||
        visiblePage(tabs.items.get(id)) !== t ||
        tabs.store.shared.autofill !== options ||
        wc.isDestroyed() ||
        wc.mainFrame !== frame ||
        wc.getURL() !== url ||
        wc.isLoadingMainFrame() ||
        t.error
      )
        throw Error(stale);
    };
    verify();
    // A fresh private channel is bound to the original document, never to the next navigation.
    const { MessageChannelMain } = require('electron');
    const { port1, port2 } = new MessageChannelMain();
    try {
      frame.postMessage('porta:fill', url, [port2]);
      const need = await exchange(port1);
      if (!need.username && !need.password) throw Error(noForm);
      verify();
      const { account, vault } = options;
      const client = await sdkCall(() => this.client(account));
      verify();
      const overviews = await sdkCall(() =>
        client.items.list(vault, { type: 'ByState', content: { active: true, archived: false } }),
      );
      verify();
      const choices = overviews.filter(
        (row) => row.state === 'active' && matches(row, origin, vault),
      );
      if (!choices.length) throw Error(host + ' に一致するログインが選択した保管庫にありません。');
      const selected = await this.select(tabs.win, host, choices, false, {
        source: wc,
        vault: options.label,
      });
      if (!selected) return;
      verify();
      const item = await sdkCall(() => client.items.get(vault, selected.id));
      verify();
      if (item.id !== selected.id || item.title !== selected.title || !matches(item, origin, vault))
        throw Error('ログイン項目が変わりました。もう一度選び直してください。');
      if (choices.filter((c) => c.title === item.title).length > 1) {
        const user = fields(item, { username: true }).username;
        if (
          !(await this.select(tabs.win, host, [{ title: user }], false, {
            source: wc,
            vault: options.label,
            confirmUser: item.title,
          }))
        )
          return;
        verify();
      }
      const result = await exchange(port1, fields(item, need));
      if (!result.filled) throw Error(noForm);
    } finally {
      port1.close();
    }
  }
}
// OS passkey providers normally do their own selection. Some authenticators
// instead return a list of discoverable credentials to the Electron session.
function bindPasskeys(tabs, t, select = choose) {
  const session = t.wc.session;
  const handler = async (_event, details, callback) => {
    let id;
    try {
      const page = visiblePage(t);
      const epoch = tabs.selection;
      const active = () =>
        tabs.current === t.row.id &&
        tabs.selection === epoch &&
        tabs.items.get(t.row.id) === t &&
        visiblePage(t) === page &&
        !page.error &&
        !page.wc.isDestroyed() &&
        !!details.frame &&
        details.frame === page.wc.mainFrame;
      if (!active() || !details.accounts.length) return;
      const url = new URL(page.wc.getURL());
      const rp = domainToASCII(details.relyingPartyId);
      if (
        !rp ||
        url.protocol !== 'https:' ||
        !(url.hostname === rp || url.hostname.endsWith('.' + rp))
      )
        return;
      const selected = await select(tabs.win, url.host, details.accounts, true, { source: page.wc });
      if (active() && details.accounts.includes(selected)) id = selected.credentialId;
    } catch {
      /* Dismissed or closed. */
    } finally {
      callback(id);
    }
  };
  session.on('select-webauthn-account', handler);
  t.wc.once('destroyed', () => session.off('select-webauthn-account', handler));
}
module.exports = { Autofill, bindPasskeys, matches, fields, profile };
