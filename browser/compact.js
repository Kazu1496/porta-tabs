'use strict';

function updateDetails({platform, packaged, uiId}) {
  const os = platform === 'win32' ? 'Windows x64' : platform === 'darwin' ? 'macOS arm64' : 'Linux';
  const version = /^[0-9a-f]{12}$/.test(uiId) ? uiId : '不明';
  const info = 'Porta 開発版 · ' + os + ' · ' + (packaged ? 'パッケージ版' : 'ソース版') +
    '\nChromium 156.0.8078.80\nUI ID ' + version;
  if (packaged && platform !== 'linux') return {
    info, intro:'自動更新は未対応です。一時セッションの作業を保存して Porta を終了し、新しいソースのメニューで I を選びます。',
    note:platform === 'win32' ? 'セットアップ画面で更新してください。保存したセッションは引き継がれます。' :
      '開いたディスクイメージから Porta.app を「アプリケーション」にドラッグして置き換えてください。'};
  if (packaged) return {info, intro:'自動更新は未対応です。Porta を終了し、新しい開発版を別のフォルダーに展開してください。',
    note:'起動時にセキュリティ警告が出た場合は、実行を中止してください。'};
  if (platform === 'linux') return {info, intro:'更新前に一時セッションの作業を保存し、Porta を終了してください。',
    note:'WSL で更新する場合は、新しいソースの tests/partitions/WSL.md を確認してください。'};
  return {info, intro:'一時セッションの作業を保存して Porta を終了し、新しいソースのフォルダーで次のファイルを開きます。',
    file:platform === 'win32' ? 'Porta.cmd' : 'Porta.command',
    note:'U を入力して Enter を押すと差分更新を開始します。自動試験が全7件合格すると Porta が開きます。'};
}

if (typeof module !== 'undefined') module.exports = {updateDetails};

// Only the BrowserView instance with layout=b supports expanding the panel.
// Section names, URLs and account data never appear in the frame signals.
function compactFrame({drawSaved, explain, move, reload}) {
  const $ = selector => document.querySelector(selector);
  const root = document.documentElement;
  let pending, serial = 0;
  const settings = $('#settings');
  const panes = [...settings.querySelectorAll('[data-pane]')];
  const nav = [...settings.querySelectorAll('[data-settings]')];
  const saved = $('#savedPane');
  const password = $('#passwordPane');
  // Reuse the same actions/validation as the legacy shell.
  saved.append($('#savedList'), $('#newBookmark'));
  password.append($('#passwordStore'), $('#storeError'));
  const info = $('#buildInfo'), status = $('#copyStatus');
  function showUpdate() {
    const update = updateDetails(config);
    info.textContent = update.info;
    $('#updateIntro').textContent = update.intro;
    $('#updateFile').textContent = update.file || '';
    $('#updateFile').hidden = !update.file;
    $('#updateNote').textContent = update.note;
    status.textContent = '';
  }
  $('#copyBuild').onclick = async () => {
    try {
      await navigator.clipboard.writeText(updateDetails(config).info);
      status.textContent = 'コピーしました';
    } catch {
      if (!settings.open || $('#updatePane').hidden) return;
      window.getSelection()?.selectAllChildren(info);
      status.textContent = '選択範囲をコピーしてください';
    }
  };

  function open(key) {
    for (const pane of panes) pane.hidden = pane.dataset.pane !== key;
    for (const item of nav) item.setAttribute('aria-pressed', String(item.dataset.settings === key));
    settings.setAttribute('aria-labelledby', key + 'Heading');
    if (key === 'saved') drawSaved();
    if (key === 'password') $('#storeError').hidden = true;
    if (key === 'update') showUpdate();
    if (!settings.open) settings.showModal();
    nav.find(item => item.dataset.settings === key).focus();
  }

  for (const button of nav) button.onclick = () => open(button.dataset.settings);
  $('#preferences').onclick = () => open('password');
  $('#updates').onclick = () => open('update');
  $('#newSite').onclick = () => open('saved');
  $('#settingsClose').onclick = () => settings.close();

  function signal() {
    if (!root.classList.contains('shell') || (pending && !pending.tab)) return;
    const state = $('dialog[open]') ? 'modal' : root.classList.contains('compact') ? 'rail' : 'wide';
    if (location.hash !== '#' + state) location.replace('#' + state);
  }
  // Includes the edit, move, add bookmark and error dialogs. Switching from
  // one to another in a single event must not collapse the native surface.
  const observer = new MutationObserver(signal);
  for (const dialog of document.querySelectorAll('dialog')) {
    observer.observe(dialog, {attributes:true, attributeFilter:['open']});
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX >= box.right ||
          event.clientY < box.top || event.clientY >= box.bottom) dialog.close();
    });
  }

  function finish() {
    clearTimeout(pending.timer);
    pending = null;
    for (const button of document.querySelectorAll('.addSession')) button.disabled = false;
    signal();
  }
  function fail() {
    finish();
    explain('セッションの追加', '作成したセッションを確認できませんでした。「その他」を確認してください。');
  }
  function create(section) {
    if (pending) return;
    pending = {section, request:++serial, timer:setTimeout(fail, 10000)};
    for (const button of document.querySelectorAll('.addSession')) button.disabled = true;
    location.replace('#new-' + pending.request);
  }
  window.addEventListener('hashchange', () => {
    const match = /^#created-(\d+)-(\d+)$/.exec(location.hash);
    if (!pending || pending.tab || !match || Number(match[1]) !== pending.request) return;
    pending.tab = Number(match[2]);
    if (!Number.isSafeInteger(pending.tab) || pending.tab <= 0) return fail();
    signal();
    reload();
  });
  function reconcile(rows) {
    if (!pending?.tab) return;
    // onCreated can precede the first commit and sessionId. Wait for both the
    // native acknowledgement and a verified temporary partition in this window.
    const row = rows.find(row => row.known && !row.slot && row.tabs.some(t => t.id === pending.tab));
    if (!row) return;
    const destination = pending.section;
    finish();
    // move takes the same lock as drag-and-drop and re-reads the section list.
    // Don't await a second snapshot while the current one is being rendered.
    void move(row, destination);
  }
  return {signal, create, reconcile, busy:() => !!pending};
}
