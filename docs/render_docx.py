"""deck.json の plan（deck_model.plan の結果）→ 論文調の Word（deck.docx）。python-docx を使う（--docx のときだけ読む）。

並べ方（DOCX.md）:
  表紙の章   → 題（資料の name）・副題（表紙の文）・発表者・日付
  目次の章   → Word の目次フィールド（開いて「フィールドの更新」で埋まる）
  要旨       → 見出し「要旨」（番号なし）＋ スライドごとに段落 1 つ
  付録・バックアップ → 見出しに番号なし。予備スライド（低い役割の文・図）もここ
  それ以外   → 見出し 1「N　章の名前」、スライドごとに見出し 2「N.M　スライドの題」＋段落 1 つ
  段落       → 結論 1 行（props.lead・太字）＋ 本文の文 ＋ ノート（話す原稿）の文
  図         → 段落のすぐ後に画像（中央）＋「図 N　キャプション」。画像が無ければ枠と図番号だけ
  式         → 文の props.math を Word の数式（行形式）で中央に置き、右に式番号 (N)
書式は Word の標準の書式名（Title・Heading 1/2・Normal・Caption）だけを使うので、会社のテンプレート（.dotx/.docx）の書式がそのまま効く。
"""
from pathlib import Path

import deck_model

MARKS = "❶❷❸❹❺❻❼❽❾"
UNNUMBERED = {"要旨", "概要", "付録", "バックアップ"}
APPENDIX = {"付録", "バックアップ"}
END = tuple("。．.！？!?")
CLOSE = "」』）)"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"


def _template_stream(path):
    """.docx はそのまま、.dotx は種類の宣言だけ文書に変えて読む（python-docx は .dotx を開けない）。"""
    import io
    import zipfile
    path = Path(path)
    if path.suffix.lower() != ".dotx":
        return str(path)
    src, buf = zipfile.ZipFile(path), io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for it in src.infolist():
            data = src.read(it.filename)
            if it.filename == "[Content_Types].xml":
                data = data.replace(b"wordprocessingml.template.main+xml", b"wordprocessingml.document.main+xml")
            z.writestr(it, data)
    buf.seek(0)
    return buf


SERIF, SERIF_JA, SANS_JA = "游明朝", "游明朝", "游ゴシック"
# 見本の書式の色（minimalist-ui の taste を tech-report の HTML レポートと同じに写す: 墨・灰・罫は墨）
INK, MUTED, LINE = "111111", "787774", "E6E4DE"


def _fonts(rpr, latin, east):
    """書体を直に決める（テーマの書体を外す）。"""
    from docx.oxml.ns import qn
    f = rpr.find(qn("w:rFonts"))
    if f is None:
        f = rpr.makeelement(qn("w:rFonts"), {})
        rpr.insert(0, f)
    for k in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        f.attrib.pop(qn(k), None)
    f.set(qn("w:ascii"), latin)
    f.set(qn("w:hAnsi"), latin)
    f.set(qn("w:eastAsia"), east)


def _rules(ppr, top=0, bottom=0, color="000000", space=6):
    """段落の上下に罫（太さは 1/8 pt 単位）。"""
    from docx.oxml.ns import qn
    old = ppr.find(qn("w:pBdr"))
    if old is not None:
        ppr.remove(old)
    b = ppr.makeelement(qn("w:pBdr"), {})
    for side, sz in (("top", top), ("bottom", bottom)):
        if sz:
            b.append(b.makeelement(qn(f"w:{side}"), {qn("w:val"): "single", qn("w:sz"): str(sz), qn("w:space"): str(space), qn("w:color"): color}))
    ppr.append(b)


def qn_(tag):
    from docx.oxml.ns import qn
    return qn(tag)


def _cell_border(table, color):
    """表の罫を淡い色の細線に（枠だけの図の置き場）。"""
    from docx.oxml.ns import qn
    tblpr = table._tbl.tblPr
    old = tblpr.find(qn("w:tblBorders"))
    if old is not None:
        tblpr.remove(old)
    b = tblpr.makeelement(qn("w:tblBorders"), {})
    for side in ("top", "left", "bottom", "right"):
        b.append(b.makeelement(qn(f"w:{side}"), {qn("w:val"): "single", qn("w:sz"): "4", qn("w:space"): "0", qn("w:color"): color}))
    tblpr.append(b)


class DocxUnavailable(RuntimeError):
    pass


def require():
    try:
        import docx  # noqa: F401
    except ImportError as e:
        raise DocxUnavailable("python-docx がありません（pip install python-docx）") from e


def _p(n):
    return deck_model.props(n)


def sentence(t):
    """文末に句点が無ければ「。」を足す。閉じ括弧は、その内側が句点で終わるとき（「…だ。）」）だけ文末とみなす。"""
    t = (t or "").strip()
    return t if not t or t.rstrip(CLOSE).endswith(END) else t + "。"


def figure_number_plan(plan):
    """図の通し番号（本編 → 予備の順・同じ図は 1 回）。{図の id: 番号}。"""
    nums = {}
    for s in plan["slides"]:
        for f in s["figures"]:
            nums.setdefault(f["id"], len(nums) + 1)
    for a in plan["appendix"]:
        for x in a["items"]:
            if _p(x).get("kind") == "figure":
                nums.setdefault(x["id"], len(nums) + 1)
    return nums


class Writer:
    def __init__(self, plan, images, para="notes"):
        require()
        from docx import Document
        self.plan, self.images, self.para = plan, images or {}, para
        self.Document = Document
        self.fig_no = figure_number_plan(plan)
        self.eq_no = 0
        self.placed = set()

    # ── 書式 ──
    def open(self, template):
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.oxml.ns import qn
        from docx.shared import Cm, Pt, RGBColor
        if template:
            d = self.Document(_template_stream(template))
            body = d.element.body   # テンプレートの本文は消して書式だけ使う（sectPr は残す）
            for el in list(body):
                if not el.tag.endswith("sectPr"):
                    body.remove(el)
            self.doc = d
            return d
        d = self.Document()
        sec = d.sections[0]
        sec.page_width, sec.page_height = Cm(21.0), Cm(29.7)
        sec.left_margin = sec.right_margin = Cm(2.8)
        sec.top_margin = sec.bottom_margin = Cm(2.5)
        # 見本の書式（tech-report の HTML レポートと同じ見た目）: 全部ゴシック・見出しは太字・色は墨と灰・区切りは墨の罫
        for name, east, size, bold, color in (
                ("Normal", SANS_JA, 10, False, INK), ("Title", SANS_JA, 20, True, INK),
                ("Heading 1", SANS_JA, 13, True, INK), ("Heading 2", SANS_JA, 10.5, True, INK),
                ("Caption", SANS_JA, 8.5, False, MUTED)):
            st = d.styles[name]
            st.font.size = Pt(size)
            st.font.bold = bold
            st.font.italic = False
            st.font.color.rgb = RGBColor.from_string(color)
            _fonts(st.element.get_or_add_rPr(), east, east)
            pf = st.paragraph_format
            pf.alignment = WD_ALIGN_PARAGRAPH.LEFT
            if name == "Normal":
                pf.line_spacing = 1.6
                pf.space_before, pf.space_after = Pt(0), Pt(6)
            elif name == "Title":
                pf.line_spacing = 1.15
                pf.space_before, pf.space_after = Pt(0), Pt(8)
                _rules(st.element.get_or_add_pPr())   # テンプレートの既定の罫を外す
                st.element.get_or_add_pPr().remove(st.element.get_or_add_pPr().find(qn("w:pBdr")))
            elif name == "Heading 1":
                pf.line_spacing = 1.2
                pf.space_before, pf.space_after = Pt(24), Pt(10)
                pf.keep_with_next = True
                _rules(st.element.get_or_add_pPr(), bottom=8, color=INK, space=4)   # 章の下に墨の細い罫（レポートの h2 と同じ）
            elif name == "Heading 2":
                pf.line_spacing = 1.2
                pf.space_before, pf.space_after = Pt(14), Pt(4)
                pf.keep_with_next = True
            elif name == "Caption":
                pf.line_spacing = 1.2
                pf.alignment = WD_ALIGN_PARAGRAPH.CENTER
                pf.space_before, pf.space_after = Pt(4), Pt(14)
        _fonts(d.styles.element.find(qn("w:docDefaults")).find(qn("w:rPrDefault")).find(qn("w:rPr")), SANS_JA, SANS_JA)
        self.page_numbers(d)
        self.doc = d
        return d

    @staticmethod
    def page_numbers(d):
        """フッターの中央にページ番号（PAGE フィールド）。"""
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        p = d.sections[0].footer.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run()
        from docx.shared import Pt, RGBColor
        r.font.size = Pt(8)
        r.font.color.rgb = RGBColor.from_string(MUTED)
        for kind, text in (("begin", None), (None, "PAGE"), ("end", None)):
            if kind:
                fc = OxmlElement("w:fldChar")
                fc.set(qn("w:fldCharType"), kind)
                r._r.append(fc)
            else:
                it = OxmlElement("w:instrText")
                it.set(qn("xml:space"), "preserve")
                it.text = text
                r._r.append(it)

    def width(self):
        sec = self.doc.sections[0]
        return sec.page_width - sec.left_margin - sec.right_margin

    # ── 部品 ──
    def toc(self):
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        p = self.doc.add_paragraph()
        r = p.add_run()
        for kind, text in (("begin", None), (None, 'TOC \\o "1-2" \\h \\z \\u'), ("separate", None), (None, "（Word で開いて目次を更新してください）"), ("end", None)):
            if kind:
                fc = OxmlElement("w:fldChar")
                fc.set(qn("w:fldCharType"), kind)
                r._r.append(fc)
            elif text.startswith("TOC"):
                it = OxmlElement("w:instrText")
                it.set(qn("xml:space"), "preserve")
                it.text = text
                r._r.append(it)
            else:
                t = OxmlElement("w:t")
                t.text = text
                r._r.append(t)

    def text_of(self, t):
        mk = _p(t).get("mark")
        g = f"{MARKS[mk - 1]} " if isinstance(mk, int) and 1 <= mk <= len(MARKS) else ""
        return g + sentence(t.get("name", ""))

    def paragraph(self, s, with_lead=True):
        """スライド 1 枚 → 段落 1 つ（結論 1 行は太字で頭に）。戻り値: 段落の後に置く式の文。"""
        p = self.doc.add_paragraph()
        from docx.shared import Pt
        lead = s.get("lead") if with_lead else ""
        if lead:
            p.add_run(sentence(lead)).bold = True
        cols = (_p(s["node"]).get("columns") or []) if s["layout"].get("columns") else []
        maths = []
        if cols and s.get("columns"):
            for i, grp in enumerate(s["columns"]):
                if not grp:
                    continue
                if i < len(cols) and cols[i]:
                    p.add_run(f"{cols[i]}：").bold = True
                for t in grp:
                    p.add_run(self.text_of(t))
                    maths += [t] if _p(t).get("math") else []
            for t in s.get("callout") or []:
                p.add_run(self.text_of(t))
                maths += [t] if _p(t).get("math") else []
        else:
            for t in s["body"]:
                p.add_run(self.text_of(t))
                maths += [t] if _p(t).get("math") else []
        if self.para == "notes":
            if s.get("notes_text"):
                p.add_run(sentence(s["notes_text"]))
            for t in s["notes"]:
                p.add_run(self.text_of(t))
                maths += [t] if _p(t).get("math") else []
        if not p.runs:
            p._p.getparent().remove(p._p)
        return maths

    def equation(self, t):
        """Word の数式（行形式の文字のまま入れる。Word の数式タブ「2 次元形式」で整う）＋ 右に式番号。"""
        from docx.enum.text import WD_TAB_ALIGNMENT
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        self.eq_no += 1
        p = self.doc.add_paragraph()
        w = self.width()
        p.paragraph_format.tab_stops.add_tab_stop(int(w / 2), WD_TAB_ALIGNMENT.CENTER)
        p.paragraph_format.tab_stops.add_tab_stop(int(w), WD_TAB_ALIGNMENT.RIGHT)
        p.add_run("\t")
        om = OxmlElement("m:oMath")
        mr = OxmlElement("m:r")
        mrp = OxmlElement("m:rPr")
        sty = OxmlElement("m:sty")
        sty.set(qn("m:val"), "p")
        mrp.append(sty)
        mr.append(mrp)
        wrp = OxmlElement("w:rPr")
        font = OxmlElement("w:rFonts")
        for k in ("w:ascii", "w:hAnsi"):
            font.set(qn(k), "Cambria Math")
        wrp.append(font)
        mr.append(wrp)
        mt = OxmlElement("m:t")
        mt.text = str(_p(t)["math"])
        mr.append(mt)
        om.append(mr)
        p._p.append(om)
        p.add_run(f"\t({self.eq_no})")
        return p

    def figure(self, f):
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.shared import Cm, Pt, RGBColor
        if f["id"] in self.placed:
            return
        self.placed.add(f["id"])
        n = self.fig_no.get(f["id"], len(self.fig_no) + 1)
        img = self.images.get(f["id"])
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        if img and Path(img).is_file():
            from docx.image.image import Image as DocxImage
            im = DocxImage.from_file(str(img))
            w = min(Cm(12), self.width())
            if im.px_width and im.px_height and w * im.px_height / im.px_width > Cm(8):   # 縦に長い図は高さ 8 cm に収める
                w = int(Cm(8) * im.px_width / im.px_height)
            p.paragraph_format.keep_with_next = True
            p.paragraph_format.space_before = Pt(6)
            p.paragraph_format.line_spacing = 1.0   # 行間の倍率が図の高さにも掛かるので 1 に戻す
            p.add_run().add_picture(str(img), width=w)
        else:   # 画像が無い図: 枠（1 マスの表）と「ここに図」
            p._p.getparent().remove(p._p)
            tb = self.doc.add_table(rows=1, cols=1)
            tb.style = "Table Grid"
            _cell_border(tb, LINE)
            c = tb.cell(0, 0)
            c.text = f"図 {n}（ここに図を入れる）"
            c.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
            for r in c.paragraphs[0].runs:
                r.font.color.rgb = RGBColor.from_string(MUTED)
        cap = self.doc.add_paragraph(style="Caption")
        lab = cap.add_run(f"図 {n}")
        lab.bold = True
        lab.font.color.rgb = RGBColor.from_string(INK)
        cap.add_run(f"　{f.get('name', '')}")
        cap.alignment = WD_ALIGN_PARAGRAPH.CENTER

    # ── 全体 ──
    def cover(self, chapter):
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        deck = self.plan["deck"]
        from docx.shared import Pt, RGBColor
        kick = self.doc.add_paragraph()   # 題の上の小さな見出し（レポートの kicker）: 字間を空けた灰色の大文字
        kr = kick.add_run(" ・ ".join(x for x in ("REPORT", _p(deck).get("date")) if x))
        kr.font.size, kr.bold = Pt(7.5), True
        kr.font.color.rgb = RGBColor.from_string(MUTED)
        sp = kr._r.get_or_add_rPr().makeelement(qn_("w:spacing"), {qn_("w:val"): "30"})
        kr._r.get_or_add_rPr().append(sp)
        kick.paragraph_format.space_after = Pt(2)
        self.doc.add_paragraph(deck.get("name", ""), style="Title")
        lines = []
        for s in (chapter["slides"] if chapter else []):
            if s["title"] and s["title"] != deck.get("name"):
                lines.append(s["title"])
            lines += [x.get("name", "") for x in s["body"]]
        dp = _p(deck)
        lines.append(dp.get("presenter") or "")
        p = None
        for ln in (x for x in lines if x):   # 副題・著者・日付は灰色で小さく、題の下に左揃え
            p = self.doc.add_paragraph()
            r = p.add_run(ln)
            r.font.color.rgb = RGBColor.from_string(MUTED)
            r.font.size = Pt(9.5)
            p.paragraph_format.space_after = Pt(1)
        if p is not None:   # 表紙の終わりに淡い hairline と大きめの余白
            p.paragraph_format.space_after = Pt(18)
            _rules(p._p.get_or_add_pPr(), bottom=16, color=INK, space=12)   # 表紙の下に墨の太い罫（2 pt）

    def abstract(self, name, slides):
        """要旨: 番号なしの章の見出し（墨の罫）＋ 段落。枠で囲まない。"""
        self.heading(name, 1)
        for s in slides:
            self.slide_block(s, None)

    def heading(self, text, level, num=None):
        """見出し。番号は灰色にして題の字を立たせる。"""
        from docx.shared import RGBColor
        h = self.doc.add_heading("", level=level)
        if num:
            r = h.add_run(f"{num}　")
            r.font.color.rgb = RGBColor.from_string(MUTED)
        h.add_run(text)
        return h

    def slide_block(self, s, sub=None):
        if sub:
            num, _, text = sub.partition("　") if sub[:1].isdigit() else ("", "", sub)
            self.heading(text, 2, num)
        for t in self.paragraph(s):
            self.equation(t)
        for f in s["figures"]:
            self.figure(f)

    def appendix(self):
        for a in self.plan["appendix"]:
            src = a["source"]
            self.doc.add_heading(f"本編「{src['title']}」の補足", level=2)
            p = self.doc.add_paragraph()
            for x in a["items"]:
                if _p(x).get("kind") == "text":
                    p.add_run(self.text_of(x))
            if not p.runs:
                p._p.getparent().remove(p._p)
            for x in a["items"]:
                if _p(x).get("kind") == "text" and _p(x).get("math"):
                    self.equation(x)
            for x in a["items"]:
                if _p(x).get("kind") == "figure":
                    self.figure(x)

    def write(self, path, template=None):
        self.open(template)
        chapters = self.plan["chapters"]
        cover = next((c for c in chapters if _p(c["node"]).get("section") == "表紙"), None)
        self.cover(cover)
        n = 0
        appendix_done = False
        for c in chapters:
            sec = _p(c["node"]).get("section", "")
            name = c["node"].get("name", "") or sec
            if c is cover:
                continue
            if sec == "目次":
                self.doc.add_heading("目次", level=1)
                self.toc()
                continue
            if sec in ("要旨", "概要"):
                self.abstract(name, c["slides"])
                continue
            if sec in UNNUMBERED:
                self.doc.add_heading(name, level=1)
                for s in c["slides"]:
                    self.slide_block(s, s["title"])
                if sec in APPENDIX and not appendix_done:
                    self.appendix()
                    appendix_done = True
                continue
            n += 1
            self.heading(name, 1, str(n))
            m = 0
            for s in c["slides"]:
                if s["title"].strip() == name.strip():   # 題が章の名前と同じなら小見出しを立てない（「1 背景 / 1.1 背景」にしない）
                    self.slide_block(s, None)
                    continue
                m += 1
                self.slide_block(s, f"{n}.{m}　{s['title']}")
        if self.plan["appendix"] and not appendix_done:
            self.doc.add_heading("付録", level=1)
            self.appendix()
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.doc.save(str(path))
        return Path(path)


def build_docx(plan, path, images=None, template=None, para="notes"):
    """plan → deck.docx。images = {図の id: PNG のパス}（写真・図ツールの図・撮った部品の図）。"""
    return Writer(plan, images, para).write(path, template)
