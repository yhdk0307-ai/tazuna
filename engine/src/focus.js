// focus.js — 連動表示の「いま見ているところ」（GRAPH_CONTRACT.md §124）
//
// 構成図・計算フロー・解説・コードの各枠は、選んだものを 1 つの focus にまとめて互いに配る。
//   focus = { nodeId, entityId, path, line, lineEnd, from }   （無い項目は null）
//   nodeId は図の中の箱の id、entityId は台帳（graph）の id。別の図では entityId で同じものを引く
// 同じ画面の中は直接、別の窓（⧉ で外へ出した枠）へは BroadcastChannel で届ける。
// DOM を使わない純粋な関数だけを置く（node で単体テストできる）。

const posInt = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

// 箱 1 個の行の範囲。props.line〜props.lineEnd（lineEnd が無ければ 1 行）。path が無ければ null
export function lineRangeOf(node) {
  const p = node?.props || {};
  const path = typeof p.path === 'string' ? p.path.trim() : '';
  const line = posInt(p.line);
  if (!path || !line) return null;
  const end = posInt(p.lineEnd);
  return { path, line, lineEnd: end && end >= line ? end : line };
}

// 箱から focus を作る
export function focusOfNode(node, from = null) {
  const r = lineRangeOf(node);
  return { nodeId: node?.id ?? null, entityId: node?.entityId ?? null, path: r?.path ?? null, line: r?.line ?? null, lineEnd: r && r.lineEnd !== r.line ? r.lineEnd : null, from };
}

// focus の指す箱を図の中から引く（箱の id、無ければ台帳の id）
export function nodeForFocus(nodes, f) {
  if (!f) return null;
  const list = nodes || [];
  return (f.nodeId && list.find(n => n.id === f.nodeId)) || (f.entityId && list.find(n => n.entityId === f.entityId)) || null;
}

// コードの行 → その行を含む箱。内側（範囲の狭い）順に並べて返す。
// 含む箱が 1 つも無ければ、同じファイルで行がいちばん近い箱 1 つ（同じ距離なら上の行）。
// nearest:false なら近い箱へは寄せない（別の図の箱から来た focus を、無関係な箱へ当てないため）
export function nodesForLine(nodes, path, line, { nearest = true } = {}) {
  const L = posInt(line);
  if (!path || !L) return [];
  const same = [];
  for (const n of nodes || []) { const r = lineRangeOf(n); if (r && r.path === path) same.push({ n, r }); }
  const inside = same.filter(({ r }) => r.line <= L && L <= r.lineEnd);
  if (inside.length) {
    inside.sort((a, b) => (a.r.lineEnd - a.r.line) - (b.r.lineEnd - b.r.line) || b.r.line - a.r.line);
    return inside.map(x => x.n);
  }
  if (!nearest) return [];
  let best = null, bd = Infinity;
  for (const x of same) {
    const d = Math.abs(x.r.line - L);
    if (d < bd || (d === bd && x.r.line < best.r.line)) { best = x; bd = d; }
  }
  return best ? [best.n] : [];
}

// 窓をまたぐ配り役。BroadcastChannel が無い環境（node・古いブラウザ）では同じ窓の中だけで動く
export function createFocusBus(name, onFocus) {
  const self = Math.random().toString(36).slice(2);
  let ch = null;
  try { if (typeof BroadcastChannel === 'function') ch = new BroadcastChannel('de-focus:' + name); } catch { ch = null; }
  if (ch) ch.onmessage = e => { const f = e.data; if (f && f.src !== self) onFocus(f); };
  return {
    id: self,
    publish(focus) { const f = { ...focus, src: self }; try { ch?.postMessage(f); } catch { /* 閉じた窓 */ } return f; },
    close() { try { ch?.close(); } catch { /* */ } ch = null; },
  };
}
