#!/usr/bin/env python3
"""型の一覧ページを作り直す: patterns.json を template.html の __DATA__ に入れて index.html を書く。

  python3 patterns/build.py            # このフォルダの patterns.json → index.html
  python3 patterns/build.py --check    # index.html が今の patterns.json と合っているか（合っていなければ終了コード 1）

index.html は 1 枚で開ける（外のファイルを読まない）。型を足す・`tool`（いまの道具で描く方法）を直すときは patterns.json を直してから流す。
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def build():
    data = json.loads((HERE / "patterns.json").read_text(encoding="utf-8"))
    tpl = (HERE / "template.html").read_text(encoding="utf-8")
    if "__DATA__" not in tpl:
        sys.exit("template.html に __DATA__ がありません")
    body = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return tpl.replace("__DATA__", body, 1)


if __name__ == "__main__":
    html = build()
    out = HERE / "index.html"
    if "--check" in sys.argv:
        ok = out.exists() and out.read_text(encoding="utf-8") == html
        print("ok" if ok else "index.html が古い: python3 build.py で作り直す")
        sys.exit(0 if ok else 1)
    out.write_text(html, encoding="utf-8")
    print(f"書きました: {out}")
