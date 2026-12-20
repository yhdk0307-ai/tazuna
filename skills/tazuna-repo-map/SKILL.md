---
name: tazuna-repo-map
role: 研究
pages: [{label: リポジトリ解析の作法, path: RULES.md}]
description: いま開いているリポジトリの構造図（フォルダ・ファイル・import・文書リンク・スコープ）を、図エンジンで開ける graph JSON として作る・直す・作り直す。区分け（スコープ）や説明は AI が案を出し、人が採ったものだけを残す。「このリポジトリの構造図を作って」「repo-map」「構造図を更新して」「/tazuna-repo-map」で発動。
user-invocable: true
---

# tazuna-repo-map — リポジトリの構造図

**機械が抜き出す全量**（規則ファイル → `build`）と、**人が意味づけする要約**（overlay）を分けて持つ。
graph JSON は生成物で、手で直さない。直すのは規則ファイルと overlay だけ。

- 入口: `node tools/tazuna/repo-map/repo_map.mjs <init|build|open|paths>`（リポジトリの中ならどこからでも）
- 置き場所: `tazuna.config.json` の `repo_map`（`root` `rules` `overlay` `out`。設定ファイルからの相対）。
  無ければ `tazuna/repo_map/{rules,overlay,graph}.json`。最初に `paths` で確かめ、変えたいならユーザーに聞いて設定に書く
- 配ったフォルダ（`tools/tazuna/`・`.claude/skills/tazuna-*`）は直接いじらない

## 段取り（一段ずつ。人の返事を受けてから次へ）

| 段 | AI がやること | 人に渡すもの | 次へ進む条件 |
|---|---|---|---|
| **0 確認** | `paths` を実行。公開範囲を聞く（このリポジトリは公開か・図をどこで見るか） | 置き場所と質問 | 答え |
| **1 規則** | `init --yes` で下書きを作る（人が端末で答えたいなら `init` を人に打ってもらう）。出たスコープ一覧を見せる | スコープ（id・層・範囲）の表 | 人が採否・名前・層を決める |
| **2 抽出** | 人の答えを規則ファイルに入れて `build`。警告（小さすぎる箱・どこにも属さない線・未解決の import）を短くまとめる | 警告の要約 ＋ `open` の URL | 人が図を見た |
| **3 意味づけ** | 説明・タグ・意味の線・要約図を**提案**として出す（下の「直し方」） | 提案の一覧 | 人が採った分だけ overlay へ |
| **4 作り直す** | 構造が変わったら `build`。新しいフォルダがスコープに入っていなければ `init --update` | 差分の要約 | ― |

- 段 1 で層やスコープを**当てにいかない**。bootstrap の推測（`⚠ 層を推測で置いたもの`）はそのまま人に見せて聞く
- 公開範囲は**既定 `private`**。人が「公開リポジトリ」と言わない限り変えない。`visibility` の無い規則では `build` が止まる（それで正しい）

## 直し方（人が手綱を握る）

1. **規則（スコープ・層・役割・除外）**は人が決める。AI は表で案を出し、人の答えをそのまま規則ファイルへ入れる
2. **説明・タグ・意味の線・要約図**は overlay に入る。AI は直接書かずに**提案ファイル**で出す:
   - 提案: `<overlay のフォルダ>/overlay.proposals.json`（形は図エンジンの `GRAPH_CONTRACT.md` §11.1）
   - 人の判定: 図ツールで File ▸ Open proposals… → ✓ / ✗（✗ には理由）→ Send decisions（判定を送る。送り先が無い環境ではコピーされるので AI に貼る）
   - 反映: `node tools/tazuna/engine/bin/apply.mjs --overlay <overlay> --proposals <提案> --decisions <判定> --graph <out>` → `build`
   - 却下理由は次の提案の前提にする。同じ案を出し直さない
3. 人が「そのまま入れて」と言った小さな直し（1 つのノードの説明など）は overlay に直接書いてよい。書いた id を返答に出す
4. 図ツールでの手置きの配置は graph JSON に残るが、`build` で上書きされる。残したい配置は overlay の該当ビューへ写す
5. 外部サービス（公開先・実行基盤など）の関係は `node tools/tazuna/engine/bin/discover_externals.mjs <root> --rules <rules>` で証拠つきの候補を出し、採否は人が決める
6. **要約図の見た目は図エンジンが決める**（GRAPH_CONTRACT §102・§110・§111）。データ側で守るのは 3 つ: 重要度（`importance`）は**枠（スコープの帯）の単位**で付ける（同じ枠の箱は枠で一番高い重要度に全員そろうので、1 つだけ上げても差は出ない）／箱と枠の名前は短い名詞／日本語と英語は「日本語 / English」で書く（図ツールの JA/EN で片方だけ出る）

## 公開範囲（毎回確かめる）

- graph JSON は**全ファイルツリーと説明**を含む。非公開リポジトリの図は公開ホスト・公開リポジトリへ置かない
- 図の箱の右下に 🔒／🌐。`private` の図を公開ホストから開くと赤帯の警告が出る
- `build -- --preview`（ファイル本文の先頭を入れる）は手元で見るときだけ
- graph JSON をコミットするか（`.gitignore` に入れるか）は人に聞く。作り直せるので入れなくても困らない

## コマンド

```bash
node tools/tazuna/repo-map/repo_map.mjs paths            # 置き場所
node tools/tazuna/repo-map/repo_map.mjs init --yes       # 規則の下書き（あれば何もしない）
node tools/tazuna/repo-map/repo_map.mjs init --update    # 新しいフォルダの分だけ足す
node tools/tazuna/repo-map/repo_map.mjs build            # 抽出（overlay があれば重ねる）
node tools/tazuna/repo-map/repo_map.mjs open             # サーバのコマンドと URL
```

見る: `open` が出すとおり、リポジトリ直下で `python3 -m http.server 8931 --bind 127.0.0.1` を立てて
`tools/tazuna/engine/interactive/index.html?src=…&root=…` を開く（`file://` では読めない）。
左の **VIEWS** に Directory・Imports・要約図、ノードを選んで「開く」（O キー）でファイルの中身。

## 終わったら

作った・直したファイル（規則・overlay・graph JSON）、スコープの数、警告の件数、出した提案の件数、`open` の URL を短く返す。
