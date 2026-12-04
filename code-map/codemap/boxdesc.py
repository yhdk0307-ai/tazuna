"""箱の説明 / Box description: 箱ごとの事実を集め（facts）、型どおりに書けたかを調べる（lint）。LLM を使わない。

箱の説明は 1 つだけ持ち、右ペインとツアーで同じ文を使う（2026-11-10 ユーザー決定「1 つの説明を共用」）:
  props.description  画面に出す文（型どおり・コードの説明だけ）
  props.say          読み上げの文（です・ます調。名前は読み・記号や括弧なし）。ツアーの歩の say にもなる
書くのは AI（提案ファイルの set-props）、採るのは人（✓/✗）。AI は facts の事実だけから書き、推測は rationale に。
型（TEMPLATES）と禁止語（BANNED）はここが正本。スキル（SKILL §4b7）はこの表を写す。
"""
from __future__ import annotations

import re

# 箱の種類ごとの型。{名前} は facts の値で埋める目安（そのまま書かなくてよい）
TEMPLATES = {
    "model": "何をするプログラムか。入力は N 種類で〜、出力は N 種類で〜。",
    "input": "何の値か（1 文で足りれば 1 文。無理に長くしない）。無次元数は【読み方】【説明】【物理的意味】の順。",
    "output": "何の値か（物理的な意味）。どの関数が何から計算するか。",
    "implicit": "コードに書かれていない前提は何か。それがどの計算に効くか。",
    "button": "この下に何があるか（N 層・N つのまとまり・N 段など、数と中身）。",
    "group": "このまとまりが受け持つ計算。どのまとまりを使い、どのまとまりに使われるか。",
    "module": "このファイルが何を計算するか（主な関数の名前）。どのファイルを使い、どのファイルに使われるか。",
    "function": "どの関数の結果を受けて、何を計算し、誰に渡すか（呼ぶ関数・呼ばれる関数の名前）。",
    "stage": "この段で何をするか＋働く関数の名前。前の段から何を受け、次の段へ何を渡すか。",
    "step": "このコードの箇所が何をするか＋働く関数の名前。",
    "decision": "何を判定し、どちらへ進むか。",
}

BANNED = ["ボタン", "クリック", "押す", "押して", "タップ", "次に見る", "この図", "右ペイン",
          "左ペイン", "ツアー", "下の図", "上の図", "画面"]
SAY_BAD = re.compile(r"[_()（）\[\]{}<>→←↑↓/／=#`]|\.py\b|\.[ch]\b|\.js\b")
MAX_CHARS = 160
MAX_SENTENCES = 3


def kind_of(n: dict) -> str:
    p, tags, t = n.get("props", {}), n.get("tags", []), n.get("type")
    if n["id"] == "if~model":
        return "model"
    if "interface" in tags:
        if p.get("implicit"):
            return "implicit"
        return {"inputs": "input", "outputs": "output"}.get(p.get("category"), "input")
    if n["id"].startswith("if~"):
        return "button"
    if "module-group" in tags:
        return "group"
    if t == "module":
        return "module"
    if t == "function":
        return "function"
    if "flow" in tags:
        return "stage"
    if t == "diamond":
        return "decision"
    if "flowchart" in tags:
        return "step"
    return "other"


def _short(sym: str) -> str:
    return sym.split("#", 1)[-1] if sym else sym


def facts(project: dict, view: str | None = None) -> list:
    """図に出る箱ごとの事実（種類・名前・場所・呼ぶ/呼ばれる・使う/使われる・中身・前後の箱・今の説明）。"""
    nodes = {n["id"]: n for n in project["graph"]["nodes"]}
    out_e, in_e = {}, {}
    for e in project["graph"]["edges"]:
        out_e.setdefault(e["from"], []).append(e)
        in_e.setdefault(e["to"], []).append(e)
    rel = lambda nid, r, d: [x["to" if d == "out" else "from"] for x in (out_e if d == "out" else in_e).get(nid, []) if x.get("rel") == r]
    where, nbr, gmem = {}, {}, {}
    for d in project["diagrams"]:
        vid = d["meta"]["id"]
        if view and vid != view:
            continue
        for vn in d.get("nodes", []):
            eid = vn.get("entityId", vn["id"])
            if eid in nodes:
                where.setdefault(eid, []).append(vid)
        for g in d.get("groups", []):                       # 枠（まとまり）も説明を持つ（mg~<graph の id>）
            gid = g["id"][3:] if g["id"].startswith("mg~") else g["id"]
            if gid in nodes:
                where.setdefault(gid, []).append(vid)
                gmem[gid] = [m for m in g.get("members", []) if m in nodes]
        ent = {vn["id"]: vn.get("entityId", vn["id"]) for vn in d.get("nodes", [])}
        for e in d.get("edges", []):
            a, b = ent.get(e["from"]), ent.get(e["to"])
            if a in nodes and b in nodes:
                nbr.setdefault(a, {"next": [], "prev": []})["next"].append(b)
                nbr.setdefault(b, {"next": [], "prev": []})["prev"].append(a)
    name = lambda i: (nodes[i].get("name") or i).split("\n")[0] if i in nodes else i
    rows = []
    for eid, views in where.items():
        n, p = nodes[eid], nodes[eid].get("props", {})
        k = kind_of(n)
        r = {"id": eid, "kind": k, "views": views, "name": name(eid), "template": TEMPLATES.get(k, "")}
        for key in ("short", "shortEn", "nameEn", "meaning", "physics", "unit", "default", "category", "path", "line"):
            if p.get(key) not in (None, ""):
                r[key] = p[key]
        sym = p.get("symbol") or (eid if k in ("function", "module") else None)
        if sym:
            r["symbol"] = sym
            r["calls"] = [_short(x) for x in rel(sym, "calls", "out")]
            r["calledBy"] = [_short(x) for x in rel(sym, "calls", "in")]
        if k == "group" and gmem.get(eid):                  # まとまり: 中のファイルと、ほかのまとまりとの import
            mem = gmem[eid]
            owner = {m: g for g, ms in gmem.items() for m in ms}
            r["contains"] = [name(m) for m in mem]
            r["uses"] = sorted({name(owner[x]) for m in mem for x in rel(m, "imports", "out") if owner.get(x) not in (None, eid)})
            r["usedBy"] = sorted({name(owner[x]) for m in mem for x in rel(m, "imports", "in") if owner.get(x) not in (None, eid)})
        elif k in ("module", "group"):
            r["uses"] = [name(x) for x in rel(eid, "imports", "out")]
            r["usedBy"] = [name(x) for x in rel(eid, "imports", "in")]
            r["contains"] = [name(x) for x in rel(eid, "contains", "out")][:20]
        if p.get("usedIn"):
            r["usedIn"] = [_short(u.get("symbol", "")) for u in p["usedIn"] if isinstance(u, dict)]
        if p.get("markers"):
            r["markers"] = [m.get("detail") for m in p["markers"]][:6]
        if eid in nbr:
            r["prev"] = [name(x) for x in nbr[eid]["prev"]]
            r["next"] = [name(x) for x in nbr[eid]["next"]]
        if p.get("description"):
            r["now"] = {"description": p["description"], "source": p.get("descriptionSource"), "say": p.get("say")}
        rows.append(r)
    return rows


def _names(f: dict) -> set:
    """説明に 1 つは出てほしいコードの名前（関数・ファイル）。"""
    s = set()
    for key in ("calls", "calledBy", "usedIn", "contains"):
        s |= {x.split(".")[-1] for x in f.get(key, []) if x}
        s |= {x for x in f.get(key, []) if x}
    for key in ("symbol", "path"):
        if f.get(key):
            v = _short(f[key]) if key == "symbol" else f[key].rsplit("/", 1)[-1]
            s |= {v, v.split(".")[-1]}
    return {x for x in s if len(x) > 1}


def lint(desc: str, say: str | None, f: dict | None) -> list:
    """型に合わない所（文字列のリスト）。空なら合格。"""
    bad = []
    if not desc:
        return ["説明が空"]
    if len(desc) > MAX_CHARS:
        bad.append(f"長い（{len(desc)} 字 > {MAX_CHARS}）")
    if len([s for s in re.split(r"[。！？]", desc) if s.strip()]) > MAX_SENTENCES:
        bad.append(f"{MAX_SENTENCES} 文より多い")
    if not re.search(r"[ぁ-んァ-ン一-龥]", desc):
        bad.append("日本語で書いていない")
    hit = [w for w in BANNED if w in desc]
    if hit:
        bad.append("操作・画面の語: " + "・".join(hit))
    if f and f.get("kind") in ("function", "stage", "module", "group"):   # step・decision は掘り下げ図の関数の中なので名前を強いない（「X の中で、」の前置きが不自然になる）
        names = _names(f)
        if names and not any(nm in desc for nm in names):
            bad.append("コードの名前（関数・ファイル）が 1 つも無い")
    if say is None:
        bad.append("読み上げの文 say が無い")
    elif say:
        if SAY_BAD.search(say):
            bad.append("say に記号・括弧・拡張子: " + "".join(sorted(set(SAY_BAD.findall(say)))))
        if re.search(r"[A-Za-z]{2,}_|_[A-Za-z]", say):
            bad.append("say に識別子がそのまま（読みを書く）")
        if not say.rstrip().endswith(("す。", "す", "ん。")):
            bad.append("say がです・ます調でない")
    return bad


def lint_proposals(project: dict, proposals: dict) -> list:
    """提案ファイルの set-props（description / say）を型で調べる。[(提案 id#op, 箱 id, [問題])]。"""
    fx = {f["id"]: f for f in facts(project)}
    out = []
    for pr in proposals.get("proposals", []):
        for i, op in enumerate(pr.get("ops", [])):
            pp = op.get("props", {})
            if op.get("op") != "set-props" or "description" not in pp:
                continue
            probs = lint(pp["description"], pp.get("say"), fx.get(op.get("target")))
            if probs:
                out.append((f"{pr['id']}#{i}", op.get("target"), probs))
    return out
