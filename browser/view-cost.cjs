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

async function measure(host, pages, ids) {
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
  const switches = await batch('24 tab switches', () => host.evaluate(async ids => {
    const bar = document.querySelector('[name=tabbar]').contentDocument;
    const durations = [];
    for (let i=0; i<24; i++) {
      const target = bar.querySelector('[data-tab-id="' + ids[i%2] + '"]');
      const start = performance.now();
      await new Promise((resolve,reject) => {
        const timeout = setTimeout(() => reject(Error('Tab did not activate')), 3000);
        const observer = new MutationObserver(() => {
          if (!target.classList.contains('active')) return;
          clearTimeout(timeout);
          observer.disconnect();
          resolve();
        });
        observer.observe(target, {attributes:true, attributeFilter:['class']});
        target.querySelector('.open').click();
      });
      durations.push(performance.now()-start);
    }
    durations.sort((a,b) => a-b);
    return {medianMs:+durations[11].toFixed(1), p95Ms:+durations[22].toFixed(1)};
  }, [ids[2],ids[0]]));
  await sample.detach();
  return {metadata,switches};
}
module.exports = {instrument, measure};
