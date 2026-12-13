'use strict';

const field = document.querySelector('input');
const button = document.querySelector('button');
const statusLine = document.querySelector('#status');
const errorLine = document.querySelector('#error');
const slot = document.documentElement.dataset.slot;
const blocked = 'Cookie の分離を確認できません。ログインせず、Porta を完全に終了してから開き直してください。';

function destination(input) {
  const text = input.trim();
  if (!text) throw Error('検索語か URL を入力してください。');
  if (/^[a-z][\w+.-]*:/i.test(text) || (!/\s/.test(text) && /[.@。]/.test(text))) {
    try {
      const url = new URL(/^[a-z][\w+.-]*:/i.test(text) ? text : 'https://' + text);
      if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch {}
    throw Error('認証情報を含まない HTTPS の URL を入力してください。');
  }
  return 'https://www.google.com/search?q=' + encodeURIComponent(text);
}

async function check() {
  const result = await fetch('/check/' + slot, {
    method: 'POST', headers: { 'X-Porta-Check': '1' }, signal: AbortSignal.timeout(4000),
  });
  if (!result.ok) throw Error();
  return result.text();
}

function lock() {
  field.disabled = button.disabled = true;
  delete statusLine.dataset.ready;
  statusLine.dataset.blocked = '';
  statusLine.textContent = blocked;
}

async function start() {
  try {
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const state = await check();
      if (state === 'ready') {
        field.disabled = button.disabled = false;
        statusLine.dataset.ready = '';
        statusLine.textContent = '✓  起動時の Cookie 分離を確認しました';
        return;
      }
      if (state !== 'wait') break;
      await new Promise(resolve => setTimeout(resolve, 240));
    }
  } catch {}
  lock();
}

document.querySelector('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (field.disabled) return;
  let url;
  try {
    url = destination(field.value);
  } catch (error) {
    errorLine.textContent = error.message;
    return;
  }
  try {
    if (await check() === 'ready') return location.assign(url);
  } catch {}
  lock();
});
field.addEventListener('input', () => { errorLine.textContent = ''; });
start();
