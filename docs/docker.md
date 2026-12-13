# Mac と Windows で Docker を使う

Docker Desktop を Linux コンテナで起動し、[ソース一式](https://github.com/Kazu1496/porta-tabs/archive/refs/heads/main.zip) を展開します。ターミナルまたは PowerShell で `compose.yaml` があるフォルダを開きます。Compose v2 と BuildKit を使います。最初のイメージ作成にはネット接続が必要です。

## まず単体テストを実行する

```sh
docker compose run --rm --build unit
```

Mac の Apple シリコンでは ARM64、Windows x64 では x64 で、Porta・パスキー検証用サーバー・ビルドスクリプトのテストを実行します。ホストに Node.js、Python や Ubuntu を追加する必要はありません。コンテナに普段のブラウザプロファイルや保管庫を渡す必要もありません。

## Mac で Porta.app を作る

Apple シリコン搭載 Mac のターミナルで実行します。Mac 側で `lipo` と `codesign` が必要です。開発ツールが未導入なら `xcode-select --install` で準備できます。

```sh
bash docker/mac.sh
```

Docker で現行の Electron 版をパッケージ化し、Mac 側でアーキテクチャを確認してローカル用のアドホック署名を付け、署名を検証します。成功時に表示される `open` コマンドを同じフォルダで実行すると新しい `out/mac.XXXXXXXX/Porta.app` が開きます。アプリはホスト上で動きます。既存版と同じユーザーデータを利用するため、既存の Porta を終了してから開き、開発用のアカウントで試してください。

この手順はローカル検証用です。Developer ID 署名や公証は含みません。Linux でのクロスパッケージでは Electron Framework に ASAR の整合性ダイジェストを埋め込めないため、配布用ビルドは引き続き macOS の CI で行います。OS が起動をブロックした場合は、警告を解除せずに内容を確認してください。

## 独自 Chromium の分離テスト

こちらは Linux x64 の実験用ブラウザです。Mac 用アプリの作成だけなら以下の作業は不要です。Apple シリコンでは Docker Desktop の amd64 エミュレーションが必要で、コンパイルが遅くなり、ブラウザのサンドボックスが動作しない場合もあります。先に標準ブラウザで確認してください。安定して長時間ビルドするには x64 マシンを推奨します。

1. Docker Desktop のリソース設定でメモリ 8 GB 以上（推奨 16 GB 以上）と仮想ディスクの容量を確認します。初回は Docker 内と Docker のディスクイメージを置くドライブの両方に空き 100 GB 以上、できれば 150 GB 以上確保してください。事前チェックで見えるのは Docker 内の容量です。Windows では F ドライブに Ubuntu があっても Docker のデータが C ドライブにある場合があります。
2. 以下を上から順に実行します。各コマンドが成功してから次に進んでください。長時間のビルド中はスリープを避けてください。

```sh
docker compose run --rm --build preflight
docker compose run --rm --build test --stock-control
docker compose run --rm --build build
docker compose run --rm --build test
```

| コマンドの末尾 | 役割 |
| --- | --- |
| `preflight` | 空き容量とメモリを確認します。 |
| `test --stock-control` | 標準の Chrome for Testing を仮想画面で起動し、通常タブ間で Cookie が共有されることや仮想認証器を確認します。`PASS stock core` が合格です。 |
| `build` | 固定バージョンのソースを取得し、パッチを適用してコンパイルします。中断時は同じコマンドで再開します。 |
| `test` | 変更版でタブ分離・ポップアップ・再起動・仮想パスキーと 1Password 公式拡張のワーカー起動を確認します。`PASS isolated E2E` が合格です。 |

公式拡張の配布物の変更により検証が停止した場合は、`docker compose run --rm --build test --core-only` で基本テストだけを再実行できます。実際の保管庫でのパスキー認証は自動テストの対象外です。[WSLg と公式拡張を使う手順](../tests/partitions/WSL.md) は既存の WSL ビルドで使用できます。

ビルド出力は Compose の名前付きボリューム `chromium` に残ります。再開時は同じフォルダ、同じ Compose プロジェクト名を使い、ボリュームは削除しないでください。並列数を減らすには `docker compose run --rm --build build --compile-only --jobs 2` を使います。WSL 上の既存のソースや途中成果はこのボリュームに移行されません。既に WSL でビルド中の場合、そのまま完了できます。

テスト専用のコンテナで Chromium がユーザー名前空間の中にサンドボックスを作れるよう、[Moby の既定プロファイル](https://github.com/moby/profiles/blob/a0fa70805f742f7da15b367770d802ea2a86c68b/seccomp/default.json) に `clone`、`setns`、`unshare`、`chroot` の許可を追加しています（[ライセンス](../docker/LICENSE.moby)）。実行は一般ユーザーで、コンテナの全ケーパビリティを削除します。サンドボックスが起動できない場合は標準ブラウザの確認で止め、x64 の Linux または WSL2 環境を使ってください。
