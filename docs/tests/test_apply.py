"""段 4（見ながら直す）の検査: 発表・確認ビューの直接編集と build.py --apply。標準ライブラリだけ
（ブラウザでの通し検査は page_edit_smoke.mjs。Node と Playwright があるときだけ流す）。

  python3 tools/tazuna/docs/tests/test_apply.py
"""
import io
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from html.parser import HTMLParser
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(DOCS))

import apply_feedback  # noqa: E402
import build  # noqa: E402

SAMPLE_DIR = DOCS / "examples" / "sample_talk"
SMOKE = Path(__file__).resolve().parent / "page_edit_smoke.mjs"


def quiet(_):
    pass


class Tags(HTMLParser):
    """要素ごとに (tag, attrs, 祖先の class の並び) を集める。"""

    def __init__(self):
        super().__init__()
        self.items, self._stack = [], []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        self.items.append((tag, a, [x for x in self._stack]))
        if tag not in ("br", "meta", "img", "input", "link"):
            self._stack.append((tag, a.get("class", "")))

    def handle_endtag(self, tag):
        while self._stack:
            if self._stack.pop()[0] == tag:
                break


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        shutil.copytree(SAMPLE_DIR, self.tmp / "sample_talk", ignore=shutil.ignore_patterns("interactive"))
        self.deck = self.tmp / "sample_talk" / "deck.json"

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def raw(self):
        return json.loads(self.deck.read_text(encoding="utf-8"))

    def node(self, nid, raw=None):
        return next(n for n in (raw or self.raw())["graph"]["nodes"] if n["id"] == nid)

    def run_apply(self, fb):
        log = []
        text = fb if isinstance(fb, str) else json.dumps(fb, ensure_ascii=False)
        code, res = build.apply(self.deck, text, log=log.append, config=None)
        return code, res, log


class TestEditHtml(Base):
    """発表・確認ビューに直接編集が入っていて、指せる要素がすべて data-id を持つ。"""

    def setUp(self):
        super().setUp()
        code, self.plan, _ = build.build(self.deck, config=None, log=quiet)
        self.assertEqual(code, 0)
        self.out = self.deck.parent / "interactive"

    def test_review_has_editor(self):
        s = (self.out / "review.html").read_text(encoding="utf-8")
        self.assertIn('id="tz-edit"', s)
        self.assertIn("tazuna-edit:", s)            # 端末に残す鍵
        for word in ("💬 付箋", "AI に送る", "メモ（自分用）", "反映済み", "コピーできませんでした"):
            self.assertIn(word, s)
        self.assertNotIn("\u8d64\u30da\u30f3", s)
        data = json.loads(re.search(r'<script type="application/json" id="tz-edit">(.*?)</script>', s, re.S).group(1))
        self.assertFalse(data["present"])
        self.assertEqual(data["frame"], "section.slide")
        self.assertTrue(data["page"].endswith("sample_talk/deck.json"))
        self.assertEqual(data["src"]["t04a#name"], self.node("t04a")["name"])
        self.assertEqual(data["src"]["s04#title"], self.node("s04")["name"])
        self.assertEqual(data["src"]["s04#notes"], self.node("s04")["props"]["notes"])
        self.assertNotIn("s04#name", data["src"])   # スライドの文言は title で指す
        self.assertTrue(re.fullmatch(r"[0-9a-f]{12}", data["rev"]))

    def test_present_has_editor_and_edges_and_list_has_none(self):
        s = (self.out / "present.html").read_text(encoding="utf-8")
        data = json.loads(re.search(r'id="tz-edit">(.*?)</script>', s, re.S).group(1))
        self.assertTrue(data["present"])
        self.assertIn('class="tz-edge l"', s)
        self.assertIn('class="tz-edge r"', s)
        self.assertNotIn("\u8d64\u30da\u30f3", s)
        self.assertNotIn("tz-edit", (self.out / "list.html").read_text(encoding="utf-8"))

    def test_same_deck_same_html(self):
        """同じ正本からは同じ HTML（時刻を埋め込まない）。"""
        a = (self.out / "present.html").read_text(encoding="utf-8")
        build.build(self.deck, config=None, log=quiet)
        self.assertEqual(a, (self.out / "present.html").read_text(encoding="utf-8"))

    def test_every_reviewable_element_has_data_id(self):
        p = Tags()
        p.feed((self.out / "review.html").read_text(encoding="utf-8"))
        in_slide = lambda anc: any(t == "section" and "slide" in c.split() for t, c in anc)  # noqa: E731
        missing, found = [], set()
        for tag, a, anc in p.items:
            cls = a.get("class", "").split()
            reviewable = ((tag == "section" and "slide" in cls)
                          or (in_slide(anc) and (tag in ("li", "h2", "h3", "figure") or "s-sec" in cls or "who" in cls))
                          or (tag == "p" and anc and anc[-1][1] == "notes")
                          or (tag == "article" and "rv" in cls))
            if reviewable:
                if "data-id" not in a:
                    missing.append((tag, a))
                else:
                    found.add(a["data-id"])
        self.assertEqual(missing, [])
        # 本編のスライド・文・図・章がすべて指せる
        for nid in ("s01", "s04", "t04a", "t04d", "f_flow", "ch_background", "deck"):
            self.assertIn(nid, found)

    def test_non_text_parts_are_marked(self):
        s = (self.out / "review.html").read_text(encoding="utf-8")
        # 警告・提案・表紙の発表者は「書き換え」の対象にしない（part で分ける）
        self.assertIn('data-part="warning"', s)
        self.assertIn('data-part="proposal"', s)
        self.assertIn('data-part="who"', s)


class TestApply(Base):
    def test_edit_applied_verbatim_and_rebuilt(self):
        before = self.node("t04a")["name"]
        after = "3 つの表から  数字を、手で写す！"  # 空白・記号もそのまま
        code, res, log = self.run_apply({"deck": "x/deck.json", "items": [
            {"id": "t04a", "part": "name", "kind": "edit", "before": before, "after": after},
            {"id": "s04", "part": "title", "kind": "edit", "before": self.node("s04")["name"], "after": "新しいタイトル"},
            {"id": "s04", "part": "notes", "kind": "edit", "before": self.node("s04")["props"]["notes"], "after": "ノート\n2 行目"},
        ]})
        self.assertEqual(code, 0, log)
        raw = self.raw()
        self.assertEqual(self.node("t04a", raw)["name"], after)
        self.assertEqual(self.node("s04", raw)["name"], "新しいタイトル")
        self.assertEqual(self.node("s04", raw)["props"]["notes"], "ノート\n2 行目")
        self.assertEqual(len(res["applied"]), 3)
        html = (self.deck.parent / "interactive" / "review.html").read_text(encoding="utf-8")
        self.assertIn("新しいタイトル", html)                 # 作り直してある

    def test_column_heading_edit_three_columns(self):
        """3 列の列見出し（column-2）も書き換えられる。列全体（col-N）は指摘だけ。"""
        before = self.node("s12")["props"]["columns"][2]
        code, res, log = self.run_apply({"items": [
            {"id": "s12", "part": "column-2", "kind": "edit", "before": before, "after": "確認を記録する"},
            {"id": "s12", "part": "col-1", "kind": "comment", "before": "", "comment": "分担の列をもう少し具体的に"}]})
        self.assertEqual(code, 0, log)
        self.assertEqual(self.node("s12")["props"]["columns"], ["対象を絞る", "分担を決める", "確認を記録する"])
        self.assertEqual(len(res["comments"]), 1)

    def test_only_targets_change(self):
        orig = self.raw()
        before = self.node("t04a", orig)["name"]
        code, _, log = self.run_apply({"items": [{"id": "t04a", "part": "name", "kind": "edit", "before": before, "after": "X"}]})
        self.assertEqual(code, 0, log)
        new = self.raw()
        for a, b in zip(orig["graph"]["nodes"], new["graph"]["nodes"]):
            if a["id"] != "t04a":
                self.assertEqual(a, b)
        self.assertEqual(orig["graph"]["edges"], new["graph"]["edges"])

    def test_mismatch_refused_and_nothing_written(self):
        text = self.deck.read_text(encoding="utf-8")
        code, _, log = self.run_apply({"items": [
            {"id": "t04a", "part": "name", "kind": "edit", "before": self.node("t04a")["name"], "after": "OK のはず"},
            {"id": "t04b", "part": "name", "kind": "edit", "before": "古い文", "after": "新"},
            {"id": "nope", "part": "name", "kind": "edit", "before": "", "after": "新"},
            {"id": "s04", "part": "name", "kind": "edit", "before": "", "after": "新"},
        ]})
        self.assertEqual(code, 4)
        self.assertEqual(self.deck.read_text(encoding="utf-8"), text)   # 1 件も入れない
        joined = "\n".join(log)
        self.assertIn("[t04b/name]", joined)
        self.assertIn("before が今の正本と違います", joined)
        self.assertIn("[nope]", joined)
        self.assertIn("[s04/name]", joined)                             # スライドは title で指す
        self.assertNotIn("[t04a", joined)

    def test_comments_untouched_and_listed(self):
        text = self.deck.read_text(encoding="utf-8")
        code, res, log = self.run_apply({"items": [
            {"id": "s05", "part": "slide", "kind": "comment", "before": "…", "comment": "グラフが無いと伝わらない", "where": "5 枚目"}]})
        self.assertEqual(code, 0, log)
        self.assertEqual(self.deck.read_text(encoding="utf-8"), text)   # 指摘だけなら正本はそのまま
        self.assertEqual(len(res["comments"]), 1)
        self.assertTrue(any("グラフが無いと伝わらない" in m and "正本には入れていません" in m for m in log))

    def test_accepts_copied_request_text(self):
        before = self.node("t04c")["name"]
        req = ("# 資料への指摘\n\n正本: `deck.json`\n\n```json\n"
               + json.dumps({"deck": "deck.json", "items": [{"id": "t04c", "part": "name", "kind": "edit", "before": before, "after": "所見だけは人が書く"}]}, ensure_ascii=False)
               + "\n```\n")
        code, _, log = self.run_apply(req)
        self.assertEqual(code, 0, log)
        self.assertEqual(self.node("t04c")["name"], "所見だけは人が書く")

    def test_cli_stdin(self):
        before = self.node("t04a")["name"]
        fb = json.dumps({"items": [{"id": "t04a", "part": "name", "kind": "edit", "before": before, "after": "CLI"}]}, ensure_ascii=False)
        err = io.StringIO()
        old = sys.stdin
        sys.stdin = io.StringIO(fb)
        try:
            with redirect_stderr(err):
                code = build.main([str(self.deck), "--apply", "-", "--no-config"])
        finally:
            sys.stdin = old
        self.assertEqual(code, 0, err.getvalue())
        self.assertEqual(self.node("t04a")["name"], "CLI")

    def test_engine_diff_simple_subset(self):
        raw = self.raw()
        lt = next(d for d in raw["diagrams"] if d["meta"]["id"] == "logic_tree")
        e4 = next(n for n in lt["nodes"] if n["id"] == "e4")
        changes = [
            {"op": "label", "view": "logic_tree", "id": "e4", "before": self.node("e4", raw)["name"], "after": "定型文の 8 割は数字の差し替え"},
            {"op": "move", "view": "logic_tree", "id": "e4", "before": [100, 200], "after": [120, 200]},   # 自動配置の箱（正本に x/y 無し）を動かす
            {"op": "reject", "id": "e7", "name": "…"},
            {"op": "add", "target": "box", "view": "logic_tree", "id": "n12", "kind": "rect", "name": "新しい根拠", "parent": "p3"},
        ]
        code, res, log = self.run_apply({"source": "deck.json", "changes": changes})
        self.assertEqual(code, 0, log)
        new = self.raw()
        self.assertEqual(self.node("e4", new)["name"], "定型文の 8 割は数字の差し替え")
        lt2 = next(d for d in new["diagrams"] if d["meta"]["id"] == "logic_tree")
        self.assertNotIn("x", e4)                                                              # 構成ツリーは自動配置
        self.assertEqual(next(n for n in lt2["nodes"] if n["id"] == "e4")["x"], 120)          # 人が動かした位置は --sync-views でも残る
        self.assertFalse(any(n["id"] == "e7" for n in new["graph"]["nodes"]))
        self.assertFalse(any("e7" in (e["from"], e["to"]) for e in new["graph"]["edges"]))
        self.assertEqual([m["id"] for m in res["manual"]], ["n12"])                            # 足す箱は AI が手で
        self.assertTrue(any("手で入れるもの" in m and "n12" in m for m in log))

    def test_engine_diff_mismatch_refused(self):
        text = self.deck.read_text(encoding="utf-8")
        code, _, log = self.run_apply({"changes": [{"op": "label", "view": "logic_tree", "id": "e4", "before": "違う", "after": "新"}]})
        self.assertEqual(code, 4)
        self.assertEqual(self.deck.read_text(encoding="utf-8"), text)
        self.assertTrue(any("[e4]" in m for m in log))

    def test_parse_errors(self):
        with self.assertRaises(apply_feedback.ApplyError):
            apply_feedback.parse_feedback("ただの文")
        with self.assertRaises(apply_feedback.ApplyError):
            apply_feedback.parse_feedback('{"x": 1}')


@unittest.skipUnless(shutil.which("node"), "node が無い")
class TestEditBrowser(Base):
    """PC とスマホで: その場で直す・動かす・付箋 → AI に送る文に期待どおりの JSON。その JSON を --apply に通す。"""

    def test_smoke_then_apply(self):
        code, _, _ = build.build(self.deck, config=None, log=quiet)
        self.assertEqual(code, 0)
        out = self.deck.parent / "interactive"
        r = subprocess.run(["node", str(SMOKE), str(out / "review.html"), str(out / "present.html")],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
        if r.returncode == 3:
            self.skipTest("Playwright が無い: " + r.stderr.strip())
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        payload = json.loads(next(l for l in r.stdout.splitlines() if l.startswith("PAYLOAD "))[len("PAYLOAD "):])
        code, res, log = self.run_apply(payload)
        self.assertEqual(code, 0, log)
        self.assertEqual(self.node("t04a")["name"], "3 つの表から数字を手で写している")
        self.assertEqual(len(res["comments"]), 2)                       # 付箋 2 件（メモは送らない）
        self.assertIn("f_flow", self.node("s04")["props"]["place"])     # 動かした位置
        html_s = (self.deck.parent / "interactive" / "present.html").read_text(encoding="utf-8")
        self.assertIn('class="fig has-img tz-placed" data-id="f_flow"', html_s)
        self.assertIn("tz-spacer", html_s)                               # 元の場所に見えない写し


class TestHumanAndRegen(Base):
    """人が直した文の印（props.human）と、作り直しの依頼（kind: regen）。2026-12-04 計画シート deck_edit_20261204"""

    def test_edit_marks_human_and_ai_overwrite_warns(self):
        import deck_model
        before = self.node("t04a")["name"]
        code, res, log = self.run_apply({"items": [{"id": "t04a", "part": "name", "kind": "edit", "before": before, "after": "人が直した文"}]})
        self.assertEqual(code, 0, log)
        raw = self.raw()
        self.assertEqual(self.node("t04a", raw)["props"]["human"]["name"], deck_model.text_hash("人が直した文"))
        typedef = deck_model.load_type((raw.get("project") or {}).get("tazuna", {}).get("doc_type"))
        ws = lambda r: [w for w in deck_model.plan(r, typedef)["warnings"] if w["code"] == "W_HUMAN_CHANGED"]
        self.assertEqual(ws(raw), [], "直したままなら警告なし")
        self.node("t04a", raw)["name"] = "AI が書き換えた"
        self.assertEqual([w["id"] for w in ws(raw)], ["t04a"], "AI が書き換えたら警告")

    def test_regen_listed_not_written(self):
        text = self.deck.read_text(encoding="utf-8")
        code, res, log = self.run_apply({"items": [{"id": "s05", "part": "title", "kind": "regen", "before": "…", "instruction": "もっと短く", "where": "5 枚目"}]})
        self.assertEqual(code, 0, log)
        self.assertEqual(self.deck.read_text(encoding="utf-8"), text, "作り直しの依頼だけなら正本はそのまま")
        self.assertEqual(len(res["comments"]), 1)
        self.assertTrue(any("作り直しの依頼" in m and "もっと短く" in m for m in log))

    def test_regen_without_instruction_or_unknown_id_refused(self):
        code, _, log = self.run_apply({"items": [{"id": "s05", "part": "title", "kind": "regen", "before": "…"}]})
        self.assertEqual(code, 4)
        code, _, log = self.run_apply({"items": [{"id": "nope", "part": "title", "kind": "regen", "instruction": "x"}]})
        self.assertEqual(code, 4)



if __name__ == "__main__":
    unittest.main(verbosity=1)


class TestInjectHtml(unittest.TestCase):
    """手書きの HTML（技術レポート）への差し込み（2026-12-12）"""

    def test_inject_once_and_config(self):
        import page_edit
        src = "<html><head><title>T</title></head><body><p>a</p></body></html>"
        once = page_edit.inject_html(src, "docs/r/index.html", "T")
        twice = page_edit.inject_html(once, "docs/r/index.html", "T")
        self.assertEqual(once, twice)
        self.assertEqual(once.count('id="tz-edit">{'), 1)
        self.assertIn('"auto"', once)
        self.assertIn('"kind": "page-edit"', once)
        self.assertTrue(once.rstrip().endswith("</body></html>"))
        self.assertNotIn("</script>{", once)
