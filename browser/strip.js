'use strict';
(() => {
  const root = document.documentElement;
  const newTabKey = globalThis.navigator?.platform?.startsWith('Mac') ? '⌘T' : 'Ctrl+T';
  const panel = root.classList.contains('panel');
  const native = !!globalThis.chrome?.runtime?.id;
  if (!panel && root.classList.contains('framed')) return;
  if (native && !panel && location.origin !== config.origin) return;
  const $ = (selector) => document.querySelector(selector);
  const slots = { b: ['仕事', '仕事用'], a: ['プライベート', '個人用'] };
  // Only the extension WebView created by BrowserView has a window parameter.
  // It is not a tab. getCurrent() could resolve a different focused window.
  const windowId = panel ? Number(new URLSearchParams(location.search).get('window')) : 0;
  const shell = native && panel && Number.isSafeInteger(windowId) && windowId > 0;
  // Only the updated native frame supplies a separate tab bar. Earlier
  // binaries must retain their vertical tabs until the incremental build.
  const bar = shell && new URLSearchParams(location.search).get('bar') === '1';
  const dense = bar && new URLSearchParams(location.search).get('layout') === 'b';
  const persistent = dense && new URLSearchParams(location.search).get('persist') === '1';
  let frame, restore;
  const lastActive = new Map();
  const sessionLines = new Map();
  const foldedAlerts = new Map();
  const alerts = bar && PortaSessions.alerts();
  let focused = true;
  const membership = new Map();
  let selection = 0;
  let reload, savedRead, stateRead, selectedRow, bound = {};
  let compact = false;
  let editor, layout, session, names;
  function setCompact(value) {
    compact = value;
    root.classList.toggle('compact', compact);
    const label = compact ? (bar ? 'セッション名を表示' : 'タブ名を表示') : 'アイコン表示に切り替え';
    $('#collapse').title = label;
    $('#collapse').setAttribute('aria-label', label);
    $('#showSearch').hidden = !compact;
    if (compact) {
      $('#quick').value = '';
      folded.clear();
    }
    draw();
    // Layout signals carry no URL, account details or partition ID.
    if (frame) frame.signal();
    else location.replace(compact ? '#rail' : '#wide');
  }
  const paths = {
    work:'M3 7h18v13H3zM8 7V4h8v3M3 12q9 4 18 0M12 13v2',
    person:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0',
    session:'M12 3 2 8l10 5 10-5L12 3ZM2 12l10 5 10-5M2 16l10 5 10-5',
    folder:'M3 6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM9 13h6m-3-3v6',
    more:'M5 12h.1M12 12h.1M19 12h.1',
    pencil:'M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1ZM14 6l4 4',
    collapse:'M3 4h18v16H3ZM10 4v16m6-11-3 3 3 3',
    back: 'M20 12H4m7-7-7 7 7 7', forward: 'M4 12h16m-7-7 7 7-7 7',
    reload: 'M20 10A8 8 0 1 0 20 15M20 4v6h-6', close: 'M6 6l12 12M6 18 18 6',
    list: 'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
    save: 'M5 4q0-1 1-1h12q1 0 1 1v17l-7-5-7 5Z', down: 'M6 9l6 6 6-6',
    plus: 'M5 12h14M12 5v14', search: 'M10.5 3a7.5 7.5 0 1 1-.01 0M16 16l5 5',
    panel: 'M3 4h18v16H3ZM10 4v16', shield: 'M12 2l9 4v5q0 7-9 11-9-4-9-11V6ZM8 12l3 3 5-6',
    passkey: 'M11 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM2 19v-1a6 6 0 0 1 10-4.5M18 13v7l-2 2-2-2 1-2-1-2 1-3a4 4 0 1 1 3 0Z',
  };
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', paths[name]);
    svg.append(path);
    return svg;
  }
  function element(tag, cls, text = '') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
  }
  function explain(title, message, startupError = false) {
    if (compact && !dense) setCompact(false);
    $('#heading').textContent = title;
    $('#message').textContent = message;
    $('#info').dataset.startupError = String(startupError);
    $('#info').showModal();
  }
  const from = root.dataset.slot;
  const send = (action, slot) => chrome.runtime.sendMessage({action, from, slot}).catch(() => false);
  let active = from;
  let sessions = null;
  let sequence = 0;
  let ids = {}, tabs = [], links = [];
  const folded = new Set();
  function setSelection(slot) {
    if (bar && slot === active) return;
    active = slot;
    $('#home').disabled = !slot;
    $('#newSite').disabled = !slot && !bar;
  }
  async function select(slot, url) {
    if (panel) {
      if (!slot) return explain('保存したサイト', '起動時の確認後に個人用か仕事用のタブを選んでください。');
      const id = ids[slot];
      if (id && tabs.some(t => t.id === id && (!url || t.active))) {
        try {
          await chrome.tabs.update(id, url ? {url} : {active:true});
          return;
        } catch {}
      }
    } else if (slot === from) {
      if (url) {
        if (native && !root.classList.contains('framed')) send('panel');
        $('#destination').value = url;
        $('#entry').requestSubmit();
      } else {
        root.classList.remove('menu');
        $('#drawer').setAttribute('aria-expanded', 'false');
        $('#destination').focus();
      }
      return;
    } else if (native && await send('select', slot)) return;
    if (shell) return explain('タブの切り替え', '保存タブは起動時の確認後に使えます。閉じた場合は Porta を再起動してください。');
    explain('タブの切り替え', '上部のタブ一覧で切り替えてください。閉じた保存タブは Porta の再起動で開きます。');
  }
  function actionButton(label, glyph, action) {
    const button = element('button', 'organizeAction');
    button.setAttribute('aria-label', label);
    button.title = label;
    button.append(icon(glyph));
    button.onclick = action;
    return button;
  }
  function sessionHeading(session, section) {
    const heading = element('div', 'sessionHeading');
    heading.append(element('strong', '', session.label));
    if (!shell) return heading;
    if (!compact) {
      heading.append(actionButton(session.label + 'のセクションを移動', 'more',
        () => editor.choose(session, section.id)));
      editor.draggable(heading, session);
    }
    if (session.known) {
      const source = session.tabs.find(t => t.active) || session.tabs[0];
      const add = element('button', 'addTab');
      add.title = session.label + 'にタブを追加';
      add.setAttribute('aria-label', add.title);
      add.append(icon('plus'));
      add.onclick = () => {
        if (!tabs.includes(source)) return;
        $('#quick').value = '';
        location.replace('#child-' + source.id + '-' + ++sequence);
      };
      heading.append(add);
    }
    return heading;
  }
  function currentTab(row) {
    return PortaSessions.representative(row.tabs, lastActive.get(row.tabId));
  }
  function displayName(row) {
    if (!row.known) return '通常 · ' + row.tabs[0].id;
    return names.get(row.tabId) || PortaSessions.pageName(currentTab(row), row.label);
  }
  function refreshName(row) {
    if (!row?.known) return;
    const label = displayName(row);
    if (row.caption === label) return;
    row.caption = label;
    if ($('#quick').value.trim()) return draw();
    const line = sessionLines.get(row.tabId);
    if (line) labelSession(line, row);
  }
  function showAlert(line, row) {
    const unread = !!alerts.first(row);
    if (line.classList.contains('unread') === unread) return;
    line.classList.toggle('unread', unread);
    const button = line.querySelector('.siteName');
    if (unread) button.setAttribute('aria-description', '新しい通知があります。通知のあるタブを開く');
    else button.removeAttribute('aria-description');
  }
  function refreshAlert(row) {
    if (!row) return;
    const line = sessionLines.get(row.tabId);
    if (line) showAlert(line, row);
    foldedAlerts.get(row.tabId)?.();
  }
  function observeAlerts() {
    let focusChanged = false;
    function focus(value) {
      focused = value;
      const activeTab = value && tabs.find(tab => tab.active);
      if (activeTab) {
        alerts.update(activeTab, {read:true});
        refreshAlert(membership.get(activeTab.id));
      }
    }
    chrome.windows.onFocusChanged.addListener(id => {
      focusChanged = true;
      focus(id === windowId);
    });
    chrome.windows.get(windowId).then(win => {
      if (!focusChanged) focus(win.focused);
    }).catch(() => {});
    window.addEventListener('message', event => {
      const id = PortaSessions.alertTarget(event, location.origin);
      const row = membership.get(id);
      const tab = row?.known && row.tabs.find(item => item.id === id);
      if (!tab) return;
      alerts.update(tab, {native:true, read:focused && tab.active});
      refreshAlert(row);
    });
  }
  function labelSession(line, row) {
    showAlert(line, row);
    const label = row.caption;
    const button = line.querySelector('.siteName');
    button.title = label + '（' + (row.known && row.label !== label ? row.label + '・' : '') + row.tabs.length + ' タブ）';
    button.setAttribute('aria-label', label);
    const title = line.querySelector('.siteTitle');
    if (title.textContent !== label) title.textContent = label;
    const edit = line.querySelector('.organizeAction');
    if (edit) {
      edit.title = label + (row.known ? 'の名前・セクションを変更' : 'のセクションを移動');
      edit.setAttribute('aria-label', edit.title);
    }
  }
  function sessionRow(row, container, section) {
    const current = row.tabs.find(t => t.active);
    const line = element('div', 'sessionRow site opened' + (current ? ' chosen' : ''));
    line.dataset.slot = row.slot || 'other';
    const button = element('button', 'siteName');
    if (current) button.setAttribute('aria-current', 'true');
    const mini = element('span', 'mini');
    mini.append(icon(row.slot === 'b' ? 'work' : row.slot === 'a' ? 'person' : 'session'));
    button.append(mini, element('span', 'siteTitle'),
      element('span', 'tabCount', String(row.tabs.length)));
    button.onclick = async () => {
      // Re-selecting the active session emits no activation event, but
      // still supersedes any earlier click awaiting a tab lookup.
      const ticket = ++selection;
      // A surviving row may outlive its original tab and its last selection.
      const id = (alerts.first(row) || currentTab(row)).id;
      const currentRequest = () => ticket === selection && membership.get(id) === row;
      if (row.known) {
        await PortaSessions.focus(chrome.tabs, windowId, row.tabId, id, currentRequest)
          .catch(() => { if (currentRequest()) return reload(); });
      } else {
        const list = PortaSessions.group(await chrome.tabs.query({windowId}), windowId);
        const next = list.find(s => s.tabId === row.tabId)?.tabs[0];
        if (next && !next.active && currentRequest()) await chrome.tabs.update(next.id, {active:true}).catch(() => reload());
      }
    };
    line.append(button);
    if (!compact && section) {
      line.append(actionButton('セッションの操作', 'more', () => editor.choose(row, section.id)));
      editor.draggable(line, row);
    }
    if (row.known) button.onkeydown = event => {
      if (event.key !== 'F2') return;
      event.preventDefault();
      editor.rename(row);
    };
    labelSession(line, row);
    sessionLines.set(row.tabId, line);
    container.append(line);
  }
  function group(title, rows, section) {
    const q = $('#quick').value.trim().toLowerCase();
    const items = bar ? rows : rows.flatMap(row => row.tabs ? row.tabs.map(tab => ({
      session:row, slot:row.slot, tabId:tab.id, label:tab.title || 'タブ', page:tab.url, active:tab.active,
      click:() => tabs.includes(tab) && chrome.tabs.update(tab.id, {active:true}),
      remove:shell ? () => tabs.includes(tab) && chrome.tabs.remove(tab.id) : undefined,
    })) : [row]);
    const matches = items.filter(row =>
      [title, row.session?.label, row.caption, row.label, row.url, row.page].join(' ').toLowerCase().includes(q));
    if (!matches.length && (!section || (compact && !dense) || q)) return;
    const key = section?.id || title;
    const container = element('div', 'tabGroup');
    const header = element('div', 'groupHeader');
    $('#tabs').append(container);
    container.append(header);
    if (section) {
      container.dataset.section = section.id;
      editor.dropTarget(container, section.id);
    }
    const toggle = element('button', 'fold');
    toggle.disabled = compact;
    toggle.append(icon('down'), element('h3', '', title), element('b', '', String(matches.length)));
    toggle.setAttribute('aria-expanded', String(!folded.has(key)));
    toggle.onclick = () => {
      if (folded.has(key)) folded.delete(key); else folded.add(key);
      draw();
    };
    toggle.title = title;
    header.append(toggle);
    if (section) header.append(actionButton(title + 'を編集', 'pencil', () => editor.edit(section)));
    if (section && frame && root.dataset.temporary === 'yes') {
      const add = actionButton(title + 'に新しいセッションを追加', 'plus', event => {
        if (restore?.busy()) return;
        $('#quick').value = '';
        folded.delete(section.id);
        frame.create(section.id, persistent && !event?.shiftKey ? 'fresh' : '');
      });
      if (persistent) add.title = title + 'に保存セッションを追加（Shift＋クリックで一時セッション）';
      add.classList.add('addSession');
      add.disabled = frame.busy();
      header.append(add);
    }
    if (folded.has(key)) {
      if (bar) {
        const refresh = () => {
          const unread = matches.some(row => alerts.first(row));
          toggle.classList.toggle('unread', unread);
          if (unread) toggle.setAttribute('aria-description', '新しい通知があります');
          else toggle.removeAttribute('aria-description');
        };
        for (const row of matches) foldedAlerts.set(row.tabId, refresh);
        refresh();
      }
      return;
    }
    let previous, parent = container;
    for (const item of matches) {
      if (bar && item.tabs) {
        sessionRow(item, container, section);
        continue;
      }
      if (item.session && previous !== item.session) {
        previous = item.session;
        parent = element('div', 'session');
        parent.setAttribute('role', 'group');
        parent.setAttribute('aria-label', previous.label);
        parent.append(sessionHeading(previous, section));
        container.append(parent);
      }
      const line = element('div', 'site' + (item.active ? ' chosen' : '') + (item.link ? '' : ' opened'));
      line.dataset.slot = item.slot || 'other';
      const button = element('button', 'siteName');
      if (item.session) line.dataset.tabId = item.tabId;
      button.title = item.session ? item.session.label + ' / ' + item.label : item.label;
      button.setAttribute('aria-label', item.label);
      if (item.active) button.setAttribute('aria-current', 'page');
      const mini = element('span', 'mini', Array.from(item.label)[0]);
      if (panel && item.page?.startsWith('https://')) {
        const img = new Image();
        img.alt = '';
        img.draggable = false;
        img.onload = () => mini.replaceChildren(img);
        img.src = chrome.runtime.getURL('_favicon/') + '?size=32&pageUrl=' + encodeURIComponent(item.page);
      }
      button.append(mini, element('span', 'siteTitle', item.label));
      button.onclick = item.click;
      line.append(button);
      if (section && !compact && !item.session) {
        line.append(actionButton(item.label + 'のセクションを移動', 'more', () => editor.choose(item, section.id)));
        editor.draggable(line, item);
        mini.draggable = false;
      }
      if (item.remove) {
        const close = element('button', 'dismiss');
        close.setAttribute('aria-label', item.label + (item.link ? 'を削除' : 'を閉じる'));
        close.append(icon('close'));
        close.onclick = item.remove;
        line.append(close);
      }
      parent.append(line);
    }
  }
  function tabLabel(tab, label) {
    if (!shell || !tab?.url?.startsWith('https://')) return label;
    return new URL(tab.url).hostname.replace(/^www\./, '') + ' / ' + label;
  }
  function draw() {
    sessionLines.clear();
    foldedAlerts.clear();
    $('#tabs').replaceChildren();
    if (sessions) {
      if (bar) for (const row of sessions) row.caption = displayName(row);
      for (const section of PortaSections.groups(layout, session, sessions))
        group(section.name, section.rows, editor ? section : undefined);
    } else {
      drawLegacyTabs();
    }
    if (bar && savedVisible()) drawSaved();
    if (!bar) group('保存したサイト', links.map(link => ({
      ...link, page:link.url, link:true, click:() => select(active, link.url),
      remove:() => save(links.filter(other => other.url !== link.url)),
    })));
    if (!$('#tabs').children.length) $('#tabs').append(element('p','noMatch',bar ? 'セッションが見つかりません' : '該当するタブはありません'));
  }
  function savedVisible() {
    return dense ? $('#settings').open && !$('#savedPane').hidden : $('#saved').open;
  }
  function closePanel(id) {
    $(dense ? '#settings' : id).close();
  }
  function drawSaved() {
    const list = $('#savedList');
    list.replaceChildren();
    for (const link of links) {
      const open = element('button', 'savedLink', link.label);
      open.title = link.url;
      open.disabled = !active;
      open.onclick = () => { closePanel('#saved'); select(active, link.url); };
      const remove = actionButton(link.label + 'を削除', 'close',
        () => save(links.filter(other => other.url !== link.url)));
      list.append(open, remove);
    }
    if (!links.length) list.append(element('p', '', '保存したサイトはありません'));
    $('#newBookmark').disabled = !active;
  }
  function drawLegacyTabs() {
    const rows = [];
    for (const [slot, [title, label]] of Object.entries(slots)) {
      if (shell && config.homeTitles && !ids[slot]) continue;
      const tab = tabs.find(t => t.id === ids[slot]);
      const row = {slot, label:tabLabel(tab, label), page:tab?.url, active:slot === active,
        click:() => select(slot)};
      if (editor) rows.push(row);
      else group(title, [row]);
    }
    if (panel) {
      const others = tabs.filter(t => !Object.values(ids).includes(t.id)).map(t => ({
        tabId:t.id, label:t.title || 'タブ', page:t.url, active:t.active, click:() => tabs.includes(t) && chrome.tabs.update(t.id, {active:true}),
        remove:shell ? () => tabs.includes(t) && chrome.tabs.remove(t.id) : undefined,
      }));
      if (editor) {
        for (const section of PortaSections.groups(layout, session, rows.concat(others)))
          group(section.name, section.rows, section);
      } else group('その他のタブ', others);
    }
  }
  async function save(next) {
    try {
      if (native) await chrome.storage.local.set({links:next});
      links = next;
      draw();
      return true;
    } catch {
      $('#saveError').textContent = '保存できませんでした。';
      return false;
    }
  }
  function add() {
    if (compact && !dense) setCompact(false);
    $('#saveError').textContent = '';
    $('#siteName').value = '';
    const current = panel ? tabs.find(t => t.active) : null;
    $('#siteUrl').value = $('#address')?.value || $('#destination')?.value || '';
    if (current?.url?.startsWith('https://')) $('#siteUrl').value = new URL(current.url).origin + '/';
    $('#bookmark').showModal();
    $('#siteName').focus();
  }
  // The window already supplied authoritative session membership. Selection
  // changes within the same group need no storage lookup or list redraw.
  function activate(tab) {
    restore?.save();
    ++selection;
    const row = membership.get(tab.id);
    const previous = selectedRow;
    selectedRow = row;
    if (row) {
      alerts.update(tab, {read:true});
      refreshAlert(row);
      lastActive.set(row.tabId, tab.id);
      refreshName(row);
    }
    const slot = row?.slot;
    ids = slot && bound[slot] ? {[slot]:tab.id} : {};
    setSelection(ids[slot] ? slot : undefined);
    if (previous === row) return;
    for (const item of [previous, row]) {
      const line = sessionLines.get(item?.tabId);
      if (!line) continue;
      const chosen = row === item;
      line.classList.toggle('chosen', chosen);
      const button = line.querySelector('.siteName');
      if (chosen) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    if (savedVisible()) drawSaved();
  }
  function orderSession(row) {
    // The first tab sets a session's position. A background open, close
    // or move can cross a different session even while it is folded.
    const index = sessions.indexOf(row);
    const first = row.tabs[0].index;
    if (sessions[index - 1]?.tabs[0].index > first || sessions[index + 1]?.tabs[0].index < first) {
      sessions.sort((a, b) => a.tabs[0].index - b.tabs[0].index);
      draw();
    }
  }
  let revision = 0;
  async function refresh(snapshot) {
    const ticket = ++revision;
    const local = () => chrome.storage.local.get({links:[], sections:null, sidebarWidth:null});
    const [saved, stored] = bar ? await Promise.all([
      savedRead ??= local(), stateRead ??= chrome.storage.session.get(null),
    ]) : [native ? await local() : {links}];
    if (panel) {
      const id = shell ? windowId : (await chrome.windows.getCurrent()).id;
      const state = bar ? stored : await chrome.storage.session.get(null);
      const current = bar ? snapshot : await chrome.tabs.query({windowId:id});
      if (revision !== ticket) return;
      // Both panels display the saved layout. Only the native frame edits it.
      layout = PortaSections.read(saved.sections);
      if (bar && !saved.sections) layout.list.find(s => s.id === 'other').name = 'その他';
      session = state;
      tabs = current;
      const selected = tabs.find(t => t.active);
      ids = {a:state[id + ':a'], b:state[id + ':b']};
      if (shell && config.homeTitles) {
        // Bind each slot once in this window. Only the exact current launch
        // URL with the ready title qualifies. Never infer a slot from order,
        // a site title, a duplicate URL or a tab that replaced a closed one.
        const bindings = {};
        for (const slot of Object.keys(slots)) {
          if (ids[slot]) continue;
          const candidates = tabs.filter(t => t.url === config.origin + '/' + slot);
          if (candidates.length !== 1 || candidates[0].title !== config.homeTitles[slot] ||
              Object.values(ids).includes(candidates[0].id)) continue;
          ids[slot] = candidates[0].id;
          bindings[id + ':' + slot] = ids[slot];
        }
        if (Object.keys(bindings).length) {
          await chrome.storage.session.set(bindings);
          Object.assign(state, bindings);
          if (revision !== ticket) return;
        }
      }
      const sessionBuild = current.some(t => t.sessionId?.startsWith('porta:'));
      if (bar || sessions || sessionBuild) {
        sessions = PortaSessions.group(current, id);
        // Keep the startup gate for the two home tabs. Live membership
        // comes from Chromium, never from a page title or saved tab order.
        if (config.homeTitles) {
          sessions = sessions.filter(row => !row.slot || ids[row.slot] ||
            !row.tabs.some(tab => tab.url === config.origin + '/' + row.slot));
        }
        if (bar) {
          await names.prime(sessions);
          if (revision !== ticket) return;
          membership.clear();
          for (const row of sessions)
            for (const tab of row.tabs) membership.set(tab.id, row);
          alerts.sync(membership, focused);
          for (const [key, value] of lastActive)
            if (membership.get(value)?.tabId !== key) lastActive.delete(key);
          selectedRow = membership.get(selected?.id);
          if (selectedRow) lastActive.set(selectedRow.tabId, selected.id);
          bound = ids;
        }
        ids = {};
        const slot = sessions.find(row => row.tabs.includes(selected))?.slot;
        if (slot && state[id + ':' + slot]) ids[slot] = selected.id;
        if (frame) frame.reconcile(sessions);
      }
      if (sessions && !dense) {
        const plus = $('#plus');
        plus.lastChild.textContent = '新しいセッション';
        if (shell) {
          plus.title = '新しい一時セッションを作成';
          plus.setAttribute('aria-label', plus.title);
        } else {
          plus.onclick = () => explain('新しいセッション',
            '別のログイン状態で開くには、常設サイドバーの「新しいセッション」を押してください。' +
            newTabKey + ' は選択中のセッションでログイン状態を共有します。通常タブでは新しい一時セッションを開きます。');
        }
      }
      if (!dense) $('#plus').disabled = false;
      setSelection(selected?.id && Object.keys(ids).find(slot => ids[slot] === selected.id));
    }
    if (revision !== ticket) return;
    links = saved.links;
    const firstShell = shell && !root.classList.contains('shell');
    if (!firstShell) draw();
    else {
      frame?.initWidth?.(saved.sidebarWidth);
      root.classList.add('shell');
      $('#collapse').hidden = false;
      setCompact(false);
    }
    // BrowserView accepts a full-width modal only after the initial width.
    restore?.observe(bound, session);
    if (firstShell) {
      await chrome.storage.session.set({[windowId + ':shell']:true});
      if (!config.homeTitles) {
        for (const tab of tabs) {
          chrome.tabs.sendMessage(tab.id, {visible:'shell'}).catch(() => {});
        }
      }
    }
  }
  function init() {
    if (root.dataset.strip) return;
    root.dataset.strip = native ? 'extension' : 'web';
    for (const el of document.querySelectorAll('[data-i]')) el.prepend(icon(el.dataset.i));
    $('#quick').oninput = () => { folded.clear(); draw(); };
    $('#home').onclick = () => {
      $('#quick').value = '';
      folded.clear();
      draw();
      if (panel && active) select(active, config.origin + '/' + active);
      else if (!panel) select(from);
    };
    $('#newSite').onclick = add;
    if (bar) {
      observeAlerts();
      names = PortaSessions.names(chrome.storage, id => refreshName(sessions?.find(row => row.tabId === id)));
      root.classList.add('withBar');
      $('#tabs').setAttribute('aria-label', 'セッション一覧');
      $('#quick').placeholder = 'セッションを検索';
      $('#quick').setAttribute('aria-label', 'セッションを検索');
      $('#showSearch').setAttribute('aria-label', 'セッションを検索');
      $('#newSite').lastChild.textContent = '保存したサイト';
      $('#newSite').onclick = () => {
        if (compact && !dense) setCompact(false);
        drawSaved();
        $('#saved').showModal();
      };
      $('#newBookmark').onclick = () => { closePanel('#saved'); add(); };
    }
    $('#cancel').onclick = () => $('#bookmark').close();
    $('#saveSite').onsubmit = async event => {
      event.preventDefault();
      const label = $('#siteName').value.trim();
      const text = $('#siteUrl').value.trim();
      let url;
      try { url = new URL(text.includes(':') ? text : 'https://' + text); } catch {}
      if (!label || !url || url.protocol !== 'https:' || url.username || url.password) {
        $('#saveError').textContent = '名前と、認証情報を含まない HTTPS の URL を入力してください。';
        return;
      }
      if (await save([...links.filter(link => link.url !== url.href), {label, url:url.href}])) $('#bookmark').close();
    };
    if (!native) $('#saveTitle').textContent = 'サイトを追加（このページのみ）';
    $('#preferences').onclick = () => {
      if (compact && !dense) setCompact(false);
      $('#storeError').hidden = true;
      $('#onePassword').showModal();
    };
    const store = $('#passwordStore');
    store.onclick = async () => {
      const url = 'https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa';
      store.disabled = true;
      $('#storeError').hidden = true;
      try {
        if (panel) {
          const id = shell ? windowId : (await chrome.windows.getCurrent()).id;
          await chrome.tabs.create({windowId:id, url});
        } else {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
        closePanel('#onePassword');
      } catch {
        $('#storeError').hidden = false;
      } finally {
        store.disabled = false;
      }
    };
    $('#updates').onclick = () => explain('アップデート', 'Chromium 156.0.8078.80 開発版\nこの版の更新には新しいソースと差分ビルドが必要です。');
    $('#plus').onclick = () => explain('新しい独立タブ', root.dataset.temporary === 'yes'
      ? 'セッション対応版の ' + newTabKey + ' は選択中のセッションでログイン状態を共有します。' +
        '別のログイン状態で開くには、常設サイドバーの「新しいセッション」を押してください。' +
        (panel ? '旧版の ' + newTabKey.replace('+', ' + ') + ' は一時タブを開きます。' : '')
      : 'このビルドでは起動時の2枚だけが独立しています。新しい独立タブには、追加パッチを含む差分ビルドが必要です。');
    if (shell) {
      layout = PortaSections.defaults();
      session = {};
      editor = createSectionEditor({
        layout:() => layout, explain, names,
        findSession:id => sessions?.find(row => row.tabId === id && row.known),
        automaticName:row => PortaSessions.pageName(currentTab(row), row.label),
        async reveal(id) {
          $('#quick').value = '';
          folded.delete(id);
          if (bar) {
            savedRead = stateRead = null;
            await reload();
          } else await refresh();
          for (const group of $('#tabs').children)
            if (group.dataset.section === id) group.scrollIntoView({block:'nearest'});
        },
      });
      $('#collapse').onclick = () => setCompact(!compact);
      $('#showSearch').onclick = () => { setCompact(false); $('#quick').focus(); };
      for (const button of document.querySelectorAll('#strip > button')) {
        if (button.textContent) {
          button.title = button.textContent.trim();
          button.setAttribute('aria-label', button.title);
        }
      }
      if (root.dataset.temporary === 'yes') {
        $('#plus').onclick = () => {
          $('#quick').value = '';
          folded.clear();
          location.replace('#new-' + ++sequence);
        };
      }
    }
    if (!panel) {
      $('#keep').onclick = add;
      $('#key').onclick = $('#preferences').onclick;
      $('#passkeyButton').onclick = () => explain('パスキー設定', '1Password 拡張の設定でパスキーの保存・サインインを有効にし、サイトの「パスキーでログイン」から選択します。テスト用の保管庫で確認してください。');
    }
    if (bar) {
      if (dense) {
        root.classList.add('dense');
        $('#plus').remove();
        frame = compactFrame({drawSaved, explain, move:editor.move, reload:() => reload()});
        const startup = new URLSearchParams(location.search).get('startup');
        if (persistent && startup !== '0') restore = PortaRestore.connect({
          api:chrome, windowId, origin:config.origin, lastActive, current:() => tabs,
          startupDeadline:Number(startup),
          create:frame.restore, reload:() => reload(), explain,
          started:() => $('#startup').showModal(),
          progress(done, total) {
            $('#startupLabel').textContent = 'セッションを復元しています';
            $('#startupCount').textContent = done + ' / ' + total;
            const bar = $('#startup progress');
            bar.max = total;
            bar.value = done;
            bar.hidden = false;
          },
          complete:() => $('#startup').close(),
        });
      } else $('#plus').disabled = true;
      $('#home').disabled = true;
      reload = PortaSessions.watch(chrome.tabs, windowId, {
        replace:refresh, activate, membership,
        membershipChanged(row, tab, added) {
          restore?.save();
          if (added) alerts.update(tab, {read:focused && tab.active});
          else alerts.remove(tab.id);
          refreshAlert(row);
          if (!added && lastActive.get(row.tabId) === tab.id) lastActive.delete(row.tabId);
          refreshName(row);
          const line = sessionLines.get(row.tabId);
          if (line) {
            line.querySelector('.tabCount').textContent = String(row.tabs.length);
            labelSession(line, row);
          }
          orderSession(row);
        },
        move(tab) {
          restore?.save();
          const row = membership.get(tab.id);
          if (!row) return;
          row.tabs.sort((a, b) => a.index - b.index);
          orderSession(row);
        },
        invalidate() { ++revision; ++selection; setSelection(); },
        update(tab, change) {
          if ('url' in change) restore?.save();
          // Home sets its title only after both Cookie probes succeeded.
          if ('title' in change || 'url' in change) {
            alerts.update(tab, {read:focused && tab.active, navigated:'url' in change, freshTitle:'title' in change});
            refreshAlert(membership.get(tab.id));
            if (!bound.a || !bound.b) reload();
            else refreshName(membership.get(tab.id));
          }
        },
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && (changes.sections || changes.links)) savedRead = null;
        else if (area === 'session' && Object.keys(changes).some(key =>
          key === windowId + ':a' || key === windowId + ':b' || key.startsWith('section:')))
          stateRead = null;
        else return;
        reload();
      });
      reload();
      return;
    }
    if (native) {
      chrome.storage.onChanged.addListener(refresh);
      if (panel) {
        $('#plus').disabled = true;
        setSelection();
        function selectionChanged() {
          setSelection();
          return refresh();
        }
        function forgetTab(tabId) {
          if (tabs.some(tab => tab.id === tabId)) {
            tabs = tabs.filter(tab => tab.id !== tabId);
            if (sessions) {
              for (const row of sessions) row.tabs = row.tabs.filter(tab => tab.id !== tabId);
              sessions = sessions.filter(row => row.tabs.length);
            }
            draw();
          }
          return selectionChanged();
        }
        chrome.tabs.onDetached.addListener(forgetTab);
        chrome.tabs.onRemoved.addListener(forgetTab);
        chrome.tabs.onReplaced.addListener((added, removed) => forgetTab(removed));
        for (const event of ['onActivated','onCreated','onAttached'])
          chrome.tabs[event].addListener(selectionChanged);
        for (const event of ['onUpdated','onMoved']) chrome.tabs[event].addListener(refresh);
      } else {
        $('#pin').hidden = false;
        // Opening a native panel needs a user gesture. Request it before the
        // asynchronous Cookie recheck, without delaying or changing navigation.
        for (const form of [$('#entry'), $('#bar')]) {
          form.addEventListener('submit', event => {
            if (!root.classList.contains('framed') && event.isTrusted && form.querySelector('input').value.trim() &&
                $('#status').hasAttribute('data-ready')) send('panel');
          });
        }
        $('#pin').onclick = async () => {
          if (!await send('panel')) explain('サイドバー', '拡張機能メニューから Porta をクリックしてください。');
        };
        const visible = show => {
          if (show === 'shell') root.classList.add('framed');
          root.classList.toggle('external', !!show || root.classList.contains('framed'));
        };
        chrome.runtime.onMessage.addListener(message => visible(message.visible));
        send('status').then(visible);
        const status = $('#status');
        const observe = new MutationObserver(bind);
        function bind() {
          if (status.hasAttribute('data-ready')) {
            observe.disconnect();
            send('bind');
          }
        }
        observe.observe(status, {attributes:true});
        bind();
      }
    }
    refresh();
  }
  if (native) init();
  else setTimeout(init, 200);
})();
