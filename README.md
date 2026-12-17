# Porta

**独自 Chromium 版を中心に開発しています。** ひとつのブラウザで個人用と仕事用のログイン状態を分け、同じプロファイルの 1Password 拡張を使うための開発プレビューです。

## Windows x64・Mac（Apple シリコン）向けネイティブ版

[ビルドと検証の手順](native/README.md) を用意しました。Windows での初回準備は **Porta-Setup-Windows.cmd** を開いてください。Windows は **Porta-Native.cmd**、Mac は **Porta-Native.command** で事前チェックを実行できます。初回は各 OS で独自 Chromium をビルドします。ソースには実行ファイルを含みません。

**コンパクト表示への更新**　横タブ版をビルド済みの端末で Porta を閉じ、新しいソースを別フォルダーに展開します。Windows は **Porta-Update-Windows.cmd**、Apple シリコン Mac は **Porta-Update-Mac.command** を開きます。初回は差分ビルドし、次回からは本体とビルド条件が一致すれば再利用します。毎回、自動試験の結果を `out/acceptance-update` に保存し、7件すべて合格すると Porta が開きます。[詳しい手順と停止時の対応](native/README.md#横タブ版からコンパクト表示に更新する)

セクション横の「＋」で、そこに独立した一時セッションを追加します。画面上部の「＋」では、選択中のセッションにタブを追加します。一時セッションは再起動で復元されません。1Password 設定、アップデート、保存したサイトはウィンドウ中央の設定画面で切り替えられます。

左側でセッションを選び、上部の横タブでページを切り替えます。同じセッションのタブ間で Cookie を共有し、別のセッションとは分離します。1Password 拡張は同じプロファイル内のセッションで共用します。ネイティブの実機検証と署名済み配布はまだ完了していません。

## 既存の Linux・WSL 版を開く

1. Windows 11 と WSLg で [Linux x64 版をビルド](tests/partitions/WSL.md) します。以前に固定 A/B 版を作成済みならそのまま使えます。
2. [ソース一式](https://github.com/Kazu1496/porta-tabs/archive/refs/heads/main.zip) を展開して **Porta.cmd** を開きます。個人用と仕事用の 2 枚が開きます。起動時の Cookie 検査が完了してから、両方で同じサイトを開いてみてください。
3. 各タブのホームで HTTPS の URL か検索語を入力します。検索には Google を使用します。Cookie の分離を確認できない場合は、入力を止めてブラウザを終了してください。検査対象は起動時の 2 枚の localhost 用 Cookie です。アドレスバーや他の画面での操作は制限しません。

[差分ビルド](tests/partitions/WSL.md#追加パッチを適用する場合) 後は、サイトを開いても左側にタブ一覧が残ります。Porta ロゴ横のボタンで名前付き表示とアイコン表示を切り替えられます。ツールバーの「仕事用」「個人用」などのボタンで、同じホストを開いたタブを選べます。旧ビルドではホームの「サイドバーを固定」を使ってください。保存したサイトは両方のタブで共通です。[サイドバーの動作と権限](tests/partitions/WSL.md#サイドバー) も確認してください。

![独自 Chromium 版のホーム画面](docs/workspace.png)

[新しい一時タブの検証](tests/partitions/README.md) には追加パッチのビルドが必要です。Windows と macOS のネイティブ向け独自版は未配布です。実機検証が済むまでテスト用アカウントでお試しください。

## 配布中の Porta Desktop 0.6.1（Electron）

Windows x64 / Mac（Apple シリコン）用のタブ型ブラウザです。検索語か URL を入力してサイトを開き、左のグループからタブを切り替えます。以下はこの配布版の使い方です。

![独立タブとグループ](docs/tabs.png)

## インストール

[最新のリリース](https://github.com/Kazu1496/porta-tabs/releases/latest) から、ご利用の OS 用の ZIP を一度ダウンロードします。旧版（0.3 以前）からの入れ替えもこの手順です。

- **Windows x64** — Porta-Windows-x64.zip をユーザーが書き込める場所に展開し、Porta-win32-x64 フォルダの中の Porta.exe を起動します。フォルダ名は変更せず、個人ファイルは入れないでください。
- **macOS arm64** — Porta-macOS-arm64.zip を展開し、Porta.app をホーム内の「アプリケーション」（~/Applications）など書き込み可能な場所へ移して起動します。

試験版です。Windows の発行元署名や Apple Developer ID 署名・公証がないため、OS や組織の設定によっては実行が制限されます。

## アプリ内で更新する

1. 左下の「アップデート」を開きます。非公開リポジトリのため、初回に「GitHub でトークンを作成」を選び、Fine-grained token の対象を Kazu1496/porta-tabs だけに、Contents を Read-only に設定します。書き込み権限は不要です。
2. 発行した値を Porta の更新画面にのみ入力し「更新を確認」を押します。認証成功後は OS の暗号化機能で保護し、端末内に保存します。期限切れの場合は「保存したトークンを削除」から再設定してください。GitHub 上での失効は別途必要です。
3. 新しい版では「ダウンロード」→「再起動して更新」を選べます。更新前に作業中の内容と一時タブを保存してください。保存済みのタブデータや設定はアプリ本体と別の場所に保管されます。

「起動時に新しいバージョンを確認する」をオンにすると、設定済みのトークンで起動時に確認し、左下に「新版あり」と表示します。ダウンロードと再起動は手動です。GitHub Releases の配布サイズと SHA-256、内包バージョンを検証します。旧版はアプリの隣の `.porta-update-*/previous` に退避します。動作を確認してから不要な旧版を整理してください。ハッシュは GitHub の配布情報に依存し、発行元の署名に代わるものではありません。

![更新画面](docs/update.png)

## タブとグループ

- ホームで検索語や URL を入力すると新しいタブが開きます。タブ内のアドレスバーでは同じタブ内で移動します。検索語は Google に送信されます。サイトを開くと favicon を取得し、画像が取得できない場合は頭文字を表示します。

- 「サイトを追加」で開始 URL、名前、グループを登録します。グループ欄には任意の名前を入力できます。左側のサイトを右クリックすると編集できます。
- 同じサイトでも、別のカードや「新しい独立タブ」で開くと Cookie とローカルストレージが分離されます。グループは表示上の整理にだけ使います。同じカードをもう一度選ぶと既存タブに戻ります。
- 一時タブを閉じるとサイトデータを消去します。残すには閉じる前に「保存」を押してください。保存時の初期 URL は認証情報を含まないよう、サイトのトップにします。必要に応じて開始 URL を変更してください。
- 保存済みタブの × は表示を閉じるだけです。「ホーム」→「…」→「削除」で専用のサイトデータを消去できます。ログイン保持期間はサイト側の設定にも依存します。
- Windows は Ctrl、Mac は ⌘ と、T（新規）、W（閉じる）、L（アドレス）、K（タブ検索）、R（再読み込み）、1〜9（開いた順で切り替え）を組み合わせます。

![ホーム画面](docs/desktop.png)

## 1Password の共通設定

### 内蔵タブでの自動入力（Windows・Mac）

1. [1Password デスクトップアプリ](https://1password.com/downloads/)でサインインし、「設定」→「開発者」で SDK の他のアプリとの連携（Integrate with other apps）をオンにします。
2. Porta 左下の「1Password 設定」で「内蔵タブで自動入力を使う」をオンにし、1Password 左上のアカウント名を入力します。マスターパスワードや Secret Key は入力しません。
3. 「接続して保管庫を選ぶ」を押して 1Password 側で承認し、使用する保管庫を選んで「保存」します。設定は全タブ共通です。
4. サイトのログイン画面で上部の「1Password」を押し、接続先と項目名を確認して「入力する」を選びます。複数の候補があるときは一覧から選択します。同名の項目は続けてユーザー名を確認します。5 件以上なら候補を検索できます。ユーザー名とパスワードが別画面にある場合は、それぞれの画面で押します。ログインの送信は手動です。

Porta は[公式 SDK のデスクトップ認証](https://www.1password.dev/sdks)を使用します。SDK の承認はアカウントに対するものです。Porta は保管庫一覧と選択した保管庫の項目概要を取得し、入力を承認した項目の内容を一時的にメモリで扱います。アプリの設定にはアカウント名、保管庫名、保管庫 ID を保存します。パスワードを設定ファイルやクリップボードには保存しません。入力後の内容はサイトから読めるため、必ず接続先を確認してください。無効にするにはチェックを外して保存してください。

対象は 1Password のログイン項目に登録した HTTPS のホスト名とポートが完全に一致し、自動入力が許可されたページです。サブドメインは別の接続先です。トップページとログイン先が異なる場合は、正規のログイン先を確認して項目の URL に追加してください。iframe、非表示の欄、新規パスワード欄、送信先が別のオリジンのフォームには入力しません。独自のフォームでは認識できないことがあります。

![テスト用のログイン候補](docs/chooser.png)

### パスキー

- **Windows** — 最新の Windows 11 と MSIX 版 1Password が必要です。[1Password の公式手順](https://support.1password.com/save-use-passkeys-windows/)に従い、「自動入力」でパスキー候補をオンにし、Windows の「設定」→「アカウント」→「パスキー」→「詳細オプション」で 1Password を有効にします。Porta 内のサイトでパスキーを登録または使用し、Windows の確認画面で 1Password を選びます。保管庫の SDK 設定とは独立した OS の機能です。
- **Mac** — 今の配布版では内蔵タブから 1Password のパスキーは使えません。[Electron のプラットフォームパスキー](https://www.electronjs.org/docs/latest/api/app#appconfigurewebauthnoptions-macos)には Apple の署名とプロビジョニング、各サイトでのアプリの関連付けが必要です。

#### Windows Hello しか表示されない場合

1. 内蔵タブ右上の「パスキー設定」を開きます。Windows の [プラグイン状態](https://learn.microsoft.com/en-us/windows/win32/api/webauthnplugin/nf-webauthnplugin-webauthnplugingetauthenticatorstate)と[認証器一覧](https://learn.microsoft.com/en-us/windows/win32/api/webauthn/nf-webauthn-webauthngetauthenticatorlist)を確認します。サイトのパスキー一覧や秘密鍵は取得しません。「検出」はそのサイトで使えるパスキーがあることまでは示しません。
2. オフなら「Windows の設定を開く」→「詳細オプション」で 1Password をオンにしてから「再確認」を押します。ロック中なら「1Password を開く」でロックを解除します。古い Windows や組織の制限がある PC では、自動確認や設定変更ができない場合があります。
3. すでにオンの場合、設定をやり直す必要はありません。1Password で該当サイトのログイン項目にパスキーが保存されていることを確認し、サイトでパスキーによるログインを試してください。Windows が別の方法を提示した場合は、表示される選択肢から 1Password を選びます。1Password を選択した後の Windows Hello は本人確認の場合があります。
4. Windows Hello にだけ保存されているパスキーは自動で 1Password には移りません。別のログイン方法でサイトに入り、セキュリティ設定から新しいパスキーを追加して保存先に 1Password を選びます。新しいパスキーが使えるまで既存の方法を残してください。

**スマホ用の QR コードしか出ない場合**　QR コードをキャンセルし、新しい独立タブでサイトのログイン画面を開きます。パスワード入力後の二段階認証と、最初からパスキーでサインインする場合とでは、候補が異なることがあります。GitHub では [パスキー用ログイン画面](https://github.com/login?passkey=true) から「Sign in with a passkey」を選びます。[GitHub 公式手順](https://docs.github.com/en/authentication/authenticating-with-a-passkey/signing-in-with-a-passkey)

`P-unsupported / L-missing` は、Porta が Windows の登録状態を照会できず、取得した一覧からも 1Password を確認できなかった場合に表示されます。Windows で 1Password がオンなら再設定は不要です。診断結果でサイトのパスキー認証を制限することはありません。

**診断コードが出たら**　Porta が有効状態を確認できなくても、Windows の認証は引き続き試せます。`P-` は 1Password の登録状態、`L-` は認証器一覧の照会結果です。`PK-API` は確認用 API が未対応、`PK-TIMEOUT` は時間切れ、`PK-FILE` は確認ツールの不足、`PK-BLOCKED` は実行権限のエラーです。問い合わせの際はコードだけを共有できます。コードにサイト名、アカウント名、パスキーは含まれません。

![テスト用のプロバイダー表示](docs/passkeys.png)

Porta の内蔵タブは Windows の認証画面の優先順を変更できません。[Windows のパスキー管理](https://support.microsoft.com/en-us/accounts-billing/security/manage-your-saved-passkeys)でサービスを設定してください。

Porta は WebAuthn のアカウント選択に対応し、パスキーの秘密鍵を受け取りません。自動テストではテスト用保管庫と仮想認証器を使用します。実際の 1Password や Windows のプロバイダーとの接続は未検証です。

[パスキー検証ツール](tests/passkey-lab/README.md) では、PC 上でテスト用のパスキーを作成し、署名の検証と Cookie の状態を確認できます。Porta の内蔵タブで試すには、検証サーバーが表示した A と B の URL をそれぞれ新しい独立タブで開きます。

### 公式拡張を使う場合

[Electron の内蔵タブでの検証結果](tests/extension/README.md) · [CEF の独立タブ](tests/chromium/README.md) · [Chromium 標準タブの保存領域を分ける実験](tests/partitions/README.md)

パスワードの自動保存と Mac での 1Password パスキーには、次のオプションを使ってください。

1. 「1Password 設定」で共通の Chrome または Edge を選び「設定を保存して公式ストアを開く」を押します。選択したブラウザの専用プロファイルで、公式拡張を一度だけ追加してロックを解除します。
2. 必要なタブで「外部で開く」を押します。外部ブラウザに渡すのは現在の HTTPS サイトのオリジン（スキーム、ホスト、ポート）のみです。パス・クエリ・Cookie は渡しません。
3. 拡張が必要な操作は外部ブラウザ内で完了します。外部ウィンドウ同士は同じプロファイルとログイン状態を共有します。内蔵タブへログイン状態は戻りません。初期設定ではこのオプションはオフです。

[1Password の保存・入力](https://support.1password.com/getting-started-browser/) · [パスキー](https://support.1password.com/save-use-passkeys/) · [Firefox 拡張版](docs/firefox.md)

## 制限とデータ

- 内蔵タブは HTTPS とループバック HTTP のみです。カメラ、マイク、位置情報などの権限要求は拒否します。
- **開発版のポップアップ対応**　通常の別タブリンクは新しい独立タブで開きます。サイトがポップアップやウィンドウサイズを明示した場合は、元のタブ内で開き、同じセッションでログインを続けられます。ポップアップのアドレス欄には接続先のオリジンだけを表示し、認証用のパラメーターを隠します。「ポップアップを閉じる」または Ctrl / ⌘ + W で元のページに戻ります。サイドバーの × はタブ全体を閉じます。
- ポップアップ内でさらにウィンドウを開く操作は対象外です。元ページとの接続を切る指定がある場合は独立タブになります。ブラウザを限定するサービスや、特殊なウィンドウ操作が必要なサイトではログインできない場合があります。個別サービスでの動作は未確認です。
- タブデータはユーザーデータ領域の TabData に保存します。一時タブも保存への切り替えに備えてディスクを使用します。終了時に残った一時領域や削除済みタブの残りは次の起動時に整理します。OS ユーザー間のアクセス制御や匿名化の機能ではありません。
- 0.2 からの初回起動時には保存済みの名前、URL、テーマ、お気に入りを引き継ぎます。従来の BrowserProfiles と sessions.json は保持します。Chrome・Edge の Cookie や拡張は移行しないため、内蔵タブでは再ログインが必要です。

## 開発

Node.js 24 で `npm ci` を実行し、`npm start` で起動します。内蔵タブには Electron の WebContentsView とタブごとに異なる Session を使用します。

[Docker で開発する（Mac・Windows）](docs/docker.md) — リポジトリ直下で `docker compose run --rm --build unit` を実行できます。Apple シリコン搭載 Mac でローカル検証用の Porta.app を作るには `bash docker/mac.sh` を実行します。

[Windows 11 と WSL2 Ubuntu で Chromium 検証版をビルドする](tests/partitions/WSL.md)

### テスト

初回に `npm ci --prefix tests/passkey-lab --ignore-scripts` も実行します。パスキーの検証用依存関係は製品に含めません。CI の単体テストでは `npm test --prefix tests/passkey-lab` も必須です。E2E では内蔵タブ A で作成したテスト用パスキーの同期を仮想認証器で再現し、独立タブ B での署名を検証します。認証後に両タブで同じ URL を開き、検証用の HttpOnly Cookie がそれぞれ残ることも確認します。

- `npm run test:unit`（または `npm test`）で単体テストを実行します。URL 判定、1Password の入力条件、Windows のパスキー診断、更新ファイルの検証などを入力ごとに独立したテストとして報告します。
- `npm run test:e2e` で Playwright から Electron を起動し、保存と削除、同一サイトのタブ間の Cookie・ローカルストレージ分離、再起動後の復元、1Password の候補選択と入力を画面操作で確認します。各テストは専用の一時プロファイルを使い、サイトと保管庫はテスト用に置き換えます。画面が必要です。Linux の仮想画面では `xvfb-run -a npm run test:e2e` を使用できます。
- E2E ジョブでは上記に加えて `npm run smoke`、`npx electron tests/credentials.cjs`、`npx electron tests/chooser.cjs`、`node tests/browser.cjs` も実行します。

### CI と配布

GitHub Actions は PR、マージキュー、main への push、手動実行で Windows x64 と macOS arm64 の単体テストと E2E を並列実行します。4 ジョブと Linux・WSL 用ビルドスクリプトのテストがすべて成功した場合のみ `Porta Required` が成功します。ビルドは main への push または手動実行時に、このチェックの成功を条件に開始します。

マージ自体にも必須とするには、GitHub の Settings → Rules → Rulesets で main に適用する有効なブランチルールに「Require status checks to pass」を追加し、GitHub Actions の `Porta Required` を指定します。個人所有の非公開リポジトリでは GitHub Pro が必要です。

`npm run package` でホスト OS に対応するアプリを out/ に生成します。GitHub Actions は Windows と macOS で起動を確認します。GitHub と AWS のアイコンは [Simple Icons 11.15.0](https://github.com/simple-icons/simple-icons/tree/11.15.0) を使用しました。各商標は各権利者に帰属します。


配布する際は package.json とロックファイルのバージョンを更新し、main に「Release v0.6.1」のようにバージョンと一致する件名でコミットします。両 OS で配布物を展開し、更新処理による差し替えと再起動のテストが成功すると GitHub Releases に配布用 ZIP を登録します。
