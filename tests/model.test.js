const { test } = require('node:test');
const assert = require('node:assert/strict');
const { starter, validate } = require('../app/model');

test('presets have unique keys and no preassigned container', () => {
  assert.equal(new Set(starter.map((a) => a.id)).size, starter.length);
  for (const row of starter) {
    validate(row);
    assert.equal(row.store, undefined);
  }
});

const site = { name: 'Studio', url: 'https://example.org/', service: 'custom', theme: 1 };
for (const [label, input, expected] of [
  ['trim and canonicalize', { name: '  Studio  ', url: ' https://EXAMPLE.ORG:443 ' }, {}],
  ['minimum label and theme', { name: '山', theme: 0 }, { name: '山', theme: 0 }],
  [
    'maximum label and theme',
    { name: 'a'.repeat(40), theme: 5 },
    { name: 'a'.repeat(40), theme: 5 },
  ],
  ['drop unrecognized metadata', { id: 'extra', store: true, temp: true }, {}],
  [
    'Unicode host and path',
    { url: 'https://例え.テスト/猫' },
    { url: 'https://xn--r8jz45g.xn--zckzah/%E7%8C%AB' },
  ],
])
  test('saved session accepts ' + label, () => {
    assert.deepEqual(validate({ ...site, ...input }), { ...site, ...expected });
  });

for (const [label, invalid] of [
  ['script URL', { url: 'javascript:alert(1)' }],
  ['local file', { url: 'file:///tmp/index' }],
  ['inline data', { url: 'data:text/html,test' }],
  ['username', { url: 'https://user@test.org' }],
  ['password', { url: 'https://:pwd@test.org' }],
  ['HTTP', { url: 'http://example.com' }],
  ['browser-internal URL', { url: 'about:config' }],
  ['missing hostname', { url: 'https://' }],
  ['missing protocol', { url: 'example.org' }],
  ['inherited service', { service: 'constructor' }],
  ['negative theme', { theme: -1 }],
  ['out of range theme', { theme: 6 }],
  ['fractional theme', { theme: 1.5 }],
  ['numeric string theme', { theme: '1' }],
  ['blank name', { name: '   ' }],
  ['overlong name', { name: 'a'.repeat(41) }],
])
  test('saved session rejects ' + label, () => {
    assert.throws(() => validate({ ...site, ...invalid }), invalid.url ? /https:/i : /テーマ/);
  });
