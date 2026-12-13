// Run against the actual release archive in a disposable Actions directory.
// This process plays the role of the exiting old app. CI checks the new window.
const { app } = require('electron');
const { join, resolve } = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { checkLocation, extract, replace, bundle, exe } = require('../desktop/installer');
const version = require('../package.json').version;
app
  .whenReady()
  .then(async () => {
    const parent = resolve('out', 'Update test');
    const dest = join(parent, bundle);
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(join(dest, 'old.txt'), 'old');
    const stage = fs.mkdtempSync(join(parent, '.porta-update-'));
    const archive =
      process.platform === 'darwin' ? 'Porta-macOS-arm64.zip' : 'Porta-Windows-x64.zip';
    fs.copyFileSync(archive, join(stage, 'update.zip'));
    await extract(stage, version);
    const asar = join(
      stage,
      bundle,
      process.platform === 'darwin' ? 'Contents/Resources' : 'resources',
      'app.asar',
    );
    const sdk = require(join(asar, 'node_modules', '@1password', 'sdk'));
    assert.equal(typeof sdk.DesktopAuth, 'function');
    assert.equal(typeof sdk.createClient, 'function');
    assert.ok(fs.existsSync(join(asar, 'desktop', 'login-preload.js')));
    if (process.platform === 'win32') {
      const program = join(stage, bundle, 'resources', 'PasskeyStatus.exe');
      const status = require('node:child_process')
        .execFileSync(program, [], { encoding: 'utf8', timeout: 10000 })
        .trim();
      assert.ok(['detected', 'locked', 'missing', 'unsupported', 'unknown'].includes(status));
      console.log('Windows WebAuthn provider query:', status);
    }
    assert.equal(checkLocation(join(stage, bundle, exe)), join(stage, bundle));
    await replace(dest, stage);
    app.quit();
  })
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
