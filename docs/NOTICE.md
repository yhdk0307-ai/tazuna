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
