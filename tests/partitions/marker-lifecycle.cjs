'use strict';
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');

// Chromium 156 batches localStorage writes for 5s by default (see
// components/services/storage/dom_storage/local_storage_impl.cc, createOptions).
// Allow an extra second for scheduling. This is not an acknowledgement of a
// disk write. The first document on restart must still pass without retries.
const settleMs = 5000 + 1000;

function markerWrites(now = () => performance.now(), pause = sleep) {
  let lastWrite;
  return {
    async save(tab, value) {
      await tab.evaluate((marker) => window.saveMarker(marker), value);
      lastWrite = now();
    },
    async settle() {
      assert.notEqual(lastWrite, undefined, 'Missing fixture write before restart');
      const remaining = Math.ceil(settleMs - (now() - lastWrite));
      if (remaining > 0) await pause(remaining);
      return Math.round(now() - lastWrite);
    },
  };
}

async function verify(page, label, expected) {
  const state = await page.evaluate(() => window.readMarkers());
  assert.deepEqual(
    state,
    {
      cookie: expected,
      localStorage: expected,
      indexedDB: expected,
      cacheStorage: expected,
      serviceWorker: expected ? 'sw-' + expected + '.js' : null,
    },
    'Unexpected storage in ' + label + ': ' + JSON.stringify(state),
  );
}

module.exports = { markerWrites, verify };
