# token-collect（毎日 1 回）

**hub 当番**が 1 日 1 回、朝の仕事の回に `ops/hub-duty.md` の 5f として行う。読む部分（手順 2〜4）は **Haiku の子**（Agent ツール・前面）に任せ、hub 当番は 5 行の要約だけ受け取る。決まった処理はスクリプト。AI がするのは、セッションの実測を MCP の `list_events` で読んで行にすることだけ（スクリプトは MCP を呼べない）。2026-12-04 計画シート token_budget_20261204。

1. 取り込む: `git fetch -q origin +refs/heads/main:refs/remotes/origin/main +refs/heads/usage:refs/remotes/origin/usage +refs/heads/review-replies:refs/remotes/origin/review-replies` → `git checkout -q --detach origin/main`。
2. 集める相手: まず MCP の `list_triggers(all_in_account: true, limit: 100)`（組織が許さなければ引数なし）の結果を `triggers.json` に保存し、`node .claude/skills/tazuna-auto/bin/auto.mjs token-sessions --triggers triggers.json --dir <hub>`（`[{ session, label, project, case, thread, kind }]`。kind は infra（定期実行＝インフラ）・thread・duty・watcher。2026-12-12 からインフラも測る: 続くセッションは `persistent_session_id`、毎回新しい回は最後の回の `session_id` で、`per_run`・`runs_per_day`・`want_model`・`trigger` が付く）。
3. セッションごとに `list_events(session_id, kinds=["result"], limit=40)` を呼び、**いちばん新しい `result`** の `internal_anthropic_catchall` から行を作る:
   - `cost` = `total_cost_usd`（累計）
   - `by_model` = `modelUsage` の `{ モデル: costUSD }`
   - `context` = `usage.iterations[0]` の `cache_read_input_tokens + cache_creation_input_tokens + input_tokens`
   - `at` = その `result` の時刻（ISO）
   - `session`・`label`・`project`・`case`・`thread`・`kind`（と、あれば `per_run`・`runs_per_day`・`want_model`・`trigger`）は 2. のまま
   - 読めない・`result` が無いセッションは飛ばす（止めない）。
   - **誰が読めるか**（2026-12-23 の実測）: ほかのプロジェクトのセッションの実測は、hub 当番の続くセッションからは読める。回のたびに新しいセッションと、新しく立てた続くスレッドからは「not served」で読めない。だからこの集計は hub 当番（とその子）が回す。子でも読めないときは、hub 当番が自分で `list_events(session_id, kinds=["result"], limit=20)` を全件 1 回の応答に並べて読む（1 件ずつ呼ばない）。
4. 行を `rows.json`（一覧）に書き、`node .claude/skills/tazuna-auto/bin/auto.mjs token-add rows.json --dir <hub>`。usage ブランチの `claude.json` に足して push する（35 日分を残す。`github.json` はそのまま）。
4b. インフラの見張り（2026-12-12 計画シート infra_token_20261212）: `node .claude/skills/tazuna-auto/bin/auto.mjs infra-check --mail --dir <hub>`。見込みが目安（`room.json` の `usage.infra_budget_pct`・既定 10%。役ごとの 1 日の目安は `usage.infra_roles`・無い役は 1 ドル）を超えた・設定と実際のモデルが違う・続くセッションの文脈が 20 万を超えた役があれば、その役のプロジェクトの `mail/<P>/` に依頼を 1 通置く（1 日 1 通まで）。置いたら mail だけの PR を作り、`auto.mjs mail-close --dir <hub>` が 0 ならマージして（権限移譲 merge-mail-close）`auto.mjs ring open --dir <hub>`。同じ止まりは System Issues にも出る（`auto.mjs audit`）。
5. 自動ブレーキ: `node .claude/skills/tazuna-auto/bin/auto.mjs token-brake --dir <hub>`。1 行出たとき（かかった・解けた）だけ、`<hub>/token_mode.json` の変更で PR を作ってマージし（権限移譲 merge-token-mode）、その 1 行をこのスレッドの報告と統括へ（`message_coordinator`）知らせる。何も出なければ何もしない。カードは出さない。
6. ボタン: `node .claude/skills/tazuna-auto/bin/auto.mjs token-mode-apply --dir <hub> --ref origin/review-replies`。`トークン設定を変えた: …` が出たら、`<hub>/token_modes.json` だけの PR を作ってマージする（同じ決まり）。
7. 配信は hub 当番が節目で行う。ここでは配らない。
8. 失敗（list_events が読めない・push できない）は、同じ失敗を 6 時間に 1 回まで 1 行だけ知らせる。順調なら何も書かずに終える。
