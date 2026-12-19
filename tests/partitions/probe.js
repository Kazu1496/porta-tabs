// This worker only reports synthetic markers and tab visibility to the fixture.
chrome.runtime.onMessage.addListener((command, sender, reply) => {
  (async () => {
    const url = new URL(sender.url);
    if (url.hostname !== 'localhost' || sender.frameId !== 0) throw Error();
    const { id, windowId } = sender.tab;
    const tabs = await chrome.tabs.query({ windowId });
    if (command === 'active') {
      reply({active: tabs.some(tab => tab.id === id && tab.active)});
      return;
    }
    const previous = (await chrome.storage.local.get('marker')).marker ?? null;
    if (command === 'write') await chrome.storage.local.set({ marker: 'shared' });
    const official = (await chrome.management.getAll()).filter(
      (x) => x.enabled && x.name.includes('1Password'),
    );
    const listed = tabs.filter((t) =>
      ['a', 'b', 'plain'].some((p) => t.url === url.origin + '/' + p),
    );
    reply({
      id,
      windowId,
      previous,
      ids: listed.map((t) => t.id).sort((a, b) => a - b),
      officialVersion: official.length === 1 ? official[0].version : null,
      official: official.length === 1 ? official[0].id : null,
    });
  })().catch(() => reply({ error: true }));
  return true;
});
