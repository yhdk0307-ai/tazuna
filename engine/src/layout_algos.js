// layout_algos.js — 自動レイアウト（GRAPH_CONTRACT.md §3/§7.4）: tree/layered/force/grid/radial/nested
// 純関数・依存ゼロ・DOM不使用・Math.random不使用（seeded PRNG）。model.js/layout.jsから独立。
//
// export function layoutGraph(nodes, edges, opts) // → Map<id, {x,y}>（左上座標・w/hは入力のまま）
// nodes: [{id, w, h, parent?}]   edges: [{from, to, rel?}]
// opts: { algorithm, direction='TB', nodeSep=40, rankSep=90, seed=1, iterations=300, hierarchyRel='contains' }

// ─── 共通ユーティリティ ───

// mulberry32: 決定的な軽量PRNG（seed固定で同じ乱数列を再現する）
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 入力の nodes/edges を正規化: 重複id除去、edges は from/to が nodes に存在するもののみ残す
function normalizeInput(nodes, edges) {
  const list = (nodes || []).filter(n => n && n.id != null);
  const seen = new Set();
  const cleanNodes = [];
  for (const n of list) {
    const id = String(n.id);
    if (seen.has(id)) continue;
    seen.add(id);
    cleanNodes.push({
      id, w: n.w > 0 ? n.w : 80, h: n.h > 0 ? n.h : 40,
      parent: n.parent != null ? String(n.parent) : undefined,
      layer: n.layer != null ? String(n.layer) : undefined,   // §21 層帯
      breakBefore: n.breakBefore === true || undefined,       // §69 列の折り返しはこの箱の前を優先
    });
  }
  const ids = new Set(cleanNodes.map(n => n.id));
  const cleanEdges = (edges || [])
    .filter(e => e && e.from != null && e.to != null)
    .map(e => ({ from: String(e.from), to: String(e.to), rel: e.rel }))
    .filter(e => ids.has(e.from) && ids.has(e.to));
  return { nodes: cleanNodes, edges: cleanEdges };
}

// 木構造を作る: node.parent があればそれを使い、無ければ rel===hierarchyRel の edge（from=parent→to=child）から推定
// 戻り値: { childrenOf: Map<id,id[]>, parentOf: Map<id,id>, roots: id[] }
function buildForest(nodes, edges, hierarchyRel) {
  const ids = new Set(nodes.map(n => n.id));
  const parentOf = new Map();
  const hasExplicitParent = nodes.some(n => n.parent != null && ids.has(n.parent));
  if (hasExplicitParent) {
    for (const n of nodes) {
      if (n.parent != null && ids.has(n.parent) && n.parent !== n.id) parentOf.set(n.id, n.parent);
    }
  } else {
    for (const e of edges) {
      if (e.rel === hierarchyRel && e.from !== e.to && !parentOf.has(e.to)) parentOf.set(e.to, e.from);
    }
  }
  // 循環防止: 親を辿って自分に戻る場合は循環を閉じる辺を切る（無限ループ回避）。
  // 3色（未訪問/訪問中/確定）で O(n) amortized に判定する（深い chain でも O(n^2) にしない）。
  const UNVISITED = 0, VISITING = 1, DONE = 2;
  const state = new Map(nodes.map(n => [n.id, UNVISITED]));
  for (const n of nodes) {
    if (state.get(n.id) !== UNVISITED) continue;
    const path = [];
    let cur = n.id;
    while (cur != null && state.get(cur) === UNVISITED) {
      state.set(cur, VISITING);
      path.push(cur);
      cur = parentOf.get(cur);
    }
    if (cur != null && state.get(cur) === VISITING) {
      // cur は今回の経路上（=循環）→ 経路末尾の親エッジを切って循環を断つ
      parentOf.delete(path[path.length - 1]);
    }
    for (const id of path) state.set(id, DONE);
  }
  const childrenOf = new Map(nodes.map(n => [n.id, []]));
  if (hasExplicitParent) {
    for (const n of nodes) {
      const p = parentOf.get(n.id);
      if (p != null && childrenOf.has(p)) childrenOf.get(p).push(n.id);
    }
    for (const arr of childrenOf.values()) arr.sort();
  } else {
    // §146 親子を線で持つ graph（資料の構成ツリー）は、兄弟の順 = 線の並ぶ順（id の順に並べ替えると柱の順が崩れる）
    for (const e of edges) {
      if (e.rel === hierarchyRel && parentOf.get(e.to) === e.from && childrenOf.has(e.from) && !childrenOf.get(e.from).includes(e.to)) childrenOf.get(e.from).push(e.to);
    }
  }
  const roots = nodes.filter(n => !parentOf.has(n.id)).map(n => n.id).sort();
  return { childrenOf, parentOf, roots };
}

// 全ノードを覆う bbox の右端/下端を返す（重なりチェック用ではなく配置後の並進に使用）
function shiftToOrigin(pos, nodes) {
  if (nodes.length === 0) return pos;
  let minX = Infinity, minY = Infinity;
  for (const n of nodes) {
    const p = pos.get(n.id);
    if (!p) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
  }
  if (!isFinite(minX)) return pos;
  const dx = -Math.min(0, minX), dy = -Math.min(0, minY);
  if (dx || dy) for (const n of nodes) { const p = pos.get(n.id); if (p) { p.x += dx; p.y += dy; } }
  return pos;
}

// 孤立ノード（座標未確定）をグリッドで末尾に配置する
// aspect は「並べたい W/H」。既定 1 は正方形＝従来と同一（cols = ceil(√n)）。
// §21 の層帯だけが 1 より大きい値を渡す: 帯の中の孤立ノードが正方形に固まると、
// 横帯のはずの帯が四角くなって段が読めなくなる（実測: 5 件が 2 列 3 行）。
// 箱は横長（190×64）なので、列数は箱の縦横比も入れて解く — n 件を W/H≈aspect に並べるには
// cols ≈ √(n · aspect · h/w)。
function placeIsolatedGrid(missingNodes, pos, startY, sep, aspect = 1) {
  const avgW = missingNodes.reduce((s, n) => s + n.w, 0) / missingNodes.length || 1;
  const avgH = missingNodes.reduce((s, n) => s + n.h, 0) / missingNodes.length || 1;
  const cols = Math.max(1, Math.ceil(Math.sqrt(missingNodes.length * (aspect > 0 ? aspect : 1) * (avgH / avgW))));
  let x = 0, y = startY, rowH = 0, col = 0;
  for (const n of missingNodes) {
    pos.set(n.id, { x, y });
    rowH = Math.max(rowH, n.h);
    x += n.w + sep;
    col++;
    if (col >= cols) { col = 0; x = 0; y += rowH + sep; rowH = 0; }
  }
  return pos;
}

// 森を BFS で辿り、親→子の順に並んだ id 列と各 id の深さを返す（反復・再帰なし）
// bfsOrder は「親は必ず自分の子より前に出る」ため、そのまま順方向に読めば top-down、
// 逆順に読めば bottom-up（子が親より先）の集計に使える — RTスタイルの木計算を非再帰化する土台。
function bfsWithDepth(childrenOf, roots) {
  const depthOf = new Map();
  const bfsOrder = [];
  const queue = roots.map(id => ({ id, depth: 0 }));
  let qi = 0;
  while (qi < queue.length) {
    const { id, depth } = queue[qi++];
    depthOf.set(id, depth);
    bfsOrder.push(id);
    for (const k of (childrenOf.get(id) || [])) queue.push({ id: k, depth: depth + 1 });
  }
  return { depthOf, bfsOrder };
}

// ─── tree: Reingold–Tilford 簡易版（森対応・非再帰） ───
// 「横方向（cross軸）」= direction TBならx、LRならy。「進行方向（along軸）」= TBならy、LRならx。
// 深い階層（数千段）でもコールスタックを使わないよう、すべて BFS 順の反復で計算する。
function layoutTree(nodes, edges, opts) {
  // §139 葉だけを多く持つ親（フォルダの中身など）は、葉を k 列に並べる（親は左上・葉は親の下から k 列）。
  //   k = 1〜4 のうち、空きの形（§132）で全体表示が一番大きくなる数（差が 2% 以内なら少ない方）。layout.pack: false で並べない
  if (opts.pack === false || opts.__leafCols) return layoutTreeK(nodes, edges, opts, opts.__leafCols || 1);
  let best = null;
  const kMax = opts.leafMin ? 8 : 4;
  for (let k = 1; k <= kMax; k++) {
    const pos = layoutTreeK(nodes, edges, opts, k);
    if (!pos.__wrapped && k > 1) break;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const n of nodes) { const p = pos.get(n.id); x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + n.w); y2 = Math.max(y2, p.y + n.h); }
    const fit = Math.max((x2 - x1) / layoutScreen, y2 - y1);
    if (!best || fit < best.fit * 0.98) best = { fit, pos };
  }
  return best.pos;
}
const TREE_LEAF_MIN = 6, WRAP_GAP = 30, WRAP_COL_GAP = 60, TREE_INDENT = 40, OUTLINE_GAP = 24;   // §139 これより葉の少ない親は列に並べない
function layoutTreeK(nodes, edges, opts, K) {
  const { nodeSep, rankSep, direction, hierarchyRel } = opts;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const { childrenOf, roots } = buildForest(nodes, edges, hierarchyRel);
  const pos = new Map();
  const horizontal = direction === 'LR';
  const crossSize = id => (horizontal ? byId.get(id).h : byId.get(id).w);
  const alongSize = id => (horizontal ? byId.get(id).w : byId.get(id).h);

  const { depthOf, bfsOrder } = bfsWithDepth(childrenOf, roots);
  // §139 葉だけの親の、葉の列分け（上から順に、列の長さをそろえる）
  const wraps = new Map(), placed = new Set();
  if (K > 1) for (const [id, kids] of childrenOf) {
    if (kids.length < (opts.leafMin || TREE_LEAF_MIN) || kids.some(k2 => (childrenOf.get(k2) || []).length)) continue;
    const k = Math.min(K, kids.length), per = Math.ceil(kids.length / k);
    const cols = Array.from({ length: k }, (_, c) => kids.slice(c * per, (c + 1) * per)).filter(c => c.length);
    wraps.set(id, { k: cols.length, cols });
  }
  const wrapOf = id => wraps.get(id);
  // §146 長い文の木（leafMin）: 葉と「字下げの束」だけを子に持つ親（深さ 1 以上）は、子を 1 列に字下げして積む
  //   （アウトライン）。展開した根拠の下に要素がぶら下がっても、兄弟の根拠が横へ散らない
  const outlined = new Set(), outRoots = [];
  if (opts.leafMin) {
    const { depthOf: d0, bfsOrder: o0 } = bfsWithDepth(childrenOf, roots);
    for (let i = o0.length - 1; i >= 0; i--) {
      const id = o0[i], kids = childrenOf.get(id) || [];
      const leaf = k2 => !(childrenOf.get(k2) || []).length;
      // 葉を 1 つも持たない親（柱ばかりの主張など）は横に並べたままにする（子 1 つは除く）
      if (d0.get(id) >= 1 && kids.length && kids.every(k2 => leaf(k2) || outlined.has(k2)) && (kids.length === 1 || kids.some(leaf))) outlined.add(id);
    }
    for (const id of o0) {
      const kids = childrenOf.get(id) || [];
      const par = [...childrenOf].find(([, ks]) => ks.includes(id));
      if (outlined.has(id) && !(par && outlined.has(par[0])) && kids.some(k2 => (childrenOf.get(k2) || []).length)) outRoots.push(id);
    }
  }
  const outBlock = new Map();   // id → { cross, along }（自分＋子孫を 1 列に積んだ大きさ）
  const outInner = new Set();
  for (const r of outRoots) {
    const st = [r], seq = [];
    while (st.length) { const id = st.pop(); seq.push(id); for (const k2 of (childrenOf.get(id) || [])) { outInner.add(k2); st.push(k2); } }
    for (let i = seq.length - 1; i >= 0; i--) {
      const id = seq[i]; let cross = crossSize(id), along = alongSize(id);
      for (const k2 of (childrenOf.get(id) || [])) { const b = outBlock.get(k2); cross = Math.max(cross, TREE_INDENT + b.cross); along += OUTLINE_GAP + b.along; }
      outBlock.set(id, { cross, along });
    }
  }
  for (const id of outRoots) wraps.delete(id);
  for (const id of outInner) wraps.delete(id);

  // 深さごとの進行方向オフセット（各レベルの最大 alongSize + rankSep を積算）
  const maxDepth = Math.max(0, ...[...depthOf.values()]);
  const maxSizeAtDepth = new Array(maxDepth + 1).fill(0);
  for (const n of nodes) if (!outInner.has(n.id)) maxSizeAtDepth[depthOf.get(n.id)] = Math.max(maxSizeAtDepth[depthOf.get(n.id)], alongSize(n.id));
  const depthOffset = [0];
  for (let d = 1; d <= maxDepth; d++) depthOffset[d] = depthOffset[d - 1] + maxSizeAtDepth[d - 1] + rankSep;

  // 各サブツリーが cross 軸方向に占める幅（子の合計 or 自分自身の大きい方）を bottom-up 集計
  // （bfsOrder は親が子より先に並ぶので、逆順に辿れば子が親より先に確定する）
  const crossExtent = new Map();
  for (let i = bfsOrder.length - 1; i >= 0; i--) {
    const id = bfsOrder[i];
    const kids = childrenOf.get(id) || [];
    if (kids.length === 0) { crossExtent.set(id, crossSize(id)); continue; }
    if (outBlock.has(id)) { crossExtent.set(id, outBlock.get(id).cross); continue; }
    if (wrapOf(id)) {
      const w = wrapOf(id);
      let col = 0;
      for (let c = 0; c < w.k; c++) col = Math.max(col, w.cols[c].reduce((t, k2, i2) => t + crossSize(k2) + (i2 ? nodeSep : 0), 0));
      crossExtent.set(id, opts.leafMin ? Math.max(crossSize(id), TREE_INDENT + col) : crossSize(id) + WRAP_GAP + col);
      continue;
    }
    let sum = 0;
    kids.forEach((k, i2) => { sum += crossExtent.get(k); if (i2 > 0) sum += nodeSep; });
    crossExtent.set(id, Math.max(sum, crossSize(id)));
  }

  // cross 軸の開始位置を top-down（bfsOrder を順方向）に配る。子は親の extent 内へ中央寄せ。
  // ノード自身の cross 中心は「自分に割り当てられた extent の中心」とする（子中心の平均を取る
  // 古典RTよりシンプルだが「simple version ok」の範囲内・重なりなしは保たれる）。
  const crossStartOf = new Map();
  let forestOffset = 0;
  for (const r of roots) { crossStartOf.set(r, forestOffset); forestOffset += crossExtent.get(r) + nodeSep; }
  for (const id of bfsOrder) {
    const kids = childrenOf.get(id) || [];
    if (kids.length === 0) continue;
    const myExt = crossExtent.get(id);
    const myStart = crossStartOf.get(id);
    if (wrapOf(id) || outBlock.has(id)) continue;
    let kidsTotal = 0;
    kids.forEach((k, i) => { kidsTotal += crossExtent.get(k); if (i > 0) kidsTotal += nodeSep; });
    let x = myStart + (myExt - kidsTotal) / 2;
    for (const k of kids) {
      crossStartOf.set(k, x);
      x += crossExtent.get(k) + nodeSep;
    }
  }

  for (const n of nodes) {
    if (placed.has(n.id)) continue;
    const along = depthOffset[depthOf.get(n.id)];
    const cc = (wrapOf(n.id) || outRoots.includes(n.id)) ? crossStartOf.get(n.id) + crossSize(n.id) / 2 : crossStartOf.get(n.id) + crossExtent.get(n.id) / 2;
    if (horizontal) pos.set(n.id, { x: along, y: cc - n.h / 2 });
    else pos.set(n.id, { x: cc - n.w / 2, y: along });
    if (outRoots.includes(n.id)) {
      // 子孫を親の下へ 1 列に（親の左端から TREE_INDENT ずつ字下げ）
      const st = [[n.id, crossStartOf.get(n.id), along]];
      while (st.length) {
        const [id, c0, a0] = st.pop();
        let a = a0 + alongSize(id) + OUTLINE_GAP;
        for (const k2 of (childrenOf.get(id) || [])) {
          const c = c0 + TREE_INDENT;
          pos.set(k2, horizontal ? { x: a, y: c } : { x: c, y: a });
          placed.add(k2);
          st.push([k2, c, a]);
          a += outBlock.get(k2).along + OUTLINE_GAP;
        }
      }
      continue;
    }
    const w = wrapOf(n.id);
    if (!w) continue;
    // 葉を k 列に: 1 列目は次の深さの位置、2 列目以降は葉の幅＋列の間ずつ進む。cross は親の下（右）から
    let a = depthOffset[depthOf.get(n.id) + 1];
    for (const col of w.cols) {
      // §146 長い文の木（leafMin）は、葉を親の真下から少し字下げして積む（親の横から始めると横に広がりすぎる）
      let c = crossStartOf.get(n.id) + (opts.leafMin ? TREE_INDENT : crossSize(n.id) + WRAP_GAP);
      for (const k2 of col) {
        pos.set(k2, horizontal ? { x: a, y: c } : { x: c, y: a });
        placed.add(k2);
        c += crossSize(k2) + nodeSep;
      }
      a += Math.max(...col.map(alongSize)) + WRAP_COL_GAP;
    }
  }
  if (wraps.size || outRoots.length) pos.__wrapped = true;
  return pos;
}

// ─── layered: DAGランク（最長路）+ 重心法 + rankSep/nodeSep配置 ───
// opts.maxRankWidth: 1 ランクの cross 方向の長さの上限（省略＝無制限＝従来通り）。
//   超えるランクは複数行（列）へ折り返す＝87 ノードの Imports が縦 3,000px の帯に伸びるのを防ぐ。
function layoutLayered(nodes, edges, opts) {
  const { nodeSep, rankSep, direction } = opts;
  const maxRankWidth = (typeof opts.maxRankWidth === 'number' && opts.maxRankWidth > 0) ? opts.maxRankWidth : 0;
  const horizontal = direction === 'LR';
  const byId = new Map(nodes.map(n => [n.id, n]));

  // サイクル除去: DFS で back-edge を検出し取り除く（決定的・非再帰＝深いグラフでも安全）。
  // §67 流れ順で切る: 入る辺の無い箱（入口）から書いた順に始め、隣も辺を書いた順にたどる。
  // 以前は id の名前順で始めていたので、ループのどこで切るかが名前で決まり、判断の菱形が
  // 最上段に来ることがあった。閉路の無いグラフは DAG がそのままなので配置は変わらない。
  const adj = new Map(nodes.map(n => [n.id, []]));
  for (const e of edges) if (e.from !== e.to && !adj.get(e.from).includes(e.to)) adj.get(e.from).push(e.to);
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map(nodes.map(n => [n.id, WHITE]));
  const dagAdj = new Map(nodes.map(n => [n.id, []]));
  const sortedIds = nodes.map(n => n.id).sort();
  const hasIn = new Set();
  for (const e of edges) if (e.from !== e.to) hasIn.add(e.to);
  const declared = nodes.map(n => n.id);
  const dfsOrder = [...declared.filter(id => !hasIn.has(id)), ...declared.filter(id => hasIn.has(id))];
  for (const start of dfsOrder) {
    if (color.get(start) !== WHITE) continue;
    color.set(start, GRAY);
    const stack = [{ u: start, i: 0 }]; // 明示スタックで DFS を反復化（再帰スタック溢れを回避）
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const neighbors = adj.get(frame.u);
      if (frame.i < neighbors.length) {
        const v = neighbors[frame.i++];
        const c = color.get(v);
        if (c === WHITE) { dagAdj.get(frame.u).push(v); color.set(v, GRAY); stack.push({ u: v, i: 0 }); }
        else if (c === GRAY) { /* back-edge → 破棄（サイクル切断） */ }
        else { dagAdj.get(frame.u).push(v); }
      } else {
        color.set(frame.u, BLACK);
        stack.pop();
      }
    }
  }

  // 最長路ランク付け（DAG上でトポロジカル順に緩和）
  const indeg = new Map(nodes.map(n => [n.id, 0]));
  for (const arr of dagAdj.values()) for (const v of arr) indeg.set(v, indeg.get(v) + 1);
  const rank = new Map(nodes.map(n => [n.id, 0]));
  const queue = sortedIds.filter(id => indeg.get(id) === 0);
  const indegWork = new Map(indeg);
  let qi = 0;
  while (qi < queue.length) {
    const u = queue[qi++];
    for (const v of dagAdj.get(u).slice().sort()) {
      rank.set(v, Math.max(rank.get(v), rank.get(u) + 1));
      indegWork.set(v, indegWork.get(v) - 1);
      if (indegWork.get(v) === 0) queue.push(v);
    }
  }
  // 未処理（孤立サイクル残留 等）は rank 0 のまま

  const maxRank = Math.max(0, ...[...rank.values()]);
  const layers = Array.from({ length: maxRank + 1 }, () => []);
  for (const id of sortedIds) layers[rank.get(id)].push(id);

  // §67 #3 枠（ループ枠など）: メンバーを段の中で隣どうしに寄せ、外の箱を枠の外へ出す。
  // 箱が 2 つの枠に入っていれば先に書いた枠だけを見る。枠が無ければ以下は何もしない。
  const frameOf = new Map();
  const frames = [];
  for (const f of opts.frames || []) {
    const members = (f.members || []).filter(id => byId.has(id) && !frameOf.has(id));
    if (!members.length) continue;
    const fi = frames.length;
    frames.push({ members, pad: typeof f.pad === 'number' && f.pad >= 0 ? f.pad : 24 });
    for (const id of members) frameOf.set(id, fi);
  }
  // 段の並びを「枠ごとのかたまり」に組み直す。かたまりの位置はメンバーの重心の平均（同値は元の順）
  const groupBlocks = (ids, key) => {
    if (!frames.length) return ids;
    const blocks = [], byFrame = new Map();
    ids.forEach((id, i) => {
      const fi = frameOf.get(id);
      if (fi === undefined) { blocks.push({ ids: [id], sum: key(id, i), n: 1, first: i }); return; }
      let b = byFrame.get(fi);
      if (!b) { b = { ids: [], sum: 0, n: 0, first: i }; byFrame.set(fi, b); blocks.push(b); }
      b.ids.push(id); b.sum += key(id, i); b.n++;
    });
    blocks.sort((a, b) => a.sum / a.n - b.sum / b.n || a.first - b.first);
    return blocks.flatMap(b => b.ids);
  };
  for (let li = 0; li < layers.length; li++) layers[li] = groupBlocks(layers[li], (id, i) => i);

  // 重心法による交差削減（数スイープ、決定的）
  const posInLayer = new Map();
  layers.forEach(layer => layer.forEach((id, i) => posInLayer.set(id, i)));
  const neighborsUp = new Map(nodes.map(n => [n.id, []]));
  const neighborsDown = new Map(nodes.map(n => [n.id, []]));
  for (const e of edges) {
    if (e.from === e.to) continue;
    const r1 = rank.get(e.from), r2 = rank.get(e.to);
    if (r1 < r2) { neighborsDown.get(e.from).push(e.to); neighborsUp.get(e.to).push(e.from); }
    else if (r2 < r1) { neighborsDown.get(e.to).push(e.from); neighborsUp.get(e.from).push(e.to); }
  }
  function barycenter(id, neighborsMap) {
    const ns = neighborsMap.get(id);
    if (!ns.length) return posInLayer.get(id);
    let sum = 0;
    for (const n of ns) sum += posInLayer.get(n);
    return sum / ns.length;
  }
  const SWEEPS = 4;
  for (let s = 0; s < SWEEPS; s++) {
    const downward = s % 2 === 0;
    const range = downward
      ? Array.from({ length: layers.length }, (_, i) => i).slice(1)
      : Array.from({ length: layers.length }, (_, i) => i).slice(0, -1).reverse();
    for (const li of range) {
      const neighborsMap = downward ? neighborsUp : neighborsDown;
      const layer = layers[li];
      const withBc = layer.map(id => ({ id, bc: barycenter(id, neighborsMap) }));
      // 安定ソート: bc 同値は元の id 順を保持（決定性）
      withBc.sort((a, b) => a.bc - b.bc || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const bcOf = new Map(withBc.map(x => [x.id, x.bc]));
      layers[li] = groupBlocks(withBc.map(x => x.id), id => bcOf.get(id));
      layers[li].forEach((id, i) => posInLayer.set(id, i));
    }
  }

  // 座標割当: ランク方向= rankSep 積算、レイヤー内= nodeSep で並べ中央寄せ
  const crossOf = id => (horizontal ? byId.get(id).h : byId.get(id).w);
  const alongOf = id => (horizontal ? byId.get(id).w : byId.get(id).h);
  // 枠の境目では、枠の余白の分だけ間をあける（枠が無ければ nodeSep のまま）
  const gapBetween = (p, q) => {
    const fp = frameOf.get(p), fq = frameOf.get(q);
    if (fp === fq) return nodeSep;
    return nodeSep + (fp !== undefined ? frames[fp].pad : 0) + (fq !== undefined ? frames[fq].pad : 0);
  };
  const crossTotal = row => { let t = 0; row.forEach((id, i) => { t += crossOf(id); if (i > 0) t += gapBetween(row[i - 1], id); }); return t; };
  // maxRankWidth を超えるランクは複数行（列）へ折り返す（未指定なら 1 行のまま＝従来と同一）
  const rowsOfRank = layers.map(layer => {
    if (!maxRankWidth || !layer.length) return [layer];
    const rows = [];
    let cur = [], t = 0;
    for (const id of layer) {
      const c = crossOf(id);
      if (cur.length && t + nodeSep + c > maxRankWidth) { rows.push(cur); cur = []; t = 0; }
      t += (cur.length ? nodeSep : 0) + c;
      cur.push(id);
    }
    if (cur.length) rows.push(cur);
    return rows;
  });

  // ランクの厚み（折返した行数ぶん）と cross 方向の占有長
  const rankThick = [], rankCross = [];
  for (let r = 0; r <= maxRank; r++) {
    const rowMaxAlong = Math.max(0, ...layers[r].map(alongOf));
    const rowCount = rowsOfRank[r].length;
    rankThick[r] = rowMaxAlong * rowCount + nodeSep * (rowCount - 1);
    rankCross[r] = Math.max(0, ...rowsOfRank[r].map(crossTotal));
  }
  // maxBandLength: ランク軸（進行方向）の帯を折り返す上限。長い鎖が一直線に伸びて
  // bbox が極端に横長（LR）になるのを防ぐ。未指定なら 1 帯＝従来と同一。
  const maxBandLength = (typeof opts.maxBandLength === 'number' && opts.maxBandLength > 0) ? opts.maxBandLength : 0;
  const bands = [];                       // [{ ranks:[r…], along:[オフセット], cross, crossSize }]
  let cur = { ranks: [], along: [], len: 0, crossSize: 0 };
  // 枠の上（見出し 14px＋余白）と下（余白）が前後の段に食い込まないよう、段の間を足す
  const FRAME_HEAD = 14, FRAME_CLEAR = 24;
  const extraBefore = new Array(maxRank + 1).fill(0);
  if (frames.length) {
    const top = new Array(maxRank + 1).fill(0), bottom = new Array(maxRank + 1).fill(0);
    for (const f of frames) {
      const rs = f.members.map(id => rank.get(id));
      const r0 = Math.min(...rs), r1 = Math.max(...rs);
      top[r0] = Math.max(top[r0], f.pad + FRAME_HEAD);
      bottom[r1] = Math.max(bottom[r1], f.pad);
    }
    for (let r = 1; r <= maxRank; r++) extraBefore[r] = Math.max(0, top[r] + bottom[r - 1] + FRAME_CLEAR - rankSep);
  }
  // §69 列の折り返し（TB）: 切ってよい段の間だけで列に分ける。列の頭には前の列から続く印の場所をあける
  // §135 列の頭で続いている枠（列をまたぐループ）の見出しの分だけ、列の頭をあける（入れ子なら重ねた数だけ）
  const FRAME_TITLE = 34;
  const contHead = r => frames.reduce((t, f) => {
    const rs = f.members.map(id => rank.get(id));
    return t + (Math.min(...rs) < r && r <= Math.max(...rs) ? f.pad + FRAME_TITLE : 0);
  }, 0);
  const colStarts = (opts.columns && !horizontal)
    ? chooseColumns({ nodes, edges, rank, maxRank, layers, rankThick, rankCross, extraBefore, frames, rankSep, byId, columns: opts.columns, contHead })
    : null;
  for (let r = 0; r <= maxRank; r++) {
    if (colStarts ? colStarts.has(r) : (maxBandLength && cur.ranks.length && cur.len + rankThick[r] > maxBandLength)) {
      bands.push(cur); cur = { ranks: [], along: [], len: colStarts ? COL_MARK_SPACE + contHead(r) : 0, crossSize: 0 };
    }
    if (cur.ranks.length) cur.len += extraBefore[r];
    cur.along.push(cur.len);
    cur.ranks.push(r);
    cur.len += rankThick[r] + rankSep;
    cur.crossSize = Math.max(cur.crossSize, rankCross[r]);
  }
  if (cur.ranks.length) bands.push(cur);
  let bandCross = 0;
  const bandGap = colStarts ? rankSep + COL_EXTRA_GAP : rankSep;
  for (const b of bands) { b.cross = bandCross; bandCross += b.crossSize + bandGap; }

  const pos = new Map();
  for (const band of bands) {
    band.ranks.forEach((r, bi) => {
      const rowMaxAlong = Math.max(0, ...layers[r].map(alongOf));
      rowsOfRank[r].forEach((row, ri) => {
        // 帯の中で cross 方向に中央寄せ（1 帯・折返し無しなら従来の maxCross 中央寄せと一致）
        let cross = band.cross + (band.crossSize - crossTotal(row)) / 2;
        const along = band.along[bi] + ri * (rowMaxAlong + nodeSep);
        row.forEach((id, k) => {
          if (k > 0) cross += gapBetween(row[k - 1], id);
          if (horizontal) pos.set(id, { x: along, y: cross });
          else pos.set(id, colStarts ? { x: cross, y: along, col: bands.indexOf(band) } : { x: cross, y: along });
          cross += crossOf(id);
        });
      });
    });
  }
  if (frames.length) alignFrameRows(pos, frames, frameOf, bands, rowsOfRank, { horizontal, crossOf });
  if (frames.length) pushOutOfFrames(pos, frames, layers, rank, { horizontal, nodeSep, crossOf, colOf: colStarts ? id => pos.get(id).col : null });
  // 枠で外へ押し出した分、隣の列へ食い込んだら後ろの列ごと右へずらす
  if (colStarts && bands.length > 1) {
    let prevRight = -Infinity;
    // 列の端は箱だけでなく枠の外接（メンバー＋余白）まで見る。列の間＝戻り線の通り道を残す
    for (const band of bands) {
      const ids = band.ranks.flatMap(r => layers[r]);
      const inBand = new Set(ids);
      const edges = () => {
        let l = Math.min(...ids.map(id => pos.get(id).x)), r = Math.max(...ids.map(id => pos.get(id).x + byId.get(id).w));
        for (const f of frames) {
          const ms = f.members.filter(id => inBand.has(id));
          if (!ms.length) continue;
          l = Math.min(l, Math.min(...ms.map(id => pos.get(id).x)) - f.pad);
          r = Math.max(r, Math.max(...ms.map(id => pos.get(id).x + byId.get(id).w)) + f.pad);
        }
        return { l, r };
      };
      const need = prevRight + bandGap - edges().l;
      if (need > 0 && prevRight > -Infinity) for (const id of ids) pos.get(id).x += need;
      prevRight = edges().r;
    }
  }
  return pos;
}

// §69 列の折り返し。印（①②…）の円 40px と線の分を列の頭と尻に取る
export const COL_MARK_SPACE = 76;   // 列の印（40px）＋線の間（36px = フローの段の間 §134）。model.js の COL_MARK_GAP と同じ
const COL_EXTRA_GAP = 48, COL_MAX = 4;
// 切ってよい段の間 g（段 g-1 と g の間）を集め、空きの形で全体表示が一番大きく（§134）、印の前で切り、列が少ない組を選ぶ。
// 戻り値は列の先頭の段の集合（1 列なら null）。
function chooseColumns({ nodes, edges, rank, maxRank, layers, rankThick, rankCross, extraBefore, frames, rankSep, byId, columns, contHead }) {
  if (maxRank < 3) return null;
  const pairs = new Set();
  const fwd = new Array(maxRank + 2).fill(0), rev = new Array(maxRank + 2).fill(0), loopRev = new Array(maxRank + 2).fill(0);
  for (const e of edges) {
    if (e.from === e.to || pairs.has(e.from + '\u0000' + e.to)) continue;
    pairs.add(e.from + '\u0000' + e.to);
    const a = rank.get(e.from), b = rank.get(e.to);
    if (a === b) continue;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const loop = a > b && frames.some(f => f.members.includes(e.from) && f.members.includes(e.to));   // §135 ループの戻り線
    for (let g = lo + 1; g <= hi; g++) (a < b ? fwd : loop ? loopRev : rev)[g]++;
  }
  // §135 ループの枠の中でも切ってよい（枠は列ごとに分けて「続き」で描く）。ただし前向きの線が 1 本で、
  //   逆向きの線は枠（ループ）の中の戻り線だけ。枠の中の切れ目は 1 つにつき 10% の損
  const inFrame = new Array(maxRank + 2).fill(0);
  for (const f of frames) {
    const rs = f.members.map(id => rank.get(id));
    for (let g = Math.min(...rs) + 1; g <= Math.max(...rs); g++) inFrame[g]++;
  }
  const marked = r => layers[r].some(id => byId.get(id).breakBefore);
  const allowed = [];
  for (let g = 2; g <= maxRank - 1; g++) {      // 列に段が 1 つだけ残らない（始め・終わりだけの列を作らない）
    if (fwd[g] !== 1 || rev[g] !== 0) continue;
    if (marked(g - 1) && !marked(g)) continue;  // 見出しの箱だけが列の尻に残らない
    allowed.push(g);
  }
  const ks = columns === 'auto' ? Array.from({ length: COL_MAX }, (_, i) => i + 1) : [columns];
  const colLen = (r0, r1, head) => {
    let t = head ? COL_MARK_SPACE + contHead(r0) : 0;
    for (let r = r0; r < r1; r++) t += (r > r0 ? extraBefore[r] + rankSep : 0) + rankThick[r];
    return t + (r1 <= maxRank ? COL_MARK_SPACE : 0);
  };
  const colW = (r0, r1) => Math.max(0, ...rankCross.slice(r0, r1));
  let best = null;
  const tryCuts = (cut) => {
    const b = [0, ...cut, maxRank + 1];
    for (let i = 0; i + 1 < b.length; i++) if (b[i + 1] - b[i] < 2) return;
    let w = 0, h = 0;
    for (let i = 0; i + 1 < b.length; i++) { w += colW(b[i], b[i + 1]); h = Math.max(h, colLen(b[i], b[i + 1], i > 0)); }
    w += (b.length - 2) * (rankSep + COL_EXTRA_GAP);
    const cost = Math.max(w / layoutScreen, h) *
      (1 + cut.reduce((t, g) => t + (marked(g) ? 0 : 0.05) + (inFrame[g] ? 0.03 : 0), 0) + 0.02 * cut.length);
    if (!best || cost < best.cost - 1e-9) best = { cost, cut };
  };
  const walk = (from, need, cut) => {
    if (!need) { tryCuts(cut); return; }
    for (let i = from; i < allowed.length; i++) walk(i + 1, need - 1, [...cut, allowed[i]]);
  };
  for (const k of ks) if (k - 1 <= allowed.length) walk(0, k - 1, []);
  return best && best.cut.length ? new Set(best.cut) : null;
}

// §67 #3 枠の外の箱を、枠の左右（LR なら上下）の外へ押し出す。枠の幅は段ごとに違うので、
// 枠がかかる全ての段で「枠の外接＋余白＋nodeSep」より内側にいる外の箱を、その側ごとまとめてずらす。
// §156 枠の中の箱を 1 本の軸にそろえる。段ごとに中央寄せすると、枠の外の箱と並ぶ段（例: 判断の菱形の横に Write log）
// だけ枠のメンバーが横へずれる。枠のメンバーだけの段（同じ帯＝列の中）の中心を軸とし、枠の外の箱と並ぶ段は
// 段ごと動かして、その段の枠のメンバーのかたまりの中心を軸に合わせる。段に 2 つ以上の枠のメンバーがいる段・軸の無い枠は触らない。
function alignFrameRows(pos, frames, frameOf, bands, rowsOfRank, { horizontal, crossOf }) {
  const c = id => horizontal ? pos.get(id).y : pos.get(id).x;
  const move = (id, d) => { const p = pos.get(id); if (horizontal) p.y += d; else p.x += d; };
  const mid = ids => (Math.min(...ids.map(c)) + Math.max(...ids.map(id => c(id) + crossOf(id)))) / 2;
  for (const band of bands) {
    const rows = band.ranks.flatMap(r => rowsOfRank[r]);
    const axis = new Map();   // 枠の番号 → 軸
    for (const row of rows) {
      const f = frameOf.get(row[0]);
      if (f !== undefined && !axis.has(f) && row.every(id => frameOf.get(id) === f)) axis.set(f, mid(row));
    }
    for (const row of rows) {
      const fs = new Set(row.map(id => frameOf.get(id)).filter(f => f !== undefined));
      if (fs.size !== 1 || row.every(id => frameOf.has(id))) continue;
      const f = [...fs][0];
      if (!axis.has(f)) continue;
      const d = axis.get(f) - mid(row.filter(id => frameOf.get(id) === f));
      if (Math.abs(d) > 0.5) for (const id of row) move(id, d);
    }
  }
}

function pushOutOfFrames(pos, frames, layers, rank, { horizontal, nodeSep, crossOf, colOf }) {
  const c = id => horizontal ? pos.get(id).y : pos.get(id).x;
  const move = (id, d) => { const p = pos.get(id); if (horizontal) p.y += d; else p.x += d; };
  for (const f0 of frames) {
   // §135 列をまたぐ枠は列ごとの部分として扱う
   const parts = colOf ? [...new Set(f0.members.map(colOf))].map(k => ({ ...f0, members: f0.members.filter(id => colOf(id) === k) })) : [f0];
   for (const f of parts) {
    const rs = f.members.map(id => rank.get(id));
    const r0 = Math.min(...rs), r1 = Math.max(...rs);
    const members = new Set(f.members);
    const F1 = Math.min(...f.members.map(c)) - f.pad;
    const F2 = Math.max(...f.members.map(id => c(id) + crossOf(id))) + f.pad;
    for (let r = r0; r <= r1; r++) {
      const row = layers[r];
      const idx = row.map((id, i) => members.has(id) ? i : -1).filter(i => i >= 0);
      const mid = (F1 + F2) / 2;
      const left = [], right = [];
      row.forEach((id, i) => {
        if (members.has(id)) return;
        const isLeft = idx.length ? i < idx[0] : c(id) + crossOf(id) / 2 < mid;
        (isLeft ? left : right).push(id);
      });
      const dl = Math.max(0, ...left.map(id => c(id) + crossOf(id) + nodeSep - F1));
      if (dl > 0) for (const id of left) move(id, -dl);
      const dr = Math.max(0, ...right.map(id => F2 + nodeSep - c(id)));
      if (dr > 0) for (const id of right) move(id, dr);
    }
   }
  }
  // 左（上）へ押し出して負になった分を戻す
  const min = Math.min(...[...pos.keys()].map(c));
  if (min < 0) for (const id of pos.keys()) move(id, -min);
}

// ─── force: Fruchterman–Reingold（seed固定）+ de-overlap ───
function layoutForce(nodes, edges, opts) {
  const { seed, nodeSep } = opts;
  const rng = mulberry32(seed);
  const n = nodes.length;
  if (n === 0) return new Map();
  // 反発計算は O(n^2)/iteration。大規模グラフでも ~1s 級に収まるよう、
  // n^2 * iterations の総演算量に上限を設けて自動的に反復回数を落とす（品質より締切厳守）。
  const MAX_PRODUCT = 1.2e8;
  const iterations = Math.max(20, Math.min(opts.iterations, Math.floor(MAX_PRODUCT / Math.max(1, n * n))));
  // 理想距離 k はノードの実サイズを考慮する（点として扱うと箱の大きさ分だけ確実に重なるため、
  // 平均ボックス面積×余白係数から広さを決め、de-overlap の後始末を軽くする）。
  let avgW = 0, avgH = 0;
  for (const nd of nodes) { avgW += nd.w; avgH += nd.h; }
  avgW /= n; avgH /= n;
  const area = Math.max(1, n) * (avgW + nodeSep) * (avgH + nodeSep) * 2.2;
  const k = Math.sqrt(area / n);
  const idx = new Map(nodes.map((node, i) => [node.id, i]));
  const px = new Float64Array(n), py = new Float64Array(n);
  // 初期配置: 決定的擬似乱数で円環状に散らす（毎回同じ結果になるよう id 順で処理）
  const ordered = nodes.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const node of ordered) {
    const i = idx.get(node.id);
    px[i] = (rng() - 0.5) * k * Math.sqrt(n) * 4;
    py[i] = (rng() - 0.5) * k * Math.sqrt(n) * 4;
  }
  const disp = { x: new Float64Array(n), y: new Float64Array(n) };
  const edgeIdx = edges
    .filter(e => e.from !== e.to)
    .map(e => [idx.get(e.from), idx.get(e.to)])
    .filter(([a, b]) => a != null && b != null);

  let temp = k * Math.sqrt(n) * 0.4;
  const cool = temp / Math.max(1, iterations);
  for (let it = 0; it < iterations; it++) {
    disp.x.fill(0); disp.y.fill(0);
    // 斥力（全ペア O(n^2)。~1000ノードでも許容範囲）
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = px[i] - px[j], dy = py[i] - py[j];
        let dist2 = dx * dx + dy * dy;
        if (dist2 < 1e-6) { dx = 0.01; dy = 0.01; dist2 = 0.0002; }
        const dist = Math.sqrt(dist2);
        const force = (k * k) / dist;
        const ux = dx / dist, uy = dy / dist;
        disp.x[i] += ux * force; disp.y[i] += uy * force;
        disp.x[j] -= ux * force; disp.y[j] -= uy * force;
      }
    }
    // 引力（エッジ）
    for (const [a, b] of edgeIdx) {
      let dx = px[a] - px[b], dy = py[a] - py[b];
      let dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const force = (dist * dist) / k;
      const ux = dx / dist, uy = dy / dist;
      disp.x[a] -= ux * force; disp.y[a] -= uy * force;
      disp.x[b] += ux * force; disp.y[b] += uy * force;
    }
    // 変位を temperature でクリップして適用
    for (let i = 0; i < n; i++) {
      const dlen = Math.sqrt(disp.x[i] * disp.x[i] + disp.y[i] * disp.y[i]) || 0.01;
      const lim = Math.min(dlen, temp);
      px[i] += (disp.x[i] / dlen) * lim;
      py[i] += (disp.y[i] / dlen) * lim;
    }
    temp = Math.max(0.01, temp - cool);
  }

  const pos = new Map();
  for (const node of nodes) {
    const i = idx.get(node.id);
    pos.set(node.id, { x: px[i] - node.w / 2, y: py[i] - node.h / 2 });
  }
  deoverlap(nodes, pos, nodeSep);
  return pos;
}

// bbox の重なりを単純な押し出しで解消する（決定的: id順に反復）
// パス数は O(n^2) の反復コストが大規模グラフで支配的にならないよう件数に応じて絞る
// （呼び出し側で初期配置の重なりを極力減らしておくのが本筋。ここは最終保証の後始末）。
// ループ内は Map lookup を避けるため配列にフラット化してから処理する（大規模グラフの実測ボトルネック対策）。
function deoverlap(nodes, pos, sep) {
  const ordered = nodes
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(n => { const p = pos.get(n.id); return { w: n.w, h: n.h, p }; });
  const MAX_PASSES = ordered.length > 400 ? 40 : 60;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let moved = false;
    for (let i = 0; i < ordered.length; i++) {
      const a = ordered[i], pa = a.p;
      for (let j = i + 1; j < ordered.length; j++) {
        const b = ordered[j], pb = b.p;
        const overlapX = Math.min(pa.x + a.w, pb.x + b.w) - Math.max(pa.x, pb.x);
        const overlapY = Math.min(pa.y + a.h, pb.y + b.h) - Math.max(pa.y, pb.y);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          if (overlapX < overlapY) {
            const push = overlapX / 2 + sep / 2 + 0.5;
            const acx = pa.x + a.w / 2, bcx = pb.x + b.w / 2;
            if (acx <= bcx) { pa.x -= push; pb.x += push; } else { pa.x += push; pb.x -= push; }
          } else {
            const push = overlapY / 2 + sep / 2 + 0.5;
            const acy = pa.y + a.h / 2, bcy = pb.y + b.h / 2;
            if (acy <= bcy) { pa.y -= push; pb.y += push; } else { pa.y += push; pb.y -= push; }
          }
        }
      }
    }
    if (!moved) break;
  }
}

// ─── nested: コンテナ入れ子（FFBD/IBD・GRAPH_CONTRACT §7.4） ───
// opts.containers: [{ id, parent?, members:[nodeId…], pad? }]
//   members … そのコンテナの「直接の」ブロック（子コンテナは parent で宣言する。
//   両方に現れたノードは「より深いコンテナ」のものと解釈する＝呼び出し側が全子孫を渡しても壊れない）
// opts.inner: コンテナ内部の配置アルゴリズム（layered|tree|force|grid・既定 layered）
// 戻り値はノードの絶対座標だけ（コンテナの矩形は model.groupRect が members から再計算する）。
// コンテナの箱は「内側 bbox + 2*pad（+ ラベル高 LABEL_H を上に）」で見積もり、その箱同士を
// 重ならないように詰める＝groupRect(pad) の結果と一致し、コンテナ同士も重ならない。
const NESTED_LABEL_H = 24;   // model.js groupRect がラベル用に上へ足す高さと一致させること

function packBoxes(boxes, direction, gap) {
  const out = new Map();
  const per = Math.max(1, Math.ceil(Math.sqrt(boxes.length)));
  if (direction === 'TB') {           // 縦に流して per 個で列を折り返す
    let x = 0, y = 0, colW = 0, row = 0;
    for (const b of boxes) {
      out.set(b.id, { x, y });
      y += b.h + gap; colW = Math.max(colW, b.w);
      if (++row >= per) { row = 0; y = 0; x += colW + gap; colW = 0; }
    }
  } else {                            // LR（既定）: 横に流して per 個で行を折り返す
    let x = 0, y = 0, rowH = 0, col = 0;
    for (const b of boxes) {
      out.set(b.id, { x, y });
      x += b.w + gap; rowH = Math.max(rowH, b.h);
      if (++col >= per) { col = 0; x = 0; y += rowH + gap; rowH = 0; }
    }
  }
  return out;
}

function layoutNested(nodes, edges, opts) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const inner = ['tree', 'layered', 'force', 'grid', 'radial'].includes(opts.inner) ? opts.inner : 'layered';

  // ① コンテナ定義の正規化（重複 id・ノードと同 id・未知メンバ・未知親・循環を落とす）
  const cs = [];
  const seenC = new Set();
  for (const c of opts.containers || []) {
    if (!c || c.id == null) continue;
    const id = String(c.id);
    if (seenC.has(id) || byId.has(id)) continue;
    seenC.add(id);
    cs.push({
      id, parent: c.parent != null ? String(c.parent) : null,
      members: [...new Set((c.members || []).map(String))].filter(m => byId.has(m)),
      pad: (typeof c.pad === 'number' && c.pad >= 0) ? c.pad : 24,
      w: 0, h: 0, local: new Map(),
    });
  }
  if (!cs.length) return layoutGraph(nodes, edges, { ...opts, algorithm: inner, containers: undefined });
  const cById = new Map(cs.map(c => [c.id, c]));
  for (const c of cs) if (c.parent != null && !cById.has(c.parent)) c.parent = null;
  for (const c of cs) {                       // 親を辿って自分へ戻る＝循環 → その辺を切る
    const path = new Set([c.id]);
    let p = c.parent;
    for (let g = 0; p != null && g < 1000; g++) {
      if (path.has(p)) { c.parent = null; break; }
      path.add(p); p = cById.get(p)?.parent ?? null;
    }
  }
  const depthOfC = new Map();
  for (const c of cs) {
    let d = 0, p = c.parent;
    for (let g = 0; p != null && g < 1000; g++) { d++; p = cById.get(p)?.parent ?? null; }
    depthOfC.set(c.id, d);
  }
  // ② ノード → 所属コンテナ（同じノードが複数に居たら「より深い方」＝同深度なら宣言順）
  const ownerOf = new Map();
  for (const c of cs) for (const m of c.members) {
    const cur = ownerOf.get(m);
    if (cur == null || depthOfC.get(c.id) > depthOfC.get(cur)) ownerOf.set(m, c.id);
  }
  const childrenOfC = new Map(cs.map(c => [c.id, []]));
  const topContainers = [];
  for (const c of cs) (c.parent != null ? childrenOfC.get(c.parent) : topContainers).push(c);

  // ある node が、コンテナ cid の中では「どのアイテム」に見えるか（自分自身 or 途中の子コンテナ）
  const itemIn = (nodeId, cid) => {
    let cur = ownerOf.get(nodeId);
    if (cur == null) return null;
    if (cur === cid) return nodeId;
    for (let g = 0; cur != null && g < 1000; g++) {
      const c = cById.get(cur);
      if (!c) return null;
      if (c.parent === cid) return c.id;
      cur = c.parent;
    }
    return null;
  };

  // ③ 深い順に内部レイアウト（子コンテナのサイズが確定してから親を組む）
  const order = cs.slice().sort((a, b) => (depthOfC.get(b.id) - depthOfC.get(a.id)) || (a.id < b.id ? -1 : 1));
  for (const c of order) {
    const items = [];
    for (const m of c.members) if (ownerOf.get(m) === c.id) { const n = byId.get(m); items.push({ id: m, w: n.w, h: n.h }); }
    for (const sc of childrenOfC.get(c.id)) items.push({ id: sc.id, w: sc.w, h: sc.h });
    if (!items.length) { c.w = 200; c.h = 120; continue; }
    const itemIds = new Set(items.map(i => i.id));
    const itemEdges = [];
    for (const e of edges) {
      const a = itemIn(e.from, c.id), b = itemIn(e.to, c.id);
      if (a && b && a !== b && itemIds.has(a) && itemIds.has(b)) itemEdges.push({ from: a, to: b, rel: e.rel });
    }
    const pos = layoutGraph(items, itemEdges, { ...opts, algorithm: inner, containers: undefined, inner: undefined });
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const it of items) {
      const p = pos.get(it.id) || { x: 0, y: 0 };
      x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y);
      x2 = Math.max(x2, p.x + it.w); y2 = Math.max(y2, p.y + it.h);
    }
    for (const it of items) {
      const p = pos.get(it.id) || { x: 0, y: 0 };
      c.local.set(it.id, { x: p.x - x1 + c.pad, y: p.y - y1 + c.pad + NESTED_LABEL_H });
    }
    c.w = (x2 - x1) + c.pad * 2;
    c.h = (y2 - y1) + c.pad * 2 + NESTED_LABEL_H;
  }

  // ④ トップレベル（コンテナの箱＋どこにも属さないノード）を重ならないように詰める
  const freeNodes = nodes.filter(n => !ownerOf.has(n.id));
  const boxes = [...topContainers.map(c => ({ id: c.id, w: c.w, h: c.h })), ...freeNodes.map(n => ({ id: n.id, w: n.w, h: n.h }))];
  const topPos = packBoxes(boxes, opts.direction, Math.max(opts.nodeSep, 20));

  // ⑤ 絶対座標へ展開（コンテナの入れ子は明示スタックで降りる）
  const out = new Map();
  const stack = [];
  for (const b of boxes) {
    const p = topPos.get(b.id);
    if (byId.has(b.id)) out.set(b.id, { x: p.x, y: p.y });
    else stack.push({ c: cById.get(b.id), x: p.x, y: p.y });
  }
  for (let guard = 0; stack.length && guard < 100000; guard++) {
    const { c, x, y } = stack.pop();
    for (const [itemId, lp] of c.local) {
      const ax = x + lp.x, ay = y + lp.y;
      if (byId.has(itemId)) out.set(itemId, { x: ax, y: ay });
      else { const sub = cById.get(itemId); if (sub) stack.push({ c: sub, x: ax, y: ay }); }
    }
  }
  return out;
}

// ─── grid: sqrt(n)列で id 順に詰める ───
function layoutGrid(nodes, opts) {
  const { nodeSep } = opts;
  const pos = new Map();
  placeIsolatedGrid(nodes.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), pos, 0, nodeSep);
  return pos;
}

// ─── radial: 深さ同心円（tree と同じ森構造・非再帰） ───
function layoutRadial(nodes, edges, opts) {
  const { nodeSep, hierarchyRel } = opts;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const { childrenOf, roots } = buildForest(nodes, edges, hierarchyRel);
  const pos = new Map();
  const ringGap = Math.max(60, nodeSep + 40);
  // 階層情報が無い（＝孤立ノードの森）場合、ルート全員を depth 0 の一点に置くと
  // 大量重なりが起きて de-overlap が O(n^2) を何十パスも要する。ルートを depth 1 の
  // リング（半径>0）へ逃がし、中心は空けておく。
  const isForest = roots.length > 1;

  const { depthOf: rawDepthOf, bfsOrder } = bfsWithDepth(childrenOf, roots);
  const depthOf = new Map();
  for (const [id, d] of rawDepthOf) depthOf.set(id, d + (isForest ? 1 : 0));
  const maxDepth = Math.max(0, ...[...depthOf.values()]);

  // 葉数を bottom-up（bfsOrder 逆順）に集計 — countLeaves の非再帰版
  const leavesOf = new Map();
  for (let i = bfsOrder.length - 1; i >= 0; i--) {
    const id = bfsOrder[i];
    const kids = childrenOf.get(id) || [];
    leavesOf.set(id, kids.length ? kids.reduce((s, k) => s + leavesOf.get(k), 0) : 1);
  }
  const totalLeavesAll = roots.reduce((s, r) => s + leavesOf.get(r), 0) || 1;

  // 角度スロット（葉数に比例）を top-down（bfsOrder 順方向）に配る — assignAngle の非再帰版
  const angleRangeOf = new Map(); // id → [start, end]
  const angleOf = new Map();
  let angleCursor = 0;
  for (const r of roots) {
    const span = (leavesOf.get(r) / totalLeavesAll) * Math.PI * 2;
    angleRangeOf.set(r, [angleCursor, angleCursor + span]);
    angleCursor += span;
  }
  for (const id of bfsOrder) {
    const [startAngle, endAngle] = angleRangeOf.get(id);
    angleOf.set(id, (startAngle + endAngle) / 2);
    const kids = childrenOf.get(id) || [];
    if (!kids.length) continue;
    const total = kids.reduce((s, k) => s + leavesOf.get(k), 0) || 1;
    let cur = startAngle;
    const span = endAngle - startAngle;
    for (const k of kids) {
      const w = (leavesOf.get(k) / total) * span;
      angleRangeOf.set(k, [cur, cur + w]);
      cur += w;
    }
  }

  // 各リング（同深度）の半径: そのリングに乗るノードの接線方向サイズ合計が
  // 円周に収まるだけの半径を確保する（密集ルートが中心で潰れないように）。
  const byDepth = new Map();
  for (const n of nodes) {
    const d = depthOf.get(n.id) || 0;
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d).push(n.id);
  }
  const radiusOfDepth = new Map([[0, 0]]);
  let prevRadius = 0;
  for (let d = 1; d <= maxDepth; d++) {
    const idsAtD = byDepth.get(d) || [];
    let tangentialTotal = 0;
    for (const id of idsAtD) tangentialTotal += byId.get(id).w + nodeSep;
    const minRadiusForCircumference = tangentialTotal / (2 * Math.PI);
    const r = Math.max(prevRadius + ringGap, minRadiusForCircumference);
    radiusOfDepth.set(d, r);
    prevRadius = r;
  }

  const cx = prevRadius + 200, cy = prevRadius + 200; // 十分な中心オフセット（負座標回避）
  for (const n of nodes) {
    const depth = depthOf.get(n.id) || 0;
    const angle = angleOf.get(n.id) || 0;
    const radius = radiusOfDepth.get(depth) || 0;
    const x = cx + radius * Math.cos(angle) - n.w / 2;
    const y = cy + radius * Math.sin(angle) - n.h / 2;
    pos.set(n.id, { x, y });
  }
  // 上のリング半径調整で大半の重なりは解消済みだが、境界ケースの保険として de-overlap を適用する
  deoverlap(nodes, pos, nodeSep);
  return pos;
}

// ─── 連結成分ごとのレイアウト + パッキング（G10・GRAPH_CONTRACT §3 の「重なりなし」を保ったまま縦横比を整える） ───
// 背景: 87 ノードの Imports（layered/LR）は 1 枚のランク帯へ伸び、bbox 1210×2984 ＝ Fit の k が 0.275
// （13px のラベルが 3.6px）で読めなかった。実際には 11 個の弱連結成分に分かれているので、
// 成分ごとに配置してから 4:3 に近い比率になるよう棚詰め（shelf packing）する。
// 成分は「辺 ∪ parent 関係」の無向連結成分（tree/radial は parent だけで木を作るため辺だけでは分かれない）。
function componentsOf(nodes, edges) {
  const parent = new Map(nodes.map(n => [n.id, n.id]));
  const find = x => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(x) !== r) { const nx = parent.get(x); parent.set(x, r); x = nx; }
    return r;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra === rb) return;
    // 小さい id 側を根にする＝入力順に依存しない決定的な代表元
    if (ra < rb) parent.set(rb, ra); else parent.set(ra, rb);
  };
  const ids = new Set(nodes.map(n => n.id));
  for (const e of edges) if (ids.has(e.from) && ids.has(e.to)) union(e.from, e.to);
  for (const n of nodes) if (n.parent != null && ids.has(n.parent) && n.parent !== n.id) union(n.id, n.parent);
  const groups = new Map();
  for (const n of nodes) {
    const r = find(n.id);
    let a = groups.get(r); if (!a) { a = []; groups.set(r, a); }
    a.push(n);
  }
  return [...groups.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, ns]) => ns);
}

// 棚詰め（shelf）: 与えた最大幅で左→右へ並べ、溢れたら次の段へ。成分数が多いときの軽量版。
function shelfPack(boxes, gap, maxW) {
  const out = new Map();
  let x = 0, y = 0, rowH = 0, W = 0, H = 0;
  for (const b of boxes) {
    if (x > 0 && x + b.w > maxW) { x = 0; y += rowH + gap; rowH = 0; }
    out.set(b.key, { x, y });
    x += b.w + gap;
    rowH = Math.max(rowH, b.h);
    W = Math.max(W, x - gap);
    H = Math.max(H, y + rowH);
  }
  return { pos: out, w: W, h: H };
}

// bottom-left（skyline 風）詰め: 既に置いた箱の右端を x 候補にして、最も低く置ける場所へ入れる。
// 棚詰めより窪みを埋められる（実測で密度が 1.3 倍）。O(箱数^2)〜なので箱数が多いときは shelfPack を使う。
const BL_PACK_MAX_BOXES = 60;
function blPack(boxes, gap, maxW) {
  if (boxes.length > BL_PACK_MAX_BOXES) return shelfPack(boxes, gap, maxW);
  const placed = [];
  const out = new Map();
  let W = 0, H = 0;
  for (const b of boxes) {
    const xs = new Set([0]);
    for (const p of placed) xs.add(p.x + p.w + gap);
    let best = null;
    for (const x of [...xs].sort((p, q) => p - q)) {
      if (x > 0 && x + b.w > maxW) continue;
      let y = 0;
      for (let guard = 0; guard < 10000; guard++) {
        let hit = null;
        for (const p of placed) {
          if (x < p.x + p.w + gap && p.x < x + b.w + gap && y < p.y + p.h + gap && p.y < y + b.h + gap) { hit = p; break; }
        }
        if (!hit) break;
        y = hit.y + hit.h + gap;
      }
      const score = (y + b.h) * 1e6 + x;
      if (!best || score < best.score) best = { score, x, y };
    }
    if (!best) best = { x: 0, y: H ? H + gap : 0 };
    placed.push({ x: best.x, y: best.y, w: b.w, h: b.h });
    out.set(b.key, { x: best.x, y: best.y });
    W = Math.max(W, best.x + b.w);
    H = Math.max(H, best.y + b.h);
  }
  return { pos: out, w: W, h: H };
}

// 成分ごとに run() でレイアウトし、各成分の bbox を詰めて絶対座標へ戻す。
// 成分が 1 つしかないときは run() の結果をそのまま返す＝従来の配置と完全に一致する。
//
// layered のときは各成分について「折返し無し／cross を 2,3,4,6,8 ノードで折返し／
// ランク軸を 2,3,4,6 ランクで折返し」の組合せを候補として計算し、全体の外形が
// packAspect（既定 1: Fit は幅と高さの小さい方で決まるので正方形が最も拡大率が高い）に
// 近づく組を選ぶ。候補生成はノード数が多いと重いので PACK_SEARCH_MAX_NODES で打ち切る。
const PACK_SEARCH_MAX_NODES = 400;
const SMALL_COMP_RANK = 0.5;
function layoutByComponents(nodes, edges, opts, run, algorithm) {
  const comps = componentsOf(nodes, edges);
  if (comps.length <= 1) return run(nodes, edges);
  // 成分間の隙間: ノード間より少し狭くてよい（成分そのものが塊として読めるため）。
  // ここを nodeSep と同じにすると Imports の Fit が k=0.499 まで落ちる（実測）。
  const gap = Math.max(20, Math.round(opts.nodeSep * 0.6));
  const aspect = (typeof opts.packAspect === 'number' && opts.packAspect > 0) ? opts.packAspect : 1;
  // 折返し候補（layered のみ・呼び出し側が明示していないときだけ探索する）
  const searchWrap = algorithm === 'layered'
    && !opts.maxRankWidth && !opts.maxBandLength && !opts.columns
    && nodes.length <= PACK_SEARCH_MAX_NODES;

  const parts = [];
  for (const cn of comps) {
    const ids = new Set(cn.map(n => n.id));
    const ce = edges.filter(e => ids.has(e.from) && ids.has(e.to));
    const horizontal = opts.direction === 'LR';
    const maxAlong = Math.max(...cn.map(n => (horizontal ? n.w : n.h)));
    const maxCross = Math.max(...cn.map(n => (horizontal ? n.h : n.w)));
    const variants = [{}];
    if (searchWrap && cn.length > 3) {
      // 「1 行あたり最低 2 ノード」「1 帯あたり最低 2 ランク」＝構造が読める範囲でだけ折り返す
      const crossW = k => k * (maxCross + opts.nodeSep) - opts.nodeSep;
      const bandL = j => j * (maxAlong + opts.rankSep) - opts.rankSep;
      for (const k of [2, 3, 4, 5, 6, 8]) variants.push({ maxRankWidth: crossW(k) });
      for (const j of [2, 3, 4, 5, 6, 8]) variants.push({ maxBandLength: bandL(j) });
      for (const k of [2, 3, 4, 5, 6]) for (const j of [2, 3, 4, 5]) {
        variants.push({ maxRankWidth: crossW(k), maxBandLength: bandL(j) });
      }
    }
    const shapes = [];
    const seenShape = new Set();
    // §143 2 箱だけの塊は矢印を短く（段の間を半分に）。線の札が無い図で、塊どうしを詰めて並べられる
    const short = algorithm === 'layered' && cn.length === 2 && ce.length ? { rankSep: Math.max(40, Math.round(opts.rankSep * SMALL_COMP_RANK)) } : null;
    for (const v of variants) {
      const p = short ? layoutLayered(cn, ce, Object.assign({}, opts, v, short)) : layoutLayeredOr(run, cn, ce, opts, v, algorithm);
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const n of cn) {
        const q = p.get(n.id); if (!q) continue;
        x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y);
        x2 = Math.max(x2, q.x + n.w); y2 = Math.max(y2, q.y + n.h);
      }
      if (!isFinite(x1)) { x1 = 0; y1 = 0; x2 = 0; y2 = 0; }
      const w = x2 - x1, h = y2 - y1, key = `${w}x${h}`;
      if (seenShape.has(key)) continue;
      seenShape.add(key);
      shapes.push({ pos: p, x1, y1, w, h });
    }
    parts.push({ key: cn[0].id, nodes: cn, shapes });
  }

  // 成分ごとの形を選び → 詰める、を「1 成分の外形上限 cap」を振って試し、最良を採る
  const minArea = parts.reduce((s, p) => s + Math.min(...p.shapes.map(sh => (sh.w + gap) * (sh.h + gap))), 0);
  const base = Math.sqrt(Math.max(1, minArea) * aspect);
  const caps = [...new Set([0.15, 0.22, 0.3, 0.4, 0.5, 0.65, 0.8, 1, 1.25, 1.6, 2.1, 3, 5].map(f => Math.max(1, Math.round(base * f))))];
  let best = null;
  for (const cap of caps) {
    const chosen = parts.map(p => {
      let pick = null;
      for (const sh of p.shapes) {
        const fits = sh.w <= cap && sh.h <= cap;
        const area = sh.w * sh.h;
        const over = Math.max(sh.w / cap, sh.h / cap);
        if (!pick) { pick = { sh, fits, area, over }; continue; }
        if (fits && !pick.fits) { pick = { sh, fits, area, over }; continue; }
        if (fits === pick.fits) {
          const better = fits ? (area < pick.area - 1e-9) : (over < pick.over - 1e-9);
          if (better) pick = { sh, fits, area, over };
        }
      }
      return { key: p.key, sh: pick.sh, w: pick.sh.w, h: pick.sh.h };
    });
    const sorted = chosen.slice().sort((a, b) => (b.h - a.h) || (b.w - a.w) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const maxBoxW = Math.max(...sorted.map(b => b.w));
    const packArea = sorted.reduce((s, b) => s + (b.w + gap) * (b.h + gap), 0);
    const packBase = Math.sqrt(Math.max(1, packArea) * aspect);
    // 詰め幅は成分の外形上限とは独立に振る（細長い成分を並べる幅と、成分自体の形の上限は別物）。
    // 幾何級数の候補に加えて「大きい箱 i 個がちょうど 1 行に収まる幅」も試す＝行の切れ目の自然な候補。
    const widths = new Set([maxBoxW]);
    for (const f of [0.7, 0.85, 1, 1.15, 1.35, 1.6, 2, 3]) widths.add(Math.max(maxBoxW, Math.round(packBase * f)));
    let run2 = 0;
    for (let i = 0; i < Math.min(6, sorted.length); i++) { run2 += sorted[i].w + (i ? gap : 0); widths.add(run2); }
    for (const pw of [...widths].sort((a, b) => a - b)) {
      const r = blPack(sorted, gap, Math.max(maxBoxW, pw));
      const score = Math.max((r.w || 1) / aspect, r.h || 1);
      if (!best || score < best.score - 1e-9) best = { score, pos: r.pos, chosen };
    }
  }

  const out = new Map();
  for (const c of best.chosen) {
    const o = best.pos.get(c.key) || { x: 0, y: 0 };
    for (const [id, q] of c.sh.pos) out.set(id, { x: q.x - c.sh.x1 + o.x, y: q.y - c.sh.y1 + o.y });
  }
  return out;
}

// ─── §21 層帯（layer band）───────────────────────────────────────────────────────────
// 層（node.layer）を宣言した図で、**同じ層のノードを 1 本の帯へまとめる**。
//
// なぜ要るか（2026-09-19 実測）:
//   layered はグラフ構造だけで配置し node.layer を見ないので、異なる層のノードが空間的に
//   入り混じる。要約図 overview_auto の実測値は
//       DEVELOPMENT  y 154..466 ／ PUBLISH  y 154..466 ／ GOVERNANCE y 0
//   で、2 つの層が**完全に同じ帯**を占めていた。結果、
//     - flat: 層が 1 つも見えない（ただの依存グラフ）
//     - iso : 段の標高より箱の間隔の方が大きいので、隣の段の箱と重なって読めない
//   2026-09-19 に一度「層の帯（platform グループ）」だけを足して撤回したのは、配置を直さずに
//   枠だけ描いたため**帯どうしの外接矩形が重なった**から。原因は枠ではなく配置だった。
//
// 帯の並び順は **z の降順**（上端が最上段）。iso の標高は z が高いほど上へ持ち上げるので、
// 帯の並びを同じ向きに揃えると 2 つの効果が足し算になり、段が最大限に離れる。逆順にすると
// 打ち消し合って再び重なる。
//
// 帯に分けたあとは層どうしが座標上で重ならないので、flat レンダラの段積み
// （computeLayerDy＝重なったときだけ働く救済）は自然に発火しなくなる＝二重にずれない。
const BAND_ASPECT = 4;   // 帯 1 本の目標 W/H（積む向きに対して横長）

// 帯どうしを繋ぐ線を短くする（層状レイアウトの重心スウィープ）。
//
// なぜ要るか: 帯の中身は layoutGraph へ再帰するとき **両端が同じ帯にある辺だけ**を渡している
// （帯の外へ出る辺は構造として扱えないため）。つまり帯の中の並び順は、上下の帯と何が繋がって
// いるかを一切見ずに決まる。結果、繋がっている箱が左右の端どうしに離れて置かれ、線が図を
// 斜めに横断する。実測（2026-09-20・ある実リポジトリの System Overview）: 帯をまたぐ 6 本の横ずれ合計 908px、
// 最悪の線 App → Skills & Agents が直線距離の **x1.82**。
//
// 何をするか: 箱の**行**（積む向きの座標が同じもの）の中だけで、横位置の枠（スロット）を
// 入れ替える。各箱の並び替えキーは、帯をまたぐ相手の横位置の平均（重心）。相手がいない箱は
// 現在位置をキーにするのでその場に留まる。行の中の入れ替えなので、
//   - 箱どうしは重ならない（元からあった横位置を配り直すだけ）
//   - 帯の外接矩形が変わらない＝プレートの幅揃え（§23.1）にも接地枠にも影響しない
// 下降・上昇の 2 方向を交互に回すのは、片方向だけだと最初に置いた帯が動かないため。
// 実測の効果はこのファイルの回帰検査（layout_algos.test.mjs）に残す。
function alignBandsByBarycenter(out, nodes, edges, keys, byLayer, horizontal) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const endId = v => String(v).split(':')[0];
  const nbrs = new Map(nodes.map(n => [n.id, []]));
  for (const e of edges) {
    const a = byId.get(endId(e.from)), b = byId.get(endId(e.to));
    if (!a || !b || (a.layer || 'base') === (b.layer || 'base')) continue;   // 帯の中の辺は関係ない
    nbrs.get(a.id).push(b.id); nbrs.get(b.id).push(a.id);
  }
  if (![...nbrs.values()].some(v => v.length)) return;    // 帯をまたぐ辺が無ければ何もしない

  const cross = id => { const p = out.get(id), n = byId.get(id); return horizontal ? p.y + n.h / 2 : p.x + n.w / 2; };
  const along = id => { const p = out.get(id); return horizontal ? p.x : p.y; };

  const rowsOf = k => {
    const rows = new Map();
    for (const n of byLayer.get(k)) {
      if (!out.has(n.id)) continue;
      const a = Math.round(along(n.id));
      if (!rows.has(a)) rows.set(a, []);
      rows.get(a).push(n.id);
    }
    return [...rows.values()].filter(r => r.length > 1);
  };

  for (let pass = 0; pass < 4; pass++) {
    const order = pass % 2 ? [...keys].reverse() : keys;
    for (const k of order) {
      for (const row of rowsOf(k)) {
        const key = new Map(row.map(id => {
          const ns = nbrs.get(id).filter(o => out.has(o));
          return [id, ns.length ? ns.reduce((s, o) => s + cross(o), 0) / ns.length : cross(id)];
        }));
        const slots = row.map(id => (horizontal ? out.get(id).y : out.get(id).x)).sort((a, b) => a - b);
        const sorted = [...row].sort((a, b) => (key.get(a) - key.get(b)) || (a < b ? -1 : 1));
        sorted.forEach((id, i) => {
          const p = out.get(id);
          out.set(id, horizontal ? { x: p.x, y: slots[i] } : { x: slots[i], y: p.y });
        });
      }
    }
  }
}

function layoutByLayerBands(nodes, edges, opts, run, algorithm) {
  const byLayer = new Map();
  for (const n of nodes) {
    const k = n.layer || 'base';
    if (!byLayer.has(k)) byLayer.set(k, []);
    byLayer.get(k).push(n);
  }
  if (byLayer.size < 2) return null;   // 単層は帯にしない（従来と同一の結果）

  // 宣言された順（呼び出し側が z 降順で渡す）→ 宣言に無い層は id 順（Map の挿入順に依存させない）
  const declared = Array.isArray(opts.layerBands) ? opts.layerBands.filter(k => byLayer.has(k)) : [];
  const rest = [...byLayer.keys()].filter(k => !declared.includes(k)).sort();
  const keys = [...declared, ...rest];

  const horizontal = opts.direction === 'LR';
  // 帯どうしの隙間。ランク間より広く取る — 狭いと「同じ層の次のランク」と見分けがつかない。
  const gap = Math.max(opts.rankSep || 90, 140);

  const build = (aspect) => {
  const blocks = [];
  for (const k of keys) {
    const ln = byLayer.get(k);
    const ids = new Set(ln.map(n => n.id));
    const le = edges.filter(e => ids.has(e.from) && ids.has(e.to));
    // ⚠ 帯の中は **layoutGraph をそのまま再帰**で回す（layoutByComponents ではなく）。
    //    層をまたぐ辺しか持たないノードは**その帯の中では孤立**する（実例: GOVERNANCE の
    //    1 件は 3 本とも層をまたぐ）。layoutByComponents はそれを配置せず、取りこぼしが
    //    最後の救済グリッドへ落ちて**帯の外**に置かれる（実測: 他の帯と重なった）。
    //    layoutGraph は孤立ノードの整列まで面倒を見るので、帯の中が必ず閉じる。
    //   帯の中の流れは**積む向きと直交**させる（TB で積むなら中は LR）。同じ向きにすると
    //   ランクが積む方向へ伸びて帯が縦長になり、3 段で図が極端に細長くなる
    //   （実測: 全体 420×1092。直交させると 1105×568 で、旧・手描き図と同じ「横帯が 3 段」に見える）。
    //   あわせて棚詰めの目標アスペクトも帯向きにする。既定の 1（正方形）のままだと、
    //   連結成分が正方形に詰められて帯が四角くなる（実測: 5 件が 2 列 3 行の 470×272）。
    const p = layoutGraph(ln, le, {
      ...opts, layerBands: null,
      direction: horizontal ? 'TB' : 'LR',
      packAspect: horizontal ? 1 / aspect : aspect,
    });
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const n of ln) {
      const q = p.get(n.id); if (!q) continue;
      x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y);
      x2 = Math.max(x2, q.x + n.w); y2 = Math.max(y2, q.y + n.h);
    }
    if (!isFinite(x1)) { x1 = 0; y1 = 0; x2 = 0; y2 = 0; }
    blocks.push({ key: k, nodes: ln, pos: p, x1, y1, w: x2 - x1, h: y2 - y1 });
  }
  return blocks;
  };
  const blocks = build(BAND_ASPECT);

  // 帯を「進行方向」へ積み、直交方向は中央で揃える（層ごとに幅が違っても軸が通る）
  // §137 縦に積む帯は、空きの形で全体表示が一番大きくなるなら 2〜3 列に折る（上の層から順に、左の列の上から）。
  //   列の高さがそろうように切り、差が 2% 以内なら列の少ない方。layout.aspect:false / pack:false で折らない
  const stackLen = bs => bs.reduce((t, b) => t + (horizontal ? b.w : b.h), 0) + gap * Math.max(0, bs.length - 1);
  const crossOf = bs => Math.max(...bs.map(b => (horizontal ? b.h : b.w)));
  let cols = [blocks];
  if (!horizontal && opts.aspect !== false && opts.pack !== false && blocks.length >= 4) {
    const fit = cs => Math.max((cs.reduce((t, c) => t + crossOf(c), 0) + gap * (cs.length - 1)) / layoutScreen, Math.max(...cs.map(stackLen)));
    let best = fit(cols);
    for (const [k, asp] of [[2, 2], [2, 1], [3, 4 / 3], [3, 0.5]]) {
      if (blocks.length < 2 * k) break;
      const bk = build(asp);   // k 列に折るなら、帯の中も細く並べ直す（帯の目標の縦横比を候補で）
      // 連続した帯を k 列へ: 列の高さの最大が一番小さい切り方（帯は高々数十なので全探索）
      let bestCut = null;
      const walk = (from, left, acc) => {
        if (left === 1) { const cs = [...acc, bk.slice(from)]; const m = Math.max(...cs.map(stackLen)); if (!bestCut || m < bestCut.m) bestCut = { m, cs }; return; }
        for (let i = from + 1; i <= bk.length - (left - 1); i++) walk(i, left - 1, [...acc, bk.slice(from, i)]);
      };
      walk(0, k, []);
      const f = fit(bestCut.cs);
      if (f < best * (1 - 0.02)) { best = f; cols = bestCut.cs; }
    }
  }
  const out = new Map();
  let crossBase = 0;
  for (const col of cols) {
    const crossMax = crossOf(col);
    let along = 0;
    for (const b of col) {
      const cross = crossBase + Math.round((crossMax - (horizontal ? b.h : b.w)) / 2);
      for (const n of b.nodes) {
        const q = b.pos.get(n.id); if (!q) continue;
        const dx = q.x - b.x1, dy = q.y - b.y1;
        out.set(n.id, horizontal ? { x: along + dx, y: cross + dy } : { x: cross + dx, y: along + dy });
      }
      along += (horizontal ? b.w : b.h) + gap;
    }
    crossBase += crossMax + gap;
  }
  if (cols.length === 1) alignBandsByBarycenter(out, nodes, edges, keys, byLayer, horizontal);
  return out;
}

// layered のときだけ折返しオプションを差し込んで呼び直す（他アルゴリズムは run() のまま）
function layoutLayeredOr(run, cn, ce, opts, variant, algorithm) {
  if (algorithm !== 'layered' || (!variant.maxRankWidth && !variant.maxBandLength)) return run(cn, ce);
  return layoutLayered(cn, ce, Object.assign({}, opts, variant));
}

// 完全に孤立したノード（辺も親子関係も無い）を判定する。
// tree/radial は parent（無ければ hierarchyRel 辺）で親子を見るので、
// 「辺も無く・親も無く・誰の親でもない」ノードだけを孤立とみなし、
// 本編の階層/レイアウトから外して最後にグリッドで並べる（GRAPH_CONTRACT §3: 孤立ノードは末尾に整列）。
function findIsolated(cleanNodes, cleanEdges, options) {
  const touched = new Set();
  for (const e of cleanEdges) { touched.add(e.from); touched.add(e.to); }
  const { parentOf, childrenOf } = buildForest(cleanNodes, cleanEdges, options.hierarchyRel);
  for (const id of parentOf.keys()) touched.add(id);
  for (const id of parentOf.values()) touched.add(id);
  for (const [id, kids] of childrenOf) if (kids.length) touched.add(id);
  return new Set(cleanNodes.filter(n => !touched.has(n.id)).map(n => n.id));
}

// ─── エントリポイント ───
// §76 枠を塊として並べる layered（layout.groupBlocks: true）。
// ① 枠ごとに中身だけを同じ向きで並べる ② 枠を「中身の外接＋余白＋見出し 14px」の箱に置き換え、
// 枠に入らない箱と一緒に、枠をまたぐ線（中身→枠に読み替え・重複と枠内の線は除く）で並べる
// ③ 中身を枠の位置へずらす。§67 #3 の frames は段の中で寄せるだけなので、段をまたぐ枠どうしが
// 重なることがある（実測: 関数構成 19 ファイル・6 枠で 4 組が重なった）。ここでは構造的に重ならない。
// 箱は最初に出てきた枠にだけ属す（2 つの枠にまたがる箱は 2 つ目以降を無視）。
const GROUP_LABEL_H = 34;   // §111 枠の名前を箱の字と同じ 22px にしたぶん
// §155 枠の入れ子: ある枠の箱がすべて別の枠に入っていれば（数は少ない）、その枠の中の枠。親は、包む枠のうちいちばん小さいもの。
// 新しい項目は書かせず、members の包含から読む。返り値: Map(子の枠 id → 親の枠 id)
export function frameParents(frames, has = () => true) {
  const fr = (frames || []).map(f => ({ id: f.id, set: new Set((f.members || []).filter(has)) })).filter(x => x.set.size);
  const parent = new Map();
  for (const a of fr) {
    let best = null;
    for (const b of fr) {
      if (b === a || b.set.size <= a.set.size || (best && b.set.size >= best.set.size)) continue;
      let all = true; for (const id of a.set) if (!b.set.has(id)) { all = false; break; }
      if (all) best = b;
    }
    if (best) parent.set(a.id, best.id);
  }
  return parent;
}
// 並べ終えた箱の位置から、枠（とその中の枠）が占める外形を求める。枠 = 箱と中の枠を包み、余白（上は見出しの分も）を足した四角
function nestedFrameBox(frames, pos, byId) {
  const parent = frameParents(frames, id => byId.has(id));
  const kids = new Map();
  for (const [c, p] of parent) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(c); }
  const fById = new Map(frames.map(f => [f.id, f]));
  const rect = (f) => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const id of f.members || []) {
      const n = byId.get(id), q = pos.get(id); if (!n || !q) continue;
      x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y); x2 = Math.max(x2, q.x + (q.w || n.w)); y2 = Math.max(y2, q.y + (q.h || n.h));
    }
    for (const c of kids.get(f.id) || []) { const r = rect(fById.get(c)); x1 = Math.min(x1, r.x1); y1 = Math.min(y1, r.y1); x2 = Math.max(x2, r.x2); y2 = Math.max(y2, r.y2); }
    const pad = typeof f.pad === 'number' && f.pad >= 0 ? f.pad : 24;
    return { x1: x1 - pad, y1: y1 - pad - GROUP_LABEL_H, x2: x2 + pad, y2: y2 + pad };
  };
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const f of frames) {
    if (parent.has(f.id) || !(f.members || []).some(id => pos.has(id))) continue;
    const r = rect(f); x1 = Math.min(x1, r.x1); y1 = Math.min(y1, r.y1); x2 = Math.max(x2, r.x2); y2 = Math.max(y2, r.y2);
  }
  return { x1, y1, x2, y2 };
}
function layoutGroupBlocks(nodes, edges, rawOpts, options) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const owner = new Map();
  const frames = [];
  // §155 中に枠を持つ枠は、先に中身（中の枠ごと）を並べて 1 つの塊にする。中の枠はこの段では枠として扱わない
  const parentOf = frameParents(options.frames, id => byId.has(id));
  const nested = new Map();
  for (const f of options.frames) {
    if (parentOf.has(f.id)) continue;
    const members = (f.members || []).filter(id => byId.has(id) && !owner.has(id));
    if (!members.length) continue;
    const fid = `~gb~${f.id}`;
    members.forEach(id => owner.set(id, fid));
    frames.push({ fid, members, pad: typeof f.pad === 'number' && f.pad >= 0 ? f.pad : 24, minW: Number(f.minW) || 0,
      band: BANDS.includes(f.band) ? f.band : null });
    const under = options.frames.filter(c => { for (let p = parentOf.get(c.id), g = 0; p != null && g < 100; p = parentOf.get(p), g++) if (p === f.id) return true; return false; });
    if (under.length) nested.set(fid, under);
  }
  const sub = Object.assign({}, rawOpts, { groupBlocks: false, frames: [], columns: undefined });
  const inner0 = new Map();
  for (const f of frames) {
    const ids = new Set(f.members);
    const fe = edges.filter(e => ids.has(e.from) && ids.has(e.to));
    const ns = f.members.map(id => byId.get(id));
    if (nested.has(f.fid)) {
      const under = nested.get(f.fid);
      const p = layoutGroupBlocks(ns, fe, rawOpts, Object.assign({}, options, { frames: under }));
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const n of ns) { const q = p.get(n.id) || { x: 0, y: 0 }; x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y); x2 = Math.max(x2, q.x + (q.w || n.w)); y2 = Math.max(y2, q.y + (q.h || n.h)); }
      const b = nestedFrameBox(under, p, byId);
      inner0.set(f.fid, { p, alt: [], loose: false, ext: { l: Math.max(0, x1 - b.x1), t: Math.max(0, y1 - b.y1), r: Math.max(0, b.x2 - x2), b: Math.max(0, b.y2 - y2) } });
      continue;
    }
    const p = layoutGraph(ns, fe, sub);
    // §136 線のある枠も形の候補を持つ: いまの形（空きの形へ折った形）と、折らない素の形。図全体の点で選ぶ
    //   （線の無い箱は既定では本体の下に √ 列で積むので、横に並べる形も候補に入れる）
    const alt = fe.length && rawOpts.pack !== false
      ? [{ aspect: false }, { packAspect: 4 }, { isolatedSide: 'right' }, { isolatedSide: 'right', aspect: false }].map(o => layoutGraph(ns, fe, Object.assign({}, sub, o))) : [];
    inner0.set(f.fid, { p, alt, loose: !fe.length && f.members.length > 1 });
  }
  const top0 = nodes.filter(n => !owner.has(n.id));
  const seen = new Set();
  const topEdges = [];
  for (const e of edges) {
    const a = owner.get(e.from) || e.from, b = owner.get(e.to) || e.to;
    const k = `${a}\u0000${b}`;
    if (a === b || seen.has(k)) continue;
    seen.add(k); topEdges.push({ from: a, to: b, rel: e.rel });
  }
  const banded = frames.some(f => f.band && f.band !== 'center');
  // 枠 1 つ分の中身（cols を渡すと、線の無い枠をその列数の格子に並べ直す。読む順は今の配置の上→下・左→右）
  const innerOf = (f, cols) => {
    const { p: p0, alt } = inner0.get(f.fid);
    if (!cols) return p0;
    if (!inner0.get(f.fid).loose) return alt[cols - 2] || p0;   // §136 線のある枠: cols 1 = いまの形、2.. = 候補
    const ids = f.members.slice().sort((a, b) => { const A = p0.get(a) || { x: 0, y: 0 }, B = p0.get(b) || { x: 0, y: 0 }; return A.y - B.y || A.x - B.x; });
    const sep = sub.nodeSep != null ? sub.nodeSep : 40;
    const colW = [], rowH = [];
    ids.forEach((id, i) => { const n = byId.get(id), c = i % cols, r = Math.floor(i / cols); colW[c] = Math.max(colW[c] || 0, n.w); rowH[r] = Math.max(rowH[r] || 0, n.h); });
    const p = new Map();
    ids.forEach((id, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      let x = 0; for (let j = 0; j < c; j++) x += colW[j] + sep;
      let y = 0; for (let j = 0; j < r; j++) y += rowH[j] + sep;
      p.set(id, { x, y });
    });
    return p;
  };
  let topSide;   // §136 枠の外の線の無い箱（凡例・下の図への札）の置き場。最後に図全体の点で選ぶ
  const assemble = (colsOf) => {
    const blocks = [];
    const inner = new Map();
    for (const f of frames) {
      const p = innerOf(f, colsOf.get(f.fid));
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const id of f.members) {
        const q = p.get(id) || { x: 0, y: 0 }; const n = byId.get(id);
        x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y); x2 = Math.max(x2, q.x + n.w); y2 = Math.max(y2, q.y + n.h);
      }
      const ext = inner0.get(f.fid).ext;   // §155 中の枠が箱の外へはみ出す分
      if (ext) { x1 -= ext.l; y1 -= ext.t; x2 += ext.r; y2 += ext.b; }
      inner.set(f.fid, { f, p, x1, y1 });
      blocks.push({ id: f.fid, w: Math.round(Math.max(x2 - x1 + 2 * f.pad, f.minW)), h: Math.round(y2 - y1 + 2 * f.pad + GROUP_LABEL_H) });
    }
    const top = top0.concat(blocks);
    const pos = banded
      ? placeBands(top, topEdges, sub, new Map(frames.map(f => [f.fid, f.band])))
      : layoutGraph(top, topEdges, Object.assign({}, sub, { blocks: true }, topSide ? { isolatedSide: topSide } : {}));   // §88 枠どうしの並び（TB は列に切らない）
    const out = new Map();
    for (const n of top0) if (pos.has(n.id)) out.set(n.id, pos.get(n.id));
    for (const [fid, { f, p, x1, y1 }] of inner) {
      const b = pos.get(fid) || { x: 0, y: 0 };
      for (const id of f.members) {
        const q = p.get(id) || { x: x1, y: y1 };
        out.set(id, { x: Math.round(b.x + f.pad + q.x - x1), y: Math.round(b.y + f.pad + GROUP_LABEL_H + q.y - y1) });
      }
    }
    let X1 = Infinity, Y1 = Infinity, X2 = -Infinity, Y2 = -Infinity;
    for (const [id, q] of out) { const n = byId.get(id); if (!n) continue; X1 = Math.min(X1, q.x); Y1 = Math.min(Y1, q.y); X2 = Math.max(X2, q.x + (q.w || n.w)); Y2 = Math.max(Y2, q.y + (q.h || n.h)); }
    return { out, W: X2 - X1, H: Y2 - Y1 };
  };
  const loose = frames.filter(f => inner0.get(f.fid).loose);
  const shaped = frames.filter(f => !inner0.get(f.fid).loose && inner0.get(f.fid).alt.length);
  if (rawOpts.pack === false || !loose.length && !shaped.length) return assemble(new Map()).out;
  // §130 線の無い枠の列数を図全体で選ぶ。点数は前から比べる（差が PACK_TOL 以内なら同点で次へ）:
  //   ① 横 3：縦 2 の画面へ全体表示したときの大きさ max(W/1.5, H)（小さいほど字が大きい）
  //   ② 面積 W×H（余白が少ない）
  //   ③ そろい: 同じ帯の枠どうしの列数の違い ＋ 最後の行の欠け（どちらも少ないほどよい）
  //   ④ 安定: いまの既定（√ の列数）から離れない（箱を 1 個足しても配置が飛ばない）
  const dflt = new Map();
  for (const f of loose) { const p = inner0.get(f.fid).p; dflt.set(f.fid, new Set(f.members.map(id => (p.get(id) || { x: 0 }).x)).size); }
  const tidy = cols => {
    let t = 0;
    const byBand = new Map();
    for (const f of loose) {
      const k = cols.get(f.fid), n = f.members.length, rem = n % k;
      if (rem) t += (k - rem) / k;
      const band = f.band || 'center';
      if (!byBand.has(band)) byBand.set(band, new Set());
      byBand.get(band).add(k);
    }
    for (const ks of byBand.values()) t += ks.size - 1;
    return t;
  };
  const drift = cols => loose.reduce((s, f) => s + Math.abs(cols.get(f.fid) - dflt.get(f.fid)), 0) +
    shaped.reduce((s, f) => s + (cols.get(f.fid) || 1) - 1, 0);
  const score = (r, cols) => [Math.max(r.W / layoutScreen, r.H), r.W * r.H, tidy(cols), drift(cols)];
  const better = (a, b) => {
    for (let i = 0; i < 2; i++) { if (a[i] < b[i] * (1 - PACK_TOL)) return true; if (a[i] > b[i] * (1 + PACK_TOL)) return false; }
    return a[2] < b[2] - 1e-9 || (Math.abs(a[2] - b[2]) <= 1e-9 && a[3] < b[3]);
  };
  const cur = new Map(dflt);
  let best = assemble(cur), bs = score(best, cur);
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const f of [...loose, ...shaped]) {
      const kmax = inner0.get(f.fid).loose ? Math.min(f.members.length, PACK_MAX_COLS) : 1 + inner0.get(f.fid).alt.length;
      for (let k = 1; k <= kmax; k++) {
        if (k === (cur.get(f.fid) || 1)) continue;
        const t = new Map(cur); t.set(f.fid, k);
        const r = assemble(t), sc = score(r, t);
        if (better(sc, bs)) { best = r; bs = sc; cur.set(f.fid, k); moved = true; }
      }
    }
    if (!moved) break;
  }
  topSide = 'right';
  const r = assemble(cur), sc = score(r, cur);
  if (better(sc, bs)) best = r;
  return best.out;
}
const BLOCK_FOLD_GAIN = 1.5;   // §131 枠の積みを列に折るのは、全体表示がこの倍率以上大きくなるときだけ
const PACK_TOL = 0.02, PACK_MAX_COLS = 8;   // §130

// §86 帯の配置（frame.band: top / left / center / right / bottom）。図を作る側が「入力は左・結果は右」のように
// 枠の置き場を決めたいとき、枠を 5 つの帯へ置く。帯を書かない枠と枠に入らない箱は center。
// center の中はふつうの layered（帯の中で線を読む）、left / right は縦に、top / bottom は横に積み、真ん中にそろえる。
const BANDS = ['top', 'left', 'center', 'right', 'bottom'];
function placeBands(top, topEdges, sub, bandOf) {
  const gap = Math.max(40, Math.round((sub.rankSep != null ? sub.rankSep : 90) * 0.6));
  const by = Object.fromEntries(BANDS.map(b => [b, []]));
  for (const n of top) by[bandOf.get(n.id) || 'center'].push(n);
  const stack = (items, vertical) => {
    const p = new Map(); let t = 0, w = 0, h = 0;
    for (const n of items) {
      p.set(n.id, vertical ? { x: 0, y: t } : { x: t, y: 0 });
      t += (vertical ? n.h : n.w) + gap;
      w = vertical ? Math.max(w, n.w) : t - gap; h = vertical ? t - gap : Math.max(h, n.h);
    }
    return { p, w, h, items };
  };
  const box = (items) => {
    if (!items.length) return { p: new Map(), w: 0, h: 0, items };
    const ids = new Set(items.map(n => n.id));
    const p = layoutGraph(items, topEdges.filter(e => ids.has(e.from) && ids.has(e.to)), sub);
    let w = 0, h = 0;
    for (const n of items) { const q = p.get(n.id) || { x: 0, y: 0 }; w = Math.max(w, q.x + n.w); h = Math.max(h, q.y + n.h); }
    return { p, w, h, items };
  };
  const L = stack(by.left, true), C = box(by.center), R = stack(by.right, true);
  const T = stack(by.top, false), B = stack(by.bottom, false);
  const mids = [L, C, R].filter(b => b.items.length);
  const midW = mids.reduce((s, b) => s + b.w, 0) + gap * Math.max(0, mids.length - 1);
  const midH = Math.max(0, ...mids.map(b => b.h));
  const W = Math.max(midW, T.w, B.w);
  const out = new Map();
  const put = (b, ox, oy) => { for (const n of b.items) { const q = b.p.get(n.id) || { x: 0, y: 0 }; out.set(n.id, { x: Math.round(ox + q.x), y: Math.round(oy + q.y) }); } };
  // §111 上下の帯は真ん中の帯（中央の箱）の真上・真下にそろえる（全体の幅の中央だと、左右の帯の幅が違うとき横へずれる）
  const xs = []; { let x0 = (W - midW) / 2; for (const b of mids) { xs.push(x0); x0 += b.w + gap; } }
  const ci = mids.indexOf(C), cx = ci >= 0 ? xs[ci] + C.w / 2 : W / 2;
  let y = 0;
  if (T.items.length) { put(T, cx - T.w / 2, 0); y = T.h + gap; }
  let x = (W - midW) / 2;
  // §89 左右の帯は上端でそろえる（真ん中でそろえて枠だけ伸ばすと、枠の上が空く）。
  // 真ん中が線でつながる 1 つの箱だけ（モデルの箱など）なら、その箱を左右の帯の高さまで伸ばす
  const hub = C.items.length === 1 && !String(C.items[0].id).startsWith('~gb~') && (L.items.length || R.items.length) ? C.items[0] : null;
  for (const b of mids) {
    put(b, x, b === C && !hub ? y + (midH - b.h) / 2 : y);
    x += b.w + gap;
  }
  if (hub && midH > hub.h) out.get(hub.id).h = Math.round(midH);
  if (mids.length) y += midH + gap;
  if (B.items.length) put(B, cx - B.w / 2, y);
  return out;
}

// §86 縦長・横長の図を横:縦 3:4〜2:1 へ折り返す（layered の既定）。全体表示で字が小さくなりすぎないように、
// 長い辺が ASPECT_MIN_SIDE を越え、かつ比が範囲の外のときだけ、ランクの折り返し（maxRankWidth）・帯の折り返し
// （maxBandLength）・列（columns, TB）を試し、横 1.5 の画面へ全体表示したときに最も大きく見える形を採る。
// 範囲の中・小さい図・折り返しを図が指定済み（maxRankWidth / maxBandLength / columns）・ループ枠（§67 frames）のある図・
// layout.aspect:false は従来と同一（groupBlocks の枠は、枠の中と枠どうしのそれぞれで折り返す）。
const ASPECT_MIN_SIDE = 900;
// §132 詰めるときに測る画面の形（横/縦）。既定は横 3：縦 2。図ツールは図を出す空き（左右のペインの間）の形を
// SCREEN_STEPS のどれかに丸めて渡す（同じ形の画面なら PC が違っても同じ図になる）。範囲は目標の 1/2〜4/3 倍
export const SCREEN_STEPS = [0.75, 1, 1.5, 16 / 9];
let layoutScreen = 1.5;
export function snapScreen(r) {
  if (!(r > 0) || !isFinite(r)) return 1.5;
  let best = SCREEN_STEPS[0];
  for (const s of SCREEN_STEPS) if (Math.abs(Math.log(r / s)) < Math.abs(Math.log(r / best))) best = s;
  return best;
}
export function setLayoutScreen(r) { const s = snapScreen(r); if (s === layoutScreen) return false; layoutScreen = s; return true; }
export function getLayoutScreen() { return layoutScreen; }
const aspectMin = () => layoutScreen / 2, aspectMax = () => layoutScreen * 4 / 3;
function bboxOfPos(pos, nodes) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const n of nodes) { const q = pos.get(n.id); if (!q) continue; x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y); x2 = Math.max(x2, q.x + n.w); y2 = Math.max(y2, q.y + n.h); }
  return isFinite(x1) ? { w: x2 - x1, h: y2 - y1 } : { w: 0, h: 0 };
}
export function aspectScore(w, h) {
  const r = w / Math.max(1, h);
  const fit = Math.max(w / layoutScreen, h);
  return r >= aspectMin() && r <= aspectMax() ? fit : fit * 1.25;   // 範囲の中を優先
}
function cutIntoParts(pos, nodes, horizontal, parts, gap, minRows = 1) {
  const A = horizontal ? 'x' : 'y', S = horizontal ? 'w' : 'h';
  // 段: 進む向きの区間が重なる箱を 1 段にまとめる
  const items = nodes.filter(n => pos.has(n.id)).map(n => ({ n, a: pos.get(n.id)[A], b: pos.get(n.id)[A] + n[S] }))
    .sort((p, q) => p.a - q.a);
  const rows = [];
  for (const it of items) {
    const r = rows.at(-1);
    if (r && it.a < r.b) { r.items.push(it); r.b = Math.max(r.b, it.b); } else rows.push({ a: it.a, b: it.b, items: [it] });
  }
  if (rows.length < parts) return null;
  const total = rows.at(-1).b - rows[0].a, target = total / parts;
  const groups = [[]]; let start = rows[0].a;
  for (const r of rows) {
    const g = groups.at(-1);
    if (g.length && groups.length < parts && r.b - start > target * 1.05) { groups.push([r]); start = r.a; } else g.push(r);
  }
  if (groups.length < 2 || groups.some(g => g.length < minRows)) return null;   // §89 LR は 1 行に 3 段以上
  const out = new Map();
  let off = 0;
  for (const g of groups) {
    const a0 = g[0].a;
    let c1 = Infinity, c2 = -Infinity;
    for (const r of g) for (const it of r.items) { const q = pos.get(it.n.id), c = horizontal ? q.y : q.x, cs = horizontal ? it.n.h : it.n.w; c1 = Math.min(c1, c); c2 = Math.max(c2, c + cs); }
    for (const r of g) for (const it of r.items) {
      const q = pos.get(it.n.id);
      out.set(it.n.id, horizontal ? { x: q.x - a0, y: q.y - c1 + off } : { x: q.x - c1 + off, y: q.y - a0 });
    }
    off += c2 - c1 + gap;
  }
  return out;
}

function fitAspect(nodes, edges, opts, pos, options) {
  if (options.algorithm !== 'layered' || opts.aspect === false || options.layerBands || options.columns || options.frames.length
    || options.maxRankWidth || options.maxBandLength || nodes.length < 4 || nodes.length > PACK_SEARCH_MAX_NODES) return pos;
  const b = bboxOfPos(pos, nodes), r = b.w / Math.max(1, b.h);
  if (Math.max(b.w, b.h) < ASPECT_MIN_SIDE || (r >= aspectMin() && r <= aspectMax())) return pos;
  const horizontal = options.direction === 'LR';
  const maxAlong = Math.max(...nodes.map(n => (horizontal ? n.w : n.h)));
  const maxCross = Math.max(...nodes.map(n => (horizontal ? n.h : n.w)));
  const crossW = k => k * (maxCross + options.nodeSep) - options.nodeSep;
  const bandL = j => j * (maxAlong + options.rankSep) - options.rankSep;
  const variants = [];
  // 横長すぎる TB / 縦長すぎる LR はランクが太い＝ランクを折る。縦長すぎる TB / 横長すぎる LR は鎖が長い＝帯を折る
  // TB の長い鎖は §69 の列（列をまたぐ線は ①② の印になる）、LR の長い鎖は帯（行を左から右へ読む）で折る
  for (const k of [2, 3, 4, 5, 6, 8]) variants.push({ maxRankWidth: crossW(k) });
  if (horizontal) {
    // §89 LR の帯は 1 行に 3 つ以上（1 行 2 つの細切れは「左→右」が読めない）
    for (const j of [3, 4, 5, 6, 8, 10]) variants.push({ maxBandLength: bandL(j) });
    for (const k of [2, 3, 4]) for (const j of [3, 4, 6]) variants.push({ maxRankWidth: crossW(k), maxBandLength: bandL(j) });
  } else if (!opts.blocks) {
    // §88 枠どうし（groupBlocks）は列に切らない。①② の印は枠の中の箱に重なり、印が無いと「上が使う側」が崩れる
    for (const c of [2, 3, 4]) variants.push({ columns: c });
    for (const k of [2, 3, 4]) for (const c of [2, 3]) variants.push({ maxRankWidth: crossW(k), columns: c });
  }
  let best = { pos, score: aspectScore(b.w, b.h) };
  const base = best.score;
  // 塊が大きくて上の折り返しが効かないとき（groupBlocks の枠どうしなど）: 今の配置を段（TB は行・LR は列）の
  // 切れ目で 2〜4 つに切り、TB は右へ・LR は下へ並べ直す。段の中の並びはそのまま
  // §88 TB では切らない: 列に切ると 2 列目の上端が 1 列目の下の段と同じ高さになり、「上が使う側」の向きが崩れる。
  // TB の長い鎖は上の §69 の列（列をまたぐ線は ①② の印）だけで折る
  // §131 TB の枠どうし（groupBlocks）も、全体表示が BLOCK_FOLD_GAIN 倍以上になるときだけ列に折る（列をまたぐ線は ①②）
  for (const parts of (horizontal || opts.blocks) ? [2, 3, 4] : []) {
    const p = cutIntoParts(pos, nodes, horizontal, parts, options.rankSep, horizontal && !opts.blocks ? 3 : 1);
    if (!p) continue;
    const bb = bboxOfPos(p, nodes), sc = aspectScore(bb.w, bb.h);
    if (sc < best.score - 1e-9) best = { pos: p, score: sc, columns: horizontal ? undefined : parts };
  }
  for (const v of variants) {
    let p;
    try { p = layoutGraph(nodes, edges, Object.assign({}, opts, v, { aspect: false })); } catch { continue; }
    const bb = bboxOfPos(p, nodes);
    if (!bb.w || !bb.h) continue;
    const sc = aspectScore(bb.w, bb.h);
    if (sc < best.score - 1e-9) best = { pos: p, score: sc, columns: v.columns };
  }
  if (!(best.score < base * 0.95)) return pos;   // 5% 以上大きく見えるときだけ形を変える
  if (opts.blocks && !horizontal && best.columns) {
    // §131 枠の積み（TB）は、全体表示が BLOCK_FOLD_GAIN 倍以上になるときだけ列に折る。①② の印は枠の中の箱に
    // 重なるので付けない（線をそのまま引く）
    const fitOf = q => { const bb = bboxOfPos(q, nodes); return Math.max(bb.w / layoutScreen, bb.h); };
    if (!(fitOf(best.pos) * BLOCK_FOLD_GAIN <= fitOf(pos))) return pos;
    return best.pos;
  }
  if (best.columns) best.pos.__columns = best.columns;   // model.js が列をまたぐ線を ①② の印にする（§69）
  return best.pos;   // 5% 以上大きく見えるときだけ形を変える
}

export function layoutGraph(nodes, edges, opts = {}) {
  const options = {
    algorithm: opts.algorithm || 'none',
    direction: opts.direction || 'TB',
    nodeSep: opts.nodeSep != null ? opts.nodeSep : 40,
    rankSep: opts.rankSep != null ? opts.rankSep : 90,
    seed: opts.seed != null ? opts.seed : 1,
    iterations: opts.iterations != null ? opts.iterations : 300,
    hierarchyRel: opts.hierarchyRel || 'contains',
    // §3 追補（G10）: layered の折返し。maxRankWidth=1 ランクの cross 方向の上限、
    // maxBandLength=ランク軸（進行方向）の帯の上限。どちらも省略＝折返さない（従来と同一）。
    maxRankWidth: opts.maxRankWidth,
    maxBandLength: opts.maxBandLength,
    // 連結成分パッキングの目標アスペクト（W/H）。既定 1＝正方形（Fit の拡大率は
    // min(幅比, 高さ比) なので、キャンバスが正方形に近い編集画面では正方形が最大になる）
    packAspect: opts.packAspect,
    // §136 線の無い箱の置き場: 'right'＝本体の右に上をそろえて。省略＝本体の下（従来と同一）
    isolatedSide: opts.isolatedSide === 'right' ? 'right' : undefined,
    // §139 tree: false で葉を列に並べない
    pack: opts.pack,
    // §146 葉を列に並べる親の、葉の数の下限（既定 TREE_LEAF_MIN）
    leafMin: Number.isInteger(opts.leafMin) && opts.leafMin >= 2 ? opts.leafMin : undefined,
    // §7.4 nested 専用（他のアルゴリズムでは無視される）
    containers: Array.isArray(opts.containers) ? opts.containers : [],
    inner: opts.inner,
    // §67 #3 layered 専用: ループ枠など（{ id, members, pad }）。省略＝従来と同一
    frames: Array.isArray(opts.frames) ? opts.frames : [],
    // §69 layered（TB）専用: 列の折り返し。'auto'＝1〜4 列で 16:9 に近いもの、数＝その列数。省略＝従来と同一
    columns: opts.columns === 'auto' || (Number.isInteger(opts.columns) && opts.columns >= 1) ? opts.columns : undefined,
    // §21 層帯: 層 id を **z の降順**（上端が最上段）で。省略＝帯にしない（従来と同一）。
    layerBands: Array.isArray(opts.layerBands) && opts.layerBands.length >= 2 ? opts.layerBands : null,
    // §76 layered 専用: 枠を 1 つの塊として並べる（枠どうしが重ならない）。省略＝従来と同一
    groupBlocks: opts.groupBlocks === true,
  };
  const { nodes: cleanNodes, edges: cleanEdges } = normalizeInput(nodes, edges);
  if (options.algorithm === 'none' || cleanNodes.length === 0) return new Map();
  if (options.groupBlocks && options.algorithm === 'layered' && options.frames.length && !options.layerBands) {
    return layoutGroupBlocks(cleanNodes, cleanEdges, opts, options);
  }

  // grid は元からグリッド、nested は自前で全ノードを配置する（孤立ノードも container の中身なので
  // 主レイアウトから外してはならない）。他は孤立ノードを主レイアウトの外へ出す。
  // §21 層帯のときも外さない。孤立ノードをここで抜くと、最後の救済グリッドが**帯の外**（全体の
  // 下端）へ置いてしまい、その層の帯が本来の高さより伸びて隣の帯と重なる（実測: 辺を 1 本も
  // 持たない ~scope/advisory が DEVELOPMENT の帯からはみ出し、GOVERNANCE の帯と重なった）。
  // 帯の中で再帰する layoutGraph が、その帯の中の孤立ノードとして面倒を見る。
  const isolatedIds = (options.algorithm === 'grid' || options.algorithm === 'nested' || options.layerBands)
    ? new Set() : findIsolated(cleanNodes, cleanEdges, options);
  const mainNodes = cleanNodes.filter(n => !isolatedIds.has(n.id));
  const mainIds = new Set(mainNodes.map(n => n.id));
  const mainEdges = cleanEdges.filter(e => mainIds.has(e.from) && mainIds.has(e.to));

  // G10: 連結成分ごとに配置して 4:3 へ棚詰めする（成分が 1 つなら従来と同一の結果）。
  // grid は元からグリッド、nested は枠の入れ子が配置を決めるので対象外。
  const PACKED_ALGOS = {
    tree: (n, e) => layoutTree(n, e, options),
    layered: (n, e) => layoutLayered(n, e, options),
    force: (n, e) => layoutForce(n, e, options),
    radial: (n, e) => layoutRadial(n, e, options),
  };
  let pos;
  if (mainNodes.length === 0) {
    pos = new Map();
  } else if (PACKED_ALGOS[options.algorithm]) {
    // §21: layerBands が渡されていれば層ごとの帯にまとめる（単層なら null が返り従来どおり）
    pos = (options.layerBands
      ? layoutByLayerBands(mainNodes, mainEdges, options, PACKED_ALGOS[options.algorithm], options.algorithm)
      : null)
      || layoutByComponents(mainNodes, mainEdges, options, PACKED_ALGOS[options.algorithm], options.algorithm);
  } else {
    switch (options.algorithm) {
      case 'grid': pos = layoutGrid(mainNodes, options); break;
      case 'nested': pos = layoutNested(mainNodes, mainEdges, options); break;
      default: pos = new Map(); break;
    }
  }

  // 位置未確定のノード（アルゴリズムが触れなかったもの・孤立ノード）を末尾グリッドで補完
  const missing = cleanNodes.filter(n => !pos.has(n.id));
  // §69: 列に折り返した図では、孤立した箱（注記など）を下端ではなく**右端の列のさらに右**へ
  // 上揃えで縦に積む。下端へ置くと 1 列目の下に落ち、列の高さが揃った図の中で迷子になる。
  // 右端の列の戻り線の通り道（layout.js backLanes）と枠の余白の分だけ空けてから置く。
  if (missing.length && options.algorithm === 'layered' && options.columns && options.direction !== 'LR' && mainNodes.length) {
    const byId = new Map(cleanNodes.map(n => [n.id, n]));
    let right = -Infinity, top = Infinity;
    for (const n of mainNodes) { const p = pos.get(n.id); if (p) { right = Math.max(right, p.x + n.w); top = Math.min(top, p.y); } }
    for (const f of options.frames || []) {
      const ps = (f.members || []).filter(id => pos.has(id) && byId.has(id));
      if (ps.length) right = Math.max(right, ...ps.map(id => pos.get(id).x + byId.get(id).w + (typeof f.pad === 'number' ? f.pad : 24)));
    }
    let y = top;
    for (const n of missing) {   // §88 宣言（diagram.nodes）の順
      pos.set(n.id, { x: right + options.rankSep + COL_EXTRA_GAP, y });
      y += n.h + options.nodeSep;
    }
  } else if (missing.length && options.isolatedSide === 'right' && mainNodes.length) {
    // §136 線の無い箱を本体の右に、上をそろえて √ 列の格子で置く（枠の形の候補）
    let right = 0;
    for (const n of mainNodes) { const p = pos.get(n.id); if (p) right = Math.max(right, p.x + n.w); }
    const sub = new Map();
    placeIsolatedGrid(missing, sub, 0, options.nodeSep, options.packAspect);
    for (const n of missing) { const q = sub.get(n.id); pos.set(n.id, { x: right + options.nodeSep + q.x, y: q.y }); }
  } else if (missing.length) {
    let maxY = 0;
    for (const n of mainNodes) { const p = pos.get(n.id); if (p) maxY = Math.max(maxY, p.y + n.h); }
    placeIsolatedGrid(
      missing,   // §88 線の無い箱は宣言（diagram.nodes / 枠の members）の順に並べる。id 順だと意味の順が崩れる
      pos, maxY ? maxY + options.nodeSep : 0, options.nodeSep,
      options.packAspect,   // §21: 帯の中では横長に並べる（既定 1 のときは従来と同一）
    );
  }

  shiftToOrigin(pos, cleanNodes);
  // §143 線の無い箱を下に積むと縦に伸びる図（畳んだあとの依存図など）: 線の無い箱も 1 箱の塊として成分と一緒に
  // 詰めた形を試し、全体表示が ISOLATED_PACK_GAIN 倍以上大きくなるときだけ採る（宣言の順は崩れる）
  if (missing.length && mainNodes.length && options.algorithm === 'layered' && !options.layerBands && !options.columns
    && !options.isolatedSide && cleanNodes.length <= PACK_SEARCH_MAX_NODES) {
    const fitOf = q => { const bb = bboxOfPos(q, cleanNodes); return Math.max(bb.w / layoutScreen, bb.h); };
    const all = layoutByComponents(cleanNodes, cleanEdges, Object.assign({}, options, { packAspect: options.packAspect || layoutScreen }), PACKED_ALGOS[options.algorithm], options.algorithm);
    if (all.size === cleanNodes.length && fitOf(all) * ISOLATED_PACK_GAIN <= fitOf(pos)) { shiftToOrigin(all, cleanNodes); pos = all; }
  }
  return fitAspect(cleanNodes, cleanEdges, opts, pos, options);
}
const ISOLATED_PACK_GAIN = 1.1;
layoutGraph.getScreen = getLayoutScreen;   // §141 model.js の自動で畳む が空きの形を知るため
