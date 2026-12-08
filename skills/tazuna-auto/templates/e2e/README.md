# E2E（連絡の通り道を外から試す）

中の道具を単体で見るのではなく、**本番と同じ入口に試しの連絡を置き、出口だけを外から見る**（2026-12-06 計画シート e2e_routes_20261206）。

```
試験役 ─ e2e start（試しを置く）─▶ PR マージ ─▶ e2e kick（入口を叩く）─▶ 出口を見る（e2e result）
                                                        │
  R1 P→P      mail/<P> に kind: e2e  ─▶ 各 P の受け取り箱が起きて読む（起動用 URL）
  R2 返事     受け取り箱の道具がその場で返事 ─▶ 送り主の mail に戻る
  R3 秘書→P   to-hub に書類 ─▶ 写しの定期実行 ─▶ mail/<P>
  R4 P→秘書   mail/S の知らせ ─▶ hub 当番 ─▶ 秘書の台帳に試験の番号が載る
  R5 ボタン   受け口に試しのカードを押す ─▶ hub 当番 decide ─▶ カードが決まる
  R6 画面     試しのカードが配信されたダッシュボードに出る
  R7 答えたカード チャットで答えたカード（ステータスの answered）が配信された画面の Action Required に残っていない
  R8 答えを担当へ 押した答えの文（「受けた」）が担当 P の mail に置かれ（試しでは試験役の箱）、受け取り箱が起きて読む
  R9 答えを担当スレッドへ直接 受け取り箱が統括へ知らせ、統括が担当（試験役のスレッド）へ渡し、担当がステータスの answered に試しのカードの id を書く（`e2e start --thread <自分のステータスの id>` で始めた回だけ見る。統括が渡すところまで含めて確かめる）
```

## いつ回すか

- **連絡の仕組みを変える PR をマージした直後だけ**（定期では回さない）。仕組み＝ `fire.json`・`operations.json`・`ops/inbox.md`・`ops/hub-duty.md`・`ops/secretary-copy.md`・`mail/README.md`・秘書の写しの手順・受け口（`reply.js`・`verify.js`）・`auto.mjs` の mail・ring・inbox・decide・secretary・e2e の関数・定期実行の指示文。
- 回し忘れは `auto.mjs e2e due` が数え、ダッシュボードの System Issues に「連絡の仕組みを変えたのに E2E を回していない」と出る。
- 人が「E2E して」と言ったとき。

## 回し方（仕組みを変えたスレッドが行う）

1. 点検（AI なし）: `list_triggers` の結果を一時ファイルに書き、`node .claude/skills/tazuna-auto/bin/auto.mjs e2e check --dir tazuna/hub --triggers <ファイル>`。✗（古い指示文・モデル・鍵の抜け・版のずれ・古い仕組みの残り・取りこぼし）があれば先に直す。
2. 試しを置く: `… e2e start --from <自分の P> --dir tazuna/hub`。出たファイルだけの PR を作り、`… e2e lint --dir tazuna/hub` が 0 であることを確かめてマージする（人に聞かずにマージしてよいのは、権限移譲の表 `delegation.json` に `merge-e2e` があるときだけ。無ければ人の承認を待つ）。
3. 入口を叩く: main を取り直して `… e2e kick <run> --dir tazuna/hub`。記録（`e2e/runs/<run>.json`）だけの PR を作り、`e2e lint` が 0 なら 2. と同じ決まりでマージする。
4. 出口: 早い経路（R1・R2）は数分で出る。自分で見るなら `… e2e result <run> --dir tazuna/hub`（待つ間に AI を使わない。数分おきに 1 回）。R3〜R6 は hub 当番の回にそろう。hub 当番が毎回 `e2e result open --write` で決着を書く（3 時間で来なければ ✗）。
5. ✗ があれば、止まった所の担当が直して同じ試験を回し直す。結果は System Issues と統括の報告に 1 行出る（カードは出さない）。

ワークステーション・ローカル型では: 1. の指示文はアプリの定期実行の指示文を `[{"name": …, "prompt": …}]` の JSON にして渡す（起動用 URL の設定が無くても照らす）。宛先は起動用 URL の設定が無ければ登録の全プロジェクト（0 件なら始めない）。ダッシュボードを押す送り先は `room.json` の `page_base` の書き方（http も可）。秘書の試し（R3・R4）は `<hub>/secretary/to-hub/` と `台帳.md`（または `TAZUNA_SECRETARY_DIR`）で回る。リモートの無い git では回し忘れの点検（`e2e due`）が手元の変更を見る。

試しの mail・カードは Action Required に出ない（カードは `test-` で始まり畳まれる）。受け取り箱は kind: e2e の mail に道具でその場で返事をし、担当へは渡さない（AI は読まない）。

## 取りこぼし（escapes.json）

E2E が通っていたのにつながらない不具合が見つかったら、`escapes.json` に `{ "what": "何が起きたか", "at": "日付", "case": "" }` を足す。**`case` が空の行があるうちは `e2e check` が通らない**。次の試験を見直し、その不具合を捕まえる試し（経路・点検の項目）を足してから `case` に書く。

## 古い仕組み（legacy.json）

置き換えた仕組みは `legacy.json` に名前・置き換え先・探す語（`grep`・`where`）を書く。`e2e check` が毎回探し、残っていれば ✗。片付けたら行は残してよい（見つからなければ ✓）。

## 人の作業（最初の 1 回だけ）

- **秘書の経路（R3・R4）**: Google ドライブの「tazuna 秘書」フォルダを、鍵（サービスアカウント。`TAZUNA_DRIVE_SA` の `client_email`）に**編集者**で共有する（約 1 分）。無ければ R3・R4 は「鍵なし」と出る。
- **ダッシュボード（R5）**: 受け口は Access のサービストークンで入る試験役に、`test-e2e-` のカードだけ押させる（マージを付けられないカードなので、押されても何も変わらない）。
