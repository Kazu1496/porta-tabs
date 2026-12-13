// Stock Chromium exercises the packaged extension. The mocked readiness response
// lets this test drive tab routing without claiming that stock Chrome isolates cookies.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {chromium} = require('playwright-core');

async function run() {
  const fixture = spawn('python3', ['-B', '-c', [
    'from workspace import serve, sidebar, Path',
    'import tempfile',
    'with serve(True) as host, tempfile.TemporaryDirectory() as root:',
    ' profile = Path(root) / "profile"',
    ' folder = sidebar.prepare(profile, host, True)',
    ' print(host, profile, folder, sidebar.extension_id(folder), sep="\\t", flush=True)',
    ' input()',
  ].join('\n')], {cwd:__dirname, stdio:['pipe','pipe','inherit']});
  const exited = once(fixture, 'exit');
  let context;
  try {
    const [line] = await Promise.race([once(createInterface({input:fixture.stdout}), 'line'),
      exited.then(() => { throw Error('Fixture failed'); })]);
    const [host, profile, folder, expectedId] = line.split('\t');
    const origin = 'http://' + host;
    context = await chromium.launchPersistentContext(profile, {
      executablePath:process.argv[2], headless:false, chromiumSandbox:true,
      ignoreDefaultArgs:['--disable-extensions'],
      args:['--load-extension=' + folder, '--disable-extensions-except=' + folder,
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--proxy-server=http://127.0.0.1:1'],
    });
    context.setDefaultTimeout(9000);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const extension = new URL(worker.url()).host;
    assert.equal(extension, expectedId);
    await context.route(origin + '/check/*', route => route.fulfill({body:'ready', contentType:'text/plain'}));
    const a = context.pages()[0], b = await context.newPage();
    for (const [slot,page] of [['a',a],['b',b]]) {
      page.on('pageerror',error => console.error(error.message));
      await page.goto(origin + '/' + slot);
      await page.locator('html[data-strip="extension"] #pin').waitFor();
      await page.locator('#status[data-ready]').waitFor();
      assert.match(await page.locator('#status').textContent(), /個人用と仕事用.*分離.*同じセッション.*共有/);
    }
    const fallback = await context.newPage();
    await fallback.route(origin + '/without-extension', async route => {
      const response = await route.fetch({url:origin + '/a'});
      await route.fulfill({response});
    });
    await fallback.goto(origin + '/without-extension');
    await fallback.locator('html[data-strip="web"] #plus').click();
    assert.match(await fallback.locator('#message').textContent(), /セッション対応版.*Ctrl\+T.*選択中.*共有/);
    await fallback.close();
    console.log('PASS Home sharing guidance without the extension content script');
    await a.bringToFront();
    if (process.env.PORTA_HOME_SCREENSHOT) await a.screenshot({path:process.env.PORTA_HOME_SCREENSHOT});
    await a.locator('#newSite').click();
    await a.locator('#siteName').fill('資料');
    await a.locator('#siteUrl').fill('example.org');
    await a.locator('#saveSite .primary').click();
    await b.locator('.siteTitle', {hasText:'資料'}).waitFor();
    await a.locator('.site[data-slot="b"] button').click();
    await b.waitForFunction(() => document.visibilityState === 'visible');
    assert.equal(b.url(), origin + '/b');
    assert.equal(a.url(), origin + '/a');
    await b.locator('#pin').click();
    await b.locator('html.external').waitFor({state:'attached'});
    // Navigate B away and ensure selection still addresses the same two tabs.
    await b.goto(origin + '/home.css');
    const panel = await context.newPage();
    await panel.goto('chrome-extension://' + extension + '/panel.html');
    await panel.locator('.siteTitle', {hasText:'資料'}).waitFor();
    await panel.locator('#plus').click();
    assert.match(await panel.locator('#message').textContent(), /Ctrl .*一時タブ/);
    await panel.locator('#info .primary').click();
    await panel.locator('.site[data-slot="a"] button').click();
    await a.waitForFunction(() => document.visibilityState === 'visible');
    assert.equal(b.url(), origin + '/home.css');
    await panel.locator('.site[data-slot="b"] button').click();
    await b.waitForFunction(() => document.visibilityState === 'visible');
    assert.equal(b.url(), origin + '/home.css');
    // Run the exact panel document as an extension page. A stock browser
    // can verify the signals and routing but cannot resize the native frame.
    const windowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
    await panel.setViewportSize({width:252, height:830});
    await panel.goto('chrome-extension://' + extension + '/panel.html?window=' + windowId);
    await panel.waitForURL(/#wide$/);
    await a.locator('html.framed').waitFor({state:'attached'});
    assert.equal(await a.locator('#controls').isVisible(), false);
    assert.equal(await a.locator('#strip').isVisible(), false);
    assert.equal(await panel.locator('#collapse').isVisible(), true);
    const showPanel = async () => {
      await panel.bringToFront();
      await panel.waitForFunction(() => document.visibilityState === 'visible');
    };
    await showPanel();
    if (process.env.PORTA_FRAME_PREVIEW) await panel.screenshot({path:process.env.PORTA_FRAME_PREVIEW + '-wide.png'});
    await panel.locator('#quick').fill('仕事');
    await panel.locator('#collapse').click();
    await panel.waitForURL(/#rail$/);
    await panel.setViewportSize({width:74,height:830});
    if (process.env.PORTA_FRAME_PREVIEW) await panel.screenshot({path:process.env.PORTA_FRAME_PREVIEW + '-rail.png'});
    assert.equal(await panel.locator('#quick').isVisible(), false);
    assert.equal(await panel.locator('.site[data-slot="a"] .mini').isVisible(), true);
    assert.equal(await panel.locator('.site[data-slot="a"] .siteTitle').isVisible(), false);
    assert.ok(await panel.locator('[data-slot="a"] .mini').evaluate(el => parseInt(getComputedStyle(el).fontSize) > 0));
    assert.ok(await panel.evaluate(() => document.querySelector('#strip').scrollWidth <= innerWidth));
    await panel.locator('.site[data-slot="b"] button').first().click();
    await b.waitForFunction(() => document.visibilityState === 'visible');
    assert.equal(b.url(), origin + '/home.css');
    await showPanel();
    await panel.locator('#showSearch').click();
    await panel.waitForURL(/#wide$/);
    await panel.setViewportSize({width:252,height:830});
    assert.equal(await panel.locator('#quick').inputValue(), '');
    await panel.locator('#plus').click();
    await panel.waitForURL(/#new-1$/);
    await panel.locator('#plus').click();
    await panel.waitForURL(/#new-2$/);
    // Stock Chromium supplies the real tab list and events. Only the
    // partition metadata is simulated here; frame_test.py checks the fork.
    const [personal, work] = await panel.evaluate(async () => {
      const state = await chrome.storage.session.get(null);
      const {id} = await chrome.windows.getCurrent();
      return [state[id + ':a'], state[id + ':b']];
    });
    await panel.addInitScript(({personal,work}) => {
      const query = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async args => (await query(args)).map(tab => ({...tab,
        sessionId:tab.id === work ? 'porta:work' : tab.id === personal || tab.url?.endsWith('/home.js')
          ? 'porta:personal' : 'porta:other'}));
    }, {personal,work});
    await panel.goto('chrome-extension://' + extension + '/panel.html');
    await panel.getByRole('button', {name:'新しいセッション'}).click();
    assert.match(await panel.locator('#message').textContent(), /常設サイドバー.*新しいセッション.*Ctrl\+T.*選択中.*共有/);
    await panel.goto('chrome-extension://' + extension + '/panel.html?window=' + windowId);
    await panel.waitForURL(/#wide$/);
    const child = await context.newPage();
    await child.goto(origin + '/home.js');
    await showPanel();
    const group = panel.getByRole('group', {name:'個人用'});
    await group.locator('.site').nth(1).waitFor();
    assert.equal(await panel.locator('.addTab').count(), 2);
    assert.equal(await panel.getByRole('group', {name:'通常タブ'}).locator('.addTab').count(), 0);
    await group.getByRole('combobox').selectOption('b');
    await panel.waitForFunction(() => {
      const personal = document.querySelector('[aria-label="個人用"][role="group"]');
      return personal?.previousElementSibling?.getAttribute('aria-label') === '仕事用' ||
        personal?.nextElementSibling?.getAttribute('aria-label') === '仕事用';
    });
    assert.equal(await group.locator('.site').count(), 2);
    await group.locator('.addTab').click();
    await panel.waitForURL(new RegExp('#child-' + personal + '-1$'));
    await group.locator('.siteName').nth(1).click();
    await child.waitForFunction(() => document.visibilityState === 'visible');
    await showPanel();
    await group.locator('.dismiss').first().click();
    await panel.waitForFunction(id => !document.querySelector('[data-tab-id="' + id + '"]'), personal);
    assert.equal(await group.locator('.site').count(), 1);
    await group.locator('.addTab').click();
    assert.match(panel.url(), /#child-\d+-2$/);
    assert.ok(!panel.url().includes('#child-' + personal + '-'));
    await panel.getByRole('button', {name:'新しい一時セッションを作成'}).click();
    await panel.waitForURL(/#new-3$/);
    console.log('PASS session grouping, closing source tab and scoped signals (simulated metadata)');
    console.log('PASS extension frame signals, compact layout and tab routing (no native frame)');
    console.log('PASS packaged sidebar, shared saved links, native panel opening and A/B switching (fixture readiness)');
  } finally {
    await context?.close();
    fixture.stdin.end('\n');
    await exited;
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
