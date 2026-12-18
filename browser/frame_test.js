// Only installed in the disposable test profile by frame_test.py.
(async () => {
  const endpoint = '@endpoint@';
  const windowId = Number(new URLSearchParams(location.search).get('window'));
  const tabs = () => chrome.tabs.query({windowId});
  const active = async () => (await tabs()).find(tab => tab.active);
  const click = selector => document.querySelector(selector).click();
  let phase = 'panel';

  // Do not depend on the tab being navigable to report an API or layout error.
  // No page URLs, titles, cookies or browser profile data are sent.
  async function report(value, final = false) {
    try {
      await fetch(endpoint + value, {
        mode:'no-cors', credentials:'omit', cache:'no-store', redirect:'error',
        signal:AbortSignal.timeout(2500),
      });
    } catch {
      if (final) await chrome.tabs.update((await active()).id, {url:endpoint + value});
    }
  }
  async function until(name, condition) {
    phase = name;
    await report('step-' + name);
    const end = Date.now() + (name === 'binding' ? 30000 : 15000);
    do {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < end);
    throw Error(name);
  }

  try {
    await report('step-panel');
    if (new URLSearchParams(location.search).get('layout') !== 'b') {
      return await report('fail-old-frame', true);
    }
    if (!globalThis.chrome?.tabs?.query || !chrome.storage?.session) {
      return await report('fail-api', true);
    }
    const persistent = new URLSearchParams(location.search).get('persist') === '1';
    const restart = persistent && config.platform === 'win32';
    const savedId = restart && (await chrome.storage.local.get('restartProbe')).restartProbe;
    if (savedId) {
      await until('restored-session', async () => {
        const state = await chrome.storage.session.get(windowId + ':restored');
        if (!state[windowId + ':restored']) return false;
        const all = await tabs();
        const saved = all.filter(tab => tab.sessionId === savedId);
        return saved.length === 2 && saved[0].title === 'restored-1' &&
          saved[1].title === 'restored-2' && saved[1].active &&
          all.filter(t => t.sessionId === 'porta:personal').length === 3 &&
          all.filter(t => t.sessionId === 'porta:work').length === 1 &&
          all.length === 6 &&
          document.querySelector('[data-section=private] .sessionRow.chosen .siteTitle')?.textContent === '保存テスト';
      });
      return await report('pass', true);
    }
    await until('binding', async () => {
      const state = await chrome.storage.session.get(null);
      return state[windowId + ':a'] && state[windowId + ':b'] &&
        state[windowId + ':shell'] && document.querySelector('#collapse:not([hidden])');
    });
    await until('saved-tabs', () =>
      [...document.querySelectorAll('.site.opened')].map(row => row.dataset.slot).sort().join(',') === 'a,b');
    await until('layout', () => innerWidth === 206);
    click('[data-slot="b"] .siteName');
    await until('work', async () => (await active())?.url === config.origin + '/b');
    const work = await active();
    await chrome.tabs.update(work.id, {url:config.origin + '/home.css'});
    await until('navigation', async () => (await active())?.url === config.origin + '/home.css');
    click('#collapse');
    await until('rail', async () => innerWidth === 60 && (await active())?.width >= work.width + 140);
    click('[data-slot="a"] .siteName');
    await until('personal', async () => (await active())?.url === config.origin + '/a');
    click('#collapse');
    await until('wide', async () => innerWidth === 206 && (await active())?.width === work.width);
    const before = await tabs();
    if (document.querySelector('#plus') || document.querySelectorAll('.addSession').length !== 3)
      throw Error('section-actions');
    click('#preferences');
    await until('modal', async () => {
      const box = document.querySelector('#settings').getBoundingClientRect();
      return innerWidth >= work.width && box.width > 206 &&
        Math.abs(box.x + box.width / 2 - innerWidth / 2) < 1 &&
        Math.abs(box.y + box.height / 2 - innerHeight / 2) < 1 &&
        (await active())?.width === work.width;
    });
    click('[data-settings=update]');
    await until('updates', () => !document.querySelector('#updatePane').hidden &&
      /^[0-9a-f]{12}$/.test(config.uiId) && document.querySelector('#buildInfo').textContent.includes(config.uiId));
    await report('step-ui-' + config.uiId);
    click('#settingsClose');
    await until('modal-closed', () => innerWidth === 206);
    document.querySelector('[data-section=work] .addSession')
      .dispatchEvent(new MouseEvent('click', {shiftKey:true, bubbles:true}));
    await until('independent', async () => {
      const current = await tabs();
      const added = current.find(t => !before.some(old => old.id === t.id));
      return before.length === 2 && current.length === 3 && added?.active &&
        added.url?.startsWith('data:text/html;charset=utf-8;base64,');
    });
    await until('section-work', () =>
      document.querySelector('[data-section=work] .sessionRow[data-slot=other].chosen'));
    phase = 'session-metadata';
    await checkSessions({tabs, active, until, click}, endpoint);
    if (restart) {
      await report('step-restart');
      // Close only the window under test in the disposable profile.
      await chrome.windows.remove(windowId);
      return;
    }
    await report('pass', true);
  } catch {
    await report('fail-' + phase + '-' + innerWidth, true);
  }
})();
