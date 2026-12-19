// The same localhost origin is opened in shared and separate browser contexts.
// A real Chromium partition build is tested independently by tests/partitions.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { chromium } = require('playwright-core');

async function scenario(browser, separate, shell = false) {
  const server = spawn('python3', ['-B', '-c',
    'from workspace import serve\nwith serve(' + (separate ? 'True' : 'False') +
    ', shell=' + (shell ? 'True' : 'False') + ') as host:\n print(host, flush=True)\n input()'],
    { cwd: __dirname, stdio: ['pipe', 'pipe', 'inherit'] });
  const done = once(server, 'exit');
  try {
    const lines = createInterface({ input: server.stdout });
    const [host] = await Promise.race([once(lines, 'line'), done.then(() => { throw Error('Home did not start'); })]);
    const origin = 'http://' + host;
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const a = await context.newPage();
    const b = separate ? await browser.newPage({ viewport: {width: 375, height: 710} }) : await a.context().newPage();
    for (const p of [a, b]) {
      p.setDefaultTimeout(12000);
      await p.route(/^https:/, route => route.abort());
    }
    if (shell && !separate) await a.clock.install();
    await a.goto(origin + '/a');
    assert.ok(await a.locator('#destination').isDisabled());
    if (shell) await a.getByText('起動しています').waitFor();
    assert.equal(await a.getByText('起動しています').isVisible(),shell);
    if (shell && !separate) {
      await a.clock.fastForward(15000);
      assert.equal(await a.locator('#status').isVisible(),true);
      assert.equal(await a.locator('#destination').isEnabled(),false);
    }
    await b.goto(origin + '/b');
    for (const p of [a, b]) {
      await p.locator(separate ? '#status[data-ready]' : '#status[data-blocked]').waitFor();
      assert.equal(await p.locator('#destination').isEnabled(), separate);
      assert.equal(await p.locator('#entry button').isEnabled(), separate);
      if (shell) {
        assert.equal(await p.getByText('起動しています').isVisible(),false);
        assert.equal(await p.locator('#strip,#controls,#address,#drawer').count(), 0);
        assert.equal(await p.title(), separate ? (p === a ? '個人用' : '仕事用') + ' — Porta' : 'Porta');
      } else {
        for (const control of ['#address', '#newSite', '#keep'])
          assert.equal(await p.locator(control).isEnabled(), separate);
      }
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await p.evaluate(() => document.cookie), '');
    }
    if (separate) {
      for (const input of ['javascript:alert(0)', 'https://reader:dummy@example.com', 'file:///test', 'http://example.com']) {
        await a.locator('#destination').fill(input);
        await a.locator('#entry button').click();
        await a.locator('#error').waitFor();
        assert.match(await a.locator('#error').innerText(), /HTTPS/);
        assert.equal(a.url(), origin + '/a');
      }
    }
    if (separate && !shell) {
      await a.locator('html[data-strip]').waitFor({state:'attached'});
      await a.locator('#quick').fill('仕事');
      assert.deepEqual(await a.locator('.siteTitle').allTextContents(), ['仕事用']);
      await a.locator('#quick').fill('');
      await a.locator('.fold').first().click();
      assert.deepEqual(await a.locator('.siteTitle').allTextContents(), ['個人用']);
      await a.locator('.fold').first().click();
      await a.locator('#newSite').click();
      await a.locator('#siteName').fill('資料');
      await a.locator('#siteUrl').fill('javascript:alert(1)');
      await a.locator('#saveSite .primary').click();
      await a.locator('#saveError').waitFor();
      await a.locator('#siteUrl').fill('example.org');
      await a.locator('#saveSite .primary').click();
      await a.locator('.siteTitle', {hasText:'資料'}).waitFor();
      await a.locator('.dismiss').click();
      await a.locator('#preferences').click();
      const setup = a.getByRole('dialog', {name:'1Password 設定'});
      await setup.getByRole('button', {name:'閉じる'}).click();
      assert.equal(context.pages().length, 1);
      await a.getByRole('button', {name:'1Password', exact:true}).click();
      await a.evaluate(() => {
        window.opened = [];
        window.open = (...args) => window.opened.push(args);
      });
      await setup.getByRole('button', {name:'公式ストアを開く'}).click();
      assert.deepEqual(await a.evaluate(() => window.opened), [
        ['https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa', '_blank', 'noopener,noreferrer'],
      ]);
      assert.equal(a.url(), origin + '/a');
      await b.locator('#drawer').click();
      await b.locator('#quick').waitFor();
      await b.keyboard.press('Escape');
      await b.locator('#quick').waitFor({ state:'hidden' });
      if (process.env.PORTA_HOME_SCREENSHOT) await a.screenshot({path:process.env.PORTA_HOME_SCREENSHOT});
      await b.reload();
      await b.locator('#status[data-ready]').waitFor();
      for (const [p, input, url] of [[a, 'example.org/path','https://example.org/path'],
                                    [b, 'タブ 分離','https://www.google.com/search?q='+encodeURIComponent('タブ 分離')]]) {
        const selector = p === a ? '#address' : '#destination';
        await p.locator(selector).fill(input);
        const [request] = await Promise.all([
          p.waitForRequest(req => req.isNavigationRequest()),
          p.locator(selector).press('Enter'),
        ]);
        assert.equal(request.url(), url);
        assert.equal(request.headers().referer, undefined);
      }
    }
    if (shell && separate) {
      let resume;
      const waiting = new Promise(resolve => { resume = resolve; });
      await a.route(origin + '/check/a', async route => {
        await waiting;
        await route.continue();
      }, {times:1});
      await a.reload();
      assert.equal(await a.locator('#status').isVisible(),true);
      assert.equal(await a.locator('#destination').isVisible(),true);
      assert.equal(await a.locator('#destination').isDisabled(),true);
      assert.equal(await a.locator('#startup').isVisible(),false);
      resume();
      await a.locator('#status[data-ready]').waitFor();
      assert.equal(await a.locator('#strip,#controls').count(), 0);
      await b.locator('#destination').fill('タブ 分離');
      const [search] = await Promise.all([
        b.waitForRequest(req => req.isNavigationRequest()),
        b.locator('#destination').press('Enter'),
      ]);
      assert.equal(search.url(), 'https://www.google.com/search?q=' + encodeURIComponent('タブ 分離'));
      assert.equal(search.headers().referer, undefined);
      await a.locator('#destination').fill('example.org/path');
      const [request] = await Promise.all([
        a.waitForRequest(req => req.isNavigationRequest()),
        a.locator('#entry button').click(),
      ]);
      assert.equal(request.url(), 'https://example.org/path');
      assert.equal(request.headers().referer, undefined);
    }
    console.log('PASS home', shell ? 'native template' : 'legacy template', separate ? 'separate contexts, reload, address and search' : 'shared context blocked');
    await a.context().close();
    if (separate) await b.context().close();
  } finally {
    server.stdin.end('\n');
    await done;
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[2], chromiumSandbox: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--proxy-server=http://127.0.0.1:1'] });
  try {
    for (const shell of [false, true])
      for (const separate of [false, true]) await scenario(browser, separate, shell);
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
