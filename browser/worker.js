// Only the two generated startup documents have the content script. Neither
// page scripts nor web sites have an externally_connectable messaging channel.
importScripts('config.js');
const slots = ['a', 'b'];
const key = (windowId, slot) => windowId + ':' + slot;
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !config.homeTitles });
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const tab = sender.tab;
  if (!tab || sender.frameId !== 0 || !slots.includes(message.from) ||
      sender.url !== config.origin + '/' + message.from) return;
  const myKey = key(tab.windowId, message.from);
  async function receive() {
    if (message.action === 'panel') {
      await chrome.sidePanel.open({windowId: tab.windowId});
      return true;
    }
    const state = await chrome.storage.session.get(null);
    if (message.action === 'bind') {
      if (state[myKey] && state[myKey] !== tab.id) return false;
      await chrome.storage.session.set({[myKey]: tab.id});
      return true;
    }
    if (message.action === 'status') {
      return state[key(tab.windowId, 'shell')] ? 'shell' : !!state[key(tab.windowId, 'panel')];
    }
    if (state[myKey] !== tab.id || !slots.includes(message.slot)) return false;
    if (message.action === 'select') {
      const target = state[key(tab.windowId, message.slot)];
      if (!target || (await chrome.tabs.get(target)).windowId !== tab.windowId) return false;
      await chrome.tabs.update(target, {active: true});
      return true;
    }
    return false;
  }
  receive().then(respond, () => respond(false));
  return true;
});

async function panelState(windowId, visible) {
  await chrome.storage.session.set({[key(windowId, 'panel')]: visible});
  for (const tab of await chrome.tabs.query({windowId})) {
    chrome.tabs.sendMessage(tab.id, {visible}).catch(() => {});
  }
}
chrome.sidePanel.onOpened.addListener(({windowId}) => panelState(windowId, true));
chrome.sidePanel.onClosed.addListener(({windowId}) => panelState(windowId, false));

// Runtime tab IDs are never persisted in the user's saved section layout.
if (config.homeTitles) {
  chrome.tabs.onRemoved.addListener(id => chrome.storage.session.remove('section:' + id));
}
