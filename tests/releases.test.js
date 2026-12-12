const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { release, download, latest } = require('../desktop/releases');
const digest = 'sha256:' + createHash('sha256').update('zip').digest('hex');
const asset = { id: 7, name: 'Porta-Windows-x64.zip', size: 3, digest, state: 'uploaded' };
const info = { tag_name: 'v0.10.1', assets: [asset] };
const tmp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'porta-update-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return join(dir, 'payload.zip');
};
test('only select stable, newer releases with a matching asset and sha256', () => {
  assert.equal(release(info, '0.9.9', 'win32').version, '0.10.1');
  for (const current of ['0.10.1', '0.11.0', '1.0.0'])
    assert.equal(release(info, current, 'win32'), null);
  for (const alt of [
    { tag_name: 'v0.11.0-beta' },
    { draft: true },
    { prerelease: true },
    { assets: [{ ...asset, digest: null }] },
    { assets: [{ ...asset, id: '../other' }] },
  ]) {
    assert.throws(() => release({ ...info, ...alt }, '0.4.0', 'win32'));
  }
  assert.throws(() => release(info, '0.4.0', 'darwin'));
});
test('private release API uses fixed URLs and strips authentication on redirect', async (t) => {
  const file = tmp(t);
  const visited = [];
  const request = async (url, options) => {
    visited.push(String(url));
    if (visited.length < 3) {
      assert.equal(options.headers.Authorization, 'Bearer test');
      assert.equal(options.redirect, 'manual');
      return visited.length === 1
        ? Response.json(info)
        : Response.redirect('https://release-assets.githubusercontent.com/file');
    }
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, 'error');
    return new Response('zip');
  };
  const next = await latest('test', '0.4.0', 'win32', request);
  await download(next, 'test', file, request);
  assert.equal(readFileSync(file, 'utf8'), 'zip');
  assert.deepEqual(visited, [
    'https://api.github.com/repos/Kazu1496/porta-tabs/releases/latest',
    'https://api.github.com/repos/Kazu1496/porta-tabs/releases/assets/7',
    'https://release-assets.githubusercontent.com/file',
  ]);
});
test('reject invalid authentication, redirects, corruption, truncated and oversized files', async (t) => {
  await assert.rejects(
    latest('test', '0.4.0', 'darwin', async () => new Response('', { status: 404 })),
    /GitHub/,
  );
  await assert.rejects(
    download(asset, 'test', tmp(t), async () => Response.redirect('https://example.org/')),
    /配布元/,
  );
  for (const data of ['z', 'bad', 'oversize'])
    await assert.rejects(
      download(asset, 'test', tmp(t), async () => new Response(data)),
      /検証|サイズ/,
    );
});
