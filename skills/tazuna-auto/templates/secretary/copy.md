# 秘書の台帳を写す定期実行（duet 用）

**台帳が変わったときだけ行う**（2026-11-29 から）。hub 当番のセッションで秘書のアカウントの Drive の道具が使えれば、その回の中で行う。使えなければ下の文を定期実行（毎回新しいスレッド）に貼り、hub 当番が台帳の変わった回に `fire_trigger` で起こす（1 回 約 $1.5。時刻の決まった回だけにすると、夜があき秘書の確認より遅れる）。hub 当番は to-hub に書類がある回にも起こす（伝言は 1 時間以内に届く）。定期実行の時刻は予備。プロジェクトの Google ドライブの道具だけを使う（Google ドキュメントの道具は持ち主のアカウントが違うと断られる）。下の文の `< >` を埋めて定期実行の指示に貼る。

```
秘書（Claude duet）用の台帳の写し。Google ドライブの道具だけを使う。
1. リポジトリ <OWNER>/<REPO> の secretary ブランチを**強制で** fetch する: `git fetch -q origin +refs/heads/secretary:refs/remotes/origin/secretary`（先頭の `+` を省かない。secretary は毎回上書きされるので、`+` が無いと続くセッションの 2 回目から fetch が断られ、古い SHA のまま「変わっていない」と見てしまう。2026-11-30 実際に 13 時の台帳のまま 18 時間止まった）。fetch が失敗したら「変わっていない」とみなさず、1 行書いて終える。続けて `git ls-remote origin refs/heads/secretary` の SHA と `git rev-parse origin/secretary` が同じことを確かめてから、`git log -1 --format='%cI %h%n%B' origin/secretary` を取る。
2. 本文を、ファイル参照を使わず create_file の textContent に直接渡す。内容: 1 行目「tazuna 秘書の台帳（<リポジトリ> の secretary ブランチの写し）」、2 行目「写した時刻: <今の UTC> 元のコミット: <%cI> <%h>」、空行、残りは説明文の全部（「連絡:」の行も、「# 詳しく」「# リサーチ」の節も省かない）。
3. search_files で `parentId = '<フォルダ id>' and title = '<台帳の名前>' and trashed = false` を探し、今の台帳の id を控える。
4. create_file で同じフォルダに同じ名前・contentMimeType text/plain・textContent は 2 の本文の新しい台帳を作り、read_file_content で 2 行目の SHA と「連絡:」の行を確かめる。確かめられたら古い台帳を trash_file へ（台帳はいつも 1 枚）。確かめられなければ古い方を残す。
5. to-hub（`parentId = '<to-hub の id>'`）の書類を 1 枚ずつ見る。まず書類 id が `grep -rl "^tohub: <書類 id>" <hub>/mail <hub>/ideas`（origin/main の中身）で見つかれば、受け取り箱の `tohub-copy` が写し済みなので、写さずに trash_file だけする（mail も IDEA も同じ。2026-12-08 IDEA 宛て 2 枚が写し済みのまま 9 時間 to-hub に残った）。見つからない書類だけ read_file_content で読む。宛先は、本文 1 行目の「宛先: P3」か「P3」、それも無ければ題名の中の `P<数字>`（例「to-hub_P3_…」）から読む。読めない書類は写さず to-hub に残し、最後の 1 行に題名を書く（決め打ちで別の P へ落とさない）。1 行目が「宛先: IDEA」（「宛先: IDEA P3」）の書類は mail でなく `node .claude/skills/tazuna-auto/bin/auto.mjs idea-add --from secretary --title "<題>" --body-file <本文の一時ファイル> [--to P3] --dir <hub>` で IDEA の置き場へ置き、mail と別の PR（`<hub>/ideas/` だけ・merge-ideas）でマージして、統括へ「新しい IDEA: <題>」と渡す。ほかの読めたものは `node .claude/skills/tazuna-auto/bin/auto.mjs mail-add <宛先> --from secretary --title "<題>" --body-file <本文を書いた一時ファイル> --dir <hub>` で写す（頭の to・from・kind・status: open・at を道具が必ず付ける。手で書かない。2026-12-06 手で書いた写しに頭が無く、済みにできなかった）。写したものを 1 つの PR にまとめ、変更が <hub>/mail/ の追加だけならマージする（決まりは権限移譲の表 merge-mail-secretary）。マージできたら `node .claude/skills/tazuna-auto/bin/auto.mjs ring open --dir <hub>` で宛先の受け取り箱を起こし（鍵の無い宛先は定期の回が拾う）、元の書類を trash_file へ。
6. 仕組みの 1 枚は、最新の main の中身で（`git fetch origin main` して origin/main を出してから）`node .claude/skills/tazuna-auto/bin/auto.mjs primer --dir <hub> --out <一時ファイル>` で作る（手で書く決まり `<hub>/secretary_primer.md` に、How It Works から自動で作る「しくみの要約」が差し込まれる。2 行目の「版: 」は中身のハッシュ）。版だけなら `primer --dir <hub> --version`。フォルダの「<仕組みの名前>」の 2 行目「版: 」の値と比べ、同じなら何もしない。違うときだけ、一時ファイルの中身をそのまま textContent に渡して、手順 4 と同じく作り直して古い方を trash_file へ（1 行目の題・2 行目の版は中身に入っているので足さない）。
チャットには書かない。失敗したときだけ 1 行で終える。
```

**資産の台帳を別のアカウントの Drive に置くとき**（家族と一緒に見るなど）: 資産は上の写しに入れず、その Drive の道具を持つセッション（例: hub 当番）が毎回、`<hub>/assets.md` の最新コミットと台帳の 2 行目を比べ、違うときだけ同じ形（1 行目「<資産の台帳の名前>」・2 行目「写した時刻: <今の UTC> 元のコミット: <%cI> <%h>」・空行・本文全部）で作り直して古い方を trash_file へ。秘書が読めるよう、そのフォルダを秘書のアカウントへ閲覧で共有しておく。

**写しの故障の見つけ方**（2026-11-30）: 「写した時刻が古い」では判断しない（元が変わらない日は写さないので、誤警報になる）。台帳を読めるセッション（例: hub 当番。秘書のフォルダを閲覧で共有してある）が毎回、元の SHA と台帳の 2 行目の SHA を `auto.mjs ledger --name <台帳> --source <元> --copied <2 行目>` で patrol.json に残す。`auto.mjs audit` は、確かめが 3 時間止まった・同じ元のまま 1 時間を超えて違う、のときだけ System Issues に「台帳の写しが止まっている」を出す。秘書の台帳の「連絡: AI 側の止まり」にも載るので、秘書は写した時刻ではなくその行で古さを知る。

**確認時刻をもっと詳しく出すとき**（任意）: 確かめる役は毎回 `auto.mjs ledger` に `--label`・`--source-at`（元ファイル自身が最後に変わったコミットの時刻）・`--input-at`（台帳の元になるシート・記録の最終更新）も渡し、`auto.mjs ledger-note` の出力を秘書が読めるフォルダに「<名前> 確認時刻」として毎回作り直す（古い方は trash_file）。台帳ごとに 最後に確かめた時刻・元のコミット・入力元の最終更新・判定（正常／写しが止まっている／元に反映されていない）が並ぶ。台帳の書き直しは今どおり変わったときだけ。
