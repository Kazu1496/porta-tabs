// Stock Chromium exercises the packaged extension. The mocked readiness response
// lets this test drive tab routing without claiming that stock Chrome isolates cookies.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {chromium} = require('playwright-core');

async function checkSections(panel, worker, windowId, restart) {
  const section = name => panel.locator('.tabGroup').filter({has:panel.getByRole('heading', {name, exact:true})});
  const row = slot => panel.locator('.opened[data-slot="' + slot + '"]');
  const inSection = (slot, name) => section(name).locator('.opened[data-slot="' + slot + '"]').waitFor();
  const edit = name => section(name).locator('.groupHeader .organizeAction').click();
  const snapshot = () => worker.evaluate(async id =>
    (await chrome.tabs.query({windowId:id})).map(({id,url,active}) => ({id,url,active})), windowId);
  const before = await snapshot();
  await panel.setViewportSize({width:252,height:830});
  await panel.bringToFront();
  if (!restart) {
    await panel.locator('#addSection').click();
    await panel.locator('#sectionName').fill('仕事');
    await panel.locator('#commitSection').click();
    await panel.locator('#sectionError').getByText('別の名前を入力してください。').waitFor();
    await panel.locator('#sectionName').fill('開発');
    await panel.locator('#commitSection').click();
    await edit('開発');
    await panel.locator('#sectionName').fill('設計');
    await panel.locator('#sectionPosition').selectOption('0');
    await panel.locator('#commitSection').click();
    await section('設計').waitFor();
    assert.equal(await panel.locator('.tabGroup h3').first().textContent(), '設計');
    await row('a').locator('.siteName').dragTo(section('設計').locator('.fold'));
    await inSection('a', '設計');
    await row('other').locator('.organizeAction').click();
    await panel.locator('#destinations').getByRole('button',{name:'設計'}).click();
    await inSection('other', '設計');
    await panel.reload();
    await inSection('other', '設計');
    await inSection('a', '設計');
    if (process.env.PORTA_FRAME_PREVIEW) {
      await panel.screenshot({path:process.env.PORTA_FRAME_PREVIEW + '-groups.png'});
      await edit('設計');
      await panel.screenshot({path:process.env.PORTA_FRAME_PREVIEW + '-edit.png'});
      await panel.keyboard.press('Escape');
    }
    await panel.locator('#quick').fill('設計');
    assert.equal(await panel.locator('.opened').count(), 2);
    await panel.locator('#quick').fill('');
    await panel.locator('#collapse').click();
    await panel.setViewportSize({width:74,height:830});
    assert.equal(await panel.locator('#addSection').isVisible(), false);
    assert.equal(await panel.locator('.organizeAction:visible').count(), 0);
    assert.ok(await panel.evaluate(() => document.querySelector('#strip').scrollWidth <= innerWidth));
    await panel.locator('#collapse').click();
    await panel.setViewportSize({width:252,height:830});
  } else {
    await inSection('a', '設計');
    await inSection('other', 'その他のタブ');
    await edit('その他のタブ');
    assert.equal(await panel.locator('#deleteSection').isVisible(), false);
    await panel.locator('#sectionName').fill('未分類');
    await panel.locator('#commitSection').click();
    await inSection('other', '未分類');
    await edit('設計');
    await panel.locator('#deleteSection').click();
    await panel.locator('#cancelSection').click();
    await inSection('a', '設計');
    await edit('設計');
    await panel.locator('#deleteSection').click();
    await panel.locator('#commitSection').click();
    await inSection('a', '未分類');
    await inSection('other', '未分類');
    await row('a').locator('.organizeAction').click();
    await panel.locator('#destinations').getByRole('button',{name:'仕事'}).click();
    await inSection('a', '仕事');
    await inSection('b', '仕事');
  }
  assert.deepEqual(await snapshot(), before, 'Organizing must never reopen, switch or navigate a tab');
  console.log('PASS section controls, tab identity and ' + (restart ? 'restart, rename and removal' : 'drag, menu and compact mode'));
}

// The native panel lives outside the tab strip. Open its document in a
// separate window here so exactly the two startup tabs are in its query.
async function checkShell(context, extension, host, reverse) {
  const origin = 'http://' + host;
  let ready = false;
  await context.route(origin + '/check/*', route =>
    route.fulfill({body:ready ? 'ready' : 'wait', contentType:'text/plain'}));
  const a = context.pages()[0], b = await context.newPage();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  assert.equal(new URL(worker.url()).host, extension);
  const windowId = await worker.evaluate(async () => (await chrome.windows.getLastFocused()).id);
  const startPanel = async () => {
    const [panel] = await Promise.all([
      context.waitForEvent('page'),
      worker.evaluate(id => chrome.windows.create({url:chrome.runtime.getURL('panel.html?window=' + id)}), windowId),
    ]);
    await panel.waitForURL(/#wide$/);
    return panel;
  };
  const earlyPanel = reverse ? await startPanel() : null;
  const pages = [['a', a], ['b', b]];
  for (const [slot, page] of reverse ? pages.reverse() : pages) {
    await page.goto(origin + '/' + slot);
    assert.equal(await page.locator('#strip,#controls,#address,#drawer').count(), 0);
    assert.equal(await page.locator('#destination').isDisabled(), true);
    assert.equal(await page.locator('#blank').evaluate(el => getComputedStyle(el).marginLeft), '0px');
  }
  const panel = earlyPanel || await startPanel();
  assert.equal(await panel.locator('.opened[data-slot="a"],.opened[data-slot="b"]').count(), 0);
  ready = true;
  const checkRows = async () => {
    await panel.waitForFunction(() =>
      [...document.querySelectorAll('.site.opened')].map(row => row.dataset.slot).sort().join(',') === 'a,b');
    assert.equal(await panel.locator('#strip').count(), 1);
    assert.equal(await panel.locator('.opened[data-slot="other"]').count(), 0);
    await panel.locator('.siteTitle', {hasText:'資料'}).waitFor();
  };
  for (const [,page] of pages) await page.locator('#status[data-ready]').waitFor();
  await checkRows();
  if (!reverse && process.env.PORTA_FRAME_PREVIEW) {
    await panel.setViewportSize({width:252,height:830});
    await panel.bringToFront();
    const capture = name => panel.screenshot({path:process.env.PORTA_FRAME_PREVIEW + '-' + name + '.png'});
    await capture('sections');
    await panel.getByRole('button',{name:'仕事を編集'}).click();
    await capture('rename');
    await panel.keyboard.press('Escape');
    await panel.locator('[data-slot="b"] .organizeAction').click();
    await capture('move');
    await panel.keyboard.press('Escape');
  }
  await a.reload();
  await a.locator('#status[data-ready]').waitFor();
  assert.equal(await a.locator('#strip,#controls').count(), 0);
  await b.goto(origin + '/home.css');
  for (const [slot,page] of pages) {
    await panel.locator('.site[data-slot="' + slot + '"] .siteName').click();
    await panel.locator('.site.chosen[data-slot="' + slot + '"]').waitFor();
    assert.equal(await worker.evaluate(async id =>
      (await chrome.tabs.query({windowId:id,active:true}))[0].url, windowId), page.url());
  }
  await checkRows();
  // A real new tab with the same URL must not replace the saved one.
  const [duplicate] = await Promise.all([
    context.waitForEvent('page'),
    worker.evaluate(options => chrome.tabs.create(options), {windowId, url:origin + '/a'}),
  ]);
  await duplicate.locator('#status[data-ready]').waitFor();
  await panel.locator('.opened[data-slot="other"]').waitFor();
  assert.equal(await panel.locator('.opened[data-slot="a"]').count(), 1);
  await checkSections(panel, worker, windowId, reverse);
  await duplicate.close();
  await checkRows();
  console.log('PASS reused profile, one sidebar, one toolbar owner, two saved tabs, reload and routing', reverse ? 'panel first' : 'homes first');
}

async function run() {
  const fixture = spawn('python3', ['-B', '-c', [
    'from workspace import serve, sidebar, Path',
    'import tempfile',
    'with tempfile.TemporaryDirectory() as root:',
    ' profile = Path(root) / "profile"',
    ' for shell in (False, True, True):',
    '  with serve(True, shell=shell) as host:',
    '   folder = sidebar.prepare(profile, host, True, shell=shell)',
    '   print(host, profile, folder, sidebar.extension_id(folder), sep="\\t", flush=True)',
    '   if input() != "next": break',
  ].join('\n')], {cwd:__dirname, stdio:['pipe','pipe','inherit']});
  const exited = once(fixture, 'exit');
  let context;
  try {
    const lines = createInterface({input:fixture.stdout});
    const readLaunch = () => Promise.race([once(lines, 'line'),
      exited.then(() => { throw Error('Fixture failed'); })]);
    const [line] = await readLaunch();
    const [host, profile, folder, expectedId] = line.split('\t');
    const origin = 'http://' + host;
    const launch = () => chromium.launchPersistentContext(profile, {
      executablePath:process.argv[2], headless:false, chromiumSandbox:true,
      ignoreDefaultArgs:['--disable-extensions'],
      args:['--load-extension=' + folder, '--disable-extensions-except=' + folder,
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--proxy-server=http://127.0.0.1:1'],
    });
    context = await launch();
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
    for (const [platform, guidance] of [['Win32', /セッション対応版.*Ctrl\+T.*選択中.*共有/],
                                         ['MacIntel', /セッション対応版.*⌘T.*選択中.*共有/]]) {
      const fallback = await context.newPage();
      await fallback.addInitScript(value => Object.defineProperty(navigator, 'platform', {value}), platform);
      await fallback.route(origin + '/without-extension', async route => {
        const response = await route.fetch({url:origin + '/a'});
        await route.fulfill({response});
      });
      await fallback.goto(origin + '/without-extension');
      await fallback.locator('html[data-strip="web"] #plus').click();
      assert.match(await fallback.locator('#message').textContent(), guidance);
      await fallback.close();
    }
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
    assert.match(await panel.locator('#message').textContent(), process.platform === 'darwin'
      ? /旧版の ⌘T .*一時タブ/ : /旧版の Ctrl \+ T .*一時タブ/);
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
    // Record the first HTTPS request before the offline error page can clear it.
    await panel.evaluate(() => {
      const opened = new Map();
      const created = tab => opened.set(tab.id, {id:tab.id, windowId:tab.windowId,
        url:tab.pendingUrl || tab.url});
      const updated = (id, change, tab) => {
        const record = opened.get(id);
        if (record && !record.url?.startsWith('https:')) record.url = tab.pendingUrl || change.url || tab.url;
      };
      chrome.tabs.onCreated.addListener(created);
      chrome.tabs.onUpdated.addListener(updated);
      window.storeTabs = () => [...opened.values()];
      window.stopTracking = () => {
        chrome.tabs.onCreated.removeListener(created);
        chrome.tabs.onUpdated.removeListener(updated);
      };
    });
    await store.click();
    await panel.waitForFunction(() => window.storeTabs().some(tab => tab.url?.startsWith('https:')));
    const added = await panel.evaluate(() => {
      window.stopTracking();
      return window.storeTabs();
    });
    assert.equal(added.length, 1);
    assert.equal(added[0].windowId, windowId);
    assert.equal(added[0].url,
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
    await panel.getByRole('group', {name:'個人用'}).locator('.siteName').waitFor();
    assert.equal(await panel.locator('.organizeAction,.addTab,.session .dismiss').count(), 0);
    await panel.getByRole('button', {name:'新しいセッション'}).click();
    assert.match(await panel.locator('#message').textContent(), process.platform === 'darwin'
      ? /常設サイドバー.*新しいセッション.*⌘T.*選択中.*共有/ : /常設サイドバー.*新しいセッション.*Ctrl\+T.*選択中.*共有/);
    await panel.goto('chrome-extension://' + extension + '/panel.html?window=' + windowId);
    await panel.waitForURL(/#wide$/);
    const child = await context.newPage();
    await child.goto(origin + '/home.js');
    await showPanel();
    const group = panel.getByRole('group', {name:'個人用'});
    await group.locator('.site').nth(1).waitFor();
    assert.equal(await panel.locator('.addTab').count(), 2);
    assert.equal(await panel.getByRole('group', {name:'通常タブ'}).locator('.addTab').count(), 0);
    const inSection = id => panel.locator('.tabGroup[data-section="' + id + '"]')
      .getByRole('group', {name:'個人用'});
    await inSection('private').locator('.sessionHeading .organizeAction').click();
    await panel.locator('#destinations').getByRole('button', {name:'仕事', exact:true}).click();
    await inSection('work').locator('.site').nth(1).waitFor();
    assert.equal(await inSection('work').locator('.site .organizeAction').count(), 0);
    assert.ok(await panel.locator('.sessionHeading').evaluateAll(rows =>
      rows.every(row => row.scrollWidth <= row.clientWidth)));
    if (process.env.PORTA_FRAME_PREVIEW) await panel.screenshot({path:process.env.PORTA_FRAME_PREVIEW + '-sessions.png'});
    await group.locator('.sessionHeading strong').dragTo(panel.locator('[data-section="private"] .fold'));
    await inSection('private').locator('.site').nth(1).waitFor();
    await panel.locator('#collapse').click();
    await panel.setViewportSize({width:74,height:830});
    assert.equal(await panel.locator('.sessionHeading .organizeAction:visible').count(), 0);
    assert.equal(await panel.locator('.sessionHeading .addTab:visible').count(), 2);
    assert.ok(await panel.evaluate(() => document.querySelector('#strip').scrollWidth <= innerWidth));
    if (process.env.PORTA_FRAME_PREVIEW) await panel.screenshot({path:process.env.PORTA_FRAME_PREVIEW + '-session-rail.png'});
    await panel.locator('#collapse').click();
    await panel.setViewportSize({width:252,height:830});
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
    for (const reverse of [false, true]) {
      await context.close();
      const next = readLaunch();
      fixture.stdin.write('next\n');
      const [newLine] = await next;
      const [nextHost, ...paths] = newLine.split('\t');
      assert.deepEqual(paths, [profile, folder, expectedId]);
      context = await launch();
      context.setDefaultTimeout(12000);
      await checkShell(context, extension, nextHost, reverse);
    }
  } finally {
    await context?.close();
    fixture.stdin.end('\n');
    await exited;
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
