'use strict';
const { execFile } = require('node:child_process');
const { join } = require('node:path');
const { promisify } = require('node:util');

function parseStatus(raw) {
  const match =
    /^(enabled|disabled|unknown|unsupported|[0-9A-F]{8}) (detected|locked|missing|unsupported|unknown|[0-9A-F]{8})$/.exec(
      raw.trim(),
    );
  if (!match) return { status: 'unknown', code: 'PK-REPLY' };
  const [, plugin, list] = match;
  // Never infer "disabled" from a failed query. The plugin state is more
  // specific than an enumeration that relies on an authenticator's display name.
  if (plugin === 'disabled' && ['detected', 'locked'].includes(list))
    return { status: 'unknown', code: 'PK-CONFLICT' };
  if (plugin === 'disabled') return { status: 'disabled' };
  if (list === 'locked') return { status: 'locked' };
  if (plugin === 'enabled') return { status: 'enabled' };
  if (list === 'detected') return { status: 'detected' };
  if (list === 'unsupported' && plugin === 'unsupported')
    return { status: 'unsupported', code: 'PK-API' };
  const code = 'P-' + plugin + ' / L-' + list;
  // A provider can be offered by Windows even if it isn't listed for this
  // process. Keep the raw list result in the diagnostic, not a setup verdict.
  return { status: 'unknown', code };
}

async function passkeyStatus(resources = process.resourcesPath, run = promisify(execFile)) {
  try {
    const { stdout } = await run(join(resources, 'PasskeyStatus.exe'), [], {
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 512,
    });
    return parseStatus(stdout);
  } catch (err) {
    if (err.killed || err.code === 'ETIMEDOUT') return { status: 'timeout', code: 'PK-TIMEOUT' };
    if (err.code === 'ENOENT') return { status: 'helper', code: 'PK-FILE' };
    if (['EPERM', 'EACCES'].includes(err.code)) return { status: 'helper', code: 'PK-BLOCKED' };
    return { status: 'helper', code: 'PK-START' };
  }
}
module.exports = { passkeyStatus, parseStatus };
