"""tazuna docs のビルダーの検査（標準ライブラリだけ）。

  python3 tools/tazuna/docs/tests/test_build.py
"""
import copy
import json
import re
import sys
import tempfile
import unittest
from html.parser import HTMLParser
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(DOCS))

import build  # noqa: E402
import deck_model  # noqa: E402
import deck_views
import render_html  # noqa: E402

SAMPLE = DOCS / "examples" / "sample_talk" / "deck.json"
SCHEMA = DOCS / "schema" / "deck.schema.json"
VIEWS = ("present.html", "review.html", "list.html")
ALL_VIEWS = VIEWS + ("read.html", "script.html")   # 読み上げ・原稿（スライドの部品を全部は出さない）


class DataIds(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids, self.appendix_ids = set(), set()
        self._stack = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        in_apx = bool(self._stack and self._stack[-1]) or "data-appendix" in a
        if tag not in ("br", "meta", "img", "input", "link"):
            self._stack.append(in_apx)
        if "data-id" in a:
            self.ids.add(a["data-id"])
            if in_apx:
                self.appendix_ids.add(a["data-id"])

    def handle_endtag(self, tag):
        if tag not in ("br", "meta", "img", "input", "link") and self._stack:
            self._stack.pop()


def parse(path):
    p = DataIds()
    p.feed(Path(path).read_text(encoding="utf-8"))
    return p


def quiet(_):
    pass


class BuildSample(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = Path(cls.tmp.name) / "a"
        cls.code, cls.plan, cls.files = build.build(SAMPLE, cls.out, config=None, log=quiet)
        cls.raw = deck_model.load_json(SAMPLE)
        cls.typedef = deck_model.load_type("tech_talk")
        cls.nodes = {n["id"]: n for n in cls.raw["graph"]["nodes"]}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def kind_ids(self, *kinds, proposals=False):
        return {i for i, n in self.nodes.items() if deck_model.kind_of(n) in kinds and (proposals or not deck_model.is_proposal(n))}

    def test_three_files(self):
        self.assertEqual(self.code, 0)
        self.assertEqual(sorted(p.name for p in self.out.iterdir()), sorted(ALL_VIEWS + ("figures",)))

    def test_self_contained(self):
        for v in ALL_VIEWS:
            s = (self.out / v).read_text(encoding="utf-8")
            self.assertNotRegex(s, r'<(script|link)[^>]+(src|href)=["\']https?:', v)
            self.assertNotIn("@import", s, v)

    def test_data_id_coverage_review(self):
        ids = parse(self.out / "review.html").ids
        missing = self.kind_ids("slide", "text", "figure") - ids
        self.assertFalse(missing, f"review.html に data-id が無い: {sorted(missing)}")

    def test_data_id_coverage_present(self):
        """発表ビュー: ノート（中の役割）以外の文・図・スライドがすべて出る。"""
        ids = parse(self.out / "present.html").ids
        notes = {t["id"] for s in self.plan["slides"] for t in s["notes"]}
        missing = self.kind_ids("slide", "text", "figure") - notes - ids
        self.assertFalse(missing, f"present.html に data-id が無い: {sorted(missing)}")
        self.assertFalse(notes & ids, "ノートの文がスライドに出ている")

    def test_data_id_coverage_list(self):
        ids = parse(self.out / "list.html").ids
        self.assertFalse(self.kind_ids("slide", "chapter") - ids)

    def test_proposals_not_rendered_as_slides(self):
        props_ids = {i for i, n in self.nodes.items() if deck_model.is_proposal(n)}
        self.assertTrue(props_ids, "見本に提案ノードが無い")
        for v in ("present.html", "list.html"):
            self.assertFalse(props_ids & parse(self.out / v).ids, f"{v} に提案が出ている")
        self.assertTrue(props_ids <= parse(self.out / "review.html").ids, "確認ビューに提案の一覧が無い")

    def test_low_roles_go_to_appendix(self):
        lows = {r["id"] for r in self.typedef["roles"] if r["level"] == "low"}
        low_texts = {i for i in self.kind_ids("text") if self.nodes[i]["props"]["role"] in lows}
        low_figs = {i for i in self.kind_ids("figure") if self.nodes[i]["props"].get("role") in lows}
        self.assertTrue(low_texts and low_figs, "見本に低い役割の文・図が無い")
        p = parse(self.out / "present.html")
        self.assertTrue((low_texts | low_figs) <= p.appendix_ids, "低い役割が予備スライドに無い")
        main = {i for s in self.plan["slides"] for i in [x["id"] for x in s["body"] + s["figures"]]}
        self.assertFalse((low_texts | low_figs) & main, "低い役割が本編に出ている")
        # 予備スライドは本編の後ろ
        html = (self.out / "present.html").read_text(encoding="utf-8")
        last_main = max(html.index(f'data-no="{s["no"]}"') for s in self.plan["slides"])
        self.assertGreater(html.index("data-appendix="), last_main)

    def test_mid_roles_go_to_notes(self):
        mids = {r["id"] for r in self.typedef["roles"] if r["level"] == "mid"}
        mid_texts = {i for i in self.kind_ids("text") if self.nodes[i]["props"]["role"] in mids}
        self.assertTrue(mid_texts)
        self.assertEqual(mid_texts, {t["id"] for s in self.plan["slides"] for t in s["notes"]})

    def test_expected_warnings(self):
        codes = {(w["code"], w["id"]) for w in self.plan["warnings"]}
        self.assertIn(("W_TITLE_LONG", "s10"), codes)
        self.assertIn(("W_NO_FROM", "s06"), codes)
        # 警告は確認ビューにだけ
        for v in VIEWS:
            s = (self.out / v).read_text(encoding="utf-8")
            self.assertEqual("W_TITLE_LONG" in s, v == "review.html", v)

    def test_every_layout_and_role_used(self):
        layouts = {self.nodes[i]["props"]["layout"] for i in self.kind_ids("slide")}
        self.assertEqual(layouts, {l["id"] for l in self.typedef["layouts"]})
        roles = {self.nodes[i]["props"]["role"] for i in self.kind_ids("text")}
        self.assertEqual(roles, {r["id"] for r in self.typedef["roles"]})

    def test_stable_output(self):
        out2 = Path(self.tmp.name) / "b"
        build.build(SAMPLE, out2, config=None, log=quiet)
        for v in VIEWS:
            self.assertEqual((self.out / v).read_bytes(), (out2 / v).read_bytes(), v)

    def test_committed_output_is_current(self):
        """コミットしてある見本の出力が、いまのビルダーの出力と同じ（直し忘れ検知）。"""
        committed = SAMPLE.parent / "interactive"
        for v in ALL_VIEWS:
            self.assertEqual((committed / v).read_bytes(), (self.out / v).read_bytes(),
                             f"{v} が古い: python3 build.py {SAMPLE.name} で作り直す")


class Validate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw = deck_model.load_json(SAMPLE)
        cls.typedef = deck_model.load_type("tech_talk")

    def test_sample_is_valid(self):
        errors, _ = deck_model.validate(self.raw, self.typedef)
        self.assertEqual(errors, [])

    def test_sample_matches_schema_key_rules(self):
        """deck.schema.json の要点（必須キー・enum・id の形）を標準ライブラリで突き合わせる。"""
        schema = deck_model.load_json(SCHEMA)
        defs = schema["$defs"]
        id_re = re.compile(defs["id"]["pattern"])
        self.assertTrue(set(schema["required"]) <= set(self.raw))
        self.assertTrue(set(defs["tazuna"]["required"]) <= set(self.raw["project"]["tazuna"]))
        kinds = set(defs["kind"]["enum"])
        rels = set(defs["edge"]["properties"]["rel"]["enum"])
        layouts = set(defs["layout"]["enum"])
        roles = set(defs["role"]["enum"])
        ftypes = set(defs["figure_type"]["enum"])
        # スキーマの enum と型の表が食い違っていない
        self.assertEqual(layouts, {l["id"] for l in self.typedef["layouts"]})
        self.assertEqual(roles, {r["id"] for r in self.typedef["roles"]})
        self.assertEqual(ftypes, set(self.typedef["figure_types"]))
        self.assertEqual(kinds, set(deck_model.KINDS))
        for n in self.raw["graph"]["nodes"]:
            self.assertRegex(n["id"], id_re)
            p = n["props"]
            self.assertIn(p["kind"], kinds)
            if p["kind"] == "slide":
                self.assertIn(p["layout"], layouts)
            if p["kind"] == "text":
                self.assertIn(p["role"], roles)
            if p["kind"] == "figure":
                self.assertIn(p["figure_type"], ftypes)
        for e in self.raw["graph"]["edges"]:
            self.assertRegex(e["id"], id_re)
            self.assertIn(e["rel"], rels)

    def test_broken_decks_are_rejected(self):
        cases = {
            "dup id": lambda d: d["graph"]["nodes"].append(copy.deepcopy(d["graph"]["nodes"][1])),
            "colon id": lambda d: d["graph"]["nodes"][1].update(id="a:b"),
            "bad layout": lambda d: next(n for n in d["graph"]["nodes"] if n["props"]["kind"] == "slide")["props"].update(layout="x"),
            "bad role": lambda d: next(n for n in d["graph"]["nodes"] if n["props"]["kind"] == "text")["props"].update(role="x"),
            "dangling edge": lambda d: d["graph"]["edges"].append({"id": "zz", "rel": "contains", "from": "deck", "to": "nope"}),
            "bad contains": lambda d: d["graph"]["edges"].append({"id": "zz", "rel": "contains", "from": "claim", "to": "s01"}),
            "bad traces": lambda d: d["graph"]["edges"].append({"id": "zz", "rel": "traces", "from": "s01", "to": "e1"}),
            "no tazuna": lambda d: d["project"].pop("tazuna"),
        }
        for name, mutate in cases.items():
            d = copy.deepcopy(self.raw)
            mutate(d)
            errors, _ = deck_model.validate(d, self.typedef)
            self.assertTrue(errors, f"{name} が通ってしまった")

    def test_warnings_never_fail(self):
        d = copy.deepcopy(self.raw)
        chap = next(n for n in d["graph"]["nodes"] if n["id"] == "ch_discussion")
        d["graph"]["edges"] = [e for e in d["graph"]["edges"] if not (e["rel"] == "contains" and e["from"] == chap["id"])]
        s = next(n for n in d["graph"]["nodes"] if n["id"] == "s03")
        s["name"] = ""
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
            code, plan, files = build.build(p, Path(t) / "o", config=None, log=quiet)
        self.assertEqual(code, 0)
        codes = {w["code"] for w in plan["warnings"]}
        self.assertTrue({"W_EMPTY_CHAPTER", "W_TITLE_MISSING", "W_UNUSED_EVIDENCE"} <= codes, codes)

    def test_sync_views_keeps_hand_positions(self):
        d = copy.deepcopy(self.raw)
        lt = next(v for v in d["diagrams"] if v["meta"]["id"] == "logic_tree")
        node = lt["nodes"][-1]
        node["x"], node["y"] = 1234, 5678
        deck_views.sync_views(d, self.typedef)
        lt = next(v for v in d["diagrams"] if v["meta"]["id"] == "logic_tree")
        self.assertEqual((lt["nodes"][-1]["x"], lt["nodes"][-1]["y"]), (1234, 5678))
        # 図の箱は graph を指すだけ（文言を持たない）。graph を指さない箱（列見出し・図の未定）だけが label を持つ
        for v in d["diagrams"]:
            for n in v["nodes"]:
                if "entityId" in n:
                    self.assertNotIn("label", n)
                else:
                    self.assertIn("label", n)

    def test_storyboard_is_16_9_mini_slides(self):
        d = copy.deepcopy(self.raw)
        deck_views.sync_views(d, self.typedef)
        sb = next(v for v in d["diagrams"] if v["meta"]["id"] == "storyboard")
        nodes = {n["id"]: n for n in sb["nodes"]}
        self.assertTrue(sb["groups"])
        for g in sb["groups"]:
            self.assertEqual(g["w"] * 9, g["h"] * 16)          # 1 枚 = 16:9
            sid = g["id"][3:]
            self.assertIn(f"sb_{sid}_t", g["members"])           # 上の帯 = アクションタイトル
            self.assertEqual(nodes[f"sb_{sid}_t"]["entityId"], sid)
            for m in g["members"]:                               # 中身は枠の中に収まる
                n = nodes[m]
                self.assertTrue(g["x"] <= n["x"] and n["x"] + n["w"] <= g["x"] + g["w"], m)
                self.assertTrue(g["y"] <= n["y"] and n["y"] + n["h"] <= g["y"] + g["h"], m)
            self.assertLessEqual(nodes[f"sb_{sid}_t"]["style"]["fontSize"], deck_views.FS["cover"])   # 縮小図の文字（本物の比率の 1.25 倍）

    def test_storyboard_icon_is_pictogram(self):
        d = copy.deepcopy(self.raw)
        fig = next(n for n in d["graph"]["nodes"] if n["props"].get("kind") == "figure")
        fig["props"]["icon"] = "wall"
        deck_views.sync_views(d, self.typedef)
        sb = next(v for v in d["diagrams"] if v["meta"]["id"] == "storyboard")
        box = next(n for n in sb["nodes"] if n.get("entityId") == fig["id"])
        self.assertEqual((box["type"], box["icon"]), ("pictogram", "wall"))   # 簡単なイラスト＝大きなアイコン

    def test_html_follows_storyboard_layout(self):
        """発表・確認・一覧の HTML も、ストーリーボードと同じ構成（列の頭の図・図の格子と →）で描く。
        図ツールのアイコン（icon）は下書きなのでスライドには描かず、sketch の図はスライドに出さない。"""
        d = copy.deepcopy(self.raw)
        g = d["graph"]
        col = next(n for n in g["nodes"] if n["props"].get("kind") == "slide" and n["props"].get("layout") == "columns3")
        g["nodes"].append({"id": "cf1", "name": "見つける", "props": {"kind": "figure", "figure_type": "イラスト", "icon": "search", "column": 0}})
        g["nodes"].append({"id": "sk1", "name": "下書き", "props": {"kind": "figure", "figure_type": "イラスト", "icon": "wall", "sketch": True, "column": 1}})
        for f in ("cf1", "sk1"):
            g["edges"].append({"id": f"c_{f}", "rel": "contains", "from": col["id"], "to": f})
        ft = next(n for n in g["nodes"] if n["props"].get("kind") == "slide" and n["props"].get("layout") == "figure_text")
        ft["props"]["figure_grid"] = 2
        for i in (1, 2):
            g["nodes"].append({"id": f"gi{i}", "name": f"段{i}", "props": {"kind": "figure", "figure_type": "写真"}})
            g["edges"].append({"id": f"c_gi{i}", "rel": "contains", "from": ft["id"], "to": f"gi{i}"})
        pl = deck_model.plan(d, self.typedef)
        by = {s["node"]["id"]: s for s in pl["slides"]}
        h1 = render_html.slide_html(by[col["id"]], pl, len(pl["slides"]))
        self.assertIn('class="c-fig"><figure class="fig ph" data-id="cf1">', h1)   # 列の頭に図の枠
        self.assertNotIn("<svg", h1)                                                # アイコンは描かない
        self.assertNotIn('data-id="sk1"', h1)                                       # 下書きは出さない
        h2 = render_html.slide_html(by[ft["id"]], pl, len(pl["slides"]))
        self.assertIn('class="fgrid" style="--g:2"', h2)
        self.assertIn("arw", h2)                                                    # 隣どうしを →
        deck_views.sync_views(d, self.typedef)                                      # ストーリーボードには下書きも描く
        sb = next(v for v in d["diagrams"] if v["meta"]["id"] == "storyboard")
        self.assertTrue(any(n.get("entityId") == "sk1" and n["type"] == "pictogram" for n in sb["nodes"]))

    def test_tool_link_in_nav(self):
        """--tool-link を渡したときだけ、各ビューに「図ツール」のリンク（新しいタブ）。"""
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            build.build(SAMPLE, t / "a", config=None, log=quiet, tool_link="../tool/?src=deck.json")
            self.assertIn('<a href="../tool/?src=deck.json" target="_blank" rel="noopener" title="図ツール"><i class="tz-ic" data-ic="tool"></i><span class="tz-t">図ツール</span></a>', (t / "a" / "review.html").read_text(encoding="utf-8"))
            build.build(SAMPLE, t / "b", config=None, log=quiet)
            self.assertNotIn(">図ツール</span></a>", (t / "b" / "present.html").read_text(encoding="utf-8"))

    def test_figure_sources(self):
        """段3 以降は図ごとに素材（source）を決める: 未定は W_NO_SOURCE・確認ビューに素材リスト・知らない値は誤り。"""
        d = copy.deepcopy(self.raw)
        fig = next(n for n in d["graph"]["nodes"] if n["props"].get("kind") == "figure")
        fig["props"].pop("source", None)
        pl = deck_model.plan(d, self.typedef)
        self.assertIn(fig["id"], {w["id"] for w in pl["warnings"] if w["code"] == "W_NO_SOURCE"})
        html = render_html.build_review(pl, render_html.DEFAULT_THEME)
        self.assertIn("図の素材リスト", html)
        self.assertRegex(html, rf'<tr data-fig="{fig["id"]}">.*?<td class="todo">未定</td>')
        fig["props"]["source"] = "magic"
        errs, _ = deck_model.validate(d, self.typedef)
        self.assertTrue(any("props.source" in e for e in errs), errs)

    def test_sample_views_are_current(self):
        d = copy.deepcopy(self.raw)
        deck_views.sync_views(d, self.typedef)
        self.assertEqual(d["diagrams"], self.raw["diagrams"], "見本の図が古い: --sync-views で作り直す")


class LookMatchesPptx(unittest.TestCase):
    """HTML の見た目を PPTX にそろえる: 文字の大きさ 4 段・❶❷❸ は黒・フッターなし・図 7 割。"""

    @classmethod
    def setUpClass(cls):
        cls.html = (SAMPLE.parent / "interactive" / "present.html").read_text(encoding="utf-8")

    def test_type_scale_vars(self):
        for k, pt in {"cover": 35, "heading": 24, "title": 20, "body": 15, "caption": 12, "numeral": 36}.items():
            self.assertIn(f"--fs-{k}:{pt * 100 / 960:.4f}cqw", self.html)
        rules = re.findall(r"([^{}]*\.(?:s-|pts|fig|agenda|col|c-|cc|who|role)[^{]*)\{([^}]*font-size:([^;}]+)[^}]*)\}", self.html)
        sizes = {sz for _, _, sz in rules}
        self.assertTrue(sizes <= {f"var(--fs-{k})" for k in ("cover", "heading", "title", "body", "caption", "numeral")}, sizes)
        # 4 段の外の例外はちょうど 2 つ: cover は表紙の題だけ・numeral は列の数字 01 02 03 だけ
        self.assertEqual([sel.strip() for sel, _, sz in rules if sz == "var(--fs-cover)"], [".L-cover .s-title"])
        self.assertEqual([sel.strip() for sel, _, sz in rules if sz == "var(--fs-numeral)"], [".c-num"])

    def test_header_label_and_two_line_title(self):
        """章の名前はアクションタイトルと同じ大きさで中央・タイトルは帯の下でその行数ぶんの高さ（罫線なし・v1.66.0）。"""
        self.assertIn(".s-sec{flex:none;height:calc(var(--fs-heading) * 1.5 + 1.925cqw);display:flex;align-items:center;justify-content:center;", self.html)
        self.assertIn("font-size:var(--fs-title);line-height:1.2;color:var(--ink);text-align:center}", self.html)
        # タイトルの箱 = 行数ぶんだけ（高さ固定なし・内側の余白なし・罫線なし）。本体まで .75cqw
        self.assertIn(".s-title{flex:none;display:flex;align-items:center;padding:0;font-family:var(--font-head);", self.html)
        self.assertIn("line-height:1.2;margin-bottom:1.7cqw}", self.html)
        self.assertNotIn("border-bottom:1px solid var(--line);margin-bottom:.75cqw", self.html)

    def test_agenda_heading_is_mokuji(self):
        """章扉・目次のスライドは章の名前ではなく「目次」を見出しに出す（型の layouts[].header）。"""
        m = re.search(r'<section class="slide L-section" data-id="s02"[^>]*><div class="in"><p class="s-sec"([^>]*)>([^<]*)</p>', self.html)
        self.assertTrue(m)
        self.assertEqual(m.group(2), "目次")
        self.assertIn('data-part="header"', m.group(1))

    def test_placeholder_box_balanced(self):
        """画像の無い図の枠: 種類は上・❶❷❸ は残りの高さの中段に横へ等間隔。"""
        self.assertIn(".fig:not(.has-img) .fig-box{justify-content:flex-start", self.html)
        self.assertIn(".fig:not(.has-img) .fig-marks{flex:1;align-self:stretch;align-items:center;justify-content:space-around", self.html)

    def test_no_footer_and_ink_marks(self):
        self.assertNotIn('class="s-foot"', self.html)
        self.assertIn("padding:0 3.75cqw 1.5cqw", self.html)  # 余白は左右 0.5in・下 0.2in（章の名前は上の帯＝いちばん上から）
        self.assertIn(".mk-g{flex:none;color:var(--ink)", self.html)
        self.assertIn("--fig-ratio:0.7", self.html)
        self.assertIn(".slide.fr-text{--fig-ratio:0.6", self.html)   # 文字の多い部品の図は 6 割
        self.assertIn("Yu Gothic UI", self.html)


class FigureImages(unittest.TestCase):
    """HTML の図: 画像があれば同じ画像を出す（PPTX と同じ探し方）・interactive/figures/ へ写す。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = Path(cls.tmp.name) / "interactive"
        build.build(SAMPLE, cls.out, config=None, log=quiet)
        cls.html = {v: (cls.out / v).read_text(encoding="utf-8") for v in VIEWS}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_image_in_all_views_relative(self):
        for v, s in self.html.items():
            self.assertIn('src="figures/f_flow.png"', s, v)
            self.assertNotIn("/figures/f_flow.png", s.replace('"figures/f_flow.png"', ""), v)
            self.assertNotIn('src="/', s, v)

    def test_figure_element_keeps_data_id_and_caption(self):
        s = self.html["present.html"]
        m = re.search(r'<figure class="fig has-img" data-id="f_flow">(.*?)</figure>', s, re.S)
        self.assertTrue(m)
        self.assertIn("<figcaption>", m.group(1))
        self.assertIn("fig-img", m.group(1))

    def test_copied_file_same_bytes(self):
        dst = self.out / "figures" / "f_flow.png"
        self.assertTrue(dst.is_file())
        self.assertEqual(dst.read_bytes(), (SAMPLE.parent / "figures" / "f_flow.png").read_bytes())

    def test_placeholder_without_image(self):
        s = self.html["present.html"]
        figs = re.findall(r'<figure class="fig( has-img| ph)" data-id="([^"]+)">', s)
        self.assertTrue(any(h == " ph" for h, _ in figs) or len(figs) == 1)
        # 画像の無い図は従来の枠（fig-kind）のまま
        with tempfile.TemporaryDirectory() as d:
            raw = deck_model.load_json(SAMPLE)
            for n in raw["graph"]["nodes"]:
                if n["id"] == "f_flow":
                    n["props"].pop("diagram", None)
                    n["props"].pop("image", None)
            dd = Path(d)
            (dd / "deck.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            build.build(dd / "deck.json", dd / "o", config=None, log=quiet)
            s2 = (dd / "o" / "present.html").read_text(encoding="utf-8")
            self.assertNotIn("fig-img\"", s2.split("</style>")[-1])
            self.assertIn('class="fig-kind"', s2)
            self.assertFalse((dd / "o" / "figures").exists())

    def test_props_image_lookup(self):
        with tempfile.TemporaryDirectory() as d:
            dd = Path(d)
            (dd / "pics").mkdir()
            (dd / "pics" / "x.png").write_bytes((SAMPLE.parent / "figures" / "f_flow.png").read_bytes())
            f = {"id": "fx", "props": {"kind": "figure", "image": "pics/x.png"}}
            self.assertEqual(deck_model.figure_image(f, dd), dd / "pics" / "x.png")
            self.assertIsNone(deck_model.figure_image({"id": "fy", "props": {"image": "nope.png"}}, dd))
            self.assertIsNone(deck_model.figure_image(f, None))

    def test_byte_stable(self):
        with tempfile.TemporaryDirectory() as d:
            o2 = Path(d) / "interactive"
            build.build(SAMPLE, o2, config=None, log=quiet)
            for v in VIEWS:
                self.assertEqual((o2 / v).read_bytes(), (self.out / v).read_bytes(), v)
            self.assertEqual((o2 / "figures" / "f_flow.png").read_bytes(), (self.out / "figures" / "f_flow.png").read_bytes())


def build_variant(mutate):
    """見本を写して mutate(raw) で変え、作った (plan, {view: html})。"""
    with tempfile.TemporaryDirectory() as t:
        raw = deck_model.load_json(SAMPLE)
        mutate(raw)
        p = Path(t) / "deck.json"
        p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
        code, plan, _ = build.build(p, Path(t) / "o", config=None, log=quiet)
        assert code == 0
        return plan, {v: (Path(t) / "o" / v).read_text(encoding="utf-8") for v in VIEWS}


def node_of(raw, nid):
    return next(n for n in raw["graph"]["nodes"] if n["id"] == nid)


class ThreeColumns(unittest.TestCase):
    """⑧ 3 列（columns3）: 列見出し props.columns ＋ 文の props.column（0〜2）。column の無い文は列の下のまとめ。"""

    @classmethod
    def setUpClass(cls):
        cls.raw = deck_model.load_json(SAMPLE)
        cls.typedef = deck_model.load_type("tech_talk")
        cls.plan = deck_model.plan(cls.raw, cls.typedef)
        cls.s = next(x for x in cls.plan["slides"] if x["layout"]["id"] == "columns3")
        cls.html = {v: (SAMPLE.parent / "interactive" / v).read_text(encoding="utf-8") for v in VIEWS}

    def section(self, html, sid):
        m = re.search(rf'<section class="slide L-columns3" data-id="{sid}"[^>]*>(.*?)</section>', html, re.S)
        self.assertTrue(m, sid)
        return m.group(1)

    def test_type_entry(self):
        lay = next(l for l in self.typedef["layouts"] if l["id"] == "columns3")
        self.assertEqual((lay["label"], lay["columns"], lay["limit_scope"], lay["callout"]), ("3 列", 3, "column", True))
        self.assertEqual(lay["limits"], {"column_heading_chars": 15, "body_items": 3, "body_item_chars": 30,
                                         "callout_items": 1, "callout_chars": 40})

    def test_placement(self):
        s = self.s
        self.assertEqual(len(s["columns"]), 3)
        for c, col in enumerate(s["columns"]):
            self.assertTrue(col)
            self.assertTrue(all(deck_model.props(t)["column"] == c for t in col))
        self.assertEqual([t["id"] for t in s["callout"]], ["t12g"])
        self.assertNotIn("column", deck_model.props(s["callout"][0]))
        self.assertEqual([t["id"] for t in s["notes"]], ["t12h"])  # 注釈はノート（列には出ない）
        # 比較（2 列）は column の無い文を左の列に入れる（従来どおり・まとめは無い）
        cmp_ = next(x for x in self.plan["slides"] if x["layout"]["id"] == "compare")
        self.assertEqual(cmp_["callout"], [])
        self.assertEqual(sum(len(c) for c in cmp_["columns"]), len(cmp_["body"]))

    def test_data_id_on_every_column_heading_and_line(self):
        sid = self.s["node"]["id"]
        for v in ("present.html", "review.html", "list.html"):
            sec = self.section(self.html[v], sid)
            for c in range(3):
                self.assertIn(f'<div class="cc" data-id="{sid}" data-part="col-{c}">', sec, v)
                self.assertRegex(sec, rf'<h3 data-id="{sid}" data-part="column-{c}">', v)
            for t in self.s["body"]:
                self.assertIn(f'data-id="{t["id"]}"', sec, f"{v} {t['id']}")
            self.assertIn(f'<p class="c-call" data-id="t12g"><span>', sec, v)
            self.assertNotIn('data-id="t12h"', sec, v)

    def test_numbers_style(self):
        """既定（numbers）: 見出しの上に 01 02 03・見出しは文だけ（❶❷❸ は描かない）・まとめは左にアクセントの線。"""
        sec = self.section(self.html["present.html"], "s12")
        cols = deck_model.props(self.s["node"])["columns"]
        self.assertIn('<div class="cblock cs-numbers">', sec)
        for c in range(3):
            self.assertIn(f'<span class="c-num" aria-hidden="true">{c + 1:02d}</span><h3 data-id="s12" data-part="column-{c}"><span>{cols[c]}</span></h3>', sec)
        self.assertNotIn("mk-g", sec)
        self.assertNotIn("c-step", sec)

        def old(raw):  # 古い column_marks: true も numbers
            node_of(raw, "s12")["props"]["column_marks"] = True
        _, html = build_variant(old)
        sec = self.section(html["present.html"], "s12")
        self.assertIn('<div class="cblock cs-numbers">', sec)
        self.assertNotIn("mk-g", sec)

    def test_steps_style(self):
        """steps: 丸 1 2 3・数字 01 は描かない・まとめは文だけ（見本 s13）。比較は既定 numbers・column_style も読む。"""
        sec = self.section(self.html["present.html"], "s13")
        self.assertIn('<div class="cblock cs-steps">', sec)
        for c in range(3):
            self.assertIn(f'<div class="cc" data-id="s13" data-part="col-{c}"><span class="c-step" aria-hidden="true">{c + 1}</span>', sec)
        self.assertNotIn("c-num", sec)
        self.assertIn('<p class="c-call" data-id="t13e"><span>', sec)
        m = re.search(r'<section class="slide L-compare" data-id="s08"[^>]*>(.*?)</section>', self.html["present.html"], re.S)
        self.assertIn('<div class="cblock cs-numbers"><div class="cg" style="--n:2">', m.group(1))
        self.assertIn('<span class="c-num" aria-hidden="true">02</span>', m.group(1))

        def steps(raw):
            node_of(raw, "s08")["props"]["column_style"] = "steps"
        _, html = build_variant(steps)
        m = re.search(r'<section class="slide L-compare" data-id="s08"[^>]*>(.*?)</section>', html["present.html"], re.S)
        self.assertIn("cs-steps", m.group(1))
        bad = copy.deepcopy(self.raw)
        node_of(bad, "s12")["props"]["column_style"] = "cards"
        self.assertTrue(any("column_style" in e for e in deck_model.validate(bad, self.typedef)[0]))

    def test_css(self):
        """カード・地の色なし。上ぞろえ（罫線から 3cqw = 0.4in）・列の間は空きだけ・行は subgrid でそろう。"""
        css = self.html["present.html"]
        self.assertIn(".L-compare .s-body,.L-columns3 .s-body{flex-direction:column;justify-content:flex-start;padding:3cqw 0 0}", css)
        self.assertIn(".cg{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));grid-template-rows:auto auto auto;column-gap:5cqw}", css)
        self.assertIn("grid-template-rows:subgrid", css)
        cc = re.search(r"\.cc\{([^}]*)\}", css).group(1)
        self.assertNotIn("background", cc)
        self.assertNotIn("border", cc)
        self.assertIn(".c-num{font-size:var(--fs-numeral);font-weight:300;line-height:1.2;color:var(--muted)", css)
        self.assertIn('.cs-numbers .c-call::before{content:"";flex:none;width:2.25cqw;align-self:center;border-top:2px solid var(--accent)}', css)
        self.assertIn(".cs-steps .cc:not(:last-child)::before{", css)  # 丸 1 → 丸 3 の線（最後の列からは出ない）
        self.assertIn("border-radius:50%;background:color-mix(in srgb,var(--ink) 65%,#fff)", css)
        self.assertIn(".cc .pts{gap:calc(var(--fs-body) * .4)}", css)

    def test_fresh_eye_button_in_review_only(self):
        """段 4 の読み直し: 確認ビューにだけボタンと依頼文（9 つの破綻・7 つの観点・採否表）がある。押したときだけ動く。"""
        plan, html = build_variant(lambda raw: None)
        rv = html["review.html"]
        self.assertIn('data-role="fresh-eye"', rv)
        m = re.search(r'<script type="text/plain" id="tz-fresh">(.*?)</script>', rv, re.S)
        self.assertTrue(m)
        self.assertIn("ほかのファイルは読まない", m.group(1))
        self.assertEqual(len(re.findall(r"^\d\. ", m.group(1), re.M)), 9)
        self.assertIn("採否表", m.group(1))
        self.assertNotIn('data-role="fresh-eye"', html["present.html"])

    def test_parts_catalog(self):
        """部品帳: 64 型・6 章（A 9・B 13・C 13・D 13・E 10・F 6）。id は重ならない。"""
        import parts
        by_id, chapters = parts.catalog()
        self.assertEqual(len(by_id), 64)
        from collections import Counter
        self.assertEqual(Counter(p["chapter"] for p in by_id.values()), {"A": 9, "B": 13, "C": 13, "D": 13, "E": 10, "F": 6})
        self.assertEqual([c["id"] for c in chapters], list("ABCDEF"))
        for p in by_id.values():
            self.assertIn(p["status"], ("registered", "drawn"))
            self.assertTrue(p["name"] and p["shows"] and p["data"])

    def test_part_placeholder_and_unknown(self):
        """図に部品を指定すると、描けない部品は枠に「部品: 名前」を出す。部品帳に無い id は W_PART_UNKNOWN。"""
        def use(raw):
            figs = [n for n in raw["graph"]["nodes"] if (n.get("props") or {}).get("kind") == "figure" and not n["props"].get("image")]
            figs[0]["props"]["part"] = "axis_table"
            figs[1]["props"]["part"] = "no_such_part"
            self.ids = (figs[0]["id"], figs[1]["id"])
        plan, html = build_variant(use)
        self.assertIn("部品: 軸のある表", html["present.html"])
        self.assertIn(("W_PART_UNKNOWN", self.ids[1]), {(x["code"], x["id"]) for x in plan["warnings"]})

    def test_drawn_parts_html(self):
        """描ける部品（軸のある表・評価表）は枠ではなく表として描く。軸は束ね、評価表は使った段階の凡例を出す。中身の誤りは W_PART_DATA。"""
        def use(raw):
            node_of(raw, "f_hours")["props"].update(part="axis_table", data={"cols": ["いま", "後"], "rows": [
                {"group": "準備", "label": "集める", "cells": ["手で写す", "自動"]},
                {"group": "準備", "label": "確かめる", "cells": ["目で見る", "差分だけ"]}]})
            node_of(raw, "f_trial")["props"].update(part="harvey_ball_table", data={"cols": ["案 A", "案 B"], "rows": [
                {"label": "速さ", "values": [4, 2], "note": "A は下書きが要らない"}]})
            node_of(raw, "f_flow")["props"].update(part="harvey_ball_table", data={"cols": ["案 A"], "rows": [{"label": "x", "values": [9]}]})
        plan, html = build_variant(use)
        pr = html["present.html"]
        self.assertIn('class="pt pt-axis_table"', pr)
        self.assertIn('style="grid-row:span 2"', pr)                 # 同じ軸（準備）を束ねる
        self.assertIn('class="pt pt-harvey_ball_table"', pr)
        self.assertIn("満たす", pr)
        self.assertIn("一部", pr)                                      # 使った段階（4 と 2）だけの凡例
        self.assertNotIn("ほぼ満たす", pr)
        w = {(x["code"], x["id"]) for x in plan["warnings"]}
        self.assertIn(("W_PART_DATA", "f_flow"), w)                  # 0〜4 の外
        self.assertIn("部品: 充足度評価表", pr)                        # 誤りのある部品は枠だけ

    def test_flow_and_compare_parts_html(self):
        """縦の流れ（flow_steps）と 2 列の対比（list_compare）: 文字のまま描く。hl・add_from だけアクセント色。誤りは W_PART_DATA。"""
        def use(raw):
            node_of(raw, "f_hours")["props"].update(part="flow_steps", data={"steps": [
                {"label": "ずれを見る", "note": "どの変数・時間帯か", "hl": True}, {"label": "式を足す"}, {"label": "確かめる", "note": "全データで"}]})
            node_of(raw, "f_trial")["props"].update(part="list_compare", data={"cols": [
                {"head": "普通の候補", "items": ["足す・引く"]},
                {"head": "新しい候補", "items": ["左の全部", "物理モデルの項"], "add_from": 1}], "widths": [0.4, 0.6]})
            node_of(raw, "f_flow")["props"].update(part="flow_steps", data={"steps": [{"label": "A"}]})   # 1 段は少なすぎる
        plan, html = build_variant(use)
        pr = html["present.html"]
        self.assertIn('class="pt pt-flow_steps"', pr)
        self.assertEqual(pr.count('<div class="fl-arrow">↓</div>'), 2)
        self.assertEqual(pr.count('class="fl fl-hl"'), 1)             # 強調は hl の 1 行だけ
        self.assertIn('class="pt pt-list_compare"', pr)
        self.assertIn('<li class="lc-add">＋ 物理モデルの項</li>', pr)
        self.assertIn('<li class="">左の全部</li>', pr)                 # add_from より前は足した扱いにしない
        self.assertIn("0.4000fr 0.6000fr", pr)
        w = {(x["code"], x["id"]) for x in plan["warnings"]}
        self.assertIn(("W_PART_DATA", "f_flow"), w)

    def test_flow_and_compare_problems(self):
        import part_draw
        ok = {"cols": [{"head": "a", "items": ["x"]}, {"head": "b", "items": ["y", "z"], "add_from": 1}]}
        self.assertEqual(part_draw.problems("list_compare", ok), [])
        self.assertTrue(part_draw.problems("list_compare", {"cols": ok["cols"][:1]}))               # 2 列でない
        self.assertTrue(part_draw.problems("list_compare", dict(ok, widths=[1])))
        self.assertTrue(part_draw.problems("list_compare", {"cols": [ok["cols"][0], {"head": "b", "items": ["y"], "add_from": 5}]}))
        self.assertEqual(part_draw.problems("flow_steps", {"steps": [{"label": "a"}, {"label": "b"}]}), [])
        self.assertTrue(part_draw.problems("flow_steps", {"steps": [{"label": str(i)} for i in range(8)]}))   # 8 段は多すぎる
        self.assertTrue(part_draw.problems("flow_steps", {"steps": [{"label": "a"}, {"note": "b"}]}))

    def test_drawn_parts_plan(self):
        """2 群目: 矢羽・ロードマップ・ガント。強調（focus）は 1 か所だけ濃く、ガントは期間に合わせた位置と幅。"""
        def use(raw):
            node_of(raw, "f_hours")["props"].update(part="roadmap", data={"focus": 1, "phases": [
                {"label": "準備", "when": "4 月", "items": ["そろえる"]}, {"label": "試行", "items": ["回す"]}, {"label": "展開"}]})
            node_of(raw, "f_trial")["props"].update(part="gantt", data={"periods": ["4月", "5月", "6月", "7月"], "rows": [
                {"label": "整理", "start": 0, "end": 1}, {"label": "試行", "start": 2, "end": 3, "focus": True}],
                "milestones": [{"at": 2, "label": "開始"}]})
            node_of(raw, "f_flow")["props"].update(part="chevron_steps", data={"steps": [{"label": "A"}]})   # 1 段は少なすぎる
        plan, html = build_variant(use)
        pr = html["present.html"]
        self.assertEqual(pr.count("cv cv-first"), 1)
        self.assertEqual(pr.count("cv-focus"), 2)                     # 1 か所（CSS の定義と合わせて 2）
        self.assertIn('style="left:50.000%;width:50.000%"', pr)      # 試行: 6〜7 月
        self.assertIn("▲ 開始", pr)
        w = {(x["code"], x["id"]) for x in plan["warnings"]}
        self.assertIn(("W_PART_DATA", "f_flow"), w)

    def test_drawn_parts_charts(self):
        """3 群目: ブリッジ・積み上げ棒。合計が合わないブリッジは描かず W_PART_DATA。値は ＋／− 付き・凡例と単位を出す。"""
        def use(raw):
            node_of(raw, "f_hours")["props"].update(part="waterfall", data={"unit": "時間", "start": {"label": "いま", "value": 20},
                "steps": [{"label": "転記", "value": -8}, {"label": "確認", "value": 1}], "end": {"label": "後", "value": 13}})
            node_of(raw, "f_trial")["props"].update(part="stacked_bar", data={"categories": ["4月", "5月"], "series": [
                {"label": "転記", "values": [8, 7]}, {"label": "体裁", "values": [6, 6]}]})
            node_of(raw, "f_flow")["props"].update(part="waterfall", data={"start": {"label": "a", "value": 1},
                "steps": [{"label": "b", "value": 1}], "end": {"label": "c", "value": 5}})
        plan, html = build_variant(use)
        pr = html["present.html"]
        self.assertIn('class="pt pt-waterfall pt-chart"', pr)
        self.assertIn("−8", pr)
        self.assertIn("+1", pr)
        self.assertIn('class="ch-unit">時間<', pr)
        self.assertIn('class="pt pt-stacked_bar pt-chart"', pr)
        self.assertIn(">14<", pr)                                     # 4 月の合計（8＋6）を棒の上に
        self.assertIn(("W_PART_DATA", "f_flow"), {(x["code"], x["id"]) for x in plan["warnings"]})

    def test_drawn_parts_stats(self):
        """大きな数字（大型数値の対比・KPI 一覧）。対比は 2 つで矢印、KPI は 2〜4 つ。数が合わなければ W_PART_DATA。"""
        def use(raw):
            node_of(raw, "f_hours")["props"].update(part="big_stat_pair", data={"arrow": True, "items": [
                {"label": "いま", "value": "20 時間"}, {"label": "後", "value": "5 時間", "note": "4 分の 1"}]})
            node_of(raw, "f_trial")["props"].update(part="kpi_dashboard", data={"items": [
                {"label": "時間", "value": "−75%"}, {"label": "手戻り", "value": "0 件"}, {"label": "判断", "value": "3 か月"}]})
            node_of(raw, "f_flow")["props"].update(part="kpi_dashboard", data={"items": [{"label": "x", "value": "1"}]})
        plan, html = build_variant(use)
        pr = html["present.html"]
        self.assertIn('class="st-arrow"', pr)
        self.assertEqual(pr.count('<div class="st-v">'), 5)
        self.assertIn(("W_PART_DATA", "f_flow"), {(x["code"], x["id"]) for x in plan["warnings"]})

    def test_drawn_parts_cycle_lines(self):
        """4 群目: 循環・折れ線。循環は段を → でつなぎ戻りの線の言葉を出す。折れ線は線の先に名前と札・ref の点線。数を出さないイメージも。"""
        def use(raw):
            node_of(raw, "f_hours")["props"].update(part="cycle", data={"steps": [{"label": "見つける"}, {"label": "絞る"}, {"label": "進める", "text": "価値を伸ばす"}],
                "back": "次が見つかる", "focus": 1})
            node_of(raw, "f_trial")["props"].update(part="scenario_lines_cagr", data={"unit": "価値", "x_unit": "時間", "periods": ["4月", "", "6月"],
                "series": [{"label": "そのまま", "values": [1, 2, 2]}, {"label": "変える", "values": [1, 2, 5], "focus": True, "chip": "最大化"}],
                "ref": {"value": 2, "label": "当初の目標"}, "show_values": False})
            node_of(raw, "f_flow")["props"].update(part="cycle", data={"steps": [{"label": "a"}, {"label": "b"}]})
        plan, html = build_variant(use)
        pr = html["present.html"]
        self.assertIn('class="pt pt-cycle"', pr)
        self.assertIn('class="cy cy-focus"><b>絞る</b>', pr)
        self.assertIn("<span>次が見つかる</span>", pr)
        self.assertIn('class="pt pt-scenario_lines_cagr pt-chart"', pr)
        self.assertIn("<em>最大化</em>", pr)
        self.assertIn('class="ln-ref"', pr)
        self.assertNotIn("<b>5</b>", pr)                                # show_values: false は数を出さない
        self.assertIn(("W_PART_DATA", "f_flow"), {(x["code"], x["id"]) for x in plan["warnings"]})   # 段は 3〜6

    def test_drawn_parts_consult(self):
        """5 群目: 比較表（勝っている列は太字・含意の列）・課題→原因→解決（列のあいだに →）・2×2（象限の名前・focus の施策）。"""
        def use(raw):
            node_of(raw, "f_hours")["props"].update(part="comparison_table", data={"cols": ["当社", "A 社"], "rows": [
                {"label": "速さ", "cells": ["6 日", "2 日"], "win": 1, "note": "差を詰める"}]})
            node_of(raw, "f_trial")["props"].update(part="issue_cause_solution", data={"rows": [{"issue": "遅い", "cause": "担当探し", "solution": "一本化"}]})
            node_of(raw, "f_flow")["props"].update(part="matrix_2x2", data={"x": {"label": "手間"}, "y": {"label": "効果", "high": "大"},
                "items": [{"label": "一本化", "x": 0.2, "y": 0.8, "focus": True}, {"label": "自動応答", "x": 1.5, "y": 0.3}]})
        plan, html = build_variant(use)
        pr = html["present.html"]
        self.assertRegex(pr, r'class="pt-c pt-b[^"]*">2 日<')
        self.assertIn('class="pt-h">含意<', pr)
        self.assertIn('class="pt-c pt-arrow', pr)
        self.assertIn('class="pt-h">原因<', pr)
        self.assertIn(("W_PART_DATA", "f_flow"), {(x["code"], x["id"]) for x in plan["warnings"]})   # x は 0〜1

    def test_matrix_geometry(self):
        import part_draw
        g = part_draw.matrix({"x": {"label": "手間"}, "y": {"label": "効果"}, "items": [{"label": "a", "x": 0, "y": 1}],
                              "quadrants": {"tr": "計画", "bl": "後回し"}})
        x, y, w, h = g["area"]
        self.assertAlmostEqual(g["items"][0]["x"], x)                              # 左上の角
        self.assertAlmostEqual(g["items"][0]["y"], y)
        self.assertEqual(sorted(t["t"] for t in g["texts"] if t.get("quad")), ["後回し", "計画"])

    def test_stacked_bar_without_values(self):
        import part_draw
        d = {"categories": ["前", "後"], "series": [{"label": "A", "values": [7, 4]}, {"label": "B", "values": [3, 6]}], "show_values": False}
        self.assertEqual([t["t"] for t in part_draw.chart("stacked_bar", d)["texts"]], ["前", "後"])   # 棒の名前だけ

    def test_caption_role_only_notes(self):
        """画像のある 1 枚の図の注が図の説明なら W_CAPTION_ROLE。「イメージ」や出典、空の注には出ない。"""
        def put(name, caption=None):
            def m(raw):
                f = node_of(raw, "f_arch"); f["name"] = name; f["props"]["image"] = "figures/x.png"
                if caption is not None: f["props"]["caption"] = caption
            return m
        codes = lambda plan: {(x["code"], x["id"]) for x in plan["warnings"]}
        self.assertIn(("W_CAPTION_ROLE", "f_arch"), codes(build_variant(put("下書き画面"))[0]))
        self.assertNotIn(("W_CAPTION_ROLE", "f_arch"), codes(build_variant(put("下書き画面", "※ イメージ"))[0]))
        self.assertNotIn(("W_CAPTION_ROLE", "f_arch"), codes(build_variant(put("下書き画面", ""))[0]))

    def test_form_kind_and_mark(self):
        """主張の種類 says と図の種類が合わなければ W_FORM_KIND。図・表だけの頁の本文の ❶ は W_MARK_FIGURE。"""
        codes = lambda plan: {(x["code"], x["id"]) for x in plan["warnings"]}
        sid = next(e["from"] for e in deck_model.load_json(SAMPLE)["graph"]["edges"] if e["to"] == "f_arch")
        def put(says, ftype="ダイアグラム", mark=False):
            def m(raw):
                node_of(raw, sid)["props"]["says"] = says
                node_of(raw, "f_arch")["props"]["figure_type"] = ftype
                if mark:
                    t = next(node_of(raw, e["to"]) for e in raw["graph"]["edges"] if e["from"] == sid and node_of(raw, e["to"])["props"].get("kind") == "text")
                    t["name"] = "❶ " + t["name"]
            return m
        self.assertIn(("W_FORM_KIND", sid), codes(build_variant(put("比較"))[0]))
        self.assertNotIn(("W_FORM_KIND", sid), codes(build_variant(put("比較", "表"))[0]))
        self.assertNotIn(("W_FORM_KIND", sid), codes(build_variant(put("手順"))[0]))
        self.assertIn(("W_MARK_FIGURE", sid), codes(build_variant(put("手順", mark=True))[0]))
        self.assertNotIn(("W_MARK_FIGURE", sid), codes(build_variant(put("量", "グラフ", mark=True))[0]))

    def test_title_action_warns_work_verb(self):
        """題が作業の動詞（比較した・表す）で終わると W_TITLE_ACTION。主張の題・表紙には出ない。"""
        plan, _ = build_variant(lambda raw: node_of(raw, "s12").update(name="3 つの方式を比較した"))
        w = {(x["code"], x["id"]) for x in plan["warnings"]}
        self.assertIn(("W_TITLE_ACTION", "s12"), w)
        self.assertNotIn("W_TITLE_ACTION", {c for c, _ in w if _ != "s12"})
        plan2, _ = build_variant(lambda raw: node_of(raw, "s12").update(name="自動化で週次の集計は半日早く終わる"))
        self.assertNotIn("W_TITLE_ACTION", {x["code"] for x in plan2["warnings"]})

    def test_consult_type_rules_and_theme(self):
        """種類 consult: タイトル 40 字・です／ます止め・下部の結論の行に警告。見出しは明朝（型の theme）。技術プレゼンには出ない。"""
        def consult(raw):
            raw["project"]["tazuna"]["doc_type"] = "consult"
            node_of(raw, "s12")["name"] = "週次の集計を自動化します"
        plan, html = build_variant(consult)
        w = {(x["code"], x["id"]) for x in plan["warnings"]}
        self.assertIn(("W_TITLE_DESU_MASU", "s12"), w)
        self.assertIn(("W_CALLOUT_BAND", "s12"), w)              # s12 は 3 列＋まとめの行
        self.assertNotIn("W_TITLE_LONG", {c for c, _ in w if _ == "s10"})   # 34 字は 40 字の内
        self.assertIn('--font-head:"Yu Mincho"', html["present.html"])
        plan2, html2 = build_variant(lambda raw: node_of(raw, "s12").update(name="週次の集計を自動化します"))
        codes2 = {x["code"] for x in plan2["warnings"]}
        self.assertNotIn("W_TITLE_DESU_MASU", codes2)
        self.assertNotIn("W_CALLOUT_BAND", codes2)
        self.assertNotIn('"Yu Mincho"', html2["present.html"])

    def test_sentence_rules_warn(self):
        """型の rules: 1 項目 2 文以上 → W_MULTI_SENTENCE、1 文の末尾の「。」→ W_TRAILING_PERIOD（止めない）。"""
        def two(raw):
            node_of(raw, "t12a")["name"] = "分担を決めた。次に進める"
            node_of(raw, "t12b")["name"] = "週次で集計する。"
        plan, _ = build_variant(two)
        w = {(x["code"], x["id"]) for x in plan["warnings"]}
        self.assertIn(("W_MULTI_SENTENCE", "t12a"), w)
        self.assertIn(("W_TRAILING_PERIOD", "t12b"), w)

    def test_limits_warn(self):
        def over(raw):
            s = node_of(raw, "s12")
            s["props"]["columns"] = ["見出しが十五字を超えてしまう長い列見出し", "分担", ""]
            node_of(raw, "t12a")["name"] = "三十字を超える長い説明文がここに入っていて、二行に収まらずに三行目まで続いてしまう"
            for i in ("x1", "x2"):
                raw["graph"]["nodes"].append({"id": i, "name": "足した行", "props": {"kind": "text", "role": "内容", "column": 0}})
                raw["graph"]["edges"].append({"id": f"c_{i}", "rel": "contains", "from": "s12", "to": i})
            raw["graph"]["nodes"].append({"id": "x3", "name": "二つ目のまとめの行で、しかも四十字の上限を超えるように、わざと長く長く長く書いてあるまとめの文です",
                                          "props": {"kind": "text", "role": "結論"}})
            raw["graph"]["edges"].append({"id": "c_x3", "rel": "contains", "from": "s12", "to": "x3"})
        plan, html = build_variant(over)
        w = {(x["code"], x["id"]) for x in plan["warnings"]}
        msgs = [x["msg"] for x in plan["warnings"] if x["slide"] == "s12"]
        self.assertIn(("W_COLUMN_HEAD_LONG", "s12"), w)
        self.assertIn(("W_COLUMNS", "s12"), w)            # 3 つ目の見出しが空
        self.assertIn(("W_BODY_LONG", "t12a"), w)         # 列の文 30 字
        self.assertIn(("W_BODY_LONG", "x3"), w)           # まとめ 40 字
        self.assertTrue(any("列の項目が 4 個" in m for m in msgs), msgs)
        self.assertTrue(any("まとめが 2 行" in m for m in msgs), msgs)
        self.assertIn("W_COLUMN_HEAD_LONG", html["review.html"])
        self.assertNotIn("W_COLUMN_HEAD_LONG", html["present.html"])
        # 見本そのものは 3 列の警告なし
        self.assertFalse([x for x in self.plan["warnings"] if x["slide"] == "s12"])

    def test_column_range(self):
        raw = copy.deepcopy(self.raw)
        node_of(raw, "t12a")["props"]["column"] = 3
        errors, _ = deck_model.validate(raw, self.typedef)
        self.assertTrue(any("props.column" in e for e in errors), errors)
        # 比較に 3 列目の文 → 描かない・警告
        node_of(raw, "t12a")["props"]["column"] = 0
        node_of(raw, "t08a")["props"]["column"] = 2
        self.assertEqual(deck_model.validate(raw, self.typedef)[0], [])
        plan = deck_model.plan(raw, self.typedef)
        self.assertIn(("W_COLUMNS", "t08a"), {(x["code"], x["id"]) for x in plan["warnings"]})


class FigureMarks(unittest.TestCase):
    """❶❷❸ を二重にしない: 画像のある図には重ねない（印は画像の中にある）。箇条の先頭と画像の無い枠には付ける。"""

    @classmethod
    def setUpClass(cls):
        cls.html = (SAMPLE.parent / "interactive" / "present.html").read_text(encoding="utf-8")

    def fig(self, fid):
        m = re.search(rf'<figure class="fig( has-img| ph)" data-id="{fid}">(.*?)</figure>', self.html, re.S)
        self.assertTrue(m, fid)
        return m.group(1) == " has-img", m.group(2)

    def test_no_overlay_on_image(self):
        for fid in ("f_flow", "f_arch"):
            has_img, inner = self.fig(fid)
            self.assertTrue(has_img, fid)
            self.assertNotIn("fig-marks", inner, fid)
        self.assertNotIn(".fig.has-img .fig-marks", self.html)
        # 箇条の先頭の印は残る
        self.assertIn('<li class="mk " data-id="t04a"><span class="mk-g">❶</span>', self.html)

    def test_marks_on_placeholder(self):
        has_img, inner = self.fig("f_trial")
        self.assertFalse(has_img)
        self.assertIn('<div class="fig-marks"><span>❶</span><span>❷</span></div>', inner)


class Config(unittest.TestCase):
    def test_theme_override(self):
        with tempfile.TemporaryDirectory() as t:
            cfg = Path(t) / "tazuna.config.json"
            cfg.write_text(json.dumps({"theme": {"colors": {"accent": "#123456"}, "fonts": {"heading": "serif"}},
                                       "pptx_template": None, "delivery": None}), encoding="utf-8")
            code, _, files = build.build(SAMPLE, Path(t) / "o", config=str(cfg), log=quiet)
            self.assertEqual(code, 0)
            s = (Path(t) / "o" / "review.html").read_text(encoding="utf-8")
            self.assertIn("--accent:#123456", s)
            self.assertIn("--font-head:serif", s)

    def test_type_scale_and_layout_override(self):
        with tempfile.TemporaryDirectory() as t:
            cfg = Path(t) / "tazuna.config.json"
            cfg.write_text(json.dumps({"theme": {"type_scale": {"heading": 30, "nope": 1}}, "layout": {"figure_text_ratio": 0.65}}),
                           encoding="utf-8")
            logs = []
            code, _, _ = build.build(SAMPLE, Path(t) / "o", config=str(cfg), log=logs.append)
            self.assertEqual(code, 0)
            s = (Path(t) / "o" / "present.html").read_text(encoding="utf-8")
            self.assertIn(f"--fs-heading:{30 * 100 / 960:.4f}cqw", s)
            self.assertIn("--fig-ratio:0.65", s)
            self.assertTrue(any("type_scale.nope" in m for m in logs), logs)


class StageTodoLevels(unittest.TestCase):
    """段の記録・未確定の印（W_TODO・蛍光ペン・--final）・警告の優先度・W_NO_FROM の抑止。"""

    typedef = deck_model.load_type("tech_talk")

    def planned(self, mutate):
        raw = deck_model.load_json(SAMPLE)
        mutate(raw)
        return raw, deck_model.plan(raw, self.typedef)

    def run_cli(self, raw, *args):
        import io
        from contextlib import redirect_stderr
        with tempfile.TemporaryDirectory() as t:
            p = Path(t) / "deck.json"
            p.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            err = io.StringIO()
            with redirect_stderr(err):
                code = build.main([str(p), "-o", str(Path(t) / "o"), "--no-config", *args])
            return code, err.getvalue(), sorted(x.name for x in (Path(t) / "o").glob("*")) if (Path(t) / "o").exists() else []

    def test_stage_validation_and_label(self):
        raw = deck_model.load_json(SAMPLE)
        self.assertEqual(raw["project"]["tazuna"]["stage"], 5)
        for bad in (7, -1, "3", True, 2.5):
            r = copy.deepcopy(raw)
            r["project"]["tazuna"]["stage"] = bad
            self.assertTrue(any("stage" in e for e in deck_model.validate(r, self.typedef)[0]), bad)
        self.assertEqual(deck_model.stage_label(3), "段 3 本文")
        self.assertEqual(deck_model.stage_label(0), "段 0 ブリーフ")
        self.assertIsNone(deck_model.stage_label(None))

    def test_stage_printed_and_badges(self):
        code, err, _ = self.run_cli(deck_model.load_json(SAMPLE), "--check")
        self.assertEqual(code, 0)
        self.assertTrue(err.startswith("現在の段: 段 5 出力"), err)
        for v, want in (("review.html", True), ("list.html", True), ("present.html", False)):
            h = (SAMPLE.parent / "interactive" / v).read_text(encoding="utf-8")
            self.assertEqual('class="tz-stage"' in h, want, v)
            if want:
                self.assertIn("段 5 出力", h)

    def test_stage_missing_is_reference_warning(self):
        raw, plan = self.planned(lambda r: r["project"]["tazuna"].pop("stage"))
        w = [x for x in plan["warnings"] if x["code"] == "W_STAGE_MISSING"]
        self.assertEqual(len(w), 1)
        self.assertEqual(w[0]["level"], "参考")
        self.assertEqual(w[0]["msg"], "段が記録されていません（project.tazuna.stage）")
        _, err, _ = self.run_cli(raw, "--check")
        self.assertNotIn("現在の段", err)
        self.assertIn("段が記録されていません", err)

    def test_todo_warning_per_occurrence(self):
        def mark(raw):
            node_of(raw, "s10")["name"] = "結果は【要確認: 数字】です"
            node_of(raw, "s10")["props"]["notes"] = "[TODO: 話す内容] と ［要確認］"
            node_of(raw, "t12a")["name"] = "三つ目 [要確認]"
        _, plan = self.planned(mark)
        todos = [w for w in plan["warnings"] if w["code"] == "W_TODO"]
        self.assertEqual(len(todos), 4)
        self.assertTrue(all(w["level"] == "要対応" for w in todos))
        self.assertEqual({(w["id"], w["slide"]) for w in todos}, {("s10", "s10"), ("t12a", "s12")})
        self.assertIn("【要確認: 数字】", [w["msg"] for w in todos][0] + "".join(w["msg"] for w in todos))
        # 提案ノードの印は数えない
        def prop(raw):
            node_of(raw, "t12a")["name"] = "[要確認]"
            node_of(raw, "t12a")["props"]["proposal"] = True
        self.assertFalse([w for w in self.planned(prop)[1]["warnings"] if w["code"] == "W_TODO"])
        self.assertEqual(deck_model.find_todos("a [要確認: x] b [TODO] c 【要確認】 d [todo: y]"),
                         ["[要確認: x]", "[TODO]", "【要確認】", "[todo: y]"])

    def test_todo_highlight_in_all_views(self):
        def mark(raw):
            node_of(raw, "s10")["name"] = "結果は [要確認: 数字] です"
            node_of(raw, "t12a")["name"] = "列の文 【要確認】"
        _, html = build_variant(mark)
        for v in VIEWS:
            self.assertIn('<span class="tz-todo">[要確認: 数字]</span>', html[v], v)
            self.assertIn('<span class="tz-todo">【要確認】</span>', html[v], v)
            self.assertIn(".tz-todo{background:var(--todo-bg)", html[v], v)
            self.assertIn("--todo-bg:", html[v], v)

    def test_final_blocks_with_exit_5(self):
        raw = deck_model.load_json(SAMPLE)
        node_of(raw, "s10")["name"] = "結果は [要確認: 数字] です"
        code, err, written = self.run_cli(raw, "--final")
        self.assertEqual(code, 5, err)
        self.assertEqual(written, [], "--final で止めたのに書いている")
        self.assertIn("W_TODO", err)
        code, _, written = self.run_cli(raw)  # --final が無ければ警告だけで書く
        self.assertEqual(code, 0)
        self.assertIn("review.html", written)
        code, _, _ = self.run_cli(deck_model.load_json(SAMPLE), "--final")  # 印が無ければ通る
        self.assertEqual(code, 0)

    def test_levels_and_sort(self):
        def mess(raw):
            node_of(raw, "s10")["name"] = "[要確認] 長いタイトルを付けて上限を超えさせる長いタイトルを付けて上限を超えさせる"
            node_of(raw, "s03")["name"] = ""
            raw["project"]["tazuna"].pop("stage")
        _, plan = self.planned(mess)
        ws = plan["warnings"]
        self.assertTrue(all(w["level"] in deck_model.LEVELS for w in ws))
        order = [deck_model.LEVELS.index(w["level"]) for w in ws]
        self.assertEqual(order, sorted(order))
        lv = {w["code"]: w["level"] for w in ws}
        self.assertEqual((lv["W_TODO"], lv["W_TITLE_MISSING"], lv["W_TITLE_LONG"], lv["W_STAGE_MISSING"]), ("要対応", "要対応", "確認", "参考"))
        for code, want in deck_model.WARNING_LEVELS.items():  # 型の表と既定が食い違わない
            self.assertEqual(self.typedef["warning_levels"][code], want, code)
        head = deck_model.count_levels(ws)
        self.assertRegex(head, r"^要対応 \d+・確認 \d+・参考 \d+$")
        _, err, _ = self.run_cli(deck_model.load_json(SAMPLE), "--check")
        self.assertIn("警告 要対応 0・確認 3・参考 0", err)
        self.assertIn("警告 [確認] W_TITLE_LONG [s10]", err)

    def test_review_groups_warnings_by_level(self):
        def mess(raw):
            node_of(raw, "s10")["name"] = "[要確認] 見出し"
            raw["project"]["tazuna"].pop("stage")
        _, html = build_variant(mess)
        r = html["review.html"]
        a, b, c = r.index('lv-要対応'), r.index('lv-確認'), r.index('lv-参考')
        self.assertTrue(a < b < c)
        self.assertIn("警告 <b>", r)
        self.assertRegex(r, r"要対応 \d+・確認 \d+・参考 \d+")

    def test_no_from_suppression(self):
        def codes(raw):
            return {(w["code"], w["id"]) for w in deck_model.plan(raw, self.typedef)["warnings"]}
        raw = deck_model.load_json(SAMPLE)
        self.assertIn(("W_NO_FROM", "s06"), codes(raw))
        self.assertEqual([w["level"] for w in deck_model.plan(raw, self.typedef)["warnings"] if w["code"] == "W_NO_FROM"], ["確認"])
        # レイアウトの expects_from: false（表紙・章扉・まとめ）は元から出さない
        self.assertTrue(all(l.get("expects_from") is False for l in self.typedef["layouts"] if l["id"] in ("cover", "section", "summary")))
        for sid, lay in (("s01", "cover"),):
            r = copy.deepcopy(raw)
            self.assertEqual(node_of(r, sid)["props"]["layout"], lay)
            self.assertNotIn(("W_NO_FROM", sid), codes(r))
        # スライド個別
        r = copy.deepcopy(raw)
        node_of(r, "s06")["props"]["expects_from"] = False
        self.assertNotIn(("W_NO_FROM", "s06"), codes(r))
        # 章立ての型の no_from_sections（experience の 行動喚起・自己紹介）
        r = copy.deepcopy(raw)
        ch = next(n for n in r["graph"]["nodes"] if n["id"] == next(e["from"] for e in r["graph"]["edges"] if e["to"] == "s06"))
        r["project"]["tazuna"]["chapter_type"] = "experience"
        ch["props"]["section"] = "行動喚起"
        self.assertNotIn(("W_NO_FROM", "s06"), codes(r))
        ch["props"]["section"] = "実例"
        self.assertIn(("W_NO_FROM", "s06"), codes(r))



class QuestionNodeTest(unittest.TestCase):
    """問い（question）は主張の親（任意・1 つまで）。構成ツリーで主張の上に描く。"""

    def _deck(self):
        raw = json.loads(SAMPLE.read_text(encoding="utf-8"))
        claim = next(n for n in raw["graph"]["nodes"] if n["props"]["kind"] == "claim")
        raw["graph"]["nodes"].append({"id": "q_test", "name": "なぜか？（背景）", "props": {"kind": "question"}})
        raw["graph"]["edges"].append({"id": "c_q_test", "rel": "contains", "from": "q_test", "to": claim["id"]})
        return raw, claim

    def test_valid_and_drawn_above_claim(self):
        raw, claim = self._deck()
        errors, _ = deck_model.validate(raw)
        self.assertEqual(errors, [])
        views = deck_views.build_views(raw, deck_model.load_type(raw["project"]["tazuna"]["doc_type"]))
        lt = next(v for v in views if v["meta"]["id"] == "logic_tree")
        self.assertEqual(lt["select"]["roots"], ["q_test"])                  # 問いが木の根（主張はその下）
        self.assertEqual(lt["select"]["depth"], 3)                           # 問い → 主張 → 柱 → 根拠まで開く
        self.assertIn("q_test", {n["id"] for n in lt["nodes"]})

    def test_two_questions_rejected(self):
        raw, _ = self._deck()
        raw["graph"]["nodes"].append({"id": "q_test2", "name": "もう一つ", "props": {"kind": "question"}})
        errors, _ = deck_model.validate(raw)
        self.assertTrue(any("question" in e for e in errors))

class PointTree(unittest.TestCase):
    """根拠の下の要素（point）を何段でも。traces の from にも使える。構成ツリーは select＋tree の自動配置。"""

    def _raw(self):
        raw = deck_model.load_json(SAMPLE)
        g = raw["graph"]
        g["nodes"] += [{"id": "pt1", "name": "要素 1", "props": {"kind": "point"}},
                       {"id": "pt2", "name": "要素 1-1", "props": {"kind": "point"}},
                       {"id": "pt3", "name": "要素 1-2", "props": {"kind": "point"}}]
        g["edges"] += [{"id": "c_pt1", "rel": "contains", "from": "e1", "to": "pt1"},
                       {"id": "c_pt2", "rel": "contains", "from": "pt1", "to": "pt2"},
                       {"id": "c_pt3", "rel": "contains", "from": "pt1", "to": "pt3"}]
        first = next(e for e in g["edges"] if e["rel"] == "traces")
        g["edges"].append({"id": "f_pt2", "rel": "traces", "from": "pt2", "to": first["to"]})
        return raw

    def test_valid_and_traces_from_point(self):
        raw = self._raw()
        errors, warnings = deck_model.validate(raw)
        self.assertEqual(errors, [])
        raw["graph"]["edges"].append({"id": "f_bad", "rel": "traces", "from": "p1", "to": "s04"})
        errors, _ = deck_model.validate(raw)
        self.assertTrue(any("f_bad" in e and "point" in e for e in errors), errors)

    def test_cycle_rejected(self):
        raw = self._raw()
        raw["graph"]["edges"] = [e for e in raw["graph"]["edges"] if e["id"] != "c_pt1"]
        raw["graph"]["edges"].append({"id": "c_loop", "rel": "contains", "from": "pt2", "to": "pt1"})
        errors, _ = deck_model.validate(raw)
        self.assertTrue(any("輪" in e for e in errors), errors)

    def test_unused_only_at_branch_root(self):
        plan = deck_model.plan(self._raw(), deck_model.load_type("tech_talk"))
        unused = {w["id"] for w in plan["warnings"] if w["code"] == "W_UNUSED_EVIDENCE"}
        self.assertIn("pt3", unused)                 # 使われていない要素
        self.assertNotIn("pt1", unused)              # 子の pt2 が使われている
        self.assertEqual([n["id"] for n in plan["tree"]["points"]["pt1"]], ["pt2", "pt3"])

    def test_tree_deep_warning(self):
        raw = self._raw()
        prev = "pt2"
        for i in range(8):
            raw["graph"]["nodes"].append({"id": f"d{i}", "name": f"深い {i}", "props": {"kind": "point"}})
            raw["graph"]["edges"].append({"id": f"c_d{i}", "rel": "contains", "from": prev, "to": f"d{i}"})
            prev = f"d{i}"
        plan = deck_model.plan(raw, deck_model.load_type("tech_talk"))
        self.assertEqual([w["id"] for w in plan["warnings"] if w["code"] == "W_TREE_DEEP"], ["d7"])

    def test_view_select_and_review_details(self):
        raw = self._raw()
        lt = next(v for v in deck_views.build_views(raw, deck_model.load_type("tech_talk")) if v["meta"]["id"] == "logic_tree")
        self.assertEqual(lt["layout"]["algorithm"], "tree")
        self.assertTrue(lt["layout"]["node"]["wrap"])                       # 長い文は折り返し・要素は 1 列に積む
        self.assertEqual(lt["select"]["rels"], ["contains"])
        self.assertEqual(lt["select"]["expanded"], [])                      # 要素は最初は畳む
        boxes = {n["id"]: n for n in lt["nodes"]}
        self.assertTrue(all("x" not in n for n in lt["nodes"]))            # 位置は図ツールが決める
        self.assertTrue(boxes["pt2"]["sublabel"].startswith("→ #"))
        self.assertEqual(boxes["pt3"]["sublabel"], "未使用")
        _, html = build_variant(lambda r: r.update(self._raw()))
        rv = html["review.html"]
        self.assertIn("<details><summary>", rv)
        self.assertIn("▸2", rv)

    def test_sync_keeps_moves_and_expanded_but_drops_legacy_positions(self):
        typedef = deck_model.load_type("tech_talk")
        raw = self._raw()
        legacy = next(v for v in raw["diagrams"] if v["meta"]["id"] == "logic_tree")
        legacy.pop("select", None)
        legacy["nodes"] = [{"id": "e1", "entityId": "e1", "x": 1, "y": 2, "w": 300, "h": 60}]
        deck_views.sync_views(raw, typedef)
        lt = next(v for v in raw["diagrams"] if v["meta"]["id"] == "logic_tree")
        self.assertNotIn("x", next(n for n in lt["nodes"] if n["id"] == "e1"))   # 以前の手置きの座標は捨てる
        next(n for n in lt["nodes"] if n["id"] == "pt1").update(x=40, y=80)
        lt["select"]["expanded"] = ["e1"]
        deck_views.sync_views(raw, typedef)
        lt = next(v for v in raw["diagrams"] if v["meta"]["id"] == "logic_tree")
        self.assertEqual({k: next(n for n in lt["nodes"] if n["id"] == "pt1")[k] for k in ("x", "y")}, {"x": 40, "y": 80})
        self.assertEqual(lt["select"]["expanded"], ["e1"])



class InlineBoldAndSummaryLead(unittest.TestCase):
    """v1.66.0: 文の中の **強調** は <b>（字数には数えない）・まとめの文頭の **見出し** は見出し 1 行＋本文の項目（番号なし・均等）。"""

    def mut(self, raw):
        node_of(raw, "t04a")["name"] = "手戻りは**担当探し**で生じる"
        node_of(raw, "t11a")["name"] = "**作成時間が 4 分の 1** 人が書く所見は残す"
        node_of(raw, "t11b")["name"] = "所見は人が書く形を残す"      # 見出しの無い項目は番号のまま

    def test_bold_in_bullets_and_no_asterisks(self):
        _, html = build_variant(self.mut)
        for v in VIEWS:
            if v == "list.html":
                continue
            self.assertIn("手戻りは<b>担当探し</b>で生じる", html[v], v)
            self.assertNotIn("**", re.sub(r"<style>.*?</style>", "", re.sub(r"<script.*?</script>", "", html[v], flags=re.S), flags=re.S), v)

    def test_chars_do_not_count_asterisks(self):
        self.assertEqual(deck_model.chars("**あ**い"), 2)
        self.assertEqual(deck_model.strip_bold("a **b** c **d"), "a b c **d")   # 対の無い ** はそのまま
        self.assertEqual(deck_model.bold_runs("a**b**c"), [("a", False), ("b", True), ("c", False)])
        raw = deck_model.load_json(SAMPLE)
        node_of(raw, "t04a")["name"] = "**" + "あ" * 30 + "**"
        plan = deck_model.plan(raw, deck_model.load_type("tech_talk"))
        self.assertFalse([w for w in plan["warnings"] if w["code"] == "W_BODY_LONG" and w["id"] == "t04a"])   # 30 字ちょうど
        node_of(raw, "t04a")["name"] = "**" + "あ" * 31 + "**"
        plan = deck_model.plan(raw, deck_model.load_type("tech_talk"))
        self.assertTrue([w for w in plan["warnings"] if w["code"] == "W_BODY_LONG" and w["id"] == "t04a"])

    def test_summary_lead_item(self):
        _, html = build_variant(self.mut)
        h = html["present.html"]
        self.assertIn('<ul class="pts has-lead">', h)
        self.assertRegex(h, r'<li class="ld " data-id="t11a"><span class="ld-h">作成時間が 4 分の 1</span><span class="ld-b">人が書く所見は残す</span></li>')
        self.assertRegex(h, r'<li class="" data-id="t11b">所見は人が書く形を残す</li>')   # 見出しの無い項目は従来どおり（番号は CSS の counter）
        self.assertIn(".L-summary .pts li.ld .ld-h{font-family:var(--font-head);font-size:var(--fs-title);font-weight:700", h)
        self.assertIn(".L-summary .pts li.ld::before{display:none}", h)
        self.assertIn(".L-summary .pts.has-lead>li{flex:none;", h)

    def test_summary_without_lead_unchanged(self):
        _, html = build_variant(lambda raw: None)
        self.assertNotIn("has-lead\"", html["present.html"].split("</style>", 1)[1])

    def test_cover_subtitle_look(self):
        _, html = build_variant(lambda raw: None)
        self.assertIn(".L-cover .pts{font-size:var(--fs-body);color:var(--ink)}", html["present.html"])
        self.assertIn(".L-cover .who{font-size:var(--fs-caption);color:var(--muted)}", html["present.html"])

    def test_image_figure_has_no_frame(self):
        _, html = build_variant(lambda raw: None)
        self.assertIn(".fig.has-img .fig-box{border:0;background:none}", html["present.html"])
        self.assertIn(".fig.ph .fig-box{border:1.5px dashed var(--muted)", html["present.html"])   # 枠が残るのは画像の無い枠だけ


class Lead(unittest.TestCase):
    """結論 1 行（slide の props.lead・型 research）: 題の下に描く。字数は型の limits.lead_chars で警告。"""

    def test_html_lead_under_title(self):
        def mut(raw):
            node_of(raw, "s04")["props"]["lead"] = "手戻りは担当探しで生じる"
            node_of(raw, "s03")["props"]["lead"] = "一本化で半分になる"
        _, html = build_variant(mut)
        for v in VIEWS:
            if v == "list.html":
                continue
            self.assertRegex(html[v], r'data-part="title">[^<]*</h2><p class="s-lead" data-id="s04" data-part="lead">手戻りは担当探しで生じる</p>')
            self.assertIn('data-id="s03" data-part="lead">一本化で半分になる</p>', html[v])
        self.assertNotIn('data-id="s05" data-part="lead"', html["present.html"])   # 書かなければ出さない

    def test_warning_long_lead(self):
        raw = deck_model.load_json(SAMPLE)
        node_of(raw, "s04")["props"]["lead"] = "あ" * 41
        plan = deck_model.plan(raw, deck_model.load_type("research"))
        ws = [w for w in plan["warnings"] if w["code"] == "W_LEAD_LONG"]
        self.assertEqual([(w["id"], w["level"]) for w in ws], [("s04", "確認")])
        node_of(raw, "s04")["props"]["lead"] = "あ" * 40
        plan = deck_model.plan(raw, deck_model.load_type("research"))
        self.assertFalse([w for w in plan["warnings"] if w["code"] == "W_LEAD_LONG"])


class Learnings(unittest.TestCase):
    """講演 1 本の学び（2026-11-28）で足した検査: 原稿の時間・題と根拠のズレ・注釈の重なり・安全な置換。"""

    def plan(self, raw):
        return deck_model.plan(raw, deck_model.load_type(raw["project"]["tazuna"].get("doc_type")))

    def codes(self, raw, code):
        return [w for w in self.plan(raw)["warnings"] if w["code"] == code]

    def test_speakable_skips_marks_and_memo(self):
        t = "［クリック］\n［クリック］次の図です\nメモ: ここは飛ばす\n質問はいつでもどうぞ"
        self.assertEqual(deck_model.speakable(t), "次の図です\n質問はいつでもどうぞ")

    def test_script_time(self):
        raw = deck_model.load_json(SAMPLE)
        self.assertFalse(self.codes(raw, "W_SCRIPT_TIME"))
        deck = next(n for n in raw["graph"]["nodes"] if n["props"]["kind"] == "deck")
        node_of(raw, "s01")["props"]["notes"] = "あ" * (int(deck["props"]["minutes"]) * 300 + 1)
        ws = self.codes(raw, "W_SCRIPT_TIME")
        self.assertEqual([w["level"] for w in ws], ["要対応"])
        node_of(raw, "s01")["props"]["notes"] = "［クリック］\n" * 9999   # 印だけの行は数えない
        self.assertFalse(self.codes(raw, "W_SCRIPT_TIME"))

    def test_tree_drift(self):
        raw = deck_model.load_json(SAMPLE)
        before = {w["id"] for w in self.codes(raw, "W_TREE_DRIFT")}
        sl = next(s for s in self.plan(raw)["slides"] if len(s["from"]) == 1 and s["node"]["id"] not in before)
        sid = sl["node"]["id"]
        for t in sl["body"] + sl["notes"]:
            node_of(raw, t["id"])["name"] = "まったく別の話"
        node_of(raw, sid)["name"] = "まったく別の話"
        node_of(raw, sid)["props"]["notes"] = ""
        node_of(raw, sid)["props"].pop("lead", None)
        self.assertIn(sid, {w["id"] for w in self.codes(raw, "W_TREE_DRIFT")})

    def test_caption_dup(self):
        raw = deck_model.load_json(SAMPLE)
        self.assertFalse(self.codes(raw, "W_CAPTION_DUP"))
        sl = next(s for s in self.plan(raw)["slides"] if s["figures"] and s["body"])
        f = sl["figures"][0]
        node_of(raw, f["id"])["name"] = sl["body"][0]["name"] + "（図）"
        if deck_model.chars(sl["body"][0]["name"]) >= deck_model.CAPTION_DUP_CHARS:
            self.assertEqual([w["id"] for w in self.codes(raw, "W_CAPTION_DUP")], [f["id"]])

    def test_replace_marks_inside_and_new_pairs(self):
        import replace_terms
        raw = {"graph": {"nodes": [{"id": "a", "name": "AI と AIM と AI。", "props": {"kind": "deck", "notes": "AIを使う"}}]}}
        hits = replace_terms.find(raw, "AI")
        self.assertEqual([h["inside"] for h in hits], [False, True, False, False])
        n, fresh = replace_terms.replace(raw, "AI", "生成AI", skip=[2])
        self.assertEqual(n, 3)
        self.assertEqual(raw["graph"]["nodes"][0]["name"], "生成AI と AIM と 生成AI。")
        self.assertEqual(raw["graph"]["nodes"][0]["props"]["notes"], "生成AIを使う")


class ReadAndScript(unittest.TestCase):
    """読み上げビューと原稿: 声に出す部分だけ・端末の声が初期値・字数と時間。"""

    def build(self, notes):
        raw = deck_model.load_json(SAMPLE)
        s = next(n for n in raw["graph"]["nodes"] if deck_model.kind_of(n) == "slide")
        s.setdefault("props", {})["notes"] = notes
        with tempfile.TemporaryDirectory() as t:
            d = Path(t) / "d.json"
            d.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            build.build(d, Path(t) / "o", config=None, log=quiet)
            return {v: (Path(t) / "o" / v).read_text(encoding="utf-8") for v in ("read.html", "script.html")}

    def test_skip_marks_and_memo(self):
        h = self.build("［クリック］\nメモ: ここは読まない\n［図］皆さんに一つ伺います。手を挙げてください！")
        for v in ("read.html", "script.html"):
            self.assertNotIn("ここは読まない", h[v], v)
            self.assertNotIn("［クリック］", h[v], v)
        self.assertIn('<span class="sn">皆さんに一つ伺います。</span><span class="sn">手を挙げてください！</span>', h["read.html"])

    def test_local_voice_default(self):
        h = self.build("はい。")["read.html"]
        self.assertIn("localService", h)
        self.assertIn("オンライン・原稿を外へ送る", h)
        self.assertNotRegex(h, r'<(script|link)[^>]+(src|href)=["\']https?:')

    def test_chars_and_minutes(self):
        h = self.build("あ" * 300)["script.html"]
        self.assertIn("300 字 ・ 約 1.0 分", h)

    def test_sentences(self):
        self.assertEqual(render_html.sentences(["まず。次に「はい。」と言う", "最後？"]), ["まず。", "次に「はい。」", "と言う", "最後？"])


class ResearchCraft(unittest.TestCase):
    """研究の説明の作法（RESEARCH.md・2026-12-05 計画シート research_craft_20261205）で足した検査と、言い換え表・読みの表。"""

    def parts(self, raw, sid):
        sl = next(x for x in deck_model.plan(raw, deck_model.load_type("tech_talk"))["slides"] if x["node"]["id"] == sid)
        return [node_of(raw, t["id"]) for t in sl["body"]], [node_of(raw, f["id"]) for f in sl["figures"]]

    def codes(self, raw, typ="research"):
        plan = deck_model.plan(raw, deck_model.load_type(typ))
        return [(w["code"], w["id"]) for w in plan["warnings"]]

    def test_research_rules(self):
        raw = deck_model.load_json(SAMPLE)
        node_of(raw, "s04")["name"] = "回答の遅れ（4 月〜7 月の平均）"
        texts, _ = self.parts(raw, "s07")
        texts[0]["name"] = "tau_D が小さいと応答が速い"
        texts[0]["props"]["mark"] = 1
        texts[1]["name"] = "① の区間で遅れる"
        cs = self.codes(raw)
        self.assertIn(("W_TITLE_PAREN", "s04"), cs)
        self.assertIn(("W_MATH_INLINE", texts[0]["id"]), cs)
        self.assertIn(("W_MARK_MIX", "s07"), cs)
        # 型 tech_talk には効かない（型の rules に挙げたものだけ）
        cs = self.codes(raw, "tech_talk")
        self.assertFalse([c for c in cs if c[0] in ("W_TITLE_PAREN", "W_MATH_INLINE", "W_MARK_MIX")])

    def test_math_inline_names(self):
        hit = deck_model.math_inline_hit
        for name in ("cad_kit を使う", "boat_model と hull_mesh", "`D_over_L` はコード"):
            self.assertIsNone(hit(name), name)
        for real in ("D_over_L が大きい", "bulb_L を伸ばす", "tau_D が小さい", "x_i の和", "x^2 に比例"):
            self.assertIsNotNone(hit(real), real)

    def test_caption_long_and_empty_bullet(self):
        raw = deck_model.load_json(SAMPLE)
        texts, figs = self.parts(raw, "s04")
        fig, txt = figs[0], texts[0]
        fig.setdefault("props", {})["caption"] = "あ" * 100
        txt["name"] = " "
        cs = self.codes(raw)
        self.assertIn(("W_CAPTION_LONG", fig["id"]), cs)
        self.assertIn(("W_EMPTY_BULLET", txt["id"]), cs)
        fig["props"]["caption"] = "あ" * 90
        self.assertNotIn(("W_CAPTION_LONG", fig["id"]), self.codes(raw))

    def test_wording_and_readings(self):
        import os
        cwd = os.getcwd()
        with tempfile.TemporaryDirectory() as d:
            Path(d, "tazuna").mkdir()
            Path(d, "tazuna", "wording.json").write_text(json.dumps({"replace": [{"from": "手戻り", "to": "やり直し"}], "readings": [{"term": "RMS", "read": "アールエムエス"}]}), encoding="utf-8")
            os.chdir(d)
            try:
                raw = deck_model.load_json(SAMPLE)
                node_of(raw, "s04")["name"] = "手戻りを減らす"
                self.assertIn(("W_WORDING", "s04"), self.codes(raw, "tech_talk"))
                rd = deck_model.load_wording()["readings"]
            finally:
                os.chdir(cwd)
        self.assertEqual(deck_model.apply_readings("RMS は 3", rd), "アールエムエス は 3")


class MathTypeset(unittest.TestCase):
    """式（props.math）を組版する（math_linear・2026-12-05 研究の説明の作法: 式は数式の組版で）。"""

    def test_parse_and_html(self):
        import math_linear as m
        self.assertEqual(m.parse("V^2")[0], ("sup", ("atom", "V"), ("atom", "2")))
        self.assertEqual(m.parse("(a+b)/c")[0][0], "frac")
        self.assertEqual(m.parse("\\tau_D")[0], ("sub", ("atom", "τ"), ("atom", "D")))
        h = m.to_html("R = 1/2 ρ V^2")
        self.assertIn('<span class="mth-f"><span>1</span><span>2</span></span>', h)
        self.assertIn("<sup>2</sup>", h)
        self.assertFalse(m.has_structure("R = a b"))

    def test_omml_well_formed(self):
        import math_linear as m
        from xml.dom import minidom
        x = m.to_omml("C_W(F_n)^2 + \\frac{L}{R} + \\sqrt{x}", '<a:rPr lang="en-US"/>')
        doc = minidom.parseString('<m:oMath xmlns:m="M" xmlns:a="A">' + x + "</m:oMath>")
        tags = {e.tagName for e in doc.getElementsByTagName("*")}
        self.assertTrue({"m:sSub", "m:sSup", "m:f", "m:rad", "m:d"} <= tags)
        self.assertIn('i="1"', x)   # 変数は斜体


class Aite(unittest.TestCase):
    """合いの手（RESEARCH.md §2）: 全体の構成図（props.map）を、章の頭に章の focus だけ強調して置く。"""

    def deck(self):
        raw = deck_model.load_json(SAMPLE)
        ns = {n["id"]: n for n in deck_model.raw_nodes(raw)}
        chs = [n for n in ns.values() if (n.get("props") or {}).get("kind") == "chapter"]
        fig = next(n for n in ns.values() if (n.get("props") or {}).get("kind") == "figure")
        fig["props"].update({"part": "chevron_steps", "data": {"steps": [{"label": "背景"}, {"label": "方法"}]}, "map": True})
        return raw, chs, fig

    def test_inserted_at_chapter_head(self):
        raw, chs, fig = self.deck()
        chs[2]["props"]["focus"] = 1
        plan = deck_model.plan(raw, deck_model.load_type("research"))
        ids = [s["node"]["id"] for s in plan["slides"]]
        i = ids.index(f"{chs[2]['id']}__aite")
        self.assertEqual(plan["slides"][i]["chapter"]["id"], chs[2]["id"])
        self.assertEqual(plan["slides"][i]["figures"][0]["props"]["data"]["focus"], 1)
        self.assertEqual([s["no"] for s in plan["slides"]], list(range(1, len(ids) + 1)))
        self.assertTrue(fig["props"]["map"])   # 正本は書き換えない
        _, html = build_variant(lambda r: r.update(raw))
        self.assertIn("cv-focus", html["present.html"])

    def test_warns_bad_focus(self):
        raw, chs, fig = self.deck()
        chs[2]["props"]["focus"] = 5
        plan = deck_model.plan(raw, deck_model.load_type("research"))
        self.assertTrue([w for w in plan["warnings"] if w["code"] == "W_AITE"])
        self.assertFalse([s for s in plan["slides"] if s.get("aite")])


class TestSubprocessEncoding(unittest.TestCase):
    """子の出力を文字で読むときは UTF-8 を明示する（Windows の既定 CP932 で日本語が読めず落ちた・2026-12-22 別 PC の報告）"""
    def test_text_has_encoding(self):
        bad = []
        for f in DOCS.parent.rglob("*.py"):
            for i, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
                if "text=True" in line and "encoding=" not in line:
                    bad.append(f"{f.relative_to(DOCS.parent)}:{i}")
        self.assertEqual(bad, [], 'subprocess の text=True には encoding="utf-8", errors="replace" を付ける')


if __name__ == "__main__":
    unittest.main(verbosity=2)
