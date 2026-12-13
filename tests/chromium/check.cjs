// Only test a newly created browser with synthetic accounts on loopback.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { chromium } = require('playwright-core');

const [binary, unpacked] = process.argv.slice(2);
const compare = process.argv.includes('--compare');
const files = {
  '/sidebar': [join(__dirname, 'sidebar.html'), 'text/html'],
  '/style.css': [join(__dirname, '../../app/style.css'), 'text/css'],
  '/porta.svg': [join(__dirname, '../../app/icons/porta.svg'), 'image/svg+xml'],
};
const site = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (Object.hasOwn(files, req.url)) {
    const [path, type] = files[req.url];
    res.setHeader('Content-Type', type + '; charset=utf-8');
    return res.end(fs.readFileSync(path));
  }
  if (['/a', '/b'].includes(req.url)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(`<!doctype html><title>Porta fixture</title><html lang="ja">
  <style>body{background:#f6f7fb;color:#202239;font:16px system-ui;margin:10%}main{padding:3em;background:white;border-radius:20px}small{color:#6054cd;font-weight:bold}h1{font-size:28px}p{color:#596177}</style>
  <main><small>localhost</small><h1>テストアカウント</h1>
  <p id="status">ログインしていません</p><button id="signin">ログイン</button></main>
  <script>
  const render=()=>document.querySelector('#status').textContent=localStorage.getItem('sample')||'ログインしていません';
  render();
  document.querySelector('#signin').onclick=async()=>{
    const id=location.pathname.slice(1);
    await fetch('/login/'+id,{method:'POST'});
    localStorage.setItem('sample',id);render();
  }
  </script></html>`);
  }
  if (req.method === 'POST' && /^\/login\/[ab]$/.test(req.url)) {
    res.setHeader(
      'Set-Cookie',
      'sample=' + req.url.at(-1) + '; Max-Age=600; Path=/; HttpOnly; SameSite=Strict',
    );
    return res.end();
  }
  if (req.url === '/who')
    return res.end(req.headers.cookie?.match(/(?:^|; )sample=([ab])(?:;|$)/)?.[1] || '');
  res.writeHead(404).end();
});

// On macOS and Linux the manifest can live entirely inside the temporary
// user data directory. Avoid writing to the Windows registry.
const testNative = ['darwin', 'linux'].includes(process.platform);
function installEcho(root, dir) {
  const host = join(root, 'echo.py');
  fs.copyFileSync(join(__dirname, 'echo.py'), host);
  fs.chmodSync(host, 0o700);
  // Chromium derives an unpacked extension's ID from its absolute path.
  const id = createHash('sha256')
    .update(dir)
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, (n) => 'abcdefghijklmnop'[parseInt(n, 16)]);
  const folder = join(root, 'profile', 'NativeMessagingHosts');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    join(folder, 'org.porta.lab.json'),
    JSON.stringify({
      name: 'org.porta.lab',
      description: 'Porta test fixture',
      type: 'stdio',
      path: host,
      allowed_origins: ['chrome-extension://' + id + '/'],
    }),
  );
}

function control(root) {
  const dir = join(root, 'control');
  fs.mkdirSync(dir);
  fs.writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({
      name: 'Porta extension scope',
      version: '1.0',
      manifest_version: 3,
      permissions: ['storage', 'management', 'tabs', ...(testNative ? ['nativeMessaging'] : [])],
      content_scripts: [{ matches: ['http://localhost/*'], js: ['marker.js'] }],
      background: { service_worker: 'scope.js' },
    }),
  );
  fs.writeFileSync(
    join(dir, 'scope.js'),
    `
 chrome.runtime.onMessage.addListener((id,sender,reply)=>{
   (async()=>{
     const previous=(await chrome.storage.local.get('sample')).sample||'empty';
     if(previous==='empty')await chrome.storage.local.set({sample:id});
     const installed=(await chrome.management.getAll()).some(x=>x.enabled && x.version==='8.12.48.25' && x.name.includes('1Password'));
     const native = ${testNative} ?
       (await chrome.runtime.sendNativeMessage('org.porta.lab',{tab:id})).received : null;
     const tab = sender.tab.id;
     const api = {
       byId: (await chrome.tabs.get(tab)).id === tab,
       listed: (await chrome.tabs.query({})).some(t => t.id === tab),
       windows: (await chrome.windows.getAll()).length,
       current: await chrome.windows.getCurrent().then(() => true, () => false)
     };
     reply({previous, installed, native, api});
   })().catch(()=>reply({error:true}));
   return true;
 });`,
  );
  fs.writeFileSync(
    join(dir, 'marker.js'),
    `
 if(['/a','/b'].includes(location.pathname)){
   chrome.runtime.sendMessage(location.pathname.slice(1)).then(result=>{
     document.documentElement.dataset.scope=JSON.stringify(result);
   });
 }`,
  );
  if (testNative) installEcho(root, dir);
  return dir;
}
async function freePort() {
  const s = createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}
async function virtualPasskey(page) {
  const debug = await page.context().newCDPSession(page);
  try {
    await debug.send('WebAuthn.enable');
    await debug.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    return await page.evaluate(async () => {
      const bytes = () => crypto.getRandomValues(new Uint8Array(32));
      const created = await navigator.credentials.create({
        publicKey: {
          challenge: bytes(),
          rp: { name: 'Test' },
          user: { id: bytes(), name: 'Test', displayName: 'Test' },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          timeout: 8000,
        },
      });
      const auth = await navigator.credentials.get({
        publicKey: {
          challenge: bytes(),
          timeout: 8000,
          allowCredentials: [{ type: 'public-key', id: created.rawId }],
        },
      });
      return created.id === auth.id;
    });
  } finally {
    await debug.detach();
  }
}
async function observe(root, dir, restart) {
  const profile = join(root, 'profile');
  const port = await freePort();
  const origin = 'http://localhost:' + site.address().port;
  const args = [
    ...(compare ? ['--porta-compare'] : []),
    '--porta-root=' + profile,
    '--porta-port=' + site.address().port,
    '--remote-debugging-port=' + port,
    '--disable-background-networking',
    '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:1',
    '--load-extension=' + dir + ',' + unpacked,
  ];
  const proc = spawn(binary, args, { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (data) => {
    stderr = (stderr + data).slice(-5000);
  });
  const exit = once(proc, 'exit');
  try {
    const endpoint = 'http://127.0.0.1:' + port;
    for (let i = 0; i < 180; i++) {
      if (proc.exitCode !== null || proc.signalCode)
        throw Error('Early exit: ' + (proc.signalCode || proc.exitCode));
      if (
        await fetch(endpoint + '/json/version').then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      await sleep(150);
    }
    const browser = await chromium.connectOverCDP(endpoint, { timeout: 10000, noDefaults: true });
    const pages = () => browser.contexts().flatMap((c) => c.pages());
    const pick = (name) => pages().find((p) => p.url() === origin + '/' + name);
    for (let i = 0; i < 120 && !(pick('sidebar') && pick('a') && pick('b')); i++) await sleep(100);
    const ui = pick('sidebar'),
      a = pick('a'),
      b = pick('b');
    assert.ok(ui && a && b, 'Expected sidebar and two tabs');
    console.log('Engine', browser.version(), 'restart', restart);
    const select = async (id) => {
      await ui.locator('#' + id).click({ timeout: 5000 });
      await ui.waitForFunction((expected) => document.body.dataset.drawn === expected, id, {
        timeout: 6000,
      });
    };
    const state = (p) =>
      p.evaluate(async () => [
        await fetch('/who').then((r) => r.text()),
        localStorage.getItem('sample'),
      ]);
    const login = async (p, id) => {
      await p.locator('#signin').click({ timeout: 5000 });
      await p.waitForFunction((v) => localStorage.getItem('sample') === v, id, { timeout: 5000 });
    };
    await select('a');
    if (!restart) {
      assert.deepEqual(await state(a), ['', null]);
      await login(a, 'a');
    }
    assert.deepEqual(await state(a), ['a', 'a']);
    await select('b');
    if (!restart) {
      assert.deepEqual(await state(b), ['', null]);
      await login(b, 'b');
    }
    assert.deepEqual(await state(b), ['b', 'b']);
    await select('a');
    assert.deepEqual(await state(a), ['a', 'a']);
    console.log('PASS sidebar switching, HttpOnly cookie and localStorage isolation');
    if (!restart) {
      assert.equal(await virtualPasskey(a), true);
      console.log('PASS virtual WebAuthn creation and assertion');
    }
    const scope = async (p) => {
      await p.waitForFunction(() => document.documentElement.dataset.scope, null, {
        timeout: 12000,
        polling: 100,
      });
      return p.evaluate(() => JSON.parse(document.documentElement.dataset.scope));
    };
    const result = { a: await scope(a), b: await scope(b) };
    // There are only two unpacked extensions in the temporary profile.
    // The control worker is scope.js and the pinned 1Password worker is background/background.js.
    for (let attempt = 0; attempt < 60; attempt++) {
      const targets = await fetch(endpoint + '/json/list').then((r) => r.json());
      result.workers = targets.filter(
        (t) =>
          t.type === 'service_worker' &&
          t.url.startsWith('chrome-extension://') &&
          t.url.endsWith('/background/background.js'),
      ).length;
      if (result.workers >= 2) break;
      await sleep(150);
    }
    console.log('EXTENSIONS', JSON.stringify(result));
    // Report the API differences independently of the storage checks.
    for (const item of [result.a, result.b]) {
      assert.equal(item.api?.byId, true);
      delete item.api;
    }
    assert.deepEqual(result.a, {
      previous: restart ? 'a' : 'empty',
      installed: true,
      native: testNative ? 'a' : null,
    });
    assert.deepEqual(result.b, {
      previous: restart ? 'b' : 'empty',
      installed: true,
      native: testNative ? 'b' : null,
    });
    assert.ok(result.workers >= 2, 'Missing 1Password service workers');
    await ui
      .locator('#finish')
      .click({ timeout: 5000, noWaitAfter: true })
      .catch((err) => {
        if (!ui.isClosed()) throw err;
      });
    const timer = AbortSignal.timeout(15000);
    const [code] = await Promise.race([
      exit,
      once(timer, 'abort').then(() => {
        throw Error('Shutdown timeout');
      }),
    ]);
    assert.equal(code, 0);
  } catch (err) {
    console.error(
      stderr
        .split('\n')
        .filter((l) => /FATAL|ERROR|Check failed/.test(l) && !l.includes('dbus'))
        .slice(-8)
        .map((l) => l.slice(0, 200)),
    );
    if (proc.exitCode === null && !proc.signalCode) {
      proc.kill();
      await exit;
    }
    throw err;
  }
}
(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'porta-cef-')));
  try {
    site.listen(0, '127.0.0.1');
    await once(site, 'listening');
    const dir = control(root);
    await observe(root, dir, false);
    await observe(root, dir, true);
    console.log('PASS persisted both independent profiles after browser restart');
  } finally {
    site.closeAllConnections();
    site.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
