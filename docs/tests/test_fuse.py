"""融合の段（fuse.py）の検査。会社のテンプレートの代わりに、見本のテンプレートの書体・色・字・余白を変えた架空の型を作って使う。

  python3 tools/tazuna/docs/tests/test_fuse.py
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(DOCS))

import build  # noqa: E402
import fuse  # noqa: E402
import render_pptx  # noqa: E402

NEEDS = unittest.skipUnless(render_pptx.HAVE_PPTX, "python-pptx が無いので飛ばします")
SAMPLE = DOCS / "examples" / "sample_talk" / "deck.json"


def make_company(path, font="Meiryo", accent="E60012", title=2800, body=1400, left_in=0.4):
    """見本のテンプレートを写して、書体・強調の色・字の大きさ・左の余白を変える（架空の会社の型）。"""
    from lxml import etree
    from pptx.util import Emu
    prs = render_pptx.open_template(render_pptx.SAMPLE_TEMPLATE)
    th = fuse._theme_xml(prs)
    m = prs.slide_masters[0]
    part = m.part.part_related_by("http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme")
    A, P = fuse.A, fuse.P
    for w in ("majorFont", "minorFont"):
        f = th.find(f".//{A}fontScheme/{A}{w}")
        for el in [f.find(f"{A}latin"), f.find(f"{A}ea")] + f.findall(f"{A}font[@script='Jpan']"):
            el.set("typeface", font)
    c = th.find(f".//{A}clrScheme/{A}accent1")
    for ch in list(c):
        c.remove(ch)
    etree.SubElement(c, f"{A}srgbClr").set("val", accent)
    part._blob = etree.tostring(th, xml_declaration=True, encoding="UTF-8", standalone=True)
    m._element.find(f".//{P}txStyles/{P}titleStyle/{A}lvl1pPr/{A}defRPr").set("sz", str(title))
    m._element.find(f".//{P}txStyles/{P}bodyStyle/{A}lvl1pPr/{A}defRPr").set("sz", str(body))
    for ph in m.placeholders:
        ph.left = Emu(int(left_in * 914400))
    prs.save(path)
    return path


@NEEDS
class FuseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.tpl = make_company(self.tmp / "acme.pptx")

    def test_read(self):
        info = fuse.read(self.tpl)
        self.assertEqual(info["font_heading"], "Meiryo")
        self.assertEqual(info["size_title"], 28.0)
        self.assertEqual(info["size_body"], 14.0)
        self.assertEqual(info["color_emphasis"], "#E60012")
        self.assertEqual(info["side"], 0.4)

    def test_compare_marks_clashes_and_recommends(self):
        rows = {r["key"]: r for r in fuse.compare(self.tpl)["rows"]}
        for k in ("font_heading", "font_body", "size_title", "size_body", "color_emphasis", "side"):
            self.assertTrue(rows[k]["clash"], k)
        self.assertEqual(rows["font_body"]["recommended"], "company")      # 見た目は会社
        self.assertEqual(rows["color_emphasis"]["recommended"], "mix")     # 赤系は強調だけ作法の色
        self.assertEqual(rows["color_emphasis"]["mix"], fuse.rules_values()["color_emphasis"])
        self.assertFalse(rows["title_style"]["clash"])                     # 中身の作法は聞かない
        self.assertEqual(rows["title_style"]["recommended"], "rules")
        all_rules = {r["key"]: r for r in fuse.compare(self.tpl, "rules")["rows"]}
        self.assertEqual(all_rules["font_body"]["recommended"], "rules")

    def test_questions_only_clashes_recommended_first(self):
        qs = fuse.questions(fuse.compare(self.tpl))
        self.assertEqual(len(qs), 6)
        for q in qs:
            self.assertEqual(q["options"][0]["value"], q["recommended"])

    def test_small_body_is_mixed(self):
        tpl = make_company(self.tmp / "small.pptx", body=1200)
        rows = {r["key"]: r for r in fuse.compare(tpl)["rows"]}
        self.assertEqual(rows["size_body"]["recommended"], "mix")
        self.assertEqual(rows["size_body"]["mix"], 14)

    def test_save_summary_and_apply(self):
        p, data = fuse.save(self.tpl, {"size_title": "rules", "side": "0.6"})
        self.assertEqual(p, self.tmp / "acme.pptx.fuse.json")
        ch = data["choices"]
        self.assertEqual(ch["size_title"]["value"], fuse.rules_values()["size_title"])
        self.assertEqual(ch["side"], {"name": "左右の余白", "use": "value", "value": 0.6, "asked": True})
        self.assertEqual(ch["font_body"]["value"], "Meiryo")
        summ = fuse.summary(fuse.load(self.tpl))
        self.assertTrue(all(set(x) == {"name", "use", "asked"} for x in summ))                      # ダッシュボードへ写す分に値は入れない
        th, side = fuse.apply(None, data)
        self.assertEqual(th["fonts"]["body"], '"Meiryo"')
        self.assertEqual(th["colors"]["emphasis"], fuse.rules_values()["color_emphasis"])
        self.assertEqual(side, 0.6)
        with self.assertRaises(ValueError):
            fuse.save(self.tpl, {"nothing": "rules"})

    def test_build_applies_beside_config(self):
        from pptx import Presentation
        fuse.save(self.tpl)
        out = self.tmp / "out"
        logs = []
        code, _, _ = build.build(SAMPLE, out_dir=out, config=None, pptx=True, template=self.tpl, log=logs.append)
        self.assertEqual(code, 0)
        self.assertTrue(any("融合の設定を当てます" in m for m in logs))
        s = Presentation(out / "deck.pptx").slides[3]
        title = next(sh for sh in s.shapes if sh.name.endswith(":title"))
        run = title.text_frame.paragraphs[0].runs[0]
        self.assertEqual(run.font.size.pt, 28.0)
        self.assertEqual(run.font.name, "Meiryo")
        self.assertAlmostEqual(title.left / 914400, 0.4, places=2)
        self.assertEqual(render_pptx.SIDE, int(0.5 * render_pptx.IN))      # 余白はビルドの後に戻す

    def test_no_config_tells_but_keeps_output(self):
        from pptx import Presentation
        out = self.tmp / "plain"
        logs = []
        build.build(SAMPLE, out_dir=out, config=None, pptx=True, template=self.tpl, log=logs.append)
        self.assertTrue(any("融合の設定がありません" in m for m in logs))   # 初めて会社のテンプレートで作ると自動で知らせる
        self.assertFalse(any("融合の設定を当てます" in m for m in logs))     # 決めるまでは見た目を変えない
        s = Presentation(out / "deck.pptx").slides[3]
        title = next(sh for sh in s.shapes if sh.name.endswith(":title"))
        self.assertEqual(title.text_frame.paragraphs[0].runs[0].font.size.pt, 20.0)

    def test_check_states(self):
        self.assertEqual(fuse.check(self.tpl)[0], "none")
        p, _ = fuse.save(self.tpl)
        self.assertEqual(fuse.check(self.tpl), ("ok", []))
        data = json.loads(p.read_text(encoding="utf-8"))
        data["rules_at_save"]["size_body"] = 16          # 道具の更新で作法の本文の字が 16 → 15 に変わった、とする
        p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        state, lines = fuse.check(self.tpl)
        self.assertEqual(state, "stale")
        self.assertIn("本文の字: 16 → 15", "\n".join(lines))
        self.assertEqual(fuse.main(["check", str(self.tpl)]), 1)


if __name__ == "__main__":
    unittest.main()
