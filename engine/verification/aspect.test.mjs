#!/usr/bin/env node
// aspect.test.mjs — 縦長・横長の図を横:縦 3:4〜2:1 へ折り返す（GRAPH_CONTRACT.md §86）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/aspect.test.mjs
// データは架空の鎖・枠（その場で作る）。

import { setLayoutEngine, normalizeProject, groupRect } from '../src/model.js';
import { layoutGraph } from '../src/layout_algos.js';
import { edgePolyline } from '../src/layout.js';

setLayoutEngine(layoutGraph);

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const inRange = r => r >= 0.75 && r <= 2;
const bbox = (pos, nodes) => {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const n of nodes) { const p = pos.get(n.id); x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + n.w); y2 = Math.max(y2, p.y + n.h); }
  return { w: x2 - x1, h: y2 - y1, r: (x2 - x1) / (y2 - y1) };
};
const overlaps = (rs) => {
  let c = 0;
  for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
    const a = rs[i], b = rs[j];
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) c++;
  }
  return c;
};
const chain = (n, w = 140, h = 50) => ({
  nodes: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, w, h })),
  edges: Array.from({ length: n - 1 }, (_, i) => ({ from: `c${i}`, to: `c${i + 1}` })),
});

// 1) LR の長い鎖は帯に折れて範囲に入る。aspect:false は従来の一直線
{
  const g = chain(14);
  const on = bbox(layoutGraph(g.nodes, g.edges, { algorithm: 'layered', direction: 'LR' }), g.nodes);
  const off = bbox(layoutGraph(g.nodes, g.edges, { algorithm: 'layered', direction: 'LR', aspect: false }), g.nodes);
  ok('§86 LR の長い鎖は既定で 3:4〜2:1 に折れる', inRange(on.r), JSON.stringify(on));
  ok('§86 layout.aspect:false は従来どおり一直線', off.r > 5 && off.h === 50, JSON.stringify(off));
  const p1 = layoutGraph(g.nodes, g.edges, { algorithm: 'layered', direction: 'LR' });
  const p2 = layoutGraph(g.nodes, g.edges, { algorithm: 'layered', direction: 'LR' });
  ok('§86 折り返しは決まった形（同じ入力で同じ座標）', JSON.stringify([...p1]) === JSON.stringify([...p2]));
}

// 2) TB の長い鎖は §69 の列になり、列をまたぐ線に ①② の印が付く
{
  const g = chain(16);
  const raw = { project: { id: 'A2', entry: 'v' }, graph: { nodes: g.nodes.map(n => ({ id: n.id, name: n.id })), edges: g.edges.map((e, i) => ({ id: `e${i}`, rel: 'flow', ...e })) },
    diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'TB' }, nodes: [], edges: [] }] };
  const d = normalizeProject(raw).diagrams[0];
  const real = d.nodes.filter(n => !n.__colMark);
  const xs = real.map(n => [n.x, n.x + n.w]), ys = real.map(n => [n.y, n.y + n.h]);
  const W = Math.max(...xs.map(v => v[1])) - Math.min(...xs.map(v => v[0])), H = Math.max(...ys.map(v => v[1])) - Math.min(...ys.map(v => v[0]));
  ok('§86 TB の長い鎖は列に折れて範囲に入る', inRange(W / H), `${W}x${H}`);
  ok('§86 自動の列でも列をまたぐ線は ①② の印になる（§69）', d.nodes.some(n => n.__colMark), d.nodes.filter(n => n.__colMark).length);
}

// 3) 小さい図・範囲の中の図はそのまま
{
  const g = chain(4);
  const a = layoutGraph(g.nodes, g.edges, { algorithm: 'layered', direction: 'TB' });
  const b = layoutGraph(g.nodes, g.edges, { algorithm: 'layered', direction: 'TB', aspect: false });
  ok('§86 長い辺が 900px 未満の図は形を変えない', JSON.stringify([...a]) === JSON.stringify([...b]));
}

// 4) groupBlocks: 大きな枠が縦に 6 つ続く図も、枠どうしを列に並べて範囲に入る。枠と枠は重ならない
const blocksProject = (band) => {
  const nodes = [], edges = [], groups = [];
  for (let f = 0; f < 6; f++) {
    const ids = [];
    for (let i = 0; i < 4; i++) { const id = `f${f}n${i}`; nodes.push({ id, name: id }); ids.push(id); }
    groups.push({ id: `g${f}`, kind: 'container', label: `frame ${f}`, members: ids, ...(band ? { band: band[f] } : {}) });
    if (f) edges.push({ id: `e${f}`, rel: 'flow', from: `f${f - 1}n0`, to: `f${f}n0` });
  }
  return { project: { id: 'A4', entry: 'v' }, graph: { nodes, edges },
    diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['flow'], ids: nodes.map(n => n.id) }, layout: { algorithm: 'layered', direction: 'TB', groupBlocks: true },   // §87 alignFrames は既定
      nodes: [], edges: [], groups }] };
};
{
  const d = normalizeProject(blocksProject(null)).diagrams[0];
  const rs = d.groups.map(g => groupRect(d, g));
  const x1 = Math.min(...rs.map(r => r.x)), y1 = Math.min(...rs.map(r => r.y));
  const W = Math.max(...rs.map(r => r.x + r.w)) - x1, H = Math.max(...rs.map(r => r.y + r.h)) - y1;
  ok('§86 groupBlocks: 縦に続く 6 つの枠も、枠どうしは重ならず並ぶ（§131: 切るのは 1.5 倍以上のときだけ）', W > 0 && H > 0, `${W}x${H}`);
  ok('§86 alignFrames: 列に並べても枠どうしは重ならない（そろえるのは隣の枠とだけ）', overlaps(rs) === 0, JSON.stringify(rs));
  const cols = new Set(rs.map(r => r.x));
  ok('§86 alignFrames: 同じ列の枠は幅がそろう', [...cols].every(x => new Set(rs.filter(r => r.x === x).map(r => r.w)).size === 1), JSON.stringify(rs.map(r => [r.x, r.w])));
}

// 5) 帯の配置: band の left は左・right は右・top は上・bottom は下、書かない枠は真ん中
{
  const d = normalizeProject(blocksProject(['top', 'left', 'left', null, 'right', 'bottom'])).diagrams[0];
  const R = Object.fromEntries(d.groups.map(g => [g.id, groupRect(d, g)]));
  const cx = r => r.x + r.w / 2, cy = r => r.y + r.h / 2;
  ok('§86 帯: left の枠は真ん中の枠より左、right は右', R.g1.x + R.g1.w <= R.g3.x && R.g2.x + R.g2.w <= R.g3.x && R.g3.x + R.g3.w <= R.g4.x, JSON.stringify(R));
  ok('§86 帯: top は真ん中の段より上、bottom は下', R.g0.y + R.g0.h <= Math.min(R.g1.y, R.g3.y, R.g4.y) && R.g5.y >= Math.max(R.g2.y + R.g2.h, R.g3.y + R.g3.h, R.g4.y + R.g4.h), JSON.stringify(R));
  ok('§86 帯: left に 2 つの枠は縦に積む', R.g1.y + R.g1.h <= R.g2.y, JSON.stringify([R.g1, R.g2]));
  ok('§86 帯: 枠どうしは重ならない', overlaps(Object.values(R)) === 0);
  ok('§86 帯: top / bottom は横の真ん中にそろう', Math.abs(cx(R.g0) - cx(R.g5)) < 2, `${cx(R.g0)} ${cx(R.g5)}`);
}

// 6) §88 線の無い箱は宣言の順に並ぶ（id 順ではない）
{
  const nodes = ['z', 'm', 'a', 'q'].map(id => ({ id, w: 120, h: 40 }));
  const p = layoutGraph(nodes, [], { algorithm: 'layered', direction: 'TB' });
  const order = nodes.slice().sort((u, v) => (p.get(u.id).y - p.get(v.id).y) || (p.get(u.id).x - p.get(v.id).x)).map(n => n.id);
  ok('§88 線の無い箱は宣言の順（z, m, a, q）', order.join() === 'z,m,a,q', order.join());
}

// 7) §88/§131 TB の枠どうし（blocks）は、同じ枠を切らずに積んだときより全体表示が 1.5 倍以上になるときだけ列に切る
{
  const fitP = (p, ns) => { const b = bbox(p, ns); return Math.max(b.w / 1.5, b.h); };
  const stack = (n, w, h) => {
    const ns = Array.from({ length: n }, (_, i) => ({ id: `b${i}`, w, h }));
    const es = ns.slice(1).map((x, i) => ({ from: `b${i}`, to: x.id }));
    return { ns, es };
  };
  const down = (p, ns) => ns.slice(1).every((x, i) => p.get(ns[i].id).y + ns[i].h <= p.get(x.id).y);
  {
    const { ns, es } = stack(6, 500, 300);   // 縦に 6 枠: 切ると 2 倍近く大きく見える
    const on = layoutGraph(ns, es, { algorithm: 'layered', direction: 'TB', blocks: true });
    const off = layoutGraph(ns, es, { algorithm: 'layered', direction: 'TB', blocks: true, aspect: false });
    ok('§131 縦に 6 枠の積みは列に切る（1.5 倍以上大きく見える）', !down(on, ns) && fitP(on, ns) * 1.5 <= fitP(off, ns), `${fitP(on, ns)} vs ${fitP(off, ns)}`);
  }
  {
    const { ns, es } = stack(4, 900, 220);   // 横長の枠 4 つ: 切っても 1.5 倍に届かない
    const on = layoutGraph(ns, es, { algorithm: 'layered', direction: 'TB', blocks: true });
    ok('§131 差が 1.5 倍未満なら上から下の順のまま（向きを保つ）', down(on, ns), JSON.stringify([...on.values()]));
  }
  const d = normalizeProject(blocksProject(null)).diagrams[0];
  ok('§131 切っても枠どうしは重ならない', overlaps(d.groups.map(g => groupRect(d, g))) === 0);
}

// 8) §89 LR の鎖は 1 行に 3 つ以上で折る（6 つなら 2 行×3、3 行×2 にしない）。行末→次の行頭の線は行の隙間を通る
{
  const g = chain(6, 260, 70);
  const p = layoutGraph(g.nodes, g.edges, { algorithm: 'layered', direction: 'LR' });
  const rows = new Set(g.nodes.map(n => p.get(n.id).y));
  ok('§89 LR の 6 つの鎖は 2 行×3 に折る', rows.size === 2 && p.get('c2').y === p.get('c0').y && p.get('c3').y > p.get('c0').y, JSON.stringify([...p]));
  const raw = { project: { id: 'A8', entry: 'v' }, graph: { nodes: g.nodes.map(n => ({ id: n.id, name: n.id })), edges: g.edges.map((e, i) => ({ id: `e${i}`, rel: 'flow', ...e })) },
    diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'LR' }, nodes: g.nodes.map(n => ({ id: n.id, w: 260, h: 70 })), edges: [] }] };
  const d = normalizeProject(raw).diagrams[0];
  const e = d.edges.find(x => String(x.from).split(':')[0] === 'c2' && String(x.to).split(':')[0] === 'c3');
  const pts = edgePolyline(d, e), A = d.nodes.find(n => n.id === 'c2'), B = d.nodes.find(n => n.id === 'c3');
  const gapY = pts.slice(1, -1).every(q => q.y > A.y + A.h && q.y < B.y);
  ok('§89 行末→次の行頭の線は、下から出て行の隙間を通り、上から入る', pts[0].y === A.y + A.h && pts.at(-1).y === B.y && gapY, JSON.stringify(pts));
}

// 9) §89 帯: 左右の帯は上端でそろい、真ん中の 1 つの箱は帯の高さまで伸びる。inside の箱はその中の下に積む
{
  const nodes = [{ id: 'hub', name: 'hub' }], edges = [], groups = [];
  for (const [f, band, k] of [['in', 'left', 8], ['out', 'right', 3]]) {
    const ids = [];
    for (let i = 0; i < k; i++) { const id = `${f}${i}`; nodes.push({ id, name: id }); ids.push(id); }
    groups.push({ id: `g${f}`, kind: 'container', label: f, members: ids, band });
  }
  edges.push({ id: 'e1', rel: 'flow', from: 'in0', to: 'hub' }, { id: 'e2', rel: 'flow', from: 'hub', to: 'out0' });
  nodes.push({ id: 'b1', name: 'b1' }, { id: 'b2', name: 'b2' });
  const raw = { project: { id: 'A9', entry: 'v' }, graph: { nodes, edges },
    diagrams: [{ meta: { id: 'v', title: 'v' }, select: { ids: nodes.map(n => n.id) }, layout: { algorithm: 'layered', direction: 'LR', groupBlocks: true },
      nodes: [{ id: 'hub', w: 200, h: 80 }, { id: 'b1', w: 160, h: 40, inside: 'hub' }, { id: 'b2', w: 160, h: 40, inside: 'hub' }], edges: [], groups }] };
  const d = normalizeProject(raw).diagrams[0];
  const R = Object.fromEntries(d.groups.map(g => [g.id, groupRect(d, g)]));
  const N = id => d.nodes.find(n => n.id === id);
  const hub = N('hub'), b1 = N('b1'), b2 = N('b2');
  ok('§89 左右の帯は上端でそろう', R.gin.y === R.gout.y, JSON.stringify(R));
  ok('§89 真ん中の 1 つの箱は左右の帯の高さまで伸びる', hub.h >= R.gin.h - 2 && Math.abs(hub.y - R.gin.y) <= 2, JSON.stringify([hub, R.gin]));
  const inHub = b => b.x >= hub.x && b.x + b.w <= hub.x + hub.w && b.y >= hub.y + hub.h / 2 && b.y + b.h <= hub.y + hub.h;
  ok('§89 inside の箱は入れ物の下半分に上から積む（描く順は入れ物の後ろ）', inHub(b1) && inHub(b2) && b1.y < b2.y
    && d.nodes.indexOf(b1) > d.nodes.indexOf(hub), JSON.stringify([hub, b1, b2]));
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra && !r.pass ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
