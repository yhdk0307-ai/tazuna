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

1. 裏で `node .claude/skills/tazuna-auto/bin/auto.mjs watch <P> --dir tazuna/hub` を動かし（claude.ai なら Bash の run_in_background・timeout 7200000）、ターンを終える。待っている間は何もしない（AI を使わない）。動かす前に、同じ見張りがもう動いていないかを見る（二重に動かさない）。
2. 見張りが終わって起こされたら、出力の最後の行を見る。
   - `WAKE mail …` / `WAKE replies` → 上の 1〜6 を 1 回行う。人の答えは、札の `thread` のスレッドへ「札 <id> に <答え> と答えが来た。カード（札の `card`）を閉じて続けて」と同じプロジェクトの中の伝言（send_message）で渡す。直接渡せないときは統括へ渡せば統括が転送する。
   - `TIMEOUT` → 何もしない。
   - どちらも最後に 1. へ戻る（もう一度動かす）。
3. 朝夕の定期実行の回でも、見張りが動いていなければ 1. を行う（止まっていたときの保険）。
- `wake` が `{ "type": "interval", "every_min": N }` なら番人は置かず、N 分おきに 1〜6 を回す。
- 番人のセッションは **Haiku** で動かし（operations.json の inbox の `model`。AI は自分でモデルを変えられないので、人がスレッドを開いて「モデルは Haiku にして」と書く）、小さく保つ（起きるたびに中身を読み直すので、長い会話を抱えると高くつく）。番人の仕事以外はしない。

**別のプロジェクトへ頼むとき**: `mail/<宛先>/<日付>_<自分>_<短い題>.md`（`to`・`from`・`kind: ask`・`status: open`・`at`）を main に入れるだけ。宛先の番人が 1 分以内に見つける（鳴らすことはしない）。
