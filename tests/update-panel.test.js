'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {existsSync} = require('node:fs');
const {resolve} = require('node:path');
const {updateDetails, updateView} = require('../browser/compact.js');

for (const [platform, name, file] of [
  ['win32','Windows x64','Porta.cmd'],
  ['darwin','macOS arm64','Porta.command'],
  ['linux','Linux',undefined],
]) for (const packaged of [true, false]) {
  test('update instructions for ' + platform + ', packaged=' + packaged, () => {
    const result = updateDetails({platform, packaged, uiId:'a123456789ab',
      origin:'http://localhost:13579', homeTitles:{a:'private'}, url:'https://example.test/'});
    assert.equal(result.info, 'Porta 開発版 · ' + name + ' · ' + (packaged ? 'パッケージ版' : 'ソース版') +
      '\nChromium 156.0.8078.80\nUI ID a123456789ab');
    assert.equal(result.file, packaged ? undefined : file);
    if (result.file) {
      assert.ok(existsSync(resolve(__dirname, '..', result.file)));
      assert.match(result.note, /U .*Enter.*全7件合格/);
    }
    if (packaged && file) {
      assert.match(result.intro, /メニューで I/);
      assert.match(result.note, platform === 'win32' ? /セットアップ/ : /Porta\.app/);
    }
    if (packaged && !file) assert.match(result.intro, /自動更新は未対応/);
  });
}
test('unrecognized UI IDs never become clipboard content', () => {
  for (const uiId of ['secret', '123456789abc\nPRIVATE', undefined]) {
    assert.match(updateDetails({platform:'win32', uiId}).info, /UI ID 不明$/);
  }
});

for (const channel of ['main','release']) {
  test(channel + ' updates expose only version details and allow reversible scheduling', () => {
    const updates = {version:'0.7.1', token:'private', channel};
    const details = updateDetails({platform:'darwin', packaged:channel === 'release', updates});
    assert.match(details.info, /^Porta v0\.7\.1 /);
    assert.doesNotMatch(JSON.stringify(details), /private/);
    for (const [state, action] of Object.entries({
      idle:'check', current:'check', checking:'', available:'download', downloading:'',
      ready:'schedule', scheduled:'cancel', error:'check', offline:'status',
    })) {
      const view = updateView({state, target:'v1.2.3', message:'retry'}, updates, 'darwin');
      assert.equal(view.action, action);
      assert.equal(Boolean(view.button), Boolean(action));
      if (state === 'scheduled') assert.match(view.description, /⌘Q/);
      if (state === 'error') assert.equal(view.description, 'retry');
      if (state === 'ready') assert.match(view.description, channel === 'main' ? /自動試験/ : /保存済み/);
    }
  });
}
