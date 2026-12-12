const { latest, download } = require('../desktop/releases');
const { version } = require('../package.json');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');
async function check() {
  const dir = fs.mkdtempSync(join(tmpdir(), 'porta-release-'));
  try {
    for (const platform of ['darwin', 'win32']) {
      const asset = await latest(process.env.GH_TOKEN, '0.0.0', platform);
      assert.equal(asset?.version, version);
      await download(asset, process.env.GH_TOKEN, join(dir, platform + '.zip'));
      console.log(platform, version, asset.size, asset.digest);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
check().catch(() => {
  console.error('Release metadata or download verification failed');
  process.exitCode = 1;
});
