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

async function sidebar(ready) {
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
    storage:{
      onChanged:{addListener() {}},
      local:{get:async () => ({links:[{label:'Saved', url:'https://example.invalid/'}]})},
      session:{get:async () => ready ? {'1:a':11} : {}, set:async () => {}},
    },
    tabs:{
      query:async ({windowId}) => {
        await pending;
        return tabs.filter(t => t.windowId === windowId).map(t => ({...t}));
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
    location:{search:'?window=1', replace() {}}, config:{origin:'http://localhost'}});
  for (const file of ['sessions.js', 'strip.js']) {
    vm.runInContext(readFileSync(require.resolve('../browser/' + file), 'utf8'), context);
  }
  await tick();
  return {
    requests, tabs, listeners, select,
    row:id => select('#tabs').find(el => el.dataset.tabId === id),
    openSaved:() => select('#tabs').find(el => el['aria-label'] === 'Saved').click(),
    holdList() {
      let release;
      pending = new Promise(resolve => { release = resolve; });
      return release;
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
