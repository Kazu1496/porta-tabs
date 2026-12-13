const test = require('node:test');
const assert = require('node:assert/strict');
const { basename } = require('node:path');
const { parseStatus, passkeyStatus } = require('../desktop/passkey-status');

// Each cell is an independently named test. The two Windows APIs may fail separately.
const listResults = ['detected', 'locked', 'missing', 'unsupported', 'unknown', '80070057'];
const combinations = [
  ['enabled', ['enabled', 'locked', 'enabled', 'enabled', 'enabled', 'enabled']],
  ['disabled', ['conflict', 'conflict', 'disabled', 'disabled', 'disabled', 'disabled']],
  ['unsupported', ['detected', 'locked', 'missing', 'unavailable', 'unknown', 'unknown']],
  ['unknown', ['detected', 'locked', 'missing', 'unknown', 'unknown', 'unknown']],
  ['80070005', ['detected', 'locked', 'missing', 'unknown', 'unknown', 'unknown']],
];
for (const [plugin, results] of combinations) {
  listResults.forEach((list, index) => {
    const status = results[index];
    test('passkey plugin ' + plugin + ' / provider list ' + list, () => {
      const expected = {
        conflict: { status: 'unknown', code: 'PK-CONFLICT' },
        unavailable: { status: 'unsupported', code: 'PK-API' },
        missing: { status, code: 'P-' + plugin + ' / L-' + list },
        unknown: { status, code: 'P-' + plugin + ' / L-' + list },
      }[status] || { status };
      assert.deepEqual(parseStatus(plugin + ' ' + list + '\r\n'), expected);
    });
  });
}
for (const raw of [
  '',
  'enabled',
  'enabled detected extra',
  '8007000 missing',
  'unknown detected\nprivate',
  'enabled arbitrary',
]) {
  test('unrecognized helper output: ' + JSON.stringify(raw), () => {
    assert.deepEqual(parseStatus(raw), { status: 'unknown', code: 'PK-REPLY' });
  });
}
test('invoke the packaged diagnostic without arguments', async () => {
  const result = await passkeyStatus('fixture', async (file, args) => {
    assert.equal(basename(file), 'PasskeyStatus.exe');
    assert.deepEqual(args, []);
    return { stdout: 'enabled detected\r\n' };
  });
  assert.deepEqual(result, { status: 'enabled' });
});
for (const [issue, code, status] of [
  [{ killed: true }, 'PK-TIMEOUT', 'timeout'],
  [{ code: 'ETIMEDOUT' }, 'PK-TIMEOUT', 'timeout'],
  [{ code: 'ENOENT' }, 'PK-FILE', 'helper'],
  [{ code: 'EPERM' }, 'PK-BLOCKED', 'helper'],
  [{ code: 'EACCES' }, 'PK-BLOCKED', 'helper'],
  [{}, 'PK-START', 'helper'],
])
  test('diagnostic redacts process errors: ' + (issue.code || JSON.stringify(issue)), async () => {
    const actual = await passkeyStatus('fixture', async () => {
      throw Object.assign(Error('sensitive path'), issue);
    });
    assert.deepEqual(actual, { status, code });
  });
