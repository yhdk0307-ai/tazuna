#!/usr/bin/env node
// svg_export.test.mjs — ブラウザなしの SVG 書き出し（GRAPH_CONTRACT.md §149）と 2 行目を下に出す指定（§150）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/svg_export.test.mjs
// データは架空の 4 箱の図（その場で作る）。

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSvg } from '../bin/lib/render_svg.mjs';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const raw = (layout = {}) => ({
  meta: { id: 'flow', title: 'Sample flow' }, layout,
  nodes: [
    { id: 'a', label: 'Planner', sublabel: 'done', x: 20, y: 20, w: 300, h: 110, style: { fill: '#dff0d8' } },
    { id: 'b', label: 'Worker', sublabel: 'now here', x: 340, y: 20, w: 300, h: 110, style: { fill: '#1f3a5f' } },
    { id: 'c', label: 'Checker', sublabel: 'a very long second line that cannot fit in the box at this size at all', x: 20, y: 190, w: 300, h: 110 },
    { id: 'd', label: 'Report', x: 340, y: 190, w: 300, h: 110 },
  ],
  edges: [
    { id: 'e1', from: 'a', to: 'b', label: 'ask' },
    { id: 'e2', from: 'b', to: 'd', label: 'result' },
    { id: 'e3', from: 'c', to: 'd' },
  ],
});
const sizeOf = a => { const m = /font-size[=:]"?\s*([\d.]+)/.exec(a); return m ? +m[1] : null; };

// ── §149 書き出し ──
const globalsBefore = ['document', 'getComputedStyle', 'CSS'].map(k => typeof globalThis[k]).join(',');
const svg = renderSvg(raw());
ok('§149 <svg で始まり </svg> で終わる 1 個の絵', svg.startsWith('<svg') && svg.endsWith('</svg>'));
ok('§149 xmlns・viewBox・幅と高さ・role・名前（aria-label）を持つ',
  /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(svg) && /viewBox="[-\d. ]+"/.test(svg) && /\swidth="\d/.test(svg) && /\sheight="\d/.test(svg) && /role="img"/.test(svg) && /aria-label="Sample flow"/.test(svg));
ok('§149 外部を読まない（href・url(http・@import・<script・<image が無い）', !/href="https?:|url\(\s*['"]?https?:|@import|<script|<image/.test(svg));
ok('§149 方眼・コメントの印・画面の位置合わせ（transform）を持たない', !/de-grid/.test(svg.replace(/<style>[\s\S]*?<\/style>/, '')) && !/de-comment-badge/.test(svg) && !/class="de-world"[^>]*transform=/.test(svg));
const css = (/<style>([\s\S]*?)<\/style>/.exec(svg) || [])[1] || '';
ok('§149 色の決まりを同梱し、明・暗の両方を持つ（端末の設定と data-theme）',
  css.startsWith('svg.de-svg{') && /@media \(prefers-color-scheme: dark\)\{svg\.de-svg\{/.test(css) && /:root\[data-theme="dark"\] svg\.de-svg\{/.test(css) && /:root\[data-theme="light"\] svg\.de-svg\{/.test(css));
ok('§149 同梱の決まりはこの絵の中だけに効く（svg.de-svg から始まる）・< と & を含まない',
  !/[<&]/.test(css) && css.split('}').filter(s => s.includes('{') && !s.trim().startsWith('@')).every(s => /svg\.de-svg/.test(s.split('{')[0]) || s.trim().startsWith('svg.de-svg')), css.slice(0, 80));
ok('§149 画面の部品（パネル・ツールバー）の決まりは入れない', !/de-sidebar|de-toolbar|de-jsonpanel|de-body/.test(css));
ok('§149 箱 4 つ・線 3 本・線の名前 2 つを描く',
  (svg.match(/<g data-kind="node"/g) || []).length === 4 && (svg.match(/<g data-kind="edge"/g) || []).length === 3 && />ask</.test(svg) && />result</.test(svg),
  `${(svg.match(/<g data-kind="node"/g) || []).length} / ${(svg.match(/<g data-kind="edge"/g) || []).length}`);
ok('§149 終わったあと、借りた document などを元へ戻す', ['document', 'getComputedStyle', 'CSS'].map(k => typeof globalThis[k]).join(',') === globalsBefore);
ok('§149 同じ入力なら同じ絵（2 回書き出して一致）', renderSvg(raw()) === svg);
ok('§149 入力の JSON を書き換えない', (() => { const j = raw(); const s = JSON.stringify(j); renderSvg(j); return JSON.stringify(j) === s; })());

// 色を塗った箱の字: 明るい塗りは濃い字・暗い塗りは明るい字（明・暗どちらのページでも読める固定の色）
const nodeChunk = (id, src = svg) => { const i = src.indexOf(`data-kind="node" data-id="${id}"`); const j = src.indexOf('</g>', i); return src.slice(i, j); };
const fillOf = id => (/<text class="de-node-label"[^>]*style="[^"]*fill:([^;"]+)/.exec(nodeChunk(id)) || [])[1];
const lum = h => { const n = parseInt(h.replace('#', ''), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
ok('§149 色を塗った箱の字は固定の色: 明るい塗りに濃い字・暗い塗りに明るい字',
  /^#/.test(fillOf('a') || '') && /^#/.test(fillOf('b') || '') && lum(fillOf('a')) < 0.4 && lum(fillOf('b')) > 0.6, `${fillOf('a')} / ${fillOf('b')}`);
ok('§149 塗っていない箱の字は色を固定しない（ページの明・暗で切り替わる）', fillOf('d') === undefined, String(fillOf('d')));
{ // 線の名前の札は絵の範囲（viewBox）からはみ出さない
  const vb = /viewBox="([-\d. ]+)"/.exec(svg)[1].split(' ').map(Number);
  const plates = [...svg.matchAll(/<rect class="de-edge-label-bg" x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map(m => m.slice(1).map(Number));
  ok('§149 線の名前の札 2 つは絵の範囲の中にある', plates.length === 2 && plates.every(([x, y, w, h]) => x >= vb[0] && y >= vb[1] && x + w <= vb[0] + vb[2] && y + h <= vb[1] + vb[3]), JSON.stringify({ vb, plates }));
  const boxes = raw().nodes.map(n => [n.x, n.y, n.w, n.h]);
  ok('§149 線の名前の札は箱に重ならない', plates.every(([x, y, w, h]) => boxes.every(([bx, by, bw, bh]) => x + w <= bx || bx + bw <= x || y + h <= by || by + bh <= y)), JSON.stringify(plates));
}

// 字の大きさの指定
const big = renderSvg(raw(), { font: 26 });
ok('§149 font: 26 で字の倍率（--de-text-scale）が絵に付く・既定では付かない', /style="[^"]*--de-text-scale:\s*1\.7333/.test(big) && !/--de-text-scale:/.test(svg.replace(/<style>[\s\S]*?<\/style>/, '')));
ok('§149 font を変えても次の書き出しへ持ち越さない', renderSvg(raw()) === svg);

// 図を選ぶ・誤り
const proj = { project: { id: 'P', title: 'p' }, diagrams: [raw(), { ...raw(), meta: { id: 'second', title: 'Second' } }] };
ok('§149 view で図を選ぶ・省略は最初の図', /aria-label="Second"/.test(renderSvg(proj, { view: 'second' })) && /aria-label="Sample flow"/.test(renderSvg(proj)));
let err = ''; try { renderSvg(proj, { view: 'nope' }); } catch (e) { err = e.message; }
ok('§149 無い図を選ぶと、ある図の id を添えて誤りにする', /nope/.test(err) && /flow/.test(err) && typeof globalThis.document === 'undefined', err);

// 命令
const dir = mkdtempSync(join(tmpdir(), 'svgx-')), src = join(dir, 'g.json'), out = join(dir, 'g.svg');
writeFileSync(src, JSON.stringify(raw()));
const BIN = fileURLToPath(new URL('../bin/svg.mjs', import.meta.url));
execFileSync(process.execPath, [BIN, src, '-o', out], { stdio: 'pipe' });
ok('§149 命令 bin/svg.mjs <json> -o <svg> が同じ絵を書く', readFileSync(out, 'utf8').trim() === svg);
ok('§149 -o が無ければ標準出力へ', execFileSync(process.execPath, [BIN, src], { stdio: 'pipe' }).toString().trim() === svg);

// ── §150 2 行目を名前の下に ──
const below = renderSvg(raw({ node: { sub: 'below' } }), { font: 26 });
const sub2 = [...below.matchAll(/<text([^>]*de-node-label-2[^>]*)>([^<]*)<\/text>/g)].map(m => ({ a: m[1], t: m[2] }));
ok('§150 sub: "below" で 2 行目のある箱 3 つに下の行が出る（無い箱には出ない）', sub2.length === 3 && !/de-node-label-2/.test(nodeChunk('d', below)), String(sub2.length));
ok('§150 下の行の字は名前の 0.77 倍（26px なら 20px）', sub2.length && sub2.every(s => Math.abs(sizeOf(s.a) - 26 * 0.77) < 0.6), sub2.map(s => sizeOf(s.a)).join(','));
ok('§150 下の行は 1 行。入らない分は … で切る', sub2.some(s => s.t === 'done') && sub2.some(s => /…$/.test(s.t) && s.t.startsWith('a very long')), sub2.map(s => s.t).join(' | '));
const plain = renderSvg(raw(), { font: 26 });
ok('§150 指定が無ければ今までどおり（下の行を作らない）', !/de-node-label-2/.test(plain.replace(/<style>[\s\S]*?<\/style>/, '')));

// 日本語の名前に英字だけの 2 行目・全角の長い札（2026-11-18 の不具合 2 件）
const jp = renderSvg({ meta: { id: 'jp', title: 'jp' }, layout: { node: { sub: 'below' } },
  nodes: [{ id: 'p', label: '計画係', sublabel: 'Planner', x: 20, y: 80, w: 220, h: 110 }, { id: 'q', label: '点検係', sublabel: 'HTML', x: 620, y: 80, w: 220, h: 110 }],
  edges: [{ id: 'j1', from: 'p', to: 'q', label: '目的・条件・直す所' }] }, { font: 24 });
const jpTexts = id => [...nodeChunk(id, jp).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]);
ok('§150 日本語の名前に英字だけの 2 行目でも、名前は 1 回・2 行目は英字のまま', jpTexts('p').join('|') === '計画係|Planner' && jpTexts('q').join('|') === '点検係|HTML', jpTexts('p').join('|'));
const plate = /<rect class="de-edge-label-bg"[^>]*? width="([\d.]+)"/.exec(jp);
// 全角 9 字 × 字 16.8px（24 × .70）＝ 約 151px。札はそれより広い
ok('§149 全角の長い札でも、札は字より広い（字がはみ出さない）', plate && +plate[1] > 9 * 24 * 0.70 * 1.05, plate && plate[1]);

const fail = results.filter(r => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.pass || !r.extra ? '' : `  — ${r.extra}`}`);
console.log(`\n${results.length - fail.length}/${results.length} passed`);
process.exit(fail.length ? 1 : 0);
