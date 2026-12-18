# Porta

Porta は独自 Chromium を使ったブラウザの開発プレビューです。個人用と仕事用などのセッションごとにログイン状態を分け、1Password の公式拡張を全セッションで共用します。

## Windows x64・Mac（Apple シリコン）向けネイティブ版

ZIP を新しいフォルダーにすべて展開し、Windows は **Porta.cmd**、Mac は **Porta.command** を開きます。以前の ZIP に上書きすると古い起動ファイルが残ります。

| やりたいこと | メニューの操作 |
| --- | --- |
| ビルド済みの Porta を開く | **Enter** |
| 新しいソースに更新して開く | Porta を終了し、新しいフォルダーで **U** → **Enter** |
| 既存のビルドをテストする | **3** → **Enter** |
| 初回のセットアップ | [ビルドと検証の手順](native/README.md#初回の準備) に従い、Windows は **S**、Mac は **1** から開始 |

ソースには実行ファイルを含みません。初回は各 OS で独自 Chromium をビルドします。**U** は既存のビルドを確認し、必要な場合に差分ビルドします。自動試験の結果は `out/acceptance-update` に保存され、7件すべて合格すると Porta が開きます。[各キーの一覧](native/README.md#メニュー) · [更新手順](native/README.md#横タブ版からコンパクト表示に更新する)

セクション横の「＋」で、そこに独立した一時セッションを追加します。画面上部の「＋」では、選択中のセッションにタブを追加します。一時セッションは再起動で復元されません。1Password 設定、アップデート、保存したサイトはウィンドウ中央の設定画面で切り替えられます。

左側でセッションを選び、上部の横タブでページを切り替えます。同じセッションのタブ間で Cookie を共有し、別のセッションとは分離します。1Password 拡張は同じプロファイル内のセッションで共用します。ネイティブの実機検証と署名済み配布はまだ完了していません。

## 1Password を使う

サイドバーの「1Password 設定」から「公式ストアを開く」を選び、拡張を追加します。サインインやロック解除は 1Password の画面で行います。別の端末やテスト用プロファイルでは設定が必要です。

[設定の確認手順](docs/onepassword.md) · [パスキーの検証](tests/passkey-lab/README.md) · [公式拡張の保存・入力](https://support.1password.com/getting-started-browser/) · [パスキーの使い方](https://support.1password.com/save-use-passkeys/)

## 既存の Linux・WSL 版を開く

1. Windows 11 と WSLg で [Linux x64 版をビルド](tests/partitions/WSL.md) します。以前に固定 A/B 版を作成済みならそのまま使えます。
2. [ソース一式](https://github.com/Kazu1496/porta-tabs/archive/refs/heads/main.zip) を展開し、`tests/partitions/Porta-WSL.cmd` で **1** を選びます。個人用と仕事用の 2 枚が開きます。起動時の Cookie 検査が完了してから、両方で同じサイトを開いてみてください。
3. 各タブのホームで HTTPS の URL か検索語を入力します。検索には Google を使用します。Cookie の分離を確認できない場合は、入力を止めてブラウザを終了してください。検査対象は起動時の 2 枚の localhost 用 Cookie です。アドレスバーや他の画面での操作は制限しません。

[差分ビルド](tests/partitions/WSL.md#追加パッチを適用する場合) 後は、サイトを開いても左側にタブ一覧が残ります。Porta ロゴ横のボタンで名前付き表示とアイコン表示を切り替えられます。ツールバーの「仕事用」「個人用」などのボタンで、同じホストを開いたタブを選べます。旧ビルドではホームの「サイドバーを固定」を使ってください。保存したサイトは両方のタブで共通です。[サイドバーの動作と権限](tests/partitions/WSL.md#サイドバー) も確認してください。

![独自 Chromium 版のホーム画面](docs/workspace.png)

[新しい一時タブの検証](tests/partitions/README.md) には追加パッチのビルドが必要です。Windows と macOS のネイティブ向け独自版は未配布です。実機検証が済むまでテスト用アカウントでお試しください。

## 開発とテスト

[Docker の手順](docs/docker.md) に沿って、リポジトリ直下で単体テストを実行できます。

```sh
docker compose run --rm --build unit
```

[受け入れ基準と実行方法](docs/acceptance.md) に、Linux の共通 UI・標準 Chrome での対照試験、Windows と Mac の独自ビルドの試験、実機での確認項目をまとめています。公式拡張の起動確認と実際の保管庫での認証は別々に判定します。

開発用 ZIP は [各 OS でのパッケージ手順](native/README.md#開発用-zip-を作る) から作成します。署名済み配布版のアプリ内更新は未実装です。
