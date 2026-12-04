"""分解の決まり: どの箱から掘っても、最後はソースの行に着く。

- 抽象の箱（モデル・計算の段）は 1 段下の図へのリンクを持つ。ここで足す:
  モデル → 計算の段の図、段 → その段の関数だけの図（関数が 1 つなら、その掘り下げ図かソースの行へ直接）
- 関数の箱は掘り下げ図か、ソースの行（props.path）を持つ
- 図を作るたびに、どこへもつながらない箱（行き止まり）を数える。始め・終わり・続きの印・注記は数えない
"""
from __future__ import annotations

SKIP_TYPES = {"ellipse", "circle", "note"}      # 始め・終わり・続きの印・注記
STRUCTURE = {"nested", "tree"}                    # フォルダの木（箱はフォルダ・ファイルそのもの）


def stage_view_id(stage_id: str) -> str:
    return "stage~" + stage_id.split("/", 1)[-1].replace("/", "_")


def link_stages(project: dict) -> int:
    """計算の段の箱から、その段の関数だけの図へつなぐ。作った図の数を返す。"""
    views = {d["meta"]["id"]: d for d in project["diagrams"]}
    flow = views.get("flow")
    if not flow:
        return 0
    nodes = {n["id"]: n for n in project["graph"]["nodes"]}
    drill = {d["meta"]["id"] for d in project["diagrams"] if d["meta"]["id"].startswith("flow~")}
    alloc: dict[str, list[str]] = {}
    for e in project["graph"]["edges"]:
        if e.get("rel") == "allocates" and e["to"] in nodes:
            alloc.setdefault(e["from"], []).append(e["to"])
    from .flow import drill_view_id
    overrides = {n["id"]: n for n in flow.get("nodes", [])}
    made = 0
    for sid, fns in alloc.items():
        if "flow" not in nodes.get(sid, {}).get("tags", []):
            continue
        ov = overrides.setdefault(sid, {"id": sid})
        if len(fns) == 1:                          # 関数が 1 つ: 図を作らず、その掘り下げ図かソースの行へ
            fn = fns[0]
            if drill_view_id(fn) in drill:
                ov["link"] = drill_view_id(fn)
            else:
                p = nodes[fn].get("props", {})
                sp = nodes[sid].setdefault("props", {})
                for k in ("path", "line"):
                    if k in p and k not in sp:
                        sp[k] = p[k]
            continue
        vid = stage_view_id(sid)
        ov["link"] = vid
        if vid in views:
            continue
        name = nodes[sid].get("name", sid)
        project["diagrams"].append({
            "meta": {"id": vid, "title": f"段: {name}", "projection": "flat",
                     "caption": f"段「{name}」で働く関数と、その呼び出し。箱を開くとソースの行、「↓」の箱は掘り下げられる"},
            "select": {"ids": fns, "rels": ["calls"]},
            "layout": {"algorithm": "layered", "direction": "TB"},
            "nodes": [{"id": fn, "link": drill_view_id(fn)} for fn in fns if drill_view_id(fn) in drill]})
        made += 1
    flow["nodes"] = list(overrides.values())
    detail = views.get("flow_detail")                # 「各段でどの関数が働くか」の段の箱も同じ先へ
    if detail is not None:
        have = {n["id"]: n for n in detail.get("nodes", [])}
        for sid, ov in overrides.items():
            if ov.get("link"):
                have.setdefault(sid, {"id": sid}).setdefault("link", ov["link"])
        detail["nodes"] = list(have.values())
    return made


def link_model(project: dict) -> None:
    """インターフェース図の中央のモデルの箱 → 計算の段の図（無ければフローチャート）。"""
    ids = {d["meta"]["id"] for d in project["diagrams"]}
    target = "flow" if "flow" in ids else ("flowchart" if "flowchart" in ids else None)
    for d in project["diagrams"]:
        if d["meta"]["id"] == "interface" and target:
            for v in d.get("nodes", []):
                if v["id"] == "if~model" and not v.get("link"):
                    v["link"] = target


def _boxes(project: dict, d: dict, nodes: dict, edges: list) -> list[tuple[dict, dict]]:
    """図に出る箱を（図の箱, graph のノード）で返す。select の図は図エンジンの選び方をおおまかに真似る。"""
    if d.get("layout", {}).get("algorithm") == "none" or not d.get("select"):
        return [(v, nodes.get(v.get("entityId", v["id"]), {})) for v in d.get("nodes", [])]
    s = d["select"]
    if s.get("mode") == "nested" or d["meta"]["id"] in STRUCTURE:
        return []
    cand = list(nodes.values())
    if s.get("ids"):
        want = set(s["ids"])
        cand = [n for n in cand if n["id"] in want]
    if s.get("types"):
        cand = [n for n in cand if n.get("type") in s["types"]]
    if s.get("tags"):
        cand = [n for n in cand if set(n.get("tags", [])) & set(s["tags"])]
    if s.get("connectedOnly") and s.get("rels"):
        touched = {x for e in edges if e.get("rel") in s["rels"] for x in (e["from"], e["to"])}
        cand = [n for n in cand if n["id"] in touched]
    ov = {v["id"]: v for v in d.get("nodes", [])}
    return [(ov.get(n["id"], {"id": n["id"]}), n) for n in cand]


def dead_ends(project: dict) -> list[tuple[str, str]]:
    """（図 id, 箱の名前）の一覧。図へのリンクもソースの行も持たない箱。"""
    nodes = {n["id"]: n for n in project["graph"]["nodes"]}
    out = []
    for d in project["diagrams"]:
        for v, ent in _boxes(project, d, nodes, project["graph"]["edges"]):
            if v.get("link") or ent.get("type") in SKIP_TYPES or "interface-model" in ent.get("tags", []):   # モデルの箱は入口のボタンを入れる枠
                continue
            if ent.get("props", {}).get("path"):
                continue
            out.append((d["meta"]["id"], (v.get("label") or ent.get("name") or v["id"]).replace("\n", " ")))
    return out
