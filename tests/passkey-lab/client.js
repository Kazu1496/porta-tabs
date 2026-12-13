const $ = (selector) => document.querySelector(selector);
const a = location.pathname === '/a';
const action = $('#action');
const result = $('#result');
const guide = $('#guide');
const judgments = {
  shared: ['共有を検出', '一方の Cookie がもう一方のタブに届きました。'],
  isolated: ['分離を確認', 'B で認証した後も、A と B にそれぞれの Cookie が残っています。'],
  'return-to-a': ['A で確認待ち', '最初のタブ A に戻ると、分離の判定が表示されます。'],
  unknown: ['判定できません', 'Cookie の保存を確認できません。B を確認してから A に戻ってください。'],
};
$(a ? '#stepA' : '#stepB').className = 'on';
document.title = (a ? 'A 登録' : 'B 認証') + ' | Porta パスキー検証';
$('h1').textContent = a ? 'パスキーを登録' : '別のタブから認証';
$('#intro').textContent = a
  ? '1Password の画面でテスト用保管庫を選んでください。Windows Hello だけが出た場合はキャンセルしてください。'
  : 'タブ A で作成したテスト用パスキーを 1Password から選んでください。';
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

function render({ account, registered, cookie, paired, hint, isolation }) {
  $('#account').textContent = account;
  $('#cookie').textContent = 'このタブのテスト用 Cookie　' + (cookie?.toUpperCase() || 'なし');
  $('#checks').hidden = !registered;
  $('#next').hidden = !a || !registered || paired || !!isolation;
  action.hidden = (a && registered) || !!isolation;
  action.disabled = action.hidden || (!a && !registered);
  if (!registered) {
    guide.textContent = a ? '' : '先にタブ A で登録してください。';
    return;
  }
  $('#signature').textContent = isolation ? '検証成功' : '認証待ち';
  $('#provider').textContent =
    hint === '1Password' ? '1Password と一致' : hint === 'other' ? '1Password と異なる' : '非公開・不明';
  $('#isolation').dataset.state = isolation || 'waiting';
  $('#isolation').textContent = isolation ? judgments[isolation][0] : '認証待ち';
  if (isolation) {
    $('h1').textContent = 'パスキーの検証結果';
    $('#intro').textContent =
      '登録と認証の両方で 1Password を選んだか、画面の表示と照らし合わせてください。';
    result.textContent = '本人確認と署名の検証に成功しました。';
    guide.textContent = judgments[isolation][1];
  } else if (a) {
    result.textContent = '登録が完了しました。';
    guide.textContent = paired
      ? '起動時に開いたタブ B に切り替えてください。'
      : 'すでにタブ B がある場合は、そちらに移動してください。';
  } else {
    guide.textContent = '';
  }
}

let active = false;
let generation = 0;
let retry;
async function refresh() {
  if (active) return;
  clearTimeout(retry);
  const request = ++generation;
  try {
    const status = await post('status', { view: a ? 'a' : 'b' });
    if (request !== generation) return;
    render(status);
    // Embedded views can be shown without a focus or visibility change.
    // Poll only while waiting for the other tab to finish its step.
    const waiting = a
      ? status.registered && (!status.isolation || status.isolation === 'unknown')
      : !status.registered;
    if (waiting) retry = setTimeout(refresh, 1500);
  } catch {
    if (request !== generation) return;
    action.disabled = true;
    $('#next').hidden = $('#checks').hidden = true;
    guide.textContent = '';
    result.textContent = '接続が終了しました。検証ツールを起動し直してください。';
  }
}
action.onclick = async () => {
  if (active) return;
  active = true;
  clearTimeout(retry);
  generation++;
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
    await post(a ? 'register' : 'authenticate', key.toJSON());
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
window.onfocus = refresh;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
refresh();
