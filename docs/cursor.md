# WSLg で Porta のカーソルを調整する

Windows 11 で [ビルド済みの Porta](../tests/partitions/WSL.md#ビルド済みの-porta-を開く) を使う場合の手順です。再ビルドは不要です。

1. 起動中の Porta をすべて閉じます。
2. 更新したソースの `tests/partitions/Porta-WSL.cmd` で **1** を選びます。既定のサイズは 18 px が目安です。
3. サイズを変える場合は Porta を閉じ、`compose.yaml` があるフォルダーで PowerShell を開きます。
4. Ubuntu-24.04 の porta ユーザーで 16 px を試すには、次のコマンドを実行します。

```powershell
wsl.exe -d Ubuntu-24.04 -u porta --exec /usr/bin/env PORTA_CURSOR_SIZE=16 /bin/bash tests/partitions/build-linux.sh --home
```

ビルドした環境に合わせて `-d` と `-u` の値を変えてください。`PORTA_CURSOR_SIZE` には 1～128 を半角数字 1～3 桁で指定します。空欄や範囲外の値は 18 として扱います。表示サイズはテーマや画面の倍率によって変わります。

この指定は今回の Porta 起動だけに効きます。`tests/partitions/Porta-WSL.cmd` の **1** で起動し直すと既定値に戻ります。対象は WSLg の標準の X11 画面（`DISPLAY=:0` または `:0.0`）です。Wayland しか使えない環境では従来の設定で起動します。

## 実機で表示を確認する

テスト用の環境で、既定値と変更後の両方を確認してください。

1. ホームで Cookie の分離確認が終わるまで待ちます。確認に失敗した場合は Porta を閉じてください。
2. ホームの余白で、矢印が隣の操作対象を隠さないことを確認します。
3. 検索欄にマウスを移動し、文字入力用の I 字が文字を隠さず、狙った位置を選べることを確認します。
4. `https://example.org/` を開き、リンク上で手の形に変わり、リンクを選べることを確認します。
5. Windows と別の Linux アプリに移動し、カーソルの大きさが Porta の起動前と同じことを確認します。
