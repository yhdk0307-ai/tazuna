#!/usr/bin/env node
// describe.mjs — 図を**テキストに写す**（GRAPH_CONTRACT.md §19）
//
// 使い方:
//   node bin/describe.mjs <graph.json> [--view <id>] [--all]
//
// なぜ要るか:
//   このツールを AI と一緒に育てるとき、AI（Claude）は JSON は読めるが**描かれた絵は見えない**。
//   絵を送る手もあるが、実測するとそれは有効ではなかった —
//   2026-09-19 に見つけた不具合は全部「測って」見つけたもので、見て気づいたものは 1 つも無い:
//     ・2.5D のラベル重なり 48 件 … bbox を計算して発見（2.5px の接触は目視で絶対に見つからない）
//     ・「開く」が必ず 404 … URL を組み立てて叩いて発見
//     ・overlay の幽霊ノード 5 件 … 型なしノードを数えて発見
//   だから**まず測れる形（テキスト）**を作る。これは差分が取れ、CI で回帰にでき、
//   チャットへそのまま貼れる。画像は「読みやすいか」を判断するときに別途足せばよい。
//
// 出力の性質:
//   ・**位置を含めない**。自動レイアウトは文字サイズや窓幅で動くので、位置を入れると
//     「何も変わっていないのに差分が出る」ようになる。出すのは「何があり、どう繋がっているか」。
//   ・来歴（§18）を [自動] / [手描き] で明示する。
//   ・並びは決定的（id 順）＝ 2 回実行して同じ、再抽出しても中身が同じなら同じ。

import { readFileSync } from 'node:fs';
import process from 'node:process';
import { normalizeProject, originBreakdown, viewContentHash, ORIGIN_AUTHORED } from '../src/model.js';

function parseArgs(argv) {
  const args = { file: null, view: null, all: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--view') args.view = argv[++i];
    else if (a === '--all') args.all = true;
    else if (!args.file) args.file = a;
  }
  return args;
}

const endId = v => String(v ?? '').split(':')[0];

export function describeView(d) {
  const out = [];
  const b = originBreakdown(d);
  const meta = d.meta || {};
  out.push(`# ${meta.id}  «${meta.title || ''}»`);
  out.push(`  投影 ${meta.projection || 'flat'} ／ 箱 ${d.nodes.length} ・ 線 ${d.edges.length}`
    + ` ／ 来歴: 自動 ${b.extracted} ・ 手描き ${b.authored}`
    + (meta.generated ? ' ／ **宣言から自動生成（編集不可）**' : '')
    + (meta.forkedFrom ? ` ／ ${meta.forkedFrom} の複製` : ''));
  if (meta.caption) out.push(`  ${meta.caption}`);
  out.push(`  hash ${viewContentHash(d)}`);

  // 箱: レイヤごとにまとめる（層があるなら、それが図の骨格だから）
  const layers = (d.layers || []).map(l => l.id);
  const byLayer = new Map(layers.map(l => [l, []]));
  for (const n of [...d.nodes].sort((a, c) => (a.id < c.id ? -1 : a.id > c.id ? 1 : 0))) {
    const key = byLayer.has(n.layer) ? n.layer : layers[0];
    const mark = n.__origin === ORIGIN_AUTHORED ? '手描き' : '自動';
    const sub = n.sublabel ? ` (${n.sublabel})` : '';
    const link = n.link ? ' ↗' : '';
    (byLayer.get(key) || []).push(`    - [${mark}] ${n.id}  "${n.label ?? ''}"${sub}${link}`);
  }
  out.push('  箱:');
  for (const [lid, rows] of byLayer) {
    if (!rows.length) continue;
    const label = (d.layers.find(l => l.id === lid) || {}).label || lid;
    if (byLayer.size > 1) out.push(`   [${label}]`);
    out.push(...rows);
  }

  out.push('  線:');
  const rows = [...d.edges]
    .map(e => {
      const mark = e.__origin === ORIGIN_AUTHORED ? '手描き' : '自動';
      return `    - [${mark}] ${endId(e.from)} → ${endId(e.to)}`
        + (e.label ? `  "${e.label}"` : '') + (e.rel ? `  (${e.rel})` : '');
    })
    .sort();
  out.push(...(rows.length ? rows : ['    （この階層をまたぐ線は無い）']));
  return out.join('\n');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.error('usage: node bin/describe.mjs <graph.json> [--view <id>] [--all]');
    process.exit(2);
  }
  const proj = normalizeProject(JSON.parse(readFileSync(args.file, 'utf8')));
  const views = args.view
    ? proj.diagrams.filter(d => d.meta.id === args.view)
    : (args.all ? proj.diagrams : proj.diagrams.filter(d => !d.meta.id.startsWith('view~')));
  if (!views.length) {
    console.error(`図 '${args.view}' がありません。ある図: ${proj.diagrams.map(d => d.meta.id).join(', ')}`);
    process.exit(1);
  }
  console.log(`プロジェクト: ${proj.project.title}  （graph: ノード ${proj.graph.nodes.length} ・ エッジ ${proj.graph.edges.length}）\n`);
  console.log(views.map(describeView).join('\n\n'));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
