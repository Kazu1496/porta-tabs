// Two real Chrome launches. Simulate only the native session labels and
// trusted frame acknowledgements. This does not test partition isolation.
'use strict';
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Exercise the actual driver. Keep 206px through two collapse requests
// and 60px through one expansion even though the URL is already committed.
async function verifyExpansion(host, windowId, origin, home, messages) {
  await host.setViewportSize({width:206,height:760});
  await host.addScriptTag({url:origin + '/frame_test.js'});
  let expansions = 0, collapses = 0;
  const resize = frame => {
    if (frame !== host.mainFrame()) return;
    const hash = new URL(frame.url()).hash;
    if (hash === '#rail' && ++collapses === 3)
      return host.setViewportSize({width:60,height:760});
    if (collapses >= 3 && hash === '#wide' && ++expansions === 2)
      return host.setViewportSize({width:206,height:760});
  };
  host.on('framenavigated',resize);
  try {
    await host.evaluate(async ({windowId,home}) => {
      const active = async () => {
        const [tab] = await chrome.tabs.query({windowId,active:true});
        return {...tab,width:1240-innerWidth};
      };
      const click = selector => document.querySelector(selector).click();
      const until = async (name,condition) => {
        await sendFrameEvent('http://' + home + '/frame/', 'step-' + name);
        for (let attempt = 0; attempt < 100; ++attempt) {
          if (await condition()) return;
          await new Promise(resolve => setTimeout(resolve,50));
        }
        throw Error('Layout timeout at ' + name + ' width ' + innerWidth);
      };
      await checkFrameLayout({active,click,until});
    }, {windowId,home});
    assert.equal(collapses,3);
    assert.equal(expansions,2);
    assert.deepEqual(messages,['layout','work','navigation','rail-signal','rail-panel',
      'rail-content','personal','wide-signal','wide-panel','wide-content']);
    console.log('PASS recovery after two missed collapse signals at 206px (simulated native layout)');
    console.log('PASS frame callbacks and 206 -> 60 -> 206 after a missed expansion (simulated native layout)');
  } finally {
    host.off('framenavigated',resize);
    await host.setViewportSize({width:1024,height:760});
  }
}

async function run(binary) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'porta-resume-'));
  const profile = path.join(root, 'profile');
  let context;
  try {
    for (const round of [1, 2]) {
      const home = 'localhost:' + (9140 + round);
      const folder = execFileSync('python3', ['-B','-c',
        'from sidebar import prepare, Path; import sys; print(prepare(Path(sys.argv[1]), sys.argv[2], True, shell=True))',
        profile, home], {cwd:__dirname, encoding:'utf8'}).trim();
      fs.writeFileSync(path.join(folder, 'fixture.html'), '<!doctype html><title>Porta</title>');
      if (round === 1) fs.copyFileSync(path.join(__dirname,'frame_test.js'),path.join(folder,'frame_test.js'));
      context = await chromium.launchPersistentContext(profile, {
        executablePath:binary, headless:false, chromiumSandbox:true,
        ignoreDefaultArgs:['--disable-extensions'],
        args:['--load-extension=' + folder, '--disable-extensions-except=' + folder,
          '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--proxy-server=http://127.0.0.1:1'],
      });
      context.setDefaultTimeout(12000);
      const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
      const origin = 'chrome-extension://' + new URL(worker.url()).host;
      const windowId = await worker.evaluate(async () => (await chrome.windows.getLastFocused()).id);
      await context.route('http://localhost:*/*', route => route.fulfill({
        contentType:'text/html', body:'<meta charset=utf-8><title>' + (route.request().url().endsWith('/a') ? '個人用' : '仕事用') + ' — Porta</title>',
      }));
      const messages = [];
      await context.route('http://' + home + '/frame/step-*', route => {
        messages.push(route.request().url().split('/step-')[1]);
        return route.fulfill({headers:{'Access-Control-Allow-Origin':origin},body:'Porta frame test'});
      });
      await context.route('https://example.test/**', route => route.fulfill({
        contentType:'text/html', body:'<title>Example</title>',
      }));
      let releaseBackground;
      if (round === 2) await context.route('https://example.test/personal', route => {
        releaseBackground = () => route.fulfill({contentType:'text/html', body:'<title>Personal</title>'});
      });
      await context.pages()[0].goto('http://' + home + '/a');
      await (await context.newPage()).goto('http://' + home + '/b');
      const ids = await worker.evaluate(async windowId => (await chrome.tabs.query({windowId})).map(t => t.id), windowId);
      const [host] = await Promise.all([context.waitForEvent('page'),
        worker.evaluate(url => chrome.windows.create({url}), origin + '/fixture.html')]);
      const errors = [];
      let bar;
      host.on('pageerror', e => errors.push(e.message));
      await host.addInitScript(({ids, windowId, round}) => {
        if (!chrome.tabs) return;
        const sessions = {[ids[0]]:'porta:personal', [ids[1]]:'porta:work'};
        const query = chrome.tabs.query.bind(chrome.tabs), get = chrome.tabs.get.bind(chrome.tabs);
        const item = t => ({...t,sessionId:sessions[t.id] || 'porta:other'});
        chrome.tabs.query = async filter => (await query(filter)).map(item);
        chrome.tabs.get = async id => {
          const tab = item(await get(id));
          if (tab.url === 'about:blank') tab.url = 'data:text/html;charset=utf-8;base64,QQ==';
          return tab;
        };
        window.signals = [];
        window.addEventListener('hashchange', async event => {
          const hash = new URL(event.newURL).hash;
          window.signals.push(hash.replace(/^(#(?:new|created|child))-.+$/, '$1'));
          const match = /^#new-(\d+)(?:-(.+))?$/.exec(location.hash);
          if (!match) return;
          const key = match[2];
          if (round === 2 && key && key !== 'fresh') {
            await new Promise(resolve => { window.resume = resolve; });
            window.resume = null;
            if (location.hash !== match[0]) throw Error('Lost native request');
          }
          const tab = await chrome.tabs.create({windowId, url:'about:blank', active:key === 'fresh'});
          sessions[tab.id] = key === 'personal' || key === 'work' ? 'porta:' + key :
            key ? 'porta:saved:' + (key === 'fresh' ? crypto.randomUUID() : key) : 'porta:temporary:' + crypto.randomUUID();
          location.replace('#created-' + match[1] + '-' + tab.id);
        });
      }, {ids, windowId, round});
      if (round === 1) await worker.evaluate(() => chrome.storage.local.set({portaWorkspaceV1:[null]}));
      const panel = origin + '/panel.html?window=' + windowId + '&bar=1&layout=b&persist=1';
      if (round === 2) {
        let resume;
        const waiting = new Promise(resolve => { resume = resolve; });
        await host.route(origin + '/restore.js', async route => {
          await waiting;
          await route.continue();
        }, {times:1});
        await host.setViewportSize({width:360,height:440});
        await host.clock.install();
        const deadline = await host.evaluate(() => Date.now() + 15000);
        const paused = host.waitForRequest(origin + '/restore.js');
        const opening = host.goto(panel + '&startup=' + deadline);
        await paused;
        await host.clock.fastForward(15001);
        resume();
        await opening;
        const notice = host.getByRole('dialog', {name:'タブの復元を中断しました'});
        await notice.waitFor();
        assert.equal(await host.locator('#startup').isVisible(),false);
        assert.match(await notice.innerText(),/もう一度開いてください/);
        assert.equal(await notice.evaluate(node => {
          const box = node.getBoundingClientRect();
          return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
        }),true);
        await host.waitForFunction(() => window.signals.length >= 2);
        assert.deepEqual(await host.evaluate(() => window.signals),['#wide','#startup-error']);
        await notice.getByRole('button', {name:'閉じる'}).click();
        await host.waitForFunction(() => location.hash === '#wide');
        await host.setViewportSize({width:1280,height:720});
        await host.locator('#preferences').click();
        await host.waitForFunction(() => location.hash === '#modal');
        await host.locator('#settingsClose').click();
        await host.waitForFunction(() => location.hash === '#wide');
        assert.equal(await host.locator('#startup').isVisible(),false);
        const stillHome = await worker.evaluate(async windowId =>
          (await chrome.tabs.query({windowId})).map(t => t.url),windowId);
        assert.deepEqual(stillHome,['http://' + home + '/a','http://' + home + '/b']);
        const saved = await worker.evaluate(async () => (await chrome.storage.local.get('portaWorkspaceV1')).portaWorkspaceV1);
        assert.equal(saved.length,4);
        assert.equal(saved[3].active,true);

        await worker.evaluate(row => chrome.storage.local.set({portaWorkspaceV1:[row]}),saved[3]);
        await host.goto(panel + '&startup=' + (await host.evaluate(() => Date.now()+15000)));
        await host.waitForFunction(() => !!window.resume);
        const request = await host.evaluate(() => location.hash.split('-')[1]);
        await host.clock.fastForward(15001);
        await notice.waitFor();
        assert.equal(await host.locator('#startup').isVisible(),false);
        await host.waitForFunction(() => window.signals.at(-1) === '#startup-error');
        assert.deepEqual(await host.evaluate(() => window.signals),['#wide','#modal','#new','#startup-error']);
        await host.evaluate(({request,id}) => location.replace('#created-' + request + '-' + id),
          {request,id:ids[0]});
        await host.waitForFunction(() => window.signals.at(-1) === '#created');
        assert.equal(await notice.isVisible(),true);
        await notice.getByRole('button', {name:'閉じる'}).click();
        await host.waitForFunction(() => location.hash === '#wide');
        assert.deepEqual(await worker.evaluate(async id => (await chrome.tabs.query({windowId:id})).map(t => t.url),
          windowId),stillHome);
        assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get('portaWorkspaceV1')),
          {portaWorkspaceV1:[saved[3]]});
        console.log('PASS narrow restart notice and late creation reply after timeout');

        [bar] = await Promise.all([context.waitForEvent('page'),
          worker.evaluate(url => chrome.windows.create({url}), origin + '/fixture.html')]);
        bar.on('pageerror', e => errors.push(e.message));
        await bar.addInitScript(({ids, saved}) => {
          const query = chrome.tabs.query.bind(chrome.tabs), get = chrome.tabs.get.bind(chrome.tabs);
          const item = tab => ({...tab,sessionId:tab.id === ids[0] ? 'porta:personal' :
            tab.id === ids[1] ? 'porta:work' : saved});
          const pending = Promise.withResolvers();
          chrome.tabs.get = async id => item(await get(id));
          chrome.tabs.query = async filter => {
            const tabs = await query(filter);
            if (tabs.length > 2 && !sessionStorage.reopened) {
              window.resume = pending.resolve;
              await pending.promise;
              // Keep the right active tab but deliver an earlier order.
              tabs.reverse();
            }
            return tabs.map(item);
          };
        }, {ids,saved:saved[3].id});
        await bar.goto(origin + '/tabbar.html?window=' + windowId + '&layout=b');
        await bar.waitForFunction(() => location.hash === '#ready');
        await host.bringToFront();
        await worker.evaluate(rows => chrome.storage.local.set({portaWorkspaceV1:rows}),saved);
        await host.goto(panel + '&startup=' + (await host.evaluate(() => Date.now()+15000)));
      } else {
        await host.goto(panel + '&startup=0');
        await host.locator('.sessionRow.chosen').waitFor();
        assert.equal(await host.evaluate(() => window.signals.includes('#modal')),false);
        assert.equal(await host.getByRole('dialog').count(),0);
        assert.match(await host.locator('.addSession').first().getAttribute('title'),/保存セッション/);
        await host.goto(panel);
      }
      const wait = async fn => {
        for (let attempt = 0; attempt < 120; ++attempt) {
          if (await host.evaluate(fn, windowId)) return;
          await new Promise(resolve => setTimeout(resolve, 75));
        }
        console.error(errors);
        throw Error('Timeout waiting for ' + fn);
      };
      if (round === 1) {
        const error = host.getByRole('dialog', {name:'タブの復元を中断しました'});
        await error.waitFor();
        assert.equal(await host.locator('#startup').isVisible(),false);
        assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get('portaWorkspaceV1')),
          {portaWorkspaceV1:[null]});
        await error.getByRole('button', {name:'閉じる'}).click();
        await wait(() => location.hash === '#wide');
        await worker.evaluate(() => chrome.storage.local.remove('portaWorkspaceV1'));
        await host.reload();
      } else {
        await wait(() => !!window.resume);
        assert.equal(await host.evaluate(async id => (await chrome.tabs.query({windowId:id})).length,windowId),2);
        const progress = host.getByRole('progressbar', {name:'タブの準備'});
        assert.equal(await progress.getAttribute('max'), '4');
        assert.equal(await progress.getAttribute('value'), '2');
        const dialog = host.getByRole('dialog', {name:'セッションを復元しています'});
        const status = dialog.getByRole('status');
        assert.equal((await status.innerText()).replace(/\s/g,''), 'Portaセッションを復元しています2/4');
        assert.equal(await dialog.evaluate(node => {
          const w = innerWidth - 1, h = innerHeight - 1;
          return getComputedStyle(node).backgroundColor === 'rgb(25, 27, 32)' &&
            [[0,0],[w,0],[w,h],[0,h],[w/2,h/2]].every(([x,y]) => node.contains(document.elementFromPoint(x,y)));
        }),true);
        assert.deepEqual(await host.evaluate(() => window.signals),['#wide','#modal','#new']);
        const button = await host.locator('#collapse').boundingBox();
        await host.mouse.click(button.x + 5, button.y + 5);
        await host.keyboard.press('Escape');
        assert.equal(await dialog.isVisible(),true);
        assert.equal(await host.locator('html.compact').count(),0);
        if (process.env.PORTA_STARTUP_SCREENSHOT) await host.screenshot({path:process.env.PORTA_STARTUP_SCREENSHOT});
        await host.setViewportSize({width:360,height:440});
        assert.deepEqual(await dialog.boundingBox(),{x:0,y:0,width:360,height:440});
        await host.mouse.click(351,5);
        assert.equal(await dialog.isVisible(),true);
        await host.setViewportSize({width:1280,height:720});
        await host.emulateMedia({reducedMotion:'reduce'});
        await host.evaluate(() => window.resume());
        await wait(() => !!window.resume);
        assert.equal(await progress.getAttribute('value'),'3');
        assert.ok((await status.innerText()).includes('3 / 4'));
        assert.equal(await dialog.evaluate(node => node.getAnimations({subtree:true}).length),0);
        await host.evaluate(() => window.resume());
        await bar.waitForFunction(() => !!window.resume);
        await wait(async id => (await chrome.storage.session.get(id + ':restored'))[id + ':restored']);
        await wait(async id => (await chrome.tabs.query({windowId:id,active:true}))[0].status === 'complete');
        const restored = await host.evaluate(id => chrome.tabs.query({windowId:id}),windowId);
        assert.equal(restored[3].active,true);
        assert.ok(ids.includes(Number(await bar.locator('#row .active').getAttribute('data-tab-id'))));
        assert.equal(await dialog.isVisible(),true,'the tab bar still shows a home tab');
        await bar.evaluate(() => window.resume());
        await bar.locator('#row .active[data-tab-id="' + restored[3].id + '"]:first-child').waitFor();
        assert.equal(await dialog.isVisible(),true,'the restored tabs are still reversed');
        await bar.evaluate(() => { sessionStorage.reopened = 'yes'; });
        await bar.reload();
        await dialog.waitFor({state:'hidden'});
        assert.deepEqual(await bar.locator('#row .tab').evaluateAll(nodes =>
          nodes.map(node => [Number(node.dataset.tabId),node.classList.contains('active')])),
          [[restored[2].id,false],[restored[3].id,true]]);
        console.log('PASS cover until the tab bar shows both restored tabs in order with the last selected');
        await wait(() => location.hash === '#wide' && window.signals.at(-1) === '#wide');
        assert.deepEqual(await host.evaluate(() => window.signals),
          ['#wide','#modal','#new','#created','#new','#created','#wide']);
        assert.equal(await host.locator('.sessionRow.chosen .siteTitle').innerText(),'再開テスト');
        await releaseBackground();
        console.log('PASS startup cover at 2/4 and 3/4, then selected session with background request pending');
      }
      await wait(async id => (await chrome.storage.session.get(id + ':restored'))[id + ':restored']);
      if (round === 1) {
        await host.reload();
        await host.locator('.sessionRow.chosen').waitFor();
        assert.equal(await host.evaluate(() => window.signals.includes('#modal')),false);
        await verifyExpansion(host,windowId,origin,home,messages);
        await host.locator('[data-section=work] .addSession').click();
        await host.locator('[data-section=work] .sessionRow[data-slot=other]').waitFor();
        await host.evaluate(async ({ids,windowId}) => {
          const tab = (await chrome.tabs.query({windowId})).find(t => t.sessionId.startsWith('porta:saved:'));
          await chrome.storage.local.set({['sessionName:' + tab.sessionId]:'再開テスト'});
          await chrome.tabs.update(ids[0], {url:'https://example.test/personal'});
          await chrome.tabs.update(ids[1], {url:'https://example.test/work'});
          await chrome.tabs.update(tab.id, {url:'https://example.test/first'});
          location.replace('#new-31-' + tab.sessionId.slice('porta:saved:'.length));
        }, {ids,windowId});
        await wait(async windowId => (await chrome.tabs.query({windowId})).length === 4);
        await host.locator('[data-section=private] .addSession').click({modifiers:['Shift']});
        await host.locator('[data-section=private] .sessionRow[data-slot=other]').waitFor();
        await host.evaluate(async windowId => {
          const list = await chrome.tabs.query({windowId});
          if (list.length !== 5 || !list[4].sessionId.startsWith('porta:temporary:')) throw Error('Expected temporary session');
          await chrome.tabs.update(list[4].id, {url:'https://example.test/temporary'});
          await chrome.tabs.update(list[3].id, {url:'https://example.test/second',active:true});
        }, windowId);
        await wait(async () => {
          const rows = (await chrome.storage.local.get('portaWorkspaceV1')).portaWorkspaceV1;
          return rows?.length === 4 && rows[3].active && rows[3].url.endsWith('/second') &&
            rows[2].url.endsWith('/first') && rows[2].id === rows[3].id;
        });
      } else {
        await wait(async windowId => (await chrome.tabs.query({windowId})).filter(t => t.url?.startsWith('https://example.test/')).length === 4);
        const tabs = await host.evaluate(id => chrome.tabs.query({windowId:id}), windowId);
        assert.equal(tabs.length,4);
        assert.deepEqual(tabs.map(t => new URL(t.url).pathname), ['/personal','/work','/first','/second']);
        assert.equal(tabs[3].active, true);
        assert.equal(tabs[2].sessionId, tabs[3].sessionId);
        await host.locator('[data-section=work] .sessionRow.chosen .siteTitle').filter({hasText:'再開テスト'}).waitFor();
        await host.locator('#collapse').click();
        await wait(() => location.hash === '#rail');
        await host.locator('#collapse').click();
        await host.locator('#preferences').click();
        await host.getByRole('dialog', {name:'1Password 設定'}).waitFor();
        await host.locator('#settingsClose').click();
        await wait(() => location.hash === '#wide');
      }
      assert.deepEqual(errors, []);
      await context.close();
      context = null;
    }
    console.log('PASS restart with four tabs, selected tab, persistent name and section (simulated native partitions)');
  } finally {
    if (context) await context.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5});
  }
}
module.exports = run;
if (require.main === module) run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
