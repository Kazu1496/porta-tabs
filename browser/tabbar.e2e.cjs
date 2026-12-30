// Use real chrome.tabs events in one window. The second window hosts the
// two extension views outside that tab list. Simulate native layout signals,
// session IDs and acknowledgements. frame_test.py exercises the C++ side.
'use strict';
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'porta-bar-'));
  let context;
  try {
    const profile = path.join(root, 'profile');
    const folder = execFileSync('python3', ['-B','-c',
      'from sidebar import prepare, Path; import sys; print(prepare(Path(sys.argv[1]), "localhost:9091", True, shell=True))',
      profile], {cwd:__dirname, encoding:'utf8'}).trim();
    fs.writeFileSync(path.join(folder, 'fixture.html'), '<!doctype html><title>Porta</title>');
    context = await chromium.launchPersistentContext(profile, {
      executablePath:process.argv[2], headless:false, chromiumSandbox:true,
      ignoreDefaultArgs:['--disable-extensions'],
      args:['--load-extension=' + folder, '--disable-extensions-except=' + folder,
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--proxy-server=http://127.0.0.1:1'],
    });
    context.setDefaultTimeout(8000);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const origin = 'chrome-extension://' + new URL(worker.url()).host;
    const windowId = await worker.evaluate(async () => (await chrome.windows.getLastFocused()).id);
    const titles = ['仕事用 — Porta', '個人用 — Porta', 'プロジェクト管理', 'チームカレンダー', '一時メモ'];
    const pages = [context.pages()[0]];
    await context.route('https://example.test/**', route => route.fulfill({
      contentType:'text/html', body:'<!doctype html><title>Porta</title>',
    }));
    for (const [index, title] of titles.entries()) {
      const page = pages[index] ||= await context.newPage();
      await page.goto('https://example.test/');
      await page.evaluate(value => { document.title = value; }, title);
    }
    await pages[0].bringToFront();
    const list = () => worker.evaluate(id => chrome.tabs.query({windowId:id}), windowId);
    const ids = (await list()).map(t => t.id);
    assert.equal(ids.length, titles.length);
    const sessions = Object.fromEntries(ids.map((id,i) => [id, i === 1 ? 'porta:personal' :
      i === 4 ? 'porta:temporary:12345678-1234-4567-89ab-123456abcdef' : 'porta:work']));
    await worker.evaluate(async ({id,ids}) => {
      await chrome.storage.session.set({[id + ':a']:ids[1], [id + ':b']:ids[0]});
      await chrome.storage.local.set({links:[{label:'資料',url:'https://example.test/'}]});
    }, {id:windowId, ids});
    const [host] = await Promise.all([context.waitForEvent('page'),
      worker.evaluate(url => chrome.windows.create({url}), origin + '/fixture.html')]);
    const errors = [];
    host.on('pageerror', error => errors.push(error.message));
    await host.addInitScript(values => {
      if (!globalThis.chrome?.tabs) return;
      const query = chrome.tabs.query.bind(chrome.tabs);
      const get = chrome.tabs.get.bind(chrome.tabs);
      window.fixtureSessions = values;
      const withSession = t => ({...t,sessionId:values[t.id] || window.fixtureNewSession || 'porta:other'});
      chrome.tabs.query = async filter => (await query(filter)).map(withSession);
      chrome.tabs.get = async id => withSession(await get(id));
    }, sessions);
    const cost = require('./view-cost.cjs');
    await host.addInitScript(cost.instrument);
    await host.emulateMedia({colorScheme:'dark'});
    await host.setViewportSize({width:1250,height:760});
    await host.goto(origin + '/fixture.html');
    await host.evaluate(id => {
      document.body.style = 'margin:0;display:grid;grid-template-columns:206px minmax(0,1fr);grid-template-rows:36px 1fr;background:#2c2e32';
      for (const key of ['panel','tabbar']) {
        const frame = document.createElement('iframe');
        frame.name = key;
        frame.style = 'border:0;display:block;width:100%;height:100%;min-width:0';
        if (key === 'panel') {
          frame.style.cssText += ';height:100vh;grid-row:1/3;position:relative;z-index:2';
          frame.onload = () => frame.contentWindow.addEventListener('hashchange', () => {
            const hash = frame.contentWindow.location.hash;
            const wide = /^#wide-(\d{3})$/.exec(hash);
            if (hash === '#rail' || hash === '#wide' || wide) {
              document.body.style.gridTemplateColumns = (hash === '#rail' ? '60px' : (wide?.[1] || '206') + 'px') + ' minmax(0,1fr)';
              frame.style.width = '100%';
            } else if (hash === '#modal') frame.style.width = '100vw';
          });
        }
        frame.src = key + '.html?window=' + id + '&layout=b' + (key === 'panel' ? '&bar=1&resize=1' : '');
        document.body.append(frame);
      }
    }, windowId);
    const side = host.frameLocator('[name=panel]'), bar = host.frameLocator('[name=tabbar]');
    const session = name => side.getByRole('button', {name, exact:true});
    const tab = name => bar.getByRole('tab', {name, exact:true});
    const selected = name => bar.getByRole('tab', {name, selected:true, exact:true}).waitFor();
    await session(titles[0]).waitFor();
    await selected(titles[0]);
    assert.equal(await side.locator('.sessionRow').count(), 3);
    assert.equal(await side.locator('.addTab,.dismiss,[data-tab-id],.sessionHeading').count(), 0);
    assert.deepEqual(await bar.getByRole('tab').allTextContents(), [titles[0],titles[2],titles[3]]);
    assert.equal(await side.locator('#tabs').getByText('資料').count(), 0);
    assert.equal(await side.locator('.chosen .tabCount').textContent(), '3');
    assert.equal(await side.locator('#tabs').getByText(titles[2]).count(), 0);
    const icon = tab(titles[0]).locator('img');
    await icon.waitFor();
    const src = new URL(await icon.getAttribute('src'));
    assert.equal(src.protocol + '//' + src.host, origin);
    assert.equal(src.pathname, '/_favicon/');
    assert.equal(src.searchParams.get('pageUrl'), pages[0].url());
    assert.ok(await icon.evaluate(el => el.complete && el.naturalWidth > 0));
    console.log('PASS local favicon cache and matching page URL');
    const {metadata, switches, sessions:sessionChanges, moves, cycles} = await cost.measure(host, pages, ids, windowId);
    // Wall time is reported for diagnosis only. The contract is that the
    // isolated workload does not scan all tabs or redraw unchanged rows.
    for (const sample of [metadata, switches, sessionChanges, moves, cycles]) {
      assert.equal(sample.queries, 0);
      assert.equal(sample.reads, 0);
      assert.equal(sample.rebuilds, 0);
    }
    assert.equal(switches.lookups, 24);
    assert.equal(sessionChanges.lookups, 24);
    assert.equal(moves.lookups, 0);
    // Each cycle can read the new tab once per view and the source,
    // neighbor and final owner once each for the close gesture.
    assert.ok(cycles.lookups <= 24 * 5);
    assert.deepEqual((await list()).map(t => t.id), ids);
    assert.equal(switches.labels, 0);
    assert.equal(metadata.labels, 24);
    const panel = host.locator('[name=panel]');
    const panelWidth = width => host.waitForFunction(width =>
      document.querySelector('[name=panel]').offsetWidth === width, width);
    const modal = async selector => {
      await panelWidth(1250);
      const box = await side.locator(selector).boundingBox();
      assert.ok(box.width > 206 && Math.abs(box.x + box.width / 2 - 625) < 1);
      assert.ok(Math.abs(box.y + box.height / 2 - 380) < 1);
    };
    const divider = side.getByRole('separator', {name:'サイドバーの幅'});
    const dragDivider = async (distance, cancel = false) => {
      const box = await divider.boundingBox();
      const x = box.x + box.width / 2;
      await host.mouse.move(x, 320);
      await host.mouse.down();
      await host.mouse.move(x + distance, 320, {steps:5});
      if (cancel) await host.keyboard.press('Escape');
      await host.mouse.up();
    };
    await host.bringToFront();
    await dragDivider(100);
    await panelWidth(306);
    assert.equal((await bar.locator('body').boundingBox()).x, 306);
    await dragDivider(45, true);
    await panelWidth(306);
    await side.locator('#collapse').click();
    await panelWidth(60);
    assert.ok(await divider.isHidden());
    await side.locator('#collapse').click();
    await panelWidth(306);
    await side.locator('#preferences').click();
    await modal('#settings');
    assert.equal((await side.locator('#strip').boundingBox()).width, 306);
    await side.locator('#settingsClose').click();
    await panelWidth(306);
    assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('sidebarWidth')).sidebarWidth),306);
    // The parent retains the native width. The panel must read the saved
    // preference again from a fresh document, even with no initial hash.
    await panel.evaluate(el => {
      const url = new URL(el.src);
      url.searchParams.set('reopen', '1');
      el.src = url.href;
    });
    await divider.waitFor();
    await host.waitForFunction(() => document.querySelector('[name=panel]').contentWindow.location.search.includes('reopen=1') &&
      document.querySelector('[name=panel]').contentDocument
        ?.querySelector('#sidebarDivider')?.getAttribute('aria-valuenow') === '306');
    await divider.press('Home');
    await panelWidth(176);
    assert.ok(await side.locator('#strip').evaluate(el => el.scrollWidth === el.clientWidth));
    await divider.press('End');
    await panelWidth(420);
    await divider.press('ArrowLeft');
    await panelWidth(410);
    await divider.dblclick();
    await panelWidth(206);
    console.log('PASS resizable sidebar drag, cancel, rail, modal, reload, bounds, keyboard and reset');

    const badge = slot => side.locator('.sessionRow.unread[data-slot="' + slot + '"]');
    const countTitle = async (i,n) => pages[i].evaluate(value => { document.title = value; },
      n ? '(' + n + ') ' + titles[i] : titles[i]);
    await countTitle(2, 3);
    await countTitle(3, 1);
    await badge('b').waitFor();
    assert.equal(await side.locator('.sessionRow.unread').count(), 1);
    assert.match(await badge('b').locator('.siteName').getAttribute('aria-description'), /通知/);
    const color = () => badge('b').locator('.mini').evaluate(el => getComputedStyle(el,'::before').backgroundColor);
    assert.equal(await color(), 'rgb(255, 83, 93)');
    if (process.env.PORTA_SIDEBAR_PREVIEW) {
      await dragDivider(100);
      await panelWidth(306);
      await countTitle(4, 2);
      await badge('other').waitFor();
      await host.mouse.move(302, 320);
      await panel.screenshot({path:process.env.PORTA_SIDEBAR_PREVIEW, animations:'disabled'});
      await countTitle(4, 0);
      await badge('other').waitFor({state:'detached'});
      await divider.dblclick();
      await panelWidth(206);
    }
    await panel.evaluate((el,id) => el.contentWindow.postMessage('porta-alert:' + id, '*'),ids[1]);
    await side.locator('#collapse').click();
    await panelWidth(60);
    assert.equal(await color(), 'rgb(255, 83, 93)');
    assert.equal(await badge('a').count(), 0);
    await side.locator('#collapse').click();
    await panelWidth(206);
    const fold = side.locator('[data-section=work] .fold');
    await fold.click();
    await side.locator('[data-section=work] .fold.unread').waitFor();
    await fold.click();
    await badge('b').locator('.siteName').click();
    await selected('(3) ' + titles[2]);
    await badge('b').locator('.siteName').click();
    await selected('(1) ' + titles[3]);
    await badge('b').waitFor({state:'detached'});
    await countTitle(2,4);
    await badge('b').waitFor();
    await countTitle(2,0);
    await countTitle(3,0);
    await badge('b').waitFor({state:'detached'});
    await tab(titles[0]).click();
    await selected(titles[0]);
    await session(titles[0]).waitFor();
    console.log('PASS unread dots scoped to tabs, folded section, rail, activation, reset and rejected page message');
    assert.equal(await side.locator('#plus').count(), 0);
    assert.equal(await side.locator('.addSession:visible').count(), 3);
    assert.equal(await bar.locator('#grip').evaluate(el => el.getBoundingClientRect().right === innerWidth), true);
    assert.equal(await bar.locator('.active').evaluate(el => getComputedStyle(el).boxShadow.includes('inset')), true);
    if (process.env.PORTA_BAR_PREVIEW) {
      await host.evaluate(() => {
        const main = document.createElement('main');
        main.style = 'background:#15171b;font:14px system-ui;color:#e9ebf0;text-align:center';
        main.innerHTML = '<div style="height:42px;display:flex;align-items:center;background:#2c2e32;gap:19px;padding:0 16px"><span>←　→　↻</span><span style="flex:1;border-radius:9px;text-align:left;color:#b1b9c9;background:#1d1f22;padding:7px 16px">検索キーワードまたは URL を入力</span><span style="color:#abd2ff">仕事用 ▾</span><img src="key.svg" width="18"><span>☆　⋮</span></div><img src="porta.svg" width="54" style="margin-top:170px"><h1 style="font-size:24px;margin:18px 0 10px">仕事用のタブ</h1><div style="color:#b1b9c9">同じセッションのタブでログイン状態を共有します。</div>';
        document.body.append(main);
      });
      await host.screenshot({path:process.env.PORTA_BAR_PREVIEW});
    }
    await side.locator('#preferences').click();
    await modal('#settings');
    await side.locator('#passwordStore').waitFor();
    if (process.env.PORTA_SETTINGS_PREVIEW) await host.screenshot({path:process.env.PORTA_SETTINGS_PREVIEW});
    await side.locator('[data-settings=update]').click();
    await side.locator('#updatePane').getByText(/Chromium 156/).waitFor();
    const details = await side.locator('#buildInfo').textContent();
    assert.match(details, /^Porta 開発版 · Linux · ソース版\nChromium 156\.0\.8078\.80\nUI ID [a-f0-9]{12}$/);
    assert.ok(await side.locator('#updateFile').isHidden());
    // Keep the real system clipboard untouched, including on failure.
    await panel.evaluate(el => {
      const win = el.contentWindow;
      Object.defineProperty(win.navigator, 'clipboard', {value:{writeText:async text => { win.copied = text; }}});
    });
    await side.locator('#copyBuild').click();
    await side.getByText('コピーしました', {exact:true}).waitFor();
    assert.equal(await panel.evaluate(el => el.contentWindow.copied), details);
    await panel.evaluate(el => {
      el.contentWindow.navigator.clipboard.writeText = async () => { throw Error('denied'); };
    });
    await side.locator('#copyBuild').click();
    await side.getByText('選択範囲をコピーしてください').waitFor();
    assert.equal(await panel.evaluate(el => el.contentWindow.getSelection().toString()), details);
    for (const [platform, filename] of [['win32','Porta.cmd'], ['darwin','Porta.command']]) {
      // Only change the displayed source platform inside this Linux fixture.
      await side.locator('#buildInfo').evaluate((el, name) => { config.platform = name; }, platform);
      await side.locator('[data-settings=update]').click();
      assert.equal(await side.locator('#updateFile:visible').textContent(), filename);
      assert.match(await side.locator('#updateNote:visible').textContent(), /U .*Enter.*全7件合格/);
      await modal('#settings');
      if (platform === 'win32' && process.env.PORTA_UPDATE_PREVIEW)
        await host.screenshot({path:process.env.PORTA_UPDATE_PREVIEW,animations:'disabled'});
    }
    await side.locator('#buildInfo').evaluate(() => { config.platform = 'linux'; });
    // The extension uses the same launcher and CORS checks as a real update.
    // A test provider supplies a retry and a verified candidate, never an installer.
    const child = require('node:child_process').spawn('python3', ['-B',
      path.resolve(__dirname, '../tests/acceptance/update_fixture.py'), folder], {stdio:['pipe','pipe','inherit']});
    try {
      const lines = require('node:readline').createInterface({input:child.stdout});
      const fixture = JSON.parse((await lines[Symbol.asyncIterator]().next()).value);
      const old = await side.locator('#buildInfo').evaluate((el, setup) => {
        const origin = config.origin;
        Object.assign(config, setup, {platform:'darwin', packaged:true});
        return origin;
      }, fixture);
      await side.locator('[data-settings=update]').click();
      const action = text => side.getByRole('button', {name:text, exact:true}).click();
      await action('更新を確認');
      await side.getByText('テスト用の一時エラー').waitFor();
      await action('再試行');
      await side.getByText('v1.2.3', {exact:true}).waitFor();
      await action('ダウンロード');
      await side.locator('[data-settings=password]').click();
      await side.locator('[data-settings=update]').click();
      await side.getByText('更新の準備ができました').waitFor();
      await modal('#settings');
      if (process.env.PORTA_LIVE_UPDATE_PREVIEW)
        await host.screenshot({path:process.env.PORTA_LIVE_UPDATE_PREVIEW,animations:'disabled'});
      await action('終了時に更新');
      await side.getByText('終了時の更新を予約しました').waitFor();
      await action('予約を取り消す');
      await side.getByText('更新の準備ができました').waitFor();
      await side.locator('#buildInfo').evaluate((el, origin) => {
        delete config.updates;
        Object.assign(config, {origin, platform:'linux', packaged:false});
      }, old);
      console.log('PASS update check, retry, download, schedule and cancel over loopback');
    } finally {
      child.stdin.end();
    }
    console.log('Porta UI ' + details.slice(-12));
    console.log('PASS update instructions and version-only copy with manual fallback');
    await side.locator('[data-settings=saved]').click();
    await side.getByText('資料').waitFor();
    await side.locator('#newBookmark').click();
    await modal('#bookmark');
    await side.locator('#cancel').click();
    await panelWidth(206);
    await side.locator('#addSection').click();
    await modal('#sectionEditor');
    await side.locator('#sectionName').fill('制作');
    await side.locator('#commitSection').click();
    await panelWidth(206);
    const custom = side.locator('.tabGroup').filter({hasText:'制作'});
    await custom.locator('.fold').click();
    await custom.locator('.addSession').waitFor();
    console.log('PASS centered settings, section and saved-site dialogs over the entire test window');
    await tab(titles[2]).click();
    await selected(titles[2]);
    await session(titles[1]).click();
    await selected(titles[1]);
    assert.equal(await bar.getByRole('tab').count(), 1);
    await session(titles[2]).click();
    await selected(titles[2]);
    const workName = '開発チーム';
    const setTitle = (i, value) => pages[i].evaluate(title => { document.title = title; }, value);
    const nameField = side.locator('#sessionName');
    const sessionAction = slot => side.locator('.sessionRow[data-slot=' + slot + '] .organizeAction');
    const namesStored = () => worker.evaluate(async () => {
      const read = async area => Object.fromEntries(Object.entries(await area.get(null))
        .filter(([key]) => key.startsWith('sessionName:')));
      return [await read(chrome.storage.local), await read(chrome.storage.session)];
    });
    // Browser titles follow the last viewed tab of each session. Websites
    // must not persist a title or supply markup to the sidebar.
    await setTitle(2, '受信トレイ <未読 3>');
    await session('受信トレイ <未読 3>').waitFor();
    await setTitle(3, 'バックグラウンド');
    await tab('バックグラウンド').waitFor();
    await session('受信トレイ <未読 3>').waitFor();
    assert.deepEqual(await namesStored(), [{}, {}]);
    await sessionAction('b').click();
    await side.locator('#renameSession').click();
    await modal('#sessionEditor');
    assert.equal(await nameField.inputValue(), '受信トレイ <未読 3>');
    await nameField.fill('   ');
    await side.locator('#commitSession').click();
    await side.locator('#sessionError').getByText(/1〜64/).waitFor();
    await nameField.fill('  ' + workName + '  ');
    await nameField.press('Enter');
    await panelWidth(206);
    await session(workName).waitFor();
    await bar.getByRole('tablist', {name:workName + 'のタブ'}).waitFor();
    await setTitle(2, titles[2]);
    await setTitle(3, titles[3]);
    await tab(titles[3]).click();
    await selected(titles[3]);
    await session(workName).waitFor();
    await tab(titles[2]).click();
    await selected(titles[2]);
    await side.locator('#quick').fill('開発');
    assert.equal(await side.locator('.sessionRow').count(), 1);
    await side.locator('#quick').fill('');
    await session(workName).press('F2');
    await modal('#sessionEditor');
    if (process.env.PORTA_NAME_PREVIEW)
      await host.screenshot({path:process.env.PORTA_NAME_PREVIEW,animations:'disabled'});
    await nameField.fill('キャンセル');
    await nameField.press('Escape');
    await panelWidth(206);
    await session(workName).waitFor();
    assert.deepEqual(await namesStored(), [{'sessionName:porta:work':workName}, {}]);
    await panel.evaluate(el => new Promise(resolve => {
      el.addEventListener('load', () => resolve(), {once:true});
      el.contentWindow.location.reload();
    }));
    await session(workName).waitFor();
    await selected(titles[2]);
    assert.deepEqual((await list()).map(t => t.id), ids);
    const tabWindow = host.locator('[name=tabbar]');
    // Click away and immediately click back while the first lookup is
    // delayed. Clicking the already active row emits no onActivated event.
    for (const [frame, first, last] of [
      [panel, '[data-slot=a] .siteName', '[data-slot=b] .siteName'],
      [tabWindow, '.tab:first-child .open', '.active .open'],
    ]) {
      await frame.evaluate(async (el, [first, last]) => {
        const win = el.contentWindow, api = win.chrome.tabs, get = api.get;
        const held = Promise.withResolvers();
        api.get = async id => {
          api.get = get;
          const result = await get(id);
          await held.promise;
          return result;
        };
        const initial = win.document.querySelector(first).onclick();
        if (api.get !== get) throw Error('Expected a live tab lookup');
        await win.document.querySelector(last).onclick();
        held.resolve();
        await initial;
      }, [first, last]);
      assert.equal((await list()).find(t => t.active).id, ids[2], first);
    }
    console.log('PASS rapid reselection keeps the requested session and tab');
    const stats = () => tabWindow.evaluate(el => el.contentWindow.viewStats);
    const beforeAdd = await stats();
    await bar.locator('#add').click();
    await host.waitForFunction(id => document.querySelector('[name=tabbar]').contentWindow.location.hash === '#child-' + id + '-1',ids[2]);
    const afterAdd = await stats();
    assert.equal(afterAdd.queries, beforeAdd.queries);
    assert.equal(afterAdd.lookups, beforeAdd.lookups + 1);
    // Hold a live response across another activation in the same session.
    // Even an originally active parent must not receive this stale request.
    await tabWindow.evaluate(el => {
      const win = el.contentWindow, api = win.chrome.tabs, get = api.get;
      const held = Promise.withResolvers();
      api.get = async id => {
        const tab = await get(id);
        win.addPending = true;
        await held.promise;
        return tab;
      };
      const request = win.document.querySelector('#add').onclick();
      win.finishAdd = async () => { held.resolve(); await request; api.get = get; };
    });
    await host.waitForFunction(() => document.querySelector('[name=tabbar]').contentWindow.addPending, null,
      {timeout:3000});
    await worker.evaluate(id => chrome.tabs.update(id, {active:true}), ids[0]);
    await selected(titles[0]);
    await tabWindow.evaluate(el => el.contentWindow.finishAdd());
    assert.equal(await tabWindow.evaluate(el => el.contentWindow.location.hash), '#child-' + ids[2] + '-1');
    await tab(titles[2]).click();
    await selected(titles[2]);
    console.log('PASS child request checks only the active tab and rejects stale replies');
    // Pause the final ownership check *after* Chrome has activated the
    // neighbor. A stale response must not close a reselected or detached tab.
    for (const detach of [false,true]) {
      await tabWindow.evaluate((el, id) => {
        const win = el.contentWindow, api = win.chrome.tabs;
        const get = api.get, remove = api.remove, held = Promise.withResolvers();
        let reads = 0;
        win.closeHeld = false;
        const removed = [];
        api.remove = async value => { removed.push(value); };
        api.get = async value => {
          const result = await get(value);
          if (value === id && ++reads === 2) {
            win.closeHeld = true;
            await held.promise;
          }
          return result;
        };
        const closing = win.document.querySelector('.active .close').onclick();
        win.finishClose = async () => {
          held.resolve();
          await closing;
          api.get = get;
          api.remove = remove;
          return removed;
        };
      }, ids[2]);
      await host.waitForFunction(() => document.querySelector('[name=tabbar]').contentWindow.closeHeld);
      await selected(titles[3]);
      if (detach) {
        await worker.evaluate(tabId => chrome.windows.create({tabId, focused:false}), ids[2]);
        await tab(titles[2]).waitFor({state:'detached'});
      } else {
        await worker.evaluate(id => chrome.tabs.update(id, {active:true}), ids[2]);
        await selected(titles[2]);
      }
      assert.deepEqual(await tabWindow.evaluate(el => el.contentWindow.finishClose()), []);
      if (detach) {
        await worker.evaluate(async ({id,windowId}) => {
          await chrome.tabs.move(id,{windowId,index:2});
          await chrome.tabs.update(id,{active:true});
        }, {id:ids[2],windowId});
        await selected(titles[2]);
      }
    }
    console.log('PASS close ignores stale replies after reselection and window transfer');
    await side.getByRole('button',{name:workName + 'の名前・セクションを変更'}).click();
    await modal('#moveTab');
    await side.locator('#destinations').getByRole('button',{name:'プライベート'}).click();
    await side.locator('[data-section=private] .sessionRow[data-slot=b]').waitFor();
    await selected(titles[2]);
    await session(workName).press('F2');
    await side.locator('#resetSession').click();
    await panelWidth(206);
    await session(titles[2]).waitFor();
    assert.deepEqual(await namesStored(), [{}, {}]);
    await bar.getByRole('tablist', {name:titles[2] + 'のタブ'}).waitFor();
    // When the first tab crosses another session in the same section, its
    // position in the sidebar must follow the real order of the two groups.
    const firstSession = slot => side.locator(
      '[data-section=private] .groupHeader + .sessionRow[data-slot=' + slot + ']').waitFor();
    await firstSession('b');
    await worker.evaluate(id => chrome.tabs.move(id,{index:0}), ids[1]);
    await firstSession('a');
    await worker.evaluate(id => chrome.tabs.move(id,{index:1}), ids[1]);
    await firstSession('b');
    await selected(titles[2]);
    await side.locator('#collapse').click();
    await panelWidth(60);
    await side.locator('#updates').click();
    await modal('#settings');
    await side.locator('#updatePane').waitFor();
    await host.keyboard.press('Escape');
    await panelWidth(60);
    await session(titles[2]).waitFor();
    assert.equal(await side.locator('.sessionRow:visible').count(),3);
    await side.locator('#collapse').click();
    await panelWidth(206);
    await side.locator('#newSite').click();
    await side.getByText('資料').waitFor();
    await side.getByRole('button',{name:'閉じる',exact:true}).click();
    await panelWidth(206);
    await host.setViewportSize({width:490,height:760});
    await bar.locator('#next:visible').waitFor();
    await session(titles[1]).click();
    await selected(titles[1]);
    await bar.locator('#next').waitFor({state:'hidden'});
    // Reorder a hidden session and verify the latest order on its return.
    await worker.evaluate(id => chrome.tabs.move(id,{index:2}), ids[3]);
    await session(titles[2]).click();
    await selected(titles[2]);
    await bar.locator('#next:visible').waitFor();
    assert.deepEqual(await bar.getByRole('tab').allTextContents(), [titles[0], titles[3], titles[2]]);
    await worker.evaluate(id => chrome.tabs.move(id,{index:3}), ids[3]);
    await bar.locator('.tab:last-child[data-tab-id="' + ids[3] + '"]').waitFor();
    await bar.locator('#next').click();
    await host.setViewportSize({width:1250,height:760});
    await bar.locator('#next').waitFor({state:'hidden'});
    await tab(titles[2]).focus();
    await worker.evaluate(id => chrome.tabs.move(id,{index:3}), ids[2]);
    await bar.locator('.tab:last-child[data-tab-id="' + ids[2] + '"]').waitFor();
    assert.ok(await tab(titles[2]).evaluate(el => el === document.activeElement));
    await worker.evaluate(id => chrome.tabs.move(id,{index:2}), ids[2]);
    await bar.locator('.tab:last-child[data-tab-id="' + ids[3] + '"]').waitFor();
    await tab(titles[3]).dragTo(tab(titles[0]));
    await bar.locator('.tab:first-child[data-tab-id="' + ids[3] + '"]').waitFor();
    assert.deepEqual((await list()).filter(t => sessions[t.id] === 'porta:work').map(t => t.id), [ids[3],ids[0],ids[2]]);
    await bar.getByRole('button',{name:titles[2] + ' を閉じる'}).click();
    await selected(titles[0]);
    await tab(titles[3]).click({button:'middle'});
    await tab(titles[3]).waitFor({state:'detached'});
    await side.locator('.chosen .tabCount').getByText('1',{exact:true}).waitFor();
    await session(titles[4]).click();
    await selected(titles[4]);
    assert.equal(await bar.getByRole('tab').count(), 1);
    await session(titles[4]).press('F2');
    await nameField.fill('調査');
    await side.locator('#commitSession').click();
    await panelWidth(206);
    await session('調査').waitFor();
    assert.deepEqual(await namesStored(), [{}, {['sessionName:' + sessions[ids[4]]]:'調査'}]);
    console.log('PASS session names follow titles, override, reload, move, reset and temporary lifetime scope');
    const create = async (group, serial, suffix) => {
      const add = group.locator('.addSession');
      await add.click();
      await host.waitForFunction(n => document.querySelector('[name=panel]').contentWindow.location.hash === '#new-' + n, serial);
      assert.ok(await add.isDisabled());
      // Simultaneous unrelated creation must not claim the requested section.
      const [id, other] = await worker.evaluate(async windowId => {
        const open = () => chrome.tabs.create({windowId, active:false, url:'about:blank'});
        return [(await open()).id, (await open()).id];
      }, windowId);
      const sessionId = 'porta:temporary:12345678-1234-4567-89ab-123456' + suffix;
      await panel.evaluate((el, {id, other, serial, sessionId}) => {
        const win = el.contentWindow;
        win.fixtureSessions[id] = sessionId;
        win.fixtureSessions[other] = 'porta:temporary:12345678-1234-4567-89ab-123456aaa00' + serial;
        win.location.hash = '#created-' + (serial + 10) + '-' + other;
      }, {id, other, serial, sessionId});
      await group.locator('.addSession:disabled').waitFor();
      await panel.evaluate((el, hash) => { el.contentWindow.location.hash = hash; }, '#created-' + serial + '-' + id);
      await group.locator('.sessionRow').filter({hasText:suffix}).waitFor();
      const data = await worker.evaluate(() => chrome.storage.session.get(null));
      assert.equal(data['section:' + sessionId], await group.getAttribute('data-section'));
      assert.equal(data['section:porta:temporary:12345678-1234-4567-89ab-123456aaa00' + serial], undefined);
      assert.ok(await add.isEnabled());
    };
    await create(custom, 1, 'aaaa01');
    await create(side.locator('[data-section=work]'), 2, 'aaaa02');
    await create(side.locator('[data-section=private]'), 3, 'aaaa03');
    await create(side.locator('[data-section=other]'), 4, 'aaaa04');
    console.log('PASS section-local +, empty/folded sections, mismatched replies and concurrent unrelated tabs');
    assert.deepEqual(errors, []);
    console.log('PASS horizontal session tabs, last active, scoped +, session moves, rail, overflow, reorder and close (simulated session IDs)');
  } finally {
    await context?.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5});
  }
}
run().then(() => require('./restore.e2e.cjs')(process.argv[2]))
  .catch(error => { console.error(error); process.exitCode = 1; });
