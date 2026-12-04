#!/usr/bin/env node
// fold.test.mjs — 全体表示で字が 目標（10px） に届かない図を自動で畳む（GRAPH_CONTRACT.md §141）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/fold.test.mjs
// データは架空の「枠 6 つ × 箱 9 つ」の図（その場で作る）。

import { setLayoutEngine, normalizeProject, projectToJSON, diagramTextSize, FOLD_TARGET_PX, boxOverlaps } from '../src/model.js';
import { quietEdgesOn } from '../src/renderers/renderer.js';
import { layoutGraph, setLayoutScreen } from '../src/layout_algos.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
setLayoutEngine(layoutGraph);
setLayoutScreen(1);

const raw = (layout = {}) => {
  const nodes = [], edges = [], groups = [];
  for (let f = 0; f < 6; f++) {
    const ms = Array.from({ length: f === 0 ? 2 : 9 }, (_, i) => `f${f}_${i}`);
    ms.forEach(id => nodes.push({ id, label: `Module ${id}` }));
    groups.push({ id: `G${f}`, kind: 'container', label: `Group ${f} — what it does`, members: ms });
    for (let i = 1; i < ms.length; i++) edges.push({ id: `e${f}_${i}`, from: ms[0], to: ms[i] });
    if (f) edges.push({ id: `x${f}`, from: `f${f - 1}_0`, to: ms[0] });
  }
  return { project: { id: 'P', title: 'fold' }, diagrams: [{ meta: { id: 'd' }, layout: { algorithm: 'layered', direction: 'TB', groupBlocks: true, ...layout }, nodes, edges, groups }] };
};
const measure = d => diagramTextSize(d, { screen: 1, height: 800 })?.px ?? 0;
const folds = d => d.nodes.filter(n => n.__fold).map(n => n.__fold);

const off = normalizeProject(raw({ fold: false })).diagrams[0];
const on = normalizeProject(raw()).diagrams[0];
ok('§141: the test diagram is below the target without folding', measure(off) < FOLD_TARGET_PX, measure(off).toFixed(1));
ok('§141: frames are folded until the names reach the target', folds(on).length >= 1 && measure(on) >= FOLD_TARGET_PX, `${folds(on).join(',')} ${measure(on).toFixed(1)}px`);
ok('§141: a folded frame is one box with ▸N (the number of boxes inside)', on.nodes.filter(n => n.__fold).every(n => n.__childCount >= 2 && n.__expanded === false));
ok('§141: the folded box shows the frame name before " — "', on.nodes.filter(n => n.__fold).every(n => !String(n.label).includes('—')));
ok('§141: no edge points to a hidden box', on.edges.every(e => on.nodes.some(n => n.id === String(e.from).split(':')[0]) && on.nodes.some(n => n.id === String(e.to).split(':')[0])));
ok('§141: the small frame (2 boxes) is not folded first', !folds(on).includes('G0') || folds(on).length >= 5);
ok('§141: layout.fold false keeps every frame open', folds(off).length === 0);

// 保存は畳む前の形
const saved = JSON.parse(projectToJSON(normalizeProject(raw())));
const orig = raw();
ok('§141: saving keeps the original boxes, edges and frames', saved.diagrams[0].nodes.length === orig.diagrams[0].nodes.length &&
  saved.diagrams[0].edges.length === orig.diagrams[0].edges.length && saved.diagrams[0].groups.length === orig.diagrams[0].groups.length &&
  !saved.diagrams[0].nodes.some(n => String(n.id).startsWith('~fold~')));

// 開いた枠は畳まない・開いても別の枠が新しく畳まれない
const first = folds(on)[0];
const opened = normalizeProject(raw({ unfolded: [first] })).diagrams[0];
ok('§141: an opened frame (layout.unfolded) stays open', !folds(opened).includes(first));
ok('§141: opening a frame does not fold another frame', folds(opened).every(id => folds(on).includes(id)));
const og = opened.groups.find(g => g.id === first);
ok('§141: an opened frame has ▾ to fold it again', og && og.__expanded && og.__nodeId === `~fold~${first}`);

// §142 枠の無い線の図は、親フォルダごとの仮の枠で畳む
{
  const gnodes = [{ id: 'root', type: 'folder', name: 'root' }];
  const nodes = [], edges = [];
  for (let f = 0; f < 8; f++) {
    gnodes.push({ id: `root/dir${f}`, type: 'folder', name: `dir${f}`, parent: 'root' });
    for (let i = 0; i < 6; i++) {
      const id = `root/dir${f}/file${i}.js`;
      gnodes.push({ id, type: 'file', name: `file${i}.js`, parent: `root/dir${f}` });
      if (i) edges.push({ id: `${id}>`, from: id, to: `root/dir${f}/file0.js`, rel: 'imports' });
    }
    if (f) edges.push({ id: `x${f}`, from: `root/dir${f}/file0.js`, to: `root/dir${f - 1}/file0.js`, rel: 'imports' });
  }
  const rawG = layout => ({ project: { id: 'Q', title: 'dirs' }, graph: { nodes: gnodes, edges },
    diagrams: [{ meta: { id: 'imp' }, layout: { algorithm: 'layered', direction: 'LR', ...layout }, select: { rels: ['imports'], connectedOnly: true } }] });
  const d0 = normalizeProject(rawG({ fold: false })).diagrams[0];
  const d1 = normalizeProject(rawG({})).diagrams[0];
  ok('§142: a line diagram without frames folds files into their folders', folds(d1).some(id => id.startsWith('~dir~')) && measure(d1) > measure(d0),
    `${measure(d0).toFixed(1)} → ${measure(d1).toFixed(1)}px, ${folds(d1).length} folders`);
  ok('§142: the folder box name has the parent folder too', d1.nodes.filter(n => n.__fold).every(n => /\/.+\/$/.test(n.label)), d1.nodes.find(n => n.__fold)?.label);
  ok('§142: folders that stay open are not drawn as frames', !d1.groups.some(g => g.__dirFold));
  const saved2 = JSON.parse(projectToJSON(normalizeProject(rawG({}))));
  ok('§142: saving keeps the view as it was (no folder frames, no folded boxes)', !(saved2.diagrams[0].groups || []).length && !(saved2.diagrams[0].nodes || []).length);
}

// §142 同じフォルダの畳んだ箱が 2 つにならない（直下のファイルと子フォルダを別々に畳まない）
{
  const gnodes = [{ id: 'r', type: 'folder', name: 'r' }], edges = [];
  for (let i = 0; i < 4; i++) gnodes.push({ id: `r/top${i}.js`, type: 'file', name: `top${i}.js`, parent: 'r' });
  for (let f = 0; f < 6; f++) {
    gnodes.push({ id: `r/d${f}`, type: 'folder', name: `d${f}`, parent: 'r' });
    for (let i = 0; i < 5; i++) gnodes.push({ id: `r/d${f}/m${i}.js`, type: 'file', name: `m${i}.js`, parent: `r/d${f}` });
    for (let i = 1; i < 5; i++) edges.push({ id: `e${f}${i}`, from: `r/d${f}/m${i}.js`, to: `r/d${f}/m0.js`, rel: 'imports' });
    edges.push({ id: `t${f}`, from: `r/top${f % 4}.js`, to: `r/d${f}/m0.js`, rel: 'imports' });
  }
  for (let i = 1; i < 4; i++) edges.push({ id: `tt${i}`, from: `r/top${i}.js`, to: 'r/top0.js', rel: 'imports' });
  const d = normalizeProject({ project: { id: 'R', title: 'r' }, graph: { nodes: gnodes, edges },
    diagrams: [{ meta: { id: 'imp' }, layout: { algorithm: 'layered', direction: 'LR' }, select: { rels: ['imports'], connectedOnly: true } }] }).diagrams[0];
  const ids = d.nodes.map(n => n.id);
  ok('§142: no two boxes have the same id after folding folders', new Set(ids).size === ids.length, folds(d).join(','));
  ok('§142: no boxes overlap after folding folders', boxOverlaps(d).length === 0);
}

// §145 手で置いた図には重要度の大きさ（sizing）を当てない・重なりの検査
{
  const nodes = [0, 1, 2].map(i => ({ id: `h${i}`, label: `data/a_rather_long_folder_name_${i}/view/`, x: 60, y: 90 + i * 75, w: 270, h: 60 }));
  const d = normalizeProject({ project: { id: 'H', title: 'h' }, diagrams: [{ meta: { id: 'hand' }, layout: { sizing: 'importance' }, nodes, edges: [] }] }).diagrams[0];
  ok('§145: a hand-placed diagram keeps the box sizes it declares', d.nodes.every(n => n.w === 270 && n.h === 60), d.nodes.map(n => `${n.w}x${n.h}`).join(' '));
  ok('§145: no overlaps in the hand-placed diagram', boxOverlaps(d).length === 0);
  ok('§145: boxOverlaps finds two boxes on top of each other', boxOverlaps({ nodes: [{ id: 'a', x: 0, y: 0, w: 100, h: 50 }, { id: 'b', x: 50, y: 20, w: 100, h: 50 }] }).length === 1);
}

// §144 線の多い図は指定が無くても線を薄く
{
  const N = k => Array.from({ length: k }, (_, i) => ({ id: `n${i}` }));
  ok('§144: lines >= 1.5 x boxes → quiet', quietEdgesOn({ nodes: N(17), edges: N(26) }) === true);
  ok('§144: a flowchart (lines about 1.3 x boxes) stays dark', quietEdgesOn({ nodes: N(17), edges: N(22) }) === false);
  ok('§144: quietEdges false keeps lines dark', quietEdgesOn({ layout: { quietEdges: false }, nodes: N(4), edges: N(20) }) === false);
  ok('§144: few lines stay dark', quietEdgesOn({ nodes: N(2), edges: N(5) }) === false);
}

let fail = 0;
for (const r of results) { console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.extra ? '  ' + r.extra : ''}`); if (!r.pass) fail++; }
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
