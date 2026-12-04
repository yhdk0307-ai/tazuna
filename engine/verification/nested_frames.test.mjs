#!/usr/bin/env node
// nested_frames.test.mjs — 枠の入れ子（GRAPH_CONTRACT.md §155）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/nested_frames.test.mjs
// データは架空（fixtures/nested_frames.json）: core ⊃ solver ⊃ kernel、core ⊃ io、ほかに app・report。

import { readFileSync } from 'node:fs';
import { setLayoutEngine, normalizeProject, groupRect } from '../src/model.js';
import { layoutGraph, frameParents } from '../src/layout_algos.js';

setLayoutEngine(layoutGraph);
const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const raw = JSON.parse(readFileSync(new URL('./fixtures/nested_frames.json', import.meta.url), 'utf8'));
const load = (mut = () => {}) => { const r = structuredClone(raw); mut(r); return normalizeProject(r).diagrams[0]; };
const inside = (o, i, m = 0) => o.x <= i.x - m && o.y <= i.y - m && o.x + o.w >= i.x + i.w + m && o.y + o.h >= i.y + i.h + m;
const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

{
  const par = frameParents(raw.groups);
  ok('§155: parents are read from members (the smallest frame that holds all of them)',
    par.get('solver') === 'core' && par.get('io') === 'core' && par.get('kernel') === 'solver' && !par.has('core') && !par.has('app'), JSON.stringify([...par]));
  const same = frameParents([{ id: 'a', members: ['x', 'y'] }, { id: 'b', members: ['x', 'y'] }]);
  ok('§155: two frames with the same members are not nested', same.size === 0);
  const part = frameParents([{ id: 'a', members: ['x', 'y'] }, { id: 'b', members: ['y', 'z'] }]);
  ok('§155: frames that only overlap are not nested', part.size === 0);
}

for (const dir of ['LR', 'TB']) {
  const d = load(r => { r.layout.direction = dir; });
  const G = id => groupRect(d, d.groups.find(g => g.id === id));
  const N = id => d.nodes.find(n => n.id === id);
  const core = G('core'), solver = G('solver'), io = G('io'), kernel = G('kernel'), app = G('app'), out = G('out');
  ok(`§155 ${dir}: the outer frame holds its inner frames with a margin`, inside(core, solver, 8) && inside(core, io, 8), JSON.stringify({ core, solver, io }));
  ok(`§155 ${dir}: three levels work (core ⊃ solver ⊃ kernel)`, inside(solver, kernel, 8));
  ok(`§155 ${dir}: sibling inner frames do not overlap`, apart(solver, io));
  ok(`§155 ${dir}: the outer frame does not overlap the other frames`, apart(core, app) && apart(core, out));
  ok(`§155 ${dir}: the outer title has its own row above the inner frame`, solver.y - core.y >= 30 && kernel.y - solver.y >= 30, `${solver.y - core.y} ${kernel.y - solver.y}`);
  ok(`§155 ${dir}: every box sits inside its own frame only`,
    ['solve', 'mesh'].every(id => inside(solver, N(id)) && !inside(kernel, N(id)) && !inside(io, N(id))) && ['matrix', 'conv'].every(id => inside(kernel, N(id))) &&
    ['read', 'write'].every(id => inside(io, N(id)) && !inside(solver, N(id))) && ['cli', 'api', 'log', 'plot'].every(id => !inside(core, N(id))));
  const boxes = d.nodes;
  ok(`§155 ${dir}: no two boxes overlap`, boxes.every((a, i) => boxes.every((b, j) => j <= i || apart(a, b))));
}

// 入れ子の無い図は今までと同じ配置
{
  const flat = r => { r.groups = r.groups.filter(g => g.id !== 'core' && g.id !== 'kernel'); };
  const a = load(flat), b = load(flat);
  ok('§155: a diagram without nested frames is laid out the same way twice', JSON.stringify(a.nodes.map(n => [n.x, n.y])) === JSON.stringify(b.nodes.map(n => [n.x, n.y])));
  ok('§155: without nesting no frame holds another', frameParents(a.groups).size === 0);
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra && !r.pass ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
