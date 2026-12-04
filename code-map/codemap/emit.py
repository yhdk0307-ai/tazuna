"""IR と解決結果 → 図エンジンの project JSON（GRAPH_CONTRACT 準拠）。言語を知らない。"""
from __future__ import annotations

from collections import Counter

from .ir import FileIR, Index
from .link import Links

TYPE_OF = {"class": "block", "function": "function"}    # 図エンジンに class 型が無いので block＋tag "class"


def _desc(props: dict, doc: str | None):
    if doc:
        props["description"] = doc
        props["descriptionSource"] = "source"


def _reachable(entry: str, links: Links, hops: int) -> list[str]:
    """入口から呼び出しの向きに hops 段までたどった記号（図エンジンの neighborsOf は向きを見ないため自前で絞る）。"""
    out: dict[str, list[str]] = {}
    for a, b in links.calls:
        out.setdefault(a, []).append(b)
    seen, frontier = {entry}, [entry]
    for _ in range(hops):
        frontier = [b for a in frontier for b in out.get(a, []) if b not in seen]
        seen.update(frontier)
    return sorted(seen)


def build_project(files: list[FileIR], index: Index, links: Links, *, root_name: str, title: str,
                  visibility: str, entry: str | None, scanned: int, excluded: int, skipped: dict[str, int]) -> dict:
    nodes, edges = [], []
    folders: set[str] = set()

    def contains(parent: str, child: str):
        edges.append({"id": f"contains~{parent}~{child}", "rel": "contains", "from": parent, "to": child})

    def folder(path: str):
        if path in folders:
            return
        folders.add(path)
        parent = path.rsplit("/", 1)[0] if "/" in path else None
        if parent:
            folder(parent)
        node = {"id": path, "type": "folder", "name": path.rsplit("/", 1)[-1]}
        if parent:
            node["parent"] = parent
            contains(parent, path)
        nodes.append(node)

    folder(root_name)
    for f in sorted(files, key=lambda x: x.path):
        parent = f.module.rsplit("/", 1)[0]
        folder(parent)
        props = {"path": f.path, "lang": f.lang}
        _desc(props, f.doc)
        nodes.append({"id": f.module, "type": "module", "name": f.module.rsplit("/", 1)[-1], "parent": parent, "props": props})
        contains(parent, f.module)
        marks: dict = {}
        for m in f.markers:
            mk = {"role": m.role, "line": m.line, "detail": m.detail}
            if m.threshold:
                mk["threshold"] = m.threshold
            if m.loop_line:
                mk["loopLine"] = m.loop_line
            marks.setdefault(m.symbol, []).append(mk)
        for s in f.symbols:
            p = {"path": f.path, "line": s.line, "lang": f.lang}
            if s.end_line and s.end_line > s.line:
                p["lineEnd"] = s.end_line            # 終わりの行（コードの行から箱を引く・図ツールの連動表示）
            if s.id in marks:
                p["markers"] = marks[s.id]
            _desc(p, s.doc)
            node = {"id": s.id, "type": TYPE_OF[s.kind], "name": s.id.split("#", 1)[1], "parent": s.parent, "props": p}
            if s.kind == "class":
                node["tags"] = ["class"]
            nodes.append(node)
            contains(s.parent, s.id)

    for (a, b), n in sorted(links.imports.items()):
        edges.append({"id": f"imports~{a}~{b}", "rel": "imports", "from": a, "to": b, **({"props": {"count": n}} if n > 1 else {})})
    for (a, b), n in sorted(links.calls.items()):
        edges.append({"id": f"calls~{a}~{b}", "rel": "calls", "from": a, "to": b, **({"props": {"count": n}} if n > 1 else {})})
    for a, b in sorted(links.bases):
        edges.append({"id": f"generalizes~{a}~{b}", "rel": "generalizes", "from": a, "to": b})

    langs = Counter(f.lang for f in files)
    kinds = Counter(s.kind for f in files for s in f.symbols)
    summary = (" · ".join(f"{k} {v}" for k, v in sorted(langs.items()))
               + f" — モジュール {len(files)} · 関数 {kinds['function']} · クラス {kinds['class']}"
               + f" · import {sum(links.imports.values())} · 呼び出し {sum(links.calls.values())}"
               + f" · 解決できない呼び出し {links.unresolved_calls}（外部・動的。線にしない）")
    if skipped:
        summary += " · 飛ばした " + ", ".join(f"{k} {v}" for k, v in sorted(skipped.items()))

    calls_select = ({"ids": _reachable(entry, links, hops=3), "rels": ["calls"]} if entry and entry in index.symbols
                    else {"rels": ["calls"], "connectedOnly": True})
    diagrams = [
        {"meta": {"id": "modules", "title": "モジュール構成", "projection": "flat",
                  "caption": "どのファイルがどのファイルを取り込むか（import）"},
         "select": {"types": ["module"], "rels": ["imports"]},
         "layout": {"algorithm": "layered", "direction": "LR"}, "nodes": []},
        {"meta": {"id": "calls", "title": "関数の呼び出し関係", "projection": "flat",
                  "caption": (f"入口 {entry.split('#', 1)[1]} から 3 段先まで、どの関数がどの関数を呼ぶか"
                              if entry and entry in index.symbols else "どの関数がどの関数を呼ぶか")},
         "select": calls_select, "layout": {"algorithm": "layered", "direction": "LR"}, "nodes": []},
        {"meta": {"id": "nested", "title": "関数構成 / Function structure", "projection": "flat",
                  "caption": "ファイルの中の関数と、ファイルをまたぐ呼び出し（×N は呼ぶ箇所の数）。クリックで中へ掘る"},
         # ファイルの箱に関数の呼び出しを集約し、呼ぶ側を左・呼ばれる側を右に（GRAPH_CONTRACT §76）。
         # 線は選んだ箱の分だけ濃く、呼び出しは「×N」・1 本は出さない（§75）
         "select": {"ids": sorted(n["id"] for n in nodes if n.get("type") == "module"), "depth": 0, "lift": True,
                    "rels": ["calls"]},
         "layout": {"algorithm": "layered", "direction": "LR", "liftLabel": "count", "quietEdges": True}, "nodes": []},
        {"meta": {"id": "tree", "title": "ディレクトリ", "projection": "flat", "caption": "フォルダとファイルの木"},
         "select": {"roots": [root_name], "depth": 2, "rels": ["contains"]},
         "layout": {"algorithm": "tree", "direction": "LR"}, "nodes": []},
    ]
    return {
        "project": {"id": f"code-map-{root_name}", "title": title, "entry": "modules", "visibility": visibility,
                    "description": summary,
                    "coverage": {"filesScanned": scanned, "filesShown": len(files), "filesExcluded": excluded,
                                 "excludedByRule": []}},
        "graph": {"nodes": nodes, "edges": edges},
        "diagrams": diagrams,
    }
