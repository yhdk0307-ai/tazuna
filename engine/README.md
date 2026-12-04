# Diagram Engine

**JSON を単一の真実とする、システムエンジニアリング向け宣言的ダイアグラム・エンジン。**
同一の JSON モデルを 2D（SysML ブロック図）/ 2.5D（アイソメトリック積層）/ 3D（WebGL 自由回転）の3投影で描画し、ブラウザ上でフル作図できる。

## なぜ作ったか

- Mermaid や生 SVG はレイアウトを自動計算に丸投げするため座標を握れず、SysML SAB 図のような精密配置ができない
- 画像生成 AI の図は美しいがピクセルであり、クリック・折りたたみ等のインタラクションが不可能
- **AI と人間が同じ表現を読み書きして意思疎通する中間言語が存在しない** → JSON ⇄ インタラクティブ描画の双方向変換で解決する

## 特徴

- **宣言的 JSON モデル**（`schema/diagram.schema.json`）— ノード座標・ポート・エッジ・レイヤを明示。AI は JSON を直接編集、人間はブラウザで作図、変更は即座に JSON パネルへ書き戻される（双方向）
- **3 投影・1 モデル** — `flat`（2D SVG）/ `iso`（2.5D 等角 SVG）/ `webgl`（Three.js）をワンクリック切替。データモデルは投影方式を知らない
- **プロジェクト & ドリルダウン**（`schema/project.schema.json`）— 複数図を 1 パッケージ化し、`nodes[].link` でクリック遷移（例: 3D トップ → 2D 詳細）。戻るは ← ボタン
- **Undo/Redo** — Ctrl+Z / Ctrl+Shift+Z（プロジェクト全体スナップショット・100 段）
- **保存/読込** — Project ⬇ / 読込（JSON ファイル）+ localStorage 自動保存（起動時に復元提案）
- **閲覧専用リリース** — `node build.mjs --release project.json` またはエディタの Release ⬇ で、
  編集 UI なし・3D 回転/ドリルダウンは動く単一 HTML を発行（JSON は変更不可・外部通信ゼロ）
- **フル作図** — ドラッグ移動・ポート間結線・パレットからノード追加・ダブルクリックでラベル編集・Delete 削除・パン/ズーム・**経由点（waypoint）のドラッグ編集**（エッジ選択→中点の白丸をドラッグ、経由点ダブルクリックで削除）
- **SysML/UML コネクタ語彙** — 矢印頭 9 種（塗り/白抜き矢印・三角=汎化・菱形=コンポジション・白菱形=集約・丸・T字）× 線種 4 種 + 意味プリセット 10 種（`"preset": "dependency"` 等で一発指定）
- **モノクロデザイン** — 白/黒/灰基調 + 抑えたミントのアクセント（Palantir Foundry 参照）。CSS 変数トークンで全面カスタム可、light/dark 対応
- **線画アイコン 409 種** — native 32 種（自前 MIT）+ Tabler Icons (MIT) 厳選 377 種（回路記号・論理ゲート・車両・工場・センサ等）。日英タグの検索ピッカー付き。`icon_pack_selection.json` + `icons_build.mjs` で拡充可能
- **自己完結** — flat/iso/エディタは依存ゼロ。Three.js もローカル同梱（CDN 通信なし）。`interactive/index.html` はコピー 1 個で移設可能

## グラフ主体（graph-first）— データは全部グラフ、図は選べる投影

v2 でデータモデルを反転した。**`graph.nodes[]` / `graph.edges[]`（型付きノード＋型付きエッジ）が単一の真実**で、
各図（`diagrams[]`）は graph に対する **`select`（絞り込み）＋ `layout`（自動配置）の結果＝派生ビュー**。
手で動かしたノードだけが座標付きで保存され、派生物は保存されない（二重化しない）。

```jsonc
{ "graph": { "nodes": [ { "id": "src/app.js", "type": "module", "name": "app.js", "parent": "src" } ],
             "edges": [ { "id": "imports~src/app.js~src/util.js", "rel": "imports", "from": "src/app.js", "to": "src/util.js" } ] },
  "diagrams": [ { "meta": { "id": "imports", "title": "Imports" },
                 "select": { "rels": ["imports"], "connectedOnly": true },
                 "layout": { "algorithm": "layered", "direction": "LR" }, "layers": [{"id":"base"}], "nodes": [], "edges": [], "groups": [] } ] }
```

- **自動レイアウト**（`src/layout_algos.js`・依存ゼロ・決定的）: `tree / layered / force / grid / radial / nested`。エディタの **View ▸ Layout** で切替（全ノードを再配置・undo 可）、**Freeze layout** で保存時に座標を残す
- **フローチャート向けの layered**（TB）: 閉路は流れ順で切り、戻り線は右側の通り道へ（§67）、ループ枠はひとかたまりに並べる（§67 #3）。縦に長い図は `layout.columns: "auto"` で 2〜4 列に折り返し、列の切れ目は ①② の印でつなぐ（箱の `breakBefore: true` で切る場所を優先・§69）。段を飛ばして途中の箱を貫く線は、箱の横を回る（§70）
- **コードを読む**: 掘り先の無い箱はダブルクリックで開く。コードは右ペインに GitHub / VS Code 風（行番号の列・依存ゼロの色分け・該当行の帯）で出る（§68・§71）
- **箱の説明を AI と往復する**（§72〜74）:
  1. 吹き出しは「種別＋説明」。説明の無い箱は「説明なし」と出る
  2. 右ペインの「AI に頼む」（1 箱）か VIEWS の 🤖（図の中の説明の無い箱すべて）で依頼文をコピーし、AI に貼る
  3. AI は `*.proposals.json`（§11）の `set-props` で返す（`descriptionSource: "ai"`・根拠は `rationale`）
  4. `index.html?src=<図>.json&proposals=<提案>.json&proposal=<id>` で開くと、その提案を選んだ状態になる（同じサイトのファイルだけ読む）。ファイルから読むなら File ▸ Open proposals…
  5. op は 1 件ずつ「箱の名前＋提案された値＋✓ / ✗」。行を押すと図のその箱が選ばれる
  6. File ▸ Export decisions で判定を書き出し、`node bin/apply.mjs --overlay … --proposals … --decisions …` で overlay へ反映する
- **コメント欄**（§77）: 箱か線を選ぶと右ペインに「コメント / Comments」。書いた内容はブラウザに残り、図の JSON は変えない。図の上には 💬 N（済は数えない・画像の書き出しには出ない）。「🤖 コメントを AI に頼む」で依頼文をコピーし、AI は提案ファイルで返す（提案の `comments` に答えた id）。File ▸ Export comments ⬇ で `<project>.comments.json` に書き出し、File ▸ Open comments… か `?comments=<ファイル>` で読み戻す
- **STL を開く**（§78）: `?src=<ファイル>.stl`（binary/ASCII）で STL を 3D で出す（§78.7 から図の画面の中。単独画面は `&mode=stl-only`）。外寸（bbox）と体積を mm とみなして表示し、閉じていなければ体積は参考値。回転・ズーム・📏 2 点距離・断面（1 軸）・色と半透明・メッシュ表示（面／面＋辺／辺）と穴の縁。`src` を繰り返すと部品を並べる。10 MB まではそのまま、50 MB までは確認して開き、超えたら止める。graph JSON には変換しない
- **STL を図の画面で開く**（§78.2）: MODEL ツリーの .stl 行（立方体の印）や図の箱をダブルクリック（または右ペインの「開く」）すると、中央が 3D 表示に替わり、右ペインに「部品 / 形状 / 表示 / 測る」の欄が出る。上のメニューの ← で元の図に戻り、Fit は STL に効く。表示中は .stl 行の「＋」か Ctrl/⌘＋ダブルクリックで部品を足して並べる（§78.3）。右ペインの「配置」で部品を数値で動かし 90° ずつ回せる。⧉ で同じ部品を複製して横に置く（§78.4）。「⧉ 配置をコピー」で全部品の `{file, pos, rot}`（x_world = R·x_stl + pos・rpy）を JSON にし、`?pose=<url>` で同じ配置に並べ直す。回転は度の数値でも入れられる（§78.5）。STL の隣に `<名前>.stl.json`（解析結果）があれば、部品の行に ✓/✗/– と結果ページへのリンク・要約を出す（§78.6）
- **STL のリンクも図の画面で開く**（§78.7）: `?src=<…>.stl`・`?pose=<…>.json` はメニューと左ペインのある画面で開き、左に `STL ▸ 部品` の木、3D に全部品を並べる（一時プロジェクト・自動保存しない）。`&graph=<構造図の json>` を足すとその構造図の木の中で開き、同じフォルダの他の STL も＋で足せる。従来の単独画面は `&mode=stl-only`
- **段階展開・掘り下げ**: ツリーは `▸n` クリックで子をその場に展開（`select.expanded` に保存＝再現できる）。`mode:"nested"` のビューはブロックの中にブロック、クリックでその階層のビューを**その場で生成**して掘る（掘った先は枠のラベルが名指しし、← で戻る）。異なるブロックの子孫どうしの関係はブロック間の 1 本に集約（`imports ×N`）
- **抽出器**（`bin/extract.mjs`・Node 標準のみ）: リポジトリを走査してフォルダ/ファイル＝ノード、`contains / imports / links`＝エッジの graph を生成。ドメイン固有の関係・役割・layer タグは `bin/rules/*.json` だけに書く（例: ある実リポジトリの公開パイプライン `publishes`）
- **overlay**（`--overlay`）: 人が育てる要約図・意味関係・注記を生成 graph と分離。再抽出しても消えない
- **可搬**: `tools/tazuna/engine/` をフォルダごとコピー → `node bin/extract.mjs <repo>` → `interactive/index.html?src=graph.json`。手順は `BOOTSTRAP.md`
- 旧 `entities[]/relations[]` はそのまま読める（保存時に `graph.*` へ）。既存の図・JSON は無改変で動く
- 仕様の正本は **`GRAPH_CONTRACT.md`**

## クイックスタート

```bash
# 開発（ES モジュールのため静的サーバ経由で開く）
cd tools/tazuna/engine
python3 -m http.server 8931
# → http://localhost:8931/editor.html
# → http://localhost:8931/editor.html?src=./examples/foundry_ontology.json

# 自己完結版をビルド（Node 標準のみ・依存ゼロ）
node build.mjs
# → interactive/index.html（公開スライス・file:// で直接開ける・外部通信ゼロ）

# 閲覧専用リリースパッケージ（編集不可・3D回転/ドリルダウン可）
node build.mjs --release examples/drilldown_project.json
# → dist/DGP-EXAMPLE-FACTORY_release.html
```

## 使い方（AI との協働フロー）

1. AI に「この JSON スキーマでシステム構成図を書いて」と依頼（`schema/diagram.schema.json` を渡す）
2. 生成された JSON を `editor.html` の JSON パネルに貼る → 即描画
3. ブラウザ上で位置調整・結線 → JSON パネルに反映された結果を AI に戻す
4. `JSON ⬇` / `SVG ⬇` / `HTML ⬇`（閲覧用自己完結ページ、モデル JSON 埋め込み付き）で書き出し

## モデルの骨子

```jsonc
{
  "meta":   { "id": "DG-...", "title": "...", "projection": "flat|iso|webgl", "grid": 20 },
  "layers": [{ "id": "base", "z": 0, "elevation": 0 }],          // iso/webgl では積層の標高
  "nodes":  [{ "id": "n1", "type": "block", "label": "...", "icon": "cpu",
               "x": 100, "y": 100, "w": 150, "h": 70, "layer": "base",
               "ports": [{ "id": "out", "side": "right", "offset": 0.5 }] }],
  "edges":  [{ "id": "e1", "from": "n1:out", "to": "n2:in", "label": "...",
               "kind": "orthogonal", "preset": "dependency",   // または arrowStart/arrowEnd/line を個別指定
               "style": { "accent": true } }],
  "groups": [{ "id": "g1", "kind": "container|swimlane|platform", "label": "..." }]
}
```

`groups.kind = "platform"` + `layers[].elevation` が iso/webgl の積層プラットフォーム（DATA → ONTOLOGY → APPLICATIONS のような段構成）になる。例は `examples/` の 2 ファイル参照。

## 構成

```
schema/diagram.schema.json   モデル契約（JSON Schema）
src/model.js                 検証・正規化・参照解決・コネクタ意味プリセット
src/layout.js                直交ルーティング・等角投影・CJK 折返し
src/layout_algos.js          自動レイアウト（tree/layered/force/grid/radial・純関数・決定的）
bin/extract.mjs              リポジトリ→graph 抽出器（Node 標準のみ）。bin/rules/*.json がドメイン別ルール
bin/svg.mjs                  ブラウザなしで図の絵（SVG 1 個・明暗の色つき）を書き出す。関数は bin/lib/render_svg.mjs（§149）
src/process_line.js          工程線（ドットと線で工程を並べる配置。layout.algorithm: "process"・§151）
src/sequence.js              シーケンス図（登場者・やりとり・場面を計算で置く配置。layout.algorithm: "sequence"・§152）
src/headless_dom.js          node で 2D の描き手を動かすための要素の代役（§149）
GRAPH_CONTRACT.md            graph / view / layout / extractor / 可搬性の設計契約（正本）
BOOTSTRAP.md                 他 PC・他リポジトリへの展開手順（コピー→抽出→開く）
src/theme.css                デザイントークン（モノクロ + ミント）
src/icons.js                 線画アイコンレジストリ（native + カタログ統合・検索）
src/icons_catalog.js         Tabler 厳選カタログ（icons_build.mjs による生成物）
src/markers.js               コネクタ矢印頭・線種の視覚定義
icon_pack_selection.json     アイコン厳選リスト（alias/tabler名/カテゴリ/日本語タグ）
icons_build.mjs              アイコン取込パイプライン（Tabler tarball → カタログ生成）
src/renderers/flat_svg.js    2D SVG（編集対応・ヒットテスト）
src/renderers/iso_svg.js     2.5D 等角 SVG
src/renderers/webgl_three.js 3D（Three.js 遅延ロード・自作軌道カメラ）
src/stl.js                   STL の読み取りと測定（§78・純関数）
src/stl_view.js              STL の 3D 表示と操作（§78・StlScene／欄・?src=*.stl と図の画面の両方）
src/shapes3d.js              プロシージャル3Dピクトグラム28種（自前・素材レス）
src/renderers/iso_shapes.js  shapes3d を等角SVGへ投影（iso でも3Dと同じピクトグラム）
src/editor.js                フル作図エディタ + JSON 往復パネル
src/serialize.js             JSON / 自己完結 HTML 書出し
editor.html                  開発時エントリ
build.mjs                    ビルド（依存ゼロ）: interactive/index.html を生成
interactive/index.html       自己完結版＝公開スライス（唯一のコミット生成物・移設もこれ 1 個）
dist/                        ローカル一時（Artifact 用 body 断片・.gitignore）
vendor/three.module.min.js   Three.js v0.166（MIT・ローカル同梱）
```

## 既存ダイアグラムからの移管

Mermaid / draw.io / PlantUML / 画像 / Excel 構成表からの移管手順（人間向けワークフロー +
AI 向け変換プロトコル・プロンプトテンプレート）は **`MIGRATION.md`** を参照。

## 他プロジェクトへの移設

- **最小**: `interactive/index.html` を 1 個コピー → ブラウザで開くだけ
- **開発ごと**: `tools/tazuna/engine/` ディレクトリをコピー
- 手順書: リポジトリの `docs/bootstraps/Diagram_Engine.md`

## viewer サイトで公開・携帯で確認

**原則**: 開発コンテンツは home（`tools/tazuna/engine/`）に留める。公開は home 内の
「公開スライス」`interactive/` を viewer リポジトリ（＝publish 先）へ送るだけ。
これは学習ゴールの `<out>/<goal>/interactive/` と**同じ規約**。

| 区分 | 場所 | git |
|------|------|-----|
| 開発（唯一の真実） | `tools/tazuna/engine/`（`src/` `build.mjs` 等） | ✅ tracked |
| ビルド作業用 | `tools/tazuna/engine/dist/`（Artifact 用 body 断片） | ⛔ .gitignore（ローカル一時） |
| **公開スライス（唯一のコミット生成物）** | **`tools/tazuna/engine/interactive/index.html`** | ✅ tracked |

`node build.mjs` は **`interactive/index.html`**（自己完結・先頭に自動生成バナー・手編集禁止）を出力する。
この 1 ファイルを任意の静的ホストへ置けば、携帯ブラウザからそのまま開ける（外部通信ゼロ）。
配信の仕組み（どのワークフローでどこへ置くか）は利用側のリポジトリで決める。

```bash
node build.mjs        # interactive/index.html（公開スライス）と dist/（ローカル）を再生成
# → PR を main にマージ → 配信ワークフローが公開サイトへ自動反映
```

**変更管理**: `src/` を編集 → `node build.mjs` → コミットされる生成物は `interactive/index.html` の 1 個だけ。生成 HTML は絶対に手編集しない。移設用の単一 HTML もこの `interactive/index.html` を使う。

## 検証（変更したら必ず）

```bash
node build.mjs && node verification/verify.mjs   # 恒久回帰スイート（内蔵HTTPサーバ + Playwright）
```

- 検証は専任サブエージェント **`diagram-engine-verifier`**（`.claude/agents/`）に任せるのが正。
  エージェントは `verification/LESSONS.md`（追記型の知見）を読んでから検証し、
  **新しいバグを見つけるたびに回帰チェックと知見を追記して学習する**（ループ・エンジニアリング）
- 使い捨て E2E を scratchpad に書かない。恒久化すべきチェックは `verification/verify.mjs` へ
- 「抽出した図」を相手にする検査（ドラッグの昇格・接地枠・層帯・吹き出し・手直し・ロック…）は
  `verification/sample_graph.checks.mjs`（verify.mjs が呼ぶ）。相手は架空のリポジトリ
  `verification/fixtures/sample_repo/` を `sample_repo_rules.json` + `sample_repo_overlay.json` で抽出した
  `fixtures/sample_graph.json`。rules / overlay / sample_repo を直したら `node verification/sample_graph.mjs`
  で作り直す（`--check` で差分だけ見る。verify.mjs も「コミット済み＝いま抽出し直した図」を検査する）

## 制約・既知の注意点

- 幾何編集（ドラッグ・結線）は flat 投影時のみ。iso/webgl はビュー（閲覧・回転）
- dist の 3D はインライン Three.js を Blob URL で動的 import する。厳格な CSP 配下でホストする場合は `script-src` に `blob:` が必要（2D/2.5D のみなら不要）
- SVG 書出しは flat / iso のみ（webgl はラスタ画面）

## ライセンス

このディレクトリのコードは MIT 相当（自前実装）。`vendor/three.module.min.js` は Three.js (MIT, © Three.js Authors)。
