// 見た目の検査: 発表ビュー（present.html）を実際に描いて、はみ出し・重なり・空きすぎを測る。
// 使い方: node check_layout.mjs <present.html> [--json]
// build.py の警告（文字数・項目数など）は deck.json だけで決まる。こちらは描いた結果でしか分からないものを見る。
// 出す警告（どれも止めない）:
//   W_OVERFLOW  文字が箱からはみ出している／要素がスライドの外へ出ている／描いた表（部品）が図の箱に入りきっていない
//   W_OVERLAP   文字や図が別の要素と重なっている（親子は除く）
//   W_EMPTY     本体の縦の使い方が 20% 未満（空きが 80% を超える）。空きそのものは悪くない（まとまって真ん中にあればよい）
// 空き・つり合い・配置（人が手で作った版と AI の版を頁ごとに測って決めた物差し。研究 depth_fit 12/18・PROCESS.md「見た目の決まり」）:
//   W_HEAD_GAP  章の名前 → 結論の文 → 本体 の空きが字 1 つぶん未満（結論の文が見出しに近すぎる・本体に食い込む）
//   W_LEADING   説明の行の間が狭い（行の高さ 1.5 未満）: 1 項目の中の行が詰まり、項目のまとまりが見えない
//   W_SPREAD    文字の列の中で、行と行の間が字 3 つぶんを超える（高さいっぱいに広げて埋めている。まとまりの中は詰め、間は空ける）
//   W_VBAL      中身のかたまりが上か下に寄っている（上の空きと下の空きの差が本体の 12% 超）
//   W_BOX_EMPTY 枠のある行（流れ図の段）で、文字が左に寄り右の 3 分の 1 以上が空いている
//   W_ORPHAN    結論の文の最後の行が 1 行目の 4 分の 1 未満（1〜2 語だけが次の行に落ちている）
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

async function loadChromium() {
  for (const spec of ['playwright-core', 'playwright']) {
    try { return (await import(spec)).chromium; } catch { /* 次へ */ }
  }
  const bases = [process.env.PLAYWRIGHT_NODE_MODULES, process.env.NODE_PATH, '/opt/node22/lib/node_modules/', '/opt/node-tools/node_modules/'];
  for (const base of bases.filter(Boolean).flatMap(b => b.split(':'))) {
    try {
      const req = createRequire(base.endsWith('/') ? base : base + '/');
      for (const spec of ['playwright-core', 'playwright']) { try { return req(spec).chromium; } catch { /* 次へ */ } }
    } catch { /* 次へ */ }
  }
  return null;
}

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const file = args.find(a => !a.startsWith('--'));
if (!file) { console.error('usage: node check_layout.mjs <present.html> [--json]'); process.exit(2); }
const chromium = await loadChromium();
if (!chromium) { console.error('check_layout: Playwright が見つかりません（PLAYWRIGHT_NODE_MODULES で場所を指定）'); process.exit(2); }
const browser = await chromium.launch().catch(() => chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' }));
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const url = pathToFileURL(file).href;
await page.goto(url);
const count = await page.evaluate(() => document.querySelectorAll('section.slide').length);
const EMPTY_MAX = Number(process.env.TAZUNA_EMPTY_MAX || 0.8);
const warnings = [];
for (let n = 1; n <= count; n++) {
  await page.goto(`${url}#${n}`);
  await page.addStyleTag({ content: '.tz-ui,.hud,nav{display:none!important}' });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(150);
  const found = await page.evaluate(({ n, EMPTY_MAX }) => {
    const out = [];
    const slide = document.querySelectorAll('section.slide')[n - 1];
    if (!slide) return out;
    const sr = slide.getBoundingClientRect();
    const tag = el => el.closest('[data-id]')?.dataset.id || '';
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden'; };
    // はみ出し: 文字の箱の中身が箱より大きい・スライドの外へ出ている
    for (const el of slide.querySelectorAll('.s-title, .pts li, .cc h3, .c-call, .fig figcaption, .s-sec')) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) {
        out.push({ code: 'W_OVERFLOW', id: tag(el), msg: `文字が箱からはみ出しています（${el.textContent.trim().slice(0, 20)}…）` });
      } else if (r.left < sr.left - 1 || r.right > sr.right + 1 || r.top < sr.top - 1 || r.bottom > sr.bottom + 1) {
        out.push({ code: 'W_OVERFLOW', id: tag(el), msg: `スライドの外へ出ています（${el.textContent.trim().slice(0, 20)}…）` });
      }
    }
    // 描いた表（部品: axis_table など）: 図の箱より中身が大きい＝下（上）が切れている。HTML は字を縮めて収めるが（part_draw.FIT_JS）、縮めても入らない分をここで拾う
    for (const pt of slide.querySelectorAll('.fig.has-part .pt')) {
      if (!visible(pt)) continue;
      const g = pt.querySelector('.pt-grid') || pt;
      const box = pt.closest('.fig-box').getBoundingClientRect();
      const cells = [...pt.querySelectorAll('.pt-c, .pt-h')];
      const top = Math.min(...cells.map(c => c.getBoundingClientRect().top), Infinity);
      const bottom = Math.max(...cells.map(c => c.getBoundingClientRect().bottom), -Infinity);
      if (g.scrollHeight > g.clientHeight + 2 || pt.scrollHeight > pt.clientHeight + 2 || (cells.length && (top < box.top - 2 || bottom > box.bottom + 2 || bottom > sr.bottom + 1))) {
        out.push({ code: 'W_OVERFLOW', id: tag(pt), msg: '表が図の箱に入りきらず、はみ出しています（行を減らすか、表を 2 枚に分ける）' });
      }
    }
    // 重なり: 葉の要素（文・図）どうし。親子・同じ図の中は除く
    const leaves = [...slide.querySelectorAll('.pts li, .cc h3, .c-call, .fig-box, .s-title')].filter(visible);
    for (let i = 0; i < leaves.length; i++) {
      for (let j = i + 1; j < leaves.length; j++) {
        const a = leaves[i], b = leaves[j];
        if (a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > 2 && h > 2) out.push({ code: 'W_OVERLAP', id: tag(a), msg: `「${a.textContent.trim().slice(0, 12) || '図'}」と「${b.textContent.trim().slice(0, 12) || '図'}」が重なっています` });
      }
    }
    // 空きすぎ: 本体（タイトルの下）の縦のうち、中身がある範囲の割合
    const body = slide.querySelector('.s-body');
    if (body && !slide.matches('.L-cover, .L-section, .L-message')) {
      // 本体の枠 = タイトルの罫線の下から、スライドの下の余白まで（.s-body は中身に合わせて縮むことがあるので使わない）
      const inner = slide.querySelector('.in'), title = slide.querySelector('.s-title');
      const ir = inner.getBoundingClientRect(), pad = parseFloat(getComputedStyle(inner).paddingBottom) || 0;
      const t0 = title ? title.getBoundingClientRect().bottom : body.getBoundingClientRect().top;
      const br = { top: t0, bottom: ir.bottom - pad, height: ir.bottom - pad - t0 };
      // 描いた部品（表・グラフなど）は枠ではなく中身の高さで測る（枠いっぱいでも中身が上下に寄っていれば空き）
      const kids = [...body.querySelectorAll('.pts li, .cc h3, .c-call, .fig:not(.has-part) .fig-box, .fig.has-part .pt > *, .c-step, .c-num')].filter(visible);
      if (kids.length && br.height > 0) {
        const top = Math.min(...kids.map(k => k.getBoundingClientRect().top));
        const bottom = Math.max(...kids.map(k => k.getBoundingClientRect().bottom));
        const empty = 1 - Math.max(0, Math.min(bottom, br.bottom) - Math.max(top, br.top)) / br.height;
        if (empty > EMPTY_MAX) out.push({ code: 'W_EMPTY', id: slide.dataset.id || tag(body), msg: `本体の縦の ${Math.round(empty * 100)}% が空いています（${Math.round(EMPTY_MAX * 100)}% まで）` });
      }
    }
    // ── 空き・つり合い・配置 ──
    const K = 1280 / sr.width;   // 幅 1280px に直した値で測る
    const linesOf = el => { const rows = []; const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let t;   // 文字だけの行（字の箱の縦の真ん中が重なるものを 1 行に）
      const rects = []; while ((t = tw.nextNode())) { if (!t.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(t); rects.push(...rg.getClientRects()); }
      for (const q of rects) { if (q.width < 2 || q.height < 2) continue; const c = (q.top + q.bottom) / 2;
        const m = rows.find(r => c > r.top && c < r.bottom); if (m) { m.left = Math.min(m.left, q.left); m.right = Math.max(m.right, q.right); m.bottom = Math.max(m.bottom, q.bottom); } else rows.push({ left: q.left, right: q.right, top: q.top, bottom: q.bottom }); }
      return rows.sort((a, b) => a.top - b.top); };
    const fsOf = el => parseFloat(getComputedStyle(el).fontSize);
    const sec = slide.querySelector('.s-sec'), title = slide.querySelector('.s-title');
    const content = slide.matches('.L-cover, .L-section, .L-message') ? null : slide.querySelector('.s-body');
    if (sec && title && visible(sec) && visible(title) && content) {
      const sl = linesOf(sec), tl = linesOf(title);
      const bodyTops = [...content.querySelectorAll('li, .lc-h, .pt-h, .pt-c, .fl, img, .fig-box, h3')].filter(visible).map(e => e.getBoundingClientRect().top);
      if (sl.length && tl.length && bodyTops.length) {
        const g1 = tl[0].top - sl[sl.length - 1].bottom, g2 = Math.min(...bodyTops) - tl[tl.length - 1].bottom;
        if (g1 < fsOf(title) * 0.8) out.push({ code: 'W_HEAD_GAP', id: tag(title), msg: `章の名前と結論の文の間が ${Math.round(g1 * K)}px（${Math.round(fsOf(title) * 0.8 * K)}px 以上）。結論の文が見出しに近すぎる` });
        if (g2 < fsOf(title) * 0.75) out.push({ code: 'W_HEAD_GAP', id: tag(title), msg: `結論の文と本体の間が ${Math.round(g2 * K)}px（${Math.round(fsOf(title) * 0.75 * K)}px 以上）。本体が結論の文に食い込む` });
      }
      if (tl.length > 1 && (tl[tl.length - 1].right - tl[tl.length - 1].left) < 0.25 * (tl[0].right - tl[0].left))
        out.push({ code: 'W_ORPHAN', id: tag(title), msg: '結論の文の最後の行に 1〜2 語だけが落ちています（言い回しを詰めるか、2 行の長さをそろえる）' });
    }
    if (content) {
      // 行の間（1 項目の中）
      for (const li of content.querySelectorAll('.pts li')) {
        if (!visible(li) || li.closest('.side') || li.matches('.ld') || li.querySelector('.mth-f, img, svg')) continue;
        const ls = linesOf(li); if (ls.length < 2) continue;
        const pitch = (ls[ls.length - 1].top - ls[0].top) / (ls.length - 1), f = fsOf(li);
        if (pitch / f < 1.5) { out.push({ code: 'W_LEADING', id: tag(li), msg: `説明の行の高さが ${(pitch / f).toFixed(2)}（1.5 以上・既定 1.6）。1 項目の中が詰まりまとまりが見えない` }); break; }
      }
      // 広げすぎ: 文字の列ごとに、上下に続く行の間（表・流れ図の段は除く）
      const rows = [];
      for (const el of content.querySelectorAll('li, .lc-h, p, h3, .ld-h, .ld-b')) {
        if (!visible(el) || el.closest('.pt-three, .pt-flow_steps, .pt-grid:not(.lc-row), table') || el.querySelector('li')) continue;
        for (const r of linesOf(el)) rows.push({ ...r, f: fsOf(el) });
      }
      const cols = [];
      for (const r of rows) { let c = cols.find(c => Math.abs(c.x - r.left) < 25); if (!c) { c = { x: r.left, rs: [] }; cols.push(c); } c.rs.push(r); }
      let worst = 0;
      for (const c of cols) { c.rs.sort((a, b) => a.top - b.top); for (let i = 1; i < c.rs.length; i++) { const g = (c.rs[i].top - c.rs[i - 1].bottom) / c.rs[i].f; if (g < 20) worst = Math.max(worst, g); } }
      if (worst > 3) out.push({ code: 'W_SPREAD', id: slide.dataset.id || tag(content), msg: `文字の行の間が最大で字 ${worst.toFixed(1)} つぶん（3 まで）。高さいっぱいに広げず、まとまりで詰めて真ん中に置く` });
      // 上下の寄り
      const inner = slide.querySelector('.in'), tt = slide.querySelector('.s-title');
      const ir = inner.getBoundingClientRect(), pad = parseFloat(getComputedStyle(inner).paddingBottom) || 0;
      const top0 = tt ? tt.getBoundingClientRect().bottom : content.getBoundingClientRect().top, bot0 = ir.bottom - pad;
      const kids = [...content.querySelectorAll('.pts li, .lc li, .lc-h, .fl, .pt-c, .pt-h, .fig:not(.has-part) .fig-box img, .fig:not(.has-part) .fig-box, .fig:not(.has-part) > .fig-h, .fig:has(.pt-c, .pt-h) > .fig-h, h3, .c-call')].filter(visible);
      if (kids.length && bot0 > top0) {
        const kt = Math.min(...kids.map(k => k.getBoundingClientRect().top)), kb = Math.max(...kids.map(k => k.getBoundingClientRect().bottom));
        const avail = bot0 - top0, above = kt - top0, below = bot0 - kb;
        if ((kb - kt) / avail < 0.85 && Math.abs(below - above) / avail > 0.12)
          out.push({ code: 'W_VBAL', id: slide.dataset.id || tag(content), msg: `中身のかたまりが${below > above ? '上' : '下'}に寄っています（上の空き ${Math.round(above / avail * 100)}%・下の空き ${Math.round(below / avail * 100)}%）` });
      }
      // 枠のある行の右の空き
      const fls = [...content.querySelectorAll('.fl')].filter(visible);
      if (fls.length) {
        const re = fls.map(b => { const r = b.getBoundingClientRect(); const right = Math.max(...[...b.children].flatMap(c => linesOf(c).map(l => l.right)), r.left); return (r.right - right) / r.width; });
        const m = re.reduce((a, b) => a + b, 0) / re.length;
        if (m > 0.33) out.push({ code: 'W_BOX_EMPTY', id: tag(fls[0]), msg: `流れ図の段の右の ${Math.round(m * 100)}% が空いています（補足の列を段の真ん中あたりから始める）` });
      }
    }
    return out;
  }, { n, EMPTY_MAX });
  for (const w of found) warnings.push({ slide: n, ...w });
}
await browser.close();
if (asJson) {
  console.log(JSON.stringify(warnings, null, 1));
} else {
  for (const w of warnings) console.log(`警告 [確認] ${w.code} [${w.id}] (${w.slide} 枚目) ${w.msg}`);
  console.log(`見た目の検査: ${count} 枚・警告 ${warnings.length} 件`);
}
