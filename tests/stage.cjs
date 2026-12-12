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
    assert.equal(checkLocation(join(stage, bundle, exe)), join(stage, bundle));
    await replace(dest, stage);
    app.quit();
  })
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
