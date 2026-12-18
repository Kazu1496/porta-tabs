// Two real Chrome launches. Simulate only the native session labels and
// trusted frame acknowledgements. This does not test partition isolation.
'use strict';
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Exercise the actual layout driver in the extension. Skip the first native
// expansion while keeping its committed URL, modelling a stale 60px surface.
async function verifyExpansion(host, windowId, origin, home, messages) {
  await host.setViewportSize({width:206,height:760});
  await host.addScriptTag({url:origin + '/frame_test.js'});
  let requests = 0, narrow = false;
  const resize = frame => {
    if (frame !== host.mainFrame()) return;
    const hash = new URL(frame.url()).hash;
    if (hash === '#rail') {
      narrow = true;
      return host.setViewportSize({width:60,height:760});
    }
    if (narrow && hash === '#wide' && ++requests === 2)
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
    assert.equal(requests,2);
    assert.deepEqual(messages,['layout','work','navigation','rail','personal','wide-signal','wide-panel','wide-content']);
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
      await context.pages()[0].goto('http://' + home + '/a');
      await (await context.newPage()).goto('http://' + home + '/b');
      const ids = await worker.evaluate(async windowId => (await chrome.tabs.query({windowId})).map(t => t.id), windowId);
      const [host] = await Promise.all([context.waitForEvent('page'),
        worker.evaluate(url => chrome.windows.create({url}), origin + '/fixture.html')]);
      const errors = [];
      host.on('pageerror', e => errors.push(e.message));
      await host.addInitScript(({ids, windowId}) => {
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
        window.addEventListener('hashchange', async () => {
          const match = /^#new-(\d+)(?:-(.+))?$/.exec(location.hash);
          if (!match) return;
          const key = match[2];
          const tab = await chrome.tabs.create({windowId, url:'about:blank', active:key === 'fresh'});
          sessions[tab.id] = key === 'personal' || key === 'work' ? 'porta:' + key :
            key ? 'porta:saved:' + (key === 'fresh' ? crypto.randomUUID() : key) : 'porta:temporary:' + crypto.randomUUID();
          location.replace('#created-' + match[1] + '-' + tab.id);
        });
      }, {ids, windowId});
      await host.goto(origin + '/panel.html?window=' + windowId + '&bar=1&layout=b&persist=1');
      const wait = async fn => {
        for (let attempt = 0; attempt < 120; ++attempt) {
          if (await host.evaluate(fn, windowId)) return;
          await new Promise(resolve => setTimeout(resolve, 75));
        }
        console.error(errors);
        throw Error('Timeout waiting for ' + fn);
      };
      await wait(async id => (await chrome.storage.session.get(id + ':restored'))[id + ':restored']);
      if (round === 1) {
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
