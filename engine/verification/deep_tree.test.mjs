#!/usr/bin/env node
// deep_tree.test.mjs — 何段でも作れる論理の木（GRAPH_CONTRACT.md §146）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/deep_tree.test.mjs
// データは架空の「問い → 主張 → 柱 3 → 根拠 → 要素 → 要素」の木（その場で作る）。
// 親は parent でなく contains の線で持つ（線の順が兄弟の順）。

import { setLayoutEngine, normalizeProject, boxOverlaps } from '../src/model.js';
import { layoutGraph, setLayoutScreen } from '../src/layout_algos.js';
import { edgePolyline } from '../src/layout.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
setLayoutEngine(layoutGraph);
setLayoutScreen(1);

const LONG = 'A long sentence that does not fit on one line of a box that is three hundred pixels wide';
const tree = [['q', 'c'], ['c', 'p3'], ['c', 'p1'], ['c', 'p2'],
  ['p1', 'e1'], ['p1', 'e2'], ['p1', 'e3'], ['p2', 'e4'], ['p2', 'e5'], ['p3', 'e6'], ['p3', 'e7'],
  ['e1', 'x1'], ['e1', 'x2'], ['x1', 'y1'], ['x1', 'y2']];
const ids = [...new Set(tree.flat())];
const build = (sel = {}, node = { w: 300, h: 50, wrap: true }) => normalizeProject({
  project: { id: 'T', title: 'deep tree' },
  graph: {
    nodes: ids.map(id => ({ id, name: id === 'e1' ? LONG : `Box ${id}` })),
    edges: tree.map(([from, to], i) => ({ id: `k${i}`, rel: 'contains', from, to })),
  },
  diagrams: [{
    meta: { id: 'logic_tree' },
    select: { roots: ['q'], rels: ['contains'], depth: 3, ...sel },
    layout: { algorithm: 'tree', direction: 'TB', hierarchyRel: 'contains', ...(node ? { node } : {}) },
    nodes: [{ id: 'e2', entityId: 'e2', sublabel: '→ #4', style: { dash: '6 4' } }], edges: [],
  }],
}).diagrams[0];
const at = (d, id) => d.nodes.find(n => n.id === id);

// 1. parent の無い graph でも contains の線で段を辿る
const shut = build();
const shown = new Set(shut.nodes.map(n => n.id));
ok('§146: depth 3 follows contains edges (question → evidence)', ['q', 'c', 'p1', 'e1', 'e7'].every(id => shown.has(id)), [...shown].join(' '));
ok('§146: deeper points stay folded at first', !shown.has('x1') && !shown.has('y1'));
ok('§146: evidence with points shows ▸N', at(shut, 'e1')?.__childCount === 2, String(at(shut, 'e1')?.__childCount));
ok('§146: hand node without x/y joins the automatic layout', typeof at(shut, 'e2')?.x === 'number' && at(shut, 'e2')?.sublabel === '→ #4');

// 2. 兄弟は線の順（id 順でない）
ok('§146: siblings follow edge order (p3, p1, p2)', at(shut, 'p3').x < at(shut, 'p1').x && at(shut, 'p1').x < at(shut, 'p2').x);

// 3. wrap: 幅は固定・高さは文に合わせる
ok('§146: wrap keeps width at layout.node.w', at(shut, 'e1').w === 300 && at(shut, 'e3').w === 300);
ok('§146: wrap grows height for a long sentence', at(shut, 'e1').h > at(shut, 'e3').h, `${at(shut, 'e1').h} vs ${at(shut, 'e3').h}`);

// 4. 開くと要素を字下げで 1 列に積む（兄弟の根拠は横に散らない）
const open = build({ expanded: ['e1', 'x1'] });
const o = id => at(open, id);
ok('§146: expanded points are shown', ['x1', 'x2', 'y1', 'y2'].every(id => o(id)));
ok('§146: siblings of an expanded evidence stay in one column', o('e1').x === o('e2').x && o('e2').x === o('e3').x, `${o('e1').x} ${o('e2').x} ${o('e3').x}`);
ok('§146: points are indented under their evidence', o('x1').x > o('e1').x && o('x1').x === o('x2').x && o('y1').x > o('x1').x);
ok('§146: the next evidence starts below the opened subtree', o('e2').y > o('y2').y + o('y2').h && o('x2').y > o('y2').y);
ok('§146: pillars stay in a row', o('p3').y === o('p1').y && o('p1').y === o('p2').y);
ok('§146: no overlapping boxes when opened', boxOverlaps(open).length === 0, JSON.stringify(boxOverlaps(open).slice(0, 2)));

// 5. 字下げした子へは左の通り道から横に入る
{
  const e = { id: 'r', from: 'e1', to: 'x1' };
  const pts = edgePolyline(open, e);
  const last = pts[pts.length - 1], prev = pts[pts.length - 2];
  ok('§146: indented child is entered from its left side', last.x === o('x1').x && prev.y === last.y && prev.x < last.x, JSON.stringify(pts));
}

// 6. wrap が無ければ従来どおり（字下げしない）
{
  const plain = build({ expanded: ['e1'] }, null);
  const p = id => at(plain, id);
  ok('§146: without wrap, the outline stacking is off', !(p('e1').x === p('e2').x && p('e2').x === p('e3').x));
}

let fail = 0;
for (const r of results) { console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra ? '  ' + r.extra : ''}`); if (!r.pass) fail++; }
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
