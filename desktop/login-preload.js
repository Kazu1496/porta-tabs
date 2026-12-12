'use strict';
// No contextBridge or web-facing messages. A port is supplied only after the
// user presses the trusted 1Password toolbar button in the main application.
const { ipcRenderer } = require('electron');
function visible(field) {
  if (
    !field.isConnected ||
    field.readOnly ||
    field.disabled ||
    field.closest('[inert],[hidden],[aria-hidden="true"]')
  )
    return false;
  if (!field.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const box = field.getBoundingClientRect();
  return (
    box.width > 10 &&
    box.height > 8 &&
    document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === field
  );
}
function login() {
  const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
  const passwords = inputs.filter((f) => f.type === 'password');
  if (passwords.length > 1 || inputs.some((f) => f.autocomplete.includes('new-password')))
    return {};
  const password = passwords[0];
  const names = inputs.filter(
    (f) =>
      ['email', 'text', 'tel'].includes(f.type) &&
      !f.autocomplete.includes('one-time-code') &&
      (!password || f.form === password.form) &&
      (f.type === 'email' ||
        /\b(username|email)\b/i.test(f.autocomplete) ||
        /^(username|user|email|login|loginid|identifier|user_email|user_login)$/i.test(
          f.name || f.id,
        )),
  );
  if (names.length > 1) return {};
  const username = names[0];
  if (!username && !password) return {};
  const form = (password || username).form;
  if (form) {
    const submits = Array.from(
      document.querySelectorAll('button[formaction],input[formaction]'),
    ).filter((s) => s.form === form);
    if (
      [form.action, ...submits.map((s) => s.formAction)].some(
        (a) => new URL(a).origin !== location.origin,
      )
    )
      return {};
    if (password && form.method === 'get' && (password.name || form.hasAttribute('method')))
      return {};
    if (
      password &&
      Array.from(document.querySelectorAll('[formmethod]')).some(
        (s) => s.form === form && s.formMethod === 'get',
      )
    )
      return {};
  }
  return { username, password };
}
ipcRenderer.on('porta:fill', (event, url) => {
  const port = event.ports[0];
  const valid = () =>
    window === window.top &&
    window.isSecureContext &&
    location.protocol === 'https:' &&
    url === location.href &&
    document.visibilityState === 'visible';
  if (!valid()) {
    port.close();
    return;
  }
  let targets;
  try {
    targets = login();
  } catch {
    targets = {};
  }
  port.onmessage = ({ data }) => {
    let filled = false;
    try {
      for (const key of ['username', 'password']) {
        const field = targets[key];
        if (!field || !data[key] || !valid() || login()[key] !== field) continue;
        field.value = data[key];
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        filled = true;
      }
    } finally {
      port.postMessage({ filled });
      port.close();
    }
  };
  port.postMessage({ username: !!targets.username, password: !!targets.password });
});
