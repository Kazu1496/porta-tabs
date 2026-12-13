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
    'Porta では有効状態を確認できません',
    '設定がオフとは限りません。Windows で 1Password がオンなら、再設定は不要です。',
  ],
};
function status(id, code) {
  const steps =
    id === 'disabled'
      ? [
          '最新の Windows 11 と MSIX 版 1Password を使い、1Password の「自動入力」でパスキーの候補をオンにします。',
          'Windows の「パスキー」→「詳細オプション」で 1Password をオンにして、ここで「再確認」を押します。',
        ]
      : [
          '1Password に対象アカウントのパスキーがあることを確認し、サイトの最初のログイン画面を開きます。',
          'パスワードを入力する前に「パスキーでサインイン」を選び、Windows の候補から 1Password を選びます。',
        ];
  $('providers').dataset.state = id;
  [$('state').textContent, $('help').textContent] = states[id];
  $('diagnostic').hidden = !code;
  $('diagnostic').textContent = code ? '診断コード　' + code : '';
  $('stepOne').textContent = steps[0];
  $('stepTwo').textContent = steps[1];
  $('error').textContent = '';
  const action = id === 'disabled' ? 'settings' : id === 'locked' ? 'unlock' : 'cancel';
  $('settings').hidden = !['unknown', 'unsupported', 'timeout', 'helper'].includes(id);
  $('verb').textContent = {
    cancel: '閉じる',
    unlock: '1Password を開く',
    settings: 'Windows の設定を開く',
  }[action];
  $('cancel').disabled = $('confirm').disabled = id === 'checking';
  $('confirm').onclick = () => send(action);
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
    $('settings').onclick = () => send('settings');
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
