#!/usr/bin/env node
// process_line.test.mjs — 工程線（GRAPH_CONTRACT.md §151・layout.algorithm: "process"）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/process_line.test.mjs
// データは架空の計画（fixtures/process_line.json・9 箱）。

import { readFileSync } from 'node:fs';
import { processLayout, processStages, processState } from '../src/process_line.js';
import { renderSvg } from '../bin/lib/render_svg.mjs';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const FIX = JSON.parse(readFileSync(new URL('./fixtures/process_line.json', import.meta.url), 'utf8'));
const measure = (s, px) => [...s].reduce((a, c) => a + (c.charCodeAt(0) < 256 ? 0.56 : 1) * px, 0);
const wrap = (s, max, px) => { const out = []; let cur = ''; for (const c of s) { if (measure(cur + c, px) > max && cur) { out.push(cur); cur = c; } else cur += c; } if (cur) out.push(cur); return out; };
const nodes = FIX.nodes.map(n => ({ id: n.id, label: n.label, sublabel: n.sublabel || '', state: processState(n) }));
const lay = (o = {}) => processLayout(nodes, FIX.edges, { columns: 4, font: 20, measure, wrap, ...o });
const cell = (L, id) => L.cells.find(c => c.id === id);

// ── 状態 ──
const st = Object.fromEntries(FIX.nodes.map(n => [n.id, processState(n)]));
ok('§151 状態は props.state から読む（done / now / wait / todo / fork）', st.S1 === 'done' && st.S7 === 'now' && st.S3 === 'wait' && st.S6 === 'todo' && st.F1 === 'fork', JSON.stringify(st));
ok('§151 props.state が無ければ style から読む（薄い＝完了・太い枠＝判断待ち）。どちらも無ければ plain', st.S2 === 'done' && st.S4 === 'wait' && st.goal === 'plain');
ok('§151 別の呼び名も読む（you → wait）・破線は分岐・アクセントは進行中', processState({ props: { state: 'you' } }) === 'wait' && processState({ style: { dash: '6 4' } }) === 'fork' && processState({ style: { accent: true } }) === 'now');

// ── 順番 ──
const stages = processStages(FIX.nodes, FIX.edges);
ok('§151 順番は「前の箱がすべて終わる位置」: 6 列（1・2・3・1・1・1 個）', JSON.stringify(stages) === JSON.stringify([['goal'], ['S1', 'S2'], ['S3', 'S4', 'S5'], ['F1'], ['S7'], ['S6']]), JSON.stringify(stages));
ok('§151 輪になった線があっても止まらず、全部の箱を並べる', processStages([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a' }]).flat().sort().join('') === 'abc');
ok('§151 線の無い箱だけの図は 1 列目に並ぶ', processStages([{ id: 'a' }, { id: 'b' }], []).length === 1);

// ── 並べ方 ──
const L = lay();
ok('§151 9 箱ぶんのドットがあり、1 行に 4 列・2 行になる', L.cells.length === 9 && L.columns === 4 && new Set(L.cells.filter(c => ['goal', 'F1', 'S7', 'S6'].includes(c.id)).map(c => c.y)).size === 2);
ok('§151 1 行目は左から右へ進む', cell(L, 'goal').x < cell(L, 'S1').x && cell(L, 'S1').x < cell(L, 'S3').x && cell(L, 'S3').x < cell(L, 'F1').x);
ok('§151 折り返した 2 行目は右から左へ進む（S7 が右・S6 が左）', cell(L, 'S7').x > cell(L, 'S6').x && Math.abs(cell(L, 'S7').x - cell(L, 'F1').x) < 0.5 && cell(L, 'S7').y > cell(L, 'F1').y);
ok('§151 分岐は並列: 同じ順番の箱は同じ x で縦に並び、本線を中心に上下対称', cell(L, 'S1').x === cell(L, 'S2').x && cell(L, 'S3').x === cell(L, 'S5').x
  && Math.abs((cell(L, 'S1').y + cell(L, 'S2').y) / 2 - cell(L, 'goal').y) < 0.2 && Math.abs(cell(L, 'S4').y - cell(L, 'goal').y) < 0.2 && cell(L, 'S3').y < cell(L, 'S4').y && cell(L, 'S4').y < cell(L, 'S5').y);
// ドットは線の途中: 最初と最後を除き、入る線と出る線がある
const ends = L.paths.map(p => { const m = [...p.d.matchAll(/(-?[\d.]+),(-?[\d.]+)|H(-?[\d.]+)|V(-?[\d.]+)/g)]; let x = 0, y = 0, sx, sy; m.forEach((t, i) => { if (t[1] !== undefined) { x = +t[1]; y = +t[2]; } else if (t[3] !== undefined) x = +t[3]; else y = +t[4]; if (i === 0) { sx = x; sy = y; } }); return { sx, sy, ex: x, ey: y }; });
const near = (c, x, y) => Math.abs(y - c.y) < 0.2 && Math.abs(x - c.x) <= c.r + 3;
const inOut = id => { const c = cell(L, id); return { in: ends.filter(e => near(c, e.ex, e.ey)).length, out: ends.filter(e => near(c, e.sx, e.sy)).length }; };
ok('§151 ドットは線の途中にある: 途中の箱は入る線 1 本・出る線 1 本', ['S1', 'S2', 'S3', 'S4', 'S5', 'F1', 'S7'].every(id => { const r = inOut(id); return r.in === 1 && r.out === 1; }), JSON.stringify(['S1', 'S4', 'F1', 'S7'].map(inOut)));
ok('§151 最初の箱は出る線だけ・最後の箱は入る線だけ', inOut('goal').in === 0 && inOut('goal').out === 1 && inOut('S6').in === 1 && inOut('S6').out === 0, JSON.stringify([inOut('goal'), inOut('S6')]));
ok('§151 線はドットの手前と先で切る（白抜きの丸に線を通さない）', ends.every(e => L.cells.every(c => !(Math.abs(e.ey - c.y) < 0.2 && Math.abs(e.ex - c.x) < c.r) && !(Math.abs(e.sy - c.y) < 0.2 && Math.abs(e.sx - c.x) < c.r))));
ok('§151 折り返しの線が 1 本ある（右端で回って下の行へ）', L.paths.filter(p => /Q/.test(p.d)).length === 1 && /V/.test(L.paths.find(p => /Q/.test(p.d)).d));
ok('§151 まだ始めていない所へ向かう線だけ薄い（S7 → S6 の 2 本）', L.paths.filter(p => !p.started).length === 2 && L.paths.filter(p => p.started).length === L.paths.length - 2, `${L.paths.filter(p => !p.started).length}/${L.paths.length}`);
ok('§151 字とドットは全体の範囲に入り、箱の枠どうしは重ならない', L.cells.every(c => c.rect.x >= 0 && c.rect.x + c.rect.w <= L.bounds.w && c.rect.y >= -1 && c.rect.y + c.rect.h <= L.bounds.h + 1)
  && L.cells.every((a, i) => L.cells.slice(i + 1).every(b => a.rect.x + a.rect.w <= b.rect.x + 0.1 || b.rect.x + b.rect.w <= a.rect.x + 0.1 || a.rect.y + a.rect.h <= b.rect.y + 0.1 || b.rect.y + b.rect.h <= a.rect.y + 0.1)), JSON.stringify(L.bounds));
ok('§151 2 行目の字は名前の 0.77 倍（20px なら 15.4px）', Math.abs(L.subFont - 15.4) < 0.01 && L.font === 20);

// 列の数と幅
const L2 = lay({ columns: 2, width: 390, font: 18 });
ok('§151 columns: 2 で 3 行になり、行ごとに向きが入れ替わる（右→左→右）', new Set(L2.cells.map(c => c.y)).size >= 5 && cell(L2, 'goal').x < cell(L2, 'S1').x && cell(L2, 'S3').x > cell(L2, 'F1').x && cell(L2, 'S7').x < cell(L2, 'S6').x);
ok('§151 width: 390 で全体の幅が 390 になる（列の幅＝幅 ÷ 数）', Math.abs(L2.bounds.w - 390) < 0.2, String(L2.bounds.w));
ok('§151 幅に入らない名前は 2 行に折り、1 字だけの行を作らない', cell(L2, 'S3').lines.length === 2 && cell(L2, 'S3').lines.every(l => l.trim().length >= 4) && cell(L2, 'S3').lines.every(l => measure(l, 18) <= 390 / 2), JSON.stringify(cell(L2, 'S3').lines));
ok('§151 箱が列の数より少なければ、列を箱の数に合わせる', processLayout(nodes.slice(0, 1), [], { columns: 4, font: 20, measure, wrap }).columns === 1);
ok('§151 同じ入力なら同じ結果', JSON.stringify(lay()) === JSON.stringify(L));

// ── 絵（ブラウザなしの書き出し §149 と同じ道）──
const svg = renderSvg(FIX, { font: 20 });
const body = svg.replace(/<style>[\s\S]*?<\/style>/, '');
ok('§151 書き出した絵に、箱と同じ数のドットがあり、箱と箱を結ぶ線（de-edge）と四角い箱（de-node-shape）は無い',
  (body.match(/<g data-kind="node"/g) || []).length === 9 && (body.match(/class="de-proc-dot"/g) || []).length === 9 && !/class="de-edge"|de-node-shape/.test(body));
ok('§151 状態ごとの印: 進行中は淡い輪つき・分岐は破線の輪・判断待ちは太い輪', (body.match(/de-proc-halo/g) || []).length === 1 && (body.match(/stroke-dasharray/g) || []).length === 1
  && (() => { const w = [...body.matchAll(/<g data-kind="node" data-id="(S3|S6)"[^>]*>.*?class="de-proc-dot"[^>]*stroke-width="([\d.]+)"/g)].map(m => +m[2]); return w.length === 2 && w[0] >= w[1] * 1.8; })());
ok('§151 名前と 2 行目が出る（字の大きさは 20px と 15.4px）', />S7 Strength</.test(body) && />in progress</.test(body) && /class="de-proc-label"[^>]*style="font-size:20px"/.test(body) && /class="de-proc-sub"[^>]*style="font-size:15.4px"/.test(body));
ok('§151 色の決まり（de-proc-…）を同梱する。色は変数だけ（黒・灰とアクセント）', /svg\.de-svg \.de-proc-line\{/.test(svg) && /svg\.de-svg \.de-proc-now \.de-proc-dot\{fill: var\(--de-accent\)/.test(svg) && !/de-proc[^}]*#[0-9a-f]{3,6}/i.test(svg));
const vb = /viewBox="([-\d. ]+)"/.exec(svg)[1].split(' ').map(Number);
ok('§151 絵の範囲は工程線の全体（箱を置いた x・y には引きずられない）', vb[2] > 700 && vb[3] < 600, vb.join(' '));
const LA = lay({ columns: 'all' });
ok('§151 columns: "all" は折り返さず 1 行（段の数だけ列・すべて左→右）', LA.columns === LA.stages.length && cell(LA, 'goal').x < cell(LA, 'S1').x && cell(LA, 'S1').x < cell(LA, 'S7').x && cell(LA, 'goal').y === cell(LA, 'S7').y);
ok('§151 書き出しの columns: "all" でも 1 行になる', (() => { const one = renderSvg(FIX, { font: 20, columns: 'all' }), four = renderSvg(FIX, { font: 20, columns: 4 }); const w = s => +s.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/)[1], h = s => +s.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/)[2]; return w(one) > w(four) * 1.3 && h(one) < h(four); })());
const ph = renderSvg(FIX, { font: 18, columns: 2, width: 390, pad: 0 });
ok('§151 書き出しの columns・width で携帯用の絵になる（幅 390）', /viewBox="0 0 390 /.test(ph) && (ph.match(/class="de-proc-dot"/g) || []).length === 9);
ok('§151 指定の無い図は今までどおり箱で描く', (() => { const j = structuredClone(FIX); delete j.layout.algorithm; const s = renderSvg(j); return /de-node-shape/.test(s) && !/class="de-proc-dot"/.test(s); })());
ok('§151 元の JSON は書き換えない（columns・width は書き出しの間だけ）', (() => { const j = structuredClone(FIX), before = JSON.stringify(j); renderSvg(j, { columns: 2, width: 390 }); return JSON.stringify(j) === before; })());

const fail = results.filter(r => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.pass || !r.extra ? '' : `  — ${r.extra}`}`);
console.log(`\n${results.length - fail.length}/${results.length} passed`);
process.exit(fail.length ? 1 : 0);
