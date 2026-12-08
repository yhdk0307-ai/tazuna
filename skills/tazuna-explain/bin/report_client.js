// report_client.js — 説明レポートのページの中で動く部分（report.mjs が組み立て時にページへ埋め込む）
// 人と一緒にレポートを育てる（2026-11-23 人の指示）:
//   ・カードを ⋮⋮ でつかんで動かす。離すと他のカードは自動で詰め直す
//   ・カードにメモを書く（✎）。本文の一部を選ぶと「赤ペン（AI に聞く）」が出る
//   ・空いた所をダブルクリック（か左の「＋ カードを足す」）で、自分のメモのカードを足す
//   ・図のあるカードの ▶ で、箱が順に光りながら読み上げる（台本の anim）
//   ・文をダブルクリックで直す（直した所は ✎。「元の文 → 直した文」で AI に届き、台本に入る）／カードの「✦ AI に直させる」で、その部分だけ AI に頼む
//   ・並び・メモ・質問・足したカードは、この端末に残り（localStorage）、「AI に送る」でまとめて AI へ届く
(() => {
  const META = JSON.parse(document.getElementById('report-meta').textContent);
  const ID = META.id, TITLE = META.title;
  const t0 = Date.now();
  const $ = (s) => document.querySelector(s);
  const grid = $('.grid');
  const STORE = 'tazuna-report:' + ID;
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
  const st = Object.assign({ order: null, memos: {}, asks: [], moved: false, added: [], edits: {}, regen: {}, sent: {} }, load());
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(st)); } catch { /* 保存できない端末でも動く */ } tray(); };
  const cardsAll = () => [...grid.querySelectorAll('.card[data-key]')];
  const tail = [...grid.children].filter((c) => !c.dataset.key); // 評価・詳しく は最後のまま
  const title = (c) => (c.dataset?.key === 'overview:0' ? '概要' : (c.querySelector('h3')?.textContent || '').trim());

  // ---- 隙間なく詰める: 格子の行を 4px にして、カードの高さだけ行を使う（左から右へ読む順は変えない）----
  const pack = () => { const gap = 10, row = 4, y = scrollY; for (const c of [...grid.children]) { const v = 'span ' + Math.ceil((c.getBoundingClientRect().height + gap) / row); if (c.style.gridRowEnd !== v) c.style.gridRowEnd = v; } if (scrollY !== y) scrollTo(scrollX, y); };
  addEventListener('resize', pack); addEventListener('load', pack);
  grid.querySelectorAll('img').forEach((im) => im.addEventListener('load', pack)); // 遅れて読む画像（loading=lazy）が来たら詰め直す（来る前の高さで格子が止まり、カードの下が切れていた）
  [...grid.children].forEach((c) => c.addEventListener('toggle', pack));
  if ('ResizeObserver' in window) { const ro = new ResizeObserver(() => { clearTimeout(ro.t); ro.t = setTimeout(pack, 50); }); [...grid.children].forEach((c) => ro.observe(c)); }

  // ---- 根拠と図の説明を開く・閉じる（既定はタイトル＋図だけ。2026-12-08 人）----
  const setOpen = (c, on) => { c.classList.toggle('open', on); const b = c.querySelector('.more'); if (b) b.setAttribute('aria-expanded', String(on)); };
  grid.addEventListener('click', (e) => { const b = e.target.closest('.more'); if (!b) return; const c = b.closest('.card'); setOpen(c, !c.classList.contains('open')); pack(); });
  const oa = $('#openall'); if (oa) oa.addEventListener('click', () => { const on = oa.textContent === 'すべて開く'; cardsAll().forEach((c) => c.querySelector('.more') && setOpen(c, on)); oa.textContent = on ? 'すべて閉じる' : 'すべて開く'; pack(); });

  // ---- 自分で足したカード（題とメモをその場で書く）----
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const makeMine = (m) => {
    const a = document.createElement('article'); a.className = 'card mine'; a.dataset.key = m.key; a.dataset.sec = 'mine';
    a.innerHTML = '<div class="chip"><button class="grip" type="button" title="つかんで動かす">⋮⋮</button>メモ</div><h3 class="ed" contenteditable="true">' + esc(m.title || '') + '</h3><p class="ed" contenteditable="true">' + esc(m.text || '') + '</p><ul class="asks" hidden></ul><button class="del" type="button" title="このカードを消す">×</button><button class="pen" type="button" title="メモ">✎</button><textarea class="pennote" placeholder="メモ（AI に送ると、レポートに反映します）" hidden></textarea>';
    const sync = () => { const it = st.added.find((x) => x.key === m.key); if (!it) return; it.title = a.querySelector('h3').textContent.trim(); it.text = a.querySelector('p').innerText.trim(); save(); };
    a.querySelectorAll('.ed').forEach((e) => { e.addEventListener('input', () => { sync(); pack(); }); e.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && e.tagName === 'H3') { ev.preventDefault(); a.querySelector('p').focus(); } }); });
    a.querySelector('.del').onclick = () => { st.added = st.added.filter((x) => x.key !== m.key); st.asks = st.asks.filter((x) => x.key !== m.key); delete st.memos[m.key]; a.remove(); st.order = cardsAll().map((x) => x.dataset.key); save(); pack(); };
    if ('ResizeObserver' in window) new ResizeObserver(() => pack()).observe(a);
    return a;
  };
  for (const m of st.added) grid.insertBefore(makeMine(m), tail[0] || null);

  // ---- 並び: 前に動かした並びを戻す ----
  if (Array.isArray(st.order)) {
    const by = Object.fromEntries(cardsAll().map((c) => [c.dataset.key, c]));
    const keys = [...st.order.filter((k) => by[k]), ...Object.keys(by).filter((k) => !st.order.includes(k))];
    for (const k of keys) grid.insertBefore(by[k], tail[0] || null);
  }

  // ---- 文を直す（ダブルクリック。1 回押しは文を選んで赤ペンに使うので、直すのはダブルクリックだけ）----
  const inl = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const eeAll = () => [...grid.querySelectorAll('.ee[data-p]')];
  const showEE = (el, text) => { el.innerHTML = inl(text); el.classList.toggle('edited', text !== el.dataset.src); };
  // 送り済みで、まだ台本が作り直されていない直しを戻す（元の文がいまのページと同じときだけ）
  for (const el of eeAll()) { const e = st.sent[el.dataset.p]; if (e) { if (e.from === el.dataset.src) showEE(el, e.to); else delete st.sent[el.dataset.p]; } }
  for (const el of eeAll()) { const e = st.edits[el.dataset.p]; if (e && e.from === el.dataset.src) showEE(el, e.to); else if (e) delete st.edits[el.dataset.p]; }
  const curText = (el) => (st.edits[el.dataset.p] || st.sent[el.dataset.p] || { to: el.dataset.src }).to;
  grid.addEventListener('dblclick', (ev) => {
    const el = ev.target.closest && ev.target.closest('.ee[data-p]'); if (!el || el.classList.contains('editing')) return;
    ev.preventDefault(); const was = curText(el);
    el.classList.add('editing'); el.textContent = was; el.contentEditable = 'plaintext-only'; if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'; el.focus();
    const done = (keep) => {
      el.removeEventListener('blur', onBlur); el.removeEventListener('keydown', onKey);
      const v = keep ? el.textContent.replace(/\s+/g, ' ').trim() : was; el.contentEditable = 'false'; el.classList.remove('editing');
      const p = el.dataset.p; const base = el.dataset.src; const val = v || was;
      if (val !== base) st.edits[p] = { from: base, to: val }; else { delete st.edits[p]; delete st.sent[p]; }
      if (st.sent[p] && st.sent[p].to === val) delete st.edits[p];
      showEE(el, val); save(); pack();
    };
    const onBlur = () => done(true);
    const onKey = (k) => { if (k.key === 'Enter') { k.preventDefault(); el.blur(); } else if (k.key === 'Escape') { k.preventDefault(); done(false); } };
    el.addEventListener('blur', onBlur); el.addEventListener('keydown', onKey);
  });

  // ---- 「この部分だけ AI に直させる」（カードごとの指示。AI に送ると、その部分を直す）----
  const bindRegen = (c) => {
    const b = c.querySelector('.regen'); const t = c.querySelector('.regennote'); if (!b || !t) return;
    if (st.regen[c.dataset.key]) { t.value = st.regen[c.dataset.key]; t.hidden = false; c.classList.add('regening'); }
    b.onclick = () => { t.hidden = !t.hidden; if (!t.hidden) t.focus(); pack(); };
    t.addEventListener('input', () => { const v = t.value.trim(); if (v) st.regen[c.dataset.key] = t.value; else delete st.regen[c.dataset.key]; c.classList.toggle('regening', !!v); save(); });
  };
  cardsAll().forEach(bindRegen);

  // ---- カードを動かす（⋮⋮ でつかむ。文を選ぶ操作とぶつからないよう、つかんだ時だけ draggable）----
  let dragging = null;
  const bindDrag = (c) => {
    const g = c.querySelector('.grip');
    g.addEventListener('mousedown', () => { c.draggable = true; });
    g.addEventListener('mouseup', () => { c.draggable = false; });
    c.addEventListener('dragstart', (e) => { dragging = c; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', c.dataset.key); } catch {} });
    c.addEventListener('dragend', () => { c.classList.remove('dragging'); c.draggable = false; dragging = null; st.order = cardsAll().map((x) => x.dataset.key); st.moved = true; save(); pack(); });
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

  // ---- メモ（カードごと）----
  const bindMemo = (c) => {
    const t = c.querySelector('.pennote'); const b = c.querySelector('.pen');
    if (st.memos[c.dataset.key]) { t.value = st.memos[c.dataset.key]; t.hidden = false; c.classList.add('noted'); }
    b.onclick = () => { t.hidden = !t.hidden; if (!t.hidden) t.focus(); pack(); };
    t.addEventListener('input', () => { const v = t.value.trim(); if (v) st.memos[c.dataset.key] = t.value; else delete st.memos[c.dataset.key]; c.classList.toggle('noted', !!v); save(); });
  };
  cardsAll().forEach(bindMemo);

  // ---- カードを足す: 空いた所をダブルクリック（そこに入る）か、左の「＋ カードを足す」（最後に入る）----
  const addAt = (ref) => {
    const n = 1 + st.added.reduce((a, x) => Math.max(a, Number(String(x.key).split(':')[1]) || 0), 0);
    const m = { key: 'mine:' + n, title: '', text: '' }; st.added.push(m);
    const a = makeMine(m); grid.insertBefore(a, ref || tail[0] || null); bindDrag(a); bindMemo(a);
    st.order = cardsAll().map((x) => x.dataset.key); save(); pack();
    a.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); a.querySelector('h3').focus();
  };
  grid.addEventListener('dblclick', (e) => {
    if (e.target !== grid && !e.target.classList.contains('addhint')) return;
    const x = e.clientX, y = e.clientY;
    const ref = cardsAll().find((c) => { const r = c.getBoundingClientRect(); return r.top > y || (r.top <= y && r.bottom >= y && r.left > x); });
    addAt(ref);
  });
  $('#addcard').onclick = () => addAt(null);

  // ---- 赤ペン（AI に聞く）: 本文の一部を選ぶとボタンが出る ----
  const askBtn = $('#askbtn'); const box = $('#askbox');
  let pending = null;
  const renderAsks = () => {
    for (const c of cardsAll()) {
      const ul = c.querySelector('.asks'); const mine = st.asks.map((a, i) => [a, i]).filter(([a]) => a.key === c.dataset.key);
      ul.innerHTML = ''; ul.hidden = !mine.length;
      for (const [a, i] of mine) {
        const li = document.createElement('li');
        const q = document.createElement('q'); q.textContent = a.quote;
        const s = document.createElement('span'); s.textContent = a.q || '（ここが分からない）';
        const x = document.createElement('button'); x.type = 'button'; x.className = 'x'; x.title = '消す'; x.textContent = '×';
        x.onclick = () => { st.asks.splice(i, 1); save(); renderAsks(); pack(); };
        li.append(q, s, x); ul.append(li);
      }
    }
    pack();
  };
  document.addEventListener('mouseup', (e) => {
    if (e.target.closest('#askbox,#askbtn,textarea,.grip,button,.editing')) return;
    setTimeout(() => {
      const sel = getSelection(); const text = String(sel || '').trim();
      const card = sel.rangeCount && sel.getRangeAt(0).commonAncestorContainer.parentElement?.closest('.card[data-key]');
      if (!text || !card) { askBtn.hidden = true; return; }
      const r = sel.getRangeAt(0).getBoundingClientRect();
      pending = { key: card.dataset.key, quote: text.slice(0, 200) };
      askBtn.style.left = Math.min(innerWidth - 170, r.left + scrollX) + 'px'; askBtn.style.top = (r.bottom + scrollY + 6) + 'px'; askBtn.hidden = false;
    }, 0);
  });
  askBtn.onclick = () => {
    askBtn.hidden = true; if (!pending) return;
    box.querySelector('q').textContent = pending.quote; const ta = box.querySelector('textarea'); ta.value = '';
    box.style.left = askBtn.style.left; box.style.top = askBtn.style.top; box.hidden = false; ta.focus();
  };
  box.querySelector('[data-a=save]').onclick = () => { if (pending) { st.asks.push({ ...pending, q: box.querySelector('textarea').value.trim() }); pending = null; save(); renderAsks(); } box.hidden = true; getSelection().removeAllRanges(); };
  box.querySelector('[data-a=cancel]').onclick = () => { box.hidden = true; pending = null; };
  renderAsks();

  // ---- AI に送る（並び・メモ・質問をまとめて 1 通）----
  const mineOk = () => st.added.filter((m) => (m.title || m.text || '').trim());
  const count = () => Object.keys(st.edits).length + Object.keys(st.regen).length + st.asks.length + Object.keys(st.memos).length + mineOk().length + (st.moved ? 1 : 0);
  function tray() { const n = count(); $('#tray').hidden = !n; $('#tray .n').textContent = n; }
  // 送る: 受け口（window.lifeReply）があれば送り、届いたことと届け先をはっきり出す。送れなかったときだけコピーに切り替え、
  // 「送れなかった」を消さずに残す（2026-11-30: 送れていたのに「コピーしました…貼って」と出て 6 回押された）。押した後 10 秒は押せない
  const deliver = async (text, kind, msgEl, btn) => {
    if (btn) { btn.disabled = true; setTimeout(() => { btn.disabled = false; }, 10000); }
    msgEl.style.color = ''; let failed = '';
    if (window.lifeReply && window.lifeReply.send) {
      msgEl.textContent = '送っています…';
      try { await window.lifeReply.send(text, { kind, filename: kind + '_' + ID + '.md', done: '送りました' }); msgEl.textContent = '送りました。貼り直しは要りません。数分で担当の AI に届き、レポートを直します。'; return true; } catch (e) { failed = String((e && e.message) || '通信'); }
    }
    const head = failed ? '送れませんでした（' + failed + '）。' : '';
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; msgEl.textContent = head + 'コピーしたので、AI との会話に貼ってください。'; } catch { msgEl.textContent = head + '下の文を AI との会話に貼ってください: ' + text; }
    if (failed) msgEl.style.color = '#b42318';
    return copied && !failed; // 送れなかったときは並び・メモを消さずに残す（もう一度送れる）
  };
  $('#tray button').onclick = async () => {
    const by = Object.fromEntries(cardsAll().map((c) => [c.dataset.key, c]));
    const lines = ['---', 'explain: ' + ID, 'kind: explain-edit', '---', '', '# レポートへの赤ペン: ' + TITLE, ''];
    if (st.moved) lines.push('## 並び', ...cardsAll().map((c) => '- ' + c.dataset.key + ' ' + title(c)), '');
    const eds = Object.entries(st.edits);
    if (eds.length) lines.push('## 直し', ...eds.map(([p, e]) => '- ' + JSON.stringify({ p, from: e.from, to: e.to })), '');
    const rg = Object.entries(st.regen).filter(([, v]) => v.trim());
    if (rg.length) lines.push('## AI に直させる', ...rg.map(([k, v]) => '- [' + k + ' ' + title(by[k] || { querySelector: () => null }) + '] ' + v.trim().replace(/\s+/g, ' ')), '');
    if (st.asks.length) lines.push('## 質問', ...st.asks.map((a) => '- [' + a.key + ' ' + title(by[a.key] || { querySelector: () => null }) + '] 「' + a.quote.replace(/\s+/g, ' ') + '」 ' + (a.q || 'ここが分からない').replace(/\s+/g, ' ')), '');
    const order = cardsAll().map((c) => c.dataset.key);
    const mine = mineOk();
    if (mine.length) lines.push('## 新しいカード', ...mine.map((m) => { const i = order.indexOf(m.key); const prev = order.slice(0, i).reverse().find((k) => !k.startsWith('mine:')) || '-'; return '- [' + m.key + ' after:' + prev + '] ' + (m.title || '（題なし）').replace(/\s+/g, ' ') + ' — ' + (m.text || '').replace(/\s+/g, ' '); }), '');
    const ms = Object.entries(st.memos).filter(([, v]) => v.trim());
    if (ms.length) lines.push('## メモ', ...ms.map(([k, v]) => '- [' + k + ' ' + title(by[k] || { querySelector: () => null }) + '] ' + v.trim().replace(/\s+/g, ' ')), '');
    const ok = await deliver(lines.join('\n'), 'explain-edit', $('#tray .msg'), $('#tray button'));
    if (ok) { Object.assign(st.sent, st.edits); st.edits = {}; st.regen = {}; for (const c of cardsAll()) { const rt = c.querySelector('.regennote'); if (rt) { rt.value = ''; rt.hidden = true; c.classList.remove('regening'); } } st.asks = []; st.memos = {}; st.moved = false; for (const m of st.added) grid.querySelector('[data-key="' + m.key + '"]')?.remove(); st.added = []; st.order = cardsAll().map((x) => x.dataset.key); save(); renderAsks(); for (const c of cardsAll()) { const t = c.querySelector('.pennote'); t.value = ''; t.hidden = true; c.classList.remove('noted'); } pack(); }
  };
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
  tray(); pack();

  // ---- カードの中のアニメ: 図の箱を順に光らせながら読み上げる ----
  const voice = () => { try { const vs = (speechSynthesis.getVoices() || []).filter((v) => /^ja/i.test(v.lang)); const sc = (v) => (/Natural|Neural|Online/.test(v.name) ? 3 : /Google/.test(v.name) ? 2 : /Enhanced|Premium/.test(v.name) ? 1 : 0); return vs.sort((a, b) => sc(b) - sc(a))[0] || null; } catch { return null; } };
  let playing = null;
  const stopAnim = () => { if (!playing) return; playing.token++; const { fig, btn, say } = playing; fig.classList.remove('anim-on'); fig.querySelectorAll('.lit').forEach((g) => g.classList.remove('lit')); btn.textContent = '▶ 読み上げて見る'; btn.classList.remove('on'); say.textContent = ''; try { speechSynthesis.cancel(); } catch {} playing = null; };
  for (const fig of document.querySelectorAll('figure[data-anim]')) {
    const steps = JSON.parse(fig.dataset.anim); const bar = fig.nextElementSibling; const btn = bar.querySelector('.play'); const say = bar.querySelector('.saying');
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
  $('#send').onclick = async () => {
    const r = document.querySelector('input[name=r]:checked').value;
    const text = ['---', 'explain: ' + ID, 'kind: explain', '---', '', '# 説明の評価: ' + TITLE, '', 'rating: ' + r, 'stage: ' + ($('#rstage').value || '-'), 'heard: -', 'seconds: ' + Math.round((Date.now() - t0) / 1000), '', '## 赤ペン', '- なし', '', '## ひとこと', $('#rnote').value.trim() || 'なし'].join('\n');
    await deliver(text, 'explain', $('#msg'), $('#send'));
  };
})();
