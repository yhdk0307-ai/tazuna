// project_diff.js — 読み込んだ時点のプロジェクトと今のプロジェクトの差分（GRAPH_CONTRACT.md §64）
//
// 用途: ファイルから開いた（?src=）プロジェクトを図で直したあと、「正本に反映して」と AI に頼むとき、
// 図全体ではなく**変更点だけ**を渡す。純関数・依存ゼロ・DOM 不使用（node からも検査できる）。
//
// 入力はどちらも保存形（projectToJSON を JSON.parse したもの＝派生物を剥がした形）。
// 出力は変更の記録の配列。1 件 = { op, ... }。文字にするのは formatProjectDiff。
//
//   graph のノード  : add / remove / set（key = name・type・sublabel・parent・props.<k>）
//   graph の線      : add / remove / set
//   図（view）      : view-add / view-remove、箱の show / hide（図に出す・外す）、
//                     label（箱の文言の上書き）・move・resize・style、線の show / hide
//   提案            : graph ノードの props.proposal が true で、読み込んだ時点で図に出ていたものを、
//                     残した＝adopt・消した＝reject（消した＝graph から消した、または出ていた図のすべてから外した）
//                     図に出ていなかった提案は人が見ていないので判定しない

const PORT_SEP = ':';
const endId = (ref) => String(ref ?? '').split(PORT_SEP)[0];
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const byId = (arr) => new Map((Array.isArray(arr) ? arr : []).filter(x => x && x.id != null).map(x => [String(x.id), x]));

// 箱の性質を 1 語で（props.kind があればそれ、無ければ type）
function kindOf(n) { return (isObj(n?.props) && n.props.kind) || n?.type || 'block'; }

// graph の親: parent フィールド → contains の線（どちらも無ければ null）
function graphParent(graph, id) {
  const n = (graph?.nodes || []).find(x => x.id === id);
  if (n?.parent) return n.parent;
  const e = (graph?.edges || []).find(x => x.rel === 'contains' && x.to === id);
  return e ? e.from : null;
}

function occurrences(proj) {
  const occ = new Map();
  for (const d of proj?.diagrams || []) {
    for (const n of d.nodes || []) {
      const g = String(n.entityId || n.id);
      if (!occ.has(g)) occ.set(g, []);
      occ.get(g).push(d.meta?.id);
    }
  }
  return occ;
}

function diffProps(before, after) {
  const out = [];
  const a = isObj(before) ? before : {}, b = isObj(after) ? after : {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'proposal' || k === 'proposal_note') continue;   // 提案は adopt / reject で別に出す
    if (!same(a[k], b[k])) out.push({ key: `props.${k}`, before: a[k], after: b[k] });
  }
  return out;
}

export function diffProjects(base, cur) {
  const changes = [];
  const bg = base?.graph || { nodes: [], edges: [] }, cg = cur?.graph || { nodes: [], edges: [] };
  const bN = byId(bg.nodes), cN = byId(cg.nodes);
  const bE = byId(bg.edges), cE = byId(cg.edges);
  const bOcc = occurrences(base), cOcc = occurrences(cur);

  // ── 提案の判定（先に決める。却下した箱の hide / remove は重ねて出さない）──
  const decided = new Set();
  for (const [id, n] of bN) {
    if (!(isObj(n.props) && n.props.proposal === true)) continue;
    const now = cN.get(id);
    const shownBefore = (bOcc.get(id) || []).length > 0;
    const shownNow = (cOcc.get(id) || []).length > 0;
    // 図に出ていなかった提案は、人が見て決めたものではない＝判定に数えない（graph から消したときだけ却下）
    if (!shownBefore && now) continue;
    const gone = !now || !shownNow;
    if (gone) { changes.push({ op: 'reject', id, name: n.name ?? '', removed: !now }); decided.add(id); }
    else if (now.props?.proposal === true) changes.push({ op: 'adopt', id, name: now.name ?? n.name ?? '' });
    // 人が proposal を自分で外していれば、下の set で出る（ここでは重ねない）
  }

  // ── graph のノード ──
  for (const [id, n] of cN) {
    if (bN.has(id)) continue;
    const props = isObj(n.props) ? { ...n.props } : undefined;
    changes.push({ op: 'add', target: 'node', id, kind: kindOf(n), name: n.name ?? '', parent: graphParent(cg, id), ...(props && Object.keys(props).length ? { props } : {}) });
  }
  for (const [id, n] of bN) {
    if (cN.has(id) || decided.has(id)) continue;
    changes.push({ op: 'remove', target: 'node', id, kind: kindOf(n), name: n.name ?? '' });
  }
  for (const [id, b] of bN) {
    const c = cN.get(id);
    if (!c) continue;
    for (const key of ['name', 'type', 'sublabel', 'parent']) {
      if (!same(b[key], c[key])) changes.push({ op: 'set', target: 'node', id, key, before: b[key], after: c[key] });
    }
    for (const p of diffProps(b.props, c.props)) changes.push({ op: 'set', target: 'node', id, ...p });
    const bp = b.props?.proposal === true, cp = c.props?.proposal === true;
    if (bp && !cp) changes.push({ op: 'set', target: 'node', id, key: 'props.proposal', before: true, after: c.props?.proposal });
    if (!bp && cp) changes.push({ op: 'set', target: 'node', id, key: 'props.proposal', before: b.props?.proposal, after: true });
  }

  // ── graph の線 ──
  for (const [id, e] of cE) if (!bE.has(id)) changes.push({ op: 'add', target: 'edge', id, from: e.from, to: e.to, rel: e.rel ?? null, ...(e.label ? { label: e.label } : {}) });
  for (const [id, e] of bE) {
    if (cE.has(id)) continue;
    if (decided.has(e.from) || decided.has(e.to)) continue;   // 却下した提案の線は reject に含める
    changes.push({ op: 'remove', target: 'edge', id, from: e.from, to: e.to, rel: e.rel ?? null });
  }
  for (const [id, b] of bE) {
    const c = cE.get(id);
    if (!c) continue;
    for (const key of ['from', 'to', 'rel', 'label']) if (!same(b[key], c[key])) changes.push({ op: 'set', target: 'edge', id, key, before: b[key], after: c[key] });
  }

  // ── 図（view）──
  const bD = new Map((base?.diagrams || []).map(d => [String(d.meta?.id), d]));
  const cD = new Map((cur?.diagrams || []).map(d => [String(d.meta?.id), d]));
  for (const [vid, d] of cD) if (!bD.has(vid)) changes.push({ op: 'view-add', view: vid, title: d.meta?.title ?? '', nodes: (d.nodes || []).length });
  for (const [vid, d] of bD) if (!cD.has(vid)) changes.push({ op: 'view-remove', view: vid, title: d.meta?.title ?? '' });
  for (const [vid, cd] of cD) {
    const bd = bD.get(vid);
    if (!bd) continue;
    const bn = byId(bd.nodes), cn = byId(cd.nodes);
    const gidOf = (map, nid) => { const n = map.get(String(nid)); return String(n?.entityId || nid); };
    // 図の上で新しく足した箱の親 = その箱へ入ってくる線の元（1 本だけのとき）
    const incoming = new Map();
    for (const e of cd.edges || []) {
      const to = endId(e.to);
      if (!incoming.has(to)) incoming.set(to, []);
      incoming.get(to).push(e);
    }
    const parentEdge = new Set();
    for (const [nid, n] of cn) {
      if (bn.has(nid)) continue;
      const gid = String(n.entityId || nid);
      if (n.entityId && cN.has(gid)) {
        if (!bN.has(gid)) continue;   // graph に足したノードを図にも出した＝add 1 件で足りる
        changes.push({ op: 'show', view: vid, id: gid });
        continue;
      }
      // 図だけの新しい箱（graph に実体が無い）
      const inc = incoming.get(nid) || [];
      let parent = null;
      if (inc.length === 1) { parent = gidOf(cn, endId(inc[0].from)); parentEdge.add(inc[0].id); }
      const rec = { op: 'add', target: 'box', view: vid, id: nid, kind: kindOf(n), name: n.label ?? '', parent };
      if (typeof n.x === 'number') Object.assign(rec, { x: n.x, y: n.y, w: n.w, h: n.h });
      if (isObj(n.props) && Object.keys(n.props).length) rec.props = { ...n.props };
      changes.push(rec);
    }
    const hidden = new Set();
    for (const [nid, n] of bn) {
      if (cn.has(nid)) continue;
      hidden.add(nid);
      const gid = String(n.entityId || nid);
      if (decided.has(gid)) continue;
      if (n.entityId && !cN.has(gid)) continue;   // graph から消した＝remove 1 件で足りる
      changes.push(n.entityId ? { op: 'hide', view: vid, id: gid } : { op: 'remove', target: 'box', view: vid, id: nid, name: n.label ?? '' });
    }
    for (const [nid, c] of cn) {
      const b = bn.get(nid);
      if (!b) continue;
      const gid = String(c.entityId || nid);
      if (!same(b.label, c.label)) {
        // 箱の文言。上書きが無ければ graph の name が見えている
        const nameB = bN.get(gid)?.name, nameC = cN.get(gid)?.name;
        const before = b.label ?? nameB ?? '', after = c.label ?? nameC ?? '';
        if (before !== after) changes.push({ op: 'label', view: vid, id: gid, before, after });
      }
      if ((b.x !== c.x || b.y !== c.y) && typeof c.x === 'number') changes.push({ op: 'move', view: vid, id: gid, before: [b.x, b.y], after: [c.x, c.y] });
      if ((b.w !== c.w || b.h !== c.h) && typeof c.w === 'number') changes.push({ op: 'resize', view: vid, id: gid, before: [b.w, b.h], after: [c.w, c.h] });
      for (const key of ['type', 'sublabel', 'style', 'icon', 'link']) {
        if (!same(b[key], c[key])) changes.push({ op: 'view-set', view: vid, id: gid, key, before: b[key], after: c[key] });
      }
    }
    // 図の線: 両端が残っている線の増減だけ（箱を外したことによる線の消滅は重ねない）
    const be = byId(bd.edges), ce = byId(cd.edges);
    const ends = (map, e) => [gidOf(map, endId(e.from)), gidOf(map, endId(e.to))];
    for (const [eid, e] of ce) {
      if (be.has(eid) || parentEdge.has(eid)) continue;
      if (e.relationId && cE.has(e.relationId) && !bE.has(e.relationId)) continue;   // graph の add で出ている
      const [f, t] = ends(cn, e);
      changes.push({ op: 'show', target: 'edge', view: vid, id: e.relationId || eid, from: f, to: t, ...(e.label ? { label: e.label } : {}) });
    }
    for (const [eid, e] of be) {
      if (ce.has(eid)) continue;
      if (hidden.has(endId(e.from)) || hidden.has(endId(e.to))) continue;
      if (e.relationId && !cE.has(e.relationId)) continue;   // graph の remove で出ている
      const [f, t] = ends(bn, e);
      changes.push({ op: 'hide', target: 'edge', view: vid, id: e.relationId || eid, from: f, to: t });
    }
  }
  return changes;
}

// ── 文字にする（依頼文の 1 行 = 1 件）──
const q = (s) => JSON.stringify(s == null ? '' : String(s));
const v = (x) => (x === undefined ? '（なし）' : JSON.stringify(x));
const at = (c) => (c.view ? `［図 ${c.view}］` : '');

export function formatChange(c) {
  switch (c.op) {
    case 'adopt': return `✓ 採用 ${c.id} ${q(c.name)}（提案を残した → props.proposal を外す）`;
    case 'reject': return `✗ 却下 ${c.id} ${q(c.name)}（提案を${c.removed ? '消した' : '図から外した'} → ノードとその線を消す）`;
    case 'add':
      if (c.target === 'edge') return `+ 線 ${c.id}: ${c.from} → ${c.to}${c.rel ? ` (${c.rel})` : ''}${c.label ? ` ${q(c.label)}` : ''}`;
      return `+ ${c.id} (${c.kind}) ${q(c.name)}${c.parent ? ` parent ${c.parent}` : ''}${c.props ? ` props ${JSON.stringify(c.props)}` : ''}${at(c)}`;
    case 'remove':
      if (c.target === 'edge') return `- 線 ${c.id}: ${c.from} → ${c.to}${c.rel ? ` (${c.rel})` : ''}`;
      return `- ${c.id}${c.kind ? ` (${c.kind})` : ''} ${q(c.name)}${at(c)}`;
    case 'set': return `${c.target === 'edge' ? '線 ' : ''}${c.id}: ${c.key} ${v(c.before)} → ${v(c.after)}`;
    case 'label': return `${c.id}: label ${q(c.before)} → ${q(c.after)}${at(c)}`;
    case 'move': return `${c.id}: 移動 (${c.before.join(',')})→(${c.after.join(',')})${at(c)}`;
    case 'resize': return `${c.id}: 大きさ (${c.before.join('×')})→(${c.after.join('×')})${at(c)}`;
    case 'view-set': return `${c.id}: 図の ${c.key} ${v(c.before)} → ${v(c.after)}${at(c)}`;
    case 'show': return c.target === 'edge' ? `+ 図の線 ${c.from} → ${c.to}${c.label ? ` ${q(c.label)}` : ''}${at(c)}` : `${c.id}: 図に出す${at(c)}`;
    case 'hide': return c.target === 'edge' ? `- 図の線 ${c.from} → ${c.to}${at(c)}` : `${c.id}: 図から外す${at(c)}`;
    case 'view-add': return `+ 図 ${c.view} ${q(c.title)}（箱 ${c.nodes} 個）`;
    case 'view-remove': return `- 図 ${c.view} ${q(c.title)}`;
    default: return JSON.stringify(c);
  }
}

export function formatProjectDiff(changes) { return (changes || []).map(c => `- ${formatChange(c)}`); }
