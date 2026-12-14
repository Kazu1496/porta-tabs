'use strict';
const assert = require('node:assert/strict');

// Synthetic loopback markers only. Observe the first navigation on the server
// so a later client-side move into the right partition cannot mask a leak.
async function checkLinks({source, peer, expected, peerExpected, server, inspect, verify, menu, temporary, isolated}) {
  const origin = new URL(source.url()).origin;
  const destination = origin + '/b';
  const sourceInfo = await inspect(source);
  const cases = [
    ['target-blank', {}],
    ['ctrl-click', {modifiers:['ControlOrMeta']}],
    ['middle-click', {button:'middle'}],
    ['window-open-noopener', {}],
    ['cross-site-redirect', {}],
  ];
  if (menu) cases.push(['context-menu', {button:'right'}]);
  const read = page => page.evaluate(() => fetch('/link-cookie').then(r => r.text()));
  for (const [kind, options] of cases) {
    await source.bringToFront();
    const initial = [];
    function observe(req) {
      if (req.url === '/b' && req.headers['sec-fetch-dest'] === 'document') {
        initial.push(req.headers.cookie?.match(/(?:^|; )fixture=([ab])(?:;|$)/)?.[1] ?? null);
      }
    }
    await source.evaluate(({kind, destination}) => {
      const a = document.createElement('a');
      a.id = 'test-link';
      a.href = kind === 'cross-site-redirect'
        ? 'http://127.0.0.1:' + location.port + '/popup-return' : destination;
      a.textContent = 'Open page';
      if (kind === 'target-blank' || kind === 'cross-site-redirect') a.target = '_blank';
      if (kind === 'window-open-noopener') a.onclick = event => {
        event.preventDefault();
        window.open(a.href, '_blank', 'noopener');
      };
      document.body.replaceChildren(a);
    }, {kind, destination});
    const before = source.context().pages();
    server.on('request', observe);
    let child;
    try {
      [child] = await Promise.all([
        source.context().waitForEvent('page', {timeout:10000}),
        (async () => {
          await source.locator('#test-link').click({...options, timeout:5000});
          if (kind === 'context-menu') await menu();
        })(),
      ]);
      await child.waitForURL(destination, {timeout:10000});
      assert.equal(source.context().pages().length, before.length + 1, kind);
      const childInfo = await inspect(child);
      assert.ok(Number.isInteger(childInfo.id), kind);
      assert.equal(childInfo.windowId, sourceInfo.windowId, kind);
      assert.notEqual(childInfo.id, sourceInfo.id, kind);
      if (kind !== 'cross-site-redirect') assert.deepEqual(initial, [expected], kind + ' first request');
      if (['target-blank', 'window-open-noopener', 'cross-site-redirect'].includes(kind)) {
        assert.equal(await child.evaluate(() => window.opener === null), true, kind);
      }
      await verify(child, kind + ' child', expected);
      const previous = await read(peer);
      const value = temporary ? 'temp-' + kind : kind;
      await child.evaluate(value => fetch('/link-cookie/' + value, {method:'POST'}).then(r => r.text()), value);
      assert.equal(await read(source), value, kind + ' child to parent');
      assert.equal(await read(peer), isolated ? previous : value, kind + ' peer');
      await verify(peer, kind + ' other session', peerExpected);
      // A tab opened by a link can itself be the source of the next link.
      if (kind === 'target-blank') {
        await child.bringToFront();
        await child.evaluate(() => {
          const a = document.createElement('a');
          a.id = 'next-link';
          a.href = '/b';
          a.target = '_blank';
          a.textContent = 'Next page';
          document.body.append(a);
        });
        const [next] = await Promise.all([
          child.context().waitForEvent('page', {timeout:10000}),
          child.locator('#next-link').click({timeout:5000}),
        ]);
        try {
          await next.waitForURL(destination, {timeout:10000});
          assert.equal((await inspect(next)).windowId, sourceInfo.windowId, kind);
          assert.deepEqual(initial, [expected, expected], 'nested first requests');
          await child.close();
          child = null;
          assert.equal(await read(next), value, 'child cookie survives closing the middle tab');
          await verify(next, 'nested link', expected);
        } finally {
          await next.close();
        }
      }
      console.log('PASS', temporary ? 'temporary' : 'saved', kind, 'same-window link and cookie scope');
    } finally {
      server.off('request', observe);
      if (child) await child.close();
    }
  }
}

module.exports = {checkLinks};
