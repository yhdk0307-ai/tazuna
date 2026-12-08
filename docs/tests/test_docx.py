"""tazuna docs の Word（論文調 .docx）出力の検査。python-docx が無ければ飛ばす。

  python3 tools/tazuna/docs/tests/test_docx.py
"""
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
        self.assertEqual(h1, ["要旨", "1　背景", "2　方法", "3　結果", "4　考察", "付録"])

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
        self.assertEqual([p.text.strip()[-3:] for p in eqs], ["(1)", "(2)"])
        self.assertIn("V2", "".join(t.text for t in eqs[0]._p.iter(f"{M}t")))   # 組んだ数式（V の上付き 2）
        self.assertIsNotNone(eqs[0]._p.find(f".//{M}sSup"))
        self.assertIsNotNone(eqs[0]._p.find(f".//{M}f"))

    def test_figures_numbered_with_caption(self):
        caps = [p.text for p in paras(self.path, "Caption")]
        self.assertEqual([c.split("　")[0] for c in caps], ["図 1", "図 2", "図 3"])

    def test_placeholder_frame_without_images(self):
        from docx import Document
        cells = [c.text for t in Document(str(self.path)).tables for r in t.rows for c in r.cells]
        self.assertEqual(sum("ここに図を入れる" in c for c in cells), 3)

    def test_report_look(self):
        """見本の書式（tech-report の HTML レポートと同じ）: 全部ゴシック・題は太字・墨 #111 と灰・章の下に墨の罫・ページ番号。"""
        from docx import Document
        from docx.oxml.ns import qn
        d = Document(str(self.path))
        for name in ("Normal", "Title", "Heading 1"):
            self.assertEqual(d.styles[name].element.rPr.find(qn("w:rFonts")).get(qn("w:eastAsia")), "游ゴシック", name)
        self.assertTrue(d.styles["Title"].font.bold)
        self.assertEqual(str(d.styles["Normal"].font.color.rgb), render_docx.INK)
        self.assertEqual(str(d.styles["Caption"].font.color.rgb), render_docx.MUTED)
        self.assertEqual(d.styles["Heading 1"].element.pPr.find(qn("w:pBdr"))[0].get(qn("w:color")), render_docx.INK)
        self.assertIn("PAGE", d.sections[0].footer._element.xml)

    def test_kicker_above_title(self):
        ps = paras(self.path)
        i = next(k for k, p in enumerate(ps) if p.style.name == "Title")
        self.assertTrue(ps[i - 1].text.startswith("REPORT"))

    def test_heading_number_is_muted(self):
        h = next(p for p in paras(self.path, "Heading 1") if p.text.startswith("1　"))
        self.assertEqual(str(h.runs[0].font.color.rgb), render_docx.MUTED)
        self.assertIsNone(h.runs[1].font.color.rgb)

    def test_abstract_is_an_unnumbered_chapter(self):
        ps = paras(self.path)
        i = next(k for k, p in enumerate(ps) if p.text == "要旨")
        self.assertEqual(ps[i].style.name, "Heading 1")
        self.assertEqual(ps[i + 1].style.name, "Normal")

    def test_math_is_shown_small_on_slides(self):
        html = (Path(self.tmp) / "out" / "present.html").read_text(encoding="utf-8")
        self.assertIn('<span class="mt"><span class="mth"><i>R</i> = <span class="mth-f"><span>1</span><span>2</span></span>', html)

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
            self.assertEqual(pics, 3)


if __name__ == "__main__":
    unittest.main()
