'use strict';

// Section IDs are presentation metadata. They never select a storage partition.
const PortaSections = (() => {
  const saved = /^porta:saved:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  function defaults() {
    return {
      list: [
        {id:'work', name:'仕事'},
        {id:'private', name:'プライベート'},
        {id:'other', name:'その他のタブ'},
      ],
      slots: {a:'private', b:'work'},
    };
  }

  function read(value) {
    if (!Array.isArray(value?.list) || !value.list.some(s => s?.id === 'other') ||
        !value.list.every(s => typeof s?.id === 'string' && s.id && typeof s.name === 'string' && s.name.trim()) ||
        new Set(value.list.map(s => s.id)).size !== value.list.length) return defaults();
    const slots = {};
    for (const slot of ['a','b', ...Object.keys(value.slots || {}).filter(key => saved.test(key))]) {
      const id = value.slots?.[slot];
      slots[slot] = value.list.some(s => s.id === id) ? id : 'other';
    }
    return {list:value.list.map(({id,name}) => ({id,name})), slots};
  }

  function change(value, action) {
    const layout = read(value);
    const {list,slots} = layout;
    const {type,id} = action;
    const index = list.findIndex(s => s.id === id);
    if (type !== 'add' && index < 0) throw Error('セクションが見つかりません。');
    if (type === 'move') {
      if (!['a','b'].includes(action.slot) && !saved.test(action.slot)) throw Error('保存タブが見つかりません。');
      slots[action.slot] = id;
    } else if (type === 'delete') {
      if (id === 'other') throw Error('新しいタブの移動先は削除できません。');
      list.splice(index, 1);
      for (const slot of Object.keys(slots)) if (slots[slot] === id) slots[slot] = 'other';
    } else {
      if (!['add','edit'].includes(type) || !id || (type === 'add' && index >= 0)) throw Error('操作をやり直してください。');
      const name = action.name.trim();
      const key = text => text.normalize('NFKC').toLowerCase();
      if (!name || name.length > 24) throw Error('名前を1〜24文字で入力してください。');
      if (key(name) === '保存したサイト' || list.some(s => s.id !== id && key(s.name) === key(name)))
        throw Error('別の名前を入力してください。');
      if (index >= 0) list.splice(index, 1);
      list.splice(action.position, 0, {id,name});
    }
    return layout;
  }

  function groups(layout, session, rows) {
    const groups = new Map(layout.list.map(s => [s.id, []]));
    for (const row of rows) {
      const id = row.slot || row.persistent ? layout.slots[row.slot || row.tabId] : session['section:' + row.tabId];
      (groups.get(id) || groups.get('other')).push(row);
    }
    return layout.list.map(section => ({...section, rows:groups.get(section.id)}));
  }

  return {defaults, read, change, groups};
})();
if (typeof module !== 'undefined') module.exports = PortaSections;
