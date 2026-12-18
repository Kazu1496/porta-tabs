'use strict';
// Exercise the packaged views in the offline tabbar fixture. Count operations,
// not elapsed time, for regression thresholds: CI host speeds vary.

function instrument() {
  if (!globalThis.chrome?.tabs) return;
  const stats = window.viewStats = {queries:0, lookups:0, reads:0, rebuilds:0, labels:0};
  for (const [api, method, key] of [[chrome.tabs, 'query', 'queries'], [chrome.tabs, 'get', 'lookups'],
    [chrome.storage.local, 'get', 'reads'], [chrome.storage.session, 'get', 'reads']]) {
    const original = api[method].bind(api);
    api[method] = (...args) => { stats[key]++; return original(...args); };
  }
  document.addEventListener('DOMContentLoaded', () => {
    const target = document.querySelector('#tabs, #row');
    if (!target) return;
    new MutationObserver(records => {
      for (const r of records) {
        if (r.target.id === 'tabs' && r.removedNodes.length) stats.rebuilds++;
        if (r.target.classList?.contains('label')) stats.labels++;
      }
    }).observe(target, {childList:true,subtree:true});
  });
}

async function measure(host, pages, ids, windowId) {
  const sample = await host.context().newCDPSession(host);
  await sample.send('Performance.enable');
  const counters = async () => {
    const {metrics} = await sample.send('Performance.getMetrics');
    const result = Object.fromEntries(metrics.map(m => [m.name, m.value]));
    const stats = await host.evaluate(() => {
      const sums = {};
      for (const frame of document.querySelectorAll('iframe')) {
        for (const [key,value] of Object.entries(frame.contentWindow.viewStats))
          sums[key] = (sums[key] || 0) + value;
      }
      return sums;
    });
    return {...stats, layouts:result.LayoutCount, taskMs:result.TaskDuration*1000};
  };
  const settle = () => host.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const batch = async (name, work) => {
    await settle();
    const start = await counters();
    const timing = await work();
    await settle();
    const end = await counters();
    const delta = Object.fromEntries(Object.entries(end).map(([k,v]) => [k, Math.round((v-start[k])*10)/10]));
    console.log(name, JSON.stringify({...delta, ...timing}));
    return delta;
  };
  const original = await pages[0].title();
  const metadata = await batch('24 title updates', async () => {
    for (let i=1; i<=24; i++) {
      const title = i === 24 ? original : 'page ' + i;
      await pages[0].evaluate(t => { document.title = t; }, title);
      await host.waitForFunction(t => document.querySelector('[name=tabbar]').contentDocument
        .querySelector('.active .label').textContent === t, title);
    }
  });
  const repeat = (name, operation) => batch(name, () => host.evaluate(async ({ids, operation}) => {
    const bar = document.querySelector('[name=tabbar]').contentDocument;
    const panel = document.querySelector('[name=panel]').contentDocument;
    const durations = [];
    for (let i=0; i<24; i++) {
      const slot = i%2 ? 'b' : 'a';
      const index = i%2 ? 0 : operation === 'session' ? 1 : 2;
      const tab = '[data-tab-id="' + ids[index] + '"]';
      const session = '.sessionRow[data-slot="' + slot + '"]';
      const moved = i%2 ? ids[2] : ids[3];
      const complete = () => operation === 'move'
        ? Number(bar.querySelector('#row').children[1]?.dataset.tabId) === moved
        : bar.querySelector(tab + '.active') &&
          (operation !== 'session' || panel.querySelector(session + '.chosen'));
      if (complete()) throw Error('Unexpected starting state for ' + operation);
      const start = performance.now();
      await new Promise((resolve,reject) => {
        const finish = error => {
          clearTimeout(timeout);
          observer.disconnect();
          if (error) reject(error);
          else resolve();
        };
        const timeout = setTimeout(() => finish(Error('Timed out waiting for ' + operation)), 3000);
        const observer = new MutationObserver(() => {
          if (complete()) finish();
        });
        const options = {childList:true, subtree:true, attributes:true, attributeFilter:['class']};
        observer.observe(bar.querySelector('#row'), options);
        if (operation === 'session') {
          observer.observe(panel.querySelector('#tabs'), options);
          panel.querySelector(session + ' .siteName').click();
        } else if (operation === 'move') {
          // Issue actual Chrome moves from the fixture. This isolates both
          // views' event handling from the drag handler's ownership check.
          chrome.tabs.move(ids[3], {index:i%2 ? 3 : 2}).catch(finish);
        } else bar.querySelector(tab + ' .open').click();
      });
      durations.push(performance.now()-start);
    }
    durations.sort((a,b) => a-b);
    return {medianMs:+durations[11].toFixed(1), p95Ms:+durations[22].toFixed(1)};
  }, {ids, operation}));
  const switches = await repeat('24 tab switches', 'tab');
  const sessions = await repeat('24 session switches', 'session');
  const moves = await repeat('24 tab moves', 'move');
  // Stock Chrome emits real creation, activation and removal events. Only
  // the partition metadata returned by get/query is simulated in the views.
  const cycles = await batch('24 tab cycles', () => host.evaluate(async ({windowId, original}) => {
    const bar = document.querySelector('[name=tabbar]').contentWindow;
    const side = document.querySelector('[name=panel]').contentWindow;
    const row = bar.document.querySelector('#row');
    const sidebar = side.document.querySelector('#tabs');
    const waitFor = (id, count) => new Promise((resolve, reject) => {
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(Error('Open/close did not settle at ' + count + ' tabs'));
      }, 3000);
      function check() {
        if (Number(row.querySelector('.active')?.dataset.tabId) !== id ||
            row.children.length !== count ||
            Number(sidebar.querySelector('.chosen[data-slot=b] .tabCount')?.textContent) !== count) return;
        observer.disconnect();
        clearTimeout(timer);
        resolve();
      }
      const changes = {childList:true, subtree:true, attributes:true, attributeFilter:['class']};
      observer.observe(row, changes);
      observer.observe(sidebar, changes);
      check();
    });
    const durations = [];
    bar.fixtureNewSession = side.fixtureNewSession = 'porta:work';
    try {
      for (let i=0; i<24; i++) {
        const start = performance.now();
        const child = await chrome.tabs.create({windowId, url:'about:blank', index:0, active:true});
        await waitFor(child.id, 4);
        row.querySelector('.active .close').click();
        await waitFor(original, 3);
        durations.push(performance.now() - start);
      }
    } finally {
      delete bar.fixtureNewSession;
      delete side.fixtureNewSession;
    }
    durations.sort((a,b) => a-b);
    return {medianMs:+durations[11].toFixed(1), p95Ms:+durations[22].toFixed(1)};
  }, {windowId, original:ids[0]}));
  await sample.detach();
  return {metadata,switches,sessions,moves,cycles};
}
module.exports = {instrument, measure};
