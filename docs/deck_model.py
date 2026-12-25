"""deck.json（正本）を読む・検査する・置き場所を決める。標準ライブラリだけで動く。

正本の形は docs/DECK_FORMAT.md。文書の種類ごとの型（章立て・レイアウト・役割 → 置き場所・上限）は
types/<doc_type>.json に置き、ここには書かない（種類が変われば置き場所も変わるため）。

主な入口:
  load_json(path)              … JSON を読む
  load_type(doc_type)          … types/<doc_type>.json を読む
  validate(raw, typedef)       … 形の検査（errors, warnings）。errors があればビルドしない
  plan(raw, typedef)           … 描く順番・置き場所・警告を決めた「計画」を返す（HTML はこれだけを見る）
"""
import json
import re
import struct
from pathlib import Path

import card_refs
import part_draw
import parts as part_book  # 部品帳（plan() の中に同じ名前の変数があるので別名）

HERE = Path(__file__).resolve().parent
TYPES_DIR = HERE / "types"

FORMAT = "deck"
FORMAT_VERSION = 1
ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
KINDS = ("deck", "question", "claim", "pillar", "evidence", "point", "chapter", "slide", "text", "figure")
RELS = ("contains", "traces")
# contains の親 → 子 として許す組み合わせ（ツリーと構成の 2 本の木）
PARENT_KINDS = {
    "claim": ("question",),   # 問い（任意）の下に主張を 1 つ。問いが無ければ主張が根
    "pillar": ("claim",),
    "evidence": ("pillar",),
    "point": ("evidence", "point"),   # 要素: 根拠の下に何段でも分解する
    "chapter": ("deck",),
    "slide": ("chapter",),
    "text": ("slide",),
    "figure": ("slide",),
}
ROOT_KINDS = ("deck", "question", "claim")
# traces（スライドの from）になれる種類: 根拠と、その下の要素
FROM_KINDS = ("evidence", "point")
# 構成ツリーの段（主張を 0 段目）がこれを超えたら参考の警告（W_TREE_DEEP）
TREE_DEEP = 8
# 親が無くても警告しない種類（問いを置かない資料では主張が根になる）
OPTIONAL_PARENT = ("claim",)
# 作業の段（SKILL.md の 段 0〜6）。project.tazuna.stage に番号で記録する。6 = 人が手直しした最終版を正本へ戻した（出力済み）
STAGES = ("ブリーフ", "構成", "骨子", "本文", "見ながら直す", "出力", "戻す・出力済み")
# 未確定の印: [要確認: …] [要確認] [TODO: …] [TODO]（全角の［］・【】も同じ）。この印を含む文は「未確定」
TODO_RE = re.compile(r"\[\s*(?:要確認|TODO)[^\]]*\]|［\s*(?:要確認|TODO)[^］]*］|【\s*(?:要確認|TODO)[^】]*】", re.IGNORECASE)  # 同じ種類の括弧で閉じる（中に別の括弧が入ってよい）
# 警告の優先度。型の warning_levels が個別に上書きできる。表の順 = 並べる順
LEVELS = ("要対応", "確認", "参考")
# 図の素材（段3の最後に決める。props.source）。値 → 表示名
FIG_SOURCES = {"screenshot": "実物のスクショ", "photo": "写真", "generated": "画像生成", "drawn": "AI が作図", "none": "図なし"}

WARNING_LEVELS = {
    "W_TODO": "要対応", "W_TITLE_MISSING": "要対応", "W_COLUMNS": "要対応", "W_TIME": "要対応",
    "W_TITLE_LONG": "確認", "W_LEAD_LONG": "確認", "W_LEAD_LABEL": "確認", "W_TITLE_ACTION": "確認", "W_BODY_COUNT": "確認", "W_BODY_LONG": "確認", "W_COLUMN_HEAD_LONG": "確認",
    "W_NOTES_LONG": "確認", "W_NO_FIGURE": "確認", "W_NO_SOURCE": "確認", "W_EMPTY_CHAPTER": "確認", "W_SECTION": "確認", "W_SECTION_MISSING": "確認", "W_NO_FROM": "確認",
    "W_UNUSED_EVIDENCE": "参考", "W_TREE_DEEP": "参考", "W_STAGE_MISSING": "参考",
    "W_SCRIPT_TIME": "要対応", "W_TREE_DRIFT": "確認", "W_CAPTION_DUP": "確認", "W_CAPTION_ROLE": "確認", "W_FORM_KIND": "確認", "W_MARK_FIGURE": "確認",
    "W_MULTI_SENTENCE": "確認", "W_TRAILING_PERIOD": "参考", "W_TITLE_DESU_MASU": "確認", "W_CALLOUT_BAND": "確認", "W_PART_UNKNOWN": "要対応", "W_PART_DATA": "要対応",
    "W_HUMAN_CHANGED": "確認",
    "W_CARD_CHANGED": "要対応", "W_CARD_MISSING": "要対応", "W_CARD_OLD": "確認", "W_CARD_SOURCE": "確認", "W_CARD_UNSEEN": "参考", "W_CARD_MEMO": "参考",
    "W_EMPTY_BULLET": "確認", "W_WORDING": "確認",
    "W_TITLE_PAREN": "確認", "W_CAPTION_LONG": "確認", "W_MATH_INLINE": "確認", "W_MARK_MIX": "確認",
    "W_AITE": "確認",
}
# 文の終わり（後ろにまだ文字が続くもの）。1 項目に何文あるかを数える
# タイトルの です／ます止め（コンサル資料の規約）
# 題の主文が「何をしたか」で終わる（作業の報告）。題は読み手が何を信じればよいか（主張）を書く
TITLE_ACTION_RE = re.compile(r"(評価|比較|検討|同定|分析|検証|実施|調査|整理|測定|算出|導出)(した|する|を行った|を行う|を実施した)$|(表す|示す|求めた|調べた|行った|まとめた)$")
LEAD_LABEL_RE = re.compile(r"^\s*(なぜ|何故|理由|結論|根拠|ポイント|要点)\s*[:：]")
DESU_MASU_RE = re.compile(r"(です|ます|でした|ました|ません|でしょう)[。！？!?]?$")
SENTENCE_END_RE = re.compile(r"[。！？!?](?=\s*\S)")
DRIFT_MIN = 0.1         # 根拠の言葉（2 文字の組）がこの割合より少ししか題に無ければ W_TREE_DRIFT
# イラスト・写真・ダイアグラムの注に書いてよいこと: イメージ・例であること、出典。書くことが無ければ注は出さない（props.caption: ""）
CAPTION_NOTE_RE = re.compile(r"イメージ|例|模式|概念|出典|引用|提供|撮影|※|©|\(c\)", re.I)
CAPTION_ROLE_TYPES = ("イラスト", "写真", "ダイアグラム")
# 主張の種類（slide の props.says）→ 合う図の種類。形は木の頁の主張で決まる（量ならグラフ・比べるなら表・順番なら流れ図・形なら絵・結論は文だけ）
SAYS_FORMS = {"量": ("グラフ",), "比較": ("表",), "手順": ("ダイアグラム",), "構造": ("ダイアグラム", "イラスト"), "形": ("イラスト", "写真"), "結論": ()}
MARK_RE = re.compile(r"^\s*[❶-❿①-⑩]")
CAPTION_DUP_MIN = 0.8   # 注釈の言葉がこの割合以上 本文・図の中の 1 つの文にあれば W_CAPTION_DUP
CAPTION_DUP_CHARS = 12  # これより短い注釈（図の名前）は見ない
# 研究の説明の作法（tazuna-docs/RESEARCH.md）の検査。型の rules に挙げたものだけ効く
PAREN_RE = re.compile(r"[（(][^）)]*[）)]")                     # 題の括弧の注釈（no_paren_title）
CAPTION_MAX_LINES = 2                                             # 図の下の注は 2 行以内（caption_two_lines）
CAPTION_LINE_CHARS = 45                                           # 1 行の字数の目安（全角）
MATH_INLINE_RE = re.compile(r"(?<![\w/.])[A-Za-z\u0370-\u03ff]{1,6}_[A-Za-z0-9{\u0370-\u03ff]|[A-Za-z0-9)\]]\^[A-Za-z0-9{(\-]")  # 添え字・べき乗を地の文で書いた疑い（math_typeset）
SUB_TOKEN_RE = re.compile(r"(?<![\w/.])[A-Za-z\u0370-\u03ff]{1,6}_[\w{\u0370-\u03ff][\w{}\u0370-\u03ff]*")
POW_RE = re.compile(r"[A-Za-z0-9)\]]\^[A-Za-z0-9{(\-]")


def math_inline_hit(text):
    """添え字・べき乗を地の文で書いた疑いの語を返す（無ければ None）。
    snake_case の名前（全部小文字で、_ で切った各部が 2 字以上: cad_kit・boat_model）とバッククォートの中は式ではないので外す（2026-12-05 P4 の指摘: 24 件中 22 件が名前）。"""
    t = re.sub(r"`[^`]*`", "", text or "")
    for m in SUB_TOKEN_RE.finditer(t):
        tok = m.group(0)
        if tok == tok.lower() and all(len(x) >= 2 for x in tok.split("_")):
            continue
        return tok
    m = POW_RE.search(t)
    return m.group(0) if m else None
OTHER_MARKS_RE = re.compile(r"[①-⑳]|[（(]\d{1,2}[）)]")         # ❶ の印と別の番号の系統（one_mark_system）
# 言い換え表（tazuna-wording）。リポジトリ直下から読む。同じ from はリポジトリの表が勝つ
WORDING_TABLES = (".claude/skills/tazuna-wording/terms.json", "tazuna/wording.json")
SCRIPT_RATE = 300       # 原稿の読む速さ（字/分）。型の limits.notes_chars_per_minute が優先
BODY_SIZES = ("body", "caption")   # スライドの本体の文の大きさ（props.body_size。小さな図を大きく見せるとき caption）
COLUMN_STYLES = ("numbers", "steps")  # 比較・3 列の列の書き方（numbers = 数字 01 02 03・既定 ／ steps = 丸と線の手順）


def load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load_type(doc_type):
    p = TYPES_DIR / f"{doc_type}.json"
    if not ID_RE.match(doc_type or "") or not p.exists():
        raise FileNotFoundError(f"文書の種類 '{doc_type}' の型が見つかりません（{TYPES_DIR.name}/{doc_type}.json）")
    return load_json(p)


def figure_image(f, deck_dir):
    """図の実体の場所（PPTX と HTML で共通の探し方）。props.image（deck のフォルダからの相対パス）→
    図の参照（props.diagram）を export_figures.mjs が書き出した figures/<図の id>.png の順に探す。
    無ければ None。"""
    p = props(f)
    if not deck_dir:
        return None
    if isinstance(p.get("image"), str) and p["image"]:
        q = Path(deck_dir) / p["image"]
        return q if q.is_file() else None
    if isinstance(p.get("diagram"), str) and p["diagram"]:
        q = Path(deck_dir) / "figures" / f"{f['id']}.png"
        return q if q.is_file() else None
    return None


def image_size(path):
    """画像の幅・高さ（px）。PNG・JPEG・GIF のヘッダーだけ読む（追加の部品は要らない）。読めなければ None。"""
    try:
        with open(path, "rb") as fh:
            b = fh.read(32)
            if b[:8] == b"\x89PNG\r\n\x1a\n":
                return struct.unpack(">II", b[16:24])
            if b[:6] in (b"GIF87a", b"GIF89a"):
                return struct.unpack("<HH", b[6:10])
            if b[:2] == b"\xff\xd8":
                fh.seek(2)
                while True:
                    m = fh.read(4)
                    if len(m) < 4 or m[0] != 0xFF:
                        return None
                    if m[1] == 0x01 or 0xD0 <= m[1] <= 0xD8:
                        fh.seek(-2, 1)
                        continue
                    if 0xC0 <= m[1] <= 0xCF and m[1] not in (0xC4, 0xC8, 0xCC):
                        h, w = struct.unpack(">HH", fh.read(5)[1:5])
                        return (w, h)
                    fh.seek(struct.unpack(">H", m[2:4])[0] - 2, 1)
    except (OSError, struct.error):
        return None
    return None


FIGURE_BOX_ASPECT = 1.76   # 図＋説明で図に割り当てる箱の縦横比（幅 7 割・本体の高さ。16:9 の資料）


def figure_flow(figs, deck_dir=None):
    """図が 2 つ以上あるスライドで、図をどう並べるか。"col"（上下）か "row"（左右）。HTML も PPTX もこの関数 1 つで決める。
    規則: 全部の図の縦横比が分かる（画像がある）ときだけ、箱に収めたときの図の面積が大きい方を選ぶ
    （横長の図は上下・縦長に近い図は左右）。縦横比が分からない図（画像が無い枠・表・部品）が 1 つでもあれば上下。
    表・グラフ・ダイアグラムは横長が多く、左右に並べると 1 つあたりの幅が半分になって字が潰れる・下が切れるため、既定は上下。"""
    n = len(figs)
    if n < 2:
        return "col"
    ratios = []
    for f in figs:
        q = figure_image(f, deck_dir)
        sz = image_size(q) if q else None
        if not sz or not sz[0] or not sz[1]:
            return "col"
        ratios.append(sz[0] / sz[1])

    def fit(bw, bh):   # 幅 bw・高さ bh の箱に、縦横比を保って収めた図の面積の合計
        return sum(min(bw, bh * a) * min(bh, bw / a) for a in ratios)
    r = FIGURE_BOX_ASPECT
    return "row" if fit(r / n, 1.0) > fit(r, 1.0 / n) + 1e-9 else "col"


# 読まない行・印: 「［クリック］」のような括弧だけの行・「メモ:」で始まる行。行の頭の括弧の印も読まない
_MARK = r"(?:［[^］]*］|\[[^\]]*\]|【[^】]*】|〔[^〕]*〕)"
SKIP_LINE_RE = re.compile(r"^\s*(?:" + _MARK + r"\s*)*$|^\s*(?:メモ|MEMO|memo|Memo)\s*[:：]")
LEAD_MARK_RE = re.compile(r"^\s*(?:" + _MARK + r"\s*)+")


def speakable(text):
    """原稿のうち声に出す部分（読み上げビュー・原稿の字数で使う）。印だけの行・メモの行を除き、行頭の印を外す。"""
    out = []
    for line in str(text or "").splitlines():
        if not line.strip() or SKIP_LINE_RE.search(line):
            continue
        out.append(LEAD_MARK_RE.sub("", line))
    return "\n".join(out)


# 言葉の近さ（題と根拠のズレ・注釈と図の重なり）。漢字・カナ・英数の 2 文字の組で比べる（辞書を使わない）
_WORD_CH = re.compile(r"[\u4e00-\u9fff\u3005\u30a1-\u30fa\u30fcA-Za-z0-9\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]")


def bigrams(text):
    t = TODO_RE.sub("", str(text or ""))
    grams, run = set(), ""
    for ch in t + " ":
        if _WORD_CH.match(ch):
            run += ch.lower()
            continue
        if len(run) == 1:
            grams.add(run)
        grams.update(run[i:i + 2] for i in range(len(run) - 1))
        grams = {g for g in grams if not g.isdigit()}   # 数字だけの組は言葉の近さに数えない
        run = ""
    return grams


def overlap(a, b):
    """a の組のうち b にもある割合（0〜1）。a が空なら 0。"""
    ga = bigrams(a)
    return len(ga & bigrams(b)) / len(ga) if ga else 0.0


def _strings(v):
    if isinstance(v, str):
        yield v
    elif isinstance(v, dict):
        for x in v.values():
            yield from _strings(x)
    elif isinstance(v, (list, tuple)):
        for x in v:
            yield from _strings(x)


# 図に足す画像（後処理でしていた書き方の正式な指定）: below_image 図の下の画像・inset 右下などに重ねる小さな図・reveal クリックで重ねる画像
INSET_CORNERS = ("br", "bl", "tr", "tl")


def extra_images(f):
    """図ノードの追加の画像 [(鍵, deck のフォルダからの相対パス)]。鍵は below / inset / reveal-0, reveal-1 …"""
    p = props(f)
    out = []
    if isinstance(p.get("below_image"), str) and p["below_image"]:
        out.append(("below", p["below_image"]))
    ins = p.get("inset")
    if isinstance(ins, dict) and isinstance(ins.get("image"), str) and ins["image"]:
        out.append(("inset", ins["image"]))
    for i, r in enumerate(p.get("reveal") or []):
        if isinstance(r, str) and r:
            out.append((f"reveal-{i}", r))
    return out


HEADING_TYPES = ("グラフ", "表")
FIG_HEADING_MIN = 14   # 図の題の字数の下限（これ未満は中身を表さない見出し。12/18 の q13d・q12b の悪い題は 5〜13 字、直した題は 14 字以上）


def heading_of(f):
    """図の上に出す題（下線つき）。props.heading があればそれ（"" なら出さない）、無ければグラフと表だけ図の名前。
    人の指摘（12/18）: グラフ・表は、何の図かを先に分かってから読みたい。"""
    p = props(f)
    if isinstance(p.get("heading"), str):
        return p["heading"]
    return (f.get("name") or "") if p.get("figure_type") in HEADING_TYPES else ""


def caption_of(f):
    """図の下に出す注釈。props.caption があればそれ（"" なら出さない）、無ければ図の名前。
    上に題を出す図は、名前を二度出さない（注釈は props.caption を書いたときだけ）。"""
    p = props(f)
    if isinstance(p.get("caption"), str):
        return p["caption"]
    return "" if heading_of(f) else (f.get("name") or "")


def script_rate(typedef):
    """原稿の読む速さ（字/分）。型の limits.notes_chars_per_minute が優先、無ければ SCRIPT_RATE。"""
    typedef = typedef or {}
    return (typedef.get("limits") or {}).get("notes_chars_per_minute") or next(
        (l.get("limits", {}).get("notes_chars_per_minute") for l in typedef.get("layouts", []) if l.get("limits", {}).get("notes_chars_per_minute")), None) or SCRIPT_RATE


def script_lines(s):
    """スライド 1 枚の声に出す原稿（行のリスト）。ノート本文（印・メモを除く）＋ノートの文（text 節点）。"""
    lines = [l for l in speakable(s.get("notes_text")).splitlines() if l.strip()]
    return lines + [str(t.get("name")) for t in s.get("notes", []) if str(t.get("name") or "").strip()]


def script_chars(s):
    return sum(chars(l) for l in script_lines(s))


BOLD_RE = re.compile(r"\*\*(.+?)\*\*", re.S)


def strip_bold(s):
    """文の中の強調 `**…**` の印を外した文字列（字数・幅を測るときに使う）。対の無い ** はそのまま。"""
    return BOLD_RE.sub(lambda m: m.group(1), str(s or ""))


def bold_runs(s):
    """文を [(文字列, 太字か)] に分ける（`**…**` が太字）。印は含まない。HTML は <b>・PPTX は太字の run。"""
    s, out, pos = str(s or ""), [], 0
    for m in BOLD_RE.finditer(s):
        if m.start() > pos:
            out.append((s[pos:m.start()], False))
        out.append((m.group(1), True))
        pos = m.end()
    if pos < len(s):
        out.append((s[pos:], False))
    return out or [("", False)]


def split_lead(s):
    """まとめの文頭の強調（`**見出し**本文`）を (見出し, 本文) に分ける。文頭が強調でなければ None。"""
    m = re.match(r"\s*\*\*(.+?)\*\*\s*(.*)$", str(s or ""), re.S)
    return (m.group(1), m.group(2)) if m else None


def text_em(s):
    """文の幅の見積もり（em。全角・幅広の字は 1・それ以外は 0.55）。PPTX で 1 行に入るかを決めるのに使う（HTML は自然に折り返す）。"""
    import unicodedata
    return sum(1.0 if unicodedata.east_asian_width(c) in "WF" else 0.55 for c in strip_bold(s))


def line_count(s, width_pt, size_pt):
    """文が幅 width_pt・大きさ size_pt の箱で何行になるかの見積もり（改行 \\n は行を分ける。最低 1）。"""
    per = max(width_pt / size_pt, 1.0)
    return max(1, sum(max(1, -(-int(text_em(x) * 100) // int(per * 100 * 0.94))) for x in str(s or "").split("\n")))


def chars(s):
    """上限の数え方: 空白を除いた文字の数（全角・半角とも 1）。強調の印 ** は数えない。"""
    return len(re.sub(r"\s", "", strip_bold(s)))


def props(node):
    p = node.get("props")
    return p if isinstance(p, dict) else {}


def kind_of(node):
    return props(node).get("kind")


def is_proposal(node):
    return bool(props(node).get("proposal"))


# ───────────────────────────── 形の検査 ─────────────────────────────

def validate(raw, typedef=None):
    """deck.schema.json の要点を標準ライブラリだけで検査する。戻り値 (errors, warnings)。"""
    errors, warnings = [], []
    if not isinstance(raw, dict):
        return ["最上位が JSON オブジェクトではありません"], warnings
    proj = raw.get("project")
    if not isinstance(proj, dict):
        errors.append("project がありません")
        proj = {}
    for k in ("id", "title"):
        if not isinstance(proj.get(k), str) or not proj.get(k):
            errors.append(f"project.{k} は空でない文字列が必要です")
    tz = proj.get("tazuna")
    if not isinstance(tz, dict):
        errors.append("project.tazuna がありません（format / version / doc_type）")
        tz = {}
    if tz.get("format") != FORMAT:
        errors.append(f"project.tazuna.format は '{FORMAT}' です")
    if tz.get("version") != FORMAT_VERSION:
        errors.append(f"project.tazuna.version は {FORMAT_VERSION} です")
    if "stage" in tz and (not isinstance(tz["stage"], int) or isinstance(tz["stage"], bool) or not 0 <= tz["stage"] < len(STAGES)):
        errors.append(f"project.tazuna.stage は 0〜{len(STAGES) - 1} の整数です（いま: {tz['stage']!r}）")
    if typedef is None:
        try:
            typedef = load_type(tz.get("doc_type"))
        except FileNotFoundError as e:
            errors.append(str(e))
            return errors, warnings
    elif tz.get("doc_type") != typedef.get("id"):
        errors.append(f"project.tazuna.doc_type '{tz.get('doc_type')}' と型 '{typedef.get('id')}' が違います")
    ctypes = {c["id"]: c for c in typedef.get("chapter_types", [])}
    if tz.get("chapter_type") not in ctypes:
        errors.append(f"project.tazuna.chapter_type は {list(ctypes)} のどれかです（いま: {tz.get('chapter_type')!r}）")

    graph = raw.get("graph")
    if not isinstance(graph, dict) or not isinstance(graph.get("nodes"), list) or not isinstance(graph.get("edges"), list):
        errors.append("graph.nodes と graph.edges（配列）が必要です")
        return errors, warnings
    if "diagrams" in raw and not isinstance(raw["diagrams"], list):
        errors.append("diagrams は図の配列です")
    elif not raw.get("diagrams"):
        warnings.append("図（diagrams）がありません。図ツールで開くには --sync-views で作ってください")

    layouts = {l["id"] for l in typedef.get("layouts", [])}
    max_cols = max([l.get("columns", 0) for l in typedef.get("layouts", [])] + [2])
    roles = {r["id"] for r in typedef.get("roles", [])}
    ftypes = set(typedef.get("figure_types", []))
    nodes = {}
    counts = {k: 0 for k in KINDS}
    for i, n in enumerate(graph["nodes"]):
        where = f"graph.nodes[{i}]"
        if not isinstance(n, dict):
            errors.append(f"{where} がオブジェクトではありません")
            continue
        nid = n.get("id")
        if not isinstance(nid, str) or not ID_RE.match(nid):
            errors.append(f"{where}: id は英数字・_・- だけ（':' 不可）: {nid!r}")
            continue
        if nid in nodes:
            errors.append(f"id が重複しています: {nid}")
            continue
        nodes[nid] = n
        if "name" in n and not isinstance(n["name"], str):
            errors.append(f"{nid}: name は文字列です")
        if "props" in n and not isinstance(n["props"], dict):
            errors.append(f"{nid}: props はオブジェクトです")
        p = props(n)
        k = p.get("kind")
        if k not in KINDS:
            errors.append(f"{nid}: props.kind は {list(KINDS)} のどれかです（いま: {k!r}）")
            continue
        counts[k] += 1
        errors.extend(card_refs.problems(nid, p))   # 元のカード（props.cards・cards_seen）
        if "hidden" in p and not isinstance(p["hidden"], bool):
            errors.append(f"{nid}: props.hidden は true / false です（部品を消す指定）")
        if "proposal" in p and not isinstance(p["proposal"], bool):
            errors.append(f"{nid}: props.proposal は true / false です")
        if k == "slide":
            if p.get("layout") not in layouts:
                errors.append(f"{nid}: props.layout は {sorted(layouts)} のどれかです（いま: {p.get('layout')!r}）")
            if "minutes" in p and (not isinstance(p["minutes"], (int, float)) or isinstance(p["minutes"], bool) or p["minutes"] < 0):
                errors.append(f"{nid}: props.minutes は 0 以上の数です")
            if "notes" in p and not isinstance(p["notes"], str):
                errors.append(f"{nid}: props.notes は文字列です")
            if "columns" in p and (not isinstance(p["columns"], list) or not all(isinstance(c, str) for c in p["columns"])):
                errors.append(f"{nid}: props.columns は文字列の配列です")
            if "column_style" in p and p["column_style"] not in COLUMN_STYLES:
                errors.append(f"{nid}: props.column_style は {list(COLUMN_STYLES)} のどれかです（いま: {p['column_style']!r}）")
            if "column_marks" in p and not isinstance(p["column_marks"], bool):  # 旧: column_style に置き換え（true は numbers）
                errors.append(f"{nid}: props.column_marks は true / false です（いまは column_style を使う）")
            if "next_hint" in p and not isinstance(p["next_hint"], str):
                errors.append(f"{nid}: props.next_hint は文字列です（例: 実施例は次ページ）")
            if "figure_ratio" in p and (not isinstance(p["figure_ratio"], (int, float)) or isinstance(p["figure_ratio"], bool) or not 0.2 <= p["figure_ratio"] <= 0.9):
                errors.append(f"{nid}: props.figure_ratio は 0.2〜0.9 の数です（図の幅の割合。文の箱は残り）")
            if "body_size" in p and p["body_size"] not in BODY_SIZES:
                errors.append(f"{nid}: props.body_size は {list(BODY_SIZES)} のどれかです")
        elif k == "text":
            if p.get("role") not in roles:
                errors.append(f"{nid}: props.role は {sorted(roles)} のどれかです（いま: {p.get('role')!r}）")
            if "mark" in p and (not isinstance(p["mark"], int) or isinstance(p["mark"], bool) or not 1 <= p["mark"] <= 9):
                errors.append(f"{nid}: props.mark は 1〜9 の整数です")
            if "column" in p and (not isinstance(p["column"], int) or isinstance(p["column"], bool) or not 0 <= p["column"] < max_cols):
                errors.append(f"{nid}: props.column は 0〜{max_cols - 1} の整数です（列の番号・左から）")
        elif k == "figure":
            if p.get("figure_type") not in ftypes:
                errors.append(f"{nid}: props.figure_type は {sorted(ftypes)} のどれかです（いま: {p.get('figure_type')!r}）")
            if "role" in p and p["role"] not in roles:
                errors.append(f"{nid}: props.role は {sorted(roles)} のどれかです（いま: {p.get('role')!r}）")
            if "source" in p and p["source"] not in FIG_SOURCES:
                errors.append(f"{nid}: props.source は {sorted(FIG_SOURCES)} のどれかです（いま: {p.get('source')!r}）")
            for key in ("image", "diagram", "request", "caption", "below_image"):
                if key in p and not isinstance(p[key], str):
                    errors.append(f"{nid}: props.{key} は文字列です")
            ins = p.get("inset")
            if "inset" in p and not (isinstance(ins, dict) and isinstance(ins.get("image"), str)
                                     and ins.get("corner", "br") in INSET_CORNERS
                                     and isinstance(ins.get("size", 0.3), (int, float)) and 0.1 <= ins.get("size", 0.3) <= 0.6):
                errors.append(f"{nid}: props.inset は {{image, corner（{'/'.join(INSET_CORNERS)}・既定 br）, size（0.1〜0.6・既定 0.3）}} です")
            if "reveal" in p and not (isinstance(p["reveal"], list) and all(isinstance(x, str) for x in p["reveal"])):
                errors.append(f"{nid}: props.reveal は画像のパスの配列です（クリックで順に重ねる）")
        elif k == "deck":
            if "minutes" in p and (not isinstance(p["minutes"], (int, float)) or isinstance(p["minutes"], bool)):
                errors.append(f"{nid}: props.minutes は数です")
        elif k == "chapter":
            if not isinstance(p.get("section"), str):
                errors.append(f"{nid}: props.section（章立ての位置・軸①）が必要です")
    if counts["deck"] != 1:
        errors.append(f"kind=deck のノードはちょうど 1 つです（いま {counts['deck']} 個）")
    if counts["question"] > 1:
        errors.append(f"kind=question のノードは 1 つまでです（いま {counts['question']} 個）")
    if counts["claim"] > 1:
        errors.append(f"kind=claim のノードは 1 つまでです（いま {counts['claim']} 個）")

    edge_ids, parent = set(), {}
    for i, e in enumerate(graph["edges"]):
        where = f"graph.edges[{i}]"
        if not isinstance(e, dict):
            errors.append(f"{where} がオブジェクトではありません")
            continue
        eid = e.get("id")
        if not isinstance(eid, str) or not ID_RE.match(eid):
            errors.append(f"{where}: id は英数字・_・- だけ: {eid!r}")
            continue
        if eid in edge_ids:
            errors.append(f"エッジ id が重複しています: {eid}")
            continue
        edge_ids.add(eid)
        rel, a, b = e.get("rel"), e.get("from"), e.get("to")
        if rel not in RELS:
            errors.append(f"{eid}: rel は {list(RELS)} のどれかです（いま: {rel!r}）")
            continue
        if a not in nodes or b not in nodes:
            errors.append(f"{eid}: from / to のノードがありません（{a} → {b}）")
            continue
        ka, kb = kind_of(nodes[a]), kind_of(nodes[b])
        if rel == "contains":
            if ka not in PARENT_KINDS.get(kb, ()):
                errors.append(f"{eid}: {ka} は {kb} を含めません（{a} → {b}）")
            elif b in parent:
                errors.append(f"{eid}: {b} の親が 2 つあります（{parent[b]} と {a}）")
            else:
                parent[b] = a
        else:  # traces = スライド ← 根拠・要素（slide.from）
            if ka not in FROM_KINDS or kb != "slide":
                errors.append(f"{eid}: traces は 根拠(evidence)・要素(point) → スライド(slide) だけです（{ka} → {kb}）")
    for nid in parent:   # 要素は要素を含めるので、親をたどって輪になっていないか
        seen, x = {nid}, parent.get(nid)
        while x is not None:
            if x in seen:
                errors.append(f"{nid}: contains が輪になっています（親をたどると自分に戻る）")
                break
            seen.add(x)
            x = parent.get(x)
    for nid, n in nodes.items():
        k = kind_of(n)
        if k in PARENT_KINDS and nid not in parent and k not in OPTIONAL_PARENT:
            warnings.append(f"{nid}: 親がありません（{k} は {PARENT_KINDS[k][0]} の下に置く）→ 描きません")
    return errors, warnings


# ───────────────────────────── 計画（置き場所と警告） ─────────────────────────────

class Deck:
    """検査済みの raw を引きやすくしたもの。兄弟の順番 = graph.edges に contains が並ぶ順。"""

    def __init__(self, raw):
        self.raw = raw
        self.project = raw["project"]
        self.nodes = {n["id"]: n for n in raw["graph"]["nodes"]}
        self.children, self.parent, self.from_ = {}, {}, {}
        self.used_by = {}
        for e in raw["graph"]["edges"]:
            if e["rel"] == "contains":
                self.children.setdefault(e["from"], []).append(e["to"])
                self.parent[e["to"]] = e["from"]
            elif e["rel"] == "traces":
                self.from_.setdefault(e["to"], []).append(e["from"])
                self.used_by.setdefault(e["from"], []).append(e["to"])
        self.deck = next(n for n in raw["graph"]["nodes"] if kind_of(n) == "deck")
        self.claim = next((n for n in raw["graph"]["nodes"] if kind_of(n) == "claim"), None)
        self.question = next((n for n in raw["graph"]["nodes"] if kind_of(n) == "question"), None)

    def kids(self, nid, kinds=None, proposals=False):
        out = []
        for c in self.children.get(nid, []):
            n = self.nodes[c]
            if kinds and kind_of(n) not in kinds:
                continue
            if not proposals and is_proposal(n):
                continue
            out.append(n)
        return out


def stage_label(stage):
    """段の番号 → '段 3 本文'。記録が無い・範囲外は None。"""
    if isinstance(stage, int) and not isinstance(stage, bool) and 0 <= stage < len(STAGES):
        return f"段 {stage} {STAGES[stage]}"
    return None


def find_todos(text):
    """文の中の未確定の印（[要確認: …] など）を、出てきた順に返す。"""
    return [m.group(0) for m in TODO_RE.finditer(str(text or ""))]


def text_hash(s):
    """人が直した文の印（props.human = {part: ハッシュ}）。AI が後で書き換えたら W_HUMAN_CHANGED で気づく"""
    import hashlib
    return hashlib.sha1(str(s).encode("utf-8")).hexdigest()[:12]


def part_text(node, part):
    """part（name / title / notes / lead / next_hint / caption / column-N）の今の文。無ければ None"""
    p = node.get("props") if isinstance(node.get("props"), dict) else {}
    if part in ("name", "title"):
        return node.get("name", "")
    if part in ("notes", "lead", "next_hint", "caption"):
        return p.get(part) if isinstance(p.get(part), str) else (node.get("name", "") if part == "caption" else None)
    m = re.match(r"^column-(\d)$", part or "")
    if m:
        cols = p.get("columns") or []
        i = int(m.group(1))
        return cols[i] if i < len(cols) and isinstance(cols[i], str) else None
    return None


def warning_level(typedef, code):
    return (typedef.get("warning_levels") or {}).get(code) or WARNING_LEVELS.get(code, "確認")


def _level(typedef, role):
    for r in typedef.get("roles", []):
        if r["id"] == role:
            return r["level"]
    return None


def _layout(typedef, lid):
    return next((l for l in typedef.get("layouts", []) if l["id"] == lid), {})


def _limits(typedef, layout):
    lim = dict(typedef.get("limits", {}))
    lim.update(layout.get("limits", {}))
    return lim


def split_columns(body, layout):
    """列のあるレイアウト（比較・3 列）の本体の文を列ごとに分ける。戻り値 (列[[文…]…], まとめ[文…])。
    列の番号は文の props.column（0 から）。column の無い文: まとめの行を持つレイアウト（layouts[].callout）では
    列の下の 1 行（まとめ）、そうでなければ左の列（比較の従来どおり）。列の無いレイアウトでは ([], [])。"""
    n = layout.get("columns") or 0
    if not n:
        return [], []
    cols, callout = [[] for _ in range(n)], []
    for t in body:
        c = props(t).get("column")
        if c is None and layout.get("callout"):
            callout.append(t)
        elif isinstance(c, int) and 0 <= c < n:
            cols[c].append(t)
        elif c is None:
            cols[0].append(t)
    return cols, callout


def load_wording(root="."):
    """言い換え表（種＋リポジトリ）を {replace: [{from, to, note}], readings: [{term, read}]} で返す。表が無ければ空。"""
    import json as _json
    from pathlib import Path as _P
    rep, rd = {}, {}
    for rel in WORDING_TABLES:
        f = _P(root) / rel
        if not f.is_file():
            continue
        try:
            t = _json.loads(f.read_text(encoding="utf-8"))
        except ValueError:
            continue
        for r in t.get("replace") or []:
            if r.get("from") and r.get("to"):
                rep[r["from"]] = r
        for r in t.get("readings") or []:
            if r.get("term") and r.get("read"):
                rd[r["term"]] = r
    return {"replace": list(rep.values()), "readings": list(rd.values())}


def apply_readings(text, readings):
    """読み上げる文に、読みの表の読みを当てる（長い語から）。"""
    for r in sorted(readings, key=lambda r: -len(r["term"])):
        text = text.replace(r["term"], r["read"])
    return text


AITE_PARTS = ("chevron_steps", "roadmap", "cycle")   # focus（番号）で 1 か所を強調できる部品


def raw_nodes(raw):
    ns = raw["graph"]["nodes"]
    return list(ns.values()) if isinstance(ns, dict) else ns


def aite_slide(amap, ch, no, sec, typedef, warn):
    """章の props.focus（構成図の部品の番号）があれば、その章の頭に置く合いの手のスライド（生成物・正本には書かない）。"""
    f = props(ch).get("focus")
    if f is None:
        return None
    if amap is None:
        warn("W_AITE", "章に focus がありますが、全体の構成図（figure の props.map: true）がありません")
        return None
    mp = props(amap)
    data = mp.get("data") or {}
    n_items = len(data.get("steps") or data.get("phases") or [])
    if mp.get("part") not in AITE_PARTS:
        warn("W_AITE", f"全体の構成図は部品 {'・'.join(AITE_PARTS)} のどれかにします（強調する所を番号で選べる部品）")
        return None
    if not isinstance(f, int) or not 0 <= f < n_items:
        warn("W_AITE", f"章の focus は 0〜{n_items - 1} の番号にします（構成図の何番目を強調するか）")
        return None
    sid = f"{ch['id']}__aite"
    node = {"id": sid, "name": ch.get("name", ""), "props": {"kind": "slide", "layout": "figure_only", "minutes": 0, "expects_from": False, "generated": "aite"}}
    fig = {"id": f"{amap['id']}__{ch['id']}", "name": amap.get("name", ""),
           "props": dict(mp, data=dict(data, focus=f), map=False, generated="aite", caption="")}
    return {"node": node, "no": no, "chapter": ch, "chapter_section": sec, "layout": _layout(typedef, "figure_only"), "title": node["name"], "lead": "",
            "body": [], "figures": [fig], "notes_text": "", "notes": [], "appendix_items": [], "from": [], "aite": True,
            "columns": [], "callout": []}


def count_levels(warnings):
    """警告の優先度別の件数 → '要対応 2・確認 9・参考 3'（0 件の優先度も出す）。"""
    return "・".join(f"{lv} {sum(1 for w in warnings if w.get('level') == lv)}" for lv in LEVELS)


def plan(raw, typedef):
    """描くものを決める。戻り値 dict:
      deck, chapters[{node, slides[...]}], slides[...]（本編・番号順）, appendix[...]（予備スライド）,
      warnings[{code, id, slide, msg}], proposals[{node, parent}], tree（claim → pillar → evidence。evidence の下の要素は tree.points[親の id]）
    slide 1 枚: {node, no, chapter, layout, title, body[], figures[], notes_text, notes[], appendix_items[], from[],
                 columns[[…]…]（列のあるレイアウトだけ・split_columns）, callout[]（3 列の下のまとめ）}
    """
    d = Deck(raw)
    tz = d.project.get("tazuna", {})
    ctype = next((c for c in typedef["chapter_types"] if c["id"] == tz.get("chapter_type")), {"sections": []})
    pl_text = typedef["placement"]["text"]
    pl_fig = typedef["placement"]["figure"]
    warnings = []

    def warn(code, nid, slide, msg):
        warnings.append({"code": code, "id": nid, "slide": slide, "msg": msg, "level": warning_level(typedef, code)})

    # 人が直した文（props.human）を AI が書き換えていないか（2026-12-04 計画シート deck_edit_20261204）
    for nid, nd in raw["graph"]["nodes"].items() if isinstance(raw["graph"]["nodes"], dict) else [(x["id"], x) for x in raw["graph"]["nodes"]]:
        hm = (nd.get("props") or {}).get("human") if isinstance(nd.get("props"), dict) else None
        for part, h in (hm.items() if isinstance(hm, dict) else []):
            cur = part_text(nd, part)
            if cur is None or text_hash(cur) != h:
                warn("W_HUMAN_CHANGED", nid, None, f"人が直した文（{part}）が書き換わっています。人の直しは上書きしない（直すなら人の直しとして --apply で入れる）")
    chapters, slides = [], []
    # 合いの手（RESEARCH.md §2）: 全体の構成図（figure の props.map: true・部品）を、章の頭に章の focus だけ強調して置く
    amap = next((n for n in raw_nodes(raw) if kind_of(n) == "figure" and props(n).get("map") and not is_proposal(n)), None)
    for ch in d.kids(d.deck["id"], ("chapter",)):
        sec = props(ch).get("section", "")
        if ctype["sections"] and sec not in ctype["sections"]:
            warn("W_SECTION", ch["id"], None, f"章「{ch.get('name', '')}」の位置「{sec}」は {ctype.get('label', '')} の章立てにありません")
        chs = []
        aite = aite_slide(amap, ch, len(slides) + 1, sec, typedef, lambda code, msg: warn(code, ch["id"], None, msg))
        if aite:
            slides.append(aite)
            chs.append(aite)
        for s in d.kids(ch["id"], ("slide",)):
            p = props(s)
            lay = _layout(typedef, p.get("layout"))
            item = {"node": s, "no": len(slides) + 1, "chapter": ch, "chapter_section": sec, "layout": lay, "title": s.get("name", ""), "lead": p.get("lead", ""),
                    "body": [], "figures": [], "notes_text": p.get("notes", ""), "notes": [], "appendix_items": [],
                    "from": [d.nodes[e] for e in d.from_.get(s["id"], []) if not is_proposal(d.nodes[e])]}
            for c in d.kids(s["id"], ("text", "figure")):
                cp = props(c)
                if cp.get("hidden"):   # 部品を消す指定（正本には残す。HTML・ストーリーボード・PPTX のどれにも描かない）
                    item.setdefault("hidden", []).append(c)
                    continue
                if kind_of(c) == "figure" and cp.get("sketch"):
                    # 段2の下書き（図ツールのアイコン）。ストーリーボードにだけ描き、スライド（HTML・PPTX）には出さない
                    item.setdefault("sketches", []).append(c)
                    continue
                if kind_of(c) == "text":
                    place = pl_text.get(_level(typedef, cp.get("role")), "body")
                else:
                    place = pl_fig.get(_level(typedef, cp.get("role")) or "none", "body")
                if place == "body":
                    (item["body"] if kind_of(c) == "text" else item["figures"]).append(c)
                elif place == "notes":
                    item["notes"].append(c)
                else:
                    item["appendix_items"].append(c)
            item["columns"], item["callout"] = split_columns(item["body"], lay)
            slides.append(item)
            chs.append(item)
        chapters.append({"node": ch, "slides": chs})
        if not chs:
            warn("W_EMPTY_CHAPTER", ch["id"], None, f"章「{ch.get('name', '')}」にスライドがありません")
    # 章立ての型が「欠かせない章」（required）を持つとき、無い章を知らせる（止めない。2026-12-12 計画シート paper_report_20261212）
    have = {props(c["node"]).get("section", "") for c in chapters}
    for sec in ctype.get("required", []):
        if sec not in have:
            warn("W_SECTION_MISSING", d.deck["id"], None, f"{ctype.get('label', '')} の章「{sec}」がありません（{(ctype.get('guide') or {}).get(sec, '')}）")

    # 予備スライド: 低い役割の文・図を、元のスライドごとに 1 枚へまとめて本編の後ろに並べる
    appendix = []
    for s in slides:
        if s["appendix_items"]:
            appendix.append({"source": s, "no": f"A{len(appendix) + 1}", "items": s["appendix_items"]})

    # 警告（止めない）
    rules = set(typedef.get("rules") or [])
    for s in slides:
        sid, lay = s["node"]["id"], s["layout"]
        lim = _limits(typedef, lay)
        if "no_desu_masu_title" in rules and DESU_MASU_RE.search(TODO_RE.sub("", s["title"]).strip()):
            warn("W_TITLE_DESU_MASU", sid, sid, "タイトルが です／ます で終わっています（常体で結論を言い切る）")
        if "no_callout_band" in rules and s["callout"]:
            warn("W_CALLOUT_BAND", sid, sid, "下部の結論の行（まとめ）があります（結論はタイトルに書く）")
        if not s["title"].strip():
            if not props(s["node"]).get("no_title"):   # 概要の頁など題を置かない頁は props.no_title: true
                warn("W_TITLE_MISSING", sid, sid, "アクションタイトルがありません（題を置かない頁は props.no_title: true）")
        elif chars(s["title"]) > lim.get("title_chars", 10**9):
            warn("W_TITLE_LONG", sid, sid, f"タイトルが {chars(s['title'])} 字です（上限 {lim['title_chars']} 字）")
        if s["title"].strip() and props(s["node"]).get("layout") != "cover" and TITLE_ACTION_RE.search(s["title"].strip().rstrip("。．.")):
            warn("W_TITLE_ACTION", sid, sid, "題が「評価した」「比較した」「表す」のような作業の動詞で終わっています（何をしたかでなく、読み手が何を信じればよいかを書く）")
        if s["lead"] and LEAD_LABEL_RE.match(s["lead"]):
            warn("W_LEAD_LABEL", sid, sid, "題の下の行が「なぜ:」「結論:」のようなラベルで始まっています（題と役割がダブる。題を単独で通る一文にし、この行は外す）")
        if s["lead"] and chars(s["lead"]) > lim.get("lead_chars", 10**9):
            warn("W_LEAD_LONG", sid, sid, f"結論の行が {chars(s['lead'])} 字です（上限 {lim['lead_chars']} 字）")
        groups = s["columns"] if lay.get("limit_scope") == "column" else [s["body"]]
        for g in groups:
            if len(g) > lim.get("body_items", 10**9) and s["chapter_section"] != "参考文献":   # 文献は件数に上限を置かない
                where = "列" if lay.get("limit_scope") == "column" else "本体"
                warn("W_BODY_COUNT", sid, sid, f"{where}の項目が {len(g)} 個です（上限 {lim['body_items']} 個・{lay.get('label', '')}）")
        if len(s["callout"]) > lim.get("callout_items", 10**9):
            warn("W_BODY_COUNT", sid, sid, f"列の下のまとめが {len(s['callout'])} 行です（上限 {lim['callout_items']} 行・{lay.get('label', '')}）")
        callout_ids = {t["id"] for t in s["callout"]}
        for t in s["body"]:
            if t["id"] in callout_ids:
                if chars(t.get("name")) > lim.get("callout_chars", 10**9):
                    warn("W_BODY_LONG", t["id"], sid, f"列の下のまとめが {chars(t.get('name'))} 字です（上限 {lim['callout_chars']} 字）")
            elif chars(t.get("name")) > lim.get("body_item_chars", 10**9) and s["chapter_section"] != "参考文献":   # 文献は 1 件 1 文で長い
                warn("W_BODY_LONG", t["id"], sid, f"本体の 1 項目が {chars(t.get('name'))} 字です（上限 {lim['body_item_chars']} 字）")
        if lay.get("columns"):
            n = lay["columns"]
            heads = props(s["node"]).get("columns") or []
            if len(heads) != n or not all(str(h).strip() for h in heads):
                warn("W_COLUMNS", sid, sid, f"列見出し（columns）が {n} つ要ります（いま {len([h for h in heads if str(h).strip()])} つ・{lay.get('label', '')}）")
            for i, h in enumerate(heads[:n]):
                if chars(h) > lim.get("column_heading_chars", 10**9):
                    warn("W_COLUMN_HEAD_LONG", sid, sid, f"{i + 1} 列目の見出しが {chars(h)} 字です（上限 {lim['column_heading_chars']} 字）")
            for t in s["body"]:
                c = props(t).get("column")
                if isinstance(c, int) and c >= n:
                    warn("W_COLUMNS", t["id"], sid, f"{c + 1} 列目はありません（{lay.get('label', '')} は {n} 列）→ 描きません")
        # 根拠を期待しないレイアウト（expects_from: false）・章（章立ての型の no_from_sections）・スライド（props.expects_from: false）は出さない
        expects = lay.get("expects_from", lay.get("needs_from", False))
        if s["chapter_section"] in ctype.get("no_from_sections", []) or props(s["node"]).get("expects_from") is False:
            expects = False
        if expects and not s["from"]:
            warn("W_NO_FROM", sid, sid, "根拠（from）がつながっていません")
        if lay.get("figures") and not s["figures"]:
            warn("W_NO_FIGURE", sid, sid, f"{lay.get('label', '')} なのに本体に図がありません")
        for f in s["figures"]:   # 部品（figure の props.part）は部品帳にあるものだけ
            pid = props(f).get("part")
            if pid is not None and not part_book.get(pid):
                warn("W_PART_UNKNOWN", f["id"], sid, f"部品「{pid}」は部品帳（parts/catalog.json）にありません")
            elif pid is not None:
                for msg in part_draw.problems(pid, props(f).get("data")):
                    warn("W_PART_DATA", f["id"], sid, f"部品「{part_book.get(pid)['name']}」: {msg}（描けないので枠だけ出します）")
        # 文の書き方の規約（型の rules に挙げたものだけ。種類ごとに効く規約が違う）
        for t in s["body"]:
            txt = TODO_RE.sub("", t.get("name") or "").strip()
            n_sent = len(SENTENCE_END_RE.findall(txt)) + 1 if txt else 0
            if "one_sentence_per_item" in rules and n_sent >= 2:
                warn("W_MULTI_SENTENCE", t["id"], sid, f"1 つの項目に {n_sent} 文あります（1 項目 1 文。分けるか、ノートへ）")
            elif "no_period_single_sentence" in rules and n_sent == 1 and txt.endswith("。"):
                warn("W_TRAILING_PERIOD", t["id"], sid, "1 文だけの項目の末尾に「。」があります（付けない）")
            if not (t.get("name") or "").strip() and not props(t).get("math"):
                warn("W_EMPTY_BULLET", t["id"], sid, "空の項目があります（消す）")
            hit = math_inline_hit(txt) if "math_typeset" in rules else None
            if hit:
                warn("W_MATH_INLINE", t["id"], sid, f"添え字・べき乗を地の文で書いているようです（{hit}…）。式は props.math に TeX で書く")
        if "no_paren_title" in rules and PAREN_RE.search(TODO_RE.sub("", s["title"])):
            warn("W_TITLE_PAREN", sid, sid, "題に括弧の注釈があります（主題だけを書き、細部は図や説明へ）")
        if "one_mark_system" in rules and any(props(t).get("mark") for t in s["body"]):
            said = " ".join([s["title"], s["lead"]] + [t.get("name") or "" for t in s["body"]])
            if OTHER_MARKS_RE.search(said):
                warn("W_MARK_MIX", sid, sid, f"❶ の印と別の番号（{OTHER_MARKS_RE.search(said).group(0)}）が 1 ページに混ざっています（番号の系統は 1 つ。要素は名前で呼ぶ）")
        if "caption_two_lines" in rules:
            for f in s["figures"]:
                cap = props(f).get("caption")
                cap = f.get("name") if cap is None else cap
                lines = sum(max(1, -(-chars(x) // CAPTION_LINE_CHARS)) for x in str(cap or "").split("\n") if x.strip())
                if lines > CAPTION_MAX_LINES:
                    warn("W_CAPTION_LONG", f["id"], sid, f"図の下の注が約 {lines} 行です（2 行以内。図を読むのに要ることだけ・図に書けることは図へ）")
        # 題と根拠の言葉のズレ（スライドを直すうちに、ツリーの根拠の言葉が古くなる）。根拠の言葉が題にほとんど無ければ出す
        #   言い換えは普通なので、題・本文・ノートのどれにも根拠の言葉がほとんど無いときだけ（根拠が 3 本以上の束ねるスライドは見ない）
        if s["from"] and len(s["from"]) <= 2 and isinstance(tz.get("stage"), int) and tz["stage"] >= 2:
            said = " ".join([s["title"], s["lead"], s["notes_text"]] + [t.get("name") or "" for t in s["body"] + s["notes"]])
            near = max(overlap(f.get("name"), said) for f in s["from"])
            if near < DRIFT_MIN:
                names = "・".join(f"「{f.get('name', '')}」" for f in s["from"])
                warn("W_TREE_DRIFT", sid, sid, f"題と根拠 {names} の言葉が離れています（ツリーかスライドのどちらかが古いかもしれない）")
        # 注釈（図の下のキャプション）が図の中や本文と同じことを書いていないか。注釈は出典・注意書きなど図に無い情報だけ
        #   図の名前（何を描く図か）は短いので数えない。本文の文・部品の中の文をほぼそのまま繰り返す注釈だけを出す
        for f in s["figures"]:
            cap = f.get("name") or ""
            texts = [t.get("name") or "" for t in s["body"]] + [x for x in _strings(props(f).get("data")) if chars(x) >= 6]
            if chars(cap) >= CAPTION_DUP_CHARS and any(overlap(cap, x) >= CAPTION_DUP_MIN for x in texts):
                warn("W_CAPTION_DUP", f["id"], sid, "図の注釈が図・本文と同じことを書いています（注釈は出典・注意書きなど図に無い情報だけ。無ければ消す）")
        for f in s["figures"]:
            fp = props(f)
            cap = caption_of(f).strip()
            single = len(s["figures"]) == 1 and fp.get("column") is None and not props(s["node"]).get("figure_grid")   # 列の頭・格子の絵の下の言葉は見出しなので見ない
            if single and cap and fp.get("image") and fp.get("figure_type") in CAPTION_ROLE_TYPES and not CAPTION_NOTE_RE.search(cap):
                warn("W_CAPTION_ROLE", f["id"], sid, f"{fp.get('figure_type')}の注「{cap}」は図の説明になっています（注に書くのは、イメージ・例であることと出典だけ。無ければ props.caption を空に）")
        # 図の題（グラフ・表）は論文の図表題: 何の量を・何に対して・条件・比べるもの。短い見出し（「補正した式」など）は中身を表さない（人の指摘 12/18）
        for f in s["figures"]:
            hd = heading_of(f).strip()
            if hd and props(f).get("figure_type") in HEADING_TYPES and chars(hd) < FIG_HEADING_MIN:
                warn("W_FIG_HEADING", f["id"], sid, f"図の題「{hd}」が短く、何のグラフ・表かが分かりません（論文の図表題のように、何の量を・何に対して・どの条件で・何と比べたかを書く）")
            elif hd and props(f).get("figure_type") in HEADING_TYPES and re.search(r"[（(]", hd):
                # 括弧の補足は題を読みにくくする（人の指摘 12/18: パッと見ですぐ分かることも大事）。単位・条件・点数は注か図の中へ
                warn("W_FIG_HEADING", f["id"], sid, f"図の題「{hd}」に括弧の補足があります（題は一息で読める一文に。単位・条件・点数は注か図の中へ）")
        says = props(s["node"]).get("says")
        ftypes = [props(f).get("figure_type") for f in s["figures"]]
        if says is not None:
            if says not in SAYS_FORMS:
                warn("W_FORM_KIND", sid, sid, f"主張の種類「{says}」が分かりません（量・比較・手順・構造・形・結論のどれか）")
            elif not SAYS_FORMS[says] and ftypes:
                warn("W_FORM_KIND", sid, sid, f"主張の種類が「結論」なのに図があります（一つの結論は文だけで足りる）")
            elif SAYS_FORMS[says] and not any(t in SAYS_FORMS[says] for t in ftypes):
                warn("W_FORM_KIND", sid, sid, f"主張の種類「{says}」には{'・'.join(SAYS_FORMS[says])}が合います（今は {'・'.join(t or '?' for t in ftypes) or '図なし'}）")
        if ftypes and "グラフ" not in ftypes and any(MARK_RE.match(t.get("name") or "") for t in s["body"]):
            warn("W_MARK_FIGURE", sid, sid, "グラフの無い頁の本文に ❶ が付いています（印はグラフの中の場所を指すときだけ。図と表には付けない）")
        minutes = props(s["node"]).get("minutes")
        rate = lim.get("notes_chars_per_minute")
        spoken = chars(s["notes_text"]) + sum(chars(t.get("name")) for t in s["notes"])
        if rate and isinstance(minutes, (int, float)) and minutes > 0 and spoken > minutes * rate:
            warn("W_NOTES_LONG", sid, sid, f"ノートが {spoken} 字です（{minutes:g} 分で話せる目安 {int(minutes * rate)} 字）")
    # 段3 以降は、図ごとに素材（実物のスクショ・写真・画像生成・AI が作図・図なし）を決める（段3の最後の「図の素材決め」）
    if isinstance(tz.get("stage"), int) and tz["stage"] >= 3:
        for sl in slides:
            for f in sl["figures"]:
                if not props(f).get("source"):
                    warn("W_NO_SOURCE", f["id"], sl["node"]["id"], "図の素材（source）が決まっていません（段3の最後の「図の素材決め」）")

    # 未確定の印（1 か所ごと）。文・タイトル・ノート・列見出し・根拠など、提案でないノードの文言を全部見る
    def slide_of(nid):
        while nid is not None and kind_of(d.nodes[nid]) != "slide":
            nid = d.parent.get(nid)
        return nid
    for nid, n in d.nodes.items():
        if is_proposal(n):
            continue
        p = props(n)
        parts = [("name", n.get("name"))]
        if kind_of(n) == "slide":
            parts.append(("notes", p.get("notes")))
            parts += [(f"列見出し {i + 1}", h) for i, h in enumerate(p.get("columns") or [])]
        for k in ("audience", "change", "presenter"):
            if kind_of(n) == "deck":
                parts.append((k, p.get(k)))
        for part, txt in parts:
            for m in find_todos(txt):
                warn("W_TODO", nid, slide_of(nid), f"未確定の印が残っています: {m}" + ("" if part == "name" else f"（{part}）"))

    # 言い換え表の左の語（tazuna-wording）。文・題・結論・ノート・列見出し・注を見る。言い換え後の語を含む文は数えない
    table = load_wording()
    if table["replace"]:
        for nid, n in d.nodes.items():
            if is_proposal(n):
                continue
            p = props(n)
            txts = [n.get("name"), p.get("notes"), p.get("lead"), p.get("caption")] + list(p.get("columns") or [])
            for txt in txts:
                if not isinstance(txt, str):
                    continue
                for r in table["replace"]:
                    if r["from"] in txt and r["to"] not in txt:
                        warn("W_WORDING", nid, slide_of(nid), f"「{r['from']}」→「{r['to']}」" + (f"（{r['note']}）" if r.get("note") else "") + "（言い換え表）")

    total = sum(props(s["node"]).get("minutes", 0) or 0 for s in slides)
    # 原稿の字数から出した時間が持ち時間を超えたら、削るか持ち時間を変えるかを人に聞く
    rate = script_rate(typedef)
    script = sum(script_chars(s) for s in slides)
    planned_m = props(d.deck).get("minutes")
    if isinstance(planned_m, (int, float)) and planned_m > 0 and script > planned_m * rate:
        warn("W_SCRIPT_TIME", d.deck["id"], None, f"原稿が {script} 字です（1 分 {rate} 字で約 {script / rate:.1f} 分・持ち時間 {planned_m:g} 分）。削るか持ち時間を変えるかを人に聞く")
    planned = props(d.deck).get("minutes")
    if isinstance(planned, (int, float)) and slides and abs(total - planned) > 1e-9:
        warn("W_TIME", d.deck["id"], None, f"スライドの時間の合計が {total:g} 分です（持ち時間 {planned:g} 分）")

    no_of = {s["node"]["id"]: s["no"] for s in slides}
    tree = None
    if d.claim:
        # points: 根拠・要素の id → その下の要素（何段でも）。根拠の下が空なら載せない
        tree = {"node": d.claim, "pillars": [], "points": {}}

        def used(n):   # その節か子孫のどれかがスライドに使われている
            return any(x in no_of for x in d.used_by.get(n["id"], [])) or any(used(c) for c in d.kids(n["id"], ("point",)))

        def walk(n, depth, report=True):
            kids = d.kids(n["id"], ("point",), proposals=True)
            if kids:
                tree["points"][n["id"]] = kids
            if depth > TREE_DEEP and not kids:
                warn("W_TREE_DEEP", n["id"], None, f"構成ツリーが {depth} 段あります（主張が 0 段目）。分けすぎていないか見直す")
            if report and not is_proposal(n) and not used(n):   # 使われていない枝は根元だけに出す（子孫には出さない）
                warn("W_UNUSED_EVIDENCE", n["id"], None, "どのスライドからも使われていない" + ("根拠" if kind_of(n) == "evidence" else "要素") + "です")
                report = False
            for c in kids:
                walk(c, depth + 1, report)

        for pnode in d.kids(d.claim["id"], ("pillar",), proposals=True):
            ev = d.kids(pnode["id"], ("evidence",), proposals=True)
            tree["pillars"].append({"node": pnode, "evidence": ev})
            for e in ev:
                walk(e, 2)

    stage = tz.get("stage")
    if not stage_label(stage):
        warn("W_STAGE_MISSING", d.deck["id"], None, "段が記録されていません（project.tazuna.stage）")
    warnings.sort(key=lambda w: LEVELS.index(w["level"]) if w["level"] in LEVELS else len(LEVELS))  # 優先度順（同じ優先度の中は出た順）

    proposals = [{"node": n, "parent": d.nodes.get(d.parent.get(n["id"]))}
                 for n in raw["graph"]["nodes"] if is_proposal(n)]

    return {"deck": d.deck, "project": d.project, "typedef": typedef, "chapter_type": ctype,
            "chapters": chapters, "slides": slides, "appendix": appendix, "warnings": warnings,
            "proposals": proposals, "tree": tree, "used_by": d.used_by, "no_of": no_of,
            "total_minutes": total, "model": d, "stage": stage if stage_label(stage) else None}
