const assert = require('node:assert/strict');
const { spawn, spawnSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { virtualPasskey } = require('../passkey-lab/virtual.cjs');
const { checkLinks } = require('./link-tabs.cjs');
const { markerWrites, verify } = require('./marker-lifecycle.cjs');
const { chromium } = require('playwright-core');

const [mode, binary, official] = process.argv.slice(2);
assert.ok(['stock', 'isolated'].includes(mode) && binary && official);
const isolated = mode === 'isolated';
const core = official === '--core-only';
const expectedVersion = core ? null : require(resolve(official, 'manifest.json')).version;
const liveTabs = process.env.PORTA_LIVE_TABS === '1';
const python = process.env.PYTHON || 'python3';
const tabKey = join(__dirname, 'tab_key.py');
if (liveTabs) {
  assert.equal(process.platform, 'linux', 'Live tab checks require Linux and a private xvfb-run');
  const check = spawnSync(python, [tabKey, '--check-only'], { encoding: 'utf8', timeout: 10000 });
  assert.ifError(check.error);
  assert.equal(check.status, 0, 'Private Xvfb preflight failed: ' + check.stderr);
}

const labels = ['a', 'b', 'plain'];
const page = fs.readFileSync(join(__dirname, 'page.js'));
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (labels.some((label) => req.url === '/' + label) || req.url === '/hop') {
    res.setHeader('Content-Type', 'text/html');
    return res.end('<!doctype html><title>Porta test</title><script src="/page.js"></script>');
  }
  if (req.url === '/page.js' || /^\/sw-[ab]\.js$/.test(req.url)) {
    res.setHeader('Content-Type', 'text/javascript');
    return res.end(
      req.url === '/page.js' ? page : 'self.oninstall = (e) => e.waitUntil(self.skipWaiting());',
    );
  }
  if (/^\/login\/[ab]$/.test(req.url) && req.method === 'POST') {
    res.setHeader(
      'Set-Cookie',
      'fixture=' + req.url.at(-1) + '; Path=/; HttpOnly; Max-Age=1800; SameSite=Strict',
    );
    return res.end();
  }
  if (req.url === '/link-cookie')
    return res.end(req.headers.cookie?.match(/(?:^|; )link=([a-z-]+)/)?.[1] || '');
  const action = req.url.match(/^\/link-cookie\/([a-z-]+)$/);
  if (action && req.method === 'POST') {
    res.setHeader('Set-Cookie', 'link=' + action[1] + '; Path=/; HttpOnly; SameSite=Strict');
    return res.end();
  }
  if (req.url === '/popup-return') {
    res.writeHead(302, { Location: 'http://localhost:' + server.address().port + '/b' });
    return res.end();
  }
  if (req.url === '/popup-cookie') {
    if (req.method === 'POST') {
      res.setHeader('Set-Cookie', 'popup=ok; Path=/; HttpOnly; SameSite=Strict; Max-Age=300');
    }
    return res.end(/(?:^|; )popup=ok(?:;|$)/.test(req.headers.cookie || '') ? 'ok' : '');
  }
  if (req.url === '/who')
    return res.end(req.headers.cookie?.match(/(?:^|; )fixture=([ab])(?:;|$)/)?.[1] || '');
  res.writeHead(404).end();
});

function extension(root) {
  const dir = join(root, 'probe');
  fs.mkdirSync(dir);
  fs.writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({
      name: 'Porta local control',
      version: '1.0',
      manifest_version: 3,
      permissions: ['storage', 'tabs', 'management'],
      background: { service_worker: 'probe.js' },
      content_scripts: [{ matches: ['http://localhost/*'], js: ['marker.js'], run_at: 'document_end' }],
    }),
  );
  fs.copyFileSync(join(__dirname, 'probe.js'), join(dir, 'probe.js'));
  fs.writeFileSync(
    join(dir, 'marker.js'),
    `
    if (['/a','/b','/plain'].includes(location.pathname)) {
      document.addEventListener('probe', async () => {
        const result = await chrome.runtime.sendMessage(document.body.dataset.command);
        document.body.dataset.result = JSON.stringify(result);
      });
      document.body.dataset.ready = 'yes';
    }`,
  );
  return dir;
}

async function inspect(page, command = 'read') {
  await page.waitForSelector('body[data-ready]', { state: 'attached', timeout: 10000 });
  return page.evaluate(async (command) => {
    document.body.dataset.command = command;
    delete document.body.dataset.result;
    document.dispatchEvent(new Event('probe'));
    for (let tick = 0; tick < 100; tick++) {
      if (document.body.dataset.result) return JSON.parse(document.body.dataset.result);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw Error('No extension response');
  }, command);
}

// Inspect the sender's exact tab ID. Several tabs can have identical URLs.
async function activeTab(page) {
  const {active} = await inspect(page, 'active');
  assert.equal(typeof active, 'boolean', 'Missing active tab confirmation');
  return active;
}

// A popup leaves localhost and redirects to the exact URL used by B.
// Its opener, not the destination, determines its storage partition.
async function checkPopup([a, b, plain], expected, port) {
  await a.bringToFront();
  const read = (tab) => tab.evaluate(() => fetch('/popup-cookie').then((r) => r.text()));
  for (const tab of [a, b, plain]) assert.equal(await read(tab), '');
  const [popup] = await Promise.all([
    a.waitForEvent('popup', { timeout: 10000 }),
    a.evaluate((port) => {
      const child = window.open('http://127.0.0.1:' + port + '/popup-return', '_blank', 'popup,width=520,height=640');
      if (!child) throw Error('Popup did not open');
      window.addEventListener('message', (e) => {
        if (e.source === child && e.origin === location.origin && e.data === 'done')
          document.body.dataset.returned = 'yes';
      });
    }, port),
  ]);
  try {
    await popup.waitForURL(b.url(), { timeout: 10000 });
    await verify(popup, 'popup after redirect', expected[0]);
    await popup.evaluate(async () => {
      const response = await fetch('/popup-cookie', { method: 'POST' });
      if (!response.ok) throw Error('Popup write failed');
      window.opener.postMessage('done', location.origin);
    });
    await a.waitForFunction(() => document.body.dataset.returned === 'yes', null, {
      polling: 100,
      timeout: 10000,
    });
  } finally {
    await popup.close();
  }
  await a.bringToFront();
  assert.equal(await read(a), 'ok');
  for (const other of [b, plain]) assert.equal(await read(other), isolated ? '' : 'ok');
  console.log('PASS', mode, 'popup redirect, opener callback and HttpOnly cookie scope');
}

// Exercise the browser command, not Playwright newPage or renderer key events.
// The helper refuses non-private displays and windows outside this child process.
function browserKeys(proc, profile, ...options) {
  return promisify(execFile)(python, [tabKey, '--browser-pid', String(proc.pid), '--profile', profile, ...options], {
    env: { ...process.env, PORTA_TEST_BROWSER_ARGV: JSON.stringify(proc.spawnargs) },
    timeout: 10000,
  });
}

function linksFrom(source, peer, expected, peerExpected, proc, profile, temporary = false) {
  return checkLinks({ source, peer, expected, peerExpected, server, inspect, verify, temporary, isolated,
    menu: liveTabs ? () => browserKeys(proc, profile, '--link-menu') : undefined });
}

async function checkLiveTabs(browser, proc, profile, tabs, expected, origin, baseline, writes) {
  const [a, b, plain] = tabs;
  const opened = [];
  const allPages = () => browser.contexts().flatMap((context) => context.pages());
  async function openTab() {
    await plain.bringToFront();
    const before = new Set(allPages());
    const [tab] = await Promise.all([
      plain.context().waitForEvent('page', { timeout: 10000 }),
      browserKeys(proc, profile),
    ]);
    opened.push(tab);
    assert.deepEqual(allPages().filter((page) => !before.has(page)), [tab], 'Ctrl+T must open one tab');
    await tab.goto(origin + '/plain', { waitUntil: 'domcontentloaded', timeout: 10000 });
    return tab;
  }
  async function originalTabs(stockValue) {
    for (const [i, tab] of tabs.entries())
      await verify(tab, 'original ' + labels[i] + ' after Ctrl+T', isolated ? expected[i] : stockValue);
  }
  async function sharedExtension(extra) {
    const current = await Promise.all([...tabs, ...extra].map((tab) => inspect(tab)));
    const ids = current.map((item) => item.id).sort((a, b) => a - b);
    assert.equal(new Set(ids).size, current.length);
    for (const item of current) {
      assert.equal(item.previous, 'shared', 'New tabs must share extension settings');
      assert.equal(item.windowId, baseline.windowId, 'New tabs must use the original window');
      assert.equal(item.official, baseline.official);
      assert.deepEqual(item.ids, ids);
    }
  }
  try {
    const first = await openTab();
    const second = await openTab();
    for (const tab of [first, second]) await verify(tab, 'new independent tab', isolated ? null : 'b');
    await originalTabs('b');
    await sharedExtension([first, second]);
    await writes.save(first, 'a');
    await verify(first, 'new first after write', 'a');
    await verify(second, 'new second after first write', isolated ? null : 'a');
    await originalTabs('a');
    await writes.save(second, 'b');
    await verify(first, 'new first after second write', isolated ? 'a' : 'b');
    await verify(second, 'new second after write', 'b');
    await originalTabs('b');
    await linksFrom(first, second, isolated ? 'a' : 'b', 'b', proc, profile, true);
    await virtualPasskey(first, second, activeTab);
    await first.bringToFront();
    const hopURL = new URL('/hop', origin);
    hopURL.hostname = '127.0.0.1';
    const hop = await first.goto(hopURL.href, { waitUntil: 'domcontentloaded', timeout: 10000 });
    assert.equal(hop.status(), 200);
    await first.goto(origin + '/plain', { waitUntil: 'domcontentloaded', timeout: 10000 });
    assert.equal(first.url(), second.url(), 'Live tabs must return to the identical URL');
    await verify(first, 'new first after cross-site return', isolated ? 'a' : 'b');
    await verify(second, 'new second after peer cross-site return', 'b');
    await sharedExtension([first, second]);
    for (const tab of [first, second])
      await tab.reload({ waitUntil: 'domcontentloaded', timeout: 10000 });
    await verify(first, 'new first after reload', isolated ? 'a' : 'b');
    await verify(second, 'new second after reload', 'b');
    await originalTabs('b');
    await sharedExtension([first, second]);
    await first.close();
    const replacement = await openTab();
    await verify(replacement, 'new tab after closing first', isolated ? null : 'b');
    await verify(second, 'surviving tab after replacement', 'b');
    await originalTabs('b');
    await sharedExtension([second, replacement]);
    console.log(
      'PASS', mode,
      isolated ? 'independent tabs succeeded' : 'shared storage observed (stock control)',
      'real Ctrl+T: five storage markers, cross-site return, reload, shared extension, virtual passkey sync, fresh replacement',
    );
  } finally {
    for (const tab of opened.reverse()) if (!tab.isClosed()) await tab.close();
  }
  // Stock must retain b for the existing restart assertions.
  await originalTabs('b');
}

async function run(root, control, restart) {
  const profile = join(root, 'profile');
  const port = server.address().port;
  const origin = 'http://localhost:' + port;
  const active = join(profile, 'DevToolsActivePort');
  fs.rmSync(active, { force: true });
  const dirs = core ? control : [control, resolve(official)].join(',');
  const proc = spawn(
    liveTabs ? fs.realpathSync(binary) : resolve(binary),
    [
      '--user-data-dir=' + profile,
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      // Only for this disposable test window. Covering the window on Windows
      // must not suspend the selected test tab while the popup closes.
      '--disable-backgrounding-occluded-windows',
      '--disable-background-mode',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      '--proxy-server=http://127.0.0.1:1',
      '--disable-extensions-except=' + dirs,
      '--load-extension=' + dirs,
      ...(isolated ? ['--porta-lab-port=' + port] : []),
      ...(liveTabs ? ['--porta-independent-tabs', '--ozone-platform=x11'] : []),
      ...labels.map((id) => origin + '/' + id),
    ],
    { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const exit = once(proc, 'exit');
  let log = '';
  proc.stderr.on('data', (data) => {
    log = (log + data).slice(-3000);
  });
  try {
    // On Windows the file exists before Chromium has released its write lock.
    let endpoint;
    for (let i = 0; i < 250; i++) {
      if (proc.exitCode !== null || proc.signalCode) throw Error('Browser stopped at startup');
      try {
        const [port, path] = fs.readFileSync(active, 'utf8').split(/\r?\n/);
        if (/^\d+$/.test(port) && path?.startsWith('/devtools/browser/')) {
          endpoint = 'http://127.0.0.1:' + Number(port);
          break;
        }
      } catch (error) {
        if (!['ENOENT', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      }
      await sleep(100);
    }
    assert.ok(endpoint, 'Browser startup timeout');
    const browser = await chromium.connectOverCDP(endpoint, { timeout: core ? 12000 : 30000, noDefaults: true });
    const pages = () =>
      labels.map((id) =>
        browser
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => p.url() === origin + '/' + id),
      );
    for (let i = 0; i < 150 && !pages().every(Boolean); i++) await sleep(100);
    const tabs = pages();
    assert.ok(tabs.every(Boolean), 'Expected three startup tabs');
    const [a, b, plain] = tabs;
    const expected = isolated ? ['a', 'b', null] : ['b', 'b', 'b'];
    const info = [];
    for (const [i, tab] of tabs.entries()) {
      await tab.bringToFront();
      await tab.waitForLoadState('domcontentloaded', { timeout: 10000 });
      // Read the first document before any retry. A storage mismatch must
      // fail immediately even if the content script hasn't attached yet.
      await verify(tab, 'startup ' + labels[i], restart ? expected[i] : null);
      try {
        await tab.waitForSelector('body[data-ready]', { state: 'attached', timeout: 4000 });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        console.log('Control not attached on startup, reloading once:', labels[i]);
        await tab.reload({ waitUntil: 'domcontentloaded', timeout: 10000 });
        assert.equal(tab.url(), origin + '/' + labels[i]);
      }
      info.push(await inspect(tab, tab === a && !restart ? 'write' : 'read'));
    }
    const ids = info.map((t) => t.id).sort((a, b) => a - b);
    assert.equal(new Set(ids).size, 3);
    for (const t of info) {
      assert.deepEqual(t.ids, ids);
      assert.equal(t.windowId, info[0].windowId);
      assert.equal(t.officialVersion, expectedVersion);
      if (core) assert.equal(t.official, null);
      else assert.ok(t.official && t.official === info[0].official);
      assert.equal(t.previous, t === info[0] && !restart ? null : 'shared');
    }
    if (!core) {
      const targets = await fetch(endpoint + '/json/list').then((res) => res.json());
      const worker = 'chrome-extension://' + info[0].official + '/background/background.js';
      assert.equal(targets.filter((t) => t.type === 'service_worker' && t.url === worker).length, 1);
    }
    console.log(
      'PASS',
      mode,
      browser.version(),
      restart ? 'restart' : 'fresh',
      '3 standard tabs, 1 window, shared control extension',
      core ? '(control only)' : '1 official worker',
    );
    const writes = markerWrites();
    if (!restart) {
      for (const tab of tabs) await verify(tab, 'fresh', null);
      await writes.save(a, 'a');
      await verify(a, 'A', 'a');
      await verify(b, 'B after A', isolated ? null : 'a');
      await verify(plain, 'default after A', isolated ? null : 'a');
      await writes.save(b, 'b');
    }
    for (const [i, tab] of tabs.entries()) await verify(tab, labels[i], expected[i]);
    // A user can navigate both tabs to the exact same URL. A destination
    // must never switch the calling tab to the partition of its peer.
    await a.bringToFront();
    await a.goto(b.url());
    assert.equal(a.url(), b.url());
    await verify(a, 'A at B URL', expected[0]);
    await verify(b, 'B at B URL', expected[1]);
    const sameURL = await inspect(a);
    assert.equal(sameURL.id, info[0].id);
    assert.deepEqual(sameURL.ids, ids);
    const hop = await a.goto('http://127.0.0.1:' + port + '/hop');
    assert.equal(hop.status(), 200);
    await a.goto(origin + '/a');
    await verify(a, 'cross-site return', expected[0]);
    assert.equal((await inspect(a)).previous, 'shared');
    console.log(
      'PASS',
      mode,
      'site markers (A,B,default)',
      JSON.stringify(expected),
      'including identical URLs and cross-site return',
    );
    if (!restart) {
      await linksFrom(a, b, expected[0], expected[1], proc, profile);
      await checkPopup(tabs, expected, port);
      for (const tab of [a, b]) await virtualPasskey(tab, tab, activeTab);
      await virtualPasskey(a, b, activeTab);
      for (const [i, tab] of tabs.entries()) await verify(tab, labels[i], expected[i]);
      if (liveTabs)
        await checkLiveTabs(browser, proc, profile, tabs, expected, origin, info[0], writes);
      const elapsed = await writes.settle();
      for (const [i, tab] of tabs.entries())
        await verify(tab, 'before close ' + labels[i], expected[i]);
      console.log('Porta storage before close: all five markers checked after', elapsed, 'ms');
    }
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.close').catch(() => {});
    const [code] = await Promise.race([
      exit,
      once(AbortSignal.timeout(15000), 'abort').then(() => {
        throw Error('Browser shutdown timeout');
      }),
    ]);
    assert.equal(code, 0);
  } catch (error) {
    if (proc.exitCode === null && !proc.signalCode) {
      proc.kill();
      await exit;
    }
    console.error(
      log
        .split('\n')
        .filter((l) => /FATAL|Check failed|sandbox/.test(l))
        .slice(-3),
    );
    throw error;
  }
}

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'porta-tabs-')));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const control = extension(root);
    for (const restart of [false, true]) await run(root, control, restart);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
