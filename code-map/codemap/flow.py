"""フローチャート: 骨組み（Step / Loop / Decision）→ 図エンジンの箱と線（上から下・菱形・ループの枠・戻り線）。

言語を知らない。骨組みはアダプタの skeleton()、呼び出し先は link.py の sites、要所は FileIR.markers から取る。
座標は図エンジンの layered に任せる（GRAPH_CONTRACT §67・§69）。ここで書くのは構造だけ:
  - ループは groups の container（枠）と、判断の箱の右ポートから戻り先の右ポートへの破線（戻り線）
  - 入口の関数の見出しの箱に breakBefore（列の折り返しをそこで優先させる。折り返し・①② の印は図エンジンが出す）
  - 図の箱 id は流れ順の連番（図エンジンの layered が閉路を流れ順で切るため）
"""
from __future__ import annotations

import re

from .ir import Decision, Index, Loop, Step
from .link import Links

# 色は控えめに: ふつうの箱はモノトーン、要所 4 種はアクセント 1 色で、線の太さ・破線・塗りで区別する
ACCENT = "#c2410c"
PLAIN = {"fill": "#fafaf9", "stroke": "#a8a29e"}
ROLE_STYLE = {
    "mesh": ({"fill": "#ffffff", "stroke": ACCENT, "strokeWidth": 2}, "格子生成 / Mesh"),
    "discretize": ({"fill": "#ffffff", "stroke": ACCENT, "strokeWidth": 2, "dash": "6 3"}, "行列組立（離散化）/ Discretize"),
    "solve": ({"fill": "#ffffff", "stroke": ACCENT, "strokeWidth": 3.5, "bold": True}, "連立方程式求解 / Solve"),
    "convergence": ({"fill": "#fff7ed", "stroke": ACCENT, "strokeWidth": 2, "bold": True}, "収束判定 / Convergence"),
}
ROLE_ORDER = ["convergence", "solve", "discretize", "mesh"]   # 1 つの箱に複数あるときの色の優先


def tag_styles() -> dict:
    """要所の見た目と凡例の名前（GRAPH_CONTRACT §65 の project.tagStyles）。並びが凡例の順。
    箱には役割の tag（key:<role>）を 1 つだけ付け、色と凡例は図エンジンが表から出す。"""
    return {f"key:{r}": {"label": ROLE_STYLE[r][1], "style": dict(ROLE_STYLE[r][0])}
            for r in ["mesh", "discretize", "solve", "convergence"]}


class _Builder:
    def __init__(self, view_id: str, index: Index, links: Links, markers: dict, drill: dict, adapters, root,
                 detail: bool = False, inside: dict | None = None, hide_if=()):
        self.v, self.index, self.links, self.markers, self.drill = view_id, index, links, markers, drill
        self.detail = detail          # 掘り下げ図: パッケージ外の計算の行も箱にする（ループの中身が空にならないように）
        self.inside = inside or {}    # 関数 id → その中にある要所（収束判定以外）
        self.hide_if = [re.compile(p) for p in hide_if]   # 主図から外す分岐（検証用など）。条件が合えば else 側だけを流す
        self.adapters, self.root = adapters, root
        self.n = 0
        self.gnodes, self.vnodes, self.edges, self.groups = [], [], [], []

    # ---- 箱と線 -------------------------------------------------------------
    def node(self, label, kind="rounded", roles=(), sym=None, line=None, w=260, h=64, link=None, key=None, line_end=None):
        """図の箱 id は流れ順の連番（閉路を流れ順に切らせるため）。graph のノード id は key から作る安定な id
        （規則を変えて箱が増減しても、人が採った名前が別の箱へずれない）。"""
        self.n += 1
        nid = f"fc~{self.v}~n{self.n:03d}"
        eid = f"fc~{self.v}~{key}" if key else nid
        props = {"lang": "flow"}
        if sym:
            props.update(path=self.index.files[self.index.module_of(sym)].path if self.index.module_of(sym) in self.index.files else None,
                         line=line, symbol=sym, lineEnd=line_end if line_end and line and line_end > line else None)
            props = {k: v for k, v in props.items() if v is not None}
        if roles:
            props["roles"] = sorted(roles)
        self.gnodes.append({"id": eid, "type": kind, "name": label, "tags": ["flowchart"], "props": props})
        vn = {"id": nid, "entityId": eid, "w": w, "h": h, "ports": [{"id": "r", "side": "right"}, {"id": "l", "side": "left"}]}
        role = next((r for r in ROLE_ORDER if r in roles), None)
        if role:
            vn["tags"] = [f"key:{role}"]        # 見た目は project.tagStyles から（人が style を付ければそれが勝つ）
        elif kind in ("rect", "rounded", "diamond"):
            vn["style"] = dict(PLAIN)
        if link:
            vn["link"] = link
        self.vnodes.append(vn)
        return nid

    def edge(self, a, b, label=None, back=False):
        e = {"id": f"fc~{self.v}~e{len(self.edges):03d}", "from": f"{a}:r" if back else a, "to": f"{b}:r" if back else b}
        if label:
            e["label"] = label
        if back:
            e["line"] = "dashed"
        self.edges.append(e)
        return e

    def connect(self, ends, target):
        for nid, label in ends:
            self.edge(nid, target, label)

    # ---- 骨組みを流す ---------------------------------------------------------
    def step_info(self, fn: str, st: Step):
        callees = self.links.sites.get((fn, st.line), [])
        roles, details = set(), []
        for m in self.markers.get((fn, st.line), []):
            roles.add(m.role)
            details.append(m.detail + (f"（閾値 {m.threshold}）" if m.threshold else ""))
        if not roles:                         # 呼んだ関数の中の要所で色を付ける
            for c in callees:
                roles |= self.inside.get(c, set())
        return callees, roles, details

    def seq(self, fn: str, items: list, ends: list) -> tuple[list, list]:
        """items を ends の後ろにつなぎ、(出口（箱 id, ラベル）の一覧, 配置用のブロック) を返す。
        ブロック: ("box", 箱) / ("loop", 中身, 判断の箱, 戻り線, 枠 id) / ("branch", 判断の箱, yes 側, no 側)"""
        pending: list[Step] = []
        blocks: list = []

        def flush():
            nonlocal ends
            if not pending:
                return
            names = []
            for st in pending:
                for c in self.links.sites.get((fn, st.line), []):
                    q = c.split("#", 1)[1]
                    if q not in names:
                        names.append(q)
            if names:
                label = " → ".join(names[:3]) + (" …" if len(names) > 3 else "")
            else:
                label = pending[0].text + (f"\nほか {len(pending) - 1} 文 / +{len(pending) - 1} more" if len(pending) > 1 else "")
            nid = self.node(label, sym=fn, line=pending[0].line, key=f"{fn}@{pending[0].line}",
                            line_end=max((st.end_line or st.line) for st in pending))
            blocks.append(("box", nid))
            self.connect(ends, nid)
            ends = [(nid, None)]
            pending.clear()

        for it in items:
            if isinstance(it, Step):
                callees, roles, details = self.step_info(fn, it)
                if not callees and not roles:
                    if self.detail:
                        pending.append(it)
                    continue
                if not roles and not any(c in self.drill for c in callees):
                    pending.append(it)          # 色の無い呼び出しは続けて 1 つの箱にまとめる
                    continue
                flush()
                names = [c.split("#", 1)[1] for c in callees]
                label = "\n".join(filter(None, [" → ".join(names[:2]), "・".join(details[:2])]))
                link = next((self.drill[c] for c in callees if c in self.drill), None)
                if link:
                    label += "\n（収束判定 / convergence ↓）"
                nid = self.node(label or it.text, roles=roles, sym=fn, line=it.line, link=link, key=f"{fn}@{it.line}", line_end=it.end_line,
                                h=64 + 16 * max(0, label.count("\n") - 1))
                blocks.append(("box", nid))
                self.connect(ends, nid)
                ends = [(nid, None)]
            elif isinstance(it, Loop):
                flush()
                first_before = self.n
                inner, inner_blocks = self.seq(fn, it.body, [])
                body_ids = [v["id"] for v in self.vnodes[first_before:]]
                conv = [m for m in self.markers.get((fn, it.exit_line), []) if m.role == "convergence"] if it.exit_line else []
                if it.exit_test:
                    q = it.exit_test + " ?"
                elif it.label.startswith("for ") and " in " in it.label:
                    v = it.label[4:it.label.index(" in ")]
                    q = f"次の {v} ?\nnext {v}?"
                else:
                    q = "続ける?\ncontinue?"
                dec = self.node(q, "diamond", roles={"convergence"} if conv else (), sym=fn, line=it.exit_line or it.line, w=260, h=130,
                                key=f"{fn}@{it.line}~loop")
                if body_ids:
                    self.connect(ends, body_ids[0])
                    self.connect(inner, dec)
                    back_to = body_ids[0]
                else:
                    self.connect(ends, dec)
                    back_to = dec
                if it.exit_test:                # break の条件: yes で抜ける・no で戻る
                    back = self.edge(dec, back_to, "no", back=True)
                    ends = [(dec, "yes")]
                else:
                    back = self.edge(dec, back_to, "yes", back=True)
                    ends = [(dec, "no")]
                gid = f"fc~{self.v}~g{len(self.groups)}"
                self.groups.append({"id": gid, "kind": "container", "label": it.label, "members": body_ids + [dec], "pad": 24})
                blocks.append(("loop", inner_blocks, dec, back, gid))
            elif isinstance(it, Decision) and any(p.search(it.test) for p in self.hide_if):
                flush()
                ends, more = self.seq(fn, it.no, ends)
                blocks.extend(more)
            elif isinstance(it, Decision):
                flush()
                dec = self.node(it.test + " ?", "diamond", sym=fn, line=it.line, w=260, h=130, key=f"{fn}@{it.line}~if")
                self.connect(ends, dec)
                yes, yb = self.seq(fn, it.yes, [(dec, "yes")])
                no, nb = self.seq(fn, it.no, [(dec, "no")])
                ends = yes + no
                blocks.append(("branch", dec, yb, nb))
        flush()
        return ends, blocks


def _skeleton(adapters, root, index, sym):
    f = index.files.get(index.module_of(sym))
    ad = adapters.get(f.lang) if f else None
    if not ad or not hasattr(ad, "skeleton"):
        return None
    rel = f.path.split("/", 1)[1] if "/" in f.path else f.path
    return ad.skeleton(root / rel, sym.split("#", 1)[1])


def build_flowcharts(cfg: dict, index: Index, links: Links, files, adapters, root) -> tuple[list, list, list]:
    """(graph のノード, graph の線, 図) を返す。cfg = rules["flowchart"]。"""
    markers: dict = {}
    for f in files:
        for m in f.markers:
            markers.setdefault((m.symbol, m.line), []).append(m)
    conv_funcs = {m.symbol for f in files for m in f.markers if m.role == "convergence"}

    # 収束判定を（3 段以内の呼び出しの先に）持つ関数 → 掘り下げ図
    out: dict[str, set] = {}
    for a, b in links.calls:
        out.setdefault(a, set()).add(b)

    def reaches(fn, depth=3, seen=None):
        seen = seen or set()
        if fn in conv_funcs:
            return True
        if depth == 0 or fn in seen:
            return False
        seen.add(fn)
        return any(reaches(c, depth - 1, seen) for c in out.get(fn, ()))

    # 関数ごとの「中にある要所」（自分の要所＋1 段先の関数の名前から分かる要所。収束判定は掘り下げで見せるので除く）
    own: dict[str, set] = {}
    for f in files:
        for m in f.markers:
            if m.role != "convergence":
                own.setdefault(m.symbol, set()).add(m.role)
    inside = {fn: own.get(fn, set()) | {r for c in out.get(fn, ()) for r in own.get(c, set())} for fn in index.symbols}

    entries = cfg.get("entries", [])
    drill_targets = sorted({c for e in entries for c in _closure(out, e, 3) if c in index.symbols and reaches(c)} - set(entries))
    drill_targets += [fn for fn in cfg.get("drill", []) if fn in index.symbols and fn not in drill_targets]  # 人が足す掘り下げ
    drill = {fn: drill_view_id(fn) for fn in drill_targets}

    gnodes, gedges, views = [], [], []

    # 主図
    b = _Builder("main", index, links, markers, drill, adapters, root, inside=inside, hide_if=cfg.get("hide_if", []))
    start = b.node(cfg.get("start", "始め\nStart"), "ellipse", w=180, h=48, key="start")
    ends = [(start, None)]
    top: list = [("box", start)]              # 一番外側の並び（繰り返しの枠に入れる箱を数えるため）
    repeat = cfg.get("repeat") or {}
    rep_at = None
    for e in entries:
        sk = _skeleton(adapters, root, index, e)
        if sk is None:
            continue
        if e == repeat.get("entry"):
            rep_at = len(top)
        title = b.node(e.split("#", 1)[1], "rect", sym=e, line=index.symbols[e].line, h=56, key=f"{e}~entry")
        b.vnodes[-1]["breakBefore"] = True    # 列の折り返しは入口の関数の始まりを優先（§69）
        b.connect(ends, title)
        ends, blocks = b.seq(e, sk, [(title, None)])
        top += [("box", title)] + blocks
    if rep_at is not None:
        inner = top[rep_at:]
        members = _block_nodes(("seq", inner))
        re_sym = repeat.get("entry")                 # 回すのは呼ぶ側。開くと回される入口の関数の行へ
        dec = b.node(repeat.get("question", "次も回す?\nrepeat?"), "diamond", w=260, h=130, key="repeat",
                     sym=re_sym if re_sym in index.symbols else None,
                     line=index.symbols[re_sym].line if re_sym in index.symbols else None)
        b.connect(ends, dec)
        back = b.edge(dec, members[0], "yes", back=True)
        b.groups.append({"id": "fc~main~repeat", "kind": "container", "label": repeat.get("label", "繰り返し / repeat"),
                         "members": members + [dec], "pad": 24})
        top = top[:rep_at] + [("loop", inner, dec, back, "fc~main~repeat")]
        ends = [(dec, "no")]
    end = b.node(cfg.get("end", "終わり\nEnd"), "ellipse", w=180, h=48, key="end")
    b.connect(ends, end)
    top.append(("box", end))
    main_has_conv = any("convergence" in g["props"].get("roles", []) for g in b.gnodes)
    _finish(b)
    views.append(_view("flowchart", cfg.get("title", "コードの流れ / Code flow"), b, cfg))
    if not main_has_conv:                                          # 図全体への注記は図の説明に書く（箱にしない）
        views[-1]["meta"]["note"] = "反復の収束判定は無い（直接法で解く）。収束判定は「↓」の箱の中。"
    gnodes += b.gnodes

    # 掘り下げ図（収束判定を中に持つ関数ごと）
    for fn, vid in drill.items():
        sk = _skeleton(adapters, root, index, fn)
        if not sk:
            continue
        d = _Builder(vid.split("~", 1)[1], index, links, markers, drill, adapters, root, detail=True, inside=inside)
        first = d.node(fn.split("#", 1)[1], "ellipse", sym=fn, line=index.symbols[fn].line, w=220, h=48, key="start")
        ends, blocks = d.seq(fn, sk, [(first, None)])
        fin = d.node("戻る\nReturn", "ellipse", w=140, h=44, key="end")
        d.connect(ends, fin)
        _finish(d)
        views.append(_view(vid, f"↓ {fn.split('#', 1)[1]}", d, cfg))
        gnodes += d.gnodes
    return gnodes, gedges, views


def drill_view_id(fn: str) -> str:
    return f"flow~{fn.split('#', 1)[1].replace('.', '_')}"


def _closure(out, start, depth):
    seen, frontier = set(), [start]
    for _ in range(depth):
        frontier = [c for a in frontier for c in out.get(a, ()) if c not in seen]
        seen.update(frontier)
    return seen


def _view(vid, title, b: _Builder, cfg: dict) -> dict:
    return {"meta": {"id": vid, "title": title, "projection": "flat"},
            "layout": {"algorithm": "layered", "direction": "TB", "columns": cfg.get("columns", "auto")},
            "nodes": b.vnodes, "edges": b.edges,
            # 外側の枠から先に描く（後に描いた枠が内側の枠を塗りつぶさないように）
            "groups": sorted(b.groups, key=lambda g: -len(g["members"]))}


def _finish(b: _Builder) -> None:
    """線が使うポートだけを箱に残す（使わない印が箱の横に並ばないように）。"""
    used: dict = {}
    for e in b.edges:
        for end in (e["from"], e["to"]):
            if ":" in end:
                nid, port = end.split(":")
                used.setdefault(nid, set()).add(port)
    for n in b.vnodes:
        n["ports"] = [p for p in n["ports"] if p["id"] in used.get(n["id"], set())]


def _block_nodes(bl) -> list:
    k = bl[0]
    if k == "box":
        return [bl[1]]
    if k == "seq":
        return [n for c in bl[1] for n in _block_nodes(c)]
    if k == "loop":
        return _block_nodes(("seq", bl[1])) + [bl[2]]
    return [bl[1]] + _block_nodes(("seq", bl[2])) + _block_nodes(("seq", bl[3]))
