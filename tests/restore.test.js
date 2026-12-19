'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {connect, destination, snapshot} = require('../browser/restore');
const sessions = require('../browser/sessions');
const sections = require('../browser/sections');

const origin = 'http://localhost:40999';
const uuid = 'a1234567-8901-4abc-bdef-123456789abc';
const saved = 'porta:saved:' + uuid, temp = 'porta:temporary:' + uuid;
const a = 'porta:personal', b = 'porta:work';
const bound = {a:1,b:2};
const blank = 'data:text/html;charset=utf-8;base64,QQ==';
const page = 'https://example.test/page?q=1#hello';
const tab = (id,sessionId,url,active=false) => ({windowId:9,id,sessionId,url,active});
const row = (id,url,active=false,selected=active) => ({id,url,active,selected});
const tick = () => new Promise(resolve => setImmediate(resolve));

for (const [name,text,expected] of [
  ['https', page, page], ['http', 'http://example.test','http://example.test/'],
  ['start', origin + '/a'], ['internal', 'chrome://settings/'], ['data', blank],
  ['credentials', 'https://user:secret@example.test/'], ['file','file:///tmp/x'],
  ['code',page + '?code=secret'], ['token',page + '&access_token=secret'],
  ['encoded','https://example.test/?%74oken=secret'], ['password',page + '&Password=x'],
  ['oversize',page + 'x'.repeat(8192)], ['invalid', 'https://'], ['missing',undefined],
]) test('restore destination ' + name, () => assert.equal(destination(text, origin), expected || ''));

test('snapshot contains only this window’s saved session IDs, safe destinations and selection', () => {
  const tabs = [tab(1,a,origin+'/a'),tab(2,b,page,true),{...tab(3,saved,page),title:'secret'},
    tab(4,temp,page),tab(5,'porta:other',page),tab(6,saved,blank),{...tab(7,a,page),windowId:7}];
  assert.deepEqual(snapshot(tabs,9,origin,new Map([[saved,3]])),
    [row(a,''),row(b,page,true),row(saved,page,false,true),row(saved,'')]);
});

test('names and section changes survive for saved IDs only', async () => {
  const local = {}, session = {};
  const area = state => ({get:async () => state,set:async patch => Object.assign(state,patch)});
  const store = {local:area(local),session:area(session),onChanged:{addListener(){}}};
  const names = sessions.names(store,()=>{});
  await names.save(saved,'追加');
  await names.save(temp,'一時');
  assert.deepEqual(local,{['sessionName:' + saved]:'追加'});
  const rows = sessions.group([tab(1,saved,page),tab(2,saved,blank),tab(3,temp,page)],9);
  const layout = sections.change(sections.defaults(),{type:'move',slot:saved,id:'work'});
  const groups = sections.groups(sections.read(layout),{},rows);
  assert.equal(groups[0].rows[0].tabs.length,2);
  assert.equal(groups[2].rows[0].tabId,temp);
  assert.throws(() => sections.change(layout,{type:'move',slot:temp,id:'work'}));
  assert.equal(sections.change(layout,{type:'delete',id:'work'}).slots[saved],'other');
  const after = sessions.names({...store,session:area({})},()=>{});
  await after.prime(rows);
  assert.equal(after.get(saved),'追加');
  assert.equal(after.get(temp),'');
});

function fixture(rows, {restored=false, mutate=t => t, reload=async () => {}, creating, progress}={}) {
  const all = [tab(1,a,origin+'/a',true),tab(2,b,origin+'/b')];
  const errors = [], writes = [], visits = [], lastActive = new Map(), events = {};
  const session = {'9:restored':restored};
  const event = key => ({addListener(listener){ events[key] = listener; }});
  const lookup = id => all.find(t => t.id === id);
  const tabs = {
    onRemoved:event('remove'), onUpdated:event('update'), get:async id => ({...lookup(id)}),
    async update(id, change) {
      if (change.active) all.forEach(t => {t.active = false;});
      if (change.url) visits.push([id,change.url]);
      Object.assign(lookup(id),change);
    },
    async move(ids) {
      const ordered = ids.map(lookup);
      all.splice(0,all.length,...ordered,...all.filter(t => !ids.includes(t.id)));
    },
  };
  const storage = {
    session:{get:async () => session,set:async values => Object.assign(session,values)},
    local:{get:async () => ({portaWorkspaceV1:rows}),set:async values => writes.push(values.portaWorkspaceV1)},
  };
  const controller = connect({api:{tabs,storage},windowId:9,origin,lastActive,current:() => all,progress,
    create:async key => {
      if (creating) await creating();
      const id = all.length+1;
      all.push(mutate(tab(id,key === uuid ? saved : 'porta:' + key,blank)));
      return id;
    }, reload:() => reload(all),explain:msg => errors.push(msg)});
  return {controller,visits,writes,errors,events,session,all,lastActive,storage};
}

test('shows two of four prepared tabs while the third tab is pending', async () => {
  const rows = [row(a,page),row(b,page),row(saved,page),row(saved,page,true)];
  const counts = [];
  let resume;
  const pending = new Promise(resolve => { resume = resolve; });
  const f = fixture(rows, {
    creating:() => pending,
    progress:(done,total) => counts.push([done,total]),
  });
  f.controller.observe(bound);
  await tick();
  assert.equal(f.visits.length,2);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(counts.at(-1),[2,4]);
  resume();
  await tick();
  assert.deepEqual(counts,[[0,4],[1,4],[2,4],[3,4],[4,4]]);
  assert.equal(f.all[3].active,true);
  assert.deepEqual(f.writes,[rows]);
});

test('waits for both homes, then matches native IDs, reorders and selects only once',async () => {
  const rows = [row(b,''),row(saved,page,false,true),row(a,page),row(a,page,true),row(saved,page)];
  const f = fixture(rows);
  f.controller.observe({a:1});
  f.controller.observe({a:2,b:1});
  await tick();
  assert.deepEqual(f.visits,[]);
  assert.deepEqual(f.writes,[]);
  f.controller.observe(bound);
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.errors,[]);
  assert.deepEqual(f.visits.map(([id]) => id),[3,1,4,5]);
  assert.deepEqual(f.all.map(t => t.id),[2,3,1,4,5]);
  assert.equal(f.lastActive.get(saved),3);
  assert.equal(f.session['9:restored'],true);
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.writes,[rows]);
});

for (const [name,mutation] of [
  ['wrong session',{sessionId:temp}],['wrong window',{windowId:7}],['already navigated',{url:page}],
]) test('no navigation or overwrite on ' + name, async () => {
  const f = fixture([row(saved,page)],{mutate:t => ({...t,...mutation})});
  f.controller.observe(bound);
  await tick();
  f.controller.save();
  await tick();
  assert.equal(f.errors.length,1);
  assert.deepEqual(f.visits,[]);
  assert.deepEqual(f.writes,[]);
});

for (const invalid of [null,{},[row(temp,page)],[row('porta:saved:../bad',page)],[row(a,5)]]) {
  test('reject invalid stored workspace ' + JSON.stringify(invalid), async () => {
    const f = fixture(invalid);
    f.controller.observe(bound);
    await tick();
    assert.equal(f.errors.length,1);
    assert.deepEqual(f.writes,[]);
  });
}

test('incomplete restart keeps the original workspace intact',async () => {
  const f = fixture([row(saved,page)],{reload:async all => all.pop()});
  f.controller.observe(bound);
  await tick();
  assert.equal(f.errors.length,1);
  assert.equal(f.session['9:restored'],false);
  assert.deepEqual(f.writes,[]);
});

test('explicit tab close persists, window teardown and queued saves cannot erase the last state',async () => {
  const f = fixture([row(saved,page)],{restored:true});
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.visits,[]);
  f.events.remove(9,{windowId:3,isWindowClosing:true});
  f.events.remove(2,{windowId:9,isWindowClosing:false});
  f.all.pop();
  f.controller.save();
  await tick();
  f.controller.save();
  f.events.remove(1,{windowId:9,isWindowClosing:true});
  f.all.length = 0;
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.writes,[[row(a,'',true)]]);
});

test('show a write failure once, then retry the unchanged state',async () => {
  const f = fixture([]);
  const write = f.storage.local.set;
  f.storage.local.set = async () => {throw Error('quota');};
  f.controller.observe(bound);
  await tick();
  f.controller.save();
  await tick();
  assert.equal(f.errors.length,1);
  f.storage.local.set = write;
  f.controller.save();
  await tick();
  assert.equal(f.writes.length,1);
});
