'use strict';

const field = document.querySelector('#destination');
const address = document.querySelector('#address');
const button = document.querySelector('#entry button');
const controls = [field, address, button, document.querySelector('#keep'), document.querySelector('#newSite')].filter(Boolean);
const root = document.documentElement;
if (address) {
  const drawer = document.querySelector('#drawer');
  function menu(open) {
    root.classList.toggle('menu', open);
    drawer.setAttribute('aria-expanded', String(open));
  }
  drawer.onclick = () => menu(true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') menu(false); });
  document.addEventListener('click', event => {
    if (!event.target.closest('#strip,#drawer')) menu(false);
  });
  for (const [action, available] of [['back', navigation.canGoBack], ['forward', navigation.canGoForward]]) {
    const control = document.getElementById(action);
    control.disabled = !available;
    control.onclick = () => history[action]();
  }
  document.querySelector('#reload').onclick = () => location.reload();
}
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
  for (const control of controls) control.disabled = true;
  delete statusLine.dataset.ready;
  statusLine.dataset.blocked = '';
  statusLine.textContent = blocked;
}

async function start() {
  const cover = address ? null : document.querySelector('#startup');
  const timeout = cover && setTimeout(() => { cover.hidden = true; }, 15000);
  try {
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const state = await check();
      if (state === 'ready') {
        for (const control of controls) control.disabled = false;
        statusLine.dataset.ready = '';
        // Signal readiness to the native panel only after both cookie checks.
        document.title = root.dataset.title;
        statusLine.textContent = '個人用と仕事用の Cookie の分離を確認しました。同じセッションのタブはログイン状態を共有します。';
        return;
      }
      if (state !== 'wait') break;
      if (cover) cover.querySelector('[role=status]').hidden = false;
      await new Promise(resolve => setTimeout(resolve, 240));
    }
  } catch {} finally {
    if (cover) {
      clearTimeout(timeout);
      cover.hidden = true;
    }
  }
  lock();
}

let navigationRevision = 0;
document.addEventListener('visibilitychange', () => { navigationRevision++; });

async function openSite(value) {
  if (field.disabled) return;
  let url;
  try {
    url = destination(value);
  } catch (error) {
    errorLine.textContent = error.message;
    return;
  }
  const revision = ++navigationRevision;
  try {
    if (await check() === 'ready') {
      if (revision === navigationRevision && !document.hidden) location.assign(url);
      return;
    }
  } catch {}
  lock();
}
for (const input of [field, address].filter(Boolean)) {
  input.form.addEventListener('submit', event => {
    event.preventDefault();
    openSite(input.value);
  });
  input.addEventListener('input', () => { errorLine.textContent = ''; });
}
start();
