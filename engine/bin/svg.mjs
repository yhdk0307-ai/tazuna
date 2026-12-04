#!/usr/bin/env node
// svg.mjs — §149 ブラウザなしで図の絵（SVG）を書き出す
//
// 使い方:
//   node bin/svg.mjs <graph.json> [-o out.svg] [--view <図の id>] [--pad 16] [--font 15] [--columns 4] [--width 390]
//   --font: 箱の名前の字の大きさ px（線の名前・2 行目も比例して変わる）
//   --columns: 工程線（layout.algorithm: "process"）で 1 行に並べる数（all ＝ 折り返さず 1 行）。--width: 工程線の全体の幅（列の幅＝幅÷数。携帯に合わせるとき）。シーケンス図（§152）では場面の見出しを繰り返す幅
//   -o が無ければ標準出力へ。図が複数あるときは --view で選ぶ（省略＝最初の図）。
// 出力は外部を読まない SVG 1 個。HTML にそのまま埋められる（明・暗の両方の色を持つ）。

import { readFileSync, writeFileSync } from 'node:fs';
import { renderSvg } from './lib/render_svg.mjs';

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const flags = ['-o', '--view', '--pad', '--font', '--columns', '--width'];
const num = k => (opt(k) !== undefined ? Number(opt(k)) : undefined);
const file = args.find((a, i) => !a.startsWith('-') && !flags.includes(args[i - 1]));
if (!file) { console.error('usage: node bin/svg.mjs <graph.json> [-o out.svg] [--view <id>] [--pad 16] [--font 15] [--columns 4] [--width 390]'); process.exit(2); }
try {
  const svg = renderSvg(JSON.parse(readFileSync(file, 'utf8')), { view: opt('--view'), pad: num('--pad'), font: num('--font'), columns: opt('--columns') === 'all' ? 'all' : num('--columns'), width: num('--width') });
  const out = opt('-o');
  if (out) { writeFileSync(out, svg + '\n'); console.error(`✓ ${out}（${Math.round(svg.length / 1024)} KB）`); } else process.stdout.write(svg + '\n');
} catch (e) { console.error(`誤り: ${e.message}`); process.exit(1); }
