'use strict';
let snapshot = { tabs: [], current: null, shared: {} };
const folded = new Set(JSON.parse(localStorage.foldedGroups || '[]'));
function saveGroups() {
  localStorage.foldedGroups = JSON.stringify([...folded]);
}
const activeTab = () => snapshot.tabs.find((t) => t.id === snapshot.current);
const accent = ['#7ab4ff', '#bba2ff', '#ffad66', '#6fceae', '#f497b2', '#65cce0'];

function siteIcon(row, tab) {
  const src = tab?.icon || row.icon;
  if (src?.startsWith('data:image/png;base64,')) {
    const img = el('img', 'favicon');
    img.src = src;
    img.alt = '';
    return img;
  }
  return el('span', 'initial', Array.from(tab?.title || row.name || '?')[0].toUpperCase());
}
function drawStrip() {
  const strip = $('#tabs'),
    scroll = strip.scrollTop;
  const term = $('#quick').value.trim().toLowerCase();
  const groups = new Map();
  for (const row of rows) {
    const tab = snapshot.tabs.find((t) => t.id === row.id);
    const label = row.temp ? '一時タブ' : row.group || '未分類';
    const title = row.temp ? tab?.title || row.name : row.name;
    if (
      ![label, title, row.name, row.url, tab?.url, tab?.title]
        .join(' ')
        .toLowerCase()
        .includes(term)
    )
      continue;
    if (!groups.has(label)) groups.set(label, []);
    const line = el('div', 'site' + (row.id === snapshot.current ? ' chosen' : ''));
    const open = btn(title, null, () => run('switch', row.id), 'siteName');
    const badge = el('span', 'mini');
    badge.append(siteIcon(row, tab));
    open.replaceChildren(badge, el('span', 'siteTitle', title));
    open.title = [row.name, tab?.title || row.url].filter(Boolean).join(' · ');
    line.append(open);
    line.oncontextmenu = async (e) => {
      e.preventDefault();
      await run('home');
      await refresh();
      const item = rows.find((r) => r.id === row.id);
      if (item) edit(item);
    };
    if (tab) {
      line.style.setProperty('--accent', accent[row.theme]);
      line.classList.add('opened');
      line.append(btn('タブを閉じる', 'close', () => run('close', row.id), 'dismiss'));
    }
    groups.get(label).push(line);
  }
  strip.replaceChildren();
  for (const [name, items] of groups) {
    const heading = el('h3', '', name);
    heading.append(el('span', '', String(items.length)));
    const collapsed = !term && folded.has(name);
    const toggle = btn(
      name,
      null,
      () => {
        if (collapsed) folded.delete(name);
        else folded.add(name);
        saveGroups();
        drawStrip();
      },
      'fold',
    );
    toggle.replaceChildren(icon(collapsed ? 'right' : 'down'), heading);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    strip.append(toggle);
    if (!collapsed) strip.append(...items);
  }
  if (!groups.size) strip.append(el('p', 'noMatch', '該当するタブはありません'));
  strip.scrollTop = scroll;
}
async function run(op, id, data) {
  try {
    $('#notice').hidden = true;
    return await request(op, id, data);
  } catch (err) {
    if (!snapshot.current) {
      fail(err);
      return;
    }
    $('#notice').textContent = err.message;
    $('#notice').hidden = false;
    setTimeout(() => ($('#notice').hidden = true), 4500);
  }
}
function display(next, action) {
  const previous = snapshot;
  const before = activeTab();
  snapshot = next;
  const t = activeTab();
  const changed = previous.current !== next.current;
  document.body.classList.toggle('browsing', !!t);
  $('#home').classList.toggle('chosen', !t);
  $('#controls').hidden = !t;
  $('#blank').hidden = !t || (!!t.url && !t.error);
  $('#notice').hidden = true;
  if (t) {
    if (changed) document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    const input = $('#address');
    if (
      changed ||
      before?.url !== t.url ||
      action === 'selected' ||
      (action === 'address' && document.activeElement !== input)
    )
      input.value = t.url;
    $('#back').disabled = !t.back;
    $('#forward').disabled = !t.forward;
    $('#reload').disabled = !t.url;
    input.readOnly = !!t.popup;
    input.title = t.popup ? t.url : '';
    $('#closePopup').hidden = !t.popup;
    $('#keep').hidden = !t.temp || t.popup;
    $('#key').hidden = !next.shared.showKey;
    $('#key').title = next.shared.autofill
      ? '1Password で自動入力'
      : '1Password デスクトップアプリを開く';
    $('#outside').hidden = !next.shared.browser || t.popup;
    $('#outside').disabled = !t.url.startsWith('https://');
    $('#bar').classList.toggle('waiting', t.loading);
    $('#blank h2').textContent = t.error ? '接続できません' : '新しい独立タブ';
    $('#blank p').textContent = t.error || 'このタブの Cookie はほかのタブと共有されません。';
    if (changed) $('#destination').value = '';
    if (action === 'address') {
      input.focus();
      input.select();
    }
  } else if (action === 'address') {
    $('#keywords').focus();
    $('#keywords').select();
  }
  if (action === 'quick') {
    $('#quick').focus();
    $('#quick').select();
  }
  if (action === 'changed' || changed || previous.tabs.length !== next.tabs.length) {
    if (changed && t) {
      $('#quick').value = '';
      const group = t.temp ? '一時タブ' : rows.find((r) => r.id === t.id)?.group || '未分類';
      if (folded.delete(group)) saveGroups();
    }
    refresh().then(() => {
      if (changed) $('#tabs .chosen')?.scrollIntoView({ block: 'nearest' });
    });
  } else if (action === 'icon') {
    drawStrip();
    if (!t) schedule();
  } else if (next.tabs.some((tab, i) => tab.title !== previous.tabs[i]?.title)) drawStrip();
}
async function showSettings() {
  const choices = await run('available');
  if (!choices) return;
  const select = $('#companion');
  select.replaceChildren(new Option('使用しない（Porta 内で開く）', ''));
  for (const b of choices) select.add(new Option(browserNames[b], b));
  select.value = choices.includes(snapshot.shared.browser) ? snapshot.shared.browser : '';
  $('#showKey').checked = snapshot.shared.showKey;
  select.onchange = () => {
    $('#store').hidden = !select.value;
  };
  select.onchange();
  const platform = await request('platform');
  $('#passkeyGuide').textContent =
    platform === 'win32'
      ? 'Windows の設定で 1Password を有効にすると、対応サイトでパスキーの保存先やサインイン方法に選べます。パスワードの自動入力とは別の設定です。'
      : 'この Mac 配布版では内蔵タブから 1Password のパスキーを利用できません。必要な場合は下の公式拡張を設定してください。';
  $('#passkeySettings').hidden = platform !== 'win32';
  const config = snapshot.shared.autofill;
  $('#useFill').checked = !!config;
  $('#account').value = config?.account || '';
  $('#fillConfig').hidden = !config;
  $('#vault').replaceChildren();
  if (config) $('#vault').add(new Option(config.label || '設定済みの保管庫', config.vault));
  $('#vaultLabel').hidden = !config;
  $('#vaultStatus').textContent = '';
  $('#externalOptions').open = !!select.value;
  $('#setup').showModal();
  $('#setup').scrollTop = 0;
}
async function apply(install) {
  const autofill = $('#useFill').checked
    ? {
        account: $('#account').value,
        vault: $('#vault').value,
        label: $('#vault').selectedOptions[0]?.textContent,
      }
    : null;
  if (autofill && !autofill.vault) {
    $('#vaultStatus').textContent = '先に保管庫を選択してください。';
    $('#connectVaults').focus();
    return;
  }
  $('#setup').close();
  try {
    await request('settings', null, {
      autofill,
      browser: $('#companion').value,
      showKey: $('#showKey').checked,
    });
    if (install) await request('install');
  } catch (e) {
    fail(e);
  }
}
if (desktop) {
  $('#chrome').hidden = false;
  $('#webSearch').onsubmit = (e) => {
    e.preventDefault();
    const value = $('#keywords').value.trim();
    if (value) {
      run('search', null, { url: value });
      $('#keywords').value = '';
    }
  };

  desktop.onTabs(display);
  $('#home').onclick = () => run('home');
  $('#plus').onclick = () => run('temp');
  $('#newSite').onclick = async () => {
    await run('home');
    edit();
  };
  $('#quick').oninput = drawStrip;
  $('#quick').onkeydown = (e) => {
    if (e.key === 'Enter') $('#tabs .siteName')?.click();
  };
  $('#preferences').onclick = async () => {
    await run('home');
    await showSettings();
  };
  $('#password').onclick = showSettings;
  $('#launchKey').onclick = () => {
    $('#setup').close();
    run('password');
  };
  $('#key').onclick = async () => {
    if (!snapshot.shared.autofill) return run('password');
    const key = $('#key');
    key.disabled = true;
    key.classList.add('connecting');
    try {
      await run('fill', snapshot.current);
    } finally {
      key.disabled = false;
      key.classList.remove('connecting');
    }
  };
  request('platform')
    .then((platform) => {
      $('#passkeyButton').hidden = platform !== 'win32';
    })
    .catch(fail);
  $('#passkeyButton').onclick = $('#passkeySettings').onclick = () => run('passkeySettings');
  $('#useFill').onchange = () => {
    $('#fillConfig').hidden = !$('#useFill').checked;
    if ($('#useFill').checked) {
      $('#showKey').checked = true;
      $('#account').focus();
    }
  };
  $('#account').oninput = () => {
    $('#vault').replaceChildren();
    $('#vaultLabel').hidden = true;
    $('#vaultStatus').textContent = '';
  };
  $('#connectVaults').onclick = async () => {
    const account = $('#account').value.trim();
    const controls = ['#account', '#connectVaults', '#apply', '#store'].map($);
    controls.forEach((c) => (c.disabled = true));
    const feedback = $('#vaultStatus');
    feedback.textContent = '1Password で接続を承認してください…';
    try {
      const vaults = await request('vaults', null, account);
      if (!$('#setup').open || $('#account').value.trim() !== account) return;
      const select = $('#vault');
      const previous = select.value;
      select.replaceChildren(
        new Option('保管庫を選択', ''),
        ...vaults.map((v) => new Option(v.title, v.id)),
      );
      if (vaults.some((v) => v.id === previous)) select.value = previous;
      else if (vaults.length === 1) select.selectedIndex = 1;
      $('#vaultLabel').hidden = !vaults.length;
      feedback.textContent = vaults.length ? '' : '利用できる保管庫がありません。';
      select.focus();
    } catch (e) {
      feedback.textContent = e.message;
    } finally {
      controls.forEach((c) => (c.disabled = false));
    }
  };
  $('#closePopup').onclick = () => run('closePopup', snapshot.current);
  $('#outside').onclick = () => run('external');
  $('#apply').onclick = () => apply(false);
  $('#store').onclick = () => apply(true);
  for (const op of ['back', 'forward', 'reload'])
    $('#' + op).onclick = () => run(op, snapshot.current);
  for (const form of ['bar', 'entry'])
    $('#' + form).onsubmit = (e) => {
      e.preventDefault();
      run('navigate', snapshot.current, { url: e.currentTarget.querySelector('input').value });
    };
  $('#address').onfocus = (e) => e.target.select();
  $('#address').onblur = (e) => {
    e.target.value = activeTab()?.url || '';
  };
  $('#address').onkeydown = (e) => {
    if (e.key === 'Escape') e.target.blur();
  };
  $('#keep').onclick = async () => {
    const id = snapshot.current;
    await run('home');
    await refresh();
    const row = rows.find((r) => r.id === id);
    if (row) {
      edit(row);
      editor.addEventListener(
        'close',
        () => {
          if (!snapshot.current && snapshot.tabs.some((t) => t.id === id)) run('select', id);
        },
        { once: true },
      );
    }
  };
  request('state')
    .then((state) => display(state, 'changed'))
    .catch(fail);
}
