"""部品の描画 — 部品帳（parts/catalog.json）で status: drawn の部品を、HTML と PPTX の両方で同じ並びに描く。

いま描ける部品:
  axis_table         軸のある表   data = {"cols": [観点…], "rows": [{"group": 大カテゴリ（任意）, "label": 項目, "cells": [文…]}]}
                                  同じ group が続く行は、左端の軸を 1 つに束ねる
  harvey_ball_table  評価表       data = {"cols": [案…], "rows": [{"label": 評価軸, "values": [0〜4…], "note": 判断の理由（任意）}],
                                          "note_head": 理由の列の見出し（任意）, "levels": {"4": "満たす", …}（任意）}
                                  値は 0〜4（塗りが 4 分の いくつか）。使った段階は表の下に凡例で必ず出す

  chevron_steps      矢羽（段階） data = {"steps": [{"label": 段の名前, "when": 時点（任意）, "text": 説明（任意）}], "focus": 強調する段の番号（0 から・任意）}
  roadmap            ロードマップ data = {"phases": [{"label": フェーズ名, "when": 期間（任意）, "items": [やること…]}], "focus": 番号（任意）}
  gantt              ガント       data = {"periods": [期間の見出し…], "rows": [{"label": 活動, "start": 始まりの期間の番号, "end": 終わりの番号, "focus": true（任意）}],
                                          "milestones": [{"at": 期間の番号（小数で期間の途中）, "label": 名前}]（任意）}
                                  番号は periods の 0 から。end は含む（start=0, end=1 は 2 期間ぶん）

  waterfall          ブリッジ     data = {"unit": 単位（任意）, "start": {"label": 起点, "value": 数}, "steps": [{"label": 要因, "value": ＋−の数}…],
                                          "end": {"label": 着地, "value": 数}}   起点＋増減の合計＝着地（合わなければ描かない）
  stacked_bar        積み上げ棒   data = {"unit": 単位（任意）, "categories": [棒の名前…], "series": [{"label": 系列, "values": [数…]}…]}  系列は 1〜3
                                  "show_values": false（任意）で数を出さない（数値の無いイメージのグラフ）

  big_stat_pair      大型数値の対比 data = {"items": [{"value": 数字の文字（例 "6 日"）, "label": 何の数字か, "note": 補足（任意）}] × 2, "arrow": true（任意: 前 → 後）}
  kpi_dashboard      KPI 一覧     data = {"items": [{"value": …, "label": …, "note": …（任意）}] × 2〜4}
                                  大きな数字は空きを埋める第一の手（飾りのイラストより中身で埋める）。数字は太字・ラベルは上・補足は下

  cycle              循環         data = {"steps": [{"label": 段の名前, "text": 説明（任意）}] × 3〜6, "back": 戻りの線の言葉（任意）, "focus": 番号（任意）, "back_to": 戻りの矢印の行き先の番号（任意・既定 0）}
                                  段を横に並べて → でつなぎ、最後の段から最初の段へ下を回る戻りの線（▲）。言葉は戻りの線の下
  scenario_lines_cagr 折れ線      data = {"unit": 縦の単位（任意）, "x_unit": 横の単位（任意・右下）, "periods": [横の見出し…（空でもよい）],
                                          "series": [{"label": 線の名前, "values": [数…], "focus": true（任意）, "chip": 線の先の札（任意・例 "年 27%"）}] × 1〜3,
                                          "ref": {"value": 数, "label": 名前}（任意・横の点線）, "show_values": false（任意・数を出さない＝イメージ）}
                                  縦は 0 から。線の名前・最後の値・札は線の先（右）に

  comparison_table   選択肢の比較表 data = {"cols": [選択肢…], "rows": [{"label": 評価軸, "cells": [文…], "win": 勝っている列の番号（任意・太字）, "note": 含意（任意）}],
                                          "label_head": 軸の列の見出し（任意）, "note_head": 含意の列の見出し（任意・既定「含意」）}
                                  相手が勝っている軸も入れる（win は自社以外でもよい）
  issue_cause_solution 課題→原因→解決 data = {"heads": [3 つの見出し]（任意・既定「課題」「原因」「解決」）, "rows": [{"issue": 課題, "cause": 原因, "solution": 解決}] × 1〜4}
                                  列のあいだに →。課題の列は太字
  matrix_2x2         2×2 マトリクス data = {"x": {"label": 横軸, "low": 左端, "high": 右端}, "y": {"label": 縦軸, "low": 下端, "high": 上端},
                                          "items": [{"label": 施策, "x": 0〜1, "y": 0〜1, "focus": true（任意）}] × 1〜8,
                                          "quadrants": {"tr": 右上, "tl": 左上, "bl": 左下, "br": 右下}（任意・象限の扱い）}
                                  上ほど・右ほど高い。象限の名前は外側の角に・施策は点と名前（focus は文字色）

  flow_steps         縦の流れ     data = {"steps": [{"label": 段の名前, "note": 補足（任意）, "hl": true（任意・強調）}] × 2〜7}
                                  細い枠の行を縦に並べ、行のあいだに ↓。左に太字の名前（一番長い名前が 1 行に入る幅）・右に灰色の補足。hl の行だけ枠と名前が強調色（青）。行の高さは一定で伸ばさない
  list_compare       2 列の対比   data = {"cols": [{"head": 見出し, "items": [短い項目…], "add_from": この番号から先は「足したもの」（任意）}] × 2, "widths": [列の幅の比…]（任意・既定 [0.45, 0.55]）}
                                  見出しは太字で下に細い罫線・列のあいだに細い縦線・項目は箇条書きの点なし。add_from 以降の項目は強調色（青）の太字で頭に「＋ 」。式は途中で折り返さない
  （この 2 つは塗った箱・帯・影を使わず、細い灰色の線と強調色 1 色だけで描く。強調色は theme の colors.emphasis・既定は青。赤は良くないことを表すので強調に使わない）

グラフの決まり: 単位は左上・値は棒の先（増減は ＋／−）・積み上げは各段の中と合計を棒の上・凡例は右上・色の濃淡は 2〜3 段まで・棒は 8 本まで。
矢羽の決まり: 塗りは薄いグレー・枠線なし。強調する段（focus）だけ文字色で塗り、文字を白にする（強調は 1 か所）。
ガントの決まり: 時間は横軸。棒は濃いグレー、focus の行だけ文字色。マイルストーンは ▲ と名前を棒の上の段に。
表の決まり（どの部品でも同じ）: 見出しの行は太字で下に太い罫線・行のあいだは細い罫線・最後の行の下には罫線なし・縞模様なし・塗った箱なし。
  表の部品（axis_table・comparison_table・harvey_ball_table・issue_cause_solution）は data の "rules": "three" で論文の三線表になる:
  見出しの上と表の下に太い黒線・見出しの下に細い黒線だけ（行のあいだの線なし）。技術資料・論文の表はこれ。画像にせず文字のまま描くので、人が直せる。
  三線表でも行のあいだには薄い灰色の罫線を引く（行が目で追える。人の指摘 12/18）。行は中身の高さで、枠いっぱいに伸ばさない（注は表のすぐ下）。
  "widths": [列の幅の比…]（任意・列の数と同じ長さ）で列の幅を決められる（どの表の部品でも）。
  "hl_col": 強調する列の番号（任意・cols の 0 から）で、その列の見出しと升を強調色（青）にする（推す案の列など）。
  升が評価の記号 1 つ（◎ ○ △ × －）だけのときは、本文より大きく・どの記号も同じ大きさで中央に置く（ハーベイボールは進み具合の印なので、良し悪しの比べには記号を使う）。
文字は本文の大きさ（type_scale.body。遠くの席からも読める）、見出しの列（軸・項目）は太字。凡例だけキャプションの大きさ。
"""
import html as _html

# 文字の多い部品（表・流れ図・2 列の対比）。図＋説明の頁で、図の幅を figure_text_ratio_text（既定 6 割）にする（画像・グラフは 7 割）
TEXT_PARTS = ("axis_table", "harvey_ball_table", "comparison_table", "issue_cause_solution", "flow_steps", "list_compare")
# 評価の記号: 字の形で見た目の大きさが違うので、同じ大きさに見える倍率を掛ける（本文の大きさに対して。HTML と PPTX で同じ）
SYMBOLS = {"◎": 1.5, "○": 1.5, "〇": 1.5, "△": 1.35, "×": 1.85, "✕": 1.5, "－": 1.5, "—": 1.5, "-": 1.5}
SYM_ROW_PAD_CQW = 1.1   # 三線表の行の上下の空き（スライド幅に対する %）

DRAWN = ("axis_table", "harvey_ball_table", "chevron_steps", "roadmap", "gantt", "waterfall", "stacked_bar", "big_stat_pair", "kpi_dashboard",
         "cycle", "scenario_lines_cagr", "comparison_table", "issue_cause_solution", "matrix_2x2", "flow_steps", "list_compare")
DEFAULT_LEVELS = {4: "満たす", 3: "ほぼ満たす", 2: "一部", 1: "少し", 0: "満たさない"}


def can_draw(props):
    return props.get("part") in DRAWN and isinstance(props.get("data"), dict)


def _int(x):
    return isinstance(x, int) and not isinstance(x, bool)


def _num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def problems(part_id, data):
    """data の形の誤り（警告の文）。空なら描ける。"""
    if part_id not in DRAWN:
        return []
    if not isinstance(data, dict):
        return ["data（部品の中身）がありません"]
    if part_id in ("chevron_steps", "roadmap"):
        key = "steps" if part_id == "chevron_steps" else "phases"
        xs = data.get(key)
        if not (isinstance(xs, list) and 2 <= len(xs) <= 7):
            return [f"{key} は 2〜7 個にします"]
        out = [f"{i} 個目に label がありません" for i, x in enumerate(xs, 1) if not (isinstance(x, dict) and x.get("label"))]
        f = data.get("focus")
        if f is not None and not (_int(f) and 0 <= f < len(xs)):
            out.append(f"focus は 0〜{len(xs) - 1} の番号にします")
        return out
    if part_id == "flow_steps":
        xs = data.get("steps")
        if not (isinstance(xs, list) and 2 <= len(xs) <= 7):
            return ["steps は 2〜7 個にします"]
        return [f"{i} 個目に label がありません" for i, x in enumerate(xs, 1) if not (isinstance(x, dict) and x.get("label"))]
    if part_id == "list_compare":
        cs = data.get("cols")
        if not (isinstance(cs, list) and len(cs) == 2):
            return ["cols は 2 列にします"]
        out = []
        for i, c in enumerate(cs, 1):
            if not (isinstance(c, dict) and c.get("head") and isinstance(c.get("items"), list) and c["items"]
                    and all(isinstance(t, str) and t for t in c["items"])):
                out.append(f"{i} 列目は head（見出し）と items（短い文の並び）にします")
            elif c.get("add_from") is not None and not (_int(c["add_from"]) and 0 <= c["add_from"] <= len(c["items"])):
                out.append(f"{i} 列目の add_from は 0〜{len(c['items'])} の番号にします")
        w = data.get("widths")
        if w is not None and not (isinstance(w, list) and len(w) == 2 and all(_num(x) and x > 0 for x in w)):
            out.append("widths は正の数 2 つにします")
        return out
    if part_id == "cycle":
        xs = data.get("steps")
        if not (isinstance(xs, list) and 3 <= len(xs) <= 6):
            return ["steps は 3〜6 個にします"]
        out = [f"{i} 個目に label がありません" for i, x in enumerate(xs, 1) if not (isinstance(x, dict) and x.get("label"))]
        f = data.get("focus")
        if f is not None and not (_int(f) and 0 <= f < len(xs)):
            out.append(f"focus は 0〜{len(xs) - 1} の番号にします")
        bt = data.get("back_to")
        if bt is not None and not (_int(bt) and 0 <= bt < len(xs) - 1):
            out.append(f"back_to は 0〜{len(xs) - 2} の番号にします（戻りの矢印の行き先）")
        return out
    if part_id == "issue_cause_solution":
        rows = data.get("rows")
        if not (isinstance(rows, list) and 1 <= len(rows) <= 4):
            return ["rows は 1〜4 行にします"]
        out = [f"{i} 行目に issue・cause・solution が要ります" for i, r in enumerate(rows, 1)
               if not (isinstance(r, dict) and r.get("issue") and r.get("cause") and r.get("solution"))]
        hs = data.get("heads")
        if hs is not None and not (isinstance(hs, list) and len(hs) == 3):
            out.append("heads は 3 つにします")
        return out
    if part_id == "matrix_2x2":
        ax = lambda a: isinstance(a, dict) and a.get("label")  # noqa: E731
        if not (ax(data.get("x")) and ax(data.get("y"))):
            return ["x と y に label（軸の名前）が要ります"]
        xs = data.get("items")
        if not (isinstance(xs, list) and 1 <= len(xs) <= 8):
            return ["items は 1〜8 個にします"]
        return [f"{i} 個目は label と x・y（0〜1 の数）にします" for i, x in enumerate(xs, 1)
                if not (isinstance(x, dict) and x.get("label") and _num(x.get("x")) and _num(x.get("y")) and 0 <= x["x"] <= 1 and 0 <= x["y"] <= 1)]
    if part_id == "scenario_lines_cagr":
        ps, ser = data.get("periods"), data.get("series")
        if not (isinstance(ps, list) and len(ps) >= 2):
            return ["periods（横の見出し）は 2 個以上にします"]
        if not (isinstance(ser, list) and 1 <= len(ser) <= 3):
            return ["series（線）は 1〜3 本にします"]
        out = [f"{i} 本目の線の values が periods の数（{len(ps)}）と合いません（0 以上の数）" for i, x in enumerate(ser, 1)
               if not (isinstance(x, dict) and isinstance(x.get("values"), list) and len(x["values"]) == len(ps)
                       and all(_num(v) and v >= 0 for v in x["values"]))]
        ref = data.get("ref")
        if ref is not None and not (isinstance(ref, dict) and _num(ref.get("value")) and ref["value"] >= 0):
            out.append("ref には value（0 以上の数）が要ります")
        return out
    if part_id in ("big_stat_pair", "kpi_dashboard"):
        xs = data.get("items")
        lo, hi = (2, 2) if part_id == "big_stat_pair" else (2, 4)
        if not (isinstance(xs, list) and lo <= len(xs) <= hi):
            return [f"items は {lo}〜{hi} 個にします" if lo != hi else "items は 2 個にします"]
        return [f"{i} 個目に value と label が要ります" for i, x in enumerate(xs, 1) if not (isinstance(x, dict) and x.get("value") and x.get("label"))]
    if part_id == "waterfall":
        st, en, steps = data.get("start"), data.get("end"), data.get("steps")
        ok = lambda x: isinstance(x, dict) and _num(x.get("value"))  # noqa: E731
        if not (ok(st) and ok(en) and isinstance(steps, list) and steps and all(ok(x) for x in steps)):
            return ["start・steps・end に value（数）が要ります"]
        if len(steps) + 2 > 8:
            return ["棒は 8 本まで（steps は 6 個まで）"]
        total = st["value"] + sum(x["value"] for x in steps)
        if abs(total - en["value"]) > 1e-6 * max(1, abs(en["value"])):
            return [f"起点 {_fmt(st['value'])} ＋ 増減の合計 {_fmt(total - st['value'], True)} ＝ {_fmt(total)} が着地 {_fmt(en['value'])} と合いません"]
        return []
    if part_id == "stacked_bar":
        cats, ser = data.get("categories"), data.get("series")
        if not (isinstance(cats, list) and 1 <= len(cats) <= 8):
            return ["categories（棒）は 1〜8 本にします"]
        if not (isinstance(ser, list) and 1 <= len(ser) <= 3):
            return ["series（系列）は 1〜3 にします"]
        return [f"{i} 個目の系列の values が棒の数（{len(cats)}）と合いません（0 以上の数）" for i, x in enumerate(ser, 1)
                if not (isinstance(x, dict) and isinstance(x.get("values"), list) and len(x["values"]) == len(cats)
                        and all(_num(v) and v >= 0 for v in x["values"]))]
    if part_id == "gantt":
        ps, rows = data.get("periods"), data.get("rows")
        if not (isinstance(ps, list) and ps):
            return ["periods（期間の見出し）がありません"]
        if not (isinstance(rows, list) and rows):
            return ["rows（活動）がありません"]
        n, out = len(ps), []
        for i, r in enumerate(rows, 1):
            if not (isinstance(r, dict) and _int(r.get("start")) and _int(r.get("end")) and 0 <= r["start"] <= r["end"] < n):
                out.append(f"{i} 行目の start / end は 0〜{n - 1} の番号で start ≦ end にします")
        for i, m in enumerate(data.get("milestones") or [], 1):
            if not (isinstance(m, dict) and _num(m.get("at")) and 0 <= m["at"] <= n):
                out.append(f"{i} 個目のマイルストーンの at は 0〜{n} にします")
        return out
    out = []
    cols, rows = data.get("cols"), data.get("rows")
    if not (isinstance(cols, list) and cols):
        out.append("cols（列の見出し）がありません")
    if not (isinstance(rows, list) and rows):
        out.append("rows（行）がありません")
        return out
    n = len(cols or [])
    key = "values" if part_id == "harvey_ball_table" else "cells"
    for i, r in enumerate(rows, 1):
        v = r.get(key) if isinstance(r, dict) else None
        if not isinstance(v, list) or len(v) != n:
            out.append(f"{i} 行目の {key} が列の数（{n}）と合いません")
        elif part_id == "harvey_ball_table" and not all(isinstance(x, int) and 0 <= x <= 4 for x in v):
            out.append(f"{i} 行目の values は 0〜4 の整数にします")
        elif part_id == "comparison_table" and r.get("win") is not None and not (_int(r["win"]) and 0 <= r["win"] < n):
            out.append(f"{i} 行目の win は 0〜{n - 1} の列の番号にします")
    return out


def _levels(data):
    lv = dict(DEFAULT_LEVELS)
    for k, v in (data.get("levels") or {}).items():
        try:
            lv[int(k)] = str(v)
        except ValueError:
            pass
    used = sorted({x for r in data["rows"] for x in r.get("values", [])}, reverse=True)
    return [(u, lv.get(u, "")) for u in used]


def grid(part_id, data):
    g = _grid(part_id, data)
    w = data.get("widths")   # 列の幅の比（任意・列の数と同じ長さのときだけ使う）
    if isinstance(w, list) and len(w) == len(g["widths"]) and all(isinstance(x, (int, float)) and x > 0 for x in w):
        g["widths"] = [float(x) for x in w]
    lead = len(g["head"]) - len(data.get("cols") or [])   # cols の前にある列（軸・項目）の数
    g["sym_cols"] = set()
    for i in range(lead, len(g["head"])):   # 升がどれも記号 1 つの列は、記号の列（中央・大きく）
        cs = [r[i] for r in g["body"] if i < len(r)]
        if cs and all(str(c.get("t", "")).strip() in SYMBOLS for c in cs):
            g["sym_cols"].add(i)
            for c in cs:
                c["sym"] = str(c["t"]).strip()
    h = data.get("hl_col")
    g["hl_cols"] = {lead + h} if isinstance(h, int) and not isinstance(h, bool) and 0 <= lead + h < len(g["head"]) else set()
    for r in g["body"]:
        for i in g["hl_cols"]:
            if i < len(r):
                r[i]["hl"] = True
    return g


def _grid(part_id, data):
    """表を「列の幅の比・見出しの行・行（セルの並び）」にする。HTML と PPTX が同じものを描く。
    セル: {"t": 文字, "b": 太字か, "ball": 0〜4 か None, "span": 束ねる行の数（0 = 上のセルに含まれる）}"""
    if part_id == "issue_cause_solution":
        hs = data.get("heads") or ["課題", "原因", "解決"]
        arrow = {"t": "→", "arrow": True}
        return {"widths": [0.28, ARROW_W, 0.34, ARROW_W, 0.38], "head": [hs[0], "", hs[1], "", hs[2]],
                "body": [[{"t": r["issue"], "b": True}, dict(arrow), {"t": r["cause"]}, dict(arrow), {"t": r["solution"]}] for r in data["rows"]],
                "legend": []}
    cols, rows = data["cols"], data["rows"]
    if part_id == "axis_table":
        has_group = any(r.get("group") for r in rows)
        widths = ([0.16] if has_group else []) + [0.2] + [1.0 / len(cols)] * len(cols)
        head = ([""] if has_group else []) + [data.get("label_head", "")] + list(cols)
        body = []
        for i, r in enumerate(rows):
            row = []
            if has_group:
                g = r.get("group", "")
                if i and rows[i - 1].get("group", "") == g:
                    row.append({"t": "", "span": 0})
                else:
                    k = 1
                    while i + k < len(rows) and rows[i + k].get("group", "") == g:
                        k += 1
                    row.append({"t": g, "b": True, "span": k})
            row.append({"t": r.get("label", ""), "b": True})
            row += [{"t": c} for c in r["cells"]]
            body.append(row)
        return {"widths": widths, "head": head, "body": body, "legend": []}
    if part_id == "comparison_table":
        has_note = any(r.get("note") for r in rows)
        widths = [0.2] + [0.8 / len(cols) * (0.62 if has_note else 1)] * len(cols) + ([0.3] if has_note else [])
        head = [data.get("label_head", "")] + list(cols) + ([data.get("note_head", "含意")] if has_note else [])
        body = [[{"t": r.get("label", ""), "b": True}] + [{"t": c, "b": r.get("win") == k} for k, c in enumerate(r["cells"])]
                + ([{"t": r.get("note", "")}] if has_note else []) for r in rows]
        return {"widths": widths, "head": head, "body": body, "legend": []}
    has_note = any(r.get("note") for r in rows)
    widths = [0.26] + [0.18] * len(cols) + ([0.36] if has_note else [])
    head = [data.get("label_head", "")] + list(cols) + ([data.get("note_head", "判断の理由")] if has_note else [])
    body = [[{"t": r.get("label", ""), "b": True}] + [{"t": "", "ball": v} for v in r["values"]]
            + ([{"t": r.get("note", "")}] if has_note else []) for r in rows]
    return {"widths": widths, "head": head, "body": body, "legend": _levels(data)}


ARROW_W = 0.04   # 課題→原因→解決の → の列の幅（比）


def matrix(data):
    """2×2 の位置（0〜1・y は上が 0）。{"area": (x, y, w, h), "items": [{"x", "y", "label", "focus"}],
    "texts": [{"x", "y", "t", "align": l|r|c, "v": top|mid|bottom|below, "bold", "muted", "small"}]}。
    align=r の x は右端・c の x は真ん中。v=below は y の少し下から。"""
    L, T, R, B = 0.12, 0.08, 1.0, 0.86
    xa, ya, q = data["x"], data["y"], data.get("quadrants") or {}
    X = lambda v: L + (R - L) * v  # noqa: E731
    Y = lambda v: B - (B - T) * v  # noqa: E731
    texts = [{"x": L, "y": T, "t": "↑ " + ya["label"], "align": "l", "v": "bottom", "bold": True, "small": True},
             {"x": (L + R) / 2, "y": B, "t": xa["label"] + " →", "align": "c", "v": "below", "bold": True, "small": True}]
    if ya.get("high"):
        texts.append({"x": L - 0.015, "y": T, "t": ya["high"], "align": "r", "v": "top", "muted": True, "small": True})
    if ya.get("low"):
        texts.append({"x": L - 0.015, "y": B, "t": ya["low"], "align": "r", "v": "bottom", "muted": True, "small": True})
    if xa.get("low"):
        texts.append({"x": L, "y": B, "t": xa["low"], "align": "l", "v": "below", "muted": True, "small": True})
    if xa.get("high"):
        texts.append({"x": R, "y": B, "t": xa["high"], "align": "r", "v": "below", "muted": True, "small": True})
    pad = 0.015
    for k, (x, y, al, v) in {"tl": (L + pad, T + pad, "l", "top"), "tr": (R - pad, T + pad, "r", "top"),
                             "bl": (L + pad, B - pad, "l", "bottom"), "br": (R - pad, B - pad, "r", "bottom")}.items():
        if q.get(k):
            texts.append({"x": x, "y": y, "t": q[k], "align": al, "v": v, "muted": True, "small": True, "quad": True})
    items = [{"x": X(i["x"]), "y": Y(i["y"]), "label": i["label"], "focus": bool(i.get("focus"))} for i in data["items"]]
    return {"area": (L, T, R - L, B - T), "items": items, "texts": texts}


# ───────────────────────────── HTML ─────────────────────────────

def _sym_svg(t):
    """評価の記号を線で描く（書体によって ○ が小さいなど大きさがばらつくため。どの記号も同じ枠・同じ線の太さ）。PPTX は文字で倍率をそろえる。"""
    sw = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"'
    shapes = {"◎": f'<circle cx="10" cy="10" r="7.5" {sw}/><circle cx="10" cy="10" r="4" {sw}/>',
              "○": f'<circle cx="10" cy="10" r="7.5" {sw}/>', "〇": f'<circle cx="10" cy="10" r="7.5" {sw}/>',
              "△": f'<path d="M10 2.8 L17.8 16.6 L2.2 16.6 Z" {sw} stroke-linejoin="round"/>',
              "×": f'<path d="M4 4 L16 16 M16 4 L4 16" {sw}/>', "✕": f'<path d="M4 4 L16 16 M16 4 L4 16" {sw}/>'}
    inner = shapes.get(t, f'<path d="M4 10 L16 10" {sw}/>')
    return f'<svg class="pt-sym" viewBox="0 0 20 20" role="img" aria-label="{_html.escape(t)}">{inner}</svg>'


def _ball_svg(v, label=""):
    """ハーベイボール（0〜4 = 塗り 0/4〜4/4）。上から時計回りに塗る。"""
    r, c = 8, 10
    ring = f'<circle cx="{c}" cy="{c}" r="{r}" fill="#fff" stroke="currentColor" stroke-width="1.6"/>'
    if v >= 4:
        fill = f'<circle cx="{c}" cy="{c}" r="{r}" fill="currentColor"/>'
    elif v <= 0:
        fill = ""
    else:
        import math
        a = 2 * math.pi * v / 4
        x, y = c + r * math.sin(a), c - r * math.cos(a)
        fill = f'<path d="M{c},{c} L{c},{c - r} A{r},{r} 0 {1 if v > 2 else 0} 1 {x:.2f},{y:.2f} Z" fill="currentColor"/>'
    return f'<svg class="hb" viewBox="0 0 20 20" role="img" aria-label="{_html.escape(label)}">{ring}{fill}</svg>'


def html(part_id, data):
    if part_id in ("chevron_steps", "roadmap"):
        return _chev_html(part_id, data)
    if part_id == "gantt":
        return _gantt_html(data)
    if part_id in ("waterfall", "stacked_bar"):
        return _chart_html(part_id, data)
    if part_id in ("big_stat_pair", "kpi_dashboard"):
        return _stats_html(part_id, data)
    if part_id == "cycle":
        return _cycle_html(data)
    if part_id == "scenario_lines_cagr":
        return _lines_html(data)
    if part_id == "matrix_2x2":
        return _matrix_html(data)
    if part_id == "flow_steps":
        return _flow_html(data)
    if part_id == "list_compare":
        return _compare_html(data)
    g = grid(part_id, data)
    e = _html.escape
    cols = " ".join(f"{w:.3f}fr" for w in g["widths"])
    arrows = {i for i, c in enumerate(g["body"][0]) if c.get("arrow")} if g["body"] else set()
    cells = [f'<div class="pt-h{" pt-h-arrow" if i in arrows else ""}{" pt-sc" if i in g["sym_cols"] else ""}{" pt-hl" if i in g["hl_cols"] else ""}">{e(h)}</div>'
             for i, h in enumerate(g["head"])]
    n = len(g["body"])
    for i, row in enumerate(g["body"]):
        last = " pt-last" if i == n - 1 else ""
        for cell in row:
            if cell.get("span") == 0:
                continue
            span = cell.get("span") or 1
            st = f' style="grid-row:span {span}"' if span > 1 else ""
            lst = " pt-last" if i + span >= n else ""
            if cell.get("arrow"):
                cells.append(f'<div class="pt-c pt-arrow{lst or last}">{e(cell["t"])}</div>')
            elif cell.get("ball") is not None:
                inner = _ball_svg(cell["ball"])
                cells.append(f'<div class="pt-c pt-ball{lst}"{st}>{inner}</div>')
            elif cell.get("sym"):
                cells.append(f'<div class="pt-c pt-sc{" pt-hl" if cell.get("hl") else ""}{lst or last}"{st}>{_sym_svg(cell["sym"])}</div>')
            else:
                cells.append(f'<div class="pt-c{" pt-b" if cell.get("b") else ""}{" pt-hl" if cell.get("hl") else ""}{lst or last}"{st}>{e(cell["t"])}</div>')
    legend = ""
    if g["legend"]:
        legend = '<div class="pt-legend">' + "".join(f'<span>{_ball_svg(v)}{e(t)}</span>' for v, t in g["legend"]) + "</div>"
    three = " pt-three" if data.get("rules") == "three" else ""
    rows = f"auto repeat({n},auto)" if three else f"auto repeat({n},minmax(auto,{ROW_MAX_CQW}cqw))"   # 三線表は中身の高さ（伸ばさない）
    return (f'<div class="pt pt-{e(part_id)}{three}"><div class="pt-grid" style="grid-template-columns:{cols};grid-template-rows:{rows};{"" if three else "flex:1;"}max-height:max-content">'
            f'{"".join(cells)}</div>{legend}</div>')


# ───────────────────────────── グラフ（位置は 0〜1 の正方形の中で決め、HTML と PPTX が同じ位置に描く）─────────────────────────────

# 上下のつり合い（表・ガントの行をのばす上限。スライド幅に対する %＝cqw。PPTX は同じ割合をスライド幅に掛ける）
ROW_MAX_CQW = 9.0
GANTT_ROW_MAX_CQW = 4.5

PLOT_TOP, PLOT_BOTTOM = 0.12, 0.84     # 棒を描く高さの範囲（上は値と凡例・下は棒の名前）
SHADES = {"dark": 0.45, "mid": 0.65, "light": 0.82}   # 文字色を明るくする割合（PPTX の brightness と同じ）


def _fmt(v, sign=False):
    t = f"{v:,.10g}"
    return ("+" + t if v > 0 else t.replace("-", "−")) if sign else t.replace("-", "−")


def chart(part_id, data):
    """{"bars": [{x, y, w, h, shade}], "texts": [{x, y, w, t, at: above|inside|below, bold}], "lines": [{x1, y1, x2}],
        "legend": [(shade, 名前)], "unit": 単位}。y は上が 0。"""
    if part_id == "waterfall":
        st, steps, en = data["start"], data["steps"], data["end"]
        items = [(st["label"], 0, st["value"], "dark", _fmt(st["value"]))]
        cum = st["value"]
        for x in steps:
            items.append((x["label"], cum, cum + x["value"], "light", _fmt(x["value"], True)))
            cum += x["value"]
        items.append((en["label"], 0, en["value"], "dark", _fmt(en["value"])))
        vmax = max(max(a, b) for _, a, b, _, _ in items) or 1
        legend = [("dark", data.get("total_label", "起点・着地")), ("light", data.get("delta_label", "増減"))]
    else:
        cats, ser = data["categories"], data["series"]
        totals = [sum(x["values"][i] for x in ser) for i in range(len(cats))]
        vmax = max(totals) or 1
        shades = ["dark", "mid", "light"][:len(ser)] if len(ser) > 1 else ["mid"]
        legend = [(shades[k], x.get("label", "")) for k, x in enumerate(ser)] if len(ser) > 1 else []
    yv = lambda v: PLOT_BOTTOM - (PLOT_BOTTOM - PLOT_TOP) * v / vmax  # noqa: E731
    bars, texts, lines = [], [], []
    if part_id == "waterfall":
        n = len(items)
        slot = 1.0 / n
        bw = slot * 0.56
        prev = None
        for i, (lab, a, b, shade, val) in enumerate(items):
            x = i * slot + (slot - bw) / 2
            top, bot = yv(max(a, b)), yv(min(a, b))
            bars.append({"x": x, "y": top, "w": bw, "h": max(bot - top, 0.004), "shade": shade})
            texts.append({"x": i * slot, "y": top, "w": slot, "t": val, "at": "above", "bold": shade == "dark"})
            texts.append({"x": i * slot, "y": PLOT_BOTTOM, "w": slot, "t": lab, "at": "below"})
            if prev is not None:   # 前の棒の高さから次の棒へ（細い線）
                lines.append({"x1": prev, "y1": yv(a if shade == "light" else b), "x2": x})
            prev = x + bw
    else:
        n = len(cats)
        slot = 1.0 / n
        bw = slot * 0.5
        for i, c in enumerate(cats):
            x = i * slot + (slot - bw) / 2
            base = 0
            for k, sr in enumerate(ser):
                v = sr["values"][i]
                top, bot = yv(base + v), yv(base)
                bars.append({"x": x, "y": top, "w": bw, "h": max(bot - top, 0.002), "shade": shades[k]})
                if v and (bot - top) > 0.07 and data.get("show_values", True):
                    texts.append({"x": x, "y": (top + bot) / 2, "w": bw, "t": _fmt(v), "at": "inside", "dark": shades[k] == "dark"})
                base += v
            if len(ser) > 1 and data.get("show_values", True):
                texts.append({"x": i * slot, "y": yv(totals[i]), "w": slot, "t": _fmt(totals[i]), "at": "above", "bold": True})
            texts.append({"x": i * slot, "y": PLOT_BOTTOM, "w": slot, "t": c, "at": "below"})
    return {"bars": bars, "texts": texts, "lines": lines, "legend": legend, "unit": data.get("unit", ""), "base": PLOT_BOTTOM}


LINE_RIGHT = 0.70      # 折れ線を描く横の範囲の右端（その先は線の名前・値・札）
LINE_SHADES = {True: None, False: 0.55}   # 線の色: focus は文字色・ほかは明るくした文字色（PPTX の brightness と同じ）


def lines(data):
    """折れ線の位置（0〜1・y は上が 0）。{"series": [{"pts": [(x, y)], "focus", "label", "value", "chip", "ly"}],
    "ticks": [{"x", "t"}], "ref": {"y", "label"} か None, "unit", "x_unit", "base"}。ly は線の先の言葉の高さ（重ならないようにずらす）。"""
    ps, ser = data["periods"], data["series"]
    ref = data.get("ref")
    vmax = max([v for x in ser for v in x["values"]] + ([ref["value"]] if ref else [])) or 1
    yv = lambda v: PLOT_BOTTOM - (PLOT_BOTTOM - PLOT_TOP) * v / vmax  # noqa: E731
    n = len(ps)
    xv = lambda i: 0.03 + (LINE_RIGHT - 0.03) * i / (n - 1)  # noqa: E731
    any_focus = any(x.get("focus") for x in ser)
    out = []
    for x in ser:
        pts = [(xv(i), yv(v)) for i, v in enumerate(x["values"])]
        out.append({"pts": pts, "focus": bool(x.get("focus")) or (not any_focus and len(ser) == 1), "label": x.get("label", ""),
                    "value": _fmt(x["values"][-1]) if data.get("show_values", True) else "", "chip": x.get("chip", ""), "ly": pts[-1][1]})
    # 線の先の言葉が重ならないように、上から順に最低 GAP ずつ離す
    gap = 0.11
    order = sorted(range(len(out)), key=lambda k: out[k]["ly"])
    for a, b in zip(order, order[1:]):
        if out[b]["ly"] - out[a]["ly"] < gap:
            out[b]["ly"] = out[a]["ly"] + gap
    ticks = [{"x": xv(i), "t": t} for i, t in enumerate(ps) if t]
    return {"series": out, "ticks": ticks, "ref": {"y": yv(ref["value"]), "label": ref.get("label", "")} if ref else None,
            "unit": data.get("unit", ""), "x_unit": data.get("x_unit", ""), "base": PLOT_BOTTOM}


def _lines_html(data):
    e = _html.escape
    g = lines(data)
    pc = lambda v: f"{100 * v:.3f}%"  # noqa: E731
    out = [f'<div class="ch-unit">{e(g["unit"])}</div>' if g["unit"] else ""]
    svg = []
    if g["ref"]:
        svg.append(f'<line class="ln-ref" x1="0" x2="{100 * LINE_RIGHT:.3f}" y1="{100 * g["ref"]["y"]:.3f}" y2="{100 * g["ref"]["y"]:.3f}"/>')
    for s in g["series"]:
        pts = " ".join(f"{100 * x:.3f},{100 * y:.3f}" for x, y in s["pts"])
        svg.append(f'<polyline class="ln{" ln-focus" if s["focus"] else ""}" points="{pts}"/>')
    out.append(f'<svg class="ln-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{"".join(svg)}</svg>')
    out.append(f'<div class="ch-base" style="top:{pc(g["base"])};right:{pc(1 - LINE_RIGHT)}"></div>')
    if g["ref"]:
        out.append(f'<span class="ch-t ln-ref-t" style="left:0;top:{pc(g["ref"]["y"])}">{e(g["ref"]["label"])}</span>')
    for s in g["series"]:
        x, y = s["pts"][-1]
        out.append(f'<i class="ln-dot{" ln-focus" if s["focus"] else ""}" style="left:{pc(x)};top:{pc(y)}"></i>')
        val = f'<b>{e(s["value"])}</b> ' if s["value"] else ""
        chip = f' <em>{e(s["chip"])}</em>' if s["chip"] else ""
        out.append(f'<span class="ln-end{" ln-focus" if s["focus"] else ""}" style="left:{pc(LINE_RIGHT + 0.03)};top:{pc(s["ly"])}">{val}{e(s["label"])}{chip}</span>')
    for t in g["ticks"]:
        out.append(f'<span class="ch-t ch-below" style="left:{pc(t["x"] - 0.08)};top:{pc(g["base"])};width:16%">{e(t["t"])}</span>')
    if g["x_unit"]:
        out.append(f'<span class="ch-t ch-below ln-xunit" style="top:{pc(g["base"])};right:{pc(1 - LINE_RIGHT)}">{e(g["x_unit"])}</span>')
    return f'<div class="pt pt-scenario_lines_cagr pt-chart">{"".join(out)}</div>'


def _matrix_html(data):
    e = _html.escape
    g = matrix(data)
    pc = lambda v: f"{100 * v:.3f}%"  # noqa: E731
    x, y, w, h = g["area"]
    out = [f'<div class="mx-area" style="left:{pc(x)};top:{pc(y)};width:{pc(w)};height:{pc(h)}"><i class="mx-v"></i><i class="mx-h"></i></div>']
    for t in g["texts"]:
        pos = {"l": f"left:{pc(t['x'])}", "r": f"right:{pc(1 - t['x'])}", "c": f"left:{pc(t['x'])}"}[t["align"]]
        cls = "mx-t mx-" + t["v"] + " mx-" + t["align"] + (" ch-b" if t.get("bold") else "") + (" mx-muted" if t.get("muted") else "") \
            + (" mx-small" if t.get("small") else "")
        out.append(f'<span class="{cls}" style="{pos};top:{pc(t["y"])}">{e(t["t"])}</span>')
    for it in g["items"]:
        f = " mx-focus" if it["focus"] else ""
        out.append(f'<i class="mx-dot{f}" style="left:{pc(it["x"])};top:{pc(it["y"])}"></i>'
                   f'<span class="mx-item{f}" style="left:{pc(it["x"])};top:{pc(it["y"])}">{e(it["label"])}</span>')
    return f'<div class="pt pt-matrix_2x2 pt-chart">{"".join(out)}</div>'


FLOW_ROW_MAX_CQW = 5.2    # 縦の流れの 1 行の高さ（スライド幅に対する %。PPTX も同じ割合）。枠いっぱいに伸ばさず、かたまりを上下の真ん中に（人の指摘 12/18: 箱が縦に伸びて間延びする）
FLOW_ARROW_CQW = 2.4      # 行のあいだの ↓ の高さ
FLOW_LABEL = 0.45         # 名前の列の幅の比の下限（実際は一番長い名前が 1 行に入る幅。上限 FLOW_LABEL_MAX）
FLOW_LABEL_MAX = 0.55


def flow_label_chars(data):
    """縦の流れの名前の列の幅（本文の字数）。一番長い名前が 1 行に入る幅にして、補足の列の位置を全部の行でそろえる。"""
    import deck_model
    return max([deck_model.chars(x.get("label", "")) for x in data.get("steps") or []] + [1]) + 0.6
COMPARE_WIDTHS = (0.45, 0.55)
COMPARE_PAD_CQW = 2.0     # 縦線の両側の余白


def compare_cols(data):
    """2 列の対比を「列の幅の比（足して 1）・列ごとの見出しと項目 [{t, add}]」にする。HTML と PPTX が同じものを描く。"""
    w = data.get("widths") or COMPARE_WIDTHS
    tot = float(w[0]) + float(w[1])
    out = []
    for c in data["cols"]:
        a = c.get("add_from")
        a = len(c["items"]) if a is None else a
        out.append({"head": c["head"], "items": [{"t": ("＋ " if i >= a else "") + t, "add": i >= a} for i, t in enumerate(c["items"])]})
    return [float(w[0]) / tot, float(w[1]) / tot], out


def _flow_html(data):
    e = _html.escape
    cells = []
    for i, x in enumerate(data["steps"]):
        if i:
            cells.append('<div class="fl-arrow">↓</div>')
        note = f'<div class="fl-n">{e(x["note"])}</div>' if x.get("note") else ""
        cells.append(f'<div class="fl{" fl-hl" if x.get("hl") else ""}"><div class="fl-l">{e(x["label"])}</div>{note}</div>')
    return (f'<div class="pt pt-flow_steps" style="--lw:{flow_label_chars(data):g}"><div class="pt-grid fl-col">'
            f'{"".join(cells)}</div></div>')


_FORMULA_RE = None


def _nowrap_formula(t):
    """式（空白を含まない英数字・記号・添字の並び）を途中で折り返さない（人の指摘 12/18: 式が途中で折り返される）。"""
    import re
    global _FORMULA_RE
    if _FORMULA_RE is None:
        _FORMULA_RE = re.compile(r"[A-Za-z0-9θαβγμσ₀-₉⁰-⁹_+\-−·×/()=^.,]{4,}(?:\s*[+\-−=]\s*[A-Za-z0-9θαβγμσ₀-₉⁰-⁹_+\-−·×/()=^.,]+)*")
    out, pos = [], 0
    for m in _FORMULA_RE.finditer(t):
        out.append(_html.escape(t[pos:m.start()]))
        out.append(f'<span class="nw">{_html.escape(m.group(0))}</span>')
        pos = m.end()
    out.append(_html.escape(t[pos:]))
    return "".join(out)


def _compare_html(data):
    e = _html.escape
    ws, cols = compare_cols(data)
    cells = []
    for k, c in enumerate(cols):
        items = "".join(f'<li class="{"lc-add" if it["add"] else ""}">{_nowrap_formula(it["t"])}</li>' for it in c["items"])
        cells.append(f'<div class="lc lc-{k}"><div class="lc-h">{e(c["head"])}</div><ul>{items}</ul></div>')
    return (f'<div class="pt pt-list_compare"><div class="pt-grid lc-row" style="grid-template-columns:{ws[0]:.4f}fr {ws[1]:.4f}fr">'
            f'{"".join(cells)}</div></div>')


def _cycle_html(data):
    e = _html.escape
    xs, focus = data["steps"], data.get("focus")
    cols = f" {CYCLE_ARROW_CQW}cqw ".join(["minmax(0,1fr)"] * len(xs))
    cells = []
    for i, x in enumerate(xs):
        if i:
            cells.append('<div class="cy-arrow">→</div>')
        inner = f'<b>{e(x["label"])}</b>' + (f'<p>{e(x["text"])}</p>' if x.get("text") else "")
        cells.append(f'<div class="cy{" cy-focus" if i == focus else ""}">{inner}</div>')
    back = f'<span>{e(data["back"])}</span>' if data.get("back") else ""
    return (f'<div class="pt pt-cycle"><div class="cy-row" style="grid-template-columns:{cols}">{"".join(cells)}</div>'
            f'<div class="cy-back" style="--n:{len(xs)};--k:{data.get("back_to") or 0}"><i></i>{back}</div></div>')


CYCLE_ARROW_CQW = 3.0   # 段と段のあいだ（→ の幅）。スライド幅に対する %


def _chart_html(part_id, data):
    e = _html.escape
    g = chart(part_id, data)
    pc = lambda v: f"{100 * v:.3f}%"  # noqa: E731
    out = [f'<div class="ch-unit">{e(g["unit"])}</div>' if g["unit"] else ""]
    if g["legend"]:
        out.append('<div class="ch-legend">' + "".join(f'<span><i class="ch-{s}"></i>{e(t)}</span>' for s, t in g["legend"]) + "</div>")
    out.append(f'<div class="ch-base" style="top:{pc(g["base"])}"></div>')
    for bar in g["bars"]:
        out.append(f'<b class="ch-{bar["shade"]}" style="left:{pc(bar["x"])};top:{pc(bar["y"])};width:{pc(bar["w"])};height:{pc(bar["h"])}"></b>')
    for ln in g["lines"]:
        out.append(f'<u style="left:{pc(ln["x1"])};top:{pc(ln["y1"])};width:{pc(ln["x2"] - ln["x1"])}"></u>')
    for t in g["texts"]:
        cls = "ch-t ch-" + t["at"] + (" ch-b" if t.get("bold") else "") + (" ch-on-dark" if t.get("dark") else "")
        out.append(f'<span class="{cls}" style="left:{pc(t["x"])};top:{pc(t["y"])};width:{pc(t["w"])}">{e(t["t"])}</span>')
    return f'<div class="pt pt-{e(part_id)} pt-chart">{"".join(out)}</div>'


def _stats_html(part_id, data):
    e = _html.escape
    xs = data["items"]
    arrow = part_id == "big_stat_pair" and data.get("arrow")
    cells = []
    for i, x in enumerate(xs):
        if arrow and i == 1:
            cells.append('<div class="st-arrow">→</div>')
        cells.append(f'<div class="st"><div class="st-l">{e(x["label"])}</div><div class="st-v">{e(x["value"])}</div>'
                     + (f'<div class="st-n">{e(x["note"])}</div>' if x.get("note") else "") + "</div>")
    return f'<div class="pt pt-{e(part_id)} pt-stats"><div class="st-row">{"".join(cells)}</div></div>'


def _chev_html(part_id, data):
    e = _html.escape
    key = "steps" if part_id == "chevron_steps" else "phases"
    xs, focus = data[key], data.get("focus")
    heads = "".join(f'<div class="cv{" cv-first" if i == 0 else ""}{" cv-focus" if i == focus else ""}"><span>{e(x["label"])}</span></div>'
                    for i, x in enumerate(xs))
    whens = "".join(f'<div class="cv-when">{e(x.get("when", ""))}</div>' for x in xs) if any(x.get("when") for x in xs) else ""
    body = ""
    for x in xs:
        inner = (f'<p>{e(x["text"])}</p>' if x.get("text") else "")
        if x.get("items"):
            inner += "<ul>" + "".join(f"<li>{e(t)}</li>" for t in x["items"]) + "</ul>"
        body += f"<div>{inner}</div>"
    row = lambda cls, c: f'<div class="{cls}" style="--n:{len(xs)}">{c}</div>' if c else ""  # noqa: E731
    return f'<div class="pt pt-{e(part_id)}">{row("cv-row cv-w", whens)}{row("cv-row", heads)}{row("cv-row cv-body", body)}</div>'


def _gantt_html(data):
    e = _html.escape
    ps, rows, n = data["periods"], data["rows"], len(data["periods"])
    pct = lambda v: f"{100 * v / n:.3f}%"  # noqa: E731
    head = '<div class="gt-l"></div><div class="gt-t gt-h">' + "".join(f'<span style="left:{pct(i)};width:{pct(1)}">{e(p)}</span>' for i, p in enumerate(ps)) + "</div>"
    ms = data.get("milestones") or []
    mrow = ""
    if ms:
        mrow = '<div class="gt-l"></div><div class="gt-t gt-m">' + "".join(
            f'<span style="left:{pct(m["at"])}">▲ {e(m.get("label", ""))}</span>' for m in ms) + "</div>"
    grid = "".join(f'<i style="left:{pct(i)}"></i>' for i in range(1, n))
    body = "".join(f'<div class="gt-l">{e(r.get("label", ""))}</div><div class="gt-t">{grid}'
                   f'<b class="{"gt-focus" if r.get("focus") else ""}" style="left:{pct(r["start"])};width:{pct(r["end"] - r["start"] + 1)}"></b></div>'
                   for r in rows)
    rows = "2.2cqw " + ("2.2cqw " if ms else "") + f"repeat({len(rows)},minmax(2.2cqw,{GANTT_ROW_MAX_CQW}cqw))"
    return f'<div class="pt pt-gantt"><div class="gt" style="grid-template-rows:{rows};flex:1;max-height:max-content">{head}{mrow}{body}</div></div>'


# 表が箱の高さに入りきらないとき、HTML で表の字を縮める（PPTX は入りきらないとき行と字を縮める。HTML は文字が折り返して
# 行が伸びるので、CSS だけでは測れない。描いたあとに測って --pk（字の倍率・既定 1・下限 PK_MIN）を下げる）。
# 発表ビューは非表示のスライドの大きさが 0 なので、見えたとき（ResizeObserver）にも測り直す。
PK_MIN = 0.55
FIT_JS = """(function(){
var MIN=%s;
function fit(pt){
  var g=pt.querySelector('.pt-grid'); if(!g||!pt.clientHeight) return;
  pt.style.removeProperty('--pk');
  var k=1;
  function over(){return g.scrollHeight>g.clientHeight+1||pt.scrollHeight>pt.clientHeight+1||g.scrollWidth>g.clientWidth+1;}
  while(over()&&k>MIN){k=Math.round((k-0.05)*100)/100;pt.style.setProperty('--pk',k);}
}
var pts=[].slice.call(document.querySelectorAll('.pt'));
if(typeof ResizeObserver==='function'){var ro=new ResizeObserver(function(es){es.forEach(function(e){fit(e.target);});});pts.forEach(function(p){ro.observe(p);});}
else{pts.forEach(fit);window.addEventListener('resize',function(){pts.forEach(fit);});}
})();""" % PK_MIN


PART_CSS = """
.fig.has-part .fig-box{border:0;background:none;align-items:stretch;justify-content:flex-start}
.pt{width:100%;height:100%;display:flex;flex-direction:column;justify-content:center;gap:.9cqw;font-size:calc(var(--fs-body) * var(--pk,1));line-height:1.45;color:var(--ink);text-align:left}
/* 上下のつり合い: 表とガントは行を ROW_MAX まで高くして埋め、それでも余れば上下の真ん中に置く（PPTX も同じ） */
.pt-grid{display:grid;column-gap:1.2cqw;min-height:0}
.pt-c,.pt-h{display:flex;align-items:center}
.pt-h{font-weight:700;padding:.35cqw 0;border-bottom:2px solid var(--ink)}
.pt-c{padding:.45cqw 0;border-bottom:1px solid var(--line)}
.pt-c.pt-last{border-bottom:0}
/* 三線表（data.rules = "three"）: 見出しの上と表の下に太い線・見出しの下に細い線だけ。線が列の間で切れないよう列の間は余白で空ける */
.pt-three .pt-grid{column-gap:0}
.pt-three .pt-h,.pt-three .pt-c{padding-right:1.2cqw}
.pt-three .pt-h{border-top:2.5px solid var(--ink);border-bottom:1px solid var(--ink)}
.pt-three .pt-c{border-bottom:1px solid var(--line);padding-top:1.1cqw;padding-bottom:1.1cqw}   /* 行のあいだに薄い罫線（人の指摘 12/18） */
.pt-three .pt-c.pt-last{border-bottom:2.5px solid var(--ink)}
.pt-sc{justify-content:center;text-align:center}
.pt-sym{width:1.5em;height:1.5em;flex:none}
.pt-hl{color:var(--emphasis)}
.pt-h.pt-hl{color:var(--emphasis)}
.pt-b{font-weight:700}
.pt-ball{display:flex;align-items:center}
.pt .hb{width:1.6em;height:1.6em;color:var(--ink);flex:none}
.pt-legend{display:flex;flex-wrap:wrap;gap:1.6cqw;justify-content:flex-end;color:var(--muted);font-size:var(--fs-caption)}
.pt-legend span{display:inline-flex;align-items:center;gap:.4em}
.pt-legend .hb{width:1.2em;height:1.2em}
.cv-row{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));column-gap:.6cqw}
.cv{height:5cqw;display:flex;align-items:center;justify-content:center;padding:0 2.2cqw;background:color-mix(in srgb,var(--ink) 9%,#fff);font-weight:700;text-align:center;line-height:1.25;
  clip-path:polygon(0 0,calc(100% - 1.6cqw) 0,100% 50%,calc(100% - 1.6cqw) 100%,0 100%,1.6cqw 50%)}
.cv.cv-first{clip-path:polygon(0 0,calc(100% - 1.6cqw) 0,100% 50%,calc(100% - 1.6cqw) 100%,0 100%)}
.cv.cv-focus{background:var(--ink);color:var(--paper)}
.cv-when{font-size:var(--fs-caption);color:var(--muted);text-align:center;padding-bottom:.4cqw}
.cv-body>div{padding:1cqw .6cqw 0}
.cv-body p{margin:0}
.cv-body ul{margin:0;padding:0;list-style:none}
.cv-body li{margin:.2cqw 0}
.gt{display:grid;grid-template-columns:22% 1fr;row-gap:.7cqw;align-items:center}
.gt-t{position:relative;height:100%;min-height:2.2cqw}
.gt-h{height:2.2cqw;border-bottom:2px solid var(--ink)}
.gt-m{height:2.2cqw}
.gt-h span{position:absolute;top:0;text-align:center;font-weight:700;font-size:var(--fs-caption)}
.gt-m span{position:absolute;top:0;transform:translateX(-.55em);font-size:var(--fs-caption);white-space:nowrap}
.gt-t i{position:absolute;top:-.35cqw;bottom:-.35cqw;border-left:1px solid var(--line)}
.gt-h i,.gt-m i{display:none}
.gt-t b{position:absolute;top:50%;height:1.5cqw;transform:translateY(-50%);background:color-mix(in srgb,var(--ink) 45%,#fff)}
.gt-t b.gt-focus{background:var(--ink)}
.gt-l{font-weight:700;padding-right:1cqw}
.st-row{display:flex;align-items:stretch;justify-content:center;gap:3cqw}
.st{flex:1;min-width:0;border-top:2px solid var(--ink);padding-top:1.2cqw;display:flex;flex-direction:column;gap:.6cqw}
.st-l{font-weight:700}
.st-v{font-size:var(--fs-cover);font-weight:700;line-height:1.1}
.pt-kpi_dashboard .st-v{font-size:var(--fs-numeral)}
.st-n{color:var(--muted);font-size:var(--fs-caption)}
.st-arrow{flex:none;align-self:center;font-size:var(--fs-cover);color:var(--muted)}
.pt-chart{position:relative;height:100%;min-height:18cqw}
.pt-chart b,.pt-chart u,.pt-chart .ch-t,.pt-chart .ch-base{position:absolute}
.pt-chart b{display:block}
.ch-dark{background:color-mix(in srgb,var(--ink) 55%,#fff)}
.ch-mid{background:color-mix(in srgb,var(--ink) 35%,#fff)}
.ch-light{background:color-mix(in srgb,var(--ink) 18%,#fff)}
.pt-chart u{border-top:1px solid var(--muted);height:0}
.ch-base{left:0;right:0;border-top:1px solid var(--ink)}
.ch-t{text-align:center;line-height:1.2}
.ch-above{transform:translateY(calc(-100% - .3cqw))}
.ch-below{padding-top:.5cqw;font-size:var(--fs-caption)}
.ch-inside{transform:translateY(-50%);font-size:var(--fs-caption)}
.ch-on-dark{color:var(--paper)}
.ch-b{font-weight:700}
.ch-unit{position:absolute;left:0;top:0;font-size:var(--fs-caption);color:var(--muted)}
.ch-legend{position:absolute;right:0;top:0;display:flex;gap:1.4cqw;font-size:var(--fs-caption);color:var(--muted)}
.ch-legend span{display:inline-flex;align-items:center;gap:.4em}
.ch-legend i{display:inline-block;width:.9em;height:.9em}
.cy-row{display:grid;align-items:stretch}
.cy{display:flex;flex-direction:column;justify-content:center;gap:.4cqw;min-height:6.5cqw;padding:1.2cqw 1cqw;text-align:center;border-radius:.6cqw;background:color-mix(in srgb,var(--ink) 9%,#fff)}
.cy p{margin:0}
.cy.cy-focus{background:var(--ink);color:var(--paper)}
.cy-arrow{display:flex;align-items:center;justify-content:center;color:var(--muted)}
/* 戻りの線: 最後の段の真ん中から下へ・左へ・最初の段の真ん中へ上がる（▲）。左右の端は段の真ん中 */
.cy-back{position:relative;height:2.6cqw;margin:0 calc((100% - (var(--n) - 1) * 3cqw) / var(--n) / 2);margin-left:calc(var(--k,0) * ((100% - (var(--n) - 1) * 3cqw) / var(--n) + 3cqw) + (100% - (var(--n) - 1) * 3cqw) / var(--n) / 2);border:1.5px solid var(--muted);border-top:0}
.cy-back i{position:absolute;left:0;top:-.2cqw;transform:translate(-50%,-50%);width:0;height:0;border:.55cqw solid transparent;border-bottom:.8cqw solid var(--muted);border-top:0}
.cy-back span{position:absolute;left:0;right:0;top:100%;padding-top:.4cqw;text-align:center;color:var(--muted);font-size:var(--fs-caption)}
.pt-cycle{gap:0}
.pt-cycle .cy-row{margin-bottom:.9cqw}
.pt-cycle:has(.cy-back span){padding-bottom:2.4cqw}
.ln-svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.ln{fill:none;stroke:color-mix(in srgb,var(--ink) 45%,#fff);stroke-width:1.5px;vector-effect:non-scaling-stroke}
.ln.ln-focus{stroke:var(--ink);stroke-width:2.5px}
.ln-ref{stroke:var(--muted);stroke-width:1px;stroke-dasharray:4 3;vector-effect:non-scaling-stroke}
.ln-ref-t{transform:translateY(calc(-100% - .2cqw));font-size:var(--fs-caption);color:var(--muted);text-align:left}
.pt-chart i.ln-dot{position:absolute;width:.8cqw;height:.8cqw;border-radius:50%;transform:translate(-50%,-50%);background:color-mix(in srgb,var(--ink) 45%,#fff)}
.pt-chart i.ln-dot.ln-focus{background:var(--ink)}
.ln-end{position:absolute;transform:translateY(-50%);line-height:1.25;color:var(--muted)}
.ln-end.ln-focus{color:var(--ink);font-weight:700}
.ln-end em{font-style:normal;font-size:var(--fs-caption);padding:.1cqw .5cqw;border:1px solid currentColor;border-radius:1cqw;white-space:nowrap}
.ln-xunit{color:var(--muted);text-align:right}
.pt-arrow{justify-content:center;color:var(--muted);border-bottom:0}
.pt-h.pt-h-arrow{border-bottom:0}
.mx-area{position:absolute;border-left:1.5px solid var(--ink);border-bottom:1.5px solid var(--ink)}
.mx-area i{position:absolute;background:var(--line)}
.mx-v{left:50%;top:0;bottom:0;width:1px}
.mx-h{top:50%;left:0;right:0;height:1px}
.mx-t{position:absolute;white-space:nowrap;line-height:1.25}
.mx-top{transform:none}
.mx-bottom{transform:translateY(-100%)}
.mx-below{padding-top:.5cqw}
.mx-mid{transform:translateY(-50%)}
.mx-c{transform:translateX(-50%);text-align:center}
.mx-r{text-align:right}
.mx-muted{color:var(--muted)}
.mx-small{font-size:var(--fs-caption)}
.pt-chart i.mx-dot{position:absolute;width:1cqw;height:1cqw;border-radius:50%;transform:translate(-50%,-50%);background:color-mix(in srgb,var(--ink) 45%,#fff)}
.pt-chart i.mx-dot.mx-focus{background:var(--ink);width:1.3cqw;height:1.3cqw}
.mx-item{position:absolute;transform:translate(1cqw,-50%);white-space:nowrap;line-height:1.2}
.mx-item.mx-focus{font-weight:700}
/* 縦の流れ・2 列の対比: 塗り・帯・影なし。細い灰色の線（#9a9a9a）とアクセント色 1 色だけ */
.pt-flow_steps .pt-grid{display:flex;flex-direction:column;justify-content:center;flex:1;column-gap:0}
.fl{flex:none;height:5.2cqw;min-height:0;display:grid;grid-template-columns:min(max(calc(var(--lw,8) * 1.15em),45%),55%) minmax(0,1fr);column-gap:1.6cqw;align-items:center;padding:.4cqw 1.9cqw;border:1.5px solid #9a9a9a}
.fl.fl-hl{border:2px solid var(--emphasis)}
.fl-l{font-weight:700;white-space:nowrap;font-size:1.15em}
.fl.fl-hl .fl-l{color:var(--emphasis)}
.fl-n{color:var(--muted)}
.fl-arrow{flex:none;height:2.4cqw;display:flex;align-items:center;justify-content:center;color:#9a9a9a;line-height:1}
.pt-list_compare .pt-grid{flex:none}
.pt-list_compare{font-size:calc(var(--fs-body) * 1.15)}   /* 対比と流れ図の名前は本文の 1.15 倍（前の版 23px・24px。人の指摘 12/18） */
.lc{display:flex;flex-direction:column;min-width:0}
.lc-0{padding-right:2cqw}
.lc-1{padding-left:2cqw;border-left:1.5px solid #9a9a9a}
.lc-h{font-weight:700;padding-bottom:.6cqw;border-bottom:1px solid var(--ink)}
.lc ul{flex:none;margin:1.7cqw 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:1.7cqw}   /* 項目は詰めて固まりに（高さいっぱいに広げない） */
.lc li.lc-add{color:var(--emphasis);font-weight:700}
.lc .nw{white-space:nowrap}
"""
