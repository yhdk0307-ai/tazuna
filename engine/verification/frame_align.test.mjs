#!/usr/bin/env node
// frame_align.test.mjs — ループの枠の中の箱を縦にそろえる（GRAPH_CONTRACT.md §156）
//
// 使い方: cd tools/diagram_engine && node verification/frame_align.test.mjs
// データは架空: 始め → 読む → [更新 → 判断?] のループ、更新から枠の外の「記録」へも線が出る。

import { setLayoutEngine, normalizeProject } from '../src/model.js';
import { layoutGraph } from '../src/layout_algos.js';

setLayoutEngine(layoutGraph);
const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const make = (direction, withOutside = true) => ({
  project: { id: 'frame-align', title: 'test' },
  graph: { nodes: [], edges: [] },
  diagrams: [{
    meta: { id: 'flow' }, layout: { algorithm: 'layered', direction },
    nodes: [
      { id: 'start', type: 'ellipse', label: 'Start', w: 140, h: 48 },
      { id: 'read', type: 'rounded', label: 'Read', w: 180, h: 56 },
      { id: 'upd', type: 'rounded', label: 'Update', w: 180, h: 56 },
      { id: 'chk', type: 'diamond', label: 'Done?', w: 170, h: 110 },
      ...(withOutside ? [{ id: 'log', type: 'rounded', label: 'Log', w: 180, h: 56 }] : []),
      { id: 'end', type: 'ellipse', label: 'End', w: 140, h: 48 },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'read' }, { id: 'e2', from: 'read', to: 'upd' },
      { id: 'e3', from: 'upd', to: 'chk' }, { id: 'e4', from: 'chk', to: 'end', label: 'yes' },
      ...(withOutside ? [{ id: 'e5', from: 'upd', to: 'log' }] : []),
      { id: 'back', from: 'chk', to: 'upd', label: 'no' },
    ],
    groups: [{ id: 'loop', kind: 'container', label: 'loop', members: ['upd', 'chk'], pad: 30 }],
  }],
});
const lay = (dir, o) => { const d = normalizeProject(make(dir, o)).diagrams[0]; return new Map(d.nodes.map(n => [n.id, n])); };

for (const dir of ['TB', 'LR']) {
  const n = lay(dir);
  const h = dir === 'LR';
  const mid = id => h ? n.get(id).y + n.get(id).h / 2 : n.get(id).x + n.get(id).w / 2;
  ok(`${dir}: update and decision share one axis`, Math.abs(mid('upd') - mid('chk')) < 0.5, `${mid('upd')} / ${mid('chk')}`);
  const lo = id => h ? n.get(id).y : n.get(id).x;
  const hi = id => h ? n.get(id).y + n.get(id).h : n.get(id).x + n.get(id).w;
  const F1 = Math.min(lo('upd'), lo('chk')) - 30, F2 = Math.max(hi('upd'), hi('chk')) + 30;
  ok(`${dir}: outside box stays outside the frame`, hi('log') <= F1 || lo('log') >= F2, `log ${lo('log')}-${hi('log')} frame ${F1}-${F2}`);
  for (const id of n.keys()) ok(`${dir}: ${id} has non-negative coords`, n.get(id).x >= 0 && n.get(id).y >= 0);
}
{
  // 枠の外の箱が並ばない図は、§156 の前後で変わらない（枠のメンバーだけの段は中央寄せのまま）
  const n = lay('TB', false);
  const mid = id => n.get(id).x + n.get(id).w / 2;
  ok('TB without outside box: all centered on one axis', ['start', 'read', 'upd', 'chk', 'end'].every(id => Math.abs(mid(id) - mid('upd')) < 0.5));
}

let fail = 0;
for (const r of results) { if (!r.pass) fail++; console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.pass ? '' : '  ' + r.extra}`); }
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
