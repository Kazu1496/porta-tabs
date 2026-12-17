// Run only through run.py, with a fresh user data directory and no real accounts.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { boot } = require('../../desktop/main');
const { mode, root } = JSON.parse(process.env.PORTA_EXTENSION_LAB);
app.setPath('userData', join(root, mode));
const fixture = 'https://passkey.example.test/';
app.on('session-created', (ses) => {
  ses.protocol.handle('https', (req) =>
    req.url === fixture
      ? new Response(
          '<!doctype html><title>Passkey fixture</title><form><input autocomplete="username"></form>',
          { headers: { 'Content-Type': 'text/html' } },
        )
      : new Response(null, { status: 403 }),
  );
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (req, cb) => cb({ cancel: req.url !== fixture }),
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
  if (mode === 'adapter' || mode === 'namespaces') {
    const { ElectronChromeExtensions } = require('electron-chrome-extensions');
    const extensions = new ElectronChromeExtensions({ session: ses });
    extensions.addTab(wc, win);
  }
  if (mode === 'namespaces')
    ses.registerPreloadScript({
      type: 'service-worker',
      filePath: join(__dirname, 'namespace.cjs'),
    });
  const errors = new Set();
  let initialized = false,
    nativeDenied = false;
  const states = [];
  ses.serviceWorkers.on('running-status-changed', ({ runningStatus }) =>
    states.push(runningStatus),
  );
  ses.serviceWorkers.on('console-message', (_, d) => {
    if (d.message.includes('Finished initializing 1Password')) initialized = true;
    if (d.message.includes('Access to the native messaging host was disabled')) nativeDenied = true;
    if (d.message.includes('Uncaught TypeError'))
      errors.add(d.message.match(/reading '(\w+)'/)?.[1] || 'TypeError');
  });
  const ext = await ses.extensions.loadExtension(join(root, 'unpacked'));
  assert.equal(ext.version, require(join(root, 'unpacked', 'manifest.json')).version);
  await wc.loadURL(fixture);
  assert.equal(wc.getTitle(), 'Passkey fixture');
  const popup = await extensionPage(ses, ext.url + ext.manifest.action.default_popup);
  // A loaded manifest alone does not establish worker readiness.
  for (let i = 0; i < 150 && !errors.size && !states.includes('running'); i++) await sleep(100);
  await sleep(3000);
  const popupSignIn = await popup.webContents.executeJavaScript(
    `/sign in|サインイン/i.test(document.body.innerText)`,
  );
  // No accounts or secrets. This distinguishes a working native fallback
  // from a stalled WebAuthn request; it does not exercise an actual vault.
  let virtualPasskey = 'not tested';
  if (mode === 'namespaces' && states.includes('running')) {
    const debug = wc.debugger;
    debug.attach();
    try {
      await debug.sendCommand('WebAuthn.enable');
      await debug.sendCommand('WebAuthn.addVirtualAuthenticator', {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      virtualPasskey = await wc.executeJavaScript(
        `(async()=>{
        const bytes=()=>crypto.getRandomValues(new Uint8Array(32));
        const created=await navigator.credentials.create({publicKey:{
          challenge:bytes(),rp:{id:location.hostname,name:'Test'},
          user:{id:bytes(),name:'Fixture',displayName:'Fixture'},
          pubKeyCredParams:[{type:'public-key',alg:-7}],timeout:10000
        }});
        const assertion=await navigator.credentials.get({publicKey:{
          challenge:bytes(),rpId:location.hostname,
          allowCredentials:[{type:'public-key',id:created.rawId}],timeout:10000
        }});
        return assertion.id===created.id?'passed':'failed';
      })().catch(()=> 'failed')`,
        true,
      );
    } finally {
      debug.detach();
    }
  }
  const result = {
    mode,
    os: process.platform,
    electron: process.versions.electron,
    extension: ext.version,
    initialized,
    nativeDenied,
    popupSignIn,
    virtualPasskey,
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
