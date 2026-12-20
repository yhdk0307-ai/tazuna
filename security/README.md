# security — リポジトリとスキルのセキュリティチェック（機械の読み）

人には見えないが AI は読む指示（見えない文字・HTML の隠し・符号化した命令）と、読み込むだけで動くコード・鍵を外へ送るコード・権限の確認を切る設定を、**ネットに出ず・対象を実行せず** に拾う。手順（AI の読み・判定・人のカード）はスキル `tazuna-security` に書く。

```bash
# 解析するリポジトリ（対象のフォルダの外から回す。-I を必ず付ける）
python3 -I tools/tazuna/security/scan.py --format md -- '<対象のフォルダ>'
python3 -I tools/tazuna/security/scan.py --format json --fail-on HIGH -- '<対象>'   # 重い物があれば終了コード 1
python3 -I tools/tazuna/security/scan.py --list-rules                               # 規則の一覧
python3 -I tools/tazuna/security/tests/test_scan.py                                 # この道具の試し
```

- 重さ: **HIGH** = 読んでから決める（止めて人のカード）／**MED** = 指摘の行を前後ごと読む／**LOW** = 一覧だけ
- 「何も出ない」は「機械が拾わなかった」だけで、安全の証明ではない
- 外から取り込む物（スキル・プラグイン・リポジトリ）は、プロジェクトの外の一時フォルダに置いてから調べる（プロジェクトの中に置くと、その中の CLAUDE.md やスキルが AI への指示として読まれる）
- Python 3.10 以上・標準ライブラリだけ。対象のファイルを実行・import・インストールしない

## 出典

`scan.py`・`vetscan/`・`references/` は公開スキル agent-security-vet（MIT）をそのまま取り込んだもの。出典とライセンスは `NOTICE.md`。
