"""読み直し（初見の読み手）— 段 4 で、人が押したときだけ使う。

確認ビューの「📖 読み直しを頼む」で、作り方を知らない別のエージェントに渡す依頼文をコピーする。
そのエージェントは資料だけを読み、指摘を表で返す。受け取った AI は指摘を直さずに採否表（採用／不採用／保留）にして人に見せ、
人が採用したものだけを赤ペンの指摘（kind: comment）と同じ扱いで直す。

依頼文の組み立て（最初に自由記述・必ず確かめる 9 つの破綻・7 つの観点の点数）は、MIT ライセンスの
外部スキルのレビュー手順を、tazuna の流れ（deck.json が正本・赤ペン）に合わせて書き直したもの（出典は NOTICE.md）。
"""

BREAKS = (
    "タイトルに書いた数と、本文・図の数が合っていない（「3 つ」なのに 4 つ並ぶ）",
    "タイトルの結論と、図が示している結論が食い違う",
    "裏づけのない評価の言葉（限定的・十分・問題ない・最小限）",
    "前のスライドの焼き直し（同じことを 2 回言っている）",
    "目次・全体像と本編がずれている",
    "数値が合わない（合計・比率・単位）",
    "出典・注記が欠けている",
    "同じものを違う言い回しで呼んでいる",
    "専門用語の使い方が分野の定義と違う",
)
AXES = ("話の筋が通るか", "1 枚 1 メッセージか", "情報の組み立て", "スライドの見た目", "説得力", "一貫性", "誠実さ（盛っていないか）")


def request_text(plan, deck_path):
    deck = deck_path or "deck.json"
    n = len(plan["slides"])
    lines = [
        f"# 資料の読み直し（初見の読み手として）— {plan['deck'].get('name', '')}",
        "",
        f"対象: `{deck}`（正本・{n} 枚）と、同じフォルダの `interactive/present.html`（発表ビュー）。",
        "**ほかのファイルは読まない**（作り方の説明・規約・スキル・過去のやりとりは見ない。初見の読み手として読む）。",
        "",
        "## 1. 最初に自由に",
        "この資料で決める立場の人なら、どこで突き返すか。理由を 3〜10 件。下の確認項目に無い観点ほど大事。",
        "",
        "## 2. 日本語と論理",
        "引っかかる所ごとに: 枚目・原文の引用・何が問題か・言い換え案。",
        "",
        "## 3. 必ず確かめる 9 つの破綻",
    ]
    lines += [f"{i}. {b}" for i, b in enumerate(BREAKS, 1)]
    lines += [
        "",
        "## 4. 7 つの観点で 10 点ずつ（70 点満点）",
        "、".join(AXES),
        "",
        "## 5. 返す形",
        "| # | 枚目 | 指摘（原文を引用） | 種別（日本語・論理・破綻・体裁） | 言い換え案 |",
        "の表 → 観点ごとの点数と合計 → 直す順の上位 5 件。",
        "盛らずに書く。欠点を最低 3 つ挙げる（無傷の資料はない）。",
        "",
        "---",
        "受け取った AI へ: 指摘は**直さない**。採否表（# / 枚目 / 指摘 / 種別 / 採否〔採用・不採用・保留〕/ 対応・理由）にして人に見せ、"
        "人が採用したものだけを赤ペンの指摘（kind: comment）と同じ扱いで直す。意味が変わる言い換え・構成の組み替えは人が決める。",
    ]
    return "\n".join(lines)


FRESH_CSS = """
.fresh{margin:10px 0 0;display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:13px;color:var(--muted)}
.fresh button{font:inherit;font-size:14px;min-height:40px;padding:6px 12px;border:1px solid var(--line);border-radius:6px;background:var(--paper);color:var(--ink);cursor:pointer}
.fresh textarea{flex-basis:100%;min-height:30vh;font:12px/1.5 var(--font-mono);border:1px solid var(--muted);border-radius:6px;padding:8px}
.fresh textarea[hidden]{display:none}
@media print{.fresh{display:none}}
"""

FRESH_JS = r"""
(function(){
  var b = document.querySelector('[data-role="fresh-eye"]'), src = document.getElementById('tz-fresh');
  if (!b || !src) return;
  var msg = document.querySelector('.fresh .msg'), ta = document.querySelector('.fresh textarea');
  b.addEventListener('click', function(){
    var text = src.textContent;
    var show = function(ok){
      msg.textContent = ok ? 'コピーしました。AI のチャットに貼ってください（別のエージェントに読ませます）。' : 'コピーできませんでした。下の文を全部選んでコピーしてください。';
      if (!ok) { ta.hidden = false; ta.value = text; ta.focus(); ta.select(); }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(function(){ show(true); }, function(){ show(false); }); return; }
    } catch (e) { /* 下へ */ }
    show(false);
  });
})();
"""


def section_html(plan, deck_path):
    body = request_text(plan, deck_path).replace("</", "<\\/")   # script の中身はそのまま読まれる（実体参照は使えない）ので </ だけ避ける
    return ('<p class="fresh"><button type="button" data-role="fresh-eye">📖 読み直しを頼む</button>'
            '<span class="msg">作り方を知らない別のエージェントに全枚を読ませる依頼文をコピーします（押したときだけ）</span>'
            '<textarea readonly hidden aria-label="読み直しの依頼文"></textarea></p>'
            f'<script type="text/plain" id="tz-fresh">{body}</script>')
