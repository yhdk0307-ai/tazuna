# Cloudflare の見張りに Drive の鍵を渡す（秘書の to-hub をすぐ拾う）

鍵を入れて `auto.mjs tohub-worker` で見張り（Cloudflare Worker）を置くと、Worker が **AI を使わずに** to-hub を 1 分おきに見て、新しい書類で P0 の受け取り箱を起こし、秘書の伝言を数分で mail へ届けます。置かなければ hub 当番の回（1〜2 時間）に拾います。

```
秘書 ─書く→ to-hub（Drive）←1 分おき─ Cloudflare Worker（鍵・AI なし）
                                         │ 起動用 URL（WAKE tohub …）
                                         ▼
                              P0 の受け取り箱 → 写しの定期実行 → mail/<P>/ → 宛先の受け取り箱（ring）
```

## 人がすること（最初の 1 回・15 分ほど・PC で）

| # | どこで | すること |
|---|---|---|
| 1 | https://console.cloud.google.com/ | 新しいプロジェクトを作る（名前は例: `tazuna-watch`） |
| 2 | 「API とサービス」→「ライブラリ」 | **Google Drive API** を探して「有効にする」 |
| 3 | 「IAM と管理」→「サービス アカウント」 | 「作成」。名前は `tazuna-watch`。役割は付けない（スキップ） |
| 4 | 作ったアカウント →「鍵」タブ | 「鍵を追加」→「新しい鍵」→ **JSON** → ダウンロード |
| 5 | Google ドライブの to-hub フォルダ | 「共有」→ 4 のアカウントのメール（`…@….iam.gserviceaccount.com`）を **閲覧者** で追加（通知はオフ） |
| 6 | PowerShell | 鍵を 1 行にしてコピー: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\Downloads\<鍵のファイル>.json")) \| Set-Clipboard` |
| 7 | claude.ai/code の環境の設定（Default 環境。Cloudflare の鍵と `TAZUNA_FIRE_P0` を入れたのと同じ所） | 環境変数を 2 つ足す: `TAZUNA_DRIVE_SA=<6 で貼る>`、`TAZUNA_TOHUB_FOLDER=<to-hub のフォルダ id>`。Cloudflare のアカウント id（`TAZUNA_CF_ACCOUNT`）も入っていること |
| 8 | ダウンロードした鍵のファイル | 消す（環境に入ったので要らない） |

- AI は鍵の値を見ません。チャットに貼らないでください。
- 鍵でできるのは **to-hub の書類の題名を見ることだけ**（読み取りの中でも題名だけの権限・共有したのは to-hub だけ）。

## 見張りを置く（AI がする）

`node .claude/skills/tazuna-auto/bin/auto.mjs tohub-worker --dir <hub> --dry-run` で足りない環境変数・`fire.json` の P0 を確かめ、足りていれば `--dry-run` を外して置く。鍵は Worker の秘密として入り、値は画面にも引数にも出ない。

## 確かめ方

`auto.mjs e2e` の R3（秘書 → P）で、to-hub に試しの書類を置いて mail へ届くかを見る（`<hub>/e2e/README.md`）。届かないときは `tohub-worker --dry-run` で足りないものを見る。

## 他の PC・他の環境

Worker はアカウントに 1 つ置けば足ります（PC ごとには要りません）。鍵を入れ直したときだけ `tohub-worker` をもう一度回します。
