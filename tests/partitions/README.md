# Chromium の標準タブでサイトの保存先だけを分ける実験

前回の [固定 A/B タブ版](chromium.patch) では、WSL2 で保存領域の分離と再起動の自動テストに合格し、利用者が 1Password のパスキー認証に成功しました。今回の [リンク継承パッチ](session-links.patch) はソースへの適用・取り消しと標準版での比較試験まで確認済みです。リンク継承を組み込んだ実行ファイルは未検証です。

## 保存タブのホーム

[Porta-WSL.cmd の 1 またはビルドメニュー 8](WSL.md) は従来の固定 A/B の保存領域を専用プロファイルで使用します。ホーム画面は同じ名前で異なる値の HttpOnly Cookie を設定し、両タブが書き込みを確認した後で再読してから検索欄を有効にします。ブラウザの履歴や拡張の保存先は共通です。標準 Chrome の同一コンテキストでの拒否と別コンテキストでの成功は CI で確認し、変更版自体の保存領域は専用ビルドの E2E で検証します。

## 常設サイドバーでのセッション継承

常設版では画面上部の横タブ列の ＋ や Ctrl+T、Web ページ内で新しいタブに開く HTTP / HTTPS リンクは元のセッションの保存領域を使います。リンク元のタブが「仕事用」なら新しいタブも「仕事用」です。リンク先の URL が「個人用」で開いているページと一致しても所属は変わりません。各セクションの「＋」はそのセクションに独立した一時セッションを作ります。

[横タブ列のパッチ](session-bar.patch) は常設サイドバーと同じ拡張の別ビューをアドレスバー上に配置します。表示対象は現在のウィンドウで選択中のタブとセッション ID が同じタブです。標準版での `xvfb-run -a node browser/tabbar.e2e.cjs "$BROWSER"` はテスト用のセッション ID を割り当てて表示と操作を検査します。実際のセッション ID、ネイティブの配置と Cookie は変更版の `frame_test.py` で検査します。

## 常設サイドバーを使わない一時タブの実験

[WSL のメニュー 7](WSL.md) または専用プロファイルと `--porta-independent-tabs` を指定した起動が対象です。通常ウィンドウで Ctrl+T または ＋ から空の新規タブを作る経路で、ブラウザがランダムな UUID を割り当てます。タブごとの保存領域はメモリ上に置きます。起動時の空白タブは共有領域です。拡張設定はプロファイル単位です。履歴やダウンロードなどを含めた完全なプライバシー分離は提供しません。

Linux のビルドスクリプトが使う専用の Xvfb 内で、実際の Ctrl+T による追加、同じ URL での 5 項目、別サイトからの復帰、再読み込み、拡張設定、仮想パスキー、片方を閉じて新規作成したタブを検査します。`libXtst` と X11 が必要です。標準版では共有を期待し、変更版では新規タブの初期値が空で互いに影響しないことを要求します。1Password 公式ワーカーの起動だけでは実際の認証成功を判定できません。

[前回の CEF 実験](../chromium/README.md) はプロファイルを分けたため、拡張の設定まで分かれました。今回は Chromium 156.0.8078.80 の標準タブ、プロファイル、拡張機能をそのまま使い、サイトに割り当てる `StoragePartition` を変える設計です。

## 比較テスト

一つのローカルサイトに A、B、通常の 3 タブを開きます。A に a、続いて B に b を保存します。表の各セルは A、B、通常タブの順で、空は値がない状態です。

| 確認時点 | 標準版の実測 | パッチ版の合格条件 |
| --- | --- | --- |
| 初回起動 | 空・空・空 | 空・空・空 |
| A に保存後 | a・a・a | a・空・空 |
| B に保存後 | b・b・b | a・b・空 |
| ブラウザ再起動後 | b・b・b | a・b・空 |

- サーバーに送られる HttpOnly Cookie、localStorage、IndexedDB、Cache Storage、Service Worker の登録を個別に検査します。A と B を完全に同じ URL に移動した後と、別サイトを経由して戻った後も検査します。HTTP ディスクキャッシュは検査対象外です。
- 初回の終了前には、最後のテストデータ書き込み完了から6秒に満たない分だけ待ち、3タブの5項目を再照合します。[Chromium 156 の通常の保存間隔](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/components/services/storage/dom_storage/local_storage_impl.cc#48)の5秒に、処理の余裕を1秒加えています。経過時間からディスクへの保存完了は判断できません。再起動時は最初の読み取りで厳密に照合し、欠落や混入があれば再読込せずに失敗します。書き込み直後の即時終了はこの試験の対象外です。
- A が開いたポップアップを `127.0.0.1` から B と同じ localhost の URL にリダイレクトします。A の 5 項目が読め、元タブへの完了通知が届き、ポップアップで追加した HttpOnly Cookie が A に反映されることを検査します。標準版では B と通常タブにも反映され、変更版では A にだけ反映されることが合格条件です。
- 検証用の Manifest V3 拡張で、各タブから同じウィンドウの 3 タブが列挙できること、A の `chrome.storage.local` への書き込みが B と通常タブにも見え、再起動後にも残ることを確認します。
- 1Password 8.12.48.25 は同じ拡張 ID で有効になり、公式ワーカーを一つ検出しました。設定共有の検査に使うのは検証用拡張です。公式拡張は [検証済みの配布物](../extension/README.md) を展開して読み込んでいます。通常のストア導入、デスクトップ版との接続、保管庫のロック解除、保存・入力、パスキーの選択は別途確認が必要です。

[Windows x64 と macOS arm64 のログ](https://github.com/Kazu1496/porta-tabs/actions/runs/49061304959) で `PASS stock` は標準版の共有動作を確認したことを示します。Linux x64 では標準版を分離の合格条件でも実行し、A の値が B の全 5 項目に現れた時点で失敗することを確認しました。

## 変更点と制約

`--porta-lab-port` がある場合に限り、起動処理で指定ポートの `http://localhost` の 2 ページに別の永続領域を割り当てます。専用の起動パラメーターをブラウザ側から渡し、[SiteInstance::CreateForFixedStoragePartition](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/content/public/browser/site_instance.h#252) を使って通常のタブを作成します。`/plain` は標準領域のままです。移動先のページから領域を選ぶ仕組みは追加していません。

Chromium の [ナビゲーション処理](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/content/browser/renderer_host/navigation_request.cc#4700) と [別の SiteInstance を作る処理](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/content/browser/renderer_host/render_frame_host_manager.cc#4096) に固定領域を維持する実装があります。実際の保存、再起動、拡張との組み合わせは変更版での実測が必要です。

固定 A/B と一時タブの実験を製品化する前に、Porta 側で管理する永続 ID の割り当て、タブの複製・復元・削除、ポップアップと OAuth の継承範囲、拡張の権限、署名と更新の検証が必要です。

## 仮想パスキーの試験中にフォーカスが外れたとき

ポップアップを閉じた後、localhost 上で仮想パスキーを登録・認証します。試験用の拡張で選択中のタブ ID を確認し、ページの表示状態とフォーカスも確認します。対象が非アクティブな場合や Chromium がフォーカス喪失を明示した場合に限り、最大 3 回までタブを選び直します。キャンセルや検証エラーはその場で失敗します。

Windows で `Virtual WebAuthn focus timeout` が出た場合は、画面ロックを解除し、試験用のウィンドウを最小化せずに再実行してください。この試験に 1Password へのログインは不要です。実際の保管庫を使った認証は別途確認します。

## 再実行

個人のアカウントや 1Password を設定していない使い捨て環境で実行してください。Node.js 24、Python 3.13、Git、curl、画面、macOS と Linux では unzip が必要です。テストは一時プロファイルを使い、外部通信を制限します。取得するソース、ブラウザ、拡張は SHA-256 を照合します。

```sh
npm ci --ignore-scripts
npm ci --prefix tests/passkey-lab --ignore-scripts
python tests/partitions/run.py --check-patch
python tests/partitions/run.py --stock
```

最初に公式拡張を読み込まずに保存領域・ポップアップ・検証用拡張・仮想パスキー・再起動を検査します。次に Web Store の配布物を検証し、別の一時プロファイルで公式拡張を含めた同じ検査とワーカーの起動確認を行います。配布物の変更や取得失敗は全体の失敗として扱います。`--stock` または `--isolated 実行ファイル` に `--core-only` を追加すると最初の段階だけ再実行できます。

GitHub Actions の **Chromium source patch and stock control** は上記を手動実行します。固定版ソースへのパッチ適用と標準版での比較が対象です。製品の必須 CI からは独立しています。

リンクの検査では、別タブ指定、Ctrl（Mac は Command）＋クリック、中央クリック、`window.open` の `noopener`、別サイト経由のリダイレクトを試します。専用の Xvfb では右クリックの「新しいタブで開く」も実行します。同一サイトへの初回リクエストの HttpOnly Cookie、子タブから親への書き込み、さらに開いたタブでの継続を調べます。別サイトから戻るときは SameSite 属性を考慮し、到着後に保存領域を検査します。標準版では全タブの共有、変更版では同じセッション内の共有と別セッションの分離を期待します。

### 変更版の検証

Windows 11 では [WSL2 Ubuntu 用の手順](WSL.md) に沿って `tests/partitions/Porta-WSL.cmd` の **6** から開始できます。中断後は同じ作業先で再開できます。

Chromium の [公式ビルド手順](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/docs/get_the_code.md) に従い、専用のソースツリーをタグ `156.0.8078.80` とその依存関係に同期します。[Linux のビルド要件](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/docs/linux/build_instructions.md#system-requirements) は空き 100 GB 以上で、今回の検証環境の空き容量は約 25 GB です。

以下は Linux での例です。環境変数 `PORTA` にこのリポジトリの絶対パスを指定し、Chromium の src で実行します。

```sh
git apply --check "$PORTA/tests/partitions/chromium.patch"
git apply "$PORTA/tests/partitions/chromium.patch"
git apply --check "$PORTA/tests/partitions/independent-tabs.patch"
git apply "$PORTA/tests/partitions/independent-tabs.patch"
git apply --check "$PORTA/tests/partitions/porta-shell.patch"
git apply "$PORTA/tests/partitions/porta-shell.patch"
git apply --check "$PORTA/tests/partitions/porta-window-controls.patch"
git apply "$PORTA/tests/partitions/porta-window-controls.patch"
git apply --check "$PORTA/tests/partitions/session-tabs.patch"
git apply "$PORTA/tests/partitions/session-tabs.patch"
git apply --check "$PORTA/tests/partitions/session-links.patch"
git apply "$PORTA/tests/partitions/session-links.patch"
git apply --check "$PORTA/tests/partitions/session-bar.patch"
git apply "$PORTA/tests/partitions/session-bar.patch"
git apply --check "$PORTA/tests/partitions/caption.patch"
git apply "$PORTA/tests/partitions/caption.patch"
git apply --check "$PORTA/tests/partitions/compact-frame.patch"
git apply "$PORTA/tests/partitions/compact-frame.patch"
git apply --check "$PORTA/tests/partitions/sidebar.patch"
git apply "$PORTA/tests/partitions/sidebar.patch"
gn gen out/Porta --args='is_debug=false symbol_level=0'
autoninja -C out/Porta chrome
xvfb-run -a env PORTA_LIVE_TABS=1 python3 -B "$PORTA/browser/frame_test.py" "$PWD/out/Porta/chrome"
xvfb-run -a env PORTA_LIVE_TABS=1 python3 "$PORTA/tests/partitions/run.py" --isolated "$PWD/out/Porta/chrome"
```

[常設版のセッション](WSL.md#同じセッションでタブを追加する)の検査には Xvfb が必要です。Xvfb を使わない場合は `frame_test.py` を省き、`run.py` の先頭の `xvfb-run -a env PORTA_LIVE_TABS=1` を外します。その場合、Ctrl+T、一時セッションと右クリックメニューの試験は省略されます。Windows では chrome.exe、Mac では Chromium.app 内の実行ファイルを指定します。分離テストは指定された実行ファイルだけを使い、標準版に自動で切り替わることはありません。パッチに含まれる上流のソース断片には [Chromium のライセンス](LICENSE.chromium) が適用されます。

### GitHub Actions でビルドする場合

[Build Chromium and verify isolated tabs](https://github.com/Kazu1496/porta-tabs/actions/workflows/browser-build.yml) は対象のパッチを含むブランチで手動実行します。パッチ版の成否は `dedicated-build` で判断します。

- `hosted-capacity` は標準 Ubuntu ランナーで空き容量を検査します。[実測](https://github.com/Kazu1496/porta-tabs/actions/runs/49062937845) は空き 13 GB、2 CPU、メモリ 7.7 GiB でした。空き容量が 100 GB を下回る場合はビルド前に停止します。
- `dedicated-build` は `self-hosted`、`linux`、`x64`、`porta-chromium` の全ラベルを持つ専用ランナーで実行します。ランナーの登録や有料マシンの作成は行いません。検証専用の使い捨て VM に [Chromium のビルド依存関係](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/docs/linux/build_instructions.md)、Git、curl、Xvfb、xauth と動作する Chromium サンドボックスが必要です。作業領域は RUNNER_TEMP です。ソース・依存関係・ビルド生成物用に余裕を持ったディスクを用意してください。
- [ビルドスクリプト](build-linux.sh) は depot_tools と Chromium のリビジョンを固定し、依存関係の同期、パッチ適用、GN、autoninja、分離条件での E2E を実行します。実アカウント、保管庫、配布用署名は使いません。専用ランナーでの完走は未確認です。

[標準ブラウザでの比較](https://github.com/Kazu1496/porta-tabs/actions/runs/49063151707) では、各タブで仮想認証器の登録・認証と改ざん・再送の拒否を検査します。現在はこれに加え、仮想認証器間でテスト用パスキーの同期を再現し、タブ A の登録に対してタブ B の署名を検証します。公式拡張のワーカー起動は、実際の 1Password による署名を示すものではありません。[本人操作による確認手順](../passkey-lab/README.md) は別に用意しています。
