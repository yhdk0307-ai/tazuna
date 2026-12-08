"""図の並べ方（上下・左右）・表のはみ出し・PPTX リンク・8 段の構成ツリーの検査。

  python3 tools/tazuna/docs/tests/test_flow.py
"""
import json
import struct
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(DOCS))

import build  # noqa: E402
import deck_model  # noqa: E402
import deck_views  # noqa: E402
import render_pptx  # noqa: E402


def quiet(_):
    pass


def png(path, w, h):
    """単色の PNG（標準ライブラリだけで書く）。"""
    row = b"\x00" + b"\xc8\xdc\xf0" * w
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    data = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(row * h)) + chunk(b"IEND", b""))
    Path(path).write_bytes(data)


def deck(figs, layout="figure_text", extra=None):
    """章 1 つ・スライド 1 枚・図 figs（[(id, props)]）・結論 1 文の最小の deck。"""
    nodes = [{"id": "deck", "name": "題", "props": {"kind": "deck", "minutes": 1}},
             {"id": "ch1", "name": "章", "props": {"kind": "chapter", "section": "背景（課題）"}},
             {"id": "s1", "name": "図が並ぶ", "props": {"kind": "slide", "layout": layout, "minutes": 1, **(extra or {})}},
             {"id": "t1", "name": "結論", "props": {"kind": "text", "role": "結論"}}]
    edges = [("deck", "ch1"), ("ch1", "s1"), ("s1", "t1")]
    for fid, p in figs:
        nodes.append({"id": fid, "name": fid, "props": {"kind": "figure", **p}})
        edges.append(("s1", fid))
    return {"project": {"id": "DECK-T", "title": "t", "entry": "logic_tree",
                        "tazuna": {"format": "deck", "version": 1, "doc_type": "tech_talk", "chapter_type": "proposal", "stage": 5}},
            "graph": {"nodes": nodes, "edges": [{"id": f"c_{b}", "rel": "contains", "from": a, "to": b} for a, b in edges]},
            "diagrams": []}


def fig_nodes(ids):
    return [{"id": i, "name": i, "props": {"kind": "figure", "image": f"{i}.png"}} for i in ids]


class FigureFlow(unittest.TestCase):
    def test_image_size_png_and_jpeg(self):
        with tempfile.TemporaryDirectory() as d:
            png(Path(d) / "a.png", 30, 20)
            self.assertEqual(tuple(deck_model.image_size(Path(d) / "a.png")), (30, 20))
            # JPEG（SOI + APP0 + SOF0）
            jpg = b"\xff\xd8" + b"\xff\xe0\x00\x10" + b"JFIF\x00" + b"\x00" * 9 + b"\xff\xc0\x00\x0b\x08\x00\x14\x00\x1e\x01\x01\x11\x00"
            (Path(d) / "a.jpg").write_bytes(jpg)
            self.assertEqual(tuple(deck_model.image_size(Path(d) / "a.jpg")), (30, 20))
            self.assertIsNone(deck_model.image_size(Path(d) / "none.png"))

    def test_rule(self):
        with tempfile.TemporaryDirectory() as d:
            for name, size in (("wide", (2200, 640)), ("wide2", (1800, 320)), ("tall", (600, 900)), ("tall2", (600, 900))):
                png(Path(d) / f"{name}.png", *size)
            fs = lambda *ids: fig_nodes(ids)  # noqa: E731
            self.assertEqual(deck_model.figure_flow(fs("wide", "wide2"), d), "col")      # 横長 → 上下
            self.assertEqual(deck_model.figure_flow(fs("tall", "tall2"), d), "row")      # 縦長 → 左右
            self.assertEqual(deck_model.figure_flow(fs("wide"), d), "col")               # 1 つ
            self.assertEqual(deck_model.figure_flow(fs("tall", "missing"), d), "col")    # 画像が無い・読めない → 上下
            tbl = [{"id": "x", "name": "x", "props": {"kind": "figure", "figure_type": "表", "part": "axis_table"}}]
            self.assertEqual(deck_model.figure_flow(tbl + fs("tall"), d), "col")          # 表（縦横比が分からない）→ 上下

    def _build(self, ids_sizes):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        d = Path(tmp.name)
        figs = []
        for name, size in ids_sizes:
            png(d / f"{name}.png", *size)
            figs.append((name, {"figure_type": "写真", "image": f"{name}.png", "source": "photo"}))
        (d / "deck.json").write_text(json.dumps(deck(figs), ensure_ascii=False), encoding="utf-8")
        build.build(d / "deck.json", d / "o", config=None, log=quiet, pptx=render_pptx.HAVE_PPTX)
        return d

    def test_html_and_pptx_agree(self):
        for sizes, want in (((("a", (2200, 640)), ("b", (1800, 320))), "col"), ((("a", (600, 900)), ("b", (600, 900))), "row")):
            d = self._build(sizes)
            html = (d / "o" / "present.html").read_text(encoding="utf-8")
            self.assertIn(f'class="figs flow-{want}"', html)
            if not render_pptx.HAVE_PPTX:
                continue
            from pptx import Presentation
            prs = Presentation(str(next((d / "o").glob("deck*.pptx"))))
            shp = {sh.name: sh for sl in prs.slides for sh in sl.shapes}
            a_, b_ = shp["tz:a"], shp["tz:b"]
            self.assertEqual("row" if b_.left > a_.left + a_.width // 2 and abs(a_.top - b_.top) < 12700 * 20 else "col", want)

    def test_single_figure_unchanged(self):
        d = self._build((("a", (2200, 640)),))
        self.assertNotIn('class="figs ', (d / "o" / "present.html").read_text(encoding="utf-8"))


class TableFit(unittest.TestCase):
    def _html(self, rows):
        part = {"figure_type": "表", "part": "axis_table", "data": {"cols": ["A", "B"], "rows": [{"label": f"r{i}", "cells": ["x", "y"]} for i in range(rows)]}}
        with tempfile.TemporaryDirectory() as t:
            d = Path(t)
            (d / "deck.json").write_text(json.dumps(deck([("f1", part)]), ensure_ascii=False), encoding="utf-8")
            build.build(d / "deck.json", d / "o", config=None, log=quiet)
            return (d / "o" / "present.html").read_text(encoding="utf-8")

    def test_fit_script_and_no_min_height_trap(self):
        s = self._html(12)
        self.assertIn("--pk", s)                 # 字の倍率（箱に入りきらないとき縮める）
        self.assertIn("ResizeObserver", s)
        self.assertIn(".pt-grid{display:grid;column-gap:1.2cqw;min-height:0}", s)   # 行が最大の高さに固定されて箱を越えないように
        self.assertIn(".fig{flex:1;min-width:0;min-height:0", s)

    def test_no_script_without_table(self):
        with tempfile.TemporaryDirectory() as t:
            d = Path(t)
            (d / "deck.json").write_text(json.dumps(deck([("f1", {"figure_type": "写真"})]), ensure_ascii=False), encoding="utf-8")
            build.build(d / "deck.json", d / "o", config=None, log=quiet)
            self.assertNotIn("ResizeObserver", (d / "o" / "present.html").read_text(encoding="utf-8"))


class PptxLink(unittest.TestCase):
    @unittest.skipUnless(render_pptx.HAVE_PPTX, "python-pptx が無い")
    def test_download_link_has_new_tab_fallback(self):
        with tempfile.TemporaryDirectory() as t:
            d = Path(t)
            (d / "deck.json").write_text(json.dumps(deck([("f1", {"figure_type": "写真"})]), ensure_ascii=False), encoding="utf-8")
            build.build(d / "deck.json", d / "o", config=None, log=quiet, pptx=True)
            for v in ("present.html", "review.html", "list.html", "read.html", "script.html"):
                s = (d / "o" / v).read_text(encoding="utf-8")
                self.assertIn("data-pptx-dl", s, v)
                self.assertIn('class="pptx-alt" href="deck.pptx" target="_blank"', s, v)   # 新しいタブで開く
                self.assertIn("window.open", s, v)
            # PPTX を作らないときは出さない
            build.build(d / "deck.json", d / "o2", config=None, log=quiet)
            self.assertNotIn("pptx-alt", (d / "o2" / "present.html").read_text(encoding="utf-8"))


class EightLevelTree(unittest.TestCase):
    def test_eight_levels_draw_and_no_deep_warning(self):
        # 主張 0 段 → 柱 → 根拠 → 要素 5 つ = 8 段（0〜7）。構成ツリーは展開で全部の段を描く（深さの上限は W_TREE_DEEP の 8 段超えだけ）
        raw = deck([])
        N, E = raw["graph"]["nodes"], raw["graph"]["edges"]
        chain = [("claim", "claim"), ("pil", "pillar"), ("ev", "evidence")] + [(f"p{i}", "point") for i in range(5)]
        for i, (nid, kind) in enumerate(chain):
            N.append({"id": nid, "name": f"{i} 段目", "props": {"kind": kind}})
            if i:
                E.append({"id": f"c_{nid}", "rel": "contains", "from": chain[i - 1][0], "to": nid})
        typedef = deck_model.load_type("tech_talk")
        plan = deck_model.plan(raw, typedef)
        self.assertFalse([w for w in plan["warnings"] if w["code"] == "W_TREE_DEEP"])
        views = deck_views.build_views(raw, typedef)
        lt = next(v for v in views if v["meta"]["id"] == "logic_tree")
        self.assertEqual(lt["select"]["roots"], ["claim"])
        self.assertEqual(lt["layout"]["algorithm"], "tree")
        deep = {"id": "p5", "name": "9 段目", "props": {"kind": "point"}}
        N.append(deep)
        E.append({"id": "c_p5", "rel": "contains", "from": "p4", "to": "p5"})
        E.append({"id": "c_p6", "rel": "contains", "from": "p5", "to": "p6"})
        N.append({"id": "p6", "name": "10 段目", "props": {"kind": "point"}})
        plan = deck_model.plan(raw, typedef)
        self.assertTrue([w for w in plan["warnings"] if w["code"] == "W_TREE_DEEP"])   # 9 段を超えたら参考の警告


if __name__ == "__main__":
    unittest.main()
