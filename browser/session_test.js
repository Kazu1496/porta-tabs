async function checkSessions({tabs, active, until, click}, endpoint) {
  const fresh = await active();
  const original = await tabs();
  const personal = original.find(t => t.sessionId === 'porta:personal');
  const work = original.find(t => t.sessionId === 'porta:work');
  if (!personal || !work || !fresh.sessionId?.startsWith('porta:temporary:')) {
    throw Error('Expected three verified sessions');
  }
  async function visit(tab, step) {
    await chrome.tabs.update(tab.id, {url:endpoint + 'cookie'});
    await until('cookie-' + step, async () => {
      const current = await chrome.tabs.get(tab.id);
      return current.status === 'complete' && current.title === 'probe-' + step;
    });
  }
  async function added(source, action) {
    const before = await tabs();
    await action();
    await until('added-tab', async () => {
      const current = await active();
      return current?.sessionId === source.sessionId && !before.some(t => t.id === current.id) &&
        (await tabs()).length === before.length + 1;
    });
    return active();
  }
  const channel = new BroadcastChannel('frame-test-' + fresh.windowId);
  let serial = 0;
  function checkBar(expected, add = false) {
    const ticket = ++serial;
    return new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 600);
      channel.onmessage = ({data}) => {
        if (data.serial !== ticket) return;
        clearTimeout(timeout);
        resolve(data.match ? data.ids : null);
      };
      channel.postMessage({serial:ticket, expected, add});
    });
  }
  async function visible(tab) {
    const expected = (await tabs()).filter(t => t.sessionId === tab.sessionId).map(t => t.id);
    const slot = tab.sessionId === personal.sessionId ? 'a' : tab.sessionId === work.sessionId ? 'b' : 'other';
    await until('session-bar', async () => {
      const actual = await checkBar(tab.id);
      return actual && actual.join(',') === expected.join(',') &&
        Number(document.querySelector('.sessionRow.chosen[data-slot=' + slot + '] .tabCount')?.textContent) === expected.length &&
        document.querySelectorAll('.sessionRow').length === 3 &&
        !document.querySelector('#tabs [data-tab-id], #tabs .addTab');
    });
  }
  async function add(tab) {
    await chrome.tabs.update(tab.id, {active:true});
    await visible(tab);
    const child = await added(tab, () => checkBar(tab.id, true));
    await visible(child);
    return child;
  }
  await visit(personal, 1);
  await visit(work, 2);
  await visit(fresh, 3);
  if ((await active()).sessionId !== fresh.sessionId) {
    throw Error('Expected the temporary session to stay active');
  }
  const sibling = await add(personal);
  click('[data-slot="b"] .siteName');
  await visible(work);
  click('[data-slot="a"] .siteName');
  await visible(sibling);
  await visit(sibling, 4);
  // Move the whole session while its cookie is live. Its two tabs must
  // keep their identities even though work and personal now share a section.
  click('.sessionRow[data-slot=a] .organizeAction');
  await until('move-picker', () => document.querySelector('#moveTab[open]') && innerWidth > 206);
  const destination = document.querySelector('[data-section=work] .fold h3').textContent;
  [...document.querySelectorAll('#destinations button')].find(button => button.textContent === destination).click();
  await until('section-preserved', () => innerWidth === 206 &&
    document.querySelector('[data-section=work] .sessionRow.chosen[data-slot=a] .tabCount')?.textContent === '2');
  await visible(sibling);
  await visit(personal, 5);
  await visit(work, 6);
  const keyboard = globalThis.portaUseTabButton ? await add(sibling) :
    await added(sibling, () => chrome.tabs.update(sibling.id, {url:endpoint + 'ctrl-t'}));
  await visit(keyboard, 7);
  await chrome.tabs.remove(personal.id);
  const remaining = await add(keyboard);
  await visit(remaining, 8);
  await visit(sibling, 9);
  const child = await add(fresh);
  await visit(child, 10);
  await visit(fresh, 11);
  await chrome.tabs.remove([fresh.id, child.id]);
  const persistent = new URLSearchParams(location.search).get('persist') === '1';
  click('[data-section=private] .addSession');
  await until('replacement', async () => {
    const tab = await active();
    return tab?.sessionId?.startsWith(persistent ? 'porta:saved:' : 'porta:temporary:') &&
      tab.sessionId !== fresh.sessionId;
  });
  await until('section-private', () =>
    document.querySelector('[data-section=private] .sessionRow[data-slot=other].chosen'));
  await visit(await active(), 12);
  await visit(work, 13);
  if (persistent && config.platform === 'win32') {
    const first = await active();
    const url = endpoint.replace('localhost:', '127.0.0.1:') + 'saved-';
    await chrome.tabs.update(first.id, {url:url + '1'});
    await until('saved-cookie', async () => (await chrome.tabs.get(first.id)).title === 'created-1');
    const second = await add(first);
    await chrome.tabs.update(second.id, {url:url + '2'});
    await until('shared-cookie', async () => (await chrome.tabs.get(second.id)).title === 'created-2');
    await chrome.storage.local.set({['sessionName:' + first.sessionId]:'保存テスト'});
    await until('saved-snapshot', async () => {
      const rows = (await chrome.storage.local.get('portaWorkspaceV1')).portaWorkspaceV1;
      const saved = rows?.filter(t => t.id === first.sessionId);
      return saved?.length === 2 && saved[0].url === url + '1' && saved[1].url === url + '2' && saved[1].active;
    });
    await chrome.storage.local.set({restartProbe:first.sessionId});
  }
  channel.close();
}
