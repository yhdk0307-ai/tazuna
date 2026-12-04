#!/usr/bin/env node
// text_size.mjs — §138 全体表示での字の大きさの検査
//
// 自動で置く図を、空きの形（既定 1:1・高さ 800px）で全体表示したときの「箱の名前（1 段目）」の
// 見かけの字の大きさ（字 px × 倍率）を測り、目標（既定 10px）を下回る図を一覧にする。
// 2 段目のキャプション（変数名・型など）・線の札は測らない。
// §145 手で置いた図も含め、箱どうしが重なっている図も一覧にする（--strict で終了コード 1）。
//
// 使い方:
//   node bin/text_size.mjs <project.json>... [--screen 1] [--height 800] [--min 10] [--strict]
//   --strict を付けると、下回る図があれば終了コード 1。

import { readFileSync } from 'node:fs';
import { setLayoutEngine, normalizeProject, diagramTextSize, boxOverlaps } from '../src/model.js';
import { layoutGraph, setLayoutScreen, getLayoutScreen } from '../src/layout_algos.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args[i + 1]) : d; };
const files = args.filter((a, i) => !a.startsWith('--') && !['--screen', '--height', '--min'].includes(args[i - 1]));
const screen = opt('--screen', 1), height = opt('--height', 800), min = opt('--min', 10);
if (!files.length) { console.error('usage: node bin/text_size.mjs <project.json>... [--screen 1] [--height 800] [--min 10] [--strict]'); process.exit(2); }

setLayoutEngine(layoutGraph);
setLayoutScreen(screen);
const rows = [], overlaps = [];
for (const f of files) {
  const proj = normalizeProject(JSON.parse(readFileSync(f, 'utf8')));
  for (const d of proj.diagrams) {
    const r = diagramTextSize(d, { screen: getLayoutScreen(), height });
    if (r) rows.push({ file: f.split('/').pop(), id: d.meta.id, ...r });
    const ov = boxOverlaps(d);
    if (ov.length) overlaps.push({ file: f.split('/').pop(), id: d.meta.id, ov });
  }
}
rows.sort((a, b) => a.px - b.px);
const low = rows.filter(r => r.px < min);
for (const r of rows) console.log(`${r.px < min ? '✗' : '✓'} ${r.px.toFixed(1).padStart(5)}px  ${r.id}  (${r.nodes} 箱・${r.w}×${r.h}・字 ${r.font}px × ${r.scale.toFixed(2)})  ${r.file}`);
console.log(`\n${rows.length - low.length}/${rows.length} が ${min}px 以上（空き ${getLayoutScreen()}:1・高さ ${height}px）`);
for (const o of overlaps) console.log(`✗ 重なり ${o.ov.length} 組  ${o.id}  (${o.ov.slice(0, 3).map(p => p.join(' × ')).join(', ')}${o.ov.length > 3 ? ' …' : ''})  ${o.file}`);
if (!overlaps.length) console.log('✓ 箱の重なりなし');
process.exit(args.includes('--strict') && (low.length || overlaps.length) ? 1 : 0);

