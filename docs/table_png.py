"""論文調の表（三線表）を画像にする。

上下に太い黒線・見出しの下に細い黒線だけ。塗り・縦線なし。数値の列は右寄せ。
Great Tables（MIT・posit。pip install great_tables pandas）で HTML に組み、Playwright（node）で PNG に撮る。

    python3 table_png.py table.json out.png

table.json: {"columns": ["項目", "値"], "rows": [["a", "1 kW"]], "right": ["値"], "bold_row": 0, "width": 1000, "font_px": 26}
"""
import json, subprocess, sys, tempfile
from pathlib import Path

FONTS = ["IPAPGothic", "Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic", "Meiryo", "sans-serif"]


def booktabs_html(spec):
    import pandas as pd
    from great_tables import GT, style, loc
    df = pd.DataFrame(spec["rows"], columns=spec["columns"])
    rule = lambda w: {"style": "solid", "width": w, "color": "#000"}
    opts = dict(table_font_names=FONTS, table_font_size=f"{spec.get('font_px', 26)}px", 
                column_labels_border_top_style="none", table_body_hlines_style="none", table_body_vlines_style="none",
                table_body_border_bottom_style="none", heading_border_bottom_style="none",
                column_labels_font_weight="bold", data_row_padding="14px", column_labels_padding="12px")
    for part, w in (("table_border_top", "3px"), ("table_border_bottom", "3px"), ("column_labels_border_bottom", "1.5px"), ("table_body_border_top", "1.5px")):
        for k, v in rule(w).items():
            opts[f"{part}_{k}"] = v
    g = GT(df).tab_options(**opts).cols_align("left")
    if spec.get("right"):
        g = g.cols_align("right", columns=spec["right"])
    if spec.get("bold_row") is not None:
        g = g.tab_style(style.text(weight="bold"), loc.body(rows=[spec["bold_row"]]))
    return '<html><head><style>td,th{white-space:nowrap}td:not(:first-child),th:not(:first-child){padding-left:40px!important}</style></head><body style="margin:0;background:#fff">' + g.as_raw_html() + "</body></html>"


def shoot(html, out, width):
    with tempfile.TemporaryDirectory() as t:
        p = Path(t) / "t.html"; p.write_text(html, encoding="utf-8")
        js = ("const {chromium}=require('playwright');(async()=>{const b=await chromium.launch();"
              f"const pg=await b.newPage({{deviceScaleFactor:2,viewport:{{width:{width + 40},height:800}}}});"
              f"await pg.goto({json.dumps(p.as_uri())});await (await pg.$('table')).screenshot({{path:{json.dumps(str(Path(out).resolve()))}}});await b.close();}})();")
        subprocess.run(["node", "-e", js], check=True, cwd=t)


def main(argv):
    if len(argv) != 3:
        print(__doc__); return 2
    spec = json.loads(Path(argv[1]).read_text(encoding="utf-8"))
    shoot(booktabs_html(spec), argv[2], spec.get("width", 1000))
    print(f"書きました: {argv[2]}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
