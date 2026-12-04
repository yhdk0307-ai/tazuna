# 画像生成のプロンプト（資料の絵を 1 枚ずつ作る）

段 3 の最後の「図の素材決め」で `source: generated` にした図の作り方。AI はプロンプトを書くだけで、生成は人（Gemini などのチャット）。
**1 枚ずつ・連投（前の画像への追加指示）で詰める。** ただし回数と書き方に決まりがある（他の制作で踏んだ失敗から）。

## 流れ（1 枚ごと）

```
① AI: 初回プロンプト（下の 7 欄）     → 人: 生成（できれば 2〜4 案）→ 貼る
② AI: 検査（偏差リスト）→ 編集指示    → 人: 同じチャットで連投 → 貼る
③ 編集は 2 回まで。直らなければ ① のプロンプトを書き直して新しいチャットで作り直す
④ 人が採用 → figure.image に入れ interim を外す。採用した 1 枚を「画風の見本」にして、以降の絵には毎回添付する
```

## ① 初回プロンプトの 7 欄（英語で書く。上から順に）

| 欄 | 書くこと | 例（「越えられない壁」） |
|---|---|---|
| 1 目的 | 聴衆に何を感じさせるか 1 文 | The viewer should feel that only a few dare to face a truly high wall. |
| 2 構図 | 視点（真横・あおり・俯瞰）・物の位置・**大きさの比**・余白の場所 | Side view, eye level. A single wall occupies the right two thirds; a person stands at its foot, the wall is six times the person's height. Empty space on the left. |
| 3 被写体 | 要る物だけ列挙。「それ以外は描かない」 | One person, one wall, one small flag on top. Nothing else. |
| 4 色 | アクセント色を**使う場所を 1 か所**に限る。色名を書いた物は必ず塗られる | Accent deep red (#9F2F2D) ONLY on the flag. Everything else charcoal lines and light grey surfaces. |
| 5 禁止 | 文字・ロゴ・余計な小物・模様・にじみ・グラデーション・影・人物の複製 | No text, no logos, no plants, no windows, no decorative bricks, no stains, no gradients, no drop shadows. |
| 6 画風 | **資料ごとに固定の 1 文**（全部の絵で一字一句同じ） | Flat editorial illustration, thin uniform charcoal lines, warm off-white background, calm. |
| 7 比率 | **置く枠の縦横比**（16:9 とは限らない。列の頭なら横長で低い） | Aspect ratio 3:1. |

- 対比（A と B）は、**先に良い方を仕上げ、それを見本に添付して 2 枚目を作る**（地面の線の高さ・人の大きさ・視点・画風を「見本と同じ」と書く）。素材も揃えると効く（例: 高い壁と同じレンガで低い段差を描くと、ひと目で対比になる）
- 生成の比率は置く枠と同じにし、あとで切り抜かない（切ると枠の中に余白の帯が出る）
- 構図は毎回変える（どの絵も真ん中に棒立ち、は AI 感が出る）
- 実在の人物・会社・製品の名前は書かない（拒否されると、そのチャット全体が使えなくなる。新しいチャットでやり直す）

## ② 連投（前の画像への追加指示）の型

```
In the previous image, change ONLY the following:
- <変える所 1：場所を具体的に（右下の赤いレンガ、左の植木）> → <どうするか>
- <変える所 2>
Keep absolutely everything else identical (composition, style, colors, figures).
Do not add any text, logos or new objects.
```

- **連投は、直したい画像が見えている同じチャットで送る。** 新しいチャットや画像なしで「In the previous image」と送ると、前の画像を見失って別物（実写など）を一から作る（実際に起きた）。新しいチャットでは画像を添付して「In the attached image」と書く
- 1 回の指示は 1〜3 点。たくさん直したいときは ① の書き直しに戻る
- 消したい物は「何があった所に何を描くか」まで書く（例: 植木を消して、白い壁面だけにする）
- **2 回で打ち切る。** 3〜4 回目から線のざらつき・色のにじみが出る
- 劣化した画像を「見本」として添付し直さない。見本はいつも採用済みの 1 枚
- 良い版が出たら、次の指示を出す前に保存しておく（編集で壊れたら戻れるように）

## 検査（AI が、貼られた画像を見て）

1. 先に**偏差リスト**（狙いとの違い）を書く。合っている点から書くと甘くなる
2. 見る所: 目的が一目で伝わるか・7 欄の禁止が守られているか・アクセント色が 1 か所か・置く枠で潰れないか（縮小して見る）・画風が見本と揃っているか
3. 迷ったら不合格にする。合否は人が決める（AI は案と理由まで）
4. **背景色・線の濃さだけのずれは連投しない。** AI が手元で直す（見本の絵の「線・地面・背景」の 3 点に色を合わせ、背景のむらは平らな色に寄せる）。生成し直すと構図まで変わる。元の画像は `figures/src/generated/` に残す
