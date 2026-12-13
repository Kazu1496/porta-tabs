// The same localhost origin is opened in shared and separate browser contexts.
// A real Chromium partition build is tested independently by tests/partitions.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { chromium } = require('playwright-core');

async function scenario(browser, separate) {
  const server = spawn('python3', ['-B', '-c',
    'from workspace import serve\nwith serve(' + (separate ? 'True' : 'False') +
    ') as host:\n print(host, flush=True)\n input()'],
    { cwd: __dirname, stdio: ['pipe', 'pipe', 'inherit'] });
  const done = once(server, 'exit');
  try {
    const lines = createInterface({ input: server.stdout });
    const [host] = await Promise.race([once(lines, 'line'), done.then(() => { throw Error('Home did not start'); })]);
    const origin = 'http://' + host;
    const context = await browser.newContext({ viewport: { width: 1050, height: 735 } });
    const a = await context.newPage();
    const b = separate ? await browser.newPage({ viewport: {width: 375, height: 710} }) : await a.context().newPage();
    for (const p of [a, b]) {
      p.setDefaultTimeout(12000);
      await p.route(/^https:/, route => route.abort());
    }
    await a.goto(origin + '/a');
    assert.ok(await a.locator('input').isDisabled());
    await b.goto(origin + '/b');
    for (const p of [a, b]) {
      await p.locator(separate ? '#status[data-ready]' : '#status[data-blocked]').waitFor();
      assert.equal(await p.locator('input').isEnabled(), separate);
      assert.equal(await p.locator('button').isEnabled(), separate);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await p.evaluate(() => document.cookie), '');
    }
    if (separate) {
      if (process.env.PORTA_HOME_SCREENSHOT) await a.screenshot({path:process.env.PORTA_HOME_SCREENSHOT});
      await b.reload();
      await b.locator('#status[data-ready]').waitFor();
      for (const input of ['javascript:alert(0)', 'https://reader:dummy@example.com', 'file:///test', 'http://example.com']) {
        await a.locator('input').fill(input);
        await a.locator('button').click();
        await a.locator('#error').waitFor();
        assert.equal(a.url(), origin + '/a');
      }
      for (const [p, input, url] of [[a, 'example.org/path','https://example.org/path'],
                                    [b, 'タブ 分離','https://www.google.com/search?q='+encodeURIComponent('タブ 分離')]]) {
        await p.locator('input').fill(input);
        const [request] = await Promise.all([
          p.waitForRequest(req => req.isNavigationRequest()),
          p.locator('input').press('Enter'),
        ]);
        assert.equal(request.url(), url);
        assert.equal(request.headers().referer, undefined);
      }
    }
    console.log('PASS home', separate ? 'separate contexts, reload, address and search' : 'shared context blocked');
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
    for (const separate of [false, true]) await scenario(browser, separate);
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
