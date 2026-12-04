"""モジュールの意味グループ（人が採った区分け）でモジュール関係の図を作る。

graph のノード type "block"・tag "module-group"（id "mgrp~<名前>"・name・props.description・props.order）と、
モジュールの props.group（"<名前>"）が overlay で入っていれば、図 modules を
「グループの枠（名前 — 説明）の中にファイル、線は import」の手置きの図に差し替える。"""

BOX_W, BOX_H, PAD = 210, 44, 16     # グループは枠（上のグループが下のグループを使う向きに図エンジンが並べる）


def _members(project: dict):
    nodes = project["graph"]["nodes"]
    groups = sorted((n for n in nodes if "module-group" in n.get("tags", [])),
                    key=lambda n: (n.get("props", {}).get("order", 99), n["id"]))
    members = {g["id"]: [] for g in groups}
    short = {g["id"].split("~", 1)[-1]: g["id"] for g in groups}      # props.group は "mgrp~io" でも "io" でもよい
    for n in nodes:
        gid = n.get("props", {}).get("group")
        gid = gid if gid in members else short.get(gid)
        if n.get("type") == "module" and gid:
            members[gid].append(n)
    return groups, members


def group_functions(project: dict) -> None:
    """関数構成をモジュール構成と同じグループの枠に分ける（枠を塊で並べる。GRAPH_CONTRACT §76）。枠の名前は名前だけ。"""
    groups, members = _members(project)
    d = next((d for d in project["diagrams"] if d["meta"]["id"] == "nested"), None)
    if not groups or d is None:
        return
    d["groups"] = [{"id": f"fg~{g['id']}", "kind": "container", "pad": PAD, "members": sorted(m["id"] for m in members[g["id"]]),
                    "label": g["name"] + (f" / {en}" if (en := g.get("props", {}).get("nameEn")) else "")}
                   for g in groups if members[g["id"]]]
    d.setdefault("layout", {})["groupBlocks"] = True


def modules_view(project: dict, layers: list | None = None) -> dict | None:
    """グループの枠の中にファイル。箱の 2 行目に層（入口・中核・物性/道具）を書き、全体地図を兼ねる。"""
    from codemap.layers import DEFAULT_LAYERS
    # 層の名前は英語だけ（Entry・Core 等は英語の方が通じる。2026-11-09 ユーザー「中核はいらない。Core のみ」）
    layer_label = {lay["id"]: lay["label"].split(" / ")[-1] for lay in (layers or DEFAULT_LAYERS)}
    nodes = project["graph"]["nodes"]
    groups, members = _members(project)
    if not groups:
        return None
    rows = [(g, sorted(members[g["id"]], key=lambda n: n["id"])) for g in groups if members[g["id"]]]
    vnodes, vgroups = [], []
    for g, ms in rows:
        ids = []
        for m in ms:
            vid = m["id"]
            lay = layer_label.get(m.get("props", {}).get("layer"))
            vnodes.append({"id": vid, "entityId": vid, "label": m["id"].rsplit("/", 1)[-1] + (f"\n{lay}" if lay else ""),
                           "w": BOX_W, "h": BOX_H + (16 if lay else 0),
                           "style": {"fill": "#ffffff", "stroke": "#78716c"}})
            ids.append(vid)
        desc = g.get("props", {}).get("tagline") or g.get("props", {}).get("description")   # 枠の名前には短い tagline（説明は文になるため）
        vgroups.append({"id": f"mg~{g['id']}", "kind": "container", "members": ids, "pad": PAD,
                        "label": g["name"] + (f" / {en}" if (en := g.get("props", {}).get("nameEn")) else "")
                                 + (f" — {desc}" if desc else "")})
    vnodes.insert(0, {"id": "mg~legend", "entityId": "mg~legend", "label": "↑ 使う側 / user\n↓ 使われる側 / used",
                      "w": 260, "h": 60})
    if not any(n["id"] == "mg~legend" for n in nodes):
        nodes.append({"id": "mg~legend", "type": "note", "name": "↑ 使う側 / user\n↓ 使われる側 / used",
                      "props": {"description": "上のグループが下のグループを import で使う（ソフトウェアのレイヤー図）。計算の順とは関係ない。",
                                "descriptionSource": "source"}})
    shown = {v["id"] for v in vnodes}
    edges = [{"id": f"mg~{e['id']}", "from": e["from"], "to": e["to"]}
             for e in project["graph"]["edges"]
             if e.get("rel") == "imports" and e["from"] in shown and e["to"] in shown]
    return {"meta": {"id": "modules", "title": "モジュール構成 / Module structure", "projection": "flat",
                     "caption": "ファイルを役割でまとめた図。上のグループが下のグループを使う（線は import。計算の順とは関係ない）。箱の 2 行目は層（入口・中核・物性/道具）"},
            # 位置は図エンジン（§86: 枠を塊で上から下へ・中身は折り返す、§87: 隣の枠とそろえる）
            "layout": {"algorithm": "layered", "direction": "TB", "groupBlocks": True, "alignFrames": True},
            "nodes": vnodes, "edges": edges, "groups": vgroups}
