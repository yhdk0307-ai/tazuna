// overlay_merge.mjs — GRAPH_CONTRACT.md §7.5 上書き層（overlay）のマージ規則。**単一の実装**を
//   ・bin/extract.mjs … 生成 graph の上へ overlay を重ねる
//   ・bin/apply.mjs   … 判定された提案の op を overlay 自身へ書き込む（§11.4）
// の両方が使う。規則が 2 か所にあると「エディタで見えている形」と「apply が書く形」がずれるため。
//
// Node 標準のみ・依存ゼロ・外部 I/O なし（引数のオブジェクトを in-place で更新して返す）。

// ─────────────── ノード（浅マージ＋ tags 和集合） ───────────────

// overlay ノード 1 件を既存ノードへ浅くマージする。
//  - `tags` は配列の和集合（入力順を保つ＝決定的）
//  - `props` は浅マージ（overlay のキーが勝つ）
//  - それ以外のフィールドは overlay が上書き
export function mergeOverlayNode(existing, overlayNode) {
  for (const key of Object.keys(overlayNode)) {
    if (key === 'id') continue;
    if (key === 'tags') {
      const union = new Set([...(existing.tags || []), ...(overlayNode.tags || [])]);
      existing.tags = [...union];
    } else if (key === 'props') {
      // §9.4: overlay が description を持ち込むなら、それは human / ai の層であって source ではない。
      // 生成側（source）の来歴キーを先に落としてから被せる（human の文に "source" バッジが付く事故を防ぐ）。
      const base = Object.assign({}, existing.props || {});
      const op = overlayNode.props || {};
      if ('description' in op && base.descriptionSource === 'source') {
        delete base.descriptionSource; delete base.descriptionBasis; delete base.descriptionStale;
      }
      existing.props = Object.assign(base, op);
    } else {
      existing[key] = overlayNode[key];
    }
  }
  return existing;
}

// 配列へ「同 id があれば浅マージ、無ければ末尾に追加」。返り値は結果のエントリ。
export function mergeNodeInto(list, node) {
  const existing = list.find((n) => n && n.id === node.id);
  if (existing) return mergeOverlayNode(existing, node);
  const fresh = structuredClone(node);
  list.push(fresh);
  return fresh;
}

// ─────────────── エッジ（id で丸ごと置換 or 追加） ───────────────

export function mergeEdgeInto(list, edge) {
  const idx = list.findIndex((e) => e && e.id === edge.id);
  const fresh = structuredClone(edge);
  if (idx !== -1) list[idx] = fresh; else list.push(fresh);
  return fresh;
}

// ─────────────── ビュー（meta.id で丸ごと置換 or 追加） ───────────────

export function viewId(view) { return view && view.meta ? view.meta.id : undefined; }

// 既定は**丸ごと置換**（手で育てたビューが勝つ）。
// ただし相手が生成図（meta.generated）のときだけ**重ねる**（§18.4）。
// 生成図は抽出器が所有していて人が全部を書くことはありえず、置換すると select ごと消えて
// 箱が 0 個になる（実際にそうなった）。折衷 ——「箱と層は自動・意味の線だけ人が足す」——
// を成立させるには、この 1 点だけ意味論を変える必要がある。
function mergeById(base, patch) {
  const out = [...(base || [])];
  for (const x of patch || []) {
    if (!x || x.id === undefined) continue;
    const i = out.findIndex((y) => y && y.id === x.id);
    if (i !== -1) out[i] = Object.assign({}, out[i], x); else out.push(x);
  }
  return out;
}

export function mergeDiagramInto(list, view) {
  const id = viewId(view);
  const idx = id ? list.findIndex((d) => viewId(d) === id) : -1;
  if (idx === -1) { list.push(view); return view; }
  const cur = list[idx];
  if (!cur?.meta?.generated) { list[idx] = view; return view; }
  // 生成図へ重ねる: meta は浅マージ（title/projection/caption は上書きできる）、
  // select / layout は overlay が明示したときだけ差し替え、nodes/edges/groups は id で足す。
  const merged = Object.assign({}, cur, {
    meta: Object.assign({}, cur.meta, view.meta || {}),
    nodes: mergeById(cur.nodes, view.nodes),
    edges: mergeById(cur.edges, view.edges),
    groups: mergeById(cur.groups, view.groups),
  });
  if (view.select) merged.select = view.select;
  if (view.layout) merged.layout = view.layout;
  if (view.layers) merged.layers = view.layers;
  list[idx] = merged;
  return merged;
}

// ─────────────── project（浅マージ） ───────────────

export function mergeProjectInto(base, patch) {
  return Object.assign(base || {}, patch || {});
}

// ─────────────── 生成 graph へ overlay を重ねる（extract.mjs 用） ───────────────
//
//   overlay.nodes[]    — graph.nodes へ id で浅マージ（tags は和集合 / props は浅マージ）。未知 id は新規追加。
//   overlay.edges[]    — graph.edges へ id で置換または追加。
//   overlay.diagrams[] — diagrams[] へ meta.id で置換または追加（手で育てたビューが丸ごと勝つ）。
//                        ただし相手が生成図（meta.generated）なら**重ねる**（§18.4・mergeDiagramInto 参照）。
//   overlay.project    — project{} へ浅マージ。
export function applyOverlay(output, overlay) {
  if (!overlay) return output;

  if (overlay.project && typeof overlay.project === 'object') {
    output.project = mergeProjectInto(Object.assign({}, output.project), overlay.project);
  }

  if (Array.isArray(overlay.nodes)) {
    for (const on of overlay.nodes) {
      if (!on || on.id === undefined || on.id === null) continue;
      mergeNodeInto(output.graph.nodes, on);
    }
  }

  if (Array.isArray(overlay.edges)) {
    for (const oe of overlay.edges) {
      if (!oe || oe.id === undefined || oe.id === null) continue;
      mergeEdgeInto(output.graph.edges, oe);
    }
  }

  if (Array.isArray(overlay.diagrams)) {
    for (const od of overlay.diagrams) mergeDiagramInto(output.diagrams, od);
  }

  return output;
}

// ─────────────── op の 1 行表現（§11.1 の 7 語彙・人が読む用） ───────────────
// apply.mjs の stderr と（同じ文言で）エディタの op 一覧が使う。UI 側は src/editor.js に
// 同じ規則の実装を持つ（src は bin を import できないため。文言を変えるときは両方直す）。
const DESC_KEYS = new Set(['description', 'descriptionSource', 'descriptionBasis', 'descriptionStale']);

export function describeOp(op) {
  if (!op || typeof op !== 'object') return '(不正な op)';
  switch (op.op) {
    case 'set-props': {
      const keys = Object.keys(op.props || {});
      const onlyDesc = keys.length > 0 && keys.every((k) => DESC_KEYS.has(k));
      const what = onlyDesc ? '説明を設定' : `プロパティ設定 (${keys.join(', ') || '空'})`;
      return `${what}: ${op.target}`;
    }
    case 'set-tags': {
      const parts = [];
      if (op.add && op.add.length) parts.push(`タグ追加: ${op.add.join(', ')}`);
      if (op.remove && op.remove.length) parts.push(`タグ削除: ${op.remove.join(', ')}`);
      return `${parts.join(' / ') || 'タグ変更なし'} → ${op.target}`;
    }
    case 'add-node':
      return `ノード追加: ${op.node?.id ?? '(id なし)'}${op.node?.name ? ` — ${op.node.name}` : ''}`;
    case 'add-edge':
      return `エッジ追加: ${op.edge?.from} → ${op.edge?.to} (${op.edge?.rel ?? 'rel なし'})`;
    case 'remove-edge':
      return `エッジ削除: ${op.target}`;
    case 'add-view':
      return `ビュー追加: ${viewId(op.view) ?? '(id なし)'}`;
    case 'set-view':
      return `ビュー更新: ${op.view} (${Object.keys(op.patch || {}).join(', ') || '空'})`;
    default:
      return `未知の op: ${op.op}`;
  }
}
