"""ページの直接編集（資料の発表ビュー・確認ビュー）— 見ながら直す段（段 4・D5）。

部品の本体は同じフォルダの page_edit.js・page_edit.css（説明ページ・技術レポートと共通）。ここは資料用の設定を埋め込むだけ。
  クリック＝選ぶ・ドラッグ＝動かす（角で大きさ・そろう線）・ダブルクリック（スマホは長押し）＝文字を直す
  💬 付箋＝箱への指示（箱の外ならスライド全体）。「AI へ」か「メモ（自分用）」
  右上の「直し N」→「AI に送る」でまとめて 1 回送る（受け口が無い所では依頼文をコピー）

送る直しの形（どの環境でも同じ・build.py --apply がそのまま読む）:
  {"page": "<deck.json のパス>", "items": [
     {"kind": "edit",  "id": "t04a", "part": "name", "before": "旧", "after": "新"},
     {"kind": "place", "id": "t04a", "part": "name", "slide": "s04", "place": {"x": 9.1, "y": 28, "w": 36.4, "h": 24}},
     {"kind": "ask",   "id": "t04a", "part": "name", "slide": "s04", "text": "理由を 1 行足して"},
     {"kind": "ask",   "part": "slide", "slide": "s04", "text": "図を大きく"}]}
  part: name（ノードの name）／ title（スライドのタイトル）／ notes・lead・next_hint ／ caption ／ column-0…
  place はスライドに対する割合（%）。正本ではスライドの props.place に「<id>」か「<id>#<part>」で残す（DECK_FORMAT.md）

書き換えの元の文（before）は HTML の表示からではなく、ここで埋め込む正本の文から取る（表示の飾りが混ざらないように）。
"""
import json
import hashlib
from pathlib import Path

from deck_model import kind_of, props

HERE = Path(__file__).resolve().parent
EDIT_JS = (HERE / "page_edit.js").read_text(encoding="utf-8")
EDIT_CSS = (HERE / "page_edit.css").read_text(encoding="utf-8")
_JS_SAFE = EDIT_JS.replace("</", "<\\/")  # 差し込んだ JS の中の </script> で切れないように

KIND_JA = {"deck": "資料", "claim": "主張", "pillar": "柱", "evidence": "根拠", "point": "要素", "chapter": "章", "slide": "スライド", "text": "文", "figure": "図"}

APPLY = [
    "書き換え（edit）と位置（place）は**一字も変えずに**そのまま正本へ入れる: 下の JSON を `build.py <正本> --apply -` に渡す（before が今の正本と違えば止まるので、そのときは人に聞く）",
    "付箋（ask）は、その id の要素（id が無ければ slide のスライド全体）を text の指示どおりに直す。ほかの文と、人が直した文（props.human）は触らない",
    "ほかの文は直さない。`build.py <正本> --sync-views --pptx` まで 1 回で作り直して、変えた id を短く返す（PPTX は配信が viewer に置く）",
]


def source_texts(plan):
    """書き換えられる文の正本: {"<id>#<part>": 文}。"""
    src = {}
    for nid, n in plan["model"].nodes.items():
        k = kind_of(n)
        if k == "slide":
            src[f"{nid}#title"] = n.get("name", "")
            p = props(n)
            for k in ("notes", "lead", "next_hint"):
                if isinstance(p.get(k), str):
                    src[f"{nid}#{k}"] = p[k]
            for i, c in enumerate(p.get("columns") or []):
                if isinstance(c, str):
                    src[f"{nid}#column-{i}"] = c
        else:
            src[f"{nid}#name"] = n.get("name", "")
            if k == "figure" and isinstance(props(n).get("caption"), str):
                src[f"{nid}#caption"] = props(n)["caption"]
    return src


def slide_places(plan):
    """{スライドの id: props.place}（人が動かした位置。無いスライドは入れない）。"""
    out = {}
    for nid, n in plan["model"].nodes.items():
        if kind_of(n) == "slide" and isinstance(props(n).get("place"), dict) and props(n)["place"]:
            out[nid] = props(n)["place"]
    return out


def memo_tag(tool_link, to="idea", bg="", bottom=0):
    """手描きメモの入口（左下の ✏）の 1 行。図ツールと同じ場所の memo.js を読む。図ツールの場所（tool_link）が無ければ空。"""
    if not tool_link:
        return ""
    base = str(tool_link).split("?")[0]
    base = base[: base.rfind("/") + 1]
    q = lambda v: str(v).replace('"', "")
    return f'<script src="{q(base)}memo.js" data-to="{q(to)}"' + (f' data-bg="{q(bg)}"' if bg else "") + (f' data-bottom="{int(bottom)}"' if bottom else "") + "></script>"


def data_script(plan, deck_path, present=False):
    data = {
        "page": deck_path or "deck.json",
        "project": plan["project"].get("id", ""),
        "title": plan["deck"].get("name", ""),
        "src": source_texts(plan),
        "kinds": {nid: KIND_JA.get(kind_of(n), "") for nid, n in plan["model"].nodes.items()},
        "places": slide_places(plan),
        "frame": "section.slide",
        "present": bool(present),
        "kind": "page-edit",
        "apply": APPLY,
    }
    # 中身の指紋: 作り直して正本が変わると変わる（付箋を送った後に作り直されたかの印。時刻にしないのは、同じ正本から同じ HTML を作るため）
    data["rev"] = hashlib.sha1(json.dumps([data["src"], data["places"]], ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:12]
    js = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return f'<script type="application/json" id="tz-edit">{js}</script>'


# 発表ビューでは HUD（高さ 40px）があるので、一覧は上から出す（右上の道具と同じ側）
EDIT_PRESENT_CSS = """
.tz-panel{max-height:calc(100dvh - 110px)}
"""


# ── 手書きの HTML（技術レポートなど）へ同じ部品を差し込む ──
# 正本は HTML そのもの。読み込み時に直せる要素へ順に id を付け（設定の auto）、送る直しの before は表示の文になる。
AUTO = "h1, h2, h3, p, li, figcaption, td, th"
APPLY_HTML = [
    "正本はこの HTML そのもの。書き換え（edit）は、before の文を含む要素を正本の中で探し、その文を after にする（タグ・数式・リンクは残し、文字だけを変える）。見つからない・二つ以上あるときは人に聞く",
    "付箋（ask）は、before の文の要素（id が無ければ where の節か、ページ全体）を text の指示どおりに直す。数値は元の出典・コマンドから取り直し、作らない",
    "ほかの所は直さない。直したら `python3 tools/tazuna/docs/page_edit.py inject <この HTML> --page <この HTML のパス>` を流し直して、変えた所を短く返す",
]
_MARK = ("<!-- tz-edit -->", "<!-- /tz-edit -->")


def inject_html(text, page, title="", auto=AUTO, tool=""):
    """HTML の文字列に、編集の部品（設定・CSS・JS）を </body> の前へ差し込む。前に差し込んだ分は入れ替える（何度流しても同じ結果）。"""
    a, b = _MARK
    i, j = text.find(a), text.find(b)
    if i >= 0 and j > i:
        rest = text[j + len(b):]
        text = text[:i] + (rest[1:] if rest.startswith("\n") else rest)
    cfg = {"page": page, "project": page, "title": title, "auto": auto, "kind": "page-edit", "apply": APPLY_HTML}
    js = json.dumps(cfg, ensure_ascii=False).replace("</", "<\\/")
    block = (f'{a}<script type="application/json" id="tz-edit">{js}</script>'
             f'<style>{EDIT_CSS}</style><script>{_JS_SAFE}</script>{b}')
    if tool:   # 手描きメモの入口（左下の ✏）。図ツールの場所が分かるときだけ
        block = block[: -len(b)] + memo_tag(tool) + b
    k = text.rfind("</body>")
    return (text[:k] + block + "\n" + text[k:]) if k >= 0 else (text + block)


def main(argv=None):
    import argparse
    import re
    ap = argparse.ArgumentParser(description="手書きの HTML（技術レポートなど）にページの直接編集の部品を差し込む")
    ap.add_argument("cmd", choices=["inject"])
    ap.add_argument("html")
    ap.add_argument("--page", required=True, help="正本（この HTML）のリポジトリ内のパス。送った直しの宛先を決めるのに使う")
    ap.add_argument("--auto", default=AUTO, help="直せる要素の選び方（CSS セレクタ）")
    ap.add_argument("--tool", default="", help="図ツールの場所（このページから見た URL。例 ../../../tools/diagram_drawer/）。あれば左下に手描きメモの ✏ を出す")
    a = ap.parse_args(argv)
    p = Path(a.html)
    t = p.read_text(encoding="utf-8")
    m = re.search(r"<title>(.*?)</title>", t, re.S)
    p.write_text(inject_html(t, a.page, html_unescape(m.group(1).strip()) if m else "", a.auto, a.tool), encoding="utf-8")
    print(f"✓ 直接編集を差し込んだ: {p}")
    return 0


def html_unescape(s):
    import html
    return html.unescape(s)


if __name__ == "__main__":
    raise SystemExit(main())
