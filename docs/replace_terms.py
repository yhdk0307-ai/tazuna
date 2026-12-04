"""用語の一括置換（壊れた語を出す）。

ある語を別の語に置き換えると、その文字を含む別の単語まで変わることがある（例: 「AI」→「生成 AI」で
「AIM」が「生成 AIM」になる）。そこで、置き換える前に**全部の場所を前後の文字つきで並べ**、
置き換える語が**もっと長い語の一部に見える所**（前後が同じ種類の文字＝漢字・カナ・英数で続く所）に印を付ける。
辞書は使わない。置換した後に「置換前の資料に無かった前後のつながり」を一覧にして人に見せる。

使い方（build.py から）:
  build.py deck.json --replace 旧 新            # 下見だけ（何も書かない）
  build.py deck.json --replace 旧 新 --write    # 書く（--skip 2,5 で番号の所を飛ばす）
"""
import json
import re
from pathlib import Path

import deck_model

# 置換の対象: ノードの文言と、話す・見せる文の props
TEXT_PROPS = ("notes", "lead", "audience", "change", "presenter", "proposal_note", "request")
LIST_PROPS = ("columns",)
CTX = 8   # 前後に見せる文字数

_KIND = (("kanji", re.compile(r"[一-鿿々]")), ("kana", re.compile(r"[ァ-ヺー]")),
         ("hira", re.compile(r"[ぁ-ゖ]")), ("alnum", re.compile(r"[A-Za-z0-9０-９Ａ-Ｚａ-ｚ]")))


def kind(ch):
    for name, rx in _KIND:
        if ch and rx.match(ch):
            return name
    return None


def fields(raw):
    """(ノードの id, 置き場所, 取り出す関数, 書く関数) を順に出す。"""
    for n in raw["graph"]["nodes"]:
        yield n["id"], "name", n
        p = n.get("props") or {}
        for k in TEXT_PROPS:
            if isinstance(p.get(k), str):
                yield n["id"], k, p
        for k in LIST_PROPS:
            if isinstance(p.get(k), list):
                for i, v in enumerate(p[k]):
                    if isinstance(v, str):
                        yield n["id"], f"{k}[{i}]", (p[k], i)


def _get(holder, where):
    if isinstance(holder, tuple):
        return holder[0][holder[1]]
    return holder.get("name" if where == "name" else where)


def _set(holder, where, value):
    if isinstance(holder, tuple):
        holder[0][holder[1]] = value
    else:
        holder["name" if where == "name" else where] = value


def find(raw, old):
    """置き換える場所の一覧。各要素 {no, id, where, start, before, after, inside}（inside=長い語の一部に見える）。"""
    hits = []
    for nid, where, holder in fields(raw):
        text = _get(holder, where) or ""
        for m in re.finditer(re.escape(old), text):
            a, b = m.start(), m.end()
            prev, nxt = text[a - 1] if a else "", text[b] if b < len(text) else ""
            inside = (kind(prev) is not None and kind(prev) == kind(old[0])) or (kind(nxt) is not None and kind(nxt) == kind(old[-1]))
            hits.append({"no": len(hits) + 1, "id": nid, "where": where, "start": a,
                         "before": text[max(0, a - CTX):a], "after": text[b:b + CTX], "inside": inside})
    return hits


def all_text(raw):
    return "\n".join(_get(h, w) or "" for _, w, h in fields(raw))


def replace(raw, old, new, skip=()):
    """skip の番号以外を置き換える（raw を書き換える）。戻り値: (置き換えた数, 置換前に無かったつながりの一覧)。"""
    before_grams = deck_model.bigrams(all_text(raw))
    hits = [h for h in find(raw, old) if h["no"] not in set(skip)]
    by_field = {}
    for h in hits:
        by_field.setdefault((h["id"], h["where"]), []).append(h["start"])
    for nid, where, holder in fields(raw):
        starts = by_field.get((nid, where))
        if not starts:
            continue
        text = _get(holder, where)
        for a in sorted(starts, reverse=True):
            text = text[:a] + new + text[a + len(old):]
        _set(holder, where, text)
    # 置換した所の前後のつながり（新しい語の端と前後の文字の組）のうち、置換前の資料に無かったもの
    fresh = []
    for h in hits:
        ctx = h["before"][-1:] + new + h["after"][:1]
        grams = deck_model.bigrams(ctx) - deck_model.bigrams(new) - before_grams
        if grams:
            fresh.append({**h, "context": h["before"] + new + h["after"], "new_pairs": sorted(grams)})
    return len(hits), fresh


def run(deck_path, old, new, write=False, skip=(), log=print):
    """build.py --replace の本体。終了コード: 0 = 下見・書けた ／ 2 = 誤り。"""
    if not old:
        log("誤り: 置き換える語が空です")
        return 2
    path = Path(deck_path)
    raw = json.loads(path.read_text(encoding="utf-8"))
    hits = find(raw, old)
    if not hits:
        log(f"「{old}」はありません")
        return 0
    log(f"「{old}」→「{new}」: {len(hits)} か所（!! は長い語の一部に見える所。--skip 番号 で飛ばせる）")
    for h in hits:
        mark = "!!" if h["inside"] else "  "
        log(f"{mark} {h['no']:>3}  {h['id']} {h['where']}: …{h['before']}【{old}】{h['after']}…")
    if not write:
        log("下見だけです（書くときは --write）")
        return 0
    n, fresh = replace(raw, old, new, skip)
    path.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log(f"置き換えました: {n} か所（飛ばした {len(hits) - n} か所）→ {path}")
    if fresh:
        log(f"確認: 置換前の資料に無かったつながり {len(fresh)} か所（壊れた語が無いか人に見せる）")
        for h in fresh:
            log(f"   {h['no']:>3}  {h['id']} {h['where']}: …{h['context']}…  新しい組: {' '.join(h['new_pairs'])}")
    return 0
