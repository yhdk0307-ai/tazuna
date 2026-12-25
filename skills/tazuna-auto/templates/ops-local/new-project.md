# 新しいプロジェクトを立ち上げる（ワークステーション・ローカル型・最初のセッションが行う）

クラウド・GitHub 型の手順書はパッケージの `templates/ops/new-project.md`。ここでは GitHub・PR・起動用 URL・鍵は使わない（人の作業は無い）。`<P>` は新しい番号、`<name>` は英小文字の名前。

1. **番号を確かめる**: `<hub>/registry.json` に `<P>` が無いことを確かめる。
2. **登録**: `node <auto.mjs> add-project <P> --name <name> --label <表示名> --purpose "<中身 1 行>" --paths "<持ち場の glob>" --dir <hub>` → `node <auto.mjs> add-project --check --dir <hub>` が 0 なら `land` で入れる。
3. **統括のセッション**: Claude アプリで、名前が「<P> lead」などほかと重ならないセッションを作り、ステータス `<hub>/threads/<P>-00.json` の `session_name` にその名前、`session` にアプリの ID（`local_…`）を書く。`node <auto.mjs> names --dir <hub>` が ✓ になること。
4. **受け取り箱**: アプリの定期実行「[Scheduled] <P> inbox」を作る（作業フォルダは台帳のリポジトリ・Haiku・指示は「`<hub>/ops/inbox.md` のとおりに 1 回行う。<P> は <P>」）。
5. **通り道の試験**: `node <auto.mjs> e2e start --from <P> --thread <P>-00 --dir <hub>` → `land` → `ring open` → `e2e result`。✗ はその場で直す。
6. **推進計画**: 研究を始めるなら `auto.mjs init <テーマ>` で `brief.yaml` を置き、案件の始めのカードで人に出す。

終わったら `node <auto.mjs> audit --dir <hub>` に <P> の ✗ が無いことを確かめる。試しに作った定期実行・カードは同じ回に消す。
