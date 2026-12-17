'use strict';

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

  function open(key) {
    for (const pane of panes) pane.hidden = pane.dataset.pane !== key;
    for (const item of nav) item.setAttribute('aria-pressed', String(item.dataset.settings === key));
    settings.setAttribute('aria-labelledby', key + 'Heading');
    if (key === 'saved') drawSaved();
    if (key === 'password') $('#storeError').hidden = true;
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
