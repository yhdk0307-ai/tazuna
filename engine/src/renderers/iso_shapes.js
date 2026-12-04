// iso_shapes.js — shapes3d のプリミティブ列を等角(iso)SVG に投影する。
// webgl_three と同じ立体定義を用い、2.5D ビューでも 3D と同じピクトグラムを見せる。
// モノクロ様式: 天面/手前上面=白(fill)・側面=グレー(fill-alt)・輪郭=墨(ink)。
//
// shape 空間: (sx 右, sy 上, sz 奥) の 24unit フットプリント（±12）・接地 sy=0。
// iso 投影は layout.isoProject に一致させ、プレートと同じ画角に載る。

import { SHAPES3D, SHAPE_FOOT, PED_R, PED_H } from '../shapes3d.js';
import { isoProject } from '../layout.js';
import { el } from './renderer.js';

// shape 空間 → iso 画面点。(cx,cy)=接地中心(論理)・base=接地標高・foot=論理長/shape単位
const spt = (cx, cy, base, foot, sx, sy, sz) =>
  isoProject(cx + sx * foot, cy + sz * foot, base + sy * foot);

const rotZ = (sx, sy, deg) => {
  if (!deg) return [sx, sy];
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [sx * c - sy * s, sx * s + sy * c];
};

const fmt = p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
const face = (pts, fill, ink, sw = 0.8) => el('path', {
  d: 'M' + pts.map(fmt).join(' L') + ' Z',
  fill, stroke: ink, 'stroke-width': sw, 'stroke-linejoin': 'round',
});

// 凸包（シルエット輪郭用・Andrew's monotone chain）
function hull(pts) {
  const P = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
  if (P.length < 3) return P;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo = [];
  for (const p of P) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  const up = [];
  for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  lo.pop(); up.pop();
  return lo.concat(up);
}

// ── box: 3 面（+z 手前左・+x 手前右=グレー / 天面=白）──
function renderBox(cx, cy, base, foot, prim, C) {
  const [, x0, y0, z0, w, h, d, rz = 0] = prim;
  const hw = w / 2, hh = h / 2, hd = d / 2;
  const cn = (ex, ey, ez) => { const [rx, ry] = rotZ(ex, ey, rz); return spt(cx, cy, base, foot, x0 + rx, y0 + ry, z0 + ez); };
  const T00 = cn(-hw, hh, -hd), T10 = cn(hw, hh, -hd), T11 = cn(hw, hh, hd), T01 = cn(-hw, hh, hd);
  const B10 = cn(hw, -hh, -hd), B11 = cn(hw, -hh, hd), B01 = cn(-hw, -hh, hd);
  return [
    face([T01, T11, B11, B01], C.side, C.ink), // +z 手前左
    face([T10, T11, B11, B10], C.side, C.ink), // +x 手前右
    face([T00, T10, T11, T01], C.top, C.ink),  // 天面
  ];
}

// 円周サンプル（u,v は円が張る平面の単位ベクトル）
function ring(cx, cy, base, foot, center, u, v, r, n = 22) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
    pts.push(spt(cx, cy, base, foot,
      center[0] + (u[0] * c + v[0] * s) * r,
      center[1] + (u[1] * c + v[1] * s) * r,
      center[2] + (u[2] * c + v[2] * s) * r));
  }
  return pts;
}

// ── cyl/cone: 側面(グレー) + シルエット輪郭 + 手前キャップ(白) ──
function renderCyl(cx, cy, base, foot, prim, C) {
  const [, x0, y0, z0, r, h, axis = 'y', rTopRaw] = prim;
  const rTop = rTopRaw === undefined ? r : rTopRaw;
  const ax = axis === 'x' ? [1, 0, 0] : axis === 'z' ? [0, 0, 1] : [0, 1, 0];
  const u = axis === 'x' ? [0, 1, 0] : [1, 0, 0];
  const v = axis === 'z' ? [0, 1, 0] : [0, 0, 1];
  const cTop = [x0 + ax[0] * h / 2, y0 + ax[1] * h / 2, z0 + ax[2] * h / 2];
  const cBot = [x0 - ax[0] * h / 2, y0 - ax[1] * h / 2, z0 - ax[2] * h / 2];
  const topR = ring(cx, cy, base, foot, cTop, u, v, rTop);
  const botR = ring(cx, cy, base, foot, cBot, u, v, r);
  const out = [];
  // 側面: 隣接リング点を結ぶ帯（内部線を出さないため stroke なし）
  const n = topR.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    out.push(el('path', { d: `M${fmt(botR[i])} L${fmt(botR[j])} L${fmt(topR[j])} L${fmt(topR[i])} Z`, fill: C.side, stroke: 'none' }));
  }
  // シルエット輪郭（全リング点の凸包）
  out.push(el('path', { d: 'M' + hull([...topR, ...botR]).map(fmt).join(' L') + ' Z', fill: 'none', stroke: C.ink, 'stroke-width': 0.8, 'stroke-linejoin': 'round' }));
  // 手前(=画面下)のキャップを白で最後に。iso では y が大きい方が手前
  const topMeanY = topR.reduce((s, p) => s + p.y, 0) / n;
  const botMeanY = botR.reduce((s, p) => s + p.y, 0) / n;
  const cap = topMeanY >= botMeanY ? topR : botR;
  out.push(el('path', { d: 'M' + cap.map(fmt).join(' L') + ' Z', fill: C.top, stroke: C.ink, 'stroke-width': 0.8, 'stroke-linejoin': 'round' }));
  return out;
}

// ── sph: 投影中心にだ円（白面 + 墨輪郭）──
function renderSph(cx, cy, base, foot, prim, C) {
  const [, x0, y0, z0, r] = prim;
  const c = spt(cx, cy, base, foot, x0, y0, z0);
  const rr = r * foot * 0.72; // ISO.scale 相当
  return [el('ellipse', { cx: c.x.toFixed(1), cy: c.y.toFixed(1), rx: rr.toFixed(1), ry: rr.toFixed(1), fill: C.top, stroke: C.ink, 'stroke-width': 0.8 })];
}

// ── tor: 外周だ円リング（近似・グレー面）──
function renderTor(cx, cy, base, foot, prim, C) {
  const [, x0, y0, z0, r, tube, axis = 'y'] = prim;
  const u = axis === 'x' ? [0, 1, 0] : [1, 0, 0];
  const v = axis === 'z' ? [0, 1, 0] : [0, 0, 1];
  const outer = ring(cx, cy, base, foot, [x0, y0, z0], u, v, r + tube);
  const inner = ring(cx, cy, base, foot, [x0, y0, z0], u, v, Math.max(0.1, r - tube));
  const d = 'M' + outer.map(fmt).join(' L') + ' Z M' + inner.slice().reverse().map(fmt).join(' L') + ' Z';
  return [el('path', { d, fill: C.side, stroke: C.ink, 'stroke-width': 0.8, 'fill-rule': 'evenodd', 'stroke-linejoin': 'round' })];
}

// プリミティブ奥行きキー（後ろ→手前で描く）: (x+z) が大きい＝手前 / 同標高なら y が高い＝手前
// prim = [type, x, y, z, ...] なので x=p[1], y=p[2], z=p[3]
const primDepth = p => (p[1] + p[3]) + p[2] * 0.6;

const RENDERERS = { box: renderBox, cyl: renderCyl, sph: renderSph, tor: renderTor };

// 丸い台座（薄い iso 円盤）: 3D の pedestal と対応
function renderPedestal(cx, cy, elev, nodeW, C) {
  const rL = nodeW * PED_R;
  const u = [1, 0, 0], v = [0, 0, 1];
  const top = ring(cx, cy, elev + PED_H, 1, [0, 0, 0], u, v, rL);
  const bot = ring(cx, cy, elev, 1, [0, 0, 0], u, v, rL);
  const out = [];
  const n = top.length;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; out.push(el('path', { d: `M${fmt(bot[i])} L${fmt(bot[j])} L${fmt(top[j])} L${fmt(top[i])} Z`, fill: C.side, stroke: 'none' })); }
  out.push(el('path', { d: 'M' + hull([...top, ...bot]).map(fmt).join(' L') + ' Z', fill: 'none', stroke: C.ink, 'stroke-width': 0.8 }));
  out.push(el('path', { d: 'M' + top.map(fmt).join(' L') + ' Z', fill: C.top, stroke: C.ink, 'stroke-width': 0.8 }));
  return out;
}

// 公開: shapeName の iso ピクトグラム <g> を返す。無い形状は null。
// C = { top(白), side(グレー), ink(墨) } の CSS 色文字列
export function isoShapeGroup(shapeName, { cx, cy, elev, nodeW, colors }) {
  const shape = SHAPES3D[shapeName];
  if (!shape) return null;
  const C = colors;
  const foot = (nodeW * SHAPE_FOOT) / 24;
  const base = elev + PED_H; // 台座の上に載せる
  const g = el('g', { 'data-kind': 'iso-shape' });
  for (const node of renderPedestal(cx, cy, elev, nodeW, C)) g.appendChild(node);
  const prims = shape.prims.slice().sort((a, b) => primDepth(a) - primDepth(b));
  for (const prim of prims) {
    const fn = RENDERERS[prim[0]];
    if (!fn) continue;
    for (const node of fn(cx, cy, base, foot, prim, C)) g.appendChild(node);
  }
  return g;
}

export const isoShapeHeight = shapeName => (SHAPES3D[shapeName]?.h || 0) * SHAPE_FOOT; // 論理高（台座上）
