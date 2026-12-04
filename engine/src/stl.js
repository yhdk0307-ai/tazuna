// stl.js — STL の読み取りと測定（§78・純関数・依存ゼロ・DOM 不使用）
// 図（graph JSON）には変換しない。表示は stl_view.js。node から試験できる（verification/stl.test.mjs）。
//
// 単位: STL には単位が無い。ここでは mm とみなす（表示側で明記する）。

// 大きさの上限（§78.3・2026-10-28 ユーザー決定）。binary 10 MB ≒ 20 万面
export const STL_SIZE_SOFT = 10 * 1024 * 1024;   // ここまでは確認なしで開く
export const STL_SIZE_HARD = 50 * 1024 * 1024;   // ここまでは確認して開く。超えたら止める

export class StlError extends Error {}

// ArrayBuffer → { positions: Float32Array（面×3 頂点×xyz）, triangles, format: 'binary'|'ascii', name }
// binary は「80 byte ヘッダ + 面数(uint32) + 面ごと 50 byte」で大きさがぴったり合うことで見分ける
// （ASCII でないのに "solid" で始まる binary が実在するため、先に大きさで判定する）。
export function parseStl(buf) {
  if (!(buf instanceof ArrayBuffer)) buf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  if (buf.byteLength === 0) throw new StlError('ファイルが空です');
  const dv = new DataView(buf);
  const n = buf.byteLength >= 84 ? dv.getUint32(80, true) : -1;
  if (n >= 0 && 84 + n * 50 === buf.byteLength) {
    if (n === 0) throw new StlError('面が 1 つもありません（binary・面数 0）');
    return stlReadBinary(dv, n);
  }
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(256, buf.byteLength)));
  if (/^\s*solid\b/i.test(head)) return stlReadAscii(new TextDecoder().decode(buf));
  throw new StlError('形式が分かりません（binary の大きさが合わず、ASCII の solid もありません）');
}

function stlReadBinary(dv, n) {
  const pos = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50 + 12;               // 法線 12 byte は読まない（面の向きから作り直す）
    for (let k = 0; k < 9; k++) pos[i * 9 + k] = dv.getFloat32(o + k * 4, true);
  }
  stlCheckFinite(pos);
  const name = new TextDecoder().decode(new Uint8Array(dv.buffer, 0, 80)).replace(/\0[\s\S]*$/, '').trim();
  return { positions: pos, triangles: n, format: 'binary', name };
}

function stlReadAscii(text) {
  const name = (text.match(/^\s*solid[ \t]*([^\r\n]*)/i) || [])[1]?.trim() || '';
  const out = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
  let m;
  while ((m = re.exec(text))) out.push(+m[1], +m[2], +m[3]);
  if (out.length === 0) throw new StlError('面が 1 つもありません（ASCII に vertex 行がありません）');
  if (out.length % 9) throw new StlError(`vertex の数が 3 の倍数ではありません（${out.length / 3} 個）`);
  const pos = Float32Array.from(out);
  stlCheckFinite(pos);
  return { positions: pos, triangles: pos.length / 9, format: 'ascii', name };
}

function stlCheckFinite(pos) {
  for (let i = 0; i < pos.length; i++) {
    if (!Number.isFinite(pos[i])) throw new StlError(`座標に数でない値があります（${Math.floor(i / 9) + 1} 面目）`);
  }
}

// 外寸（bbox）・体積・閉じているか。
// 体積 = 原点と各面で作る四面体の符号付き体積の和（閉じた面なら原点の位置に依らない）。
// 閉じている = 頂点を座標で同一視したとき、どの辺もちょうど 2 面で共有される。
export function measureStl(pos) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let v6 = 0, area = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
    const bx = pos[i + 3], by = pos[i + 4], bz = pos[i + 5];
    const cx = pos[i + 6], cy = pos[i + 7], cz = pos[i + 8];
    for (let k = 0; k < 9; k++) {
      const v = pos[i + k], a = k % 3;
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
    v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    area += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
  }
  const edges = stlEdgeStats(pos);
  return {
    min, max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
    volume: Math.abs(v6) / 6,
    inverted: v6 < 0,                 // 面の向きが内向き（体積は絶対値で出す）
    area,
    triangles: pos.length / 9,
    closed: edges.open === 0 && edges.over === 0,
    openEdges: edges.open,            // 1 面だけの辺（穴の縁）
    overEdges: edges.over,            // 3 面以上が共有する辺（多様体でない）
  };
}

function stlEdgeStats(pos) {
  const ids = new Map();
  const vid = i => {
    const key = pos[i] + ',' + pos[i + 1] + ',' + pos[i + 2];
    let id = ids.get(key);
    if (id === undefined) { id = ids.size; ids.set(key, id); }
    return id;
  };
  const count = new Map();
  const add = (a, b) => {
    if (a === b) return;                       // 潰れた面の辺は数えない
    const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
    count.set(key, (count.get(key) || 0) + 1);
  };
  for (let i = 0; i < pos.length; i += 9) {
    const a = vid(i), b = vid(i + 3), c = vid(i + 6);
    add(a, b); add(b, c); add(c, a);
  }
  let open = 0, over = 0;
  for (const c of count.values()) { if (c === 1) open++; else if (c > 2) over++; }
  return { open, over };
}

// 穴の縁（1 面だけが使う辺）を線分の座標で返す（§78.3）。6 個で 1 本: x1,y1,z1,x2,y2,z2。
// 頂点の同一視は measureStl の閉じ判定と同じ（座標が一字一句同じなら同じ頂点）。
export function boundaryEdges(pos) {
  const key = i => pos[i] + ',' + pos[i + 1] + ',' + pos[i + 2];
  const edges = new Map();   // "a|b"（小さい方が先）→ { n, i, j }
  const add = (i, j) => {
    const a = key(i), b = key(j);
    if (a === b) return;
    const k = a < b ? a + '|' + b : b + '|' + a;
    const e = edges.get(k);
    if (e) e.n++; else edges.set(k, { n: 1, i, j });
  };
  for (let t = 0; t < pos.length; t += 9) { add(t, t + 3); add(t + 3, t + 6); add(t + 6, t); }
  const out = [];
  for (const e of edges.values()) {
    if (e.n !== 1) continue;
    out.push(pos[e.i], pos[e.i + 1], pos[e.i + 2], pos[e.j], pos[e.j + 1], pos[e.j + 2]);
  }
  return Float32Array.from(out);
}

// ─── 配置（§78.5）: x_world = R·x_stl + pos。rot は度・固定軸 X→Y→Z（URDF の rpy）→ R = Rz·Ry·Rx ───
// 画面の「移動」t は部品の外寸の中心 c まわりに回したあとのずれ。書き出す pos は c + t − R·c に畳み込む。
export function rpyMatrix(rot) {
  const [a, b, c] = rot.map(d => d * Math.PI / 180);
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  return [   // 行ごと（Rz(c)·Ry(b)·Rx(a)）
    [cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa],
    [sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa],
    [-sb, cb * sa, cb * ca],
  ];
}
const stlMul = (R, v) => R.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const stlCenter = m => [0, 1, 2].map(k => (m.min[k] + m.max[k]) / 2);
const stlRound = (v, d = 1e3) => { const x = Math.round(v * d) / d; return Object.is(x, -0) ? 0 : x; };

// 部品（m・画面の t・rot）→ 書き出す { pos, rot }（pos は 0.001 mm、rot は 0.001° で丸める）
export function poseOf({ m, pos = [0, 0, 0], rot = [0, 0, 0] }) {
  const c = stlCenter(m), Rc = stlMul(rpyMatrix(rot), c);
  return { pos: [0, 1, 2].map(k => stlRound(c[k] + pos[k] - Rc[k])), rot: rot.map(d => stlRound(d)) };
}

// 書き出した { pos, rot } → 画面の t（poseOf の逆）
export function placementFromPose(m, { pos = [0, 0, 0], rot = [0, 0, 0] }) {
  const c = stlCenter(m), Rc = stlMul(rpyMatrix(rot), c);
  return { pos: [0, 1, 2].map(k => Math.round((pos[k] - c[k] + Rc[k]) * 1e6) / 1e6), rot: [...rot] };
}

// 配置の JSON（[{file,pos,rot}] か robot.json の { links: [{ meshes: [...] }] }）→ [{ file, url, pos, rot, link }]
// file は pose の JSON の場所（baseUrl）から見た相対パスとして URL にする
export function partsFromPose(json, baseUrl) {
  const list = Array.isArray(json) ? json.map(e => ({ e }))
    : Array.isArray(json?.links) ? json.links.flatMap(l => (l.meshes || []).map(e => ({ e, link: l.name })))
    : null;
  if (!list) throw new StlError('配置の JSON の形が違います（[{file,pos,rot}] か { links: [{ meshes: [...] }] }）');
  return list.map(({ e, link }, i) => {
    if (!e || typeof e.file !== 'string' || !e.file) throw new StlError(`${i + 1} 件目に file がありません`);
    const vec = (v, k) => {
      if (v == null) return [0, 0, 0];
      if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new StlError(`${i + 1} 件目（${e.file}）の ${k} は数 3 つの配列にしてください`);
      return v.map(Number);
    };
    return { file: e.file, url: new URL(e.file, baseUrl).href, pos: vec(e.pos, 'pos'), rot: vec(e.rot, 'rot'), link };
  });
}

// ─── 解析結果（§78.6）: STL の隣の任意ファイル <名前>.stl.json ───
// { version: 1, results: [{ label, kind, href, ok, summary, at }] } → 表示する項目。
// href は STL からの相対パス。別オリジンは捨てる（同一オリジンだけ開く）。label の無い項目も飛ばす。
export function stlResultsUrl(stlUrl) {
  const u = new URL(stlUrl);
  u.pathname += '.json'; u.search = ''; u.hash = '';
  return u.href;
}

export function stlResultsOf(json, stlUrl, origin) {
  if (!json || typeof json !== 'object' || json.version !== 1 || !Array.isArray(json.results)) {
    throw new StlError('結果の json の形が違います（version 1 と results[] が要ります）');
  }
  const items = [];
  let skipped = 0;
  for (const r of json.results) {
    if (!r || typeof r.label !== 'string' || !r.label) { skipped++; continue; }
    let url = null;
    if (typeof r.href === 'string' && r.href) {
      try { const u = new URL(r.href, stlUrl); if (u.origin === origin) url = u.href; } catch { /* 読めない href はリンクにしない */ }
      if (!url) { skipped++; continue; }   // 別オリジン・壊れた href は出さない
    }
    const kind = typeof r.kind === 'string' ? r.kind : 'html';
    items.push({
      label: r.label, kind,
      url: kind === 'html' ? url : null,   // 今は html だけをリンクにする
      ok: r.ok === true ? true : r.ok === false ? false : null,
      summary: typeof r.summary === 'string' ? r.summary : '',
      at: typeof r.at === 'string' ? r.at : '',
    });
  }
  return { items, skipped };
}

// §97 角を残してなめらかにする法線（見る用）。STL は面ごとに頂点が別なので、そのままだと面ごとの法線＝
// 細かい面がすべて見えて粗く見える。同じ位置の頂点どうしで、向きの差が angleDeg 以内の面の法線を足して平均する
// （角より急な折れはそのまま残る）。positions は三角形ごとの 9 数。返すのは同じ長さの法線
export function creasedNormals(positions, angleDeg = 35) {
  const nTri = Math.floor(positions.length / 9), fn = new Float32Array(nTri * 3);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < positions.length; i++) { const v = positions[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  const q = 1e5 / Math.max(hi - lo, 1e-9);   // 位置を丸めて同じ点とみなす（全体の 10 万分の 1）
  for (let t = 0; t < nTri; t++) {
    const o = t * 9;
    const ax = positions[o + 3] - positions[o], ay = positions[o + 4] - positions[o + 1], az = positions[o + 5] - positions[o + 2];
    const bx = positions[o + 6] - positions[o], by = positions[o + 7] - positions[o + 1], bz = positions[o + 8] - positions[o + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, l = Math.hypot(nx, ny, nz) || 1;
    fn[t * 3] = nx / l; fn[t * 3 + 1] = ny / l; fn[t * 3 + 2] = nz / l;
  }
  const at = new Map(), keyOf = c => `${Math.round(positions[c * 3] * q)},${Math.round(positions[c * 3 + 1] * q)},${Math.round(positions[c * 3 + 2] * q)}`;
  const keys = new Array(nTri * 3);
  for (let c = 0; c < nTri * 3; c++) {
    const k = keyOf(c); keys[c] = k;
    let a = at.get(k); if (!a) at.set(k, a = []); a.push(Math.floor(c / 3));
  }
  const cos = Math.cos(angleDeg * Math.PI / 180), out = new Float32Array(nTri * 9);
  for (let c = 0; c < nTri * 3; c++) {
    const t = Math.floor(c / 3), ax = fn[t * 3], ay = fn[t * 3 + 1], az = fn[t * 3 + 2];
    let sx = 0, sy = 0, sz = 0;
    for (const g of at.get(keys[c])) {
      const gx = fn[g * 3], gy = fn[g * 3 + 1], gz = fn[g * 3 + 2];
      if (ax * gx + ay * gy + az * gz >= cos) { sx += gx; sy += gy; sz += gz; }
    }
    const l = Math.hypot(sx, sy, sz) || 1;
    out[c * 3] = sx / l; out[c * 3 + 1] = sy / l; out[c * 3 + 2] = sz / l;
  }
  return out;
}

// URL のパスが .stl で終わるか（?src= の振り分け用）
export function isStlUrl(url) {
  if (!url) return false;
  return /\.stl$/i.test(String(url).split(/[?#]/)[0]);
}

// §78.7 URL で渡された STL から、その場だけの小さなプロジェクトを作る（保存しない・graph の形は §1 のまま）。
// 左ペインに「STL ▸ 部品」の木を出し、図は部品の箱を並べるだけ。urls は絶対 URL（同じ URL は 1 件にまとめる）。
// 返り値: { project, files: [{ id, url }] }（files は urls と同じ順。同じ URL は同じ id）
export function stlLinkProject(urls, { title } = {}) {
  const nameOf = u => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || 'model.stl'; } catch { return 'model.stl'; } };
  const byUrl = new Map(), used = new Set();
  const nodes = [{ id: 'stl', type: 'folder', name: 'STL', icon: 'folder', props: { path: '', description: 'URL で開いた STL / STL files from the URL' } }];
  const edges = [];
  for (const url of urls) {
    if (byUrl.has(url)) continue;
    const name = nameOf(url);
    let id = name;
    for (let n = 2; used.has(id); n++) id = `${name} (${n})`;   // 別の場所の同じ名前は (2) を付けて分ける
    used.add(id); byUrl.set(url, id);
    nodes.push({ id, type: 'file', name, parent: 'stl', props: { path: name, ext: '.stl', href: url } });
    edges.push({ id: `contains~stl~${id}`, rel: 'contains', from: 'stl', to: id });
  }
  const first = nodes[1]?.name || 'STL';
  const project = {
    project: { id: 'DGP-STL-LINK', title: title || (byUrl.size > 1 ? `STL: ${first} ほか ${byUrl.size - 1} 件` : `STL: ${first}`), entry: 'stl' },
    graph: { nodes, edges },
    diagrams: [{
      meta: { id: 'stl', title: 'STL 部品 / parts', projection: 'flat', caption: 'URL で開いた STL。箱を開くと 3D に出る（このプロジェクトは保存しない）' },
      select: { roots: ['stl'], depth: 1, rels: ['contains'], expanded: [] },
      layout: { algorithm: 'tree', direction: 'LR', nodeSep: 16, rankSep: 140, node: { w: 170, h: 50 } },
      layers: [{ id: 'base' }], nodes: [], edges: [], groups: [],
    }],
  };
  return { project, files: urls.map(url => ({ id: byUrl.get(url), url })) };
}
