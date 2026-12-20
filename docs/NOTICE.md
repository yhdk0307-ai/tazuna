# NOTICE — 取り込んだ外部の資料

tazuna docs の次の部分は、MIT ライセンスで公開されている外部の資料作成スキル（consulting-pptx-skill）の
規約・検査・レビュー手順・部品の一覧を参考に、tazuna の流れ（deck.json が正本・ページの直接編集・テンプレートへの流し込み）に合わせて書き直したもの。
元のコード・文はそのまま写していない。社名・製品名は商標なので、この出典の記述にだけ使う（ファイル名・部品名・画面には使わない）。

| tazuna の部分 | 参考にしたもの |
|---|---|
| `fresh_eye.py`（読み直しの依頼文: 最初に自由記述・9 つの破綻・7 つの観点） | `references/content-review-prompt.md` |
| `types/tech_talk.json` の `rules`・`deck_model.py` の W_MULTI_SENTENCE / W_TRAILING_PERIOD | `references/slide-rules.md` |
| `types/consult.json`（章立て・タイトル 40 字・です／ます止め・結論の帯・見出しの明朝） | `references/slide-rules.md` |
| `parts/catalog.json`（部品帳: 62 型・6 章の分け方・各部品が見せるもの・要るデータ） | `templates/freeform_parts_16x9.html`・`templates/freeform_parts_more_16x9.html`・部品の見本帳 |
| `check_layout.mjs`（はみ出し・重なり・空き 40% 超） | `scripts/check_layout.mjs` の検査項目 |

出典: https://github.com/carnot-tech/jinba-consulting-pptx-skill（README での名前は consulting-pptx-skill）

```
MIT License

Copyright (c) 2026 Carnot AI Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 論文の見本の数値と図（examples/sample_paper・examples/sample_tech_paper）

- 数値と図は、pvlib python（BSD-3-Clause・© pvlib python Developers）のソースに同梱の公開データから `analysis/analysis.py` が計算したもの。生データはこのリポジトリに入れない（図・集計値・係数だけ）。
- `sample_paper`: 定格 333 kW の系統連系インバータの試験データ（pvlib `tests/data/inverter_fit_snl_meas.csv`）と、NREL の TMY3（`pvlib/data/723170TYA.CSV`）。
- `sample_tech_paper`: Baseline Surface Radiation Network（BSRN）パイエルヌ局（MeteoSwiss）の 2016 年 6 月の 1 分値（pvlib `tests/data/bsrn-lr0100-pay0616.dat`）。出典: A. Driemel et al., Earth System Science Data 10 (2018) 1491–1501。

## 発表資料の手本（examples/sample_inverter・examples/sample_hymech）

人が頁ごとに見比べて直した、発表資料の手本 2 本（2026-12）。

- `sample_inverter`（発電量予測のためのインバータ効率モデル・13 枚）: 数値とグラフは `sample_paper` と同じ公開データ（pvlib python 同梱・BSD-3-Clause）から計算したもの。グラフの書式は SciencePlots（MIT・© John D. Garrett）。2 枚目のインバータの等角図は Colorfigures（MIT・April Zhu）の作法で描いたもの。
- `sample_hymech`（物理モデルのずれを、読める式で直す・12 枚）: 公開論文 L. Rossi, F. Bezzo, M. Barolo, "HyMech: AI-driven framework for physics-informed discovery of interpretable hybrid models", Computers and Chemical Engineering 210 (2026) 109634, https://doi.org/10.1016/j.compchemeng.2026.109634 の要約と再計算。論文は CC BY 4.0（http://creativecommons.org/licenses/by/4.0/）。2 枚目の図 `figures/paper_fig1_workflow.png` は論文の図 1 を取り出したもの（中身は変えていない）。ほかのグラフは論文の事例 1 を見本の側で再計算して描いたもので、論文の図ではない。文章は日本語で要約し、言い回しを変えている。
