# Porta を Windows・Mac アプリとして配布するまで

[ソースリリース v0.7.0](https://github.com/Kazu1496/porta-tabs/releases/tag/v0.7.0) から、開発ツールのない PC でも起動できる署名済みアプリを作るための作業表です。GitHub Releases からの直接配布を想定しています。

現時点で配布しているのはソースです。メニュー **6** は開発用 ZIP の作成と再テストまでを行います。Windows では Porta の発行元署名がなく、Mac では外側のアプリに仮署名を付けています。以下の **C** と署名検証コマンドは v0.7.0 の公開後に追加したものです。

## まず手元で確認する

1. 診断を含むソース ZIP を新しいフォルダーに展開します。既存のビルドやプロファイルは移動しません。
2. Windows は **Porta.cmd**、Apple シリコン Mac は **Porta.command** を開き、**C** → **Enter** を押します。起動メニュー用の Python があれば、Chromium のビルド前でも確認できます。
3. 「未検出」のツールと「候補は 0 件」の項目を確認します。「照会できません」は未取得を意味しません。管理端末の制限、キーチェーンや証明書ストアへのアクセスを確認します。

| 対象 | 検出するもの | この診断では判定できないこと |
| --- | --- | --- |
| Windows x64 | 指定の Windows SDK の SignTool と、現在のユーザーの個人ストアにある有効期間内で秘密鍵に関連付けられたコード署名証明書の候補数 | 発行元の公的な信頼、鍵の利用可否、クラウド署名の契約・権限、SmartScreen の評価 |
| macOS arm64 | codesign、spctl、Xcode の notarytool と stapler、キーチェーンで有効な Developer ID Application の候補数 | 公証用アカウントの設定、Apple の審査結果、別の Mac での初回起動 |

診断は読み取り専用です。証明書の内容、個人名、拇印は表示しません。ビルド、署名、Apple への送信は行いません。証明書ファイル、秘密鍵、PIN、パスワードをチャットや Git に置かないでください。

## 署名の準備

### Windows

- [ ] 配布名義を個人または法人で決めます。日本の個人名義で直接配布する場合は、日本在住の個人に対応し、Windows で信頼される認証局のコード署名サービスを確認します。トークンやクラウド鍵の要件、発行元として表示される氏名も契約前に確認します。
- [ ] 法人の場合は [Microsoft Artifact Signing の Public Trust の対象条件](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) も確認します。日本の組織は対象に含まれますが、個人の対象は米国とカナダに限られます。クラウド署名では C の候補が 0 件でも利用できる場合があります。
- [ ] SignTool が見つからなければ、Windows SDK の署名ツールを追加します。秘密鍵は OS の証明書ストアから利用できるトークンや署名サービスで管理します。署名者の選択と、発行元照合に使う証明書の拇印を配布物から独立して管理します。

### Mac

- [ ] [Apple Developer Program](https://developer.apple.com/programs/) の加入状況と配布名義を確認します。Mac App Store 外の配布には [Developer ID Application 証明書](https://developer.apple.com/help/account/certificates/create-developer-id-certificates) を取得し、署名に使う Mac のキーチェーンで秘密鍵と対にします。
- [ ] Xcode の初期設定を完了し、Team ID を確定します。公証用の認証情報は `xcrun notarytool store-credentials` の対話入力で専用のキーチェーンプロファイルに保存します。プロファイルの設定と公証への提出は別の作業です。

## 実装と配布のチェックリスト

| 順序 | 作業 | 完了条件 |
| --- | --- | --- |
| 1 | 共通の製品情報 | バージョン、発行元、アプリ ID、アイコン、ヘルプ、著作権・第三者ライセンスを確定する。起動画面やバージョン情報の開発版表記を整理する。 |
| 2 | データを保護する | 現行の ChromiumPreview プロファイルの扱いを決める。既存プロファイルの退避と新旧版の同時起動防止を確認し、更新後もログイン状態、セッション名、1Password の設定を保持する。 |
| 3 | OS 別のビルド | [ビルド手順](../native/README.md) で対象コミットを固定し、Windows x64 と Mac arm64 で Chromium とランチャーを作成する。既存の Windows ビルドは入力が一致すれば再利用する。Mac には Mac 向けの本体が必要。 |
| 4 | Windows の署名 | 由来を確認した同梱ファイルの一覧を作る。自社ビルドの chrome.dll、chrome.exe、Porta.exe などに [SignTool で SHA-256 と RFC 3161 タイムスタンプ](https://learn.microsoft.com/en-us/windows/win32/seccrypto/using-signtool-to-sign-a-file) を付ける。第三者の署名を維持し、未署名の依存物は個別に審査する。 |
| 5 | Mac の署名 | [Chromium 固定版の署名対象](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.80/chrome/installer/mac/signing/parts.py) に合わせる。Renderer、GPU などの権限を分け、Hardened Runtime とタイムスタンプを使い、ヘルパー、フレームワーク、Chromium.app、Python 同梱部分、Porta.app の順に内側から署名する。[一括の deep 署名を避ける](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac)。 |
| 6 | インストール形式 | Windows は署名済みインストーラーとアンインストーラー、Mac は署名済み DMG を用意する。初回起動に Python、Node.js、WSL、Docker、開発環境を要求しない。アンインストール時に利用データを無断で消さない。 |
| 7 | Mac の公証 | [Apple の公証手順](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) に従う。Porta.app を ZIP で提出し Accepted を確認後、チケットを .app に添付する。これを収めた最終 DMG も署名・公証してチケットを添付する。ZIP 自体には添付できない。 |
| 8 | 配布前の試験 | 下記のアプリ署名検証に加え、外側のインストーラーや DMG の署名・公証を検証する。[AC07 の7件と AC08 の5件](acceptance.md) を両 OS で確認する。ウェブから取得した配布物で新規インストール、起動、更新、削除、失敗時の復旧を試す。 |
| 9 | 公開 | ソース、ビルド来歴、SHA-256、検証結果を照合し、確認済みの OS 別成果物のみをリリースに添付する。証明書更新・失効時の対応、Chromium のセキュリティ更新担当を決める。 |
| 10 | 後続の自動更新 | AC09 として署名検証付きの更新経路、誤った配布先・古い版・破損した更新の拒否、ロールバック、セッション保持を試験する。 |

署名が有効でも [SmartScreen が新しい配布物に警告を出すことがあります](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)。警告時は実行を止め、発行元、取得元、ファイルの照合結果を調べます。OS の保護設定は維持します。

## 署名済みのアプリを検証する

インストール予定のアプリを別の場所に展開し、信頼できる発行元情報を手元で指定します。アプリは起動しません。開発用 ZIP はこの検証を通過しません。

**Windows PowerShell**

```powershell
$publisher = Read-Host '事前に確認した署名証明書の拇印（16進数40桁）'
py -3 -B native\signing.py --verify '.\Porta' --publisher $publisher
```

全 EXE、DLL、PYD を [SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool) の `verify /pa /all /tw` で調べます。タイムスタンプ欠落などによる警告も失敗です。Porta.exe、chrome.exe、chrome.dll は指定した拇印とも照合します。拇印は証明書の識別用です。証明書がローテーションされる場合は、そのビルドで使用した証明書の情報を別途確認します。

**Mac のターミナル**

```bash
printf 'Apple Team ID を入力してください '
read -r team
python3 -B native/signing.py --verify './Porta.app' --publisher "$team"
```

内蔵 Chromium と外側のアプリで Developer ID Application と Team ID、入れ子の署名の整合性を確認します。さらに Porta.app の公証チケットと Gatekeeper の判定を確認します。

両 OS ともコマンド終了値が 0 の場合のみ署名検証は合格です。これは実機での機能試験、成果物ハッシュの照合、外側のインストーラーや DMG の検証とは別に実施します。
