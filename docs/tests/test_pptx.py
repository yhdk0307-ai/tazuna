"""tazuna docs の PPTX 出力の検査。python-pptx が無ければ PPTX の検査は飛ばす（HTML の検査は test_build.py）。

  python3 tools/tazuna/docs/tests/test_pptx.py
"""
import copy
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(DOCS))

import build  # noqa: E402
import deck_model  # noqa: E402
import render_pptx  # noqa: E402  python-pptx が無くても読める

SAMPLE = DOCS / "examples" / "sample_talk" / "deck.json"
TEMPLATE = DOCS / "templates" / "sample_template.pptx"
NEEDS = unittest.skipUnless(render_pptx.HAVE_PPTX, "python-pptx が無いので PPTX の検査は飛ばします")
# 見本テンプレートでの自動の対応（こちらのレイアウト → テンプレートのレイアウト名）
EXPECTED = {"cover": "Title Slide", "section": "Section Header", "message": "Title Only", "figure_text": "Two Content",
            "figure_only": "Title Only", "compare": "Comparison", "summary": "Title and Content", "columns3": "Title Only"}


def quiet(_):
    pass


def refs(shape_name):
    """「tz:a b:title」→ ['a', 'b:title']"""
    return shape_name[len(render_pptx.PREFIX):].split() if shape_name.startswith(render_pptx.PREFIX) else []


def slide_name(slide):
    return slide._element.cSld.get("name") or ""


def by_ref(slide, ref):
    return next((sh for sh in slide.shapes if ref in refs(sh.name)), None)


def structure(path):
    """スライドの並び・レイアウト・図形の名前と文字・ノート（比べるための形）。"""
    from pptx import Presentation
    prs = Presentation(str(path))
    out = []
    for s in prs.slides:
        shapes = sorted((sh.name, sh.text_frame.text if sh.has_text_frame else "") for sh in s.shapes)
        notes = s.notes_slide.notes_text_frame.text if s.has_notes_slide else ""
        out.append((slide_name(s), s.slide_layout.name, shapes, notes))
    return out


def paragraphs(shape):
    return [p.text for p in shape.text_frame.paragraphs]


def strip_mark(t):
    return t[2:] if t[:1] in render_pptx.MARKS else t


@NEEDS
class PptxSample(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from pptx import Presentation
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = Path(cls.tmp.name) / "a"
        cls.code, cls.plan, cls.files = build.build(SAMPLE, cls.out, config=None, log=quiet, pptx=True)
        cls.pptx = cls.out / "deck.pptx"
        cls.prs = Presentation(str(cls.pptx))
        cls.slides = list(cls.prs.slides)
        cls.raw = deck_model.load_json(SAMPLE)
        cls.nodes = {n["id"]: n for n in cls.raw["graph"]["nodes"]}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_written(self):
        self.assertEqual(self.code, 0)
        self.assertIn(self.pptx, self.files)

    def test_slide_count_main_plus_appendix(self):
        self.assertEqual(len(self.slides), len(self.plan["slides"]) + len(self.plan["appendix"]))

    def test_slide_names_and_appendix_numbering(self):
        names = [slide_name(s) for s in self.slides]
        want = [f"tz:{s['node']['id']}" for s in self.plan["slides"]] + \
               [f"tz:{a['source']['node']['id']}#{a['no']}" for a in self.plan["appendix"]]
        self.assertEqual(names, want)
        self.assertEqual([a["no"] for a in self.plan["appendix"]], [f"A{i + 1}" for i in range(len(self.plan["appendix"]))])
        n = len(self.plan["slides"])
        for a, s in zip(self.plan["appendix"], self.slides[n:]):
            label = by_ref(s, f"{a['source']['node']['id']}:label")
            self.assertIsNotNone(label)
            self.assertTrue(label.text_frame.text.startswith(f"予備 {a['no']}"))

    def test_layouts_follow_auto_mapping(self):
        for s, sl in zip(self.plan["slides"], self.slides):
            self.assertEqual(sl.slide_layout.name, EXPECTED[s["layout"]["id"]], s["node"]["id"])
        for a, sl in zip(self.plan["appendix"], self.slides[len(self.plan["slides"]):]):
            has_fig = any(deck_model.kind_of(x) == "figure" for x in a["items"])
            self.assertEqual(sl.slide_layout.name, EXPECTED["figure_text" if has_fig else "summary"])

    def test_template_master_preserved(self):
        from pptx import Presentation
        tpl = Presentation(str(TEMPLATE))
        self.assertEqual([l.name for l in self.prs.slide_layouts], [l.name for l in tpl.slide_layouts])
        self.assertEqual(len(self.prs.slide_masters), len(tpl.slide_masters))
        self.assertEqual((self.prs.slide_width, self.prs.slide_height), (tpl.slide_width, tpl.slide_height))

    def test_titles_in_title_placeholder(self):
        for s, sl in zip(self.plan["slides"], self.slides):
            t = by_ref(sl, f"{s['node']['id']}:title")
            self.assertIsNotNone(t, s["node"]["id"])
            self.assertTrue(t.is_placeholder, "タイトルはテンプレートのタイトル枠に入れる")
            self.assertEqual(t.text_frame.text, s["title"])

    def test_body_matches_placement(self):
        for s, sl in zip(self.plan["slides"], self.slides):
            texts = s["body"]
            lay = s["layout"]["id"]
            if lay == "cover":
                shape = by_ref(sl, texts[0]["id"])
                self.assertEqual(paragraphs(shape)[:len(texts)], [t["name"] for t in texts])
                continue
            if lay == "compare":
                for c in range(2):
                    col = [t for t in texts if deck_model.props(t).get("column", 0) == c]
                    shape = by_ref(sl, col[0]["id"])
                    self.assertEqual([strip_mark(p) for p in paragraphs(shape)], [t["name"] for t in col])
                    head = by_ref(sl, f"{s['node']['id']}:column-{c}")
                    self.assertEqual(head.text_frame.text, deck_model.props(s["node"])["columns"][c])
                continue
            if lay == "columns3":
                for c, col in enumerate(s["columns"]):
                    shape = by_ref(sl, col[0]["id"])
                    self.assertEqual(refs(shape.name), [t["id"] for t in col])
                    self.assertEqual(paragraphs(shape), [t["name"] for t in col])
                shape = by_ref(sl, s["callout"][0]["id"])
                self.assertEqual(paragraphs(shape), [t["name"] for t in s["callout"]])
                continue
            if not texts:
                continue
            shape = by_ref(sl, texts[0]["id"])
            self.assertIsNotNone(shape, s["node"]["id"])
            self.assertEqual(refs(shape.name), [t["id"] for t in texts], "段落の順 = 名前の id の順")
            got = [strip_mark(p) for p in paragraphs(shape)]
            self.assertEqual(got, [t["name"] for t in texts], s["node"]["id"])

    def test_notes_are_mid_roles(self):
        for s, sl in zip(self.plan["slides"], self.slides):
            notes = sl.notes_slide.notes_text_frame.text if sl.has_notes_slide else ""
            if s["notes_text"]:
                self.assertIn(s["notes_text"], notes)
            for t in s["notes"]:
                self.assertIn(t["name"], notes)
            body_text = "\n".join(sh.text_frame.text for sh in sl.shapes if sh.has_text_frame)
            for t in s["notes"]:
                self.assertNotIn(t["name"], body_text, "中の役割がスライドに出ている")

    def test_low_roles_only_in_appendix(self):
        n = len(self.plan["slides"])
        main_ids = {r.split(":")[0] for sl in self.slides[:n] for sh in sl.shapes for r in refs(sh.name)}
        apx_ids = {r.split(":")[0] for sl in self.slides[n:] for sh in sl.shapes for r in refs(sh.name)}
        low = {x["id"] for a in self.plan["appendix"] for x in a["items"]}
        self.assertTrue(low)
        self.assertFalse(low & main_ids, "低い役割が本編に出ている")
        self.assertTrue(low <= apx_ids)

    def test_every_node_id_is_traceable(self):
        seen = set()
        for sl in self.slides:
            seen.add(slide_name(sl)[3:].split("#")[0])
            for sh in sl.shapes:
                seen |= {r.split(":")[0] for r in refs(sh.name)}
            if sl.has_notes_slide:
                seen |= {r.split(":")[0] for r in refs(sl.notes_slide.notes_placeholder.name)}
        want = {i for i, n in self.nodes.items() if deck_model.kind_of(n) in ("slide", "text", "figure", "chapter")
                and not deck_model.is_proposal(n)}
        want -= {c["node"]["id"] for c in self.plan["chapters"] if deck_model.props(c["node"]).get("section") == "表紙"}
        self.assertEqual(want - seen, set(), "PPTX の名前に出てこないノード")
        proposals = {i for i, n in self.nodes.items() if deck_model.is_proposal(n)}
        self.assertFalse(proposals & seen, "提案が PPTX に出ている")

    def test_figures(self):
        from pptx.enum.shapes import MSO_SHAPE_TYPE
        f_flow = next(sh for sl in self.slides for sh in sl.shapes if refs(sh.name) == ["f_flow"])
        # 図の参照があり figures/f_flow.png がある → テンプレートの枠に画像として入る（縦横比を保つ）
        self.assertTrue(f_flow.element.tag.endswith("}pic"))
        self.assertTrue(f_flow.is_placeholder)
        w, h = f_flow.image.size
        self.assertAlmostEqual(f_flow.width / f_flow.height, w / h, places=2)
        # 実体の無い図は枠（四角）と種類の文字
        f_hours = next(sh for sl in self.slides for sh in sl.shapes if refs(sh.name) == ["f_hours"])
        self.assertEqual(f_hours.shape_type, MSO_SHAPE_TYPE.AUTO_SHAPE)
        self.assertIn("グラフ", f_hours.text_frame.text)
        # グラフ・表は図の名前を上に題として出し（下線つき）、名前を注に二度出さない（v1.70.0）
        self.assertTrue(any(refs(sh.name) == ["f_hours:heading"] for sl in self.slides for sh in sl.shapes))
        self.assertTrue(any(refs(sh.name) == ["f_hours:heading-rule"] for sl in self.slides for sh in sl.shapes))
        hd = next(sh for sl in self.slides for sh in sl.shapes if refs(sh.name) == ["f_hours:heading"])
        self.assertLess(abs((hd.left + hd.width / 2) - (f_hours.left + f_hours.width / 2)), 0.05 * 914400, "題は図の真ん中")
        self.assertFalse(any(refs(sh.name) == ["f_hours:caption"] for sl in self.slides for sh in sl.shapes))

    def test_placeholder_fills_figure_area(self):
        """画像の無い図の枠: 図の箱の高さいっぱい（下はキャプション）。種類は上・❶❷❸ は中段に横へ等間隔。"""
        from pptx.enum.text import MSO_ANCHOR
        IN = 914400
        s = next(x for x in self.plan["slides"] if x["node"]["id"] == "s09")
        sl = self.slides[s["no"] - 1]
        box = by_ref(sl, "f_trial")
        cap = by_ref(sl, "f_trial:caption")
        title = by_ref(sl, "s09:title")
        self.assertIsNone(by_ref(sl, "s09:rule"), "罫線は引かない（v1.66.0）")
        top = by_ref(sl, "f_trial:heading") or box   # グラフ・表は題（下線つき）が図のすぐ上（v1.70.0）
        self.assertLess(top.top - (title.top + title.height), 0.3 * IN, "枠がタイトルのすぐ下から始まっていない")
        self.assertLessEqual(top.top, box.top)
        if cap is not None:
            self.assertLess(abs(box.top + box.height - cap.top), 0.02 * IN)
        end = cap or box   # 名前を題に出した図は注が無く、枠が下の余白まで
        self.assertGreater(end.top + end.height, self.prs.slide_height - 0.4 * IN, "枠＋キャプションが下の余白まで届いていない")
        self.assertEqual(box.text_frame.vertical_anchor, MSO_ANCHOR.TOP)
        marks = [sh for sh in sl.shapes if refs(sh.name) == ["f_trial:marks"]]
        self.assertEqual([m.text_frame.text for m in marks], ["❶", "❷"])
        mid = box.top + box.height / 2
        for m in marks:
            self.assertLess(abs(m.top + m.height / 2 - mid), 0.05 * IN)
        self.assertLess(abs((marks[0].left + marks[-1].left + marks[-1].width) / 2 - (box.left + box.width / 2)), 0.05 * IN)

    def cols_shapes(self, sid, n=3):
        sl = self.slides[next(x for x in self.plan["slides"] if x["node"]["id"] == sid)["no"] - 1]
        return sl, [by_ref(sl, f"{sid}:column-{c}") for c in range(n)]

    def test_columns_no_cards_top_aligned(self):
        """比較・3 列: カード（地の色の四角）は描かない。列のかたまりは本体の上下の真ん中（上の空き ≒ 下の空き・上は罫線の 0.5in 以上下）・幅は同じ・間は空きだけ。"""
        from pptx.enum.shapes import MSO_SHAPE_TYPE
        IN = 914400
        for sid, n in (("s12", 3), ("s13", 3), ("s08", 2)):
            sl, heads = self.cols_shapes(sid, n)
            rule = by_ref(sl, f"{sid}:title")   # 罫線は無い（v1.66.0）。タイトルの箱の下端が基準
            rule_top = rule.top + rule.height
            autos = [sh for sh in sl.shapes if sh.shape_type == MSO_SHAPE_TYPE.AUTO_SHAPE and not sh.name.endswith("-step")]
            self.assertEqual(autos, [], f"{sid} にカードが残っている")
            self.assertFalse([sh for sh in sl.shapes if sh.name.startswith(f"tz:{sid}:col-")])
            first = min(sh.top for sh in sl.shapes if sh.top >= rule_top + 1)
            last = max(sh.top + sh.height for sh in sl.shapes if sh.top >= rule_top + 1 and sh.name.startswith("tz:"))
            self.assertGreaterEqual((first - rule_top) / IN, 0.5 - 0.03, sid)   # タイトルの箱の下 → 中身の箱 0.1in ＋ 0.4in より下
            below = (self.prs.slide_height - 0.2 * IN) - last                               # 本体の下端（下の余白 0.2in）まで
            self.assertLess(abs((first - rule_top - 0.5 * IN) - below), 0.35 * IN, f"{sid}: 上下の空きがそろっていない")
            self.assertEqual(len({h.width for h in heads}), 1)
            self.assertEqual(len({h.top for h in heads}), 1)
            for a, b in zip(heads, heads[1:]):
                self.assertGreaterEqual(b.left - (a.left + a.width), 0.6 * IN, "列の間が狭い")

    def test_columns3_numbers(self):
        """numbers（既定）: 見出しの上に細い大きな数字 01 02 03（numeral 36pt・補助の文字色・細い書体）→ 見出し 15pt 太字 → 文（行間 1.4）。
        まとめは列のすぐ下・左に短いアクセント色の線。"""
        from pptx.enum.dml import MSO_THEME_COLOR
        IN = 914400
        s = next(x for x in self.plan["slides"] if x["node"]["id"] == "s12")
        sl, heads = self.cols_shapes("s12")
        cols = deck_model.props(s["node"])["columns"]
        bodies = [by_ref(sl, col[0]["id"]) for col in s["columns"]]
        for c in range(3):
            num = by_ref(sl, f"s12:column-{c}-num")
            r = num.text_frame.paragraphs[0].runs[0]
            self.assertEqual((num.text_frame.text, r.font.size.pt, bool(r.font.bold)), (f"0{c + 1}", 36.0, False))
            self.assertEqual(r.font.color.theme_color, MSO_THEME_COLOR.TEXT_1)
            self.assertGreater(r.font.color.brightness, 0.3, "数字が補助の文字色でない")
            A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
            self.assertEqual(r._r.find(f"{A}rPr").find(f"{A}latin").get("typeface"), "Yu Gothic UI Light")
            h = heads[c]
            self.assertEqual(h.text_frame.text, cols[c])
            self.assertTrue(all(x.font.bold and x.font.size.pt == 15.0 for x in h.text_frame.paragraphs[0].runs))
            self.assertTrue(num.top + num.height <= h.top < h.top + h.height <= bodies[c].top)
            self.assertEqual(num.left, h.left)
            self.assertEqual(h.left, bodies[c].left)
            self.assertAlmostEqual(bodies[c].text_frame.paragraphs[0].line_spacing, 1.4)
            self.assertIsNone(by_ref(sl, f"s12:column-{c}-step"))
        call = by_ref(sl, "t12g")
        line = by_ref(sl, "s12:callout-rule")
        self.assertAlmostEqual(line.width / IN, 0.3, delta=0.01)
        self.assertEqual(line.line.color.theme_color, MSO_THEME_COLOR.ACCENT_1)
        self.assertEqual(line.left, heads[0].left)
        self.assertGreater(call.left, line.left + line.width)
        self.assertTrue(call.top <= line.top <= call.top + call.height)
        gap = call.top - max(b.top + b.height for b in bodies)
        self.assertTrue(0 < gap <= 0.45 * IN, "まとめが列のすぐ下にない")
        self.assertNotIn("t12h", {r for sh in sl.shapes for r in refs(sh.name)}, "注釈がスライドに出ている")

    def test_columns3_steps(self):
        """steps: 濃いグレーの丸 1 2 3（20pt）（列の左端）・丸 1 の中心から丸 3 の中心までの細い黒の線（丸の後ろ）→ 見出し → 文。まとめは文だけ。"""
        from pptx.enum.dml import MSO_THEME_COLOR
        sl, heads = self.cols_shapes("s13")
        dots = [by_ref(sl, f"s13:column-{c}-step") for c in range(3)]
        line = by_ref(sl, "s13:steps-line")
        names = [sh.name for sh in sl.shapes]
        for c, d in enumerate(dots):
            self.assertEqual(d.text_frame.text, str(c + 1))
            self.assertEqual(d.fill.fore_color.theme_color, MSO_THEME_COLOR.TEXT_1)
            self.assertEqual(d.text_frame.paragraphs[0].runs[0].font.size.pt, 20.0)
            self.assertEqual(d.left, heads[c].left, "丸が列の左端にない")
            self.assertLess(d.top + d.height, heads[c].top)
            self.assertLess(names.index(line.name), names.index(d.name), "線が丸の前にある")
            self.assertIsNone(by_ref(sl, f"s13:column-{c}-num"))
        self.assertEqual(line.left, dots[0].left + dots[0].width // 2)
        self.assertEqual(line.left + line.width, dots[2].left + dots[2].width // 2)
        self.assertEqual(line.height, 0)
        self.assertEqual(line.top, dots[0].top + dots[0].height // 2)
        self.assertIsNone(by_ref(sl, "s13:callout-rule"))
        self.assertIsNotNone(by_ref(sl, "t13e"))

    def test_compare_uses_numbers(self):
        """比較（2 列）も同じ書き方（01 02）。テンプレートの見出し・本文の枠を列の位置へ動かして使う。"""
        sl, heads = self.cols_shapes("s08", 2)
        for c in range(2):
            self.assertTrue(heads[c].is_placeholder)
            self.assertEqual(by_ref(sl, f"s08:column-{c}-num").text_frame.text, f"0{c + 1}")

    def test_no_marks_over_images(self):
        """画像を貼った図には ❶❷❸ を重ねない（印は画像の中にある。HTML と同じ）。画像の無い枠には付ける。"""
        names = {r for sl in self.slides for sh in sl.shapes for r in refs(sh.name)}
        self.assertNotIn("f_flow:marks", names)
        self.assertNotIn("f_arch:marks", names)
        self.assertIn("f_trial:marks", names)

    def test_no_empty_placeholders(self):
        for sl in self.slides:
            for sh in sl.placeholders:
                if sh.has_text_frame:
                    self.assertTrue(sh.text_frame.text.strip(), f"{slide_name(sl)} に空の枠 {sh.name}")

    def runs(self):
        for sl in self.slides:
            for sh in sl.shapes:
                if sh.has_text_frame:
                    for p in sh.text_frame.paragraphs:
                        for r in p.runs:
                            yield sl, sh, r

    def test_type_scale_at_most_four_sizes(self):
        """4 段だけ。例外はちょうど 2 つ: 表紙の題（cover）と列の数字 01 02 03（numeral）。ほかでは使わない。"""
        sizes, cover, numeral = set(), set(), set()
        for sl, sh, r in self.runs():
            self.assertIsNotNone(r.font.size, f"{slide_name(sl)} {sh.name} の大きさが決まっていない: {r.text!r}")
            if sh.name == "tz:s01:title":
                cover.add(r.font.size.pt)
            elif sh.name.endswith("-num"):
                numeral.add(r.font.size.pt)
            else:
                sizes.add(r.font.size.pt)
        self.assertEqual(numeral, {36.0})
        self.assertLessEqual(len(sizes), 4, sizes)
        self.assertEqual(sizes, {24.0, 20.0, 15.0, 12.0})
        self.assertEqual(cover, {35.0})
        self.assertGreaterEqual(min(cover), 32.0, "表紙の題は 4 段の最大よりはっきり大きい")

    def test_hierarchy_label_title_body(self):
        """章の名前 = アクションタイトルの大きさ > 本文。タイトルは章の名前の 1 行下。"""
        s = next(x for x in self.plan["slides"] if x["node"]["id"] == "s07")
        sl = self.slides[s["no"] - 1]
        label = by_ref(sl, s["chapter"]["id"])
        title = by_ref(sl, "s07:title")
        body = by_ref(sl, s["body"][0]["id"])
        size = lambda sh: max(r.font.size.pt for p in sh.text_frame.paragraphs for r in p.runs)  # noqa: E731
        self.assertEqual(size(label), size(title))
        self.assertEqual(size(label), 20.0)
        self.assertGreater(size(title), size(body))
        self.assertLess(abs(title.top - (label.top + label.height)), 914400 * 0.02, "タイトルの箱は見出しの帯のすぐ下")

    def test_label_on_top_and_rule_under_title(self):
        """内容のスライド: 章の名前がいちばん上の文字（上の帯 = 24pt の 1 行＋空きの中で上下・左右の中央）・
        アクションタイトルは行数（1 行か 2 行・文字の幅の見積もり）ぶん（行間 1.2）の箱で上下中央・罫線なし・左右の余白 0.5in。章扉・目次の見出しは「目次」。"""
        IN = 914400
        from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
        band = int(24 * 1.5 * 12700) + int(0.257 * IN)   # 前の版と同じ上の空き（v1.68.0）
        W = self.prs.slide_width
        for s in self.plan["slides"]:
            if s["layout"]["id"] in ("cover", "message"):
                continue
            sl = self.slides[s["no"] - 1]
            want = [f"{s['node']['id']}:header"] if s["layout"]["id"] == "section" else [s["chapter"]["id"]]
            label = next(sh for sh in sl.shapes if refs(sh.name) == want)
            if s["layout"]["id"] == "section":
                self.assertEqual(label.text_frame.text, "目次")
            texts = [sh for sh in sl.shapes if sh.has_text_frame and sh.text_frame.text.strip()]
            self.assertEqual(min(texts, key=lambda sh: sh.top).element, label.element, s["node"]["id"])
            self.assertGreaterEqual(label.top, 0)
            self.assertLessEqual(label.top + label.height, band + 1, "章の名前が上の帯からはみ出す")
            self.assertTrue(0.7 * IN <= band <= 0.8 * IN, band / IN)
            self.assertEqual(label.text_frame.vertical_anchor, MSO_ANCHOR.MIDDLE)
            self.assertEqual(label.text_frame.paragraphs[0].alignment, PP_ALIGN.CENTER)
            self.assertLess(abs(label.left + label.width / 2 - W / 2), 0.05 * IN, "章の名前が左右の中央にない")
            self.assertEqual(label.text_frame.paragraphs[0].runs[0].font.size.pt, 20.0)
            title = by_ref(sl, f"{s['node']['id']}:title")
            lines = deck_model.line_count(s["title"], (W - 2 * 0.5 * IN) / 12700, 20)
            self.assertLess(abs(title.height - int(lines * 20 * 1.2 * 12700)), 0.01 * IN, "アクションタイトルの箱が行数ぶんでない")
            self.assertIn(lines, (1, 2), s["node"]["id"])
            self.assertLess(abs(title.top - band), 0.01 * IN, "アクションタイトルの箱が帯のすぐ下にない")
            self.assertEqual(title.text_frame.vertical_anchor, MSO_ANCHOR.MIDDLE, "1 行のときに上下中央にならない")
            self.assertAlmostEqual(title.text_frame.paragraphs[0].line_spacing, 1.2)
            self.assertIsNone(by_ref(sl, f"{s['node']['id']}:rule"), "罫線は引かない（v1.66.0）")
            self.assertEqual((title.left, title.width), (int(0.5 * IN), W - int(1.0 * IN)), "左右の余白は 0.5in")
            others = [sh for sh in sl.shapes if sh.element is not label.element and sh.element is not title.element]
            self.assertTrue(all(sh.top >= title.top + title.height for sh in others), "中身がタイトルの箱より上にある")

    def test_default_font_is_yu_gothic_ui(self):
        A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
        for sl, sh, r in self.runs():
            rpr = r._r.find(f"{A}rPr")
            want = "Yu Gothic UI Light" if sh.name.endswith("-num") else "Yu Gothic UI"  # 列の数字だけ細い書体
            self.assertEqual(rpr.find(f"{A}latin").get("typeface"), want)
            self.assertEqual(rpr.find(f"{A}ea").get("typeface"), want)

    def test_no_footer_placeholders(self):
        from pptx.enum.shapes import PP_PLACEHOLDER
        bad = (PP_PLACEHOLDER.FOOTER, PP_PLACEHOLDER.SLIDE_NUMBER, PP_PLACEHOLDER.DATE)
        for sl in self.slides:
            for ph in sl.placeholders:
                self.assertNotIn(ph.placeholder_format.type, bad, slide_name(sl))
            self.assertFalse(any(r.endswith((":footer", ":no")) for sh in sl.shapes for r in refs(sh.name)))

    def test_marks_are_ink(self):
        from pptx.enum.dml import MSO_THEME_COLOR
        n = 0
        for sl, sh, r in self.runs():
            if r.text.strip() and all(c in render_pptx.MARKS + " " for c in r.text):
                self.assertEqual(r.font.color.theme_color, MSO_THEME_COLOR.TEXT_1, f"{sh.name} {r.text!r}")
                n += 1
        self.assertGreater(n, 5)

    def test_figure_text_proportions(self):
        """図＋説明: 図は画像・グラフ 7 割／文字の多い部品 6 割（render_html.figure_ratio）、図の箱は下の余白まで。"""
        import render_html
        IN = 914400
        H = self.prs.slide_height
        for s in self.plan["slides"]:
            if s["layout"]["id"] != "figure_text":
                continue
            sl = self.slides[s["no"] - 1]
            title = by_ref(sl, f"{s['node']['id']}:title")
            fig = by_ref(sl, s["figures"][0]["id"])
            cap = by_ref(sl, f"{s['figures'][0]['id']}:caption")
            text = by_ref(sl, s["body"][0]["id"])
            cw = text.left + text.width - title.left
            end = cap or fig   # 図の箱の下端（注が無ければ図そのもの）
            fig_w = cap.width if cap is not None else fig.width   # 注の無いグラフ・表は図の枠の幅（画像の無い枠は箱いっぱい）  # 図の箱の幅（画像は縦横比で縮むので、キャプションの幅 = 箱の幅で見る）
            r = render_html.figure_ratio(None, deck_model.props(s["node"]), s["figures"])
            self.assertAlmostEqual(fig_w / cw, r, delta=0.03, msg=s["node"]["id"])
            self.assertAlmostEqual(text.width / cw, 1 - r, delta=0.03, msg=s["node"]["id"])
            self.assertLessEqual(end.top + end.height, H - 0.15 * IN)
            self.assertGreaterEqual(text.top + text.height, H - 0.5 * IN)
            if fig.shape_type is not None and not fig.element.tag.endswith("}pic"):
                self.assertGreaterEqual(end.top + end.height, H - 0.5 * IN, "図の箱が下の余白まで伸びていない")

    def test_stable_structure(self):
        out2 = Path(self.tmp.name) / "b"
        build.build(SAMPLE, out2, config=None, log=quiet, pptx=True)
        self.assertEqual(structure(self.pptx), structure(out2 / "deck.pptx"))

    def test_committed_pptx_is_current(self):
        committed = SAMPLE.parent / "interactive" / "deck.pptx"
        self.assertEqual(structure(committed), structure(self.pptx),
                         "見本の deck.pptx が古い: python3 build.py examples/sample_talk/deck.json --pptx で作り直す")


@NEEDS
class InlineBoldAndSummaryLead(unittest.TestCase):
    """v1.66.0: 文の中の **強調** は太字の run（印は出さない）・まとめの文頭の **見出し** は項目ごとの箱で見出し 20pt 太字＋本文 16pt・番号なし。"""

    @classmethod
    def setUpClass(cls):
        from pptx import Presentation
        cls.tmp = tempfile.TemporaryDirectory()
        t = Path(cls.tmp.name)
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["t04a"]["name"] = "手戻りは**担当探し**で生じる"
        nodes["t11a"]["name"] = "**作成時間が 4 分の 1** 人が書く所見は残す"
        nodes["t11b"]["name"] = "所見は人が書く形を残す"
        nodes["s04"]["name"] = "あ" * 12            # 1 行に入る題
        nodes["s05"]["name"] = "い" * 60            # 2 行になる題
        (t / "deck.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
        build.build(t / "deck.json", t / "o", config=None, log=quiet, pptx=True)
        cls.prs = Presentation(str(t / "o" / "deck.pptx"))
        cls.slides = {slide_name(x): x for x in cls.prs.slides}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_bold_runs(self):
        sh = next(x for x in self.slides["tz:s04"].shapes if "t04a" in refs(x.name))
        runs = [(r.text, bool(r.font.bold)) for r in sh.text_frame.paragraphs[0].runs]
        self.assertEqual(runs[-3:], [("手戻りは", False), ("担当探し", True), ("で生じる", False)])
        for sl in self.prs.slides:
            for x in sl.shapes:
                if x.has_text_frame:
                    self.assertNotIn("**", x.text_frame.text, x.name)

    def test_summary_lead_boxes(self):
        IN = 914400
        sl = self.slides["tz:s11"]
        a, b = by_ref(sl, "t11a"), by_ref(sl, "t11b")
        pa = a.text_frame.paragraphs
        self.assertEqual([p.text for p in pa], ["作成時間が 4 分の 1", "人が書く所見は残す"])
        self.assertEqual((pa[0].runs[0].font.size.pt, bool(pa[0].runs[0].font.bold)), (20.0, True))
        self.assertEqual((pa[1].runs[0].font.size.pt, bool(pa[1].runs[0].font.bold)), (15.0, False))
        self.assertFalse(a.text_frame._txBody.xpath(".//a:buAutoNum"), "見出しの項目に番号は付けない")
        self.assertEqual(b.text_frame.text, "2. 所見は人が書く形を残す")   # 見出しの無い項目は全体の何番目か
        # 項目は詰めて固まりで上下の真ん中（あいだ 3.4cqw = 前の版の空き。v1.68.0）
        self.assertLess(abs(b.top - (a.top + a.height) - int(self.prs.slide_width * 3.4 / 100)), 2)
        self.assertEqual(a.text_frame.vertical_anchor, __import__("pptx.enum.text", fromlist=["MSO_ANCHOR"]).MSO_ANCHOR.MIDDLE)
        title = by_ref(sl, "s11:title")
        c = by_ref(sl, "t11c")
        top_gap = a.top - (title.top + title.height + int(0.227 * IN))
        self.assertLess(abs(top_gap - (self.prs.slide_height - int(0.2 * IN) - (c.top + c.height))), 3, "固まりが上下の真ん中")

    def test_title_lines_one_or_two(self):
        for sid, lines in (("s04", 1), ("s05", 2)):
            t = by_ref(self.slides[f"tz:{sid}"], f"{sid}:title")
            self.assertLess(abs(t.height - int(lines * 20 * 1.2 * 12700)), 100, sid)

    def test_cover_subtitle_ink_title_size(self):
        """表紙の副題は本文の大きさ（15pt）・濃い色。発表者・日付の行だけ 12pt・補助の色。"""
        cover = next(sl for sl in self.prs.slides if slide_name(sl).startswith("tz:s01"))
        box = next(sh for sh in cover.shapes if sh.has_text_frame and "t01" in refs(sh.name))
        sub, who = box.text_frame.paragraphs[0].runs[0], box.text_frame.paragraphs[-1].runs[0]
        self.assertEqual(sub.font.size.pt, 15.0)
        self.assertEqual(who.font.size.pt, 12.0)
        self.assertEqual(sub.font.color.brightness, 0)      # 副題は文字色のまま（補助の色にしない）
        self.assertGreater(who.font.color.brightness, 0.3)


@NEEDS
class PptxImage(unittest.TestCase):
    def test_props_image_keeps_aspect(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            shutil.copy(SAMPLE, t / "deck.json")
            Image.new("RGB", (400, 100), (200, 190, 180)).save(t / "wide.png")
            raw = deck_model.load_json(t / "deck.json")
            for n in raw["graph"]["nodes"]:
                if n["id"] == "f_hours":
                    n["props"]["image"] = "wide.png"
            (t / "deck.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            code, _, _ = build.build(t / "deck.json", t / "o", config=None, log=quiet, pptx=True)
            self.assertEqual(code, 0)
            from pptx import Presentation
            prs = Presentation(str(t / "o" / "deck.pptx"))
            pic = next(sh for sl in prs.slides for sh in sl.shapes if refs(sh.name) == ["f_hours"])
            self.assertTrue(pic.element.tag.endswith("}pic"))
            self.assertAlmostEqual(pic.width / pic.height, 4.0, places=2)
            self.assertLessEqual(pic.left + pic.width, prs.slide_width)


    def test_follows_storyboard_layout(self):
        """PPTX も HTML と同じ構成: 列の頭の図（列の中心にそろえ、丸も中心）・図の格子と →・sketch は出さない・まとめは太字。"""
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            shutil.copy(SAMPLE, t / "deck.json")
            raw = deck_model.load_json(t / "deck.json")
            g = raw["graph"]
            col = next(n for n in g["nodes"] if n["props"].get("kind") == "slide" and n["props"].get("layout") == "columns3")
            col["props"]["column_style"] = "steps"
            for i in range(3):
                g["nodes"].append({"id": f"cf{i}", "name": f"図{i}", "props": {"kind": "figure", "figure_type": "イラスト", "column": i}})
                g["edges"].append({"id": f"c_cf{i}", "rel": "contains", "from": col["id"], "to": f"cf{i}"})
            g["nodes"].append({"id": "sk", "name": "下書き", "props": {"kind": "figure", "figure_type": "イラスト", "icon": "wall", "sketch": True}})
            g["edges"].append({"id": "c_sk", "rel": "contains", "from": col["id"], "to": "sk"})
            ft = next(n for n in g["nodes"] if n["props"].get("kind") == "slide" and n["props"].get("layout") == "figure_text")
            ft["props"]["figure_grid"] = 2
            for i in (1, 2):
                g["nodes"].append({"id": f"gi{i}", "name": f"段{i}", "props": {"kind": "figure", "figure_type": "写真"}})
                g["edges"].append({"id": f"c_gi{i}", "rel": "contains", "from": ft["id"], "to": f"gi{i}"})
            (t / "deck.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            code, _, _ = build.build(t / "deck.json", t / "o", config=None, log=quiet, pptx=True)
            self.assertEqual(code, 0)
            from pptx import Presentation
            prs = Presentation(str(t / "o" / "deck.pptx"))
            sl = next(x for x in prs.slides if slide_name(x).endswith(col["id"]) or by_ref(x, f"{col['id']}:column-0"))
            for i in range(3):
                fig, dot, head = by_ref(sl, f"cf{i}"), by_ref(sl, f"{col['id']}:column-{i}-step"), by_ref(sl, f"{col['id']}:column-{i}")
                self.assertIsNotNone(fig)
                self.assertLess(abs((fig.left + fig.width / 2) - (dot.left + dot.width / 2)), 12700 * 2)   # 丸の中心 = 図の中心
                self.assertLess(fig.top, by_ref(sl, f"cf{i}").top + 1)
                self.assertGreater(fig.top, head.top)                                                       # 見出しの下に図
            self.assertIsNone(by_ref(sl, "sk"))                                                             # 下書きは出さない
            sl2 = next(x for x in prs.slides if by_ref(x, "gi1"))
            # 見本の図 1 つ＋gi1・gi2 を 2 列に: 1 行目は 先の図 → gi1、2 行目は gi2
            self.assertIsNotNone(by_ref(sl2, "gi1:arrow"))                                                  # 同じ行の隣を →
            self.assertIsNone(by_ref(sl2, "gi2:arrow"))                                                     # 行の頭には付けない
            self.assertGreater(by_ref(sl2, "gi2").top, by_ref(sl2, "gi1").top)                              # 2 行目


    def test_lines_have_no_shadow(self):
        """直線（罫線・ステップの線・まとめの線）に影を付けない。python-pptx の直線はテーマの効果 1 番（影）を参照するため、効果を空にする。"""
        from pptx import Presentation
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            build.build(SAMPLE, t / "o", config=None, log=quiet, pptx=True)
            prs = Presentation(str(t / "o" / "deck.pptx"))
            ns = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
            lines = [sh for sl in prs.slides for sh in sl.shapes if sh.shape_type in (1, 9)]   # 図形（丸・枠）と直線
            self.assertTrue(lines)
            for sh in lines:
                self.assertIsNotNone(sh._element.spPr.find(f"{ns}effectLst"), sh.name)
                self.assertIsNone(sh._element.find("{http://schemas.openxmlformats.org/presentationml/2006/main}style"), sh.name)   # テーマの参照ごと外す
                self.assertIsNotNone(sh._element.spPr.find(f"{ns}ln"), sh.name)                                                  # 線は明示

    def test_download_link_has_build_stamp(self):
        """--pptx のときだけ各ビューに「PPTX」リンク。落ちる名前と PPTX の更新日時に作った日時（古い版と取り違えない）。"""
        import datetime
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            code, _, _ = build.build(SAMPLE, t / "o", config=None, log=quiet, pptx=True)
            self.assertEqual(code, 0)
            html = (t / "o" / "review.html").read_text(encoding="utf-8")
            self.assertRegex(html, r'<a href="deck.pptx" download="sample_talk_\d{8}-\d{4}\.pptx" data-pptx-dl title="PPTX"><i class="tz-ic" data-ic="pptx"></i><span class="tz-t">PPTX</span></a>')
            from pptx import Presentation
            mod = Presentation(str(t / "o" / "deck.pptx")).core_properties.modified
            self.assertLess(abs((datetime.datetime.utcnow() - mod).total_seconds()), 600)
            build.build(SAMPLE, t / "h", config=None, log=quiet)
            self.assertNotIn(">PPTX</span></a>", (t / "h" / "review.html").read_text(encoding="utf-8"))


@NEEDS
class PptxTemplate(unittest.TestCase):
    def test_three_column_template_shapes(self):
        """会社のテンプレートに 3 列の枠があれば使う: 見出し＋本文 ×3（compare3）・コンテンツ ×3（three）。"""
        from types import SimpleNamespace as NS
        from pptx.enum.shapes import PP_PLACEHOLDER

        def ph(i, left, top, w, h):
            return NS(left=left, top=top, width=w, height=h, placeholder_format=NS(idx=i, type=PP_PLACEHOLDER.BODY))
        six = [ph(1, 0, 0, 30, 5), ph(2, 0, 10, 30, 40), ph(3, 40, 0, 30, 5), ph(4, 40, 10, 30, 40),
               ph(5, 80, 0, 30, 5), ph(6, 80, 10, 30, 40)]
        pairs = render_pptx._columns(six, 3)
        self.assertEqual([(a.placeholder_format.idx, b.placeholder_format.idx) for a, b in pairs], [(1, 2), (3, 4), (5, 6)])
        self.assertIsNone(render_pptx._columns(six[:4], 3))
        three = [ph(3, 80, 10, 30, 40), ph(1, 0, 10, 30, 40), ph(2, 40, 10, 30, 40)]
        self.assertTrue(render_pptx._side_by_side(three))
        self.assertFalse(render_pptx._side_by_side([ph(1, 0, 0, 30, 40), ph(2, 10, 0, 30, 40), ph(3, 80, 0, 30, 40)]))
        title = NS(placeholder_format=NS(idx=0))
        r = render_pptx.roles_for("columns3", {"name": "3 列", "title": title, "content": six, "category": "compare3"})
        self.assertEqual({k: r[k] for k in ("head", "body", "head2", "body2", "head3", "body3")},
                         {"head": 1, "body": 2, "head2": 3, "body2": 4, "head3": 5, "body3": 6})
        r = render_pptx.roles_for("columns3", {"name": "3 つ", "title": title, "content": three, "category": "three"})
        self.assertEqual({k: r[k] for k in ("body", "body2", "body3")}, {"body": 1, "body2": 2, "body3": 3})
        self.assertIn("columns3", render_pptx.OUR_LAYOUTS)
        self.assertTrue({"head3", "body3"} <= set(render_pptx.MAP_KEYS))

    def test_columns3_config_mapping(self):
        """pptx_layouts.columns3 に Comparison（2 列）の枠を書いた: 書いた枠はそのまま使い、足りない列は文字の箱。"""
        with tempfile.TemporaryDirectory() as t:
            cfg = Path(t) / "tazuna.config.json"
            cfg.write_text(json.dumps({"pptx_layouts": {"columns3": {"layout": "Comparison", "title": 0, "head": 1, "body": 2,
                                                                      "head2": 3, "body2": 4}}}), encoding="utf-8")
            logs = []
            code, plan, _ = build.build(SAMPLE, Path(t) / "o", config=str(cfg), log=logs.append, pptx=True)
            self.assertEqual(code, 0, logs)
            from pptx import Presentation
            s = next(x for x in plan["slides"] if x["layout"]["id"] == "columns3")
            sl = Presentation(str(Path(t) / "o" / "deck.pptx")).slides[s["no"] - 1]
            self.assertEqual(sl.slide_layout.name, "Comparison")
            h0, h2 = by_ref(sl, "s12:column-0"), by_ref(sl, "s12:column-2")
            self.assertTrue(h0.is_placeholder)
            self.assertFalse(h2.is_placeholder)
            for col in s["columns"]:
                self.assertIsNotNone(by_ref(sl, col[0]["id"]))

    def test_inspect_template_is_json(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = build.main(["--inspect-template", str(TEMPLATE)])
        self.assertEqual(code, 0)
        info = json.loads(buf.getvalue())
        self.assertEqual([l["name"] for l in info["layouts"]][:2], ["Title Slide", "Title and Content"])
        ph = info["layouts"][0]["placeholders"][0]
        self.assertTrue({"idx", "type", "name", "left_in", "top_in", "width_in", "height_in"} <= set(ph))
        self.assertEqual({k: v["layout"] for k, v in info["auto_mapping"].items()}, EXPECTED)

    def test_auto_mapping_ignores_layout_names(self):
        """会社のテンプレートはレイアウト名が違う（日本語など）。形だけで同じ対応になる。"""
        from pptx import Presentation
        prs = render_pptx.open_template(TEMPLATE)
        before = {k: [l.name for l in prs.slide_layouts].index(v["layout"]) for k, v in render_pptx.auto_mapping(prs).items()}
        for i, l in enumerate(prs.slide_layouts):
            l.name = f"レイアウト {i + 1}"
        after = {k: [l.name for l in prs.slide_layouts].index(v["layout"]) for k, v in render_pptx.auto_mapping(prs).items()}
        self.assertEqual(before, after)

    def test_config_mapping_is_honored(self):
        with tempfile.TemporaryDirectory() as t:
            cfg = Path(t) / "tazuna.config.json"
            cfg.write_text(json.dumps({
                "pptx_template": str(TEMPLATE),
                "pptx_layouts": {"summary": {"layout": "Content with Caption", "title": 0, "body": 2},
                                 "message": {"layout": "Title and Content"}},
            }), encoding="utf-8")
            logs = []
            code, plan, _ = build.build(SAMPLE, Path(t) / "o", config=str(cfg), log=logs.append, pptx=True)
            self.assertEqual(code, 0, logs)
            from pptx import Presentation
            prs = Presentation(str(Path(t) / "o" / "deck.pptx"))
            for s, sl in zip(plan["slides"], prs.slides):
                lay = s["layout"]["id"]
                want = {"summary": "Content with Caption", "message": "Title and Content"}.get(lay, EXPECTED[lay])
                self.assertEqual(sl.slide_layout.name, want, s["node"]["id"])
                if lay == "summary":
                    body = by_ref(sl, s["body"][0]["id"])
                    self.assertTrue(body.is_placeholder)
                    self.assertEqual(body.placeholder_format.idx, 2)

    def test_type_scale_ratio_and_template_fonts_from_config(self):
        with tempfile.TemporaryDirectory() as t:
            cfg = Path(t) / "tazuna.config.json"
            cfg.write_text(json.dumps({"theme": {"type_scale": {"heading": 28, "body": 14}},
                                       "layout": {"figure_text_ratio": 0.6},
                                       "respect_template_fonts": True}), encoding="utf-8")
            code, plan, _ = build.build(SAMPLE, Path(t) / "o", config=str(cfg), log=quiet, pptx=True)
            self.assertEqual(code, 0)
            from pptx import Presentation
            prs = Presentation(str(Path(t) / "o" / "deck.pptx"))
            sizes, faces = set(), 0
            for sl in prs.slides:
                for sh in sl.shapes:
                    if sh.has_text_frame:
                        for p in sh.text_frame.paragraphs:
                            for r in p.runs:
                                sizes.add(r.font.size.pt)
                                faces += r.font.name is not None
            self.assertEqual(sizes, {35.0, 36.0, 28.0, 20.0, 14.0, 12.0})  # 35 は表紙の題・36 は列の数字（例外）
            self.assertEqual(faces, 0, "respect_template_fonts なのに書体を書いている")
            s = next(x for x in plan["slides"] if x["layout"]["id"] == "figure_text")
            sl = prs.slides[s["no"] - 1]
            cap = by_ref(sl, f"{s['figures'][0]['id']}:caption")
            text = by_ref(sl, s["body"][0]["id"])
            title = by_ref(sl, f"{s['node']['id']}:title")
            self.assertAlmostEqual(cap.width / (text.left + text.width - title.left), 0.6, delta=0.03)

    def test_bad_config_is_noted_not_fatal(self):
        notes = []
        prs = render_pptx.open_template(TEMPLATE)
        m = render_pptx.resolve_mapping(prs, {"summary": {"layout": "No Such Layout"}, "cover": {"layout": "Title Slide", "body": 99},
                                              "unknown": {}}, notes)
        self.assertEqual(m["summary"]["layout"], "Title and Content")
        self.assertIsNone(m["cover"]["body"])
        self.assertEqual(len(notes), 3, notes)

    def test_template_precedence_and_sample_warning(self):
        """--template ＞ 環境変数 TAZUNA_PPTX_TEMPLATE ＞ 設定 pptx_template ＞ 見本。~ を展開。見本のときだけ警告。"""
        import os
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            cfg = t / "tazuna.config.json"
            cfg.write_text(json.dumps({"pptx_template": "from_cfg.pptx"}), encoding="utf-8")
            env = {build.TEMPLATE_ENV: str(t / "from_env.pptx")}
            self.assertEqual(build.resolve_template(cfg, str(t / "arg.pptx"), env), (str(t / "arg.pptx"), "引数"))
            self.assertEqual(build.resolve_template(cfg, None, env), (str(t / "from_env.pptx"), "環境変数"))
            self.assertEqual(build.resolve_template(cfg, None, {}), (str((t / "from_cfg.pptx").resolve()), "設定"))
            self.assertEqual(build.resolve_template(None, None, {}), (None, "見本"))
            self.assertEqual(build.resolve_template(None, None, {build.TEMPLATE_ENV: "  "}), (None, "見本"))
            home = os.path.expanduser("~")
            self.assertEqual(build.resolve_template(None, None, {build.TEMPLATE_ENV: "~/x.potx"}), (os.path.join(home, "x.potx"), "環境変数"))
            self.assertEqual(build.pptx_settings(cfg, None, env)[0], str(t / "from_env.pptx"))
            # 実際に作る: 環境変数のテンプレートで書ける・警告は出ない。環境変数が無ければ見本の警告
            old = os.environ.get(build.TEMPLATE_ENV)
            try:
                os.environ[build.TEMPLATE_ENV] = str(TEMPLATE)
                logs = []
                code, _, _ = build.build(SAMPLE, t / "o1", config=None, log=logs.append, pptx=True)
                self.assertEqual(code, 0)
                self.assertFalse([m for m in logs if "見本テンプレート" in m], logs)
                self.assertTrue(any("指定の出どころ: 環境変数" in m for m in logs), logs)
                os.environ[build.TEMPLATE_ENV] = str(t / "nothing.pptx")  # 環境変数の指す先が無い → 引数が勝つ
                logs = []
                code, _, _ = build.build(SAMPLE, t / "o2", config=None, log=logs.append, pptx=True, template=str(TEMPLATE))
                self.assertEqual(code, 0, logs)
                del os.environ[build.TEMPLATE_ENV]
                logs = []
                code, _, _ = build.build(SAMPLE, t / "o3", config=None, log=logs.append, pptx=True)
                self.assertEqual(code, 0)
                warn = [m for m in logs if "見本テンプレート（架空）で作っています" in m]
                self.assertEqual(len(warn), 1, logs)
                self.assertIn("TAZUNA_PPTX_TEMPLATE", warn[0])
                self.assertIn("pptx_template", warn[0])
            finally:
                if old is None:
                    os.environ.pop(build.TEMPLATE_ENV, None)
                else:
                    os.environ[build.TEMPLATE_ENV] = old

    def test_final_blocks_pptx_and_todo_warned_in_pptx(self):
        raw = deck_model.load_json(SAMPLE)
        next(n for n in raw["graph"]["nodes"] if n["id"] == "s10")["name"] = "結果は [要確認: 数字] です"
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            logs = []
            code, _, files = build.build(p, Path(t) / "o", config=None, log=logs.append, pptx=True, final=True)
            self.assertEqual(code, 5)
            self.assertEqual(files, [])
            self.assertFalse((Path(t) / "o" / "deck.pptx").exists())
            logs = []
            code, _, files = build.build(p, Path(t) / "o2", config=None, log=logs.append, pptx=True, template=str(TEMPLATE))
            self.assertEqual(code, 0)
            self.assertTrue(any("未確定の印 1 件が PPTX" in m for m in logs), logs)

    def test_potx_template(self):
        """.potx（本体の種類だけ違う）も開ける。"""
        import zipfile
        with tempfile.TemporaryDirectory() as t:
            potx = Path(t) / "x.potx"
            with zipfile.ZipFile(TEMPLATE) as z, zipfile.ZipFile(potx, "w") as w:
                for item in z.infolist():
                    blob = z.read(item.filename)
                    if item.filename == "[Content_Types].xml":
                        blob = blob.replace(b"presentationml.presentation.main+xml", b"presentationml.template.main+xml")
                    w.writestr(item, blob)
            code, _, _ = build.build(SAMPLE, Path(t) / "o", config=None, log=quiet, pptx=True, template=str(potx))
            self.assertEqual(code, 0)

    def test_template_slides_are_dropped(self):
        """テンプレートに見本のスライドが入っていても、出力には deck の分だけ。"""
        from pptx import Presentation
        with tempfile.TemporaryDirectory() as t:
            prs = Presentation(str(TEMPLATE))
            prs.slides.add_slide(prs.slide_layouts[1]).shapes.title.text = "テンプレートの見本"
            prs.save(Path(t) / "with_slide.pptx")
            code, plan, _ = build.build(SAMPLE, Path(t) / "o", config=None, log=quiet, pptx=True,
                                        template=str(Path(t) / "with_slide.pptx"))
            out = Presentation(str(Path(t) / "o" / "deck.pptx"))
            self.assertEqual(len(out.slides), len(plan["slides"]) + len(plan["appendix"]))


BLOCK = "import sys; sys.modules['pptx'] = None; sys.path.insert(0, sys.argv[1]); import build; sys.exit(build.main(sys.argv[2:]))"


class WithoutPptx(unittest.TestCase):
    """python-pptx が無い環境: HTML は作れる・--pptx は分かる言葉で止まる（終了コード 3）。"""

    def run_blocked(self, *args):
        return subprocess.run([sys.executable, "-c", BLOCK, str(DOCS), *args], capture_output=True, text=True, encoding="utf-8", errors="replace")

    def test_html_still_builds(self):
        with tempfile.TemporaryDirectory() as t:
            r = self.run_blocked(str(SAMPLE), "-o", t, "--no-config")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(sorted(p.name for p in Path(t).iterdir()), ["figures", "list.html", "present.html", "read.html", "review.html", "script.html"])

    def test_pptx_request_fails_clearly(self):
        with tempfile.TemporaryDirectory() as t:
            r = self.run_blocked(str(SAMPLE), "-o", t, "--no-config", "--pptx")
            self.assertEqual(r.returncode, 3)
            self.assertIn("pip install -r tools/tazuna/docs/requirements.txt", r.stderr)
            self.assertTrue((Path(t) / "present.html").exists(), "HTML は書いてある")
            r = self.run_blocked("--inspect-template", str(TEMPLATE))
            self.assertEqual(r.returncode, 3)
            self.assertIn("python-pptx", r.stderr)



@NEEDS
class PptxParts(unittest.TestCase):
    """描ける部品は PPTX でも同じ並びで描く（文字の箱と罫線・ハーベイボールは円＋扇形）。"""

    def test_axis_and_harvey(self):
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["f_hours"]["props"].update(part="axis_table", data={"cols": ["いま", "後"], "rows": [
            {"group": "準備", "label": "集める", "cells": ["手で写す", "自動"]},
            {"group": "準備", "label": "確かめる", "cells": ["目で見る", "差分だけ"]}]})
        nodes["f_trial"]["props"].update(part="harvey_ball_table", data={"cols": ["案 A", "案 B"], "rows": [
            {"label": "速さ", "values": [4, 1], "note": "理由"}]})
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                code, _, _ = build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            self.assertEqual(code, 0)
            from pptx import Presentation
            names = {sh.name: sh for sl in Presentation(Path(t) / "o" / "deck.pptx").slides for sh in sl.shapes}
        texts = {sh.text_frame.text for sh in names.values() if sh.has_text_frame}
        self.assertTrue({"準備", "集める", "確かめる", "手で写す", "差分だけ"} <= texts)
        self.assertEqual(sum(1 for n in names if n.startswith("tz:f_hours:cell") and names[n].text_frame.text == "準備"), 1)  # 束ねる
        self.assertIn("tz:f_hours:head-rule", names)
        self.assertNotIn("tz:f_hours", names)                       # 破線の枠は描かない
        pie = names["tz:f_trial:ball-0-2:fill"]
        self.assertIn('prst="pie"', etree_tostring(pie))
        self.assertIn("tz:f_trial:legend-ball-4", names)
        self.assertIn("tz:f_trial:legend-ball-1", names)


    def test_three_line_table(self):
        """data.rules = "three" は三線表: 上・見出しの下・下の 3 本の黒線と、行のあいだの薄い罫線。文字は箱のまま（人が直せる）。widths で列の幅。"""
        import part_draw
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        data = {"label_head": "モデル", "cols": ["出力", "電圧"], "rules": "three", "widths": [0.5, 0.25, 0.25], "rows": [
            {"label": "一定", "cells": ["表せない", "表せない"]}, {"label": "補正あり", "cells": ["表せる", "表せる"]}]}
        nodes["f_hours"]["props"].update(part="axis_table", data=data)
        self.assertEqual(part_draw.grid("axis_table", data)["widths"], [0.5, 0.25, 0.25])
        self.assertIn("pt-three", part_draw.html("axis_table", data))
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                code, _, _ = build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            self.assertEqual(code, 0)
            from pptx import Presentation
            names = {sh.name: sh for sl in Presentation(Path(t) / "o" / "deck.pptx").slides for sh in sl.shapes}
        rules = sorted(n for n in names if n.startswith("tz:f_hours:") and "rule" in n and "heading" not in n)
        self.assertEqual(rules, ["tz:f_hours:bottom-rule", "tz:f_hours:head-rule", "tz:f_hours:rule-0", "tz:f_hours:top-rule"])
        self.assertTrue({"表せない", "補正あり"} <= {sh.text_frame.text for sh in names.values() if sh.has_text_frame})

    def test_chevrons_and_gantt(self):
        from pptx.enum.shapes import MSO_SHAPE
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["f_hours"]["props"].update(part="chevron_steps", data={"focus": 2, "steps": [{"label": "集める"}, {"label": "写す"}, {"label": "確かめる"}]})
        nodes["f_trial"]["props"].update(part="gantt", data={"periods": ["4月", "5月"], "rows": [{"label": "整理", "start": 0, "end": 1}]})
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                code, _, _ = build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            from pptx import Presentation
            shapes = [sh for sl in Presentation(Path(t) / "o" / "deck.pptx").slides for sh in sl.shapes]
        names = {sh.name: sh for sh in shapes}
        self.assertEqual(names["tz:f_hours:step-0"].auto_shape_type, MSO_SHAPE.PENTAGON)
        self.assertEqual(names["tz:f_hours:step-2"].auto_shape_type, MSO_SHAPE.CHEVRON)
        self.assertEqual(names["tz:f_hours:step-2"].text_frame.text, "確かめる")
        bar = names["tz:f_trial:bar-0"]
        idx = [sh.name for sh in shapes]
        self.assertLess(idx.index("tz:f_trial:grid-1"), idx.index("tz:f_trial:bar-0"))   # 縦線は棒の下


    def test_flow_and_compare(self):
        """縦の流れ・2 列の対比は PPTX でも文字の箱と線で描く（画像にしない）。hl・add_from の文字は強調色（青 #1F5FA8）。"""
        from pptx.dml.color import RGBColor
        BLUE = RGBColor(0x1F, 0x5F, 0xA8)
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["f_hours"]["props"].update(part="flow_steps", data={"steps": [
            {"label": "ずれを見る", "note": "どの変数か", "hl": True}, {"label": "式を足す"}]})
        nodes["f_trial"]["props"].update(part="list_compare", data={"cols": [
            {"head": "いつもの候補", "items": ["足す・引く"]}, {"head": "新しい候補", "items": ["左の全部", "物理の項"], "add_from": 1}]})
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                code, _, _ = build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            self.assertEqual(code, 0)
            from pptx import Presentation
            names = {sh.name: sh for sl in Presentation(Path(t) / "o" / "deck.pptx").slides for sh in sl.shapes}
        self.assertEqual(names["tz:f_hours:label-0"].text_frame.text, "ずれを見る")
        self.assertEqual(names["tz:f_hours:note-0"].text_frame.text, "どの変数か")
        self.assertIn("tz:f_hours:arrow-1", names)
        self.assertNotIn("tz:f_hours:arrow-0", names)
        self.assertEqual(names["tz:f_hours:row-0"].line.color.rgb, BLUE)   # hl の枠
        self.assertNotEqual(names["tz:f_hours:row-1"].line.color.rgb, None)                              # ほかは灰色
        self.assertEqual(names["tz:f_hours:label-0"].text_frame.paragraphs[0].runs[0].font.color.rgb, BLUE)
        self.assertEqual(names["tz:f_trial:item-1-1"].text_frame.text, "＋ 物理の項")
        self.assertEqual(names["tz:f_trial:item-1-1"].text_frame.paragraphs[0].runs[0].font.color.rgb, BLUE)
        self.assertEqual(names["tz:f_trial:item-1-0"].text_frame.text, "左の全部")
        self.assertIn("tz:f_trial:divider", names)

    def test_charts(self):
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["f_hours"]["props"].update(part="waterfall", data={"start": {"label": "いま", "value": 20},
            "steps": [{"label": "転記", "value": -8}], "end": {"label": "後", "value": 12}})
        nodes["f_trial"]["props"].update(part="stacked_bar", data={"categories": ["4月"], "series": [{"label": "A", "values": [3]}, {"label": "B", "values": [2]}]})
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            from pptx import Presentation
            names = {sh.name: sh for sl in Presentation(Path(t) / "o" / "deck.pptx").slides for sh in sl.shapes}
        texts = {sh.text_frame.text for n, sh in names.items() if n.startswith("tz:f_hours:text")}
        self.assertTrue({"20", "−8", "12", "いま", "転記", "後"} <= texts)
        self.assertIn("tz:f_hours:link-0", names)                      # 棒と棒をつなぐ細い線
        self.assertEqual(sum(1 for n in names if n.startswith("tz:f_trial:bar-")), 2)
        self.assertIn("tz:f_trial:legend-chip-0", names)


    def test_stats(self):
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["f_hours"]["props"].update(part="big_stat_pair", data={"arrow": True, "items": [{"label": "いま", "value": "20 時間"}, {"label": "後", "value": "5 時間"}]})
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            from pptx import Presentation
            names = {sh.name: sh for sl in Presentation(Path(t) / "o" / "deck.pptx").slides for sh in sl.shapes}
        self.assertEqual(names["tz:f_hours:value-1"].text_frame.text, "5 時間")
        self.assertIn("tz:f_hours:arrow", names)
        self.assertTrue(names["tz:f_hours:value-0"].text_frame.paragraphs[0].runs[0].font.bold)


class PptxCycleLines(unittest.TestCase):
    def test_cycle_and_lines(self):
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["f_hours"]["props"].update(part="cycle", data={"steps": [{"label": "見つける"}, {"label": "絞る"}, {"label": "進める"}], "back": "次へ", "focus": 0})
        nodes["f_trial"]["props"].update(part="scenario_lines_cagr", data={"periods": ["4月", "5月", "6月"], "unit": "件",
            "series": [{"label": "A", "values": [1, 2, 3], "focus": True, "chip": "年 27%"}, {"label": "B", "values": [1, 1, 2]}], "ref": {"value": 2, "label": "目標"}})
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            from pptx import Presentation
            names = {sh.name: sh for sl in Presentation(Path(t) / "o" / "deck.pptx").slides for sh in sl.shapes}
        self.assertEqual(names["tz:f_hours:step-1"].text_frame.text, "絞る")
        self.assertEqual(sum(1 for n in names if n.startswith("tz:f_hours:back-") and n[-1].isdigit()), 3)   # 下・横・上の戻りの線
        self.assertIn("tz:f_hours:back-head", names)
        self.assertEqual(names["tz:f_hours:back-label"].text_frame.text, "次へ")
        self.assertEqual(sum(1 for n in names if n.startswith("tz:f_trial:line-0-")), 2)   # 3 点 = 2 区間
        self.assertEqual(names["tz:f_trial:end-0"].text_frame.text, "3 A ［年 27%］")
        self.assertIn("tz:f_trial:ref", names)


class PptxConsultParts(unittest.TestCase):
    def test_matrix_and_tables(self):
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["f_hours"]["props"].update(part="matrix_2x2", data={"x": {"label": "手間"}, "y": {"label": "効果"},
            "items": [{"label": "一本化", "x": 0.2, "y": 0.8, "focus": True}], "quadrants": {"tl": "すぐやる"}})
        nodes["f_trial"]["props"].update(part="issue_cause_solution", data={"rows": [{"issue": "遅い", "cause": "担当探し", "solution": "一本化"}]})
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            from pptx import Presentation
            names = {sh.name: sh for sl in Presentation(Path(t) / "o" / "deck.pptx").slides for sh in sl.shapes}
        self.assertEqual(names["tz:f_hours:item-0"].text_frame.text, "一本化")
        self.assertIn("tz:f_hours:dot-0", names)
        self.assertEqual(sum(1 for n in names if n.startswith("tz:f_hours:axis-")), 2)
        self.assertIn("すぐやる", {sh.text_frame.text for n, sh in names.items() if n.startswith("tz:f_hours:quad-")})
        self.assertEqual(sum(1 for n in names if n.startswith("tz:f_trial:arrow-")), 2)


def etree_tostring(shape):
    from lxml import etree
    return etree.tostring(shape._element).decode()


class PostProcessSpecs(unittest.TestCase):
    """後処理でしていた書き方の正式な指定（2026-11-28 講演 1 本の学び）。HTML と PPTX の両方に同じものが出る。"""

    @classmethod
    def setUpClass(cls):
        from PIL import Image
        cls.tmp = tempfile.TemporaryDirectory()
        t = Path(cls.tmp.name)
        for name, size in (("main.png", (400, 300)), ("below.png", (400, 100)), ("inset.png", (100, 100)), ("r0.png", (400, 300)), ("r1.png", (400, 300))):
            Image.new("RGB", size, (200, 190, 180)).save(t / name)
        raw = deck_model.load_json(SAMPLE)
        g = raw["graph"]
        nodes = {n["id"]: n for n in g["nodes"]}
        nodes["s04"]["props"].update({"next_hint": "実施例は次ページ", "figure_ratio": 0.8, "body_size": "caption"})
        nodes["f_flow"]["props"].update({"image": "main.png", "below_image": "below.png", "inset": {"image": "inset.png", "corner": "br"},
                                         "reveal": ["r0.png", "r1.png"], "caption": "出典: 架空の例"})
        nodes["f_arch"]["props"]["caption"] = ""       # 注釈を消す
        nodes["t04c"]["props"]["hidden"] = True       # 部品を消す
        g["nodes"].append({"id": "f_cyc", "name": "循環", "props": {"kind": "figure", "figure_type": "ダイアグラム", "part": "cycle",
                           "data": {"steps": [{"label": "A"}, {"label": "B"}, {"label": "C"}, {"label": "D"}], "back_to": 1}}})
        g["edges"].append({"id": "c_f_cyc", "rel": "contains", "from": "s05", "to": "f_cyc"})
        (t / "deck.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
        code, cls.plan, _ = build.build(t / "deck.json", t / "o", config=None, log=quiet, pptx=True)
        assert code == 0, code
        cls.html = (t / "o" / "present.html").read_text(encoding="utf-8")
        from pptx import Presentation
        cls.prs = Presentation(str(t / "o" / "deck.pptx"))
        cls.slides = {slide_name(sl): sl for sl in cls.prs.slides}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def names(self, sid):
        return {sh.name: sh for sh in self.slides[f"tz:{sid}"].shapes}

    def test_next_hint(self):
        self.assertIn('data-part="next_hint">実施例は次ページ</p>', self.html)
        tb = self.names("s04")["tz:s04:next_hint"]
        self.assertEqual(tb.text_frame.text, "実施例は次ページ")
        self.assertGreater(tb.left, self.prs.slide_width // 2)
        self.assertGreater(tb.top, self.prs.slide_height * 0.85)

    def test_ratio_and_body_size(self):
        self.assertIn('style="--fig-ratio:0.8;--text-ratio:0.2"', self.html)
        self.assertIn('class="slide L-figure_text bs-caption"', self.html)
        n = self.names("s04")
        body = next(sh for k, sh in n.items() if "t04a" in refs(k))
        pic = n["tz:f_flow"]
        self.assertGreater(body.left, self.prs.slide_width * 0.7)   # 図 8 割・文 2 割
        size = body.text_frame.paragraphs[0].runs[0].font.size.pt
        self.assertLess(size, 16)

    def test_hidden(self):
        self.assertNotIn('data-id="t04c"', self.html)
        self.assertFalse([k for k in self.names("s04") if "t04c" in refs(k)])
        self.assertIn("t04c", [n["id"] for n in self.plan["slides"][3]["hidden"]])

    def test_caption_override_and_remove(self):
        self.assertIn('data-part="caption">出典: 架空の例</figcaption>', self.html)
        self.assertEqual(self.names("s04")["tz:f_flow:caption"].text_frame.text, "出典: 架空の例")
        self.assertNotIn("tz:f_arch:caption", self.names("s07"))
        self.assertRegex(self.html, r'data-id="f_arch">.*?</div></figure>')

    def test_below_inset_reveal(self):
        for part in ("below", "inset", "reveal-0", "reveal-1"):
            self.assertIn(f'data-id="f_flow" data-part="{part}"', self.html)
        n = self.names("s04")
        pic, below, inset = n["tz:f_flow"], n["tz:f_flow:below"], n["tz:f_flow:inset"]
        self.assertGreaterEqual(below.top, pic.top + pic.height)
        self.assertGreater(inset.left + inset.width, pic.left + pic.width // 2)
        self.assertGreater(inset.top + inset.height, pic.top + pic.height * 0.8)   # 右下の角
        r0 = n["tz:f_flow:reveal-0"]
        xml = self.slides["tz:s04"]._element.xml
        self.assertIn(f'spid="{r0.shape_id}"', xml)
        self.assertEqual(xml.count('nodeType="clickEffect"'), 2)

    def test_cycle_back_to(self):
        self.assertIn("--k:1", self.html)
        n = self.names("s05")
        head, s1 = n["tz:f_cyc:back-head"], n["tz:f_cyc:step-1"]
        self.assertAlmostEqual(head.left + head.width / 2, s1.left + s1.width / 2, delta=self.prs.slide_width * 0.005)


class DiffFinal(unittest.TestCase):
    """最終版との差（段 6 戻す）: 人が PowerPoint で直した文・改行・文の箱の幅・消した図形・ノートを図形ごとに拾い、正本へ戻すと差が 0 になる。"""

    def test_roundtrip(self):
        import pptx_diff
        from pptx import Presentation
        from pptx.util import Emu
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            shutil.copy(SAMPLE, t / "deck.json")
            build.build(t / "deck.json", t / "o", config=None, log=quiet, pptx=True)
            prs = Presentation(str(t / "o" / "deck.pptx"))
            sl = {slide_name(x): x for x in prs.slides}
            sh = {x.name: x for x in sl["tz:s04"].shapes}
            title = sh["tz:s04:title"]
            title.text_frame.paragraphs[0].runs[0].text = "作成時間の 7 割は"
            title.text_frame.paragraphs[0].add_line_break()
            title.text_frame.paragraphs[0].add_run().text = "転記と体裁調整に消えている"
            body = next(x for n, x in sh.items() if "t04a" in refs(n))
            body.text_frame.paragraphs[0].runs[-1].text = "表から数字を手で写す"
            shift = int(body.width * 0.3)
            body.left, body.width = Emu(body.left - shift), Emu(body.width + shift)
            cap = sh["tz:f_flow:caption"]
            cap._element.getparent().remove(cap._element)           # 注釈を消した
            sl["tz:s07"].notes_slide.notes_text_frame.text = ""       # ノートを外した
            sl["tz:s07"].shapes.add_textbox(0, 0, 100, 100).name = "後処理の箱"
            prs.save(str(t / "final.pptx"))

            code = pptx_diff.run(t / "deck.json", t / "final.pptx", build.build, write=False, log=quiet, config=None)
            self.assertEqual(code, 1)
            raw = deck_model.load_json(t / "deck.json")
            with tempfile.TemporaryDirectory() as g:
                build.build(t / "deck.json", Path(g) / "o", config=None, log=quiet, pptx=True)
                found = pptx_diff.compare(pptx_diff.read(Path(g) / "o" / "deck.pptx"), pptx_diff.read(t / "final.pptx"), raw)
            kinds = sorted(x["kind"] for x in found)
            self.assertIn("notes_removed", kinds)
            self.assertIn("added", kinds)
            self.assertIn("deleted", kinds)
            self.assertEqual(pptx_diff.run(t / "deck.json", t / "final.pptx", build.build, write=True, log=quiet, config=None), 0)
            raw = deck_model.load_json(t / "deck.json")
            nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
            self.assertEqual(nodes["s04"]["name"], "作成時間の 7 割は\n転記と体裁調整に消えている")
            self.assertEqual(nodes["t04a"]["name"], "表から数字を手で写す")
            self.assertLess(nodes["s04"]["props"]["figure_ratio"], 0.7)
            self.assertEqual(nodes["f_flow"]["props"].get("caption"), "")   # 注釈の図形を消した → caption ""（図は残す）
            self.assertNotIn("hidden", nodes["f_flow"]["props"])
            # 戻した正本から作り直すと、文・幅の差は消え、配る版の差（ノート）と後処理の図形だけが残る
            with tempfile.TemporaryDirectory() as g:
                build.build(t / "deck.json", Path(g) / "o", config=None, log=quiet, pptx=True)
                left = pptx_diff.compare(pptx_diff.read(Path(g) / "o" / "deck.pptx"), pptx_diff.read(t / "final.pptx"), raw)
            # （図の箱は最終版で動かしていないので、文の箱を広げたぶん図が縮んだ差が出る。これは人が見る差）
            # 題の行数で箱の高さが決まる: 最終版は題に改行を足しただけ（箱は 1 行ぶんのまま）だが、作り直すと 2 行ぶんで組むので、
            # s04 の題・本体・図の箱の位置が変わる。これは人が見る差
            left = [x for x in left if not (x["kind"] == "box" and ("f_flow" in x["shape"] or "s04" in x["shape"] or "t04a" in x["shape"]))]
            self.assertEqual(sorted({x["kind"] for x in left}), ["added", "notes_removed"], [pptx_diff.describe(x) for x in left])
            self.assertFalse([x for x in left if x["kind"] == "text"])


class Handout(unittest.TestCase):
    """配る版: 右上にページ番号（全部のスライドに 1 から）・ノートを外す。原稿入りの版は別に残る。"""

    def test_handout(self):
        from pptx import Presentation
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            code, _, written = build.build(SAMPLE, t / "o", config=None, log=quiet, pptx=True, handout=True)
            self.assertEqual(code, 0)
            self.assertIn(t / "o" / "deck_handout.pptx", written)
            full, hand = Presentation(str(t / "o" / "deck.pptx")), Presentation(str(t / "o" / "deck_handout.pptx"))
            self.assertEqual(len(full.slides), len(hand.slides))
            for i, (a, b) in enumerate(zip(full.slides, hand.slides), 1):
                page = [sh for sh in b.shapes if sh.name == "tz:page"]
                self.assertEqual([sh.text_frame.text for sh in page], [str(i)])
                self.assertGreater(page[0].left, hand.slide_width * 0.8)
                self.assertLess(page[0].top, hand.slide_height * 0.1)
                self.assertFalse([sh for sh in a.shapes if sh.name == "tz:page"])
                self.assertEqual(b.notes_slide.notes_text_frame.text if b.has_notes_slide else "", "")
            self.assertTrue(any(s.has_notes_slide and s.notes_slide.notes_text_frame.text for s in full.slides))


@NEEDS
class Places(unittest.TestCase):
    """人が動かした位置（スライドの props.place・%）が PPTX でも同じ位置になる（2026-12-12 計画シート deck_direct_edit_20261212）。"""

    def test_place_title_figure_and_one_bullet(self):
        from pptx import Presentation
        with tempfile.TemporaryDirectory() as t:
            d = Path(t) / "deck"
            shutil.copytree(SAMPLE.parent, d, ignore=shutil.ignore_patterns("interactive"))
            raw = json.loads((d / "deck.json").read_text(encoding="utf-8"))
            s04 = next(n for n in raw["graph"]["nodes"] if n["id"] == "s04")
            s04["props"]["place"] = {"s04#title": {"x": 10, "y": 5, "w": 60, "h": 12},
                                     "f_flow": {"x": 8, "y": 30, "w": 40, "h": 50},
                                     "t04b": {"x": 60, "y": 80, "w": 30, "h": 10}}
            (d / "deck.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            code, _, _ = build.build(d / "deck.json", config=None, log=quiet, pptx=True)
            self.assertEqual(code, 0)
            prs = Presentation(str(d / "interactive" / "deck.pptx"))
            W, H = prs.slide_width, prs.slide_height
            sl = next(x for x in prs.slides if any(sh.name == "tz:s04:title" for sh in x.shapes))
            names = {sh.name: sh for sh in sl.shapes}
            pct = lambda sh: tuple(round(v, 1) for v in (sh.left / W * 100, sh.top / H * 100, sh.width / W * 100, sh.height / H * 100))  # noqa: E731
            self.assertEqual(pct(names["tz:s04:title"]), (10.0, 5.0, 60.0, 12.0))
            self.assertEqual(pct(names["tz:t04b"]), (60.0, 80.0, 30.0, 10.0))           # 1 行だけ別の枠へ
            self.assertIn("グラフと表の体裁", names["tz:t04b"].text_frame.text)
            rest = next(sh for n, sh in names.items() if "t04a" in n)
            self.assertNotIn("t04b", rest.name)
            self.assertNotIn("グラフと表の体裁", rest.text_frame.text)                   # 元の枠から外れた
            fig = [sh for n, sh in names.items() if n == "tz:f_flow" or n.startswith("tz:f_flow:")]
            x0 = min(sh.left for sh in fig) / W * 100; x1 = max(sh.left + sh.width for sh in fig) / W * 100
            y0 = min(sh.top for sh in fig) / H * 100; y1 = max(sh.top + sh.height for sh in fig) / H * 100
            self.assertTrue(7.9 <= x0 and x1 <= 48.1 and 29.9 <= y0 and y1 <= 80.1, (x0, x1, y0, y1))  # 箱の中に収まる

if __name__ == "__main__":
    unittest.main(verbosity=2)


class PptxLead(unittest.TestCase):
    def test_lead_between_title_and_body(self):
        raw = deck_model.load_json(SAMPLE)
        nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        nodes["s04"]["props"]["lead"] = "手戻りは担当探しで生じる"
        nodes["s03"]["props"]["lead"] = "一本化で半分になる"
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                build.build(p, Path(t) / "o", config=None, pptx=True, log=lambda *a: None)
            from pptx import Presentation
            slides = {slide_name(sl): sl for sl in Presentation(Path(t) / "o" / "deck.pptx").slides}
        names = {sh.name: sh for sh in slides["tz:s04"].shapes}
        lead = names["tz:s04:lead"]
        self.assertEqual(lead.text_frame.text, "手戻りは担当探しで生じる")
        self.assertTrue(lead.text_frame.paragraphs[0].runs[0].font.bold)
        title = names["tz:s04:title"]
        self.assertGreater(lead.top, title.top + title.height)
        below = [sh for n, sh in names.items() if n not in ("tz:s04:lead", "tz:s04:title", "tz:s04:rule") and not n.endswith(":header") and sh.top > title.top]
        self.assertTrue(below)
        self.assertTrue(all(sh.top >= lead.top + lead.height for sh in below), [(sh.name, sh.top) for sh in below])
        self.assertEqual({sh.name for sh in slides["tz:s03"].shapes if sh.name.endswith(":lead")}, {"tz:s03:lead"})
        self.assertNotIn("tz:s05:lead", {sh.name for sh in slides["tz:s05"].shapes})
