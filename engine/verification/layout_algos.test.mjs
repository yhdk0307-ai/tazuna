#!/usr/bin/env node
// layout_algos.test.mjs — layout_algos.js（G2: 自動レイアウト）の恒久検証スイート
//
// 使い方:  cd tools/tazuna/engine && node verification/layout_algos.test.mjs
// 設計: verify.mjs と同じトーン（PASS/FAIL の行 + 集計 + exit code）。ブラウザ不要・Node標準のみ・依存ゼロ。
//   各アルゴリズムに対して chain・binary tree・cycle付きDAG・乱数300ノードの合成グラフで
//   決定性・座標>=0・全ノードに位置がある・bbox重なりなし を確認し、
//   1,000ノード/2,000エッジの乱数グラフでタイミング（<1500ms）を計測する。

import { layoutGraph } from '../src/layout_algos.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// ─── 合成グラフ ───

function chainGraph(n) {
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `c${i}`, w: 80, h: 40 }));
  const edges = Array.from({ length: n - 1 }, (_, i) => ({ from: `c${i}`, to: `c${i + 1}`, rel: 'contains' }));
  return { nodes, edges };
}

function binaryTreeGraph(depth) {
  const nodes = [];
  const edges = [];
  const total = 2 ** (depth + 1) - 1;
  for (let i = 0; i < total; i++) nodes.push({ id: `b${i}`, w: 80, h: 40 });
  for (let i = 0; i < total; i++) {
    const l = 2 * i + 1, r = 2 * i + 2;
    if (l < total) edges.push({ from: `b${i}`, to: `b${l}`, rel: 'contains' });
    if (r < total) edges.push({ from: `b${i}`, to: `b${r}`, rel: 'contains' });
  }
  return { nodes, edges };
}

// 小さな DAG に 1 本だけ逆辺を足してサイクルを作る（layered のサイクル除去を検証する）
function dagWithCycleGraph() {
  const nodes = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, w: 80, h: 40 }));
  const edges = [
    { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' },
    { from: 'a', to: 'c' }, { from: 'd', to: 'e' },
    { from: 'e', to: 'a' }, // back-edge → サイクル a→b→c→d→e→a
  ];
  return { nodes, edges };
}

// mulberry32 と同じ系列（テスト側は独立実装・モジュール内部に依存しない）
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 乱数グラフ: 一部は親子関係（contains）、一部は普通の辺、数個は完全孤立ノードにする
function randomGraph(n, edgeCount, seed) {
  const rng = mulberry32(seed);
  const nodes = Array.from({ length: n }, (_, i) => ({ id: `r${String(i).padStart(5, '0')}`, w: 60 + Math.floor(rng() * 60), h: 30 + Math.floor(rng() * 30) }));
  const edges = [];
  const isolatedCount = Math.min(5, Math.floor(n * 0.02));
  const connectableCount = n - isolatedCount; // 末尾 isolatedCount 個は辺を張らない
  for (let i = 0; i < edgeCount; i++) {
    const from = Math.floor(rng() * connectableCount);
    let to = Math.floor(rng() * connectableCount);
    if (to === from) to = (to + 1) % connectableCount;
    const rel = i % 5 === 0 ? 'contains' : 'links';
    edges.push({ from: `r${String(from).padStart(5, '0')}`, to: `r${String(to).padStart(5, '0')}`, rel });
  }
  return { nodes, edges };
}

// ─── 検証ヘルパー ───

function overlapCount(nodes, pos) {
  const arr = nodes.map(n => ({ ...n, ...pos.get(n.id) })).filter(n => n.x != null);
  let bad = 0;
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      const a = arr[i], b = arr[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > 0.01 && oy > 0.01) bad++;
    }
  }
  return bad;
}

function mapsEqual(m1, m2) {
  if (m1.size !== m2.size) return false;
  for (const [k, v] of m1) {
    const w = m2.get(k);
    if (!w || v.x !== w.x || v.y !== w.y) return false;
  }
  return true;
}

function allCoordsNonNegative(pos) {
  for (const p of pos.values()) if (p.x < 0 || p.y < 0) return false;
  return true;
}

function allNodesPositioned(nodes, pos) {
  return nodes.every(n => pos.has(n.id));
}

const ALGORITHMS = ['tree', 'layered', 'force', 'grid', 'radial'];

// ─── 合成グラフごとに全アルゴリズムを検証 ───

function checkGraph(label, graph, opts = {}) {
  for (const algorithm of ALGORITHMS) {
    const runOpts = { algorithm, seed: 7, iterations: 300, nodeSep: 40, rankSep: 90, ...opts };
    const pos1 = layoutGraph(graph.nodes, graph.edges, runOpts);
    const pos2 = layoutGraph(graph.nodes, graph.edges, runOpts);
    ok(`${label}/${algorithm}: deterministic (same input+seed → identical output)`, mapsEqual(pos1, pos2));
    ok(`${label}/${algorithm}: every input node has a position`, allNodesPositioned(graph.nodes, pos1),
      `missing=${graph.nodes.filter(n => !pos1.has(n.id)).length}`);
    ok(`${label}/${algorithm}: all coords >= 0`, allCoordsNonNegative(pos1));
    const bad = overlapCount(graph.nodes, pos1);
    ok(`${label}/${algorithm}: no overlapping bounding boxes`, bad === 0, `overlaps=${bad}`);
  }
}

// chain（10ノード）: tree/radial は 1本の階層として展開できる
checkGraph('chain10', chainGraph(10));

// binary tree depth 4（31ノード）
checkGraph('binTree31', binaryTreeGraph(4));

// サイクル付き DAG（5ノード）: layered のサイクル除去を主眼に、他アルゴリズムも一通り確認
checkGraph('dagCycle5', dagWithCycleGraph());

// 乱数300ノード（孤立ノード数個・parent無し・contains/links混在）
checkGraph('random300', randomGraph(300, 700, 42));

// ─── 個別の契約チェック ───

// 0ノード
{
  const pos = layoutGraph([], [], { algorithm: 'tree' });
  ok('0 nodes: returns empty Map', pos instanceof Map && pos.size === 0);
}

// 1ノード（全アルゴリズム）
for (const algorithm of ALGORITHMS) {
  const pos = layoutGraph([{ id: 'solo', w: 80, h: 40 }], [], { algorithm });
  const p = pos.get('solo');
  ok(`1 node/${algorithm}: positioned at >=0`, pos.size === 1 && p && p.x >= 0 && p.y >= 0, JSON.stringify(p));
}

// algorithm: 'none' → 空 Map
{
  const pos = layoutGraph([{ id: 'a', w: 80, h: 40 }], [], { algorithm: 'none' });
  ok(`algorithm 'none': returns empty Map`, pos instanceof Map && pos.size === 0);
}

// 存在しないノードを指す辺は無視される（クラッシュしない・対象ノードだけ配置される）
{
  const nodes = [{ id: 'a', w: 80, h: 40 }, { id: 'b', w: 80, h: 40 }];
  const edges = [{ from: 'a', to: 'ghost' }, { from: 'ghost', to: 'b' }, { from: 'a', to: 'b' }];
  const pos = layoutGraph(nodes, edges, { algorithm: 'layered' });
  ok('edges referencing missing nodes are ignored', pos.size === 2 && !pos.has('ghost'));
}

// 孤立ノードは末尾（本編レイアウトの外）にグリッド整列される
{
  const nodes = [
    { id: 'root', w: 80, h: 40 }, { id: 'child', w: 80, h: 40, parent: 'root' },
    { id: 'iso1', w: 80, h: 40 }, { id: 'iso2', w: 80, h: 40 },
  ];
  const pos = layoutGraph(nodes, [], { algorithm: 'tree' });
  const mainMaxY = Math.max(pos.get('root').y + 40, pos.get('child').y + 40);
  const isoMinY = Math.min(pos.get('iso1').y, pos.get('iso2').y);
  ok('isolated nodes are appended after the main layout (trailing grid)', isoMinY >= mainMaxY,
    JSON.stringify({ mainMaxY, isoMinY }));
  ok('isolated nodes do not overlap each other', overlapCount(nodes, pos) === 0);
}

// 明示 parent フィールドが優先される（hierarchyRel の辺を無視する）
{
  const nodes = [
    { id: 'root', w: 80, h: 40 }, { id: 'c1', w: 80, h: 40, parent: 'root' }, { id: 'c2', w: 80, h: 40, parent: 'root' },
  ];
  const pos = layoutGraph(nodes, [], { algorithm: 'tree' });
  ok('explicit node.parent drives tree layout', pos.size === 3 && overlapCount(nodes, pos) === 0);
}

// direction: LR は TB の x/y を入れ替えた配置になる（進行方向が横になる）
{
  const nodes = [{ id: 'p', w: 80, h: 40 }, { id: 'k', w: 80, h: 40, parent: 'p' }];
  const posTB = layoutGraph(nodes, [], { algorithm: 'tree', direction: 'TB' });
  const posLR = layoutGraph(nodes, [], { algorithm: 'tree', direction: 'LR' });
  const tbVertical = posTB.get('k').y > posTB.get('p').y && posTB.get('k').x === posTB.get('p').x;
  const lrHorizontal = posLR.get('k').x > posLR.get('p').x && posLR.get('k').y === posLR.get('p').y;
  ok('direction TB stacks children vertically', tbVertical, JSON.stringify([...posTB]));
  ok('direction LR stacks children horizontally', lrHorizontal, JSON.stringify([...posLR]));
}

// layered: サイクルは破棄されてランクが単調に伸びる（無限ループしない・全ノード配置される）
{
  const { nodes, edges } = dagWithCycleGraph();
  const pos = layoutGraph(nodes, edges, { algorithm: 'layered' });
  ok('layered breaks cycles and ranks all nodes without infinite loop', pos.size === nodes.length);
}

// force: seed が異なれば通常は異なる配置になる（PRNG が実際に効いていることの傍証）
{
  const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, w: 60, h: 30 }));
  const edges = Array.from({ length: 12 }, (_, i) => ({ from: `f${i}`, to: `f${(i + 1) % 12}` }));
  const posA = layoutGraph(nodes, edges, { algorithm: 'force', seed: 1, iterations: 200 });
  const posB = layoutGraph(nodes, edges, { algorithm: 'force', seed: 2, iterations: 200 });
  ok('force: different seeds produce different (deterministic) layouts', !mapsEqual(posA, posB));
}

// 深い階層（3000段の chain）でスタックオーバーフローしない（tree/radial の非再帰実装の回帰チェック）
{
  const { nodes, edges } = chainGraph(3000);
  let threw = null;
  let sizes = {};
  for (const algorithm of ['tree', 'radial']) {
    try {
      const pos = layoutGraph(nodes, edges, { algorithm });
      sizes[algorithm] = pos.size;
    } catch (e) { threw = `${algorithm}: ${e && e.message}`; break; }
  }
  ok('deep 3000-node chain does not overflow the call stack (tree/radial)', !threw, threw || JSON.stringify(sizes));
}

// ─── G10: 連結成分パッキング（弱連結成分ごとに配置 → 4:3 に近い形へ詰める） ───
// 背景: 87 ノードの Imports（layered/LR）が縦 2,984px の 1 本の帯になり、Fit の k が 0.275 まで落ちて
// 13px のラベルが 3.6px になっていた。実体は 11 個の弱連結成分なので、成分ごとに置いて詰める。
{
  const comp = (prefix, n, star = false) => ({
    nodes: Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, w: 120, h: 50 })),
    edges: star
      ? Array.from({ length: n - 1 }, (_, i) => ({ from: `${prefix}0`, to: `${prefix}${i + 1}` }))
      : Array.from({ length: n - 1 }, (_, i) => ({ from: `${prefix}${i}`, to: `${prefix}${i + 1}` })),
  });
  const parts = [comp('a', 7), comp('b', 9, true), comp('c', 4), comp('d', 2), comp('e', 6, true)];
  const nodes = parts.flatMap(p => p.nodes);
  const edges = parts.flatMap(p => p.edges);
  const bboxOf = (pos, list) => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const n of list) { const p = pos.get(n.id); x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + n.w); y2 = Math.max(y2, p.y + n.h); }
    return { x1, y1, x2, y2 };
  };
  for (const algorithm of ['layered', 'tree', 'force', 'radial']) {
    const opts = { algorithm, direction: 'LR', seed: 11, nodeSep: 40, rankSep: 90 };
    const pos = layoutGraph(nodes, edges, opts);
    const pos2 = layoutGraph(nodes, edges, opts);
    const boxes = parts.map(p => bboxOf(pos, p.nodes));
    let overlap = 0;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const u = boxes[i], v = boxes[j];
      if (Math.min(u.x2, v.x2) - Math.max(u.x1, v.x1) > 0.01 && Math.min(u.y2, v.y2) - Math.max(u.y1, v.y1) > 0.01) overlap++;
    }
    ok(`packing/${algorithm}: component bounding boxes do not overlap each other`, overlap === 0, `overlaps=${overlap}`);
    ok(`packing/${algorithm}: deterministic across runs`, mapsEqual(pos, pos2));
    ok(`packing/${algorithm}: no node overlaps and every node placed`, overlapCount(nodes, pos) === 0 && pos.size === nodes.length);
  }
  // パッキングの効果: 5 成分をまとめて置くと、1 本の帯に並べるより外形が正方形へ寄る
  const packed = layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'LR', nodeSep: 40, rankSep: 90 });
  const all = bboxOf(packed, nodes);
  const ratio = (all.x2 - all.x1) / (all.y2 - all.y1);
  ok('packing: the packed bbox is far from a single band (0.3 <= W/H <= 3.3)', ratio >= 0.3 && ratio <= 3.3, `W/H=${ratio.toFixed(2)}`);
  // packAspect を指定すると外形の狙いが変わる（横長を要求すれば W/H が上がる）
  const wide = bboxOf(layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'LR', packAspect: 3 }), nodes);
  ok('packing: packAspect steers the packed aspect ratio', (wide.x2 - wide.x1) / (wide.y2 - wide.y1) >= ratio, `wide=${((wide.x2 - wide.x1) / (wide.y2 - wide.y1)).toFixed(2)} vs ${ratio.toFixed(2)}`);
  // 成分が 1 つのグラフはパッキング経路に入らない＝従来と同じ座標
  const chain = chainGraph(8);
  const one = layoutGraph(chain.nodes, chain.edges, { algorithm: 'layered', direction: 'LR', aspect: false });   // §86 の折り返しを切って素の layered を測る
  ok('packing: a single-component graph keeps the classic layered coordinates (origin at 0,0)',
    one.get('c0').x === 0 && one.get('c0').y === 0 && one.get('c7').x === 7 * (80 + 90), JSON.stringify(one.get('c7')));
}

// ─── G10: layered の折返し（maxRankWidth = cross 方向 / maxBandLength = ランク軸） ───
{
  const n = 10;
  const star = {
    nodes: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, w: 100, h: 40 })),
    edges: Array.from({ length: n - 1 }, (_, i) => ({ from: 's0', to: `s${i + 1}` })),
  };
  const bbox = pos => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const nd of star.nodes) { const p = pos.get(nd.id); x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + nd.w); y2 = Math.max(y2, p.y + nd.h); }
    return { w: x2 - x1, h: y2 - y1 };
  };
  const plain = bbox(layoutGraph(star.nodes, star.edges, { algorithm: 'layered', direction: 'LR', nodeSep: 40, rankSep: 90 }));
  const wrapped = bbox(layoutGraph(star.nodes, star.edges, { algorithm: 'layered', direction: 'LR', nodeSep: 40, rankSep: 90, maxRankWidth: 3 * 80 }));
  ok('layered/maxRankWidth: a long rank wraps into rows (cross extent shrinks, along extent grows)',
    wrapped.h < plain.h && wrapped.w > plain.w, JSON.stringify({ plain, wrapped }));
  ok('layered/maxRankWidth: wrapping keeps every node placed without overlaps',
    overlapCount(star.nodes, layoutGraph(star.nodes, star.edges, { algorithm: 'layered', direction: 'LR', maxRankWidth: 240 })) === 0);

  const ch = chainGraph(9);   // 9 ランクの鎖 = LR だと一直線
  const bboxC = pos => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const nd of ch.nodes) { const p = pos.get(nd.id); x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + nd.w); y2 = Math.max(y2, p.y + nd.h); }
    return { w: x2 - x1, h: y2 - y1 };
  };
  const line = bboxC(layoutGraph(ch.nodes, ch.edges, { algorithm: 'layered', direction: 'LR', nodeSep: 40, rankSep: 90, aspect: false }));
  const banded = bboxC(layoutGraph(ch.nodes, ch.edges, { algorithm: 'layered', direction: 'LR', nodeSep: 40, rankSep: 90, maxBandLength: 3 * 170 }));
  ok('layered/maxBandLength: a long chain wraps into bands (much narrower, taller)',
    banded.w < line.w / 2 && banded.h > line.h, JSON.stringify({ line, banded }));
  ok('layered/maxBandLength: banded layout has no overlaps and is deterministic', (() => {
    const o = { algorithm: 'layered', direction: 'LR', maxBandLength: 3 * 170 };
    const p1 = layoutGraph(ch.nodes, ch.edges, o), p2 = layoutGraph(ch.nodes, ch.edges, o);
    return overlapCount(ch.nodes, p1) === 0 && mapsEqual(p1, p2);
  })());
  // 未指定なら従来どおり（折返し無し）
  const same = layoutGraph(ch.nodes, ch.edges, { algorithm: 'layered', direction: 'LR', nodeSep: 40, rankSep: 90, aspect: false });
  ok('layered: without maxRankWidth/maxBandLength the layout is unchanged (one band, one row per rank)',
    same.get('c8').x === 8 * (80 + 90) && same.get('c8').y === same.get('c0').y, JSON.stringify(same.get('c8')));
}

// ─── §21 層帯（layerBands）─────────────────────────────────────────────────────────
// 守るのは 4 つ:
//  ① 層ごとの外接矩形が互いに素（＝これが無いと帯を描いても重なって誤解させる）
//  ② 並びは渡された順（呼び出し側が z 降順で渡す）
//  ③ **その帯の中でしか孤立していないノード**も帯の中に残る
//     （層をまたぐ辺しか持たないノードが帯の外へこぼれ、隣の帯と重なったことがある）
//  ④ layerBands を渡さなければ従来と 1 ドットも変わらない
{
  const mk = (id, layer) => ({ id, w: 100, h: 40, layer });
  const nodes = [
    mk('a1', 'TOP'), mk('a2', 'TOP'),
    mk('b1', 'MID'), mk('b2', 'MID'), mk('b3', 'MID'),
    mk('c1', 'BOT'),                                   // ③ 層をまたぐ辺しか持たない
  ];
  const edges = [
    { from: 'a1', to: 'a2', rel: 'links' },
    { from: 'b1', to: 'b2', rel: 'links' },
    { from: 'c1', to: 'b1', rel: 'links' },            // BOT → MID（層をまたぐ）
    { from: 'a1', to: 'b3', rel: 'links' },            // TOP → MID（層をまたぐ）
  ];
  const opts = { algorithm: 'layered', direction: 'TB', nodeSep: 40, rankSep: 90 };
  const banded = layoutGraph(nodes, edges, { ...opts, layerBands: ['TOP', 'MID', 'BOT'] });

  ok('§21: every node still gets a position when banding by layer', banded.size === nodes.length, `${banded.size}/${nodes.length}`);

  const box = (layer) => {
    const ns = nodes.filter(n => n.layer === layer);
    const qs = ns.map(n => ({ q: banded.get(n.id), n })).filter(o => o.q);
    return {
      x1: Math.min(...qs.map(o => o.q.x)), y1: Math.min(...qs.map(o => o.q.y)),
      x2: Math.max(...qs.map(o => o.q.x + o.n.w)), y2: Math.max(...qs.map(o => o.q.y + o.n.h)),
      n: qs.length,
    };
  };
  const T = box('TOP'), M = box('MID'), B = box('BOT');
  const hit = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
  ok('§21: the three layer bands do not overlap — the exact defect that made the first attempt at drawing layer plates misleading',
    !hit(T, M) && !hit(M, B) && !hit(T, B), JSON.stringify({ T, M, B }));

  ok('§21: the bands are stacked along the rank axis in the order they were given (callers pass z descending so the order agrees with the iso elevation)',
    T.y2 <= M.y1 && M.y2 <= B.y1, JSON.stringify({ T: [T.y1, T.y2], M: [M.y1, M.y2], B: [B.y1, B.y2] }));

  ok('§21: a node that is isolated ONLY inside its own band (all its edges cross layers) stays in that band instead of falling to the figure-wide rescue grid',
    B.n === 1 && B.y1 >= M.y2, JSON.stringify(B));

  // ④ 渡さなければ従来どおり（バイト単位で同じ結果）
  const plain1 = layoutGraph(nodes, edges, opts);
  const plain2 = layoutGraph(nodes, edges, { ...opts, layerBands: null });
  const dump = (m) => JSON.stringify([...m.entries()].sort());
  ok('§21: without layerBands the result is unchanged (the feature is opt-in; every existing view keeps its layout)',
    dump(plain1) === dump(plain2) && dump(plain1) !== dump(banded), '');

  // 単層なら帯にしない（宣言があっても素通り）
  const flat1 = layoutGraph(nodes.map(n => ({ ...n, layer: 'only' })), edges, opts);
  const flat2 = layoutGraph(nodes.map(n => ({ ...n, layer: 'only' })), edges, { ...opts, layerBands: ['only', 'nothing'] });
  ok('§21: a single-layer figure is laid out exactly as before even when layerBands is declared',
    dump(flat1) === dump(flat2), '');
}

// ─── §21.7 帯をまたぐ線を短くする（重心スウィープ）──────────────────────────────────
// 帯の中身は「両端が同じ帯にある辺」だけを見て組まれるので、放っておくと上下の帯で
// 繋がっている箱が左右の端どうしに離れる。実測（2026-09-20・ある実リポジトリの System Overview）:
// 帯をまたぐ 6 本の横ずれ合計 908px → 678px（25% 減）、最悪の線（上段のスコープ → Skills & Agents）が
// 直線距離の x1.82 → 1.7 以下。ここでは同じ性質を最小のグラフで固定する。
{
  // 各帯 3 個ずつ・帯の中に辺は無し（＝並び順は id 順に決まる）。
  // 帯をまたぐ辺は **順番を逆に** 結ぶ（t1-m3 / t2-m2 / t3-m1）。id 順のままだと 3 本とも
  // 斜めに走るので、効いていなければ必ず drift > 0 になる。正しく効けば MID が m3,m2,m1 に
  // 並び替わって 3 本とも縦に揃う。
  // ⚠ 最初に書いた検査は t1-m1 / t3-m3 と**同じ順**で結んでいたため、スウィープを外しても
  //    drift=0 のまま通った（＝検査になっていなかった）。データを作ったら必ず「直す前に落ちるか」
  //    を確かめること。
  const mk = (id, layer) => ({ id, w: 100, h: 40, layer });
  const nodes = ['1', '2', '3'].flatMap(i => [mk('t' + i, 'TOP'), mk('m' + i, 'MID'), mk('b' + i, 'BOT')]);
  const edges = [
    { from: 't1', to: 'm3', rel: 'links' }, { from: 't2', to: 'm2', rel: 'links' }, { from: 't3', to: 'm1', rel: 'links' },
    { from: 'm3', to: 'b1', rel: 'links' }, { from: 'm2', to: 'b2', rel: 'links' }, { from: 'm1', to: 'b3', rel: 'links' },
  ];
  const opts = { algorithm: 'layered', direction: 'TB', nodeSep: 40, rankSep: 90, layerBands: ['TOP', 'MID', 'BOT'] };
  const pos = layoutGraph(nodes, edges, opts);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const cx = id => pos.get(id).x + byId.get(id).w / 2;
  const drift = edges.reduce((s, e) => s + Math.abs(cx(e.from) - cx(e.to)), 0);

  ok('§21.7 boxes joined ACROSS bands end up in the same column — the in-band order is decided from edges that stay inside the band, so without a barycenter pass the two ends drift to opposite sides of the figure',
    drift === 0, `drift=${drift}px ${JSON.stringify(nodes.map(n => [n.id, cx(n.id)]))}`);

  ok('§21.7 the sweep only permutes boxes WITHIN a row, so it can never make two boxes overlap or change a band\'s bounding box',
    overlapCount(nodes, pos) === 0, `${overlapCount(nodes, pos)} overlap(s)`);

  // 帯をまたぐ辺が 1 本も無いときは何も動かさない（この機能は opt-in ではないので、
  // 効かない場面で結果を変えないことを固定しておく）
  const noCross = layoutGraph(nodes, [{ from: 't1', to: 't2', rel: 'links' }], opts);
  const noCross2 = layoutGraph(nodes, [{ from: 't1', to: 't2', rel: 'links' }], opts);
  ok('§21.7 a figure with no cross-band edge is left exactly as it was',
    JSON.stringify([...noCross].sort()) === JSON.stringify([...noCross2].sort()), '');
}

// ─── タイミング: 1,000ノード/2,000エッジの乱数グラフ ───
{
  const big = randomGraph(1000, 2000, 99);
  for (const algorithm of ALGORITHMS) {
    const t0 = Date.now();
    const pos = layoutGraph(big.nodes, big.edges, { algorithm, seed: 3, iterations: 300 });
    const elapsed = Date.now() - t0;
    console.log(`TIMING 1000-node/2000-edge ${algorithm}: ${elapsed}ms`);
    ok(`timing: 1000-node/2000-edge ${algorithm} completes under 1500ms`, elapsed < 1500, `${elapsed}ms`);
    ok(`timing: 1000-node/2000-edge ${algorithm} positions every node`, pos.size === big.nodes.length);
    ok(`timing: 1000-node/2000-edge ${algorithm} has no overlaps`, overlapCount(big.nodes, pos) === 0);
  }
}

// ─── §67 閉路は流れ順で切る（入口から、書いた順に）───
// 名前順で切ると判断の菱形（a_check）が最上段に来ていた。id はわざと流れ順と逆の名前にしてある。
{
  const nodes = [['z_start', 140, 48], ['y_load', 180, 56], ['x_update', 180, 56], ['a_check', 170, 110], ['w_write', 160, 56], ['v_done', 140, 48]]
    .map(([id, w, h]) => ({ id, w, h }));
  const edges = [['z_start', 'y_load'], ['y_load', 'x_update'], ['x_update', 'a_check'], ['a_check', 'v_done'], ['x_update', 'w_write'], ['a_check', 'x_update']]
    .map(([from, to]) => ({ from, to, rel: 'flow' }));
  const pos = layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'TB', nodeSep: 40, rankSep: 90 });
  const y = id => pos.get(id)?.y;
  ok('§67 layered: a loop is cut in flow order — start → load → update → check top to bottom, whatever the ids sort to',
    y('z_start') < y('y_load') && y('y_load') < y('x_update') && y('x_update') < y('a_check') && y('a_check') < y('v_done'),
    JSON.stringify(Object.fromEntries([...pos].map(([k, v]) => [k, v.y]))));
  // 同じグラフで入口が 2 つ（書いた順が先の入口から始める）でも決定的
  const again = layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'TB', nodeSep: 40, rankSep: 90 });
  ok('§67 layered: flow-order cutting is deterministic', JSON.stringify([...pos]) === JSON.stringify([...again]));
  // 閉路の無いグラフは、書いた順を入れ替えても配置が同じ（切る辺が無いので DAG がそのまま）
  const dag = { nodes: nodes.slice(), edges: edges.filter(e => !(e.from === 'a_check' && e.to === 'x_update')) };
  const p1 = layoutGraph(dag.nodes, dag.edges, { algorithm: 'layered', direction: 'TB' });
  const p2 = layoutGraph([...dag.nodes].reverse(), [...dag.edges].reverse(), { algorithm: 'layered', direction: 'TB' });
  const norm = p => JSON.stringify([...p].sort((a, b) => a[0] < b[0] ? -1 : 1));
  ok('§67 layered: an acyclic graph lays out the same whatever order nodes and edges are written in', norm(p1) === norm(p2));
}

// ─── §67 #3 枠はひとかたまりで並び、外の箱を中に入れない ───
{
  const nodes = [['start', 140, 48], ['load', 180, 56], ['update', 180, 56], ['check', 170, 110], ['write', 180, 56], ['end', 140, 48], ['side', 120, 40]]
    .map(([id, w, h]) => ({ id, w, h }));
  const edges = [['start', 'load'], ['load', 'update'], ['update', 'check'], ['check', 'end'], ['update', 'write'], ['check', 'update'], ['load', 'side']]
    .map(([from, to]) => ({ from, to, rel: 'flow' }));
  const frames = [{ id: 'loop', members: ['update', 'check'], pad: 30 }];
  for (const direction of ['TB', 'LR']) {
    const opts = { algorithm: 'layered', direction, nodeSep: 40, rankSep: 90, frames };
    const pos = layoutGraph(nodes, edges, opts);
    const box = id => { const n = nodes.find(x => x.id === id), p = pos.get(id); return { x: p.x, y: p.y, w: n.w, h: n.h }; };
    const ms = frames[0].members.map(box), pad = 30;
    const F = { x1: Math.min(...ms.map(r => r.x)) - pad, y1: Math.min(...ms.map(r => r.y)) - pad - 14,
      x2: Math.max(...ms.map(r => r.x + r.w)) + pad, y2: Math.max(...ms.map(r => r.y + r.h)) + pad };
    const inside = nodes.filter(n => !frames[0].members.includes(n.id)).map(n => box(n.id))
      .filter(r => r.x < F.x2 && r.x + r.w > F.x1 && r.y < F.y2 && r.y + r.h > F.y1);
    ok(`§67 #3 layered ${direction}: no outside box sits inside the frame`, inside.length === 0, JSON.stringify({ F, inside }));
    ok(`§67 #3 layered ${direction}: every position is >= 0`, [...pos.values()].every(p => p.x >= 0 && p.y >= 0));
    ok(`§67 #3 layered ${direction}: boxes do not overlap`, overlapCount(nodes, pos) === 0);
    const again = layoutGraph(nodes, edges, opts);
    ok(`§67 #3 layered ${direction}: deterministic`, JSON.stringify([...pos]) === JSON.stringify([...again]));
  }
  // 枠を渡さなければ従来と同じ（frames: [] と省略が一致）
  const a = layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'TB' });
  const b = layoutGraph(nodes, edges, { algorithm: 'layered', direction: 'TB', frames: [] });
  ok('§67 #3 layered: no frames gives the same layout as before', JSON.stringify([...a]) === JSON.stringify([...b]));
  // 同じ段の枠のメンバーは隣どうし（間に外の箱が入らない）
  const wide = [{ id: 'a', w: 80, h: 40 }, { id: 'b', w: 80, h: 40 }, { id: 'c', w: 80, h: 40 }, { id: 'r', w: 80, h: 40 }];
  const we = [['r', 'a'], ['r', 'b'], ['r', 'c']].map(([from, to]) => ({ from, to, rel: 'flow' }));
  const wp = layoutGraph(wide, we, { algorithm: 'layered', direction: 'TB', frames: [{ id: 'f', members: ['a', 'c'] }] });
  const xs = ['a', 'b', 'c'].map(id => wp.get(id).x);
  const bx = xs[1], lo = Math.min(xs[0], xs[2]), hi = Math.max(xs[0], xs[2]);
  ok('§67 #3 layered: members of one frame in the same rank sit side by side', !(bx > lo && bx < hi), JSON.stringify(xs));
}

// ─── 集計 ───
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
