# 独自 Chromium 版で 1Password の導入手順を確かめる

## 自動テスト

リポジトリのルートで、`CHROME` に Linux x64 版 Chromium の実行ファイルを指定します。拡張機能を読み込めるビルドと Xvfb を使います。

```sh
python3 -B -m unittest discover -s browser -p test_workspace.py
node browser/home.e2e.cjs "$CHROME"
xvfb-run -a node browser/sidebar.e2e.cjs "$CHROME"
```

ホームのテストは新しいタブを開くときに渡す URL を確かめます。サイドバーのテストは一時プロファイルで Porta 拡張を読み込みます。外部通信を遮断した状態で、新しいタブの URL と元のタブを確かめます。

## 実機での確認

[Windows・Mac 版の起動手順](../native/README.md#起動後の確認) に沿って Porta を開きます。通常のセットアップでは、普段使う Porta プロファイルに一度だけ拡張機能を追加します。実際のパスキーの登録・認証を試験するときは、[メニュー 5](../native/README.md#メニュー) の専用プロファイルと検証用の保管庫を使います。自動テストは公式拡張の起動までを確認し、保管庫にはサインインしません。

1. 個人用と仕事用の両方で Cookie の分離を確認します。
2. サイドバーで「1Password 設定」を開きます。追加済みなら手順 5 に進みます。
3. 「公式ストアを開く」を押します。新しいタブに [1Password の公式ページ](https://chromewebstore.google.com/detail/aeblfdkhhhdcdjpifhhbdiojplfjncoa) が開きます。
4. 「Chrome に追加」を選びます。権限を確認して追加を承認します。
5. ツールバーの「拡張機能」から 1Password を開きます。必要な場合は 1Password の公式画面でサインインやロック解除をします。
6. 個人用と仕事用の両方で同じ拡張を開けることを確かめます。既に設定していた場合は、設定が変わっていないことも確かめます。
