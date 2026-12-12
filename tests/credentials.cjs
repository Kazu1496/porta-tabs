// All test pages and vault contents are fixtures. Never connect to a personal vault.
const { app } = require('electron');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const assert = require('node:assert/strict');
const { boot } = require('../desktop/main');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const root = fs.mkdtempSync(join(tmpdir(), 'porta-login-'));
app.setPath('userData', root);
const origin = 'https://login.example.test';
const record = {
  id: 'id1',
  vaultId: 'preferred',
  category: 'Login',
  state: 'active',
  title: 'Test login',
  websites: [{ url: origin + '/account', autofillBehavior: 'ExactDomain' }],
};
const entry = {
  ...record,
  fields: [
    { id: 'username', fieldType: 'Text', value: 'alice' },
    { id: 'password', fieldType: 'Concealed', value: 'fake-example' },
  ],
};
async function test() {
  let reads = 0,
    choices = 0;
  const client = async (account) => {
    assert.equal(account, 'Test');
    return {
      vaults: { list: async () => [{ id: 'preferred', title: 'Sample vault' }] },
      items: {
        list: async (vault) => {
          assert.equal(vault, 'preferred');
          return [record, { ...record, id: 'wrong', websites: [] }];
        },
        get: async (vault, id) => {
          reads++;
          assert.equal(id, record.id);
          return entry;
        },
      },
    };
  };
  let change;
  const choose = async (win, host, items) => {
    assert.equal(host, 'login.example.test');
    assert.deepEqual(items, [record]);
    choices++;
    if (change) await change();
    return items[0];
  };
  const { win, tabs, store } = await boot({ client, choose, find: () => false });
  const js = (code) => win.webContents.executeJavaScript(code);
  const click = (id) => js('document.getElementById("' + id + '").click()');
  async function waitFor(fn) {
    for (let n = 0; n < 160; n++) {
      if (await fn()) return;
      await sleep(40);
    }
    throw Error('Timed out: ' + fn + ' ' + (await js('document.body.innerText')));
  }
  await waitFor(() => js('!document.querySelector("#welcome").hidden'));
  await click('preferences');
  await waitFor(() => js('document.querySelector("#setup").open'));
  await click('useFill');
  await js('document.querySelector("#account").value="Test"');
  await click('connectVaults');
  await waitFor(() => js('document.querySelector("#vault").value==="preferred"'));
  if (process.env.PORTA_SCREENSHOT) {
    await sleep(400);
    fs.writeFileSync(
      process.env.PORTA_SCREENSHOT.replace('.png', '-credentials.png'),
      (await win.webContents.capturePage()).toPNG(),
    );
  }
  await click('apply');
  await waitFor(() => store.shared.autofill?.vault === 'preferred');
  const page =
    '<form method="post"><input autocomplete="username"><input type="password" autocomplete="current-password"><button>Login</button></form>';
  async function open() {
    tabs.temp();
    const t = tabs.items.get(tabs.current);
    t.wc.session.protocol.handle(
      'https',
      () => new Response(page, { headers: { 'Content-Type': 'text/html' } }),
    );
    const loaded = once(t.wc, 'did-finish-load');
    tabs.navigate(t, origin);
    await loaded;
    await waitFor(() => !t.wc.isLoading());
    return t;
  }
  const a = await open();
  const b = await open();
  const values = (t) =>
    t.wc.executeJavaScript('Array.from(document.querySelectorAll("input"),x=>x.value)');
  assert.equal(
    await b.wc.executeJavaScript('typeof window.porta+":"+typeof window.require'),
    'undefined:undefined',
  );
  await waitFor(() =>
    js('!document.querySelector("#key").hidden&&snapshot.current==="' + b.row.id + '"'),
  );
  await click('key');
  await waitFor(() => js('!document.querySelector("#key").disabled'));
  assert.equal(await js('document.querySelector("#notice").textContent'), '');
  assert.deepEqual(await values(b), ['alice', 'fake-example']);
  assert.deepEqual(await values(a), ['', '']);
  assert.equal(reads, 1);
  const fill = (id) => js('window.porta.request("fill",' + JSON.stringify(id) + ')');
  change = () => tabs.select(a.row.id);
  assert.match((await fill(b.row.id)).error, /中止/);
  assert.equal(reads, 1);
  change = async () => {
    await a.wc.executeJavaScript('history.pushState({}, "", "/next")');
  };
  assert.match((await fill(a.row.id)).error, /中止/);
  assert.equal(reads, 1);
  change = null;
  const setForm = (html) =>
    a.wc.executeJavaScript('document.body.innerHTML=' + JSON.stringify(html));
  for (const html of [
    page.replace('method', 'action="https://other.test" method'),
    page.replace('current-password', 'new-password'),
    '<input type=password hidden>',
    '<iframe srcdoc="<input type=password>"></iframe>',
  ]) {
    await setForm(html);
    assert.match((await fill(a.row.id)).error, /ログイン欄/);
  }
  assert.equal(choices, 3);
  await setForm('<input autocomplete="username">');
  await fill(a.row.id);
  assert.deepEqual(await values(a), ['alice']);
  assert.equal(reads, 2);
  assert.ok(!fs.readFileSync(store.file, 'utf8').includes('fake-example'));
  console.log(
    'Settings, private one-shot fill, exact account selection, tab changes, form guards and username-only login passed.',
  );
  // A test authenticator exercises the embedded tab's native WebAuthn API without any real credentials.
  const debug = a.wc.debugger;
  debug.attach();
  await debug.sendCommand('WebAuthn.enable');
  await debug.sendCommand('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const ok = await a.wc.executeJavaScript(
    `(async()=>{
   const challenge=()=>crypto.getRandomValues(new Uint8Array(32));
   const cred=await navigator.credentials.create({publicKey:{challenge:challenge(),rp:{id:location.hostname,name:'Sample'},user:{id:challenge(),name:'Example',displayName:'Test'},pubKeyCredParams:[{type:'public-key',alg:-7}],authenticatorSelection:{residentKey:'required'},timeout:15000}});
   const login=await navigator.credentials.get({publicKey:{challenge:challenge(),rpId:location.hostname,allowCredentials:[{type:'public-key',id:cred.rawId}],timeout:15000}});
   return login.id===cred.id;
 })()`,
    true,
  );
  debug.detach();
  assert.ok(ok);
  console.log(
    'In-tab WebAuthn registration and authentication passed with a virtual authenticator.',
  );
}
app
  .whenReady()
  .then(test)
  .then(() => app.exit(0))
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
