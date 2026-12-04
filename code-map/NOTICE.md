# NOTICE — 参考にした外部の考え方

code-map の次の部分は、MIT ライセンスで公開されているコード解説の道具（Understand-Anything）の README に書かれた
機能の考え方を参考に、code-map の流れ（決定的な抽出・AI は提案だけ・人が ✓）に合わせて作ったもの。
元のコード・文・スキーマは読んでおらず、写していない。名前はこの出典の記述にだけ使う（ファイル名・画面・コマンド名には使わない）。

| code-map の部分 | 参考にした考え方 |
|---|---|
| 全体地図 / Overview map（`codemap/layers.py`: ファイルを層の帯に並べる） | 層ごとに色分けした全体図 |
| 影響範囲（`code_map.py impact`: 変えた関数と呼び出し元をたどる） | 変更の波及を示す機能 |
| 読む順番（`project.tours`: 図と箱を決まった順に案内する） | ガイド付きのツアー |

出典: Understand-Anything（MIT License・Copyright Yuxiang Lin / Infinite Universe, Inc.）
