// Installed only by frame_test.py, never part of the user's extension.
(async () => {
  const windowId = Number(new URLSearchParams(location.search).get('window'));
  const tabs = () => chrome.tabs.query({windowId});
  const active = async () => (await tabs()).find(tab => tab.active);
  const click = selector => document.querySelector(selector).click();
  let phase = 'startup';
  async function until(name, condition) {
    phase = name;
    const end = Date.now() + 15000;
    do {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < end);
    throw Error(name);
  }
  async function report(value) {
    await chrome.tabs.update((await active()).id, {url:config.origin + '@result@' + value});
  }
  try {
    await until('binding', async () => {
      const state = await chrome.storage.session.get(null);
      return state[windowId + ':a'] && state[windowId + ':b'] && innerWidth === 252;
    });
    click('[data-slot="b"] .siteName');
    await until('work', async () => (await active()).url === config.origin + '/b');
    const work = await active();
    await chrome.tabs.update(work.id, {url:config.origin + '/home.css'});
    await until('navigation', async () => (await active()).url === config.origin + '/home.css');
    click('#collapse');
    await until('rail', async () => innerWidth === 74 && (await active()).width >= work.width + 170);
    click('[data-slot="a"] .siteName');
    await until('personal', async () => (await active()).url === config.origin + '/a');
    click('#collapse');
    await until('wide', async () => innerWidth === 252 && (await active()).width === work.width);
    click('#plus');
    await until('independent', async () => (await tabs()).length === 3 &&
      (await active()).url?.startsWith('data:text/html;charset=utf-8;base64,'));
    phase = 'session-metadata';
    await checkSessions({tabs, active, until, click}, config.origin + '@result@');
    await report('pass');
  } catch {
    await report(phase);
  }
})();
