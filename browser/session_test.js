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
  const add = tab => added(tab, async () => {
    const selector = '.session:has([data-tab-id="' + tab.id + '"]) .addTab';
    await until('session-lookup', () => document.querySelector(selector));
    click(selector);
  });
  await visit(personal, 1);
  await visit(work, 2);
  await visit(fresh, 3);
  if ((await active()).sessionId !== fresh.sessionId) {
    throw Error('Expected the temporary session to stay active');
  }
  const sibling = await add(personal);
  await visit(sibling, 4);
  await visit(personal, 5);
  await visit(work, 6);
  const keyboard = await added(sibling, () => chrome.tabs.update(sibling.id, {url:endpoint + 'ctrl-t'}));
  await visit(keyboard, 7);
  await chrome.tabs.remove(personal.id);
  const remaining = await add(keyboard);
  await visit(remaining, 8);
  await visit(sibling, 9);
  const child = await add(fresh);
  await visit(child, 10);
  await visit(fresh, 11);
  await chrome.tabs.remove([fresh.id, child.id]);
  click('#plus');
  await until('replacement', async () => {
    const tab = await active();
    return tab?.sessionId?.startsWith('porta:temporary:') && tab.sessionId !== fresh.sessionId;
  });
  await visit(await active(), 12);
  await visit(work, 13);
}
