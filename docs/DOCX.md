# Word 出力 — 論文調の .docx

`build.py --docx` は、HTML・PPTX と同じ計画（deck_model.plan の結果）から `deck.docx` を作る。
スライドを並べ替えずに、**章 → 見出し、スライド → 小見出し＋段落 1 つ**に置き換える。

```bash
pip install -r tools/tazuna/docs/requirements.txt              # python-docx（Word を作るときだけ要る）
python3 tools/tazuna/docs/build.py <deck.json> --docx          # → interactive/deck.docx（HTML 3 ビューも書く）
python3 tools/tazuna/docs/build.py <deck.json> --pptx --docx   # 同じ deck.json から PPTX と Word の両方
```

python-docx が無いと `--docx` は終了コード 3 で止まる（HTML は書いてある）。見本は `examples/sample_paper/`（型 research・章の型「論文」・架空の値）。

## 並べ方

| deck.json | Word |
|---|---|
| deck の `name`・表紙の章の文・`presenter`・`date` | 題の上の「REPORT ・ 日付」・題（書式 Title）・副題・著者 |
| 章 `section` = 要旨 / 概要 | 見出し 1「要旨」（番号なし）＋ 段落（枠で囲まない） |
| 章 `section` = 目次 | 見出し 1「目次」＋ Word の目次フィールド（開いて「フィールドの更新」で埋まる） |
| 章 `section` = 付録 / バックアップ | 見出し 1（番号なし）。予備スライド（低い役割の文・図）もここに入る |
| それ以外の章 | 見出し 1「N　章の名前」 |
| スライド | 見出し 2「N.M　スライドの題」＋ 段落 1 つ。題が章の名前と同じスライドは小見出しを立てない |
| 段落 | 結論 1 行（`props.lead`・太字）＋ 本文の文（高い役割）＋ ノート（`notes` と中の役割の文）。字下げ 1 字。文末に「。」が無ければ足す |
| 文の `props.math` | 段落の後に Word の数式（組んだ形）を中央に置き、右に式番号 (N) |
| 図 | 段落の後に画像（中央・幅 12 cm・高さ 8 cm まで）＋「図 N　キャプション」（書式 Caption）。番号は出てくる順 |

- **章の型「論文」**（`types/research.json` の `paper`）は 表紙・要旨・目次・背景・方法・結果・考察・付録 の順。番号は背景から 1 になる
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
- 見本の書式は tech-report の HTML レポートと同じ見た目（minimal な document-style）: A4・左右 2.8 cm／上下 2.5 cm・全部 游ゴシック・本文 10 pt（行間 1.6・段落の後に 6 pt・左揃え・字下げなし）・題の上に字間を空けた灰色の小見出し「REPORT ・ 日付」・題 20 pt 太字・副題は灰色・表紙の下に墨の太い罫（2 pt）・章の見出し 13 pt 太字で下に墨の細い罫・見出しの番号は灰色・キャプションは灰色 8.5 pt で「図 N」だけ墨・色は墨 #111111 と灰 #787774 だけ・フッター中央に灰色のページ番号・図は幅 12 cm／高さ 8 cm まで
- テンプレートの本文は消し、書式と用紙（セクションの設定）だけを使う
- 使う書式名は Word の標準の名前だけ（Title・Heading 1・Heading 2・Normal・Caption・Table Grid）。会社のテンプレートがこれらを決めていれば、その見た目になる
- **会社のテンプレート本体はリポジトリに入れない。** 置き場所を指すだけ

## 回帰チェック

`regress.py` は Word も比べる（前後の両方のビルダーが `--docx` を知っているときだけ）。段落ごとに（書式の名前・文字・式・図の有無）を並べ、変わった・増えた・消えた段落を番号つきで出す。
