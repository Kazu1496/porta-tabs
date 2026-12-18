'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {group, names, pageName, representative} = require('../browser/sessions.js');

const work = 'porta:work', personal = 'porta:personal';
const fresh = 'porta:temporary:12345678-1234-4567-89ab-123456abcdef';
const page = (id, sessionId, title) => ({id, sessionId, windowId:1, title, lastAccessed:100 + id});
const rows = group([page(1, work, 'same'), page(2, personal, 'same'), page(3, fresh, 'same')], 1);
const key = id => 'sessionName:' + id;

function fixture() {
  const listeners = [], reads = [], changed = [];
  const storage = {onChanged:{addListener:fn => listeners.push(fn)}};
  function emit(area, k, newValue) {
    for (const listener of listeners) listener({[k]:{newValue}}, area);
  }
  for (const area of ['local', 'session']) {
    const values = {};
    storage[area] = {
      values,
      async get(keys) {
        reads.push([area, ...keys]);
        return {...values};
      },
      async set(data) {
        Object.assign(values, data);
        for (const [k,v] of Object.entries(data)) emit(area,k,v);
      },
      async remove(k) { delete values[k]; emit(area,k,undefined); },
    };
  }
  return {storage, reads, changed, cache:names(storage, id => changed.push(id))};
}

for (const [title, expected] of [
  ['  Inbox (2)  ', 'Inbox (2)'], ['<img onerror=1>', '<img onerror=1>'],
  ['日\u202e本語\u0000', '日本語'], [undefined, 'fallback'], ['', 'fallback'],
  ['  ', 'fallback'], ['about:blank', 'fallback'], ['data:text/html;charset=utf-8,secret', 'fallback'],
  ['https://example.test/auth?token=mock', 'fallback'], ['\u202e', 'fallback'],
  ['x'.repeat(511) + '😀','x'.repeat(511)],
]) test('automatic session label ' + JSON.stringify(String(title).slice(0,32)).replace(/\u202e/g, '<RLO>'), () => {
  assert.equal(pageName({title}, 'fallback'), expected);
});

test('automatic name follows activation, last selection, then most recent surviving tab', () => {
  const tabs = [page(1,work,'One'), page(2,work,'Two'), page(3,work,'Three')];
  tabs[0].active = true;
  assert.equal(representative(tabs, 2).title, 'One');
  tabs[0].active = false;
  assert.equal(representative(tabs, 2).title, 'Two');
  assert.equal(representative(tabs.filter(t => t.id !== 2), 2).title, 'Three');
});

for (const [id, area] of [[work,'local'], [personal,'local'], [fresh,'session']]) {
  test('manual name belongs to its session across windows and reloads ' + id, async () => {
    const {cache,storage,reads,changed} = fixture();
    const peer = names(storage, () => {});
    await cache.prime(rows);
    await cache.prime(rows.toReversed());
    assert.deepEqual(reads, [['local', key(work), key(personal)], ['session', key(fresh)]]);
    await peer.prime(rows);
    await cache.save(id, '  顧客確認  ');
    assert.equal(peer.get(id), '顧客確認');
    assert.deepEqual(changed, [id]);
    assert.deepEqual(storage[area].values, {[key(id)]:'顧客確認'});
    assert.deepEqual(storage[area === 'local' ? 'session' : 'local'].values, {});
    for (const row of rows) assert.equal(cache.get(row.tabId), row.tabId === id ? '顧客確認' : '');
    const reloaded = names(storage, () => {});
    await reloaded.prime(rows);
    assert.equal(reloaded.get(id), '顧客確認');
    await peer.save(id, null);
    assert.equal(cache.get(id), '');
    assert.equal(reloaded.get(id), '');
    assert.deepEqual(storage[area].values, {});
  });
}

test('older storage response cannot supersede a rename in another window', async () => {
  const {cache,storage} = fixture();
  const pending = Promise.withResolvers();
  storage.local.get = () => pending.promise;
  const loading = cache.prime(rows);
  await storage.local.set({[key(work)]:'最新'});
  pending.resolve({[key(work)]:'古い名前'});
  await loading;
  assert.equal(cache.get(work), '最新');
  await storage.session.set({[key(work)]:'wrong area'});
  assert.equal(cache.get(work), '最新');
  await cache.prime(rows.filter(row => row.tabId !== work));
  assert.equal(cache.get(work), '');
});

for (const [id, value] of [[work,' '],[fresh,'x'.repeat(65)], [personal,'a\u202eb'], [personal,'a\nb'],
  ['porta:other','普通'], ['porta:temporary:x','別のタブ'], [17,'通常タブ']]) {
  test('reject invalid or unknown session identity or name ' + id + ' ' + JSON.stringify(value).replace(/\u202e/g, '<RLO>'), async () => {
    const {cache,storage} = fixture();
    await assert.rejects(cache.save(id,value));
    assert.deepEqual(storage.local.values, {});
    assert.deepEqual(storage.session.values, {});
  });
}
