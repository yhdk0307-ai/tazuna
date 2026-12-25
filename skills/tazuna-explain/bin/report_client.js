// report_client.js — 説明レポートのページの中で動く部分（report.mjs が組み立て時にページへ埋め込む）
// 人と一緒にレポートを育てる。直し方は資料のページ（page_edit.js）と同じ使い心地にそろえてある（2026-12-12）:
//   ・文をダブルクリック（スマホは長押し）でその場で直す。直した所は ✎
//   ・右上の「💬 付箋」→ カードを押す = そのカードへの付箋 ／ カードの外を押す = ページ全体への付箋。付箋は「AI へ（直させる）」か「メモ（レポートに足す）」
//   ・右上の「直し N」= 一覧（未送信 → 送信済み → 反映済み）。「AI に送る」でまだ送っていない分を 1 通で送る
//   ・カードを ⋮⋮ でつかんで動かす（離すと他は自動で詰め直す）／空いた所をダブルクリック（か左の「＋ カードを足す」）で自分のメモのカードを足す
//   ・図のあるカードの ▶ で、箱が順に光りながら読み上げる（台本の anim）
//   ・直しはこの端末（localStorage）に残る。送ると 1 通の記録（kind: explain-edit）になって AI に届く
(() => {
  const META = JSON.parse(document.getElementById('report-meta').textContent);
  const ID = META.id, TITLE = META.title, REV = META.rev || '';
  const t0 = Date.now();
  const $ = (s) => document.querySelector(s);
  const grid = $('.grid');
  const STORE = 'tazuna-report:' + ID;
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
  const hhmm = (ms) => { const d = new Date(ms); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); };
  const cq = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&');
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const mk = (tag, attrs, kids) => { const e = document.createElement(tag); for (const k in (attrs || {})) { if (k === 'text') e.textContent = attrs[k]; else if (k === 'cls') e.className = attrs[k]; else e.setAttribute(k, attrs[k]); } for (const c of (kids || [])) if (c != null) e.append(c); return e; };
  const button = (label, fn, cls, role) => { const b = mk('button', { type: 'button', cls: cls || '', text: label }); if (role) b.dataset.role = role; b.addEventListener('click', (e) => { e.stopPropagation(); fn(e); }); return b; };
  const cardsAll = () => [...grid.querySelectorAll('.card[data-key]')];
  const tail = [...grid.children].filter((c) => !c.dataset.key); // 評価・詳しく は最後のまま
  const baseOrder = cardsAll().map((c) => c.dataset.key);          // 台本どおりの並び（動かす前）
  const title = (c) => (c.dataset?.key === 'overview:0' ? '概要' : (c.querySelector('h3')?.textContent || '').trim());
  const cardOf = (key) => grid.querySelector('.card[data-key="' + cq(key) + '"]');
  const plain = (t) => String(t).replace(/\*\*/g, '');

  // ---- 直しの入れ物: 書き換え(edit)・付箋(note)・並べ替え(order)・足したカード(add)。送る前も後もここに残る ----
  // 古い形（edits・regen・memos・asks・added）で残っている分は、最初の 1 回だけ新しい形へ移す
  const migrate = (r) => {
    const now = Date.now(), o = [];
    for (const [p, e] of Object.entries(r.edits || {})) o.push({ t: 'edit', p, from: e.from, to: e.to, made: now });
    for (const [k, v] of Object.entries(r.regen || {})) if (String(v).trim()) o.push({ t: 'note', k, ai: true, text: String(v).trim(), made: now });
    for (const a of r.asks || []) o.push({ t: 'note', k: a.key, ai: true, text: '「' + a.quote + '」 ' + (a.q || 'ここが分からない'), made: now });
    for (const [k, v] of Object.entries(r.memos || {})) if (String(v).trim()) o.push({ t: 'note', k, ai: false, text: String(v).trim(), made: now });
    if (r.moved && Array.isArray(r.order)) o.push({ t: 'order', order: r.order, made: now });
    for (const m of r.added || []) o.push({ t: 'add', key: m.key, title: m.title || '', text: m.text || '', made: now });
    return o;
  };
  const raw = load();
  const st = { items: Array.isArray(raw.items) ? raw.items : migrate(raw), layout: raw.layout || (Array.isArray(raw.order) ? { order: raw.order, rev: REV } : null) };
  const srcOf = (p) => { const e = grid.querySelector('.ee[data-p="' + cq(p) + '"]'); return e ? e.dataset.src : undefined; };
  // 状態: unsent（まだ送っていない）／ sent（送った）／ done（作り直したページに入った）
  const state = (it) => {
    if (it.t === 'edit' && srcOf(it.p) === it.to) return 'done';
    if (it.sent && it.rev && REV && it.rev !== REV) return 'done';
    return it.sent ? 'sent' : 'unsent';
  };
  const unsentList = () => st.items.filter((it) => state(it) === 'unsent');
  const touch = (it) => { it.made = Date.now(); delete it.sent; delete it.rev; };
  const drop = (it) => { const i = st.items.indexOf(it); if (i >= 0) st.items.splice(i, 1); save(); };
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(st)); } catch { /* 保存できない端末でも動く */ } paint(); };
  const saveLayout = () => { st.layout = { order: cardsAll().map((x) => x.dataset.key), rev: REV }; };

  // ---- 隙間なく詰める: 格子の行を 4px にして、カードの高さだけ行を使う（左から右へ読む順は変えない）----
  const pack = () => { const gap = 10, row = 4, y = scrollY; for (const c of [...grid.children]) { const v = 'span ' + Math.ceil((c.getBoundingClientRect().height + gap) / row); if (c.style.gridRowEnd !== v) c.style.gridRowEnd = v; } if (scrollY !== y) scrollTo(scrollX, y); };
  addEventListener('resize', pack); addEventListener('load', pack);
  grid.querySelectorAll('img').forEach((im) => im.addEventListener('load', pack)); // 遅れて読む画像（loading=lazy）が来たら詰め直す（来る前の高さで格子が止まり、カードの下が切れていた）
  [...grid.children].forEach((c) => c.addEventListener('toggle', pack));
  if ('ResizeObserver' in window) { const ro = new ResizeObserver(() => { clearTimeout(ro.t); ro.t = setTimeout(pack, 50); }); [...grid.children].forEach((c) => ro.observe(c)); }

  // ---- 根拠と図の説明を開く・閉じる（既定はタイトル＋図だけ。2026-12-08 人）----
  const setOpen = (c, on) => { c.classList.toggle('open', on); const b = c.querySelector('.more'); if (b) b.setAttribute('aria-expanded', String(on)); };
  // 読み手がどこまで降りたかを数える（人の手間なし。評価を送るときに opened・l3 の行になる。2026-12-13 depth_fit Q2）
  //   opened = 自分で「詳しく」を開いたカード（「すべて開く」は数えない）／ l3 = カードの 🔗（場所・ソースの行）を開いた数＋カードの中のリンク（図ツールで開く・本文のリンク）を押した数
  const opened = new Set(); let l3 = 0;
  grid.addEventListener('click', (e) => { const a = e.target.closest('.card[data-key] a[href]'); if (a && !a.closest('figure.img') && a.getAttribute('href') !== '#') l3++; });
  grid.addEventListener('toggle', (e) => { if (e.target.matches && e.target.matches('.card[data-key] details.lk') && e.target.open) l3++; }, true); // 🔗（場所＝ソースの場所）を開いた
  grid.addEventListener('click', (e) => { const b = e.target.closest('.more'); if (!b) return; const c = b.closest('.card'); const on = !c.classList.contains('open'); setOpen(c, on); if (on && c.dataset.key) opened.add(c.dataset.key); pack(); });
  // メモ（まだ確かめていない）・古い（置き換えた）カードは最初は畳む。左のボタンで出す・しまう
  const ss = $('#showstate'); if (ss) ss.addEventListener('click', () => { const on = !grid.classList.contains('all'); grid.classList.toggle('all', on); ss.textContent = 'メモ・古い ' + ss.dataset.n + ' 枚を' + (on ? 'しまう' : '出す'); pack(); });
  if (location.hash.indexOf('#c-') === 0) { const t = document.getElementById(location.hash.slice(1)); if (t && t.closest('.st-memo,.st-old')) { grid.classList.add('all'); if (ss) ss.textContent = 'メモ・古い ' + ss.dataset.n + ' 枚をしまう'; } }
  const oa = $('#openall'); if (oa) oa.addEventListener('click', () => { const on = oa.textContent === 'すべて開く'; cardsAll().forEach((c) => c.querySelector('.more') && setOpen(c, on)); oa.textContent = on ? 'すべて閉じる' : 'すべて開く'; pack(); });

  // ---- 図の拡大・縮小・横送り（2026-12-12 別 PC の指摘: 横長・縦長の図が縮んで読めない）----
  // 図の枠（figure）は元から縦横に送れる。−／＋／全体／原寸のボタンと、Ctrl＋ホイールで図の幅を変える。全体＝カードの幅に合わせる（今までの大きさ）
  for (const zf of document.querySelectorAll('.zfig')) {
    const fg = zf.querySelector('figure'), sv = fg && fg.querySelector('svg'); if (!sv) continue;
    const vb = sv.viewBox && sv.viewBox.baseVal; const nat = (vb && vb.width) || parseFloat(sv.getAttribute('width')) || 600;
    const zv = zf.querySelector('.zv'); let z = 1;
    const fitW = () => Math.max(120, Math.min(nat, fg.clientWidth - 14));
    const apply = () => { sv.style.maxWidth = 'none'; sv.style.height = 'auto'; sv.style.width = Math.round(fitW() * z) + 'px'; if (zv) zv.textContent = z === 1 ? '全体' : Math.round(fitW() * z / nat * 100) + '%'; pack(); };
    const set = (v) => { z = Math.min(8, Math.max(0.5, v)); apply(); };
    zf.querySelector('.zbar').addEventListener('click', (e) => { const b = e.target.closest('button[data-z]'); if (!b) return; const k = b.dataset.z; if (k === 'in') set(z * 1.25); else if (k === 'out') set(z / 1.25); else if (k === 'fit') { set(1); fg.scrollTo(0, 0); } else set(nat / fitW()); });
    fg.addEventListener('wheel', (e) => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); set(z * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); }, { passive: false });
    if ('ResizeObserver' in window) new ResizeObserver(() => { if (z !== 1) apply(); }).observe(fg);
  }

  // ---- 自分で足したカード（題とメモをその場で書く。中身があると「足したカード」の直しになる）----
  const makeMine = (m) => {
    const a = document.createElement('article'); a.className = 'card mine'; a.dataset.key = m.key; a.dataset.sec = 'mine';
    a.innerHTML = '<div class="chip"><button class="grip" type="button" title="つかんで動かす">⋮⋮</button>メモ</div><h3 class="ed" contenteditable="true">' + esc(m.title || '') + '</h3><p class="ed" contenteditable="true">' + esc(m.text || '') + '</p><button class="del" type="button" title="このカードを消す">×</button>';
    const sync = () => {
      const t = a.querySelector('h3').textContent.trim(), x = a.querySelector('p').innerText.trim();
      const has = !!(t || x), i = st.items.indexOf(m);
      if (t !== (m.title || '') || x !== (m.text || '')) { m.title = t; m.text = x; if (has) touch(m); }
      if (has && i < 0) { touch(m); st.items.push(m); } else if (!has && i >= 0) st.items.splice(i, 1);
      save();
    };
    a.querySelectorAll('.ed').forEach((e) => { e.addEventListener('input', () => { sync(); pack(); }); e.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && e.tagName === 'H3') { ev.preventDefault(); a.querySelector('p').focus(); } }); });
    a.querySelector('.del').onclick = () => { st.items = st.items.filter((x) => x !== m && !(x.t === 'note' && x.k === m.key)); a.remove(); saveLayout(); syncOrder(); save(); pack(); };
    if ('ResizeObserver' in window) new ResizeObserver(() => pack()).observe(a);
    return a;
  };
  // 送り済みで作り直されたページには、足したカードはもう台本の中にある。二重に出さない
  for (const m of st.items.filter((x) => x.t === 'add')) if (state(m) !== 'done') grid.insertBefore(makeMine(m), tail[0] || null);

  // ---- 並び: 前に動かした並びを戻す（動かした並びを送って、作り直されたページでは戻さない）----
  const applyOrder = (order) => {
    const by = Object.fromEntries(cardsAll().map((c) => [c.dataset.key, c]));
    const keys = [...order.filter((k) => by[k]), ...Object.keys(by).filter((k) => !order.includes(k))];
    for (const k of keys) grid.insertBefore(by[k], tail[0] || null);
  };
  { const oi = st.items.find((x) => x.t === 'order'); if (st.layout && Array.isArray(st.layout.order) && !(oi && state(oi) === 'done')) applyOrder(st.layout.order); }
  // 並べ替えの直し: 台本どおりの並びと違うときだけ 1 件
  function syncOrder() {
    const cur = cardsAll().map((c) => c.dataset.key), i = st.items.findIndex((x) => x.t === 'order');
    const same = cur.filter((k) => !k.startsWith('mine:')).join('|') === baseOrder.join('|');
    if (same) { if (i >= 0) st.items.splice(i, 1); return; }
    if (i >= 0) { if (st.items[i].order.join('|') !== cur.join('|')) { st.items[i].order = cur; touch(st.items[i]); } } else st.items.push({ t: 'order', order: cur, made: Date.now() });
  }

  // ---- 文を直す（ダブルクリック／スマホは長押し）----
  const inl1 = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  // リンク [文字](URL): http(s) と相対の場所だけ。それ以外（javascript: など）は文字のまま（report.mjs の safeHref と同じ）
  const okHref = (u) => /^https?:\/\/\S+$/i.test(u) || !(/^[a-z][a-z0-9+.-]*:/i.test(u) || /^[\\/][\\/]|^\\/.test(u) || /[\s\u0000-\u001f]/.test(u));
  const inl = (t) => { t = String(t == null ? '' : t); let o = '', k = 0; t.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, a, u, i) => { o += inl1(t.slice(k, i)) + (okHref(u) ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + inl1(a) + '</a>' : inl1(m)); k = i + m.length; return m; }); return o + inl1(t.slice(k)); };
  const eeAll = () => [...grid.querySelectorAll('.ee[data-p]')];
  const orig = new Map(eeAll().map((el) => [el, el.innerHTML]));
  const showEE = (el, text) => { el.innerHTML = inl(text); el.classList.toggle('edited', text !== el.dataset.src); };
  const editOf = (p) => st.items.find((x) => x.t === 'edit' && x.p === p && state(x) !== 'done');
  // 台本の文が、直す前の文と変わっている（作り直された）のに未送信の直しは、古いので捨てる
  st.items = st.items.filter((x) => !(x.t === 'edit' && !x.sent && srcOf(x.p) !== undefined && srcOf(x.p) !== x.from && srcOf(x.p) !== x.to));
  const editEE = (el) => {
    if (el.classList.contains('editing')) return;
    const p = el.dataset.p, base = el.dataset.src, prev = editOf(p), was = prev ? prev.to : base;
    el.classList.add('editing'); el.textContent = was; el.contentEditable = 'plaintext-only'; if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'; el.focus();
    try { const rg = document.createRange(); rg.selectNodeContents(el); const sl = getSelection(); sl.removeAllRanges(); sl.addRange(rg); } catch { /* 選べなくても直せる */ }
    const done = (keep) => {
      el.removeEventListener('blur', onBlur); el.removeEventListener('keydown', onKey);
      const v = keep ? (el.textContent.replace(/\s+/g, ' ').trim() || was) : was; el.contentEditable = 'false'; el.classList.remove('editing');
      if (v === base) { if (prev) drop(prev); }
      else if (prev) { if (v !== prev.to) { prev.to = v; touch(prev); } }
      else st.items.push({ t: 'edit', p, from: base, to: v, where: title(el.closest('.card') || el), made: Date.now() });
      el.innerHTML = orig.get(el); el.classList.remove('edited');
      save(); pack();
    };
    const onBlur = () => done(true);
    const onKey = (k) => { k.stopPropagation(); if (k.key === 'Enter') { k.preventDefault(); el.blur(); } else if (k.key === 'Escape') { k.preventDefault(); done(false); } };
    el.addEventListener('blur', onBlur); el.addEventListener('keydown', onKey);
  };
  grid.addEventListener('dblclick', (ev) => {
    if (sticky) return;
    const el = ev.target.closest && ev.target.closest('.ee[data-p]'); if (!el) return;
    ev.preventDefault(); editEE(el);
  });
  // スマホ: 長押し 550ms で直す（少し動いたら画面を送る操作とみなして取り消す）
  let press = null, lastPT = 'mouse';
  const cancelPress = () => { if (press) { clearTimeout(press.timer); press = null; } };
  document.addEventListener('pointerdown', (e) => {
    lastPT = e.pointerType;
    if (e.pointerType === 'mouse' || sticky) return;
    const el = e.target.closest && e.target.closest('.ee[data-p]'); if (!el || el.classList.contains('editing')) return;
    press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { press = null; editEE(el); }, 550) };
  }, true);
  document.addEventListener('pointermove', (e) => { if (press && (Math.abs(e.clientX - press.x) > 8 || Math.abs(e.clientY - press.y) > 8)) cancelPress(); });
  document.addEventListener('pointerup', cancelPress); document.addEventListener('pointercancel', cancelPress);
  document.addEventListener('contextmenu', (e) => { if (lastPT !== 'mouse' && e.target.closest && e.target.closest('.ee[data-p]')) e.preventDefault(); });

  // ---- カードを動かす（⋮⋮ でつかむ。文を選ぶ操作とぶつからないよう、つかんだ時だけ draggable）----
  let dragging = null;
  const bindDrag = (c) => {
    const g = c.querySelector('.grip');
    g.addEventListener('mousedown', () => { c.draggable = true; });
    g.addEventListener('mouseup', () => { c.draggable = false; });
    c.addEventListener('dragstart', (e) => { dragging = c; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', c.dataset.key); } catch {} });
    c.addEventListener('dragend', () => { c.classList.remove('dragging'); c.draggable = false; dragging = null; saveLayout(); syncOrder(); save(); pack(); });
    c.addEventListener('dragover', (e) => {
      if (!dragging || dragging === c) return; e.preventDefault();
      const r = c.getBoundingClientRect(); const wide = c.classList.contains('wide');
      const before = wide ? e.clientY < r.top + r.height / 2 : (e.clientX < r.left + r.width / 2);
      const ref = before ? c : c.nextElementSibling;
      if (ref !== dragging && dragging.nextElementSibling !== ref) { grid.insertBefore(dragging, ref); pack(); }
    });
  };
  cardsAll().forEach(bindDrag);
  grid.addEventListener('dragover', (e) => { if (dragging) e.preventDefault(); });

  // ---- カードを足す: 空いた所をダブルクリック（そこに入る）か、左の「＋ カードを足す」（最後に入る）----
  const addAt = (ref) => {
    const n = 1 + [...st.items.filter((x) => x.t === 'add').map((x) => x.key), ...cardsAll().map((c) => c.dataset.key)].reduce((a, k) => Math.max(a, String(k).startsWith('mine:') ? Number(String(k).split(':')[1]) || 0 : 0), 0);
    const m = { t: 'add', key: 'mine:' + n, title: '', text: '' };
    const a = makeMine(m); grid.insertBefore(a, ref || tail[0] || null); bindDrag(a);
    saveLayout(); syncOrder(); save(); pack();
    a.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); a.querySelector('h3').focus();
  };
  grid.addEventListener('dblclick', (e) => {
    if (e.target !== grid && !e.target.classList.contains('addhint')) return;
    const x = e.clientX, y = e.clientY;
    const ref = cardsAll().find((c) => { const r = c.getBoundingClientRect(); return r.top > y || (r.top <= y && r.bottom >= y && r.left > x); });
    addAt(ref);
  });
  $('#addcard').onclick = () => addAt(null);
  cardsAll().filter((c) => c.classList.contains('mine')).forEach(bindDrag);

  // ---- 付箋（カードへ・ページ全体へ。「AI へ」＝そのカードを直させる、「メモ」＝レポートに足す）----
  let sticky = false;
  const note = mk('div', { cls: 'tz-ui tz-note', role: 'dialog', 'aria-label': '付箋' }); note.hidden = true;
  const isUi = (t) => !!(t.closest && t.closest('.tz-ui, .tz-pin, a, button, input, textarea, select, summary, .side, [contenteditable="true"], [contenteditable="plaintext-only"]'));
  const noteBox = (it, pt) => {
    const page = it.k === 'page', card = page ? null : cardOf(it.k);
    const ta = mk('textarea', { placeholder: page ? 'ページ全体への指摘（AI へ）／レポートに足したいメモ' : 'このカードをどう直したいか（AI へ）／レポートに足したいメモ' });
    ta.value = it.text || ''; ta.dataset.role = 'note-text';
    let ai = it.ai !== false;
    const bAi = button('AI へ（直させる）', () => { ai = true; bAi.classList.add('on'); bMemo.classList.remove('on'); }, ai ? 'on' : '', 'note-ai');
    const bMemo = button('メモ（レポートに足す）', () => { ai = false; bMemo.classList.add('on'); bAi.classList.remove('on'); }, ai ? '' : 'on', 'note-memo');
    note.innerHTML = '';
    note.append(mk('div', { cls: 'hd', text: page ? 'ページ全体への付箋' : (card ? title(card) : it.k) + ' への付箋' }), mk('div', { cls: 'seg' }, [bAi, bMemo]), ta);
    const isNew = st.items.indexOf(it) < 0;
    note.append(mk('div', { cls: 'row' }, [
      isNew ? null : button('消す', () => { drop(it); closeNote(); }, 'dan', 'note-del'),
      button('閉じる', closeNote, '', 'note-close'),
      button('残す', () => {
        const v = ta.value.trim(); if (!v) { ta.focus(); return; }
        const changed = v !== it.text || ai !== it.ai; it.text = v; it.ai = ai;
        if (isNew) { it.made = Date.now(); st.items.push(it); save(); } else if (changed) { touch(it); save(); }
        closeNote();
      }, 'pri', 'note-save'),
    ]));
    note.hidden = false;
    const x = Math.min(innerWidth - note.offsetWidth - 10, Math.max(10, pt.right + 8)), y = Math.min(innerHeight - note.offsetHeight - 10, Math.max(10, pt.top));
    note.style.left = x + 'px'; note.style.top = y + 'px'; ta.focus();
  };
  const closeNote = () => { note.hidden = true; note.innerHTML = ''; };
  const setSticky = (v) => { sticky = v; document.body.classList.toggle('tz-sticky-mode', v); stickyB.classList.toggle('on', v); };
  // 付箋の印: カードへの付箋はカードの右上、全体への付箋は置いた所
  const pins = () => {
    document.querySelectorAll('.tz-pin').forEach((p) => p.remove());
    const per = {};
    st.items.filter((x) => x.t === 'note').forEach((it, i) => {
      if (state(it) === 'done') return;
      const card = it.k === 'page' ? null : cardOf(it.k); if (it.k !== 'page' && !card) return;
      const p = mk('div', { cls: 'tz-pin' + (it.ai ? '' : ' memo') + (state(it) === 'sent' ? ' sent' : ''), text: String(i + 1), title: (it.ai ? 'AI へ: ' : 'メモ: ') + it.text });
      if (card) { const n = per[it.k] = (per[it.k] || 0) + 1; p.style.left = 'calc(100% - ' + ((n - 1) * 30) + 'px)'; p.style.top = '0'; card.append(p); }
      else { const at = it.at || { x: 98, y: 1 }; p.style.left = at.x + '%'; p.style.top = at.y + '%'; grid.append(p); }
      p.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); noteBox(it, p.getBoundingClientRect()); });
    });
  };
  document.addEventListener('click', (e) => {
    if (!sticky || isUi(e.target) || !e.target.closest('.pane')) return;
    e.preventDefault(); e.stopPropagation();
    const card = e.target.closest('.card[data-key]');
    const it = { t: 'note', k: card ? card.dataset.key : 'page', ai: true, text: '' };
    if (!card) { const gr = grid.getBoundingClientRect(), c = (v) => Math.round(Math.max(0, Math.min(100, v)) * 10) / 10; it.at = { x: c((e.clientX - gr.left) / gr.width * 100), y: c((e.clientY - gr.top) / gr.height * 100) }; }
    setSticky(false); noteBox(it, { right: e.clientX, top: e.clientY });
  }, true);

  // ---- 直しの一覧と「AI に送る」----
  const panel = mk('div', { cls: 'tz-ui tz-panel', role: 'dialog', 'aria-label': '直しの一覧' }); panel.hidden = true;
  const ST = { unsent: '未送信', sent: '送信済み', done: '反映済み' };
  const KIND = { edit: '書き換え', note: '付箋', order: '並べ替え', add: '足したカード' };
  const label = (it) => {
    if (it.t === 'edit') return [mk('del', { text: plain(it.from) }), ' → ', mk('span', { text: plain(it.to) })];
    if (it.t === 'note') return ['💬 ' + (it.ai ? 'AI へ「' : 'メモ「') + it.text + '」' + (it.k === 'page' ? '（全体）' : '')];
    if (it.t === 'order') return ['カードの並びを変えた'];
    return ['メモのカード「' + (it.title || it.text || '').slice(0, 30) + '」'];
  };
  const where = (it) => it.t === 'edit' ? (it.where || '') : it.t === 'note' ? (it.k === 'page' ? '全体' : title(cardOf(it.k) || { dataset: {}, querySelector: () => null })) : '';
  const undo = (it) => {
    if (it.t === 'order') { applyOrder([...baseOrder, ...cardsAll().map((c) => c.dataset.key).filter((k) => k.startsWith('mine:'))]); saveLayout(); }
    if (it.t === 'add') { const a = cardOf(it.key); if (a) a.remove(); st.items = st.items.filter((x) => !(x.t === 'note' && x.k === it.key)); saveLayout(); syncOrder(); pack(); }
    pm = null; drop(it);
  };
  const go = (it) => {
    const e = it.t === 'edit' ? grid.querySelector('.ee[data-p="' + cq(it.p) + '"]') : null;
    const c = e ? e.closest('.card') : it.t === 'note' ? (it.k === 'page' ? null : cardOf(it.k)) : it.t === 'add' ? cardOf(it.key) : null;
    if (c && c.scrollIntoView) c.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  let pm = null; // 一覧の上に出す知らせ（送った・コピーした）。一覧を直すと消える
  function listPanel(msg, ng, out) {
    pm = msg ? { msg, ng, out } : null; panel.innerHTML = '';
    const unsent = unsentList();
    panel.append(mk('div', { cls: 'hd' }, [mk('b', { text: '直し ' + st.items.length + ' 件' }), mk('small', { text: 'この端末に残ります' })]));
    if (msg) panel.append(mk('div', { cls: 'msg' + (ng ? ' ng' : ''), text: msg }));
    const ul = mk('ul');
    if (!st.items.length) ul.append(mk('li', {}, [mk('span', { cls: 'bd', text: 'まだありません。文字はダブルクリック（スマホは長押し）で直し、💬 付箋でカードやページ全体に指摘を付けます。カードは ⋮⋮ で動かせます。' })]));
    for (const it of st.items) {
      const s = state(it);
      const li = mk('li', {}, [
        mk('span', { cls: 'bd' }, [mk('span', { cls: 'wh', text: KIND[it.t] + (where(it) ? ' · ' + where(it) : '') }), ...label(it)]),
        mk('span', { cls: 'st ' + s, text: s === 'sent' ? ST.sent + ' ' + hhmm(it.sent) : ST[s] }),
        button(s === 'done' ? '片づける' : '取り消す', () => { undo(it); }, s === 'done' ? '' : 'dan', 'undo'),
      ]);
      li.dataset.kind = it.t; li.dataset.state = s; li.addEventListener('click', () => go(it)); ul.append(li);
    }
    panel.append(ul);
    if (out) panel.append(...outBox(out));
    else if (!msg && !canSend() && st.items.length) panel.append(mk('div', { cls: 'msg ng', text: 'この場所からは AI へ直接送れません。「依頼文をコピー」で写して、AI とのチャットに貼ってください。' }));
    const done = st.items.filter((it) => state(it) === 'done');
    panel.append(mk('div', { cls: 'row' }, [
      done.length ? button('反映済みを片づける（' + done.length + '）', () => { pm = null; st.items = st.items.filter((it) => state(it) !== 'done'); save(); }, '', 'clear-done') : null,
      button('閉じる', () => { panel.hidden = true; }, '', 'close'),
      button((canSend() ? 'AI に送る' : '依頼文をコピー') + (unsent.length ? '（' + unsent.length + ' 件）' : ''), sendAll, 'pri', 'send'),
    ]));
    panel.hidden = false;
    if (!unsent.length) panel.querySelector('[data-role="send"]').disabled = true;
    if (out && ng) { const ta = panel.querySelector('textarea.tz-out'); ta.focus(); ta.select(); ta.scrollTop = 0; }
  }
  function canSend() { return !!(window.lifeReply && window.lifeReply.send); }
  // 写す文の枠: 枠の中は上下に送れ、「全部コピー」1 回で写せる（2026-12-12 別 PC の報告: 枠が画面より長いと頭が切れて全部を選べなかった）
  function outBox(text) {
    const ta = mk('textarea', { readonly: 'readonly', cls: 'tz-out' }); ta.value = text; ta.dataset.role = 'out';
    const b = button('全部コピー', async () => {
      ta.focus(); ta.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
      try { await navigator.clipboard.writeText(text); ok = true; } catch { /* execCommand の結果を使う */ }
      b.textContent = ok ? 'コピーしました' : '選んだので Ctrl+C で写す';
    }, 'pri', 'copy-all');
    return [ta, mk('div', { cls: 'row' }, [b])];
  }
  // 1 通の記録（kind: explain-edit）。並び・直し・AI に直させる・新しいカード・メモ の順
  const record = (todo) => {
    const by = Object.fromEntries(cardsAll().map((c) => [c.dataset.key, c])); const nm = (k) => (k === 'page' ? 'page ページ全体' : k + ' ' + title(by[k] || { dataset: {}, querySelector: () => null }));
    const lines = ['---', 'explain: ' + ID, 'kind: explain-edit', '---', '', '# レポートへの直し: ' + TITLE, ''];
    const of = (t) => todo.filter((x) => x.t === t); const flat = (v) => String(v).trim().replace(/\s+/g, ' ');
    if (of('edit').length) lines.push('## 直し', ...of('edit').map((e) => '- ' + JSON.stringify({ p: e.p, from: e.from, to: e.to })), '');
    const ai = of('note').filter((n) => n.ai); if (ai.length) lines.push('## AI に直させる', ...ai.map((n) => '- [' + nm(n.k) + '] ' + flat(n.text)), '');
    const order = cardsAll().map((c) => c.dataset.key);
    if (of('add').length) lines.push('## 新しいカード', ...of('add').map((m) => { const i = order.indexOf(m.key); const prev = order.slice(0, i).reverse().find((k) => !k.startsWith('mine:')) || '-'; return '- [' + m.key + ' after:' + prev + '] ' + (m.title || '（題なし）').replace(/\s+/g, ' ') + ' — ' + (m.text || '').replace(/\s+/g, ' '); }), '');
    const me = of('note').filter((n) => !n.ai); if (me.length) lines.push('## メモ', ...me.map((n) => '- [' + nm(n.k) + '] ' + flat(n.text)), '');
    // 並び（全カードの一覧で長い）は最後に。人の書き込みを先に読めるように（2026-12-12 別 PC の報告）
    if (of('order').length) lines.push('## 並び', ...cardsAll().map((c) => '- ' + c.dataset.key + ' ' + title(c)), '');
    return lines.join('\n');
  };
  // 送る: 受け口（window.lifeReply）があれば送る。送れなかったときだけコピーに切り替え、理由を残す
  // （2026-11-30: 送れていたのに「コピーしました…貼って」と出て 6 回押された）
  const transport = async (text, kind) => {
    let failed = '';
    if (window.lifeReply && window.lifeReply.send) {
      try { await window.lifeReply.send(text, { kind, filename: kind + '_' + ID + '.md', done: '送りました' }); return { how: 'sent' }; } catch (e) { failed = String((e && e.message) || '通信'); }
    }
    try { await navigator.clipboard.writeText(text); return { how: 'copied', failed }; } catch { return { how: 'text', failed }; }
  };
  // 評価・資料にする: 押した後 10 秒は押せない。送れなかったときは赤で理由を出す
  const deliver = async (text, kind, msgEl, btn) => {
    if (btn) { btn.disabled = true; setTimeout(() => { btn.disabled = false; }, 10000); }
    msgEl.style.color = ''; msgEl.textContent = (window.lifeReply && window.lifeReply.send) ? '送っています…' : '';
    const r = await transport(text, kind);
    if (r.how === 'sent') { msgEl.textContent = '送りました。貼り直しは要りません。数分で担当の AI に届き、レポートを直します。'; return true; }
    const head = r.failed ? '送れませんでした（' + r.failed + '）。' : '';
    const nowhere = canSend() ? '' : 'この場所からは AI へ直接送れません。';
    msgEl.textContent = head + nowhere + (r.how === 'copied' ? 'コピーしたので、AI との会話に貼ってください。' : '下の「全部コピー」で写して、AI との会話に貼ってください。');
    if (r.how !== 'copied') msgEl.append(...outBox(text));
    if (r.failed) msgEl.style.color = '#b42318';
    return r.how === 'copied' && !r.failed;
  };
  async function sendAll() {
    const todo = unsentList(); if (!todo.length) return;
    const text = record(todo), b = panel.querySelector('[data-role="send"]'); if (b) { b.disabled = true; b.textContent = '送っています…'; }
    const r = await transport(text, 'explain-edit');
    if (r.how === 'sent') {
      const now = Date.now(); todo.forEach((it) => { it.sent = now; it.rev = REV; }); save();
      listPanel('送りました（' + todo.length + ' 件・' + hhmm(now) + '）。担当の AI が台本に入れて作り直すと、ここに「反映済み」と出ます。');
    } else {
      const head = r.failed ? '送れませんでした（' + r.failed + '）。' : '';
      const nowhere = canSend() ? '' : 'この場所からは AI へ直接送れません。';
      if (r.how === 'copied') listPanel(head + nowhere + '依頼文をコピーしました。AI とのチャットに貼ってください。（貼るまで「未送信」のままです）', !!r.failed || !canSend());
      else listPanel(head + nowhere + '下の「全部コピー」で写し、AI とのチャットに貼ってください。', true, text);
    }
  }

  // ---- 右上の道具 ----
  const stickyB = button('💬 付箋', () => setSticky(!sticky), 'edit-only', 'sticky');
  const cntB = button('直し 0', () => { if (panel.hidden) listPanel(); else panel.hidden = true; }, 'cnt', 'list');
  const tools = mk('div', { cls: 'tz-ui tz-tools' }, [stickyB, cntB]);
  document.body.append(tools, panel, note);
  function paint() {
    for (const el of eeAll()) { if (el.classList.contains('editing')) continue; const it = editOf(el.dataset.p); if (it) showEE(el, it.to); else if (el.classList.contains('edited')) { el.innerHTML = orig.get(el); el.classList.remove('edited'); } }
    pins();
    const open = st.items.filter((it) => state(it) !== 'done').length, unsent = unsentList().length;
    cntB.textContent = '直し '; cntB.append(mk('b', { text: String(open) }), unsent ? ' · 未送信 ' + unsent : (open ? ' · 送信済み' : ''));
    cntB.classList.toggle('unsent', unsent > 0);
    if (!panel.hidden) pm ? listPanel(pm.msg, pm.ng, pm.out) : listPanel();
  }
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest && e.target.closest('.tz-pin')) return;
    if (!note.hidden && !note.contains(e.target)) closeNote();
    if (!panel.hidden && !panel.contains(e.target) && !cntB.contains(e.target)) panel.hidden = true;
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || (e.target.closest && e.target.closest('.editing'))) return;
    if (sticky) setSticky(false); else if (!note.hidden) closeNote(); else if (!panel.hidden) panel.hidden = true;
  });

  // ---- 資料にする（構成ツリー・ストーリーボード・PPTX・Word を AI に頼む）----
  const dbox = $('#deckbox');
  $('#todeck').onclick = () => { dbox.hidden = false; dbox.querySelector('.msg').textContent = ''; };
  dbox.querySelector('[data-a=cancel]').onclick = () => { dbox.hidden = true; };
  dbox.querySelector('[data-a=send]').onclick = async () => {
    const want = [...dbox.querySelectorAll('input:checked')].map((x) => x.value); const note = dbox.querySelector('textarea').value.trim();
    const lines = ['---', 'explain: ' + ID, 'kind: explain-edit', '---', '', '# 資料にする: ' + TITLE, '', '## 資料にする', ...want.map((w) => '- ' + w), ''];
    if (note) lines.push('## メモ', '- [deck 資料] ' + note.replace(/\s+/g, ' '), '');
    if (await deliver(lines.join('\n'), 'explain-edit', dbox.querySelector('.msg'), dbox.querySelector('[data-a=send]'))) setTimeout(() => { dbox.hidden = true; }, 1500);
  };
  saveLayout(); paint(); pack();

  // ---- カードの中のアニメ: 図の箱を順に光らせながら読み上げる ----
  const voice = () => { try { const vs = (speechSynthesis.getVoices() || []).filter((v) => /^ja/i.test(v.lang)); const sc = (v) => (/Natural|Neural|Online/.test(v.name) ? 3 : /Google/.test(v.name) ? 2 : /Enhanced|Premium/.test(v.name) ? 1 : 0); return vs.sort((a, b) => sc(b) - sc(a))[0] || null; } catch { return null; } };
  let playing = null;
  const stopAnim = () => { if (!playing) return; playing.token++; const { fig, btn, say } = playing; fig.classList.remove('anim-on'); fig.querySelectorAll('.lit').forEach((g) => g.classList.remove('lit')); btn.textContent = '▶ 読み上げて見る'; btn.classList.remove('on'); say.textContent = ''; try { speechSynthesis.cancel(); } catch {} playing = null; };
  for (const fig of document.querySelectorAll('figure[data-anim]')) {
    const steps = JSON.parse(fig.dataset.anim); const bar = [fig, fig.parentElement].map((x) => x && x.nextElementSibling).find((x) => x && x.classList.contains('animbar')); if (!bar) continue; const btn = bar.querySelector('.play'); const say = bar.querySelector('.saying');
    const light = (ids) => {
      fig.querySelectorAll('.lit').forEach((g) => g.classList.remove('lit'));
      const on = new Set(ids);
      for (const id of ids) fig.querySelector('g[data-kind="node"][data-id="' + CSS.escape(id) + '"]')?.classList.add('lit');
      // 光った箱どうしを結ぶ線も光らせる（組み立て時に線へ両端の箱の id を付けてある）
      for (const e of fig.querySelectorAll('g[data-kind="edge"][data-from]')) if (on.has(e.dataset.from) && on.has(e.dataset.to)) e.classList.add('lit');
    };
    btn.onclick = () => {
      if (playing && playing.fig === fig) return stopAnim(); stopAnim();
      const me = { fig, btn, say, token: 0 }; playing = me; const tk = ++me.token;
      fig.classList.add('anim-on'); btn.textContent = '■ 止める'; btn.classList.add('on');
      let k = 0;
      const next = () => {
        if (me.token !== tk) return;
        if (k >= steps.length) { setTimeout(() => { if (me.token === tk) stopAnim(); }, 1200); return; }
        const s = steps[k++]; light(s.focus); say.textContent = s.say;
        const go = () => setTimeout(next, 450);
        if (!('speechSynthesis' in window)) { setTimeout(next, 2600); return; }
        try { const u = new SpeechSynthesisUtterance(s.say); u.lang = 'ja-JP'; const v = voice(); if (v) u.voice = v; u.rate = 1.05; u.onend = go; u.onerror = () => setTimeout(next, 2600); speechSynthesis.speak(u); } catch { setTimeout(next, 2600); }
      };
      next();
    };
  }

  // ---- 左のメニュー: いま見ている段を光らせる ----
  const links = [...document.querySelectorAll('.toc a')];
  const on = (sec) => links.forEach((a) => a.classList.toggle('on', a.dataset.sec === sec));
  if ('IntersectionObserver' in window) { const io = new IntersectionObserver((es) => { const v = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]; if (v) on(v.target.dataset.sec); }, { rootMargin: '0px 0px -60% 0px' }); [...grid.children].forEach((c) => c.dataset.sec && io.observe(c)); }
  // 段の見出しへ飛ぶ: 並べ替えた後も、その段の一番上のカードへ
  links.forEach((a) => a.addEventListener('click', (e) => { const t = grid.querySelector('[data-sec="' + a.dataset.sec + '"]'); if (t) { e.preventDefault(); t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }));

  // ---- 分かりましたか（評価）----
  // 「分かりにくい」ならカードを 1 つ選ぶのを必須にする（段ではなくカード。card: 行に残す）。確認問（台本の quiz）があれば何問合ったかを残す（2026-12-13 depth_fit Q2）
  const rcard = $('#rcard');
  const fillCards = () => { const keep = rcard.value; rcard.length = 1; for (const c of cardsAll()) if (!c.classList.contains('mine')) rcard.append(mk('option', { value: c.dataset.key, text: (c.dataset.key === 'overview:0' ? '概要' : (c.querySelector('.chip')?.textContent || '').replace(/^⋮⋮/, '').split(' · ')[0] + ' · ' + title(c)) })); rcard.value = keep; };
  const showCard = () => { const u = document.querySelector('input[name=r]:checked')?.value === 'unclear'; if (u) fillCards(); rcard.hidden = !u; };
  document.querySelectorAll('input[name=r]').forEach((x) => x.addEventListener('change', showCard));
  $('#send').onclick = async () => {
    const r = document.querySelector('input[name=r]:checked').value;
    const card = r === 'unclear' ? rcard.value : '';
    if (r === 'unclear' && !card) { $('#msg').textContent = '分かりにくかったカードを 1 つ選んでください'; rcard.focus(); return; }
    const qs = [...document.querySelectorAll('.rate .quiz fieldset')];
    const miss = qs.filter((f) => f.querySelector('input:checked')?.value !== f.dataset.a).map((f) => Number(f.dataset.q) + 1);
    const stage = card ? (cardOf(card)?.dataset.sec || '-') : '-';
    const text = ['---', 'explain: ' + ID, 'kind: explain', '---', '', '# 説明の評価: ' + TITLE, '', 'rating: ' + r, 'stage: ' + stage, 'card: ' + (card || '-'), ...(qs.length ? ['quiz: ' + (qs.length - miss.length) + '/' + qs.length, 'quiz_miss: ' + (miss.join(',') || '-')] : []), 'opened: ' + ([...opened].join(',') || '-'), 'l3: ' + l3, 'heard: -', 'seconds: ' + Math.round((Date.now() - t0) / 1000), '', '## 直したい所', '- なし', '', '## ひとこと', $('#rnote').value.trim() || 'なし'].join('\n');
    await deliver(text, 'explain', $('#msg'), $('#send'));
  };
})();
