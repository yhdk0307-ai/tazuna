#!/usr/bin/env node
// figure_shots.mjs — build.py が書いた確認ビュー（review.html）から、部品の図（表・グラフなど）を PNG に撮る。Word に貼るため。
//
//   node tools/tazuna/docs/figure_shots.mjs <review.html> <書き出し先フォルダ> <図の id> [<図の id> …]
//
// 図ごとに <書き出し先>/<図の id>.png を書く（見つからない id は飛ばす）。標準出力に撮れた id を 1 行ずつ出す。
// 撮るのは HTML と同じ見た目（.fig-box の中だけ・2 倍）。描き方を真似しないので、発表ビューと同じになる。
// 要るもの: Node 18+ と playwright（または playwright-core）＋ Chromium。無ければ終了コード 3（build.py は枠だけ置く）。

import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [page, outDir, ...ids] = process.argv.slice(2);
if (!page || !outDir) {
  console.error('使い方: figure_shots.mjs <review.html> <書き出し先> <図の id> …');
  process.exit(2);
}

async function loadChromium() {
  for (const spec of ['playwright-core', 'playwright']) {
    try { return (await import(spec)).chromium; } catch {}
  }
  for (const base of ['/opt/node22/lib/node_modules/', process.env.NODE_PATH].filter(Boolean)) {
    const req = createRequire(base.endsWith('/') ? base : base + '/');
    for (const spec of ['playwright-core', 'playwright']) {
      try { return req(spec).chromium; } catch {}
    }
  }
  return null;
}

const chromium = await loadChromium();
if (!chromium) {
  console.error('playwright が見つかりません（npm i -g playwright し、npx playwright install chromium）');
  process.exit(3);
}
const exe = process.env.TAZUNA_CHROMIUM || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
let browser;
try {
  browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
} catch (e) {
  console.error('Chromium を起動できません: ' + e.message);
  process.exit(3);
}
mkdirSync(outDir, { recursive: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
const p = await ctx.newPage();
await p.goto(pathToFileURL(resolve(page)).href);
await p.evaluate(() => document.fonts && document.fonts.ready);
for (const id of ids) {
  const el = p.locator(`figure.fig[data-id="${id.replace(/"/g, '')}"] .fig-box`).first();
  if (!(await el.count())) continue;
  await el.scrollIntoViewIfNeeded();
  await el.screenshot({ path: join(outDir, `${id}.png`) });
  console.log(id);
}
await browser.close();
