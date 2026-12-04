---
name: tazuna-diagram
role: 説明者
description: 構成図・フロー・木・工程線・シーケンス図を、図エンジンで開ける JSON（nodes / edges が正本）として作る・直す・絵（SVG）に書き出す。配置は図エンジンが自動で決め、データには意味だけを書く。「図にして」「構成図を作って」「この図を直して」「/tazuna-diagram」で発動。
user-invocable: true
---

# tazuna-diagram — 図を JSON で作る

図エンジン（`tools/tazuna/engine/`）は、**nodes / edges を正本**にして、図はその選び方（select）と自動配置で描く。座標は書かない。見た目（色・字体・大きさ）は図エンジンの既定値なので、どの PC でも同じに出る。正式な決まりは `tools/tazuna/engine/GRAPH_CONTRACT.md`、形は `tools/tazuna/engine/schema/`。

## 原則 — 意味だけ書き、配置と見た目は図エンジンに任せる

- 箱の名前は短い名詞。長い説明は `description`（右の欄に出る）
- 重要度は `importance`（3 主役・2 重要・無しは普通）。字と箱の大きさは図エンジンが重要度で決める
- 色・大きさ・座標を図ごとに書かない（書くと PC や版で崩れる）
- 図の目標は「全体表示で字が大きく、1 ページで見渡せる」こと。届かないときは図エンジンが折る・畳む

## 手順

1. 何の図かを 1 回で聞く（引数で分かれば聞かない）: 対象・主な箱・線の意味・見せたい順
2. 型を選ぶ（`views[].layout.algorithm`）

| 見せたいもの | 型 |
|---|---|
| 構成・依存（箱と線） | `layered`（既定。`direction: "LR"` か `"TB"`） |
| 計算や処理の流れ | `layered` ＋ `layout.columns`（フロー） |
| 論理の木・ロジックツリー | `tree`（`layout.node.wrap: true` で長い文） |
| 工程・進み具合 | `process`（`props.state` = done / now / wait / todo / fork） |
| 誰から誰へ・いつ | `sequence`（登場者 = nodes の順、やりとり = edges の順。登場者は動ける人・AI だけにし、状態は `{ "kind": "state", "on": <登場者>, "label": … }` の札で書く。図ツールでは下へ送っても登場者の行が上に残る） |

3. JSON を書く: `project.graph.nodes / edges` と `project.views[]`（図ごとに select と layout）。枠は `groups`（中の枠は外の枠の `members` にも書く）
4. 確かめる: `node tools/tazuna/engine/bin/text_size.mjs <json> --strict`（全体表示で字が 10px 未満・重なりを一覧）
5. 見せる: 図ツール `tools/tazuna/engine/interactive/index.html?src=<json>` を http サーバ越しに開く（`file://` では読めない）。絵だけ要るときは `node tools/tazuna/engine/bin/svg.mjs <json> -o out.svg [--view <id>]`（明・暗の色つき SVG 1 個）

## 直すとき

「◯◯を目立たせて」「この線を消して」などは、JSON の該当の項目を直して差分を見せる。作り直さない。人が図ツールで動かした JSON を渡されたら、それを新しい正本にする。

## 日本語と英語

箱・枠・線の名前は「日本語 / English」と書くと、図ツールのアイコンで 1 言語ずつ大きく切り替わる。固有名詞・ファイル名は英語のままでよい。

## ほかのスキルとのつなぎ

- リポジトリの構造図は tazuna-repo-map、コードの中身は tazuna-code-map（どちらも出力はこのスキルと同じ JSON）
- 資料の図は tazuna-docs の deck.json から同じ図エンジンで描く
