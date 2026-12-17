// flat_svg.js — 2D SVG レンダラ（SysML SAB 風ブロック図）
// 角丸ブロック + ポートマーカー + 直交エッジ + 矢印。エディタのヒットテスト面も提供する。

import { registerRenderer, el, applyNeighbourFocus, applyQuietEdges, captionBadge, commentBadge } from './renderer.js';
import { processLayout, processState } from '../process_line.js';
import { sequenceLayout } from '../sequence.js';
import { groupRect, contentBounds, legendLayout, resolveEndpoint, textWidthPx, labelBoxWidth, expanderReserve, getNodeFontPx, nodeTextScale, labelIconInset, labelPad, clampPadToObstacles, langText } from '../model.js';
import { portPoint, edgePolyline, polylinePath, crossingJumps, polylineMidpoint, wrapText, freeLabelPoint, busbarPorts, autoSide, routeAvoiding, pathHitCount, safeOrthogonal } from '../layout.js';
import { frameParents } from '../layout_algos.js';
import { iconGroup } from '../icons.js';
import { appendMarkerDefs, markerId, LINE_STYLES } from '../markers.js';

const PORT_R = 4.5;         // ポート正方形の半径
// G13: 行高とサブラベルの下限高は「13px 基準で 16px / 40px」という G10 の実測を比として残し、
// 現在のラベル・フォントサイズ（View ▸ 文字サイズ）から毎回引き直す。定数のままだと
// 文字を大きくした瞬間に行が重なり、サブラベルがラベルのアセンダへ食い込む。
const lineH = (px = getNodeFontPx()) => px * (16 / 13);   // ラベル行高
const sublabelMinH = () => 40 * nodeTextScale();          // これ未満の箱ではサブラベルを描かず <title> へ回す（G10）
// 折返し幅の下限（半角 4 文字ぶん）の 1 文字あたり px。フォントと同じ倍率で伸ばす
const wrapCharPx = (px = getNodeFontPx()) => px * (6.8 / 13);
// G15: 箱の高さに 1 行が入りきらないときだけ、その箱のラベル font-px を下げて返す。
// 派生ノードは箱ごと伸びるので常に素通り（＝返り値は現在の font-px そのまま）。
const MIN_FIT_FONT = 10;
const SUBLABEL_RATIO = 0.733;
const SUB_BELOW_RATIO = 0.77;   // §149 layout.node.sub: "below" … 2 行目（sublabel）を名前の下に出すときの字の比（26px なら 20px）
const SUB_LINE_RATIO = 0.78;   // §99 名前の 2 段目以降（英語・コード）の字の比   // theme.css の --de-node-subfont（= --de-node-font × .733）と同値
function fitFontPx(h, showSub) {
  const px = getNodeFontPx();
  // 1 行ぶんの行高 + サブラベル/余白が箱に収まるか。収まらなければ収まる px まで線形に落とす
  const need = lineH(px) + (showSub ? 20 : 8) * nodeTextScale();
  if (need <= h) return px;
  const room = Math.max(0, h - (showSub ? 20 : 8) * nodeTextScale());
  return Math.max(MIN_FIT_FONT, Math.min(px, room / (16 / 13)));
}

// 幅に収まるまで末尾を削って … を付ける（textWidthPx と同じ尺度で測る）
// §52 書式（塗り・線・文字）は**インラインスタイル**で当てる。theme.css の `.de-node-shape { fill: … }` などは
// CSS 宣言なので、SVG の属性（fill= / stroke=）より必ず勝つ＝属性で渡した色は画面に出ていなかった。
// §83 ダークモードの色。データが直に書いた色（#fff の面・#111 の線など）はダークで字や線が背景に溶ける。
// 明るい面は同じ色合いの暗い面へ、暗い線・暗い字は明るい色へ替える（色合いは残す）。字は面との明暗の差も確かめる。
// 色の名前（トークン）は作らない: データは hex のままでよく、どの PC で作った図にも効く。
function parseHex(c) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map(x => x + x).join('') : m[1];
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
}
function relLum(rgb) {
  const f = v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
function rgbToHsl([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? ((g - b) / d + (g < b ? 6 : 0)) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToHex([h, s, l]) {
  const k = n => (n + h * 12) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return '#' + [f(0), f(8), f(4)].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}
export function isDarkTheme() {
  return typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark';
}
// 明るい面（相対輝度 0.5 超）→ 暗い面。白は #1f1f1f 付近、薄い色は同じ色合いの暗い色
export function darkFill(c) {
  const rgb = parseHex(c); if (!rgb || relLum(rgb) <= 0.5) return c;
  const [h, s, l] = rgbToHsl(rgb);
  return hslToHex([h, Math.min(s, 0.45), 0.12 + (1 - l) * 0.6]);
}
// 暗い線・暗い字（ダークの地 #1f1f1f との明暗の差が 3 未満＝相対輝度 0.14 未満）→ 明るい色（色合いは残す）。
// 橙 #c2410c などの見える色はそのまま（色の意味を変えない）
export function darkInk(c) {
  const rgb = parseHex(c); if (!rgb || relLum(rgb) >= 0.14) return c;
  const [h, s, l] = rgbToHsl(rgb);
  return hslToHex([h, Math.min(s, 0.6), 0.88 - l * 0.3]);
}
// §149 書き出した SVG は明・暗の両方で使う。色を塗った箱は塗りを変えないので、中の字も地の明暗で変えない色に固定する
let fixedInk = false;
export function setFixedInk(on) { fixedInk = !!on; }
// 字の色: 書いてあればそれ（ダークでは暗い字を明るく）。無くても面が暗い／明るいなら読める方に替える
function textColorOn(style, dark) {
  let tc = style.textColor;
  if (fixedInk && !dark) {
    const bg = parseHex(style.fill); if (!bg) return tc;
    const lb = relLum(bg), fg = parseHex(tc);
    if (fg && (Math.max(lb, relLum(fg)) + 0.05) / (Math.min(lb, relLum(fg)) + 0.05) >= 3) return tc;
    return lb > 0.35 ? '#1a1a1a' : '#f2f2f2';
  }
  if (tc && dark) tc = darkInk(tc);
  const fill = dark ? darkFill(style.fill) : style.fill;
  const bg = parseHex(fill);
  if (!bg) return tc;
  const lb = relLum(bg), fg = parseHex(tc);
  const contrast = fg ? (Math.max(lb, relLum(fg)) + 0.05) / (Math.min(lb, relLum(fg)) + 0.05) : null;
  if (contrast !== null && contrast >= 3) return tc;
  if (fg || (dark ? lb > 0.35 : lb < 0.25)) return lb > 0.35 ? '#1a1a1a' : '#f2f2f2';
  return tc;   // 字の色が無く、面がテーマと同じ側の明るさ＝テーマの字で読める
}

export function paint(elm, style = {}, { text = false } = {}) {
  if (!elm || !style) return elm;
  const set = (k, v) => { if (v !== undefined && v !== null && v !== '') elm.style.setProperty(k, String(v)); };
  const dark = isDarkTheme();
  if (text) {
    set('fill', textColorOn(style, dark));
    if (style.fontSize) set('font-size', `${style.fontSize}px`);
    if (style.bold) set('font-weight', '700');
  } else {
    set('fill', dark ? darkFill(style.fill) : style.fill); set('stroke', dark ? darkInk(style.stroke) : style.stroke);
    set('stroke-width', style.strokeWidth); set('stroke-dasharray', style.dash); set('opacity', style.opacity);
  }
  return elm;
}

function ellipsize(text, maxW, fontPx = getNodeFontPx()) {
  const s = String(text == null ? '' : text);
  if (textWidthPx(s, fontPx) <= maxW) return s;
  const chars = [...s];
  while (chars.length > 1 && textWidthPx(chars.join('') + '…', fontPx) > maxW) chars.pop();
  return chars.join('') + '…';
}

class FlatSVGRenderer {
  constructor() {
    this.svg = null; this.world = null; this.model = null;
    this.view = { x: 0, y: 0, k: 1 };
    this.selection = null;
    this.preview = null;          // §11.3 提案プレビュー（派生・モデルには入らない）
    this.layerFilter = undefined; // undefined=未決定 / null=全レイヤ / layerId=絞り込み
  }

  mount(model, container) {
    this.container = container;
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    this.svg = el('svg', { class: 'de-canvas', 'data-renderer': 'flat' });
    this.svg.appendChild(this.buildDefs());
    this.gridG = el('g', { class: 'de-grid' });
    this.world = el('g', { class: 'de-world' });
    this.svg.appendChild(this.gridG);
    this.svg.appendChild(this.world);
    container.appendChild(this.svg);
    this.update(model);
    this.fit();
  }

  unmount() { this.svg?.remove(); this.svg = null; this.chipBar?.remove(); this.chipBar = null; }

  buildDefs() {
    const defs = el('defs');
    appendMarkerDefs(defs);
    return defs;
  }

  // ─── ビュー（パン/ズーム） ───
  setView(v) { this.view = { ...this.view, ...v }; this.applyView(); }
  getView() { return { ...this.view }; }
  applyView() {
    const { x, y, k } = this.view;
    this.world.setAttribute('transform', `translate(${x},${y}) scale(${k})`);
    this.stickSequenceHead();
    this.drawGrid();
  }
  // §161 シーケンス図の登場者の行は、下へ送っても画面の上に残す（縦の線の名前が見えなくならない）
  stickSequenceHead() {
    const h = this._seqHead;
    if (!h || !h.isConnected) { this._seqDy = 0; return; }
    const { y, k } = this.view, top = this._seq.boxes[0]?.rect.y ?? 0;
    const dy = Math.max(0, Math.min(-y / k + 6 / k - top, this._seq.bounds.h - (this._seq.boxes[0]?.rect.h ?? 0)));
    this._seqDy = dy;
    h.setAttribute('transform', dy > 0 ? `translate(0,${Math.round(dy * 100) / 100})` : '');
    if (!(dy > 0)) h.removeAttribute('transform');
    h.classList.toggle('de-stuck', dy > 0);
  }
  fit() {
    const b = this.stackedBounds(0);
    const rect = this.container.getBoundingClientRect();
    // §92 浮かぶパネルが重なる分は、空いている幅に収める
    const ins = this.fitInsets?.() || { left: 0, right: 0 }, W = Math.max(80, rect.width - ins.left - ins.right);
    const k = Math.min(W / b.w, rect.height / b.h, 1.6);
    this.view = {
      k,
      x: ins.left + (W - b.w * k) / 2 - b.x * k,
      y: (rect.height - b.h * k) / 2 - b.y * k,
    };
    this.applyView();
  }
  toLogical(clientX, clientY) {
    const r = this.svg.getBoundingClientRect();
    return {
      x: (clientX - r.left - this.view.x) / this.view.k,
      y: (clientY - r.top - this.view.y) / this.view.k,
    };
  }

  drawGrid() {
    this.gridG.textContent = '';
    const g = this.model?.meta.grid;
    if (!g || this.view.k * g < 7) return;
    const r = this.container.getBoundingClientRect();
    const { x, y, k } = this.view;
    const step = g * k;
    for (let px = ((x % step) + step) % step; px < r.width; px += step)
      this.gridG.appendChild(el('line', { class: 'de-grid-line', x1: px, y1: 0, x2: px, y2: r.height }));
    for (let py = ((y % step) + step) % step; py < r.height; py += step)
      this.gridG.appendChild(el('line', { class: 'de-grid-line', x1: 0, y1: py, x2: r.width, y2: py }));
  }

  // ─── レイヤフィルタ（多層図の flat 表示） ───
  // iso/3D 向けに同一座標空間へ積層した図は flat では箱が重なる。座標は変えず（編集・保存に影響ゼロ）、
  // レイヤ単位で絞り込むチップを表示する。重なりを検出したら既定で最下層に絞る。
  layerOf(ref) {
    const n = this.model.nodes.find(n => n.id === String(ref).split(':')[0]);
    return n ? (n.layer || 'base') : null;
  }
  nodeVisible(n) { return !this.layerFilter || (n.layer || 'base') === this.layerFilter; }
  groupVisible(g) { return !this.layerFilter || !g.layer || g.layer === this.layerFilter; }
  edgeVisibility(e) {
    if (!this.layerFilter) return 'show';
    const a = this.layerOf(e.from) === this.layerFilter, b = this.layerOf(e.to) === this.layerFilter;
    return a && b ? 'show' : (a || b ? 'dim' : 'hidden');
  }
  // 全レイヤ表示は「重ねる」のではなく標高順に上下へ段積み（バンド化）して重なりを解消する。
  // これは flat レンダリング時の Y オフセットのみ（モデル座標は不変＝編集・保存に影響なし）。
  // 各レイヤの実占有高に合わせてタイトに積む（間隔 = GAP のみ）。
  layerExtentY(layerId) {
    const ys = [], ye = [];
    for (const n of this.model.nodes) if ((n.layer || 'base') === layerId) { ys.push(n.y); ye.push(n.y + (n.collapsed ? 28 : n.h)); }
    for (const g of this.model.groups) if (g.layer === layerId) { const r = groupRect(this.model, g); ys.push(r.y); ye.push(r.y + r.h); }
    return ys.length ? { top: Math.min(...ys), bot: Math.max(...ye) } : null;
  }
  computeLayerDy() {
    this.layerDy = new Map();
    const layers = this.model.layers || [];
    if (this.layerFilter || layers.length < 2) return; // 絞込中 or 単層は段積みしない
    if (!this.hasCrossLayerOverlap(this.model)) return; // 重ならない図は素直に全表示
    const GAP = 46; // レイヤ間の隙間（論理px・タイト）
    let acc = 0;
    for (const l of [...layers].sort((a, c) => (a.z || 0) - (c.z || 0))) {
      const ext = this.layerExtentY(l.id);
      if (!ext) { this.layerDy.set(l.id, acc); continue; }
      this.layerDy.set(l.id, acc - ext.top); // このレイヤの上端を acc に揃える
      acc += (ext.bot - ext.top) + GAP;
    }
  }
  dyOf(layerId) { return this.layerDy?.get(layerId || 'base') || 0; }
  // §10 レイヤをまたぐ container 枠（全体を囲うルート枠）は、段積み後のメンバー位置を包む矩形にする。
  // 素の groupRect はモデル座標（＝段積み前）なので、そのままでは下の段を囲えない。
  // 自身に layer を持つ枠・明示矩形の枠・1 レイヤに収まる枠は従来どおり（null を返す）。
  spanRect(group) {
    if (group.kind !== 'container' || group.layer || !this.layerDy?.size) return null;
    if ([group.x, group.y, group.w, group.h].every(v => typeof v === 'number')) return null;
    const members = (group.members || [])
      .map(id => this.model.nodes.find(n => n.id === id))
      .filter(n => n && this.nodeVisible(n));
    if (members.length < 2) return null;
    if (new Set(members.map(n => n.layer || 'base')).size < 2) return null;
    const pad = typeof group.pad === 'number' && group.pad >= 0 ? group.pad : 24;
    const ys = members.map(n => n.y + this.dyOf(n.layer));
    const x1 = Math.min(...members.map(n => n.x)), x2 = Math.max(...members.map(n => n.x + n.w));
    const y1 = Math.min(...ys), y2 = Math.max(...members.map(n => n.y + n.h + this.dyOf(n.layer)));
    // §37 groupRect と同じ規律: メンバーでない箱（段積み後の座標で判定）に pad が重ならないよう、
    // 重なりが起きる辺だけを詰める（rawGroupRect と同じ clampPadToObstacles を共有）。
    const memberIds = new Set(group.members);
    const obstacles = this.model.nodes
      .filter(n => !memberIds.has(n.id) && this.nodeVisible(n))
      .map(n => ({ x: n.x, y: n.y + this.dyOf(n.layer), w: n.w, h: n.h }));
    const pads = clampPadToObstacles({ x1, y1, x2, y2 }, { left: pad, right: pad, top: pad + 14, bottom: pad }, obstacles);
    return { x: x1 - pads.left, y: y1 - pads.top, w: x2 - x1 + pads.left + pads.right, h: y2 - y1 + pads.top + pads.bottom };
  }
  // 描画・当たり判定・境界計算で必ず同じ矩形を使う（G6 の「描画と判定は 1 本」則）
  rectOf(group) { return this.spanRect(group) || groupRect(this.model, group); }
  stackedBounds(pad = 40, { legend = true } = {}) {
    if (this._proc) { const b = this._proc.bounds; return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 }; }   // §151
    if (this._seq) { const b = this._seq.bounds; return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 }; }   // §152
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    const add = (x, y, w, h, dy) => { x1 = Math.min(x1, x); y1 = Math.min(y1, y + dy); x2 = Math.max(x2, x + w); y2 = Math.max(y2, y + h + dy); };
    for (const n of this.model.nodes) if (this.nodeVisible(n)) add(n.x, n.y, n.w, n.collapsed ? 28 : n.h, this.dyOf(n.layer));
    for (const g of this.model.groups) if (this.groupVisible(g)) { const r = this.rectOf(g); add(r.x, r.y, r.w, r.h, this.dyOf(g.layer)); }
    // §32.9 バスバーのポートは帯の外周（箱の外）に立つので、フレーム的な枠グループが無い図では
    // 箱だけの bbox から外れ、Fit で画面外へ切れる（実測: 層2の合成データで再現。x=-60 の点が
    // pad=0 の Fit で見切れていた）。ポートも bbox に含めて Fit がそれごと収まるようにする。
    if (!this.layerFilter) {
      const ports = busbarPorts(this.model);
      const M = 8; // 印の半径ぶんの余白（renderBusPorts の R_OUTER と揃える）
      if (ports) for (const [layerId, p] of ports) add(p.x - M, p.y - M, M * 2, M * 2, this.dyOf(layerId));
    }
    if (!isFinite(x1)) return contentBounds(this.model, pad);
    // §65 凡例は図の右端の外に立つので、Fit と画像の書き出しに含める
    const lg = legend ? this.legendBox({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }) : null;
    if (lg) { x2 = Math.max(x2, lg.x + lg.w); y2 = Math.max(y2, lg.y + lg.h); }
    return { x: x1 - pad, y: y1 - pad, w: (x2 - x1) + pad * 2, h: (y2 - y1) + pad * 2 };
  }

  // §65 凡例の位置。content を省くと凡例抜きの外接矩形から求める
  legendBox(content) {
    const rows = this.model?.__legend;
    if (!rows?.length) return null;
    if (!content) { const b = this.stackedBounds(0, { legend: false }); content = b; }
    return legendLayout(rows, content);
  }

  renderLegend() {
    const lg = this.legendBox();
    if (!lg) return null;
    const g = el('g', { 'data-kind': 'legend', class: 'de-legend' });
    g.appendChild(el('rect', { x: lg.x, y: lg.y, width: lg.w, height: lg.h, rx: 6, class: 'de-legend-frame',
      fill: 'var(--de-paper)', stroke: 'var(--de-line)' }));
    const t = el('text', { x: lg.title.x, y: lg.title.y, class: 'de-node-label de-legend-title' }, '凡例');
    t.style.fontWeight = '700';
    g.appendChild(t);
    for (const r of lg.rows) {
      const row = el('g', { 'data-tag': r.tag });
      row.appendChild(paint(el('rect', { x: r.swatch.x, y: r.swatch.y, width: r.swatch.w, height: r.swatch.h, rx: 3,
        class: 'de-node-shape' + (r.style.accent ? ' accent' : '') }), r.style));
      const tx = el('text', { x: r.text.x, y: r.text.y, class: 'de-node-label' }, r.label);
      tx.style.fontWeight = '400';   // 太字は表で bold を指定した行だけ（paint が 700 にする）
      paint(tx, r.style, { text: true });
      row.appendChild(tx); g.appendChild(row);
    }
    return g;
  }

  // レイヤ間で箱が重なるか（＝段積みが要るか）の検出にのみ使う。既定表示は常に全レイヤ。
  hasCrossLayerOverlap(model) {
    if ((model.layers?.length || 0) < 2) return false;
    const ns = model.nodes;
    for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
      const a = ns[i], b = ns[j];
      if ((a.layer || 'base') === (b.layer || 'base')) continue;
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)
        return true;
    }
    return false;
  }
  // レイヤナビ: 既定は全レイヤ（プレートクリックで単層へ）。単層表示中は「戻る」を出す。
  renderLayerChips() {
    this.chipBar?.remove(); this.chipBar = null;
    const layers = this.model.layers || [];
    if (layers.length < 2) return;
    const bar = document.createElement('div');
    bar.dataset.role = 'layer-nav';
    bar.style.cssText = 'position:absolute;top:8px;left:8px;z-index:5;display:flex;gap:8px;align-items:center;';
    if (this.layerFilter) {
      const back = document.createElement('button');
      back.dataset.role = 'layer-back';
      back.textContent = '← 全レイヤ';
      back.style.cssText = 'font:600 12px var(--de-font);padding:5px 12px;border-radius:6px;cursor:pointer;background:var(--de-ink);color:var(--de-bg);border:1px solid var(--de-ink);';
      back.addEventListener('pointerdown', ev => ev.stopPropagation());
      back.addEventListener('click', ev => { ev.stopPropagation(); this.layerFilter = null; this.update(this.model); this.fit(); });
      bar.appendChild(back);
      const cur = layers.find(l => l.id === this.layerFilter);
      const tag = document.createElement('span');
      tag.style.cssText = 'font:600 12px var(--de-font);color:var(--de-soft);';
      tag.textContent = cur?.label || this.layerFilter;
      bar.appendChild(tag);
    }
    if (bar.childNodes.length) { this.container.appendChild(bar); this.chipBar = bar; }
  }

  // プレート（platform グループ）クリックで、そのレイヤ単層ページへ遷移
  enterLayer(groupId) {
    const g = this.model.groups.find(g => g.id === groupId);
    if (!g?.layer) return false;
    this.layerFilter = g.layer;
    this.update(this.model);
    this.fit();
    return true;
  }

  // ─── 描画 ───
  update(model) {
    const diagramChanged = this.model?.meta?.id !== model.meta.id;
    this.model = model;
    if (this.layerFilter === undefined || diagramChanged) this.layerFilter = null; // 既定は常に全レイヤ
    this.computeLayerDy();
    this.world.textContent = '';
    const layerOrder = new Map(model.layers.map(l => [l.id, l.z]));
    // ラベルどうしの重なり回避（§32.8）用: この update() の間に置いたラベルの矩形を溜めていく。
    // model.edges の並び順で先勝ち——決定的（乱数・タイミング依存なし）。
    this._placedLabelRects = [];
    // §34（2026-09-21・可読性①）: リフトエッジのラベル探索アンカーをどちらの端に寄せるかを
    // 決めるための「各ノードに何本のリフトエッジが刺さっているか」。layer 数・名前を一切
    // 見ない汎用の集計（labelAnchorT 参照）。
    this._liftShare = new Map();
    for (const e of model.edges) {
      if (!e.__lifted) continue;
      for (const ref of [e.from, e.to]) {
        const id = String(ref).split(':')[0];
        this._liftShare.set(id, (this._liftShare.get(id) || 0) + 1);
      }
    }
    // §151 工程線（layout.algorithm: "process"）: 箱と線の代わりに、ドットと線の道を描く
    this._proc = model.layout?.algorithm === 'process' ? this.layoutProcess(model) : null;
    if (this._proc) {
      this.world.appendChild(this.renderProcess(this._proc));
      this.applySelection();
      this.drawGrid();
      this.afterUpdate?.();
      return;
    }
    // §152 シーケンス図（layout.algorithm: "sequence"）: 登場者・縦の線・矢印・場面の枠を計算で置く
    this._seq = model.layout?.algorithm === 'sequence' ? this.layoutSequence(model) : null;
    if (this._seq) {
      this.world.appendChild(this.renderSequence(this._seq));
      this.stickSequenceHead();
      this.applySelection();
      this.drawGrid();
      this.afterUpdate?.();
      return;
    }
    // groups → edges → nodes の順で重ねる（レイヤフィルタ適用）
    // §155 中に枠を持つ枠を先に描く（外の枠の地が、中の枠の線と見出しを隠さない）。入れ子の無い図は宣言の順のまま
    const frameDepth = (() => { const par = frameParents(model.groups.filter(g => g.kind === 'container')); return g => { let d = 0; for (let p = par.get(g.id); p != null && d < 100; p = par.get(p)) d++; return d; }; })();
    const groupsInOrder = model.groups.map((g, i) => ({ g, i, d: g.kind === 'container' ? frameDepth(g) : 0 })).sort((a, b) => a.d - b.d || a.i - b.i).map(x => x.g);
    for (const g of groupsInOrder) if (this.groupVisible(g)) this.world.appendChild(this.renderGroup(g));
    this._frameMerge = this.frameEdgeMerge(model);
    // §154 線の交わりを飛び越す: 見えている直交の線の通り道を集め、十字に交わる所を先に求める
    this._jumps = null;
    if (model.layout?.jumps !== false) {
      const lines = [];
      for (const e of model.edges) {
        if (this._frameMerge.get(e.id) === null || this.edgeVisibility(e) === 'hidden') continue;
        if (!this.layerDy?.size && e.kind && e.kind !== 'orthogonal') continue;
        const pts = this.edgePoints(e);
        if (pts && pts.length > 2 || (pts && pts.length === 2 && (pts[0].x === pts[1].x || pts[0].y === pts[1].y))) lines.push({ id: e.id, pts, from: e.from, to: e.to });
      }
      this._jumps = crossingJumps(lines);
    }
    // §163 メモのスライドの枠（id: slide・白い下敷き）は線より先に描く（つなぐ線が枠の下に隠れない）
    const backdrop = model.nodes.find(n => n.id === 'slide' && this.nodeVisible(n));
    if (backdrop) this.world.appendChild(this.renderNode(backdrop));
    for (const e of model.edges) {
      if (this._frameMerge.get(e.id) === null) continue;   // §111 枠から 1 本にまとめた残り
      const vis = this.edgeVisibility(e);
      if (vis === 'hidden') continue;
      const p = this.renderEdge(e);
      if (p) { if (vis === 'dim') p.setAttribute('opacity', '0.25'); this.world.appendChild(p); }
    }
    // §32.9 バスバーのポートの印。単層に絞り込み中（layerFilter）は、そもそも帯をまたぐ線を
    // 表示していないのでポートも出さない（線が無いのに点だけ残る方が混乱する）。
    if (!this.layerFilter) for (const p of this.renderBusPorts()) this.world.appendChild(p);
    const nodes = [...model.nodes].filter(n => this.nodeVisible(n))
      .sort((a, b) => (layerOrder.get(a.layer) || 0) - (layerOrder.get(b.layer) || 0));
    for (const n of nodes) {
      if (n === backdrop) continue;
      const g = this.renderNode(n);
      if (n.rotate) {   // §163 回転（度）。箱のまん中を軸に、絵だけを回す（x・y・w・h は回す前のまま）
        const hh = n.collapsed ? 28 : n.h;
        g.setAttribute('transform', `${g.getAttribute('transform') || ''} rotate(${Number(n.rotate) || 0} ${n.x + n.w / 2} ${n.y + hh / 2})`.trim());
      }
      this.world.appendChild(g);
    }
    const legend = this.renderLegend();   // §65 図に出ている tag の凡例（右端）
    if (legend) this.world.appendChild(legend);
    this.renderLayerChips();
    if (model.meta.caption) {
      const b = this.stackedBounds(40);
      this.world.appendChild(captionBadge(model.meta.caption, b.x + b.w / 2, b.y + b.h + 8));
    }
    this.applySelection();
    this.applyFocusHits();
    this.applyPreview();
    this.drawGrid();
    this.afterUpdate?.();   // §53 エディタが描き直しのたびに足すもの（サイズ変更ハンドル）。world は毎回空になる
  }

  // ─── §11.3 提案プレビュー（派生・保存しない・履歴も積まない） ───
  // preview = { nodes:[viewNodeId], edges:[viewEdgeId],
  //             ghostNodes:[{id,label,x,y,w,h}], ghostEdges:[{id,label,a,b}] }
  // a/b は {x,y,w,h,layer}（layer は段積み dy の解決に使う。ゴーストは layer なし＝dy 0）。
  // update() のたびに張り直す＝モデルには一切触れない（projectToJSON はバイト安定のまま）。
  setPreview(preview) { this.preview = preview || null; this.applyPreview(); }

  applyPreview() {
    this.world.querySelector('#de-preview')?.remove();
    for (const e of this.world.querySelectorAll('.de-preview-hit')) e.classList.remove('de-preview-hit');
    const p = this.preview;
    if (!p) return;
    for (const id of p.edges || []) {
      const g = this.world.querySelector(`[data-kind="edge"][data-id="${CSS.escape(String(id))}"]`);
      (g?.classList.contains('de-edge') ? g : g?.querySelector('.de-edge'))?.classList.add('de-preview-hit');
    }
    const rings = (p.nodes || []).map(id => this.model?.nodes.find(n => n.id === id)).filter(n => n && this.nodeVisible(n));
    if (!rings.length && !(p.ghostNodes || []).length && !(p.ghostEdges || []).length) return;
    const layer = el('g', { id: 'de-preview', class: 'de-ghost-layer', 'pointer-events': 'none' });
    // リングは「箱の外側の枠」として別要素で描く。ノード本体の stroke を書き換える方式だと
    // 塗りも枠も持たない type（pictogram 等）に何も出ない＝影響範囲が伝わらない。
    for (const n of rings) {
      layer.appendChild(el('rect', {
        class: 'de-preview-ring de-preview-hit', 'data-ring': n.id, rx: 6,
        x: n.x - 5, y: n.y + this.dyOf(n.layer) - 5, width: n.w + 10, height: (n.collapsed ? 28 : n.h) + 10,
      }));
    }
    const ctr = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 + this.dyOf(r.layer) });
    for (const ge of p.ghostEdges || []) {
      if (!ge.a || !ge.b) continue;
      const a = ctr(ge.a), b = ctr(ge.b);
      layer.appendChild(el('line', { class: 'de-ghost-edge', x1: a.x, y1: a.y, x2: b.x, y2: b.y }));
      if (ge.label) layer.appendChild(el('text', { class: 'de-ghost-label', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 4, 'text-anchor': 'middle' }, ge.label));
    }
    for (const gn of p.ghostNodes || []) {
      // ゴーストも段積み dy を受ける。ここを忘れると「点線が親から伸びているのに箱だけ別の帯にいる」
      // （全レイヤ表示では各レイヤが縦にバンド化されるため）。
      const gy = gn.y + this.dyOf(gn.layer);
      const g = el('g', { class: 'de-ghost-node', 'data-ghost': gn.id });
      g.appendChild(el('rect', { class: 'de-ghost-shape', x: gn.x, y: gy, width: gn.w, height: gn.h, rx: 4 }));
      g.appendChild(el('text', { class: 'de-ghost-label', x: gn.x + gn.w / 2, y: gy + gn.h / 2 + 4, 'text-anchor': 'middle' }, gn.label));
      layer.appendChild(g);
    }
    this.world.appendChild(layer);
  }

  renderGroup(group) {
    const r = this.rectOf(group);
    const g = el('g', { 'data-kind': 'group', 'data-id': group.id });
    const dy = this.dyOf(group.layer);
    if (dy) g.setAttribute('transform', `translate(0 ${dy})`);
    const style = group.style || {};
    g.appendChild(el('rect', {
      class: 'de-group-shape', x: r.x, y: r.y, width: r.w, height: r.h, rx: 4,
      fill: style.fill, stroke: style.stroke,
      'stroke-dasharray': style.dash ?? (group.kind === 'container' ? null : '6 4'),
      opacity: style.opacity,
    }));
    if (group.label) g.appendChild(el('text', { class: 'de-group-label', x: r.x + 12, y: r.y + 29 }, langText(group.label)));   // §111 22px
    this.appendGroupExpander(g, group, r);
    return g;
  }

  // §7.4 入れ子コンテナの ▾ トグル: 展開してコンテナ化したノード（select.expanded に居るノード）は
  // 箱として描かれないため、閉じる操作の受け口を枠の右上に置く。ヒットテストは node.__childCount の
  // ▸/▾ と同じ kind:'expander' を返し、id は「元のノード id」＝ editor.toggleExpanded がそのまま使える。
  groupExpanderRect(group) {
    if (!group.__expanded || !group.__childCount || !group.__nodeId) return null;
    const r = this.rectOf(group);
    const w = 13 + String(group.__childCount).length * 6;
    return { x: r.x + r.w - w - 6, y: r.y + 4, w, h: 14 };
  }

  appendGroupExpander(g, group, _rect) {
    const r = this.groupExpanderRect(group);
    if (!r) return;
    const eg = el('g', { 'data-kind': 'expander', 'data-id': group.__nodeId, cursor: 'pointer' });
    eg.appendChild(el('rect', {
      x: r.x, y: r.y, width: r.w, height: r.h, rx: 3,
      fill: 'var(--de-paper)', stroke: 'var(--de-soft)', 'stroke-width': 0.8,
    }));
    eg.appendChild(el('text', {
      x: r.x + r.w / 2, y: r.y + r.h - 3.5, 'text-anchor': 'middle',
      fill: 'var(--de-soft)', 'font-size': 9, 'font-weight': 700, 'font-family': 'var(--de-font)',
    }, `▾${group.__childCount}`));
    g.appendChild(eg);
  }

  // 表示用ポリライン: 段積み時は端点にレイヤ dy を適用。
  // 別レイヤは「縦→横」の L 字＝対象へは必ず水平に入る（矢印が横向きになる）。
  // §111 帯の枠（band: top / left / right / bottom）の箱から枠の外への線は、枠の縁から 1 本で出す（入る線も同じ）。
  // 枠の中の 1 つの箱から出ていると「その箱だけが入る」と読めるため。データ（edges）は変えず、描くときだけ。
  // 返す Map: 線の id → { from: 枠|null, to: 枠|null }（枠の縁でつなぐ代表の線）／ null（代表にまとめて描かない線）
  frameEdgeMerge(model) {
    const out = new Map();
    if (model.layout?.groupBlocks !== true) return out;
    const owner = new Map();
    for (const g of model.groups || []) {
      if (!g.band || g.band === 'center') continue;
      for (const m of g.members || []) if (!owner.has(m)) owner.set(m, g);
    }
    if (!owner.size) return out;
    const seen = new Set();
    for (const e of model.edges) {
      if (e.waypoints?.length) continue;
      const a = String(e.from).split(':')[0], b = String(e.to).split(':')[0];
      const ga = owner.get(a) || null, gb = owner.get(b) || null;
      if (ga === gb) continue;   // 同じ枠の中どうし・どちらも枠の外
      const key = `${ga ? 'g:' + ga.id : a}\u0000${gb ? 'g:' + gb.id : b}`;
      if (seen.has(key)) { out.set(e.id, null); continue; }
      seen.add(key); out.set(e.id, { from: ga, to: gb });
    }
    return out;
  }

  frameEdgePoints(edge, fm) {
    const box = ref => resolveEndpoint(this.model, ref)?.node;
    const A = fm.from ? this.rectOf(fm.from) : box(edge.from), B = fm.to ? this.rectOf(fm.to) : box(edge.to);
    if (!A || !B) return edgePolyline(this.model, edge);
    const c = n => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
    // 相手の中心に向いた辺へ。辺の上の位置は相手の中心にそろえる（真っすぐ入る）
    // 辺は「離れている向き」で選ぶ（縦長の中央の箱へは、中心どうしの向きだと枠の下の辺が選ばれて回り込んだ）
    const sideOf = (N, O) => O.x >= N.x + N.w ? 'right' : O.x + O.w <= N.x ? 'left'
      : O.y >= N.y + N.h ? 'bottom' : O.y + O.h <= N.y ? 'top' : autoSide(N, c(O));
    const end = (N, O) => {
      const side = sideOf(N, O), horiz = side === 'left' || side === 'right';
      const t = horiz ? (c(O).y - N.y) / N.h : (c(O).x - N.x) / N.w;
      return { ...portPoint(N, { side, offset: Math.min(.85, Math.max(.15, t)) }), node: N };
    };
    const a = end(A, B), b = end(B, A);
    // 2 つの端が向かい合い、幅の重なる所があれば 1 本の直線にする
    if ((a.side === 'left' || a.side === 'right') && (b.side === 'left' || b.side === 'right')) {
      const y1 = Math.max(A.y, B.y) + 8, y2 = Math.min(A.y + A.h, B.y + B.h) - 8;
      if (y1 <= y2) { const y = Math.min(y2, Math.max(y1, (a.y + b.y) / 2)); a.y = y; b.y = y; }
    } else if ((a.side === 'top' || a.side === 'bottom') && (b.side === 'top' || b.side === 'bottom')) {
      const x1 = Math.max(A.x, B.x) + 8, x2 = Math.min(A.x + A.w, B.x + B.w) - 8;
      if (x1 <= x2) { const x = Math.min(x2, Math.max(x1, (a.x + b.x) / 2)); a.x = x; b.x = x; }
    }
    return safeOrthogonal(a, b);
  }

  edgePoints(edge) {
    const fm = this._frameMerge?.get(edge.id);
    if (fm) return this.frameEdgePoints(edge, fm);
    const base = edgePolyline(this.model, edge);
    if (!base) return null;
    if (!this.layerDy?.size || (edge.waypoints && edge.waypoints.length)) return base;
    const dyF = this.dyOf(this.layerOf(edge.from)), dyT = this.dyOf(this.layerOf(edge.to));
    if (dyF === dyT) return base.map(p => ({ x: p.x, y: p.y + dyF })); // 同一レイヤは通常ルート＋一律 dy
    // 別レイヤ: 対象ノードの中心 x へ縦に降り、対象の左右辺へ水平に入る
    const tn = this.model.nodes.find(n => n.id === String(edge.to).split(':')[0]);
    const fn = this.model.nodes.find(n => n.id === String(edge.from).split(':')[0]);
    if (!tn || !fn) return base.map(p => ({ x: p.x, y: p.y + dyF }));
    const fcx = fn.x + fn.w / 2, tcx = tn.x + tn.w / 2;
    const ay = fn.y + (dyT > dyF ? fn.h : 0) + dyF; // 上端→下端側から出る（相手の方向へ）
    const bcy = tn.y + tn.h / 2 + dyT;
    const enterLeft = fcx <= tcx;
    const bx = enterLeft ? tn.x : tn.x + tn.w; // 相手の左辺 or 右辺へ水平に入る
    const cross = [{ x: fcx, y: ay }, { x: fcx, y: bcy }, { x: bx, y: bcy }];
    // §23.4（2026-09-21 拡張）: 「相手の中心 x（fcx→tcx の列）を経由して相手の左右辺へ入る」
    // 式は、fn が tn の x 範囲の内側寄りにあると（fcx が tn.x〜tn.x+tn.w に入る配置）、
    // 水平区間が境界へ抜ける前に tn の内側を通ってしまう（実測: 層 2 の合成データ・
    // `tools/diagram_engine/scratchpad/adversarial_crossband.json` で depth 80px 相当を再現
    // ——ある実リポジトリの実データはどの図も layerDy を発火させないため、この式は その実リポジトリだけを見ていたら
    // 一度も検証できなかった）。自分の2端点を実際に貫通しないかここで確かめ、貫通するときだけ
    // 同じ回避ルータへフォールバックする（貫通しない大多数はこの専用形のまま＝見た目を変えない）。
    const fRect = { x1: fn.x, y1: fn.y + dyF, x2: fn.x + fn.w, y2: fn.y + fn.h + dyF };
    const tRect = { x1: tn.x, y1: tn.y + dyT, x2: tn.x + tn.w, y2: tn.y + tn.h + dyT };
    if (pathHitCount(cross, [fRect, tRect]) === 0) return cross;
    const aSide = autoSide({ x: fn.x, y: fn.y + dyF, w: fn.w, h: fn.h }, { x: tcx, y: bcy });
    const bSide = autoSide({ x: tn.x, y: tn.y + dyT, w: tn.w, h: tn.h }, { x: fcx, y: ay });
    const aPt = { ...portPoint({ x: fn.x, y: fn.y + dyF, w: fn.w, h: fn.h }, { side: aSide, offset: 0.5 }), side: aSide };
    const bPt = { ...portPoint({ x: tn.x, y: tn.y + dyT, w: tn.w, h: tn.h }, { side: bSide, offset: 0.5 }), side: bSide };
    return routeAvoiding(aPt, bPt, [fRect, tRect]);
  }

  // ラベルを避けるべき矩形（端点も含めた全ノード。エッジはノードより先に描かれるので覆われると消える）。
  // 段積み中はレンダリング Y オフセットを効かせる（edgePoints が返す座標系に合わせる）。
  labelObstacles() {
    const out = [];
    for (const n of this.model.nodes) {
      if (!this.nodeVisible(n)) continue;
      const dy = this.dyOf(n.layer), h = n.collapsed ? 28 : n.h;
      out.push({ x1: n.x, y1: n.y + dy, x2: n.x + n.w, y2: n.y + dy + h });
    }
    return out;
  }

  // §34（2026-09-21・可読性①）: ラベルがバスバーのポートの印（renderBusPorts）に重ならないための
  // 障害物矩形。実測（overview_auto flat）でラベルをブロック付近へ寄せた結果、リフトエッジの
  // 出口付近に置かれた印とラベルが 1 件重なった（`lift~references~~scope/rules~~scope/app` の
  // ラベルが PUBLISH 帯のポートの丸に重なっていた）——ラベル位置を変える前は各エッジの経路が
  // てんでばらばらでポート付近に来ることが少なく、気づかれていなかった。印の半径（R_OUTER=6）＋
  // ティック長（TICK=9）を包む正方形を障害物にする。renderBusPorts と同じ定数を使う。
  portObstacles() {
    const ports = busbarPorts(this.model);
    if (!ports) return [];
    const M = 9 + 4; // TICK + 余白
    const out = [];
    for (const [layerId, p] of ports) {
      const dy = this.dyOf(layerId);
      out.push({ x1: p.x - M, y1: p.y + dy - M, x2: p.x + M, y2: p.y + dy + M });
    }
    return out;
  }

  // §32.9 バスバーのポートの印。ユーザー提案「各プレートごとに入出力ポートを設け…」の
  // 「ポート」を実際に描く（§32 初版は経路の集約だけで、点そのものは描いていなかった）。
  // §23.5（生成図に色を使わない）を守り、形と線だけで表す: 二重丸（外周のリング＋中心の点）＋
  // 帯の内側へ向く短いティック。busbarPorts() は「帯ごとに 1 個の共有ポート」しか返さない
  // （§32 設計判断3）ので、丸は常に 1 つ——入口と出口を分けていないことが、点の数そのもので分かる。
  // 層の数・名前には一切依存しない（busbarPorts が返す Map のキー＝実際に使われた帯の id を
  // そのまま回すだけ。2 層でも 5 層でも同じ描画関数で成り立つ——verification/busbar.test.mjs で確認）。
  renderBusPorts() {
    const ports = busbarPorts(this.model);
    if (!ports) return [];
    // side は layout.js の OUT と同じ語彙（「ポート自身のスタブが伸びる向き」＝帯側）。
    const OUT = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
    const R_OUTER = 6, R_INNER = 2, TICK = 9;
    const out = [];
    for (const [layerId, p] of ports) {
      const dy = this.dyOf(layerId);
      const cx = p.x, cy = p.y + dy;
      const d = OUT[p.side] || { x: 0, y: 0 };
      const g = el('g', { class: 'de-bus-port', 'data-kind': 'busport', 'data-layer': layerId });
      g.appendChild(el('line', {
        class: 'de-bus-port-tick', x1: cx, y1: cy, x2: cx + d.x * TICK, y2: cy + d.y * TICK,
      }));
      g.appendChild(el('circle', { class: 'de-bus-port-ring', cx, cy, r: R_OUTER }));
      g.appendChild(el('circle', { class: 'de-bus-port-dot', cx, cy, r: R_INNER }));
      const t = el('title', {}, `busbar port — ${layerId}`);
      g.appendChild(t);
      out.push(g);
    }
    return out;
  }

  // §34（2026-09-21・可読性①）: リフトエッジのラベルをどちらの端（出元/受取先）寄りに探すか。
  // ユーザー報告: バスバー導入（§32）で幹をまたぐ線が経路の大部分（スパイン区間）を共有する
  // ようになった結果、ラベルの「空いている場所」探索が毎回スパイン付近に収束し、ラベルが
  // 左の縦線の上に縦一列で乱立していた（重なりは §32.8 で 0 にしたが、どの線のラベルか
  // 分からないままだった）。ユーザー指定の直し方は「出元か受取先のブロック付近に置く」。
  // ⚠ これはバスバーだけの現象ではない——幹線（trunk・§23.3）に乗る fan-in/fan-out も
  // 同じ理由で経路の大部分を共有するので、同じ規則を __lifted 全般に適用する（実データでは
  // trunk 単独の辺が overview_auto に残っていないため busbar 経由でしか実測できていないが、
  // 「経路を共有する線ほど中点に寄せると衝突する」という原理は trunk にも同型に効くはず）。
  //
  // 実測（overview_auto・busbar に乗る fan-out 群）: rules→site/app/tool_a/tool_x/
  // skills/docs はどれも「出元 rules」を共有する fan-out（rules 側の共有本数 6、相手側は
  // 1〜2）。中点固定のままだと「共有が少ない側＝相手（受取先）」が本来空いているのに、
  // 中点はスパイン寄り（rules 側に近い）に落ちやすく、6 本のラベルが rules 付近に集まっていた。
  // 一方 host_private 側は逆（app/ls/tool_a/tool_x → host_private の fan-in、
  // host_private 側の共有本数の方が大きい）。固定で「常に受取先」「常に出元」のどちらかに
  // 決め打つと、fan-in が優勢な図では今度は受取先に集まってしまう（ある実リポジトリの host_private が
  // まさにこの形）。だから**エッジごとに実測**し、共有本数が少ない側（＝そのブロック付近に
  // 集まる他のラベルが少ない側）へ寄せる。同数（1 対 1 の孤立したリフト辺など）は受取先へ
  // （矢印の指す先で内容を確かめる、という素直な既定）。
  labelAnchorT(edge) {
    if (!edge.__lifted) return 0.5;
    const fromId = String(edge.from).split(':')[0], toId = String(edge.to).split(':')[0];
    const fromShare = this._liftShare?.get(fromId) || 0;
    const toShare = this._liftShare?.get(toId) || 0;
    if (fromShare === toShare) return 0.85;
    return fromShare < toShare ? 0.15 : 0.85;
  }

  // §34.8: labelAnchorT が寄せた端（near）と反対の端（far）のブロック中心（段積みの dy 込み）。
  // anchorT は弧長の割合なので、遠回りする経路では「出元寄り」の点が平面上は受取先のそばに来る
  // （実測: 出元から反対方向へ長く走ってスパインを回り、受取先の真上へ戻る形）。freeLabelPoint に
  // 両端を渡し、寄せた端より反対の端に近い点を避けさせる。層名・件数などデータ固有の値は見ない。
  labelAnchorEnds(edge, anchorT) {
    const center = (ref) => {
      const n = this.model.nodes.find(x => x.id === String(ref).split(':')[0]);
      if (!n) return null;
      return { x: n.x + n.w / 2, y: n.y + this.dyOf(n.layer) + (n.collapsed ? 28 : n.h) / 2 };
    };
    const a = center(edge.from), b = center(edge.to);
    if (!a || !b) return null;
    return anchorT < 0.5 ? { near: a, far: b } : { near: b, far: a };
  }

  renderEdge(edge) {
    const pts = this.edgePoints(edge);
    if (!pts) return null;
    const g = el('g', { 'data-kind': 'edge', 'data-id': edge.id, 'data-origin': edge.__origin || '' });
    const style = edge.style || {};
    const accent = style.accent;
    // 段積み配線・orthogonal は角丸カギ線で描く
    const kind = this.layerDy?.size ? 'orthogonal' : edge.kind;
    const d = polylinePath(pts, kind, 8, this._jumps?.get(edge.id));
    const ls = LINE_STYLES[edge.line] || {};
    const path = el('path', {
      class: 'de-edge' + (accent ? ' accent' : ''), d,
      stroke: style.stroke, 'stroke-width': style.strokeWidth ?? ls.width,
      'stroke-dasharray': style.dash ?? ls.dash, opacity: style.opacity,
    });
    paint(path, { stroke: style.stroke, strokeWidth: style.strokeWidth ?? ls.width, dash: style.dash ?? ls.dash, opacity: style.opacity });   // §52/§59 CSS より勝たせる（線種の太さ・破線も）
    if (edge.arrowEnd && edge.arrowEnd !== 'none') path.setAttribute('marker-end', `url(#${markerId(edge.arrowEnd, accent)})`);
    if (edge.arrowStart && edge.arrowStart !== 'none') path.setAttribute('marker-start', `url(#${markerId(edge.arrowStart, accent)})`);
    g.appendChild(el('path', { class: 'de-edge-hit', d }));
    g.appendChild(path);
    let labelRight = null;
    if (edge.label) {
      // §149 札の大きさも字の倍率で伸ばす（字だけ大きくなって札からはみ出していた）
      const ES = nodeTextScale();
      // 札の幅は字を測って決める（全角は半角の倍近い幅。字数×一定の幅では日本語の長い札で字がはみ出していた）。字間 .12em も足す
      const EF = 10.5;   // 基準の字 15px × .70（theme.css --de-edge-font）
      const wtext = Math.max(...langText(edge.label).split('\n').map(s => { const t = [...s].slice(0, 24).join(''); return textWidthPx(t, EF) + [...t].length * EF * 0.12; }));
      const w = (Math.max(wtext, 2 * 6.4) + 14) * ES, h = 16 * ES;
      // §7.4 リフトエッジのラベルは、どのノードにも覆われない区間へ寄せる（G10: 箱の下に隠れていた）。
      // §32.8: 幹（バスバー・トランク）に乗る複数のリフトエッジは経路の大部分が同じ座標を通るため、
      // 「ノードだけ避ける」では済まず**ラベルどうし**もぶつかる（実測: overview_auto flat/Fit で
      // 16 ラベル中 2 組が重なった）。同じ update() 内で**先に置いたラベルの矩形も障害物に足す**
      // ——freeLabelPoint は矩形を避ける関数なので、ノード矩形とラベル矩形を区別しない。
      const m = edge.__lifted
        ? (() => {
          const t = this.labelAnchorT(edge);
          return freeLabelPoint(pts, [...this.labelObstacles(), ...this._placedLabelRects, ...this.portObstacles()], w, h, t, this.labelAnchorEnds(edge, t));
        })()
        : (() => {
          // §149 手で引いた線も、札が箱にかかるとき（隣り合う箱の短い線など）は空いている所へ寄せる
          const mid = polylineMidpoint(pts), obs = this.labelObstacles();
          // 当たりは字の幅で見る（札の左右の余白が箱の縁に少し乗るのは許す。狭い間の短い線で札が線から離れてしまうため）
          const tw = Math.max(w - 12 * ES, 0);
          const hit = obs.some(r => mid.x - tw / 2 < r.x2 && r.x1 < mid.x + tw / 2 && mid.y - h / 2 < r.y2 && r.y1 < mid.y + h / 2);
          return hit ? freeLabelPoint(pts, [...obs, ...this._placedLabelRects], w, h, 0.5) : mid;
        })();
      this._placedLabelRects.push({ x1: m.x - w / 2, y1: m.y - h / 2, x2: m.x + w / 2, y2: m.y + h / 2 });
      g.appendChild(el('rect', {
        class: edge.__lifted ? 'de-edge-label-bg de-elab-lift' : 'de-edge-label-bg', x: m.x - w / 2, y: m.y - h / 2, width: w, height: h, rx: h / 2,
        fill: accent ? 'var(--de-accent-soft)' : undefined,
        stroke: accent ? 'var(--de-accent)' : 'var(--de-muted)', 'stroke-width': 0.75,
      }));
      g.appendChild(el('text', {
        class: edge.__lifted ? 'de-edge-label de-elab-lift' : 'de-edge-label', x: m.x, y: m.y + 3.5 * ES, 'text-anchor': 'middle',
      }, langText(edge.label)));
      labelRight = { x: m.x + w / 2, y: m.y };
    }
    // §77 コメントの件数。線の中央（ラベルがあればラベルの右）に置く
    const cc = this.commentCountOf?.('edge', edge);
    if (cc) {
      const at = labelRight ? { x: labelRight.x + 4, y: labelRight.y - 9 } : (() => { const m = polylineMidpoint(pts); return { x: m.x + 6, y: m.y - 9 }; })();
      g.appendChild(commentBadge(at.x, at.y, cc, { kind: 'edge', id: edge.id }, 'left'));
    }
    return g;
  }

  renderNode(node) {
    const g = el('g', { 'data-kind': 'node', 'data-id': node.id, 'data-origin': node.__origin || '' });
    if (node.entityId && node.entityId !== node.id) g.setAttribute('data-entity', node.entityId);   // §64 図の箱 → graph のノード
    const dy = this.dyOf(node.layer);
    if (dy) g.setAttribute('transform', `translate(0 ${dy})`);
    if (node.href) g.setAttribute('data-href', node.href);
    if (node.link || node.href) g.setAttribute('cursor', 'pointer');
    const style = node.style || {};
    const h = node.collapsed ? 28 : node.h;
    const cls = 'de-node-shape' + (style.accent ? ' accent' : '') + (node.__emph ? ' de-imp-' + node.__emph : '');   // §128
    const attrs = {
      class: cls, fill: style.fill, stroke: style.stroke,
      'stroke-width': style.strokeWidth, 'stroke-dasharray': style.dash, opacity: style.opacity,
    };

    // §157 手描きの線（点の並びを箱の中の座標で持つ）と貼った画像。文字・ポートは付けない
    if (node.type === 'ink') {
      const pts = Array.isArray(node.points) ? node.points : [];
      const [w0, h0] = Array.isArray(node.inkSize) ? node.inkSize : [node.w, node.h];
      const sx = w0 ? node.w / w0 : 1, sy = h0 ? h / h0 : 1;
      const d = pts.map((q, i) => `${i ? 'L' : 'M'}${(node.x + q[0] * sx).toFixed(1)},${(node.y + q[1] * sy).toFixed(1)}`).join(' ');
      g.appendChild(el('rect', { class: 'de-text-shape', x: node.x, y: node.y, width: node.w, height: h, fill: 'transparent', stroke: 'none' }));
      if (d) {
        const path = el('path', { class: 'de-pen-line', d, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: style.opacity });
        if (style.stroke) path.style.stroke = style.stroke;
        path.style.strokeWidth = String(style.strokeWidth || 3);
        g.appendChild(path);
      }
      return g;
    }
    if (node.type === 'image') {
      g.appendChild(el('rect', { class: 'de-text-shape', x: node.x, y: node.y, width: node.w, height: h, fill: 'transparent', stroke: 'none' }));
      if (node.src) g.appendChild(el('image', { href: node.src, x: node.x, y: node.y, width: node.w, height: h, preserveAspectRatio: 'xMidYMid meet' }));
      if (node.label) this.appendTitle(g, node.label);
      return g;
    }
    // 形状（type 別）
    if (node.type === 'db') {
      const ry = Math.min(10, h * 0.14);
      g.appendChild(paint(el('path', { ...attrs, d: `M${node.x},${node.y + ry} a${node.w / 2},${ry} 0 0 1 ${node.w},0 v${h - ry * 2} a${node.w / 2},${ry} 0 0 1 -${node.w},0 z` }), style));
      g.appendChild(el('path', { ...attrs, fill: 'none', d: `M${node.x},${node.y + ry} a${node.w / 2},${ry} 0 0 0 ${node.w},0` }));
    } else if (node.type === 'circle') {
      // §51 真円。w と h が違っても短い方を直径にする（引き伸ばして楕円にしない）
      const r = Math.min(node.w, h) / 2;
      g.appendChild(paint(el('circle', { ...attrs, cx: node.x + node.w / 2, cy: node.y + h / 2, r }), style));
    } else if (node.type === 'ellipse') {
      g.appendChild(paint(el('ellipse', { ...attrs, cx: node.x + node.w / 2, cy: node.y + h / 2, rx: node.w / 2, ry: h / 2 }), style));
    } else if (node.type === 'diamond') {
      const cx = node.x + node.w / 2, cy = node.y + h / 2;
      g.appendChild(paint(el('path', { ...attrs, d: `M${cx},${node.y} L${node.x + node.w},${cy} L${cx},${node.y + h} L${node.x},${cy} Z` }), style));
    } else if (node.type === 'callout') {
      // §163 吹き出し: 上 78% が四角、左下にしっぽ
      const hb = h * 0.78, x = node.x, y = node.y, w = node.w;
      g.appendChild(paint(el('path', { ...attrs, d: `M${x},${y} H${x + w} V${y + hb} H${x + w * 0.38} L${x + w * 0.18},${y + h} L${x + w * 0.22},${y + hb} H${x} Z` }), style));
    } else if (node.type === 'triangle') {
      g.appendChild(paint(el('path', { ...attrs, d: `M${node.x + node.w / 2},${node.y} L${node.x + node.w},${node.y + h} L${node.x},${node.y + h} Z` }), style));
    } else if (node.type === 'text') {
      // §52 枠なしの文字だけ（掴めるように透明な面だけ置く）。塗り・線を指定すればそれで描く
      g.appendChild(paint(el('rect', { class: 'de-text-shape', x: node.x, y: node.y, width: node.w, height: h, fill: 'transparent', stroke: 'none' }), style));
    } else if (node.type === 'note') {
      const f = 10;
      g.appendChild(paint(el('path', { ...attrs, class: 'de-note-shape', d: `M${node.x},${node.y} h${node.w - f} l${f},${f} v${h - f} h${-node.w} z` }), style));
      g.appendChild(el('path', { ...attrs, class: 'de-note-shape', fill: 'none', d: `M${node.x + node.w - f},${node.y} v${f} h${f}` }));
    } else if (node.type === 'actor' || node.type === 'pictogram') {
      // 枠なし: アイコン大 + 下ラベル
      const icon = node.type === 'actor' ? 'actor' : (node.icon || 'block');
      const size = Math.min(node.w, h) * 0.62;
      const ig = iconGroup(document, icon);
      ig.setAttribute('transform', `translate(${node.x + node.w / 2 - size / 2},${node.y + h * 0.06}) scale(${size / 24})`);
      g.appendChild(el('rect', { x: node.x, y: node.y, width: node.w, height: h, fill: 'transparent', stroke: 'none' }));
      g.appendChild(ig);
      if (node.label) this.appendLabel(g, node, node.x + node.w / 2, node.y + h * 0.72, node.w);
      this.appendPorts(g, node);
      this.appendProvenanceBadge(g, node, h);
      return g;
    } else {
      const rx = node.type === 'function' ? Math.min(14, h / 3) : node.type === 'rect' ? 0 : node.type === 'rounded' ? Math.min(16, h / 4) : 3;
      g.appendChild(paint(el('rect', { ...attrs, x: node.x, y: node.y, width: node.w, height: h, rx }), style));
      if (node.type === 'device') {
        g.appendChild(el('rect', { class: cls, fill: 'none', x: node.x + 3.5, y: node.y + 3.5, width: node.w - 7, height: h - 7, rx: Math.max(0, rx - 2), 'stroke-width': 0.8 }));
      }
      if (node.type === 'server') {
        g.appendChild(el('line', { class: cls, x1: node.x, y1: node.y + 18, x2: node.x + node.w, y2: node.y + 18, 'stroke-width': 0.8 }));
      }
    }

    // アイコン + ラベル
    const hasIcon = node.icon && node.type !== 'pictogram' && node.type !== 'actor';
    const S = nodeTextScale();   // G15: 以下の px は基準 15px で焼いてある。文字と同じ倍率で伸ばす
    if (hasIcon && !node.collapsed) {
      const size = 18 * S;
      const ig = iconGroup(document, node.icon);
      ig.setAttribute('transform', `translate(${node.x + 9 * S},${node.y + 8 * S}) scale(${size / 24})`);
      g.appendChild(ig);
    }
    // §7.1 追補（G10）: 高さが 2 行に足りない箱（h < sublabelMinH()）はサブラベル（親パス）を描かない。
    // 描くとラベル 1 行目のアセンダと重なって両方読めなくなる（報告された「アイコン／サブラベルに重なる」）。
    // 落としたサブラベルは <title>（ツールチップ）へ回す＝情報は失わない。
    // §149 layout.node.sub: "below" … 2 行目を名前の下に、名前の 0.77 倍で出す（状態などの読ませる 2 行目。既定は上に小さく）
    const subBelow = this.model?.layout?.node?.sub === 'below' && !!node.sublabel && !node.collapsed;
    const showSub = !subBelow && !!node.sublabel && !node.collapsed && h >= sublabelMinH();
    // G15: 手置きノード（JSON に w/h が書いてある箱）は文字サイズを上げても大きくならないので、
    // 1 行すら入らない高さになると字が箱の外へ出ていた。入らないぶんは**その箱だけ**字を縮めて
    // 必ず内側に収める（下限 10px。派生ノードは上の boxScale で箱ごと伸びるのでここは素通り）。
    let fitPx = fitFontPx(h, showSub);
    // ラベル領域はアイコンの右から（中央寄せのままだと長いラベルがアイコンへ食い込む）。
    // サブラベルも同じ中心に揃える（別々の中心だとラベルとサブラベルがずれて見える）。
    const textInset = (hasIcon && !node.collapsed) ? labelIconInset() : labelPad();
    const lrExpander = (this.model?.layout?.direction || 'TB') === 'LR' && !node.collapsed ? expanderReserve(node.__childCount) : 0;
    // §102 重要度でそろえた箱は、右上の ↗ の札の下へ字を潜らせない（左右対称に空ける）
    const textW = labelBoxWidth(node.w, hasIcon && !node.collapsed, lrExpander) - (node.__tierFont ? 2 * 13 * S : 0);
    const textCx = node.x + textInset + textW / 2 + (node.__tierFont ? 13 * S : 0);
    if (node.__tierFont) fitPx = node.__tierFont;   // §102 重要度で決めた字の大きさ（同じ重要度の箱はみな同じ）
    const fitS = Math.min(1, fitPx / getNodeFontPx());       // 縮めたぶんは行送り・余白も同じ比で詰める
    if (showSub) {
      // ⚠ font-size は**インラインスタイル**で渡す。theme.css の
      //   `.de-node-sublabel { font-size: var(--de-node-subfont) }` は CSS 宣言なので、
      //   SVG のプレゼンテーション属性（setAttribute('font-size', …)）には必ず勝つ。
      //   属性で渡していたため「縮めたつもりの字が実寸で描かれ、収まり計算だけが嘘になる」
      //   状態になっていた（検証で getComputedStyle と属性値の乖離として検出）。
      const subPx = getNodeFontPx() * SUBLABEL_RATIO * fitS;
      // G15: サブラベルも箱幅で詰める。G10 でラベル側にだけ ellipsize を入れた取りこぼしで、
      //      実データ（Imports ビュー）では標準サイズでも 35 ノードが箱からはみ出していた。
      const subText = ellipsize(node.sublabel, textW, subPx);
      const t = el('text', {
        class: 'de-node-sublabel', x: textCx, y: node.y + 14 * S * fitS, 'text-anchor': 'middle',
      }, subText);
      if (fitS < 1) t.style.fontSize = `${subPx.toFixed(2)}px`;
      if (subText !== node.sublabel) this.appendTitle(g, `${node.sublabel}${node.label || ''}`);
      g.appendChild(t);
    }
    if (node.label) {
      const cy = node.collapsed ? node.y + h / 2 + 4.5 * S * fitS : node.y + h / 2 + (showSub ? 8 : 4.5) * S * fitS;
      const cyT = node.type === 'triangle' ? cy + h * 0.16 : node.type === 'callout' ? cy - h * 0.11 : cy;   // §52 三角は重心（下寄り）に文字を置く
      // 入る行数: サブラベルを描いたぶんを引いた高さ / 行高（最低 1 行）
      const maxLines = node.__tierFont ? node.__tierLines + 1 : Math.max(1, Math.floor((h - (showSub ? 20 : 8) * S * fitS) / lineH(fitPx)));
      const drawn = subBelow ? { ...node, label: `${langText(node.label)}\n${langText(node.sublabel)}`, __subBelow: true } : node;
      this.appendLabel(g, drawn, textCx, cyT, textW, subBelow ? Math.max(2, maxLines) : maxLines, fitPx);
    }
    if (!showSub && !subBelow && node.sublabel && !node.collapsed) this.appendTitle(g, `${node.sublabel}${node.label || ''}`);
    this.appendPorts(g, node);
    this.appendLinkBadge(g, node);
    this.appendProvenanceBadge(g, node, h);
    this.appendExpander(g, node, h);
    // §77 コメントの件数（済は数えない）。右上の角に乗せる。画像の書き出しには出さない（exportSVG で外す）
    const cc = this.commentCountOf?.('node', node);
    if (cc) g.appendChild(commentBadge(node.x + node.w, node.y, cc, { kind: 'node', id: node.id }));
    return g;
  }

  // §7.3 段階展開トグル: 子を持つ派生ノードに ▸/▾ と子の数を描く（LR は右辺・TB は下辺）。
  // 幾何は expanderRect() に一本化し、描画とヒットテストで必ず同じ矩形を使う。
  expanderRect(node) {
    if (!node.__childCount || node.collapsed) return null;
    const S = nodeTextScale();   // G15: 幅は model.expanderReserve() と 1:1 で伸ばす（ずらすとラベルがバッジに潜る）
    const h = node.collapsed ? 28 : node.h;
    const w = (13 + String(node.__childCount).length * 6) * S;
    const bh = 14 * S;
    const lr = (this.model?.layout?.direction || 'TB') === 'LR';
    return lr
      ? { x: node.x + node.w - w - 3 * S, y: node.y + h / 2 - bh / 2, w, h: bh }
      : { x: node.x + node.w / 2 - w / 2, y: node.y + h - bh - 2 * S, w, h: bh };
  }

  appendExpander(g, node, h) {
    const r = this.expanderRect(node, h);
    if (!r) return;
    const eg = el('g', { 'data-kind': 'expander', 'data-id': node.id, cursor: 'pointer' });
    eg.appendChild(el('rect', {
      x: r.x, y: r.y, width: r.w, height: r.h, rx: 3,
      fill: 'var(--de-paper)', stroke: 'var(--de-soft)', 'stroke-width': 0.8,
    }));
    eg.appendChild(el('text', {
      x: r.x + r.w / 2, y: r.y + r.h - 3.5 * nodeTextScale(), 'text-anchor': 'middle',
      fill: 'var(--de-soft)', 'font-size': 9 * nodeTextScale(), 'font-weight': 700, 'font-family': 'var(--de-font)',
    }, `${node.__expanded ? '▾' : '▸'}${node.__childCount}`));
    g.appendChild(eg);
  }

  // MBSE 来歴バッジ（node.props.provenance）。左下隅に小グリフ（✓=doc / ▲=ai-assign / ✎=ai-draft）
  appendProvenanceBadge(g, node, h) {
    const glyph = { doc: '✓', 'ai-assign': '▲', 'ai-draft': '✎' }[node.props?.provenance];
    if (!glyph) return;
    const S = nodeTextScale();
    const bx = node.x + 10 * S, by = node.y + (h ?? node.h) - 9 * S;
    g.appendChild(el('circle', { cx: bx, cy: by, r: 6.5 * S, fill: 'var(--de-paper)', stroke: 'var(--de-soft)', 'stroke-width': 1 }));
    g.appendChild(el('text', {
      x: bx, y: by + 3 * S, 'text-anchor': 'middle',
      fill: 'var(--de-soft)', 'font-size': 8.5 * S, 'font-weight': 700, 'font-family': 'var(--de-font)',
    }, glyph));
  }

  // §13 ⚠ ここには公開範囲バッジ（箱の右下に 🌐 / 🔒）があった。2026-09-26 に撤去した。
  //
  // ユーザー指摘「**今、公開/非公開が表示されますが、それはいらないです**」。図を読む目的は
  // 構造と機能の理解であって、1 箱ずつの公開範囲はそのとき問うていない。private リポジトリでは
  // ほぼ全部が 🔒 なので、全箱に付く錠は情報量がほぼ 0 のまま右下の隅を占め続けていた
  // （実データの Directory ビューでは 15/15 が 🔒・🌐 は 0 個だった＝実測）。
  //
  // **公開範囲そのものを捨てたわけではない。** 残っているのは、問うたときに答える場所と、
  // 事故を止める線の 2 つ:
  //   ・右ペインの「公開範囲」行（§13.1・選んだ 1 件について答える）
  //   ・§13.2 の露出警告（private を宣言した図が、自分で public と宣言したオリジンから
  //     配信されているときの赤帯）——これは**装飾ではなく警告**なので残す。実際に
  //     「private リポジトリの構造図が public な viewer から誰でも読めた」事故があり、
  //     それを検知するための線として入れたもの（CLAUDE.md 2026-09-18 の記録）。
  //   ・`public_sync_guard.mjs`（CI が public 配信先の最終状態を検査する）
  //
  // 一般化は §39.5 と同じ: **説明の付かない場所に、常時表示の指標を置かない。**

  // ↗ バッジの幾何。描画（appendLinkBadge）とヒットテスト（hitTest の kind:'link'）で必ず同じ円を使う。
  // G8: Alt キーの無いタッチ端末では Alt+クリックの遷移経路が使えず、§7.4 の遅延ドリルダウンに潜れなかった。
  linkBadgePoint(node) {
    if (!node.link) return null;
    const S = nodeTextScale();
    return { x: node.x + node.w - 13 * S, y: node.y + 13 * S, r: 9.5 * S };   // §98 押しやすく少し大きく
  }

  // ドリルダウンリンクを持つノードに ↗ バッジ
  appendLinkBadge(g, node) {
    const b = this.linkBadgePoint(node);
    if (!b) return;
    const bx = b.x, by = b.y;
    const S = nodeTextScale();
    g.appendChild(el('circle', { cx: bx, cy: by, r: b.r, fill: 'var(--de-accent-soft)', stroke: 'var(--de-accent)', 'stroke-width': 1 }));
    g.appendChild(el('text', {
      x: bx, y: by + 4.5 * S, 'text-anchor': 'middle',
      fill: 'var(--de-accent)', 'font-size': 13 * S, 'font-weight': 700, 'font-family': 'var(--de-font)',
    }, '↗'));
  }

  // ─── §151 工程線 ───
  // 1 行に並べる数: layout.columns。無ければ画面の幅から（狭い画面は 2・ふつうは 4）
  layoutProcess(model) {
    const F = getNodeFontPx();
    let columns = model.layout?.columns;
    if (columns !== 'all' && (!Number.isInteger(columns) || columns < 1)) columns = (this.container?.getBoundingClientRect?.().width || 1200) < 720 ? 2 : 4;
    const nodes = model.nodes.filter(n => this.nodeVisible(n) && !n.__colMark)
      .map(n => ({ id: n.id, label: langText(n.label || '').replace(/\n/g, ' '), sublabel: langText(n.sublabel || '').replace(/\n/g, ' '), state: processState(n) }));
    return processLayout(nodes, model.edges, {
      columns, font: F, width: model.layout?.width,
      measure: (t, px) => textWidthPx(t, px),
      wrap: (t, maxPx, px) => wrapText(t, maxPx, x => textWidthPx(x, px)),
    });
  }
  renderProcess(pl) {
    const root = el('g', { class: 'de-proc' });
    for (const p of pl.paths) root.appendChild(el('path', { class: p.started ? 'de-proc-line' : 'de-proc-line de-proc-line-todo', d: p.d, 'stroke-width': pl.stroke }));
    const S = pl.font / 20;
    for (const c of pl.cells) {
      const g = el('g', { 'data-kind': 'node', 'data-id': c.id, class: `de-proc-step de-proc-${c.state}` });
      g.appendChild(el('rect', { class: 'de-proc-hit', x: c.rect.x, y: c.rect.y, width: c.rect.w, height: c.rect.h, rx: 4 }));
      if (c.state === 'now') g.appendChild(el('circle', { class: 'de-proc-halo', cx: c.x, cy: c.y, r: c.r + 6 * S }));
      const ring = c.state === 'wait' ? 5 * S : pl.stroke;
      g.appendChild(el('circle', {
        class: 'de-proc-dot', cx: c.x, cy: c.y, r: c.state === 'wait' ? c.r + 2 * S - ring / 2 + pl.stroke / 2 : c.state === 'done' || c.state === 'now' || c.state === 'plain' ? c.r : c.r - pl.stroke / 2,
        'stroke-width': ring, ...(c.state === 'fork' ? { 'stroke-dasharray': `${3 * S} ${3 * S}` } : {}),
      }));
      c.lines.forEach((l, i) => { const t = el('text', { class: 'de-proc-label', x: c.x, y: c.labelY + i * c.lineH, 'text-anchor': 'middle' }, l); t.style.fontSize = `${pl.font}px`; g.appendChild(t); });
      if (c.sub) { const t = el('text', { class: 'de-proc-sub', x: c.x, y: c.subY, 'text-anchor': 'middle' }, c.sub); t.style.fontSize = `${pl.subFont}px`; g.appendChild(t); }
      if (c.cut) { const n = this.model.nodes.find(n => n.id === c.id); this.appendTitle(g, [langText(n?.label || ''), langText(n?.sublabel || '')].filter(Boolean).join(' — ')); }
      root.appendChild(g);
    }
    return root;
  }

  // ─── §152 シーケンス図 ───
  layoutSequence(model) {
    const one = t => langText(t || '').replace(/\n/g, ' ');
    const actors = model.nodes.filter(n => this.nodeVisible(n) && !n.__colMark && n.type !== 'text')
      .map(n => ({ id: n.id, label: one(n.label), sublabel: one(n.sublabel), accent: !!n.style?.accent }));
    const messages = model.edges.map(e => e.kind === 'state'
      ? { id: e.id, state: true, from: e.on || e.from, to: e.on || e.from, label: one(e.label), sub: one(e.sublabel), accent: !!e.style?.accent }   // §160
      : { id: e.id, from: e.from, to: e.to, label: one(e.label), dash: !!e.style?.dash, accent: !!e.style?.accent });
    const scenes = (model.groups || []).filter(g => Array.isArray(g.edges)).map(g => ({ id: g.id, label: one(g.label), edges: g.edges }));
    return sequenceLayout(actors, messages, scenes, { font: getNodeFontPx(), width: model.layout?.width, measure: (t, px) => textWidthPx(t, px) });
  }
  renderSequence(sq) {
    const root = el('g', { class: 'de-seq' }), S = sq.scale, px = (t, v) => { t.style.fontSize = `${v}px`; return t; };
    for (const l of sq.lifelines) root.appendChild(el('line', { class: 'de-seq-lane', x1: l.x, x2: l.x, y1: l.y1, y2: l.y2, 'stroke-width': 1.2 * S, 'stroke-dasharray': `${5 * S} ${5 * S}` }));
    // §161 場面は横いっぱいの帯（縦の線の上に重ねて隠す）。見出しは帯の中で幅ごとに繰り返す
    for (const f of sq.frames) root.appendChild(el('rect', { class: 'de-seq-frame', 'data-kind': 'group', 'data-id': f.id, x: f.rect.x, y: f.rect.y, width: f.rect.w, height: f.rect.h, rx: 12 * S }));
    for (const f of sq.frames) for (const x of f.titleXs) root.appendChild(px(el('text', { class: 'de-seq-title', x, y: f.titleY }, f.label), sq.font));
    for (const a of sq.arrows) {
      if (a.state) {   // §160 状態の札: 縦の線の上の角丸。縦の線は札の裏で切れて見える
        const g = el('g', { 'data-kind': 'edge', 'data-id': a.id, class: a.accent ? 'de-seq-state accent' : 'de-seq-state' });
        g.appendChild(el('rect', { class: 'de-seq-state-box', x: a.rect.x, y: a.rect.y, width: a.rect.w, height: a.rect.h, rx: Math.min(a.rect.h / 2, 14 * S), 'stroke-width': 1.6 * S }));
        g.appendChild(px(el('text', { class: 'de-seq-name', x: a.x1, y: a.labelY, 'text-anchor': 'middle' }, a.label), sq.msgFont));
        if (a.sub) g.appendChild(px(el('text', { class: 'de-seq-sub', x: a.x1, y: a.subY, 'text-anchor': 'middle' }, a.sub), sq.subFont));
        root.appendChild(g); continue;
      }
      const g = el('g', { 'data-kind': 'edge', 'data-id': a.id, class: a.accent ? 'de-seq-msg accent' : 'de-seq-msg' });
      g.appendChild(el('rect', { class: 'de-seq-hit', x: a.rect.x, y: a.rect.y, width: a.rect.w, height: a.rect.h, rx: 4 }));
      g.appendChild(el('path', { class: 'de-seq-line', d: a.d, 'stroke-width': 1.8 * S, ...(a.dash ? { 'stroke-dasharray': `${6 * S} ${5 * S}` } : {}) }));
      g.appendChild(el('path', { class: 'de-seq-head', d: `M${a.headX},${a.headY} l${-a.dir * 11 * S},${-5.5 * S} v${11 * S} z` }));
      g.appendChild(el('circle', { class: 'de-seq-from', cx: a.x1, cy: a.y, r: 3.2 * S }));
      if (a.pill) g.appendChild(el('rect', { class: 'de-seq-pill', x: a.pill.x, y: a.pill.y, width: a.pill.w, height: a.pill.h, rx: a.pill.h / 2, 'stroke-width': 0.75 * S }));   // §161 線の上の札
      if (a.label) g.appendChild(px(el('text', { class: 'de-seq-label', x: a.labelX, y: a.labelY, 'text-anchor': a.anchor }, a.label), sq.msgFont));
      root.appendChild(g);
    }
    // §161 登場者の行はひとまとめにして、画面の上に貼り付く（帯は貼り付いた時だけ見える）
    const head = el('g', { class: 'de-seq-headrow' }), r0 = sq.boxes[0]?.rect;
    if (r0) head.appendChild(el('rect', { class: 'de-seq-band', x: sq.bounds.x - 16 * S, y: r0.y - 6 * S, width: sq.bounds.w + 32 * S, height: r0.h + 12 * S }));
    root.appendChild(head); this._seqHead = head;
    for (const b of sq.boxes) {
      const g = el('g', { 'data-kind': 'node', 'data-id': b.id, class: 'de-seq-actor' });
      g.appendChild(el('rect', { class: b.accent ? 'de-node-shape accent' : 'de-node-shape', x: b.rect.x, y: b.rect.y, width: b.rect.w, height: b.rect.h, rx: 12 * S }));
      g.appendChild(px(el('text', { class: 'de-seq-name', x: b.cx, y: b.labelY, 'text-anchor': 'middle' }, b.label), sq.font));
      if (b.sub) g.appendChild(px(el('text', { class: 'de-seq-sub', x: b.cx, y: b.subY, 'text-anchor': 'middle' }, b.sub), sq.subFont));
      head.appendChild(g);
    }
    return root;
  }

  // <title> は 1 ノードに 1 つだけ（重複させると読み上げ・ツールチップが不定になる）
  appendTitle(g, text) {
    if (!text || g.querySelector('title')) return;
    g.insertBefore(el('title', {}, text), g.firstChild);
  }

  // fontPx: G15 の収まり縮小後のラベル px（既定＝現在の文字サイズ）。折り返し・省略・行送りを
  // すべてこの px で測る（測る尺度と描く尺度がずれると「幅は足りているのに … が出る」に戻る）。
  appendLabel(g, node, cx, cy, maxW, maxLines = 0, fontPx = getNodeFontPx()) {
    // §102 重要度で決めた字の大きさが最優先（同じ重要度の箱をそろえるため）。次が §52 書式の文字サイズ
    const tier = node.__tierFont;
    if (tier) fontPx = tier; else if (node.style?.fontSize) fontPx = Number(node.style.fontSize);
    const shrunk = !tier && !node.style?.fontSize && fontPx < getNodeFontPx() - 0.01;
    const subRatio = tier ? node.__tierSubFont / tier : node.__subBelow ? SUB_BELOW_RATIO : SUB_LINE_RATIO;
    // §102 2 段目（英語・コード）は 1 行だけ。残りは … で省略し、全文は <title> へ
    // §150 下の 2 行目つきの名前は呼び出し側で言語を選び済み。もう一度選ぶと「日本語＼n英字」を併記と読んで 2 行目を落とす
    let label = node.__subBelow ? String(node.label ?? '') : String(langText(node.label ?? ''));
    if (tier && label.includes('\n')) {
      const segs = label.split('\n');
      label = segs[0] + '\n' + ellipsize(segs.slice(1).join(' · '), maxW, tier * subRatio);
      if (segs.length > 2 || label !== langText(node.label)) this.appendTitle(g, node.label);
    }
    // 折返しも … 省略（ellipsize）も同じ textWidthPx で測る（尺度がずれると、折返しでは入ると
    // 判断した行が省略では入らず「幅は足りているのに … が出る」）
    let lines = wrapText(label, Math.max(maxW, 4 * wrapCharPx(fontPx)), s => textWidthPx(s, fontPx));
    if (node.__subBelow) {   // §149 下の 2 行目は自分の字の大きさで 1 行（入らない分は …）
      const i = label.lastIndexOf('\n'), head = label.slice(0, i), subLine = ellipsize(label.slice(i + 1), maxW, fontPx * subRatio);
      lines = [...wrapText(head, Math.max(maxW, 4 * wrapCharPx(fontPx)), s => textWidthPx(s, fontPx)), subLine];
      if (subLine !== label.slice(i + 1)) this.appendTitle(g, label.replace('\n', ' — '));
    }
    if (tier && label.includes('\n')) {   // 2 段目は小さい字で 1 行（大きい字の尺度で折らない）
      const [head, subLine] = label.split('\n');
      lines = [...wrapText(head, Math.max(maxW, 4 * wrapCharPx(fontPx)), s => textWidthPx(s, fontPx)), subLine];
    }
    let truncated = false;
    if (maxLines > 0 && lines.length > maxLines) {
      // 入りきらない分は … で省略し、全文は <title> に入れる（G10: 170×44 の派生ノード）
      lines = lines.slice(0, maxLines);
      truncated = true;
      // 残した最終行の末尾に … を付ける（折返しと省略が同じ尺度になったので、最終行は幅に収まっており
      // 下の ellipsize は何もしない＝続きがあることを示す印が出ない）。… を足したぶんは末尾を削って幅に収める。
      const last = lines.length - 1;
      if (last >= 0) {
        const chars = [...lines[last]];
        while (chars.length > 1 && textWidthPx(chars.join('') + '…', fontPx) > maxW) chars.pop();
        lines[last] = chars.join('') + '…';
      }
    }
    // G15: **全行**を箱幅で詰める。行数が収まるときに各行の幅を見ていなかったため、
    // 折り返し 1 行が長い（分割できない識別子など）とその行だけ箱の外へ出ていた。
    const clamped = lines.map((l, i) => ((tier || node.__subBelow) && label.includes('\n') && i === lines.length - 1) ? l : ellipsize(l, maxW, fontPx));
    if (clamped.some((l, i) => l !== lines[i])) truncated = true;
    lines = clamped;
    if (truncated || shrunk) this.appendTitle(g, (node.sublabel || '') + node.label);
    const lh = lineH(fontPx);
    // §99 名前が改行で 2 段以上（日本語＼n英語＼nコード）なら、1 段目を主、2 段目以降は小さく薄く（.de-node-label-2）
    const firstN = label.includes('\n')
      ? wrapText(label.split('\n')[0], Math.max(maxW, 4 * wrapCharPx(fontPx)), s => textWidthPx(s, fontPx)).length : lines.length;
    const lh2 = lh * subRatio;
    const yOf = i => (i < firstN ? i * lh : firstN * lh + (i - firstN) * lh2 - (lh - lh2) / 2);
    const total = lines.length > firstN ? yOf(lines.length - 1) : (lines.length - 1) * lh;
    const y0 = cy - total / 2;
    lines.forEach((line, i) => {
      const sub = i >= firstN;
      const t = el('text', {
        class: sub ? 'de-node-label de-node-label-2' : 'de-node-label', x: cx, y: y0 + yOf(i), 'text-anchor': 'middle',
        fill: sub ? undefined : node.style?.textColor,
      }, line);
      if (sub) t.style.fontSize = `${(fontPx * subRatio).toFixed(2)}px`;
      // §149 下に出す 2 行目は読ませる字なので、薄い灰でなく字の色に近づける。色を塗った箱では地の明暗で変えない色
      if (sub && node.__subBelow) {
        const bg = parseHex(node.style?.fill);
        t.style.fill = bg && (fixedInk || !isDarkTheme()) ? (relLum(bg) > 0.35 ? '#3d3d3d' : '#dcdcdc') : 'var(--de-ink)';
        if (!bg || (!fixedInk && isDarkTheme())) t.style.opacity = '0.78';
      }
      // ⚠ 属性ではなく**インラインスタイル**。theme.css の `.de-node-label { font-size: … }` は
      //   CSS 宣言なので、SVG のプレゼンテーション属性より必ず優先される（属性で渡すと無視される）。
      if ((shrunk || fontPx > getNodeFontPx() + 0.01) && !sub) t.style.fontSize = `${fontPx.toFixed(2)}px`;
      if (!sub) paint(t, tier && node.style ? { ...node.style, fontSize: undefined } : node.style, { text: true });   // §102 重要度の字が書式の字の大きさに勝つ
      g.appendChild(t);
    });
  }

  appendPorts(g, node) {
    if (node.collapsed) return;
    // 合成ポート（§7.2 tree/layered の派生エッジ用）は線の付け根を決めるだけの内部表現なので描かない
    for (const port of (node.ports || []).filter(p => !p.__derived)) {
      const p = portPoint(node, port);
      g.appendChild(el('rect', {
        class: 'de-port', 'data-kind': 'port', 'data-id': node.id, 'data-port': port.id,
        x: p.x - PORT_R, y: p.y - PORT_R, width: PORT_R * 2, height: PORT_R * 2,
      }));
      if (port.label) {
        const inset = 9;
        const anchor = port.side === 'left' ? 'start' : port.side === 'right' ? 'end' : 'middle';
        const lx = port.side === 'left' ? p.x + inset : port.side === 'right' ? p.x - inset : p.x;
        const ly = port.side === 'top' ? p.y + inset + 3 : port.side === 'bottom' ? p.y - inset : p.y + 3;
        g.appendChild(el('text', { class: 'de-port-label', x: lx, y: ly, 'text-anchor': anchor }, port.label));
      }
    }
  }

  // ─── 選択表示 ───
  setSelection(sel, multi = null) { this.selection = sel; this.multiSel = multi; this.applySelection(); }
  // §124 コードの行を含む箱を光らせる（選択とは別の印。描き直しても残す）
  setFocusHits(ids) { this.focusHits = ids?.length ? ids.slice() : null; this.applyFocusHits(); }
  applyFocusHits() {
    if (!this.world) return;
    for (const e of this.world.querySelectorAll('.de-focus-hit')) e.classList.remove('de-focus-hit', 'de-focus-inner');
    (this.focusHits || []).forEach((id, i) => {
      const s = this.world.querySelector(`[data-kind="node"][data-id="${CSS.escape(id)}"]`)?.querySelector('.de-node-shape, .de-text-shape, .de-proc-hit');
      if (s) { s.classList.add('de-focus-hit'); if (i === 0) s.classList.add('de-focus-inner'); }
    });
  }
  applySelection() {
    for (const e of this.world.querySelectorAll('.de-selected')) e.classList.remove('de-selected');
    for (const e of this.world.querySelectorAll('.de-faded')) e.classList.remove('de-faded');
    applyQuietEdges(this.world, this.model, this.multiSel?.length > 1 ? null : this.selection);
    // §53 複数選択: 全員に選択の印を付ける（近傍フォーカスの薄めはしない＝どれが選ばれているかが読めなくなる）
    if (this.multiSel?.length > 1) {
      for (const id of this.multiSel) {
        this.world.querySelector(`[data-kind="node"][data-id="${CSS.escape(id)}"]`)?.querySelector('.de-node-shape, .de-text-shape, .de-proc-hit')?.classList.add('de-selected');
      }
      return;
    }
    if (!this.selection) return;
    const { kind, id } = this.selection;
    const g = this.world.querySelector(`[data-kind="${kind}"][data-id="${CSS.escape(id)}"]`);
    if (!g) return;
    const shape = g.querySelector('.de-node-shape, .de-edge, .de-group-shape, .de-proc-hit, .de-seq-line');
    shape?.classList.add('de-selected');
    applyNeighbourFocus(this.world, this.model, this.selection);
  }

  // ─── ヒットテスト（論理座標で幾何判定、描画順の逆） ───
  hitTest(clientX, clientY) {
    const p = this.toLogical(clientX, clientY);
    const tol = 7 / this.view.k;
    // レイヤフィルタで非表示の要素は当たり判定からも除外する
    if (this._seq) {   // §152 シーケンス図: 登場者の箱と、矢印の入る行
      const inR = r => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
      const dy = this._seqDy || 0, b = this._seq.boxes.find(b => inR({ ...b.rect, y: b.rect.y + dy }));   // §161 貼り付いた分だけずらす
      if (b) return { kind: 'node', id: b.id };
      const a = this._seq.arrows.find(a => inR(a.rect));
      return a ? { kind: 'edge', id: a.id } : null;
    }
    if (this._proc) {   // §151 工程線: ドットと字の入る枠が箱の代わり
      const c = this._proc.cells.find(c => p.x >= c.rect.x && p.x <= c.rect.x + c.rect.w && p.y >= c.rect.y && p.y <= c.rect.y + c.rect.h);
      return c ? { kind: 'node', id: c.id } : null;
    }
    const vNodes = [...this.model.nodes].filter(n => this.nodeVisible(n));
    // §7.3 展開トグル（▸/▾）を最優先（ノード本体のドラッグに吸われないように）
    for (const n of [...vNodes].reverse()) {
      const r = this.expanderRect(n);
      if (!r) continue;
      const dy = this.dyOf(n.layer);
      if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y + dy && p.y <= r.y + r.h + dy)
        return { kind: 'expander', id: n.id };
    }
    // §7.4 コンテナ枠の ▾ も同格（枠の内側に重なるノードより先に判定する）
    for (const grp of [...this.model.groups].reverse()) {
      if (!this.groupVisible(grp)) continue;
      const r = this.groupExpanderRect(grp);
      if (!r) continue;
      const dy = this.dyOf(grp.layer);
      if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y + dy && p.y <= r.y + r.h + dy)
        return { kind: 'expander', id: grp.__nodeId };
    }
    // ↗ リンクバッジ（§7.4 遅延ドリルダウンの受け口）。バッジ上のタップ/クリックは Alt 無しでも遷移させたいので
    // ノード本体より先に kind:'link' を返す（ノード本体はこれまで通り「選択/ドラッグ・Alt で遷移」のまま）
    for (const n of [...vNodes].reverse()) {
      const b = this.linkBadgePoint(n);
      if (!b) continue;
      const dy = this.dyOf(n.layer);
      if (Math.hypot(p.x - b.x, p.y - (b.y + dy)) <= b.r + 3 + tol / 2) return { kind: 'link', id: n.id };
    }
    // ports 次点
    // 段積み時は描画 Y オフセット分を当たり判定にも反映する（p.y をレイヤ空間へ戻す）
    for (const n of [...vNodes].reverse()) {
      const dy = this.dyOf(n.layer);
      for (const port of (n.ports || []).filter(x => !x.__derived)) {
        const pp = portPoint(n, port);
        if (Math.abs(p.x - pp.x) <= PORT_R + tol / 2 && Math.abs(p.y - (pp.y + dy)) <= PORT_R + tol / 2)
          return { kind: 'port', id: n.id, portId: port.id, point: pp };
      }
    }
    for (const n of [...vNodes].reverse()) {
      const h = n.collapsed ? 28 : n.h;
      const dy = this.dyOf(n.layer);
      let q = p;
      if (n.rotate) {   // §163 回した箱は、点を逆に回してから当てる
        const a = -(Number(n.rotate) || 0) * Math.PI / 180, cx = n.x + n.w / 2, cy = n.y + dy + h / 2, dx = p.x - cx, dyy = p.y - cy;
        q = { x: cx + dx * Math.cos(a) - dyy * Math.sin(a), y: cy + dx * Math.sin(a) + dyy * Math.cos(a) };
      }
      if (q.x >= n.x && q.x <= n.x + n.w && q.y >= n.y + dy && q.y <= n.y + dy + h)
        return { kind: 'node', id: n.id };
    }
    for (const e of [...this.model.edges].reverse()) {
      if (this.edgeVisibility(e) !== 'show') continue;
      const pts = this.edgePoints(e);
      if (pts && distToPolyline(p, pts) <= tol) return { kind: 'edge', id: e.id };
    }
    // §10: container（領域の意味づけ＝枠）はプレート等より後回しにする。全体を囲うルート枠が
    // 手前に来ると、その内側のプレートを叩いてもレイヤ遷移できなくなる（枠は入れ物でしかない）。
    let frameHit = null;
    for (const g of [...this.model.groups].reverse()) {
      if (!this.groupVisible(g)) continue;
      const r = this.rectOf(g);
      const dy = this.dyOf(g.layer);
      if (!(p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y + dy && p.y <= r.y + r.h + dy)) continue;
      if (g.kind === 'container') { frameHit = frameHit || { kind: 'group', id: g.id }; continue; }
      return { kind: 'group', id: g.id };
    }
    return frameHit;
  }

  exportSVG() {
    const clone = this.svg.cloneNode(true);
    clone.removeAttribute('style');
    const b = this.stackedBounds(40);
    clone.setAttribute('viewBox', `${b.x} ${b.y} ${b.w} ${b.h}`);
    clone.setAttribute('width', b.w); clone.setAttribute('height', b.h);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.querySelector('.de-grid')?.remove();
    clone.querySelectorAll('.de-comment-badge').forEach(b => b.remove());   // §77 コメントは画面だけ
    clone.querySelector('.de-world')?.removeAttribute('transform');
    inlineThemeVars(clone);
    return new XMLSerializer().serializeToString(clone);
  }
}

function distToPolyline(p, pts) {
  let min = Infinity;
  for (let i = 1; i < pts.length; i++) min = Math.min(min, distToSeg(p, pts[i - 1], pts[i]));
  return min;
}
function distToSeg(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

// エクスポート SVG を単体表示可能にするため、CSS 変数を実値へ焼き込む
function inlineThemeVars(rootEl) {
  const cs = getComputedStyle(document.documentElement);
  const style = document.createElement('style');
  const vars = ['--de-bg', '--de-paper', '--de-panel', '--de-ink', '--de-line', '--de-soft', '--de-muted',
    '--de-grid', '--de-fill', '--de-fill-alt', '--de-accent', '--de-accent-soft', '--de-select', '--de-font'];
  let css = ':root{';
  for (const v of vars) css += `${v}:${cs.getPropertyValue(v).trim()};`;
  css += '}';
  // 図で使うクラス定義も同梱（theme.css から該当分を抽出）
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const r of rules || []) {
      if (r.selectorText && /\.de-(node|port|edge|group|plate|note|caption|canvas|grid-line|pen-line)/.test(r.selectorText)) css += r.cssText;
    }
  }
  style.textContent = css;
  rootEl.insertBefore(style, rootEl.firstChild);
}

registerRenderer('flat', () => new FlatSVGRenderer());
export { FlatSVGRenderer, inlineThemeVars };
