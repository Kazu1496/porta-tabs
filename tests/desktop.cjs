const { app } = require('electron');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { boot } = require('../desktop/main');
app.setPath('userData', mkdtempSync(join(tmpdir(), 'porta-ui-')));
app
  .whenReady()
  .then(async () => {
    const launches = [];
    const { win } = await boot({
      find: (key) => key,
      start: async (...args) => {
        launches.push(args);
        return Object.assign(new EventEmitter(), { pid: process.pid });
      },
    });
    const js = (code) => win.webContents.executeJavaScript(code);
    const click = (selector) =>
      js('document.querySelector(' + JSON.stringify(selector) + ').click()');
    async function waitFor(expr) {
      for (let i = 0; i < 100; i++) {
        if (await js(expr)) return;
        await new Promise((r) => setTimeout(r, 60));
      }
      throw Error(expr + ' : ' + (await js('document.body.innerText')));
    }
    await waitFor('document.querySelectorAll("article").length===6');
    assert.equal(await js('typeof require'), 'undefined');
    await js('Promise.all([...document.images].map(img=>img.decode()))');
    await new Promise((r) => setTimeout(r, 650));
    if (process.env.PORTA_SCREENSHOT)
      writeFileSync(process.env.PORTA_SCREENSHOT, (await win.webContents.capturePage()).toPNG());
    await click('.one');
    await waitFor('document.querySelector("#setup").open');
    await click('#store');
    await click('article .open');
    await waitFor('document.querySelector(".live")!==null');
    assert.equal(launches[0][1], launches[1][1]);
    assert.match(launches[0][2], /chromewebstore.google.com/);
    await click('#add');
    await js(
      "document.querySelector('#name').value='test';document.querySelector('#url').value='https://example.org/';document.querySelector('#browserChoice').value='edge'",
    );
    await click('#form .primary');
    await waitFor('document.querySelectorAll("article").length===7');
    await click('article:last-child .one');
    await click('#store');
    await waitFor('document.querySelectorAll(".live").length===2');
    assert.equal(launches[2][0], 'edge');
    assert.match(launches[2][2], /microsoftedge.microsoft.com/);
    assert.notEqual(launches[0][1], launches[2][1]);
    await click('#new');
    await click('#createTemporary');
    await waitFor('document.querySelector(".persist")!==null');
    await click('.persist');
    await js("document.querySelector('#url').value='https://example.com/'");
    await click('#form .primary');
    await waitFor('document.querySelector(".persist")===null');
    console.log('Desktop UI smoke test passed');
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
