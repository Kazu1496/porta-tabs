'use strict';
(() => {
  const root = document.documentElement;
  const panel = root.classList.contains('panel');
  const native = !!globalThis.chrome?.runtime?.id;
  if (native && !panel && location.origin !== config.origin) return;
  const $ = (selector) => document.querySelector(selector);
  const slots = { b: ['仕事', '仕事用'], a: ['プライベート', '個人用'] };
  // Only the extension WebView created by BrowserView has a window parameter.
  // It is not a tab. getCurrent() could resolve a different focused window.
  const windowId = panel ? Number(new URLSearchParams(location.search).get('window')) : 0;
  const shell = native && panel && Number.isSafeInteger(windowId) && windowId > 0;
  let compact = false;
  function setCompact(value) {
    compact = value;
    root.classList.toggle('compact', compact);
    const label = compact ? 'タブ名を表示' : 'アイコン表示に切り替え';
    $('#collapse').title = label;
    $('#collapse').setAttribute('aria-label', label);
    $('#showSearch').hidden = !compact;
    if (compact) {
      $('#quick').value = '';
      folded.clear();
    }
    draw();
    // Same-document signals carry no URL, account details or partition ID.
    location.replace(compact ? '#rail' : '#wide');
  }
  const paths = {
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
  function explain(title, message) {
    if (compact) setCompact(false);
    $('#heading').textContent = title;
    $('#message').textContent = message;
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
    active = slot;
    $('#home').disabled = !slot;
    $('#newSite').disabled = !slot;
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
  const sections = {b:slots.b[0], a:slots.a[0], other:'その他のタブ'};
  function sessionHeading(session) {
    const heading = element('div', 'sessionHeading');
    heading.append(element('strong', '', session.label));
    if (!shell) return heading;
    if (!compact && session.known) {
      const move = element('select', 'moveSession');
      move.title = session.label + 'のセクションを移動';
      move.setAttribute('aria-label', move.title);
      for (const [id, name] of Object.entries(sections)) move.add(new Option(name, id));
      move.value = session.section;
      move.onchange = async () => {
        const key = PortaSessions.sectionKey(windowId, session.tabId);
        folded.delete(sections[move.value]);
        try {
          await chrome.storage.session.set({[key]:move.value});
        } catch {
          move.value = session.section;
          explain('移動できませんでした', '移動先を確認してもう一度お試しください。');
        }
      };
      heading.append(move);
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
  function group(title, rows) {
    const q = $('#quick').value.trim().toLowerCase();
    const items = rows.flatMap(row => row.tabs ? row.tabs.map(tab => ({
      session:row, slot:row.slot, tabId:tab.id, label:tab.title || 'タブ', page:tab.url, active:tab.active,
      click:() => tabs.includes(tab) && chrome.tabs.update(tab.id, {active:true}),
      remove:shell ? () => tabs.includes(tab) && chrome.tabs.remove(tab.id) : undefined,
    })) : [row]);
    const matches = items.filter(row =>
      [title, row.session?.label, row.label, row.url, row.page].join(' ').toLowerCase().includes(q));
    if (!matches.length) return;
    const toggle = element('button', 'fold');
    toggle.disabled = compact;
    toggle.append(icon('down'), element('h3', '', title), element('b', '', String(matches.length)));
    toggle.setAttribute('aria-expanded', String(!folded.has(title)));
    toggle.onclick = () => {
      if (folded.has(title)) folded.delete(title); else folded.add(title);
      draw();
    };
    $('#tabs').append(toggle);
    if (folded.has(title)) return;
    let previous, parent = $('#tabs');
    for (const item of matches) {
      if (item.session && previous !== item.session) {
        previous = item.session;
        parent = element('div', 'session');
        parent.setAttribute('role', 'group');
        parent.setAttribute('aria-label', previous.label);
        parent.append(sessionHeading(previous));
        $('#tabs').append(parent);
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
        img.onload = () => mini.replaceChildren(img);
        img.src = chrome.runtime.getURL('_favicon/') + '?size=32&pageUrl=' + encodeURIComponent(item.page);
      }
      button.append(mini, element('span', 'siteTitle', item.label));
      button.onclick = item.click;
      line.append(button);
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
    $('#tabs').replaceChildren();
    if (sessions) {
      for (const [id, title] of Object.entries(sections)) {
        group(title, sessions.filter(row => row.section === id));
      }
    } else {
      for (const [slot, [title, label]] of Object.entries(slots)) {
        const tab = tabs.find(t => t.id === ids[slot]);
        group(title, [{slot, label:tabLabel(tab, label), page:tab?.url, active:slot === active,
          click:() => select(slot)}]);
      }
      if (panel) {
        group('その他のタブ', tabs.filter(t => !Object.values(ids).includes(t.id)).map(t => ({
          label:t.title || 'タブ', page:t.url, active:t.active, click:() => tabs.includes(t) && chrome.tabs.update(t.id, {active:true}),
          remove:shell ? () => tabs.includes(t) && chrome.tabs.remove(t.id) : undefined,
        })));
      }
    }
    group('保存したサイト', links.map(link => ({
      ...link, page:link.url, link:true, click:() => select(active, link.url),
      remove:() => save(links.filter(other => other.url !== link.url)),
    })));
    if (!$('#tabs').children.length) $('#tabs').append(element('p','noMatch','該当するタブはありません'));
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
    if (compact) setCompact(false);
    $('#saveError').textContent = '';
    $('#siteName').value = '';
    const current = panel ? tabs.find(t => t.active) : null;
    $('#siteUrl').value = $('#address')?.value || $('#destination')?.value || '';
    if (current?.url?.startsWith('https://')) $('#siteUrl').value = new URL(current.url).origin + '/';
    $('#bookmark').showModal();
    $('#siteName').focus();
  }
  let revision = 0;
  async function refresh() {
    const ticket = ++revision;
    const saved = native ? (await chrome.storage.local.get({links:[]})).links : links;
    if (panel) {
      const id = shell ? windowId : (await chrome.windows.getCurrent()).id;
      const state = await chrome.storage.session.get(null);
      const current = await chrome.tabs.query({windowId:id});
      if (revision !== ticket) return;
      tabs = current;
      const selected = tabs.find(t => t.active);
      ids = {a:state[id + ':a'], b:state[id + ':b']};
      const sessionBuild = current.some(t => t.sessionId?.startsWith('porta:'));
      if (sessions || sessionBuild) {
        sessions = PortaSessions.group(current, id, state);
        ids = {};
        const slot = sessions.find(row => row.tabs.includes(selected))?.slot;
        if (slot && state[id + ':' + slot]) ids[slot] = selected.id;
        const plus = $('#plus');
        plus.lastChild.textContent = '新しいセッション';
        if (shell) {
          plus.title = '新しい一時セッションを作成';
          plus.setAttribute('aria-label', plus.title);
        } else {
          plus.onclick = () => explain('新しいセッション',
            '別のログイン状態で開くには、常設サイドバーの「新しいセッション」を押してください。' +
            'Ctrl+T は選択中のセッションでログイン状態を共有します。通常タブでは新しい一時セッションを開きます。');
        }
      }
      $('#plus').disabled = false;
      setSelection(selected?.id && Object.keys(ids).find(slot => ids[slot] === selected.id));
    }
    if (revision !== ticket) return;
    links = saved;
    draw();
    if (shell && !root.classList.contains('shell')) {
      root.classList.add('shell');
      $('#collapse').hidden = false;
      setCompact(false);
      await chrome.storage.session.set({[windowId + ':shell']:true});
      for (const tab of tabs) {
        chrome.tabs.sendMessage(tab.id, {visible:'shell'}).catch(() => {});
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
    $('#preferences').onclick = () => explain('1Password 設定',
      'このプロファイルの 1Password 公式拡張を一度設定すると、保存タブで共通に使えます。Chromium の拡張機能メニューから 1Password を開いてください。');
    $('#updates').onclick = () => explain('アップデート', 'Chromium 156.0.8078.80 開発版\nこの版の更新には新しいソースと差分ビルドが必要です。');
    $('#plus').onclick = () => explain('新しい独立タブ', root.dataset.temporary === 'yes'
      ? 'セッション対応版の Ctrl+T は選択中のセッションでログイン状態を共有します。' +
        '別のログイン状態で開くには、常設サイドバーの「新しいセッション」を押してください。' +
        (panel ? '旧版の Ctrl + T は一時タブを開きます。' : '')
      : 'このビルドでは起動時の2枚だけが独立しています。新しい独立タブには、追加パッチを含む差分ビルドが必要です。');
    if (shell) {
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
