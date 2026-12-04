# hub 当番（1 回分）

モデルは **Sonnet**（operations.json の hub-duty の `model`。決まった処理はスクリプトなので Opus は要らない。AI は自分でモデルを変えられないので、人がスレッドを開いて「モデルは Sonnet にして」と書く）。

決まった処理はスクリプトが行う。AI は最後の 1 行（JSON）だけを見て、要るときだけ動く。定期実行は回のたびに新しいセッション（create_new_session_on_fire）・Sonnet・2 時間おきで動かす（続くセッションは文脈が太って料金が膨らむ。2026-12-04）。

**置き場所: hub 当番は運用統括（P0 など、運用を受け持つプロジェクト）のスレッドに置く。** 定期実行は作ったプロジェクトに紐づき、別のプロジェクトからは作り直せず `fire_trigger` も届かない。秘書台帳の写しの定期実行も同じプロジェクトに置く（hub 当番が台帳の変わった回に起こすため）。他のプロジェクトからは起こせないので、hub 当番のセッションが運用のプロジェクトの番人を兼ね、毎回の最後に `auto.mjs watch <運用の P>` を裏で動かして待つ（宛先の mail とボタンの記録が来たら起きる。決まりは `<hub>/mail/README.md` の「起こし方」）。

1. `bash .claude/skills/tazuna-auto/bin/hub_duty.sh --branch <このセッションで push してよいブランチ>`
   （配信するリポジトリでは、配信のコマンドを `--deploy "<コマンド>"` で足し、前回の配信を指す ref を `--deployed-ref` で渡す。非公開のホストの受け口があれば `--verify-url https://<ホスト>/api/verify` を足すと、押した承認ボタンの札を決める。下の「このリポジトリの足し」を見る）
2. 出力の最後の行の `pr_branch` が空でなければ、そのブランチから main への PR を作り、変更が `patrol.json` と `approvals/` の既存の札（スクリプトが decided にしたもの）だけと確かめてマージする。
   `merge_prs` の PR は、開いている・下書きでない・同じリポジトリ・先頭が札の `sha` と同じ・`brief.yaml`／`.github/`／`CLAUDE.md` を変えない・失敗した検査が無いときだけマージする。外れたら PR に 1 行書いて担当のスレッドに任せる。
2a. `ideas_branch` が空でなければ（受け口に届いた IDEA を `<hub>/ideas/<日付>_<時刻>/note.md` に new で置いた）、そのブランチから main への PR を作ってマージする（変えたのが `ideas/` の下だけ。権限移譲 merge-ideas）。続けて、統括（運用のプロジェクトの統括チャット）へ `message_coordinator` で「新しい IDEA: <題>。担当を決めて note.md の `status: taken`・`taken_by` を書く」と渡す。担当が決まると、そのプロジェクトの `inbox` に「拾った IDEA」として出る。
2b. 渡した記録（`handed`）は、宛先のプロジェクトの番人が受け口の記録を見て自分で拾う（鳴らすことはしない）。
2c. 構えの反映: `node .claude/skills/tazuna-auto/bin/auto.mjs token-mode-apply --dir <hub> --ref origin/review-replies` と `… token-brake --dir <hub>` を回す。出力があれば、変わった `<hub>/token_mode.json`・`token_modes.json` だけの PR を作ってマージし、ブレーキの 1 行は統括へ知らせる（札は出さない）。
3. `deploy_error` が空でなければ（配信に失敗した）、`list_triggers` で名前に「配信の見張り」を含み `enabled: true` の定期実行を探して `fire_trigger`（追加の文なし）で起こす。見張りは別の環境から配り直し、だめなら人に通知する。見張りが無ければ、このスレッドに失敗の 1 行を書く。
4. `lapses` が 0 でなくても知らせない（ダッシュボードの System Issues に出て、運用の点検が直す）。
5. 秘書が `duet` のときは、台帳（`secretary` の説明文）が前回写したものと違う回だけ、Google ドライブへ写す。このセッションで秘書のアカウントの Drive の道具が使えれば `templates/secretary/copy.md` の手順をこの回で行う（安い）。使えなければ写しの定期実行を `fire_trigger`（文なし）で起こす。どちらでも台帳と同じ回に届く。毎回、秘書の Drive の `tazuna 秘書/to-hub` に書類があるかも見て（このセッションで読めるときだけ）、あれば台帳が変わらない回でも写しを起こす（秘書の伝言は 1 時間以内に mail へ届く）。
5b. 取りこぼしの印: 受け取り箱のセッションは自分の PR のマージを止められることがある。開いている PR で、変えたファイルが全部 `<hub>/mail/` の下のものを探し、そのブランチを一時の worktree に出して `node .claude/skills/tazuna-auto/bin/auto.mjs mail-close --dir <hub>` が 0・作成者が持ち主・下書きでない・ラベル `hold` が無いものをマージする。
6. `node .claude/skills/tazuna-auto/bin/auto.mjs nudge --dir <hub>` を回す。`mail/<P>/<日付>_hub_nudge.md`（書き忘れの催促・1 日 1 回）ができたら、それだけの PR を作ってマージする。
7. 失敗が 3 回続いたときだけ、このスレッドに 1 行書く。それ以外は何も書かずに終える。

担当のスレッドが答えを記録したとき・人が「全体を更新」と言ったときは、このセッションの定期実行を `fire_trigger`（文なし）で起こす。起こされても同じ手順を 1 回行う。

運用のプロジェクト宛ての mail（hub 当番が運用のプロジェクトの受け取り箱と番人を兼ねる）: 毎回 `node .claude/skills/tazuna-auto/bin/auto.mjs inbox <運用の P> --dir <hub> --mark` を回し（読んだ印と起きた記録）、新しい依頼・返事は `message_coordinator` で統括へ渡す。自分で答えられる運用の問いは、返事を送り主の箱へ置いて元を `done` にする（形は `<hub>/mail/README.md`）。

## このリポジトリの足し

（配信のコマンドなど、ここに書く）
