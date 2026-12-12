'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { profile } = require('./onepassword');
const { validate } = require('../app/model');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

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
class Store {
  constructor(root) {
    this.file = path.join(root, 'tabs.json');
    this.base = path.join(root, 'TabData');
    fs.mkdirSync(this.base, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(this.base).isSymbolicLink()) throw Error('Invalid tab storage.');
    if (fs.existsSync(this.file)) {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.rows = data.rows;
      this.shared = data.shared;
    } else {
      // Import the previous launcher's bookmarks, never its browser data.
      const old = path.join(root, 'sessions.json');
      const initial = fs.existsSync(old) ? JSON.parse(fs.readFileSync(old, 'utf8')) : [];
      this.rows = initial
        .filter((r) => !r.temp)
        .map((r, i) => ({
          ...validate(r),
          group: [3, 4].includes(i) ? 'プライベート' : '仕事',
          id: randomUUID(),
          favorite: !!r.favorite,
        }));
      this.shared = { browser: '', showKey: true };
      this.save();
    }
    const ids = new Set();
    for (const r of this.rows) {
      if (!uuid.test(r.id) || ids.has(r.id)) throw Error('Invalid session ID');
      ids.add(r.id);
      validate(r);
    }
    // Chromium may still hold files at close. Reclaim only marked, unreferenced profiles at startup.
    for (const id of fs.readdirSync(this.base)) {
      if (!uuid.test(id) || ids.has(id)) continue;
      const dir = path.join(this.base, id);
      if (!fs.lstatSync(dir).isSymbolicLink() && fs.existsSync(path.join(dir, '.porta-tab')))
        fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  folder(id) {
    if (!uuid.test(id)) throw Error('Invalid session ID');
    const folder = path.join(this.base, id);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(folder).isSymbolicLink()) throw Error('Invalid session folder');
    if (!fs.existsSync(path.join(folder, '.porta-tab')))
      fs.writeFileSync(path.join(folder, '.porta-tab'), '', { flag: 'wx' });
    return folder;
  }
  save() {
    const data = { rows: this.rows.filter((r) => !r.temp), shared: this.shared };
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }
  change(op, id, data) {
    const row = this.rows.find((r) => r.id === id);
    if (op === 'settings') {
      if (!['', 'chrome', 'edge'].includes(data.browser)) throw Error('無効なブラウザです。');
      this.shared = {
        browser: data.browser,
        showKey: !!data.showKey,
        ...(data.autofill ? { autofill: profile(data.autofill) } : {}),
      };
    } else if (op === 'edit' || op === 'add') {
      const fields = validate(data);
      fields.group = data.group?.trim().slice(0, 28) || '未分類';
      if (
        this.rows.some(
          (r) =>
            r.id !== id &&
            r.group === fields.group &&
            r.service === fields.service &&
            r.name === fields.name,
        )
      )
        throw Error('このサービスでは同じ名前が使われています。');
      if (op === 'add') this.rows.push({ ...fields, id: randomUUID(), favorite: false });
      else if (row) {
        if (row.url && new URL(row.url).origin !== new URL(fields.url).origin) delete row.icon;
        Object.assign(row, fields, { temp: false });
      } else throw Error('タブは閉じられました。');
    } else if (op === 'favorite' && row) row.favorite = !row.favorite;
    else if (op === 'delete' && row) this.rows = this.rows.filter((r) => r !== row);
    else throw Error('セッションが見つかりません。');
    this.save();
  }
}
module.exports = { Store, address, safe, destination };
