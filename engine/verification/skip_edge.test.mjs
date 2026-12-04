#!/usr/bin/env node
// skip_edge.test.mjs — 段を飛ばす線の通り道（GRAPH_CONTRACT.md §70）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/skip_edge.test.mjs
// 設計: back_edge.test.mjs と同じトーン。データは架空の長いフローチャート（fixtures/flow_wrap.json）。
// その中の分岐 b2 →(yes) b4 が、間の段の b3 を飛ばす線になっている。

import { readFileSync } from 'node:fs';
import { setLayoutEngine, normalizeProject } from '../src/model.js';
import { layoutGraph } from '../src/layout_algos.js';
import { edgePolyline, endpointGeometry, skipEdgeRoute, pathHitCount } from '../src/layout.js';

setLayoutEngine(layoutGraph);

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const raw = JSON.parse(readFileSync(new URL('./fixtures/flow_wrap.json', import.meta.url), 'utf8'));
const load = (mut = () => {}) => { const r = structuredClone(raw); mut(r.diagrams[0]); return normalizeProject(r).diagrams[0]; };
const R = n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h });
const edge = (d, id) => d.edges.find(e => e.id === id);
const node = (d, id) => d.nodes.find(n => n.id === id);
const othersOf = (d, e) => d.nodes.filter(n => ![e.from, e.to, e.__viaOut].includes(n.id)).map(R);

{
  const d = load();
  const e = edge(d, 'e11'), pts = edgePolyline(d, e);
  ok('§70: the skip edge crosses no box on the way', pathHitCount(pts, othersOf(d, e)) === 0, JSON.stringify(pts));
  ok('§70: every segment is axis-aligned', pts.every((p, i) => i === 0 || p.x === pts[i - 1].x || p.y === pts[i - 1].y));
  const b = node(d, e.to), last = pts.at(-1), prev = pts.at(-2);
  ok('§70: it enters the target from the top', Math.abs(last.y - b.y) < 1 && prev.x === last.x && prev.y < last.y, JSON.stringify([prev, last]));
  // 箱を貫かない前向きの線は、§70 の対象にならない（通り道は今のまま）
  const fwd = d.edges.filter(x => x.id !== 'e11' && !x.__viaOut && !x.__derived);
  const untouched = fwd.every(x => {
    const a = endpointGeometry(d, x.from), bb = a && endpointGeometry(d, x.to, { x: a.x, y: a.y });
    if (!a || !bb) return true;
    const p = edgePolyline(d, x);
    return pathHitCount(p, othersOf(d, x)) > 0 ? true : !skipEdgeRoute(d, x, a, bb, p);
  });
  ok('§70: edges that cross no box keep their route', untouched);
}

// 手で引いた経由点・LR の図・layered 以外は触らない
{
  const wp = [{ x: 9000, y: 100 }, { x: 9000, y: 200 }];
  const d = load(dg => { dg.edges.find(e => e.id === 'e11').waypoints = wp; });
  const pts = edgePolyline(d, edge(d, 'e11'));
  ok('§70: an edge with hand-drawn waypoints keeps them', pts[1].x === 9000 && pts[2].y === 200);
  const lr = load(dg => { dg.layout.direction = 'LR'; delete dg.layout.columns; });
  const e = edge(lr, 'e11'), a = endpointGeometry(lr, e.from), b = endpointGeometry(lr, e.to, { x: a.x, y: a.y });
  ok('§70: LR diagrams are untouched', !skipEdgeRoute(lr, e, a, b, [{ x: a.x, y: a.y }, { x: b.x, y: b.y }]));
  const g = load(dg => { dg.layout = { algorithm: 'grid' }; });
  const eg = edge(g, 'e11'), ag = endpointGeometry(g, eg.from), bg = endpointGeometry(g, eg.to, { x: ag.x, y: ag.y });
  ok('§70: non-layered diagrams are untouched', !skipEdgeRoute(g, eg, ag, bg, [{ x: ag.x, y: ag.y }, { x: bg.x, y: bg.y }]));
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra && !r.pass ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
