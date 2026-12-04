#!/usr/bin/env node
// columns.test.mjs — layered の列の折り返し（GRAPH_CONTRACT.md §69）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/columns.test.mjs
// 設計: back_edge.test.mjs と同じトーン。データは架空の長いフローチャート（fixtures/flow_wrap.json）。

import { readFileSync } from 'node:fs';
import { setLayoutEngine, normalizeProject, projectToJSON, validate, sizingOf, langText, TIER_FONT, groupRect } from '../src/model.js';
import { layoutGraph, setLayoutScreen } from '../src/layout_algos.js';
import { edgePolyline } from '../src/layout.js';

setLayoutEngine(layoutGraph);

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const raw = JSON.parse(readFileSync(new URL('./fixtures/flow_wrap.json', import.meta.url), 'utf8'));
const load = (layout) => { const r = structuredClone(raw); Object.assign(r.diagrams[0].layout, layout); return normalizeProject(r).diagrams[0]; };
const real = d => d.nodes.filter(n => !n.__colMark);
// 列＝x の範囲が重ならない箱のかたまり
const columnsOf = d => {
  const ns = real(d).slice().sort((a, b) => a.x - b.x), cols = [];
  for (const n of ns) { const c = cols.at(-1); if (c && n.x < c.x2) { c.ids.push(n.id); c.x2 = Math.max(c.x2, n.x + n.w); } else cols.push({ ids: [n.id], x2: n.x + n.w }); }
  return cols.map(c => c.ids);
};
const colOf = (cols, id) => cols.findIndex(c => c.includes(id));

{
  const d = load({});
  const cols = columnsOf(d);
  ok('§69: columns "auto" wraps the long flowchart into 2–4 columns', cols.length >= 2 && cols.length <= 4, JSON.stringify(cols));
  ok('§69: the loop frame is not cut (its members share a column)', colOf(cols, 'a3') === colOf(cols, 'a4'));
  ok('§69: a branch is not cut (the decision and both sides share a column)',
    colOf(cols, 'b2') === colOf(cols, 'b3') && colOf(cols, 'b3') === colOf(cols, 'b4'));
  ok('§69: cuts land before boxes marked breakBefore', ['eb', 'ec'].every(id => colOf(cols, id) > 0 && cols[colOf(cols, id)].length &&
    real(d).filter(n => cols[colOf(cols, id)].includes(n.id)).every(n => n.y >= d.nodes.find(x => x.id === id).y)), JSON.stringify(cols));
  const xs = d.nodes.map(n => [n.x, n.x + n.w]), ys = d.nodes.map(n => [n.y, n.y + n.h]);
  const W = Math.max(...xs.map(v => v[1])) - Math.min(...xs.map(v => v[0])), H = Math.max(...ys.map(v => v[1])) - Math.min(...ys.map(v => v[0]));
  const one = load({ columns: undefined });
  const W1 = Math.max(...one.nodes.map(n => n.x + n.w)) - Math.min(...one.nodes.map(n => n.x)), H1 = Math.max(...one.nodes.map(n => n.y + n.h)) - Math.min(...one.nodes.map(n => n.y));
  ok('§69/§134: the wrapped shape fits a 3:2 screen larger than one column', 1 / Math.max(W / 1.5, H) > 1 / Math.max(W1 / 1.5, H1), `${W}x${H} vs ${W1}x${H1}`);
  const marks = d.nodes.filter(n => n.__colMark);
  ok('§69: one pair of ①② marks per cut', marks.length === 2 * (cols.length - 1) && marks[0].label === '①', marks.map(n => n.label).join(''));
  const crossing = d.edges.filter(e => e.__viaOut);
  ok('§69: each crossing edge is drawn only down to its mark', crossing.length === cols.length - 1 && crossing.every(e => {
    const pts = edgePolyline(d, e), m = d.nodes.find(n => n.id === e.__viaOut), end = pts.at(-1);
    return end.x >= m.x - 1 && end.x <= m.x + m.w + 1 && end.y >= m.y - 1 && end.y <= m.y + m.h + 1;
  }));
  ok('§69: real boxes do not overlap the marks', marks.every(m => real(d).every(n => m.x + m.w <= n.x || n.x + n.w <= m.x || m.y + m.h <= n.y || n.y + n.h <= m.y)));
  const saved = JSON.stringify(projectToJSON(normalizeProject(structuredClone(raw))));
  ok('§69: marks and their edges are not saved', !saved.includes('~col') && !saved.includes('__viaOut') && !saved.includes('__colMark'));
  ok('§69: deterministic', JSON.stringify(load({}).nodes.map(n => [n.id, n.x, n.y])) === JSON.stringify(d.nodes.map(n => [n.id, n.x, n.y])));
}
{
  const d = load({ columns: 2 });
  ok('§69: a number fixes the column count', columnsOf(d).length === 2, JSON.stringify(columnsOf(d)));
  const n = load({ columns: undefined });
  ok('§69: no columns gives one column and no marks', columnsOf(n).length === 1 && !n.nodes.some(x => x.__colMark));
  const lr = load({ direction: 'LR' });
  ok('§69: LR diagrams are not wrapped (TB only)', !lr.nodes.some(x => x.__colMark));
}

// 列に分かれても、戻り線は自分の列の中を回る（隣の列の戻り線の通り道に押し出されない）
{
  const r = structuredClone(raw);
  // 1 列目に長い戻り線、2 列目に短い戻り線（短い方から通り道を決めるので、以前は 1 列目が 2 列目の外へ押し出された）
  r.diagrams[0].edges.push({ id: 'elong', from: 'a4', to: 'a1', line: 'dashed' }, { id: 'eback2', from: 'b2', to: 'b1', line: 'dashed' });
  const d = normalizeProject(r).diagrams[0];
  const cols = columnsOf(d);
  const ca = colOf(cols, 'a4'), cb = colOf(cols, 'b4');
  const pts = edgePolyline(d, d.edges.find(e => e.id === 'elong'));
  const nextLeft = Math.min(...real(d).filter(n => cols[ca + 1]?.includes(n.id)).map(n => n.x));
  ok('§69: a back edge stays inside its own column', ca !== cb && Math.max(...pts.map(p => p.x)) < nextLeft, `lane=${Math.max(...pts.map(p => p.x))} next=${nextLeft}`);
}

// 孤立した箱（注記）は、列に折り返した図では右端の列のさらに右へ・上揃えで置く
{
  const r = structuredClone(raw);
  r.diagrams[0].nodes.push({ id: 'memo', type: 'note', w: 300, h: 70 });
  const d = normalizeProject(r).diagrams[0];
  const memo = d.nodes.find(n => n.id === 'memo');
  const others = real(d).filter(n => n.id !== 'memo');
  const right = Math.max(...others.map(n => n.x + n.w)), top = Math.min(...others.map(n => n.y));
  ok('§69: an isolated note goes to the right of the last column, at the top', memo.x > right && Math.abs(memo.y - top) < 1, JSON.stringify({ x: memo.x, y: memo.y, right, top }));
}

// layout のある図では座標を書かないのが普通なので「x,y 未指定」を警告しない（layout: none は従来どおり警告）
{
  const w = layout => validate({ meta: { id: 'v' }, layout, nodes: [{ id: 'p' }], edges: [] }).warnings.filter(m => m.includes('x,y'));
  ok('§69: a layered diagram does not warn about missing x,y', w({ algorithm: 'layered' }).length === 0);
  ok('§69: layout none still warns about missing x,y', w({ algorithm: 'none' }).length === 1);
}

// §134 フローの字を大きく: 列数は §132 の「表示の倍率」で選ぶ・既定で 22px の字・段の間を詰める・枠の中も同じ大きさ
{
  const fit = (d, S) => {
    const xs = d.nodes.map(n => [n.x, n.x + n.w]), ys = d.nodes.map(n => [n.y, n.y + n.h]);
    const W = Math.max(...xs.map(v => v[1])) - Math.min(...xs.map(v => v[0])), H = Math.max(...ys.map(v => v[1])) - Math.min(...ys.map(v => v[0]));
    return { W, H, s: 1 / Math.max(W / S, H) };
  };
  for (const S of [0.75, 1.5]) {
    setLayoutScreen(S);
    const d = load({}), best = fit(d, S);
    let worse = true;
    for (const k of [1, 2, 3, 4]) { const o = fit(load({ columns: k }), S); if (o.s > best.s * 1.08) worse = false; }
    ok(`§134: at screen ${S}, "auto" columns fit about as large as any fixed column count`, worse, JSON.stringify(best));
  }
  setLayoutScreen(0.75);
  const nCols = columnsOf(load({})).length;
  setLayoutScreen(1.5);
  ok('§134: a tall free area folds into no more columns than a wide one', nCols <= columnsOf(load({})).length);
  const d = load({});
  ok('§134: a flow defaults to importance sizing', sizingOf(d) === 'importance');
  ok('§134: "sizing: none" keeps the old size', sizingOf(load({ sizing: 'none' })) === 'none');
  const sz = real(d).filter(n => n.__tierFont).map(n => n.__tierFont);
  ok('§134: every box in a flow (inside loop frames too) has the same 22px-tier font', sz.length > 3 && sz.every(v => v === sz[0]), JSON.stringify([...new Set(sz)]));
  const sp = load({ rankSep: 90 }), tight = load({});
  ok('§134: a flow packs ranks tighter than rankSep 90 by default', fit(tight, 1).H < fit(sp, 1).H, `${fit(tight, 1).H} vs ${fit(sp, 1).H}`);
  setLayoutScreen(1.5);
  ok('§134: a bilingual note inside brackets keeps the bracket closed', langText('np.linalg.solve（直接法 / direct）', 'ja') === 'np.linalg.solve（直接法）' &&
    langText('np.linalg.solve（直接法 / direct）', 'en') === 'np.linalg.solve（direct）');
}

// §135 長いループの枠は列の途中で折り返し、枠は列ごとの部分（続きは「… 名前」）に、戻り線は印で繋ぐ
{
  const ids = Array.from({ length: 16 }, (_, i) => `s${i}`);
  const loop = ids.slice(3, 15);
  const raw2 = { project: { id: 'p' }, diagrams: [{ meta: { id: 'loop' }, layout: { algorithm: 'layered', direction: 'TB', columns: 'auto' },
    nodes: ids.map(id => ({ id, label: id, w: 180, h: 48 })),
    edges: [...ids.slice(1).map((id, i) => ({ id: `e${i}`, from: ids[i], to: id })), { id: 'back', from: 's14', to: 's3', line: 'dashed' }],
    groups: [{ id: 'L', kind: 'container', label: '周波数ごと / per frequency', members: loop }] }] };
  setLayoutScreen(1.5);
  const p2 = normalizeProject(structuredClone(raw2)), d = p2.diagrams[0];
  const cols = new Set(loop.map(id => d.nodes.find(n => n.id === id).__col));
  ok('§135: a loop frame that sets the height is folded across columns', cols.size >= 2, JSON.stringify([...cols]));
  const parts = d.groups.filter(g => g.id === 'L' || g.__splitOf === 'L');
  ok('§135: the frame is drawn as one part per column, the later ones labelled "… name"', parts.length === cols.size &&
    parts.filter(g => g.__splitOf).every(g => g.label.startsWith('… ')));
  const rects = parts.map(g => groupRect(d, g));
  const outside = d.nodes.filter(n => !loop.includes(n.id) && !n.__colMark);
  const hit = (r, n) => n.x < r.x + r.w && n.x + n.w > r.x && n.y < r.y + r.h && n.y + n.h > r.y;
  ok('§135: no frame part covers a box outside the loop', rects.every(r => outside.every(n => !hit(r, n))));
  const back = d.edges.find(e => e.id === 'back');
  ok('§135: the loop-back edge across columns goes through a pair of marks', !!back.__viaOut && d.edges.some(e => e.__derived && e.to === 's3' && e.line === 'dashed'));
  const marks = d.nodes.filter(n => n.__colMark), boxes = d.nodes.filter(n => !n.__colMark);
  ok('§135: marks do not overlap boxes', marks.every(m => boxes.every(b => !hit(m, b))));
  const saved = JSON.parse(projectToJSON(p2)).diagrams[0];
  ok('§135: saving keeps the one frame with all its members', saved.groups.length === 1 && saved.groups[0].members.length === loop.length);
  setLayoutScreen(0.75);
  const short = normalizeProject(structuredClone(raw)).diagrams[0];
  ok('§135: a short loop is still kept whole (§69)', ['a3', 'a4'].every(id => short.nodes.find(n => n.id === id).__col === short.nodes.find(n => n.id === 'a3').__col));
  setLayoutScreen(1.5);
}

ok('§137: diagrams that place frames as blocks default to importance sizing', sizingOf({ layout: { algorithm: 'layered', groupBlocks: true } }) === 'importance' && sizingOf({ layout: { algorithm: 'layered', groupBlocks: true, sizing: 'none' } }) === 'none');

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra && !r.pass ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
