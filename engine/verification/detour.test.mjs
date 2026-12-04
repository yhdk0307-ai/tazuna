#!/usr/bin/env node
// detour.test.mjs — 箱を貫く線の回り道（GRAPH_CONTRACT.md §153）と、線の交わりを飛び越す山（§154）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/detour.test.mjs
// データは架空（座標を直に置いた小さな図）。並べる計算は通さず、通り道の計算だけを確かめる。

import { edgePolyline, pathHitCount, crossingJumps, polylinePath, JUMP_R } from '../src/layout.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const N = (id, x, y, w = 160, h = 50) => ({ id, x, y, w, h, label: id });
const E = (id, from, to, more = {}) => ({ id, from, to, kind: 'orthogonal', ...more });
const M = (nodes, edges, layout = {}) => ({ layout: { algorithm: 'layered', direction: 'LR', ...layout }, nodes, edges, groups: [] });
const R = n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h });
const hits = (m, e) => pathHitCount(edgePolyline(m, e), m.nodes.filter(n => n.id !== e.from && n.id !== e.to).map(R));
const axis = pts => pts.every((p, i) => i === 0 || p.x === pts[i - 1].x || p.y === pts[i - 1].y);

// 1) 同じ行の間に箱がある（LR）: まっすぐの線は貫く → 回り道は貫かない
{
  const nodes = [N('a', 0, 0), N('mid', 300, 0), N('b', 600, 0)], e = E('e1', 'a', 'b');
  const off = M(nodes, [e], { detour: false }), on = M(nodes, [e]);
  ok('§153: without the detour the line crosses the box in between', hits(off, e) > 0);
  ok('§153: the detour crosses no box', hits(on, e) === 0, JSON.stringify(edgePolyline(on, e)));
  ok('§153: the detour is axis-aligned', axis(edgePolyline(on, e)));
  const pts = edgePolyline(on, e), A = nodes[0], B = nodes[2];
  ok('§153: it still starts on the source box and ends on the target box',
    pts[0].x >= A.x && pts[0].x <= A.x + A.w && pts[0].y >= A.y && pts[0].y <= A.y + A.h && pts.at(-1).x >= B.x && pts.at(-1).x <= B.x + B.w && pts.at(-1).y >= B.y && pts.at(-1).y <= B.y + B.h);
}
// 2) 貫かない線は 1px も変わらない
{
  const nodes = [N('a', 0, 0), N('b', 300, 120), N('far', 0, 400)], e = E('e1', 'a', 'b');
  const p1 = edgePolyline(M(nodes, [e], { detour: false }), e), p2 = edgePolyline(M(nodes, [e]), e);
  ok('§153: a line that crosses no box keeps its route', JSON.stringify(p1) === JSON.stringify(p2));
}
// 3) 縦向き（TB）でも効く。§70（段を飛ばす線）で直る線は §70 の形のまま
{
  const nodes = [N('a', 0, 0), N('mid', 300, 0), N('b', 600, 0)], e = E('e1', 'a', 'b');
  ok('§153: TB diagrams are covered too', hits(M(nodes, [e], { direction: 'TB' }), e) === 0);
}
// 4) 折り返しの線（LR で行き先が左下の次の行）: 行き先の真上に箱があっても貫かない
{
  const nodes = [N('a', 700, 0), N('b', 0, 300), N('lid', -40, 200, 240, 50), N('wall', 300, 60, 160, 50)], e = E('e1', 'a', 'b');
  ok('§153: the wrap line crosses a box when the detour is off', hits(M(nodes, [e], { detour: false }), e) > 0);
  ok('§153: the wrap line goes around (two lanes, another side of the target)', hits(M(nodes, [e]), e) === 0, JSON.stringify(edgePolyline(M(nodes, [e]), e)));
}
// 5) 手で引いた経由点・直線・layered 以外は触らない
{
  const nodes = [N('a', 0, 0), N('mid', 300, 0), N('b', 600, 0)];
  const wp = E('e1', 'a', 'b', { waypoints: [{ x: 380, y: 25 }] });
  ok('§153: hand-drawn waypoints are kept', edgePolyline(M(nodes, [wp]), wp).some(p => p.x === 380 && p.y === 25));
  const st = E('e2', 'a', 'b', { kind: 'straight' });
  ok('§153: straight lines are kept', edgePolyline(M(nodes, [st]), st).length === 2);
  const e = E('e3', 'a', 'b'), hand = { layout: {}, nodes, edges: [e], groups: [] };
  ok('§153: hand-placed diagrams are untouched', hits(hand, e) > 0);
}
// 6) §154 交わりを飛び越す山
{
  const h = { id: 'h', from: 'a', to: 'b', pts: [{ x: 0, y: 100 }, { x: 400, y: 100 }] };
  const v = { id: 'v', from: 'c', to: 'd', pts: [{ x: 200, y: 0 }, { x: 200, y: 200 }] };
  const j = crossingJumps([h, v]);
  ok('§154: the horizontal line gets one jump at the crossing', j.get('h')?.length === 1 && j.get('h')[0].x === 200 && j.get('h')[0].seg === 0);
  ok('§154: the vertical line gets none', !j.has('v'));
  const d = polylinePath(h.pts, 'orthogonal', 8, j.get('h'));
  ok('§154: the path has an arc of the jump radius, bulging up', d.includes(`A${JUMP_R},${JUMP_R} 0 0 1 ${200 + JUMP_R},100`), d);
  ok('§154: without jumps the path is unchanged', polylinePath(h.pts, 'orthogonal') === 'M0,100 L400,100');
  const back = polylinePath([...h.pts].reverse(), 'orthogonal', 8, j.get('h'));
  ok('§154: a right-to-left line bulges up too', back.includes(`A${JUMP_R},${JUMP_R} 0 0 0 ${200 - JUMP_R},100`), back);
  ok('§154: lines from the same source are a branch, not a crossing', crossingJumps([h, { ...v, from: 'a' }]).size === 0);
  ok('§154: lines into the same target are a merge, not a crossing', crossingJumps([h, { ...v, to: 'b' }]).size === 0);
  ok('§154: a crossing next to a corner gets no jump', crossingJumps([h, { ...v, pts: [{ x: 6, y: 0 }, { x: 6, y: 200 }] }]).size === 0);
  ok('§154: a line that only touches (T shape) gets no jump', crossingJumps([h, { ...v, pts: [{ x: 200, y: 0 }, { x: 200, y: 100 }] }]).size === 0);
  const v2 = { id: 'v2', from: 'e', to: 'f', pts: [{ x: 204, y: 0 }, { x: 204, y: 200 }] };
  ok('§154: jumps closer than their width are merged into one', crossingJumps([h, v, v2]).get('h').length === 1);
  const bent = { id: 'k', from: 'a', to: 'b', pts: [{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 400, y: 100 }] };
  const jb = crossingJumps([bent, v]).get('k');
  ok('§154: the jump sits on the right segment of a bent line', jb?.length === 1 && jb[0].seg === 1 && polylinePath(bent.pts, 'orthogonal', 8, jb).includes('A5,5'));
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra && !r.pass ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
