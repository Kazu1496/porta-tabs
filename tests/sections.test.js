const {test} = require('node:test');
const assert = require('node:assert/strict');
const {read, defaults, change, groups} = require('../browser/sections');

for (const [name, action] of Object.entries({
  empty:{type:'edit',id:'work',name:'  '},
  duplicate:{type:'edit',id:'work',name:' プライベート '},
  reserved:{type:'add',id:'test',name:'保存したサイト'},
  tooLong:{type:'add',id:'test',name:'タ'.repeat(25)},
  missing:{type:'edit',id:'missing',name:'開発'},
  fallback:{type:'delete',id:'other'},
  collision:{type:'add',id:'work',name:'開発'},
  unknownSlot:{type:'move',id:'work',slot:'temp'},
  unknownSection:{type:'move',id:'bad',slot:'a'},
})) {
  test('section edit rejects ' + name, () => {
    const original = defaults();
    assert.throws(() => change(original, action));
    assert.deepEqual(original, defaults());
  });
}

for (const invalid of [null, {}, {list:[]}, {list:[{id:'other'}]}, {list:defaults().list.concat(defaults().list)}]) {
  test('invalid layout uses defaults ' + JSON.stringify(invalid).slice(0,35), () => {
    assert.deepEqual(read(invalid), defaults());
  });
}

test('section identity survives renaming, reordering, and a restart', () => {
  let layout = change(defaults(), {type:'add',id:'project',name:' Project ',position:0});
  assert.equal(layout.list[0].name, 'Project');
  assert.throws(() => change(layout, {type:'add',id:'new',name:'ＰＲＯＪＥＣＴ',position:0}));
  layout = change(layout, {type:'move',id:'project',slot:'b'});
  layout = change(layout, {type:'edit',id:'project',name:'開発',position:2});
  assert.equal(layout.list[2].name, '開発');
  const rows = [{slot:'a'}, {slot:'b'}, {tabId:321}, {tabId:654}];
  const session = {'section:321':'project'};
  const sorted = groups(layout, session, rows);
  assert.deepEqual(sorted[2].rows, [rows[1],rows[2]]);
  assert.deepEqual(groups(read(JSON.parse(JSON.stringify(layout))), {}, rows)[2].rows, [rows[1]]);
  const removed = change(layout, {type:'delete',id:'project'});
  assert.equal(removed.slots.b, 'other');
  const result = groups(removed, session, rows);
  assert.deepEqual(result.find(g => g.id === 'other').rows, rows.slice(1));
  assert.equal(result.flatMap(g => g.rows).length, rows.length);
  assert.deepEqual(result.find(g => g.id === 'private').rows, [rows[0]]);
});
