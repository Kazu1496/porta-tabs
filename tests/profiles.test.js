const test = require('node:test');
const assert = require('node:assert/strict');
const { Store, address, safe, destination } = require('../desktop/store');
const { mkdtempSync, rmSync, existsSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { companion, candidates, browsers } = require('../desktop/profiles');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'porta-unit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('detect Chrome and Edge in standard locations on both platforms', () => {
  assert.equal(
    candidates('edge', 'win32', { 'ProgramFiles(x86)': 'C:/Program Files (x86)' })[0],
    String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
  );
  assert.equal(
    candidates('chrome', 'darwin', { HOME: '/Users/test' })[0],
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  );
});
test('one global profile for extension setup and explicit origin-only browser launches', async (t) => {
  const dir = fixture(t);
  const calls = [];
  const open = (target) =>
    companion(
      dir,
      'edge',
      target,
      (k) => k,
      async (...args) => calls.push(args),
    );
  await open(null);
  await open('https://example.org/login?private=1#hash');
  await open('https://example.com/page');
  assert.equal(new Set(calls.map((c) => c[1])).size, 1);
  assert.deepEqual(
    calls.map((c) => c[2]),
    [browsers.edge.store, 'https://example.org/', 'https://example.com/'],
  );
  await assert.rejects(open('file:///tmp/test'));
});
for (const service of ['google', 'github', 'aws', 'custom'])
  test('desktop bookmarks migrate once without importing profiles or transient tabs: ' + service, (t) => {
    const dir = fixture(t),
      legacy = join(dir, 'sessions.json');
    writeFileSync(
      legacy,
      JSON.stringify([
        {
          name: 'user',
          theme: 2,
          service,
          url: 'https://example.com',
          pid: 7,
          browser: 'edge',
        },
        { temp: true },
      ]),
    );
    const s = new Store(dir);
    assert.equal(s.rows.length, 1);
    assert.equal(s.rows[0].service, service);
    assert.equal(s.rows[0].url, 'https://example.com/');
    assert.equal(s.rows[0].pid, undefined);
    assert.equal(s.rows[0].browser, undefined);
    s.change('settings', null, { browser: 'chrome', showKey: false });
    const next = new Store(dir);
    assert.deepEqual(next.shared, { browser: 'chrome', showKey: false });
    assert.deepEqual(next.rows, s.rows);
    assert.ok(existsSync(legacy));
  });
test('storage remains per-tab even for matching sites and names across groups', (t) => {
  const dir = fixture(t);
  const s = new Store(dir);
  assert.equal(s.rows.length, 0);
  s.change('add', null, {
    name: 'Work',
    theme: 1,
    service: 'custom',
    url: 'https://example.org/',
    group: 'work',
  });
  const a = s.rows[0];
  s.change('add', null, { ...a, group: 'QA' });
  const b = s.rows.at(-1);
  assert.notEqual(s.folder(a.id), s.folder(b.id));
  assert.throws(() => s.folder('../BrowserProfiles'));
  const unused = s.folder(b.id);
  s.change('delete', b.id);
  new Store(dir);
  assert.ok(existsSync(s.folder(a.id)));
  assert.ok(!existsSync(unused));
});

for (const [input, canonical] of [
  ['example.org', 'https://example.org/'],
  ['  HTTPS://EXAMPLE.ORG:443/path  ', 'https://example.org/path'],
  ['http://localhost:8080', 'http://localhost:8080/'],
  ['http://127.0.0.1:7000/', 'http://127.0.0.1:7000/'],
  ['http://[::1]:3000/', 'http://[::1]:3000/'],
  ['example.org/a?q=1', 'https://example.org/a?q=1'],
])
  test('navigation normalizes ' + input, () => {
    assert.equal(address(input), canonical);
    assert.equal(destination(input), canonical);
    assert.equal(safe(canonical), true);
    assert.equal(safe(input), input === canonical);
  });
for (const input of [
  'file:///tmp/index',
  'javascript:alert(1)',
  'onepassword://',
  'http://example.org',
  'http://localhost.example.org',
  'https://user:pw@example.org',
  'data:text/html,test',
  'chrome://settings',
  '',
]) {
  test('reject navigation without forwarding to search: ' + (input || 'empty'), () => {
    assert.throws(() => address(input));
    assert.throws(() => destination(input));
    assert.equal(safe(input), false);
  });
}
for (const text of ['猫 画像', 'Porta', 'login example.org', 'C++ & C#']) {
  test('search term encoding: ' + text, () =>
    assert.equal(
      destination(' ' + text + ' '),
      'https://www.google.com/search?q=' + encodeURIComponent(text),
    ),
  );
}
