// Only installed in disposable test profiles. The Python driver calls
// runNativeFrame. The stock browser fixture exercises the same layout steps.
async function sendFrameEvent(endpoint, value) {
  // no-cors + redirect:error is rejected before a request reaches localhost.
  const response = await fetch(endpoint + value, {
    mode:'cors', credentials:'omit', cache:'no-store', redirect:'error',
    referrerPolicy:'no-referrer', signal:AbortSignal.timeout(2500),
  });
  if (!response.ok) throw Error('Frame callback rejected');
}

async function checkFrameLayout({active, click, until}) {
  const selected = slot => document.querySelector('.sessionRow.chosen[data-slot="' + slot + '"]');
  const signalled = hash => location.hash === hash && !document.querySelector('dialog[open]') &&
    document.documentElement.classList.contains('compact') === (hash === '#rail');
  const layout = (hash, width) => signalled(hash) && innerWidth === width;
  await until('layout', () => layout('#wide', 206));
  click('[data-slot="b"] .siteName');
  let work;
  await until('work', async () => {
    const tab = await active();
    if (!selected('b') || tab?.url !== config.origin + '/b' || !(tab.width > 0) ||
        !layout('#wide', 206)) return false;
    work = tab;
    return true;
  });
  await chrome.tabs.update(work.id, {url:config.origin + '/home.css'});
  await until('navigation', async () => {
    const tab = await active();
    return tab?.id === work.id && tab.url === config.origin + '/home.css' && tab.status === 'complete' &&
      selected('b') && layout('#wide', 206) && tab.width === work.width;
  });
  click('#collapse');
  await until('rail-signal', () => signalled('#rail'));
  await until('rail-panel', () => layout('#rail', 60));
  await until('rail-content', async () => {
    const tab = await active();
    return layout('#rail', 60) && selected('b') && tab?.id === work.id &&
      tab.width >= work.width + 140;
  });
  click('[data-slot="a"] .siteName');
  // The active tab can change before the sidebar and its content bounds.
  // Do not request the next resize in the middle of that transition.
  await until('personal', async () => {
    const tab = await active();
    return selected('a') && tab?.url === config.origin + '/a' &&
      layout('#rail', 60) && tab.width >= work.width + 140;
  });
  click('#collapse');
  await until('wide-signal', () => signalled('#wide'));
  await until('wide-panel', () => layout('#wide', 206));
  await until('wide-content', async () => {
    const tab = await active();
    return layout('#wide', 206) && selected('a') && tab?.url === config.origin + '/a' &&
      tab.width === work.width;
  });
  return work;
}

async function runNativeFrame() {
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
      await sendFrameEvent(endpoint, value);
    } catch {
      if (final) await chrome.tabs.update((await active()).id, {url:endpoint + value});
      else if (value === 'step-restart') throw Error('Missing restart acknowledgement');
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
      return (!persistent || state[windowId + ':restored']) &&
        state[windowId + ':a'] && state[windowId + ':b'] &&
        state[windowId + ':shell'] && document.querySelector('#collapse:not([hidden])');
    });
    await until('saved-tabs', () =>
      [...document.querySelectorAll('.site.opened')].map(row => row.dataset.slot).sort().join(',') === 'a,b');
    const work = await checkFrameLayout({active, click, until});
    if (new URLSearchParams(location.search).get('resize') === '1') {
      const divider = document.querySelector('#sidebarDivider:not([hidden])');
      const key = value => divider.dispatchEvent(new KeyboardEvent('keydown', {key:value}));
      key('ArrowRight');
      await until('sidebar-resize', async () => location.hash === '#wide-216' &&
        innerWidth === 216 && (await active())?.width === work.width - 10);
      key('Enter');
      await until('sidebar-reset', async () => location.hash === '#wide' &&
        innerWidth === 206 && (await active())?.width === work.width);
    }
    phase = 'section-actions';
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
      phase = 'restart-notify';
      await report('step-restart');
      // Close only the window under test in the disposable profile.
      await chrome.windows.remove(windowId);
      return;
    }
    await report('pass', true);
  } catch {
    await report('fail-' + phase + '-' + innerWidth, true);
  }
}
