# 1Password 公式拡張の配布ファイルの照合

Chromium の [受け入れ試験](../../docs/acceptance.md)、[ストレージ分離試験](../partitions/README.md)、[CEF の検証](../chromium/README.md) は [共通の照合処理](run.py) を使います。通常利用時は [公式ストアから追加](../../docs/onepassword.md) します。

検証用に許可したバージョンは 8.12.48.25 と 8.12.50.20 です。両方について Chrome Web Store 配布元の CRX3 の署名3件、署名鍵の一致、開発者公開鍵から得た公式 ID `aeblfdkhhhdcdjpifhhbdiojplfjncoa` を確認し、SHA-256 と対応するバージョンを記録しています。

取得時と手元のファイルの使用時の両方で、30,000,000 バイトを上限に SHA-256 を照合し、同じデータから manifest のバージョンを確認します。一致した場合のみ一時フォルダーに展開します。配布物が変わった場合は、配布元、署名、ID、バージョンを再確認してから許可リストを更新してください。拡張本体はリポジトリに含めません。

Windows・Mac・Linux の[受け入れ試験](../../docs/acceptance.md#公式拡張の取得で停止した場合) では、すでに入手した公式の配布ファイルを `--crx` で指定できます。指定を省略すると Chrome Web Store から取得します。通常の Porta プロファイルにはインストールしません。
