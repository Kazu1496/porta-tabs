'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {group} = require('../browser/sessions.js');

const temporary = 'porta:temporary:01234567-89ab-4cde-8012-3456789abcde';
const tab = (id, sessionId, windowId = 1) => ({
  id, sessionId, windowId, title:'同じサイト', url:'https://example.invalid/',
});
const ids = rows => rows.map(row => row.tabs.map(t => t.id));

test('same site tabs follow session membership, including inactive tabs', () => {
  const rows = group([tab(1, 'porta:personal'), tab(2, 'porta:work'), tab(3, temporary),
    tab(4, 'porta:personal'), tab(5, temporary), tab(6, temporary, 2)], 1);
  assert.deepEqual(ids(rows), [[1,4], [2], [3,5]]);
  assert.deepEqual(rows.map(row => row.slot), ['a', 'b', undefined]);
  assert.ok(rows.every(row => row.known));
});

test('temporary session labels identify siblings on the same site', () => {
  const other = 'porta:temporary:01234567-89ab-4cde-8012-345678abcdef';
  const rows = group([tab(1, temporary), tab(2, other), tab(3, temporary)], 1);
  assert.deepEqual(ids(rows), [[1,3], [2]]);
  assert.deepEqual(rows.map(row => row.label), ['一時セッション · 9abcde', '一時セッション · abcdef']);
});

test('unverified and ordinary tabs never offer shared tab creation', () => {
  const rows = group([undefined, 'personal', 'porta:other', 'porta:other', 'porta:temporary:',
    'porta:temporary:123', 'porta:private'].map((s,i) => tab(i + 1, s)), 1);
  assert.deepEqual(ids(rows), [[1],[2],[3],[4],[5],[6],[7]]);
  assert.ok(rows.every(row => !row.known));
});

// 不変条件: タブの並べ替え、切り替え、移動、終了後も、同じウィンドウで同じセッションのタブだけがまとまる。
test('session identities survive changes to tab order, focus and window', () => {
  const original = [tab(1, temporary), tab(2, 'porta:work'), tab(3, temporary), tab(4, 'porta:work')];
  for (let mask = 1; mask < 16; mask++) {
    for (const active of original) {
      for (const moved of original) {
        const tabs = original.filter((t,i) => mask & (1 << i))
          .map(t => ({...t, active:t === active, windowId:t === moved ? 2 : 1}));
        if (mask % 2) tabs.reverse();
        const rows = group(tabs, 1);
        const visible = tabs.filter(t => t.windowId === 1);
        assert.deepEqual(rows.flatMap(r => r.tabs).map(t => t.id).sort(), visible.map(t => t.id).sort());
        for (const row of rows) {
          assert.deepEqual(row.tabs, visible.filter(t => t.sessionId === row.tabs[0].sessionId));
          if (!row.slot) assert.equal(row.tabId, temporary);
        }
      }
    }
  }
});

test('moving a session keeps all children together after the source tab closes', () => {
  const {groups, defaults} = require('../browser/sections.js');
  const state = {['section:' + temporary]:'work'};
  const first = tab(1, temporary), second = tab(2, temporary);
  for (const tabs of [[first, second], [second], [second, tab(3, temporary)]]) {
    const rows = group(tabs, 1);
    const sections = groups(defaults(), state, rows);
    assert.deepEqual(sections.find(s => s.id === 'work').rows[0].tabs, tabs);
    assert.equal(sections.find(s => s.id === 'other').rows.length, 0);
  }
  const restarted = groups(defaults(), {}, group([first], 1));
  assert.deepEqual(restarted.find(s => s.id === 'other').rows[0].tabs, [first]);
});
