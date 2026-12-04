"""組み込み制御・ロボット: 分類（4 軸）と、機能ブロック図・ROS のノード/トピック図。

分類は embedded.json の手掛かりを数え、AI がまとめて提案（P-emb-1）、人が採る。
機能ブロックはファイル（＝モジュール）ごとに最も当たったブロックへ入れる。線は ROS のトピック（発行 → 購読）か、
ファイルどうしの呼び出しから引く。座標は道具が決める（左から 知覚 → 判断 → 制御 → 出力、通信・安全・診断は下の段）。
"""
from __future__ import annotations

import fnmatch
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

TABLE = Path(__file__).with_name("embedded.json")


def _bag(files):
    imports = Counter()
    for f in files:
        for s in f.import_specs:
            imports[s] += 1
            imports[s.split(".")[0]] += 1
    calls = Counter(c.name for f in files for c in f.calls)
    names = Counter(s.name.lower() for f in files for s in f.symbols)
    return imports, calls, names


def _hits(sig: dict, imports, calls, names, filenames) -> list[str]:
    ev = []
    ev += [f"import {w}" for w in sig.get("imports", []) if imports.get(w)]
    ev += [f"呼び出し {w}" for w in sig.get("calls", []) if calls.get(w)]
    ev += [f"名前 {w}" for w in sig.get("names", []) if any(w.lower() in k for k in names)]
    ev += [f"ファイル {w}" for w in sig.get("files", []) if any(fnmatch.fnmatch(n, w) for n in filenames)]
    return ev


def classify_axes(files, root: Path) -> dict:
    """{軸: [(値, ラベル, 根拠の一覧)]}。根拠の多い順。"""
    t = json.loads(TABLE.read_text(encoding="utf-8"))
    imports, calls, names = _bag(files)
    filenames = [p.name for p in root.rglob("*") if p.is_file()]
    out = {}
    for axis, values in t["axes"].items():
        hits = [(k, v["label"], _hits(v, imports, calls, names, filenames)) for k, v in values.items()]
        out[axis] = sorted([h for h in hits if h[2]], key=lambda h: -len(h[2]))
    return out


def proposal(axes: dict, root_id: str) -> dict:
    lines = []
    for axis, hits in axes.items():
        if hits:
            lines.append(f"{axis}: " + " / ".join(f"{lbl}（{'・'.join(ev[:2])}）" for _, lbl, ev in hits[:4]))
    return {"id": "P-emb-1", "author": "ai", "createdAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "title": "組み込み・ロボットの分類（4 軸）",
            "intent": "動かし方・機能ブロック・実行の特徴・基盤を決め、出す図（機能ブロック図・ノード/トピック図・周期の表）を選ぶ。",
            "rationale": "。".join(lines) or "根拠なし",
            "ops": [{"op": "set-props", "kind": "node", "target": root_id,
                     "props": {"embedded": {axis: [k for k, _, _ in hits] for axis, hits in axes.items()}}}],
            "questions": [{"id": "Q1", "target": root_id, "text": "当たっていない軸の値・余計な値はあるか？"}]}


def module_scores(files, root: Path) -> dict:
    """モジュール id → {ブロック: 当たった手掛かりの数}。名前はソースの識別子すべて（属性・変数・パラメータ名も）で見る。"""
    import re
    t = json.loads(TABLE.read_text(encoding="utf-8"))
    blocks = t["axes"]["function_blocks"]
    out = {}
    for f in files:
        imports, calls, _ = _bag([f])
        rel = f.path.split("/", 1)[1] if "/" in f.path else f.path
        try:
            text = (root / rel).read_text(encoding="utf-8", errors="replace")
        except OSError:
            text = ""
        tokens = Counter(w.lower() for w in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", text))
        out[f.module] = {k: len(_hits(v, imports, calls, tokens, [])) for k, v in blocks.items()}
    return out


def module_blocks(files, root: Path) -> dict:
    """モジュール id → 主な機能ブロック。流れの段（知覚→判断→制御→出力）に当たりがあればその中で最多（同点は流れの順）。
    横の段（通信・安全・診断）は横断的なので、流れの段に当たりが無いときだけ主にする（それ以外は従として図に出る）。"""
    t = json.loads(TABLE.read_text(encoding="utf-8"))
    out = {}
    for mod, sc in module_scores(files, root).items():
        for order in (t["block_order"], t["block_side"]):
            best = max(order, key=lambda k: (sc.get(k, 0), -order.index(k)))
            if sc.get(best):
                out[mod] = best
                break
        else:
            out[mod] = None
    return out


def diagrams(files, links, root_name: str, root: Path) -> tuple[list, list]:
    """(graph のノード, 図) — 機能ブロック図と ROS のノード/トピック図。"""
    t = json.loads(TABLE.read_text(encoding="utf-8"))
    labels = {k: v["label"] + (f" / {v['labelEn']}" if v.get("labelEn") else "") for k, v in t["axes"]["function_blocks"].items()}
    mb = module_blocks(files, root)
    scores = module_scores(files, root)
    side_members = {b: sorted(m for m, sc in scores.items() if sc.get(b) and mb.get(m) != b) for b in t["block_side"]}
    ros = [r for f in files for r in f.ros]
    used = [b for b in t["block_order"] + t["block_side"] if b in mb.values() or side_members.get(b)]
    if not used:
        return [], []
    gnodes, vnodes, edges = [], [], []
    W, H = 260, 120
    for i, b in enumerate(used):
        mods = {m for m, bb in mb.items() if bb == b} | set(side_members.get(b, []))
        members = sorted(m.rsplit("/", 1)[-1] for m in mods)
        nodes_in = sorted({r["node"] for r in ros if r["class"].split("#")[0] in mods})
        gid = f"blk~{b}"
        gnodes.append({"id": gid, "type": "block", "name": labels[b], "tags": ["block"],
                       "props": {"block": b, "modules": members, "rosNodes": nodes_in,
                                 "description": "・".join(nodes_in or members)}})
        vnodes.append({"id": gid, "entityId": gid, "label": f"{labels[b]}\n{'・'.join(nodes_in or members)}",
                       "w": W, "h": H, "ports": [{"id": "b", "side": "bottom"}, {"id": "t", "side": "top"}]})
    # 配置は図エンジン（GRAPH_CONTRACT §86）: 流れの段は真ん中に左から右、横の段（通信・安全・診断）は下の帯の枠に並べる
    main = [b for b in used if b in t["block_order"]]
    side = [f"blk~{b}" for b in used if b in t["block_side"]]
    # 線: トピックで（発行するブロック → 購読するブロック）
    pubs = {}
    for r in ros:
        if r["kind"] == "pub" and r.get("topic"):
            pubs.setdefault(r["topic"], set()).add(mb.get(r["class"].split("#")[0]))
    seen = {}
    for r in ros:
        if r["kind"] == "sub" and r.get("topic"):
            dst = mb.get(r["class"].split("#")[0])
            for src in pubs.get(r["topic"], ()):
                if src and dst and src != dst:
                    seen.setdefault((src, dst), []).append(r["topic"])
    if not ros:                                          # ROS でなければ、ファイルどうしの呼び出しから
        for (a, b), _ in links.calls.items():
            sa, sb = mb.get(a.split("#")[0]), mb.get(b.split("#")[0])
            if sa and sb and sa != sb:
                seen.setdefault((sa, sb), [])
    for (a, b), topics in seen.items():
        edges.append({"id": f"blk~e~{a}~{b}", "from": f"blk~{a}", "to": f"blk~{b}",
                      **({"label": "・".join(sorted(set(topics)))} if topics else {})})
    for b, mods in side_members.items():                 # 横の段（通信・安全・診断）は、関わる主ブロックと破線で
        for prim in sorted({mb.get(m) for m in mods if mb.get(m) and mb.get(m) in used}):
            edges.append({"id": f"blk~s~{b}~{prim}", "from": f"blk~{prim}:b", "to": f"blk~{b}:t", "line": "dashed", "arrow": "none"})
    used_ports = {e[k].split(":")[1] + "@" + e[k].split(":")[0] for e in edges for k in ("from", "to") if ":" in e[k]}
    for v in vnodes:
        v["ports"] = [p for p in v["ports"] if f"{p['id']}@{v['id']}" in used_ports]
    groups = [{"id": "blk~g~side", "kind": "container", "label": "横の段 / Cross-cutting", "members": side, "pad": 16,
               "band": "bottom"}] if side else []
    views = [{"meta": {"id": "blocks", "title": "機能ブロック", "projection": "flat"},
              "layout": {"algorithm": "layered", "direction": "LR", "groupBlocks": bool(groups)},
              "nodes": vnodes, "edges": edges, "groups": groups}]
    if ros:                                               # ROS のノード/トピック図（左から右・図エンジンの layered）
        rn, re_ = [], []
        for node in sorted({r["node"] for r in ros}):
            rn.append({"id": f"ros~n~{node}", "type": "rounded", "label": node, "w": 200, "h": 56})
        for topic in sorted({r["topic"] for r in ros if r.get("topic")}):
            rn.append({"id": f"ros~t~{topic}", "type": "ellipse", "label": topic, "w": 180, "h": 44,
                       "style": {"fill": "#f5f5f4", "stroke": "#78716c"}})
        for r in ros:
            if r["kind"] == "pub" and r.get("topic"):
                re_.append({"id": f"ros~e~{r['node']}~{r['topic']}~p", "from": f"ros~n~{r['node']}", "to": f"ros~t~{r['topic']}"})
            elif r["kind"] == "sub" and r.get("topic"):
                re_.append({"id": f"ros~e~{r['topic']}~{r['node']}~s", "from": f"ros~t~{r['topic']}", "to": f"ros~n~{r['node']}"})
        views.append({"meta": {"id": "ros_graph", "title": "ノードとトピック", "projection": "flat"},
                      "layout": {"algorithm": "layered", "direction": "LR"}, "nodes": rn, "edges": re_, "groups": []})
    return gnodes, views
