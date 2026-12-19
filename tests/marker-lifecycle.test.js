'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { markerWrites, verify } = require('./partitions/marker-lifecycle.cjs');

for (const [elapsed, wait] of [[0, 6000], [3165, 2835], [5999.1, 1], [6000, 0], [7200, 0]]) {
  test('Uses only the remaining commit window after ' + elapsed + 'ms', async () => {
    let clock = 0;
    const waits = [];
    const writes = markerWrites(() => clock, async ms => { waits.push(ms); clock += ms; });
    const tab = { evaluate: async () => { clock += 830; } };
    await writes.save(tab, 'a');
    clock += 5000;
    await writes.save(tab, 'b');
    clock += elapsed;
    const total = await writes.settle();
    assert.deepEqual(waits, wait ? [wait] : []);
    assert.equal(total, Math.round(elapsed + wait));
  });
}

test('A missing or failed write cannot start the restart check', async () => {
  const writes = markerWrites();
  await assert.rejects(writes.save({evaluate: async () => { throw Error('write failed'); }}, 'b'), /write failed/);
  await assert.rejects(writes.settle(), /Missing fixture write/);
});

const b = { cookie: 'b', localStorage: 'b', indexedDB: 'b', cacheStorage: 'b', serviceWorker: 'sw-b.js' };
for (const label of ['before close b', 'startup b']) {
  for (const field of Object.keys(b)) {
    test(label + ' rejects missing ' + field + ' on the very first read', async () => {
      let reads = 0;
      const tab = { evaluate: async () => ++reads === 1 ? { ...b, [field]: null } : b };
      await assert.rejects(verify(tab, label, 'b'), err =>
        err.code === 'ERR_ASSERTION' && err.message.includes('Unexpected storage in ' + label));
      assert.equal(reads, 1);
    });
  }
}
test('A cross-session marker and a nonempty default tab both fail', async () => {
  const tab = { evaluate: async () => b };
  for (const value of ['a', null]) await assert.rejects(verify(tab, 'startup', value), {code: 'ERR_ASSERTION'});
  await verify(tab, 'startup b', 'b');
});
