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
  checking: ['1Password を確認中…', 'Windows にパスキー管理サービスの状態を問い合わせています。'],
  enabled: [
    '1Password はオンです',
    'Windows の設定は完了しています。サイトに戻り、パスキーでのサインインをお試しください。',
  ],
  detected: [
    '1Password を検出しました',
    'Windows の候補に 1Password があるか、サイトのログイン画面で確認してください。',
  ],
  locked: [
    '1Password はロックされています',
    '1Password を開いてロックを解除し、この画面で「再確認」を押してください。',
  ],
  disabled: ['1Password はオフです', 'Windows のパスキー設定で 1Password がオフになっています。'],
  missing: [
    'Windows の一覧に 1Password がありません',
    '設定がオンでも、一覧に表示されないことがあります。',
  ],
  unsupported: [
    '自動確認に未対応の環境です',
    'Windows の設定がオンなら、再設定は不要です。サイトでそのままパスキーを試せます。',
  ],
  timeout: [
    'Windows の応答がありません',
    '少し待ってから「再確認」を押してください。パスキーでのログインはそのまま試せます。',
  ],
  helper: [
    'Porta の確認ツールを起動できません',
    'Porta の配布ファイルや実行権限を確認してください。Windows の設定をやり直す必要はありません。',
  ],
  unknown: [
    '有効かどうかを取得できませんでした',
    '設定がオフとは限りません。すでにオンなら、サイトに戻ってパスキーでのログインを試してください。',
  ],
};
function status(id, code) {
  const ready = id === 'enabled' || id === 'detected';
  const setup = id === 'disabled' || id === 'missing';
  const steps = setup
    ? [
        '最新の Windows 11 と MSIX 版 1Password を使い、1Password の「自動入力」でパスキーの候補をオンにします。',
        'Windows の「パスキー」→「詳細オプション」で 1Password をオンにして、ここで「再確認」を押します。',
      ]
    : [
        '1Password で対象のサイトのログイン項目を開き、パスキーが保存されているか確認します。',
        'サイトで「パスキーでサインイン」を選びます。1Password を選んだ後の Windows Hello は本人確認の場合があります。',
      ];
  $('providers').dataset.state = id;
  [$('state').textContent, $('help').textContent] = states[id];
  $('diagnostic').hidden = !code;
  $('diagnostic').textContent = code ? '診断コード　' + code : '';
  $('stepOne').textContent = steps[0];
  $('stepTwo').textContent = steps[1];
  $('error').textContent = '';
  $('verb').textContent = ready
    ? '閉じる'
    : id === 'locked'
      ? '1Password を開く'
      : 'Windows の設定を開く';
  $('cancel').disabled = $('confirm').disabled = id === 'checking';
  $('confirm').onclick = () => send(ready ? 'cancel' : id === 'locked' ? 'unlock' : 'settings');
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
    status(model.status, model.code);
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
    send({
      height:
        model.kind === 'provider'
          ? 565
          : Math.ceil(document.querySelector('main').getBoundingClientRect().height),
    });
    document.body.classList.add('ready');
  });
});
