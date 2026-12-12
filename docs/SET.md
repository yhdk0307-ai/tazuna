# 案件のセット — set.json

1 つの案件で作る部品（発表資料・論文・常駐レポート）を選び、互いのビューを上のタブで行き来できるようにする（2026-12-12 計画シート docs_set_20261212）。

```
<案件>/
├── set.json              ← セット（このファイル 1 つで部品を結ぶ）
├── slides/deck.json      ← 発表資料の正本（build.py → slides/interactive/）
├── paper/deck.json       ← 論文の正本（章の型 tech_paper か paper・build.py --docx → paper/interactive/paper.html）
└── report/explain.json   ← 常駐レポートの台本（tazuna-explain → report/index.html）
```

```jsonc
{
  "title": "小型ボートの抵抗の推定",
  "chosen": ["report", "paper"],          // 作る部品: slides（発表資料）/ paper（論文）/ report（常駐レポート）
  "parts": {
    "slides": { "view": "slides/interactive/review.html" },   // set.json からの相対パス
    "paper":  { "view": "paper/interactive/paper.html" },
    "report": { "view": "report/index.html" }
  }
}
```

- **正本は部品ごと**。発表の並びと論文の章立ては順が違うので分ける。中身は同じ構成ツリー（主張・柱・根拠）から起こす
- **タブ**: 資料の各ビュー（発表・確認・一覧・読み上げ・原稿・論文）と常駐レポートの上に「発表資料 ・ 論文 ・ 常駐レポート」が出る。いまの部品は出さない（常駐レポートでは太字）
- **選ばなかった部品**は薄く出し、押すと「案件「…」に論文を作って（set.json の chosen に paper を足す）」の依頼文をコピーする。AI はそれを受けて正本を起こし、`chosen` に足す
- **見つけ方**: `build.py` は deck.json と同じフォルダか 1 つ上の `set.json` を使う（`--set` で指定もできる）。tazuna-explain は台本の `"set"`（台本からの相対パス）か、台本と同じフォルダ・1 つ上の `set.json`
- **配信**: 部品のビューは set.json と同じ並びのまま置く（タブは相対パス）
- **選び方**: 案件の始めに、推奨を選んだカードで選ぶ（研究・解析 = 常駐レポート＋論文、講演・提案 = 発表資料）。あとから `chosen` に足してよい
