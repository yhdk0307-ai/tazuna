# 朝の運用（1 回分）

定期実行「[Scheduled] P0 morning」（毎日 6:30 JST・**Haiku**・回のたびに新しいセッション）。2026-12-05 に token-collect（6:30）と ops-check（7:00）を 1 本にまとめた（どちらも朝 1 回・Haiku で足り、定期実行を減らすため）。

1. `<hub>/ops/token-collect.md` のとおりに 1 回行う。
2. 続けて `<hub>/ops/ops-check.md` のとおりに 1 回行う（定期実行の点検 `auto.mjs triggers` を含む）。
3. 1 で失敗しても 2 は行う。知らせるのは、それぞれの手順書が「知らせる」と書いたときだけ。
