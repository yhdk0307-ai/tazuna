"""overlay（人が採った説明・区分け・図）を生成 graph に重ねる。規則は図エンジンの overlay_merge と同じ（GRAPH_CONTRACT §7.5）。"""
from __future__ import annotations


def apply_overlay(project: dict, ov: dict) -> dict:
    nodes = {n["id"]: n for n in project["graph"]["nodes"]}
    for o in ov.get("nodes", []):
        n = nodes.get(o["id"])
        if n is None:
            project["graph"]["nodes"].append(dict(o))
            nodes[o["id"]] = project["graph"]["nodes"][-1]
            continue
        for k, v in o.items():
            if k == "tags":
                n["tags"] = sorted(set(n.get("tags", [])) | set(v))
            elif k == "props":
                n["props"] = {**n.get("props", {}), **v}
            elif k != "id":
                n[k] = v
    edges = {e["id"]: i for i, e in enumerate(project["graph"]["edges"])}
    for e in ov.get("edges", []):
        if e["id"] in edges:
            project["graph"]["edges"][edges[e["id"]]] = dict(e)
        else:
            project["graph"]["edges"].append(dict(e))
    views = {d["meta"]["id"]: i for i, d in enumerate(project["diagrams"])}
    for d in ov.get("diagrams", []):
        if d["meta"]["id"] in views:
            project["diagrams"][views[d["meta"]["id"]]] = d
        else:
            project["diagrams"].append(d)
    project["project"].update(ov.get("project", {}))
    return project
