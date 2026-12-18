'use strict';

function createSectionEditor({layout, reveal, explain, names, findSession, automaticName}) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#sectionEditor');
  const form = $('#sectionForm');
  const name = $('#sectionName');
  const position = $('#sectionPosition');
  const picker = $('#moveTab');
  const sessionsOnly = document.documentElement.classList.contains('withBar');
  let dragged = null;

  // A second Porta window can edit the same layout. Read the latest version
  // inside the lock and only update the section data, never links or tab IDs.
  async function apply(action) {
    const destination = await navigator.locks.request('porta-sections', async () => {
      const saved = (await chrome.storage.local.get('sections')).sections;
      const current = PortaSections.read(saved || (sessionsOnly && layout()));
      if (action.type === 'move' && !action.slot) {
        if (!current.list.some(s => s.id === action.id)) throw Error('移動先が見つかりません。');
        await chrome.storage.session.set({['section:' + action.tabId]: action.id});
      } else {
        const next = PortaSections.change(current, action);
        await chrome.storage.local.set({sections:next});
      }
      return action.type === 'delete' ? 'other' : action.id;
    });
    await reveal(destination);
  }

  function edit(section) {
    const {list} = layout();
    const isDefault = section?.id === 'other';
    $('#sectionTitle').textContent = section ? 'セクションを編集' : 'セクションを追加';
    name.value = section?.name || '';
    position.replaceChildren();
    for (let i = 0; i < list.length + (section ? 0 : 1); i++) {
      position.add(new Option((i + 1) + ' 番目', String(i)));
    }
    position.selectedIndex = section ? list.findIndex(s => s.id === section.id) : list.length;
    const hint = $('#sectionHint');
    hint.textContent = isDefault ? (sessionsOnly ? '移動先のないセッションはここに入ります。' : '新しいタブはここに入ります。') : '';
    const save = $('#commitSection');
    save.textContent = section ? '保存' : '追加';
    save.classList.remove('danger');
    $('#sectionError').textContent = '';
    $('#deleteSection').hidden = !section || isDefault;
    for (const label of form.querySelectorAll('label')) label.hidden = false;
    let deleting = false;
    $('#deleteSection').onclick = () => {
      deleting = true;
      $('#sectionTitle').textContent = 'セクションを削除';
      const other = list.find(s => s.id === 'other');
      hint.textContent = '「' + section.name + '」を削除しますか？ タブは閉じずに「' + other.name + '」へ移します。';
      $('#deleteSection').hidden = true;
      $('#sectionError').textContent = '';
      for (const label of form.querySelectorAll('label')) label.hidden = true;
      save.textContent = '削除する';
      save.classList.add('danger');
      $('#cancelSection').focus();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        await apply({
          type:deleting ? 'delete' : section ? 'edit' : 'add',
          id:section?.id || crypto.randomUUID(), name:name.value, position:position.selectedIndex,
        });
        dialog.close();
      } catch (error) {
        $('#sectionError').textContent = error.message;
      } finally {
        save.disabled = false;
      }
    };
    dialog.showModal();
    name.select();
  }

  async function move(row, id) {
    try {
      await apply({type:'move', id, slot:row.persistent ? row.tabId : row.slot, tabId:row.tabId});
    } catch {
      explain('移動できませんでした', 'タブと移動先を確認して、もう一度お試しください。');
    }
  }
  function rename(row) {
    const id = row.tabId;
    const current = findSession(id);
    if (!current) return;
    const dialog = $('#sessionEditor'), input = $('#sessionName');
    const reset = $('#resetSession'), save = $('#commitSession');
    const alias = names.get(id);
    input.value = alias || automaticName(current).slice(0, input.maxLength).replace(/[\ud800-\udbff]$/, '');
    reset.hidden = !alias;
    $('#sessionHint').textContent = (alias ? '「自動に戻す」でページタイトルに連動します。'
      : '保存するとページを切り替えても名前が変わりません。') +
      (current.slot || current.persistent ? '固定した名前は次回も残ります。' : '一時セッションの名前は終了時に消えます。');
    $('#sessionError').textContent = '';
    async function commit(value) {
      if (save.disabled) return;
      if (!findSession(id)) {
        $('#sessionError').textContent = 'このセッションは閉じられました。';
        return;
      }
      reset.disabled = save.disabled = true;
      try {
        await names.save(id, value);
        dialog.close();
      } catch (error) {
        $('#sessionError').textContent = error.message;
        input.focus();
      } finally {
        reset.disabled = save.disabled = false;
      }
    }
    $('#sessionForm').onsubmit = event => {
      event.preventDefault();
      commit(input.value);
    };
    $('#cancelSession').onclick = () => dialog.close();
    reset.onclick = () => commit(null);
    dialog.showModal();
    input.select();
  }

  function choose(row, current) {
    const editable = sessionsOnly && row.known;
    $('#moveTitle').textContent = editable ? 'セッションの設定' : 'セクションを移動';
    $('#movingTab').textContent = row.caption || row.label;
    $('#renameSession').hidden = $('#moveHeading').hidden = !editable;
    $('#renameSession').onclick = editable ? () => {
      picker.close();
      rename(row);
    } : null;
    const options = $('#destinations');
    options.replaceChildren();
    for (const section of layout().list) {
      const button = document.createElement('button');
      button.textContent = section.name;
      button.disabled = section.id === current;
      button.onclick = () => {
        picker.close();
        move(row, section.id);
      };
      options.append(button);
    }
    picker.showModal();
  }

  function draggable(line, row) {
    line.draggable = true;
    line.ondragstart = event => {
      dragged = row;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-porta-tab', 'move');
      line.classList.add('moving');
    };
    line.ondragend = () => {
      dragged = null;
      line.classList.remove('moving');
      for (const group of document.querySelectorAll('.dropTarget')) group.classList.remove('dropTarget');
    };
  }
  function dropTarget(group, id) {
    group.ondragover = event => {
      if (!dragged) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      group.classList.add('dropTarget');
    };
    group.ondragleave = event => {
      if (!group.contains(event.relatedTarget)) group.classList.remove('dropTarget');
    };
    group.ondrop = event => {
      if (!dragged) return;
      event.preventDefault();
      group.classList.remove('dropTarget');
      move(dragged, id);
      dragged = null;
    };
  }

  $('#cancelMove').onclick = () => picker.close();
  $('#cancelSection').onclick = () => dialog.close();
  $('#addSection').hidden = false;
  $('#addSection').onclick = () => edit(null);
  return {edit, choose, rename, move, draggable, dropTarget};
}
