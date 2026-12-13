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
    }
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
    await panel.locator('#collapse').click();
    await panel.waitForURL(/#rail$/);
    await panel.getByRole('button', {name:'1Password 設定'}).click();
    await panel.waitForURL(/#wide$/);
    const setup = panel.getByRole('dialog', {name:'1Password 設定'});
    await setup.getByRole('heading', {name:'追加済みの場合'}).waitFor();
    assert.match(await setup.innerText(), /全セッション/);
    assert.match(await setup.innerText(), /1Password の公式画面/);
    assert.equal(await setup.getByRole('textbox').count(), 0);
    assert.ok(await setup.evaluate(el => el.scrollWidth <= el.clientWidth));
    if (process.env.PORTA_FRAME_PREVIEW) await panel.screenshot({path:process.env.PORTA_FRAME_PREVIEW + '-onepassword.png'});
    const store = setup.getByRole('button', {name:'公式ストアを開く'});
    const attempts = await store.evaluate(button => {
      const create = chrome.tabs.create;
      const pending = Promise.withResolvers();
      let requests = 0;
      chrome.tabs.create = () => {
        requests++;
        return pending.promise;
      };
      try {
        button.click();
        button.click();
        return {requests, disabled:button.disabled};
      } finally {
        chrome.tabs.create = create;
        pending.reject(new Error('Tab creation failed'));
      }
    });
    assert.deepEqual(attempts, {requests:1, disabled:true});
    await setup.getByRole('alert').waitFor();
    assert.ok(await store.isEnabled());
    const previous = await panel.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id));
    await store.click();
    // The offline error page can clear the requested URL before a second tabs query.
    const requested = await panel.waitForFunction(async ids => {
      const tabs = (await chrome.tabs.query({})).filter(tab => !ids.includes(tab.id));
      return tabs.some(tab => (tab.pendingUrl || tab.url)?.startsWith('https:')) && tabs;
    }, previous);
    const added = await requested.jsonValue();
    assert.equal(added.length, 1);
    assert.equal(added[0].windowId, windowId);
    assert.equal(added[0].pendingUrl || added[0].url,
      'https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa');
    assert.equal(a.url(), origin + '/a');
    assert.equal(b.url(), origin + '/home.css');
    await panel.evaluate(id => chrome.tabs.remove(id), added[0].id);
    await showPanel();
    await setup.waitFor({state:'hidden'});
    await panel.getByRole('button', {name:'1Password 設定'}).click();
    assert.ok(await store.isEnabled());
    await setup.getByRole('button', {name:'閉じる'}).click();
    await panel.locator('.siteTitle', {hasText:'資料'}).waitFor();
    console.log('PASS 1Password setup and official store URL in a new tab (offline)');
    await panel.locator('#plus').click();
    await panel.waitForURL(/#new-1$/);
    await panel.locator('#plus').click();
    await panel.waitForURL(/#new-2$/);
    console.log('PASS extension frame signals, compact layout and tab routing (no native frame)');
    console.log('PASS packaged sidebar, shared saved links, native panel opening and A/B switching (fixture readiness)');
  } finally {
    await context?.close();
    fixture.stdin.end('\n');
    await exited;
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
