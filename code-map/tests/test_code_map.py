"""code-map の検査。4 言語の架空サンプル（cart → price の同じ筋書き）が同じ形の graph になることを確かめる。

  python3 tools/tazuna/code-map/tests/test_code_map.py
どの言語も Python 標準だけで読むので、追加の導入なしで全部走る。
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOOL = HERE.parent / "code_map.py"
sys.path.insert(0, str(HERE.parent))

from codemap.adapters import ALL  # noqa: E402

# 4 言語に共通の芯: add → sum → total → round_price（モジュールをまたぐ呼び出しを含む）
CORE_CALLS = {("add", "sum"), ("sum", "total"), ("total", "round_price")}


def build(sample: str, **rules) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        r = {"visibility": "private", "root": str(HERE / "samples" / sample), "out": f"{tmp}/g.json", "exclude": []}
        r.update(rules)
        rp = Path(tmp) / "rules.json"
        rp.write_text(json.dumps(r))
        res = subprocess.run([sys.executable, str(TOOL), "build", "--rules", str(rp)], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if res.returncode != 0:
            raise AssertionError(res.stderr)
        return json.loads(Path(f"{tmp}/g.json").read_text())


def short(i: str) -> str:
    return i.split("#")[-1].split(".")[-1]


def edges(g: dict, rel: str) -> set:
    return {(short(e["from"]), short(e["to"])) for e in g["graph"]["edges"] if e["rel"] == rel}


class Contract(unittest.TestCase):
    """どの言語でも守る形（GRAPH_CONTRACT 準拠・言語に依らない）。"""

    def check_common(self, g: dict, lang: str):
        nodes = g["graph"]["nodes"]
        ids = {n["id"] for n in nodes}
        self.assertEqual(g["project"]["visibility"], "private")
        self.assertEqual(len(ids), len(nodes), "id が重複している")
        self.assertFalse(any(":" in i for i in ids), "id に ':' は使えない（GRAPH_CONTRACT §1）")
        for n in nodes:
            if "parent" in n:
                self.assertIn(n["parent"], ids, f"親が無い: {n['id']}")
                self.assertIn(f"contains~{n['parent']}~{n['id']}", {e["id"] for e in g["graph"]["edges"]})
        for e in g["graph"]["edges"]:
            self.assertIn(e["from"], ids)
            self.assertIn(e["to"], ids)
        self.assertTrue(all(n["props"]["lang"] == lang for n in nodes if n["type"] in ("module", "function")))
        self.assertTrue(CORE_CALLS <= edges(g, "calls"), edges(g, "calls"))
        self.assertTrue(all("preview" not in n.get("props", {}) for n in nodes), "本文を図に入れない")
        views = {d["meta"]["id"] for d in g["diagrams"]}
        self.assertTrue({"modules", "calls", "nested"} <= views)
        self.assertNotIn("tree", views, "ディレクトリは左の MODEL の木と同じなので作らない")

    def test_python(self):
        g = build("py")
        self.check_common(g, "python")
        self.assertIn(("cart.py", "price.py"), {(e["from"].split("/")[-1], e["to"].split("/")[-1])
                                                for e in g["graph"]["edges"] if e["rel"] == "imports"})
        self.assertIn(("Cart", "Base"), edges(g, "generalizes"))
        self.assertIn(("checkout", "__init__"), edges(g, "calls"), "クラスを呼ぶとコンストラクタへ")
        total = next(n for n in g["graph"]["nodes"] if n["id"].endswith("price.py#total"))
        self.assertEqual(total["props"]["description"], "Sum of item prices.")
        self.assertEqual(total["props"]["descriptionSource"], "source")

    def test_c(self):
        g = build("c")
        self.check_common(g, "c")
        self.assertIn(("cart.c", "price.h"), {(e["from"].split("/")[-1], e["to"].split("/")[-1]) for e in g["graph"]["edges"] if e["rel"] == "imports"})
        total = next(n for n in g["graph"]["nodes"] if n["id"].endswith("price.c#total"))
        self.assertEqual(total["props"]["description"], "Sum of item prices.")

    def test_javascript(self):
        g = build("js")
        self.check_common(g, "javascript")
        self.assertIn(("Cart", "Base"), edges(g, "generalizes"))
        self.assertIn(("checkout", "constructor"), edges(g, "calls"), "new Cart() はコンストラクタへ")
        total = next(n for n in g["graph"]["nodes"] if n["id"].endswith("price.mjs#total"))
        self.assertEqual(total["props"]["description"], "Sum of item prices.")

    def test_vba(self):
        g = build("vba")
        self.check_common(g, "vba")
        self.assertIn(("checkout", "Class_Initialize"), edges(g, "calls"), "New Cart はコンストラクタへ")
        cls = [n for n in g["graph"]["nodes"] if "class" in n.get("tags", [])]
        self.assertEqual([n["name"] for n in cls], ["Cart"], ".cls はファイル全体を 1 クラスに")


class Solver(unittest.TestCase):
    """第 2 段: 要所（markers）・種類の判定・フローチャート。架空の熱伝導ソルバで確かめる。"""

    def test_markers(self):
        g = build("solver")
        roles = {}
        for n in g["graph"]["nodes"]:
            for m in n.get("props", {}).get("markers", []):
                roles.setdefault(m["role"], []).append((short(n["id"]), m))
        self.assertEqual({k for k, _ in roles["mesh"]}, {"make_grid"})
        self.assertIn("assemble_matrix", {k for k, _ in roles["discretize"]})
        self.assertEqual([k for k, _ in roles["solve"]], ["run"])
        conv = roles["convergence"][0][1]
        self.assertEqual((conv["detail"], conv["threshold"]), ("err < TOL", "TOL = 1e-06"))
        self.assertIn("loopLine", conv)

    def test_classify(self):
        sys.path.insert(0, str(HERE.parent))
        from code_map import scan
        from codemap.classify import classify
        files, *_ = scan(HERE / "samples" / "solver", [], log=lambda m: None)
        self.assertEqual(classify(files)[0]["kind"], "numerical_solver")
        files, *_ = scan(HERE / "samples" / "vba", [], log=lambda m: None)
        self.assertEqual(classify(files)[0]["kind"], "office_macro")

    def test_classify_writes_proposal(self):
        with tempfile.TemporaryDirectory() as tmp:
            rp = Path(tmp) / "r.json"
            rp.write_text(json.dumps({"visibility": "private", "root": str(HERE / "samples" / "solver"),
                                      "overlay": "ov.json", "exclude": []}))
            (Path(tmp) / "ov.proposals.json").write_text(json.dumps({"proposals": [{"id": "keep", "ops": []}]}))
            subprocess.run([sys.executable, str(TOOL), "classify", "--rules", str(rp)], check=True, capture_output=True)
            props = json.loads((Path(tmp) / "ov.proposals.json").read_text())["proposals"]
        self.assertEqual([p["id"] for p in props], ["keep", "P-kind-1"], "他の提案は残し、同じ id だけ差し替える")
        self.assertEqual(props[1]["ops"][0]["props"]["codeKind"], "numerical_solver")

    def test_flowchart(self):
        g = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]})
        view = next(d for d in g["diagrams"] if d["meta"]["id"] == "flowchart")
        self.assertEqual(view["layout"], {"algorithm": "layered", "direction": "TB", "columns": "auto"})
        self.assertFalse(any("x" in n or "y" in n for n in view["nodes"]), "座標は図エンジンの layered が決める（§67・§69）")
        ids = [n["id"] for n in view["nodes"]]
        self.assertEqual(ids, sorted(ids), "閉路を流れ順に切らせるため id は流れ順の連番")
        ent = {n["id"]: n["entityId"] for n in view["nodes"]}
        gnodes = {n["id"]: n for n in g["graph"]["nodes"]}
        names = {i: gnodes[ent[i]] for i in ids}
        dec = next(i for i in ids if names[i]["type"] == "diamond")
        self.assertEqual(names[dec]["name"], "err < TOL ?")
        self.assertEqual(names[dec]["props"]["roles"], ["convergence"])
        dnode = next(n for n in view["nodes"] if n["id"] == dec)
        self.assertEqual(dnode["tags"], ["key:convergence"], "要所の箱は tag だけ持ち、見た目は tagStyles から")
        self.assertNotIn("style", dnode, "style を書くと人の手置きと見なされ tagStyles が当たらない")
        self.assertEqual(g["project"]["tagStyles"]["key:convergence"]["style"]["fill"], "#fff7ed")
        self.assertEqual(list(g["project"]["tagStyles"]), ["key:mesh", "key:discretize", "key:solve", "key:convergence"])
        self.assertFalse(any(gr["label"] == "凡例" for gr in view["groups"]), "凡例は手で描かない（図エンジン §65）")
        back = [e for e in view["edges"] if e.get("line") == "dashed"]
        self.assertEqual(len(back), 1)
        self.assertTrue(back[0]["from"].endswith(":r") and back[0]["to"].endswith(":r"), "戻り線は右ポート同士")
        self.assertEqual(back[0]["label"], "no")
        self.assertNotIn("waypoints", back[0], "戻り線の通り道は図エンジンが決める")
        loop = next(gr for gr in view["groups"] if gr["label"].startswith("while"))
        self.assertIn(dec, loop["members"])
        solve = [names[i] for i in ids if "solve" in names[i]["props"].get("roles", []) and "symbol" in names[i]["props"]]
        self.assertEqual(len(solve), 1)
        self.assertEqual(solve[0]["props"]["line"], 26)
        self.assertFalse(any(names[i]["type"] == "note" for i in ids), "収束判定がある図には「収束判定なし」の注記を出さない")
        self.assertIn("verbose ?", [names[i]["name"] for i in ids])

    def test_columns(self):
        """列の折り返しは図エンジン（§69）。道具は列の数と、入口の関数の見出しの breakBefore だけを書く。"""
        g = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"], "columns": 2})
        view = next(d for d in g["diagrams"] if d["meta"]["id"] == "flowchart")
        self.assertEqual(view["layout"]["columns"], 2)
        gnodes = {n["id"]: n for n in g["graph"]["nodes"]}
        self.assertFalse(any(gnodes[n["entityId"]]["type"] == "circle" for n in view["nodes"]), "①② の印は図エンジンの派生")
        heads = [n for n in view["nodes"] if n.get("breakBefore")]
        self.assertEqual([gnodes[n["entityId"]]["name"] for n in heads], ["run"])
        self.assertTrue(all(gr["kind"] == "container" for gr in view["groups"]), "ループの枠は container")

    def test_hide_if_keeps_entity_ids(self):
        cfg = {"entries": ["solver/heat/solver.py#run"]}
        a = build("solver", flowchart=cfg)
        b = build("solver", flowchart={**cfg, "hide_if": ["^verbose$"]})
        ents = lambda g: {n["entityId"]: g["graph"]["nodes"][[x["id"] for x in g["graph"]["nodes"]].index(n["entityId"])]["name"]
                          for n in next(d for d in g["diagrams"] if d["meta"]["id"] == "flowchart")["nodes"]}
        ea, eb = ents(a), ents(b)
        self.assertNotIn("verbose ?", eb.values(), "hide_if に合う分岐は主図から外れる")
        self.assertIn("report", " ".join(ea.values()))
        self.assertNotIn("report", " ".join(eb.values()), "外した分岐の中（yes 側）も出ない")
        shared = set(ea) & set(eb)
        self.assertTrue(len(shared) >= len(eb) - 1, "分岐を外しても他の箱の graph id は変わらない（人が採った名前がずれない）")


class Interface(unittest.TestCase):
    """インターフェース図: 入口の引数・定数・戻り値から抜き、区分ごとに置く。"""

    def test_solver_interface(self):
        g = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]})
        items = {n["name"]: n for n in g["graph"]["nodes"] if "interface" in n.get("tags", [])}
        self.assertEqual(items["n"]["props"]["category"], "case", "1 ケース分の入口の引数は入力ケース")
        self.assertEqual(items["verbose = False"]["props"]["category"], "numerics")
        tol = items["TOL = 1e-06"]
        self.assertEqual((tol["props"]["category"], tol["props"]["line"]), ("numerics", 6))
        view = next(d for d in g["diagrams"] if d["meta"]["id"] == "interface")
        self.assertEqual(view["layout"]["algorithm"], "layered", "位置は図エンジン（§86）")
        self.assertTrue(view["layout"]["groupBlocks"])
        self.assertFalse(any("x" in n or "y" in n for n in view["nodes"]), "座標を書かない")
        self.assertIn("if~model", {n["id"] for n in view["nodes"]})
        bands = {gr["id"]: gr.get("band") for gr in view["groups"]}
        self.assertEqual(bands.get("if~g~case"), "left", "入力は左の帯")
        self.assertNotIn("if~g~views", bands, "図を開くボタンは枠でなくモデルの中（§89）")
        self.assertTrue(all(n.get("inside") == "if~model" for n in view["nodes"] if n["id"] in ("if~map", "if~structure", "if~flow", "if~code")))
        cats = [gr["id"] for gr in view["groups"]]
        self.assertLess(cats.index("if~g~case"), cats.index("if~g~design") if "if~g~design" in cats else len(cats), "区分の順のまま")
        labels = {gr["label"] for gr in view["groups"]}
        self.assertTrue({"入力（解析ケース） / Input (case)", "数値パラメータ（ソルバの設定） / Numerical parameters (solver settings)"} <= labels)
        # モデル概要のどの箱にも説明がある（右ペーン・ホバーが空にならない）
        ents = {n["id"]: n for n in g["graph"]["nodes"]}
        empty = [v["id"] for v in view["nodes"] if not ents.get(v.get("entityId", v["id"]), {}).get("props", {}).get("description")]
        self.assertEqual(empty, [], "説明の無い箱")
        self.assertIn("区分: 数値パラメータ", tol["props"]["description"])
        self.assertIn("solver.py:6", tol["props"]["description"])

    def test_unjudged_meaning_label(self):
        from codemap.interface import view
        def item(i, **p):
            return {"id": i, "name": i, "tags": ["interface"], "props": {"category": "case", **p}}
        cats = [["case", "入力", "left"]]
        labels = lambda items: {n["id"]: n["label"]
                                for n in view({"graph": {"nodes": items}}, cats, "t", "m")["nodes"] if "label" in n}
        self.assertEqual(labels([item("a"), item("b")])["a"], "a", "意味づけ前は空欄のまま")
        got = labels([item("a", meaning="長さ"), item("b"), item("c", implicit=True)])
        self.assertEqual(got["b"], "意味未確定\nb")
        self.assertEqual(got["c"], "c", "暗黙の前提には付けない")

    def test_forwarded_kwargs_and_outputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            pkg = Path(tmp) / "m"
            pkg.mkdir()
            (pkg / "__init__.py").write_text("")
            (pkg / "core.py").write_text(
                "import numpy as np\nRHO = 1025.0\n\n"
                "def make(n, **kw):\n    return grid(n, spacing=1.0, **kw)\n\n"
                "def grid(n, spacing=0.5, ratio=1.2, layers=3):\n    return n\n\n"
                "def solve(case, speed=2.0):\n    out = post(case)\n    out.update(extra=1)\n    return out\n\n"
                "def post(case):\n    force = np.zeros((3, 6))\n    return dict(force=force, speed=0, mass=case)\n")
            rp = Path(tmp) / "r.json"
            rp.write_text(json.dumps({"visibility": "private", "root": str(pkg), "out": f"{tmp}/g.json", "exclude": [],
                                      "interface": {"entries": ["m/core.py#make", "m/core.py#solve"]}}))
            subprocess.run([sys.executable, str(TOOL), "build", "--rules", str(rp)], check=True, capture_output=True)
            g = json.loads(Path(f"{tmp}/g.json").read_text())
        items = {n["name"]: n["props"]["category"] for n in g["graph"]["nodes"] if "interface" in n.get("tags", [])}
        self.assertIn("ratio = 1.2", items, "**kw で渡す先の既定値つき引数も入る")
        self.assertNotIn("spacing = 0.5", items, "呼び出しで明示して渡す引数は入れない")
        self.assertEqual(items["RHO = 1025.0"], "environment")
        self.assertEqual(items["force (3, 6)"], "outputs", "戻り値を作った関数の dict のキーと配列の形")
        self.assertIn("extra", items)
        self.assertNotIn("speed", items, "入力をそのまま返すキーは出力に入れない")


    def test_drill_only_output(self):
        """人が showIn: "drill" と決めた出力は、インターフェース図から消え、読む関数の掘り下げ図に入力として出る。"""
        with tempfile.TemporaryDirectory() as tmp:
            pkg = Path(tmp) / "m"
            pkg.mkdir()
            (pkg / "__init__.py").write_text("")
            (pkg / "core.py").write_text(
                "def solve(case):\n    return dict(force=1, raw=2)\n\n"
                "def extra(out):\n    r = abs(out[\"raw\"])\n    return r * 2\n")
            (Path(tmp) / "ov.json").write_text(json.dumps(
                {"nodes": [{"id": "if~out~raw", "props": {"showIn": "drill"}}]}))
            rp = Path(tmp) / "r.json"
            rp.write_text(json.dumps({"visibility": "private", "root": str(pkg), "out": f"{tmp}/g.json", "exclude": [],
                                      "overlay": f"{tmp}/ov.json",
                                      "flowchart": {"entries": ["m/core.py#solve"], "drill": ["m/core.py#extra"]}}))
            subprocess.run([sys.executable, str(TOOL), "build", "--rules", str(rp)], check=True, capture_output=True)
            g = json.loads(Path(f"{tmp}/g.json").read_text())
        raw = next(n for n in g["graph"]["nodes"] if n["id"] == "if~out~raw")
        self.assertEqual(raw["props"]["readBy"], ["m/core.py#extra:5"], "out[\"raw\"] と読む関数と行")
        views = {d["meta"]["id"]: d for d in g["diagrams"]}
        self.assertNotIn("if~out~raw", {n["id"] for n in views["interface"]["nodes"]})
        self.assertIn("if~out~force", {n["id"] for n in views["interface"]["nodes"]})
        self.assertIn("in~if~out~raw", {n["id"] for n in views["flow~extra"]["nodes"]})

class Robot(unittest.TestCase):
    """組み込み・ロボット（架空の ROS2 版）: 分類・機能ブロック・ノードとトピック・外との出入り。"""

    @classmethod
    def setUpClass(cls):
        cls.g = build("robot")

    def test_kind_and_axes(self):
        from code_map import scan
        from codemap.classify import classify
        from codemap.embedded import classify_axes
        files, *_ = scan(HERE / "samples" / "robot", [], log=lambda m: None)
        self.assertEqual(classify(files)[0]["kind"], "embedded_robotics")
        axes = {k: [v for v, _, _ in hits] for k, hits in classify_axes(files, HERE / "samples" / "robot").items()}
        self.assertEqual(axes["architecture"][0], "ros_nodes")
        self.assertTrue({"perception", "control", "actuation", "communication", "safety"} <= set(axes["function_blocks"]))
        self.assertIn("python_ros", axes["platform"])
        self.assertNotIn("simulink_codegen", axes["platform"], "control_step の _step で誤って当たらない")

    def test_blocks(self):
        blocks = {n["props"]["block"]: n["props"]["rosNodes"] for n in self.g["graph"]["nodes"] if "block" in n.get("tags", [])}
        self.assertEqual(blocks["perception"], ["camera_node", "face_node"])
        self.assertEqual(blocks["control"], ["tracker_node"])
        self.assertEqual(blocks["actuation"], ["motor_node", "tts_node"], "横の段（通信）より流れの段（出力）を主にする")
        self.assertIn("motor_node", blocks["communication"])
        view = next(d for d in self.g["diagrams"] if d["meta"]["id"] == "blocks")
        labels = {e.get("label") for e in view["edges"]}
        self.assertIn("/face_pos", labels)

    def test_ros_graph(self):
        view = next(d for d in self.g["diagrams"] if d["meta"]["id"] == "ros_graph")
        ids = {n["id"] for n in view["nodes"]}
        self.assertTrue({"ros~n~tracker_node", "ros~t~/cmd_vel"} <= ids)
        self.assertIn(("ros~n~tracker_node", "ros~t~/cmd_vel"), {(e["from"], e["to"]) for e in view["edges"]})

    def test_boundary_interface(self):
        items = {n["name"]: n["props"]["category"] for n in self.g["graph"]["nodes"] if "interface" in n.get("tags", [])}
        self.assertEqual(items["/estop  (Bool)"], "sensors_inputs", "外から来るトピックは入力")
        self.assertFalse(any(k.startswith("/image") for k in items), "中のノードどうしのトピックは出さない")
        self.assertEqual(items["カメラ / Camera\ncv2.VideoCapture"], "sensors_inputs")
        self.assertEqual(items["UART（シリアル） / UART (serial)\nserial.Serial"], "actuator_outputs")
        self.assertEqual(items["tracker_node: 10 ms"], "period")
        self.assertEqual(items["kp = 0.8  (tracker_node)"], "parameters")


class Rules(unittest.TestCase):
    def test_refuses_without_visibility(self):
        with tempfile.TemporaryDirectory() as tmp:
            rp = Path(tmp) / "r.json"
            rp.write_text(json.dumps({"root": str(HERE / "samples" / "py"), "out": f"{tmp}/g.json"}))
            res = subprocess.run([sys.executable, str(TOOL), "build", "--rules", str(rp)], capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(res.returncode, 2)
            self.assertFalse(Path(f"{tmp}/g.json").exists())

    def test_exclude(self):
        g = build("py", exclude=["shop/price.py"])
        self.assertFalse(any(n["id"].endswith("price.py") for n in g["graph"]["nodes"]))
        self.assertEqual(g["project"]["coverage"]["filesExcluded"], 1)

    def test_entry_limits_call_view(self):
        g = build("py", entry="py/shop/cart.py#Cart.add")
        view = next(d for d in g["diagrams"] if d["meta"]["id"] == "calls")
        self.assertEqual([short(i) for i in view["select"]["ids"]], ["add", "sum", "round_price", "total"])

    def test_overlay(self):
        with tempfile.TemporaryDirectory() as tmp:
            ov = Path(tmp) / "ov.json"
            ov.write_text(json.dumps({"nodes": [{"id": "flow/a", "type": "block", "name": "A", "tags": ["flow"]},
                                                {"id": "py/shop/price.py#total", "tags": ["stage"]}],
                                      "diagrams": [{"meta": {"id": "flow", "title": "F"}, "select": {"tags": ["flow"]}, "nodes": []}]}))
            g = build("py", overlay=str(ov))
        n = {x["id"]: x for x in g["graph"]["nodes"]}
        self.assertIn("flow/a", n)
        self.assertEqual(n["py/shop/price.py#total"]["tags"], ["stage"])
        self.assertIn("flow", {d["meta"]["id"] for d in g["diagrams"]})

    def test_c_js_need_no_install(self):
        """tree-sitter が入っていない（import すると失敗する）PC でも C・JS を読む。"""
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "tree_sitter.py").write_text("raise ImportError('not installed')\n")
            mixed = Path(tmp) / "mixed"
            mixed.mkdir()
            for src in ("py/shop/price.py", "c/price.c", "js/price.mjs", "vba/Price.bas"):
                (mixed / Path(src).name).write_bytes((HERE / "samples" / src).read_bytes())
            rp = Path(tmp) / "r.json"
            rp.write_text(json.dumps({"visibility": "private", "root": str(mixed), "out": f"{tmp}/g.json", "exclude": []}))
            env = {**__import__("os").environ, "PYTHONPATH": tmp}
            res = subprocess.run([sys.executable, str(TOOL), "build", "--rules", str(rp)], capture_output=True, text=True, encoding="utf-8", errors="replace", env=env)
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertNotIn("を飛ばした", res.stderr)
            self.assertNotIn("pip install", res.stderr)
            g = json.loads(Path(f"{tmp}/g.json").read_text())
        langs = {n["props"]["lang"] for n in g["graph"]["nodes"] if n["type"] == "module"}
        self.assertEqual(langs, {"python", "c", "javascript", "vba"})

    def test_tricky_syntax(self):
        """読みにくい書き方: コメント・文字列・正規表現の中の括弧、複数行の宣言、#ifdef、export default、アロー関数、テンプレート文字列。"""
        from codemap.adapters import CAdapter, JsAdapter
        tricky = HERE / "samples" / "tricky"

        def read(ad, name):
            f = ad.scan(tricky / name, f"tricky/{name}", f"tricky/{name}")
            syms = {x.id.split("#")[1]: x for x in f.symbols}
            calls = {(c.caller.split("#")[-1], c.name, c.qualifier) for c in f.calls}
            return f, syms, calls

        f, syms, calls = read(CAdapter(), "tricky.c")
        self.assertEqual(set(syms), {"add_values", "helper"}, "struct・#define・文字列の中は関数にしない")
        self.assertEqual((syms["add_values"].line, syms["add_values"].doc), (12, "Add two values."), "複数行の宣言は型の行から")
        self.assertEqual(calls, {("add_values", "helper", None), ("add_values", "SQUARE", None),
                                 ("add_values", "method", "<expr>"), ("add_values", "fn", "<expr>"),
                                 ("helper", "printf", None)}, "コメント・文字列の中の f( と sizeof は呼び出しにしない")
        self.assertEqual([i.spec for i in f.imports], ["price.h"], "#include <...> は外部")

        f, syms, calls = read(JsAdapter(), "tricky.mjs")
        self.assertEqual(set(syms), {"main", "twice", "method", "A", "A.load", "A.size", "later"})
        self.assertEqual(syms["main"].doc, "Doubles.", "export default の前のコメント")
        self.assertEqual(syms["A"].kind, "class")
        self.assertEqual(calls, {("tricky/tricky.mjs", "inner", None), ("main", "go", "ns"), ("main", "then", "<expr>"),
                                 ("twice", "helper", None), ("method", "k", "this"), ("A.load", "load", "<expr>"),
                                 ("A.size", "count", None), ("later", "run", None)},
                         "テンプレートの ${} の中は読む。コメント・文字列・正規表現の中は読まない。複数行のアロー関数")
        self.assertEqual([(i.spec, i.names, i.alias) for i in f.imports],
                         [("./lib.mjs", [("default", "Default"), ("a", "a"), ("b", "c")], None), ("./ns.mjs", [], "ns")])
        self.assertEqual([(b.name, b.qualifier) for b in f.bases], [("Base", "ns")])

    def test_overview_map(self):
        """全体地図: ファイルを層の帯に。規則で下書きし、overlay の層が勝つ（codemap/layers.py）。"""
        g = build("py")
        views = {d["meta"]["id"]: d for d in g["diagrams"]}
        ov = views["overview"]
        self.assertEqual(ov["select"]["layerBy"], "tag:layer:")
        self.assertTrue(ov["select"]["lift"], "箱はファイル。開くと中の関数")
        mods = {n["id"]: n for n in g["graph"]["nodes"] if n["type"] == "module"}
        self.assertEqual(set(ov["select"]["ids"]), set(mods))
        for n in mods.values():
            self.assertEqual(n["props"]["layerSource"], "rule")
            self.assertIn(f"layer:{n['props']['layer']}", n["tags"])
        layer = {k.split("/")[-1]: n["props"]["layer"] for k, n in mods.items()}
        self.assertEqual(layer["cart.py"], "entry", "呼ぶだけ → 入口")
        self.assertEqual(layer["price.py"], "data", "呼ばれるだけ → 物性・道具")
        self.assertEqual([l["id"] for l in sorted(ov["layers"], key=lambda l: -l["z"])][0], "entry", "入口が上の帯")
        with tempfile.TemporaryDirectory() as tmp:
            price = next(k for k in mods if k.endswith("price.py"))
            ov_path = Path(tmp) / "overlay.json"
            ov_path.write_text(json.dumps({"nodes": [{"id": price, "props": {"layer": "core", "reason": "人が決めた"}}]}))
            g2 = build("py", overlay=str(ov_path))
        p = next(n for n in g2["graph"]["nodes"] if n["id"] == price)["props"]
        self.assertEqual((p["layer"], p["layerSource"]), ("core", "overlay"), "人が ✓ した層が勝つ")

    def test_impact(self):
        """影響範囲: 変えた行 → 関数 → 呼び出し元を逆向きに 2 段（codemap/impact.py）。"""
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "repo" / "shop"
            src.mkdir(parents=True)
            for f in (HERE / "samples" / "py" / "shop").glob("*.py"):
                (src / f.name).write_bytes(f.read_bytes())
            git = lambda *a: subprocess.run(["git", "-C", str(src.parent), *a], check=True, capture_output=True)
            git("init", "-q")
            git("add", ".")
            git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base")
            price = src / "price.py"
            lines = price.read_text().splitlines()
            at = next(i for i, l in enumerate(lines) if l.startswith("def round_price")) + 1
            lines.insert(at + 1, "    x = x + 0  # 変えた行")
            price.write_text("\n".join(lines) + "\n")
            rp = Path(tmp) / "r.json"
            rp.write_text(json.dumps({"visibility": "private", "root": str(src), "out": f"{tmp}/g.json", "exclude": []}))
            res = subprocess.run([sys.executable, str(TOOL), "impact", "--rules", str(rp), "--base", "HEAD"],
                                 capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(res.returncode, 0, res.stderr)
            g = json.loads(Path(f"{tmp}/g.impact.json").read_text())
            self.assertIn("変えた関数 1", res.stdout)
        tags = {n["id"].split("/", 1)[-1]: n.get("tags", []) for n in g["graph"]["nodes"]}
        self.assertIn("impact:changed", tags["price.py#round_price"])
        self.assertIn("impact:affected", tags["price.py#total"], "1 段")
        affected = {k for k, t in tags.items() if "impact:affected" in t and "#" in k}
        depth = {n["id"]: n["props"]["impact"].get("depth") for n in g["graph"]["nodes"]
                 if "#" in n["id"] and "impact" in n.get("props", {})}
        self.assertEqual(max(d for d in depth.values() if d), 2, "既定は 2 段まで")
        self.assertTrue(affected, "呼び出し元がある")
        self.assertIn("impact:changed", tags["price.py"], "ファイルの箱も強調（全体地図・関数構成）")
        self.assertIn("impact:changed", g["project"]["tagStyles"])
        views = {d["meta"]["id"]: d for d in g["diagrams"]}
        self.assertEqual(g["project"]["entry"], "impact")
        self.assertIn("shop/price.py#round_price", views["impact"]["select"]["ids"])

    def test_tour(self):
        """読む順番: 図の木の順に図と箱を案内する（codemap/tour.py・project.tours）。"""
        g = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]})
        tours = g["project"]["tours"]
        self.assertEqual([t["id"] for t in tours], ["tour~main", "tour~structure", "tour~calc"], "目的別に 3 本")
        self.assertTrue(all(" / " in t["name"] for t in tours), "名前は日英併記")
        by = {t["id"]: [s["view"] for s in t["steps"]] for t in tours}
        self.assertIn("overview", by["tour~structure"])
        self.assertNotIn("flowchart", by["tour~structure"], "構成をつかむは計算の流れに入らない")
        self.assertNotIn("overview", by["tour~calc"], "計算を追うは全体地図に入らない")
        self.assertIn("flowchart", by["tour~calc"])
        steps = tours[0]["steps"]
        views = {d["meta"]["id"]: d for d in g["diagrams"]}
        self.assertEqual(steps[0], {"view": "interface", "focus": "if~model"}, "はじめはモデルの箱")
        self.assertTrue(all(s["view"] in views for s in steps))
        order = [s["view"] for s in steps]
        self.assertLess(order.index("overview"), order.index("modules"), "全体地図 → 構成")
        self.assertLess(order.index("modules"), order.index("flowchart"), "構成 → フロー")
        self.assertFalse(any(v.startswith("flow~") for v in order), "掘り下げ図は案内しない")
        with tempfile.TemporaryDirectory() as tmp:
            ov = Path(tmp) / "overlay.json"
            ov.write_text(json.dumps({"nodes": [
                {"id": "if~model", "props": {"tourNote": "まず何を入れて何が出るか", "tourSay": "まず、何を入れて何が出るか"}},
                {"id": "if~map", "props": {"tourOpenNote": "全体地図", "tourOpenSays": {"tour~main": "ぜんたいちず"}}}]}))
            g2 = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]}, overlay=str(ov))
        s2 = g2["project"]["tours"][0]["steps"]
        self.assertEqual(s2[0]["note"], "まず何を入れて何が出るか", "人が ✓ した説明が入る")
        self.assertEqual(s2[0]["say"], "まず、何を入れて何が出るか", "読み上げの文（§95）")
        opened = next(s for s in s2 if s["view"] == "overview")
        self.assertEqual((opened.get("note"), opened.get("say")), ("全体地図", "ぜんたいちず"), "開いた先の図は開いた箱の tourOpen*")

    def test_box_description_shared_with_tour(self):
        """箱の説明は 1 つ（description＋say）。ツアーは tourNote が無ければそれを使う（codemap/boxdesc.py）。"""
        with tempfile.TemporaryDirectory() as tmp:
            ov = Path(tmp) / "overlay.json"
            ov.write_text(json.dumps({"nodes": [
                {"id": "if~model", "props": {"description": "熱を解くプログラム。", "say": "熱を解くプログラムです。"}}]}))
            g = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]}, overlay=str(ov))
        s0 = g["project"]["tours"][0]["steps"][0]
        self.assertEqual((s0.get("note"), s0.get("say")), ("熱を解くプログラム。", "熱を解くプログラムです。"))
        g0 = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]})
        self.assertNotIn("note", g0["project"]["tours"][0]["steps"][0], "say の無い説明（自動の下書き）はツアーに出さない")

    def test_line_end(self):
        """箱に終わりの行 props.lineEnd（Python は ast の end_lineno。コードの行から箱を引く連動表示のため）。"""
        g = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]})
        fn = [n for n in g["graph"]["nodes"] if n.get("type") == "function" and "lineEnd" in n.get("props", {})]
        self.assertTrue(fn, "関数に lineEnd")
        self.assertTrue(all(n["props"]["lineEnd"] > n["props"]["line"] for n in fn))
        fc = [n for n in g["graph"]["nodes"] if n["id"].startswith("fc~") and "lineEnd" in n.get("props", {})]
        self.assertTrue(all(n["props"]["lineEnd"] > n["props"]["line"] for n in fc))

    def test_box_facts_and_lint(self):
        """facts は図に出る箱ごとの事実と型、lint は型に合わない説明を見つける。"""
        from codemap import boxdesc
        g = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]})
        fx = boxdesc.facts(g)
        kinds = {f["kind"] for f in fx}
        self.assertTrue({"model", "step", "input"} <= kinds, kinds)
        self.assertTrue(all(f["template"] for f in fx if f["kind"] in boxdesc.TEMPLATES))
        mod = dict(next(f for f in fx if f["kind"] == "step" and f.get("symbol")), kind="function")
        mod["name"] = mod["symbol"].split("#")[-1]
        step = next(f for f in fx if f["kind"] == "step")
        self.assertEqual(boxdesc.lint("温度を更新する。", "温度を更新します。", step), [], "流れの箱は名前を強いない")
        good = boxdesc.lint(f"{mod['name']} は温度を解く。", "温度を解きます。", mod)
        self.assertEqual(good, [])
        bad = boxdesc.lint("ボタンを押すと下の図が開く。", "メッシュ_ハル（mesh）です", mod)
        self.assertTrue(any("操作" in b for b in bad))
        self.assertTrue(any("コードの名前" in b for b in bad))
        self.assertTrue(any("say に" in b for b in bad))
        self.assertTrue(any("say が無い" in b for b in boxdesc.lint("温度を解く。", None, None)))

    def test_view_order_and_captions(self):
        """図は「概要 → 構成 / フロー → ソースの行」の木に並ぶ（codemap/views.py）。"""
        g = build("solver", flowchart={"entries": ["solver/heat/solver.py#run"]})
        views = {d["meta"]["id"]: d for d in g["diagrams"]}
        ids = list(views)
        self.assertEqual(ids[0], "interface", "概要が先頭")
        self.assertEqual(g["project"]["entry"], "interface")
        self.assertEqual(views["interface"]["meta"]["title"], "モデル概要 / Model overview")
        self.assertEqual(views["modules"]["meta"]["title"], "モジュール構成 / Module structure")
        self.assertEqual(views["nested"]["meta"]["title"], "関数構成 / Function structure")
        self.assertLess(ids.index("modules"), ids.index("flowchart"), "構成 → フローの順")
        self.assertNotIn("calls", views, "フローチャートがあれば呼び出し関係は作らない")
        heads = {n["id"]: n.get("link") for n in views["interface"]["nodes"] if n.get("link")}
        heads = dict(list(heads.items())[:3])
        self.assertEqual(heads, {"if~map": "overview", "if~structure": "modules", "if~code": "flowchart"},
                         "概要の先頭に全体地図・構成・コードの流れの箱（計算フローは段があるとき）")
        self.assertTrue(any(n.get("link") == "nested" for n in views["modules"]["nodes"]), "モジュール構成 → 関数構成")
        from codemap.views import japanese_only
        self.assertEqual(japanese_only(g), [], "道具が付ける名前は日英併記（日本語だけの名前を作らない）")
        self.assertTrue(all(d["meta"].get("caption") for d in g["diagrams"]), "どの図にも 1 行の説明")

    def test_same_rules_for_every_sample(self):
        """どの題材でも同じ表記と見た目が出る（題材ごとの設定なしで）"""
        from codemap.views import japanese_only
        for sample in ["py", "c", "js", "vba", "solver", "robot"]:
            with self.subTest(sample=sample):
                g = build(sample)
                views = {d["meta"]["id"]: d for d in g["diagrams"]}
                self.assertEqual(japanese_only(g), [], "日本語だけの名前を作らない")
                for d in g["diagrams"]:
                    t = d["meta"].get("title", "")
                    self.assertIn(" / ", t, f"図の名前は日英併記: {t}")
                if "modules" in views and views["modules"].get("groups"):
                    self.assertTrue(views["modules"]["layout"].get("alignFrames"), "枠の幅をそろえる")
                if "nested" in views:
                    self.assertEqual(views["nested"]["layout"].get("liftLabel"), "count", "呼び出しは ×N")
                only = {n["id"] for n in g["graph"]["nodes"] if "view-only" in n.get("tags", [])}
                self.assertFalse(any(n.get("type") in ("folder", "file") for n in g["graph"]["nodes"] if n["id"] in only),
                                 "MODEL の木は本物のフォルダとファイル（図だけの箱に印）")
                self.assertTrue(all(i in only for i in (n["id"] for n in g["graph"]["nodes"]) if i.startswith(("if~", "fc~"))))
                self.assertFalse(any(n["id"].startswith("more~") for n in g["graph"]["nodes"]), "浮いた掘り下げの箱は作らない")

    def test_module_groups(self):
        with tempfile.TemporaryDirectory() as tmp:
            ov = Path(tmp) / "ov.json"
            ov.write_text(json.dumps({"nodes": [
                {"id": "mgrp~core", "type": "block", "name": "本体", "tags": ["module-group"],
                 "props": {"description": "計算する", "order": 0, "nameEn": "Core"}},
                {"id": "solver/heat/solver.py", "props": {"group": "core"}}]}))
            g = build("solver", overlay=str(ov))
        v = next(d for d in g["diagrams"] if d["meta"]["id"] == "modules")
        self.assertEqual(v["layout"], {"algorithm": "layered", "direction": "TB", "groupBlocks": True, "alignFrames": True, "sizing": "importance"})
        self.assertFalse(any("x" in n for n in v["nodes"]), "座標を書かない（§86）")
        self.assertEqual(v["groups"][0]["label"], "本体 / Core — 計算する")
        self.assertIn("solver/heat/solver.py", v["groups"][0]["members"])
        box = next(n for n in v["nodes"] if n["id"] == "solver/heat/solver.py")
        self.assertEqual(len(box["label"].split("\n")), 2, "箱の 2 行目は層（全体地図を兼ねる）")
        self.assertNotIn("overview", {d["meta"]["id"] for d in g["diagrams"]}, "グループがあれば全体地図は作らない（構成図に統合）")
        with tempfile.TemporaryDirectory() as tmp:
            ov = Path(tmp) / "ov.json"
            ov.write_text(json.dumps({"nodes": [
                {"id": "mgrp~core", "type": "block", "name": "本体", "tags": ["module-group"], "props": {"nameEn": "Core"}},
                {"id": "solver/heat/solver.py", "props": {"group": "core", "importance": 3}}]}))
            g3 = build("solver", overlay=str(ov))
        m = next(n for n in next(d for d in g3["diagrams"] if d["meta"]["id"] == "modules")["nodes"] if n["id"] == "solver/heat/solver.py")
        self.assertEqual(next(d for d in g3["diagrams"] if d["meta"]["id"] == "modules")["layout"]["sizing"], "importance",
                         "箱と字の大きさは重要度ごとに図エンジンがそろえる（§102）")
        self.assertEqual(next(n for n in g3["graph"]["nodes"] if n["id"] == "solver/heat/solver.py")["importance"], 3)
        f = next(d for d in g["diagrams"] if d["meta"]["id"] == "nested")
        self.assertEqual(f["select"]["rels"], ["calls"])
        self.assertTrue(f["select"]["lift"] and f["layout"]["groupBlocks"] and f["layout"]["quietEdges"])
        self.assertEqual(f["layout"]["direction"], "LR", "呼ぶ側が左（§76）")
        self.assertEqual(f["groups"][0]["label"], "本体 / Core", "枠の名前は名前だけ（説明は入れない）")

    def test_embed_source(self):
        g = build("solver", embed_source=True, flowchart={"entries": ["solver/heat/solver.py#run"]})
        run = next(n for n in g["graph"]["nodes"] if n["id"] == "solver/heat/solver.py#run")
        first = run["props"]["preview"].splitlines()
        self.assertEqual(first[0], f"solver/heat/solver.py:{run['props']['line']}")
        self.assertIn("def run", first[1])
        box = next(n for n in g["graph"]["nodes"] if "flowchart" in n.get("tags", []) and n["props"].get("line"))
        self.assertIn("preview", box["props"])
        with self.assertRaises(AssertionError, msg="公開の図にはソースを埋めない"):
            build("solver", embed_source=True, visibility="public")

    def test_reach_stages_and_model(self):
        """分解の決まり: 段 → 段ごとの図（関数が 1 つならその行へ）、モデル → 計算の段、行き止まりは数える。"""
        with tempfile.TemporaryDirectory() as tmp:
            ov = Path(tmp) / "ov.json"
            ov.write_text(json.dumps({
                "nodes": [{"id": "flow/a", "type": "block", "name": "A", "tags": ["flow"]},
                          {"id": "flow/b", "type": "block", "name": "B", "tags": ["flow"]},
                          {"id": "flow/c", "type": "block", "name": "C", "tags": ["flow"]}],
                "edges": [{"id": "x1", "rel": "allocates", "from": "flow/a", "to": "py/shop/price.py#total"},
                          {"id": "x2", "rel": "allocates", "from": "flow/a", "to": "py/shop/price.py#round_price"},
                          {"id": "x3", "rel": "allocates", "from": "flow/b", "to": "py/shop/cart.py#Cart.add"}],
                "diagrams": [{"meta": {"id": "flow", "title": "F"}, "select": {"tags": ["flow"]}, "nodes": []}]}))
            rp = Path(tmp) / "rules.json"
            rp.write_text(json.dumps({"visibility": "private", "root": str(HERE / "samples" / "py"), "exclude": [],
                                      "out": f"{tmp}/g.json", "overlay": str(ov)}))
            res = subprocess.run([sys.executable, str(TOOL), "build", "--rules", str(rp)], capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn("行き止まり 1 件", res.stderr, "段 C は関数を持たないので行き止まり")
            self.assertIn("C", res.stderr)
            g = json.loads(Path(f"{tmp}/g.json").read_text())
            rp.write_text(json.dumps({**json.loads(rp.read_text()), "strict": True}))
            res = subprocess.run([sys.executable, str(TOOL), "build", "--rules", str(rp)], capture_output=True, text=True, encoding="utf-8", errors="replace")
            self.assertEqual(res.returncode, 3, "strict なら行き止まりで失敗")
        flow = {n["id"]: n for n in next(d for d in g["diagrams"] if d["meta"]["id"] == "flow")["nodes"]}
        self.assertEqual(flow["flow/a"]["link"], "stage~a")
        stage = next(d for d in g["diagrams"] if d["meta"]["id"] == "stage~a")
        self.assertEqual(sorted(stage["select"]["ids"]), ["py/shop/price.py#round_price", "py/shop/price.py#total"])
        b = next(n for n in g["graph"]["nodes"] if n["id"] == "flow/b")
        self.assertEqual(b["props"]["path"], "py/shop/cart.py", "関数が 1 つの段は図を作らずその行へ")
        self.assertNotIn("stage~b", {d["meta"]["id"] for d in g["diagrams"]})

    def test_source_root_private_only(self):
        url = "https://example.com/r/blob/main/${path}#L${line}"
        g = build("py", source_root="../../src/", source_url=url)
        self.assertEqual((g["project"]["sourceRoot"], g["project"]["sourceUrl"]), ("../../src/", url))
        with self.assertRaises(AssertionError, msg="公開の図には非公開の場所を書かない"):
            build("py", source_root="../../src/", visibility="public")

    def test_init_does_not_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            rp = Path(tmp) / "r.json"
            subprocess.run([sys.executable, str(TOOL), "init", str(HERE / "samples" / "py"), "--rules", str(rp)], check=True, capture_output=True)
            first = rp.read_text()
            self.assertEqual(json.loads(first)["visibility"], "private")
            rp.write_text(first.replace("private", "public"))
            subprocess.run([sys.executable, str(TOOL), "init", str(HERE / "samples" / "py"), "--rules", str(rp)], check=True, capture_output=True)
            self.assertIn("public", rp.read_text())


if __name__ == "__main__":
    unittest.main(verbosity=1)
