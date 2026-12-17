'use strict';
(() => {
  const windowId = Number(new URLSearchParams(location.search).get('window'));
  if (!Number.isSafeInteger(windowId) || windowId < 1) return;
  if (new URLSearchParams(location.search).get('layout') === 'b')
    document.documentElement.classList.add('nativeBar');
  const row = document.querySelector('#row'), add = document.querySelector('#add');
  if (globalThis.navigator?.platform?.startsWith('Mac')) add.title = '新しいタブ（⌘T）';
  const prev = document.querySelector('#prev'), next = document.querySelector('#next');
  const query = () => chrome.tabs.query({windowId});
  function group(tabs) {
    return PortaSessions.group(tabs, windowId).find(s => s.tabs.some(t => t.active));
  }
  let sequence = 0, selected, dragging, ready = false, visible = [];
  const nodes = new Map();
  // Bound detached DOM retention even if many sessions have been visited.
  const inactive = new Map();
  let membership = new Map();
  function svg(path) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('viewBox','0 0 16 16');
    el.setAttribute('aria-hidden','true');
    const p = document.createElementNS(el.namespaceURI, 'path');
    p.setAttribute('d', path);
    el.append(p);
    return el;
  }
  function showIcon(target, tab) {
    const url = tab.url || '';
    const key = tab.status === 'loading' ? 'loading' : url;
    if (target.key === key && target.favicon === tab.favIconUrl) return;
    target.key = key;
    target.favicon = tab.favIconUrl;
    target.replaceChildren();
    if (key === 'loading') return;
    const globe = svg('M15 8A7 7 0 1 1 1 8a7 7 0 1 1 14 0M1 8h14M8 1Q2 8 8 15Q14 8 8 1');
    target.append(globe);
    const img = new Image(16,16);
    img.alt = '';
    img.draggable = false;
    // Read from the local favicon cache. Never load an arbitrary site URL here.
    const favicon = tab.favIconUrl;
    img.onload = () => {
      if (target.key === key && target.favicon === favicon)
        target.replaceChildren(img);
    };
    if (/^https?:/.test(url)) {
      img.src = chrome.runtime.getURL('_favicon/') + '?size=32&pageUrl=' + encodeURIComponent(url);
    } else if (url.startsWith('data:text/html')) img.src = 'porta.svg';
  }
  // Recheck the active window/session after an async event, before acting on an ID.
  async function act(id, action, destination) {
    const session = membership.get(id);
    if (action === 'open' && session?.known && session.tabId === selected) {
      return PortaSessions.focus(chrome.tabs, windowId, selected, id,
        () => selected === session.tabId && membership.get(id) === session);
    }
    const current = group(await query());
    if (!current || current.tabId !== selected) return;
    const tabs = current.tabs, i = tabs.findIndex(t => t.id === id);
    if (i < 0) return;
    if (action === 'open') {
      await chrome.tabs.update(id, {active:true});
    } else if (action === 'close') {
      const neighbor = tabs[i + 1] || tabs[i - 1];
      if (tabs[i].active && neighbor) await chrome.tabs.update(neighbor.id, {active:true});
      await chrome.tabs.remove(id);
    } else if (action === 'move') {
      const target = tabs.find(t => t.id === destination);
      if (target && target.id !== id && target.pinned === tabs[i].pinned)
        await chrome.tabs.move(id, {index:target.index});
    }
  }
  const run = (...args) => act(...args).catch(() => refresh());
  function create(id) {
    const wrap = document.createElement('div');
    wrap.className = 'tab';
    wrap.dataset.tabId = id;
    wrap.draggable = true;
    const open = document.createElement('button');
    open.className = 'open';
    open.setAttribute('role', 'tab');
    const icon = document.createElement('span'), label = document.createElement('span');
    icon.className = 'icon'; label.className = 'label';
    label.dir = 'auto';
    open.append(icon, label);
    const close = document.createElement('button');
    close.className = 'close';
    close.title = 'タブを閉じる';
    close.append(svg('M3.5 3.5l9 9m0-9-9 9'));
    wrap.append(open, close);
    open.onclick = () => run(id, 'open');
    close.onclick = () => run(id, 'close');
    wrap.onauxclick = event => {
      if (event.button === 1) { event.preventDefault(); run(id, 'close'); }
    };
    open.onkeydown = event => {
      const i = visible.findIndex(t => t.id === id);
      const index = {ArrowLeft:(i + visible.length - 1) % visible.length,
        ArrowRight:(i + 1) % visible.length, Home:0, End:visible.length - 1}[event.key];
      if (event.key === 'Delete') run(id, 'close');
      else if (visible[index]) {
        event.preventDefault();
        nodes.get(visible[index].id).open.focus();
        run(visible[index].id, 'open');
      }
    };
    wrap.ondragstart = e => {
      dragging = id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-porta-order', 'move');
    };
    wrap.ondragover = e => {
      if (!dragging || dragging === id) return;
      e.preventDefault();
      const after = visible.findIndex(t => t.id === dragging) < visible.findIndex(t => t.id === id);
      wrap.classList.add(after ? 'after' : 'before');
    };
    wrap.ondragleave = () => wrap.classList.remove('after','before');
    wrap.ondrop = e => {
      if (!dragging) return;
      e.preventDefault();
      run(dragging, 'move', id);
      finishDrag();
    };
    wrap.ondragend = finishDrag;
    return {wrap, open, icon, label, close};
  }
  function finishDrag() {
    dragging = null;
    for (const {wrap} of nodes.values()) wrap.classList.remove('before','after');
  }
  // All tabs use the same CSS minimum width regardless of their title.
  // Remember how many fit until the viewport changes, so swapping a short
  // session into the row doesn't force a synchronous layout on every click.
  let fits = 0;
  function arrows() {
    if (prev.hidden && visible.length <= fits) return;
    const overflow = visible.length > 1 && row.scrollWidth >
      row.clientWidth + (prev.hidden ? 0 : prev.offsetWidth + next.offsetWidth) + 1;
    prev.hidden = next.hidden = !overflow;
    if (!overflow) {
      fits = Math.max(fits, visible.length);
      return;
    }
    prev.disabled = row.scrollLeft <= 1;
    next.disabled = row.scrollLeft + row.clientWidth >= row.scrollWidth - 1;
  }
  function reveal() {
    const current = row.querySelector('.active');
    current?.scrollIntoView({block:'nearest', inline:'nearest'});
    arrows();
  }
  prev.onclick = () => row.scrollBy(-Math.max(105,row.clientWidth * .7), 0);
  next.onclick = () => row.scrollBy(Math.max(105,row.clientWidth * .7), 0);
  row.onscroll = arrows;
  row.onwheel = event => { if (!event.ctrlKey && event.deltaY) row.scrollLeft += event.deltaY; };
  window.addEventListener('resize', () => {
    fits = 0;
    arrows();
    if (!prev.hidden) reveal();
  });
  add.onclick = () => {
    const parent = visible.find(t => t.active);
    const session = membership.get(parent?.id);
    if (!session?.known || session.tabId !== selected) return;
    // The active tab can change within the same session during get().
    return PortaSessions.withTab(chrome.tabs, windowId, selected, parent.id,
      () => parent.active && selected === session.tabId && membership.get(parent.id) === session,
      target => {
        if (target.active) location.replace('#child-' + target.id + '-' + ++sequence);
      }).catch(() => refresh());
  };
  function renderTab(tab) {
    const item = nodes.get(tab.id);
    if (!item) return;
    const {wrap, open, icon, label, close} = item;
    const title = tab.title || (tab.url?.startsWith('http') ? tab.url : '新しいタブ');
    if (item.title !== title) {
      item.title = open.title = label.textContent = title;
      close.setAttribute('aria-label', title + ' を閉じる');
    }
    if (item.active !== tab.active) {
      item.active = tab.active;
      wrap.classList.toggle('active', tab.active);
      open.setAttribute('aria-selected', String(tab.active));
      open.tabIndex = tab.active ? 0 : -1;
    }
    wrap.classList.toggle('loading', tab.status === 'loading');
    showIcon(icon, tab);
  }
  function render(current) {
    const old = row.querySelector('.active')?.dataset.tabId;
    selected = current?.tabId;
    visible = current?.tabs || [];
    const keep = new Set(visible.map(t => t.id));
    for (const [id, item] of nodes) {
      if (keep.has(id)) continue;
      item.wrap.remove();
      nodes.delete(id);
      if (membership.has(id)) inactive.set(id, item);
    }
    for (const id of inactive.keys()) if (!membership.has(id)) inactive.delete(id);
    visible.forEach((tab, i) => {
      if (!nodes.has(tab.id)) {
        nodes.set(tab.id, inactive.get(tab.id) || create(tab.id));
        inactive.delete(tab.id);
      }
      const {wrap} = nodes.get(tab.id);
      renderTab(tab);
      if (row.children[i] !== wrap) row.insertBefore(wrap, row.children[i] || null);
    });
    while (inactive.size > 64) inactive.delete(inactive.keys().next().value);
    row.setAttribute('aria-label', (current?.label || 'セッション') + 'のタブ');
    add.disabled = !current?.known;
    arrows();
    if (!prev.hidden && old !== String(visible.find(t => t.active)?.id)) reveal();
    if (!ready && current) {
      ready = true;
      location.replace('#ready');
    }
  }
  const refresh = PortaSessions.watch(chrome.tabs, windowId, {
    replace(tabs) {
      const groups = PortaSessions.group(tabs, windowId);
      membership = new Map();
      for (const session of groups)
        for (const tab of session.tabs) membership.set(tab.id, session);
      render(membership.get(tabs.find(tab => tab.active)?.id));
    },
    update:renderTab,
    move(tab) {
      const session = membership.get(tab.id);
      if (!session) return;
      const tabs = session.tabs;
      const before = tabs.indexOf(tab);
      tabs.sort((a, b) => a.index - b.index);
      if (session.tabId !== selected || tabs[before] === tab) return;
      const after = tabs.indexOf(tab);
      const nextTab = tabs[after + 1];
      // Preserve keyboard focus on the active button while moving it.
      row.moveBefore(nodes.get(tab.id).wrap, nextTab ? nodes.get(nextTab.id).wrap : null);
      if (!prev.hidden) reveal();
    },
    activate(next, previous) {
      const session = membership.get(next.id);
      if (!session || session.tabId !== selected) return render(session);
      if (previous) renderTab(previous);
      renderTab(next);
      if (!prev.hidden) reveal();
    },
  });
  refresh();
})();
