#!/usr/bin/env python3
"""deck.json（正本）→ HTML の 3 ビュー（発表・確認・一覧）。標準ライブラリだけで動く。

使い方:
  python3 build.py <deck.json> [-o 出力先]        # 既定の出力先: <deck のフォルダ>/interactive/
  python3 build.py <deck.json> --sync-views      # 先に deck.json の図（構成ツリー・ストーリーボード）を graph から作り直す
  python3 build.py <deck.json> --check           # 検査と警告だけ（HTML を書かない）
  python3 build.py <deck.json> --final           # 未確定の印（[要確認: …]）が残っていれば書かずに終了コード 5（「これで出す」とき）
  python3 build.py <deck.json> --pptx            # HTML に加えて deck.pptx も書く（python-pptx が要る・docs/PPTX.md）
  python3 build.py <deck.json> --docx            # HTML に加えて論文調の deck.docx も書く（python-docx が要る・docs/DOCX.md）
  python3 build.py --inspect-template <file>     # テンプレートのレイアウトとプレースホルダーを JSON で出す（対応表を書く材料）
  python3 build.py <deck.json> --apply <file|->  # 指摘リスト（確認ビューの 🤖）の書き換えをそのまま入れて作り直す（段 4）

終了コード: 0 = 書いた（警告があっても 0。警告は止めない）／ 1 = 形の誤り（書かない）／ 2 = 引数・ファイルの誤り
          3 = PPTX・Word を書けない（python-pptx / python-docx が無い・テンプレートが読めない。HTML は書いてある）
          4 = --apply を断った（before が今の正本と違う・id が無いなど。deck.json は書いていない）
          5 = --final で未確定の印（[要確認: …] / [TODO: …]・警告 W_TODO）が残っている（何も書いていない）
--final は「これで出す」ときの付け方。未確定の印が 1 つでも残っていれば書かずに 5 で止める（通常のビルドは警告だけで書く）。
PPTX のテンプレートの選び方（先に見つかったもの）: --template ＞ 環境変数 TAZUNA_PPTX_TEMPLATE ＞ 設定の pptx_template ＞ 見本（架空）。~ は展開する。
見た目は tazuna.config.json（deck のフォルダから上へ探す）の theme で上書きできる。--config / --no-config で指定・無効化。
PPTX のテンプレートと対応表は同じ設定の pptx_template / pptx_layouts。python-pptx は --pptx のときだけ読む。
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import apply_feedback  # noqa: E402
import card_refs  # noqa: E402
import deck_model  # noqa: E402
import deck_views  # noqa: E402
import render_html  # noqa: E402

CONFIG_NAME = "tazuna.config.json"
CONFIG_KEYS = ("theme", "layout", "pptx_template", "pptx_layouts", "respect_template_fonts", "delivery", "docx_template", "docx_font",
               "repo_map")  # repo_map は repo-map 部品の設定（ここでは読まない）


def find_config(start):
    """deck のフォルダから上へ tazuna.config.json を探す。リポジトリの根（.git のある所）で止める。"""
    d = Path(start).resolve()
    while True:
        p = d / CONFIG_NAME
        if p.is_file():
            return p
        if (d / ".git").exists() or d.parent == d:
            return None
        d = d.parent


def load_theme(config_path, notes, type_theme=None):
    """見た目: 既定 → 種類の型の theme（types/<doc_type>.json）→ tazuna.config.json の theme の順に上書きする。"""
    theme = json.loads(json.dumps(render_html.DEFAULT_THEME))
    for group in ("colors", "fonts", "type_scale"):
        for k, v in ((type_theme or {}).get(group) or {}).items():
            if k in theme[group]:
                theme[group][k] = v
    if not config_path:
        return theme
    cfg = deck_model.load_json(config_path)
    for k in cfg:
        if k not in CONFIG_KEYS and not k.startswith("_"):
            notes.append(f"{CONFIG_NAME}: 知らないキー '{k}' は無視します（使えるキー: {', '.join(CONFIG_KEYS)}）")
    t = cfg.get("theme") or {}
    for group in ("colors", "fonts"):
        for k, v in (t.get(group) or {}).items():
            if k in theme[group] and isinstance(v, str):
                theme[group][k] = v
            else:
                notes.append(f"{CONFIG_NAME}: theme.{group}.{k} は使えません（使えるキー: {', '.join(theme[group])}）")
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)  # noqa: E731
    for k, v in (t.get("type_scale") or {}).items():
        if k in theme["type_scale"] and num(v) and 6 <= v <= 96:
            theme["type_scale"][k] = v
        else:
            notes.append(f"{CONFIG_NAME}: theme.type_scale.{k} は使えません（キー: {', '.join(theme['type_scale'])}・6〜96 pt）")
    for k, v in (cfg.get("layout") or {}).items():
        if k in ("figure_text_ratio", "figure_text_ratio_text") and num(v) and 0.3 <= v <= 0.85:
            theme["layout"][k] = v
        elif not k.startswith("_"):
            notes.append(f"{CONFIG_NAME}: layout.{k} は使えません（figure_text_ratio・figure_text_ratio_text: 0.3〜0.85）")
    return theme


TEMPLATE_ENV = "TAZUNA_PPTX_TEMPLATE"
DOCX_TEMPLATE_ENV = "TAZUNA_DOCX_TEMPLATE"
DOCX_FONT_ENV = "TAZUNA_DOCX_FONT"
SAMPLE_TEMPLATE_WARNING = ("見本テンプレート（架空）で作っています。会社のテンプレートは tazuna.config.json の pptx_template か"
                           f"環境変数 {TEMPLATE_ENV} で指定（テンプレートはリポジトリに入れない）")


def resolve_template(config_path, template=None, env=None):
    """PPTX のテンプレートを決める。優先順: 引数 --template ＞ 環境変数 TAZUNA_PPTX_TEMPLATE ＞ 設定の pptx_template ＞ 見本。
    ~ は展開する。引数・環境変数の相対パスは今いる所から、設定のは設定ファイルのフォルダから。
    戻り値 (パス or None（= 見本）, 出どころ '引数' / '環境変数' / '設定' / '見本')。"""
    env = os.environ if env is None else env
    cfg = deck_model.load_json(config_path) if config_path else {}
    for src, val in (("引数", template), ("環境変数", env.get(TEMPLATE_ENV)), ("設定", cfg.get("pptx_template"))):
        if not val or not str(val).strip():
            continue
        p = Path(os.path.expanduser(str(val).strip()))
        if src == "設定" and config_path and not p.is_absolute():
            p = Path(config_path).parent / p
        return str(p.resolve() if src == "設定" else p), src
    return None, "見本"


def pptx_settings(config_path, template=None, env=None):
    """設定からテンプレートのパスと対応表（pptx_layouts）を取り出す。テンプレートの決め方は resolve_template。"""
    cfg = deck_model.load_json(config_path) if config_path else {}
    tpl, _ = resolve_template(config_path, template, env)
    layouts = cfg.get("pptx_layouts") if isinstance(cfg.get("pptx_layouts"), dict) else None
    return tpl, layouts


def docx_template(config_path, env=None):
    """Word のテンプレート（.dotx/.docx）。環境変数 TAZUNA_DOCX_TEMPLATE ＞ 設定の docx_template ＞ 無し（見本の書式）。"""
    env = os.environ if env is None else env
    cfg = deck_model.load_json(config_path) if config_path else {}
    for src, val in (("環境変数", env.get(DOCX_TEMPLATE_ENV)), ("設定", cfg.get("docx_template"))):
        if val and str(val).strip():
            p = Path(os.path.expanduser(str(val).strip()))
            if src == "設定" and config_path and not p.is_absolute():
                p = Path(config_path).parent / p
            return p, src
    return None, "見本"


def docx_font(config_path, env=None):
    """Word の本文の書体。環境変数 TAZUNA_DOCX_FONT ＞ 設定の docx_font ＞ mincho（本文明朝・見出しゴシック）。gothic で全部ゴシック。"""
    env = os.environ if env is None else env
    cfg = deck_model.load_json(config_path) if config_path else {}
    for val in (env.get(DOCX_FONT_ENV), cfg.get("docx_font")):
        if val and str(val).strip():
            return str(val).strip()
    return "mincho"


def shoot_parts(plan, out, log):
    """部品の図（表・グラフなど。HTML がその場で描くもの）を、確認ビューから PNG に撮る（figure_shots.mjs）。
    戻り値 {図の id: PNG のパス}。node・playwright・Chromium が無ければ空（Word には枠と図番号だけ置く）。"""
    import shutil
    import subprocess
    import part_draw
    import render_docx
    ids = []
    figs = [f for s in plan["slides"] for f in s["figures"]] + \
           [x for a in plan["appendix"] for x in a["items"] if deck_model.props(x).get("kind") == "figure"]
    for f in figs:
        p = deck_model.props(f)
        if f["id"] in (plan.get("figure_images") or {}) or f["id"] in ids:
            continue
        if part_draw.can_draw(p) and not part_draw.problems(p["part"], p["data"]) and not render_docx.is_native_table(f):
            ids.append(f["id"])
    if not ids:
        return {}
    node = shutil.which("node")
    if not node:
        log("警告: node が無いので部品の図を撮れません（Word には枠と図番号だけ置きます）")
        return {}
    import tempfile
    dest = Path(tempfile.mkdtemp(prefix="tazuna_docx_"))   # 中間物は interactive/（配る場所）に置かない
    r = subprocess.run([node, str(Path(__file__).resolve().parent / "figure_shots.mjs"), str(Path(out) / "review.html"), str(dest), *ids],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        log(f"警告: 部品の図を撮れませんでした（{(r.stderr or '').strip()[:200]}）。Word には枠と図番号だけ置きます")
        return {}
    return {i: dest / f"{i}.png" for i in (r.stdout or "").split() if (dest / f"{i}.png").is_file()}


def write_docx(plan, deck_path, out, cfg_path, log):
    """論文調の Word を書く。python-docx はここで初めて読む。戻り値 (終了コード, パス or None)。"""
    import render_docx
    tpl, src = docx_template(cfg_path)
    if tpl is not None and not tpl.is_file():
        log(f"誤り: Word のテンプレートがありません: {tpl}（{src}）")
        return 3, None
    images = {k: Path(out) / v for k, v in (plan.get("figure_images") or {}).items()}
    try:
        render_docx.require()
        images.update(shoot_parts(plan, out, log))
        font = docx_font(cfg_path)
        if font not in render_docx.FONTS:
            log(f"警告: docx_font は {list(render_docx.FONTS)} のどちらかです（いま: {font!r}）。mincho で書きます")
        path = render_docx.build_docx(plan, Path(out) / "deck.docx", images=images, template=tpl, font=font)
    except render_docx.DocxUnavailable as e:
        log(f"誤り: {e}")
        return 3, None
    log(f"書きました: {path}（論文調・図 {len(render_docx.figure_number_plan(plan))}・表 {len(render_docx.figure_number_plan(plan, tables=True))}・テンプレート: {tpl.name if tpl else '見本の書式'}）")
    return 0, path


def write_pptx(plan, deck_path, out, cfg_path, template, log, theme=None, fuse=None):
    """PPTX を書く。python-pptx はここで初めて読む（HTML だけなら要らない）。戻り値 (終了コード, パス or None)。"""
    import render_pptx  # 標準ライブラリだけで読める（python-pptx は中で確かめる）
    try:
        tpl, layouts = pptx_settings(cfg_path, template)
        _, tpl_src = resolve_template(cfg_path, template)
        if tpl is None:
            log(f"警告: {SAMPLE_TEMPLATE_WARNING}")
        respect = bool(cfg_path and deck_model.load_json(cfg_path).get("respect_template_fonts"))
        side = None
        if fuse is None and tpl is not None:   # 会社のテンプレート: 融合の設定（隣の <名前>.fuse.json）を当てる。無い・古いは知らせる
            import fuse as fuse_mod
            state, lines = fuse_mod.check(tpl)
            for ln in lines:
                log(f"注意: {ln}")
            fuse = fuse_mod.load(tpl)   # 無いときは今までどおり（勝手に見た目を変えない。人が save してから当てる）
            if fuse:
                log(f"融合の設定を当てます: {fuse_mod.config_path(tpl).name}（{fuse.get('decided', '')}）")
        if fuse:
            import fuse as fuse_mod
            theme, side = fuse_mod.apply(theme, fuse)
            respect = False   # 書体は設定で決めた（会社を選んだなら会社の書体名が入っている）
        path, _mapping, notes = render_pptx.build_pptx(plan, out / "deck.pptx", template=tpl, layouts_cfg=layouts,
                                                       deck_dir=deck_path.parent, log=log, theme=theme,
                                                       respect_template_fonts=respect, side_in=side)
    except render_pptx.PptxUnavailable as e:
        log(f"誤り: {e}")
        return 3, None
    for n in notes:
        log(f"注意: {n}")
    log(f"書きました: {path}（テンプレート: {Path(tpl).name if tpl else '見本 sample_template.pptx'}・指定の出どころ: {tpl_src}）")
    return 0, path


def deck_label(deck_path):
    """依頼文に書く deck.json のパス。リポジトリの根（.git のある所）からの相対、無ければ今いる所からの相対。"""
    p = Path(deck_path).resolve()
    d = p.parent
    while True:
        if (d / ".git").exists():
            return p.relative_to(d).as_posix()
        if d.parent == d:
            break
        d = d.parent
    return Path(os.path.relpath(p)).as_posix()


def apply(deck_path, feedback_text, log=print, **build_kw):
    """--apply: 指摘リスト（または図ツールの差分）を deck.json に入れ、作り直す。
    戻り値 (終了コード, 結果 dict)。合わないものが 1 件でもあれば何も書かずに 4。"""
    deck_path = Path(deck_path)
    raw = deck_model.load_json(deck_path)
    result = {"applied": [], "comments": [], "manual": []}
    try:
        fb = apply_feedback.parse_feedback(feedback_text)
        named = fb.get("page") or fb.get("deck") or fb.get("source")
        if named and Path(str(named)).name != deck_path.name:
            log(f"注意: 指摘リストの正本は {named} です（いま入れる先: {deck_path}）")
        if isinstance(fb.get("items"), list):
            result["applied"], result["comments"] = apply_feedback.apply_items(raw, fb["items"])
        if isinstance(fb.get("changes"), list):
            done, result["manual"] = apply_feedback.apply_changes(raw, fb["changes"])
            result["applied"] += done
    except apply_feedback.ApplyError as e:
        for p in e.problems:
            log(f"断りました: {p}")
        log(f"{len(e.problems)} 件が合わないので deck.json は書いていません（今の正本を確かめて、人に聞いてください）")
        return 4, result
    tz = (raw.get("project") or {}).get("tazuna") or {}
    errors, _ = deck_model.validate(raw, deck_model.load_type(tz.get("doc_type")))
    if errors:
        for e in errors:
            log(f"誤り: {e}")
        log("入れると形が壊れるので deck.json は書いていません")
        return 1, result
    if result["applied"]:
        deck_path.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for a in result["applied"]:
        log(f"反映: {a}")
    log(f"書き換え {len(result['applied'])} 件を {deck_path} に入れました" if result["applied"] else "書き換えはありませんでした（deck.json はそのまま）")
    for c in result["comments"]:
        if c.get("kind") == "regen":
            log(f"作り直しの依頼（その部分だけ指示どおりに直す。ほかと、人が直した文は触らない）: [{c.get('id')}/{c.get('part', 'name')}]"
                + (f" {c.get('where')}" if c.get("where") else "") + f" {json.dumps(c.get('instruction', ''), ensure_ascii=False)}")
            continue
        if c.get("kind") == "ask":
            log(f"付箋（AI がその所を指示どおりに直す。ほかと、人が直した文は触らない）: [{c.get('id') or c.get('slide')}/{c.get('part', 'name')}]"
                + (f" {c.get('where')}" if c.get("where") else "") + f" {json.dumps(c.get('text', ''), ensure_ascii=False)}")
            continue
        log(f"指摘（正本には入れていません。提案にするか返答で答える）: [{c.get('id')}/{c.get('part', 'name')}]"
            + (f" {c.get('where')}" if c.get("where") else "") + f" {json.dumps(c.get('comment', ''), ensure_ascii=False)}")
    for m in result["manual"]:
        log(f"手で入れるもの（DECK_FORMAT.md に沿って AI が入れる）: {json.dumps(m, ensure_ascii=False)}")
    build_kw.setdefault("sync_views", True)
    code, _, _ = build(deck_path, log=log, **build_kw)
    return code, result


def copy_figure_images(plan, deck_dir, out):
    """図の画像（deck_model.figure_image の探し方）を <out>/figures/<図の id><拡張子> へ写し、
    {図の id: 出力先からの相対パス} を返す。静的ホストで interactive/ だけ配っても見えるようにする。"""
    import shutil
    found, seen = {}, set()
    nodes = [s["figures"] for s in plan["slides"]] + [[x for x in a["items"] if deck_model.props(x).get("kind") == "figure"] for a in plan["appendix"]]
    for figs in nodes:
        for f in figs:
            if f["id"] in seen:
                continue
            seen.add(f["id"])
            srcs = [(f["id"], f["id"], deck_model.figure_image(f, deck_dir))]
            # 追加の画像（図の下・重ねる小さな図・クリックで重ねる画像）は「<図の id>:<鍵>」で引く
            srcs += [(f"{f['id']}:{k}", f"{f['id']}-{k}", Path(deck_dir) / r) for k, r in deck_model.extra_images(f)]
            for key, stem, src in srcs:
                if src is None or not Path(src).is_file():
                    continue
                rel = f"figures/{stem}{src.suffix.lower()}"
                dst = Path(out) / rel
                data = src.read_bytes()
                if not dst.is_file() or dst.read_bytes() != data:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes(data)
                found[key] = rel
    return found


def log_warnings(plan, log):
    """段・警告の件数・警告を優先度順に出す（--check も通常のビルドも同じ）。"""
    label = deck_model.stage_label(plan.get("stage"))
    if label:
        log(f"現在の段: {label}")
    ws = plan["warnings"]
    if ws:
        log(f"警告 {deck_model.count_levels(ws)}")
    for w in ws:
        where = f" ({plan['no_of'][w['slide']]} 枚目)" if w.get("slide") in plan["no_of"] else ""
        log(f"警告 [{w['level']}] {w['code']} [{w['id']}]{where} {w['msg']}")


def build(deck_path, out_dir=None, config="auto", sync_views=False, check_only=False, log=print,
          pptx=False, template=None, final=False, tool_link=None, back_link=None, back_label=None, docx=False, handout=False, set_path=None,
          fuse=None, mark_cards=None):
    """ビルドの本体（テストからも呼ぶ）。戻り値 (終了コード, plan or None, 書いたファイルの一覧)。
    pptx=True で deck.pptx も書く。template はテンプレートのパス（環境変数・設定の pptx_template より優先）。
    fuse は融合の設定（dict。fuse.py の見本が渡す）。None ならテンプレートの隣の <名前>.fuse.json を探す。
    final=True なら未確定の印（W_TODO）が 1 つでも残っているとき何も書かずに 5 を返す。"""
    deck_path = Path(deck_path)
    raw = deck_model.load_json(deck_path)
    tz = (raw.get("project") or {}).get("tazuna") or {}
    try:
        typedef = deck_model.load_type(tz.get("doc_type"))
    except FileNotFoundError as e:
        log(f"誤り: {e}")
        return 1, None, []
    errors, notes = deck_model.validate(raw, typedef)
    for e in errors:
        log(f"誤り: {e}")
    if errors:
        log(f"形の誤りが {len(errors)} 件あるので書きません")
        return 1, None, []
    if sync_views and not check_only:
        deck_views.sync_views(raw, typedef)
        deck_path.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        log(f"図を作り直しました: {deck_path}（logic_tree / storyboard）")
        notes = [n for n in notes if "diagrams" not in n]
    plan = deck_model.plan(raw, typedef)
    out = Path(out_dir) if out_dir else deck_path.parent / "interactive"
    if card_refs.has_refs(raw):   # 元のカード（props.cards）: 常駐レポートの索引 cards.json を読み、「元 ▸」と「元が変わった」を出す
        import case_set
        sp0 = case_set.find(deck_path, set_path)
        if mark_cards is not None and not check_only:   # いまのカードを資料に写し終えた印（cards_seen）を付ける
            n_marked = card_refs.mark(raw, out, sp0, set(mark_cards) or None)
            deck_path.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            log(f"元のカードの印を付けました: {n_marked} 件（{deck_path}）")
        plan["cards"], cw = card_refs.resolve(raw, out, sp0)
        nodes = plan["model"].nodes

        def slide_id(nid):
            while nid is not None and deck_model.kind_of(nodes[nid]) != "slide":
                nid = plan["model"].parent.get(nid)
            return nid
        for code, nid, msg in cw:
            plan["warnings"].append({"code": code, "id": nid, "slide": slide_id(nid), "msg": msg, "level": deck_model.warning_level(typedef, code)})
        plan["warnings"].sort(key=lambda w: deck_model.LEVELS.index(w["level"]) if w["level"] in deck_model.LEVELS else len(deck_model.LEVELS))
    elif mark_cards is not None:
        log("元のカード（props.cards）を持つ箱がありません。印は付けていません")
    for n in notes:
        log(f"注意: {n}")
    log_warnings(plan, log)
    todos = [w for w in plan["warnings"] if w["code"] == "W_TODO"]
    if final and todos:
        log(f"誤り: --final ですが未確定の印が {len(todos)} 件残っています。人に確認して印を外してから作ってください（何も書いていません）")
        return 5, plan, []
    if todos and pptx and not check_only:
        log(f"警告: 未確定の印 {len(todos)} 件が PPTX の文にそのまま入ります（出す前に必ず解消。--final で止められます）")
    if check_only:
        return 0, plan, []
    cfg_path = None if config is None else (Path(config) if config != "auto" else find_config(deck_path.parent))
    cfg_notes = []
    theme = load_theme(cfg_path, cfg_notes, typedef.get("theme"))
    for n in cfg_notes:
        log(f"注意: {n}")
    out.mkdir(parents=True, exist_ok=True)
    written = []
    plan["figure_images"] = copy_figure_images(plan, deck_path.parent, out)
    plan["deck_dir"] = deck_path.parent   # 図の並べ方（deck_model.figure_flow）が画像の縦横比を読む
    if back_link:   # 各ビューの左ペインのいちばん上の「← 1 つ上の画面」。場所は配信先ごとに違うので外から渡す
        plan["back_link"] = back_link
        plan["back_label"] = back_label or "戻る"
    if tool_link:   # 配信先で deck.json を図ツール（構成ツリー・ストーリーボード）で開くリンク。場所は配信先ごとに違うので外から渡す
        plan["tool_link"] = tool_link
    if pptx:   # 落とす名前に作った日時を入れる（同じ deck.pptx が手元に何版も残って取り違えるのを防ぐ）
        import datetime
        stamp = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).strftime("%Y%m%d-%H%M")
        plan["pptx_download"] = f"{deck_path.parent.name}_{stamp}.pptx"
    label = deck_label(deck_path)
    import render_paper
    import case_set
    sp = case_set.find(deck_path, set_path)
    if sp:   # 案件のセット: 他の部品（発表資料・論文・常駐レポート）へのタブ
        try:
            plan["set_tabs"] = case_set.links(sp, out, "paper" if render_paper.is_paper(plan) else "slides")
        except ValueError as e:
            log(f"警告: {sp} を読めません（{e}）。セットのタブは出しません")
    views = []
    if render_paper.is_paper(plan):   # 論文・技術報告の章立て（とセットで論文を選んだ資料）は論文ビューも作る
        plan["paper_view"] = True
        if docx:
            plan["docx_download"] = f"{deck_path.parent.name}.docx"
        font = docx_font(cfg_path)
        views.append(("paper.html", lambda pl, th: render_paper.build_paper(pl, th, label, font)))
    for name, fn in views + [("present.html", lambda pl, th: render_html.build_present(pl, th, label)),
                     ("review.html", lambda pl, th: render_html.build_review(pl, th, label)),
                     ("list.html", render_html.build_list),
                     ("read.html", render_html.build_read),
                     ("script.html", render_html.build_script)]:
        p = out / name
        p.write_text(fn(plan, theme), encoding="utf-8")
        written.append(p)
    log(f"書きました: {out}/ （present.html ・ review.html ・ list.html ・ read.html ・ script.html" + (" ・ paper.html" if views else "") + "）"
        f"本編 {len(plan['slides'])} 枚・予備 {len(plan['appendix'])} 枚・警告 {len(plan['warnings'])} 件"
        + (f"・設定 {cfg_path}" if cfg_path else ""))
    code = 0
    if pptx:
        code, path = write_pptx(plan, deck_path, out, cfg_path, template, log, theme, fuse)
        if path:
            written.append(path)
        if path and handout:   # 配る版（右上に番号・ノートなし）を原稿入りの版とは別に
            import render_pptx
            hp = render_pptx.make_handout(path, out / "deck_handout.pptx", theme)
            log(f"書きました: {hp}（配る版: 右上にページ番号・ノートなし）")
            written.append(hp)
    if docx:
        dcode, path = write_docx(plan, deck_path, out, cfg_path, log)
        if path:
            written.append(path)
        code = code or dcode
    return code, plan, written


def inspect_template(path, out=None):
    """--inspect-template: テンプレートの中身と自動の対応を JSON で出す。"""
    import render_pptx
    try:
        info = render_pptx.inspect_template(path)
    except render_pptx.PptxUnavailable as e:
        print(f"誤り: {e}", file=sys.stderr)
        return 3
    (out or sys.stdout).write(json.dumps(info, ensure_ascii=False, indent=2) + "\n")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="deck.json → 発表・確認・一覧の HTML（と PPTX）")
    ap.add_argument("deck", nargs="?")
    ap.add_argument("-o", "--out", help="出力先フォルダ（既定: <deck のフォルダ>/interactive/）")
    ap.add_argument("--config", help=f"{CONFIG_NAME} の場所（既定: deck のフォルダから上へ探す）")
    ap.add_argument("--no-config", action="store_true", help="設定ファイルを読まない（既定の見た目）")
    ap.add_argument("--sync-views", action="store_true", help="deck.json の図（構成ツリー・ストーリーボード）を graph から作り直して保存する")
    ap.add_argument("--check", action="store_true", help="検査と警告だけ（何も書かない）")
    ap.add_argument("--no-look", action="store_true", help="書いた後の見た目の検査（空き・つり合い・配置。check_layout.mjs）を飛ばす")
    ap.add_argument("--pptx", action="store_true", help="deck.pptx も書く（python-pptx が要る）")
    ap.add_argument("--docx", action="store_true", help=f"論文調の deck.docx も書く（python-docx が要る。テンプレートは環境変数 {DOCX_TEMPLATE_ENV} か設定の docx_template）")
    ap.add_argument("--back-link", metavar="URL", help="各ビューの左ペインに「← 1 つ上の画面」を付ける（各ビューからの相対でよい）")
    ap.add_argument("--back-label", metavar="名前", help="戻り先の名前（既定: 戻る）")
    ap.add_argument("--tool-link", metavar="URL", help="各ビューに「図ツール」のリンクを付ける（配信先で deck.json を図ツールで開く URL。各ビューからの相対でよい）")
    ap.add_argument("--set", metavar="SET_JSON", help="案件のセット（set.json）。省くと deck.json と同じフォルダか 1 つ上の set.json を使う（SET.md）")
    ap.add_argument("--mark-cards", nargs="*", metavar="箱の id", help="元のカード（props.cards）を資料に写し終えた印を付ける（いまのカードのハッシュを cards_seen に書く。id を省くと全部）。カードが後で変わると「元が変わった」が出る")
    ap.add_argument("--template", help=f"PPTX のテンプレート .pptx / .potx（既定: 環境変数 {TEMPLATE_ENV} → 設定の pptx_template → 見本）")
    ap.add_argument("--final", action="store_true", help="未確定の印（[要確認: …] / [TODO: …]）が残っていたら何も書かずに終了コード 5 で止める（「これで出す」ときに付ける）")
    ap.add_argument("--inspect-template", metavar="FILE", help="テンプレートのレイアウトとプレースホルダーを JSON で出して終わる")
    ap.add_argument("--apply", metavar="FILE", help="指摘リスト（確認ビューの 🤖 の JSON・図ツールの差分。- で標準入力）の書き換えをそのまま入れて作り直す")
    ap.add_argument("--replace", nargs=2, metavar=("旧", "新"), help="用語を一括で置き換える。既定は下見だけ（場所を前後の文字つきで並べ、長い語の一部に見える所に !! を付ける）。--write で書き、置換前に無かったつながりを確認に出す")
    ap.add_argument("--handout", action="store_true", help="--pptx と一緒に、配る版 deck_handout.pptx（右上にページ番号・ノートなし）も書く。--diff-final と一緒なら配る版と比べる")
    ap.add_argument("--diff-final", metavar="PPTX", help="人が手直しした最終版 PPTX と、正本から作り直した PPTX を図形ごとに比べ、正本へ戻す候補を出す（段 6 戻す）。--write で戻して作り直す")
    ap.add_argument("--write", action="store_true", help="--replace・--diff-final を書く")
    ap.add_argument("--skip", default="", help="--replace で飛ばす番号（例 2,5）")
    a = ap.parse_args(argv)
    if a.inspect_template:
        return inspect_template(a.inspect_template)
    if not a.deck:
        ap.print_usage(sys.stderr)
        print("誤り: deck.json を指定してください", file=sys.stderr)
        return 2
    if not Path(a.deck).is_file():
        print(f"誤り: ファイルがありません: {a.deck}", file=sys.stderr)
        return 2
    config = None if a.no_config else (a.config or "auto")
    if a.replace:
        import replace_terms
        try:
            skip = [int(x) for x in a.skip.split(",") if x.strip()]
        except ValueError:
            print(f"誤り: --skip は番号をカンマで並べます: {a.skip}", file=sys.stderr)
            return 2
        return replace_terms.run(a.deck, a.replace[0], a.replace[1], write=a.write, skip=skip, log=lambda m: print(m, file=sys.stderr))
    if a.diff_final:
        import pptx_diff
        try:
            skip = [int(x) for x in a.skip.split(",") if x.strip()]
        except ValueError:
            print(f"誤り: --skip は番号をカンマで並べます: {a.skip}", file=sys.stderr)
            return 2
        log = lambda m: print(m, file=sys.stderr)  # noqa: E731
        code = pptx_diff.run(a.deck, a.diff_final, build, write=a.write, skip=skip, log=log, handout=a.handout, config=config, template=a.template)
        if code == 0 and a.write:   # 戻したら段 6 にし、構成ツリー・ストーリーボードを揃えて作り直す
            raw = deck_model.load_json(a.deck)
            raw.setdefault("project", {}).setdefault("tazuna", {})["stage"] = len(deck_model.STAGES) - 1
            Path(a.deck).write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            code, _, _ = build(a.deck, a.out, config=config, sync_views=True, log=log, pptx=True, template=a.template)
        return code
    if a.apply:
        if a.check:
            print("誤り: --apply と --check は一緒に使えません", file=sys.stderr)
            return 2
        if a.apply == "-":
            text = sys.stdin.read()
        elif Path(a.apply).is_file():
            text = Path(a.apply).read_text(encoding="utf-8")
        else:
            print(f"誤り: ファイルがありません: {a.apply}", file=sys.stderr)
            return 2
        code, _ = apply(a.deck, text, log=lambda m: print(m, file=sys.stderr), out_dir=a.out, config=config,
                        pptx=a.pptx, template=a.template)
        return code
    code, _, written = build(a.deck, a.out, config=config, sync_views=a.sync_views, check_only=a.check,
                       log=lambda m: print(m, file=sys.stderr), pptx=a.pptx or a.handout, template=a.template, final=a.final, handout=a.handout,
                       tool_link=a.tool_link, back_link=a.back_link, back_label=a.back_label, docx=a.docx, set_path=a.set, mark_cards=a.mark_cards)
    if not a.check and not a.no_look:
        look_check(written, lambda m: print(m, file=sys.stderr))
    return code


def look_check(written, log):
    """書いた発表ビューを描いて、空き・つり合い・配置（check_layout.mjs）を測り、警告を並べる。
    node と Playwright が無い環境では黙って飛ばす（止めない）。直し方は警告の文と PROCESS.md「見た目の決まり」。"""
    node = shutil.which("node")
    present = next((p for p in (written or []) if Path(p).name == "present.html"), None)
    if not node or not present:
        return
    try:
        r = subprocess.run([node, str(Path(__file__).with_name("check_layout.mjs")), str(present)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
    except (OSError, subprocess.TimeoutExpired):
        return
    if r.returncode == 0:
        for line in (r.stdout or "").splitlines():
            log(line)


if __name__ == "__main__":
    sys.exit(main())
