'use strict';
function setupUpdates() {
  const panel = $('#updateDialog'),
    button = $('#updateAction'),
    status = $('#updateStatus'),
    token = $('#token');
  const auto = $('#autoCheck');
  auto.checked = localStorage.checkOnStart === 'yes';
  auto.onchange = () => {
    localStorage.checkOnStart = auto.checked ? 'yes' : 'no';
  };
  const progress = $('#downloadProgress');
  desktop.onProgress((value) => {
    progress.value = value;
    status.textContent = value === 100 ? '更新ファイルを検証中…' : 'ダウンロード中 ' + value + '%';
  });
  let busy = false;
  let step = 'check';
  function render(state, checked) {
    $('#version').textContent = state.next ? '新版あり' : 'v' + state.version;
    $('#updates').classList.toggle('available', !!state.next);
    $('#credentials').hidden = state.configured;
    $('#forgetToken').hidden = !state.configured;
    $('#restartNote').hidden = !state.ready;
    step = state.ready ? 'apply' : state.next ? 'download' : 'check';
    button.textContent = { check: '更新を確認', download: 'ダウンロード', apply: '再起動して更新' }[
      step
    ];
    status.textContent = state.ready
      ? 'v' + state.next + ' の検証が完了しました。'
      : state.next
        ? 'v' +
          state.version +
          ' → v' +
          state.next +
          '（約 ' +
          Math.ceil(state.size / 1048576) +
          ' MB）'
        : checked
          ? '最新のバージョンです（v' + state.version + '）。'
          : '現在のバージョンは v' + state.version + ' です。';
  }
  async function update(action) {
    if (busy) return;
    busy = true;
    progress.hidden = action !== 'download';
    progress.value = 0;
    if (action === 'forget') {
      auto.checked = false;
      auto.onchange();
    }
    for (const control of panel.querySelectorAll('button,input')) control.disabled = true;
    status.textContent =
      {
        check: 'GitHub で新しいバージョンを確認中…',
        download: 'ダウンロードして内容を検証中…',
        apply: '再起動の準備中…',
      }[action] || '';
    const key = action === 'check' ? token.value.trim() : '';
    token.value = '';
    try {
      const state = await request('update', action, key);
      if (state) render(state, action === 'check');
      return state;
    } catch (e) {
      status.textContent = e.message;
    } finally {
      progress.hidden = true;
      busy = false;
      for (const control of panel.querySelectorAll('button,input')) control.disabled = false;
    }
  }
  panel.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  panel.onclose = () => {
    token.value = '';
  };
  $('#updates').onclick = async () => {
    await run('home');
    panel.showModal();
    await update('status');
  };
  button.onclick = () => update(step);
  $('#forgetToken').onclick = () => update('forget');
  $('#tokenPage').onclick = () => update('setup');
  update('status').then((state) => {
    if (state?.configured && auto.checked && !panel.open) update('check');
  });
}
setupUpdates();
