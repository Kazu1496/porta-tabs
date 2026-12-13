const test = require('node:test');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { matches, fields, bindPasskeys, Autofill } = require('../desktop/onepassword');
const origin = 'https://example.org';
const base = {
  id: 'entry',
  category: 'Login',
  vaultId: 'chosen',
  websites: [{ url: origin + '/signin', autofillBehavior: 'AnywhereOnWebsite' }],
};
for (const [label, page, changes, allowed] of [
  ['exact HTTPS origin', origin, {}, true],
  ['wrong vault', origin, { vaultId: 'other' }, false],
  ['wrong category', origin, { category: 'Password' }, false],
  ['no item ID', origin, { id: '' }, false],
  ['missing website list', origin, { websites: null }, false],
  ['lookalike host', 'https://example.org.evil.test', {}, false],
  ['other subdomain', 'https://other.example.org', {}, false],
  ['insecure scheme', 'http://example.org', {}, false],
  ['different port', 'https://example.org:8888', {}, false],
  ['data URL', 'data:text/plain,example.org', {}, false],
])
  test('autofill origin check: ' + label, () => {
    assert.equal(matches({ ...base, ...changes }, page, 'chosen'), allowed);
  });
for (const [rule, allowed] of [
  ['ExactDomain', true],
  ['AnywhereOnWebsite', true],
  ['Never', false],
  ['unknown', false],
  [undefined, false],
]) {
  test('conflicting login rules: ' + String(rule), () => {
    const websites = [...base.websites, { url: origin, autofillBehavior: rule }];
    assert.equal(matches({ ...base, websites }, origin, 'chosen'), allowed);
  });
}
test('a username step receives no passwords or unrelated vault fields', () => {
  const item = {
    fields: [
      { id: 'password', fieldType: 'Concealed', value: 'example' },
      { id: 'username', fieldType: 'Text', value: 'sample' },
      { id: 'otp', fieldType: 'Totp', value: 'unused' },
    ],
  };
  assert.deepEqual(fields(item, { username: true }), { username: 'sample' });
  assert.deepEqual(fields(item, { password: true }), { password: 'example' });
  assert.throws(() => fields({ fields: [] }, { password: true }));
});
test('no SDK diagnostic details leak into the application UI', async () => {
  const op = new Autofill(null, () => {
    throw Error('sensitive');
  });
  await assert.rejects(op.vaults('account'), (err) => !err.message.includes('sensitive'));
});
test('native passkey chooser is restricted to the current session, main frame and RP', async () => {
  const wc = Object.assign(new EventEmitter(), {
    session: new EventEmitter(),
    isDestroyed: () => false,
    getURL: () => 'https://accounts.example.org/',
    mainFrame: {},
  });
  const t = { wc, row: { id: 't' } };
  const tabs = { items: new Map([['t', t]]), current: 't', selection: 1 };
  const details = {
    frame: wc.mainFrame,
    relyingPartyId: 'example.org',
    accounts: [{ credentialId: 'one' }, { credentialId: 'two' }],
  };
  let picks = 0;
  bindPasskeys(tabs, t, async (w, host, items) => {
    picks++;
    return items[1];
  });
  const select = (data) =>
    new Promise((resolve) => wc.session.emit('select-webauthn-account', {}, data, resolve));
  assert.equal(await select(details), 'two');
  assert.equal(await select({ ...details, frame: {} }), undefined);
  assert.equal(await select({ ...details, relyingPartyId: 'xample.org' }), undefined);
  const pending = select(details);
  tabs.selection++;
  assert.equal(await pending, undefined);
  tabs.current = null;
  assert.equal(await select(details), undefined);
  assert.equal(picks, 2);
  wc.emit('destroyed');
  assert.equal(wc.session.listenerCount('select-webauthn-account'), 0);
});

test('one session handler only accepts the visible popup and discards a late choice', async () => {
  const session = new EventEmitter();
  function page(host) {
    return {
      wc: Object.assign(new EventEmitter(), {
        session,
        isDestroyed: () => false,
        getURL: () => 'https://' + host,
        mainFrame: {},
      }),
    };
  }
  const tab = { ...page('workspace.example.org'), row: { id: 't' } };
  const tabs = { items: new Map([['t', tab]]), current: 't', selection: 1 };
  const popup = page('auth.example.org');
  bindPasskeys(tabs, tab, async (_, host, items) => {
    assert.equal(host, 'auth.example.org');
    return items[0];
  });
  tab.popup = popup;
  function select(source) {
    const details = {
      frame: source.wc.mainFrame,
      relyingPartyId: 'example.org',
      accounts: [{ credentialId: 'test' }],
    };
    return new Promise((resolve) => session.emit('select-webauthn-account', {}, details, resolve));
  }
  assert.equal(session.listenerCount('select-webauthn-account'), 1);
  assert.equal(await select(tab), undefined);
  assert.equal(await select(popup), 'test');
  const pending = select(popup);
  delete tab.popup;
  assert.equal(await pending, undefined);
  assert.equal(await select(popup), undefined);
});
