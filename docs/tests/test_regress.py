"""回帰チェック（regress.py）の比べ方の検査。撮影（Playwright）と git worktree は使わない（比べる関数だけ）。

  python3 tools/tazuna/docs/tests/test_regress.py
"""
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(DOCS))

import regress  # noqa: E402
import render_pptx  # noqa: E402

PPTX = DOCS / "examples" / "sample_talk" / "interactive" / "deck.pptx"
try:
    import PIL  # noqa: F401
    HAVE_PIL = True
except ImportError:
    HAVE_PIL = False


class ImageDiff(unittest.TestCase):
    @unittest.skipUnless(HAVE_PIL, "Pillow が無いので飛ばします")
    def test_same_is_zero_and_one_pixel_counts(self):
        """同じ画像は差 0。1 画素だけ違っても差として数え、差の画像を書く（小さな差も人が見る）。"""
        from PIL import Image
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            a = Image.new("RGB", (40, 20), "white")
            a.save(t / "a.png")
            a.save(t / "b.png")
            self.assertEqual(regress.image_diff(t / "a.png", t / "b.png", t / "d.png"), 0)
            self.assertFalse((t / "d.png").exists())
            a.putpixel((3, 4), (250, 250, 250))
            a.save(t / "c.png")
            r = regress.image_diff(t / "a.png", t / "c.png", t / "d.png")
            self.assertAlmostEqual(r, 1 / 800)
            self.assertTrue((t / "d.png").exists())


@unittest.skipUnless(render_pptx.HAVE_PPTX and PPTX.exists(), "python-pptx か見本の PPTX が無いので飛ばします")
class PptxDiff(unittest.TestCase):
    def test_same_file_has_no_diff(self):
        self.assertEqual(regress.pptx_diff(PPTX, PPTX), [])

    def test_moved_and_recolored_shape_is_reported(self):
        """図形の位置・文字・塗りの変化を、枚目と図形の名前つきで拾う。"""
        from pptx import Presentation
        from pptx.util import Emu
        with tempfile.TemporaryDirectory() as t:
            b = Path(t) / "b.pptx"
            shutil.copy(PPTX, b)
            prs = Presentation(b)
            sh = next(s for s in prs.slides[1].shapes if s.has_text_frame and s.text_frame.text)
            sh.left = Emu(sh.left + 12700)
            prs.save(b)
            diff = regress.pptx_diff(PPTX, b)
            self.assertEqual([(d[0], d[1], d[2]) for d in diff], [(2, sh.name, "pos")])


class DocxDiff(unittest.TestCase):
    def test_paragraph_changes_are_listed(self):
        """Word は段落の並び（書式の名前・文字・式・図）で比べ、変わった段落を番号つきで拾う。"""
        try:
            from docx import Document
        except ImportError:
            self.skipTest("python-docx が無いので飛ばします")
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            for name, words in (("a", ["題", "本文"]), ("b", ["題", "本文を直した", "足した"])):
                d = Document()
                d.add_heading(words[0], 1)
                for w in words[1:]:
                    d.add_paragraph(w)
                d.save(str(t / f"{name}.docx"))
            self.assertEqual(regress.docx_diff(t / "a.docx", t / "a.docx"), [])
            self.assertEqual([x[:2] for x in regress.docx_diff(t / "a.docx", t / "b.docx")], [(2, "変わった"), (3, "増えた")])


class Layout(unittest.TestCase):
    """check_layout.mjs（描いた結果の検査）。node と Playwright が無ければ飛ばす。"""

    def test_sample_reports_empty_but_no_overflow(self):
        import json
        import subprocess
        present = DOCS / "examples" / "sample_talk" / "interactive" / "present.html"
        if not shutil.which("node"):
            self.skipTest("node が無いので飛ばします")
        r = subprocess.run(["node", str(DOCS / "check_layout.mjs"), str(present), "--json"], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode == 2:
            self.skipTest("Playwright が無いので飛ばします")
        w = json.loads(r.stdout)
        codes = {x["code"] for x in w}
        self.assertNotIn("W_OVERFLOW", codes)
        self.assertNotIn("W_OVERLAP", codes)
        self.assertIn("W_EMPTY", codes)   # 見本の 14 枚目（まとめ）は本体が短い


if __name__ == "__main__":
    unittest.main(verbosity=2)
