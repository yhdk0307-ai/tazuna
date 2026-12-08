# IDEA — 人のアイデアの置き場

人がダッシュボードの Idea から送ったもの（文と、図ツールで描いた図）の置き場。送った文はまず受け口の `ideas/<時刻>_idea.md` に届き、**hub 当番の毎時の `duty` が `ideas/<日付>_<時刻>/note.md`（status: new）に置いて**、ideas だけの PR をマージし、統括へ渡す。取り込んだ記録の名前は `ideas/.imported` に残る（消した後に同じものをまた置かないため）。

```
ideas/<YYYY-MM-DD>_<時刻>/
  note.md     ひとことと状態（hub 当番が置く）
  idea.json   図の正本（あれば。図ツールで開いて、人も AI も続きを直せる）
  idea.png    見る用（あれば）
```

`note.md` の先頭:

```
---
status: new          # new → taken → done / dropped
taken_by: P3-20      # 拾ったスレッドの code（taken から）
link: ""             # 形になった先（案件・図・資料）。done のとき
date: 2026-11-22
source: <受け口の記録のパス>
---
```

- 秘書（Duet）に「アイデア」と言ったものも、ここに `from: secretary` で入る（to-hub の 1 行目「宛先: IDEA」・「宛先: IDEA P3」なら `to: P3` が担当の候補で、その P の inbox にも出る。2026-12-06）。ダッシュボードの Idea に「秘書」の印で出る。
- 統括は new を担当へ振り分け（任されている）、`status: taken`・`taken_by` を書く。担当のプロジェクトの `inbox` に「拾った IDEA」として出る。
- new のまま 14 日たったら、統括がカードで「どうするか」を聞く。
- done / dropped は 30 日たったら統括が消す。形になったものは、正本がリンク先へ移る。
