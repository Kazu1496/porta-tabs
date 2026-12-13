const { test } = require('node:test');
const assert = require('node:assert/strict');
const { providerHint, relyingParty } = require('./rp.cjs');
const { start, isolationResult } = require('./serve.cjs');
for (const [input, expected] of [
  ['bada5566-a7aa-401f-bd96-45619a55120d', '1Password'],
  ['00000000-0000-0000-0000-000000000000', 'unknown'],
  [undefined, 'unknown'],
  ['12345678-0000-0000-0000-000000000000', 'other'],
])
  test('provider hint ' + input, () => assert.equal(providerHint(input), expected));

test('reject assertion before registration and reuse of a failed registration challenge', async () => {
  const rp = relyingParty('http://localhost:8000');
  await assert.rejects(rp.authentication(), /Register first/);
  const data = await rp.registration();
  assert.equal(data.rp.id, 'localhost');
  assert.equal(data.authenticatorSelection.userVerification, 'required');
  await assert.rejects(rp.register({}));
  await assert.rejects(rp.register({}), /Challenge unavailable/);
});
test('diagnostic HTTP endpoints are local and same-origin only', async (t) => {
  const { server, origin } = await start();
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const headers = { 'x-porta': 'lab', 'content-type': 'application/json', origin };
  const send = (path, extra) =>
    fetch(origin + path, { method: 'POST', headers: { ...headers, ...extra }, body: '{}' });
  const status = await send('/status');
  assert.equal(status.status, 200);
  assert.equal((await status.json()).registered, false);
  assert.equal((await send('/auth-options')).status, 400);
  assert.equal((await send('/status', { origin: 'https://invalid.test' })).status, 403);
  assert.equal((await send('/status', { 'x-porta': '' })).status, 403);
  assert.equal((await send('/status', { 'content-type': 'text/plain' })).status, 403);
  assert.equal((await fetch(origin.replace('localhost', '127.0.0.1') + '/a')).status, 403);
});

for (const [description, sawA, savedB, view, cookie, expected] of [
  ['B initially saw A', true, true, 'b', 'b', 'shared'],
  ['B saw A even if its own cookie is missing', true, false, 'b', null, 'shared'],
  ['B overwrote A', false, true, 'a', 'b', 'shared'],
  ['B saved, A not checked', false, true, 'b', 'b', 'return-to-a'],
  ['A missing', false, true, 'a', null, 'unknown'],
  ['B missing', false, false, 'a', 'a', 'unknown'],
  ['both missing', false, false, 'b', null, 'unknown'],
  ['unexpected view', false, true, 'other', 'a', 'unknown'],
  ['both saved independently', false, true, 'a', 'a', 'isolated'],
])
  test('cookie verdict: ' + description, () => {
    assert.equal(isolationResult({ sawA, savedB }, view, cookie), expected);
  });
