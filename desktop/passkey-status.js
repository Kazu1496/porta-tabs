'use strict';
const { execFile } = require('node:child_process');
const { join } = require('node:path');
const { promisify } = require('node:util');
async function passkeyStatus(resources = process.resourcesPath, run = promisify(execFile)) {
  try {
    const { stdout } = await run(join(resources, 'PasskeyStatus.exe'), [], {
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 512,
    });
    const status = stdout.trim();
    return ['detected', 'locked', 'missing', 'unsupported'].includes(status) ? status : 'unknown';
  } catch {
    return 'unknown';
  }
}
module.exports = { passkeyStatus };
