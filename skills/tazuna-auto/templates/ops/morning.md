# 朝の運用（1 回分）

定期実行「[Scheduled] P0 morning」（毎日 6:30 JST・**Haiku**・回のたびに新しいセッション）。運用の点検（ops-check）だけを行う。

1. `<hub>/ops/ops-check.md` のとおりに 1 回行う（定期実行の点検 `auto.mjs triggers` を含む）。
2. 知らせるのは、手順書が「知らせる」と書いたときだけ。

token-collect（料金と文脈の大きさの集計）は hub 当番が行う（`ops/hub-duty.md` の 5f）。回のたびに新しいセッションからは、ほかのプロジェクトのセッションの実測が読めないため。
