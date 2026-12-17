# Porta ネイティブ開発版

Windows x64 と Apple シリコン Mac を対象に、各 OS 上で独自 Chromium 156.0.8078.80 をビルドします。通常の操作には各 OS のウィンドウ、描画、入力機能を使います。左側のセッションと上部の横タブは従来の Porta と同じ構成です。WSL、Docker、Electron は不要です。

現段階はソースと検証手順の提供です。Windows と Mac のフルビルド、実機のパスキー認証、速度改善は未確認です。開発版には発行元署名、Apple Developer ID 署名・公証、自動更新がありません。セキュリティ警告が出た場合は実行を中止し、保護機能は有効なままにしてください。

コンパクト表示に更新済みの環境では [受け入れ試験の基準と実行手順](../docs/acceptance.md#実行方法) から、再ビルドせずに結果を HTML と JSON で取得できます。

## 横タブ版からコンパクト表示に更新する

1. Porta を閉じ、新しいソースを別フォルダーに展開します。既存の Chromium 作業先と利用中のプロファイルはそのまま使います。独自の作業先を指定している場合は前と同じ `PORTA_NATIVE_HOME` を使ってください。
2. Windows は **Porta-Update-Windows.cmd**、Apple シリコン Mac は **Porta-Update-Mac.command** を開きます。前回の作業先、ビルド設定、ソースのリビジョンを確認し、必要な場合だけ既存の出力先で差分ビルドします。Windows は最大 2 並列です。作業先が見つからない場合は新規ビルドを始めずに停止します。
3. 一時プロファイルで AC07 の7件を実行します。試験中はブラウザが複数回開閉します。結果を展開先の `out/acceptance-update/index.html` と `results.json` に保存し、全7件が合格すると、通常のプロファイルで Porta が起動します。次回からは **Porta-Native.cmd** または **Porta-Native.command** の **4** で起動できます。

更新用ファイルはこのソースに含まれる変更を適用します。GitHub から最新版を自動取得する機能はありません。コンパイルする量は既存の出力とツールの状態で変わります。テスト用の依存関係や公式拡張の取得にはネット接続が必要です。更新して試験後に終了する場合は、展開先で Windows は `py -3 -X utf8 -B tests/acceptance/run.py --native --update`、Mac は `python3 -B tests/acceptance/run.py --native --update` を実行します。

この版での初回更新時は差分ビルドを行います。ビルドと自動試験が成功すると、作業先の `.porta-tested-engine` に SHA-256 の照合値を保存します。次回以降は OS、CPU、Chromium と depot_tools の版、GN 設定、パッチとその適用先、実行ファイルおよび DLL または Framework が一致すれば GN と Ninja を省略します。自動試験は毎回実行し、レポートに本体を再利用したかどうかを表示します。手動でコンパイラーやパッチ対象外のソースを変更した場合は、メニュー **2** でビルドしてください。

途中で止まった場合は、端末のエラーとレポートを確認してください。コンパイルが中断して実行ファイルがない場合、Windows は **Porta-Resume-Windows.cmd**、Mac は **Porta-Native.command** の **2** で再開できます。公式拡張の取得だけで停止した場合は [AC07-07 の再試験](../docs/acceptance.md#公式拡張の取得で停止した場合) ができます。テスト結果の共有には生のビルドログを含まない `results.json` を使ってください。

通常起動時には、起動用フォルダーの `engine-offsets.bin` に保存した4か所で毎回ブラウザ本体の機能を確認します。照合できなければ本体内を再検索します。ローカルの照合値と位置情報は署名検証には使えません。`python3 -B native/benchmark_offsets.py` で、128 MiB の模擬ファイルを使った検索と再照合の時間だけを計測できます。

セクションの「＋」でそのセクションに一時セッションを追加します。タブバーの「＋」は現在のセッションと Cookie を共有するタブを開きます。セクションを変更しても Cookie の共有範囲は変わりません。一時セッションは再起動時に復元されません。

サイドバーは通常 206 px、アイコン表示 60 px です。設定、アップデート、保存したサイトは共通の設定画面から選択できます。Esc で閉じると元の表示幅に戻ります。横タブの右端にある点の部分でウィンドウを移動できます。

「アップデート」の「バージョン情報をコピー」で、OS、ソース版かパッケージ版か、Chromium の版、UI ID を共有できます。UI ID はサイドバーと横タブのファイルから計算した12桁の識別子です。試験レポートの UI ID と一致するか確認できます。プロファイルの場所、セッション名、閲覧先、認証情報は含みません。

## 初回の準備

Linux でコンパイルした chrome やオブジェクトファイルは流用できません。各 OS 用の初回ビルドには大きなダウンロードと長時間のコンパイルが必要です。空き容量は最初に 100 GB 以上を確認し、余裕をみて 250 GB 以上を推奨します。利用中のドライブと空き容量を確認し、既存の WSL 環境や Docker の領域は残してください。

**Node.js と npm の事前インストールは不要です。** 既存の Node.js 24 と npm が利用できる場合はそのまま使用します。見つからない場合は、メニュー 2・3・5・6 の初回実行時に [公式配布元](https://nodejs.org/dist/v24.22.3/) から対象 OS 用の Node.js 24.22.3（npm 同梱）を取得し、SHA-256 を照合して専用フォルダー内に展開します。次回からはそのコピーを再利用します。npm のキャッシュ先は環境変数で指定済みの場合を除き、作業先の `npm-cache` です。システムの PATH や他のプロジェクトの Node.js は変更しません。メニュー 1 はダウンロードを行わず、4 の通常起動には Node.js を使用しません。

### Windows 11 x64

1. Git for Windows、64 ビット版 Python 3.12（py ランチャー付き）を用意し、ソース ZIP を展開します。
2. **Porta-Setup-Windows.cmd** を通常の権限で起動します。不足している項目について、表示される起動先を確認して **y** と Enter を押すと Microsoft のセットアップ画面を開きます。Enter のみで中止できます。Windows へのインストールには管理者権限が必要になる場合があります。署名を確認できない場合は停止します。
3. Visual Studio 2026 のセットアップで、C++ の x64/x86 ビルドツール、ATL、MFC の選択と使用条件を確認します。既存の 2026 があれば変更画面を使用し、なければ Build Tools 2026 の新規セットアップを開きます。インストールが終わったらインストーラーを閉じます。
4. Windows 11 SDK 10.0.28000.2270 のセットアップでは、この PC にインストールする項目を選びます。**Desktop C++ の x86・x64 と Debugging Tools for Windows** にチェックを入れてください。既に 28000 系 SDK がありデバッグツールだけ不足している場合は、「プログラムと機能」から Windows Software Development Kit の「変更」で追加します。再起動を求められたら、再起動後にもう一度手順 2 を実行します。
5. **Porta-Native.cmd** の **1** で確認し、PASS 後にもう一度開いて **2** を選択します。F ドライブがあれば `F:\PortaNative`、なければユーザーのホーム直下の `PortaNative` を使います。作業先にはローカルの NTFS ボリュームを選んでください。HDD はビルドに時間がかかります。

**手動で準備する場合** は [Build Tools 2026](https://aka.ms/vs/18/stable/vs_buildtools.exe) または既存の Visual Studio Installer で「C++ によるデスクトップ開発」と、最新の x64/x86 用 MSVC、ATL、MFC を選択します。続けて [Windows SDK 10.0.28000.2270](https://go.microsoft.com/fwlink/?linkid=2370315) を上記の手順 4 に従って導入します。[Chromium が指定する開発環境](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/docs/windows_build_instructions.md) のデバッグツール要件は 10.0.26100.3323 以降です。事前チェックは 10.0.28000.0 フォルダー内のヘッダー・ライブラリ・リソースコンパイラーと、Debuggers 内の x64 用 dbghelp.dll を確認します。詳細な更新番号はインストーラーで確認してください。

PowerShell で作業先と並列数を指定する場合は、エクスプローラーで `Porta-Native.cmd` が見えるフォルダーを開き、Ctrl+L を押して `powershell` と入力し、Enter を押します。開いた画面で次のように実行できます。作業先の環境変数はその PowerShell の中で有効です。

```powershell
$env:PORTA_NATIVE_HOME = 'F:\PortaNative'
py -3 -B native\build.py doctor
py -3 -B native\build.py build --jobs 4
py -3 -B native\build.py run
```

### Mac（Apple シリコン）

1. [対象の Chromium が要求する Xcode と macOS SDK](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/docs/mac_build_instructions.md)、Git、arm64 版 Python 3.12 を用意します。公式ビルドの SDK は 26.5 です。Xcode を一度起動して初期設定を完了してください。
2. APFS の作業先を使用します。標準は `~/PortaNative` です。Rosetta を使用しないターミナルで、展開したフォルダーから **Porta-Native.command** を開いて **1** を選択します。以下のコマンドでも操作できます。

```bash
python3 -B native/build.py doctor
python3 -B native/build.py build --jobs 4
python3 -B native/build.py run
```

作業先を変更する場合は `--home` または `PORTA_NATIVE_HOME` で、空白を含まない短い半角英数字の絶対パスを指定してください。OS・CPU と Chromium のバージョンごとの専用フォルダーに保存します。コンパクト表示に更新済みの環境では同じパスを使います。

## メニュー

| 番号 | コマンド | 内容 |
| --- | --- | --- |
| 1 | `doctor` | 作業先、空き容量、対象 CPU、開発ツールを確認。ダウンロードもビルドも行いません。 |
| 2 | `build` | 固定した Chromium と depot_tools を取得してコンパイルし、3 のテストを実施。中断後と差分ビルドも同じ操作です。 |
| 3 | `test` | ビルド済みのブラウザを一時プロファイルで検証。テスト用の npm 依存関係は専用フォルダー内に展開します。 |
| 4 | `run` | 通常のプレビューを起動。初回は 2 の成功後に実行してください。 |
| 5 | `passkey` | 別プロファイルとローカルの検証サイトで公式拡張のパスキーを手動確認します。 |
| 6 | `package` | 下記のパッケージ作成用ツールを使い、同梱するブラウザでテストを再実行します。 |
| 7 | | 終了 |

専用フォルダーの `src/out/Porta` がビルド先です。ビルドと起動は一度に一つずつ実行してください。別の変更がパッチ対象のソースにある場合は上書きせず停止します。差分ビルドは同じパッチ内容での再開に対応します。独自の C++ パッチ内容を変更した場合は新しい作業先を指定してください。

## Windows ビルドが途中で止まったとき

### メモリ不足で停止したビルドを再開する

1. 前のビルドが停止していることを確認し、修正版 ZIP を**新しいフォルダーにすべて展開**します。既存のビルド先（通常は `F:\PortaNative`）はそのまま残してください。
2. 展開先の **Porta-Resume-Windows.cmd** をダブルクリックします。前回 `PORTA_NATIVE_HOME` を指定した場合は、同じ値を設定した PowerShell から起動してください。該当バージョンの作業先とビルド設定が見つからない場合は、新規ビルドを始めずに停止します。
3. 専用の Node.js 24 と npm を確認し、必要なら取得します。「テストには Node.js 24 と npm が必要です。」で停止する場合は、旧版を起動しています。修正版の展開先を確認してください。

再開用ファイルは最大 2 並列でビルドし、成功後にテストを実行します。通常のメニュー 2 も、前回のログにメモリ不足が残っていれば上限を 2 にします。`--jobs` で開始時の並列数を指定できます。Windows のコンパイル中に `LLVM ERROR: out of memory` などを検出すると、並列数を 2、次に 1 まで下げて、同じ出力先でビルドを再試行します。Windows の設定は変更しません。

1 並列でもメモリが足りない場合は、不要なアプリを閉じ、タスク マネージャーの「パフォーマンス」→「メモリ」→「コミット済み」を確認します。Win+R で `SystemPropertiesAdvanced.exe` を開き、「パフォーマンス」の「設定」→「詳細設定」→「仮想メモリ」の「変更」からページング ファイルの自動管理と、保存先ドライブの空き容量を確認してください。ビルド先ドライブの空き容量とコミット上限は別の値です。

### その他のエラー

`set_appcontainer_acls` で `UnicodeDecodeError` が出ていた場合は、修正版を別のフォルダーに展開し、同じ作業先を使って **Porta-Native.cmd → 2** を実行します。取得済みの Chromium と `src/out/Porta` を再利用します。セットアップのやり直し、管理者権限、文字コードのシステム設定変更は不要です。Windows 用の変更では、権限の照合に必要な文字列をバイト列として確認します。権限を確認・設定する処理とその失敗判定は維持しています。

次のエラーが出た場合、画面末尾の「Porta ビルドで失敗した処理」を確認します。詳細は作業先の `src/out/Porta/siso_output` にあります。ログを共有するときはユーザー名や個人情報を除き、該当するエラー行だけを抜き出してください。

## Windows で黒いウィンドウにフォーカスが移る場合や候補表示中に終了する場合

Porta をいったん終了し、ZIP を新しいフォルダーにすべて展開します。展開先の **Porta-Search-Windows.cmd** を開き、起動時に「Windows 検索互換モード v3」と表示されることを確認してください。同じ展開先の **Porta-Native.cmd → 4** でもこの設定を使います。前回のビルド先と通常プロファイルを再利用します。再ビルドや Node.js の取得は行いません。

v3 では子プロセスが新しいコンソールを作成し得る `--enable-logging=stderr` を通常起動から外しました。起動用のコマンド画面は最初に1つ開き、Porta の終了まで残ります。テスト中はこの画面を最小化できます。以前に黒いウィンドウが出ていた間隔を超えるまで、アドレスバーでの入力、タブの追加と切り替え、待機を試し、別の黒いウィンドウにフォーカスが移らないことを確認してください。自動試験用のコマンドは再起動の検証で複数回ブラウザを開きます。

Chromium 156.0.8078.80 の `location_bar_view.cc:1972` は、候補が閉じた状態を示す `kNone` と実際の候補ウィンドウの状態が一致しないときの検査です。以前の検索互換モードでもこの検査で終了する例がありました。v2 以降は Windows の通常ウィンドウで Chromium の実験的な `WebUIOmniboxFullPopup` を有効にし、入力欄と候補をまとめて表示します。入力中の検索ページの先読みと URL の事前描画は引き続き抑えます。候補の見た目や入力時の挙動が変わる場合があります。検索プロバイダーへの候補リクエストは停止しません。

起動後に Cookie 分離の確認を待ち、上部で `porta test` と入力します。候補が表示された状態で Esc を押したり、別のタブを開いて元のタブに戻ったりした後も検索できることを確認します。異常終了時は終了コードと、Chromium の致命的エラーから取得できた場合に限りソースファイル名・行番号を表示します。調査にはその短い表示だけを使い、検索語、ログ全文、クラッシュダンプの共有は避けてください。

## 起動後の確認

- ホームで Cookie 分離の確認が終わるまでログイン操作を待ちます。確認が失敗したら終了してください。同一セッションで上部の ＋、Ctrl+T（Mac は ⌘T）、リンクを新しいタブで開く操作を試します。ログイン状態が同じセッション内で共有され、左側の別セッションには引き継がれないことを確認します。
- サイドバーを折りたたんで再度開き、ウィンドウボタンと横タブが重ならないこと、拡大・縮小時にも操作できることを確認します。
- 通常のプレビュー用データは Windows の `%LOCALAPPDATA%\Porta\ChromiumPreview`、Mac の `~/Library/Application Support/Porta/ChromiumPreview` に保存します。WSL 版や Electron 版からの移行は行いません。1Password はプレビュー用プロファイルに一度設定すると全セッションで利用できます。
- メニュー 5 は独立した `manual-profile` を使います。検証用の保管庫を使い、[公式拡張](https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa) を設定します。A で登録し B で認証した際に、両方で 1Password が表示されて署名が検証され、A の Cookie が B から見えないことを確認します。[確認手順](../tests/passkey-lab/README.md) に従ってテスト項目の削除とサインアウトを行います。サーバーは 15 分で停止します。
- 自動検証は横タブの ＋、セッション内の HttpOnly Cookie 共有、セッション間分離、再起動、仮想 WebAuthn、公式拡張のワーカー起動を対象とします。Windows・Mac のキー操作や実際の保管庫認証は含みません。公式拡張の配布ファイルが変更されるとハッシュ検証で停止します。

## 開発用 ZIP を作る

ビルド済みの OS でのみ作成できます。最初にソース直下で仮想環境を作成し、パッケージ用の依存関係をインストールします。

**Windows PowerShell**

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r native\requirements.txt
.\.venv\Scripts\python.exe -B native\build.py package
```

**Mac**

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r native/requirements.txt
.venv/bin/python -B native/build.py package
```

成功すると専用フォルダーに `Porta-Native-Windows-x64.zip` または `Porta-Native-macOS-arm64.zip` を出力します。Windows は ZIP をすべて展開し、フォルダー構成を保ったまま `Porta/Porta.exe` を使用します。Mac は `Porta.app` を使用します。起動用 Python は同梱します。ブラウザの一部には Chromium の名前とアイコンが残ります。

通常の Porta Required では OS 別の単体テスト、起動アプリへの UI 同梱、Linux でのソース確認を実行します。フルビルドは GitHub Actions の **Native Porta Chromium build** から main を指定して手動起動する構成です。対象 OS と CPU、`porta-chromium` ラベルを備えた専用の一時ランナー、デスクトップのログインセッション、十分な一時領域が必要です。成果物は 3 日間保持し、リリース公開は行いません。
