"""図の分類の決まり: 図は「概要 → 構成 / フロー → ソースの行」の木に並ぶ。

- 概要（モデル概要）: 入力・出力・前提・制約。「構成」「計算フロー」「コードの流れ」の箱から下の図へ下りる
- 構成（何でできているか）: モジュール構成 → 関数構成。組み込みならブロック図・ROS 図も構成
- フロー（どう動くか）: 計算フロー（Step 1〜N）→ Step の図 → 関数の掘り下げ、コードの流れ（フローチャート）→ 関数の掘り下げ
- 中身が別の図と重なる図は作らない（ディレクトリ＝左の MODEL の木、計算フローと関数＝段の図、
  関数の呼び出し関係＝段の図かフローチャートがあるとき）
- どこからもつながらない掘り下げ図は残さない（呼ぶ関数のある図の下へ、無ければフローチャートの下へ）
図の木は図どうしのリンクで決まる（図エンジンの VIEWS も同じ形に並ぶ）。

名前の決まり: 図・枠・道具や人が付けた箱の名前は「日本語 / English」の併記（箱は 1 行目が日本語、2 行目が英語）。
ファイル・関数・変数はコードの名前のまま。説明文は日本語の文。英語名は props.nameEn（無ければ日本語だけのまま残し、
build が数えて知らせる）。
"""
from __future__ import annotations

import re

TITLES = {"interface": "モデル概要 / Model overview", "overview": "全体地図 / Overview map", "modules": "モジュール構成 / Module structure",
          "nested": "関数構成 / Function structure", "flow": "計算フロー / Computation flow",
          "flowchart": "コードの流れ / Code flow", "calls": "関数の呼び出し関係 / Call graph",
          "blocks": "機能ブロック / Function blocks", "ros_graph": "ROS ノード / ROS graph"}
JA = re.compile(r"[\u3040-\u309f\u30a0-\u30fa\u30fc-\u30ff\u4e00-\u9fff]")   # 「・」は日本語に数えない
EN = re.compile(r"[A-Za-z0-9+\u0370-\u03ff][A-Za-z0-9\u0370-\u03ff ,'’()）\-–:;?!.&/·²³%+→↓↑×]*")
CODE = re.compile(r"_|=|\w\.\w|\w\(|^[a-z]+[A-Z]")         # snake_case・代入・a.b・呼び出し・camelCase
FLOW_COLS = 3
STRUCTURE_VIEWS = ("modules", "blocks", "ros_graph")
BUTTON = {"w": 240, "h": 64, "style": {"fill": "#e0f2fe", "stroke": "#0369a1", "strokeWidth": 2, "fontSize": 16, "bold": True}}
BOX = {"w": 360, "h": 90, "style": {"fill": "#ffffff", "stroke": "#111827", "strokeWidth": 3, "fontSize": 20, "bold": True}}


def _ids(project: dict) -> dict:
    return {d["meta"]["id"]: d for d in project["diagrams"]}


def prune(project: dict) -> None:
    """中身が別の図と重なる図を外す。"""
    views = _ids(project)
    stages = any(v.startswith("stage~") for v in views)
    drop = {"tree"}
    if stages:
        drop.add("flow_detail")
    if stages or "flowchart" in views:
        drop.add("calls")
    project["diagrams"] = [d for d in project["diagrams"] if d["meta"]["id"] not in drop]


def _add_node(project: dict, nid: str, ntype: str, name: str) -> None:
    if not any(n["id"] == nid for n in project["graph"]["nodes"]):
        project["graph"]["nodes"].append({"id": nid, "type": ntype, "name": name})


def _below(d: dict) -> float:
    return max((n["y"] + n.get("h", 60) for n in d.get("nodes", []) if "y" in n), default=0) + 80


def overview_boxes(project: dict) -> None:
    """概要の図に「構成」「フロー」の箱を足し、下の図へつなぐ。"""
    views = _ids(project)
    ov = views.get("interface")
    if not ov:
        return
    boxes = [("if~map", "全体地図\nOverview map", "overview" if "overview" in views else None),
             ("if~structure", "構成\nStructure", next((v for v in STRUCTURE_VIEWS if v in views), None)),
             ("if~flow", "計算フロー\nComputation flow", "flow" if "flow" in views else None),
             ("if~code", "コードの流れ\nCode flow", "flowchart" if "flowchart" in views else ("calls" if "calls" in views else None))]
    boxes = [b for b in boxes if b[2]]
    ents = {n["id"]: n for n in project["graph"]["nodes"]}
    if "overview" not in views and "if~structure" in ents:     # 全体地図を構成図に統合したとき、層の説明は構成の歩へ寄せる
        mp, sp = ents.get("if~map", {}).get("props", {}), ents["if~structure"].setdefault("props", {})
        both_template = mp.get("say") and sp.get("say")          # 型で書いた説明（say を持つ）どうしなら説明も寄せる
        for k in ("tourNote", "tourSay") + (("description", "say") if both_template else ()):
            if mp.get(k) and sp.get(k) and mp[k] not in sp[k]:
                sp[k] = mp[k] + ("" if mp[k].endswith(("。", ".")) else "。") + sp[k]
    titles = {d["meta"]["id"]: d["meta"].get("title", d["meta"]["id"]).split(" / ")[0] for d in project["diagrams"]}
    say = {"if~map": "ファイルを層（入口・中核・物性や道具）の帯に並べた全体の地図。箱を開くと中の関数、さらにソースの行へ。",
           "if~structure": "何でできているか。" + " → ".join(titles[v] for v in ("modules", "nested", "blocks", "ros_graph") if v in views) + " の順に下りる。",
           "if~flow": "何をどの順に計算するか（人が決めた処理ステップ）。Step の図から関数の掘り下げ、ソースの行へ下りる。",
           "if~code": "コードが実際にどう動くか（関数を呼ぶ順）。関数の掘り下げ、ソースの行へ下りる。"}
    model = next((n for n in ov["nodes"] if n["id"] == "if~model"), None)
    if model is not None:                                          # 入口はモデルの箱の中のボタン（項目と同じ形・並びにしない）
        model.pop("link", None)
        bw, bh, gap = model["w"] - 40, BUTTON["h"], 20
        x, y = model.get("x", 0) + 20, model.get("y", 0) + model["h"] - len(boxes) * (bh + gap)
    else:
        bw, bh, gap = BUTTON["w"], BUTTON["h"], 20
        x, y = 0, _below(ov)
    head = []                                                      # 図の木はリンクの順にたどられるので、先頭に置く
    for nid, name, target in boxes:
        _add_node(project, nid, "rect", name)
        ent = next(n for n in project["graph"]["nodes"] if n["id"] == nid)
        ent.setdefault("props", {}).setdefault("description", say[nid])
        ent["props"].setdefault("descriptionSource", "source")
        ov["nodes"] = [n for n in ov["nodes"] if n["id"] != nid]
        node = {"id": nid, "entityId": nid, "type": "rounded", "label": name, "link": target, "w": bw, "h": bh,
                "style": dict(BUTTON["style"])}
        if ov.get("layout", {}).get("algorithm") == "none":
            node.update(x=round(x), y=round(y))
        head.append(node)
        y += bh + gap
    if model is not None and ov.get("layout", {}).get("algorithm") != "none":
        # 自動配置: ボタンはモデルの箱の中（GRAPH_CONTRACT §89 の inside。エンジンが下半分に縦に積む）
        ent = next((n for n in project["graph"]["nodes"] if n["id"] == "if~model"), {})
        if not model.get("label"):
            model["label"] = ent.get("name") or ""
        for n in head:
            n["inside"] = "if~model"
        ov["nodes"] = head + ov["nodes"]
    elif model is not None:                                        # モデルの箱を先に描き、ボタンを上に重ねる
        ov["nodes"] = [model] + head + [n for n in ov["nodes"] if n is not model]
    else:
        ov["nodes"] = head + ov["nodes"]


def describe_model(project: dict) -> None:
    """モデルの箱: 計算の段があれば、その順を説明にする。"""
    stages = [n for n in project["graph"]["nodes"] if "flow" in n.get("tags", []) and n.get("type") != "note"]
    order = {e["from"]: e["to"] for e in project["graph"]["edges"] if e.get("rel") == "flow"}
    heads = [n["id"] for n in stages if n["id"] not in order.values()]
    seq, cur = [], heads[0] if heads else None
    while cur and cur not in seq:
        seq.append(cur)
        cur = order.get(cur)
    names = {n["id"]: n.get("name", n["id"]).split("\n")[0] for n in stages}
    items = [n for n in project["graph"]["nodes"] if "interface" in n.get("tags", [])]
    outs = sum(1 for n in items if n.get("props", {}).get("category") == "outputs")
    for n in project["graph"]["nodes"]:
        if n["id"] == "if~model":
            p = n.setdefault("props", {})
            if not p.get("description"):
                how = (" → ".join(names[s] for s in seq) + " の順に計算する。") if seq else "中身は「フロー」の箱から下りる。"
                p["description"] = f"モデル本体。周りの {len(items) - outs} 項目を受け取り、{outs} 項目を出す。" + how
                p["descriptionSource"] = "source"


def link_nested(project: dict) -> None:
    """モジュール構成 → 関数構成。"""
    views = _ids(project)
    mod, nested = views.get("modules"), views.get("nested")
    if not mod or not nested or any(n.get("link") == "nested" for n in mod.get("nodes", [])):
        return
    _add_node(project, "mod~to~nested", "note", "関数構成 ↓\nFunction structure")
    node = {"id": "mod~to~nested", "entityId": "mod~to~nested", "label": "関数構成 ↓\nFunction structure", "link": "nested"}
    if mod.get("layout", {}).get("algorithm") == "none":
        node.update(x=40, y=round(_below(mod)), w=260, h=60)
    mod.setdefault("nodes", []).append(node)


def adopt_orphans(project: dict) -> None:
    """どこからもつながらない掘り下げ図を、呼ぶ関数のある図の下へ。無ければフローチャートの下へ。"""
    views = _ids(project)
    linked = {n.get("link") for d in project["diagrams"] for n in d.get("nodes", [])}
    callers: dict[str, set] = {}
    for e in project["graph"]["edges"]:
        if e.get("rel") == "calls":
            callers.setdefault(e["to"], set()).add(e["from"])
    names = {n["id"]: n.get("name", n["id"]) for n in project["graph"]["nodes"]}
    for vid, d in views.items():
        if not vid.startswith("flow~") or vid in linked:
            continue
        fn = d.get("meta", {}).get("entity") or next(
            (n for n in names if n.endswith("#" + vid.split("~", 1)[1])), None)
        host = next((h for h in views.values() if fn and callers.get(fn, set()) & set(h.get("select", {}).get("ids", []))), None)
        if host:
            caller = sorted(callers[fn] & set(host["select"]["ids"]))[0]
            host.setdefault("nodes", []).append({"id": caller, "link": vid})
            continue
        nested = views.get("nested")                               # 浮いた箱は置かない。関数構成の中の、その関数の箱から開く
        if nested is None or not fn:
            continue
        nested.setdefault("nodes", []).append({"id": fn, "link": vid, "label": fn.split("#")[-1] + " ↓", "w": 180, "h": 44})
        ent = next((n for n in project["graph"]["nodes"] if n["id"] == fn), None)
        if ent is not None:
            ent.setdefault("props", {}).setdefault("drills", []).append(vid)


def rename(project: dict) -> None:
    for d in project["diagrams"]:
        if d["meta"]["id"] in TITLES:
            d["meta"]["title"] = TITLES[d["meta"]["id"]]


def _stage_order(project: dict) -> list:
    stages = {n["id"] for n in project["graph"]["nodes"] if "flow" in n.get("tags", []) and n.get("type") != "note"}
    order = {e["from"]: e["to"] for e in project["graph"]["edges"] if e.get("rel") == "flow"}
    cur = next((s for s in sorted(stages) if s not in order.values()), None)
    seq = []
    while cur and cur not in seq:
        seq.append(cur)
        cur = order.get(cur)
    return seq + sorted(stages - set(seq))


def bilingual(project: dict) -> None:
    """人や AI が付けた名前（props.nameEn）を 2 行目に足す。計算の段は処理ステップ（Step N）と呼ぶ。"""
    ents = {n["id"]: n for n in project["graph"]["nodes"]}
    grown = set()
    for n in ents.values():
        en = n.get("props", {}).get("nameEn")
        lines = n.get("name", "").split("\n")
        if not en or not JA.search(lines[0]) or en in lines[1:] or lines[0].endswith(f" / {en}"):
            continue
        lines.insert(1, en)                                        # 2 行目が英語、コードの名前はその下（1 行に並べると切れる）
        n["name"] = "\n".join(lines)
        grown.add(n["id"])
    for d in project["diagrams"]:                                  # 行が増えた箱は高くする
        for vn in d.get("nodes", []):
            if vn.get("entityId", vn["id"]) in grown and "h" in vn and "label" not in vn:
                vn["h"] += 18
    views = _ids(project)
    for i, sid in enumerate(_stage_order(project), 1):
        ent = ents[sid]
        ja, _, en = ent.get("name", sid).partition("\n")
        v = views.get(f"stage~{sid.split('/', 1)[-1]}")
        if v:
            v["meta"]["title"] = f"Step {i} {ja}" + (f" / {en}" if en else "")
            v["meta"]["caption"] = f"Step {i}「{ja}」で働く関数と、その呼び出し。箱を開くとソースの行、「↓」の箱は掘り下げられる"
    flow = views.get("flow")
    if flow is not None:                                           # 計算フローは 1 段 FLOW_COLS 箱で折り返す（Z の字に読む・1 画面に入る）
        have = {vn.get("entityId", vn["id"]): vn for vn in flow.get("nodes", [])}
        placed = []
        for sid in _stage_order(project):
            vn = have.pop(sid, None) or {"id": sid}
            for k in ("x", "y"):
                vn.pop(k, None)
            vn.update(w=260, h=70)
            placed.append(vn)
        flow["nodes"] = placed + list(have.values())
        # 位置は図エンジン: LR の鎖を FLOW_COLS 箱の帯に折る（GRAPH_CONTRACT §86 maxBandLength）
        flow["layout"] = {"algorithm": "layered", "direction": "LR"}
        flow.setdefault("select", {})["rels"] = ["-"]                   # 線は下の明示の edges だけ（[] はすべての関係になる）
        flow["edges"] = [{"id": f"flow~e{i}", "from": placed[i]["id"], "to": placed[i + 1]["id"]}
                         for i in range(len(placed) - 1)]
        flow["meta"]["caption"] = "処理ステップ（左から右、段の終わりで次の段へ）。箱を開くと Step の図"


def _code_names(project: dict) -> set:
    """コードの名前（ファイル・関数・クラス・変数）。英訳の代わりにしない。"""
    out = set()
    for n in project["graph"]["nodes"]:
        if "#" not in n["id"] and "/" not in n["id"] and not n["id"].startswith("if~out~"):   # 図だけの箱（fc~main~start など）は除く
            continue
        tail = n["id"].split("#")[-1].split("~")[-1]
        out |= {tail, tail.split(".")[-1], n["id"].split("/")[-1]}
    return out


def _english(text: str, ja_part: str, code: set) -> bool:
    t = text.strip()
    if not EN.fullmatch(t) or CODE.search(t) or t in code or re.split(r"[\s(\[:]", t)[0] in code:
        return False                                               # 「hull : HullInput」「drift (7,)」はコードの名前
    latin = set(re.findall(r"[A-Za-z0-9]+", ja_part))               # 「RAO 算出 / RAO」は英訳ではない
    return not set(re.findall(r"[A-Za-z0-9]+", t)) <= latin


def _translated(text: str, code: set) -> bool:
    """日本語を含む行ごとに英訳があるか（同じ行の「/ English」か、次の行の English）。"""
    lines = text.split("\n")
    for i, line in enumerate(lines):
        if not JA.search(line):
            continue
        last = max(m.end() for m in JA.finditer(line))           # 日本語の後ろの「/ English」
        m = re.search(r"(?:^|[\s）)])/\s(.+)$", line[last:])       # 「λ/L / Wavelength λ/L」の λ/L は区切りではない
        if m and _english(m.group(1), line[:last], code):
            continue
        if i + 1 < len(lines) and _english(lines[i + 1], line, code):
            continue
        return False
    return True


def japanese_only(project: dict) -> list:
    """英訳の無い日本語の名前（図の名前・箱のラベル・枠）を数える。コードの名前（変数・関数）は英訳とみなさない。"""
    ents = {n["id"]: n for n in project["graph"]["nodes"]}
    code = _code_names(project)
    found = []
    for d in project["diagrams"]:
        names = [("図", d["meta"].get("title", ""))]
        for vn in d.get("nodes", []):
            e = ents.get(vn.get("entityId", vn["id"]), {})
            names.append((vn["id"], vn.get("label") or e.get("name", "")))
        for g in d.get("groups", []):
            names.append((g.get("id", ""), (g.get("label") or "").split(" — ")[0]))
        for key, text in names:
            if text and JA.search(text) and not _translated(text, code):
                found.append((d["meta"]["id"], key, text.replace("\n", " ")))
    return found


def mark_view_only(project: dict) -> None:
    """図にしか出ない箱（概要の項目・フローチャートの箱・Step・注記）に印。MODEL の木は本物のフォルダとファイルだけにする。"""
    kids: dict[str, list] = {}
    for e in project["graph"]["edges"]:
        if e.get("rel") == "contains":
            kids.setdefault(e["from"], []).append(e["to"])
    for n in project["graph"]["nodes"]:
        if n.get("parent"):
            kids.setdefault(n["parent"], []).append(n["id"])
    real = [n["id"] for n in project["graph"]["nodes"] if n.get("type") in ("folder", "file")]
    seen, stack = set(), list(real)
    while stack:
        i = stack.pop()
        if i not in seen:
            seen.add(i)
            stack += kids.get(i, [])
    for n in project["graph"]["nodes"]:
        if n["id"] not in seen and "view-only" not in n.setdefault("tags", []):
            n["tags"].append("view-only")


def arrange(project: dict) -> None:
    prune(project)
    rename(project)
    bilingual(project)
    overview_boxes(project)
    describe_model(project)
    link_nested(project)
    adopt_orphans(project)
    mark_view_only(project)



SIZED_VIEWS = ("interface", "modules", "flow", "blocks")   # 箱を並べて見せる図（重要度で大きさをそろえる）


def apply_importance(project: dict) -> int:
    """箱の重要度（人が ✓ した props.importance。3 主役・2 重要）を graph.nodes[].importance に写し、
    箱を並べて見せる図に layout.sizing = "importance" を付ける（GRAPH_CONTRACT §102）。
    箱の大きさと字の大きさは図エンジンが重要度ごとにそろえる（ここで w/h は変えない）。"""
    count = 0
    for n in project["graph"]["nodes"]:
        v = n.get("importance") or n.get("props", {}).get("importance")
        if v in (2, 3):
            n["importance"] = v
            count += 1
    for d in project["diagrams"]:
        if d["meta"]["id"] in SIZED_VIEWS:
            d.setdefault("layout", {})["sizing"] = "importance"
    return count
