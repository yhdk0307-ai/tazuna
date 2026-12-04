// icons.js — モノクロ線画アイコンレジストリ
// native セット（自前オーサリング・MIT）+ icons_catalog.js（Tabler Icons MIT・icons_build.mjs 生成）。
// 同名は native が優先。viewBox 0 0 24 24 / stroke 描画前提（fill なし）。
// プリミティブ形式: ['r',x,y,w,h,rx]=rect ['c',cx,cy,r]=circle ['l',x1,y1,x2,y2]=line ['p',d]=path

import { CATALOG } from './icons_catalog.js';

const NATIVE_ICONS = {
  block:    [['r', 4, 6, 16, 12, 1.5]],
  door:     [['p', 'M6 21V4h12v17'], ['l', 3.5, 21, 20.5, 21], ['c', 15, 12.5, 0.8]],
  cpu:      [['r', 6, 6, 12, 12, 1.5], ['r', 10, 10, 4, 4, 0.5], ['l', 9, 3, 9, 6], ['l', 15, 3, 15, 6], ['l', 9, 18, 9, 21], ['l', 15, 18, 15, 21], ['l', 3, 9, 6, 9], ['l', 3, 15, 6, 15], ['l', 18, 9, 21, 9], ['l', 18, 15, 21, 15]],
  database: [['p', 'M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3z'], ['p', 'M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6'], ['p', 'M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3']],
  server:   [['r', 4, 4, 16, 7, 1], ['r', 4, 13, 16, 7, 1], ['c', 8, 7.5, 1], ['c', 8, 16.5, 1], ['l', 13, 7.5, 17, 7.5], ['l', 13, 16.5, 17, 16.5]],
  cloud:    [['p', 'M7 18a4 4 0 0 1-.6-7.95A5.5 5.5 0 0 1 17 8.3 4.2 4.2 0 0 1 16.8 18z']],
  gear:     [['c', 12, 12, 3.2], ['p', 'M12 4.5V7 M12 17v2.5 M4.5 12H7 M17 12h2.5 M6.7 6.7l1.8 1.8 M15.5 15.5l1.8 1.8 M17.3 6.7l-1.8 1.8 M8.5 15.5l-1.8 1.8']],
  sensor:   [['c', 12, 13, 2], ['p', 'M8.5 9.5a5 5 0 0 1 7 0'], ['p', 'M6 7a8.5 8.5 0 0 1 12 0'], ['l', 12, 15, 12, 20]],
  actor:    [['c', 12, 7, 3], ['p', 'M5 20c0-3.9 3.1-6 7-6s7 2.1 7 6']],
  vehicle:  [['p', 'M4 15l1.5-4.5A2 2 0 0 1 7.4 9h9.2a2 2 0 0 1 1.9 1.5L20 15v4h-2'], ['p', 'M4 15v4h2'], ['c', 7.5, 17.5, 1.5], ['c', 16.5, 17.5, 1.5], ['l', 9, 19, 15, 19], ['l', 6, 12.5, 18, 12.5]],
  api:      [['r', 3.5, 8, 17, 8, 4], ['p', 'M8 11l-1.5 2.5h3L8 16'], ['c', 13, 13.5, 0.8], ['c', 17, 13.5, 0.8]],
  workflow: [['r', 3, 4, 6, 5, 1], ['r', 15, 4, 6, 5, 1], ['r', 9, 15, 6, 5, 1], ['p', 'M6 9v3h6v3 M18 9v3h-6']],
  chart:    [['p', 'M4 4v16h16'], ['l', 8, 16, 8, 10], ['l', 12, 16, 12, 6], ['l', 16, 16, 16, 12]],
  signal:   [['p', 'M3 12h4l2-6 3 12 2.5-8 1.5 2h5']],
  valve:    [['p', 'M4 8v8l8-4z'], ['p', 'M20 8v8l-8-4z'], ['l', 12, 12, 12, 5], ['l', 9, 5, 15, 5]],
  pump:     [['c', 12, 13, 6], ['p', 'M12 7V4h5'], ['p', 'M12 13l4-3']],
  gateway:  [['p', 'M12 3l9 9-9 9-9-9z'], ['l', 8.5, 12, 15.5, 12], ['p', 'M13 9.5l2.5 2.5-2.5 2.5']],
  queue:    [['r', 3, 9, 4, 6, 0.5], ['r', 9, 9, 4, 6, 0.5], ['r', 15, 9, 4, 6, 0.5], ['p', 'M20.5 12H22']],
  model:    [['c', 12, 5, 2], ['c', 5, 18, 2], ['c', 19, 18, 2], ['c', 12, 13, 2], ['l', 12, 7, 12, 11], ['l', 10.7, 14.4, 6.2, 16.6], ['l', 13.3, 14.4, 17.8, 16.6]],
  table:    [['r', 3.5, 5, 17, 14, 1], ['l', 3.5, 10, 20.5, 10], ['l', 9.5, 5, 9.5, 19], ['l', 15.5, 10, 15.5, 19]],
  doc:      [['p', 'M6 3h8l4 4v14H6z'], ['p', 'M14 3v4h4'], ['l', 9, 12, 15, 12], ['l', 9, 15.5, 15, 15.5]],
  display:  [['r', 3.5, 4.5, 17, 11.5, 1], ['l', 9, 20, 15, 20], ['l', 12, 16, 12, 20]],
  camera:   [['r', 3.5, 7, 17, 12, 1.5], ['c', 12, 13, 3.2], ['p', 'M8.5 7l1.5-2.5h4L15.5 7']],
  radar:    [['c', 12, 12, 8], ['c', 12, 12, 4.5], ['c', 12, 12, 1], ['l', 12, 12, 17.5, 6.5]],
  network:  [['c', 12, 6, 2.2], ['c', 5, 18, 2.2], ['c', 19, 18, 2.2], ['l', 10.8, 7.8, 6.2, 16.2], ['l', 13.2, 7.8, 17.8, 16.2], ['l', 7.2, 18, 16.8, 18]],
  lock:     [['r', 5.5, 11, 13, 9, 1.5], ['p', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'], ['l', 12, 14.5, 12, 16.5]],
  storage:  [['r', 4, 4, 16, 16, 1.5], ['l', 4, 9.3, 20, 9.3], ['l', 4, 14.6, 20, 14.6], ['c', 7, 6.6, 0.7], ['c', 7, 12, 0.7], ['c', 7, 17.3, 0.7]],
  robot:    [['r', 6, 8, 12, 10, 2], ['c', 9.5, 12.5, 1], ['c', 14.5, 12.5, 1], ['l', 10, 15.5, 14, 15.5], ['l', 12, 5, 12, 8], ['c', 12, 4, 1], ['l', 4, 11, 6, 11], ['l', 18, 11, 20, 11]],
  satellite:[['r', 9, 9, 6, 6, 0.5], ['p', 'M3.5 6.5L8 11 M16 13l4.5 4.5'], ['r', 2, 3, 5, 5, 0.5], ['r', 17, 16, 5, 5, 0.5]],
  factory:  [['p', 'M3 20V10l5 3v-3l5 3v-3l8 4.5V20z'], ['l', 6, 10, 6, 5], ['l', 9, 5, 9, 8.8], ['l', 6, 5, 9, 5]],
  engine:   [['p', 'M7 8V5h6v3'], ['p', 'M4 11h3l2-3h7l2 3h2v6h-2l-2 3H9l-2-3H4z'], ['c', 12, 13.5, 2]],
  brake:    [['c', 12, 12, 8.5], ['c', 12, 12, 5.5], ['p', 'M12 8.5v4l2.5 2']],
  antenna:  [['p', 'M6 6a8.5 8.5 0 0 1 12 0'], ['p', 'M8.5 8.5a5 5 0 0 1 7 0'], ['c', 12, 12, 1.5], ['l', 12, 13.5, 12, 21], ['l', 8.5, 21, 15.5, 21]],
  battery:  [['r', 3, 8, 16, 8, 1.5], ['l', 21, 10.5, 21, 13.5], ['l', 6.5, 10.5, 6.5, 13.5], ['l', 10, 10.5, 10, 13.5]],
  note:     [['p', 'M5 4h14v12l-4 4H5z'], ['p', 'M15 20v-4h4']],
};

// native の日本語検索タグ
const NATIVE_TAGS = {
  block: ['ブロック'], cpu: ['CPU'], database: ['DB', 'データベース'], server: ['サーバ'],
  cloud: ['クラウド'], gear: ['歯車', '設定'], sensor: ['センサ'], actor: ['アクター', '人'],
  vehicle: ['車', '車両'], api: ['API'], workflow: ['ワークフロー'], chart: ['グラフ'],
  signal: ['信号'], valve: ['バルブ', '弁'], pump: ['ポンプ'], gateway: ['ゲートウェイ'],
  queue: ['キュー', '待ち行列'], model: ['モデル', 'ML'], table: ['表'], doc: ['文書'],
  display: ['画面', 'ディスプレイ'], camera: ['カメラ'], radar: ['レーダ'], network: ['ネットワーク'],
  lock: ['錠', 'ロック'], storage: ['ストレージ'], robot: ['ロボット'], satellite: ['衛星'],
  factory: ['工場'], engine: ['エンジン'], brake: ['ブレーキ'], antenna: ['アンテナ'],
  battery: ['電池', 'バッテリ'], note: ['メモ', '注記'],
};

// マージ済みレジストリ（catalog → native の順で native が勝つ）
export const ICONS = {};
export const ICON_META = {}; // name → { tags: [...] }
for (const [name, entry] of Object.entries(CATALOG)) {
  ICONS[name] = entry.prims;
  ICON_META[name] = { tags: entry.tags || [] };
}
for (const [name, prims] of Object.entries(NATIVE_ICONS)) {
  ICONS[name] = prims;
  ICON_META[name] = { tags: ['native', ...(NATIVE_TAGS[name] || [])] };
}

export const ICON_NAMES = Object.keys(ICONS).sort();

// 名前・タグの部分一致検索（大小文字無視）。空クエリで全件。
export function searchIcons(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return ICON_NAMES;
  return ICON_NAMES.filter(n =>
    n.toLowerCase().includes(q) ||
    (ICON_META[n]?.tags || []).some(t => String(t).toLowerCase().includes(q)));
}

const NS = 'http://www.w3.org/2000/svg';

// プリミティブ列 → SVG 要素（<g>）。cls でスタイル指定。
export function iconGroup(doc, name, cls = 'de-node-icon') {
  const g = doc.createElementNS(NS, 'g');
  g.setAttribute('class', cls);
  for (const prim of ICONS[name] || ICONS.block) {
    let e;
    if (prim[0] === 'r') {
      e = doc.createElementNS(NS, 'rect');
      e.setAttribute('x', prim[1]); e.setAttribute('y', prim[2]);
      e.setAttribute('width', prim[3]); e.setAttribute('height', prim[4]);
      if (prim[5]) e.setAttribute('rx', prim[5]);
    } else if (prim[0] === 'c') {
      e = doc.createElementNS(NS, 'circle');
      e.setAttribute('cx', prim[1]); e.setAttribute('cy', prim[2]); e.setAttribute('r', prim[3]);
    } else if (prim[0] === 'l') {
      e = doc.createElementNS(NS, 'line');
      e.setAttribute('x1', prim[1]); e.setAttribute('y1', prim[2]);
      e.setAttribute('x2', prim[3]); e.setAttribute('y2', prim[4]);
    } else {
      e = doc.createElementNS(NS, 'path');
      e.setAttribute('d', prim[1]);
    }
    e.setAttribute('fill', 'none');
    g.appendChild(e);
  }
  return g;
}

// インライン <svg> として返す（パレット/ピッカー用）
export function iconSVG(doc, name, size = 20) {
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size); svg.setAttribute('height', size);
  svg.appendChild(iconGroup(doc, name, ''));
  return svg;
}
