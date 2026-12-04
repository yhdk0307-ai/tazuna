#!/usr/bin/env node
// busbar.test.mjs — バスバー（layer band port・GRAPH_CONTRACT.md §32）の恒久検証スイート
//
// 使い方: cd tools/tazuna/engine && node verification/busbar.test.mjs
// 設計: layout_algos.test.mjs / verify.mjs と同じトーン（PASS/FAIL の行 + 集計 + exit code）。
//
// ⚠ 特定リポジトリの実データ（抽出済みの構造図）を一切使わない。ユーザーが明示した制約
//   「他のプロジェクトでも使うことを考慮」を検査そのもので固定するため、層 2 / 3 / 5 枚の
//   合成データで不変条件を確かめる。1 つの実データだけで確かめるのは不十分（§23.3/§21 も合成データで
//   検査している前例に倣う）。

import { setLayoutEngine, normalizeProject } from '../src/model.js';
import { layoutGraph } from '../src/layout_algos.js';
import { edgePolyline, computeBusbar, pathHitCount } from '../src/layout.js';

setLayoutEngine(layoutGraph);

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// ─── 合成データ ───────────────────────────────────────────────────────────
// 層 id は L0..L(n-1)（宣言は z 昇順＝下から上、GRAPH_CONTRACT §21.2 と同じ向き）。
// 箱は各層 boxesPerLayer 個、標準サイズ 140×60（DEFAULT_NODE と同じ）。
// crossings は [fromLayer, fromBox, toLayer, toBox] の配列——**行き先をバラバラ**にして
// fan-in（§23.3 trunk）ではなく帯またぎ（バスバー）だけが働く形にする。
function makeSyntheticDiagram(layerCount, crossings, { boxesPerLayer = 4, direction = 'TB' } = {}) {
  const layers = Array.from({ length: layerCount }, (_, i) => ({ id: `L${i}`, z: i }));
  const nodes = [];
  for (let l = 0; l < layerCount; l++) {
    for (let b = 0; b < boxesPerLayer; b++) {
      nodes.push({ id: `L${l}b${b}`, label: `L${l}b${b}`, layer: `L${l}`, w: 140, h: 60 });
    }
  }
  const edges = crossings.map(([fl, fb, tl, tb], i) => ({
    id: `e${i}`, from: `L${fl}b${fb}`, to: `L${tl}b${tb}`,
    rel: 'refs', label: 'refs ×1', __lifted: true,
  }));
  const raw = {
    meta: { id: `synthetic-${layerCount}-${direction}`, title: `synthetic ${layerCount} layers` },
    layers,
    layout: { algorithm: 'layered', direction, nodeSep: 40, rankSep: 90 },
    nodes, edges,
  };
  const proj = normalizeProject(raw);
  return proj.diagrams[0];
}

// 全ノード矩形（端点2つを除いた障害物）
function obstaclesExcluding(model, aId, bId) {
  return model.nodes
    .filter(n => n.id !== aId && n.id !== bId)
    .map(n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h }));
}

const manhattan = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const pathLen = pts => { let t = 0; for (let i = 1; i < pts.length; i++) t += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y); return t; };
const centerOf = n => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });

// ─── 層 2 / 3 / 5 で共通に確かめる ─────────────────────────────────────────
for (const layerCount of [2, 3, 5]) {
  // 行き先がバラバラな帯またぎ辺を 4 本（>= BUSBAR_MIN=3）。最後の層をまたいで一番遠くへも 1 本。
  const crossings = [
    [0, 0, layerCount - 1, 0],                       // 最遠（中間の帯を素通り）
    [0, 1, 1 % layerCount, 1],
    [1 % layerCount, 2, (2 % layerCount), 2],
    [0, 2, layerCount - 1, 3],
  ];
  const model = makeSyntheticDiagram(layerCount, crossings);
  const tag = `L${layerCount}`;

  ok(`${tag}: layout assigns x/y to every node`, model.nodes.every(n => typeof n.x === 'number' && typeof n.y === 'number'));

  const before = JSON.stringify(model.nodes) + JSON.stringify(model.edges);
  const res = computeBusbar(model);
  const after = JSON.stringify(model.nodes) + JSON.stringify(model.edges);
  ok(`${tag}: computeBusbar does not mutate the model (§6 byte-stability: nothing to persist, nothing to strip)`, before === after);

  ok(`${tag}: >=3 cross-band edges with different destinations produces a busbar plan`, !!res && res.plan.size >= 3, res ? `plan.size=${res.plan.size}` : 'null');

  if (res) {
    const { plan, ports } = res;

    // §32.9 ポートの印（レンダラが描く点）: 使われた帯の数だけ存在し、宣言した層数に関わらず
    // （2/3/5 いずれでも）1帯=1ポートのまま——設計判断3「帯ごとに1個の共有ポート」の直接の検証。
    const usedLayers = new Set();
    for (const [eid] of plan) {
      const e = model.edges.find(x => x.id === eid);
      const fn = model.nodes.find(n => n.id === String(e.from).split(':')[0]);
      const tn = model.nodes.find(n => n.id === String(e.to).split(':')[0]);
      usedLayers.add(fn.layer); usedLayers.add(tn.layer);
    }
    ok(`${tag}: ports exist for exactly the bands actually carrying bus traffic (1 port per band, no more/fewer)`,
      ports.size === usedLayers.size && [...usedLayers].every(l => ports.has(l)),
      JSON.stringify({ layerCount, portLayers: [...ports.keys()], usedLayers: [...usedLayers] }));

    // 各ポートの座標は、そのポートを使うはずの経路に実際の通過点として現れる
    // （「印だけ描いて実体と食い違う」を防ぐ——描画とルーティングが同じ点を指すことの検証）。
    let portMismatch = 0;
    for (const [layerId, port] of ports) {
      const usesPort = [...plan.values()].some(pts =>
        pts.some(p => Math.round(p.x) === Math.round(port.x) && Math.round(p.y) === Math.round(port.y)));
      if (!usesPort) portMismatch++;
    }
    ok(`${tag}: every returned port coordinate is actually visited by at least one busbar route`, portMismatch === 0, `${portMismatch} orphan port(s)`);

    // §23.4 貫通禁止: 採用された経路はどれも自分の両端以外の箱を貫通しない
    let hits = 0;
    for (const [eid, pts] of plan) {
      const e = model.edges.find(x => x.id === eid);
      const rects = obstaclesExcluding(model, String(e.from).split(':')[0], String(e.to).split(':')[0]);
      hits += pathHitCount(pts, rects);
    }
    ok(`${tag}: no busbar route passes through a box it does not belong to`, hits === 0, `${hits} hit(s)`);

    // §34（2026-09-21・可読性②）: 上のチェックは自分の両端を `obstaclesExcluding` で除外していた
    // ——「触れる必要があるから」という理由だったが、これは「境界に触れてよい」と
    // 「境界を越えて内側を走ってよい」を区別できていなかった（ユーザー報告: 実データで
    // 22 件・自分の端点ブロックの内側を通っていた）。ここでは除外せず、**自分の端点も含めた
    // 全ノード**に対して貫通 0 を確かめる。margin（既定 1px）があるので、ポート境界に
    // 正しく乗るだけの経路は誤検出しない。
    let ownHits = 0;
    const allRects = model.nodes.map(n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h }));
    for (const [, pts] of plan) ownHits += pathHitCount(pts, allRects);
    ok(`${tag}: no busbar route passes through ANY box — including its own two endpoints (§34)`, ownHits === 0, `${ownHits} hit(s)`);

    // 迂回の上限: バスバーは「帯の外周を回る」設計なので、trunk のような線ごとの倍率の足切りは
    // 意図的に持たない（judgment: 実測の上で外した。理由はコード内コメント参照）。
    // ここはそれでも「経路が壊れて発散していない」ことだけを見る粗い回帰ガード
    // （直線距離の下界に対して 2 桁倍になるようなら、それは詳細調査が要る）。
    let worst = 0;
    for (const [eid, pts] of plan) {
      const e = model.edges.find(x => x.id === eid);
      const fn = model.nodes.find(n => n.id === String(e.from).split(':')[0]);
      const tn = model.nodes.find(n => n.id === String(e.to).split(':')[0]);
      const straight = manhattan(centerOf(fn), centerOf(tn)) || 1;
      worst = Math.max(worst, pathLen(pts) / straight);
    }
    ok(`${tag}: busbar routes do not blow up (regression guard, not a design cap — see judgment note)`, worst < 10, `worst=${worst.toFixed(2)}x`);

    // 視覚上の合流: 同じ層へ入る2本の経路が、終端以外に完全一致する点を1つ以上共有する
    // （バスバーが「同じ区間を重ねて走る」ことでポートに見える、という主張そのものの検証）
    const byToLayer = new Map();
    for (const [eid] of plan) {
      const e = model.edges.find(x => x.id === eid);
      const tn = model.nodes.find(n => n.id === String(e.to).split(':')[0]);
      const k = tn.layer;
      if (!byToLayer.has(k)) byToLayer.set(k, []);
      byToLayer.get(k).push(plan.get(eid));
    }
    let sharedPair = null;
    for (const [, routes] of byToLayer) {
      if (routes.length < 2) continue;
      const [r1, r2] = routes;
      const set1 = new Set(r1.slice(0, -1).map(p => `${Math.round(p.x)},${Math.round(p.y)}`));
      for (const p of r2.slice(0, -1)) {
        if (set1.has(`${Math.round(p.x)},${Math.round(p.y)}`)) { sharedPair = [r1, r2]; break; }
      }
      if (sharedPair) break;
    }
    if (byToLayer.size && [...byToLayer.values()].some(r => r.length >= 2)) {
      ok(`${tag}: two busbar routes entering the same band share an identical interior point (the port)`, !!sharedPair);
    }

    // judgment（設計判断2の改定）: 線ごとの倍率での足切りをやめたので、貫通が無い限り
    // 帯またぎ辺は「全部」バスに乗る——一部だけ選ぶトランクとは違う一貫性がここでの主張。
    ok(`${tag}: every non-colliding cross-band edge joins the bus (no per-edge length cherry-picking)`, plan.size === crossings.length, `${plan.size}/${crossings.length}`);

    // edgePolyline(model, edge) が computeBusbar の経路をそのまま使っている（二重実装で食い違わない）
    let matches = 0, total = 0;
    for (const [eid, pts] of plan) {
      const e = model.edges.find(x => x.id === eid);
      const drawn = edgePolyline(model, e);
      total++;
      if (JSON.stringify(drawn) === JSON.stringify(pts)) matches++;
    }
    ok(`${tag}: edgePolyline draws exactly the route computeBusbar planned`, matches === total, `${matches}/${total}`);
  }
}

// ─── 1〜2 本では作らない（§23.3 の前例と同じ判断構造） ──────────────────────
{
  const model2 = makeSyntheticDiagram(3, [[0, 0, 2, 0], [0, 1, 1, 1]]); // 2本だけ
  const res2 = computeBusbar(model2);
  ok('opt-in: 2 cross-band edges do not trigger a busbar (would be a detour for too few lines)', res2 === null);

  const model1 = makeSyntheticDiagram(3, [[0, 0, 2, 0]]); // 1本だけ
  const res1 = computeBusbar(model1);
  ok('opt-in: 1 cross-band edge does not trigger a busbar', res1 === null);
}

// ─── 単層・帯なしでは何もしない（既存条件と同じゲート） ───────────────────────
{
  const model0 = makeSyntheticDiagram(1, []);
  ok('single layer: computeBusbar returns null (no band to bus)', computeBusbar(model0) === null);
}

// ─── LR 方向でも成り立つ（積む向きに依存しない一般則であることの確認） ─────────────
{
  const crossings = [[0, 0, 2, 0], [0, 1, 1, 1], [1, 2, 2, 2], [0, 2, 2, 3]];
  const modelLR = makeSyntheticDiagram(3, crossings, { direction: 'LR' });
  const resLR = computeBusbar(modelLR);
  ok('LR direction: busbar plan still forms (>=3 cross-band edges)', !!resLR && resLR.plan.size >= 3, resLR ? `plan.size=${resLR.plan.size}` : 'null');
  if (resLR) {
    // TB は縦のスパイン（x 共有）・LR は横のスパイン（y 共有）——layoutByLayerBands の
    // 「積む向きと直交」（§21.3）と対になる向きであることを、実際の合流点の座標で確かめる。
    const pts = [...resLR.plan.values()];
    // 各経路の「スパイン区間」（両端の伸びを除いた中間の水平/垂直区間）を大まかに、
    // 最も長い水平/垂直の単一区間の向きで判定する。
    let horizSpan = 0, vertSpan = 0;
    for (const route of pts) {
      for (let i = 1; i < route.length; i++) {
        const dx = Math.abs(route[i].x - route[i - 1].x), dy = Math.abs(route[i].y - route[i - 1].y);
        if (dx > dy) horizSpan = Math.max(horizSpan, dx); else vertSpan = Math.max(vertSpan, dy);
      }
    }
    ok('LR direction: the longest shared run is horizontal (spine runs along the stacking axis, below the bands)', horizSpan > vertSpan, `h=${horizSpan.toFixed(0)} v=${vertSpan.toFixed(0)}`);

    // §32.9 ポートの印は LR でも同じ形（帯 id → {x,y,side}）で返る——描画側が TB/LR で
    // 別の型を扱わずに済む、という一般化の直接の検証。
    ok('LR direction: ports are still one shared point per band (same shape as TB)',
      resLR.ports.size >= 1 && [...resLR.ports.values()].every(p => typeof p.x === 'number' && typeof p.y === 'number' && typeof p.side === 'string'),
      JSON.stringify([...resLR.ports.entries()]));
  }
}

// ─── ポートは「使われた帯だけ」に付く（層は 5 つ宣言しても、バスに乗らない帯には印を描かない） ──
{
  // L0/L1/L2 だけを帯またぎでつなぎ、L3/L4 はどの辺にも登場させない（層は5つ宣言する）。
  const crossings = [[0, 0, 2, 0], [0, 1, 1, 1], [1, 2, 2, 2], [0, 2, 2, 3]];
  const model = makeSyntheticDiagram(5, crossings);
  const res = computeBusbar(model);
  ok('unused bands (declared but never crossed) get no port — layer count does not leak into the marker count',
    !!res && res.ports.size <= 3 && !res.ports.has('L3') && !res.ports.has('L4'),
    res ? JSON.stringify([...res.ports.keys()]) : 'null');
}

// ─── 集計 ───
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
