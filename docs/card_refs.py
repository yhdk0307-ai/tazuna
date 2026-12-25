"""元のカード — 資料の箱（スライド・論文の節・構成ツリーの箱・文・図）が「どのカードから作ったか」を持つ。

カードは常駐レポート（tazuna-explain）の情報の置き場で、組み立てのたびに置き場の cards.json に索引
（名前 id・題・熟成の印 state・中身のハッシュ hash）が書かれる。資料はその名前でカードを指す:

  箱の props.cards      ["part-07", "boats#hull-02"]     「<案件>#<カードの名前>」。同じ案件のカードは名前だけでよい
  箱の props.cards_seen {"part-07": "3f2a…"}             資料に写し終えた時のカードのハッシュ（build.py --mark-cards が書く）
  project.tazuna.card_sources {"": "../", "boats": "../../boats/"}
                        常駐レポートのフォルダ（cards.json と index.html がある所）。**作ったビューのフォルダから見た相対の場所**
                        （手元でも配信先でも同じ並びに置く）。書かなければ次の順で探す:
                          同じ案件 = ビューの 1 つ上 → 案件のセット（set.json）の常駐レポート
                          他の案件 = ビューの 2 つ上の <案件>/

ビルドは索引を読み、確認ビュー・論文ビューに「元 ▸ カードの題」（押すとそのカードへ）を出す。
ハッシュが cards_seen と違えば「元が変わった」の印と警告 W_CARD_CHANGED を出す。発表ビュー・PPTX・Word は変えない。
"""
import json
import os
import re
from pathlib import Path

CARD_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
CASE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,60}$")
STATE_JA = {"memo": "メモ", "old": "古い"}


def parse(ref):
    """'boats#hull-02' → ('boats', 'hull-02')・'part-07' / '#part-07' → ('', 'part-07')。形が違えば None。"""
    if not isinstance(ref, str):
        return None
    case, _, cid = ref.rpartition("#")
    if not CARD_ID_RE.match(cid) or (case and not CASE_RE.match(case)):
        return None
    return case, cid


def problems(nid, p):
    """箱の props の形の誤り（deck_model.validate が呼ぶ）。"""
    errs = []
    cards = p.get("cards")
    if cards is not None:
        if not isinstance(cards, list) or any(parse(r) is None for r in cards):
            errs.append(f"{nid}: props.cards（元のカード）は「カードの名前」か「<案件>#<カードの名前>」の配列です（例 [\"part-07\"]・いま: {cards!r}）")
    seen = p.get("cards_seen")
    if seen is not None and (not isinstance(seen, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in seen.items())):
        errs.append(f"{nid}: props.cards_seen は {{元のカード: ハッシュ}} です（build.py --mark-cards が書く）")
    return errs


def _nodes(raw):
    return [n for n in (raw.get("graph") or {}).get("nodes") or [] if isinstance(n, dict) and isinstance(n.get("props"), dict)]


def has_refs(raw):
    return any(n["props"].get("cards") for n in _nodes(raw))


class Sources:
    """案件 → 常駐レポートのフォルダ（cards.json の索引と、ビューからの相対の場所）。"""

    def __init__(self, raw, out_dir, set_path=None):
        self.out = Path(out_dir).resolve()
        cfg = ((raw.get("project") or {}).get("tazuna") or {}).get("card_sources")
        self.cfg = cfg if isinstance(cfg, dict) else {}
        self.set_path = set_path
        self.cache = {}

    def _dirs(self, case):
        if isinstance(self.cfg.get(case), str):
            return [self.out / self.cfg[case]]
        if case:
            return [self.out.parent.parent / case]
        dirs = [self.out.parent]
        if self.set_path:
            try:
                view = ((json.loads(Path(self.set_path).read_text(encoding="utf-8")).get("parts") or {}).get("report") or {}).get("view")
                if isinstance(view, str):
                    dirs.append((Path(self.set_path).resolve().parent / view).parent)
            except (OSError, ValueError):
                pass
        return dirs

    def get(self, case):
        """{'href': ビューからの相対の index.html, 'cards': {名前: 索引の 1 件}} か None（索引が見つからない・読めない）。"""
        if case not in self.cache:
            found = None
            for d in self._dirs(case):
                f = d / "cards.json"
                try:
                    idx = json.loads(f.read_text(encoding="utf-8")).get("cards")
                except (OSError, ValueError, AttributeError):
                    continue
                if isinstance(idx, list):
                    href = os.path.relpath(d.resolve() / "index.html", self.out).replace(os.sep, "/")
                    found = {"href": href, "cards": {str(c.get("id")): c for c in idx if isinstance(c, dict)}}
                    break
            self.cache[case] = found
        return self.cache[case]


def resolve(raw, out_dir, set_path=None):
    """箱の id → [{ref, case, id, title, state, href, changed, missing}] と、警告 [(code, 箱の id, 文)]。"""
    src = Sources(raw, out_dir, set_path)
    by_node, warns, no_source = {}, [], set()
    for n in _nodes(raw):
        p = n["props"]
        if p.get("proposal") or not isinstance(p.get("cards"), list):
            continue
        seen = p.get("cards_seen") if isinstance(p.get("cards_seen"), dict) else {}
        items = []
        for ref in p["cards"]:
            pr = parse(ref)
            if pr is None:
                continue
            case, cid = pr
            item = {"ref": ref, "case": case, "id": cid, "title": "", "state": "", "href": "", "changed": False, "missing": True}
            s = src.get(case)
            if s is None:
                if case not in no_source:
                    no_source.add(case)
                    warns.append(("W_CARD_SOURCE", n["id"], f"元のカードの索引（cards.json）が見つかりません（{'案件 ' + case if case else '同じ案件の常駐レポート'}）。"
                                  "常駐レポートを先に組み立てるか、project.tazuna.card_sources に場所を書く（ビューのフォルダからの相対）"))
            else:
                c = s["cards"].get(cid)
                if c is None:
                    warns.append(("W_CARD_MISSING", n["id"], f"元のカード「{ref}」が索引にありません（名前が変わった・消えた）。今のカードの名前に直す"))
                    item["href"] = s["href"]
                else:
                    item.update(title=str(c.get("title") or ""), state=str(c.get("state") or ""), href=f'{s["href"]}#c-{cid}', missing=False, hash=str(c.get("hash") or ""))
                    if ref in seen and seen[ref] != item["hash"]:
                        item["changed"] = True
                        warns.append(("W_CARD_CHANGED", n["id"], f"元のカード「{item['title'] or ref}」が、資料に写した後で変わっています。カードを読んで資料を直し、--mark-cards で印を付け直す"))
                    elif ref not in seen:
                        warns.append(("W_CARD_UNSEEN", n["id"], f"元のカード「{ref}」の印がまだありません（--mark-cards で、いまのカードを写し終えた印を付ける）"))
                    if item["state"] == "old":
                        warns.append(("W_CARD_OLD", n["id"], f"元のカード「{item['title'] or ref}」は「古い」の印です。置き換えた新しいカードを元にする"))
                    elif item["state"] == "memo":
                        warns.append(("W_CARD_MEMO", n["id"], f"元のカード「{item['title'] or ref}」は、まだ確かめていないメモです"))
            items.append(item)
        if items:
            by_node[n["id"]] = items
    return by_node, warns


def mark(raw, out_dir, set_path=None, only=None):
    """いまのカードのハッシュを cards_seen に書く（資料に写し終えた印）。only は箱の id の集まり（無ければ全部）。戻り値は書いた件数。"""
    by_node, _ = resolve(raw, out_dir, set_path)
    n_marked = 0
    for n in _nodes(raw):
        if n["id"] not in by_node or (only and n["id"] not in only):
            continue
        seen = {}
        for it in by_node[n["id"]]:
            if not it["missing"]:
                seen[it["ref"]] = it["hash"]
                n_marked += 1
        if seen:
            n["props"]["cards_seen"] = seen
    return n_marked


def links_html(items, esc, label="元"):
    """「元 ▸ カードの題」の 1 行（確認ビュー・論文ビュー）。印: 元が変わった・古い・メモ・見つからない。"""
    if not items:
        return ""
    bits = []
    for it in items:
        name = esc(it["title"] or it["ref"])
        tag = ""
        if it["missing"]:
            tag = '<b class="cd-chg">見つからない</b>'
        elif it["changed"]:
            tag = '<b class="cd-chg">元が変わった</b>'
        elif it["state"] in STATE_JA:
            tag = f'<b class="cd-st">{STATE_JA[it["state"]]}</b>'
        a = f'<a href="{esc(it["href"])}" target="_blank" rel="noopener">{name}</a>' if it["href"] else name
        bits.append(f"<span>{a}{tag}</span>")
    return f'<p class="cd-from"><span class="cd-l">{esc(label)} ▸</span>{"".join(bits)}</p>'


CARDS_CSS = """
.cd-from{font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;gap:2px 10px;line-height:1.5;margin:0}
.cd-from .cd-l{font-family:var(--font-mono);white-space:nowrap}
.cd-from a{color:inherit;text-underline-offset:3px}
.cd-from .cd-chg,.cd-from .cd-st{font-weight:600;font-size:11px;margin-left:6px;padding:0 5px;border-radius:3px;white-space:nowrap}
.cd-from .cd-chg{color:var(--accent);background:var(--warn-bg)}
.cd-from .cd-st{border:1px solid var(--line)}
@media print{.cd-from{display:none}}
"""
