# 新しいプロジェクトを立ち上げる（最初のスレッドが行う）

人は「プロジェクトを作る・指示と 1 文を貼る」まで済ませている。ここからは AI が進める。人に頼むのは鍵（手順 4）と推進計画の答え（手順 8）だけ。決まりの経緯は計画シート `new_project_20261208`。

```
1 番号を確かめる → 2 登録（add-project・自動マージ）→ 3 受け取り箱の定期実行 → 4 鍵のカード（人・約 3 分）
  → 5 見張りの置き直し → 6 通り道の試験（E2E）→ 7 知らせる → 8 推進計画のカード → 自律研究
```

`<P>` は新しい番号（例 P5）、`<name>` は英小文字の名前（例 ra-kas）、`<label>` は表示名。道具は `node .claude/skills/tazuna-auto/bin/auto.mjs`（以下 `auto.mjs`）、`--dir <hub>` を付ける。

1. **番号を確かめる**: `git fetch origin main && git checkout --detach origin/main`。`<hub>/registry.json` に `<P>` が無いこと、人の 1 文・プロジェクト名と番号が合うことを確かめる。既にあれば 2 を飛ばし、無い手順だけ行う（途中からやり直せる）。
2. **登録**: `auto.mjs add-project <P> --name <name> --label <label> --purpose "<中身 1 行>" --paths "<持ち場の glob をカンマで>"`。書くのは registry（統括 `<P>-00`・rules は空）・`room.json` の持ち場・秘書向けの表（`secretary_primer.md`）・`mail/<P>/.keep`。`origin/main` から新しいブランチでこの変更だけの PR を出し、`auto.mjs add-project --check` が 0 なら人に聞かずにマージする（権限移譲 `merge-add-project`）。持ち場が他の P と重なるときは、その P の行を変える PR を別に出す（人の承認）。
3. **受け取り箱**: 今動いている受け取り箱と同じ形で作る。`<hub>/fire.json` の別の P の id を `get_trigger` で読み、指示文の P 番号だけを `<P>` に置き換えて、**受け取り箱専用のスレッド**から `create_trigger` で「[Scheduled] <P> inbox」を作る（専用のスレッドは統括に `message_coordinator` で「[Scheduled] <P> inbox」という題名で 1 本立ててもらい、そのスレッドが最初に自分を Haiku に切り替え（`switch_model`）、自分のセッションに結び付けて作る。**統括のスレッドに結び付けない・毎回新しいセッションで起きる形（`create_new_session_on_fire`）にしない**: 定期実行の model は効かず、結び付けたスレッドのモデル（結び付けなければプロジェクトの設定のモデル）で動く。2026-12-14 P5 だけ Opus で動いていた。作った後に `get_session` の `last_served_model` が Haiku なのを確かめる。`cron_expression` は同じ `CRON_TZ=Asia/Tokyo 40 7,18 * * *`。指示文を一から書かない: 取り込み方・渡し方の直しが積み重なっているため）。モデルは Haiku（作る道具で選べなければ手順 4 のカードに入れる）。できた id を `auto.mjs add-project <P> --trigger trig_…` で `fire.json` に書き、2 と同じ検査でマージする。自分のセッション id（`get_session`）を `<hub>/threads/<P>-00.json` の `session` に書く（ステータスだけの PR）。
   - 3 と 4 が済むまで、この P への連絡（返事の mail など）は起動用 URL で起こせず朝夕の回まで読まれない。`auto.mjs audit` が System Issues に「受け取り箱を起こせない」（id が無い／鍵が無い）を出し、`ring` も理由を出す。3 は待たずにその場で済ませる。
4. **鍵のカード**（人の作業はここだけ）: ダッシュボードのカード（`<hub>/approvals/<p>-key.json`）と判断カードを 1 回で出す。中身は次の 1 枚:
   - 定期実行「[Scheduled] <P> inbox」の Edit 画面を開く（リンクを添える）
   - リポジトリにこのリポジトリを付ける（モデルが Haiku でなければ Haiku にする）
   - 同じ画面で API トークンを作り、Default 環境に `TAZUNA_FIRE_<P>` として入れる（チャットに貼らない。AI は値を見ない）
   - 選択肢は「入れた」（推奨）・「あとで」。「入れた」が来るまで 5 以降は待つ（鍵が無くても朝夕の定期の回で動くので、止まりはしない）
5. **見張りの置き直し**: `auto.mjs tohub-worker --dry-run` で足りないものを見て、無ければ `--dry-run` を外す（Worker に `FIRE_<P>` と定期実行の一覧が入り、<P> の止まった連絡も起こせるようになる）。Cloudflare の鍵が無い環境では hub 当番に頼む（`mail/P0/` に依頼）。
6. **通り道の試験**: `auto.mjs e2e check --triggers <list_triggers（all_in_account: true）の JSON>` で <P> が ✓ になるのを見てから、`auto.mjs e2e start --from <P> --thread <P>-00` → マージ → `e2e kick` → `e2e result`（`<hub>/e2e/README.md`）。✗ はその場で直し、同じ試験を回し直す。
7. **知らせる**: 秘書へ `mail/S/` に `kind: notice`（「<P> <label> を立てた。中身と台帳での呼び方」）、P0〜の各統括へ `auto.mjs mail-add <各 P> --from <P> --kind notice …`。秘書向けの表とダッシュボードの Projects は registry から出るので手で書かない。How It Works は「P を足す」の 1 か所（`room/operation.md`）だけを見て、変えない。
8. **推進計画**: 研究を始めるなら `auto.mjs init <テーマ>` で `brief.yaml` を置き、目標・ステップ・AI が決めてよいこと（charter）を案件の始めのカードで人に出す（`.claude/skills/tazuna-auto/SKILL.md` §3「推進計画」）。答えが来たら自律研究を始める。秘書・IDEA から届いた材料（`mail/<P>/`・`ideas/`）を案に入れる。

終わったら `auto.mjs audit` に <P> の ✗ が無いことを確かめ、統括（このスレッド）のステータスを書き直す。以後は `roles/project-lead.md` のとおりに動く。

**古いものを残さない**: 試しに作った定期実行・カードは同じ回に消す（`delete_trigger`）。番号を間違えて登録したら、同じ回に正しい番号で登録し直し、古い行を消す PR を出す（人の承認）。
