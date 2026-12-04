"""インターフェース図: モデルに何を入れて何が出るかを 1 枚にする。

抜き出し（build 時・機械）:
  入口の関数の引数と既定値 → **kw で渡す先の引数（3 段まで）→ 使うモジュールの大文字の定数 → 1 ケース分の入口の戻り値
  （dict のキーと配列の形。変数を返すなら、その変数を作った関数の戻り値まで辿る）。前の入口が返して次の入口が受け取る
  中間データ（パッケージ内のクラス）は出さない。ROS2 のノードなら購読・発行・パラメータ・タイマから。
区分は機械が仮置きし（props.category）、AI が proposals で直し、人が採る。図は overlay を重ねたあとの graph から作るので、
採った区分・意味・単位・暗黙の前提（props.implicit）がそのまま図に出る。
"""
from __future__ import annotations

import re

from .ir import Index
from .link import Links

ENV_CONST = re.compile(r"^(GRAV|G|G0|RHO|DENS|DENSITY|DEPTH|NU|VISC|KINVISC|GAMMA|WATER|SEA|AIR)", re.I)
NUM_NAME = re.compile(r"eps|tol|iter|chunk|emulate|kernel|method|interp|colloc|debug|verbose|seed|maxit|order", re.I)
SKIP_CONST = re.compile(r"(^|_)PI(H)?($|_)|_INV$|^_")
STAGE_JA = {"mesh": "メッシュ作成", "discretize": "離散化", "solve": "解く", "convergence": "収束判定"}


def _sym_file(index: Index, sym: str):
    return index.files.get(index.module_of(sym))


def _iface(adapters, root, index, sym):
    f = _sym_file(index, sym)
    ad = adapters.get(f.lang) if f else None
    if not ad or not hasattr(ad, "interface"):
        return None
    rel = f.path.split("/", 1)[1] if "/" in f.path else f.path
    return ad.interface(root / rel, sym.split("#", 1)[1])


def _stages(index, links, files, fn) -> list[str]:
    own = {}
    for f in files:
        for m in f.markers:
            own.setdefault(m.symbol, set()).add(m.role)
    roles = set(own.get(fn, ()))
    for (a, b) in links.calls:
        if a == fn:
            roles |= own.get(b, set())
    return [STAGE_JA[r] for r in ("mesh", "discretize", "solve") if r in roles]


def collect(cfg: dict, files, index: Index, links: Links, adapters, root) -> list[dict]:
    """graph のノード（tag "interface"）の一覧を返す。"""
    entries = cfg.get("entries", [])
    case_entry = cfg.get("case_entry") or (entries[-1] if entries else None)
    nodes, seen = [], set()
    produced = set()                                     # 入口が返す中間データの型（次の入口の引数なら出さない）

    def add(nid, name, cat, props):
        if nid in seen:
            return
        seen.add(nid)
        nodes.append({"id": nid, "type": "block", "name": name, "tags": ["interface"],
                      "props": {"category": cat, **{k: v for k, v in props.items() if v is not None}}})

    def where(sym, line):
        f = _sym_file(index, sym)
        return {"path": f.path if f else None, "line": line}

    def param_items(fn, info, only_defaults=False, depth=0, skip=(), npos=0):
        for i, p in enumerate(info["params"]):
            if only_defaults and (p["default"] is None or i < npos or p["name"] in skip):
                continue
            ann = (p["annotation"] or "").split(".")[-1]
            if ann and ann in produced:
                continue                                  # 中間データ
            cat = "numerics" if NUM_NAME.search(p["name"]) else ("case" if fn == case_entry else "design")
            label = p["name"] + (f" = {p['default']}" if p["default"] is not None else "") + (f"  : {ann}" if ann else "")
            add(f"if~{fn}~{p['name']}", label, cat,
                {**where(fn, p["line"]), "default": p["default"], "symbol": fn,
                 "usedIn": [{"symbol": fn, "stages": _stages(index, links, files, fn)}]})
        if depth < 3:
            for line, _, npos, explicit in info["forwards"]:
                for callee in links.sites.get((fn, line), []):
                    ci = _iface(adapters, root, index, callee)
                    if ci:
                        param_items(callee, ci, only_defaults=True, depth=depth + 1, skip=explicit, npos=npos)

    infos = {e: _iface(adapters, root, index, e) for e in entries}
    for e, info in infos.items():                         # 先に中間データの型を集める
        if info and e != case_entry:
            for line, _ in info["returns"]["via"]:
                for c in links.sites.get((e, line), []):
                    produced.add(c.split("#", 1)[1].split(".")[-1])
    for e in entries:
        if infos.get(e):
            param_items(e, infos[e])

    # 定数: 入口から 3 段で呼ぶ関数のモジュールの大文字の定数
    out = {}
    for a, b in links.calls:
        out.setdefault(a, set()).add(b)
    reach, frontier = set(entries), list(entries)
    for _ in range(3):
        frontier = [c for a in frontier for c in out.get(a, ()) if c not in reach]
        reach.update(frontier)
    mods = {index.module_of(s) for s in reach}
    for f in files:
        if f.module not in mods:
            continue
        for name, (val, line) in f.constants.items():
            if SKIP_CONST.search(name):
                continue
            cat = "environment" if ENV_CONST.match(name) else "numerics"
            add(f"if~{f.module}~{name}", f"{name} = {val}", cat, {"path": f.path, "line": line, "default": val})

    # 出力: 1 ケース分の入口の戻り値（変数なら作った関数まで辿る）
    echo = {p["name"] for p in (infos.get(case_entry) or {}).get("params", [])}

    def outputs(fn, depth=0):
        info = _iface(adapters, root, index, fn)
        if not info:
            return
        for k in info["returns"]["keys"]:
            if k["name"] in echo:
                continue                                  # 入力をそのまま返しているだけのもの
            add(f"if~out~{k['name']}", k["name"] + (f" {k['shape']}" if k["shape"] else ""), "outputs",
                {**where(fn, k["line"]), "shape": k["shape"], "symbol": fn})
        if depth < 2:
            for line, _ in info["returns"]["via"]:
                for c in links.sites.get((fn, line), []):
                    outputs(c, depth + 1)
    if case_entry:
        outputs(case_entry)
    # 出力を後で読む関数（out["key"] の箇所）。人が「掘り下げ図にだけ出す」と決めたとき、その図へ付ける
    reads: dict = {}
    for f in files:
        for sym, key, line in f.key_reads:
            reads.setdefault(key, []).append(f"{sym}:{line}")
    for n in nodes:
        if n["props"]["category"] == "outputs":
            by = sorted(set(reads.get(n["id"].split("~", 2)[2], [])))
            if by:
                n["props"]["readBy"] = by

    # ROS2: パッケージの外との出入りだけ（中のノードどうしで受け渡すトピックは「ノードとトピック」の図に出す）
    pubs = {r["topic"] for f in files for r in f.ros if r["kind"] == "pub" and r.get("topic")}
    subs = {r["topic"] for f in files for r in f.ros if r["kind"] == "sub" and r.get("topic")}
    for f in files:
        for r in f.ros:
            k = r["kind"]
            if r.get("topic") and r["topic"] in pubs and r["topic"] in subs:
                continue                                  # 内部のトピック
            if k == "sub" and r.get("topic"):
                add(f"if~ros~in~{r['topic']}", f"{r['topic']}  ({r.get('msg')})", "sensors_inputs",
                    {"path": f.path, "line": r["line"], "symbol": r["class"]})
            elif k == "pub" and r.get("topic"):
                add(f"if~ros~out~{r['topic']}", f"{r['topic']}  ({r.get('msg')})", "actuator_outputs",
                    {"path": f.path, "line": r["line"], "symbol": r["class"]})
            elif k == "param" and r.get("name"):
                add(f"if~ros~param~{r['node']}~{r['name']}", f"{r['name']} = {r.get('default')}  ({r['node']})", "parameters",
                    {"path": f.path, "line": r["line"], "default": r.get("default"), "symbol": r["class"]})
            elif k == "timer" and r.get("period_s") is not None:
                ms = round(float(r["period_s"]) * 1000, 3)
                add(f"if~ros~timer~{r['node']}~{r['line']}", f"{r['node']}: {ms:g} ms", "period",
                    {"path": f.path, "line": r["line"], "period_ms": ms, "symbol": r["class"]})
    # ハードウェアとの出入り（カメラ・UART・音声合成など）。ROS などの組み込みのコードのときだけ
    if any(f.ros for f in files) or any(s.split(".")[0] in ("serial", "smbus", "spidev", "RPi", "gpiozero") for f in files for s in f.import_specs):
        import json as _json
        from pathlib import Path as _Path
        devices = _json.loads((_Path(__file__).with_name("embedded.json")).read_text(encoding="utf-8")).get("devices", {})
        for f in files:
            for c in f.calls:
                hit = devices.get(c.name)
                if hit and (c.qualifier or c.name[0].islower()):
                    add(f"if~dev~{hit[1]}", f"{hit[1]}" + (f" / {hit[2]}" if len(hit) > 2 else "")
                        + f"\n{(c.qualifier + '.') if c.qualifier else ''}{c.name}", hit[0],
                        {"path": f.path, "line": c.line, "symbol": c.caller})
    return nodes


# ---- 図（overlay を重ねたあとの graph から作る）---------------------------------
def attach_to_drill(project: dict) -> int:
    """showIn: "drill" の項目（人が「インターフェース図には出さず、使う関数の掘り下げ図にだけ出す」と決めたもの）を、
    readBy の関数の掘り下げ図に入力として置く（始めの箱へ「入力」の線）。置いた数を返す。"""
    from codemap.flow import drill_view_id
    views = {d["meta"]["id"]: d for d in project["diagrams"]}
    placed = 0
    for n in project["graph"]["nodes"]:
        p = n.get("props", {})
        if "interface" not in n.get("tags", []) or p.get("showIn") != "drill":
            continue
        for ref in p.get("readBy", []):
            sym, line = ref.rsplit(":", 1)
            v = views.get(drill_view_id(sym))
            if not v:
                continue
            start = next((x for x in v["nodes"] if x["id"].endswith("~start")), v["nodes"][0])
            vid = f"in~{n['id']}"
            ja = p.get("short") or (short(p["meaning"]) if p.get("meaning") else "")
            label = (f"{ja}" + (f" / {p['nameEn']}" if p.get("nameEn") else "") + "\n" if ja else "") \
                + f"{n['name']}\n{line} 行で読む / read at line {line}"
            v["nodes"].append({"id": vid, "entityId": n["id"], "label": label, "w": 320, "h": 72,   # 位置は layered が決める
                               "style": {"fill": "#fefce8", "stroke": "#a16207"}})
            v["edges"].append({"id": f"e~{vid}", "from": vid, "to": start["id"], "label": "入力"})
            placed += 1
    return placed


def short(s: str) -> str:
    """箱の 1 行目用: 括弧書きを省いた短い言い方。"""
    return re.sub(r"\s*[（(][^）)]*[）)]", "", s).strip() or s


PALETTE = [("#eef2ff", "#4338ca"), ("#ecfeff", "#0e7490"), ("#f0fdf4", "#15803d"), ("#fefce8", "#a16207"),
           ("#fff1f2", "#be123c"), ("#faf5ff", "#7e22ce")]          # 区分の順に色を割り当てる
PORT = {"left": "right", "right": "left", "top": "bottom", "bottom": "top"}   # モデルに向いた辺から線を出す
ITEM_W, ITEM_H, GAP = 300, 44, 10


def view(project: dict, categories: list, title: str, model_label: str, link_to: str | None = None) -> dict | None:
    items = [n for n in project["graph"]["nodes"] if "interface" in n.get("tags", [])
             and n.get("props", {}).get("showIn") != "drill"]
    if not items:
        return None
    by_cat: dict[str, list] = {}
    known = {c[0] for c in categories}
    for n in items:
        c = n.get("props", {}).get("category")
        by_cat.setdefault(c if c in known else "_other", []).append(n)
    cats = [c for c in categories if by_cat.get(c[0])]
    if by_cat.get("_other"):
        cats.append(["_other", "区分なし（提案待ち）", "bottom", "Unclassified"])
    vnodes, groups, edges, model_ports = [], [], [], []

    # 意味づけが始まった図では、意味の無い項目を「意味未確定」と明示する（空欄と未着手を区別するため）
    judged = any(n.get("props", {}).get("meaning") for n in items)

    def label(n):
        """1 行目は短い日本語（意味の括弧書きは省く。全文は props に残る）、2 行目は変数名と単位。"""
        p = n.get("props", {})
        en = p.get("shortEn") or p.get("nameEn")                     # 箱には短い語（shortEn・short）。全文は nameEn・meaning・説明に残る
        if en and en == p.get("short"):                            # 日本語表示でも英語のままの語は 1 行だけ（§106: 片方しかない語は両言語にそのまま出る）
            en = None
        if p.get("implicit"):
            return (p.get("short") or short(n["name"])) + (f"\n{en}" if en else "")
        meaning = p.get("short") or (short(p["meaning"]) if p.get("meaning") else ("意味未確定" if judged else None))
        var = n["name"] + (f"  [{p['unit']}]" if p.get("unit") else "")
        if meaning and en:                                         # 日本語には英訳を併記する（変数名は英訳の代わりにしない）。切れないよう別の行に
            meaning = f"{meaning}\n{en}"
        return f"{meaning}\n{var}" if meaning else var

    def hgt(n):
        return ITEM_H + 16 * label(n).count("\n")

    def block(cat):
        ns = sorted(by_cat[cat[0]], key=lambda n: (bool(n.get("props", {}).get("implicit")), n["name"]))
        h = sum(hgt(n) + GAP for n in ns) - GAP
        return ns, h

    MW, MH = 280, 420
    sides = {s: [c for c in cats if c[2] == s] for s in ("left", "top", "bottom", "right")}

    def place(cat):
        ns, _ = block(cat)
        side = cat[2]
        _, stroke = PALETTE[[c[0] for c in cats].index(cat[0]) % len(PALETTE)]
        ids = []
        for n in ns:
            vid = n["id"]
            st = {"fill": "#ffffff", "stroke": stroke}                # 色は枠線だけ（控えめに）
            if n.get("props", {}).get("implicit"):
                st = {"fill": "#f5f5f4", "stroke": "#78716c", "dash": "4 3"}
            vn = {"id": vid, "entityId": vid, "label": label(n), "w": ITEM_W, "h": hgt(n), "style": st}
            if link_to:
                vn["link"] = link_to
            vnodes.append(vn)
            ids.append(vid)
        # 枠は区分の向きの帯に置く（GRAPH_CONTRACT §86。入力は left・出力は right）。中身は図エンジンが 2 列以上に折る
        groups.append({"id": f"if~g~{cat[0]}", "kind": "container", "label": cat[1] + (f" / {cat[3]}" if len(cat) > 3 else ""),
                       "members": ids, "pad": 16, "band": side})
        # 線の起点: 左右は真ん中の箱、上は一番下、下は一番上の箱。モデルに向いた辺のポートから出す
        anchor = ids[len(ids) // 2] if side in ("left", "right") else (ids[-1] if side == "top" else ids[0])
        an = next(v for v in vnodes if v["id"] == anchor)
        an["ports"] = [{"id": "p", "side": PORT[side]}]
        same = [c[0] for c in sides[side]]                          # モデル側も区分ごとに別のポート（線が合流しない）
        mport = {"id": f"m_{cat[0]}", "side": side, "offset": (same.index(cat[0]) + 1) / (len(same) + 1)}
        model_ports.append(mport)
        m = f"if~model:{mport['id']}"
        edges.append({"id": f"if~e~{cat[0]}", "from": m if side == "right" else f"{anchor}:p",
                      "to": f"{anchor}:p" if side == "right" else m})

    for s in ("top", "left", "right", "bottom"):
        for c in sides[s]:
            place(c)
    vnodes.append({"id": "if~model", "entityId": "if~model", "label": model_label, "w": MW, "h": MH,
                   "ports": model_ports, "style": {"fill": "#ffffff", "stroke": "#111827", "strokeWidth": 3,
                                                    "fontSize": 22, "bold": True}})
    if not any(n["id"] == "if~model" for n in project["graph"]["nodes"]):
        project["graph"]["nodes"].append({"id": "if~model", "type": "rect", "name": model_label, "tags": ["interface-model"]})
    # 位置は図エンジンが決める（§86 の帯＋折り返し・§87 の枠そろえ）。モデルは帯に入らない真ん中の箱
    return {"meta": {"id": "interface", "title": title, "projection": "flat"},
            "layout": {"algorithm": "layered", "direction": "LR", "groupBlocks": True},
            "nodes": vnodes, "edges": edges, "groups": groups}   # 区分の順のまま（モデルの口の順とそろえ、線を交差させない）


def describe(project: dict, categories: list) -> int:
    """モデル概要の項目に、持っている事実から description を組み立てる（人や AI の説明があれば触らない）。
    意味（meaning）・物理的意味（physics）・区分・単位・既定値・使う関数・後で読む関数・前提の注記。書いた数を返す。"""
    names = {c[0]: c[1] for c in categories}
    short = lambda s: s.split("#", 1)[-1]
    done = 0
    for n in project["graph"]["nodes"]:
        if "interface" not in n.get("tags", []):
            continue
        p = n.setdefault("props", {})
        if p.get("description"):
            continue
        parts = []
        if p.get("meaning"):
            parts.append(str(p["meaning"]).rstrip("。") + "。")
        if p.get("physics"):                          # AI が提案し人が採った物理的意味（1 文）
            parts.append(str(p["physics"]).rstrip("。") + "。")
        if p.get("implicit"):
            parts.append(f"コードに書かれていない前提: {n.get('name', '').replace(chr(10), ' ')}。")
        if p.get("category") in names:
            parts.append(f"区分: {names[p['category']]}。")
        facts = [f"単位 {p['unit']}" for _ in [0] if p.get("unit")] + [f"既定値 {p['default']}" for _ in [0] if p.get("default") not in (None, "")]
        if facts:
            parts.append("、".join(facts) + "。")
        used = [short(u["symbol"]) for u in p.get("usedIn", []) if isinstance(u, dict) and u.get("symbol")]
        if used:
            where = f"（{p['path']}:{p['line']}）" if p.get("path") and p.get("line") else ""
            parts.append(f"{'・'.join(dict.fromkeys(used))} が読む{where}。")
        elif p.get("path") and p.get("line"):
            parts.append(f"定義: {p['path']}:{p['line']}。")
        if p.get("readBy"):
            parts.append(f"後で {'・'.join(dict.fromkeys(short(r).split(':')[0] for r in p['readBy']))} が読む。")
        if p.get("note"):
            parts.append(str(p["note"]).rstrip("。") + "。")
        if not parts:
            continue
        p["description"] = "".join(parts)
        p.setdefault("descriptionSource", "ai" if p.get("meaning") or p.get("physics") else "source")
        done += 1
    return done
