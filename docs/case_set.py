"""案件のセット（set.json）— 1 つの案件で作る部品（発表資料・論文・常駐レポート）を選び、互いのビューをタブで結ぶ。

2026-12-12 計画シート docs_set_20261212: 部品ごとに正本を持ち、セットの 1 ファイルで結ぶ・案件の始めにカードで選ぶ・
選ばなかった部品のタブは薄く出し、押すと「作る」の依頼文をコピーする。形は SET.md。

  {"title": "案件の名前",
   "chosen": ["report", "paper"],                         # 作る部品（slides / paper / report）
   "parts": {"slides": {"view": "slides/interactive/review.html"},   # set.json からの相対パス（配信先でも同じ並びに置く）
             "paper":  {"view": "paper/interactive/paper.html"},
             "report": {"view": "report/index.html"}}}
build.py は deck.json と同じフォルダか 1 つ上の set.json を自分で見つける（--set で指定もできる）。
"""
import json
import os
from pathlib import Path

PARTS = ("slides", "paper", "report")
LABELS = {"slides": "発表資料", "paper": "論文", "report": "常駐レポート"}


def find(deck_path, explicit=None):
    if explicit:
        p = Path(explicit)
        return p if p.is_file() else None
    d = Path(deck_path).resolve().parent
    for c in (d / "set.json", d.parent / "set.json"):
        if c.is_file():
            return c
    return None


def problems(data):
    errs = []
    if not isinstance(data, dict):
        return ["set.json はオブジェクトです"]
    ch = data.get("chosen")
    if not isinstance(ch, list) or not ch or any(x not in PARTS for x in ch):
        errs.append(f"chosen は {list(PARTS)} から 1 つ以上です")
    parts = data.get("parts") if isinstance(data.get("parts"), dict) else {}
    for k, v in parts.items():
        if k not in PARTS:
            errs.append(f"parts の {k!r} は {list(PARTS)} のどれかです")
        elif not isinstance(v, dict) or not isinstance(v.get("view"), str):
            errs.append(f"parts.{k}.view（ビューへの相対パス）が要ります")
    return errs


def links(set_path, out_dir, current):
    """タブに出すもの: [(部品, 名前, href か None, 依頼文)]。current（いまの部品）は出さない。"""
    data = json.loads(Path(set_path).read_text(encoding="utf-8"))
    errs = problems(data)
    if errs:
        raise ValueError("; ".join(errs))
    base = Path(set_path).resolve().parent
    parts = data.get("parts") or {}
    title = data.get("title") or base.name
    out = []
    for k in PARTS:
        if k == current:
            continue
        v = parts.get(k) or {}
        href = None
        if k in data["chosen"] and v.get("view"):
            href = os.path.relpath(base / v["view"], Path(out_dir).resolve()).replace(os.sep, "/")
        ask = f"案件「{title}」に{LABELS[k]}を作って（{Path(set_path).name} の chosen に {k} を足す）"
        out.append((k, LABELS[k], href, ask))
    return out
