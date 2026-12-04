# 統括の受け取り箱（番人の回し方と 1 回分）

`<P>` は自分のプロジェクトの番号。やりとりの決まりの正本は `tazuna/hub/mail/README.md`（形・流れ・起こし方・物差し）。

1. `git fetch origin main review-replies && git checkout --detach origin/main`
2. `node .claude/skills/tazuna-auto/bin/auto.mjs inbox <P> --dir tazuna/hub --mark` を回す。自分宛て（人の答え・`mail/<P>/` の依頼と返事・拾った IDEA）が出る。`--mark` が新しい依頼に読んだ印（`status: read`・`read_at`）を付け、起きた記録 `mail/<P>/_seen.json` を書く（宛先が 0 件でも毎回）。
3. 変わったファイル（`mail/<P>/` の印と `_seen.json`）だけの PR を出してマージする（`auto.mjs mail-close --dir tazuna/hub` が 0 なら AI がマージしてよい）。
4. 統括宛ての件（依頼・返事）は `message_coordinator` で統括のチャットに知らせる（統括のチャットは起こされないので、受け取り箱が知らせないと気づかない）。担当スレッドがある件は要点をまとめて渡す。簡単なものは自分で片づける。
   - 片づけたら、返事を送り主の箱 `mail/<送り主>/<日付>_<P>_<題>.md`（`kind: reply`・`reply_to`）に新しく置き、元の依頼を `status: done`（見送りは `declined`）にして末尾に 1 行（例「済み。返事は mail/P3/…」）。送り主の番人が拾う（鳴らすことはしない）。この PR も `mail-close` が 0 ならマージしてよい。
   - `status: read` のまま 3 日たつと System Issues に「返事が遅れている」が出る。担当へ催促する。
   - `from: hub` の催促（`_hub_nudge.md`・ステータスの書き忘れ）は、担当スレッドにステータスを書き直させ、済んだら done にする。
5. 人の答えを片づけたら、担当スレッドのステータス `tazuna/hub/threads/<id>.json` の `answered` に札の id（シートならシート名）を足す（ステータスだけの PR は AI がマージしてよい）。
6. 秘書へは `mail/S/` に `kind: reply` か `notice` で置く（台帳の「連絡: 秘書への返事」に載る）。宿題が 0 件なら 3. だけして終える。

**番人**（registry の自分のプロジェクトの `wake`。書かなければ番人。決まりの正本は `tazuna/hub/mail/README.md` の「起こし方」）: この受け取り箱のセッションが番人を兼ねる。

1. 動かす前に、同じ見張りがもう動いていないかを見る（`pgrep -af 'auto.mjs watch <P>'`。二重に動かさない）。動かすときは**毎回** `git fetch -q origin main review-replies && git checkout -q --detach origin/main` で main に合わせてから（古い道具のまま動かさない）、裏で `node .claude/skills/tazuna-auto/bin/auto.mjs watch <P> --dir tazuna/hub` を動かし（claude.ai なら Bash の run_in_background・timeout 7200000）、ターンを終える。待っている間は何もしない（AI を使わない）。見張りは 30 分ごとに生きている印を `watch/<P>` へ押す（ダッシュボードの Operation と System Issues に出る）。
2. 見張りが終わって起こされたら、出力の最後の行を見る。
   - `WAKE mail …` / `WAKE replies` → 上の 1〜6 を 1 回行う。人の答えは、札の `thread` のスレッドへ「札 <id> に <答え> と答えが来た。カード（札の `card`）を閉じて続けて」と同じプロジェクトの中の伝言（send_message）で渡す。直接渡せないときは統括へ渡せば統括が転送する。
   - `WAKE remind …` → 前に知らせたのに 6 時間たっても open のままの mail（渡しそこね）。担当スレッドへもう一度伝言で渡し、届かない・担当が分からないときは `message_coordinator` で統括へ上げる。片づいたら `status: done` にする（open のままだと 6 時間ごとにまた起きる）。
   - `UPDATE` → 見張りの道具が main で新しくなった。何もしない（1. で main に合わせて動かし直す）。
   - `TIMEOUT` → 55 分たった印で、正常（止まったのではない）。何もせず 1. で動かし直す。動かし直すのをやめない。
   - どれも最後に 1. へ戻る（もう一度動かす）。
3. 保険の定期実行（「[Scheduled] <P> inbox」。このセッションに結び付けて作る。朝夕 7:40・18:40、運用のプロジェクトは毎時）の回でも、見張りが動いていなければ 1. を行う（コンテナが入れ替わると裏の見張りは消えるため）。定期実行は**そのプロジェクトのスレッドからしか作れない・直せない**ので、番人のセッションを作り直したら、同じ回に古い定期実行を止めて新しいセッションに作り直す。
- `wake` が `{ "type": "interval", "every_min": N }` なら番人は置かず、N 分おきに 1〜6 を回す。
- **強制 push（`--force`・`-f`）はしない**。PR のブランチは毎回 `origin/main` から新しい名前で切る（同じ名前を使い回して押し直すと、他の未マージの PR の中身を消す。2026-12 に 2 回）。例外は見張りが押す生きている印 `watch/<P>` だけ。
- 番人のセッションは **Haiku** で動かし（operations.json の inbox の `model`。統括がスレッドを立てるときにモデルを指定できればそれで立てる。立った後は AI が自分でモデルを変えられないので、人がスレッドを開いて「モデルは Haiku にして」と書く）、小さく保つ（起きるたびに中身を読み直すので、長い会話を抱えると高くつく）。番人の仕事以外はしない。

**別のプロジェクトへ頼むとき**: `mail/<宛先>/<日付>_<自分>_<短い題>.md`（`to`・`from`・`kind: ask`・`status: open`・`at`）を main に入れるだけ。宛先の番人が 1 分以内に見つける（鳴らすことはしない）。
