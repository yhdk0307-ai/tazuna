"""全体地図 / Overview map: ファイルを層の帯（入口・中核・物性や道具）に並べた図。

層は 3 段で決まる（説明と同じ流れ）:
  1. 規則で下書き（ここ）。rules.json の "layers"（上 → 下）の match、無ければファイル名と呼び出しの向き
  2. AI が提案（overlay.proposals.json の set-props で props.layer と props.reason）
  3. 人が ✓ → overlay に入る → build で props.layer が勝つ
帯の配置は図エンジンの layerBands（GRAPH_CONTRACT §21）をそのまま使う（select.layerBy "tag:layer:"）。
"""
from __future__ import annotations

import fnmatch

DEFAULT_LAYERS = [
    {"id": "entry", "label": "入口 / Entry"},
    {"id": "core", "label": "中核 / Core"},
    {"id": "data", "label": "物性・道具 / Data & Utility"},
]
ENTRY_WORDS = {"main", "__main__", "cli", "app", "run", "manage", "start"}
DATA_WORDS = {"util", "utils", "helper", "helpers", "common", "const", "constants", "config", "settings",
              "unit", "units", "table", "tables", "types", "io", "data"}


def _module_of(nid: str, modules: set) -> str | None:
    head = nid.split("#", 1)[0]
    return head if head in modules else None


def _degrees(project: dict, modules: set) -> tuple[dict, dict]:
    """ファイルどうしの呼び出し・import（自分自身は数えない）: (呼ぶ先, 呼ばれ元)。"""
    out = {m: set() for m in modules}
    inn = {m: set() for m in modules}
    for e in project["graph"]["edges"]:
        if e.get("rel") not in ("calls", "imports"):
            continue
        a, b = _module_of(e["from"], modules), _module_of(e["to"], modules)
        if a and b and a != b:
            out[a].add(b)
            inn[b].add(a)
    return out, inn


def draft(mid: str, layers: list, out: set, inn: set) -> tuple[str, str]:
    """(層 id, 理由)。規則の match が先、無ければファイル名、最後に呼び出しの向き。"""
    rel = mid.split("/", 1)[-1]
    for lay in layers:
        if any(fnmatch.fnmatch(rel, p) or fnmatch.fnmatch(mid, p) for p in lay.get("match", [])):
            return lay["id"], "規則の match に合う"
    top, mid_l, bottom = layers[0]["id"], layers[len(layers) // 2]["id"], layers[-1]["id"]
    words = set(rel.rsplit("/", 1)[-1].rsplit(".", 1)[0].lower().split("_"))
    if words & ENTRY_WORDS:
        return top, "ファイル名が入口の名前"
    if words & DATA_WORDS:
        return bottom, "ファイル名が物性・道具の名前"
    if out and not inn:
        return top, "他を呼ぶが、どこからも呼ばれない"
    if inn and not out:
        return bottom, "他から呼ばれるだけで何も呼ばない"
    return mid_l, "呼ぶ・呼ばれるの両方がある" if out else "ほかのファイルとつながらない"


def overview_view(project: dict, layers: list | None) -> dict | None:
    """全体地図の図。ファイルが 2 つ未満なら作らない。"""
    layers = layers or DEFAULT_LAYERS
    nodes = [n for n in project["graph"]["nodes"] if n.get("type") == "module"]
    if len(nodes) < 2:
        return None
    ids = {lay["id"] for lay in layers}
    modules = {n["id"] for n in nodes}
    out, inn = _degrees(project, modules)
    for n in nodes:
        p = n.setdefault("props", {})
        if p.get("layer") in ids:                                  # 人が ✓ した層（overlay）が勝つ
            p.setdefault("layerSource", "overlay")
        else:
            p["layer"], p["layerReason"] = draft(n["id"], layers, out[n["id"]], inn[n["id"]])
            p["layerSource"] = "rule"
        tags = [t for t in n.get("tags", []) if not t.startswith("layer:")]
        n["tags"] = tags + [f"layer:{p['layer']}"]
    used = {n["props"]["layer"] for n in nodes}
    members = {lay["id"]: sorted(n["id"] for n in nodes if n["props"]["layer"] == lay["id"]) for lay in layers}
    return {"meta": {"id": "overview", "title": "全体地図 / Overview map", "projection": "flat",
                     "caption": "ファイルを層の帯に並べた全体の地図（上が入口、下が物性・道具）。箱を開くと中の関数、さらにソースの行"},
            # 層は上 → 下に宣言する。図エンジンは z の大きい層を上の帯に積む（§21.3）
            "layers": [{"id": lay["id"], "label": lay["label"], "z": len(layers) - i}
                       for i, lay in enumerate(layers) if lay["id"] in used],
            # 帯の枠と名前（GRAPH_CONTRACT §23.1 の段の帯。幅は図エンジンがそろえる）
            "groups": [{"id": f"plate_{lay['id']}", "kind": "platform", "label": lay["label"], "layer": lay["id"],
                        "members": members[lay["id"]]} for lay in layers if lay["id"] in used],
            "select": {"ids": sorted(modules), "depth": 0, "lift": True, "rels": ["calls"], "layerBy": "tag:layer:"},
            "layout": {"algorithm": "layered", "direction": "TB", "liftLabel": "count", "quietEdges": True},
            "nodes": []}


def drafted(project: dict) -> int:
    return sum(1 for n in project["graph"]["nodes"] if n.get("props", {}).get("layerSource") == "rule")
