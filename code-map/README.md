# code-map — コードの中身の図

ソースのフォルダから、モジュール・クラス・関数・import・呼び出し・継承を抜き出し、図エンジンで開ける graph JSON（GRAPH_CONTRACT 準拠）にする。

```
Python ─ ast ─────────┐
C ───── 自前パーサ ───┤
JS ──── 自前パーサ ───┼─▶ 中間表現（ir.py）─▶ 解決（link.py）─▶ graph JSON（emit.py）─▶ 図 4 種＋overlay
VBA ─── 自前パーサ ───┘     記号・生の呼び出し      言語ごとの規則          言語を知らない
```

## 使い方

```bash
python3 tools/tazuna/code-map/code_map.py langs                       # 使える言語（使えない言語は入れ方を表示）
python3 tools/tazuna/code-map/code_map.py init src/ --rules code_map/rules.json   # 規則の下書き（上書きしない）
python3 tools/tazuna/code-map/code_map.py build --rules code_map/rules.json       # 抽出 → graph JSON
python3 tools/tazuna/code-map/code_map.py classify --rules code_map/rules.json    # コードの種類を根拠つきで判定 → 提案ファイル
python3 tools/tazuna/code-map/code_map.py impact --rules code_map/rules.json --base main   # 影響範囲 → <out>.impact.json
```

影響範囲（`impact`）は `git diff -U0 <base>`（未コミットの変更も入る）の変えた行を、その行より前で始まるいちばん近い関数に読み替え、
呼び出し（calls）を逆向きに `--depth` 段（既定 2・`all` で全部）たどる。結果は tag `impact:changed` / `impact:affected` と図 `impact`。
tag の見た目は `project.tagStyles` なので、全体地図・関数構成のファイルの箱にも同じ強調が出る。LLM は使わない。

規則（パスは規則ファイルからの相対）:

| キー | 意味 |
|---|---|
| `visibility` | `"private"` か `"public"`。**無ければ build しない**（非公開のコードの関数名・説明が公開されないため。`init` の既定は private） |
| `root` | 抽出するフォルダ |
| `out` | 書き出す graph JSON |
| `overlay` | 人が採った重ね書き（あれば重ねる） |
| `exclude` | 除外する glob（root からの相対）。既定 `tests/**` など |
| `entry` | 呼び出し図の起点（記号 id。例 `src/app.py#main`）。無ければ呼び出しのある関数を全部出す |
| `title` | 図の題 |
| `flowchart` | フローチャートを作るとき。`{"entries": [記号 id, …], "repeat": {"entry", "label", "question"}, "start", "end", "hide_if": [正規表現], "columns": 列数}`。entries を順につなぎ、`repeat.entry` 以降を繰り返しの枠で囲む（呼ぶ側が回すループを表すとき） |

## 出す図（概要 → 構成 / フロー → ソースの行）

図は木に並ぶ。木は図どうしのリンクで決まり、図エンジンの VIEWS も同じ形になる（`codemap/views.py`）。

```
モデル概要 / Model overview（interface）  入力・出力・前提・制約。「全体地図」「構成」「計算フロー」「コードの流れ」の箱から下りる
├ 全体地図（overview）          ファイルを層の帯（入口・中核・物性や道具）に並べる → 箱を開くと中の関数 → ソースの行
├ 構成
│ ├ モジュール構成（modules）  ファイルと import（上が使う側）→ 関数構成（nested: ファイルの中の関数・呼び出し）
│ └ ブロック図・ROS 図          組み込みのとき
├ 計算フロー（flow）            overlay で足す処理ステップ（1 段 3 箱で折り返し）→ Step の図（stage~*）→ 関数の掘り下げ
└ コードの流れ（flowchart）     規則の flowchart → 関数の掘り下げ（flow~*）
  （関数の呼び出し関係 calls は、計算フローもフローチャートも無いときだけ）
```

- 作らない図: ディレクトリ（左の MODEL の木と同じ）、計算フローと関数（Step の図と同じ）、関数の呼び出し関係（Step の図かフローチャートがあるとき）
- 名前は「日本語 / English」の併記。コードの名前は英語だけ、説明文は日本語。人や AI が付けた名前の英語は `props.nameEn`（提案ファイルで）。日本語を含む名前には必ず英訳（変数名・関数名は代わりにしない）。build が英訳の無い名前を数える
- どこからもつながらない掘り下げ図は、呼ぶ関数を選んでいる Step の図の下へ。無ければ関数構成の中のその関数の箱から開く（浮いた箱は作らない）
- 全体地図の層は規則で下書きし（`layers` の match → ファイル名 → 呼び出しの向き）、AI が提案（P-layer）、人が ✓ した `props.layer` が勝つ。帯は図エンジンの §21 layerBands
- 読む順番 `project.tours`（目的別に 3 本: はじめて読む / 構成をつかむ / 計算を追う）を図の木の順に作る。各歩の説明は箱の `props.tourNote`（提案で ✓）
- 検索の別名 `props.aliases` は AI が提案（`P-alias-N`）し、人が ✓ した分だけ overlay に入る（build は作らない・図ツールの検索 §79 が探す）
- 概要の入口（全体地図・構成・計算フロー・コードの流れ）はモデルの箱の中のボタン。図全体への注記は図の説明に書く
- 図にしか出ない箱には tag `view-only`（MODEL の木は本物のフォルダとファイルだけ）
- 計算フローなどの意味づけは overlay で足す。AI は `*.proposals.json` で提案し、人が図ツールで ✓/✗ → 図エンジンの `bin/apply.mjs` で overlay へ
  - 提案は図と同じ場所に置けば、リンク 1 つ（`?src=…&proposals=…&proposal=<id>`）で ✓/✗ まで開ける。判定はブラウザの中なので、書き出した `*.decisions.json` か文章で AI に返す
  - 反映した提案は `<overlay>.proposals.done.json` へ移す（判定は `<overlay>.decisions.json`）。人が開く提案ファイルには判定待ちだけが残る

## 図の並び・説明・グループ・ソース

- 並び: interface → blocks/ros_graph → modules → nested → flow → flowchart → calls → 掘り下げ図（上の木と同じ順）。`project.entry` は interface。各図に `meta.caption`
- モジュールの意味グループ: overlay に `mgrp~<名前>`（tag `module-group`・`props.description`・`props.order`）とモジュールの `props.group` があれば、`modules` を手置きのグループ図にする（`codemap/groups.py`）
- 説明（`props.description`）: モデル概要の箱は build で事実から組み立てる（`interface.describe`。人・AI の説明があれば触らない）。AI の物理的意味は `physics` を提案 → 人が ✓ → 説明の 2 文目に入る
- `embed_source: true`（規則）: 関数・流れの箱・インターフェースの項目に `props.preview`（番号つきのソース行）を埋める。`visibility: "private"` のときだけ（`codemap/source.py`）

## どの箱からでもソースの行へ（分解の決まり）

図を掘り下げていくと、最後は必ずソースの行に着くようにする。build のたびに検査する。

```
モデル概要 ─ モデル・フローの箱 ─▶ 計算の段 ─ 段の箱 ─▶ 段ごとの図 stage~<段>（関数が 1 つならその行へ直接）
                                                      └▶ フローチャート ─ ↓ の箱 ─▶ 掘り下げ図 ─▶ ソースの行
```

- 抽象の箱（モデル・計算の段）は 1 段下の図へのリンクを持つ。道具が足す（`codemap/reach.py`）
- 関数・流れの箱は、掘り下げ図へのリンクか、ソースの行（`props.path`・`props.line`）を持つ
- **行き止まり** = 図へのリンクもソースの行も無い箱。始め・終わり・続きの印・注記とフォルダの木は数えない。
  build の最後に件数と一覧を出す。規則の `"strict": true` なら 1 件でもあれば失敗（終了コード 3）
- ソースの行を開いたときにファイル全体を出すには、規則に `source_root`（図を開く場所から見たソースのフォルダ → `project.sourceRoot`）を書く。
  元の場所（GitHub など）の行へのリンクは `source_url`（`${path}`・`${line}` → `project.sourceUrl`・GRAPH_CONTRACT §66）。
  **どちらも visibility が private の図でだけ**書ける（非公開の場所が図に入るため）

## 組み込み制御・ロボット

`codemap/embedded.json` に分類の体系（動かし方・機能ブロック・実行の特徴・基盤）と判定の手掛かり、デバイスの辞書。`classify` が `P-emb-1` を書き、`build` が機能ブロック図 `blocks` と ROS のノード/トピック図 `ros_graph` を足す。ROS2（rclpy）の `create_publisher`・`create_subscription`・`create_timer`・`declare_parameter` を Python アダプタが読む（`FileIR.ros`）。

## graph の形

- id: モジュール = ルート名からの相対パス（`app/cart.py`）、記号 = `<モジュール>#<修飾名>`（`app/cart.py#Cart.add`）。`:` は使わない
- type: `folder` / `module` / `function`、クラスは `block` ＋ tag `class`（図エンジンにクラス型が無いため）
- rel: `contains`（parent と併記）/ `imports` / `calls` / `generalizes`（継承）。何回呼ぶかは `props.count`
- 説明: docstring・直前のコメントの 1 行目を `props.description`（`descriptionSource: "source"`）。関数の本文は入れない
- 解決できない呼び出し（外部ライブラリ・動的な呼び出し）は線にせず、件数だけ `project.description` に出す

## 言語

| 言語 | 拡張子 | 読み方 | 依存 |
|---|---|---|---|
| Python | `.py` | 標準の `ast` | なし |
| C | `.c` `.h` | 自前の軽量パーサ（`c_lite.py`）。関数・`#include "…"`・呼び出し（関数ポインタは解かない。`int f PARAMS {` の形も拾う） | なし |
| JavaScript | `.js` `.mjs` `.cjs` `.jsx` | 自前の軽量パーサ（`js_lite.py`）。関数・クラス・メソッド・`const f = () =>`・ES import・`extends` | なし |
| VBA | `.bas` `.cls` `.frm` | 行単位の軽量パーサ。Sub/Function/Property・`Call`・`Mod.Proc`・`New`。`.cls`/`.frm` はファイル全体を 1 クラス。入力はエクスポートしたファイル（Office ファイルから直接は抜かない） | なし |

どの言語も **Python 標準ライブラリだけ**で読む（追加の導入なし。社内 PC でも同じ結果）。
C・JS は構文木を作らず、コメントと文字列を空白にしてから `{ }` `( )` の対応で読む（`adapters/_scan.py`）。
マクロで関数そのものを作る書き方など、珍しい形は拾えないことがある。

## 言語を足す

`codemap/adapters/` にアダプタを 1 つ書き、`codemap/adapters/__init__.py` の `ALL` に並べる。契約は `codemap/ir.py` の `Adapter`:

- `scan(path, rel, module) -> FileIR`: ファイル 1 つ → 記号（`Symbol`）・生の呼び出し（`RawCall`）・取り込み（`RawImport`）・継承（`RawBase`）
- `resolve_import(imp, file, index) -> モジュール id | None`
- 属性: `self_names`（self/this/Me）・`global_names`（取り込まなくても他モジュールの公開名が見えるか）・`constructor`

呼び出し先の解決は `link.py` が共通の規則で行う。`tests/samples/<言語>/` に同じ筋書き（cart → price）の架空サンプルを足し、`tests/test_code_map.py` に 1 本足す。

## 検査

```bash
python3 tools/tazuna/code-map/tests/test_code_map.py
```
