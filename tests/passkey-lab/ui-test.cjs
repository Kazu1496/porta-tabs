// Exercise the same client, verification endpoints and status labels used by
// the interactive kit. The virtual authenticator belongs to one CDP target.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { start } = require('./serve.cjs');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.argv[2],
    headless: true,
    chromiumSandbox: true,
    timeout: 25000,
  });
  const { server, origin } = await start();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    const debug = await page.context().newCDPSession(page);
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
    await page.goto(origin + '/a');
    await page.locator('#action').click();
    await page.locator('#next').waitFor();
    await page.locator('#cookie').filter({ hasText: /A$/ }).waitFor();
    const account = await page.locator('#account').textContent();
    await page.goto(origin + '/b');
    await page.locator('#action').click();
    await page.locator('#cookie').filter({ hasText: /B$/ }).waitFor();
    assert.equal(await page.locator('#account').textContent(), account);
    const result = await page.locator('#result').textContent();
    assert.match(result, /署名の検証に成功/);
    assert.match(result, /タブ A の Cookie が見えました/);
    assert.doesNotMatch(result, /1Password と一致/);
    console.log(
      'PASS local kit UI: signed virtual authentication, shared cookie detected, provider not misidentified',
    );
  } finally {
    server.close();
    server.closeAllConnections();
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
