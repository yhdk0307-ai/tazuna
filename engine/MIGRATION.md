# MIGRATION — 既存システム/ダイアグラムの移管マニュアル（AI・人間両向け）

既存の図（Mermaid / draw.io / PlantUML / Visio / PowerPoint / 手描き / Excel 構成表 / スクリーンショット）を
本エンジンの JSON へ移管するための正典。**人間はワークフローを、AI は抽出プロトコルとプロンプトを参照する。**

- モデル契約: `schema/diagram.schema.json` / `schema/project.schema.json`
- 実例: `examples/`（acc_sab=精密2D / foundry_ontology=積層 / drilldown_project=複数図+リンク）

---

## Part 1 — 人間向け: 移管ワークフロー

### 手順（1図あたり 15〜60分）

1. **棚卸し**: 元図から「箱（ノード）」「線（エッジ）」「囲み（グループ）」「層（レイヤ）」を書き出す。
   曖昧な線（意味不明の関連）はこの段階で捨てるか association にする
2. **ノード表を作る**: `ID / ラベル / 種類(type) / アイコン / 所属グループ / 層` の表。ID は英数 snake_case
3. **座標戦略（列グリッド法）**: 論理的な段（層・工程・責務）を**列**に、同段内の要素を**行**に並べる。
   1 列 = x 200〜250px 刻み、1 行 = y 100〜150px 刻み、grid 20 の倍数。フローは左→右 / 上→下
4. **エッジ**: `from/to`（精密にしたい所だけ `nodeId:portId`）+ 意味（`preset`）+ ラベル
5. **AI に変換を依頼**（Part 2 のプロンプトを使用）または手書き
6. **エディタで仕上げ**: `editor.html` に読み込み → ドラッグで位置調整 → waypoint で配線矯正 →
   ピッカーでアイコン → JSON パネルの結果を保存（この JSON が新しい正）

### 複数図への分割基準

- 1 図 25 ノード超 → 分割を検討。「全体像（iso/webgl の積層）+ 詳細（flat）」構成にし、
  親図のノードに `link` を張ってドリルダウンにする（project.schema.json）
- entry はいちばん抽象度が高い図に

### 仕上げチェックリスト（人間・AI 共通）

- [ ] ID がプロジェクト内で一意 / 参照切れ 0（エディタのステータスバーにエラーが出ない）
- [ ] ラベルがノードからはみ出さない（はみ出す→ w を広げるか改行）
- [ ] エッジラベルのピル同士が重ならない（重なる→ ノード間隔を広げる or waypoint）
- [ ] accent は全体の 2〜3 割まで（主役のフローだけ）
- [ ] 意味のある線に preset が付いている（見た目でなく意味で選ぶ）
- [ ] iso/webgl にする図は layers + platform グループが設計されている

---

## Part 2 — AI 向け: 変換プロトコル

### 移管プロンプトテンプレート（そのままコピーして使用）

```
以下の既存ダイアグラム/システム記述を、diagram-engine の JSON に変換してください。

## 契約
- スキーマ: tools/tazuna/engine/schema/diagram.schema.json に準拠（複数図なら project.schema.json）
- 座標は明示必須。grid=20 の倍数。キャンバスは内容に応じて 800×600〜1600×1000
- ノード: id(英数snake_case・一意) / type(block|function|actor|db|server|device|note|pictogram) /
  label / icon / x,y,w,h / ports(精密結線が要る辺のみ)
- エッジ: id / from / to / label / preset(意味があるとき: flow|dependency|generalization|realization|
  composition|aggregation|association|signal|bus|item-flow) / kind(orthogonal|straight)
- 強調 style.accent は主要フローのみ（全体の2〜3割まで）
- アイコンは 409 種のレジストリ名（icons.js）。分からなければ省略してよい

## レイアウト規則
- 列グリッド法: 論理的な段を x=80,320,560,800… の列に、同段内は y=80,200,320… の行に
- フロー方向は左→右。戻り線は waypoints で下を回す
- グループ(container)は先に配置し、メンバーはその内側に 40px 以上の余白で

## 入力
[ここに元図/記述を貼る]

## 出力
JSON のみをコードブロックで。コメント・省略記号は不可（そのまま貼って動くこと）
```

### 入力形式別の抽出プロトコル

| 入力 | 抽出手順 |
|---|---|
| **Mermaid** (flowchart/graph) | ノード=宣言順に列グリッドへ。`A-->B`→edge。`subgraph`→group。方向(TD/LR)を座標軸に反映。スタイル情報は捨てる |
| **PlantUML** (component/class) | class→block、interface→function+triangle-open、`--|>`→generalization、`*--`→composition、`o--`→aggregation、`..>`→dependency |
| **draw.io XML** | `<mxCell vertex="1">`→ノード（geometry の x,y,w,h を**そのまま流用**し grid=20 に丸める）、`edge="1"`→エッジ（source/target 属性）。style 属性から形状を type に写像 |
| **Excel/CSV 構成表** | 行→ノード。列（分類/層/親）→ layer・group。関連列（依存先など）→ エッジ。座標は列グリッド法で自動割付 |
| **画像・スクショ・手描き** | ①箱と文字を全て列挙（読めない字は [?] で確認を取る）②相対位置から列/行を推定 ③線の種類（実線/破線/矢印形状）から preset を推定 ④**必ず「元図で不明瞭な点」を列挙してユーザーに確認** |
| **Visio/PowerPoint** | 可能なら draw.io 経由か画像化して上記に帰着 |

### 座標割付アルゴリズム指針

1. トポロジカルソートで「段」を決める（依存の向き → 左→右）
2. 段内は接続の多い順に中央から配置（交差削減）
3. ノード寸法: ラベル長 × 7px + 40（min 120）× 高さ 60〜100（ポート数で増やす）
4. group がある場合: group 単位で列を割り、内部で再帰的に同じ規則

### 検証ループ（AI が図を描いた後に必ず行う）

1. エディタ（またはヘッドレスブラウザ）で描画し**スクリーンショットを確認**する
2. チェック: ノード重なり / ラベルはみ出し / エッジラベル衝突 / 意図しない線の交差
3. 問題があれば **JSON の座標を修正して再描画**（レイアウトの微調整に再生成は使わない）
4. Part 1 のチェックリストを通す

### 変換の設計判断（迷ったら）

- 元図の「見た目の忠実再現」より「意味の保存」を優先する。装飾・色は捨て、意味は preset に写す
- 元図が汚い場合は列グリッド法で**再レイアウトする**（座標流用は draw.io 等の座標が既に良い場合のみ）
- 巨大図は分割してプロジェクト化（親に link）。1 図 25 ノード以内を目安に

---

## Part 3 — 移管先の運用

- 開発: `editor.html`（またはリリース済み dist）で編集。プロジェクトは Project ⬇/読込 + 自動保存
- 配布: `node build.mjs --release project.json` → 閲覧専用の単一 HTML（JSON 変更不可・3D 回転可）
- 差分管理: JSON を git 管理する（テキストなので diff が読める）。図の変更 = JSON の変更

---

## Part 4 — スキーマ移行: `entities`/`relations` → `graph.nodes`/`graph.edges`（2026-09-13・G1）

`GRAPH_CONTRACT.md` §1/§2 に従い、**データは全部 graph・図は graph に対する選べる投影（view）**へ反転した。

### 何が変わったか

| 旧 | 新 | 備考 |
|---|---|---|
| `entities[]` | `graph.nodes[]` | **形は同一・改名のみ** |
| `relations[]` | `graph.edges[]` | 同上（`from`/`to` は graph ノードID） |
| — | `diagrams[].select{}` | graph からの絞り込み（任意） |
| — | `diagrams[].layout{}` | 自動配置（任意） |

- **読み込み**: 旧 `entities`/`relations` キーはそのまま受理され、ロード時に `graph.*` へ畳まれる。
  既存 JSON は**書き換え不要**（`graph.*` と旧キーが両方あれば `graph.*` が正・id 重複は先勝ち）。
- **保存**: 常に `graph.*` で書き出す（旧キーは出力しない）。つまり**一度開いて保存すれば自動移行**される。
- **in-memory**: `proj.entities` / `proj.relations` は `proj.graph.nodes` / `proj.graph.edges` への
  **同一配列参照エイリアス**として残る（既存コードは無改修で動く）。新規コードは `proj.graph.*` を使うこと。
- `graph` が空のプロジェクトは `graph` キー自体を書き出さない（graph を持たない既存 JSON はバイト安定）。

### `select` — 図の中身を graph から導く

```jsonc
"select": { "roots": ["E-root"], "depth": 2,        // parent 階層を 2 段降りる
            "types": ["folder","file"],              // この type だけに絞る（最後に適用）
            "rels": ["contains","imports"],          // この rel のエッジだけ採用
            "neighborsOf": "E-x", "hops": 1 }        // エッジを無向に 1 段辿る
```
- `roots` も `neighborsOf` も無ければ **graph 全ノード**が母集合。両方あれば和集合。
- 合成されたノード/エッジは**派生物**＝`node.id` は graph のID、`entityId`/`relationId` も同値。
  **保存 JSON には出ない**（graph を直せば次回ロードで作り直される＝二重管理しない）。
- **同 id の手置きノードがあれば手置きが勝つ**（x/y・ラベル等の上書き。不足フィールドだけ graph から実体化）。
- `roots`/`neighborsOf` の参照切れは **warning（never error）**。

### `layout` — 位置だけを機械に決めさせる

```jsonc
"layout": { "algorithm": "tree|layered|force|grid|radial|none", "direction": "TB|LR",
            "nodeSep": 40, "rankSep": 90, "seed": 1, "iterations": 300 }
```
- **x/y を持たないノードだけ**に位置が入る（手置き x/y は動かさない）。入れた位置は保存時に剥がされる
  （`__autoPos`）＝レイアウトは毎回再計算。固定したければエディタで x/y を確定させる（Freeze layout）。
- アルゴリズム実装は `src/layout_algos.js`（`layoutGraph(nodes, edges, opts) → Map<id,{x,y}>`）。
  **未搭載でも壊れない**：決定的な格子詰めへ自動フォールバックする。

### 2026-09-15 (G6) 追加フィールド — `expanded` / `tags` / `layerBy` / `layout.node` / `pinned`

```jsonc
"select": { "roots": ["."], "depth": 1,
            "expanded": ["tools", "tools/tazuna/engine"],   // §7.3 この id の「子だけ」を depth を超えて出す（再帰しない）
            "tags": ["layer:DEVELOPMENT"],                    // §7.5 このタグを1つでも持つノードだけ（OR）
            "layerBy": "tag:layer:" },                        // §7.5 layer:XXX タグ → 図の layers[]（iso/webgl の段）
"layout": { "algorithm": "tree", "direction": "LR",
            "node": { "w": 170, "h": 44 } },                   // §7.1 このビューの派生ノードの既定サイズ（省略時 140x60）
"nodes": [ { "id": "n1", "x": 10, "y": 20, "pinned": true } ]   // §7.1 再配置から除外する個別ピン留め
```

- **どれも任意**。無ければ従来通り（既存 JSON はそのまま読めて、バイト安定のまま保存される）。
- `expanded` は**キャンバスの ▸/▾ クリックで更新され、保存される**（＝展開状態を共有・再現できる）。
  閉じると子孫 id も `expanded` から除かれる。`depth` の意味は変えていない。
- `tags`/`layerBy` で合成した `layers[]`・ノードへの layer 割当、`tree|layered` ビューで合成される
  `out`/`in` ポートは**すべて派生物＝保存 JSON には出ない**（graph/overlay 側を直せば作り直される）。
- **`pinned` 以外のノードは、View ▸ Layout の選択と Re-layout で全部置き直される**（§7.1）。
  「Freeze layout で座標を確定した図」も対象＝Freeze は保存に座標を残すだけで、以後の Layout 操作を止めない
  （旧挙動: Freeze 後は何を選んでも動かなかった）。取り消しは Ctrl+Z。

### 2026-09-15 (G7) 追加フィールド — `select.mode:"nested"` / `layout.algorithm:"nested"` + `inner`

```jsonc
"select": { "roots": ["tools"], "depth": 1,
            "mode": "nested",                                  // §7.4 root を「枠」にして子を中に並べる（FFBD/IBD 風）
            "rels": ["contains", "imports", "links"] },
"layout": { "algorithm": "nested", "inner": "layered",         // inner … 各枠の内側の配置（tree|layered|force|grid・既定 layered）
            "direction": "LR", "node": { "w": 170, "h": 44 } },
"groups": [ { "id": "g1", "members": ["a", "b"], "pad": 32 } ]  // §7.4 members から矩形を計算するときの余白（省略時はレンダラ既定）
```

- **どれも任意**。`mode` が無ければ従来通りの平置き（既存 JSON はバイト安定のまま）。
- `mode:"nested"` のビューでは:
  - **表示中の子を持つ派生ノードは「箱」ではなく `container` グループ（枠）になる**。子（＝depth と
    `expanded` で出ているノード）がその中に `layout.inner` で並ぶ。子を持たない root は素のブロックのまま。
  - **子を持つブロックには `link:"view~<nodeId>"` が自動で付く**。クリック（編集モードは Alt+クリック）で
    **その場で仮想ビューを生成**して 1 段潜る（`select:{roots:[nodeId],depth:1,mode:"nested",rels:同じ}`・
    `layout` も引き継ぐ）。戻るのは ← ／パンくず。**仮想ビューは VIEWS ツリーに出ず、保存もされない**
    （＝ビューを事前に何百個も作らない）。その中で**ドラッグなど手を入れた時点で実ビューへ昇格**し、保存に残る。
  - **`contains` 以外のエッジは「異なるブロックの子孫どうし」を 1 本へ集約**して
    `label:"<rel> ×N"`（`props.count` / `props.samples[]`）で描く。ブロック内に閉じるエッジ・
    表示外へ出るエッジは描かない。両端が直接表示されている組は通常どおり 1 本ずつ描く。
- **合成される container グループ・`view~` リンク・集約エッジは全部派生物＝保存 JSON には出ない**
  （graph と `select` から毎回作り直される）。`groups[].pad` だけは手置きグループでも使える普通のフィールド。
- 抽出器 (`bin/extract.mjs`) の既定ビューに **`nested`（"Nested (drill-down)"）が加わった**。
  既存の `dir` / `imports` / rel ごとのビューは不変。再抽出すれば自動で付く。
- パンくず（ヘッダ左上）が **プロジェクト › 降りてきた図… › 現在の図** の全経路を出すようになった。

### 2026-09-16 (G11) 追加フィールド — `props.description*`（説明の三層）／`groups[].kind:"container"` が 2.5D/3D でも描かれる

```jsonc
// graph.nodes[].props（生成側＝抽出器が毎回作り直す）— GRAPH_CONTRACT.md §9
"props": { "description": "extract.mjs — G3: リポジトリ graph 抽出器",
           "descriptionSource": "source",        // source | ai | human（source だけが生成 graph に入る）
           "descriptionBasis": "3f9a1c2d" }      // 取得元テキストの短ハッシュ（sha1 先頭 8 桁）

// overlay 側（人 / AI の説明。再抽出しても消えない）
"nodes": [ { "id": "outputs", "props": { "description": "…", "descriptionSource": "ai",
                                          "descriptionBasis": "3f9a1c2d" } } ]
// → 抽出器は現在の basis と突き合わせ、食い違えば生成 graph 側に "descriptionStale": true を立てる
//    （overlay ファイルは絶対に書き換えない）

// groups[]（ビュー）— §10
"groups": [ { "id": "frame_sample", "kind": "container", "label": "sample", "pad": 110,
              "members": ["claude_md", "…", "viewer"] } ]
```

- **どれも任意**。`--no-descriptions` を付ければ収集ごと飛ばせる（既存の出力からキーが消えるだけで他は不変）。
- **既存 JSON への影響**: `props.description` を持っていたノードは**overlay 側が勝つ**ので文面は変わらない。
  ただし overlay が説明を持ち込んだノードからは生成側の `descriptionSource:"source"` / `descriptionBasis` が外れる
  （人 / AI の文に「抽出」バッジが付かないようにするため）。鮮度（⚠）を効かせたい説明には
  overlay 側に `descriptionSource` と `descriptionBasis` を自分で書く。現在の basis は抽出時の stderr が教える。
- **`kind:"container"` のグループは iso / webgl でも描かれるようになった**（従来 flat のみ）。
  高さを持たない「接地面の輪郭（枠線のみ）」＋小さなラベルで、`platform`（実体のある段）とは見た目も役割も別。
  **container はレイヤ遷移の対象にならない**（プレートのクリック → 単層ページは不変）。
  2.5D/3D の図に既に container を置いていた場合、これまで描かれなかった枠が**新たに見えるようになる**。
- webgl の **Fit** が「bbox 対角 × 0.85」から「8 隅が画角に入る最小距離」に変わった（横に広い図が切れなくなる）。
- インスペクタの説明欄が長文でも折り返すようになった（`.de-jsonpanel textarea` の white-space が
  同パネルのインスペクタへ漏れていたのを、JSON タブ配下だけに絞った）。保存形式には影響しない。

### 手で移行するなら（任意）

1. `"entities":` → `"graph": { "nodes":` 、`"relations":` → `"edges":` へ入れ子を1段作る
2. `node.entityId` / `edge.relationId` は**そのまま**（参照キー名は据え置き）
3. エディタで開いて「Project ⬇」で保存し直せば同じ結果になる（こちらが確実）

### 2026-09-16 (G12-A) 追加ファイル — 対話層 P1（`*.proposals.json` / `*.decisions.json` / `bin/apply.mjs`）

**既存 JSON の形式は 1 バイトも変わらない**（提案・判定は別ファイル・純粋な追加機能で、提案/判定ファイルが
無くてもツールは完全に従来どおり動く）。追加されたのは往復の 3 コマンドだけ:

```bash
# ① AI が書く: overlay.proposals.json（§11.1 の 7 op 語彙＋questions）
# ② 人が判定: File ▸ Open proposals… → 左下 PROPOSALS タブ → ✓/✗＋却下理由 → Export decisions ⬇
node bin/apply.mjs --overlay overlay.json --proposals overlay.proposals.json \
                   --decisions overlay.decisions.json --graph graph.json   # ③ 受理分だけ overlay へ
node bin/extract.mjs <repo> --rules <your_rules>.json --overlay overlay.json --out graph.json
```

- `bin/apply.mjs` は **overlay 以外を書かない**・**冪等**（2 回流してもバイト同一）・参照切れは exit 0 の警告。
  既存 overlay の**インデントと末尾改行は保たれる**ので、初回適用でも差分は実際に変わった行だけになる。
- §7.5 のマージ実装は `bin/overlay_merge.mjs` へ一本化した（`extract.mjs` はそこから import するだけ）。
  **出力は完全に従来どおり**（構造図の再抽出の差分は新ファイル 1 件分のみ）。
- ブラウザは提案を読んで判定を記録するだけで、**プロジェクト JSON も overlay も書き換えない**（§11.5）。
  判定は `localStorage['de-proposal-verdicts']`（キー: 提案ファイル名 :: 提案 id）に残るだけ。
- `set-tags` の `remove` と `remove-edge` は **overlay 自身のエントリにしか効かない**（§7.5 の tags は和集合、
  edges/diagrams は再生成）。生成側のものを消そうとすると apply が warning を出す ― 消すには `bin/rules` を直す。

### 2026-09-16 (G13) 文字サイズの引き上げ・ペインの可変/折りたたみ・誤テキスト選択の停止

**保存形式（project JSON）の意味は変わらない**。変わるのは既定値 1 つと、端末に残る表示設定だけ。

- **`bin/extract.mjs` の既定ビュー `layout.node.h` が 44 → 50**（ラベル基準 13px → **15px**、
  サブラベル 10px → 11px に合わせて 2 行が収まる高さへ）。**再抽出すると既定ビューの 4 箇所が
  `"h": 50` に変わる**（構造図 JSON の実差分はこの 4 行 ＋ ファイルサイズだけ）。
  既存の手書き JSON は `layout.node` に書いた値がそのまま勝つので**影響なし**。ただし
  `h < 40 × 文字倍率` の箱ではサブラベル（親パス）が描かれず `<title>` へ回るので、
  44 のまま使い続けたい図は「大」以上にすると親パスがツールチップへ移る。
- **派生ノードの自動幅が `Math.round` → `Math.ceil`**（上限 2.2×w は従来どおり）。必要幅 239.4px を
  239 へ切り下げて「幅は足りているのに … で省略される」ズレを潰した。**箱が最大 1px 広くなる**ことがある。
- **`textWidthPx(text, fontPx?)` に第 2 引数が増えた**（既定＝現在のフォントサイズ）。
  13px 固定の定数（ASCII 7.2 / CJK 13）は**比**として残り、`setNodeFontPx()` で尺度が動く。
  外から `textWidthPx` を呼んでいるコードは引数を足さなければ従来どおり（値は 15px 基準になる）。
- **端末に残る設定（localStorage）が 3 つ増えた**: `de-textscale`（0.85/1/1.2/1.45）・
  `de-leftw` / `de-rightw`（ペイン幅 px）・`de-rails`（ペインの折りたたみ）。
  どれも**プロジェクト JSON には入らない**（図の見た目は端末の好み、データではない）。
- **Help メニューの項目名が `Manual（操作説明）` → `使い方（Manual）`**。モーダルの
  `data-role="manual"` と `.de-modal-body` は据え置き（既存の検証はそのまま通る）。
- CSS: `.de-node-label` / `.de-node-sublabel` / `.de-edge-label` の font-size は
  `--de-node-font`（＝`--de-node-font-base × --de-text-scale`）から来る。独自テーマで
  font-size を上書きしていた場合は **`--de-node-font-base` を変える方式へ移す**（幅計算と一致させるため）。

### 2026-09-16 (G14-A) ノードの実体を開く（`project.sourceRoot` / `props.href` / `props.preview`）

**保存形式は 3 つのキーが増えただけ**（いずれも任意・無ければ従来どおり「開く」ボタンが無効になるだけ）。
既存 JSON は 1 バイトも変わらない（`load→normalize→toJSON` のバイト安定は維持）。

| 新しいキー | 置き場所 | 意味 |
|---|---|---|
| `project.sourceRoot` | プロジェクト直下 | `props.path` を解決する配信基点。**著作データ**＝保存でラウンドトリップする。抽出器の `rules.sourceRoot` から入る |
| `props.href` | graph ノード（view の node.props でも可） | 実体の明示 URL。「開く」の最優先。抽出器の `rules.hrefs` / `rules.externals` から入る |
| `props.preview` / `props.previewTruncated` | 同上 | 抽出時に埋めた本文の抜粋（`extract.mjs --preview[=bytes]`）。取得できない場所での最後の砦 |

- **`?root=` は上書き専用で JSON に書かない**。URL パラメータ（例 `index.html?src=g.json&root=../../../`）は
  `setSourceRootOverride()` に入るだけで `project.sourceRoot` を書き換えない。
  authored data を URL で汚すと「開いただけで保存 JSON が変わる」＝ §12.4 のハードゲートを破るため。
- **`props.path` が空文字のノード（抽出器のリポジトリ root）は開けない**（ファイルではないため）。
  外部ノード `~ext/…` は `rules.externals` で `href` が付いて初めて開ける。
- 図ノード側の従来フィールド **`node.href`（インスペクタの「href（外部URL）」）も開き先として受ける**
  （`props.href` が優先）。既存の図で href を書いていたノードは、そのまま「開く」で開けるようになる。
- 表示は拡張子で決まる: `.html/.htm` → サンドボックス iframe（`sandbox="allow-scripts"` のみ）／
  `.svg/.png/.jpg/.jpeg/.gif/.webp` → `<img>`／それ以外 → `<pre>`（同一オリジンを fetch・200KB で打ち切り）。
  **別オリジンは取得も埋め込みもせず**「新しいタブで開く」リンクだけを出す（§12.4・外部通信ゼロの不変条件）。
- UI: インスペクタ要約の直下に **「開く」**（`O` キー）。モーダルは `.de-modal-overlay[data-role="open"]`、
  `Esc` / 背景クリックで閉じる。CSS は `.de-open-*` と `.de-modal-wide` が追加（独自テーマは影響なし）。

## G15 (2026-09-17): ロック既定 ON・文字サイズの収まり・公開範囲（§13）

### ロックが既定 ON になった

| 変わったこと | 影響 |
|---|---|
| `editor.locked` が **既定 true**（localStorage `de-locked`） | 起動直後はキャンバス上で**形を変えられない**。🔒 ボタンまたは `L` キーで解除 |
| `editor.canEditGeometry` 追加 | `editable && projection==='flat' && !locked`。移動 / 結線 / 経由点 / ノード追加 / ダブルクリック編集 / Delete がこれで閉じる |

- **ロック中でも通るもの**: パン・ズーム・**ノード選択（インスペクタは開く）**・▸ 段階展開・↗ ドリルダウン・
  レイヤ遷移・右ペインでの編集。ロックは「読むために触ったら箱が動いた」を止めるためのもので、閲覧は殺さない。
- ⚠ **自動テストでノードをドラッグしているなら、先に `editor.setLocked(false)` を呼ぶこと。**
  呼ばないと「ドラッグしても動かない」形で静かに落ち、原因が別のバグと区別できない。

### 文字サイズを上げても字が箱から出ない

- `layout.node` の `w`/`h` は **`nodeTextScale()` 倍**される（派生ノードの箱が字と一緒に大きくなる）。
  固定サイズ前提で座標を焼いていた図は、特大にすると**箱が大きくなる**（字が縮むのではなく）。
- `LABEL_ICON_INSET` / `LABEL_PAD` は基準値のまま残るが、**実際に使うのは `labelIconInset()` / `labelPad()`**。
  レンダラを自作している場合は関数側へ移すこと。`expanderReserve()` も倍率で伸びる。
- 手置きノード（JSON に `w`/`h` がある箱）は大きくならないので、**その箱だけラベル font-px を下げて**収める
  （下限 10px・全文は `<title>`）。縮んだノードは `font-size` 属性が付く。

### 公開範囲（§13）

| 新しいキー | 置き場所 | 意味 |
|---|---|---|
| `project.visibility` | プロジェクト直下 | `'public'` / `'private'`。この正本の置き場所。抽出器の `rules.visibility` から入る |
| `project.publicOrigins` | 同上 | 公開だと宣言済みのオリジン。`rules.externals[*].public:true` から入る |
| `props.visibility` | graph ノード | 個別指定。無ければ href の行き先 → プロジェクトの継承、の順で決まる |

- `visibility` を宣言していないプロジェクトは**出力も表示もこれまでと完全に同じ**（バッジも出ない）。
- 図ノードの `__visibility` は派生＝`projectToJSON` で必ず剥がれる（バイト安定）。
- **private を宣言したグラフを、そのグラフ自身が公開と宣言したオリジンから開くと赤帯（`.de-exposure`）が出る。**
- CI で公開ホストへ配信しているなら、§13.5 のゲートを併せて置くこと（ある実リポジトリでは
  `.github/scripts/public_sync_guard.mjs`）。ゲートが落ちたら**ゲートを緩めず送る中身を直す**。
