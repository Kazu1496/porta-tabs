'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const vm = require('node:vm');
const {focusedRequest} = require('./focus.cjs');

const origin = 'http://localhost:9000';
const focusError = 'The operation is not allowed at this time because the page does not have focus.';

function fixture(kind, settings = {}) {
  const state = {front: 0, options: 0, calls: [], waits: []};
  const window = {};
  window.top = settings.frame ? {} : window;
  const page = {
    url: () => settings.url || origin + '/a',
    async bringToFront() { state.front++; },
    async evaluate(fn, arg) {
      return vm.runInNewContext('(' + fn.toString() + ')(arg)', {
        arg, window, location: {origin: settings.documentOrigin || origin},
        document: {
          visibilityState: settings.hidden ? 'hidden' : 'visible',
          hasFocus: () => !settings.blurred,
        },
        PublicKeyCredential: {
          [kind === 'create' ? 'parseCreationOptionsFromJSON' : 'parseRequestOptionsFromJSON']: o => o,
        },
        navigator: {credentials: {
          [kind]: async ({publicKey}) => {
            state.calls.push(publicKey.challenge);
            const error = settings.errors?.shift();
            if (error) throw error;
            return {toJSON: () => 'ok'};
          },
        }},
      });
    },
  };
  const perform = () => focusedRequest(page, origin, kind,
    () => ({challenge: ++state.options}),
    async p => {
      assert.equal(p, page);
      return state.front > (settings.inactive || 0);
    },
    async ms => state.waits.push(ms));
  return {perform, state};
}

for (const kind of ['create', 'get']) {
  test(kind + ' reselects inactive tab before requesting options', async () => {
    const {perform, state} = fixture(kind, {inactive: 1});
    assert.equal(await perform(), 'ok');
    assert.deepEqual(state, {front: 2, options: 1, calls: [1], waits: [250]});
  });

  test(kind + ' handles focus loss during request with fresh options', async () => {
    const {perform, state} = fixture(kind, {errors: [new DOMException(focusError, 'NotAllowedError')]});
    assert.equal(await perform(), 'ok');
    assert.deepEqual(state, {front: 2, options: 2, calls: [1, 2], waits: [250]});
  });

  for (const [name, message] of [
    ['NotAllowedError', 'User cancelled'],
    ['NotAllowedError', 'The operation timed out'],
    ['SecurityError', focusError],
  ]) {
    test(kind + ' propagates ' + name + ' ' + message, async () => {
      const error = new DOMException(message, name);
      const {perform, state} = fixture(kind, {errors: [error]});
      await assert.rejects(perform, e => e === error);
      assert.deepEqual(state, {front: 1, options: 1, calls: [1], waits: []});
    });
  }

  for (const settings of [{inactive: 4}, {hidden: true}, {blurred: true}]) {
    test(kind + ' fails after bounded wait for ' + Object.keys(settings)[0], async () => {
      const {perform, state} = fixture(kind, settings);
      await assert.rejects(perform, /focus timeout/);
      assert.equal(state.front, 4);
      assert.deepEqual(state.waits, [250, 750, 1500]);
      assert.deepEqual(state.calls, []);
    });
  }
}

for (const settings of [{url: 'http://localhost:9001/b'}, {documentOrigin: 'http://localhost:9001'}, {frame: true}]) {
  test('reject unexpected ' + Object.keys(settings)[0], async () => {
    const {perform, state} = fixture('create', settings);
    await assert.rejects(perform, /changed/);
    assert.deepEqual(state.calls, []);
    assert.deepEqual(state.waits, []);
  });
}
test('require a local virtual credential operation', async () => {
  await assert.rejects(focusedRequest({}, 'https://example.com', 'get'), /localhost/);
  await assert.rejects(focusedRequest({}, origin, 'store'), /localhost/);
});
