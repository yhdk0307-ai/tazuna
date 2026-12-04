"""読む順番 / Tour: 図の木の順に、図と箱を案内する project.tours を作る（LLM を使わない）。

目的別に何本か作る。どれも概要（モデルの箱）から始め、ボタンの順に下りる:
  はじめて読む  全部（全体地図 → 構成 → 計算フロー → Step → コードの流れ）
  構成をつかむ  全体地図 → 構成（モジュール → 関数）
  計算を追う    計算フロー → Step → コードの流れ → 掘り下げ図（flow~*）
各歩は {view, focus, note, say}。focus は次へ進む箱（無ければ図だけ）。note は箱の説明 props.description・say は props.say
（型で書いた説明＝say を持つ説明を、右ペインとツアーで共用する・codemap/boxdesc.py）。ツアーだけ変えたいときは props.tourNote
（AI が提案ファイルの set-props で出し、人が ✓ したもの。2〜3 文: 何の箱か・なぜ今見るか・次に何を見るか）。
say は読み上げ用の文 props.tourSay（ファイル名は読みを書き、記号・矢印・括弧なし。GRAPH_CONTRACT §95）。
無ければ書かず、図ツールが箱の説明を出す・note を整えて読む。
focus の無い歩（箱を開いた先の図）は、開いた箱の props.tourOpenNote / tourOpenSay を使う。
同じ箱はどのツアーでも同じ文を使う（ツアーごとに変えたいときは props.tourNotes[<ツアー id>] など、名前の複数形）。
"""
from __future__ import annotations

MAX_STEPS = 40
# (id, 名前, 概要で下りるボタン（None は全部）, 掘り下げ図 flow~* へ下りるか)
# 掘り下げ図へはコードの流れ（flowchart）からだけ下りる（Step の図から先に潜らない）。impact は案内しない
TOURS = [
    ("tour~main", "はじめて読む / First read", None, False),
    ("tour~structure", "構成をつかむ / Grasp the structure", {"if~map", "if~structure"}, False),
    ("tour~calc", "計算を追う / Follow the calculation", {"if~flow", "if~code"}, True),
]


def _tour(project: dict, tid: str, only: set | None, deep: bool) -> list:
    views = {d["meta"]["id"]: d for d in project["diagrams"]}
    ents = {n["id"]: n for n in project["graph"]["nodes"]}
    entry = project["project"].get("entry")
    steps, seen = [], set()

    def text(p, key):
        return (p.get(key + "s") or {}).get(tid) or p.get(key)

    def step(vid, focus=None, opened_by=None):
        s = {"view": vid}
        if focus:
            s["focus"] = focus
        p = ents.get(focus or opened_by, {}).get("props", {})
        for out, key in (("note", "tourNote"), ("say", "tourSay")):
            v = text(p, key if focus else key.replace("tour", "tourOpen"))
            if not v and focus and p.get("say"):              # 箱の説明を共用（型で書いた説明は say を持つ・boxdesc.py）
                v = p["description"] if out == "note" else p["say"]
            if v:
                s[out] = v
        steps.append(s)

    def visit(vid, opened_by=None):
        seen.add(vid)
        kids = []
        skip = ("impact",) if deep and (vid == "flowchart" or vid.startswith("flow~")) else ("flow~", "impact")
        for n in views[vid].get("nodes", []):
            link, eid = n.get("link"), n.get("entityId", n["id"])
            if vid == entry and only is not None and eid not in only:
                continue
            if link in views and link not in seen and not link.startswith(skip) and link not in [k for _, k in kids]:
                kids.append((eid, link))
            elif not link and "flow" in ents.get(eid, {}).get("tags", []):   # 図の無い Step も順に案内する
                kids.append((eid, None))
        if vid == entry and "if~model" in ents:                    # はじめはモデルの箱（何を入れて何が出るか）
            step(vid, "if~model")
        if not kids:
            if not steps or steps[-1]["view"] != vid:
                step(vid, opened_by=opened_by)
            return
        for focus, link in kids:
            if (link and link in seen) or len(steps) >= MAX_STEPS:
                continue
            step(vid, focus)
            if link:
                visit(link, focus)

    visit(entry)
    return steps[:MAX_STEPS]


def build_tour(project: dict) -> None:
    views = {d["meta"]["id"] for d in project["diagrams"]}
    if project["project"].get("entry") not in views:
        return
    tours = []
    for tid, name, only, deep in TOURS:
        steps = _tour(project, tid, only, deep)
        if len(steps) >= 2 and not any(steps == t["steps"] for t in tours):   # 中身が同じツアーは作らない
            tours.append({"id": tid, "name": name, "steps": steps})
    if tours:
        project["project"]["tours"] = tours
