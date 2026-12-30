'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { panelResizeSync } = require('../browser/compact.js');

function timers(state, width) {
  const queue = new Map();
  const sent = [];
  const view = { state, hash: '#' + state, width };
  const expect = panelResizeSync(() => view, hash => sent.push(hash),
    (check, ms) => { queue.set(check, ms); return check; }, key => queue.delete(key));
  const tick = () => {
    const [entry] = queue;
    if (!entry) return;
    queue.delete(entry[0]);
    entry[0]();
    return entry[1];
  };
  expect(state);
  return { view, expect, sent, tick };
}

for (const [state, old, target] of [['rail', 206, 60], ['wide', 60, 206]]) {
  test(state + ' retries only the requested layout, stopping at the new width', () => {
    const { view, sent, tick } = timers(state, old);
    tick();
    tick();
    view.width = target;
    tick();
    assert.equal(tick(), undefined);
    assert.deepEqual(sent, ['#' + state, '#' + state]);
  });
  test(state + ' has a finite retry budget even when the native host never responds', () => {
    const { sent, tick } = timers(state, old);
    assert.deepEqual(Array.from({ length:5 }, tick), [250,500,1000,2000,undefined]);
    assert.deepEqual(sent, Array(4).fill('#' + state));
  });
  for (const width of [target, 0, 1280]) {
    test(state + ' leaves ' + width + 'px alone', () => {
      const { sent, tick } = timers(state, width);
      tick();
      assert.equal(tick(), undefined);
      assert.deepEqual(sent, []);
    });
  }
}

for (const hash of ['#modal', '#startup-error', '#new-2-fresh', '#created-2-41', '#child-3-1']) {
  test('Never overwrite a native operation ' + hash, () => {
    const { view, sent, tick } = timers('rail', 206);
    view.hash = hash;
    tick();
    assert.equal(tick(), undefined);
    assert.deepEqual(sent, []);
  });
}
for (const state of [null, 'modal', 'startup-error']) {
  test('Cancel the pending retry on ' + state, () => {
    const { expect, sent, tick } = timers('wide', 60);
    tick();
    expect(state);
    assert.equal(tick(), undefined);
    assert.deepEqual(sent, ['#wide']);
  });
}
test('A rapid reversal cancels the old timer and sends only the latest request', () => {
  const { view, sent, expect, tick } = timers('rail', 206);
  view.state = 'wide';
  view.width = 60;
  expect('wide');
  tick();
  assert.deepEqual(sent, ['#wide']);
});

// Run the actual native driver against separately stalled signal, sidebar
// and page width. Seeing a fragment alone is never proof of a resize.
const driver = readFileSync(require.resolve('../browser/frame_test.js'), 'utf8');
for (const failure of ['rail-signal', 'rail-panel', 'rail-content']) {
  test('The frame driver rejects a stuck ' + failure, async () => {
    const tab = {id:2, width:1000, url:'http://localhost/b', status:'complete'};
    const ctx = vm.createContext({
      location:{hash:'#wide'}, innerWidth:206, config:{origin:'http://localhost'},
      chrome:{tabs:{update:async (id, {url}) => { tab.url = url; }}},
      document:{querySelector:selector => selector.includes('chosen'),
        documentElement:{classList:{contains:() => ctx.location.hash === '#rail'}}},
    });
    vm.runInContext(driver, ctx);
    const clicks = [];
    await assert.rejects(ctx.checkFrameLayout({
      active:async () => ({...tab}),
      click(selector) {
        clicks.push(selector);
        if (selector !== '#collapse') return;
        if (failure !== 'rail-signal') ctx.location.hash = '#rail';
        if (failure === 'rail-content') ctx.innerWidth = 60;
      },
      async until(name, condition) {
        if (!await condition()) throw Error(name);
      },
    }), {message:failure});
    assert.deepEqual(clicks, ['[data-slot="b"] .siteName', '#collapse']);
  });
}

for (const [state, old, target] of [['wide-316', 206, 316], ['rail', 316, 60], ['wide-176', 60, 176]]) {
  test(state + ' retries a custom width and stops on acknowledgement', () => {
    const {view, sent, tick} = timers(state, old);
    tick();
    view.width = target;
    tick();
    assert.deepEqual(sent, ['#' + state]);
  });
}
for (const state of ['wide-000', 'wide-175', 'wide-421', 'wide-210-extra']) {
  test('invalid layout never triggers a retry ' + state, () => {
    assert.equal(timers(state,60).tick(),undefined);
  });
}
