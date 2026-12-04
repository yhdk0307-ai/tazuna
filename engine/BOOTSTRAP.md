# BOOTSTRAP — diagram_drawer をどのリポジトリ・どの PC でも動かす

> **前提はこれだけ**: Node.js（標準ライブラリのみ・`npm install` 不要）と、静的 HTTP サーバ（Python か Node のどちらか）。
> 外部通信ゼロ・依存ゼロ。フォルダをコピーすれば動く。

## 3 ステップ

```bash
# ① フォルダごとコピー（このディレクトリ 1 つが配布物）
cp -r tools/tazuna/engine  /path/to/anywhere/diagram_drawer
cd /path/to/anywhere/diagram_drawer

# ①' 対象に合わせた rules を対話で作る（GRAPH_CONTRACT §22。作り直しも同じコマンド）
node bin/bootstrap.mjs /path/to/target-repo --out bin/rules/target.json
#   「どういうものに適用しますか」→ 3 層のプリセット →「この構成でよいですか」→
#   「構成要素を一覧している文書はありますか」（README/CLAUDE.md 等から箱の候補を拾う。§22.7）→
#   「この構成でよいですか」（フォルダ確認）→
#   「公開されていますか／配信先／線／実体の開き先」（visibility・externals・relations・hrefs。§22.8）
#   の順に聞き、最後に一度実際に抽出して警告を見せる（§22.9）。
#   既に rules があるなら --rules を渡すと**増えた分だけ**聞く（既存のスコープ id は動かない。
#   索引文書からの候補提示 §22.7 は新規ブートストラップのときだけ）。
#   --exclude <glob>（繰り返し可）は**走査の前に**外す（rules.exclude にも書く）。対象の中身では
#   ないもの（入れた道具・書き出した図）を外すとき用。--next-hint <文> は最後の「次に叩くコマンド」
#   の案内を差し替える（'' で出さない。包む CLI が自分の手順を案内するとき）。

# ② 対象リポジトリをグラフとして抽出（ノード=フォルダ/ファイル、エッジ=contains/imports/links/…）
node bin/extract.mjs /path/to/target-repo --rules bin/rules/target.json --out graph.json
#   → graph.json（graph.nodes/graph.edges ＋ 既定ビュー: Directory / Imports / …）

# ③ 静的サーバで開く（ES モジュール・?src= の fetch に http が必要）
python3 -m http.server 8931      # または: npx serve .
# → http://localhost:8931/interactive/index.html?src=../graph.json

# ③' 「ノードの実体をその場で開く」なら、対象リポジトリの直下でサーバを立てて ?root= を足す
cd /path/to/target-repo && python3 -m http.server 8931
# → http://localhost:8931/tools/tazuna/engine/interactive/index.html?src=../../../graph.json&root=../../../
#   ?root= は index.html から見た**リポジトリ直下への相対パス**（= project.sourceRoot の上書き）。
#   これでノードを選んで「開く」（O キー）を押すと、そのファイルの中身がその場で読める。
```

開いたら **View ▸ Layout** で `tree / layered / force / grid / radial` を切り替え、**View ▸ Freeze layout** で
自動配置を手置き座標として確定できる（以後その図は手で微調整できる）。2D / 2.5D / 3D はワンクリック切替。
**View ▸ 文字サイズ**（小 / 標準 / 大 / 特大）でラベルの大きさを変えられる（箱の幅も一緒に追従する）。
ノードを選ぶと要約の直下に **「開く」**（`O` キー）が出る。`.html` はサンドボックス iframe、画像は `<img>`、
その他はソース表示。**ローカル（③'）なら全ファイル**、公開サイトでは**公開済みのものだけ**が開ける
（未公開ファイルは抽出時に `--preview` を付けておけば抜粋が出る。GRAPH_CONTRACT §12）。

> この 3 ステップは **アプリ内の Help ▸ 使い方**（G13）にも同じ内容で入れてある。配布されるのは
> `index.html` 1 枚なので、手元にこの md が無い相手でも使い始められる必要がある。
> **片方を直したらもう片方も直す**（正本はこの BOOTSTRAP.md、アプリ側は要約）。

## 抽出をそのプロジェクトに合わせる（rules.json）

ドメイン固有の知識は **rules ファイルだけ** に置く。エンジン本体は汎用のまま。

```jsonc
{
  "exclude":   ["node_modules", "dist", "**/*.png"],            // .gitignore は自動で尊重
  "roles":     [ { "match": "src/**",  "type": "module", "icon": "code" },
                 { "match": "docs/**", "type": "doc",    "icon": "book" } ],
  "relations": [ { "rel": "deploys", "match": "deploy.yml",
                   "pattern": "^\\s*-\\s*(\\S+)\\s*->\\s*(\\S+)$", "from": "$1", "to": "target:$2" } ]
}
```

- `roles`: glob → ノードの `type` / `icon` / `props.role`（先勝ち）
- `relations`: 任意のファイル本文に行単位の正規表現を当て、`$1..$9` から `from` / `to` を作る。
  `from`/`to` がパスならそのノードへ解決、`名前空間:名前` なら外部ノードを合成（例 `viewer:/pub/x/`）。
  `bin/bootstrap.mjs` の対話（§22.8）は**索引文書がバッククォートで名指ししたパス**（`references`）と
  **CI の `src|dest` 形式の配信マップ**（`publishes`）の2種類をここまで自動で作れる。それ以外の
  形の relations は手で足す
- 例: `bin/rules/default.json`（汎用）。プロジェクト専用の規則（公開パイプライン `publishes` など）は利用側のリポジトリに置く

### 説明文の言語（`lang`）

```jsonc
{ "lang": "ja" }   // 自動生成図のキャプションの言語。省略＝"en"
```

**名前は変わらない。** ビュー名（`Directory` / `Dependencies (imports)` / …）は対象の id・ファイル名と
揃えるため常に英語で、`lang` に従うのは**読み手への説明文だけ**（GRAPH_CONTRACT §20）。
rules や overlay が明示的に書いた `title` / `label` は、何語でもそのまま通る。

### 公開範囲を宣言する（非公開リポジトリを扱うなら必ず）

`bin/bootstrap.mjs` の対話（§22.8）が `visibility`（既定 private）・`externals`
（baseUrl/public/name/description）・`hrefs` を聞くので、新規ブートストラップなら
**通常ここを手で書く必要は無い**。以下は対話が書いた後に手で調整したいとき、または
`--yes` で素通りしたときのための素の形。

```jsonc
{ "visibility": "private",                                       // このリポジトリの公開範囲
  "externals": { "viewer": { "baseUrl": "https://example.github.io/viewer/", "public": true } } }
```

- 図の右下に **🌐 公開 / 🔒 非公開**が出る（`public: true` の origin へ href を持つノードだけが 🌐）
- **private を宣言したグラフを、その public オリジンから開くと赤帯で警告する**（GRAPH_CONTRACT §13.2）
- ⚠ **抽出したグラフは、そのリポジトリの全ファイルツリーと説明を含む**。非公開リポジトリのグラフを
  公開ホストへ置かないこと。`--preview` を足すと**ファイル本文の先頭バイトまで**入る。
  CI で配信しているなら §13.5 のゲート（`project.visibility` を見て拒否する）を必ず併せて置く

## 外部サービスとの関係を見つける（`discover_externals.mjs`）

リポジトリの中だけを読んでいると、**そのシステムが外側と何をやりとりしているか**が図に出ない
（公開先・決済・実行基盤・パッケージ登録所など）。それを証拠つきで挙げる入口:

```bash
# 既存プロジェクト（rules を既に持っている）— 候補と証拠を出すだけ。確定はしない
node bin/discover_externals.mjs <repo> --rules bin/rules/target.json
node bin/discover_externals.mjs <repo> --rules bin/rules/target.json --json   # 機械可読
node bin/discover_externals.mjs <repo> --rules bin/rules/target.json --all    # 確度・低も全部見る
```

新規プロジェクトは `bin/bootstrap.mjs` の **EXTERNALS ステージ**が同じエンジンを呼ぶので、面談に
答えるだけでよい。

- 出るのは**候補と証拠（ファイル・行番号・原文の断片）**だけ。採否も関係の種類も人が決める
  （`--yes` の無人実行は外部サービスを**何も追加しない**）。
- 証拠には強さがある: CI の secret > CI の action > 依存マニフェスト > 設定の URL > 文書の URL >
  散文の名前。既定では「確度・高」とカタログ既知のものだけ見せる（GRAPH_CONTRACT §36.3）。
- **リポジトリに URL が 1 件も無い相手**（SNS のアカウント等）は原理的に証拠が出ない。だから面談は
  候補が 0 件でも必ず「他に外部サービスはありますか」と聞き、答えは `declared: true` の関係として
  rules に書く（§36.11）。
- **依存マニフェストは URL を書かないものもある**。`requirements.txt` / `Pipfile` /
  `pyproject.toml` / `Cargo.toml` は依存の**名前だけ**を並べるので、URL を数える経路には
  乗らない。カタログの `depManifests` がファイル名で登録所を特定する（§36.13）。
  別の言語・別の形式を足すときは、`file`（ファイル名）・`service`（`registry: true` のもの）・
  `dep`（依存が実在する行に当たる正規表現）の 3 つを書く。
- サービスには**カテゴリ**（公開先 / 費用処理 / 実行基盤 / 登録所 / AI / 認証 / データ / 引用元）が
  付き、アイコンと帯（`layerBy: "tag:layer:"`）に効く（§36.10）。
- 全体像の図には `includeExternals: "aggregate"` で **1 箱**にまとめて出し、内訳は専用の図で見る
  （§36.12）。

`bin/rules/service_catalog.json` は汎用のカタログで、特定リポジトリの事情は書かない。
**知らないサービスは足してよい**（`categories` のどれか 1 つを必ず付ける）。

## 手作業を overlay に分離する（`--overlay`）

抽出は再実行するたびに一から作り直す（＝再生成できるものは追跡しない）。タグ付け・追加の意味関係・
手で育てたビュー（ダッシュボード的な俯瞰図など）は抽出結果には残らないので、**`overlay.json` に
分離して都度マージする**（GRAPH_CONTRACT.md §7.5）。

```bash
node bin/extract.mjs <repo> --rules <your_rules>.json --overlay overlay.json --out graph.json
```

```jsonc
// overlay.json — 生成 graph の上に薄く重ねる差分
{
  "nodes":    [ { "id": "tools/tazuna/engine", "tags": ["layer:DEVELOPMENT"], "props": { "description": "…" } } ],
  "edges":    [ { "id": "realizes~a~b", "rel": "realizes", "from": "a", "to": "b" } ],
  "diagrams": [ /* 手で育てたビュー（select+layout でも、entityId 付き手置き nodes[] でも可） */ ],
  "project":  { "title": "…", "entry": "overview" }
}
```

マージ順は **生成 → overlay（overlay が勝つ）**:

| overlay のキー | マージ規則 |
|---|---|
| `nodes[]` | 同 `id` の生成ノードへ**浅くマージ**。`tags` は配列の**和集合**、`props` は**浅くマージ**（overlay の値が優先）、それ以外のフィールドは overlay が上書き。**未知の `id` は新規ノードとして追加**。 |
| `edges[]` | 同 `id` があれば**丸ごと置換**、無ければ追加。 |
| `diagrams[]` | 追加。`meta.id` が既存ビューと同じなら**そのビューを丸ごと置換**（既存ビューの id と衝突しないよう、抽出器の既定ビュー id `dir`/`imports`/rules の各 rel 名は避ける）。 |
| `project` | 浅くマージ（overlay の値が優先）。 |

**決定的**（同じ入力＋overlay → 常に同じバイト列の出力。マージはファイル順に配列を走査するのみで、
ソート順が入力に依存する Set/Map の反復や乱数を使わない）。

再抽出しても overlay の内容は消えない。overlay に無い `id` は生成側の値のまま。検証に使った実リポジトリの実例は
`<out>/diagrams/interactive/overlay.json`（4 枚の手描きビュー＋レイヤータグ＋viewer 外部ノード）
と利用側 rules の `roles[].tags`（glob → `layer:PUBLISH`/`DEVELOPMENT`/`FOUNDATION`）。

## AI と往復する（提案 → 判定 → 適用）

**AI はツールの外にいる。会話はすべてファイル（JSON）で往復する**（GRAPH_CONTRACT.md §11）。
グラフが共有の場、提案が発話、判定が返事。ブラウザは外部通信ゼロのまま、**提案を見せて判定を記録するだけ**。

```bash
# ① AI が提案を書く（説明の補完・タグ付け・ノード/エッジ/ビューの追加…を op 単位で）
#    → overlay.proposals.json（AI に渡すのは GRAPH_CONTRACT.md §11.1 と現在の graph.json）

# ② 人がブラウザで判定する: File ▸ Open proposals… → 左下 PROPOSALS タブ → 提案を選ぶ
#    右ペインの op 一覧で ✓ / ✗（✗ は理由を書く＝それが AI への返事）→ Export decisions ⬇
#    キャンバスには影響範囲が accent リング、追加されるノード/エッジはゴースト（点線）で出る
#    ※ 判定してもプロジェクト JSON は 1 バイトも変わらない（overlay を書くのは ③ だけ）

# ③ 受理された op だけを overlay へ書き込み、再抽出して反映する
node bin/apply.mjs --overlay overlay.json --proposals overlay.proposals.json \
                   --decisions overlay.decisions.json --graph graph.json
node bin/extract.mjs <repo> --rules <your_rules>.json --overlay overlay.json --out graph.json
```

- `apply.mjs` は **overlay 以外のファイルを書かない**。書き込み規則は §7.5 と同一（`bin/overlay_merge.mjs` を
  `extract.mjs` と共有）。**冪等**＝同じ入力を 2 回流してもバイト単位で同じ overlay になる。
- 参照先が無い op は **warning であって error ではない**（グラフが先に進んでいても読める）。`--graph` を渡すと
  ノード/エッジ/ビューの実在まで検査する。`--dry-run` で「何が変わるか」だけ出せる。
- stderr に `適用 N 件 / 却下 M 件 / 参照切れ K 件` と、**却下理由の一覧・質問への回答**が出る。
  これをそのまま AI へ返せば次のラウンドの前提になる（ここが「コミュニケーション」の実体）。

## 抽出せずに使う（手書きグラフ）

`graph.json` は手で書いてもよい。最小形:

```jsonc
{ "project": { "id": "DGP-X", "title": "X", "entry": "v1" },
  "graph": { "nodes": [ { "id": "a", "name": "A" }, { "id": "b", "name": "B", "parent": "a" } ],
             "edges": [ { "id": "r1", "rel": "contains", "from": "a", "to": "b" } ] },
  "diagrams": [ { "meta": { "id": "v1", "title": "All", "projection": "flat" },
                  "select": { "roots": ["a"], "depth": 3 }, "layout": { "algorithm": "tree" },
                  "layers": [ { "id": "base" } ], "nodes": [], "edges": [], "groups": [] } ] }
```

AI に書かせるときは `schema/project.schema.json` と `GRAPH_CONTRACT.md` を渡す。
図の中で手で動かしたノードは `nodes[]` に座標付きで保存され、次回以降はその位置が優先される（派生ノードは保存されない）。

## 配布物の中身

| パス | 役割 |
|---|---|
| `interactive/index.html` | エディタ/ビューア（単一 HTML・Three.js 同梱・外部通信ゼロ） |
| `bin/extract.mjs` | 抽出器（Node 標準のみ） |
| `bin/rules/*.json` | 抽出ルール（汎用 / プロジェクト別） |
| `schema/*.json` | モデル契約（AI に渡す） |
| `GRAPH_CONTRACT.md` | 設計契約（graph / view / layout / extractor の仕様） |
| `src/` `build.mjs` | 開発用（`node build.mjs` で `interactive/index.html` を再生成） |

## うまくいかないとき

- **図が出ない／404**: `?src=` は `index.html` からの**相対パス**。サブパス配下では `../` の数を確認
- **ノードが多すぎる**: `--max-depth 2` で浅く、または rules の `exclude` を足す。ビューの `select.depth` / `types` / `rels` で絞る
- **import が解決されない**: 相対パスのみ解決する（パッケージ名は外部として捨てる）。stderr の未解決数を見る
- **「開く」が押せない／「この場所では配信されていません」**: そのノードに `props.href` も
  `sourceRoot＋props.path` も `props.preview` も無い（または配信されていない）。③' の `?root=` を付ける、
  rules に `sourceRoot` / `hrefs` を書く、`--preview` を付けて再抽出する、のいずれかで直る（§12.2）
