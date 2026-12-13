'use strict';
function address(input) {
  const value = String(input).trim();
  let u;
  try {
    u = new URL(/^[a-z][\w+.-]*:/i.test(value) ? value : 'https://' + value);
  } catch {}
  if (
    !u ||
    u.username ||
    u.password ||
    !(
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
  )
    throw Error('HTTPS のアドレスを入力してください。');
  return u.href;
}
function destination(input) {
  const value = String(input || '').trim();
  if (!value) throw Error('検索語か URL を入力してください。');
  // Do not turn explicit schemes or pasted credentials into search queries.
  if (
    /^[a-z][\w+.-]*:/i.test(value) ||
    (!/[\s]/.test(value) && (/[.@。]/.test(value) || value === 'localhost'))
  )
    return address(value);
  return 'https://www.google.com/search?q=' + encodeURIComponent(value);
}
function safe(url) {
  try {
    return address(url) === url;
  } catch {
    return false;
  }
}

function visiblePage(tab) {
  return tab?.popup || tab;
}

// Callback URLs can include one-time state. Keep it out of the application
// toolbar and tab search. The browser itself navigates to the complete URL.
function displayAddress(tab) {
  const page = visiblePage(tab);
  const url = page.wc.getURL() || page.initial;
  if (!tab.popup) return url;
  if (!safe(url)) return 'about:blank';
  return new URL(url).origin;
}

function preferences(session) {
  return {
    session,
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
    disableDialogs: true,
  };
}

// A normal link (including Shift+click) must keep opening in a new session.
// Only an explicit popup can stay within its opener's tab.
function opening({ url, disposition, features = '', postBody }) {
  const options = features.toLowerCase().split(',').map((s) => s.trim());
  const popup =
    disposition === 'new-window' &&
    options.some((s) => /^(popup(\s*=\s*(yes|1|true))?|(width|height)\s*=\s*\d+)$/.test(s)) &&
    !options.some((s) => /^(noopener|noreferrer)\b/.test(s));
  if (popup && (safe(url) || url === 'about:blank')) return 'popup';
  // Opening a new independent tab via loadURL would lose the form body.
  return safe(url) && !postBody ? 'independent' : 'deny';
}

module.exports = { visiblePage, displayAddress, preferences, opening, address, safe, destination };
