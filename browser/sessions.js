'use strict';

const PortaSessions = (() => {
  const temporary = /^porta:temporary:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  function sectionKey(windowId, key) {
    return windowId + ':section:' + key;
  }
  function group(tabs, windowId, state = {}) {
    const sessions = new Map();
    for (const tab of tabs) {
      if (tab.windowId !== windowId || !Number.isSafeInteger(tab.id) || tab.id <= 0) continue;
      const id = tab.sessionId;
      const slot = id === 'porta:personal' ? 'a' : id === 'porta:work' ? 'b' : undefined;
      const known = !!slot || temporary.test(id);
      // An ordinary tab has no verified session. Keep it individually addressable.
      const key = known ? id : tab.id;
      if (!sessions.has(key)) {
        const label = slot === 'a' ? '個人用' : slot === 'b' ? '仕事用' :
          known ? '一時セッション · ' + id.slice(-6) : '通常タブ';
        const selected = state[sectionKey(windowId, key)];
        const section = ['a', 'b', 'other'].includes(selected) ? selected : slot || 'other';
        sessions.set(key, {slot, section, label, tabId:key, known, tabs:[]});
      }
      sessions.get(key).tabs.push(tab);
    }
    return [...sessions.values()];
  }
  return {group, sectionKey};
})();
if (typeof module !== 'undefined') module.exports = PortaSessions;
