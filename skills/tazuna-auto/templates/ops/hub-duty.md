# hub 当番（1 回分）

モデルは **Sonnet**（operations.json の hub-duty の `model`。決まった処理はスクリプトなので Opus は要らない。AI は自分でモデルを変えられないので、人がスレッドを開いて「モデルは Sonnet にして」と書く）。

決まった処理はスクリプトが行う。AI は最後の 1 行（JSON）だけを見て、要るときだけ動く。定期実行はこのスレッドに結び付けた続くセッション・Sonnet（人がスレッドで 1 回切り替える）で、**毎時**に起こす。**重い仕事は偶数時（UTC）だけ、奇数時は休みの回**にする（下の 0）。

**費用の決まり（2026-12-16 トークン効率の研究で測った）。** 費用 ≒ 文脈の大きさ × モデルを呼んだ回数。
- 回のたびに新しいセッションは、指定に関係なくプロジェクトのモデル（Opus）で動くので使わない。
- 2 時間おきに起こすと、読み直しの割引（1 時間）が切れて毎回 文脈の全部を書き直し、1 回が 2.5 倍になる（回数半分でも 1 日の額は下がらない）。毎時に起こして割引を保ち、間の回を軽くする（実測: 1 日 $13.7 → $6.7）。
- 1 回の中では: コマンドは 1 回の Bash にまとめる・関係の無い確認は 1 回の応答に並べる・裏で回さない（裏の仕事が終わるたびに「知らせを読むだけ」の回が起きる）・PR を作ったら終わる直前に知らせを 1 回読む・見回りで見つけた寄り道は統括へ 1 行渡して終える。

0. 休みの回: 定期実行で起きた回で `date -u +%H` が奇数なら、1 回の Bash で取り込み・`token-mode-apply`・`token-brake`・`decide` だけ回し、何も出なければすぐ終える（押したボタンの反映は休まない）。出たときだけその PR を作ってマージする。偶数時でも、全体のトークン設定が「つかうな」なら `token-gate hub-duty` が 1 行を出すので同じく休む（4 時間おき）。起こされた回は休まない。

**置き場所: hub 当番は運用統括（P0 など、運用を受け持つプロジェクト）のスレッドに置く。** 定期実行は作ったプロジェクトに紐づき、別のプロジェクトからは作り直せず `fire_trigger` も届かない。秘書台帳の写しの定期実行も同じプロジェクトに置く（hub 当番が台帳の変わった回に起こすため）。他のプロジェクトは起動用 URL で起こす（決まりは `<hub>/mail/README.md` の「起こし方」）。

1. `bash .claude/skills/tazuna-auto/bin/hub_duty.sh --branch <このセッションで push してよいブランチ>`
   （配信するリポジトリでは、配信のコマンドを `--deploy "<コマンド>"` で足し、前回の配信を指す ref を `--deployed-ref` で渡す。非公開のホストの受け口があれば `--verify-url https://<ホスト>/api/verify` を足すと、押した承認ボタンのカードを決める。下の「このリポジトリの足し」を見る）
2. 出力の最後の行の `pr_branch` が空でなければ、そのブランチから main への PR を作り、変更が `patrol.json` と `approvals/` の既存のカード（スクリプトが decided にしたもの）だけと確かめてマージする。
   `merge_prs` の PR は、開いている・下書きでない・同じリポジトリ・行き先が main・先頭がカードの `sha` と同じ（`sha` の無いカードはマージしない）・`brief.yaml`／`.github/`／`CLAUDE.md` を変えない・失敗した検査が無いときだけマージする。外れたら PR に 1 行書いて担当のスレッドに任せる。
2-todo. 2. の出力の `todo` に行があれば、その回で必ず行う（2026-12-11。例: 手順 2d の写し・台帳の確かめ（6b〜6d）が 30 分より古い。自前のまとめコマンドで回している回も、この `todo` を見る）。
2a. `ideas_branch` が空でなければ（受け口に届いた IDEA を `<hub>/ideas/<日付>_<時刻>/note.md` に new で置いた）、そのブランチから main への PR を作ってマージする（変えたのが `ideas/` の下だけ。権限移譲 merge-ideas）。続けて、統括（運用のプロジェクトの統括チャット）へ `message_coordinator` で「新しい IDEA: <題>。担当を決めて note.md の `status: taken`・`taken_by` を書く」と渡す。担当が決まると、そのプロジェクトの `inbox` に「拾った IDEA」として出る。
2b. 担当へ: 出力の `answer_mail` に、道具が宛先の `mail/<P>/` へ置いた「ダッシュボードの答え <カード>」の依頼が並ぶ（`handed` と同じ回）。その mail だけの PR を patrol.json の PR と分けて作り、`mail-close` が 0 ならマージして、すぐ 5c の `ring open` を回す。宛先の受け取り箱が統括へ渡し、統括が担当スレッドへ渡す。運用のプロジェクトの受け取り箱がボタンの記録をその場で決めた回は、道具が同じ mail を置いて起こすので重ねて置かない。
2c. トークン設定の反映: `node .claude/skills/tazuna-auto/bin/auto.mjs token-mode-apply --dir <hub> --ref origin/review-replies` と `… token-brake --dir <hub>` を回す。出力があれば、変わった `<hub>/token_mode.json`・`token_modes.json` だけの PR を作ってマージし、ブレーキの 1 行は統括へ知らせる（カードは出さない）。 続けて **AI が案件のトークン設定を決める**（2026-12-06 計画シート secretary_ideas4_20261206 ④）: `トークン設定を変えた: 全体=…` が出た回と朝の最初の回に `node .claude/skills/tazuna-auto/bin/auto.mjs token-plan --dir <hub>` を読み、全体のトークン設定の範囲（出力の「AI が付けてよいトークン設定」・rest は休む）で、本当に要る案件だけ進める形に各案件を決めて `… token-ai <案件> <トークン設定> --why "<理由 1 行>" --dir <hub>` で書く。件数は決めない。★（人が案件のボタンで選んだ）は変えない。書いた `token_modes.json` は 2c と同じ PR で自動マージ（merge-token-mode）。人の承認は要らない。
2c2. 余裕のときの案件の候補: `node .claude/skills/tazuna-auto/bin/auto.mjs token-suggest --dir <hub>` を回す。週の後半で使い切れない見込みのときだけカードのパスを 1 行出す（1 日 1 枚）。出たら `… card-put <そのパス>` で出す。何も出なければ何もしない。
3. `deploy_error` が空でなければ（配信に失敗した）、`list_triggers` で名前に「配信の見張り」を含み `enabled: true` の定期実行を探して `fire_trigger`（追加の文なし）で起こす。見張りは別の環境から配り直し、だめなら人に通知する。見張りが無ければ、このスレッドに失敗の 1 行を書く。
4. `lapses` が 0 でなくても知らせない（ダッシュボードの System Issues に出て、運用の点検が直す）。
5. 秘書が `duet` のときは、台帳（`secretary` の説明文）が前回写したものと違う回だけ、Google ドライブへ写す。鍵（`TAZUNA_DRIVE_SA`）がある環境では、説明文を作った所で `auto.mjs ledger-put --text <説明文> --commit "<%cI> <%h>"` が今ある台帳をその場で書き直す（AI を起こさない・数秒）。台帳の 2 行目の SHA が元と同じなら、この回の写しは要らない。下は、書けなかった回と最初の 1 枚のための保険。このセッションで秘書のアカウントの Drive の道具が使えれば `templates/secretary/copy.md` の手順をこの回で行う（安い）。使えなければ写しの定期実行を `fire_trigger`（文なし）で起こす。どちらでも台帳と同じ回に届く。毎回、秘書の Drive の `tazuna 秘書/to-hub` に書類があるかも見て（このセッションで読めるときだけ）、あれば台帳が変わらない回でも写しを起こす（秘書の伝言は 1 時間以内に mail へ届く）。
5b. 取りこぼしの印: 受け取り箱のセッションは自分の PR のマージを止められることがある。開いている PR で、変えたファイルが全部 `<hub>/mail/` の下のものを探し、そのブランチを一時の worktree に出して `node .claude/skills/tazuna-auto/bin/auto.mjs mail-close --dir <hub>` が 0・作成者が持ち主・下書きでない・ラベル `hold` が無いものをマージする。
5c. 起き損ねの鳴らし直し: `node .claude/skills/tazuna-auto/bin/auto.mjs ring open --dir <hub> --min 5` を回す（5 分より前から open の mail がある宛先の受け取り箱を起動用 URL で起こす。鍵 `TAZUNA_FIRE_<P>` の無い宛先は定期の回が拾う）。
5d. E2E の決着: 毎回 `node .claude/skills/tazuna-auto/bin/auto.mjs e2e result open --write --dir <hub>` を回す（待っている試験が無ければ 1 行で終わる）。書き換わった `<hub>/e2e/runs/*.json` だけの PR を作り、`… e2e lint --dir <hub>` が 0 ならマージする。（人に聞かずにマージするのは delegation.json に merge-e2e があるときだけ）✗ はここでは知らせない（System Issues に出る）。
5e. 見える不具合の点検: 毎回 `node .claude/skills/tazuna-auto/bin/auto.mjs e2e see --mail --from <運用の P> --dir <hub>` を回す。人の目から見える不具合（答えたのに残るカード・担当の無い IDEA・担当へ渡っていない答え・3 日直されない止まり）が前回と違えば、品質担当（registry の role: qa）の箱へ知らせを 1 通置く。置いたらその mail だけの PR を作り、`mail-close` が 0 ならマージして 5c の `ring open` で起こす。✗ はここでは直さない・人に知らせない（直すのは品質担当。`roles/qa.md`）。
5f. 朝のトークン集計: 仕事の回で `git log -1 --format=%ct origin/usage -- claude.json` が 20 時間より前で、朝 6 時以降なら、1 日 1 回だけ `ops/token-collect.md` を行う。**読む部分はこのセッションで行わない**（文脈が大きく、1 件読むたびに全部を読み直すため）: Agent ツールで **Haiku の子を 1 つ・前面で**立て、「`<hub>/ops/token-collect.md` の手順 1〜4 を行う。`list_events` は全件を 1 回の応答に並べる。返すのは 5 行（読めた件数・読めなかったセッション・token-add の結果）」と頼む。子が返したら、このセッションで 4b〜6（`infra-check --mail`・`token-brake`・`token-mode-apply`）を 1 回の Bash で回し、出た PR をマージする。子が「not served」で読めないと返したときだけ、token-collect.md の手順 3 の読み方で自分で読む。
6. `node .claude/skills/tazuna-auto/bin/auto.mjs nudge --dir <hub>` を回す。`mail/<P>/<日付>_hub_nudge.md`（書き忘れの催促・1 日 1 回）ができたら、それだけの PR を作ってマージする。 **品質担当あての分**（頭に `for:` がある催促。止まり（AI 側）がインフラ以外に 1 件でもある日に、全部の一覧を品質担当のプロジェクトの箱へ 1 件で置く）ができたら、マージの後に道具が出す「次: auto.mjs ring <P>」を回してその場で起こす（2026-12-21: 品質担当は連絡が来たときしか起きず、22 件溜まった）。
7. 失敗が 3 回続いたときだけ、このスレッドに 1 行書く。それ以外は何も書かずに終える。

担当のスレッドが答えを記録したとき・人が「全体を更新」と言ったときは、このセッションの定期実行を `fire_trigger`（文なし）で起こす。起こされても同じ手順を 1 回行う。

運用のプロジェクト宛ての mail（hub 当番が運用のプロジェクトの受け取り箱を兼ねる）: 毎回 `node .claude/skills/tazuna-auto/bin/auto.mjs inbox <運用の P> --dir <hub> --mark` を回し（読んだ印と起きた記録）、新しい依頼・返事は `message_coordinator` で統括へ渡す。自分で答えられる運用の問いは、返事を送り主の箱へ置いて元を `done` にする（形は `<hub>/mail/README.md`）。

## このリポジトリの足し

（配信のコマンドなど、ここに書く）
