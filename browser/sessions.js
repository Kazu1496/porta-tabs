'use strict';

const PortaSessions = (() => {
  const temporary = /^porta:temporary:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const saved = /^porta:saved:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  function group(tabs, windowId) {
    const sessions = new Map();
    for (const tab of tabs) {
      if (tab.windowId !== windowId || !Number.isSafeInteger(tab.id) || tab.id <= 0) continue;
      const id = tab.sessionId;
      const slot = id === 'porta:personal' ? 'a' : id === 'porta:work' ? 'b' : undefined;
      const persistent = saved.test(id);
      const known = !!slot || persistent || temporary.test(id);
      const key = known ? id : tab.id;
      if (!sessions.has(key)) {
        const label = slot === 'a' ? '個人用' : slot === 'b' ? '仕事用' :
          persistent ? '保存セッション · ' + id.slice(-6) : known ? '一時セッション · ' + id.slice(-6) : '通常タブ';
        sessions.set(key, {slot, label, tabId:key, known, persistent, tabs:[]});
      }
      sessions.get(key).tabs.push(tab);
    }
    return [...sessions.values()];
  }
  // Page titles are untrusted display text. Never store one automatically
  // or use it to select a partition, identify a tab, or bind a home page.
  function pageName(tab, fallback) {
    const title = tab?.title?.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim();
    if (!title || title === tab.url || /^(?:about:blank|data:|blob:|https?:\/\/|chrome(?:-extension)?:)/i.test(title))
      return fallback;
    return title.slice(0, 512).replace(/[\ud800-\udbff]$/, '') || fallback;
  }
  function representative(tabs, lastId) {
    return tabs.find(tab => tab.active) || tabs.find(tab => tab.id === lastId) ||
      tabs.reduce((a,b) => (b.lastAccessed || 0) > (a.lastAccessed || 0) ? b : a);
  }

  // A page can hint at unread activity in its own title. Only a positive
  // leading counter qualifies. Never use the text to identify a session.
  function unreadCount(title) {
    if (typeof title !== 'string') return 0;
    const match = title.slice(0, 32).normalize('NFKC').trimStart()
      .match(/^(?:\((\d{1,6})\+?\)|\[(\d{1,6})\+?\]|【(\d{1,6})\+?】)/);
    return match ? Number(match[1] || match[2] || match[3]) : 0;
  }

  function alerts() {
    // Runtime tab ID -> the last counter and two independent unread signals.
    // Nothing is persisted or shared with other windows.
    const states = new Map();
    function update(tab, {native = false, read = false, navigated = false, freshTitle = false} = {}) {
      if (!/^https?:\/\//i.test(tab.url)) {
        states.delete(tab.id);
        return;
      }
      if (navigated || states.get(tab.id)?.session !== tab.sessionId) states.delete(tab.id);
      const state = states.get(tab.id) || {session:tab.sessionId, count:0};
      const count = navigated && !freshTitle ? 0 : unreadCount(tab.title);
      state.title = !read && count > 0 && (state.title || count > state.count);
      state.native = !read && (native || !!state.native);
      state.count = count;
      states.set(tab.id, state);
    }
    function first(row) {
      return row.tabs.find(tab => {
        const state = states.get(tab.id);
        return state && state.session === tab.sessionId && (state.title || state.native);
      });
    }
    function sync(membership, focused) {
      for (const id of states.keys()) if (!membership.has(id)) states.delete(id);
      for (const row of new Set(membership.values()))
        for (const tab of row.tabs) update(tab, {read:focused && tab.active});
    }
    return {first, update, sync, remove:id => states.delete(id)};
  }

  function alertTarget(event, origin) {
    // Embedder messages have no renderer source. Reject web postMessage,
    // other extensions and synthetic DOM events, even with a valid tab ID.
    if (!event.isTrusted || event.source !== null || event.origin !== origin ||
        typeof event.data !== 'string') return;
    const match = /^porta-alert:([1-9]\d{0,9})$/.exec(event.data);
    if (match) return Number(match[1]);
  }

  const prefix = 'sessionName:';
  function areaFor(id) {
    if (id === 'porta:personal' || id === 'porta:work' || saved.test(id)) return 'local';
    if (typeof id === 'string' && temporary.test(id)) return 'session';
  }
  function validName(text) {
    return typeof text === 'string' && text.trim().length > 0 && text.length <= 64 &&
      !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text);
  }
  function names(storage, changed) {
    // Cache one key per session. Notification and initial-read order can
    // differ in two views. An old read may never override a rename or reset.
    const cache = new Map();
    function set(id, value) {
      const name = validName(value) ? value.trim() : '';
      const before = cache.get(id);
      cache.set(id, name);
      if ((before || '') !== name) changed(id);
    }
    storage.onChanged.addListener((changes, area) => {
      for (const [key, change] of Object.entries(changes)) {
        if (!key.startsWith(prefix)) continue;
        const id = key.slice(prefix.length);
        if (areaFor(id) === area && cache.has(id)) set(id, change.newValue);
      }
    });
    // Read both areas in parallel on a membership snapshot. Selecting a
    // previously inactive session must not trigger another storage read.
    async function prime(rows) {
      const ids = new Set(rows.filter(row => row.known).map(row => row.tabId));
      for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
      await Promise.all(['local','session'].map(async area => {
        const keys = [...ids].filter(id => areaFor(id) === area && !cache.has(id));
        if (!keys.length) return;
        for (const id of keys) cache.set(id, undefined);
        try {
          const data = await storage[area].get(keys.map(id => prefix + id));
          for (const id of keys) {
            if (!cache.has(id) || cache.get(id) !== undefined) continue;
            const value = data[prefix + id];
            cache.set(id, validName(value) ? value.trim() : '');
          }
        } catch {
          for (const id of keys) if (cache.get(id) === undefined) cache.delete(id);
        }
      }));
    }
    const get = id => cache.get(id) || '';
    async function save(id, value) {
      const area = areaFor(id);
      if (!area) throw Error('セッションを確認できません。');
      const key = prefix + id;
      if (value === null) await storage[area].remove(key);
      else {
        const name = typeof value === 'string' ? value.trim() : '';
        if (!validName(name)) throw Error('名前を1〜64文字で入力してください。');
        await storage[area].set({[key]:name});
      }
    }
    return {get, save, prime};
  }

  // Both views use the same window-scoped event rules. A view providing
  // membershipChanged also publishes its tab ID -> session map on replace.
  // Only Chromium can supply ownership. Never infer it from a URL.
  function watch(api, windowId, view) {
    let byId = new Map(), order = [], active, pending = null, dirty = false, joining;
    const changes = new Map();
    function apply(id, fields) {
      const current = byId.get(id);
      if (!current) return;
      Object.assign(current, fields);
      view.update(current, fields);
    }
    function reload() {
      joining = undefined;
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
    function activate(next) {
      if (next === active) return;
      const previous = active;
      if (previous) previous.active = false;
      active = next;
      next.active = true;
      view.activate(next, previous);
    }
    api.onActivated.addListener(info => {
      if (info.windowId !== windowId) return;
      if (joining && joining.id === info.tabId) {
        joining.activated = true;
        return;
      }
      const next = byId.get(info.tabId);
      if (!next || pending || joining) return invalidate();
      activate(next);
    });
    api.onUpdated.addListener((id, change, tab) => {
      if (tab.windowId !== windowId) return;
      const cached = byId.get(id);
      // A navigation may affect the startup binding or replace a document.
      // Metadata alone never grants access to another session.
      const incoming = joining && joining.id === id;
      if ((!cached && !pending && !incoming) ||
          (cached && tab.sessionId !== undefined && tab.sessionId !== cached.sessionId) ||
          ('url' in change && !incoming && (!cached?.sessionId || cached.sessionId === 'porta:other')))
        return invalidate();
      if (incoming && tab.sessionId !== undefined) {
        if (joining.sessionId !== undefined && joining.sessionId !== tab.sessionId) return invalidate();
        joining.sessionId = tab.sessionId;
      }
      const keys = ['title','status','favIconUrl','url'].filter(k => k in change);
      if (!keys.length) return;
      const fields = changes.get(id) || {};
      for (const key of keys) fields[key] = change[key];
      if (incoming) Object.assign(joining.fields, fields);
      else if (pending) changes.set(id, fields);
      else apply(id, fields);
    });
    // onMoved changes order only. Never infer a move for a tear-off, a
    // replacement, or a snapshot that may already include this event.
    api.onMoved.addListener((id, {windowId:owner, fromIndex, toIndex}) => {
      if (owner !== windowId) return;
      if (pending || joining || !view.move || !Number.isInteger(fromIndex) || !Number.isInteger(toIndex) ||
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
    for (const event of ['onDetached','onAttached']) {
      api[event].addListener((id, info) => {
        if ((info.windowId ?? info.oldWindowId ?? info.newWindowId) === windowId)
          return invalidate();
      });
    }
    // The window snapshot and the session rows reference the same tab
    // objects. Only splice an existing, verified session. Its first or last
    // member, a tear-off, or overlapping structural events need a snapshot.
    function reindex(start) {
      for (let i = start; i < order.length; i++) order[i].index = i;
    }
    api.onCreated.addListener(async event => {
      const {id, index} = event;
      if (event.windowId !== windowId) return;
      if (pending || joining || !view.membershipChanged || !Number.isSafeInteger(id) || id <= 0 ||
          byId.has(id) || !Number.isInteger(index) || index < 0 || index > order.length)
        return invalidate();
      // onCreated can precede navigation and omit the native partition.
      // Read the single live tab, coalescing activation and title events.
      const request = joining = {id, fields:{}, sessionId:event.sessionId};
      let tab;
      try {
        tab = await api.get(id);
      } catch {
        if (joining === request) return invalidate();
        return;
      }
      if (joining !== request) return;
      joining = undefined;
      if (!tab || tab.id !== id || tab.windowId !== windowId || tab.index !== index ||
          (request.sessionId !== undefined && tab.sessionId !== request.sessionId) ||
          typeof tab.active !== 'boolean') return invalidate();
      const sibling = active && active.sessionId === tab.sessionId
        ? active : order.find(other => other.sessionId === tab.sessionId);
      const session = sibling && view.membership.get(sibling.id);
      if (!session?.known || session.tabId !== tab.sessionId) return invalidate();
      const select = tab.active || request.activated;
      Object.assign(tab, request.fields, {active:false});
      order.splice(index, 0, tab);
      reindex(index + 1);
      byId.set(id, tab);
      view.membership.set(id, session);
      const before = session.tabs.findIndex(other => other.index > index);
      session.tabs.splice(before < 0 ? session.tabs.length : before, 0, tab);
      view.membershipChanged(session, tab, true);
      if (select) activate(tab);
    });
    api.onRemoved.addListener((id, info) => {
      if (info.windowId !== windowId) return;
      const tab = byId.get(id);
      const session = view.membership?.get(id);
      const at = session?.tabs.indexOf(tab);
      if (pending || joining || info.isWindowClosing || !view.membershipChanged ||
          !session?.known || session.tabs.length < 2 || !tab || active === tab ||
          order[tab.index] !== tab || at < 0) return invalidate();
      order.splice(tab.index, 1);
      reindex(tab.index);
      byId.delete(id);
      view.membership.delete(id);
      session.tabs.splice(at, 1);
      view.membershipChanged(session, tab, false);
    });
    api.onReplaced.addListener((added, removed) => {
      if (pending || joining?.id === removed || byId.has(removed)) return invalidate();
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
  return {group, watch, alerts, alertTarget, unreadCount, focus, withTab, names, representative, pageName, saved};
})();
if (typeof module !== 'undefined') module.exports = PortaSessions;
