# 統括の受け取り箱（起こされた 1 回分）

`<P>` は自分のプロジェクトの番号。やりとりの決まりの正本は `tazuna/hub/mail/README.md`（形・流れ・起こし方・物差し）。

1. `git fetch origin main review-replies && git checkout --detach origin/main`
2. `node .claude/skills/tazuna-auto/bin/auto.mjs inbox <P> --dir tazuna/hub --mark` を回す。自分宛て（人の答え・`mail/<P>/` の依頼と返事・拾った IDEA）が出る。`--mark` が新しい依頼に読んだ印（`status: read`・`read_at`）を付け、起きた記録 `mail/<P>/_seen.json` を書く（宛先が 0 件でも毎回）。 `kind: e2e`（E2E の試し）の mail には道具がその場で返事をして済みにする（担当へ渡さない・読まなくてよい）。
3. 変わったファイル（`mail/<P>/` の印と `_seen.json`）だけの PR を出してマージする（`auto.mjs mail-close --dir tazuna/hub` が 0 なら AI がマージしてよい）。
   - **mail を置く・返事をマージしたら、同じ回に `node .claude/skills/tazuna-auto/bin/auto.mjs ring open --dir tazuna/hub` を回す**（open の mail がある宛先の受け取り箱を起動用 URL で起こす。数十秒で起きる。鍵の無い宛先は「鍵なし」と出て、その P の定期の回が拾う）。
4. **返事に `thread:` がある（一覧に「→ 頼んだスレッド … へ今すぐ」と出る）ときは、その場で `message_thread` でそのスレッドへ渡す**（頼んだ側は返事を待っている。2026-12-06 P2 の返事に P3 が 1 時間気づかなかった）。
   **読んだ依頼は必ず誰かへ渡す。渡したら `node .claude/skills/tazuna-auto/bin/auto.mjs mail-hand mail/<P>/<ファイル>.md --to <lead かスレッドの id> --dir tazuna/hub` で渡した印（`handed`）を付け、3. の PR に入れる**（一覧に「→ 必ず渡す」と出る。2026-12-06 秘書の伝言を受け取り箱が既読にして誰にも渡さずに終え、人に聞かれるまで 30 分気づかなかった。印が無いまま 10 分たつと System Issues に出る）。担当が分からないときは統括（`--to lead`）。
   **起動用 URL で起こされた回には `message_coordinator`・`message_thread` が無い**（新しいセッションのため。`send_message` も届かない）。そのときは**直送**する: 一覧の「◆ 直送」に、渡す相手（担当スレッドと統括）のセッション・定刻・渡す文がそのまま出るので、`create_trigger` をその値のまま呼ぶ（相手のセッションに結び付けた 1 回だけの定期実行。定刻に相手のスレッドへ文が届く。2026-12-08 実測）。**カードの答えと、頼んだスレッドへの返事は担当へ直接・統括へは写し**。依頼・相談は統括へだけ（統括が割り振る）。作れたら、出ている `mail-hand … --to <担当の id か lead>` を付ける（「送り直し」と出た件は `--again`）。担当のステータスに `session` が無い件は統括へだけ送る（文に「担当へ渡して session を書かせる」と入っている）。統括の `session` も無いときだけ、一覧の「★」の 1 行（「統括へ（人の作業なし）: …」）をそのまま `post_message` で書き、`mail-hand … --to lead` を付ける。**実際に渡していない mail に `mail-hand` を付けない**（付けると見張りが取りこぼしを見逃す。2026-12-06 起こされた回が渡せないまま 49 件に印を付けかけた）。
   統括宛ての件（依頼・返事）は `message_coordinator` で統括のチャットに知らせる（統括のチャットは起こされないので、受け取り箱が知らせないと気づかない）。担当スレッドがある件は要点をまとめて渡す。簡単なものは自分で片づける。
   - 片づけは**道具で**: `node .claude/skills/tazuna-auto/bin/auto.mjs mail-reply mail/<P>/<ファイル>.md --body "<返事>" --dir tazuna/hub`（見送りは `--declined`）。元を done にして返事を送り主の箱（秘書は `mail/S/`）へ置く。手で sed しない（2026-12-06 E2E: `status: read` を探す sed が open のまま返事だけ出した）。PR は `mail-close` が 0 なら**人に聞かずにマージする**（聞くと止まる）。
   - 片づけたら、返事を送り主の箱 `mail/<送り主>/<日付>_<P>_<題>.md`（`kind: reply`・`reply_to`）に新しく置き、元の依頼を `status: done`（見送りは `declined`）にして末尾に 1 行（例「済み。返事は mail/P3/…」）。3. と同じく `ring open` で送り主を起こす。この PR も `mail-close` が 0 ならマージしてよい。
   - `status: read` のまま 3 日たつと System Issues に「返事が遅れている」が出る。担当へ催促する。
   - `from: hub` の催促（`_hub_nudge.md`・ステータスの書き忘れ）は、担当スレッドにステータスを書き直させ、済んだら done にする。
5. 人の答えを片づけたら、担当スレッドのステータス `tazuna/hub/threads/<id>.json` の `answered` にカードの id（シートならシート名）を足す（ステータスだけの PR は AI がマージしてよい）。
6. 秘書へは `mail/S/` に `kind: reply` か `notice` で置く（台帳の「連絡: 秘書への返事」に載る）。宿題が 0 件なら 3. だけして終える。

## 起こされ方（2026-12-06〜。番人の見張りはやめた）

受け取り箱は「[Scheduled] <P> inbox」の定期実行。**起動用 URL（定期実行の fire API）で起こされるたびに新しいセッションで動き**、上の 1〜6 を 1 回だけ行って終える（見張りを裏で回さない・続くセッションを持たない）。3. の PR の作成とマージはこの仕事の一部（人に聞かない）。**人のチャットには何も書かない**（2026-12-06 ユーザー「人に見せる文か AI 同士の話か分からない」）。担当への受け渡しは同じプロジェクトのスレッドへの伝言（`message_thread`・`send_message`）、渡す道具が無いときは `message_coordinator`（人には見えない）。**人へのお願いは書かない**（「お願い: …」も、カードへの答えの催促も、承認の依頼も）。人の作業が要りそうな mail（鍵の設定など）も、統括へ渡すだけにする。統括が今を確かめてから、ダッシュボードのカードとチャットで人に出す（2026-12-06 ユーザー「このチャット表示だと意味がわからない。認知負荷を高めている」: 受け取り箱の古い・誤った「お願い」と内部の用語が 1 日に 4 回人に届いた）。チャットに書いてよいのは、渡す道具が無い回の上の「統括へ（人の作業なし）」1 行だけ。既読にした・渡した・何も無かった・E2E の試しは書かない（終わりは `no_reply_needed`）。

| 誰が起こす | いつ |
|---|---|
| mail を置いた・返事をマージしたスレッド | 同じ回に `auto.mjs ring open`（数十秒） |
| hub 当番 | 毎回 `ring open --min 5`（置いたのに鳴らし忘れた分） |

鳴らしすぎ止め（道具の中）: `ring open` は、受け取り箱が最後に起きた時刻（`_seen.json`）より後に置かれた mail の宛先だけを鳴らす。起きた後も open のまま残る mail は 30 分おきにだけ鳴らし直す（箱どうしの鳴らし合いで 1 つの箱が 5 分に 8 回起きたため。2026-12-06）。今すぐ鳴らすときは `--force`。
| 秘書の to-hub の見張り（Cloudflare Worker・1 分おき・AI なし） | to-hub に書類が来たら P0 を起こす（下の WAKE tohub） |
| ダッシュボードの受け口 | ボタンが押された直後に P0 を起こす（下の WAKE replies） |
| 定期の回 | 朝夕 7:40・18:40（運用のプロジェクトは毎時）。鍵の無い環境の保険 |

- **起こされた文が `WAKE tohub …` で始まるとき（P0 だけ）**: 秘書が Google ドライブの to-hub に書類を書いた。**定期実行は起こさない**（起動用 URL で起きた回には定期実行を起こす道具が無い。2026-12-06 E2E で判明）。`node .claude/skills/tazuna-auto/bin/auto.mjs tohub-copy --dir tazuna/hub` が鍵で書類を読み、宛先の `mail/<P>/` に置く（書類は消さない。写しの定期実行があとで片付ける）。✓ が出たら、その mail だけの PR を作り `mail-close` が 0 ならマージして `ring open`。`ideas/…（IDEA）` が出たら（秘書の「宛先: IDEA」）、ideas/ だけの PR を別に作ってマージし（merge-ideas）、統括へ `message_coordinator`（無ければ `post_message`）で「新しい IDEA: <題>。担当を決めて note.md の status: taken・taken_by を書く（to があればその P が候補）」と渡す。そのあと 1〜6 も 1 回行う。
- **起こされた文が `WAKE lapse …` で始まるとき（どの P も）**: 見張り（Cloudflare Worker・AI なし）が、10・20・40 分止まっている連絡を見つけた（open のまま・読んだのに渡した印が無い・秘書の書類が mail に写っていない）。1〜6 を行い、名前の出た mail は必ず担当（分からなければ統括）へ渡して `mail-hand` を付ける。写っていない書類は `tohub-copy`（P0）。済んだら `message_coordinator`（無ければ `post_message`）で統括に 1 行（「止まっていた連絡を渡した: <題>」）。見張りは鍵 `TAZUNA_GH_READ`（GitHub の読み取りだけ）で mail を読む。置き方は hub の `ops/github-key.md`（使う側のリポジトリにだけ置く）。
- **起こされた文が `WAKE replies …` で始まるとき（P0 だけ）**: 人がダッシュボードのボタンを押した。**AI がすることは無い**。2. の `inbox P0 --mark` が、受け口で署名を確かめてカードを決め、カードだけの PR をマージし、`merge_on` が押されたカードの PR を条件どおりマージし、配信までする（出力の「■ ボタンの決定」の行）。2026-12-06 E2E: 起こされた Haiku が知らせを読まずカードが決まらなかったので、指示に頼らず道具に入れた。
- 鍵は環境変数 `TAZUNA_FIRE_<P>` か、`TAZUNA_FIRE` 1 つに `P0=… P1=…` と並べたもの（人が Default 環境に入れる。AI は値を見ない・表示しない）。定期実行の id は `tazuna/hub/fire.json`。P を足したときの手順は `tazuna/hub/mail/README.md` の「起こし方」。
- 受け取り箱のセッションは **Haiku**（operations.json の inbox の `model`）。受け取り箱の仕事以外はしない。
- **強制 push（`--force`・`-f`）はしない**。PR のブランチは毎回 `origin/main` から新しい名前で切る。

**他のプロジェクトのことで頼む・伝える前に確かめる**（2026-12-06 ユーザー「また時間を無駄にした」: P3 が要約の記憶を信じ、直し済みの P2 に依頼し人にも「P2 待ち」と伝えた）: その場で ① 自分の箱 `mail/<自分>/` に届いた返事 ② 相手の今の状態（定期実行の指示文は `get_trigger`・ファイルは `origin/main`）③ `auto.mjs e2e check --triggers <list_triggers の結果>` を確かめ、5 分以内に確かめた事実だけを書く。記憶・要約・前の回の結果で書かない。人に頼むのは AI にできない作業（鍵・共有）だけ。他のプロジェクトや仕組みの「今」は会話の記憶・要約に持たず、使う前に毎回実物（ファイル・mail・定期実行）から読み直す。道具も止める: `mail-add` は自分の箱に相手から 24 時間以内の mail（未読は日数によらず）があれば ✗ で置かない（開いて確かめてから `--checked`）、`e2e check` は指示文（`--triggers`）を渡さないと ✗。要約が入るほど長くなったスレッドは区切りで新しいスレッドへ引き継ぐ（引き継ぎは状態ファイルから）。

**別のプロジェクトへ頼むとき**: `node .claude/skills/tazuna-auto/bin/auto.mjs mail-add <宛先> --from <自分> --thread <自分のスレッドの id> --title <短い題> --body <本文> --dir tazuna/hub`（`--thread` が無い依頼は道具が止める。返事が来たら受け取り箱がそのスレッドをすぐ起こす） で置き、PR をマージしたら `ring open`。
