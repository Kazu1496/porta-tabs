'use strict';
const { tabs, contextualIdentities: containers, storage, runtime } = browser;
const dashboard = runtime.getURL('index.html');
async function focusTab(tab) {
  await browser.windows.update(tab.windowId, { focused: true });
  await tabs.update(tab.id, { active: true });
}
async function show() {
  const existing = (await tabs.query({})).find((t) => t.url === dashboard && !t.incognito);
  if (existing) return focusTab(existing);
  const win = await browser.windows.getLastFocused();
  if (win.incognito) return browser.windows.create({ url: dashboard, incognito: false });
  return tabs.create({ url: dashboard });
}
const title = (a) => 'Porta · ' + (a.temp ? '' : services[a.service].name + ' / ') + a.name;
const save = (accounts) => storage.local.set({ accounts });
const properties = (a) => ({ name: title(a), color: colors[a.theme], icon: 'fingerprint' });
async function createStore(row, accounts) {
  const c = await containers.create(properties(row));
  row.store = c.cookieStoreId;
  try {
    await save(accounts);
  } catch (err) {
    await containers.remove(row.store);
    throw err;
  }
}
async function execute({ op, id, data }) {
  const { accounts = starter, serial = 0 } = await storage.local.get(['accounts', 'serial']);
  const a = accounts.find((row) => row.id === id);
  if (op === 'temp') {
    const win = await browser.windows.getLastFocused();
    if (win.incognito) throw Error('通常ウィンドウで開いてください。');
    const next = serial + 1;
    const row = {
      temp: true,
      id: crypto.randomUUID(),
      name: '独立タブ #' + next,
      theme: serial % colors.length,
      service: 'custom',
      favorite: false,
      url: '',
    };
    await storage.local.set({ serial: next });
    accounts.push(row);
    await createStore(row, accounts);
    try {
      await tabs.create({
        windowId: win.id,
        cookieStoreId: row.store,
        ...(data?.url ? { url: data.url } : {}),
      });
    } catch (error) {
      await containers.remove(row.store);
      await save(accounts.slice(0, -1));
      throw error;
    }
    return;
  }
  if (op === 'cleanup') {
    const dead = new Set();
    for (const row of accounts.filter((r) => r.temp)) {
      if ((await tabs.query({ cookieStoreId: row.store })).length) continue;
      if ((await containers.query({})).some((c) => c.cookieStoreId === row.store))
        await containers.remove(row.store);
      dead.add(row.id);
    }
    if (dead.size) await save(accounts.filter((r) => !dead.has(r.id)));
    return;
  }
  if (op === 'read') {
    const live = await tabs.query({});
    const ids = new Set((await containers.query({})).map((c) => c.cookieStoreId));
    return accounts.map((row) => ({
      ...row,
      missing: !!row.store && !ids.has(row.store),
      count: row.store ? live.filter((t) => t.cookieStoreId === row.store).length : 0,
    }));
  }
  if (op === 'add' || op === 'edit') {
    const fields = validate(data);
    if (accounts.some((r) => r.id !== id && title(r) === title(fields)))
      throw Error('同じサービスに同名のセッションがあります。');
    if (op === 'add') accounts.push({ ...fields, id: crypto.randomUUID(), favorite: false });
    else {
      if (!a) throw Error('セッションが見つかりません。');
      if (a.store && (await containers.query({})).some((c) => c.cookieStoreId === a.store))
        await containers.update(a.store, properties(fields));
      else if (a.temp) throw Error('独立タブはすでに閉じられています。');
      Object.assign(a, fields, { temp: false });
    }
    return save(accounts);
  }
  if (!a) throw Error('セッションが見つかりません。再読み込みしてください。');
  if (op === 'favorite') {
    a.favorite = !a.favorite;
    return save(accounts);
  }
  const exists = a.store && (await containers.query({})).some((c) => c.cookieStoreId === a.store);
  if (op === 'delete') {
    if (exists) {
      const live = await tabs.query({ cookieStoreId: a.store });
      if (live.length) await tabs.remove(live.map((tab) => tab.id));
      if ((await tabs.query({ cookieStoreId: a.store })).length)
        throw Error('タブを閉じられませんでした。手動で閉じてから削除してください。');
      await containers.remove(a.store);
    }
    return save(accounts.filter((row) => row !== a));
  }
  if (op === 'open' || op === 'switch') {
    if (a.temp) {
      const live = await tabs.query({ cookieStoreId: a.store });
      if (!exists || !live.length) throw Error('独立タブはすでに閉じられています。');
      return focusTab(live[0]);
    }
    const url = validate(a).url;
    if (a.store && !exists && !data?.recreate)
      throw Error('コンテナーがありません。再読み込みしてください。');
    if (!exists) await createStore(a, accounts);
    if (op === 'switch') {
      const matches = await tabs.query({ cookieStoreId: a.store });
      if (matches.length)
        return focusTab(matches.sort((a, b) => b.lastAccessed - a.lastAccessed)[0]);
    }
    await tabs.create({ cookieStoreId: a.store, url });
    return;
  }
  throw Error('不明な操作です。');
}
// One queue prevents a close event racing with Save or two simultaneous launches.
let queue = Promise.resolve();
function enqueue(message) {
  queue = queue
    .then(() => execute(message))
    .then(
      (result) => ({ result }),
      (err) => ({ error: err.message }),
    );
  return queue;
}
runtime.onMessage.addListener((message, sender) => {
  if (sender.url === dashboard) return enqueue(message);
});
browser.action.onClicked.addListener(show);
runtime.onInstalled.addListener(({ reason }) => {
  browser.menus.create({
    id: 'temp',
    contexts: ['link'],
    title: '新しい独立タブで開く',
    targetUrlPatterns: ['https://*/*', 'http://*/*'],
  });
  if (reason === 'install') show();
});
browser.menus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'temp' && !tab.incognito && /^https?:\/\//i.test(info.linkUrl))
    enqueue({ op: 'temp', data: { url: info.linkUrl } });
});
browser.commands.onCommand.addListener((name) => {
  if (name === 'independent') enqueue({ op: 'temp' });
});
tabs.onRemoved.addListener(() => enqueue({ op: 'cleanup' }));
runtime.onStartup.addListener(() => enqueue({ op: 'cleanup' }));
