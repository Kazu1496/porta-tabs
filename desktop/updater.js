'use strict';
const { app, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const { join, dirname } = require('node:path');
const { latest, download } = require('./releases');
const { checkLocation, extract, replace } = require('./installer');
const version = require('../package.json').version;
class Updater {
  constructor(root, onProgress) {
    this.onProgress = onProgress;
    this.file = join(root, 'github-update.bin');
    this.busy = false;
  }
  status() {
    return {
      version,
      configured: fs.existsSync(this.file),
      next: this.asset?.version,
      size: this.asset?.size,
      ready: !!this.stage,
    };
  }
  async execute(action, key) {
    if (action === 'status') return this.status();
    if (this.busy) throw Error('更新処理中です。');
    if (action === 'setup') {
      await shell.openExternal(
        'https://github.com/settings/personal-access-tokens/new?name=Porta+updates&contents=read',
      );
      return this.status();
    }
    if (action === 'forget') {
      fs.rmSync(this.file, { force: true });
      this.asset = null;
      if (this.stage) await fs.promises.rm(this.stage, { recursive: true, force: true });
      this.stage = null;
      return this.status();
    }
    if (!app.isPackaged || !['darwin', 'win32'].includes(process.platform))
      throw Error('配布版の Windows / Mac アプリでご利用ください。');
    this.busy = true;
    try {
      if (action === 'apply' && this.stage) {
        await replace(checkLocation(process.execPath), this.stage);
        app.quit();
        return;
      }
      if (!safeStorage.isEncryptionAvailable())
        throw Error('OS の安全な保存領域が利用できません。');
      const token =
        key?.trim() ||
        (fs.existsSync(this.file) && safeStorage.decryptString(fs.readFileSync(this.file)));
      if (!token || !/^github_pat_[A-Za-z0-9_]+$/.test(token))
        throw Error('GitHub の Fine-grained token を入力してください。');
      if (action === 'check' && !this.stage) {
        this.asset = null;
        this.asset = await latest(token, version, process.platform);
        if (key) {
          fs.writeFileSync(this.file + '.tmp', safeStorage.encryptString(token), { mode: 0o600 });
          fs.renameSync(this.file + '.tmp', this.file);
        }
      } else if (action === 'download' && this.asset && !this.stage && !key) {
        const dest = checkLocation(process.execPath);
        const stage = await fs.promises.mkdtemp(join(dirname(dest), '.porta-update-'));
        try {
          await download(this.asset, token, join(stage, 'update.zip'), fetch, this.onProgress);
          await extract(stage, this.asset.version);
          this.stage = stage;
        } catch (err) {
          await fs.promises.rm(stage, { recursive: true, force: true });
          throw err;
        }
      } else throw Error('更新をもう一度確認してください。');
      return this.status();
    } catch (err) {
      if (['EACCES', 'EPERM', 'EROFS'].includes(err.code))
        throw Error('書き込みできません。ユーザー用のアプリフォルダに移動してください。');
      if (err.code === 'ENOSPC') throw Error('空き容量が不足しています。');
      // Network and process errors may include signed URLs. Only show Porta messages.
      if (/^[ぁ-龯ァ-ヶ]|^(GitHub |OS )/.test(err.message) && !err.message.includes('\n'))
        throw err;
      throw Error(
        '更新できませんでした。ネットワーク、トークン、インストール場所を確認してください。',
      );
    } finally {
      this.busy = false;
    }
  }
}
module.exports = { Updater };
