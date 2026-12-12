// 回帰チェック（regress.py）の撮影: 発表ビューを 1 枚ずつ PNG にする。
// 使い方: node regress_shot.mjs <present.html> <出力フォルダ> <枚数>
// 操作の部品（編集の道具・HUD・ナビ・端の ◁ ▷・付箋の印）は隠す（スライドの中身だけを比べる）。
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Playwright の探し方は tests/page_edit_smoke.mjs と同じ（ローカル → 環境変数 → 全体の node_modules）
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

const [,, file, out, count] = process.argv;
const chromium = await loadChromium();
if (!chromium) { console.error('regress_shot: Playwright が見つかりません（PLAYWRIGHT_NODE_MODULES で場所を指定）'); process.exit(2); }
const browser = await chromium.launch().catch(() => chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium' }));
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const url = pathToFileURL(file).href;
for (let n = 1; n <= Number(count); n++) {
  await page.goto(`${url}#${n}`);
  await page.addStyleTag({ content: ".tz-ui,.hud,nav,.tz-edge,.tz-pin,.tz-overlay{display:none!important}" });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${out}/${String(n).padStart(2, '0')}.png` });
}
await browser.close();
