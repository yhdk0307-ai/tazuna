#!/usr/bin/env python3
"""回帰チェック — ビルダーを変えたとき、既存の資料の見た目が変わっていないかを確かめる。

使い方:
  python3 regress.py [deck.json …] [--base <git の版>] [--out <出力先>]
    deck を省くと見本（examples/sample_talk/deck.json）だけを比べる。
    --base の既定は origin/main（無ければ HEAD）。比べるのは「その版のビルダー」と「今の作業中のビルダー」で、
    deck.json はどちらも今のものを使う（変わったのがビルダーだけになるように）。

やること:
  1. git worktree で --base の版を一時フォルダに取り出す
  2. deck ごとに、前（--base のビルダー）と後（今のビルダー）で HTML と PPTX を作る（-o で一時フォルダへ。正本の隣には書かない）
  3. HTML: 発表ビューを 1 枚ずつ撮り（regress_shot.mjs・Playwright）、画素を比べる
  4. PPTX: 図形ごとに（名前・位置・大きさ・文字・大きさ・太字・書体・色）を表にして突き合わせる
     （PPTX を画像にする道具が無い環境でも比べられるように、図形の表で比べる）
  5. 前・後・差を並べた差分シート（<出力先>/index.html）を書く

終了コード: 0 = すべて同じ ／ 1 = 差がある（差分シートを人が見て、意図どおりなら PR の説明にそう書いて通す）
          2 = 引数・準備の誤り（git・node・Playwright が無いなど）
差は 1 画素でも「差」として数える（文字の滲みも拾う。許すかは人が差分シートで決める）。
"""
import argparse
import html
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SAMPLE = HERE / "examples" / "sample_talk" / "deck.json"


def sh(cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", **kw)


def git_root():
    return Path(sh(["git", "-C", str(HERE), "rev-parse", "--show-toplevel"]).stdout.strip())


def pick_base(ref):
    for r in ([ref] if ref else ["origin/main", "HEAD"]):
        try:
            sh(["git", "-C", str(HERE), "rev-parse", "--verify", "-q", r + "^{commit}"])
            return r
        except subprocess.CalledProcessError:
            continue
    raise SystemExit(f"regress: 版 {ref} が見つかりません")


def build(builder, deck, out):
    """builder（build.py）で deck を out へ作る。PPTX・Word が作れなければ HTML だけ。Word は --docx を知るビルダーだけ。"""
    out.mkdir(parents=True, exist_ok=True)
    extra = ["--docx"] if "--docx" in builder.read_text(encoding="utf-8") else []
    r = subprocess.run([sys.executable, str(builder), str(deck), "-o", str(out), "--pptx", *extra], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode not in (0, 3):
        raise SystemExit(f"regress: ビルドに失敗しました（{builder}）\n{r.stderr or r.stdout}")


def slide_count(present):
    return present.read_text(encoding="utf-8").count('<section class="slide')


def shoot(present, out):
    out.mkdir(parents=True, exist_ok=True)
    n = slide_count(present)
    r = subprocess.run(["node", str(HERE / "regress_shot.mjs"), str(present), str(out), str(n)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise SystemExit(f"regress: 撮影に失敗しました\n{r.stderr or r.stdout}")
    return sorted(out.glob("*.png"))


def image_diff(a, b, out):
    """違う画素の割合（0〜1）。違えば out に差の画像（違う所を赤）を書く。"""
    from PIL import Image, ImageChops
    ia, ib = Image.open(a).convert("RGB"), Image.open(b).convert("RGB")
    if ia.size != ib.size:
        ib = ib.resize(ia.size)
    d = ImageChops.difference(ia, ib).convert("L").point(lambda v: 255 if v else 0)
    hist = d.histogram()
    ratio = hist[255] / (ia.size[0] * ia.size[1])
    if ratio:
        base = ImageChops.blend(ia, Image.new("RGB", ia.size, "white"), 0.7)
        base.paste(Image.new("RGB", ia.size, (220, 30, 30)), mask=d)
        base.save(out)
    return ratio


def pptx_table(path):
    """{(枚目, 図形の名前): {属性}}。同じ名前が 1 枚に複数あれば #2, #3 … を付ける。"""
    from pptx import Presentation
    rows = {}
    for i, sl in enumerate(Presentation(path).slides, 1):
        seen = {}
        for sh_ in sl.shapes:
            k = sh_.name
            seen[k] = seen.get(k, 0) + 1
            if seen[k] > 1:
                k = f"{k}#{seen[k]}"
            a = {"pos": [sh_.left, sh_.top, sh_.width, sh_.height]}
            if sh_.has_text_frame:
                a["text"] = sh_.text_frame.text
                runs = [r for p in sh_.text_frame.paragraphs for r in p.runs]
                a["font"] = [[r.font.size.pt if r.font.size else None, r.font.bold, r.font.name] for r in runs]
            try:
                if sh_.fill.type == 1:
                    c = sh_.fill.fore_color
                    a["fill"] = str(c.rgb) if c.type == 1 else f"theme:{c.theme_color}:{c.brightness}"
            except (AttributeError, TypeError, ValueError):
                pass
            rows[(i, k)] = a
    return rows


def pptx_diff(a, b):
    """[(枚目, 図形, 何が, 前, 後)]"""
    ta, tb = pptx_table(a), pptx_table(b)
    out = []
    for k in sorted(set(ta) | set(tb), key=lambda x: (x[0], x[1])):
        if k not in ta:
            out.append((k[0], k[1], "増えた", "", ""))
        elif k not in tb:
            out.append((k[0], k[1], "消えた", "", ""))
        else:
            for f in sorted(set(ta[k]) | set(tb[k])):
                if ta[k].get(f) != tb[k].get(f):
                    out.append((k[0], k[1], f, json.dumps(ta[k].get(f), ensure_ascii=False), json.dumps(tb[k].get(f), ensure_ascii=False)))
    return out


def docx_table(path):
    """[(書式の名前, 文字)]。段落と表の中の文字を上から順に。図は「[図]」・式は「[式] …」として並べる。"""
    from docx import Document
    m = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
    w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    rows = []
    for p in Document(path).element.body.iter(w + "p"):
        style = p.find(f"{w}pPr/{w}pStyle")
        name = style.get(w + "val") if style is not None else "Normal"
        text = "".join(t.text or "" for t in p.iter(w + "t"))
        math = "".join(t.text or "" for t in p.iter(m + "t"))
        if math:
            text += f" [式] {math}"
        if any(True for _ in p.iter("{http://schemas.openxmlformats.org/drawingml/2006/main}blip")):
            text += " [図]"
        rows.append((name, text))
    return rows


def docx_diff(a, b):
    """[(段落の番号, 何が, 前, 後)]。段落の並びを difflib で突き合わせる。"""
    import difflib
    ta, tb = docx_table(a), docx_table(b)
    out = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=ta, b=tb, autojunk=False).get_opcodes():
        if op == "equal":
            continue
        for k in range(max(i2 - i1, j2 - j1)):
            x = ta[i1 + k] if i1 + k < i2 else None
            y = tb[j1 + k] if j1 + k < j2 else None
            what = "増えた" if x is None else "消えた" if y is None else "変わった"
            out.append((j1 + k + 1 if y else i1 + k + 1, what, " ".join(x) if x else "", " ".join(y) if y else ""))
    return out


def compare(deck, base_builder, head_builder, work, report):
    name = deck.parent.name
    before, after = work / name / "before", work / name / "after"
    build(base_builder, deck, before)
    build(head_builder, deck, after)
    sb = shoot(before / "present.html", work / name / "shot_before")
    sa = shoot(after / "present.html", work / name / "shot_after")
    res = {"name": name, "slides": max(len(sb), len(sa)), "html": [], "pptx": [], "docx": []}
    img = report / name
    img.mkdir(parents=True, exist_ok=True)
    for k in range(res["slides"]):
        a = sb[k] if k < len(sb) else None
        b = sa[k] if k < len(sa) else None
        if not a or not b:
            res["html"].append({"no": k + 1, "ratio": 1.0, "note": "枚数が違う"})
            continue
        ratio = image_diff(a, b, img / f"{k + 1:02d}_diff.png")
        if ratio:
            shutil.copy(a, img / f"{k + 1:02d}_before.png")
            shutil.copy(b, img / f"{k + 1:02d}_after.png")
            res["html"].append({"no": k + 1, "ratio": ratio})
    pa, pb = before / "deck.pptx", after / "deck.pptx"
    if pa.exists() and pb.exists():
        res["pptx"] = pptx_diff(pa, pb)
    else:
        res["pptx_note"] = "PPTX が片方しかない（python-pptx が無い・テンプレートが読めない）ので比べていない"
    da, db = before / "deck.docx", after / "deck.docx"
    if da.exists() and db.exists():
        res["docx"] = docx_diff(da, db)
    elif db.exists():
        res["docx_note"] = "Word は前のビルダーに無いので比べていない（新しく出る）"
    return res


def write_report(results, report, base):
    e = html.escape
    parts = [f"<!doctype html><meta charset='utf-8'><title>回帰チェック</title>"
             "<style>body{font:14px/1.6 sans-serif;margin:16px;color:#111}h2{margin-top:28px}"
             ".row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:8px 0 20px}"
             ".row img{width:100%;border:1px solid #ddd}.ok{color:#2b7a3d}.ng{color:#9F2F2D}"
             "table{border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:3px 8px;text-align:left;vertical-align:top;font-size:12px}</style>",
             f"<h1>回帰チェック</h1><p>前 = {e(base)} のビルダー ／ 後 = 今の作業中のビルダー（deck.json はどちらも今のもの）。"
             "差があれば、意図どおりかを見て PR の説明に書く。</p>"]
    for r in results:
        nh, npx, nd = len(r["html"]), len(r["pptx"]), len(r["docx"])
        cls = "ok" if not nh and not npx and not nd else "ng"
        parts.append(f"<h2>{e(r['name'])} <span class='{cls}'>HTML 差 {nh} 枚 ・ PPTX 差 {npx} 件 ・ Word 差 {nd} 段落</span></h2>")
        for h in r["html"]:
            no = f"{h['no']:02d}"
            if h.get("note"):
                parts.append(f"<p class='ng'>{h['no']} 枚目: {e(h['note'])}</p>")
                continue
            parts.append(f"<p>{h['no']} 枚目 — 違う画素 {h['ratio'] * 100:.2f}%（前 ／ 後 ／ 差＝赤）</p><div class='row'>"
                         f"<img src='{e(r['name'])}/{no}_before.png'><img src='{e(r['name'])}/{no}_after.png'><img src='{e(r['name'])}/{no}_diff.png'></div>")
        if r.get("pptx_note"):
            parts.append(f"<p>{e(r['pptx_note'])}</p>")
        if r["pptx"]:
            parts.append("<table><tr><th>枚目</th><th>図形</th><th>何が</th><th>前</th><th>後</th></tr>"
                         + "".join(f"<tr><td>{s}</td><td>{e(n)}</td><td>{e(f)}</td><td>{e(a)}</td><td>{e(b)}</td></tr>" for s, n, f, a, b in r["pptx"])
                         + "</table>")
        if r.get("docx_note"):
            parts.append(f"<p>{e(r['docx_note'])}</p>")
        if r["docx"]:
            parts.append("<table><tr><th>段落</th><th>何が</th><th>前</th><th>後</th></tr>"
                         + "".join(f"<tr><td>{n}</td><td>{e(f)}</td><td>{e(a)}</td><td>{e(b)}</td></tr>" for n, f, a, b in r["docx"])
                         + "</table>")
    (report / "index.html").write_text("\n".join(parts), encoding="utf-8")


def main(argv=None):
    ap = argparse.ArgumentParser(description="ビルダーを変えた前後で、既存の資料の見た目（HTML の画素・PPTX の図形）を比べる")
    ap.add_argument("decks", nargs="*", help="比べる deck.json（既定: 見本）")
    ap.add_argument("--base", help="前とする git の版（既定: origin/main、無ければ HEAD）")
    ap.add_argument("--out", default="regress_out", help="差分シートの出力先（既定: ./regress_out）")
    a = ap.parse_args(argv)
    decks = [Path(d).resolve() for d in a.decks] or [SAMPLE]
    for d in decks:
        if not d.is_file():
            print(f"regress: {d} がありません", file=sys.stderr)
            return 2
    for tool in ("git", "node"):
        if not shutil.which(tool):
            print(f"regress: {tool} が要ります", file=sys.stderr)
            return 2
    root, base = git_root(), pick_base(a.base)
    rel = HERE.relative_to(root)
    report = Path(a.out).resolve()
    if report.exists():
        shutil.rmtree(report)
    report.mkdir(parents=True)
    with tempfile.TemporaryDirectory(prefix="tazuna-regress-") as tmp:
        tmp = Path(tmp)
        wt = tmp / "base"
        sh(["git", "-C", str(root), "worktree", "add", "--detach", "-q", str(wt), base])
        try:
            base_builder = wt / rel / "build.py"
            if not base_builder.exists():
                print(f"regress: {base} に build.py がありません", file=sys.stderr)
                return 2
            results = [compare(d, base_builder, HERE / "build.py", tmp / "work", report) for d in decks]
        finally:
            subprocess.run(["git", "-C", str(root), "worktree", "remove", "--force", str(wt)], capture_output=True)
    write_report(results, report, base)
    same = True
    for r in results:
        nh, npx, nd = len(r["html"]), len(r["pptx"]), len(r["docx"])
        same = same and not nh and not npx and not nd
        mark = "✓" if not nh and not npx and not nd else "△"
        notes = "・".join(r[k] for k in ("pptx_note", "docx_note") if r.get(k))
        print(f"{mark} {r['name']}  {r['slides']} 枚  HTML 差 {nh} 枚 ・ PPTX 差 {npx} 件 ・ Word 差 {nd} 段落" + (f"（{notes}）" if notes else ""))
        for h in r["html"]:
            print(f"    HTML {h['no']} 枚目: " + (h.get("note") or f"違う画素 {h['ratio'] * 100:.2f}%"))
        for s, n, f, _, _ in r["pptx"][:20]:
            print(f"    PPTX {s} 枚目 {n}: {f}")
        if len(r["pptx"]) > 20:
            print(f"    PPTX ほか {len(r['pptx']) - 20} 件（差分シートを見る）")
        for n, f, _, b in r["docx"][:20]:
            print(f"    Word {n} 段落目: {f} {b[:40]}")
    print(f"差分シート: {report / 'index.html'}")
    return 0 if same else 1


if __name__ == "__main__":
    sys.exit(main())
