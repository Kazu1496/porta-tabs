'use strict';
const $ = (id) => document.getElementById(id);
const send = window.picker.send;
const cancel = () => send('cancel');
$('close').onclick = $('cancel').onclick = cancel;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault();
    cancel();
  }
});
const states = {
  checking: ['1Password を確認中…', 'Windows のパスキー管理サービスを確認しています。'],
  detected: [
    '1Password を検出しました',
    '候補は Windows が表示します。1Password を選んだ後にも、本人確認で Windows Hello が出ることがあります。',
  ],
  locked: [
    '1Password はロックされています',
    '1Password でロックを解除し、サイトでもう一度パスキーを選んでください。',
  ],
  missing: [
    '1Password が見つかりません',
    '最新の Windows 11 と MSIX 版の 1Password で、以下の設定を確認してください。',
  ],
  unsupported: [
    'この環境では自動確認できません',
    'Windows 11 と 1Password を更新し、以下の設定を確認してください。',
  ],
  unknown: [
    'Windows の設定をご確認ください',
    'パスキー管理サービスを確認できませんでした。下の手順で手動で確認できます。',
  ],
};
function status(id) {
  $('providers').dataset.state = id;
  [$('state').textContent, $('help').textContent] = states[id];
  $('error').textContent = '';
  $('verb').textContent = id === 'locked' ? '1Password を開く' : 'Windows の設定を開く';
  $('confirm').disabled = id === 'checking';
  $('confirm').onclick = () => send(id === 'locked' ? 'unlock' : 'settings');
}
function list(model) {
  const { rows, kind } = model;
  const passkey = kind === 'passkey';
  $('choices').hidden = false;
  $('headline').textContent = passkey
    ? 'パスキーでサインイン'
    : kind === 'verify'
      ? 'ユーザー名を確認'
      : 'ログインを選択';
  $('what').textContent = passkey
    ? '利用できるアカウント'
    : kind === 'verify'
      ? '選択したログインのユーザー名'
      : 'このサイトのログイン';
  $('location').textContent = model.context;
  $('verb').textContent = passkey ? 'サインイン' : '入力する';
  if (passkey) {
    $('brandIcon').src = 'icons/porta.svg';
    $('brand').textContent = 'Porta';
    $('partner').textContent = 'パスキー';
    document.querySelector('.meta use').setAttribute('href', '#security');
  }
  let index = rows.length === 1 ? 0 : -1;
  const buttons = rows.map((row, i) => {
    const btn = $('row').content.firstElementChild.cloneNode(true);
    btn.querySelector('.title').textContent = row.title;
    btn.querySelector('.sub').textContent = row.subtitle;
    btn.onclick = () => select(i);
    btn.onkeydown = (e) => {
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const shown = buttons.filter((b) => !b.hidden);
      const target =
        shown[(shown.indexOf(btn) + (e.key === 'ArrowUp' ? -1 : 1) + shown.length) % shown.length];
      target.focus();
      target.click();
    };
    $('rows').append(btn);
    return btn;
  });
  function select(next) {
    index = next;
    buttons.forEach((btn, i) => btn.setAttribute('aria-checked', String(i === next)));
    $('confirm').disabled = index < 0;
  }
  function filter() {
    const q = $('search').value.trim().toLowerCase();
    buttons.forEach(
      (btn, i) =>
        (btn.hidden = !(rows[i].title + ' ' + rows[i].subtitle).toLowerCase().includes(q)),
    );
    if (buttons[index]?.hidden) index = -1;
    select(index);
    const shown = buttons.filter((btn) => !btn.hidden);
    $('total').textContent = shown.length + ' 件';
    $('empty').hidden = !!shown.length;
  }
  $('search').hidden = rows.length < 5;
  $('search').oninput = filter;
  $('confirm').onclick = () => {
    if (index >= 0 && !buttons[index].hidden) send(index);
  };
  filter();
}
window.picker.onState((model) => {
  if (model.error) {
    $('error').textContent = model.error;
    return;
  }
  if (model.status) {
    status(model.status);
    return;
  }
  $('host').textContent = model.host;
  $('hostLine').hidden = !model.host;
  if (model.kind === 'provider') {
    $('headline').textContent = '1Password でパスキーを使う';
    $('providers').hidden = false;
    $('cancel').textContent = '再確認';
    $('cancel').onclick = () => send('check');
    status('checking');
  } else list(model);
  requestAnimationFrame(() => {
    send({ height: Math.ceil(document.querySelector('main').getBoundingClientRect().height) });
    document.body.classList.add('ready');
  });
});
