"""計画（deck_model.plan の戻り値）→ PPTX。テンプレート（スライドマスタ）のレイアウトとプレースホルダーに流し込む。

HTML（render_html.py）と同じ計画を読むので、置き場所は同じ:
  タイトル = スライドの name ／ 本体 = 高い役割の文と図 ／ ノート = notes ＋ 中の役割 ／ 予備スライド（A1, A2 …）= 低い役割

テンプレートは tazuna.config.json の pptx_template（.pptx / .potx）。無ければ templates/sample_template.pptx（架空）。
こちらのレイアウト 8 種 → テンプレートのレイアウトの対応は、設定 pptx_layouts があればそれ、無ければ
プレースホルダーの種類と並びから自動で決める（auto_mapping）。対応の書き方は docs/PPTX.md。

対応づけ（P4c の往復用）: 作った図形・プレースホルダーの名前は「tz:」＋ 参照を空白で並べたもの。
  参照 = ノードの id、または「id:部分」（部分 = title / notes / footer / no / caption / label / who / column-0〜2 / body-0〜2 / rule …）
  例: タイトル「tz:s04:title」、本体「tz:t04a t04b t04c」（段落の順 = id の順）、図「tz:f_flow」
スライド自体の名前（p:cSld の name）は「tz:<スライドの id>」、予備スライドは「tz:<元のスライドの id>#A1」。

python-pptx が要る（requirements.txt）。build.py は --pptx のときだけこのモジュールを読む。
"""
import copy
import io
import json
import re
import zipfile
from pathlib import Path

import deck_model
import part_draw
import parts

try:
    from lxml import etree
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.enum.dml import MSO_THEME_COLOR
    from pptx.enum.dml import MSO_LINE
    from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE, PP_PLACEHOLDER
    from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
    from pptx.parts.image import Image as PptxImage
    from pptx.shapes.placeholder import PicturePlaceholder
    from pptx.util import Emu, Pt
    HAVE_PPTX = True
except ImportError:  # HTML だけ作るときは要らない
    HAVE_PPTX = False

HERE = Path(__file__).resolve().parent
SAMPLE_TEMPLATE = HERE / "templates" / "sample_template.pptx"
INSTALL_HINT = "python-pptx がありません。PPTX を作るには: pip install -r tools/tazuna/docs/requirements.txt"

OUR_LAYOUTS = ("cover", "section", "message", "figure_text", "figure_only", "compare", "summary", "columns3")
MAP_KEYS = ("layout", "title", "body", "body2", "body3", "head", "head2", "head3", "picture")
COL_KEYS = (("head", "body"), ("head2", "body2"), ("head3", "body3"))  # 列ごとの見出し・本文のキー（左から）
MARKS = "❶❷❸❹❺❻❼❽❾"
PREFIX = "tz:"
IN = 914400
_A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"

# 自動の対応: こちらのレイアウト → テンプレートのレイアウトの「形」を、先に書いたものから探す
AUTO_ORDER = {
    "cover": ("cover", "section", "one", "title_only"),
    "section": ("section", "one", "title_only"),
    "message": ("title_only", "one"),
    "figure_text": ("two", "one", "title_only"),
    "figure_only": ("title_only", "picture", "one"),
    "compare": ("compare", "two", "one"),
    "summary": ("one", "title_only"),
    "columns3": ("compare3", "three", "title_only"),
}
SECTION_NAME = re.compile(r"section|セクション|章", re.I)


class PptxUnavailable(RuntimeError):
    """python-pptx が無い、またはテンプレートが読めない。"""


def require():
    if not HAVE_PPTX:
        raise PptxUnavailable(INSTALL_HINT)


# ───────────────────────────── テンプレートを開く・調べる ─────────────────────────────

def open_template(path):
    """.pptx / .potx を開き、入っているスライドを外した Presentation を返す（マスタとレイアウトは残す）。"""
    require()
    path = Path(path)
    if not path.is_file():
        raise PptxUnavailable(f"テンプレートがありません: {path}")
    data = path.read_bytes()
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            ct = z.read("[Content_Types].xml")
            if b"presentationml.template.main+xml" in ct:  # .potx は本体の種類だけ違う。.pptx として開き直す
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as w:
                    for item in z.infolist():
                        blob = z.read(item.filename)
                        if item.filename == "[Content_Types].xml":
                            blob = blob.replace(b"presentationml.template.main+xml", b"presentationml.presentation.main+xml")
                        w.writestr(item, blob)
                data = buf.getvalue()
        prs = Presentation(io.BytesIO(data))
    except (zipfile.BadZipFile, KeyError, ValueError) as e:
        raise PptxUnavailable(f"テンプレートを開けません: {path}（{e}）") from e
    lst = prs.slides._sldIdLst
    for sid in list(lst):
        prs.part.drop_rel(sid.rId)
        lst.remove(sid)
    return prs


def _ph_type(ph):
    try:
        return ph.placeholder_format.type
    except ValueError:
        return None


FOOTERS = None if not HAVE_PPTX else (PP_PLACEHOLDER.DATE, PP_PLACEHOLDER.FOOTER, PP_PLACEHOLDER.SLIDE_NUMBER)
TITLES = None if not HAVE_PPTX else (PP_PLACEHOLDER.TITLE, PP_PLACEHOLDER.CENTER_TITLE)


def _type_name(t):
    return t.name if t is not None else "UNKNOWN"


def layout_info(layout, slide_h):
    """レイアウト 1 つの形を調べる。戻り値 dict（name, title, content[], category）。"""
    title, content, vertical = None, [], False
    for ph in layout.placeholders:
        t = _ph_type(ph)
        if ph.element.ph_orient == "vert" or t == PP_PLACEHOLDER.VERTICAL_TITLE:
            vertical = True
        if t in FOOTERS:
            continue
        if t in TITLES and title is None:
            title = ph
        elif t not in TITLES:
            content.append(ph)
    info = {"layout": layout, "name": layout.name, "title": title, "content": content}
    if vertical:
        cat = "other"
    elif title is not None and _ph_type(title) == PP_PLACEHOLDER.CENTER_TITLE:
        cat = "cover"
    elif title is None:
        cat = "blank"
    elif not content:
        cat = "title_only"
    elif len(content) == 1:
        c = content[0]
        if _ph_type(c) == PP_PLACEHOLDER.PICTURE:
            cat = "picture"
        elif SECTION_NAME.search(layout.name or "") or (_ph_type(c) == PP_PLACEHOLDER.BODY and c.height < 0.5 * slide_h
                                                         and c.width > 0.6 * title.width):
            cat = "section"
        else:
            cat = "one"
    elif len(content) == 2:
        a, b = sorted(content, key=lambda p: p.left)
        side = b.left >= a.left + a.width * 0.8
        similar = 0.7 <= a.width / max(b.width, 1) <= 1.4 and 0.7 <= a.height / max(b.height, 1) <= 1.4
        cat = "two" if side and similar else "other"
    elif len(content) == 4:
        cols = _columns(content)
        cat = "compare" if cols else "other"
    elif len(content) == 3:
        cat = "three" if _side_by_side(content) else "other"
    elif len(content) == 6:
        cat = "compare3" if _columns(content, 3) else "other"
    else:
        cat = "other"
    info["category"] = cat
    return info


def _columns(content, n=2):
    """見出し＋本文が n 列（比較は 2・3 列は 3）の枠を [(見出し, 本文), …]（左から）に分ける。分けられなければ None。"""
    xs = sorted(content, key=lambda p: p.left)
    groups = [xs[2 * i:2 * i + 2] for i in range(n)]
    if len(xs) != 2 * n:
        return None
    for a, b in zip(groups, groups[1:]):
        if max(p.left for p in a) >= min(p.left for p in b):
            return None
    out = []
    for col in groups:
        head, body = sorted(col, key=lambda p: p.top)
        if head.height >= body.height:
            return None
        out.append((head, body))
    return out


def _side_by_side(content):
    """同じくらいの大きさの枠が左右に重ならず並ぶか（2 つ・3 つのコンテンツ）。"""
    xs = sorted(content, key=lambda p: p.left)
    for a, b in zip(xs, xs[1:]):
        if b.left < a.left + a.width * 0.8:
            return False
        if not (0.7 <= a.width / max(b.width, 1) <= 1.4 and 0.7 <= a.height / max(b.height, 1) <= 1.4):
            return False
    return True


def _area(ph):
    return ph.width * ph.height


def roles_for(our, info):
    """こちらのレイアウトでの置き場所 → テンプレートのプレースホルダーの idx。"""
    r = {"layout": info["name"], "title": info["title"].placeholder_format.idx if info["title"] is not None else None}
    content, cat = info["content"], info["category"]
    idx = lambda p: p.placeholder_format.idx  # noqa: E731
    if our == "columns3" and cat in ("compare3", "three"):
        if cat == "compare3":
            for (hk, bk), (h, b) in zip(COL_KEYS, _columns(content, 3)):
                r.update({hk: idx(h), bk: idx(b)})
        else:
            for (_, bk), b in zip(COL_KEYS, sorted(content, key=lambda p: p.left)):
                r[bk] = idx(b)
    elif cat in ("compare3", "three"):  # ほかのレイアウトがここに来たら左の枠だけ使う
        r.update(body=idx(sorted(content, key=lambda p: p.left)[0]))
    elif our == "columns3":  # 3 列の枠が無い: 枠は使わず文字の箱を 3 つ組む（Title Only と同じ）
        pass
    elif cat == "compare":
        (h0, b0), (h1, b1) = _columns(content)
        if our == "compare":
            r.update(head=idx(h0), body=idx(b0), head2=idx(h1), body2=idx(b1))
        else:
            if our in ("figure_text", "figure_only"):
                r.update(picture=idx(b0), body=idx(b1))
            else:
                r.update(body=idx(b0))
    elif cat == "two":
        a, b = sorted(content, key=lambda p: p.left)
        if our == "compare":
            r.update(body=idx(a), body2=idx(b))
        elif our in ("figure_text", "figure_only"):
            r.update(picture=idx(a), body=idx(b))
        else:
            r.update(body=idx(a))
    elif content:
        pics = [p for p in content if _ph_type(p) == PP_PLACEHOLDER.PICTURE]
        texts = [p for p in content if _ph_type(p) != PP_PLACEHOLDER.PICTURE]
        sub = [p for p in texts if _ph_type(p) == PP_PLACEHOLDER.SUBTITLE]
        if our in ("figure_text", "figure_only") and pics:
            r["picture"] = idx(max(pics, key=_area))
        if texts:
            r["body"] = idx(sub[0] if sub else max(texts, key=_area))
    return r


def auto_mapping(prs):
    """テンプレートを見て、こちらの 8 レイアウトの対応を決める（設定が無いとき）。"""
    infos = [layout_info(l, prs.slide_height) for l in prs.slide_layouts]
    out = {}
    for our in OUR_LAYOUTS:
        pick = None
        for cat in AUTO_ORDER[our]:
            pick = next((i for i in infos if i["category"] == cat), None)
            if pick:
                break
        if pick is None:
            pick = next((i for i in infos if i["title"] is not None), infos[0])
        out[our] = roles_for(our, pick)
    return out


def resolve_mapping(prs, cfg_layouts=None, notes=None):
    """設定 pptx_layouts を自動の対応に重ねる。書いてないキーは、指定のレイアウトから自動で埋める。"""
    notes = notes if notes is not None else []
    auto = auto_mapping(prs)
    by_name = {l.name: l for l in prs.slide_layouts}
    out = {}
    cfg_layouts = cfg_layouts or {}
    for k in cfg_layouts:
        if k not in OUR_LAYOUTS and not k.startswith("_"):
            notes.append(f"pptx_layouts: 知らないレイアウト '{k}' は無視します（使えるもの: {', '.join(OUR_LAYOUTS)}）")
    for our in OUR_LAYOUTS:
        c = cfg_layouts.get(our)
        if not isinstance(c, dict):
            out[our] = auto[our]
            continue
        for k in c:
            if k not in MAP_KEYS and not k.startswith("_"):
                notes.append(f"pptx_layouts.{our}: 知らないキー '{k}' は無視します（使えるキー: {', '.join(MAP_KEYS)}）")
        name = c.get("layout", auto[our]["layout"])
        if name not in by_name:
            notes.append(f"pptx_layouts.{our}: テンプレートにレイアウト '{name}' がありません → 自動の対応（{auto[our]['layout']}）を使います")
            out[our] = auto[our]
            continue
        lay = by_name[name]
        base = roles_for(our, layout_info(lay, prs.slide_height)) if name != auto[our]["layout"] else dict(auto[our])
        if any(k in c for k in MAP_KEYS[1:]):  # idx を 1 つでも書いたら、書いた分だけ使う（残りは自動に頼らない）
            base = {"layout": name, "title": base.get("title")}
        have = {ph.placeholder_format.idx for ph in lay.placeholders}
        for k in MAP_KEYS[1:]:
            if k in c:
                v = c[k]
                if v is not None and v not in have:
                    notes.append(f"pptx_layouts.{our}.{k}: レイアウト '{name}' に idx {v} のプレースホルダーがありません → 使いません")
                    v = None
                base[k] = v
        base["configured"] = True  # 設定で決めた対応: テンプレートの枠の位置をそのまま使う
        out[our] = base
    return out


def inspect_template(path):
    """テンプレートのレイアウトとプレースホルダー（idx・種類・名前・位置と大きさ）と、自動の対応を返す（JSON にできる dict）。"""
    prs = open_template(path)
    emu_in = lambda v: round(v / IN, 2) if v is not None else None  # noqa: E731
    layouts = []
    for i, l in enumerate(prs.slide_layouts):
        info = layout_info(l, prs.slide_height)
        layouts.append({
            "index": i, "name": l.name, "category": info["category"],
            "placeholders": [{"idx": ph.placeholder_format.idx, "type": _type_name(_ph_type(ph)), "name": ph.name,
                              "left_in": emu_in(ph.left), "top_in": emu_in(ph.top),
                              "width_in": emu_in(ph.width), "height_in": emu_in(ph.height)}
                             for ph in l.placeholders],
        })
    return {"file": str(path), "slide_size_in": {"width": emu_in(prs.slide_width), "height": emu_in(prs.slide_height)},
            "masters": [m.name if hasattr(m, "name") else "" for m in prs.slide_masters],
            "layouts": layouts, "auto_mapping": auto_mapping(prs),
            "_how": "auto_mapping を tazuna.config.json の pptx_layouts に写して直す。キー: " + ", ".join(MAP_KEYS)}


# ───────────────────────────── 文字の見た目（4 段の大きさ・書体） ─────────────────────────────

class Style:
    """文字の大きさは theme.type_scale の 4 段だけ（例外は表紙の題 cover の 1 つ）。書体は theme.fonts.body の先頭（既定 Yu Gothic UI）。
    respect_template_fonts=True なら書体はテンプレートに任せる（大きさは 4 段のまま）。"""

    def __init__(self, theme=None, respect_template_fonts=False):
        import render_html  # 標準ライブラリだけ（既定の見た目は HTML と共通）
        t = theme or render_html.DEFAULT_THEME
        self.scale = dict(render_html.DEFAULT_THEME["type_scale"], **(t.get("type_scale") or {}))
        self.scale["part"] = round(self.scale["body"] * 1.15, 1)   # 対比の項目・流れ図の名前（HTML の 1.15 倍と同じ）
        lay = dict(render_html.DEFAULT_THEME["layout"], **(t.get("layout") or {}))
        self.ratio = float(lay["figure_text_ratio"])
        self.ratio_text = float(lay.get("figure_text_ratio_text", self.ratio))
        emph = str(dict(render_html.DEFAULT_THEME["colors"], **(t.get("colors") or {}))["emphasis"]).lstrip("#")
        self.emphasis = RGBColor(int(emph[0:2], 16), int(emph[2:4], 16), int(emph[4:6], 16))   # 図・表の強調（青。赤は良くないことの色）
        fonts = t.get("fonts") or render_html.DEFAULT_THEME["fonts"]
        self.font = None if respect_template_fonts else render_html.first_family(fonts.get("body"))
        self.head_font = None if respect_template_fonts else render_html.first_family(fonts.get("heading"))

    def pt(self, key):
        return self.scale[key]

    def run(self, r, key, bold=None, head=False, light=False):
        r.font.size = Pt(self.scale[key])
        if bold is not None:
            r.font.bold = bold
        face = self.head_font if head else self.font
        if light and face and face in LIGHT_FACES:  # 細い字（列の数字 01 02 03）。細い書体のある書体だけ
            face = LIGHT_FACES[face]
        if face:
            rpr = r._r.get_or_add_rPr()
            for tag in ("latin", "ea", "cs"):
                for el in rpr.findall(f"{{{A_NS}}}{tag}"):
                    rpr.remove(el)
            for tag in ("latin", "ea", "cs"):
                etree.SubElement(rpr, f"{{{A_NS}}}{tag}").set("typeface", face)


# ───────────────────────────── 描く道具 ─────────────────────────────

def _name(shape, *refs):
    shape.name = PREFIX + " ".join(refs)


def _p(n):
    v = n.get("props")
    return v if isinstance(v, dict) else {}


class Box:
    __slots__ = ("x", "y", "w", "h")

    def __init__(self, x, y, w, h):
        self.x, self.y, self.w, self.h = int(x), int(y), int(max(w, 1)), int(max(h, 1))

    @classmethod
    def of(cls, shape):
        return cls(shape.left, shape.top, shape.width, shape.height)

    def split_x(self, ratio, gap):
        a = int((self.w - gap) * ratio)
        return Box(self.x, self.y, a, self.h), Box(self.x + a + gap, self.y, self.w - a - gap, self.h)

    def split_y(self, ratio, gap):
        a = int((self.h - gap) * ratio)
        return Box(self.x, self.y, self.w, a), Box(self.x, self.y + a + gap, self.w, self.h - a - gap)


def _line(slide, x1, y1, x2, y2):
    """直線。python-pptx の直線はテーマの効果 1 番（多くのテンプレートで影）を参照するので、効果を空にして影を消す。"""
    ln = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Emu(x1), Emu(y1), Emu(x2), Emu(y2))
    sppr = ln._element.spPr
    for old in sppr.findall(f"{{{_A_NS}}}effectLst"):
        sppr.remove(old)
    etree.SubElement(sppr, f"{{{_A_NS}}}effectLst")   # spPr の末尾（ln の後ろ）＝スキーマの順どおり
    _strip_theme_style(ln)   # 線の色・太さは呼び出し側で必ず明示する（参照が無いと既定の線になる）
    return ln


def _strip_theme_style(shape):
    """図形からテーマの書式（p:style: 線・塗り・効果の参照）を外す。LibreOffice などは spPr の空の効果を無視して
    テーマの効果（多くのテンプレートで影）を当てるため。塗り・線は呼び出し側で明示しておくこと。"""
    for st in shape._element.findall("{http://schemas.openxmlformats.org/presentationml/2006/main}style"):
        shape._element.remove(st)


def _no_inset(tf):
    tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = Emu(0)


def _remove(shape):
    el = shape.element
    el.getparent().remove(el)


def _set_box(shape, b):
    shape.left, shape.top, shape.width, shape.height = Emu(b.x), Emu(b.y), Emu(b.w), Emu(b.h)


def _bullet(par, kind):
    """kind: None = 記号なし ／ 'num' = 番号 ／ 'keep' = テンプレートのまま。"""
    if kind == "keep":
        return
    ppr = par._p.get_or_add_pPr()
    for tag in ("buNone", "buChar", "buAutoNum"):
        for el in ppr.findall(f"{{{A_NS}}}{tag}"):
            ppr.remove(el)
    if kind == "num":
        etree.SubElement(ppr, f"{{{A_NS}}}buAutoNum").set("type", "arabicPeriod")
    else:
        etree.SubElement(ppr, f"{{{A_NS}}}buNone")
        ppr.set("marL", "0")
        ppr.set("indent", "0")


def _muted(font, amount=0.45):
    font.color.theme_color = MSO_THEME_COLOR.TEXT_1
    font.color.brightness = amount


class Painter:
    """段落を書く。大きさは 4 段のどれか・書体は Style が決める。"""

    def __init__(self, style):
        self.st = style

    def fill(self, tf, items, bullets="keep", size="body", spacing=None, anchor=None, align=None):
        """items: [{text, mark, bold, tag, muted, numbered, size}]。spacing=(行間の倍率, 段落の後の空き pt)。"""
        tf.clear()
        tf.word_wrap = True
        tf.auto_size = MSO_AUTO_SIZE.TEXT_TO_FIT_SHAPE  # あふれたら縮める（PowerPoint は編集時・LibreOffice は表示時）
        if anchor is not None:
            tf.vertical_anchor = anchor
        for i, it in enumerate(items):
            par = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            key = it.get("size", size)
            mk = it.get("mark")
            if isinstance(mk, int) and 1 <= mk <= len(MARKS):
                r = par.add_run()
                r.text = MARKS[mk - 1] + " "
                self.st.run(r, key, bold=True)
                r.font.color.theme_color = MSO_THEME_COLOR.TEXT_1  # ❶❷❸ は文字と同じ黒
                _bullet(par, None)
            elif it.get("numbered"):
                _bullet(par, "num")
            else:
                _bullet(par, bullets)
            if it.get("tag"):
                r = par.add_run()
                r.text = f"［{it['tag']}］"
                self.st.run(r, key)
                _muted(r.font)
            # 文の中の改行（\n）は行の区切り（段落は分けない。最終版で人が入れた改行を戻したもの。HTML は pre-line）
            for k, chunk in enumerate(str(it["text"]).split("\n")):
                if k:
                    par.add_line_break()
                for seg, strong in deck_model.bold_runs(chunk):   # 文の中の **強調** は太字の run
                    r = par.add_run()
                    r.text = seg
                    self.st.run(r, key, bold=bool(it.get("bold")) or strong, head=bool(it.get("head")), light=bool(it.get("light")))
                    if it.get("muted"):
                        _muted(r.font)
                    elif it.get("ink"):
                        r.font.color.theme_color = MSO_THEME_COLOR.TEXT_1
            if it.get("math"):   # 式は文の下の行に、組んだ数式（OMML）で置く。数式を描けない道具には行形式の文字を見せる
                par.add_line_break()
                el, end = _math_el(it["math"], self.st.scale[key]), par._p.find(f"{{{A_NS}}}endParaRPr")
                (end.addprevious(el) if end is not None else par._p.append(el))   # a:endParaRPr は段落の最後に残す
            if spacing:
                par.line_spacing = spacing[0]
                if i < len(items) - 1:
                    par.space_after = Pt(spacing[1])
            if align is not None:
                par.alignment = align

    def textbox(self, slide, b, items, **kw):
        tb = slide.shapes.add_textbox(Emu(b.x), Emu(b.y), Emu(b.w), Emu(b.h))
        kw.setdefault("bullets", None)
        self.fill(tb.text_frame, items, **kw)
        return tb


MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006"
A14_NS = "http://schemas.microsoft.com/office/drawing/2010/main"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"


def _math_el(src, size_pt):
    """PowerPoint の数式（a14:m の中の m:oMath）。代わりの表示（mc:Fallback）は行形式の文字。"""
    import html as _html
    import math_linear
    from lxml import etree
    rp = f'<a:rPr lang="en-US" sz="{int(size_pt * 100)}"><a:latin typeface="Cambria Math"/><a:cs typeface="Cambria Math"/></a:rPr>'
    xml = (f'<mc:AlternateContent xmlns:mc="{MC_NS}" xmlns:a="{A_NS}" xmlns:a14="{A14_NS}" xmlns:m="{M_NS}">'
           f'<mc:Choice Requires="a14"><a14:m><m:oMath>{math_linear.to_omml(src, rp)}</m:oMath></a14:m></mc:Choice>'
           f'<mc:Fallback><a:r><a:rPr lang="en-US" sz="{int(size_pt * 100)}"/><a:t>{_html.escape(src, quote=False)}</a:t></a:r></mc:Fallback>'
           '</mc:AlternateContent>')
    return etree.fromstring(xml)


def _text_items(texts, summary=False):
    out = []
    for t in texts:
        p = _p(t)
        m = p.get("math")
        out.append({"text": t.get("name", ""), "math": m if isinstance(m, str) and m.strip() else None, "mark": p.get("mark"),
                    "bold": summary and p.get("role") == "結論", "numbered": summary})
    return out


# ───────────────────────────── 図 ─────────────────────────────

def figure_image(f, deck_dir):
    """図の実体の場所。探し方は HTML ビューと共通（deck_model.figure_image）。"""
    import deck_model
    return deck_model.figure_image(f, deck_dir)


def _fit(img_w, img_h, b):
    s = min(b.w / img_w, b.h / img_h)
    w, h = int(img_w * s), int(img_h * s)
    return Box(b.x + (b.w - w) // 2, b.y + (b.h - h) // 2, w, h)


# ───────────────────────────── スライド ─────────────────────────────

BAND_PAD = int(0.257 * IN)  # 見出しの帯 = 24pt の 1 行（行間 1.5）＋この空き。会社のテンプレートの上の帯（24pt の題がちょうど入る）に合わせる
TITLE_LS = 1.2             # アクションタイトルの行間（2 行ぶんの箱にぴったり入る）
BOTTOM = int(0.2 * IN)     # 下の余白（フッターは会社のマスタが出す）。HTML の .in の下の padding 1.5cqw
SIDE = int(0.5 * IN)       # 左右の余白（自動の対応のとき）。HTML の .in の左右の padding 3.75cqw
GAP = int(0.3 * IN)        # 図と文・2 列の間
UNDER_TITLE = int(0.227 * IN)    # タイトルの下 → 中身までの空き（罫線は引かない）。HTML の .s-title の margin-bottom .75cqw
RULE_GAP = int(0.05 * IN)
PAD = int(0.1 * IN)        # 文字の箱の上下の内側の余白（2 × 0.05in）
# 列のあるレイアウト（比較・3 列）。HTML の .cg と同じ寸法（1in = 7.5cqw）
COL_TOP = int(0.4 * IN)          # タイトルの下の罫線 → 列の頭までの空き（最小。かたまりはその下の本体の上下の真ん中）
COL_GUTTER = int(0.667 * IN)     # 列の間（空きだけで分ける）
NUM_GAP = int(0.15 * IN)         # 数字 01 → 見出し
COL_FIG_MAX_3 = 18.0   # 列の頭の画像の高さの上限（スライド幅に対する %・HTML の cqw と同じ）: 3 列
COL_FIG_MAX_2 = 26.0   # 2 列（比較）
STEP_DOT = int(0.56 * IN)        # ステップの丸の直径（遠くの席からも読める大きさ）
STEP_GREY = 0.35                 # 丸と線は文字色を 35% 明るくした濃いグレー（主役の文字より一段引く）
STEP_GAP = int(0.21 * IN)        # 丸 → 見出し
HEAD_GAP = int(0.125 * IN)       # 見出し → 文
CALLOUT_GAP = int(0.4 * IN)      # 列 → まとめ
CALLOUT_RULE = int(0.3 * IN)     # まとめの左のアクセントの線の長さ
CALLOUT_INDENT = int(0.47 * IN)  # まとめの文の左端（線 0.3in ＋ 空き）
COLUMN_STYLES = ("numbers", "steps")
LIGHT_FACES = {"Yu Gothic UI": "Yu Gothic UI Light", "Yu Gothic": "Yu Gothic Light"}


def column_style(node):
    """列の書き方（props.column_style）。既定 numbers。古い column_marks: true も numbers。"""
    v = (node.get("props") or {}).get("column_style")
    return v if v in COLUMN_STYLES else "numbers"


class Builder:
    def __init__(self, plan, prs, mapping, deck_dir=None, style=None):
        self.plan, self.prs, self.mapping, self.deck_dir = plan, prs, mapping, deck_dir
        self.st = style or Style()
        self.pa = Painter(self.st)
        self.by_name = {l.name: l for l in prs.slide_layouts}
        self.total = len(plan["slides"])
        self.missing = []
        self.reveals = []   # いまのスライドでクリックで出す画像の図形 id（slide() の最後に動きを書く）
        self.auto = True    # いまのスライドが自動の対応か（自動なら左右の余白は SIDE・設定の対応ならテンプレートの枠に合わせる）

    # ── 枠の位置 ──
    def frame_x(self, layout):
        W = self.prs.slide_width
        if self.auto:
            return (SIDE, W - 2 * SIDE)
        t = layout_info(layout, self.prs.slide_height)["title"]
        W = self.prs.slide_width
        return (t.left, t.width) if t is not None else (int(W * 0.06), int(W * 0.88))

    def band_h(self):
        """上の見出しの帯の高さ（24pt = heading の 1 行＋空き）。"""
        return int(self.st.pt("heading") * 1.5 * 12700) + BAND_PAD

    def title_lines(self, text, w):
        """アクションタイトルが幅 w（EMU）の箱で何行になるか（文字の幅の見積もり: deck_model.line_count。1 行か 2 行・もっと長ければ行数ぶん）。"""
        import deck_model
        return deck_model.line_count(text, w / 12700, self.st.pt("title"))

    def header(self, layout, title_text=""):
        """自動の対応のときの見出し: いちばん上の帯（24pt の 1 行ぶん）の上下中央に章の名前（アクションタイトルと
        同じ大きさ・左右の中央）→ 帯のすぐ下にアクションタイトルの箱（その行数ぶんだけ。罫線なし）。中身はその下。"""
        x, w = self.frame_x(layout)
        band = self.band_h()
        tt_h = int(self.title_lines(title_text, w) * self.st.pt("title") * TITLE_LS * 12700)
        return Box(x, 0, w, band), Box(x, band, w, tt_h)

    def content_box(self, layout, title_shape=None):
        """中身の箱 = タイトルの下 〜 下の余白。"""
        x, w = self.frame_x(layout)
        H = self.prs.slide_height
        if title_shape is not None:
            top = title_shape.top + title_shape.height + UNDER_TITLE
        else:
            t = layout_info(layout, H)["title"]
            top = (t.top + t.height + UNDER_TITLE) if t is not None else int(H * 0.15)
        return Box(x, top, w, H - BOTTOM - top)

    def new_slide(self, our, slide_name):
        m = self.mapping[our]
        layout = self.by_name[m["layout"]]
        slide = self.prs.slides.add_slide(layout)
        slide._element.cSld.set("name", PREFIX + slide_name)
        phs = {ph.placeholder_format.idx: ph for ph in slide.placeholders}
        return slide, layout, m, phs

    def take(self, phs, m, key):
        idx = m.get(key)
        return phs.pop(idx, None) if idx is not None else None

    def title(self, slide, layout, phs, m, text, ref, size="title", box=None, bold=False):
        ph = self.take(phs, m, "title")
        if ph is None:
            b = box or self.header(layout)[1]
            ph = self.pa.textbox(slide, b, [{"text": text, "size": size, "bold": bold, "head": True}],
                                 anchor=MSO_ANCHOR.MIDDLE if box is not None else MSO_ANCHOR.TOP,
                                 spacing=(TITLE_LS, 0) if box is not None else None)
        else:
            if box is not None:
                _set_box(ph, box)
            self.pa.fill(ph.text_frame, [{"text": text, "size": size, "bold": bold, "head": True}], bullets=None,
                         anchor=MSO_ANCHOR.MIDDLE if box is not None else None,
                         spacing=(TITLE_LS, 0) if box is not None else None)
        if box is not None:  # 行数ぶんの箱: 内側の余白は上下 0（HTML の .s-title と同じ）
            tf = ph.text_frame
            tf.margin_top = tf.margin_bottom = Emu(0)
            tf.vertical_anchor = MSO_ANCHOR.MIDDLE
        _name(ph, f"{ref}:title")
        return ph

    def lead(self, slide, area, s, align=None):
        """結論 1 行（slide の props.lead・型 research）。中身の箱のいちばん上に本文の大きさの太字で 1 行置き、
        残りの箱を返す。無ければ箱をそのまま返す。"""
        text = s.get("lead") or ""
        if not text.strip():
            return area
        h = int(self.st.pt("body") * 1.5 * 12700) + PAD
        tb = self.pa.textbox(slide, Box(area.x, area.y, area.w, h), [{"text": text, "bold": True}],
                             anchor=MSO_ANCHOR.MIDDLE, align=align)
        _name(tb, f"{s['node']['id']}:lead")
        top = area.y + h + UNDER_TITLE
        return Box(area.x, top, area.w, area.y + area.h - top)

    def label(self, slide, box, title_shape, text, ref, accent=False):
        """章の名前（スライドの見出し。アクションタイトルと同じ大きさの太字・左右の中央）。
        box が無い（設定の対応）ときは、タイトルの上に空きがあれば置く。"""
        if box is None:
            h = int(self.st.pt("title") * 1.5 * 12700) + PAD
            if title_shape is None or title_shape.top < h + int(0.05 * IN):
                return
            box = Box(title_shape.left, title_shape.top - h, title_shape.width, h)
            for sh in slide.placeholders:
                if sh.element is title_shape.element:
                    continue
                if sh.left < box.x + box.w and box.x < sh.left + sh.width and sh.top < box.y + box.h and box.y < sh.top + sh.height:
                    return
        tb = self.pa.textbox(slide, box, [{"text": text, "size": "title", "bold": True, "head": True}],
                             anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
        if accent:
            tb.text_frame.paragraphs[0].runs[0].font.color.theme_color = MSO_THEME_COLOR.ACCENT_1
        _name(tb, ref)

    def notes(self, slide, s):
        items, refs = [], []
        if s["notes_text"]:
            items.append(s["notes_text"])
            refs.append(f"{s['node']['id']}:notes")
        for t in s["notes"]:
            items.append(f"［{_p(t).get('role', '')}］{t.get('name', '')}")
            refs.append(t["id"])
        if not items:
            return
        ns = slide.notes_slide
        ns.notes_text_frame.text = "\n".join(items)
        _name(ns.notes_placeholder, *refs)

    def body(self, slide, phs, m, key, texts, box, summary=False, anchor=None, spacing=None, size="body"):
        """本体の文を本文の枠（無ければ文字の箱）へ。box があれば枠をそこへ動かす（自動の対応のとき）。
        size はスライドの body_size（caption で文を小さく。HTML の .bs-caption と同じ）。"""
        ph = self.take(phs, m, key)
        if not texts:
            if ph is not None:
                _remove(ph)
            return None
        items = _text_items(texts, summary=summary)
        spacing = spacing or (1.3, self.st.pt(size) * 0.5)
        if ph is not None:
            if box is not None:
                _set_box(ph, box)
            self.pa.fill(ph.text_frame, items, bullets="keep", spacing=spacing, anchor=anchor, size=size)
            shape = ph
        else:
            shape = self.pa.textbox(slide, box, items, spacing=spacing, anchor=anchor, size=size)
        _name(shape, *[t["id"] for t in texts])
        return shape

    def part(self, slide, f, b):
        """部品帳の描ける部品（表・評価表）を箱 b に描く。HTML と同じ並び（part_draw.grid）を、文字の箱と罫線で描く。
        行の高さは文字数から見積もる（列の幅に入る字数で行数を数える）。見出しの下は太い罫線、行のあいだは細い罫線、最後の行の下は無し。"""
        import deck_model
        p = _p(f)
        if p["part"] in ("chevron_steps", "roadmap"):
            return self._chevrons(slide, f, b)
        if p["part"] == "gantt":
            return self._gantt(slide, f, b)
        if p["part"] in ("waterfall", "stacked_bar"):
            return self._chart(slide, f, b)
        if p["part"] in ("big_stat_pair", "kpi_dashboard"):
            return self._stats(slide, f, b)
        if p["part"] == "cycle":
            return self._cycle(slide, f, b)
        if p["part"] == "scenario_lines_cagr":
            return self._lines(slide, f, b)
        if p["part"] == "matrix_2x2":
            return self._matrix(slide, f, b)
        if p["part"] == "flow_steps":
            return self._flow(slide, f, b)
        if p["part"] == "list_compare":
            return self._compare(slide, f, b)
        g = part_draw.grid(p["part"], p["data"])
        pt = self.st.pt("body")          # 表の文字は本文の大きさ（HTML の .pt と同じ）。凡例だけキャプション
        lh = int(pt * 1.45 * 12700)
        gap = int(0.12 * IN)
        tot = sum(g["widths"])
        ws = [int((b.w - gap * (len(g["widths"]) - 1)) * w / tot) for w in g["widths"]]
        xs = [b.x + sum(ws[:i]) + gap * i for i in range(len(ws))]
        nlines = lambda t, w: max(1, -(-deck_model.chars(t) // max(int(w / 12700 / pt), 1)))  # noqa: E731
        ball = int(pt * 1.6 * 12700)
        three = p["data"].get("rules") == "three"   # 論文の三線表: 見出しの上と表の下に太い線・見出しの下に細い黒線・行のあいだに薄い罫線
        pad = int(0.06 * IN)
        rpad = int(self.prs.slide_width * part_draw.SYM_ROW_PAD_CQW / 100) if three else pad   # 三線表の行の上下の空き（HTML と同じ）
        head_h = max(nlines(h, ws[i]) for i, h in enumerate(g["head"])) * lh + 2 * pad
        row_h = []
        for row in g["body"]:
            hs = [ball if c.get("ball") is not None else (int(pt * 1.9 * 12700) if c.get("sym") else nlines(c.get("t", ""), ws[i]) * lh)
                  for i, c in enumerate(row) if c.get("span") != 0]
            row_h.append(max(hs + [lh]) + 2 * rpad)
        legend_h = (int(self.st.pt("caption") * 1.45 * 12700) + pad) if g["legend"] else 0
        total = head_h + sum(row_h) + legend_h
        if total > b.h:   # 入りきらないときは全体を縮める（文字は自動調整でも縮む）
            k = b.h / total
            head_h, row_h, legend_h = int(head_h * k), [int(h * k) for h in row_h], int(legend_h * k)
        elif not three:   # 上下のつり合い（HTML と同じ）: 行を ROW_MAX までのばして埋め、余りは上下の真ん中へ（三線表は中身の高さのまま）
            cap = int(self.prs.slide_width * part_draw.ROW_MAX_CQW / 100)
            each = (b.h - head_h - legend_h) // max(len(row_h), 1)
            row_h = [max(h, min(each, cap)) for h in row_h]
        off = max(0, (b.h - head_h - sum(row_h) - legend_h) // 2)
        fid = f["id"]

        def text(box, t, bold=False, name="cell", hl=False, center=False):
            tb = self._plain_box(slide, box, [{"text": t, "bold": bold, "size": "body"}], anchor=MSO_ANCHOR.MIDDLE,
                                 align=PP_ALIGN.CENTER if center else None)
            if hl:
                for r in tb.text_frame.paragraphs[0].runs:
                    r.font.color.rgb = self.st.emphasis
            _name(tb, f"{fid}:{name}")

        def symbol(box, t, name, hl=False):   # 評価の記号: 本文より大きく・どの記号も同じ大きさに見える倍率で中央に（HTML の .pt-sym と同じ）
            tb = self._plain_box(slide, box, [{"text": t, "size": "body"}], anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
            for r in tb.text_frame.paragraphs[0].runs:
                r.font.size = Pt(self.st.pt("body") * part_draw.SYMBOLS.get(t, 1.5))
                if hl:
                    r.font.color.rgb = self.st.emphasis
            _name(tb, f"{fid}:{name}")

        def rule(y, x1, x2, heavy, name, width=None):
            ln = _line(slide, Emu(x1), Emu(y), Emu(x2), Emu(y))
            ln.line.width = Pt(width or (1.5 if heavy else 0.75))
            ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            if not heavy:
                ln.line.color.brightness = 0.8
            _name(ln, f"{fid}:{name}")

        y = b.y + off
        if three:
            rule(y, b.x, b.x + b.w, True, "top-rule", 2.0)
        for i, h in enumerate(g["head"]):
            if h:
                text(Box(xs[i], y + pad, ws[i], head_h - 2 * pad), h, True, f"head-{i}", hl=i in g["hl_cols"], center=i in g["sym_cols"])
        y += head_h
        rule(y, b.x, b.x + b.w, True, "head-rule", 0.75 if three else None)
        tops = []
        for r, row in enumerate(g["body"]):
            tops.append(y)
            y += row_h[r]
        for r, row in enumerate(g["body"]):
            for i, c in enumerate(row):
                span = c.get("span", 1)
                if span == 0:
                    continue
                y0 = tops[r]
                h = sum(row_h[r:r + span])
                if c.get("arrow"):   # 課題→原因→解決の →（真ん中・補助の文字色）
                    tb = self._plain_box(slide, Box(xs[i], y0 + pad, ws[i], h - 2 * pad), [{"text": c["t"], "muted": True}],
                                         anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
                    _name(tb, f"{fid}:arrow-{r}-{i}")
                elif c.get("ball") is not None:
                    self._harvey(slide, Box(xs[i], y0 + (h - ball) // 2, ball, ball), c["ball"], f"{fid}:ball-{r}-{i}")
                elif c.get("sym"):
                    symbol(Box(xs[i], y0 + pad, ws[i], h - 2 * pad), c["sym"], f"cell-{r}-{i}", hl=bool(c.get("hl")))
                elif c.get("t"):
                    text(Box(xs[i], y0 + pad, ws[i], h - 2 * pad), c["t"], bool(c.get("b")), f"cell-{r}-{i}", hl=bool(c.get("hl")))
            if three and r == len(g["body"]) - 1:
                rule(tops[r] + row_h[r], b.x, b.x + b.w, True, "bottom-rule", 2.0)
            if r < len(g["body"]) - 1:   # 行のあいだの細い罫線（三線表でも薄く引く。束ねた軸の列の中は引かない）
                bottom = tops[r] + row_h[r]
                x1 = b.x
                nxt = g["body"][r + 1]
                if nxt and nxt[0].get("span") == 0:
                    x1 = xs[1] - gap // 2
                rule(bottom, x1, b.x + b.w, False, f"rule-{r}")
        if g["legend"]:   # 凡例（使った段階をすべて）: 表の下・右寄せ・キャプションの大きさ
            ly = y + pad
            pt = self.st.pt("caption")
            lh = int(pt * 1.45 * 12700)
            lb = int(pt * 1.2 * 12700)
            items = list(reversed(g["legend"]))
            x = b.x + b.w
            for v, t in items:
                tw = int((deck_model.chars(t) + 1) * pt * 12700)
                x -= tw
                tb = self._plain_box(slide, Box(x, ly, tw, lh), [{"text": t, "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.MIDDLE)
                _name(tb, f"{fid}:legend-{v}")
                x -= lb + int(0.05 * IN)
                self._harvey(slide, Box(x, ly + (lh - lb) // 2, lb, lb), v, f"{fid}:legend-ball-{v}")
                x -= int(0.2 * IN)
        return y + legend_h   # 描いた下端（注をすぐ下に置く）

    def _fill(self, shape, brightness=None):
        """塗りだけ（枠線なし）。brightness で文字色を明るくした色（0.9 = 薄いグレー）。"""
        shape.fill.solid()
        shape.fill.fore_color.theme_color = MSO_THEME_COLOR.TEXT_1
        if brightness:
            shape.fill.fore_color.brightness = brightness
        shape.line.fill.background()
        _strip_theme_style(shape)

    def _chevrons(self, slide, f, b):
        """矢羽（chevron_steps）・ロードマップ（roadmap）。HTML の .cv と同じ並び: 時点 → 矢羽 → 説明・やること。"""
        p, fid = _p(f), f["id"]
        key = "steps" if p["part"] == "chevron_steps" else "phases"
        xs, focus = p["data"][key], p["data"].get("focus")
        n, gap = len(xs), int(0.08 * IN)
        w = (b.w - gap * (n - 1)) // n
        cap = int(self.st.pt("caption") * 1.45 * 12700)
        h = int(0.67 * IN)
        # 上下のつり合い（HTML と同じ）: 時点・矢羽・説明のかたまりの高さを見積もり、上下の真ん中に置く
        import deck_model
        lh = int(self.st.pt("body") * 1.3 * 12700) + int(3 * 12700)
        per = max(int((w - int(0.12 * IN)) / 12700 / self.st.pt("body")), 1)
        body_h = max((sum(-(-deck_model.chars(t) // per) for t in ([x["text"]] if x.get("text") else []) + list(x.get("items") or [])) for x in xs), default=0) * lh
        block = (cap + int(0.05 * IN) if any(x.get("when") for x in xs) else 0) + h + (int(0.12 * IN) + body_h if body_h else 0)
        y = b.y + max(0, (b.h - block) // 2)
        top0 = y
        if any(x.get("when") for x in xs):
            for i, x in enumerate(xs):
                tb = self._plain_box(slide, Box(b.x + i * (w + gap), y, w, cap), [{"text": x.get("when", ""), "muted": True, "size": "caption"}],
                                     anchor=MSO_ANCHOR.BOTTOM, align=PP_ALIGN.CENTER)
                _name(tb, f"{fid}:when-{i}")
            y += cap + int(0.05 * IN)
        for i, x in enumerate(xs):
            shp = slide.shapes.add_shape(MSO_SHAPE.PENTAGON if i == 0 else MSO_SHAPE.CHEVRON, Emu(b.x + i * (w + gap)), Emu(y), Emu(w), Emu(h))
            shp.adjustments[0] = min(0.5, 0.21 * IN / max(h, 1))   # 矢の先の深さ（HTML の 1.6cqw に近い）
            self._fill(shp, None if i == focus else 0.9)
            tf = shp.text_frame
            self.pa.fill(tf, [{"text": x["label"], "bold": True}], bullets=None, anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
            if i == focus:
                for r in tf.paragraphs[0].runs:
                    r.font.color.theme_color = MSO_THEME_COLOR.BACKGROUND_1
            _name(shp, f"{fid}:step-{i}")
        y += h + int(0.12 * IN)
        for i, x in enumerate(xs):
            items = ([{"text": x["text"]}] if x.get("text") else []) + [{"text": t} for t in x.get("items") or []]
            if items:
                tb = self._plain_box(slide, Box(b.x + i * (w + gap) + int(0.06 * IN), y, w - int(0.12 * IN), max(body_h, top0 + block - y)), items,
                                     anchor=MSO_ANCHOR.TOP, spacing=(1.3, 3))
                _name(tb, f"{fid}:text-{i}")

    def _stats(self, slide, f, b):
        """大型数値の対比・KPI 一覧。HTML の .st と同じ: 上に太い罫線・ラベル（太字）・大きな数字（太字）・補足。かたまりは上下の真ん中。"""
        p, fid = _p(f), f["id"]
        xs = p["data"]["items"]
        arrow = p["part"] == "big_stat_pair" and p["data"].get("arrow")
        big = "cover" if p["part"] == "big_stat_pair" else "numeral"
        lh = lambda k, r=1.45: int(self.st.pt(k) * r * 12700)  # noqa: E731
        gap = int(self.prs.slide_width * 3 / 100)
        aw = int(self.st.pt("cover") * 1.6 * 12700) if arrow else 0
        n = len(xs)
        w = (b.w - gap * (n - 1) - (aw + gap if arrow else 0)) // n
        has_note = any(x.get("note") for x in xs)
        pad = int(self.prs.slide_width * 1.2 / 100)
        block = pad + lh("body") + int(0.06 * IN) + lh(big, 1.15) + ((int(0.06 * IN) + lh("caption")) if has_note else 0)
        y0 = b.y + max(0, (b.h - block) // 2)
        x = b.x
        for i, it in enumerate(xs):
            if arrow and i == 1:
                tb = self._plain_box(slide, Box(x, y0 + pad + lh("body"), aw, lh(big, 1.15)), [{"text": "→", "muted": True, "size": "cover"}],
                                     anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
                _name(tb, f"{fid}:arrow")
                x += aw + gap
            rl = _line(slide, Emu(x), Emu(y0), Emu(x + w), Emu(y0))
            rl.line.width = Pt(1.5)
            rl.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            _name(rl, f"{fid}:rule-{i}")
            y = y0 + pad
            tb = self._plain_box(slide, Box(x, y, w, lh("body")), [{"text": it["label"], "bold": True}], anchor=MSO_ANCHOR.TOP)
            _name(tb, f"{fid}:label-{i}")
            y += lh("body") + int(0.06 * IN)
            tb = self._plain_box(slide, Box(x, y, w, lh(big, 1.15)), [{"text": it["value"], "bold": True, "size": big}], anchor=MSO_ANCHOR.TOP)
            _name(tb, f"{fid}:value-{i}")
            y += lh(big, 1.15) + int(0.06 * IN)
            if it.get("note"):
                tb = self._plain_box(slide, Box(x, y, w, lh("caption")), [{"text": it["note"], "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.TOP)
                _name(tb, f"{fid}:note-{i}")
            x += w + gap

    def _chart(self, slide, f, b):
        """ブリッジ・積み上げ棒。位置は part_draw.chart（0〜1）で HTML と同じ。棒は塗りだけ（濃淡 2〜3 段）・値は棒の先・単位は左上・凡例は右上。"""
        p, fid = _p(f), f["id"]
        g = part_draw.chart(p["part"], p["data"])
        X = lambda v: int(b.x + b.w * v)  # noqa: E731
        Y = lambda v: int(b.y + b.h * v)  # noqa: E731
        cap = int(self.st.pt("caption") * 1.45 * 12700)
        for k, bar in enumerate(g["bars"]):
            r = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(X(bar["x"])), Emu(Y(bar["y"])), Emu(max(int(b.w * bar["w"]), 1)), Emu(max(int(b.h * bar["h"]), 1)))
            self._fill(r, part_draw.SHADES[bar["shade"]])
            _name(r, f"{fid}:bar-{k}")
        base = _line(slide, Emu(b.x), Emu(Y(g["base"])), Emu(b.x + b.w), Emu(Y(g["base"])))
        base.line.width = Pt(1)
        base.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
        _name(base, f"{fid}:base")
        for k, ln in enumerate(g["lines"]):
            c = _line(slide, Emu(X(ln["x1"])), Emu(Y(ln["y1"])), Emu(X(ln["x2"])), Emu(Y(ln["y1"])))
            c.line.width = Pt(0.75)
            c.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            c.line.color.brightness = 0.5
            _name(c, f"{fid}:link-{k}")
        for k, t in enumerate(g["texts"]):
            size = "body" if t["at"] == "above" else "caption"
            h = int(self.st.pt(size) * 1.45 * 12700)
            y = {"above": Y(t["y"]) - h - int(0.03 * IN), "below": Y(t["y"]) + int(0.05 * IN), "inside": Y(t["y"]) - h // 2}[t["at"]]
            tb = self._plain_box(slide, Box(X(t["x"]), y, int(b.w * t["w"]), h), [{"text": t["t"], "bold": bool(t.get("bold")), "size": size}],
                                 anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
            if t.get("dark"):
                for r in tb.text_frame.paragraphs[0].runs:
                    r.font.color.theme_color = MSO_THEME_COLOR.BACKGROUND_1
            _name(tb, f"{fid}:text-{k}")
        if g["unit"]:
            tb = self._plain_box(slide, Box(b.x, b.y, b.w // 3, cap), [{"text": g["unit"], "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.TOP)
            _name(tb, f"{fid}:unit")
        x = b.x + b.w
        sw = int(self.st.pt("caption") * 0.9 * 12700)
        for k, (shade, label) in enumerate(reversed(g["legend"])):
            import deck_model
            tw = int((deck_model.chars(label) + 1) * self.st.pt("caption") * 12700)
            x -= tw
            tb = self._plain_box(slide, Box(x, b.y, tw, cap), [{"text": label, "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.MIDDLE)
            _name(tb, f"{fid}:legend-{k}")
            x -= sw + int(0.05 * IN)
            chip = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(x), Emu(b.y + (cap - sw) // 2), Emu(sw), Emu(sw))
            self._fill(chip, part_draw.SHADES[shade])
            _name(chip, f"{fid}:legend-chip-{k}")
            x -= int(0.18 * IN)

    def _matrix(self, slide, f, b):
        """2×2 マトリクス。位置は part_draw.matrix（0〜1）で HTML と同じ: 左と下に軸（太い線）・真ん中に細い十字・象限の名前は外側の角・施策は点と名前。"""
        p, fid = _p(f), f["id"]
        g = part_draw.matrix(p["data"])
        X = lambda v: int(b.x + b.w * v)  # noqa: E731
        Y = lambda v: int(b.y + b.h * v)  # noqa: E731
        ax, ay, aw, ah = g["area"]
        for k, (x1, y1, x2, y2, heavy) in enumerate([(ax, ay, ax, ay + ah, True), (ax, ay + ah, ax + aw, ay + ah, True),
                                                     (ax + aw / 2, ay, ax + aw / 2, ay + ah, False), (ax, ay + ah / 2, ax + aw, ay + ah / 2, False)]):
            ln = _line(slide, Emu(X(x1)), Emu(Y(y1)), Emu(X(x2)), Emu(Y(y2)))
            ln.line.width = Pt(1.5 if heavy else 0.75)
            ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            if not heavy:
                ln.line.color.brightness = 0.8
            _name(ln, f"{fid}:{'axis' if heavy else 'mid'}-{k}")
        for k, t in enumerate(g["texts"]):
            size = "caption" if t.get("small") else "body"
            h = int(self.st.pt(size) * 1.45 * 12700)
            w = int(b.w * 0.42)
            x = {"l": X(t["x"]), "r": X(t["x"]) - w, "c": X(t["x"]) - w // 2}[t["align"]]
            y = {"top": Y(t["y"]), "bottom": Y(t["y"]) - h, "mid": Y(t["y"]) - h // 2, "below": Y(t["y"]) + int(0.05 * IN)}[t["v"]]
            tb = self._plain_box(slide, Box(x, y, w, h), [{"text": t["t"], "bold": bool(t.get("bold")), "muted": bool(t.get("muted")), "size": size}],
                                 anchor=MSO_ANCHOR.MIDDLE, align={"l": PP_ALIGN.LEFT, "r": PP_ALIGN.RIGHT, "c": PP_ALIGN.CENTER}[t["align"]])
            _name(tb, f"{fid}:{'quad' if t.get('quad') else 'text'}-{k}")
        h = int(self.st.pt("body") * 1.45 * 12700)
        for k, it in enumerate(g["items"]):
            d = int(self.prs.slide_width * (1.3 if it["focus"] else 1.0) / 100)
            dot = slide.shapes.add_shape(MSO_SHAPE.OVAL, Emu(X(it["x"]) - d // 2), Emu(Y(it["y"]) - d // 2), Emu(d), Emu(d))
            self._fill(dot, None if it["focus"] else 0.55)
            _name(dot, f"{fid}:dot-{k}")
            lx = X(it["x"]) + int(self.prs.slide_width * 1.0 / 100)
            tb = self._plain_box(slide, Box(lx, Y(it["y"]) - h // 2, max(b.x + b.w - lx, int(b.w * 0.2)), h), [{"text": it["label"], "bold": it["focus"]}],
                                 anchor=MSO_ANCHOR.MIDDLE)
            _name(tb, f"{fid}:item-{k}")

    def _gray_line(self, slide, x1, y1, x2, y2, name, width=1.5, ink=False):
        """細い線。既定は灰色（#9a9a9a・HTML と同じ）、ink=True は文字色。"""
        ln = _line(slide, Emu(x1), Emu(y1), Emu(x2), Emu(y2))
        ln.line.width = Pt(width)
        if ink:
            ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
        else:
            ln.line.color.rgb = RGBColor(0x9A, 0x9A, 0x9A)
        _name(ln, name)
        return ln

    def _flow(self, slide, f, b):
        """縦の流れ（flow_steps）。HTML の .fl と同じ: 塗りなしの細い枠の行（名前は太字・補足は灰色）を縦に並べ、行のあいだに ↓。
        hl の行は枠と名前がアクセント色（2pt）。行の高さは均等（上限あり）で、かたまりは上下の真ん中。"""
        import deck_model
        p, fid = _p(f), f["id"]
        xs = p["data"]["steps"]
        n = len(xs)
        sw = self.prs.slide_width
        pad = int(sw * 1.9 / 100)
        arrow_h = int(sw * part_draw.FLOW_ARROW_CQW / 100)
        row_h = min((b.h - arrow_h * (n - 1)) // n, int(sw * part_draw.FLOW_ROW_MAX_CQW / 100))
        inner = b.w - 2 * pad
        # 名前の列は一番長い名前が 1 行に入る幅（補足の列の位置を全部の行でそろえる。HTML の --lw と同じ）
        lw = min(max(int(part_draw.flow_label_chars(p["data"]) * self.st.pt("part") * 12700), int(inner * part_draw.FLOW_LABEL)),
                 int(inner * part_draw.FLOW_LABEL_MAX))
        nw = inner - lw - pad
        y0 = b.y + max(0, (b.h - (n * row_h + (n - 1) * arrow_h)) // 2)

        def need(size):   # この大きさで、どの行も行の高さに入るか
            pt = self.st.pt(size)
            lh = pt * 1.4 * 12700
            for x in xs:
                k = max(-(-deck_model.chars(x["label"]) // max(int(lw / 12700 / pt), 1)),
                        -(-deck_model.chars(x.get("note", "")) // max(int(nw / 12700 / pt), 1)), 1)
                if k * lh > row_h - int(0.1 * IN):
                    return False
            return True
        size = "body" if need("part") else "caption"
        lsize = "part" if size == "body" else size   # 名前は本文の 1.15 倍（HTML の .fl-l と同じ）
        for i, x in enumerate(xs):
            y = y0 + i * (row_h + arrow_h)
            if i:
                tb = self._plain_box(slide, Box(b.x, y - arrow_h, b.w, arrow_h), [{"text": "↓", "size": "caption"}],
                                     anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
                tb.text_frame.paragraphs[0].runs[0].font.color.rgb = RGBColor(0x9A, 0x9A, 0x9A)
                _name(tb, f"{fid}:arrow-{i}")
            hl = bool(x.get("hl"))
            box = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(b.x), Emu(y), Emu(b.w), Emu(row_h))
            box.fill.background()
            if hl:
                box.line.color.rgb = self.st.emphasis
                box.line.width = Pt(2)
            else:
                box.line.color.rgb = RGBColor(0x9A, 0x9A, 0x9A)
                box.line.width = Pt(1.5)
            _strip_theme_style(box)
            _name(box, f"{fid}:row-{i}")
            tb = self._plain_box(slide, Box(b.x + pad, y, lw, row_h), [{"text": x["label"], "bold": True, "size": lsize}], anchor=MSO_ANCHOR.MIDDLE)
            if hl:
                for r in tb.text_frame.paragraphs[0].runs:
                    r.font.color.rgb = self.st.emphasis
            _name(tb, f"{fid}:label-{i}")
            if x.get("note"):
                tb = self._plain_box(slide, Box(b.x + pad + lw + pad, y, nw, row_h), [{"text": x["note"], "muted": True, "size": size}],
                                     anchor=MSO_ANCHOR.MIDDLE)
                _name(tb, f"{fid}:note-{i}")
        return y0 + n * row_h + (n - 1) * arrow_h   # 描いた下端（注をすぐ下に置く）

    def _compare(self, slide, f, b):
        """2 列の対比（list_compare）。HTML の .lc と同じ: 見出し（太字）＋下に細い文字色の罫線・列のあいだに細い灰色の縦線・
        項目は点なしで高さいっぱいに均等に。add_from 以降の項目はアクセント色の太字で「＋ 」付き。"""
        import deck_model
        p, fid = _p(f), f["id"]
        ws, cols = part_draw.compare_cols(p["data"])
        sw = self.prs.slide_width
        pad = int(sw * part_draw.COMPARE_PAD_CQW / 100)
        mid = b.x + int(b.w * ws[0])
        spans = [(b.x, mid - pad), (mid + pad, b.x + b.w)]
        lh = lambda pt: int(pt * 1.4 * 12700)  # noqa: E731
        sep = int(0.05 * IN)

        def lines_of(c, w, pt):
            per = max(int(w / 12700 / pt), 1)
            return [max(1, -(-deck_model.chars(it["t"]) // per)) for it in c["items"]]
        size = "part"
        for k, c in enumerate(cols):   # どの列も入るか。入らなければ全体を caption に
            x1, x2 = spans[k]
            pt = self.st.pt("part")
            if sum(lines_of(c, x2 - x1, pt)) * lh(pt) + lh(pt) + sep > b.h:
                size = "caption"
        pt = self.st.pt(size)
        head_h = lh(self.st.pt(size)) + sep
        gap = int(sw * 1.7 / 100)   # 項目のあいだ・罫線の下（HTML の .lc ul と同じ。高さいっぱいに広げず固まりで上下の真ん中）
        tall = max(sum(n * lh(pt) for n in lines_of(c, spans[k][1] - spans[k][0], pt)) + gap * len(c["items"]) for k, c in enumerate(cols))
        top = b.y + max(0, (b.h - head_h - tall) // 2)
        self._gray_line(slide, mid, top, mid, top + head_h + tall, f"{fid}:divider")
        for k, c in enumerate(cols):
            x1, x2 = spans[k]
            tb = self._plain_box(slide, Box(x1, top, x2 - x1, head_h), [{"text": c["head"], "bold": True, "size": size}], anchor=MSO_ANCHOR.TOP)
            _name(tb, f"{fid}:head-{k}")
            self._gray_line(slide, x1, top + head_h, x2, top + head_h, f"{fid}:head-rule-{k}", width=1, ink=True)
            ks = lines_of(c, x2 - x1, pt)
            hs = [n * lh(pt) for n in ks]
            y = top + head_h + gap
            for i, it in enumerate(c["items"]):
                tb = self._plain_box(slide, Box(x1, y, x2 - x1, hs[i]), [{"text": it["t"], "bold": it["add"], "size": size}], anchor=MSO_ANCHOR.MIDDLE)
                if it["add"]:
                    for r in tb.text_frame.paragraphs[0].runs:
                        r.font.color.rgb = self.st.emphasis
                _name(tb, f"{fid}:item-{k}-{i}")
                y += hs[i] + gap

    def _cycle(self, slide, f, b):
        """循環。HTML の .cy と同じ: 段（角丸の塗り・focus は文字色）を → でつなぎ、最後の段から最初の段へ下を回る戻りの線（▲）。言葉は線の下。"""
        import deck_model
        p, fid = _p(f), f["id"]
        d = p["data"]
        xs, focus = d["steps"], d.get("focus")
        n = len(xs)
        aw = int(self.prs.slide_width * part_draw.CYCLE_ARROW_CQW / 100)
        w = (b.w - aw * (n - 1)) // n
        pad = int(self.prs.slide_width * 1.0 / 100)
        lh = int(self.st.pt("body") * 1.35 * 12700)
        cap = int(self.st.pt("caption") * 1.45 * 12700)
        per = max(int((w - 2 * pad) / 12700 / self.st.pt("body")), 1)
        lines_n = max(1 + (-(-deck_model.chars(x["text"]) // per) if x.get("text") else 0) for x in xs)
        bh = max(lines_n * lh + int(self.prs.slide_width * 2.4 / 100), int(self.prs.slide_width * 6.5 / 100))   # HTML の min-height と同じ
        gap = int(self.prs.slide_width * 0.9 / 100)
        back_h = int(self.prs.slide_width * 2.6 / 100)
        block = bh + gap + back_h + (int(0.05 * IN) + cap if d.get("back") else 0)
        y = b.y + max(0, (b.h - block) // 2)
        cx = []
        for i, x in enumerate(xs):
            bx = b.x + i * (w + aw)
            cx.append(bx + w // 2)
            if i:
                tb = self._plain_box(slide, Box(bx - aw, y, aw, bh), [{"text": "→", "muted": True}], anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
                _name(tb, f"{fid}:arrow-{i}")
            shp = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Emu(bx), Emu(y), Emu(w), Emu(bh))
            shp.adjustments[0] = min(0.5, int(self.prs.slide_width * 0.6 / 100) / max(min(w, bh), 1))
            self._fill(shp, None if i == focus else 0.9)
            tf = shp.text_frame
            tf.margin_left = tf.margin_right = Emu(pad)
            self.pa.fill(tf, [{"text": x["label"], "bold": True}] + ([{"text": x["text"]}] if x.get("text") else []),
                         bullets=None, anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
            if i == focus:
                for para in tf.paragraphs:
                    for r in para.runs:
                        r.font.color.theme_color = MSO_THEME_COLOR.BACKGROUND_1
            _name(shp, f"{fid}:step-{i}")
        top, bottom = y + bh + gap, y + bh + gap + back_h
        to = d.get("back_to") or 0   # 戻りの矢印の行き先（既定 最初の段）
        for k, (x1, y1, x2, y2) in enumerate([(cx[-1], y + bh, cx[-1], bottom), (cx[-1], bottom, cx[to], bottom), (cx[to], bottom, cx[to], top)]):
            ln = _line(slide, Emu(x1), Emu(y1), Emu(x2), Emu(y2))
            ln.line.width = Pt(1.5)
            ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            ln.line.color.brightness = 0.45
            _name(ln, f"{fid}:back-{k}")
        tw, th = int(self.prs.slide_width * 1.1 / 100), int(self.prs.slide_width * 0.8 / 100)
        tri = slide.shapes.add_shape(MSO_SHAPE.ISOSCELES_TRIANGLE, Emu(cx[to] - tw // 2), Emu(top - th), Emu(tw), Emu(th))
        self._fill(tri, 0.45)
        _name(tri, f"{fid}:back-head")
        if d.get("back"):
            tb = self._plain_box(slide, Box(cx[to], bottom + int(0.05 * IN), cx[-1] - cx[to], cap), [{"text": d["back"], "muted": True, "size": "caption"}],
                                 anchor=MSO_ANCHOR.TOP, align=PP_ALIGN.CENTER)
            _name(tb, f"{fid}:back-label")

    def _lines(self, slide, f, b):
        """折れ線。位置は part_draw.lines（0〜1）で HTML と同じ。線は区間ごとの直線（focus は太い文字色・ほかは細い灰）・線の先に点と名前・値・札。"""
        p, fid = _p(f), f["id"]
        g = part_draw.lines(p["data"])
        X = lambda v: int(b.x + b.w * v)  # noqa: E731
        Y = lambda v: int(b.y + b.h * v)  # noqa: E731
        cap = int(self.st.pt("caption") * 1.45 * 12700)
        body = int(self.st.pt("body") * 1.45 * 12700)
        base = _line(slide, Emu(b.x), Emu(Y(g["base"])), Emu(X(part_draw.LINE_RIGHT)), Emu(Y(g["base"])))
        base.line.width = Pt(1)
        base.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
        _name(base, f"{fid}:base")
        if g["ref"]:
            ry = Y(g["ref"]["y"])
            ln = _line(slide, Emu(b.x), Emu(ry), Emu(X(part_draw.LINE_RIGHT)), Emu(ry))
            ln.line.width = Pt(1)
            ln.line.dash_style = MSO_LINE.DASH
            ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            ln.line.color.brightness = 0.5
            _name(ln, f"{fid}:ref")
            tb = self._plain_box(slide, Box(b.x, ry - cap - int(0.02 * IN), b.w // 2, cap), [{"text": g["ref"]["label"], "muted": True, "size": "caption"}],
                                 anchor=MSO_ANCHOR.BOTTOM)
            _name(tb, f"{fid}:ref-label")
        dot = int(self.prs.slide_width * 0.8 / 100)
        for k, s in enumerate(g["series"]):
            br = part_draw.LINE_SHADES[s["focus"]]
            for j, ((x1, y1), (x2, y2)) in enumerate(zip(s["pts"], s["pts"][1:])):
                ln = _line(slide, Emu(X(x1)), Emu(Y(y1)), Emu(X(x2)), Emu(Y(y2)))
                ln.line.width = Pt(2.5 if s["focus"] else 1.5)
                ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
                if br:
                    ln.line.color.brightness = br
                _name(ln, f"{fid}:line-{k}-{j}")
            x, y = s["pts"][-1]
            d = slide.shapes.add_shape(MSO_SHAPE.OVAL, Emu(X(x) - dot // 2), Emu(Y(y) - dot // 2), Emu(dot), Emu(dot))
            self._fill(d, br)
            _name(d, f"{fid}:dot-{k}")
            items = [{"text": " ".join(t for t in (s["value"], s["label"], f"［{s['chip']}］" if s["chip"] else "") if t),
                      "bold": s["focus"], "muted": not s["focus"]}]
            lx = X(part_draw.LINE_RIGHT + 0.03)
            tb = self._plain_box(slide, Box(lx, Y(s["ly"]) - body, b.x + b.w - lx, 2 * body), items, anchor=MSO_ANCHOR.MIDDLE)
            _name(tb, f"{fid}:end-{k}")
        for k, t in enumerate(g["ticks"]):
            tb = self._plain_box(slide, Box(X(t["x"] - 0.08), Y(g["base"]) + int(0.05 * IN), int(b.w * 0.16), cap), [{"text": t["t"], "size": "caption"}],
                                 anchor=MSO_ANCHOR.TOP, align=PP_ALIGN.CENTER)
            _name(tb, f"{fid}:tick-{k}")
        if g["x_unit"]:
            tb = self._plain_box(slide, Box(b.x, Y(g["base"]) + int(0.05 * IN), X(part_draw.LINE_RIGHT) - b.x, cap),
                                 [{"text": g["x_unit"], "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.TOP, align=PP_ALIGN.RIGHT)
            _name(tb, f"{fid}:x-unit")
        if g["unit"]:
            tb = self._plain_box(slide, Box(b.x, b.y, b.w // 3, cap), [{"text": g["unit"], "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.TOP)
            _name(tb, f"{fid}:unit")

    def _gantt(self, slide, f, b):
        """ガント。左に活動・右に時間軸（期間の見出し・細い縦線・棒・▲ マイルストーン）。HTML の .gt と同じ並び。"""
        p, fid = _p(f), f["id"]
        d = p["data"]
        ps, rows, n = d["periods"], d["rows"], len(d["periods"])
        lw = int(b.w * 0.22)
        tx, tw = b.x + lw, b.w - lw
        cw = tw / n
        cap = int(self.st.pt("caption") * 1.45 * 12700)
        # 上下のつり合い（HTML と同じ）: 行を GANTT_ROW_MAX までのばして埋め、余りは上下の真ん中へ。棒の太さは一定
        ms = d.get("milestones") or []
        head = cap + int(0.06 * IN) + (cap if ms else 0)
        rmin = int(self.prs.slide_width * 2.2 / 100)
        rmax = int(self.prs.slide_width * part_draw.GANTT_ROW_MAX_CQW / 100)
        rh = max(rmin, min(rmax, (b.h - head) // max(len(rows), 1)))
        y = b.y + max(0, (b.h - head - rh * len(rows)) // 2)
        bar_h = int(self.prs.slide_width * 1.5 / 100)
        for i, t in enumerate(ps):
            tb = self._plain_box(slide, Box(int(tx + i * cw), y, int(cw), cap), [{"text": t, "bold": True, "size": "caption"}],
                                 anchor=MSO_ANCHOR.BOTTOM, align=PP_ALIGN.CENTER)
            _name(tb, f"{fid}:period-{i}")
        y += cap
        hr = _line(slide, Emu(tx), Emu(y), Emu(b.x + b.w), Emu(y))
        hr.line.width = Pt(1.5)
        hr.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
        _name(hr, f"{fid}:head-rule")
        y += int(0.06 * IN)
        if ms:
            for k, m in enumerate(ms):
                tb = self._plain_box(slide, Box(int(tx + m["at"] * cw - 0.06 * IN), y, int(tw), cap), [{"text": "▲ " + m.get("label", ""), "size": "caption"}],
                                     anchor=MSO_ANCHOR.MIDDLE)
                _name(tb, f"{fid}:milestone-{k}")
            y += cap
        top = y
        bottom = top + len(rows) * rh
        # 期間の区切り（細い縦線）は棒より先に描く（棒が上に来る）
        for i in range(1, n):   # 期間の区切り（細い縦線）
            x = int(tx + i * cw)
            ln = _line(slide, Emu(x), Emu(top - int(0.04 * IN)), Emu(x), Emu(bottom))
            ln.line.width = Pt(0.75)
            ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            ln.line.color.brightness = 0.8
            _name(ln, f"{fid}:grid-{i}")
        for r, row in enumerate(rows):
            ry = top + r * rh
            tb = self._plain_box(slide, Box(b.x, ry, lw - int(0.1 * IN), rh), [{"text": row.get("label", ""), "bold": True}], anchor=MSO_ANCHOR.MIDDLE)
            _name(tb, f"{fid}:label-{r}")
            bar = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(int(tx + row["start"] * cw)), Emu(int(ry + (rh - bar_h) / 2)),
                                         Emu(int((row["end"] - row["start"] + 1) * cw)), Emu(bar_h))
            self._fill(bar, None if row.get("focus") else 0.55)
            _name(bar, f"{fid}:bar-{r}")

    def _harvey(self, slide, b, v, name):
        """ハーベイボール（0〜4）。白い円＋文字色の扇形（上から時計回り）。4 は塗りつぶし。"""
        ring = slide.shapes.add_shape(MSO_SHAPE.OVAL, Emu(b.x), Emu(b.y), Emu(b.w), Emu(b.h))
        ring.fill.solid()
        ring.fill.fore_color.theme_color = MSO_THEME_COLOR.TEXT_1 if v >= 4 else MSO_THEME_COLOR.BACKGROUND_1
        ring.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
        ring.line.width = Pt(1.25)
        _strip_theme_style(ring)
        _name(ring, name)
        if 0 < v < 4:
            pie = slide.shapes.add_shape(MSO_SHAPE.PIE, Emu(b.x), Emu(b.y), Emu(b.w), Emu(b.h))
            # 角度は 60000 分の 1 度（python-pptx の値は 100000 で割られる）。上（270°）から時計回りに v/4 周
            start = 270.0
            end = (start + 360.0 * v / 4) % 360.0
            pie.adjustments[0] = start * 60000 / 100000
            pie.adjustments[1] = end * 60000 / 100000
            pie.fill.solid()
            pie.fill.fore_color.theme_color = MSO_THEME_COLOR.TEXT_1
            pie.line.fill.background()
            _strip_theme_style(pie)
            _name(pie, name + ":fill")

    def extra(self, f, key):
        """図の追加の画像（below / inset / reveal-N）の場所。無ければ None。"""
        import deck_model
        if not self.deck_dir:
            return None
        rel = dict(deck_model.extra_images(f)).get(key)
        q = Path(self.deck_dir) / rel if rel else None
        return q if q is not None and q.is_file() else None

    def picture(self, slide, path, b, name):
        size = PptxImage.from_file(str(path)).size
        fit = _fit(size[0], size[1], b)
        pic = slide.shapes.add_picture(str(path), Emu(fit.x), Emu(fit.y), Emu(fit.w), Emu(fit.h))
        _name(pic, name)
        return pic, fit

    def figure(self, slide, f, b, marks=(), ph=None, caption=True):
        """図の題（グラフ・表は既定で図の名前。HTML の .fig-h と同じ）を図のすぐ上に下線つきで描き、残りを図に使う。
        題の高さを先に箱の上から取り、図を描いた後で、描いた図形のいちばん上のすぐ上へ題を置く（真ん中に寄せた表・画像にも付く）。"""
        import deck_model
        hd = deck_model.heading_of(f) if caption else ""
        if not hd:
            return self._figure(slide, f, b, marks, ph, caption)
        pt = self.st.pt("body")
        hh = int(pt * 1.4 * 12700) + int(0.12 * IN)
        self._figure(slide, f, Box(b.x, b.y + hh, b.w, b.h - hh), marks, ph, caption)
        fid = PREFIX + f["id"]   # この図が描いた図形（名前が図の id か「図の id:…」）。注は図の下なので数えない
        new = [sh for sh in slide.shapes if sh.name == fid or (sh.name or "").startswith(fid + ":")]
        body = [sh for sh in new if sh.top is not None and not sh.name.endswith(":caption")]
        top = min(sh.top for sh in body) if body else b.y + hh
        y = max(b.y, top - hh)
        # 題は描いた図の幅の真ん中に（人の指摘 12/18。HTML の .fig-h も真ん中）
        x0 = min((sh.left for sh in body), default=b.x)
        x1 = max((sh.left + sh.width for sh in body), default=b.x + b.w)
        x0, x1 = max(x0, b.x), min(x1, b.x + b.w)
        cx = (x0 + x1) // 2
        tw = min(b.w, int(deck_model.chars(hd) * pt * 12700 * 1.05) + int(0.1 * IN))
        tb = self._plain_box(slide, Box(b.x, y, b.w, hh - int(0.06 * IN)), [{"text": hd, "bold": True, "size": "body"}],
                             anchor=MSO_ANCHOR.BOTTOM, align=PP_ALIGN.CENTER)
        tb.left, tb.width = Emu(max(b.x, cx - tw // 2 - int(0.3 * IN))), Emu(min(b.w, tw + int(0.6 * IN)))
        _name(tb, f"{f['id']}:heading")
        lx = max(b.x, cx - tw // 2)
        ln = _line(slide, Emu(lx), Emu(y + hh - int(0.05 * IN)), Emu(min(b.x + b.w, lx + tw)), Emu(y + hh - int(0.05 * IN)))
        ln.line.width = Pt(0.5)
        ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
        _name(ln, f"{f['id']}:heading-rule")

    def _figure(self, slide, f, b, marks=(), ph=None, caption=True):
        """図 1 つを箱 b に描く（下にキャプション。キャプションも b の高さの中）。caption=False は列の頭の図（HTML と同じく出さない）。
        正式な指定（HTML と同じ）: 注釈の差し替え・削除（caption）・図の下の画像（below_image）・重ねる小さな図（inset）・クリックで重ねる画像（reveal）。"""
        import deck_model
        p = _p(f)
        cap_text = deck_model.caption_of(f)
        caption = caption and bool(cap_text)
        cap_h = int(self.st.pt("caption") * 1.5 * 12700) + PAD if caption else 0
        below = self.extra(f, "below")
        bh = int((b.h - cap_h) * 0.38) if below is not None else 0
        if below is not None:   # 図の下の画像は図の箱の下 4 割弱（HTML の .fig-below と同じ順: 図 → 下の画像 → 注釈）
            self.picture(slide, below, Box(b.x, b.y + b.h - cap_h - bh, b.w, bh), f"{f['id']}:below")
        fb, cb = Box(b.x, b.y, b.w, b.h - cap_h - bh), Box(b.x, b.y + b.h - cap_h, b.w, cap_h)
        self._overlays(slide, f, fb)
        img = figure_image(f, self.deck_dir)
        if img is None and part_draw.can_draw(p) and not part_draw.problems(p["part"], p["data"]):
            if ph is not None:
                _remove(ph)
            bottom = self.part(slide, f, fb)
            self._overlays(slide, f, fb, draw=True)
            if isinstance(bottom, int) and p["part"] in ("flow_steps",) + (("axis_table", "comparison_table", "harvey_ball_table", "issue_cause_solution")
                                                                             if p["data"].get("rules") == "three" else ()):
                cb = Box(b.x, min(bottom + PAD, b.y + b.h - cap_h), b.w, cap_h)   # 表・流れ図は中身の高さなので、注はすぐ下（HTML と同じ）
            if caption:
                cap = self.pa.textbox(slide, cb, [{"text": cap_text, "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.TOP)
                _name(cap, f"{f['id']}:caption")
            return
        if img is None and (p.get("image") or p.get("diagram")):
            self.missing.append(f["id"])
        if img is not None:
            size = PptxImage.from_file(str(img)).size
            fit = _fit(size[0], size[1], fb)
            if ph is not None:
                pic = PicturePlaceholder(ph.element, ph._parent).insert_picture(str(img))
                pic.crop_left = pic.crop_right = pic.crop_top = pic.crop_bottom = 0
                _set_box(pic, fit)
            else:
                pic = slide.shapes.add_picture(str(img), Emu(fit.x), Emu(fit.y), Emu(fit.w), Emu(fit.h))
            _name(pic, f["id"])
            self._overlays(slide, f, fb, draw=True)   # HTML と同じく図の箱（画像の外枠）に重ねる
            if below is None:
                cb = Box(b.x, fit.y + fit.h, b.w, cap_h)  # キャプションは画像のすぐ下（箱の高さの中）
        else:
            if ph is not None:
                _remove(ph)
            # 画像の無い図の枠: 図の箱の高さいっぱい（キャプションの上まで）。種類の名前は上・❶❷❸ は横に等間隔で中段
            box = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Emu(fb.x), Emu(fb.y), Emu(fb.w), Emu(fb.h))
            # 破線の枠の中央に「何を入れるか」（HTML の .fig.ph と同じ）
            import render_html
            box.fill.background()
            box.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            box.line.color.brightness = 0.45
            box.line.width = Pt(1)
            box.line.dash_style = MSO_LINE.DASH
            box.shadow.inherit = False
            _strip_theme_style(box)
            tf = box.text_frame
            has_marks = any(1 <= m <= len(MARKS) for m in marks)   # ❶❷❸ を中段に描くときは文字を上へ
            label = parts.place_label(p, render_html.PLACE.get(p.get("figure_type"), "図を入れる"))
            self.pa.fill(tf, [{"text": label, "muted": True}], bullets=None,
                         anchor=MSO_ANCHOR.TOP if has_marks else MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
            _name(box, f["id"])
            mk = [MARKS[m - 1] for m in sorted(set(marks)) if 1 <= m <= len(MARKS)]
            if mk:
                mh = int(self.st.pt("body") * 1.5 * 12700) + PAD
                cw = fb.w // len(mk)
                for i, g in enumerate(mk):
                    t = self.pa.textbox(slide, Box(fb.x + i * cw, fb.y + (fb.h - mh) // 2, cw, mh),
                                        [{"text": g, "bold": True, "ink": True}], anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
                    _name(t, f"{f['id']}:marks")
            self._overlays(slide, f, fb, draw=True)
        if caption:
            cap = self.pa.textbox(slide, cb, [{"text": cap_text, "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.TOP)
            _name(cap, f"{f['id']}:caption")

    def _overlays(self, slide, f, b, draw=False):
        """図の上に重ねる画像（draw=True のときだけ描く。図の後に描いて上に重ねる）。
        inset: 角に小さな図（大きさは図の幅の size 倍・既定 0.3・既定の角は右下）／ reveal: 図と同じ箱に重ね、クリックで順に出す。"""
        if not draw:
            return
        import deck_model
        p = _p(f)
        for i, _ in enumerate(p.get("reveal") or []):
            q = self.extra(f, f"reveal-{i}")
            if q is not None:
                pic, _ = self.picture(slide, q, b, f"{f['id']}:reveal-{i}")
                self.reveals.append(pic.shape_id)
        ins = p.get("inset") if isinstance(p.get("inset"), dict) else {}
        q = self.extra(f, "inset")
        if q is not None:
            sz = float(ins.get("size", 0.3))
            corner = ins.get("corner", "br") if ins.get("corner", "br") in deck_model.INSET_CORNERS else "br"
            w, h = int(b.w * sz), int(b.h * 0.6)
            m = int(b.w * 0.02)
            iw, ih = PptxImage.from_file(str(q)).size
            fit = _fit(iw, ih, Box(0, 0, w, h))
            x = b.x + b.w - fit.w - m if corner[1] == "r" else b.x + m
            y = b.y + b.h - fit.h - m if corner[0] == "b" else b.y + m
            pic = slide.shapes.add_picture(str(q), Emu(x), Emu(y), Emu(fit.w), Emu(fit.h))
            pic.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            pic.line.color.brightness = 0.8
            pic.line.width = Pt(0.75)
            _name(pic, f"{f['id']}:inset")

    def figures(self, slide, figs, b, marks=(), ph=None, grid=None):
        """図を箱 b に縦に並べる。先頭の図だけが ❶❷❸ を持つ（HTML と同じ）。
        grid（スライドの figure_grid）があれば n 列の格子に並べ、同じ行の隣どうしを → でつなぐ（HTML の .fgrid と同じ）。"""
        import deck_model
        if not figs:
            if ph is not None:
                _remove(ph)
            return
        if isinstance(grid, int) and grid > 0:
            if ph is not None:
                _remove(ph)
            rows = -(-len(figs) // grid)
            gx, gy = int(0.4 * IN), int(0.2 * IN)
            w, h = (b.w - gx * (grid - 1)) // grid, (b.h - gy * (rows - 1)) // rows
            for i, f in enumerate(figs):
                r, c = divmod(i, grid)
                x, y = b.x + c * (w + gx), b.y + r * (h + gy)
                self.figure(slide, f, Box(x, y, w, h))
                if c:
                    a = self.pa.textbox(slide, Box(x - gx, y, gx, int(h * 0.85)), [{"text": "→", "ink": True}],
                                        anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
                    _no_inset(a.text_frame)
                    _name(a, f"{f['id']}:arrow")
            return
        if deck_model.figure_flow(figs, self.deck_dir) == "row":   # 並べ方は HTML と同じ関数で決める（縦長の図は左右）
            gap = int(0.4 * IN)
            w = (b.w - gap * (len(figs) - 1)) // len(figs)
            for i, f in enumerate(figs):
                self.figure(slide, f, Box(b.x + i * (w + gap), b.y, w, b.h), marks if i == 0 else (), ph if i == 0 else None)
            return
        gap = int(0.15 * IN)
        h = (b.h - gap * (len(figs) - 1)) // len(figs)
        for i, f in enumerate(figs):
            self.figure(slide, f, Box(b.x, b.y + i * (h + gap), b.w, h), marks if i == 0 else (), ph if i == 0 else None)

    def cleanup(self, slide, phs):
        """使わなかった枠と、フッター・番号・日付の枠を外す（それらは会社のスライドマスタが出す）。"""
        for ph in phs.values():
            _remove(ph)
        for ph in list(slide.placeholders):
            if _ph_type(ph) in FOOTERS:
                _remove(ph)

    def split_figure_text(self, area, ratio=None, figs=()):
        import render_html
        # 図の幅: スライドの figure_ratio → 文字の多い部品（表・流れ図・2 列の対比）は 6 割 → 画像・グラフは 7 割（HTML の .fr-text と同じ）
        r = ratio if isinstance(ratio, (int, float)) and not isinstance(ratio, bool) else (
            self.st.ratio_text if render_html.text_heavy(figs) else self.st.ratio)
        return area.split_x(r, GAP)

    # ── 本編 ──
    def slide(self, s):
        node = s["node"]
        sid = node["id"]
        lay = s["layout"].get("id", "summary")
        if lay not in self.mapping:
            lay = "summary"
        slide, layout, m, phs = self.new_slide(lay, sid)
        auto = not m.get("configured")
        body, figs = s["body"], s["figures"]
        bsize = "caption" if _p(node).get("body_size") == "caption" else "body"
        self.reveals = []
        ch = s["chapter"]
        dp = _p(self.plan["deck"])

        if lay == "cover":  # 表紙はテンプレートの配置のまま。大きさだけ 4 段に合わせる
            self.auto = False   # 表紙の左右はテンプレートの題の枠のまま
            title = self.title(slide, layout, phs, m, s["title"], sid, size="cover", bold=True)
            items = [{"text": t.get("name", ""), "ink": True, "size": "body"} for t in body]   # 副題は本文の大きさ・濃い色（HTML の .L-cover .pts）
            refs = [t["id"] for t in body]
            who = " ・ ".join(x for x in (dp.get("presenter"), dp.get("date")) if x)
            if who:
                items.append({"text": who, "muted": True, "size": "caption"})
                refs.append(f"{self.plan['deck']['id']}:who")
            ph = self.take(phs, m, "body")
            if items:
                if ph is None:
                    b = self.content_box(layout, title)
                    ph = self.pa.textbox(slide, b, items)
                else:
                    self.pa.fill(ph.text_frame, items, bullets=None, spacing=(1.2, self.st.pt("body") * 0.4))
                _name(ph, *refs)
            elif ph is not None:
                _remove(ph)
            if figs:
                self.figures(slide, figs, self.content_box(layout, title).split_x(0.6, 0)[1])
            self.next_hint(slide, s)
            self.cleanup(slide, phs)
            self.notes(slide, s)
            self.flush_reveals(slide)
            return slide

        self.auto = auto
        lab_box, tt_box = self.header(layout, s["title"]) if auto else (None, None)
        no_title = bool(_p(node).get("no_title")) and not s["title"].strip()   # 題を置かない頁（概要など）
        title = self.title(slide, layout, phs, m, s["title"], sid, box=tt_box)
        head = s["layout"].get("header")  # 目次（章扉・目次）は章の名前の代わりに型の見出しを出す
        self.label(slide, lab_box, title, head or ch.get("name", ""), f"{sid}:header" if head else ch["id"])
        area = self.content_box(layout, title)
        if no_title:   # 題の箱は消し、中身を題の位置から始める（罫線も引かない）
            area = Box(area.x, title.top, area.w, area.y + area.h - title.top)
            title.element.getparent().remove(title.element)
        if lay != "message" and not no_title:
            area = self.lead(slide, area, s)

        if lay == "section":
            chapters = [c["node"] for c in self.plan["chapters"] if _p(c["node"]).get("section") != "表紙"]
            items = [{"text": f"{i + 1:02d}　{c.get('name', '')}", "bold": c["id"] == ch["id"], "muted": c["id"] != ch["id"]}
                     for i, c in enumerate(chapters)]
            items += _text_items(body)
            ph = self.take(phs, m, "body")
            box = area if (auto or ph is None) else Box.of(ph)
            fits = len(items) * self.st.pt("body") * 1.5 * 12700 <= box.h
            size = "body" if fits else "caption"
            if ph is None:
                ph = self.pa.textbox(slide, box, items, size=size, spacing=(1.2, self.st.pt(size) * 0.3))
            else:
                if auto:
                    _set_box(ph, box)
                self.pa.fill(ph.text_frame, items, bullets=None, size=size, spacing=(1.2, self.st.pt(size) * 0.3),
                             anchor=MSO_ANCHOR.TOP)
            _name(ph, *[c["id"] for c in chapters], *[t["id"] for t in body])
            if figs:
                self.figures(slide, figs, area.split_x(0.6, 0)[1])
        elif lay == "message":
            # 言い切りの 1 文を章の名前と同じ大きさで中央に（中身の箱の中。マスターの飾り・ロゴと重ねない）
            tb, bb = area.split_y(0.55, int(0.2 * IN))
            bb = self.lead(slide, bb, s, align=PP_ALIGN.CENTER)
            _set_box(title, Box(tb.x + tb.w * 0.05, tb.y, tb.w * 0.9, tb.h))
            self.pa.fill(title.text_frame, [{"text": s["title"], "size": "heading", "bold": True, "head": True}],
                         bullets=None, anchor=MSO_ANCHOR.BOTTOM, align=PP_ALIGN.CENTER)
            if figs:
                bb, fb = bb.split_x(0.5, GAP)
                self.figures(slide, figs, fb)
            if body:
                ph = self.take(phs, m, "body")
                items = [dict(it, muted=True) for it in _text_items(body)]
                if ph is not None:
                    _set_box(ph, bb)
                    self.pa.fill(ph.text_frame, items, bullets=None, anchor=MSO_ANCHOR.TOP, align=PP_ALIGN.CENTER)
                else:
                    ph = self.pa.textbox(slide, bb, items, anchor=MSO_ANCHOR.TOP, align=PP_ALIGN.CENTER)
                _name(ph, *[t["id"] for t in body])
        elif lay in ("figure_text", "figure_only"):
            marks = [_p(t)["mark"] for t in body if isinstance(_p(t).get("mark"), int)]
            pic_ph = self.take(phs, m, "picture")
            if lay == "figure_text":
                if not auto and pic_ph is not None and m.get("body") in phs:
                    fbox, tbox = Box.of(pic_ph), Box.of(phs[m["body"]])
                else:  # 図 7 割（設定 layout.figure_text_ratio・スライドの figure_ratio）・文 3 割。高さは中身の箱いっぱい
                    fbox, tbox = self.split_figure_text(area, _p(node).get("figure_ratio"), figs)
                self.figures(slide, figs, fbox, marks, pic_ph, grid=_p(node).get("figure_grid"))
                self.body(slide, phs, m, "body", body, tbox, anchor=MSO_ANCHOR.MIDDLE,
                          spacing=(1.6, self.st.pt(bsize) * 1.0), size=bsize)   # 行 1.6・項目の間は字 1 つぶん（HTML と同じ）
            else:
                fbox = Box.of(pic_ph) if (pic_ph is not None and not auto) else area
                tbox = None
                if body:
                    fbox, tbox = fbox.split_y(0.8, int(0.15 * IN))
                self.figures(slide, figs, fbox, marks, pic_ph, grid=_p(node).get("figure_grid"))
                self.body(slide, phs, m, "body", body, tbox or area, size=bsize)
        elif lay in ("compare", "columns3"):
            self.columns(slide, phs, m, auto, area, s)
        else:  # summary ほか
            box = area if auto else None
            if figs:
                box, fb = area.split_x(0.55, GAP)
                self.figures(slide, figs, fb)
            if box is None and m.get("body") not in phs:
                box = area
            import render_html
            sides = render_html._side_groups(_p(node), body) if lay == "summary" else []
            if sides:   # まとめの右に「限界」「次の一手」などの小さな列（HTML の .has-side と同じ: 左 3・右 2、細い縦線）
                main = [t for t in body if not isinstance(_p(t).get("column"), int)]
                lb, rb = (box if box is not None else area).split_x(0.6, int(0.45 * IN))
                self.summary_leads(slide, phs, m, main, lb, bsize) if any(deck_model.split_lead(t.get("name")) for t in main) else \
                    self.body(slide, phs, m, "body", main, lb, summary=True, anchor=MSO_ANCHOR.MIDDLE, size=bsize)
                self.side_groups(slide, sides, rb, node["id"])
            elif lay == "summary" and any(deck_model.split_lead(t.get("name")) for t in body):
                self.summary_leads(slide, phs, m, body, box if box is not None else area, bsize)
            else:
                # 上下のつり合い: 文だけのまとめは本体の上下の真ん中に（HTML の .L-summary と同じ）
                self.body(slide, phs, m, "body", body, box, summary=(lay == "summary"),
                          anchor=MSO_ANCHOR.MIDDLE if (lay == "summary" and not figs) else MSO_ANCHOR.TOP, size=bsize)
        self.next_hint(slide, s)
        self.cleanup(slide, phs)
        self.notes(slide, s)
        self.flush_reveals(slide)
        return slide

    def side_groups(self, slide, groups, box, sid):
        """まとめの右の小さな列（HTML の .side と同じ）: 左に細い灰色の縦線、見出し（本文の大きさの太字）＋ ダッシュの箇条書きを上下の真ん中に。"""
        import deck_model
        pad = int(0.3 * IN)
        self._gray_line(slide, box.x, box.y + int(box.h * 0.15), box.x, box.y + int(box.h * 0.85), f"{sid}:side-rule", width=0.75)
        pt = self.st.pt("body")
        lh = int(pt * 1.5 * 12700)
        w = box.w - pad
        per = max(int(w / 12700 / pt), 1)
        hs = [lh + int(0.08 * IN) + sum(max(1, -(-deck_model.chars("– " + t.get("name", "")) // per)) * lh for t in ts) for _, ts in groups]
        gap = int(0.41 * IN)   # 3.1cqw（HTML の .side と同じ）
        y = box.y + max(0, (box.h - sum(hs) - gap * (len(hs) - 1)) // 2)
        for k, (h, ts) in enumerate(groups):
            items = [{"text": h, "bold": True}] + [{"text": "– " + t.get("name", "")} for t in ts]
            tb = self.pa.textbox(slide, Box(box.x + pad, y, w, hs[k]), items, anchor=MSO_ANCHOR.TOP, spacing=(1.3, pt * 0.3))
            _name(tb, f"{sid}:side-{k}", *[t["id"] for t in ts])
            y += hs[k] + gap

    def summary_leads(self, slide, phs, m, texts, box, size="body"):
        """まとめの文頭が **見出し** の項目（HTML の .L-summary .pts.has-lead と同じ）: 本体の高さを項目の数で等分し、
        各セルの上下の真ん中に、見出しを題の大きさの太字で 1 行・本文を次の行に本文の大きさで置く。見出しのある項目は番号なし・
        ない項目は従来どおりの番号（全体の何番目か）。"""
        ph = self.take(phs, m, "body")
        if ph is not None:
            _remove(ph)
        import deck_model as _dm
        base = _text_items(texts, summary=True)
        # 項目は詰めて固まりで上下の真ん中に（あいだ 3.4cqw。HTML の .has-lead と同じ。前の版の空き・人の指摘 12/18）
        gap = int(self.prs.slide_width * 3.4 / 100)
        per = lambda pt: max(int(box.w / 12700 / pt), 1)  # noqa: E731

        def hgt(t):
            ld = _dm.split_lead(t.get("name"))
            tp, bp = self.st.pt("title"), self.st.pt(size)
            if ld:
                return int(tp * 1.3 * 12700) + int(bp * 0.3 * 12700) + max(1, -(-_dm.chars(ld[1] or "") // per(bp))) * int(bp * 1.3 * 12700) + PAD
            return max(1, -(-_dm.chars(t.get("name", "")) // per(bp))) * int(bp * 1.3 * 12700) + PAD
        hs = [hgt(t) for t in texts]
        y = box.y + max(0, (box.h - sum(hs) - gap * (len(hs) - 1)) // 2)
        for i, t in enumerate(texts):
            ld = deck_model.split_lead(t.get("name"))
            if ld:
                items = [{"text": ld[0], "bold": True, "size": "title", "head": True}]
                if ld[1] or base[i]["math"]:
                    items.append({"text": ld[1], "math": base[i]["math"], "size": size})
            else:
                items = [dict(base[i], numbered=False, text=f"{i + 1}. {t.get('name', '')}")]
            tb = self.pa.textbox(slide, Box(box.x, y, box.w, hs[i]), items, anchor=MSO_ANCHOR.MIDDLE,
                                 spacing=(1.3, self.st.pt(size) * 0.3), size=size)
            _name(tb, t["id"])
            y += hs[i] + gap

    def next_hint(self, slide, s):
        """主張のページの右下に「実施例は次ページ」（props.next_hint。HTML の .s-next と同じ: キャプションの大きさ・補助の色・右寄せ）。"""
        t = _p(s["node"]).get("next_hint")
        if not t:
            return
        W, H = self.prs.slide_width, self.prs.slide_height
        h = int(self.st.pt("caption") * 1.5 * 12700) + PAD
        w = int(W * 0.4)
        tb = self.pa.textbox(slide, Box(W - SIDE - w, H - BOTTOM + (BOTTOM - h) // 2, w, h),
                             [{"text": t, "muted": True, "size": "caption"}], anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.RIGHT)
        _no_inset(tb.text_frame)
        _name(tb, f"{s['node']['id']}:next_hint")

    def flush_reveals(self, slide):
        """クリックで重ねる画像に「クリックで表示」の動きを付ける（PowerPoint のアニメーション。1 クリック 1 枚）。"""
        ids, self.reveals = self.reveals, []
        if not ids:
            return
        P = "http://schemas.openxmlformats.org/presentationml/2006/main"
        n = [2]

        def nid():
            n[0] += 1
            return n[0]
        clicks = ""
        for spid in ids:
            a, b, c, d = nid(), nid(), nid(), nid()
            clicks += (f'<p:par><p:cTn id="{a}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst>'
                       f'<p:par><p:cTn id="{b}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>'
                       f'<p:par><p:cTn id="{c}" presetID="1" presetClass="entr" presetSubtype="0" fill="hold" nodeType="clickEffect">'
                       f'<p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>'
                       f'<p:set><p:cBhvr><p:cTn id="{d}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>'
                       f'<p:tgtEl><p:spTgt spid="{spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr>'
                       f'<p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>'
                       f'</p:childTnLst></p:cTn></p:par>')
        xml = (f'<p:timing xmlns:p="{P}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>'
               f'<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>{clicks}</p:childTnLst></p:cTn>'
               '<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst>'
               '<p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>'
               '</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>')
        el = etree.fromstring(xml)
        sld = slide._element
        ext = sld.find(f"{{{P}}}extLst")
        if ext is not None:
            ext.addprevious(el)
        else:
            sld.append(el)

    def _plain_box(self, slide, b, items, **kw):
        """内側の余白なしの文字の箱（カードの中で文字の左端をそろえる）。"""
        tb = self.pa.textbox(slide, b, items, **kw)
        _no_inset(tb.text_frame)
        return tb

    def columns(self, slide, phs, m, auto, area, s):
        """列のあるレイアウト（比較 2 列・3 列）。カードや地の色は使わず、列の間は空きだけで分ける。上下の真ん中:
        タイトルの罫線から COL_TOP 空けて列が始まる。列の書き方は 2 通り（スライドの column_style）:
          numbers（既定）: 見出しの上に細い大きな数字「01 02 03」（numeral 段・補助の文字色）→ 見出し（16pt 太字）→ 文（16pt・行間 1.4）。
                           まとめは列のすぐ下に、左に短いアクセント色の線を引いた 1 行
          steps（順番があるとき）: 黒の小さな丸に 1 2 3（列の左端）・丸 1 から丸 3 までを細い黒の線でつなぐ → 見出し → 文。まとめは列のすぐ下に文だけ
        設定の対応（pptx_layouts に書いた）ではテンプレートの枠の位置をそのまま使う（数字・丸は描かない）。"""
        import deck_model
        node, sid = s["node"], s["node"]["id"]
        n = s["layout"].get("columns", 2)
        keys = COL_KEYS[:n]
        heads = list(_p(node).get("columns") or [])
        heads += [""] * (n - len(heads))
        style = column_style(node)
        cols = (s.get("columns") or [[] for _ in range(n)])[:n]
        body_pt = self.st.pt("body")
        lh = int(body_pt * 1.4 * 12700)
        sp = (1.4, body_pt * 0.4)
        col_figs, rest = {}, []
        for f in s["figures"]:   # 列の頭の図（figure の column）と、それ以外（HTML と同じ分け方）
            c = _p(f).get("column")
            (col_figs.setdefault(c, []) if isinstance(c, int) and c < n else rest).append(f)
        if rest:
            area, fb = area.split_y(0.6, GAP)
            self.figures(slide, rest, fb)
        cen = PP_ALIGN.CENTER if col_figs else None   # 列の頭に図があるときは列の中心にそろえる

        def head_item(c):
            return {"text": heads[c], "bold": True}

        if not auto:  # 設定の対応: テンプレートの枠の位置。足りない枠は中身の箱を n 等分した所に文字の箱
            w = (area.w - (n - 1) * GAP) // n
            for c, (hk, bk) in enumerate(keys):
                col = Box(area.x + c * (w + GAP), area.y, w, area.h)
                hph, bph = self.take(phs, m, hk), self.take(phs, m, bk)
                items = _text_items(cols[c])
                if hph is None and bph is not None:  # 見出しの枠が無い: 本文の枠の先頭段落を見出しにする
                    self.pa.fill(bph.text_frame, [head_item(c)] + items, bullets=None, spacing=sp, anchor=MSO_ANCHOR.TOP)
                    _name(bph, f"{sid}:column-{c}", *[t["id"] for t in cols[c]])
                    continue
                hb = Box(col.x, col.y, col.w, lh * 2 + PAD)
                bb = Box(col.x, hb.y + hb.h + int(0.1 * IN), col.w, col.h - hb.h - int(0.1 * IN))
                if hph is not None:
                    self.pa.fill(hph.text_frame, [head_item(c)], bullets=None, anchor=MSO_ANCHOR.BOTTOM)
                else:
                    hph = self.pa.textbox(slide, hb, [head_item(c)], anchor=MSO_ANCHOR.BOTTOM)
                _name(hph, f"{sid}:column-{c}")
                if not items:
                    if bph is not None:
                        _remove(bph)
                    continue
                if bph is not None:
                    self.pa.fill(bph.text_frame, items, bullets=None, spacing=sp, anchor=MSO_ANCHOR.TOP)
                else:
                    bph = self.pa.textbox(slide, bb, items, spacing=sp, anchor=MSO_ANCHOR.TOP)
                _name(bph, *[t["id"] for t in cols[c]])
            if s["callout"]:
                tb = self.pa.textbox(slide, Box(area.x, area.y + area.h - lh - PAD, area.w, lh + PAD),
                                     [{"text": t.get("name", "")} for t in s["callout"]], anchor=MSO_ANCHOR.TOP)
                _name(tb, *[t["id"] for t in s["callout"]])
            return

        # ── 自動の対応: 列を組む ──
        # 上下のつり合い（HTML の .cblock と同じ）: 列の頭の画像は列の幅いっぱい・縦横比のまま（上限 COL_FIG_MAX）にし、
        # それでも余る高さは列のかたまり全体を上下の真ん中に置いて分ける
        top = area.y + COL_TOP
        bottom = area.y + area.h
        w = (area.w - (n - 1) * COL_GUTTER) // n
        cpl = max(w / 12700 / body_pt, 1)  # 列の 1 行に入る全角の字数
        lines = lambda txt, per=cpl: max(1, -(-deck_model.chars(txt) // int(per)))  # noqa: E731
        mark_h = (STEP_DOT + STEP_GAP) if style == "steps" else (int(self.st.pt("numeral") * 1.2 * 12700) + NUM_GAP)
        head_h = max(lines(h) for h in heads) * lh
        fig_h = 0
        if col_figs:
            fig_h = int((2.6 if n == 2 else 1.6) * IN)   # 画像の無い枠の高さ（HTML の .c-fig .fig-box と同じ）
            cap = int(self.prs.slide_width * (COL_FIG_MAX_2 if n == 2 else COL_FIG_MAX_3) / 100)
            nat = []
            for fs in col_figs.values():
                fw = (w - (len(fs) - 1) * PAD) // len(fs)
                for f in fs:
                    img = figure_image(f, self.deck_dir)
                    if img is not None:
                        iw, ih = PptxImage.from_file(str(img)).size
                        nat.append(int(fw * ih / iw))
            if nat:
                fig_h = min(max(nat), cap)
        body_nat = max([sum(lines(t.get("name", "")) for t in col) * lh + max(len(col) - 1, 0) * int(sp[1] * 12700) for col in cols] + [lh])
        call_pt0 = self.st.pt("title") if col_figs else body_pt
        call_nat = int(sum(lines(t.get("name", ""), max((area.w - CALLOUT_INDENT) / 12700 / call_pt0, 1)) for t in s["callout"]) * lh * call_pt0 / body_pt)
        block = mark_h + head_h + HEAD_GAP + ((fig_h + HEAD_GAP) if col_figs else 0) + body_nat + ((CALLOUT_GAP + call_nat) if s["callout"] else 0)
        if block > bottom - top and col_figs:   # 入りきらなければ図を縮める
            fig_h = max(int(fig_h - (block - (bottom - top))), int(0.8 * IN))
            block = mark_h + head_h + HEAD_GAP + fig_h + HEAD_GAP + body_nat + ((CALLOUT_GAP + call_nat) if s["callout"] else 0)
        top += max(0, (bottom - top - block) // 2)
        if style == "steps":
            d = STEP_DOT
            ys = top + d // 2
            xs = [area.x + c * (w + COL_GUTTER) + ((w - d) // 2 if col_figs else 0) for c in range(n)]
            ln = _line(slide, Emu(xs[0] + d // 2), Emu(ys), Emu(xs[-1] + d // 2), Emu(ys))
            ln.line.width = Pt(0.75)
            ln.line.color.theme_color = MSO_THEME_COLOR.TEXT_1
            ln.line.color.brightness = STEP_GREY
            _name(ln, f"{sid}:steps-line")
            for c, x in enumerate(xs):
                dot = slide.shapes.add_shape(MSO_SHAPE.OVAL, Emu(x), Emu(top), Emu(d), Emu(d))
                dot.fill.solid()
                dot.fill.fore_color.theme_color = MSO_THEME_COLOR.TEXT_1
                dot.fill.fore_color.brightness = STEP_GREY
                dot.line.fill.background()
                dot.shadow.inherit = False
                _strip_theme_style(dot)
                tf = dot.text_frame
                _no_inset(tf)
                self.pa.fill(tf, [{"text": str(c + 1), "bold": True, "size": "title"}], bullets=None,
                             anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER)
                tf.paragraphs[0].runs[0].font.color.theme_color = MSO_THEME_COLOR.BACKGROUND_1
                _name(dot, f"{sid}:column-{c}-step")
            y = top + d + STEP_GAP
        else:
            nh = int(self.st.pt("numeral") * 1.2 * 12700)
            for c in range(n):
                tb = self._plain_box(slide, Box(area.x + c * (w + COL_GUTTER), top, w, nh),
                                     [{"text": f"{c + 1:02d}", "size": "numeral", "muted": True, "light": True}], anchor=MSO_ANCHOR.BOTTOM, align=cen)
                _name(tb, f"{sid}:column-{c}-num")
            y = top + nh + NUM_GAP
        body_y = y + head_h + HEAD_GAP
        if col_figs:   # 見出しの下に図の段（キャプションなし・高さは上で決めた fig_h）
            for c, fs in col_figs.items():
                fw = (w - (len(fs) - 1) * PAD) // len(fs)
                for k, f in enumerate(fs):
                    self.figure(slide, f, Box(area.x + c * (w + COL_GUTTER) + k * (fw + PAD), body_y, fw, fig_h), caption=False)
            body_y += fig_h + HEAD_GAP
        body_hs = [sum(lines(t.get("name", "")) for t in col) * lh + max(len(col) - 1, 0) * int(sp[1] * 12700) for col in cols]
        # 列の頭に図がある（中央ぞろえの）ときは、まとめも中央にして一段大きく（title の大きさ）
        call_key = "title" if col_figs else "body"
        call_pt = self.st.pt(call_key) if col_figs else body_pt
        call_lines = sum(lines(t.get("name", ""), max((area.w - CALLOUT_INDENT) / 12700 / call_pt, 1)) for t in s["callout"])
        call_h = int(call_lines * lh * call_pt / body_pt)
        body_h = max(body_hs + [lh])
        room = bottom - body_y - ((CALLOUT_GAP + call_h) if s["callout"] else 0)
        body_h = max(min(body_h, room), lh)  # 入りきらないときは文の箱を縮める（文字は自動調整で縮む）
        for c, (hk, bk) in enumerate(keys):
            x = area.x + c * (w + COL_GUTTER)
            hph, bph = self.take(phs, m, hk), self.take(phs, m, bk)
            hb = Box(x, y, w, head_h)
            if hph is not None:
                _set_box(hph, hb)
                self.pa.fill(hph.text_frame, [head_item(c)], bullets=None, anchor=MSO_ANCHOR.TOP, align=cen)
                _no_inset(hph.text_frame)
            else:
                hph = self._plain_box(slide, hb, [head_item(c)], anchor=MSO_ANCHOR.TOP, align=cen)
            _name(hph, f"{sid}:column-{c}")
            items = _text_items(cols[c])
            if not items:
                if bph is not None:
                    _remove(bph)
                continue
            bb = Box(x, body_y, w, body_h)
            if bph is not None:
                _set_box(bph, bb)
                self.pa.fill(bph.text_frame, items, bullets=None, spacing=sp, anchor=MSO_ANCHOR.TOP, align=cen)
                _no_inset(bph.text_frame)
            else:
                bph = self._plain_box(slide, bb, items, spacing=sp, anchor=MSO_ANCHOR.TOP, align=cen)
            _name(bph, *[t["id"] for t in cols[c]])
        if s["callout"]:
            cy = body_y + body_h + CALLOUT_GAP
            tx = area.x
            if style == "numbers":  # 左に短いアクセント色の線（1 行目の中ほど）
                r = _line(slide, Emu(area.x), Emu(cy + lh // 2),
                                               Emu(area.x + CALLOUT_RULE), Emu(cy + lh // 2))
                r.line.width = Pt(1.5)
                r.line.color.theme_color = MSO_THEME_COLOR.ACCENT_1
                _name(r, f"{sid}:callout-rule")
                tx = area.x + CALLOUT_INDENT
            tb = self._plain_box(slide, Box(tx, cy, area.x + area.w - tx, call_h),
                                 [{"text": t.get("name", ""), "bold": True, "size": call_key} for t in s["callout"]], anchor=MSO_ANCHOR.TOP, spacing=(1.4, 0), align=cen)
            _name(tb, *[t["id"] for t in s["callout"]])

    # ── 予備スライド ──
    def appendix(self, a):
        src = a["source"]
        sid = src["node"]["id"]
        texts = [x for x in a["items"] if _p(x).get("kind") == "text"]
        figs = [x for x in a["items"] if _p(x).get("kind") == "figure"]
        our = "figure_text" if figs else "summary"
        slide, layout, m, phs = self.new_slide(our, f"{sid}#{a['no']}")
        auto = not m.get("configured")
        self.auto = auto
        lab_box, tt_box = self.header(layout, src["title"]) if auto else (None, None)
        title = self.title(slide, layout, phs, m, src["title"], sid, box=tt_box)
        self.label(slide, lab_box, title, f"予備 {a['no']} ・ 本編 {src['no']} 枚目の補足", f"{sid}:label", accent=True)
        area = self.content_box(layout, title)
        items = [{"text": t.get("name", ""), "tag": _p(t).get("role", "")} for t in texts]
        tbox = area if auto else None
        if figs:
            pic_ph = self.take(phs, m, "picture")
            if not auto and pic_ph is not None and m.get("body") in phs:
                fbox, tbox = Box.of(pic_ph), None
            else:
                fbox, tbox = self.split_figure_text(area)
            self.figures(slide, figs, fbox, (), pic_ph)
        ph = self.take(phs, m, "body")
        if texts:
            sp = (1.3, self.st.pt("body") * 0.5)
            if ph is None:
                ph = self.pa.textbox(slide, tbox or area, items, spacing=sp, anchor=MSO_ANCHOR.TOP)
            else:
                if tbox is not None:
                    _set_box(ph, tbox)
                self.pa.fill(ph.text_frame, items, bullets=None, spacing=sp, anchor=MSO_ANCHOR.TOP)
            _name(ph, *[t["id"] for t in texts])
        elif ph is not None:
            _remove(ph)
        self.cleanup(slide, phs)
        return slide


def build_pptx(plan, out_path, template=None, layouts_cfg=None, deck_dir=None, log=print, theme=None,
               respect_template_fonts=False, side_in=None):
    """計画 → PPTX を out_path に書く。戻り値 (書いたパス, 使った対応 mapping, 注意の一覧)。
    theme は HTML と同じもの（type_scale・fonts・layout を使う）。side_in は左右の余白（融合の設定。None なら作法の 0.5in）。"""
    global SIDE
    require()
    side_keep = SIDE
    if side_in:
        SIDE = int(float(side_in) * IN)
    try:
        return _build_pptx(plan, out_path, template, layouts_cfg, deck_dir, log, theme, respect_template_fonts)
    finally:
        SIDE = side_keep


def _build_pptx(plan, out_path, template, layouts_cfg, deck_dir, log, theme, respect_template_fonts):
    notes = []
    tpl = Path(template) if template else SAMPLE_TEMPLATE
    prs = open_template(tpl)
    mapping = resolve_mapping(prs, layouts_cfg, notes)
    b = Builder(plan, prs, mapping, deck_dir, Style(theme, respect_template_fonts))
    for s in plan["slides"]:
        b.slide(s)
        apply_places(prs.slides[-1], _p(s["node"]).get("place"), prs.slide_width, prs.slide_height, notes)
    for a in plan["appendix"]:
        b.appendix(a)
    if b.missing:
        notes.append("図の実体が見つからないので枠だけ描きました: " + ", ".join(b.missing)
                     + "（props.image のパス、または export_figures.mjs で figures/<id>.png を書き出す）")
    cp = prs.core_properties
    cp.title = plan["deck"].get("name", "")
    cp.subject = "tazuna docs で生成（正本は deck.json。手で直したら deck.json へ戻す）"
    # 作った日時を入れる（テンプレートの日付のままだと、PowerPoint の「情報」で版を見分けられない）
    import datetime
    cp.modified = cp.created = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    cp.last_modified_by = "tazuna"
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    prs.save(out_path)
    return out_path, mapping, notes


def _tokens(shape):
    return shape.name[len(PREFIX):].split() if shape.name.startswith(PREFIX) else []


def apply_places(slide, place, sw, sh, notes=None):
    """人が動かした位置（スライドの props.place・%）を図形に当てる。HTML の place_html と同じ決まり。
    - "<id>#<part>"（title・lead など）: 名前が "<id>:<part>" の図形を、その箱へ
    - "<id>": 名前が "<id>" か "<id>:…" の図形を全部まとめて、縦横の比を保ったまま箱の中へ（図の部品・画像・枠）
      ただし箇条書きの枠（名前に id が並ぶ）の 1 行なら、その段落だけを同じ形の枠に写して箱へ置き、元の枠から外す"""
    import copy
    if not isinstance(place, dict) or not place:
        return
    for key, b in place.items():
        if not isinstance(b, dict) or not all(isinstance(b.get(k), (int, float)) for k in "xywh"):
            continue
        box = Box(sw * b["x"] / 100, sh * b["y"] / 100, sw * b["w"] / 100, sh * b["h"] / 100)
        nid, _, part = key.partition("#")
        if part:
            hits = [x for x in slide.shapes if f"{nid}:{part}" in _tokens(x)]
        else:
            hits = [x for x in slide.shapes if any(t == nid or t.startswith(nid + ":") for t in _tokens(x))]
        if not hits:
            if notes is not None:
                notes.append(f"位置を当てる図形が見つかりません: {key}")
            continue
        shared = [x for x in hits if len(_tokens(x)) > 1 and nid in _tokens(x)]
        if part or not shared:
            if len(hits) == 1:
                _set_box(hits[0], box)
                continue
            x0 = min(x.left for x in hits); y0 = min(x.top for x in hits)
            x1 = max(x.left + x.width for x in hits); y1 = max(x.top + x.height for x in hits)
            k = min(box.w / max(x1 - x0, 1), box.h / max(y1 - y0, 1))
            ox = box.x + (box.w - (x1 - x0) * k) / 2; oy = box.y + (box.h - (y1 - y0) * k) / 2
            for x in hits:
                x.left, x.top = Emu(int(ox + (x.left - x0) * k)), Emu(int(oy + (x.top - y0) * k))
                x.width, x.height = Emu(max(int(x.width * k), 1)), Emu(max(int(x.height * k), 1))
            continue
        src = shared[0]
        toks = _tokens(src)
        paras = src.text_frame.paragraphs if src.has_text_frame else []
        if len(paras) != len(toks):
            if notes is not None:
                notes.append(f"箇条書きの 1 行だけを動かせませんでした（行と id の数が違う）: {key}")
            continue
        i = toks.index(nid)
        el = copy.deepcopy(src._element)
        src._element.addnext(el)
        # 写しの段落は i 番目だけ、元は i 番目を外す
        a_ns = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
        def keep_only(sp, idx, keep):
            body = sp.find(".//{http://schemas.openxmlformats.org/presentationml/2006/main}txBody")
            ps = body.findall(a_ns + "p")
            for j, pp in enumerate(ps):
                if (j == idx) != keep:
                    body.remove(pp)
        keep_only(el, i, True)
        keep_only(src._element, i, False)
        ids = [int(x.get("id")) for x in slide.shapes._spTree.iter() if x.tag.endswith("}cNvPr") and str(x.get("id", "")).isdigit()]
        cnv = el.find(".//{http://schemas.openxmlformats.org/presentationml/2006/main}cNvPr")
        cnv.set("id", str(max(ids + [1]) + 1))
        cnv.set("name", PREFIX + nid)
        src.name = PREFIX + " ".join(t for t in toks if t != nid)
        moved = next(x for x in slide.shapes if x._element is el)
        _set_box(moved, box)


def make_handout(src, dst, theme=None):
    """配る版: 原稿入りの PPTX（src）から、右上にページ番号を入れてノートを外した版を dst に書く。
    番号は全部のスライドに 1 から（図形の名前 tz:page）。原稿入りの版（src）はそのまま残す。"""
    require()
    prs = Presentation(str(src))
    st = Style(theme)
    pa = Painter(st)
    W = prs.slide_width
    h = int(st.pt("caption") * 1.5 * 12700) + PAD
    w = int(0.8 * IN)
    for i, sl in enumerate(prs.slides, 1):
        tb = pa.textbox(sl, Box(W - int(0.3 * IN) - w, int(0.12 * IN), w, h), [{"text": str(i), "muted": True, "size": "caption"}],
                        anchor=MSO_ANCHOR.TOP, align=PP_ALIGN.RIGHT)
        _no_inset(tb.text_frame)
        _name(tb, "page")
        if sl.has_notes_slide:
            sl.notes_slide.notes_text_frame.text = ""
    prs.core_properties.subject = "tazuna docs で生成した配る版（ページ番号あり・ノートなし。原稿入りは deck.pptx）"
    Path(dst).parent.mkdir(parents=True, exist_ok=True)
    prs.save(str(dst))
    return Path(dst)


def mapping_json(mapping):
    return json.dumps(mapping, ensure_ascii=False, indent=2)
