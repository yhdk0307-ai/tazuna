# GRAPH_CONTRACT — グラフ主体化・自動レイアウト・抽出器・可搬性の設計契約

> diagram_drawer を「**データは全部グラフ／図はグラフに対する選べる投影**」へ反転させ、
> どのリポジトリ・どの PC にも「持って行って展開すれば使える」ツールにするための単一契約。
> 並列に作る各部品はこの契約だけを見て整合する。**変更はここを先に直す。**

## 0. 語彙（固定）

| 語 | 意味 | JSON |
|---|---|---|
| **graph** | データそのもの＝単一の真実。型付きノード＋型付きエッジ | `graph.nodes[]` / `graph.edges[]` |
| **model / project** | graph の1インスタンス（この repo・ある設計・組織…） | `project{}` |
| **view（＝diagram）** | graph に対する **select（絞り込み）＋layout（配置）** の結果。派生物 | `diagrams[]` |

- 旧 `entities[]` → `graph.nodes[]`、旧 `relations[]` → `graph.edges[]`（**形は同一・改名のみ**）。
  旧キーはロード時に受理して `graph.*` へ正規化（後方互換）。保存は常に `graph.*`。
- `diagrams[]` のキー名は互換のため据え置き（概念名は view）。

## 1. graph スキーマ

```jsonc
"graph": {
  "nodes": [ { "id": "E-x", "type": "block", "name": "表示名", "sublabel": "«unit»",
               "icon": "cpu", "shape3d": "chip", "parent": "E-root",
               "tags": ["a"], "props": { /* status/priority/description/rationale/verification/provenance/refPath… */ } } ],
  "edges": [ { "id": "R-x", "rel": "contains|imports|links|realizes|depends|flow|…",
               "from": "E-a", "to": "E-b", "label": "任意", "props": {} } ]
}
```
- `id` 必須・graph 内一意。**`:` を含めてはならない**（エッジ端点の `nodeId:portId` 構文と衝突する。validate は warning）。`type` 既定 `block`。`name` が表示ラベル。
- `parent` は階層（フォルダ＝ノード）。`rel:"contains"` エッジと**両方**あってよい（抽出器は両方出す。`parent` が正、contains は関係として辿れる）。
- 参照切れは **warning・never error**。

## 2. view（diagrams[]）の拡張フィールド

```jsonc
{ "meta": { "id": "d1", "title": "…", "projection": "flat|iso|webgl" },
  "select": { "roots": ["E-root"], "depth": 2, "types": ["folder","file"], "rels": ["contains","imports"],
              "neighborsOf": "E-x", "hops": 1,
              "connectedOnly": true },   // rels で絞った後、エッジを1本も持たないノードを落とす（関係図の既定）
                                         // 任意。select 自体が無ければ手置き nodes[] のみ
  "layout": { "algorithm": "tree|layered|force|grid|radial|none", "direction": "TB|LR",
              "nodeSep": 40, "rankSep": 90, "seed": 1, "iterations": 300 },   // 任意
  "layers": [...], "nodes": [...], "edges": [...], "groups": [...] }   // 従来通り（手置き＝上書き）
```

**派生規則（normalize の後段）**
1. `select` があれば graph から該当ノード/エッジを **合成**して `nodes[]/edges[]` に足す（`node.id = graph node id`、`entityId` 同値、`__derived:true`）。既に同 id の手置きノードがあれば手置きが勝つ（位置・見た目の上書き）。
2. `layout.algorithm` があれば、**x/y を持たないノード**だけに位置を計算して入れる（`__autoPos:true`）。手置き x/y は動かさない。
3. 保存（`projectToJSON`/`toJSON`）では `__derived` ノード/エッジと `__autoPos` の x/y を **剥がす**（派生物は保存しない・二重化しない）。エディタの「Freeze layout」は `__autoPos` を外して x/y を本物にする。
4. `select` も `layout` も無い図は **完全に従来通り**（既存 JSON はバイト安定でラウンドトリップ）。

## 3. 自動レイアウト API（`src/layout_algos.js`・純関数・依存ゼロ・DOM 不使用）

```js
export function layoutGraph(nodes, edges, opts) // → Map<id, {x,y}>  (左上座標・w/h は入力のまま)
// nodes: [{id, w, h, parent?}]   edges: [{from, to, rel?}]
// opts: { algorithm, direction='TB', nodeSep=40, rankSep=90, seed=1, iterations=300,
//         hierarchyRel='contains' }   // tree/radial は parent（無ければ hierarchyRel）で木を作る
```
- `tree`: 整列木（Reingold–Tilford 簡易）。`layered`: DAG ランク（最長路）＋重心法で交差削減。
  `force`: Fruchterman–Reingold（seed 固定で決定的）。`grid`: 行列詰め。`radial`: 同心円。
- **決定的**（同入力・同 seed → 同出力）。重なりなし。孤立ノードは末尾に整列。
- **連結成分パッキング（2026-09-16 追補・G10）**: `tree|layered|force|radial` は「辺 ∪ parent」の
  弱連結成分ごとに配置し、その外形を `packAspect`（既定 1＝正方形。Fit の倍率は min(幅比,高さ比)
  なので正方形が最大になる）へ近づくよう詰める。成分が 1 つなら結果は従来と完全に同一。
  `layered` はさらに `maxRankWidth`（1 ランクの cross 方向の折返し幅）と
  `maxBandLength`（ランク軸の帯の折返し長）を取り、未指定のときはパッキングが候補から自動で選ぶ。
- 1,000 ノードで 1 秒以内を目安。

## 4. 抽出器（`bin/extract.mjs`・Node 標準のみ・依存ゼロ）

```
node bin/extract.mjs <rootDir> [--rules <rules.json>] [--out <graph.json>] [--max-depth N]
```
- **出力** = §1/§2 準拠の project JSON：`project{id,title}` ＋ `graph{nodes,edges}` ＋ 既定 `diagrams[]`。
- **ノード**: `type:"folder"|"file"`（rules の `roles` で上書き可）、`name`=basename、`parent`=親 dir、
  `props:{path, ext, size, role}`。**id ＝ ルートからの相対パス**（ルート自身は `.`、例 `tools/x.js`。`:` 不可＝§1）。
  外部ノードは `~ext/<名前空間>/<名前>`（例 `~ext/viewer/data/diagrams`）。フォルダは roles に一致しても**アイコンは folder のまま**（type/role のみ上書き）。
- **エッジ（汎用・言語横断）**: `contains`（dir→子）、`imports`（js/mjs/ts の import/require、py の import/from）、
  `links`（md の相対リンク/画像）。解決できない参照は捨てる（warning をログ）。エッジ id ＝ `<rel>~<from>~<to>`。
- **rules.json（ドメイン固有はここだけ）**:
  ```jsonc
  { "exclude": [".git","node_modules","**/*.png", …],       // .gitignore も自動で尊重
    "roles":   [ { "match": "tools/**", "type": "tool", "icon": "tool" }, … ],   // glob→type/icon/role
    "relations": [ { "rel": "publishes", "match": ".github/workflows/sync.yml",
                     "pattern": "^\\s*(\\S+)\\|(\\S+)$", "from": "$1", "to": "viewer:$2" } ] }
  ```
  `pattern` はファイル本文へ行単位の正規表現。`from/to` は path（→ノード id へ解決）か `外部:名前`（外部ノードを合成）。
- **既定 view**（抽出器が同梱）: `Directory (depth 2)`=tree、`Imports`=layered、rules の各 rel ごとに 1 view。
- リポジトリごとの rules は `bin/rules/<project>.json`。汎用既定は `bin/rules/default.json`。

## 5. 可搬性（ブートストラップ）

- `tools/tazuna/engine/` を**フォルダごとコピー**すれば動く：`interactive/index.html`（単一 HTML・外部通信ゼロ）＋ `bin/extract.mjs`（Node 標準のみ）。npm install 不要。
- 手順は `BOOTSTRAP.md`：`① フォルダをコピー → ② node bin/extract.mjs <repo> --out graph.json → ③ index.html?src=graph.json を http で開く`。
- 検証: 一時ディレクトリへコピー→別のサンプル repo に対して ①②③ が通ること。

## 6. 不変条件（ハードゲート）

- 既存 JSON（examples/*, sample_structure.json）は `load→normalize→toJSON` が**バイト安定**。
- 旧 `entities/relations` キーの JSON は読めて、保存で `graph.*` になる（MIGRATION.md に追記）。
- `__derived/__autoPos` は保存に漏れない。3 レンダラは無改修（派生ノードは通常ノードとして描かれる）。
- 依存ゼロを維持（`build.mjs` の concat/CSP を壊さない）。

## 7. 段階展開・入れ子（FFBD/IBD）・上書き層（overlay）— 2026-09-15 追補

### 7.1 レイアウトの再配置規則（Freeze の是正）
- **View ▸ Layout の選択と Re-layout は、そのビューの全ノードを再配置する**（明示操作＝上書き。undo 可）。
  Freeze は「保存時に座標を残す」だけで、以後の Layout 操作を止めない。個別ピン留めは将来の `node.pinned:true`（ピン留めノードだけ再配置から除外）。
- `layout.node: { "w": 150, "h": 44 }` … 派生ノードの既定サイズ（ビュー単位・省略時は従来既定）。抽出器の既定ビューはコンパクト（h 44）。
  **`layout.node` を宣言したビューでは、ラベルが入る幅まで派生ノードを自動で広げる**（ASCII 7.2px / CJK 13px の近似 ＋ アイコン枠 ＋ 余白、上限 2.2×w・2026-09-16 追補）。
  それでも入らないラベルは flat レンダラが `…` で省略し `<title>` に全文を入れる。高さが 2 行に足りない箱（h < 40）は
  サブラベル（親パス）を描かずツールチップへ回す（ラベルと重ねない）。

### 7.2 ツリーの線とポート
- `layout.algorithm` が `tree|layered` の派生エッジは、**direction に応じた辺のポート**を合成して結ぶ：
  LR → 親の右辺 `out` → 子の左辺 `in`、TB → 親の下辺 → 子の上辺。合成ポートは派生物（保存しない）。
  縦積みの兄弟を貫通しないよう、ルータは列間（行間）ギャップで曲げる。

### 7.3 段階展開（progressive expansion）
```jsonc
"select": { "roots": ["."], "depth": 1, "expanded": ["tools", "tools/tazuna/engine"] }
```
- `expanded[]` に含まれるノードは、`depth` を超えて**その子だけ**を追加で出す（再帰しない。孫は孫の id を expanded に足す）。
- 子を持つが展開されていない派生ノードには **▸ トグル**（と子の数）を描く。クリックで `expanded` を切替 → 再派生・再レイアウト → `commit()`（undo 可・保存される＝再現・共有できる）。
- 展開済みは ▾。閉じると子孫は全て消える（`expanded` から子孫 id も除く）。

### 7.4 入れ子（nested）と遅延ドリルダウン・エッジのリフティング
```jsonc
"select": { "roots": ["tools"], "depth": 1, "mode": "nested", "rels": ["contains","imports","publishes"] },
"layout": { "algorithm": "nested", "inner": "layered", "direction": "LR" }
```
- `mode:"nested"`：root ごとに **container グループ**を合成し、その子をブロックとして中に置く（`layout.inner` で内側を配置）。
- **遅延ドリルダウン**：子を持つノードには自動で `link` を付ける。リンク先は仮想ビュー id `view~<nodeId>`（`select:{roots:[nodeId],depth:1,mode:"nested",…同じ rels}`）。
  **クリック時にその場で生成**して `diagrams[]` へ追加（保存時は `__virtual` を剥がす＝事前生成しない）。戻るは ← ボタン（§39 でパンくずは廃止）。
  ⚠ **この付与は全ビューに対して行う**（`normalizeProject` の `deriveDrillLinks`）。2026-09-19 まで
  nested レイアウトの派生ブロックにしか付けておらず、**手で置いた要約図は実データへの行き止まり**だった
  （`System Overview` の `tools/tazuna/engine` が実際にそれで、子が 15 件あるのに降り口が無かった）。
  **「降り口を付けるか」は人の判断を要さない — 子がいるかどうかで決まる機械判定**なので、
  レイアウトと無関係に同じ規則を当てる。手置きの `link` があればそれが勝つ（人の意図が優先）。
  `__derivedLink` は `stripDerived` が剥がす＝保存 JSON はバイト同一のまま（§6）。
- **エッジのリフティング**：`rels` のうち `contains` 以外で、両端が**異なる表示ブロックの子孫**にあるエッジは、その 2 ブロック間の 1 本に集約し `label = "<rel> ×N"`（`__lifted:true`、`props.count`、`props.samples[]` 数本）。同じブロック内に閉じるエッジ・表示外へ出るエッジは描かない。
  **リフトエッジの経路は障害物回避ルータ（`routeAvoiding`）で引く**（2026-09-16 追補）: 端点以外のノード矩形を
  1 点も通らない候補の中から最短のものを選び、ラベルはどのノードにも覆われない区間へ置く（`freeLabelPoint`）。
  枠の内側レイアウトは枠外から入ってくる線を知らないため、これが無いと線が途中のブロックを貫通しラベルが箱に隠れる。

### 7.5 上書き層（overlay）— 生成 graph と人の手作業を分離して再現可能にする
```
node bin/extract.mjs <root> --rules r.json --overlay overlay.json --out graph.json
```
```jsonc
{ "nodes":    [ { "id": "tools/tazuna/engine", "tags": ["layer:DEVELOPMENT"], "props": { "description": "…" } } ],  // 生成ノードへ**浅くマージ**（id が無ければ新規ノードとして追加）
  "edges":    [ { "id": "realizes~a~b", "rel": "realizes", "from": "a", "to": "b" } ],                       // 追加の意味関係
  "diagrams": [ /* 手で育てたビュー（select＋layout でも、entityId 付き手置き nodes[] でも可） */ ],
  "project":  { "title": "…", "entry": "summary" } }
```
- マージ順：生成 → overlay（overlay が勝つ）。**再抽出しても overlay の内容は消えない**。overlay に無い id は生成側の値のまま。
- `select.tags:[…]` … tags を持つノードだけ（AND ではなく OR）。`select.layerBy:"tag:layer:"` … `layer:XXX` タグを図の `layers[]`（iso/webgl の段）へ写像。
- 左ペインの名称：**MODEL**（全アイテムの木）／**VIEWS**（図）。

## 8. インスペクタ（右ペイン）の情報設計 — 2026-09-16 追補

用途を問わず（リポジトリ／新システム構成／組織…）同じ骨格で読めるよう、**要約 4 項目を常時表示、詳細は折りたたみ**。

| 常時表示（Summary） | エンティティ | エッジ |
|---|---|---|
| **種類** | `エンティティ` | `エッジ`（集約なら `エッジ（集約 ×N）`） |
| **階層** | ルートからの深さ（`parent` 連鎖。ルート＝0。例 `2 · tools / diagram_engine`） | `from の深さ → to の深さ` |
| **種別** | `kindLabel`：graph の `type` を基本に、`props.ext` で細分（folder→フォルダ、file+.md→Markdown、.html→HTML、.json→JSON、.js/.mjs→JavaScript、.py→Python、.yml→YAML、block/概念→概念、external→外部）。type と ext の対応表は `src/model.js` の `KIND_LABELS` に一元化 | `rel`（例 `depends` / `imports`）。プリセット名があれば併記 |
| **説明** | `props.description`（インライン編集・空なら「説明を追加…」）。graph ノード由来なら graph 側に保存（全図へ反映） | `props.description` または `label` |

- 折りたたみ（既定 closed・開閉状態は種類ごとに記憶）: **基本**（id / 名前 / ラベル上書き / 位置・サイズ / layer / link）、**プロパティ**（status / priority / rationale / verification / provenance / tags…）、**関係（この図）**、**トレース（Used in）**、**台帳**（graph の型・親・名前の編集・Promote）。
- 何も選んでいないときは、現在のビューの要約（種類=ビュー、ノード数/エッジ数、select/layout の要旨）を出す。
- テーマ（明暗）は**プロジェクト単位**（`project.theme`）＋ローカル設定で、ビューを切り替えても保持。`meta.theme` は図単位の上書きとして残す。

## 9. 説明（description）の出どころ・保存先・鮮度 — 2026-09-16 追補

> **説明は人間が理解するための最重要フィールド**。だからこそ「誰が書いたか」「何に基づくか」「古くなっていないか」を
> データとして持ち、**作り直せるものと作り直せないものを別の層に置く**（リポジトリの肥大化防止原則と同じ考え方）。

### 9.1 三層の出どころ（優先度 高 → 低）

| 層 | 出どころ | 保存先 | 再抽出時 |
|---|---|---|---|
| **human** | 人がインスペクタで書いた | **overlay** | 保持（絶対に上書きしない） |
| **ai** | AI が生成した | **overlay** | 保持。ただし基準ハッシュ不一致なら `descriptionStale` を立てる |
| **source** | リポジトリ自身から機械的に取れた | **生成 graph** | 毎回作り直す（元が変われば説明も変わる＝常に正しい） |

`props.descriptionSource: "human" | "ai" | "source"`、`props.descriptionBasis: "<8桁ハッシュ>"`、`props.descriptionStale: true`（抽出器が立てる）。
インスペクタの説明欄はこの 3 値でバッジを出す（✓ source / ▲ ai / ⚠ ai・要再確認 / ✎ human）。既存の来歴バッジ機構をそのまま使う。

### 9.2 source 層＝抽出器が「ただ取り」する（AI 不要・決定的）

`bin/extract.mjs` は次を順に探し、最初に見つかった 1 行を `props.description` に入れる（`descriptionSource:"source"`）：

| 対象 | 取得元 |
|---|---|
| フォルダ | 直下 `README.md` の最初の段落 1 文 → 無ければ `CLAUDE.md` の同上 |
| `.md` | YAML frontmatter の `description:` → 無ければ H1 直後の最初の 1 文 |
| `.js/.mjs/.ts` | 先頭ブロックコメント／`//` 連続行の 1 行目（`@file` があればその内容） |
| `.py` | モジュール docstring の 1 行目 |
| `.json` | `description` キー（`package.json` 等） |
| `.yml` | 先頭 `#` コメント行 |

- 1 行・最大 120 字に正規化（改行・連続空白を潰し、末尾の句点は残す）。取得できなければフィールドを作らない。
- **`descriptionBasis`** ＝ 取得元テキスト（フォルダは「直下の子名を並べたもの＋README 1 文」）の短ハッシュ（sha1 の先頭 8 桁）。
- **正規化の実装規約（G11 実測で必要だった分）**: 行頭マーカー（`#` `>` `*` `-` `//` `/*` `*`）と
  インライン markdown（`**強調**` `*斜体*` `` `code` `` `[text](url)` `![alt](url)` `[[wiki]]`）を落とす。
  `**Version**: 1.0` のような**メタ行だけの段落は説明ではない**ので次の段落へ送る。
  文の切り出しは `et al.` `e.g.` などの略語と見出し番号（`1.`）では切らない。
  120 字を超えたら語／文の切れ目で切って `…`（… 込みで 120 字以内）。
- `--no-descriptions` で収集を丸ごと飛ばせる（速度・デバッグ用。キーは一切作られない）。

### 9.3 ai 層＝生成する対象を絞り、overlay へ書く

- **対象（全ノードには付けない）**: ①フォルダ全部 ②`contains` 以外の関係を 1 本以上持つノード ③overlay のビューに出ているノード。
  （サンプルリポジトリの実測: 871 ノード中 対象は 200 前後。leaf のその他大勢は名前で足りる）
- **良い説明の条件**（これを満たさないなら書かない方がよい）:
  1. **「何であるか」ではなく「なぜ在るか／どこで効くか／いつ触るか」**。名前の言い換えは無価値（`icons.js — アイコンのファイル` は禁止）
  2. 1 行 40〜80 字
  3. **具体名を 1 つ以上含む**（連携先・生成物・呼び出し元のどれか）
  4. 推測したら書かない。分からなければ空のままにして、AI は「質問」として提案に載せる（§10 の対話層）
- 生成時に `descriptionSource:"ai"` と、その時点の `descriptionBasis` を一緒に書く。
- **鮮度**: 抽出器は overlay の `descriptionBasis` と現在の基準ハッシュを比べ、違えば `descriptionStale:true` を生成 graph 側に立てる（overlay は書き換えない）。
  UI は ⚠ を出し、AI の次の提案パスは**⚠ が付いたものだけ**を対象にすればよい。

### 9.4 不変条件
- 生成 graph に `descriptionSource:"human"|"ai"` が入ることはない（＝再抽出で人と AI の文が消えない）。
- overlay に `descriptionSource:"source"` を書かない（ただ取りできるものを二重管理しない）。
- 説明を持たないノードは `props.description` キー自体を持たない（空文字列を置かない）。

## 10. container を 3D でも描く／要約図のルート枠 — 2026-09-16 追補

- `groups[].kind === "container"` は従来 flat のみ描画だった。**iso/webgl では「接地面の輪郭（枠線のみ・塗りなし）＋左上のラベル」**として描く。
  `platform`（実体のある段）と役割が違う＝**container は領域の意味づけ**なので、高さを持たず床に落ちた枠として重ねる。
- これにより要約図（overview）に**全体を囲う `sample_repo` フレーム**（container・全レイヤにまたがる）を置ける。
  3 枚のプレート（GOVERNANCE / DEVELOPMENT / PUBLISH）はその上に載る＝「全体＝リポジトリ、その中に 3 つの層」が図として読める。
- **実装規約（G11）**:
  - 接地面の標高＝**そのビューの最小レイヤ標高**。複数レイヤにまたがる container は全メンバーのフットプリントを囲う。
  - **container はレイヤ遷移の対象にしない**。flat の `hitTest` は platform 等を先に返し、container は「他に当たりが無いとき」だけ返す
    （全体を囲う枠が手前に来ると、内側のプレートを叩いても単層ページへ行けなくなる）。webgl でも `userData.nodeId` を付けない。
  - **ラベル位置**: flat は枠の左上。iso は**投影後の左の角の外側**（論理左上角は標高を持つプレートの裏へ必ず隠れる）で、
    プレート群より**後**に描く。webgl はプレート名と同じ `surfaceText` を**小さく・muted** で（段のラベルと張り合わせない）。
  - `pad`（`groups[].pad`）でメンバーからの余白を決める。プレートを内側に収めたい要約図では pad を大きめに取る（例: 110）。

## 11. 対話層 P1 — 提案（proposal）／判定（decision）／適用（apply） — 2026-09-16 追補

> **AI は「外」にいる。会話はすべてファイル（JSON）で往復する。** グラフが共有の場、提案が発話、判定が返事。
> ツールは外部通信ゼロのまま（ブラウザは提案を**見せて判定を記録する**だけ。ファイルの書き換えは Node 側の `bin/apply.mjs`）。

### 11.1 提案ファイル `*.proposals.json`
```jsonc
{ "proposals": [ {
  "id": "P-0001",                       // ファイル内で一意
  "author": "ai" | "human",
  "createdAt": "2026-09-16T10:00:00Z",
  "title": "docs/ 配下の説明を補う",   // 一覧に出す短い見出し
  "intent": "…",                        // 何をしたいか（1〜2 文）
  "rationale": "…",                     // なぜ（根拠・出典。読んだファイル名など）
  "ops": [ … ],                          // 下記。**受理/却下は op 単位**
  "questions": [ { "id": "Q1", "target": "<nodeId>", "text": "これは Development と Publish のどちら？" } ]
} ] }
```

**op 語彙（これで十分・増やさない）**。各 op は任意で `"note"`（その op だけの理由）を持てる。
```jsonc
{ "op": "set-props",   "kind": "node"|"edge", "target": "<id>", "props": { … } }  // 浅くマージ
{ "op": "set-tags",    "target": "<nodeId>", "add": ["layer:PUBLISH"], "remove": [] }
{ "op": "add-node",    "node": { "id": "…", … } }        // §1 のノード形
{ "op": "add-edge",    "edge": { "id": "…", "rel": "…", "from": "…", "to": "…" } }
{ "op": "remove-edge", "target": "<edgeId>" }
{ "op": "add-view",    "view": { "meta": {…}, "select": {…}, "layout": {…}, … } }
{ "op": "set-view",    "view": "<viewId>", "patch": { "select": {…}, "layout": {…} } }  // 浅くマージ
```
- **説明を提案するときは必ず** `set-props` で `props.description` と一緒に `descriptionSource:"ai"`・`descriptionBasis:"<8桁>"` を入れる（§9）。
- 参照先が存在しない op は **warning・never error**（グラフが先に変わった場合も読める）。

### 11.2 判定ファイル `*.decisions.json`
```jsonc
{ "decisions": [ {
  "proposal": "P-0001", "by": "human", "at": "…",
  "results": [ { "op": 0, "verdict": "accept" },
               { "op": 1, "verdict": "reject", "reason": "overview は増やさない" } ],
  "answers":  [ { "id": "Q1", "text": "Development" } ]
} ] }
```
- `verdict` は `accept` | `reject` | `defer`。**却下理由と回答は AI への返事**＝次の提案の前提になる（ここが「コミュニケーション」の実体）。
- 未判定の op は決定ファイルに出さない（＝`defer` と同義だが明示もできる）。

### 11.3 UI（ブラウザ・P1）
- 左下に **PROPOSALS** タブ（VIEWS / PALETTE と並ぶ）。`File ▸ Open proposals…` で読み込む。
- 提案を選ぶと右ペインに `title / intent / rationale` と **op 一覧（各行に ✓ / ✗ と理由欄）**、`questions` の回答欄。
- **キャンバスのプレビュー**: 影響を受けるノード/エッジを強調（accent リング）、`add-node`/`add-edge` は**ゴースト（点線・半透明）**で仮表示。プレビューは派生物＝保存しない・undo 不要。
- 「判定を送る」（§108）で `*.decisions.json` の中身を送る（送り先が無ければコピー）。**ブラウザは overlay を書き換えない**（判定を記録するだけ）。
- 提案の読み込み・判定はプロジェクトを変更しない（＝`projectToJSON` はバイト安定のまま）。

### 11.4 適用（Node 側）
```
node bin/apply.mjs --overlay overlay.json --proposals p.json --decisions d.json [--out overlay.json]
```
- `accept` された op だけを **overlay へ**書き込む（`reject`/`defer`/未判定は無視）。**冪等**（同じ入力を 2 回流しても結果は同じ）・決定的。
- 書き込み規則は §7.5 のマージ規則と同じ（nodes は浅マージ＋tags 和集合、edges/views は id で置換または追加）。
- 適用したら `node bin/extract.mjs … --overlay overlay.json --out graph.json` で反映（既存の手順のまま）。
- stderr に「適用 N 件 / 却下 M 件 / 参照切れ K 件」と、**却下理由の一覧**（AI が次に読むため）を出す。

### 11.5 不変条件
- ブラウザは提案・判定を読むだけでプロジェクトを書き換えない（保存 JSON に提案が漏れない）。
- `apply.mjs` は overlay 以外のファイルを書かない。
- 提案/判定ファイルが無くてもツールは完全に従来通り動く（P1 は純粋な追加機能）。

### 11.6 削除したパスの後片付け（2026-09-16 追補）
overlay の未知 id は §7.5 で**新規ノードとして追加**される。したがって **ファイルを消したのに overlay に
その id の説明が残っていると、再抽出で幽霊ノードとして復活する**（実際に `_wip/transformer_prototypes` と
`arc1/interactive/figures` で発生）。**パスを削除したら overlay の該当エントリも消す**こと。
`extract.mjs` は、overlay 由来で生成側に実体が無いノードを stderr に「overlay-only」として列挙する。

## 12. ノードの実体を開く（open）— 2026-09-16 追補

> グラフは「どこに何があるか」を持っている。**その実体をその場で見られる**と、構造の理解が一気に具体になる。
> ただし**外部通信ゼロの不変条件は死守する**（§6）。だから「開ける範囲」は実行場所で決まり、足りない分は抽出時に埋める。

### 12.1 開き先の決まり方（優先順）
| 順 | 由来 | 例 |
|---|---|---|
| 1 | `props.href` … 明示。抽出器が `rules.hrefs` / `rules.externals` から付ける | `https://…/viewer/pub/app_a/arc1/index.html` |
| 2 | `project.sourceRoot` ＋ `props.path` … 「このファイル群がどこで配信されているか」の基点 | `sourceRoot:"../../../"` ＋ `tools/x.js` |
| 3 | `props.preview` … 抽出時に埋めた本文の抜粋（fetch できない環境の最後の砦） | 先頭 4KB |

- `sourceRoot` は URL パラメータ **`?root=`** で上書きできる（例: ローカルで `?src=graph.json&root=../`）。
- 1〜3 のどれも無いノードは「開く」を出さない（無効なボタンを出さない）。
- ⚠ **フォルダは 2 の対象外**（`isFolderNode`）。フォルダも `props.path` を持つが実体はディレクトリで、
  配信は**ファイルしか置かない**ため、組み立てた URL は必ず 404 になる。フォルダは「開く」対象ではなく
  **掘る**対象なので、右ペインは代わりに **「中を見る（子の件数）」**（§7.4 の `view~` へ降りる）を出す。
  1 の `href` は通す（公開スライスのフォルダは配信先 URL を持つため）。
  判定は `props.ext` があればファイル → `icon`/`type` が `folder` ならフォルダ → 子を持つならフォルダ、の順。
  2026-09-19 までこの区別が無く、**フォルダを選ぶと必ず 404 になり、しかもエラーが「配信されていません」と
  配信のせいにしていた**。右ペインは同じ画面で「種別: フォルダ」と出せていた＝ツールは知っていたのに
  open だけが見ていなかった、という取りこぼし。

### 12.2 実行場所で何が開けるか（正直に書く）
| 実行場所 | 開けるもの |
|---|---|
| ローカル（リポジトリ直下で http サーバ） | `sourceRoot` 経由で**全ファイル**。HTML はプレビュー、コードはソース表示 |
| 公開 viewer | **公開済みのものだけ**（`href` 経由）。未公開ファイルは `preview` があればそれ、無ければ「この場所では開けない」と理由を出す |

### 12.3 表示（modal）
`.html` → **sandbox iframe**／画像・`.svg` → `<img>`／`.md`・`.markdown` → **GitHub 風プレビュー
（既定）+ ソース切替**（§35）／それ以外のテキスト → `<pre>`（取得失敗なら `preview`）。
ヘッダに「新しいタブで開く」「パスをコピー」。インスペクタの要約直下に **「開く」ボタン**（`O` キーでも可）。

### 12.4 セキュリティ不変条件（破ってはならない）
- **fetch は同一オリジンのみ。** 別オリジンの `href` は**取得も iframe もせず**、「新しいタブで開く」リンクだけを出す。
- iframe は必ず `sandbox="allow-scripts"`（**`allow-same-origin` を併記しない**＝不透明オリジンになり、こちらの DOM/ストレージへ触れない）。
- 取得した内容を `innerHTML` に入れない（テキストは `textContent`、HTML は iframe の `srcdoc` ではなく `src` で読ませる）。
  **唯一の例外（2026-09-21・§35）**: `.md` は `renderMarkdown()`（`src/markdown.js`）が返す文字列に限り
  `innerHTML` へ渡してよい。この関数は「認識した記法だけを自分で組み立てた」HTML しか返さない純粋関数で、
  取得した生テキストのどの断片も未加工のまま出力へ混ざらない（安全性の詳細・検査は §35.4）。
  取得した生テキストそのものを `innerHTML` に渡すことは、.md を含め一切無い。
- 開く操作はプロジェクトを変更しない（`projectToJSON` はバイト同一）。

### 12.5 抽出器側
```
node bin/extract.mjs <root> … [--preview[=bytes]]     # 既定 4096・省略時は埋めない
```
```jsonc
// rules.json
{ "sourceRoot": "../",                                   // 既定の配信基点（project.sourceRoot になる）
  "preview":  { "match": ["**/*.md","**/*.js","**/*.py"], "maxBytes": 4096 },
  "hrefs":    [ { "match": "docs/publish/app_a/arc1/interactive/*",
                  "url": "https://example/viewer/pub/app_a/arc1/${name}" } ],   // ${path} ${name} も可
  "externals": { "viewer": { "baseUrl": "https://example/viewer/",
                              "name": "Example viewer", "description": "人が読む一言（日本語）" } } }
                                                                        // ~ext/viewer/<p> → baseUrl+<p>
```
- `preview` はテキストとして安全に切り出す（UTF-8 境界を壊さない・制御文字を落とす・`previewTruncated:true` を付ける）。
- **`preview` は graph.json を太らせる**。既定 off、`match` で対象を絞るのが前提。
- `externals[*].name` / `.description`（任意・2026-09-20 追加）: 外部ノードの id（`host_public` 等）は
  配信先を区別するための内部の名前で、そのまま図に出すと「これが何のホストか」が読めない
  （NEXT.md §4 の実害）。`name` は名前空間ノード（`~ext/<ns>`。個別の宛先 `~ext/<ns>/<rest>` には
  付けない — 最後のパス segment が既に説明的なため）の表示名を差し替え、`description` は
  `props.description` へそのまま入る。`applyScopes` の `scopes[*].description` と同じ流儀で
  `descriptionSource` は付けない（`harvestDescriptions` が拾う「抽出」ではなく rules.json という
  「宣言」なので、§9 の鮮度追跡の対象外）。


## §13 公開範囲（visibility）— 「これは世界から読めるのか」をモデルに持たせる

**動機。** 構造図の graph 自体が、非公開リポジトリの全ファイルツリーとファイル本文由来の説明を含んだまま、
公開ホストへ載り続ける事故が起こり得る。図には公開ホストへの href まで付いていたが、
無かったのは「その行き先が全世界から読める」という一点で、`publishes` は行き先しか表さず、
層の分類（PUBLISH 等）は用途の分類であって危険度の分類ではなかった。だから公開範囲を一級の属性にする。

### 13.1 スキーマ
```jsonc
{ "project": {
    "visibility": "private",                     // 'public' | 'private'。この正本の置き場所
    "publicOrigins": ["https://example.github.io"] // 公開だと**宣言済み**のオリジン
  },
  "graph": { "nodes": [
    { "id": "x", "props": { "visibility": "public", "href": "https://example.github.io/a.html" } }
  ] } }
```
解決順（`visibilityOf(proj, node)`）:
1. `node.props.visibility`（明示）
2. `props.href` の origin が `project.publicOrigins` にある → `public`
3. `project.visibility` を継承
4. どれも無ければ `null` ＝ 判定しない（バッジも出さない）

`__visibility` は図ノードへ焼く派生フィールドで、`stripDerived` が保存時に必ず剥がす。
`visibility` を宣言していないプロジェクトの出力は**この機能が無かった頃とバイト同一**。

### 13.2 露出検知（これが今回の欠落そのもの）
`publicHostExposure(proj, origin)` は、**private を宣言したプロジェクトが、そのプロジェクト
自身が公開と宣言したオリジンから配信されている**状態を検知して、そのオリジンを返す。
ブラウザは検知したら消えない赤帯を出す。これが出ていれば初回に気づけた。

### 13.3 表示 — **箱には描かない**（2026-09-26 改訂）
公開範囲を答えるのは**右ペインの「公開範囲」の 1 行**だけ。箱にバッジは描かない。

⚠ 2026-09-25 までは全ノードの右下に 🔒 / 🌐 を描いていた（private は淡く・public は濃く）。
ユーザー指摘「**今、公開/非公開が表示されますが、それはいらないです**」で撤去した。理由:

- 図を読む目的は**構造と機能の理解**で、1 箱ごとの公開範囲はそのとき問うていない。
- private リポジトリでは**ほぼ全部が 🔒**。実データの Directory ビューは **15/15 が 🔒・🌐 は 0**
  だった——全箱に同じ印が付くだけの、情報量がほぼ 0 の表示が隅を占め続けていた。
  皮肉なことに、**当時の検査（「15/15 が 🔒」）がそのまま撤去の根拠になった**。

**公開範囲そのものを捨てたわけではない。** 残すのは「問うたら答える場所」と「事故を止める線」:

| 残したもの | 何のため |
|---|---|
| 右ペインの「公開範囲」行（§13.1） | 選んだ 1 件について**問うたときに**答える |
| §13.2 の露出警告（赤帯） | **装飾ではなく警告**。private の図が公開オリジンから配信されている事故の検知 |
| §13.5 の配信ゲート（CI） | 送る直前の最終状態を機械が拒否する |

一般化は §39.5 と同じ: **説明の付かない場所に、常時表示の指標を置かない。**

### 13.4 抽出器側
```jsonc
// rules.json
{ "visibility": "private",
  "externals": { "viewer": { "baseUrl": "https://example.github.io/viewer/", "public": true } } }
```
`externals[*].public: true` の `baseUrl` の origin を集めて `project.publicOrigins` にし、
その origin へ向く href を持つノードへ `props.visibility: "public"` を書く。
`rules.visibility` が無ければ**キーを一切出さない**（既存 rules は出力バイト同一）。

### 13.5 配信ゲート（ツール外・リポジトリ側の不変条件）
公開ホストへ配信する CI は、**送る直前の最終状態**に対して
`project.visibility === "private"` のプロジェクト JSON と `props.preview` を持つノードを拒否する
（リポジトリ側に置くガードスクリプト）。パスの明示表は
「どこを送るか」の防衛で、**中身が private かどうかは payload 自身に宣言させて機械に拒否させる**。
ゲートを緩めて通すのではなく、送る中身の側を直すこと。

## §15 読むための操作（2026-09-19）

このツールの主目的は**構成とつながりを理解すること**で、作図は副次。操作の既定はそちらへ寄せる。

### 15.1 ダブルクリック＝掘る
ロック中（既定）のダブルクリックは、その箱の `link`（§7.4 の `view~<id>` を含む）へ降りる。
**ロックを外したときだけ**ラベルの直接編集に変わる。
実装上の注意が 2 つある。どちらも実測で踏んだ:
- `hitTest` は flat レンダラにしかない（iso / 3D は閲覧専用）。要約図の既定は 2.5D なので、
  `hitTest` 経由にすると**掘りたい図でだけ効かない**。
- `e.target` も使えない。viewport が `pointerdown` で `setPointerCapture` する（パン用）ため、
  `dblclick` は viewport の `<div>` へ retarget される（実測: `e.target.tagName === 'DIV'`）。

→ `document.elementFromPoint(e.clientX, e.clientY)` から `closest('g[data-kind="node"]')` で引く。
どのレンダラでも同じ 1 本になる。

### 15.2 近傍フォーカス（関連だけ残す）
ノードまたはエッジを選ぶと、**直接つながっているノード／エッジだけ**が通常の濃さで残り、
それ以外へ `.de-faded`（opacity .16）が付く。グループ選択では何も淡くしない（対象が
「つながり」ではないため）。エッジの端点は `"nodeId:portId"` を取りうるので必ず `:` の前を見る。
**消さずに淡くする**のは、全体の形が消えると位置関係の手がかりまで失われるから。
flat と iso の両方で効かせる（要約図が iso なので、iso を外すと一番使う図で死ぬ）。

### 15.3 2.5D のラベル予算
iso のラベルはビルボード（正対）で、箱が受け皿にならない。予算は**投影後に隣のラベルまで
実際に空いている距離**であって `node.w` ではない（等角投影で x は約 0.87 倍、y 方向の間隔は
約 0.5 倍に潰れるのに、ラベルは傾かない）。描画前に全アンカーを集め、衝突が消えるまで
幅を分け合って縮める（`planIsoLabels`）。幅で離れないペア（真上・真下）は 2 行を 1 行に落とす。
最後は省略記号で必ず収める＝**収束が保証される**。
推定矩形は実 `getBBox` より必ず**大きめ**に採る（小さく見積もると取りこぼす）。

### 15.4 ビューの表示名と関係 id
`graph.edges[].rel` の値（`contains` / `imports` / `links` / `publishes`）は**契約語なので変えない**
（rules・overlay・保存済み JSON が依存する）。変えてよいのは**人が読むビューの表示名**だけで、
`bin/extract.mjs` の `REL_VIEW_TITLE` が持つ。`edge` / `related to` のような汎用語には**しない** —
4 つの関係の区別が消えて情報が減るため。用途を頭に置き、関係名は括弧で残す。

## §16 要約図の自動生成（2026-09-19）

**要約図** ＝ 数百のノードから十数個だけを選んで全体を語る図。手で置くと**ファイルの増減に追随しない**
（実測: 第 1 階層 14 件に対し手書きは 9 件で、`.agents` が増えたことに誰も気づいていなかった）。

### 16.1 何を自動化し、何をしないか
手書き 4 枚を実測したところ、graph に紐づいていたのは `overview` だけ（9/9）で、他は **12〜25%**。
残りは `Auth`/`Billing`/`Search` のような**ファイルとして存在しない概念**や `docs/*/interactive/` のような
**glob** だった。したがって自動生成は次の 2 型に限る:

| 型 | 答える問い | 材料 |
|---|---|---|
| **全体像** | どんな部品があり、どの層に属するか | 第 1 階層＋`roles[].tags` の `layer:` |
| **内訳** | この塊の中に何が入っているか | ある節点の直下 |

**作れないもの**: 層の切り方そのものの命名と `governs` のような**意味のエッジ名**。どちらも
リポジトリのどこにも書かれていないので、rules か overlay に人が書く。
**手書きの要約図は消さない**（自動は常に最新だが、構図は人が並べた方が読みやすい）。

### 16.2 `summaries[]`（rules 側の宣言）
図そのものは書かない。**どこから・何件・何を隠すか**だけを宣言し、抽出器が `select.ids` へ焼く。

```jsonc
"summaries": [{
  "id": "overview_auto", "title": "System Overview (auto)", "projection": "iso",   // §20 名前は英語
  "root": ".",                      // 省略時はリポジトリ root
  "layerBy": "tag:layer:",          // §7.5。既存の layer: タグをそのまま段にする
  "pick": { "top": 10, "rank": "subtree" },   // rank: "subtree"（子孫の数）| "degree"（関係の数）
  "hide": ["*.json", "*.lock", ".gitignore"], // 手書きがやっていた間引きを**宣言に出す**
  "includeExternals": true, "externalsLayer": "PUBLISH",
  "rels": ["imports", "links", "publishes"],
  "layout": { "algorithm": "layered", "direction": "TB" }
}]
```
- 同点は id の辞書順で決める＝**決定的**（再抽出で並びが揺れない）。
- キャプションは自動で書く。**束ねた後の線の本数もここで数えて書く** — 0 本のときに
  「壊れている」ではなく「本当に関係が無い」と読めるようにするため
  （実測: `docs` の子どうしを横断する関係は 0 件）。

### 16.3 `select.ids`（白リスト）
明示的に「この id だけ」。`roots`/`neighborsOf` と併用したときは**積**（さらに絞る）。
graph に無い id は黙って落とす。

### 16.4 `select.lift`（nested 以外でも束ねる）
規則は §7.4 の nested と**同じ**（`contains` 以外で、両端が異なる表示ノードの子孫にあるエッジを
1 本へ集約し `label = "<rel> ×N"`）。違いは「表示ノード」の決め方だけ。
**これが無いと要約図の線は 1 本も描かれない** — 要約図は第 1 階層の箱しか出さないのに、
graph のエッジはファイル間（深い階層）にあるため。

### 16.5 外部ノードは名前空間で階層化する
`~ext/<ns>`（配信先そのもの）と `~ext/<ns>/<rest>`（個別の宛先）の 2 階層。**両方 href を持つ**。
平らなままだと ① 要約図で配信先が宛先の数だけ箱に散る（実際の宛先は 3 つなのに 9 箱になった）
② §7.4 のドリルダウンが子の有無で判定するので**外部にだけ効かない**、の 2 つが起きる。

### 16.6 glob の先頭 `/` はリポジトリ直下に固定する
`.gitignore` と同じ意味論。2026-09-19 まで no-op として捨てていたため、`docs` と書くと
どの階層の `docs` にも当たり、**第 1 階層だけを名指しできなかった**（層分けでこれが要る）。
既存の rules・exclude に先頭 `/` のパターンは 1 つも無いことを実測で確認してから変更した。


## §17 スコープ（管理対象の区分け）— 2026-09-19

「この一群を**ひとつのサブシステムと呼ぶ**」という人の宣言。`rules.scopes[]`。

```jsonc
"scopes": [
  { "id": "app_a", "name": "App A（サンプルのアプリ）", "layer": "PUBLISH", "icon": "book",
    "description": "制作と完成品の 2 面を持つ商品。",
    "include": ["/docs/learning/app_a_dev/**", "/docs/publish/app_a/**"] }
]
```

- **フォルダ階層とは一致しない**ので `parent` では表せない（App A は制作 `docs/learning/app_a_dev` と
  完成品 `docs/publish/app_a` に分かれ、階層だけ見ても同じものの 2 面だと分からない）。
- 各ノードへ `props.scope` を付け、スコープ自身も `~scope/<id>` というノードにする。
- 1 ノードが複数の scope に当たったら**宣言順で最初が勝つ**（決定的）。
- `select.scopes: ["id"]` でその中身だけを選べる。`liftEdges` と `deriveDrillLinks` は
  **スコープ → 親連鎖**の順で所属を解決する（親連鎖だけだとスコープの箱に線が集まらない）。

### 17.1 なぜ要約図より先にこれが要るか
要約図の箱を「部分木の大きい順に上位 N 件」で選ぶと、**ファイルが増えて順位が変われば
箱の顔ぶれが変わる**。会話で「あの箱を直して」と言った箱が翌週は別物、という事故になる。
箱を scope にすれば **id が人の宣言に固定される＝チャットから指せる**。
`summaries[].boxes: "scopes"` がこれを使う（順位で間引かない。宣言がすべて）。
⚠ **scope の id は会話で指すための名前**なので、安易に変えない。

### 17.2 一群が増えたことに、どう気づくか（2026-09-25）
新しいサブシステムのフォルダが増えても、`include` に当たらなければ**そのファイルは図に出るが
どの箱にも属さない**。この状態は静かに壊れるのではなく、**抽出器が自分で言う**——
`scopes: N declared, … (M left unassigned)` と、要約図ごとの
「**K 本の関係が、端点がどの箱にも属さないため図に載らない**」。ここを読むのが起点。

実測（ある大きなソルバ実装を反映した回）: `tools/solver_x/` の **80 ファイル**が
どのスコープにも属さず、`overview_auto` が **31 本**の関係（ソルバ内部の `imports`）を落として
いた。スコープ 1 件を宣言したら、未所属は **128 → 50**（残りは `~ext` 43 ＋ 複数スコープに
またがる根 7＝正常）、落ちる関係は **31 → 0**。

⚠ **`M left unassigned` は 0 にはならない**。`~ext` 配下と、複数スコープにまたがる祖先
（`.` / `tools` / `docs` 等）は属さないのが正しい。**0 を目標にすると、意味の無い
include を足してしまう**ので、見るのは「増えた分が説明できるか」。

一方、`include` を足すか**箱を分けるか**は機械が決められない（どちらでも警告は消える）。
判断の軸は「**その 2 つは、読み手にとって別のものか**」——その例では言語も実行場所も違う
（Python で PC で回す第 1 層のソルバ／ブラウザで動く第 2 層のモデル）ので分けた。
1 箱に混ぜると「0D モデルが係数をどこからもらうのか」という 2 層構造が図から消える。

## §18 来歴（この箱・この線は誰が置いたか）— 2026-09-19

### 18.1 2 分類だけ・表現は線の太さ
| 値 | 意味 | 見た目 |
|---|---|---|
| `extracted` | select から派生＝決定論的に抽出された事実 | **細線** |
| `authored` | JSON に手で書かれた＝人の解釈（位置・呼び名・意味の線） | **太線** |

- **人と AI は分けない**。読み手には「機械が事実から出したか / 誰かが意味づけたか」の違いだけが
  意味を持つ（内訳は `props.provenance` に残っており右ペインで見られる）。
- **破線・波線は使わない** — 「点線＝予定」「破線＝弱い関係」のような別の意味と衝突し、
  縮小すると見分けにくい。**色にも載せない**（印刷・スクショ・色覚特性で落ちる）。
- ⚠ **見出しの内訳バッジ（`自動 N ・ 手描き M`）は 2026-09-22 に撤去した。**
  「要素ごとの太さだけだと図全体としてどれくらい信用できるかが一目で分からない」という理由で
  足したものだったが、ユーザーに「**28 自動って何ですか？ いらないです**」と言われた。
  読み手にとって意味の取れない数字が、見出しという一等地に常駐していたことになる。
  **来歴そのものは消していない** — 上の線の太さ（細線＝自動 / 太線＝手描き）はそのままで、
  要素ごとの来歴は右ペインの `provenance` でも読める。消したのは「数で出す」表示だけ。
  一般化すると §39.5 と同じ話で、**説明が要る指標を、説明の付かない場所に置いてはいけない**。
- `__origin` は派生＝`stripDerived` が剥がす（正本は「`__derived` かどうか」）。

### 18.2 生成図は編集できない
`meta.generated` が立つ図は `canEditGeometry` が常に false で、**錠も外せない**
（外しても動かない、という分からない状態になるだけ）。直しても**次の再抽出で必ず消える**ので、
「編集できる」は自由ではなく**サイレントなデータ喪失**。出口は 2 つだけ:

1. **規則（rules）を直す** … 全部の図が同時に直り、原因が記録に残る。
   実例: `overview_auto` で `docs`（561 ノード＝最大の部分木）が層に属していなかったとき、
   絵を直していれば本当の欠陥（`docs/**` という規則の欠落）は隠れたままだった。
2. **複製して手描きにする**（`forkGeneratedView`） … 新 id・以後追随しない。

### 18.3 複製したら、元が変わったことを知らせる
これが無いと複製した瞬間から手描き図は静かに腐る（まさに手書きの `System Overview` が
その状態で、`.agents` が増えたのに誰も気づかなかった）。
`meta.forkedFrom` と `meta.forkedAtHash` を持ち、`staleForks(proj)` が検知する。
`viewContentHash` は「何が出ているか」だけを見て**位置を含めない** —
自動レイアウトは文字サイズや窓幅で動くので、入れると「何も変わっていないのに変わったと言う」。

### 18.4 overlay は生成図へ「重ねる」
`mergeDiagramInto` の既定は丸ごと置換（手で育てたビューが勝つ）だが、
**相手が生成図のときだけ浅マージ**する。生成図は抽出器が所有していて人が全部を書くことは
ありえず、置換すると `select` ごと消えて箱が 0 個になる（実際にそうなった）。
折衷 ——「箱と層は自動・意味の線だけ人が足す」—— はこの 1 点で成立している。

## §19 図をテキストに写す（`bin/describe.mjs`）— 2026-09-19

```
node bin/describe.mjs <graph.json> [--view <id>] [--all]
```

AI は JSON は読めるが**描かれた絵は見えない**。画像より先にテキストを作るのは、
2026-09-19 に見つけた不具合が**全部「測って」見つけたもの**だったから:
2.5D のラベル重なり 48 件（bbox 計算・2.5px の接触は目視では絶対に見つからない）／
「開く」が必ず 404（URL を組み立てて実際に叩いた）／overlay の幽霊ノード 5 件（型なしを数えた）。

- **位置は出さない**。自動レイアウトは文字サイズや窓幅で動くので、入れると
  「何も変わっていないのに差分が出る」ようになる。出すのは「何があり、どう繋がっているか」。
- 来歴を `[自動]` / `[手描き]` で明示し、並びは決定的（id 順）。
- 差分が取れ、CI で回帰にでき、そのまま会話へ貼れる。

## §14 認証付きの配信先に置いたとき（2026-09-19）

§12 の「開く」は、置き場所の公開範囲によって**到達できる深さが変わる**。§13 で
visibility をモデルに入れたのと同じ話の裏側で、**private を守ると読めるものが増える**。

| 配信先 | 「開く」で読めるもの |
|---|---|
| 公開ホスト | 公開済みのものだけ（`props.href` 経由）。未公開は `props.preview` があれば抜粋、無ければ理由 |
| **認証付きホスト**（アクセス制御付きの静的ホスティング等） | **実体も一緒に置けるので全ファイルが全文で読める**（`sourceRoot` ＋ `props.path`） |

### 14.1 実体の置き方
配信スクリプトが、グラフの各ノードの `props.path` の実体を `<root>/src/<path>` へ複製し、
`rules.sourceRoot` をそこへ向ける（サンプルリポジトリでは `../../src/`、ツールが `/tools/diagram_drawer/`
にあるため）。**一覧はグラフから採る** — そうすれば「図に出ているものは開ける」が一致し、
`rules.exclude` を通らなかったもの（画像・node_modules・アーカイブ）は最初から来ない。

### 14.2 preview を使わない判断
`props.preview` は**グラフ本体に入る**ので、毎回のページ読み込みが重くなる
（サンプルリポジトリの実測: 704 ファイル・1500 バイトで **+987 KiB**）。しかも大きいファイルの先頭
1500 バイトは冒頭コメントで、**説明欄に既に出ている内容と同じ**。実体を置ける配信先では
`preview` は買うものが無い。**押したときだけ 1 件取りに行く** 14.1 のほうが軽くて深い。
`preview` が生きるのは「実体を置けないが抜粋なら出してよい」場合だけ。

### 14.3 構成を読み解く手順（この図の使い方）
1. **掘る＝構造**: `Nested (drill-down)` で箱をクリック。**どのビューでも、子を持つ箱には ↗ が出る**（§7.4）ので
   要約図からそのまま降りてもよい。右ペインの **「中を見る（n）」**も同じ場所へ行く。
   孫以下の依存は 1 本に集約されるので、**矢印が集中している箱がその階層の中心**だと分かる
2. **右ペイン＝役割**: 説明（§9 の source 層＝ファイル冒頭のコメント由来なので実装と一致）
3. **開く＝実装**: `O` で全文。**フォルダには出ない**（§12.1）— そこは 1 で掘る

要約図（`System Overview` など）は**全体の地図**であって掘るための図ではない。
地図 → ↗ で実データへ降りる → 役割を読む → 全文を見る、の順に往復するのが最短。

`Imports` ビューはリポジトリ全体で広すぎることが多く、特定フォルダの内部依存は 1 が担う。
**ある階層でエッジが 0 本なのは異常ではない**（互いに依存していないだけ）。

---

## §20 名前は英語・説明は読み手の言語 — 2026-09-19

**分け方は 1 行**: **名前は英語**（対象の id・ファイル名と揃える）、**説明は読み手の言語**。

| 何 | 言語 | どこで決まる |
|---|---|---|
| ビュー名（`diagrams[].meta.title`） | **英語** | `extract.mjs` の `REL_VIEW_TITLE` ほか。組み込みビューは常に英語 |
| ノード／グループ／エッジのラベル | **英語** | rules の `scopes[].name`・overlay の `label` |
| `project.title` | **英語** | overlay |
| 自動生成図のキャプション（`meta.caption`） | `rules.lang`（既定 `en`） | `extract.mjs` の `SUMMARY_CAPTION` |
| `props.description`・`type:"note"` の本文 | 書き手の自由 | rules / overlay / 抽出元の本文 |

### なぜ名前を英語に固定するか

1. **`extract.mjs` は可搬なツール本体**で、他リポジトリへそのままコピーされる（`BOOTSTRAP.md`）。
   ここに日本語を焼き込むと、配布先で**読めない名前**が出る
2. 図が指しているのは英語の id とファイル名（`tools/tazuna/engine`・`docs/site/`）で、
   **名前だけ別言語にすると指し先と一致しない**
3. 名前は**チャットから指すための識別子**でもある（§17 のスコープ id と同じ役割）

### なぜ説明は切り替えるか

説明は**読み手に向けた文**であって識別子ではない。配布先の読み手が英語なら英語で出る必要があり、
読み手が日本語のリポジトリでは、rules が `"lang": "ja"` を宣言している。
`SUMMARY_CAPTION` に言語を足すときは**全部の言語に同じ項目を書く** — 片方だけだと配布先で説明が消える。
未知の `lang` は `en` に落とす。

### 通す例外

- **rules / overlay が明示的に書いた `title` / `label` は、何語でもそのまま通す。**
  対象の持ち主が自分の図に何語で名前を付けるかは、ツールが決めることではない。
  英語に寄せるのは**ツールが自動生成する名前の既定**であって、書いた名前への規則ではない
- `type:"note"` の本文は名前ではなく貼り紙なので対象外

### 検査

- `verification/extract.test.mjs` §20（5 件）— 既定は英語キャプション／`lang:"ja"` で説明だけ日本語／
  **`lang` を変えても名前は動かない**／未知の `lang` は英語へ／rules が書いた名前はそのまま
- `verification/verify.mjs` g17 §20（2 件）— 実データの図に出る**名前**に日本語が 1 件も無いこと、
  かつ生成図のキャプションは日本語のままであること（「全部英語にした」ではないことの確認）

---

## §21 層帯（layer band）— 段の順を宣言し、配置を層に従わせる — 2026-09-19

要約図は「箱が層を持っている」だけでは層が見えない。**配置が層を見ていなければ、層は図に出ない。**

### 21.1 何が起きていたか（実測）

`overview_auto` の配置を測ると

```
DEVELOPMENT  y 154 .. 466
PUBLISH      y 154 .. 466      ← 完全に同じ帯
GOVERNANCE   y 0
```

`layered` はグラフ構造だけで配置し `node.layer` を見ないため、異なる層のノードが空間的に
入り混じっていた。結果:

- **flat**: 層が 1 つも見えない（ただの依存グラフ）
- **iso** : 段の標高より箱の間隔のほうが大きく、隣の段の箱と重なって読めない

2026-09-19 に一度「層の帯（`platform` グループ）」だけを足して**撤回**したのは、配置を直さずに
枠だけ描いたので**帯どうしの外接矩形が重なった**から（GOVERNANCE の帯の上でどこを押しても
`plate_PUBLISH` が返った）。**原因は枠ではなく配置だった。**

### 21.2 段の順は宣言する（`summaries[].layers`）

```jsonc
"layers": ["GOVERNANCE", "DEVELOPMENT", "PUBLISH"]   // 下から上（先頭が土台）
```

宣言しないと `applyLayerBy` が「ノードに最初に現れた順」で z を振る＝**スコープを 1 つ足すだけで
段の上下が入れ替わる**（実測: 土台であるはずの GOVERNANCE が最上段に来ていた）。
宣言に無い層は落とさず最上段へ積む — **タグの付け忘れは図に出したい情報**であって隠す情報ではない。

### 21.3 配置（`layout_algos.js` の `layoutByLayerBands`）

`opts.layerBands`（層 id を **z の降順**で）を渡すと、層ごとに帯へ分けて積む。

- **並びは z の降順**。iso の標高は z が高いほど上へ持ち上げるので、帯の並びを同じ向きに
  揃えると 2 つの効果が足し算になり段が最大限に離れる。**逆順にすると打ち消し合って再び重なる**
- **帯の中の流れは積む向きと直交**させる（TB で積むなら中は LR）。同じ向きだと帯が縦長になり、
  3 段で図が極端に細長くなる（実測 420×1092 → 直交させて 650×784）
- 帯の中は **`layoutGraph` を再帰**で回す。層をまたぐ辺しか持たないノードは**その帯の中でだけ
  孤立する**（実例: GOVERNANCE の 1 件）。`layoutByComponents` はそれを配置せず、取りこぼしが
  図全体の救済グリッドへ落ちて**帯の外**に置かれる
- 同じ理由で、層帯のときは `findIsolated` で孤立ノードを先に抜かない（抜くと帯の外に落ちる）
- `layerBands` を渡さなければ**従来と 1 ドットも変わらない**（opt-in）

帯に分けたあとは層どうしが座標上で重ならないので、flat レンダラの段積み救済
（`computeLayerDy`＝重なったときだけ働く）は自然に発火しない＝二重にずれない。

### 21.4 検査

| どこ | 何 |
|---|---|
| `layout_algos.test.mjs` §21（6 件） | 帯が互いに素／並びは渡された順／**帯の中でだけ孤立したノードが帯に残る**／宣言しなければ従来と同一／単層は素通り |
| `extract.test.mjs` §21（5 件） | `layers` が `layers[]` の z になる／帯が宣言順に出る／空の層に帯を出さない／宣言しなければ帯ゼロ／**宣言漏れの層にも帯を出す** |
| `verify.mjs` g18（4 件・実データ） | 層ごとの外接矩形が互いに素／**帯どうしが重ならない**（撤回の原因になった実測）／並びが z 降順／`computeLayerDy` が発火しない |

### 21.5 残っている既知の限界

iso では**箱どうしの投影が重なる**（`getBBox` 実測で `publish_flow` 8 件・`subsystems` 12 件など、
手描きの図でも同程度に出る）。2.5D は奥行きのある立体を描くので前後の重なりは正常な遮蔽であり、
契約が守るのは**ラベルの重なり**（§15.3）のほう。層帯はここを変えていない。

---

## §22 対話ブートストラップ（`bin/bootstrap.mjs`）— 2026-09-19

「**リポジトリのこの部分に適用して**」を対話 1 本で終わらせる。作るのは `rules.json` の
`layers` / `scopes` / `summaries` で、**図は作らない**（図は §16 のとおり extract が rules から生成する）。

```bash
node bin/bootstrap.mjs <対象ディレクトリ> --out bin/rules/<名前>.json   # 新規（対話）
node bin/bootstrap.mjs <対象ディレクトリ> --rules bin/rules/x.json       # 更新（差分だけ聞く）
node bin/bootstrap.mjs <対象> --preset webapp --yes --out r.json        # 非対話（既定を採る）
```

**なぜ AI の対話ではなく CLI か**: 起動時に一度だけ流すものではなく、対象を変えるたびに走る。
配布先の PC で素で動くこと（Node 標準のみ・依存ゼロ・外部通信ゼロ）が要件で、AI がいなくても回る。

### 22.1 状態遷移

| | 状態 | すること |
|---|---|---|
| S0 | SCAN | 対象を走査し、第1階層と規模を出す |
| S1 | KIND | 「どういうものに適用しますか」→ 3 層のプリセットを選ぶ |
| S2 | LAYERS | 「この 3 層でよいですか」→ 名前を編集できる（**宣言は下から上**・§21.6） |
| S3 | SCOPES | 「中のサブシステムの構成はこれで問題ないですか」→ 採否・id・表示名・層・説明 |
| S4 | WRITE | `rules.json` を書き、次に叩くコマンドを出す |

**更新モード（`--rules`）**: S1/S2 は既存の宣言をそのまま使い、S3 は**既存 `scopes[].include` に
当たらない分だけ**聞く（カバー率を出す）。既存スコープの id・名前・層は動かさない —
**id はチャットから指すための名前**なので、更新のたびに変わってはいけない（§17）。
中身が変わらなければファイルを書かない（空の git 差分が変更に見えるのを防ぐ）。

### 22.2 3 層のプリセット（宣言は下から上）

| キー | 対象 | 第1層（土台） | 第2層 | 第3層 |
|---|---|---|---|---|
| `generic` | 汎用リポジトリ | FOUNDATION | DEVELOPMENT | PUBLISH |
| `embedded` | 組み込みシステム開発 | SOURCES | ONTOLOGY | APPLICATIONS |
| `webapp` | Web アプリケーション | FOUNDATION | BACKEND | FRONTEND |
| `custom` | 自分で決める | — | — | — |

フォルダ名から層を当てる `hint` は**対話が見せる初期値**でしかない。当てにいって外すと黙って
間違うので、確定させるのは S3 の人の返事。

### 22.5 層の推測は「当てた」のか「勘」なのかを区別する

フォルダ名から層を当てる `hint` は**外れることがある**。外れたときに黙って第2層へ入れると、
人はそれを直す機会すら持てない（実測: 新規プロジェクトで `docs/` が DEVELOPMENT に入り、
**PUBLISH の段が空のまま**図ができた）。

- **当たったとき**だけ、その層を既定として出す
- **外れたとき**は既定を出さず、`1=FOUNDATION / 2=DEVELOPMENT / 3=PUBLISH` と番号で必ず選ばせる
  （既定を出すと「ツールが分かっている」ように見える）
- `--yes` では聞けないので、**推測で置いたものを最後に全部名指しする**

### 22.6 1 つのフォルダを複数のスコープに割る

「第1階層 1 つ＝スコープ 1 つ」では足りない。サンプルリポジトリの第1層は `.claude/skills/**` を
`.claude/**` から切り出しているが、その形は対話から出てこず rules を手で書くしかなかった。

子が 2 つ以上あるフォルダでは、中身をファイル数つきで見せて「別々のスコープに分けたいものは？」と聞く。

```
  📁 .claude  2 file(s)
    中に 2 個あります: rules(1) skills(1)
    別々のスコープに分けたいものはありますか（名前をカンマ区切り・無ければ Enter）: skills
      → scopes: skills (/.claude/skills/**) … 先
                rules  (/.claude/**)        … 後（残りの受け皿）
```

⚠ **切り出した子は親より先に宣言する。** スコープは宣言順で最初に当たったものが勝つので、
親の `/X/**` が先に来ると子が丸ごと飲み込まれる。子が 1 つ以下のフォルダには分割を聞かない
（切り出すものが無い）。

### 22.7 INDEX — 索引文書から箱の候補を拾う（NEXT.md 項目7・穴1）— 2026-09-20

フォルダを起点に対話すると、**フォルダをまたぐサブシステム**（あるリポジトリの Notes サブシステム = `notes/` +
`ideas/` + `docs/portfolio/`）が箱にならない。サンプルリポジトリで人手にたどり着いた正解は「フォルダ名では
なく、そのプロジェクト自身が持っている索引文書（README / CLAUDE.md のサブシステム表）から
箱の候補を拾う」ことだった。§1/§26 でサンプルリポジトリに対して人手でやった操作を、**新しい対象でも
対話が自動で辿れる**ようにした。

S1/S2（プリセット・層）の直後、S3（フォルダ確認）より**前**に置く（新規ブートストラップの
ときだけ。更新モードでは行わない — 理由は後述）:

1. `CLAUDE.md` / `README.md` / `ARCHITECTURE.md` / `docs/ARCHITECTURE.md` / `docs/README.md` /
   `.github/ARCHITECTURE.md` の存在を確認し、見つかったものを見せる。人はそれ以外のパスも打てる。
2. 指定された文書から**表の行**（`| **名前** | … |` — 先頭セルが太字そのもの）と
   **箇条書きの定義列挙**（`- **名前**: 説明`）を拾う。見出し（`## X`）は**拾わない**——
   実測（あるリポジトリの索引文書）で見出しは16件中サブシステムになり得るものが0件、表は
   8 つのサブシステム名の行を**ノイズ0件**で拾えた。箇条書きは実測8件が無関係な
   ノイズだったが、**それでも実装に残した**——候補は選ばせるだけで確定しないので、
   拾いすぎても人が選ばなければ実害が無い（他プロジェクトの `- **API**: …` 式の README には
   効く可能性がある）。
3. 候補を**根拠つき**（名前・出典行番号・原文の断片）で番号付きで見せる。**確定させない**
   ——選ぶかどうかは人が決める。
4. 選んだ候補ごとに id・表示名・層（フォルダ名ヒントが効かないので基本 §22.5 の「必ず選ばせる」
   経路になる）・**include を複数聞く**（カンマ区切り。例: `/notes/**, /ideas/**`）・説明を聞く。

```
[2b/4] このプロジェクトの構成要素（サブシステム）を一覧している文書はありますか？
  見つかりました: README.md
  文書のパス（無ければ Enter でスキップ） [README.md]: README.md

  README.md から 1 件の候補を拾いました（根拠つき・まだ何も確定していません）:
     1) CORE                 — "| **CORE** | Engine and its plugin (`core/` and `extras/plugin.js`) |"  (L7)

  箱にするものを選んでください（番号をカンマ区切り・無ければ Enter でスキップ）: 1

  📄 CORE  （出典: README.md L7）
      id（チャットから指すときの名前・英小文字） [core]: core
      ...
      include（このスコープに入れるフォルダ/ファイルの glob。複数はカンマ区切り。…）: /core/**, /extras/plugin.js
```

**宣言順の自動解決**: この工程は S3（フォルダ確認）より**前**に走り、`scopes` へ**先に**
push する。§22.6 の「子は親より先に」と同じ理由（宣言順で最初に当たったものが勝つ）を、
フォルダ横断のスコープに対しても構造で満たす——人が並べ替える必要が無い。副産物として、
S3 のフォルダ確認は「もう入っている」フォルダ（`core/` や `extras/plugin.js` が指す `extras/`）を
**尋ねずに**スキップする（§22 のカバレッジ機構をそのまま再利用。以前は更新モード専用だった
`coverage()` 呼び出しの条件 `updating && scopes.length` を `scopes.length` に広げただけで、
新規モードでもこの工程が生きる）。

⚠ **更新モードでは行わない。** 索引文書由来のスコープは複数フォルダにまたがる include を
人が手で書くため、既存 rules への追記（末尾に push）だと**既存の親スコープより後ろに来て
子が親へ吸われる事故になりうる**。新規ブートストラップだけの機能にして、更新で足したいときは
`scopes` の並びを手で編集してもらう。

### 22.7.1 宣言順の警告（自動で並べ替えない）

§22.6 の分割は子を必ず親より先に push するので宣言順は自動で正しくなるが、§22.7 で選んだ
**2 つの候補が入れ子**（例: 索引文書に `ALL`→`app/**`、`SUB`→`app/auth/**` の順で書かれていて、
その順のまま選ぶ）だと、include を人が手で書く以上、宣言順が逆になりうる。`checkScopeOrder`
（`bin/bootstrap.mjs`）が全スコープの include を総当たりで比べ、後発スコープの include が
先発スコープの include の内側（前方一致）なら警告する:

```
  ⚠ 宣言順が怪しい組み合わせが 1 件あります（先に当たったスコープが勝つため）:
      - 'sub' (/app/auth/**) は 'all' (/app/**) の内側ですが、宣言が後です。先に当たった
        スコープが勝つので、このままでは 'sub' に入るはずのファイルが 'all' に吸われます —
        scopes 配列で 'sub' を 'all' より前へ動かしてください。
```

**自動で並べ替えない**（人に警告するだけ）。include は文字列 glob で「本当に入れ子か」は
前方一致でしか判定できず、誤って並べ替えると意図と違うスコープへ実ファイルが吸われる可能性が
あるため。この警告を見落としても、§22.9（VERIFY）が同じ事故を §30 の意味検査（重なり・
箱の重み 0）で別角度から検知する——二重の安全網になっている（実測は下記）。

### 22.8 GLOBALS — 線・配信先・公開範囲・開き先（NEXT.md 項目7・穴2）— 2026-09-20

S3（フォルダ確認）の後、S4（書き込み）の前に置く。**visibility 以外は空なら rules に足さない**
（既存の rules に無用な空配列/空オブジェクトを増やさない）。更新モードでも聞く
（既存の宣言は初期値として見せ、増分だけ聞く——S3 と同じ流儀）。

| 何 | 聞き方 | 防ぐもの |
|---|---|---|
| **visibility** | `public`/`private`。**既定は必ず private**（安全側） | §13 の実害そのもの。private のプロジェクトの構造が公開ホストから読める状態を検知できるかどうかが、この1語の宣言にかかっている。**最優先で聞く** |
| **externals** | id・baseUrl・`public: y/n`・表示名・説明をループで聞く | 配信先の情報が古い/名前だけで正体が分からない（NEXT.md項目4の実害）。`baseUrl` が空なら追加しない（§12.1） |
| **relations（references）** | 「他ファイルのパスをバッククォート等で直接名指ししている文書はありますか」。既定値に §22.7 で使った索引文書を出す（サンプルリポジトリでは CLAUDE.md が索引と参照の両方を兼ねていた） | §26 の実害（md リンク・import・CI の MAP だけでは線が足りない）。**同じ問いを新しい対象にもする**。パターンはサンプルリポジトリの `references` 規則と同一の汎用正規表現（バッククォート内の `/` を含むパス片だけを拾う） |
| **relations（publishes）** | CI ワークフロー等のパスを聞き、`src|dest` 形式（`^\s*(パス)\|(パス)\s*$`）の行を実際に走査して件数を見せ、どの externals へ割り当てるか聞く | 配信マップからの線が無いこと。⚠ **汎用の限界を隠さない**——この検出は指定ファイル内の該当行を**全部同じ配信先**として扱う。サンプルリポジトリの `sync.yml` のように複数配信先（`MAP_A`/`MAP_B`）が同じ書式で混在するファイルでは正しく分けられないので、**そのことを毎回警告として表示する**（手で複数規則に分けるよう促す。「できないなら手で書く必要があると明示する」という指示への回答） |
| **hrefs** | externals が1つ以上あるときだけ聞く。match glob・どの externals か・`baseUrl` の後ろに続く URL のパス部分 | 実体を開けない（§12）。§12.1「間違った href を作るくらいなら作らない方がよい」を守る——URL 空なら足さない |
| **sourceRoot** | 1問。空なら省略 | ローカルで実体を開くための基点（§12.2）が無い |

書いた rules は SUMMARY_DEFAULTS にも反映する（既存の並びは崩さず、足りない分だけ追記）:
`relations` に登場した rel（`references`/`publishes`）は `summaries[0].rels` へ、
`externals` が1つでもあれば `includeExternals: true` と `externalsLayer: <一番上の層>` を足す
（サンプルリポジトリの `overview_auto` が既にこの形——対話で新規に始めても最初の1回で同じ形に届く）。

**実測（合成 fixture、`verification/bootstrap.test.mjs`）**: `visibility: public` + `externals.cdn`
（`baseUrl`/`public: true`/`name`/`description`）+ `relations`（CI ファイルの `site|mysite` 行から
`publishes` 規則を自動生成）+ `hrefs`（1件）を対話で作り、そのまま `extract.mjs` へ通したところ
`project.visibility === 'public'`・`project.publicOrigins` に baseUrl のオリジンが入る・
`publishes` の辺が実際に張られる・`href` が該当ノードへ実際に付く、の4点を全て確認した
（rules を書いて終わりにしない——§22.9 と地続き）。

### 22.9 VERIFY — 書いた rules を対話の最後で実際に抽出する（NEXT.md 項目7・穴3）— 2026-09-20

これまでの対話は rules を書いて終わっていた。§30 で抽出器が「箱の重み」「重なり」「孤立」を
意味の警告として出すようになったので、**S4（書き込み）の直後に実際に `extract.mjs` を走らせ、
その stderr サマリ（§27 coverage・nodes/edges 内訳・unresolved・§30 の scope semantics）を
その場で見せる**。次に extract を手で叩くまで待たせない。

一時ディレクトリ（`os.tmpdir()`）に使い捨てで出力し、成功しても失敗してもプロジェクトの中に
生成物を残さない。抽出そのものは「警告は出すが止めない」方針（§30）なので、ここでの失敗は
rules が本当に壊れているときだけ——そのときは stderr の頭を見せる。

**やるかどうかは判断してよい、とされていた項目**（NEXT.md 項目7・穴3）。実装した理由:
§22.7.1 の宣言順の警告は「起きた瞬間」にしか出ない対話メッセージだが、§30 の意味検査は
書き終えた rules に対して独立にもう一度確認できる——実測で、宣言順を間違えた合成 fixture
に対して §30 が「scope 'sub' has only 0 file(s)」「'sub''s include is fully covered by 'all'」を
**別の言い方で二重に**検知することを確認した（`verification/bootstrap.test.mjs` の §22.7.1 の
テストが実測）。対話の最後に一度見せるコストは小さく、二重の安全網としての価値が実測で
確認できたので実装した。

### 22.3 守る不変条件

- **対話が見せる第1階層と、extract が実際に出す第1階層は一致する。** 除外（`rules.exclude` と
  `.gitignore`）も glob 一致も `bin/lib/glob.mjs` で共有する。別実装にすると「スコープにしますか」と
  聞いたフォルダを extract が 1 件も出さない、という食い違いになる
  （最初の実装は `.gitignore` を読んでおらず、追跡外の `scratchpad/` を候補に出した）
- スコープには必ず `roles` の `layer:<L>` タグが伴う。`summaries[].layerBy` が `tag:layer:` を読むので、
  これが無いと**箱は出るが層が出ない**図になる
- 既定は「第1階層のフォルダは採る・直下の単体ファイルは採らない」。
  ⚠ 最初は「3 ファイル未満は採らない」にしていたが誤りだった — `docs/`（2 件）のような
  **構造としては一人前の第1階層**が `--yes` で黙って落ちた。小さいのは「まだ育っていない」だけ
- 決定的（同じ木なら 2 回ともバイト同一。並びは規模→id で、ディレクトリの列挙順に依存させない）
- §22.7 INDEX は**新規ブートストラップのときだけ**動く（更新モードでは、末尾への追記が
  既存の親スコープより後ろに来て子が親へ吸われる事故になりうるため。§22.7 参照）
- §22.8 GLOBALS は **visibility 以外、空なら rules に何も足さない**（既存の rules に無用な
  空配列/空オブジェクトを増やさない）。visibility だけは常に書く（安全側の既定を対話が保証する）

### 22.4 検査（`verification/bootstrap.test.mjs`・43 件）

プリセットが宣言になる／`.gitignore` の分を候補に出さない／**候補と extract の第1階層が一致**／
出した rules がそのまま extract を通って層と帯のある図になる／更新は差分だけ・id は動かない／
何も増えなければ書かない／決定的／**質問に答える経路を実際に通す**／
§22.5 推測を外したら名指しする・既定を出さず番号で選ばせる／
§22.6 分割した子が親より先に宣言される・**抽出が実際に子スコープへ振り分ける**・子が 1 つなら聞かない／
§22.7 索引文書から拾った候補に根拠（名前・出典行・断片）が付く・複数フォルダにまたがるスコープが
作れる・宣言順のおかげでフォルダ確認が二重に聞かない・**抽出が実際に両方のフォルダを1つの
スコープへ振り分ける**／§22.7.1 入れ子なのに宣言順が逆だと警告する・§22.9（VERIFY）が
同じ事故を意味検査側からも検知する／§22.8 visibility/externals/relations(references・
publishes)/hrefs が対話から書け、**そのまま extract を通って公開範囲判定・配信の辺・href に
実際に反映される**／§22.9 書いた直後に実際に抽出が走り、その stderr サマリが対話ログに出る。

⚠ 最後から3つ目（実際に答える経路）が要る理由: `--yes` は既定を採るだけで**質問に答える経路を
1 行も通らない**。`rl.question` を素で使っていたときは、パイプで流した 2 問目以降を取りこぼして
無限に待っていたのに、`--yes` の検査だけが緑だった（非 TTY の readline は行を一気に吐くので、
次の質問を登録するまでの間に流れた行が聞き手なしで捨てられる。`rl[Symbol.asyncIterator]()` は
キューに溜めるので落ちない）。§22.7/§22.8 の新しい質問も、この経路（実際にパイプで答えを流す
テスト）で確認済み——`--yes` だけを通して終わらせていない。

---

## §23 図の読みやすさの規則 — 2026-09-20

「手描きの図より読みにくい」という指摘を、**測れる性質**に落として固定した規則。
どれも `verification/verify.mjs` の g19 が実データで見張る。

### 23.1 段の帯は**幅を揃える**（高さは中身で変える）

中身の数でそのまま幅が変わると、同じ「段」なのに大きさの違う板が並び、**板の大小が何かを
意味しているように読める**（実測: GOVERNANCE 238 / DEVELOPMENT 698 / PUBLISH 518）。
`groupRect` が `kind:"platform"` のとき、**積む向きと直交する軸だけ**を全板の和に揃える
（縦積みなら幅、横並びなら高さ）。3 レンダラが同じ関数を通るので 2D・2.5D・3D で自動的に一致する。
明示矩形（x/y/w/h を人が書いた板）は人の意図なので触らない。

### 23.1b 3D は段を**真上に積む**

2D / 2.5D は帯を地面の上でずらして層を見せているが、3D は**標高が本物の第 3 軸**なので
ずらす必要が無く、ずらすと階段状になって「同じ場所の別の層」に見えない。
webgl は `layerBandOffset()` を引いた**表示専用の写し**（`renderer.viewModel`）を描く。
検査は `r.model`（編集側の真実）ではなく `r.viewModel`（実際に描いた座標）を見ること。

**接地枠は「一番下の段の標高」に置く。** iso / webgl とも `Math.min(...elevations, 0)` と
書いていて、標高が全部正のとき 0 に貼り付き、**最下段よりさらに下に枠だけ浮いて**いた。

### 23.2 双方向は 1 本に束ね、両端に矢印

A→B と B→A を別々に描くと、**復路が往路を避けて回り込み**弧になる（実測: Notes ↔ App A）。
「互いに参照し合っている」は 1 本で言い切れる。`liftEdges` が対を検出し、
残すのは id 辞書順で先の向き（決定的）、ラベルは `links ×4/6`、`arrowStart`/`arrowEnd` の両方を付ける。

### 23.4 コネクタ

| 規則 | 理由 |
|---|---|
| **層をまたぐ線にポートを固定しない** | TB では out=下・in=上 と決め打ちなので、上の段へ向かう線が「下から出て上へ入る」ことになり大きく回り込む（実測 ×2.2 → ポートをやめて ×1.3） |
| **箱の貫通は実質禁止**（`BOX_HIT_COST`） | 線どうしの交差は読めるが、箱を突き抜けるのは読めない |
| 迂回は直線距離の **1.7 倍**まで | それを超えるのは配置かポートの問題。しきい値を緩めて通すのではなく、原因を直す |

⚠ `pathHitCount` が数えるのは**箱の貫通**であって線どうしの交差ではない。
2026-09-20 に「交差を無限に嫌うから回り道する」と考えて有限コストにしたが取り違えで、
安くなったのは箱の貫通の方で、実際に線が箱を突き抜けた。**差し戻した。**

### 23.5 自動生成の図に色は使わない

色は図で一番強い視覚信号なので、機械が意味を判定できないものに使ってはいけない。
以前 `style.accent` を**手で 1 本だけ**付けていて、**一番目立つ線が一番情報量ゼロ**だった。
自動/手描きの区別は既に**線の太さ**が担っている（§18）。
手描きの図では作者が強調に使ってよい（何を強調するか決めたのが人だから）。

### 23.6 同じ立場のものは同じ型で描く

配信先 3 つのうち 1 つだけ `type:"pictogram"` になっていた。pictogram は箱の輪郭を持たないので
**線を留める辺が無く**、刺さる線がアイコンの上を素通りした。兄弟は同じ型で描く。

### 23.7 全体像は機械抽出だけで構成する

`overview_auto` に手描きの線を置かない。以前あった 2 本はどちらも恣意的だった:
`drives (/diagram skill)` は `.claude/skills` の 8 個から 1 個だけを選んで引いた線、
`syncs (sync.yml)` は自動の `publishes` 線が本数つきで同じことを言っていた。
意味の線を足したくなったら、まず rules（`scopes` / `relations`）で materialize できないか考える。

### 23.8 まだ出来ていないこと

**同じ行き先へ集まる線の幹線集約**（`host_private` へ 6 本が別々に刺さる）。
ルータは 1 本ずつ独立に経路を決めるので、束ねるには全エッジを見る層が要る。
23.4 のポート修正で最悪の迂回は ×2.2 → ×1.3 に下がったが、**集約そのものは未実装**。

---

## §23.3 幹線集約（fan-in trunk）— 2026-09-20 実装

同じ行き先へ 3 本以上集まると、ルータは 1 本ずつ独立に経路を決めるので**別々の方向から刺さる**
（実測: `host_private` へ 5 本がバラバラに入っていた）。行き先の手前に**共通のレーン**を 1 本引き、
各線をそこへ降ろしてからレーン上を走らせる。レーンの区間は全部の線で重なるので、
描画上は 1 本の幹に見える（新しい描画要素は要らない）。

```
  Diagram Engine ─┐
  Learning ───────┼──────┐        ← 共通レーン（ここが幹に見える）
  Model B ──────┘      └──→ host_private
```

### 決め方

1. **入る側**は送り手の重心がある側（回り込ませない）
2. **レーンの距離**は `[46, 84, 122, 160, 200]` を近い順に試す。
   ⚠ 固定距離では置けない — 既定の 46px のレーンが隣の箱を横切っており、そこで諦めて
   **束ねられていなかった**。距離で駄目なら側を変え、全部塞がっていたときだけ束ねない
3. レーンも、レーンから箱へ入る枝も、**箱を突き抜けてはいけない**（§23.4）
4. **線ごとに採否を決め、採用が 3 本に満たないなら幹線を作らない**
   ⚠ 全部まとめて通すと、行き先のすぐ隣にいる送り手まで一度レーンまで降りて戻る
   （実測: `app_a → host_private` が x1.1 → **x2.9**、`site → host_private` が x1.2 → **x2.7**）。
   逆に 1〜2 本しか乗らなければ「幹」にならず、ただ遠回りした線が増えるだけ。
   採用条件は「幹線経由が直接引くより 1.6 倍を超えて長くならない」こと

**結果（実データ）**: 遠い 3 本（Tool A / Tool B / Model B）が 1 本の幹にまとまり、
同じ段の隣人 2 本（App A / Site）はそのまま素直に刺さる。最悪の迂回は x1.6 のまま。

検査は `verify.mjs` g19 — 最後の 2 点（合流点 → 箱への枝）が完全に一致する線が 3 本以上あること。
`window.DiagramLayout.computeTrunks` で幹線の設計そのものも見られる。

---

## §12.5 バイナリと巨大ファイル — 開く前に止める / 必要な分だけ取る — 2026-09-20

`props.ext` と `props.size` は抽出時からグラフに入っている。**どちらも見ていなかった。**

### 実測（2026-09-20・直す前）

| | |
|---|---|
| 6.3 MiB の `.lz4` を開く | 6.6 MB を全部ダウンロード → UTF-8 で復号 → **200 KB 分の文字化け**（`\u0000` 混じり）を `<pre>` に表示。警告なし |
| 表示上限（200 KB）を超えるファイル | サンプルリポジトリに **17 件**。全部を落としてから切っていた |

### 規則

1. **バイナリは取りに行かない。** `openKindOfPath` が `OPEN_BINARY_EXTS`（`.lz4 .zip .bin .wasm
   .woff .pdf .mp4 …`）を `kind:"binary"` にする。モーダルは「これはバイナリです（パス・サイズ）」と
   **ダウンロードリンク**だけを出す。テキストとして出しても意味のある中身にならないものを、
   意味があるかのように見せない。
2. **テキストは表示する分だけ取る。** `Range: bytes=0-204800` で要求する。
   - `206` → その分だけ届く。**ただし 206 という事実だけでは「切り詰めた」ことにならない**（後述の
     2026-09-21 追記）。実際に切り詰めたかは `Content-Range` の総バイト数と受信バイト数を比べて判定する。
   - `200`（Range 非対応のサーバ）→ 従来どおり全部読んでから切る
   - `416`（ファイルが Range より小さい）→ Range 無しで取り直す
3. **大きさを先に言う。** 注記に「全体 N バイトのうち先頭 M バイトのみ表示」と実数で出す
   （`Content-Range` から。無ければ `props.size` を使う。`size` も無い古いグラフでは何も足さない）。

⚠ 2 は**バイト境界で切る**ので、末尾のマルチバイト文字が 1 つ壊れることがある（U+FFFD）。
先頭 200 KB を「読む」用途なので許容し、全文が要るときはローカル（`?root=`）で開く。
.md はこの壊れた末尾行を `renderMarkdown` が丸ごと落とす（§35.6）——ただしそれが効くのは
下の 2026-09-21 追記の判定が正しく `truncated: true` を渡したときに限る。

### 2026-09-21 追記: `res.status === 206` は「切り詰めた」の意味ではなかった（実測・§35 の md プレビューで初めて実害が出た）

**バグ1**: `const partial = res.status === 206;` だけで注記を出していた。Range に応えるサーバ
（静的ホスティングを含む）は、要求した Range がファイル全体を覆っていても 206 を
返す。実測: 18,429 バイトの `NOTES.md`（表示上限 204,800 バイトより小さい）を開いても
「先頭 204800 バイトのみ表示」という**嘘の注記**が出ていた——毎回、あらゆるテキストを開くたびに。

**バグ2（実害が大きい方）**: 切り詰めたかどうかの判定に `text.length > OPEN_TEXT_MAX` を使って
いた。`text.length` は**文字数**、`OPEN_TEXT_MAX` は**バイト数**。日本語中心の md は 1 文字が
3 バイトなので、実際にバイト境界で切れていても `text.length` は `OPEN_TEXT_MAX` を超えず、
`truncated` が `false` のまま `renderMarkdown` へ渡っていた——§35.6 の「末尾の壊れた行を落とす」が
発火せず、**末尾の文字化け（U+FFFD）がそのまま画面に出ていた**（実測:
`docs/reference/system_development/Universal_System_Development_Framework.md`、404 KB、
末尾が `…MSM（状態遷移図）の時間�` のように表示された）。

**直し方**: 一次情報を `Content-Range`（`bytes <start>-<end>/<total>`）の総バイト数にした。
206 が返っても `end - start + 1 === total` なら「切れていない」。Range 非対応で 200 が全文を
返した場合の保険として、そのときだけ `text.length > OPEN_TEXT_MAX` のフォールバック判定を残す
（バイト/文字のズレはあるが、Range 非対応サーバ向けの最後の砦としては許容する）。

検査は `verify.mjs` g14a 系に実データで追加（§35 参照）: ① 表示上限より小さい md を開いても
注記が出ないこと、② 200KB 超の日本語 md を開いたとき `.de-md-truncated` が出て本文に
U+FFFD が含まれないこと。どちらも修正前は実際に落ちることを確認済み。

### 開き先の形を作る場所は 1 つ

`openTargetOf` の `mk()` だけ。⚠ 以前は `sourceRoot + path` の枝が同じ形をその場で組み立てており、
`props.size` を足したとき**片方にしか入らなかった**（「全体は N KiB」がローカル経路でだけ出ない、
という形で表に出た）。枝を `mk(source, raw, label, from)` へ寄せて 1 か所にした。

### 検査

`verify.mjs` g14b（2 件・実データ）— バイナリは**ネットワークに 1 本も出ていない**こと（`.lz4` への
リクエストが無いことを実測）／大きいテキストが **206** で返り、注記が `Content-Range` 由来の
実数で「全体…のうち先頭…のみ表示」を言うこと（2026-09-21: 固定文言ではなく実数であることを見る
形に直した——理由は上の「2026-09-21 追記」参照）。

⚠ 検証サーバも **Range に応えるようにした**。静的ホスティングは 206 を返すのに、
検証サーバが 200 しか返さないと「先頭だけ取る」経路が一度も通らない
（python の `http.server` は Range を無視するので、手元の実測でもそこは通っていなかった）。

---

## §24 右ペインは「読む」が既定

このツールは**システムを可視化して人と AI が話すためのもの**なので、右ペインの既定は
「選んだ箱が何か分かる」であって「編集できる」ではない。

### なぜ変えたか（実測 2026-09-20・サンプルリポジトリの `~scope/notes` を選択し全セクションを開いた状態）

| | 実測 |
|---|---|
| 読むための行 | **7**（種類・階層・種別・公開範囲・説明・実体・関係） |
| 編集のための欄 | **23** |
| うち二重 | **5 組** — `type` `provenance` `status` `description` `name/label` が「基本」と「台帳エンティティ」の両方にあった |
| 使われていない欄 | `priority` / `rationale` / `verification` / `refPath` が **907 ノード中 0 件**、`status` は 4 件 |
| 触れない欄 | `w` `h` `accent` `shape3d` `port` — **既定でロックが ON なので編集できない** |

さらに悪いことに、**生成ビューでは図ローカルの編集は保存時に捨てられる**
（`__derived` は `stripDerived` で消える）。つまり出ていた欄の一部は**押しても効かない**。

### 規則

1. **既定は読み取り。** 出すのは §8 の要約・`関係`・`エンティティ・トレース` だけ。
2. 編集欄は `canEditContent`（= `editable && !locked && !isGenerated`）が真のときだけ出す。
   **`canEditGeometry` とは別の判定**にする — 箱を掴めるのは flat だけだが、ラベルや説明を
   直すのは 2.5D を見ながらでも成立する。流用すると「2.5D の間だけ説明が編集できない」という
   説明のつかない状態になる（実際それで検査が 1 件落ちた）。
3. 読み取りのときは**なぜ編集できないかを 1 行書く**。生成ビューなら「ここでの編集は保存されない・
   直すなら rules / overlay」、手描きなら「L キーか錠で解除」。
4. **同じ意味の欄を 2 つ出さない。** 台帳（`graph.nodes`）に裏打ちされたノードでは、
   図ローカルの props セクションごと出さず、`type` も台帳側だけにする。
   `label` は台帳の `name（名称）` と名前が違い、この図だけの言い換えとして意味があるので残す。
5. **実績ゼロの欄は書く口を閉じる。** スキーマからは消さない（既存データは読める）。

実測の効果: 右ペインの要素が **30 行 → 5 行**、高さ 469px → 434px。

### 検査

`verify.mjs` g20（4 件・実データ + `examples/sample_structure.json`）。
⚠ **二重は「台帳に裏打ちされた手描きノード」でしか起きない。** 最初は `Foundry`（台帳なし）で
測っていて、直す前でも通ってしまい検査になっていなかった。`sample_structure.json` は
`entityId` 付き 13 ノードを持つので、そこで測る。実際これに替えた直後、残っていた
`type` の二重を検査が捕まえた。

⚠ この変更で既存の検査が 3 件落ちた。**どれも「既定状態で編集できる」という誤った前提の上で
通っていた**ので、前提の側を直した（編集を試す検査は先に `setLocked(false)` する／
ロック中の検査は「要約は読める・編集欄は出ない」を確かめる形へ書き換える）。

## §25 MODEL は3セクション — フォルダの木 / SCOPES / EXTERNAL

`graph.nodes` を `parent` 連鎖で木にするだけでは、木に混ざるべきでない2種類のノードが
ルート `.`（サンプルリポジトリ）の兄弟として並んでしまう。

### なぜ混ざっていたか（実測 2026-09-20・graph.json、908 ノード）

`parent` を持たないノードは 15 件あり、その内訳:

| 種類 | 件数 | 実体 |
|---|---|---|
| フォルダの木の真のルート | 1 | `.`（リポジトリ直下） |
| `~scope/*` | 11 | 人が宣言した区分け（§1・フォルダ階層と別軸。`type: 'scope'`） |
| `~ext/*` | 3 | そもそもリポジトリの中身ではない配信先（`type: 'external'`） |

旧実装（`rootEntities()` が返す「`parent` 無し全部」をそのまま 1 本の木として描く）は、
この 3 種を区別せず並べていた。ユーザーの言葉を借りれば「サンプルリポジトリと並列にたくさん
フォルダがあるのは何故？サンプルリポジトリがルートディレクトリでは？」——正しい疑問で、答えは
「木として描いてはいけないものが混ざっていた」。

### 規則

1. **MODEL を3セクションに分ける**: フォルダの木（ルートは `.` ひとつ）・SCOPES・EXTERNAL。
2. **判定軸は `type`**（`'scope'` / `'external'`）であって、`~scope/` `~ext/` という
   id 接頭辞ではない。接頭辞は抽出器（`bin/rules/project.json`）の命名規則にすぎず、
   他プロジェクトが同じ接頭辞を使う保証はない。`type` は抽出器がノードへ必ず立てる
   意味的な属性なので、こちらを見るほうが可搬（実データで `props.role==='scope'` も
   確認したが、`external` 側には `role` が無く軸として使えないため不採用）。
3. **EXTERNAL も折りたたみ可能な木として描く**（`~ext/host_private` の配下に
   `review/app_a` 等のサブページが実在する＝子を持つ実例がある。SCOPES は現状フラットだが、
   同じ `entityRow`/`childEntities` を再利用しているので子ができても自然に木になる）。
4. **検索はセクションを跨いで効く。** 実装は `project.entities` 全体をフラット検索して
   1本の一覧に出す（3セクションへ振り分けて出すことも試したが、見出しが何度も挟まり
   ヒット数が少ないときに読みにくかった。フラットのほうが読みやすいと判断した）。
5. 件数が0のセクションは見出しごと隠す（§24 同様「出さない」を優先する）。

### 検査

`verify.mjs` g21（3件・graph.json 実データ）。フォルダの木に `~scope/` `~ext/`
が1件も漏れていないこと・SCOPES/EXTERNAL がそれぞれ自分の種類だけを持つこと（実測件数
scope=11・external=13 で固定チェック）・EXTERNAL の折りたたみ（`~ext/host_private` →
`review/app_a` 等が隠れて戻る）・検索がセクションを跨ぐこと（`skills` で `~scope/skills`
がヒットする）を確認する。
⚠ 修正前にこの検査を実際に走らせて落ちることを確認済み（`.de-subhead` が存在せず
`getComputedStyle(null)` で例外落ちする形で失敗した）。

## §26 rules.relations の複数マッチ・未解決の扱い・キャプションの根拠表示 — 2026-09-20

`overview_auto` の線が `imports`/`links`/`publishes` の3種類だけで、INDEX.md がバッククォートで
名指ししているパスが1本も線にならず、14箱中4箱が孤立していた
（NEXT.md 項目3）。3つ直した。

### 1. `applyRelationRules` は1行から複数マッチを拾える（従来は拾えなかった）

`rule.pattern` は行単位の正規表現だが、旧実装は `line.match(re)` を使っていた。`String.prototype.match`
は `g` フラグ付きだとフルマッチの配列を返し、**キャプチャグループを捨てる**仕様なので、`from`/`to` が
`$1`/`$2` テンプレートを使う規則では、1行に複数の一致があっても実質1つしか拾えなかった
（フラグ無しなら`.match`はそもそも1回しか一致しない）。
実測: INDEX.md には1行に複数のバッククォートパスがある行が実在する（例: 「スキル
（`.claude/skills/`）およびブートストラップ（`docs/bootstraps/`）」）。
`matchesForLine()`（`line.matchAll(new RegExp(re.source, 'g'))`）に切り替え、1行から複数の一致を
キャプチャグループごと拾えるようにした。既存の `pattern: "^...$"` 系の規則（sync.yml の MAP 行）
は1行に高々1致なので挙動は不変（`extract.test.mjs` の既存 fixture が確認）。

### 2. `resolveTemplateValue` は解決できない参照を捨てる（従来は捨てずに外部ノードを合成していた）

§4 の一般則「解決できない参照は捨てる（warning をログ）」は `links`/`imports` だけの話で、
`rules.relations` 経由のカスタム rel は**常に**外部ノード `~ext/other/<文字列>` を合成しており、
実在しないパスを指す行でも箱ができてしまっていた（例: バッククォートの中身が実在パスでも
`prefix:name` でもない場合）。`resolveTemplateValue` は解決できないとき `null` を返すよう変更し、
`applyRelationRules` は `from`/`to` のどちらかが `null` ならエッジを作らず
`counters.unresolvedRelations[rel]` を数える（stderr に `unresolved relations: N (rel=n, …)` として出る）。
`rules.relations[*].to` が常に `prefix:name`（コロン付き）の規則（既存の `publishes` 3件）は
このフォールバック分岐に到達しないため挙動は不変。

### 3. rules.relations に `description`（任意）— キャプションが「その図の rel だけ」を動的に書く

`summaries[*]` のキャプションは、以前は「線 N 本」としか言わず、何を根拠にした線かが読めなかった。
`buildSummaryViews` は各図で実際に束ねられた（lift された）エッジの `rel` を集め（0本の rel は書かない）、
rel ごとの説明文と組み合わせて一文を追加する:
- `links`/`imports`/`contains` の説明は抽出器の組み込み（`REL_BUILTIN_DESCRIPTION`、`rules.lang` で ja/en）。
  抽出器が可搬なコードなので、抽出器自身の挙動の説明は抽出器が持つ。
- それ以外（`publishes`/`references` 等）は `rules.relations[*].description`（1文字列。同じ rel 名を
  複数の規則が使うときは最初に description を書いた規則が勝つ）。rules 側の説明はリポジトリ固有の
  意味（何のファイルの何を拾っているか）を持つので rules に置く。

出力例（`overview_auto`、2026-09-20 実測）:
> 線は抽出したものだけ: links=Markdown の相対リンク・画像記法 / publishes=sync.yml の MAP 行
> （src|dest） / references=INDEX.md がバッククォートで名指ししたパス。表や散文で言及しているだけの
> 関係は線にならない。

### references 規則の例

`{ "rel": "references", "match": "README.md", "pattern": "`(?!/)([A-Za-z0-9_.*<>-]+/[A-Za-z0-9_./*<>-]*)`",
"flags": "g", "from": "README.md", "to": "$1" }`。パターンは「`/` を含み・先頭が `/` でなく・空白/コロン/
バックスラッシュを含まない」バッククォート片だけを拾う条件で、URL・シェルコマンド・公開ホスト側 URL
（先頭 `/`）・Markdown エスケープの「または」（`a\|b` のような `\|`）を意図的に拾わない。
実在パスに解決できなかったもの（placeholder `<project>`・グロブ・外部リポジトリ名など）は §4 の一般則どおり捨てる。
スキル名（スラッシュコマンド）→サブシステムの線は、機械的なパス解決ができないため**意図的に足していない**。
読み手にはキャプションの「表や散文で言及しているだけの関係は線にならない」で伝える。

### 検査

`extract.test.mjs`: キャプションの検査は「rel の根拠を動的に列挙する」文を含む形（`relSources`）。
可搬性は、rules 無しなら英語で根拠なしの文になる等の既存検査が確認する。
`verify.mjs` は実データに対して §23 の可読性検査を再チェックし、線を足しても幹線集約・箱の貫通判定が壊れないことを測る。

### 線を足したときに表に出る既存の見落とし（原則）

線を足すと、既存の抽出器・ルータの見落としが表に出ることがある。**しきい値を緩めず**、原因の側を直す。
- `resolveTemplateValue` は `nodesById` を確認し、`rules.exclude` で除外されたパスを指す参照を dangling edge にしない（`links`/`imports` と同じ確認を一律に効かせる）。
- `freeLabelPoint` は、両端の箱の隙間がラベル幅より狭いとき、線に垂直な方向へ段階的にオフセットして置き場所を探す。
- `edgePolyline` の単独リフト線は、ポート未指定の端点について両端の 4 辺の組み合わせ（最大 16 通り）を `routeAvoiding` に渡し、貫通数を含む既存のスコア関数で最良を選ぶ（`BOX_HIT_COST` 自体は変えない）。ポート指定済みの端点は候補を変えない。
- 回帰検査は固定 fixture（実測座標をそのまま使う）で、貫通 0 を pure Node で確認する。実データの増減に依存しない。

## §27 VIEWS の整理 — 手描き要約図の廃止・配信図の描き直し — 2026-09-20
手描きの要約図のうち、graph から再現できるものは自動生成（§16）へ置き換えて廃止し、
**graph からは作れない規則**（例: CI の配信ルール）を描く図だけを手描きで残す。

廃止してよいかは「**その図にしか無い情報が無いこと**」で確かめる。図ごとに、ノード数・線の数・
graph 裏打ち（`entityId` を持つノード数 / 全ノード数）を実測し、同等以上の情報が既存の自動図や
組み込みビューにあることを確認してから消す。陳腐化した id（存在しないフォルダ名を指すもの）は、
手描き図が腐る典型例として廃止の根拠になる。

配信図を描き直すときは、配信ワークフロー側の表（glob → 配信先）を正本とし、配信先の区分・
送り元・「この CI では同期していないもの」を note として図に明記する。ラベルにはワークフローの
変数名をそのまま使う。

VIEWS の最終構成は、既定（`dir`/`imports`/`nested`/`publishes`/`references`）・自動生成・手描きの 3 種（§29）。
枚数は他者のメモを鵜呑みにせず**都度数え直す**。

## §28 網羅性 — `project.coverage`（走査・表示・除外の件数）— 2026-09-20

NEXT.md 項目5-B。ユーザー指摘: 「MODEL は、リポジトリ内の全ファイルが載っていると考えて良いですか？」
答えは**否**で、それ自体が図のどこにも出ていなかった。「これで全部だ」と誤解する危険があった。

### 28.1 動機

「MODEL にはリポジトリ内の全ファイルが載っているか」という問いに、図が答えていなかった。
答えは**否**（除外規則に当たったものは載らない）で、それ自体を件数で言う。数える母数は、
抽出器が**実際に走査したファイル**（ディスク上にあるもの。git の管理範囲とは別物）にする。
git 管理下にないローカルのみのファイルも走査対象に入り、除外の内訳として数えられる。
git という別ツールの管理範囲に合わせて数字を作為的に揃えない。`filesShown` は事前の独立計測と一致させて確かめる。

### 28.2 スキーマ（`project.coverage`）

```jsonc
"project": {
  "coverage": {
    "filesScanned": 1753,       // 抽出器が walk した全ファイル数（表示+除外。ディレクトリは含まない）
    "filesShown": 719,          // graph.nodes になった数
    "filesExcluded": 1034,      // rules.exclude または .gitignore に当たった数
    "excludedByRule": [         // 除外の内訳。件数の多い順（同数は pattern の localeCompare 順）
      { "pattern": "docs/learning/**/pages/**", "count": 337 },
      { "pattern": "*.jpg", "count": 183 }
      // …
    ]
  }
}
```

- **常に出す**（`rules` 側の opt-in ではない）。既存の `sourceRoot`/`visibility`/`hrefs` 等は
  「rules に書かなければ既存出力とバイト同一」という opt-in 設計だが、`coverage` は
  「走査は必ず起きている」という抽出器の本質的な振る舞いの報告なので、フラグで隠さない。
- **個々の除外ファイル名は持たない**（件数とパターン名だけ）。§13 と同じ理由——
  private リポジトリの構造そのものを漏らさないため。リポジトリ側の配信ゲート
  は `props.preview` の有無と `project.visibility` しか見ないので、`coverage` の存在自体は
  ゲートに触れない（`verification/public_sync_guard.test.mjs` で確認済み・全件 pass）。
  ディレクトリごと除外されたときは配下の全ファイルが「そのディレクトリを当てたパターン」へ
  一括計上される（`countFilesRecursive`。ファイル名は数えるだけで一切保持しない）。
  そのため拡張子ごとの内訳（例: png が何件か）までは出ない場合がある——ディレクトリ単位の
  除外規則（`**/backgrounds/**` 等）が先に当たると、配下の個々のファイルの拡張子は見ずに
  済ませるため。これは意図的なトレードオフ（規則名だけを数えるという仕様と両立しない）。

### 28.3 実装

`bin/lib/glob.mjs` に `matchExcludePattern()`（`isExcluded()` と同じ「最後に当たったものが勝つ」
規則だが、**当たったパターン文字列**を返す）を追加。`isExcluded()` 自体は変えていない
（既存の呼び出し元 `bin/bootstrap.mjs` の返り値の型を変えないため）。
`bin/extract.mjs` の `walk()` にカウンタを渡し、除外に当たった時点で `countFilesRecursive()`
（ノードは作らずファイル数だけ数える）で配下を数え、パターンごとに加算する。

### 28.4 表示（MODEL 見出し・§25 の直下）

`src/editor.js` の `buildSidebar()` / `renderModelCoverage()`。MODEL の `<h3>` 直下に
「追跡 N 件中 M 件を表示（除外 K 件）」の一行（`.de-model-coverage`）を出し、
hover（`title` 属性）で規則ごとの内訳（`パターン → 件数`）が読める。
`project.coverage` が無い（古いグラフ・rules 未設定）ときは何も表示しない
（この機能が無かった頃と見た目が変わらない）。

### 28.5 コンソール出力

`extract.mjs` の実行時サマリに `coverage: <shown>/<scanned> files shown (excluded <N>) — by rule: …`
を追加（上位5規則まで・残りは「他 M 件」とまとめる。全件は JSON の `excludedByRule` にある）。

### 検査

`verification/extract.test.mjs`（coverage: 5件・fixture 実データ）— `filesShown+filesExcluded===filesScanned`・
既知の2つの除外（`rules.exclude` 由来1件＋`.gitignore` 由来1件）が正しく数えられる・
`excludedByRule` の各要素が `{pattern,count}` だけで個別ファイル情報を持たない・
決定的な並び順・コンソールにも同じ内訳が出る。
`verification/verify.mjs` g22b（3件・graph.json 実データ）— MODEL の表示文字列が
`project.coverage` の実数と一致・hover の内訳が読める・`excludedByRule` にファイル名が漏れていない
ことをブラウザ側でも確認。`verification/public_sync_guard.test.mjs`（既存11件）は無改修で
全件 pass のまま（`coverage` の追加がゲートに触れないことの確認）。
修正前（`project.coverage` 追加前の `extract.mjs`）でこれらの検査が実際に落ちる
（`coverage` キーが無い・コンソールに `coverage:` 行が無い）ことを実測で確認済み。

## §29 VIEWS の因果 — 既定 / 自動生成 / 手描きの3分類をキャプションと Help に書く — 2026-09-20

NEXT.md 項目5-C。§27 で7枚→8枚に整理した後も、**どの図が何のためにあり、どこから来たか**が
読み手に伝わっていなかった（VIEWS ツリーに並ぶだけで、既定/自動/手描きの区別がつかない）。

### 29.1 3分類（他プロジェクトでも成り立つ一般則）

| 分類 | 作られ方 | 再抽出での扱い |
|---|---|---|
| **既定ビュー** | `bin/extract.mjs` の `buildViews()` が `graph.edges` から必ず作る（`dir`/`imports`/`nested` は固定、それ以外は `rules.relations` が宣言した rel ごとに1枚） | 再抽出のたびに作り直される。overlay がこの図の id を明示的に上書きしない限り消えない |
| **自動生成** | `rules.summaries[]` の宣言（§16: 「どこから・何件・何を隠すか」）から `buildSummaryViews()` が作る | ファイルが増減しても再抽出のたびに追随する（`meta.generated: true`） |
| **手描き** | `overlay.json` 等の overlay に人が置く | 再抽出では消えないが**自動更新もされない**。グラフからは作れない規則（例: CI の配信ルール）を描くときに使う |

この分類は id 接頭辞やサンプルリポジトリ固有の図名を一切使わない一般則なので、他プロジェクトへ
`tools/tazuna/engine/` をコピーしても同じ説明文がそのまま成り立つ（§20 の可搬性要件）。

### 29.2 実装 — キャプション（§26 と同じ場所）

2026-09-20 実測: graph.json の8枚中、`meta.caption` を持っていたのは自動生成の2枚
（`overview_auto`/`outputs_auto`。§16.2 が元々書いていた）と手描きの `publish_flow` だけで、
**既定ビュー5枚（`dir`/`imports`/`nested`/`publishes`/`references`）はキャプションが1つも無かった**。
`§26` で「自動生成の図にはキャプションで線の根拠を書く」を入れた場所と同じ仕組み
（`baseView()` の `meta.caption`）を使い、既定ビューにも「これは抽出器が必ず作る・手描きではない」
という一文を追加した（`BUILTIN_VIEW_CAPTION`／`nested` だけ合成なので専用文言
`BUILTIN_NESTED_CAPTION`）。名前（`title`）は英語のまま、キャプション文は `rules.lang`
（既定 en）で読み手の言語に切り替わる — §20 の「名前は英語・説明は読み手の言語」を踏襲。

### 29.3 実装 — Help（1箇所にまとめて書く）

キャプションは図ごとの説明なので、**個々の図を開かないと読めない**。「7〜8枚全体がどう
繋がっているか」を1箇所で読めるようにするため、Help ▸ 使い方（`src/editor.js` の
`showManual()`）の「左パネル」節に §29.1 の3分類をそのまま追記した。既定ビューの名前
（Directory / Dependencies (imports) / Nested (drill-down) / Publish flow (publishes)）は
ツール本体が必ず作る汎用名なので、ここに書いても サンプルリポジトリ固有の焼き込みにはならない
（overlay.json のような**プロジェクト固有の固有名詞**は出していない）。

### 検査

`verification/verify.mjs` g22a/g22c（8件・graph.json 実データ）— 廃止2図が VIEWS に
無いこと・8枚ちょうどであること・`publish_flow` が3つの配信先名（`MAP_C`/`MAP_A`/
`MAP_B`）を実際に含むこと・**全ての図が空でないキャプションを持つ**こと・既定ビューは
「既定ビュー」、自動生成は「自動生成」を名乗り、手描きの `publish_flow` はどちらも名乗らない
（＝本当に3種類に分かれている）こと・Help に3分類の説明があり `outputs_detail` のような
廃止済みの サンプルリポジトリ固有名を含まないこと。
修正前（キャプション追加前の `extract.mjs`・Help 追記前の `editor.js`）でこれらの検査が
実際に落ちる（既定ビューの `caption` が空文字列・Help 本文に「既定ビュー」の語が無い）
ことを実測で確認済み。

## §30 スコープの「意味」検査（NEXT.md 項目6）— 2026-09-20
幾何と不変条件（幅・重なり・貫通・迂回・バイト安定・公開範囲）の検査だけでは、「この箱は意味があるか」を見られない。
スコープ（§17）の宣言について、抽出時に次の警告を出す。**警告は落とさない**（抽出を止めない。人が読んで直すかを決める）。
`rules.scopes` を宣言したときだけ動き（opt-in）、宣言しない rules の出力は変わらない。

### 30.1 箱の重み — `SCOPE_WEIGHT_MIN = 10`

1 スコープに割り当てられた**実ファイル数**（`.gitkeep` を除く。ディレクトリは数えない — 器の数は中身の量を表さない）が
閾値未満なら警告。閾値は、実際のスコープの重みを小さい順に並べたとき最初に大きく開く隙間の低い側に寄せる。
警告文にもコード内コメントにも「ディレクトリは数えない」旨を明記する（数える単位を混同しない）。
元々小さい箱は、箱の切り方の誤りではなく事実なので、警告を受け入れてよい。

### 30.2 include の重なり

あるスコープの include が実際に一致するパスの集合が、別スコープのそれに**完全に**含まれていたら警告（再発検知）。
⚠ 割り当て結果（宣言順で先勝ち）ではなく、**各スコープの include を独立に評価した一致集合**を比べる。
先勝ちの割り当て結果だけを見ると、後に宣言した側は常に 0 件になるだけで「重なっている」事実が消える。

### 30.3 孤立

`contains` 以外の線が 1 本も繋がっていないスコープ（§26 の孤立の定義をスコープ単位に一般化）を警告する。
直せる余地ではなく事実の報告であることが多い。

### 30.4 `externals` と配信先の突き合わせ

外部ノードの鮮度は `verification/externals_freshness.test.mjs`（§4）が見る。リポジトリ固有の書式に依存するため、
汎用の抽出器へは持ち込まず `verification/` の静的検査に置く。

### 30.5 サブシステム表との突き合わせ

索引文書のサブシステム表と `scopes[].id` の対応を、人が書いた宣言（`SUBSYSTEM_TO_SCOPE`）経由で双方向に検査する
（`verification/scope_subsystems.test.mjs`）。(a) 表にあるのに宣言に無い、(b) 宣言が指すスコープが無い、
(c) 宣言にあるのに表にもう無い（stale）。単純な名前一致は嘘になる（あるサブシステムは別の一部として独立スコープを持たない、
複数を 1 箱にまとめる、等が正しい状態でありうる）ため、対応を宣言させる。

### 30.6 置き場所の設計判断

- 30.1〜30.3（重み・重なり・孤立）は scopes 機能そのものの性質なので `bin/extract.mjs` に実装する。
- 30.4・30.5 は、そのリポジトリ固有の実データの読み方を埋め込むため `verification/` の固有テストにとどめる。
- `--strict` は追加しない。既存の `unresolved imports` 等も CI を落とさない。CI ゲートが要ると分かった時点で足す。

### 検査

`verification/extract.test.mjs` §30 — 合成 fixture で閾値の境界（9 件で警告・10 件で警告なし）・`.gitkeep` を数えないこと・
重なりの再発検知・孤立の陽性/陰性・健全な構成では警告行が出ないこと・scopes 未宣言の出力が変わらないこと。
`verification/scope_subsystems.test.mjs` — 合成データで 4 パターン（正常・宣言漏れ・宣言先スコープ消失・stale 宣言）を検知できること。
いずれも、実装前のコードで落ちることを確認してから通す。
`externals_freshness.test.mjs` 11件・`scope_subsystems.test.mjs` 9件（新規）。

## §31 §7.4 遅延ドリルダウンが「元のビューの algorithm」を引き継いでいたバグ — 2026-09-21

ユーザー報告: 「System overview から ある箱に入ると、グルーピングされた
ボックスからはみ出ていたり、ボックス同士がくっついていたりしてよくわからない」。

### 31.1 原因

`src/editor.js` の `createVirtualView()`（§7.4 の `view~<nodeId>` 生成）は、潜る先の
`select.mode` を常に `"nested"` にする一方、`layout` は**潜る元のビューをまるごと
clone していた**：

```js
layout: origin?.layout ? structuredClone(origin.layout) : { algorithm: 'nested', … },
```

`select.mode:"nested"` は `applyNested()`（§7.4 本文）が **container グループ**（枠）を
必ず合成するが、その枠を実際に配置できるのは `layout.algorithm:"nested"`
（`layoutNested()`。§3・`src/layout_algos.js`）だけ——`applyLayouts()` は
`opts.algorithm === 'nested'` のときにしか `opts.containers` を渡さない
（`src/model.js` 983行）。潜る元のビューの `algorithm` が `"nested"` 以外
（`layered`/`tree`/`force`…）だと、レイアウトは container の存在を一切知らないまま
ブロックを並べ、枠は**あとから** `groupRect()`（メンバーの外接矩形＋pad）で
機械的に引かれるだけになる。配置がそれを避けて確保していないので、他の枠の
場所へ平気で食い込む。

`Nested (drill-down)` ビュー自身（`layout.algorithm:"nested"`・`extract.mjs` 1450行）
から潜る分には元の `algorithm` がすでに `nested` なので症状が出ない。ところが
§7.4 の設計は「どのビューでも子を持つ箱には ↗ が出る」（141行）——実際には
System Overview（`algorithm:"layered"`）・Directory（`tree`）・Imports/Publishes/
References（`layered`）・outputs_auto/publish_flow（`layered`）**すべてから**
潜れて、そのどれもがこの不具合を持っていた。既存の g7 ブラウザ検査は
「`Nested (drill-down)` から `tools` を潜る」1 パターンしか触っておらず、
たまたま `algorithm` が最初から `nested` な経路だったため検出できていなかった
（作業規律2：1か所だけ直すと再発する典型）。

### 31.2 実測（2026-09-21）
### 31.2 実測

Node（`Model.normalizeProject` 直叩き）で、あるスコープへ潜った仮想ビューを作り、
「あるグループの枠の中に、そのグループの（子孫を含む）メンバーでない箱が入り込んでいる」件数を数えた。
修正前は多数（数十件）、修正後は 0。同じビューの論理キャンバスは、重なりを解消して枠の余白を確保した分だけ広がる（§7.4 の `layoutNested` が想定する姿）。
ブラウザでは、組み込みビュー全部から出る drill リンクを総当たりし（数十組）、修正前の挙動の再現で数千件の食い込み、修正後は全組で 0 件を確認した。

### 31.3 直し方

`createVirtualView()` の `layout` を「常に `algorithm:'nested'`」に固定し、
**見た目の継続性**（direction・node サイズ・元がすでに nested なら inner）だけを
元のビューから引き継ぐ形にした：

```js
const originLayout = origin?.layout || {};
const layout = {
  algorithm: 'nested',
  inner: (originLayout.algorithm === 'nested' && originLayout.inner) || 'layered',
  direction: originLayout.direction || 'LR',
};
if (originLayout.node) layout.node = structuredClone(originLayout.node);
```

`select.mode` が常に `'nested'` である以上、`layout.algorithm` を `'nested'` 以外に
する理由が無い（それ以外の algorithm を選べる余地を残すこと自体が今回のバグの
temptation だった）。

### 31.4 検査
`verification/verify.mjs`: `window.diagramEditor` で組み込みビューを起点に、そこから出る全 `view~` リンクを 1 段ずつ辿り、
各 container グループについて「メンバーでないノードがその枠の中に入っていないか」を総当たりで確かめる。
祖先・子孫（親コンテナが子コンテナを含む）は `__containerParent` 連鎖で判定して除外する——正常な入れ子まで誤検知しない。

**修正前に実際に落ちることを確認する**。ファイル修正を往復させると無関係な差分が紛れるため、実装コード片だけを一時的に旧版へ差し替えて再現する。

⚠ `node build.mjs` を必ず先に実行する。`interactive/index.html` は連結済みの生成物なので、ビルドし忘れると新旧が同じ結果になる。

### 31.5 全検査スイート（修正後）

`verify.mjs` 238件（既存236 + 今回2件）・他は無改修（`extract.test.mjs` /
`layout_algos.test.mjs` / `apply.test.mjs` / `bootstrap.test.mjs` /
`public_sync_guard.test.mjs` / `externals_freshness.test.mjs` /
`scope_subsystems.test.mjs`）。数値は本セクション末尾のコミット時点の実行結果を参照。

---

## §32 バスバー（layer band port）— 帯をまたぐ線を帯ごとのポートで中継する — 2026-09-21

ユーザー提案（原文）:

> FOUNDATION, DEVELOPMENT, PUBLISH 間の矢印が煩雑だと感じます。各プレートごとに入出力ポートを設け、
> 各プレートごとにそのポートとの線を繋ぐ。且つ各プレート間のコネクションはそのポート同士を
> 繋げておけば良いと思いますがどうでしょうか？バスバーのイメージです。

**必須の制約（ユーザーが明示）**: 「必ず、他のプロジェクトでも使うことを考慮して、仕組みを直してください」。
層の数・名前は `bin/bootstrap.mjs` のプリセットごとに違う（embedded=SOURCES/ONTOLOGY/APPLICATIONS・
webapp=FOUNDATION/BACKEND/FRONTEND 等）。実装（`src/layout.js` の `computeBusbar`）は `node.layer` と
`model.layout.direction` だけから決まり、サンプルリポジトリ固有の値・件数を一切参照しない。

### 32.1 何が煩雑だったか（実測）
帯をまたぐ `__lifted` 辺が多い図で、行き先がバラバラの線が帯を縦断して伸びていた。
§23.3 幹線集約（fan-in trunk）は「同じ行き先へ 3 本以上集まる」ときだけ働くので、行き先が全部違う線は束ねられない。
「行き先がバラバラでも帯の境界を越える」という共通点だけで束ねる仕組みが要る。
なお「箱がプレートの枠線をまたいで描かれている」という疑いは、実測で否定した（§32.6）。

### 32.2 設計判断

**1. ポートは何者か。** グラフのノードにせず、**描画のたびに計算する派生の点**にした（保存しない）。
理由: モデルに何も足さないので §6 のバイト安定が自明に保たれる——`stripDerived` が剥がすものも無い
（`__derived` マーカーそのものを作らない、というのが答え）。座標はノード位置（`layoutByLayerBands`
が置いた x/y）と `model.layout.direction` だけから決まる。

**2. いつバスバーにするか。** 帯をまたぐ `__lifted` 辺が `BUSBAR_MIN`（3）本に満たなければ作らない
（§23.3「3 本未満は束ねない」と同じ理由）。

⚠ **線ごとの倍率での足切り（trunk の `TRUNK_TOLERANCE` に相当するもの）は、実測の上で採らなかった。**
最初は §23.3 に倣って「直接引くより 1.6 倍を超えて長くなる線は外す」を実装したが、`overview_auto`
で実測すると、束ねたい張本人だった `Rules→site/app_a/diagram_engine/model_b` の4本
（ユーザーが「煩雑」と指摘した実例そのもの）が比 1.4〜4.3 で軒並み弾かれ、残ったのは
たまたま近くにいた別件（host_private への fan-in 3本。§23.3 trunk が既に面倒を見ていた分）
だけだった。原因は幾何の違い: trunk のレーンは「対象の直近」に置けるので線ごとの回り道が小さいが、
バスバーのスパインは**帯の外周**（衝突しない代わりに、帯の反対側にいる箱は帯の幅ぶん遠回りする）
なので、同じ倍率基準を持ち込むと「帯の反対側にいるからこそ長距離を引いていた箱」ほど弾かれる
逆転が起きる。→ **線ごとの足切りをやめ、帯またぎ線は箱を貫通しない限りすべてバスへ乗せる**。
本物のバスバーも、配線が多少長くなるからといって一部の線だけ直結には戻さない——線ごとの
最短性より、全部が同じレールを通ることの一貫性を図の可読性として優先した。詳しい実測値と
判断の経緯は `src/layout.js` の `computeBusbar` 直前のコメントに残してある。

**3. ポートの位置と本数。** 入口・出口を分けず、**帯ごとに 1 個の共有ポート**にした。理由:
本数が少ないうちは点が2つに増えるだけで見た目の得が無く、分けたときの新しい判断（どちらの
ポートを使うか）を増やして実装と検査の両方を複雑にする——まず1点にまとめて実測し、混み合う
図が実際に出てから分割を検討する方が、いま確かめられない仮説に実装を割かずに済む。
位置は「積む向き（`direction`）と直交する軸」の外側に、帯をまたぐ全帯で共通の 1 本のスパイン
（直線）を置く。`direction` が TB なら帯は縦に積まれる（along=y・cross=x）のでスパインは縦の
直線、LR なら帯は横に積まれる（along=x・cross=y）のでスパインは横の直線——`layoutByLayerBands`
が「帯の中の流れは積む向きと直交させる」（§21.3）のと対になる向き。層が 2 つでも 5 つでも
同じ式でスパインの端が伸び縮みするだけ（§32.5 の合成データで確認）。
cross 軸の最小側・最大側の両方を（衝突を避けられる最小の margin で）試し、**採用本数が基準を
満たす側の中から総経路長が短い方**を採る——帯ごとに違う側のポートを持たせると「同じ帯なのに
2 か所から出入りする」ことになり、設計判断3の前段（1 帯 1 ポート）と矛盾するので、側の選択は
線ごとではなく図全体で 1 回だけ行う。

**4. ラベル。** 中継しても1本のポリラインのまま描く（新しいエッジオブジェクトを作らない）ので、
ラベルは既存のどの派生エッジとも同じ「経路の中点」に1個だけ付く——分岐・二重表示は構造上
起きない（1本の `<path>` なので、既存の `freeLabelPoint`／`polylineMidpoint` がそのまま働く）。

**5. 2.5D/3D。** flat と同じ `edgePolyline` をそのまま使う iso は自動的にバスバー経路を継承する
（弧長比で標高を補間する既存ロジックがそのまま働く）。webgl はもともと 2D ルータを使わず箱の
中心を直線で結ぶ（§23.3 の trunk も同様に webgl には及ばない）ので、バスバーも webgl には
影響しない＝退行しない。

### 32.3 実装

`src/layout.js`:
- `computeBusbar(model)`（export・検証用）: 上記の設計をそのまま実装。帯 2 つ未満・帯またぎ辺
  3 本未満なら `null`。スパインは衝突しない最小の margin（`BUSBAR_MARGINS`）を側ごとに探索する
  （§23.3 のレーン距離探索と同じ考え方）。
- `edgePolyline`: `__lifted` 辺で `busbarPlan(model)` に載っていれば最優先で使う（同じ帯へ集まる
  他の線とポートを共有するので、行き先がバラバラでも trunk より広く束ねられる）。無ければ
  従来通り trunk → 直接ルートへフォールバックする。
- `busbarPlan`（キャッシュ、`WeakMap`。node 位置・辺・`direction` が変わらなければ作り直さない
  ——`trunkPlan` と同じパターン）。

`bin/extract.mjs` には触れていない（プレート生成 `summaryGroups` は既にサンプルリポジトリ非依存の汎用実装
——§21 で確認済み）。busbar は `node.layer` と `model.layout.direction` だけを見るので、要約図
（`kind:"platform"` の群）が無い図でも、層タグさえ付いていれば働く。

### 32.4 効果

帯をまたぐ `__lifted` 辺は全部バスに乗り、貫通は 0 のまま。直交経路の総長は増える（約 2 倍超）が、これは意図した代償である:
バスバーは「線を短くする」ためではなく「行き先バラバラの帯またぎ線を同じレールに集約して読みやすくする」機構で、
総長は最小化の目的ではない。迂回の最悪値（非 trunk・非バス）は `verify.mjs` g19 の上限内。バス経由の線の迂回に上限は設けず、抑制するのは貫通だけ（§32.2 設計判断 2）。

### 32.5 他プロジェクトでも成り立つことの確認（合成データ・`verification/busbar.test.mjs`・29件）

サンプルリポジトリ実データだけでは「たまたま動いた」を否定できないため、**層 2 / 3 / 5 枚の合成データ**
（各層 4 箱・行き先をバラバラにした帯またぎ辺）で以下を固定した:

- 層 2 / 3 / 5 のいずれでも、帯またぎ辺 3 本以上でバスバーが立つ（1〜2本では立たない——単層でも
  立たない）
- 採用された経路はどれも自分の両端以外の箱を貫通しない
- 同じ帯へ入る2本の経路が、終端以外に完全一致する点（ポート）を共有する——「同じ区間を重ねて
  走る」という主張そのものの検証
- 貫通しない帯またぎ辺は**全部**バスに乗る（線ごとの足切りをやめた設計判断2の直接の検証）
- `edgePolyline` が `computeBusbar` の計画した経路をそのまま描く（二重実装で食い違わない）
- `computeBusbar` はモデルを書き換えない（§6 バイト安定。`stripDerived` に剥がすものが無い）
- **`direction: 'LR'`（帯が横に積まれる図）でも成り立つ**——スパインが縦から横に切り替わる
  （`layoutByLayerBands` の「積む向きと直交」と対になる向き、という主張の検証）

「検査を書いたら直す前に落ちるか確認する」（作業規律5）: `computeBusbar` を持たない旧
`layout.js` へ一時的に差し替えて `busbar.test.mjs` を実行し、`computeBusbar is not defined`
で確実に落ちることを確認した。

### 32.6 目視確認（flat・`overview_auto`）

実際にレンダリングして修正前後を比べる（数字だけで済ませない）。flat の帯（`kind:"platform"` の群）は互いに素で、
箱が枠をまたいで描かれてはいないこと（§21.4 の回帰が見張る）。効果が最も見えるのは「帯の反対側どうしを結ぶ線が多い」図で、
既に §21.7（帯またぎ辺の重心スイープ）が並びを整えている図では変化が小さい。誇張しない。

### 32.7 全検査スイート

| 検査 | 結果 |
|---|---|
| `verification/busbar.test.mjs`（新規・合成データ層2/3/5） | 29/29 |
| `verification/verify.mjs`（実データ・ブラウザ） | 237/238（後述の1件は無関係） |
| `verification/layout_algos.test.mjs` | 140/140（無改修） |
| `verification/extract.test.mjs` | 120/120（無改修） |
| `verification/apply.test.mjs` | 34/34（無改修） |
| `verification/bootstrap.test.mjs` | 43/43（無改修） |
| `verification/public_sync_guard.test.mjs` | 11/11（無改修） |
| `verification/externals_freshness.test.mjs` | 11/11（無改修） |
| `verification/scope_subsystems.test.mjs` | 9/9（無改修） |

`verify.mjs` の g19（§23.4 の迂回上限 1.7 倍）は当初 FAIL した——バスバー経由の線は線ごとの
上限を持たないので当然だが、**この検査自体が「trunk は迂回してよい」という例外しか知らなかった**
（§23.3 導入時のまま）。trunk と同じ理由（合流のために意図的に遠回りする設計）でバスバーも
対象外にするのが正しい直し方であって、1.7 を緩めることでは断じてない——`window.DiagramLayout`
に `computeBusbar` を足し、g19 が「バスへ乗っている線か」を実際に判定してから除外するよう
修正した（`build.mjs` の検証用窓 `window.DiagramLayout = { edgePolyline, computeTrunks,
computeBusbar }` も同時に拡張）。修正後は 1.7 の対象（非 trunk・非バス）で最悪 x1.6 のまま
（緩めていない）。

`verify.mjs` に残っていた1件（g7・「ドリルダウンで保存 JSON に virtual view が漏れる」）は
このバスバー作業と無関係で、コーディネーターが原因（検査側の文字列検索が、除外撤廃で載った
`.../google_mountainview/` 由来のエッジ id に `'view~'` として部分一致していた）を特定し、
構造で見る形に直した。全スイートは 238/238（§32.10 参照）。

### 32.8 ラベルどうしの重なり（コーディネーターのレビュー指摘・2026-09-21）

コーディネーターが flat・Fit 表示で実測: 16 ラベル中 "links ×4/6" と "publishes ×1" が
35×3px 重なっていた。**flat にはラベルどうしの重なりを見る検査が1つも無く**
（§15.3・g17 は 2.5D の**ノード**ラベルだけを見ている）、気づけなかった。

**実測（このセッションで再現・全ビュー）**: 修正前、`overview_auto` で 2 組・`nested` で 2 組、
計 3 組がラベルどうし重なっていた（コーディネーターの実測と重なる組は同じだが、見ていた瞬間の
状態差で件数の数え方が違う——いずれにせよ実在する不具合だった）。

**原因**: `freeLabelPoint`（`src/layout.js`）はノードの矩形だけを避け、**他のエッジのラベル**は
避けない。バスバーは複数のリフトエッジに経路の大部分（ポートへの区間）を共有させるので、
`freeLabelPoint` が選ぶ「箱に覆われない位置」が互いに近くなり、ラベルどうしがぶつかる。
これは §32 が経路を集約した**直接の副作用**——中継する前は各エッジの経路がバラバラだったので、
ラベルの位置もバラバラで、めったにぶつからなかった。

**直し方**: `freeLabelPoint` 自体（矩形を避けるだけの純関数）は変えず、呼び出し側
（`src/renderers/flat_svg.js`）が `update()` の間に**先に置いたラベルの矩形も障害物へ足す**
ようにした。`model.edges` の並び順で先勝ち（決定的）。`layout.js` のオブジェクト契約は不変
（矩形を避ける、という汎用の意味のまま）なので、この直し方はサンプルリポジトリ固有ではなく、
どのプロジェクトの図でも同じ関数がそのまま効く。

**実測（修正後・全ビュー）**: ラベル合計 28（全ビュー）・ラベルどうしの重なり **0**。
ラベルが箱に重なる件数は既存のまま **0**（`overview_auto` に限れば。全ビューで見ると
`publish_flow` に 1 件——ただしこれは `__lifted` の付かない**手描き**の辺 `p7` と固定座標の
ノード `host_private_gw` の組で、§32 のバスバーとも `freeLabelPoint` の呼び出し経路とも無関係の
**既存の別問題**。今回の修正範囲では直さない（同型の問題1か所だけ直して進まない、の逆を避けるため
むしろ触らない）。

検査は `verify.mjs` に新設（g19b・実データ・全ビュー）。「直す前に落ちるか」を実際に確認済み:
修正前のコードへ一時的に戻して同じ検査を実行すると、`overview_auto` に1組・`nested` に2組の
計3組で FAIL することを確認してから直した。

### 32.9 ポートの印（コーディネーターのレビュー指摘・2026-09-21）

ユーザー提案は「各プレートごとに**入出力ポートを設け**」だったが、§32 初版は経路の集約だけで
**ポートそのものを描いていなかった**。初めて図を見る人には「なぜ線が帯の外側へ回り込むのか」が
読めない、という指摘。

**描いたもの**: 帯の縁に、二重丸（外周のリング＋中心の点）と帯の内側へ向く短いティックからなる
印（`.de-bus-port-ring` / `.de-bus-port-dot` / `.de-bus-port-tick`、`src/theme.css`）。
色は使わない（§23.5・ストロークは `var(--de-line)` のみ）。`busbarPorts(model)` が返す
「帯 id → 帯ごとに1個の共有ポート座標」をそのまま描くだけなので、印は常に帯につき1個
——設計判断3（入口と出口を分けない）の帰結が、印の**数**そのもので見える形になった。

**実装**: `computeBusbar` の戻り値を `Map<edgeId, points>` から `{ plan, ports }` へ拡張した
（`ports: Map<layerId, {x,y,side}>`——実際にバスへ乗った辺の両端の帯だけを含む。宣言だけして
一度も使われない帯には印を出さない）。呼び出し側（`edgePolyline`・`verify.mjs`・
`busbar.test.mjs`・`build.mjs` の検証用窓）を新しい形に合わせて更新した。レンダラ
（`src/renderers/flat_svg.js`）は `busbarPorts(model)` を呼ぶだけで、層の数・名前を一切
知らない——`renderBusPorts()` は Map を回すだけの薄いループ。

⚠ **実測で見つけた副作用**: フレーム枠（`spec.frame`）を持たない図（今回の層2/3/5の合成データが
まさにこれ）では、ポートは箱の外接矩形の外（帯の外周＋margin）に立つため、`Fit`（`pad=0`）が
ポートを画面外へ切ってしまうことを実測で確認した（層2の合成データで再現）。`stackedBounds`
（`src/renderers/flat_svg.js`）にポートの座標も bbox として足し、`Fit` がポートごと収まるように
直した。サンプルリポジトリの `overview_auto` はもともと `frame` グループの余白（pad 110）に隠れて症状が
出ていなかった——**サンプルリポジトリだけで確かめていたら見つからなかった不具合**で、層2/3/5の合成データを
実際にブラウザで開いたことで見つかった。

**他プロジェクトでも成り立つことの確認**: `verification/busbar.test.mjs` に追加した検査
（層2/3/5・LR方向）:
- ポートは「実際にバスへ乗った帯」の数だけ存在する（宣言した層数・LR/TBに関わらず）
- 各ポート座標は、そのポートを使うはずの経路に実際に現れる点である（描画とルーティングの不一致を防ぐ）
- 層を5つ宣言しても、帯またぎ辺が一度も通らない帯（L3/L4）には印が付かない
- LR方向でもポートは同じ形（`{x,y,side}`）で返る

さらに層2・層5の合成データを実際にブラウザ（Playwright）で開き、スクリーンショットで
目視確認した——層2は左端に2個、層5は左端に5個の印が並び、いずれも帯の中身の箱数・並びに
関わらず**同じ縦一直線のスパイン**上に乗ることを確認した（`busbar.test.mjs` 37/37・後述）。

### 32.10 全検査スイート（①②対応後）

| 検査 | 結果 |
|---|---|
| `verification/busbar.test.mjs`（層2/3/5・ポート検査を追加） | 37/37 |
| `verification/verify.mjs`（g19b 新設・g7 はコーディネーターが直し済み） | 238/238 |
| 他 7 スイート（`layout_algos` / `extract` / `apply` / `bootstrap` /
  `public_sync_guard` / `externals_freshness` / `scope_subsystems`） | 無改修・§32.7 のまま全て green |

ラベル重なり（§32.8）: 修正前 3 組（全ビュー実測）→ 修正後 0 組。ラベルが箱に重なる件数は
0 のまま（`publish_flow` の既存 1 件は無関係・別問題として残す）。
## §33 除外の原則廃止 ── 「読む/読まない」と「載せる/載せない」を分ける（2026-09-21）
網羅性が要る用途で「除外」を既定にしていたのは設計の誤りだった。重いから載せない、ではなく、まず何が遅いのかを計測する。
計測の結果、遅さの正体は「対象外の拡張子のファイルまで、判定の**前**に丸読みしていた」実装バグで、除外の広さとは無関係だった
（拡張子チェックを読む前に動かしただけで、同じ rules のまま数倍速くなった）。

### 規則: 「読む/読まない」は「載せる/載せない」と別の軸

1. **ノードは exclude 以外の全ファイル・全フォルダに作る**（`walk()`）。
2. **中身を読むかどうかは、読みに行く「前」に決める**。読んでから捨てるのは「読まない」ことにならない。
3. **バイナリ/画像の判定は 1 か所**。§12.5 の `openKindOfPath`（`src/model.js`・DOM 非依存の純関数）を `bin/extract.mjs` が読み取り専用で import して使う。`isBinaryOrImagePath(relPath)` が `applyPreviews`（--preview 用の抜粋埋め込み）と `applyRelationRules`（広い glob の防御）に使われる。`extractImportsFromFile`（import をパースできる形式か）と `harvestDescriptions`（`DESCRIBERS` のホワイトリスト）は機能固有の別軸の絞り込みなので統合しない。
4. **拡張子だけでは新奇なバイナリを取りこぼす**ので、`readForPreview` の NUL バイト sniff（先頭 1KB）を最終防衛として残す。
5. **巨大ファイルは「サイズで」区切る**。`readTextHead` は全体を読んでから切らず、`openSync`+`readSync` の bounded pread で必要な分だけ読む。

### rules.exclude の方針

`bin/rules/default.json`（汎用テンプレ）は `node_modules dist build .venv __pycache__` の最小限のみ。画像・フォント・アーカイブ等の拡張子ブロックリストは持たない（バイナリは exclude ではなく「読まない」判定で扱う）。
project 固有の rules でも、除外するのは VCS 内部相当・再生成できるビルド生成物・自己参照（出力 graph 自身）に限る。「全履歴を残す参照資産」や完成物は実コンテンツなので除外しない。

### 検査

件数直書きの検査は、除外規則の変更で意味を失わないか確認する。抽出前後の件数・所要時間を実測して、遅さの原因が除外の広さでないことを確かめる。

## §34 可読性2件 — ラベルはブロック付近に・コネクタは端点の内側を通らない（2026-09-21）

ユーザー報告（原文要約・2026-09-21）:

> ① System Overview のエッジのタグ（丸ラベル）が左の縦線（§32 バスバーのスパイン）の上に
> 乱立していて見にくい。出元か受取先のブロック付近に置くのが良い。
> ② コネクタがブロックの中を通って内側から繋がっている場合が多い。必ず外側から内へ向かう
> こと。コネクタ同士は重なってよいが、ブロックに重なる方が問題（のちに訂正: 正しくは辞書式の
> 優先順位——①絶対にブロックに重ならない→②その次に交差も少ない方が良い。交差ゼロを条件には
> しない）。

**必須の制約（ユーザーが明示）**: 「他のプロジェクトでも使うことを考慮」。層の数・名前は
プリセットごとに違う（`SOURCES/ONTOLOGY/APPLICATIONS`、`FOUNDATION/BACKEND/FRONTEND` 等）。
以下の実装はどれも `node.layer` の集合や `edge.__lifted` の有無だけを見て、サンプルリポジトリ固有の値
（層名・件数・scope id）を一切参照しない。

### 34.1 ① ラベルの配置

**原因**: `freeLabelPoint`（`src/layout.js`）は「折線の弧長中点にいちばん近い空き」を探す。
バスバー（§32）に乗るリフトエッジは経路の大半（帯の外周スパインへの区間）を他のエッジと
共有するため、弧長中点はどのエッジでもほぼ同じ位置（スパイン付近）に落ちる——「重ならない
場所」を探した結果が毎回スパイン上になる、という構造的な帰結だった。§32.8 でラベルどうしの
重なりは 0 にしていたが、「重ならない」と「読める」は別物だった。

**直し方（ユーザー指定どおり）**: ラベルを出元/受取先のブロック寄りに置く。

- `freeLabelPoint` に探索アンカー `anchorT`（0=始点寄り〜1=終点寄り、既定 0.5＝従来どおり）を
  追加した。関数自体は「矩形を避けて、アンカーに一番近い空きを探す」という汎用の意味のまま
  ——**バスバー固有の知識は持たない**。
- アンカーをどちらの端に寄せるかは `flat_svg.js` の `labelAnchorT(edge)` が
  **エッジごとに実測して決める**: そのエッジの両端のノードそれぞれに「他に何本のリフトエッジが
  刺さっているか」（`_liftShare`、`update()` で1回だけ集計）を数え、**本数が少ない側**
  （＝そのブロック周辺に他のラベルが来にくい側）へ寄せる。同数なら受取先（0.85）。
  - **「常に出元」「常に受取先」の固定ルールにしなかった理由**: サンプルリポジトリの overview_auto には
    fan-out（`rules`→`site/app_a/diagram_engine/model_b/skills/docs` 6本、共有は出元側）と
    fan-in（`diagram_engine/ls/app_a/model_b`→`host_private` 4本、共有は受取先側）が
    **両方**存在する。固定ルールはどちらか一方の形で必ず再発する。合成データ（層3・
    `scratchpad/synth_fanout3.json`/`synth_fanin3.json`、fan-out 4本・fan-in 4本）で
    両方向とも「ラベルは共有本数が少ない側に近い」ことを実測で確認済み（後述）。
- 副作用として見つけた別件: ラベルをブロック寄りへ動かした結果、バスバーのポートの印
  （`renderBusPorts`）に 1 件重なった（`lift~references~~scope/rules~~scope/app_a`）。
  `portObstacles()`（帯ごとの印の周りに margin 付きの矩形）を追加し、`freeLabelPoint` の
  障害物へ足した。

**実測（`overview_auto`・flat・16 ラベル。`node build.mjs` 直後、ビルドの md5 が
測定前後で一致することを確認した上で計測）**:

| | 幹（スパイン）上（±20px） | ラベル×ラベル重なり | ラベル×ノード重なり | ラベル×ポート印 重なり |
|---|---|---|---|---|
| 修正前（anchorT 常に 0.5） | 9/16 | 0 | 0 | 0（この時点ではブロック寄せをしていないので無関係） |
| 修正後 | 2/16 | 0 | 0 | 0（追加前は 1 件） |

残る 2/16 も幹付近ではあるが、他のラベル・ノードとの重なりは 0——`freeLabelPoint` が
「共有本数が少ない側」に寄せたうえで見つけた局所的な空きがたまたまそこだった、というだけで、
乱立が再発しているわけではない（スクリーンショットで目視確認。§34.4 参照）。

合成データでの確認（層3・fan-out/fan-in 各4本、`scratchpad/synth_fanout3.json` /
`synth_fanin3.json` を実際にブラウザで読み込んで実測）: fan-out では 4 本とも「ラベルは
受取先（共有 1）に、共有先の出元（共有 4）よりも近い」、fan-in では 4 本とも逆（ラベルは
出元（共有 1）に近い）。どちらの形でも同じ関数・同じ判定（共有本数の少ない側）で成り立つ。

### 34.2 ② コネクタが端点のブロックの内側を通る

**実測方法（コーディネーターの方法に合わせて再確認）**: 折線を 60 分割し、各小区間の中点が
「箱の内側（境界から 1.5px 内側）」にあれば、その小区間の長さを積分。積分値が 4px を超えたら
「内側を走った」と判定。**端点のブロックも除外しない**（旧 §23.4 の検査はここを除外していた
——本節の本丸）。`node build.mjs` 直後・ビルドの md5 が測定前後で一致することを 2 回連続で
確認してから計測した（測定中にビルドを書き換えて 0 件/22 件の矛盾した値を 2 度観測した、
という実際の事故があったため——詳細は §34.5）。

**原因は 3 つ、独立に存在した**:

1. **`obstacleRects(model, edge)` が edge 自身の両端（from/to）を障害物集合から無条件に除外
   していた。** バスバー/幹線/回避ルータ（`bestAvoidingRoute`・`routeAvoiding`）はこの集合を
   使って候補経路を採点するので、「自分の端点ブロックの内側を通る候補」がノーコストで採用
   されうる状態だった——除外の意図は「境界には触れる必要があるから」だったが、実際には
   「境界に触れる」と「境界を越えて内側を走る」を区別できていなかった。
   直し方: 除外をやめ、**自分の両端も含めた全ノード**を障害物にする。`pathHitCount` の
   margin（既定 1px）により、境界に正しく乗るだけの経路（ポート自体・スタブの出口）は
   誤検出されない。
2. **`routeOrthogonal`（`src/layout.js`）自体に、`__lifted` でない「普通の」エッジにも効く
   欠陥があった。** ノードにポートが固定されている場合（例: `type:"output"` は常に
   `out=right`/`in=left`）、相手が実際にはその出口方向の**背後**にいる配置だと、
   `facingMid` が「ギャップなし」を返し、フォールバックの L 字が「出口スタブでいったん外へ
   出てから、自分の箱を横切って戻る」形になる。回避ルータ（`bestAvoidingRoute`）は
   `__lifted` エッジにしか使っていなかった（既存エッジの経路を変えない、という §7.4 の
   設計判断のため）ので、この欠陥は影響範囲が広かった——`imports` 図（126 本、ほぼ全部が
   非 `__lifted`）で実測すると 172 件のヒット（自己参照の退化エッジ 2 件を除く。§34.3 参照）。
   直し方: 新関数 `safeOrthogonal()` — 普通の経路を計算し、**自分の両端だけを障害物にした
   `pathHitCount`** で貫通を確認、貫通するときだけ `routeAvoiding`（同じく自分の両端だけを
   障害物に）へフォールバックする。貫通しない大多数のエッジ（実際に大半）は従来どおり
   `routeOrthogonal` のまま——**既存の正しい経路のピクセルは一切変えない**。
3. **iso/2.5D に隣接する 3 つ目の欠陥**（`src/renderers/flat_svg.js` の `edgePoints()`）。
   `layerDy`（帯が空間的に重なる図を flat で段積みして逃がす救済機構。サンプルリポジトリの実 8 図はどれも
   発火しないが、既存のハンドオーサー例 `examples/sample_structure.json` は発火する）が効いて
   いるとき、帯をまたぐ辺は専用の 3 点の式（相手の中心 x を経由して左右辺へ水平に入る）で
   描かれていた。この式の「相手の中心 x」は自分の中心 x が**相手の幅の内側**に来る配置では
   相手の内側から境界へ抜ける形になる——合成の敵対的フィクスチャ（`scratchpad/
   adversarial_crossband.json`、層2・重なる配置）で実測すると内側 80px 相当を確認できた
   （サンプルリポジトリの実データでは 1 度も発火しないので、サンプルリポジトリだけを見ていたら一生見つからなかった）。
   直し方: 専用の式で組んだ経路を、自分の両端を障害物にした `pathHitCount` で確認し、
   貫通するときだけ `routeAvoiding`（`autoSide` で選んだポート・自分の両端だけを障害物に）へ
   フォールバックする。発火しない図・貫通しない配置は従来と同じ見た目のまま。

**実測（own-endpoint pierce・flat・全 8 図。§23.4 の実検査と同じ判定式で計測）**:

| view | edges | 修正前 | 修正後 |
|---|---|---|---|
| dir | 14 | 0 | 0 |
| imports | 126 | 172（+ 自己参照の退化エッジ2件・§34.3 参照・無関係） | 0 |
| nested | 9 | 0 | 0 |
| publishes | 10 | 0 | 0 |
| references | 30 | 0 | 0 |
| overview_auto | 16 | **22**（ユーザー報告の件数と一致） | **0** |
| outputs_auto | 0 | 0 | 0 |
| publish_flow | 8 | 0 | 0 |

コーディネーターの独立測定式（折線60分割・境界1.5px・閾値4px）でも `overview_auto` を
再計測し、修正前 22 件・修正後 0 件で一致を確認した（§34.5 に測定事故の経緯）。

**線どうしの交差**（優先順位2番目・ゼロを条件にはしない）: 自前の交差カウンタ（各エッジを
線分列に離散化し、他エッジとの線分交差を pair 単位で数える）で `overview_auto` を計測すると
修正前 48 pair → 修正後 49 pair（+1、誤差の範囲）。コーディネーター側の独立測定は 24 件
（測定方法が違う——おそらくバスバーが意図的に共有させている重複区間の扱いが違う。busbar/
trunk は複数の線が同じスパイン区間を完全に重ねて走る設計（§32.2 判断2・§23.3）なので、
「重なる」と「交差する」を分けない数え方だと大きく変わりうる）。**どちらの数え方でも、
自分の前後（修正前→修正後）で見て交差が大きく増えてはいない**——今回の修正は
「ブロックに重ならない経路」を選ぶために「自分の両端だけ」を障害物に追加しただけで、
他のエッジを避ける・避けないの判断（＝交差の起こりやすさ）には手を付けていない。
これ以上の交差削減は行っていない（要求されていない・BOX_HIT_COST 等のしきい値は変更なし）。

### 34.3 自己参照エッジ（from===to）について

`imports` 図に、ファイルが自分自身を import している（と抽出された）辺が 2 本ある
（`compose_bubble.py`・`build_package.py`）。この場合 `endpointGeometry` が両端を同じ
`autoSide` 判定（`towards` が自分自身の中心になるため）で解決し、**両端が完全に同一点**
（境界上の1点）になる——折線は長さ0で、内部を全く通らない。境界上の1点は
`pathHitCount`/isPointInFill の margin 判定では「内側」に数えない設計なので実害はないが、
サンプリングの実装によっては（境界=inclusive とみなす判定だと）誤検出されうる——今回の
実測で見つけた副産物として記録する。今回の修正範囲（§34.2 の3つの原因）とは無関係の
別件で、直していない。

### 34.4 2.5D（iso）の確認

iso は flat と**同じ `edgePolyline`**（論理2D座標のポリライン）をそのまま使う（§32 設計判断5）
ので、今回の3つの直しは iso にもそのまま伝わる。ただし iso の「自分の端点への接続」は
flat と意味が違う: `iso_svg.js` の `renderEdge` はエッジを標高
`elev(layer) + BOX_H/2`（帯の中腹）で結ぶ設計で、ノードの天面（`de-node-shape`）は
`elev(layer) + BOX_H`（帯の上面）に描かれる——**エッジは天面ではなく側面の中腹に触れるのが
意図した見た目**（点そのものは iso_svg.js のコードで確認済み）。「折線の点が天面ポリゴンの
内側にあるか」だけで判定すると、この意図した接続すら「内側」に誤判定する。

天面＋側面2枚（実際に見えている輪郭）を対象に、各シェイプ自身の CTM で逆変換した
ローカル座標で `isPointInFill`（ブラウザの実描画判定そのもの）を使って測り直したところ、
**iso には実際に、自分の端点・他のブロックを問わず線がブロックの中を通る箇所が多数ある**
ことを確認した（スクリーンショットで目視確認済み・§34.6）。原因は `iso_svg.js` の標高補間
（`e1 + (e2-e1)*smooth(t)`）が**ノードの位置を一切参照しない**——flat 側の障害物回避と
完全に無関係な経路計算だから。

**これは今回のセッションで発生したものではない**: 変更前（`git checkout ac0cef2` で src を
元に戻して再ビルド）でも同じパターン・ほぼ同じ件数（`overview_auto` 24→23、`imports`
248→240、`dir` 28→28）を確認した——flat の経路が今回きれいになった分だけ iso もわずかに
改善したが、iso 自体の「障害物を一切見ない」という設計はこのセッションより前からある。

**今回は直していない**: iso に flat と同じ障害物回避を持ち込むには、標高込みの経路計算
（現在は 2D ポリラインへ後から標高を補間するだけ）を作り直す必要があり、今回の2件（ラベル
配置・flat のコネクタ）とは別種の、もっと大きな設計作業になる。しきい値を緩めず・機能を
足さず・確実な範囲だけを直す、という作業規律に従い、ここでは実測して見えるようにするに
留めた。次にこの図を触るセッションへの申し送り事項として記録する。

### 34.5 測定事故の記録（自戒）

修正が完了したあと、コーディネーターが独立に `overview_auto` の貫通を再測定し「22件のまま」
と報告した。原因を確認したところ、**このエージェント自身が「§23.4 検査を端点込みに直す前に
本当に落ちるか」を確認するため、`git stash` で `src/layout.js`・`src/renderers/flat_svg.js`
を一時的に修正前へ戻していた最中**に、コーディネーターの独立測定がその瞬間の（＝修正前の）
ビルドを踏んでいた。エージェント側の `git stash pop` で直後には直っていたが、確認の順序を
誤り、コーディネーターに矛盾した数値（0 件→ 22 件）を観測させてしまった。

**再発防止として今回から徹底したこと**: `node build.mjs` を実行した直後に `md5sum
interactive/index.html` を取り、**同じ値が2回連続で得られてから**結論を出す。以後の
`git checkout <rev> -- <path>` によるビルド前後比較（§34.2・§34.4 の実測）はすべてこの
手順で行った。最終報告前にも `node build.mjs` を実行し、`git status` が clean であること
（src の変更が漏れなくビルドへ反映されていること）を確認した。

### 34.6 スクリーンショット（目視確認）

Playwright で実際にレンダリングし、目視で確認した（数字だけで済ませない）。

- **flat・修正前**（`overview_auto`）: `references ×8` `publishes ×3` `publishes ×2` など
  全ラベルが左の縦線（バスバーのスパイン）の上に縦一列で並び、どの線のラベルか読めない。
  `imports` 図では `build_figures_arc2.py` から出る複数の線が、ノードの中心を貫通する形で
  真下へ伸び、下の兄弟ノードを串刺しにしていた（§34.2 原因2の実物）。
- **flat・修正後**: ラベルはそれぞれの出元/受取先ブロックの近くに分散し、どのブロックに
  関係する線かが見た目で追える。`imports` の貫通は解消し、`build_figures_arc2.py` から
  出る線は右へ出てから下へ・各子ノードの左辺へ水平に入る、素直な L 字経路になった。
- **iso**: `overview_auto` を目視すると、複数の線が `Notes`・`Misc`
  の側面を斜めに横切っている（§34.4 の「iso は障害物を見ない」の実物）。プレートの外周は
  互いに素（枠がはみ出す形の再発は無し・§21.4 の既存回帰検査の範囲内）。

### 34.7 全検査スイート（①②対応後）

| 検査 | 結果 |
|---|---|
| `verification/busbar.test.mjs`（own-endpoint pierce の検査を層2/3/5へ追加） | 40/40 |
| `verification/layout_algos.test.mjs` | 140/140（無改修） |
| `verification/extract.test.mjs` | 120/120（無改修） |
| `verification/apply.test.mjs` | 34/34（無改修） |
| `verification/bootstrap.test.mjs` | 43/43（無改修） |
| `verification/public_sync_guard.test.mjs` | 11/11（無改修） |
| `verification/externals_freshness.test.mjs` | 11/11（無改修） |
| `verification/scope_subsystems.test.mjs` | 9/9（無改修） |
| `verification/verify.mjs`（g19 を端点込みに改訂・g19c 新設。実データ） | 下記参照 |

`verify.mjs` は現在、**今回のタスクと無関係な既存バグ**（直前の別コミット
`ac0cef2`「MODEL の木を既定で畳む」が、そのデフォルト折りたたみを前提にしていなかった
`mbse42`/`folder-tree`/`g21` の一群のテストと衝突し、未捕捉例外で全体が
落ちる）により最後まで完走しない。`src/layout.js`・`flat_svg.js`・`verify.mjs`・
`busbar.test.mjs` を今回の変更前（`ac0cef2`）へ一時的に戻して同じコマンドを実行しても
**同一のクラッシュ**が再現することを確認済み——今回のセッションが原因ではない。
一時的な診断用パッチ（コミットしない使い捨てファイル、その場で削除）でこの1ブロックだけを
try/catch で迂回して残りを走らせたところ 230/235（今回の g19/g19c 追加前の版）。今回の
g19（端点込み改訂）・g19c（ラベル位置回帰）は個別に実行して確認済み（本文参照・
実際に PASS。実行ログの抜粋は本文 §34.2/§34.1）。mbse42 系の4テストの修復は
`src/editor.js` 側の担当（今回のタスク範囲外・触っていない）。

### 34.8 弧長の「端寄り」は見た目の「端寄り」ではない（2026-10-13）

**症状**: 共有本数が少ない側へ寄せたはずのラベルが、平面上では混んだ側のブロックに近かった。
**原因**: `anchorT`（0.15/0.85）は折線の**弧長**の割合。出元から反対方向へ長く走り、スパインを
回って受取先の真上へ戻る遠回りの経路では、弧長 15% の点（「出元寄り」）が平面上は受取先のすぐ
そばに落ちる。
**直し方**: `freeLabelPoint(pts, rects, w, h, anchorT, ends)` に任意の `ends = { near, far }`
（寄せたい端と反対の端のブロック中心）を足した。near より far に近い点は候補から外し、残りの中で
従来どおり弧長アンカーに近い空きを採る（そういう点が 1 つも無いときだけ従来の選び方に戻る）。
`ends` を渡さない呼び出しは挙動不変。flat レンダラは `labelAnchorEnds(edge, t)` で両端の中心
（段積み dy 込み）を渡す。データ固有の値は見ない。回帰は `verification/verify.mjs` の §34.8
（架空の遠回り経路を waypoints で固定）。

---

## §35 Markdown プレビュー（GitHub 風）— 依存ゼロの自前レンダラ — 2026-09-21

ユーザー報告（原文要約）: 「md ファイルを開くときに、プレビューで見れるようにしてほしい。
GitHub 調に Md が読めると嬉しいです。」**必須の制約（ユーザーが明示）**: 「他のプロジェクトでも
使うことを考慮」。§12.5 の `kind:'text'` 枝は `.md` も含め常に生テキストを `<pre>` にそのまま
出していた（グラフ上に `.md` ノードが 497 個ある）。

新規モジュール `src/markdown.js`: **文字列 → 文字列の純粋関数**（`renderMarkdown(src, opts)`）。
DOM に一切触れないので Node から単体で検査できる（`verification/markdown.test.mjs`）。
`editor.js` を肥大させない（§12 の `openKindOfPath` は変えず、`.md`/`.markdown` かどうかの
判定は表示層だけに持つ——`isMarkdownTarget()`）。

### 35.1 対象と既定

- 対象は `kind:'text'` のうち拡張子が `.md` / `.markdown`（大小文字を問わない）のノード。
  `openTargetOf` が返す `kind` 自体は変えていない（§12 の他の枝と共有されているため）。
- 既定は**プレビュー**（GitHub 風レンダリング）。モーダル内に「プレビュー / ソース」の
  トグル（`.de-md-toggle`）があり、切り替えるとソース（生テキストの `<pre>`、取得内容そのもの・
  `textContent` のみ）が見られる（要件6）。プレビューは同一オリジンでテキストとして取得できた
  経路すべてに効く: 通常の `sourceRoot+path` 経由の fetch・`props.preview` のみのノード・
  404 時の preview 退避（`openFallback`）の3か所（`appendTextOrMarkdown()` に一本化）。

### 35.2 サポートする GFM の部分集合

実装: 見出し（`#`〜`######`）・段落・改行（行末スペース2つ以上 or `\` で `<br>`）・強調
（`**bold**`/`*italic*`/`__bold__`/`_italic_`）・打ち消し線（`~~x~~`）・インラインコード・
フェンス付きコードブロック（言語名は表示に使わないが `class="language-*"` として残し、壊れない）・
リスト（順序つき/なし・ネスト・タスクリスト `- [ ]`/`- [x]`・tight/loose 判定は §35.3）・
表（GFM。ヘッダ区切り `---|---`・寄せ `:---:`/`---:`/`:---`）・引用（ネスト可・`>` を1段剥がして
再帰）・水平線・リンク・画像・自動リンク（`<https://…>`/`<a@b.co>`）・相対リンク/画像の解決
（§35.5）。

**あえて実装しないもの**（実用的な部分集合という要件どおり、意図してスコープ外）:
- **生 HTML の透過**。認識できない `<...>` は常に地の文としてエスケープする（§35.4 の要）。
- **GFM の裸 URL 自動リンク**（`<>` を付けない `https://…` が地の文中でリンクになる拡張）。
  `<url>` 形式の自動リンクは対応するが、こちらは対応範囲・誤爆リスクの両面でスコープ外にした。
- **CommonMark 完全準拠の強調デリミタ照合**（ネストした `*`/`_` の厳密な優先順位解決）。
  `*` は最初に見つかった閉じ候補で確定する簡易一致（§35.3 の `_` 制約以外は簡略化のまま）。
- **setext 見出し**（`===`/`---` の下線形式）。水平線・表の区切り行と記号が衝突するため、
  ATX（`#`）だけに絞った。
- **脚注・定義リスト・絵文字ショートコード**などの GFM 拡張。地の文として素通りする
  （壊れた見た目にはならないが、記法としては解釈しない）。

### 35.3 実装で踏んだ2つの罠（独立検証で発見・実測値つき）

どちらも「素朴に書くと動いているように見えるが、実データで壊れる」形で見つかった
（このプロジェクトの作業規律どおり、直す前に実際に落ちることを確認してから直した）。

**① `_` は語中で強調を開閉してはいけない。** CommonMark は `_` について「語中では開始・終了
できない」と定めているが（`*` は語中でも許可）、最初の実装はこの区別を持たず `*`/`_` を同じ
ルールで扱っていた。このリポジトリの地の文は `MAP_B`・`OPEN_TEXT_MAX`・`__derived` のような
snake_case/dunder な識別子が大量にあるため、直す前は **`"MAP_B と MAP_A"` が
`MAP<em>PRIVATE と MAP</em>DEV` に化けていた**（実測件数: GRAPH_CONTRACT.md 5 件・
NOTES.md 1 件）。直し方: `_`/`__` は直前の文字が英数字なら opener にしない・直後が英数字なら
closer にしない（`renderInline` 内、`isWord()` によるガード）。`*` は従来どおり
制約なし。回帰は `verification/markdown.test.mjs` に3例（`MAP_B と MAP_A`・
`snake_case_name_here`・`__XSS_SCRIPT_RAN`）を固定してある。

**② tight/loose リストの判定を持たないと、GitHub とは似ても似つかない見た目になる。**
最初の実装は `<li>` の中身を常に `<p>` で包んでいた（CommonMark 用語でいう常に loose）。
GitHub は項目間に空行が無い tight list を `<p>` なしで詰めて描く。実測: 直す前は
**NOTES.md 36/36・GRAPH_CONTRACT.md 226/226・README.md 33/33 の `<li>` が `<p>` 入り**
（3 ファイル合計 295/295）。直し方: `parseList` が項目間の空行の有無（および項目内で空行を挟んで
複数ブロックになっているか）を見て `loose` フラグを立て、`loose` のときだけ `<p>` で包む
（`blocksToHtmlTight`/`paragraphInlineHtml`）。

この2件を直す過程で見つけた**別の2つの副作用**（同じ「素朴な実装がハマる」パターンなので
合わせて記録する）:
- 空行を挟んだ次の行が「表の区切り行の直前の見出し行」のような**リストの外側の内容**である
  場合、空行を「項目間の区切り」と誤認して list 全体を loose にしていた（リストの直後に
  空行→表、という普通の文書構造で誤爆する）。直し方: 空行の直後が「同じ種類の兄弟リスト項目」の
  ときだけ loose にする（それ以外は単にリストが終わるだけ）。
- `| を含む地の文`（例: 本文中の `arc1|arc2`）が段落を分断していた（表の開始判定を
  「`|` を含む行なら何でも」にしていたため）。直し方: 段落収集ループは「次の行が区切り行のとき
  だけ」表として切る——`isNewBlockStart` からは表の判定を外し、段落ループ側で個別に見る。

### 35.4 安全性（§12.4 との対応・最重要）

**方針**: 「認識した記法だけを自分で組み立てる」。地の文はすべて `escapeText()`（`&` は既存の
実体を壊さないよう実体でない `&` だけをエスケープ・`<`/`>` は常にエスケープ）を通し、
認識できない `<...>` はリンク/画像/自動リンクのどれにも該当しなければ地の文として流す
（＝生 HTML を一切素通りさせない）。属性値（href/src/alt/title）は `escapeAttr()` を通す。

**URL の検査**（`sanitizeUrl()`）: 許可するスキームは `http` / `https` / `mailto` と
「スキーム無し」（相対パス・フラグメント）のみ。`javascript:` / `data:` / `vbscript:` 等は
問答無用で拒否する。制御文字混入（`jav\tascript:` のような亜種）も拒否する。危険と判定した
リンクは `<a>` にせず地の文として出し、危険と判定した画像は `<img>` にせず地の文として出す。

**HTML 実体参照でのスキーム難読化**（`java&#115;cript:` 等）への耐性: `sanitizeUrl` の正規表現は
文字どおりの `:` しか見ないため、実体表記のコロンは「スキーム無し」の扱いですり抜け得るが、
最終的に `escapeAttr()` が href/src の `&` を必ず `&amp;` へ変換してから埋め込むため、ブラウザの
1パスの実体デコード（非再帰）では `&amp;` → `&` の1段しか戻らず、その後ろの `#115;` は
新たな実体として再解釈されない。結果、属性値としては `java&#115;cript:...` という
無害な文字列のまま残る（危険スキームとして成立しない）。`baseUrl` があれば、そもそも
`resolveUrl()` の時点で `http(s):` の相対パスへ解決されるため、この経路の方が先に無害化される。

**§12.4 の例外との対応**: §12.4 は「取得した内容を `innerHTML` に入れない」と定めるが、
`.md` に限り `renderMarkdown()` の戻り値だけを `innerHTML` へ渡す（唯一の例外・§12.3/§12.4 に
明記済み）。取得した生テキストそのものを `innerHTML` に渡すことは、`.md` を含め一切ない
——渡すのは「認識した記法だけを自分で組み立てた」文字列であり、これは
「自前でエスケープしてから組む」という §12.4 の元々の意図の範囲内。

**検査**: `verification/markdown.test.mjs` の「安全性」節（21件）が、生タグ・`on*` 属性・
危険スキームの href/src が**1つも現れない**ことをタグの集合として判定する（部分文字列一致
ではなく、開きタグと属性を拾う簡易パーサで判定——エスケープされた `&lt;script&gt;` を
誤検出しない一方、属性値に紛れた危険文字列も見落とさない）。対象: 生 `<script>`/`<img onerror>`/
`<iframe>`/`on*` 属性全般・`javascript:`（大小文字混在・前後空白・タブ混入）・`data:`・
`vbscript:`・実体参照によるスキーム難読化（2パターン）・属性への引用符混入（href/alt/title の
3方向）・コードブロック内の生 HTML（文字として出るのが正しい）・対照群（相対リンク・https・
強調・表・引用が誤爆しない）。独立検証（コーディネーター）でも同じ観点のフィクスチャで
再測定済み: タグ総数 97、出現したタグ種は許可リストの範囲内のみ、禁止タグ 0・`on*` 属性 0・
危険スキームの href/src 0 件。

### 35.5 相対リンク・相対画像の解決

`renderMarkdown(src, { baseUrl })` の `baseUrl` に「その md 自身の絶対 URL」（`target.url`）を渡す。
相対な href/src は `new URL(raw, baseUrl)` で解決する。解決できない・`baseUrl` が無い場合は
生のまま「リンクとして」出す——画像だけは例外で、解決できない画像は壊れた画像アイコンにせず
`<a>` にフォールバックする（要件5）。

実地確認（実ファイル・`verify.mjs` §35 実データ節）: `notes/meta/PORTFOLIO.md` が持つ
`![Portfolio](../../docs/portfolio/portfolio.svg)` が
`{BASE}/docs/portfolio/portfolio.svg` へ実際に解決され、`naturalWidth/Height > 0`
（壊れたアイコンではなく実際にデコードされて表示される）ことを確認した。同じファイル内の
相対リンク（同じ svg への `[SVGファイルを直接開く](...)`）も同じ URL へ解決される。

`.svg` 自体は本作業の対象外（既存の `OPEN_IMAGE_EXTS` 経由、変更なし）。サンプルリポジトリに 58 件あり、
`docs/portfolio/portfolio.svg` を md を介さず直接開いて `naturalWidth/Height > 0`
であることも確認した（ユーザーが「私は未確認」と明記していたため、ここで確かめた）。

### 35.6 §12.5 との整合 — 切り詰め（truncated）の扱い

§12.5 は表示を先頭 `OPEN_TEXT_MAX`（200KB）に制限する。**バイト境界で切ると、末尾の
コードフェンスが未閉鎖のまま・マルチバイト文字が壊れたまま（U+FFFD）になり得る**——
実測2件（`docs/reference/system_development/Universal_System_Development_Framework.md`
404KB・`Specification_Builder_Prompt.md` 290KB）はどちらも 200KB で切ると必ずコードフェンスが
奇数個（未閉鎖）かつ UTF-8 マルチバイト境界の途中で切れる。

**`renderMarkdown` 側**（`opts.truncated: true` のとき）:
- 末尾の（改行で終わっていない）行を丸ごと落としてから解釈する——バイト境界で壊れた残骸を
  そのまま描画しない。
- 未閉鎖のフェンス付きコードブロックは EOF で暗黙に閉じる（例外を投げない・残りを飲み込まない
  ——EOF までの内容はそのままコードとして描き切る）。表・見出し等、他の記法が壊れた形で
  残ることはない（最後の不完全な行を落とした後は、通常のブロック解釈がそのまま効くため）。
- 末尾に `<p class="de-md-truncated">…(以下略)</p>` を足す。
- `props.preview`（抽出時の抜粋）経由のテキストには `truncated` を渡さない——バイト境界の
  保証が無い別の切れ方（抽出時に決めた任意の長さ）のため、末尾行を落とす根拠が無い。

**`editor.js` 側**（`truncated` を渡す判定・2026-09-21 に発見・修正した既存欠陥）:
最初の実装は `res.status === 206` だけで「切れた」と判定していた。Range に応えるサーバ
（静的ホスティングを含む）は、要求した Range がファイル全体を覆っていても
206 を返すため、**表示上限より小さいファイルでも「先頭 200KB のみ表示」という嘘の注記が
毎回出ていた**（実測: 18KB の `NOTES.md`）。さらに、切り詰めたかどうかの判定に
`text.length > OPEN_TEXT_MAX` を使っていたが、`text.length` は文字数・`OPEN_TEXT_MAX` は
バイト数で、日本語中心の md では実際に切れていても `truncated` が `false` のままになり、
**壊れた末尾（U+FFFD）がそのまま画面に出ていた**（実測: 404KB の
`Universal_System_Development_Framework.md` を開くと末尾が
`…MSM（状態遷移図）の時間�` のように表示された）。

直し方: 一次情報を `Content-Range`（`bytes <start>-<end>/<total>`）の総バイト数にした
（`totalBytes` と `gotBytes` を比較し、`gotBytes < totalBytes` のときだけ `truncated`）。
Range 非対応で 200 が全文を返した場合の保険として、そのときだけ `text.length > OPEN_TEXT_MAX`
のフォールバック判定を残す。注記も固定文言をやめ、「全体 N のうち先頭 M のみ表示」と
実数（`Content-Range` の値）で出す。

**検証結果**（ブラウザ実画面・修正後）: 18KB の `NOTES.md` は注記なし・`.de-md-truncated` なし。
404KB のファイルは「全体 404 KiB のうち先頭 200 KiB のみ表示」の注記と `.de-md-truncated` が
出る。プレビュー本文の U+FFFD は両方とも 0 件（ソース面には残るが、そこは生テキストをそのまま
見せる場所なので正しい）。検査は `verify.mjs`（新設 29b）に実ファイルで2本固定した:
① 表示上限より小さい md を開いても注記が出ないこと、② 200KB 超の日本語 md で
`.de-md-truncated` が出て本文に U+FFFD が含まれないこと。どちらも修正前は実際に落ちることを
確認済み。

### 35.7 可搬性

サンプルリポジトリ固有のパス・語彙は `src/markdown.js` に一切無い（純粋な文字列変換）。`editor.js` 側の
`isMarkdownTarget()`（拡張子判定）・`renderMarkdownPreview()`（トグルの組み立て）も、
ノードの `path`/`url` としか関わらず、どのリポジトリの `.md` でも同じように動く。
色は `src/theme.css` の `.de-md` 系ルールがすべて既存のテーマトークン（`--de-ink`/`--de-soft`/
`--de-grid`/`--de-accent`/`--de-panel`/`--de-fill-alt`/`--de-mono` 等）参照で、直書きは無い
——light/dark 両対応（`:root[data-theme="dark"]` の切替）が自動で効く。

### 35.8 検査

- `verification/markdown.test.mjs`（Node・依存ゼロ・79件）: 記法ごとの変換（見出し・強調・
  コード・リスト tight/loose・表・引用・リンク/画像/自動リンク・相対解決・エンティティ保持・
  切り詰め）と、安全性（21件）。
- `verify.mjs` g14a に §35 の確認を追加（n-text = README.md を開くとプレビュー既定で `<h1>` が
  実際に描かれること・ソース切替で生テキストが見えること）。
- `verify.mjs` 新設 29b（実データ・5項目）: ① 小さい md で誤った切り詰め注記が出ない、
  ② 200KB 超の日本語 md で正しく切り詰め判定される（U+FFFD 無し）、③ 実在する相対画像/リンクが
  解決されて実際に描画される、④ 表・コードブロック・見出しが実ファイルでレンダリングされる、
  ⑤ `.svg` が実際にデコードされて表示される（既存動作の確認・無変更）。§12.4 のハードゲート
  （開く操作でプロジェクトが1バイトも変わらない）も md/svg の open で再確認。
- 全検査スイート: `layout_algos` 140 / `extract` 120 / `markdown` 79（新規） / `bootstrap` 43 /
  `busbar` 40 / `apply` 34 / `public_sync_guard` 11 / `externals_freshness` 11 /
  `scope_subsystems` 9 = 計 487、全通過。`verify.mjs` は **250/250 全通過**（§35 の追加で
  242 → 250 に増えた）。§34.7 に記録した `ac0cef2` 由来のクラッシュは**この時点では再現しない**
  ——執筆時点ではまだ残っていると考えて「§35 の新規アサーションは個別実行で確認した」と
  書いていたが、混み合っていた `verify.mjs` のプロセスを整理したうえで単独実行したところ
  最後まで完走した。**同じ 250/250 が 2 回連続で出ること、その間バンドルの md5 が
  `8903ade5` のまま変わらないことを確認している**（測定中に的が動いていないことの担保）。
  合わせて node スイートと合計 **737 件**。

## §36 外部サービスとの関係を証拠から見つける — 2026-09-21

実装: `bin/lib/externals_discovery.mjs`（発見エンジン）・`bin/rules/service_catalog.json`（汎用
カタログ）・`bin/discover_externals.mjs`（既存プロジェクト向け CLI）・`bin/bootstrap.mjs` の
EXTERNALS ステージ（新規プロジェクト向け面談）・`bin/extract.mjs`（`dropIsolated`、載らなかった線
の計数、死んだ関係規則の警告、カテゴリ、`~ext` 根、`includeExternals`）・`bin/rules/project.json`
（サンプルリポジトリへの配線例）。検査: `verification/externals_discovery.test.mjs`（38件）・
`verification/externals_bootstrap.test.mjs`（28件）。

§36.1〜36.9 が初版（証拠から候補を出すところまで）、§36.10〜36.12 が
**人が答えた内容を図に落とすために後から足した 3 つの軸**（カテゴリ／人の宣言／集約）、
§36.13 が**URL を 1 つも書かない依存マニフェスト**（発見の穴を 1 つ埋めたもの）。

### 36.1 何を解くのか

難しいのは名前の発見ではなく、「使っている」と「言及しただけ」の区別。リポジトリの中には
外部サービスの名前が、本当に依存しているから出てくる場合（CI が叩く・パッケージマニフェストが
指定する）と、単に文章として言及しているだけの場合（リサーチのソース、比較検討の対象、雑談）の
両方が混ざって出てくる。AI にやらせるのはこの**分類**であって、外部通信はしない（§12.4）ので、
分かるのはリポジトリに書いてあることだけ——サービスが実在するか・稼働しているかは検証できない。

### 36.2 関係の語彙

`publishes` / `depends` / `hostedOn` / `sellsOn` / `cites` の 5 つ。矢印は必ず「このリポジトリ →
外部」の向きに引くので、語もその向きで読んで正しいものを選ぶ。最初は `hosts`/`sells` としていたが、
その向きで読むと「このリポジトリがホスティング事業者をホストする」「このリポジトリがマーケットプレイスを売る」になってしまい、
実際の関係（ホスティング事業者がこのリポジトリをホストする／マーケットプレイスでこのリポジトリの何かが売られる）と逆に読めるため、
`hostedOn`/`sellsOn` に改名した。

### 36.3 証拠の種類と重み

`ci-secret`(100) > `ci-action`(90) > `manifest-dep`(70) > `config-url`(50) > `doc-url`(30) >
`prose-name`(10)。重み 70 が「確度・高」の境界で、そこから上は機械が単独で断言してよい範囲、
それ未満は人に見せて判断してもらう範囲、という区切りにしている。

実測で見つけて直した誤りを、数値つきで残す:

- **`config-url` を 70（高）に置いていた** → リサーチ元 URL を並べた `.yaml` が設定ファイルに
  見え、`codezine.jp` `forbesjapan.com` `mit.edu` `technologyreview.com` 等の**引用元が軒並み
  依存に化けた**。`config-url` は 50 に下げ、doc/config の URL は「動作に関わるかもしれない」
  止まりとした。
- **`secrets.X` を CI 以外でも拾っていた** → 発見エンジン自身のコメントに書いた
  `secrets.QIITA_TOKEN` という文字列が、検査対象として読まれた際に「最強の証拠（ci-secret）」
  として挙がってしまった。
- **ロックファイルから他人の funding を拾っていた** → `package-lock.json:1502` の
  `patreon.com/feross`（第三者作者への寄付リンク）を「確度・高の課金導線」と誤認した。URL 側
  （③ URL 抽出）を塞いだあとも、散文名の抽出（④ prose-name スキャン）が同じロックファイルを
  別経路で読んで復活させており、それは回帰チェックが捕まえた。ロックファイルは登録所
  （`registry: true`）の URL だけを `manifest-dep` として拾い、それ以外の URL・散文名の抽出からは
  ロックファイルを除外している。
- **ありふれた英単語をエイリアスにしていた** → `medium` が `"priority:medium"` や
  `medium: "歴史的…"` を拾い、証拠が **123 件 → 1 件**になった（残る 1 件は別名由来ではなく
  文書中の実 `medium.com` URL＝正しい証拠）。`lambda` は Python の無名関数に当たっていた。
- **予約 TLD をホスト単位で列挙していた** → `elsewhere.test` が漏れた。RFC 6761/2606 が予約する
  TLD ごと無視する方式に変更した。
- 本文中の `<https://...>` という**書き方の説明**から `.` を候補に立てていた（該当箇所は自動
  リンクの表記例を述べているだけで、実在の URL ではない）。

### 36.4 URL の無いサービス

実測の一例: **あるサービスは URL が 1 件も無く、散文の言及だけ**だった。
URL 抽出だけの実装では、こうしたサービスは丸ごと落ちる。だから散文の別名（エイリアス）も見るが、そこは
カタログの網羅性に依存する——カタログに載っていない名前は拾えない。したがって面談（`bin/bootstrap.mjs`
の EXTERNALS ステージ）は、候補が 0 件であっても必ず最後に「他に外部サービスはありますか」と聞く。

### 36.5 確定しないこと

発見エンジンが返すのは候補と証拠（ファイル名・行番号・原文の断片）だけ。採否と関係の種類は人が
決める。`--yes`（無人実行）は外部サービスの候補を**何も追加しない**——rules に書き込まれるのは
人が見た候補だけ。既に `rules.externals` に載っている相手は候補から外す（同じものを二重に聞かない）。
除外されたファイルは、名前も中身も候補・証拠として出さない（§13/§27 の除外原則と同じ扱い）。

### 36.6 図（External Interfaces）

System Overview には混ぜず、別図にする。混ぜると箱が増えて Overview の混雑が戻る。
`dropIsolated` で、外部と 1 本も繋がらない箱を図から落とす（外部 5 件時点の実測: 候補 21 箱 →
**13 箱**、6 箱を除外。線は 11 本。外部 16 件・カテゴリ帯つきの現在は **21 箱＋帯 10・線 20 本・
エッジラベルの重なり 0**）。

- **帯は層ではなくカテゴリで作る**（`layerBy: "tag:layer:"` に §36.10 のカテゴリ由来タグを食わせる）。
- **並べる向きは TB**。最初 LR にしたら、カテゴリ 1 つが 1 列になって **9 列**に割れ、箱が細くなり、
  線が図の下端の 1 本の背骨に集まって**どの箱とどの箱が繋がっているのか読めなくなった**。
  カテゴリは数が多く（8）中身が少ない（1〜5 件）ので、列に割るより行に積むほうが合う。

### 36.7 黙って消えないようにした 2 か所

このプロジェクトで何度も出た「幾何の検査は緑なのに意味が落ちている」形が、ここでも 2 か所出た。

- **端点がどの箱にも属さない線は、図から静かに消えていた。** 実測で `package.json` → npm
  registry への依存が 1 本まるごと落ち、**抽出器のログは `depends=3` と言うのに、図には 2 本
  しか出ない**状態だった。対処として、載らなかった線の件数を警告とキャプションに出すようにした。
  ただし数えるのは `boxes:"scopes"` の図（＝箱の単位を人が宣言したスコープに固定する図）だけ
  ——top-N で箱を選ぶ図では、選ばれなかった箱が端点になるのは設計どおりの間引きであり、ここを
  区別せずに数えたら `outputs_auto` が「169 本落ちている」と言い、設計どおりの間引きを欠陥のように
  見せてしまった。
- **1 本も線を作れなかった関係規則は、黙って何もしないままだった。** 面談は証拠の行をそのまま
  pattern として書き取るので、例えば `uses: cloudflare/pages-action@v1` から作った規則は、
  バージョンが `@v2` に上がっただけで一致しなくなる。対処として、規則が 0 本しか線を作らなかった
  場合に理由を「match に当たるファイルが無い」「ファイルはあるが行が変わった」に分けて言うように
  した——理由が分からないと直しようがないため。

### 36.8 project への配線

最初は機械可読な証拠がある外部だけを入れ、確度が中〜低の候補は**人が見て決めるまで入れない**（§36.5 の約束）。
人が面談に答えたら、その分を `externals`・関係規則（証拠に当たる `match`/`pattern` を持つもの、または §36.11 の `declared: true`）として足す。
スコープの include には、そこから出る依存の根拠になるファイル（ルート直下の依存定義等）も含める——含めないと、その関係は §36.7 の
「端点がどの箱にも属さない」ケースになり、図から落ちる。

### 36.9 可搬性

`bin/rules/service_catalog.json` は汎用のカタログで、特定リポジトリの事情は書かない
（サンプルリポジトリ固有のサービス・URL・語彙は載せない）。検査（`verification/externals_discovery.test.mjs`・
`verification/externals_bootstrap.test.mjs`）は合成フィクスチャで書く——道具のテストに対象
リポジトリの事情を焼き込まない。

### 36.10 カテゴリ ── 関係とは別の軸

ユーザーの指摘は「公開先とか費用処理、DB 管理とか、ほかにも汎用的なグループをつくれないか」だった。
これは §36.2 の関係語彙では出せない。**関係は「repo が相手に何をしているか」で、カテゴリは
「相手が何であるか」**——別の軸なので、別のフィールドにする。

`bin/rules/service_catalog.json` に `categories[]`（**8 件**）を置き、`services[]`（**38 件**）は
全件が `category` を 1 つ持つ:

| key | 意味 | icon | 層タグ |
|---|---|---|---|
| `publishing` | 公開先 | `broadcast` | publishing |
| `commerce` | 費用処理・売上 | `credit-card` | commerce |
| `hosting` | 配信・実行基盤 | `server` | hosting |
| `registry` | パッケージ登録所 | `package` | registry |
| `ai` | AI サービス | `brain` | ai |
| `identity` | アカウント・認証 | `id-badge-2` | identity |
| `data` | データ保管 | `database` | data |
| `reference` | 引用元 | `book` | reference |

- カテゴリは `~ext/<key>`（サービスの根）にだけ **icon と `layer:` タグ**として乗る。
  配下のパス（`~ext/x/app_a_dev` 等）には乗せない——同じアイコンが入れ子で二重に出るため。
- `layer:` タグが乗るので、既存の `layerBy: "tag:layer:"`（§32 の帯）がそのまま使える。
  **カテゴリのために新しい帯の仕組みを足していない**のが要点で、カテゴリは「層の名前を供給する側」に
  徹している。
- 面談（`bin/bootstrap.mjs`）は、サービスを採用するたびにカテゴリを聞く。カタログにある相手は
  カタログの値を既定として提示する。

### 36.11 証拠の無い関係を人が宣言する（`declared: true`）

§36.4 の続き。URL の無い外部サービスのように**リポジトリに URL が 1 件も無い相手**は、`match`/`pattern` を
どう書いても線にならない。しかし人は「使っている」と知っている。そこで関係規則に
`declared: true` を置けるようにした:

- `match`/`pattern` を**書かない**（書いてあっても読まない）。抽出のたびに無条件で解決される。
- 出来た線は `props.provenance: "human"` を持つ。**機械が見つけた線と、人が言った線は、
  グラフの上で区別できなければならない**——さもないと「証拠から出た」という §36.3 の重みの話が
  嘘になる。
- §36.7 の「一致するファイルが 0 件」という警告は `declared` には出さない。当たるファイルが
  無いのはこの種の規則では異常ではなく、仕様だから。代わりに**この規則に固有の失敗**——
  `from`/`to` の相手そのものが解決できない——を警告する（`from/to を解決できませんでした`）。
  規則ごとに「何が壊れたと言えるのか」は違うので、警告も規則の種類ごとに変える。
- 証拠ベースの辺には `props` を付けない。だから**無印＝証拠から来た**と読める。

例: 投稿先サービスへの `publishes` が 4 本、アカウント登録先への `depends` が 1 本
（公開先ではなく認証の依存）、github への `hostedOn` が 1 本
（リポジトリ自身の置き場所。Actions から API を叩く `depends` とは別の関係）。

### 36.12 Overview では 1 箱にまとめる（`~ext` 根と `includeExternals`）

**先に間違えた形**: 「外部は別図にするから Overview は混まない」と書いた。だが
`includeExternals: true` は**全部の外部を引き込む**ので、外部が増えるたびに Overview が膨らむ。
図を分けたことと、Overview が何を引くかは、別の設定だった。実測 2 回とも悪化している——
外部を 3 件から 8 件へ増やしたときに Overview が **箱 19・エッジラベルの重なり 4** になって
§34 の可読性チェック（g19c）が落ち、さらに面談で公開先が増えたときには
**箱 15 → 21・重なり 4 → 14**（`bin/rules/project.json` の `_comment_includeExternals` に記録）。

直し方は 2 段階:

1. `includeExternals` に**配列**（関係の種類での絞り込み）を受けられるようにした。
2. それでも「どれを残すか」を人が決め続けることになるので、`"aggregate"` を足した。

`"aggregate"` は、全サービスの親になる根 **`~ext`（External services）** だけを選ぶ。
線は `ownerIn` の親たどりで自然に根まで集まるので、**集約のための特別な処理を書いていない**
（§7 のリフティングがそのまま効く）。

実測（`overview_auto` を flat・全ビュー走査で計測）:

| | 箱 | エッジラベルの重なり |
|---|---|---|
| 外部を全部並べた版（`includeExternals: true`・当時の記録） | 21 | 14 |
| `"aggregate"`（現在・2026-09-22 再測） | **12**（＋帯 4） | **0** |

⚠ **`~ext` 根に `description` を書いてはいけない。** 一度書いて `extract.test.mjs` が 119/120 に
落ちた。`--no-descriptions`（説明を一切出さない指定）は「`description`/`source`/`basis` のキーが
どこにも無い」ことを契約にしており、根に固定文を持たせると**無条件でそれを破る**。名前
（External services）だけで意味が通るようにしてある。同じ理由の注意書きを `bin/extract.mjs` の
該当行にも置いた。

### 36.13 URL を 1 つも書かない依存マニフェスト（2026-09-25）

§36.3 の `manifest-dep` は当初「**ロックファイルの中に出てくる登録所の URL**」だけを証拠にしていた。
`package-lock.json` が 1 依存ごとに `registry.npmjs.org/...` を書くので、それで足りると思っていた。

**実測（ある大きなソルバ実装を図に反映する作業で発覚）**: サンプルリポジトリは
`tools/solver_x/requirements.txt` に `capytaine==3.0.0` 以下 9 件を固定しているのに、
**PyPI は候補にすら挙がらなかった**。requirements.txt は名前の列で、URL が 1 行も無いためで、
URL を数える経路では**永久に**見つからない。同じ穴が `Pipfile` / `pyproject.toml` /
`Cargo.toml`（および `[dependencies]` を書くだけの形式すべて）に開いていた。

> **「URL が無い＝外部との関係が無い」ではない。** これは §36.4（URL が 1 件も無い相手は散文から
> 拾う）と同じ誤りの、別の入口だった。§36.4 では相手の**名前**が文章に出るので拾えたが、
> 依存マニフェストでは出るのは**依存の名前**で、登録所の名前はどこにも書かれない。
> 書かれていないものは、**ファイルの名前**から特定するしかない。

カタログに `depManifests` を足した（`{ file, service, dep }`）。ファイル名で登録所を特定し、
`dep` に当たる行が 1 行でもあれば「その登録所に依存している」という証拠 1 本を立てる。設計の線:

- **ファイル名だけで判定する**（パスは見ない）。どのプロジェクトのどの階層に置かれていても効く。
- **`dep` に当たる行を必須にする**。依存が空の manifest（雛形だけの `pyproject.toml`、
  `dependencies: {}` の `package.json`）で依存をでっち上げないため。
- **指すのは `registry: true` のサービスだけ**。検査がこれを強制する。
- **名前の側は一切解釈しない**。依存パッケージ名は**第三者の名前の塊**なので、そこから別の
  サービスを推測しない（§36.3 でロックファイルの funding/homepage を落としたのと同じ理由）。
  requirements.txt は `lockfiles` にも入れたままにしてあり、別名照合は当たらない。

サンプルリポジトリへの反映: `rules.externals.pypi` と `depends` 3 本（`solver_x` / `hull_c` /
`app_a_dev` → `pypi:packages`）。

## §37 接地枠は、メンバーでない箱に 1px も重ならない（2026-09-22）

実装: `src/model.js` の `clampPadToObstacles()`・`src/renderers/flat_svg.js`（`groupRect`）。
検査: `verification/verify.mjs` の §37 実データ回帰。

### 37.1 何が起きていたか

ユーザーの指摘は「リポジトリの範囲がおかしい」。**「ここまでがこのリポジトリ」を表す枠
（`kind: 'container'`）に、メンバーでない外部の箱が食い込んでいた**（実測: `externals_auto` の
枠が `~ext/*` の **8 箱**に水平 **23px** ずつ重なっていた）。

原因は枠の描き方: メンバーの外接矩形＋余白（pad 110）をそのまま矩形にしていたので、
**余白が隣の列の非メンバーまで届いていた**。枠の中に入っていない箱が枠の中に見える——
枠の意味そのものが壊れる種類の欠陥で、幾何の検査は 1 件も落ちていなかった。

### 37.2 決めたこと

**枠は「ここまでが自分の持ち物」を表すので、メンバーでない箱には 0px も重なってはいけない。**

直し方は「4 辺を独立に詰める」:

- ある辺の外側に非メンバーの箱があるときだけ、その箱の手前までその辺の pad を詰める。
- 詰めるのは食い込みが起きている辺だけ。**反対側・直交する辺の pad は変えない**
  （隣に何も無い側は今までどおりの余白のまま）。
- 矩形どうしの分離定理により、x 軸か y 軸のどちらか一方で重なりが無ければ 2 つの矩形は交わらない。
  だから障害物 1 つにつき、4 辺のうち「実際にその向きにある」辺を **1 つだけ**詰めれば足りる。
  複数の候補があるときは**縮み幅が最小で済む辺**（＝最も緩い制約）を選ぶ。
- **pad を一律に縮める近道は取らない**。pad は「枠と中身の余白」という意味を持っているので、
  隣に何も無い側まで詰めると、直した覚えのない場所の見た目が変わる。
- メンバーの生矩形自体と x/y 両方で重なっている箱は、pad をいくら詰めても解決しない
  （レイアウト側の責務）。その場合は何もしない。

`clampPadToObstacles()` はサンプルリポジトリ固有の名前も個数も参照しない。他プロジェクトのグラフでも
そのまま効く。

## §38 図のキャプションを ⓘ に畳む ── 説明の本籍は右ペイン（2026-09-22）

実装: `src/renderers/renderer.js` の `captionBadge()`（flat / iso の両方から呼ぶ）・
`src/renderers/flat_svg.js` / `iso_svg.js`・`src/theme.css`・`src/editor.js` の
`renderViewSummary`。

### 38.1 何が起きていたか

自動生成の図には `meta.caption`（「自動生成：宣言されたスコープ…」等）が常時表示の `<text>` として
図の下に描かれていた。図が 12 枚あるので**どの図を開いても下に注釈が出る**。ユーザーの指摘:
「見苦しいので、もしコメントを入れるならアイコンボタンを入れて、それを押すと表示されるように
しましょう。基本的には…プロパティのところに Description をつけて、そこに書くべき」。

### 38.2 決めたこと

**説明の本籍は右ペインのプロパティで、キャンバス側は「その場で思い出すための補助」に格下げする。**

- 右ペイン（`renderViewSummary`）に `説明` 行を足す。長文なので 1 行の `summaryRow` ではなく
  折り返す段落にする（`.de-caption-row .de-inspsum-v { white-space: normal }`）。
  流し込みは **`textContent` のみ**（§12.4 の不変条件——プロジェクト JSON の文字列を
  `innerHTML` に入れない）。
- キャンバス側は ⓘ ボタン 1 つ。押すと本文が開き、もう一度押すと閉じる。既定は畳んだ状態。
  ホバー用に `<title>` も入れる。

### 38.3 実装で外せない点

- **flat と iso で 1 つの関数を共有する**（`renderer.js` の `captionBadge`）。同じ挙動を 2 か所に
  書くと、片方だけ直る。
- **`ev.stopPropagation()` が要る。** キャンバスの背景クリックは「選択解除」なので、入れないと
  ⓘ を押した瞬間に開いて閉じる（クリックが背景まで抜ける）。
- 開閉は `.de-open` クラスの付け外しと CSS の `display` だけで行い、DOM を作り直さない。
  `aria-label` は開閉に合わせて書き換える。キーボードは Enter / Space。
- SVG の `<text>` は折り返さない。**だから開いても長い説明は 1 行になる**——これは欠陥ではなく、
  「本籍は右ペイン」という分担の裏返し。ここを折り返したくなったら `foreignObject` ではなく
  右ペインを読ませること。

## §39 上部クローム ── 出すのは「今どこにいるか」であって、開いた履歴ではない（2026-09-22）

実装: `src/editor.js`（`buildProjectLabel` / `buildIconBar` / `refreshChrome` / `shortProjectName` /
`mountRenderer`）・`src/theme.css`。検査: `verification/verify.mjs` の §39（5 件）と g7。

ユーザーの問い:「右上に書いてある『sample_repo- 』って何ですか？ **ここに書くのが適切ですか？**」
「フッターに書いてある『iso は〜』は？」、続けて
「**こんなに開いたものの履歴を表示する意味がわかりません。何のメリットがあるんでしょうか？
SAMPLE だけでいいんじゃないですか？**」。

### 39.1 パンくずは重複だった

出ていたのは `サンプルリポジトリ— repository structure map › System Overview (auto, by scope)`。
「今どこにいるか」は、**これ以外の 3 か所がすでに示している**:

| 状況 | どこに出ているか |
|---|---|
| 通常のビュー | 左 VIEWS ツリーが現在の行を強調（`de-navrow.current`） |
| 掘った先（§7.4 の仮想ビュー） | **キャンバスに、掘ったノード名のラベル付きの枠**が描かれる（`nested~<id>` の label ＝ そのノードの `name`） |
| 戻る | **←** ボタン |

⚠ **私は一度、誤った理由でこれを残した。**「仮想ビューは VIEWS ツリーに出ないので、
ドリルダウン中の現在地はパンくずにしか出ない」と書いたが、**キャンバスに枠とラベルが出ている
ことを勘定に入れていなかった**。ツリーだけを見て「他に無い」と結論したのが誤り。
加えて `— repository structure map` の部分は一度も変わらない＝情報量ゼロ、
履歴（`›` の連なり）は戻るのが ← 1 つである以上、読む理由が無い。

**残すのはプロジェクトの短い名前 1 個だけ**にした。これが効くのは「複数のプロジェクト
（別の graph JSON）を行き来していて、今どれを開いているか」を確かめるときだけ。

### 39.2 置き場所: ヘッダ最上段の右端（専用行を作らない）

制約は 3 つ。

- **行を増やさない。** 専用行はキャンバスの高さを**常時**削る（実測: ヘッダ PC 89px → **70px**、
  携帯 115px → **97px**）。一度その行を作ってユーザーに「画面が小さくなるのでいまいち」と
  指摘され、撤回した。
- **その行の他の要素より後ろ（`margin-left: auto`）。** 名前の幅が変わっても
  **メニューやボタンの横位置が動かない**。押す場所は覚えて使うものなので動かしてはいけない。
- **閲覧専用パッケージでも出す。** メニューバーは `mode: 'edit'` でしか作らないので、
  そこだけに置くと閲覧側が空白になる（旧実装の穴）。

満たす置き方は「**ヘッダの最上段の右端**」で、編集時はメニューバー（Help の右）、
閲覧時はアイコンバーへ落とす。**段が違うだけで、右端という位置は変わらない。**

⚠ 一度アイコンバーの右端に置いたが、ユーザー判断で**もう一段上**へ移した
（「プロジェクト名ももう一段上にあげましょう」）。いちばん上＝いちばん目に入らない場所でよい、
という判断で、これは §39.1 の「名前は常に真で、読む頻度は低い」という性質と一致している。

§18 の来歴バッジ（`自動 N ／ 手描き N`）も**同時に撤去した**（§18.1 を参照）。
バッジが残っていた頃は「名前の**手前**に置く」必要があった——後ろだと名前が右端に張り付いて
いるぶんはみ出し、`flex-wrap` で 2 行目に落ちて行が増えたため。撤去でこの制約も消えた。

### 39.3 短い名前の切り出し（`shortProjectName`）

`project.title` は `サンプルリポジトリ— repository structure map` のように **名前 — 副題**で書かれることが
多い。副題を出すと携帯では `max-width` に負けて**名前まで切れる**（実測: 表示が「サンプルリポジトリ—」だけ
になっていた）。最初の区切りまでを名前として採る。

- 区切りは em/en ダッシュ・縦棒・空白付きハイフン（**前後に空白を要求**＝`e-mail` を割らない）と
  コロン（前の空白は要求しない＝`名前: 副題`。ただし**後ろの空白は要求**＝`10:30` を割らない）。
- 区切りが無ければ題名をそのまま返す。**`title` の書き方を強制しない。**
- 全文は `title` 属性（ホバー）で読める。
- ⚠ **迷ったら割らない側に倒す。** 割らなければ題名がそのまま出るだけ（＝従来どおり）だが、
  割りすぎると名前の一部が消える。

### 39.4 「iso はビュー専用」をステータスバーから投影ボタンへ

`mountRenderer` が flat 以外の投影のたびにステータスバーへ出していた。要約図の既定投影は 2.5D
なので、**開いた瞬間に出て次の操作まで消えない**。

- 一番よく使う画面でステータスバーが常時占領される。**本当のメッセージが出ても、前のものと
  区別が付かない**——ステータスバーは「今やった操作の結果」の場所で、常駐の注意書きが座る所ではない。
- 既定はロック ON（§15）なので、**flat でも幾何は編集できない**。「やろうとしていないことの制限」を
  先回りして言っていた。

投影ボタン（2D / 2.5D / 3D）の `title` へ移した（`2.5D 投影 — 見るための投影（箱を動かすのは 2D で）`）。

**一般化**: 常に真である性質は tooltip（＝選ぶ場所）へ、その操作の結果はステータスバーへ。
ステータスバーに常駐する文言を足したくなったら、それは置き場所を間違えている合図。

### 39.5 一般化: 表示を足す前に「他のどこに出ているか」を数える

この節で削った 3 つは、どれも**善意で足した表示**だった。削った理由は 2 種類ある。

| 削ったもの | なぜ要らなかったか |
|---|---|
| パンくず（開いた図の履歴） | **重複** — VIEWS ツリーの強調・枠のラベル・← が既に示していた |
| 「iso はビュー専用」の常駐表示 | **重複＋置き場所違い** — 常に真である性質はその操作を選ぶ場所（tooltip）にある |
| 来歴バッジ（`28 自動`） | **読み手に意味が取れない** — 説明の付かない場所に、説明の要る指標を置いた（§18.1） |

画面の面積は有限なので、余計な表示は**足した分だけ本体を削る**。新しい表示を足す前に 2 つ問う:

1. **同じことを示している場所は他に何か所あるか。** 0 か所なら足す。1 か所以上なら、
   そちらを良くするほうが当たりであることが多い。
2. **その場所で、説明なしに意味が取れるか。** 取れないなら、指標ではなく**謎**を置くことになる。

⚠ この 3 つはいずれも**私が足して、ユーザーに指摘されて削った**。足す側の判断は
「あると便利かもしれない」で通ってしまうが、削る判断は実際に見た人からしか出てこない。
**自分で足した表示は、自分では過大評価する**という前提で見直すこと。

## §40 説明はホバーで読む ── 読むために画面を狭くしない（2026-09-26）

実装: `src/editor.js`（`onHoverMove` / `tipContentFor` / `showTip` / `placeTip` / `hideTip`）・
`src/theme.css`（`.de-tip`）。検査: `verification/verify.mjs` の §40 ブロック（8 件）。

### 40.1 何を解くのか

この道具の一番の目的は「**図を見て構造と機能を理解する**」こと。ところが説明を読む手順が
「箱をクリック → 右ペインが開く → 読む」だったため、代償が 2 つあった（ユーザーの言葉）:

> 右ペインを開くと**画面が小さくなる**し、**一回動作がふえる**

40 箱を順に理解したい場面では、この代償が 40 回分になる。**読むことが、読む対象を狭める**
という形になっていたのが問題で、説明の置き場所の問題であって説明の内容の問題ではない。

### 40.2 出すもの・出さないもの

出すのは「その箱を**見ているだけでは分からないこと**」だけ:

| 出す | 出どころ |
|---|---|
| 名前（親パス付き） | `label` / `sublabel` |
| **説明** | `props.description`（正本はグラフ側のエンティティ。`entityId` を先に引く） |
| パス | `props.path`（ファイル／フォルダの「どこにあるか」） |

**説明もパスも無い箱では出さない。** 名前だけの吹き出しは箱のラベルの重複で、§39.5 で削った
3 つと同じ失敗になる。省略されたラベルの方は、renderer が truncate を検知したときに付ける
SVG の `<title>` が従来どおり受け持つ（こちらは重複ではなく**続き**なので残す）。

### 40.3 なぜ SVG の `<title>` で説明を出さないのか

同じことができそうに見えるが、採らなかった。出るまで**約 1 秒**かかり、様式も折返し幅も
制御できず、端末によっては数秒で消える。箱を次々に見ていく読み方に耐えない。
自前の吹き出しなら遅延も幅も決められる——**実測 152ms で出る**（上限 400ms を検査が守る）。

### 40.4 設計の線（どれも実際の失敗の形をしている）

- **遅延 140ms。** 0 にすると図の上を通り過ぎるだけで点滅する。1 秒だと「置けば読める」と
  言えない。検査は下限（100ms 以上）と**上限**（400ms 未満）の両方を見る。
- **`pointer-events: none` が要る。** 付けないと吹き出し自身がカーソルの下に入り、`hitTest` が
  吹き出しを掴んで「出る → 下の箱を失う → 消える → また出る」を繰り返す。
- **viewport の中に収める。** はみ出す側では左／上へ折り返す。端の箱ほど説明を読みたいので、
  「端では出るが読めない」は実質出ていないのと同じ。
- **器は `mountRenderer` で貼り直す。** `viewport.textContent = ''` が吹き出しの DOM ごと消すため。
- **ドラッグ・ピンチ中は出さない。** 図が動いている間に追従させても読めない。
- **タッチは対象外。** ホバーという状態が無いので、タップ＋右ペインのまま。
- **2D / 2.5D のみ。** 3D（webgl）は `hitTest` を持たない。見るための投影なので許容する。

### 40.5 一般化: §39.5 の裏返し

§39.5 は「**足す前に、同じことを示す場所が他にあるか数えろ**」だった。§40 は同じ問いの
裏返しで、**同じことを示す場所が 1 か所しか無く、そこへ行くのが高い**ときは、
表示を減らすのではなく**安い場所を 1 つ増やす**のが当たりになる。見分ける問いは
「その表示は**問われる前に**出ているか、**問うたときに**出るか」——
ホバーは後者（ポインタを置くという問いに答える）なので、常時表示の 3 つとは別の話になる。

### 40.6 スマホ: 説明は画面下部の帯に出す（2026-09-26）

ホバーという状態がタッチには無いので、§40 の吹き出しはスマホでは出せない。
**ボタンやモードは増やさず、既にしているタップに説明を乗せる。**

**撤去前の実測（390×844）**: 箱をタップしても**説明はどこにも出なかった**。右ペインは既定で
畳まれており（`display:none`）、開くと**画面の 82%** を覆う固定オーバーレイになる（`left:18vw`）。
つまりスマホは PC より 1 手多く、しかも図がほぼ見えない状態だった。§40 で PC 側を直した結果、
**スマホだけが取り残されていた**ことになる。

#### 吹き出しではなく「帯」にした理由

| | 吹き出しを触った点に出す | 画面下部の帯（採用） |
|---|---|---|
| 指との関係 | 触った点＝**指の下**なので読めない | 指から離れている |
| 読む位置 | タップごとに飛ぶ | **常に同じ場所** |
| 隣の箱 | 390px では覆う | 覆わない（図の外） |
| 使える幅 | 箱の近くに収める必要がある | **390px を丸ごと** |

**出し先を変えるのがタッチ対応の本体**であって、ホバーの再現ではない。

#### 設計の線

- **帯は viewport の外（下）**。図に重ねると指と場所を取り合う。出ている間だけ図が縮む。
- **選んでいないときは出さない。** キャンバスを常時狭めない（実測 738px → 選択中のみ 659px）。
- **出す／出さないは CSS が決める**: `@media (max-width: 720px), (hover: none)`。
  JS で UA を見て端末を当てにいかない（必ず外れる端末が出る）。ホバーできる端末には出さない
  ——そちらは §40 の吹き出しが担当するので、両方出すと二重になる。
- **✕ は選択ごと外す。** 帯だけ閉じると「選ばれているのに何も出ていない」状態になる。
  図が混んでいると「空きをタップして外す」が難しいので、出口を 1 つ置く。
- ⚠ **帯が出た分だけ、選んだ箱が帯の下に潜る。** 画面下端は親指が一番届く場所なので、
  これは稀なケースではなく**毎回起きる**。隠れた分だけ図を上げる（Fit し直すと全体の見え方が
  変わるので、**必要な分だけ**動かす）。
- 内容は §40 と**同じ 1 本**（`describeTarget`）から組む。2 か所で別々に組むと片方だけ直して食い違う。

### 40.7 版の指紋（2026-09-27）

**実測で起きたこと**: §40.6 を配信した後、「スマホで出ません」という報告。調べると
配信は成功しており（配信ワークフローの実行が success）、**配信された
バイト列そのもの**を落としてモバイル 3 条件（390×844 / 360×740 / 横向き 844×390）で
動かすと**すべて正しく出た**。つまり実装でも配信でもなく、端末が前の版を掴んでいた。

問題は「出ない」ことではなく、**利用者が自分で切り分けられなかった**こと。この道具は
URL 固定の単一 HTML（1.2MB）なので、端末が前の版を掴むと新機能が一切現れず、
しかもそれを確かめる手段が無かった。対処は 2 つ:

1. **Help に版の指紋を出す**（`window.__DE_BUILD__`・7 桁）。ヘッダには出さない——
   常時表示する理由が無い（§39.5）。**問うたときに答える場所**＝ Help が正しい置き場所。
2. **配信側で HTML を毎回取り直させる**（`_headers` に `Cache-Control: no-cache`）。
   `no-cache` は「使うな」ではなく「**毎回サーバに確認しろ**」で、中身が同じなら 304 が
   返るだけなので転送量は増えない。

⚠ **指紋に時刻を混ぜない。** 中身（bundle + theme.css）の sha1 から決める。時刻を入れると
ソースが変わっていないのに生成物だけ差分が出て、**再ビルドのたびに空コミットが生まれる**。

読み方: **新しくしたはずの機能が出ないとき、まず Help の指紋を見る。**
値が変わっていなければ端末が前の版を掴んでいる（再読み込み）。
**値が同じなのに動きが違うなら、それは端末差なので直す対象。**

### 40.8 高さは「見えている高さ」で取る ── `100vh` は嘘をつく（2026-09-27）

**実測 2026-09-27（iPhone・390×844）**: §40.6 の説明帯が「**一部の箱は出るが他は出ない**」
「出ても見切れてタイトルしか読めない」と報告された。箱ごとに帯の高さを測ると、
88px の下部ツールバーに対して:

| 帯の高さ | 箱 | ツールバーの上に出る量 |
|---|---|---|
| 139px | Notes | 51px（読める） |
| 119px | Solver X | 31px（読める） |
| 99px | 中間の 7 個 | **11px＝タイトル 1 行だけ** |
| 59〜79px | Docs / Agents / Site | **完全に隠れる＝「出ない」** |

報告された 2 つの症状は**同じ 1 つの原因**で、`.de-app { height: 100vh }` だった。
**iOS Safari の `100vh` はツールバーを含まない大きい方の高さ**を指すので、レイアウトの
下端が常にツールバーの裏にある。帯の高さの差が、そのまま「出る／出ない」の差になっていた。

- 一次対策は **`height: 100dvh`**（dvh ＝ブラウザ UI を除いた動的な高さ）。`100vh` を先に
  書いて非対応環境の保険にする。
- 保険として `watchAppHeight()` が **`visualViewport.height`** に合わせる（dvh 非対応の
  iOS 15.4 未満など）。差が無いときは `style.height` を空に戻す＝CSS に任せる。
- 画面最下端の要素には `env(safe-area-inset-bottom)` を足す（ホームインジケータ対策）。

⚠ **これは §40.6 で作った欠陥ではなく、ずっとあった欠陥が表に出ただけ。** ステータスバーも
同じ理由で携帯では隠れ続けていた。**下端に何も置いていなかったので誰も気づかなかった。**

⚠ **ヘッドレスのブラウザには UI が無いので、この不具合は普通には再現しない。** 検査では
**visual viewport を layout viewport より小さくすり替える**（`Object.defineProperty` で
`visualViewport.height` を差し替えて `resize` を投げる）＝ iOS で起きていることそのものを作る。
直す前で `appH: 844 / barBottom: 835 / fits: false`、直した後で `appH: 756 / barBottom: 747 /
fits: true` になることを両方確かめてある。

### 40.9 説明もパスも無い箱（子を持つなら件数を出す）

§40.2 は「説明もパスも無ければ出さない」と決めたが、実測で **overview_auto の 13 箱のうち
「External services」だけがタップしても何も出ない箱**になっていた（§36.12 で `~ext` 根には
`description` を持たせない決まりがあるため）。子を持つ箱なら「**何件を束ねているか**」は
箱を見ても分からない事実なので、それを出す（件数は派生なので §36.12 と衝突しない）。

## §41 内訳（`props.composition`）── 「説明」と「数えたら分かること」を分ける（2026-09-27）

実装: `bin/extract.mjs`（`COMPOSERS` / `composeFolder` / `leadingParagraph`）・
`src/editor.js`（吹き出しと説明帯の内訳行）。検査: `verification/extract.test.mjs`（11 件）・
`verification/verify.mjs`（3 件）・`verification/public_sync_guard.test.mjs`（1 件）。

### 41.1 何を解くのか

**実測 2026-09-27（Solver X を開いたときの指摘）**: 129 件のうち **51 件が説明ゼロ**で、
図の上には**パスしか出ていなかった**（`.csv` 19・`.json` 15・フォルダ 10 ほか）。
データファイルとフォルダには**書き手の意図がどこにも書かれていない**ことが多く、
docstring から拾う §9.2 の仕組みでは原理的に埋まらない。

一方で、**列名・キー・拡張子の件数は機械が中身から決定的に取れる**。
`wigley_particulars.csv` が「列 5: quantity, Wigley I, Wigley II, Wigley III, Wigley IV / 17 行」
と出れば、データファイルの理解は別物になる。宣言も AI も要らず、常に最新。

### 41.2 `description` に混ぜない（この節の肝）

内訳は `props.composition` という**別のキー**に入れ、UI でも**別の行**に出す。

⚠ **混ぜると「説明が無い」ことが見えなくなる。** カバレッジが埋まったように見えて、
実際には誰も意図を書いていない状態が隠れる。地図が自分の欠落を隠すのは、
欠落そのものより悪い。区別の言い方はこう:

| | 誰が書くか | 何を言うか |
|---|---|---|
| `description` | 人・AI・ソース（docstring/README） | **なぜ在るか**（意図） |
| `composition` | **機械だけ**（数えた結果） | **何が入っているか**（中身） |

`--no-descriptions` では両方出ない。`public_sync_guard` は `composition` も拒否する
（列名・キー名は非公開リポジトリの構造そのもの。§13.5 の `preview` と同じ扱い）。

### 41.3 出すもの

| 対象 | 出す内容 | 例 |
|---|---|---|
| `.csv` / `.tsv` | 列名（最大 6）と行数。見出しが全部数値なら「見出し行なし」 | `列 9: model, fn, omega, tau, method, A33 他 3 / 567 行` |
| `.json` | トップレベルのキー、配列なら件数と要素のキー | `キー 7: omega, lam_L, far_capy 他 4` |
| フォルダ | **直下**の件数と内訳。⚠ サブフォルダを「拡張子なしのファイル」と混ぜない | `32 件（フォルダ 1 / .json 14 / .py 14 / .csv 2）` |

読み込み上限（`.json` は 2MB・他は 64KB）を超えたら行数に `+` を付ける＝**数えきれていないことを隠さない**。

### 41.4 折り返された docstring を行で切らない

§9.2 の `describePy` / `describeJs` は docstring の**最初の「行」**を取っていた。折り返された文は
改行位置で切れ、`…with the mirror images the` のような尻切れの説明になっていた
（**実測: 18 件**が前置詞・冠詞・助詞で終わっていた → 修正後 **0 件**）。

段落へ繋いでから**最初の 1 文**を取る。ただし:

- ⚠ **繋ぐのは折り返された行だけ。** 見出し行の直後に本文が続く書き方はよくあり、素直に繋ぐと
  「…設計書 — ビルドスクリプト数値はすべて…」という一続きの別物ができる。
  見分け方は**長さ**——折り返された行は右端まで届くので長い（実測で 40 字を境にすると、
  英語 docstring は繋がり、日本語の見出しは繋がらない）。
- ⚠ **日本語は語間に空白を入れない。** CJK どうしの継ぎ目では空白を入れずに繋ぐ。
- ⚠ **括弧の直後のイニシャルで文を切らない**（`ported from GFMS.F (H. Iwashita` が `(H.` で切れていた）。

⚠ **基準ハッシュ（§9.3）の作り方は変えないこと。** フォルダの基準を作るときの子の並べ方を
`localeCompare` に変えたら、ファイルが何も変わっていないのに overlay の説明が一斉に
「要再確認」になった（stale 39 → 50）。**陳腐化の警告は、対象が変わったときだけ鳴るべき**で、
抽出器の都合で鳴ってはいけない。

## §42 スコープの入れ子（sub-scope）── 開いた先にも「役割」を置く（2026-09-27）

実装: `bin/extract.mjs`（`applyScopes` / `inScope` / `scopeChain` / `checkScopeEmpty`）・
`src/model.js`（`inScope` / `scopeChain` と、childCount・`select.scopes`・`liftEdges` の前方一致化）・
`src/editor.js`（`createVirtualView` の分岐）。検査: `extract.test.mjs`（5 件）・`verify.mjs`（5 件）。

### 42.1 何を解くのか

**実測 2026-09-27（Solver X を開いたときの指摘）**: 128 ファイルのスコープを開くと
**ディレクトリが 10 個並ぶだけ**で、うち 6 個は説明も無かった。

> ぱっと見て、いくつのどういったサブシステムやグループに分かれているかわからない ／
> そのサブシステムやグループの役割がわからない

ディレクトリは**整理の都合**であって役割ではない。役割の宣言は §17 の `scopes` が既に持っている
仕組みなので、**新しい概念を足さずに、同じ概念を再帰的に使う**。

### 42.2 書き方と決め方

```jsonc
{ "id": "solver", "parent": "solver_x", "name": "Solver core",
  "description": "ランキンパネル法そのものの実装。ここだけが数値を生む。",
  "include": ["/tools/solver_x/pysolver/*.py"] }
```

- **完全 id は `親/子`** で合成する（宣言側は短い id を書く＝綴り違いが起きない）。
  `~scope/solver_x/solver` というノードになり、親のスコープノードの子になる。
- **深い方から先に当てる。** §17 の「宣言順で最初が勝つ」は**同じ深さの中**で今まで通り効かせ、
  深さの違いはそれより優先する。並べ替えは安定なので結果は決定的。
  これが無いと、親を先に書いただけで子が一生当たらない（読み手には理由が分からない事故）。
- **所属は前方一致。** `solver_x` の箱は `solver_x/solver` の成員も含む。
  区切りまで含めて比べるので `solver_x_old` のような別スコープは拾わない。
  childCount・`select.scopes`・エッジの持ち上げが全部この規則で動く。

### 42.3 図での出方

| どこ | 何が出るか | なぜ |
|---|---|---|
| 要約図（`boxes: "scopes"`） | **最上位だけ** | 子まで並べると全体像が膨れ、「いくつに分かれているか」という役目が壊れる |
| 子を持つ箱を掘る | **子スコープの箱**（説明つき・さらに掘れる） | 指摘への直接の答え |
| 葉の箱を掘る | 中身のファイル | 従来どおり |

⚠ **子スコープの図では `mode: "nested"` を使わない。** nested は「箱の中身を container として描く」
モードで、その代わりに**リフティングの経路に入らない**（`applyNested` と `liftEdges` は排他）。
ここで出す箱は中身を見せない普通の箱なので `lift: true` を渡す。
**実測: nested のままだとグラフに 108 本あるのにビューのエッジは 0 本**だった。
レイアウトも container が無いので `nested` では配置できず、`layered` にする。

実測（Solver X）: 6 箱・4 本。
`runs → solver ×51` / `fortran_check → solver ×30` / `experiments → solver ×27` / `runs → experiments ×1`
＝**solver が中心で、他がそれに依存している**という構造が一目で読める。

### 42.4 検査は最上位と子で分ける

§30 の重み（10 ファイル未満）・孤立の閾値は**サブシステムの実測から決めたもの**なので、
その内訳である子スコープに当てると `doc`(6) `data`(4) のような正常な区分けが軒並み警告になる。
**重み・孤立は最上位だけ**に当てる。代わりに子スコープに効く検査を足した:

- **`checkScopeEmpty`**: 宣言したのに 1 件も当たらない include を報告する。
  手書きの sub-scope で一番起きる事故（綴り違い・対象の移動）で、黙っていると空の箱が図に残る。
- **重なりの検査は親子を除外**する（子は定義上いつでも親の部分集合なので、報告すると子を作るたびに鳴る）。

### 42.5 前提: Python の絶対 import が解決できていなかった

sub-scope の箱を並べても、**最初はエッジが 1 本も出なかった**。原因は sub-scope ではなく抽出側で、
`resolvePySpecifier` が**パッケージの root をリポジトリ直下だと決め打ち**していた。実体は
`tools/solver_x/` にあり、`from pysolver.bem import …` が 1 本も解決していなかった
＝**「検証コードがソルバ本体に依存している」というこのリポジトリで一番大事な関係が
図から丸ごと落ちていた**。`fromDir` から `rootDir` まで遡って package root を探す
（python が実行ディレクトリを `sys.path` に入れるのと同じ規則）。

実測: imports **165 → 341 本**（新規 135 本の行き先はすべて実在のソルバモジュール。
標準ライブラリ名との衝突 0 件・トップレベルのスコープをまたぐ誤接続 0 件）。

### 42.6 全ブロックへ適用（2026-09-28）

⚠ **仕組みを 1 か所で試して終わりにしない。** sub-scope を 1 つの箱だけに入れた状態は、読み手から見れば「1 つのブロックだけ直った」
＝残りは以前のままで、地図としては不揃い。中身が 1 種類しかない箱を除き、トップレベルの全スコープに宣言する。

⚠ **広い glob で親の取り分を奪わないこと。** 深さ優先で当てるので、子スコープの include が広いと別のトップレベルスコープの中身まで取ってしまう。
子の include は**明示パス**で書く。

⚠ **重なりの検査は「同じ段どうし」だけ**にする。子は定義上いつでも親の部分集合で、親の段で宣言順により既に決着している話を子の側で鳴らすと、
本当の重なりを埋もれさせる。比べるのは最上位どうし、子は同じ親の子どうし。

## §43 掘った先も「いま居る箱」で囲う（2026-09-28）

ユーザー指摘:

> System Overview では、全体を囲むリポジトリ名のブロックが見える。
> 同じ構成で、全体を今見てるブロックで囲うべき

`select.frame`（`{ label, pad }` または文字列）を渡すと、**その図に出ている全ノード**を
メンバーにした `kind: "container"` の枠を 1 つ作る。仮想ビュー（ドリルダウン）は掘った
ノードの名前でこれを渡す＝要約図の `frame_life` と**同じ形**になる。

- メンバーは「この図の全部」なので、§37 の「メンバーでない箱に重なる」は**構造上起こり得ない**。
- 子スコープを持たないブロック（Site・Misc）でも枠は出る＝**どこを掘っても形が揃う**。
- 同じ id の枠が既にあれば作らない（手置き・生成済みが勝つ）。

## §44 手直し ── 人が直した位置を、自動更新を捨てずに残す（2026-09-29）

実装: `src/editor.js`（`toggleLock` / `beginTweak` / `tweakDiff` / `exportTweaks`）・
`bin/apply.mjs`（`--tweaks`）。検査: `verification/apply.test.mjs`（7 件）・`verify.mjs`（5 件）。

### 44.1 何を解くのか

ユーザーの狙いは「**人が直した内容を保存し、AI に渡して検討し、JSON を書き直すループ**」。
その入口で詰まった: System Overview のコネクタを動かそうとしても**錠が外れない**。

§18.2 はこれを意図的に断っていた（「外しても `canEditGeometry` は false のままで、
外したのに動かない、という分からない状態になるだけ」）。断るのが正しかったのは、
**手直しに帰る場所が無かった**から——次の再抽出で必ず消えていた。

ところが帰る場所は**元からあった**。`overlay_merge.mjs` の `mergeDiagramInto` は
「相手が生成図なら**重ねる**」（§18.4）ので、overlay に
`{meta:{id:"overview_auto"}, nodes:[{id:"~scope/kas", x, y}]}` と書けば再抽出でも残る。
足りなかったのは**ブラウザ側の入口**だけだった。断るのをやめ、記録する形にした。

### 44.2 記録するのは「生成値との差」だけ

錠を外した瞬間に、その図の全ノードの位置と全エッジの経由点を控える（`beginTweak`）。
書き出すのは、それと今との**差**だけ。

⚠ **図全体を焼き込まないこと。** 焼き込むのは「複製して手描きにする」（§18.2 出口②）と同じで、
その瞬間から自動更新に追随しなくなる。差分なら**箱が増えても層が変わっても、人が直した位置だけが残る**。
これが「複製」と「手直し」を分ける唯一にして最大の違い。

### 44.3 往復の手順

```bash
# ① ブラウザ: 生成図の錠を外す → 動かす → File ▸ Export: 手直し（overlay 断片）
#    → <view>.tweaks.json（apply.mjs の入力そのままの形。人が貼り替える工程を挟まない）
# ② overlay へ入れる（overlay 以外は 1 バイトも書かない・冪等）
node bin/apply.mjs --overlay docs/diagrams/overlay.json --tweaks overview_auto.tweaks.json
# ③ 再抽出（従来手順のまま）
node bin/extract.mjs . --rules bin/rules/project.json --overlay …overlay.json --out …graph.json
```

- `--tweaks` は `--proposals`/`--decisions` と**独立**に使える（人の手直しだけの往復）。
- 同じビューへ **id で重ねる**。⚠ ここで `mergeDiagramInto` を使ってはいけない——あれは
  「相手が生成図なら重ねる／そうでなければ丸ごと置換」で、overlay 側のエントリは生成図ではないので
  **置換**になり、前回までの手直しが消える。
- 触っていないセクションは 1 バイトも変えない。2 回流せばバイト同一。

### 44.4 断らないかわりに、失う前に言う

錠を外したときのステータスは「動かせる」だけでは足りない。**書き出さなければ消える**ことまで
同時に言う（検査がこの 3 語＝「手直し」「書き出」「消え」を要求する）。
黙って動かせるようにするのは、断るより悪い。

### 44.5 ループの残り（未実装）

この節が作ったのは **人 → ファイル → overlay** の片道。狙いの全体は
**人 → AI → 検討 → JSON** なので、残りは「書き出した断片を AI に渡し、
意味の面から検討させて rules/overlay のどちらを直すべきか判断させる」部分。
断片は人が読める JSON なので、いまも貼れば渡せる——**渡す導線が無いだけ**。
→ §45 で導線を作った。

## §45 手直しを AI に相談する ── 位置は症状、原因は規則かもしれない（2026-09-29）

実装: `src/editor.js`（`tweakReviewPrompt` / `copyTweakReview`、File ▸ **Copy: 手直しを AI に相談**）。
検査: `verification/verify.mjs`（5 件）。

§44 の片道（人 → ファイル → overlay）に、**人 → AI → 検討 → JSON** の残りを足す。

```
錠を外す → 動かす ─┬─ Export: 手直し ─────────────▶ apply.mjs --tweaks（全件そのまま）
                   └─ Copy: 手直しを AI に相談 ─▶ AI が 1 件ずつ判定
                                                    ├ rules   → rules/*.json の変更案
                                                    ├ overlay → 絞った断片 → apply.mjs --tweaks
                                                    └ drop    → 捨てる
```

- **位置だけ渡さない。** 各手直しに「層」と「**誰の近くから誰の近くへ寄せたか**」（最寄りの
  動かしていない箱）を添える。寄せた相手が、人の意図のいちばん強い手がかりだから。
  線は両端の箱の名前と関係ラベルで言う（端点は `id:port` なので port を落として引く）。
- **3 択で問う。** rules（分け方・層・所属が違う＝直すのは規則）／overlay（見せ方の好み＝位置だけ残す）／
  drop（誤操作）。手直しを全部 overlay に積むと、規則の誤りを位置で隠し続けることになる。
- **返答の形を apply の入力に固定する。** AI が overlay と判定した分だけを残した断片は
  `apply.mjs --tweaks` にそのまま渡せる。人が貼り替える工程を挟まない（§44 と同じ理由）。
- クリップボードが使えなければ `<view>.tweaks.review.md` に落とす。手直しが 0 件なら作らない。
- 入口は 2 つ: **アイコンバーのロックの右隣**（🤖・生成図のときだけ表示）と File ▸ Copy: 手直しを AI に相談。

## §46 線の区間を平行移動する（2026-09-29）

実装: `src/editor.js`（`beginSegmentMove`、pointer の `segment` モード）。検査: `verification/verify.mjs`（4 件）。

報告:「線を平行移動させようとしても、頂点が作られて折れ線ができるだけ」。区間の中点 ○ は常に頂点を足していた。

| 掴むもの | 操作 | 結果 |
|---|---|---|
| 水平の区間の ○（カーソル ↕） | ドラッグ | 区間ごと上下へ平行移動 |
| 垂直の区間の ○（カーソル ↔） | ドラッグ | 区間ごと左右へ平行移動 |
| 斜めの区間の ○ / 任意の ○ ＋ **Shift** | ドラッグ | 従来どおり頂点を足す |
| ■（経由点） | ドラッグ / ダブルクリック | 点を動かす / 消す |

- 自動ルートの線は、掴んだ時点で内部点を経由点へ実体化してから動かす（形を保ったまま手編集へ）。
- **箱につながる端の区間**は、端点を 1 つ複製してから動かす。ポートから短い足が出て、線は箱から離れない。
- 動かすのは区間の両端の経由点の「区間に垂直な座標」だけなので、隣の区間は水平/垂直のまま伸び縮みする。
- 掴んだだけで離したら元の経由点へ戻す（実体化した点を残さない）。生成図では §44 の手直しとして記録される。
  ⚠ 頂点を足す操作（Shift＋ドラッグ）も同じ。挿入した 1 点だけ消すと、実体化した自動ルートが残って
  「動かしていない線」が手直しに数えられる（2026-09-30 実データで 15 本）。

## §47 相談文を「貼ったら最後まで」にする（2026-09-30）

実装: `bin/extract.mjs`（`project.rebuild`）・`src/editor.js`（`tweakReviewSteps`）。
検査: `verify.mjs`（1 件）・`extract.test.mjs`（1 件）。

§45 の相談文は「判定して JSON を返して」で止まっていたので、JSON が一度人の手元へ戻り、
それをもう一度渡す往復が残っていた。ユーザー:「ダウンロードして添付する作業の方が面倒」。

```
人:  錠を外す → 動かす → 🤖 → Claude Code に貼る
AI:  判定 ─┬ overlay → apply.mjs → 再抽出 → 検証 → PR（マージは人の確認を待つ）
           ├ rules   → 変更せず、rules への修正案だけ返す（構造の判断は人）
           └ drop    → 捨てる
人:  PR を見てマージ
```

- **ブラウザからリポジトリへ直接書かない。** viewer は静的ホストで、書くには private リポジトリの
  書き込み鍵を Web ページに置くことになる。減る手間は「貼る」1 回なので割に合わない。
- **パスは graph 自身が持つ。** `extract.mjs` は `--overlay` と `--out` があるとき、
  `project.rebuild = { extract, rules, overlay, out }`（root からの相対・posix）を書く。
  相談文はそこから apply / 再抽出のコマンドを組む。汎用ツールにサンプルリポジトリのパスを焼き込まない。
  `rebuild` が無い graph では `<overlay.json>` のような置き場のまま渡す（推測で嘘を書かない）。
- `rebuild.out` は出力先そのものなので、出力先を変えれば graph も変わる。決定性の検査は
  **同じ引数・同じ出力先**で 2 回流して見る。

## §48 頭の中の図をブロックで描いて AI に渡す（2026-10-01）

実装: `src/editor.js`（`askAi` / `openHandoffDialog` / `viewHandoffPrompt`）・`bin/apply.mjs`（`--views` / `--replace`）。
検査: `verify.mjs`（8 件）・`apply.test.mjs`（4 件）。

```
① Diagram タブの ＋ で白紙  ② Palette で箱と線  ③ 🤖（ロックの右隣）
        → 名前・id・保存先を選ぶ → 取り込み依頼文をコピー → Claude Code に貼る
AI: 保存先が中身に合うか確かめる ─┬ 合う   → 保存 → (再抽出) → 検証 → PR（マージは人）
                                  └ 合わない → 何も変えずに別の置き場所を提案
```

| 保存先 | 置き場所 | 向く図 |
|---|---|---|
| この構造図に追加（既定） | overlay の `diagrams[]`（`apply.mjs --views`） | このリポジトリについての図。VIEWS に並び、既存の箱とつなげられる |
| 独立した図 | graph と同じフォルダの `<id>.json`（project 形式） | 構造図と関係のない話題 |

- **🤖 は図の種類で役目が変わる。** 生成図では手直しの相談（§45）、人が描いた図では図そのものの引き渡し。
- **置き場所は graph の `project.rebuild`（§47）から引く。** 汎用ツールにサンプルリポジトリのパスを持たせない。
  rebuild が無ければ「構造図に追加」は選べず、独立した図の置き場所は AI に決めさせる。
- **id は英数字・`_`・`-` だけ**（ファイル名と URL になる）。既にある別の図の id は使わせない。
- **黙って上書きしない。** `--views` は同じ id があれば断る。読み込んだ時点で既にあった図を渡すとき
  （＝描き直し）だけ、依頼文が `--replace` を付ける。
- `--views` は生成図（`select` / `meta.generated`）を断る。生成図は抽出器が作るもので、保存するものではない。
- 依頼文の JSON はそのまま `apply.mjs --views` に通る（検査で本物の apply に流して確かめている）。

## §49 Palette をノードとコネクタに分ける（2026-10-01）

実装: `src/editor.js`（`EDGE_PALETTE` / `armEdge` / `edgeClick` / `addEdge` / `showPaletteTab`）。検査: `verify.mjs`（7 件）。

報告:「Palette からコネクタを選ぶにはどうすれば？」——線は箱のふちのポート ○ からドラッグするしかなく、
Palette には箱しか無かった。線の種類（preset）は引いた後に Inspector でしか変えられなかった。

```
Palette
 ├ ノード（箱）    種類を押す → キャンバスをクリック
 └ コネクタ（線）  種類を押す → つなぐ元の箱 → つなぐ先の箱（選んだままなら続けて引ける・Esc で終了）
```

- コネクタは `EDGE_PRESETS` の 10 種を、形の記号（`──▶` `┄┄▷` `◆──` …）と日本語の一言で並べる。
- 引いた線は preset の見た目（arrowStart / arrowEnd / line）を**明示値として**持つ（normalize を通らない追加でも描画が決まる）。
- 元を選んだあと空白をクリックすると取り消し。同じ箱どうしはつながない。ロック中は引かずに解除方法を言う。
- ポートからのドラッグも残す（引いた線は flow。種類は Inspector の preset で変える）。
- ⚠ アイコンバーの ＋（ノード追加・パレット）は、**畳んである左ペインを開いてから** Palette を出す。
  左ペインは既定でレール（`.de-railed > * { display:none }`）なので、タブだけ切り替えても何も見えなかった。

## §50 置いた箱を自由に動かす・Shift＋ドラッグで線（2026-10-02）

実装: `src/editor.js`（`addDiagram` / `beginPaletteDrag` / pointerdown の Shift 分岐）。検査: `verify.mjs`（6 件）。

報告:「パレットから Block を置いて自由に動かしたい」「Shift を押すとコネクタをつなげたい」。
実測: 置いた箱はロックを外していればマウスでも指でも動く。動かない原因は**ロック**で、ロックは全体で 1 つの設定なので
**白紙の図（＋）もロックされたまま始まっていた**（ロック中に箱を掴むと移動ではなくパンになる）。

| 操作 | 結果 |
|---|---|
| ＋ で白紙の図 | ロックを外した状態で始まる（保存された「普段はロック」は変えない＝`persist:false`） |
| Palette の箱をキャンバスへドラッグ＆ドロップ | 落とした位置に置く（クリック → クリックも残す） |
| 箱をドラッグ | 移動 |
| 箱を **Shift＋ドラッグ** → 別の箱で離す | 線。種類はコネクタで選んでいるもの、無ければ flow |

- 箱のパレットボタンだけ `touch-action:none`（指のドラッグがスクロールに奪われない）。コネクタ側はスクロールを残す。
- コネクタ選択中でも Shift を押していれば Shift＋ドラッグに回す（選んだ種類で引く）。

## §51 真円のノードと曲線のコネクタ（2026-10-02）

実装: `src/model.js`（`NODE_TYPES` に `circle`）・`schema/diagram.schema.json`・`src/renderers/flat_svg.js`・`src/layout.js`（`polylinePath`）・`src/editor.js`（パレット）。
検査: `verify.mjs`（2 件）。

- **Circle**: `type:"circle"`。幅と高さの短い方を直径にした**真円**で描く（楕円に引き伸ばさない）。パレットから置くと 90×90。
  2.5D / 3D は従来どおり箱として描く。
- **曲線**: 経路の描き方（`kind:"curve"`）であって、線の意味（preset）ではない。パレットの「曲線（流れ）」は
  flow の見た目を曲線で引く。他の種類を曲線にするには Inspector の `kind（経路）` で `curve` を選ぶ。
- 2 点の曲線は**離れている向きに沿って**曲げる（横に離れていれば横 S、縦なら縦 S）。以前は常に横 S で、
  上下に並んだ箱どうしだと横へ膨らんでから戻っていた。経由点つきは Catmull-Rom で点を通るなめらかな線にする。

## §52 基本図形と書式パネル（2026-10-02）

実装: `src/model.js`（NODE_TYPES）・`schema/diagram.schema.json`・`src/renderers/flat_svg.js`（形・`paint()`）・
`src/renderers/webgl_three.js`（柱）・`src/editor.js`（`BASIC_SHAPES` / `renderFormat`）。検査: `verify.mjs`（6 件）。

ユーザー:「まずは普通の図形を使ったダイアグラムがしっかり描けることが必要。PowerPoint の描画機能のイメージ。
ただし 3D 化できるのが強み」。

| 2D の図形（type） | 描き方 | 3D |
|---|---|---|
| 四角 `rect` | 角なしの矩形 | 箱 |
| 角丸 `rounded` | 角丸の矩形 | 箱 |
| 円 `circle` | 真円（§51） | 円柱 |
| 楕円 `ellipse` | 楕円 | 楕円柱 |
| ひし形 `diamond` | ひし形 | 四角柱（45°） |
| 三角 `triangle` | 上向き三角（文字は重心寄り） | 三角柱 |
| テキスト `text` | 枠なしの文字（掴める透明面つき） | 薄い板 |

- **Palette** の先頭を「基本図形」、既存の部品を「システム部品」に分けた。図形は文字なしで置く（テキストだけ「テキスト」）。
- **書式パネル**: 手描きの図（`select` なし・生成でない）で錠を外して選ぶと、Inspector は
  **書式 → 3D・アイコン → 詳細 → 情報** の順。書式は既定で開く。
  - 箱: 図形・テキスト・塗り（なし可）・線の色（なし可）・線の太さ・線の種類（実線/破線/点線）・文字の色・文字サイズ・太字・幅・高さ
  - 線: 種類（preset）・経路・ラベル・線の色・線の太さ・線の種類・始点/終点の矢印
  - 値は `style`（fill / stroke / strokeWidth / dash / textColor / fontSize / bold）。3D も fill / stroke を引き継ぐ。
- ⚠ **書式は `paint()` でインラインスタイルとして当てる。** `.de-node-shape { fill: … }` などは CSS 宣言なので、
  SVG の属性（`fill=` / `stroke=`）より必ず勝つ。以前は `style.fill` を持てても**画面に出ていなかった**。
- §8（要約を先頭に固定）の例外: 描く図では要約を末尾の「情報」へ回す。読む図（生成・select あり・錠あり）は従来どおり。

## §53 サイズ変更・複数選択・アイコンだけの Palette（2026-10-02）

実装: `src/editor.js`（`drawResizeHandles` / `resizeTo` / `setMulti` / `toggleMulti` / marquee）・
`src/renderers/flat_svg.js`（`setSelection(sel, multi)` / `afterUpdate`）。検査: `verify.mjs`（8 件）。

| 操作 | 結果 |
|---|---|
| 箱を選ぶ | 周りに 8 個のハンドル。引いた辺・角だけが動き、反対側は固定（最小 20・グリッド吸着）。円は真円のまま |
| Ctrl / ⌘＋クリック | 複数選択に足す・外す |
| Shift＋クリック（動かさずに離す） | 同上（Shift＋**ドラッグ**は従来どおり線） |
| Shift＋空白ドラッグ | 囲んだ箱（完全に入ったもの）をまとめて選ぶ。素の空白ドラッグは従来どおりパン |
| 複数選択中 | 1 個を掴むと全員が動く・Delete で全員消える（つながる線も）・書式は全員に効く・ハンドルは出さない |

- Palette は**アイコンだけ**（名前は `title` のホバーと `aria-label`）。1 行 4 個。
- ハンドルは world（描画のたびに空になる）に描くので、レンダラの `afterUpdate` と `select()` の両方で描き直す。
- 複数選択は `editor.multi`（2 個以上のときだけ）。`selection` は最後に触った 1 個を指し続ける（既存コードとの互換）。

## §54 コピー＆貼り付け・整列・等間隔・重なり順（2026-10-03）

実装: `src/editor.js`（`copySelection` / `pasteClipboard` / `align` / `reorder` / `renderArrange`）。検査: `verify.mjs`（5 件）。

| 操作 | キー | 結果 |
|---|---|---|
| コピー | Ctrl/⌘+C | 選んだ箱と、選んだ箱どうしをつなぐ線を写す（このタブの中だけ） |
| 貼り付け | Ctrl/⌘+V | 新しい id で貼り、20 ずつずらす（続けて貼ると階段状）。貼ったものが選ばれる |
| 複製 | Ctrl/⌘+D | コピー＋貼り付け |
| 整列 | 右「配置」・Edit | 左・左右中央・右・上・上下中央・下（2 個以上。基準は選んだ箱全体の外接矩形） |
| 等間隔 | 同上 | 左右／上下（3 個以上。両端は動かさず、すき間を等しくする） |
| 重なり順 | Ctrl+] / Ctrl+[（Shift で最前面／最背面） | 同じ層の中の並び順＝描画順を変える（クリックの当たりも前面が先） |

- 貼った写しは図だけの箱（`entityId` と `__` で始まる派生の印は写さない）。
- ロック中は貼らない・並べ替えない（コピーは読みながらでもできる）。

## §55 Palette の ＋・線の経路アイコン・スマホで置いたら左ペインを閉じる（2026-10-03）

実装: `src/editor.js`（`EDGE_ROUTES` / `edgeRoute` / `closeDrawerOnPhone` / ハンドルの指サイズ）。検査: `verify.mjs`（5 件）。

- **Palette の先頭に ＋**（新しい図を作る。Diagram タブの ＋ と同じ）。
- **コネクタは「経路」→「種類」の順。** 経路（カギ線 `orthogonal`・直線 `straight`・曲線 `curve`）をアイコンで選び、
  クリック 2 回・Shift＋ドラッグ・○ からのドラッグのどれで引いた線にも効く。種類（流れ・依存…）は意味と矢印。
  §51 の「曲線（流れ）」ボタンは経路の「曲線」に置き換えた。
- **スマホ（≤720px）**: 左ペインは画面の約 6 割を覆うオーバーレイなので、Palette から箱を置いたら閉じる。
  開いたままだと置いた箱がペインの下に隠れたり、つかめる範囲が狭くなったりして「動かせない」になる。
  指で操作しているときはサイズ変更ハンドルを大きく（16px）、当たり判定を広く（18px）する。

## §56 線を引いたら選択を外す・選択中でも箱のドラッグは移動（2026-10-03）

報告:「一回コネクターをつなげると、ブロックは動かせないみたい」。
再現: §49 でコネクタを「選んだまま続けて引ける」ようにしていたため、線を 1 本引いたあとに箱をつかむと、
移動ではなく**次の線の元**として選ばれていた（status も「つなぐ先の箱をクリック」になる）。

- **1 本引いたら選択を外す**（PowerPoint と同じ）。続けて引くなら Shift＋ドラッグ（§50）か、もう一度コネクタを選ぶ。
- **コネクタを選んでいる途中でも、箱を 5px 以上ドラッグしたら移動**として扱う（`armpick`: 押した時点では保留し、
  動かせば move、動かさずに離せば線の元・先）。
- §49 の「選んだまま続けて引ける」はこれで撤回（検査も書き換えた）。

## §57 Palette の ＋ を撤去（2026-10-03）

§55 で Palette の先頭に置いた「＋（新しい図）」は、ユーザー判断で撤去した。新しい図は Diagram タブの ＋ か Edit ▸ 図を追加で作る。

## §58 最初に開く図は 2D（2026-10-03）

ユーザー:「デフォルトが 2.5D になっている。2D から始まるように」。最初に開く図（`project.entry` = overview_auto）の投影を
`bin/rules/project.json` の summaries で `iso` → `flat` にした。2.5D / 3D はアイコンバーのボタンで切り替える。新しく作る図（＋）は元から 2D。

## §59 Palette のモード・Basic の線・テンプレート・箱に直接書く・英語表記（2026-10-04）

```
Palette ┬ [Basic | System | Templates]  ← 一番上。端末に記憶（localStorage de-palette-mode・既定 Basic）
        ├ Basic     : Shapes ／ Connector = 経路(直線・カギ線・角丸カギ線・曲線) ＋ Line(細・太・破線・ダッシュ) ＋ Arrowhead
        ├ System    : System parts ／ Connector = 経路 ＋ Relation（流れ・依存… = EDGE_PRESETS）
        └ Templates : ひな形 8 種（Logic tree / Control flow / Sequence / Knowledge graph / Mind map / Storyboard / Swimlane / App screen）
```

- **Basic の線は preset を持たない「素の線」**（`addEdge(from, to, 'line')`）。経路＝`edge.kind`、線種＝`edge.line`、先端＝`edge.arrowEnd`。
  経路に **`elbow`（角が尖ったカギ線）** を追加（`orthogonal` は角丸カギ線のまま）。線種に `thin`（幅 1）・`longdash`（`12 5`）を追加。
  線種の幅・破線は flat_svg の `paint()` で**インライン**に当てる（CSS のクラス指定に負けないように・§52 と同じ理由）。
  Basic モードの Shift＋ドラッグも素の線、System モードは選んだ意味の種類（無ければ流れ）。
- **テンプレート**（`insertTemplate(id)`）: 生成図・select 図の上で押したら新しい図を作ってから置く。既存の中身の右に並べ、
  置いたもの全部を選んだ状態にする。中身はただの箱と線（後から自由に直せる）。シーケンス図のライフライン・メッセージは
  見えない小さな点（4px のテキスト箱）を端にした直線。
- **箱に直接書く**: 箱を 1 つ選んで文字キーを打つと、その文字から書き始める（Enter / F2 は今の文字を全選択で編集・ダブルクリックも同じ）。
  入力は**枠も背景もない textarea を箱にぴったり重ね**、書いている間は元の文字を隠す。Enter で確定・Shift+Enter で改行・Esc で取り消し。
  IME の変換中の Enter は確定に使わない。箱を選んでいる間の 1 文字ショートカット（L ＝ロック・O ＝開く）より優先する
  （描く図・錠を外した 2D だけ。読む図では従来どおり）。
- **見える所は英語**: Palette・Inspector の Format / Arrange / 3D & Icon / Details / Info・Edit メニュー。
- PROPOSALS タブ（§11 の AI 提案レビュー）は現状維持（撤去はユーザー判断待ち）。

## §60 PROPOSALS タブは普段は隠す（2026-10-04）

§11 の AI 提案レビュー（proposals.json → ✓/✗ → `apply.mjs --decisions`）は、§45 以降の 🤖 受け渡し（人が図を直す → AI が差分を読んで反映）で
ほぼ代替された。ユーザー判断で**タブは常時は出さず**、File ▸ Open proposals… で提案ファイルを読んだときだけ出す（機能そのものは残す）。

## §61 ロジックツリーのテンプレートは上から下へ（2026-10-05）

ユーザー:「ロジックツリーは上から下に」。課題（上）→ 要因 → 細目の順に下へ並べ、箱は上で受けて下から出すポート（`tb`）を持つ。
テンプレートの線は `ports: true` のとき `id:out → id:in` でつなぐ（横に離れた子でも、線が横の箱を伝って一列に見えないように）。

## §62 マインドマップのテンプレート: 全部楕円・枝は横から（2026-10-05）

ユーザー:「上の 2 本が中央の楕円の上から出ている。横から出るように。全部楕円に」。原因は曲線（`curve`）が**離れている向き**で縦 S / 横 S を
決めていたこと（上の枝は縦に離れているので縦 S＝上の辺から出ていた）。**ポートを名指しした曲線は、その辺の向きで出入りする**ようにした
（左右のポートなら横 S）。名指しの無い曲線は従来どおり。テンプレートの線は `fromPort` / `toPort` で辺を指定できる。

## §63 Storyboard / Swimlane / App screen のテンプレートを直す（2026-10-06）

- **Storyboard**: 章を縦に並べ、章ごとにスライドを横へ。おすすめの章立て＝1. Overview（Title・Agenda）→ 2. Purpose（Background・Goal）→
  3. Content（Point 1〜3）→ 4. Summary（Key takeaways・Next steps）。
- **Swimlane**: レーンの高さが 130 でグリッド（20）の倍数でなかったため、置くときのグリッド吸着で 2 段目との間に隙間ができていた → 140。
  レーンが塗られていて矢印（箱より奥に描かれる）を隠していた → レーンは `fill: none`。矢印は右から出て、下のレーンの箱には上から入る
  （横線がレーンの境界に重ならない）。
- **App screen**: スマホの枠・タイトル・ボタンをやめ、アプリの箱 9 個だけ（3×3・100px・間隔 120 ＝グリッドの倍数で等間隔が崩れない）。
- 教訓: **テンプレートの寸法と間隔はグリッドの倍数にする**（置くときに吸着でずれる）。

## §64 正本に反映 ── ファイルから開いた図の「変更点だけ」を AI に渡す（2026-10-13）

実装: `src/project_diff.js`（純関数 `diffProjects` / `formatProjectDiff`）・`src/editor.js`（`reflectSource` / `reflectChanges` / `reflectPrompt`・🤖 のダイアログ）。
検査: `verify.mjs` の §64（架空の見本 `verification/fixtures/sample_reflect.json`）。

```
?src=<file> で開く → 読み込んだ時点の保存形を基準として覚える（undo / redo では取り直さない）
図で直す → 🤖 → 「正本に反映」（既定）→ 送る変更をその場で見る → 依頼文をコピー → AI に貼る
AI: 変更を書き換えずにそのまま正本へ入れる。気づいたことは正本に入れず別枠で返す
```

- **出す条件**: 正本のパスが分かること。`project.canonical`（リポジトリ直下からのパスをプロジェクトが宣言したもの）→ `?src=` の値の順。
  `project.rebuild` を持つ graph（抽出器の生成物）は正本ではないので出さない（§47 の相談を使う）。
- **送るのは変更だけ**。基準と今の保存形（`projectToJSON`）を比べ、1 件 1 行にする。依頼文の最後に同じものを JSON（`{"source", "changes": [{op, …}]}`）で付ける。

| op | 行の形 | 意味 |
|---|---|---|
| `add`（node） | `+ n12 (kind) "文言" parent e3` | graph にノードを足した。kind は `props.kind`、無ければ `type`。parent は `parent` か contains の線の元 |
| `add`（box） | `+ n12 (kind) "文言" parent e3［図 v］` | 図の上だけに箱を足した（graph に実体が無い）。parent はその箱へ入る線が 1 本のときの元 |
| `remove` | `- e5 (kind) "文言"` | graph からノードを消した（図だけの箱なら［図 v］付き） |
| `set` | `e4: name "旧" → "新"` ／ `e4: props.role "a" → "b"` | graph のノードの name・type・sublabel・parent・props の値 |
| `label` | `e4: label "旧" → "新"［図 v］` | 図の箱の文言（graph から継承した文言を箱の上で書き換えた＝図の上書き） |
| `move` / `resize` | `e7: 移動 (x,y)→(x,y)［図 v］` ／ `e7: 大きさ (w×h)→(w×h)［図 v］` | 図の箱の位置・大きさ |
| `view-set` | `e7: 図の style … → …［図 v］` | 図の箱の type・sublabel・style・icon・link |
| `show` / `hide` | `e3: 図に出す［図 v］` ／ `+ 図の線 a → b［図 v］` | 図に出す・外す（graph はそのまま） |
| 線 `add` / `remove` / `set` | `+ 線 c9: a → b (contains)` | graph の線 |
| `view-add` / `view-remove` | `+ 図 v "題"（箱 n 個）` | 図そのもの |
| `adopt` / `reject` | `✓ 採用 e7 "…"` ／ `✗ 却下 e7 "…"` | 提案の判定（下） |

- **提案の判定**は汎用の印 `props.proposal: true` だけで決める（D4: 残せば採用・消せば却下）。読み込んだ時点で**図に出ていた**提案のうち、
  残っているもの＝採用、graph から消したか出ていた図のすべてから外したもの＝却下。図に出ていなかった提案は人が見ていないので判定しない。
  ダイアログのチェックで判定を送らないこともできる。却下した提案の箱・線の消滅は重ねて出さない。
- **重ねて出さない**: 箱を外したことで消えた線・graph に足したノードを図に出したこと・新しい箱の親を決めた線は、それぞれ 1 件にまとめる。
- **継承した値を図で直したら上書きにする**: 台帳（graph）から継承した文言・形（`__inherited`）は保存時に剥がすので、
  箱に直接書く・インスペクタで直すときは印を外す（`ownField`）。直さないと書き換えが保存・差分から黙って消えていた。
- **コピーできない所**（埋め込み表示・権限なし）では、ダウンロードではなく**選んでコピーできる欄**を出す（ダウンロードが動かない埋め込みがある）。ファイルへの書き出しは欄の下の予備。
- **ハンドルにも id**: 選択中のサイズ変更ハンドルは箱の `data-id`（と `data-entity`）を、線の経由点ハンドルは線の `data-id` を持つ。
  埋め込み表示のコメントは付けた要素の CSS セレクタを持ってくるので、ハンドルの上に付いても箱が分かる。図の箱の `g` は id が graph と違うとき `data-entity` も持つ。

## §65 見た目の表（tagStyles）と凡例 — 2026-10-22

> 箱の色や線を図ごとに手で塗り、凡例も箱で手描きしていた（コードの図の道具がそうしていた）。
> **tag に見た目を 1 回だけ対応づける**と、箱の見た目と凡例が図から自動で出る。

### 65.1 スキーマ
```jsonc
{ "project": {
    "tagStyles": {                       // tag → { 凡例の名前, 箱の style（§52 と同じキー） }
      "key:load":  { "label": "読み込み", "style": { "stroke": "#c2410c", "strokeWidth": 2 } },
      "key:solve": { "label": "解く",     "style": { "stroke": "#c2410c", "strokeWidth": 3.5, "bold": true } } } },
  "diagrams": [ { "meta": { "id": "d1",
      "tagStyles": { "key:solve": { "label": "解く（この図だけ）", "style": { "fill": "#ffedd5" } } },   // 任意: 同じ tag を上書き・追加
      "legend": false } } ] }            // 任意: この図は凡例を出さない（箱の見た目は当てる）
```

### 65.2 規則
- 箱の tag は、図の箱の `tags` と graph ノードの `tags` を合わせて見る。表の**並び順で最初に当たった行**を使う。
- **人が付けた `style` がある箱には当てない**（手置きが勝つ・§2 と同じ）。
- 当てた style は派生。保存（`projectToJSON`）で剥がす。ただし人がその後で書式を変えていたら、人の style として残す。
  表の無い JSON は今まで通りバイト安定。
- 凡例の行は、**その図に出ている箱が持つ tag だけ**を表の並び順で出す。名前は `label`（無ければ tag）。
- 置き場所: 図の右端の外（32px）に、上端をそろえて置く（`legendLayout()`・純関数）。Fit と画像の書き出し（`exportSVG`）は凡例を含む。
- 描くのは 2D（flat）だけ。2.5D / 3D は凡例を出さない（箱の見た目は当てる）。

### 65.3 検査
`verification/verify.mjs` の §65（見本 `verification/fixtures/legend_source.json`・架空）: 表の行が当たる／手置きが勝つ／
凡例は出ている tag だけ・表の順／`legend:false` と `meta.tagStyles`／保存で剥がれる・人が直した style は残る／
画面の凡例は箱の右・上端そろえ／書き出しの viewBox が凡例を含む。

## §66 ソースの行へ飛ぶ（line・sourceUrl）— 2026-10-22

> コードの図の箱は `props.path` と `props.line` を持っていたが、「開く」は抜粋かファイルの頭を出すだけで、
> どの行の箱なのかは読む人が探していた。**開いたら該当行に印を付けてそこまで送る**。
> 本文が手元に無い場所（非公開 viewer など）では、元の場所（GitHub など）の該当行を別のタブで開く。

### 66.1 スキーマ
```jsonc
{ "project": { "visibility": "private",
               "sourceUrl": "https://github.com/<owner>/<repo>/blob/main/${path}#L${line}" },   // 任意
  "graph": { "nodes": [ { "id": "f", "props": { "path": "src/run.py", "line": 30, "preview": "src/run.py:28\n   28  …" } } ] } }
```
- `props.line` は 1 始まりの整数。`preview` は各行の頭に行番号を持つ抜粋（コードの図の道具の形）。

### 66.2 規則
- `openTargetOf()` は `line` を、private の図で `sourceUrl` があれば `lineUrl`（`${path}` は区切りごとに URL エンコード、
  `${line}` が無い箱は `#…${line}` の部分を落とす）を足す。http / https 以外の型は捨てる。
- **`lineUrl` は public の図では作らない**（private のリポジトリの場所を世界へ出さない）。
- `lineUrl` は「新しいタブで開く」リンクにだけ使う。取得も埋め込みもしない（§12.4 のまま）。
- 他に開き先が無くても `lineUrl` があれば「開く」を出す（本文は無く、リンクを案内する注記だけ）。
- 表示: 見出しに `path : line`。テキストは 1 行ずつ分け、抜粋は行の頭の番号で、全文は何行目かで該当行に印
  （`.de-open-hl`）を付け、開いたらその行まで送る。中身は `textContent` だけ（§12.4）。Markdown は対象外。

### 66.3 検査
`verification/verify.mjs` の §66（見本は §65 と同じ。private の宣言と抜粋は配る見本に入れられないので検査の中で足す）:
line と lineUrl の組み立て／public では作らない／エンコード・`${line}` 無し・http 以外の拒否／
抜粋と全文（sourceRoot 経由）で該当行に印・見える位置／リンクは新しいタブ・noopener／開いてもプロジェクトは変わらない。

## §68 「開く」のコードは右ペインに出す — 2026-10-24

> 「開く」のモーダルが図を隠すので、コードと図を見比べられなかった。**コードは右ペインに出し、図は左に残す**。

- 開き先がテキスト（Markdown を除く）か抜粋（`kind: "preview"`）なら、右ペインが**コード表示**に切り替わる。
  HTML・画像・Markdown・バイナリは広さが要るので、従来どおりモーダル（§12.3）。
- コード表示の中身は §12.3〜§12.5・§66 と同じ（取得の規則・`textContent` だけ・該当行の印とスクロール・ソースの行リンク）。
- 別の箱を選ぶと、右ペインはその箱のコードに替わる。開けない箱を選ぶ・選択を外す・✕ を押すと説明欄に戻る。
- 右ペインを畳んでいたら開く。開いてもプロジェクトは変わらない（§12.4 の検査をそのまま当てる）。
- 検査: `verification/verify.mjs` の §68 と、g14a・g14b・§66（モーダルか右ペインのどちらかを読む）。

（同じ PR で）`validate`: `select` の図で座標の無い手置き（`link`・`style` だけの重ね書き・§2-1）には「x,y 未指定」の警告を出さない。`layout` だけの図は従来どおり警告する。

## §67 layered のフローチャート対応（#2 ループの切り方）— 2026-10-24

> ループ（閉路）のある図で、どの辺を「戻り」とみなすかが **id の名前順**で決まっていた。
> 判断の菱形の id が名前順で先に来ると、菱形が最上段に上がった（依頼の見本で実測）。

- layered は、閉路を **入口（入る辺の無い箱）から、図に書いた順に** 深さ優先でたどって切る。隣も辺を書いた順にたどる。
- 閉路の無い図は、切る辺が無いので配置は変わらない（書いた順を入れ替えても同じ・検査あり）。
- 全ての layered の図に効く（2026-10-24 ユーザー決定）。この変更で配置が変わったのは、閉路を含む
  nested の図（内側を layered で並べる）と依頼の見本だけ。
- 検査: `verification/layout_algos.test.mjs` の §67。

### §67 #1 戻り線の通り道 — 2026-10-24

> 戻り線（ループを閉じる線）が前向きの線に重なり、どこへ戻るのか読めなかった。

- layered の図で、行き先が出どころより流れの上手（TB は上・LR は左）にあり、**行き先から出どころへ他の線でたどり着ける**
  線を戻り線とみなす。上を向くだけの線（帯の折り返し・層帯・手置き）はループを閉じないので対象外。
- 戻り線は出どころの右辺（LR は下辺）から出て、間の段にある箱と枠の外側 +24px の通り道を通り、行き先の同じ辺へ入る
  （2026-10-24 ユーザー決定: 右側）。出どころ・行き先の段に他の箱があれば、段の外へ一度ずらしてから通り道へ出る。
- 戻り線が何本もあれば、短いものほど内側の通り道（16px 間隔）。経由点（waypoints）を手で引いた線・straight・curve は触らない。
- 位置は派生（保存しない）。座標は変わらず、線の形だけが変わる。今ある図で形が変わるのは、ループを閉じる線を持つ図だけ
  （構造図の imports に 6 本、架空の見本の overview_auto に 1 本）。
- 検査: `verification/back_edge.test.mjs`（合成データ・TB/LR・箱と枠を貫かない・手置きは不変）。

### §67 #3 枠はレイアウトに参加する — 2026-10-24

> layered は枠（groups）を知らずに並べていたので、ループ枠の中に外の箱（Load・End・Write log）が入り込んだ。

- layered の図では、枠（段の帯 `platform`・派生の枠・座標を手で決めた枠を除く）を**並べる段階から**扱う（2026-10-24 ユーザー決定: block）。
  1. 段の中の並び: 枠のメンバーを隣どうしに寄せる（かたまりの位置はメンバーの重心の平均）。
  2. 同じ段の他の箱: 枠の境目に枠の余白（`pad`、既定 24）の分の間をあけ、枠がかかる全ての段で、枠の外接＋余白＋nodeSep より内側にいる外の箱を、その側ごと外へずらす。
  3. 段の間: 枠の上は見出し 14px＋余白、下は余白を足しても 24px あくよう、足りない分だけ段の間を広げる（rankSep 90・pad 30 なら足さない）。
- 箱が 2 つの枠に入っていれば先に書いた枠だけを見る。枠の入れ子は今回は扱わない。
- 今ある図で配置が変わったのは、layered で `container` 枠を持つ overview_auto（構造図と架空の見本。枠の外の外部サービスの箱が枠の余白の分だけ外へ出た）。
- 検査: `verification/layout_algos.test.mjs` の §67 #3（TB/LR・枠の中に外の箱が無い・座標 >= 0・重なりなし・枠なしは従来と同一）。

## §69 layered の列の折り返し（layout.columns・breakBefore）— 2026-10-24

> 縦に長いフローチャートを layered に任せると 1 列で縦長になり読めなかった。code-map は列の折り返しのために自前で座標を決めていた。

- `layout.columns`: `"auto"`（1〜4 列のうち、縦横比が 16:9 に一番近いもの）か、列の数。省略すると従来と同じ（1 列）。TB の図だけで効く（2026-10-24 ユーザー決定。LR は今の `maxBandLength` のまま）。
- 切ってよいのは段 g-1 と g の間で、次をすべて満たすところだけ:
  1. その間をまたぐ前向きの線がちょうど 1 本（分岐の途中でない）
  2. その間をまたぐ戻り線が無い（ループの途中でない）
  3. その間をまたぐ枠（§67 #3 の枠）が無い
  4. どの列も段が 2 つ以上（始め・終わりだけの列を作らない）。印の付いた箱だけが列の尻に残らない
- 箱の `breakBefore: true`: その箱の前で切るのを優先する（印の無い切れ目は 1 つにつき 0.5 の罰。列が 1 つ増えるごとに 0.1）。
- 列の頭と尻には印の場所（90px）をとり、列の間は rankSep＋48px。枠で押し出した分が隣の列に食い込んだら、後ろの列ごと右へずらす。
- 列をまたぐ線は ①②… の丸印に付け替える（2026-10-24 ユーザー決定）。印の箱（`__colMark`）と上の印→行き先の線は**派生**で保存しない。元の線は `__viaOut`（派生）を持ち、出どころ→下の印までだけを描く。
- §67 #1 の戻り線の通り道は、自分の 2 箱から外側へ **すぐ続く**（72px 以内の）箱と枠だけを越える。以前は流れ方向の範囲にかかる全ての箱を越えていたので、隣の列があると通り道が図の端まで飛んだ。
- 検査: `verification/columns.test.mjs`（架空の見本 `fixtures/flow_wrap.json`）。
- 2026-10-24 修正: 列に折り返した図では、戻り線の通り道を**自分の列の中**で決める（列＝x の範囲が重なる箱のかたまり）。隣の列の箱と枠は越えず、隣の列の戻り線とも通り道を取り合わない。列の間は箱だけでなく枠の外接から rankSep＋48px あける。以前は 2 列目の戻り線が先に通り道を取り、1 列目の戻り線が図の右端まで押し出された（code-map の掘り下げ図 flow~mesh_hull で実測）。検査: `columns.test.mjs` の「a back edge stays inside its own column」（修正前のコードでは落ちる）。
- 2026-10-24 修正（code-map が layered へ乗り換えた後の見た目 2 点）:
  - 列に折り返した図では、線の無い孤立した箱（注記など）を下端ではなく**右端の列のさらに右**（枠の外接から rankSep＋48px）へ、上揃えで縦に積む。以前は §3 の末尾グリッドで 1 列目の下に落ちた。列の無い図は従来どおり末尾グリッド。
  - `validate`: 自動配置のある図（`layout.algorithm` が `none` 以外）では「x,y 未指定」を警告しない。座標を書かないのが普通の使い方だから。`layout: none` の図だけが従来どおり警告する（前の決まり「`layout` だけの図は従来どおり警告する」を改める）。
  - 検査: `columns.test.mjs` の「an isolated note goes to the right…」と validate の 2 件、`verify.mjs` の validate の 1 件。

## §70 layered の段を飛ばす線の通り道 — 2026-10-25

- 対象: TB の layered の図の前向きの線で、今の通り道が出どころ・行き先以外の箱を貫くものだけ（2026-10-25 ユーザー決定: 配置は変えず通り道だけ直す・TB だけ）。貫かない線の通り道は 1px も変わらない。
- 通り道: 出どころの下辺から少し下りて、途中の段の箱の左右の外のうち**出どころに近い側**（同じなら左）へ寄せ、まっすぐ下る。行き先の上端の BACK_GAP（24px）手前で曲がり、行き先の上から入る。途中の箱が続けて並ぶなら、続く箱の外まで寄せる。
- それでも箱を貫くなら今の通り道のまま（悪くはしない）。
- 触らないもの: 手で引いた経由点（waypoints）・直線/曲線・リフトエッジ・戻り線（§67 #1）・列の印（§69）・LR の図・出どころが下辺以外（名指しの左右ポート）から出る線。
- 実測: pyrankine のコード図で箱を貫く前向きの線 3 → 0 本。リポジトリ構造の図（TB）は 0 本のまま（差 0）。LR の imports の 198 本は別の問題として残す。
- 検査: `verification/skip_edge.test.mjs`（架空の見本 `fixtures/flow_wrap.json` の分岐 b2 →(yes) b4）。

## §71 コードの読みやすさ（ダブルクリックで開く・GitHub / VS Code 風の表示）— 2026-10-25

- ダブルクリック（ロック中＝読むとき）: 優先は **掘り先（`link`）→ 開ける実体**（`props.href`・`sourceRoot`＋`props.path`・`props.preview`）。掘り先の無い箱は、ダブルクリックで「開く」（O キー・右ペインの「開く」と同じ）になる。以前は最後の箱だけ「開く」を押す必要があった（2026-10-25 ユーザー指摘）。
- コード表示（右ペイン・「開く」のモーダル。Markdown のプレビューは対象外）: 白地（ダークは #0d1117）・等幅 13px・行間 1.5・枠 1px・角丸 6px。左に行番号の列（薄灰・右寄せ・選択されない＝コピーにコードだけが入る）。横は折り返さずスクロール。該当行は薄黄の帯と左端 3px のアクセントの線、開いたらその行を真ん中へ送る。
- 色分けは依存ゼロの自前（`src/code_view.js`・2026-10-25 ユーザー決定）。言語は拡張子で決める（py / js・ts / C 系 / VBA 系 / シェル・YAML 系 / JSON）。キーワード・文字列・コメント・数・関数名・定数・デコレータを GitHub の配色で塗る。行をまたいで追うのはブロックコメントと三連引用符だけ。知らない拡張子は色分けせず、行番号と帯だけ付ける。
- 抜粋（`props.preview`）は 1 行目の「path:line」を落とし、各行の頭の番号を行番号の列へ移す。中身は textContent だけで組み立てる（§12.4 はそのまま）。
- 検査: `verification/code_view.test.mjs`（字句分け 10 件）、`verify.mjs` の §71（ダブルクリックで開く・行番号の列と色分け）。

## §72 箱の説明を AI に頼む・吹き出しは「種別＋説明」だけ — 2026-10-25

- **吹き出し（§40 を置き換え）**: 出すのは **種別（1 行目・小さく灰色）と説明** だけ。説明の無い箱は「説明なし」（斜体・薄く）と出す＝説明が足りない箱が見え、AI に頼む合図になる。パス・内訳（composition）・子の件数は右ペインだけに出す（2026-10-25 ユーザー決定）。§40.2 の「説明もパスも無い箱では出さない」はやめた。
  - 種別の名前: 箱かエンティティの tag のうち tagStyles（§65）に `label` があるものを先に使い、無ければエンティティの種別（kindLabel）。枠は「枠」。
- **右ペインの「AI に頼む」**（説明の行の下）: その箱 1 つの依頼文をクリップボードへコピーする（失敗したら `<図id>.describe.md` を保存）。外部への通信はしない。
- **VIEWS の見出しのロボットのボタン**: 今の図で説明の無い箱（AI の説明で `descriptionStale` のものを含む。列の印・実体の無い派生の箱は除く）をまとめた 1 つの依頼文をコピーする。
- 依頼文（Markdown）に入れるもの: プロジェクト・図の名前と id／箱ごとに 名前（sublabel）・`target`・種別・tag・`path:line`・前の箱と次の箱（線のラベル付き）・掘り下げ先の図・今の説明と来歴。ラベルの改行は空白にする。
- 返し方: `<プロジェクトid>.proposals.json`（§11）の `set-props`（`description` と `descriptionSource: "ai"`）。根拠（読んだファイルと行・推定であること）は `rationale` に書く。人の説明（human）は上書きしない。受け取ったら File ▸ Open proposals… で箱ごとに決め、`bin/apply.mjs` で反映する。`descriptionBasis` はこの依頼では任意（付けるなら §9 の通り）。
- 右ペインの説明の欄はそのまま（人が直すと `descriptionSource: "human"`）。
- 検査: `verify.mjs` の §72（吹き出しの中身・依頼文の中身・一括の対象・ボタンの有無）。

## §73 提案ファイルを URL で開く（?proposals=）— 2026-10-25

- `?proposals=<相対パス>` で提案ファイル（§11）を読み、PROPOSALS タブに出す。`&proposal=<id>` を付けるとその提案を選んだ状態で開く。リンク 1 つで ✓ / ✗ まで進める（スマホでもファイルを選ばずに済む）。
  - 例: `index.html?src=../../data/diagrams/<図>.json&proposals=../../data/diagrams/<名>.proposals.json&proposal=P-desc-1`
- 読むのは**同じオリジンのファイルだけ**。他のオリジンや読めない URL はステータスで知らせ、何も読まない。プロジェクトは変えない（§11.5 はそのまま）。
- 判定（✓ / ✗）の保存先はファイル名ごと（§11）。URL から読んだときのファイル名は URL の最後の部分。
- `?src=` が無いとき（埋め込み・サンプル）も、読み込んだ図に対して開く。
- 検査: `verify.mjs` の §73（選んだ状態で開く・他のオリジンは読まない）。

## §74 提案の op を「箱の名前＋提案された値」で読む — 2026-10-25

- 右ペインの op 1 件の見出しは**箱の名前**（図の箱のラベル＋サブラベル、無ければエンティティ名）。その下に**提案された値そのもの**（`description` は「説明」、`physics` は「物理的意味」など。来歴の印 `descriptionSource` 等は出さない）。`set-tags` は足す／外すタグ。以前は「プロパティ設定 (physics, descriptionSource): <id>」の 1 行だけで、どの箱に何を書くのか読めなかった（2026-10-25 ユーザー指摘）。
- op の種類と target は小さく下に残す（apply と突き合わせるため）。対象の箱が見つからない op は従来どおり 1 行で出す。
- op の行を押すと、その箱がある図へ移って箱を選ぶ（画面の外なら真ん中へ動かす）。右ペインは提案のまま、読んでいた位置も保ち、押した op の左に印を付ける。
- 検査: `verify.mjs` の §74（見出しと値・押すと箱が選ばれる）。

## §75 枠の幅をそろえる・集約線は数だけ — 2026-10-25

- `layout.alignFrames: true`: container 枠も platform（§23.1）と同じ規則でそろえる。縦に積んだ枠は**一番広い枠の幅**に、横に並べた枠は高さに。明示矩形（x, y, w, h）の枠は人の意図なのでそのまま。枠の大小に意味が無い図（モジュールの役割グループ等）むけ。無指定なら従来どおり中身なり。中の箱の左寄せは図を作る側（座標）で行う。
- `layout.liftLabel: "count"`: 集約線（§7.4 nested・§16 lift）のラベルを「×N」だけにし、**1 本のときは出さない**（「calls ×1」は線そのものと同じことしか言っていない・2026-10-25 ユーザー指摘）。双方向は「×N/M」で、どちらも 1 なら出さない。本数は `props.count` に残り、右ペインで読める。無指定なら従来の「<rel> ×N」。
- 検査: `verify.mjs` の §75。

## §76 関数構成を読める図にする（枠を塊で並べる・線を控えめに・view-only）— 2026-10-25

ユーザー指摘（2026-10-25）:「MODEL はリアルなフォルダ構成だけでいい」「関数構成の矢印がぐちゃぐちゃで読めない」。

- `layout.groupBlocks: true`（layered 専用）: container 枠を **1 つの塊**として並べる。① 枠ごとに中身だけを同じ向きで並べる ② 枠を「中身の外接＋余白 pad＋見出し 14px」の箱に置き換え、枠に入らない箱と一緒に、枠をまたぐ線（中身→枠に読み替え・重複と枠内の線は除く）で並べる ③ 中身を枠の位置へずらす。§67 #3 の frames は段の中で寄せるだけなので、段をまたぐ枠どうしが重なることがあった（実測: 関数構成 19 ファイル・6 枠で重なり）。ここでは構造的に重ならない。
  - 枠の幅は**見出しが収まる幅**まで右へ広がる（レイアウトも同じ幅を確保する）。見出しが長いと枠が横に伸びるので、枠の label は名前だけ（「ソルバ本体 / Solver core」）にし、説明は `description` へ。
  - 箱は最初に出てきた枠にだけ属す。`layout.layerBands`（§21）とは併用しない（帯が勝つ）。
- `layout.quietEdges: true`: 何も選んでいないときは線を薄く（opacity .28）、選んだ箱につながる線だけ濃く戻す（`.de-near`）。2D・2.5D。線の多い図むけ。無指定なら従来どおり。
- **tag `"view-only"`**: 要約図のためだけに作った箱（モジュールのグループ・処理ステップ・凡例など）に付けると、左 MODEL の木と検索に出さない（配下も）。図には出る。MODEL は実物（フォルダ・ファイル・関数）の木。
- select のある図でも `diagram.nodes` の `{ id, link }` は効く: 選ばれた箱と同じ id なら手置きが勝って link が残り、選ばれていない id の箱も手置きとして描かれて押すと図へ移る（検査済み）。
- `select.rels` は**空配列も未指定と同じ＝全種類**。graph の線を 1 本も出したくない図は、存在しない rel（例 `["-"]`）を書く。

**code-map の関数構成（③ が合わせる形）:**

```json
{
  "select": { "ids": ["<ファイル id>", "..."], "depth": 0, "lift": true, "rels": ["calls"] },
  "layout": { "algorithm": "layered", "direction": "LR", "liftLabel": "count", "groupBlocks": true, "quietEdges": true },
  "groups": [{ "id": "mgrp~solver", "kind": "container", "label": "ソルバ本体 / Solver core", "members": ["<ファイル id>", "..."] }]
}
```

- 呼ぶ側が左・呼ばれる側が右（calls の向きに layered LR を掛けるだけ）。グループはモジュール構成と同じ `mgrp~*`（`props.group`）から作る。nested（§7.4）ではなく select＋lift にするのは、nested の枠が `contains`（フォルダ）で決まり、役割グループの枠を入れられないため。
- 検査: `verify.mjs` の §76。

## §77 コメント欄（箱と線に自由なメモ）— 2026-10-27

ユーザー（2026-10-27）:「図ツールの時に、コメント入れたりするところってありましたっけ？」「自前で、コメント欄もつけましょう」。計画シート `diagram_comments_20261026` の回答（推奨どおり）で決めた。

- **付ける先**: 箱と線。宛先は graph の id（箱は `entityId`・線は `relationId`。無ければ図の id）なので、同じ箱なら別の図からも同じコメントが見える。
- **右ペイン**: 箱か線を選ぶと、要約の直下（描く図では先頭）に「コメント / Comments（N）」が出る。書いて「追加」か Ctrl+Enter。「済にする」で対応済みの印（線で消し、数えない）・✕ で消す。読み取りモード（錠）でも書ける（図は変えないため）。
- **図の上**: 済でないコメントの数を 💬 N で、箱の右上の角・線の中央（ラベルがあればその右）に出す。2D だけ。**SVG・PNG・PPTX の書き出しには出さない**（`exportSVG` が外す）。
- **残し方**: 図の JSON には入れない（生成図は再抽出で作り直されるため。§11.5 と同じく `projectToJSON` はバイト安定）。ブラウザ（`localStorage` の `de-comments:<project.id>`）に下書きし、File ▸ Export comments ⬇ で `<project.id>.comments.json` に書き出す。
- **読み戻し**: File ▸ Open comments… か URL の `?comments=<相対パス>`（同一オリジンだけ・§73 と同じ）。下書きへ混ぜ、同じ id は読んだ側が勝つ。

```json
{ "comments": [
  { "id": "C-…", "kind": "node", "target": "<graph の id>", "diagram": "<図 id>",
    "text": "…", "author": "human", "createdAt": "<ISO>", "resolved": false } ] }
```

- **AI へ**: 右ペインの「🤖 コメントを AI に頼む」（その箱・線）と、何も選ばないときの「🤖 まとめて AI に頼む」（この図に出ている箱・線）が依頼文をコピーする。済のコメントは入れない。依頼文は箱の文脈（§72 と同じ）・線の両端と、コメントの id を持つ。AI は直すものを提案ファイル（§11）で返し、提案の `comments` に答えたコメントの id を書く。答えだけのものは本文に id ごとに書く。
- **公開**: コメントには private のパスや事情が入る。`*.comments.json` は公開する配信先に置かない（認証付きの配信先だけ・§14）。ツールを配るときも中身のファイルは含めず、仕組み（このツールのコード）だけを配る。
- 検査: `verify.mjs` の §77。

## §78 STL を直接開く（?src=<…>.stl）— 2026-10-28

依頼（2026-10-28）:「図ツールで STL を直接開けるようにしてください（graph JSON への変換はしない方針です）」。計画シート `stl_view_20261028` の回答（推奨どおり）で決めた。**graph JSON のスキーマは変えない**。URL の読み方を 1 つ足すだけ。

- **振り分け**: `?src=` のパスが `.stl` で終わる（大小文字を問わない・`?`/`#` の後ろは見ない）ときは、図の編集画面を作らず STL の 3D 表示だけを出す。`.json` はこれまでどおり。同一オリジンの相対パスを推奨（`?src=../../data/parts/hull.stl`）。
- **形式**: binary と ASCII。binary は「80 byte ヘッダ＋面数＋面ごと 50 byte」の大きさが合うことで見分ける（`solid` で始まる binary が実在するため、先に大きさで判定）。ファイルの法線は読まず、面の向きから作り直す。
- **単位と向き**: STL には単位が無いので **mm とみなす**（画面に明記）。外寸の対角が 5 未満なら「m 単位で書き出したかもしれない」と出す（10 mm 角の部品で出ないように 2026-10-28 に 20 → 5）。**Z を上**として表示する。
- **測る**（`src/stl.js`・純関数）: 外寸（bbox）・最小の角・体積（原点と各面の四面体の符号付き体積の和の絶対値。内向きなら注記）・閉じているか（座標で同じ頂点を 1 つとみなし、どの辺もちょうど 2 面で共有）。閉じていなければ体積は「参考値」とし、穴の縁の辺の数を出す。
- **操作**（`src/stl_view.js`）: 回転（1 本指・左ドラッグ）・ズーム（ホイール・ピンチ）・移動（右/Shift ドラッグ・2 本指）・Fit。📏 2 点距離（タップした面のいちばん近い頂点に吸着。Δx/Δy/Δz も出す）。断面（X/Y/Z の 1 軸・bbox の中の位置をスライダーで。clippingPlanes）。色と半透明。
- **大きさの上限**: 10 MB まで確認なしで開く。10〜50 MB は「大きいファイルです」と出し、「それでも開く」を押したら開く。50 MB を超えたら読まない（Content-Length があればダウンロード前に止める）。binary 10 MB ≒ 20 万面。
- **読めないとき**: 白画面にせず「✗ STL を読めません」とファイル名・理由・次の手を出す（HTTP の失敗・空・形式不明・vertex の数の不整合・数でない座標・上限超え）。
- **複数の STL**: `?src=a.stl&src=b.stl` と `src` を繰り返すと部品として並べる（位置は STL の座標のまま。§78.3）。読めない部品は理由を残して飛ばし、ほかは出す。
- three.js は 3D 表示（`webgl_three.js` の `loadThree`）と同じ同梱版を使う。新しい外部ライブラリは入れない。
- 検査: `verification/stl.test.mjs`（読み取り・測定・壊れたファイル・URL 判定・20 万面の速さ）。

### §78.2 図の画面で開く（ツリー・図の箱 → 中央・右ペイン）— 2026-10-28

依頼（2026-10-28）:「STL 表示を、別の画面ではなく今の図ツールの GUI に組み込んでほしい」。計画シート `stl_gui_20261028` の回答（推奨どおり）で決めた。

- **開き先の種類**: `openKindOfPath` が `.stl` を `'stl'` にする（§12.5）。抽出器も同じ判定なので STL の中身は読まない（binary・image と同じ扱い）。
- **入口**: MODEL ツリーの .stl 行（立方体の印）をダブルクリック、図の .stl の箱をダブルクリック、右ペインの「開く」。どれも同一オリジンの開き先（`sourceRoot`＋`path` か `href`）だけ取りに行く。別オリジンは今までどおりリンクだけ（§12.4）。
- **中央**: 図（viewport）を隠して STL の 3D 表示に切り替える。上の帯に「← 図へ」・ファイル名・形式と面数。図は壊さないので、戻ると同じ図・同じ選択のまま。図を移る・ツリーで別の行を選ぶ・プロジェクトを読み直すと閉じる。
- **右ペイン**: STL を開いている間は STL の欄（外寸・体積・閉じ判定・2 点距離の結果／2 点距離・断面・色・透明・Fit）。
- **図の JSON は変わらない**（STL は graph に入れない。開く前後で `projectToJSON` が同じ）。
- **部品の一覧**: 表示は `StlScene` の `parts[]`（id・名前・URL・測定値・色・透明・表示）で持つ。位置は STL の座標のまま。複数を並べる操作は次の段で足す（ツリーで選んで追加する形）。
- **単独画面**（`?src=*.stl`・§78 本文）は残す。中身は同じ `StlScene` と欄の部品を使う。
- **配信**: 非公開の配信先へ実ファイルを置くとき、STL だけ 25 MiB まで置く（他は 2 MB）。配信先（Cloudflare Pages）の 1 ファイルの上限が 25 MiB のため。それより大きい STL はツリーからは開けない（`?src=` と手元のサーバなら 50 MB まで）。
- 検査: `verify.mjs` の §78（ツリー → 中央・右ペイン → ← 図へ・図の箱の「開く」・JSON 不変）。
- ⚠ 中央の帯・右ペインの「← 図へ」「Fit」は §78.3 で外した（メニューへ寄せた）。

### §78.3 表示の改善と部品を並べる — 2026-10-28

依頼（2026-10-28）: 色見本が見えない／メニューと二重の操作を減らす／メッシュ表示と穴の縁／右ペインを見出しと表で整理／ツリーで複数の STL を選んで並べる。計画シート `stl_ux_20261028` の回答で決めた（帯は「帯ごと消す」）。

- **中央はキャンバスだけ**（上の帯なし）。名前・形式・面数は右ペインの「部品」に出す。
- **メニューが STL に効く**: ← は「STL を閉じて図へ戻る」（STL 表示中は図の履歴が無くても押せる）。Fit（アイコンバー・View メニュー）は STL のカメラを合わせる。投影（2D/2.5D/3D）・戻す・やり直す・＋（パレット）は止める（View メニューから投影を選んだら STL を閉じてから切り替える）。
- **右の欄**（`renderStlPane(box, scene)`・単独画面と図の画面で同じ部品）: 見出し **部品 / parts・形状 / geometry・表示 / display・測る / measure**。
  - 部品: 色の小さな見本・名前・👁（隠す）・✕（外す）。行を押すと「表示」がその部品に効く。全部外すと図へ戻る。
  - 形状: 外寸・最小・最大を **X・Y・Z の表**（桁ぞろえ）で。体積と ✓ 閉じている／⚠ 閉じていない。面数と「単位 mm とみなす」を 1 行。全部品を合わせた値。
  - 表示: **色見本（22px 角＋16 進。押すと色を選ぶ）**・透明・メッシュ（面／面＋辺／辺）・穴の縁を赤で示す。
  - 測る: 📏 2 点距離（距離と Δ の表）・断面。
- **メッシュ表示**: 既定は面だけ。面＋辺・辺だけは辺の線（WireframeGeometry）を要るときに作る。
- **穴の縁**: 1 面だけが使う辺（`boundaryEdges`・`src/stl.js`）を赤い線で出す。閉じていない部品だけ。既定 ON、欄で消せる。
- **部品を並べる**: STL 表示中、ツリーの .stl 行に「＋」が出る（表示中の部品は ✓）。Ctrl（Mac は ⌘）＋ダブルクリックでも足す。普通のダブルクリックは差し替え。色は `STL_PALETTE` を順に割り当てる。位置は STL の座標のまま。
- 図の JSON は変わらない。`StlScene.parts[]` はそのまま（`selected`・`meshMode`・`showHoles` を足した）。
- 検査: `verify.mjs` の §78（帯なし・見出しと表・色見本・メニューの ← と Fit・メッシュ表示・＋と Ctrl＋ダブルクリック・穴の縁）と §78.1（`?src=` を 2 つで 2 部品）。`stl.test.mjs` に穴の縁。
- 2026-10-29 修正: ✕ で外した部品のツリーの「＋」が ✓（押せない）のまま残り、足し直せなかった。部品が変わるたびに「＋」を合わせ直す（`syncStlAddButtons`）。

### §78.4 部品を動かす・複製する — 2026-10-29

依頼（2026-10-29）:「追加した後に場所って移動できますか？同じ図を二つ配置するとか」。計画シート `stl_place_20261029` で決めた。

- **配置 / placement**（右の欄・部品の次）: 選んだ部品の **移動 X・Y・Z（mm）** を数値欄で。Enter／欄を離れると効く。↑↓ キーは刻み（0.1／1／10 mm を選ぶ）で動かしてすぐ効き、欄から外れない。**回転は軸ごとに 90° ずつ**（部品の外寸の中心まわり）。「元へ」で移動 0・回転 0。
- 持ち方: `part.pos`（mm）・`part.rot`（度・90 の倍数）。three の group に位置と回転を持たせ、**STL の座標そのものは変えない**。`scene.setPlacement(id, { pos, rot })`。
- 測り直し: 形状の外寸・断面の位置・2 点距離（吸着する頂点）は動かした後の座標。体積は変わらない。
- **複製**: 部品一覧の ⧉、または表示中の部品のツリーの「＋」。ファイルを読み直さず、同じ形をもう 1 つ置く。id は `<元>#2`、名前は `<元> (2)`。いま並んでいる全部品の右（＋X）に 10 mm 空けて置く。色は次の色。
- 配置は残さない（閉じると元に戻る）。図の JSON は変わらない。保存の形は ③ 組立の段で決める。
- 検査: `verify.mjs` の §78.4（数値・矢印キー・90° 回転・元へ・⧉・ツリーの「＋」で複製）。
- ⚠ 回転の順番は §78.5 で URDF の rpy（固定軸 X→Y→Z）に直した（最初の版は three の 'XYZ' ＝ R = Rx·Ry·Rz で逆だった）。

### §78.5 配置の往復（⧉ 配置をコピー ⇄ ?pose=）・回転の数値 — 2026-10-30

依頼（2026-10-29・cad_kit から）:「3D で並べた部品の配置を cad_kit の robot.json に戻せるようにしてほしい。約束は x_world = R·x_stl + pos」。計画シート `stl_pose_20261030` で決めた。**graph JSON のスキーマは変えない**。

- **配置の約束**: `x_world = R·x_stl + pos`。`pos` は mm、`rot` は度。**R = Rz·Ry·Rx（固定軸で X→Y→Z の順＝URDF の rpy）**。three では Euler の order `'ZYX'`。
- 画面の「移動」t は部品の外寸の中心 c まわりに回したあとのずれ。書き出すときは **pos = c + t − R·c** に畳み込む（`poseOf`）。読むときはその逆（`placementFromPose`）。どちらも `src/stl.js` の純関数。
- **⧉ 配置をコピー**（配置の欄）: 全部品（隠した部品も）の `[{ "file", "pos", "rot" }]` をクリップボードへ。`file` は STL のファイル名だけ。複製した部品は同じ file が 2 回出る。pos は 0.001 mm、rot は 0.001° で丸める。クリップボードが使えないときに備えて、同じ JSON を欄にも出す（部品や配置が変わると消える）。
- **?pose=<url>**（単独画面だけ）: `[{file,pos,rot}]` か robot.json の `{ links: [{ name, meshes: [{file,pos,rot}] }] }` を読み、同じ配置で並べる。file は pose の JSON の場所から見た相対パス（`partsFromPose`）。同じ file は 1 回だけ取りに行く。読めない部品は理由を残して飛ばし、JSON が読めないときは「配置の JSON を読めません」と理由・次の手を出す。
- **回転の数値**: 配置の表に「回転」の行（度・X/Y/Z）を足した。90° ボタンも残す。刻み（0.1/1/10）は mm と度の両方に効く。90° 刻みでない回転のときは、外寸を全頂点から測る（外寸の箱の隅だと大きめに出るため）。
- 検査: `stl.test.mjs`（rpy の順番・c + t − R·c・往復・robot.json の形・壊れた JSON）、`verify.mjs` の §78.5（?pose= で並べて書き出すと元に戻る・コピーの欄・数値の回転・読めないとき）。

### §78.6 解析結果のリンク（STL の隣の <名前>.stl.json）— 2026-10-30

依頼（2026-10-30・cad_kit から）:「STL を開いたとき、右ペインの部品の欄に解析結果 HTML へのリンクを出してほしい」。計画シート `stl_results_20261030` の推奨どおり。**graph JSON は変えない**。

- **置き場所**: STL の隣の任意ファイル `<名前>.stl.json`（STL の URL の末尾に `.json`。クエリは落とす）。書くのは cad_kit 側（船体の verify・プリント部品の check）。図ツールは読むだけ。
- **形**: `{ "version": 1, "results": [{ "label", "kind", "href", "ok", "summary", "at" }] }`。`label` は必須。`ok` は true／false／null（判定なし）の 3 値。`kind` は省略で html。今は html だけをリンクにする。
- **href** は STL からの相対パス。**同一オリジンだけ**リンクにし、`target=_blank rel=noopener` で開く。別オリジン・壊れた href の項目は出さない（`stlResultsOf`・`src/stl.js` の純関数）。
- **読み方**: 部品を足したときに読む。STL の URL ごとに 1 回だけ（複製・同じ STL の 2 つ目は使い回す。開き直せば読み直す）。**404 などで無いときは何も出さない**（エラーにしない）。形が違うときは部品の行に「結果の json を読めません」とだけ出す。
- **見せ方**: 部品の行の下に、結果ごとに ✓（合格）／✗（不合格）／–（判定なし）＋ラベルのリンク。その下に要約と日時（手元の時刻で「月/日 時:分」）を小さく 1 行。不合格が 1 つでもある部品は名前の横にも ✗。部品を複数並べたときは行ごと。
- 図の画面・単独画面（?src=・?pose=）とも同じ（`StlScene.addPart` が読む）。
- 検査: `stl.test.mjs`（場所・3 値・別オリジンと label なしを飛ばす・version 違い）、`verify.mjs` の §78.6（印・リンク・要約と日時・404 で何も出ない・複製の行・1 回だけ取りに行く）と §78（図の画面でも出る）。

### §78.7 STL のリンクを図ツールの画面の中で開く — 2026-10-30

依頼（2026-10-30・ユーザー）:「LP から STL を開くと左ペインも上のメニューも無い」。計画シート `stl_gui_link_20261030` の回答どおり（木は `&graph=`、単独画面は `&mode=stl-only`、左ペインは幅で決める）。**graph JSON の形は変えない・LP の URL も変えない**。

- `?src=<…>.stl`（繰り返し可）と `?pose=<…>.json` は、**図ツールの画面（メニュー・左ペイン・右ペイン）の中**で開く。§78.1 の単独画面は `&mode=stl-only` を付けたときだけ。
- URL の STL から**その場だけの一時プロジェクト**を作る（`stlLinkProject`・`src/stl.js` の純関数）: フォルダ `STL` の下に部品のファイル（`props.href` は STL の絶対 URL、`props.path` はファイル名）、`contains` の辺、図は部品の箱を並べる 1 枚（select＋tree）。同じ URL は 1 件にまとめ、別の場所の同じ名前は `(2)` を付ける。
- **`&graph=<構造図の json>` を足したときは、その構造図の中で開く**（`openStlLinks` → `stlSpecsFromGraph`）。構造図を普通に読み込み（`?src=<json>` と同じ）、各 STL の URL と同じ開き先（`openTargetOf` の URL。クエリは比べない）を持つエンティティを探して、その id の部品として開く。祖先の段は開いて行を見せ、同じフォルダの他の STL も「＋」で足せる。見つからない STL は名前だけの部品として出し、状態行に件数を出す。構造図が読めなければ上の一時プロジェクトで開く。
- 開くと全部品を 3D に並べる（`?pose=` なら §78.5 と同じ配置。同じ file の 2 つ目は複製）。左ペインの木は `STL` の段を開いた状態にし、行の「＋」・ダブルクリックは §78.2〜§78.4 と同じ。上のメニューの ← で部品の箱の図に戻る。
- **一時プロジェクトは自動保存しない**（`loadProject(…, { autosave: false })`。手元の自動保存を上書きしない）。File から別のプロジェクトを読めば元に戻る。
- 幅 900px 以上の画面では左ペインを開いて出す（畳んだ設定は保存側を書き換えない）。
- `?pose=` が読めないときは §78.5 の単独画面で理由と次の手を出す。
- 検査: `stl.test.mjs`（同じ URL・同じ名前・検証エラーなし）、`verify.mjs` の §78.7（メニューと左ペイン・木・自動保存しない・← で箱の図・?pose= の往復・`&graph=` の木と＋・`&mode=stl-only`）。§78.1・§78.5 の単独画面の検査は `&mode=stl-only` で続ける。

## §79 MODEL の検索を索引にする — 2026-11-06

計画シート `code_map_tour_search_20261106`（推奨どおり）。前は名前と id の部分一致だけだった。

- **探す欄**: 名前（`name`・`sublabel`）・英名（`props.nameEn`）・別名（`props.aliases`・文字列の配列）・タグ（`tags`）・ファイル名（`props.path` の最後）・説明（`props.description`）・id。
- **揺れの吸収**: 英字の大小・全角半角（NFKC）・カタカナとひらがな・長音「ー」の有無を同じものとして扱う（「えんたるぴ」で「エンタルピー」に当たる）。
- **打ち間違い**: 1 字まで（置換・脱字・余計な字）。3 字以上の語だけ（短い語で拾うと何にでも当たる）。意味での検索（埋め込み）はしない。
- **並び**: 名前 ＞ 英名 ＞ 別名 ＞ タグ ＞ ファイル名 ＞ 説明。ちょうどの一致は近い一致より上。空白で区切った語は全部当たる箱だけを出す。
- **見せ方**: 件数と、名前以外で当たった箱には「欄名「抜き出し」」を行の下に出す。近い一致は「（近い）」。MODEL の木の一覧の形は変えない。tag `"view-only"`（§76）は出さない。
- **別名（2026-11-07 追加）**: 意味での検索の代わりに、言い換え語を `props.aliases` に持たせる（例: ポンプ → `["昇圧", "給水 / feed water"]`）。図を作る側が AI で提案し、人が ✓ したものだけを入れる（§73 の提案の流れ）。埋め込みモデル（初回 約 120MB）は使わない（ユーザー決定・重さと自己完結のため）。
- 実装: `src/search_index.js`（依存なし）。検査: `verification/search_index.test.mjs`・`verify.mjs` の §79。

## §80 ツアー（読む順番・`project.tours`）— 2026-11-06

計画シート `code_map_tour_search_20261106`（推奨どおり）。「次へ ▶」を押すと、図と箱を決まった順に案内する。順番を作るのは図を作る側（code-map の build が図の木の順で並べる・LLM は使わない）、画面に出すのが図ツール。

```json
{ "project": { "tours": [
  { "id": "tour~main", "name": "はじめて読む / First read",
    "steps": [
      { "view": "<図 id>", "focus": "<箱の id>", "note": "<説明>" } ] } ] } }
```

- `steps[].view`: その歩で開く図（必須）。`focus`: 選んで強調する箱（図の箱の id か graph の id。省略＝図だけ見せる）。`note`: その歩の説明（省略＝箱の `props.description`、箱も無ければ図の `meta.caption`）。
- **画面**: tours があると右ペインの一番上に 1 行「読む順番 / Tour · <name>（N 歩） ▶ はじめる」。始めると「i / N」・箱の名前・説明・（開ける箱なら）「<path>:<line> を開く」・◀ 前へ / 次へ ▶・✕。歩を移ると図を移り、focus の箱を選んで画面に入れ、近傍だけ残して周りを薄くする（§15 の選択と同じ）。tours の無い図には何も出ない。
- tours が複数あるときは「▶ はじめる」の前で選ぶ。途中でも見出しの選択で別のツアーの 1 歩目へ切り替えられる（目的別に何本も持つ前提: 計算を追う・構成をつかむ 等）。URL `?tour=<id>&step=<n>`（n は 1 から）でその歩から始められる。
- tours は保存しても残る（`project` の中なので projectToJSON がそのまま書く）。
- 検査: `verify.mjs` の §80。

## §81 開き先が図ツール自身の `?src=<json>` なら、その図を今の画面で開く — 2026-11-07

ユーザー報告（2026-11-07）: 構造図で、別の図への入口の箱の「開く」を押すと、図に移らず図ツールの HTML がコードとして右ペインに出た。開き先 `…/<図ツール>/?src=../../<図>.json` に拡張子が無く、§12.3 の規則でテキスト扱いになっていた。**graph JSON の形は変えない**（作る側の `props.href` は今のまま）。

- **見分け方**（`model.js` の `diagramLinkOf`）: 開き先が**今のページと同じオリジン・同じパス**（`index.html` の有無は問わない）で、`?src=` が `.json` で終わるとき、種類を `'diagram'` にする。`src` はリンクの URL を基準に絶対 URL へ直し、`&tour=` と `&step=`（1 から）も持たせる。別のオリジンや別のパスは従来どおり（§12.4）。
- **開き方**（`editor.openDiagramLink`）: 「開く」（ボタン・O キー・ダブルクリック）で、その JSON を今の画面に読み込む。`&tour=` があれば §80 のツアーをその歩から始める。
- **保存しない**: §78.7 と同じく `loadProject(…, { autosave: false })`。手元の自動保存を上書きしない。
- **← で戻る**: 元の図は丸ごと（今の図・図の履歴・仮想ビュー・保存の設定・取り消し履歴）覚えておき、開いた図の中で移った分を戻りきったら、上のメニューの ← で元の図へ戻す。何段でも重ねられる。File から別のプロジェクトを読んだら戻る先は捨てる。
- `?src=<…>.stl` のリンクは対象外（§78.7 の入口のまま）。
- 検査: `verify.mjs` の §81（種類・読み込みとツアーの歩・自動保存しない・← で元の図へ）。

## §82 ボタンと文言（計画シート diagram_readability_20261107）— 2026-11-07

ユーザーの回答（全部推奨どおり）。人と AI が図で話す道具なので、ボタンは意味が字で分かる形にする。

- **「AI に頼む」**（上のメニュー・VIEWS の見出し）は、ロボットの絵をやめて字の「AI」だけにする。
- **「表示中の図を入口に設定」**は、VIEWS の見出しのボタンから外し、Edit ▸ Set this view as entry に移す。入口（`project.entry`）は図を作る側（code-map・構造図の抽出）が JSON に書くので、手で押すことはほぼ無い。
- **「開く」の文言**: 開き先の `props.openLabel`（任意・40 字まで）があればそれを出す（例: 「コード解析を開く」）。無ければ、開き先が図（§81）のとき「図を開く」、ほかは「開く」。
- 構造図の抽出（`bin/extract.mjs`）では、規則 `hrefs` の行に `"label"` を書くと、当たった箱の `props.openLabel` に入る（例: `{ "match": "tools/x", "url": "…", "label": "コード解析を開く" }`）。
- 検査: `verify.mjs` の §82。

## §83 ダークモードの色（計画シート diagram_readability_20261107）— 2026-11-07

データが直に書いた色（`style.fill: "#ffffff"`・`stroke: "#111827"` など）は、ダークモードで面が白く光ったり、暗い字・暗い線が背景に溶けたりした。色の名前（トークン）は作らず、描く時に hex を自動で読み替える（データは hex のままでよく、どの PC で作った図にも効く）。

- **明るい面**（相対輝度 0.5 超）→ 同じ色合いの暗い面（白は #1f1f1f）。
- **暗い線・暗い字**（ダークの地との明暗の差が 3 未満＝相対輝度 0.14 未満）→ 同じ色合いの明るい色。橙 `#c2410c` のように地の上で見える色は変えない（色の意味を残す）。
- **字**は面との明暗の差を確かめ、3 未満なら #1a1a1a か #f2f2f2 に替える（ライトでも、暗い面に字の色が無い時に効く）。
- もともと暗い面・明るい字はそのまま。ライトモードでは書いた色のまま。
- 対象は 2D（`flat_svg.js` の `paint`）。テーマ切替で描き直す。
- 検査: `verify.mjs` の §83。

## §84 携帯で左右のペインが図を隠さない（計画シート diagram_readability_20261107）— 2026-11-07

携帯（幅 720px 以下）では、右ペインが左 18vw から右端までを覆い、図がほぼ見えなかった。左ペインも開いたままだと図に被さった。

- **右ペイン**は画面の**下半分のシート**（左端から右端まで・角丸）。開いている間は図の欄を上半分に縮める（`.de-body.de-sheet-open`）。選んだものが欄の外なら、倍率は変えずに中へ寄せる（`keepSelectionInView`）。シートに同じ説明が出るので、下の説明帯（§40.6）は出さない。
- **左ペイン**は、箱・線などを選ぶか、図を開くと閉じる（`closeDrawerOnPhone`）。選んだ箱が画面の外なら真ん中へ動かす。
- PC（720px 超）は今まで通り。
- 検査: `verify.mjs` の §84。

## §85 ツアーの再生バー（計画シート diagram_readability_20261107）— 2026-11-07

§80 のツアーは右ペインの一番上に出していたため、説明を読む間は右ペインが要り、携帯では図が隠れた。

- **始める**: 左ペインの VIEWS の上に、ツアーごとに **▶ と名前**を並べる（`data-role="tour-start"`・`data-tour=<id>`）。携帯では押すと左ペインが閉じる。
- **読む**: 図の欄の下に**浮かぶ再生バー**（`data-role="tourbar"`）。題・説明・「◀ 前へ / ▶ 自動 / 🔈 / 次へ ▶」・開き先があれば「開く」。何本もあるときはバーの中で途中から選び直せる（§80 と同じ）。右ペインには出さない。
- **自動送り**（▶ 自動）: 説明の字数で待つ時間を決める（4〜20 秒）。読み上げ中は読み終えてから次へ。最後の歩で止まる。
- **読み上げ**（🔈）: 既定は切。入れると題と説明をブラウザの読み上げ（Web Speech）で読む。対応しない端末ではボタンを押せない。
- 選んだ箱がバーに隠れるときは、倍率は変えずに上へ寄せる（§84 の `keepSelectionInView`）。バーが出ている間、携帯の説明帯（§40.6）は出さない。
- 検査: `verify.mjs` の §80・§85。

## §86 縦長・横長の図を横:縦 3:4〜2:1 に折り返す・枠の帯の配置・枠は隣とそろえる（計画シート diagram_readability_20261107）— 2026-11-07

全体表示で字が読めない図があった（実測: 関数構成 2366×452 で字 4.4px、モデル概要 1210×2454 で 5.9px）。原因は、折り返しの決まりが無く、図の形が中身の並びだけで決まっていたこと。人の拡大に頼る前に、エンジンが既定で形を整える。

- **既定（layered）**: 長い辺が 900px を越え、横:縦が 3:4〜2:1 の外なら、折り返しを試して「横 1.5 の画面へ全体表示したとき最も大きく見える形」を採る（5% 以上良くなるときだけ）。
  - ランクが太いとき: ランクを行に折る（`maxRankWidth`）。
  - LR の長い鎖: 帯に折り、行を左から右へ読む（`maxBandLength`）。
  - TB の長い鎖: §69 の列に折る。列をまたぐ線は ①② の印になる。
  - それでも効かないとき（大きな枠が続く図など）: 今の配置を段の切れ目で 2〜4 つに切り、TB は右へ・LR は下へ並べ直す。
  - 図が折り返しを指定済み（`maxRankWidth` / `maxBandLength` / `columns`）・ループ枠（§67 frames）・層帯（§21）・`layout.aspect: false` は従来どおり。
- **groupBlocks（§76）**: 枠の中身と、枠どうしの並びのそれぞれに上の決まりが効く（枠の中が 2 列以上になる・枠を列に並べる）。枠どうしを列に折っても ①② の印は付けない（印が枠の中の箱に重なるため）。
- **帯の配置**: 枠に `band: "top" | "left" | "center" | "right" | "bottom"` を書くと、groupBlocks の図でその帯へ置く。left / right は縦に、top / bottom は横に積み、真ん中にそろえる。書かない枠と枠に入らない箱は center（中は layered）。例: 入力の枠は left、出力の枠は right。
- **alignFrames（§75）は隣とそろえる**: 同じ列（横の範囲が重なり縦に積んだ枠）とは幅を、同じ行とは高さをそろえる。そろえるとほかの枠や枠の外の箱に重なる向きはそろえない。以前は図全体で 1 つの幅にそろえたため、列に並べると枠が重なった。
- 計画シートの図（`diagram_shot.mjs`）は図ツールで描くので、同じ決まりが効く。
- 検査: `verification/aspect.test.mjs`。

## §87 枠（container）をそろえるのを既定にする（計画シート diagram_readability_20261107）— 2026-11-07

ユーザーの回答（推奨どおり）。箱・枠の中心や幅・高さがそろっていない図は、大小に意味があるように読めて見にくい。

- `layout.alignFrames` を書かない図でも、container 枠は隣の枠とそろえる（§86 の決まり: 同じ列とは幅・同じ行とは高さ。ほかの枠や枠の外の箱に重なる向きはそろえない。入れ子の親・子とは比べない）。
- `layout.alignFrames: false` で、各枠を中身なりの大きさにする（従来の既定）。
- nested（§7.4）が入れ子の宣言から作った枠（派生の枠）はそろえない（入れ子の形そのものなので）。
- 人が x / y / w / h を書いた枠は今まで通りそのまま。
- 検査: `verify.mjs` の §75、`verification/aspect.test.mjs`。

## §88 線の無い箱は宣言の順・TB の枠どうしは列に切らない — 2026-11-07

③ が手置きの図を自動配置へ移したとき（#1549）に見つかった 2 点。

- **線の無い箱**（枠の中のボタン・前提の注記など）は、**宣言の順**（`diagram.nodes`、groupBlocks では枠の `members` の順）に並べる。以前は id の順だったため、意味の順（全体地図 → 構成 → 計算フロー → コードの流れ）が崩れた。
- **TB の groupBlocks では、枠どうしを列に切らない**（§86 の「段で切って右へ並べる」と §69 の列を、枠どうしの並びには使わない）。列に切ると 2 列目の上端が 1 列目の下の段と同じ高さになり、「上が使う側」の向きが崩れる。枠の中の折り返しと、ランクを行に折る形（同じ段の枠を横に並べる）は今まで通り使う。LR の帯（行を左から右へ読む）は向きが崩れないので今まで通り。
- 検査: `verification/aspect.test.mjs` の §88。

## §89 モデル概要の帯・LR の折り返し・折り返しの線 — 2026-11-07

ユーザーが自動配置（§86・#1549）の結果を見て挙げた指摘（モデルの箱が小さい・枠の高さがそろわない・計算フローが 3 行×2 になった・線が箱を貫く）への直し。

- **左右の帯は上端でそろえる**（§86 は真ん中でそろえていた。真ん中でそろえてから §87 で枠を伸ばすと、枠の上が空く）。
- **真ん中の帯が、枠に入らない 1 つの箱だけ**（モデルの箱など）で、左か右の帯があるときは、その箱を**左右の帯の高さまで伸ばす**。
- **`node.inside: "<入れ物の箱 id>"`**: 中身の箱を入れ物の**下半分**に上から縦に積む（入れ物の字は真ん中に残る）。中身はレイアウトに入れず、入れ物を中身の分だけ高くする。手置きの x / y はそのまま。描く順は入れ物の後ろ。
- **LR の鎖を帯に折るときは 1 行に 3 つ以上**（6 つなら 2 行×3。1 行 2 つの細切れは「左→右」が読めない）。§86 の「段で切る」も同じ。
- **折り返しの線**（LR で行末 → 次の行頭、TB で列の下端 → 次の列の上端）は、ポートを名指ししていなければ、下（右）から出て行（列）の隙間を通り、上（左）から入る。向きだけで辺を選ぶと、行末から左へ出て同じ行の箱を貫いた。
- 検査: `verification/aspect.test.mjs` の §89。

## §90 ツアーは「ツアー」ボタン → 選ぶ窓 → ▶ 再生 — 2026-11-07

ユーザーの指摘: 左下の ▶ 一覧（§85）は見にくい。もともとの意図は「AI の隣にツアーボタン → 窓で選んで再生」。音声が出ない・説明文が読みにくい。

- メニュー下段の **AI の隣に「ツアー」**（閲覧モードではテーマ切替の隣）。`project.tours` が無い図では出さない。左ペインの一覧はやめる。
- 押すと**選ぶ窓**: ツアーの名前と歩の数、「説明を読み上げる」「自動で次へ進む」（どちらも既定で入）、**▶ 再生**。
- ▶ 再生は人が押す操作なので、その中で一度読み上げを始めておく（Chrome / Safari は、操作の外で始めた読み上げを黙って捨てる）。言語に合う声を名指しし、`cancel()` の直後は少し待ってから話す。
- URL（`?tour=&step=`）や `startTour()` から始めたときは、読み上げ・自動とも切のまま（人が押していないので）。再生バーの 🔈 / ▶ 自動で入れられる。
- 再生バーは広く（最大 760px）、題 16px・説明 15px・行間 1.75。
- 検査: `verify.mjs` の §80・§85・§90。

## §91 ペイン ⇄ 浮かぶパネル・STL の名前ラベル（計画シート teardown_borrow_20261107）— 2026-11-07

ユーザーの回答: 画面の形は「切り替え式。既定は図＝ペイン、3D・STL＝パネル」。teardown から借りるものに「④ 引き出し線ラベル」。

- メニュー下段の **▣**（`{ }` の隣）で、左右のペインを**浮かぶパネル**に切り替える。図は全幅に広がり、パネルは図の上に重なる。
  - パネルは見出しを掴んで動かせる。右下の角で大きさを変えられる。見出しの **▾** で見出しだけにたためる。
  - 形は**場面ごと**に覚える。場面は「図」と「3D・STL」（STL を開いている、または 3D 投影）の 2 つ。既定は図＝ペイン、3D・STL＝パネル。位置・大きさ・たたみも覚える。どれもブラウザの localStorage（`de-float` / `de-float-pos`）に入れ、図の JSON は変えない。
  - 携帯（幅 720px 以下）はいつもペイン（§84 のまま）。▣ も出さない。閲覧モードには左右ペインが無いので出さない。
- **STL の名前ラベル**: 部品ごとに、外寸の中心から引き出し線を出し、名前（`.stl` を除く）と色の札を模型の外の左右の列に並べる。模型の左半分の部品は左の列、右半分は右の列。列の中は上下の順を保ち、重ならないよう詰める。選んだ部品の札は太字。
  - 既定では、部品が 20 個までなら出す（それより多いと線が込み合う）。右ペインの「表示」にある「名前ラベル（引き出し線）」で出し入れできる。
  - 浮かぶパネルが重なる分は、見る中心を空いている側へずらす。Fit では、札の列の幅を空けて模型を収める。札はパネルの下に入れない。
- 検査: `verify.mjs` の §91。

## §92 パネルを既定に・見た目（角・地・影・字・左右の板）— 2026-11-07

ユーザー: 「未来感があっていい。パネルを既定にしたい」。参考画像（工業製品の説明画面）の雰囲気に寄せる。デザインは写さない。

- **既定は図も 3D・STL も浮かぶパネル**。▣ で場面ごとにペインへ戻せる（覚える）。§91 の既定で保存された値を引き継がないよう、保存の名前を `de-float2` / `de-float-pos2` に改めた。
- **角は丸めない**。影は `filter: drop-shadow`（左は上下 2 枚の板それぞれに落ちる）。
- **画面の地は薄いグレー**（ライトのとき `--de-paper: #ebeced`。格子の線もそれに合わせて少し濃く）。**図の箱に薄い影**、**3D の模型は床に影**（真上やや斜めの弱い光と、影だけ見える床。カメラに付いた光は影を作らない）。ダークは今のまま。
- **字を少し大きく**: 一覧の行 13px・タブ 12px・見出し 11px・プロパティの値 13.5px・STL 欄 13.5px。説明文（字の多い所）は 12px のまま。
- **左は上下 2 枚の板**（見出し＋MODEL／VIEWS・PALETTE）。あいだの 12px の帯は上下の比を変える掴み手。高さは画面いっぱい（下のステータス行は空ける）。
- **右は上下に余白**（高さ 78%・上下の真ん中）。
- **内側の縁をドラッグして横幅を変える**（左のパネルは右の縁、右のパネルは左の縁。右は右端を保って左へ広がる）。幅は覚える。
- **Fit はパネルの外の空いた幅に収める**（2D・2.5D・STL）。▣ で切り替えたら収め直す。
- 検査: `verify.mjs` の §91・§92。以前からの検査はペインを前提に測るので、検査の土台（`harness.mjs`）がどのページも開く前にペインに決める。§91・§92 の検査はその値を消して既定を確かめる。

## §93 3D の見た目: 見せる／測る・単色＋強調色・分解 — 2026-11-08

ユーザー: 「参考画像はもう少し陰影があって迫力がある」「部品毎に色を変えるのはやめた方が良い？」「部品が一旦離れた 3D 図を取り入れたい」。計画シート `look_3d_canvas_20261108` で 4 問とも推奨を選んだ。

- **見た目（光）は 2 つ**。右ペイン「表示」の「見た目」で切り替える。URL `&look=show|measure`。
  - **見せる（既定）**: 環境光を弱く・斜めの光を強く・床の影を濃く・色の階調は ACES。部品どうしにも影を落とす。
  - **測る**: §92 までの平らな光。暗い面が無いので、穴・段差・断面を読みやすい。
  - **2 点距離・断面の間は自動で「測る」**にし、分解を 0 に戻す。両方やめると、自動で変えた分だけ「見せる」へ戻す（手で「測る」を選んだときは戻さない）。
- **色は単色**。外装は `#a4a9b0`、名前に servo・motor・board・pcb・cell・batter・screw・bolt・nut・wire・cable を含む部品は `#3b3f45`。**人が選んだ部品だけ強調色 `#e0884a`**（部品の一覧で選ぶ。読み込んだ直後は塗らない・部品が 1 つなら塗らない）。
  - 右ペインの色見本で手で選んだ色は、そのまま見せる。「部品ごとに色分け」で §78 のパレット（8 色）に戻る。名前ラベルの札の色も見えている色にそろえる。
- **分解**: 右ペイン「分解」スライダー 0〜100%（部品が 2 つ以上のとき）。URL `&explode=0..1`。
  - 各部品を「組立の外寸の中心 → 部品の外寸の中心」の向きへ、距離 × k × 1.3 だけ動かす。名前ラベルも動いた位置へ付く。
  - **見た目だけ**。配置（`pos`・⧉ 配置をコピー）・外寸・体積・検査の結果は組立の位置のまま。外寸の枠・床・Fit は見えている位置で。
- 検査: `verify.mjs` の §93（fixtures の 2 部品）。§78.3 の色見本の検査は、既定が単色になったので `#a4a9b0` を見る。

## §94 図の地: グレー＋影・方眼は動かす間だけ — 2026-11-08

ユーザー: 「方眼紙みたいな背景を、グレーにして影をつけて立体感を出すのはどうか」。計画シート `look_3d_canvas_20261108` の 4 問目で「グレー地＋影（方眼は動かす間だけ）」を選んだ。

- 浮かぶパネル（§92 の既定）でライトのときだけ効く。ペイン表示・ダーク・書き出す SVG/PNG は今のまま。
- **地は `#dcdee1`**（§92 の `#ebeced` より 1 段濃い）。**方眼は消し**、箱を動かす・大きさを変える間（`.de-body.de-moving`）だけ `#cfd2d6` で出す。動かす間は箱の影を外して軽くする。
- **枠**（`.de-group-shape`）は色の指定が無ければ明るい面 `#f1f2f3`・縁なしにし、影を落とす。色・縁を指定した枠はその色のまま。
- **箱**は 2 重の影（近い薄い影＋遠いぼけた影）で浮かせる。線の色・太さは変えない。
- 検査: `verify.mjs` の §94（§92 の地の色の期待値も `#dcdee1` へ）。
- §93.1（2026-11-08 ユーザー依頼）: 右の欄の「表示 / display」を**いちばん上**に置く（部品・配置・形状・測るの前）。見せる/測る・分解・色分けをスクロールせずに触れる。
- §93.1（同）: **穴の縁の赤は既定で出さない**（`showHoles` 既定 false）。「表示」の「穴の縁を赤で示す」で出す。形状の欄の「⚠ 閉じていない」はそのまま出す。

## §95 ツアー: 光る枠・吹き出し・自然な声・読み上げ用の文・スピーカーの入口 — 2026-11-08

ユーザー: 「声が機械的で読み方もおかしい」「指している所がわからない。ハイライトして吹き出しで説明を」「見た目がしょぼい」「ツアーの字はダサいのでスピーカーのアイコンにして、左ペイン下の AI の右へ」。

- **入口**: スピーカーのアイコン（SVG）を左ペインの下（VIEWS の見出し）の AI の右に置く（`data-role="tour"`）。メニュー下段の「ツアー」はやめる。`project.tours` が無い図では出さない。
- **光る枠**: 歩の focus の箱を橙の枠で囲み、図の欄の残りを暗くする（`.de-tour-shade` が図の欄と同じ大きさで切り、`.de-tour-spot` の外側の影で暗くする。ゆっくり光る。動きを減らす設定では止める）。箱が図の欄の外なら出さない。
- **吹き出し**: 説明は箱の横の吹き出しに出す（PC: 箱の下 → 上 → 右 → 左の順で、箱と重ならず図の欄に収まる所。矢印は箱の中心を指す）。携帯（幅 720px 以下）と focus の無い歩は今まで通り下に出す。図を動かしたら追いかける（ツアーの間だけ毎フレーム箱の位置を見る）。
  - 中身: ツアー名（複数なら選べる）・「i / N」・✕、題、説明、**進み具合の点**（押すとその歩へ。25 歩以上は数だけ）、◀ 前へ・🔈・▶ 自動・**次へ ▶**（橙）・ファイルを開く。
- **読み上げ**:
  - 歩に **`say`**（読み上げ用の文）があればそれを読む。画面には出さない。code-map は箱の `props.tourSay`（ツアーごとに変えるなら `props.tourSays[ツアー id]`）を歩の `say` に書く。
  - `say` が無ければ「題。説明」を整えて読む: 「日本語 / English」は日本語の側だけ、ファイルの拡張子を外す、`_` は空白、矢印・〜 は「から」、括弧は読点、記号は読まない。
  - 声は端末にある日本語の声から、自然な声（Natural・Neural・Online > Google > 拡張・プレミアム > その他）を先に選ぶ。ツアーの窓の「声」で選べ、選んだ声は覚える（localStorage `de-tour-voice`）。外部の音声 API は使わない（配った先でも動くように）。
- 検査: `verify.mjs` の §85・§90（入口と吹き出しの位置を §95 に合わせた）と §95。

## §96 画面の上と見出し: メニューをアイコンにして 1 行・MODEL / PROPERTIES / CONTENTS・明るいパネル — 2026-11-08

ユーザー: 「File・Edit・View・Help もアイコンにして、下のアイコン群と 1 行に（図を大きく見せたい）」「見出しは MODEL・PROPERTIES、右のタブは CONTENTS」「上のメニューと左右のペインを参考画像くらい白寄りに」。

- **メニューはアイコン 4 つ**（ファイル＝フォルダ・編集＝鉛筆・表示＝目・ヘルプ＝？）。名前は見えない字（`.de-sr`）と `title`（「ファイル / File」）に残す。
- **メニューとアイコンバーは 1 行**（`.de-header.de-onerow`）。プロジェクトの名前は行の右端。ヘッダの高さは 2 行（約 74px）から 1 行（約 41px）になる。携帯は今まで通り折り返す。
- **見出し**: 左のパネルの見出しは「MODEL」、右は「PROPERTIES」。右のタブは「CONTENTS」と「JSON」。
- **パネルの色**（ライト）: `--de-panel` を `#f4f4f3` から `#fbfbfa` へ（上のメニュー・左右のペイン／パネル）。ダークは今のまま。
- **パネルは少し透ける**（浮かぶパネルのとき）: 背景 `rgba(251,251,250,.8)`（ダーク `rgba(31,31,31,.82)`）と `backdrop-filter: blur(12px)`。後ろの図はぼけて見え、字は読みやすいまま。透けるために、影は `filter: drop-shadow` から `box-shadow` に替えた（親に filter があると backdrop-filter が後ろを見られない）。
- `?src=` の読み込みに失敗したときの帯は画面の**下**に出す（上はメニューとボタンの 1 行なので隠さない）。

## §97 左は 1 枚の透明な窓・パレットは別の窓・右は英語の見出し・STL はなめらかに — 2026-11-08
- **メニューの 4 つ**（File / Edit / View / Help）は他のアイコンと同じ □ の枠で囲む。
- **左の窓**: 見出しの行がそのままタブ `[MODEL | VIEWS | PROPOSALS]`（`.de-lefttabs`）。同じ語を 2 段に出さない（中の「MODEL」見出しは消した）。既定は先頭のタブ（MODEL が空なら VIEWS・タブも隠す）。PROPOSALS は提案を読んだときだけ出す（§60 のまま）。
- 浮かぶパネルのとき、左の窓は**透明**（背景・枠・影なし）。字は地の色の縁取り（`text-shadow`）で図の上でも読める。
- **PALETTE** はアイコンバーのパレットのアイコン（`data-role="palette"`）。押すと左の下に窓（`.de-palwin`・見出し「PALETTE」と ×）が出て、もう一度押すか × で閉じる。上の窓との境の帯で高さを変える。`setLeftTab('palette')` は窓を開く（互換）。
- **右**: 「日本語 / English」の見出しは英語だけにする（STL: Parts (n) / Placement / Geometry / Display / Measure）。
- STL の解析結果のリンク（§78.6・`<名前>.stl.json`）は**部品が 1 つのときだけ**出す。組立ではどの部品にも同じリンクが並んでうるさいので出さない。
- **図を開いて何も選んでいないとき**の右は「種類」「ノード数 / エッジ数」（未済コメントがあればその行）と「説明」だけ。説明は見出しの下の段に、欄の幅いっぱいで書く。タイトル・select・layout は出さない（JSON タブで読める）。
- **STL の面**は、同じ位置の頂点で向きの差が 35° 以内の面の法線を平均して、なめらかに見せる（`creasedNormals`）。それより急な折れは角のまま。間引いた見る用 STL（cad_kit の `--max-tris`、既定 1 部品 1 万面）の細かい面がざらざらに見えるのを和らげる。形そのものを細かくするには、見る用 STL を面を増やして作り直す。

## §98 字とボタンを大きく・左は下へ消える・背景に控えめな光 — 2026-11-09
- **ボタン**: 上のアイコン・メニューは 34px 角（もと 30px）。図の箱の ↗（入れ子の図を開く）は半径 9.5（もと 7.5）で、当たりはさらに 3px 広い。ツリーの STL の ＋ は 26px 角。
- **字**（浮かぶパネルのとき）: 左の行 14.5px・タブ 13px・検索 14px、右の値 14.5px・説明 13.5px・STL の欄 14.5px。
- **文言を短く**（全文はホバー）: MODEL の件数は「表示 / 走査 件」（例 `3045 / 3123 件`。走査・除外・規則の内訳は title）。図の要約の「ノード数 / エッジ数」は「数」で値は「13 箱・20 線」。STL の表示欄は「色分け」「穴の縁 n」「名前」。
- **左の窓**: スクロールバーは地を透かした細いつまみだけ（矢印なし）。下の縁の線は無く、一覧は下 56px で字が消えていく（`mask-image`）。
- **背景**（浮かぶパネルのとき・図と STL）: 灰のまま、上から柔らかい光（白の放射グラデーション）と、縁がわずかに沈む影。模様や色は付けない。ダークも同じ形で暗く。

## §99 見出しを大きく・箱の 2 段目は小さく・3D は暗い舞台・大見出しと tazuna・束ねた線を読みやすく — 2026-11-09
- **見出し**（浮かぶパネルのとき）: タブ（MODEL / VIEWS / CONTENTS / JSON）と「PROPERTIES」は 15px。
- **箱の名前**: 名前が改行で 2 段以上（日本語 ＼n 英語 ＼n コード）のとき、1 段目が主。2 段目以降は字を 0.78 倍・薄い色（`.de-node-label-2`）にして、主の段を目立たせる。
- **3D（STL）**: 暗い舞台（上から光・縁は沈む）に明るいシルバーの部品（`STL_MONO.body #c3c8cf`）。開いている間 `.de-body` に `de-stl-on` が付き、透明な左の窓の字は明るく反転、右のパネルは不透明に近づける。
- **大見出し**: 左の窓の上に、見ているものの種類を大きな英語で出す。`project.headline` があればそれ。無ければ STL → `CAD`、code-map（id が `code-map` で始まるか sourceUrl に `${line}`）→ `CODE MAP`、`project.coverage` あり → `REPOSITORY`、ほか `DIAGRAM`。下に小さくプロジェクト名。携帯では出さない。
- **ヘッダの左端**に道具名「tazuna」。
- **線**: 抽出した線の太さを 1.1 → 1.6（矢じりは線の太さに比例して大きくなる）。束ねた線の札（`references ×8` など）は、箱を選んだとき（つながる線に `.de-near`）か線にホバーしたときだけ出す。`.de-near` は quietEdges でなくても付ける（見た目が変わるのは quietEdges の図だけ）。
- **要約図の線**（extract の summaries）: 既定で `layout.quietEdges: true`（普段は線を薄く、選んだ箱の線だけ濃く）と `layout.bundle: false`（束ね線 §23.3 trunk・§32.8 busbar を使わず、箱から箱へ直接引く）。rules の `layout` で上書きできる（`bundle: true` で従来の束ね方）。

## §100 LP のトンマナに合わせる（ヘッダは深い緑の黒・細字の大文字・CAD はマットホワイト） — 2026-11-09
- **ヘッダ**: 地 `#0e1a15`（LP のヒーローと同じ）。`.de-header` の中だけ色トークンを暗く読み替える（字・枠は明るく、押下中のボタンは明るい地に暗い字）。ドロップダウンも同じ系統。
- **道具名と大見出し**: LP と同じく大文字・字間を広く・細め。道具名 `TAZUNA` は 12.5px / 600 / 字間 .34em。大見出し（§99）は 24px / 300 / 字間 .22em、下の行は緑 `#1f4d3a`（ダークは `#6fae8f`）で字間 .14em。太字の塊にしない。
- **3D（STL）**: §99 の暗い舞台をやめ、グレーの舞台（2D と同じ系統の光のグラデーション）にマットホワイトの部品（`STL_MONO.body #eceae5`・電装は `#6b6f75`、show の光は rough 0.88 / metal 0）。左の窓の字の反転はやめた。

## §101 見出しは LP 調 — 2026-11-09
- **見出し**（MODEL / VIEWS / PROPERTIES / CONTENTS / JSON）: §100 の大見出しと同じ系統。14px / 500 / 字間 .22em の大文字。
- （最初の版にあった「広い箱だけ字を自動で大きくする」は、箱ごとに字の大きさがばらつくので §102 で廃止した）

## §102 重要度で箱と字の大きさを決める — 2026-11-09
- **重要度**: 箱（図の node）か graph の箱に `importance`（`props.importance` も可）。`3`＝主役、`2`＝重要、無ければ普通（1）。
- **`layout.sizing: "importance"`** の図では、同じ重要度の箱は**同じ字の大きさ・同じ箱の大きさ**にそろえる。字は 普通 20px／重要 25px／主役 36px（基準 15px のとき。文字サイズ設定の倍率で伸びる）。書式（§52 `style.fontSize`）より優先する。
- **箱の大きさ**: その重要度で一番長い名前（1 段目）が 1 行で入る幅（下限 200/240/280）。1 行だと 260/320/560 を超える段は、全員 2 行に折って入る幅にする（上限 340/400/640）。2 段目（英語・コード）は 0.7 倍の字で 1 行だけ、残りは … で省略して全文はツールチップへ。右上の ↗ の札の下には字を置かない。
- 箱の w/h は名前から決まるので、読み直しても保存しても同じ値になる。
- **主役の既定**（重要度を書いていない図でも中心が大きく出る）: 帯（band）の図で枠に入っていない箱がただ 1 つならそれ／`band: "center"` の枠にただ 1 つ居る箱／中に箱を積む入れ物（§89 `inside`）。
- 要約図（extract の summaries）は既定で `sizing: "importance"`。rules の `layout.sizing: "none"` で従来どおり。
- `layout.sizing` の無い図では、派生の箱（select で出る箱）だけ重要度で箱を大きくする（3 → 1.6 倍・2 → 1.3 倍）。
- **枠の名前**（帯や枠の見出し。PUBLISH / FOUNDATION など）: 15px / 500 / 字間 .2em。枠の上の余白を 14 → 24px に広げた。

## §103 右の窓も透明 — 2026-11-09
- 浮かぶパネルの右の窓（PROPERTIES）も左（§97）と同じく、地・枠・影・ぼかしを無くし、字に地の色の縁取りを付けて図の上でも読めるようにする。入力欄だけ薄い地を残す。スクロールバーは細く透明。

## §104 図の地も 3D と同じグレー — 2026-11-09
- 浮かぶパネルの図（2D）の地を、3D（§100）と同じグレーの光のグラデーション（`#c9ccd0 → #b2b6bb`、上から柔らかい光・縁は少し沈む）にそろえる。縁取りに使う地の色 `--de-paper` も `#c4c7cb` に。
- 右の窓（§103）も下の枠を無くし、下へ行くほど字が消えていく（左 §98 と同じ）。窓の右下の大きさ変えの掴みも出さない。
- §102 の幅の見積もりは、レンダラと同じく箱のアイコン（graph の箱の icon も）と LR の ▸N の札の幅を引いて測る。

## §105 携帯ではヘッダを 1 行に — 2026-11-09
- 幅 720px 以下では、ヘッダ（TAZUNA・メニュー・アイコン）を折り返さず 1 行に並べ、入りきらない分は横にフリックしてスクロールする（スクロールバーは見せない）。以前は折り返して約 316px の高さになり、図がほとんど見えなかった。
- メニューの下拉げはスクロールの箱に切られないよう `position: fixed`（top/left は auto＝元の位置）。

## §106 箱の名前を日本語 ⇄ 英語で切り替える — 2026-11-09
- 併記をやめ、ヘッダのアイコン **JA / EN** で片方だけを出す（端末ごとに `localStorage` の `de-lang`、URL の `?lang=en|ja` が最優先。既定は日本語）。
- データは併記のまま持つ（保存する JSON は変わらない）。描くときに `langText()`（`src/model.js`）が次の 2 つの書き方から片方を取り出す:
  - 1 行の中の「日本語 / English」（スラッシュの片側に空白がある所で切る。`a/b` のようなパスは切らない）。右側の「 — 」以降は片方しかない説明として両方の言語に付ける。左の記号（`↑` など）は英語側にも付ける。
  - 日本語の行のすぐ下に英語だけの行（`=` `_` `#` 括弧類やファイル拡張子を含む行はコードと見なし、対にしない）。
- 片方しかない語（固有名詞・ファイル名・和製英語・英語の方が分かりやすい語）はどちらの言語でもそのまま出る。日本語表示で英語を出したい語は、データ側で英語だけを書く。
- 1 言語になった分、重要度の字（§102）を上げた: 22 / 28 / 40px（旧 20 / 25 / 36）。1 行の上限幅も少し広げた。
- 切り替えると字の幅が変わるので、図を作り直して並べ直す（履歴には積まない）。対象は箱・枠の名前・線の札（2D）。
- 検証: `verification/lang.test.mjs`。

## §107 左ペインのタブ名と携帯の見切れ — 2026-11-09
- タブ名を **FILES / DIAGRAMS** に変えた（旧 MODEL / VIEWS）。上の木はリポジトリ・コード・CAD ではファイルが並ぶので FILES、手描きの図（大見出し DIAGRAM）は ITEMS。下は図の一覧なので DIAGRAMS。検索欄の文言もタブ名に合わせる。`data-tab` / `data-role` は互換のため据え置き。
- 携帯（≤720px）で左ペインがヘッダの裏から始まり、タブが隠れて切り替えられなかった。`applyPaneLayout` が `top` を剥がしていたため。携帯では左ペインの `top` をヘッダの高さにする。

## §108 回答はダウンロードせずに送る — 2026-11-10
- 「判定を送る」（File ▸ Send decisions・提案の欄のボタン）と File ▸ Send comments は、ファイルを書き出さない（ダウンロード→添付はやめた）。
- 配信側が `window.lifeReply` を差し込んでいれば `window.lifeReply.send(text, { kind: 'decisions' | 'comments', filename })`（Promise）で送る。図ツールはその有無を見るだけで、送り先は知らない。
- 無いとき・送れなかったときはクリップボードへコピーする（AI やフォームに貼る）。コピーも出来なければ全文を選べる窓が出て、そこからファイルにも保存できる。
- 中身は従来と同じ（`{ decisions: [...] }` は §11.2、`{ comments: [...] }` は §77）。

## §109 単一 HTML の </body> は末尾の 1 つだけ — 2026-11-10
- 配信（非公開 viewer）が `</body>` の前に `<script>` を 1 行差し込むようになった（§108 の送り先）。図ツールの中の文字列（閲覧専用 HTML の雛形）にも `</body>` があり、そこへ差し込まれて本体のスクリプトが途中で切れ、図ツールの全ページが真っ白になった。
- `build.mjs` の `escapeInline` は `</script` に加えて `</body` `</html` も `<\/…` に割る（文字列の値は変わらない）。書き出した `interactive/index.html` に `</body>` と `</html>` が 1 個ずつでなければビルドを止める。
- 配信側の差し込みも最後の `</body>` だけを狙う（`sed -z`）。

## §110 地と光・縁・字体を全用途でそろえる — 2026-11-10

> **§166 で 2D・3D の地は無地に変更**（このあと §121 までの灰のグラデーションと副光の記述は、地については古い。縁・字体は今も有効）。
- **地と光は 1 つ**。`theme.css` の `:root { --de-stage }`（ダークは `:root[data-theme="dark"]`）を、2D の図（浮かぶパネルの `.de-viewport`）と CAD（`.de-stl-host`）の両方が読む。灰の地に上の中央から楕円の光を当て、中央ほど明るく、端と下を少し沈める。片方だけ変えない。
- 2D の `svg.de-canvas` は浮かぶパネルでは透明（紙の色で塗っていて、§104 の光が 2D では見えていなかった）。
- **浮きを減らし、縁ははっきり**（ユーザー: 「縁はもう少し分かるように」）: 枠の面は地に近い明るい灰（`#e3e5e7`・不透明度 .82）、影なし、縁は 1px の淡い緑灰（`#8d9a93`）。箱は縁 1.8px、影は近く薄く 1 段（遠い大きな影が浮いて見せていた）。枠の `style.fill` / `style.stroke` を書いた図はその色。
- **字体**: 箱の本文はゴシックのまま。見出し・枠の名前・線の札は tazuna 調（字間広め。英字は大文字）。長い日本語を細字にすると小さい表示で読めないため。
- **CAD**: 右の欄の Parts は最初は畳む（見出し ▸ を押すと開く。開閉は開いている間だけ覚える）。
- **INFO を先頭に**: 描く図（錠を外した手描きの図）でも、説明か台帳の実体を持つ箱は「Info」を右の欄の先頭に開いて出す（コードマップの箱は説明が書式の下に沈んでいた）。読むものの無い図形は §52 のまま書式が先頭。

## §111 枠の単位でそろえる・枠から 1 本の線・上下の枠を中央に — 2026-11-10
- **字と箱の大きさは枠の単位**（`layout.sizing: "importance"` の図）。同じ枠の箱は、枠の中で一番高い重要度（§102）に全員そろう。数えるのは一番内側の枠だけ（他の枠を丸ごと含む外枠は数えない）。主役（自動・§102）は枠の外の 1 箱なのでそのまま大きい。データで重要度を付けるときも枠の単位で考えればよい。
- **枠の名前は 22px**（箱のふつうの字と同じ。旧 15px）。枠の上の余白（`GROUP_LABEL_H`・`rawGroupRect` の上の余白）と `groupLabelWidth` も同じ大きさで測る。
- **枠から 1 本の線**: `layout.groupBlocks: true` の図で、帯の枠（`band` が top / left / right / bottom）の箱から枠の外への線は、枠の縁から出る 1 本にまとめて描く（入る線も同じ。同じ枠→同じ行き先は 1 本）。枠の中の 1 つの箱から出ていると「その箱だけが入る」と読めたため。描くとき（2D）だけで、データの edges は変えない。経由点（waypoints）を持つ線と、帯の無い枠（モジュールの図など）は今まで通り。
- **上下の帯は中央の箱の真上・真下**にそろえる（`placeBands`。全体の幅の中央だと、左右の帯の幅が違うときに横へずれた）。

## §112 右の欄の説明とツアーを共用し、読み上げる — 2026-11-10
- 箱を選ぶと、その箱を指すツアーの歩（`project.tours[].steps[]` の `focus`）の説明（`note`）を、右の欄の説明の下に「TOUR · ツアー名」として出す（説明と同じ文なら出さない）。ツアーの説明はよく書けているのに、箱の説明が弱かったため（ユーザー）。文の中身は図のデータ側が持つ（ここでは表示するだけ）。
- 説明の見出しの 🔊 で読み上げる。読む文の順: 箱の `props.say`（読み上げ文。です・ます調で記号なし。台帳の実体のものが先）→ その箱を指すツアーの歩の `say` →「題。説明」を `tourSpeakText` で整えたもの（説明が無ければツアーの `note`）。声の選び方もツアーと同じ（§90・§95）。もう一度押すと止まる。ツアーの読み上げ中なら止めてから話す。

## §113 光は手前から中央へ・影を濃く・右の欄を短く・CAD の欄を LP 調に — 2026-11-10
- **地と光（§110 を改めた）**: 光の中心を上（14%）から画面の中央（46%）へ下げ、手前から中央に当たる形にした。中央を明るく、周りはもっと沈める。2D と CAD の両方（`--de-stage` 1 つ）に効く。
- **CAD の光と影**: 「見せる」（show）の光は手前（カメラ）から当てる。ただし真正面だと面が平らに見えるので、少し上・左にずらす。環境光を弱め（0.45）、床の影を濃くした（0.6）。「測る」（measure）は今まで通り平らな光。
- **右の欄は短く**: 浮かぶパネルの右の欄の高さは画面の 6 割まで（前に覚えた高さが長くても切る）。中はスクロールで読む。
- **CAD の右の欄**:
  - 項目名は**英語に固定**（Style: Show / Measure・Explode・Color by part・Color・Opacity・Mesh: Face / Face + Edge / Edge・Open edges・Labels・Move・Rotate・Step・Reset・Copy pose・Size / Min / Max・Volume・Distance・Section）。ヘッダの JA/EN には従わない（ユーザーが一度切り替えを選び、そのあと「英語のままでよい」）。日本語の意味はヒント（ホバー）に、注意書きは日本語のまま。
  - 見た目は LP 調にした。見出しは細字・字間広めの大文字。項目名は小さい大文字。切り替えは細い線のピルで、選んだものは字の色で塗る。チェックはスイッチ。

## §114 中央の光を強く — 2026-11-10

ユーザー「もう少し中央の光源を強く」。

- 地（`--de-stage`）: 中央の光を .72→.9 にし、その内側に小さな芯（`26% 24% at 50% 46%`・.55）を重ねた。周りの沈み（vignette）は §113 のまま。ダークも同じ形で少しだけ明るく。
- CAD の「見せる」: 手前からの光 `sun` 3.4→4.3・`exposure` .86→.95。影を落とす光（`shadowSun`）と床の影の濃さは §113 のまま。

## §115 中央の光をはっきり — 2026-11-10

ユーザー「（§114 は）あまり効果が感じられない」。§114 の芯は地の上で .55 の白を重ねただけで差が小さかった。

- 中央の光を .95 → 40% で .55 → 0 の 3 段にし、ほぼ白の範囲を広げた。
- 周りの沈み（vignette）を .34 → .5・始まりを 45% → 38% にし、地の色も一段濃く（#c3c6ca→#a9adb3）。中央との差で光が見える。
- 上からの淡い光（§110 の名残）は外した。光は手前から中央の 1 つだけ。

## §116 光の広がりを大きく — 2026-11-10

ユーザー「光源の光の広がりをもっと大きく」。中央の光の楕円を 52%×50% → 85%×80%（中間の段 .6 を 50% へ）、周りの沈みは 55% から始めて端だけ暗くした。ダークも同じ形。

## §117 意思のあるスポットライト — 2026-11-10

ユーザー「光源を狭くして、タイトル・左ペイン上部・中央物体・右ペイン上部にあてる。中央物体だけ大きな光源、あとは弱め。左下・右下・右上の角は少し暗く」。

`--de-stage` を多灯にした（2D・CAD 共通）:

| 光 | 位置（画面に対する %） | 大きさ | 強さ |
|---|---|---|---|
| 主光（中央の物体） | 50% 50% | 58%×56% | .95 → 45% で .55 → 0 |
| 副光（大見出し・左の欄の上） | 10% 16% | 24%×30% | .6 |
| 副光（右の欄の上） | 86% 30% | 22%×26% | .5 |
| 影（左下・右下） | 角 | 55%×60% | .45 |
| 影（右上） | 角 | 45%×45% | .35 |

地は一段濃く（#b4b8bd→#a2a6ac）、光が当たった所だけ明るい。§113–§116 の 1 灯＋周りの沈みは置き換えた。

## §118 スポットライトを明るく — 2026-11-10

ユーザー「もう少し明るく。光源を広く、中央は少し強く。角はそこまで暗くしなくてよい」。§117 の形はそのままで値だけ変えた。

| 光 | §117 | §118 |
|---|---|---|
| 主光 | 58%×56%・.95 → 45% で .55 | 75%×72%・1 → 50% で .65 |
| 副光（左上） | 24%×30%・.6 | 30%×36%・.65 |
| 副光（右の欄の上） | 22%×26%・.5 | 28%×32%・.55 |
| 角の影（左下・右下／右上） | .45／.35 | .25／.2 |
| 地 | #b4b8bd→#a2a6ac | #bcc0c4→#abafb4 |

## §119 光は §116 に戻す — 2026-11-10

ユーザー「2 つ前（楕円の光源を入れて明るくしたもの）の方が良かった。戻して」。§117（スポットライト）・§118（その明るい版）は取り消し、`--de-stage` は §116 の値（中央の楕円 85%×80%・周りの沈みは 55% から）に戻した。スポットライトの値は §117・§118 の表に残す（試した記録）。

## §120 携帯でも 2D の地と光は同じ — 2026-11-10

ユーザー「携帯モードの 2D 図も同じ背景か」。携帯（≤720px）は浮かぶパネルではなく下のシートなので `.de-float` が付かず、§110 の `--de-stage` が 2D に当たっていなかった（無地の紙色 #fafafa）。CAD（`.de-stl-host`）は元から同じだった。

- 携帯幅では `.de-viewport` に `--de-stage`、キャンバスは透明、方眼なし、枠の面は PC と同じ明るい灰。
- 検査: verify §120（390×844 で地の光とキャンバスの透明を確かめる）。

## §121 左右の欄の上に弱い副光 — 2026-11-11

ユーザー「§119（広い楕円 1 つ）の明るさが見やすい。この状態から、弱い光源を左ペインの上部と右ペインの上部に足しては」。§116 の主光と周りの沈みはそのまま、副光を 2 つ重ねた（§117 と違い、角の影は足さない）。

| 光 | 位置（画面の %） | 大きさ | 強さ（ライト／ダーク） |
|---|---|---|---|
| 副光（大見出し・左の欄の上） | 10% 16% | 28%×34% | .5／.08 |
| 副光（右の欄の上） | 86% 30% | 26%×30% | .45／.07 |

## §122 右の欄の下端を左の欄にそろえる — 2026-11-11

ユーザー「右ペインの高さが少し小さすぎる（下端が上すぎる）ので、左ペインと合わせて」。§113 の「画面の 6 割・上下中央」をやめ、上端は画面の 2 割のまま、下端を左の欄の下端（H − 12 − 24）にそろえた。前に覚えた高さが長くても左の下端で切る。動かした位置（st.y）があればその位置から下端まで。検査: verify §122。

## §123 コードはダーク調・光彩なし — 2026-11-11

ユーザー「コードが読みにくい。文字に光彩がついている。ライト調よりダーク調の方がコードは読みやすい」。

- コード表示（`pre.de-code`、右の欄・別窓とも）は、ライトの画面でもダーク調（GitHub Dark の色: 地 #0d1117・字 #e6edf3・キーワード #ff7b72 ほか）。両テーマ同じ値。
- 透明な窓の字に付けていた地の色の縁取り（§97・§103 の text-shadow）は、コードの中では消す。
- 検査: verify §123（ライトで地が rgb(13,17,23)・text-shadow が none）。

## §124 連動表示の focus（コードの行 ⇄ 箱） — 2026-11-11

計画シート linked_panes_20261111 の回答（問 2）。構成図・計算フロー・解説・コードの枠が、いま見ているところを 1 つにまとめて互いに配る。この節は配る仕組みだけ（枠の分割・⧉・携帯のタブは §125 以降）。

- focus = `{ nodeId, path, line, lineEnd, from }`。箱を選ぶと `from:'diagram'`、コードの行を押すと `from:'code'`（nodeId はその行を含むいちばん内側の箱）。
- 行 → 箱（`src/focus.js` の `nodesForLine`）: 同じ `props.path` の箱のうち `props.line`〜`props.lineEnd` が行を含むものを内側（範囲の狭い）順に返す。`lineEnd` が無い箱は 1 行だけ。含む箱が無ければ行がいちばん近い箱 1 つ。`lineEnd` はコード解析（③）が関数・クラス・流れの箱に付ける（1 行の箱・判定とループの菱形には付けない）。
- コードの行を押すと、その行に印（`.de-focus-line`）、図の箱に光（`.de-focus-hit`、いちばん内側は太線 `.de-focus-inner`）。選択は変えない（コードの表示が跳ばない）。箱が図の欄の外なら倍率を変えずに寄せる。箱を選び直すと光は消える。
- 窓をまたぐ配り役は BroadcastChannel `de-focus:<ページのパス>`。自分が送ったものは受けない。BroadcastChannel の無い環境では同じ窓の中だけで動く。
- 受けた focus: nodeId の箱、無ければ行を含む箱を選び、行から来たときは箱も光らせる。コードの欄の 📌 を押している間は受けない（その窓だけ固定）。
- focus はプロジェクトに入らない（保存しない・projectToJSON は変わらない）。
- 検査: `verification/focus.test.mjs`（行 → 箱・範囲・窓をまたぐ配送）、verify §124（行を押す → 箱が光る・選択は変わらない・別の窓へ届く・📌・選び直しで消える）。

## §125 1 枠だけの表示と ⧉ の別窓 — 2026-11-11

計画シート linked_panes_20261111 の回答（問 1・問 3）の 2 つ目。分割（§126）の枠の中身と、⧉ で外へ出した窓は、どちらもこの「1 枠だけの表示」で開く。

- URL `?pane=diagram|flow|text|code`（見出しは 構成図／計算フロー／解説／コード）。ヘッダと左右の欄を隠し、上に見出しの帯（枠の名前・図の名前・📌、分割の枠の中なら ⧉）を 1 本だけ出す。浮かぶパネル（§91）にはしない。
  - `diagram`・`flow`: 図だけ。どの図かは `?view=<図の id>`。
  - `text`: 右の欄（解説）だけ。`code`: コードだけ（常にコード。掘り先を持つ箱や、path を台帳だけが持つ箱でも、ソースの path があればそのコード。開けなければ案内の 1 行）。
- `?view=<図の id>`・`?node=<箱の id か台帳の id>` は普段の画面でも効く（その図・その箱を選んで開く）。解説・コードの枠は、箱が今の図に無ければその箱のある図へ移る。
- ⧉: 普段の画面ではコードの欄の見出しに出る。押すと同じ URL に `pane=code&view=&node=` を付けた窓を開き、元の画面は説明の欄へ戻る。`?src=` の無い図（ファイルから開いた図など）は localStorage `de-pane-project` で窓へ渡す。
- 窓をまたぐ連動は §124 の focus。§124 に `entityId` を足した（図ごとに箱の id が違っても、台帳の id で同じものを引く）。`project.id` が違う窓の focus は受けない。箱が path・line を持たず台帳だけが持つ図でも、台帳の props で行を引く。
- 検査: verify §125（diagram／code の 1 枠表示・図で選ぶ → コードの窓が追う・コードの行 → 図の窓で箱が光る・📌・⧉ で窓が開く）。

## §126 分割アイコンで 2 列の分割表示 — 2026-11-11

計画シート linked_panes_20261111 の回答（問 1）と、ユーザーの確認「分割モードのアイコンを押すと分割されるイメージ」。

- ヘッダの分割アイコン（田の字に近い 2 列の絵）を押すたびに、1 枠 ⇔ 分割。データの指定は要らない。
- 並べ方は 2 列: 左 = 構成図（上）・計算フロー（下）、右 = 解説（上）・コード（下）。各枠は §125 の 1 枠表示の iframe で、枠どうしは §124 の focus で連動する（箱を選ぶ → 解説・コードが追う、コードの行 → 図の箱が光る、枠ごとの 📌、枠ごとの ⧉）。
- 境界は 3 本とも別々にドラッグで動く（左右の境界・左の列の上下・右の列の上下）。割合は 15〜85%。既定は左右 50%、左の上 55%、右の上 38%（コードを縦に長く）。
- 分割しているか・境界の位置は端末に残す（localStorage `de-split` = `{on, x, yl, yr}`）。前回分割していたら次も分割で開く。
- 計算フローの枠に出す図: `project.panes.flow`（図の id）→ id が flow の図（仮想ビュー `~` と flowchart は後回し）→ 名前に「フロー」を含む図 → 無ければ構成図と同じ図。構成図の枠は今開いている図（それがフローの図なら入口の図）。
- 別の図の箱から来た focus は、行の範囲に入る箱にだけ当てる（近い箱へは寄せない。§124 の「近い箱」はコードの行から来たときだけ）。
- 携帯（≤720px）では分割アイコンを出さない（§127 で 1 枠ずつのタブにする）。
- 検査: verify §126（4 枠の位置・境界 3 本の独立・再読込で復元・連動・アイコンで戻る）、`focus.test.mjs`（nearest:false）。

## §127 携帯の分割はタブで 1 枠ずつ — 2026-11-11

計画シート linked_panes_20261111 の回答（問 4）。

- 携帯（≤720px）でも分割アイコンを出す。押すと、上に 4 つのタブ（構成図／フロー／解説／コード）、下に 1 枠だけ（幅いっぱい）。
- 4 枠とも読み込んだまま見せる枠だけを切り替えるので、別のタブで選んだ箱は他のタブでも選ばれたまま（§124 の focus）。
- 開いているタブも `de-split` の `tab` に残し、次も同じタブで開く。幅が 720px をまたいだら、タブ ⇔ 2 列を作り直す。
- 検査: verify §127（タブ 4 つ・1 枠だけ・幅いっぱい・タブをまたいで選択が残る・再読込で同じタブ）。

## §128 枠の無い図は箱の大きさをそろえ、重要度は縁で見せる — 2026-11-11

ユーザー「計算フローの文字の大きさが違うのはなぜ。他の PC でも起きないように」。

- **原因**: 端末やフォントの差ではない。計算フロー（pyrankine の `flow`）は `layout.sizing: "importance"` の図で、③ の提案 P-imp-1（2026-11-09 採用）で 連立方程式求解 = 3（主役）、影響係数計算・流体力計算 = 2（重要）が付いていた。§102 は重要度ごとに字を 22／28／40px にし、§111 のそろえは枠の単位なので、枠の無いこの図では箱ごとに大きさが変わった。どの PC でも同じに出ていた（字の大きさは端末に依存しない計算。端末に残る文字サイズ設定は全部の箱に同じ倍率で効く）。
- **決まり**: 枠（groups）の無い図では、箱はみな同じ並びの仲間とみなし、全員ふつうの大きさ（22px・同じ箱）にそろえる。重要度は捨てずに縁で見せる: 重要 = 縁 2.8px、主役 = 縁 3.6px の深緑（ダークは明るい緑）。中に箱を積む入れ物（§89 の自動の主役）はそのまま大きい。
- 枠のある図（モデル概要・モジュール構成・要約図）は §102・§111 のまま（枠の単位でそろえる・枠の外の 1 箱は主役）。
- データの書き方は変えなくてよい（重要度は付けたままでよい）。図エンジン側の決まりなので、tazuna を配った先でも同じに出る。
- 検査: `verification/importance.test.mjs`（§128 の 4 件）、verify §128（計算フローの 6 箱が同じ字と大きさ・重要度の箱に縁の印）。

## §129 ツアーの「⏸ 止める」は読み上げも止める — 2026-11-11

ユーザー「ツアーの際に、止めるボタンを押しても読み上げが止まらない」。

- **原因**: 「⏸ 止める」は自動送りを切ったあと `tourPace()` を呼び直していた。`tourPace()` は読み上げを一度 `cancel()` してから、読み上げが入っていれば**今の歩を頭から読み直す**作りなので、止めたのに読み続けて見えた（端末の差ではない）。
- **決まり**: 「⏸ 止める」は自動送り・予約中の次の歩・読み上げ（予約中の発話も）をまとめて止め、読み直さない。止めたあとは「▶ 自動」で再開、◀ / ▶ で歩を動かすと（読み上げが入っていれば）その歩を読む。
- 自動を切って読み上げだけ入れている間も、読んでいる最中はボタンが「⏸ 止める」になり、押すと止まる。
- 検査: verify §129（読み上げ中に止める → cancel だけで再び読まない・歩が進まない／自動を切った読み上げ中も止まる）。

## §130 図の大きさは「全体表示で大きく見える形」を点数にして選ぶ — 2026-11-11

ユーザー「入力は 2 列なのに出力は 3 列なのはなぜ。何を最適にして列数・行数・箱の縦横を決めているのか、ルール化して」。計画シート layout_pack_20261111 の回答（4 問とも推奨）。

- **原因**: 枠の中の列数は枠ごとにバラバラに決めていた（線の無い枠は箱の数 n から ⌈√(n×箱の高さ/幅)⌉ ＝ 枠が正方形に近くなる列数）。図全体の大きさを測っている所は無かった（§86 の縦横の折り返しは枠の無い layered 図だけ）。
- **決め方の順番**（どの図も同じ）:
  1. 箱の大きさ — 字の量と重要度（§102・§111・§128）。詰めるために箱は縮めない（字が小さくなるため）。
  2. 枠の中の列数 — **図全体の点数で選ぶ**（下）。線のある枠は中の layered をそのまま使う。
  3. 枠の並び — 帯（§86。入力は左・出力は右）。
- **点数**（前から比べる。差が 2% 以内なら同点で次へ）:
  1. 横 3：縦 2 の画面へ全体表示したときの大きさ `max(W/1.5, H)`（小さいほど字が大きく見える）。端末の窓の形では測らない（どの PC でも同じ図にするため）。
  2. 面積 `W×H`（余白が少ない）。
  3. そろい — 同じ帯の枠どうしの列数の違い ＋ 最後の行の欠け。
  4. 安定 — 従来の √ の列数から離れない（箱を 1 個足しても配置が飛ばない）。
- 探し方: 線の無い枠ごとに 1〜8 列を試し、点数がよくなれば採る（座標降下・最大 3 周）。並びは元の順を行ごと（左→右・上→下）に保つ。決定的（同じ入力から同じ配置）。
- 全部の図に既定で効く。切るときは `layout.pack: false`。手で置いた箱（x/y を持つ）は動かさない。
- 効果（2026-11-11 実測・横 3：縦 2 で全体表示）: pyrankine のモデル概要 ×1.67（出力 3 列 → 2 列、入力と設計パラメータは 3 列でそろう、数値パラメータは 1 行）、要約の入れ子 ×1.05、モジュール構成 ×1.04。ほかの図は変わらない。
- 残り（次の段）: 線のある枠を縦に積む図（モジュール構成 0.37）、層帯の図（externals_auto 0.44）、ループ枠のある計算フロー（0.56）は縦長のまま。同じ点数で枠どうしの並び・帯の折り返しを選ぶようにする。
- 検査: `verification/pack.test.mjs`（9 件: 大きさ・重ならない・帯で列がそろう・pack:false は従来・行の順・安定・線のある枠は不変・決定的）。

## §131 縦に積んだ枠は、1.5 倍以上大きく見えるときだけ列に折る — 2026-11-11

§130 の続き。ユーザーの判断カード「縦長の図は、向きを保つか、2 列に折って大きく見せるか」→「1.5 倍以上なら折る」。

- **原因**: TB の `groupBlocks` の図（モジュール構成など）は、枠どうしを「上が使う側」の向きに 1 列で積む決まり（§88）だったので、枠が多いと縦長になり、全体表示の字が小さかった（pyrankine のモジュール構成 0.36）。
- **決まり**: 枠どうしの積みを 2〜4 列に切った形も試し、横 3：縦 2 の全体表示の大きさ（§130 の点数 ①）が**切らない形の 1.5 倍以上**になるときだけ切る。1.5 倍に届かないときは §88 のまま上から下へ積む（向きを保つ）。
- 列をまたぐ線は ①② の印にしない（印が枠の中の箱に重なるため。§88 の理由）。線はそのまま引く。
- 効果（2026-11-11 実測）: モジュール構成 0.36 → 0.75（×2.1）。ほかの図は変わらない。
- 対象外（理由）: 層の帯の図（外部 IF・§21）は帯が層の重なりを表すので帯の順を崩さない。ループ枠のある計算フロー（§67）はループの中で列に切れない（切ると戻り線が列をまたぐ）。どちらも今のまま。
- 切りたくない図は `layout.aspect: false`（§86 と同じ）。
- 検査: `verification/aspect.test.mjs`（§131 の 3 件: 6 枠は切る・1.5 倍未満は切らない・重ならない）。

## §132 詰める形は、図を出す空きの形（4 段）で測る — 2026-11-11

§130 の続き。ユーザー「何これ？意図通り？」（反映後のモデル概要が画面の中で小さかった）→ 判断カード「空きの形に合わせる（4 段）」。

- **原因**: §130・§131 は横 3：縦 2 の画面を前提に詰めた。実際の画面では左右のペイン（浮かぶパネル）が開いていて、図が使える空きは真ん中の**縦長**（1306×787 の画面で約 550×750 ≒ 3:4）。横に詰めた図は横幅で縮むので、前の縦長の並びとほぼ同じ大きさにしか見えなかった。
- **決まり**: 図ツールは図を出す空き（ビューポートから浮かぶパネルが重なる幅を引いたもの）の横/縦を測り、**3:4・1:1・3:2・16:9 のいちばん近い段**に丸めて、§130・§131・§86 の点数（`max(W/形, H)`）と縦横の範囲（形の 1/2〜4/3 倍）に使う。同じ形の段なら PC が違っても同じ図になる。
- パネルの開閉・幅の変更・窓の大きさで**段が変わったときだけ**、自動で置いた箱を置き直して全体表示し直す（手で置いた箱は動かない）。同じ段の中の変化では置き直さない。
- node（抽出器・検査）では既定の 3:2。`setLayoutScreen(r)` で変えられる（`src/layout_algos.js`）。
- 検査: `pack.test.mjs`（§132 の 4 件）、verify §132（パネルありの 1500×900 で 3:2 より縦長に測る）。

## §133 右の欄は既定で細く縦に長く — 2026-11-11

ユーザー「右ペーンのデフォルトをもっと横幅を狭くして、縦に伸ばしましょう」。

- 浮かぶパネルの右の欄: 既定の幅 380 → **300px**、上端は画面の 2 割 → **左の欄と同じ上端**（下端は §122 のまま左とそろう）。ペインのときの右の幅の既定も 300px。
- 新しい既定を見せるため、パネルの位置の保存キーを `de-float-pos3` に変えた（前に動かした位置は一度だけ既定に戻る）。
- 検査: verify §133（右の上端が左とそろう・幅 300px 以下）。
- 2026-11-11 追補: 左の欄は 230px だと狭すぎた（ユーザー「せめて右ペーンと同じ幅に」）。**左右とも既定 300px**（`SIDE_W`）。保存キーを `de-float-pos4` に変え、もう一度だけ既定に戻す。

## §134 フロー（コードの流れ）の字を大きく — 2026-11-11
ユーザー「コードの流れも見にくい。もっと字が大きくなるようにルールを作って、全フローに適用して」。コードの流れでは 3 列目（ループ枠）だけが高く、1・2 列目の下が空いていて、字は約 8px 相当だった。
- **フロー**＝`layout.columns` を持つ TB の layered 図（code-map のコードの流れ・関数の中の流れ ↓）。
- **列数**（§69 `chooseColumns`）: 16:9 に近い形ではなく、§130〜§132 と同じ「空きの形で全体表示したときの倍率」`max(W / layoutScreen, H)` が一番大きくなる列数を選ぶ。見出しの前で切らない切れ目は 1 つにつき 5%、切れ目そのものは 2% の損として足す（同じくらいなら列が少なく、見出しの前で切る方を選ぶ）。高さを決めているのが切れない枠なら、列を増やしても大きくならないので列は減る（コードの流れ: 3 列 → 2 列）。
- **字**: フローは既定で `sizing: "importance"`（§102 の普通＝22px。従来は 15px）。枠（ループ・分岐）は仲間の区切りではないので、§128 の枠の無い図と同じく全員ふつうの大きさにそろえ、重要度は縁の太さで見せる。`layout.sizing: "none"` で従来どおり。
- **箱の間**: フローの段の間（`rankSep`）は既定 90 → **50**。書いてある `rankSep` が優先。
- 分岐の途中では切らない（§69 のまま）。ループの枠の中で切ることは §135 で認めた。
- 併記の札が括弧の中だけのとき（`np.linalg.solve（直接法 / direct）`）、括弧の前は両方の言語に付け、閉じ括弧も残す（以前は日本語側が「（直接法」で切れていた）。
- 効果（pyrankine の 8 フロー・空き 3:4 で測定）: 字の見かけの大きさ 平均 11px → 18px 相当、コードの流れ 8px → 17px 相当。
- 検査: columns.test §134（空き 3:4 と 3:2 で auto が固定列数より小さくならない・縦長の空きでは列が増えない・既定の sizing・枠の中も同じ字・段の間・括弧）。

## §135 長いループの枠は折り返して繋ぐ — 2026-11-11
ユーザー「切らなくても折り返して繋げれば良くないですか？」（§134 のカードへの答え）。図の高さを決めているのが長いループの枠のとき、枠の途中でも列を折り返す。
- **切ってよい所**: 前向きの線が 1 本だけで、またぐ逆向きの線がループの戻り線（両端が同じ枠の中）だけの段の間。分岐の途中では今までどおり切らない。枠の中の切れ目は 1 つにつき 3% の損として §134 の点に足す（得が小さければ切らない）。
- **枠**: 列ごとの部分に分けて描く。最初の列は元の枠、続きの列は派生の枠で名前の頭に「… 」を付ける。保存は元の枠 1 つ（members もそのまま）。入れ子の枠が同じ所で始まる・終わるときは、外の枠が内の枠を包む（見出しが重ならない）。列の頭は続いている枠の見出しの分だけあけ、①②の印はその外に置く。
- **戻り線**: 前の列へ戻るループの戻り線も ①② と同じ印のつがいで繋ぐ（番号は前向きの印の続き）。印は箱とその列の枠の右に置き、線の種類（点線）は元のまま。
- 効果（pyrankine コードの流れ）: 全体表示の倍率 空き 3:4 で 0.76 → 0.84、1:1 で 0.76 → 0.90、3:2 で 0.76 → 1.11。
- 検査: columns.test §135（長いループは折る・列ごとの枠と「…」・枠が外の箱を覆わない・戻り線が印を通る・印が箱に重ならない・保存は枠 1 つ・短いループは折らない）。

## §136 どの図も「空きの形で全体表示したとき字が一番大きく見える形」を候補から選ぶ — 2026-11-12
ユーザー「モデル概要やコードの流れで行った配置改善を、ルール化して、他の図にも全て適用して。モジュール構成や関数構成などまだ見にくい」。
**ルール（全部の図に共通）**: 自動で置く図は、配置の選べる所ごとに候補を作り、§132 の空きの形での全体表示の倍率 `max(W / layoutScreen, H)` が一番大きくなる候補を選ぶ。差が 2% 以内なら、今までの形（動かない方）を選ぶ。これまでの §130（線の無い枠の列数）・§131（枠の積みを列に折る）・§134（フローの列数）・§135（ループの枠を折り返す）はこのルールの一部。今回足した候補は次のとおり:
- **線のある枠の形**: 枠の中を「今の形（空きの形へ折った形）」「折らない形」「線の無い箱を本体の右に並べる形」から選ぶ（以前は、線の無い箱を本体の下に √ 列で積むしかなく、モジュール構成の「別解法」「GREEN 関数」の枠が縦 1 列に伸びていた）。
- **枠の外の線の無い箱**（凡例・下の図への札）: 図の下に積むか、右に上をそろえて置くかを選ぶ。
- **字の大きさ**は今回は変えない。関数構成（中を畳んだ箱が並ぶ図）に §102 の大きさをそのまま当てると、畳んだ箱の高さ（28px）と字が合わず枠もずれた。畳んだ箱の大きさの決め方を直してから当てる。
- layout の新しい指定: `isolatedSide: "right"`（線の無い箱を本体の右へ）。`layout.pack: false` で §130・§136 の候補選びをしない。
- 効果（空き 3:4、字の見かけの大きさ・空きの高さ 800px 換算）: モジュール構成 6.5 → 9.1px。関数構成（6.3px）とほかの図は変わらない（もう一番大きい形だった）。
- **効かない図と理由**: imports（337 箱）・references（47 箱）は箱が多すぎて、どの形でも全体表示では読めない（検索・フォーカスで見る図）。externals_auto は層の帯（§21）を縦に 10 段積む決まりで縦に長い。
- 検査: pack.test §136。

## §137 層の帯を列に折る・枠を塊で並べる図の字 — 2026-11-12
ユーザーの判断カード「外部インターフェースの層の帯（縦 10 段）を 2 列に折ってよいですか？」→「2 列に折る」。§136 のルールを層の帯（§21）にも当てる。
- **層の帯**（`layerBands`。TB で縦に積む図）: 帯が 4 本以上のとき、1 列・2 列・3 列のうち空きの形で全体表示が一番大きくなる数に折る（差が 2% 以内なら列の少ない方）。上の層から順に、左の列の上から並べ、列の高さが一番そろう所で切る。折るときは帯の中も細く並べ直す（帯の目標の縦横比を候補で選ぶ）。`layout.aspect: false` / `pack: false` で折らない。3D は今までどおり層の高さで積む（§23.1b）。
- 段の板（platform）の幅そろえ（§23.1）は、同じ列の板とだけ行う（列をまたいで広がらない）。
- 列に折ったときは、帯をまたぐ線の重心そろえ（`alignBandsByBarycenter`）をしない（列の中央そろえのまま）。
- **字**: 枠を塊で並べる図（`layout.groupBlocks`。モジュール構成・関数構成など）も、フロー（§134）と同じく既定で `sizing: "importance"`（§102。22px）。`layout.sizing: "none"` で従来どおり（§136 で見送った件。畳んだ箱のせいではなかった）。
- 効果（字の見かけの大きさ・高さ 800px 換算）: 外部インターフェース（externals_auto）は空き 1:1 で 7.7 → 9.5px、3:2 で 7.7 → 13.5px（3:4 では折らない方が大きいので今のまま）。関数構成 6.3 → 7.7px（3:4）、8.5 → 10.2px（1:1）。
- 検査: pack.test §137・columns.test §137。

## §138 全体表示での字の大きさの目標と検査 — 2026-11-12
ユーザーの方針「とにかく字を大きく、1 ページで俯瞰できる」。判断カードで目標を「空き 1:1 で 14px 以上」に決めた。
- **測る量**: 自動で置く図を空きの形（`screen` = 幅/高さ。既定 1:1）・高さ 800px で全体表示したときの、箱の名前（1 段目）の見かけの字 px = 字 px × 倍率。倍率 = 800 / max(図の幅 / screen, 図の高さ)。図の中で一番小さい名前の字で測る。
- **測らないもの**: 2 段目のキャプション（変数名・型など）・線の札・列の印（ユーザー「小さいキャプションなどは別に良い」）。自動で置いた箱が 1 つも無い図（手描き）。
- **目標**: 10px 以上（2026-11-12 ユーザー決定で 14px から下げた。モデル概要の元の図（10.9px）が畳まれずに残る高さ）。下回る図は `node bin/text_size.mjs <project.json>... [--screen 1] [--height 800] [--min 10] [--strict]` で一覧に出し、直す。`--strict` は下回る図があると終了コード 1。
- 関数: `nameFontPx(n)`（重要度の字 §102、無ければ基準の字）・`diagramTextSize(d, { screen, height })`（`src/model.js`）。
- 直し方の順（迷ったら字が大きくなる方）: ①並べ方の候補を足す（§130〜§137）②畳む（フォルダ・枠を 1 箱にして ▸ で開く）③図を分ける・注目する部分だけ出す。
- 検査: pack.test §138。

## §139 木の葉を列に並べる・フローの段の間を詰める — 2026-11-12
§138 の検査で 14px に届かなかった図を直す 1 回目。
- **木（`algorithm: "tree"`）**: 葉だけを 6 つ以上持つ親（フォルダの中身など）は、葉を k 列（1〜4）に並べる。k は空きの形（§132）で全体表示が一番大きくなる数（差が 2% 以内なら少ない方）。親は左上に置き、葉は親の下（TB なら右）から上の列順に並べる。`layout.pack: false` で並べない。
- 2 列目より先の葉へ行く線は、前の列の箱を貫かないよう、親の高さのまま行き先の列の手前（列の隙間）まで進んでから曲がる（`src/layout.js` の木の線。貫かない線は今までどおり）。
- **フロー（§134）**: 段の間 `FLOW_RANK_SEP` を 50 → 36px、列の印（①②）と箱の間も 50 → 36px（`COL_MARK_SPACE` 90 → 76）。
- 効果（空き 1:1）: Directory 12.3 → 16.9px、_stream_columns 13.9 → 14.1px、mesh_free_surface 12.2 → 13.7px（分岐の途中で列を切れないため。残り）。ほかのフローも 3〜6% 大きくなる。
- `layout.pack` が layoutGraph の options に渡っていなかったので渡す（§137 の層の帯の「折らない」も効くようになる）。
- 検査: pack.test §139。

## §140 LR の枠どうしを行に折る — 2026-11-12
- 横に流れる（LR）枠の図（`groupBlocks`）を行に折るとき、1 行に枠が 1〜2 つでもよい（§89 の「1 行に 3 つ以上」は箱の並びだけに残す）。枠は大きいので、1 行に 3 つ以上という縛りがあると 4 段の図は 2 行にしか折れず、横長のままだった。
- 折るかどうかは今までどおり、全体表示が 5% 以上大きくなるときだけ（`fitAspect`）。
- 効果（空き 1:1）: ファイル間の呼び出し（nested）10.2 → 13.9px。
- 検査: pack.test §140。

## §141 届かない図は自動で畳む — 2026-11-12
ユーザーの判断カード「14px に届かない図は、大きい枠から順に自動で畳みますか？」→「届くまで自動で畳む」。
- 自動で置く図（`layout.algorithm` あり）を、空きの形（§132）・高さ 800px で全体表示したとき、箱の名前の字（§138）が目標（10px）に届かなければ、届くまで枠を 1 つずつ 1 箱に畳む。どの枠を畳むかは、試しに畳んで全体表示が一番大きくなる枠（同じなら箱の多い枠）。
- 畳めるのは、中身が 2 つ以上・中身がどれも自動で置く箱・中に別の枠を持たない・図のほとんどを包む入れ物でない（畳んだ後に箱が 4 つ以上残る）枠（`kind: "container"`）。
- 畳んだ箱: id `~fold~<枠 id>`、名前は枠の名前の「 — 」より前、大きさと字は図のふつうの箱と同じ（§102）、右下（LR は右）に ▸N（中の箱の数）。中の箱への線は畳んだ箱へつなぎ直し、同じ向きの線は 1 本にする。
- ▸N を押すと開く（`layout.unfolded` に枠の id が入り、保存される）。開いた枠の右上の ▾ で畳み直す。開いても別の枠が新しく畳まれることはない（畳む枠は「誰も開いていないとき」の集合から選ぶ）。
- 畳みは派生。保存（`projectToJSON`）は畳む前の箱・線・枠のまま。`layout.fold: false` で畳まない。
- 効果（空き 1:1）: modules 9.1 → 14.1px、interface 10.9 → 16.3px、nested（コード）13.9 → 16.6px、mesh_free_surface 13.7 → 14.6px、externals 9.5 → 13.0px（畳める枠が 1 つだけ）。
- 検査: fold.test（11 件）。

## §142 枠の無い線の図はフォルダごとに畳む — 2026-11-12
§141 の続き（ユーザー決定「届くまで自動で畳む」を、枠の無い図にも当てる）。
- 枠（`kind: "container"`）を持たない layered の線の図（`select.rels` で作り、`contains` を含まない依存図など。木・入れ子の図は ▸ の段階展開があるので対象外）は、箱を graph の親（フォルダ）ごとに束ねた仮の枠を作り、深いフォルダから 1 段ずつまとめて畳む。届かなければ 1 つ上のフォルダで、畳んだ箱をさらに畳む。
- 畳んだ箱の名前は親も添えた `親/フォルダ/`（同じ名前の `scripts/` などを見分ける）。開いた（畳まなかった）フォルダは枠として描かない（今までどおり箱が並ぶ）。▸N で開ける。開いたフォルダに ▾ は付かない。
- 畳んでも大きくならなかった分は戻す（§141 の枠も同じ。一番大きく見えた所で止める）。
- 効果（空き 1:1）: imports 3.5 → 9.4px（337 → 30 箱）、references 5.8 → 10.2px（47 → 24 箱）。まだ 14px には届かない（並べ方が詰まっていない。次の課題）。
- 検査: fold.test §142。

## §143 線の無い箱も塊と一緒に詰める・2 箱の塊は矢印を短く — 2026-11-12
§138 の目標（全体表示で箱の名前 10px 以上）に近づけるための、並べ方の詰め。
- layered の図で、線の無い箱（畳んだあとに線が無くなった箱を含む）を下に積むと縦に伸びるときは、線の無い箱も 1 箱の塊として他の塊と一緒に詰めた形を試し、全体表示が 1.1 倍以上大きくなるときだけ採る（線の無い箱の宣言の順は崩れる）。木・力学・放射の図は今までどおり下に積む（§3）。
- 2 箱だけの塊（A → B の 1 本）は段の間を半分（最小 40）にする。塊どうしを詰めて並べられる。
- §141 で枠を畳んだとき、その枠の箱だけでできた枠（入れ子の枠・層の板）は一緒に消す。残すと 1 箱に枠が重なり、名前が重なって読めない。

## §144 線の多い図は自動で線を薄く — 2026-11-12
ユーザー決定（カード「線の多い図は自動で薄く」）。`layout.quietEdges` を書いていない図でも、線が箱の 1.5 倍以上（かつ 8 本以上）なら §99 の「普段は薄く・選んだ箱の線だけ濃く」にする。`quietEdges: false` で濃く戻す。
- フローチャートは分岐と戻りがあっても線が箱の 1.3 倍前後なので濃いまま（矢印で流れを読むため）。
- 例: pyrankine のモジュール構成（17 箱・26 線）は薄くなる。コードの流れ（17 箱・22 線）は濃いまま。

## §145 手で置いた図には重要度の大きさを当てない・重なりの検査 — 2026-11-12
- `layout.sizing: "importance"`（§102）は自動で並べる図（`layout.algorithm` あり）だけに効く。手で置いた図（algorithm が無い / none）では無視する。置いた座標は書いてある w/h を前提にしているので、箱だけ大きくすると隣と重なり、名前が箱からはみ出す（2026-11-12 Publish Pipeline で 6 組重なった）。
- `bin/text_size.mjs` は箱どうしの重なり（中に積む箱 inside と入れ物は除く）も図ごとに出す。`--strict` なら重なりでも終了コード 1。
- §142 同じフォルダを 2 回束ねない: 直下のファイルを先に畳んだフォルダに、あとから子フォルダの畳んだ箱が来たら、その畳んだ箱と一緒に束ね直す（別々だと同じ id の箱が 2 つ重なった。references で 1 組）。▸N の数は畳んだ箱の中身も数える。

## §146 何段でも作れる論理の木（資料の構成ツリー）— 2026-11-12
- **親を線で持つ graph**: `parent` の無い graph（資料の deck.json など）では、`select.roots` / `depth` / `expanded` と ▸N が `layout.hierarchyRel`（既定 `contains`）の線で親子を辿る。兄弟の順は線を書いた順（id の順でない）。親が 2 つある箱は最初の線の親に付く。
- **種類は増やさない**: 要素（`point`）は何段でも自分の下に要素を持てる。図ツールは種類を見ず、線の段だけを見る。最初は `select.depth` まで（問い→主張→柱→根拠）を開き、その下は ▸N で畳む。開いた箱は `select.expanded` に残る。
- **`layout.node.wrap: true`**（長い文の箱）: 幅は `layout.node.w` のまま、名前と副ラベルが全部入るまで高さを伸ばす。▸N を持つ箱は下辺のバッジの分も空ける。x/y を書いた箱（人が動かした箱）は書いた大きさのまま。
- **字下げで積む（アウトライン）**: wrap の木では、深さ 1 以上で「葉か、字下げの束だけを子に持ち、葉を 1 つ以上持つ（または子が 1 つ）」親を、子を親の下へ 1 列に `TREE_INDENT`（40）ずつ字下げして積む。根拠を開いて要素がぶら下がっても、兄弟の根拠は横に散らず下へ続く（散ると全体表示の字が 6.7px まで落ちた）。葉を持たない親（柱ばかりの主張）は横に並べたまま。葉だけの親は 2 つから縦に積む候補にする（`leafMin` 2）。
- **線**: 字下げした子へは、親の下辺から左の通り道を下り、子の左辺へ横から入る（箱に当たるときは従来の経路）。
- 提案（AI の案）は箱の `style.dash` で示し、線は増やさない（`edges: []` のままでよい）。
- 検証: `verification/deep_tree.test.mjs`（15 件）。

## §147 自分の影の縞を防ぐ（STL）— 2026-11-13
- 見せる表示では部品が自分の影も受ける（§93）。影を濃くした（§113・§114）あと、利用者の画面で曲面（RAPIRO の頭）に縞が出たという報告があった。
- 影の光に `shadow.normalBias = 4 × 模型の対角 ÷ 影の画素数`（影の 1 画素の約 2 倍）を付け、影を調べる点を面の向きへ少し浮かせる。`bias` は従来どおり。
- 開発環境のソフトウェア描画（SwiftShader）では縞が出ず、付ける前と後で見た目の差は平均 0.3 階調だった（悪くしないことは確認・直ったかは実機で確かめる）。

## §148 右の窓の字に縁取り（text-shadow）を付けない — 2026-11-16
- ユーザー「右ペインの字（種類の値・説明文など）の周りが黒くぼやける。左のツリーの字はぼやけない」。
- 原因: §103 で右の窓の字に付けた地の色の縁取り（`text-shadow` 3 重、色 `--de-paper` #c4c7cb）。右の窓の後ろは光のグラデーションで縁取りの色より明るいため、字の周りに暗いにじみが出る。
- 右の窓だけ縁取りをやめる。窓は透明のまま（§103 の地・枠・影・ぼかしなしは変えない）。左の窓（§97）の縁取りは変えない。
- 検査: verify §148（浮かぶパネルで右の窓の `text-shadow` が none・地は透明のまま）。

## §149 ブラウザなしで図の絵（SVG）を書き出す — 2026-11-17
- 依頼: ほかの道具が作るページ（状況の一覧など）に、図ツールで描いた図を絵として埋めたい。ブラウザを立てずに node だけで書き出す。
- 命令: `node bin/svg.mjs <graph.json> [-o out.svg] [--view <図の id>] [--pad 16] [--font 15]`。関数: `import { renderSvg } from './bin/lib/render_svg.mjs'` → `renderSvg(json, { view, pad, font, title })` が SVG の文字列を返す。
- 画面と同じ 2D の描き手（`src/renderers/flat_svg.js`）を、要素の小さな代役（`src/headless_dom.js`・依存なし）の上で動かす。描き手は字の幅を計算で見積もるので、測る機能は要らない。**絵を描く処理を 2 つ持たない**（別の描き手を作ると画面と絵が食い違う）。
- 出力は外部を読まない SVG 1 個。HTML にそのまま埋められる。ツールバー・方眼・コメントの印は無い。範囲（viewBox）は図の全体。地は透明。
- 色: `src/theme.css` の色の変数（明・暗）と、描いた部品（`.de-node…`・`.de-edge…` など）の決まりだけを `<style>` に同梱する。決まりはすべて `svg.de-svg` の中だけに効く。暗い色は、端末の設定（`prefers-color-scheme: dark`）か、埋めた先のページの `<html data-theme="dark">` で切り替わる（`data-theme="light"` なら端末が暗くても明るい色）。
- 色を塗った箱（`style.fill`）: 塗りは明・暗で変えない。字は塗りの明るさで決めた固定の色（濃い字 / 明るい字）にする。画面では今までどおり（暗い表示では塗りを暗くする）。
- `font`: 箱の名前の字の大きさ（px・既定 15）。線の名前（0.70 倍）・2 行目・線の名前の札も比例する。手で置いた箱の大きさは変えない。携帯の幅で読ませるときに大きくする（例: 幅 640 の図を 390px で見せるなら 26）。
- 埋める側は SVG の大きさを CSS で決める（例: `svg{width:100%;height:auto}`）。SVG の `style` 属性は字の倍率を持つので、上書きしない。
- 線の名前の札（あわせて直した・画面にも効く）: 札の大きさは字の倍率で伸ばす。手で引いた線でも、札が箱にかかるときは箱の無い所へよける（隣り合う箱の短い線など）。よける先は札の高さの半分ずつ探す（行の間の狭い空きを飛び越えない）。書き出しでは、よけた札も絵の範囲に入れる。
- 検証: `verification/svg_export.test.mjs`（node だけ）と、verify §149（同じ JSON を画面で書き出した絵と、箱・線・字の位置と中身が一致）。

## §150 箱の 2 行目（sublabel）を名前の下に大きく出す — 2026-11-17
- 依頼: 状態（済み・今ここ など）を sublabel に入れた図を携帯で読みたい。今までの sublabel は名前の上の小さい字（0.6 倍前後）で、携帯では読めない。
- `layout.node.sub: "below"`（図ごと）で、sublabel を名前の**下**に、名前の **0.77 倍**の字で出す（名前 26px なら 20px）。比は固定（図ごとに変えられるようにしない。字の大きさがばらつくため）。
- 下の行は 1 行。箱の幅に入らない分は … で切り、全文はツールチップに出す。名前は残りの行数で折り返す。
- 色を塗った箱では、下の行の字も塗りの明るさで決めた固定の色。塗っていない箱では本文の色を少し薄く（不透明度 0.78）。
- 指定の無い図は今までどおり。畳んだ箱（collapsed）には出さない。
- 検証: `verification/svg_export.test.mjs`。

## §151 工程線 — 工程をドットと線で表す（layout.algorithm: "process"）— 2026-11-18
- 依頼（ユーザーの言葉）:「黒いドットに線で工程を表せませんか？黒いドットの下に目的だったり Q1 などの説明が来て、右に進んでいく形です。」計画シート `process_line_20261118` の回答:「全てを直列、もしくは分岐の場合は並列に並べる。ドットは最初と最後以外は、常に線の途中にある。最初左から右に進むが折り返すと右から左に変わる」。
- 図ごとの指定 `layout.algorithm: "process"` で、箱と線の代わりにドットと線の道を描く。データ（nodes・edges）は箱の図と同じ。指定の無い図は今までどおり。2D だけ（2.5D・3D は箱で出す）。
- **順番**: 線をたどり、前の箱がすべて終わる位置を、その箱の順番（左から何列目か）にする。同じ順番の箱は同じ列に入る。輪になった線は数えない。箱と箱を結ぶ個々の線は描かず、列から列へ進む本線にまとめる（細かい前後は箱の図で見る）。
- **形**: 直列に並べる。同じ列に 2 つ以上あれば、本線が並列の線に分かれ、また 1 本に戻る（本線を中心に上下対称）。ドットは線の途中にあり、線はドットの手前と先で切る。最初のドットは出る線だけ、最後のドットは入る線だけ。
- **折り返し**: 1 行に並べる数は `layout.columns`（無ければ画面の幅から。720px 未満は 2・それ以外は 4）。行の端で線が回り、次の行は逆向きに進む（左→右、右→左、左→右…）。
- **字**: ドットの下に名前（箱の字の大きさ・太字・中央そろえ）と 2 行目（sublabel・名前の 0.77 倍）。列の幅はいちばん長い名前が 1 行で入る幅（字の 7〜12 倍）。`layout.width` を書くと全体の幅をその値にし、列の幅は幅 ÷ 数（携帯に合わせるとき）。入らない名前は 2 行に折り（ほぼ半分ずつ）、それでも入らない分は … で切ってツールチップに全文を出す。
- **状態とドット**: `props.state` から読む。`done` 完了＝黒丸／`now` 進行中＝アクセントの丸＋淡い輪／`wait` 判断待ち＝太い輪（色を足さない・ユーザーの選択）／`todo` 未着手＝白抜き／`fork` 分岐＝破線の輪／`plain` 状態なし＝黒丸。別の呼び名（`you`・`hold` → wait、`doing` → now）も読む。`props.state` が無ければ今の style から読む（薄い＝done・アクセント＝now・太い枠＝wait・破線＝fork・どれも無い＝plain）。まだ始めていない（todo だけの）列へ向かう線は薄くする。
- **色**: 図ツールの標準だけ（線の色・字の色と、進行中のアクセント 1 色）。箱の `style.fill` は使わない。明・暗は変数で切り替わる。
- **画面**: ドットと字の入る枠を押すとその箱を選ぶ（右の欄は箱と同じ）。並びは計算で決めるので、引いても動かない・大きさのつまみは出ない。置いてある x・y・w・h は読まないし書き換えない（指定を外せば元の箱の図に戻る）。
- **1 行**: `layout.columns: "all"`（書き出しは `--columns all`）は折り返さず、すべての段を左→右の 1 行に並べる。幅が画面を超えるので、載せるページが横に送れる枠（`overflow-x: auto`）で包み、開いたときに進行中のドット（`.de-proc-now`）が見える位置まで送る。PC と携帯を 1 枚で済ませられる。
- **書き出し**（§149）: `node bin/svg.mjs plan.json --columns 4 --font 20 -o pc.svg`、携帯は `--columns 2 --width 390 --font 18 --pad 0`。`renderSvg(json, { columns, width })` も同じ。PC 用と携帯用の 2 枚を書き出し、ページが幅で出し分ける（ユーザーの選択）。
- 配置の計算は `src/process_line.js`（DOM なし・`processLayout`・`processStages`・`processState`）、描くのは `renderers/flat_svg.js` の `renderProcess`。
- 検証: `verification/process_line.test.mjs`（30 件）と verify §151（画面でも同じ絵・押すと選ぶ・引いても変わらない）。

## §152 シーケンス図（`layout.algorithm: "sequence"`）

計画シート `sequence_type_20261118` の回答（2026-11-18）。「いつ、誰から誰へ、何が渡るか」を、座標の手置きなしで描く。

- **切り替え**: 図ごとの `layout.algorithm: "sequence"`。指定の無い図は変わらない。2D だけ（2.5D・3D は箱の図）。
- **データ**: 登場者＝`nodes`（配列の順に左から。`type: "text"` は除く）／やりとり＝`edges`（配列の順に上から）／場面＝`groups` のうち `edges`（含むやりとりの id の配列）を持つもの。置いてある `x・y・w・h` は読まず、書き換えない。

```json
"layout": { "algorithm": "sequence" },
"nodes":  [ { "id": "lead", "label": "Lead", "sublabel": "agent" }, { "id": "worker", "label": "Worker" } ],
"edges":  [ { "id": "m1", "from": "lead", "to": "worker", "label": "ask" },
            { "id": "m2", "from": "worker", "to": "lead", "label": "read", "style": { "dash": "6 5" } } ],
"groups": [ { "id": "s1", "label": "1 Work goes on", "edges": ["m1", "m2"] } ]
```

- **登場者**: 上に 1 回だけ（下には置かない）。名前と 2 行目（`sublabel`）。箱の幅はいちばん長い名前に全部そろえる。`style.accent` の箱はアクセントの枠。箱の下から図の下まで縦の破線（その登場者の時間）。
- **列の幅**: 箱の幅と、やりとりの字（またぐ列の数で割った幅）が入る幅に、全部の列をそろえる。
- **やりとり**: 出す側の縦の線から受ける側の縦の線へ、1 本ずつ別の高さに引く。出どころに小さい丸、先に矢じり。**字は札に入れず矢印の上**（名前の 0.85 倍。20px なら 17px）。`style.dash` があれば破線（読む・見るなど）。自分から自分へは、右へ出て戻る小さい輪で、字は輪の右。登場者でない箱を指す線は描かない。
- **場面**: **枠で囲む**。場面の順は、やりとりに初めて出た順。見出しは枠の左上に置き、**`layout.width`（既定 390＝携帯の幅）ごとに繰り返す**（横に送っても 1 つは見える。絵は PC と携帯で 1 枚）。`width: 0` で 1 回だけ。見出しは縦の線に重なっても読めるよう、枠の色で縁取る。場面に入らないやりとりは枠の外に順番どおり置く。
- **色**: 図ツールの標準（線・字とアクセント 1 色）。線が多い図で線を薄くする決まり（静かな線）は、やりとりには掛けない。
- **画面**: 登場者・矢印を押すと選べる。並びは計算で決めるので動かせない（大きさ・曲げのつまみも出ない）。
- **書き出し**（§149）: `node bin/svg.mjs seq.json --font 20 -o seq.svg`。見出しを繰り返す幅は `--width`。載せるページは横に送れる枠（`overflow-x: auto`）で包む。
- 実装: `src/sequence.js`（配置・純関数）・`src/renderers/flat_svg.js`（`layoutSequence`・`renderSequence`）。
- 検査: `verification/sequence.test.mjs`（30 件・node だけ）・`verify.mjs` §152（画面でも同じ絵・押すと選ぶ・書き出しと一致）。


## §153 箱を貫く線の回り道 — 2026-11-20

> 行に折った横向きの依存図で、線が箱の裏を通って字と重なっていた（構造の図の 2 枚で 37 本）。

- 対象: **layered の図（TB・LR）の線で、今の通り道が出どころ・行き先以外の箱を貫くもの**だけ（2026-11-20 ユーザー決定: 横向きと縦向きの両方）。貫かない線の通り道は 1px も変わらない。箱の配置は変えない。
- 決め方: ① 今の通り道（折り返しの線 §89・戻り線 §67 #1・§70 で直らなかった前向きの線）が箱を貫くか確かめる ② 貫くなら、枠をまたぐ線と同じ回避の計算（§23.4・通り道 1 本・両端の 4 辺の組み合わせ）で引き直す ③ まだ貫くなら、通り道 2 本（縦 1 本・横 1 本）の回り道を探し、箱を 1 つも貫かない中でいちばん短いものを採る ④ **貫く数が減るときだけ採る**（減らなければ今の通り道のまま＝悪くはしない）。
- **回り道が長くなっても回す**（2026-11-20 ユーザー決定。長さで打ち切らない）。
- 辺を名指しした端（ポート）は、その辺のまま回す。
- 触らないもの: 手で引いた経由点（waypoints）・直線と曲線・木の図・手で置いた図（algorithm 無し）・幹線やバスバーに乗った枠をまたぐ線。
- 止める: `layout.detour: false`（図ごと）。
- 実測（2026-11-20）: 構造の図の Named paths 24 → 0 本・Dependencies (imports) 13 → 0 本、コード図のモジュール構成 9 → 0 本。layered の図で箱を貫く線は 0 本になった。
- 実装: `src/layout.js` の `detourRoute`・`twoLaneRoute`（通り道は図と線ごとに覚えておく）。
- 検査: `verification/detour.test.mjs`（架空の座標の図・貫かない／貫かない線は同じ／TB／折り返し／触らないもの）。

## §154 線の交わりを飛び越す山 — 2026-11-20

> 「線をまたぐときは、飛び越すような表現にできませんか？」（2026-11-20 ユーザー。計画シート line_route_nested_20261120 のコメント）

- 直交の線どうしが十字に交わる所で、**横の線に上へふくらむ小さな山**（半径 5px の半円）を付ける。縦の線はそのまま。2D の図すべて（手で置いた図も）に効く。
- 山を付けないもの: 出どころが同じ線どうし・行き先が同じ線どうし（枝分かれと合流は交わりではない）／角や端から 13px 以内の交わり／T 字に接するだけの所／隣の山と重なる交わり（12px 未満は 1 つにまとめる）／直線・曲線の線。
- 描くときだけの形で、データ（edges・waypoints）は変えない。当たり判定・札の位置・書き出し（§149）は同じ通り道を使う。
- 止める: `layout.jumps: false`（図ごと）。
- 実装: `src/layout.js` の `crossingJumps`（純関数）・`polylinePath` の第 4 引数、`src/renderers/flat_svg.js`（見えている線の通り道を先に集める）。
- 検査: `verification/detour.test.mjs` の §154（山の位置・向き・付けない場合）。

## §155 枠の入れ子（枠を塊で並べる図）— 2026-11-20

> 枠の中に枠を置くと、外の枠が消えて中の枠どうしが重なっていた（計画シート line_route_nested_20261120）。

- 対象: `layout.groupBlocks: true` の図（§76）の container 枠。**新しい項目は書かない**。ある枠の箱（members）がすべて別の枠に入っていて数が少なければ、その枠の中の枠として扱う。親は、包む枠のうちいちばん小さいもの。何段でもよい。
- members が同じ 2 つの枠・一部だけ重なる枠は入れ子にしない（今までどおり、先に書いた枠が箱を持つ）。
- 並べ方: 中に枠を持つ枠は、先に中身（中の枠ごと）を同じ決まりで並べて 1 つの塊にし、外ではその塊を 1 つの枠として並べる。外の枠は、箱と中の枠を包み、余白（`pad`、既定 24）と見出しの行を足した大きさ。中の枠に入らない箱も、外の枠の中で一緒に並ぶ。
- 描く順: 中に枠を持つ枠を先に描く（外の枠の地が中の枠の線と見出しを隠さない）。入れ子の無い図は宣言の順のまま。
- 入れ子の無い図の配置は変わらない。フローチャートのループの枠の入れ子（§67 #3・§135）は並べ方が別なので、今までどおり。
- 中に枠を持つ枠の形の候補（§130・§136 の列数えらび）は試さない（中身の形は、中を並べた時点で決まる）。
- 実装: `src/layout_algos.js` の `frameParents`（入れ子を読む・純関数）・`nestedFrameBox`・`layoutGroupBlocks`、`src/model.js` の `rawGroupRect`（外の枠が中の枠を包む）、`src/renderers/flat_svg.js`（描く順）。
- 検査: `verification/nested_frames.test.mjs`（架空の見本 `fixtures/nested_frames.json`: core ⊃ solver ⊃ kernel・core ⊃ io。LR／TB・包む・重ならない・見出しの行・入れ子の読み方）。

## §156 ループの枠の中の箱を縦にそろえる（layered）— 2026-11-21

> ループの枠の中で、処理の箱と判断の菱形が縦にそろわなかった。段ごとに中央寄せするので、枠の外の箱（例: 菱形の横の Write log）と並ぶ段だけ枠のメンバーが横へずれた。

- 対象: layered の図の枠（§67 #3 の枠）。枠のメンバーだけの段（同じ列＝帯の中で最初のもの）の中心を枠の軸にする。
- 枠の外の箱と並ぶ段は、段ごと横へ動かして、その段の枠のメンバーのかたまりの中心を軸に合わせる。外の箱との間は §67 #3 の押し出しがそのままとる。
- 触らない段: 2 つ以上の枠のメンバーがいる段・枠のメンバーだけの段。枠のメンバーだけの段が無い枠も触らない。
- 今ある 70 図で配置が変わったのは、`tools/tazuna/code-map/samples/flowchart_request.json` の 2 図だけ（ほかは SVG が前後で同一）。
- 実装: `src/layout_algos.js` の `alignFrameRows`（`pushOutOfFrames` の前）。
- 検査: `verification/frame_align.test.mjs`（TB／LR・枠の中の箱の中心がそろう・外の箱が枠の外・枠の外の箱が無い図は変わらない）。

## §157 アイデアを描いて AI に送る（白紙・ペン・画像の貼り付け）— 2026-11-22

> アイデアを図ツールで描いて AI に渡す入口がほしい（計画シート hub_20261122 の ③「ペン＋図形＋画像の貼り付け」）。
> tazuna の基本: 人が作ったものは AI が続けられ、AI が作ったものは人が直せる（同じアプリで、やり直さずに）。

- **白紙で開く**: `?new` で白紙の新しい図（`layout.algorithm: "none"`・手で置く図）を開き、ペンを持った状態にする。`?src=` があればそちらが先。`?` なしは今までどおり見本の図（検査が見本で開くため）。
- **ペン（手描き）**: 線は画像にせず、箱 1 つ（`type: "ink"`）として保存する。
  - `points`: 点の並び `[[x, y], …]`。箱の左上からの座標（px・小数 1 桁）。
  - `inkSize`: 描いたときの箱の大きさ `[w, h]`。箱を伸ばすと線も同じ比で伸びる（無ければ今の w・h）。
  - 色と太さは `style.stroke`・`style.strokeWidth`（既定は本文の色・3）。字・ポートは付けない。
  - AI が続きを描くときは、同じ形の箱を足せばよい。人は箱として動かす・伸ばす・消すができる。
  - 使い方: パレットの Basic の「Pen」か、白紙のときに出る上のペンのボタン。もう一度押すか Esc でやめる。
- **画像の貼り付け**: Ctrl+V（携帯の貼り付け）で、クリップボードの画像を箱 1 つ（`type: "image"`・`src` に data URL）にする。長い辺を 800px に縮めて JPEG にし（送れる大きさにするため）、表示は幅 400 まで。文字の入力欄に貼ったときは何もしない。
- **AI に送る**: 白紙のときに出る「AI に送る」（File ▸ Send idea でも）。本文は見出しと図の JSON（```json の中）で、`window.lifeReply.send(text, { kind: "idea", sheet: "ideas" })` で送る（受け口が無い・失敗したときはコピー）。250 KB を超えると送らずに知らせる。
- 2.5D・3D では `ink`・`image` はふつうの箱として出る（線・画像は描かない）。
- 実装: `src/editor.js` の `setPen`・`addInk`・`addImage`・`newIdea`・`sendIdea`、`src/renderers/flat_svg.js`（`ink`・`image` の描き方）、`build.mjs`（`?new`）。
- 検査: `verify.mjs` の §157（白紙で開く・ペンの線の形・画像の大きさ・送る中身・? なしは今までどおり）。

## §158 埋め込み用の入口（外から歩を指定・歩が変わったら知らせる・箱に寄せる）— 2026-11-22

> 説明ページ（同じオリジンの iframe）が図ツールのツアーを外から動かしたい。携帯で大きな構造図を見ると、光らせた箱が小さすぎた。

- **今の入口は変えない**: `window.diagramEditor` の `loadProject`・`startTour`、吹き出しの `.de-tour-head`・`.de-tour-dots`・`.de-tour-nav`・`.de-tour-count`（埋め込む側が CSS で隠している）。名前を変えるときは埋め込む側と同時に直す。
- **外から歩を指定**: `window.diagramEditor.tourStep(step, tourId?)`。`step` は 1 から（範囲外は端の歩）。ツアーが始まっていなければ始める（`tourId` を渡せばそのツアー）。戻り値は今の歩（1 から・ツアーが無ければ 0）。
- **歩が変わったら知らせる**: 図ツールの `window` に `de:tourstep`（`CustomEvent`）。`detail` は `{ tour, step（1 から）, n（歩の数）, view, focus（箱の id か null） }`。吹き出しの ◀ ▶・自動送り・`tourStep` のどれで変わっても出る。
- **箱に寄せる**: 歩に `zoom` を書くと、その箱を図の欄の真ん中に置いて拡大する。
  - `zoom: true` … 箱が図の欄の幅の 45%（高さの 35%）になるまで拡大する（今より小さくはしない・最大 3 倍）。
  - `zoom: <数>` … その倍率（最大 4）。
  - 書かない歩は今までどおり（箱が欄の外にあるときだけ真ん中へ寄せる・倍率は変えない）。
- 実装: `src/editor.js` の `tourStep`・`zoomToNode`・`tourGo`。
- 検査: `verify.mjs` の §158（携帯の幅 390px。歩の指定・知らせ・寄せる倍率）。

## §159 埋め込み表示（?embed=1: 中央の図とツアーの吹き出しだけ）— 2026-11-23

> 説明ページに図ツールを埋め込むと、上のメニュー・左右の窓が見づらくするだけだった。レポートなのでライト調がよい。

- **URL に `?embed=1`**（または `new DiagramEditor(root, { embed: true })`）で、次を出さない: `.de-header`（メニュー・アイコン）・`.de-sidebar`（左の窓）・`.de-hsplit`（つまみ）・`.de-jsonpanel`（右の窓）・`.de-status`（状態行）・`.de-infobar`（携帯の説明帯）・`.de-solobar`。図の欄（`.de-viewport`）が画面いっぱいになる。
- **ツアーの吹き出し（`.de-tourbar`）とホバーの吹き出しは出る**。§158 の `tourStep`・`de:tourstep`・`zoom` はそのまま使える。
- **テーマはライト固定**（図・プロジェクト・端末の設定より優先）。
- `embed` が無いときは何も変わらない（今ある図の見た目は同じ）。
- 実装: `src/editor.js`（`this.embed`・ルートに `.de-embed`・`resolveTheme`）、`src/theme.css`（`.de-embed` の隠す規則）。
- 検査: `verify.mjs` の §159（1100×700。隠れる 5 つ・図の幅・吹き出し・ライト／無いときは dark のまま）。

## §160 シーケンス図の状態の札（kind: "state"）— 2026-11-30

> 「宛先の呼び鈴」のような状態を登場者の箱にしていた。登場者は主語になって動けるもの（人・AI）だけにし、状態は縦の線の上に書く（UML の state invariant）。

```json
"edges": [ { "id": "m1", "from": "lead", "to": "worker", "label": "依頼を書く" },
           { "id": "s1", "kind": "state", "on": "worker", "label": "open", "sublabel": "依頼ファイル" } ]
```

- **書き方**: `edges` に `{ "kind": "state", "on": <登場者 id>, "label": <状態> }`。2 行目 `sublabel` に、どの対象の状態か（例: 依頼ファイル）を書ける。`style.accent` でアクセントの枠。`groups` の場面にやりとりと同じく入れられる。
- **描き方**: やりとりと同じく配列の順に上から 1 段を使い、その高さで登場者の縦の線の上に**角丸の札**（名前の字＝やりとりと同じ 0.85 倍・2 行目は小さく）。矢印は描かない。札は自分の列の幅に収める（足りなければ列の幅を広げる）。
- **ほかの図**: `from`・`to` が無ければ `on` を入れるので、検査は通り、シーケンス図以外では「自分から自分」の線として扱う。
- 状態の札が無い図は何も変わらない（今のシーケンス図の絵は同じ）。
- 実装: `src/model.js` の `stateEdge`・`src/sequence.js`・`src/renderers/flat_svg.js`（`layoutSequence`・`renderSequence`）・`src/theme.css`（`.de-seq-state`）。
- 検査: `verification/sequence.test.mjs` の §160（4 件）。

## §161 シーケンス図: 登場者の行を画面の上に残す・場面は帯 1 本 — 2026-12-01

> 長いシーケンス図を下へ送ると、登場者の箱が画面の外へ出て、どの縦の線が誰か分からなくなった。

- **画面（図ツール・埋め込み）**: `layout.algorithm: "sequence"` の図で、登場者の箱の行が画面の上より上へ出るときは、行ごと画面の上（6px 下）に貼り付く。貼り付いている間だけ、行の後ろに紙の色の帯を敷いて下の線・字を隠す。横には今までどおり動く。図の下端より下へは行かない。
- 貼り付いた箱も押せば選べる（当たり判定も同じだけずらす）。
- **書き出し（`bin/svg.mjs`）と、送っていない画面の絵は変わらない**（帯は見えない）。載せるページで残したいときは、ページ側で登場者の行を写して上に貼る。
- 手置きのシーケンス図（座標を書いた箱の図）は対象外。§152 の型で書けば効く。
- **場面は横いっぱいの帯 1 本**（ユーザー指示「今のダッシュボードの形が見やすい」。§152 の「枠で囲む」を置き換え）: 登場者の箱と同じ角丸の枠・名前と同じ字の太字で、帯は縦の線を隠す。やりとりは帯の下に並べ、囲まない。見出しは帯の真ん中に 1 つ（`layout.width` を書いた図だけ、その幅ごとに左から繰り返す）。
- **やりとりの字は線の上の札**（ダッシュボードと同じ角丸・細い枠・字間 .12em。§152 の「札に入れず矢印の上」を置き換え）。自分から自分へは輪の右に札。書き出しも同じ絵になる。
- 図ツールの形の基本は、ダッシュボードの手置きのシーケンス図（ユーザー指示 2026-12-01「今のダッシュボードを基本に」）。
- 実装: `src/sequence.js`（帯）・`src/renderers/flat_svg.js` の `stickSequenceHead`（`applyView` のたびに呼ぶ）・`renderSequence`（登場者を `.de-seq-headrow` にまとめる）、`src/theme.css`（`.de-seq-band`）。
- 検査: `verify.mjs` の §161（携帯の幅で下へ送る・箱が画面の上に残る・押して選べる・送らなければ帯は出ない）・`sequence.test.mjs`（場面の帯の位置と見出し）。

## §162 メモの表示（?memo=1: 描く道具と保存だけ）— 2026-12-14

> どの画面からでも、人が手で図を描いて AI に渡したい。図ツールは開きにくく、メニューと左右の窓が多い（計画シート memo_pad_20261214）。
> 新しいアプリは作らない。§157 の白紙・ペンに、軽い画面と保存を足す。**図の形は増やさない**（ink と基本図形だけ）。

- **URL に `?memo=1`**（または `new DiagramEditor(root, { memo: true })` と `startMemo()`）で、次を出さない: `.de-header`・`.de-sidebar`・`.de-hsplit`・`.de-jsonpanel`・`.de-status`・`.de-infobar`・`.de-solobar`。白紙（§157）で開き、テーマはライト固定。地は資料の発表ビューと同じ 1 色（光のむら・方眼は出さない）。`?src=` があればその図を開いて続きを描く。
- **道具の列（上・`.de-memobar`）**: 選ぶ・ペン・直線・矢印・図形・文字・つなぐ線・消しゴム・画像・AI に頼む（§163 で図形を 1 つの窓にまとめ、つなぐ線と画像を足した。AI に頼むは §165）。戻す・やり直す・消すは下の列。アイコンは図ツールと同じ線の絵（24 の枠・線の太さ 1.8）。
  - 直線と矢印も **`type: "ink"`** で残す（直線は 2 点、矢印は矢じりまでひと筆の 5 点）。新しい種類・新しい欄は作らない。
  - 丸・三角・四角・文字は基本図形（§52）。メモでは中を塗らず（`style.fill: "transparent"`）、つなぐ点（`ports`）を付けない。置いたら道具は「選ぶ」に戻る。
  - 消しゴムは、押したまま なぞった線・図形を 1 つずつ消す（線の一部だけは消さない。スライドの枠は消えない）。離すまでが「戻す」1 回分。
- **スライドの枠**: いつも `id: "slide"` の四角（960×540・白）をいちばん下に置いて開く（`?bg=` は前の版の指定で、読まない）。掴めない・選べない（下敷き）。図に残るので、AI は枠の中の位置を読める。
- **保存（下・`.de-memofoot`）**: 題は自動（「手描きメモ 日付 時刻」。題の欄は無い）。250 KB を超えると保存しない。受け口が無い・失敗したときはコピー。
  - **IDEA へ**: 題・`宛先: <?to= の値。既定は idea>`・絵（```svg）・図の JSON（```json）を 1 通にして `window.lifeReply.send(text, { kind: "idea", sheet: "ideas" })`。
  - **このスライドへ**（`?to=page:<正本のパス>#<スライドの id>` で開いたときだけ、IDEA への保存と並べて出す）: ページの直しと同じ道で資料の担当へ届ける。1 つ目の ```json に `{ "page": "<正本>", "items": [{ "kind": "memo", "slide": "<id>", "title": "<題>" }] }`、続けて絵と図を入れ、`window.lifeReply.send(text, { kind: "page-edit", filename: "page-edit_<資料の名前>.md" })`。
- **携帯**: 幅 560px 以下（縦）は道具 9 つを 1 行に等分し、下の列は 閉じる・コピーを絵、保存を短い字にして 1 行に収める。横向きで高さ 500px 以下は、道具を左の縦 2 列・下の列を右の縦 1 列にして、まん中を描く場所にする。描く場所の大きさが変わるたびに枠を合わせ直す（`fit`）。
- **画像をコピー**: 図を PNG にしてクリップボードへ（使えない端末ではファイル）。チャットにそのまま貼れる。
- **開き方**: 入口（`memo.js`）は新しいタブで開く。保存できたら自分のタブを閉じ、元のページへ戻る。「閉じる」も同じ。入口は図ツールの本体（`index.html?memo=1`）を先読みしておき、行き先は `#to=` で渡す（先読みと同じ URL になり、押してから開くまでが短い）。`?to=` でも同じに読む。
- **元のページへの知らせ**: 開いた元（別タブなら `window.opener`、iframe なら親。同じオリジンだけ）へ `postMessage({ type: "de:memo", event: "saved" | "copied" | "close", title, to, where })`（`where` は `idea` か `page`）。
- `memo` が無いときは何も変わらない。
- 実装: `src/editor.js`（`startMemo`・`buildMemoBar`・`setMemoTool`・`penPoints`・`eraseAt`・`setMemoSlide`・`saveMemo`・`copyMemoImage`）、`src/theme.css`（`.de-memo`）、`src/memo_launcher.js`（入口）、`build.mjs`（`?memo`・`?to`）。
- 検査: `verify.mjs` の §162（開いた姿・線の形・枠が動かない・消しゴム・保存の中身・保存先 2 つ）。

## §163 メモの道具を PowerPoint 並みに（選んだものの帯・回す・グループ・吹き出し）— 2026-12-16

> 人が使ってみた: 箱の上に「文字」の道具で字を置くと別の部品になり、箱を動かすと字が置いていかれる。色・太さ・重なり・整列・つなぐ線が無く、描きたい図が描けない（計画シート memo_pad2_20261216。既製の部品は React や鍵が要り、1 枚の HTML に入らないので、図ツールを強くする）。

- **箱の字**: メモで「文字」の道具を持って箱（スライドの枠・手描き線・画像・文字 以外）を押すと、新しい文字を置かず、その箱の字を書く（`label`）。箱を動かすと字も動く。何もない所を押したときは今までどおり文字を置く。携帯は箱を 2 回続けて押すと字を書ける。
- **図形の窓**: 道具「図形」を押すと窓が開く: 四角・角丸・丸・三角・ひし形・吹き出し・円柱。選んでから描く場所を押すと置く。
- **`type: "callout"`（吹き出し）** を基本図形に足す。上 78% が四角で、左下にしっぽ。字は四角の中央。
- **つなぐ線**: 道具「つなぐ線」を持ち、元の箱 → 先の箱の順に押す。まっすぐな矢印の線（`edges` の `kind: "straight"`・`arrowEnd: "arrow"`）で、箱を動かすと線がついてくる。スライドの枠（`id: "slide"`）は線より先に描くので、線は枠の上に見える。
- **画像**: 道具「画像」で端末の絵を選んで置く（§157 の `type: "image"`）。
- **選んだものの帯（`.de-memosel`）**: 箱・線を選んでいる間だけ描く場所の上に出る。線の色・塗り・線の太さ・字の大きさ（`style.stroke`・`fill`・`strokeWidth`・`fontSize`・`textColor`）、複製、前へ・後ろへ（`nodes` の並び。スライドの枠はいつもいちばん下）、回す、グループ、そろえる・等間隔（2 つ以上を選んだとき）。
- **`node.rotate`（度・時計回り・省略は 0）**: 箱をその中心で回して描く。当たり判定と大きさのつまみも一緒に回る。帯の「回す」は 15° ずつ。線のつなぎ先は回す前の四角で計算する（回した箱の角には付かない）。2D の絵だけに効く。
- **`node.group`（文字列・省略可）**: 同じ値の箱は 1 つを選ぶと全部が選ばれ、一緒に動く。枠（`groups`）とは別で、絵には出ない。帯の「グループ」で付ける・外す。
- つまみ: メモでは、画面で小さく見える箱は大きさのつまみも小さくする（箱が隠れない）。メモでは箱の種類の小窓（`.de-tip`）を出さない。
- `memo` が無いときに変わるのは、`rotate` を持つ箱が回って描かれること・`callout` が描けること・`id: "slide"` の箱を線より先に描くことだけ。
- 実装: `src/editor.js`（`buildMemoSel`・`memoShapePop`・`memoStyle`・`memoOrder`・`memoRotate`・`memoGroup`・`memoAlign`・`unrotatePoint`）、`src/renderers/flat_svg.js`（`rotate`・`callout`）、`src/theme.css`（`.de-memosel`・`.de-memo-pop`）。
- 検査: `verify.mjs` の §163（箱の字が箱と動く・図形の窓・つなぐ線・色と太さ・回す・複製と重なり・グループ・そろえる・保存した絵・携帯の帯）。

## §164 メモの続きを描く（`re`）・入口の行き先を自動で決める（`data-to="auto"`）— 2026-12-16

> 保存したメモに戻って描き足せなかった（重い図ツールで開き、錠が掛かり、保存すると別の 1 枚になる）。説明ページの中の資料（発表・確認ビュー）には ✏ が出ていなかった（計画シート memo_pad2_20261216）。

- **続きを描く**: `?memo=1&src=<前のメモの図の JSON>#to=idea&re=<前のメモの名前>` で開く。メモの表示のまま前の図を読み、錠を外して（設定は残さない）すぐ描ける。スライドの枠は足さない（前の図にある）。
  - `re` は `YYYY-MM-DD_HHMMSS` の形だけを受ける（ほかは捨てる）。`?re=` でも `#re=` でもよい。
  - IDEA への保存は、本文の `宛先:` の次に **`続き: <re>`** の 1 行を入れる。受け取る側（道具の取り込み）は、その名前のメモがあれば新しい 1 件にせず絵と図を書き換える。無ければ新しい 1 件として扱う。
- **入口（`memo.js`）の `data-to="auto"`**: ページに編集の部品の設定（`<script id="tz-edit">` の `page`）があり、それが `deck.json` なら行き先を `page:<その正本>`（見えているスライドの id を後ろに付ける）にする。ファイル名が `present.html` のときは ✏ を下から 56px に上げる（ページ送りの帯と重ねない）。設定が無いページは `idea`。置いてある HTML へ後から 1 行で差し込むための指定。
- 実装: `src/editor.js`（`startMemo` の `re`・`saveMemo`）、`build.mjs`、`src/memo_launcher.js`。
- 検査: `verify.mjs` の §164（続きを開いて描き足して送る・`re` の形・入口の自動決め。見本は `verification/fixtures/memo_idea.json`・`memo_host/`）。

## §165 メモで AI に頼む（💬・薄い案を見てから入れる）— 2026-12-16

> 言葉で AI に図の下書きを描かせ、人が描き足し、一部だけまた AI に頼む、の往復をメモの中でしたい（計画シート memo_pad2_20261216）。

- **道具 `memo-ai`（💬）**: メモの道具の列の最後。押すと左下に窓が開く: 頼みを書く欄・「頼む」。部品を選んでいるときは「選んだ N 個について頼む」と出て、AI が消してよいのは選んだ部品だけ。
- **頼み方**: 配信側が `window.lifeReply.draw` を差し込んでいれば `draw({ say, nodes, edges, selected })`（Promise）を呼ぶ。図ツールは有無を見るだけで、送り先も鍵も知らない。
  - 渡すもの: `say`（頼み）・`nodes`（スライドの枠を除く今の部品の `id`・`type`・`label`・`x`・`y`・`w`・`h`・`rotate`。手描き線の点と画像の中身は送らない）・`edges`（`from`・`to`）・`selected`（選んだ部品の id）。
  - 返るもの: `{ ok: true, note, nodes, edges, remove }`。`nodes` は足す箱（`type` は rect・rounded・ellipse・triangle・diamond・callout・db・text。`fill`・`stroke` は `#rrggbb` か空）、`edges` は足す矢印、`remove` は消す部品の id。断られたときは `{ ok: false, error, message }`。
- **薄い案 → 入れる／やめる**: 返事はすぐ図に入れず、足す部品を薄く（消す部品はもっと薄く）重ねて見せる。「入れる」で濃くして 1 回の取り消しで戻せる形で入れ、足した部品を選ぶ（そのまま動かせる）。「やめる」で案を消す。決めないまま保存すると案は捨てる。
- **返事の確かめ**: 知らない形・今ある id と同じ id・スライドの外（中へ寄せる）・知らない id や手描き線への矢印・選んでいない部品を消す指示は落とす。
- **「AI に送る」道**（`draw` が無い・鍵が無いが、`window.lifeReply.send` と `window.lifeReply.drawn` がある所）: 頼みをページの直しと同じ形で送る。`send(text, { kind: "page-edit", filename: "page-edit_memo-ai.md" })`。本文の 1 つ目の ```json は `{ "page": "<資料から開いたメモならその正本。ほかは空>", "items": [{ "kind": "draw", "say": "<頼み>", "slide": "<id>" }] }`、2 つ目は上の `{ say, nodes, edges, selected }`。返ってきた `path` を覚え（端末にも残す）、15 秒おきに `drawn(path)` を呼ぶ: `{ ok: true, pending: true }` の間は待ち、`{ ok: true, note, nodes, edges, remove }` が返ったら薄い案にする（40 分で打ち切り）。待っている間は描き続けられ、メモを開き直しても続きから待つ。
  - **急かす**: 待っている間だけ出るボタン。`items: [{ "kind": "nudge", "record": "<path>" }]` の 1 通を同じ形で送る（1 分に 1 回まで）。受け取る側は担当を起こし直す。
- **受け口が無い所**（上のどれも無い・入れない）: 依頼文（頼み・今の図・返事の形）をコピーし、AI のチャットに貼ってもらう。返事の JSON を窓の欄に貼ると同じように薄い案になる。
- 実装: `src/editor.js`（`memoAiToggle`・`memoAiSend`・`memoAiClean`・`memoAiPreview`・`memoAiSettle`）、`src/theme.css`（`.de-memo-ai`）。
- 検査: `verify.mjs` の §165（偽の `draw` で 頼む→薄い案→入れる／やめる・選んだ部品だけ消せる・「AI に送る」道で送る→待つ→急かす→薄い案・受け口が無いときのコピーと貼り付け）。

## §166 画面の型をそろえる（左ペインの反転色・2D は無地・3D の格子と軸・メモの左ペイン・「← 1 つ上へ」）— 2026-12-19

> ダッシュボードと常駐レポートの型（左に反転色のペイン・狭い画面は上の帯・いちばん上に「← 1 つ上の画面」）に、図ツールとメモをそろえる（計画シート ui_unify_20261220）。§110〜§121 の地（灰のグラデーション・副光）は、この節で無地に変更した。

- **左ペインは反転色**: 地 `#0e1a15`・字 `#dfe7e2`・2 段目 `#1a2b24`・小見出し `#8fa39a`・選択の線と戻る `#7fd1ae`・ボタンの差し色 `#1f4d3a`。`.de-sidebar` の色変数を暗い値に差し替えるので、タブ・検索欄・木の行・＋ボタン・スクロールバーは変数のまま読める。選んだ行は左に緑の線。◐（ダーク）でも同じ暗い地。右のペイン（プロパティ）は明るいまま。
  - 浮かぶパネル（▣）のときも左は固定ペイン（`left:0; top:0; 高さ 100%`）にして、上のツールバー（§100）と L 字につなぐ。下へ消えるマスク（§98）と字の縁取り（§97）は外す。右はこれまでどおり浮かぶ（3D の間だけ、後ろの格子で字が読みにくくならないよう地を薄く敷く）。
  - 図を収める幅（`floatInsets`）は、左ペインの幅＋ 12px の余白。
- **2D の地は無地**: `--de-stage` は白（`#fff`）、ダークは `#1b1c1e`。灰のグラデーション・副光（§110〜§121）はやめた。枠・点線の枠は今までどおり（枠の面だけ白地に合わせて薄い灰 `#eef0f1`）。
- **3D（STL・CAD）の床の格子と軸**（`src/stl_view.js` の `buildGrid`・`buildAxisGizmo`）:
  - 床は模型の最下面。細線 10 mm・太線 100 mm（以降 1 m・10 m と 10 倍ずつ）。線の濃さは画面の 1 画素あたりの長さで決める（寄っても引いても線がつぶれず、遠くは薄く消える）。地は明るい無地が既定。◐ で暗い地・明るい線。
  - 画面の左下（左ペインの右）に小さな XYZ 軸（X 赤・Y 緑・Z 青）。本体と同じ向きで回る。
  - 図の 3D 投影（`src/renderers/webgl_three.js`）も、地は `--de-stage` の無地にし、一番下の段の下に床の格子（100px ごと）を置く。Fit・クリックには効かない（内容の外）。
- **手描きメモ（§162・§163）の左ペイン**: 幅 900px 以上かつ高さ 501px 以上では、道具と保存を **1 本の反転色の左ペイン（幅 112px）**にまとめる。いちばん上に「← 戻る」（＝閉じる。`data-role="memo-close"` のまま）、道具は 2 列（選んだ道具は緑の枠＋差し色の地）、下に「IDEA へ保存」「このスライドへ保存」（差し色の地・白字。明るい緑はやめた）。描く面は右に広い。
  - DOM は変えない。`.de-memobar` / `.de-memofoot` を `display: contents` にして、ボタンを `.de-app` の格子へ直接並べる。
  - **幅 900px 未満・携帯の縦横は今までどおり**（縦＝道具 9 つ 1 行・横＝左右の縦の列。§162）。保存の色だけは全幅で差し色にそろえた。
- **「← 1 つ上へ」**: URL に `back=<URL>`（相対でもよい。`http`・`https`・`file` だけ）があれば、図ツールの左ペインのいちばん上にリンクを出す（`data-role="back-link"`）。無ければ出さない。既存の ←（前の図へ戻る）とは別物。
- 実装: `src/theme.css`（末尾の §166）、`src/editor.js`（`backUrl`・`buildSidebar`・`buildMemoBar`・`floatInsets`）、`src/stl_view.js`、`src/renderers/webgl_three.js`。
- 検査: `verify.mjs` の §166（左ペインが暗い・上のツールバーと L 字・2D が無地・メモの左ペイン・`back` のリンク）。
