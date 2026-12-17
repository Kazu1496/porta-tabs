const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { _electron: electron } = require('playwright-core');
const origin = 'https://accounts.example.test/';
const empty = 'no cookie / no storage';

async function launch(t) {
  const profile = await mkdtemp(join(tmpdir(), 'porta-e2e-'));
  let app;
  const errors = [];
  async function start() {
    app = await electron.launch({
      executablePath: require('electron'),
      args: ['--user-data-dir=' + profile, join(__dirname, 'fixture.cjs')],
      timeout: 25000,
    });
    app.context().setDefaultTimeout(12000);
    app.context().on('weberror', (error) => errors.push(error.error().message));
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.locator('#home').waitFor();
    return { app, page };
  }
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
    }
    assert.deepEqual(errors, []);
  });
  const first = await start();
  return {
    ...first,
    restart: async () => {
      await app.close();
      app = null;
      return start();
    },
  };
}
async function search(page, url) {
  const input = page.getByLabel('ウェブ検索または URL');
  await input.fill(url);
  await input.press('Enter');
}
async function active(page, title) {
  await page.locator('#tabs .chosen .siteName').filter({ hasText: title }).waitFor();
}

test('bookmarks: reject invalid URLs, restore a favorite in list view and delete it', async (t) => {
  const { page, restart } = await launch(t);
  await page.locator('#welcome').waitFor();
  await page.locator('#add').click();
  await page.locator('#name').fill('Finance');
  await page.locator('#url').fill('http://example.org');
  await page.locator('#form .primary').click();
  await page.locator('#form .error').filter({ hasText: 'https://' }).waitFor();
  assert.equal(await page.locator('#cards article').count(), 0);
  await page.locator('#url').fill(origin);
  await page.locator('#form .primary').click();
  await page.locator('#tabs').getByText('Finance', { exact: true }).waitFor();
  await page.locator('#cards .star').click();
  await page.locator('#cards .star.on').waitFor();
  await page.getByRole('button', { name: 'リスト表示' }).click();
  await page.locator('#cards.list').waitFor();
  const { page: reopened } = await restart();
  await reopened.locator('#nav').getByRole('button', { name: 'お気に入り' }).click();
  const card = reopened.locator('#cards.list article').filter({ hasText: 'Finance' });
  await card.locator('.star.on').waitFor();
  await card.locator('.open').click();
  await active(reopened, 'Finance');
  await reopened.locator('#home').click();
  await reopened.locator('#nav').getByRole('button', { name: 'すべてのセッション' }).click();
  await reopened.getByRole('button', { name: 'グリッド表示' }).click();
  const restored = reopened.locator('#cards.grid article').filter({ hasText: 'Finance' });
  await restored.locator('.more').click();
  await restored.locator('.remove').click();
  await reopened.locator('#confirm').click();
  await reopened.locator('#welcome').waitFor();
  assert.equal(await reopened.locator('#tabs .siteName').count(), 0);
});

test('same site: isolated cookies and local storage, only saved sessions survive restart', async (t) => {
  const { page, restart } = await launch(t);
  await search(page, origin + 'alice');
  await active(page, 'account=alice / alice');
  await page.locator('#keep').click();
  await page.locator('#name').fill('Alice');
  await page.locator('#url').fill(origin);
  await page.locator('#groupName').fill('Work');
  await page.locator('#form .primary').click();
  await active(page, 'Alice');
  await page.locator('#plus').click();
  const address = page.getByLabel('アドレス', { exact: true });
  await address.fill(origin);
  await address.press('Enter');
  await active(page, empty);
  await address.fill(origin + 'bob');
  await address.press('Enter');
  await active(page, 'account=bob / bob');
  await page.locator('#tabs .siteName').filter({ hasText: 'Alice' }).click();
  await active(page, 'Alice');
  await page.locator('#tabs .chosen .dismiss').click();
  await active(page, 'account=bob / bob');
  const { page: reopened } = await restart();
  const sites = reopened.locator('#tabs .siteName');
  await sites.filter({ hasText: 'Alice' }).click();
  await reopened.getByTitle('Alice · account=alice / alice', { exact: true }).waitFor();
  assert.equal(await sites.count(), 1);
});

async function configureVault(page) {
  await page.locator('#preferences').click();
  await page.locator('#useFill').check();
  await page.locator('#account').fill('Demo');
  await page.locator('#connectVaults').click();
  await page.locator('#vault').selectOption({ label: 'Test vault' });
  await page.locator('#apply').click();
  await page.locator('#setup').waitFor({ state: 'hidden' });
}

async function choose(app, page) {
  const [picker] = await Promise.all([
    app.waitForEvent('window', { timeout: 12000 }),
    page.locator('#key').click(),
  ]);
  await picker.getByText('accounts.example.test', { exact: true }).waitFor();
  assert.equal(await picker.getByRole('radio').count(), 5);
  assert.equal(await picker.getByText('Other site').count(), 0);
  assert.equal(await picker.locator('#confirm').isDisabled(), true);
  return picker;
}

test('1Password: configure a vault, cancel, filter matching accounts and confirm an in-tab fill', async (t) => {
  const { page, app } = await launch(t);
  await configureVault(page);
  await search(page, origin);
  await active(page, empty);
  const cancelled = await choose(app, page);
  await Promise.all([cancelled.waitForEvent('close'), cancelled.locator('#cancel').click()]);
  await active(page, empty);
  const picker = await choose(app, page);
  await picker.getByLabel('候補を検索').fill('stud');
  const row = picker.getByRole('radio', { name: 'Studio' });
  await row.click();
  assert.equal(await row.getAttribute('aria-checked'), 'true');
  await picker.locator('#confirm').click();
  await active(page, 'Studio filled');
});

test('local passkey kit: register on A, sign on independent B via simulated sync and keep both cookies isolated', async (t) => {
  const { start } = require('../passkey-lab/serve.cjs');
  const { server, origin: loopback } = await start();
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { app, page } = await launch(t);
  async function embedded(url) {
    for (let i = 0; i < 100; i++) {
      const tab = app
        .context()
        .pages()
        .find((p) => p.url() === url);
      if (tab) return tab;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw Error('Missing embedded test tab');
  }
  await search(page, loopback + '/a');
  const a = await embedded(loopback + '/a');
  const { withVirtualPasskey } = require('../passkey-lab/virtual.cjs');
  await withVirtualPasskey(a, async (syncTo) => {
    await a.locator('#action:enabled').click();
    await a.locator('#cookie').filter({ hasText: /A$/ }).waitFor();
    const account = await a.locator('#account').textContent();
    await page.locator('#plus').click();
    const address = page.getByLabel('アドレス', { exact: true });
    await address.fill(loopback + '/b');
    await address.press('Enter');
    const b = await embedded(loopback + '/b');
    await b.locator('#cookie').filter({ hasText: /なし$/ }).waitFor();
    assert.equal(await b.locator('#account').textContent(), account);
    await syncTo(b);
    await b.locator('#action:enabled').click();
    await b.locator('#cookie').filter({ hasText: /B$/ }).waitFor();
    const result = await b.locator('#result').textContent();
    assert.match(result, /署名の検証に成功/);
    assert.doesNotMatch(await b.locator('#provider').textContent(), /1Password と一致/);
    await b.locator('#isolation[data-state="return-to-a"]').waitFor();
    await page.locator('#tabs .site:not(.chosen) .siteName').first().click();
    await a.locator('#isolation[data-state="isolated"]').waitFor();
    await a.reload();
    await a.locator('#isolation[data-state="isolated"]').waitFor();
    await a.locator('#cookie').filter({ hasText: /A$/ }).waitFor();
    await address.fill(loopback + '/b');
    await address.press('Enter');
    await a.waitForURL(loopback + '/b');
    await a.locator('#cookie').filter({ hasText: /A$/ }).waitFor();
    await b.reload();
    await b.locator('#cookie').filter({ hasText: /B$/ }).waitFor({ state: 'attached' });
    assert.equal(a.url(), b.url());
  });
});

test('popup: keep the opener and its site data in the same tab, separate other tabs', async (t) => {
  const { page, app } = await launch(t);
  const address = page.getByLabel('アドレス', { exact: true });
  await configureVault(page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(930, 620));
  const workspace = 'https://workspace.example.test/';
  const popup = page.locator('#closePopup');
  async function visit(url) {
    await address.fill(url);
    await address.press('Enter');
  }
  await search(page, origin + 'bob');
  await active(page, 'account=bob / bob');
  await page.locator('#plus').click();
  await visit(origin + 'alice');
  await active(page, 'account=alice / alice');
  await visit(workspace);
  await active(page, 'Workspace');
  const parent = app.context().pages().find((p) => p.url() === workspace);
  async function open() {
    const [child] = await Promise.all([
      app.context().waitForEvent('page', { timeout: 12000 }),
      parent.locator('#signin').click(),
    ]);
    await child.waitForURL(origin + 'authorize?state=test-only');
    await popup.waitFor();
    await page.waitForFunction(
      (url) => document.querySelector('#address').value === url,
      new URL(origin).origin,
    );
    assert.equal(await page.locator('#tabs .opened').count(), 2);
    assert.ok(await page.locator('#keep').isHidden());
    assert.equal(await address.evaluate((el) => el.readOnly && el.scrollWidth <= el.clientWidth), true);
    await child.locator('#complete').waitFor();
    assert.equal(await child.title(), 'account=alice / alice');
    assert.equal(await child.evaluate(() => !!window.opener), true);
    assert.equal(
      await child.evaluate(() => typeof require + ':' + typeof window.porta),
      'undefined:undefined',
    );
    assert.equal(await child.evaluate(() => window.open('/nested', '_blank', 'popup') === null), true);
    return child;
  }
  const child = await open();
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  await page.locator('#tabs .siteName').filter({ hasText: 'account=bob' }).click();
  await popup.waitFor({ state: 'hidden' });
  await page.locator('#tabs .siteName').filter({ hasText: 'Workspace' }).click();
  await popup.waitFor();
  await Promise.all([child.waitForEvent('close'), popup.click()]);
  await popup.waitFor({ state: 'hidden' });
  assert.equal(await address.inputValue(), workspace);
  const retry = await open();
  const picker = await choose(app, page);
  await picker.getByRole('radio', { name: 'Studio' }).click();
  await picker.locator('#confirm').click();
  await retry.waitForFunction(() => document.title === 'Studio filled');
  assert.equal(await parent.title(), 'Workspace');
  await retry.locator('#complete').click();
  await popup.waitFor({ state: 'hidden' });
  await active(page, 'Signed in');
  await visit(origin);
  await active(page, 'account=updated / alice');
  await page.locator('#tabs .siteName').filter({ hasText: 'account=bob' }).click();
  await visit(origin);
  await active(page, 'account=bob / bob');
});
