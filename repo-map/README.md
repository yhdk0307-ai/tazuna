# repo-map — リポジトリの構造図

リポジトリのフォルダ・ファイルと、その間の関係（`contains` 入れ子・`imports` コードの import・`links` 文書のリンク・
規則で足した線）を抜き出して、図エンジンで開ける graph JSON にする。
中身は図エンジンの抽出器（`engine/bin/bootstrap.mjs`・`engine/bin/extract.mjs`）で、ここにあるのは
**そのリポジトリの置き場所で呼ぶための薄い入口**だけ（依存ゼロ・Node 18+・ネットワークに触れない）。

## 使う（リポジトリの中ならどこからでも）

```bash
node tools/tazuna/repo-map/repo_map.mjs init      # 規則ファイルを対話で作る（あれば何もしない）
node tools/tazuna/repo-map/repo_map.mjs build     # graph JSON を書く
node tools/tazuna/repo-map/repo_map.mjs open      # 見る方法（サーバのコマンドと URL）を出す
```

| サブコマンド | すること |
|---|---|
| `init` | 規則ファイルを作る（図エンジンの `bootstrap.mjs`）。**既にあれば上書きしない**。`--yes` で対話なし（既定を採用）、`--preset generic\|embedded\|webapp` で種類を指定 |
| `init --update` | 既存の規則に、まだどのスコープにも入っていないフォルダの分だけ聞いて足す（既存のスコープ id は動かない） |
| `build` | 抽出する（図エンジンの `extract.mjs`）。overlay があれば重ねる。`--` の後ろは抽出器へそのまま渡す（例: `build -- --max-depth 3`） |
| `open` | リポジトリ直下で立てる静的サーバのコマンドと、図エンジンで開く URL を出す |
| `paths` | 使う置き場所（設定と既定値の結果）を出すだけ |

## 置き場所（`tazuna.config.json` の `repo_map`）

設定ファイルは今いる場所から上へ探す（`.git` のある所で止まる）。パスは**設定ファイルのある場所からの相対**。
書かなければ既定値。

```json
{
  "repo_map": {
    "root": ".",
    "rules": "tazuna/repo_map/rules.json",
    "overlay": "tazuna/repo_map/overlay.json",
    "out": "tazuna/repo_map/graph.json"
  }
}
```

| キー | 何か | 誰が書く |
|---|---|---|
| `root` | 抽出する範囲（モノレポの一部だけなら `packages/app` など） | 人 |
| `rules` | 規則ファイル: スコープ（管理対象の区分け）・層・役割・公開範囲・足す線 | `init` が作り、人が直す |
| `overlay` | 人が育てる重ね書き: 説明・タグ・意味の線・手で作った要約図。**あるときだけ**使う | 人（AI の提案を人が採ったもの） |
| `out` | 生成物の graph JSON。作り直せるので手で直さない | `build` |

## 公開範囲（必ず読む）

- graph JSON には**そのリポジトリの全ファイルツリー**（と説明文）が入る。非公開のリポジトリの図を公開ホストへ置かない
- 規則の `visibility` は `init` が聞く（既定 `private`）。**`visibility` の無い規則では `build` しない**
- 図の箱の右下に 🔒（非公開）／🌐（公開）が出る。`private` の図を公開ホストから開くと赤帯で警告が出る
- `build -- --preview` はファイル本文の先頭まで図に入れる。使うのは手元で見るときだけ

## 検査

```bash
node tools/tazuna/repo-map/tests/test_repo_map.mjs   # 架空のリポジトリを一時フォルダに作って init → build → open
```

規則・overlay・提案の往復の詳しい書き方は図エンジンの `BOOTSTRAP.md`・`GRAPH_CONTRACT.md`（§7.5 overlay・§11 提案・§13 公開範囲・§22 bootstrap）。
