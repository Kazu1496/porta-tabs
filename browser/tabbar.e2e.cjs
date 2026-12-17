// Use real chrome.tabs events in one window. The second window hosts the
// two extension views, outside that tab list. Only session IDs are simulated.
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
        '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:1'],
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
      const withSession = t => ({...t,sessionId:values[t.id] || 'porta:other'});
      chrome.tabs.query = async filter => (await query(filter)).map(withSession);
      chrome.tabs.get = async id => withSession(await get(id));
    }, sessions);
    const cost = require('./view-cost.cjs');
    await host.addInitScript(cost.instrument);
    await host.setViewportSize({width:1250,height:760});
    await host.goto(origin + '/fixture.html');
    await host.evaluate(id => {
      document.body.style = 'margin:0;display:grid;grid-template-columns:252px minmax(0,1fr);grid-template-rows:42px 1fr;background:#e6e9f6';
      for (const key of ['panel','tabbar']) {
        const frame = document.createElement('iframe');
        frame.name = key;
        frame.style = 'border:0;display:block;width:100%;height:100%;min-width:0';
        if (key === 'panel') frame.style.cssText += ';height:100vh;grid-row:1/3';
        frame.src = key + '.html?window=' + id + (key === 'panel' ? '&bar=1' : '');
        document.body.append(frame);
      }
    }, windowId);
    const side = host.frameLocator('[name=panel]'), bar = host.frameLocator('[name=tabbar]');
    const session = name => side.getByRole('button', {name, exact:true});
    const tab = name => bar.getByRole('tab', {name, exact:true});
    const selected = name => bar.getByRole('tab', {name, selected:true, exact:true}).waitFor();
    await session('仕事用').waitFor();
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
    const {metadata, switches} = await cost.measure(host, pages, ids);
    // Wall time is reported for diagnosis only. The contract is that the
    // isolated workload does not scan all tabs or redraw unchanged rows.
    for (const sample of [metadata, switches]) {
      assert.equal(sample.queries, 0);
      assert.equal(sample.reads, 0);
      assert.equal(sample.rebuilds, 0);
    }
    assert.equal(switches.lookups, 24);
    assert.equal(switches.labels, 0);
    assert.equal(metadata.labels, 24);
    if (process.env.PORTA_BAR_PREVIEW) {
      await host.evaluate(() => {
        const main = document.createElement('main');
        main.style = 'background:#f6f7fc;font:14px system-ui;color:#222748;text-align:center';
        main.innerHTML = '<div style="height:48px;display:flex;align-items:center;background:white;gap:19px;padding:0 19px;border-bottom:1px solid #dedff0"><span>←　→　↻</span><span style="flex:1;border-radius:20px;text-align:left;color:#78809f;background:#f0f3f9;padding:7px 16px">検索キーワードまたは URL を入力</span><span style="color:#5846cc">仕事用 ▾</span><span>☆　⋮</span></div><img src="porta.svg" width="60" style="margin-top:170px"><h1 style="font-size:26px;margin:18px 0 10px">仕事用のタブ</h1><div style="color:#6d7598">同じセッションのタブでログイン状態を共有します。</div><div style="margin:32px auto;padding:10px 10px 10px 20px;border:1px solid #dedff0;border-radius:16px;width:470px;background:white;box-shadow:0 6px 22px #2f306609;display:flex;align-items:center;justify-content:space-between;color:#7b84a1">検索キーワードまたは URL<span style="color:white;background:#5e50ed;padding:12px 22px;border-radius:10px">開く　↗</span></div>';
        document.body.append(main);
      });
      await host.screenshot({path:process.env.PORTA_BAR_PREVIEW});
    }
    await tab(titles[2]).click();
    await selected(titles[2]);
    await session('個人用').click();
    await selected(titles[1]);
    assert.equal(await bar.getByRole('tab').count(), 1);
    await session('仕事用').click();
    await selected(titles[2]);
    await bar.locator('#add').click();
    await host.waitForFunction(id => document.querySelector('[name=tabbar]').contentWindow.location.hash === '#child-' + id + '-1',ids[2]);
    await side.getByRole('button',{name:'仕事用のセクションを移動'}).click();
    await side.locator('#destinations').getByRole('button',{name:'プライベート'}).click();
    await side.locator('[data-section=private] .sessionRow[data-slot=b]').waitFor();
    await selected(titles[2]);
    await side.locator('#collapse').click();
    await host.evaluate(() => { document.body.style.gridTemplateColumns = '74px minmax(0,1fr)'; });
    await session('仕事用').waitFor();
    assert.equal(await side.locator('.sessionRow:visible').count(),3);
    await side.locator('#collapse').click();
    await host.evaluate(() => { document.body.style.gridTemplateColumns = '252px minmax(0,1fr)'; });
    await side.locator('#newSite').click();
    await side.getByText('資料').waitFor();
    await side.getByRole('button',{name:'閉じる',exact:true}).click();
    await host.setViewportSize({width:490,height:760});
    await bar.locator('#next:visible').waitFor();
    await bar.locator('#next').click();
    await host.setViewportSize({width:1250,height:760});
    await bar.locator('#next').waitFor({state:'hidden'});
    await tab(titles[3]).dragTo(tab(titles[0]));
    await bar.locator('.tab:first-child[data-tab-id="' + ids[3] + '"]').waitFor();
    assert.deepEqual((await list()).filter(t => sessions[t.id] === 'porta:work').map(t => t.id), [ids[3],ids[0],ids[2]]);
    await bar.getByRole('button',{name:titles[2] + ' を閉じる'}).click();
    await selected(titles[0]);
    await tab(titles[3]).click({button:'middle'});
    await tab(titles[3]).waitFor({state:'detached'});
    await side.locator('.chosen .tabCount').getByText('1',{exact:true}).waitFor();
    await session('一時セッション · abcdef').click();
    await selected(titles[4]);
    assert.equal(await bar.getByRole('tab').count(), 1);
    await side.locator('#plus').click();
    await host.waitForFunction(() => document.querySelector('[name=panel]').contentWindow.location.hash.startsWith('#new-'));
    assert.deepEqual(errors, []);
    console.log('PASS horizontal session tabs, last active, scoped +, session moves, rail, overflow, reorder and close (simulated session IDs)');
  } finally {
    await context?.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5});
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
