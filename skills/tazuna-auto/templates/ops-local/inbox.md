# 統括の受け取り箱（ワークステーション・ローカル型・1 回分）

この手順書は運用の型が「ワークステーション・ローカル型」のときに置かれる（`auto.mjs pattern` で確かめる。クラウド・GitHub 型の手順書はパッケージの `templates/ops/inbox.md`）。GitHub・PR・起動用 URL は使わない。`<P>` は自分のプロジェクトの番号、`<hub>` は台帳のフォルダ。やりとりの決まりの正本は `<hub>/mail/README.md`。

起こされ方: mail を置いた側の `auto.mjs ring open`（または `send-local <P>`）が、使い捨ての `claude --bg --model haiku` を起こし、統括のアプリのセッションへ名前で「新しい連絡が届いた」と送る（使い捨ては送ったら道具が止めて消す）。届かない PC でも、定期の回（`interval`）が同じ手順を回す。

1. `node <auto.mjs> inbox <P> --dir <hub> --mark` を回す。自分宛て（人の答え・依頼・返事・拾った IDEA）が出る。`--mark` が読んだ印と起きた記録 `mail/<P>/_seen.json` を書く。`kind: e2e` の mail には道具が返事をして済みにする（読まなくてよい）。
2. 変わったファイル（`mail/<P>/` の印・返事・`_seen.json`）は `node <auto.mjs> land --dir <hub> -m "<P> 受け取り箱の印" <ファイル…>` で入れる（自動でマージしてよい種類なので、検査を通して手元の main へ直接コミットされる。PR は作らない）。
3. 読んだ依頼は必ず担当へ渡す。担当のセッション名はステータスの `session_name`。`node <auto.mjs> send-local <スレッドの code> --why "<要点 1 行>" --dir <hub>` で送り、`node <auto.mjs> mail-hand mail/<P>/<ファイル>.md --to <スレッドの id> --dir <hub>` で渡した印を付けて 2. と同じく `land` する。担当が分からなければ自分（統括）が受け持つ（`--to lead`）。
4. 返事に `thread:` がある（一覧に「→ 頼んだスレッド … へ今すぐ」）ときは、その場で 3. のとおりそのスレッドへ送る。
5. 片づけは道具で: `node <auto.mjs> mail-reply mail/<P>/<ファイル>.md --body "<返事>" --dir <hub>`（見送りは `--declined`）。`land` で入れたら `node <auto.mjs> ring open --dir <hub>` で送り主を起こす。
6. 人の答えを片づけたら、担当のステータス `<hub>/threads/<id>.json` の `answered` にカードの id を足し、`land` で入れる。
7. 人へのお願いは書かない。人の判断が要る件はカード（`approvals/<id>.json`）にして `land` で入れる（ダッシュボードのサーバーがすぐ出す）。

- 定期実行は作り直さず更新する（作り直すと作業フォルダと許可のモードが既定に戻る）。作業フォルダは台帳のリポジトリ。
- 強制の書き換え（`git push --force`・`reset --hard`）はしない。
