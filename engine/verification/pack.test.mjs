#!/usr/bin/env node
// pack.test.mjs — 線の無い枠の列数を図全体の点数で選ぶ（GRAPH_CONTRACT.md §130）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/pack.test.mjs
// データは架空の「入力・設計・出力・設定」の枠と真ん中の 1 箱（その場で作る）。

import { layoutGraph, setLayoutScreen, snapScreen, getLayoutScreen } from '../src/layout_algos.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const W = 190, H = 64;
const box = id => ({ id, w: W, h: H });
const make = (counts) => {
  const nodes = [box('hub')], edges = [], frames = [];
  for (const [fid, n, band] of counts) {
    const members = Array.from({ length: n }, (_, i) => `${fid}${i}`);
    members.forEach(id => nodes.push(box(id)));
    frames.push({ id: fid, members, pad: 24, band });
    edges.push(band === 'right' || band === 'bottom' ? { from: 'hub', to: members[0] } : { from: members[0], to: 'hub' });
  }
  return { nodes, edges, frames };
};
const run = (g, extra = {}) => layoutGraph(g.nodes, g.edges, { algorithm: 'layered', direction: 'LR', groupBlocks: true, frames: g.frames, ...extra });
const bbox = (pos, nodes) => {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const n of nodes) { const p = pos.get(n.id); x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + (p.w || n.w)); y2 = Math.max(y2, p.y + (p.h || n.h)); }
  return { w: x2 - x1, h: y2 - y1 };
};
const fit = b => Math.max(b.w / 1.5, b.h);
const colsOf = (pos, f) => new Set(f.members.map(id => pos.get(id).x)).size;
const overlaps = (pos, nodes) => {
  let c = 0;
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = pos.get(nodes[i].id), b = pos.get(nodes[j].id);
    if (a.x < b.x + W && b.x < a.x + W && a.y < b.y + H && b.y < a.y + H) c++;
  }
  return c;
};

// 1) モデル概要の形（入力 6・設計 11 を左、出力 12 を右、設定 6 を下）: 既定より全体表示で大きく、重ならない
const g = make([['env', 3, 'top'], ['in', 6, 'left'], ['des', 11, 'left'], ['out', 12, 'right'], ['num', 6, 'bottom']]);
const on = run(g), off = run(g, { pack: false });
const bOn = bbox(on, g.nodes), bOff = bbox(off, g.nodes);
ok('§130 全体表示の大きさが既定（pack:false）以上', fit(bOn) <= fit(bOff) * 1.001, `${fit(bOn).toFixed(0)} vs ${fit(bOff).toFixed(0)}`);
ok('§130 箱が重ならない', overlaps(on, g.nodes) === 0);
const fr = id => g.frames.find(f => f.id === id);
ok('§130 出力（右）は左の帯の高さに収まる列数（3 列のままにしない）', colsOf(on, fr('out')) <= 2, `out=${colsOf(on, fr('out'))}`);
ok('§130 同じ帯（左）の枠は列数がそろう', colsOf(on, fr('in')) === colsOf(on, fr('des')), `in=${colsOf(on, fr('in'))} des=${colsOf(on, fr('des'))}`);
ok('§130 pack:false は従来の √ の列数（出力 12 個は 3 列）', colsOf(off, fr('out')) === 3);

// 2) 読む順は行ごと（左→右・上→下）に保つ
{
  const f = fr('out'); const ps = f.members.map(id => on.get(id));
  let inOrder = true;
  for (let i = 1; i < ps.length; i++) if (!(ps[i].y > ps[i - 1].y || (ps[i].y === ps[i - 1].y && ps[i].x > ps[i - 1].x))) inOrder = false;
  ok('§130 枠の中の並びは元の順（行ごと）', inOrder);
}

// 3) 安定: 出力に 1 個足しても左の帯の列数は変わらない
{
  const g2 = make([['env', 3, 'top'], ['in', 6, 'left'], ['des', 11, 'left'], ['out', 13, 'right'], ['num', 6, 'bottom']]);
  const p2 = run(g2);
  const f2 = id => g2.frames.find(f => f.id === id);
  ok('§130 出力へ 1 個足しても左の枠の列数は同じ', colsOf(p2, f2('in')) === colsOf(on, fr('in')) && colsOf(p2, f2('des')) === colsOf(on, fr('des')));
}

// 4) 線のある枠は並べ直さない（中の layered をそのまま使う）
{
  const g3 = make([['in', 4, 'left'], ['out', 5, 'right']]);
  const m = g3.frames[1].members;
  for (let i = 0; i + 1 < m.length; i++) g3.edges.push({ from: m[i], to: m[i + 1] });
  const a = run(g3), b = run(g3, { pack: false });
  ok('§130 線のある枠の中の配置は既定と同じ', m.every(id => a.get(id).x - a.get(m[0]).x === b.get(id).x - b.get(m[0]).x && a.get(id).y - a.get(m[0]).y === b.get(id).y - b.get(m[0]).y));
}

// 5) 同じ入力からは同じ配置（決定的）
ok('§130 決定的（2 回とも同じ）', JSON.stringify([...run(g)]) === JSON.stringify([...on]));

// 6) §132 測る画面の形は空きの形を 4 段に丸める。縦長の空き（3:4）では図も縦長に詰める
{
  ok('§132 丸め: 0.74→0.75・1.05→1・1.6→1.5・2.2→16/9', snapScreen(0.74) === 0.75 && snapScreen(1.05) === 1 && snapScreen(1.6) === 1.5 && snapScreen(2.2) === 16 / 9);
  ok('§132 既定は 3:2', getLayoutScreen() === 1.5);
  setLayoutScreen(0.75);
  const tall = run(g);
  setLayoutScreen(1.5);
  const bT = bbox(tall, g.nodes), bW = bbox(on, g.nodes);
  const fitAt = (b, s) => Math.max(b.w / s, b.h);
  ok('§132 3:4 の空きでは 3:4 で詰めた形の方が大きく見える', fitAt(bT, 0.75) < fitAt(bW, 0.75), `${fitAt(bT, 0.75).toFixed(0)} vs ${fitAt(bW, 0.75).toFixed(0)}`);
  ok('§132 同じ形を渡しても変わらない（false）・戻すと true', setLayoutScreen(1.6) === false && setLayoutScreen(0.7) === true && setLayoutScreen(1.5) === true);
}

// §136 線のある枠も形の候補から選ぶ（線の無い箱を横へ）・枠の外の線の無い箱も右へ
{
  setLayoutScreen(0.75);
  // 枠 A: a0→a1 の線と、線の無い a2・a3。枠 B: b0→b1。A→B の順で縦に積む（TB）。枠の外に線の無い 2 箱
  const nodes = ['a0', 'a1', 'a2', 'a3', 'b0', 'b1', 'legend', 'link'].map(box);
  const edges = [{ from: 'a0', to: 'a1' }, { from: 'a1', to: 'b0' }, { from: 'b0', to: 'b1' }];
  const frames = [{ id: 'A', members: ['a0', 'a1', 'a2', 'a3'], pad: 24 }, { id: 'B', members: ['b0', 'b1'], pad: 24 }];
  const opt = { algorithm: 'layered', direction: 'TB', groupBlocks: true, frames };
  const on = layoutGraph(nodes, edges, opt), off = layoutGraph(nodes, edges, { ...opt, pack: false });
  const f = (pos) => { const b = bbox(pos, nodes); return Math.max(b.w / 0.75, b.h); };
  ok('§136: a frame with an inner edge takes a shape that fits the screen larger than the default', f(on) < f(off), `${f(on).toFixed(0)} vs ${f(off).toFixed(0)}`);
  const ys = id => on.get(id).y;
  ok('§136: the boxes without edges in frame A no longer stack under the chain', ys('a2') < ys('a1') + H, JSON.stringify(['a0', 'a1', 'a2', 'a3'].map(id => on.get(id))));
  ok('§136: frames still keep their order (A above B)', Math.max(...['a0', 'a1', 'a2', 'a3'].map(id => on.get(id).y)) < Math.min(...['b0', 'b1'].map(id => on.get(id).y)));
  ok('§136: pack:false keeps the old layout', ys('a2') !== undefined && off.get('a2').y > off.get('a1').y);
  setLayoutScreen(1.5);
}

// §137 縦に積む層の帯は、全体表示が大きくなるなら 2〜3 列に折る（上の層から順に左の列へ）
{
  const layers = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7'];
  const nodes = layers.flatMap((l, i) => Array.from({ length: i === 7 ? 6 : 2 }, (_, j) => ({ id: `${l}_${j}`, w: W, h: H, layer: l })));
  const edges = layers.slice(1).map((l, i) => ({ from: `${layers[i]}_0`, to: `${l}_0` }));
  const run = S => { setLayoutScreen(S); return layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'TB', layerBands: layers }); };
  const colsOf = pos => new Set(layers.map(l => Math.round(pos.get(`${l}_0`).x / 200))).size;
  const wide = run(1.5);
  ok('§137: on a wide screen a tall stack of layer bands folds into columns', colsOf(wide) >= 2);
  ok('§137: the bands keep their order (L0 top-left, the last band in the last column)',
    wide.get('L0_0').y <= Math.min(...layers.map(l => wide.get(`${l}_0`).y)) && wide.get('L0_0').x <= wide.get('L3_0').x && wide.get('L3_0').x <= wide.get('L7_0').x &&
    layers.every((l, i) => !i || wide.get(`${l}_0`).x > wide.get(`${layers[i - 1]}_0`).x + 1 || wide.get(`${l}_0`).y > wide.get(`${layers[i - 1]}_0`).y));
  const a = nodes.map(n => wide.get(n.id)), hit = (p, q, n, m) => p.x < q.x + m.w && q.x < p.x + n.w && p.y < q.y + m.h && q.y < p.y + n.h;
  ok('§137: no boxes overlap after folding', nodes.every((n, i) => nodes.every((m, j) => j <= i || !hit(a[i], a[j], n, m))));
  setLayoutScreen(1.5);
}

// §138: 全体表示での字の見かけの大きさ（字 px × 倍率）
{
  const { diagramTextSize, nameFontPx } = await import('../src/model.js');
  const n = (id, x, y, f) => ({ id, x, y, w: 100, h: 50, __autoPos: true, ...(f ? { __tierFont: f } : {}) });
  const d = { meta: {}, nodes: [n('a', 0, 0, 22), n('b', 1500, 0)], edges: [], groups: [] };
  const r = diagramTextSize(d, { screen: 1, height: 800 });
  ok('§138: the name font of a box is its importance font, else the base font', nameFontPx(d.nodes[0]) === 22 && nameFontPx(d.nodes[1]) === 15);
  ok('§138: the smallest name font times the fit scale is measured', r && r.font === 15 && Math.abs(r.px - 15 * 800 / r.w) < 1e-6, r && r.px.toFixed(2));
  ok('§138: a wider free area gives a larger size for a wide diagram', diagramTextSize(d, { screen: 1.5, height: 800 }).px > r.px);
  ok('§138: a hand-drawn diagram (no auto-placed box) is not measured', diagramTextSize({ meta: {}, nodes: [{ id: 'x', x: 0, y: 0, w: 10, h: 10 }], edges: [], groups: [] }) === null);
}

// §139 木: 葉だけを多く持つ親は、葉を列に並べる（空きの形で全体表示が大きくなる数）
{
  const kids = Array.from({ length: 15 }, (_, i) => ({ id: `k${i}`, w: 170, h: 50, parent: 'root' }));
  const nodes = [{ id: 'root', w: 170, h: 50 }, ...kids];
  const edges = kids.map(k => ({ from: 'root', to: k.id, rel: 'contains' }));
  setLayoutScreen(1);
  const run1 = extra => layoutGraph(nodes, edges, { algorithm: 'tree', direction: 'LR', nodeSep: 16, rankSep: 140, hierarchyRel: 'contains', ...extra });
  const pos = run1({}), flat = run1({ pack: false });
  const fitOf = p => { const b = bbox(p, nodes); return Math.max(b.w, b.h); };
  const colsOf = p => new Set(kids.map(k => Math.round(p.get(k.id).x))).size;
  ok('§139: 15 leaves of one parent are put in 2 or more columns on a square screen', colsOf(pos) >= 2, `cols=${colsOf(pos)}`);
  ok('§139: the full view becomes larger than one column', fitOf(pos) < fitOf(flat) * 0.8, `${Math.round(fitOf(flat))} → ${Math.round(fitOf(pos))}`);
  ok('§139: the parent sits above all leaves (lines run above the first column)', kids.every(k => pos.get(k.id).y >= pos.get('root').y + 50));
  const hit = (p, q) => p.x < q.x + 170 && q.x < p.x + 170 && p.y < q.y + 50 && q.y < p.y + 50;
  ok('§139: no leaves overlap', kids.every((a, i) => kids.every((b, j) => j <= i || !hit(pos.get(a.id), pos.get(b.id)))));
  ok('§139: layout.pack false keeps one column', colsOf(flat) === 1);
  const few = layoutGraph(nodes.slice(0, 4), edges.slice(0, 3), { algorithm: 'tree', direction: 'LR', nodeSep: 16, rankSep: 140, hierarchyRel: 'contains' });
  ok('§139: a parent with few leaves keeps one column', new Set(['k0', 'k1', 'k2'].map(id => few.get(id).x)).size === 1);
  setLayoutScreen(1.5);
}

// §140 LR の枠どうし（groupBlocks）は、1 行に枠が 1〜2 つでも行に折ってよい（全体表示が大きくなるとき）
{
  const nodes = [], edges = [], frames = [];
  for (let f = 0; f < 4; f++) {
    const ms = [0, 1, 2].map(i => `f${f}_${i}`);
    ms.forEach(id => nodes.push(box(id)));
    frames.push({ id: `F${f}`, members: ms, pad: 24 });
    edges.push({ from: ms[0], to: ms[1] }, { from: ms[1], to: ms[2] });
    if (f) edges.push({ from: `f${f - 1}_2`, to: ms[0] });
  }
  setLayoutScreen(1);
  const pos = layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'LR', groupBlocks: true, frames });
  const b = bbox(pos, nodes);
  const rows = new Set(frames.map(f => Math.round(pos.get(f.members[0]).y / 100))).size;
  ok('§140: a long LR chain of frames folds into rows on a square screen', rows >= 2 && Math.max(b.w, b.h) < 4 * 3 * (W + 90) * 0.75, `rows=${rows} ${Math.round(b.w)}x${Math.round(b.h)}`);
  setLayoutScreen(1.5);
}

// §143 線の無い箱を塊と一緒に詰める・2 箱だけの塊は矢印を短く
{
  setLayoutScreen(1);
  const nodes = [], edges = [];
  for (let i = 0; i < 6; i++) { nodes.push({ id: `c${i}`, w: 170, h: 50 }); if (i) edges.push({ from: 'c0', to: `c${i}` }); }
  for (let i = 0; i < 12; i++) nodes.push({ id: `iso${i}`, w: 300, h: 50 });
  nodes.push({ id: 'p1', w: 170, h: 50 }, { id: 'p2', w: 170, h: 50 }); edges.push({ from: 'p1', to: 'p2' });
  const pos = layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'LR' });
  let W = 0, Hh = 0; for (const n of nodes) { const q = pos.get(n.id); W = Math.max(W, q.x + n.w); Hh = Math.max(Hh, q.y + n.h); }
  const mainBottom = Math.max(...nodes.filter(n => !n.id.startsWith('iso')).map(n => pos.get(n.id).y + n.h));
  ok('§143: boxes without lines are packed beside the other blocks when that is bigger on screen', nodes.some(n => n.id.startsWith('iso') && pos.get(n.id).y < mainBottom), `${W}x${Hh}`);
  const gapPair = pos.get('p2').x - (pos.get('p1').x + 170);
  ok('§143: a block of 2 boxes has a short arrow (half the rank gap)', gapPair > 0 && gapPair <= 50, gapPair);
  setLayoutScreen(1.5);
}

let fail = 0;
for (const r of results) { console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra ? '  ' + r.extra : ''}`); if (!r.pass) fail++; }
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
