'use strict';
const {test} = require('node:test');
const {once} = require('node:events');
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

function fixture(rows, {restored=false, mutate=t => t, reload=async () => {}, creating, progress, startupDeadline}={}) {
  const all = [tab(1,a,origin+'/a',true),tab(2,b,origin+'/b')];
  const errors = [], writes = [], visits = [], lastActive = new Map(), events = {}, cover = [];
  const closed = Promise.withResolvers();
  const session = {'9:restored':restored}, moves = [];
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
      moves.push(ids);
      const ordered = ids.map(lookup);
      all.splice(0,all.length,...ordered,...all.filter(t => !ids.includes(t.id)));
    },
  };
  const storage = {
    session:{get:async () => session,set:async values => Object.assign(session,values)},
    local:{get:async () => ({portaWorkspaceV1:rows}),set:async values => writes.push(values.portaWorkspaceV1)},
  };
  const controller = connect({api:{tabs,storage},windowId:9,origin,lastActive,current:() => all,progress,startupDeadline,
    started:() => cover.push('open'), complete:() => { cover.push('close'); closed.resolve(); },
    create:async key => {
      if (creating) await creating();
      const id = all.length+1;
      all.push(mutate(tab(id,key === uuid ? saved : 'porta:' + key,blank)));
      return id;
    }, reload:() => reload(all),explain:msg => errors.push(msg)});
  return {controller:{...controller,observe:bound => controller.observe(bound,session)},
    visits,writes,errors,events,session,all,lastActive,storage,cover,moves,closed:closed.promise};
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
  assert.deepEqual(f.cover,['open']);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(counts.at(-1),[2,4]);
  resume();
  await tick();
  assert.deepEqual(counts,[[0,4],[1,4],[2,4],[3,4],[4,4]]);
  assert.equal(f.all[3].active,true);
  assert.deepEqual(f.cover,['open','close']);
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

for (const [name,session,ids,homes] of [
  ['work',b,[2,1],[row(a,'')]],
  ['saved session',saved,[3,1,2],[row(a,''),row(b,'')]],
]) test('restore and keep saving a single ' + name + ' tab ahead of unused homes', async () => {
  const f = fixture([row(session,page,true)]);
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.errors,[]);
  assert.deepEqual(f.cover,['open','close']);
  assert.equal(f.session['9:restored'],true);
  assert.deepEqual(f.all.map(t => t.id),ids);
  assert.equal(f.all[0].active,true);
  assert.equal(f.all[0].sessionId,session);
  assert.deepEqual(f.writes,[[row(session,page,true),...homes]]);
  const next = 'https://example.test/next';
  f.all[0].url = next;
  f.controller.save();
  await tick();
  assert.deepEqual(f.writes[1],[row(session,next,true),...homes]);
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
  const f = fixture([row(saved,page)],{reload:async all => {
    all.splice(all.findIndex(t => t.sessionId === saved),1);
  }});
  f.controller.observe(bound);
  await tick();
  assert.equal(f.errors.length,1);
  assert.equal(f.session['9:restored'],false);
  assert.deepEqual(f.writes,[]);
});

for (const [name,change] of [
  ['order', all => all.reverse()],
  ['selection', all => { all[0].active = true; all[1].active = false; }],
  ['session', all => { all[1].sessionId = temp; }],
]) test('failed ' + name + ' verification returns control without saving', async () => {
  const f = fixture([row(a,page),row(b,page,true)],{reload:change});
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.cover,['open','close']);
  assert.equal(f.errors.length,1);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.session['9:restored'],false);
});

test('no extra wait for an empty workspace or display in other and restored windows', async () => {
  const first = fixture([]);
  first.all[0].status = 'loading';
  first.controller.observe(bound);
  await tick();
  assert.deepEqual(first.cover,['open','close']);
  assert.equal(first.session['9:restored'],true);
  const extra = fixture([row(a,page)]);
  extra.all.splice(0,2,tab(7,'porta:other',page,true));
  const restored = fixture([row(a,page)],{restored:true});
  extra.controller.observe({});
  restored.controller.observe(bound);
  await tick();
  for (const f of [extra,restored]) {
    assert.deepEqual(f.cover,[]);
    assert.deepEqual(f.visits,[]);
  }
});

for (const count of [1,2]) test('moving ' + count + ' home tabs to another window never transfers restore ownership', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f = fixture([row(b,page,true),row(a,page)]);
  f.session['7:restored'] = true;
  const moved = f.all.splice(0);
  f.controller.observe({});
  for (const home of moved.slice(0,count)) {
    f.all.push(home);
    f.controller.observe(home.id === 1 ? {a:1} : bound);
    await tick();
  }
  t.mock.timers.tick(15000);
  f.controller.save();
  await tick();
  assert.deepEqual(f.cover,[]);
  assert.deepEqual(f.errors,[]);
  assert.deepEqual(f.moves,[]);
  assert.deepEqual(f.visits,[]);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.session['9:restored'],false);
});

test('the launch frame covers an unfinished home query and keeps its original deadline', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const f = fixture([row(a,page)],{startupDeadline:15000});
  const homes = f.all.splice(0);
  f.controller.observe({});
  t.mock.timers.tick(4999);
  assert.deepEqual(f.cover,['open']);
  t.mock.timers.tick(1);
  assert.deepEqual(f.cover,['open','close']);
  assert.equal(f.errors.length,1);
  f.all.push(...homes);
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.visits,[]);
  assert.deepEqual(f.writes,[]);
});

test('a late panel cannot take control after the launch frame timed out', async () => {
  const f = fixture([row(a,page)],{startupDeadline:Date.now()-1});
  f.controller.observe(bound);
  await tick();
  assert.equal(f.cover.includes('open'),false);
  assert.equal(f.errors.length,1);
  assert.deepEqual(f.visits,[]);
  assert.deepEqual(f.writes,[]);
  const restored = fixture([row(a,page)],{startupDeadline:Date.now()-1,restored:true});
  restored.controller.observe(bound);
  assert.deepEqual(restored.errors,[]);
  assert.deepEqual(restored.cover,[]);
});

test('only this window’s restored selection can release the cover after a late or reopened tab bar',
  {timeout:3000}, async t => {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
    const rows = [row(a,page),row(saved,page),row(b,page),row(saved,page,true)];
    const f = fixture(rows,{startupDeadline:15000});
    t.after(() => f.events.remove(1,{windowId:9,isWindowClosing:true}));
    f.controller.observe(bound);
    await tick();
    assert.deepEqual(f.writes,[rows]);
    assert.deepEqual(f.cover,['open']);
    const other = new BroadcastChannel('restore-7');
    const late = new BroadcastChannel('restore-9');
    t.after(() => { other.close(); late.close(); });
    late.postMessage({attached:'first'});
    const [{data:first}] = await once(late,'message');
    late.close();
    assert.deepEqual(first.ids,[3,4]);
    assert.equal(first.active,4);
    const reopened = new BroadcastChannel('restore-9');
    t.after(() => reopened.close());
    other.postMessage(first.ticket);
    reopened.postMessage({attached:'second'});
    reopened.postMessage(first.ticket);
    const [{data:request}] = await once(reopened,'message');
    assert.deepEqual(request,{ids:[3,4],active:4,ticket:'second'});
    reopened.postMessage({attached:'second'});
    await once(reopened,'message');
    assert.deepEqual(f.cover,['open']);
    reopened.postMessage(request.ticket);
    await f.closed;
    assert.deepEqual(f.cover,['open','close']);
    t.mock.timers.tick(5000);
    assert.deepEqual(f.cover,['open','close']);
  });

test('a silent tab bar uses the remaining launch deadline even after waiting for the selected page', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const rows = [row(b,page,true)];
  const f = fixture(rows,{startupDeadline:15000});
  f.all[1].status = 'loading';
  f.controller.observe(bound);
  await tick();
  assert.equal(f.session['9:restored'],true);
  assert.equal(f.writes[0][0].active,true);
  t.mock.timers.tick(2000);
  t.mock.timers.tick(2999);
  assert.deepEqual(f.cover,['open']);
  t.mock.timers.tick(1);
  assert.deepEqual(f.cover,['open','close']);
  f.events.update(2,{status:'complete'});
  assert.deepEqual(f.cover,['open','close']);
  assert.deepEqual(f.errors,[]);
});

// 不変条件: どのタブを選んでも、背面の通信は復元画面の終了と保存を遅らせない。
test('only the selected page may delay display, never persistence or a second release', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const selected of [0,1,2,3]) for (let pending = 0; pending < 16; ++pending) {
    const rows = [a,b,saved,saved].map((id,i) => row(id,page,i === selected));
    const f = fixture(rows,{reload:all => all.forEach((tab,i) => {
      tab.status = pending & (1 << i) ? 'loading' : 'complete';
    })});
    f.controller.observe(bound);
    await tick();
    assert.deepEqual(f.writes,[rows]);
    const tab = f.all[selected];
    for (const other of f.all) if (other !== tab) f.events.update(other.id,{status:'complete'});
    if (tab.status === 'loading') assert.deepEqual(f.cover,['open']);
    else assert.deepEqual(f.cover,['open','close']);
    f.events.update(tab.id,{status:'complete'});
    t.mock.timers.tick(15000);
    assert.deepEqual(f.cover,['open','close']);
    assert.deepEqual(f.errors,[]);
  }
});

test('release after two seconds even if the selected page never finishes',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f = fixture([row(a,page,true)]);
  f.all[0].status = 'loading';
  f.controller.observe(bound);
  await tick();
  t.mock.timers.tick(1999);
  assert.deepEqual(f.cover,['open']);
  t.mock.timers.tick(1);
  assert.deepEqual(f.cover,['open','close']);
  f.events.update(1,{status:'complete'});
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.cover,['open','close']);
  assert.deepEqual(f.errors,[]);
});

test('late home readiness cannot restart an interrupted restore', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f = fixture([row(a,page,true)]);
  f.controller.observe({});
  t.mock.timers.tick(14999);
  f.controller.observe({a:1});
  assert.deepEqual(f.cover,['open']);
  t.mock.timers.tick(1);
  assert.deepEqual(f.cover,['open','close']);
  assert.equal(f.errors.length,1);
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.visits,[]);
  assert.deepEqual(f.writes,[]);
});

test('reject a home in the wrong session as soon as both probes return', async () => {
  const f = fixture([row(a,page,true)]);
  f.all[1].sessionId = temp;
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.cover,['open','close']);
  assert.equal(f.errors.length,1);
  assert.deepEqual(f.visits,[]);
  assert.deepEqual(f.writes,[]);
});

test('a completion for the old page cannot reveal a pending destination', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f = fixture([row(a,page,true)]);
  f.all[0].pendingUrl = page;
  f.controller.observe(bound);
  await tick();
  f.events.update(1,{status:'complete'},f.all[0]);
  assert.deepEqual(f.cover,['open']);
  delete f.all[0].pendingUrl;
  f.events.update(1,{status:'complete'},f.all[0]);
  assert.deepEqual(f.cover,['open','close']);
});

test('progress extends the deadline but a late creation cannot resume after a stall', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let resume;
  const rows = [row(a,page),row(b,page),row(saved,page),row(saved,page,true)];
  const f = fixture(rows,{creating:() => new Promise(resolve => { resume = resolve; })});
  f.controller.observe({});
  t.mock.timers.tick(10000);
  f.controller.observe(bound);
  await tick();
  t.mock.timers.tick(10000);
  resume();
  await tick();
  assert.equal(f.visits.length,3);
  t.mock.timers.tick(14999);
  assert.deepEqual(f.cover,['open']);
  t.mock.timers.tick(1);
  assert.deepEqual(f.cover,['open','close']);
  assert.equal(f.errors.length,1);
  resume();
  await tick();
  f.controller.observe(bound);
  await tick();
  assert.deepEqual(f.visits.map(([id]) => id),[1,2,3]);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.session['9:restored'],false);
  assert.equal(f.errors.length,1);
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
