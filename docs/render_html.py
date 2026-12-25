"""計画（deck_model.plan の戻り値）→ 自己完結 HTML の 3 ビュー。

  present.html  発表ビュー（スライドだけ・キー／タップで送る・16:9・印刷できる）
  review.html   確認ビュー（スライド＋ノート＋警告。警告はここにだけ出す）
  list.html     一覧ビュー（縮小を並べる）
  read.html     読み上げビュー（スライド＋ノートを端末の声で読む。今の文を光らせ、文を押すとそこから・次の枚へ自動で送る）
  script.html   原稿（全ページのノートを 1 つの読み物に。ページごとの字数と 1 分 N 字で見た時間・スマホでも読める）

描いた要素はすべて data-id（= deck.json のノード id）を持つ。スライド全体と、スライドのタイトル
（data-part="title"）・ノート（data-part="notes"）は、どちらもスライドの id を持つ。
文言ではない要素（警告・提案・発表者・予備の見出しなど）は data-part で分ける（直接編集では付箋だけ・page_edit.py）。
確認ビューと発表ビューには直接編集（page_edit.py・page_edit.js）が入る。
外部の CSS / JS / フォントは読まない（どこに置いても同じに見えるように）。
"""
import html
import re
from pathlib import Path

import card_refs
import deck_model
import math_linear
import fresh_eye
import part_draw
import parts
import page_edit

# 見た目の既定値。tazuna.config.json の theme（と layout）で上書きできる（キーは DECK_FORMAT.md）。PPTX も同じ値を使う
GOTHIC = '"Yu Gothic UI","Yu Gothic","Hiragino Kaku Gothic ProN",Meiryo,"IPAPGothic","Noto Sans JP",sans-serif'
DEFAULT_THEME = {
    "colors": {
        "paper": "#FFFFFF",    # スライドの地
        "canvas": "#F7F6F3",   # ページの地（スライドの外）・図の枠の地
        "ink": "#111111",      # 文字と ❶❷❸
        "muted": "#787774",    # 補助の文字
        "line": "#EAEAEA",     # 罫線
        "accent": "#9F2F2D",   # 予備スライドの見出しと警告の文字（赤は良くないことを表すので、強調には使わない）
        "emphasis": "#1F5FA8", # 図・表の中の「言いたい所」の強調（流れ図の強調の段・表の推す列・足したもの）
        "warn_bg": "#FDEBEC",  # 警告の地
        "todo_bg": "#FFE766",  # 未確定の印（[要確認: …]）の蛍光ペン
    },
    "fonts": {  # 先頭の書体名が PPTX の書体になる（既定 Yu Gothic UI）
        "heading": GOTHIC,
        "body": GOTHIC,
        "mono": '"IBM Plex Mono","SF Mono",ui-monospace,monospace',
    },
    # 文字の大きさは 4 段だけ（pt。スライド幅 13.333in = 960pt 基準）。メッセージの 1 文 > 章の名前・アクションタイトル > 本文 > キャプション
    # cover は表紙の題だけの例外（4 段の外。ほかでは使わない）。numeral は列の数字 01 02 03 だけの例外（細い字・補助の文字色）
    "type_scale": {"cover": 35, "heading": 24, "title": 20, "body": 15, "caption": 12, "numeral": 36},
    # 図＋説明の図の幅（中身の幅に対する割合。残りが右の文）。図の種類で 2 段: 画像・グラフは 7 割、文字の多い部品（表・流れ図・2 列の対比）は 6 割
    # （人の指摘 12/18: 前の版はページごとに比を変えていて、その方がバランスが良い。スライドの figure_ratio が最優先）
    "layout": {"figure_text_ratio": 0.7, "figure_text_ratio_text": 0.6},
}
SLIDE_PT = 960  # スライド幅（pt）


def first_family(stack):
    """CSS の font-family の並びから先頭の書体名を取り出す（PPTX 用）。"""
    return str(stack or "").split(",")[0].strip().strip('"').strip("'")


MARKS = "❶❷❸❹❺❻❼❽❾"
KIND_JA = {"deck": "講演", "claim": "主張", "pillar": "柱", "evidence": "根拠", "point": "要素", "chapter": "章", "slide": "スライド", "text": "文", "figure": "図"}


def esc(s):
    return html.escape(str(s if s is not None else ""), quote=True)


def rich(s):
    """esc に、未確定の印（[要確認: …] [TODO: …]・全角も）を黄色の蛍光ペン（tz-todo）で囲む処理を足したもの。文言の表示にはこちらを使う。"""
    text, out, pos = str(s if s is not None else ""), [], 0
    for m in deck_model.TODO_RE.finditer(text):
        out.append(_bold(text[pos:m.start()]))
        out.append(f'<span class="tz-todo">{esc(m.group(0))}</span>')
        pos = m.end()
    out.append(_bold(text[pos:]))
    return "".join(out)


def _bold(s):
    """esc に、強調 `**…**` を <b> にする処理を足したもの（PPTX は太字の run。印は字数に数えない）。"""
    return "".join(f"<b>{esc(t)}</b>" if b else esc(t) for t, b in deck_model.bold_runs(s)) if "**" in s else esc(s)


def p_(n):
    v = n.get("props")
    return v if isinstance(v, dict) else {}


def text_heavy(figs):
    """図がどれも文字の多い部品（表・流れ図・2 列の対比）か。図＋説明で図の幅を figure_text_ratio_text にする（PPTX も同じ）。"""
    return bool(figs) and all(p_(f).get("part") in part_draw.TEXT_PARTS and not p_(f).get("image") for f in figs)


def figure_ratio(theme, slide_props, figs):
    """図＋説明の図の幅の割合。スライドの figure_ratio → 文字の多い部品なら figure_text_ratio_text → figure_text_ratio（PPTX も同じ）。"""
    r = slide_props.get("figure_ratio")
    if isinstance(r, (int, float)) and not isinstance(r, bool):
        return float(r)
    lay = dict(DEFAULT_THEME["layout"], **((theme or {}).get("layout") or {}))
    if text_heavy(figs):
        return float(lay.get("figure_text_ratio_text", lay["figure_text_ratio"]))
    return float(lay["figure_text_ratio"])


def theme_css(theme):
    c, f = dict(DEFAULT_THEME["colors"], **theme["colors"]), theme["fonts"]
    v = ";".join(f"--{k.replace('_', '-')}:{val}" for k, val in c.items())
    v += f";--font-head:{f['heading']};--font-body:{f['body']};--font-mono:{f['mono']}"
    for k, pt in theme["type_scale"].items():  # pt → スライド幅に対する cqw
        v += f";--fs-{k}:{pt * 100 / SLIDE_PT:.4f}cqw"
    lay = dict(DEFAULT_THEME["layout"], **(theme.get("layout") or {}))
    r = float(lay["figure_text_ratio"])
    rt = float(lay.get("figure_text_ratio_text", r))
    v += f";--fig-ratio:{r:g};--text-ratio:{1 - r:g}"
    return ":root{" + v + "}" + f".slide.fr-text{{--fig-ratio:{rt:g};--text-ratio:{1 - rt:g}}}"


# スライドの中の寸法はすべて cqw（スライド幅に対する %）。同じ HTML が発表・確認・一覧のどの幅でも同じ比率で縮む
SLIDE_CSS = """
.tz-placed{position:absolute!important;margin:0!important;box-sizing:border-box;z-index:2}
.tz-spacer{visibility:hidden!important;pointer-events:none!important}
*{box-sizing:border-box;margin:0;padding:0}
.frame{width:100%}
.tz-todo{background:var(--todo-bg);color:var(--ink);border-radius:2px;box-shadow:0 0 0 .12em var(--todo-bg)}
.slide{container-type:inline-size;position:relative;width:100%;aspect-ratio:16/9;overflow:hidden;background:var(--paper);color:var(--ink);font-family:var(--font-body);line-height:1.35;border:1px solid var(--line)}
/* 余白は PPTX と同じ: 上は見出しの帯から・左右 0.5in・下 0.2in（1in = 7.5cqw）。図に空きを回す */
.slide .in{position:absolute;inset:0;padding:0 3.75cqw 1.5cqw;display:flex;flex-direction:column;gap:0}
/* 章の名前: いちばん上の帯（24pt の 1 行＋空き = PPTX と同じ）の上下中央・アクションタイトルと同じ大きさの太字・左右の中央。
   アクションタイトル: 帯のすぐ下に、その行数（1 行か 2 行）ぶんだけの箱（行間 1.2・罫線なし）。本体まで 1.7cqw（前の版と同じ空き。人の指摘 12/18） */
.s-sec{flex:none;height:calc(var(--fs-heading) * 1.5 + 1.925cqw);display:flex;align-items:center;justify-content:center;font-family:var(--font-head);font-weight:700;font-size:var(--fs-title);line-height:1.2;color:var(--ink);text-align:center}
.s-title{flex:none;display:flex;align-items:center;padding:0;font-family:var(--font-head);font-weight:400;font-size:var(--fs-title);line-height:1.2;margin-bottom:1.7cqw}
.s-body{flex:1;min-height:0;display:flex;gap:2.25cqw}
.pts{list-style:none;display:flex;flex-direction:column;gap:calc(var(--fs-body) * .6);font-size:var(--fs-body);line-height:1.4}
/* 図＋説明の説明: 行の高さ 1.6・項目のあいだは字 1 つぶん（人の指摘 12/18: 前の版の方が読みやすい。間が広いと項目が塊で分かれる） */
.L-figure_text>.in>.s-body>.pts,.L-figure_only>.in>.s-body>.pts{line-height:1.6;gap:var(--fs-body)}
/* 表・流れ図は中身の高さで、上下の真ん中に。注は表のすぐ下（人の指摘 12/18: 枠いっぱいに伸ばすと間延びし、注が離れる） */
.fig.has-part:has(.pt-three,.pt-flow_steps,.pt-list_compare){justify-content:center}
.fig.has-part:has(.pt-three,.pt-flow_steps,.pt-list_compare) .fig-box{flex:none}
.pts li{display:flex;gap:.8cqw}
.pts li::before{content:"–";flex:none}
.pts li.mk::before{display:none}
.mk-g{flex:none;color:var(--ink);font-weight:700}
.fig{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;gap:.4cqw}
.fig-box{flex:1;min-height:0;position:relative;border:1px solid var(--line);background:var(--canvas);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.6cqw}
/* 画像の無い図の枠: 図の箱の高さいっぱい。種類の名前は上・❶❷❸ は横に等間隔で中段（PPTX と同じ） */
.fig:not(.has-img) .fig-box{justify-content:flex-start;padding:1.125cqw 0}
.fig:not(.has-img) .fig-marks{flex:1;align-self:stretch;align-items:center;justify-content:space-around;gap:0}
.fig-img{flex:1;min-height:0;max-width:100%;object-fit:contain}
.fig.has-img .fig-box{border:0;background:none}   /* 画像・描いた部品の図に枠も地の色も付けない（枠は画像の無い枠だけ） */
.fig-kind{font-size:var(--fs-body);color:var(--muted)}
.fig-marks{display:flex;gap:1cqw;color:var(--ink);font-size:var(--fs-body);font-weight:700}
.fig figcaption{font-size:var(--fs-caption);color:var(--muted);line-height:1.6}
/* 図の題（グラフ・表）: 図の上の真ん中・本文の字・太字・字の下だけに線（人の指摘 12/18。PPTX も同じ） */
.fig-h{flex:none;text-align:center;font-size:var(--fs-body);font-weight:700;line-height:1.4;color:var(--ink);margin-bottom:.5cqw}
.fig-h span{border-bottom:max(.75px,.06cqw) solid var(--ink);padding-bottom:.15em}
.c-fig .fig-h{display:none}
/* 題のある画像の図は、題・画像・注を 1 つの塊にして上下の真ん中へ（画像の上下に空きを作らず、題を図のすぐ上に） */
.fig.has-img:has(>.fig-h){justify-content:center}
.fig.has-img:has(>.fig-h) .fig-box{flex:0 1 auto}
.fig.has-img:has(>.fig-h) .fig-img{flex:0 1 auto;height:auto;max-height:100%}
/* 正式な指定（後処理でしていた書き方）: 図の下の画像・重ねる小さな図・クリックで重ねる画像・次ページの案内・文の大きさ */
.fig-below{flex:none;max-width:100%;max-height:40%;object-fit:contain;align-self:center}
.fig-inset{position:absolute;width:calc(var(--sz,.3) * 100%);height:auto;max-height:60%;object-fit:contain;background:#fff;border:1px solid var(--line)}
.fig-inset.in-br{right:2%;bottom:2%}.fig-inset.in-bl{left:2%;bottom:2%}.fig-inset.in-tr{right:2%;top:2%}.fig-inset.in-tl{left:2%;top:2%}
.fig-reveal{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.stage .fig-reveal:not(.on){visibility:hidden}
.s-next{position:absolute;right:3.75cqw;bottom:1cqw;font-size:var(--fs-caption);color:var(--muted)}
/* 文の中の改行（\n）はそのまま改行にする（最終版で人が入れた改行を戻したもの。PPTX は行の区切り） */
.s-title,.s-lead,.pts li,.c-call,.cc h3,.fig figcaption,.s-next{white-space:pre-line}
/* 折り返しは文節で（語の途中で切らない）・題は行の長さをそろえ、最後の行に 1〜2 語だけ残さない（人の指摘 12/18: P.8 の題が「戻る」だけ次の行に落ちた） */
.s-title,.s-lead,.pts li,.c-call,.cc h3,.fig figcaption,.lc li,.fl-n{word-break:auto-phrase;text-wrap:pretty}
.s-title{text-wrap:balance}
.bs-caption:is(.L-figure_text,.L-figure_only,.L-summary) .pts{font-size:var(--fs-caption)}
/* ① 表紙 */
.L-cover .in{justify-content:center;gap:1.5cqw;padding-left:7.5cqw}
.mt{display:block;font-family:var(--font-mono);font-size:.8em;color:var(--muted);margin-top:.2em}
.mt .mth{font-size:1.15em;color:var(--ink)}
.s-lead{flex:none;margin:0 0 .75cqw;font-family:var(--font-head);font-weight:700;font-size:var(--fs-body);line-height:1.4;color:var(--ink)}
.L-message .s-lead{text-align:center;margin:1.5cqw 0 0}
.L-cover .s-title{display:block;height:auto;font-size:var(--fs-cover);font-weight:700;line-height:1.3;max-width:85%;margin:0;padding:0;border:0}
.L-cover .pts{font-size:var(--fs-body);color:var(--ink)}   /* 表紙: 題 35pt・副題は本文の大きさ・日付との間を広く（人の指摘 12/18: 前の版の方がバランスが良い） */
.L-cover .who{margin-top:3cqw}
.L-cover .pts li::before{display:none}
.L-cover .who{font-size:var(--fs-caption);color:var(--muted)}
/* ② 章扉・目次 */
.agenda{list-style:none;counter-reset:a;display:flex;flex-direction:column;gap:calc(var(--fs-body) * .5);font-size:var(--fs-body)}
.agenda li{counter-increment:a;color:var(--muted);display:flex;gap:1.5cqw}
.agenda li::before{content:counter(a,decimal-leading-zero)}
.agenda li.cur{color:var(--ink);font-weight:700}
/* ③ メッセージ: 言い切りを章の名前と同じ大きさで中央に */
.L-message .s-body{flex-direction:column;justify-content:center;align-items:center;text-align:center;gap:2cqw}
.L-message .s-title{display:block;height:auto;font-size:var(--fs-heading);font-weight:700;line-height:1.3;max-width:90%;text-wrap:balance;margin:0;padding:0;border:0}
.L-message .pts{color:var(--muted)}
.L-message .pts li::before{display:none}
/* ④ 図＋説明（主力）: 図 7 割・文 3 割。文は図の高さの中央に */
.L-figure_text .fig{flex:var(--fig-ratio)}
.L-figure_text .pts{flex:var(--text-ratio);justify-content:center}
/* 図が 2 つ以上: 上下（flow-col）か左右（flow-row）。どちらかは deck_model.figure_flow が決める（PPTX と同じ） */
.figs{flex:var(--fig-ratio,1);min-width:0;min-height:0;display:flex;gap:1.1cqw}
.figs.flow-col{flex-direction:column}
.figs.flow-row{flex-direction:row;gap:3cqw}
.figs>.fig,.L-figure_text .figs>.fig{flex:1 1 0;min-height:0}
/* ⑤ 図のみ */
.L-figure_only .s-body{flex-direction:column}
/* ⑥ 比較・⑧ 3 列（同じ見た目）: 地の色・枠は使わず、列の間は空きだけ（5cqw）。上ぞろえで、タイトルの罫線から 3cqw（0.4in）空ける。
   列の書き方は 2 通り（スライドの column_style。PPTX と同じ寸法）:
   numbers（既定）… 見出しの上に細い大きな数字 01 02 03（numeral 段・補助の文字色）。まとめは左に短いアクセントの線
   steps（順番があるとき）… 黒の小さな丸に 1 2 3（列の左端）・丸 1 から丸 3 を細い黒の線でつなぐ。まとめは文だけ
   見出しは本文の大きさの太字・文は行間 1.4・記号なし。列の頭・見出し・文の行は subgrid で全部の列にそろう */
.L-compare .s-body,.L-columns3 .s-body{flex-direction:column;justify-content:flex-start;padding:3cqw 0 0}
.cblock{flex:1;display:flex;flex-direction:column;justify-content:center;gap:3cqw;min-height:0}  /* 上下のつり合い: 列のかたまりを本体の真ん中に（PPTX と同じ） */
.cg{display:grid;grid-template-columns:repeat(var(--n),minmax(0,1fr));grid-template-rows:auto auto auto;column-gap:5cqw}
.cc{position:relative;display:grid;grid-row:span 3;grid-template-rows:subgrid;row-gap:0;min-width:0}
.cg.r4{grid-template-rows:auto auto auto auto}.cg.r4 .cc{grid-row:span 4}
.c-fig{display:flex;margin-bottom:1.2cqw;min-height:0}
.c-fig .fig-box{height:12cqw}
/* 列の頭の画像は列の幅いっぱい・縦横比のまま（上限 3 列 18cqw・2 列 26cqw。PPTX の COL_FIG_MAX と同じ） */
.c-fig .fig.has-img{width:100%}
.c-fig .fig.has-img .fig-box{height:auto;padding:0;border:0}
.c-fig .fig.has-img .fig-img{flex:none;width:100%;height:auto;max-height:18cqw;object-fit:contain}
.cg.r4[style*="--n:2"] .c-fig .fig.has-img .fig-img{max-height:26cqw}
.cg.r4[style*="--n:2"] .c-fig .fig-box{height:20cqw}   /* 2 列（比較）は列が広いので図を高く（PPTX と同じ比） */
.c-fig figcaption{display:none}
/* 列の頭に図があるとき: 丸・数字・見出し・図・文を列の中心にそろえ、丸どうしの線も中心から中心へ（PPTX と同じ） */
.cg.r4 .cc{justify-items:center;text-align:center}
.cg.r4 .c-fig{justify-content:center;width:100%}
.cs-steps .cg.r4 .cc:not(:last-child)::before{left:50%}
/* 画像の無い図の枠: 破線で「何を入れるか」を中央に（発表でも枠と分かる） */
.fig.ph .fig-box{border:1.5px dashed var(--muted);background:#fff;justify-content:center}
.fig.ph .fig-kind{color:var(--muted)}
/* 図の格子（slide.figure_grid）: 同じ行の隣どうしを → でつなぐ */
.fgrid{flex:var(--fig-ratio,1);display:grid;grid-template-columns:repeat(var(--g),minmax(0,1fr));column-gap:4cqw;row-gap:2cqw;min-width:0}
.L-figure_only .fgrid{flex:1}
.fgrid .fig{position:relative}
.fgrid .fig.arw::after{content:"→";position:absolute;right:-3.2cqw;top:45%;transform:translateY(-50%);font-size:var(--fs-body);color:var(--ink)}
.cc h3{font-size:var(--fs-body);font-weight:700;line-height:1.4;margin-bottom:.94cqw}
.cc .pts{gap:calc(var(--fs-body) * .4)}
.cc .pts li::before{display:none}
.c-num{font-size:var(--fs-numeral);font-weight:300;line-height:1.2;color:var(--muted);margin-bottom:1.1cqw}
.c-step{position:relative;z-index:1;width:4.2cqw;height:4.2cqw;border-radius:50%;background:color-mix(in srgb,var(--ink) 65%,#fff);color:var(--paper);font-size:var(--fs-title);font-weight:700;display:flex;align-items:center;justify-content:center;margin-bottom:1.56cqw}
.cs-steps .cc:not(:last-child)::before{content:"";position:absolute;left:2.1cqw;top:2.1cqw;width:calc(100% + 5cqw);border-top:1px solid color-mix(in srgb,var(--ink) 65%,#fff)}  /* 丸と線は濃いグレー（主役の文字より一段引く） */
.c-call{font-size:var(--fs-body);line-height:1.4;font-weight:700}
.cs-numbers .c-call{display:flex;align-items:baseline;gap:1.25cqw}
.cg.r4 + .c-call{text-align:center;justify-content:center;font-size:var(--fs-title)}  /* 列の頭に図がある（中央ぞろえ）ときは、まとめも中央・一段大きく */
.cs-numbers .c-call::before{content:"";flex:none;width:2.25cqw;align-self:center;border-top:2px solid var(--accent)}
/* ⑦ まとめ・行動喚起 */
.L-summary .pts{counter-reset:s}
.L-summary .s-body:not(:has(.fig)){align-items:center}   /* 文だけのまとめは上下の真ん中に（PPTX と同じ） */
.L-summary .s-body:not(:has(.fig)) .pts{flex:1}
.L-summary .pts li{counter-increment:s}
.L-summary .pts li::before{content:counter(s) "."}
.L-summary .pts li.r-hi{font-weight:700}
/* 文頭が **見出し** の項目: 見出しを題の大きさの太字で 1 行・本文を次の行に本文の大きさで。番号なし。項目は本体の高さを等分して均等に（PPTX と同じ） */
.L-summary .pts.has-lead{align-self:center;flex:1;gap:3.4cqw;justify-content:center}
.L-summary .pts.has-lead>li{flex:none;align-items:center}
.L-summary .pts li.ld{flex-direction:column;align-items:flex-start;justify-content:center;gap:.5cqw;font-weight:400}
.L-summary .pts li.ld::before{display:none}
.L-summary .pts li.ld .ld-h{font-family:var(--font-head);font-size:var(--fs-title);font-weight:700;line-height:1.3}
.L-summary .pts li.ld .ld-b{font-size:var(--fs-body);line-height:1.4}
/* まとめ＋右の小さな列（side）: 左 3・右 2、右は細い縦線で分け、見出し＋箇条書き */
.L-summary .s-body.has-side{display:grid;grid-template-columns:3fr 2fr;gap:3.5cqw}
.L-summary .has-side .side{display:flex;flex-direction:column;justify-content:center;gap:3.1cqw;border-left:1px solid var(--line);padding-left:2.5cqw;align-self:stretch}
.L-summary .has-side .side h3{font-size:var(--fs-body);font-weight:700;margin-bottom:.8cqw}
.L-summary .has-side .side .pts{gap:calc(var(--fs-body) * .5);line-height:1.5;font-size:var(--fs-body)}
.L-summary .has-side .side .pts li::before{content:"–";color:var(--muted)}
/* 予備スライド */
.L-appendix .s-sec{color:var(--accent)}
.L-appendix .pts li::before{display:none}
.L-appendix.L-figure_text .pts{justify-content:flex-start}
.role{flex:none;color:var(--muted)}
""" + math_linear.MATH_CSS + """
"""


def _marks_of(texts):
    return [p_(t)["mark"] for t in texts if isinstance(p_(t).get("mark"), int)]


def _li(t, cls="", summary=False):
    p = p_(t)
    ld = deck_model.split_lead(t.get("name")) if summary else None
    if ld:   # まとめの文頭の強調: 見出し 1 行（題の大きさ・太字）＋本文（本文の大きさ）。番号なし
        return (f'<li class="ld {cls}" data-id="{esc(t["id"])}"><span class="ld-h">{rich(ld[0])}</span>'
                + (f'<span class="ld-b">{rich(ld[1])}{_math(p)}</span>' if ld[1] or _math(p) else "") + '</li>')
    mk = p.get("mark")
    if isinstance(mk, int) and 1 <= mk <= len(MARKS):
        return f'<li class="mk {cls}" data-id="{esc(t["id"])}"><span class="mk-g">{MARKS[mk - 1]}</span><span>{rich(t.get("name"))}{_math(p)}</span></li>'
    txt = rich(t.get("name"))
    if "<b>" in txt or "tz-todo" in txt:   # li は flex なので、強調・印の入る文は 1 つの span に包む（包まないと <b> ごとに別の箱になって折り返しが崩れる）
        txt = f"<span>{txt}</span>"
    return f'<li class="{cls}" data-id="{esc(t["id"])}">{txt}{_math(p)}</li>'


def _math(p):
    """式（props.math）は文の下に小さく添える（Word では段落の後に数式で置く）。"""
    m = p.get("math")
    if not (isinstance(m, str) and m.strip()):
        return ""
    return f'<span class="mt">{math_linear.to_html(m) if math_linear.has_structure(m) else esc(m)}</span>'   # 添え字・分数は組んで見せる


def _side_groups(sp, body):
    """まとめの右の小さな列: スライドの side（見出しの並び）と、文の column（0 から）。[(見出し, [文…])…]。無ければ []。"""
    heads = sp.get("side")
    if not isinstance(heads, list) or not heads:
        return []
    return [(h, [t for t in body if p_(t).get("column") == k]) for k, h in enumerate(heads)]


def _pts(texts, typedef=None, summary=False):
    if not texts:
        return ""
    hi = {"結論"}
    lead = summary and any(deck_model.split_lead(t.get("name")) for t in texts)
    return (f'<ul class="pts{" has-lead" if lead else ""}">'
            + "".join(_li(t, "r-hi" if p_(t).get("role") in hi else "", summary) for t in texts) + "</ul>")


def _fig(f, marks=(), images=None, arrow=False):
    p = p_(f)
    src = (images or {}).get(f["id"])
    # ❶❷❸ は画像の無い枠にだけ描く。画像があれば印は画像の中に描いてある（重ねると二重になる・PPTX も重ねない）
    drawn = not src and part_draw.can_draw(p) and not part_draw.problems(p["part"], p["data"])
    # 描いた部品（表など）にも重ねない（印は表の中の言葉で指す）
    mk = "" if src or drawn else "".join(f"<span>{MARKS[m - 1]}</span>" for m in sorted(set(marks)) if 1 <= m <= len(MARKS))
    # 図ツールのアイコン（figure.icon）はストーリーボード用の下書きなので、スライドには描かない。
    # 画像が無い図は「何を入れる枠か」が分かる枠にする（PPTX と同じ）
    if drawn:   # 部品帳の描ける部品（表・評価表など）は、その場で描く（PPTX も同じ並び）
        inner = part_draw.html(p["part"], p["data"])
    else:
        inner = (f'<img class="fig-img" src="{esc(src)}" alt="{esc(f.get("name"))}" loading="lazy">' if src
                 else f'<span class="fig-kind">{esc(parts.place_label(p, PLACE.get(p.get("figure_type"), "図を入れる")))}</span>')
    cls = " has-img" if src else (" has-part" if drawn else " ph")
    if arrow:
        cls += " arw"
    im = images or {}
    fid = esc(f["id"])
    # 正式な指定: 図の下の画像（below_image）・重ねる小さな図（inset）・クリックで重ねる画像（reveal）。PPTX も同じ
    extra = ""
    for i, _ in enumerate(p.get("reveal") or []):
        r = im.get(f"{f['id']}:reveal-{i}")
        if r:
            extra += f'<img class="fig-reveal" data-id="{fid}" data-part="reveal-{i}" src="{esc(r)}" alt="" loading="lazy">'
    ins = p.get("inset") if isinstance(p.get("inset"), dict) else {}
    if im.get(f"{f['id']}:inset"):
        corner = ins.get("corner", "br") if ins.get("corner", "br") in deck_model.INSET_CORNERS else "br"
        extra += (f'<img class="fig-inset in-{corner}" style="--sz:{float(ins.get("size", 0.3)):g}" data-id="{fid}" data-part="inset" '
                  f'src="{esc(im[f["id"] + ":inset"])}" alt="" loading="lazy">')
    below = im.get(f"{f['id']}:below")
    below_html = f'<img class="fig-below" data-id="{fid}" data-part="below" src="{esc(below)}" alt="" loading="lazy">' if below else ""
    cap = deck_model.caption_of(f)
    hd = deck_model.heading_of(f)
    # 図の題（グラフ・表は既定で図の名前）: 図の上に下線つき。何の図かを先に分かってから読む（人の指摘 12/18）
    hd_html = (f'<div class="fig-h" data-id="{fid}" data-part="heading"><span>{rich(hd)}</span></div>' if hd else "")
    return (f'<figure class="fig{cls}" data-id="{fid}">{hd_html}<div class="fig-box">'
            + inner
            + (f'<div class="fig-marks">{mk}</div>' if mk else "")
            + extra
            + f'</div>{below_html}'
            # 注釈を差し替えたときだけ data-part="caption"（直接編集の書き換えは props.caption へ）。そうでなければ図の名前のまま
            + ((f'<figcaption data-id="{fid}" data-part="caption">' if isinstance(p.get("caption"), str) else "<figcaption>")
               + f'{rich(cap)}</figcaption>' if cap else "")
            + '</figure>')


PLACE = {"写真": "写真を貼る", "ダイアグラム": "図を入れる", "グラフ": "グラフを入れる", "表": "表を入れる", "イラスト": "イラストを入れる"}
COLUMN_STYLES = ("numbers", "steps")


def column_style(node):
    """列の書き方（props.column_style）。既定 numbers。古い column_marks: true も numbers（❶❷❸ は描かない）。"""
    v = p_(node).get("column_style")
    return v if v in COLUMN_STYLES else "numbers"


def _figs_html(s, figs, marks, im, deck_dir=None):
    """図のかたまり。スライドの figure_grid（n）があれば n 列の格子に並べ、同じ行の隣どうしを → でつなぐ（ストーリーボードと同じ）。
    図が 2 つ以上なら、上下か左右かを deck_model.figure_flow で決める（PPTX と同じ関数）。"""
    g = p_(s["node"]).get("figure_grid")
    if not (isinstance(g, int) and g > 0 and figs):
        cells = "".join(_fig(f, marks if i == 0 else (), im) for i, f in enumerate(figs))
        if len(figs) < 2:
            return cells
        return f'<div class="figs flow-{deck_model.figure_flow(figs, deck_dir)}">{cells}</div>'
    cells = "".join(_fig(f, (), im, arrow=(i % g != g - 1 and i != len(figs) - 1)) for i, f in enumerate(figs))
    return f'<div class="fgrid" style="--g:{g}">{cells}</div>'


def _col_figs(figs):
    """列の頭に置く図（figure の column）と、それ以外。"""
    by, rest = {}, []
    for f in figs:
        c = p_(f).get("column")
        (by.setdefault(c, []) if isinstance(c, int) else rest).append(f)
    return by, rest


def _columns_html(s, sid, col_figs=None, im=None):
    """比較・3 列の列のかたまり。列（data-part="col-N"）の頭に数字 01 か丸 1、見出し（column-N）と文。下にまとめ（3 列）。"""
    node = s["node"]
    n = s["layout"].get("columns", 2)
    heads = p_(node).get("columns") or []
    style = column_style(node)
    cols = ""
    for c, ts in enumerate((s.get("columns") or [[] for _ in range(n)])[:n]):
        h = heads[c] if c < len(heads) else ""
        top = (f'<span class="c-step" aria-hidden="true">{c + 1}</span>' if style == "steps"
               else f'<span class="c-num" aria-hidden="true">{c + 1:02d}</span>')
        cols += (f'<div class="cc" data-id="{sid}" data-part="col-{c}">{top}'
                 f'<h3 data-id="{sid}" data-part="column-{c}"><span>{rich(h)}</span></h3>'
                 + (f'<div class="c-fig">{"".join(_fig(f, (), im) for f in col_figs.get(c, []))}</div>' if col_figs else "")
                 + f'{_pts(ts) or "<div></div>"}</div>')
    call = "".join(f'<p class="c-call" data-id="{esc(t["id"])}"><span>{rich(t.get("name"))}</span></p>' for t in s["callout"])
    r4 = " r4" if col_figs else ""   # 列の頭に図がある＝行が 1 つ増える
    return (f'<div class="s-body"><div class="cblock cs-{style}"><div class="cg{r4}" style="--n:{n}">{cols}</div>{call}</div></div>')


def slide_html(s, plan, total):
    """本編のスライド 1 枚。"""
    node, lay = s["node"], s["layout"].get("id", "")
    im = plan.get("figure_images") or {}
    sid = esc(node["id"])
    ch = s["chapter"]
    head = s["layout"].get("header")  # 目次（章扉・目次）は章の名前の代わりに型の見出し
    sec = (f'<p class="s-sec" data-id="{sid}" data-part="header">{esc(head)}</p>' if head
           else f'<p class="s-sec" data-id="{esc(ch["id"])}">{rich(ch.get("name"))}</p>')
    title = f'<h2 class="s-title" data-id="{sid}" data-part="title">{rich(s["title"])}</h2>'
    if p_(node).get("no_title") and not s["title"].strip():  # 題を置かない頁（概要など）: 題の行と罫線を出さない
        title = ""
    if s.get("lead") and lay != "cover":  # 結論 1 行（型 research）。題の罫線のすぐ下
        title += f'<p class="s-lead" data-id="{sid}" data-part="lead">{rich(s["lead"])}</p>'
    foot = ""  # フッター（資料の題・番号）は描かない。会社のスライドマスタが出す（PPTX と同じ）。番号は発表ビューの HUD
    sp = p_(node)
    if sp.get("next_hint"):   # 主張のページの右下に「実施例は次ページ」（PPTX も同じ場所）
        foot = f'<p class="s-next" data-id="{sid}" data-part="next_hint">{rich(sp["next_hint"])}</p>'
    style, cls = "", ""
    body = s["body"]
    figs = s["figures"]
    if isinstance(sp.get("figure_ratio"), (int, float)) and not isinstance(sp.get("figure_ratio"), bool):
        r = float(sp["figure_ratio"])
        style = f' style="--fig-ratio:{r:g};--text-ratio:{1 - r:g}"'
    elif text_heavy(figs):   # 文字の多い部品の図は 6 割（設定 layout.figure_text_ratio_text）
        cls = " fr-text"
    if sp.get("body_size") == "caption":
        cls += " bs-caption"
    if lay == "cover":
        dp = p_(plan["deck"])
        who = " ・ ".join(x for x in (dp.get("presenter"), dp.get("date")) if x)
        inner = (title + _pts(body)
                 + (f'<p class="who" data-id="{esc(plan["deck"]["id"])}" data-part="who">{esc(who)}</p>' if who else ""))
    elif lay == "section":
        items = "".join(
            f'<li class="{"cur" if c["node"]["id"] == ch["id"] else ""}" data-id="{esc(c["node"]["id"])}">{rich(c["node"].get("name"))}</li>'
            for c in plan["chapters"] if p_(c["node"]).get("section") != "表紙")
        inner = sec + title + f'<div class="s-body"><ol class="agenda">{items}</ol></div>' + "".join(_fig(f, (), im) for f in figs) + _pts(body)
    elif lay == "message":
        inner = sec + '<div class="s-body">' + title + _pts(body) + "".join(_fig(f, (), im) for f in figs) + "</div>"
    elif lay == "figure_text":
        marks = _marks_of(body)
        inner = sec + title + f'<div class="s-body">{_figs_html(s, figs, marks, im, plan.get("deck_dir"))}{_pts(body)}</div>'
    elif lay == "figure_only":
        inner = sec + title + '<div class="s-body">' + _figs_html(s, figs, _marks_of(body), im, plan.get("deck_dir")) + _pts(body) + "</div>"
    elif lay in ("compare", "columns3"):
        by, rest = _col_figs(figs)   # 列の頭の図（ストーリーボードと同じ）
        inner = sec + title + _columns_html(s, sid, by, im) + "".join(_fig(f, (), im) for f in rest)
    elif lay == "summary" and _side_groups(sp, body):   # まとめの右に「限界」「次の一手」などの小さな列（人の指摘 12/18: 1 頁にまとめる）
        main = [t for t in body if not isinstance(p_(t).get("column"), int)]
        side = "".join(f'<div class="sd"><h3>{rich(h)}</h3>{_pts(ts)}</div>' for h, ts in _side_groups(sp, body))
        inner = sec + title + f'<div class="s-body has-side">{_pts(main, summary=True)}<div class="side">{side}</div></div>'
    else:  # summary ほか
        inner = sec + title + f'<div class="s-body">{_pts(body, summary=(lay == "summary"))}' + _figs_html(s, figs, (), im, plan.get("deck_dir")) + "</div>"
    inner, foot = place_html(inner, sp.get("place")), place_html(foot, sp.get("place"))
    return (f'<section class="slide L-{esc(lay)}{cls}" data-id="{sid}" data-no="{s["no"]}"{style}>'
            f'<div class="in">{inner}</div>{foot}</section>')


_TAG_RE = re.compile(r'<([a-z0-9]+)\b([^>]*?)\bdata-id="([^"]*)"([^>]*)>')


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def place_html(html_s, place):
    """人が動かした位置（スライドの props.place: {"<id>" か "<id>#<part>": {x,y,w,h}}・%）を、その要素の style に書く。
    位置の基準はスライド（.in はスライドいっぱい）。同じ id の要素が 2 つあれば最初の 1 つだけ。"""
    if not isinstance(place, dict) or not place:
        return html_s
    done = set()

    def sub(m):
        tag, pre, nid, post = m.group(1), m.group(2), html.unescape(m.group(3)), m.group(4)
        pm = re.search(r'\bdata-part="([^"]*)"', pre + post)
        part = pm.group(1) if pm else "name"
        key = nid if part == "name" else f"{nid}#{part}"
        b = place.get(key)
        if key in done or not isinstance(b, dict) or not all(_num(b.get(k)) for k in "xywh"):
            return m.group(0)
        done.add(key)
        st = f"left:{b['x']:g}%;top:{b['y']:g}%;width:{b['w']:g}%;height:{b['h']:g}%"
        attrs = pre + f'data-id="{m.group(3)}"' + post
        if re.search(r'\bclass="', attrs):
            attrs = re.sub(r'\bclass="([^"]*)"', lambda c: 'class="' + (c.group(1) + ' ' if c.group(1) else '') + 'tz-placed"', attrs, count=1)
        else:
            attrs += ' class="tz-placed"'
        if re.search(r'\bstyle="', attrs):
            attrs = re.sub(r'\bstyle="([^"]*)"', lambda c: f'style="{c.group(1).rstrip(";")};{st}"', attrs, count=1)
        else:
            attrs += f' style="{st}"'
        return f"<{tag}{attrs}>"

    # 元の場所に見えない写し（中身ごと・id なし）を残す: ほかの箱がずれない（PowerPoint と同じ）
    out, pos = [], 0
    for m in list(_TAG_RE.finditer(html_s)):
        if m.start() < pos:
            continue
        rep = sub(m)
        if rep == m.group(0):
            continue
        end = _element_end(html_s, m.group(1), m.end())
        whole = html_s[m.start():end]
        ghost = re.sub(r'\s(?:data-id|id)="[^"]*"', "", whole)
        ghost = re.sub(r'^<([a-z0-9]+)\b', lambda g: f'<{g.group(1)} aria-hidden="true"', ghost, count=1)
        ghost = re.sub(r'\bclass="([^"]*)"', lambda c: 'class="' + (c.group(1) + ' ' if c.group(1) else '') + 'tz-spacer"', ghost, count=1) \
            if re.match(r'<[^>]*\bclass="', ghost) else ghost.replace('aria-hidden="true"', 'aria-hidden="true" class="tz-spacer"', 1)
        out.append(html_s[pos:m.start()] + ghost + rep)
        pos = m.end()
    out.append(html_s[pos:])
    return "".join(out)


def _element_end(s, tag, i):
    """開きタグの直後 i から、対応する閉じタグの終わりの位置。"""
    if tag in ("img", "br", "hr", "input"):
        return i
    depth, pat = 1, re.compile(rf"<(/?){tag}\b[^>]*>")
    for m in pat.finditer(s, i):
        depth += -1 if m.group(1) else 1
        if depth == 0:
            return m.end()
    return len(s)


def appendix_html(a, plan, total):
    """予備スライド（本編の後ろ）。元のスライドの id を持つ（data-appendix で区別）。"""
    src = a["source"]
    im = plan.get("figure_images") or {}
    texts = [x for x in a["items"] if p_(x).get("kind") == "text"]
    figs = [x for x in a["items"] if p_(x).get("kind") == "figure"]
    lis = "".join(
        f'<li data-id="{esc(t["id"])}"><span class="role">［{esc(p_(t).get("role"))}］</span><span>{rich(t.get("name"))}</span></li>'
        for t in texts)
    pts = f'<ul class="pts">{lis}</ul>' if lis else ""
    figs_html = "".join(_fig(f, (), im) for f in figs)
    body = f'<div class="s-body">{figs_html}{pts}</div>'
    sid = esc(src["node"]["id"])
    return (f'<section class="slide L-appendix L-figure_text" data-id="{sid}" data-appendix="{esc(a["no"])}">'
            f'<div class="in"><p class="s-sec" data-id="{sid}" data-part="appendix">予備 {esc(a["no"])} ・ 本編 {src["no"]} 枚目の補足</p>'
            f'<h2 class="s-title" data-id="{sid}" data-part="title">{rich(src["title"])}</h2>{body}</div></section>')


# 共通の殻（tools/tazuna/ui/）: 左の反転色のペイン・狭い画面では上の帯・1 つ上へ戻る。ダッシュボードと同じ色と字
_UI = Path(__file__).resolve().parent.parent / "ui"
# 共通の殻（tools/tazuna/ui）。無いとき（古い入れ方で ui を入れていない PC）は殻なしで作る（止めない）
SHELL_CSS = (_UI / "shell.css").read_text(encoding="utf-8") if (_UI / "shell.css").exists() else ""
SHELL_JS = (_UI / "shell.js").read_text(encoding="utf-8") if (_UI / "shell.js").exists() else ""
# 殻に入れたときだけ要る、ビューごとの直し（下に固定した帯を、ペインの右から始める）
SHELL_VIEW_CSS = """
body.tz-float .stage{left:var(--tz-rail)}
body.tz-float .hud{left:var(--tz-rail)}
body.tz-float .tz-edge.l{left:var(--tz-rail)}
body.tz-float.tz-show .tz-side,body.tz-float.tz-show .tz-memo-fab{display:none}
body.tz-float.tz-show .stage,body.tz-float.tz-show .hud,body.tz-float.tz-show .tz-edge.l{left:0}
body.tz-shelled:not(.tz-fold) .ctl{left:var(--tz-pane)}
body.tz-shelled.tz-fold .ctl{left:var(--tz-rail)}
@media (max-width:899px){
  body.tz-float .tz-side{position:fixed;left:0;right:0;top:0}
  body.tz-float .stage{left:0;top:var(--tz-bar)}
  body.tz-float .hud,body.tz-shelled:not(.tz-fold) .ctl,body.tz-shelled.tz-fold .ctl{left:0}
  body.tz-shelled .tz-tools{top:calc(var(--tz-bar) + 8px)}
}
"""


def _shell(body):
    """ビューの切り替え（nav.views）を左の反転色のペインへ移す。戻り値: (body, body の class)。nav の無いページはそのまま。"""
    m = re.search(r'<nav class="views"[^>]*>.*?</nav>', body, re.S)
    if not m or not SHELL_CSS:
        return body, ""
    nav = m.group(0)
    back = re.search(r'data-back="([^"]*)"', nav)
    label = re.search(r'data-back-label="([^"]*)"', nav)
    overlay = 'class="stage"' in body   # 発表ビュー: スライドを最大にするため、細い帯に畳んで始める
    side = ('<aside class="tz-side" aria-label="メニュー">'
            + (f'<a class="tz-back" href="{back.group(1)}" title="1 つ上の画面へ">← {label.group(1) if label else "戻る"}</a>' if back else "")
            + '<div class="tz-head"><span class="tz-brand">TAZUNA</span>'
            + f'<button class="tz-fold-btn" type="button" aria-label="メニューを畳む・開く" title="メニューを畳む・開く" aria-expanded="{"false" if overlay else "true"}"><i class="tz-ic" data-ic="pane"></i></button></div>'
            + '<div class="tz-kind">Docs</div><div class="tz-label">VIEWS</div>' + nav + "</aside>")
    body = body[: m.start()] + body[m.end():]
    return side + '\n<div class="tz-main">\n' + body + "\n</div>", "tz-shelled" + (" tz-fold tz-float" if overlay else "")


def _page(title, theme, css, body, script=""):
    if "data-pptx-dl" in body:   # PPTX のリンク: サンドボックスの中では新しいタブへ逃がす（PPTX_JS）
        script = (script + "\n" if script else "") + PPTX_JS
    if 'class="pt ' in body:   # 描いた表がある: 箱に入りきらないとき表の字を縮める（part_draw.FIT_JS）
        script = (script + "\n" if script else "") + part_draw.FIT_JS
    body, cls = _shell(body)
    if cls:
        css = css + "\n" + SHELL_CSS + SHELL_VIEW_CSS
        script = (script + "\n" if script else "") + SHELL_JS
    return ("<!DOCTYPE html>\n<html lang=\"ja\">\n<head>\n<meta charset=\"utf-8\">\n"
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
            f"<title>{esc(title)}</title>\n<style>\n{theme_css(theme)}\n{SLIDE_CSS}\n{part_draw.PART_CSS}\n{css}\n</style>\n</head>\n"
            + (f'<body class="{cls}">' if cls else "<body>")
            + f"\n{body}\n" + (f"<script>\n{script}\n</script>\n" if script else "") + "</body>\n</html>\n")


NAV_CSS = """
.views{display:flex;gap:16px;font-size:13px;font-family:var(--font-mono);white-space:nowrap}
.views a{color:var(--muted);text-decoration:none;border-bottom:1px solid transparent}
.views a[aria-current]{color:var(--ink);border-bottom-color:var(--ink)}
.views [hidden]{display:none}
.views .sep{color:var(--line)}
.views a.off{color:var(--line);border-bottom:1px dashed var(--line)}
.pptx-hint{font-size:11px;color:var(--muted);white-space:normal;max-width:32em}
"""

# PPTX を落とすリンクの代わり（Claude のアーチファクトなど、サンドボックスされた iframe の中）。
# サンドボックスに allow-downloads が無いと、download 属性のリンクも data:・blob: の URL も止められる（ブラウザの決まり）ので、
# 埋め込みの中だと分かったら「新しいタブで開く」リンクを出す。新しいタブ（allow-popups が要る）で開けばブラウザがそのまま保存する。
# 開けなかったとき（ポップアップも止められている）は、場所を知らせる 1 行を出す。※アーチファクトの実機では未確認
PPTX_JS = """(function(){
var a=document.querySelector('a[data-pptx-dl]'); if(!a) return;
var alt=document.querySelector('.pptx-alt'), hint=document.querySelector('.pptx-hint');
var framed=false; try{framed=window.top!==window;}catch(e){framed=true;}
var opaque=location.origin==='null'||/^(about|data|blob):/.test(location.protocol);
if(framed||opaque){ if(alt) alt.hidden=false; }
a.addEventListener('click',function(ev){
  if(!(framed||opaque)) return;
  ev.preventDefault();
  var w=null; try{w=window.open(a.href,'_blank','noopener');}catch(e){}
  if(!w&&hint) hint.hidden=false;
});
})();"""


def _nav(cur, plan=None):
    items = [("present.html", "発表"), ("review.html", "確認"), ("list.html", "一覧"), ("read.html", "読み上げ"), ("script.html", "原稿")]
    if (plan or {}).get("paper_view"):   # 論文ビュー（render_paper.py）を作った資料だけ
        items.append(("paper.html", "論文"))
    dl = (plan or {}).get("pptx_download")   # PPTX も作ったときだけ（作った日時入りの名前で落ちる＝古い版と取り違えない）
    bk = (plan or {}).get("back_link")   # 1 つ上の画面（案件・ダッシュボード）。場所は配信先ごとに違うので外から渡す
    attr = (f' data-back="{esc(bk)}" data-back-label="{esc((plan or {}).get("back_label") or "戻る")}"') if bk else ""
    return f'<nav class="views"{attr}>' + "".join(
        f'<a href="{h}"' + (' aria-current="page"' if h == cur else "") + f' title="{t}"><i class="tz-ic" data-ic="{h[:-5]}"></i><span class="tz-t">{t}</span></a>' for h, t in items) + (
        (f'<a href="deck.pptx" download="{esc(dl)}" data-pptx-dl title="PPTX"><i class="tz-ic" data-ic="pptx"></i><span class="tz-t">PPTX</span></a>'
         f'<a class="pptx-alt" href="deck.pptx" target="_blank" rel="noopener" hidden>PPTX を新しいタブで開く</a>'
         f'<span class="pptx-hint" hidden>ここでは保存が止められます。新しいタブで開くか、この HTML と同じ場所の deck.pptx をブラウザで直接開いて保存してください</span>') if dl else "") + (
        f'<a href="{esc(tl)}" target="_blank" rel="noopener" title="図ツール"><i class="tz-ic" data-ic="tool"></i><span class="tz-t">図ツール</span></a>' if (tl := (plan or {}).get("tool_link")) else "") + _set_tabs(plan) + "</nav>"


def _set_tabs(plan):
    """案件のセット（case_set.py）の他の部品へのタブ。選ばなかった部品は薄く出し、押すと「作る」の依頼文をコピーする。"""
    tabs = (plan or {}).get("set_tabs") or []
    if not tabs:
        return ""
    out = ['<span class="sep">|</span>']
    for _, label, href, ask in tabs:
        if href:
            out.append(f'<a href="{esc(href)}">{esc(label)}</a>')
        else:
            out.append(f'<a class="off" href="#" title="まだ作っていません。押すと「作る」の依頼文をコピーします" data-ask="{esc(ask)}" '
                       "onclick=\"try{navigator.clipboard.writeText(this.dataset.ask)}catch(e){};this.textContent='依頼文をコピーしました';return false\">"
                       f"{esc(label)}</a>")
    return "".join(out)


# ───────────────────────────── 発表ビュー ─────────────────────────────

PRESENT_CSS = """
html,body{height:100%;background:var(--canvas);overflow:hidden}
.stage{position:fixed;inset:0 0 40px 0;display:grid;place-items:center;padding:8px}
.frame{width:min(100%, calc((100dvh - 56px) * 16 / 9))}
.frame[hidden]{display:none}
.hud{position:fixed;left:0;right:0;bottom:0;height:40px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 16px;font-family:var(--font-mono);font-size:12px;color:var(--muted)}
.hud button{font:inherit;color:var(--ink);background:none;border:1px solid var(--line);border-radius:4px;padding:4px 12px;cursor:pointer}
.hud .mid{display:flex;align-items:center;gap:12px;white-space:nowrap}
.hud>span{white-space:nowrap}
@media (max-width:600px){.hud .hint{display:none}.hud{padding:0 8px}}
@media print{
  @page{size:254mm 142.875mm;margin:0}
  html,body{height:auto;overflow:visible;background:#fff}
  .stage{position:static;display:block;padding:0}
  .frame,.frame[hidden]{display:block;width:254mm;break-after:page}
  .slide{border:0}
  .hud{display:none}
}
"""

PRESENT_JS = """
(function(){
  var frames=[].slice.call(document.querySelectorAll('.stage > .frame'));
  var cnt=document.getElementById('cnt'), i=0;
  function show(n){
    i=Math.max(0,Math.min(frames.length-1,n));
    frames.forEach(function(f,k){f.hidden=k!==i;});
    cnt.textContent=frames[i].getAttribute('data-label')+' / '+frames.length;
    if(location.hash!=='#'+(i+1))history.replaceState(null,'','#'+(i+1));
    if(window.tzEdit)window.tzEdit.unselect();
  }
  function fromHash(){var n=parseInt(location.hash.slice(1),10);show(isNaN(n)?0:n-1);}
  // クリックで重ねる画像（figure の reveal）: 送るたびに 1 枚ずつ重ね、全部出たら次のスライドへ。戻すと 1 枚ずつ外す
  function fwd(){var r=frames[i].querySelector('.fig-reveal:not(.on)');if(r){r.classList.add('on');return;}show(i+1);}
  function back(){var on=frames[i].querySelectorAll('.fig-reveal.on');if(on.length){on[on.length-1].classList.remove('on');return;}show(i-1);}
  var showing=function(){return !window.tzEdit||window.tzEdit.show;};   // 発表中（編集の部品が無いページも同じ扱い）
  window.tzShowSlide=function(id){frames.forEach(function(f,k){if(f.querySelector('section.slide[data-id="'+id+'"]'))show(k);});};
  document.addEventListener('keydown',function(e){
    if(e.metaKey||e.ctrlKey||e.altKey||e.shiftKey)return;
    if(e.target.closest&&e.target.closest('textarea,input,.tz-ui,[contenteditable="true"],[contenteditable="plaintext-only"]'))return;
    var k=e.key;
    if(k==='ArrowRight'||k==='PageDown'||(showing()&&(k===' '||k==='Enter'))){fwd();e.preventDefault();}
    else if(k==='ArrowLeft'||k==='PageUp'||(showing()&&k==='Backspace')){back();e.preventDefault();}
    else if(k==='Home'){show(0);}
    else if(k==='End'){show(frames.length-1);}
  });
  // 発表中: どこを押しても次へ（左 3 分の 1 は前へ）。直している間: 押すのは選ぶため。スワイプ（40px 以上）はどちらでも送る
  var stage=document.querySelector('.stage'), sx=null;
  stage.addEventListener('pointerdown',function(e){sx=(e.pointerType==='mouse'&&!showing())?null:e.clientX;});
  stage.addEventListener('pointerup',function(e){
    if(sx===null)return;var dx=e.clientX-sx;sx=null;
    if(window.tzEdit&&window.tzEdit.selected&&!showing())return;
    if(Math.abs(dx)>40){if(dx<0)fwd();else back();return;}
    if(!showing())return;
    if(e.clientX<window.innerWidth/3)back();else fwd();
  });
  document.getElementById('prev').addEventListener('click',back);
  document.getElementById('next').addEventListener('click',fwd);
  // 端に寄せたときだけ ◁ ▷ を出す（押せるのも出ている間だけ。スライドの右端の箱を押す邪魔をしない）
  var edges=[].slice.call(document.querySelectorAll('.tz-edge'));
  document.addEventListener('mousemove',function(e){var w=window.innerWidth,sh=document.body.classList.contains('tz-show');
    edges.forEach(function(g){var l=g.classList.contains('l'),r=g.getBoundingClientRect();g.classList.toggle('near',!sh&&(l?e.clientX>=r.left&&e.clientX<r.right+18:e.clientX>r.left-18)&&e.clientY<window.innerHeight-40);});});
  [].forEach.call(document.querySelectorAll('.tz-edge button'),function(b){b.addEventListener('click',function(e){e.stopPropagation();if(b.dataset.dir==='prev')back();else fwd();});});
  window.addEventListener('hashchange',fromHash);
  fromHash();
})();
"""


def build_present(plan, theme, deck_path=None):
    total = len(plan["slides"])
    frames = []
    for s in plan["slides"]:
        frames.append(f'<div class="frame" data-label="{s["no"]}">{slide_html(s, plan, total)}</div>')
    for a in plan["appendix"]:
        frames.append(f'<div class="frame" data-label="{esc(a["no"])}">{appendix_html(a, plan, total)}</div>')
    body = ('<main class="stage">' + "\n".join(frames) + "</main>\n"
            '<div class="hud"><span>' + _nav("present.html", plan) + '</span><span class="mid">'
            '<button id="prev" type="button" aria-label="前へ">←</button><span id="cnt"></span>'
            '<button id="next" type="button" aria-label="次へ">→</button></span>'
            '<span class="hint">← → / 端の ◁ ▷ で送る・▶ 発表</span></div>'
            '<div class="tz-edge l"><button type="button" data-dir="prev" aria-label="前へ">◁</button></div>'
            '<div class="tz-edge r"><button type="button" data-dir="next" aria-label="次へ">▷</button></div>')
    body += "\n" + page_edit.data_script(plan, deck_path, present=True)
    body += page_edit.memo_tag(plan.get("tool_link"), f"page:{deck_path or 'deck.json'}", "slide", bottom=56)   # 手描きメモ（スライドの枠つき・保存先はこのスライド）
    return _page(plan["deck"].get("name", ""), theme, NAV_CSS + PRESENT_CSS + page_edit.EDIT_CSS + page_edit.EDIT_PRESENT_CSS, body,
                 page_edit.EDIT_JS + PRESENT_JS)


# ───────────────────────────── 確認ビュー ─────────────────────────────

REVIEW_CSS = """
body{background:var(--canvas);color:var(--ink);font-family:var(--font-body);line-height:1.7;font-size:15px}
.pg{max-width:1200px;margin:0 auto;padding:24px 16px 80px}
.top{display:flex;justify-content:space-between;align-items:baseline;gap:16px;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--line)}
h1{font-family:var(--font-head);font-weight:600;font-size:clamp(22px,4.5vw,32px);line-height:1.3;letter-spacing:-.01em;margin:20px 0 8px}
h2.sec{font-family:var(--font-mono);font-weight:400;font-size:12px;letter-spacing:.14em;color:var(--muted);margin:40px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--line)}
.src-wrap{max-width:100%;overflow-x:auto;margin:8px 0 24px}
.src{width:100%;border-collapse:collapse;font-size:13px}
.src td:nth-child(4){overflow-wrap:anywhere;min-width:12em}
.src th,.src td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
.src th{color:var(--muted);font-weight:400;white-space:nowrap}
.src td.todo{color:var(--accent)}
.src td:nth-child(1),.src td:nth-child(3),.src td:nth-child(5){white-space:nowrap}
.brief{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;font-size:14px}
.brief dt{color:var(--muted)}
.stat{font-family:var(--font-mono);font-size:13px;color:var(--muted);margin-top:12px}
.stat b{color:var(--ink);font-weight:600}
.wl{list-style:none;font-size:14px}
.wl .tag{align-self:flex-start}
.wl li{padding:6px 0;border-bottom:1px solid var(--line);display:flex;gap:12px}
.wl a{color:var(--ink)}
.code{flex:none;font-family:var(--font-mono);font-size:11px;color:var(--accent);background:var(--warn-bg);padding:1px 6px;border-radius:3px;align-self:flex-start;margin-top:2px}
.none{color:var(--muted);font-size:14px}
.lv{font-family:var(--font-mono);font-size:12px;color:var(--muted);margin:14px 0 2px}
.lv b{color:var(--ink);font-weight:600}
.lv-要対応 b{color:var(--accent)}
.tz-stage{font-family:var(--font-mono);font-size:11px;color:var(--ink);border:1px solid var(--ink);border-radius:3px;padding:0 8px;white-space:nowrap}
.tree{list-style:none;font-size:14px}
.tree .claim{font-family:var(--font-head);font-weight:600;font-size:17px;padding:6px 0}
.tree ul{list-style:none;margin-left:18px;border-left:1px solid var(--line);padding-left:14px}
.tree li{padding:3px 0}
.tree .pillar{font-weight:600}
.tree summary{cursor:pointer}
.tree .use{font-family:var(--font-mono);font-size:12px;color:var(--muted);margin-left:8px}
.prop{border:1px dashed var(--muted);padding:1px 6px}
.tag{font-family:var(--font-mono);font-size:11px;color:var(--muted);border:1px solid var(--line);padding:0 6px;margin-right:6px;border-radius:3px}
.rv{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:24px;padding:28px 0;border-bottom:1px solid var(--line);scroll-margin-top:12px}
.rv-side{font-size:14px;display:flex;flex-direction:column;gap:12px;min-width:0}
.rv-meta{font-family:var(--font-mono);font-size:12px;color:var(--muted)}
.rv-meta b{color:var(--ink);font-weight:600}
.rv-from{list-style:none;font-size:13px;color:var(--muted)}
.rv-from li::before{content:"根拠 — ";font-weight:600;color:var(--ink)}
.notes{display:flex;flex-direction:column;gap:6px}
.notes p{white-space:pre-wrap}
.notes .lbl,.warn-h{font-family:var(--font-mono);font-size:11px;letter-spacing:.1em;color:var(--muted)}
.rv-warn{list-style:none;font-size:13px;color:var(--accent);background:var(--warn-bg);padding:8px 12px;display:flex;flex-direction:column;gap:4px;border-radius:4px}
@media (max-width:860px){.rv{grid-template-columns:minmax(0,1fr);gap:14px}}
"""


def _stage_badge(plan):
    lab = deck_model.stage_label(plan.get("stage"))
    return f'<span class="tz-stage" title="project.tazuna.stage">{esc(lab)}</span>' if lab else ""


def _source_line(plan):
    """取り込み元（project.tazuna.source。tazuna-explain の explain.mjs deck が書く）があるときだけ 1 行。無い deck の HTML は変えない。"""
    src = ((plan.get("project") or {}).get("tazuna") or {}).get("source")
    if not isinstance(src, dict) or not src.get("explain"):
        return ""
    when = f"（{esc(src['imported_at'])} に取り込み）" if src.get("imported_at") else ""
    return f'<p class="tz-source" style="margin:.2em 0 1em;font-size:12px;color:var(--muted)">元: 説明ページ {esc(src.get("id") or src["explain"])}{when}</p>'


def _cards(plan, *nodes):
    """元のカード（props.cards）の「元 ▸ カードの題」。同じカードは 1 回だけ。元のカードを持たない資料では空（HTML を変えない）。"""
    by = plan.get("cards") or {}
    items, seen = [], set()
    for n in nodes:
        for it in by.get(n["id"], []):
            if it["ref"] not in seen:
                seen.add(it["ref"])
                items.append(it)
    return card_refs.links_html(items, esc)


def _warn_groups(plan):
    """警告を優先度（要対応 / 確認 / 参考）ごとの見出し付きの一覧にする。"""
    out = []
    for lv in deck_model.LEVELS:
        ws = [w for w in plan["warnings"] if w.get("level") == lv]
        if ws:
            out.append(f'<p class="lv lv-{lv}"><b>{lv}</b> {len(ws)} 件</p><ul class="wl">' + "".join(_warn_li(w, plan) for w in ws) + "</ul>")
    return "".join(out)


def _warn_li(w, plan, link=True):
    target = w["slide"] and plan["no_of"].get(w["slide"])
    where = ""
    if link and target:
        where = f' <a href="#s{target}">{target} 枚目</a>'
    return (f'<li data-id="{esc(w["id"])}" data-part="warning"><span class="code">{esc(w["code"])}</span>'
            f'<span>{esc(w["msg"])}{where}</span></li>')


def build_review(plan, theme, deck_path=None):
    deck, dp = plan["deck"], p_(plan["deck"])
    total = len(plan["slides"])
    out = [f'<div class="pg"><div class="top">{_nav("review.html", plan)}'
           f'<span class="rv-meta">{_stage_badge(plan)} 確認ビュー（警告はここにだけ出ます。文字はダブルクリックで直す・箱は掴んで動かす・💬 で付箋）</span></div>']
    out.append(f'<h1 data-id="{esc(deck["id"])}">{rich(deck.get("name"))}</h1>' + _source_line(plan))
    rows = [("聴衆", dp.get("audience")), ("持ち時間", f'{dp["minutes"]:g} 分' if isinstance(dp.get("minutes"), (int, float)) else None),
            ("起こしたい変化", dp.get("change")), ("種類", f'{plan["typedef"].get("label", "")} ・ {plan["chapter_type"].get("label", "")}'),
            ("発表", " ・ ".join(x for x in (dp.get("presenter"), dp.get("date")) if x))]
    out.append('<dl class="brief" data-id="' + esc(deck["id"]) + '" data-part="brief">' + "".join(
        f"<dt>{esc(k)}</dt><dd>{esc(v)}</dd>" for k, v in rows if v) + "</dl>")
    out.append(f'<p class="stat">本編 <b>{total}</b> 枚 ・ 予備 <b>{len(plan["appendix"])}</b> 枚 ・ '
               f'合計 <b>{plan["total_minutes"]:g}</b> 分 ・ 警告 <b>{len(plan["warnings"])}</b> 件（{deck_model.count_levels(plan["warnings"])}） ・ '
               f'提案（未採用） <b>{len(plan["proposals"])}</b> 件</p>')

    out.append(fresh_eye.section_html(plan, deck_path))   # 段 4: 初見のエージェントによる読み直し（押したときだけ）
    out.append('<h2 class="sec">警告（止めません。あえて崩すならそのままで構いません）</h2>')
    if plan["warnings"]:
        out.append(_warn_groups(plan))
    else:
        out.append('<p class="none">警告はありません</p>')

    figs = [(sl, f) for sl in plan["slides"] for f in sl["figures"]]
    if figs:   # 段3の最後の「図の素材決め」: 図ごとに何で用意するか・誰が何を用意するか
        # 行には data-id を付けない（編集の対象にすると表の中で選び方が崩れる。指摘はスライドの図の方へ）
        im = plan.get("figure_images") or {}
        out.append('<h2 class="sec">図の素材リスト（図ごとに、何で用意するか）</h2><div class="src-wrap"><table class="src"><thead><tr>'
                   '<th>枚</th><th>図</th><th>素材</th><th>用意するもの・生成のプロンプト</th><th>状態</th></tr></thead><tbody>')
        for sl, f in figs:
            fp = p_(f)
            src = deck_model.FIG_SOURCES.get(fp.get("source"), "未定")
            ok = f["id"] in im and not fp.get("interim")   # interim: いまの画像は仮（差し替え待ち）
            done = "画像あり" if ok else ("仮の画像" if f["id"] in im else "まだ")
            out.append(f'<tr data-fig="{esc(f["id"])}"><td><a href="#s{sl["no"]}">{sl["no"]}</a></td><td>{rich(f.get("name"))}</td>'
                       f'<td class="{"" if fp.get("source") else "todo"}">{esc(src)}</td><td>{rich(fp.get("request", ""))}</td>'
                       f'<td class="{"ok" if ok else "todo"}">{done}</td></tr>')
        out.append("</tbody></table></div>")

    if plan["proposals"]:
        out.append('<h2 class="sec">AI の提案（未採用・正本には入っていません。残せば採用、消せば却下）</h2><ul class="wl">')
        for pr in plan["proposals"]:
            n, par = pr["node"], pr["parent"]
            note = p_(n).get("proposal_note", "")
            out.append(f'<li data-id="{esc(n["id"])}" data-part="proposal"><span class="tag">{esc(KIND_JA.get(p_(n).get("kind"), p_(n).get("kind")))}</span>'
                       f'<span><span class="prop">{esc(n.get("name"))}</span>'
                       + (f'<br><small>置き場所: {esc(par.get("name"))}</small>' if par else "")
                       + (f'<br><small>{esc(note)}</small>' if note else "") + "</span></li>")
        out.append("</ul>")

    def tree_leaf(e):
        """根拠・要素の 1 行。下に要素があれば <details> で畳んで入れ子にする（何段でも）。"""
        uses = sorted(plan["no_of"][x] for x in plan["used_by"].get(e["id"], []) if x in plan["no_of"])
        use = (" ".join(f'<a href="#s{n}">{n}</a>' for n in uses)) if uses else "未使用"
        prop = p_(e).get("proposal")
        line = (('<span class="tag">提案</span><span class="prop">' if prop else "<span>")
                + f'{rich(e.get("name"))}</span><span class="use">→ {use}</span>' + _cards(plan, e))
        kids = plan["tree"].get("points", {}).get(e["id"])
        if not kids:
            out.append(f'<li data-id="{esc(e["id"])}">{line}</li>')
            return
        out.append(f'<li data-id="{esc(e["id"])}"><details><summary>{line}<span class="use">▸{len(kids)}</span></summary><ul>')
        for c in kids:
            tree_leaf(c)
        out.append("</ul></details></li>")

    if plan["tree"]:
        t = plan["tree"]
        out.append('<h2 class="sec">構成（主張 → 柱 → 根拠）</h2><ul class="tree">')
        out.append(f'<li><div class="claim" data-id="{esc(t["node"]["id"])}">{rich(t["node"].get("name"))}</div><ul>')
        for pl in t["pillars"]:
            pn = pl["node"]
            cls = "pillar prop" if p_(pn).get("proposal") else "pillar"
            out.append(f'<li><span class="{cls}" data-id="{esc(pn["id"])}">{rich(pn.get("name"))}</span>{_cards(plan, pn)}<ul>')
            for e in pl["evidence"]:
                tree_leaf(e)
            out.append("</ul></li>")
        out.append("</ul></li></ul>")

    out.append('<h2 class="sec">スライド</h2>')
    by_slide = {}
    for w in plan["warnings"]:
        if w["slide"]:
            by_slide.setdefault(w["slide"], []).append(w)
    ch_done = set()
    for s in plan["slides"]:
        n, p = s["node"], p_(s["node"])
        lay = s["layout"]
        mins = p.get("minutes")
        meta = (f'<p class="rv-meta"><b>{s["no"]}</b> / {total} ・ {esc(s["chapter"].get("name"))} ・ '
                f'{esc(lay.get("no", ""))} {esc(lay.get("label", ""))}' + (f' ・ {mins:g} 分' if isinstance(mins, (int, float)) else "") + "</p>")
        fr = ('<ul class="rv-from">' + "".join(f'<li data-id="{esc(e["id"])}">{rich(e.get("name"))}</li>' for e in s["from"]) + "</ul>") if s["from"] else ""
        ws = by_slide.get(n["id"], [])
        warn = ('<ul class="rv-warn">' + "".join(f'<li data-id="{esc(w["id"])}" data-part="warning">[{esc(w.get("level", ""))}] {esc(w["code"])} — {esc(w["msg"])}</li>' for w in ws) + "</ul>") if ws else ""
        notes = []
        if s["notes_text"]:
            notes.append(f'<p data-id="{esc(n["id"])}" data-part="notes">{rich(s["notes_text"])}</p>')
        for t in s["notes"]:
            notes.append(f'<p data-id="{esc(t["id"])}"><span class="tag">{esc(p_(t).get("role"))}</span><span>{rich(t.get("name"))}</span></p>')
        notes_html = ('<div class="notes"><span class="lbl">ノート（話す原稿）</span>' + "".join(notes) + "</div>") if notes else \
            '<div class="notes"><span class="lbl">ノート（話す原稿）</span><p class="none">なし</p></div>'
        apx = [a for a in plan["appendix"] if a["source"] is s]
        apx_html = (f'<p class="rv-meta">低い役割 {len(apx[0]["items"])} 件 → 予備 {esc(apx[0]["no"])}</p>') if apx else ""
        first = s["chapter"]["id"] not in ch_done   # 章の元のカードは、その章の最初のスライドにだけ出す
        ch_done.add(s["chapter"]["id"])
        fr += _cards(plan, *([s["chapter"]] if first else []), n, *s["body"], *s["figures"], *s["notes"], *s["appendix_items"])   # 元のカード（章・スライド・文・図のぶんをまとめて）
        out.append(f'<article class="rv" id="s{s["no"]}" data-id="{esc(n["id"])}"><div class="frame">{slide_html(s, plan, total)}</div>'
                   f'<div class="rv-side">{meta}{warn}{fr}{notes_html}{apx_html}</div></article>')
    if plan["appendix"]:
        out.append('<h2 class="sec">予備スライド（低い役割: 補足・別案）</h2>')
        for a in plan["appendix"]:
            src = a["source"]
            out.append(f'<article class="rv" id="{esc(a["no"])}" data-id="{esc(src["node"]["id"])}" data-appendix="{esc(a["no"])}">'
                       f'<div class="frame">{appendix_html(a, plan, total)}</div>'
                       f'<div class="rv-side"><p class="rv-meta"><b>{esc(a["no"])}</b> ・ 本編 <a href="#s{src["no"]}">{src["no"]} 枚目</a> から</p></div></article>')
    out.append("</div>")
    out.append(page_edit.data_script(plan, deck_path))
    if plan.get("tool_link"):   # 手描きメモ（スライドの枠つき・保存先はこのスライド）
        out.append(page_edit.memo_tag(plan["tool_link"], f"page:{deck_path or 'deck.json'}", "slide"))
    return _page(f'{deck.get("name", "")}（確認）', theme, NAV_CSS + REVIEW_CSS + (card_refs.CARDS_CSS if plan.get("cards") else "") + page_edit.EDIT_CSS + fresh_eye.FRESH_CSS, "\n".join(out),
                 page_edit.EDIT_JS + fresh_eye.FRESH_JS)


# ───────────────────────────── 一覧ビュー ─────────────────────────────

LIST_CSS = """
body{background:var(--canvas);color:var(--ink);font-family:var(--font-body);line-height:1.6}
.pg{max-width:1400px;margin:0 auto;padding:24px 16px 64px}
.top{display:flex;justify-content:space-between;align-items:baseline;gap:16px;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--line)}
h1{font-family:var(--font-head);font-weight:600;font-size:clamp(20px,4vw,28px);line-height:1.3;margin:20px 0 4px}
.ch{font-family:var(--font-mono);font-size:12px;letter-spacing:.12em;color:var(--muted);margin:28px 0 10px;padding-bottom:6px;border-bottom:1px solid var(--line)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:36px 16px;margin-top:36px}
.th{display:block;color:inherit;text-decoration:none}
.th{position:relative}
.chn{position:absolute;left:0;top:-20px;font-family:var(--font-mono);font-size:11px;letter-spacing:.08em;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.th .cap{display:flex;justify-content:space-between;gap:8px;font-family:var(--font-mono);font-size:12px;color:var(--muted);margin-top:6px}
.th:hover .slide,.th:focus-visible .slide{border-color:var(--ink)}
.empty{font-size:13px;color:var(--muted)}
"""


def build_list(plan, theme):
    deck = plan["deck"]
    total = len(plan["slides"])
    out = [f'<div class="pg"><div class="top">{_nav("list.html", plan)}<span class="empty">{_stage_badge(plan)} 一覧ビュー（押すと発表ビューのその枚へ）</span></div>',
           f'<h1 data-id="{esc(deck["id"])}">{rich(deck.get("name"))}</h1>']

    def thumb(label, href, inner, cap, chap=None):
        ch = (f'<span class="chn" data-id="{esc(chap["id"])}">{rich(chap.get("name"))}</span>') if chap else ""
        return (f'<a class="th" href="{href}"><div class="frame">{inner}</div>'
                f'<div class="cap"><span>{esc(label)}</span><span>{esc(cap)}</span></div>{ch}</a>')

    out.append('<div class="grid">')
    for c in plan["chapters"]:
        for k, s in enumerate(c["slides"]):
            m = p_(s["node"]).get("minutes")
            out.append(thumb(f'{s["no"]}', f'present.html#{s["no"]}', slide_html(s, plan, total),
                             f'{s["layout"].get("label", "")}' + (f' ・ {m:g} 分' if isinstance(m, (int, float)) else ""),
                             c["node"] if k == 0 else None))
    out.append("</div>")
    empty = [c["node"] for c in plan["chapters"] if not c["slides"]]
    if empty:
        out.append('<p class="empty">スライドのない章: ' + " ・ ".join(
            f'<span data-id="{esc(n["id"])}">{esc(n.get("name"))}</span>' for n in empty) + "</p>")
    if plan["appendix"]:
        out.append('<h2 class="ch">予備スライド</h2><div class="grid">')
        for k, a in enumerate(plan["appendix"]):
            out.append(thumb(a["no"], f'present.html#{total + k + 1}', appendix_html(a, plan, total), f'本編 {a["source"]["no"]} 枚目から'))
        out.append("</div>")
    out.append("</div>")
    return _page(f'{deck.get("name", "")}（一覧）', theme, NAV_CSS + LIST_CSS, "\n".join(out))


# ───────────────────────────── 読み上げビュー・原稿 ─────────────────────────────
# 声に出す部分は deck_model.script_lines（印だけの行・「メモ:」の行は読まない）。
# 声の初期値は端末の中の声（localService）だけ。原稿を外へ送るオンラインの声は、人が選んだ時だけ使う。

SENT_RE = re.compile(r"[^。！？!?]*[。！？!?」』）)]*")


def sentences(lines):
    out = []
    for line in lines:
        for m in SENT_RE.finditer(line):
            t = m.group(0).strip()
            if t:
                out.append(t)
    return out


def _script_units(plan):
    """[(ラベル, 題, スライドの HTML, 文のリスト, 字数)]（本編だけ）。"""
    total = len(plan["slides"])
    units = []
    for s in plan["slides"]:
        lines = deck_model.script_lines(s)
        units.append((str(s["no"]), s["title"], s, sentences(lines), deck_model.script_chars(s), lines))
    return units, total


READ_CSS = """
body{background:var(--canvas);color:var(--ink);font-family:var(--font-body);line-height:1.7}
.pg{max-width:1400px;margin:0 auto;padding:16px 16px 96px}
.top{display:flex;justify-content:space-between;align-items:baseline;gap:16px;flex-wrap:wrap;padding-bottom:12px;border-bottom:1px solid var(--line)}
.rd{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:24px;margin-top:16px;align-items:start}
.rd-slide .frame[hidden]{display:none}
.rd-text{font-size:17px;max-height:calc(100dvh - 180px);overflow-y:auto}
.rd-text .pgn{font-family:var(--font-mono);font-size:12px;color:var(--muted);margin-bottom:8px}
.rd-text .u[hidden]{display:none}
.rd-text .sn{cursor:pointer;border-radius:3px;padding:1px 2px}
.rd-text .sn:hover{background:var(--warn-bg)}
.rd-text .sn.now{background:var(--todo-bg)}
.rd-text .none{color:var(--muted);font-size:14px}
.ctl{position:fixed;left:0;right:0;bottom:0;display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;padding:8px 16px;background:var(--paper);border-top:1px solid var(--line);font-family:var(--font-mono);font-size:12px;color:var(--muted)}
.ctl button,.ctl select{font:inherit;color:var(--ink);background:none;border:1px solid var(--line);border-radius:4px;padding:4px 10px;cursor:pointer;max-width:16em}
.ctl .ext{color:var(--accent)}
@media (max-width:760px){.rd{grid-template-columns:1fr}.rd-text{max-height:none}}
"""

READ_JS = """
(function(){
  var frames=[].slice.call(document.querySelectorAll('.rd-slide .frame'));
  var units=[].slice.call(document.querySelectorAll('.rd-text .u'));
  var cnt=document.getElementById('cnt'), sel=document.getElementById('voice'), rate=document.getElementById('rate');
  var ext=document.getElementById('ext'), clock=document.getElementById('clock'), play=document.getElementById('play');
  var synth=window.speechSynthesis, i=0, k=0, on=false, voices=[], t0=null, used=0, tick=null;
  function show(n){
    i=Math.max(0,Math.min(frames.length-1,n));
    frames.forEach(function(f,j){f.hidden=j!==i;}); units.forEach(function(u,j){u.hidden=j!==i;});
    cnt.textContent=(i+1)+' / '+frames.length;
    if(location.hash!=='#'+(i+1))history.replaceState(null,'','#'+(i+1));
  }
  function sns(){return [].slice.call(units[i].querySelectorAll('.sn'));}
  function mark(){document.querySelectorAll('.sn.now').forEach(function(e){e.classList.remove('now');});var s=sns()[k];if(s){s.classList.add('now');s.scrollIntoView({block:'nearest'});}}
  function fmt(ms){var s=Math.floor(ms/1000);return Math.floor(s/60)+':'+('0'+s%60).slice(-2);}
  function clockOn(){if(t0===null)t0=Date.now();if(!tick)tick=setInterval(function(){clock.textContent=fmt(used+Date.now()-t0);},500);}
  function clockOff(){if(t0!==null){used+=Date.now()-t0;t0=null;}clearInterval(tick);tick=null;clock.textContent=fmt(used);}
  function voice(){return voices[parseInt(sel.value,10)]||null;}
  function say(){
    var list=sns();
    if(k>=list.length){if(i<frames.length-1){show(i+1);k=0;setTimeout(say,400);}else{stop();}return;}
    var v=voice(); if(!v){stop();return;}
    mark();
    var u=new SpeechSynthesisUtterance(list[k].dataset.say||list[k].textContent);
    u.voice=v; u.lang=v.lang; u.rate=parseFloat(rate.value)||1;
    u.onend=function(){if(!on)return;k++;say();};
    synth.speak(u);
  }
  function start(){if(!voice()){ext.textContent='使える端末の声がありません。声を選んでください';return;}on=true;play.textContent='止める';clockOn();synth.cancel();say();}
  function stop(){on=false;play.textContent='読む';if(synth)synth.cancel();clockOff();}
  function load(){
    voices=synth?synth.getVoices():[];
    var keep=sel.value, html='', first=-1;
    voices.forEach(function(v,j){
      if(v.localService&&first<0&&/^ja/i.test(v.lang))first=j;
    });
    if(first<0)voices.forEach(function(v,j){if(v.localService&&first<0)first=j;});
    html+='<option value="">声を選ぶ</option>';
    voices.forEach(function(v,j){html+='<option value="'+j+'">'+(v.localService?'':'⚠ オンライン・原稿を外へ送る: ')+v.name+' ('+v.lang+')</option>';});
    sel.innerHTML=html;
    sel.value=keep!==''&&voices[keep]?keep:(first>=0?String(first):'');
    note();
  }
  function note(){var v=voice();ext.textContent=v&&!v.localService?'この声は原稿を外のサービスへ送ります':'';}
  if(!synth){play.disabled=true;ext.textContent='このブラウザは読み上げに対応していません';}
  else{load();synth.onvoiceschanged=load;}
  sel.addEventListener('change',function(){note();if(on){synth.cancel();say();}});
  rate.addEventListener('change',function(){if(on){synth.cancel();say();}});
  play.addEventListener('click',function(){on?stop():start();});
  document.getElementById('prev').addEventListener('click',function(){var w=on;stop();show(i-1);k=0;mark();if(w)start();});
  document.getElementById('next').addEventListener('click',function(){var w=on;stop();show(i+1);k=0;mark();if(w)start();});
  document.querySelector('.rd-text').addEventListener('click',function(e){
    var s=e.target.closest('.sn');if(!s)return;k=sns().indexOf(s);if(synth){on=true;play.textContent='止める';clockOn();synth.cancel();say();}else mark();
  });
  function fromHash(){var n=parseInt(location.hash.slice(1),10);show(isNaN(n)?0:n-1);k=0;}
  window.addEventListener('hashchange',function(){stop();fromHash();});
  fromHash();
})();
"""


def build_read(plan, theme):
    units, total = _script_units(plan)
    rate = deck_model.script_rate(plan.get("typedef"))
    frames, texts = [], []
    readings = deck_model.load_wording()["readings"]   # 読みの表（tazuna-wording）。読みが分かれる語・記号を決めた読みで読む
    for label, title, s, sents, n, _ in units:
        frames.append(f'<div class="frame" data-label="{label}">{slide_html(s, plan, total)}</div>')
        body = "".join(f'<span class="sn" data-say="{esc(deck_model.apply_readings(t, readings))}">{esc(t)}</span>' if deck_model.apply_readings(t, readings) != t
                       else f'<span class="sn">{esc(t)}</span>' for t in sents) or '<p class="none">ノートなし</p>'
        texts.append(f'<div class="u" data-id="{esc(s["node"]["id"])}"><p class="pgn">{label} ・ {n} 字 ・ 約 {n / rate:.1f} 分</p><p>{body}</p></div>')
    body = (f'<div class="pg"><div class="top">{_nav("read.html", plan)}<span class="empty">{_stage_badge(plan)} 読み上げビュー（文を押すとそこから読む）</span></div>'
            '<div class="rd"><div class="rd-slide">' + "".join(frames) + '</div><div class="rd-text">' + "".join(texts) + "</div></div></div>"
            '<div class="ctl"><button id="prev" type="button" aria-label="前へ">←</button><span id="cnt"></span>'
            '<button id="next" type="button" aria-label="次へ">→</button><button id="play" type="button">読む</button>'
            '<label>声 <select id="voice"></select></label>'
            '<label>速さ <select id="rate"><option>0.8</option><option>0.9</option><option selected>1</option><option>1.1</option><option>1.2</option><option>1.4</option></select></label>'
            '<span>経過 <span id="clock">0:00</span></span><span id="ext" class="ext"></span></div>')
    return _page(f'{plan["deck"].get("name", "")}（読み上げ）', theme, NAV_CSS + REVIEW_CSS_TOP + READ_CSS, body, READ_JS)


SCRIPT_CSS = """
body{background:var(--canvas);color:var(--ink);font-family:var(--font-body);line-height:1.9;font-size:17px}
.pg{max-width:760px;margin:0 auto;padding:16px 16px 80px}
.top{display:flex;justify-content:space-between;align-items:baseline;gap:16px;flex-wrap:wrap;padding-bottom:12px;border-bottom:1px solid var(--line)}
h1{font-family:var(--font-head);font-weight:600;font-size:clamp(20px,5vw,28px);line-height:1.3;margin:20px 0 6px}
.sum{font-family:var(--font-mono);font-size:13px;color:var(--muted)}
.sum b{color:var(--ink);font-weight:600}
.sum .over{color:var(--accent)}
.pgs{margin-top:20px}
.pgs section{padding:18px 0;border-bottom:1px solid var(--line);scroll-margin-top:8px}
.pgs h2{font-family:var(--font-head);font-size:17px;font-weight:600;line-height:1.4;display:flex;gap:10px;align-items:baseline}
.pgs h2 .no{font-family:var(--font-mono);font-size:12px;color:var(--muted);font-weight:400}
.pgs .meta{font-family:var(--font-mono);font-size:12px;color:var(--muted);margin:2px 0 8px}
.pgs .none{color:var(--muted);font-size:14px}
@media print{.views{display:none}body{background:#fff}}
"""


def build_script(plan, theme):
    units, _ = _script_units(plan)
    rate = deck_model.script_rate(plan.get("typedef"))
    total_chars = sum(u[4] for u in units)
    planned = p_(plan["deck"]).get("minutes")
    over = isinstance(planned, (int, float)) and planned > 0 and total_chars > planned * rate
    sm = (f'<p class="sum">全 {len(units)} 枚 ・ <b>{total_chars}</b> 字 ・ 1 分 {rate} 字で約 <b>{total_chars / rate:.1f}</b> 分'
          + (f' ・ <span class="{"over" if over else ""}">持ち時間 {planned:g} 分</span>' if isinstance(planned, (int, float)) else "") + "</p>")
    secs = []
    for label, title, s, _, n, lines in units:
        body = "".join(f'<p>{rich(l)}</p>' for l in lines) or '<p class="none">ノートなし</p>'
        secs.append(f'<section id="p{label}" data-id="{esc(s["node"]["id"])}"><h2><span class="no">{label}</span><span>{rich(title)}</span></h2>'
                    f'<p class="meta">{n} 字 ・ 約 {n / rate:.1f} 分</p>{body}</section>')
    body = (f'<div class="pg"><div class="top">{_nav("script.html", plan)}<span class="empty">{_stage_badge(plan)} 原稿</span></div>'
            f'<h1>{rich(plan["deck"].get("name"))}</h1>{sm}<div class="pgs">' + "".join(secs) + "</div></div>")
    return _page(f'{plan["deck"].get("name", "")}（原稿）', theme, NAV_CSS + REVIEW_CSS_TOP + SCRIPT_CSS, body)


REVIEW_CSS_TOP = """
.empty{font-size:13px;color:var(--muted)}
.tz-stage{font-family:var(--font-mono);font-size:11px;color:var(--ink);border:1px solid var(--ink);border-radius:3px;padding:0 8px;white-space:nowrap}
"""
