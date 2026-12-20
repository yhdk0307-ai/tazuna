"""tazuna docs の Word（論文調 .docx）出力の検査。python-docx が無ければ飛ばす。

  python3 tools/tazuna/docs/tests/test_docx.py
"""
import json
import shutil
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(DOCS))

import build  # noqa: E402
import render_docx  # noqa: E402  python-docx が無くても読める

try:
    import docx  # noqa: F401
    HAVE_DOCX = True
except ImportError:
    HAVE_DOCX = False

SAMPLE = DOCS / "examples" / "sample_paper" / "deck.json"
NEEDS = unittest.skipUnless(HAVE_DOCX, "python-docx が無いので Word の検査は飛ばします")
M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
A_BLIP = "{http://schemas.openxmlformats.org/drawingml/2006/main}blip"


def quiet(_):
    pass


def make_plan(tmp):
    code, plan, _ = build.build(SAMPLE, Path(tmp) / "out", config=None, log=quiet)
    assert code in (0, 1), code
    return plan


def paras(path, style=None):
    from docx import Document
    ps = Document(str(path)).paragraphs
    return [p for p in ps if style is None or p.style.name == style]


class Sentence(unittest.TestCase):
    def test_period_added_after_closing_bracket(self):
        """「）」「」」で終わっても、内側に句点が無ければ「。」を足す（次の文と続かない）。"""
        self.assertEqual(render_docx.sentence("札を出す（統括 → 統括）"), "札を出す（統括 → 統括）。")
        self.assertEqual(render_docx.sentence("「速い」"), "「速い」。")
        self.assertEqual(render_docx.sentence("試した（12 点。）"), "試した（12 点。）")
        self.assertEqual(render_docx.sentence("終わる。"), "終わる。")
        self.assertEqual(render_docx.sentence(""), "")


@NEEDS
class PaperDocx(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.plan = make_plan(cls.tmp)
        cls.path = render_docx.build_docx(cls.plan, Path(cls.tmp) / "deck.docx", images={})

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_chapters_in_paper_order(self):
        h1 = [p.text for p in paras(self.path, "Heading 1")]
        self.assertEqual(h1, ["要旨", "1　背景", "2　方法", "3　結果", "4　考察", "参考文献", "付録"])

    def test_title_is_deck_name(self):
        self.assertEqual(paras(self.path, "Title")[0].text, self.plan["deck"]["name"])

    def test_slide_becomes_subheading_and_one_paragraph(self):
        ps = paras(self.path)
        i = next(k for k, p in enumerate(ps) if p.style.name == "Heading 2" and p.text.startswith("1.1　"))
        body = ps[i + 1]
        self.assertTrue(body.runs[0].bold, "結論 1 行（lead）は太字で段落の頭")
        self.assertTrue(body.runs[0].text.endswith("。"))
        self.assertGreater(len(body.runs), 1, "本文・ノートの文が続く")

    def test_equations_are_numbered_omml(self):
        eqs = [p for p in paras(self.path) if p._p.find(f".//{M}oMath") is not None]
        self.assertEqual([p.text.strip()[-3:] for p in eqs], ["(1)", "(2)", "(3)"])
        self.assertIn("Pac", "".join(t.text for t in eqs[0]._p.iter(f"{M}t")))   # 組んだ数式（P の下付き ac）
        self.assertIsNotNone(eqs[0]._p.find(f".//{M}sSup"))
        self.assertIsNotNone(eqs[0]._p.find(f".//{M}f"))

    def test_figures_numbered_with_caption(self):
        caps = [p.text.split("：")[0] for p in paras(self.path, "Caption")]
        self.assertEqual([c for c in caps if c.startswith("図")], ["図 1", "図 2"])
        self.assertEqual([c for c in caps if c.startswith("表")], ["表 1", "表 2", "表 3", "表 4", "表 5"])   # 表は図と別に数え、表題は表の上

    def test_text_table_is_a_three_line_word_table(self):
        """文字だけの表の部品は Word の表（三線表）: 上下は太い罫・縦の罫なし・見出しの下に細い罫。"""
        from docx import Document
        from docx.oxml.ns import qn
        d = Document(str(self.path))
        t = next(t for t in d.tables if "ここに図" not in t.cell(0, 0).text)
        b = t._tbl.tblPr.find(qn("w:tblBorders"))
        self.assertEqual(b.find(qn("w:top")).get(qn("w:sz")), "12")
        self.assertEqual(b.find(qn("w:insideV")).get(qn("w:val")), "nil")
        self.assertIn("w:tcBorders", t.cell(0, 0)._tc.xml)

    def test_placeholder_frame_without_images(self):
        from docx import Document
        cells = [c.text for t in Document(str(self.path)).tables for r in t.rows for c in r.cells]
        self.assertEqual(sum("ここに図を入れる" in c for c in cells), 2)

    def test_report_look(self):
        """見本の書式（技術報告の形）: 本文は明朝・題と見出しはゴシックの太字・墨・見出しに罫なし・題は中央・ページ番号。"""
        from docx import Document
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.oxml.ns import qn
        d = Document(str(self.path))
        east = lambda n: d.styles[n].element.rPr.find(qn("w:rFonts")).get(qn("w:eastAsia"))
        self.assertEqual(east("Normal"), "游明朝")
        self.assertEqual(east("Title"), "游ゴシック")
        self.assertEqual(east("Heading 1"), "游ゴシック")
        self.assertTrue(d.styles["Title"].font.bold)
        self.assertEqual(d.styles["Title"].paragraph_format.alignment, WD_ALIGN_PARAGRAPH.CENTER)
        self.assertEqual(str(d.styles["Caption"].font.color.rgb), render_docx.INK)
        self.assertIsNone(d.styles["Heading 1"].element.pPr.find(qn("w:pBdr")))
        self.assertIn("PAGE", d.sections[0].footer._element.xml)

    def test_gothic_font_setting(self):
        """docx_font: gothic なら本文もゴシック。"""
        from docx import Document
        from docx.oxml.ns import qn
        path = render_docx.build_docx(self.plan, Path(self.tmp) / "gothic.docx", images={}, font="gothic")
        rf = Document(str(path)).styles["Normal"].element.rPr.find(qn("w:rFonts"))
        self.assertEqual(rf.get(qn("w:eastAsia")), "游ゴシック")

    def test_date_line_centered_under_title(self):
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        ps = paras(self.path)
        i = next(k for k, p in enumerate(ps) if p.style.name == "Title")
        self.assertFalse(any(p.text.startswith("REPORT") for p in ps))
        date = next(p for p in ps[i + 1:i + 5] if p.text.startswith("2026"))
        self.assertEqual(date.alignment, WD_ALIGN_PARAGRAPH.CENTER)

    def test_heading_number_in_ink(self):
        h = next(p for p in paras(self.path, "Heading 1") if p.text.startswith("1　"))
        self.assertIsNone(h.runs[0].font.color.rgb)

    def test_abstract_is_an_unnumbered_chapter(self):
        ps = paras(self.path)
        i = next(k for k, p in enumerate(ps) if p.text == "要旨")
        self.assertEqual(ps[i].style.name, "Heading 1")
        self.assertEqual(ps[i + 1].style.name, "Normal")

    def test_math_is_shown_small_on_slides(self):
        html = (Path(self.tmp) / "out" / "present.html").read_text(encoding="utf-8")
        self.assertIn('<span class="mt"><span class="mth"><i>P</i><sub>ac</sub> = (<span class="mth-f">', html)

    def test_body_only_drops_notes(self):
        short = render_docx.build_docx(self.plan, Path(self.tmp) / "body.docx", images={}, para="body")
        n_notes = sum(len(p.text) for p in paras(self.path, "Normal"))
        n_body = sum(len(p.text) for p in paras(short, "Normal"))
        self.assertLess(n_body, n_notes)


@NEEDS
class DocxTemplate(unittest.TestCase):
    def test_dotx_styles_are_kept(self):
        from docx import Document
        from docx.shared import Pt
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            d = Document()
            d.styles["Normal"].font.size = Pt(12)
            d.add_paragraph("消える本文")
            d.save(str(t / "c.docx"))
            dotx = t / "c.dotx"   # .docx → .dotx（種類の宣言だけ変える）
            with zipfile.ZipFile(t / "c.docx") as src, zipfile.ZipFile(dotx, "w") as z:
                for it in src.infolist():
                    data = src.read(it.filename)
                    if it.filename == "[Content_Types].xml":
                        data = data.replace(b"document.main+xml", b"template.main+xml")
                    z.writestr(it, data)
            plan = make_plan(t)
            out = render_docx.build_docx(plan, t / "deck.docx", images={}, template=dotx)
            doc = Document(str(out))
            self.assertEqual(doc.styles["Normal"].font.size, Pt(12))
            self.assertNotIn("消える本文", [p.text for p in doc.paragraphs])

    def test_template_setting_and_env(self):
        with tempfile.TemporaryDirectory() as t:
            cfg = Path(t) / "tazuna.config.json"
            cfg.write_text('{"docx_template": "co.dotx"}', encoding="utf-8")
            self.assertEqual(build.docx_template(cfg, env={})[0], (Path(t) / "co.dotx").resolve())
            self.assertEqual(build.docx_template(cfg, env={build.DOCX_TEMPLATE_ENV: "/x/e.dotx"}), (Path("/x/e.dotx"), "環境変数"))
            self.assertEqual(build.docx_template(None, env={}), (None, "見本"))


@NEEDS
@unittest.skipUnless(shutil.which("node"), "node が無いので部品の図の撮影は飛ばします")
class DocxBuild(unittest.TestCase):
    def test_build_docx_with_shots(self):
        with tempfile.TemporaryDirectory() as t:
            out = Path(t) / "out"
            code, _, _ = build.build(SAMPLE, out, config=None, log=quiet, docx=True)
            self.assertIn(code, (0, 1))
            path = out / "deck.docx"
            self.assertTrue(path.is_file())
            self.assertFalse(list(out.glob("*.png")), "撮った図は interactive/ に残さない")
            from docx import Document
            pics = sum(1 for _ in Document(str(path)).element.body.iter(A_BLIP))
            if pics == 0:
                self.skipTest("playwright か Chromium が無いので図は枠だけ")
            self.assertEqual(pics, 2)   # 表は Word の表で入れるので画像は 2 枚



TECH = DOCS / "examples" / "sample_tech_paper" / "deck.json"


@NEEDS
class TechPaperDocx(unittest.TestCase):
    """章の型「技術報告」（14 章）: 番号は はじめに から 1・参考文献は番号なしで 1 件 1 段落・欠けた章は W_SECTION_MISSING。"""
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        code, cls.plan, _ = build.build(TECH, Path(cls.tmp) / "out", config=None, log=quiet)
        assert code in (0, 1), code
        cls.path = render_docx.build_docx(cls.plan, Path(cls.tmp) / "deck.docx", images={})

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_numbering_and_references(self):
        hs = [p.text for p in paras(self.path, "Heading 1")]
        self.assertEqual(hs[0], "要旨")
        self.assertEqual(hs[1], "1　はじめに・背景")
        self.assertIn("11　前回との違い", hs)
        self.assertIn("参考文献", hs)
        ps = paras(self.path)
        i = next(k for k, p in enumerate(ps) if p.text == "参考文献")
        self.assertTrue(ps[i + 1].text.startswith("[1]"))
        self.assertTrue(ps[i + 2].text.startswith("[2]"))

    def test_missing_required_chapter_warns(self):
        raw = json.loads(TECH.read_text(encoding="utf-8"))
        drop = {n["id"] for n in raw["graph"]["nodes"] if (n.get("props") or {}).get("section") == "弱み"}
        while True:   # 章の下（スライド・文・図）もまとめて消す
            more = {e["to"] for e in raw["graph"]["edges"] if e["rel"] == "contains" and e["from"] in drop} - drop
            if not more:
                break
            drop |= more
        raw["graph"]["nodes"] = [n for n in raw["graph"]["nodes"] if n["id"] not in drop]
        raw["graph"]["edges"] = [e for e in raw["graph"]["edges"] if e["to"] not in drop and e["from"] not in drop]
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            _, plan, _ = build.build(p, Path(t) / "out", config=None, log=quiet)
        self.assertIn("W_SECTION_MISSING", [w["code"] for w in plan["warnings"]])



class PaperView(unittest.TestCase):
    """論文ビュー（paper.html）: 論文・技術報告の章立てだけに作り、タブに「論文」・直接編集の部品・Word と同じ番号。"""
    def test_paper_view_built_for_tech_paper(self):
        with tempfile.TemporaryDirectory() as t:
            out = Path(t) / "out"
            code, _, _ = build.build(TECH, out, config=None, log=quiet)
            self.assertIn(code, (0, 1))
            h = (out / "paper.html").read_text(encoding="utf-8")
            self.assertIn('href="paper.html" aria-current="page" title="論文"><i class="tz-ic" data-ic="paper"></i><span class="tz-t">論文', h)
            self.assertIn('id="tz-edit"', h)
            self.assertIn("1　", h.replace('<span class="no">1</span>', "1　"))
            self.assertIn("表 1：", h)
            self.assertIn("図 1：", h)
            self.assertIn('<span class="n">(1)</span>', h)
            self.assertIn('href="paper.html" title="論文"><i class="tz-ic" data-ic="paper"></i><span class="tz-t">論文', (out / "review.html").read_text(encoding="utf-8"))

    def test_no_paper_view_for_talk(self):
        with tempfile.TemporaryDirectory() as t:
            out = Path(t) / "out"
            build.build(DOCS / "examples" / "sample_talk" / "deck.json", out, config=None, log=quiet)
            self.assertFalse((out / "paper.html").exists())
            self.assertNotIn("paper.html", (out / "review.html").read_text(encoding="utf-8"))



class CaseSet(unittest.TestCase):
    """案件のセット（set.json）: 選んだ部品はリンク・選ばなかった部品は薄いタブ（依頼文つき）・いまの部品は出さない。"""
    def test_tabs_from_set(self):
        import case_set
        with tempfile.TemporaryDirectory() as t:
            root = Path(t)
            (root / "paper").mkdir()
            shutil.copy(TECH, root / "paper" / "deck.json")
            (root / "set.json").write_text(json.dumps({"title": "見本", "chosen": ["paper", "report"],
                "parts": {"paper": {"view": "paper/interactive/paper.html"}, "report": {"view": "report/index.html"}}}, ensure_ascii=False), encoding="utf-8")
            out = root / "paper" / "interactive"
            build.build(root / "paper" / "deck.json", out, config=None, log=quiet)
            h = (out / "paper.html").read_text(encoding="utf-8")
            self.assertIn('<a href="../../report/index.html">常駐レポート</a>', h)
            self.assertIn('class="off"', h)          # 発表資料は選んでいない
            self.assertIn("発表資料を作って", h)
            self.assertNotIn('<a href="../../paper/interactive/paper.html">', h)   # いまの部品は出さない
            self.assertEqual(case_set.problems({"chosen": ["x"]}), ["chosen は ['slides', 'paper', 'report'] から 1 つ以上です"])


if __name__ == "__main__":
    unittest.main()
