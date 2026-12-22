"""影響範囲 / Impact: git diff で変えた行を関数に読み替え、呼び出し元を逆向きにたどる（LLM を使わない）。

  変えた行（git diff -U0 の + 側）→ その行を含む関数（無ければファイル）→ calls を逆向きに depth 段
結果は graph に tag（impact:changed / impact:affected）と props.impact を付け、図 impact を足す。
tag の見た目は project.tagStyles（GRAPH_CONTRACT §65）なので、全体地図・関数構成のファイルの箱にも同じ強調が出る。
"""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

STYLES = {"impact:changed": {"label": "変えた / Changed", "style": {"fill": "#ffedd5", "stroke": "#c2410c", "strokeWidth": 3}},
          "impact:affected": {"label": "影響を受ける / Affected", "style": {"stroke": "#c2410c", "strokeWidth": 2, "dash": "6 4"}}}
_HUNK = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@")


def git_diff(root: Path, base: str) -> tuple[str, str]:
    """(diff の本文, ルートの git の中での位置)。base と作業中の木を比べる（未コミットの変更も入る）。"""
    top = subprocess.run(["git", "-C", str(root), "rev-parse", "--show-toplevel"], capture_output=True, text=True, encoding="utf-8", errors="replace", check=True).stdout.strip()
    rel = Path(root).resolve().relative_to(Path(top).resolve()).as_posix()
    out = subprocess.run(["git", "-C", top, "diff", "-U0", "--no-color", base, "--", rel if rel != "." else "."],
                         capture_output=True, text=True, encoding="utf-8", errors="replace", check=True).stdout
    return out, "" if rel == "." else rel


def changed_lines(diff: str, root_rel: str, root_name: str) -> list[tuple[str, int]]:
    """[(graph の path, 行)]。消しただけの所は、その位置の行とみなす。"""
    hits, path = [], None
    for line in diff.splitlines():
        if line.startswith("+++ "):
            p = line[4:].strip()
            p = None if p == "/dev/null" else p[2:] if p.startswith("b/") else p
            if p is not None and root_rel:
                p = p[len(root_rel) + 1:] if p.startswith(root_rel + "/") else None
            path = f"{root_name}/{p}" if p is not None else None
        elif path and (m := _HUNK.match(line)):
            start, count = int(m.group(1)), int(m.group(2) if m.group(2) is not None else 1)
            hits += [(path, n) for n in range(start, start + count)] if count else [(path, max(start, 1))]
    return hits


def changed_symbols(project: dict, hits: list[tuple[str, int]]) -> set[str]:
    """記号は開始行だけを持つので、その行より前で始まるいちばん近い記号の中とみなす。記号の外ならファイル。"""
    by_file: dict[str, list] = {}
    module_of = {}
    for n in project["graph"]["nodes"]:
        p = n.get("props", {})
        if n.get("type") == "module" and p.get("path"):
            module_of[p["path"]] = n["id"]
        elif "#" in n["id"] and p.get("path") and p.get("line"):
            by_file.setdefault(p["path"], []).append((p["line"], n["id"]))
    out = set()
    for path, line in hits:
        before = [s for s in by_file.get(path, []) if s[0] <= line]
        if before:
            out.add(max(before)[1])
        elif path in module_of:
            out.add(module_of[path])
    return out


def callers(project: dict, changed: set[str], depth: int | None) -> dict[str, int]:
    """呼び出し元を逆向きにたどる: {記号 id: 段}。depth が None なら全部。"""
    back: dict[str, set] = {}
    for e in project["graph"]["edges"]:
        if e.get("rel") == "calls":
            back.setdefault(e["to"], set()).add(e["from"])
    seen, frontier, k = dict.fromkeys(changed, 0), set(changed), 0
    while frontier and (depth is None or k < depth):
        k += 1
        frontier = {a for b in frontier for a in back.get(b, ()) if a not in seen}
        seen.update(dict.fromkeys(frontier, k))
    return {s: d for s, d in seen.items() if d > 0}


def apply(project: dict, changed: set[str], affected: dict[str, int], base: str, depth: int | None) -> None:
    ents = {n["id"]: n for n in project["graph"]["nodes"]}

    def mark(nid, tag, info):
        n = ents.get(nid)
        if n is None:
            return
        if tag not in n.setdefault("tags", []) and not (tag == "impact:affected" and "impact:changed" in n["tags"]):
            n["tags"].append(tag)
        n.setdefault("props", {}).setdefault("impact", info)

    for s in changed:
        mark(s, "impact:changed", {"kind": "changed", "base": base})
        mark(s.split("#", 1)[0], "impact:changed", {"kind": "changed", "base": base})      # ファイルの箱にも
    for s, d in affected.items():
        mark(s, "impact:affected", {"kind": "affected", "depth": d, "base": base})
        mark(s.split("#", 1)[0], "impact:affected", {"kind": "affected", "depth": d, "base": base})
    project["project"].setdefault("tagStyles", {}).update(STYLES)
    funcs = sorted(s for s in set(changed) | set(affected) if "#" in s)
    how = "全部" if depth is None else f"{depth} 段まで"
    project["diagrams"] = [d for d in project["diagrams"] if d["meta"]["id"] != "impact"] + [{
        "meta": {"id": "impact", "title": "影響範囲 / Impact", "projection": "flat",
                 "caption": f"{base} から変えた関数（塗りの箱）と、それを呼ぶ関数（破線の箱・{how}）。箱を開くとソースの行"},
        "select": {"ids": funcs or sorted(changed), "rels": ["calls"]},
        "layout": {"algorithm": "layered", "direction": "LR"}, "nodes": []}]
    project["project"]["entry"] = "impact"


def report(project: dict, changed: set[str], affected: dict[str, int]) -> list[str]:
    ents = {n["id"]: n for n in project["graph"]["nodes"]}

    def where(s):
        p = ents.get(s, {}).get("props", {})
        return f"L{p['line']}" if p.get("line") else ""

    lines = [f"変えた関数 {len(changed)}"]
    lines += [f"  ~ {s:<48} {where(s)}" for s in sorted(changed)]
    lines.append(f"影響を受ける関数 {len(affected)}（呼び出し元）")
    lines += [f"  {d}段 {s}" for s, d in sorted(affected.items(), key=lambda x: (x[1], x[0]))]
    return lines
