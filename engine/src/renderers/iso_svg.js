// iso_svg.js — 2.5D アイソメトリック SVG レンダラ（Palantir Foundry 風の積層プラットフォーム）
// 論理座標 (x, y) + レイヤ標高を等角投影する。ラベルは常に正対（ビルボード）で可読性を保つ。

import { registerRenderer, el, applyNeighbourFocus, applyQuietEdges, captionBadge } from './renderer.js';
import { groupRect, layerById, getNodeFontPx, textWidthPx } from '../model.js';
import { isoProject, edgePolyline, wrapText } from '../layout.js';
import { iconGroup } from '../icons.js';
import { inlineThemeVars } from './flat_svg.js';
import { LINE_STYLES } from '../markers.js';
import { SHAPE3D_BY_ICON, PED_H } from '../shapes3d.js';
import { isoShapeGroup, isoShapeHeight } from './iso_shapes.js';

// G13: iso のラベルは CSS クラス .de-node-label（= var(--de-node-font)）で描くので字だけは自動で
// 追従するが、行送りと折返し幅は px で焼いてあった。13px 基準の 14px / 18 文字を比として保つ。
const isoLineH = (px = getNodeFontPx()) => px * (14 / 13);
const isoWrapCols = (px = getNodeFontPx()) => Math.max(6, Math.round(18 * (13 / px)));
// G15/G17: iso のラベルはビルボード（箱の中ではなく shape の上に正対で浮かせる）なので、
// 文字サイズを上げると **隣のノードのラベルと衝突する**。flat と違って箱が受け皿にならない。
//
// ⚠ G17（2026-09-19）: 予算を node.w にしていたが、これは**間違った物差し**だった。
//    等角投影では x が約 0.87 倍に潰れ、y 方向の間隔は約 0.5 倍になる。一方ラベルは
//    正対なので傾かない＝「node.w に収まっている」ことは「隣とぶつからない」を意味しない。
//    実測（特大・実プロジェクトの全 9 ビュー）では**ラベルが 1px も縮まないまま 48 件が重なって**いた。
//    予算は**投影後に隣のラベルまで実際に空いている距離**でしか決まらないので、
//    描画前に全ノードのアンカーを集める 2 パスにした（planIsoLabels）。
const ISO_MIN_FONT = 10;
const ISO_LABEL_GAP = 6;        // 隣のラベルとの間に必ず残す余白（px）
const ISO_MIN_ROOM = 28;        // これ以上は幅で分離できない（＝縦に並んでいる）と判断する閾値
const ISO_MAX_DY = 64;          // 縦ずらしの上限（これ以上動かすとどの箱の札か分からなくなる）

// 1 ノード分の希望形（予算 room に収まる最大の px と行分け）。
// room に収まらないときは ISO_MIN_FONT まで落とし、それでも溢れるなら末尾を … で詰める。
// **省略は最後の砦**で、これがあるので「必ず収まる」と言い切れる。
function isoLabelFit(label, room, maxLines = 2) {
  const base = getNodeFontPx();
  for (let px = base; px > ISO_MIN_FONT; px -= 0.5) {
    const lines = wrapText(label, isoWrapCols(px));
    const widest = Math.max(...lines.map(l => textWidthPx(l, px)));
    if (widest <= room && lines.length <= maxLines) return { lines, px, clipped: false };
  }
  const px = ISO_MIN_FONT;
  const lines = maxLines <= 1
    ? [isoEllipsize(label, room, px)]
    : wrapText(label, isoWrapCols(px)).slice(0, maxLines).map(l => isoEllipsize(l, room, px));
  return { lines, px, clipped: true };
}

function isoEllipsize(text, room, px) {
  if (textWidthPx(text, px) <= room) return text;
  let s = text;
  while (s.length > 1 && textWidthPx(s + '…', px) > room) s = s.slice(0, -1);
  return s + '…';
}

// ラベル 1 枚が占める矩形（アンカーは中央・1 行目のベースライン）。
// ⚠ textWidthPx も上下の伸び（ascent/descent）も**近似**なので、実際の getBBox より
//    わずかに小さく出る。小さく見積もると「計画では空いていたのに実物は触れている」に
//    なるため（実測: 大で縦 1.5px だけ触れる取りこぼしが 1 件残った）、必ず**大きめ**に採る。
const ISO_BOX_SAFETY = 2;       // 上下左右に足す安全マージン（px）
function isoLabelBox(anchor, fit) {
  const w = Math.max(...fit.lines.map(l => textWidthPx(l, fit.px))) + ISO_BOX_SAFETY * 2;
  const y = anchor.y + (fit.dy || 0);
  const top = y - fit.px - ISO_BOX_SAFETY;
  const bottom = y + isoLineH(fit.px) * (fit.lines.length - 1) + fit.px * 0.35 + ISO_BOX_SAFETY;
  return { x1: anchor.x - w / 2, x2: anchor.x + w / 2, y1: top, y2: bottom };
}

// 2 パス目の本体。全ノードのアンカーを受け取り、衝突が無くなるまで
// **ぶつかっている側だけ**を 1 段ずつ縮める。縮めるのは幅の広い方＝情報量の多い側から
// 削ると読めなくなるため、**溢れている度合いが大きい方**を選ぶ。
// 最後は ISO_MIN_FONT ＋ 省略で必ず収束する（上限 12 周で打ち切っても省略が効いている）。
export function planIsoLabels(entries) {
  const plan = new Map();
  const room = new Map();
  const maxLines = new Map();
  const dy = new Map();
  const refit = id => {
    const e = entries.find(x => x.id === id);
    const fit = isoLabelFit(e.label, room.get(id), maxLines.get(id));
    fit.dy = dy.get(id) || 0;
    plan.set(id, fit);
  };
  for (const e of entries) {
    room.set(e.id, Infinity);
    maxLines.set(e.id, 2);
    dy.set(e.id, 0);
    const fit = isoLabelFit(e.label, Infinity, 2);
    fit.dy = 0;
    plan.set(e.id, fit);
  }
  for (let round = 0; round < 12; round++) {
    const boxes = entries.map(e => ({ e, b: isoLabelBox(e.anchor, plan.get(e.id)) }));
    let hit = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const A = boxes[i], B = boxes[j];
        const ox = Math.min(A.b.x2, B.b.x2) - Math.max(A.b.x1, B.b.x1) + ISO_LABEL_GAP;
        const oy = Math.min(A.b.y2, B.b.y2) - Math.max(A.b.y1, B.b.y1);
        if (ox <= 0 || oy <= 0) continue;
        hit = true;
        // 2 つのラベルで重なりを分け合う。互いの中心間距離が使える幅の上限。
        const dx = Math.abs(A.e.anchor.x - B.e.anchor.x);
        const budget = Math.max(ISO_MIN_ROOM, dx - ISO_LABEL_GAP);
        for (const S of [A, B]) {
          const cur = room.get(S.e.id);
          if (budget < cur) { room.set(S.e.id, budget); refit(S.e.id); }
        }
        // x がほぼ重なっている（真上/真下に並ぶ）ペアは**幅では絶対に離れない**。
        // このとき効くのは高さなので、2 行を 1 行へ落として占有を半分にする。
        // 実測: 大(1.2) の imports で build_figures_arc1_* が縦 1.5px だけ触れていた残り 1 件がこれ。
        if (dx - ISO_LABEL_GAP <= ISO_MIN_ROOM) {
          for (const S of [A, B]) {
            if (maxLines.get(S.e.id) > 1) { maxLines.set(S.e.id, 1); refit(S.e.id); }
          }
          // 幅の下限（ISO_MIN_ROOM）に当たってもまだ触れているなら、**縦にずらす**しかない。
          // 下限を外して両方を潰すと "…" だけの読めない札が 2 枚残るだけなので、そうはしない。
          // 実測: overview_auto で docs と ~ext/host_prod が 10px・省略済みでも 2.5×5.8px
          // 触れていた（別レイヤで投影位置がほぼ重なるため）。下にある方をさらに下げる。
          const lower = A.e.anchor.y >= B.e.anchor.y ? A : B;
          const cur = dy.get(lower.e.id) || 0;
          if (cur < ISO_MAX_DY) {
            dy.set(lower.e.id, Math.min(ISO_MAX_DY, cur + oy + ISO_LABEL_GAP));
            refit(lower.e.id);
          }
        }
      }
    }
    if (!hit) break;
  }
  return plan;
}

const PLATE_T = 14;   // プレート厚（画面px）
const BOX_H = 30;     // ノード箱の高さ（標高差）

class IsoSVGRenderer {
  constructor() {
    this.view = { x: 0, y: 0, k: 1 };
  }

  mount(model, container) {
    this.container = container;
    this.svg = el('svg', { class: 'de-canvas', 'data-renderer': 'iso' });
    this.world = el('g', { class: 'de-world' });
    this.svg.appendChild(this.world);
    container.appendChild(this.svg);
    this.update(model);
    this.fit();
  }

  unmount() { this.svg?.remove(); this.svg = null; }

  setView(v) { this.view = { ...this.view, ...v }; this.applyView(); }
  getView() { return { ...this.view }; }
  applyView() {
    const { x, y, k } = this.view;
    this.world.setAttribute('transform', `translate(${x},${y}) scale(${k})`);
  }

  fit() {
    const pts = this.projectedBounds();
    if (!pts) return;
    const rect = this.container.getBoundingClientRect();
    const pad = 70;
    const w = pts.x2 - pts.x1 + pad * 2, h = pts.y2 - pts.y1 + pad * 2;
    const ins = this.fitInsets?.() || { left: 0, right: 0 }, W = Math.max(80, rect.width - ins.left - ins.right);   // §92
    const k = Math.min(W / w, rect.height / h, 1.6);
    this.view = {
      k,
      x: ins.left + (W - w * k) / 2 - (pts.x1 - pad) * k,
      y: (rect.height - h * k) / 2 - (pts.y1 - pad) * k,
    };
    this.applyView();
  }

  projectedBounds() {
    const all = [];
    for (const { rect, elev } of this.plates()) {
      for (const c of rectCorners(rect)) all.push(isoProject(c.x, c.y, elev), isoProject(c.x, c.y, elev - PLATE_T));
    }
    // §10: 接地枠（container）も Fit の対象。含めないと全体を囲う枠が画面外へはみ出す
    for (const { rect, elev } of this.containers()) {
      for (const c of rectCorners(rect)) all.push(isoProject(c.x, c.y, elev));
    }
    for (const n of this.model.nodes) {
      const elev = this.elev(n.layer);
      for (const c of rectCorners(n)) all.push(isoProject(c.x, c.y, elev + BOX_H + 40));
    }
    if (!all.length) return null;
    return {
      x1: Math.min(...all.map(p => p.x)), y1: Math.min(...all.map(p => p.y)),
      x2: Math.max(...all.map(p => p.x)), y2: Math.max(...all.map(p => p.y)),
    };
  }

  elev(layerId) { return layerById(this.model, layerId).elevation; }

  // platform グループ一覧。無いレイヤはノード群から自動プレートを生成
  plates() {
    const out = [];
    const covered = new Set();
    for (const g of this.model.groups.filter(g => g.kind === 'platform')) {
      const layer = g.layer || 'base';
      covered.add(layer);
      out.push({ group: g, rect: groupRect(this.model, g, 40), elev: this.elev(layer), label: g.label });
    }
    for (const layer of this.model.layers) {
      if (covered.has(layer.id)) continue;
      const nodes = this.model.nodes.filter(n => n.layer === layer.id);
      if (!nodes.length) continue;
      const x1 = Math.min(...nodes.map(n => n.x)) - 60, y1 = Math.min(...nodes.map(n => n.y)) - 60;
      const x2 = Math.max(...nodes.map(n => n.x + n.w)) + 60, y2 = Math.max(...nodes.map(n => n.y + n.h)) + 60;
      out.push({ group: null, rect: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, elev: layer.elevation, label: layer.label });
    }
    return out.sort((a, b) => a.elev - b.elev);
  }

  // §10 container グループ: 高さを持たない「接地面の輪郭」。プレート（実体のある段）と役割が違い、
  // メンバーが複数レイヤにまたがっても 1 枚の床枠として全員のフットプリントを囲う。
  containers() {
    const groups = this.model.groups.filter(g => g.kind === 'container');
    if (!groups.length) return [];
    // ⚠ `, 0` を混ぜない。標高が全部正のとき ground が 0 に貼り付き、**一番下の段よりさらに下**へ
    //    接地枠だけが離れて浮いた（実測: 段は 240 なのに枠は 0。webgl も同じ書き方で同じ症状）。
    const elevs = this.model.layers.map(l => l.elevation ?? 0);
    const ground = elevs.length ? Math.min(...elevs) : 0;
    return groups.map(g => ({ group: g, rect: groupRect(this.model, g, 40), elev: ground, label: g.label }));
  }

  update(model) {
    this.model = model;
    this.world.textContent = '';
    // 描画順: 接地枠 → 低い標高 → 高い標高（painter's algorithm）
    for (const c of this.containers()) this.world.appendChild(this.renderContainer(c));
    for (const plate of this.plates()) this.world.appendChild(this.renderPlate(plate));
    for (const e of model.edges) { const p = this.renderEdge(e); if (p) this.world.appendChild(p); }
    const nodes = [...model.nodes].sort((a, b) => (this.elev(a.layer) - this.elev(b.layer)) || ((a.x + a.y) - (b.x + b.y)));
    // G17: ラベルは「隣まで実際に空いている距離」を予算にするので、描く前に全アンカーを集める。
    this.labelPlan = planIsoLabels(
      nodes.filter(n => n.label).map(n => ({ id: n.id, label: n.label, anchor: this.labelAnchor(n) })),
    );
    for (const n of nodes) this.world.appendChild(this.renderNode(n));
    for (const c of this.containers()) if (c.label) this.world.appendChild(this.renderContainerLabel(c));
    if (model.meta.caption) {
      const b = this.projectedBounds();
      this.world.appendChild(captionBadge(model.meta.caption, (b.x1 + b.x2) / 2, b.y2 + 34));
    }
    // G17: 再描画で DOM を作り直したら選択表示（と近傍フォーカス）を貼り直す。
    // flat の update() が applySelection() を呼ぶのと同じ理由。
    this.setSelection(this.selection || null);
  }

  // 枠線のみ・塗りなし・高さなし。ラベルは論理左上角（= iso の最上部角）に小さく控えめに置く
  // （プレート名の大きな大文字ラベルと張り合わないように）。
  renderContainer({ rect, elev, group }) {
    const g = el('g', { 'data-kind': 'container', 'data-id': group.id });
    const top = rectCorners(rect).map(c => isoProject(c.x, c.y, elev));
    const style = group.style || {};
    g.appendChild(el('path', {
      class: 'de-iso-container', d: poly(top), fill: 'none',
      stroke: style.stroke || 'var(--de-soft)', 'stroke-width': 1.2,
      'stroke-dasharray': style.dash ?? '7 5', opacity: style.opacity ?? 0.9,
    }));
    return g;
  }

  // 枠のラベルは「左上の辺の外側（＝投影後の左の角のすぐ上）」に置き、**最後に描く**。
  // 論理左上角（投影では最上部の角）は、標高を持つプレートの裏に必ず隠れるため使えない
  // （G11 実測: overview でルートのラベルが DEVELOPMENT プレートに完全に覆われた）。
  renderContainerLabel({ rect, elev, label, group }) {
    const g = el('g', { 'data-kind': 'container-label', 'data-id': group.id });
    const left = isoProject(rect.x, rect.y + rect.h, elev); // 論理左下＝投影後のいちばん左の角
    g.appendChild(el('text', {
      class: 'de-container-label', x: left.x - 8, y: left.y - 10, 'text-anchor': 'end',
      fill: 'var(--de-soft)', 'font-size': 12, 'font-weight': 700, 'letter-spacing': '.08em',
      'font-family': 'var(--de-font)',
      style: 'paint-order: stroke; stroke: var(--de-paper); stroke-width: 3px;',
    }, label));
    return g;
  }

  renderPlate({ rect, elev, label, group }) {
    const g = el('g', { 'data-kind': 'plate' });
    const top = rectCorners(rect).map(c => isoProject(c.x, c.y, elev));
    const bot = rectCorners(rect).map(c => isoProject(c.x, c.y, elev - PLATE_T));
    // 側面（手前 2 面）→ 天面
    g.appendChild(el('path', { class: 'de-plate-side', d: quad(top[3], top[2], bot[2], bot[3]) }));
    g.appendChild(el('path', { class: 'de-plate-side', d: quad(top[2], top[1], bot[1], bot[2]) }));
    const style = group?.style || {};
    g.appendChild(el('path', {
      class: 'de-plate', d: poly(top),
      fill: style.fill, stroke: style.stroke, opacity: style.opacity,
    }));
    // 縁のハッチ装飾（Palantir 風の細斜線）
    if (style.hatch !== false) {
      const hatchG = el('g', { stroke: 'var(--de-muted)', 'stroke-width': 0.7, opacity: 0.85 });
      const n = Math.max(8, Math.round(rect.w / 26));
      for (let i = 1; i < n; i++) {
        const t = i / n;
        const a = lerp(top[3], top[2], t), b0 = lerp(bot[3], bot[2], t);
        hatchG.appendChild(el('line', { x1: a.x, y1: a.y, x2: b0.x, y2: b0.y }));
      }
      const m = Math.max(8, Math.round(rect.h / 26));
      for (let i = 1; i < m; i++) {
        const t = i / m;
        const a = lerp(top[2], top[1], t), b0 = lerp(bot[2], bot[1], t);
        hatchG.appendChild(el('line', { x1: a.x, y1: a.y, x2: b0.x, y2: b0.y }));
      }
      g.appendChild(hatchG);
    }
    if (label) {
      const front = isoProject(rect.x + rect.w / 2, rect.y + rect.h, elev - PLATE_T);
      g.appendChild(el('text', {
        class: 'de-plate-label', x: front.x, y: front.y + 26, 'text-anchor': 'middle',
      }, label.toUpperCase()));
    }
    return g;
  }

  // webgl と同じ規則で 3D 形状名を解決（meta.render3d / shape3d / アイコン対応）
  resolveShape(node) {
    const r3d = this.model.meta?.render3d;
    const isFlat = node.type === 'pictogram' || node.type === 'actor';
    const iconName = node.type === 'actor' ? 'actor' : node.icon;
    const forceIcon = r3d === 'icon' || node.shape3d === 'none';
    const forceShape = r3d === 'shape' && !forceIcon;
    if (forceIcon) return null;
    let s = node.shape3d && node.shape3d !== 'none' ? node.shape3d
      : (isFlat || forceShape ? SHAPE3D_BY_ICON[iconName] : null);
    if (!s && forceShape) s = 'cube';
    return s || null;
  }

  // G17: ラベルのアンカー（中央・1 行目のベースライン）。**計画と描画で必ず同じ式を使う**ため
  // 1 か所に出した。ここがずれると「計画では空いていたのに実際は重なる」が起きる。
  labelAnchor(node) {
    const elev = this.elev(node.layer);
    const shapeName = this.resolveShape(node);
    const cx = node.x + node.w / 2, cy = node.y + node.h / 2;
    if (shapeName) {
      const topPt = isoProject(cx, cy, elev + PED_H + isoShapeHeight(shapeName));
      return { x: topPt.x, y: topPt.y - 10 };
    }
    const flat = node.type === 'pictogram' || node.type === 'actor';
    const boxH = flat ? 0 : BOX_H;
    const center = isoProject(cx, cy, elev + boxH);
    const iconName = node.type === 'actor' ? 'actor' : node.icon;
    return { x: center.x, y: iconName ? center.y + (flat ? 12 : 2) : center.y - 12 };
  }

  // 計画（planIsoLabels）の結果。計画に無いノードは単独で収める。
  fitFor(node) {
    return this.labelPlan?.get(node.id) || isoLabelFit(node.label, Infinity);
  }

  renderNode(node) {
    const g = el('g', { 'data-kind': 'node', 'data-id': node.id, 'data-origin': node.__origin || '' });
    const elev = this.elev(node.layer);
    const style = node.style || {};
    // 3D 形状が解決できるノードは iso でも立体ピクトグラムで描く（3D と同一の見た目）
    const shapeName = this.resolveShape(node);
    if (shapeName) {
      const cx = node.x + node.w / 2, cy = node.y + node.h / 2;
      const accent = style.accent;
      const sg = isoShapeGroup(shapeName, {
        cx, cy, elev, nodeW: node.w,
        colors: {
          top: 'var(--de-fill)',
          side: accent ? 'var(--de-accent-soft)' : 'var(--de-fill-alt)',
          ink: accent ? 'var(--de-accent)' : 'var(--de-line)',
        },
      });
      if (sg) g.appendChild(sg);
      // ラベルはピクトグラム頭頂の少し上に正対配置
      const topPt = isoProject(cx, cy, elev + PED_H + isoShapeHeight(shapeName));
      if (node.label) {
        const fit = this.fitFor(node);
        // font-size は style に入れる（属性だと theme.css の .de-node-label に負けて効かない）
        fit.lines.forEach((line, i) => g.appendChild(el('text', {
          class: 'de-node-label', x: topPt.x, y: topPt.y - 10 + (fit.dy || 0) + i * isoLineH(fit.px), 'text-anchor': 'middle',
          style: `paint-order: stroke; stroke: var(--de-paper); stroke-width: 3px; font-size: ${fit.px.toFixed(2)}px;`,
        }, line)));
      }
      return g;
    }
    const flat = node.type === 'pictogram' || node.type === 'actor';
    const boxH = flat ? 0 : BOX_H;
    const top = rectCorners(node).map(c => isoProject(c.x, c.y, elev + boxH));
    const cls = 'de-node-shape' + (style.accent ? ' accent' : '');
    if (!flat) {
      const bot = rectCorners(node).map(c => isoProject(c.x, c.y, elev));
      g.appendChild(el('path', { class: 'de-plate-side', d: quad(top[3], top[2], bot[2], bot[3]) }));
      g.appendChild(el('path', { class: 'de-plate-side', d: quad(top[2], top[1], bot[1], bot[2]) }));
      g.appendChild(el('path', { class: cls, d: poly(top), fill: style.fill, stroke: style.stroke }));
    } else {
      // 平置き: 天面に淡い円座を敷く
      const c = isoProject(node.x + node.w / 2, node.y + node.h / 2, elev);
      const rx = node.w * 0.5, ry = rx * 0.5;
      g.appendChild(el('ellipse', {
        class: 'de-node-shape', cx: c.x, cy: c.y, rx, ry,
        fill: 'var(--de-fill-alt)', 'stroke-dasharray': '3 3',
      }));
    }
    // ビルボード（正対）ラベル + アイコン
    const center = isoProject(node.x + node.w / 2, node.y + node.h / 2, elev + boxH);
    const iconName = node.type === 'actor' ? 'actor' : node.icon;
    let labelY = center.y - 12;
    if (iconName) {
      const size = flat ? 34 : 22;
      const ig = iconGroup(document, iconName);
      ig.setAttribute('transform', `translate(${center.x - size / 2},${center.y - size - (flat ? 4 : 16)}) scale(${size / 24})`);
      // アイコン背景の白座布団（線の交差を防ぐ）
      g.appendChild(el('circle', { cx: center.x, cy: center.y - size / 2 - (flat ? 4 : 16), r: size * 0.72, fill: 'var(--de-fill)', stroke: 'var(--de-soft)', 'stroke-width': 0.8 }));
      g.appendChild(ig);
      labelY = center.y + (flat ? 12 : 2);
    }
    if (node.label) {
      const fit = this.fitFor(node);
      fit.lines.forEach((line, i) => {
        const t = el('text', {
          class: 'de-node-label', x: center.x, y: labelY + (fit.dy || 0) + i * isoLineH(fit.px), 'text-anchor': 'middle',
          style: `paint-order: stroke; stroke: var(--de-paper); stroke-width: 3px; font-size: ${fit.px.toFixed(2)}px;`,
        }, line);
        g.appendChild(t);
      });
    }
    return g;
  }

  renderEdge(edge) {
    const pts = edgePolyline(this.model, edge);
    if (!pts) return null;
    const fromLayer = this.endpointLayer(edge.from), toLayer = this.endpointLayer(edge.to);
    const e1 = this.elev(fromLayer) + BOX_H / 2, e2 = this.elev(toLayer) + BOX_H / 2;
    const cross = fromLayer !== toLayer;
    // 折線各点を弧長比で標高補間しながら投影
    const total = polyLen(pts);
    let acc = 0;
    const proj = pts.map((p, i) => {
      if (i > 0) acc += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
      const t = total ? acc / total : 0;
      return isoProject(p.x, p.y, e1 + (e2 - e1) * smooth(t));
    });
    const g = el('g', { 'data-kind': 'edge', 'data-id': edge.id, 'data-origin': edge.__origin || '' });
    const style = edge.style || {};
    const accent = style.accent;
    const d = 'M' + proj.map(p => `${p.x},${p.y}`).join(' L');
    const ls = LINE_STYLES[edge.line] || {};
    g.appendChild(el('path', {
      class: 'de-edge' + (accent ? ' accent' : ''), d,
      'stroke-width': ls.width,
      'stroke-dasharray': style.dash ?? ls.dash ?? (cross ? '2.5 4' : null),
      opacity: style.opacity, 'stroke-linecap': 'round',
    }));
    // 終端の点マーカー（iso では矢印より Palantir 風の点が映える）
    if (edge.arrowEnd !== 'none' || edge.arrowStart !== 'none') {
      const last = proj[proj.length - 1];
      g.appendChild(el('circle', { cx: last.x, cy: last.y, r: 3, fill: accent ? 'var(--de-accent)' : 'var(--de-line)' }));
    }
    if (edge.label) {
      const mid = proj[Math.floor(proj.length / 2)];
      const w = Math.min(edge.label.length, 24) * 6.4 + 14;
      g.appendChild(el('rect', {
        class: 'de-edge-label-bg', x: mid.x - w / 2, y: mid.y - 9, width: w, height: 17, rx: 8.5,
        fill: accent ? 'var(--de-accent-soft)' : undefined,
        stroke: accent ? 'var(--de-accent)' : 'var(--de-muted)', 'stroke-width': 0.75,
      }));
      g.appendChild(el('text', { class: 'de-edge-label', x: mid.x, y: mid.y + 3.5, 'text-anchor': 'middle' }, edge.label));
    }
    return g;
  }

  endpointLayer(ref) {
    const id = String(ref).split(':')[0];
    const n = this.model.nodes.find(n => n.id === id);
    return n ? n.layer : 'base';
  }

  // G17: iso は幾何編集こそ持たないが、**選択と近傍フォーカスは効かせる**。
  // 「構成とつながりを理解する」のが要約図（既定 2.5D）の役目なので、ここが無いと
  // 一番使う図でだけ「関連だけ残す」表示が死ぬ。
  setSelection(sel) {
    this.selection = sel;
    for (const e of this.world.querySelectorAll('.de-selected')) e.classList.remove('de-selected');
    for (const e of this.world.querySelectorAll('.de-faded')) e.classList.remove('de-faded');
    applyQuietEdges(this.world, this.model, sel);
    if (!sel) return;
    const g = this.world.querySelector(`g[data-kind="${sel.kind}"][data-id="${CSS.escape(sel.id)}"]`);
    g?.querySelector('.de-node-shape, .de-edge')?.classList.add('de-selected');
    applyNeighbourFocus(this.world, this.model, sel);
  }

  toLogical(clientX, clientY) { // 投影後（world）座標
    const r = this.svg.getBoundingClientRect();
    return {
      x: (clientX - r.left - this.view.x) / this.view.k,
      y: (clientY - r.top - this.view.y) / this.view.k,
    };
  }

  // ノードのみのヒットテスト（クリック遷移用）。天面の投影四角形で判定、高い標高を優先
  hitTest(clientX, clientY) {
    const p = this.toLogical(clientX, clientY);
    const nodes = [...this.model.nodes].sort((a, b) => this.elev(b.layer) - this.elev(a.layer));
    for (const n of nodes) {
      const flat = n.type === 'pictogram' || n.type === 'actor';
      const boxH = flat ? 0 : 30;
      const quad = rectCorners(n).map(c => isoProject(c.x, c.y, this.elev(n.layer) + boxH));
      if (pointInQuad(p, quad)) return { kind: 'node', id: n.id };
    }
    return null;
  }

  exportSVG() {
    const clone = this.svg.cloneNode(true);
    const b = this.projectedBounds();
    const pad = 70;
    clone.setAttribute('viewBox', `${b.x1 - pad} ${b.y1 - pad} ${b.x2 - b.x1 + pad * 2} ${b.y2 - b.y1 + pad * 2}`);
    clone.setAttribute('width', b.x2 - b.x1 + pad * 2);
    clone.setAttribute('height', b.y2 - b.y1 + pad * 2);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.querySelector('.de-world')?.removeAttribute('transform');
    inlineThemeVars(clone);
    return new XMLSerializer().serializeToString(clone);
  }
}

function pointInQuad(p, q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (cross !== 0) {
      if (sign === 0) sign = Math.sign(cross);
      else if (Math.sign(cross) !== sign) return false;
    }
  }
  return true;
}

const rectCorners = r => [
  { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y },
  { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h },
];
const poly = pts => 'M' + pts.map(p => `${p.x},${p.y}`).join(' L') + ' Z';
const quad = (a, b, c, d) => `M${a.x},${a.y} L${b.x},${b.y} L${c.x},${c.y} L${d.x},${d.y} Z`;
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const smooth = t => t * t * (3 - 2 * t);
const polyLen = pts => { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return s; };

registerRenderer('iso', () => new IsoSVGRenderer());
export { IsoSVGRenderer };
