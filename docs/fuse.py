"""融合の段: 会社のテンプレート（.pptx / .potx）と資料の作法を突き合わせ、ぶつかる所だけ人が選び、会社ごとの設定にする。

  python3 fuse.py read     <テンプレート>                 # ① 書体・字の大きさ・色・余白・レイアウト・ロゴの位置を読む
  python3 fuse.py compare  <テンプレート> [--default D]   # ② 突き合わせ表（ぶつかる行に印と推奨）
  python3 fuse.py questions <テンプレート> [--default D]  # ③ ぶつかる行だけを問いの JSON に（カード・計画シート用）
  python3 fuse.py save     <テンプレート> [--pick 項目=company|rules|mix|<値>]…   # ④ 設定をテンプレートの隣へ
  python3 fuse.py summary  <テンプレート>                 # ④ 項目と選んだ側だけ（値は出さない。ダッシュボードへ写す用）
  python3 fuse.py check    <テンプレート>                 # 設定が無い・作法が保存の後に変わった、を調べる（立ち上げ・更新・--pptx が自動で回す）
  python3 fuse.py sample   <テンプレート> [--deck deck.json] [--out フォルダ]  # ⑤ 見本 3 枚を「会社の型だけ」と「融合」で作り並べる

D（ぶつかったときの推奨）: look（既定。見た目＝書体・色・余白・字は会社、中身の作法は作法）／ rules（全部作法）／ company（全部会社）。
設定は <テンプレート>.fuse.json（テンプレートの隣・会社の PC だけ）。build.py --pptx はテンプレートの隣にこれがあれば自動で当てる。
会社のテンプレートと設定はリポジトリに入れない（PPTX.md）。値はテンプレートから読むだけで、どこにも写さない。
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

DOCS = Path(__file__).resolve().parent
sys.path.insert(0, str(DOCS))

import render_html  # noqa: E402  既定の見た目（作法の値）

A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
IN = 914400
SIDE_IN = 0.5   # 作法の左右の余白（render_pptx.SIDE と同じ）
LOOKS = ("look", "rules", "company")
CHOICES = ("company", "rules", "mix")

# 項目: (key, 名前, 種類 look=見た目／content=中身の作法, 比べ方)
ITEMS = [
    ("font_heading", "見出しの書体", "look", "font"),
    ("font_body", "本文の書体", "look", "font"),
    ("size_title", "題の字", "look", "size"),
    ("size_body", "本文の字", "look", "size"),
    ("color_emphasis", "強調の色", "look", "color"),
    ("side", "左右の余白", "look", "length"),
    ("title_style", "題の書き方", "content", "text"),
    ("grouping", "まとまりの空け方", "content", "text"),
    ("fig_heading", "図・表の題", "content", "text"),
]
CONTENT_RULES = {
    "title_style": "結論の一文",
    "grouping": "まとまりの中は詰め、間は空ける",
    "fig_heading": "図の上の真ん中・論文の図表題",
}


def config_path(template):
    """設定の置き場所: テンプレートの隣の <名前>.fuse.json。"""
    t = Path(template)
    return t.with_name(t.name + ".fuse.json")


# ───────────────────────────── ① 読み取り ─────────────────────────────

def _theme_xml(prs):
    from lxml import etree
    m = prs.slide_masters[0]
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme"
    return etree.fromstring(m.part.part_related_by(rel).blob)


def _font(theme, which):
    f = theme.find(f".//{A}fontScheme/{A}{which}")
    if f is None:
        return None
    jp = f.find(f"{A}font[@script='Jpan']")
    ea = f.find(f"{A}ea")
    lat = f.find(f"{A}latin")
    for el in (jp, ea, lat):
        if el is not None and (el.get("typeface") or "").strip():
            return el.get("typeface").strip()
    return None


def _color(theme, name):
    c = theme.find(f".//{A}clrScheme/{A}{name}")
    if c is None:
        return None
    s = c.find(f"{A}srgbClr")
    if s is not None:
        return "#" + s.get("val").upper()
    s = c.find(f"{A}sysClr")
    return "#" + s.get("lastClr").upper() if s is not None and s.get("lastClr") else None


def _size(master, style):
    el = master._element.find(f".//{P}txStyles/{P}{style}/{A}lvl1pPr/{A}defRPr")
    return round(int(el.get("sz")) / 100, 1) if el is not None and el.get("sz") else None


def read(template):
    """テンプレートから見た目の値を読む（dict）。"""
    import render_pptx
    prs = render_pptx.open_template(template)
    theme = _theme_xml(prs)
    m = prs.slide_masters[0]
    lefts = [ph.left for ph in m.placeholders   # 題と本文の枠の左端 = 会社の左右の余白
             if ph.left is not None and render_pptx._type_name(render_pptx._ph_type(ph)) in ("TITLE", "BODY", "CENTER_TITLE", "OBJECT")]
    logos = [{"left_in": round(s.left / IN, 2), "top_in": round(s.top / IN, 2), "width_in": round(s.width / IN, 2)}
             for s in m.shapes if s.shape_type == 13]   # 絵（ロゴ）。マスターが出すので触らない
    return {
        "file": Path(template).name,
        "slide_in": [round(prs.slide_width / IN, 2), round(prs.slide_height / IN, 2)],
        "font_heading": _font(theme, "majorFont"),
        "font_body": _font(theme, "minorFont"),
        "size_title": _size(m, "titleStyle"),
        "size_body": _size(m, "bodyStyle"),
        "color_emphasis": _color(theme, "accent1"),
        "side": round(min(lefts) / IN, 2) if lefts else None,
        "layouts": [l.name for l in prs.slide_layouts],
        "logos": logos,
    }


# ───────────────────────────── ② 突き合わせ ─────────────────────────────

def rules_values(theme=None):
    t = theme or render_html.DEFAULT_THEME
    return {
        "font_heading": render_html.first_family(t["fonts"]["heading"]),
        "font_body": render_html.first_family(t["fonts"]["body"]),
        "size_title": t["type_scale"]["title"],
        "size_body": t["type_scale"]["body"],
        "color_emphasis": t["colors"]["emphasis"].upper(),
        "side": SIDE_IN,
        **CONTENT_RULES,
    }


def _rgb(c):
    c = c.lstrip("#")
    return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))


def is_reddish(c):
    r, g, b = _rgb(c)
    return r > 150 and r > g + 60 and r > b + 60


def differs(kind, a, b):
    if a is None or b is None:
        return False
    if kind == "font":
        norm = lambda s: re.sub(r"[\s_-]", "", s).lower()  # noqa: E731
        return norm(a) != norm(b)
    if kind == "size":
        return abs(float(a) - float(b)) >= 1
    if kind == "length":
        return abs(float(a) - float(b)) > 0.05
    if kind == "color":
        return sum(abs(x - y) for x, y in zip(_rgb(a), _rgb(b))) > 30
    return a != b


def mix_value(kind, key, company, rules):
    """「混ぜる」の値。字は間、色は強調だけ作法（会社の色はマスターの帯・表紙にそのまま残る）、余白は大きい方。"""
    if kind == "size":
        return round((float(company) + float(rules)) / 2)
    if kind == "length":
        return max(float(company), float(rules))
    if kind == "color":
        return rules
    return None


def recommend(key, kind, group, company, rules, default):
    """推奨（company / rules / mix）と理由。"""
    if group == "content":
        return "rules", "テンプレートは中身の書き方を決めない"
    if default == "rules":
        return "rules", "全部作法に寄せる設定"
    if kind == "color" and is_reddish(company) and default == "look":
        return "mix", "会社の色は赤系。赤は悪い意味に読まれるので強調だけ作法の色、会社の色は帯・表紙に残る"
    if kind == "size" and key == "size_body" and float(company) < 14 and default == "look":
        return "mix", "本文が 14pt 未満だと会場で読みにくい"
    return "company", "見た目は会社に合わせる"


def compare(template, default="look", info=None):
    info = info or read(template)
    rv = rules_values()
    rows = []
    for key, name, group, kind in ITEMS:
        c = info.get(key) if group == "look" else None
        r = rv[key]
        clash = group == "look" and differs(kind, c, r)
        rec, why = recommend(key, kind, group, c, r, default) if clash else (("rules", "テンプレートは決めない") if group == "content" else ("company", "同じ"))
        row = {"key": key, "name": name, "group": group, "company": c, "rules": r, "clash": clash,
               "recommended": rec, "why": why}
        if clash:
            row["mix"] = mix_value(kind, key, c, r)
        rows.append(row)
    return {"template": info["file"], "default": default, "rows": rows, "logos": info["logos"], "layouts": info["layouts"]}


def table_text(cmp):
    def fmt(v):
        return "—" if v is None else (f"{v}in" if isinstance(v, float) and v < 3 else str(v))
    lines = [f"突き合わせ表: {cmp['template']}（推奨の寄せ方: {cmp['default']}）", "",
             "| 印 | 項目 | 会社 | 作法 | 推奨 | 理由 |", "|---|---|---|---|---|---|"]
    for r in cmp["rows"]:
        mark = "⚡" if r["clash"] else ""
        lines.append(f"| {mark} | {r['name']} | {fmt(r['company'])} | {fmt(r['rules'])} | {r['recommended']} | {r['why']} |")
    n = sum(r["clash"] for r in cmp["rows"])
    lines += ["", f"ぶつかる行 {n} 件（⚡）。ロゴ {len(cmp['logos'])} 個はマスターが出すので触らない。"]
    return "\n".join(lines)


def questions(cmp):
    """ぶつかる行だけを問いに（推奨を先頭・選んだ状態）。"""
    out = []
    for r in cmp["rows"]:
        if not r["clash"]:
            continue
        opts = [{"value": "company", "label": f"会社: {r['company']}"}, {"value": "rules", "label": f"作法: {r['rules']}"}]
        if r.get("mix") is not None:
            opts.append({"value": "mix", "label": f"混ぜる: {r['mix']}"})
        opts.sort(key=lambda o: o["value"] != r["recommended"])
        out.append({"key": r["key"], "question": f"{r['name']}がぶつかります。どちらにしますか？",
                    "options": opts, "recommended": r["recommended"], "why": r["why"]})
    return out


# ───────────────────────────── ④ 保存・当てる ─────────────────────────────

def save(template, picks=None, default="look"):
    cmp = compare(template, default)
    picks = picks or {}
    keys = {r["key"] for r in cmp["rows"]}
    bad = [k for k in picks if k not in keys]
    if bad:
        raise ValueError(f"知らない項目: {', '.join(bad)}（項目: {', '.join(sorted(keys))}）")
    choices = {}
    for r in cmp["rows"]:
        use = picks.get(r["key"], r["recommended"])
        if use == "company":
            value = r["company"] if r["company"] is not None else r["rules"]
        elif use == "rules":
            value = r["rules"]
        elif use == "mix":
            value = r.get("mix") if r.get("mix") is not None else r["rules"]
        else:   # 値を直接
            value, use = _parse_value(use), "value"
        choices[r["key"]] = {"name": r["name"], "use": use, "value": value, "asked": r["clash"]}
    import datetime
    data = {"template": cmp["template"], "default": default, "choices": choices,
            "rules_at_save": {k: v for k, v in rules_values().items() if k not in CONTENT_RULES},
            "decided": datetime.date.today().isoformat(),
            "_how": "fuse.py save で作る。build.py --pptx がテンプレートの隣のこのファイルを自動で当てる"}
    p = config_path(template)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return p, data


def _parse_value(s):
    try:
        return float(s)
    except ValueError:
        return s


def load(template):
    p = config_path(template)
    return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else None


def check(template, default="look"):
    """設定の状態。戻り値 (状態, 知らせる行の一覧)。状態: none（設定が無い）／stale（作法が保存の後に変わった）／ok。
    初めて会社のテンプレートを使うとき・道具を更新した後に、人が手で回さなくても気づけるようにする。"""
    data = load(template)
    name = Path(template).name
    if data is None:
        cmp = compare(template, default)
        n = sum(r["clash"] for r in cmp["rows"])
        lines = [f"{name} の融合の設定がありません。ぶつかる所が {n} 件あります（決めるまでは今までどおり作法の見た目で作ります）:"]
        lines += [f"  ⚡ {r['name']}: 会社 {r['company']} ／ 作法 {r['rules']} → 推奨 {r['recommended']}（{r['why']}）"
                  for r in cmp["rows"] if r["clash"]]
        lines.append(f"  決めるには: python3 tools/tazuna/docs/fuse.py save {template} [--pick 項目=company|rules|mix]（手順 FUSION.md）")
        return "none", lines
    old = data.get("rules_at_save") or {}
    now = rules_values()
    changed = [k for k in old if k in now and old[k] != now[k]]
    if changed:
        names = {k: n for k, n, _g, _k in ITEMS}
        lines = [f"{name} の融合の設定を保存した後に、資料の作法が変わりました（道具の更新）:"]
        for k in changed:
            use = data["choices"].get(k, {}).get("use")
            lines.append(f"  ~ {names.get(k, k)}: {old[k]} → {now[k]}（いまの選択: {use}）")
        lines.append(f"  見直すには: python3 tools/tazuna/docs/fuse.py compare {template} → save（そのままで良ければ save し直すと知らせが止まる）")
        return "stale", lines
    return "ok", []


def summary(data):
    """項目と選んだ側だけ（値は出さない）。ダッシュボードへ写す用。"""
    return [{"name": c["name"], "use": c["use"], "asked": c["asked"]} for c in data["choices"].values()]


def apply(theme, data):
    """設定 → PPTX 用の theme（写し）と左右の余白（in）。HTML の見た目は変えない（PPTX だけに当てる）。"""
    th = json.loads(json.dumps(theme or render_html.DEFAULT_THEME))
    ch = {k: v["value"] for k, v in (data or {}).get("choices", {}).items()}
    if ch.get("font_heading"):
        th["fonts"]["heading"] = f'"{ch["font_heading"]}"'
    if ch.get("font_body"):
        th["fonts"]["body"] = f'"{ch["font_body"]}"'
    if ch.get("size_title"):
        th["type_scale"]["title"] = float(ch["size_title"])
    if ch.get("size_body"):
        th["type_scale"]["body"] = float(ch["size_body"])
    if ch.get("color_emphasis"):
        th["colors"]["emphasis"] = ch["color_emphasis"]
    side = float(ch["side"]) if ch.get("side") else None
    return th, side


# ───────────────────────────── ⑤ 見本 ─────────────────────────────

SAMPLE_DECK = DOCS / "examples" / "sample_talk" / "deck.json"


def pick_slides(plan):
    """表紙・図と説明・表の 3 枚の番号（1 始まり）。"""
    import deck_model
    want = []
    for i, s in enumerate(plan["slides"], 1):
        if (s.get("layout") or {}).get("id") == "cover":
            want.append(i)
            break
    is_table = lambda s: any(deck_model.props(f).get("figure_type") == "表" for f in s.get("figures", []))  # noqa: E731
    fig = [i for i, s in enumerate(plan["slides"], 1) if s.get("figures") and not is_table(s)]
    ft = [i for i in fig if (plan["slides"][i - 1].get("layout") or {}).get("id") == "figure_text"]
    if ft or fig:
        want.append((ft or fig)[0])
    for i, s in enumerate(plan["slides"], 1):
        if is_table(s) and i not in want:
            want.append(i)
            break
    return want


def sample(template, deck=None, out=None, data=None, log=print):
    """同じ 3 枚を「会社の型だけ」（全部 company）と「融合」（保存した設定）で作る。LibreOffice があれば並べた画像も。"""
    import build
    import deck_model
    deck = Path(deck or SAMPLE_DECK)
    out = Path(out or tempfile.mkdtemp(prefix="fuse_"))
    out.mkdir(parents=True, exist_ok=True)
    data = data or load(template)
    if data is None:
        raise ValueError(f"設定がありません。先に fuse.py save {template}")
    company_only = {"choices": {k: dict(v, value=(v["value"] if v["use"] == "company" else None) or _company_value(template, k))
                                for k, v in data["choices"].items()}}
    raw = deck_model.load_json(deck)
    tz = (raw.get("project") or {}).get("tazuna") or raw.get("tazuna") or {}
    plan = deck_model.plan(raw, deck_model.load_type(tz.get("doc_type")))
    nums = pick_slides(plan)
    made = {}
    for name, d in (("company", company_only), ("fused", data)):
        sub = out / name
        code, _plan, _w = build.build(deck, out_dir=sub, pptx=True, template=template, fuse=d, log=lambda *_: None)
        made[name] = sub / "deck.pptx"
    shots = _shots(made, nums, out)
    log(f"見本: {out}（頁 {nums}・会社の型だけ {made['company'].name}・融合 {made['fused'].name}" + (f"・並べた画像 {shots}" if shots else "") + "）")
    return out, nums, shots


def _company_value(template, key):
    return read(template).get(key)


def _ja_font(ImageFont, size):
    try:
        path = subprocess.run(["fc-match", "-f", "%{file}", ":lang=ja"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10).stdout.strip()
        return ImageFont.truetype(path, size)
    except Exception:   # 書体が無ければ既定（日本語は出ないことがある）
        return ImageFont.load_default()


def _shots(made, nums, out):
    if not shutil.which("soffice") or not shutil.which("pdftoppm"):
        return None
    try:
        from PIL import Image
    except ImportError:
        return None
    rows = []
    for name, pptx in made.items():
        subprocess.run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", str(pptx.parent), str(pptx)],
                       capture_output=True, timeout=180)
        pdf = pptx.with_suffix(".pdf")
        imgs = []
        for n in nums:
            base = pptx.parent / f"p{n}"
            subprocess.run(["pdftoppm", "-png", "-r", "50", "-f", str(n), "-l", str(n), "-singlefile", str(pdf), str(base)],
                           capture_output=True, timeout=60)
            if Path(f"{base}.png").is_file():
                imgs.append(Image.open(f"{base}.png"))
        rows.append(imgs)
    if not all(rows) or len(rows[0]) != len(rows[1]):
        return None
    from PIL import ImageDraw, ImageFont
    w, h = rows[0][0].size
    top, gap = 40, 20
    sheet = Image.new("RGB", (w * 2 + 3 * gap, top + (h + gap) * len(rows[0])), "white")
    d = ImageDraw.Draw(sheet)
    font = _ja_font(ImageFont, 22)
    for i, label in enumerate(("会社の型だけ", "融合（選んだ設定）")):
        d.text((gap + i * (w + gap), 8), label, fill="black", font=font)
    for j, pair in enumerate(zip(*rows)):
        for i, im in enumerate(pair):
            x, y = gap + i * (w + gap), top + j * (h + gap)
            sheet.paste(im, (x, y))
            d.rectangle([x - 1, y - 1, x + w, y + h], outline="#999999")
    p = out / "compare.png"
    sheet.save(p)
    return p


# ───────────────────────────── CLI ─────────────────────────────

def main(argv=None):
    ap = argparse.ArgumentParser(description="会社のテンプレートと資料の作法を融合する")
    ap.add_argument("cmd", choices=("read", "compare", "questions", "save", "summary", "sample", "check"))
    ap.add_argument("template")
    ap.add_argument("--default", choices=LOOKS, default="look", help="ぶつかったときの推奨の寄せ方")
    ap.add_argument("--pick", action="append", default=[], help="項目=company|rules|mix|値（save）")
    ap.add_argument("--deck", help="見本に使う deck.json（sample。既定は見本の講演）")
    ap.add_argument("--out", help="見本の出力フォルダ（sample）")
    ap.add_argument("--json", action="store_true", help="compare を JSON で")
    a = ap.parse_args(argv)
    if not Path(a.template).is_file():
        print(f"誤り: テンプレートがありません: {a.template}", file=sys.stderr)
        return 2
    if a.cmd == "read":
        print(json.dumps(read(a.template), ensure_ascii=False, indent=2))
    elif a.cmd == "compare":
        c = compare(a.template, a.default)
        print(json.dumps(c, ensure_ascii=False, indent=2) if a.json else table_text(c))
    elif a.cmd == "questions":
        print(json.dumps(questions(compare(a.template, a.default)), ensure_ascii=False, indent=2))
    elif a.cmd == "save":
        picks = dict(p.split("=", 1) for p in a.pick)
        try:
            p, data = save(a.template, picks, a.default)
        except ValueError as e:
            print(f"誤り: {e}", file=sys.stderr)
            return 2
        print(f"書きました: {p}（{sum(c['asked'] for c in data['choices'].values())} 件を選んだ・次の build.py --pptx から当てる）")
    elif a.cmd == "summary":
        data = load(a.template)
        if data is None:
            print(f"誤り: 設定がありません（{config_path(a.template)}）", file=sys.stderr)
            return 2
        print(json.dumps(summary(data), ensure_ascii=False, indent=2))
    elif a.cmd == "check":
        state, lines = check(a.template, a.default)
        print("\n".join(lines) if lines else f"✓ {Path(a.template).name} の融合の設定はいまの作法と合っています")
        return 0 if state == "ok" else 1
    elif a.cmd == "sample":
        try:
            sample(a.template, a.deck, a.out)
        except ValueError as e:
            print(f"誤り: {e}", file=sys.stderr)
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
