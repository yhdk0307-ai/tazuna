#!/usr/bin/env python3
"""架空の見本テンプレート sample_template.pptx を作る（PPTX 出力の既定・テスト用）。

python-pptx に入っている既定のテンプレートを土台に、16:9・暖かい白黒・書体は Yu Gothic UI・文字の大きさ 4 段へ直す。
レイアウトとプレースホルダーは標準のまま残す（会社のテンプレートと同じ作りで試すため）。
本物の会社のテンプレートは**リポジトリに入れない**。tazuna.config.json の pptx_template で場所を指すだけ。

使い方（リポジトリ直下から）:
  python3 tools/tazuna/docs/templates/make_sample_template.py      # → templates/sample_template.pptx
要るもの: python-pptx（tools/tazuna/docs/requirements.txt）
"""
import copy
import datetime
import sys
from pathlib import Path

try:
    from lxml import etree
    from pptx import Presentation
    from pptx.opc.constants import RELATIONSHIP_TYPE as RT
    from pptx.util import Emu, Pt
except ImportError:
    sys.exit("python-pptx がありません: pip install -r tools/tazuna/docs/requirements.txt")

OUT = Path(__file__).resolve().parent / "sample_template.pptx"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
NS = {"a": A, "p": P}

W, H = 12192000, 6858000          # 16:9（13.333 × 7.5 in）
OLD_W = 9144000                    # 土台は 4:3
IN = 914400
M = int(0.75 * IN)                 # 左右の余白
CW = W - 2 * M                     # 中身の幅
GAP = int(0.3 * IN)
HALF = (CW - GAP) // 2

# 暖かい白黒（HTML の既定の見た目と同じ値）
COLORS = {
    "dk1": "111111", "lt1": "FFFFFF", "dk2": "37352F", "lt2": "F7F6F3",
    "accent1": "9F2F2D", "accent2": "787774", "accent3": "5C5A55", "accent4": "A39E93",
    "accent5": "D6D3CC", "accent6": "EAEAEA", "hlink": "9F2F2D", "folHlink": "787774",
}
FONTS = {  # 見出しも本文も Yu Gothic UI（欧文・和文とも）
    "majorFont": {"latin": "Yu Gothic UI", "ea": "Yu Gothic UI", "Jpan": "Yu Gothic UI"},
    "minorFont": {"latin": "Yu Gothic UI", "ea": "Yu Gothic UI", "Jpan": "Yu Gothic UI"},
}
# 文字の大きさは 4 段（render_html.DEFAULT_THEME の type_scale と同じ）: 章の名前 24・タイトル 20・本文 16・キャプション 12
SZ = {"heading": "2400", "title": "2000", "body": "1600", "caption": "1200"}

# 置き場所（EMU）: レイアウト名 → {idx: (left, top, width, height)}
# 上 0.25in に章の名前（0.6in）→ その下にアクションタイトル＋罫線 → 中身は下 0.4in まで（ビルダーの自動の配置と同じ）
TITLE = (M, int(0.85 * IN), CW, int(0.46 * IN))
BODY_TOP = int(1.5 * IN)
BODY_H = int(7.1 * IN) - BODY_TOP
FOOT_Y, FOOT_H = int(7.1 * IN), int(0.3 * IN)
GEOM = {
    "_master": {0: TITLE, 1: (M, BODY_TOP, CW, BODY_H)},
    "Title Slide": {0: (int(1.0 * IN), int(2.2 * IN), W - int(2.0 * IN), int(1.6 * IN)),
                    1: (int(1.0 * IN), int(4.0 * IN), W - int(2.0 * IN), int(1.6 * IN))},
    "Title and Content": {0: TITLE, 1: (M, BODY_TOP, CW, BODY_H)},
    "Section Header": {0: TITLE, 1: (M, BODY_TOP, CW, int(3.0 * IN))},   # 本文（目次）が低い = 章扉の形
    "Two Content": {0: TITLE, 1: (M, BODY_TOP, HALF, BODY_H), 2: (M + HALF + GAP, BODY_TOP, HALF, BODY_H)},
    "Comparison": {0: TITLE, 1: (M, BODY_TOP, HALF, int(0.55 * IN)), 2: (M, BODY_TOP + int(0.65 * IN), HALF, BODY_H - int(0.65 * IN)),
                   3: (M + HALF + GAP, BODY_TOP, HALF, int(0.55 * IN)), 4: (M + HALF + GAP, BODY_TOP + int(0.65 * IN), HALF, BODY_H - int(0.65 * IN))},
    "Title Only": {0: TITLE},
}
FOOTER_GEOM = {"dt": (M, FOOT_Y, int(2.2 * IN), FOOT_H),
               "ftr": (M, FOOT_Y, int(7.0 * IN), FOOT_H),
               "sldNum": (W - M - int(2.2 * IN), FOOT_Y, int(2.2 * IN), FOOT_H)}
NO_MASTER_SHAPES = ()


def q(tag):
    pre, name = tag.split(":")
    return f"{{{NS[pre]}}}{name}"


def set_xfrm(sp, box):
    xfrm = sp.find(f"{q('p:spPr')}/{q('a:xfrm')}")
    if xfrm is None:
        xfrm = etree.Element(q("a:xfrm"))
        sp.find(q("p:spPr")).insert(0, xfrm)
        etree.SubElement(xfrm, q("a:off"))
        etree.SubElement(xfrm, q("a:ext"))
    off, ext = xfrm.find(q("a:off")), xfrm.find(q("a:ext"))
    off.set("x", str(box[0])); off.set("y", str(box[1]))
    ext.set("cx", str(box[2])); ext.set("cy", str(box[3]))


def scale_x(spTree, f):
    """4:3 → 16:9。明示の位置を持つ図形だけを横に伸ばす（持たないものは親から継ぐ）。"""
    for xfrm in spTree.iter(q("a:xfrm")):
        off, ext = xfrm.find(q("a:off")), xfrm.find(q("a:ext"))
        if off is not None:
            off.set("x", str(int(int(off.get("x")) * f)))
        if ext is not None:
            ext.set("cx", str(int(int(ext.get("cx")) * f)))


def ph_of(sp):
    return sp.find(f"{q('p:nvSpPr')}/{q('p:nvPr')}/{q('p:ph')}")


def restyle_shapes(spTree, geom):
    for sp in spTree.iter(q("p:sp")):
        ph = ph_of(sp)
        if ph is None:
            continue
        typ, idx = ph.get("type"), int(ph.get("idx", "0"))
        if typ in FOOTER_GEOM:
            set_xfrm(sp, FOOTER_GEOM[typ])
        elif geom is not None:
            key = 0 if typ in ("title", "ctrTitle") else idx
            if key in geom:
                set_xfrm(sp, geom[key])


def lvl1(sp, create=True):
    tx = sp.find(q("p:txBody"))
    lst = tx.find(q("a:lstStyle"))
    l1 = lst.find(q("a:lvl1pPr"))
    if l1 is None and create:
        l1 = etree.SubElement(lst, q("a:lvl1pPr"))
    return l1, tx.find(q("a:bodyPr"))


def defrpr(ppr):
    d = ppr.find(q("a:defRPr"))
    if d is None:
        d = etree.SubElement(ppr, q("a:defRPr"))
    return d


def restyle_theme(prs):
    theme = prs.slide_master.part.part_related_by(RT.THEME)
    root = etree.fromstring(theme.blob)
    root.set("name", "Tazuna Sample")
    cs = root.find(f".//{q('a:clrScheme')}")
    cs.set("name", "Tazuna Warm Mono")
    for k, v in COLORS.items():
        el = cs.find(q(f"a:{k}"))
        for c in list(el):
            el.remove(c)
        etree.SubElement(el, q("a:srgbClr")).set("val", v)
    fs = root.find(f".//{q('a:fontScheme')}")
    fs.set("name", "Tazuna Serif Heading")
    for which, f in FONTS.items():
        el = fs.find(q(f"a:{which}"))
        el.find(q("a:latin")).set("typeface", f["latin"])
        el.find(q("a:ea")).set("typeface", f["ea"])
        for s in el.findall(q("a:font")):
            if s.get("script") == "Jpan":
                s.set("typeface", f["Jpan"])
    theme._blob = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def restyle_master(prs):
    m = prs.slide_master.element
    tx = m.find(q("p:txStyles"))
    t1 = tx.find(f"{q('p:titleStyle')}/{q('a:lvl1pPr')}")
    t1.set("algn", "l")
    d = defrpr(t1)
    d.set("sz", SZ["title"]); d.set("b", "0")
    for i, sz in enumerate((SZ["body"], SZ["body"], SZ["caption"], SZ["caption"], SZ["caption"])):
        lv = tx.find(f"{q('p:bodyStyle')}/{q(f'a:lvl{i + 1}pPr')}")
        defrpr(lv).set("sz", sz)
        bc = lv.find(q("a:buChar"))
        if bc is not None and i == 0:
            bc.set("char", "–")
        sb = lv.find(f"{q('a:spcBef')}/{q('a:spcPct')}")
        if sb is not None:
            sb.set("val", "50000")
    tree = m.find(f"{q('p:cSld')}/{q('p:spTree')}")
    scale_x(tree, W / OLD_W)
    restyle_shapes(tree, GEOM["_master"])
    for sp in tree.iter(q("p:sp")):  # 見出しは上揃え（章の名前のすぐ下に付く）
        ph = ph_of(sp)
        if ph is not None and ph.get("type") == "title":
            sp.find(f"{q('p:txBody')}/{q('a:bodyPr')}").set("anchor", "t")


def restyle_layouts(prs):
    for lay in prs.slide_layouts:
        tree = lay.element.find(f"{q('p:cSld')}/{q('p:spTree')}")
        scale_x(tree, W / OLD_W)
        restyle_shapes(tree, GEOM.get(lay.name))
        if lay.name in NO_MASTER_SHAPES:
            lay.element.set("showMasterSp", "0")
        for d in tree.iter(q("a:defRPr")):  # 土台のレイアウトごとの文字の大きさ（28pt など）は消し、マスターに揃える
            d.attrib.pop("sz", None)
        for sp in tree.iter(q("p:sp")):
            ph = ph_of(sp)
            if ph is None or sp.find(q("p:txBody")) is None:
                continue
            typ = ph.get("type")
            if lay.name == "Title Slide":
                l1, bp = lvl1(sp)
                l1.set("algn", "l")
                if typ == "ctrTitle":
                    defrpr(l1).set("sz", SZ["heading"]); defrpr(l1).set("b", "1")
                    bp.set("anchor", "b")
                elif typ == "subTitle":
                    bp.set("anchor", "t")
            elif lay.name == "Section Header":
                l1, bp = lvl1(sp)
                if typ == "title":
                    d = defrpr(l1)
                    d.attrib.pop("cap", None)
                    d.set("sz", SZ["title"]); d.set("b", "0")
                    bp.set("anchor", "t")
                elif typ == "body":
                    bp.set("anchor", "t")
                    defrpr(l1).set("sz", SZ["body"])
            elif lay.name == "Comparison" and typ == "body":
                l1, bp = lvl1(sp)
                d = defrpr(l1)
                d.set("sz", SZ["body"]); d.set("b", "1")
                bp.set("anchor", "b")


def main():
    prs = Presentation()
    prs.slide_width, prs.slide_height = Emu(W), Emu(H)
    restyle_theme(prs)
    restyle_master(prs)
    restyle_layouts(prs)
    cp = prs.core_properties
    cp.title = "tazuna sample template"
    cp.author = cp.last_modified_by = "tazuna"
    cp.subject = "架空の見本テンプレート（PPTX 出力の既定・テスト用）"
    cp.revision = 1
    cp.created = cp.modified = datetime.datetime(2026, 10, 12)
    prs.save(OUT)
    print(f"書きました: {OUT}（{len(prs.slide_layouts)} レイアウト・{OUT.stat().st_size // 1024} KB）")


if __name__ == "__main__":
    main()
