const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { starter, validate } = vm.runInNewContext(
  readFileSync('app/model.js', 'utf8') + '\n;({starter,validate})',
  { URL },
);
test('presets have unique keys and no preassigned container', () => {
  assert.equal(new Set(starter.map((a) => a.id)).size, starter.length);
  for (const row of starter) {
    validate(row);
    assert.equal(row.store, undefined);
  }
});
test('allow arbitrary HTTPS sites and trim labels', () => {
  const row = validate({
    name: '  Studio  ',
    url: 'https://demo.example.org',
    service: 'custom',
    theme: 1,
  });
  assert.equal(row.name, 'Studio');
  assert.equal(row.url, 'https://demo.example.org/');
});
test('reject malformed labels, credentials and unsafe launch targets', () => {
  for (const url of [
    'javascript:alert(1)',
    'file:///tmp/index',
    'data:text/html,test',
    'https://user:pwd@test.org',
    'http://example.com',
    'about:config',
    'https://',
  ]) {
    assert.throws(() => validate({ ...starter[0], url }));
  }
  for (const bad of [
    { service: 'constructor' },
    { theme: -1 },
    { name: '   ' },
    { name: 'a'.repeat(41) },
  ]) {
    assert.throws(() => validate({ ...starter[0], ...bad }));
  }
});
