# 運用の点検（ワークステーション・ローカル型・1 回分）

クラウド・GitHub 型の手順書はパッケージの `templates/ops/ops-check.md`。ここでは GitHub・PR・起動用 URL・`get_session` は使わない。

1. `node <auto.mjs> ops --dir <hub>` を回す。✗ の役は、アプリの定期実行の一覧で止まっていないかを見て、画面で直す（作り直さない）。
2. `node <auto.mjs> names --dir <hub>` を回す（宛先はセッションの名前なので、重なりがあると届かない）。
3. 定期実行の点検: アプリの定期実行を `[{"name":…,"prompt":…,"cwd":…}]` の JSON に書き、`node <auto.mjs> upgrade-check --dir <hub> --triggers <その JSON>` を回す（無くなったコマンド・作業フォルダの誤り）。
4. 自分のステータス `<hub>/threads/<id>.json`（role は「ops-check」）の `updated` を今日にし、`now` に結果を 1 行で書いて `node <auto.mjs> land --dir <hub> -m "ops-check" <ファイル>` で入れる。
5. 直せない止まりが残ったときだけカードを 1 件足す。✗ が無ければ何も書かずに終える。
