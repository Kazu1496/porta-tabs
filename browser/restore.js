'use strict';

// Only the startup window owns the snapshot. The two native home tabs must
// complete the cookie probe before the sidebar can restore any destination.
const PortaRestore = (() => {
  const key = 'portaWorkspaceV1';
  const homes = new Map([['porta:personal','a'], ['porta:work','b']]);
  const saved = typeof module !== 'undefined' ? require('./sessions').saved : PortaSessions.saved;
  const known = id => typeof id === 'string' && (homes.has(id) || saved.test(id));
  const sensitive = /^(access_token|refresh_token|id_token|token|code|password|samlresponse|assertion)$/i;

  function destination(text, origin) {
    if (typeof text !== 'string' || text.length > 8192 || !/^https?:\/\//i.test(text)) return '';
    try {
      const url = new URL(text);
      if (url.username || url.password || url.origin === origin) return '';
      // URLSearchParams also decodes percent-encoded key names. Fragments
      // can contain both an OAuth response and a client-side route query.
      for (const part of [url.search, ...url.hash.slice(1).split('?')]) {
        for (const name of new URLSearchParams(part).keys()) if (sensitive.test(name)) return '';
      }
      return url.href;
    } catch { return ''; }
  }

  function snapshot(tabs, windowId, origin, lastActive, loading = new Map()) {
    const rows = [];
    for (const tab of tabs) {
      if (tab.windowId !== windowId || !known(tab.sessionId)) continue;
      const pending = loading.get(tab.id);
      const url = pending && pending.id === tab.sessionId && tab.url === pending.start
        ? pending.url : destination(tab.url, origin);
      rows.push({id:tab.sessionId, url, active:!!tab.active,
        selected:!!tab.active || lastActive.get(tab.sessionId) === tab.id});
    }
    return rows;
  }

  function connect({api, windowId, origin, lastActive, current, create, reload, explain,
                    started, progress, complete, startupDeadline}) {
    const {storage, tabs} = api;
    const marker = windowId + ':restored';
    const loading = new Map();
    let stall, waitingForPage, pageTimeout, barTarget, finishBar;
    let phase = 'waiting', queued = false, previous, warned = false;
    // The final onRemoved burst is window teardown, not a request to forget
    // every tab. A view may still receive a partial or empty tabs.query then.
    tabs.onRemoved.addListener((id, info) => {
      if (info.windowId === windowId && info.isWindowClosing) {
        phase = 'closed';
        waitingForPage = undefined;
        clearTimeout(stall);
        clearTimeout(pageTimeout);
        finishBar?.();
      } else if (id === waitingForPage) reveal();
      loading.delete(id);
    });
    tabs.onUpdated.addListener((id, change, tab) => {
      if (change.url && change.url !== loading.get(id)?.start) loading.delete(id);
      if (id === waitingForPage && change.status === 'complete' && !tab?.pendingUrl) reveal();
    });
    function reveal() {
      waitingForPage = undefined;
      clearTimeout(pageTimeout);
      const remaining = startupDeadline - Date.now();
      const target = barTarget;
      barTarget = undefined;
      if (!target || remaining <= 0) return complete?.();
      // The bar can load or reload after the panel. Only a reply to this
      // window's final selection may release the startup dialog.
      const channel = new BroadcastChannel('restore-' + windowId);
      let ticket;
      finishBar = () => {
        clearTimeout(timeout);
        channel.close();
        finishBar = undefined;
        if (phase === 'live') complete?.();
      };
      const timeout = setTimeout(finishBar, remaining);
      channel.onmessage = ({data}) => {
        if (data?.attached) {
          ticket = data.attached;
          channel.postMessage({...target, ticket});
        } else if (ticket && data === ticket) finishBar?.();
      };
      channel.postMessage('identify');
    }
    function fail() {
      if (phase !== 'restoring' && phase !== 'waiting') return;
      phase = 'failed';
      clearTimeout(stall);
      reveal();
      explain('タブの復元を中断しました', '前回の保存内容を保護しました。Porta を終了し、もう一度開いてください。', startupDeadline > 0);
    }
    function watchProgress(delay = 15000) {
      clearTimeout(stall);
      stall = setTimeout(fail, delay);
    }
    function save() {
      if (phase !== 'live' || queued) return;
      queued = true;
      queueMicrotask(async () => {
        queued = false;
        if (phase !== 'live') return;
        const view = current();
        if (!view.some(tab => tab.windowId === windowId)) return;
        const rows = snapshot(view, windowId, origin, lastActive, loading);
        const serialized = JSON.stringify(rows);
        if (serialized === previous) return;
        previous = serialized;
        try {
          await storage.local.set({[key]:rows});
        } catch {
          if (previous === serialized) previous = undefined;
          if (phase === 'live' && !warned) {
            warned = true;
            explain('タブを保存できませんでした', '保存領域を確認してください。前回保存した内容は残っています。');
          }
        }
      });
    }

    async function verified(id, session, start) {
      // The native acknowledgement can precede the first data: commit.
      // Never navigate a tab that changed window or has a different owner.
      for (let attempt = 0; attempt < 80; ++attempt) {
        const tab = await tabs.get(id);
        if (phase !== 'restoring' || tab.id !== id || tab.windowId !== windowId) break;
        if (tab.sessionId === session && (start ? tab.url === start :
            tab.url?.startsWith('data:text/html;charset=utf-8;base64,'))) return tab;
        if (start || (tab.sessionId && tab.sessionId !== 'porta:other' && tab.sessionId !== session) ||
            (tab.url && tab.url !== 'about:blank' && !tab.url.startsWith('data:'))) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw Error('Session changed');
    }

    async function start(bound) {
      const {[key]:rows = []} = await storage.local.get(key);
      if (phase !== 'restoring') return;
      if (!Array.isArray(rows) || rows.some(row => !known(row?.id) || typeof row.url !== 'string' ||
          typeof row.active !== 'boolean' || typeof row.selected !== 'boolean')) throw Error('Invalid workspace');
      watchProgress();
      if (rows.length) progress?.(0, rows.length);
      const unused = new Map(homes);
      const ids = [], selected = new Map();
      let active;
      for (const row of rows) {
        if (phase !== 'restoring') return;
        const slot = unused.get(row.id);
        unused.delete(row.id);
        const id = slot ? bound[slot] : await create(row.id.replace(/^porta:(saved:)?/, ''));
        const tab = await verified(id, row.id, slot ? origin + '/' + slot : null);
        if (ids.includes(id)) throw Error('Unexpected restored tab');
        ids.push(id);
        if (row.selected) selected.set(row.id, id);
        if (row.active) active = id;
        const url = destination(row.url, origin);
        if (url) {
          loading.set(id, {id:row.id, url, start:tab.url});
          await tabs.update(id, {url});
        }
        if (phase !== 'restoring') return;
        watchProgress();
        progress?.(ids.length, rows.length);
      }
      if (phase !== 'restoring') return;
      if (ids.length) await tabs.move(ids, {index:0});
      if (phase !== 'restoring') return;
      if (active) await tabs.update(active, {active:true});
      if (phase !== 'restoring') return;
      for (const [session, id] of selected) lastActive.set(session, id);
      await reload();
      if (phase !== 'restoring') return;
      // A late initial snapshot can arrive between tabs.update and the
      // first navigation commit. Do not overwrite a missing restored tab.
      const view = current().filter(t => t.windowId === windowId);
      const selectedTab = view.find(t => t.active);
      if (ids.some((id, index) => view[index]?.id !== id || view[index].sessionId !== rows[index].id) ||
          (active && selectedTab?.id !== active)) throw Error('Unexpected restored workspace');
      await storage.session.set({[marker]:true});
      if (phase !== 'restoring') return;
      clearTimeout(stall);
      phase = 'live';
      save();
      if (startupDeadline && rows.length && selectedTab) {
        const ids = view.filter(t => t.sessionId === selectedTab.sessionId).map(t => t.id);
        barTarget = {active:selectedTab.id, ids};
      }
      if (rows.length && (selectedTab?.status === 'loading' || selectedTab?.pendingUrl)) {
        waitingForPage = selectedTab.id;
        pageTimeout = setTimeout(reveal, 2000);
      } else reveal();
    }

    function observe(bound, state) {
      if (phase === 'live') return save();
      if (phase !== 'waiting') return;
      if (state[marker]) {
        phase = 'live';
        return;
      }
      // Earlier frames also send persist=1 in windows receiving a moved home.
      if (!startupDeadline && Object.keys(state).some(key => /^\d+:restored$/.test(key) && state[key])) {
        phase = 'other';
        return;
      }
      if (!stall && (startupDeadline || current().some(t => t.windowId === windowId && homes.has(t.sessionId) &&
          [t.url,t.pendingUrl].includes(origin + '/' + homes.get(t.sessionId))))) {
        const remaining = startupDeadline ? startupDeadline - Date.now() : 15000;
        if (remaining <= 0) return fail();
        watchProgress(remaining);
        started?.();
      }
      if (!bound.a || !bound.b) return;
      for (const [session, slot] of homes) {
        const tab = current().find(t => t.id === bound[slot] && t.windowId === windowId);
        if (tab?.sessionId === session) continue;
        if (tab?.url === origin + '/' + slot) fail();
        return;
      }
      phase = 'restoring';
      void start(bound).catch(fail);
    }
    return {observe, save, busy:() => phase === 'restoring'};
  }
  return {connect, destination, snapshot};
})();
if (typeof module !== 'undefined') module.exports = PortaRestore;
