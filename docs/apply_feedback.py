"""指摘リスト（と図ツールの「正本に反映」の差分）を deck.json に入れる（build.py --apply）。標準ライブラリだけ。

決まり（SKILL.md の段 4）:
  - 書き換え（edit）は**そのまま**入れる。文を整えない・ほかの文に触らない
  - 今の正本の文が before と違う（id が無い・誰かが先に直した）なら**何も書かずに止める**（どれが違うかを出す）
  - 指摘（comment）は正本に入れない。AI が提案にするか返答で答えるので、一覧として出すだけ

読める形:
  ① 直しの一覧   {"page": …, "items": [{kind, id, part, …}]}（items だけの配列も可。page の代わりに deck でも読む）
       kind: edit（before→after をそのまま）／ place（slide のスライドの props.place["<id>" か "<id>#<part>"] に {x,y,w,h}（%）を書く）
             ／ ask（付箋。正本には入れず AI が直す）／ comment・regen（前の形。ask と同じく正本には入れない）
  ② 図ツールの差分 {"source": …, "changes": [{op, …}]}（GRAPH_CONTRACT.md §64）
     入れるのは単純なものだけ: 文言（label / name）・props の値・箱の移動と大きさ・提案の採用と却下。
     それ以外（箱や線を足す・消す・図に出す / 外す など）は一覧として出し、AI が DECK_FORMAT.md に沿って手で入れる
  ③ 上のどちらかを ```json で囲んで含む文（🤖 でコピーした依頼文をそのまま渡せる）
"""
import json
import re

from deck_model import kind_of, text_hash

FENCE = re.compile(r"```json\s*\n(.*?)\n```", re.S)
PART_RE = re.compile(r"^column-(\d)$")


class ApplyError(Exception):
    """入れられない（形が違う・before が合わない）。problems に 1 件ずつの理由。"""

    def __init__(self, problems):
        super().__init__("; ".join(problems))
        self.problems = problems


def parse_feedback(text):
    """文 → dict。JSON そのもの、または ```json で囲んだ部分を含む文。"""
    text = text.strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        m = FENCE.search(text)
        if not m:
            raise ApplyError(["JSON として読めません（```json で囲んだ部分も見つかりません）"])
        try:
            data = json.loads(m.group(1))
        except json.JSONDecodeError as e:
            raise ApplyError([f"```json の中が JSON として読めません: {e}"])
    if isinstance(data, list):
        data = {"items": data}
    if not isinstance(data, dict) or not (isinstance(data.get("items"), list) or isinstance(data.get("changes"), list)):
        raise ApplyError(['"items"（指摘リスト）か "changes"（図ツールの差分）の配列が必要です'])
    return data


def _q(s):
    return json.dumps(s, ensure_ascii=False)


# ───────────────────────── 指摘リスト ─────────────────────────

def _get(node, part):
    """part の今の文。読めない part は KeyError。"""
    k = kind_of(node)
    p = node.get("props") if isinstance(node.get("props"), dict) else {}
    if part == "name":
        if k == "slide":
            raise KeyError("スライドの文言は part=title です")
        return node.get("name", "")
    if part == "title":
        if k != "slide":
            raise KeyError("title はスライドだけです")
        return node.get("name", "")
    if part in ("notes", "lead", "next_hint"):
        if k != "slide":
            raise KeyError(f"{part} はスライドだけです")
        return p.get(part, "")
    if part == "caption":   # 図の注釈（props.caption。無ければ図の名前を見せている）
        if k != "figure":
            raise KeyError("caption は図だけです")
        return p["caption"] if isinstance(p.get("caption"), str) else node.get("name", "")
    m = PART_RE.match(part or "")
    if m:
        cols = p.get("columns") or []
        i = int(m.group(1))
        if k != "slide" or i >= len(cols):
            raise KeyError(f"{part} の列見出しがありません")
        return cols[i]
    raise KeyError(f"part '{part}' は書き換えられません（name / title / notes / lead / next_hint / caption / column-N）")


def _set(node, part, value):
    if part in ("name", "title"):
        node["name"] = value
    elif part in ("notes", "lead", "next_hint", "caption"):
        node.setdefault("props", {})[part] = value
    else:
        node["props"]["columns"][int(PART_RE.match(part).group(1))] = value


def apply_items(raw, items):
    """戻り値 (applied[文], comments[item])。合わないものが 1 件でもあれば ApplyError（raw は触らない）。"""
    nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
    problems, edits, comments, places = [], [], [], []
    seen = set()
    for i, it in enumerate(items):
        where = f"items[{i}]"
        if not isinstance(it, dict):
            problems.append(f"{where}: オブジェクトではありません")
            continue
        kind, nid, part = it.get("kind"), it.get("id"), it.get("part", "name")
        if kind == "comment":
            comments.append(it)
            continue
        if kind == "regen":   # 「この部分だけ AI に作り直させる」: 正本には入れない。AI がその id だけを指示どおりに直す
            if nid not in nodes:
                problems.append(f"{where} [{nid}]: この id のノードが正本にありません")
            elif not str(it.get("instruction", "")).strip():
                problems.append(f"{where} [{nid}]: instruction（作り直しの指示）がありません")
            else:
                comments.append(it)
            continue
        if kind == "ask":   # 付箋: 正本には入れない。AI がその id（無ければ slide のスライド全体）を text どおりに直す
            target = nid or it.get("slide")
            if target not in nodes:
                problems.append(f"{where} [{target}]: この id のノードが正本にありません")
            elif not str(it.get("text", "")).strip():
                problems.append(f"{where} [{target}]: text（付箋の指示）がありません")
            else:
                comments.append(it)
            continue
        if kind == "place":   # 位置: スライドの props.place に人が動かした位置（%）を書く
            sid, b = it.get("slide"), it.get("place")
            if sid not in nodes or kind_of(nodes[sid]) != "slide":
                problems.append(f"{where} [{nid}]: slide（どのスライドで動かしたか）が正本のスライドにありません（いま: {sid!r}）")
            elif nid not in nodes:
                problems.append(f"{where} [{nid}]: この id のノードが正本にありません")
            elif not isinstance(b, dict) or not all(isinstance(b.get(k), (int, float)) and not isinstance(b.get(k), bool) for k in "xywh"):
                problems.append(f"{where} [{nid}]: place は {{x, y, w, h}}（スライドに対する %）です")
            elif not (-50 <= b["x"] <= 150 and -50 <= b["y"] <= 150 and 0 < b["w"] <= 200 and 0 < b["h"] <= 200):
                problems.append(f"{where} [{nid}]: place の値が大きすぎます（{_q(b)}）")
            else:
                key = nid if it.get("part", "name") == "name" else f"{nid}#{it['part']}"
                if (sid, key) in seen:
                    problems.append(f"{where} [{nid}]: 同じ箱の位置が 2 つあります")
                else:
                    seen.add((sid, key))
                    places.append((nodes[sid], sid, key, {k: round(float(b[k]), 1) for k in "xywh"}))
            continue
        if kind != "edit":
            problems.append(f"{where} [{nid}]: kind は edit・place・ask（前の形の comment・regen も可）です（いま: {kind!r}）")
            continue
        if nid not in nodes:
            problems.append(f"{where} [{nid}]: この id のノードが正本にありません")
            continue
        if not isinstance(it.get("after"), str):
            problems.append(f"{where} [{nid}]: after（新しい文）がありません")
            continue
        try:
            now = _get(nodes[nid], part)
        except KeyError as e:
            problems.append(f"{where} [{nid}/{part}]: {e.args[0]}")
            continue
        if (nid, part) in seen:
            problems.append(f"{where} [{nid}/{part}]: 同じ所への書き換えが 2 つあります")
            continue
        seen.add((nid, part))
        if now != it.get("before"):
            problems.append(f"{where} [{nid}/{part}]: before が今の正本と違います（正本: {_q(now)} ／ before: {_q(it.get('before'))}）")
            continue
        edits.append((nodes[nid], nid, part, now, it["after"]))
    if problems:
        raise ApplyError(problems)
    applied = []
    for node, nid, part, now, after in edits:
        _set(node, part, after)
        # 人が直した文の印（AI が後で書き換えたら W_HUMAN_CHANGED）
        node.setdefault("props", {}).setdefault("human", {})[part] = text_hash(after)
        applied.append(f"{nid}/{part}: {_q(now)} → {_q(after)}")
    for slide, sid, key, b in places:
        slide.setdefault("props", {}).setdefault("place", {})[key] = b
        applied.append(f"{sid} の {key}: 位置 {_q(b)}")
    return applied, comments


# ───────────────────────── 図ツールの差分（§64） ─────────────────────────

def _view_node(raw, view, gid):
    d = next((x for x in raw.get("diagrams", []) if x.get("meta", {}).get("id") == view), None)
    if not d:
        return None
    return next((n for n in d.get("nodes", []) if (n.get("entityId") or n.get("id")) == gid), None)


def apply_changes(raw, changes):
    """戻り値 (applied[文], manual[change])。manual は AI が手で入れるもの。合わなければ ApplyError（raw は触らない）。"""
    work = json.loads(json.dumps(raw))
    nodes = {n["id"]: n for n in work["graph"]["nodes"]}
    problems, applied, manual = [], [], []
    for i, c in enumerate(changes):
        if not isinstance(c, dict):
            problems.append(f"changes[{i}]: オブジェクトではありません")
            continue
        op, gid = c.get("op"), c.get("id")
        where = f"changes[{i}] {op} [{gid}]"
        if op == "label" or (op == "set" and c.get("target") == "node" and c.get("key") == "name"):
            n = nodes.get(gid)
            if not n:
                problems.append(f"{where}: この id のノードが正本にありません")
            elif n.get("name", "") != c.get("before"):
                problems.append(f"{where}: before が今の正本と違います（正本: {_q(n.get('name', ''))} ／ before: {_q(c.get('before'))}）")
            else:
                n["name"] = c.get("after") or ""
                # 図の箱に文言の上書きがあれば外す（文言の正本は graph の name だけ）
                vn = _view_node(work, c.get("view"), gid) if c.get("view") else None
                if vn is not None:
                    vn.pop("label", None)
                applied.append(f"{gid}: name {_q(c.get('before'))} → {_q(c.get('after'))}")
        elif op == "set" and c.get("target") == "node" and str(c.get("key", "")).startswith("props.") and c.get("key") != "props.proposal":
            n, key = nodes.get(gid), c["key"][len("props."):]
            p = (n or {}).get("props") or {}
            if not n:
                problems.append(f"{where}: この id のノードが正本にありません")
            elif p.get(key) != c.get("before"):
                problems.append(f"{where}: {c['key']} が今の正本と違います（正本: {_q(p.get(key))} ／ before: {_q(c.get('before'))}）")
            else:
                n.setdefault("props", {})
                if "after" not in c or c["after"] is None:
                    n["props"].pop(key, None)
                else:
                    n["props"][key] = c["after"]
                applied.append(f"{gid}: {c['key']} {_q(c.get('before'))} → {_q(c.get('after'))}")
        elif op in ("move", "resize"):
            vn = _view_node(work, c.get("view"), gid)
            keys = ("x", "y") if op == "move" else ("w", "h")
            auto = vn is not None and vn.get(keys[0]) is None and vn.get(keys[1]) is None   # 自動配置の箱（正本に位置が無い）は before を比べられない
            if vn is None:
                problems.append(f"{where}: 図 {c.get('view')} にこの箱がありません")
            elif not auto and [vn.get(keys[0]), vn.get(keys[1])] != list(c.get("before") or []):
                problems.append(f"{where}: 今の位置・大きさが before と違います（正本: {[vn.get(keys[0]), vn.get(keys[1])]} ／ before: {c.get('before')}）")
            else:
                vn[keys[0]], vn[keys[1]] = c["after"]
                applied.append(f"{gid}: {'移動' if op == 'move' else '大きさ'} {c.get('before')} → {c['after']}［図 {c.get('view')}］")
        elif op == "adopt":
            n = nodes.get(gid)
            if not n or not (n.get("props") or {}).get("proposal"):
                problems.append(f"{where}: 提案のノードが正本にありません")
            else:
                n["props"].pop("proposal", None)
                n["props"].pop("proposal_note", None)
                applied.append(f"{gid}: 提案を採用（proposal を外した）")
        elif op == "reject":
            n = nodes.get(gid)
            if not n or not (n.get("props") or {}).get("proposal"):
                problems.append(f"{where}: 提案のノードが正本にありません")
            elif any(e["rel"] == "contains" and e["from"] == gid for e in work["graph"]["edges"]):
                manual.append(c)   # 子を持つ提案は、子をどうするか AI が決める
            else:
                work["graph"]["nodes"] = [x for x in work["graph"]["nodes"] if x["id"] != gid]
                work["graph"]["edges"] = [e for e in work["graph"]["edges"] if gid not in (e["from"], e["to"])]
                for d in work.get("diagrams", []):
                    gone = {x.get("id") for x in d.get("nodes", []) if (x.get("entityId") or x.get("id")) == gid}
                    d["nodes"] = [x for x in d.get("nodes", []) if x.get("id") not in gone]
                    d["edges"] = [e for e in d.get("edges", []) if str(e.get("from", "")).split(":")[0] not in gone
                                  and str(e.get("to", "")).split(":")[0] not in gone]
                applied.append(f"{gid}: 提案を却下（ノードと線を消した）")
        else:
            manual.append(c)
    if problems:
        raise ApplyError(problems)
    raw.clear()
    raw.update(work)
    return applied, manual
