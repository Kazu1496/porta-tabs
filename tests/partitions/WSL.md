# Windows 11 から Chromium の検証版をビルドする

WSL2 の Ubuntu で **Linux x64 版** を作ります。Windows 版 Porta、普段の Chrome の設定、Windows Hello は変更しません。前の固定タブ版では、WSL 上の自動テストと 1Password の手動パスキー認証が成功しました。今回追加した一時タブは、変更版でのビルド・動作確認がまだ必要です。

## すでに Ubuntu-24.04 でビルドを完了した場合

今回の試作 ZIP を新しいフォルダーに展開し、`Porta-Build.cmd` と `compose.yaml` が見える場所で PowerShell を開いてください。以前の検証ブラウザを終了します。次のコマンドは、同じ Ubuntu ユーザーのホームに前回の実行ファイルが見つかったときだけメニューを開きます。

```powershell
if (-not (Test-Path -LiteralPath '.\tests\partitions\independent-tabs.patch')) { throw '試作版のフォルダーを開いてください' }
wsl.exe -d Ubuntu-24.04 --exec /bin/bash -c 'test -x ~/porta-chromium/156.0.8078.80/src/out/Porta/chrome'
if ($LASTEXITCODE -ne 0) { throw '以前のビルドが見つかりません。WSL 名とユーザーを確認してください' }
wsl.exe -d Ubuntu-24.04 --cd "$($PWD.Path)" --exec /bin/bash tests/partitions/build-linux.sh --menu
```

1. **3** を選びます。同じバージョンの作業ツリーに追加パッチを適用し、既存の生成物を再利用します。再コンパイルや再リンクの時間は環境によります。以前の実行ファイルは更新されます。並列ビルドは避けてください。
2. `PASS isolated independent tabs succeeded` と最後の `PASS isolated E2E` を確認します。標準版の `PASS stock` は比較結果です。エラー時はこの段階で停止してください。
3. 上のコマンドをもう一度実行し、**7** を選びます。**最初の空白タブは通常の共有領域です。** Ctrl+T または ＋ で新しいタブを 2 つ作り、それぞれで「一時的な独立タブ」の案内を確認します。Ctrl+L で同じサイトを開き、テスト用アカウントでログイン状態が混ざらないことを確認します。閉じてから新規作成したタブは空になる設計です。
4. 1Password を試す場合は、7 専用の `tabs-profile` で下記の公式拡張を一度設定します。5 の `manual-profile` はそのまま残ります。テスト用の保管庫を使い、重要なアカウントは使用しないでください。

タブの複製、閉じたタブの復元、外部リンクからの新規タブ、一般サイトの認証ポップアップは今回の分離確認の範囲外です。Docker だけでビルドした場合、この WSL 用手順は使えません。[Docker の手順](../../docs/docker.md) を参照してください。

## 初回

1. PowerShell で `wsl -l -v` を実行し、Ubuntu の VERSION が 2 であることを確認します。Ubuntu 24.04、x64 PC、Python 3.10 以上、Ubuntu の一般ユーザーでの実行を想定しています。初回は Ubuntu を一度開いてユーザー作成を済ませてください。
2. 今回の試作 ZIP を Windows 側にすべて展開し、ルートの **Porta-Build.cmd** をダブルクリックします。既定の WSL が Ubuntu 以外の場合は下記の PowerShell コマンドを使います。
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
| 7 | WSLg で起動し、追加した一時タブを確認します。 |

- メモリ不足でコンパイルが止まった場合、Ubuntu から展開先に移動して `bash tests/partitions/build-linux.sh --jobs 2` で並列数を下げて再開できます。メニュー 1・2・3・4・5・6・7 の引数はそれぞれ `--preflight`、`--setup`、引数なし、`--test-only`、`--manual`、`--core-only`、`--tabs` です。
- `Unexpected storage in B after A` は A のデータが B に見えている失敗です。`Unreviewed Web Store download` は拡張の配布物が検証済みハッシュと違うため、読み込む前に停止したことを示します。先に完了した基本テストの結果は有効ですが、全体は未合格です。
- サンドボックスの起動に失敗した場合は、[Chromium の Linux サンドボックスの説明](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md) を参照してください。サンドボックスを無効にしてテストしないでください。
- 上流のバージョンやパッチが一致しない場合、作業先を自動削除・リセットしません。問題を共有する際は最後のエラーと失敗した工程だけで十分です。プロファイルや認証情報は送らないでください。

## 1Password の確認

自動テストはまず検証用拡張だけで実行し、成功後に新しいプロファイルで公式拡張も読み込んで繰り返します。検証するのは [Cookie など 5 項目の分離と再起動](README.md)、リダイレクト後のポップアップと元タブの通信、検証用拡張の設定共有、公式拡張のワーカー起動、仮想認証器による署名です。

**5** では専用プロファイル `manual-profile` と 15 分間有効なローカルサーバーを使います。リモートデバッグは使いません。最初に検証版の中で [公式拡張](https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa) を導入し、検証専用のアカウントと保管庫だけを使ってください。時間が切れたら検証版を完全に終了して 5 を再実行できます。拡張の設定はこのプロファイルに残ります。

起動時の A で登録し、起動時の B で同じ項目を選びます。両方とも 1Password の画面で操作でき、署名検証が成功し、B から A の Cookie が見えず、A に戻ると A の Cookie が残っているかを [確認手順](../passkey-lab/README.md) に沿って確認します。最後にテスト項目を削除し、検証用の拡張からサインアウトしてください。

公式ストアからの導入や拡張の利用ができない場合、そこで検証は未完了です。WSLg の結果から Windows ネイティブ版や Windows 版 1Password デスクトップアプリとの連携可否は判断できません。
