// Run only through run.py, with a fresh user data directory and no real accounts.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { boot } = require('../../desktop/main');
const { mode, root } = JSON.parse(process.env.PORTA_EXTENSION_LAB);
app.setPath('userData', join(root, mode));
app.on('session-created', (ses) => {
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_, cb) => cb({ cancel: true }),
  );
});
app.on('web-contents-created', (_, wc) => wc.setWindowOpenHandler(() => ({ action: 'deny' })));

async function extensionPage(ses, url) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL(url);
  return win;
}
async function control(tabs) {
  // No real extension data: operate on our own minimal MV3 extension.
  const dir = join(root, 'control-extension');
  mkdirSync(dir);
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'Porta storage check',
      version: '1.0',
      permissions: ['storage'],
      background: { service_worker: 'worker.js', type: 'module' },
    }),
  );
  writeFileSync(join(dir, 'page.html'), '<!doctype html><title>Porta</title>');
  writeFileSync(
    join(dir, 'worker.js'),
    "chrome.runtime.onMessage.addListener((msg, sender, send) => send('ready'));",
  );
  function fresh() {
    tabs.temp();
    return tabs.items.get(tabs.current).wc.session;
  }
  const a = fresh(),
    b = fresh();
  assert.notEqual(a, b);
  const ext = await a.extensions.loadExtension(dir);
  assert.equal(b.extensions.getExtension(ext.id), null);
  const second = await b.extensions.loadExtension(dir);
  assert.equal(second.id, ext.id);
  const url = 'https://isolated.example.test/';
  await a.cookies.set({ url, name: 'fixture', value: 'a', secure: true });
  assert.equal((await a.cookies.get({ url }))[0].value, 'a');
  assert.equal((await b.cookies.get({ url })).length, 0);
  const x = await extensionPage(a, ext.url + 'page.html');
  const y = await extensionPage(b, ext.url + 'page.html');
  const run = (win, code) => win.webContents.executeJavaScript(code);
  for (const win of [x, y])
    assert.equal(await run(win, "chrome.runtime.sendMessage('ping')"), 'ready');
  await run(x, "chrome.storage.local.set({marker:'a'})");
  const read = (win) => run(win, "chrome.storage.local.get('marker').then(r=>r.marker||'empty')");
  assert.equal(await read(x), 'a');
  assert.equal(await read(y), 'empty');
  await run(y, "chrome.storage.local.set({marker:'b'})");
  assert.equal(await read(y), 'b');
  assert.equal(await read(x), 'a');
  console.log(
    'CONTROL: MV3 workers responded in both Porta tabs; installation, cookies and chrome.storage.local are session-scoped.',
  );
}
async function probe(tabs, win) {
  tabs.temp();
  const wc = tabs.items.get(tabs.current).wc;
  const ses = wc.session;
  if (mode === 'adapter') {
    const { ElectronChromeExtensions } = require('electron-chrome-extensions');
    const extensions = new ElectronChromeExtensions({ session: ses });
    extensions.addTab(wc, win);
  }
  const errors = new Set();
  const states = [];
  ses.serviceWorkers.on('running-status-changed', ({ runningStatus }) =>
    states.push(runningStatus),
  );
  ses.serviceWorkers.on('console-message', (_, d) => {
    if (d.message.includes('Uncaught TypeError'))
      errors.add(d.message.match(/reading '(\w+)'/)?.[1] || 'TypeError');
  });
  const ext = await ses.extensions.loadExtension(join(root, 'unpacked'));
  assert.equal(ext.version, '8.12.48.25');
  const popup = await extensionPage(ses, ext.url + ext.manifest.action.default_popup);
  // A loaded manifest alone does not establish worker readiness.
  for (let i = 0; i < 150 && !errors.size && !states.includes('running'); i++) await sleep(100);
  await sleep(1500);
  const result = {
    mode,
    os: process.platform,
    electron: process.versions.electron,
    extension: ext.version,
    storeIdPreserved: ext.id === 'aeblfdkhhhdcdjpifhhbdiojplfjncoa',
    states,
    errors: [...errors],
    workers: Object.keys(ses.serviceWorkers.getAllRunning()).length,
    popupTextPresent: await popup.webContents.executeJavaScript(
      'document.body.innerText.trim().length>0',
    ),
  };
  console.log('OBSERVATION ' + JSON.stringify(result));
  assert.ok(states.length || errors.size, 'No worker events observed');
}
app
  .whenReady()
  .then(async () => {
    const { tabs, win } = await boot({ find: () => false });
    if (mode === 'control') await control(tabs);
    else await probe(tabs, win);
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
