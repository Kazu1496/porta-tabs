const $ = (selector) => document.querySelector(selector);
const a = location.pathname === '/a';
const action = $('#action');
const result = $('#result');
$(a ? '#stepA' : '#stepB').className = 'on';
$('h1').textContent = a ? 'パスキーを登録' : '別のタブから認証';
$('#intro').textContent = a
  ? '1Password の画面でテスト用保管庫を選んでください。Windows Hello だけが出た場合はキャンセルしてください。'
  : 'タブ A で作成したテスト用パスキーを 1Password から選びます。認証後はタブ A に戻り、Cookie の表示を確認してください。';
action.textContent = a ? 'パスキーを作成' : 'パスキーで認証';
async function post(route, body = {}) {
  const r = await fetch('/' + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-porta': 'lab' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error();
  return r.json();
}
async function refresh() {
  try {
    const status = await post('status');
    $('#account').textContent = status.account;
    $('#cookie').textContent =
      'このタブのテスト用 Cookie　' + (status.cookie?.toUpperCase() || 'なし');
    action.disabled = a ? status.registered : !status.registered;
    $('#next').hidden = !a || !status.registered;
    if (a && status.registered) {
      action.hidden = true;
      if (!result.textContent)
        result.textContent = '登録済みです。すでにタブ B がある場合は、そちらに移動してください。';
    }
    if (!a && !status.registered) result.textContent = '先にタブ A で登録してください。';
    if (!a && status.registered && result.textContent.startsWith('先に')) result.textContent = '';
  } catch {
    action.disabled = true;
    result.textContent = '接続が終了しました。検証ツールを起動し直してください。';
  }
}
let active = false;
action.onclick = async () => {
  if (active) return;
  active = true;
  action.disabled = true;
  result.textContent = '選択を待っています…';
  try {
    const options = await post(a ? 'register-options' : 'auth-options');
    const key = a
      ? await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
        })
      : await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
        });
    const outcome = await post(a ? 'register' : 'authenticate', key.toJSON());
    const hint =
      outcome.hint === '1Password'
        ? '登録時の識別子は 1Password と一致しました。'
        : outcome.hint === 'other'
          ? '登録時の識別子は 1Password と異なります。'
          : '登録先を識別できません。選択した画面を確認してください。';
    result.textContent =
      (a
        ? '登録が完了しました。タブ B に移動してください。'
        : '本人確認と署名の検証に成功しました。') +
      '\n' +
      hint;
    if (!a)
      result.textContent +=
        '\n' +
        (outcome.sawA
          ? '認証前にタブ A の Cookie が見えました。'
          : '認証前にタブ A の Cookie は見えませんでした。');
  } catch (e) {
    result.textContent =
      e.name === 'NotAllowedError'
        ? 'キャンセルまたはタイムアウトしました。'
        : '検証できませんでした。対応ブラウザと拡張の設定を確認してください。';
  } finally {
    active = false;
    await refresh();
  }
};
window.onfocus = () => {
  if (!active) refresh();
};
refresh();
