"""最終版との差（段 6 戻す）。

人が PowerPoint で手直しした最終版（改行・文の箱の幅・ノートを外す…）を、正本（deck.json）から作り直した PPTX と
**図形の名前（tz:<id>）ごと**に比べ、文・位置・大きさ・ノートの差を一覧にする。正本へ戻す候補も出す:

  文の差        → 指摘リストの書き換え（kind: edit。--apply と同じ形）。改行は \\n にする
  文の箱の幅    → 図＋説明のスライドの figure_ratio
  消された図形  → そのノードの hidden: true
  外されたノート → 配る版の差（戻さない）
  名前の無い図形 → 後処理で足した図形（正式な指定にあるかを人が見る）

使い方（build.py から）:
  build.py deck.json --diff-final 最終版.pptx           # 下見（何も書かない）
  build.py deck.json --diff-final 最終版.pptx --write   # 候補を正本へ戻して作り直す（--skip 2,5 で番号を飛ばす）
"""
import json
import re
import tempfile
from pathlib import Path

PREFIX = "tz:"
MOVE_TOL = 0.02     # 位置・大きさはスライドの幅（高さ）のこの割合より小さい差を数えない（丸めの差）
PARTS_OF_SLIDE = ("title", "notes", "lead", "next_hint")
DECOR_RE = re.compile(r"^(?:[❶❷❸❹❺❻❼❽❾] |［[^］]*］)")


def _refs(name):
    return name[len(PREFIX):].split() if name.startswith(PREFIX) else []


def _text(par):
    return par.text.replace("\v", "\n").replace("\x0b", "\n")


def read(path):
    """PPTX を {スライドの名前: {"shapes": {図形の名前: 情報}, "extra": [名前の無い図形], "notes": 文}} にする。"""
    from pptx import Presentation
    prs = Presentation(str(path))
    out = {"_size": (prs.slide_width, prs.slide_height), "_order": []}
    for sl in prs.slides:
        sname = sl._element.cSld.get("name") or ""
        out["_order"].append(sname)
        shapes, extra = {}, []
        for sh in sl.shapes:
            info = {"left": sh.left or 0, "top": sh.top or 0, "width": sh.width or 0, "height": sh.height or 0,
                    "paras": [_text(p) for p in sh.text_frame.paragraphs] if sh.has_text_frame else None}
            if sh.name.startswith(PREFIX):
                shapes[sh.name] = info
            else:
                extra.append({"name": sh.name, **info})
        notes = sl.notes_slide.notes_text_frame.text if sl.has_notes_slide else ""
        out[sname] = {"shapes": shapes, "extra": extra, "notes": notes}
    return out


def _edit_target(ref, kinds):
    """図形の参照（id か id:部分）→ 書き換えの (id, part)。書き換えられない参照は None。"""
    nid, _, part = ref.partition(":")
    k = kinds.get(nid)
    if k is None:
        return None
    if k == "slide":
        return (nid, part) if part in PARTS_OF_SLIDE or re.match(r"^column-\d$", part or "") else None
    if part == "caption":
        return (nid, "caption")
    return (nid, "name") if not part else None


def compare(gen, fin, raw):
    """差の一覧。各要素 {no, slide, kind, ...}。kind: text / box / deleted / added / notes / notes_removed / slide_missing"""
    kinds = {n["id"]: (n.get("props") or {}).get("kind") for n in raw["graph"]["nodes"]}
    W, H = gen["_size"]
    found = []

    def add(**kw):
        found.append({"no": len(found) + 1, **kw})

    for sname in gen["_order"]:
        g = gen[sname]
        f = fin.get(sname)
        if f is None:
            add(slide=sname, kind="slide_missing", msg="最終版に無いスライド（消した・名前を変えた）")
            continue
        for name, a in g["shapes"].items():
            b = f["shapes"].get(name)
            if b is None:
                add(slide=sname, kind="deleted", shape=name, refs=_refs(name), msg="最終版で消された図形")
                continue
            if a["paras"] is not None and b["paras"] is not None and a["paras"] != b["paras"]:
                add(slide=sname, kind="text", shape=name, refs=_refs(name), before=a["paras"], after=b["paras"])
            moved = any(abs(a[k] - b[k]) > (W if k in ("left", "width") else H) * MOVE_TOL for k in ("left", "top", "width", "height"))
            if moved:
                add(slide=sname, kind="box", shape=name, refs=_refs(name),
                    before={k: a[k] for k in ("left", "top", "width", "height")}, after={k: b[k] for k in ("left", "top", "width", "height")})
        for name in f["shapes"]:
            if name not in g["shapes"]:
                add(slide=sname, kind="added", shape=name, msg="正本から作った版に無い名前の図形")
        for e in f["extra"]:
            add(slide=sname, kind="added", shape=e["name"], msg="名前の無い図形（後処理で足した？）",
                text="\n".join(e["paras"] or []))
        if g["notes"] != f["notes"]:
            if g["notes"] and not f["notes"].strip():
                add(slide=sname, kind="notes_removed", msg="ノートが外された（配る版の差。戻さない）")
            else:
                add(slide=sname, kind="notes", before=g["notes"], after=f["notes"])
    for sname in fin.get("_order", []):
        if sname not in gen:
            add(slide=sname or "(名前なし)", kind="added", shape="(スライド)", msg="正本から作った版に無いスライド")
    for x in found:
        x["candidate"] = _candidate(x, kinds, gen, raw)
    return found


def _candidate(x, kinds, gen, raw):
    """正本へ戻す候補（無ければ None）。{"edits": [指摘リストの書き換え], "props": [{id, set}]}"""
    nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
    if x["kind"] == "text":
        refs = x["refs"]
        if len(refs) == 1:
            pairs = [(refs[0], "\n".join(x["before"]), "\n".join(x["after"]))]
        elif len(refs) == len(x["before"]) == len(x["after"]):   # 本体の文: 1 段落 = 1 ノード
            pairs = list(zip(refs, x["before"], x["after"]))
        else:
            return None
        edits = []
        for ref, before, after in pairs:
            before, after = DECOR_RE.sub("", before, count=1), DECOR_RE.sub("", after, count=1)   # ❶ や［役割］はビルダーが付ける飾り
            t = _edit_target(ref, kinds)
            if t is None or before == after:
                continue
            edits.append({"id": t[0], "part": t[1], "kind": "edit", "before": _now(nodes[t[0]], t[1]), "after": after})
        return {"edits": edits} if edits else None
    if x["kind"] == "notes":
        sid = x["slide"][len(PREFIX):]
        if kinds.get(sid) == "slide" and (nodes[sid].get("props") or {}).get("notes", "") == x["before"]:
            return {"edits": [{"id": sid, "part": "notes", "kind": "edit", "before": x["before"], "after": x["after"]}]}
        return None
    if x["kind"] == "deleted":
        sets = [{"id": i, "set": {"hidden": True}} for i in x["refs"] if ":" not in i and kinds.get(i) in ("text", "figure")]
        # 注釈だけ消した → caption: ""（図は残す）
        sets += [{"id": r.split(":")[0], "set": {"caption": ""}} for r in x["refs"] if r.endswith(":caption") and kinds.get(r.split(":")[0]) == "figure"]
        return {"props": sets} if sets else None
    if x["kind"] == "box":
        # 図＋説明の文の箱の幅 → figure_ratio（図の左端から文の右端までを 1 として、文の左端の位置から求める）
        sid = x["slide"][len(PREFIX):]
        sl = nodes.get(sid)
        if not sl or (sl.get("props") or {}).get("layout") != "figure_text":
            return None
        body_ids = [r for r in x["refs"] if kinds.get(r) == "text"]
        if not body_ids:
            return None
        shapes = gen[x["slide"]]["shapes"]
        fig = next((v for k, v in shapes.items() if any(kinds.get(r) == "figure" for r in _refs(k)) and ":" not in k[len(PREFIX):]), None)
        if fig is None:
            return None
        a, b = x["before"], x["after"]
        left, right = fig["left"], a["left"] + a["width"]
        gap = a["left"] - (fig["left"] + fig["width"])
        span = right - left - gap
        if span <= 0:
            return None
        r = round((b["left"] - gap - left) / span, 2)
        if 0.2 <= r <= 0.9:
            return {"props": [{"id": sid, "set": {"figure_ratio": r}}]}
    return None


def _now(node, part):
    p = node.get("props") or {}
    if part in ("name", "title"):
        return node.get("name", "")
    if part == "caption":
        return p["caption"] if isinstance(p.get("caption"), str) else node.get("name", "")
    m = re.match(r"^column-(\d)$", part)
    if m:
        return (p.get("columns") or [""] * 9)[int(m.group(1))]
    return p.get(part, "")


LABEL = {"text": "文", "box": "位置・大きさ", "deleted": "消された", "added": "足された", "notes": "ノート",
         "notes_removed": "ノートを外した", "slide_missing": "スライドが無い"}


def describe(x):
    c = x.get("candidate")
    tail = ""
    if c:
        tail = "  → 戻す: " + "・".join([f"{e['id']}/{e['part']}" for e in c.get("edits", [])]
                                        + [f"{p['id']} {json.dumps(p['set'], ensure_ascii=False)}" for p in c.get("props", [])])
    if x["kind"] == "text":
        body = f"{' / '.join(x['before'])!r} → {' / '.join(x['after'])!r}"
    elif x["kind"] == "notes":
        body = f"{x['before'][:30]!r}… → {x['after'][:30]!r}…"
    elif x["kind"] == "box":
        body = " ".join(f"{k} {x['before'][k] / 914400:.2f}→{x['after'][k] / 914400:.2f}in" for k in x["before"] if x["before"][k] != x["after"][k])
    else:
        body = x.get("msg", "") + (f" {x['text'][:30]!r}" if x.get("text") else "")
    return f"{x['no']:>3}  {x['slide']} {x.get('shape', '')} [{LABEL.get(x['kind'], x['kind'])}] {body}{tail}"


def apply(raw, found, skip=()):
    """候補を raw に入れる（書き換えは before が今の正本と同じときだけ）。戻り値 (入れた数, 断った行)。"""
    nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
    done, refused = 0, []
    for x in found:
        c = x.get("candidate")
        if not c or x["no"] in set(skip):
            continue
        for e in c.get("edits", []):
            n = nodes[e["id"]]
            if _now(n, e["part"]) != e["before"]:
                refused.append(f"{x['no']}: {e['id']}/{e['part']} は正本が変わっています")
                continue
            if e["part"] in ("name", "title"):
                n["name"] = e["after"]
            elif re.match(r"^column-\d$", e["part"]):
                n["props"]["columns"][int(e["part"][-1])] = e["after"]
            else:
                n.setdefault("props", {})[e["part"]] = e["after"]
            done += 1
        for p in c.get("props", []):
            nodes[p["id"]].setdefault("props", {}).update(p["set"])
            done += 1
    return done, refused


def run(deck_path, final_path, build_fn, write=False, skip=(), log=print, handout=False, **build_kw):
    """build.py --diff-final の本体。build_fn = build.build。終了コード: 0 = 差なし・書けた ／ 1 = 差がある（下見）／ 2・3 = 誤り"""
    deck_path, final_path = Path(deck_path), Path(final_path)
    if not final_path.is_file():
        log(f"誤り: 最終版がありません: {final_path}")
        return 2
    try:
        import pptx  # noqa: F401
    except ImportError:
        log("誤り: python-pptx がありません（pip install -r tools/tazuna/docs/requirements.txt）")
        return 3
    with tempfile.TemporaryDirectory() as t:
        code, _, _ = build_fn(deck_path, Path(t) / "o", log=lambda *_: None, pptx=True, handout=handout, **build_kw)
        if code != 0:
            log(f"誤り: 正本から PPTX を作れませんでした（終了コード {code}）")
            return code
        gen = read(Path(t) / "o" / ("deck_handout.pptx" if handout else "deck.pptx"))
    fin = read(final_path)
    raw = json.loads(deck_path.read_text(encoding="utf-8"))
    found = compare(gen, fin, raw)
    if not found:
        log("最終版との差: 0（正本から作った版と同じ）")
        return 0
    n_c = sum(1 for x in found if x.get("candidate"))
    log(f"最終版との差: {len(found)} 件（うち正本へ戻す候補 {n_c} 件。--skip 番号 で飛ばせる）")
    for x in found:
        log(describe(x))
    if not write:
        log("下見だけです（戻すときは --write。戻した後にもう一度 --diff-final で差を確かめる）")
        return 1
    done, refused = apply(raw, found, skip)
    deck_path.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log(f"正本へ戻しました: {done} 件 → {deck_path}")
    for r in refused:
        log(f"断った: {r}")
    left = [x for x in found if not x.get("candidate")]
    if left:
        log(f"手で見るもの {len(left)} 件（位置・足した図形などは正式な指定にあるかを見て AI が入れる。配る版の差は戻さない）")
    return 0
