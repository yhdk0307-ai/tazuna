// ページの直接編集 — 資料の発表・確認ビュー、説明ページ、技術レポートで共通の部品（素の JS・外部通信なし）。
//
//   クリック = 選ぶ ／ ドラッグ = 動かす（角のつまみで大きさ・他の箱の端と中心にそろう線）
//   ダブルクリック（スマホは長押し）= その場で文字を直す
//   💬 付箋 → 箱を押す = その箱への付箋 ／ 箱の外を押す = スライド（ページ）全体への付箋。付箋は「AI へ」か「メモ」（自分用）
//   右上の「直し N」= 一覧。「AI に送る」でまだ送っていない分をまとめて 1 回で送る（受け口が無い所では依頼文をコピー）
//   印は 未送信 → 送信済み（時刻）→ 反映済み（作り直したページで正本がその値になった）
//
// 設定はページの <script type="application/json" id="tz-edit">（書き出す側が埋め込む）:
//   { page: 正本のパス, project, title, rev: 中身の指紋（作り直して正本が変われば変わる）,
//     src: {"<id>#<part>": 今の正本の文}, kinds: {"<id>": "主張" …},
//     places: {"<スライドの id>": {"<id>" か "<id>#<part>": {x,y,w,h}（%）}},
//     frame: 位置の基準の要素（例 "section.slide"。無ければ動かせない）, present: 発表ビューか,
//     kind: 送る記録の種類（例 "page-edit"）, apply: AI への手順（文の配列）,
//     auto: 手書きの HTML（技術レポートなど）で直せる要素の選び方（例 "main p, main li"）。あれば読み込み時に順に id（a1, a2…）と今の文を付ける。動かす機能は無い }
// 直しの形（AI に渡る JSON。メモは送らない）:
//   {kind:"edit", id, part, before, after} ／ {kind:"place", id, part, slide, place:{x,y,w,h}} ／ {kind:"ask", id|slide, part, text}
(function(){
  'use strict';
  var C;
  try { C = JSON.parse(document.getElementById('tz-edit').textContent); } catch (e) { return; }
  var KEY = 'tazuna-edit:' + (C.project || C.page || location.pathname);
  if (C.auto) autoIds();
  var FRAME = C.frame || '';
  var items = load(), sel = null, inl = null, stickyMode = false, show = false;
  var has = function(k){ return Object.prototype.hasOwnProperty.call(C.src || {}, k); };

  // 手書きの HTML: 選び方に合う要素のうち、中に同じ選び方の要素を持たないものへ順に id を付け、今の文を正本の文とする
  function autoIds(){
    C.src = C.src || {}; var n = 0, all = [];
    [].forEach.call(document.querySelectorAll(C.auto), function(el){
      if (el.closest('.tz-ui, nav, script, style') || el.hasAttribute('data-id') || el.querySelector(C.auto)) return;
      var t = (el.textContent || '').replace(/\s+/g, ' ').trim(); if (!t) return;
      var id = 'a' + (++n); el.setAttribute('data-id', id); el.setAttribute('data-auto', '1'); C.src[id + '#name'] = t; all.push(t);
    });
    if (!C.rev) { var x = 0, s = all.join('\n'); for (var i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0; C.rev = 'h' + (x >>> 0).toString(36); }
  }

  // ── 小道具 ──
  function load(){ try { var v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function save(){ try { localStorage.setItem(KEY, JSON.stringify(items)); } catch (e) { /* 残せない端末でもその場では使える */ } }
  function h(tag, attrs, kids){
    var el = document.createElement(tag);
    for (var k in (attrs || {})) { if (k === 'text') el.textContent = attrs[k]; else if (k === 'cls') el.className = attrs[k]; else el.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function(c){ if (c != null) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function btn(label, fn, cls, role){ var b = h('button', { type: 'button', cls: cls || '', text: label }); if (role) b.dataset.role = role; b.addEventListener('click', function(e){ e.stopPropagation(); fn(e); }); return b; }
  function cssq(s){ return (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }
  function r1(v){ return Math.round(v * 10) / 10; }
  function hhmm(ms){ var d = new Date(ms); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function isUi(t){ return !!(t.closest && t.closest('.tz-ui, .tz-pin, .tz-overlay, .tz-edge, a, button, input, textarea, select, nav, .hud')); }

  // ── 要素の読み取り ──
  function partOf(el){ return el.dataset.part || 'name'; }
  function keyOf(id, part){ return part === 'name' ? id : id + '#' + part; }
  function frameOf(el){ return FRAME && el.closest ? el.closest(FRAME) : null; }
  function frameId(f){ return f ? (f.dataset.id || '') : ''; }
  function targetOf(t){
    var el = t.closest && t.closest('[data-id]');
    if (!el) return null;
    if (FRAME && el.matches(FRAME)) return null;           // スライドそのものは選ばない（付箋で全体を指す）
    if (el.closest('.tz-ui')) return null;
    return el;
  }
  function textHolder(el){
    if (el.hasAttribute('data-auto')) return el;
    if (el.matches('figure')) return el.querySelector('figcaption');
    var sp = [].filter.call(el.children, function(c){ return c.tagName === 'SPAN' && !c.matches('.mk-g, .role, .tag'); });
    if (sp.length) return sp[sp.length - 1];
    return el.children.length ? null : el;
  }
  function editable(el){ var k = el.dataset.id + '#' + partOf(el); return has(k) && !!textHolder(el); }
  // 動かせるのは、位置の基準（スライド）までの間に位置を持つ親が無い箱だけ（列や図の中の箱は動かさない）
  function movable(el){
    var f = frameOf(el);
    if (!f) return false;
    for (var p = el.parentElement; p && p !== f; p = p.parentElement) {
      var pos = getComputedStyle(p).position;
      if (pos !== 'static' && !(p.matches('.in') && p.parentElement === f)) return false;
    }
    return true;
  }
  function where(el){
    if (el.hasAttribute('data-auto')) { var hs = document.querySelectorAll('h1, h2, h3'), w = ''; for (var i = 0; i < hs.length; i++) { if (hs[i] === el || (hs[i].compareDocumentPosition(el) & 4)) w = hs[i].textContent.replace(/\s+/g, ' ').trim().slice(0, 30); } return w; }
    var f = frameOf(el) || (el.closest && el.closest('article.rv') && el.closest('article.rv').querySelector('section.slide'));
    if (!f) return '';
    return f.dataset.appendix ? ('予備 ' + f.dataset.appendix) : (f.dataset.no ? f.dataset.no + ' 枚目' : '');
  }
  function what(el){
    var part = partOf(el);
    if (part === 'title') return 'タイトル';
    if (part === 'notes') return 'ノート';
    if (el.matches('li')) return '箇条書き';
    if (el.matches('figure')) return '図';
    if (el.hasAttribute('data-auto')) return el.matches('h1, h2, h3, h4') ? '見出し' : el.matches('figcaption') ? '図の説明' : el.matches('td, th') ? '表' : '文';
    return (C.kinds || {})[el.dataset.id] || '要素';
  }
  function shownText(el){
    var k = el.dataset.id + '#' + partOf(el);
    return has(k) ? C.src[k] : (el.textContent || '').trim().slice(0, 80);
  }
  function find(id, part, fid){
    var list = document.querySelectorAll('[data-id="' + cssq(id) + '"]');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (FRAME && el.matches(FRAME)) continue;
      if (partOf(el) !== part) continue;
      if (fid && frameId(frameOf(el)) !== fid) continue;
      return el;
    }
    return null;
  }
  function findAll(id, part){
    return [].filter.call(document.querySelectorAll('[data-id="' + cssq(id) + '"]'), function(el){ return !(FRAME && el.matches(FRAME)) && partOf(el) === part; });
  }
  function frameById(fid){ return FRAME ? document.querySelector(FRAME + '[data-id="' + cssq(fid) + '"]') : null; }
  function basePlace(fid, key){ var p = (C.places || {})[fid]; return p && p[key] ? p[key] : null; }

  // ── 直しの出し入れ ──
  function itemOf(t, id, part, fid){ return items.filter(function(it){ return it.t === t && it.id === id && it.part === part && (t !== 'place' || it.slide === fid); })[0]; }
  function put(it){ it.made = Date.now(); delete it.sent; items.push(it); save(); paint(); }
  function drop(it){ var i = items.indexOf(it); if (i >= 0) items.splice(i, 1); save(); paint(); }

  // 状態: unsent / sent / done（正本がもう新しい値）/ memo（自分用）
  function state(it){
    if (it.t === 'ask' && !it.ai) return 'memo';
    if (it.t === 'edit' && has(it.id + '#' + it.part) && C.src[it.id + '#' + it.part] === it.after) return 'done';
    if (it.t === 'place') { var b = basePlace(it.slide, keyOf(it.id, it.part)); if (b && ['x', 'y', 'w', 'h'].every(function(k){ return Math.abs(b[k] - it.place[k]) < 0.15; })) return 'done'; }
    if (it.t === 'ask' && it.sent && it.rev && C.rev && it.rev !== C.rev) return 'done';
    return it.sent ? 'sent' : 'unsent';
  }

  // ── 画面に直しを重ねる ──
  // 動かした箱の元の場所には、見えない写し（中身ごと・id なし）を残す。ほかの箱がずれない（PowerPoint と同じ）
  function spacer(el){
    var c = el.cloneNode(true);
    [c].concat([].slice.call(c.querySelectorAll('[data-id], [id]'))).forEach(function(x){ x.removeAttribute('data-id'); x.removeAttribute('id'); });
    c.classList.remove('tz-placed', 'tz-movable', 'tz-changed'); c.classList.add('tz-spacer'); c.removeAttribute('style'); c.setAttribute('aria-hidden', 'true');
    c.setAttribute('data-tz-new', '1');
    el.parentNode.insertBefore(c, el);
  }
  function restore(el){
    if (el.getAttribute('data-tz-cls') === '0') { var sp = el.previousElementSibling; if (sp && sp.getAttribute('data-tz-new')) sp.remove(); }
    if (el.hasAttribute('data-tz-style')) { var s = el.getAttribute('data-tz-style'); if (s) el.setAttribute('style', s); else el.removeAttribute('style'); el.removeAttribute('data-tz-style'); }
    if (el.hasAttribute('data-tz-cls')) { if (el.getAttribute('data-tz-cls') !== '1') el.classList.remove('tz-placed'); el.removeAttribute('data-tz-cls'); }
  }
  function setPlace(el, p){
    if (!el.hasAttribute('data-tz-style')) el.setAttribute('data-tz-style', el.getAttribute('style') || '');
    if (!el.hasAttribute('data-tz-cls')) { el.setAttribute('data-tz-cls', el.classList.contains('tz-placed') ? '1' : '0'); if (!el.classList.contains('tz-placed')) spacer(el); }
    el.classList.add('tz-placed');
    el.style.left = p.x + '%'; el.style.top = p.y + '%'; el.style.width = p.w + '%'; el.style.height = p.h + '%';
  }
  function paint(){
    [].forEach.call(document.querySelectorAll('.tz-changed'), function(el){ el.classList.remove('tz-changed'); });
    [].forEach.call(document.querySelectorAll('[data-tz-orig]'), function(t){ t.innerHTML = t.getAttribute('data-tz-orig'); t.removeAttribute('data-tz-orig'); });
    [].forEach.call(document.querySelectorAll('[data-tz-style], [data-tz-cls]'), restore);
    [].forEach.call(document.querySelectorAll('.tz-pin'), function(p){ p.remove(); });
    items.forEach(function(it){
      var st = state(it);
      if (it.t === 'edit' && st !== 'done') findAll(it.id, it.part).forEach(function(el){
        var t = textHolder(el); if (!t) return;
        if (!t.hasAttribute('data-tz-orig')) t.setAttribute('data-tz-orig', t.innerHTML);
        t.textContent = it.after; el.classList.add('tz-changed');
      });
      if (it.t === 'place' && st !== 'done') { var el = find(it.id, it.part, it.slide); if (el) setPlace(el, it.place); }
      if (it.t === 'ask' && st !== 'done') pin(it);
    });
    var unsent = items.filter(function(it){ return state(it) === 'unsent'; }).length;
    var open = items.filter(function(it){ return state(it) !== 'done'; }).length;
    cntB.innerHTML = '';
    cntB.appendChild(document.createTextNode('直し '));
    cntB.appendChild(h('b', { text: String(open) }));
    cntB.appendChild(document.createTextNode(unsent ? ' · 未送信 ' + unsent : (open ? ' · 送信済み' : '')));
    cntB.classList.toggle('unsent', unsent > 0);
    if (sel) drawSel();
    if (!panel.hidden) listPanel();
  }

  // 付箋の印: 箱への付箋は箱の右上、全体への付箋は置いた所（スライドに対する %）
  function pin(it){
    var host = it.slide ? frameById(it.slide) : null, x = it.at ? it.at.x : 96, y = it.at ? it.at.y : 4;
    if (it.id) { var el = find(it.id, it.part, it.slide) || find(it.id, it.part); if (el) { var f = frameOf(el); host = f || el; if (f) { var fr = f.getBoundingClientRect(), r = el.getBoundingClientRect(); if (fr.width) { x = (r.right - fr.left) / fr.width * 100; y = (r.top - fr.top) / fr.height * 100; } } else { x = 100; y = 0; } } }
    if (!host) host = document.querySelector('main') || document.body;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    var n = items.filter(function(x){ return x.t === 'ask'; }).indexOf(it) + 1;
    var p = h('div', { cls: 'tz-pin' + (it.ai ? '' : ' memo') + (state(it) === 'sent' ? ' sent' : ''), text: String(n), title: (it.ai ? 'AI へ: ' : 'メモ: ') + it.text });
    p.style.left = Math.max(2, Math.min(98, x)) + '%'; p.style.top = Math.max(3, Math.min(97, y)) + '%';
    p.addEventListener('click', function(e){ e.stopPropagation(); e.preventDefault(); noteBox(it, p.getBoundingClientRect()); });
    host.appendChild(p);
  }

  // ── 選ぶ・動かす ──
  var overlay = h('div', { cls: 'tz-overlay' });
  function select(el){
    if (sel && sel.el === el) return;
    sel = { el: el, mov: movable(el) };
    drawSel();
  }
  function unselect(){ sel = null; overlay.innerHTML = ''; }
  function drawSel(){
    overlay.innerHTML = '';
    if (!sel || !document.contains(sel.el) || show) { if (sel && !document.contains(sel.el)) sel = null; return; }
    var r = sel.el.getBoundingClientRect();
    if (!r.width && !r.height) return;
    var b = h('div', { cls: 'tz-selbox' }); b.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
    overlay.appendChild(b);
    if (sel.mov) [['nw', r.left, r.top], ['ne', r.right, r.top], ['sw', r.left, r.bottom], ['se', r.right, r.bottom]].forEach(function(c){
      var k = h('div', { cls: 'tz-handle tz-ui' }); k.dataset.h = c[0]; k.style.left = c[1] + 'px'; k.style.top = c[2] + 'px';
      k.addEventListener('pointerdown', function(e){ startDrag(e, c[0]); });
      overlay.appendChild(k);
    });
  }
  window.addEventListener('resize', function(){ if (sel) drawSel(); });
  window.addEventListener('scroll', function(){ if (sel) drawSel(); }, true);

  // そろう線の候補: 同じスライドの動かせる箱の端と中心、スライドの端と中心（画面の px）
  function snapLines(f, me){
    var fr = f.getBoundingClientRect(), xs = [fr.left, fr.left + fr.width / 2, fr.right], ys = [fr.top, fr.top + fr.height / 2, fr.bottom];
    [].forEach.call(f.querySelectorAll('[data-id]'), function(o){
      if (o === me || o.contains(me) || me.contains(o) || !o.offsetParent) return;
      var r = o.getBoundingClientRect(); if (!r.width || !r.height) return;
      xs.push(r.left, r.left + r.width / 2, r.right); ys.push(r.top, r.top + r.height / 2, r.bottom);
    });
    return { xs: xs, ys: ys };
  }
  function nearest(cands, vals, tol){
    var best = null;
    vals.forEach(function(v, i){ cands.forEach(function(c){ var d = c - v; if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d: d, at: c, i: i }; }); });
    return best;
  }
  var drag = null;
  function startDrag(e, handle){
    if (!sel || !sel.mov || show) return;
    var el = sel.el, f = frameOf(el); if (!f) return;
    e.preventDefault(); e.stopPropagation();
    var fr = f.getBoundingClientRect(), r = el.getBoundingClientRect();
    drag = { el: el, f: f, fr: fr, handle: handle || null, sx: e.clientX, sy: e.clientY, r0: { l: r.left, t: r.top, w: r.width, h: r.height }, moved: false, lines: snapLines(f, el), pid: e.pointerId };
    try { (e.target.setPointerCapture && e.target.setPointerCapture(e.pointerId)); } catch (x) { /* 取れなくても動く */ }
  }
  function onMove(e){
    if (!drag) return;
    var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    if (!drag.moved) { drag.moved = true; drag.el.classList.add('tz-dragging'); cancelPress(); }
    var r = drag.r0, l = r.l, t = r.t, w = r.w, hh = r.h, tol = 6, guides = [];
    if (!drag.handle) {
      l += dx; t += dy;
      if (!e.altKey) {
        var sx = nearest(drag.lines.xs, [l, l + w / 2, l + w], tol), sy = nearest(drag.lines.ys, [t, t + hh / 2, t + hh], tol);
        if (sx) { l += sx.d; guides.push(['v', sx.at]); }
        if (sy) { t += sy.d; guides.push(['h', sy.at]); }
      }
    } else {
      var hd = drag.handle;
      if (hd.indexOf('e') >= 0) w += dx; if (hd.indexOf('w') >= 0) { l += dx; w -= dx; }
      if (hd.indexOf('s') >= 0) hh += dy; if (hd.indexOf('n') >= 0) { t += dy; hh -= dy; }
      if (!e.altKey) {
        var ex = hd.indexOf('e') >= 0 ? l + w : l, ey = hd.indexOf('s') >= 0 ? t + hh : t;
        var gx = nearest(drag.lines.xs, [ex], tol), gy = nearest(drag.lines.ys, [ey], tol);
        if (gx) { if (hd.indexOf('e') >= 0) w += gx.d; else { l += gx.d; w -= gx.d; } guides.push(['v', gx.at]); }
        if (gy) { if (hd.indexOf('s') >= 0) hh += gy.d; else { t += gy.d; hh -= gy.d; } guides.push(['h', gy.at]); }
      }
      w = Math.max(w, 16); hh = Math.max(hh, 12);
    }
    var fr = drag.fr;
    drag.place = { x: r1((l - fr.left) / fr.width * 100), y: r1((t - fr.top) / fr.height * 100), w: r1(w / fr.width * 100), h: r1(hh / fr.height * 100) };
    setPlace(drag.el, drag.place);
    drawSel();
    guides.forEach(function(g){
      var d = h('div', { cls: 'tz-guide ' + g[0] });
      if (g[0] === 'v') d.style.cssText = 'left:' + g[1] + 'px;top:' + fr.top + 'px;height:' + fr.height + 'px';
      else d.style.cssText = 'top:' + g[1] + 'px;left:' + fr.left + 'px;width:' + fr.width + 'px';
      overlay.appendChild(d);
    });
  }
  function onUp(){
    if (!drag) return;
    var d = drag; drag = null;
    d.el.classList.remove('tz-dragging');
    if (!d.moved || !d.place) { drawSel(); return; }
    var id = d.el.dataset.id, part = partOf(d.el), fid = frameId(d.f), prev = itemOf('place', id, part, fid);
    if (prev) { prev.place = d.place; prev.made = Date.now(); delete prev.sent; save(); paint(); }
    else put({ t: 'place', id: id, part: part, slide: fid, place: d.place, where: where(d.el), what: what(d.el) });
    justDragged = Date.now();
  }
  var justDragged = 0;
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onUp);

  // ── その場で文字を直す ──
  function inline(el){
    if (inl) inl.done(true);
    unselect();
    var id = el.dataset.id, part = partOf(el), holder = textHolder(el), key = id + '#' + part, before = C.src[key];
    var prev = itemOf('edit', id, part), multi = part === 'notes', shown = holder.innerHTML;
    holder.textContent = prev && state(prev) !== 'done' ? prev.after : before;
    holder.classList.add('tz-inl');
    holder.contentEditable = 'plaintext-only'; if (holder.contentEditable !== 'plaintext-only') holder.contentEditable = 'true';
    holder.focus();
    try { var rg = document.createRange(); rg.selectNodeContents(holder); var sl = getSelection(); sl.removeAllRanges(); sl.addRange(rg); } catch (x) { /* 選べなくても直せる */ }
    function done(keep){
      holder.removeEventListener('blur', onBlur); holder.removeEventListener('keydown', onKey);
      var v = multi ? holder.innerText.replace(/\s+$/, '') : holder.textContent.replace(/\s+/g, ' ').trim();
      holder.contentEditable = 'false'; holder.classList.remove('tz-inl'); holder.innerHTML = shown; inl = null;
      if (keep && v) {
        if (prev) { if (v === before) drop(prev); else if (v !== prev.after) { prev.after = v; prev.made = Date.now(); delete prev.sent; save(); } }
        else if (v !== before) { put({ t: 'edit', id: id, part: part, before: before, after: v, slide: frameId(frameOf(el)), where: where(el), what: what(el) }); return; }
      }
      paint();
    }
    function onBlur(){ done(true); }
    function onKey(e){
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      else if (e.key === 'Enter' && (!multi || e.ctrlKey || e.metaKey)) { e.preventDefault(); holder.blur(); }
    }
    holder.addEventListener('blur', onBlur); holder.addEventListener('keydown', onKey);
    inl = { done: done, el: el };
  }

  // ── 付箋 ──
  var note = h('div', { cls: 'tz-ui tz-note', role: 'dialog', 'aria-label': '付箋' }); note.hidden = true;
  function noteBox(it, rect){
    var ta = h('textarea', { placeholder: it.id ? 'この箱をどう直したいか（AI へ）／自分用のメモ' : 'スライド全体への指摘（AI へ）／自分用のメモ' });
    ta.value = it.text || ''; ta.dataset.role = 'note-text';
    var ai = it.ai !== false;
    var bAi = btn('AI へ', function(){ ai = true; bAi.classList.add('on'); bMemo.classList.remove('on'); }, ai ? 'on' : '', 'note-ai');
    var bMemo = btn('メモ（自分用）', function(){ ai = false; bMemo.classList.add('on'); bAi.classList.remove('on'); }, ai ? '' : 'on', 'note-memo');
    note.innerHTML = '';
    note.appendChild(h('div', { cls: 'hd', text: (it.where ? it.where + ' ・ ' : '') + (it.id ? (it.what || '要素') + 'への付箋' : 'スライド全体への付箋') }));
    note.appendChild(h('div', { cls: 'seg' }, [bAi, bMemo]));
    note.appendChild(ta);
    var isNew = items.indexOf(it) < 0;
    note.appendChild(h('div', { cls: 'row' }, [
      isNew ? null : btn('消す', function(){ drop(it); closeNote(); }, 'dan', 'note-del'),
      btn('閉じる', closeNote, '', 'note-close'),
      btn('残す', function(){
        var v = ta.value.trim(); if (!v) { ta.focus(); return; }
        var changed = v !== it.text || ai !== it.ai;
        it.text = v; it.ai = ai;
        if (isNew) put(it); else if (changed) { it.made = Date.now(); delete it.sent; save(); paint(); }
        closeNote();
      }, 'pri', 'note-save'),
    ]));
    note.hidden = false;
    var x = Math.min(window.innerWidth - note.offsetWidth - 10, Math.max(10, rect.right + 8)), y = Math.min(window.innerHeight - note.offsetHeight - 10, Math.max(10, rect.top));
    note.style.left = x + 'px'; note.style.top = y + 'px';
    ta.focus();
  }
  function closeNote(){ note.hidden = true; note.innerHTML = ''; }
  function setSticky(v){ stickyMode = v; document.body.classList.toggle('tz-sticky-mode', v); stickyB.classList.toggle('on', v); if (v) unselect(); }
  function placeNote(e){
    var el = targetOf(e.target), f = el ? frameOf(el) : null;
    if (!el && FRAME) { f = e.target.closest && e.target.closest(FRAME); if (!f) f = currentFrame(e); }
    var it = { t: 'ask', text: '', ai: true, part: el ? partOf(el) : 'slide' };
    if (el) { it.id = el.dataset.id; it.what = what(el); it.where = where(el); it.before = shownText(el); }
    if (f) {
      it.slide = frameId(f); it.where = it.where || where(f);
      var fr = f.getBoundingClientRect();
      if (!el) it.at = { x: r1(Math.max(0, Math.min(100, (e.clientX - fr.left) / fr.width * 100))), y: r1(Math.max(0, Math.min(100, (e.clientY - fr.top) / fr.height * 100))) };
    }
    setSticky(false);
    noteBox(it, { right: e.clientX, top: e.clientY });
  }
  // 発表ビューは見えている 1 枚、それ以外はいちばん近いスライド
  function currentFrame(e){
    var fs = FRAME ? [].slice.call(document.querySelectorAll(FRAME)) : [], best = null, bd = Infinity;
    fs.forEach(function(f){ var r = f.getBoundingClientRect(); if (!r.width) return; var d = Math.abs((r.top + r.bottom) / 2 - e.clientY); if (d < bd) { bd = d; best = f; } });
    return best;
  }

  // ── 直しの一覧と送る ──
  var panel = h('div', { cls: 'tz-ui tz-panel', role: 'dialog', 'aria-label': '直しの一覧' }); panel.hidden = true;
  var ST = { unsent: '未送信', sent: '送信済み', done: '反映済み', memo: '自分用' };
  function label(it){
    if (it.t === 'edit') return [h('del', { text: it.before }), ' → ', h('span', { text: it.after })];
    if (it.t === 'place') return ['位置・大きさを変えた（' + (it.what || '要素') + '）'];
    return ['💬 ' + (it.ai ? 'AI へ「' : 'メモ「') + it.text + '」' + (it.id ? '' : '（全体）')];
  }
  function listPanel(msg, ng){
    panel.innerHTML = '';
    var unsent = items.filter(function(it){ return state(it) === 'unsent'; });
    panel.appendChild(h('div', { cls: 'hd' }, [h('b', { text: '直し ' + items.length + ' 件' }), h('small', { text: 'この端末に残ります' })]));
    if (msg) panel.appendChild(h('div', { cls: 'msg' + (ng ? ' ng' : ''), text: msg }));
    else if (!canSend() && items.length) panel.appendChild(h('div', { cls: 'msg ng', text: 'この場所からは AI へ直接送れません。「依頼文をコピー」で写して、AI とのチャットに貼ってください。' }));
    var ul = h('ul');
    if (!items.length) ul.appendChild(h('li', {}, [h('span', { cls: 'bd', text: 'まだありません。文字はダブルクリック（スマホは長押し）で直し、箱は掴んで動かします。💬 で付箋を付けます。' })]));
    items.forEach(function(it){
      var st = state(it);
      var li = h('li', {}, [
        h('span', { cls: 'bd' }, [h('span', { cls: 'wh', text: it.where || '' })].concat(label(it))),
        h('span', { cls: 'st ' + st, text: st === 'sent' ? ST.sent + ' ' + hhmm(it.sent) : ST[st] }),
        btn(st === 'done' ? '片づける' : '取り消す', function(){ drop(it); }, st === 'done' ? '' : 'dan', 'undo'),
      ]);
      li.dataset.id = it.id || ''; li.dataset.state = st;
      li.addEventListener('click', function(){ go(it); });
      ul.appendChild(li);
    });
    panel.appendChild(ul);
    var done = items.filter(function(it){ return state(it) === 'done'; });
    panel.appendChild(h('div', { cls: 'row' }, [
      done.length ? btn('反映済みを片づける（' + done.length + '）', function(){ items = items.filter(function(it){ return state(it) !== 'done'; }); save(); paint(); }, '', 'clear-done') : null,
      btn('閉じる', function(){ panel.hidden = true; }, '', 'close'),
      btn((canSend() ? 'AI に送る' : '依頼文をコピー') + (unsent.length ? '（' + unsent.length + ' 件）' : ''), send, 'pri', 'send'),
    ]));
    panel.hidden = false;
    if (!unsent.length) panel.querySelector('[data-role="send"]').disabled = true;
  }
  function go(it){
    if (C.present && it.slide && window.tzShowSlide) window.tzShowSlide(it.slide);
    var el = it.id ? (find(it.id, it.part, it.slide) || find(it.id, it.part)) : frameById(it.slide);
    if (el && el.scrollIntoView && !C.present) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function payload(list){
    return { page: C.page, items: list.map(function(it){
      var o = { kind: it.t, id: it.id || null, part: it.part };
      if (it.slide) o.slide = it.slide;
      if (it.where) o.where = it.where;
      if (it.t === 'edit') { o.before = it.before; o.after = it.after; }
      else if (it.t === 'place') o.place = it.place;
      else { o.text = it.text; if (it.before) o.before = it.before; if (!it.id) delete o.id; }
      return o;
    }) };
  }
  function requestText(list){
    var p = payload(list), n = function(k){ return p.items.filter(function(x){ return x.kind === k; }).length; };
    // 人の書き込みを先頭に（2026-12-12 別 PC の報告: 写す文の一番下にあって読めなかった）
    var human = list.map(function(it){
      var w = it.where ? '[' + it.where + '] ' : '';
      if (it.t === 'edit') return '- ' + w + (it.what || '') + ': 「' + it.before + '」→「' + it.after + '」';
      if (it.t === 'place') return '- ' + w + (it.what || '') + ' を動かした';
      return '- ' + w + '付箋' + (it.id ? '（' + (it.what || '') + '）' : '（全体）') + ': ' + it.text;
    });
    return ['# ページへの直し（' + (C.title || '') + '）', '', '## 人の書き込み'].concat(human).concat(['',
      '正本: `' + C.page + '`',
      'ページを見ながら人が付けた直しです（書き換え ' + n('edit') + ' 件・位置 ' + n('place') + ' 件・付箋 ' + n('ask') + ' 件）。', '',
      '## やること']).concat((C.apply || []).map(function(s, i){ return (i + 1) + '. ' + s; })).concat(['',
      '```json', '{"page": ' + JSON.stringify(p.page) + ', "items": [',
      p.items.map(function(x){ return ' ' + JSON.stringify(x); }).join(',\n'), ']}', '```']).join('\n');
  }
  function canSend(){ return !!(window.lifeReply && window.lifeReply.send); }
  // 送れない所: 写す文を枠に出す。枠の中は上下に送れ、「全部コピー」1 回で写せる（2026-12-12 別 PC の報告: 枠が画面より長いと頭が切れて全部を選べなかった）
  function copy(text, msg){
    var ta = h('textarea', { readonly: 'readonly', cls: 'tz-out' }); ta.value = text; ta.dataset.role = 'out';
    var again = btn('全部コピー', function(){
      ta.focus(); ta.select();
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text); ok = true; } catch (e) { /* execCommand の結果を使う */ }
      again.textContent = ok ? 'コピーしました' : '選んだので Ctrl+C で写す';
    }, 'pri', 'copy-all');
    var fin = function(ok){
      var where = canSend() ? '' : 'この場所からは AI へ直接送れません。';
      listPanel((msg || '') + where + (ok ? '依頼文をコピーしました。AI とのチャットに貼ってください。' : '下の「全部コピー」で写し、AI とのチャットに貼ってください。'), !ok || !canSend());
      panel.insertBefore(ta, panel.lastChild); panel.insertBefore(h('div', { cls: 'row' }, [again]), panel.lastChild);
      if (!ok) { ta.focus(); ta.select(); } ta.scrollTop = 0;
    };
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(function(){ fin(true); }, function(){ fin(false); }); return; } } catch (e) { /* 下へ */ }
    fin(false);
  }
  function send(){
    var todo = items.filter(function(it){ return state(it) === 'unsent'; });
    if (!todo.length) return;
    var text = requestText(todo);
    if (!(window.lifeReply && window.lifeReply.send)) { copy(text); return; }
    var b = panel.querySelector('[data-role="send"]'); if (b) { b.disabled = true; b.textContent = '送っています…'; }
    window.lifeReply.send(text, { kind: C.kind || 'page-edit', filename: (C.kind || 'page-edit') + '_' + (C.project || 'page') + '.md', done: '送りました' }).then(function(){
      var now = Date.now();
      todo.forEach(function(it){ it.sent = now; it.rev = C.rev; });
      save(); paint();
      listPanel('送りました（' + todo.length + ' 件・' + hhmm(now) + '）。担当の AI が正本に入れて作り直すと、ここに「反映済み」と出ます。');
    }, function(e){ copy(text, '送れませんでした（' + String((e && e.message) || '通信') + '）。'); });
  }

  // ── 右上の道具 ──
  var stickyB = btn('💬 付箋', function(){ setSticky(!stickyMode); }, 'edit-only', 'sticky');
  var cntB = btn('直し 0', function(){ if (panel.hidden) listPanel(); else panel.hidden = true; }, 'cnt', 'list');
  var tools = h('div', { cls: 'tz-ui tz-tools' }, [stickyB, cntB]);
  if (C.present) tools.appendChild(btn('▶ 発表', function(){ setShow(true); }, 'edit-only', 'show'));
  function setShow(v){
    show = v; document.body.classList.toggle('tz-show', v);
    if (v) { unselect(); setSticky(false); closeNote(); panel.hidden = true; if (inl) inl.done(true); }
  }
  document.body.appendChild(tools); document.body.appendChild(overlay); document.body.appendChild(panel); document.body.appendChild(note);
  [].forEach.call(document.querySelectorAll('[data-id]'), function(el){ if (!(FRAME && el.matches(FRAME)) && movable(el)) el.classList.add('tz-movable'); });

  // ── 操作 ──
  var press = null;
  function cancelPress(){ if (press) { clearTimeout(press.timer); press = null; } }
  document.addEventListener('pointerdown', function(e){
    if (show || isUi(e.target) || (inl && inl.el.contains(e.target))) return;
    if (!note.hidden && !note.contains(e.target)) closeNote();
    if (!panel.hidden && !panel.contains(e.target) && !cntB.contains(e.target)) panel.hidden = true;
    if (stickyMode) return;   // click で置く
    var el = targetOf(e.target);
    if (!el) { if (e.target.closest && (e.target.closest(FRAME || 'main') || e.target.closest('.stage'))) unselect(); return; }
    var touch = e.pointerType === 'touch' || e.pointerType === 'pen';
    var wasSel = sel && sel.el === el;
    select(el);
    if (touch && editable(el)) press = { el: el, timer: setTimeout(function(){ press = null; drag = null; inline(el); }, 550) };
    if (sel.mov && (!touch || wasSel)) startDrag(e, null);   // スマホは選んでいる箱だけ動かす（それ以外は画面を送る・動かす）
  }, true);
  document.addEventListener('pointermove', function(e){ if (press && (Math.abs(e.movementX) > 3 || Math.abs(e.movementY) > 3)) cancelPress(); });
  document.addEventListener('pointerup', cancelPress);
  document.addEventListener('click', function(e){
    if (show || isUi(e.target)) return;
    if (stickyMode) { e.preventDefault(); e.stopPropagation(); placeNote(e); return; }
    if (targetOf(e.target)) { e.preventDefault(); e.stopPropagation(); }   // 箱を押しても送らない・リンクにしない
    if (Date.now() - justDragged < 300) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  document.addEventListener('dblclick', function(e){
    if (show || isUi(e.target)) return;
    var el = targetOf(e.target); if (!el || !editable(el)) return;
    e.preventDefault(); e.stopPropagation(); inline(el);
  }, true);
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape') {
      if (show) { setShow(false); e.preventDefault(); return; }
      if (stickyMode) setSticky(false); else if (!note.hidden) closeNote(); else if (!panel.hidden) panel.hidden = true; else unselect();
      return;
    }
    if (show || inl || (e.target.closest && e.target.closest('textarea, input, [contenteditable="true"], [contenteditable="plaintext-only"]'))) return;
    if ((e.key === 'Enter' || e.key === 'F2') && sel && editable(sel.el)) { e.preventDefault(); e.stopPropagation(); inline(sel.el); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'z' && items.length) { e.preventDefault(); var last = items.slice().sort(function(a, b){ return (b.made || 0) - (a.made || 0); }).filter(function(it){ return state(it) === 'unsent'; })[0]; if (last) drop(last); return; }
    if (sel && sel.mov && /^Arrow/.test(e.key) && e.shiftKey) {   // Shift＋矢印で 0.5% ずつ動かす（矢印だけはスライドを送る）
      e.preventDefault(); e.stopPropagation();
      var f = frameOf(sel.el), fr = f.getBoundingClientRect(), r = sel.el.getBoundingClientRect();
      var p = { x: r1((r.left - fr.left) / fr.width * 100), y: r1((r.top - fr.top) / fr.height * 100), w: r1(r.width / fr.width * 100), h: r1(r.height / fr.height * 100) };
      var step = 0.5; if (e.key === 'ArrowLeft') p.x -= step; if (e.key === 'ArrowRight') p.x += step; if (e.key === 'ArrowUp') p.y -= step; if (e.key === 'ArrowDown') p.y += step;
      p.x = r1(p.x); p.y = r1(p.y);
      var id = sel.el.dataset.id, part = partOf(sel.el), fid = frameId(f), prev = itemOf('place', id, part, fid);
      if (prev) { prev.place = p; prev.made = Date.now(); delete prev.sent; save(); paint(); } else put({ t: 'place', id: id, part: part, slide: fid, place: p, where: where(sel.el), what: what(sel.el) });
    }
  }, true);

  paint();
  window.tzEdit = {
    items: function(){ return items.slice(); }, text: function(){ return requestText(items.filter(function(it){ return state(it) !== 'memo'; })); },
    state: state, get show(){ return show; }, setShow: setShow, unselect: unselect, get selected(){ return sel ? sel.el : null; },
  };
})();
