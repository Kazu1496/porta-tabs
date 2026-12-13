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
for (const [platform, name] of [
  ['darwin', 'Porta-macOS-arm64.zip'],
  ['win32', 'Porta-Windows-x64.zip'],
]) {
  test('select correct newer artifact on ' + platform, () => {
    const next = release(
      {
        ...info,
        assets: [
          { ...asset, name: 'other.zip' },
          { ...asset, name },
        ],
      },
      '0.9.9',
      platform,
    );
    assert.deepEqual(next, { version: '0.10.1', id: 7, size: 3, digest });
  });
}
for (const current of ['0.10.1', '0.11.0', '1.0.0']) {
  test('do not downgrade or reinstall ' + current, () =>
    assert.equal(release(info, current, 'win32'), null),
  );
}
for (const [label, change] of [
  ['unstable tag', { tag_name: 'v0.11.0-beta' }],
  ['missing prefix', { tag_name: '0.10.1' }],
  ['leading zero', { tag_name: 'v0.010.1' }],
  ['draft', { draft: true }],
  ['prerelease', { prerelease: true }],
  ['missing artifact', { assets: [] }],
])
  test('release rejects ' + label, () =>
    assert.throws(() => release({ ...info, ...change }, '0.4.0', 'win32')),
  );
for (const [label, change] of [
  ['wrong OS', { name: 'Porta-macOS-arm64.zip' }],
  ['partial upload', { state: 'new' }],
  ['missing digest', { digest: null }],
  ['wrong algorithm', { digest: 'sha1:' + digest.slice(7) }],
  ['truncated digest', { digest: digest.slice(0, -1) }],
  ['non-numeric ID', { id: '../other' }],
  ['zero ID', { id: 0 }],
  ['unsafe ID', { id: Number.MAX_SAFE_INTEGER + 1 }],
  ['empty', { size: 0 }],
  ['oversize', { size: 400 * 1024 * 1024 + 1 }],
])
  test('release artifact rejects ' + label, () => {
    assert.throws(
      () => release({ ...info, assets: [{ ...asset, ...change }] }, '0.4.0', 'win32'),
      /更新ファイル/,
    );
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
for (const status of [401, 403, 404]) {
  test('private release handles HTTP ' + status, async () => {
    await assert.rejects(
      latest('test', '0.4.0', 'darwin', async () => new Response('', { status })),
      /GitHub/,
    );
  });
}
for (const target of [
  'https://example.org/',
  'http://objects.githubusercontent.com/file',
  'https://objects.githubusercontent.com.evil.test/',
  'https://user@objects.githubusercontent.com/',
]) {
  test('refuses untrusted redirect ' + target, async (t) => {
    let calls = 0;
    await assert.rejects(
      download(asset, 'test', tmp(t), async () => {
        calls++;
        return Response.redirect(target);
      }),
      /配布元/,
    );
    assert.equal(calls, 1);
  });
}
for (const [label, data, message] of [
  ['truncated', 'z', /検証/],
  ['corrupted', 'bad', /検証/],
  ['oversized', 'oversize', /サイズ/],
]) {
  test('download rejects ' + label + ' files', async (t) => {
    await assert.rejects(
      download(asset, 'test', tmp(t), async () => new Response(data)),
      message,
    );
  });
}
