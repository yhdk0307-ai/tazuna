// render_svg.mjs — §149 ブラウザなしで graph JSON から図の絵（SVG）を書き出す
//
// 画面と同じ 2D の描き手（src/renderers/flat_svg.js）を、要素の代役（src/headless_dom.js）の上で動かす。
// 出力は外部を読まない SVG 1 個（色・字の大きさの決まりを <style> に同梱）。HTML にそのまま埋められる。
// 明・暗の両方の色を持ち、埋めた先のページ（端末の設定 / data-theme）に合わせて切り替わる。
//
//   import { renderSvg } from './lib/render_svg.mjs';
//   const svg = renderSvg(json, { view: 'logic_tree' });

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setLayoutEngine, normalizeProject, setNodeFontPx, getNodeFontPx, BASE_NODE_FONT } from '../../src/model.js';
import { layoutGraph } from '../../src/layout_algos.js';
import { createHeadlessDocument } from '../../src/headless_dom.js';
import { FlatSVGRenderer, setFixedInk } from '../../src/renderers/flat_svg.js';

const THEME = fileURLToPath(new URL('../../src/theme.css', import.meta.url));
const SCOPE = 'svg.de-svg';

// theme.css の一番外の決まりを { selector, body } に分ける（@media などの入れ子は使わない）
function topRules(css) {
  const out = []; const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i); if (open < 0) break;
    let depth = 1, j = open + 1;
    for (; j < text.length && depth; j++) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; }
    out.push({ selector: text.slice(i, open).trim(), body: text.slice(open + 1, j - 1).trim() });
    i = j;
  }
  return out;
}
const DRAWN = /^\.de-(node|port|edge|group|plate|note|caption|text|legend|bus|col|fold|expander|link|prov|emph|quiet|faded|proc|seq)[\w-]*/;
let cssCache = null;
function themeCss() {
  if (cssCache) return cssCache;
  const rules = topRules(readFileSync(THEME, 'utf8'));
  const vars = sel => rules.filter(r => r.selector === sel).map(r => r.body.replace(/\s+/g, ' ')).join(' ');
  const light = vars(':root'), dark = vars(':root[data-theme="dark"]');
  let css = `${SCOPE}{${light}}`
    + `@media (prefers-color-scheme: dark){${SCOPE}{${dark}}}`
    + `:root[data-theme="dark"] ${SCOPE}{${dark}}`
    + `:root[data-theme="light"] ${SCOPE}{${light}}`;
  for (const r of rules) {
    if (r.selector.startsWith('@') || r.selector.startsWith(':root')) continue;
    const sels = r.selector.split(',').map(s => s.trim());
    if (!sels.every(s => DRAWN.test(s))) continue;   // 画面の部品（パネルなど）に付く決まりは入れない
    css += `${sels.map(s => `${SCOPE} ${s}`).join(',')}{${r.body.replace(/\s+/g, ' ')}}`;
  }
  cssCache = css.replace(/[<&]/g, '');
  return cssCache;
}

/**
 * @param {object} json  プロジェクト JSON（graph＋diagrams）か、図 1 つの JSON（meta・nodes・edges）
 * @param {{view?: string, pad?: number, title?: string, font?: number, columns?: number|'all', width?: number}} [opt]  view: 図の id（省略＝最初の図）・pad: まわりの余白（既定 16）
 *   font: 箱の名前の字の大きさ px（既定 15）。線の名前（0.70 倍）・2 行目もこれに比例する
 * @returns {string} SVG（<svg …>…</svg>）
 */
export function renderSvg(json, opt = {}) {
  setLayoutEngine(layoutGraph);
  const font = Number.isFinite(opt.font) && opt.font > 0 ? opt.font : BASE_NODE_FONT, fontWas = getNodeFontPx();
  setNodeFontPx(font);   // 箱の大きさを決める計算（normalizeProject）も同じ字の大きさで
  let proj;
  try { proj = normalizeProject(structuredClone(json)); } catch (e) { setNodeFontPx(fontWas); throw e; }
  const d = opt.view ? proj.diagrams.find(x => x.meta?.id === opt.view) : proj.diagrams[0];
  if (!d) throw new Error(opt.view ? `図 ${opt.view} がありません（あるのは ${proj.diagrams.map(x => x.meta?.id).join(', ')}）` : '図がありません');
  if (opt.columns === 'all' || (Number.isInteger(opt.columns) && opt.columns > 0)) d.layout = { ...(d.layout || {}), columns: opt.columns };
  if (Number.isFinite(opt.width) && opt.width > 0) d.layout = { ...(d.layout || {}), width: opt.width };   // §151 工程線の 1 行の数
  const doc = createHeadlessDocument();
  const keep = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS };
  globalThis.document = doc;
  globalThis.getComputedStyle = () => ({ position: 'relative', getPropertyValue: () => '' });
  globalThis.CSS = { escape: s => String(s).replace(/["\\\]]/g, '\\$&') };
  setFixedInk(true);
  try {
    const r = new FlatSVGRenderer();
    r.layerFilter = null;   // 書き出しは全部の層を出す
    r.mount(d, doc.createElement('div'));
    const svg = r.svg, pad = Number.isFinite(opt.pad) ? opt.pad : 16;
    const b = r.stackedBounds(pad);
    // 線の名前の札は箱の外へよけることがある（§149）。札も絵の範囲に入れる
    for (const q of r._placedLabelRects || []) {
      const x2 = Math.max(b.x + b.w, q.x2 + pad), y2 = Math.max(b.y + b.h, q.y2 + pad);
      b.x = Math.min(b.x, q.x1 - pad); b.y = Math.min(b.y, q.y1 - pad); b.w = x2 - b.x; b.h = y2 - b.y;
    }
    for (const k of ['x', 'y', 'w', 'h']) b[k] = Math.round(b[k]);
    svg.removeAttribute('style');
    svg.setAttribute('class', 'de-canvas de-svg');
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`);
    svg.setAttribute('width', b.w); svg.setAttribute('height', b.h);
    svg.setAttribute('role', 'img');
    if (font !== BASE_NODE_FONT) svg.style.setProperty('--de-text-scale', String(+(font / BASE_NODE_FONT).toFixed(4)));
    const title = opt.title ?? d.meta?.title;
    if (title) svg.setAttribute('aria-label', title);
    svg.querySelector('.de-grid')?.remove();
    for (const e of svg.querySelectorAll('.de-comment-badge')) e.remove();
    svg.querySelector('.de-world')?.removeAttribute('transform');
    const style = doc.createElement('style');
    style.textContent = themeCss();
    svg.insertBefore(style, svg.firstChild);
    return svg.outerHTML;
  } finally {
    setFixedInk(false); setNodeFontPx(fontWas);
    for (const k of Object.keys(keep)) { if (keep[k] === undefined) delete globalThis[k]; else globalThis[k] = keep[k]; }
  }
}
