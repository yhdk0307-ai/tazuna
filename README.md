# tazuna（手綱）

**人が手綱を握り、AI を走らせて資料と図を作るための道具一式。**

AI は一度に大量の答えを出しますが、人の理解はそれに追いつきません。人の資料はもともと情報を絞って作るものなのに、
AI が「全部出す」とズレが生まれます。tazuna は次の 3 つでそのズレを埋めます。

- **AI は一度に一段しか進めない**（ブリーフ → 構成 → 骨子 → 本文 → 見ながら直す → 出力）
- **各段の成果物を人が触れる形で出す**（図ツールの箱・HTML のスライド）
- **人が直したものを正本に戻す**（図やスライドの上で直す → 差分を AI に渡す → AI はそのまま正本へ反映し、自分の考えは別枠で提案する）

> ## ⚠ 配ったフォルダは更新で上書きされます
>
> tazuna は定期的に更新します。**`tools/tazuna/` と `.claude/skills/tazuna-*` は `install.mjs --update` で丸ごと置き換わり、手で変えたところは戻り、足したファイルは消えます。**
> 変えたいこと・残したいものは、次の**ユーザー領域**に置いてください（install は作らない・上書きしない・消さない）。
>
> | 置くもの | 置き場所 |
> |---|---|
> | 見た目・PPTX のテンプレート・図の置き場所などの設定 | `tazuna.config.json`（リポジトリ直下） |
> | 規則・overlay・図・資料などの作ったもの | `tazuna/` など、`tools/tazuna/` の外 |
> | 自分のスキル | `.claude/skills/` の、`tazuna-` で始まらない名前のフォルダ |
>
> 手で変えた・足したファイルがあると、`install.mjs --update --yes` は名指しで知らせて**止まります**（`--force` で上書き）。ツール自体を直したいときは、配った人に伝えてください。

## 5 分で始める

```bash
git clone https://github.com/<owner>/tazuna.git ~/tazuna-pkg && git -C ~/tazuna-pkg checkout v1.2.7
cd <使うリポジトリ> && node ~/tazuna-pkg/install.mjs          # 差分を見せて入れる
pip install -r tools/tazuna/docs/requirements.txt            # PPTX・Word を出すなら
```

入れた後は Claude Code に話しかけるだけで、対応するスキルが動きます。

| したいこと | 話しかけ方 | スキル |
|---|---|---|
| 資料（発表・確認・一覧の HTML・PPTX・論文調 Word）を作る | 「資料を作りたい」 | `/tazuna-docs` |
| 構成図・フロー・シーケンス図を作る | 「図にして」 | `/tazuna-diagram` |
| リポジトリの構造図を作る | 「このリポジトリの構造図を作って」 | `/tazuna-repo-map` |
| コードの中身を図にする | 「このコードの中身を図にして」 | `/tazuna-code-map` |
| 作る前に案を確かめる | 「計画を見せて」 | `/tazuna-gate` |
| 短い時間で分かる説明ページを作る | 「説明ページを作って」 | `/tazuna-explain` |
| 長い調査・研究を AI に進め続けさせる | 「自律的に調べて」 | `/tazuna-auto` |
| 物理モデルを試験データに合わせて育てる | 「モデルを組んで」 | `/tazuna-modeling` |
| 日本語を言い換え表で直す・表を育てる | 「言葉を直して」 | `/tazuna-wording` |
| 有害なコード・AI だけへの隠れた指示を調べる | 「取り込む前に調べて」 | `/tazuna-security` |

- **前の版を入れている人**は [UPGRADE.md](UPGRADE.md) の先頭の節どおりに `install.mjs --upgrade` 1 回で上げられます
- 版ごとの変更は [CHANGELOG.md](CHANGELOG.md)

## 中身

| フォルダ | 部品 | 要るもの |
|---|---|---|
| `engine/` | 図エンジン。JSON の graph（箱と線）を 2D / 2.5D / 3D の図に投影して、ブラウザで編集する。リポジトリの構造を抜き出す抽出器（`bin/extract.mjs`）付き | ブラウザ（外部通信なし）・Node 18+ |
| `repo-map/` | リポジトリの構造図。そのリポジトリの置き場所（`tazuna.config.json` の `repo_map`）で抽出器を呼ぶ入口（`repo_map.mjs init / build / open`） | Node 18+ |
| `code-map/` | コードの中身の図。Python・C・JavaScript・VBA のモジュール・クラス・関数・import・呼び出しを graph JSON にする（`code_map.py init / build / langs`） | Python 3（追加の導入なし） |
| `docs/` | 文書作成。正本 `deck.json` から発表・確認・一覧の 3 つの HTML と、会社のテンプレートに流し込んだ PPTX、論文調の Word（`--docx`）を作る | Python 3（PPTX は python-pptx・Word は python-docx） |
| `skills/tazuna-docs/`・`skills/tazuna-diagram/`・`skills/tazuna-repo-map/`・`skills/tazuna-code-map/` | Claude Code のスキル（段取り・直し方の決まり・コマンド。tazuna-docs は資料づくりの手順 PROCESS.md と型の一覧 patterns/ 入り） | Claude Code |
| `skills/tazuna-gate/` | 確認ゲート。作る前に案を計画シート（HTML 1 枚・推奨を選んだ選択肢＋その他＋コメント欄）にして見せ、回答を受けてから実装する | Claude Code・Node 18+ |
| `skills/tazuna-auto/` | 長い調査・研究を AI が進め続ける型。人は条件ファイル（目的・制約・予算）だけを書き、統括が計画を自分で直す。分岐は戻す手間で進む・並行する・待つを選び、レポートはテーマごとに説明ページ（`tazuna-explain`）1 枚を育て、詳しい根拠は md に置く。ダッシュボード（`auto.mjs room`・手元で開く HTML）で人の番と各案件の今を見る。置き場所は `tazuna/hub/<テーマ>/` | Node 18+ |
| `skills/tazuna-explain/` | 説明ページ。物語の順（概要 → 前提 → 中身）にカードを並べた HTML 1 枚。レポートから資料（deck.json）や論文調 Word へもつなぐ | Claude Code・Node 18+ |
| `skills/tazuna-modeling/` | 物理モデルを試験データに合わせて組み、育てる進め方（式を足す・係数を決める・全データと比べる） | Claude Code |
| `modeling/` | 表（CSV）から短い式を探す道具 `find_formula.py`（記号回帰。使うときだけ PySR を入れる）。進め方は `tazuna-modeling` §10 | Python 3.10+ |
| `skills/tazuna-wording/` | 日本語の書き方。言い換え表（種の表＋リポジトリの `tazuna/wording.json`）で直し、書き終えたら残りを検索する（`bin/wording.mjs check / add`） | Claude Code・Node 18+ |
| `security/`・`skills/tazuna-security/` | セキュリティチェック。見えない文字・隠れた指示・読み込みで動くコード・鍵を外へ送るコードを、対象を実行せずに拾う（`scan.py`・取り込み元は `security/NOTICE.md`）。手順は 機械の読み → AI の読み → 判定 | Python 3.10+（標準ライブラリだけ） |
| `install.mjs` | 使う側のリポジトリへ入れる・更新する | Node 18+ |
| `export/` | このパッケージを作った書き出しスクリプトと明示リスト（参考。使う側では不要） | ― |

## 入れる（会社 PC など）

要るもの: git・Node 18+・Python 3（PPTX を出すなら python-pptx、Word を出すなら python-docx）。ネットワークを使うのは取得（clone・pull）だけで、install と各ツールは外へ通信しません。

1. **取得する**: 配布元のリポジトリは公開です。ログインもトークンも要りません。

   ```bash
   git clone https://github.com/<owner>/tazuna.git ~/tazuna-pkg
   git -C ~/tazuna-pkg checkout v1.79.0                           # 版を固定するなら（tag）
   ```

   git が使えないときは、GitHub の画面（Code → Download ZIP、または Releases の Source code）で ZIP を落として展開し、そのフォルダを `~/tazuna-pkg` として使います。

2. **入れる**: 使いたいリポジトリの直下で `install.mjs` を実行します。

   ```bash
   cd <使うリポジトリ>
   node ~/tazuna-pkg/install.mjs                        # 差分を見せて入れる
   pip install -r tools/tazuna/docs/requirements.txt    # PPTX・Word を出すなら
   git add tools/tazuna .claude/skills CLAUDE.md && git commit -m "tazuna v1.2.0 を入れる"
   ```

入る場所:

```
tools/tazuna/engine/        図エンジン                      ┐
tools/tazuna/repo-map/      リポジトリの構造図              │
tools/tazuna/code-map/      コードの中身の図                │ 更新で上書きされる
tools/tazuna/docs/          文書作成                        │（直接いじらない）
tools/tazuna/VERSION        入れた版                        │
tools/tazuna/.installed.json 入れたファイルの記録            │
.claude/skills/tazuna-*/    スキル                          ┘
CLAUDE.md の印の間          確認ゲートの決まり              ← 印（tazuna:gate:start〜end）の間だけ上書き。印の外は触らない
tazuna.config.json          そのリポジトリ専用の設定        ← ユーザー領域（install は作らない・上書きしない）
```

### 運用を組む（定期実行・当番）

**v1.2.0 から**: 立ち上げで、最初のプロジェクトの役・承認条件（AI に任せる範囲: 控えめ／標準／広め）・常駐説明者も選べます。答えから登録の一覧・権限移譲の表・CLAUDE.md の決まりを書くので、tazuna-auto がその日から回ります。今ある設定は引き継ぎます。

**v1.1.0 から**: Claude Code に「tazuna を立ち上げて」と言うか、`node .claude/skills/tazuna-auto/bin/auto.mjs setup --ask` で、使い方・統括の場所・定期実行・ダッシュボード（この PC／ワークステーションのサーバー／非公開のホスト／ファイル）・回答の受け口・秘書（Claude のチャット／Claude duet）を 1 問ずつ選べます。答えに合わせて設定を書き、人がすることを出します。ダッシュボードの How It Works の先頭に、どの役がどこで動いているかが出ます。

定期実行は claude.ai 側の設定なので、パッケージには入りません。入れた後に次を回すと、作るプロジェクトと「貼る文」が出ます。人はプロジェクトを作って貼るだけで、あとは AI が宣言どおりにスレッドと定期実行を作ります。

```bash
node .claude/skills/tazuna-auto/bin/auto.mjs bootstrap --dir tazuna/hub --init   # tazuna/hub/operations.json と ops/ のひな形を置き、貼る文を出す
node .claude/skills/tazuna-auto/bin/auto.mjs ops --dir tazuna/hub                # 役ごとの最終実行と止まり
```

## 関連ツール

- **CAD の部品キット（cad_kit）** を一緒に入れたときは、最後に `node <cad_kit のパッケージ>/install.mjs --doctor` を回して、この PC が決まり（`solidcraft.lock.json`）どおりかを確かめてください。何も書かず、✓/✗ の表だけを出します。表は計画シートのコメント欄にそのまま貼れます

## 更新する

上げるときは [UPGRADE.md](UPGRADE.md) の先頭の節どおりに `--upgrade` を 1 回回します（入っている部品を見つけて全部入れ、手で変えたファイルはよけてから置き換え、立ち上げの書き直しと点検まで回す）。

```bash
git -C ~/tazuna-pkg pull                         # 新しい版を取る（ZIP なら落とし直して展開し、古いフォルダと入れ替える）
node ~/tazuna-pkg/install.mjs --upgrade          # 上げる（全部）→ git diff で確かめてコミット
node ~/tazuna-pkg/install.mjs --update           # （中身を見たいだけのとき）何が変わるかを見せるだけ（書かない）
```

- `tazuna.config.json` と、作業用の一時フォルダ（`engine/scratchpad/`・`engine/dist/`・`__pycache__/`）は触りません
- `CLAUDE.md` は確認ゲートの印の間だけを書き換えます（無ければ末尾に足す。書かせないなら `--no-claude-md`）。置き場所などを変えたいときは印の外に書いてください
- 上げた後・立ち上げた後に「この環境で何が使えるか」が出ます。いつでも `node .claude/skills/tazuna-auto/bin/auto.mjs features`（試すなら `--try`）か、ダッシュボードの Environment で見られます
- `--upgrade` は手で変えた・足したファイルを `tools/tazuna/.upgrade-backup/<版>/` へよけてから置き換えます（`--update --yes` だけのときは止まります。上書きしてよければ `--force`）

## 使う

```bash
# 見本（架空の講演）から HTML 3 ビューを作る
python3 tools/tazuna/docs/build.py tools/tazuna/docs/examples/sample_talk/deck.json -o /tmp/sample_talk
# PPTX も（テンプレートは tazuna.config.json の pptx_template。無ければ架空の見本テンプレート）
python3 tools/tazuna/docs/build.py tools/tazuna/docs/examples/sample_talk/deck.json --pptx
# 論文調の Word（見本は架空の研究レポート。詳しくは docs/DOCX.md）
python3 tools/tazuna/docs/build.py tools/tazuna/docs/examples/sample_paper/deck.json --docx
```

- 図ツール: `tools/tazuna/engine/interactive/index.html?src=<deck.json への相対パス>` を http で開く（`file://` では読めない）

```bash
# このリポジトリの構造図（規則は対話で作る。既定の置き場所は tazuna/repo_map/）
node tools/tazuna/repo-map/repo_map.mjs init
node tools/tazuna/repo-map/repo_map.mjs build
node tools/tazuna/repo-map/repo_map.mjs open     # サーバのコマンドと URL を出す
```

- 構造図には**全ファイルツリーが入る**。非公開のリポジトリの図は公開ホストへ置かない（規則の `visibility` は既定 `private`。詳しくは `repo-map/README.md`）
```bash
# コードの中身の図（規則の下書き → 抽出。詳しくは code-map/README.md）
python3 tools/tazuna/code-map/code_map.py init src/ --rules tazuna/code_map/rules.json
python3 tools/tazuna/code-map/code_map.py build --rules tazuna/code_map/rules.json
```

- 正本の形は `docs/DECK_FORMAT.md`、PPTX は `docs/PPTX.md`、図の契約は `engine/GRAPH_CONTRACT.md`
- Claude Code では、新しい機能や大きな変更を頼むと、作る前に計画シート（`docs/reviews/`）が出ます（`/tazuna-gate`。決まりは CLAUDE.md の印の間）。シートを開いて答え、「回答をコピー」した文章を貼ると実装が始まります
- Claude Code では「資料を作りたい」「/tazuna-docs」、「このリポジトリの構造図を作って」「/tazuna-repo-map」、「このコードの中身を図にして」「/tazuna-code-map」でスキルが動きます

## 検査

```bash
python3 tools/tazuna/docs/tests/test_build.py
python3 tools/tazuna/docs/tests/test_pptx.py
python3 tools/tazuna/docs/tests/test_apply.py
python3 tools/tazuna/docs/tests/test_docx.py
node tools/tazuna/repo-map/tests/test_repo_map.mjs
python3 tools/tazuna/code-map/tests/test_code_map.py
node .claude/skills/tazuna-gate/tests/test_gate.mjs
node .claude/skills/tazuna-auto/tests/test_auto.mjs
node .claude/skills/tazuna-explain/tests/test_explain.mjs
python3 -I tools/tazuna/security/tests/test_scan.py
node tools/tazuna/engine/verification/verify.mjs   # ブラウザ検査（playwright と Chromium が要る）
```

## 決まり

- 見本はすべて**架空の内容**です
- このリポジトリへの変更は書き出しスクリプト（`export/export.mjs`）経由の PR だけで入ります。使う側のリポジトリからこのリポジトリへは何も送りません（push・PR・Issue を出さない・一方通行）
- 配ったフォルダは更新で上書きされます（先頭の ⚠）

## ライセンス

MIT License（`LICENSE`）。同梱の three.js も MIT です（`engine/vendor/LICENSES.md`）。
