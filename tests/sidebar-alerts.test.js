'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {alerts, alertTarget, unreadCount} = require('../browser/sessions.js');
const {sidebarWidth} = require('../browser/compact.js');

for (const [input, result] of [[null,206], ['300',206], [NaN,206], [Infinity,206],
  [0,176], [175,176], [176,176], [209.6,210], [420,420], [700,420]]) {
  test('sidebar width ' + JSON.stringify({input, type:typeof input}) + ' -> ' + result, () => {
    assert.equal(sidebarWidth(input),result);
  });
}

for (const [text, count] of [['(1) Mail',1],['  （１２）受信',12],['[99+] Chat',99],['【2】メモ',2],
  ['(0) Mail',0], ['(00) Zero',0],['(12] mismatched',0],['Version (2)',0],['(1/2) Part',0],
  ['[1234567] too long',0],['Issue #10',0],['(abc)',0],[undefined,0],[42,0]]) {
  test('title signal ' + text, () => assert.equal(unreadCount(text),count));
}

const origin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const event = {source:null, isTrusted:true, origin, data:'porta-alert:17'};
test('native delivery only accepts trusted numeric alerts from the panel origin', () => {
  assert.equal(alertTarget(event, origin),17);
  for (const other of [{source:{}},{isTrusted:false},{origin:'https://test.invalid'},
    {origin:'null'},{data:'porta-alert:0'},{data:'porta-alert:-1'},{data:'porta-alert:1:2'},
    {data:'porta-alert:1\n'},{data:'porta-alert:12345678901'},{data:{}}]) {
    assert.equal(alertTarget({...event,...other},origin),undefined);
  }
});

function fixture() {
  const model = alerts();
  const make = (id, sessionId) => ({id,sessionId,title:'Inbox',url:'https://same.invalid/'});
  const a = make(17, 'porta:personal'), b = make(18, 'porta:work'), c = make(19, 'porta:work');
  const one = {tabs:[a]}, two = {tabs:[b,c]};
  const members = new Map([[17,one],[18,two],[19,two]]);
  return {model, a,b,c, one,two, members};
}

test('same URL in another session never inherits a native alert', () => {
  const {model,a,b,c,one,two,members} = fixture();
  model.update(b, {native:true});
  model.update(c, {native:true});
  model.sync(members,true);
  assert.equal(model.first(one),undefined);
  assert.equal(model.first(two),b);
  model.update(a,{read:true});
  model.update(b,{read:true});
  assert.equal(model.first(two),c);
  model.remove(c.id);
  assert.equal(model.first(two),undefined);
});
test('reading a tab suppresses unchanged counters and a later increase notifies again', () => {
  const {model,b,two,members} = fixture();
  b.title = '(2) Chat';
  model.sync(members,true);
  assert.equal(model.first(two),b);
  model.update(b,{read:true});
  b.title = '(2) Different conversation';
  model.sync(members,true);
  assert.equal(model.first(two),undefined);
  b.title = '(3) Chat';
  model.update(b);
  assert.equal(model.first(two),b);
  b.title = 'Chat';
  model.update(b);
  assert.equal(model.first(two),undefined);
});
test('a native event survives title reset but not navigation, close or reassignment', () => {
  const {model,b,two} = fixture();
  b.title = '(9) Chat';
  model.update(b,{native:true});
  b.title = 'Chat';
  model.update(b);
  assert.equal(model.first(two),b);
  model.update(b,{navigated:true});
  assert.equal(model.first(two),undefined);
  model.update(b,{native:true});
  model.sync(new Map(),false);
  assert.equal(model.first(two),undefined);
  model.update(b,{native:true});
  b.sessionId = 'porta:personal';
  model.update(b);
  assert.equal(model.first(two),undefined);
});
test('foreground and non-web pages are quiet, background windows retain activity', () => {
  const {model,a,one,members} = fixture();
  a.active = true;
  a.title = '(1) Chat';
  model.sync(members,true);
  assert.equal(model.first(one),undefined);
  a.title = '(2) Chat';
  model.sync(members,false);
  assert.equal(model.first(one),a);
  model.sync(members,true);
  assert.equal(model.first(one),undefined);
  for (const url of ['chrome://settings','data:text/html,foo','chrome-extension://other/']) {
    model.update({...a,url},{native:true});
    assert.equal(model.first(one),undefined);
  }
});
