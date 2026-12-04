// markers.js — コネクタ矢印頭レジストリと線種（SVG レンダラ用の視覚定義）
// 意味プリセット（dependency/generalization 等）は model.js の EDGE_PRESETS が担い、
// ここは「どう見えるか」だけを定義する。
//
// 形状は +x 方向向き・refX = 先端。fill:
//   'color' = 線色で塗り（実矢印・実菱形）
//   'paper' = キャンバス色で塗り＋線色ストローク（白抜き = 汎化/集約の UML 作法）
//   'none'  = ストロークのみ（開き矢印）

import { SVG_NS } from './renderers/renderer.js';

export const ARROW_HEADS = {
  'arrow':         { d: 'M0,0 L10,5 L0,10 Z', fill: 'color', refX: 9, size: 7.5 },
  'arrow-open':    { d: 'M1,1 L9,5 L1,9', fill: 'none', refX: 8.5, size: 8.5 },
  'triangle':      { d: 'M0,0.6 L10.6,5 L0,9.4 Z', fill: 'color', refX: 10, size: 11 },
  'triangle-open': { d: 'M0.8,1.4 L10,5 L0.8,8.6 Z', fill: 'paper', refX: 9.5, size: 11 },
  'diamond':       { d: 'M0.5,5 L5.5,1.4 L10.5,5 L5.5,8.6 Z', fill: 'color', refX: 10, size: 11 },
  'diamond-open':  { d: 'M0.5,5 L5.5,1.4 L10.5,5 L5.5,8.6 Z', fill: 'paper', refX: 10, size: 11 },
  'circle':        { d: 'M1.2,5 a3.8,3.8 0 1,0 7.6,0 a3.8,3.8 0 1,0 -7.6,0', fill: 'color', refX: 8.6, size: 8.5 },
  'circle-open':   { d: 'M1.2,5 a3.8,3.8 0 1,0 7.6,0 a3.8,3.8 0 1,0 -7.6,0', fill: 'paper', refX: 8.6, size: 8.5 },
  'tee':           { d: 'M4.2,0.5 h2.2 v9 h-2.2 Z', fill: 'color', refX: 6.2, size: 8.5 },
};
export const ARROW_HEAD_NAMES = ['none', ...Object.keys(ARROW_HEADS)];

export const LINE_STYLES = {
  solid:  {},
  dashed: { dash: '7 5' },
  dotted: { dash: '2 4' },
  thick:  { width: 2.6 },
  thin:   { width: 1 },          // §59 Basic モードの線種
  longdash: { dash: '12 5' },
};
export const LINE_STYLE_NAMES = Object.keys(LINE_STYLES);

export function markerId(head, accent) { return `de-mk-${head}${accent ? '-a' : ''}`; }

// defs へ全矢印頭 × (通常 / accent) の <marker> を生成
export function appendMarkerDefs(defs, doc = document) {
  for (const [name, spec] of Object.entries(ARROW_HEADS)) {
    for (const accent of [false, true]) {
      const color = accent ? 'var(--de-accent)' : 'var(--de-line)';
      const m = doc.createElementNS(SVG_NS, 'marker');
      m.setAttribute('id', markerId(name, accent));
      m.setAttribute('viewBox', '0 0 11 10');
      m.setAttribute('refX', spec.refX);
      m.setAttribute('refY', 5);
      m.setAttribute('markerWidth', spec.size);
      m.setAttribute('markerHeight', spec.size);
      m.setAttribute('orient', 'auto-start-reverse');
      const p = doc.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', spec.d);
      p.setAttribute('fill', spec.fill === 'color' ? color : spec.fill === 'paper' ? 'var(--de-fill)' : 'none');
      if (spec.fill !== 'color') {
        p.setAttribute('stroke', color);
        p.setAttribute('stroke-width', 1.2);
        p.setAttribute('stroke-linejoin', 'round');
      }
      m.appendChild(p);
      defs.appendChild(m);
    }
  }
}
