# 運用の点検（1 回分）

1. `node .claude/skills/tazuna-auto/bin/auto.mjs ops --dir tazuna/hub` を回す。
2. ✗ の役があれば、その役のスレッドの定期実行を確かめ、止まっていれば作り直す（`operations.json` の cron と prompt のとおり。名前は「[Scheduled] <project> <role>」）。名前がこの形でない定期実行は、名前だけ直す。スレッドが無ければ立て直す。
2b. 番人（2026-12-01。プロジェクトは外から起こせないので、各プロジェクトの中で番人が見に行く）: `registry.json` のプロジェクトごとに（`wake` が interval のものを除く）、`list_triggers`（`all_in_account: true`）で「[Scheduled] <P> inbox」（旧名「【定期実行】<P> 受け取り箱…」）の定期実行が有効か確かめる。無ければ `operations.json` の inbox の cron と prompt（`ops/inbox.md`）で、そのプロジェクトの続くスレッドに作る（そのスレッドが番人を兼ね、朝夕の回で見張りを動かし直す）。運用のプロジェクトは hub 当番が番人を兼ねる。System Issues の「宛先が mail を読んでいない」（未読 3 時間）と「受け取り箱が止まっている」（起きた記録 `mail/<P>/_seen.json` が 14 時間古い）は、番人が無いか止まっている印（物差しの正本は `tazuna/hub/mail/README.md`）。
2c. モデル: `operations.json` で `model` を決めた役（hub 当番は Sonnet・受け取り箱の番人は Haiku）は、そのスレッドのセッションを `get_session` で見て、`session_context.model` が違えば札を 1 件足す（「<スレッドの名前> を開いて『モデルは <名前> にして』と書く」。AI は自分でモデルを変えられない）。新しく立てたスレッドも同じ。
3. 自分のステータス `tazuna/hub/threads/<このスレッドの id>.json`（role は「ops-check」）の `updated` を今日にし、`now` に点検の結果を 1 行で書く。そのファイルだけの PR を出してマージする（ステータスだけの PR は AI がマージしてよい）。
4. 直せない止まりが残ったときだけ、札を 1 件足す（`tazuna/hub/approvals/`）。✗ が無ければ何も書かずに終える。
