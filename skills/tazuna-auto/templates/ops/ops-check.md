# 運用の点検（1 回分）

1. `node .claude/skills/tazuna-auto/bin/auto.mjs ops --dir tazuna/hub` を回す。
2. ✗ の役があれば、その役のスレッドの定期実行を確かめ、止まっていれば作り直す（`operations.json` の cron と prompt のとおり。名前は「[Scheduled] <project> <role>」）。名前がこの形でない定期実行は、名前だけ直す。スレッドが無ければ立て直す。
2b. 番人（2026-12-01。プロジェクトは外から起こせないので、各プロジェクトの中で番人が見に行く）: `registry.json` のプロジェクトごとに（`wake` が interval のものを除く）、`list_triggers`（`all_in_account: true`）で「[Scheduled] <P> inbox」（旧名「【定期実行】<P> 受け取り箱…」）の定期実行が有効か確かめる。定期実行の結び付き先（`persistent_session_id`）が registry の `wake.session` と同じかも見る（番人を作り直したのに古いセッションに結び付いたままだと保険が効かない）。無い・違うときは、そのプロジェクトの `mail/<P>/` に「`operations.json` の inbox の cron と prompt（`ops/inbox.md`）で、番人のセッションに結び付けて作り直して」と依頼を置く（定期実行は別のプロジェクトからは作れない・直せない。2026-12-04 確認）。運用のプロジェクトは hub 当番が番人を兼ねる。System Issues の「宛先が mail を読んでいない」（未読 3 時間）と「受け取り箱が止まっている」（起きた記録 `mail/<P>/_seen.json` が 14 時間古い）は、番人が無いか止まっている印（物差しの正本は `tazuna/hub/mail/README.md`）。
2c. モデル: `operations.json` で `model` を決めた役（hub 当番は Sonnet・受け取り箱の番人は Haiku）は、そのスレッドのセッションを `get_session` で見て、`session_context.model` が違えば札を 1 件足す（「<スレッドの名前> を開いて『モデルは <名前> にして』と書く」。AI は自分でモデルを変えられない）。新しく立てたスレッドも同じ。
3. 自分のステータス `tazuna/hub/threads/<このスレッドの id>.json`（role は「ops-check」）の `updated` を今日にし、`now` に点検の結果を 1 行で書く。そのファイルだけの PR を出してマージする（ステータスだけの PR は AI がマージしてよい）。
4. 直せない止まりが残ったときだけ、札を 1 件足す（`tazuna/hub/approvals/`）。✗ が無ければ何も書かずに終える。
