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
test('autofill matches exact HTTPS origins, selected vault, and honors Never', () => {
  assert.ok(matches(base, origin, 'chosen'));
  assert.ok(!matches(base, origin, 'different'));
  assert.ok(!matches({ ...base, category: 'Password' }, origin, 'chosen'));
  for (const url of [
    'https://example.org.evil.test',
    'https://other.example.org',
    'http://example.org',
    'https://example.org:8888',
    'data:text/plain,example.org',
  ])
    assert.ok(!matches(base, url, 'chosen'));
  for (const autofillBehavior of ['Never', 'unknown', undefined])
    assert.ok(
      !matches(
        { ...base, websites: [...base.websites, { url: origin, autofillBehavior }] },
        origin,
        'chosen',
      ),
    );
});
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

test('plugin and list checks fail independently and distinguish disabled from unavailable', () => {
  const { parseStatus } = require('../desktop/passkey-status');
  for (const [raw, status] of [
    ['enabled 80070005', 'enabled'],
    ['enabled missing', 'enabled'],
    ['enabled unsupported', 'enabled'],
    ['enabled detected', 'enabled'],
    ['enabled locked', 'locked'],
    ['disabled missing', 'disabled'],
    ['disabled 80070005', 'disabled'],
    ['disabled detected', 'unknown'],
    ['80070005 detected', 'detected'],
    ['unknown locked', 'locked'],
    ['unsupported unsupported', 'unsupported'],
    ['80070005 unsupported', 'unknown'],
    ['unsupported missing', 'missing'],
    ['80070005 80070057', 'unknown'],
  ]) {
    assert.equal(parseStatus(raw + '\r\n').status, status, raw);
  }
  assert.equal(parseStatus('80070005 80070057').code, 'P-80070005 / L-80070057');
  assert.deepEqual(parseStatus('sensitive injected output'), {
    status: 'unknown',
    code: 'PK-REPLY',
  });
});
test('passkey diagnostics do not disclose process errors or local paths', async () => {
  const { passkeyStatus } = require('../desktop/passkey-status');
  const result = await passkeyStatus('fixture', async (file, args) => {
    assert.equal(require('node:path').basename(file), 'PasskeyStatus.exe');
    assert.deepEqual(args, []);
    return { stdout: 'enabled detected\r\n' };
  });
  assert.deepEqual(result, { status: 'enabled' });
  for (const [problem, code] of [
    [{ killed: true }, 'PK-TIMEOUT'],
    [{ code: 'ENOENT' }, 'PK-FILE'],
    [{ code: 'EACCES' }, 'PK-BLOCKED'],
    [{}, 'PK-START'],
  ]) {
    const res = await passkeyStatus('fixture', async () => {
      throw Object.assign(Error('sensitive path'), problem);
    });
    assert.equal(res.code, code);
    assert.ok(!JSON.stringify(res).includes('sensitive'));
  }
});
