'use strict';

function updateDetails({platform, packaged, uiId, updates}) {
  const os = platform === 'win32' ? 'Windows x64' : platform === 'darwin' ? 'macOS arm64' : 'Linux';
  const version = /^[0-9a-f]{12}$/.test(uiId) ? uiId : '不明';
  const name = updates ? 'Porta v' + updates.version : 'Porta 開発版';
  const info = name + ' · ' + os + ' · ' + (packaged ? 'パッケージ版' : 'ソース版') +
    '\nChromium 156.0.8078.80\nUI ID ' + version;
  if (updates) return {info, intro:'', note:''};
  if (packaged && platform !== 'linux') return {
    info, intro:'更新機能に接続できません。手動で更新する場合は Porta を終了し、新しいソースのメニューで I を選びます。',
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

// All actions go through a per-launch capability. No release URLs, file names
// or executable arguments are accepted from browser content.
function updateView({state, message, target}, {channel}, platform) {
  const source = channel === 'main';
  const name = source ? 'GitHub · main' : 'GitHub Releases';
  const exit = platform === 'darwin' ? '⌘Q で Porta を終了' : 'Porta の全ウィンドウを閉じて終了';
  const apply = source ? '取得したコードで差分ビルドと自動試験を実行し、合格したら main を更新して再起動します。' :
    '保存済みセッションを引き継いで再起動します。' +
      (platform === 'darwin' ? '書き込み権限が必要な場合は DMG が開きます。' : '');
  const views = {
    idle: [name, source ? 'main の新しいコミットを確認します。未保存の変更は上書きしません。' :
      'この OS 向けの正式版を GitHub Releases で確認します。', 'check', '更新を確認'],
    checking: ['更新を確認しています…', name, '', ''],
    current: ['最新版を使用しています', name + ' に新しい更新はありません。', 'check', 'もう一度確認'],
    available: ['更新があります', source ? '変更を取得します。この時点では作業フォルダーは変わりません。' :
      'ダウンロード後、ファイルのサイズと SHA-256 を照合します。', 'download', source ? '変更を取得' : 'ダウンロード'],
    downloading: [source ? '変更を取得しています…' : 'ダウンロードと検証中…', 'この画面を閉じても処理は続きます。', '', ''],
    ready: ['更新の準備ができました', apply + ' 一時セッションの作業は終了前に保存してください。', 'schedule', '終了時に更新'],
    scheduled: ['終了時の更新を予約しました', '作業を保存して ' + exit + 'してください。' + apply, 'cancel', '予約を取り消す'],
    error: ['更新できませんでした', message, 'check', '再試行'],
    offline: ['更新機能に接続できません', 'Porta を開き直すか、もう一度お試しください。', 'status', '再接続'],
  };
  const [title, description, action, button] = views[state];
  return {title, description, action, button, target:state === 'error' ? '' : target};
}

function setupUpdates(settings, $) {
  let timer, serial = 0;
  const control = $('#updateAction'), section = $('#liveUpdate');
  function pause() {
    clearTimeout(timer);
    ++serial;
  }
  function render(data) {
    const view = updateView(data, config.updates, config.platform);
    section.dataset.state = data.state;
    $('#updateState').textContent = view.title;
    $('#updateTarget').textContent = view.target || '';
    $('#updateTarget').hidden = !view.target;
    $('#updateMessage').textContent = view.description;
    control.hidden = !view.action;
    control.textContent = view.button;
    control.disabled = false;
    control.onclick = () => request(view.action);
    $('#updateProgress').hidden = !!view.action;
    control.classList.toggle('primary', view.action !== 'cancel');
    if (!view.action) timer = setTimeout(() => request('status'), 650);
  }
  async function request(action) {
    pause();
    const ticket = serial;
    control.disabled = true;
    try {
      const response = await fetch(config.origin + '/update', {
        method:'POST', credentials:'omit', cache:'no-store', redirect:'error',
        signal:AbortSignal.timeout(5000), body:config.updates.token + ':' + action,
      });
      if (ticket !== serial) return;
      if (response.status === 409 && action !== 'status') return request('status');
      if (!response.ok) throw Error();
      const data = await response.json();
      if (ticket === serial) render(data);
    } catch {
      if (ticket === serial) render({state:'offline'});
    }
  }
  settings.addEventListener('close', pause);
  return {
    pause,
    show() {
      section.hidden = !config.updates;
      $('#manualUpdate').hidden = !section.hidden;
      if (config.updates) request('status');
    },
  };
}

const sidebarRange = {min:176, max:420, initial:206};

function sidebarWidth(value) {
  return Number.isFinite(value)
    ? Math.max(sidebarRange.min, Math.min(sidebarRange.max, Math.round(value)))
    : sidebarRange.initial;
}

function setupDivider(signal, busy) {
  const divider = document.querySelector('#sidebarDivider');
  const root = document.documentElement;
  const {min, max, initial} = sidebarRange;
  let width = initial, drag, animation;
  divider.hidden = false;
  divider.setAttribute('aria-valuemin', min);
  divider.setAttribute('aria-valuemax', max);
  function apply(next) {
    width = sidebarWidth(next);
    root.style.setProperty('--expanded', width + 'px');
    divider.setAttribute('aria-valuenow', width);
    divider.setAttribute('aria-valuetext', width + ' ピクセル');
  }
  function save() {
    chrome.storage.local.set({sidebarWidth:width}).catch(() => {
      divider.title = '幅を保存できませんでした。次回起動時に元に戻ります。';
    });
  }
  function commit(next) {
    apply(next);
    signal();
    save();
  }
  function locked() {
    return busy() || root.classList.contains('compact') || document.querySelector('dialog[open]');
  }
  function finish(cancel) {
    if (!drag) return;
    const {id, before, next} = drag;
    cancelAnimationFrame(animation);
    animation = null;
    drag = null;
    divider.classList.remove('dragging');
    if (divider.hasPointerCapture(id)) divider.releasePointerCapture(id);
    if (cancel || locked()) {
      apply(before);
      signal();
    } else if (next !== before || width !== before) commit(next);
  }
  divider.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || drag || locked()) return;
    divider.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId, x:event.screenX, start:innerWidth, before:width, next:width};
    divider.classList.add('dragging');
  };
  divider.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    drag.next = sidebarWidth(drag.start + event.screenX - drag.x);
    if (animation || locked()) return;
    animation = requestAnimationFrame(() => {
      animation = null;
      if (!drag || drag.next === width || locked()) return;
      apply(drag.next);
      signal();
    });
  };
  divider.onpointerup = event => {
    if (drag?.id === event.pointerId) finish(false);
  };
  divider.onpointercancel = divider.onlostpointercapture = () => finish(true);
  window.addEventListener('blur', () => finish(true));
  divider.ondblclick = () => { if (!locked()) commit(initial); };
  divider.onkeydown = event => {
    if (event.key === 'Escape' && drag) return finish(true);
    if (locked() || drag || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 1 : 10;
    const next = {ArrowLeft:innerWidth - step, ArrowRight:innerWidth + step,
      Home:min, End:max, Enter:initial}[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    commit(next);
  };
  return {apply, state:() => width === initial ? 'wide' : 'wide-' + width};
}

// Re-send only the last layout request when the native surface still has
// the opposite width. Each user action or dialog transition cancels the old
// sequence. Never click again or repeat a session/tab creation command.
function panelResizeSync(read, notify, later = setTimeout, cancel = clearTimeout) {
  const delays = [250, 500, 1000, 2000];
  let timer;
  return function expect(state) {
    cancel(timer);
    const custom = /^wide-(\d{3})$/.exec(state);
    if (state !== 'rail' && state !== 'wide' && !custom) return;
    if (custom && sidebarWidth(Number(custom[1])) !== Number(custom[1])) return;
    const expected = state === 'rail' ? 60 : custom ? Number(custom[1]) : sidebarRange.initial;
    let attempt = 0;
    function check() {
      const view = read();
      if (!view || view.state !== state || !/^#(?:rail|wide(?:-\d{3})?)$/.test(view.hash) ||
          view.width === expected || (view.width !== 60 &&
          (view.width < sidebarRange.min || view.width > sidebarRange.max))) return;
      notify('#' + state);
      if (++attempt < delays.length) timer = later(check, delays[attempt]);
    }
    timer = later(check, delays[0]);
  };
}

if (typeof module !== 'undefined') module.exports = {updateDetails, updateView, panelResizeSync, sidebarWidth};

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
  const live = setupUpdates(settings, $);
  if (config.updates) $('#version').textContent = 'v' + config.updates.version;
  function showUpdate() {
    live.show();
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
    live.pause();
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

  const divider = new URLSearchParams(location.search).get('resize') === '1'
    ? setupDivider(signal, () => !!pending) : null;
  const panelState = () => root.classList.contains('compact') ? 'rail' : divider?.state() || 'wide';
  const expectWidth = panelResizeSync(() => {
    if (pending || !root.classList.contains('shell') || $('dialog[open]')) return null;
    return {state:panelState(), hash:location.hash, width:innerWidth};
  }, hash => history.replaceState(history.state, '', hash));
  function signal() {
    if (!root.classList.contains('shell') || (pending && !pending.tab)) return expectWidth(null);
    const dialog = $('dialog[open]');
    const state = dialog ? (dialog.dataset.startupError === 'true' ? 'startup-error' : 'modal')
      : panelState();
    const hash = '#' + state;
    if (location.hash !== hash) location.replace(hash);
    expectWidth(state);
  }
  // Includes the edit, move, add bookmark and error dialogs. Switching from
  // one to another in a single event must not collapse the native surface.
  const observer = new MutationObserver(signal);
  for (const dialog of document.querySelectorAll('dialog')) {
    observer.observe(dialog, {attributes:true, attributeFilter:['open']});
    if (dialog.id === 'startup') continue;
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
    // BrowserView keeps modal bounds across the request and its reply.
    if (!$('#startup').open) signal();
  }
  function fail() {
    const reject = pending.reject;
    finish();
    if (reject) return reject(Error('復元するタブを確認できませんでした。'));
    explain('セッションの追加', '作成したセッションを確認できませんでした。「その他」を確認してください。');
  }
  function create(section, key = '', resolve, reject) {
    if (pending) return reject?.(Error('作成中です。'));
    expectWidth(null);
    pending = {section, key, resolve, reject, request:++serial, timer:setTimeout(fail, resolve ? 15000 : 10000)};
    for (const button of document.querySelectorAll('.addSession')) button.disabled = true;
    location.replace('#new-' + pending.request + (key ? '-' + key : ''));
  }
  function restore(key) {
    return new Promise((resolve, reject) => create(null, key, resolve, reject));
  }
  window.addEventListener('hashchange', () => {
    const match = /^#created-(\d+)-(\d+)$/.exec(location.hash);
    if (!pending || pending.tab || !match || Number(match[1]) !== pending.request) return;
    pending.tab = Number(match[2]);
    if (!Number.isSafeInteger(pending.tab) || pending.tab <= 0) return fail();
    if (pending.resolve) {
      const {resolve, tab} = pending;
      finish();
      return resolve(tab);
    }
    signal();
    reload();
  });
  function reconcile(rows) {
    if (!pending?.tab) return;
    // onCreated can precede the first commit and sessionId. Wait for both the
    // native acknowledgement and the requested partition type in this window.
    const row = rows.find(row => row.known && !row.slot && !!row.persistent === (pending.key === 'fresh') &&
      row.tabs.some(t => t.id === pending.tab));
    if (!row) return;
    const destination = pending.section;
    finish();
    // move takes the same lock as drag-and-drop and re-reads the section list.
    // Don't await a second snapshot while the current one is being rendered.
    void move(row, destination);
  }
  return {signal, create, restore, reconcile, initWidth:divider?.apply, busy:() => !!pending};
}
