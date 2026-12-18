'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {group, watch, focus, withTab} = require('../browser/sessions.js');

function fixture() {
  const api = {}, fire = {};
  const state = {reads:0, snapshots:[], invalidations:0, updates:[], selections:[], moves:[],
    lookups:[], resizes:[], membership:new Map()};
  const tabs = [1,2,3].map((id,index) => ({id,index,windowId:7, active:id === 1,
    sessionId:id === 3 ? 'porta:personal' : 'porta:work'}));
  for (const name of ['onCreated','onAttached','onDetached','onUpdated','onRemoved','onReplaced','onMoved','onActivated'])
    api[name] = {addListener:fn => { fire[name] = fn; }};
  api.query = async filter => {
    assert.deepEqual(filter,{windowId:7});
    state.reads++;
    const snapshot = structuredClone(tabs);
    await state.hold?.();
    return snapshot;
  };
  api.get = async id => {
    state.lookups.push(id);
    const result = structuredClone(tabs.find(tab => tab.id === id));
    await state.delayLookup?.();
    if (!result) throw Error('Tab closed');
    return result;
  };
  const load = watch(api,7,{
    membership:state.membership,
    replace:rows => {
      state.snapshots.push(rows);
      state.membership.clear();
      for (const session of group(rows,7))
        for (const tab of session.tabs) state.membership.set(tab.id,session);
    },
    membershipChanged:(session, tab, added) => state.resizes.push([session.tabId, tab.id, added]),
    update:(tab, change) => state.updates.push([tab.id,change]),
    activate:(tab, old) => state.selections.push([tab.id,old.id]),
    move:tab => state.moves.push([tab.id,tab.index,tab.sessionId]),
    invalidate:() => state.invalidations++,
  });
  return {tabs,fire,load,state};
}

function insert(tabs, index, active, sessionId = 'porta:work') {
  const tab = {id:4, index, active, sessionId, windowId:7};
  if (active) for (const other of tabs) other.active = false;
  tabs.splice(index, 0, tab);
  tabs.forEach((t, i) => { t.index = i; });
  return tab;
}

for (const index of [0,1,2,3]) for (const active of [false,true]) {
  test('open and close a sibling at index ' + index + ', active=' + active, async () => {
    const {tabs,fire,load,state} = fixture();
    await load();
    const row = state.membership.get(1);
    const tab = insert(tabs,index,active);
    // Partition metadata may be absent until the live read.
    await fire.onCreated({id:tab.id, windowId:7, index});
    if (active) fire.onActivated({tabId:tab.id,windowId:7});
    assert.deepEqual(state.snapshots[0],tabs);
    assert.equal(state.membership.get(tab.id),row);
    assert.deepEqual(row.tabs,tabs.filter(t => t.sessionId === tab.sessionId));
    if (active) fire.onActivated({tabId:1,windowId:7});
    await fire.onRemoved(tab.id,{windowId:7});
    assert.deepEqual(state.snapshots[0].map(t=>[t.id,t.index]), [[1,0],[2,1],[3,2]]);
    assert.deepEqual(row.tabs.map(t=>t.id),[1,2]);
    assert.equal(state.membership.has(tab.id),false);
    assert.deepEqual(state.selections, active ? [[4,1],[1,4]] : []);
    assert.deepEqual(state.resizes,[['porta:work',4,true],['porta:work',4,false]]);
    assert.deepEqual(state.lookups,[4]);
    assert.equal(state.reads,1);
  });
}

test('coalesce metadata and activation while reading a new temporary sibling', async () => {
  const {tabs,fire,load,state} = fixture();
  const key = 'porta:temporary:12345678-1234-4567-89ab-123456abcdef';
  tabs[2].sessionId = key;
  await load();
  const tab = insert(tabs,2,false,key);
  const hold = Promise.withResolvers();
  state.delayLookup = () => hold.promise;
  const pending = fire.onCreated(tab);
  fire.onActivated({tabId:4,windowId:7});
  for (const change of [{title:'old'}, {url:'https://example.test/'}, {title:'latest'}])
    fire.onUpdated(4,change,tab);
  hold.resolve();
  await pending;
  const child = state.membership.get(3).tabs[0];
  assert.equal(child.id,4);
  assert.equal(child.active,true);
  assert.equal(child.title,'latest');
  assert.equal(child.url,'https://example.test/');
  assert.equal(state.reads,1);
});

for (const event of ['onDetached','onRemoved','onReplaced','onMoved','onCreated','onActivated']) {
  test(event + ' supersedes a pending creation without resurrecting the tab', async () => {
    const {tabs,fire,load,state} = fixture();
    await load();
    const hold = Promise.withResolvers();
    state.delayLookup = () => hold.promise;
    const pending = fire.onCreated(insert(tabs,3,false));
    tabs.pop();
    const args = {
      onDetached:[4,{oldWindowId:7}], onRemoved:[4,{windowId:7}], onReplaced:[5,4],
      onMoved:[1,{windowId:7,fromIndex:0,toIndex:1}], onCreated:[{id:5,index:4,windowId:7}],
      onActivated:[{tabId:2,windowId:7}],
    };
    await fire[event](...args[event]);
    hold.resolve();
    await pending;
    assert.equal(state.membership.has(4),false);
    assert.deepEqual(state.resizes,[]);
    assert.equal(state.reads,2);
  });
}

for (const change of [{sessionId:'porta:other'}, {sessionId:'unknown'}, {sessionId:'porta:personal'},
  {index:1}, {windowId:8}, {id:5}, {active:undefined}]) {
  test('a conflicting or incomplete live tab forces a snapshot ' + JSON.stringify(change), async () => {
    const {tabs,fire,load,state} = fixture();
    await load();
    const tab = insert(tabs,3,false);
    const event = {...tab};
    Object.assign(tab, change);
    await fire.onCreated(event);
    assert.equal(state.reads,2);
    assert.deepEqual(state.resizes,[]);
  });
}

for (const id of [1,3,99]) test('active, last or missing tab removal reloads the window ' + id, async () => {
  const {fire,load,state} = fixture();
  await load();
  await fire.onRemoved(id,{windowId:7});
  assert.equal(state.reads,2);
  assert.deepEqual(state.resizes,[]);
});

test('a newly observed session is grouped from a fresh snapshot', async () => {
  const {tabs,fire,load,state} = fixture();
  await load();
  const key = 'porta:temporary:99999999-1234-4567-89ab-123456abcdef';
  await fire.onCreated(insert(tabs,0,true,key));
  assert.equal(state.reads,2);
  assert.deepEqual(state.resizes,[]);
  assert.deepEqual(state.membership.get(4).tabs.map(t=>t.id),[4]);
  assert.equal(state.membership.get(4).tabId,key);
});

test('unavailable tab and unknown partition do not join an existing row', async () => {
  for (const present of [true,false]) {
    const {tabs,fire,load,state} = fixture();
    tabs[1].sessionId = 'porta:other';
    await load();
    const event = insert(tabs,3,false,'porta:other');
    if (!present) tabs.pop();
    await fire.onCreated(event);
    assert.equal(state.reads,2);
    assert.deepEqual(state.resizes,[]);
    assert.deepEqual(state.membership.get(2).tabs.map(t=>t.id),[2]);
  }
});

for (const [event, args] of [
  ['onCreated',[{windowId:9}]], ['onAttached',[1,{newWindowId:9}]],
  ['onDetached',[1,{oldWindowId:9}]], ['onRemoved',[1,{windowId:9}]],
  ['onActivated',[{tabId:1,windowId:9}]], ['onMoved',[1,{windowId:9}]],
  ['onUpdated',[1,{title:'other'},{windowId:9}]], ['onReplaced',[30,31]],
]) test(event + ' ignores unrelated windows', async () => {
  const {fire,load,state} = fixture();
  await load();
  await fire[event](...args);
  assert.equal(state.reads,1);
  assert.equal(state.invalidations + state.updates.length + state.selections.length,0);
});

test('switches and metadata do not replace the ownership snapshot', async () => {
  const {tabs,fire,load,state} = fixture();
  await load();
  for (const tabId of [2,3,1]) fire.onActivated({tabId,windowId:7});
  for (const name of ['title','status','favIconUrl','url'])
    fire.onUpdated(2,{[name]:'new',active:true},tabs[1]);
  assert.deepEqual(state.selections,[[2,1],[3,2],[1,3]]);
  assert.deepEqual(state.snapshots[0].map(t=>t.active),[true,false,false]);
  assert.equal(state.reads,1);
  assert.equal(state.updates.length,4);
});

test('a burst of membership changes is reconciled from one fresh query', async () => {
  const {tabs,fire,load,state} = fixture();
  await load();
  tabs.shift();
  const events = [fire.onRemoved(1,{windowId:7}), fire.onMoved(2,{windowId:7}),
    fire.onAttached(3,{newWindowId:7}), fire.onReplaced(4,2),
    fire.onUpdated(3,{title:'updated'},{...tabs[1],sessionId:'porta:other'})];
  await Promise.all(events);
  assert.equal(state.reads,2);
  assert.deepEqual(state.snapshots.at(-1).map(t=>t.id),[2,3]);
});

test('repeated moves preserve session identities and selection without a reload', async () => {
  const {fire,load,state} = fixture();
  await load();
  for (const [id,fromIndex,toIndex] of [[3,2,0],[1,1,2],[3,0,1]]) {
    await fire.onMoved(id,{windowId:7,fromIndex,toIndex});
  }
  assert.deepEqual(state.moves,[[3,0,'porta:personal'],[1,2,'porta:work'],[3,1,'porta:personal']]);
  assert.deepEqual(state.snapshots[0].map(tab => [tab.id,tab.index,tab.active]),
    [[2,0,false],[3,1,false],[1,2,true]]);
  assert.equal(state.reads,1);
  assert.equal(state.invalidations,0);
});

for (const [id,fromIndex,toIndex] of [[1,1,2],[4,0,1],[1,0,-1],[1,0,3],[1,0,1.2],[1,undefined,1]]) {
  test('reconcile a stale or invalid move ' + [id,fromIndex,toIndex], async () => {
    const {fire,load,state} = fixture();
    await load();
    await fire.onMoved(id,{windowId:7,fromIndex,toIndex});
    assert.equal(state.reads,2);
    assert.deepEqual(state.moves,[]);
  });
}

test('a pending window snapshot always takes precedence over an incremental move', async () => {
  const {fire,load,state,tabs} = fixture();
  await load();
  const start = Promise.withResolvers(), finish = Promise.withResolvers();
  state.hold = () => { start.resolve(); return finish.promise; };
  const pending = load();
  await start.promise;
  tabs.push(tabs.shift());
  tabs.forEach((t, i) => { t.index = i; });
  fire.onMoved(1,{windowId:7,fromIndex:0,toIndex:2});
  finish.resolve();
  await pending;
  assert.deepEqual(state.moves,[]);
  assert.deepEqual(state.snapshots.at(-1).map(t => t.id),[2,3,1]);
});

for (const structural of [true,false]) test('updates during pending read, structural=' + structural, async () => {
  const {tabs,fire,load,state} = fixture();
  const start = Promise.withResolvers(), finish = Promise.withResolvers();
  state.hold = () => { start.resolve(); return finish.promise; };
  const pending = load();
  await start.promise;
  if (structural) {
    tabs.pop();
    fire.onDetached(3,{oldWindowId:7});
  } else {
    for (let i=0; i<100; i++) fire.onUpdated(1,{title:String(i)},tabs[0]);
  }
  finish.resolve();
  await pending;
  assert.equal(state.snapshots.length,1);
  assert.equal(state.reads,structural ? 2 : 1);
  if (structural) assert.equal(state.snapshots[0].length,2);
  else assert.deepEqual(state.updates,[[1,{title:'99'}]]);
});

for (const [changes, current, calls] of [
  [{},true,1], [{windowId:9},true,0], [{id:4},true,0],
  [{sessionId:'porta:personal'},true,0], [{active:true},true,0], [{},false,0],
]) test('focus verifies live target ' + JSON.stringify(changes) + ' current=' + current, async () => {
  const updates = [];
  await focus({get:async id => ({id,windowId:7,sessionId:'porta:work',...changes}),
    update:async id => updates.push(id)},7,'porta:work',2,()=>current);
  assert.deepEqual(updates, calls ? [2] : []);
});

for (const [changes, current, allowed] of [
  [{}, true, true], [{id:3}, true, false], [{windowId:8}, true, false],
  [{sessionId:'porta:personal'}, true, false], [{sessionId:undefined}, true, false],
  [{sessionId:'porta:other'}, true, false], [{}, false, false],
]) test('revalidate owner before acting ' + JSON.stringify(changes) + ' current=' + current, async () => {
  const pending = Promise.withResolvers();
  let selected = true;
  const actions = [];
  const request = withTab({get:id => { assert.equal(id, 2); return pending.promise; }},
    7, 'porta:work', 2, () => selected, tab => actions.push(tab.id));
  pending.resolve({id:2, windowId:7, sessionId:'porta:work', ...changes});
  selected = current;
  await request;
  assert.deepEqual(actions, allowed ? [2] : []);
});
