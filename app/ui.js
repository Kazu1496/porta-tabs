'use strict';
const desktop = window.porta;
const browserNames = { chrome: 'Chrome', edge: 'Edge' };
let installed = [];
const $ = (s) => document.querySelector(s);
const paths = {
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  list: 'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
  star: 'M12 2l3 6.4 7 1-5 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5-5 7-1Z',
  temp: 'M12 2a10 10 0 1 1-.1 0M12 6v6l4 2',
  save: 'M5 4q0-1 1-1h12q1 0 1 1v17l-7-5-7 5Z',
  help: 'M12 2a10 10 0 1 1-.1 0M9 9a3 3 0 1 1 5 2.3q-2 1-2 2.5M12 17h.01',
  right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  plus: 'M5 12h14M12 5v14',
  sort: 'M3 6h18M3 12h12M3 18h6',
  search: 'M10.5 3a7.5 7.5 0 1 1-.01 0M16 16l5 5',
  arrow: 'M5 19L19 5M6 5h13v13',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  tab: 'M2 6q0-2 2-2h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2ZM2 9h20',
  shield: 'M12 2l9 4v5q0 7-9 11-9-4-9-11V6ZM8 12l3 3 5-6',
};
function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[key]);
  svg.append(path);
  return svg;
}
function el(tag, cls = '', text = '') {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}
function btn(label, key, fn, cls = '') {
  const b = el('button', cls);
  b.title = label;
  b.setAttribute('aria-label', label);
  if (key) b.append(icon(key));
  else b.textContent = label;
  b.onclick = fn;
  return b;
}
function logo(id) {
  const img = el('img', id);
  img.src = 'icons/' + id + '.svg';
  img.alt = '';
  return img;
}
document.querySelectorAll('[data-i]').forEach((n) => n.replaceWith(icon(n.dataset.i)));
let rows = [],
  filter = 'all',
  editing,
  theme = 0,
  mode = localStorage.mode || 'grid';
const nav = $('#nav'),
  cards = $('#cards'),
  query = $('#query'),
  sort = $('#sort'),
  editor = $('#editor'),
  info = $('#info');
const filters = {
  all: ['すべてのセッション', 'grid'],
  favorite: ['お気に入り', 'star'],
  temp: ['一時セッション', 'temp'],
};
const matches = (a, f) =>
  f === 'all' ||
  (f === 'favorite' ? a.favorite : f === 'temp' ? a.temp : !a.temp && a.service === f);
function drawNav() {
  nav.replaceChildren();
  for (const id of [...Object.keys(filters), ...Object.keys(services)]) {
    if (id === 'google') nav.append(el('h3', '', 'サービス'));
    const label = filters[id]?.[0] || services[id].name;
    const b = btn(label, null, () => {
      filter = id;
      query.value = '';
      draw();
    });
    b.prepend(filters[id] ? icon(filters[id][1]) : logo(id));
    b.append(el('span', 'count', rows.filter((a) => matches(a, id)).length));
    b.classList.toggle('selected', filter === id);
    nav.append(b);
  }
}
async function request(op, id, data) {
  const res = desktop
    ? await desktop.request(op, id, data)
    : await browser.runtime.sendMessage({ op, id, data });
  if (!res) throw Error('拡張機能を再読み込みしてください。');
  if (res.error) throw Error(res.error);
  return res.result;
}
function fail(e) {
  $('#error').textContent = e.message;
  $('#error').hidden = false;
}
async function refresh() {
  try {
    if (desktop) installed = await request('available');
    rows = await request('read');
    draw();
  } catch (e) {
    fail(e);
  }
}
async function act(op, id, data) {
  $('#error').hidden = true;
  try {
    await request(op, id, data);
    await refresh();
  } catch (e) {
    fail(e);
  }
}
function ask(title, message, label, fn, danger = false) {
  $('#info h2').textContent = title;
  $('#description').textContent = message;
  const ok = $('#confirm');
  ok.hidden = !label;
  ok.textContent = label || '';
  ok.classList.toggle('danger', danger);
  ok.onclick = () => {
    info.close();
    fn();
  };
  info.showModal();
}
function launch(row, op = 'switch') {
  if (row.missing)
    ask(
      'コンテナーが見つかりません',
      '以前のログイン状態は引き継げません。新しいコンテナーで開きますか？',
      '新しく開く',
      () => act(op, row.id, { recreate: true }),
    );
  else act(op, row.id);
}
function card(a) {
  const node = el('article'),
    cover = el('div', 'cover');
  cover.style.backgroundImage = 'url(icons/view' + a.theme + '.svg)';
  const badge = el('div', 'badge');
  badge.append(a.temp ? icon('temp') : logo(a.service));
  cover.append(badge);
  if (!a.temp)
    cover.append(
      btn(
        a.favorite ? 'お気に入りから解除' : 'お気に入りに追加',
        'star',
        () => act('favorite', a.id),
        a.favorite ? 'star on' : 'star',
      ),
    );
  const text = el('div', 'text'),
    name = el('h2', '', a.name);
  const sub = a.temp
    ? '一時セッション'
    : a.service === 'custom'
      ? new URL(a.url).hostname
      : services[a.service].name;
  text.append(name, el('span', 'sub', sub));
  text.title = a.temp ? a.name : a.url;
  const menu = el('div', 'menu');
  menu.hidden = true;
  const more = btn(
    '操作',
    'more',
    () => {
      menu.hidden = !menu.hidden;
    },
    'more',
  );
  menu.append(btn(a.temp ? '名前を付けて保存' : '編集', null, () => edit(a)));
  if (!a.temp) {
    if (desktop) menu.append(btn('1Password を設定', null, () => setup(a)));
    menu.append(
      btn(desktop ? '新しい独立ウィンドウで開く' : '新しい独立タブで開く', null, () =>
        desktop ? fresh(a) : act('temp', null, { url: a.url }),
      ),
    );
    if (!desktop && a.count)
      menu.append(btn('同じセッションで別タブを開く', null, () => launch(a, 'open')));
  }
  menu.append(
    btn(
      '削除',
      null,
      () =>
        ask(
          'セッションを削除',
          '「' +
            a.name +
            (desktop
              ? '」の専用プロファイルを削除します。Cookie、履歴、ブックマーク、拡張機能など、このプロファイル内の全データが失われます。元に戻せません。'
              : '」を削除します。専用コンテナーのタブはすべて閉じられ、Cookie とサイトデータが失われます。元に戻せません。'),
          '削除する',
          () => act('delete', a.id),
          true,
        ),
      'remove',
    ),
  );
  const bottom = el('div', 'bottom');
  const state = el(
    'span',
    a.count ? 'state live' : 'state',
    a.missing ? '要再作成' : a.count ? a.count + ' タブ' : 'タブなし',
  );
  if (desktop) state.textContent = browserNames[a.browser] + (a.count ? ' 起動中' : '');
  const open = btn(desktop ? '開く' : a.count ? '切り替え' : '開く', null, () => launch(a), 'open');
  open.append(icon('arrow'));
  bottom.append(state);
  if (a.temp) bottom.append(btn('保存', null, () => edit(a), 'persist'));
  if (desktop && !a.temp) {
    const one = btn('1Password を設定', null, () => setup(a), 'one');
    one.replaceChildren(logo('key'));
    bottom.append(one);
  }
  bottom.append(open);
  node.append(cover, text, more, menu, bottom);
  return node;
}
function draw() {
  drawNav();
  $('#heading').textContent = filters[filter]?.[0] || services[filter].name;
  cards.className = mode;
  cards.replaceChildren();
  for (const key of ['grid', 'list']) $('#' + key).setAttribute('aria-pressed', mode === key);
  const q = query.value.trim().toLowerCase();
  const result = rows.filter(
    (a) =>
      matches(a, filter) &&
      [a.name, a.url, services[a.service].name].join(' ').toLowerCase().includes(q),
  );
  if (sort.value === 'live') result.sort((a, b) => b.count - a.count);
  if (['service', 'name'].includes(sort.value))
    result.sort((a, b) => a[sort.value].localeCompare(b[sort.value], 'ja'));
  result.forEach((a) => cards.append(card(a)));
  if (desktop && !installed.length)
    fail(
      Error('Google Chrome または Microsoft Edge をインストールして、Porta を開き直してください。'),
    );
  $('#empty').hidden = !!result.length;
  $('#empty').textContent = q
    ? '一致するセッションがありません。'
    : filter === 'temp'
      ? desktop
        ? '「独立ウィンドウを開く」で新しいプロファイルを作れます。'
        : '「独立タブを開く」で、Cookie が分かれた新しいタブを作れます。'
      : filter === 'favorite'
        ? 'カードの ☆ でお気に入りに追加できます。'
        : '「セッションを追加」から、よく使うサイトを登録できます。';
}
function pick(index) {
  theme = index;
  [...$('#themes').children].forEach((b, i) => b.setAttribute('aria-pressed', index === i));
}
function edit(row) {
  editing = row;
  const s = row?.service || (Object.hasOwn(services, filter) ? filter : 'custom');
  $('#editTitle').textContent = row
    ? row.temp
      ? '名前を付けて保存'
      : 'セッションを編集'
    : 'セッションを追加';
  $('#service').value = s;
  $('#name').value = row?.name || '';
  $('#url').value = row?.url || services[s].url;
  pick(row?.theme ?? rows.length % colors.length);
  $('#warning').textContent = row?.store
    ? 'このコンテナーの Cookie とログイン状態を引き継ぎます。'
    : '初めて開くときに専用のコンテナーを作成します。';
  if (desktop) {
    const select = $('#browserChoice');
    choices(select, row?.browser);
    select.disabled = !!row?.store;
    $('#warning').textContent = row?.store
      ? '既存のログイン状態とブラウザを引き継ぎます。'
      : '初回起動時に専用プロファイルを作成します。';
  }
  $('.error').textContent = '';
  editor.showModal();
}
for (const [id, s] of Object.entries(services)) $('#service').add(new Option(s.name, id));
$('#service').onchange = () => {
  const input = $('#url');
  if (!input.value || Object.values(services).some((s) => s.url === input.value))
    input.value = services[$('#service').value].url;
};
landscapes.forEach((label, i) => {
  const b = btn(label, null, () => pick(i));
  b.textContent = '';
  b.type = 'button';
  b.style.backgroundImage = 'url(icons/view' + i + '.svg)';
  $('#themes').append(b);
});
$('#form').onsubmit = async (e) => {
  e.preventDefault();
  const data = {
    browser: $('#browserChoice').value,
    name: $('#name').value,
    service: $('#service').value,
    url: $('#url').value,
    theme,
  };
  const submit = $('#form .primary');
  submit.disabled = true;
  try {
    await request(editing ? 'edit' : 'add', editing?.id, data);
    editor.close();
    filter = 'all';
    query.value = '';
    await refresh();
  } catch (err) {
    $('.error').textContent = err.message;
  } finally {
    submit.disabled = false;
  }
};
document
  .querySelectorAll('.cancel')
  .forEach((b) => (b.onclick = () => b.closest('dialog').close()));
document.addEventListener('click', (event) => {
  document.querySelectorAll('.menu:not([hidden])').forEach((m) => {
    if (!m.previousElementSibling.contains(event.target)) m.hidden = true;
  });
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') document.querySelectorAll('.menu').forEach((m) => (m.hidden = true));
  if (
    event.key === '/' &&
    !event.ctrlKey &&
    !event.altKey &&
    !$('dialog[open]') &&
    document.activeElement !== query
  ) {
    event.preventDefault();
    query.focus();
  }
});
$('#add').onclick = () => edit();
function choices(select, preferred) {
  select.replaceChildren();
  for (const key of new Set([...installed, ...(preferred ? [preferred] : [])]))
    select.add(new Option(browserNames[key] + (installed.includes(key) ? '' : '（未検出）'), key));
  if (preferred) select.value = preferred;
}
function setup(row) {
  const target = $('#target');
  target.replaceChildren();
  for (const a of rows.filter((a) => !a.temp))
    target.add(
      new Option(
        a.name + '  ·  ' + services[a.service].name + '  /  ' + browserNames[a.browser],
        a.id,
      ),
    );
  if (!target.length) return edit();
  if (row) target.value = row.id;
  $('#store').onclick = () => {
    $('#setup').close();
    act('install', target.value);
  };
  $('#setup').showModal();
}
function fresh(row) {
  const select = $('#temporaryBrowser');
  choices(select, row?.browser);
  $('#createTemporary').onclick = () => {
    $('#fresh').close();
    act('temp', null, { url: row?.url, browser: select.value });
  };
  $('#fresh').showModal();
}
if (desktop) {
  document.body.classList.add('desktop');
  $('#browserLabel').hidden = false;
  $('#sort option[value=live]').textContent = '起動中を優先';
  $('#new').lastChild.textContent = '独立ウィンドウを開く';
  $('#new').onclick = () => fresh();
  $('#password').onclick = () => setup();
  $('#help').onclick = () =>
    ask(
      'Porta の使い方',
      '「セッションを追加」で名前、ブラウザ、開始 URL を設定します。カードの「開く」で専用のウィンドウが開きます。初期の6件は未ログインです。\n\n別のアカウントを使う場合は、別のカードか「独立ウィンドウを開く」を使ってください。同じプロファイルのタブは Cookie を共有します。\n\n一時セッションを残すにはブラウザを終了する前に「保存」を押してください。Mac はウィンドウを閉じてもブラウザが動作し続ける場合があります。\n\nカードの鍵マークから 1Password 公式拡張を追加できます。',
    );
} else {
  $('#new').onclick = () => act('temp');
  $('#new').title = '新しい Cookie 領域で開く  ·  Alt + Shift + T';
  $('#password').onclick = () =>
    ask(
      '1Password を使う',
      'この Firefox に公式の 1Password 拡張機能を追加し、ロックを解除してください。開いたサイトのログイン欄で使うアカウントを選びます。\n\nPorta はパスワードを取得しません。保管庫や候補は全コンテナーで共通です。',
      '公式アドオンを開く',
      () =>
        browser.tabs.create({
          url: 'https://addons.mozilla.org/ja/firefox/addon/1password-x-password-manager/',
        }),
    );
  $('#help').onclick = () =>
    ask(
      'Porta の使い方',
      '独立タブ  ·  Alt + Shift + T\n毎回、新しい Cookie 領域で開きます。アドレスバーに好きなサイトを入力してください。リンクの右クリックからも開けます。\n\n一時セッションは、同じコンテナーの最後のタブを閉じると削除されます。残すには閉じる前に Porta に戻り「保存」を選びます。\n\n保存したセッションは開き直しても同じ領域を使います。カードの「…」から、新しい独立タブでも開けます。\n\n管理画面  ·  Alt + Shift + P\nFirefox の通常の＋ボタンやリンク先のタブは自動分離されません。',
    );
}
query.oninput = draw;
sort.onchange = draw;
for (const key of ['grid', 'list'])
  $('#' + key).onclick = () => {
    localStorage.mode = mode = key;
    draw();
  };
let timer;
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(refresh, 120);
}
if (desktop) {
  desktop.onChange((message) => {
    if (message) fail(Error(message));
    schedule();
  });
} else {
  browser.storage.onChanged.addListener(schedule);
  browser.tabs.onCreated.addListener(schedule);
  browser.tabs.onRemoved.addListener(schedule);
}
window.addEventListener('focus', schedule);
refresh();
