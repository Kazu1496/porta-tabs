# Porta ローカル依存関係の整理

Docker 集約後の **Windows / WSL に直接入れた Porta 固有の依存関係**を対象にする補助ツールです。クラウド側で作成・疑似環境で検証したもので、利用者の PC の実容量・インストール状態はまだ調査していません。実ファイルは何も削除していません。

## Windows 11 での診断

リポジトリの `tools/local-cleanup` または Windows に展開した `Porta-Docker-cleanup.zip` のフォルダーを開いて、`Porta-Check-Local.cmd` をダブルクリックしてください。入力欄に `Porta-Build.cmd`（または `portabuild.cmd`）、`compose.yaml`、`package.json` のある Porta リポジトリの Windows フォルダーパスを貼り付けます。

この起動ファイルは診断だけです。Windows PATH 上の Node/npm/Python/Git/Docker の有無、Docker Desktop のローカル Linux engine にある Compose の Chromium volume、既存 WSL `Ubuntu-24.04` のツールと完成ビルドの存在、Windows repo の依存フォルダーの存在を表示します。パス・volume 名は原則表示しません。入力欄自体や WSL 標準エラーにはパス等が見えることがあります。

- Python は既存 WSL のものを使用し、追加インストールはしません。WSL の起動自体は発生します。
- PowerShell は使用せず、実行ポリシーも変更・迂回しません。Docker Desktop が停止中でも自動起動しません。
- Docker はローカル named pipe を明示し、リモート context は使用しません。volume の読み取りだけで、pull/build/run/prune は行いません。
- 一部の診断が失敗しても、残りの診断は進めます。WSL が未導入・ディストリビューションがない場合は Windows の結果だけが残ります。診断が応答しない場合はウィンドウを閉じて構いません。
- `present` はインストール済み／存在するという意味だけです。不要・削除可能という判定ではありません。volume の存在だけでは Docker 上でビルド・手動検証が成功することも保証しません。Compose ラベルがない独自 volume は検出しません。
- Windows repo は WSL 経由では存在確認だけで、容量の再帰走査はしません。WSL 側の repo 依存は下記の専用 Python ツールで明示した repo だけを診断します。

Windows 11 の `.cmd`、Docker Desktop named pipe、WSL 連携はこのクラウド環境では実行できず、**実機未検証**です。補助 Python の構文・誤環境拒否・疑似フォルダー操作は検証しています。

## 保護対象

- `/home/porta/porta-chromium/156.0.8078.80` 全体。`src/out/Porta/chrome`、差分ビルド用中間成果、ソース、`depot_tools`、テスト用 Node.js・`lab`、`manual-profile` を含みます。
- Docker の名前付き `chromium` volume、他の volumes・images・containers、WSL 仮想ディスク、Windows の Docker Desktop データ。
- OS の apt パッケージ、グローバル Node/Python、資格情報、ブラウザプロファイル、ソース・ロックファイル・配布成果物。

リポジトリの `docs/docker.md` は「WSL の既存ソースや途中成果は Docker volume に移行されない」と明記しています。Docker 集約だけでは WSL の完成ビルドを不要と判断できません。旧 `lab` の特定情報もないため、本ツールでは `porta-chromium` 内を一切整理しません。

## まず読取専用で確認

`Porta-local-audit.py` と本書を PC に保存します。既存の **Python 3.12 以降**を使用してください。このためだけの追加インストールは不要です。Windows 依存の退避・復元・削除には Windows ネイティブの Python が必要です。Windows で Python がない場合は一括診断の存在確認までに留めてください。WSL から `/mnt/c/...` 等の Windows repo を再帰走査・変更することは拒否します。どちらも対象アプリ・テスト・npm の処理を閉じてから使います。Windows がスリープせず、ファイルを別プロセスが変更しない状態で実施してください。

PowerShell の例（パスは実際の Porta リポジトリに置換）:

```powershell
py -3 .\Porta-local-audit.py --repo 'C:\path\to\porta-tabs'
```

WSL 端末の例:

```bash
python3 -B /mnt/c/path/to/Porta-local-audit.py --repo /home/porta/path/to/porta-tabs
```

既定は dry-run で、指定した repo 内の次の 3 箇所だけを調べます。各場所に隣接する `package-lock.json` が必要です。

- `node_modules`
- `tests/extension/node_modules`
- `tests/passkey-lab/node_modules`

`CANDIDATE` は再生成できる依存フォルダーの存在と論理ファイルサイズ、`ABSENT` は未導入です。候補表示だけでは「現在不要」と確定しません。リンク・ジャンクション等の reparse point が対象パスにあれば停止します。書き込みは同じ OS のローカルファイルシステムに限定し、WSL の Windows マウント、Windows の UNC/WSL 共有、repo 内の別マウントを拒否します。依存内部のリンク先は走査・削除しません。論理サイズは実際に解放できるディスク容量とは異なります。

任意の WSL キャッシュ調査は Ubuntu-24.04 の porta ユーザーで `bash /mnt/c/path/to/Porta-local-audit.sh`。環境を取り違えると停止します。共有 npm / Electron / Playwright / apt キャッシュの容量とツールの場所だけ表示します。これらは他プロジェクトでも使うため、本ツールの退避・削除対象ではありません。Node/npm の設定・認証情報は読みません。

## 候補の退避・復元・確定削除

Docker 側で必要な作業を実行できることを先に確認してください。依存を退避すると、その repo でホスト上の Electron 起動・テスト・パッケージ作成はできなくなります。WSL の保護対象ビルドと手動検証用 lab はそのまま残ります。

以下は WSL の例です。PowerShell では先頭を `py -3 .\Porta-local-audit.py` に置き換えられます。

```bash
# 明示的に退避する。同じ repo 内の .porta-deps-retired-<ID> に移動するだけ。
python3 -B Porta-local-audit.py --repo /actual/porta-tabs --stage

# 表示された STAGED の絶対パスを指定して元に戻す。
python3 -B Porta-local-audit.py --restore /actual/porta-tabs/.porta-deps-retired-<ID>

# Docker で支障がないことを確認した後、退避済みの依存だけ確定削除する。
python3 -B Porta-local-audit.py --purge /actual/porta-tabs/.porta-deps-retired-<ID> --confirm-retired-only
```

`<ID>` を含む例のパスは実際の出力に置き換えてください。退避中は容量が減りません。復元先に既存の依存があれば上書きせず停止します。退避フォルダーや manifest は編集・移動せず、復元または削除が済むまで保持してください。退避フォルダーは commit や Docker build context に含めないでください。確定削除後は退避から戻せません。再導入には lockfile に対応する npm 依存の取得と、Electron 等のインストール処理が必要です。

削除しても WSL/Docker の仮想ディスクファイルや F ドライブの占有量が自動で縮小するとは限りません。VHD の圧縮・Docker prune・apt autoremove はこの手順には含めません。

## 検証範囲

クラウド内の専用疑似フォルダーで dry-run 無変更、退避と復元、確定削除の明示フラグ、復元上書き防止、依存内部リンク先の保持、対象・repo 自体のリンク拒否、Chromium 保護、範囲外 manifest 拒否を確認しました。Windows ネイティブ / WSL 実機の操作は未実施です。ツールはネット接続・Docker 操作・パッケージマネージャー実行を行いません。
