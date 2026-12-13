// Exercise the real kit in two tabs with a simulated synced passkey.
// Use the same cookie jar, independent jars, and a failed cookie write.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { start } = require('./serve.cjs');
const { withVirtualPasskey } = require('./virtual.cjs');

async function check(browser, scenario) {
  const shared = scenario === 'shared';
  const { server, origin } = await start({ paired: !shared });
  const first = await browser.newContext();
  const second = shared ? first : await browser.newContext();
  try {
    const a = await first.newPage();
    const b = await second.newPage();
    for (const page of [a, b]) page.setDefaultTimeout(10000);
    await a.goto(origin + '/a');
    await b.goto(origin + '/b');
    await b.locator('#guide').filter({ hasText: '先にタブ A' }).waitFor();
    assert.ok(await b.locator('#action').isDisabled());
    await a.bringToFront();
    await withVirtualPasskey(a, async (syncTo) => {
      await a.locator('#action:enabled').click();
      await a.locator('#cookie').filter({ hasText: /A$/ }).waitFor();
      assert.equal(await a.locator('#next').isVisible(), shared);
      const account = await a.locator('#account').textContent();
      await b.bringToFront();
      await b.reload();
      await b.locator('#cookie').filter({ hasText: shared ? /A$/ : /なし$/ }).waitFor();
      assert.equal(await b.locator('#account').textContent(), account);
      await syncTo(b);
      if (scenario === 'unknown') {
        await b.route(origin + '/authenticate', async (route) => {
          const response = await route.fetch({ maxRedirects: 0 });
          await second.clearCookies();
          await route.fulfill({ status: response.status(), json: await response.json() });
        });
      }
      await b.locator('#action:enabled').click();
      await b.locator('#signature').filter({ hasText: '検証成功' }).waitFor();
      assert.doesNotMatch(await b.locator('#provider').textContent(), /1Password と一致/);
      assert.equal(
        await b.locator('#isolation').getAttribute('data-state'),
        scenario === 'isolated' ? 'return-to-a' : scenario,
      );
      await a.bringToFront();
      await a.reload();
      await a.locator('#isolation[data-state="' + scenario + '"]').waitFor();
      await a.locator('#cookie').filter({ hasText: shared ? /B$/ : /A$/ }).waitFor();
      assert.equal(await a.locator('#next').isVisible(), false);
      assert.equal(await a.locator('#action').isVisible(), false);
      console.log('PASS kit: simulated A → B signature, cookie verdict', scenario);
    });
  } finally {
    server.close();
    server.closeAllConnections();
    if (!shared) await second.close();
    await first.close();
  }
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.argv[2],
    headless: true,
    chromiumSandbox: true,
    timeout: 25000,
  });
  try {
    for (const scenario of ['shared', 'isolated', 'unknown']) await check(browser, scenario);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
