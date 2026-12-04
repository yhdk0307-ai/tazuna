#!/usr/bin/env node
// build.mjs — 計画（plan.json）を、ブラウザで直接開ける HTML 1 枚にする（tazuna-gate）。
//   node .claude/skills/tazuna-gate/bin/build.mjs <plan.json> [-o <out.html>] [--check]
// - runtime/gate.css・gate.js と、figure.src の画像（png/jpg/svg/webp）を埋め込む。figure.link（動かせる図）はリンクのまま
// - 書く前に検査する。誤りがあれば書かずに止める。注意は出すが書く
// - --check は検査だけ（書かない）
// 依存ゼロ（Node 18+ の標準モジュールのみ）。外部通信なし。

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME = resolve(HERE, '../runtime');
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif' };

// 計画を検査する。{ errors, warnings }
export function lint(plan, baseDir = '.') {
  const errors = [], warnings = [];
  if (!plan || typeof plan.title !== 'string' || !plan.title.trim()) errors.push('title がありません');
  if (!Array.isArray(plan.items) || !plan.items.length) errors.push('items が空です');
  const ids = new Set();
  let asks = 0, figures = 0;
  const walk = (items, prefix, depth) => (items || []).forEach((it, i) => {
    const num = prefix ? `${prefix}.${i + 1}` : String(i + 1);
    if (!it.claim || !String(it.claim).trim()) errors.push(`${num}: claim がありません`);
    else if (String(it.claim).length > 60) warnings.push(`${num}: claim が長い（${String(it.claim).length} 字。40 字目安）`);
    if (depth > 3) errors.push(`${num}: 入れ子は 3 段までです`);
    if ((it.items || []).length > 5) warnings.push(`${num}: 子が ${it.items.length} 個（5 個まで目安）`);
    if (it.figure) {
      figures++;
      if (!it.figure.src) errors.push(`${num}: figure.src がありません`);
      else if (!/^data:/.test(it.figure.src) && !existsSync(resolve(baseDir, it.figure.src))) errors.push(`${num}: 画像が見つかりません ${it.figure.src}`);
    }
    if (it.ask) {
      asks++;
      const a = it.ask;
      if (!a.id || !/^[A-Za-z0-9_-]+$/.test(a.id)) errors.push(`${num}: ask.id は英数字・_・- で書きます`);
      else if (ids.has(a.id)) errors.push(`${num}: ask.id「${a.id}」が重複しています`);
      else ids.add(a.id);
      if (!a.q) errors.push(`${num}: ask.q（問い）がありません`);
      const opts = a.options || [];
      if (opts.length < 2) errors.push(`${num}: 選択肢は 2 つ以上`);
      if (opts.filter((o) => o.recommended).length !== 1) errors.push(`${num}: 推奨（recommended: true）はちょうど 1 つ`);
      if (opts.some((o) => o.value === 'other')) errors.push(`${num}: value "other" は「その他」用に予約されています（自動で付きます）`);
      const vals = opts.map((o) => o.value);
      if (new Set(vals).size !== vals.length) errors.push(`${num}: 選択肢の value が重複しています`);
    }
    walk(it.items, num, depth + 1);
  });
  walk(plan.items, '', 1);
  if (asks > 5) warnings.push(`決めることが ${asks} 件（2〜5 件目安）`);
  if (!figures) warnings.push('図がありません（構成・流れ・依存のどれかを 1 枚載せる）');
  return { errors, warnings, asks, figures };
}

function inlineImages(plan, baseDir) {
  const walk = (items) => (items || []).forEach((it) => {
    if (it.figure && it.figure.src && !/^data:/.test(it.figure.src)) {
      const p = resolve(baseDir, it.figure.src);
      const mime = MIME[extname(p).toLowerCase()] || 'application/octet-stream';
      it.figure.src = `data:${mime};base64,${readFileSync(p).toString('base64')}`;
    }
    walk(it.items);
  });
  walk(plan.items);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function render(plan) {
  const css = readFileSync(resolve(RUNTIME, 'gate.css'), 'utf8');
  const js = readFileSync(resolve(RUNTIME, 'gate.js'), 'utf8');
  const data = JSON.stringify(plan).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(plan.title)}</title>
<style>${css}</style>
</head>
<body>
<script type="application/json" id="gate-plan">${data}</script>
<script>${js.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
}

export function main(argv = process.argv.slice(2)) {
  const src = argv.find((a, i) => !a.startsWith('-') && argv[i - 1] !== '-o');
  if (!src) { console.error('使い方: node build.mjs <plan.json> [-o <out.html>] [--check]'); return 2; }
  const oi = argv.indexOf('-o');
  const out = oi >= 0 ? argv[oi + 1] : src.replace(/\.json$/i, '') + '.html';
  let plan;
  try { plan = JSON.parse(readFileSync(src, 'utf8')); } catch (e) { console.error(`誤り: ${src} を JSON として読めません: ${e.message}`); return 2; }
  const baseDir = dirname(resolve(src));
  const r = lint(plan, baseDir);
  for (const w of r.warnings) console.log(`  ⚠ ${w}`);
  for (const e of r.errors) console.error(`  ✗ ${e}`);
  if (r.errors.length) { console.error(`止めました（誤り ${r.errors.length} 件・何も書いていません）`); return 1; }
  if (argv.includes('--check')) { console.log(`✓ 検査のみ（決めること ${r.asks} 件・図 ${r.figures} 枚）`); return 0; }
  inlineImages(plan, baseDir);
  writeFileSync(out, render(plan));
  console.log(`✓ ${out}（決めること ${r.asks} 件・図 ${r.figures} 枚・注意 ${r.warnings.length} 件）`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
