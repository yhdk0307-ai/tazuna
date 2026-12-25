# 前の版から今の版へ上げる（1 回のコマンドで全部）

**どの版からでもこの手順だけで上がります。** 人は Claude Code に「<このリポジトリの URL> の UPGRADE.md の先頭の節どおりに tazuna を上げて」と頼むだけです。AI は下を上から**そのまま**実行します（`<owner>` は渡された URL の持ち主）。配布元は公開なので、ログインもトークンも要りません。

**AI への決まり: 部品・ファイル・手順を選んで飛ばさない。** 何を入れるかは `install.mjs --upgrade` が決めます（入っている部品を記録から見つけて全部入れ、新しい部品も入れる。`--parts` で減らせない）。止まったら、止まった行をそのまま人に見せます。

```bash
PKG=~/tazuna-pkg-$(date +%Y%m%d%H%M)                               # 入れ物は毎回新しいフォルダへ取る（古いのを動かさない。Windows では使用中のフォルダを動かせない）
git clone https://github.com/<owner>/tazuna.git "$PKG"
cd <使うリポジトリ>
node "$PKG/install.mjs" --upgrade                                 # これだけで全部（下の「中でしていること」）。0 で終われば上がっている
git add tools/tazuna .claude/skills tazuna/hub CLAUDE.md && git commit -m "tazuna $(cat tools/tazuna/VERSION) に上げる"
```

**`--upgrade` の中でしていること**（人も AI も選ばない）:

| 順 | すること | 人の手が要るとき |
|---|---|---|
| 1 | 入っている部品を `tools/tazuna/.installed.json` から見つけ、全部と新しい部品を入れる | なし |
| 2 | 手で変えたファイルは止まらずに `tools/tazuna/.upgrade-backup/<版>/` へよけてから置き換える | よけたファイルの一覧が出る。要る変更は `tazuna.config.json`・`tazuna/` へ移す |
| 3 | `tazuna/hub/setup.json` があれば立ち上げを書き直す（今の答えは引き継ぎ、新しい問いは ★。hub の決まり `ops/*.md` なども、手で変えていてもよけてから新しくする。手順書は運用の型で選ぶ（ローカル型は GitHub・PR・起動用 URL を使わない手順書）。手で直した手順書を残したいときは `--upgrade --keep-edited`: 置き換えず、新しいひな形を `<名前>.new` に置いて差分の行数を出す。一度付けると次からも残す・戻すのは `--no-keep-edited`） | ★ で入れた問いが出る。変えるなら `setup --answer <問い>=<値> --write` |
| 4 | 上げた後の点検 `upgrade-check`（無くなったコマンドの呼び出し・同じ節の重なり・セッションの名前の重なり・運用の型）| ✗ の行が出たら人に見せる |
| 5 | 版が上がったかを確かめる | なし |
| 6 | **入れた機能を小さく動かして試す**（`auto.mjs features --try`・AI は使わない・1〜2 分）。「使える・使うときに入れる・設定が要る・壊れている・使わない」と、直す 1 行を出す。ダッシュボードの Environment にも出る | 「直す」「ずれ」「手で直した手順書」に並んだ物だけ、下のとおり人に聞く |

- **入れ物（`~/tazuna-pkg-…`）は取り出し専用**です。定期実行・セッション・ダッシュボードのサーバーの作業フォルダにしません（作業フォルダは使うリポジトリ。入れ物を作業フォルダにすると使用中で入れ替えられない）。`upgrade-check --triggers` が、入れ物を作業フォルダにしている定期実行を ✗ で出します
- **人に聞くのは、6 に並んだ物だけ**です（1 件ずつ、出てきた選択肢をそのままカードで）。「使うときに入れる」は頼まれたときに道具が自分で入れるので聞きません。足りない機能は「直す・今は使わない」、答えと実際のずれは「どちらに合わせるか」、手で直した手順書は「新しい版・自分の版へ戻す」。答えは出てきたコマンドで残し、次からは聞きません。何も並ばなければ、使える数と新しく入った機能を 1 行で伝えて終わりです
- PowerShell では 1 行目を `$PKG = "$HOME\tazuna-pkg-$(Get-Date -Format yyyyMMddHHmm)"` にします（ほかは同じ）
- 消える設定はありません（`tazuna/hub/` の台帳・`tazuna.config.json`・人が書いた `registry.json`・`delegation.json`・`room.json` は触りません）
- 定期実行の指示文（クラウドは `list_triggers`、アプリの定期実行は `[{"name":…,"prompt":…}]`）も照らすなら、上げた後に `node .claude/skills/tazuna-auto/bin/auto.mjs upgrade-check --dir tazuna/hub --triggers <JSON>`
- 上げた後、うまく動いたら古い入れ物（`~/tazuna-pkg`・`~/tazuna-pkg-<前の日時>`）と `tools/tazuna/.upgrade-backup/` は消してかまいません。戻すときは、上げたコミットを `git revert` します
- 版ごとの中身は [CHANGELOG.md](CHANGELOG.md)

---

# v1.18.x から v1.19.0 へ上げる

番人（`auto.mjs watch`）が無くなります。受け取り箱は起動用 URL で起こす定期実行だけになります。上げた後は、受け取り箱の定期実行の指示文を「`ops/inbox.md` を読んで、そのとおりに 1 回行う」だけに直し、鍵（`TAZUNA_FIRE_<P>`）と `fire.json` を用意します。鍵が無い P は朝夕の定期の回だけで動きます。

```bash
git -C ~/tazuna-pkg fetch --tags && git -C ~/tazuna-pkg checkout v1.19.0   # ZIP なら v1.19.0 を落として入れ替える
cd <使うリポジトリ>
node ~/tazuna-pkg/install.mjs --update --yes
node .claude/skills/tazuna-auto/bin/auto.mjs setup --defaults --write    # 立ち上げの問い「起こし方」は 起動用 URL が既定
node .claude/skills/tazuna-auto/bin/auto.mjs e2e check --dir tazuna/hub  # 古い番人の指示・鍵の抜けを数える
git add tools/tazuna .claude/skills tazuna/hub CLAUDE.md && git commit -m "tazuna v1.19.0 に上げる"
```

- 番人のセッションが残っていれば閉じます（続けても害はありませんが、もう何も起こしません）。`watch/<P>` ブランチも要らなくなります（消すのは人が確かめてから）
- P を足す・鍵を入れる手順は `<hub>/mail/README.md` の「P を足したとき」
- 戻すときは、上げたコミットを `git revert` します

---

# v1.2.x から v1.9.0 へ上げる

消えるものはありません。変わる決まりは 1 つで、呼び鈴（PR へのコメントで起こす）をやめ、番人（受け取り箱の続くセッションが `auto.mjs watch <P>` で見張る）に変えました。上げた後に立ち上げを 1 回回すと、新しい問い「起こし方」だけを聞きます（今ある設定は引き継ぎます）。

```bash
git -C ~/tazuna-pkg fetch --tags && git -C ~/tazuna-pkg checkout v1.9.0   # ZIP なら v1.9.0 を落として入れ替える
cd <使うリポジトリ>
node ~/tazuna-pkg/install.mjs --update --yes
node .claude/skills/tazuna-auto/bin/auto.mjs setup --write               # 新しい問いを出して止まる（Claude Code に「tazuna を立ち上げて」でも同じ）
node .claude/skills/tazuna-auto/bin/auto.mjs setup --defaults --write    # ★（番人）で書く。選ぶなら --answer wake=interval
git add tools/tazuna .claude/skills tazuna/hub CLAUDE.md && git commit -m "tazuna v1.7.0 に上げる"
```

- hub の決まり（`ops/*.md`・`mail/README.md`・`ideas/README.md`）は、立ち上げを回すと新しいひな形になります（v1.8.0 から。手で変えていないものだけ。手で変えたものは「置き換えない」と出るので、ひな形と見比べて取り込みます）。番人の直し（生きている印・55 分・強制 push 禁止）と IDEA の取り込みは、これで他の PC にも効きます
- 役ごとのモデル（hub 当番は Sonnet、受け取り箱の番人は Haiku）は AI が自分で変えられません。立ち上げが出す貼る文のとおり、人がスレッドを開いて「モデルは Haiku にして」と書きます
- 版ごとの中身は [CHANGELOG.md](CHANGELOG.md)。戻すときは、上げたコミットを `git revert` します

---

# v1.2.x から v1.2.7 へ上げる

消えるもの・変わる決まりはありません。上げた後に立ち上げを 1 回書き直すと、CLAUDE.md の印 `tazuna:auto` の間に「スレッドのステータスとカード」の決まりが入ります（印の外は触りません）。

```bash
git -C ~/tazuna-pkg fetch --tags && git -C ~/tazuna-pkg checkout v1.2.7   # ZIP なら v1.2.7 を落として入れ替える
cd <使うリポジトリ>
node ~/tazuna-pkg/install.mjs --update --yes
node .claude/skills/tazuna-auto/bin/auto.mjs setup --write
git add .claude/skills CLAUDE.md && git commit -m "tazuna v1.2.7 に上げる"
```

---

# v1.0.0・v1.1.0 から v1.2.0 へ上げる

消えるもの・変わる決まりはありません。上げた後に立ち上げを 1 回回すと、承認条件・役・常駐説明者の 4 問だけを聞きます（v1.0.0 からは、今ある設定を引き継いだうえで残りの問いも聞きます）。人が書いた `registry.json`・`delegation.json`・`room.json` は「今のまま」で引き継ぎ、触りません。

```bash
git -C ~/tazuna-pkg fetch --tags && git -C ~/tazuna-pkg checkout v1.2.0   # ZIP なら v1.2.0 を落として入れ替える
cd <使うリポジトリ>
node ~/tazuna-pkg/install.mjs --update          # 差分を見る（書かない）
node ~/tazuna-pkg/install.mjs --update --yes    # 置き換える
node .claude/skills/tazuna-auto/bin/auto.mjs setup                       # 0 いまを調べる → 新しい問い
node .claude/skills/tazuna-auto/bin/auto.mjs setup --defaults --preview  # 書く前に、変わるファイルを見る
node .claude/skills/tazuna-auto/bin/auto.mjs setup --defaults --write    # ★ で書く（選ぶなら --answer か --ask）
git add tools/tazuna .claude/skills tazuna/hub CLAUDE.md && git commit -m "tazuna v1.2.0 に上げる"
```

- 承認条件を選ぶと、CLAUDE.md の印 `tazuna:auto:start〜end` の間に、任せたことの決まりが入ります（印の外は触りません）。人が書いた `delegation.json` がある場所では「今のまま」が選ばれ、何も書きません
- 非公開のホストでダッシュボードのボタンを使うなら、`.claude/skills/tazuna-auto/templates/receiver/README.md` の手順で受け口の関数を置き、hub 当番に `--verify-url` を足します（CI は要りません）
- 戻すときは、上げたコミットを `git revert` します

---

# v1.0.0 から v1.1.0 へ上げる

消えるもの・変わる決まりはありません。上げた後に立ち上げを 1 回回すと、ダッシュボードに「どこで何が動いているか」が出ます。

```bash
git -C ~/tazuna-pkg fetch --tags && git -C ~/tazuna-pkg checkout v1.1.0   # ZIP なら v1.1.0 を落として入れ替える
cd <使うリポジトリ>
node ~/tazuna-pkg/install.mjs --update          # 差分を見る（書かない）
node ~/tazuna-pkg/install.mjs --update --yes    # 置き換える
node .claude/skills/tazuna-auto/bin/auto.mjs setup     # 立ち上げ（今ある operations.json・room.json はそのまま使う）
git add tools/tazuna .claude/skills tazuna/hub && git commit -m "tazuna v1.1.0 に上げる"
```

- Claude Code に「tazuna を立ち上げて」と言えば、AI が選択肢を 1 問ずつ出します（端末で自分で答えるなら `setup --ask`）
- 増えるファイル: `.claude/skills/tazuna-auto/bin/setup.mjs`・`templates/setup_flow.json`・`templates/reply.js`。使う側には `tazuna/hub/setup.json`（答えと配置）と、サーバーを立てたとき `tazuna/hub/.local/`（git に入れない）ができます
- ダッシュボードと受け口をこの PC・ワークステーションで立てるなら `auto.mjs serve`（手順は `setup` が答えに合わせて出します）
- 戻すときは、上げたコミットを `git revert` します

---

# v0.3.x から v1.0.0 へ上げる

v0.3.0・v0.3.1 を入れているリポジトリを v1.0.0 にする手順です。作業は 5 分ほどで、手で直したファイルが無ければ 3 つのコマンドで終わります。

```
新しい版を取る ──▶ 差分を見る（書かない） ──▶ 置き換えてコミット
 git pull / ZIP     install.mjs --update        install.mjs --update --yes
```

## 1. 上げる

```bash
# ① 新しい版を取る（ZIP なら v1.0.0 の ZIP を落として展開し、古い ~/tazuna-pkg と入れ替える）
git -C ~/tazuna-pkg fetch --tags && git -C ~/tazuna-pkg checkout v1.0.0

# ② 使うリポジトリの直下で、何が変わるかを見る（書かない）
cd <使うリポジトリ>
node ~/tazuna-pkg/install.mjs --update

# ③ 置き換えて、確かめてからコミット
node ~/tazuna-pkg/install.mjs --update --yes
pip install -r tools/tazuna/docs/requirements.txt     # Word を出すなら（python-docx が増えた）
git add tools/tazuna .claude/skills CLAUDE.md && git commit -m "tazuna v1.0.0 に上げる"
```

- ② で「手で変えた・足したファイル」が名指しで出たら、③ は止まります。残したいものは README の「ユーザー領域」（`tazuna.config.json`・`tools/tazuna/` の外・`tazuna-` で始まらないスキル）へ移してからやり直してください。上書きしてよければ `--force` を付けます
- `tazuna.config.json` と、作業用の一時フォルダ（`engine/scratchpad/`・`engine/dist/`・`__pycache__/`）は触りません
- `CLAUDE.md` は確認ゲートの印（`tazuna:gate:start`〜`end`）の間だけを書き換えます

## 2. 何が変わるか

| | 中身 |
|---|---|
| 新しく入る（4 スキル） | `.claude/skills/tazuna-auto/`（自律研究・ダッシュボード）・`tazuna-explain/`（説明ページ）・`tazuna-diagram/`（図を作る）・`tazuna-modeling/`（物理モデル） |
| 増える機能 | 資料作成の論文調 Word（`build.py --docx`・章の型「論文」・式）・図エンジンのシーケンス図・工程線・STL 表示・SVG 書き出し・コード解析の全体地図・影響範囲・読む順番（ツアー） |
| 増える要るもの | Word を出すなら python-docx（`requirements.txt` に入っています）。ほかは v0.3.x と同じ（Node 18+・Python 3） |
| 消えるもの | ありません（ファイルの削除は 0 件） |
| 決まりの変化 | 版番号を 1.0.0 にしました。これからは、壊れる変更は 2.0.0、機能を足すと 1.1.0、直しだけなら 1.0.1 と付けます |

v0.3.1 から上げると、install.mjs の表示で 追加 約 80・変更 約 60・削除 0 です（2026-11-23 に v0.3.1 を入れた空のリポジトリで試した数）。

## 3. 上げた後に試す

```bash
python3 tools/tazuna/docs/tests/test_build.py              # 資料作成（OK と出れば動いている）
python3 tools/tazuna/docs/build.py tools/tazuna/docs/examples/sample_paper/deck.json --docx   # 論文調 Word の見本
node .claude/skills/tazuna-auto/tests/test_auto.mjs        # 自律研究とダッシュボード
```

自律研究（`tazuna-auto`）の運用（定期実行・当番）を組むときは、README の「運用を組む」を見てください。使わなければ何もしなくて構いません。

## 4. 戻す

上げたコミットを取り消せば v0.3.x に戻ります。

```bash
git revert <「tazuna v1.0.0 に上げる」のコミット>
```

パッケージ側も戻すなら `git -C ~/tazuna-pkg checkout v0.3.1` で、次の `--update` は v0.3.1 との差になります。
