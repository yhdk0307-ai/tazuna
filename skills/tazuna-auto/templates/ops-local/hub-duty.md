# hub 当番（ワークステーション・ローカル型・1 回分）

この手順書は運用の型が「ワークステーション・ローカル型」のときに置かれる（クラウド・GitHub 型はパッケージの `templates/ops/hub-duty.md`）。GitHub・PR・起動用 URL・Cloudflare は使わない。決まった処理は道具が行い、AI は出力を見て要るときだけ動く。モデルは **Sonnet**。

1. `node <auto.mjs> duty --dir <hub>` を回す。出力の `todo` に行があれば、その回で必ず行う。
2. ダッシュボードの答えは手元のサーバー（`auto.mjs serve`）が押した時にカードを決め、答えの mail を置き、担当へ名前で送る。自前の受け口なら `auto.mjs watch-replies` が同じことをする。サーバーが止まっていれば `auto.mjs serve-autostart` の 1 行で起こし直す（登録は人。OS の設定のため）。
3. 起き損ねの鳴らし直し: `node <auto.mjs> ring open --dir <hub> --min 5`（使い捨ての Haiku が宛先のセッションへ名前で送る。送ったら道具が止めて消す）。`noclaude` と出たら `claude.exe` が見つからない。環境変数 `TAZUNA_CLAUDE_BIN` に `claude.exe` の場所を書く。
4. 通し試験の決着: `node <auto.mjs> e2e result open --write --dir <hub>`。変わった記録は `land` で入れる。
5. 見える不具合の点検: `node <auto.mjs> e2e see --mail --from <運用の P> --dir <hub>`。品質担当の箱へ知らせが置かれたら `land` で入れて `ring open`。
6. 書き忘れの催促: `node <auto.mjs> nudge --dir <hub>`。できた mail は `land` で入れる。
7. ダッシュボードと台帳: `node <auto.mjs> room --dir <hub>`（手元のサーバーが新しい中身を出す）。秘書がファイルのときは台帳 `<hub>/secretary/台帳.md` が書き直される。
8. 人を待つスレッドの写し（毎時）: Claude アプリのセッション一覧（ID・題名・状態。ID は `local_…`）を読み、そのまま 1 つのファイルに書いて `node <auto.mjs> live-session <ファイル> --dir <hub>` → できた写しを `land` で入れる。入力待ちは「人を待つ」、作業中は「動いている」、それ以外は「済み」と読み替えられ、人を待つセッションはダッシュボードに「アプリのセッションで待っている・何を押すか」付きで出る。許可を済ませたセッションは次の回で外れる。ステータスの `session` にはアプリの ID（`local_…`）を書く（無くても検査は誤りにしない。定期実行のスレッドには求めない）。
9. 失敗が 3 回続いたときだけ、このセッションに 1 行書く。それ以外は何も書かずに終える。

変更を入れるのはいつも `node <auto.mjs> land --dir <hub> -m "<文>" <ファイル…>`（自動でマージしてよい種類は検査を通して main へ直接・それ以外は手元のブランチとカード）。

## このリポジトリの足し

（ここに書く）
