# 1Password 公式拡張の互換性検証

Windows x64、macOS arm64、Linux x64 で Porta の実際のタブを使い、1Password 8.12.48.25 と Electron 45.7.0 の組み合わせを検証しました。公式拡張のバックグラウンド処理を起動できましたが、デスクトップ版との接続と全タブ共通の設定は実現できていません。検証コードは製品から読み込まず、配布物にも含めません。

## 結果

[Windows と macOS の実行ログ](https://github.com/Kazu1496/porta-tabs/actions/runs/49055233035) の各ジョブで `OBSERVATION` を検索すると、同じ結果を確認できます。

| 構成 | バックグラウンド処理 | 観測結果 |
| --- | --- | --- |
| 標準の Electron | 登録失敗 | `onClicked` の読み取りで例外。登録エラー 15 |
| electron-chrome-extensions 4.10.0 を追加 | 登録失敗 | `WINDOW_ID_NONE` の読み取りで例外。登録エラー 15 |
| 上記に加え、拡張のワーカー内で `browser` にない一部の API を `chrome` から補完 | 初期化完了 | 1Password デスクトップ版への通信が拒否された。ポップアップにサインイン表示を確認できなかった |

- **接続**　[Electron 45.7.0 の実装](https://github.com/electron/electron/blob/v45.7.0/shell/browser/extensions/electron_messaging_delegate.cc#L34-L41) はネイティブメッセージングを拒否します。実行ログの `nativeDenied` はこの接続時の拒否を記録します。ユーザーの Windows の管理ポリシーが原因とは判断できません。
- **ストアと設定**　[Electron の拡張仕様](https://www.electronjs.org/docs/latest/api/extensions) に従って展開した拡張を読み込みました。今回の ID は Chrome Web Store のものと異なります。[1Password の追加ブラウザ連携](https://support.1password.com/additional-browsers/) はストアから拡張をインストールできることを前提としています。別途、検証用 MV3 拡張を同じ ID で二つのタブに入れ、両方のワーカーが応答し、Cookie と `chrome.storage.local` の値が互いに分離されることを確認しました。各タブにインストールするだけでは設定が共有されません。
- **パスキー**　ワーカー起動後、テスト用 HTTPS ページで Chromium の仮想認証器による登録と認証が成功しました。`virtualPasskey` はその結果のみを示します。1Password の保管庫、GitHub の実アカウント、Windows Hello は使っていません。ネットワークを制限したため、オンラインでの拡張単体サインインの可否も未検証です。

## 再実行

GitHub Actions の **1Password compatibility observations** を手動で実行します。成功は検証結果の取得を示します。拡張の動作可否は各構成の `initialized`、`nativeDenied`、`popupSignIn` などを確認してください。外部ストアの配信に依存するため、通常の必須テストとは分けています。

ローカルでは 1Password や実アカウントを設定していない使い捨て環境で、リポジトリのルートから以下を実行します。Node.js 24、Python 3.13、curl、画面が必要です。Linux では最後のコマンドに `xvfb-run -a` を付けます。

```sh
npm ci
npm ci --prefix tests/extension --ignore-scripts
python tests/extension/run.py
```

Chrome Web Store 配布元から取得した CRX3 の署名を検証し、公開鍵から得た ID が `aeblfdkhhhdcdjpifhhbdiojplfjncoa` と一致することを初回に確認しました。再実行時は同一ファイルの SHA-256 を照合し、異なる場合は展開前に停止します。バージョンを更新する際は配布元と署名、ID を再確認してください。検証ごとに新しいプロファイルを使い、テスト用ページ以外の HTTP(S)・WebSocket リクエストを遮断します。拡張ファイルは変更せず、リポジトリにも含めません。


## 配布ファイルの照合

検証用に許可したバージョンは 8.12.48.25 と 8.12.50.20 です。両方について CRX3 の署名3件、署名鍵の一致、開発者公開鍵から得た公式 ID を確認し、`run.py` に SHA-256 と対応するバージョンを記録しています。取得時とキャッシュ使用時の両方で、照合したファイルのバイト列からバージョンを検証して展開します。未確認のファイルは展開しません。上の Electron 互換性の検証結果は当時のバージョンに限ります。
