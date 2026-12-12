const { app } = require('electron');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const http = require('node:http');
const assert = require('node:assert/strict');
const { boot } = require('../desktop/main');
app.setPath('userData', mkdtempSync(join(tmpdir(), 'porta-ui-')));
const server = http.createServer((req, res) => {
  if (req.url === '/favicon.ico') {
    res.setHeader('Content-Type', 'image/png');
    return res.end(
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        'base64',
      ),
    );
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(
    '<link rel="icon" href="/favicon.ico"><title>Session test</title><h1>Porta</h1><a href="/next" target="_blank">new tab</a>',
  );
});
app
  .whenReady()
  .then(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    const launches = [];
    let passwords = 0;
    const { win, tabs, store } = await boot({
      find: (key) => key,
      start: async (...args) => {
        launches.push(args);
      },
      launchPassword: () => passwords++,
    });
    const js = (code) => win.webContents.executeJavaScript(code);
    const click = (selector) =>
      js('document.querySelector(' + JSON.stringify(selector) + ').click()');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    async function waitFor(fn) {
      for (let i = 0; i < 140; i++) {
        if (await (typeof fn === 'string' ? js(fn) : fn())) return;
        await sleep(50);
      }
      throw Error(fn + ' : ' + (await js('document.body.innerText')));
    }
    async function screenshot(label) {
      if (!process.env.PORTA_SCREENSHOT) return;
      await sleep(500);
      writeFileSync(
        process.env.PORTA_SCREENSHOT.replace('.png', label + '.png'),
        (await win.webContents.capturePage()).toPNG(),
      );
    }
    await waitFor('!document.querySelector("#welcome").hidden');
    assert.equal(await js('typeof require'), 'undefined');
    await screenshot('');
    await click('#updates');
    await waitFor(
      'document.querySelector("#updateDialog").open && !document.querySelector("#updateAction").disabled',
    );
    assert.equal(
      await js("document.querySelector('#version').textContent"),
      'v' + require('../package.json').version,
    );
    await screenshot('-update');
    await click('#updateDialog .cancel');
    await click('#preferences');
    await waitFor('document.querySelector("#setup").open');
    await js("document.querySelector('#companion').value='edge'");
    await click('#apply');
    await waitFor(() => store.shared.browser === 'edge');
    async function fresh() {
      const before = tabs.items.size;
      await click('#plus');
      await waitFor(() => tabs.items.size === before + 1);
      await waitFor('document.querySelector("#blank").hidden===false');
      await js(
        "document.querySelector('#address').value=" +
          JSON.stringify(url) +
          ";document.querySelector('#bar').requestSubmit()",
      );
      const t = tabs.items.get(tabs.current);
      await waitFor(() => t.wc.getTitle() === 'Session test' && !t.wc.isLoading());
      assert.equal(t.wc.getURL(), url);
      assert.equal(
        await t.wc.executeJavaScript('typeof window.porta+":"+typeof require'),
        'undefined:undefined',
      );
      return t;
    }
    assert.ok(await js('!document.querySelector("#service")'));
    await js(
      "document.querySelector('#keywords').value=" +
        JSON.stringify(url) +
        ";document.querySelector('#webSearch').requestSubmit()",
    );
    await waitFor(() => tabs.items.size === 1);
    const a = tabs.items.get(tabs.current);
    await waitFor(() => a.icon?.startsWith('data:image/png;base64,'));
    await waitFor('document.querySelector(".opened .favicon")!==null');
    assert.equal(a.wc.getURL(), url);
    await a.wc.executeJavaScript(
      "document.cookie='who=alice; max-age=600';localStorage.name='alice'",
    );
    const b = await fresh();
    assert.notEqual(a.wc.session, b.wc.session);
    const read = (wc) => wc.executeJavaScript("document.cookie+'|'+localStorage.getItem('name')");
    assert.equal(await read(b.wc), '|null');
    await b.wc.executeJavaScript("document.cookie='who=bob';localStorage.name='bob'");
    assert.equal(await read(a.wc), 'who=alice|alice');
    assert.equal(await read(b.wc), 'who=bob|bob');
    await click('#key');
    await waitFor(() => passwords === 1);
    await waitFor('document.querySelectorAll(".opened").length===2');
    await click('.opened .siteName');
    await waitFor(() => tabs.current === a.row.id);
    await click('#key');
    await waitFor(() => passwords === 2);
    assert.equal(launches.length, 0);
    await click('#keep');
    await waitFor('document.querySelector("#editor").open');
    await js(
      "document.querySelector('#name').value='Alice';document.querySelector('#groupName').value='QA';document.querySelector('#url').value='https://example.org/'",
    );
    await click('#form .primary');
    await waitFor(() => !a.row.temp);
    await waitFor('document.querySelector("#tabs").textContent.includes("QA")');
    await waitFor(() => tabs.current === a.row.id);
    await waitFor('document.querySelector("#keep").hidden');
    await click('#tabs .fold');
    await click('.opened .siteName');
    await waitFor(() => tabs.current === b.row.id);
    assert.equal(
      await js('document.querySelector("#tabs .fold").getAttribute("aria-expanded")'),
      'false',
    );
    await tabs.close(a.row.id);
    await tabs.open(a.row, url);
    const restored = tabs.items.get(a.row.id);
    await waitFor(() => restored.wc.getTitle() === 'Session test');
    assert.equal(await read(restored.wc), 'who=alice|alice');
    await restored.wc.executeJavaScript("document.querySelector('a').click()", true);
    await waitFor(() => tabs.items.size === 3);
    const c = tabs.items.get(tabs.current);
    await waitFor(() => c.wc.getTitle() === 'Session test');
    assert.equal(await read(c.wc), '|null');
    const partition = c.wc.session;
    await c.wc.executeJavaScript("document.cookie='temp=yes'");
    await tabs.execute({ op: 'close', id: c.row.id });
    assert.equal((await partition.cookies.get({ url })).length, 0);
    assert.equal(launches.length, 0);
    await click('#plus');
    await waitFor('!document.querySelector("#blank").hidden');
    await screenshot('-new');
    await click('#preferences');
    await waitFor('document.querySelector("#setup").open');
    assert.equal(await js("document.querySelector('#companion').value"), 'edge');
    await click('#store');
    await waitFor(() => launches.length === 1);
    assert.match(launches[0][2], /microsoftedge.microsoft.com/);
    console.log(
      'Tab UI, cookie and storage isolation, save, reopen, popup, cleanup, global 1Password controls passed',
    );
    server.close();
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
