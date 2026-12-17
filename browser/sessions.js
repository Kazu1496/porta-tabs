'use strict';

const PortaSessions = (() => {
  const temporary = /^porta:temporary:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  function group(tabs, windowId) {
    const sessions = new Map();
    for (const tab of tabs) {
      if (tab.windowId !== windowId || !Number.isSafeInteger(tab.id) || tab.id <= 0) continue;
      const id = tab.sessionId;
      const slot = id === 'porta:personal' ? 'a' : id === 'porta:work' ? 'b' : undefined;
      const known = !!slot || temporary.test(id);
      const key = known ? id : tab.id;
      if (!sessions.has(key)) {
        const label = slot === 'a' ? '個人用' : slot === 'b' ? '仕事用' :
          known ? '一時セッション · ' + id.slice(-6) : '通常タブ';
        sessions.set(key, {slot, label, tabId:key, known, tabs:[]});
      }
      sessions.get(key).tabs.push(tab);
    }
    return [...sessions.values()];
  }
  // Both native views consume window-scoped events. Keep the browser's
  // ownership snapshot until a structural change, never infer it from a URL.
  function watch(api, windowId, view) {
    let byId = new Map(), order = [], active, pending = null, dirty = false;
    const changes = new Map();
    function apply(id, fields) {
      const current = byId.get(id);
      if (!current) return;
      Object.assign(current, fields);
      view.update(current, fields);
    }
    function reload() {
      dirty = true;
      if (pending) return pending;
      pending = new Promise(resolve => setTimeout(resolve, 0)).then(async () => {
        try {
          while (dirty) {
            dirty = false;
            changes.clear();
            const tabs = await api.query({windowId});
            if (dirty) continue;
            order = tabs;
            byId = new Map(tabs.map(tab => [tab.id, tab]));
            active = tabs.find(tab => tab.active);
            await view.replace(tabs);
            // Titles can change continuously. Merge updates that arrived while
            // the snapshot was in flight instead of starving the first paint.
            if (!dirty) for (const [id, fields] of changes) apply(id, fields);
          }
        } finally {
          changes.clear();
          pending = null;
        }
      });
      return pending;
    }
    function invalidate() {
      view.invalidate?.();
      return reload();
    }
    api.onActivated.addListener(info => {
      if (info.windowId !== windowId) return;
      const next = byId.get(info.tabId);
      if (!next || pending) return invalidate();
      const previous = active;
      if (previous) previous.active = false;
      active = next;
      next.active = true;
      view.activate(next, previous);
    });
    api.onUpdated.addListener((id, change, tab) => {
      if (tab.windowId !== windowId) return;
      const cached = byId.get(id);
      // A navigation may affect the startup binding or replace a document.
      // Metadata alone never grants access to another session.
      if ((!cached && !pending) ||
          (cached && tab.sessionId !== undefined && tab.sessionId !== cached.sessionId) ||
          ('url' in change && (!cached?.sessionId || cached.sessionId === 'porta:other')))
        return invalidate();
      const keys = ['title','status','favIconUrl','url'].filter(k => k in change);
      if (!keys.length) return;
      const fields = changes.get(id) || {};
      for (const key of keys) fields[key] = change[key];
      if (pending) changes.set(id, fields);
      else apply(id, fields);
    });
    // onMoved changes order only. Never infer a move for a tear-off, a
    // replacement, or a snapshot that may already include this event.
    api.onMoved.addListener((id, {windowId:owner, fromIndex, toIndex}) => {
      if (owner !== windowId) return;
      if (pending || !view.move || !Number.isInteger(fromIndex) || !Number.isInteger(toIndex) ||
          order[fromIndex]?.id !== id || !order[toIndex]) return invalidate();
      const first = Math.min(fromIndex, toIndex), last = Math.max(fromIndex, toIndex);
      for (let i = first; i <= last; i++) {
        if (order[i].index !== i || order[i].windowId !== windowId) return invalidate();
      }
      if (fromIndex === toIndex) return;
      const [tab] = order.splice(fromIndex, 1);
      order.splice(toIndex, 0, tab);
      for (let i = first; i <= last; i++) order[i].index = i;
      view.move(tab);
    });
    for (const event of ['onRemoved','onDetached','onAttached']) {
      api[event].addListener((id, info) => {
        if ((info.windowId ?? info.oldWindowId ?? info.newWindowId) === windowId)
          return invalidate();
      });
    }
    api.onCreated.addListener(tab => {
      if (tab.windowId === windowId) return invalidate();
    });
    api.onReplaced.addListener((added, removed) => {
      if (pending || byId.has(removed)) return invalidate();
    });
    return reload;
  }
  // A tab ID is stable across moves. Check its current owner in Chromium,
  // without serializing every other page's URL, title and favicon on a click.
  async function withTab(api, windowId, session, id, stillSelected, action) {
    const target = await api.get(id);
    if (target.windowId !== windowId || target.id !== id ||
        target.sessionId !== session || !stillSelected()) return;
    return action(target);
  }
  function focus(api, windowId, session, id, stillSelected) {
    return withTab(api, windowId, session, id, stillSelected, target => {
      if (!target.active) return api.update(id, {active:true});
    });
  }
  return {group, watch, focus, withTab};
})();
if (typeof module !== 'undefined') module.exports = PortaSessions;
