#!/usr/bin/env node
// back_edge.test.mjs — 戻り線の通り道（GRAPH_CONTRACT.md §67 #1）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/back_edge.test.mjs
// 設計: busbar.test.mjs と同じトーン。データは架空のフローチャート（反復計算）を合成して使う。

import { setLayoutEngine, normalizeProject, groupRect } from '../src/model.js';
import { layoutGraph } from '../src/layout_algos.js';
import { edgePolyline, backEdgeRoute, pathHitCount } from '../src/layout.js';

setLayoutEngine(layoutGraph);

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// Start → Load → Update →(each step) Write、Update → Check →(yes) End、Check →(no) Update
function flowDiagram({ direction = 'TB', layout = {}, extraBack = false, backWaypoints = null } = {}) {
  const nodes = [['start', 140, 48], ['load', 180, 56], ['update', 180, 56], ['check', 170, 110], ['write', 180, 56], ['end', 140, 48]]
    .map(([id, w, h]) => ({ id, w, h }));
  const edges = [['f1', 'start', 'load'], ['f2', 'load', 'update'], ['f3', 'update', 'check'], ['f4', 'check', 'end'],
    ['f5', 'update', 'write'], ['back', 'check', 'update']].map(([id, from, to]) => ({ id, from, to }));
  if (backWaypoints) edges[5].waypoints = backWaypoints;
  if (extraBack) edges.push({ id: 'back2', from: 'end', to: 'load' });
  const proj = normalizeProject({
    project: { id: 'flow' }, graph: { nodes: [], edges: [] },
    diagrams: [{ meta: { id: 'd' }, layout: { algorithm: 'layered', direction, ...layout }, nodes, edges,
      groups: [{ id: 'loop', kind: 'container', label: 'repeat', members: ['update', 'check'], pad: 30 }] }],
  });
  return proj.diagrams[0];
}
const rectOf = r => ({ x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h });
const edge = (d, id) => d.edges.find(e => e.id === id);
const node = (d, id) => d.nodes.find(n => n.id === id);

for (const direction of ['TB', 'LR']) {
  const d = flowDiagram({ direction });
  const pts = edgePolyline(d, edge(d, 'back'));
  const lr = direction === 'LR';
  const a = node(d, 'check'), b = node(d, 'update');
  const others = d.nodes.filter(n => n !== a && n !== b).map(rectOf);
  ok(`§67 #1 ${direction}: the back edge gets its own route`, !!backEdgeRoute(d, edge(d, 'back')) && pts?.length >= 4);
  ok(`§67 #1 ${direction}: the route crosses no other box`, pts && pathHitCount(pts, others) === 0, JSON.stringify(pts));
  // 自分の 2 箱も、端点の辺以外では貫かない（線の中間部分だけを見る）
  ok(`§67 #1 ${direction}: the route does not run through its own boxes`, pts && pathHitCount(pts.slice(1, -1), [rectOf(a), rectOf(b)]) === 0);
  const side = lr ? 'bottom' : 'right';
  const first = pts[0], last = pts[pts.length - 1];
  ok(`§67 #1 ${direction}: leaves from the source's ${side} side and enters the target's ${side} side`,
    lr ? (Math.abs(first.y - (a.y + a.h)) < 1 && Math.abs(last.y - (b.y + b.h)) < 1)
       : (Math.abs(first.x - (a.x + a.w)) < 1 && Math.abs(last.x - (b.x + b.w)) < 1), JSON.stringify([first, last]));
  const fr = groupRect(d, d.groups[0]);
  const lane = lr ? Math.max(...pts.map(p => p.y)) : Math.max(...pts.map(p => p.x));
  ok(`§67 #1 ${direction}: the lane runs outside the loop frame`, lane > (lr ? fr.y + fr.h : fr.x + fr.w), `lane=${lane}`);
  ok(`§67 #1 ${direction}: every segment is axis-aligned`,
    pts.every((p, i) => i === 0 || p.x === pts[i - 1].x || p.y === pts[i - 1].y));
}

// 前向きの線・layered 以外・手で引いた経由点は従来どおり
{
  const d = flowDiagram();
  ok('§67 #1: forward edges are not treated as back edges', d.edges.filter(e => e.id !== 'back').every(e => !backEdgeRoute(d, e)));
  const wp = [{ x: 900, y: 300 }, { x: 900, y: 100 }];
  const dw = flowDiagram({ backWaypoints: wp });
  const pw = edgePolyline(dw, edge(dw, 'back'));
  ok('§67 #1: an edge with hand-drawn waypoints keeps them', !backEdgeRoute(dw, edge(dw, 'back')) &&
    pw[1].x === 900 && pw[2].y === 100);
  const dg = flowDiagram();
  dg.layout = { ...dg.layout, algorithm: 'grid' };
  ok('§67 #1: non-layered diagrams are untouched', !backEdgeRoute(dg, edge(dg, 'back')));
  const ds = flowDiagram();
  edge(ds, 'back').kind = 'straight';
  ok('§67 #1: a straight edge stays straight', !backEdgeRoute(ds, edge(ds, 'back')));
}

// 上を向くだけの線（帯の折り返し・手置き）はループを閉じないので戻り線ではない
{
  const proj = normalizeProject({ project: { id: 'up' }, graph: { nodes: [], edges: [] },
    diagrams: [{ meta: { id: 'd' }, layout: { algorithm: 'layered', direction: 'TB' },
      nodes: [{ id: 'p', x: 0, y: 300, w: 120, h: 50 }, { id: 'q', x: 0, y: 0, w: 120, h: 50 }],
      edges: [{ id: 'pq', from: 'p', to: 'q' }] }] });
  const d = proj.diagrams[0];
  ok('§67 #1: an upward edge that closes no loop is not a back edge', !backEdgeRoute(d, edge(d, 'pq')));
}

// 戻り線が 2 本: 短い方が内側の通り道
{
  const d = flowDiagram({ extraBack: true });
  const p1 = edgePolyline(d, edge(d, 'back')), p2 = edgePolyline(d, edge(d, 'back2'));
  const l1 = Math.max(...p1.map(p => p.x)), l2 = Math.max(...p2.map(p => p.x));
  ok('§67 #1: with two back edges the shorter one takes the inner lane', l1 < l2, `back=${l1} back2=${l2}`);
  const others2 = d.nodes.filter(n => n.id !== 'end' && n.id !== 'load').map(rectOf);
  ok('§67 #1: the outer back edge crosses no box either', pathHitCount(p2, others2) === 0, JSON.stringify(p2));
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra && !r.pass ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
