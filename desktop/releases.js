'use strict';
const { createHash } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const base = 'https://api.github.com/repos/Kazu1496/porta-tabs/releases/';
const names = { win32: 'Porta-Windows-x64.zip', darwin: 'Porta-macOS-arm64.zip' };
const pattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
function versionNumber(version) {
  if (!pattern.test(version)) throw Error('バージョンを確認できません。');
  return version.split('.').reduce((v, n) => v * 1000000n + BigInt(n), 0n);
}
function release(info, version, platform) {
  if (info.draft || info.prerelease || !info.tag_name?.startsWith('v'))
    throw Error('正式リリースを確認できません。');
  const next = info.tag_name.slice(1);
  if (versionNumber(next) <= versionNumber(version)) return null;
  const asset = info.assets?.find((a) => a.name === names[platform] && a.state === 'uploaded');
  if (
    !asset ||
    !Number.isSafeInteger(asset.id) ||
    asset.id <= 0 ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 400 * 1024 * 1024 ||
    !/^sha256:[0-9a-f]{64}$/.test(asset.digest)
  )
    throw Error('更新ファイルの情報または検証用ハッシュがありません。');
  return { version: next, id: asset.id, size: asset.size, digest: asset.digest };
}
async function github(path, token, accept, signal, request) {
  const response = await request(base + path, {
    headers: { Authorization: 'Bearer ' + token, Accept: accept, 'User-Agent': 'Porta-Updater' },
    redirect: 'manual',
    signal,
  });
  if ([401, 403, 404].includes(response.status))
    throw Error('GitHub の読み取り権限、トークンの期限、リリースの有無を確認してください。');
  return response;
}
async function latest(token, version, platform, request = fetch) {
  const res = await github(
    'latest',
    token,
    'application/vnd.github+json',
    AbortSignal.timeout(20000),
    request,
  );
  if (res.status !== 200) throw Error('GitHub で更新を確認できません。');
  return release(await res.json(), version, platform);
}
async function download(asset, token, file, request = fetch, progress = () => {}) {
  const signal = AbortSignal.timeout(300000);
  let res = await github('assets/' + asset.id, token, 'application/octet-stream', signal, request);
  if (res.status === 302) {
    const location = new URL(res.headers.get('location'));
    if (
      location.protocol !== 'https:' ||
      location.username ||
      location.password ||
      !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(
        location.host,
      )
    )
      throw Error('配布元を確認できません。');
    // The redirect already includes a signed URL. Never forward the API token.
    res = await request(location, { redirect: 'error', signal });
  }
  if (res.status !== 200 || !res.body) throw Error('更新ファイルを取得できません。');
  const hash = createHash('sha256');
  let bytes = 0,
    percent = -1;
  await pipeline(
    res.body,
    new Transform({
      transform(chunk, _, cb) {
        bytes += chunk.length;
        if (bytes > asset.size) return cb(Error('ファイルのサイズが一致しません。'));
        const done = Math.floor((100 * bytes) / asset.size);
        if (done > percent) {
          percent = done;
          progress(done);
        }
        hash.update(chunk);
        cb(null, chunk);
      },
    }),
    createWriteStream(file, { flag: 'wx', mode: 0o600 }),
  );
  if (bytes !== asset.size || 'sha256:' + hash.digest('hex') !== asset.digest)
    throw Error('更新ファイルが不完全か、検証に失敗しました。');
}
module.exports = { latest, download, release };
