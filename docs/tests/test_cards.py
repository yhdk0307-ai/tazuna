"""元のカード（props.cards・card_refs.py）の検査（標準ライブラリだけ）。

  python3 tools/tazuna/docs/tests/test_cards.py
"""
import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(DOCS))

import build  # noqa: E402
import card_refs  # noqa: E402
import deck_model  # noqa: E402

SAMPLE = DOCS / "examples" / "sample_talk" / "deck.json"
INDEX = {"hash": {}, "cards": [
    {"id": "part-01", "sec": "findings", "title": "入力の形が決まった 2 本は自動で作れる", "state": "checked", "hash": "aaaaaaaaaaaa"},
    {"id": "part-02", "sec": "findings", "title": "手直しは 1 本 10 分で済む", "state": "old", "hash": "bbbbbbbbbbbb"},
    {"id": "part-03", "sec": "results", "title": "まだ確かめていない話", "state": "memo", "hash": "cccccccccccc"}]}


def node_of(raw, nid):
    return next(n for n in raw["graph"]["nodes"] if n["id"] == nid)


class Cards(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.case = Path(self.tmp.name) / "case"           # <案件>/cards.json・index.html と <案件>/deck/（ビュー）
        (self.case / "src").mkdir(parents=True)
        (self.case / "cards.json").write_text(json.dumps(INDEX), encoding="utf-8")
        other = Path(self.tmp.name) / "boats"                # 他の案件
        other.mkdir()
        (other / "cards.json").write_text(json.dumps({"cards": [{"id": "hull-02", "title": "船体の話", "state": "checked", "hash": "dddddddddddd"}]}), encoding="utf-8")
        self.raw = json.loads(SAMPLE.read_text(encoding="utf-8"))
        self.deck = self.case / "src" / "deck.json"
        self.out = self.case / "deck"
        self.log = []

    def tearDown(self):
        self.tmp.cleanup()

    def run_build(self, **kw):
        self.deck.write_text(json.dumps(self.raw, ensure_ascii=False), encoding="utf-8")
        self.log = []
        code, plan, _ = build.build(self.deck, self.out, config=None, log=self.log.append, **kw)
        self.assertEqual(code, 0, self.log)
        self.raw = json.loads(self.deck.read_text(encoding="utf-8"))
        return plan

    def codes(self, plan):
        return sorted(w["code"] for w in plan["warnings"] if w["code"].startswith("W_CARD"))

    def test_parse(self):
        self.assertEqual(card_refs.parse("part-07"), ("", "part-07"))
        self.assertEqual(card_refs.parse("#part-07"), ("", "part-07"))
        self.assertEqual(card_refs.parse("boats#hull-02"), ("boats", "hull-02"))
        for bad in ("Part 7", "a/b#x", "", 3, "x#"):
            self.assertIsNone(card_refs.parse(bad), bad)

    def test_validate(self):
        node_of(self.raw, "s03")["props"]["cards"] = "part-01"
        errors, _ = deck_model.validate(self.raw, deck_model.load_type(self.raw["project"]["tazuna"]["doc_type"]))
        self.assertTrue(any("props.cards" in e for e in errors), errors)

    def test_no_refs_no_change(self):
        """元のカードを持たない資料は、今までと同じ HTML（見本のコミット済みの出力と同じ）。"""
        plan = self.run_build()
        self.assertNotIn("cards", plan)
        self.assertNotIn("cd-from", (self.out / "review.html").read_text(encoding="utf-8"))

    def test_links_and_marks(self):
        node_of(self.raw, "s03")["props"]["cards"] = ["part-01", "boats#hull-02"]
        node_of(self.raw, "s04")["props"]["cards"] = ["part-02", "part-03", "part-99"]
        plan = self.run_build()
        self.assertEqual(self.codes(plan), ["W_CARD_MEMO", "W_CARD_MISSING", "W_CARD_OLD"] + ["W_CARD_UNSEEN"] * 4)
        html = (self.out / "review.html").read_text(encoding="utf-8")
        self.assertIn('href="../index.html#c-part-01"', html)
        self.assertIn('href="../../boats/index.html#c-hull-02"', html)
        self.assertIn("入力の形が決まった 2 本は自動で作れる", html)
        self.assertIn('<b class="cd-st">古い</b>', html)
        self.assertIn('<b class="cd-chg">見つからない</b>', html)
        for v in ("present.html", "list.html"):   # 発表・一覧は変えない
            self.assertNotIn("cd-from", (self.out / v).read_text(encoding="utf-8"))
        # 写し終えた印 → カードが変わると「元が変わった」
        plan = self.run_build(mark_cards=[])
        self.assertEqual(node_of(self.raw, "s03")["props"]["cards_seen"], {"part-01": "aaaaaaaaaaaa", "boats#hull-02": "dddddddddddd"})
        self.assertNotIn("W_CARD_UNSEEN", self.codes(plan))
        idx = copy.deepcopy(INDEX)
        idx["cards"][0]["hash"] = "eeeeeeeeeeee"
        (self.case / "cards.json").write_text(json.dumps(idx), encoding="utf-8")
        plan = self.run_build()
        self.assertIn("W_CARD_CHANGED", self.codes(plan))
        w = next(w for w in plan["warnings"] if w["code"] == "W_CARD_CHANGED")
        self.assertEqual((w["id"], w["slide"], w["level"]), ("s03", "s03", "要対応"))
        self.assertIn('<b class="cd-chg">元が変わった</b>', (self.out / "review.html").read_text(encoding="utf-8"))
        # 直して印を付け直すと消える（箱を選んで付ける）
        plan = self.run_build(mark_cards=["s03"])
        self.assertNotIn("W_CARD_CHANGED", self.codes(plan))

    def test_source_missing_and_config(self):
        node_of(self.raw, "s03")["props"]["cards"] = ["part-01"]
        (self.case / "cards.json").rename(self.case / "moved.json")
        plan = self.run_build()
        self.assertEqual(self.codes(plan), ["W_CARD_SOURCE"])
        rep = self.case / "report"
        rep.mkdir()
        (self.case / "moved.json").rename(rep / "cards.json")
        self.raw["project"]["tazuna"]["card_sources"] = {"": "../report/"}
        plan = self.run_build()
        self.assertEqual(self.codes(plan), ["W_CARD_UNSEEN"])
        self.assertIn('href="../report/index.html#c-part-01"', (self.out / "review.html").read_text(encoding="utf-8"))

    def test_tree_box(self):
        ev = next(n for n in self.raw["graph"]["nodes"] if n["props"]["kind"] == "evidence")
        ev["props"]["cards"] = ["part-01"]
        self.run_build()
        html = (self.out / "review.html").read_text(encoding="utf-8")
        tree = html[html.index('class="tree"'):html.index('<h2 class="sec">スライド')]
        self.assertIn("#c-part-01", tree)


if __name__ == "__main__":
    unittest.main()
