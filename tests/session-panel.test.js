'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const test = require('node:test');
const {setImmediate: tick} = require('node:timers/promises');
const vm = require('node:vm');

class Element {
  dataset = {};
  children = [];
  value = '';
  lastChild = {};
  classList = {contains:name => name === 'panel', add() {}, toggle() {}};
  setAttribute(name, value) { this[name] = value; }
  add(child) { this.children.push(child); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  showModal() { this.open = true; }
  click() { if (!this.disabled) return this.onclick(); }
  find(matches) {
    if (matches(this)) return this;
    for (const child of this.children) {
      const result = child.find(matches);
      if (result) return result;
    }
  }
}

async function sidebar(ready, shell = true, homeTitles) {
  const elements = {};
  const select = name => elements[name] ??= new Element();
  const document = {
    documentElement:new Element(), querySelector:select, querySelectorAll:() => [],
    createElement:() => new Element(), createElementNS:() => new Element(),
  };
  const listeners = {};
  const requests = [];
  const tabs = [
    {id:11, windowId:1, sessionId:'porta:personal', active:true, title:'Source'},
    {id:12, windowId:1, sessionId:'porta:personal', active:false, title:'Child'},
  ];
  let pending;
  const chrome = {
    runtime:{id:'fixture', getURL:path => path},
    windows:{getCurrent:async () => ({id:1})},
    storage:{
      onChanged:{addListener() {}},
      local:{get:async () => ({links:[{label:'Saved', url:'https://example.invalid/'}]})},
      session:{get:async () => ready ? {'1:a':11, '1:b':21} : {}, set:async () => {}},
    },
    tabs:{
      query:async ({windowId}) => {
        const list = tabs.filter(t => t.windowId === windowId).map(t => ({...t}));
        await pending;
        return list;
      },
      update:async (id, options) => requests.push(['update', id, options.url]),
      remove:async id => requests.push(['remove', id]),
      sendMessage:async () => {},
    },
  };
  for (const name of ['onActivated','onUpdated','onCreated','onRemoved','onAttached','onDetached','onMoved','onReplaced']) {
    chrome.tabs[name] = {addListener:fn => { listeners[name] = fn; }};
  }
  const context = vm.createContext({document, chrome, URLSearchParams, Option:Element, Image:Element,
    location:{search:shell ? '?window=1' : '', replace() {}}, config:{origin:'http://localhost', homeTitles}});
  for (const file of ['sections.js', 'section-editor.js', 'sessions.js', 'strip.js']) {
    vm.runInContext(readFileSync(require.resolve('../browser/' + file), 'utf8'), context);
  }
  await tick();
  return {
    requests, tabs, listeners, select,
    row:id => select('#tabs').find(el => el.dataset.tabId === id),
    activate(id) {
      for (const tab of tabs) tab.active = tab.id === id;
      return listeners.onActivated({tabId:id, windowId:1});
    },
    home:() => select('#home').click(),
    openSaved:() => select('#tabs').find(el => el['aria-label'] === 'Saved').click(),
    holdList() {
      let release;
      pending = new Promise(resolve => { release = resolve; });
      return () => { pending = undefined; release(); };
    },
  };
}

test('session membership alone cannot open saved sites before the Cookie check succeeds', async () => {
  const panel = await sidebar(false);
  assert.ok(panel.row(11));
  await panel.openSaved();
  assert.deepEqual(panel.requests, []);
  assert.equal(panel.select('#info').open, true);
});

test('only the unique verified home can bind the initial session in the native sidebar', async () => {
  const panel = await sidebar(false, true, {a:'個人用 — Porta', b:'仕事用 — Porta'});
  const [source, child] = panel.tabs;
  source.url = 'http://localhost/a';
  panel.listeners.onUpdated(source.id);
  await tick();
  assert.equal(panel.row(source.id), undefined);
  source.title = '個人用 — Porta';
  child.url = source.url;
  panel.listeners.onUpdated(child.id);
  await tick();
  await panel.openSaved();
  assert.deepEqual(panel.requests, []);
  child.url = 'http://localhost/home.css';
  panel.listeners.onUpdated(child.id);
  await tick();
  assert.ok(panel.row(source.id));
  await panel.openSaved();
  assert.deepEqual(panel.requests, [['update', 11, 'https://example.invalid/']]);
});

test('a verified session can open saved sites in the remaining active child', async () => {
  const panel = await sidebar(true);
  await panel.openSaved();
  panel.tabs.shift();
  panel.tabs[0].active = true;
  panel.listeners.onRemoved(11, {windowId:1});
  await tick();
  await panel.openSaved();
  assert.deepEqual(panel.requests, [
    ['update', 11, 'https://example.invalid/'], ['update', 12, 'https://example.invalid/'],
  ]);
});

test('a detached tab cannot be selected or closed while the next tab list is pending', async () => {
  const panel = await sidebar(true);
  const row = panel.row(11);
  const release = panel.holdList();
  panel.tabs[0].windowId = 2;
  panel.listeners.onDetached(11, {oldWindowId:1});
  await row.find(el => el.className === 'siteName').click();
  await row.find(el => el.className === 'dismiss').click();
  await panel.openSaved();
  assert.deepEqual(panel.requests, []);
  assert.equal(panel.row(11), undefined);
  release();
  await tick();
  await panel.row(12).find(el => el.className === 'siteName').click();
  await panel.row(12).find(el => el.className === 'dismiss').click();
  assert.deepEqual(panel.requests, [['update', 12, undefined], ['remove', 12]]);
});

for (const shell of [true, false]) {
  const type = shell ? 'frame' : 'side panel';
  test(type + ' waits for the selected work child before opening Home or a saved site', async () => {
    const panel = await sidebar(true, shell);
    panel.tabs.push({id:21, windowId:1, sessionId:'porta:work'}, {id:22, windowId:1, sessionId:'porta:work'});
    await panel.activate(12);
    await tick();
    const release = panel.holdList();
    panel.activate(22);
    await tick();
    await panel.home();
    await panel.openSaved();
    assert.deepEqual(panel.requests, []);
    release();
    await tick();
    await panel.home();
    await panel.openSaved();
    assert.deepEqual(panel.requests, [
      ['update', 22, 'http://localhost/b'], ['update', 22, 'https://example.invalid/'],
    ]);
  });

  test(type + ' ignores a stale response after the selected work child leaves the window', async () => {
    const panel = await sidebar(true, shell);
    const work = {id:22, windowId:1, sessionId:'porta:work'};
    panel.tabs.push(work);
    await panel.activate(22);
    await tick();
    const release = panel.holdList();
    panel.listeners.onUpdated(22);
    await tick();
    work.windowId = 2;
    panel.listeners.onDetached(22, {oldWindowId:1});
    await panel.home();
    await panel.openSaved();
    assert.deepEqual(panel.requests, []);
    const resume = panel.holdList();
    panel.activate(12);
    await tick();
    resume();
    await tick();
    release();
    await tick();
    await panel.home();
    await panel.openSaved();
    assert.deepEqual(panel.requests, [
      ['update', 12, 'http://localhost/a'], ['update', 12, 'https://example.invalid/'],
    ]);
  });

  test(type + ' never redirects unverified, ordinary or temporary tabs to a saved account', async () => {
    const panel = await sidebar(true, shell);
    for (const sessionId of ['porta:other', 'porta:temporary:01234567-89ab-4cde-8012-3456789abcde', undefined]) {
      const id = panel.tabs.length + 30;
      panel.tabs.push({id, sessionId, windowId:1});
      await panel.activate(id);
      await tick();
      await panel.home();
      await panel.openSaved();
      assert.deepEqual(panel.requests, []);
    }
    const waiting = await sidebar(false, shell);
    await waiting.home();
    await waiting.openSaved();
    assert.deepEqual(waiting.requests, []);
  });

  test(type + ' stops using the selected child as soon as it closes', async () => {
    const panel = await sidebar(true, shell);
    await panel.activate(12);
    await tick();
    const release = panel.holdList();
    panel.tabs.pop();
    panel.tabs[0].active = true;
    panel.listeners.onRemoved(12, {windowId:1});
    await panel.home();
    await panel.openSaved();
    assert.deepEqual(panel.requests, []);
    release();
    await tick();
    await panel.home();
    await panel.openSaved();
    assert.deepEqual(panel.requests, [
      ['update', 11, 'http://localhost/a'], ['update', 11, 'https://example.invalid/'],
    ]);
  });
}

test('Home explains Ctrl+T sharing when the extension is unavailable', () => {
  const elements = {};
  const select = name => elements[name] ??= new Element();
  const root = new Element();
  root.classList.contains = () => false;
  root.dataset = {slot:'a', temporary:'yes'};
  const document = {
    documentElement:root, querySelector:select, querySelectorAll:() => [],
    createElement:() => new Element(), createElementNS:() => new Element(),
  };
  vm.runInNewContext(readFileSync(require.resolve('../browser/strip.js'), 'utf8'),
    {document, setTimeout:init => init()});
  select('#plus').click();
  assert.match(select('#message').textContent, /セッション対応版.*Ctrl\+T.*選択中.*共有/);
});

test('Home cancels an in-flight navigation when the user switches tabs during the Cookie check', async () => {
  const controls = {};
  const events = {};
  const navigations = [];
  const control = name => controls[name] ??= {
    dataset:{}, addEventListener() {}, form:{addEventListener:(_, fn) => { events[name] = fn; }},
  };
  const document = {
    documentElement:{dataset:{slot:'a'}}, querySelector:control, getElementById:control,
    addEventListener:(name, fn) => { events[name] = fn; },
  };
  let pending;
  vm.runInNewContext(readFileSync(require.resolve('../browser/home.js'), 'utf8'), {
    document, navigator:{userAgent:'test'}, navigation:{}, AbortSignal, URL,
    location:{assign:url => navigations.push(url)},
    fetch:async () => ({ok:true, text:async () => { await pending; return 'ready'; }}),
  });
  await tick();
  control('#destination').value = 'https://example.invalid/';
  let resume;
  pending = new Promise(resolve => { resume = resolve; });
  events['#destination']({preventDefault() {}});
  await tick();
  document.hidden = true;
  events.visibilitychange?.();
  document.hidden = false;
  events.visibilitychange?.();
  resume();
  await tick();
  assert.deepEqual(navigations, []);
  events['#destination']({preventDefault() {}});
  await tick();
  assert.deepEqual(navigations, ['https://example.invalid/']);
});

test('Home switch requests expire on a new selection or a detach during the window lookup', async () => {
  const events = {};
  const event = name => ({addListener:fn => { events[name] = fn; }});
  const tabs = [{id:11, active:true, windowId:1}, {id:21, active:false, windowId:1}];
  const switches = [];
  let pending;
  const chrome = {
    runtime:{onMessage:event('message')},
    sidePanel:{setPanelBehavior() {}, onOpened:event('open'), onClosed:event('close')},
    storage:{session:{get:async () => ({'1:a':11, '1:b':21})}},
    tabs:{
      onActivated:event('activate'), onDetached:event('detach'), onRemoved:event('remove'),
      get:async id => { await pending; return tabs.find(t => t.id === id); },
      query:async () => { const list = structuredClone(tabs); await pending; return list; },
      update:async id => switches.push(id),
    },
  };
  vm.runInNewContext(readFileSync(require.resolve('../browser/worker.js'), 'utf8'),
    {chrome, importScripts() {}, config:{origin:'http://localhost'}});
  const select = () => new Promise(resolve => events.message({action:'select', from:'a', slot:'b'},
    {tab:tabs[0], frameId:0, url:'http://localhost/a'}, resolve));
  for (const change of [() => events.activate?.({tabId:12, windowId:1}),
    () => events.detach?.(21, {oldWindowId:1}), () => events.detach?.(11, {oldWindowId:1})]) {
    let resume;
    pending = new Promise(resolve => { resume = resolve; });
    const response = select();
    await tick();
    change();
    resume();
    assert.equal(await response, false);
    assert.deepEqual(switches, []);
  }
  assert.equal(await select(), true);
  assert.deepEqual(switches, [21]);
});
