// 見た目の検査: 発表ビュー（present.html）を実際に描いて、はみ出し・重なり・空きすぎを測る。
// 使い方: node check_layout.mjs <present.html> [--json]
// build.py の警告（文字数・項目数など）は deck.json だけで決まる。こちらは描いた結果でしか分からないものを見る。
// 出す警告（どれも止めない）:
//   W_OVERFLOW  文字が箱からはみ出している／要素がスライドの外へ出ている／描いた表（部品）が図の箱に入りきっていない
//   W_OVERLAP   文字や図が別の要素と重なっている（親子は除く）
//   W_EMPTY     本体の縦の使い方が 60% 未満（空きが 40% を超える）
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
const EMPTY_MAX = Number(process.env.TAZUNA_EMPTY_MAX || 0.4);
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
