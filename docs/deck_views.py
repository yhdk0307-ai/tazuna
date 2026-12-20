"""deck.json の図（diagrams[]）を graph から作り直す。図ツールで開いたときの 2 枚:

  logic_tree  … 構成ツリー（問い → 主張 → 柱 → 根拠 → 要素…。上から下・段1。select＋tree の自動配置で何段でも）
  storyboard  … ストーリーボード（章を縦・スライドを横・段2）

図の箱は graph のノードを entityId で指すだけで、文言は持たない（文言の正本は graph の name）。
人が図ツールで動かした箱の位置（x / y / w / h）は残し、新しい箱だけを空いている所へ置く。
番号・レイアウト・時間などの副ラベル（sublabel）は図の見出しなので、作り直すたびに書き直す。
提案（props.proposal）の箱は破線で描く。
"""
from deck_model import Deck, is_proposal, kind_of, plan, props

GRID = 20
LAYER = [{"id": "main", "label": "Main", "z": 0, "elevation": 0}]
DASH = "6 4"
CIRCLED = "①②③④⑤⑥⑦⑧⑨"


def _box(n, x, y, w, h, typ="rect", ports=None, style=None, sublabel=None):
    out = {"id": n["id"], "entityId": n["id"], "type": typ, "x": x, "y": y, "w": w, "h": h, "layer": "main"}
    if ports:
        out["ports"] = ports
    st = dict(style or {})
    if is_proposal(n):
        st["dash"] = DASH
    if st:
        out["style"] = st
    if sublabel:
        out["sublabel"] = sublabel
    return out


# ストーリーボードの 1 枚（16:9）。本物は 13.33in 幅（960pt）なので 640px で 2/3 倍。
# 文字は本物の比率（タイトル 20pt → 13px）だと全体を引いたときに読めないので、比率の 1.5 倍にする。
# 文字だけのスライド（メッセージ）は大きく見せる
SW, SH, CHW = 640, 360, 300
FS = {"cover": 30, "title": 20, "head": 18, "body": 16, "message": 30, "callout": 18, "chapter": 40}
PAPER, FIG_FILL = "#ffffff", "#eef1f5"   # スライドの地は白・図の箱は薄い灰
FIG_TAG = {"写真": "［写真］", "ダイアグラム": "［図］", "グラフ": "［グラフ］", "表": "［表］", "イラスト": "［イラスト］"}


def _mini(id_, x, y, w, h, label=None, entity=None, typ="rect", size=11, bold=False, sub=None, dash=None, fill=None, stroke=None):
    out = {"id": id_, "type": typ, "x": int(x), "y": int(y), "w": int(w), "h": int(h), "layer": "main",
           "style": {"fontSize": size, **({"bold": True} if bold else {}), **({"dash": dash} if dash else {}),
                     **({"fill": fill} if fill else {}), **({"stroke": stroke} if stroke else {})}}
    if entity:
        out["entityId"] = entity
    if label is not None:
        out["label"] = label
    if sub:
        out["sublabel"] = sub
    return out


def _stack(items, x, y, w, h, gap=8, cap=64):
    """縦に等分して並べる（1 つあたり最大 cap。図は cap=None で高さいっぱい）。"""
    if not items:
        return []
    each = (h - gap * (len(items) - 1)) / len(items)
    each = min(cap, each) if cap else each
    return [(it, x, y + i * (each + gap), w, each) for i, it in enumerate(items)]


def _slide_boxes(s, item, lay, x0, y0):
    """スライド 1 枚の中身の箱。item は plan() の 1 枚（提案のスライドは None）。"""
    sid, P = s["id"], 16
    W = SW - 2 * P
    # 白い下地（グループの塗りは図ツールの CSS に負けるので、箱を 1 枚敷く。いちばん下に描かれる）
    out = [_mini(f"sb_{sid}_bg", x0 + 1, y0 + 1, SW - 2, SH - 2, label="", fill=PAPER, stroke=PAPER)]
    lid = lay.get("id")
    if lid == "cover":
        out.append(_mini(f"sb_{sid}_t", x0 + P, y0 + 110, W, 72, entity=sid, typ="text", size=FS["cover"], bold=True))
        cy, ch = y0 + 200, SH - 200 - P
    else:
        out.append(_mini(f"sb_{sid}_t", x0 + P, y0 + 24, W, 60, entity=sid, typ="text", size=FS["title"], bold=True))
        cy, ch = y0 + 90, SH - 90 - P
    cx = x0 + P
    if not item:
        return out
    body = [t for t in item["body"] if t["id"] not in {c["id"] for c in item["callout"]}]
    figs = item["figures"] + item.get("sketches", [])   # 下書き（sketch）もストーリーボードには描く

    def text_box(t, x, y, w, h, size=FS["body"]):
        return _mini(t["id"], x, y, w, h, entity=t["id"], typ="text", size=size, dash=DASH if is_proposal(t) else None)

    def fig_box(f, x, y, w, h):
        fp = props(f)
        if fp.get("icon"):   # 簡単なイラスト: 図ツールのアイコン（Tabler）を大きく描き、下にキャプション
            out = _mini(f["id"], x, y, w, h, entity=f["id"], typ="pictogram", size=FS["body"])
            out["icon"] = fp["icon"]
            return out
        tag = FIG_TAG.get(fp.get("figure_type"), "［図］")
        return _mini(f["id"], x, y, w, h, entity=f["id"], size=FS["body"], sub=tag, dash=DASH, fill=FIG_FILL)

    def fig_col(f):
        c = props(f).get("column")
        return c if isinstance(c, int) else None

    if lay.get("columns"):
        n = lay["columns"]
        heads = (props(s).get("columns") or [])[:n]
        cw = (W - 20 * (n - 1)) / n
        foot = 40 if item["callout"] else 0
        for i in range(n):
            x = cx + i * (cw + 20)
            out.append(_mini(f"sb_{sid}_h{i}", x, cy, cw, 30, label=heads[i] if i < len(heads) else "", typ="text", size=FS["head"], bold=True))
            col = item["columns"][i] if i < len(item["columns"]) else []
            cfigs = [f for f in figs if fig_col(f) == i]   # 列の頭のイラスト・図（figure の column）
            top = cy + 36
            if cfigs:
                fh = (ch - 36 - foot) * 0.55
                out += [fig_box(f, *r) for f, *r in _stack(cfigs, x, top, cw, fh, cap=None)]
                top += fh + 8
            out += [text_box(t, *r) for t, *r in _stack(col, x, top, cw, cy + ch - foot - top)]
        for k, t in enumerate(item["callout"][:1]):
            big = any(fig_col(f) is not None for f in figs)   # 列の頭に図がある＝まとめも一段大きく（HTML・PPTX と同じ）
            out.append(text_box(t, cx, cy + ch - 32, W, 32, size=FS["title"] + 2 if big else FS["callout"]))
        return out
    nh = props(s).get("next_hint")   # 右下の「実施例は次ページ」（HTML・PPTX と同じ場所）
    if nh:
        out.append(_mini(f"sb_{sid}_next", x0 + SW - P - 160, y0 + SH - 20, 160, 16, label=nh, typ="text", size=FS["body"] - 4))
    if lid in ("figure_text", "figure_only"):
        r = props(s).get("figure_ratio")
        fw = W * ((r if isinstance(r, (int, float)) and not isinstance(r, bool) else 0.64) - 0.02 if lid == "figure_text" else 1)
        gc = props(s).get("figure_grid")   # 複数の図（スクリーンショット・イラスト）を n 列の格子に並べ、横を矢印でつなぐ
        if gc and figs:
            rows = -(-len(figs) // gc)
            gw, gh = (fw - 28 * (gc - 1)) / gc, (ch - 12 * (rows - 1)) / rows
            for k, f in enumerate(figs):
                r, c = divmod(k, gc)
                fx, fy = cx + c * (gw + 28), cy + r * (gh + 12)
                out.append(fig_box(f, fx, fy, gw, gh))
                if c:   # 矢印は線ではなく「→」の文字で描く（線は白い下地の下に隠れるため）
                    out.append(_mini(f"sb_{sid}_a{k}", fx - 28, fy + gh / 2 - 14, 28, 28, label="→", typ="text", size=FS["head"], bold=True))
            if lid == "figure_text":
                out += [text_box(t, *r) for t, *r in _stack(body, cx + fw + 16, cy, W - fw - 16, ch)]
            return out
        out += [fig_box(f, *r) for f, *r in _stack(figs or [], cx, cy, fw, ch, cap=None)] if figs else \
            [_mini(f"sb_{sid}_fig", cx, cy, fw, ch, label="（図・写真・グラフ：未定）", size=FS["body"], dash=DASH, fill=FIG_FILL)]
        if lid == "figure_text":
            out += [text_box(t, *r) for t, *r in _stack(body, cx + fw + 16, cy, W - fw - 16, ch)]
        return out
    if lid == "message":
        out += [text_box(t, *r, size=FS["message"]) for t, *r in _stack(body, cx + 20, cy + 20, W - 40, ch - 40, cap=None)]
        out += [fig_box(f, *r) for f, *r in _stack(figs, cx, cy + ch - 60, W, 60)]
        return out
    out += [text_box(t, *r) for t, *r in _stack(body, cx, cy, W, ch)]
    return out


def build_views(raw, typedef):
    d = Deck(raw)

    # 本編の番号（提案は数えない）
    no = {}
    for ch in d.kids(d.deck["id"], ("chapter",)):
        for s in d.kids(ch["id"], ("slide",)):
            no[s["id"]] = len(no) + 1
    layouts = {l["id"]: l for l in typedef.get("layouts", [])}

    # ── 構成ツリー（上から下・自動配置） ──
    # 箱の位置は図ツールが graph の contains をたどって決める（select＋tree）。何段でも描け、根拠より下の要素は ▸N で畳む。
    # 図の nodes[] は副ラベル・太字・破線だけの重ね書き（x/y なし）。人が図ツールで動かした箱の x/y と開いた ▸ は残す
    old_lt = next((dg for dg in raw.get("diagrams", []) if dg.get("meta", {}).get("id") == "logic_tree"), None)
    auto = bool(old_lt and old_lt.get("select"))   # 前回も自動配置なら人の手を引き継ぐ（以前の手置きの図の座標は捨てる）
    moved = {n["id"]: n for n in (old_lt or {}).get("nodes", []) if auto and isinstance(n.get("x"), (int, float)) and isinstance(n.get("y"), (int, float))}
    expanded = list((old_lt or {}).get("select", {}).get("expanded", [])) if auto else []
    lt_nodes = []
    lt_root = None

    def lt_box(n, sublabel=None, bold=False):
        out = {"id": n["id"], "entityId": n["id"]}
        if n["id"] in moved:
            out.update({k: moved[n["id"]][k] for k in ("x", "y", "w", "h") if isinstance(moved[n["id"]].get(k), (int, float))})
        st = {"bold": True} if bold else {}
        if is_proposal(n):
            st["dash"] = DASH
        if st:
            out["style"] = st
        if sublabel:
            out["sublabel"] = sublabel
        lt_nodes.append(out)

    def uses_label(n):
        uses = sorted(no[s] for s in d.used_by.get(n["id"], []) if s in no)
        return ("提案 ・ " if is_proposal(n) else "") + ("→ " + " ".join(f"#{u}" for u in uses) if uses else "未使用")

    def points(n):
        for c in d.kids(n["id"], ("point",), proposals=True):
            lt_box(c, uses_label(c))
            points(c)

    if d.claim:
        q = d.question
        lt_root = (q or d.claim)["id"]
        if q:
            lt_box(q, "問い（主張はこの問いへの答え）")
        lt_box(d.claim, bold=True)
        for pn in d.kids(d.claim["id"], ("pillar",), proposals=True):
            lt_box(pn, bold=True)
            for ev in d.kids(pn["id"], ("evidence",), proposals=True):
                lt_box(ev, uses_label(ev))
                points(ev)

    # ── ストーリーボード（章を縦・スライドを横。1 枚 = 16:9 の縮小図） ──
    # 段2で「各スライドで何を・どのレイアウトで見せるか」まで人とすり合わせるため、
    # スライドの枠（グループ）の中にタイトル帯・列・図の箱を実際のレイアウトどおりに置く。
    # 枠の中は作り直すたびに置き直す（中身の正本は graph の text / figure）
    pl = plan(raw, typedef)
    by_slide = {s["node"]["id"]: s for s in pl["slides"]}
    sb_nodes, sb_groups = [], []
    y = 0
    for ch in d.kids(d.deck["id"], ("chapter",), proposals=True):
        slides = d.kids(ch["id"], ("slide",), proposals=True)
        mins = sum(props(s).get("minutes", 0) or 0 for s in slides if not is_proposal(s))
        sb_nodes.append(_box(ch, 0, y, CHW - 40, SH, typ="text", style={"bold": True, "fontSize": FS["chapter"]},
                             sublabel=f'{props(ch).get("section", "")} ・ {mins:g} 分'))
        for j, s in enumerate(slides):
            lay = layouts.get(props(s).get("layout"), {})
            m = props(s).get("minutes")
            label = (f'#{no[s["id"]]}' if s["id"] in no else "提案") + f' {CIRCLED[lay["no"] - 1] if lay.get("no") else ""}{lay.get("label", "")}' \
                + (f" ・ {m:g} 分" if isinstance(m, (int, float)) else "")
            x0 = CHW + j * (SW + 40)
            boxes = _slide_boxes(s, by_slide.get(s["id"]), lay, x0, y)
            sb_nodes += boxes
            grp = {"id": f'sb_{s["id"]}', "label": label, "kind": "container", "x": x0, "y": y, "w": SW, "h": SH,
                   "members": [bx["id"] for bx in boxes]}
            if is_proposal(s):
                grp["style"] = {"dash": DASH}
            sb_groups.append(grp)
        y += SH + 60

    def view(vid, title, caption, nodes, edges, groups=()):
        return {"meta": {"id": vid, "title": title, "caption": caption, "projection": "flat", "theme": "mono-light", "grid": GRID},
                "layers": LAYER, "groups": list(groups), "nodes": nodes, "edges": edges}

    views = []
    if lt_root:
        lt = view("logic_tree", "構成ツリー", "主張 → 柱 → 根拠 → 要素（段1）。要素は ▸ で開く。破線の箱は AI の提案（残せば採用・消せば却下）。副ラベルは使っているスライドの番号", lt_nodes, [])
        # 最初は根拠まで開く（問い → 主張 → 柱 → 根拠）。その下の要素は ▸N（expanded に足すと開く）
        lt["select"] = {"roots": [lt_root], "rels": ["contains"], "depth": 3 if d.question else 2, "expanded": expanded}
        # wrap: 箱の幅を固定して高さを文に合わせ、根拠の下の要素は字下げで 1 列に積む（兄弟を横に散らさない）
        lt["layout"] = {"algorithm": "tree", "direction": "TB", "hierarchyRel": "contains", "node": {"w": 300, "h": 50, "wrap": True}}
        views.append(lt)
    views.append(view("storyboard", "ストーリーボード", "章を縦・スライドを横（段2）。1 枚 = 16:9 の縮小図（上の帯がアクションタイトル、中が言うこと・図）。枠の左上は番号・レイアウト・時間。［写真］［図］［グラフ］［表］は図の箱", sb_nodes, [], sb_groups))
    return views


def sync_views(raw, typedef):
    """raw の diagrams[] のうち logic_tree / storyboard だけを作り直す（他の図はそのまま）。raw を書き換えて返す。"""
    views = build_views(raw, typedef)
    ids = {v["meta"]["id"] for v in views}
    others = [dg for dg in raw.get("diagrams", []) if dg.get("meta", {}).get("id") not in ids and dg.get("meta", {}).get("id") not in ("logic_tree", "storyboard")]
    raw["diagrams"] = views + others
    if raw["project"].get("entry") not in {dg["meta"]["id"] for dg in raw["diagrams"]}:
        raw["project"]["entry"] = views[0]["meta"]["id"]
    return raw
