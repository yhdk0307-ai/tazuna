#!/usr/bin/env node
// icons_build.mjs — Tabler Icons (MIT) から厳選パックを取り込み src/icons_catalog.js を生成する
//
// 使い方:
//   1) npm pack @tabler/icons && tar -xzf tabler-icons-*.tgz -C <workdir>
//   2) node icons_build.mjs <workdir>/package/icons/outline
//
// 入力: icon_pack_selection.json（[alias, tabler名, カテゴリ, 日本語タグ...] の配列）
// 出力: src/icons_catalog.js（コミット対象の生成物。dist ビルドはこれを読むだけ）
// リストにあるのに SVG が見つからない名前は fail-fast で列挙する。

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const srcDir = process.argv[2];
if (!srcDir || !existsSync(srcDir)) {
  console.error('usage: node icons_build.mjs <path/to/tabler/package/icons/outline>');
  process.exit(1);
}

const selection = JSON.parse(readFileSync(join(ROOT, 'icon_pack_selection.json'), 'utf8'));
const version = detectVersion(srcDir);

// Tabler outline SVG は機械生成で構造が一定: 先頭に透明プレースホルダ path、以降 path/circle/rect/line。
function parseSVG(svg) {
  const prims = [];
  const tags = svg.match(/<(path|circle|rect|line)\b[^>]*\/>/g) || [];
  for (const tag of tags) {
    const attr = name => { const m = tag.match(new RegExp(`${name}="([^"]*)"`)); return m ? m[1] : null; };
    if (tag.startsWith('<path')) {
      if (attr('stroke') === 'none') continue; // 背景プレースホルダ
      prims.push(['p', attr('d')]);
    } else if (tag.startsWith('<circle')) {
      prims.push(['c', +attr('cx'), +attr('cy'), +attr('r')]);
    } else if (tag.startsWith('<rect')) {
      const rx = attr('rx');
      prims.push(rx ? ['r', +attr('x'), +attr('y'), +attr('width'), +attr('height'), +rx]
        : ['r', +attr('x'), +attr('y'), +attr('width'), +attr('height')]);
    } else if (tag.startsWith('<line')) {
      prims.push(['l', +attr('x1'), +attr('y1'), +attr('x2'), +attr('y2')]);
    }
  }
  return prims;
}

function detectVersion(dir) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, '../../package.json'), 'utf8'));
    return pkg.version || '?';
  } catch { return '?'; }
}

const missing = [], dup = new Set(), out = {};
for (const [alias, tabler, cat, ...jaTags] of selection) {
  if (out[alias]) { dup.add(alias); continue; }
  const file = join(srcDir, `${tabler}.svg`);
  if (!existsSync(file)) { missing.push(`${alias} → ${tabler}`); continue; }
  const prims = parseSVG(readFileSync(file, 'utf8'));
  if (!prims.length) { missing.push(`${alias} → ${tabler} (空)`); continue; }
  out[alias] = { prims, tags: [cat, ...jaTags], src: 't' };
}

if (dup.size) console.warn(`警告: alias 重複をスキップ: ${[...dup].join(', ')}`);
if (missing.length) {
  console.error(`エラー: ${missing.length} 件のアイコンが見つかりません:\n  ${missing.join('\n  ')}`);
  process.exit(1);
}

const body = Object.entries(out)
  .map(([k, v]) => `${JSON.stringify(k)}:{prims:${JSON.stringify(v.prims)},tags:${JSON.stringify(v.tags)}}`)
  .join(',\n');
const js = `// icons_catalog.js — icons_build.mjs による生成物。手編集しない。
// 出典: Tabler Icons v${version} (MIT License, © Paweł Kuna) https://tabler.io/icons
// 再生成: npm pack @tabler/icons → tar 展開 → node icons_build.mjs <展開先>/package/icons/outline

export const CATALOG = {
${body}
};
`;
writeFileSync(join(ROOT, 'src/icons_catalog.js'), js);
console.log(`src/icons_catalog.js: ${Object.keys(out).length} icons, ${(js.length / 1024).toFixed(0)} KB (Tabler v${version})`);
