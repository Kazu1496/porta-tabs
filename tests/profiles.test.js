const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync, existsSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Profiles, candidates, browsers } = require('../desktop/profiles');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'porta-unit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const load = () =>
    new Profiles(
      dir,
      () => {},
      (key) => key,
      async (...args) => {
        calls.push(args);
        return Object.assign(new EventEmitter(), { pid: process.pid });
      },
    );
  return { load, calls, dir };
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
test('separate saved sessions and store links use the intended profile across restarts', async (t) => {
  const { load, calls } = fixture(t);
  const p = load();
  for (const { id } of p.rows) await p.execute({ op: 'switch', id });
  assert.equal(new Set(calls.map((c) => c[1])).size, 6);
  const { id } = p.rows[0];
  await load().execute({ op: 'install', id });
  assert.deepEqual(calls.at(-1), ['chrome', calls[0][1], browsers.chrome.store]);
  await assert.rejects(p.execute({ op: 'edit', id, data: { ...p.rows[0], browser: 'edge' } }));
  await assert.rejects(p.execute({ op: 'delete', id }));
});
test('saving a temporary session keeps the same directory and removes only expired temporary profiles', async (t) => {
  const { load, calls } = fixture(t);
  const p = load();
  for (let i = 0; i < 2; i++) await p.execute({ op: 'temp', data: { browser: 'edge' } });
  const [a, b] = p.rows.slice(-2);
  await p.execute({ op: 'edit', id: a.id, data: { ...a, url: 'https://example.com/' } });
  await p.execute({ op: 'install', id: a.id });
  assert.deepEqual(calls[2], ['edge', calls[0][1], browsers.edge.store]);
  a.pid = b.pid = 2147483646;
  p.cleanup();
  assert.ok(existsSync(calls[0][1]));
  assert.ok(!existsSync(calls[1][1]));
  assert.equal(load().rows.length, 7);
});
test('reject profile path traversal, invalid URLs and arbitrary executables', async (t) => {
  const { load, calls, dir } = fixture(t);
  const p = load();
  for (const data of [
    { browser: 'bad' },
    { browser: 'chrome', url: 'file:///etc/passwd' },
    { url: '--test' },
  ])
    await assert.rejects(p.execute({ op: 'temp', data }));
  assert.equal(calls.length, 0);
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify([{ id: '../foo', browser: 'edge' }]));
  assert.throws(load);
});
