"""確認ビュー（と発表ビュー）の赤ペン — 見ながら直す段（段 4・D5）。

スライドの要素をタップ → 下に小さな板が出る → 「指摘」か「書き換え」。スライド全体への指摘もできる。
付けたものは「指摘リスト」として端末に残り（localStorage・deck ごと）、🤖 で AI への依頼文をコピーする。
コピーできない所（埋め込み表示など）では、選んでコピーできる欄を出す（ファイルのダウンロードには頼らない）。

指摘リストの形（どの環境でも同じ・build.py --apply がそのまま読む）:
  {"deck": "<deck.json のパス>", "items": [
     {"id": "t04a", "part": "name",  "kind": "edit",    "before": "旧", "after": "新"},
     {"id": "s04",  "part": "slide", "kind": "comment", "before": "…", "comment": "…"}]}
  kind: edit（書き換え）／comment（指摘）／regen（その部分だけ AI に作り直させる。instruction に指示）
  part: name（ノードの name）／ title（スライドのタイトル＝スライドの name）／ notes（スライドの props.notes）
        ／ column-0・column-1・column-2（比較・3 列の列見出し＝props.columns）／ slide（スライド全体・指摘だけ）
        ／ col-0・col-1・col-2（3 列の列全体・指摘だけ）
        ／ それ以外（who・brief・warning・proposal …）は指摘だけ

書き換えの元の文（before）は HTML の表示からではなく、ここで埋め込む正本の文から取る（表示の飾りが混ざらないように）。
"""
import json

from deck_model import kind_of, props

KIND_JA = {"deck": "資料", "claim": "主張", "pillar": "柱", "evidence": "根拠", "point": "要素", "chapter": "章", "slide": "スライド", "text": "文", "figure": "図"}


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


def data_script(plan, deck_path, default_on):
    data = {
        "deck": deck_path or "deck.json",
        "project": plan["project"].get("id", ""),
        "title": plan["deck"].get("name", ""),
        "on": bool(default_on),
        "src": source_texts(plan),
        "kinds": {nid: KIND_JA.get(kind_of(n), "") for nid, n in plan["model"].nodes.items()},
    }
    js = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return f'<script type="application/json" id="tz-redpen">{js}</script>'


REDPEN_CSS = """
.tz-on [data-id]{cursor:pointer}
.tz-on,.tz-on *,.tz-ui,.tz-ui *{-webkit-tap-highlight-color:transparent}
.tz-sel{outline:2px dashed var(--accent)!important;outline-offset:2px}
.tz-ed{outline:2px solid var(--accent);outline-offset:1px;background:var(--warn-bg)}
.tz-cm{box-shadow:inset 0 -3px 0 var(--accent)}
.tz-inl{outline:2px solid var(--accent);outline-offset:1px;background:var(--paper);cursor:text}
section.slide.tz-cm,article.rv.tz-cm{box-shadow:0 0 0 2px var(--accent)}
.tz-ui{font-family:var(--font-body);color:var(--ink);line-height:1.5;font-size:15px}
.tz-ui button{font:inherit;font-size:14px;min-height:44px;min-width:44px;padding:8px 14px;border:1px solid var(--line);border-radius:6px;background:var(--paper);color:var(--ink);cursor:pointer}
.tz-ui button.pri{background:var(--ink);color:var(--paper);border-color:var(--ink)}
.tz-ui button.dan{color:var(--accent)}
.tz-bar{position:fixed;right:12px;bottom:12px;z-index:50;display:flex;gap:8px;align-items:center;background:var(--paper);border:1px solid var(--line);border-radius:10px;padding:6px;box-shadow:0 2px 12px rgba(0,0,0,.08)}
.tz-bar .cnt{font-family:var(--font-mono);font-size:12px;color:var(--muted);padding:0 4px}
.tz-off .tz-bar .on-only{display:none}
.tz-sheet{position:fixed;left:0;right:0;bottom:0;z-index:60;max-height:72vh;overflow:auto;background:var(--paper);border-top:2px solid var(--ink);padding:14px 16px calc(16px + env(safe-area-inset-bottom));box-shadow:0 -6px 24px rgba(0,0,0,.12)}
.tz-sheet[hidden]{display:none}
.tz-sheet .hd{font-size:13px;color:var(--muted);margin-bottom:6px}
.tz-sheet .hd b{color:var(--ink)}
.tz-sheet .q{font-size:14px;border-left:3px solid var(--line);padding:2px 10px;margin:6px 0 10px;white-space:pre-wrap;word-break:break-word;max-height:6.5em;overflow:auto}
.tz-sheet .row{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.tz-sheet textarea{width:100%;min-height:96px;font:16px/1.5 var(--font-body);color:var(--ink);background:var(--paper);border:1px solid var(--muted);border-radius:6px;padding:8px 10px;box-sizing:border-box}
.tz-sheet textarea[readonly]{font:12px/1.5 var(--font-mono);min-height:40vh;user-select:text;-webkit-user-select:text}
.tz-sheet .msg{font-size:13px;margin:4px 0 8px}
.tz-sheet .msg.ng{color:var(--accent)}
.tz-list{list-style:none;margin:6px 0 0;padding:0}
.tz-list li{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--line);font-size:14px}
.tz-list .no{flex:none;font-family:var(--font-mono);font-size:12px;color:var(--muted);min-width:1.8em;padding-top:2px}
.tz-list .bd{flex:1;min-width:0;word-break:break-word}
.tz-list .k{font-family:var(--font-mono);font-size:11px;border:1px solid var(--line);border-radius:3px;padding:0 5px;margin-right:6px;color:var(--muted)}
.tz-list .k.edit{color:var(--accent);border-color:var(--accent)}
.tz-list .sent{color:var(--muted);font-size:12px;margin-left:6px}
.tz-list del{color:var(--muted)}
.tz-list .stale{color:var(--accent);font-size:12px}
.tz-list button{flex:none}
body.tz-pad{padding-bottom:84px}
@media print{.tz-ui{display:none!important}.tz-sel,.tz-ed,.tz-cm{outline:0!important;box-shadow:none!important;background:none!important}}
"""

# 発表ビューでは HUD（高さ 40px）の上に出す
REDPEN_PRESENT_CSS = """
.tz-bar{bottom:48px}
"""

REDPEN_JS = r"""
(function(){
  var D;
  try { D = JSON.parse(document.getElementById('tz-redpen').textContent); } catch (e) { return; }
  var KEY = 'tazuna-redpen:' + (D.project || D.deck);
  var items = load(), on = !!D.on, cur = null;
  var has = function(k){ return Object.prototype.hasOwnProperty.call(D.src, k); };

  function load(){ try { var v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function save(){ try { localStorage.setItem(KEY, JSON.stringify(items)); } catch (e) { /* 残せない端末でもその場では使える */ } }
  function h(tag, attrs, kids){
    var el = document.createElement(tag);
    for (var k in (attrs || {})) { if (k === 'text') el.textContent = attrs[k]; else if (k === 'cls') el.className = attrs[k]; else el.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function(c){ if (c) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function btn(label, fn, cls, role){ var b = h('button', { type: 'button', cls: cls || '', text: label }); if (role) b.dataset.role = role; b.addEventListener('click', fn); return b; }
  function cssq(s){ return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }

  // ── 要素の読み取り ──
  function partOf(el){
    if (el.dataset.part) return el.dataset.part;
    if (el.matches('section.slide, article.rv')) return 'slide';
    return 'name';
  }
  function textHolder(el){
    if (el.matches('figure')) return el.querySelector('figcaption');
    var sp = [].filter.call(el.children, function(c){ return c.tagName === 'SPAN' && !c.matches('.mk-g, .role, .tag'); });
    if (sp.length) return sp[sp.length - 1];
    return el.children.length ? null : el;
  }
  function editable(el, id, part){
    return part !== 'slide' && has(id + '#' + part) && !!el.closest('section.slide, .notes, h1') && !!textHolder(el);
  }
  function slideOf(el){
    var s = el.closest('section.slide');
    if (!s) { var a = el.closest('article.rv'); s = a && a.querySelector('section.slide'); }
    return s;
  }
  function where(el){
    var s = slideOf(el);
    if (!s) return '';
    return s.dataset.appendix ? ('予備 ' + s.dataset.appendix) : (s.dataset.no + ' 枚目');
  }
  function what(el, id, part){
    if (part === 'slide') return 'スライド全体';
    if (part === 'title') return 'タイトル';
    if (part === 'notes') return 'ノート';
    if (/^column-/.test(part)) return '列見出し';
    if (/^col-/.test(part)) return (+part.slice(4) + 1) + ' 列目';
    if (el.matches('.slide li')) return '箇条書き';
    if (el.matches('figure')) return '図';
    if (el.matches('.s-sec')) return '章名';
    if (el.closest('.notes')) return 'ノートの文';
    return D.kinds[id] || '要素';
  }
  function shownText(el, id, part){
    if (has(id + '#' + part)) return D.src[id + '#' + part];
    if (part === 'slide') { var s = slideOf(el), t = s && s.querySelector('[data-part="title"]'); return t ? t.textContent : ''; }
    return (el.textContent || '').trim();
  }
  function targets(id, part){
    return [].filter.call(document.querySelectorAll('[data-id="' + cssq(id) + '"]'), function(el){ return partOf(el) === part; });
  }

  // ── 画面への反映（書き換えはその場の文を差し替え、指摘は印だけ） ──
  function paint(){
    [].forEach.call(document.querySelectorAll('.tz-ed, .tz-cm'), function(el){ el.classList.remove('tz-ed', 'tz-cm'); });
    [].forEach.call(document.querySelectorAll('[data-tz-orig]'), function(t){ t.textContent = t.getAttribute('data-tz-orig'); t.removeAttribute('data-tz-orig'); });
    items.forEach(function(it){
      targets(it.id, it.part).forEach(function(el){
        if (it.kind === 'edit' && editable(el, it.id, it.part)) {
          var t = textHolder(el);
          if (!t.hasAttribute('data-tz-orig')) t.setAttribute('data-tz-orig', t.textContent);
          t.textContent = it.after;
          el.classList.add('tz-ed');
        } else if (it.kind === 'comment' || it.kind === 'regen') el.classList.add('tz-cm');
      });
    });
    var n = items.length;
    cnt.textContent = '指摘 ' + n + ' 件';
    listB.textContent = '一覧（' + n + '）';
  }

  // 作り直した後: 正本がもう after になっている書き換えは反映済みとして外す。before が合わないものは印を付ける
  function reconcile(){
    var gone = 0;
    items = items.filter(function(it){
      if (it.kind !== 'edit' || !has(it.id + '#' + it.part)) return true;
      var now = D.src[it.id + '#' + it.part];
      if (now === it.after) { gone++; return false; }
      it.stale = now !== it.before;
      return true;
    });
    if (gone) save();
    return gone;
  }

  // ── 下の板 ──
  var sheet = h('div', { cls: 'tz-ui tz-sheet', role: 'dialog', 'aria-label': '赤ペン' });
  sheet.hidden = true;
  function closeSheet(){
    sheet.hidden = true; sheet.innerHTML = ''; sheet.removeAttribute('data-id'); sheet.removeAttribute('data-part');
    if (cur) cur.el.classList.remove('tz-sel');
    cur = null;
  }
  function openSheet(nodes, target){
    sheet.innerHTML = '';
    // 選んでいる要素の id を板にも持たせる（板の上に付いたコメントからでも要素が分かる）
    if (target) { sheet.dataset.id = target.id; sheet.dataset.part = target.part; }
    else { sheet.removeAttribute('data-id'); sheet.removeAttribute('data-part'); }
    nodes.forEach(function(n){ sheet.appendChild(n); });
    sheet.hidden = false;
  }
  function head(t){
    return h('div', { cls: 'hd' }, [h('b', { text: (t.where ? t.where + ' ・ ' : '') + t.what }), ' ', h('span', { text: t.id + (t.part !== 'name' ? ' / ' + t.part : '') })]);
  }
  function existing(t, kind){ return items.filter(function(it){ return it.id === t.id && it.part === t.part && it.kind === kind; })[0]; }

  function select(el){
    if (cur) cur.el.classList.remove('tz-sel');
    var id = el.dataset.id, part = partOf(el);
    cur = { el: el, id: id, part: part, where: where(el), what: what(el, id, part), editable: editable(el, id, part) };
    el.classList.add('tz-sel');
    menu();
  }
  function menu(){
    var t = cur, ed = existing(t, 'edit');
    var row = h('div', { cls: 'row' }, [
      btn('指摘を書く', function(){ commentForm(t); }, 'pri', 'rp-comment'),
      btn('AI に作り直させる', function(){ regenForm(t); }, '', 'rp-regen'),
      t.editable ? btn(ed ? '書き換えを直す' : '書き換える', function(){ editForm(t); }, '', 'rp-edit') : null,
      (t.part !== 'slide' && slideOf(t.el)) ? btn('スライド全体に指摘', function(){
        var s = slideOf(t.el); cur.el.classList.remove('tz-sel'); select(s); commentForm(cur);
      }, '', 'rp-slide') : null,
      // 板が右下の帯（🤖）を隠すので、付けた指摘があれば板からも渡せるようにする
      items.length ? btn('🤖 AI に渡す（' + items.length + '）', handoff, '', 'rp-ai-menu') : null,
      btn('閉じる', closeSheet, '', 'rp-close'),
    ]);
    openSheet([head(t), h('div', { cls: 'q', text: ed ? ed.after : shownText(t.el, t.id, t.part) }), row].concat(t.editable ? [h('div', { cls: 'hd', text: '文はダブルクリックでも、その場で直せます' })] : []), t);
  }
  function commentForm(t){
    var ta = h('textarea', { placeholder: 'どこが・なぜ気になるか（AI は案を出すだけで、決めるのは人です）' });
    ta.dataset.role = 'rp-text';
    var prev = existing(t, 'comment'); if (prev) ta.value = prev.comment;
    openSheet([head(t), h('div', { cls: 'q', text: shownText(t.el, t.id, t.part) }), ta, h('div', { cls: 'row' }, [
      btn('指摘を残す', function(){
        var v = ta.value.trim(); if (!v) { ta.focus(); return; }
        if (prev) prev.comment = v;
        else items.push({ id: t.id, part: t.part, kind: 'comment', before: shownText(t.el, t.id, t.part), comment: v, where: t.where, what: t.what });
        save(); paint(); closeSheet();
      }, 'pri', 'rp-save'),
      btn('戻る', menu, '', 'rp-back'),
    ])], t);
    ta.focus();
  }
  // 「この部分だけ AI に作り直させる」: 指示を付けて送る。AI はその id の文だけを指示どおりに直す
  function regenForm(t){
    var ta = h('textarea', { placeholder: 'どう作り直すか（例: もっと短く・数字を足して・やさしい言葉で）' });
    ta.dataset.role = 'rp-text';
    var prev = existing(t, 'regen'); if (prev) ta.value = prev.instruction;
    openSheet([head(t), h('div', { cls: 'q', text: shownText(t.el, t.id, t.part) }), ta, h('div', { cls: 'row' }, [
      btn('作り直しを頼む', function(){
        var v = ta.value.trim(); if (!v) { ta.focus(); return; }
        if (prev) { prev.instruction = v; prev.sent = 0; }
        else items.push({ id: t.id, part: t.part, kind: 'regen', before: shownText(t.el, t.id, t.part), instruction: v, where: t.where, what: t.what });
        save(); paint(); closeSheet();
      }, 'pri', 'rp-save'),
      btn('戻る', menu, '', 'rp-back'),
    ])], t);
    ta.focus();
  }
  function editForm(t){
    var before = D.src[t.id + '#' + t.part], prev = existing(t, 'edit');
    var ta = h('textarea'); ta.dataset.role = 'rp-text';
    ta.value = prev ? prev.after : before;
    openSheet([head(t), h('div', { cls: 'q' }, [h('span', { text: '元の文: ' }), h('span', { text: before })]), ta, h('div', { cls: 'row' }, [
      btn('書き換えを残す', function(){
        var v = ta.value.replace(/\s+$/, '');
        if (prev) { if (v === before) items.splice(items.indexOf(prev), 1); else prev.after = v; }
        else if (v !== before) items.push({ id: t.id, part: t.part, kind: 'edit', before: before, after: v, where: t.where, what: t.what });
        save(); paint(); closeSheet();
      }, 'pri', 'rp-save'),
      btn('戻る', menu, '', 'rp-back'),
    ])], t);
    ta.focus();
  }

  function listSheet(){
    if (cur) { cur.el.classList.remove('tz-sel'); cur = null; }
    var ul = h('ul', { cls: 'tz-list' });
    if (!items.length) ul.appendChild(h('li', {}, [h('span', { cls: 'bd', text: 'まだ指摘はありません。スライドの要素をタップして付けます' })]));
    items.forEach(function(it, i){
      var bd = h('span', { cls: 'bd' }, [
        h('span', { cls: 'k ' + it.kind, text: it.kind === 'edit' ? '書き換え' : it.kind === 'regen' ? '作り直し' : '指摘' }),
        h('b', { text: (it.where ? it.where + ' ・ ' : '') + (it.what || it.part) }), ' ',
        h('span', { cls: 'id', text: it.id }), h('br'),
      ]);
      if (it.kind === 'edit') { bd.appendChild(h('del', { text: it.before })); bd.appendChild(document.createTextNode(' → ')); bd.appendChild(h('span', { text: it.after })); }
      else bd.appendChild(h('span', { text: it.kind === 'regen' ? it.instruction : it.comment }));
      if (it.sent) bd.appendChild(h('span', { cls: 'sent', text: '送信済み（作り直すと消えます）' }));
      if (it.stale) bd.appendChild(h('div', { cls: 'stale', text: '正本の文が変わっています（作り直した後なら、取り消して付け直してください）' }));
      var li = h('li', {}, [h('span', { cls: 'no', text: String(i + 1) }), bd, btn('取り消し', function(){ items.splice(i, 1); save(); paint(); listSheet(); }, 'dan', 'rp-undo')]);
      li.dataset.id = it.id; li.dataset.part = it.part;
      ul.appendChild(li);
    });
    openSheet([h('div', { cls: 'hd' }, [h('b', { text: '指摘リスト ' + items.length + ' 件' }), '（この端末に残ります）']), ul, h('div', { cls: 'row' }, [
      btn(window.lifeReply && window.lifeReply.send ? '🤖 AI に送る' : '🤖 AI に渡す', handoff, 'pri', 'rp-ai'),
      items.length ? btn('全部消す', function(){ items = []; save(); paint(); listSheet(); }, 'dan', 'rp-clear') : null,
      btn('閉じる', closeSheet, '', 'rp-close'),
    ])], null);
  }

  // ── 🤖 依頼文 ──
  function payload(list){
    return { deck: D.deck, items: (list || items).map(function(it){
      var o = { id: it.id, part: it.part, kind: it.kind, before: it.before };
      if (it.kind === 'edit') o.after = it.after; else if (it.kind === 'regen') o.instruction = it.instruction; else o.comment = it.comment;
      if (it.where) o.where = it.where;
      return o;
    }) };
  }
  function requestText(list){
    var p = payload(list), ne = p.items.filter(function(x){ return x.kind === 'edit'; }).length, nr = p.items.filter(function(x){ return x.kind === 'regen'; }).length, nc = p.items.length - ne - nr;
    return [
      '# 資料への指摘（' + D.title + '）',
      '',
      '正本: `' + D.deck + '`',
      'スライドを見ながら人が付けた指摘リストです（書き換え ' + ne + ' 件・作り直し ' + nr + ' 件・指摘 ' + nc + ' 件）。',
      '',
      '## やること',
      '1. 書き換え（kind: "edit"）は**一字も変えずに**そのまま正本へ入れる: 下の JSON を `build.py <正本> --apply -` に渡す（before が今の正本と違えば止まるので、そのときは人に聞く）',
      '2. 指摘（kind: "comment"）は正本に黙って入れない。直す案は提案（props.proposal）として足すか返答で出し、決めるのは人',
      '3. 作り直し（kind: "regen"）は、その id の要素だけを instruction どおりに直す（ほかの文と、人が直した文〔props.human〕は触らない）。直しは `--apply` と同じ要領で deck.json に入れる',
      '4. ほかの文は直さない。`build.py <正本> --sync-views --pptx` まで 1 回で作り直して、変えた id を短く返す（PPTX は配信が viewer に置く）',
      '',
      '```json',
      '{"deck": ' + JSON.stringify(p.deck) + ', "items": [',
      p.items.map(function(x){ return ' ' + JSON.stringify(x); }).join(',\n'),
      ']}',
      '```',
    ].join('\n');
  }
  function copyHandoff(note){
    if (!items.length) { listSheet(); return; }
    var text = requestText();
    var show = function(ok){
      var ta = h('textarea', { readonly: 'readonly' }); ta.value = text; ta.dataset.role = 'rp-out';
      openSheet([
        h('div', { cls: 'hd' }, [h('b', { text: '🤖 AI への依頼文' })]),
        h('p', { cls: 'msg' + (ok ? '' : ' ng'), text: (note || '') + (ok ? 'コピーしました。AI のチャットに貼ってください。' : 'コピーできませんでした。下の文を全部選んでコピーし、AI のチャットに貼ってください。') }),
        ta,
        h('div', { cls: 'row' }, [
          btn('全部選ぶ', function(){ ta.focus(); ta.select(); try { ta.setSelectionRange(0, ta.value.length); } catch (e) {} }, '', 'rp-selectall'),
          btn('一覧へ', listSheet, '', 'rp-list'),
          btn('閉じる', closeSheet, '', 'rp-close'),
        ]),
      ], null);
      sheet.dataset.copied = ok ? 'yes' : 'no';
      if (!ok) { ta.focus(); ta.select(); }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function(){ show(true); }, function(){ show(false); });
        return;
      }
    } catch (e) { /* 下へ */ }
    show(false);
  }

  // 受け口（window.lifeReply）があれば送る。送れたら、作り直しと指摘は渡し済みなので一覧から外し、書き換えは「送信済み」にして残す
  // （作り直した後に reconcile が外す）。受け口が無い所・送れなかったときはコピー
  function notice(msg, ok){
    openSheet([h('div', { cls: 'hd' }, [h('b', { text: '🤖 AI に送る' })]), h('p', { cls: 'msg' + (ok ? '' : ' ng'), text: msg }), h('div', { cls: 'row' }, [btn('一覧へ', listSheet, '', 'rp-list'), btn('閉じる', closeSheet, '', 'rp-close')])], null);
    sheet.dataset.sent = ok ? 'yes' : 'no';
  }
  function handoff(){
    if (!items.length) { listSheet(); return; }
    var todo = items.filter(function(it){ return !it.sent; });
    if (!(window.lifeReply && window.lifeReply.send)) { copyHandoff(); return; }
    if (!todo.length) { notice('送信済みです。作り直しが終わると、一覧から消えます。', true); return; }
    var text = requestText(todo);
    window.lifeReply.send(text, { kind: 'deck-edit', filename: 'deck-edit_' + (D.project || 'deck') + '.md', done: '送りました' }).then(function(){
      var now = Date.now();
      todo.forEach(function(it){ it.sent = now; });
      items = items.filter(function(it){ return it.kind === 'edit'; });
      save(); paint();
      notice('送りました。数分で担当の AI に届き、正本に入れて作り直します（PPTX も一緒に）。', true);
    }, function(e){ copyHandoff('送れませんでした（' + String((e && e.message) || '通信') + '）。'); });
  }

  // ── その場で直す（赤ペン 入 のとき、文をダブルクリック。notes は長いので板で）──
  var inl = null;
  function inline(el, id, part){
    closeSheet();
    if (inl) inl.done(true);
    var holder = textHolder(el), key = id + '#' + part, before = D.src[key], prev = existing({ id: id, part: part }, 'edit'), shown = holder.textContent;
    holder.textContent = prev ? prev.after : before;
    holder.classList.add('tz-inl'); holder.contentEditable = 'plaintext-only'; if (holder.contentEditable !== 'plaintext-only') holder.contentEditable = 'true';
    holder.focus();
    try { var r = document.createRange(); r.selectNodeContents(holder); var sl = getSelection(); sl.removeAllRanges(); sl.addRange(r); } catch (x) { /* 選べなくても直せる */ }
    function done(keep){
      holder.removeEventListener('blur', onBlur); holder.removeEventListener('keydown', onKey);
      var v = holder.textContent.replace(/\s+/g, ' ').trim();
      holder.contentEditable = 'false'; holder.classList.remove('tz-inl'); holder.textContent = shown; inl = null;
      if (keep && v) {
        if (prev) { if (v === before) items.splice(items.indexOf(prev), 1); else if (v !== prev.after) { prev.after = v; prev.sent = 0; } }
        else if (v !== before) items.push({ id: id, part: part, kind: 'edit', before: before, after: v, where: where(el), what: what(el, id, part) });
        save();
      }
      paint();
    }
    function onBlur(){ done(true); }
    function onKey(e){ if (e.key === 'Enter') { e.preventDefault(); holder.blur(); } else if (e.key === 'Escape') { e.preventDefault(); done(false); } }
    holder.addEventListener('blur', onBlur); holder.addEventListener('keydown', onKey);
    inl = { done: done };
  }
  document.addEventListener('dblclick', function(e){
    if (!on) return;
    var t = e.target;
    if (t.closest('.tz-ui') || t.closest('a, button, input, textarea, nav, .hud')) return;
    var el = t.closest('[data-id]');
    if (!el) return;
    var id = el.dataset.id, part = partOf(el);
    if (part === 'notes' || !editable(el, id, part)) return;
    e.preventDefault(); e.stopPropagation();
    inline(el, id, part);
  }, true);

  // ── 下の帯 ──
  var cnt = h('span', { cls: 'cnt on-only' });
  var toggle = btn('', function(){ setOn(!on); }, '', 'rp-toggle');
  var listB = btn('一覧', listSheet, 'on-only', 'rp-open-list');
  var bar = h('div', { cls: 'tz-ui tz-bar' }, [toggle, cnt, listB, btn('🤖', handoff, 'pri on-only', 'rp-ai-bar')]);
  function setOn(v){
    on = v;
    document.body.classList.toggle('tz-on', on); document.body.classList.toggle('tz-off', !on);
    toggle.textContent = on ? '✎ 赤ペン 入' : '✎ 赤ペン';
    toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (!on) closeSheet();
  }
  document.body.appendChild(bar); document.body.appendChild(sheet);
  document.body.classList.add('tz-pad');

  document.addEventListener('click', function(e){
    if (!on) return;
    var t = e.target;
    if (t.closest('.tz-ui') || t.closest('.tz-inl') || t.closest('a, button, input, textarea, nav, .hud')) return;
    var el = t.closest('[data-id]');
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    select(el);
  }, true);
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

  var gone = reconcile();
  setOn(on); paint();
  window.tzRedpen = { get on(){ return on; }, items: function(){ return items.slice(); }, text: requestText, reconciled: gone };
})();
"""
