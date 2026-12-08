# 受け口（非公開のホスト用のひな形）

ダッシュボードを非公開のホスト（Cloudflare Pages ＋ Access など）で開くときに、計画シートの答えと承認ボタンの記録を受け取る関数。`auto.mjs setup` で dashboard=cloud・receiver=server を選んだときに使う。

| ファイル | 役目 |
|---|---|
| `functions/api/reply.js` | `POST /api/reply` — 答えを受け口のブランチ（既定 `review-replies`）へ 1 件 1 ファイルで置く。承認ボタンの記録には署名を付ける |
| `functions/api/verify.js` | `POST /api/verify` — 見回り（`auto.mjs decide --verify-url`）が、記録の署名が合うかを聞く。鍵は外へ出さない |

## 置き方

1. 配るフォルダ（ダッシュボードの `room/` を置く場所）の隣に `functions/` をこのまま写す。
2. ホストの入口を本人のログインだけに絞る（Cloudflare Access ならメール 1 件）。
3. ホストの設定に入れる（値は人が入れる。AI は見ない）:
   - `REPLY_HOST`（例 `<名前>.pages.dev`）、`REPLY_REPO`（`<持ち主>/<リポジトリ>`）、`REPLY_ALLOWED_EMAIL`、`REPLY_BRANCH`（任意）
   - 秘密の値: `REPLY_GITHUB_TOKEN`（このリポジトリだけに Contents: Read and write）、`REPLY_SIGN_KEY`（署名の鍵。長い乱数）
4. 受け口のブランチを 1 回だけ手で作る（トークンに作る権限が無いことがある）。
5. `room.json` に `"approve": true` と `"reply_script"` を書くと、カードにボタンが出る。

hub 当番は `hub_duty.sh --verify-url https://<名前>/api/verify` で、押したカードを decided にする。
