# Windows 11 から Chromium の検証版をビルドする

WSL2 の Ubuntu で **Linux x64 版** を作ります。検証するのは起動時の localhost 用タブ A・B です。Windows 版 Porta、普段の Chrome の設定、Windows Hello は変更しません。変更版のフルビルド、WSLg 上の動作、1Password の実認証は未確認です。

## 初回

1. PowerShell で `wsl -l -v` を実行し、Ubuntu の VERSION が 2 であることを確認します。Ubuntu 24.04、x64 PC、Python 3.10 以上、Ubuntu の一般ユーザーでの実行を想定しています。初回は Ubuntu を一度開いてユーザー作成を済ませてください。
2. [ソース一式](https://github.com/Kazu1496/porta-tabs/archive/refs/heads/main.zip) を Windows 側にすべて展開し、ルートの **Porta-Build.cmd** をダブルクリックします。既定の WSL が Ubuntu 以外の場合は下記の PowerShell コマンドを使います。
3. **1** で確認します。初回は Ubuntu とその仮想ディスクを置いた Windows ドライブの両方に **空き 100 GB 以上**、Ubuntu に **メモリ 8 GB 以上** が必要です。空き 150 GB 以上、メモリ 16 GB 超が目安です。Windows 側の値を取得できないときはエクスプローラーで確認してください。ビルド中に必要な容量は変動します。
4. もう一度開き **2** を入力します。Ubuntu のパッケージを apt と Chromium 公式の依存関係インストーラーで導入します。内容を確認し、sudo が求めたときだけ Ubuntu のパスワードを入力します。入力中は文字が表示されません。途中で再度確認が出ることがあります。
5. 大量のダウンロードとコンパイルに数時間以上かかる場合があります。ウィンドウを開いたままにしてください。ビルド後に自動で分離テストが実行されます。最後の **PASS isolated E2E** が自動テスト全体の合格です。途中の `fresh` は起動確認、`PASS isolated core` は基本テストのみの合格です。

作業先は Ubuntu の `~/porta-chromium/156.0.8078.80`、実行ファイルはその中の `src/out/Porta/chrome` です。Windows 側の node_modules は使いません。Linux の Node.js 24 と npm がない場合は、検証用フォルダーに Node.js を取得して SHA-256 を照合します。テストの依存関係と自動検証用の公式拡張の取得にはインターネット接続が必要です。

### 既定の WSL が Ubuntu 以外の場合

展開したフォルダーで PowerShell を開き、Ubuntu の名前を `wsl -l -v` に合わせます。

```powershell
$env:PORTA_WSL_DISTRO = "Ubuntu-24.04"
.\Porta-Build.cmd
```

## 再開とトラブル対応

| 番号 | 動作 |
| --- | --- |
| 2 | 依存パッケージ導入前や導入中に中断した場合。既存のチェックアウトを再利用します。 |
| 3 | 導入後の再開。完了した同期とフックを省略し、コンパイラの生成物を再利用します。途中のダウンロードはやり直す場合があります。 |
| 4 | 完成済みの検証版で自動テストだけを行います。テスト用のプロファイルは毎回新規です。 |
| 5 | WSLg で検証版を起動し、実際の 1Password 拡張で確認します。 |
| 6 | 完成済みの検証版で、公式拡張の取得と読み込みを省いて基本テストを再実行します。テスト用パッケージの取得にはネット接続が必要です。 |

- メモリ不足でコンパイルが止まった場合、Ubuntu から展開先に移動して `bash tests/partitions/build-linux.sh --jobs 2` で並列数を下げて再開できます。メニュー 1・2・3・4・5・6 の引数はそれぞれ `--preflight`、`--setup`、引数なし、`--test-only`、`--manual`、`--core-only` です。
- `Unexpected storage in B after A` は A のデータが B に見えている失敗です。`Unreviewed Web Store download` は拡張の配布物が検証済みハッシュと違うため、読み込む前に停止したことを示します。先に完了した基本テストの結果は有効ですが、全体は未合格です。
- サンドボックスの起動に失敗した場合は、[Chromium の Linux サンドボックスの説明](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md) を参照してください。サンドボックスを無効にしてテストしないでください。
- 上流のバージョンやパッチが一致しない場合、作業先を自動削除・リセットしません。問題を共有する際は最後のエラーと失敗した工程だけで十分です。プロファイルや認証情報は送らないでください。

## 1Password の確認

自動テストはまず検証用拡張だけで実行し、成功後に新しいプロファイルで公式拡張も読み込んで繰り返します。検証するのは [Cookie など 5 項目の分離と再起動](README.md)、リダイレクト後のポップアップと元タブの通信、検証用拡張の設定共有、公式拡張のワーカー起動、仮想認証器による署名です。

**5** では専用プロファイル `manual-profile` と 15 分間有効なローカルサーバーを使います。リモートデバッグは使いません。最初に検証版の中で [公式拡張](https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa) を導入し、検証専用のアカウントと保管庫だけを使ってください。時間が切れたら検証版を完全に終了して 5 を再実行できます。拡張の設定はこのプロファイルに残ります。

起動時の A で登録し、起動時の B で同じ項目を選びます。両方とも 1Password の画面で操作でき、署名検証が成功し、B から A の Cookie が見えず、A に戻ると A の Cookie が残っているかを [確認手順](../passkey-lab/README.md) に沿って確認します。最後にテスト項目を削除し、検証用の拡張からサインアウトしてください。

公式ストアからの導入や拡張の利用ができない場合、そこで検証は未完了です。WSLg の結果から Windows ネイティブ版や Windows 版 1Password デスクトップアプリとの連携可否は判断できません。
