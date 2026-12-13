const { app, BrowserWindow } = require('electron');
const { parseStatus } = require('../desktop/passkey-status');
const { present } = require('../desktop/chooser');
const { Autofill } = require('../desktop/onepassword');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');
app.setPath('userData', fs.mkdtempSync(join(tmpdir(), 'porta-pick-')));
async function wait(test) {
  for (let i = 0; i < 120; i++) {
    if (await test()) return;
    await sleep(50);
  }
  throw Error('Timeout: ' + test);
}
async function test() {
  const parent = new BrowserWindow({ width: 1150, height: 820 });
  const select = new Autofill().select;
  const host = 'accounts.example.com';
  const options = ['開発チーム', '個人アカウント', '経理部'].map((title, i) => ({
    id: 'secret-id-' + i,
    title,
    fields: [{ value: 'secret-field' }],
  }));
  let modal;
  const js = (code) => modal.webContents.executeJavaScript(code);
  async function open() {
    modal = parent.getChildWindows()[0];

    await wait(() => !modal.isDestroyed() && modal.isVisible());
    await sleep(140);
    assert.equal(await js('typeof require+":"+typeof window.porta'), 'undefined:undefined');
    assert.equal(await js('document.body.innerText.includes("secret-")'), false);
  }
  // The final click destroys the frame before executeJavaScript can return
  // on some runners. Resolve coordinates first, then wait on the parent side.
  async function clickToClose(selector) {
    const point = await js(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button || button.disabled) throw Error('Expected an enabled button');
      const rect = button.getBoundingClientRect();
      return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    })()`);
    const closed = once(modal, 'closed', { signal: AbortSignal.timeout(8000) });
    modal.focus();
    for (const type of ['mouseDown', 'mouseUp']) {
      modal.webContents.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
    }
    await closed;
  }
  async function shot(name) {
    if (!process.env.PORTA_SCREENSHOT) return;
    await sleep(200);
    fs.writeFileSync(
      process.env.PORTA_SCREENSHOT.replace('.png', '-' + name + '.png'),
      (await modal.webContents.capturePage()).toPNG(),
    );
  }
  const start = (items = options) =>
    select(parent, host, items, false, { vault: 'チーム共有', source: parent.webContents });
  let result = start();
  await open();
  assert.equal(await js('document.querySelector("#confirm").disabled'), true);
  await js('document.querySelectorAll(".row")[1].click()');
  await shot('chooser');
  await clickToClose('#confirm');
  assert.equal(await result, options[1]);
  result = start([options[0]]);
  await open();
  await shot('single');
  await clickToClose('#cancel');
  assert.equal(await result, null);
  result = start([...options, ...options]);
  await open();
  await js(
    "document.querySelector('#search').value='経理';document.querySelector('#search').dispatchEvent(new Event('input'))",
  );
  assert.equal(await js('document.querySelectorAll(".row:not([hidden])").length'), 2);
  await parent.loadURL('about:blank#new');
  assert.equal(await result, null);
  let status = 'disabled',
    opened = 0;
  const provider = (check) =>
    present(
      parent,
      { kind: 'provider', host },
      {
        check,
        settings: async () => opened++,
        unlock: async () => (opened += 10),
      },
    );
  // Regression: the OS can offer 1Password despite an inconclusive diagnostic.
  result = provider(async () => parseStatus('unsupported missing\r\n'));
  await open();
  await wait(() => js('document.querySelector("#providers").dataset.state==="unknown"'));
  assert.ok(
    await js(
      'document.querySelector("#diagnostic").textContent.includes("P-unsupported / L-missing")',
    ),
  );
  assert.ok(await js('document.querySelector("#help").textContent.includes("再設定は不要")'));
  assert.ok(
    await js('document.querySelector("#stepTwo").textContent.includes("パスワードを入力する前")'),
  );
  assert.ok(await js('document.querySelector("#verb").textContent==="閉じる"'));
  assert.ok(await js('!document.querySelector("#settings").hidden'));
  await shot('provider');
  await clickToClose('#confirm');
  assert.equal(await result, null);
  assert.equal(opened, 0);
  result = provider(async () => ({
    status,
    code: status === 'unknown' ? 'P-80070005 / L-80070005' : undefined,
  }));
  await open();
  await wait(() => js('document.querySelector("#providers").dataset.state==="disabled"'));
  assert.ok(await js('document.querySelector("#settings").hidden'));
  await js('document.querySelector("#confirm").click()');
  await wait(() => opened === 1);
  status = 'locked';
  await js('document.querySelector("#cancel").click()');
  await wait(() => js('document.querySelector("#providers").dataset.state==="locked"'));
  await js('document.querySelector("#confirm").click()');
  await wait(() => opened === 11);
  status = 'detected';
  await js('document.querySelector("#cancel").click()');
  await wait(() => js('document.querySelector("#providers").dataset.state==="detected"'));
  status = 'unknown';
  await js('document.querySelector("#cancel").click()');
  await wait(() => js('document.querySelector("#providers").dataset.state==="unknown"'));
  assert.ok(await js('document.querySelector("#diagnostic").textContent.includes("P-80070005")'));
  assert.ok(await js('document.querySelector("#help").textContent.includes("オフとは限りません")'));
  await shot('unknown');
  await js('document.querySelector("#settings").click()');
  await wait(() => opened === 12);
  status = 'disabled';
  await js('document.querySelector("#cancel").click()');
  await wait(() => js('document.querySelector("#providers").dataset.state==="disabled"'));
  assert.ok(await js('document.querySelector("#diagnostic").hidden'));
  status = 'enabled';
  await js('document.querySelector("#cancel").click()');
  await wait(() => js('document.querySelector("#providers").dataset.state==="enabled"'));
  assert.ok(await js('document.querySelector("#verb").textContent==="閉じる"'));
  await shot('detected');
  await clickToClose('#confirm');
  assert.equal(await result, null);
  console.log('Modal selection, search, cancellation, navigation guard and provider status passed');
}
app
  .whenReady()
  .then(test)
  .then(() => app.exit(0))
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
