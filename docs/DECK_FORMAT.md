# deck.json — 資料の正本の形

資料 1 本 = `deck.json` 1 つ。**図エンジンのプロジェクト JSON そのもの**（`graph` + `diagrams`）なので、
変換を挟まずに図ツールで開ける。HTML と PPTX はビルダーがこの JSON だけを読んで作る（PPTX は `PPTX.md`）。
スキーマは `schema/deck.schema.json`、見本は `examples/sample_talk/deck.json`。

## 全体

```jsonc
{
  "project": { "id": "DECK-…", "title": "…", "entry": "logic_tree",
               "tazuna": { "format": "deck", "version": 1, "doc_type": "tech_talk", "chapter_type": "proposal" } },
  "graph":   { "nodes": [ … ], "edges": [ … ] },   // 正本（文言・役割・時間・つながり）
  "diagrams": [ logic_tree, storyboard ]          // 見え方。build.py --sync-views が graph から作る
}
```

- `project.tazuna.stage`（任意・整数 0〜6）= いまの作業の段。0 ブリーフ / 1 構成 / 2 骨子 / 3 本文 / 4 見ながら直す / 5 出力 / 6 戻す・出力済み（`SKILL.md` の段取りと同じ）。
  段を進めたら（人が了承したら）書き換える。`build.py` が出力の先頭と `--check` に「現在の段」を出し、確認ビュー・一覧ビューの上に小さなバッジで出す。無ければ参考の警告 `W_STAGE_MISSING`
- 資料の決まりは `project.tazuna` に置く（図ツールは最上位の知らないキーを保存で落とすが、`project` の中は残す）
- `doc_type` が型の表 `types/<doc_type>.json` を選ぶ。章立て・レイアウト・役割 → 置き場所・上限はその表で決まる（`tech_talk` = 技術プレゼン・`consult` = コンサル資料・`research` = 研究報告。research の章の型 `paper`（論文）は 表紙・要旨・目次・背景・方法・結果・考察・参考文献・付録 で、Word の論文調に合わせた章立て）。型の `rules` が文の書き方の規約、`theme` がその種類の既定の見た目（tazuna.config.json がさらに上書き）

## 箱（graph.nodes）

全ノード共通: `id`（英数字・`_`・`-`。**一度付けたら変えない**。`:` 不可）・`name`（文言）・`props.kind`。

| kind | 段 | name | props |
|---|---|---|---|
| `deck` | 0 ブリーフ | 資料の題 | `audience` 聴衆・`minutes` 持ち時間・`change` 聴衆に起こしたい変化・`presenter`・`date` |
| `question` | 1 構成 | 問い（任意・1 つだけ）。主張はこの問いへの答え。背景は括弧で同じ文に書く（例: 「〇〇は何故か？（これまでの△△の経験を基に、思考を見える化する）」）。`contains` で `claim` の親にする | |
| `claim` | 1 構成 | 主張（1 つだけ） | |
| `pillar` | 1 | 柱 | |
| `evidence` | 1 | 根拠 | |
| `point` | 1 | 要素（根拠をさらに分けたもの。根拠の下・要素の下に何段でも置ける） | |
| `chapter` | 2 骨子 | 章名 | `section` = 軸①（章立ての型の値。例: 背景（課題））・`focus`（合いの手: 全体の構成図の何番目を強調するか。0 から。下の「合いの手」） |
| `slide` | 2 | アクションタイトル | `layout`（8 種）・`minutes`・`notes`（話す原稿）・`lead`（結論 1 行。型 research。題の下・本文の大きさの太字で描く。「なぜ:」「結論:」などのラベルで始めると W_LEAD_LABEL）・`says`（主張の種類: 量・比較・手順・構造・形・結論。合う図はグラフ・表・流れ図・構成図か絵・絵・文だけ。外れると W_FORM_KIND）・`columns`（列見出し。比較 2 つ・3 列 3 つ）・`column_style`（比較・3 列の列の書き方 `numbers` / `steps`）・`no_title`（`true` で題を置かない頁。概要など。題の行と罫線を描かず、中身を上から始める・W_TITLE_MISSING を出さない）・`figure_grid`（図のみ・図＋説明で複数の図を n 列の格子に並べ、横を → でつなぐ。例: スクリーンショットやイラストの並び） |
| `text` | 3 本文 | 1 文 | `role` = 軸②（結論・内容・考察・注釈・理由・補足・別案）・`mark`（図の ❶❷❸ を指す番号）・`column`（列の番号 0〜2・左から）・`math`（式。行形式の文字か TeX の一部。例 `R = 1/2 ρ S V^2`・`τ_D = \\frac{L}{R}`。添え字 `_`・上付き `^`・分数 `/`・`\\frac`・`\\sqrt`・ギリシャ文字の命令を組んで描く: Word は数式＋式番号、PowerPoint は文の下の行に数式、HTML は文の下に組んだ式。`math_linear.py`・`DOCX.md`） |
| `figure` | 3 | キャプション | `figure_type` = 軸③（グラフ・ダイアグラム・写真・イラスト・表）・`role`（任意）・`image`（画像 PNG / JPG）・`diagram`（図エンジンの図への参照）。どちらも deck のフォルダからの相対パス（`PPTX.md`）。段2の簡単なイラストは `icon`（図ツールのアイコン名・Tabler。例 `search` `filter` `wall` `puzzle`）で、ストーリーボードに大きなアイコン＋キャプションで描く。比較・3 列では `column` を付けると列の頭に置く。`source`（段3の最後に決める素材: `screenshot` 実物のスクショ・`photo` 写真・`generated` 画像生成・`drawn` AI が作図・`none` 図なし）・`request`（人に頼むもの・画像生成のプロンプト）・`interim: true`（いまの画像は仮置き＝差し替え待ち。素材リストに「仮の画像」と出る）。`sketch: true` はストーリーボードだけの下書き（スライド・PPTX には出さない）。アイコンはスライドには描かず、画像（`image`）が無い図は「写真を貼る」などの枠になる。`part`（部品帳 `parts/catalog.json` の部品の id。例 `axis_table` `harvey_ball_table` `gantt`）と `data`（部品の中身）で部品として描く。まだ描けない部品（`status: registered`）は枠に「部品: 名前」と出る。部品帳に無い id は警告 W_PART_UNKNOWN、`data` の形の誤りは W_PART_DATA（枠だけ出す）。表の部品は `data.rules: "three"` で論文の三線表（文字のまま描くので人が直せる）、`data.widths` で列の幅の比。描ける部品と `data` の形は `part_draw.py` の先頭（いまは `axis_table` 軸のある表・`harvey_ball_table` 評価表・`chevron_steps` 矢羽・`roadmap` ロードマップ・`gantt` ガント・`waterfall` ブリッジ・`stacked_bar` 積み上げ棒・`big_stat_pair` 大型数値の対比・`kpi_dashboard` KPI 一覧・`cycle` 循環・`scenario_lines_cagr` 折れ線・`comparison_table` 選択肢の比較表・`issue_cause_solution` 課題→原因→解決・`matrix_2x2` 2×2 マトリクス）。`map: true` は全体の構成図（合いの手の元。1 枚だけ） |

**合いの手**（研究の説明の作法 `RESEARCH.md` §2）: 全体の構成図を部品 `chevron_steps`・`roadmap`・`cycle` のどれかで描き、その figure に `map: true` を付ける。章に `focus`（構成図の段の番号）を書くと、ビルダーがその章の頭に「同じ構成図で、その段だけを強調したスライド」を足す（HTML・PPTX とも。正本には書かない・番号は詰め直す）。構成図が無い・部品が違う・番号が範囲外は `W_AITE`。

### 図が 2 つ以上あるスライドの並べ方（HTML も PPTX も同じ）

`figure_grid` が無く、本体の図（図＋説明・図のみ・まとめ）が 2 つ以上のとき、上下か左右かは `deck_model.figure_flow()` 1 つで決める（HTML は `.figs.flow-col|flow-row`、PPTX は同じ関数の答えで箱を割る）。
**既定は上下**。図の画像が全部あり縦横比が分かるときだけ、箱に収めたときの面積が大きい方を選ぶ（縦長の写真どうしは左右）。画像が無い枠・表・部品など縦横比が分からない図が 1 つでもあれば上下。
理由: 表・ダイアグラム・グラフは横長（見本の図は 3.4 : 1・5.6 : 1）で、左右に並べると 1 つあたりの幅が半分になって字が潰れる・下が切れる。上下なら PPTX の従来の並びと同じで崩れない。
表（部品）が箱の高さに入りきらないとき、HTML は表の字を縮めて収める（下限 0.55 倍。発表・確認・一覧のどのビューでも）。縮めても入らない分は `check_layout.mjs` が `W_OVERFLOW`（表が図の箱に入りきらず…）で出す。

### 正式な指定（後処理でしていた書き方）

講演ごとの後処理（PPTX を開いて図形を足す）でしていた書き方を、deck.json の指定にした。**HTML の 3 ビュー・ストーリーボード・PPTX のどれにも同じに出る**（後処理で足すと HTML とストーリーボードにズレが残るため）。

| 何を | どこに | 指定 | 見た目 |
|---|---|---|---|
| 次ページの案内 | slide | `next_hint: "実施例は次ページ"` | 右下にキャプションの大きさ・補助の色。主張のページと実例のページを対にするとき |
| 文の箱の幅・図の大きさ | slide | `figure_ratio: 0.8`（0.2〜0.9） | 図＋説明の図の幅の割合。文の箱は残り（既定は設定の `figure_text_ratio`） |
| 文を小さく | slide | `body_size: "caption"` | 図＋説明・図のみ・まとめの本体の文をキャプションの大きさに（小さな図を大きく見せるとき `figure_ratio` と一緒に） |
| 部品を消す | text / figure | `hidden: true` | 正本には残し、どこにも描かない（`plan()` が外す） |
| 注釈の差し替え・削除 | figure | `caption: "出典: …"`（`""` で出さない） | 図の下の注釈。無ければ図の名前（何を描く図か）を出す。直接編集の `part: caption` で直せる |
| 図の下の画像 | figure | `below_image: "figures/x.png"` | 図の下に画像（図の箱の下 4 割弱）→ その下に注釈 |
| 小さな図を重ねる | figure | `inset: {image, corner: "br", size: 0.3}` | 図の箱の角（br / bl / tr / tl）に、箱の幅の size 倍の画像を枠つきで重ねる |
| クリックで重ねる画像 | figure | `reveal: ["figures/a.png", …]` | 図の箱に重ね、送るたびに 1 枚ずつ出す（発表ビューは → で 1 枚ずつ・全部出たら次へ。PPTX は「クリックで表示」の動き） |
| 循環の戻りの矢印の行き先 | figure（`part: cycle`） | `data.back_to: 1` | 戻りの線が最後の段から番号の段へ（既定 0 = 最初の段） |

画像のパスは deck のフォルダからの相対。HTML は `interactive/figures/<図の id>-<鍵>.<拡張子>` に写す（鍵は `below` `inset` `reveal-N`）。PPTX の図形の名前は `tz:<図の id>:<鍵>`・`tz:<スライドの id>:next_hint`。

`type`（図エンジンの描画の型）は書かなくてよい。図ツールで保存すると `"type": "block"` が入るが無害。

### 列のあるレイアウト（比較・3 列）

列は**スライドの `columns`（列見出しを左から）＋ 文の `column`（何列目か・0 から）**で表す。比較（2 列）と 3 列で同じ仕組み。

| レイアウト | 列 | `column` の無い文 | 上限（列ごと。`types/tech_talk.json` の `layouts[].limits`） |
|---|---|---|---|
| `compare` 比較（2 列） | 2 | 左の列（従来どおり） | 本体と同じ（3 項目・各 30 字） |
| `columns3` 3 列 | 3 | **列の下のまとめの 1 行**（幅いっぱい・太字。`結論` を想定） | 見出し 15 字・列の文 3 項目 × 30 字（1 項目 2 行まで・折り返し前提）・まとめ 1 行 × 40 字 |

```jsonc
{ "id": "s12", "name": "本運用では対象・分担・確認の 3 点を先に決める",
  "props": { "kind": "slide", "layout": "columns3",                                // column_style を省けば numbers
             "columns": ["対象を絞る", "分担を決める", "確認を残す"] } }
{ "id": "t12a", "name": "入力の形が決まった 2 本だけ", "props": { "kind": "text", "role": "内容", "column": 0 } }
{ "id": "t12g", "name": "決めた範囲の外は、これまでどおり手で作る", "props": { "kind": "text", "role": "結論" } }  // まとめ
```

列の中でも役割の置き場所は同じ（中の役割＝注釈・理由はノート、低い役割は予備スライド）。見た目（HTML・PPTX 共通）: カードや地の色は使わず、列の間は空きだけ。列のかたまりは**本体の上下の真ん中**（タイトルの罫線から 0.4in 以上下）。列の頭の画像は列の幅いっぱい・縦横比のまま（上限 3 列 18cqw・2 列 26cqw）。文だけのまとめも上下の真ん中。
見出しは 16pt 太字・文は 16pt（行間 1.4・記号なし）。列の頭の書き方はスライドの `column_style` で選ぶ（比較も同じ）:

| `column_style` | 列の頭 | まとめ（列のすぐ下） | 使う所 |
|---|---|---|---|
| `numbers`（既定） | 細い大きな数字 `01` `02` `03`（`numeral` 36pt・補助の文字色） | 左に短いアクセント色の線（約 0.3in）を引いた 1 行 | 並ぶ観点・基準・要素（順番に意味が無い） |
| `steps` | 黒の小さな丸に `1` `2` `3`（列の左端）。丸 1 から丸 3 までを細い黒の線でつなぐ | 文だけ | **順番に意味があるとき**（手順・段階・時間の流れ） |

旧 `column_marks`（❶❷❸）は `column_style` に置き換えた。`true` は `numbers` として読む（❶❷❸ は描かない）。

**取り込み元**: 説明ページから起こした deck（tazuna-explain の `explain.mjs deck`）は `project.tazuna.source`（`explain`＝説明ページの id・`imported_at`）を持ち、確認ビューの題の下に「元: 説明ページ <id>」が出る。起こした各ノードの `props.gen` は起こした時の中身の印で、人が直したノードを見分ける（作り直しで上書きしない）。

## 線（graph.edges）

| rel | from → to | 意味 |
|---|---|---|
| `contains` | claim→pillar→evidence→point→point… ／ deck→chapter→slide→text・figure | 親子。子の親は 1 つ。**兄弟の順番 = `graph.edges` に並ぶ順** |
| `traces` | evidence・point → slide | スライドの `from`（このスライドはこの根拠・要素から作った）。多対多 |

ツリー（段1）とスライド（段2）は別の木で、`traces` だけでつなぐ（根拠 1 つを 2 枚に分ける・2 つを 1 枚にまとめる、ができる）。
線の id の慣習: `c_<子の id>`（contains）、`f_<根拠>_<スライド>`（traces）。

## 置き場所（types/tech_talk.json）

| 置き場所 | 中身 | 上限（超えたら警告） |
|---|---|---|
| タイトル | スライドの `name`（アクションタイトル） | 30 字 |
| スライド本体 | 高: 結論・内容・考察、図（役割なし・高） | 3 項目・各 30 字（レイアウトごとに上書き。比較・3 列は列ごと。3 列は見出し 15 字・3 項目 × 30 字（2 行まで）・まとめ 40 字） |
| ノート | 中: 理由・注釈（`notes` の後ろに続く） | 時間 × 300 字/分 |
| 予備スライド | 低: 補足・別案、図（中・低） | ― |

予備スライドは、元のスライドごとに 1 枚へまとめて本編の後ろに自動で置く。文字数は空白を除いた文字の数。

## 提案（AI の代案）

`props.proposal: true`（理由は `proposal_note`）。**正本の外の扱い**: HTML には描かず（確認ビューの「提案」欄にだけ出す）、
検査・警告・時間の合計にも数えない。図では破線の箱・破線の線。**残せば採用**（人の指示で AI が `proposal` を外す）・**消せば却下**。

## 未確定の印（[要確認: …]）

人に確かめていないこと・数字・固有名詞は、**必ずこの印で書く。AI は推測で埋めない**（埋めた値は、正しそうに見えるぶん見落とされる）。

- 印: `[要確認: 〇〇]` `[要確認]` `[TODO: 〇〇]` `[TODO]`（全角の `［…］`・`【要確認…】` も同じ）。この印を含む文は**未確定**
- どの文言にも書ける（スライドのタイトル・文・ノート `notes`・列見出し・根拠・図のキャプション）。印は消さずに値だけ足さない: 確認できたら印ごと本文に書き直す
- HTML（3 ビューとも）では印の所が**黄色の蛍光ペン**（`tz-todo`・色は theme の `todo_bg`）。PPTX は文をそのまま入れるので印も残る（ビルドが大きく警告する）
- 1 か所ごとに警告 `W_TODO`（**要対応**）。`build.py --final` は 1 つでも残っていれば何も書かずに終了コード 5。「これで出す」ときは `--final` を付ける

## 警告（確認ビューだけに出す・ビルドは止めない）

警告は 3 段の優先度で出る（`warning_level`・`types/<doc_type>.json` の `warning_levels` で決まる）。ビルド・`--check` は優先度順に並べ、
「要対応 2・確認 9・参考 3」と件数を頭に付ける。確認ビューも同じ 3 つに分けて出す。警告の dict は `{code, id, slide, msg, level}`。

| 優先度 | 意味 | 警告 |
|---|---|---|
| **要対応** | 出す前に必ず直す | `W_TODO`（未確定の印が残っている）`W_TITLE_MISSING` `W_COLUMNS`（列見出しの数が列の数と違う・空の見出し・無い列を指す文）`W_TIME`（時間の合計 ≠ 持ち時間）`W_SCRIPT_TIME`（原稿の字数から出した時間が持ち時間を超えた。1 分 `notes_chars_per_minute` 字・既定 300。印だけの行・「メモ:」の行は数えない） |
| **確認** | 直すか、あえて崩すか決める | `W_TITLE_LONG` `W_LEAD_LONG`（結論の行の字数）`W_LEAD_LABEL`（結論の行が「なぜ:」「結論:」などのラベルで始まる。題と役割がダブる）`W_TITLE_ACTION`（題が「評価した」「比較した」「表す」など作業の動詞で終わる。表紙は見ない。題は読み手が何を信じればよいかを書く）`W_BODY_COUNT` `W_BODY_LONG` `W_COLUMN_HEAD_LONG`（列見出しの字数）`W_NOTES_LONG` `W_NO_FIGURE`（図＋説明・図のみで図が無い）`W_EMPTY_CHAPTER` `W_SECTION`（章立ての型に無い位置）`W_SECTION_MISSING`（章立ての型の欠かせない章 `required` が無い）`W_NO_FROM`（根拠がつながっていない）`W_TREE_DRIFT`（段 2 以降。スライドの題・本文・ノートのどれにも、つながった根拠の言葉がほとんど無い＝ツリーかスライドが古い。根拠 3 本以上を束ねるスライドは見ない）`W_CAPTION_DUP`（図の注釈が本文や図の中の文をほぼそのまま繰り返す。注釈は出典・注意書きだけ）`W_CAPTION_ROLE` `W_FORM_KIND`（主張の種類 props.says と図の種類が合わない）`W_MARK_FIGURE`（図・表だけの頁の本文に ❶）（画像のあるイラスト・写真・ダイアグラムの注が、イメージ・例・出典のどれでもない＝図の説明になっている。書くことが無ければ `props.caption: ""`）`W_EMPTY_BULLET`（空の項目）`W_WORDING`（言い換え表 tazuna-wording の左の語。題・本文・結論・ノート・注・列見出し）。型の `rules` に挙げたときだけ: `W_TITLE_PAREN`（`no_paren_title`・題の括弧の注釈）`W_CAPTION_LONG`（`caption_two_lines`・図の下の注が 2 行超）`W_MATH_INLINE`（`math_typeset`・添え字やべき乗を地の文で書いた疑い。式は `props.math`）`W_MARK_MIX`（`one_mark_system`・❶ の印と ①・(1) などの別の番号が 1 ページに混在）。型 research は 4 つとも有効 |
| **参考** | 知っておけばよい | `W_UNUSED_EVIDENCE`（その根拠・要素も、その下の要素も、どのスライドからも使われていない。枝の根元にだけ出す）`W_TREE_DEEP`（構成ツリーが 8 段を超えた。主張が 0 段目）`W_STAGE_MISSING`（`project.tazuna.stage` が無い） |

- `W_NO_FROM` は根拠を求めない所では**出さない**: レイアウトの `expects_from: false`（表紙・章扉・まとめ）、章立ての型の `no_from_sections`（例: 表紙・自己紹介・行動喚起の章）、
  スライドの `props.expects_from: false`（個別に外す）
- 3 列のまとめの行数・字数は `W_BODY_COUNT` / `W_BODY_LONG` で出す
形の誤り（id 重複・参照切れ・enum 外・親子の組み合わせ違い・`stage` が 0〜6 の整数でない）は**誤り**で、ビルドは何も書かずに終了コード 1。

## 図（diagrams）

`build.py --sync-views` が 2 枚を作り直す（ほかの図は触らない）:

- `logic_tree` 構成ツリー: 問い → 主張 → 柱 → 根拠 → 要素…を上から下へ。図ツールの自動配置（`select` の roots＝問いか主張・`rels: ["contains"]`・`depth` は根拠まで、`layout.algorithm: "tree"`・`layout.node: {w: 300, h: 50, wrap: true}` で幅を固定して高さを文に合わせ、要素は字下げで 1 列に積む）で何段でも描く。要素は最初 ▸N で畳み、開いた所（`select.expanded`）と人が動かした箱の位置は作り直しても残す。`nodes[]` は副ラベル（使っているスライドの番号）・太字・提案の破線だけの重ね書き
- `storyboard` ストーリーボード: 章を縦・スライドを横。**1 枚 = 16:9 の縮小図**（`groups[]` の枠。左上に番号・レイアウト・時間）。中にタイトル帯・列見出し・本体の文・図の箱（副ラベル［写真］［図］［グラフ］［表］［イラスト］）をレイアウトどおりに置く。枠の中は作り直すたびに置き直す（人が動かした位置は残らない）

箱は `entityId` で graph を指すだけで**文言を持たない**（直す場所は graph の `name` 1 か所）。
人が図ツールで動かした位置・大きさは作り直しても残す。

## HTML（build.py）

`present.html` 発表 ／ `review.html` 確認（ノート・警告・提案・構成ツリー）／ `list.html` 一覧。自己完結（外部読み込みなし）。
ほかに 2 つ: `read.html` 読み上げ（スライドの横にノートを並べ、ブラウザの声で読む。今の文を光らせ、文を押すとそこから読み、読み終えたら次の枚へ送る。速さ・経過時間つき）／
`script.html` 原稿（全ページのノートを 1 つの読み物にし、ページごとの字数と 1 分 300 字＝型の `notes_chars_per_minute` で見た時間を添える。スマホで読める）。
どちらも声に出す部分だけを使う（`［クリック］` のような印だけの行・`メモ:` で始まる行は読まない・行頭の印も外す。`deck_model.speakable`）。
**読み上げの声の初期値は端末の中の声（`localService`）だけ。** 原稿を外のサービスへ送るオンラインの声は一覧に「⚠ オンライン」と出し、人が選んだ時だけ使う（社内の原稿を外へ出さない）。
スライドの見た目は PPTX と同じ決まり（文字の大きさ 4 段・❶❷❸ は黒・フッターなし・図＋説明は図 7 割。`PPTX.md`）。
描いた要素はすべて `data-id` = ノードの id を持つ。スライドのタイトル・ノートはスライドの id ＋ `data-part="title|notes"`、
予備スライドは元のスライドの id ＋ `data-appendix="A1"`。列見出しはスライドの id ＋ `data-part="column-N"`、3 列の列全体は `data-part="col-N"`（指摘だけ）。
図は画像があれば同じ画像（`figures/`）、無ければ種類とキャプションの枠を描く。**❶❷❸ は画像の無い枠にだけ描き、画像には重ねない**（印は画像の中にある。PPTX も同じ）。
文言ではない要素（発表者・警告・提案・目次の見出し `data-part="header"` など）は `data-part` で分ける（直接編集では付箋だけ。下の「見ながら直す」）。

## 見ながら直す（段 4）— ページの直接編集と --apply

発表ビュー `present.html` と確認ビュー `review.html` は、開いたその場で PowerPoint と同じ手つきで直せる（部品は `page_edit.js`・`page_edit.css`。説明ページ・技術レポートと共通）。

```
クリック          … 箱を選ぶ（枠と角のつまみ）。スライドは送らない
ドラッグ          … 動かす。角のつまみで大きさ。他の箱の端・中心とスライドの端・中心にそろう線（Alt で切る）。Shift＋矢印で 0.5% ずつ
ダブルクリック    … その場で文字を直す（スマホは長押し・選んで Enter / F2 でも）。Enter で確定・Esc で取り消し（ノートは Ctrl+Enter）
💬 付箋 → 箱を押す … その箱への付箋。箱の外（余白）を押すとスライド全体への付箋。「AI へ」か「メモ（自分用・送らない）」
右上の「直し N」  … 一覧（未送信 → 送信済み 時刻 → 反映済み）。「AI に送る」でまだの分をまとめて 1 回で送る
Ctrl+Z            … 最後の未送信の直しを戻す
発表ビューだけ    … 端に寄せると ◁ ▷・← → で送る・「▶ 発表」で掴む・書くを止めて、どこを押しても次へ（Esc で戻る）
```

直しは端末の localStorage に deck ごとに残る。受け口（`window.lifeReply`）があれば「AI に送る」で届き（記録の種類 `page-edit`）、無い所では依頼文をコピーして AI に貼る。届いた記録は、受け取り箱の道具が正本の場所から担当（プロジェクトとスレッド）を決めてその箱へ置き、担当を起こす（数分）。担当が正本へ入れて作り直すと一覧に「反映済み」と出る。
作り直したページを開くと、正本がもうその値になった直しは「反映済み」になる（付箋は、送った後に正本が変わったら反映済み）。

送る直しの形（どの環境でも同じ。依頼文の ```json の中身。前の形の `{"deck", items: [{kind: "comment"|"regen"}]}` も読む）:

```jsonc
{"page": "<deck.json のパス（リポジトリ直下から）>", "items": [
  {"kind": "edit",  "id": "t04a", "part": "name", "before": "旧", "after": "新", "where": "4 枚目"},
  {"kind": "place", "id": "f_flow", "part": "name", "slide": "s04", "place": {"x": 8.9, "y": 24.5, "w": 40, "h": 50}},
  {"kind": "ask",   "id": "t04b", "part": "name", "slide": "s04", "text": "体裁の手間を数字で"},
  {"kind": "ask",   "part": "slide", "slide": "s04", "text": "結論を先に"}]}
```

### 人が動かした位置（スライドの `props.place`）

```jsonc
"props": { "kind": "slide", …,
  "place": { "f_flow": {"x": 8.9, "y": 24.5, "w": 40, "h": 50},     // "<id>"（part が name）か "<id>#<part>"（例 "s04#title"）
             "s04#title": {"x": 10, "y": 5, "w": 60, "h": 12} } }   // 値はスライドの幅・高さに対する %
```

- スライドごとに持つ（同じ章名を別のスライドで動かしても、ほかのスライドは変わらない）。無ければ今どおり自動で置く
- HTML: その要素を `position:absolute` でその位置に置き、元の場所には見えない写し（`tz-spacer`）を残す（ほかの箱がずれない）
- PPTX: 名前が `<id>:<part>` の図形をその箱へ。`<id>` なら名前が `<id>` か `<id>:…` の図形をまとめて縦横の比を保ったまま箱の中へ。箇条書きの 1 行なら、その段落だけを同じ形の枠に写して箱へ置き、元の枠から外す
- 動かせるのはスライドの直下の箱（章名・タイトル・結論 1 行・箇条書きの 1 行・図）。列（比較・3 列）や図の中の箱は動かさない

| part | 指すもの | 書き換え |
|---|---|---|
| `name` | ノードの `name`（文・図のキャプション・章名・資料の題） | ○ |
| `title` | スライドのタイトル（スライドの `name`） | ○ |
| `notes` | スライドの `props.notes` | ○ |
| `lead` | スライドの `props.lead`（結論 1 行） | ○ |
| `column-0` / `column-1` / `column-2` | 比較・3 列の列見出し（`props.columns`） | ○ |
| `col-0` / `col-1` / `col-2` | 3 列の列全体 | 付箋だけ |
| `slide` | スライド全体 | 付箋だけ |
| `who` `brief` `warning` `proposal` `appendix` | 発表者・ブリーフ・警告・提案・予備の見出し | 付箋だけ |

`before` は表示ではなく HTML に埋め込んだ正本の文から取る（❶ などの飾りが混ざらない）。

`build.py <deck.json> --apply <file|->`（`-` は標準入力。コピーした依頼文をそのまま渡してもよい）:

- `edit` を**そのまま**入れる（空白・記号も変えない）。1 件でも id が無い・`before` が今の正本と違う・part が合わないなら、**何も書かずに**終了コード 4（どれが違うかを出す）
- `place` はそのスライドの `props.place` に書く（値の範囲を確かめる）
- `ask`（付箋）と前の形の `comment`・`regen` は正本に入れず、一覧として出す（AI がその所を指示どおりに直す。人が直した文〔`props.human`〕は触らない）
- 入れたら `--sync-views` 付きで作り直す（`--pptx` を付ければ PPTX も）
- 図ツールの「正本に反映」の差分（`{"source", "changes"}`・図エンジンの GRAPH_CONTRACT.md §64）も読む。入れるのは単純なものだけ
  （`label` / `set name` → graph の `name`・`set props.*`・`move` / `resize` → 図の箱・`adopt` → `proposal` を外す・`reject` → ノードと線を消す。子を持つ提案は除く）。
  それ以外（箱・線を足す／消す、図に出す／外すなど）は「手で入れるもの」として出し、AI がこの形式に沿って入れる

## PPTX（build.py --pptx）

`<出力先>/deck.pptx`。テンプレートのレイアウトとプレースホルダーに流し込み、置き場所は HTML と同じ。
テンプレートの指定・対応表・図・名前による対応づけは **`PPTX.md`**。

### 配る版（build.py --pptx --handout）

`deck_handout.pptx` = 原稿入りの `deck.pptx` から、右上にページ番号（全部のスライドに 1 から・図形の名前 `tz:page`）を入れ、ノートを外した版。原稿入りの版はそのまま残る。

### 最終版との差（build.py --diff-final <最終版.pptx>）

正本から作り直した PPTX と最終版を図形の名前（`tz:<id>`）ごとに比べる（`pptx_diff.py`）。文の差 → 書き換え（改行は `\n`）、図＋説明の文の箱の幅 → `figure_ratio`、消された図形 → `hidden: true`（注釈だけなら `caption: ""`）、外されたノート → 配る版の差（戻さない）、名前の無い図形 → 後処理で足したもの（人が見る）。`--write` で戻して段 6 にし、`--sync-views` で作り直す。`--handout` なら配る版と比べる。

## Word（build.py --docx）

`<出力先>/deck.docx`（論文調）。章 → 見出し、スライド → 小見出し＋段落 1 つ（結論 1 行＋本文＋ノート）、図 → 画像＋「図 N」、`math` → 数式＋式番号。
並べ方・図の撮り方・テンプレート（`docx_template`）は **`DOCX.md`**。

## 設定ファイル tazuna.config.json

deck のフォルダから上へ探し、リポジトリの根（`.git` のある所）で止まる。配ったフォルダは直接いじらず、ここで変える。

```jsonc
{
  "theme": {
    "colors": { "paper": "#FFFFFF", "canvas": "#F7F6F3", "ink": "#111111", "muted": "#787774",
                "line": "#EAEAEA", "accent": "#9F2F2D", "warn_bg": "#FDEBEC" },
    "fonts":  { "heading": "見出しの font-family", "body": "本文の font-family", "mono": "等幅の font-family" },
                // 既定は見出しも本文も "Yu Gothic UI",…。先頭の書体名が PPTX の書体になる
    "type_scale": { "cover": 40, "heading": 24, "title": 20, "body": 16, "caption": 12, "numeral": 36 }
                // 文字の大きさ 4 段（pt）。メッセージの 1 文 > 章の名前・アクションタイトル > 本文 > キャプション。HTML と PPTX の両方
                // cover は表紙の題だけ・numeral は比較・3 列の列の数字 01 02 03 だけの例外（4 段の外）
  },
  "layout": { "figure_text_ratio": 0.7 },   // 図＋説明の図の幅（残りが右の文）。HTML と PPTX の両方
  "respect_template_fonts": false,         // PPTX: true なら書体はテンプレートのまま
  "pptx_template": null,   // 会社のテンプレート .pptx/.potx のパス（設定ファイルからの相対）。本体はリポジトリに入れない
  "docx_template": null,   // Word の .dotx/.docx のパス（設定ファイルからの相対）。無ければ見本の書式（DOCX.md）
  "pptx_layouts": null,    // 任意: こちらの 8 レイアウト → テンプレートのレイアウトと idx（PPTX.md）
  "delivery": null         // 予約: 配信先（環境ごとの見る場所）
}
```

書いたキーだけ上書きする。知らないキーは無視して注意を出す。
