"""論文ビュー（paper.html）— Word（render_docx）と同じ並びと見た目の HTML。携帯でも読め、文字と付箋で直接直せる。

2026-12-12 計画シート docs_set_20261212（部品ごとに正本・論文ビューは文字と付箋だけ・位置の移動は発表資料だけ）。
並び（DOCX.md と同じ）:
  中央に題・副題・「日付 ・ 報告の種類」・著者 → 中央の「要旨」 → 「N　章」 → 「N.M　スライドの題」＋段落 1 つ
  段落 = 結論 1 行（太字）＋ 本文の文 ＋ ノート。式は中央・右に (N)。図は下に「図 N：…」、文字だけの表は三線表で上に「表 N：…」
  参考文献は 1 件 1 段落、付録・予備は番号なし
直接編集: data-id / data-part は確認ビューと同じ（page_edit.js がそのまま効く）。位置の基準（section.slide）が無いので箱は動かない。
"""
import card_refs
import deck_model
import page_edit
import part_draw
import render_docx
import render_html
from render_html import esc, rich, p_

PAPER_CSS = """
body{background:var(--canvas)}
.pg{max-width:860px;margin:0 auto;padding:12px 16px 48px}
.top{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center;padding:6px 170px 10px 0;border-bottom:1px solid var(--line)}
.empty{font-size:13px;color:var(--muted)}
.tz-stage{font-family:var(--font-mono);font-size:11px;color:var(--ink);border:1px solid var(--ink);border-radius:3px;padding:0 8px;white-space:nowrap}
.dl{font-size:13px}
.paper{background:#fff;color:#111;margin-top:16px;padding:56px clamp(18px,7vw,72px) 64px;box-shadow:0 1px 3px rgba(0,0,0,.08);
  font-family:"Yu Mincho","YuMincho","Hiragino Mincho ProN","Noto Serif JP","IPAPMincho",serif;font-size:15px;line-height:1.8;text-align:justify}
.paper.gothic{font-family:var(--font-body)}
.paper h1,.paper h2,.paper h3,.paper .abs-h,.paper th{font-family:"Yu Gothic","YuGothic","Hiragino Sans","Noto Sans JP",sans-serif;font-weight:700}
.paper h1{text-align:center;font-size:clamp(20px,4.6vw,26px);line-height:1.4;margin:0 0 10px}
.paper .sub{text-align:center;margin:0}
.paper .sub:last-of-type{margin-bottom:24px}
.paper .abs-h{text-align:center;font-size:16px;margin:20px 0 4px}
.paper .abs{margin:0 1.5em}
.paper h2{font-size:17px;margin:28px 0 8px}
.paper h3{font-size:15px;margin:18px 0 4px}
.paper h2 .no,.paper h3 .no{margin-right:1em}
.paper p.b{text-indent:1em;margin:0 0 6px}
.paper p.ref{padding-left:2em;text-indent:-2em;margin:0 0 4px;text-align:left}
.paper .eq{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;margin:8px 0;font-style:italic}
.paper .eq .m{grid-column:2}
.paper .eq .n{grid-column:3;justify-self:end;font-style:normal}
.paper figure{margin:14px 0;text-align:center}
.paper figure .box{max-width:520px;margin:0 auto}
.paper figure img{max-width:100%;height:auto}
.paper figure .ph{border:1px solid var(--line);color:var(--muted);padding:40px 0}
.paper figcaption,.paper .tcap{text-align:center;font-size:13.5px;margin:4px 0 0}
.paper .tcap{margin:14px 0 4px}
.paper table.tl{margin:0 auto 14px;border-collapse:collapse;font-size:13.5px;border-top:2px solid #111;border-bottom:2px solid #111}
.paper table.tl th{border-bottom:1px solid #111;padding:4px 12px;text-align:center}
.paper table.tl td{padding:3px 12px;text-align:center}
.paper table.tl td.l{text-align:left}
.paper table.tl .h{font-weight:700}
.paper .part{font-family:var(--font-body)}
@media print{.top{display:none}body{background:#fff}.paper{box-shadow:none;padding:0}}
"""


def _sentence_span(t):
    mk = p_(t).get("mark")
    g = f"{render_docx.MARKS[mk - 1]} " if isinstance(mk, int) and 1 <= mk <= len(render_docx.MARKS) else ""
    return f'{g}<span data-id="{esc(t["id"])}">{rich(render_docx.sentence(t.get("name", "")))}</span>'


PAPER_CARDS_CSS = ".paper .cd-from{font-family:var(--font-body);text-align:left;margin:-2px 0 6px}"


class Paper:
    def __init__(self, plan, font="mincho"):
        self.plan = plan
        self.font = font
        self.fig_no = render_docx.figure_number_plan(plan)
        self.tab_no = render_docx.figure_number_plan(plan, tables=True)
        self.eq = 0
        self.placed = set()
        self.out = []

    # ── 部品 ──
    def para(self, s, with_lead=True, cls="b"):
        bits, maths = [], []
        sid = esc(s["node"]["id"])
        if with_lead and s.get("lead"):
            bits.append(f'<b data-id="{sid}" data-part="lead">{rich(render_docx.sentence(s["lead"]))}</b>')
        texts = s["body"]
        if s["layout"].get("columns") and s.get("columns"):
            texts = [t for g in s["columns"] for t in g] + list(s.get("callout") or [])
        for t in texts:
            bits.append(_sentence_span(t))
            maths += [t] if p_(t).get("math") else []
        if s.get("notes_text"):
            bits.append(f'<span data-id="{sid}" data-part="notes">{rich(render_docx.sentence(s["notes_text"]))}</span>')
        for t in s["notes"]:
            bits.append(_sentence_span(t))
            maths += [t] if p_(t).get("math") else []
        if bits:
            self.out.append(f'<p class="{cls}">' + "".join(bits) + "</p>")
        for t in maths:
            self.equation(t)

    def equation(self, t):
        import math_linear
        self.eq += 1
        m = str(p_(t)["math"])
        inner = math_linear.to_html(m) if math_linear.has_structure(m) else esc(m)
        self.out.append(f'<div class="eq"><span class="m">{inner}</span><span class="n">({self.eq})</span></div>')

    def figure(self, f):
        p = p_(f)
        fid = esc(f["id"])
        src = (self.plan.get("figure_images") or {}).get(f["id"])
        n = self.fig_no.get(f["id"], len(self.fig_no) + 1)
        if src:
            inner = f'<img src="{esc(src)}" alt="{esc(f.get("name"))}" loading="lazy">'
        elif part_draw.can_draw(p) and not part_draw.problems(p["part"], p["data"]):
            inner = f'<div class="part">{part_draw.html(p["part"], p["data"])}</div>'
        else:
            inner = f'<div class="ph">図 {n}（ここに図を入れる）</div>'
        self.out.append(f'<figure><div class="box">{inner}</div>'
                        f'<figcaption>図 {n}：<span data-id="{fid}">{rich(f.get("name", ""))}</span></figcaption></figure>')

    def table(self, f):
        p, data = p_(f), p_(f)["data"]
        fid = esc(f["id"])
        n = self.tab_no.get(f["id"], len(self.tab_no) + 1)
        rows = data.get("rows") or []
        cols = [str(c) for c in data.get("cols") or []]
        grouped = p["part"] == "axis_table" and any(r.get("group") for r in rows)
        noted = any(r.get("note") for r in rows)
        head = ([""] if grouped else []) + [str(data.get("label_head") or "")] + cols + ([str(data.get("note_head") or "含意")] if noted else [])
        off = (1 if grouped else 0) + 1
        h = "".join(f"<th>{esc(x)}</th>" for x in head)
        body, last = [], None
        for r in rows:
            g = r.get("group") or ""
            line = ([g if g != last else ""] if grouped else []) + [str(r.get("label") or "")]
            line += [str(c) for c in (r.get("cells") or [])] + [""] * max(0, len(cols) - len(r.get("cells") or []))
            line += [str(r.get("note") or "")] if noted else []
            win = r.get("win")
            body.append("<tr>" + "".join(
                f'<td class="{"h" if j < off or (isinstance(win, int) and j == off + win) else ""}{" l" if len(t) > 12 else ""}">{esc(t)}</td>'
                for j, t in enumerate(line)) + "</tr>")
            last = g
        self.out.append(f'<p class="tcap">表 {n}：<span data-id="{fid}">{rich(f.get("name", ""))}</span></p>'
                        f'<table class="tl"><thead><tr>{h}</tr></thead><tbody>{"".join(body)}</tbody></table>')

    def place(self, f):
        if f["id"] in self.placed:
            return
        self.placed.add(f["id"])
        (self.table if render_docx.is_native_table(f) else self.figure)(f)

    def heading(self, tag, text, nid, num=None, part=None):
        no = f'<span class="no">{esc(num)}</span>' if num else ""
        dp = f' data-part="{part}"' if part else ""
        self.out.append(f'<{tag} data-id="{esc(nid)}"{dp}>{no}<span>{rich(text)}</span></{tag}>')
        self.cards(nid)

    def cards(self, *nids):
        """元のカード（props.cards）の「元 ▸」。節の見出しの下に小さく出す（印刷では出さない・Word には入れない）。"""
        by = self.plan.get("cards") or {}
        items, seen = [], set()
        for nid in nids:
            for it in by.get(nid, []):
                if it["ref"] not in seen:
                    seen.add(it["ref"])
                    items.append(it)
        self.out.append(card_refs.links_html(items, esc)) if items else None

    def block(self, s, num=None, sub=True):
        if sub:
            self.heading("h3", s["title"], s["node"]["id"], num, "title")
        else:
            self.cards(s["node"]["id"])
        self.para(s)
        self.cards(*[x["id"] for x in s["body"] + s["figures"] + s["notes"]])
        for f in s["figures"]:
            self.place(f)

    # ── 全体 ──
    def cover(self, chapter):
        deck = self.plan["deck"]
        dp = p_(deck)
        self.out.append(f'<h1 data-id="{esc(deck["id"])}">{rich(deck.get("name", ""))}</h1>')
        for s in (chapter["slides"] if chapter else []):
            if s["title"] and s["title"] != deck.get("name"):
                self.out.append(f'<p class="sub" data-id="{esc(s["node"]["id"])}" data-part="title">{rich(s["title"])}</p>')
            for x in s["body"]:
                self.out.append(f'<p class="sub" data-id="{esc(x["id"])}">{rich(x.get("name", ""))}</p>')
        line = " ・ ".join(x for x in (dp.get("date"), dp.get("report_type")) if x)
        if line:
            self.out.append(f'<p class="sub">{esc(line)}</p>')
        if dp.get("presenter"):
            self.out.append(f'<p class="sub">{rich(dp["presenter"])}</p>')

    def appendix(self):
        for a in self.plan["appendix"]:
            self.out.append(f'<h3>本編「{rich(a["source"]["title"])}」の補足</h3>')
            texts = [x for x in a["items"] if p_(x).get("kind") == "text"]
            if texts:
                self.out.append('<p class="b">' + "".join(_sentence_span(t) for t in texts) + "</p>")
            for t in texts:
                if p_(t).get("math"):
                    self.equation(t)
            for x in a["items"]:
                if p_(x).get("kind") == "figure":
                    self.place(x)

    def body(self):
        chapters = self.plan["chapters"]
        cover = next((c for c in chapters if p_(c["node"]).get("section") == "表紙"), None)
        self.cover(cover)
        n, appendix_done = 0, False
        for c in chapters:
            sec = p_(c["node"]).get("section", "")
            name = c["node"].get("name", "") or sec
            cid = c["node"]["id"]
            if c is cover or sec == "目次":
                continue
            if sec in ("要旨", "概要"):
                self.out.append(f'<div class="abs-h" data-id="{esc(cid)}"><span>{rich(name)}</span></div><div class="abs">')
                for s in c["slides"]:
                    self.para(s)
                    for f in s["figures"]:
                        self.place(f)
                self.out.append("</div>")
                self.cards(cid, *[x["id"] for s in c["slides"] for x in [s["node"]] + s["body"] + s["figures"] + s["notes"]])
                continue
            if sec in render_docx.REFERENCES:
                self.heading("h2", name, cid)
                for s in c["slides"]:
                    for t in s["body"] + s["notes"]:
                        self.out.append(f'<p class="ref" data-id="{esc(t["id"])}">{rich(t.get("name", "").strip())}</p>')
                continue
            if sec in render_docx.UNNUMBERED:
                self.heading("h2", name, cid)
                for s in c["slides"]:
                    self.block(s)
                if sec in render_docx.APPENDIX and not appendix_done:
                    self.appendix()
                    appendix_done = True
                continue
            n += 1
            self.heading("h2", name, cid, str(n))
            m = 0
            for s in c["slides"]:
                if s["title"].strip() == name.strip():
                    self.block(s, sub=False)
                    continue
                m += 1
                self.block(s, f"{n}.{m}")
        if self.plan["appendix"] and not appendix_done:
            self.out.append("<h2><span>付録</span></h2>")
            self.appendix()
        return "\n".join(self.out)


def is_paper(plan):
    """論文ビューを作る資料か（章の型が論文・技術報告）。発表資料と論文は正本を分ける（セットで結ぶ・case_set.py）。"""
    return (plan.get("chapter_type") or {}).get("id") in ("paper", "tech_paper")


def build_paper(plan, theme, deck_path=None, font="mincho"):
    deck = plan["deck"]
    dl = plan.get("docx_download")
    head = (f'<div class="top">{render_html._nav("paper.html", plan)}<span class="empty">{render_html._stage_badge(plan)} 論文ビュー（Word と同じ並び）'
            + (f' ・ <a class="dl" href="deck.docx" download="{esc(dl)}">Word を取る</a>' if dl else "") + "</span></div>")
    body = (f'<div class="pg">{head}<article class="paper{" gothic" if font == "gothic" else ""}">'
            + Paper(plan, font).body() + "</article></div>\n" + page_edit.data_script(plan, deck_path))
    return render_html._page(f'{deck.get("name", "")}（論文）', theme, render_html.NAV_CSS + PAPER_CSS + (card_refs.CARDS_CSS + PAPER_CARDS_CSS if plan.get("cards") else "") + page_edit.EDIT_CSS, body, page_edit.EDIT_JS)
