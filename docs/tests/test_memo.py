"""手描きメモの入口（左下の ✏）の 1 行: 図ツールの場所が分かるときだけ出す。"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import page_edit  # noqa: E402


class MemoTag(unittest.TestCase):
    def test_none_without_tool(self):
        self.assertEqual(page_edit.memo_tag(None), "")
        self.assertEqual(page_edit.memo_tag(""), "")

    def test_tag_reads_memo_js_next_to_tool(self):
        t = page_edit.memo_tag("../../tools/draw/?src=x/deck.json", "page:a/deck.json", "slide", bottom=56)
        self.assertEqual(t, '<script src="../../tools/draw/memo.js" data-to="page:a/deck.json" data-bg="slide" data-bottom="56"></script>')

    def test_inject_html_adds_tag_only_with_tool(self):
        html = "<html><body><p>a</p></body></html>"
        self.assertNotIn("memo.js", page_edit.inject_html(html, "x.html"))
        out = page_edit.inject_html(html, "x.html", tool="../t/")
        self.assertIn('<script src="../t/memo.js" data-to="idea"></script>', out)
        self.assertEqual(out, page_edit.inject_html(out, "x.html", tool="../t/"))   # 何度流しても同じ


if __name__ == "__main__":
    unittest.main()
