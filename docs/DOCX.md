# Word 出力 — 論文調の .docx

`build.py --docx` は、HTML・PPTX と同じ計画（deck_model.plan の結果）から `deck.docx` を作る。
スライドを並べ替えずに、**章 → 見出し、スライド → 小見出し＋段落 1 つ**に置き換える。

```bash
pip install -r tools/tazuna/docs/requirements.txt              # python-docx（Word を作るときだけ要る）
python3 tools/tazuna/docs/build.py <deck.json> --docx          # → interactive/deck.docx（HTML 3 ビューも書く）
python3 tools/tazuna/docs/build.py <deck.json> --pptx --docx   # 同じ deck.json から PPTX と Word の両方
```

python-docx が無いと `--docx` は終了コード 3 で止まる（HTML は書いてある）。見本は `examples/sample_tech_paper/`（章の型「技術報告」14 章・BSRN の日射 1 分値で直達の推定式を比べる）と `examples/sample_paper/`（章の型「論文」・333 kW インバータの公開試験で効率の式を比べる）。どちらも公開データ（pvlib に同梱）の実測で、数値と図は各フォルダの `analysis/analysis.py` が作る。

## 論文ビュー（paper.html）

章の型が「論文」「技術報告」の資料は、HTML のビューに **論文ビュー `paper.html`** も作る（`render_paper.py`・2026-12-12 計画シート docs_set_20261212）。Word と同じ並び・番号・見た目（本文明朝・中央の題・三線表・「図 N：」「表 N：」・式番号）で、携帯でも読める。上のタブに「論文」が出て、`--docx` のときは「Word を取る」も出る。
案件のセット（`set.json`・[SET.md](SET.md)）があれば、タブに「発表資料・常駐レポート」も出る。直接編集（`page_edit.js`）が効く: ダブルクリックで文字を直す・付箋で指示する（位置の移動は発表資料だけ）。直しは確認ビューと同じ形で deck.json の同じ id へ戻るので、Word にも反映される。

## 並べ方

| deck.json | Word |
|---|---|
| deck の `name`・表紙の章の文・`date`・`report_type`・`presenter` | 中央に題（書式 Title）、その下に中央で副題・「日付 ・ 報告の種類」（例「2026-12-01 ・ 技術報告」）・著者 |
| 章 `section` = 要旨 / 概要 | 中央の見出し「要旨」（番号なし）＋ 左右を 1 字ずつ詰めた段落（枠で囲まない） |
| 章 `section` = 参考文献 | 見出し 1（番号なし）＋ 文 1 つを 1 段落（ぶら下げ字下げ）。スライドの題は小見出しにしない |
| 章 `section` = 目次 | 見出し 1「目次」＋ Word の目次フィールド（開いて「フィールドの更新」で埋まる） |
| 章 `section` = 付録 / バックアップ | 見出し 1（番号なし）。予備スライド（低い役割の文・図）もここに入る |
| それ以外の章 | 見出し 1「N　章の名前」 |
| スライド | 見出し 2「N.M　スライドの題」＋ 段落 1 つ。題が章の名前と同じスライドは小見出しを立てない |
| 段落 | 結論 1 行（`props.lead`・太字）＋ 本文の文（高い役割）＋ ノート（`notes` と中の役割の文）。字下げ 1 字。文末に「。」が無ければ足す |
| 文の `props.math` | 段落の後に Word の数式（組んだ形）を中央に置き、右に式番号 (N) |
| 図 | 段落の後に画像（中央・幅 12 cm・高さ 8 cm まで）＋ 下に「図 N：キャプション」（書式 Caption）。番号は出てくる順 |
| 文字だけの表の部品（`axis_table`・`comparison_table`） | Word の本物の表（三線表: 上下は太い罫・見出しの下に細い罫・縦の罫なし）＋ 上に「表 N：…」。表は図と別に数える。Word で文字を直せる |

- **章の型「技術報告」**（`types/research.json` の `tech_paper`・2026-12-12）は下の 14 章。要旨・参考文献・付録は番号なし、はじめに〜前回との違いは 1〜11。欠かせない章（`required`）が無いと `W_SECTION_MISSING`（止めない）。章の名前（chapter の `name`）は英語でもよい（`sections_en`）

| 章（`section`） | English | 書くこと |
|---|---|---|
| 要旨 | Abstract | 目的・方法・主な結果・結論を数行で |
| はじめに・背景 | Introduction and background | 何に困り、何を表したい・当てたいか。モデル化の大原則と全体の手順を 1 枚の流れ図で |
| データ | Data | 使うデータ（対象・期間・点数）、評価する点、除くデータと理由、入力する信号、比べる相手のモデル |
| モデルの全体像 | Model overview | 何を入力に何を出すか。量がどこからどこへ流れるか。内部の状態の一覧 |
| モデルの中身 | Model details | 要素（事象・手法）ごとに同じ小見出しの並びで: 式・設定の表・その要素を切り分ける条件・確度 |
| 係数の決め方 | Parameter identification | 目的の式、どのデータで決め、どのデータで確かめたか、上下限に着いた値の扱い |
| 計算の実装 | Implementation | 計算の道具と流れ、ほかの計算への組み込み方、計算時間 |
| 評価の物差し | Evaluation metrics | 何をどう測って良し悪しを決めるか。指標の定義と選んだ理由 |
| 結果 | Results | 全データとの比較、代表例、どの要素がどれだけ効くか、条件を変えたとき（データを除くなど） |
| 弱み | Limitations | データ・モデル・検証の限界 |
| 考察 | Discussion | 確定・おそらく言える・不明に分けて書く。次に確かめたいこと・相談したい点 |
| 前回との違い | Differences from the previous method | 前の報告と比べて変えた点と理由（初回は省く） |
| 参考文献 | References | 1 件 1 文で `[N] 著者, 題, 誌 巻 (号) (年) 頁`。本文から [N] で引く |
| 付録 | Appendices | 係数・入力の一覧、細部、試して採らなかった形と理由、用語の一覧 |

- **章の型「論文」**（`types/research.json` の `paper`）は 表紙・要旨・目次・背景・方法・結果・考察・参考文献・付録 の順。番号は背景から 1 になる（要旨・参考文献・付録は番号なし）
- 目次は章に「目次」を置いたときだけ入る（技術報告型は既定で入れない）
- ほかの型（tech_talk・consult）の deck でも Word は作れる（章の名前がそのまま見出しになる）
- 未確定の印 `[要確認: …]` は PPTX と同じく警告を出し、`--final` なら何も書かない

## 図

| 図 | Word に入るもの |
|---|---|
| `image`（写真・スクショ）・`diagram`（図ツールの図を `export_figures.mjs` で PNG にしたもの） | その画像 |
| 部品（`part`。表・グラフなど HTML がその場で描くもの） | 確認ビューから PNG に撮って貼る（`figure_shots.mjs`。発表ビューと同じ見た目・2 倍） |
| 上のどれも無い・撮れない | 枠（1 マスの表）に「図 N（ここに図を入れる）」と図番号 |

撮るには node・playwright・Chromium が要る（`TAZUNA_CHROMIUM` で Chromium の場所を指せる）。無ければ警告を出して枠だけ置く。撮った PNG は一時フォルダに置き、`interactive/` には残さない。

## 式

```jsonc
{ "id": "t_drag", "name": "抵抗は摩擦と造波の和とする",
  "props": { "kind": "text", "role": "内容", "math": "R = 1/2 ρ S V^2 (C_F + C_W(F_n))" } }
```

- 行形式の文字（`_`・`^`・`/`・`\frac`・`\sqrt`・ギリシャ文字の命令）を組んで、分数・添え字の数式として入れる（`math_linear.py`。PowerPoint も同じ数式、HTML は sub・sup と分数）
- スライド（HTML・PPTX）は今までどおり文の `name` を出し、`math` は文の下に小さく添える（PPTX は「［式］…」を後ろに付ける）
- LibreOffice は数式の部品（Math）が無いと式を表示しない（式番号だけ見える）。Word では表示される

## テンプレート（書式）

```jsonc
// tazuna.config.json
{ "docx_template": "../templates/company.dotx" }   // 設定ファイルからの相対パス（絶対パスも可）。.dotx / .docx
```

- **優先順**: 環境変数 `TAZUNA_DOCX_TEMPLATE` ＞ 設定の `docx_template` ＞ 見本の書式
- 見本の書式は技術報告の形（2026-12-12 計画シート paper_report_20261212）: A4・左右 2.8 cm／上下 2.5 cm・本文は 游明朝 10.5 pt（欧文 Times New Roman・行間 1.5・両端揃え・字下げ 1 字）・題と見出しは 游ゴシックの太字（題 18 pt 中央・章 12 pt・小見出し 10.5 pt・見出しに罫なし・番号も墨）・表題と図題は本文の書体 9.5 pt で中央・色は墨 #111111・フッター中央にページ番号・図は幅 12 cm／高さ 8 cm まで
- **本文の書体**: 設定 `docx_font`（または環境変数 `TAZUNA_DOCX_FONT`）が `mincho`（既定・本文明朝＋見出しゴシック）か `gothic`（全部ゴシック）
- テンプレートの本文は消し、書式と用紙（セクションの設定）だけを使う
- 使う書式名は Word の標準の名前だけ（Title・Heading 1・Heading 2・Normal・Caption・Table Grid）。会社のテンプレートがこれらを決めていれば、その見た目になる
- **会社のテンプレート本体はリポジトリに入れない。** 置き場所を指すだけ

## 回帰チェック

`regress.py` は Word も比べる（前後の両方のビルダーが `--docx` を知っているときだけ）。段落ごとに（書式の名前・文字・式・図の有無）を並べ、変わった・増えた・消えた段落を番号つきで出す。
