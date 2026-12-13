const { test } = require('node:test');
const assert = require('node:assert/strict');
const { opening, preferences, displayAddress } = require('../desktop/pages');

const request = {
  url: 'https://accounts.example.test/signin',
  disposition: 'new-window',
  features: 'popup,width=500,height=640',
};
for (const [label, change, outcome] of [
  ['explicit popup', {}, 'popup'],
  ['popup flag', { features: 'popup=yes' }, 'popup'],
  ['dimensions', { features: ' WIDTH = 500, height=640' }, 'popup'],
  ['initial blank window', { url: 'about:blank' }, 'popup'],
  ['plain link', { disposition: 'foreground-tab', features: '' }, 'independent'],
  ['background tab', { disposition: 'background-tab' }, 'independent'],
  ['shift-click', { features: '' }, 'independent'],
  ['noopener', { features: 'popup,noopener' }, 'independent'],
  ['no referrer', { features: 'noreferrer=yes,width=300' }, 'independent'],
  ['POST without a supported popup', { disposition: 'foreground-tab', postBody: {} }, 'deny'],
  ['local test', { url: 'http://localhost:8080/' }, 'popup'],
  ['HTTP', { url: 'http://example.org/' }, 'deny'],
  ['URL credentials', { url: 'https://user@example.org/' }, 'deny'],
  ['non-web address', { url: 'file:///example' }, 'deny'],
  ['data URL', { url: 'data:text/html,example' }, 'deny'],
])
  test('new page: ' + label, () => assert.equal(opening({ ...request, ...change }), outcome));

test('child uses the same restricted web preferences as the parent', () => {
  const session = {};
  const settings = preferences(session);
  assert.equal(settings.session, session);
  for (const property of ['sandbox', 'contextIsolation', 'webSecurity', 'disableDialogs'])
    assert.equal(settings[property], true);
  for (const property of ['nodeIntegration', 'webviewTag']) assert.equal(settings[property], false);
});

for (const [raw, expected] of [
  ['https://auth.example.test/return?state=demo#done', 'https://auth.example.test'],
  ['https://auth.example.test:8443/start', 'https://auth.example.test:8443'],
  ['about:blank', 'about:blank'],
  ['http://localhost:9999/test?temp=1', 'http://localhost:9999'],
]) {
  test('popup toolbar only shows the origin: ' + expected, () => {
    const popup = { wc: { getURL: () => raw } };
    const tab = { wc: { getURL: () => request.url }, popup };
    assert.equal(displayAddress(tab), expected);
    delete tab.popup;
    assert.equal(displayAddress(tab), request.url);
  });
}
