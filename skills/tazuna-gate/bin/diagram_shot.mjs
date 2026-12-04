#!/usr/bin/env node
// diagram_shot.mjs — 図（graph JSON）から、計画シートに載せる 2 つを作る（tazuna-gate）。
//   node .claude/skills/tazuna-gate/bin/diagram_shot.mjs <graph.json> <out 拡張子なし> [--w 1200] [--h 750]
//   → <out>.png           図の画像（2x・全体表示で撮る）。plan.json の figure.src に書く
//   → <out>.diagram.html  動かせる閲覧専用版（2D/2.5D/3D・ドラッグ）。figure.link に書く
// 図エンジンは tools/tazuna/engine/build.mjs（tazuna を入れた先）を探す。無ければ開発元の場所を探す。
// 画像には Playwright（Chromium）が要る。無ければ .diagram.html だけ作り、画像は手で撮る。

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const num = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args[i + 1]) : d; };
const [src, out] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!src || !out) { console.error('使い方: diagram_shot.mjs <graph.json> <out> [--w 1200] [--h 750]'); process.exit(2); }

// リポジトリの直下（.git のある所）を、いまの場所から上へ探す
let root = process.cwd();
while (!existsSync(resolve(root, '.git')) && dirname(root) !== root) root = dirname(root);
const engine = ['tools/tazuna/engine/build.mjs', 'tools/diagram_engine/build.mjs'].map((p) => resolve(root, p)).find(existsSync);
if (!engine) { console.error('誤り: 図エンジン（tools/tazuna/engine/build.mjs）が見つかりません。tazuna の install.mjs で入れてください'); process.exit(2); }

const html = resolve(out + '.diagram.html');
const png = resolve(out + '.png');
execFileSync('node', [engine, '--release', resolve(src), '-o', html], { stdio: ['ignore', 'ignore', 'inherit'] });
console.log(`✓ ${html}`);

async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch { /* ローカルに無い */ }
  try {
    const g = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    return (await import(pathToFileURL(resolve(g, 'playwright/index.mjs')).href)).chromium;
  } catch { return null; }
}

const chromium = await loadChromium();
if (!chromium) {
  console.log('・Playwright が無いので画像は作っていません。.diagram.html をブラウザで開き、全体表示にして撮ってください');
  process.exit(0);
}
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: num('--w', 1200), height: num('--h', 750) }, deviceScaleFactor: 2 });
await page.goto(pathToFileURL(html).href);
await page.waitForTimeout(2000);
await page.locator('button[title="全体表示"]').first().click().catch(() => {});
await page.waitForTimeout(800);
await page.screenshot({ path: png });
await browser.close();
console.log(`✓ ${png}`);
