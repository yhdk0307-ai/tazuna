// editor.js — フル作図エディタ / 閲覧ビューア（mode: 'edit' | 'view'）
// プロジェクト（複数図 + nodes[].link によるドリルダウン）を単位に扱う。
// edit: 選択/ドラッグ/結線/追加/削除/インライン編集/waypoint/JSON往復/Undo/Redo/保存・読込
// view: パン/ズーム/3D回転/投影トグル/クリック遷移のみ（リリースパッケージ用）
// 幾何編集は flat 投影時のみ有効。

import {
  validate, normalize, nodeById, freshId, toJSON,
  normalizeProject, validateProject, projectToJSON,
  EDGE_PRESETS, EDGE_PRESET_NAMES, REL_PRESETS, REL_NAMES,
  entityById, relationById, occurrencesOf, relationsOf, entitiesOf,
  childEntities, rootEntities, entityFreshId, relationFreshId,
  isDescendantOf, EXTRACTOR_NODE_TYPES, VIRTUAL_VIEW_PREFIX, contentBounds,
  setNodeFontPx, BASE_NODE_FONT,
  openTargetOf, openKindOfPath, setSourceRootOverride, getSourceRootOverride,
  visibilityOf, projectVisibility, publicHostExposure,
  isFolderNode, childCountOf, SCOPE_PREFIX, viewContentHash, staleForks, tagStylesOf,
  setDisplayLang, getDisplayLang, langText,
} from './model.js';
import { snap, portPoint, edgePolyline } from './layout.js';
import { createRenderer, el } from './renderers/renderer.js';
import { iconSVG, searchIcons, ICON_META } from './icons.js';
import { ARROW_HEAD_NAMES, LINE_STYLE_NAMES } from './markers.js';
import { SHAPE3D_NAMES } from './shapes3d.js';
import { downloadText, exportStandaloneHTML, exportReleaseHTML } from './serialize.js';
import { renderMarkdown } from './markdown.js';
import { renderCode } from './code_view.js';
import { focusOfNode, nodeForFocus, nodesForLine, createFocusBus } from './focus.js';
import { mountSplit, readSplit, saveSplit, flowViewOf } from './split_view.js';
import { buildSearchIndex, searchIndex } from './search_index.js';
import { setLayoutScreen } from './layout_algos.js';
import { diffProjects, formatProjectDiff } from './project_diff.js';
import { StlScene, loadStlPart, renderStlPane, stlInjectCss } from './stl_view.js';
import { stlLinkProject, partsFromPose, placementFromPose } from './stl.js';

// §40 ホバーの吹き出し。140ms は「図の上を通り過ぎただけでは出ないが、読みたい所では待たされない」
// 折衷（SVG の `<title>` の約 1 秒は箱を次々に見ていく読み方には遅すぎる）。
const TIP_DELAY_MS = 140;

// §64 台帳（graph）から継承している値を図の上で直したら、その図の上書きにする。
// 継承した値は保存のときに剥がす（stripLedgerArtifacts）ので、印を外さないと直した文字が黙って消える
// （実測: entityId を持つ箱の文字を書き換えても、保存・🤖 の JSON には元の文言が出ていた）
function ownField(obj, ...keys) {
  if (Array.isArray(obj?.__inherited)) obj.__inherited = obj.__inherited.filter(k => !keys.includes(k));
}
const TIP_GAP = 14;   // ポインタと吹き出しの隙間（重ねるとカーソルで文字が隠れる）

const NODE_PALETTE = [
  { type: 'block', label: 'Block', icon: 'block' },
  { type: 'function', label: 'Function', icon: 'gear' },
  { type: 'actor', label: 'Actor', icon: 'actor' },
  { type: 'db', label: 'Data Store', icon: 'database' },
  { type: 'server', label: 'Server', icon: 'server' },
  { type: 'device', label: 'Device', icon: 'cpu' },
  { type: 'note', label: 'Note', icon: 'note' },
  { type: 'pictogram', label: 'Pictogram', icon: 'robot' },
];

// §52 基本図形（PowerPoint の「図形」に当たるもの）。絵は SVG で直に描く。§59 表示名は英語
// 3D では四角＝箱、円・楕円＝円柱、ひし形＝四角柱、三角＝三角柱になる（webgl_three.js の PRISM）。
const BASIC_SHAPES = [
  { type: 'rect', label: 'Rectangle', glyph: '<rect x="3" y="6" width="18" height="12"/>' },
  { type: 'rounded', label: 'Rounded rectangle', glyph: '<rect x="3" y="6" width="18" height="12" rx="4"/>' },
  { type: 'circle', label: 'Circle', glyph: '<circle cx="12" cy="12" r="8"/>' },
  { type: 'ellipse', label: 'Ellipse', glyph: '<ellipse cx="12" cy="12" rx="10" ry="6"/>' },
  { type: 'diamond', label: 'Diamond', glyph: '<path d="M12 3 L21 12 L12 21 L3 12 Z"/>' },
  { type: 'triangle', label: 'Triangle', glyph: '<path d="M12 4 L21 19 L3 19 Z"/>' },
  { type: 'text', label: 'Text', glyph: '<path d="M6 6 H18 M12 6 V19" />' },
];
const BASIC_SIZE = { rect: [140, 70], rounded: [140, 70], circle: [90, 90], ellipse: [140, 84], diamond: [110, 110], triangle: [110, 96], callout: [150, 96], text: [140, 40] };

// §59 Palette のモード。一番上の切り替えで出し分ける（端末に記憶）
const PALETTE_MODES = [['basic', 'Basic'], ['system', 'System'], ['templates', 'Templates']];
const PALETTE_MODE_KEY = 'de-palette-mode';

// §49 コネクタのパレット（System モード）。preset（見た目の語彙・model.js の EDGE_PRESETS）を形の記号で並べる。
// 'line' は §59 Basic モードの「素の線」（preset なし。経路・線種・先端を Palette で選んだもの）
const LINE_ITEM = { key: 'line', label: 'Line' };
const edgePaletteItem = (key) => key === 'line' ? LINE_ITEM : EDGE_PALETTE.find(i => (i.key || i.preset) === key);
// §55/§59 線の経路（形）。種類（意味・矢印）とは独立に選ぶ
const EDGE_ROUTES = [
  { kind: 'straight', label: 'Straight', glyph: '<path d="M4 18 L18 4"/>' },
  { kind: 'elbow', label: 'Elbow', glyph: '<path d="M3 18 H11 V4 H19"/>' },
  { kind: 'orthogonal', label: 'Rounded elbow', glyph: '<path d="M3 18 H7 Q11 18 11 14 V8 Q11 4 15 4 H19"/>' },
  { kind: 'curve', label: 'Curve', glyph: '<path d="M3 18 C12 18 10 4 19 4"/>' },
];
const EDGE_KINDS = EDGE_ROUTES.map(r => r.kind);
// §59 Basic モードの線種と先端（markers.js の LINE_STYLES / ARROW_HEADS の名前）
const LINE_KINDS = [
  { line: 'thin', label: 'Thin', glyph: '<path d="M3 11 H19" stroke-width="1"/>' },
  { line: 'thick', label: 'Thick', glyph: '<path d="M3 11 H19" stroke-width="3"/>' },
  { line: 'dashed', label: 'Dashed', glyph: '<path d="M3 11 H19" stroke-dasharray="3 2.5"/>' },
  { line: 'longdash', label: 'Long dash', glyph: '<path d="M3 11 H19" stroke-dasharray="6 3"/>' },
];
const HEAD_KINDS = [
  { head: 'none', label: 'No arrowhead', glyph: '<path d="M3 11 H19"/>' },
  { head: 'arrow', label: 'Arrow', glyph: '<path d="M3 11 H18"/><path d="M13 6 L19 11 L13 16 Z" class="fill"/>' },
  { head: 'arrow-open', label: 'Open arrow', glyph: '<path d="M3 11 H18 M13 6 L19 11 L13 16"/>' },
  { head: 'triangle', label: 'Triangle', glyph: '<path d="M3 11 H13"/><path d="M13 5 L20 11 L13 17 Z" class="fill"/>' },
  { head: 'triangle-open', label: 'Open triangle', glyph: '<path d="M3 11 H13 M13 5 L20 11 L13 17 Z"/>' },
  { head: 'diamond', label: 'Diamond', glyph: '<path d="M3 11 H11"/><path d="M11 11 L15 7 L19 11 L15 15 Z" class="fill"/>' },
  { head: 'circle', label: 'Dot', glyph: '<path d="M3 11 H14"/><circle cx="16.5" cy="11" r="3" class="fill"/>' },
];
const EDGE_PALETTE = [
  { preset: 'flow', glyph: '──▶', label: 'Flow' },
  { preset: 'dependency', glyph: '┄┄▷', label: 'Dependency' },
  { preset: 'signal', glyph: '⋯⋯▶', label: 'Signal / event' },
  { preset: 'association', glyph: '───', label: 'Association' },
  { preset: 'generalization', glyph: '──△', label: 'Generalization' },
  { preset: 'realization', glyph: '┄┄△', label: 'Realization' },
  { preset: 'composition', glyph: '◆──', label: 'Composition' },
  { preset: 'aggregation', glyph: '◇──', label: 'Aggregation' },
  { preset: 'bus', glyph: '━━━', label: 'Bus' },
  { preset: 'item-flow', glyph: '──●', label: 'Item flow' },
];

// §59 テンプレート（Palette ▸ Templates）。build() はひな形の箱と線を相対座標で返す。
// 箱 { k, type, label, x, y, w, h, style? } / 線 { from, to, kind, line, head, label }（from/to は k）。
// insertTemplate が既存の中身の右へずらし、id を振って置く。どれも普通の箱と線なので、置いた後は自由に直せる
const TEMPLATES = [
  {
    id: 'logic-tree', label: 'Logic tree',
    glyph: '<rect x="9.5" y="2" width="5" height="4"/><rect x="2" y="17" width="5" height="4"/><rect x="9.5" y="17" width="5" height="4"/><rect x="17" y="17" width="5" height="4"/><path d="M12 6 V11.5 M4.5 17 V11.5 H19.5 V17 M12 11.5 V17"/>',
    build() {   // §61 上から下へ（課題 → 要因 → 細目）
      const W = 120, H = 56, GAP = 20, LEAF = 2 * W + GAP, COL = LEAF + 40;
      const nodes = [{ k: 'r', type: 'rect', label: 'Issue', x: (3 * COL - 40) / 2 - W / 2, y: 0, w: W, h: H, tb: true }], edges = [];
      ['A', 'B', 'C'].forEach((c, i) => {
        const x0 = i * COL;
        nodes.push({ k: c, type: 'rect', label: `Factor ${c}`, x: x0 + LEAF / 2 - W / 2, y: 140, w: W, h: H, tb: true });
        edges.push({ from: 'r', to: c, kind: 'elbow', ports: true });
        [1, 2].forEach(j => {
          nodes.push({ k: c + j, type: 'rect', label: `${c}-${j}`, x: x0 + (j - 1) * (W + GAP), y: 280, w: W, h: H, tb: true });
          edges.push({ from: c, to: c + j, kind: 'elbow', ports: true });
        });
      });
      return { nodes, edges };
    },
  },
  {
    id: 'flowchart', label: 'Control flow',
    glyph: '<rect x="2" y="9" width="6" height="6"/><path d="M14 6 L19 12 L14 18 L9 12 Z"/><rect x="20" y="9" width="3" height="6"/><path d="M8 12 H9 M19 12 H20"/>',
    build() {
      const nodes = [
        { k: 's', type: 'rounded', label: 'Start', x: 0, y: 0, w: 140, h: 50 },
        { k: 'p', type: 'rect', label: 'Process', x: 0, y: 100, w: 140, h: 60 },
        { k: 'd', type: 'diamond', label: 'Condition?', x: 10, y: 210, w: 120, h: 120 },
        { k: 'y', type: 'rect', label: 'Action', x: 0, y: 380, w: 140, h: 60 },
        { k: 'n', type: 'rect', label: 'Other action', x: 220, y: 240, w: 140, h: 60 },
        { k: 'e', type: 'rounded', label: 'End', x: 0, y: 490, w: 140, h: 50 },
      ];
      const f = (from, to, label) => ({ from, to, kind: 'elbow', head: 'arrow', ...(label ? { label } : {}) });
      return { nodes, edges: [f('s', 'p'), f('p', 'd'), f('d', 'y', 'Yes'), f('d', 'n', 'No'), f('y', 'e')] };
    },
  },
  {
    id: 'sequence', label: 'Sequence diagram',
    glyph: '<rect x="2" y="2" width="6" height="4"/><rect x="16" y="2" width="6" height="4"/><path d="M5 6 V22 M19 6 V22" stroke-dasharray="2 2"/><path d="M5 11 H18 M16 9 L19 11 L16 13 M19 17 H6 M8 15 L5 17 L8 19"/>',
    build() {
      const names = ['User', 'Front end', 'Server'], nodes = [], edges = [];
      const cx = (i) => 70 + i * 220, bottom = 430;
      names.forEach((n, i) => {
        nodes.push({ k: `h${i}`, type: 'rect', label: n, x: cx(i) - 70, y: 0, w: 140, h: 50 });
        nodes.push({ k: `b${i}`, type: 'text', label: '', x: cx(i) - 2, y: bottom, w: 4, h: 4 });
        edges.push({ from: `h${i}`, to: `b${i}`, kind: 'straight', line: 'dashed' });   // ライフライン
      });
      const msgs = [[0, 1, 'request', 'solid'], [1, 2, 'query', 'solid'], [2, 1, 'result', 'dashed'], [1, 0, 'response', 'dashed']];
      msgs.forEach(([a, b, label, line], m) => {
        const y = 100 + m * 75;
        nodes.push({ k: `m${m}a`, type: 'text', label: '', x: cx(a) - 2, y, w: 4, h: 4 });
        nodes.push({ k: `m${m}b`, type: 'text', label: '', x: cx(b) - 2, y, w: 4, h: 4 });
        edges.push({ from: `m${m}a`, to: `m${m}b`, kind: 'straight', line, head: 'arrow-open', label });
      });
      return { nodes, edges };
    },
  },
  {
    id: 'knowledge-graph', label: 'Knowledge graph',
    glyph: '<circle cx="12" cy="12" r="3"/><circle cx="4" cy="5" r="2.2"/><circle cx="20" cy="5" r="2.2"/><circle cx="4" cy="19" r="2.2"/><circle cx="20" cy="19" r="2.2"/><path d="M6 6.5 L10 10 M18 6.5 L14 10 M6 17.5 L10 14 M18 17.5 L14 14 M6.2 5 H17.8"/>',
    build() {
      const nodes = [{ k: 'c', type: 'circle', label: 'Core', x: 200, y: 180, w: 100, h: 100 }], edges = [];
      const n = 6;
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
        nodes.push({ k: `c${i}`, type: 'circle', label: `Concept ${i + 1}`, x: 210 + Math.cos(a) * 210, y: 190 + Math.sin(a) * 180, w: 80, h: 80 });
        edges.push({ from: 'c', to: `c${i}`, kind: 'straight' });
      }
      edges.push({ from: 'c0', to: 'c1', kind: 'straight' }, { from: 'c2', to: 'c3', kind: 'straight' }, { from: 'c4', to: 'c5', kind: 'straight' });
      return { nodes, edges };
    },
  },
  {
    id: 'mind-map', label: 'Mind map',
    glyph: '<ellipse cx="12" cy="12" rx="4.5" ry="3"/><path d="M7.5 12 C5 12 5 5 2 5 M7.5 12 C5 12 5 19 2 19 M16.5 12 C19 12 19 5 22 5 M16.5 12 C19 12 19 19 22 19"/>',
    build() {   // §62 枝はすべて楕円。中央の左右の辺から出て、枝の内側の辺へ横向きの曲線で入る
      const nodes = [{ k: 'c', type: 'ellipse', label: 'Theme', x: 250, y: 170, w: 160, h: 80 }], edges = [];
      const ys = [40, 180, 320];
      ys.forEach((y, i) => {
        nodes.push({ k: `l${i}`, type: 'ellipse', label: `Idea ${i + 1}`, x: 0, y: y - 8, w: 140, h: 60 });
        nodes.push({ k: `r${i}`, type: 'ellipse', label: `Idea ${i + 4}`, x: 520, y: y - 8, w: 140, h: 60 });
        edges.push({ from: 'c', fromPort: 'in', to: `l${i}`, toPort: 'out', kind: 'curve' }, { from: 'c', fromPort: 'out', to: `r${i}`, toPort: 'in', kind: 'curve' });
      });
      return { nodes, edges };
    },
  },
  {
    id: 'storyboard', label: 'Storyboard',
    glyph: '<path d="M2 4 H6 M2 11 H6 M2 18 H6"/><rect x="8" y="2" width="6" height="4"/><rect x="16" y="2" width="6" height="4"/><rect x="8" y="9" width="6" height="4"/><rect x="8" y="16" width="6" height="4"/><rect x="16" y="16" width="6" height="4"/>',
    build() {   // §63 章を縦に並べ、章ごとにスライドを横へ（おすすめの章立て: 概要 → 目的 → 内容 → まとめ）
      const chapters = [
        ['1. Overview', ['Title', 'Agenda']],
        ['2. Purpose', ['Background', 'Goal']],
        ['3. Content', ['Point 1', 'Point 2', 'Point 3']],
        ['4. Summary', ['Key takeaways', 'Next steps']],
      ];
      const nodes = [], edges = [];
      chapters.forEach(([title, slides], i) => {
        const y = i * 200;
        nodes.push({ k: `ch${i}`, type: 'text', label: title, x: 0, y: y + 40, w: 140, h: 40, style: { bold: true } });
        slides.forEach((cap, j) => {
          const x = 160 + j * 220;
          nodes.push({ k: `f${i}_${j}`, type: 'rect', label: '', x, y, w: 200, h: 120 });
          nodes.push({ k: `t${i}_${j}`, type: 'text', label: cap, x, y: y + 130, w: 200, h: 40 });
        });
      });
      return { nodes, edges };
    },
  },
  {
    id: 'swimlane', label: 'Swimlane workflow',
    glyph: '<rect x="2" y="3" width="20" height="18"/><path d="M2 9 H22 M2 15 H22 M6 3 V21"/><rect x="8" y="4.5" width="4" height="3"/><rect x="14" y="10.5" width="4" height="3"/><path d="M12 6 H16 V10.5"/>',
    build() {   // §63 レーンの高さはグリッド（20）の倍数＝置いても隙間ができない。レーンは塗らない＝後ろの矢印が隠れない
      const H = 140, lanes = ['Customer', 'Sales', 'Operations'], nodes = [], edges = [];
      lanes.forEach((n, i) => {
        nodes.push({ k: `lane${i}`, type: 'rect', label: '', x: 0, y: i * H, w: 780, h: H, style: { fill: 'none' } });
        nodes.push({ k: `name${i}`, type: 'text', label: n, x: 10, y: i * H + 50, w: 100, h: 40, style: { bold: true } });
      });
      const steps = [['s1', 0, 140, 'Request'], ['s2', 1, 300, 'Check'], ['s3', 1, 460, 'Quote'], ['s4', 2, 620, 'Deliver']];
      for (const [k, lane, x, label] of steps) nodes.push({ k, type: 'rounded', label, x, y: lane * H + 40, w: 120, h: 60, top: true });
      // 同じレーンは右→左、下のレーンへは右から出て上から入る（横線がレーンの境界に重ならない）
      for (let i = 0; i < steps.length - 1; i++) {
        const down = steps[i + 1][1] !== steps[i][1];
        edges.push({ from: steps[i][0], fromPort: 'out', to: steps[i + 1][0], toPort: down ? 'top' : 'in', kind: 'elbow', head: 'arrow' });
      }
      return { nodes, edges };
    },
  },
  {
    id: 'app-screen', label: 'App screen',
    glyph: '<rect x="3" y="3" width="5" height="5" rx="1.2"/><rect x="9.5" y="3" width="5" height="5" rx="1.2"/><rect x="16" y="3" width="5" height="5" rx="1.2"/><rect x="3" y="9.5" width="5" height="5" rx="1.2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1.2"/><rect x="16" y="9.5" width="5" height="5" rx="1.2"/><rect x="3" y="16" width="5" height="5" rx="1.2"/><rect x="9.5" y="16" width="5" height="5" rx="1.2"/><rect x="16" y="16" width="5" height="5" rx="1.2"/>',
    build() {   // §63 アプリの箱 9 個だけ（3×3・等間隔。寸法も間隔もグリッドの倍数＝置いても間隔が崩れない）
      const nodes = [];
      for (let i = 0; i < 9; i++) nodes.push({ k: `t${i}`, type: 'rounded', label: `App ${i + 1}`, x: (i % 3) * 120, y: Math.floor(i / 3) * 120, w: 100, h: 100 });
      return { nodes, edges: [] };
    },
  },
];

// §39 見出しに出す「プロジェクトの短い名前」。project.title は
// `<名前> — repository structure map` のように **名前 — 副題** の形で書かれることが多く、
// 副題は一度も変わらない＝情報量ゼロなのに、携帯では副題のせいで名前まで切れていた
// （実測: 表示が「ある実リポジトリ —」だけになっていた）。最初の区切りまでを名前として採る。
// 区切りが無ければ題名をそのまま返す＝title の書き方を強制しない。
// 全文はホバー（title 属性）で読める。
// em/en ダッシュ・縦棒・空白付きハイフンは**前後に空白**を要求する（`e-mail` を割らない）。
// コロンだけは前の空白を要求しない（`名前: 副題` と書くのが普通）が、後ろの空白は要る
// （`10:30` のような時刻を割らないため）。
const TITLE_SEPARATORS = /\s+[—–|]\s+|\s*[:：]\s+|\s+-\s+/;
export function shortProjectName(title) {
  const t = String(title ?? '').trim();
  if (!t) return '';
  const head = t.split(TITLE_SEPARATORS)[0].trim();
  return head || t;
}

const HISTORY_MAX = 100;
const AUTOSAVE_KEY = 'diagram-engine-autosave';
// §11.3 判定（✓/✗・却下理由・質問への回答）のブラウザ側作業記憶。キーは「提案ファイル名 :: 提案 id」。
const VERDICT_KEY = 'de-proposal-verdicts';
const COMMENT_KEY = 'de-comments:';   // §77 + project.id

// View ▸ 文字サイズ（G13）: theme.css の --de-text-scale と model.js の setNodeFontPx を同時に動かす。
// 数値は「基準 15px に対する倍率」。localStorage（de-textscale）で端末に残り、次回ロードで復元する。
const TEXT_SCALE_ITEMS = [[0.85, '小'], [1, '標準'], [1.2, '大'], [1.45, '特大']];
const TEXT_SCALE_KEY = 'de-textscale';
// G13: 左右ペインの幅と折りたたみ（レール）状態。幅は px、レールは真偽値。
const PANE_WIDTH_KEYS = { left: 'de-leftw', right: 'de-rightw' };
const RAIL_KEY = 'de-rails';
const PANE_MIN_W = 180, RAIL_W = 14, SIDE_W = 300;
// §91 浮かぶパネル: 場面ごとの形（diagram / stl）と、パネルの位置・大きさ・たたみ。端末ごとの好みなので localStorage
// §92 既定はどちらもパネル（キーを改めて、§91 の既定で保存された値を引き継がない）
const FLOAT_KEY = 'de-float2', FLOAT_POS_KEY = 'de-float-pos4', FLOAT_DEFAULT = { diagram: true, stl: true };
// G15: ロックモードの端末設定（'1'=ロック / '0'=解除）。未設定は**ロック**（安全側）。
const LOCK_KEY = 'de-locked';
const paneMaxW = () => Math.round(window.innerWidth * 0.46);

// View ▸ Layout（GRAPH_CONTRACT.md §2/§3）: layoutGraph の algorithm/direction を選び直す UI 語彙。
const LAYOUT_ALGO_ITEMS = [['tree', 'Tree'], ['layered', 'Layered'], ['force', 'Force'], ['grid', 'Grid'], ['radial', 'Radial'], ['nested', 'Nested'], ['none', 'None']];
const LAYOUT_DIRECTION_ITEMS = [['TB', 'TB'], ['LR', 'LR']];

// GRAPH_CONTRACT.md §8: インスペクタ Summary の「種別」対応表。ext キー（'.md' 等）は type より
// 優先（抽出器の roles が type/icon を上書きしても拡張子は変わらないため＝ファイルの実体を当てる）。
// type キーは ext 不一致 or 無しのときのフォールバック。folder は icon:'folder' でも判定する
// （roles が type を 'tool' 等へ上書きしてもフォルダの icon は folder のまま＝GRAPH_CONTRACT §4）。
// 本来の置き場所は §8 が指す model.js（今回は他エージェントが所有のため editor.js に暫定定義）。
export const KIND_LABELS = {
  // 拡張子ベース（props.ext）
  '.md': 'Markdown', '.html': 'HTML', '.json': 'JSON',
  '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript',
  '.ts': 'TypeScript', '.py': 'Python',
  '.yml': 'YAML', '.yaml': 'YAML', '.css': 'CSS',
  '.svg': '画像', '.png': '画像',
  // graph node type ベース（ext 不一致時のフォールバック）
  folder: 'フォルダ', doc: 'ドキュメント', module: 'モジュール', tool: 'ツール', test: 'テスト',
  config: '設定', ci: 'CI', skill: 'スキル', rule: 'ルール', bootstrap: 'ブートストラップ',
  knowledge: 'ナレッジ', idea: 'アイデア', output: '成果物', external: '外部',
  block: '概念', default: '概念',
};

// GRAPH_CONTRACT.md §8 は全詳細セクション（基本含む）を既定 closed としたいが、'基本' は
// verify.mjs の既存回帰テストが Playwright ロケータで直接 .fill() するため既定 open のまま残す
// （makeInspectorCollapsible 参照）。
const DEFAULT_OPEN_INSPSECS = new Set(['Format', 'Arrange', 'InfoTop']);   // §110 先頭の情報は開いて出す   // §52/§54 描く図では書式と配置を開いた状態で出す

// GRAPH_CONTRACT.md §12: ノードの実体を開く。表示方法（kind）の日本語と、テキストを載せる上限。
// §68 右ペインに出す開き先＝テキスト（Markdown を除く）と抜粋だけ
// §82 「開く」ボタンの文言。データの props.openLabel が先（例: 「コード解析を開く」）、開き先が図なら「図を開く」
// ─── §95 ツアーの読み上げ ─────────────────────────────────────────
// 読む文: 歩の say があればそのまま。無ければ「題。説明」を読みやすく整える
//   （「日本語 / English」は日本語の側だけ、ファイルの拡張子を外す、記号・括弧・矢印を読まない形に）
export function tourSpeakText(s) {
  return String(s || '')
    .replace(/([^\s/]+)\s+\/\s+[A-Za-z][^。\n]*/g, '$1')                 // 「モデル / Model」→「モデル」
    .replace(/([A-Za-z0-9_\-]+)\.(py|js|mjs|cjs|ts|tsx|jsx|json|md|html?|css|stl|ya?ml|toml|txt|csv|ipynb)\b/gi, '$1')
    .replace(/[_]/g, ' ')
    .replace(/\s*(→|⇒|->|=>)\s*/g, ' から ')
    .replace(/[〜~]/g, 'から')
    .replace(/[（(「『【\[]/g, '、').replace(/[）)」』】\]]/g, '、')
    .replace(/[`*#|<>{}=]/g, ' ')
    .replace(/\s*\/\s*/g, '、')
    .replace(/\s*\n\s*/g, '。')
    .replace(/[、\s]*から[、\s]*/g, 'から、')
    .replace(/、\s*([、。])/g, '$1').replace(/^[、\s]+|[、\s]+$/g, '').replace(/\s{2,}/g, ' ');
}
function tourSpeech(info) {
  if (info.say) return info.say;
  const t = tourSpeakText(info.title), n = tourSpeakText(info.note);
  return t && n ? `${t}。${n}` : (t || n);
}
const TOUR_VOICE_KEY = 'de-tour-voice';
// 声の良さの順: Natural / Neural / Online（Edge の自然な声）> Google > 拡張・プレミアム（macOS / iOS）> その他
function tourVoiceRank(v) {
  const n = `${v.name} ${v.voiceURI || ''}`;
  if (/natural|neural|online/i.test(n)) return 0;
  if (/google/i.test(n)) return 1;
  if (/enhanced|premium|siri|拡張/i.test(n)) return 2;
  return v.localService === false ? 3 : 4;
}
export function tourVoices(ss, lang) {
  let all = [];
  try { all = ss?.getVoices?.() || []; } catch { /* noop */ }
  const two = String(lang || 'ja').slice(0, 2);
  return all.filter(x => x.lang && x.lang.replace('_', '-').toLowerCase().startsWith(two)).sort((a, b) => tourVoiceRank(a) - tourVoiceRank(b));
}
function pickTourVoice(ss, lang) {
  const list = tourVoices(ss, lang);
  let want = null;
  try { want = localStorage.getItem(TOUR_VOICE_KEY); } catch { /* noop */ }
  return list.find(v => v.name === want) || list[0] || null;
}

// §96 メニューのアイコン（線の絵。色は字の色に合わせる）
const MENU_SVG = d => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const MENU_ICONS = {
  File: ['ファイル', MENU_SVG('<path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18V9.5A1.5 1.5 0 0 0 19.5 8H12l-2-2.5H4.5A1.5 1.5 0 0 0 3 7z"/>')],
  Edit: ['編集', MENU_SVG('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>')],
  View: ['表示', MENU_SVG('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>')],
  Help: ['ヘルプ', MENU_SVG('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.7v.6"/><path d="M12 17h.01"/>')],
};

function openLabelOf(t) {
  if (t?.openLabel) return t.openLabel;
  return t?.kind === 'diagram' ? '図を開く' : '開く';
}
function isCodeTarget(t) {
  if (!t) return false;
  if (t.kind === 'preview') return true;
  return t.kind === 'text' && !/\.(md|markdown)$/i.test(String(t.path || t.url || ''));
}
// §125 1 枠だけの表示の種類と見出し
const SOLO_KINDS = { diagram: '構成図', flow: '計算フロー', text: '解説', code: 'コード' };
const PANE_HANDOFF_KEY = 'de-pane-project';   // §125 ?src の無い図を ⧉ の窓へ渡す（次の ⧉ で上書き）
const STL_HINT = '配信先にこのファイルが置かれているか確かめてください（大きいファイルは置かれないことがあります）。';
const OPEN_KIND_TEXT = { diagram: '図（この画面で開く・← で戻る）', html: 'HTML（サンドボックス表示）', image: '画像', text: 'テキスト', preview: '抜粋（preview）', stl: 'STL（中央に 3D 表示）' };
const OPEN_TEXT_MAX = 200 * 1024;   // 200KB を超えたら切って「(以下略)」
// §35: kind:'text' のうち .md/.markdown だけ GitHub 風プレビューにする（model.js の openKindOfPath
// は変えない——§12 の kind 判定は他の枝と共有されているので、拡張子の特別扱いは表示層だけで持つ）。
const MD_PATH_RE = /\.(md|markdown)$/i;
function isMarkdownTarget(target) {
  const p = (target.path || target.url || '').split(/[?#]/)[0];
  return MD_PATH_RE.test(p);
}
// バイト数の読みやすい表記。size が無いグラフ（古い抽出）では何も足さない。
function fmtBytes(n, prefix = '・') {
  if (typeof n !== 'number' || !isFinite(n) || n < 0) return '';
  const u = n >= 1024 * 1024 ? [(n / 1024 / 1024).toFixed(1), 'MiB'] : [(n / 1024).toFixed(0), 'KiB'];
  return `${prefix}${u[0]} ${u[1]}`;
}

function kindLabelForNode(n) {
  const ext = n?.props?.ext;
  if (ext && KIND_LABELS[ext]) return KIND_LABELS[ext];
  if (n?.icon === 'folder' || n?.type === 'folder') return KIND_LABELS.folder;
  return KIND_LABELS[n?.type] || n?.type || KIND_LABELS.default;
}

// graph の parent 連鎖から深さ（root=0）とパス（root を除く自分までの名前を " / " で結合）を求める。
// GRAPH_CONTRACT.md §8 の例「2 · tools / diagram_engine」に一致（root 自身を選んだ場合は自分の名前1つ）。
// §13: href をホスト名だけの短い表示にする（右ペインの 1 行に URL 全文は入らない）
function originLabel(href) {
  try { return new URL(href).host; } catch { return String(href).slice(0, 40); }
}

function graphAncestry(project, ent) {
  const chain = []; // [自分, 親, 祖父, …, root]
  let cur = ent, guard = 0;
  while (cur && guard++ < 2000) {
    chain.push(cur);
    if (!cur.parent) break;
    cur = entityById(project, cur.parent);
  }
  const depth = chain.length - 1;
  const pathNodes = chain.length === 1 ? chain : chain.slice(0, -1); // root 自身以外は root を除く
  const path = pathNodes.slice().reverse().map(n => n.name || n.id).join(' / ');
  return { depth, path };
}

export class DiagramEditor {
  constructor(root, options = {}) {
    this.root = root;
    this.options = options;
    this.mode = options.mode === 'view' ? 'view' : 'edit';
    this.project = null;        // { project, diagrams[] }（diagrams は正規化済み・単一の真実）
    this.model = null;          // 現在表示中の diagram（project.diagrams の要素への参照）
    this.renderer = null;
    this.projection = 'flat';
    this.selection = null;      // {kind, id}
    this.armedType = null;      // パレットで選択中の追加タイプ
    this.armedEdge = null;      // §49 パレットで選択中のコネクタ（preset 名）
    this.edgeSource = null;     // §49 コネクタの「つなぐ元」（1 回目にクリックした箱）
    this.edgeRoute = 'orthogonal';   // §55 これから引く線の経路（直線・カギ線・角丸カギ線・曲線）
    this.lineStyle = { line: 'thin', head: 'arrow' };   // §59 Basic モードの「素の線」の線種・先端
    this.paletteMode = (() => { try { const m = localStorage.getItem(PALETTE_MODE_KEY); return PALETTE_MODES.some(([x]) => x === m) ? m : 'basic'; } catch { return 'basic'; } })();
    this.drag = null;
    this.navStack = [];         // ドリルダウンの戻り先 diagram ID
    this.virtualSpecs = new Map();  // §7.4 仮想ビュー（view~<nodeId>）の生成元 spec（保存されない）
    this.hist = []; this.histIdx = -1;
    this.pointers = new Map();  // マルチタッチ（ピンチズーム）追跡
    this.pinch = null;
    // G10-B §8: プロジェクト単位テーマのローカル既定（project.theme も meta.theme も無い図の
    // フォールバック）。前回セッションでのトグルをブラウザに残す（他 viewer と同じ localStorage 流儀）。
    try { this.localTheme = localStorage.getItem('de-theme') || null; } catch { this.localTheme = null; }
    // §106 表示言語（端末ごと）。?lang=en|ja が最優先
    try { setDisplayLang(new URLSearchParams(location.search).get('lang') || localStorage.getItem('de-lang') || 'ja'); } catch { setDisplayLang('ja'); }
    // normalize() は meta.theme 未宣言の図へ既定値 'mono-light' を常に補う（model.js 側の既定挙動・
    // 今回は他エージェント所有のため変更しない）ので、ロード直後の生 JSON から「本当に明示された図」
    // だけを diagram.id 単位で覚えておく（resolveTheme が project.theme に譲るかどうかの判定に使う）。
    this.explicitTheme = new Set();
    // §11 対話層 P1: 提案（読むだけ）／判定（localStorage に残す）／プレビュー（派生）。
    // どれもプロジェクトには一切入らない＝projectToJSON はバイト安定のまま（§11.5 の不変条件）。
    this.proposalDoc = null; this.proposalFileName = null; this.proposalSel = null;
    this.preview = null;
    this.verdicts = this.readVerdicts();
    // G15 ロックモード（既定 ON）: 図を読むだけのつもりで触ったときに箱が動いてしまう事故を止める。
    // 止めるのは**キャンバス上の形の編集だけ**（移動 / 結線 / 経由点 / ノード追加 / ラベルの直接編集）。
    // 閲覧系（パン・ズーム・選択・▸ 展開・↗ ドリルダウン・レイヤ遷移）と右ペインの編集は素通りさせる。
    this.locked = this.readLocked();
    // G13: 文字サイズは **最初の normalizeProject より前**に確定させる。派生ノードの自動幅
    // （§7.1 追補）は読み込み時のフォント尺度で決まるので、後から当てると幅だけ古い図になる。
    this.applyTextScale(this.readTextScale(), { rebuild: false, persist: false });
    // §125 1 枠だけの表示（?pane=diagram|flow|text|code）。分割の枠・⧉ で出した別窓がこれで開く
    const pk = options.pane ?? (() => { try { return new URLSearchParams(location.search).get('pane'); } catch { return null; } })();
    this.solo = SOLO_KINDS[pk] ? pk : null;
    // §159 埋め込み（?embed=1）: 中央の図とツアーの吹き出しだけを出す。テーマはライト固定
    const ek = options.embed ?? (() => { try { return new URLSearchParams(location.search).get('embed'); } catch { return null; } })();
    this.embed = ek === true || ek === '1' || ek === 'true';
    // §162 メモの表示（?memo=1）: 描く道具と保存だけを出す軽い画面。テーマはライト固定
    const mk = options.memo ?? (() => { try { return new URLSearchParams(location.search).get('memo'); } catch { return null; } })();
    this.memo = mk === true || mk === '1' || mk === 'true';
    this.penShape = 'free';   // §162 ペンの種類: free（手描き）・line（直線）・arrow（矢印）
    this.buildUI();
    if (this.solo) this.buildSoloBar();
    this.bindEvents();
    this.applyPanelState(this.readPanelState());
    this.applyPaneLayout(this.readPaneLayout());
    // §124 連動表示: 選んだものを focus にして、ほかの窓（⧉ で出した枠）と互いに配る。📌 中は受けない
    this.focus = null; this.focusPinned = false;
    this.focusBus = createFocusBus(location.pathname, f => this.receiveFocus(f));
    if (this.editable) {   // §91
      this.applyFloat(); this.watchFloatSize('left'); this.watchFloatSize('right');
      window.addEventListener('resize', () => this.applyFloat());
    }
  }

  // ─── 文字サイズ（G13・View ▸ 文字サイズ） ───
  readTextScale() {
    try {
      const v = Number(localStorage.getItem(TEXT_SCALE_KEY));
      if (TEXT_SCALE_ITEMS.some(([s]) => s === v)) return v;
    } catch { /* プライベートモード等は既定へ */ }
    return 1;
  }

  // CSS 変数（--de-text-scale）と幅見積り（setNodeFontPx）を同時に動かす。この 2 つがずれると
  // 「箱は広いのに字が小さい／字は大きいのに … で切れる」になる＝正本は 1 つ（基準 px × 倍率）。
  applyTextScale(scale, { rebuild = true, persist = true } = {}) {
    this.textScale = scale;
    document.documentElement.style.setProperty('--de-text-scale', String(scale));
    setNodeFontPx(BASE_NODE_FONT * scale);
    if (persist) { try { localStorage.setItem(TEXT_SCALE_KEY, String(scale)); } catch { /* noop */ } }
    if (!rebuild || !this.project) return;
    // 派生ノードの幅は normalize 時に決まるので、Re-layout と同じ再構築経路を通す
    // （projectToJSON → normalizeProject）。手置き座標は保存形に残っているので保持され、
    // 自動配置ノードだけが新しい幅で置き直される。history:false ＝設定変更は undo 履歴に積まない。
    this.rebuildProject({ history: false });
    this.setStatus(`文字サイズ: ${TEXT_SCALE_ITEMS.find(([s]) => s === scale)?.[1] || scale}`);
  }

  setTextScale(scale) { this.applyTextScale(scale); }

  // ─── G15 ロックモード ───
  // 既定は**ロック**。「図を読むために触ったら箱が動いた」は、undo を知らないと戻せず、
  // しかも動いた事実に気づかないまま保存されうる（markHandPlaced で手置き扱いになる）ため、
  // 既定を安全側に倒す。解除は錠アイコンのボタンか L キーで、選択は端末に残す。
  readLocked() {
    try {
      const v = localStorage.getItem(LOCK_KEY);
      if (v === '0') return false;
      if (v === '1') return true;
    } catch { /* プライベートモード等は既定へ */ }
    return true;
  }

  setLocked(locked, { persist = true } = {}) {
    this.locked = !!locked;
    if (persist) { try { localStorage.setItem(LOCK_KEY, this.locked ? '1' : '0'); } catch { /* noop */ } }
    if (this.drag && this.locked && this.drag.mode !== 'pan') this.drag = null;   // 掴んだままの解除で取り残さない
    if (this.locked) this.disarm?.();
    if (this.viewport) this.viewport.style.cursor = this.canEditGeometry ? 'default' : 'grab';
    this.updateLockButton();
    this.setStatus(this.locked
      ? 'ロック中 — 図は動かせません（閲覧・選択・展開・ドリルダウンは可）。L で解除'
      : (this.isGenerated
        // §44 生成図では「動かせる」だけでなく「動かした分は書き出さないと消える」ことまで言う
        ? '手直しモード — この図は自動生成なので、動かした分は File ▸ Export: 手直し で書き出してください（そのままでは次の再抽出で消えます）'
        : 'ロック解除 — 箱の移動・結線ができます。L で再ロック'));
  }

  toggleLock() {
    // §44 生成図の錠を外すと「手直しモード」に入る。
    //
    // ⚠ 2026-09-29 まではここで**断っていた**（「外しても動かない状態になるだけ」）。断るのが
    //   正しかったのは、手で直した結果に**帰る場所が無かった**から——次の再抽出で必ず消えていた。
    //   overlay は生成図へ id で重ねられる（overlay_merge の mergeDiagramInto）ので、
    //   「直す → 書き出す → overlay へ入れる → 再抽出でも残る」という道は元から通っていた。
    //   足りなかったのはブラウザ側の入口だけなので、断るのをやめて**記録する**ようにした。
    if (this.isGenerated && this.locked) this.beginTweak();
    this.setLocked(!this.locked);
  }

  // ─── §44 手直し（生成図を人が直し、その差分だけを持ち帰る） ───────────────
  // 記録するのは**生成された値との差**だけ。図全体を焼き込むと（複製と同じく）その瞬間から
  // 自動更新に追随しなくなる。差分なら、箱が増えても層が変わっても人の意図だけが残る。
  beginTweak() {
    this.tweakBase = new Map();
    for (const n of this.model.nodes || []) this.tweakBase.set(`n:${n.id}`, { x: n.x, y: n.y });
    for (const e of this.model.edges || []) {
      this.tweakBase.set(`e:${e.id}`, JSON.stringify(e.waypoints || null));
    }
    this.tweakView = this.model.meta.id;
  }

  // いま何件ぶん、生成値から動いているか。書き出す中身そのもの。
  tweakDiff() {
    if (!this.tweakBase || this.tweakView !== this.model?.meta?.id) return { nodes: [], edges: [] };
    const nodes = [], edges = [];
    for (const n of this.model.nodes || []) {
      const b = this.tweakBase.get(`n:${n.id}`);
      if (!b) continue;                                   // 手直し開始後に増えた箱は対象外
      if (Math.round(b.x) !== Math.round(n.x) || Math.round(b.y) !== Math.round(n.y)) {
        nodes.push({ id: n.id, x: Math.round(n.x), y: Math.round(n.y) });
      }
    }
    for (const e of this.model.edges || []) {
      const b = this.tweakBase.get(`e:${e.id}`);
      if (b === undefined) continue;
      const now = JSON.stringify(e.waypoints || null);
      if (now !== b) edges.push({ id: e.id, waypoints: structuredClone(e.waypoints || []) });
    }
    return { nodes, edges };
  }

  tweakCount() { const d = this.tweakDiff(); return d.nodes.length + d.edges.length; }

  // §45 手直しを AI に相談するプロンプト。ループの残り（人 → **AI → 検討** → JSON）の導線。
  // 位置だけ渡しても AI は「なぜ動かしたか」を推せない。**どの層の何が、誰の近くから誰の近くへ
  // 動いたか**を添えて、「rules を直す（分け方が違う）／overlay に位置だけ残す／捨てる」を判断させる。
  // 返答の形は apply.mjs --tweaks の入力そのものに固定する（採った分だけ流し直せば閉じる）。
  tweakReviewPrompt() {
    const d = this.tweakDiff();
    if (!d.nodes.length && !d.edges.length) return null;
    const viewIdNow = this.model.meta.id;
    const nodes = this.model.nodes || [];
    const byId = new Map(nodes.map(n => [n.id, n]));
    const layerName = (id) => (this.model.layers || []).find(l => l.id === id)?.name || id || '—';
    const name = (n) => n ? `${n.label || n.name || n.id}` : '?';
    const moved = new Set(d.nodes.map(n => n.id));
    // 最寄りの（動かしていない）箱。「誰の近くへ寄せたか」が意図のいちばん強い手がかり
    const nearest = (id, x, y) => {
      let best = null, bd = Infinity;
      for (const m of nodes) {
        if (m.id === id || moved.has(m.id)) continue;
        const dd = (m.x - x) ** 2 + (m.y - y) ** 2;
        if (dd < bd) { bd = dd; best = m; }
      }
      return best;
    };
    const rows = d.nodes.map((t) => {
      const n = byId.get(t.id); const b = this.tweakBase.get(`n:${t.id}`);
      const nb = nearest(t.id, b.x, b.y), na = nearest(t.id, t.x, t.y);
      const near = nb?.id === na?.id ? `近くの箱は変わらず（${name(na)}）` : `${name(nb)} の近く → ${name(na)} の近く`;
      return `- \`${t.id}\`「${name(n)}」層=${layerName(n?.layer)} / (${Math.round(b.x)},${Math.round(b.y)}) → (${t.x},${t.y}) / ${near}`;
    });
    const edgeRows = d.edges.map((t) => {
      const e = (this.model.edges || []).find(x => x.id === t.id);
      const end = (p) => name(byId.get(String(p || '').split(':')[0]));   // 端点は "id:port"
      return `- \`${t.id}\`（${end(e?.from)} → ${end(e?.to)}${e?.label ? ` / ${e.label}` : ''}）経由点 ${t.waypoints.length} 個`;
    });
    const frag = { diagrams: [{ meta: { id: viewIdNow }, ...(d.nodes.length ? { nodes: d.nodes } : {}), ...(d.edges.length ? { edges: d.edges } : {}) }] };
    return [
      `# 図の手直しの検討依頼（${this.project?.project?.id || ''} / ${viewIdNow}）`,
      '',
      `自動生成の図「${this.model.meta.title || viewIdNow}」を人が手で直しました。`,
      '生成図は rules（抽出規則）から毎回作り直されます。手直しの 1 件ずつについて、どれに当たるか判断してください。',
      '',
      '- **rules**: 分け方・層・所属が違っていた（位置は症状で、原因は規則）。rules のどこをどう直すかを提案する',
      '- **overlay**: 分け方は正しく、見せ方（配置・線の通り道）だけの好み。位置をそのまま overlay に残す',
      '- **drop**: 意味のない移動（誤操作・微調整）。残さない',
      '',
      `## 動かした箱（${d.nodes.length} 件）`,
      ...(rows.length ? rows : ['- なし']),
      '',
      `## 通り道を変えた線（${d.edges.length} 件）`,
      ...(edgeRows.length ? edgeRows : ['- なし']),
      '',
      ...this.tweakReviewSteps(),
      '',
      '## 手直しの断片（全件）',
      '```json',
      JSON.stringify(frag, null, 1),
      '```',
    ].join('\n');
  }

  // §47 相談文の「やること」。貼られた AI（リポジトリを触れる Claude Code を想定）が
  // **判定 → overlay 分の反映 → 再抽出 → PR** までやりきる手順にする。人が JSON を受け取って
  // もう一度渡す往復をなくすため。rules の変更だけは構造の判断なので、提案で止めて人に返す。
  // パスは graph が持つ project.rebuild（extract.mjs が作ったときの引数）から引く。
  // 無ければ置き場を推測させず <…> のまま渡す（別リポジトリへ持ち出したツールでも嘘を書かない）。
  tweakReviewSteps() {
    const rb = this.project?.project?.rebuild;
    const apply = rb ? `${rb.extract.replace(/extract\.mjs$/, 'apply.mjs')}` : 'bin/apply.mjs';
    const extractCmd = rb
      ? `node ${rb.extract} . ${rb.rules ? `--rules ${rb.rules} ` : ''}--overlay ${rb.overlay} --out ${rb.out}`
      : 'node bin/extract.mjs <repo> --rules <rules.json> --overlay <overlay.json> --out <graph.json>';
    return [
      '## やること（このリポジトリで最後まで実行してください）',
      '1. 1 件ずつ判定し、表にする: id / 判定（rules・overlay・drop）/ 理由 1 行',
      `2. **overlay** と判定したものだけを残した JSON を作業用ファイルに保存し、overlay へ入れる:`,
      `   \`node ${apply} --overlay ${rb?.overlay || '<overlay.json>'} --tweaks <作業用ファイル>\``,
      `3. 再抽出する: \`${extractCmd}\``,
      '4. 図の検証を流し、ブランチにコミットして PR を作る（マージは人の確認を待つ）',
      `5. **rules** と判定したものは**変更せず**、${rb?.rules ? `\`${rb.rules}\` の` : 'rules の'}どこをどう直すかの提案だけを返す（構造の判断は人がする）`,
      '6. **drop** は捨てる。すべて drop なら何も変更せず、その旨だけ返す',
    ];
  }

  askAi() { return this.isGenerated ? this.copyTweakReview() : this.openHandoffDialog(); }

  // ─── §48 人が描いた図を AI に渡す ─────────────────────────────────
  // 流れ: ＋ で図を作る → パレットで描く → 🤖 → 保存先と名前を選ぶ → 依頼文をコピー → AI に貼る。
  // 保存先は 2 つ。① この構造図（overlay の diagrams[]）に足す ② 独立した図として 1 ファイルにする。
  // パスは graph の project.rebuild から引く（§47）。無ければ ② だけを、置き場所未定のまま出す。
  handoffTargets() {
    const rb = this.project?.project?.rebuild;
    if (!rb) return { overlay: null, dir: null };
    const dir = rb.out.includes('/') ? rb.out.slice(0, rb.out.lastIndexOf('/')) : '.';
    return { overlay: rb.overlay, dir };
  }

  // §64 正本に反映: ファイルから開いた（?src=）プロジェクトの「読み込んでからの変更」だけを渡す。
  // 宛先は project.canonical（リポジトリ直下からのパスを宣言したもの）→ ?src= の順。
  // 生成物（project.rebuild を持つ＝抽出器が作る graph）は正本ではないので出さない（§47 の相談へ）。
  reflectSource() {
    if (this.project?.project?.rebuild) return null;
    return this.project?.project?.canonical || this.sourceFile || null;
  }

  reflectChanges() {
    if (!this.baseline) return [];
    return diffProjects(this.baseline, JSON.parse(projectToJSON(this.project)));
  }

  reflectPrompt({ includeProposals = true } = {}) {
    const src = this.reflectSource();
    if (!src) return { error: 'ファイルから開いていないので、反映先の正本が分かりません（?src= で開いてください）' };
    let changes = this.reflectChanges();
    if (!includeProposals) changes = changes.filter(c => c.op !== 'adopt' && c.op !== 'reject');
    if (!changes.length) return { error: '読み込んでから変更がありません' };
    const isDecision = (c) => c.op === 'adopt' || c.op === 'reject';
    const edits = changes.filter(c => !isDecision(c)), decisions = changes.filter(isDecision);
    const title = this.project.project.title || this.project.project.id;
    return [
      `# 正本への反映依頼（${title}）`,
      '',
      `正本: \`${src}\`${this.project.project.canonical ? '' : '（図ツールを ?src= で開いたときのパス。ページからの相対）'}`,
      `図ツールで人が直した、**読み込んでからの変更だけ**です（${changes.length} 件）。このとおりに正本へ反映してください。`,
      '',
      `## 変更（${edits.length} 件）`,
      ...(edits.length ? formatProjectDiff(edits) : ['- なし']),
      ...(decisions.length ? ['', `## 提案の判定（${decisions.length} 件・残した＝採用／消した＝却下）`, ...formatProjectDiff(decisions)] : []),
      '',
      '## やること（このリポジトリで実行してください）',
      '1. 上の変更を正本に**書き換えずにそのまま**適用する（言い回しを整えない・ついでに他を直さない）',
      '2. 文言（label / name）・属性（props）は graph のノードへ、移動・大きさ・見た目は図（diagrams）の箱へ入れる。正本の形に決まりがあればそれに従う',
      '3. `+` の新しい箱は graph のノードとして足し、parent の下につなぐ。id は正本の決まりに合わなければ付け直し、付けた id を返す',
      '4. 提案の採用は proposal の印を外す・却下はそのノードと線を消す',
      '5. 気づいたこと（代案・弱い所）は正本に入れず、返答の別枠で出す',
      '6. 正本の決まり（作り直し・検査）があれば流し、変えた id を短く返す',
      '',
      '## 変更（機械可読）',
      '```json',
      `{"source": ${JSON.stringify(src)}, "changes": [`,
      changes.map(c => ' ' + JSON.stringify(c)).join(',\n'),
      ']}',
      '```',
    ].join('\n');
  }

  openHandoffDialog() {
    if (!this.model?.nodes?.length) { this.setStatus('図が空です（パレットから箱を置いてから）', true); return null; }
    this.closeMenus?.();
    document.querySelector('.de-modal-overlay')?.remove();
    const t = this.handoffTargets();
    const overlay = document.createElement('div'); overlay.className = 'de-modal-overlay'; overlay.dataset.role = 'handoff';
    const box = document.createElement('div'); box.className = 'de-modal';
    const head = document.createElement('div'); head.className = 'de-modal-head';
    head.innerHTML = '<b>この図を AI に渡す</b>';
    const body = document.createElement('div'); body.className = 'de-modal-body de-handoff';
    const field = (label, input) => { const l = document.createElement('label'); l.className = 'de-handoff-field'; l.append(label, input); return l; };
    const title = document.createElement('input'); title.type = 'text'; title.value = this.model.meta.title || this.model.meta.id; title.dataset.role = 'handoff-title';
    const id = document.createElement('input'); id.type = 'text'; id.value = this.model.meta.id; id.dataset.role = 'handoff-id';
    id.placeholder = '英数字と _ -（ファイル名・URL に使う）';
    const radio = (value, text, hint, enabled) => {
      const l = document.createElement('label'); l.className = 'de-handoff-dest';
      const r = document.createElement('input'); r.type = 'radio'; r.name = 'de-handoff-dest'; r.value = value; r.disabled = !enabled;
      r.dataset.role = `handoff-dest-${value}`;
      const span = document.createElement('span'); span.innerHTML = `<b>${text}</b><br><small>${hint}</small>`;
      l.append(r, span); return { l, r };
    };
    const esc = (x) => String(x).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    // §64 正本に反映（ファイルから開いたときだけ。既定はこれ）
    const src = this.reflectSource();
    const changes = src ? this.reflectChanges() : [];
    const nDecision = changes.filter(c => c.op === 'adopt' || c.op === 'reject').length;
    const dR = radio('reflect', '正本に反映', `<code>${esc(src || '')}</code> へ、読み込んでからの変更 ${changes.length} 件だけを渡す`, !!src);
    const inOverlay = this.project.project.rebuild && !this.isGenerated;
    const dA = radio('overlay', 'この構造図に追加', t.overlay ? `<code>${t.overlay}</code> の diagrams[]。VIEWS に並び、既存の箱とつなげられる` : '保存先が分からない（graph に rebuild が無い）', !!inOverlay);
    const dB = radio('file', '新しく保存（独立した図）', t.dir ? `<code>${t.dir}/&lt;id&gt;.json</code>。この構造図と関係のない話題向け` : '置き場所は AI に決めてもらう', true);
    (src ? dR.r : inOverlay ? dA.r : dB.r).checked = true;
    const err = document.createElement('div'); err.className = 'de-handoff-err'; err.dataset.role = 'handoff-err';
    // 反映の中身（送る前に人が見られるように）
    const rBox = document.createElement('div'); rBox.className = 'de-reflect'; rBox.dataset.role = 'reflect-preview';
    const pre = document.createElement('pre'); pre.className = 'de-open-pre';
    pre.textContent = changes.length ? formatProjectDiff(changes).join('\n') : '（読み込んでから変更がありません）';
    const propL = document.createElement('label'); propL.className = 'de-reflect-opt';
    const propC = document.createElement('input'); propC.type = 'checkbox'; propC.checked = true; propC.dataset.role = 'reflect-proposals';
    propL.append(propC, ` 提案の判定（${nDecision} 件）も送る ── 残した提案＝採用・消した提案＝却下`);
    rBox.append(pre);
    if (nDecision) rBox.append(propL);
    const fTitle = field('名前（図のタイトル）', title), fId = field('id', id);
    // ファイルから開いていない（または生成物の）ときは「正本に反映」を出さない＝従来の 2 択のまま
    body.append(...(src ? [dR.l] : []), dA.l, dB.l, rBox, fTitle, fId, err);
    const sync = () => { const r = dR.r.checked; rBox.hidden = !r; fTitle.hidden = r; fId.hidden = r; err.textContent = ''; };
    for (const x of [dR, dA, dB]) x.r.addEventListener('change', sync);
    sync();
    const foot = document.createElement('div'); foot.className = 'de-modal-foot';
    const cancel = this.btn('やめる', () => overlay.remove());
    const go = this.btn('依頼文をコピー', async () => {
      if (dR.r.checked) {
        const text = this.reflectPrompt({ includeProposals: propC.checked });
        if (typeof text !== 'string') { err.textContent = text.error; return; }
        overlay.remove();
        await this.copyOrDownload(text, 'reflect.handoff.md', '正本への反映依頼をコピーしました（AI に貼ると、変更だけを正本に入れます）');
        return;
      }
      const dest = dA.r.checked ? 'overlay' : 'file';
      const text = this.viewHandoffPrompt({ dest, id: id.value.trim(), title: title.value.trim() });
      if (typeof text !== 'string') { err.textContent = text.error; return; }
      overlay.remove();
      await this.copyOrDownload(text, `${id.value.trim()}.handoff.md`, 'AI への取り込み依頼をコピーしました（Claude Code に貼ると、保存して PR まで進めます）');
    });
    go.className = 'de-btn accent'; go.dataset.role = 'handoff-copy';
    foot.append(cancel, go);
    box.append(head, body, foot); overlay.appendChild(box);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
    return overlay;
  }

  // 依頼文。{ error } を返したら人に直してもらう（AI に誤った名前を渡さない）
  viewHandoffPrompt({ dest, id, title }) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id || '')) return { error: 'id は英数字・_・- だけにしてください（ファイル名と URL に使います）' };
    if (id !== this.model.meta.id && this.project.diagrams.some(d => d.meta.id === id)) return { error: `id '${id}' は既にあります` };
    const t = this.handoffTargets();
    const rb = this.project?.project?.rebuild;
    const view = JSON.parse(toJSON(this.model));
    view.meta = { ...view.meta, id, title: title || id };
    delete view.meta.generated;
    const byId = new Map(view.nodes.map(n => [n.id, n]));
    const nm = (ref) => { const n = byId.get(String(ref || '').split(':')[0]); return n ? (n.label || n.id) : '?'; };
    const boxes = view.nodes.map(n => `- ${n.label || n.id}${n.sublabel ? `（${n.sublabel}）` : ''}`);
    const lines = (view.edges || []).map(e => `- ${nm(e.from)} → ${nm(e.to)}${e.label ? `：${e.label}` : ''}`);
    const replacing = this.loadedViewIds?.has(this.model.meta.id) && id === this.model.meta.id;
    let steps, payload;
    if (dest === 'overlay') {
      const apply = rb.extract.replace(/extract\.mjs$/, 'apply.mjs');
      payload = { diagrams: [view] };
      steps = [
        `1. 下の JSON を作業用ファイルに保存し、overlay へ入れる: \`node ${apply} --overlay ${t.overlay} --views <作業用ファイル>${replacing ? ' --replace' : ''}\``,
        replacing ? '   （この図は既にあるので描き直し＝ --replace で置き換える）' : '   （同じ id が既にあると断られる。そのときは id を変えるか、描き直しなら --replace）',
        `2. 再抽出する: \`node ${rb.extract} . ${rb.rules ? `--rules ${rb.rules} ` : ''}--overlay ${rb.overlay} --out ${rb.out}\``,
      ];
    } else {
      const path = t.dir ? `${t.dir}/${id}.json` : `<置き場所>/${id}.json`;
      payload = { project: { id: `DGP-${id.toUpperCase()}`, title: title || id, entry: id }, diagrams: [view] };
      steps = [
        `1. 下の JSON をそのまま \`${path}\` として保存する${t.dir ? '' : '（置き場所はリポジトリの規約に従って決め、理由を一言添える）'}`,
        '   （同名のファイルが既にあれば上書きせず、別の id を提案して止まる）',
      ];
    }
    return [
      `# 図の取り込み依頼（${title || id}）`,
      '',
      `ブラウザで人が描いた図です。${dest === 'overlay' ? 'この構造図の VIEWS に 1 枚として足してください。' : '独立した図として保存してください。'}`,
      '',
      `## 箱（${boxes.length} 個）`, ...boxes, '',
      `## 線（${lines.length} 本）`, ...(lines.length ? lines : ['- なし']), '',
      '## やること（このリポジトリで最後まで実行してください）',
      '0. まず保存先が合っているかを確かめる。図の中身が保存先に合わない（例: このリポジトリと関係のない話題なのに構造図へ足そうとしている）なら、**何も変更せず**、理由と別の置き場所を提案して止まる',
      ...steps,
      `${dest === 'overlay' ? '3' : '2'}. 検証を流し、ブランチにコミットして PR を作る（マージは人の確認を待つ）`,
      `${dest === 'overlay' ? '4' : '3'}. 箱の名前や線の向きに明らかな誤りがあれば、直さずに指摘だけ返す（図は人の意図そのもの）`,
      '',
      '## 図の JSON',
      '```json', JSON.stringify(payload, null, 1), '```',
    ].join('\n');
  }

  // クリップボードが使えない所（埋め込み・権限なし）では、選んでコピーできる欄を出す。
  // ファイルへの書き出しは欄の下の予備（ダウンロードが動かない埋め込みがあるため、既定にしない・§64）
  async copyOrDownload(text, filename, okMsg) {
    try { await navigator.clipboard.writeText(text); this.setStatus(okMsg); }
    catch { this.showCopyFallback(text, filename); }
    return text;
  }

  showCopyFallback(text, filename) {
    document.querySelector('.de-modal-overlay')?.remove();
    const overlay = document.createElement('div'); overlay.className = 'de-modal-overlay'; overlay.dataset.role = 'copy-fallback';
    const box = document.createElement('div'); box.className = 'de-modal';
    const head = document.createElement('div'); head.className = 'de-modal-head';
    head.innerHTML = '<b>コピーできませんでした</b> ── 下の文を全部選んでコピーし、AI に貼ってください';
    const body = document.createElement('div'); body.className = 'de-modal-body';
    const ta = document.createElement('textarea'); ta.className = 'de-copy-text'; ta.readOnly = true; ta.value = text; ta.dataset.role = 'copy-text';
    body.appendChild(ta);
    const foot = document.createElement('div'); foot.className = 'de-modal-foot';
    const dl = this.btn('ファイルに書き出す', () => downloadText(filename, text, 'text/markdown'));
    const sel = this.btn('全部選ぶ', () => { ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length); });
    const close = this.btn('閉じる', () => overlay.remove()); close.className = 'de-btn accent';
    foot.append(dl, sel, close);
    box.append(head, body, foot); overlay.appendChild(box);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
    ta.focus(); ta.select();
    this.setStatus('コピーできないので、選んでコピーする欄を出しました');
    return overlay;
  }

  // クリップボードへ（スマホでもそのまま AI に貼れる）。使えなければファイルに落とす。
  async copyTweakReview() {
    const text = this.tweakReviewPrompt();
    if (!text) { this.setStatus('手直しがありません（箱や経由点を動かしてから）', true); return null; }
    try { await navigator.clipboard.writeText(text); this.setStatus('AI への相談文をコピーしました（手直しの意図を rules / overlay / drop に振り分けさせる）'); }
    catch { this.showCopyFallback(text, `${this.model.meta.id}.tweaks.review.md`); }
    return text;
  }

  // overlay 断片として書き出す。**そのまま apply.mjs --tweaks に渡せる形**にする
  // （人が手で貼り替える工程を挟まない＝写し間違いが起きない）。
  exportTweaks() {
    const d = this.tweakDiff();
    if (!d.nodes.length && !d.edges.length) { this.setStatus('手直しがありません（箱や経由点を動かしてから書き出してください）', true); return null; }
    const viewIdNow = this.model.meta.id;
    const doc = {
      _comment: `${this.project.project.id} / ${viewIdNow} の手直し（GRAPH_CONTRACT.md §44）。`
        + `node bin/apply.mjs --overlay <overlay.json> --tweaks <このファイル> で overlay へ入り、`
        + `再抽出しても残る。位置は生成値との差だけを持つ。`,
      diagrams: [{ meta: { id: viewIdNow }, ...(d.nodes.length ? { nodes: d.nodes } : {}), ...(d.edges.length ? { edges: d.edges } : {}) }],
    };
    downloadText(`${viewIdNow}.tweaks.json`, JSON.stringify(doc, null, 1), 'application/json');
    this.setStatus(`手直し ${d.nodes.length + d.edges.length} 件を書き出しました（apply.mjs --tweaks で overlay へ）`);
    return doc;
  }

  // §18.2 出口②: 生成図を複製して手描き図（authored）にする。
  // 以後この図は追随しない代わりに自由に編集できる。元がどれで、そのときの中身が何だったかを
  // 残しておき、**元が変わったら知らせる**（これが無いと複製した瞬間から静かに腐る。
  // まさに手書きの System Overview がその状態だった）。
  forkGeneratedView() {
    const src = this.model;
    if (!src?.meta?.generated) { this.setStatus('この図は生成図ではありません', true); return null; }
    const base = `${src.meta.id}_fork`;
    let id = base, n = 2;
    while (this.project.diagrams.some(d => d.meta.id === id)) id = `${base}${n++}`;
    // 派生ノード/エッジを「手で置いたもの」として焼き込む（位置も含めて固定＝以後追随しない）
    const freeze = x => {
      const c = structuredClone(x);
      for (const k of Object.keys(c)) if (k.startsWith('__')) delete c[k];
      return c;
    };
    const spec = {
      meta: {
        id, title: `${src.meta.title}（複製・手描き）`,
        projection: src.meta.projection || 'flat',
        caption: `${src.meta.id} を複製して手描きにした図。以後は自動で追随しない。`,
        forkedFrom: src.meta.id,
        forkedAtHash: viewContentHash(src),
      },
      layers: structuredClone(src.layers || []),
      nodes: src.nodes.map(freeze),
      edges: src.edges.map(freeze),
      groups: (src.groups || []).filter(g => !g.__derived).map(freeze),
    };
    this.project.diagrams.push(spec);
    this.pushHistory();
    this.rebuildProject({ history: false });
    this.goToDiagram(id);
    this.setStatus(`${id} として複製しました。この図は手描き扱いになり、自動では追随しません`);
    return id;
  }

  updateLockButton() {
    const b = this.lockBtn;
    if (!b) return;
    // G16: 絵文字ではなく線画アイコン（OS が鍵を黄色で描くと単色の UI から浮く）
    b.textContent = '';
    b.appendChild(iconSVG(document, this.locked ? 'shield-lock' : 'lock-open', 17));
    b.classList.toggle('active', this.locked);
    if (this.askAiBtn) {
      this.askAiBtn.title = this.isGenerated
        ? '手直しを AI に相談（rules / overlay / drop に振り分ける依頼文をコピー）'
        : 'この図を AI に渡す（保存先を選んで、取り込み依頼文をコピー）';
    }
    if (this.isGenerated) {
      // §44 以後、生成図も錠を外せる（手直しモード）。旧文言「編集不可」は §44 で嘘になっていた
      b.title = this.locked
        ? '自動生成の図（ロック中）。L で外すと手直しモード — 直した位置は書き出さないと次の再抽出で消える'
        : '手直しモード: 箱や線を動かせる。File ▸ Export: 手直し で書き出す（L でロック）';
      b.dataset.generated = '1';
    } else {
      b.title = this.locked ? 'ロック中: 図は動かせない（L で解除）' : 'ロック解除中: 箱を動かせる（L でロック）';
      delete b.dataset.generated;
    }
    b.setAttribute('aria-pressed', String(this.locked || this.isGenerated));
  }

  // キャンバス上で形を編集してよいか。ロック中はここが false になり、
  // 移動 / 結線 / 経由点 / ノード追加 / ラベル直接編集がすべて発火しない。
  // §44 生成図でも、錠を外していれば幾何は触れる（差分は手直しとして持ち帰れるため）。
  // 触れないのは 2.5D/3D（見るための投影）と、閲覧専用パッケージのとき。
  get canEditGeometry() { return this.editable && this.projection === 'flat' && !this.locked; }

  // §24 右ペインの編集欄を出すかどうか。**幾何とは別の判定**にする ——
  // 箱を掴んで動かせるのは flat だけだが、ラベル・種別・説明を直すのは 2.5D を見ながらでも
  // 成立する。canEditGeometry を流用すると「2.5D で見ている間だけ説明が編集できない」という
  // 説明のつかない状態になる（実際それで検査が 1 件落ちた）。
  get canEditContent() { return this.editable && !this.locked && !this.isGenerated; }

  // §18.2: 宣言から作られた図か。生成図はその場では直せない。
  // 直しても**次の再抽出で必ず消える**（しかも黙って消える）＝「編集できる」は自由ではなく罠。
  // 出口は 2 つだけ用意する: ① 規則（rules）を直す ② 複製して手描き図へ昇格させる。
  get isGenerated() { return !!this.model?.meta?.generated; }

  // ─── パネル折りたたみ（携帯対応） ───
  readPanelState() {
    try {
      const s = JSON.parse(localStorage.getItem('de-panels') || 'null');
      if (s) return s;
    } catch { /* localStorage 不可は既定へ */ }
    const narrow = window.innerWidth < 900; // 携帯は既定でキャンバス全面
    return { sidebar: narrow, json: narrow };
  }

  applyPanelState(state) {
    this.panelState = state;
    this.sidebar?.classList.toggle('de-collapsed', !!state.sidebar);
    this.jsonPanel?.classList.toggle('de-collapsed', !!state.json);
    // モバイルのオーバーレイはツールバーの下から始める
    const mobile = matchMedia('(max-width: 720px)').matches;
    if (this.sidebar) this.sidebar.style.top = mobile ? `${this.header?.offsetHeight || 0}px` : '';
    if (this.jsonPanel) this.jsonPanel.style.top = '';   // §84 携帯では下からのシート（CSS が位置を決める）
    this.body?.classList.toggle('de-sheet-open', mobile && !state.json);
    if (mobile) this.keepSelectionInView();
    try { localStorage.setItem('de-panels', JSON.stringify(state)); } catch { /* noop */ }
    // ☰ / { } で丸ごと隠したペインの掴み手も一緒に消す（残すとキャンバスの縁に 6px の帯が浮く）
    if (this.paneLayout) this.applyPaneLayout(this.paneLayout, { persist: false });
  }

  togglePanel(which) {
    this.applyPanelState({ ...this.panelState, [which]: !this.panelState[which] });
  }

  // ─── 左右ペインの幅とレール折りたたみ（G13） ───
  // 幅は端末ごとの好みなので localStorage（de-leftw / de-rightw）、レールは de-rails。
  readPaneLayout() {
    const num = (k, dflt) => {
      try { const v = Number(localStorage.getItem(k)); if (Number.isFinite(v) && v >= PANE_MIN_W) return v; } catch { /* noop */ }
      return dflt;
    };
    // 既定は**左ペインを畳む**（2026-09-21・ユーザー要望）。初見で図そのものが主役になる。
    // 左は MODEL の木＝網羅の一覧で、読むときは要るが開いた瞬間に要るものではない。
    // 一度でも開閉すれば localStorage(de-rails) の値が勝つので、好みは保持される。
    // ⚠ `.de-railed > * { display: none }` なので、畳んでいる間は左ペインの要素を
    //   **クリックできない**（querySelectorAll では見つかる）。検査が左ペインを操作するときは
    //   先に開くこと（verify.mjs の openLeftPane ヘルパ）。
    let rails = { left: true, right: false };
    try { rails = Object.assign(rails, JSON.parse(localStorage.getItem(RAIL_KEY) || 'null') || {}); } catch { /* noop */ }
    return { left: num(PANE_WIDTH_KEYS.left, SIDE_W), right: num(PANE_WIDTH_KEYS.right, SIDE_W), rails };   // §133 右は既定 300px（旧 380）
  }

  paneEl(side) { return side === 'left' ? this.sidebar : this.jsonPanel; }

  // 幅は inline で当てる（CSS の min-width/max-width より強い＝180px まで詰められる）。
  // 携帯（<=720px）はペインが position:fixed のオーバーレイなので inline 幅を**剥がす**。
  // 当てたままにすると left:18vw + width:380px で本文が画面幅を越え、横スクロールが出る。
  applyPaneLayout(layout, { persist = true } = {}) {
    this.paneLayout = layout;
    const mobile = matchMedia('(max-width: 720px)').matches;
    for (const side of ['left', 'right']) {
      const el2 = this.paneEl(side);
      if (!el2) continue;
      const railed = !!layout.rails[side];
      const floating = this.isFloating() && !mobile;
      el2.classList.toggle('de-railed', railed && !mobile && !floating);
      if (floating) { this.placeFloat(side); continue; }   // §91 パネルの大きさはパネル自身が持つ
      const w = mobile ? '' : `${railed ? RAIL_W : Math.round(layout[side])}px`;
      el2.style.width = w; el2.style.minWidth = w; el2.style.maxWidth = w;
      el2.style.left = el2.style.top = el2.style.height = '';
      // §107 携帯の左ペインはヘッダの下から（top を剥がしたままだとヘッダの裏に潜り、MODEL / VIEWS のタブが隠れる）
      if (mobile && side === 'left') el2.style.top = `${this.header?.offsetHeight || 0}px`;
      const split = this.splitters?.[side];
      if (split) {
        split.classList.toggle('de-collapsed', !!this.panelState?.[side === 'left' ? 'sidebar' : 'json']);
        const btn = split.querySelector('.de-hsplit-btn');
        if (btn) {
          const open = side === 'left' ? '‹' : '›';       // ペイン側を向く＝畳む
          const shut = side === 'left' ? '›' : '‹';       // キャンバス側を向く＝戻す
          btn.textContent = railed ? shut : open;
          btn.title = `${side === 'left' ? '左' : '右'}ペインを${railed ? '開く' : '畳む'}`;
          btn.dataset.railed = railed ? '1' : '0';
        }
      }
    }
    if (persist) {
      try {
        localStorage.setItem(PANE_WIDTH_KEYS.left, String(Math.round(layout.left)));
        localStorage.setItem(PANE_WIDTH_KEYS.right, String(Math.round(layout.right)));
        localStorage.setItem(RAIL_KEY, JSON.stringify(layout.rails));
      } catch { /* プライベートモード等は黙ってスキップ */ }
    }
    this.refitCanvas();
  }

  // キャンバスの寸法追従（ResizeObserver と同じ経路を明示的に呼ぶ）。ペインの開閉・幅変更のあと、
  // グリッドとレンダラのビューポートを描き直さないと 3D/2.5D が古い比率のまま残る。
  refitCanvas() {
    this.renderer?.drawGrid?.();
    this.renderer?.resize?.();
  }

  setPaneWidth(side, w) {
    const clamped = Math.max(PANE_MIN_W, Math.min(paneMaxW(), w));
    this.applyPaneLayout({ ...this.paneLayout, [side]: clamped });
  }

  toggleRail(side) {
    const rails = { ...this.paneLayout.rails, [side]: !this.paneLayout.rails[side] };
    this.applyPaneLayout({ ...this.paneLayout, rails });
  }

  // 左右ペインの内側の縁に置く掴み手（.de-vsplit の横版）。ドラッグ＝幅、
  // 中央のシェブロン・クリックとハンドルのダブルクリック＝レールへ畳む／戻す。
  // ─── §91 ペイン ⇄ 浮かぶパネル ───
  // 場面: STL を開いている・3D 投影なら 'stl'、それ以外は 'diagram'。既定は図＝ペイン、3D・STL＝パネル。
  // ▣ はその場面の形だけを切り替え、ブラウザに覚えさせる。携帯（<=720px）はいつもペイン（今のまま）
  floatScene() { return this.stlOpen || this.projection === 'webgl' ? 'stl' : 'diagram'; }
  readFloatPrefs() {
    let v = {};
    try { v = JSON.parse(localStorage.getItem(FLOAT_KEY) || 'null') || {}; } catch { /* noop */ }
    return { ...FLOAT_DEFAULT, ...v };
  }
  isFloating() {
    if (this.solo || !this.editable || matchMedia('(max-width: 720px)').matches) return false;
    return !!this.readFloatPrefs()[this.floatScene()];
  }
  toggleFloat() {
    const prefs = this.readFloatPrefs(), k = this.floatScene();
    prefs[k] = !prefs[k];
    try { localStorage.setItem(FLOAT_KEY, JSON.stringify(prefs)); } catch { /* noop */ }
    this.applyFloat();
    requestAnimationFrame(() => this.fitView());   // §92 空いた（狭まった）幅に収め直す
    this.syncLayoutScreen();   // §132
  }
  applyFloat() {
    const on = this.isFloating();
    this.body?.classList.toggle('de-float', on);
    if (this.floatBtn) {
      this.floatBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      this.floatBtn.title = on ? 'パネルをペインに戻す（左右に並べる）' : 'ペインを浮かぶパネルにする（図の上に重ねる・ドラッグで動かせる）';
      this.floatBtn.hidden = matchMedia('(max-width: 720px)').matches;
    }
    if (this.paneLayout) this.applyPaneLayout(this.paneLayout, { persist: false });
  }
  readFloatPos() {
    try { return JSON.parse(localStorage.getItem(FLOAT_POS_KEY) || 'null') || {}; } catch { return {}; }
  }
  saveFloatPos(side, patch) {
    const all = this.readFloatPos();
    all[side] = { ...(all[side] || {}), ...patch };
    try { localStorage.setItem(FLOAT_POS_KEY, JSON.stringify(all)); } catch { /* noop */ }
  }
  // パネルを本体の中へ置く。位置を覚えていなければ、左は左上・右は右上。はみ出す分は中へ戻す
  placeFloat(side) {
    const el = this.paneEl(side), host = this.body;
    if (!el || !host) return;
    const H = host.clientHeight || 600, W = host.clientWidth || 1000, m = 12;
    const st = this.readFloatPos()[side] || {};
    // §92 左は上下 2 枚（一覧と図）で高さいっぱい。右は上下に余白を取って短め
    const w = Math.min(Math.max(PANE_MIN_W, st.w || SIDE_W), W - 2 * m);   // §133 左右とも既定 300px（左はユーザー「狭すぎる・せめて右と同じ」）
    // §113 右は上を下げて短め。§122 下端は左の欄と同じ高さ（H − m − 24）にそろえる（ユーザー「下端が上すぎる」）。
    //   上端は画面の 2 割（§113 と同じ）。前に覚えた高さが長くても左の下端で切る
    const bottom = H - m - 24;
    let y = Number.isFinite(st.y) ? st.y : m;   // §133 右も左と同じく上端から（縦に長く）
    const h = side === 'left' ? Math.min(Math.max(120, st.h || H - 2 * m - 24), H - 2 * m)   // 左は下のステータス行を空ける
      : Math.min(Math.max(120, st.h || bottom - y), Math.max(120, bottom - y), H - 2 * m);
    let x = Number.isFinite(st.x) ? st.x : (side === 'left' ? m : W - w - m);
    x = Math.min(Math.max(0, x), Math.max(0, W - 60)); y = Math.min(Math.max(0, y), Math.max(0, H - 36));
    el.style.width = `${w}px`; el.style.minWidth = ''; el.style.maxWidth = '';
    el.style.left = `${Math.round(x)}px`; el.style.top = `${Math.round(y)}px`;
    el.style.height = st.min ? '' : `${h}px`;
    el.classList.toggle('de-float-min', !!st.min);
    const btn = el.querySelector(':scope > .de-floathead [data-role="float-min"]');
    if (btn) { btn.textContent = st.min ? '▸' : '▾'; btn.title = st.min ? 'ひらく' : 'たたむ'; }
    this.syncLayoutScreen();   // §132 パネルの幅・たたみで空きの形が変わる
  }
  // §132 図を出す空き（浮かぶパネルの外）の横/縦。詰める形はこれを 4 段（3:4・1:1・3:2・16:9）に丸めて決める
  layoutScreenNow() {
    const vp = this.viewport;
    if (!vp) return null;
    const r = vp.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const ins = this.floatInsets(vp);
    const w = r.width - ins.left - ins.right;
    return w > 0 ? w / r.height : null;
  }
  // 空きの形が別の段に変わったら、自動で置いた箱だけ置き直す（手で置いた箱は動かない）
  syncLayoutScreen() {
    clearTimeout(this._screenT);
    this._screenT = setTimeout(() => {
      const r = this.layoutScreenNow();
      if (!r || !this.project || this.stlOpen) return;
      // 携帯は下のシートの開閉で空きが変わるので置き直さない（読み込んだときの形のまま）。手描きだけの図も置き直さない
      if (matchMedia('(max-width: 720px)').matches) return;
      if (!(this.model?.nodes || []).some(n => n.__autoPos)) return;   // 今の図が手描きだけなら触らない（図を開いたときに測り直す）
      if (setLayoutScreen(r)) { this.rebuildProject({ history: false }); requestAnimationFrame(() => this.fitView()); }
    }, 250);
  }
  // §91/§92 浮かぶパネルが box の左右にどれだけ重なっているか（Fit・名前ラベルが避ける幅）。たたんだパネルは数えない
  floatInsets(box) {
    if (!box || !this.isFloating()) return { left: 0, right: 0 };
    const sr = box.getBoundingClientRect(), out = { left: 0, right: 0 };
    for (const [side, el] of [['left', this.sidebar], ['right', this.jsonPanel]]) {
      if (!el || el.classList.contains('de-collapsed') || el.classList.contains('de-float-min')) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.bottom < sr.top || r.top > sr.bottom) continue;
      if (side === 'left') out.left = Math.max(0, r.right - sr.left) + 12; else   // §166 左は端に付いた固定ペイン。図との間に 12px の余白を残す
         out.right = Math.max(0, sr.right - r.left);
    }
    return out;
  }

  // パネルの見出し（掴んで動かす・▾ でたたむ）。ペインの間は CSS で隠す
  buildFloatHead(side, title) {
    const head = document.createElement('div'); head.className = 'de-floathead'; head.dataset.role = `float-head-${side}`;
    const t = document.createElement('span'); t.className = 'de-floathead-t'; t.textContent = title;
    const min = document.createElement('button'); min.type = 'button'; min.className = 'de-floathead-btn'; min.dataset.role = 'float-min';
    min.textContent = '▾'; min.title = 'たたむ';
    min.addEventListener('click', (e) => {
      e.stopPropagation();
      this.saveFloatPos(side, { min: !this.readFloatPos()[side]?.min });
      this.placeFloat(side);
    });
    head.append(t, min);
    // §92 内側の縁を掴んで横幅を変える（左のパネルは右の縁、右のパネルは左の縁）
    queueMicrotask(() => {
      const el = this.paneEl(side);
      if (!el || el.querySelector(':scope > .de-floatedge')) return;
      const edge = document.createElement('div'); edge.className = `de-floatedge de-floatedge-${side}`; edge.dataset.role = `float-edge-${side}`;
      edge.title = 'ドラッグで幅を変える';
      edge.addEventListener('pointerdown', (e) => {
        if (!this.isFloating()) return;
        const r0 = el.getBoundingClientRect(), hr = this.body.getBoundingClientRect(), x0 = e.clientX;
        const move = (ev) => {
          const dx = ev.clientX - x0;
          if (side === 'left') el.style.width = `${Math.round(Math.min(Math.max(PANE_MIN_W, r0.width + dx), hr.width - (r0.left - hr.left) - 8))}px`;
          else {
            const w = Math.round(Math.min(Math.max(PANE_MIN_W, r0.width - dx), r0.right - hr.left - 8));
            el.style.width = `${w}px`; el.style.left = `${Math.round(r0.right - hr.left - w)}px`;
          }
        };
        const up = () => {
          window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
          const r = el.getBoundingClientRect();
          this.saveFloatPos(side, { w: Math.round(r.width), x: Math.round(r.left - hr.left) });
          this.stlOpen?.scene?.refresh?.();
        };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
        e.preventDefault(); e.stopPropagation();
      });
      el.appendChild(edge);
    });
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button') || !this.isFloating()) return;
      const el = this.paneEl(side), r = el.getBoundingClientRect(), hr = this.body.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (ev) => {
        el.style.left = `${Math.round(Math.min(Math.max(0, ev.clientX - hr.left - dx), hr.width - 60))}px`;
        el.style.top = `${Math.round(Math.min(Math.max(0, ev.clientY - hr.top - dy), hr.height - 36))}px`;
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        this.saveFloatPos(side, { x: parseFloat(el.style.left), y: parseFloat(el.style.top) });
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      e.preventDefault();
    });
    return head;
  }
  // パネルの右下の角で大きさを変えたら覚える（CSS resize の結果を拾う）
  watchFloatSize(side) {
    const el = this.paneEl(side);
    if (!el || typeof ResizeObserver === 'undefined') return;
    let t = null;
    new ResizeObserver(() => {
      if (!this.isFloating() || el.classList.contains('de-float-min')) return;
      clearTimeout(t);
      t = setTimeout(() => {
        if (!this.isFloating() || el.classList.contains('de-float-min')) return;   // 待つ間にたたんだ・ペインへ戻した
        const r = el.getBoundingClientRect(); if (r.width && r.height) this.saveFloatPos(side, { w: Math.round(r.width), h: Math.round(r.height) });
      }, 200);
    }).observe(el);
  }

  buildHSplit(side) {
    const split = document.createElement('div');
    split.className = 'de-hsplit'; split.dataset.role = `hsplit-${side}`; split.dataset.side = side;
    const btn = document.createElement('button');
    btn.className = 'de-hsplit-btn'; btn.dataset.role = `pane-toggle-${side}`; btn.type = 'button';
    btn.addEventListener('click', (e) => { e.stopPropagation(); this.toggleRail(side); });
    split.appendChild(btn);
    let startX = 0, startW = 0;
    const onMove = (e) => {
      const dx = e.clientX - startX;
      this.setPaneWidth(side, side === 'left' ? startW + dx : startW - dx);
    };
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    split.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.de-hsplit-btn')) return;       // シェブロンはクリックに譲る
      if (this.paneLayout?.rails[side]) return;             // 畳んである間は掴めない
      startX = e.clientX; startW = this.paneEl(side).getBoundingClientRect().width;
      window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
      e.preventDefault();                                    // ドラッグ中に本文が選択されるのを止める
    });
    // ハンドルのダブルクリックもトグル。ただしシェブロン上は click が 2 回走っているので
    // ここで拾うと 3 回切り替わって「押しても戻る」になる（バブリング元を見て除外する）
    split.addEventListener('dblclick', (e) => {
      if (e.target.closest('.de-hsplit-btn')) return;
      e.preventDefault(); this.toggleRail(side);
    });
    (this.splitters ||= {})[side] = split;
    return split;
  }

  get editable() { return this.mode === 'edit'; }
  get currentId() { return this.model?.meta.id; }

  // ─── プロジェクト入出力 ───
  // source: ファイルから開いたときのパス（起動時の ?src=）。§64「正本に反映」の宛先と差分の基準に使う
  loadProject(textOrObj, { fromHistory = false, source = null, autosave = true } = {}) {
    this.closeStl();
    let raw;
    try { raw = typeof textOrObj === 'string' ? JSON.parse(textOrObj) : textOrObj; } catch (err) {
      this.setStatus(`JSON構文エラー: ${err.message}`, true);
      return false;
    }
    const { errors, warnings } = validateProject(raw);
    if (errors.length) {
      this.setStatus(`検証エラー: ${errors[0]}${errors.length > 1 ? ` (+${errors.length - 1})` : ''}`, true);
      return false;
    }
    // §7.4 仮想ビュー: 履歴（undo/redo）からの復元では生かしたまま戻す（保存 JSON には無いため）。
    // 新しいプロジェクトを読み込むときは捨てる（別の graph のノード id なので意味を持たない）。
    if (fromHistory) this.injectVirtualViews(raw); else this.virtualSpecs = new Map();
    // G10-B §8: 「本当に明示された meta.theme」を normalize() が既定値を補う前の生 raw から覚える。
    // undo/redo（fromHistory）の raw は既に一度 normalize を通った履歴スナップショットなので
    // 全図に既定値が焼き込まれており、ここで数え直すと区別が付かなくなる＝真の新規ロード時のみ更新。
    if (!fromHistory) {
      this.explicitTheme = new Set();
      const rawDiagrams = Array.isArray(raw?.diagrams) ? raw.diagrams : [raw];
      for (const d of rawDiagrams) if (d?.meta?.theme && d?.meta?.id) this.explicitTheme.add(d.meta.id);
    }
    { const r = this.layoutScreenNow(); if (r) setLayoutScreen(r); }   // §132 図を出す空きの形で詰める
    this.project = normalizeProject(raw);
    // §48 読み込んだ時点で既にあった図。AI へ渡すとき「新しく描いた」か「描き直した」かを分ける
    // （後者だけ apply --replace を付ける＝黙った上書きを相談文の側でも起こさない）
    if (!fromHistory) this.loadedViewIds = new Set(this.project.diagrams.map(d => d.meta.id));
    // §64 読み込んだ時点の保存形。「正本に反映」はこれとの差分だけを渡す（undo/redo では取り直さない）
    if (!fromHistory) { this.autosaveOff = !autosave; this.projStack = []; }   // §81 別のプロジェクトを読んだら「戻る先の図」は捨てる
    if (!fromHistory) { this.sourceFile = source || null; this.baseline = JSON.parse(projectToJSON(this.project)); }
    this.navStack = [];
    this.setStatus(warnings.length ? `警告: ${warnings[0]}` : '');
    this.openDiagram(raw.__current || this.project.project.entry);
    if (!fromHistory) { this.pushHistory(); this.warnIfExposed(); }
    if (!fromHistory && this.splitView) this.enterSplit();   // §126 分割中に別の図を開いたら枠も作り直す
    return true;
  }

  // §13.2 露出検知。private を宣言したプロジェクトが、そのプロジェクト自身が「公開」と
  // 宣言したオリジンから配信されていたら、消えないバナーで知らせる。
  // 「private リポジトリの構造図が公開ホストに載っている」ことがツールから見て取れなかった、
  // という今回の反省がそのままこの 1 機能になっている（GRAPH_CONTRACT.md §13.2）。
  warnIfExposed() {
    this.root.querySelector('.de-exposure')?.remove();
    const origin = (typeof location !== 'undefined' && location.origin !== 'null') ? location.origin : null;
    const host = publicHostExposure(this.project, origin);
    if (!host) return;
    const bar = document.createElement('div');
    bar.className = 'de-exposure';
    const strong = document.createElement('b');
    strong.textContent = '⚠ 公開ホストで private のプロジェクトを開いています';
    const rest = document.createElement('span');
    rest.textContent = ` — このページの配信元 ${host} は、このプロジェクト自身が「公開」と宣言しているオリジンです。`
      + 'ここに置かれている限り、図に載っている構造・説明は誰でも読めます。';
    const x = document.createElement('button');
    x.textContent = '×'; x.title = '閉じる';
    x.addEventListener('click', () => bar.remove());
    bar.append(strong, rest, x);
    this.root.appendChild(bar);
  }

  // JSON パネル（現在図のみ）→ プロジェクトへ反映
  loadJSON(text, { updatePanel = true } = {}) {
    if (!this.project) return this.loadProject(text);
    let raw;
    try { raw = JSON.parse(text); } catch (err) {
      // プロジェクト JSON を貼られた場合はプロジェクトとして読む
      this.setStatus(`JSON構文エラー: ${err.message}`, true);
      this.jsonArea?.classList.add('invalid');
      return false;
    }
    if (Array.isArray(raw.diagrams)) return this.loadProject(raw);
    const { errors, warnings } = validate(raw);
    if (errors.length) {
      this.setStatus(`検証エラー: ${errors[0]}${errors.length > 1 ? ` (+${errors.length - 1})` : ''}`, true);
      this.jsonArea?.classList.add('invalid');
      return false;
    }
    const newId = raw.meta.id;
    if (newId !== this.currentId && this.project.diagrams.some(d => d.meta.id === newId)) {
      this.setStatus(`検証エラー: diagram ID '${newId}' は既に存在します`, true);
      this.jsonArea?.classList.add('invalid');
      return false;
    }
    this.jsonArea?.classList.remove('invalid');
    const idx = this.project.diagrams.indexOf(this.model);
    const oldId = this.currentId;
    const normalized = normalize(raw);
    this.project.diagrams[idx] = normalized;
    if (this.project.project.entry === oldId) this.project.project.entry = newId;
    // JSON パネルでの手編集も「明示 meta.theme」の記録に反映する（G10-B §8）
    this.explicitTheme = this.explicitTheme || new Set();
    this.explicitTheme.delete(oldId);
    if (raw?.meta?.theme) this.explicitTheme.add(newId); else this.explicitTheme.delete(newId);
    this.model = normalized;
    this.setStatus(warnings.length ? `警告: ${warnings[0]}` : '');
    this.projection = this.model.meta.projection || 'flat';
    this.mountRenderer();
    if (updatePanel) this.syncJSONPanel();
    this.refreshChrome();
    this.pushHistory();
    return true;
  }

  openDiagram(id) {
    this.closeDrawerOnPhone();   // §84 図を選んだら左ペインを閉じて図を見せる
    const dia = this.project.diagrams.find(d => d.meta.id === id) || this.project.diagrams[0];
    this.model = dia;
    this.selection = null;
    this.projection = dia.meta.projection || 'flat';
    this.syncLayoutScreen();   // §132 手描きの図のあいだに変わった空きの形を、自動配置の図を開いたときに反映
    this.mountRenderer();
    this.syncJSONPanel();
    this.refreshChrome();
    this.updateLockButton();   // 生成図か手描きかで錠の説明と「AI に相談」の有無が変わる
    this.renderInspector?.();
    this.refreshInfoBar();   // 図を変えると選択は外れる＝帯も畳む
    if (this.soloTitle) this.soloTitle.textContent = dia.meta?.title || '';   // §125
  }

  goToDiagram(id, { push = true } = {}) {
    this.closeStl();   // §78 図へ移るときは STL 表示を閉じる
    if (id === this.currentId) return;
    if (!this.project.diagrams.some(d => d.meta.id === id)) {
      // §7.4 遅延ドリルダウン: view~<nodeId> はその場で仮想ビューを作って降りる（事前生成しない）
      if (!this.createVirtualView(id)) { this.setStatus(`図 '${id}' がありません`, true); return; }
    }
    if (push) this.navStack.push(this.currentId);
    this.openDiagram(id);
  }

  // ─── §7.4 仮想ビュー（遅延ドリルダウン） ───
  // link='view~<nodeId>' を踏んだ瞬間に「そのノードを root にした nested ビュー」を生成して
  // diagrams[] へ足す。rels/layout は降りてきた元のビューを引き継ぐ（＝同じ見方のまま 1 段深く潜る）。
  // __virtual は projectToJSON が落とす＝保存 JSON には出ない。手で触れば実ビューへ昇格する。
  createVirtualView(id) {
    if (typeof id !== 'string' || !id.startsWith(VIRTUAL_VIEW_PREFIX)) return false;
    const nodeId = id.slice(VIRTUAL_VIEW_PREFIX.length);
    const ent = entityById(this.project, nodeId);
    if (!ent) return false;
    const origin = this.model;
    // §17 スコープの箱を掘るときは roots（parent 連鎖）ではなく scopes で選ぶ。
    // スコープはフォルダ階層と一致しないので roots では中身を集められない。
    // §42 子スコープを持つ箱を掘ったら、**まず子スコープの箱**を出す（ファイルの木ではなく）。
    // これが sub-scope の要点で、ユーザーの指摘「開いても、いくつのどういうグループに
    // 分かれているか分からない／その役割が分からない」への答え。役割は宣言された説明が語る。
    // 子スコープを持たない箱（葉）は従来どおり中身のファイルを nested で見せる。
    const kidScopes = nodeId.startsWith(SCOPE_PREFIX)
      ? (this.project.graph?.nodes || []).filter(n => n.parent === nodeId && n.type === 'scope').map(n => n.id)
      : [];
    // ⚠ 子スコープの図では `mode:'nested'` を使わない。nested は「箱の中身を container として
    //   描く」モードで、その代わりに**リフティングの経路に入らない**（applyNested と liftEdges は
    //   排他）。ここで出す 6 個は中身を見せない**普通の箱**なので、`lift: true` を渡して
    //   成員どうしの関係（tests → solver の import など）を箱の間の線へ束ねる。
    //   実測 2026-09-27: nested のままだとグラフに 108 本あるのにビューのエッジは 0 本だった。
    const select = kidScopes.length
      ? { ids: kidScopes, lift: true }
      : nodeId.startsWith(SCOPE_PREFIX)
        ? { scopes: [nodeId.slice(SCOPE_PREFIX.length)], mode: 'nested' }
        : { roots: [nodeId], depth: 1, mode: 'nested' };
    if (Array.isArray(origin?.select?.rels) && origin.select.rels.length) select.rels = [...origin.select.rels];
    // §43 掘った先にも「いま居る箱」の枠を出す（System Overview の外枠と同じ形）。
    // ユーザー指摘: 「System Overview では全体を囲むルート名のブロックが見える。
    // 同じ構成で、全体を今見てるブロックで囲うべき」。
    select.frame = { label: ent.name || nodeId };
    // ⚠ layout.algorithm は常に 'nested' に固定する（select.mode が常に 'nested' なので、
    // 潜った先には必ず container グループが合成される＝それを配置できるのは nested だけ）。
    // 以前はここで origin.layout を丸ごと引き継いでいたため、System Overview（layered）や
    // Directory（tree）など nested 以外のビューから潜ると、container は合成されるのに
    // レイアウトはそれを知らない algorithm で流れ、枠だけが後付けで member の bbox から
    // 引かれて他の箱へ食い込んでいた（2026-09-21 実測: ~scope/ls で groups16/nodes26 中 51 件）。
    // 見た目の継承（同じ見方のまま潜る）は direction/node サイズ/（元が nested なら）inner だけに絞る。
    const originLayout = origin?.layout || {};
    const layout = {
      // 子スコープの図には container が無い（中身を出さない）ので nested では配置できない。
      // 関係の向きが読める layered にする。
      algorithm: kidScopes.length ? 'layered' : 'nested',
      inner: (originLayout.algorithm === 'nested' && originLayout.inner) || 'layered',
      direction: originLayout.direction || 'LR',
    };
    if (originLayout.node) layout.node = structuredClone(originLayout.node);
    const spec = {
      meta: { id, title: ent.name || nodeId, projection: origin?.meta?.projection || 'flat' },
      select,
      layout,
      layers: [], nodes: [], edges: [], groups: [],
      __virtual: true,
    };
    if (!this.virtualSpecs) this.virtualSpecs = new Map();
    this.virtualSpecs.set(id, spec);
    this.rebuildProject({ history: false });
    return this.project.diagrams.some(d => d.meta.id === id);
  }

  // 保存 JSON から落ちる仮想ビューを、再構築のたびに raw へ戻す（セッション中は生き続ける）
  injectVirtualViews(raw) {
    if (!this.virtualSpecs?.size || !Array.isArray(raw?.diagrams)) return raw;
    const have = new Set(raw.diagrams.map(d => d?.meta?.id));
    for (const [id, spec] of this.virtualSpecs) if (!have.has(id)) raw.diagrams.push(structuredClone(spec));
    return raw;
  }

  // 仮想ビューで手置き（ドラッグ等）したら実ビューへ昇格させる＝その編集が保存に残る
  promoteVirtualView() {
    const d = this.model;
    if (!d?.__virtual) return false;
    delete d.__virtual;
    this.virtualSpecs?.delete(d.meta.id);
    this.setStatus(`'${d.meta.title || d.meta.id}' を実ビューへ昇格しました（編集が保存されます）`);
    return true;
  }

  setEntryToCurrent() {
    this.project.project.entry = this.currentId; this.refreshChrome(); this.pushHistory();
    this.setStatus(`entry を '${this.currentId}' に設定`);
  }

  navBack() {
    if (this.stlOpen) { this.closeStl(); return; }   // §78.3 STL 表示中の ← は「STL を閉じて図へ」
    if (!this.navStack.length && this.projStack?.length) { this.backFromDiagramLink(); return; }   // §81 開いた図から元の図へ
    const prev = this.navStack.pop();
    if (prev) this.openDiagram(prev);
    this.refreshChrome();
  }

  // §81 開き先が図ツール自身の ?src=<json> のとき、その図を今の画面で読み込む。
  // 一時的に見るだけなので自動保存しない（§78.7 と同じ）。元の図は丸ごと覚えておき、← で戻す。
  // 元の図の取り消し履歴も預けておく（開いた図の中で取り消しても元の図へ混ざらないように）
  async openDiagramLink(link) {
    let text;
    try {
      const res = await fetch(link.src, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      text = await res.text();
    } catch (e) {
      this.setStatus(`図を読めませんでした: ${link.src}（${e?.message || e}）`, true);
      return false;
    }
    const prev = { json: projectToJSON(this.project), current: this.currentId, navStack: [...this.navStack],
      virtualSpecs: this.virtualSpecs, explicitTheme: this.explicitTheme, loadedViewIds: this.loadedViewIds,
      autosaveOff: this.autosaveOff, sourceFile: this.sourceFile, baseline: this.baseline, hist: this.hist, histIdx: this.histIdx };
    const stack = this.projStack || [];
    if (!this.loadProject(text, { source: link.src, autosave: false })) return false;
    this.projStack = [...stack, prev];
    this.hist = this.hist.slice(-1); this.histIdx = 0; this.updateUndoButtons();
    if (link.tour) this.startTour(link.tour, Math.max(0, (link.step || 1) - 1));
    this.refreshChrome();
    this.setStatus(`${this.project.project.title || link.src} を開きました（← で元の図へ・この図は保存しません）`);
    return true;
  }

  backFromDiagramLink() {
    const prev = this.projStack?.pop();
    if (!prev) return false;
    const stack = this.projStack;
    Object.assign(this, { virtualSpecs: prev.virtualSpecs, explicitTheme: prev.explicitTheme, loadedViewIds: prev.loadedViewIds,
      autosaveOff: prev.autosaveOff, sourceFile: prev.sourceFile, baseline: prev.baseline });
    const raw = JSON.parse(prev.json); raw.__current = prev.current;
    this.loadProject(raw, { fromHistory: true });   // 履歴からの復元と同じ道（仮想ビューを生かし、保存の設定を変えない）
    this.projStack = stack;
    this.navStack = prev.navStack;
    this.hist = prev.hist; this.histIdx = prev.histIdx; this.updateUndoButtons();
    this.refreshChrome();
    return true;
  }

  // ノード活性化（クリック遷移）: link = 図内遷移 / href = 外部リンク
  activateNode(node) {
    if (!node) return;
    if (node.link) { this.goToDiagram(node.link); return true; }
    if (node.href) { window.open(node.href, '_blank', 'noopener'); return true; }
    return false;
  }

  // ─── 保存 / 読込 / 自動保存 ───
  saveProjectFile() {
    downloadText(`${this.project.project.id}.json`, projectToJSON(this.project), 'application/json');
  }

  loadProjectFile() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json';
    input.addEventListener('change', () => {
      const f = input.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => { if (this.loadProject(r.result)) this.setStatus(`${f.name} を読み込みました`); };
      r.readAsText(f);
    });
    input.click();
  }

  scheduleAutosave() {
    if (!this.editable || this.autosaveOff) return;   // §78.7 URL の STL から作った一時プロジェクトは保存しない
    clearTimeout(this._asT);
    this._asT = setTimeout(() => {
      try {
        const json = projectToJSON(this.project);
        if (json.length > 4_000_000) { this.setStatus('プロジェクトが大きいため自動保存をスキップ（手動で Project ⬇ を）'); return; }
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ ts: Date.now(), title: this.project.project.title, current: this.currentId, json }));
      } catch { /* localStorage 不可（プライベートモード等）は黙ってスキップ */ }
    }, 1500);
  }

  // 起動後に呼ぶ: 自動保存があれば非モーダルの復元バナーを出す。
  // confirm() は使わない — サンドボックス iframe（Artifact 等）ではモーダルが
  // ブロック/例外になり、autosave がある端末で二度と開けなくなるため。
  // 本メソッドはいかなる場合も throw しない（ブートを殺さない）。
  offerAutosaveRestore() {
    try {
      if (!this.editable) return false;
      const saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || 'null');
      if (!saved?.json) return false;
      JSON.parse(saved.json); // 壊れた保存データはここで検出して破棄
      const when = new Date(saved.ts).toLocaleString('ja-JP');
      const banner = document.createElement('div');
      banner.className = 'de-banner';
      banner.dataset.role = 'restore-banner';
      // viewport の pointerdown（ポインタキャプチャ）に吸われると click が発火しない
      banner.addEventListener('pointerdown', e => e.stopPropagation());
      const msg = document.createElement('span');
      msg.textContent = `前回の作業「${saved.title}」(${when}) があります`;
      const restore = this.btn('復元する', () => {
        try {
          const raw = JSON.parse(saved.json);
          raw.__current = saved.current;
          this.loadProject(raw);
        } catch (err) {
          this.setStatus(`復元に失敗: ${err.message}（保存データを破棄しました）`, true);
          try { localStorage.removeItem(AUTOSAVE_KEY); } catch { /* noop */ }
        }
        banner.remove();
      });
      restore.className = 'de-btn accent';
      const discard = this.btn('破棄', () => {
        try { localStorage.removeItem(AUTOSAVE_KEY); } catch { /* noop */ }
        banner.remove();
      });
      banner.append(msg, restore, discard);
      this.viewport.appendChild(banner);
      return true;
    } catch {
      try { localStorage.removeItem(AUTOSAVE_KEY); } catch { /* noop */ }
      return false;
    }
  }

  // 後方互換（旧ブートコードが呼ぶ）。復元はバナーに委ね、常に false を返す
  maybeRestoreAutosave() { this.offerAutosaveRestore(); return false; }

  // ─── Undo / Redo（プロジェクト全体スナップショット） ───
  pushHistory() {
    if (!this.editable) return;
    const snap_ = { json: projectToJSON(this.project), current: this.currentId };
    if (this.hist[this.histIdx]?.json === snap_.json) { this.scheduleAutosave(); return; }
    this.hist = this.hist.slice(0, this.histIdx + 1);
    this.hist.push(snap_);
    if (this.hist.length > HISTORY_MAX) this.hist.shift();
    this.histIdx = this.hist.length - 1;
    this.updateUndoButtons();
    this.scheduleAutosave();
  }

  undo() { if (this.histIdx > 0) this.restoreHistory(--this.histIdx); }
  redo() { if (this.histIdx < this.hist.length - 1) this.restoreHistory(++this.histIdx); }

  restoreHistory(idx) {
    const snap_ = this.hist[idx];
    const raw = JSON.parse(snap_.json);
    raw.__current = snap_.current;
    this.loadProject(raw, { fromHistory: true });
    this.updateUndoButtons();
    this.scheduleAutosave();
  }

  updateUndoButtons() {
    if (this.undoBtn) this.undoBtn.disabled = !!this.stlOpen || this.histIdx <= 0;
    if (this.redoBtn) this.redoBtn.disabled = !!this.stlOpen || this.histIdx >= this.hist.length - 1;
  }

  // ─── 同期 ───
  syncJSONPanel() {
    if (!this.jsonArea) return;
    if (document.activeElement === this.jsonArea) return; // 編集中は上書きしない
    this.jsonArea.value = toJSON(this.model);
    this.jsonArea.classList.remove('invalid');
  }

  commit({ rerender = true } = {}) { // キャンバス操作 → モデル → JSONパネル + 履歴
    if (rerender) { this.renderer.update(this.model); this.drawWaypointHandles(); }
    this.syncJSONPanel();
    this.pushHistory();
  }

  // ─── レンダラ管理 ───
  mountRenderer() {
    // テーマを描画前に反映（既定=ライト。resolveTheme: meta.theme ＞ project.theme ＞ localStorage）
    document.documentElement.dataset.theme = this.resolveTheme();
    this.renderer?.unmount();
    this.viewport.textContent = '';
    // §40 吹き出しは viewport の子なので、この textContent='' で一緒に消える。別の図・別の投影を
    // 出す瞬間なので中身は捨てて（hideTip）、器だけ描画後に貼り直す（DOM 順で図の上に来る）。
    this.hideTip();
    this.renderer = createRenderer(this.projection);
    this.renderer.fitInsets = () => this.floatInsets(this.viewport);   // §92 Fit は浮かぶパネルの外に収める
    this.renderer.afterUpdate = () => this.drawResizeHandles();   // §53
    this.renderer.commentCountOf = (kind, obj) => this.commentCount(kind, obj);   // §77 💬 の件数
    this.renderer.mount(this.model, this.viewport, {
      onNodePick: id => { // webgl のクリック pick（view は素クリック / edit は Alt 押下時のみ遷移）
        const node = nodeById(this.model, id);
        if (!this.editable || this._altDown) this.activateNode(node);
      },
    });
    if (this.tipEl) this.viewport.appendChild(this.tipEl);
    this.renderer.setSelection?.(this.selection, this.multi);
    this.renderer.setPreview?.(this.preview);   // §11.3 プレビューは再マウントでも張り直す
    const editable = this.canEditGeometry;   // G15: ロック中は掴めないので grab カーソルにする
    this.viewport.style.cursor = editable ? 'default' : 'grab';
    // ⚠ ここでステータスバーに「iso はビュー専用」と出していた（〜2026-09-22）。やめた理由:
    //   要約図の既定投影が 2.5D なので**開いた瞬間に出て、次の操作まで消えない**——一番よく使う
    //   画面でステータスバーが常時それに占領され、本当のメッセージが出ても前のものと区別が付かない
    //   （ユーザー指摘:「フッターに書いてある『iso は〜』は、ここに書くのが適切ですか？」）。
    //   しかも既定はロック ON なので、flat でも幾何は編集できない＝「やろうとしていないことの制限」を
    //   先回りして言っていた。投影の性質は投影ボタンの tooltip（buildIconBar）へ移した。
    this.updateProjectionButtons();
  }

  setProjection(p) {
    this.closeStl();   // §78.3 投影は図の操作。STL 表示中にメニューから選んだら図へ戻ってから切り替える
    if (p === this.projection) return;
    this.projection = p;
    this.model.meta.projection = p;
    this.mountRenderer();
    this.commit({ rerender: false });
    this.applyFloat();   // §91 3D はパネルが既定
  }

  // §40.8 アプリの高さを「**実際に見えている高さ**」に合わせる。
  //
  // ⚠ 実測 2026-09-27（iPhone・390x844）: `.de-app` は `height: 100vh` だったが、iOS Safari の
  //   `100vh` は**下部ツールバーを含まない大きい方**の高さを指す。つまりレイアウトの下端
  //   （ステータスバーと §40.6 の説明帯）が**常にツールバーの裏**にあった。帯の高さ別に測ると:
  //     139px（KAS）→ 51px 見える ／ 119px（BEM）→ 31px ／ 99px の 7 個 → 11px＝タイトルだけ
  //     ／ 59〜79px の 3 個 → **完全に隠れる**
  //   これが「KAS と BEM は出るが他は出ない」「出ても見切れてタイトルしか読めない」の正体。
  //   ステータスバーも同じ理由でずっと隠れていた＝**帯を置いて初めて表に出た古い欠陥**。
  //
  // 一次対策は CSS の `height: 100dvh`（dvh はツールバーを除いた動的な高さ）。ここはその保険で、
  // dvh に対応しない環境（iOS 15.4 未満など）でも visualViewport の実寸に合わせる。
  // 差が無いときは style を空にする＝CSS に任せる（JS が常に上書きすると dvh の再計算を殺す）。
  watchAppHeight() {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const sync = () => {
      const want = Math.round(vv ? vv.height : window.innerHeight);
      if (!want) return;
      this.root.style.height = '';                       // まず CSS の値に戻して測る
      const have = Math.round(this.root.getBoundingClientRect().height);
      if (Math.abs(want - have) > 2) this.root.style.height = `${want}px`;
    };
    sync();
    vv?.addEventListener('resize', sync);
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', () => setTimeout(sync, 250));
  }

  // ─── UI 構築 ───
  // レイアウト: 縦に [メニューバー][アイコンバー][本体: 左サイドバー｜キャンバス｜右プロパティ]
  buildUI() {
    this.root.classList.add('de-app');
    if (this.embed) this.root.classList.add('de-embed');
    if (this.memo) this.root.classList.add('de-memo');
    this.watchAppHeight();
    // ヘッダ（最上部メニューバー → アイコンバー。§39 でパンくず専用行は撤去）
    this.header = document.createElement('div'); this.header.className = 'de-header';
    this.menubar = this.editable ? this.buildMenuBar() : null;
    if (this.menubar) this.header.appendChild(this.menubar);
    this.iconbar = document.createElement('div'); this.iconbar.className = 'de-iconbar';
    this.toolbar = this.iconbar; // 既存参照（applyPanelState 等）との互換
    this.buildIconBar();
    this.header.appendChild(this.iconbar);
    // §39 プロジェクト名は**ヘッダの最上段の右端**（メニューバーの Help の右）。
    // 閲覧専用パッケージにはメニューバーが無いので、そのときだけアイコンバーへ落とす
    //  ——「どちらか一方にしか出ない」を避けるための fallback で、置き場所は常に**最上段の右端**。
    // §96 メニュー（アイコン 4 つ）とアイコンバーは 1 行にまとめる（図の欄を高くする）。名前は行の右端
    if (this.menubar) { this.header.classList.add('de-onerow'); this.header.insertBefore(this.menubar, this.iconbar); }
    // §99 ヘッダの左端に道具の名前
    if (this.menubar) {
      const brand = document.createElement('span'); brand.className = 'de-brand'; brand.dataset.role = 'brand'; brand.textContent = 'tazuna';
      this.header.insertBefore(brand, this.menubar);
    }
    this.iconbar.appendChild(this.buildProjectLabel());
    this.root.appendChild(this.header);
    // メニュー外クリックで閉じる
    document.addEventListener('click', () => this.closeMenus());
    // 本体
    this.body = document.createElement('div'); this.body.className = 'de-body';
    this.root.appendChild(this.body);
    if (this.editable) { this.body.appendChild(this.buildSidebar()); this.body.appendChild(this.buildHSplit('left')); }
    this.main = document.createElement('div'); this.main.className = 'de-main';
    this.viewport = document.createElement('div'); this.viewport.className = 'de-viewport';
    try { new ResizeObserver(() => this.syncLayoutScreen()).observe(this.viewport); } catch { /* 古いブラウザ */ }   // §132
    // §40 ホバーの吹き出し。viewport の中に置くので、図のスクロール・ズームと同じ箱の中で座標を
    // 決められる（body 直下に置くとペインの開閉で基準がずれる）。pointer-events:none は CSS 側。
    this.tipEl = document.createElement('div'); this.tipEl.className = 'de-tip'; this.tipEl.hidden = true;
    this.tipEl.setAttribute('role', 'tooltip');
    this.viewport.appendChild(this.tipEl);
    // §40.6 スマホ用の説明帯。ホバーが無い端末では、選んだものの説明をここに出す。
    // viewport の**外**（下）に置くのが肝で、図の上に重ねると指と吹き出しが場所を取り合う。
    this.infoBar = document.createElement('div'); this.infoBar.className = 'de-infobar';
    this.infoBar.dataset.shown = '0';
    this.status = document.createElement('div'); this.status.className = 'de-status';
    this.statusMsg = document.createElement('span'); this.status.appendChild(this.statusMsg);
    this.main.append(this.viewport, this.infoBar, this.status);
    this.body.appendChild(this.main);
    if (this.editable) {
      this.body.appendChild(this.buildHSplit('right'));
      this.body.appendChild(this.buildRightPanel());
      this.setRightTab('props');
    } else {
      this.setStatusLater = true;
    }
  }

  // 最上部メニューバー（File / Edit / View / Help）。プロジェクト名はアイコンバー右端（§39）
  buildMenuBar() {
    const bar = document.createElement('div'); bar.className = 'de-menubar';
    const exportRelease = async () => {
      try { downloadText(`${this.project.project.id}_release.html`, await exportReleaseHTML(this.project), 'text/html'); this.setStatus('閲覧専用パッケージを書き出しました'); }
      catch (err) { this.setStatus(`ブラウザ書出し不可（${err.message}）`, true); }
    };
    const fileItems = [
      ['Project を保存', () => this.saveProjectFile()],
      ['Import（読込）', () => this.loadProjectFile()],
      ['New idea（白紙で描く）', () => this.newIdea()],
      ['Send idea（AI に送る）', () => this.sendIdea()],
      '---',
      ['Open proposals…（AI の提案を読む）', () => this.openProposalsFile()],
      ['Send decisions（判定を送る）', () => this.exportDecisions()],
      '---',
      ['Open comments…（コメントを読む）', () => this.openCommentsFile()],
      () => [`Send comments（コメントを送る）${this.commentsList().length ? ` — ${this.commentsList().length} 件` : ''}`, () => this.exportComments()],
      '---',
      ['Export: Release HTML', exportRelease],
      // §44 人の手直しを持ち帰る口。生成図を動かしたときだけ意味があるので、件数を出しておく
      () => [`Export: 手直し（overlay 断片）${this.tweakCount() ? ` — ${this.tweakCount()} 件` : ''}`,
        () => this.exportTweaks()],
      // §45 同じ手直しを AI に相談する（意図を rules / overlay / drop に振り分けさせる）
      ['Copy: 手直しを AI に相談', () => this.copyTweakReview()],
      ['Export: 図 JSON', () => downloadText(`${this.model.meta.id}.json`, toJSON(this.model), 'application/json')],
      ['Export: 図 SVG', () => { const s = this.renderer.exportSVG?.(); if (s) downloadText(`${this.model.meta.id}.svg`, s, 'image/svg+xml'); else this.setStatus('SVG は flat / iso 投影で', true); }],
      ['Export: 図 HTML', async () => downloadText(`${this.model.meta.id}.html`, await exportStandaloneHTML(this.model, this.renderer), 'text/html')],
    ];
    if (this.options.examples?.length) {
      fileItems.push('---');
      for (const ex of this.options.examples) fileItems.push([`Examples: ${ex.label}`, () => { if (ex.data) this.loadProject(structuredClone(ex.data)); else fetch(ex.url).then(r => r.text()).then(t => this.loadProject(t)); }]);
    }
    bar.appendChild(this.buildMenu('File', fileItems));
    bar.appendChild(this.buildMenu('Edit', [
      ['Undo (Ctrl+Z)', () => this.undo()],
      ['Redo (Ctrl+Y)', () => this.redo()],
      '---',
      // §54 コピー＆貼り付け・整列・重なり順（キーは Ctrl/⌘ + C / V / D / ] / [）
      ['Copy (Ctrl+C)', () => this.copySelection()],
      ['Paste (Ctrl+V)', () => this.pasteClipboard()],
      ['Duplicate (Ctrl+D)', () => { if (this.copySelection()) this.pasteClipboard(); }],
      ['Align left', () => this.align('left')], ['Align top', () => this.align('top')],
      ['Distribute horizontally', () => this.align('hspace')], ['Distribute vertically', () => this.align('vspace')],
      ['Bring to front (Ctrl+Shift+])', () => this.reorder('front')], ['Send to back (Ctrl+Shift+[)', () => this.reorder('back')],
      '---',
      ['Set this view as entry', () => this.setEntryToCurrent()],   // §82 VIEWS の見出しのボタンから移した
      ['Add shape… (Palette)', () => this.showPaletteTab()],
      ['New diagram', () => this.addDiagram()],
      ['Set as entry diagram', () => { this.project.project.entry = this.currentId; this.refreshChrome(); this.pushHistory(); this.setStatus(`entry を '${this.currentId}' に設定`); }],
      // §18.2 生成図の出口②。生成図を開いているときだけ押せる
      () => [this.isGenerated ? 'Duplicate as hand-drawn' : 'Duplicate as hand-drawn (generated views only)',
        () => this.forkGeneratedView()],
    ]));
    bar.appendChild(this.buildMenu('View', [
      ['2D（flat）', () => this.setProjection('flat')],
      ['2.5D iso', () => this.setProjection('iso')],
      ['3D（webgl）', () => this.setProjection('webgl')],
      '---',
      ['Fit（全体表示）', () => this.fitView()],
      ['Theme 切替', () => this.toggleTheme()],
      '---',
      { header: '文字サイズ ▸' },
      ...TEXT_SCALE_ITEMS.map(([scale, label]) => () => {
        const active = Math.abs((this.textScale ?? 1) - scale) < 1e-9;
        return [`${active ? '✓ ' : '　 '}${label}`, () => this.setTextScale(scale)];
      }),
      '---',
      { header: 'ペイン ▸' },
      () => [`${this.paneLayout?.rails.left ? '　 ' : '✓ '}左ペイン（FILES / DIAGRAMS）`, () => this.toggleRail('left')],
      () => [`${this.paneLayout?.rails.right ? '　 ' : '✓ '}右ペイン（プロパティ / JSON）`, () => this.toggleRail('right')],
      '---',
      { header: 'Layout ▸' },
      ...LAYOUT_ALGO_ITEMS.map(([algo, label]) => () => {
        const active = (this.model?.layout?.algorithm || 'none') === algo;
        return [`${active ? '✓ ' : '　 '}${label}`, () => this.setLayoutAlgorithm(algo)];
      }),
      ...LAYOUT_DIRECTION_ITEMS.map(([dir, label]) => () => {
        const active = (this.model?.layout?.direction || 'TB') === dir;
        return [`${active ? '✓ ' : '　 '}Direction: ${label}`, () => this.setLayoutDirection(dir)];
      }),
      ['Freeze layout（座標を確定）', () => this.freezeLayout()],
      ['Re-layout（自動配置ノードを再計算）', () => this.relayout()],
    ]));
    bar.appendChild(this.buildMenu('Help', [
      ['使い方（Manual）', () => this.showManual()],
    ]));
    return bar;
  }

  // §39 プロジェクトの短い名前だけを、アイコンバーの右端に置く。
  //
  // ⚠ ここはかつて**パンくず**（`<プロジェクト名> › <降りてきた図…> › <現在の図>`）だった。
  //   2026-09-22 にユーザーから「こんなに開いたものの履歴を表示する意味がわからない。
  //   このパンくずを表示することに何のメリットがあるのか。ルート名だけでいいのでは」と問われ、
  //   調べ直したところ**ほぼ全部が重複**だった:
  //     - 通常のビュー … 左 VIEWS ツリーが現在の行を強調している（de-navrow.current）
  //     - 掘った先     … キャンバスに **掘ったノード名のラベル付きの枠**が描かれる
  //                      （nested~<id> の label ＝ そのノードの name。model.js 参照）
  //     - 戻る         … ← ボタン
  //   先に私は「仮想ビューは VIEWS ツリーに出ないので現在地はここにしか出ない」と書いたが、
  //   **キャンバスの枠とラベルを勘定に入れていなかった**。履歴（› の連なり）は読む理由が無く、
  //   プロジェクト名の副題（"— repository structure map"）は一度も変わらない＝情報量ゼロ。
  //   残す価値があるのは「今どのプロジェクトを開いているか」だけなので、そこまで削った。
  //
  // 置き場所は**ヘッダ最上段の右端**（編集時はメニューバーの Help の右、閲覧時はアイコンバー）。
  //   - 行を増やさない（専用行はキャンバスの高さを**常時**削る。実測 18〜20px。ユーザー指摘で撤回）
  //   - その行の要素より後ろ＝**幅が変わっても操作系の横位置が動かない**（位置を覚えて押すため）
  //   - 一度アイコンバーに置いたが「もう一段上げましょう」とのユーザー判断で最上段へ。
  //     メニューバーは mode:'edit' でしか作らないので、閲覧専用パッケージだけアイコンバーへ落とす
  buildProjectLabel() {
    this.titleEl = document.createElement('span');
    this.titleEl.className = 'de-title';
    this.titleEl.dataset.role = 'project-label';
    return this.titleEl;
  }

  // items の要素は3種:
  //  - '---'                      区切り線
  //  - { header: 'ラベル' }        非活性の見出し行（グループ名。例: 'Layout ▸'）
  //  - [text, fn]                  静的な項目（従来通り）
  //  - () => [text, fn]            動的な項目。開く直前に再評価する（チェックマーク等の現在状態表示に使う）
  buildMenu(label, items) {
    const wrap = document.createElement('div'); wrap.className = 'de-menu'; wrap.dataset.menu = label;
    const btn = document.createElement('button'); btn.className = 'de-menu-label';
    // §96 メニューはアイコン。名前は読み上げ・検査用に見えない字で残し、ホバーで日本語も出す
    if (MENU_ICONS[label]) {
      btn.innerHTML = MENU_ICONS[label][1] + `<span class="de-sr">${label}</span>`;
      btn.title = `${MENU_ICONS[label][0]} / ${label}`; btn.setAttribute('aria-label', label);
    } else btn.textContent = label;
    const dd = document.createElement('div'); dd.className = 'de-menu-dd de-collapsed';
    const dynamic = []; // { mi, compute } — refresh() で開く直前に textContent/ハンドラを再計算
    for (const it of items) {
      if (it === '---') { const s = document.createElement('div'); s.className = 'de-menu-sep'; dd.appendChild(s); continue; }
      if (it && typeof it === 'object' && 'header' in it) {
        const h = document.createElement('div'); h.className = 'de-menu-header'; h.textContent = it.header; dd.appendChild(h); continue;
      }
      if (typeof it === 'function') {
        const mi = document.createElement('button'); mi.className = 'de-menu-item'; dd.appendChild(mi);
        dynamic.push({ mi, compute: it });
        continue;
      }
      const [t, fn] = it;
      const mi = document.createElement('button'); mi.className = 'de-menu-item'; mi.textContent = t;
      mi.addEventListener('click', () => { this.closeMenus(); fn(); });
      dd.appendChild(mi);
    }
    const refresh = () => {
      for (const { mi, compute } of dynamic) {
        const [t, fn] = compute();
        mi.textContent = t;
        mi.onclick = () => { this.closeMenus(); fn(); };
      }
    };
    refresh();
    btn.addEventListener('click', (e) => { e.stopPropagation(); const open = !dd.classList.contains('de-collapsed'); this.closeMenus(); if (!open) { refresh(); dd.classList.remove('de-collapsed'); } });
    wrap.append(btn, dd);
    return wrap;
  }

  closeMenus() { for (const dd of this.header?.querySelectorAll('.de-menu-dd') || []) dd.classList.add('de-collapsed'); }

  // アイコンバー（正方形ボタンで主要操作。メニューバーの下段・クイックアクセス）
  buildIconBar() {
    const ib = this.iconbar;
    const btn = (text, title, fn, { role, wide } = {}) => {
      const b = document.createElement('button'); b.className = 'de-iconbtn' + (wide ? ' de-iconbtn-wide' : '');
      b.textContent = text; b.title = title;
      if (role) b.dataset.role = role;
      b.addEventListener('click', fn); ib.appendChild(b); return b;
    };
    if (this.editable) btn('☰', 'サイドバー表示切替', () => this.togglePanel('sidebar'), { role: 'toggle-sidebar' });
    this.backBtn = btn('←', '前の図へ戻る', () => this.navBack());
    ib.appendChild(sep());
    this.projButtons = {};
    // 投影の性質（どれで何ができるか）は**ここ＝選ぶ場所**に書く。以前はステータスバーへ
    // 「iso はビュー専用」と出していたが、既定が 2.5D の図では常時居座って邪魔だった（mountRenderer 参照）。
    for (const [p, lbl, tip] of [
      ['flat', '2D', '2D 投影 — 箱を掴んで動かせるのはこの投影だけ'],
      ['iso', '2.5D', '2.5D 投影 — 見るための投影（箱を動かすのは 2D で）'],
      ['webgl', '3D', '3D 投影 — 見るための投影（箱を動かすのは 2D で）'],
    ]) {
      const b = btn(lbl, tip, () => this.setProjection(p), { wide: true }); b.dataset.projection = p; this.projButtons[p] = b;
    }
    btn('Fit', '全体表示', () => this.fitView(), { wide: true });
    btn('◐', 'テーマ切替', () => this.toggleTheme());
    // §106 箱の名前を日本語 ⇄ 英語で切り替える（併記をやめて 1 言語で大きく出す）
    this.langBtn = btn('', '', () => this.toggleLang(), { role: 'toggle-lang', wide: true });
    this.updateLangButton();
    // §126 分割表示（左 構成図／フロー・右 解説／コード）。押すたびに 1 枠 ⇔ 分割。状態は端末に残す
    if (!this.solo) {
      this.splitBtn = btn('', '分割表示（構成図・フロー・解説・コードを並べる）', () => this.toggleSplit(), { role: 'toggle-split' });
      this.splitBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M12 4v16M3 12.5h9M12 10h9"/></svg>';
      this.splitBtn.setAttribute('aria-pressed', 'false');
    }
    if (this.editable) {
      ib.appendChild(sep());
      // G15: ロックは最も押しやすい位置に置く（既定 ON なので「解除の入口」が見えている必要がある）
      this.lockBtn = btn('', '', () => this.toggleLock(), { role: 'toggle-lock' });
      // §45/§48 ロックの右隣: AI に渡す。生成図なら手直しの相談、人が描いた図なら図そのものの引き渡し
      this.askAiBtn = btn('', '', () => this.askAi(), { role: 'ask-ai-tweaks' });
      this.askAiBtn.textContent = 'AI'; this.askAiBtn.classList.add('de-btn-ai');   // §82 ロボットの顔はやめ、字だけにする
      this.updateLockButton();
      this.undoBtn = btn('↶', '戻す (Ctrl+Z)', () => this.undo());
      this.redoBtn = btn('↷', 'やり直す (Ctrl+Shift+Z)', () => this.redo());
      // §97 パレットはアイコン。押すと左下に窓が出る（もう一度で閉じる）
      this.paletteBtn = btn('', 'パレット / Palette（ノードを追加）', () => this.showPaletteTab(), { role: 'palette' });
      // §157 アイデアの入口（?new）だけに出す: ペンと「AI に送る」
      this.penBtn = btn('', 'ペン（手描き）', () => this.setPen(this.armedType !== 'ink'), { role: 'pen' });
      this.penBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 18 C8 10, 12 20, 20 6"/></svg>';
      this.sendIdeaBtn = btn('AI に送る', '描いたアイデアを AI へ送る', () => this.sendIdea(), { role: 'send-idea', wide: true });
      this.penBtn.hidden = this.sendIdeaBtn.hidden = true;
      this.paletteBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.7-1.7H16a5 5 0 0 0 5-5c0-4-4-7.2-9-7.2z" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="7.5" cy="11" r="1.4" fill="currentColor"/><circle cx="10" cy="7" r="1.4" fill="currentColor"/><circle cx="14.5" cy="7" r="1.4" fill="currentColor"/><circle cx="17" cy="10.5" r="1.4" fill="currentColor"/></svg>';
      ib.appendChild(sep());
      btn('⬇', 'Project を保存', () => this.saveProjectFile());
      btn('⬆', 'Import（読込）', () => this.loadProjectFile());
      btn('{ }', 'JSON パネル表示切替', () => this.togglePanel('json'), { role: 'toggle-json' });
      this.floatBtn = btn('▣', '', () => this.toggleFloat(), { role: 'toggle-float' });   // §91 ペイン ⇄ 浮かぶパネル
    }
  }

  // §106 表示言語の切替。データは併記のまま（保存は変わらない）。字の幅が変わるので作り直して並べ直す
  toggleLang() {
    const next = getDisplayLang() === 'en' ? 'ja' : 'en';
    setDisplayLang(next);
    try { localStorage.setItem('de-lang', next); } catch { /* 保存できなくても切替はする */ }
    this.updateLangButton();
    if (this.project) this.rebuildProject({ history: false });
  }
  updateLangButton() {
    if (!this.langBtn) return;
    const en = getDisplayLang() === 'en';
    this.langBtn.textContent = en ? 'EN' : 'JA';
    this.langBtn.title = en ? 'English（押すと日本語）' : '日本語（押すと English）';
    this.langBtn.setAttribute('aria-label', this.langBtn.title);
  }

  // テーマ切替（既定=ライト。トグルは light ⇄ dark の明示切替）。
  // G10-B §8: project.theme（プロジェクト単位）＋ localStorage（端末単位の既定）へ書き、
  // ビュー切替や再読込でも保持する。meta.theme は図単位の明示上書きとして常に併記し続ける
  // （既存 verify: mbse43 の「promote 後もダーク」テストが meta.theme=mono-dark を前提にしている）。
  toggleTheme() {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    if (this.project?.project) this.project.project.theme = next;
    this.localTheme = next;
    try { localStorage.setItem('de-theme', next); } catch { /* プライベートモード等は黙ってスキップ */ }
    if (this.model?.meta) this.model.meta.theme = next === 'dark' ? 'mono-dark' : 'mono-light';
    // このトグルで今の図は「明示宣言あり」になる＝以後は project.theme が変わってもこの図はこのまま
    if (this.currentId) { this.explicitTheme = this.explicitTheme || new Set(); this.explicitTheme.add(this.currentId); }
    this.mountRenderer(); // 全投影で色を作り直す
  }

  // 表示テーマの解決順: 図の明示上書き（meta.theme。ただし raw JSON が本当に宣言していた図のみ＝
  // normalize() が未宣言の図へ補う既定値 'mono-light' と区別する。this.explicitTheme 参照）＞
  // プロジェクト単位（project.theme）＞ 端末のローカル既定（localStorage）＞ ライト（既定）。
  resolveTheme() {
    if (this.embed || this.memo) return 'light';   // §159・§162
    const mt = this.model?.meta?.theme;
    if (this.explicitTheme?.has(this.currentId) && (mt === 'mono-dark' || mt === 'mono-light')) {
      return mt === 'mono-dark' ? 'dark' : 'light';
    }
    const pt = this.project?.project?.theme;
    if (pt === 'dark' || pt === 'light') return pt;
    if (this.localTheme === 'dark' || this.localTheme === 'light') return this.localTheme;
    return 'light';
  }

  // §166 ?back=<URL>（相対でもよい。http/https/file だけ。javascript: などは捨てる）。無ければ null
  backUrl() {
    try {
      const raw = new URLSearchParams(location.search).get('back');
      if (!raw) return null;
      const u = new URL(raw, location.href);
      return (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'file:') ? u.href : null;
    } catch { return null; }
  }

  // 左サイドバー: 上=MODEL（graph 全アイテムの木・リサイズ可）／スプリッタ／下=タブ[VIEWS|Palette]
  buildSidebar() {
    const sb = document.createElement('div'); sb.className = 'de-sidebar'; this.sidebar = sb;
    // §97 左は 1 枚の窓。見出しの行がそのままタブ [MODEL | VIEWS | PROPOSALS]（同じ語を 2 段に出さない）
    // §99 左の窓の上に、いま見ているものの種類を大きな英語で（CODE MAP / REPOSITORY / CAD / DIAGRAM）。下に小さくプロジェクト名
    this.hero = document.createElement('div'); this.hero.className = 'de-hero'; this.hero.dataset.role = 'hero';
    this.heroWord = document.createElement('div'); this.heroWord.className = 'de-hero-word';
    this.heroSub = document.createElement('div'); this.heroSub.className = 'de-hero-sub';
    this.hero.append(this.heroWord, this.heroSub);
    // §166 URL に back=<URL> があるときだけ、いちばん上に「← 1 つ上へ」（開いた元の画面へ戻る。図の履歴を戻す ← ボタンとは別）
    const backUrl = this.backUrl();
    if (backUrl) {
      const a = document.createElement('a'); a.className = 'de-backlink'; a.dataset.role = 'back-link'; a.href = backUrl;
      a.textContent = '← 1 つ上へ'; a.title = '開いた元の画面へ戻る';
      sb.appendChild(a);
    }
    sb.appendChild(this.hero);
    const head = this.buildFloatHead('left', '');
    head.querySelector('.de-floathead-t')?.remove();
    sb.appendChild(head);
    // MODEL（graph.nodes ＝全アイテムの木）＋検索。graph が空なら非表示。data-role は互換のため据え置き。
    this.entSec = document.createElement('div'); this.entSec.className = 'de-section de-entsec de-collapsed';
    // 開発メモ 項目5-B（網羅性）: MODEL の木は「リポジトリの全ファイル」ではない
    // （rules.exclude / .gitignore が明示的に外した場所がある）。それがどこにも出ていないと
    // 「これで全部だ」と誤読される（ユーザー指摘）ので、抽出器が project.coverage に書いた
    // 走査・表示・除外の件数をここに出す。hover（title 属性）で規則ごとの内訳が読める。
    this.entCoverage = document.createElement('div'); this.entCoverage.className = 'de-model-coverage';
    this.entCoverage.style.display = 'none';
    this.entSec.append(this.entCoverage);
    this.entSearch = document.createElement('input');
    this.entSearch.className = 'de-entsearch'; this.entSearch.placeholder = '検索…';
    this.entSearch.dataset.role = 'entity-search';
    this.entSearch.addEventListener('input', () => this.renderEntityTree());
    this.entTree = document.createElement('div'); this.entTree.className = 'de-navtree de-enttree'; this.entTree.dataset.role = 'entity-tree';
    // 開発メモ #2 案B: MODEL を「フォルダの木」「スコープ」「外部」の3セクションに分ける。
    // 旧実装は rootEntities()（parent 無し全部）を丸ごと1本の木として描いていたため、
    // ~scope/*（人が宣言した区分け）と ~ext/*（そもそもリポジトリの中身ではない）が
    // ルート `.`の兄弟として並んでしまっていた（実測: parent 無し15件中12件がこれ）。
    // セクションの小見出し（英語名・§20）。中身が0件のときは非表示にする（entSec 全体が
    // 空なら隠れる既存の仕組みに倣う）。
    this.entScopeHead = document.createElement('div'); this.entScopeHead.className = 'de-subhead'; this.entScopeHead.textContent = 'SCOPES';
    // 見出しだけ出して意味を書いていなかったため「SCOPES って何？」と聞かれた（2026-09-21）。
    // §17 の宣言そのものなので、その一文を hover で読めるようにする。
    this.entScopeHead.title = 'SCOPES — 「この一群をひとつのサブシステムと呼ぶ」という人の宣言（§17）。'
      + '\nSystem Overview に出ている箱はこれ。フォルダ階層とは一致せず、複数のフォルダを横断できる。'
      + '\n宣言は rules.json の scopes[]。宣言順で最初に当たったスコープが勝つ。';
    this.entScopeTree = document.createElement('div'); this.entScopeTree.className = 'de-navtree de-enttree'; this.entScopeTree.dataset.role = 'entity-scope-tree';
    this.entExtHead = document.createElement('div'); this.entExtHead.className = 'de-subhead'; this.entExtHead.textContent = 'EXTERNAL';
    this.entExtHead.title = 'EXTERNAL — 配信先（§12.5）。このリポジトリの中身ではなく、'
      + '\nここから公開スライスを送っている先のホスト。宣言は rules.json の externals。';
    this.entExtTree = document.createElement('div'); this.entExtTree.className = 'de-navtree de-enttree'; this.entExtTree.dataset.role = 'entity-ext-tree';
    this.entSec.append(this.entSearch, this.entTree, this.entScopeHead, this.entScopeTree, this.entExtHead, this.entExtTree);
    sb.appendChild(this.entSec);
    const tabs = document.createElement('div'); tabs.className = 'de-tabs de-lefttabs'; tabs.dataset.role = 'left-tabs';
    this.lowTabBtns = {};
    for (const [k, l] of [['model', 'ITEMS'], ['diagram', 'DIAGRAMS'], ['proposals', 'PROPOSALS']]) {   // §107 上の木は中身で FILES / ITEMS（updateHero）
      const b = document.createElement('button'); b.className = 'de-tab'; b.textContent = l; b.dataset.tab = k; b.type = 'button';
      b.addEventListener('click', () => { this.leftTabChosen = true; this.setLeftTab(k); });
      this.lowTabBtns[k] = b; tabs.appendChild(b);
    }
    head.insertBefore(tabs, head.firstChild);
    // §60 PROPOSALS タブは普段は隠す（AI とのやり取りは 🤖 の受け渡しが主）。File ▸ Open proposals… で提案を読んだときだけ出す
    this.lowTabBtns.proposals.hidden = true;
    // VIEWS ペイン（+図/entry ヘッダ + 図ツリー）
    this.diagramPane = document.createElement('div'); this.diagramPane.className = 'de-tabpane de-lowpane'; this.diagramPane.dataset.tab = 'diagram';
    const navHead = document.createElement('div'); navHead.className = 'de-sechead';
    const navActs = document.createElement('div'); navActs.className = 'de-sechead-acts';
    const addB = this.btn('＋', () => this.addDiagram()); addB.title = 'このプロジェクトに図を追加'; addB.classList.add('de-btn-mini');
    // §72 この図で説明の無い箱をまとめて AI に頼む
    const askB = this.btn('', () => this.copyDescribeRequest(this.undescribedNodes(), 'この図の箱')); askB.dataset.role = 'desc-ask-all';
    askB.title = 'この図で説明の無い箱をまとめて AI に頼む（依頼文をコピー）'; askB.classList.add('de-btn-mini', 'de-btn-ai'); askB.textContent = 'AI';
    // §95 ツアーの入口はスピーカーのアイコン。VIEWS の AI の右
    this.tourBtn = this.btn('', () => this.openTourDialog()); this.tourBtn.dataset.role = 'tour';
    this.tourBtn.classList.add('de-btn-mini', 'de-btn-tour'); this.tourBtn.title = 'ツアー（読む順番を声と吹き出しで案内）';
    this.tourBtn.setAttribute('aria-label', 'ツアー / Tour');
    this.tourBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    this.tourBtn.hidden = true;
    navActs.append(addB, askB, this.tourBtn);   // §82 「入口に設定」は図を作る側が決めるので、ボタンは外して Edit メニューへ
    navHead.append(navActs);
    this.navTree = document.createElement('div'); this.navTree.className = 'de-navtree'; this.navTree.dataset.role = 'nav-tree';
    this.diagramPane.append(navHead, this.navTree);
    // PROPOSALS ペイン（§11.3・AI の提案を読んで ✓/✗ を付ける。プロジェクトは変更しない）
    this.proposalsPane = document.createElement('div'); this.proposalsPane.className = 'de-tabpane de-lowpane'; this.proposalsPane.dataset.tab = 'proposals';
    this.proposalsPane.appendChild(this.buildProposalsPane());
    sb.append(this.diagramPane, this.proposalsPane);
    // §97 PALETTE は上のアイコンで開く別の窓（左下）。開いている間だけ掴み手と一緒に出す
    const split = document.createElement('div'); split.className = 'de-vsplit'; split.dataset.role = 'vsplit';
    this.setupVSplit(split); this.palSplit = split;
    this.lowArea = document.createElement('div'); this.lowArea.className = 'de-lowarea de-palwin'; this.lowArea.dataset.role = 'palette-window';
    const pHead = document.createElement('div'); pHead.className = 'de-palwin-head';
    const pT = document.createElement('span'); pT.textContent = 'PALETTE';
    const pX = document.createElement('button'); pX.type = 'button'; pX.className = 'de-floathead-btn'; pX.dataset.role = 'palette-close';
    pX.textContent = '×'; pX.title = 'パレットを閉じる'; pX.addEventListener('click', () => this.setPaletteOpen(false));
    pHead.append(pT, pX);
    this.palettePane = document.createElement('div'); this.palettePane.className = 'de-tabpane de-lowpane'; this.palettePane.dataset.tab = 'palette';
    this.palettePane.appendChild(this.buildPalette());
    this.lowArea.append(pHead, this.palettePane);
    sb.append(split, this.lowArea);
    this.setPaletteOpen(false);
    this.setLeftTab('diagram');
    return sb;
  }

  // §97 上の窓のタブ: model / diagram(VIEWS) / proposals。'palette' は下の窓を開く（昔の呼び方の互換）
  setLeftTab(k) {
    if (k === 'palette') { this.setPaletteOpen(true); return; }
    if (k === 'model' && this.entSec?.classList.contains('de-collapsed')) k = 'diagram';
    const leaving = this.leftTab === 'proposals' && k !== 'proposals';
    this.leftTab = k;
    for (const [key, b] of Object.entries(this.lowTabBtns || {})) b.classList.toggle('active', key === k);
    this.entSec?.classList.toggle('de-tabhide', k !== 'model');
    this.diagramPane?.classList.toggle('de-collapsed', k !== 'diagram');
    this.proposalsPane?.classList.toggle('de-collapsed', k !== 'proposals');
    // §11.3「タブを離れたらプレビューは消える」。提案の選択自体も解いて右ペインを元へ戻す
    if (leaving) this.selectProposal(null);
  }
  setPaletteOpen(on) {
    this.paletteOpen = !!on;
    this.lowArea?.classList.toggle('de-collapsed', !on);
    this.palettePane?.classList.toggle('de-collapsed', !on);
    if (this.palSplit) this.palSplit.hidden = !on;
    this.paletteBtn?.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  // §49 アイコンバーのパレットから呼ぶ。左ペインを畳んでいれば開く。§97 もう一度押すと閉じる
  showPaletteTab() {
    if (this.paletteOpen) { this.setPaletteOpen(false); return; }
    if (this.panelState?.sidebar) this.togglePanel('sidebar');
    if (this.paneLayout?.rails?.left) this.toggleRail('left');
    this.setPaletteOpen(true);
  }

  // ════════════════ §11 対話層 P1 — 提案（proposal）/ 判定（decision）/ プレビュー ════════════════
  // 「AI は外にいる。会話はファイル（JSON）で往復する」。ブラウザは **提案を見せて判定を記録するだけ**で、
  // overlay もプロジェクトも書き換えない（書き込みは Node の bin/apply.mjs が担う＝§11.5 の不変条件）。

  // 判定は localStorage（ブラウザ側の作業記憶）へ。キーは「提案ファイル名 :: 提案 id」。
  // ファイル名を含めるのは、別の提案ファイルが同じ P-0001 を使っても混ざらないようにするため。
  readVerdicts() {
    try { return JSON.parse(localStorage.getItem(VERDICT_KEY) || '{}') || {}; } catch { return {}; }
  }
  writeVerdicts() {
    try { localStorage.setItem(VERDICT_KEY, JSON.stringify(this.verdicts)); } catch { /* プライベートモード等は黙って諦める */ }
  }
  // 保存形式そのものを返す（§11.5「提案の読み込み・判定はプロジェクトを変更しない」の
  // バイト比較に使う。検証スイートは window.diagramEditor 経由でしかモデルへ触れないため）。
  projectJSON() { return this.project ? projectToJSON(this.project) : ''; }

  proposalKey(p) { return `${this.proposalFileName || '(no file)'}::${p?.id}`; }
  verdictEntry(p, { create = false } = {}) {
    const k = this.proposalKey(p);
    if (!this.verdicts[k] && create) this.verdicts[k] = { results: {}, answers: {} };
    return this.verdicts[k] || { results: {}, answers: {} };
  }
  verdictFor(p, i) { return this.verdictEntry(p).results?.[String(i)] || null; }
  answerFor(p, qid) { return this.verdictEntry(p).answers?.[qid] ?? ''; }
  decidedCount(p) { return Object.keys(this.verdictEntry(p).results || {}).length; }

  // プロジェクトを変更していないことを毎回その場で検算する（§11.5 のハードゲート）。
  // 提案まわりのハンドラは必ずこれを通す＝将来うっかり model へ書いても即座に status に出る。
  withProjectUnchanged(label, fn) {
    const before = this.project ? projectToJSON(this.project) : '';
    let out;
    try { out = fn(); } finally {
      const after = this.project ? projectToJSON(this.project) : '';
      if (before !== after) {
        this.proposalMutatedProject = label;
        this.setStatus(`内部エラー: ${label} がプロジェクトを変更しました（§11.5 違反）`, true);
      }
    }
    return out;
  }

  // File ▸ Open proposals…（ネットワークは使わない。ローカルの *.proposals.json を読むだけ）
  openProposalsFile() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json';
    input.dataset.role = 'open-proposals';
    input.addEventListener('change', () => {
      const f = input.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => this.loadProposals(f.name, r.result);
      r.readAsText(f);
    });
    input.click();
  }

  // §73 ?proposals=<相対パス> から提案ファイルを読む（同一オリジンだけ）。pick があればその提案を選ぶ。
  // 判定の保存先（localStorage）はファイル名で分かれるので、名前は URL の最後の部分にする。
  async loadProposalsFromUrl(url, pick = null) {
    let abs;
    try { abs = new URL(url, location.href); } catch { this.setStatus(`?proposals= の URL が読めません: ${url}`, true); return false; }
    if (abs.origin !== location.origin) { this.setStatus('?proposals= は同じサイトのファイルだけ読めます', true); return false; }
    let text;
    try {
      const res = await fetch(abs.href, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      text = await res.text();
    } catch (e) { this.setStatus(`?proposals= の読み込みに失敗: ${url}（${e?.message || e}）`, true); return false; }
    const name = decodeURIComponent(abs.pathname.split('/').pop() || 'proposals.json');
    if (!this.loadProposals(name, text)) return false;
    if (pick) {
      if (this.proposals().some(p => p.id === pick)) this.selectProposal(pick);
      else this.setStatus(`${name}: 提案 ${pick} が見つかりません（${this.proposals().length} 件は一覧にあります）`, true);
    }
    return true;
  }

  // 提案ファイルを読む。**プロジェクトには触らない**。
  loadProposals(fileName, textOrObj) {
    return this.withProjectUnchanged('loadProposals', () => {
      let raw;
      try { raw = typeof textOrObj === 'string' ? JSON.parse(textOrObj) : textOrObj; }
      catch (err) { this.setStatus(`提案の JSON 構文エラー: ${err.message}`, true); return false; }
      if (!raw || !Array.isArray(raw.proposals)) { this.setStatus('提案ファイルに proposals[] がありません', true); return false; }
      this.proposalDoc = raw;
      this.proposalFileName = fileName || 'proposals.json';
      this.proposalSel = null;
      this.preview = null; this.renderer?.setPreview?.(null);
      this.renderProposalList();
      this.lowTabBtns.proposals.hidden = false;   // §60 提案を読んだときだけタブを出す
      this.setLeftTab('proposals');
      if (this.panelState?.sidebar) this.togglePanel('sidebar');
      this.renderInspector();
      this.setStatus(`${this.proposalFileName}: 提案 ${raw.proposals.length} 件を読み込みました（プロジェクトは変更していません）`);
      return true;
    });
  }

  proposals() { return this.proposalDoc?.proposals || []; }
  selectedProposal() { return this.proposals().find(p => p.id === this.proposalSel) || null; }

  buildProposalsPane() {
    const wrap = document.createElement('div');
    const head = document.createElement('div'); head.className = 'de-prophead';
    this.propFileEl = document.createElement('span'); this.propFileEl.className = 'de-propfile'; this.propFileEl.dataset.role = 'proposals-file';
    const openB = this.btn('Open…', () => this.openProposalsFile()); openB.classList.add('de-btn-mini'); openB.title = '*.proposals.json を読む';
    const expB = this.btn('判定を送る', () => this.exportDecisions()); expB.classList.add('de-btn-mini'); expB.dataset.role = 'export-decisions';
    head.append(this.propFileEl, openB, expB);
    this.propList = document.createElement('div'); this.propList.className = 'de-navtree'; this.propList.dataset.role = 'proposal-list';
    wrap.append(head, this.propList);
    this.renderProposalList();
    return wrap;
  }

  renderProposalList() {
    if (!this.propList) return;
    this.propFileEl.textContent = this.proposalFileName || '（提案ファイル未読込）';
    this.propFileEl.title = this.proposalFileName || '';
    this.propList.textContent = '';
    const list = this.proposals();
    if (!list.length) {
      this.propList.insertAdjacentHTML('beforeend',
        '<div class="de-help">File ▸ Open proposals… で <b>*.proposals.json</b> を読み込むと、AI の提案を op 単位で ✓ / ✗ できます。判定はプロジェクトを変更しません。</div>');
      return;
    }
    for (const p of list) {
      const row = document.createElement('button');
      row.className = 'de-navrow de-proprow'; row.dataset.proposal = p.id;
      if (p.id === this.proposalSel) row.classList.add('current');
      const nm = document.createElement('span'); nm.className = 'de-entname'; nm.textContent = p.title || p.id;
      const cnt = document.createElement('span'); cnt.className = 'de-propcount';
      const n = (p.ops || []).length, d = this.decidedCount(p);
      cnt.textContent = `${n} op・判定 ${d}/${n}`;
      row.append(nm, cnt);
      row.title = `${p.id} — ${p.intent || ''}`;
      row.addEventListener('click', () => this.selectProposal(p.id === this.proposalSel ? null : p.id));
      this.propList.appendChild(row);
    }
  }

  // 提案を選ぶ＝右ペインが提案詳細になり、キャンバスにプレビューが出る。
  // もう一度押す / 別の提案を選ぶ / タブを離れる → 解除（§11.3）。
  selectProposal(id) {
    return this.withProjectUnchanged('selectProposal', () => {
      this.proposalSel = id || null;
      const p = this.selectedProposal();
      this.preview = p ? this.computeProposalPreview(p) : null;
      this.renderer?.setPreview?.(this.preview);
      this.renderProposalList();
      if (p) this.setRightTab('props');
      this.renderInspector();
      return true;
    });
  }

  // op の 1 行表現（bin/overlay_merge.mjs の describeOp と同じ文言。
  // src は bin を import できないので実装は 2 つある＝文言を変えるときは両方直す）。
  opSummary(op) {
    if (!op || typeof op !== 'object') return '(不正な op)';
    const descKeys = ['description', 'descriptionSource', 'descriptionBasis', 'descriptionStale'];
    switch (op.op) {
      case 'set-props': {
        const keys = Object.keys(op.props || {});
        const onlyDesc = keys.length > 0 && keys.every(k => descKeys.includes(k));
        return `${onlyDesc ? '説明を設定' : `プロパティ設定 (${keys.join(', ') || '空'})`}: ${op.target}`;
      }
      case 'set-tags': {
        const parts = [];
        if (op.add?.length) parts.push(`タグ追加: ${op.add.join(', ')}`);
        if (op.remove?.length) parts.push(`タグ削除: ${op.remove.join(', ')}`);
        return `${parts.join(' / ') || 'タグ変更なし'} → ${op.target}`;
      }
      case 'add-node': return `ノード追加: ${op.node?.id ?? '(id なし)'}${op.node?.name ? ` — ${op.node.name}` : ''}`;
      case 'add-edge': return `エッジ追加: ${op.edge?.from} → ${op.edge?.to} (${op.edge?.rel ?? 'rel なし'})`;
      case 'remove-edge': return `エッジ削除: ${op.target}`;
      case 'add-view': return `ビュー追加: ${op.view?.meta?.id ?? '(id なし)'}`;
      case 'set-view': return `ビュー更新: ${op.view} (${Object.keys(op.patch || {}).join(', ') || '空'})`;
      default: return `未知の op: ${op.op}`;
    }
  }

  // 右ペイン: title / intent / rationale ＋ op 一覧（✓ ✗ ＋理由欄）＋ questions（回答欄）
  renderProposalDetail(box) {
    const p = this.selectedProposal();
    if (!p) return;
    box.dataset.proposal = p.id;
    const meta = document.createElement('div'); meta.className = 'de-propmeta de-selectable'; meta.dataset.role = 'proposal-meta';   // intent / rationale は人が引用してコピーする（G13 許可リスト）
    const esc = t => String(t ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    meta.innerHTML = `<div style="font-size:13px;font-weight:700">${esc(p.title || p.id)}</div>`
      + `<div class="de-help">${esc(p.id)} · ${esc(p.author || 'ai')}${p.createdAt ? ' · ' + esc(p.createdAt) : ''}</div>`
      + (p.intent ? `<b>intent</b>${esc(p.intent)}` : '')
      + (p.rationale ? `<b>rationale</b>${esc(p.rationale)}` : '');
    const close = this.btn('✕ 提案を閉じる', () => this.selectProposal(null));
    // 段落の途中に混ざらないよう独立した行にする（rationale は改行を含む本文）
    close.classList.add('de-btn-mini'); close.dataset.role = 'close-proposal';
    close.style.marginTop = '10px'; close.style.display = 'block';
    meta.appendChild(close);
    box.appendChild(meta);

    box.insertAdjacentHTML('beforeend', `<h3 data-key="ops">OP（${(p.ops || []).length} 件・受理/却下は op 単位）</h3>`);
    const opsWrap = document.createElement('div'); opsWrap.dataset.role = 'op-list';
    (p.ops || []).forEach((op, i) => opsWrap.appendChild(this.buildOpRow(p, op, i)));
    box.appendChild(opsWrap);

    if (p.questions?.length) {
      box.insertAdjacentHTML('beforeend', `<h3 data-key="questions">QUESTIONS（${p.questions.length}）</h3>`);
      const qWrap = document.createElement('div'); qWrap.dataset.role = 'question-list';
      for (const q of p.questions) {
        const row = document.createElement('div'); row.className = 'de-qrow'; row.dataset.question = q.id;
        const t = document.createElement('div'); t.className = 'de-qtext de-selectable'; t.textContent = `${q.id}. ${q.text || ''}`;
        row.appendChild(t);
        if (q.target) { const tg = document.createElement('div'); tg.className = 'de-qtarget'; tg.textContent = `target: ${q.target}`; row.appendChild(tg); }
        const ta = document.createElement('textarea'); ta.dataset.role = 'q-answer'; ta.placeholder = '回答（AI への返事になります）';
        ta.value = this.answerFor(p, q.id);
        ta.addEventListener('input', () => this.setAnswer(p, q.id, ta.value));
        row.appendChild(ta);
        qWrap.appendChild(row);
      }
      box.appendChild(qWrap);
    }

    const exp = this.btn('判定を送る', () => this.exportDecisions());
    exp.style.marginTop = '10px'; exp.dataset.role = 'export-decisions-detail';
    box.appendChild(exp);
    box.insertAdjacentHTML('beforeend',
      '<div class="de-help" style="margin-top:8px">書き出した <b>*.decisions.json</b> を <code>node bin/apply.mjs --overlay overlay.json --proposals … --decisions …</code> に渡すと overlay へ反映されます（ブラウザは overlay を書き換えません）。</div>');
  }

  buildOpRow(p, op, i) {
    const v = this.verdictFor(p, i);
    const row = document.createElement('div'); row.className = 'de-oprow'; row.dataset.op = String(i);
    if (v?.verdict) row.dataset.verdict = v.verdict;
    // §74 判断に要るのは「どの箱に・何を書くか」。見出しは箱の名前、本文は提案された値そのもの。
    //   op の種類と target は小さく下に残す（apply と突き合わせるため）。行を押すと図の箱を選んで見せる。
    const tgt = this.opTargetInfo(op);
    if (tgt) {
      const head = document.createElement('div'); head.className = 'de-optitle'; head.dataset.role = 'op-title';
      head.textContent = `${i}. ${tgt.name}`;
      row.appendChild(head);
      for (const [k, val] of this.opValueRows(op)) {
        const v1 = document.createElement('div'); v1.className = 'de-opvalue de-selectable'; v1.dataset.role = 'op-value';
        const kk = document.createElement('b'); kk.textContent = k + ' ';
        v1.append(kk, document.createTextNode(val));
        row.appendChild(v1);
      }
      if (tgt.occ) {
        row.classList.add('de-oprow-link');
        row.title = '押すと図のこの箱を選びます';
        row.addEventListener('click', (ev) => {
          if (ev.target.closest('button, input, textarea, .de-selectable')) return;
          this.revealOpTarget(tgt.occ, row);
        });
      }
    }
    const line = document.createElement('div'); line.className = 'de-opline';
    line.textContent = `${tgt ? '' : i + '. '}${this.opSummary(op)}`;
    if (tgt) line.classList.add('de-opline-sub');
    row.appendChild(line);
    if (op.note) { const n = document.createElement('div'); n.className = 'de-opnote'; n.textContent = op.note; row.appendChild(n); }
    const acts = document.createElement('div'); acts.className = 'de-opacts';
    const reason = document.createElement('input');
    reason.className = 'de-opreason'; reason.dataset.role = 'op-reason'; reason.placeholder = '却下理由（✗ のときだけ）';
    reason.value = v?.reason || '';
    const mk = (text, verdict, role) => {
      const b = this.btn(text, () => this.setVerdict(p, i, v?.verdict === verdict ? null : verdict, reason.value));
      b.classList.add('de-btn-mini', 'de-opbtn');
      if (v?.verdict === verdict) b.classList.add('on');
      b.dataset.role = role;
      b.title = verdict === 'accept' ? '受理（apply.mjs が overlay へ書く）' : '却下（理由が AI への返事になる）';
      return b;
    };
    acts.append(mk('✓', 'accept', 'op-accept'), mk('✗', 'reject', 'op-reject'), reason);
    reason.addEventListener('change', () => { if (this.verdictFor(p, i)?.verdict === 'reject') this.setVerdict(p, i, 'reject', reason.value); });
    row.appendChild(acts);
    return row;
  }

  // §74 op の対象の箱（set-props / set-tags のノード）。名前は図の箱のラベル → エンティティ名 → target の末尾
  opTargetInfo(op) {
    if (!op || !op.target || !['set-props', 'set-tags'].includes(op.op) || (op.kind && op.kind !== 'node')) return null;
    const ent = entityById(this.project, op.target);
    const occ = ent ? occurrencesOf(this.project, op.target) : [];
    if (!ent && !nodeById(this.model, op.target)) return null;   // 対象が無い op（グラフが先に変わった等）は従来どおり 1 行で
    const here = occ.find(o => o.diagramId === this.currentId) || occ[0] || null;
    let label = '';
    if (here) {
      const d = here.diagramId === this.currentId ? this.model : this.project.diagrams.find(x => x.meta.id === here.diagramId);
      const n = d && (d.nodes || []).find(x => x.id === here.nodeId);
      label = n ? [n.label, n.sublabel].filter(Boolean).join(' ') : '';
    }
    if (!label && !here) { const n = nodeById(this.model, op.target); if (n) { label = [n.label, n.sublabel].filter(Boolean).join(' '); } }
    const name = String(label || ent?.name || String(op.target).split(/[~#/]/).pop() || op.target).replace(/\s*\n\s*/g, ' ');
    const occ1 = here || (nodeById(this.model, op.target) ? { diagramId: this.currentId, nodeId: op.target } : null);
    return { name, occ: occ1 };
  }

  // 提案された値を [見出し, 値] で。来歴の印（descriptionSource 等）は判断に要らないので出さない
  opValueRows(op) {
    const NAMES = { description: '説明', physics: '物理的意味', composition: '内訳', label: '名前', name: '名前' };
    const HIDE = new Set(['descriptionSource', 'descriptionBasis', 'descriptionStale']);
    if (op.op === 'set-tags') {
      const r = [];
      if (op.add?.length) r.push(['タグを足す', op.add.join(', ')]);
      if (op.remove?.length) r.push(['タグを外す', op.remove.join(', ')]);
      return r;
    }
    return Object.entries(op.props || {}).filter(([k]) => !HIDE.has(k))
      .map(([k, v]) => [NAMES[k] || k, typeof v === 'string' ? v : JSON.stringify(v)]);
  }

  // 行を押す → その箱のある図へ行き、箱を選ぶ。右ペインは提案のまま（§11.3）で、読んでいた位置も保つ
  revealOpTarget(occ, row) {
    const sc = [this.inspector, this.inspector?.parentElement].filter(Boolean).map(el => [el, el.scrollTop]);
    const idx = row?.dataset.op;
    this.jumpToOccurrence(occ.diagramId, occ.nodeId);
    for (const [el, t] of sc) el.scrollTop = t;
    this.inspector?.querySelectorAll('.de-oprow.de-op-active').forEach(r => r.classList.remove('de-op-active'));
    if (idx != null) this.inspector?.querySelector(`.de-oprow[data-op="${idx}"]`)?.classList.add('de-op-active');
    this.revealNode(occ.nodeId);
  }

  // 箱が画面の外なら、その箱が真ん中に来るように動かす（2D のときだけ。倍率は変えない）
  revealNode(id) {
    const r = this.renderer, n = nodeById(this.model, id);
    if (!r?.view || !r.container || !n || !Number.isFinite(n.x) || !Number.isFinite(n.y)) return;
    const rect = r.container.getBoundingClientRect(), k = r.view.k;
    const cx = (n.x + (n.w || 0) / 2) * k + r.view.x, cy = (n.y + (n.h || 0) / 2) * k + r.view.y;
    if (cx > 20 && cx < rect.width - 20 && cy > 20 && cy < rect.height - 20) return;
    r.view = { ...r.view, x: rect.width / 2 - (n.x + (n.w || 0) / 2) * k, y: rect.height / 2 - (n.y + (n.h || 0) / 2) * k };
    r.applyView?.();
  }

  setVerdict(p, i, verdict, reason) {
    return this.withProjectUnchanged('setVerdict', () => {
      const e = this.verdictEntry(p, { create: true });
      if (!verdict) delete e.results[String(i)];
      else e.results[String(i)] = verdict === 'reject' ? { verdict, reason: reason || '' } : { verdict };
      this.writeVerdicts();
      this.renderProposalList();
      this.renderInspector();
      return true;
    });
  }

  setAnswer(p, qid, text) {
    const e = this.verdictEntry(p, { create: true });
    e.answers[qid] = text;
    this.writeVerdicts();
  }

  // §11.2 判定ファイル。判定済みの op だけを出す（未判定＝defer と同義なので載せない）。
  exportDecisions() {
    return this.withProjectUnchanged('exportDecisions', () => {
      if (!this.proposalDoc) { this.setStatus('提案ファイルを読み込んでから書き出してください', true); return false; }
      const at = new Date().toISOString();
      const decisions = [];
      for (const p of this.proposals()) {
        const e = this.verdictEntry(p);
        const results = Object.keys(e.results || {}).map(Number).sort((a, b) => a - b).map(i => {
          const r = e.results[String(i)];
          return r.verdict === 'reject' ? { op: i, verdict: 'reject', reason: r.reason || '' } : { op: i, verdict: r.verdict };
        });
        const answers = Object.entries(e.answers || {}).filter(([, t]) => String(t).trim() !== '').map(([id, text]) => ({ id, text }));
        if (!results.length && !answers.length) continue;
        const d = { proposal: p.id, by: 'human', at, results };
        if (answers.length) d.answers = answers;
        decisions.push(d);
      }
      if (!decisions.length) { this.setStatus('判定がまだありません（✓ / ✗ を付けてください）', true); return false; }
      const base = (this.proposalFileName || 'proposals.json').replace(/\.proposals\.json$|\.json$/i, '');
      this.deliverReply(JSON.stringify({ decisions }, null, 2), `${base}.decisions.json`, 'decisions', '判定');
      return true;
    });
  }

  // ─── §11.3 キャンバスのプレビュー（派生・保存しない・履歴も積まない） ───
  // 影響を受ける既存ノード/エッジ＝accent リング、add-node / add-edge ＝ゴースト（点線・半透明）。
  // 図のノード id は overlay ビューではローカル id なので、graph 側 id は entityId で引き当てる。
  computeProposalPreview(p) {
    const m = this.model;
    if (!p || !m) return null;
    const nodes = new Set(), edges = new Set(), ghostNodes = [], ghostEdges = [];
    const ghostById = new Map();
    const viewNode = gid => gid == null ? null
      : (m.nodes.find(n => n.id === gid) || m.nodes.find(n => (n.entityId || n.id) === gid) || null);
    const viewEdge = eid => eid == null ? null
      : (m.edges.find(e => e.id === eid) || m.edges.find(e => (e.relationId || e.id) === eid) || null);
    const touchNode = gid => { const n = viewNode(gid); if (n) nodes.add(n.id); return n; };
    const touchEdge = eid => { const e = viewEdge(eid); if (e) edges.add(e.id); return e; };
    const dw = m.layout?.node?.w || 170, dh = m.layout?.node?.h || 44;
    const b = contentBounds(m, 0);
    let gi = 0;
    const endpoint = ref => {
      const id = String(ref ?? '').split(':')[0];
      const n = viewNode(id);
      if (n) { nodes.add(n.id); return { x: n.x, y: n.y, w: n.w, h: n.h, layer: n.layer }; }
      return ghostById.get(id) || null;
    };
    for (const op of p.ops || []) {
      switch (op?.op) {
        case 'set-props': (op.kind === 'edge' ? touchEdge : touchNode)(op.target); break;
        case 'set-tags': touchNode(op.target); break;
        case 'remove-edge': touchEdge(op.target); break;
        case 'add-node': {
          const n = op.node; if (!n?.id) break;
          const already = viewNode(n.id);
          if (already) { nodes.add(already.id); break; }   // もう図にある＝強調で足りる
          const w = n.w || dw, h = n.h || dh;
          const par = n.parent ? viewNode(n.parent) : null;
          let x, y;
          if (typeof n.x === 'number' && typeof n.y === 'number') { x = n.x; y = n.y; }
          else if (par) { x = par.x + par.w + 60; y = par.y + gi * (h + 16); }
          else { x = b.x + gi * (w + 24); y = b.y + b.h + 60; }
          gi++;
          const g = { id: n.id, label: n.name || n.label || n.id, x, y, w, h, layer: par?.layer };
          ghostNodes.push(g); ghostById.set(n.id, g);
          if (par) { nodes.add(par.id); ghostEdges.push({ id: `ghost~parent~${n.id}`, a: { x: par.x, y: par.y, w: par.w, h: par.h, layer: par.layer }, b: g, label: '' }); }
          break;
        }
        case 'add-edge': {
          const e = op.edge; if (!e) break;
          const a = endpoint(e.from), bb = endpoint(e.to);
          if (a && bb) ghostEdges.push({ id: e.id, a, b: bb, label: e.rel || '' });  // 端点が解決したときだけ
          break;
        }
        default: break;   // add-view / set-view は現在の図に映らない
      }
    }
    return { nodes: [...nodes], edges: [...edges], ghostNodes, ghostEdges };
  }

  // MODEL と下部タブの上下比率をドラッグで変更
  setupVSplit(split) {
    let startY = 0, startH = 0;
    const onMove = (e) => {
      const y = e.touches ? e.touches[0].clientY : e.clientY;
      const h = Math.max(80, Math.min(startH - (y - startY), this.sidebar.clientHeight - 120));   // §97 下のパレットの高さ
      this.lowArea.style.flex = `0 0 ${h}px`;
    };
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    split.addEventListener('pointerdown', (e) => {
      startY = e.clientY; startH = this.lowArea.getBoundingClientRect().height;
      window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
      e.preventDefault();
    });
  }

  // 右プロパティパネル（インスペクタ ⇄ JSON タブ）
  buildRightPanel() {
    this.jsonPanel = document.createElement('div'); this.jsonPanel.className = 'de-jsonpanel';
    this.jsonPanel.appendChild(this.buildFloatHead('right', 'PROPERTIES'));   // §96
    const tabs = document.createElement('div'); tabs.className = 'de-tabs';
    this.tabBtns = {};
    for (const [key, label] of [['props', 'CONTENTS'], ['json', 'JSON']]) {   // §96
      const b = document.createElement('button'); b.className = 'de-tab'; b.textContent = label; b.dataset.tab = key;
      b.addEventListener('click', () => this.setRightTab(key));
      this.tabBtns[key] = b; tabs.appendChild(b);
    }
    this.propPane = document.createElement('div'); this.propPane.className = 'de-tabpane'; this.propPane.dataset.tab = 'props';
    this.inspector = document.createElement('div'); this.inspector.className = 'de-section de-inspector';
    this.inspector.innerHTML = '<h3>Inspector</h3><div class="de-help">要素を選択するとプロパティを編集できます</div>';
    this.propPane.appendChild(this.inspector);
    this.jsonPane = document.createElement('div'); this.jsonPane.className = 'de-tabpane'; this.jsonPane.dataset.tab = 'json';
    const jh = document.createElement('div'); jh.className = 'de-section';
    jh.innerHTML = '<h3>JSON — 現在の図（編集すると即反映）</h3>';
    this.jsonArea = document.createElement('textarea'); this.jsonArea.spellcheck = false;
    this.jsonPane.append(jh, this.jsonArea);
    this.jsonPanel.append(tabs, this.propPane, this.jsonPane);
    return this.jsonPanel;
  }

  // 右パネルのタブ切替（props=プロパティ+関係 / json=現在図JSON）
  setRightTab(which) {
    this.rightTab = which;
    for (const [k, b] of Object.entries(this.tabBtns || {})) b.classList.toggle('active', k === which);
    this.propPane?.classList.toggle('de-collapsed', which !== 'props');
    this.jsonPane?.classList.toggle('de-collapsed', which !== 'json');
  }

  // VIEWS ツリー（左ナビ）。link 親子でツリー表示（MODEL と同形）：ダイアグラムアイコン＋展開折りたたみ＋
  // entry はドアマーク🚪・現在図を強調。
  renderDiagramTree() {
    if (!this.navTree) return;
    this.navTree.textContent = '';
    if (!this.diagCollapsed) this.diagCollapsed = new Set();
    const entry = this.project.project.entry;
    const walk = (node, depth) => {
      const d = node.d;
      const hasKids = node.children.length > 0;
      const collapsed = this.diagCollapsed.has(d.meta.id);
      const row = document.createElement('button');
      row.className = 'de-navrow de-entrow'; row.dataset.diagram = d.meta.id;
      row.style.paddingLeft = `${6 + depth * 15}px`;
      if (d.meta.id === this.currentId) row.classList.add('current');
      const chev = document.createElement('span'); chev.className = 'de-chev';
      if (hasKids) {
        chev.textContent = collapsed ? '▸' : '▾'; chev.dataset.role = 'diag-toggle';
        chev.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (this.diagCollapsed.has(d.meta.id)) this.diagCollapsed.delete(d.meta.id); else this.diagCollapsed.add(d.meta.id);
          this.renderDiagramTree();
        });
      } else chev.classList.add('de-chev-leaf');
      const ic = document.createElement('span'); ic.className = 'de-folder-ic'; ic.appendChild(iconSVG(document, 'sitemap', 14));
      const nm = document.createElement('span'); nm.className = 'de-entname'; nm.textContent = langText(d.meta.title || d.meta.id); nm.title = d.meta.title || d.meta.id;   // §133 左は 1 言語（全文はホバー）
      row.append(chev, ic, nm);
      if (d.meta.id === entry) { const door = document.createElement('span'); door.className = 'de-entrydoor'; door.appendChild(iconSVG(document, 'door', 13)); door.title = 'Entry（最初に開く図）'; row.appendChild(door); }
      row.title = d.meta.id;
      row.addEventListener('click', () => this.goToDiagram(d.meta.id));
      this.navTree.appendChild(row);
      if (!collapsed) for (const c of node.children) walk(c, depth + 1);
    };
    for (const root of this.buildDiagramForest()) walk(root, 0);
  }

  // フォルダツリー（MBSE エンティティ階層＝フォルダ・parent 隣接・cycle 安全）。
  // フォルダアイコン＋展開折りたたみ＋ツリー字下げ。検索時はフラット絞り込み。台帳が空なら非表示。
  // 開発メモ 項目5-B: MODEL の見出し直下に「追跡 N 件中 M 件を表示（除外 K 件）」を出す。
  // project.coverage が無い（rules 側が--no-descriptions等で持たせていない・古いグラフ）ときは
  // 何も足さない ＝ この機能が無かった頃と表示が変わらない。
  renderModelCoverage() {
    if (!this.entCoverage) return;
    const cov = this.project?.project?.coverage;
    if (!cov || typeof cov.filesScanned !== 'number') { this.entCoverage.style.display = 'none'; return; }
    this.entCoverage.style.display = '';
    // ⚠「追跡」ではなく「走査」。filesScanned は抽出器がディスク上で見たファイル数で、
    //   git の追跡ファイル数とは一致しない（実測 2026-09-20・ある実リポジトリ: 走査 1753 / git 追跡 1651。
    //   差の主因は .gitignore 済みの tools/diagram_engine/scratchpad/ 101 件）。
    //   網羅性を答えるための表示なので、ここで両者を取り違えると質問の答えそのものが嘘になる。
    // §98 字を減らす: 行は「表示 / 走査」の数だけ。文はホバーで読む
    this.entCoverage.textContent = `${cov.filesShown} / ${cov.filesScanned} 件`;
    const rules = Array.isArray(cov.excludedByRule) ? cov.excludedByRule : [];
    // hover で内訳（どの規則で何件）。個々の除外ファイル名は project.coverage 自体が持たない
    // （GRAPH_CONTRACT §27・§13 と同じ理由）ので、ここに出す内訳も規則名と件数だけ。
    const full = `走査 ${cov.filesScanned} 件中 ${cov.filesShown} 件を表示（除外 ${cov.filesExcluded} 件）`;
    this.entCoverage.title = full + (rules.length
      ? '\n除外の内訳（規則 → 件数）:\n' + rules.map(r => `  ${r.pattern} → ${r.count}`).join('\n')
      : '');
  }

  // §99 大見出しの語。project.headline があればそれ。無ければ中身から決める
  heroText() {
    const p = this.project?.project || {};
    if (this.stlOpen) return { word: 'CAD', sub: '3D · STL' };
    if (typeof p.headline === 'string' && p.headline.trim()) return { word: p.headline.trim(), sub: p.title || '' };
    const code = /^code-map/.test(p.id || '') || /\$\{line\}/.test(p.sourceUrl || '');
    const word = code ? 'CODE MAP' : p.coverage ? 'REPOSITORY' : 'DIAGRAM';
    return { word, sub: p.title || '' };
  }
  updateHero() {
    if (!this.heroWord) return;
    const { word, sub } = this.heroText();
    this.heroWord.textContent = word; this.heroSub.textContent = sub; this.heroSub.title = sub;
    // §107 左の上のタブ名: ファイルが並ぶ画面（リポジトリ・コード・CAD）は FILES、手描きの図は ITEMS
    const p = this.project?.project || {};
    const files = this.stlOpen || p.coverage || /^code-map/.test(p.id || '') || /\$\{line\}/.test(p.sourceUrl || '') || word !== 'DIAGRAM';
    const tab = files ? 'FILES' : 'ITEMS';
    if (this.lowTabBtns?.model) this.lowTabBtns.model.textContent = tab;
    if (this.entSearch) this.entSearch.placeholder = '検索…';   // §133 短く
  }

  renderEntityTree() {
    // §76 MODEL は実物（フォルダ・ファイル・関数）の木。要約図のためだけに作った箱は tag "view-only" を付けて木から外す（図には出る）
    const isViewOnly = e => Array.isArray(e.tags) && e.tags.includes('view-only');
    this.updateHero();
    if (!this.entTree || !this.entSec) return;
    this.renderModelCoverage();
    const ents = this.project.entities || [];
    this.entSec.classList.toggle('de-collapsed', ents.length === 0);
    if (this.lowTabBtns?.model) {   // §97 一覧が空ならタブも出さない
      this.lowTabBtns.model.hidden = ents.length === 0;
      if (!ents.length && this.leftTab === 'model') this.setLeftTab('diagram');
      else if (ents.length && !this.leftTabChosen && this.leftTab !== 'proposals') this.setLeftTab('model');   // 既定は先頭のタブ
    }
    // 台帳空でも古い行を残さない（別図切替時の DOM 残留防止）
    this.entTree.textContent = '';
    if (this.entScopeTree) this.entScopeTree.textContent = '';
    if (this.entExtTree) this.entExtTree.textContent = '';
    if (!ents.length) { this.setSubsectionVisible(this.entScopeHead, this.entScopeTree, false); this.setSubsectionVisible(this.entExtHead, this.entExtTree, false); return; }
    if (!this.entCollapsed) {
      // 各セクションの**第1階層は既定で畳む**（2026-09-21・ユーザー要望:「ルートや EXTERNAL の
      // 第一階層がデフォルトで折りたたまれていない」）。MODEL は網羅の一覧なので、
      // 開いた瞬間に全部の子まで見せると（ある実リポジトリでは 1952 行）目的の階層まで辿り着けない。
      // ⚠ 「ルートだけ畳む」では駄目だった（実測: ある実リポジトリを 1 回開くと 1928 行が一度に出る）。
      //   **子を持つノードは全部畳む** ＝ 開いた 1 段の直下だけが見える、という
      //   ふつうのファイルツリーの挙動にする。
      // 一度でも ▸ を押せば entCollapsed に差分が乗るので、その後はユーザーの操作が勝つ。
      this.entCollapsed = new Set(
        ents.filter(e => childEntities(this.project, e.id).length > 0).map(e => e.id),
      );
    }
    const q = (this.entSearch?.value || '').trim().toLowerCase();
    if (q) {
      // 検索はセクションを跨いで効かせる（フォルダ／スコープ／外部の全 ents を対象に既にしている）。
      // 見せ方は「1本のフラット一覧」を維持: 3セクションに分けて出すと各セクション見出しが
      // 何度も出て縦に間延びし、ヒット件数が少ない検索結果では逆に読みにくかった（実際に
      // 切り替えて比較した結果の判断）。代わりに行のツールチップ(title)に元セクションが
      // わかる情報（フォルダ/scope/ext の別と type）を含めている（entityRow 参照）。
      this.setSubsectionVisible(this.entScopeHead, this.entScopeTree, false);
      this.setSubsectionVisible(this.entExtHead, this.entExtTree, false);
      // §79 索引で探す（名前・英名・説明・タグ・ファイル名。大小・全角半角・かな・1 字違いを吸収）。強い順。
      // 索引は毎回作る（千件で数 ms。名前や説明の書き換えに古い索引が残らない）
      const hits = searchIndex(buildSearchIndex(ents.filter(e => !isViewOnly(e))), q, 100000);
      this.entTree.insertAdjacentHTML('beforeend', `<div class="de-help de-search-count">${hits.length} 件</div>`);
      for (const h of hits.slice(0, 200)) {
        const row = this.entityRow(h.e, 0, false, false);
        // どこで当たったかを横に出す（名前で当たったときは名前そのものなので欄名だけ）
        const why = document.createElement('span'); why.className = 'de-search-why';
        why.textContent = h.field === 'name' ? (h.fuzzy ? '名前（近い）' : '') : `${h.fieldLabel}${h.fuzzy ? '（近い）' : ''}「${h.snippet}」`;
        if (why.textContent) row.appendChild(why);
        this.entTree.appendChild(row);
      }
      if (hits.length > 200) this.entTree.insertAdjacentHTML('beforeend', `<div class="de-help">… 他 ${hits.length - 200} 件</div>`);
      return;
    }
    // 判定軸: id の "~scope/" "~ext/" 接頭辞ではなく、抽出器が既にノードへ付けている
    // e.type（'scope' | 'external'）を見る。接頭辞は抽出器（利用側の rules ファイル）の都合の
    // 命名規則にすぎず、他プロジェクトへ可搬にするなら意味を持つ属性で判定すべき。
    // 実データ（利用側の構造図 JSON）で確認済み: scope=11件・external=13件、いずれも type が
    // そのまま立っている（props.role==='scope' も scope 側は同じ情報を重複して持つが、
    // external 側には role が無いので type を単一の判定軸にする）。
    const isScope = e => e.type === 'scope';
    const isExt = e => e.type === 'external';
    const visited = new Set();
    // render=false でも再帰して visited を付ける＝折りたたんだ子孫が「取り残し」で再出現しない
    const walk = (tree, e, depth, render) => {
      if (visited.has(e.id)) return; // cycle 防止
      visited.add(e.id);
      const kids = childEntities(this.project, e.id);
      if (isViewOnly(e)) render = false; // §76 図のためだけの箱（tag "view-only"）は木に出さない＝配下も
      const collapsed = this.entCollapsed.has(e.id);
      if (render) tree.appendChild(this.entityRow(e, depth, kids.length > 0, collapsed));
      for (const c of kids) walk(tree, c, depth + 1, render && !collapsed);
    };
    // 1) フォルダの木: ルートのうち scope/external を除いたもの（従来どおり単一ルート）
    for (const r of rootEntities(this.project)) if (!isScope(r) && !isExt(r)) walk(this.entTree, r, 0, true);
    // 2) スコープ: 平坦寄りの一覧（現状は子を持たないが、将来子ができても崩れないよう walk を再利用）
    for (const r of rootEntities(this.project)) if (isScope(r)) walk(this.entScopeTree, r, 0, true);
    // 3) 外部: viewer 系は配下にサブページを持つ（例: ~ext/host_private/pub/sample_app）ので
    //    折りたたみ付きの木として描く
    for (const r of rootEntities(this.project)) if (isExt(r)) walk(this.entExtTree, r, 0, true);
    // 真の取り残し（cycle 孤児のみ・上記3種のどれでも拾えなかったもの）はフォルダの木に出す
    for (const e of ents) if (!visited.has(e.id) && !isViewOnly(e)) this.entTree.appendChild(this.entityRow(e, 0, false, false));
    this.setSubsectionVisible(this.entScopeHead, this.entScopeTree, this.entScopeTree.childElementCount > 0);
    this.setSubsectionVisible(this.entExtHead, this.entExtTree, this.entExtTree.childElementCount > 0);
  }

  // スコープ/外部セクションの見出し・中身を、件数が0なら隠す（entSec 全体を隠す既存の
  // 仕組み: `ents.length===0` → de-collapsed と同じ考え方を小見出し単位に適用）。
  setSubsectionVisible(head, tree, visible) {
    if (head) head.style.display = visible ? '' : 'none';
    if (tree) tree.style.display = visible ? '' : 'none';
  }

  entityRow(e, depth, hasChildren, collapsed) {
    const occ = occurrencesOf(this.project, e.id);
    const row = document.createElement('button');
    row.className = 'de-navrow de-entrow'; row.dataset.entity = e.id;
    row.style.paddingLeft = `${6 + depth * 15}px`;
    // 展開/折りたたみシェブロン（子ありのみ・クリックで toggle・行ジャンプへは伝播させない）
    const chev = document.createElement('span'); chev.className = 'de-chev';
    if (hasChildren) {
      chev.textContent = collapsed ? '▸' : '▾';
      chev.dataset.role = 'ent-toggle';
      chev.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (this.entCollapsed.has(e.id)) this.entCollapsed.delete(e.id); else this.entCollapsed.add(e.id);
        this.renderEntityTree();
      });
    } else { chev.classList.add('de-chev-leaf'); }
    // フォルダアイコン（全ノードにフォルダマーク）
    const ic = document.createElement('span'); ic.className = 'de-folder-ic';
    const stlTarget = openKindOfPath(e.props?.path || '') === 'stl' ? openTargetOf(this.project, { entityId: e.id }) : null;
    ic.appendChild(iconSVG(document, stlTarget ? 'cube' : 'folder', 14));   // §78 STL は立方体の印
    const nm = document.createElement('span'); nm.className = 'de-entname'; nm.textContent = e.name || e.id;
    const cnt = document.createElement('span'); cnt.className = 'de-entcount';
    if (occ.length) cnt.textContent = `·${occ.length}`;
    row.append(chev, ic, nm, cnt);
    row.title = `${e.id}${e.type ? ' (' + e.type + ')' : ''} — 出現 ${occ.length} 箇所`;
    const addKey = ev => (ev.ctrlKey || ev.metaKey) && !!stlTarget?.sameOrigin && !!this.stlOpen;
    row.addEventListener('click', ev => { if (!addKey(ev)) this.jumpToEntity(e.id); });
    // §78 STL の行はダブルクリックで中央に 3D 表示（図に出ていないファイルでも開ける）。
    // §78.3 Ctrl/⌘＋ダブルクリック・行の「＋」は、いま出ている STL に部品として足す（並べる）
    if (stlTarget?.sameOrigin) {
      row.dataset.openKind = 'stl';
      const spec = { id: e.id, name: e.name || e.id, url: stlTarget.url };
      row.addEventListener('dblclick', ev => this.openStl(spec, { add: ev.ctrlKey || ev.metaKey }));
      if (this.stlOpen) {
        const add = document.createElement('button');
        add.className = 'de-stl-add'; add.dataset.act = 'stl-add'; add.textContent = '＋';
        add.addEventListener('click', ev => { ev.stopPropagation(); this.openStl(spec, { add: true }); });
        add.addEventListener('dblclick', ev => ev.stopPropagation());
        row.appendChild(add);
        this.syncStlAddButtons(add);
      }
    }
    return row;
  }

  // エンティティの初出図へジャンプ（現在図優先）。未配置なら状態メッセージ。
  jumpToEntity(entityId) {
    this.closeStl();   // §78 ツリーで別のものを選んだら図へ戻る
    const occ = occurrencesOf(this.project, entityId);
    if (occ.length) { const t = occ.find(o => o.diagramId === this.currentId) || occ[0]; this.jumpToOccurrence(t.diagramId, t.nodeId); }
    else this.setStatus(`エンティティ ${entityId} は未配置（どの図にも出現しません）`);
  }

  // 図の親子フォレストを構築。子 = その図のノード link 先の図。entry・非被リンク図がルート。
  // §7.4: 仮想ビュー（view~<nodeId>）は VIEWS ツリーに出さない（transient。現在地はキャンバスの枠の
  // ラベルが名指しし、戻るは ← ボタン。§39 でパンくずは廃止した）
  buildDiagramForest() {
    const real = this.project.diagrams.filter(d => !d.__virtual);
    const byId = new Map(real.map(d => [d.meta.id, d]));
    const childrenOf = new Map();
    const linked = new Set();
    for (const d of real) {
      const kids = [], seen = new Set();
      for (const n of d.nodes) {
        if (n.link && byId.has(n.link) && n.link !== d.meta.id && !seen.has(n.link)) {
          seen.add(n.link); kids.push(n.link); linked.add(n.link);
        }
      }
      childrenOf.set(d.meta.id, kids);
    }
    const entry = this.project.project.entry;
    const roots = real.filter(d => d.meta.id === entry || !linked.has(d.meta.id));
    roots.sort((a, b) => (b.meta.id === entry ? 1 : 0) - (a.meta.id === entry ? 1 : 0)); // entry を先頭へ
    const visited = new Set();
    const build = id => {
      if (visited.has(id)) return null; // サイクル防止
      visited.add(id);
      return { d: byId.get(id), children: (childrenOf.get(id) || []).map(build).filter(Boolean) };
    };
    const forest = roots.map(r => build(r.meta.id)).filter(Boolean);
    for (const d of real) if (!visited.has(d.meta.id)) { const n = build(d.meta.id); if (n) forest.push(n); }
    return forest;
  }

  buildPalette() {
    const sec = document.createElement('div');
    sec.className = 'de-section de-palette-root';
    this.paletteRoot = sec;
    const svgOf = (glyph, vb = 24) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', `0 0 ${vb} ${vb}`); svg.setAttribute('width', '22'); svg.setAttribute('height', '22');
      svg.innerHTML = glyph; return svg;
    };
    const grid = (cls = '') => { const g = document.createElement('div'); g.className = `de-palette ${cls}`.trim(); return g; };
    // §59 モードごとの区画。data-modes に出すモードを書き、applyPaletteMode が hidden を切り替える
    const part = (modes, ...children) => { const d = document.createElement('div'); d.className = 'de-palpart'; d.dataset.modes = modes; d.append(...children); sec.appendChild(d); return d; };
    const h3 = (text) => { const h = document.createElement('h3'); h.textContent = text; return h; };
    const sub = (text) => { const h = document.createElement('div'); h.className = 'de-palette-head'; h.textContent = text; return h; };
    const iconBtn = (title, glyph, data) => {
      const b = document.createElement('button');
      Object.assign(b.dataset, data);
      b.title = title; b.setAttribute('aria-label', title);   // §53 アイコンだけ。名前はホバーと読み上げ
      b.appendChild(glyph);
      return b;
    };

    // ── 一番上: モード切り替え（Basic / System / Templates）
    const sw = document.createElement('div'); sw.className = 'de-palmode'; sw.setAttribute('role', 'tablist');
    for (const [mode, label] of PALETTE_MODES) {
      const b = document.createElement('button'); b.dataset.mode = mode; b.textContent = label; b.setAttribute('role', 'tab');
      b.addEventListener('click', () => this.setPaletteMode(mode));
      sw.appendChild(b);
    }
    sec.appendChild(sw);

    // ── 箱（Basic＝基本図形 / System＝システム部品）
    const addNodeButton = (pal, item, glyph) => {
      const b = iconBtn(item.label, glyph, { type: item.type });
      // §50 キャンバスへドラッグ＆ドロップでも置ける（クリック → クリックも残す）
      b.addEventListener('pointerdown', (e) => this.beginPaletteDrag(e, item, b));
      b.addEventListener('click', () => {
        if (this.paletteDropped) { this.paletteDropped = false; return; }   // ドロップ直後の click は無視
        const next = this.armedType === item.type ? null : item.type;
        this.disarm();
        this.armedType = next;
        b.classList.toggle('armed', !!next);
        this.setStatus(next ? `Click the canvas to place: ${item.label}` : '');
      });
      pal.appendChild(b);
    };
    const shapes = grid();
    for (const item of BASIC_SHAPES) addNodeButton(shapes, item, svgOf(item.glyph));
    // §157 ペン（手描き）。押している間はキャンバスに線を描ける。もう一度押すか Esc で止める（ドラッグで置く図形ではない）
    {
      const b = iconBtn('Pen', svgOf('<path d="M4 18 C8 10, 12 20, 20 6"/>'), { type: 'ink', role: 'pen' });
      b.addEventListener('click', () => this.setPen(this.armedType !== 'ink'));
      shapes.appendChild(b);
    }
    part('basic', h3('Shapes'), shapes);
    const parts = grid();
    for (const item of NODE_PALETTE) addNodeButton(parts, item, iconSVG(document, item.icon, 22));
    part('system', h3('System parts'), parts);

    // ── 線: 経路（両モード共通）→ Basic は線種・先端、System は意味の種類
    const rpal = grid('de-route-palette');
    for (const r of EDGE_ROUTES) {
      const b = iconBtn(r.label, svgOf(r.glyph, 22), { route: r.kind });
      b.classList.toggle('current', r.kind === this.edgeRoute);
      b.addEventListener('click', () => {
        this.edgeRoute = r.kind;
        for (const x of rpal.children) x.classList.toggle('current', x.dataset.route === r.kind);
        const preset = this.paletteMode === 'basic' ? 'line' : (this.armedEdge && this.armedEdge !== 'line' ? this.armedEdge : this.lastEdgePreset && this.lastEdgePreset !== 'line' ? this.lastEdgePreset : 'flow');
        this.disarm(); this.armEdge(preset);
      });
      rpal.appendChild(b);
    }
    this.routePaletteEl = rpal;
    part('basic system', h3('Connector'), rpal);
    // §59 Basic: 線種と先端。押すとその見た目の「素の線」を引く状態になる（preset は付けない）
    const lpal = grid('de-line-palette');
    for (const l of LINE_KINDS) {
      const b = iconBtn(l.label, svgOf(l.glyph, 22), { line: l.line });
      b.classList.toggle('current', l.line === this.lineStyle.line);
      b.addEventListener('click', () => {
        this.lineStyle.line = l.line;
        for (const x of lpal.children) x.classList.toggle('current', x.dataset.line === l.line);
        this.disarm(); this.armEdge('line');
      });
      lpal.appendChild(b);
    }
    const hpal = grid('de-head-palette');
    for (const hd of HEAD_KINDS) {
      const b = iconBtn(hd.label, svgOf(hd.glyph, 22), { head: hd.head });
      b.classList.toggle('current', hd.head === this.lineStyle.head);
      b.addEventListener('click', () => {
        this.lineStyle.head = hd.head;
        for (const x of hpal.children) x.classList.toggle('current', x.dataset.head === hd.head);
        this.disarm(); this.armEdge('line');
      });
      hpal.appendChild(b);
    }
    this.linePaletteEl = lpal; this.headPaletteEl = hpal;
    part('basic', sub('Line'), lpal, sub('Arrowhead'), hpal);
    // §49 System: 意味の種類（流れ・依存…）。選ぶ → つなぐ元 → つなぐ先。1 本引いたら選択は外れる（§56）
    const epal = grid('de-edge-palette');
    for (const item of EDGE_PALETTE) {
      const key = item.key || item.preset;
      const g = document.createElement('span'); g.className = 'de-edge-glyph'; g.textContent = item.glyph;
      const b = iconBtn(item.label, g, { preset: key });
      b.addEventListener('click', () => {
        const next = this.armedEdge === key ? null : key;
        this.disarm();
        if (next) this.armEdge(next);
      });
      epal.appendChild(b);
    }
    this.edgePaletteEl = epal;
    part('system', sub('Relation'), epal);

    // ── §59 Templates: 押すとひな形を図に作る
    const tpal = grid('de-template-palette');
    for (const t of TEMPLATES) {
      const b = iconBtn(t.label, svgOf(t.glyph), { template: t.id });
      b.addEventListener('click', () => this.insertTemplate(t.id));
      tpal.appendChild(b);
    }
    part('templates', h3('Templates'), tpal);
    this.applyPaletteMode();
    return sec;
  }

  // §59 Palette のモード（basic / system / templates）。端末に記憶する
  setPaletteMode(mode) {
    if (!PALETTE_MODES.some(([m]) => m === mode)) return;
    this.paletteMode = mode;
    try { localStorage.setItem(PALETTE_MODE_KEY, mode); } catch { /* ストレージ不可でも動く */ }
    this.disarm();
    this.applyPaletteMode();
  }

  applyPaletteMode() {
    const root = this.paletteRoot; if (!root) return;
    for (const b of root.querySelectorAll('.de-palmode button')) {
      const on = b.dataset.mode === this.paletteMode;
      b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on));
    }
    for (const p of root.querySelectorAll('.de-palpart')) p.hidden = !p.dataset.modes.split(' ').includes(this.paletteMode);
  }

  // §59 テンプレートをひな形として置く。手で描く図でなければ新しい図を作ってから置く。
  // 既存の中身の右に並べ、置いたもの全部を選んだ状態にする（そのままドラッグで動かせる）
  insertTemplate(id) {
    const t = TEMPLATES.find(x => x.id === id);
    if (!t || !this.editable || !this.model) return false;
    if (this.isGenerated || this.model.select) this.addDiagram();
    if (this.locked) this.setLocked(false, { persist: false });
    if (this.projection !== 'flat') this.setProjection('flat');
    this.disarm();
    const { nodes, edges } = t.build();
    const ns = this.model.nodes;
    const g = this.model.meta.grid;
    const x0 = snap(ns.length ? Math.max(...ns.map(n => n.x + n.w)) + 80 : 40, g);
    const y0 = snap(ns.length ? Math.min(...ns.map(n => n.y)) : 40, g);
    const ids = new Map();
    for (const s of nodes) {
      const nid = freshId(this.model, 'n');
      ids.set(s.k, nid);
      const noPorts = ['text', 'note', 'actor', 'pictogram'].includes(s.type) || s.w < 20;
      const node = {
        id: nid, type: s.type, label: s.label ?? '', x: snap(x0 + s.x, g), y: snap(y0 + s.y, g), w: s.w, h: s.h,
        layer: this.model.layers[0].id,
        ports: noPorts ? [] : s.top   // §63 上にも受け口（右から出て下の段の箱へ上から入る）
          ? [{ id: 'in', side: 'left', offset: 0.5, kind: 'in' }, { id: 'out', side: 'right', offset: 0.5, kind: 'out' }, { id: 'top', side: 'top', offset: 0.5, kind: 'in' }]
          : s.tb   // §61 上下に流れる図（ロジックツリー）は上で受けて下から出す
          ? [{ id: 'in', side: 'top', offset: 0.5, kind: 'in' }, { id: 'out', side: 'bottom', offset: 0.5, kind: 'out' }]
          : [{ id: 'in', side: 'left', offset: 0.5, kind: 'in' }, { id: 'out', side: 'right', offset: 0.5, kind: 'out' }],
      };
      if (s.w < 20) { node.x = x0 + s.x; node.y = y0 + s.y; }   // 線の端の小さな点はグリッドに吸わせない（線がずれる）
      if (s.style) node.style = { ...s.style };
      this.model.nodes.push(node);
    }
    for (const s of edges) {
      this.model.edges.push({
        id: freshId(this.model, 'e'), from: ids.get(s.from) + (s.fromPort ? `:${s.fromPort}` : s.ports ? ':out' : ''), to: ids.get(s.to) + (s.toPort ? `:${s.toPort}` : s.ports ? ':in' : ''), kind: s.kind || 'orthogonal',
        line: s.line || 'solid', arrowStart: 'none', arrowEnd: s.head || 'none', ...(s.label ? { label: s.label } : {}),
      });
    }
    this.commit();
    this.setMulti([...ids.values()]);
    this.renderer.fit?.();
    this.closeDrawerOnPhone();
    this.setStatus(`${t.label}: template placed. Drag to move, double-click a box (or just type) to write in it`);
    return true;
  }

  // §50 パレットの箱をキャンバスへドラッグ＆ドロップで置く。動かした距離が小さければ従来のクリック扱い。
  beginPaletteDrag(e, item, btn) {
    if (e.button !== undefined && e.button !== 0) return;
    const sx = e.clientX, sy = e.clientY;
    let ghost = null;
    const move = (ev) => {
      if (!ghost && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      if (!ghost) { ghost = document.createElement('div'); ghost.className = 'de-drag-ghost'; ghost.textContent = item.label; document.body.appendChild(ghost); }
      ghost.style.left = `${ev.clientX + 8}px`; ghost.style.top = `${ev.clientY + 8}px`;
    };
    const up = (ev) => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
      if (!ghost) return;                                  // ほぼ動いていない＝クリック（click ハンドラに任せる）
      ghost.remove();
      this.paletteDropped = true; setTimeout(() => { this.paletteDropped = false; }, 0);
      const r = this.viewport.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) return;   // キャンバスの外
      if (!this.canEditGeometry) { this.setStatus('ロック中は箱を置けません（L キーまたは錠アイコンで解除。2D 投影のみ）', true); return; }
      this.disarm();
      this.addNode(item.type, this.renderer.toLogical(ev.clientX, ev.clientY));
      this.closeDrawerOnPhone();
      this.setStatus(`${item.label} を置きました（ドラッグで移動・Shift＋ドラッグで線・ダブルクリックで名前）`);
    };
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
  }

  // §55 スマホ（≤720px）では左ペインが画面の 6 割を覆うオーバーレイなので、箱を置いたら閉じて図を空ける。
  // 開いたままだと、置いた箱がペインの下に隠れたり、指でつかめる範囲が狭くなったりして「動かせない」になる。
  closeDrawerOnPhone() {
    if (!matchMedia('(max-width: 720px)').matches || !this.panelState || this.panelState.sidebar) return;
    this.togglePanel('sidebar');
  }

  armEdge(preset) {
    this.armedEdge = preset; this.edgeSource = null; this.lastEdgePreset = preset;
    for (const x of this.edgePaletteEl?.children || []) x.classList.toggle('armed', x.dataset.preset === preset);
    for (const x of this.routePaletteEl?.children || []) x.classList.toggle('armed', x.dataset.route === this.edgeRoute);
    if (preset === 'line') {   // §59 Basic の素の線: いま選んでいる線種・先端が「選択中」
      for (const x of this.linePaletteEl?.children || []) x.classList.toggle('armed', x.dataset.line === this.lineStyle.line);
      for (const x of this.headPaletteEl?.children || []) x.classList.toggle('armed', x.dataset.head === this.lineStyle.head);
    }
    const item = edgePaletteItem(preset);
    const route = EDGE_ROUTES.find(r => r.kind === this.edgeRoute)?.label || '';
    this.setStatus(`${item?.label || preset} (${route}): click the source box (Esc to cancel)`);
  }

  // §49 コネクタ選択中のクリック。1 回目＝元、2 回目＝先。空白をクリックしたら元を取り消す。
  edgeClick(e) {
    const hit = this.renderer.hitTest?.(e.clientX, e.clientY);
    const nodeId = hit && (hit.kind === 'node' || hit.kind === 'link' || hit.kind === 'port') ? hit.id : null;
    const label = edgePaletteItem(this.armedEdge)?.label || this.armedEdge;
    if (!nodeId) {
      if (this.edgeSource) { this.edgeSource = null; this.select(null); this.setStatus(`${label}: 取り消しました。つなぐ元の箱をクリック`); }
      return;
    }
    if (!this.edgeSource) {
      this.edgeSource = nodeId; this.select({ kind: 'node', id: nodeId });
      this.setStatus(`${label}: つなぐ先の箱をクリック（空白で取り消し）`);
      return;
    }
    if (nodeId === this.edgeSource) { this.setStatus('同じ箱どうしはつなげません。別の箱をクリック', true); return; }
    const id = this.addEdge(this.edgeSource, nodeId, this.armedEdge);
    // §56 1 本引いたら普通の操作に戻す（PowerPoint と同じ）。選んだままだと、箱をつかんでも移動にならず
    //   「次の線の元」になってしまい、ユーザーには「線をつなぐと箱が動かせない」に見えていた。続けて引くなら Shift＋ドラッグ
    this.disarm();
    this.setStatus(`${label} を引きました（続けて引くなら、もう一度コネクタを選ぶか、箱を Shift＋ドラッグ）`);
    return id;
  }

  // 線を 1 本足す。preset の見た目を明示値として焼く（normalize を通らない追加でも描画が決まるように）
  // key はパレットの項目（'curve' など）でも preset 名でもよい。kind（経路）は項目が持てば従う
  addEdge(from, to, key = 'flow') {
    const id = freshId(this.model, 'e');
    if (key === 'line') {   // §59 Basic の素の線（preset なし。Palette で選んだ経路・線種・先端）
      this.model.edges.push({ id, from, to, kind: this.edgeRoute || 'orthogonal', line: this.lineStyle.line, arrowStart: 'none', arrowEnd: this.lineStyle.head });
      this.select({ kind: 'edge', id });
      this.commit();
      return id;
    }
    const item = edgePaletteItem(key);
    const preset = item?.preset || key;
    const look = EDGE_PRESETS[preset] || EDGE_PRESETS.flow;
    this.model.edges.push({
      id, from, to, kind: item?.kind || this.edgeRoute || 'orthogonal', preset,   // §55 経路はパレットで選んだもの
      arrowStart: look.arrowStart || 'none', arrowEnd: look.arrowEnd || 'none', line: look.line || 'solid',
    });
    this.select({ kind: 'edge', id });
    this.commit();
    return id;
  }

  // Help → 使い方（Manual）: 操作説明＋「このツールは何か／他のプロジェクトへどう持って行くか」。
  // BOOTSTRAP.md と同じことをアプリの中でも読めるようにする（配って渡されるのは index.html 1 枚なので、
  // 手元にリポジトリの md が無い相手でも使い始められる必要がある）。
  showManual() {
    this.closeMenus();
    document.querySelector('.de-modal-overlay')?.remove();
    const overlay = document.createElement('div'); overlay.className = 'de-modal-overlay'; overlay.dataset.role = 'manual';
    const box = document.createElement('div'); box.className = 'de-modal';
    box.innerHTML = '<div class="de-modal-head"><b>使い方 — diagram engine</b></div>'
      + '<div class="de-modal-body de-selectable">'
      + '<h4>このツールは何か</h4>'
      + 'データは<b>全部グラフ</b>（<code>graph.nodes</code> / <code>graph.edges</code>）。図はそのグラフに対する'
      + '<b>select（絞り込み）＋ layout（配置）の投影</b>で、図そのものはデータを持たない。<br>'
      + '2D / 2.5D / 3D は<b>同じデータの見せ方違い</b>。図を増やしても真実は 1 つのまま増えない。'
      + '<h4>他のプロジェクトに使う（3 ステップ）</h4>'
      + '1. 図エンジンのフォルダ（<code>bin/</code> <code>interactive/</code> を含むもの）を丸ごとコピー<br>'
      + '2. <code>node bin/extract.mjs &lt;repo&gt; --rules bin/rules/default.json --out graph.json</code><br>'
      + '3. <code>index.html?src=graph.json</code> を http で開く（<code>file://</code> は fetch できない）<br>'
      + '<b>汎用なのはエンジン、プロジェクト固有なのは <code>bin/rules/*.json</code> だけ</b>'
      + '（除外・役割・layer タグ・関係の抽出規則）。構造を変えたら rules を直して再抽出する。'
      + '<h4>リポジトリ以外にも使える</h4>'
      + '手書きの <code>graph.json</code> でも動く。新システム構成 / 組織図 / MBSE モデル / DB スキーマ / 学習ロードマップなど。最小形:<br>'
      + '<pre>{ "project": { "id": "p", "title": "例", "entry": "v1" },\n'
      + '  "graph": {\n'
      + '    "nodes": [ { "id": "a", "name": "受信機" },\n'
      + '               { "id": "b", "name": "制御" } ],\n'
      + '    "edges": [ { "id": "r1", "rel": "flow", "from": "a", "to": "b" } ] },\n'
      + '  "diagrams": [ { "meta": { "id": "v1", "title": "全体" },\n'
      + '    "select": { "rels": ["flow"] },\n'
      + '    "layout": { "algorithm": "layered", "direction": "LR" } } ] }</pre>'
      + 'AI に書かせるときは <code>schema/project.schema.json</code> と <code>GRAPH_CONTRACT.md</code> を渡す。'
      + '<h4>実体を開く</h4>'
      + 'ノードを選ぶと要約の直下に <b>「開く」</b>（<kbd>O</kbd> キーでも可）。開き先は次の順で決まる:<br>'
      + '① <code>props.href</code>（明示 URL）→ ② <code>project.sourceRoot</code> ＋ <code>props.path</code> → ③ <code>props.preview</code>（抽出時に埋めた抜粋）。<br>'
      + '<b>認証付きの配信先</b>（Cloudflare Access 等）なら、実体も一緒に置けるので <code>sourceRoot</code> 経由で<b>全ファイルが全文で開ける</b>。'
      + '公開ホストでは<b>公開済みのものだけ</b>（href 経由）で、未公開ファイルは preview があればそれ、無ければ理由を出す。<br>'
      + '<code>.html</code> はサンドボックス iframe ／ 画像は <code>&lt;img&gt;</code> ／ その他テキストはソース表示。'
      + '<b>別オリジンは取得も埋め込みもせず</b>「新しいタブで開く」リンクだけを出す。<br>'
      + '<b>ローカルのコツ</b>: <code>index.html?src=graph.json&amp;root=../</code> のように '
      + '<code>?root=</code> を足すと sourceRoot を上書きできる（root はこの HTML から見たリポジトリ直下への相対パス）。<br>'
      + '<b>フォルダには「開く」が出ない</b>。実体がディレクトリで、配信はファイルしか置かないため必ず 404 になる。'
      + '代わりに <b>「中を見る（子の件数）」</b>が出る＝そこは<b>掘る</b>場所。'
      + '<h4>ロック（既定 ON）と ダブルクリック</h4>'
      + 'アイコンバーの<b>錠アイコン</b>（<kbd>L</kbd> キー）で切替。<b>ロック中は図の形を変えられない</b>'
      + '＝箱の移動・結線・経由点・ノード追加・削除がすべて止まる。<br>'
      + '読むために触っただけで箱が動き、気づかないまま保存されるのを防ぐための既定。'
      + 'パン・ズーム・選択・▸ 展開・↗ ドリルダウン・右ペインの閲覧と編集はロック中でもできる。<br>'
      + '<b>ダブルクリック＝その箱の中へ掘る</b>（ロック中＝既定）。読むときに一番よく使う操作なので、'
      + 'こちらを既定にした。<b>ロックを外すとダブルクリックはラベルの直接編集</b>に変わる。'
      + '<h4>つながりだけを見る（近傍フォーカス）</h4>'
      + '箱か線を<b>クリックすると、それと直接つながっているものだけが残り、他は淡くなる</b>。'
      + '消さずに淡くしているのは、全体の形が消えると位置関係の手がかりまで失われるため。<br>'
      + '何もない所をクリック（または <kbd>Esc</kbd>）で元に戻る。2D でも 2.5D でも効く。'
      + '<h4>公開範囲（錠 / 地球）</h4>'
      + '箱の右下の印が<b>その実体が世界から読めるか</b>。<b>地球＝公開</b>（濃い＝少数なので浮く）、'
      + '<b>錠＝非公開</b>（淡い＝地の模様）。右ペインにも「公開範囲」の行が出る。<br>'
      + '判定は <code>props.visibility</code> → <code>props.href</code> の行き先が '
      + '<code>project.publicOrigins</code> にあるか → <code>project.visibility</code> の継承、の順。<br>'
      + '<b>private のプロジェクトを、そのプロジェクト自身が公開と宣言したオリジンから開くと'
      + '赤帯で警告する</b>。「非公開のはずの構造図が公開ホストに載っている」ことに気づくための線。'
      + '<h4>構成を読み解く手順</h4>'
      + 'リポジトリを抽出した図では、次の 3 つを行き来すると速い:<br>'
      + '<b>① 掘る＝構造</b> … <b>Nested (drill-down)</b> で箱をクリック。'
      + '<b>どのビューでも、子を持つ箱には ↗ が出る</b>ので、要約図からそのまま降りてもよい'
      + '（右ペインの「中を見る（n）」も同じ場所へ行く）。'
      + '箱がフォルダ/ファイル、矢印が依存。孫以下の依存は 1 本に集約されるので、'
      + '<b>矢印が集中している箱がその階層の中心</b>だと分かる。<br>'
      + '<b>② 右ペイン＝役割</b> … 箱を選ぶと説明が出る（抽出器がファイル冒頭のコメントから採るので実装と一致する）。<br>'
      + '<b>③ 開く＝実装</b> … <kbd>O</kbd> で全文。ここまで来て初めて「何をしているか」が確かめられる。'
      + 'フォルダには出ない（そこは ① で掘る）。<br>'
      + '<b>要約図（System Overview 等）は全体の地図</b>であって掘るための図ではない。'
      + '地図 → ↗ で実データへ → 役割 → 全文、の順に往復するのが最短。<br>'
      + '<b>Imports</b> ビューはリポジトリ全体なので広すぎることが多い。'
      + '特定フォルダの内部依存は ① のドリルダウンがその役割を果たす。<br>'
      + 'ある階層でエッジが 0 本なのは異常ではない（互いに依存していないだけ）。'
      + '<h4>AI と往復する</h4>'
      + 'AI はツールの外にいる。会話は<b>ファイルで往復</b>する:<br>'
      + '<code>proposals.json</code> → File ▸ Open proposals… → 左の <b>PROPOSALS</b> タブで <b>op 単位に ✓ / ✗</b>'
      + '（キャンバスに影響範囲がプレビューされる）→ <code>判定を送る</code> →'
      + ' <code>node bin/apply.mjs &lt;decisions&gt; --overlay overlay.json</code> → 再抽出。<br>'
      + '<b>却下の理由がそのまま AI への返事</b>になる。ブラウザは overlay を書かない（書くのは apply.mjs だけ）。'
      + '<h4>操作の早見表</h4>'
      + '<b>▸N</b>（ノードの端）: 子を 1 段だけ展開／<b>▾N</b> で折りたたみ ／ <b>↗</b>: そのノードの中へドリルダウン（← で戻る）<br>'
      + '<b>View ▸ Layout</b>: tree / layered / force / grid / radial ＋ TB・LR ／ <b>Re-layout</b>: 全ノード再配置 ／ <b>Freeze</b>: 座標を保存へ焼く<br>'
      + '<b>View ▸ 文字サイズ</b>: 小 / 標準 / 大 / 特大（箱の幅も一緒に追従する）<br>'
      + '<b>View ▸ ペイン</b>（またはペイン内側の <b>‹ ›</b>）: 左右ペインの開閉。境目のドラッグで幅、ダブルクリックで開閉<br>'
      + '<b>Fit</b>: 全体表示 ／ ホイール・ピンチ: ズーム ／ 空白ドラッグ: パン<br>'
      + '<b>ⓘ</b>（図の下）: <b>その図の説明</b>を開く（既定は畳んである。本文の本籍は右ペインの「説明」）'
      + '<h4>キャンバス</h4>ドラッグ: 移動 ／ ポート→ポート: 結線 ／ ダブルクリック: ラベル編集<br>'
      + '<kbd>Del</kbd> 削除 ／ <kbd>Esc</kbd> 解除（モーダルを閉じる）／ <kbd>O</kbd> 実体を開く ／ <kbd>Ctrl+Z</kbd> 戻す ／ <kbd>Ctrl+Shift+Z</kbd> やり直す<br>'
      + '<kbd>Alt</kbd>+クリック: リンク先の図へ ／ 3D: 1本指=回転 ／ 2本指=ズーム&amp;パン ／ （PC: <kbd>Shift</kbd>+ドラッグ=パン）'
      + '<h4>メニューバー</h4>'
      + '<b>File</b>: Project 保存 ／ Import 読込 ／ Open proposals… ／ Send decisions ／ Export（Release / 図 JSON・SVG・HTML）<br>'
      + '<b>Edit</b>: Undo ／ Redo ／ Add Node（パレット）／ 図を追加 ／ entry 設定<br>'
      + '<b>View</b>: 2D ／ 2.5D iso ／ 3D ／ Fit ／ Theme ／ 文字サイズ ／ ペイン ／ Layout<br>'
      + '<b>Help</b>: この使い方'
      + '<h4>説明を読む（まずはホバー）</h4>'
      + '箱に<b>ポインタを置くだけ</b>で、その要素の<b>説明</b>（と、ファイル／フォルダなら<b>パス</b>）が'
      + '吹き出しで出る。<b>クリックは要らず、右ペインも開かない</b>——図を順に見ていくときに'
      + '「クリック → 画面が狭くなる → 読む → 閉じる」を毎回繰り返さずに済む。<br>'
      + '出るのは<b>説明かパスがあるときだけ</b>（名前しか無い箱では出ない＝箱に書いてあることの重複を出さない）。'
      + '編集したいときは従来どおり<b>クリックして右ペイン</b>。<br>'
      + '<b>2D / 2.5D で有効</b>（3D は当たり判定を持たないので出ない）。<br>'
      + '<b>スマホ（ホバーの無い端末）では、箱をタップすると同じ内容が<b>画面下部の帯</b>に出る。</b>'
      + '触った点に出すと<b>指で隠れる</b>ので、出し先を変えてある——帯は常に同じ場所なので、'
      + '箱を順にタップして見ていくときに読む位置が飛ばない。<b>×</b> で選択ごと外れる。'
      + '<h4>自動生成の図を手で直す（手直し）</h4>'
      + '要約図など<b>自動生成の図</b>は既定でロックされている。錠を外すと<b>手直しモード</b>に入り、'
      + '箱の位置や線の経由点を動かせる（2D のみ）。<br>'
      + '⚠ <b>動かしただけでは次の再抽出で消える。</b> 直したら <b>File ▸ Export: 手直し（overlay 断片）</b> で'
      + '書き出し、<code>node bin/apply.mjs --overlay &lt;overlay.json&gt; --tweaks &lt;書き出したファイル&gt;</code> を'
      + '流してから再抽出する。これで<b>箱が増えても層が変わっても、人が直した位置だけが残る</b>。<br>'
      + '記録されるのは<b>生成値との差だけ</b>。図全体を焼き込む「複製して手描きにする」とは違い、'
      + '<b>自動更新に追随したまま</b>人の意図を重ねられる。'
      + '<br><b>AI に相談する:</b> <b>File ▸ Copy: 手直しを AI に相談</b> で、各手直しを'
      + '「rules（分け方が違う）／overlay（位置だけ残す）／drop（捨てる）」に振り分けさせる依頼文がコピーされる。'
      + 'AI が overlay と判定した分だけの JSON は、そのまま apply.mjs --tweaks に渡せる。'
      + '<h4>箱と線を描く（Palette）</h4>'
      + '<b>ノード（箱）</b>: キャンバスへ<b>ドラッグ＆ドロップ</b>、または種類を押してからキャンバスをクリック。'
      + '置いた箱は<b>ドラッグで移動</b>。<br>'
      + '<b>線</b>: 箱を <b>Shift＋ドラッグ</b>してつなぐ先の箱で離す（種類はコネクタで選んでいるもの、無ければ「流れ」）。'
      + 'または <b>コネクタ（線）</b>の種類を押し、<b>つなぐ元の箱 → つなぐ先の箱</b>の順にクリック'
      + '（1 本引くと選択は外れる。続けて引くなら Shift＋ドラッグ）。箱のふちの ○ からドラッグしても引ける。<br>'
      + '線の<b>経路</b>（カギ線・直線・曲線）はコネクタの先頭のアイコンで選ぶ。どの引き方にも効く。<br>'
      + '<b>スマホ</b>: 箱を置くと左ペインが閉じる。1 本指で箱をドラッグ＝移動、空白をドラッグ＝画面移動、2 本指＝拡大縮小。<br>'
      + '新しく作った図（＋）は<b>ロックを外した状態</b>で始まる。<br>'
      + '<b>大きさ</b>: 選んだ箱の周りの ■ をドラッグ（円は真円のまま）。'
      + '<b>複数選択</b>: Ctrl（Mac は ⌘）＋クリック、または Shift＋クリックで足す・外す。Shift＋空白ドラッグで囲んで選ぶ。'
      + '選んだものはまとめて動かせ、Delete でまとめて消え、右の書式もまとめて効く。<br>'
      + '<b>コピー＆貼り付け</b>: Ctrl+C / Ctrl+V（貼るたびに少しずらす）、Ctrl+D で複製。'
      + '<b>整列・等間隔・重なり順</b>: 右の「配置」か Edit メニュー。前面へ Ctrl+]（最前面は Ctrl+Shift+]）、背面へ Ctrl+[。<br>'
      + '<b>文字やプロパティを変える</b>: 箱をダブルクリックでその場で書き換え、または選んで右の <b>Inspector</b>'
      + '（label・アイコン・線の preset など）。どちらもロックを外しているときだけ。'
      + '<h4>新しい図を描いて AI に渡す</h4>'
      + 'Diagram タブの <b>＋</b> で白紙の図を作り、<b>Palette</b> から箱を置いて線でつなぐ。'
      + '描けたら <b>🤖（ロックの右隣）</b>を押し、名前と保存先（<b>この構造図に追加</b>／<b>独立した図</b>）を選ぶと'
      + '取り込み依頼文がコピーされる。Claude Code に貼れば、保存 → 再抽出 → PR まで進む（マージは人が決める）。'
      + '<h4>線を動かす</h4>'
      + '線を選ぶと区間ごとに <b>○</b> が出る。<b>水平・垂直の区間の ○ を掴むと、その区間ごと平行移動</b>する'
      + '（箱につながる端は短い足が出て、線は箱から離れない）。'
      + '<b>Shift＋ドラッグ</b>（と斜めの区間）は折れ点を足す。■ は経由点で、ダブルクリックで消える。'
      + '<h4>今どこにいるか</h4>'
      + '<b>①</b> 左 <b>DIAGRAMS</b> ツリーが今開いている図を強調する ／ '
      + '<b>②</b> 掘った先では<b>キャンバスに、掘ったものの名前を付けた枠</b>が出る ／ '
      + '<b>③</b> 戻るのは <b>←</b>。<br>'
      + 'ヘッダ右上の文字は<b>プロジェクトの名前だけ</b>（ホバーで副題まで読める）。'
      + 'かつてここに「プロジェクト › 図 › 図…」と開いた履歴を出していたが、'
      + '<b>①〜③ と重複していて読む理由が無い</b>ので名前だけに削った。<br>'
      + 'この図が機械の抽出と人の解釈のどちらでできているかは、<b>線の太さ</b>で読む'
      + '（<b>細線＝自動</b>／<b>太線＝手描き</b>）。要素ごとの来歴は右ペインにも出る。'
      + '<h4>左パネル</h4><b>FILES / ITEMS</b>（graph 全アイテムの木・上下比率はスプリッタでリサイズ）／ 下部タブ <b>DIAGRAMS</b>・Palette（PROPOSALS は提案を読んだときだけ出る）'
      + '<h4>VIEWS の出どころ（3種類）</h4>'
      + 'VIEWS に並ぶ図は出どころが違う3種類が混ざる。**図を開くとキャプションに必ずどれかが書いてある**ので、'
      + '並び順やアイコンではなくキャプションで見分ける:<br>'
      + '<b>① 既定ビュー</b> … Directory / Dependencies (imports) / Nested (drill-down) と、'
      + '<code>rules.relations</code> が宣言した関係ごとに1枚（例: Publish flow (publishes)）。'
      + '<code>graph.edges</code> から抽出器が必ず作る。手描きではなく、再抽出のたびに作り直される。<br>'
      + '<b>② 自動生成</b> … <code>rules.summaries[]</code>の宣言（『どこから・何件・何を隠すか』）から抽出器が作る要約図。'
      + 'ファイルが増減しても再抽出のたびに追随する。<br>'
      + '<b>③ 手描き</b> … <code>overlay</code>（例: <code>overlay.json</code>）に人が置いた図。'
      + 'グラフからは作れない**規則**（例: CI の配信ルール）を描くときに使う。再抽出では消えず、'
      + '**自動更新もされない**ので、実態とずれたら手で直す。<br>'
      + 'どれも他プロジェクトへ持って行ける一般則で、図名を特定リポジトリ固有に決め打ちしていない。'
      + '<h4>右パネル</h4>プロパティ（要約は常時表示・詳細はサブタイトルのクリックで折りたたみ）／ JSON（現在の図・編集すると即反映）'
      // §40.7 「いま見ているのは新しい版か」を端末側で確かめるための指紋。ヘッダには出さない
      // （常時表示する理由が無い＝§39.5）。中身から決まる値なので、同じソースなら毎回同じ。
      + `<h4>この版</h4>ビルド <code data-role="build-id">${String(globalThis.__DE_BUILD__ || 'dev').replace(/[^0-9a-z]/gi, '') || 'dev'}</code><br>`
      + '<b>新しくしたはずの機能が出ないとき</b>はここを見る。値が変わっていなければ、'
      + '端末が前の版を掴んでいる（再読み込みで取り直す）。値が同じなのに動きが違うなら、'
      + 'それは端末差なので直す対象。'
      + '</div>';
    const foot = document.createElement('div'); foot.className = 'de-modal-foot';
    const close = this.btn('閉じる', () => overlay.remove()); close.className = 'de-btn accent';
    foot.appendChild(close);
    box.appendChild(foot);
    overlay.appendChild(box);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    this.root.appendChild(overlay);
  }

  // ─── §12 ノードの実体を開く ───
  // ?root= の上書き（起動スクリプトから呼ばれる）。project.sourceRoot は書き換えない
  // ＝ URL パラメータが保存 JSON に混ざらない（§12.4「開く操作はプロジェクトを変更しない」）。
  setSourceRoot(root) {
    setSourceRootOverride(root);
    if (this.project) this.renderInspector();
    return getSourceRootOverride();
  }

  // 現在のプロジェクトの保存 JSON（テストとハードゲートの基準。保存ボタンと同じ出力）
  projectJSON() { return this.project ? projectToJSON(this.project) : ''; }

  // ─── §78 STL を中央に 3D 表示する ───
  // 図（viewport）は隠すだけで壊さない。「← 図へ」で同じ図・同じ選択に戻る。STL は graph に入れない（JSON は変わらない）。
  async openStl({ id, name, url }, { add = false } = {}) {
    // §78.3 足す: いま出ている場へ部品を加える（読み込み中・失敗中なら普通に開き直す）
    if (add && this.stlOpen?.scene) return this.addStlPart({ id, name, url });
    this.closeStl({ render: false });
    stlInjectCss();
    // 中央はキャンバスだけ（上の帯は置かない。名前・形式は右ペイン、← と Fit は上のメニュー）
    const host = document.createElement('div');
    host.className = 'de-stl-host'; host.dataset.role = 'stl-host';
    const stage = document.createElement('div'); stage.className = 'stl-stage';
    host.appendChild(stage);
    this.viewport.hidden = true;
    this.main.insertBefore(host, this.infoBar);
    const open = this.stlOpen = { id, name, url, host, stage, scene: null, failed: false };
    this.body?.classList.add('de-stl-on');   // §99 3D は暗い舞台（左の字も明るく）
    if (this.paneLayout?.rails?.right) this.applyPaneLayout({ ...this.paneLayout, rails: { ...this.paneLayout.rails, right: false } });
    this.setRightTab?.('props');
    this.renderInspector();
    this.updateStlChrome();
    this.renderEntityTree();
    const part = await loadStlPart(stage, url, { name, hint: STL_HINT });
    if (this.stlOpen !== open) return null;   // 読み込み中に閉じた・別のものを開いた
    if (!part) { open.failed = true; this.renderInspector(); return null; }
    const scene = new StlScene(stage);
    // §91 浮かぶパネルが重なる分だけ、名前ラベルの列を内側へ寄せる
    scene.labelInsets = () => this.floatInsets(stage);
    await scene.init();
    if (this.stlOpen !== open) { scene.dispose(); return null; }
    open.scene = scene;
    scene.onChange = () => this.onStlChange(open);
    scene.addPart({ ...part, id });
    this.renderEntityTree();
    return scene;
  }

  // §78.7 ?src=*.stl / ?pose= を図ツールの画面（メニュー・左ペイン）の中で開く。
  // graphUrl（&graph=）があればその構造図を読み、図の中の同じ STL として開く（同じフォルダの他の STL も木から足せる）。
  // 無ければ URL の STL から一時プロジェクトを作る（保存しない）。全部品を 3D に並べ、pose があれば同じ配置にする。
  // poseUrl が読めなければ例外 → 呼び出し側が単独画面の説明へ回す
  async openStlLinks(srcs, { poseUrl = null, graphUrl = null } = {}) {
    let entries;
    if (poseUrl) {
      const base = new URL(poseUrl, location.href).href;
      const res = await fetch(base, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      entries = partsFromPose(await res.json(), base);
      if (!entries.length) throw new Error('部品が 1 つもありません');
    } else {
      entries = srcs.map(s => ({ url: new URL(s, location.href).href }));
    }
    const specs = graphUrl ? await this.stlSpecsFromGraph(graphUrl, entries) : null;
    let files;
    if (specs) files = specs;
    else {
      const t = stlLinkProject(entries.map(e => e.url));
      if (!this.loadProject(t.project, { autosave: false })) return null;
      this.entCollapsed?.delete('stl'); this.renderEntityTree();   // 部品の名前がすぐ見えるよう STL の段は開いておく
      files = t.files.map(f => ({ ...f, name: f.id }));
    }
    // 幅のある画面では左ペイン（部品の木）を開いて見せる。手で畳んだ設定は保存側を書き換えない
    if (innerWidth >= 900 && this.paneLayout?.rails?.left) this.applyPaneLayout({ ...this.paneLayout, rails: { ...this.paneLayout.rails, left: false } }, { persist: false });
    for (const [i, e] of entries.entries()) {
      const before = this.stlOpen?.scene?.parts.length || 0;
      await this.openStl({ id: files[i].id, name: files[i].name, url: e.url }, { add: i > 0 });
      const parts = this.stlOpen?.scene?.parts || [];
      if (poseUrl && parts.length > before) {   // 読めた部品だけ配置を当てる（読めない部品は理由が中央に残る）
        const part = parts[parts.length - 1];
        this.stlOpen.scene.setPlacement(part.id, placementFromPose(part.m, e));
      }
    }
    const scene = this.stlOpen?.scene || null;
    if (scene) {
      // §93 &look=show|measure（光）・&explode=0..1（分解）で、その見た目のまま開く
      const q = new URLSearchParams(location.search);
      if (q.get('look')) scene.setLook(q.get('look'));
      const exq = Number(q.get('explode'));
      if (exq > 0 && scene.parts.length > 1) { scene.setExplode(exq); scene.onChange?.(); }
      scene.fit(); window.stlViewer = scene;
      const lost = specs ? specs.filter(f => !f.found).length : 0;
      this.setStatus(lost ? `${lost} 件の STL は構造図の中に見つからないため、木には出ていません` : `${scene.parts.length} 部品を開きました（← で図へ）`, !!lost);
    }
    return scene;
  }

  // &graph= の構造図を読み、各 STL の URL と同じ開き先を持つエンティティを探す（見つかった祖先の段は開く）。
  // 構造図が読めなければ null（一時プロジェクトで開く）。見つからない STL は名前だけの部品として出す
  async stlSpecsFromGraph(graphUrl, entries) {
    try {
      const res = await fetch(graphUrl, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (!this.loadProject(await res.text(), { source: graphUrl })) throw new Error('構造図として読めません');
    } catch (e) {
      console.warn('&graph= の読み込みに失敗: ' + (e?.message || e));
      return null;
    }
    const key = u => { try { const x = new URL(u, location.href); return x.origin + x.pathname; } catch { return u; } };
    const byUrl = new Map();
    for (const ent of this.project.entities || []) {
      if (openKindOfPath(ent.props?.path || '') !== 'stl') continue;
      const t = openTargetOf(this.project, { entityId: ent.id });
      if (t?.kind === 'stl' && t.url && !byUrl.has(key(t.url))) byUrl.set(key(t.url), ent);
    }
    const specs = entries.map(e => {
      const ent = byUrl.get(key(e.url));
      if (!ent) { const name = decodeURIComponent(key(e.url).split('/').pop()); return { id: name, name, found: false }; }
      for (let cur = ent.parent, g = 0; cur && g < 1000; g++) { this.entCollapsed?.delete(cur); cur = entityById(this.project, cur)?.parent; }
      return { id: ent.id, name: ent.name || ent.id, found: true };
    });
    this.renderEntityTree();
    return specs;
  }

  async addStlPart({ id, name, url }) {
    const open = this.stlOpen;
    if (open.scene.parts.some(p => p.id === id)) {   // §78.4 表示中の部品なら複製を横に置く（読み直さない）
      const dup = open.scene.duplicatePart(id);
      this.setStatus(`${dup.name} を置きました（${open.scene.parts.length} 部品）`);
      return open.scene;
    }
    const part = await loadStlPart(open.stage, url, { name, hint: STL_HINT });
    if (this.stlOpen !== open || !part) return null;   // 読めなければ理由が中央に残る（ほかの部品はそのまま）
    open.scene.addPart({ ...part, id });
    open.stage.querySelector('[data-role="stl-error"]')?.remove();
    this.renderEntityTree();
    this.setStatus(`${name} を足しました（${open.scene.parts.length} 部品）`);
    return open.scene;
  }

  onStlChange(open) {
    if (this.stlOpen !== open) return;
    if (!open.scene.parts.length) { this.closeStl(); return; }   // 部品を全部外したら図へ戻る
    this.syncStlAddButtons();
    this.renderInspector();
  }

  // ツリーの「＋」の説明を今の部品に合わせる（表示中の部品なら「複製を置く」。§78.4 ＋は常に押せる）
  syncStlAddButtons(only) {
    const parts = this.stlOpen?.scene?.parts || [];
    for (const b of only ? [only] : document.querySelectorAll('[data-act="stl-add"]')) {
      const has = parts.some(p => p.id === b.closest('.de-entrow')?.dataset.entity);
      b.dataset.shown = has ? '1' : '';
      b.title = has ? '表示中。押すと同じ部品をもう 1 つ横に置く' : 'いまの 3D 表示に足す（Ctrl/⌘＋ダブルクリックでも足せる）';
    }
  }


  closeStl({ render = true } = {}) {
    const open = this.stlOpen;
    if (!open) return;
    this.stlOpen = null;
    this.body?.classList.remove('de-stl-on');
    open.scene?.dispose();
    open.host.remove();
    this.viewport.hidden = false;
    this.updateStlChrome();
    this.renderEntityTree();
    if (render) this.renderInspector();
  }

  // 右ペインの STL 欄。中身は stl_view.js の renderStlPane（単独画面と同じ部品）
  renderStlInspector(box, focusKey = null) {
    const open = this.stlOpen;
    box.dataset.stl = '1';
    box.innerHTML = '';
    if (!open.scene) {
      const h = document.createElement('h3'); h.textContent = 'STL';
      const name = document.createElement('div'); name.className = 'de-stl-name de-selectable'; name.textContent = open.name;
      const n = document.createElement('div'); n.className = 'de-help';
      n.textContent = open.failed ? '読めませんでした。理由は中央に出ています。' : '読み込み中…';
      box.append(h, name, n);
      return;
    }
    const pane = document.createElement('div'); pane.className = 'de-selectable';
    box.appendChild(pane);
    renderStlPane(pane, open.scene);
    if (focusKey) pane.querySelector(`[data-focus-key="${focusKey}"]`)?.focus();   // 配置の数値を矢印キーで続けて動かせるように
  }

  openSelectedNode() {
    if (!this.selection || this.selection.kind !== 'node') return false;
    const obj = nodeById(this.model, this.selection.id);
    if (!obj) return false;
    const target = openTargetOf(this.project, obj);
    if (!target) {
      // フォルダは「開けない」のではなく「掘るもの」。原因を配信のせいにしない（§12.1）。
      const gid = obj.entityId || obj.id;
      if (isFolderNode(this.project, obj)) {
        const kids = childCountOf(this.project, gid);
        this.setStatus(kids
          ? `${gid} はフォルダです。↗ バッジか右ペインの「中を見る（${kids}）」で階層を掘ってください`
          : `${gid} はフォルダで、この下には何もありません`, true);
        return false;
      }
      this.setStatus('このノードには開ける実体がありません（href / sourceRoot＋path / preview のいずれも無し）', true);
      return false;
    }
    // §81 開き先が図ツール自身の ?src=<json> なら、その図を今の画面で読み込む（保存しない・← で戻る）
    if (target.kind === 'diagram' && target.diagram) { this.openDiagramLink(target.diagram); return true; }
    // §78 STL は中央を 3D 表示に切り替え、寸法と操作を右ペインに出す（同一オリジンだけ取りに行く）
    if (target.kind === 'stl' && target.sameOrigin) {
      this.openStl({ id: obj.entityId || obj.id, name: obj.label || obj.entityId || obj.id, url: target.url });
      return true;
    }
    // §68 コード（テキスト・抜粋）は右ペインに出す。図は左に残し、別の箱を選べば右もその箱のコードになる。
    // HTML・画像・Markdown・バイナリは広さが要るので従来どおりモーダル
    if (isCodeTarget(target)) {
      this.codeView = true;
      if (this.paneLayout?.rails?.right) this.applyPaneLayout({ ...this.paneLayout, rails: { ...this.paneLayout.rails, right: false } });
      this.setRightTab?.('props');
      this.renderInspector();
      return true;
    }
    this.showOpenModal(obj, target);
    return true;
  }

  // §68 右ペインのコード表示。中身は「開く」モーダルと同じ fillOpenBody（§12.4 の不変条件もそのまま）
  renderCodeView(box, node, target) {
    const before = this.projectJSON();
    box.innerHTML = '';
    box.dataset.codeView = '1';
    const head = document.createElement('div'); head.className = 'de-code-head';
    const name = document.createElement('b'); name.textContent = node.label || node.entityId || node.id;
    const close = this.btn('✕', () => { this.codeView = false; this.renderInspector(); });
    close.dataset.role = 'code-close'; close.title = '説明に戻る';
    // §124 📌 ほかの窓の選択に追従しない
    const pin = this.btn('📌', () => { this.focusPinned = !this.focusPinned; pin.classList.toggle('on', this.focusPinned); pin.setAttribute('aria-pressed', String(this.focusPinned)); });
    pin.dataset.role = 'focus-pin'; pin.title = 'ほかの窓の選択に追従しない（固定）';
    pin.classList.toggle('on', this.focusPinned); pin.setAttribute('aria-pressed', String(this.focusPinned));
    // §125 ⧉ コードを別の窓へ出す（選択は窓をまたいで連動する）。コードだけの枠では出さない（枠の見出しに ⧉ がある）
    const pop = this.btn('⧉', () => { if (this.popOutPane('code')) { this.codeView = false; this.renderInspector(); } });
    pop.dataset.role = 'code-popout'; pop.title = 'コードを別の窓に出す';
    if (this.solo) head.append(name, close); else head.append(name, pin, pop, close);
    const sub = document.createElement('div'); sub.className = 'de-open-head-path de-selectable';
    sub.textContent = (target.path || target.url || '(抜粋)') + (target.line ? ` : ${target.line}` : '');
    const links = document.createElement('div'); links.className = 'de-code-links';
    const link = (text, href, cls) => {
      const a = document.createElement('a'); a.className = 'de-btn ' + cls; a.textContent = text;
      a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; links.appendChild(a);
    };
    if (target.lineUrl) link(target.line ? `ソースの ${target.line} 行目 ↗` : 'ソースを開く ↗', target.lineUrl, 'de-open-lineurl');
    if (target.url) link('新しいタブで開く', target.url, 'de-code-taburl');
    const body = document.createElement('div'); body.className = 'de-open-body de-code-body de-selectable';
    body.dataset.kind = target.kind;
    body.dataset.origin = target.sameOrigin ? 'same' : 'cross';
    box.append(head, sub);
    if (links.childNodes.length) box.append(links);
    box.append(body);
    this.fillOpenBody(body, target);
    // §124 行を押すと、その行を含む箱が図で光る（文字を選んでいる最中は無視）
    if (target.path) body.addEventListener('click', e => {
      const row = e.target.closest?.('.de-open-line');
      const no = Number(row?.querySelector('.de-code-ln')?.textContent);
      if (!row || !no || String(window.getSelection?.() || '')) return;
      for (const r of body.querySelectorAll('.de-focus-line')) r.classList.remove('de-focus-line');
      row.classList.add('de-focus-line');
      this.focusCodeLine(target.path, no);
    });
    this.lastOpenGuard = { ok: before === this.projectJSON(), bytes: before.length };
  }

  // 実体ビューア。§12.4 の不変条件を**この 1 メソッドで守り切る**:
  //  - fetch は同一オリジンのみ（別オリジンは取得も iframe もせずリンクだけ）
  //  - iframe は sandbox="allow-scripts" のみ（allow-same-origin を併記しない＝不透明オリジン）
  //  - 取得内容は textContent にしか入れない（innerHTML 禁止）——ただし §35 で唯一の例外を設けた:
  //    .md は renderMarkdown()（src/markdown.js）が「認識した記法だけを自前で組み立てて返した」
  //    文字列に限り innerHTML へ渡してよい。取得した生テキストそのものを innerHTML に渡すことは無い
  //    （GRAPH_CONTRACT §12.4/§35.4）。
  //  - プロジェクトを変更しない（projectToJSON がバイト同一であることを開く前後で自己検査する）
  showOpenModal(node, target) {
    const before = this.projectJSON();
    this.closeMenus();
    document.querySelector('.de-modal-overlay')?.remove();
    const overlay = document.createElement('div'); overlay.className = 'de-modal-overlay'; overlay.dataset.role = 'open';
    const box = document.createElement('div'); box.className = 'de-modal de-modal-wide';

    const head = document.createElement('div'); head.className = 'de-modal-head';
    const name = document.createElement('b'); name.textContent = node.label || node.entityId || node.id;
    const sub = document.createElement('span'); sub.className = 'de-open-head-path de-selectable';
    sub.textContent = (target.path || target.url || '(抜粋)') + (target.line ? ` : ${target.line}` : '');
    head.append(name, sub);

    const body = document.createElement('div'); body.className = 'de-modal-body de-open-body de-selectable';
    body.dataset.kind = target.kind;
    body.dataset.origin = target.sameOrigin ? 'same' : 'cross';

    const foot = document.createElement('div'); foot.className = 'de-modal-foot';
    // §66 ソースの行を元の場所（GitHub など）で開く。別のタブへのリンクだけ（取得しない）
    if (target.lineUrl) {
      const a = document.createElement('a');
      a.className = 'de-btn de-open-lineurl';
      a.textContent = target.line ? `ソースの ${target.line} 行目 ↗` : 'ソースを開く ↗';
      a.href = target.lineUrl; a.target = '_blank'; a.rel = 'noopener noreferrer';
      foot.appendChild(a);
    }
    if (target.url) {
      const a = document.createElement('a');
      a.className = 'de-btn'; a.textContent = '新しいタブで開く';
      a.href = target.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      foot.appendChild(a);
    }
    const copy = this.btn('パスをコピー', async () => {
      const text = target.url || target.path || '';
      try { await navigator.clipboard.writeText(text); this.setStatus(`コピーしました: ${text}`); }
      catch { this.setStatus(`コピーできませんでした（手動で選択してください）: ${text}`, true); }
    });
    const close = this.btn('閉じる', () => overlay.remove()); close.className = 'de-btn accent';
    foot.append(copy, close);

    box.append(head, body, foot);
    overlay.appendChild(box);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    this.root.appendChild(overlay);

    this.fillOpenBody(body, target);

    // ハードゲート（§12.4）: 開く操作でプロジェクトが 1 バイトも変わっていないこと
    const after = this.projectJSON();
    this.lastOpenGuard = { ok: before === after, bytes: before.length };
    if (!this.lastOpenGuard.ok) {
      console.warn('open: プロジェクトが変化しました（§12.4 違反）');
      this.setStatus('内部エラー: 開く操作でプロジェクトが変化しました（§12.4）', true);
    }
    return overlay;
  }

  openNote(text) {
    const p = document.createElement('p'); p.className = 'de-open-note'; p.textContent = text;
    return p;
  }
  openPre(text, cls = '') {
    const pre = document.createElement('pre'); pre.className = 'de-open-pre ' + cls;
    pre.textContent = text;        // §12.4: 取得した内容は必ず textContent（innerHTML 禁止）
    return pre;
  }
  // .md を開くときだけ「プレビュー / ソース」を切り替えて表示する（§35・要件6）。既定はプレビュー。
  // truncated: §12.5 の OPEN_TEXT_MAX でバイト単位に切れているか（true のときだけ markdown.js に
  // truncated を渡す——props.preview 由来の text はここでは常に false。GRAPH_CONTRACT §35.6 参照）。
  renderMarkdownPreview(body, rawText, target, truncated) {
    const wrap = document.createElement('div'); wrap.className = 'de-md-wrap';
    const toggle = document.createElement('div'); toggle.className = 'de-btngroup de-md-toggle';
    const bPrev = this.btn('プレビュー', () => setView('preview'));
    const bSrc = this.btn('ソース', () => setView('source'));
    toggle.append(bPrev, bSrc);

    const previewPane = document.createElement('div'); previewPane.className = 'de-md de-md-pane de-md-preview';
    // ↑ renderMarkdown は「認識した記法だけを組み立てた」HTML 文字列を返す純粋関数（src/markdown.js）。
    //   取得した生テキストそのものをここへ渡すのではなく、この変換を経た文字列だけを innerHTML に渡す
    //   （§12.4 は「取得内容をそのまま innerHTML に入れない」の意——GRAPH_CONTRACT §35.4 参照）。
    previewPane.innerHTML = renderMarkdown(rawText, { baseUrl: target.url || null, truncated });

    const sourcePane = this.openPre(truncated ? rawText + '\n…(以下略)' : rawText);
    sourcePane.classList.add('de-md-pane', 'de-md-source');
    sourcePane.style.display = 'none';

    const setView = (which) => {
      previewPane.style.display = which === 'preview' ? '' : 'none';
      sourcePane.style.display = which === 'source' ? '' : 'none';
      bPrev.classList.toggle('active', which === 'preview');
      bSrc.classList.toggle('active', which === 'source');
      body.dataset.mdView = which;
    };
    bPrev.classList.add('active');
    wrap.append(toggle, previewPane, sourcePane);
    body.append(wrap);
    body.dataset.mdView = 'preview';
  }
  // .md なら GitHub 風プレビュー（既定）+ ソース切替、それ以外は従来どおり <pre>。
  // numbered: text が抽出時の抜粋（各行の頭に行番号）か。§66 target.line があればその行に印を付けて寄せる
  appendTextOrMarkdown(body, text, target, truncated = false, { numbered = false } = {}) {
    if (isMarkdownTarget(target)) { this.renderMarkdownPreview(body, text, target, truncated); return; }
    const shown = truncated ? text + '\n…(以下略)' : text;
    body.append(renderCode(shown, { line: target.line || null, numbered, path: target.path || target.url || '' }));
  }
  // §66・§71 コードは renderCode（src/code_view.js）: 行番号の列・色分け・該当行の帯（.de-open-hl）。中身は textContent だけ（§12.4）
  // preview への退避（取得失敗・未公開）。preview すら無ければ「どうすれば見られるか」を書く。
  openFallback(body, target, reason) {
    body.dataset.state = target.preview ? 'preview-fallback' : 'unavailable';
    if (target.preview) {
      body.append(this.openNote(`${reason} 以下は抽出時に埋め込まれた抜粋（props.preview）です。`));
      this.appendTextOrMarkdown(body, target.preview, target, false, { numbered: true });
      if (target.previewTruncated) body.append(this.openNote(`(先頭 ${target.preview.length} バイトの抜粋)`));
      return;
    }
    body.append(this.openNote(`${reason} このファイルはこの場所では配信されていません（抜粋 props.preview もありません）。`));
    if (target.lineUrl) body.append(this.openNote('下の「ソースの行」で元の場所（' + new URL(target.lineUrl).host + '）の該当行を開けます。'));
    body.append(this.openNote('見る方法: ① ローカルでリポジトリ直下に http サーバを立て、BOOTSTRAP.md の手順で '
      + '?src=…&root=../ を付けて開く（sourceRoot 経由で全ファイルが開けます）／'
      + '② node bin/extract.mjs <repo> … --preview で抜粋を埋めて再抽出する。'));
    if (target.url) body.append(this.openPre(target.url));
  }

  async fillOpenBody(body, target) {
    // ③ preview のみ（開き先の URL が無い）
    if (target.kind === 'preview') {
      body.dataset.state = 'preview';
      if (!target.preview && target.lineUrl) {   // §66 抜粋は無いが、元の場所の行は開ける
        body.append(this.openNote('この場所にはソースの本文がありません。下の「ソースの行」で元の場所を開いてください。'));
        return;
      }
      this.appendTextOrMarkdown(body, target.preview || '', target, false, { numbered: true });
      if (target.previewTruncated) body.append(this.openNote(`(先頭 ${(target.preview || '').length} バイトの抜粋)`));
      return;
    }
    // 別オリジン: §12.4 取得も iframe もしない。リンクだけ出す
    if (!target.sameOrigin) {
      body.dataset.state = 'cross-origin';
      body.append(this.openNote('別オリジンのため、このページでは内容を取得も埋め込みもしません（外部通信ゼロの不変条件・§12.4）。'
        + '新しいタブで開いてください。'));
      body.append(this.openPre(target.url));
      const a = document.createElement('a');
      a.className = 'de-btn de-open-extlink'; a.textContent = '新しいタブで開く';
      a.href = target.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      body.append(a);
      if (target.preview) {
        body.append(this.openNote('抽出時の抜粋:'));
        body.append(renderCode(target.preview, { line: target.line || null, numbered: true, path: target.path || target.url || '' }));
      }
      return;
    }
    // §12.5 バイナリ: **取りに行かない**。テキストとして出しても文字化けにしかならない。
    if (target.kind === 'binary') {
      body.dataset.state = 'binary';
      body.append(this.openNote(`これはバイナリファイルです（${target.path || target.url}${fmtBytes(target.size)}）。`
        + 'テキストとして開いても意味のある中身にならないので、取得しません。'));
      body.append(this.openPre(target.url));
      if (target.sameOrigin) {
        const a = document.createElement('a');
        a.className = 'de-btn de-open-extlink'; a.textContent = 'ダウンロード';
        a.href = target.url; a.download = (target.path || '').split('/').pop() || '';
        body.append(a);
      }
      return;
    }
    // 同一オリジン
    if (target.kind === 'text') {
      // §12.5 表示は先頭 OPEN_TEXT_MAX までなのだから、**その分だけ取る**。
      // ⚠ 以前は常に全部落としてから切っていた。実測で 6.6 MB を落として 200 KB 表示していた
      //    （ある実リポジトリには表示上限を超えるファイルが 17 件ある）。Range に対応していないサーバは
      //    200 を返すので、そのときは従来どおり全部読む。
      let res = null, err = '';
      const headers = { Range: `bytes=0-${OPEN_TEXT_MAX}` };
      try { res = await fetch(target.url, { cache: 'no-store', headers }); }
      catch (e) { err = String(e && e.message || e); }
      if (!res) return this.openFallback(body, target, `取得に失敗しました（${err}）。`);
      // 416 = Range が範囲外（＝ファイルがそれより小さい）。Range 無しで取り直す。
      if (res.status === 416) {
        try { res = await fetch(target.url, { cache: 'no-store' }); } catch (e) { res = null; err = String(e && e.message || e); }
        if (!res) return this.openFallback(body, target, `取得に失敗しました（${err}）。`);
      }
      if (!res.ok) return this.openFallback(body, target, `取得に失敗しました（HTTP ${res.status}）。`);
      let text = '';
      try { text = await res.text(); } catch (e) { return this.openFallback(body, target, `本文を読めませんでした（${e && e.message || e}）。`); }
      body.dataset.state = 'text';
      // 切れたかどうかの一次情報は Content-Range の総バイト数。206 という事実だけでは判定できない
      // ——Range に応えるサーバ（本番の配信先 Cloudflare Pages を含む）は、要求した Range が
      // ファイル全体を覆っていても 206 を返す。実測: 18KB の CLAUDE.md を開いても
      // 「先頭 200KB のみ表示」という嘘の注記が出ていた（§35 の md プレビューで初めて実害＝
      // 誤った注記として表に出た。この判定自体は §12.5 発足時点からの既存欠陥）。
      // "bytes 0-204800/18429" のような形式（RFC 9110）から総バイト数/受信バイト数を読む。
      const cr = res.headers.get('content-range') || '';
      const crm = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(cr);
      const totalBytes = crm ? Number(crm[3]) : null;
      const gotBytes = crm ? Number(crm[2]) - Number(crm[1]) + 1 : null;
      let truncated = totalBytes != null && gotBytes != null && gotBytes < totalBytes;
      // Content-Range を返さないサーバ（Range 非対応・200 で常に全文）向けの保険。text.length は
      // 文字数でありバイト数ではない（日本語では乖離する）ので、ここは「全文を読めてしまった」の
      // 検知にしか使わない——本来の切り詰めは Range 経由（上）で行う。
      let shown = text;
      if (!crm && text.length > OPEN_TEXT_MAX) { shown = text.slice(0, OPEN_TEXT_MAX); truncated = true; }
      this.appendTextOrMarkdown(body, shown, target, truncated);
      if (truncated) {
        const totalTxt = fmtBytes(totalBytes ?? target.size, '全体 ');
        const gotTxt = fmtBytes(gotBytes, '先頭 ');
        body.append(this.openNote(gotTxt
          ? `(${totalTxt ? totalTxt + 'のうち' : ''}${gotTxt}のみ表示)`
          : `(先頭の一部のみ表示${totalTxt ? ' / ' + totalTxt : ''})`));
      }
      return;
    }
    // html / image: 404 を先に検出してから埋め込む（iframe/img は 404 をイベントで区別できない）。
    // HEAD 自体が失敗（ネットワーク・サーバ非対応）した場合は握りつぶして埋め込みを試す。
    let head = null;
    try { head = await fetch(target.url, { method: 'HEAD', cache: 'no-store' }); } catch { head = null; }
    if (head && !head.ok) return this.openFallback(body, target, `取得に失敗しました（HTTP ${head.status}）。`);
    if (target.kind === 'image') {
      body.dataset.state = 'image';
      const img = document.createElement('img');
      img.className = 'de-open-img'; img.src = target.url; img.alt = target.path || target.url;
      img.addEventListener('error', () => { body.textContent = ''; this.openFallback(body, target, '画像を表示できませんでした。'); });
      body.append(img);
      return;
    }
    body.dataset.state = 'html';
    const frame = document.createElement('iframe');
    frame.className = 'de-open-frame';
    // §12.4: allow-same-origin は絶対に併記しない（不透明オリジンのままにする）
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = target.url;        // srcdoc ではなく src（取得内容を DOM に入れない）
    body.append(frame);
  }

  addDiagram() {
    // ダイアログは使わない（サンドボックス iframe でブロックされ得る）。自動採番し、
    // 名前変更は JSON パネルの meta.id / meta.title で行う
    let n = this.project.diagrams.length + 1;
    let id;
    do { id = `diagram_${n++}`; } while (this.project.diagrams.some(d => d.meta.id === id));
    const dia = normalize({ meta: { id, title: id, projection: 'flat', grid: 20 }, nodes: [] });
    this.project.diagrams.push(dia);
    this.goToDiagram(id);
    // §50 白紙は描くために作る図なので、ロックを外した状態で始める（「普段はロック」の保存設定は変えない）
    if (this.locked) this.setLocked(false, { persist: false });
    this.pushHistory();
    this.setStatus(`図 '${id}' を追加しました。パレットから箱をドラッグして置き、箱はドラッグで移動・Shift＋ドラッグで線。描けたら 🤖 で AI に渡す`);
  }

  // 見出し（プロジェクト名）・来歴バッジ・戻る・ツリー・投影ボタンの更新
  refreshChrome() {
    if (!this.project) return;
    const p = this.project.project;
    // §39 出すのは**プロジェクトの短い名前だけ**。開いた図の履歴は出さない
    // （どこにいるかは VIEWS ツリーの強調・掘った先の枠のラベル・← の 3 つが既に示している）。
    this.titleEl.textContent = shortProjectName(p.title);
    this.titleEl.title = p.title;   // 副題まで読みたいときはホバー
    this.renderDiagramTree();
    this.renderEntityTree();
    this.updateProjectionButtons();
    this.updateStlChrome();
    this.renderTourPanel();
  }

  // ─── §80 ツアー（読む順番）──────────────────────────────────────────
  // project.tours: [{ id, name, steps: [{ view: <図 id>, focus?: <箱の id>, note?: <説明> }] }]（作るのは code-map 側）。
  // ◀ 前へ / 次へ ▶ で図を移り、focus の箱を選んで（近傍だけ残す強調）画面に入れる。note が無い歩は箱の説明を出す。
  tours() {
    const t = this.project?.project?.tours;
    return Array.isArray(t) ? t.filter(x => x && typeof x.id === 'string' && Array.isArray(x.steps) && x.steps.length) : [];
  }
  startTour(id, step = 0) {
    const tour = this.tours().find(t => t.id === id) || this.tours()[0];
    if (!tour) { this.setStatus('この図にはツアーがありません', true); return false; }
    this.tour = { id: tour.id, i: 0 };
    this.closeDrawerOnPhone();   // 携帯: 左の一覧から始めたら図を見せる
    return this.tourGo(step);
  }
  tourGo(i) {
    const tour = this.tour && this.tours().find(t => t.id === this.tour.id);
    if (!tour) return false;
    const k = Math.max(0, Math.min(tour.steps.length - 1, Number(i) || 0));
    this.tour.i = k;
    const st = tour.steps[k];
    if (st.view && st.view !== this.currentId) this.goToDiagram(st.view);
    const n = st.focus ? this.model.nodes.find(x => x.id === st.focus) || this.model.nodes.find(x => x.entityId === st.focus) : null;
    if (n) { this.select({ kind: 'node', id: n.id }); if (st.zoom) this.zoomToNode(n.id, st.zoom); else this.revealNode(n.id); }
    else if (this.selection) this.select(null);
    this.renderTourPanel();
    this.tourPace();
    // §158 歩が変わったら知らせる（埋め込んだ側が読み上げ・本文を合わせるため）。step は 1 から
    try {
      window.dispatchEvent(new CustomEvent('de:tourstep', { detail: { tour: tour.id, step: k + 1, n: tour.steps.length, view: st.view || this.currentId, focus: n ? n.id : null } }));
    } catch { /* CustomEvent が無い環境は黙って諦める */ }
    return true;
  }
  // §158 外から歩を指定する（step は 1 から）。ツアーが始まっていなければ始める。今の歩を返す
  tourStep(step, id) {
    const k = Math.max(0, (Number(step) || 1) - 1);
    if (id || !this.tour) return this.startTour(id || this.tours()[0]?.id, k) ? this.tour.i + 1 : 0;
    return this.tourGo(k) ? this.tour.i + 1 : 0;
  }
  // §158 箱に寄せる。zoom: true は箱が図の欄の幅の 45%（高さの 35%）になるまで拡大（縮めはしない・最大 3 倍）、数なら倍率そのもの
  zoomToNode(id, zoom = true) {
    const r = this.renderer, n = nodeById(this.model, id);
    if (!r?.view || !r.container || !n || !Number.isFinite(n.x) || !Number.isFinite(n.y)) return;
    const rect = r.container.getBoundingClientRect();
    const fit = Math.min(rect.width * 0.45 / (n.w || 1), rect.height * 0.35 / (n.h || 1));
    const k = typeof zoom === 'number' && zoom > 0 ? Math.min(4, zoom) : Math.min(3, Math.max(r.view.k, fit));
    r.view = { k, x: rect.width / 2 - (n.x + (n.w || 0) / 2) * k, y: rect.height / 2 - (n.y + (n.h || 0) / 2) * k };
    r.applyView?.();
  }
  closeTour() { this.tourStop(); this.tour = null; this.tourAuto = false; this.renderTourPanel(); this.tourTrack(false); }

  // §85 歩の中身（題・説明・箱）。バーの表示と読み上げ・自動送りの長さで同じものを使う
  tourStepInfo(tour, k) {
    const st = tour.steps[k];
    const n = st.focus ? this.model.nodes.find(x => x.id === st.focus) || this.model.nodes.find(x => x.entityId === st.focus) : null;
    const ent = n?.entityId ? entityById(this.project, n.entityId) : null;
    const d = this.project.diagrams.find(x => x.meta.id === st.view);
    const title = n ? String(n.label || n.entityId || n.id).replace(/\s*\n\s*/g, ' ') : (d?.meta?.title || st.view || '');
    const note = st.note || ent?.props?.description || n?.props?.description || (n ? '説明なし' : (d?.meta?.caption || ''));
    return { st, n, ent, title, note, say: typeof st.say === 'string' ? st.say : '' };
  }

  // §85 自動送り（▶ 自動）と読み上げ（🔈）。§90 窓の ▶ 再生から始めると読み上げ・自動は既定で入（URL・startTour からは切）。自動は「読み上げが終わってから」か「字数で決めた時間」で次へ
  tourStop() {
    clearTimeout(this._tourTimer); this._tourTimer = null;
    this._tourTok = (this._tourTok || 0) + 1;
    this._tourSpeaking = false;
    try { window.speechSynthesis?.cancel(); } catch { /* noop */ }
  }
  // §129 読み上げ中かどうかが変わったら、バーの ⏸ / ▶ を作り直す
  setTourSpeaking(on) {
    if (this._tourSpeaking === on) return;
    this._tourSpeaking = on;
    if (this.tour) this.renderTourPanel();
  }
  tourDwellMs(text) { return Math.min(20000, Math.max(4000, 2500 + String(text || '').length * 110)); }
  tourPace() {
    this.tourStop();
    const tour = this.tour && this.tours().find(t => t.id === this.tour.id);
    if (!tour) return;
    const tok = this._tourTok, k = this.tour.i, last = k >= tour.steps.length - 1;
    const info = this.tourStepInfo(tour, k);
    const next = () => {
      if (tok !== this._tourTok || !this.tour || !this.tourAuto) return;
      if (last) { this.tourAuto = false; this.renderTourPanel(); return; }
      this.tourGo(k + 1);
    };
    const ss = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if (this.tourVoice && ss && typeof SpeechSynthesisUtterance !== 'undefined') {
      const text = tourSpeech(info);   // §95 歩の say があればそれ、無ければ題と説明を読みやすく整える
      const u = new SpeechSynthesisUtterance(text);
      u.lang = /[぀-ヿ㐀-鿿]/.test(text) ? 'ja-JP' : 'en-US';
      // §90/§95 言語に合う声を名指しする。自然な声（Natural・Online・Google・拡張 など）を先に選ぶ。人が選んだ声があればそれ
      const v = pickTourVoice(ss, u.lang);
      try { if (v) u.voice = v; } catch { /* 声の型が合わない端末は既定の声 */ }
      u.rate = 1.0;
      u.onend = u.onerror = () => {
        if (tok !== this._tourTok) return;
        this.setTourSpeaking(false);
        if (this.tourAuto) this._tourTimer = setTimeout(next, 800);
      };
      // cancel() の直後に speak() すると Chrome が捨てることがあるので、少し待ってから話す
      setTimeout(() => { if (tok !== this._tourTok) return; try { ss.resume?.(); ss.speak(u); this.setTourSpeaking(true); } catch { /* 読み上げできない端末は時間で送る */ } }, 80);
      if (this.tourAuto) this._tourTimer = setTimeout(next, this.tourDwellMs(text) * 3);   // 読み上げが終わらない端末の保険
      return;
    }
    if (this.tourAuto) this._tourTimer = setTimeout(next, this.tourDwellMs(info.note));
  }
  // §112 ツアーの歩のうち、この箱を指す最初のもの（note か say がある歩）。{ tour: ツアーの名前, note, say }
  tourNoteFor(obj) {
    const ids = new Set([obj.id, obj.entityId].filter(Boolean));
    for (const t of this.tours?.() || []) for (const st of t.steps || []) {
      if (!ids.has(st.focus) || !(st.note || st.say)) continue;
      return { tour: String(langText(t.name || t.id)), note: String(st.note || ''), say: typeof st.say === 'string' ? st.say : '' };
    }
    return null;
  }
  // §112 説明欄の読み上げ（声の選び方はツアーと同じ）。ツアーの読み上げ中なら止めてから話す
  speakText(text, key, onEnd) {
    const ss = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if (!ss || typeof SpeechSynthesisUtterance === 'undefined') return false;
    if (this.tour) { this.tourAuto = false; this.tourStop(); this.renderTourPanel?.(); }
    try { ss.cancel(); } catch { /* noop */ }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = /[぀-ヿ㐀-鿿]/.test(text) ? 'ja-JP' : 'en-US';
    const v = pickTourVoice(ss, u.lang);
    try { if (v) u.voice = v; } catch { /* 既定の声 */ }
    u.rate = 1.0;
    const tok = this._descTok = (this._descTok || 0) + 1;
    this._descSpeaking = key;
    u.onend = u.onerror = () => { if (tok !== this._descTok) return; this._descSpeaking = null; onEnd?.(); };
    setTimeout(() => { if (tok !== this._descTok) return; try { ss.resume?.(); ss.speak(u); } catch { /* 読み上げできない端末 */ } }, 80);
    return true;
  }
  speakStop() {
    this._descTok = (this._descTok || 0) + 1; this._descSpeaking = null;
    try { window.speechSynthesis?.cancel(); } catch { /* noop */ }
  }
  toggleTourAuto() {
    // §129 「⏸ 止める」は自動送りも読み上げも止める。以前は自動だけ切って tourPace() を呼び直しており、
    //   読み上げが入っていると今の歩を頭から読み直していた（止めたのに読み続けて見えた）
    if (this.tourAuto || this._tourSpeaking) {
      this.tourAuto = false; this.tourStop(); this.renderTourPanel();
      return;
    }
    this.tourAuto = !this.tourAuto;
    const tour = this.tour && this.tours().find(t => t.id === this.tour.id);
    // 最後の歩で ▶ を押したら頭から
    if (this.tourAuto && tour && this.tour.i >= tour.steps.length - 1) { this.tourGo(0); return; }
    this.renderTourPanel(); this.tourPace();
  }
  toggleTourVoice() { this.tourVoice = !this.tourVoice; this.renderTourPanel(); this.tourPace(); }

  // §90 ツアーを選ぶ窓。名前を選び、読み上げ・自動送りを決めて ▶ 再生。再生ボタンを押す＝ブラウザが読み上げを許す操作
  openTourDialog() {
    const tours = this.tours();
    if (!tours.length) { this.setStatus('この図にはツアーがありません', true); return; }
    this.closeTourDialog();
    const ov = document.createElement('div'); ov.className = 'de-tourdlg-back'; ov.dataset.role = 'tour-dialog';
    ov.addEventListener('click', (e) => { if (e.target === ov) this.closeTourDialog(); });
    const dlg = document.createElement('div'); dlg.className = 'de-tourdlg'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-label', 'ツアーを選ぶ');
    const h = document.createElement('div'); h.className = 'de-tourdlg-head'; h.textContent = 'ツアーを選ぶ / Tour';
    const x = this.btn('✕', () => this.closeTourDialog()); x.classList.add('de-btn-mini'); x.title = '閉じる'; x.dataset.role = 'tour-dialog-close';
    h.appendChild(x);
    const list = document.createElement('div'); list.className = 'de-tourdlg-list';
    let pick = (this.tour && tours.find(t => t.id === this.tour.id)?.id) || tours[0].id;
    const rows = [];
    for (const t of tours) {
      const row = document.createElement('button'); row.type = 'button'; row.className = 'de-tourdlg-row'; row.dataset.role = 'tour-choice'; row.dataset.tour = t.id;
      const nm = document.createElement('span'); nm.className = 'de-tourdlg-name'; nm.textContent = t.name || t.id;
      const ct = document.createElement('span'); ct.className = 'de-tourdlg-count'; ct.textContent = `${t.steps.length} 歩`;
      row.append(nm, ct);
      row.addEventListener('click', () => { pick = t.id; for (const r of rows) r.setAttribute('aria-pressed', r.dataset.tour === pick ? 'true' : 'false'); });
      row.addEventListener('dblclick', () => play());
      rows.push(row); list.appendChild(row);
    }
    for (const r of rows) r.setAttribute('aria-pressed', r.dataset.tour === pick ? 'true' : 'false');
    const canSpeak = typeof window !== 'undefined' && !!window.speechSynthesis;
    const opt = (label, role, on, disabled) => {
      const l = document.createElement('label'); l.className = 'de-tourdlg-opt';
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = on; c.disabled = !!disabled; c.dataset.role = role;
      l.append(c, document.createTextNode(' ' + label)); return { l, c };
    };
    const voice = opt(canSpeak ? '説明を読み上げる' : '説明を読み上げる（この端末は非対応）', 'tour-dialog-voice', canSpeak, !canSpeak);
    const auto = opt('自動で次へ進む', 'tour-dialog-auto', true);
    const opts = document.createElement('div'); opts.className = 'de-tourdlg-opts'; opts.append(voice.l, auto.l);
    // §95 声を選ぶ（端末にある日本語の声。自然な声が先頭）。選んだ声は覚える
    if (canSpeak) {
      const vl = document.createElement('label'); vl.className = 'de-tourdlg-opt de-tourdlg-voice';
      const sel = document.createElement('select'); sel.dataset.role = 'tour-dialog-voice-pick';
      const fill = () => {
        const list = tourVoices(window.speechSynthesis, 'ja');
        const cur = pickTourVoice(window.speechSynthesis, 'ja');
        sel.textContent = '';
        for (const v of list) { const o = document.createElement('option'); o.value = v.name; o.textContent = v.name.replace(/^Microsoft\s+/, ''); sel.appendChild(o); }
        if (cur) sel.value = cur.name;
        vl.hidden = !list.length;
      };
      fill();
      try { window.speechSynthesis.addEventListener?.('voiceschanged', fill, { once: true }); } catch { /* noop */ }
      sel.addEventListener('change', () => { try { localStorage.setItem(TOUR_VOICE_KEY, sel.value); } catch { /* noop */ } });
      vl.append(document.createTextNode('声 '), sel);
      opts.appendChild(vl);
    }
    const playB = this.btn('▶ 再生', () => play()); playB.classList.add('de-tourdlg-play'); playB.dataset.role = 'tour-play';
    const play = () => {
      this.tourVoice = voice.c.checked && canSpeak;
      this.tourAuto = auto.c.checked;
      this.closeTourDialog();
      if (this.tourVoice) this.primeSpeech();
      this.startTour(pick);
    };
    dlg.append(h, list, opts, playB);
    ov.appendChild(dlg);
    (this.main || document.body).appendChild(ov);
    this.tourDialog = ov;
    playB.focus();
  }
  closeTourDialog() { this.tourDialog?.remove(); this.tourDialog = null; }
  // 読み上げは「人が押した操作の中」で 1 度話させないと、Chrome / Safari が後の読み上げを黙って捨てる
  primeSpeech() {
    try {
      const ss = window.speechSynthesis; ss.cancel(); ss.resume?.();
      const u = new SpeechSynthesisUtterance(' '); u.volume = 0; ss.speak(u);
    } catch { /* noop */ }
  }

  renderTourPanel() {
    if (this._tourProject !== this.project) { this._tourProject = this.project; this.tourStop(); this.tour = null; this.tourAuto = false; }
    const tours = this.tours();
    if (this.tourBtn) this.tourBtn.hidden = !tours.length;
    // 図の下: 再生バー（流れている間だけ）
    if (!this.tourBar && this.main) {
      this.tourBar = document.createElement('div'); this.tourBar.className = 'de-tourbar'; this.tourBar.dataset.role = 'tourbar';
      this.main.appendChild(this.tourBar);
    }
    const bar = this.tourBar;
    const tour = this.tour && tours.find(t => t.id === this.tour.id);
    this.main?.classList.toggle('de-touring', !!tour);
    if (!bar) return;
    bar.textContent = '';
    bar.hidden = !tour;
    if (!tour) { this.tourTrack(false); return; }
    const k = this.tour.i, info = this.tourStepInfo(tour, k), n = info.n;
    const head = document.createElement('div'); head.className = 'de-tour-head';
    const count = document.createElement('span'); count.className = 'de-tour-count'; count.dataset.role = 'tour-count';
    count.textContent = `${k + 1} / ${tour.steps.length}`;
    // §95 進み具合の点（押すとその歩へ。多すぎるときは数だけ）
    const dots = document.createElement('div'); dots.className = 'de-tour-dots'; dots.dataset.role = 'tour-dots';
    if (tour.steps.length <= 24) tour.steps.forEach((_, i) => {
      const d = document.createElement('button'); d.type = 'button'; d.className = 'de-tour-dot' + (i === k ? ' on' : i < k ? ' done' : '');
      d.title = `${i + 1} 歩目へ`; d.setAttribute('aria-label', `${i + 1} / ${tour.steps.length}`);
      d.addEventListener('click', () => this.tourGo(i));
      dots.appendChild(d);
    });
    const close = this.btn('✕', () => this.closeTour()); close.classList.add('de-btn-mini'); close.dataset.role = 'tour-close'; close.title = 'ツアーを閉じる';
    // 何本もあるときは途中でも選び直せる（選ぶとその 1 歩目から）
    if (tours.length > 1) {
      const sel = document.createElement('select'); sel.dataset.role = 'tour-pick';
      for (const t of tours) { const o = document.createElement('option'); o.value = t.id; o.textContent = `${t.name || t.id}（${t.steps.length}）`; sel.appendChild(o); }
      sel.value = tour.id;
      sel.addEventListener('change', () => this.startTour(sel.value));
      head.append(sel, count, close);
    } else {
      const nm = document.createElement('span'); nm.className = 'de-tour-name'; nm.textContent = tour.name || tour.id;
      head.append(nm, count, close);
    }
    const title = document.createElement('div'); title.className = 'de-tour-title'; title.dataset.role = 'tour-title';
    title.textContent = info.title;
    const note = document.createElement('div'); note.className = 'de-tour-note de-selectable'; note.dataset.role = 'tour-note';
    note.textContent = info.note;   // textContent のみ（§12.4）
    bar.append(head, title, note, dots);
    const nav = document.createElement('div'); nav.className = 'de-tour-nav';
    const prev = this.btn('◀ 前へ', () => this.tourGo(k - 1)); prev.dataset.role = 'tour-prev'; prev.disabled = k === 0;
    const busy = this.tourAuto || this._tourSpeaking;   // §129 読み上げ中も「止める」を出す
    const auto = this.btn(busy ? '⏸ 止める' : '▶ 自動', () => this.toggleTourAuto()); auto.dataset.role = 'tour-auto';
    auto.title = busy ? '自動送りと読み上げを止める' : '自動で次へ進む（説明の長さに合わせて待つ）';
    const canSpeak = typeof window !== 'undefined' && !!window.speechSynthesis;
    const voice = this.btn(this.tourVoice ? '🔊' : '🔈', () => this.toggleTourVoice()); voice.dataset.role = 'tour-voice';
    voice.disabled = !canSpeak; voice.title = !canSpeak ? 'この端末は読み上げに対応していません' : (this.tourVoice ? '読み上げを切る' : '説明を読み上げる');
    voice.setAttribute('aria-pressed', this.tourVoice ? 'true' : 'false');
    const next = this.btn('次へ ▶', () => this.tourGo(k + 1)); next.dataset.role = 'tour-next'; next.disabled = k === tour.steps.length - 1;
    const t = n && openTargetOf(this.project, n);
    let open = null;
    if (t) {
      const p = n.props || info.ent?.props || {};
      open = this.btn(p.path ? `${p.path}${p.line ? ':' + p.line : ''} を開く` : openLabelOf(t), () => { this.select({ kind: 'node', id: n.id }); this.openSelectedNode(); });
      open.classList.add('de-btn-mini', 'de-tour-open'); open.dataset.role = 'tour-open';
    }
    nav.append(prev, voice, auto, next);
    if (open) nav.append(open);
    bar.appendChild(nav);
    this.tourTrack(true);
  }

  // ─── §95 指している箱を光る枠で囲み、周りを暗くし、吹き出しを箱の横に置く ───
  // 図を動かしても追いかける（ツアーの間だけ毎フレーム箱の位置を見て、変わったら置き直す）
  tourTrack(on) {
    if (!on) {
      cancelAnimationFrame(this._tourRaf); this._tourRaf = 0; this._tourKey = '';
      if (this.tourShade) this.tourShade.hidden = true;
      this.tourBar?.removeAttribute('data-side');
      return;
    }
    if (!this.tourShade && this.main) {
      // 暗くするのは図の欄の中だけ（枠の外へ影がはみ出さないよう、欄と同じ大きさの入れ物で切る）
      this.tourShade = document.createElement('div'); this.tourShade.className = 'de-tour-shade';
      this.tourSpot = document.createElement('div'); this.tourSpot.className = 'de-tour-spot'; this.tourSpot.dataset.role = 'tour-spot';
      this.tourShade.appendChild(this.tourSpot);
      this.main.insertBefore(this.tourShade, this.tourBar || null);
    }
    this._tourKey = '';
    if (!this._tourRaf) {
      const loop = () => { if (!this.tour) { this._tourRaf = 0; return; } this.placeTour(); this._tourRaf = requestAnimationFrame(loop); };
      this._tourRaf = requestAnimationFrame(loop);
    }
    this.placeTour();
  }
  tourNodeRect() {
    const id = this.tour && this.selection?.kind === 'node' ? this.selection.id : null;
    if (!id || !this.viewport) return null;
    for (const g of this.viewport.querySelectorAll('[data-kind="node"]')) {
      if (g.dataset.id !== id) continue;
      const r = (g.querySelector('.de-node-shape') || g).getBoundingClientRect();
      return r.width || r.height ? r : null;
    }
    return null;
  }
  placeTour() {
    const bar = this.tourBar, spot = this.tourSpot, main = this.main;
    if (!bar || bar.hidden || !main) return;
    const M = main.getBoundingClientRect(), V = this.viewport.getBoundingClientRect();
    const N = this.tourNodeRect();
    const phone = innerWidth <= 720;
    const key = [M.left, M.top, M.width, M.height, V.left, V.top, V.width, V.height, N ? [N.left, N.top, N.width, N.height].map(Math.round).join(':') : '-', bar.offsetWidth, bar.offsetHeight, phone].join(',');
    if (key === this._tourKey) return;
    this._tourKey = key;
    // 光る枠（箱が図の欄の中に見えているときだけ）
    const visible = N && N.right > V.left && N.left < V.right && N.bottom > V.top && N.top < V.bottom;
    const shade = this.tourShade;
    if (shade && spot) {
      shade.hidden = !visible;
      if (visible) {
        Object.assign(shade.style, { left: `${V.left - M.left}px`, top: `${V.top - M.top}px`, width: `${V.width}px`, height: `${V.height}px` });
        const P = 6;
        Object.assign(spot.style, { left: `${N.left - V.left - P}px`, top: `${N.top - V.top - P}px`, width: `${N.width + 2 * P}px`, height: `${N.height + 2 * P}px` });
      }
    }
    // 吹き出し: 携帯は下に固定（今まで通り）。PC は箱の下 → 上 → 右 → 左の順で、箱と重ならず図の欄に収まる所
    const bw = bar.offsetWidth, bh = bar.offsetHeight, G = 16, m = 8;
    const L = V.left - M.left, T = V.top - M.top, R = L + V.width, B = T + V.height;
    if (phone || !visible) {
      bar.removeAttribute('data-side');
      Object.assign(bar.style, { left: '', top: '', bottom: '', transform: '' });
      return;
    }
    const n = { l: N.left - M.left, t: N.top - M.top, r: N.right - M.left, b: N.bottom - M.top };
    const cx = (n.l + n.r) / 2, cy = (n.t + n.b) / 2;
    const clampX = x => Math.max(L + m, Math.min(R - m - bw, x)), clampY = y => Math.max(T + m, Math.min(B - m - bh, y));
    const tries = [
      ['below', clampX(cx - bw / 2), n.b + G], ['above', clampX(cx - bw / 2), n.t - G - bh],
      ['right', n.r + G, clampY(cy - bh / 2)], ['left', n.l - G - bw, clampY(cy - bh / 2)]];
    const fits = ([, x, y]) => x >= L + m - 0.5 && y >= T + m - 0.5 && x + bw <= R - m + 0.5 && y + bh <= B - m + 0.5;
    const pick = tries.find(fits) || ['below', clampX(cx - bw / 2), clampY(n.b + G)];
    const [side, x, y] = pick;
    bar.dataset.side = side;
    Object.assign(bar.style, { left: `${x}px`, top: `${y}px`, bottom: 'auto', transform: 'none' });
    // 吹き出しの矢印は箱の中心を指す
    const ax = side === 'below' || side === 'above' ? Math.max(18, Math.min(bw - 18, cx - x)) : null;
    const ay = side === 'left' || side === 'right' ? Math.max(18, Math.min(bh - 18, cy - y)) : null;
    bar.style.setProperty('--de-tour-ax', ax != null ? `${ax}px` : '50%');
    bar.style.setProperty('--de-tour-ay', ay != null ? `${ay}px` : '50%');
  }

  // §78.3 STL 表示中はメニューの ← と Fit が STL に効く。図にしか効かないボタン（投影・戻す・やり直す・＋）は止める
  updateStlChrome() {
    const on = !!this.stlOpen;
    this.applyFloat();   // §91 STL はパネルが既定
    if (this.backBtn) {
      this.backBtn.disabled = !on && !this.navStack.length && !this.projStack?.length;
      this.backBtn.title = on ? 'STL を閉じて図へ戻る' : '前の図へ戻る';
    }
    for (const b of Object.values(this.projButtons || {})) b.disabled = on;
    if (this.paletteBtn) this.paletteBtn.disabled = on;
    this.updateUndoButtons();
  }

  fitView() {
    if (this.stlOpen) { this.stlOpen.scene?.fit(); return; }
    this.renderer.fit?.();
  }

  // §18 ⚠ ここには来歴バッジ（`28 自動 ／ 4 手描き`）があった。2026-09-22 に撤去した
  //   （ユーザー指摘:「28 自動って何ですか？ いらないです」）。
  //   読み手にとって意味が取れない数字が、見出しという一等地に常駐していた。
  //   **来歴そのものは消していない** — §18.1 の線の太さ（細線＝自動 / 太線＝手描き）は
  //   そのまま残っており、要素ごとの来歴は右ペインの provenance でも読める。
  //   消したのは「図全体の内訳を数で出す」表示だけ。

  btn(label, fn) {
    const b = document.createElement('button');
    b.className = 'de-btn'; b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }

  updateProjectionButtons() {
    for (const [p, b] of Object.entries(this.projButtons)) b.classList.toggle('active', p === this.projection);
  }

  setStatus(msg, isError = false) {
    this.statusMsg.textContent = msg;
    this.statusMsg.className = isError ? 'err' : '';
  }

  // ─── イベント ───
  bindEvents() {
    if (this.jsonArea) {
      let t;
      this.jsonArea.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(() => this.loadJSON(this.jsonArea.value, { updatePanel: false }), 400);
      });
    }
    this.viewport.addEventListener('pointerdown', e => this.onPointerDown(e));
    this.viewport.addEventListener('pointermove', e => this.onPointerMove(e));
    this.viewport.addEventListener('pointerup', e => this.onPointerUp(e));
    this.viewport.addEventListener('pointercancel', e => { this.pointers.delete(e.pointerId); if (this.pointers.size < 2) this.pinch = null; });
    this.viewport.addEventListener('dblclick', e => this.onDblClick(e));
    this.viewport.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    // §40 図が動いた・ポインタが外に出た・触った — どれも吹き出しを残す理由がない
    this.viewport.addEventListener('pointerleave', () => this.hideTip());
    this.viewport.addEventListener('wheel', () => this.hideTip(), { passive: true });

    // §157 画像の貼り付け（Ctrl+V・携帯の貼り付け）。文字の入力欄では何もしない
    document.addEventListener('paste', e => {
      if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]')) return;
      const f = [...(e.clipboardData?.items || [])].find(it => it.kind === 'file' && it.type.startsWith('image/'))?.getAsFile();
      if (!f || !this.project) return;
      e.preventDefault();
      if (!this.canEditGeometry) { this.setStatus('ロック中は貼れません（L キーまたは錠アイコンで解除）', true); return; }
      this.addImage(f).catch(err => this.setStatus(`画像を貼れませんでした（${err?.message || err}）`, true));
    });
    document.addEventListener('keydown', e => {
      this._altDown = e.altKey;
      if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      // §12: モーダル（使い方・実体ビューア）が開いていれば Esc はまずそれを閉じる。
      // O はノード選択中の「開く」（view モードでも使える＝編集可否と無関係）。
      if (e.key === 'Escape') {
        const ov = this.root.querySelector('.de-modal-overlay');
        if (ov) { ov.remove(); e.preventDefault(); return; }
      }
      // §59 箱を選んで打つ＝箱に書く（L / O などの 1 文字ショートカットより先に見る。打った文字は 1 文字目になる）。
      // Enter / F2 は今の文字を全選択して編集。日本語入力（IME）の最初のキーは 'Process' で来るので、空で開いて変換を受ける
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const n = this.canTypeInto();
        if (n && (e.key.length === 1 && e.key !== ' ')) { e.preventDefault(); this.inlineEdit(n, e.key); return; }
        if (n && (e.key === 'Enter' || e.key === 'F2')) { e.preventDefault(); this.inlineEdit(n); return; }
        if (n && (e.key === 'Process' || e.isComposing)) { this.inlineEdit(n, ''); return; }
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'o') {
        if (this.selection?.kind === 'node' && !this.root.querySelector('.de-modal-overlay')) {
          this.openSelectedNode(); e.preventDefault(); return;
        }
      }
      if (!this.editable) return;
      // G15: L でロック切替。ロック中は削除も止める（Backspace 誤爆で図が壊れるのを防ぐ）
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'l') { this.toggleLock(); e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { this.undo(); e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { this.redo(); e.preventDefault(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !this.locked) { this.deleteSelection(); e.preventDefault(); }
      // §54 コピー＆貼り付け・複製・重なり順（ロック中は貼らない＝図を壊さない。コピーだけは読みながらでもできる）
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'c') { if (this.copySelection()) e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'v' && this.canEditGeometry) { if (this.pasteClipboard()) e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'd' && this.canEditGeometry) { if (this.copySelection() && this.pasteClipboard()) e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === ']' && this.canEditGeometry) { this.reorder(e.shiftKey ? 'front' : 'forward'); e.preventDefault(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === '[' && this.canEditGeometry) { this.reorder(e.shiftKey ? 'back' : 'backward'); e.preventDefault(); return; }
      if (e.key === 'Escape') { this.select(null); if (this.armedType === 'ink') this.setPen(false); else this.disarm(); }
    });
    document.addEventListener('keyup', e => { this._altDown = e.altKey; });
    new ResizeObserver(() => { this.renderer?.drawGrid?.(); this.renderer?.resize?.(); }).observe(this.viewport);
    // G13: 720px の境界をまたぐと「inline 幅を当てる／剥がす」が変わる。max（46vw）も窓幅依存
    window.addEventListener('resize', () => { if (this.paneLayout) this.applyPaneLayout(this.paneLayout, { persist: false }); });
  }

  disarm() {
    this.armedType = null; this.armedEdge = null; this.edgeSource = null;
    for (const x of this.paletteRoot?.querySelectorAll('.armed') || []) x.classList.remove('armed');
    this.body?.classList.remove('de-pen-on');
    this.memoSync?.();
  }

  onWheel(e) {
    if (!this.renderer.setView) return;
    e.preventDefault();
    const v = this.renderer.getView();
    const factor = Math.exp(-e.deltaY * 0.0012);
    const k = Math.min(4, Math.max(0.1, v.k * factor));
    const r = this.viewport.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    this.renderer.setView({
      k,
      x: mx - (mx - v.x) * (k / v.k),
      y: my - (my - v.y) * (k / v.k),
    });
  }

  // 2 本指ピンチ開始時に進行中ドラッグを安全に破棄
  abortDragForPinch() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.mode === 'connect') { this.ghost?.remove(); this.ghost = null; }
    if (d.mode === 'segment' && !d.moved) this.restoreWaypoints(d.edge, d.before);   // 掴んだだけなら戻す
    if (d.mode === 'waypoint' && d.inserted && !d.moved) this.restoreWaypoints(d.edge, d.before);
    this.renderer.update?.(this.model);
    this.drawWaypointHandles();
  }

  onPointerDown(e) {
    this._pointerType = e.pointerType;   // §55 指のときはハンドルを大きく・当たりを広く
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    // G13: パン／ノード移動のドラッグで UI の文字が青く選択されるのを止める。CSS の user-select:none
    // だけでは、ドラッグがキャンバス外へ抜けた瞬間にヘッダやツリーの文字を掴んでしまうことがある。
    // ダブルクリック編集の input（viewport の子）にはフォーカスを渡す必要があるので除外する。
    if (!(e.target instanceof Element && e.target.closest('input, textarea'))) {
      e.preventDefault();
      try { window.getSelection?.()?.removeAllRanges?.(); } catch { /* 選択 API 不在は無視 */ }
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2 && this.renderer.setView) {
      // ピンチズーム開始（flat/iso。webgl は自前ハンドラ側で処理）
      this.abortDragForPinch();
      const [a, b] = [...this.pointers.values()];
      this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) };
      try { this.viewport.setPointerCapture(e.pointerId); } catch { /* 合成イベント等でアクティブポインタが無い場合 */ }
      return;
    }
    try { this.viewport.setPointerCapture(e.pointerId); } catch { /* 合成イベント等でアクティブポインタが無い場合 */ }
    const geomEditable = this.canEditGeometry;   // G15: ロック中は false ＝ 以下の編集ドラッグに入らない
    if (!geomEditable) {
      // パレットで追加タイプを選んだままロックされていると、押しても何も起きない死んだ UI になる。
      // 黙って無視せず、解除方法を出して武装を解く。
      if (this.armedType && this.locked) { this.disarm(); this.setStatus('ロック中はノードを追加できません（L キーまたは錠アイコンで解除）', true); return; }
      if (this.armedEdge && this.locked) { this.disarm(); this.setStatus('ロック中は線を引けません（L キーまたは錠アイコンで解除）', true); return; }
      // G15: ロック中の編集モードでも「選択」は残す。選択できないとインスペクタが開かず、
      // 説明も 開く も読めない＝ロックが閲覧そのものを殺してしまう（ロックは形の編集だけを止める）。
      if (this.editable && this.renderer.hitTest) {
        const hit = this.renderer.hitTest(e.clientX, e.clientY);
        if (hit && hit.kind !== 'expander' && hit.kind !== 'link') this.select({ kind: hit.kind, id: hit.id });
        else if (!hit) this.select(null);
      } else {
        // G17: hitTest の無いレンダラ（iso）でも**選択だけ**は効かせる。
        // 要約図は既定が 2.5D なので、ここが無いと「つながりを見る」（近傍フォーカス）が
        // 一番使う図で丸ごと死ぬ。幾何は触らないので閲覧専用の性質は変わらない。
        const at = document.elementFromPoint(e.clientX, e.clientY);
        const g = at?.closest?.('g[data-kind="node"], g[data-kind="edge"]');
        if (g) this.select({ kind: g.dataset.kind, id: g.dataset.id });
        else this.select(null);
      }
      // view モード / iso・webgl: パン + クリック遷移（webgl は自前カメラ + raycast pick）
      if (this.renderer.setView) this.drag = { mode: 'pan', start: { x: e.clientX, y: e.clientY }, view: this.renderer.getView(), sx: e.clientX, sy: e.clientY };
      return;
    }
    // §162 消しゴム: 押したまま なぞった線・図形を 1 つずつ消す（離したときに 1 回分として記録）
    if (this.armedType === 'erase') { this.drag = { mode: 'erase', n: 0 }; this.eraseAt(e.clientX, e.clientY); return; }
    // §157 ペン: 押したところから線を描き始める（ペンは描き終えても続けて使える）
    if (this.armedType === 'ink') {
      const p = this.renderer.toLogical(e.clientX, e.clientY);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'de-pen-line'); path.setAttribute('fill', 'none');
      path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round'); path.style.strokeWidth = '3';
      this.renderer.world?.appendChild(path);
      this.drag = { mode: 'pen', pts: [[p.x, p.y]], path };
      return;
    }
    // ノード追加モード
    if (this.armedType) {
      if (this.memo && this.armedType === 'text') {   // §163 箱の上で「文字」を押したら、その箱の字を書く（別の部品にしない＝動かしても字がついてくる）
        const hit = this.renderer.hitTest?.(e.clientX, e.clientY), box = hit?.kind === 'node' ? nodeById(this.model, hit.id) : null;
        if (box && box.id !== 'slide' && !['ink', 'image', 'text'].includes(box.type)) { this.disarm(); this.select({ kind: 'node', id: box.id }); setTimeout(() => this.inlineEdit(box), 60); return; }
      }
      const p = this.renderer.toLogical(e.clientX, e.clientY);
      this.addNode(this.armedType, p);
      this.closeDrawerOnPhone();
      this.disarm();
      return;
    }
    // §49 コネクタ選択中: 箱を 2 回クリックして線を引く
    if (this.armedEdge && !e.shiftKey) {   // Shift 中は下の Shift＋ドラッグへ（選んだ種類で引く）
      // §56 箱の上で押したら、離すまで「クリックか、ドラッグか」を保留する。動かせば移動、動かさなければ線の元・先
      const hit0 = this.renderer.hitTest(e.clientX, e.clientY);
      if (hit0?.kind === 'node' || hit0?.kind === 'link') { this.drag = { mode: 'armpick', id: hit0.id, sx: e.clientX, sy: e.clientY }; return; }
      this.edgeClick(e); return;
    }
    // 選択中エッジの waypoint ハンドル（最優先）
    const wh = this.hitWaypointHandle(e.clientX, e.clientY);
    if (wh) {
      const edge = this.wpHandles.edge;
      // §46 水平・垂直の区間は、掴んだら**区間ごと平行移動**する（頂点を足すと折れ線になるだけ）。
      //   斜めの区間と Shift＋ドラッグは従来どおり頂点を足す。
      const seg = wh.type === 'mid' && !e.shiftKey && this.beginSegmentMove(edge, wh.idx);
      if (seg) { this.drag = seg; return; }
      if (wh.type === 'mid') {
        const before = JSON.stringify(edge.waypoints || null);   // 動かさずに離したら丸ごと戻す
        if (!edge.waypoints || !edge.waypoints.length) {
          // 自動ルートの内部点を実体化してから挿入（形を保ったまま手編集に移行）
          edge.waypoints = this.wpHandles.pts.slice(1, -1).map(p => ({ x: Math.round(p.x), y: Math.round(p.y) }));
        }
        edge.waypoints.splice(wh.idx, 0, { x: wh.x, y: wh.y });
        this.drag = { mode: 'waypoint', edge, idx: wh.idx, inserted: true, before };
      } else {
        this.drag = { mode: 'waypoint', edge, idx: wh.idx };
      }
      return;
    }
    // §53 選んだ箱のサイズ変更ハンドル（8 方向）
    const rh = this.hitResizeHandle(e.clientX, e.clientY);
    if (rh) {
      const n = nodeById(this.model, rh.id);
      this.drag = { mode: 'resize', id: rh.id, dir: rh.dir, orig: { x: n.x, y: n.y, w: n.w, h: n.h }, moved: false };
      return;
    }
    const hit = this.renderer.hitTest(e.clientX, e.clientY);
    // §152 シーケンス図は並びを計算で決める（押すと選ぶだけ。動かさない・線を引かない）
    if (this.renderer._seq && (hit?.kind === 'node' || hit?.kind === 'edge')) { this.select({ kind: hit.kind, id: hit.id }); return; }
    if (hit?.kind === 'expander') { this.toggleExpanded(hit.id); return; }   // §7.3 ▸/▾
    if (hit?.kind === 'link') { this.activateNode(nodeById(this.model, hit.id)); return; }   // ↗ バッジ: Alt 不要（タッチ端末の §7.4 ドリルダウン）
    if (hit?.kind === 'port') {
      this.drag = { mode: 'connect', from: `${hit.id}:${hit.portId}`, fromPoint: hit.point };
      this.ghost = el('path', { class: 'de-ghost' });
      this.renderer.world.appendChild(this.ghost);
      return;
    }
    if (hit?.kind === 'node' && e.shiftKey) {
      // §50 Shift＋ドラッグ＝箱から線を引く（ポートの小さな ○ を狙わなくてよい）。
      // 線の種類はパレットで選んでいるコネクタ、無ければ「流れ」。
      const n = nodeById(this.model, hit.id);
      this.drag = { mode: 'connect', from: hit.id, fromPoint: { x: n.x + n.w / 2, y: n.y + n.h / 2 }, preset: this.armedEdge || (this.paletteMode === 'basic' ? 'line' : 'flow'), shiftClick: { x: e.clientX, y: e.clientY } };
      this.ghost = el('path', { class: 'de-ghost' });
      this.renderer.world.appendChild(this.ghost);
      this.setStatus('線を引いています… つなぐ先の箱で離す');
      return;
    }
    if (hit?.kind === 'node' && (e.ctrlKey || e.metaKey)) { this.toggleMulti(hit.id); return; }   // §53 追加・解除
    if (hit?.kind === 'node') {
      const n = nodeById(this.model, hit.id);
      if (e.altKey && this.activateNode(n)) return; // Alt+クリックでリンク遷移
      if (this.renderer._proc) { this.select({ kind: 'node', id: hit.id }); return; }   // §151 工程線は並びを計算で決める（箱は動かさない）
      const p = this.renderer.toLogical(e.clientX, e.clientY);
      // §53 複数選択中にその一員を掴んだら、全員を同じだけ動かす
      if (this.multi?.includes(hit.id)) {
        const group = this.multi.map(id => { const m = nodeById(this.model, id); return { id, dx: p.x - m.x, dy: p.y - m.y }; });
        this.select({ kind: 'node', id: hit.id }, { keepMulti: true });
        this.drag = { mode: 'move', id: hit.id, dx: p.x - n.x, dy: p.y - n.y, moved: false, group };
        return;
      }
      this.select({ kind: 'node', id: hit.id });
      this.drag = { mode: 'move', id: hit.id, dx: p.x - n.x, dy: p.y - n.y, moved: false };
      return;
    }
    // flat 全レイヤ表示中のプレート（platform グループ）: クリックでそのレイヤ単層ページへ（編集モードでも）
    if (hit?.kind === 'group' && this.renderer.enterLayer && this.renderer.layerFilter == null
        && this.model.groups.find(g => g.id === hit.id)?.kind === 'platform') {
      this.select({ kind: 'group', id: hit.id });
      this.drag = { mode: 'platenav', groupId: hit.id, sx: e.clientX, sy: e.clientY };
      return;
    }
    if (hit) { this.select({ kind: hit.kind, id: hit.id }); return; }
    // §53 Shift＋空白ドラッグ＝範囲選択（素の空白ドラッグはこれまでどおりパン）
    if (e.shiftKey && this.renderer.world) {
      const p = this.renderer.toLogical(e.clientX, e.clientY);
      const rect = el('rect', { class: 'de-marquee', x: p.x, y: p.y, width: 0, height: 0 });
      this.renderer.world.appendChild(rect);
      this.drag = { mode: 'marquee', start: p, rect, add: [...(this.multi || (this.selection?.kind === 'node' ? [this.selection.id] : []))] };
      return;
    }
    this.select(null);
    this.drag = { mode: 'pan', start: { x: e.clientX, y: e.clientY }, view: this.renderer.getView() };
  }

  // ─── §40 ホバーの吹き出し ─────────────────────────────────────────────
  // 目的は「図を見て構造と機能を理解する」ことなので、説明は**箱にポインタを置けば読める**ように
  // する。右ペインを開いて読む流儀には ① 画面が狭くなる ② クリックという 1 動作が毎回増える、
  // という代償があり、40 箱を順に理解したいときはそれが 40 回分になる。
  //
  // 出すのは「その箱を**見ているだけでは分からないこと**」だけ:
  //   ・説明（`props.description`。正本はグラフ側のエンティティなので entityId を先に引く）
  //   ・ファイル／フォルダなら実体のパス（＝どこにあるか）
  // どちらも無い箱では**出さない**——名前だけの吹き出しは箱のラベルの重複＝ノイズで、
  // §39.5 で削った 3 つと同じ失敗になる。省略されたラベルの方は、renderer が truncate を
  // 検知したときに付ける `<title>`（`appendTitle`）が従来どおり受け持つ。
  //
  // ⚠ 説明そのものを `<title>` で出す案は採らなかった。出るまで約 1 秒かかり、様式も折返し幅も
  //   制御できず、端末によっては数秒で消える。箱を次々に見ていく読み方に耐えない。
  // ⚠ 3D（webgl）には hitTest が無いので吹き出しは出ない。見るための投影なので許容する。
  onHoverMove(e) {
    if (typeof this.renderer?.hitTest !== 'function') { this.hideTip(); return; }
    const hit = this.renderer.hitTest(e.clientX, e.clientY);
    const key = hit ? `${hit.kind}:${hit.id}` : '';
    this.tipPos = { x: e.clientX, y: e.clientY };
    if (key !== this.tipKey) {
      this.tipKey = key;
      this.hideTip({ keepKey: true });
      if (!key) return;
      const content = this.tipContentFor(hit);
      if (!content) return;
      this.tipTimer = setTimeout(() => this.showTip(content), TIP_DELAY_MS);
      return;
    }
    // 同じ相手の上を動いているだけ: 出ているなら位置だけ追う（出ていなければ待ち時間を継続）
    if (!this.tipEl.hidden) this.placeTip();
  }

  // ホバーされた相手から「吹き出しに出す内容」を組む。何も足せないなら null。
  tipContentFor(hit) {
    return hit ? this.describeTarget(hit.kind, hit.id) : null;
  }

  // §40 「この要素について、箱を見ているだけでは分からないこと」。
  // ホバーの吹き出し（PC）と下部の帯（スマホ・§40.6）が**同じ内容**を出すための 1 本。
  // 2 か所で別々に組むと、片方だけ直して食い違う。
  describeTarget(kind, id) {
    if (kind !== 'node' && kind !== 'group') return null;
    const obj = kind === 'node'
      ? nodeById(this.model, id)
      : this.model.groups.find(g => g.id === id);
    if (!obj || obj.__colMark) return null;
    // §72 出すのは「種別＋説明」だけ（2026-10-25 ユーザー決定）。パス・内訳・子の件数は右ペインで読む。
    // 説明が無くても種別は箱を見ても分からないことがあるので出し、「説明なし」と言う＝AI に頼む合図になる。
    // 説明の正本はグラフ側（§2）。図ローカルの props は上書きとして後ろに置く。
    const ent = obj.entityId ? entityById(this.project, obj.entityId) : null;
    const desc = (ent?.props?.description || obj.props?.description || '').trim();
    const name = String(obj.label ?? obj.name ?? obj.id ?? '').trim();
    return { name, kind: kind === 'group' ? '枠' : this.kindNameOf(obj), desc, id: obj.id };
  }

  // §72 箱の種別の名前。tagStyles（§65）の label が付いた tag を持てばそれ、無ければエンティティの種別
  kindNameOf(obj) {
    const ent = obj.entityId ? entityById(this.project, obj.entityId) : null;
    const table = tagStylesOf(this.project, this.model);
    if (table) {
      const tags = new Set([...(Array.isArray(obj.tags) ? obj.tags : []), ...(Array.isArray(ent?.tags) ? ent.tags : [])]);
      const hit = Object.keys(table).find(k => tags.has(k) && table[k]?.label);
      if (hit) return String(table[hit].label);
    }
    return kindLabelForNode(ent || obj);
  }

  // ─── §72 AI に箱の説明を頼む（依頼文をクリップボードへ。外部通信はしない） ───
  // 依頼文に入れるのは「AI が推定に使える手がかり」: 図名・箱名・種別・ソースの場所・前後の箱・掘り下げ先・今の説明。
  // 返し方は §11 の提案ファイル（set-props で description と descriptionSource:"ai"）。受け入れは PROPOSALS と apply で人が決める。
  // ─── §77 コメント（箱と線に自由なメモ）────────────────────────────
  // 図の JSON には入れない（生成図は再抽出で作り直されるため）。ブラウザ（localStorage）に下書きし、
  // File ▸ Send comments で送る（無ければコピー・§108）。読み戻しは File ▸ Open comments… か ?comments=。
  commentsKey() { return COMMENT_KEY + (this.project?.project?.id || 'default'); }
  commentsList() {
    const key = this.commentsKey();
    if (this._commentsFor !== key) {
      let doc = null;
      try { doc = JSON.parse(localStorage.getItem(key) || 'null'); } catch { doc = null; }
      this._comments = Array.isArray(doc?.comments) ? doc.comments : [];
      this._commentsFor = key;
    }
    return this._comments;
  }
  writeComments() {
    try { localStorage.setItem(this.commentsKey(), JSON.stringify({ comments: this.commentsList() })); } catch { /* プライベートモード等は黙って諦める */ }
  }
  // コメントの宛先は graph の id（箱は entityId・線は relationId）。同じ箱なら別の図からも同じコメントが見える
  commentTargetOf(kind, obj) { return kind === 'node' ? (obj.entityId || obj.id) : (obj.relationId || obj.id); }
  commentsFor(kind, target) { return this.commentsList().filter(c => c.kind === kind && c.target === target); }
  commentCount(kind, obj) {
    if (!obj || obj.__colMark) return 0;
    const t = this.commentTargetOf(kind, obj);
    return this.commentsList().filter(c => c.kind === kind && c.target === t && !c.resolved).length;
  }
  addComment(kind, obj, text) {
    const body = String(text || '').trim();
    if (!body) return null;
    const c = { id: `C-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, kind, target: this.commentTargetOf(kind, obj),
      diagram: this.model?.meta?.id, text: body, author: 'human', createdAt: new Date().toISOString(), resolved: false };
    this.commentsList().push(c);
    this.afterCommentsChanged();
    return c;
  }
  setCommentResolved(id, resolved) {
    const c = this.commentsList().find(x => x.id === id);
    if (!c) return;
    c.resolved = !!resolved;
    this.afterCommentsChanged();
  }
  deleteComment(id) {
    const list = this.commentsList();
    const i = list.findIndex(x => x.id === id);
    if (i < 0) return;
    list.splice(i, 1);
    this.afterCommentsChanged();
  }
  afterCommentsChanged() {
    this.writeComments();
    this.renderer?.update?.(this.model);
    this.renderInspector();
  }
  // 右ペインのコメント欄（箱・線を選んだとき。読み取りモードでも書ける＝図は変えないため）
  renderComments(box, kind, obj) {
    const list = this.commentsFor(kind, this.commentTargetOf(kind, obj));
    const open = list.filter(c => !c.resolved);
    const wrap = document.createElement('div'); wrap.className = 'de-comments'; wrap.dataset.role = 'comments';
    const head = document.createElement('div'); head.className = 'de-comments-head';
    head.textContent = `コメント / Comments（${open.length}）`;
    wrap.appendChild(head);
    for (const c of list) {
      const row = document.createElement('div'); row.className = 'de-comment' + (c.resolved ? ' de-comment-done' : ''); row.dataset.comment = c.id;
      const t = document.createElement('div'); t.className = 'de-comment-text de-selectable'; t.textContent = c.text;   // textContent のみ（§12.4）
      const meta = document.createElement('div'); meta.className = 'de-comment-meta';
      const when = String(c.createdAt || '').slice(0, 16).replace('T', ' ');
      meta.append(`${when}${c.author && c.author !== 'human' ? ` · ${c.author}` : ''} · `);
      const done = this.btn(c.resolved ? '戻す' : '済にする', () => this.setCommentResolved(c.id, !c.resolved));
      done.classList.add('de-btn-mini'); done.dataset.role = 'comment-resolve';
      const del = this.btn('✕', () => this.deleteComment(c.id));
      del.classList.add('de-btn-mini'); del.dataset.role = 'comment-delete'; del.title = 'このコメントを消す';
      meta.append(done, del);
      row.append(t, meta);
      wrap.appendChild(row);
    }
    const ta = document.createElement('textarea'); ta.className = 'de-comment-input'; ta.rows = 2;
    ta.placeholder = 'コメントを書く…（Ctrl+Enter で追加）'; ta.dataset.role = 'comment-input';
    const add = () => { if (this.addComment(kind, obj, ta.value)) this.setStatus('コメントを追加しました（ブラウザに保存・File ▸ Send comments で送る）'); };
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); add(); } e.stopPropagation(); });
    const acts = document.createElement('div'); acts.className = 'de-comment-acts';
    const addB = this.btn('追加', add); addB.classList.add('de-btn-mini'); addB.dataset.role = 'comment-add';
    acts.appendChild(addB);
    if (open.length) {
      const ask = this.btn('🤖 コメントを AI に頼む', () => this.copyCommentRequest(open, kind === 'node' ? 'この箱' : 'この線'));
      ask.classList.add('de-btn-mini'); ask.dataset.role = 'comment-ask';
      acts.appendChild(ask);
    }
    wrap.append(ta, acts);
    box.appendChild(wrap);
  }
  // この図に出ている箱・線への、済でないコメント
  openCommentsInView() {
    const nodes = new Set(this.model.nodes.map(n => this.commentTargetOf('node', n)));
    const edges = new Set(this.model.edges.map(e => this.commentTargetOf('edge', e)));
    return this.commentsList().filter(c => !c.resolved && (c.kind === 'node' ? nodes.has(c.target) : edges.has(c.target)));
  }
  commentRequestText(comments) {
    const proj = this.project.project || {};
    const d = this.model.meta || {};
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const labelOf = ref => { const m = nodeById(this.model, String(ref).split(':')[0]); return m ? String(m.label || m.entityId || m.id).replace(/\s*\n\s*/g, ' ') : String(ref); };
    const groups = new Map();
    for (const c of comments) { const k = `${c.kind}\u0000${c.target}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
    const sections = [...groups.values()].map(cs => {
      const { kind, target } = cs[0];
      let lines;
      if (kind === 'node') {
        const n = this.model.nodes.find(x => this.commentTargetOf('node', x) === target);
        lines = n ? this.describeRequestSection(n).split('\n') : [`### ${target}`, `- target: \`${target}\``];
      } else {
        const e = this.model.edges.find(x => this.commentTargetOf('edge', x) === target);
        lines = e ? [`### 線: ${labelOf(e.from)} → ${labelOf(e.to)}`, `- target: \`${target}\`（線）`, `- 種類: ${e.rel || '—'}${e.label ? `・ラベル「${e.label}」` : ''}`]
          : [`### 線 ${target}`, `- target: \`${target}\`（線）`];
      }
      lines.push('- コメント:');
      for (const c of cs) lines.push(`  - [${c.id}] ${String(c.text).replace(/\s*\n\s*/g, ' ')}`);
      return lines.join('\n');
    });
    return [
      '# 図へのコメントに答えてください（図ツールからの依頼）',
      '',
      `- プロジェクト: ${proj.title || proj.id || ''}（\`${proj.id || ''}\`）`,
      `- 図: ${d.title || d.id}（\`${d.id}\`）`,
      `- コメント: ${comments.length} 件`,
      '',
      '## コメントの付いた箱・線',
      '',
      sections.join('\n\n'),
      '',
      '## やってほしいこと',
      '',
      '- コメントを 1 件ずつ読み、答える。ソースと前後の箱を読んでから答える',
      '- 図や説明を直すべきものは、提案ファイルの op で返す。提案の `comments` に、答えたコメントの id を書く',
      '- 直さなくてよいもの・質問への答えは、返答の本文に id ごとに書く',
      '',
      '## 返し方',
      '',
      `直すものがあれば、次の形の提案ファイルを 1 つ返す（\`${proj.id || 'project'}.proposals.json\`）。`,
      '',
      '```json',
      JSON.stringify({ proposals: [{ id: `P-cmt-${d.id}-${today}`, author: 'ai', createdAt: '<ISO 日時>', title: `コメントへの対応（${d.title || d.id}）`,
        intent: '<何を直すか>', rationale: '<読んだファイル・行と根拠>', comments: ['<C-…>'],
        ops: [{ op: 'set-props', kind: 'node', target: '<target>', props: { description: '<1〜2 文>', descriptionSource: 'ai' } }] }] }, null, 2),
      '```',
      '',
      '受け取った側は File ▸ Open proposals… で読み、✓ / ✗ を付ける。答えが済んだコメントは右ペインで「済にする」（GRAPH_CONTRACT §77）。',
    ].join('\n');
  }
  async copyCommentRequest(comments, what) {
    if (!comments.length) { this.setStatus('AI に頼むコメントがありません（済でないコメントが 0 件）'); return null; }
    return this.copyOrDownload(this.commentRequestText(comments), `${this.model.meta.id}.comments.md`,
      `${what}のコメント ${comments.length} 件の依頼をコピーしました（AI に貼ると、答えと提案ファイルで返ってきます）`);
  }
  exportComments() {
    const id = this.project?.project?.id || 'project';
    const list = this.commentsList();
    if (!list.length) { this.setStatus('書き出すコメントがありません'); return; }
    this.deliverReply(JSON.stringify({ comments: list }, null, 2), `${id}.comments.json`, 'comments', `コメント ${list.length} 件`);
  }

  // §108 回答（判定・コメント）の渡し方。ダウンロード→添付はやめた。
  // 配信側が window.lifeReply（send(text, { kind, filename }) → Promise）を差し込んでいればそれで送る。
  // 無い・失敗したときはクリップボードへコピー（コピーも出来なければ全文を選べる窓。そこから保存もできる）
  async deliverReply(text, filename, kind, what) {
    const hook = typeof window !== 'undefined' ? window.lifeReply : null;
    if (hook && typeof hook.send === 'function') {
      try {
        await hook.send(text, { kind, filename });
        this.setStatus(`${what}を送りました（AI が読みに行きます）`);
        return 'sent';
      } catch (e) {
        this.setStatus(`送れませんでした（${e?.message || e}）。コピーに切り替えます`, true);
      }
    }
    await this.copyOrDownload(text, filename, `${what}をコピーしました（AI に貼ってください）`);
    return 'copied';
  }
  openCommentsFile() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json';
    input.dataset.role = 'open-comments';
    input.addEventListener('change', () => {
      const f = input.files[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => this.loadComments(f.name, r.result);
      r.readAsText(f);
    });
    input.click();
  }
  // 読んだコメントはブラウザの下書きへ混ぜる（同じ id は読んだ側が勝つ）。プロジェクトには触らない
  loadComments(fileName, textOrObj) {
    let raw;
    try { raw = typeof textOrObj === 'string' ? JSON.parse(textOrObj) : textOrObj; }
    catch (err) { this.setStatus(`コメントの JSON 構文エラー: ${err.message}`, true); return false; }
    if (!raw || !Array.isArray(raw.comments)) { this.setStatus('コメントファイルに comments[] がありません', true); return false; }
    const list = this.commentsList();
    const byId = new Map(list.map((c, i) => [c.id, i]));
    let n = 0;
    for (const c of raw.comments) {
      if (!c || typeof c.id !== 'string' || (c.kind !== 'node' && c.kind !== 'edge') || typeof c.target !== 'string' || typeof c.text !== 'string') continue;
      const clean = { id: c.id, kind: c.kind, target: c.target, diagram: c.diagram, text: c.text, author: c.author || 'human', createdAt: c.createdAt, resolved: !!c.resolved };
      if (byId.has(c.id)) list[byId.get(c.id)] = clean; else { byId.set(c.id, list.length); list.push(clean); }
      n++;
    }
    this.afterCommentsChanged();
    this.setStatus(`${fileName || 'comments.json'}: コメント ${n} 件を読み込みました（プロジェクトは変更していません）`);
    return true;
  }
  // ?comments=<相対パス>（同一オリジンだけ。§73 と同じ）
  async loadCommentsFromUrl(url) {
    let abs;
    try { abs = new URL(url, location.href); } catch { this.setStatus(`?comments= の URL が読めません: ${url}`, true); return false; }
    if (abs.origin !== location.origin) { this.setStatus('?comments= は同じサイトのファイルだけ読めます', true); return false; }
    let text;
    try {
      const res = await fetch(abs.href, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      text = await res.text();
    } catch (e) { this.setStatus(`?comments= の読み込みに失敗: ${url}（${e?.message || e}）`, true); return false; }
    return this.loadComments(decodeURIComponent(abs.pathname.split('/').pop() || 'comments.json'), text);
  }

  describeRequestSection(n) {
    const ent = n.entityId ? entityById(this.project, n.entityId) : null;
    const props = { ...(n.props || {}), ...(ent?.props || {}) };
    const target = n.entityId || n.id;
    const labelOf = ref => { const m = nodeById(this.model, String(ref).split(':')[0]); return m ? String(m.label || m.entityId || m.id).replace(/\s*\n\s*/g, " ") : String(ref); };
    const ins = [], outs = [];
    for (const e of this.model.edges) {
      if (e.__derived) continue;
      const f = String(e.from).split(':')[0], t = String(e.to).split(':')[0];
      if (t === n.id && f !== n.id) ins.push(labelOf(f) + (e.label ? `（${e.label}）` : ''));
      if (f === n.id && t !== n.id) outs.push(labelOf(t) + (e.label ? `（${e.label}）` : ''));
    }
    const link = n.link ? this.project.diagrams.find(d => d.meta.id === n.link) : null;
    const lines = [`### ${String(n.label || target).replace(/\n/g, ' ')}${n.sublabel ? `（${n.sublabel}）` : ''}`, `- target: \`${target}\``, `- 種別: ${this.kindNameOf(n)}`];
    const tags = [...new Set([...(n.tags || []), ...(ent?.tags || [])])];
    if (tags.length) lines.push(`- tag: ${tags.join(', ')}`);
    if (props.path) lines.push(`- ソース: \`${props.path}${props.line ? ':' + props.line : ''}\``);
    if (ins.length) lines.push(`- 前の箱（入ってくる線）: ${ins.join('、')}`);
    if (outs.length) lines.push(`- 次の箱（出ていく線）: ${outs.join('、')}`);
    if (link) lines.push(`- 掘り下げ先の図: ${link.meta.title || link.meta.id}（\`${link.meta.id}\`）`);
    lines.push(`- 今の説明: ${props.description ? `${props.description}（${props.descriptionSource || '来歴なし'}）` : 'なし'}`);
    return lines.join('\n');
  }

  describeRequestText(nodes) {
    const proj = this.project.project || {};
    const d = this.model.meta || {};
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return [
      '# 箱の説明を書いてください（図ツールからの依頼）',
      '',
      `- プロジェクト: ${proj.title || proj.id || ''}（\`${proj.id || ''}\`）`,
      `- 図: ${d.title || d.id}（\`${d.id}\`）`,
      `- 箱: ${nodes.length} 件`,
      '',
      '## 対象の箱',
      '',
      nodes.map(n => this.describeRequestSection(n)).join('\n\n'),
      '',
      '## やってほしいこと',
      '',
      '- それぞれの箱が「何をするか」を 1〜2 文で書く。ソースと前後の箱・掘り下げ先から、物理的な意味（何を計算し、何を受け取り、何を渡すか）を推定する',
      '- 推定にすぎないときは rationale にそう書く。読んだファイルと行も rationale に書く',
      '- 今の説明が人の書いたもの（human）なら上書きしない',
      '',
      '## 返し方',
      '',
      `次の形の提案ファイルを 1 つ返す（\`${proj.id || 'project'}.proposals.json\`）。箱 1 つにつき op を 1 つ。`,
      '',
      '```json',
      JSON.stringify({ proposals: [{ id: `P-desc-${d.id}-${today}`, author: 'ai', createdAt: '<ISO 日時>', title: `箱の説明（${d.title || d.id}）`,
        intent: '説明の無い箱に説明を足す', rationale: '<読んだファイル・行と推定の根拠>',
        ops: [{ op: 'set-props', kind: 'node', target: '<target>', props: { description: '<1〜2 文>', descriptionSource: 'ai' } }] }] }, null, 2),
      '```',
      '',
      '受け取った側は File ▸ Open proposals… で読み、箱ごとに ✓ / ✗ を付ける（GRAPH_CONTRACT §11・§72）。',
    ].join('\n');
  }

  async copyDescribeRequest(nodes, what) {
    if (!nodes.length) { this.setStatus('説明を頼む箱がありません（この図の箱にはすべて説明があります）'); return null; }
    return this.copyOrDownload(this.describeRequestText(nodes), `${this.model.meta.id}.describe.md`,
      `${what}の説明の依頼をコピーしました（AI に貼ると、提案ファイルで返ってきます）`);
  }

  // この図で説明の無い箱（派生の印・人の説明・説明がある箱は除く。AI の説明で要再確認のものは含める）
  undescribedNodes() {
    return this.model.nodes.filter(n => {
      if (n.__colMark || n.__derived && !n.entityId) return false;
      const ent = n.entityId ? entityById(this.project, n.entityId) : null;
      const p = ent?.props || n.props || {};
      return !String(p.description || '').trim() || (p.descriptionSource === 'ai' && p.descriptionStale);
    });
  }

  showTip(content) {
    this.tipTimer = null;
    const t = this.tipEl;
    t.textContent = '';
    t.dataset.for = content.id;
    const head = document.createElement('div'); head.className = 'de-tip-head';
    head.textContent = content.kind;
    t.appendChild(head);
    const d = document.createElement('div'); d.className = 'de-tip-desc';
    if (!content.desc) d.classList.add('de-tip-none');
    d.textContent = content.desc || '説明なし';
    t.appendChild(d);
    t.hidden = false;
    this.placeTip();
  }

  // ポインタの右下に置き、はみ出すなら左／上へ折り返す。viewport 基準の座標で決めるので
  // ペインの開閉やスクロールでずれない。
  placeTip() {
    const t = this.tipEl, p = this.tipPos;
    if (!p || t.hidden) return;
    const vr = this.viewport.getBoundingClientRect();
    const tw = t.offsetWidth, th = t.offsetHeight;
    let x = p.x - vr.left + TIP_GAP;
    let y = p.y - vr.top + TIP_GAP;
    if (x + tw > vr.width - 4) x = Math.max(4, p.x - vr.left - TIP_GAP - tw);
    if (y + th > vr.height - 4) y = Math.max(4, p.y - vr.top - TIP_GAP - th);
    t.style.left = `${Math.round(x)}px`;
    t.style.top = `${Math.round(y)}px`;
  }

  hideTip(opts = {}) {
    if (this.tipTimer) { clearTimeout(this.tipTimer); this.tipTimer = null; }
    if (this.tipEl) { this.tipEl.hidden = true; delete this.tipEl.dataset.for; }
    if (!opts.keepKey) this.tipKey = '';
  }

  // ─── §40.6 スマホ: 選んだものの説明を画面下部の帯に出す ───────────────
  // ホバーという状態がタッチには無いので、**既にしているタップ**に説明を乗せる。
  // ボタンやモードは増やさない（増やすと「読むために覚えること」が増える）。
  //
  // 出し先を吹き出しではなく**下部の帯**にした理由（実測 390x844）:
  //   ・触った点＝指の下なので、その場に出すと**自分の指で隠れる**
  //   ・390px では吹き出しが隣の箱を覆い、読む位置がタップごとに飛ぶ。帯は**常に同じ場所**
  //   ・幅 390px を丸ごと使えるので、折り返しても読める
  // 出すかどうかは CSS 側（`(max-width: 720px), (hover: none)`）が決める＝
  // 「ホバーできる端末には出さない」を環境の宣言で判定し、JS で端末を当てにいかない。
  //
  // ⚠ 撤去前の実測: スマホで箱をタップしても**説明はどこにも出なかった**。右ペインは既定で
  //   畳まれており（display:none）、開くと画面の 82% を覆う固定オーバーレイになる。
  //   つまりスマホは PC より 1 手多く、しかも図がほぼ見えない状態だった。
  refreshInfoBar() {
    const bar = this.infoBar;
    if (!bar) return;
    const sel = this.selection;
    const c = sel ? this.describeTarget(sel.kind, sel.id) : null;
    if (!c) { bar.dataset.shown = '0'; bar.textContent = ''; return; }
    bar.textContent = '';
    const body = document.createElement('div'); body.className = 'de-infobar-body';
    const head = document.createElement('div'); head.className = 'de-infobar-head';
    head.textContent = c.name ? `${c.name} · ${c.kind}` : c.kind;
    body.appendChild(head);
    const d = document.createElement('div'); d.className = 'de-infobar-desc';
    d.textContent = c.desc || '説明なし';
    body.appendChild(d);
    bar.appendChild(body);
    // ✕ は**選択そのものを外す**（帯だけ閉じると、選ばれているのに何も出ていない状態になる）。
    // 図が混んでいると「空きスペースをタップして外す」が難しいので、出口を 1 つ置く。
    const x = document.createElement('button');
    x.className = 'de-infobar-x'; x.type = 'button'; x.textContent = '×';
    x.title = '選択を外す'; x.setAttribute('aria-label', '選択を外す');
    x.addEventListener('click', () => this.select(null));
    bar.appendChild(x);
    bar.dataset.shown = '1';
    this.keepSelectionAboveInfoBar();
  }

  // 帯が出ると viewport がその分だけ縮むので、**いま選んだ箱が帯の下に入る**ことがある。
  // 画面下端は親指が一番届く場所なので、これは稀なケースではなく**よく起きる**。
  // 隠れた分だけ図を上げる（Fit し直すと全体の見え方が変わってしまうので、必要な分だけ動かす）。
  keepSelectionAboveInfoBar() {
    const sel = this.selection;
    if (!sel || this.infoBar?.dataset.shown !== '1') return;
    if (!this.renderer?.getView || !this.renderer?.setView) return;
    // 帯を出した直後はまだレイアウトが確定していないので、1 フレーム待って実寸で測る
    requestAnimationFrame(() => {
      if (this.selection !== sel || this.infoBar?.dataset.shown !== '1') return;
      let el = null;
      for (const g of this.viewport.querySelectorAll(`[data-kind="${sel.kind}"]`)) {
        if (g.dataset.id === sel.id) { el = g; break; }
      }
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vp = this.viewport.getBoundingClientRect();
      const over = r.bottom - (vp.bottom - 8);
      if (over <= 0) return;
      const v = this.renderer.getView();
      this.renderer.setView({ ...v, y: v.y - over });
    });
  }

  onPointerMove(e) {
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // §40 ドラッグ・ピンチ中は出さない（図が動いている間に追従させても読めない）。
    // タッチはホバーという状態が無いので対象外＝そちらは従来どおりタップして右ペインで読む。
    if (this.drag || this.pinch || e.pointerType === 'touch') this.hideTip();
    else this.onHoverMove(e);
    if (this.pinch && this.pointers.size >= 2 && this.renderer.setView) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinch.dist > 0 && dist > 0) {
        const v = this.renderer.getView();
        const k = Math.min(4, Math.max(0.1, v.k * (dist / this.pinch.dist)));
        const r = this.viewport.getBoundingClientRect();
        const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
        this.renderer.setView({ k, x: mx - (mx - v.x) * (k / v.k), y: my - (my - v.y) * (k / v.k) });
      }
      this.pinch.dist = dist;
      return;
    }
    if (!this.drag) return;
    if (this.drag.mode === 'pan') {
      this.renderer.setView({
        x: this.drag.view.x + (e.clientX - this.drag.start.x),
        y: this.drag.view.y + (e.clientY - this.drag.start.y),
      });
      return;
    }
    if (this.drag.mode === 'erase') { this.eraseAt(e.clientX, e.clientY); return; }
    if (this.drag.mode === 'pen') {
      const p = this.renderer.toLogical(e.clientX, e.clientY), d = this.drag, q = d.pts[d.pts.length - 1];
      if (Math.hypot(p.x - q[0], p.y - q[1]) >= 2) d.pts.push([p.x, p.y]);
      d.path.setAttribute('d', this.penPoints(d.pts).map((t, i) => `${i ? 'L' : 'M'}${t[0].toFixed(1)},${t[1].toFixed(1)}`).join(' '));
      return;
    }
    if (this.drag.mode === 'segment') {
      const p = this.renderer.toLogical(e.clientX, e.clientY);
      const d = this.drag, g = this.model.meta.grid;
      const v = snap(d.axis === 'y' ? p.y : p.x, g);
      for (const i of d.idx) d.edge.waypoints[i][d.axis] = v;
      d.moved = true;
      this.renderer.update(this.model);
      this.drawWaypointHandles();
      return;
    }
    if (this.drag.mode === 'waypoint') {
      const p = this.renderer.toLogical(e.clientX, e.clientY);
      const g = this.model.meta.grid;
      this.drag.edge.waypoints[this.drag.idx] = { x: snap(p.x, g), y: snap(p.y, g) };
      this.drag.moved = true;
      this.renderer.update(this.model);
      this.drawWaypointHandles();
      return;
    }
    if (this.drag.mode === 'move' || this.drag.mode === 'resize') this.body?.classList.add('de-moving');   // §94 動かす間だけ方眼
    if (this.drag.mode === 'move') {
      const n = nodeById(this.model, this.drag.id);
      const p = this.renderer.toLogical(e.clientX, e.clientY);
      const g = this.model.meta.grid;
      if (this.drag.group) {
        for (const m of this.drag.group) { const mn = nodeById(this.model, m.id); if (mn) { mn.x = snap(p.x - m.dx, g); mn.y = snap(p.y - m.dy, g); } }
      } else {
        n.x = snap(p.x - this.drag.dx, g);
        n.y = snap(p.y - this.drag.dy, g);
      }
      this.drag.moved = true;
      this.renderer.update(this.model);
      return;
    }
    if (this.drag.mode === 'resize') { this.resizeTo(e); return; }
    if (this.drag.mode === 'armpick') {
      if (Math.hypot(e.clientX - this.drag.sx, e.clientY - this.drag.sy) < 5) return;
      // §56 コネクタを選んでいても、箱をドラッグしたら移動（線の元にはしない）
      const n = nodeById(this.model, this.drag.id);
      const p0 = this.renderer.toLogical(this.drag.sx, this.drag.sy);
      this.select({ kind: 'node', id: n.id });
      this.drag = { mode: 'move', id: n.id, dx: p0.x - n.x, dy: p0.y - n.y, moved: false };
      return this.onPointerMove(e);
    }
    if (this.drag.mode === 'marquee') {
      const p = this.renderer.toLogical(e.clientX, e.clientY), a = this.drag.start;
      const x = Math.min(a.x, p.x), y = Math.min(a.y, p.y), w = Math.abs(p.x - a.x), h = Math.abs(p.y - a.y);
      Object.entries({ x, y, width: w, height: h }).forEach(([k, v]) => this.drag.rect.setAttribute(k, v));
      this.drag.box = { x, y, w, h };
      return;
    }
    if (this.drag.mode === 'connect') {
      const p = this.renderer.toLogical(e.clientX, e.clientY);
      const a = this.drag.fromPoint;
      this.ghost.setAttribute('d', `M${a.x},${a.y} L${p.x},${p.y}`);
      const hit = this.renderer.hitTest(e.clientX, e.clientY);
      this.setStatus(hit?.kind === 'port' ? `→ ${hit.id}:${hit.portId} に接続` : (hit?.kind === 'node' || hit?.kind === 'link') ? `→ ${hit.id} に接続` : '結線中… (ポートかノードへドロップ)');
    }
  }

  onPointerUp(e) {
    this.pointers.delete(e.pointerId);
    this.body?.classList.remove('de-moving');
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      return;
    }
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.mode === 'pen') { d.path.remove(); this.addInk(this.penPoints(d.pts)); return; }
    if (d.mode === 'erase') { if (d.n) this.commit(); return; }
    if (d.mode === 'platenav') {
      // ほぼ無移動ならプレート→単層ページ遷移（ドラッグだったら何もしない）
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 5) this.renderer.enterLayer(d.groupId);
      return;
    }
    if (d.mode === 'pan' && d.sx !== undefined) {
      // クリック（ほぼ無移動）: view モード / iso でのノード遷移
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 5 && this.renderer.hitTest) {
        const hit = this.renderer.hitTest(e.clientX, e.clientY);
        if (hit?.kind === 'expander') {
          this.toggleExpanded(hit.id);       // view モード/iso でも段階展開はできる（§7.3）
        } else if (hit?.kind === 'link') {
          this.activateNode(nodeById(this.model, hit.id));   // ↗ バッジは常に遷移
        } else if (hit?.kind === 'node') {
          const n = nodeById(this.model, hit.id);
          if (!this.editable || e.altKey) this.activateNode(n);
        } else if (hit?.kind === 'group' && this.renderer.enterLayer
                   && this.model.groups.find(g => g.id === hit.id)?.kind === 'platform') {
          // flat 全レイヤ表示中: プレート（platform グループ）クリックでそのレイヤ単層ページへ
          // （§7.4 の container グループは枠であってプレートではない＝レイヤ遷移させない）
          this.renderer.enterLayer(hit.id);
        }
      }
      return;
    }
    if (d.mode === 'move' && d.moved) {
      for (const id of d.group ? d.group.map(m => m.id) : [d.id]) this.markHandPlaced(nodeById(this.model, id));
      this.commit();
    }
    if (d.mode === 'armpick') { this.edgeClick({ clientX: d.sx, clientY: d.sy }); return; }   // §56 動かさずに離した＝クリック
    if (d.mode === 'resize' && d.moved) { this.markHandPlaced(nodeById(this.model, d.id)); this.commit(); this.renderInspector(); }
    if (d.mode === 'marquee') {
      d.rect.remove();
      const b = d.box;
      if (b && (b.w > 3 || b.h > 3)) {
        const inside = this.model.nodes.filter(n => n.x >= b.x && n.y >= b.y && n.x + n.w <= b.x + b.w && n.y + n.h <= b.y + b.h).map(n => n.id);
        this.setMulti([...new Set([...d.add, ...inside])]);
      }
      return;
    }
    if (d.mode === 'segment') {
      if (d.moved) { this.commit(); this.setStatus('線を平行移動しました（Shift＋ドラッグで折れ点を足す）'); }
      else { this.restoreWaypoints(d.edge, d.before); this.drawWaypointHandles(); }
    }
    if (d.mode === 'waypoint') {
      // 動かしていない場合は DOM を作り直さない（作り直すとブラウザが dblclick を合成しない）
      if (d.moved) { this.commit(); this.setStatus('経由点を更新（ダブルクリックで削除）'); }
      else if (d.inserted) this.restoreWaypoints(d.edge, d.before);
    }
    if (d.mode === 'connect' && d.shiftClick && Math.hypot(e.clientX - d.shiftClick.x, e.clientY - d.shiftClick.y) < 5) {
      // §53 Shift＋クリック（動かさずに離した）＝複数選択に足す・外す。Shift＋ドラッグは従来どおり線
      this.ghost?.remove(); this.ghost = null;
      this.toggleMulti(d.from);
      return;
    }
    if (d.mode === 'connect') {
      this.ghost?.remove(); this.ghost = null;
      const hit = this.renderer.hitTest(e.clientX, e.clientY);
      const to = hit?.kind === 'port' ? `${hit.id}:${hit.portId}` : (hit?.kind === 'node' || hit?.kind === 'link') ? hit.id : null;   // バッジへのドロップもノードへの結線
      if (to && to.split(':')[0] !== d.from.split(':')[0]) {
        const id = this.addEdge(d.from, to, d.preset || 'flow');
        this.setStatus(`エッジ ${id} を作成（線の種類は右の Inspector の preset で変えられる）`);
      } else {
        this.renderer.update(this.model);
        this.setStatus(to ? '同一ノードへは結線できません' : '');
      }
    }
  }

  onDblClick(e) {
    // G17: ダブルクリックは**掘る**が既定。読むために使う操作なので、ロック中（既定）は
    // ここがドリルダウンになる。ロックを外したときだけ、従来どおりラベルの直接編集になる。
    // 報告:「ダブルクリックで下の階層に行けると思った。それが最もよく使う」
    if (!this.canEditGeometry) {
      // ⚠ 2 つ落とし穴がある。
      //  ① hitTest は flat レンダラにしか無い（iso / 3D は閲覧専用）。要約図は既定が 2.5D なので、
      //     hitTest 経由にすると**掘りたい図でだけ効かない**。
      //  ② e.target も使えない。viewport が pointerdown で setPointerCapture する（パン用）ため、
      //     dblclick は viewport の DIV へ retarget される（実測: e.target.tagName === 'DIV'）。
      //  座標から引けばどちらも回避でき、どのレンダラでも同じ 1 本で拾える。
      const at = document.elementFromPoint(e.clientX, e.clientY);
      const g = at?.closest?.('g[data-kind="node"]');
      const node = g ? nodeById(this.model, g.dataset.id) : null;
      if (!node) return;
      if (node.link) { this.goToDiagram(node.link); return; }
      // 掘り先が無くても、開ける実体（コード・抜粋・href）があればダブルクリックで開く（「開く」・O キーと同じ）。
      // 最後の箱だけ右ペインの「開く」を押す、という段差をなくす（2026-10-25 ユーザー指摘）
      if (openTargetOf(this.project, node)) {
        if (this.selection?.kind !== 'node' || this.selection.id !== node.id) this.select({ kind: 'node', id: node.id });
        this.openSelectedNode();
        return;
      }
      const gid = node.entityId || node.id;
      this.setStatus(`${gid} には掘れる中身がありません（子を持つ箱には ↗ が付きます）`, true);
      return;
    }
    // waypoint ハンドルのダブルクリック → 経由点削除
    const wh = this.hitWaypointHandle(e.clientX, e.clientY);
    if (wh?.type === 'wp') {
      const edge = this.wpHandles.edge;
      edge.waypoints.splice(wh.idx, 1);
      if (!edge.waypoints.length) delete edge.waypoints;
      this.commit();
      return;
    }
    const hit = this.renderer.hitTest(e.clientX, e.clientY);
    if (hit?.kind === 'node') this.inlineEdit(nodeById(this.model, hit.id));
    if (hit?.kind === 'edge') {
      const edge = this.model.edges.find(x => x.id === hit.id);
      let label = null;
      try { label = prompt('Connector label', edge.label || ''); } catch {
        this.setStatus('この環境ではダイアログを使えません。ラベルはインスペクタで編集してください', true);
      }
      if (label !== null) { edge.label = label; this.commit(); }
    }
  }

  // §59 箱に直接書く。箱と同じ位置・大きさの透明な textarea を重ね、元の文字は隠す（枠も背景も出さない）。
  // Enter で確定・Shift+Enter で改行・Esc で取り消し・外をクリックで確定。日本語の変換中の Enter は確定に使わない。
  // initial を渡すと、その文字で書き始める（箱を選んでそのまま打ったとき）
  inlineEdit(node, initial = null) {
    if (!node) return;
    this.viewport.querySelector('.de-inline-edit')?.remove();
    const v = this.renderer.getView();
    const dy = this.renderer.dyOf?.(node.layer) || 0;
    const g = this.renderer.world?.querySelector?.(`g[data-kind="node"][data-id="${CSS.escape(node.id)}"]`);
    const texts = g ? [...g.querySelectorAll('text')] : [];
    const fs = (node.style?.fontSize || parseFloat(texts[0] ? getComputedStyle(texts[0]).fontSize : '') || 15) * v.k;
    const ta = document.createElement('textarea');
    ta.className = 'de-inline-edit';
    ta.rows = 1; ta.spellcheck = false;
    ta.value = initial ?? (node.label || '');
    const W = node.w * v.k, H = node.h * v.k;
    Object.assign(ta.style, {
      left: `${v.x + node.x * v.k}px`, top: `${v.y + (node.y + dy) * v.k}px`, width: `${W}px`, height: `${H}px`,
      fontSize: `${fs}px`, lineHeight: `${fs * 1.25}px`,
    });
    if (node.style?.bold) ta.style.fontWeight = '700';
    if (node.style?.textColor) ta.style.color = node.style.textColor;
    const center = () => {   // 縦も真ん中に（textarea は縦中央に寄せられないので上の余白で合わせる）
      const lines = Math.max(1, ta.value.split('\n').length);
      ta.style.paddingTop = `${Math.max(0, (H - lines * fs * 1.25) / 2)}px`;
    };
    center();
    for (const t of texts) t.style.visibility = 'hidden';
    this.viewport.appendChild(ta);
    ta.focus();
    if (initial === null) ta.select(); else ta.setSelectionRange(ta.value.length, ta.value.length);
    let finished = false;
    const done = ok => {
      if (finished) return; finished = true;
      ta.remove();
      for (const t of texts) t.style.visibility = '';
      if (ok && ta.value !== (node.label || '')) { node.label = ta.value; ownField(node, 'label'); this.markHandPlaced(node); this.commit(); }
      this.viewport.focus?.({ preventScroll: true });
    };
    ta.addEventListener('input', center);
    ta.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.isComposing || ev.keyCode === 229) return;   // 変換中（IME）の Enter / Esc は変換のためのもの
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); done(true); }
      if (ev.key === 'Escape') { ev.preventDefault(); done(false); }
    });
    ta.addEventListener('blur', () => done(true));
    this.inlineEditor = ta;
  }

  // §59 箱を 1 つ選んで文字キーを打ったら、そのまま箱に書き始める（PowerPoint と同じ）。描く図・錠を外した 2D だけ
  canTypeInto() {
    if (!this.canEditGeometry || !this.canEditContent || this.model?.select || this.root.querySelector('.de-modal-overlay')) return null;
    if (this.selection?.kind !== 'node' || this.multi?.length > 1) return null;
    const n = nodeById(this.model, this.selection.id);
    return n && !n.__derived ? n : null;
  }

  // ─── モデル操作 ───
  // §157 ペンを使う・やめる（パレットのボタンと Esc）
  setPen(on) {
    this.disarm();
    if (on && !this.canEditGeometry) { this.setStatus('ロック中は描けません（L キーまたは錠アイコンで解除）', true); return; }
    this.armedType = on ? 'ink' : null;
    this.paletteRoot?.querySelector('[data-role="pen"]')?.classList.toggle('armed', !!on);
    this.penBtn?.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.body?.classList.toggle('de-pen-on', !!on);
    this.setStatus(on ? 'ペン: キャンバスに描けます（もう一度押すか Esc でやめる）' : '');
    this.memoSync?.();
  }
  // §162 ペンの種類で点の並びを決める。直線は始点と終点、矢印はそれに矢じり（ひと筆で戻る 5 点）。形は ink のまま
  penPoints(pts) {
    if (this.penShape === 'free' || !pts || pts.length < 2) return pts;
    const a = pts[0], b = pts[pts.length - 1];
    if (this.penShape === 'line') return [a, b];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 4) return [a, b];
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, h = Math.min(16, L / 2), w = h * 0.5;
    const bx = b[0] - ux * h, by = b[1] - uy * h;
    return [a, b, [bx - uy * w, by + ux * w], b, [bx + uy * w, by - ux * w]];
  }
  // §157 手描きの線を 1 本の箱（type: ink）にする。点は箱の左上からの座標。inkSize は描いたときの箱の大きさ
  addInk(pts) {
    if (!pts || pts.length < 2) return null;
    const PAD = 4;
    const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
    const x = Math.floor(Math.min(...xs) - PAD), y = Math.floor(Math.min(...ys) - PAD);
    const w = Math.max(8, Math.ceil(Math.max(...xs) + PAD - x)), h = Math.max(8, Math.ceil(Math.max(...ys) + PAD - y));
    const id = freshId(this.model, 'ink');
    const node = { id, type: 'ink', label: '', x, y, w, h, inkSize: [w, h], points: pts.map(q => [Math.round((q[0] - x) * 10) / 10, Math.round((q[1] - y) * 10) / 10]), layer: this.model.layers[0].id, ports: [] };
    this.model.nodes.push(node);
    this.commit();
    return node;
  }
  // §157 画像を貼る（data URL）。長い辺を 800px に縮めて JPEG/PNG にし、送れる大きさにする
  async addImage(blob, p) {
    const url = await new Promise((ok, ng) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ng; r.readAsDataURL(blob); });
    const img = await new Promise((ok, ng) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ng; i.src = url; });
    const MAX = 800, k = Math.min(1, MAX / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const W = Math.max(1, Math.round(img.naturalWidth * k)), H = Math.max(1, Math.round(img.naturalHeight * k));
    let src = url;
    try {
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); ctx.drawImage(img, 0, 0, W, H);
      const jpg = c.toDataURL('image/jpeg', 0.82);
      if (jpg.length < src.length || k < 1) src = jpg;
    } catch { /* canvas が使えなければ元のまま */ }
    const vw = Math.min(400, W), vh = Math.round(H * vw / W);
    const c = p || this.viewCenter();
    const id = freshId(this.model, 'img');
    this.model.nodes.push({ id, type: 'image', label: '', x: Math.round(c.x - vw / 2), y: Math.round(c.y - vh / 2), w: vw, h: vh, src, layer: this.model.layers[0].id, ports: [] });
    this.select({ kind: 'node', id });
    this.commit();
    this.setStatus('画像を貼りました');
    return id;
  }
  viewCenter() {
    const r = this.viewport.getBoundingClientRect();
    return this.renderer.toLogical ? this.renderer.toLogical(r.left + r.width / 2, r.top + r.height / 2) : { x: 200, y: 200 };
  }
  // §157 白紙の新しい図（アイデアを描く入口。?new で開く）
  newIdea() {
    const stamp = new Date().toISOString().slice(0, 10);
    this.loadProject(JSON.stringify({
      project: { id: 'idea', title: `アイデア ${stamp}` },
      graph: { nodes: [], edges: [] },
      diagrams: [{ meta: { id: 'idea', title: `アイデア ${stamp}` }, layout: { algorithm: 'none' }, nodes: [], edges: [] }],
    }));
    this.ideaMode = true;
    if (this.penBtn) this.penBtn.hidden = false;
    if (this.sendIdeaBtn) this.sendIdeaBtn.hidden = false;
    if (this.locked) this.toggleLock?.();   // 白紙は描くためのものなので、ロックを外して開く
    this.setPen(true);
  }
  // §157 描いたアイデアを AI へ送る。本文に図の JSON を入れる（受け口が無ければコピー）
  async sendIdea() {
    const json = this.projectJSON();
    const title = this.project?.project?.title || 'アイデア';
    const text = `# ${title}\n\n図ツールで描いたアイデア（GRAPH_CONTRACT §157: ink＝手描きの線、image＝貼った画像）。\n\n\`\`\`json\n${json}\n\`\`\`\n`;
    if (text.length > 250 * 1024) { this.setStatus(`大きすぎて送れません（${Math.round(text.length / 1024)} KB・上限 250 KB）。画像を減らしてください`, true); return 'too-large'; }
    const hook = typeof window !== 'undefined' ? window.lifeReply : null;
    if (hook && typeof hook.send === 'function') {
      try { await hook.send(text, { kind: 'idea', sheet: 'ideas', done: 'アイデアを AI へ送りました' }); this.setStatus('アイデアを AI へ送りました'); return 'sent'; }
      catch (e) { this.setStatus(`送れませんでした（${e?.message || e}）。コピーに切り替えます`, true); }
    }
    await this.copyOrDownload(text, 'idea.md', 'アイデアをコピーしました（AI に貼ってください）');
    return 'copied';
  }

  // ─── §162 メモの表示（?memo=1） ───
  // 白紙で開き、上に道具の列・下に保存の列だけを出す。描いたものは §157 と同じ箱（ink・基本図形）で残る
  startMemo({ bg = '', to = '', re = '' } = {}) {
    this.memo = true; this.root.classList.add('de-memo');
    this.memoTo = to || 'idea';
    this.memoRe = /^\d{4}-\d\d-\d\d_\d{6}$/.test(re) ? re : '';   // §164 続きを描く: 書き換える前のメモ（IDEA のフォルダ名）
    if (!this.ideaMode) this.newIdea();
    if (this.locked) this.setLocked(false, { persist: false });   // §164 前のメモ（?src=）を開いたときも、すぐ描ける（錠の設定は残さない）
    this.buildMemoBar();
    this.setMemoSlide(true);   // いつもスライドの枠（16:9）で開く（bg は前の版の入口が付ける・読まない）
    this.setMemoTool('pen');
  }
  buildMemoBar() {
    if (this.memoBar) return;
    const I = (d) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    const mk = (cls, before) => { const d = document.createElement('div'); d.className = cls; if (before && before.parentNode === this.root) this.root.insertBefore(d, before); else this.root.appendChild(d); return d; };
    const btn = (bar, role, title, html, fn) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'de-memo-btn'; b.dataset.role = role;
      b.title = title; b.setAttribute('aria-label', title); b.innerHTML = html; b.addEventListener('click', fn); bar.appendChild(b); return b;
    };
    const top = this.memoBar = mk('de-memobar', this.body);
    const glyph = Object.fromEntries(BASIC_SHAPES.map(x => [x.type, x.glyph]));
    const tools = [
      ['select', '選ぶ・動かす', '<path d="M6 4 L6 18 L10 14 L13 20 L15 19 L12 13 L18 13 Z"/>'],
      ['pen', 'ペン（手描き）', '<path d="M4 18 C8 10, 12 20, 20 6"/>'],
      ['line', '直線', '<path d="M5 19 L19 5"/>'],
      ['arrow', '矢印', '<path d="M5 19 L19 5 M11 5 H19 V13"/>'],
      ['shape', '図形（四角・丸・三角・ひし形・吹き出し・円柱）', '<rect x="3" y="4" width="11" height="9"/><circle cx="15.5" cy="15.5" r="5.5"/>'],
      ['text', '文字（箱の上で押すと、その箱の字になる）', glyph.text],
      ['connect', 'つなぐ線（箱を 2 つ順に押す。箱を動かすと線もついてくる）', '<rect x="3" y="5" width="6" height="5"/><rect x="15" y="14" width="6" height="5"/><path d="M9 7.5 H12 V16.5 H15"/>'],
      ['erase', '消しゴム（なぞった線・図形を消す）', '<path d="M4 16 L13 7 L19 13 L12 20 H8 Z M9.5 10.5 L15.5 16.5 M12 20 H20"/>'],
    ];
    for (const [k, title, g] of tools) btn(top, `memo-${k}`, title, I(g), (ev) => (k === 'shape' ? this.memoShapePop(ev.currentTarget) : this.setMemoTool(k))).dataset.tool = k;
    btn(top, 'memo-image', '画像を入れる', I('<rect x="3" y="5" width="18" height="14"/><circle cx="8.5" cy="10" r="1.6"/><path d="M3 17 L9 12 L13 15 L16 13 L21 17"/>'), () => this.memoPickImage());
    btn(top, 'memo-ai', 'AI に頼む（言葉で頼むと、AI が箱と線で描く）', I('<path d="M4 5 H20 V16 H11 L7 20 V16 H4 Z"/><path d="M8 9 H16 M8 12.5 H13"/>'), () => this.memoAiToggle());
    this.memoShape = 'rect';
    this.buildMemoSel(I);
    // 下の列: 閉じる・画像をコピー｜戻す・やり直す・消す｜保存。狭い画面（携帯）では字を絵と短い字に替える（theme.css）
    const bot = this.memoFoot = mk('de-memofoot');
    const wide = (role, text, fn, { icon = '', short = '' } = {}) => {
      const b = btn(bot, role, text, `${icon ? I(icon) : ''}<span class="de-memo-l">${text}</span>${short ? `<span class="de-memo-s">${short}</span>` : ''}`, fn);
      b.classList.add('wide'); if (icon) b.classList.add('has-icon'); if (short) b.classList.add('has-short'); return b;
    };
    wide('memo-close', '閉じる', () => this.closeMemo(), { icon: '<path d="M6 6 L18 18 M18 6 L6 18"/>' })
      .insertAdjacentHTML('beforeend', '<span class="de-memo-b">← 戻る</span>');   // §166 広い画面では左ペインのいちばん上の「← 戻る」（＝閉じる）。狭い画面では出さない
    wide('memo-copy', '画像をコピー', () => this.copyMemoImage(), { icon: '<rect x="8" y="8" width="12" height="12" rx="1"/><path d="M16 8 V4 H4 V16 H8"/>' });
    btn(bot, 'memo-undo', '戻す', I('<path d="M9 7 L4 12 L9 17 M4 12 H14 a5 5 0 0 1 0 10 H11"/>'), () => this.undo());
    btn(bot, 'memo-redo', 'やり直す', I('<path d="M15 7 L20 12 L15 17 M20 12 H10 a5 5 0 0 0 0 10 H13"/>'), () => this.redo());
    btn(bot, 'memo-del', '選んだものを消す', I('<path d="M5 7 H19 M9 7 V4 H15 V7 M7 7 L8 20 H16 L17 7"/>'), () => this.deleteSelection?.());
    const gap2 = document.createElement('span'); gap2.className = 'de-memo-gap'; bot.appendChild(gap2);
    // 保存先: 資料のスライドから開いたとき（to が page:…）は、保存のときに選ぶ（IDEA か、そのスライドか）
    if (/^page:/.test(this.memoTo)) {
      wide('memo-save-idea', 'IDEA へ保存', () => this.saveMemo('idea'), { short: 'IDEA へ' });
      wide('memo-save', 'このスライドへ保存', () => this.saveMemo('page'), { short: 'スライドへ' }).classList.add('primary');
    } else wide('memo-save', '保存', () => this.saveMemo('idea')).classList.add('primary');
    // 画面の向き・大きさが変わったら、スライドの枠を描く場所いっぱいに合わせ直す（携帯を横にすると枠が左下へ外れて描けなかった）
    if (typeof ResizeObserver !== 'undefined' && this.viewport) { let t = 0; new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => { if (!this.drag) this.renderer?.fit?.(); }, 120); }).observe(this.viewport); }
    this.memoSaid = document.createElement('div'); this.memoSaid.className = 'de-memo-said'; this.memoSaid.setAttribute('role', 'status'); this.root.appendChild(this.memoSaid);
  }
  setMemoTool(k) {
    if (k === 'pen' || k === 'line' || k === 'arrow') { this.penShape = k === 'pen' ? 'free' : k; this.setPen(true); }
    else if (k === 'connect') { this.disarm(); this.penShape = 'free'; this.armedEdge = 'line'; this.edgeRoute = 'straight'; this.lineStyle = { line: 'solid', head: 'arrow' }; }
    else { this.disarm(); this.penShape = 'free'; if (k !== 'select') this.armedType = k === 'shape' ? this.memoShape : k; if (k === 'erase') this.body?.classList.add('de-pen-on'); }
    this.memoSync();
  }
  // ─── §163 メモの道具（PowerPoint 並み）: 図形の種類・選んだものの帯（色・太さ・複製・重なり順・回転・グループ・整列）・画像 ───
  // ─── §165 AI に頼む（💬）: 言葉と今の図を送り、返ってきた箱と線を薄く重ねて見せ、「入れる／やめる」を人が選ぶ ───
  // 送り先はページが用意する window.lifeReply.draw(payload) → { ok, note, nodes, edges, remove }。無ければ依頼文をコピーし、AI の返事（JSON）を貼って入れる
  memoAiToggle(open) {
    if (!this.memoAi) {
      const d = document.createElement('div'); d.className = 'de-memo-ai'; d.hidden = true;
      d.innerHTML = '<div class="de-memo-ai-hint"></div><textarea class="de-memo-ai-say" rows="2" placeholder="AI に頼む（例: 受注から出荷までの流れを箱と矢印で）"></textarea>'
        + '<div class="de-memo-ai-row"><button type="button" class="de-memo-btn wide primary" data-role="memo-ai-send">頼む</button><button type="button" class="de-memo-btn wide primary" data-role="memo-ai-yes" hidden>入れる</button><button type="button" class="de-memo-btn wide" data-role="memo-ai-no" hidden>やめる</button><button type="button" class="de-memo-btn wide" data-role="memo-ai-nudge" hidden>急かす</button><span class="de-memo-ai-said"></span></div>'
        + '<textarea class="de-memo-ai-paste" rows="2" placeholder="AI の返事（JSON）をここに貼る" hidden></textarea><div class="de-memo-ai-row"><button type="button" class="de-memo-btn wide" data-role="memo-ai-paste" hidden>貼った返事を図に入れる</button></div>';
      for (const ev of ['pointerdown', 'keydown', 'keyup', 'wheel']) d.addEventListener(ev, e => e.stopPropagation());
      const q = r => d.querySelector(`[data-role="${r}"]`);
      q('memo-ai-send').addEventListener('click', () => this.memoAiSend());
      q('memo-ai-yes').addEventListener('click', () => this.memoAiSettle(true));
      q('memo-ai-no').addEventListener('click', () => this.memoAiSettle(false));
      q('memo-ai-nudge').addEventListener('click', () => this.memoAiNudge());
      q('memo-ai-paste').addEventListener('click', () => { let j = null; try { const t = d.querySelector('.de-memo-ai-paste').value; j = JSON.parse((/```(?:json)?\n([\s\S]*?)\n```/.exec(t) || [, t])[1]); } catch { /* 下で知らせる */ } if (j) this.memoAiPreview(j); else this.memoAiSay('貼った文を図として読めませんでした', true); });
      this.body.appendChild(d); this.memoAi = d;
    }
    const on = open ?? this.memoAi.hidden; this.memoAi.hidden = !on;
    this.memoBar?.querySelector('[data-role="memo-ai"]')?.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) { this.memoAiHint(); setTimeout(() => this.memoAi.querySelector('.de-memo-ai-say').focus(), 30); }
    if (on && !this.memoAiWaiting && !this.memoAiPending) { try { const w = JSON.parse(localStorage.getItem('de-memo-ai-wait') || 'null'); if (w && w.path && Date.now() - w.at < 40 * 60000 && window.lifeReply?.drawn) this.memoAiWait(w); } catch { /* 覚えが無い */ } }
  }
  memoAiHint() { if (this.memoAi && !this.memoAi.hidden) { const n = this.memoTargets().length; this.memoAi.querySelector('.de-memo-ai-hint').textContent = n ? `選んだ ${n} 個について頼みます（清書・置き換えもできます）` : '図ぜんたいについて頼みます（部品を選んでから頼むと、その部分だけ）'; } }
  memoAiSay(text, bad = false) { const e = this.memoAi?.querySelector('.de-memo-ai-said'); if (e) { e.textContent = text; e.classList.toggle('bad', !!bad); } }
  memoAiPayload(say) {
    const ns = this.model.nodes.filter(n => n.id !== 'slide');
    return { say, nodes: ns.map(n => ({ id: n.id, type: n.type, label: n.label || '', x: Math.round(n.x), y: Math.round(n.y), w: Math.round(n.w), h: Math.round(n.h), ...(n.rotate ? { rotate: n.rotate } : {}) })),
      edges: this.model.edges.map(e => ({ from: e.from.split(':')[0], to: e.to.split(':')[0] })), selected: this.memoTargets().map(n => n.id) };
  }
  async memoAiSend() {
    const say = this.memoAi.querySelector('.de-memo-ai-say').value.trim();
    if (!say) { this.memoAiSay('頼みたいことを書いてください', true); return 'empty'; }
    if (this.memoAiPending) this.memoAiSettle(false);
    const payload = this.memoAiPayload(say), hook = typeof window !== 'undefined' ? window.lifeReply : null;
    if (hook && typeof hook.draw === 'function') {
      const btn = this.memoAi.querySelector('[data-role="memo-ai-send"]'); btn.disabled = true; this.memoAiSay('AI が描いています…（10〜30 秒）');
      try {
        const j = await hook.draw(payload);
        if (j && j.ok) { this.memoAiPreview(j); return 'drawn'; }
        this.memoAiSay(j?.message || `AI に頼めませんでした（${j?.error || '通信'}）`, true);
        if (j?.error !== 'no-key' && j?.error !== 'access') return 'failed';   // 鍵が無い・入れない所は、下のコピーの道へ
      } catch (e) { this.memoAiSay(`AI に頼めませんでした（${e?.message || e}）。依頼文をコピーします`, true); }
      finally { btn.disabled = false; }
    }
    // その場で返す受け口は無いが「AI に送る」道がある所: 頼みを担当の AI へ送り、返事が置かれるのを待つ（数分）
    if (hook && typeof hook.send === 'function' && typeof hook.drawn === 'function') {
      try { const r = await hook.send(this.memoAiMail([{ kind: 'draw', say, ...this.memoAiPage().slide }], payload), { kind: 'page-edit', filename: 'page-edit_memo-ai.md', done: '担当の AI に頼みました', fail: 'AI に送れませんでした' });
        if (r && r.path) { this.memoAiWait({ path: r.path, at: Date.now() }); return 'sent'; } } catch { /* 下のコピーの道へ */ }
    }
    // 受け口が無い所: 依頼文と図をコピーし、AI のチャットに貼ってもらう。返事（JSON）を貼れば同じように入る
    const text = `# 図を描いてください（手描きメモからの依頼）\n\nスライド（横 960・縦 540・左上が 0,0）に、下の頼みの図を箱と線で足してください。返事は JSON だけを \`\`\`json で囲んで返します。\n\n- nodes: 足す箱 [{ "id": "a1", "type": "rect|rounded|ellipse|triangle|diamond|callout|db|text", "label": "字", "x": 0, "y": 0, "w": 150, "h": 70, "fill": "", "stroke": "" }]（今ある部品と重ねない・箱どうしは 40 以上あける）\n- edges: 足す矢印 [{ "from": "id", "to": "id" }]（足す箱か今ある箱の id）\n- remove: 消す部品の id（selected の中だけ）\n- note: ひとこと\n\n## 頼みと今の図\n\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\`\n`;
    await this.copyOrDownload(text, 'memo-ai.md', '依頼文をコピーしました（AI のチャットに貼り、返事を下の欄に貼ってください）');
    for (const r of ['.de-memo-ai-paste', '[data-role="memo-ai-paste"]']) this.memoAi.querySelector(r).hidden = false;
    this.memoAiSay('依頼文をコピーしました。AI のチャットに貼り、返事を下の欄に貼ってください');
    return 'copied';
  }
  // ─── 「AI に送る」道: 頼みの文（ページの直しと同じ形。1 つ目の json が宛先と頼み、2 つ目が今の図）・待つ・急かす ───
  memoAiPage() { const m = /^page:([^#]+)(?:#(.*))?$/.exec(String(this.memoTo || '')); return { page: m ? m[1] : '', slide: m && m[2] ? { slide: m[2] } : {} }; }
  memoAiMail(items, payload) { return `# 手描きメモから AI への頼み\n\n\`\`\`json\n${JSON.stringify({ page: this.memoAiPage().page, items })}\n\`\`\`\n${payload ? `\n\`\`\`json\n${JSON.stringify(payload)}\n\`\`\`\n` : ''}`; }
  // 待つ: 15 秒おきに返事を見に行く（40 分まで）。待っている頼みは端末に覚え、メモを開き直しても続きから待つ
  memoAiWait(w) {
    clearInterval(this.memoAiTimer); this.memoAiWaiting = w;
    try { localStorage.setItem('de-memo-ai-wait', JSON.stringify(w)); } catch { /* 覚えられなくても待てる */ }
    const nb = this.memoAi?.querySelector('[data-role="memo-ai-nudge"]'); if (nb) nb.hidden = false;
    const tell = () => this.memoAiSay(`担当の AI に頼みました（${Math.max(0, Math.round((Date.now() - w.at) / 60000))} 分たちました。数分で案が出ます。描き続けて大丈夫です。急ぐときは「急かす」か、担当スレッドに「メモを見て」）`);
    tell();
    this.memoAiTimer = setInterval(() => this.memoAiPoll(tell), this.memoAiEvery || 15000);
  }
  async memoAiPoll(tell) {
    const w = this.memoAiWaiting, hook = typeof window !== 'undefined' ? window.lifeReply : null; if (!w || !hook?.drawn) return 'none';
    if (Date.now() - w.at > 40 * 60000) { this.memoAiDone(); this.memoAiSay('返事が届きませんでした。もう一度頼んでください', true); return 'late'; }
    let j = null; try { j = await hook.drawn(w.path); } catch { /* 次の回でまた見る */ }
    if (this.memoAiWaiting !== w) return 'gone';
    if (j && j.ok && !j.pending) { this.memoAiDone(); this.memoAiToggle(true); this.memoAiPreview(j); return 'drawn'; }
    tell?.(); return 'pending';
  }
  memoAiDone() { clearInterval(this.memoAiTimer); this.memoAiWaiting = null; try { localStorage.removeItem('de-memo-ai-wait'); } catch { /* 無くてよい */ } const nb = this.memoAi?.querySelector('[data-role="memo-ai-nudge"]'); if (nb) nb.hidden = true; }
  // 急かす: 担当をその場で起こし直す（受け渡しが途中で落ちたときの保険。1 分に 1 回まで）
  async memoAiNudge() {
    const w = this.memoAiWaiting, hook = typeof window !== 'undefined' ? window.lifeReply : null; if (!w || !hook?.send) return 'none';
    if (Date.now() - (w.nudged || 0) < 60000) { this.memoAiSay('さっき急かしました。1 分ほど待ってください'); return 'recent'; }
    w.nudged = Date.now();
    try { await hook.send(this.memoAiMail([{ kind: 'nudge', record: w.path }]), { kind: 'page-edit', filename: 'page-edit_memo-ai.md', done: '担当の AI を起こし直しました', fail: '急かせませんでした' }); this.memoAiSay('担当の AI を起こし直しました'); return 'nudged'; } catch { return 'failed'; }
  }
  // 返事を確かめる（知らない形・今ある id・枠の外・知らない id の線・選んでいない部品を消す指示は落とす）
  memoAiClean(res) {
    const SH = ['rect', 'rounded', 'ellipse', 'triangle', 'diamond', 'callout', 'db', 'text'], have = new Map(this.model.nodes.map(n => [n.id, n])), sel = new Set(this.memoTargets().map(n => n.id));
    const num = (v, d) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d), col = c => (/^#[0-9a-fA-F]{6}$/.test(String(c || '')) ? String(c) : '');
    const nodes = [], seen = new Set();
    for (const n of Array.isArray(res?.nodes) ? res.nodes : []) {
      if (!n || typeof n.id !== 'string' || !n.id || have.has(n.id) || seen.has(n.id) || !SH.includes(n.type) || nodes.length >= 60) continue;
      const w = Math.min(Math.max(num(n.w, 150), 20), 960), h = Math.min(Math.max(num(n.h, 70), 20), 540);
      seen.add(n.id); nodes.push({ id: n.id, type: n.type, label: String(n.label || '').slice(0, 200), x: Math.min(Math.max(num(n.x, 0), 0), 960 - w), y: Math.min(Math.max(num(n.y, 0), 0), 540 - h), w, h, fill: col(n.fill), stroke: col(n.stroke) });
    }
    const remove = [...new Set((Array.isArray(res?.remove) ? res.remove : []).filter(id => sel.has(id)))], gone = new Set(remove);
    const end = id => seen.has(id) || (have.has(id) && id !== 'slide' && !gone.has(id) && !['ink', 'image'].includes(have.get(id).type));
    const edges = (Array.isArray(res?.edges) ? res.edges : []).filter(e => e && end(e.from) && end(e.to) && e.from !== e.to).slice(0, 120);
    return { note: String(res?.note || '').slice(0, 200), nodes, edges, remove };
  }
  // 案を薄く重ねる（まだ「戻す」の 1 回分にしない）。入れる／やめるは memoAiSettle
  memoAiPreview(res) {
    if (this.memoAiPending) this.memoAiSettle(false);
    const c = this.memoAiClean(res);
    if (!c.nodes.length && !c.remove.length && !c.edges.length) { this.memoAiSay(c.note || 'AI は何も描きませんでした', true); return; }
    const map = new Map(), added = [], addedEdges = [], layer = this.model.layers[0].id;
    for (const n of c.nodes) {
      const id = freshId(this.model, 'n'); map.set(n.id, id); added.push(id);
      this.model.nodes.push({ id, type: n.type, label: n.label, x: n.x, y: n.y, w: n.w, h: n.h, layer, ports: [], style: { fill: n.fill || 'transparent', ...(n.stroke ? { stroke: n.stroke } : {}), ...(n.fill && n.fill !== '#ffffff' ? { textColor: '#ffffff' } : {}), opacity: 0.45 } });
    }
    for (const e of c.edges) { const id = freshId(this.model, 'e'); addedEdges.push(id); this.model.edges.push({ id, from: map.get(e.from) || e.from, to: map.get(e.to) || e.to, kind: 'straight', line: 'solid', arrowStart: 'none', arrowEnd: 'arrow', style: { opacity: 0.45 } }); }
    const gone = new Set(c.remove);
    for (const n of this.model.nodes) if (gone.has(n.id)) n.style = { ...(n.style || {}), opacity: 0.2 };   // 消す部品は、もっと薄く
    this.memoAiPending = { added, addedEdges, remove: c.remove };
    this.select(null); this.renderer.update(this.model);
    for (const [r, h] of [['memo-ai-send', true], ['memo-ai-yes', false], ['memo-ai-no', false]]) this.memoAi.querySelector(`[data-role="${r}"]`).hidden = h;
    const cost = Number.isFinite(res?.usd) ? `（今回 ${res.usd} ドル・今月 ${Math.round((res.month_usd || 0) * 100) / 100}／${res.cap_usd} ドル）` : '';
    this.memoAiSay(`${c.note || 'AI の案です'} — 薄い部品が案です。入れますか？${cost}`);
  }
  memoAiSettle(yes) {
    const p = this.memoAiPending; if (!p) return; this.memoAiPending = null;
    const A = new Set(p.added), AE = new Set(p.addedEdges), R = new Set(p.remove), clear = o => { if (o.style) { delete o.style.opacity; if (!Object.keys(o.style).length) delete o.style; } };
    if (yes) {
      this.model.edges = this.model.edges.filter(e => !R.has(e.from.split(':')[0]) && !R.has(e.to.split(':')[0]));
      this.model.nodes = this.model.nodes.filter(n => !R.has(n.id));
      for (const n of this.model.nodes) if (A.has(n.id)) clear(n);
      for (const e of this.model.edges) if (AE.has(e.id)) clear(e);
      this.commit(); this.setMulti(p.added);
      this.memoAi.querySelector('.de-memo-ai-say').value = '';
    } else {
      this.model.edges = this.model.edges.filter(e => !AE.has(e.id));
      this.model.nodes = this.model.nodes.filter(n => !A.has(n.id));
      for (const n of this.model.nodes) if (R.has(n.id)) clear(n);
      this.renderer.update(this.model);
    }
    for (const [r, h] of [['memo-ai-send', false], ['memo-ai-yes', true], ['memo-ai-no', true]]) this.memoAi.querySelector(`[data-role="${r}"]`).hidden = h;
    this.memoAiSay(yes ? '図に入れました（「戻す」で取り消せます）。続けて描き足すか、もう一度頼めます' : 'やめました。頼み方を変えてもう一度どうぞ');
  }

  memoPop(anchor, build) {
    this.root.querySelector('.de-memo-pop')?.remove();
    const pop = document.createElement('div'); pop.className = 'de-memo-pop';
    build(pop, () => pop.remove());
    this.root.appendChild(pop);
    const r = anchor.getBoundingClientRect(), R = this.root.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = `${Math.max(4, Math.min(r.left - R.left, R.width - w - 4))}px`;
    pop.style.top = `${r.bottom - R.top + 4 + h > R.height ? Math.max(4, r.top - R.top - h - 4) : r.bottom - R.top + 4}px`;
    const off = (ev) => { if (!pop.contains(ev.target) && ev.target !== anchor && !anchor.contains(ev.target)) { pop.remove(); document.removeEventListener('pointerdown', off, true); } };
    setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
    return pop;
  }
  memoPopBtn(pop, role, title, html, fn) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'de-memo-btn'; b.dataset.role = role; b.title = title; b.setAttribute('aria-label', title); b.innerHTML = html; b.addEventListener('click', fn); pop.appendChild(b); return b;
  }
  memoShapePop(anchor) {
    const I = (d) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    const shapes = [['rect', '四角', '<rect x="3" y="6" width="18" height="12"/>'], ['rounded', '角丸の四角', '<rect x="3" y="6" width="18" height="12" rx="4"/>'], ['ellipse', '丸', '<circle cx="12" cy="12" r="8"/>'], ['triangle', '三角', '<path d="M12 4 L21 19 L3 19 Z"/>'],
      ['diamond', 'ひし形', '<path d="M12 3 L21 12 L12 21 L3 12 Z"/>'], ['callout', '吹き出し', '<path d="M3 5 H21 V16 H11 L7 20 L8 16 H3 Z"/>'], ['db', '円柱', '<path d="M4 7 a8 3 0 0 1 16 0 v10 a8 3 0 0 1 -16 0 z M4 7 a8 3 0 0 0 16 0"/>']];
    this.memoPop(anchor, (pop, close) => { for (const [k, title, g] of shapes) this.memoPopBtn(pop, `memo-${k}`, title, I(g), () => { this.memoShape = k; close(); this.setMemoTool('shape'); }); });
  }
  memoPickImage() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
    inp.addEventListener('change', () => { const f = inp.files?.[0]; if (f) this.addImage(f, { x: 480, y: 270 }).then(() => this.setMemoTool('select')).catch(() => this.memoSay('画像を入れられませんでした', true)); });
    inp.click();
  }
  // 選んだものの帯: 描く場所の上に浮かぶ。何も選んでいなければ出さない
  buildMemoSel(I) {
    const bar = this.memoSel = document.createElement('div'); bar.className = 'de-memosel'; bar.hidden = true; this.body.appendChild(bar);
    const b = (role, title, html, fn, need = 1) => { const x = this.memoPopBtn(bar, role, title, html, fn); x.dataset.need = String(need); return x; };
    const COLORS = ['#1c1c1c', '#d0342c', '#e8862e', '#2e9e6b', '#2f6fd0', '#8a4fc4', '#8a8a8a', '#ffffff'];
    const sw = (c) => (c === 'none' ? '<span class="de-memo-sw none"></span>' : `<span class="de-memo-sw" style="background:${c}"></span>`);
    const colorPop = (anchor, key) => this.memoPop(anchor, (pop, close) => { for (const c of [...COLORS, 'none']) this.memoPopBtn(pop, `memo-${key}-${c.replace('#', '')}`, c === 'none' ? 'なし' : c, sw(c), () => { this.memoStyle(key, c); close(); }); });
    b('memo-stroke', '線と字の色', I('<path d="M5 19 L8 12 L16 4 L20 8 L12 16 Z"/><path d="M4 22 H20" stroke-width="3"/>'), (ev) => colorPop(ev.currentTarget, 'stroke'));
    b('memo-fill', '塗りの色', I('<path d="M5 12 L12 5 L19 12 L12 19 Z"/><path d="M8.5 12 H15.5 L12 15.5 Z" fill="currentColor"/>'), (ev) => colorPop(ev.currentTarget, 'fill'));
    b('memo-width', '線の太さ', I('<path d="M4 6 H20" stroke-width="1"/><path d="M4 12 H20" stroke-width="2.5"/><path d="M4 18.5 H20" stroke-width="4.5"/>'), (ev) => this.memoPop(ev.currentTarget, (pop, close) => { for (const w of [1, 2, 3, 5, 8]) this.memoPopBtn(pop, `memo-width-${w}`, `太さ ${w}`, `<svg viewBox="0 0 24 24" width="20" height="20"><path d="M3 12 H21" stroke="currentColor" stroke-width="${w}"/></svg>`, () => { this.memoStyle('strokeWidth', w); close(); }); }));
    b('memo-font', '字の大きさ', I('<path d="M3 19 L7 8 L11 19 M4.5 15 H9.5"/><path d="M13 19 L17.5 5 L22 19 M14.6 14 H20.4"/>'), (ev) => this.memoPop(ev.currentTarget, (pop, close) => { for (const [f, t] of [[14, '小'], [20, '中'], [28, '大'], [40, '特大']]) this.memoPopBtn(pop, `memo-font-${f}`, `字 ${t}`, `<span style="font-size:13px">${t}</span>`, () => { this.memoStyle('fontSize', f); close(); }); }));
    b('memo-dup', '複製', I('<rect x="8" y="8" width="12" height="12" rx="1"/><path d="M16 8 V4 H4 V16 H8"/>'), () => { if (this.copySelection()) this.pasteClipboard(); });
    b('memo-front', '前へ（いちばん上に重ねる）', I('<rect x="9" y="9" width="11" height="11" fill="currentColor"/><path d="M4 15 V4 H15"/>'), () => this.memoOrder(true));
    b('memo-back', '後ろへ（いちばん下に重ねる）', I('<rect x="4" y="4" width="11" height="11"/><path d="M9 20 H20 V9"/>'), () => this.memoOrder(false));
    b('memo-rot-l', '左へ 15° 回す', I('<path d="M5 9 A8 8 0 1 1 4 13"/><path d="M5 4 V9 H10"/>'), () => this.memoRotate(-15));
    b('memo-rot-r', '右へ 15° 回す', I('<path d="M19 9 A8 8 0 1 0 20 13"/><path d="M19 4 V9 H14"/>'), () => this.memoRotate(15));
    b('memo-group', 'グループにする・解く', I('<rect x="3" y="3" width="18" height="18" stroke-dasharray="3 2"/><rect x="6" y="7" width="6" height="5"/><rect x="12" y="12" width="6" height="5"/>'), () => this.memoGroup());
    b('memo-align', 'そろえる・等間隔に並べる', I('<path d="M4 3 V21"/><rect x="7" y="6" width="12" height="4"/><rect x="7" y="14" width="7" height="4"/>'), (ev) => this.memoPop(ev.currentTarget, (pop, close) => {
      for (const [k, t, g] of [['left', '左にそろえる', '<path d="M4 3 V21"/><rect x="7" y="6" width="12" height="4"/><rect x="7" y="14" width="7" height="4"/>'], ['cx', '左右のまん中にそろえる', '<path d="M12 3 V21"/><rect x="5" y="6" width="14" height="4"/><rect x="8" y="14" width="8" height="4"/>'], ['right', '右にそろえる', '<path d="M20 3 V21"/><rect x="5" y="6" width="12" height="4"/><rect x="10" y="14" width="7" height="4"/>'],
        ['top', '上にそろえる', '<path d="M3 4 H21"/><rect x="6" y="7" width="4" height="12"/><rect x="14" y="7" width="4" height="7"/>'], ['cy', '上下のまん中にそろえる', '<path d="M3 12 H21"/><rect x="6" y="5" width="4" height="14"/><rect x="14" y="8" width="4" height="8"/>'], ['bottom', '下にそろえる', '<path d="M3 20 H21"/><rect x="6" y="5" width="4" height="12"/><rect x="14" y="10" width="4" height="7"/>'],
        ['dx', '横に等間隔', '<path d="M3 4 V20 M21 4 V20"/><rect x="6.5" y="8" width="4" height="8"/><rect x="13.5" y="8" width="4" height="8"/>'], ['dy', '縦に等間隔', '<path d="M4 3 H20 M4 21 H20"/><rect x="8" y="6.5" width="8" height="4"/><rect x="8" y="13.5" width="8" height="4"/>']])
        this.memoPopBtn(pop, `memo-align-${k}`, t, I(g), () => { this.memoAlign(k); close(); });
    }), 2);
    // 選ぶたびに帯を合わせる。グループの 1 つを選んだら、仲間も一緒に選ぶ
    const sel = this.select.bind(this);
    this.select = (s0, opt = {}) => {
      const r = sel(s0, opt);
      if (!opt.keepMulti && s0?.kind === 'node') { const n = nodeById(this.model, s0.id); if (n?.group) { const ids = this.model.nodes.filter(x => x.group === n.group).map(x => x.id); if (ids.length > 1) this.setMulti([...ids.filter(i => i !== n.id), n.id]); } }
      this.memoSelSync(); return r;
    };
    // 携帯: 箱を 2 回続けて押すと字を書ける（ダブルクリックと同じ）
    let last = { id: '', t: 0 };
    this.viewport.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch' || this.armedType || this.armedEdge) return;
      const hit = this.renderer.hitTest?.(e.clientX, e.clientY), id = hit?.kind === 'node' && hit.id !== 'slide' ? hit.id : '';
      if (id && id === last.id && e.timeStamp - last.t < 450) { const n = nodeById(this.model, id); if (n && !['ink', 'image'].includes(n.type)) setTimeout(() => { if (!this.viewport.querySelector('.de-inline-edit')) this.inlineEdit(n); }, 80); last = { id: '', t: 0 }; }
      else last = { id, t: e.timeStamp };
    });
  }
  memoTargets() { return this.selectedNodes().filter(n => n.id !== 'slide'); }
  memoSelSync() {
    this.memoAiHint?.();
    if (!this.memoSel) return;
    const n = this.memoTargets().length, edge = this.selection?.kind === 'edge';
    this.memoSel.hidden = !(n || edge);
    for (const x of this.memoSel.querySelectorAll('.de-memo-btn')) { const role = x.dataset.role; x.hidden = edge ? !['memo-stroke', 'memo-width'].includes(role) : n < Number(x.dataset.need || 1); }
  }
  memoKeep(ids, edgeId) { if (edgeId) this.select({ kind: 'edge', id: edgeId }); else this.setMulti(ids); }
  // 色・太さ・字の大きさ。字だけの部品は「線の色」が字の色になる。'none' は 塗りなし／線なし
  memoStyle(key, val) {
    const ns = this.memoTargets(), e = this.selection?.kind === 'edge' ? this.model.edges.find(x => x.id === this.selection.id) : null;
    if (!ns.length && !e) return;
    for (const n of ns) {
      const st = { ...(n.style || {}) };
      if (key === 'stroke') { if (n.type === 'text') st.textColor = val === 'none' ? undefined : val; else { st.stroke = val === 'none' ? 'transparent' : val; if (val !== 'none') st.textColor = val; } }
      else if (key === 'fill') st.fill = val === 'none' ? 'transparent' : val;
      else st[key] = val;
      n.style = st;
    }
    if (e && (key === 'stroke' || key === 'strokeWidth') && val !== 'none') e.style = { ...(e.style || {}), [key]: val };
    const ids = ns.map(n => n.id); this.commit(); this.memoKeep(ids, e?.id);
  }
  memoOrder(front) {
    const ns = this.memoTargets(); if (!ns.length) return;
    const ids = new Set(ns.map(n => n.id)), rest = this.model.nodes.filter(n => !ids.has(n.id)), mine = this.model.nodes.filter(n => ids.has(n.id));
    const k = rest.findIndex(n => n.id === 'slide') + 1;   // スライドの枠はいつもいちばん下
    this.model.nodes = front ? [...rest, ...mine] : [...rest.slice(0, k), ...mine, ...rest.slice(k)];
    this.commit(); this.memoKeep([...ids]);
  }
  memoRotate(deg) {
    const ns = this.memoTargets(); if (!ns.length) return;
    for (const n of ns) { const r = (((Number(n.rotate) || 0) + deg) % 360 + 360) % 360; if (r) n.rotate = r; else delete n.rotate; }
    this.commit(); this.memoKeep(ns.map(n => n.id));
  }
  memoGroup() {
    const ns = this.memoTargets(); if (!ns.length) return;
    const gs = new Set(ns.map(n => n.group || ''));
    if (ns.length > 1 && !(gs.size === 1 && !gs.has(''))) { let i = 1; const used = new Set(this.model.nodes.map(n => n.group)); while (used.has(`g${i}`)) i++; for (const n of ns) n.group = `g${i}`; this.memoSay('グループにしました'); }
    else { for (const n of ns) delete n.group; this.memoSay('グループを解きました'); }
    this.commit(); this.memoKeep(ns.map(n => n.id));
  }
  memoAlign(how) {
    const ns = this.memoTargets(); if (ns.length < 2) return;
    const x0 = Math.min(...ns.map(n => n.x)), x1 = Math.max(...ns.map(n => n.x + n.w)), y0 = Math.min(...ns.map(n => n.y)), y1 = Math.max(...ns.map(n => n.y + n.h));
    const spread = (ax, sz) => { const o = [...ns].sort((a, b) => (a[ax] + a[sz] / 2) - (b[ax] + b[sz] / 2)); if (o.length < 3) return; const total = o.reduce((t, n) => t + n[sz], 0), gap = ((ax === 'x' ? x1 - x0 : y1 - y0) - total) / (o.length - 1); let at = ax === 'x' ? x0 : y0; for (const n of o) { n[ax] = Math.round(at); at += n[sz] + gap; } };
    for (const n of ns) {
      if (how === 'left') n.x = x0; else if (how === 'right') n.x = x1 - n.w; else if (how === 'cx') n.x = Math.round((x0 + x1) / 2 - n.w / 2);
      else if (how === 'top') n.y = y0; else if (how === 'bottom') n.y = y1 - n.h; else if (how === 'cy') n.y = Math.round((y0 + y1) / 2 - n.h / 2);
    }
    if (how === 'dx') spread('x', 'w'); if (how === 'dy') spread('y', 'h');
    this.commit(); this.memoKeep(ns.map(n => n.id));
  }
  // 消しゴム: その位置の線・図形を 1 つ消す（スライドの枠は消えない）。押している間は何度でも
  eraseAt(cx, cy) {
    const h = this.renderer.hitTest?.(cx, cy); if (!h || h.kind !== 'node' || h.id === 'slide') return false;
    const i = this.model.nodes.findIndex(n => n.id === h.id); if (i < 0) return false;
    this.model.nodes.splice(i, 1);
    this.model.edges = (this.model.edges || []).filter(ed => ed.from?.node !== h.id && ed.to?.node !== h.id);
    if (this.drag?.mode === 'erase') this.drag.n++;
    this.select(null); this.renderer.render?.();
    return true;
  }
  // 道具の列の「いま持っている道具」の印を合わせる（箱を置いた後・Esc の後は「選ぶ」に戻る）
  memoSync() {
    if (!this.memoBar) return;
    const SH = ['rect', 'rounded', 'ellipse', 'triangle', 'diamond', 'callout', 'db'];
    const cur = this.armedEdge ? 'connect' : this.armedType === 'ink' ? (this.penShape === 'free' ? 'pen' : this.penShape) : SH.includes(this.armedType) ? 'shape' : (this.armedType || 'select');
    for (const b of this.memoBar.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === cur ? 'true' : 'false');
  }
  // スライドの枠: 960×540 の白い四角（id: slide）をいちばん下に置く。掴めない（描くための下敷き）。図にも残るので AI に枠が伝わる
  setMemoSlide(on) {
    const i = this.model.nodes.findIndex(n => n.id === 'slide');
    if (on && i < 0) this.model.nodes.unshift({ id: 'slide', type: 'rect', label: '', x: 0, y: 0, w: 960, h: 540, layer: this.model.layers[0].id, ports: [], style: { fill: '#ffffff', stroke: '#b8b8b8' } });
    if (!on && i >= 0) this.model.nodes.splice(i, 1);
    this.memoSlide = !!on;
    this.commit();
    const R = this.renderer;
    if (R && !R.__memoHit && R.hitTest) { const ht = R.hitTest.bind(R); R.hitTest = (x, y) => { const h = ht(x, y); return h && h.id === 'slide' ? null : h; }; R.__memoHit = true; }
    R?.fit?.();
    this.memoSync();
  }
  memoSay(text, bad = false) { if (this.memoSaid) { this.memoSaid.textContent = text; this.memoSaid.classList.toggle('bad', !!bad); } this.setStatus(text, bad); }
  // 開いた元のページへ知らせる（別タブで開いたときは opener、重ねて開いたときは parent）
  memoTell(event, extra = {}) { try { const w = window.parent && window.parent !== window ? window.parent : window.opener; if (w) w.postMessage({ type: 'de:memo', event, ...extra }, location.origin); } catch { /* 元のページが無い */ } }
  // 閉じる: 別タブならそのタブを閉じる（自分で開いたタブは閉じられないので、その旨を出す）
  closeMemo() {
    this.memoTell('close');
    if (window.parent === window) { try { window.close(); } catch { /* 閉じられない */ } setTimeout(() => this.memoSay('このタブを閉じてください'), 300); }
  }
  memoCount() { return this.model.nodes.filter(n => n.id !== 'slide').length; }
  // 保存: 題・行き先・絵（SVG）・図の JSON を 1 通にして受け口へ（無ければコピー）。行き先は開いた画面が ?to= で渡す
  //   where 'idea' = IDEA に置く（担当が拾って清書）／'page' = そのスライドの直しとして資料の担当へ届ける（ページの直しと同じ道・すぐ起きる）
  async saveMemo(where = 'idea') {
    if (this.memoAiPending) this.memoAiSettle(false);   // §165 入れると決めていない AI の案は保存しない
    if (!this.memoCount()) { this.memoSay('まだ何も描いていません', true); return 'empty'; }
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    const title = `手描きメモ ${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
    if (this.project?.project) this.project.project.title = title;
    this.select(null);
    const svg = this.renderer.exportSVG?.() || '';
    const json = this.projectJSON();
    const pm = /^page:([^#]+)(?:#(.*))?$/.exec(this.memoTo);
    const toPage = where === 'page' && pm;
    const draw = `${svg ? `\`\`\`svg\n${svg}\n\`\`\`\n\n` : ''}\`\`\`json\n${json}\n\`\`\`\n`;
    const text = toPage
      ? `# ページへの手描きメモ: ${title}\n\n正本: \`${pm[1]}\`${pm[2] ? `　スライド: \`${pm[2]}\`` : ''}\n\n\`\`\`json\n${JSON.stringify({ page: pm[1], items: [{ kind: 'memo', slide: pm[2] || '', title }] })}\n\`\`\`\n\n## やること\n\n下の手描き（GRAPH_CONTRACT §162。ink＝手描きの線、id: slide＝スライドの枠）を清書した図にして、このスライドに入れる。\n\n${draw}`
      : `# ${title}\n\n手描きメモ（GRAPH_CONTRACT §162。ink＝手描きの線、id: slide＝スライドの枠）。\n\n宛先: ${this.memoTo}\n\n${this.memoRe ? `続き: ${this.memoRe}\n\n` : ''}${draw}`;
    if (text.length > 250 * 1024) { this.memoSay(`大きすぎて保存できません（${Math.round(text.length / 1024)} KB・上限 250 KB）`, true); return 'too-large'; }
    const hook = typeof window !== 'undefined' ? window.lifeReply : null;
    if (hook && typeof hook.send === 'function') {
      try {
        if (toPage) await hook.send(text, { kind: 'page-edit', filename: `page-edit_${(pm[1].split('/').slice(-2, -1)[0] || 'page').replace(/[^A-Za-z0-9_.-]/g, '_')}.md`, done: '保存しました' });
        else await hook.send(text, { kind: 'idea', sheet: 'ideas', done: '保存しました' });
        this.memoSay(toPage ? '保存しました。資料の担当が清書してスライドに入れます' : this.memoRe ? '保存しました。前のメモを書き換えます' : '保存しました。AI が拾って清書します');
        this.memoTell('saved', { title, to: this.memoTo, where: toPage ? 'page' : 'idea' });
        if (window.parent === window && window.opener) setTimeout(() => { try { window.close(); } catch { /* 閉じられない */ } }, 1400);   // 別タブは元のページへ戻る
        return 'sent';
      }
      catch (e) { this.memoSay(`送れませんでした（${e?.message || e}）。コピーに切り替えます`, true); }
    }
    await this.copyOrDownload(text, 'memo.md', 'メモをコピーしました（AI のチャットに貼ってください）');
    this.memoTell('copied', { title, to: this.memoTo });
    return 'copied';
  }
  // 画像（PNG）をクリップボードへ。チャットにそのまま貼れる。使えない端末ではファイルにする
  async copyMemoImage() {
    this.select(null);
    const svg = this.renderer.exportSVG?.(); if (!svg) { this.memoSay('画像にできませんでした', true); return 'none'; }
    const blob = await new Promise((ok) => {
      const img = new Image();
      img.onload = () => { const k = 2, c = document.createElement('canvas'); c.width = Math.max(1, img.naturalWidth * k); c.height = Math.max(1, img.naturalHeight * k); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height); c.toBlob(ok, 'image/png'); };
      img.onerror = () => ok(null);
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
    if (!blob) { this.memoSay('画像にできませんでした', true); return 'none'; }
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); this.memoSay('画像をコピーしました（チャットに貼れます）'); return 'copied'; }
    catch { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'memo.png'; a.click(); this.memoSay('画像をファイルにしました'); return 'file'; }
  }

  addNode(type, p) {
    const g = this.model.meta.grid;
    const bs = BASIC_SIZE[type];
    const size = bs ? { w: bs[0], h: bs[1] } : type === 'actor' || type === 'pictogram' ? { w: 90, h: 90 } : type === 'note' ? { w: 150, h: 80 } : { w: 150, h: 70 };
    const id = freshId(this.model, 'n');
    const node = {
      // §52 基本図形は PowerPoint と同じく文字なしで置く（テキストだけは「テキスト」）。部品は種類名
      id, type, label: BASIC_SIZE[type] ? (type === 'text' ? 'Text' : '') : type.charAt(0).toUpperCase() + type.slice(1),
      x: snap(p.x - size.w / 2, g), y: snap(p.y - size.h / 2, g), ...size,
      layer: this.model.layers[0].id,
      ports: type === 'note' || type === 'actor' || type === 'pictogram' || type === 'text' ? [] : [
        { id: 'in', side: 'left', offset: 0.5, kind: 'in' },
        { id: 'out', side: 'right', offset: 0.5, kind: 'out' },
      ],
    };
    if (this.memo) { node.ports = []; node.style = { ...(node.style || {}), fill: 'transparent' }; node.label = ''; }   // §162 メモの図形は中を塗らない（下の線が見える）・つなぐ点は付けない
    this.model.nodes.push(node);
    this.select({ kind: 'node', id });
    this.commit();
    if (this.memo && type === 'text') { setTimeout(() => this.inlineEdit(node, ''), 60); return; }   // §162 メモの文字は置いたらすぐ打てる（携帯はキーで始められない）
    if (type === 'pictogram' || type === 'actor') {
      this.setStatus('インスペクタの検索ボックスでアイコンを選択（例: ポンプ / circuit / auto）');
      // pointerup 後のブラウザ既定フォーカス処理に上書きされないよう遅延させる
      setTimeout(() => this.iconSearchInput?.focus(), 50);
    } else {
      this.setStatus(`ノード ${id} を追加`);
    }
  }

  deleteSelection() {
    if (!this.selection) return;
    if (this.multi?.length > 1) {   // §53 複数選択はまとめて消す（線も、その箱につながるものは一緒に）
      const ids = new Set(this.multi);
      this.model.nodes = this.model.nodes.filter(n => !ids.has(n.id));
      this.model.edges = this.model.edges.filter(e => !ids.has(e.from.split(':')[0]) && !ids.has(e.to.split(':')[0]));
      for (const g of this.model.groups) g.members = g.members.filter(m => !ids.has(m));
      this.select(null);
      this.commit();
      return;
    }
    const { kind, id } = this.selection;
    if (kind === 'node') {
      this.model.nodes = this.model.nodes.filter(n => n.id !== id);
      this.model.edges = this.model.edges.filter(e => e.from.split(':')[0] !== id && e.to.split(':')[0] !== id);
      for (const g of this.model.groups) g.members = g.members.filter(m => m !== id);
    } else if (kind === 'edge') {
      this.model.edges = this.model.edges.filter(e => e.id !== id);
    } else if (kind === 'group') {
      this.model.groups = this.model.groups.filter(g => g.id !== id);
    }
    this.select(null);
    this.commit();
  }

  select(sel, { keepMulti = false } = {}) {
    if (!keepMulti) this.multi = null;
    this.selection = sel;
    this.renderer.setSelection?.(sel, this.multi);
    this.drawResizeHandles();   // §53 ハンドルは「いま選んでいる 1 個」に付ける（描画を待たない）
    this.renderInspector();
    this.refreshInfoBar();   // §40.6 スマホの説明帯（PC では CSS が出さない）
    this.drawWaypointHandles();
    // §84 携帯: 左ペインは図の上に被さるので、何かを選んだら閉じて図を見せる
    if (sel && this.panelState && !this.panelState.sidebar && matchMedia('(max-width: 720px)').matches) {
      this.closeDrawerOnPhone();
      if (sel.kind === 'node') this.revealNode(sel.id);
    }
    if (sel) this.keepSelectionInView();
    if (!this.focusIncoming) this.publishFocus(sel);
  }

  // ─── §124 連動表示の focus ───
  // 箱を選んだら focus を配る（コードの行の印は消す）
  publishFocus(sel) {
    this.renderer?.setFocusHits?.(null);
    const n = sel?.kind === 'node' ? nodeById(this.model, sel.id) : null;
    if (!n || !this.focusBus) return;
    this.focus = this.focusBus.publish({ ...focusOfNode(this.withLedgerProps(n), this.solo || 'diagram'), project: this.project?.project?.id ?? null });
  }

  // コードの行を押した: その行を含む箱を光らせ、focus を配る（選択は変えない＝コードの表示が動かない）
  focusCodeLine(path, line) {
    const hits = this.model ? nodesForLine(this.focusNodes(), path, line) : [];
    this.renderer?.setFocusHits?.(hits.map(n => n.id));
    if (hits[0]) this.revealFocusHit(hits[0].id);
    const f = { nodeId: hits[0]?.id ?? null, entityId: hits[0]?.entityId ?? null, path, line, lineEnd: null, from: 'code', project: this.project?.project?.id ?? null };
    this.focus = this.focusBus ? this.focusBus.publish(f) : f;
    return hits;
  }

  // §124 箱の props に台帳（graph）の props を足す。図の箱が path・line を持たず、台帳だけが持つ図があるため
  // （entityId が無い箱は id が台帳の id と同じなら引く）
  withLedgerProps(n) {
    if (!n || (n.props?.path && n.props?.line)) return n;
    const ent = entityById(this.project, n.entityId || n.id);
    return ent?.props ? { ...n, props: { ...ent.props, ...(n.props || {}) } } : n;
  }
  focusNodes() { return (this.model?.nodes || []).map(n => this.withLedgerProps(n)); }

  // §125 1 枠だけの表示の見出し（枠の名前・📌・⧉）。ヘッダや左右の欄は CSS で隠す
  buildSoloBar() {
    this.root.classList.add('de-solo', 'de-solo-' + this.solo);
    const bar = document.createElement('div'); bar.className = 'de-solobar'; bar.dataset.role = 'solo-bar';
    const t = document.createElement('span'); t.className = 'de-solobar-t'; t.textContent = SOLO_KINDS[this.solo];
    this.soloTitle = document.createElement('span'); this.soloTitle.className = 'de-solobar-sub';
    const pin = this.btn('📌', () => { this.focusPinned = !this.focusPinned; pin.classList.toggle('on', this.focusPinned); pin.setAttribute('aria-pressed', String(this.focusPinned)); });
    pin.dataset.role = 'solo-pin'; pin.title = 'ほかの枠の選択に追従しない（固定）'; pin.setAttribute('aria-pressed', 'false');
    bar.append(t, this.soloTitle, pin);
    // 分割の枠の中（iframe）にいるときだけ ⧉ を出す。押すと同じ枠を別の窓で開く
    let framed = false; try { framed = window.parent !== window; } catch { framed = true; }
    if (framed) {
      const pop = this.btn('⧉', () => this.popOutPane(this.solo));
      pop.dataset.role = 'solo-popout'; pop.title = 'この枠を別の窓に出す';
      bar.append(pop);
    }
    this.root.insertBefore(bar, this.body);
  }

  // §125 枠を別の窓で開く（同じ URL に pane・view・node を付ける）。?src の無い図は localStorage で渡す
  // 1 枠だけの表示の URL（同じ URL に pane・view・node を付ける）。?src の無い図は localStorage で渡す
  paneHref(kind, view = this.currentId, node = this.selection?.kind === 'node' ? this.selection.id : null) {
    const u = new URL(location.href);
    for (const k of ['tour', 'step', 'proposals', 'proposal', 'comments']) u.searchParams.delete(k);
    u.searchParams.set('pane', kind);
    if (view) u.searchParams.set('view', view); else u.searchParams.delete('view');
    if (node) u.searchParams.set('node', node); else u.searchParams.delete('node');
    if (!u.searchParams.get('src')) { try { localStorage.setItem(PANE_HANDOFF_KEY, this.projectJSON()); } catch { /* 大きすぎる等 */ } }
    return u.href;
  }

  popOutPane(kind) {
    if (!SOLO_KINDS[kind] || !this.project) return false;
    const w = window.open(this.paneHref(kind), 'de-pane-' + kind, 'popup,width=760,height=900');
    if (!w) { this.setStatus('別の窓を開けませんでした（ポップアップを許可してください）', true); return false; }
    return true;
  }

  // §126 分割表示。iframe 4 枚（§125 の 1 枠表示）を 2 列に並べ、図の画面の上に重ねる
  toggleSplit(on = !this.splitView) {
    saveSplit({ ...readSplit(), on });
    if (on) this.enterSplit(); else this.exitSplit();
  }
  enterSplit() {
    if (this.solo || !this.project || !this.body) return;
    this.exitSplit();
    const entry = this.project.project?.entry;
    const flow = flowViewOf(this.project);
    const left = this.currentId === flow ? (entry || this.currentId) : this.currentId;
    const node = this.selection?.kind === 'node' ? this.selection.id : null;
    const urls = { diagram: this.paneHref('diagram', left, node), flow: this.paneHref('flow', flow || left, node), text: this.paneHref('text', left, node), code: this.paneHref('code', left, node) };
    const mobile = matchMedia('(max-width: 720px)').matches;
    this.splitView = mountSplit(this.body, { urls, state: readSplit(), mobile, onChange: st => saveSplit({ ...st, on: true }) });
    this.splitView.mobile = mobile;
    // §127 携帯 ⇔ PC の幅をまたいだら作り直す（タブ ⇔ 2 列）
    if (!this.splitMq) {
      this.splitMq = matchMedia('(max-width: 720px)');
      this.splitMq.addEventListener?.('change', e => { if (this.splitView && this.splitView.mobile !== e.matches) this.enterSplit(); });
    }
    this.body.classList.add('de-split-on');
    this.splitBtn?.setAttribute('aria-pressed', 'true');
  }
  exitSplit() {
    this.splitView?.destroy(); this.splitView = null;
    this.body?.classList.remove('de-split-on');
    this.splitBtn?.setAttribute('aria-pressed', 'false');
  }

  // §125 URL の view・node を当てる（起動時）。node の箱が今の図に無ければ、その箱のある図へ移る
  applyPaneParams({ view = null, node = null } = {}) {
    if (!this.project) return;
    if (view && view !== this.currentId && this.project.diagrams.some(d => d.meta.id === view)) this.openDiagram(view);
    if (node) {
      const f = { nodeId: node, entityId: node };
      if (!nodeForFocus(this.model.nodes, f) && !(this.solo === 'diagram' || this.solo === 'flow')) {
        const d = this.project.diagrams.find(x => nodeForFocus(x.nodes, { nodeId: node })) || this.project.diagrams.find(x => nodeForFocus(x.nodes, { entityId: node }));
        if (d) this.openDiagram(d.meta.id);
      }
      const n = nodeForFocus(this.model.nodes, f);
      if (n) { this.focusIncoming = true; try { this.select({ kind: 'node', id: n.id }); } finally { this.focusIncoming = false; } }
    }
    if (this.soloTitle) this.soloTitle.textContent = this.model?.meta?.title || '';
    // §126 前回分割していたら分割で開く（携帯は §127 のタブ）
    if (!this.solo && readSplit().on) this.enterSplit();
  }

  // ほかの窓から focus が届いた。📌 中は何もしない
  receiveFocus(f) {
    if (this.focusPinned || !this.model || !f) return;
    if (f.project && this.project?.project?.id && f.project !== this.project.project.id) return;   // 別の図の窓
    // §125 解説・コードの枠は、箱が今の図に無ければその箱のある図へ移る（図の枠は今の図のまま行で引く）
    if (!nodeForFocus(this.model.nodes, f) && (this.solo === 'text' || this.solo === 'code')) {
      const d = this.project.diagrams.find(x => nodeForFocus(x.nodes, { nodeId: f.nodeId }))
        || this.project.diagrams.find(x => nodeForFocus(x.nodes, { entityId: f.entityId }));
      if (d) this.openDiagram(d.meta.id);
    }
    const own = nodeForFocus(this.model.nodes, f);
    const hits = (f.from === 'code' || !own) && f.path && f.line ? nodesForLine(this.focusNodes(), f.path, f.line, { nearest: f.from === 'code' }) : [];
    const n = own || hits[0] || null;
    this.focusIncoming = true;
    try {
      if (n && this.selection?.id !== n.id) this.select({ kind: 'node', id: n.id });
      this.renderer?.setFocusHits?.(hits.map(x => x.id));
    } finally { this.focusIncoming = false; }
    this.focus = f;
  }

  // 光らせた箱が図の欄の外なら、倍率は変えずに中へ寄せる（keepSelectionInView と同じ寄せ方）
  revealFocusHit(id) { this.keepSelectionInView({ kind: 'node', id }); }

  // §84 選んだものが図の欄（携帯で下のシートを開くと上半分に縮む）の外なら、倍率は変えずに中へ寄せる
  keepSelectionInView(target = null) {
    const sel = target || this.selection;
    if (!sel || !this.renderer?.getView || !this.renderer?.setView) return;
    requestAnimationFrame(() => {
      if (!target && this.selection !== sel) return;
      let g = null;
      for (const x of this.viewport.querySelectorAll(`[data-kind="${sel.kind}"]`)) if (x.dataset.id === sel.id) { g = x; break; }
      if (!g) return;
      const r = g.getBoundingClientRect(), vp = this.viewport.getBoundingClientRect();
      if (!vp.height || !vp.width) return;
      // §85 ツアーの再生バーは図の下に被さるので、その上までを「見える範囲」とする
      const bar = this.tourBar && !this.tourBar.hidden ? this.tourBar.getBoundingClientRect() : null;
      const bottom = bar && bar.height && bar.top > vp.top + 60 ? Math.min(vp.bottom, bar.top) : vp.bottom;
      let dx = 0, dy = 0;
      if (r.bottom > bottom - 8) dy = (bottom - 8) - r.bottom;
      if (r.top + dy < vp.top + 8) dy = (vp.top + 8) - r.top;
      if (r.right > vp.right - 8) dx = (vp.right - 8) - r.right;
      if (r.left + dx < vp.left + 8) dx = (vp.left + 8) - r.left;
      if (!dx && !dy) return;
      const v = this.renderer.getView();
      this.renderer.setView({ ...v, x: v.x + dx, y: v.y + dy });
    });
  }

  // ─── waypoint 編集（flat・エッジ選択時のみ） ───
  selectedEdge() {
    return this.selection?.kind === 'edge' ? this.model.edges.find(e => e.id === this.selection.id) : null;
  }

  drawWaypointHandles() {
    if (!this.editable) return;
    this.renderer.world?.querySelector('#de-wp-handles')?.remove();
    this.wpHandles = null;
    const edge = this.selectedEdge();
    if (!edge || this.projection !== 'flat' || this.renderer?._seq) return;   // §152 シーケンス図の矢印に曲げるつまみは無い
    const pts = edgePolyline(this.model, edge);
    if (!pts) return;
    const g = el('g', { id: 'de-wp-handles', 'data-id': edge.id });   // §64 ハンドルからも線が分かるように
    const handles = [];
    const hasWp = !!(edge.waypoints && edge.waypoints.length);
    if (hasWp) {
      edge.waypoints.forEach((w, i) => {
        handles.push({ x: w.x, y: w.y, type: 'wp', idx: i });
        g.appendChild(el('rect', {
          x: w.x - 4.5, y: w.y - 4.5, width: 9, height: 9,
          fill: 'var(--de-select)', stroke: 'var(--de-bg)', 'stroke-width': 1.5, cursor: 'move',
        }));
      });
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2;
      handles.push({ x: mx, y: my, type: 'mid', idx: i });
      // §46 水平の区間は上下へ、垂直の区間は左右へ平行移動できることをカーソルで示す
      const horiz = Math.abs(pts[i].y - pts[i + 1].y) < 0.5, vert = Math.abs(pts[i].x - pts[i + 1].x) < 0.5;
      g.appendChild(el('circle', {
        cx: mx, cy: my, r: 4,
        fill: 'var(--de-bg)', stroke: 'var(--de-select)', 'stroke-width': 1.5,
        cursor: horiz ? 'ns-resize' : vert ? 'ew-resize' : 'copy',
      }));
    }
    this.renderer.world.appendChild(g);
    this.wpHandles = { edge, pts, handles };
  }

  // 掴んだだけで離したとき、経由点を掴む前へ戻す。⚠ 挿入した 1 点だけ消すのでは足りない:
  //   自動ルートの線は掴んだ瞬間に内部点を経由点へ実体化するので、それが残って
  //   「動かしていない線」が手直し（§44）として数えられていた（2026-09-29 実データで 15 本）。
  restoreWaypoints(edge, before) {
    const b = before === undefined ? null : JSON.parse(before);
    if (b) edge.waypoints = b; else delete edge.waypoints;
  }

  // ─── §53 複数選択 ──────────────────────────────────────────────
  // multi は 2 個以上のときだけ持つ（1 個なら普通の単一選択）。selection は「最後に触った 1 個」を指し続ける。
  setMulti(ids) {
    const live = ids.filter(id => nodeById(this.model, id));
    if (!live.length) { this.select(null); return; }
    if (live.length === 1) { this.select({ kind: 'node', id: live[0] }); return; }
    this.multi = live;
    this.select({ kind: 'node', id: live[live.length - 1] }, { keepMulti: true });
    this.setStatus(`${live.length} 個を選択中（ドラッグでまとめて移動・Delete でまとめて削除・書式はまとめて変わる）`);
  }

  toggleMulti(id) {
    const cur = this.multi ? [...this.multi] : (this.selection?.kind === 'node' ? [this.selection.id] : []);
    this.setMulti(cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]);
  }

  selectedNodes() {
    return (this.multi || (this.selection?.kind === 'node' ? [this.selection.id] : [])).map(id => nodeById(this.model, id)).filter(Boolean);
  }

  // ─── §54 コピー＆貼り付け ─────────────────────────────────────────
  // 選んだ箱と、選んだ箱どうしをつなぐ線をまとめて写す。貼るたびに 20 ずつずらし、貼ったものを選んだ状態にする
  // （PowerPoint と同じ: Ctrl+V を続けると階段状に増える）。クリップボードはこのタブの中だけ（OS には出さない）。
  copySelection() {
    const nodes = this.selectedNodes();
    if (!nodes.length) return false;
    const ids = new Set(nodes.map(n => n.id));
    const edges = this.model.edges.filter(e => ids.has(String(e.from).split(':')[0]) && ids.has(String(e.to).split(':')[0]));
    this.clipboard = { nodes: structuredClone(nodes), edges: structuredClone(edges), pasted: 0 };
    this.setStatus(`${nodes.length} 個をコピーしました（Ctrl+V で貼り付け）`);
    return true;
  }

  pasteClipboard() {
    const c = this.clipboard;
    if (!c?.nodes?.length) return false;
    c.pasted += 1;
    const off = 20 * c.pasted, map = new Map();
    for (const src of c.nodes) {
      const n = structuredClone(src);
      for (const k of Object.keys(n)) if (k.startsWith('__')) delete n[k];   // 派生・自動配置の印は写さない
      delete n.entityId;                                                     // 台帳の実体は 1 つ。写しは図だけの箱
      n.id = freshId(this.model, 'n'); n.x = src.x + off; n.y = src.y + off;
      map.set(src.id, n.id);
      this.model.nodes.push(n);
    }
    const remap = (ref) => { const [id, port] = String(ref).split(':'); return port ? `${map.get(id)}:${port}` : map.get(id); };
    for (const src of c.edges) {
      const e = structuredClone(src);
      for (const k of Object.keys(e)) if (k.startsWith('__')) delete e[k];
      e.id = freshId(this.model, 'e'); e.from = remap(src.from); e.to = remap(src.to);
      if (e.waypoints) e.waypoints = e.waypoints.map(w => ({ x: w.x + off, y: w.y + off }));
      this.model.edges.push(e);
    }
    this.commit();
    this.setMulti([...map.values()]);
    this.setStatus(`${map.size} 個を貼り付けました`);
    return true;
  }

  // ─── §54 整列（2 個以上）・等間隔（3 個以上）─────────────────────────────
  // 基準は選んだ箱全体の外接矩形（PowerPoint の「選択したオブジェクトを揃える」と同じ）。
  align(how) {
    const ns = this.selectedNodes();
    if (ns.length < 2 || !this.canEditGeometry) return false;
    const L = Math.min(...ns.map(n => n.x)), R = Math.max(...ns.map(n => n.x + n.w));
    const T = Math.min(...ns.map(n => n.y)), B = Math.max(...ns.map(n => n.y + n.h));
    const by = {
      left: n => { n.x = L; }, right: n => { n.x = R - n.w; }, center: n => { n.x = Math.round((L + R) / 2 - n.w / 2); },
      top: n => { n.y = T; }, bottom: n => { n.y = B - n.h; }, middle: n => { n.y = Math.round((T + B) / 2 - n.h / 2); },
    };
    if (how === 'hspace' || how === 'vspace') {
      if (ns.length < 3) return false;
      const H = how === 'hspace', key = H ? 'x' : 'y', size = H ? 'w' : 'h';
      const sorted = [...ns].sort((a, b) => a[key] - b[key]);
      const first = sorted[0], last = sorted[sorted.length - 1];
      const span = last[key] + last[size] - first[key];
      const gap = (span - sorted.reduce((s, n) => s + n[size], 0)) / (sorted.length - 1);
      let cur = first[key];
      for (const n of sorted) { n[key] = Math.round(cur); cur += n[size] + gap; }
    } else if (by[how]) ns.forEach(by[how]);
    else return false;
    ns.forEach(n => this.markHandPlaced(n));
    this.commit();
    this.renderInspector();
    return true;
  }

  // ─── §54 重なり順（同じ層の中の並び順＝描画順）─────────────────────────────
  // front / back は端まで、forward / backward は 1 つずつ。複数選択はまとめて（互いの順は保つ）。
  reorder(how) {
    const ns = this.selectedNodes();
    if (!ns.length) return false;
    const sel = new Set(ns.map(n => n.id));
    const arr = this.model.nodes;
    if (how === 'front' || how === 'back') {
      const picked = arr.filter(n => sel.has(n.id)), rest = arr.filter(n => !sel.has(n.id));
      this.model.nodes = how === 'front' ? [...rest, ...picked] : [...picked, ...rest];
    } else {
      const step = how === 'forward' ? 1 : -1;
      const idx = arr.map((n, i) => (sel.has(n.id) ? i : -1)).filter(i => i >= 0);
      for (const i of step > 0 ? idx.reverse() : idx) {
        const j = i + step;
        if (j < 0 || j >= arr.length || sel.has(arr[j].id)) continue;
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    }
    this.commit();
    this.renderer.setSelection?.(this.selection, this.multi);
    this.setStatus({ front: '最前面へ', back: '最背面へ', forward: '1 つ前へ', backward: '1 つ後ろへ' }[how] || '');
    return true;
  }

  // Inspector に出す「配置」の区画（整列は 2 個以上・等間隔は 3 個以上で押せる）
  renderArrange(box, count) {
    box.insertAdjacentHTML('beforeend', '<h3>Arrange</h3>');
    const row = (items) => {
      const r = document.createElement('div'); r.className = 'de-arrange-row';
      for (const [glyph, title, fn, on] of items) {
        const b = this.btn(glyph, fn); b.title = title; b.classList.add('de-btn-mini'); b.disabled = !on;
        b.dataset.arrange = title; r.appendChild(b);
      }
      box.appendChild(r);
    };
    const two = count >= 2, three = count >= 3;
    row([['⇤', 'Align left', () => this.align('left'), two], ['↔', 'Align center', () => this.align('center'), two], ['⇥', 'Align right', () => this.align('right'), two],
      ['⤒', 'Align top', () => this.align('top'), two], ['↕', 'Align middle', () => this.align('middle'), two], ['⤓', 'Align bottom', () => this.align('bottom'), two]]);
    row([['⋯', 'Distribute horizontally', () => this.align('hspace'), three], ['⋮', 'Distribute vertically', () => this.align('vspace'), three]]);
    row([['⇈', 'Bring to front (Ctrl+Shift+])', () => this.reorder('front'), true], ['↑', 'Bring forward (Ctrl+])', () => this.reorder('forward'), true],
      ['↓', 'Send backward (Ctrl+[)', () => this.reorder('backward'), true], ['⇊', 'Send to back (Ctrl+Shift+[)', () => this.reorder('back'), true]]);
  }

  // ─── §53 サイズ変更ハンドル（選んだ 1 個の箱・2D・編集可のとき）───────────────────────
  resizeHandleSpots(n) {
    const dy = this.renderer.dyOf?.(n.layer) || 0;
    const x0 = n.x, y0 = n.y + dy, x1 = n.x + n.w, y1 = n.y + n.h + dy, xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
    return [['nw', x0, y0], ['n', xm, y0], ['ne', x1, y0], ['e', x1, ym], ['se', x1, y1], ['s', xm, y1], ['sw', x0, y1], ['w', x0, ym]];
  }

  drawResizeHandles() {
    this.renderer?.world?.querySelector('#de-rs-handles')?.remove();
    this.rsHandles = null;
    if (!this.editable || !this.canEditGeometry || this.projection !== 'flat' || this.multi?.length > 1) return;
    if (this.renderer?._proc || this.renderer?._seq) return;   // §151 工程線・§152 シーケンス図に大きさのつまみは無い
    if (this.selection?.kind !== 'node') return;
    const n = nodeById(this.model, this.selection.id);
    if (!n || n.__derived || n.collapsed) return;
    const k = this.renderer.getView?.().k || 1, s0 = this._pointerType === 'touch' ? 16 : 8, s = (this.memo ? Math.max(6, Math.min(s0, Math.min(n.w, n.h) * k / 4)) : s0) / k;   // §163 小さく見える箱ではつまみも小さく（箱が隠れない）
    // §64 ハンドルにも箱の id を持たせる（埋め込み表示のコメントは付けた要素の CSS セレクタを持ってくる。
    // 選択中はハンドルの上に付くことがあるので、ハンドルからも箱が分かるように）
    const ids = { 'data-id': n.id, ...(n.entityId ? { 'data-entity': n.entityId } : {}) };
    const g = el('g', { id: 'de-rs-handles', ...ids, ...(n.rotate ? { transform: `rotate(${n.rotate} ${n.x + n.w / 2} ${n.y + n.h / 2 + (this.renderer.dyOf?.(n.layer) || 0)})` } : {}) });   // §163 回した箱はつまみも一緒に回す
    const CUR = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };
    for (const [dir, x, y] of this.resizeHandleSpots(n)) {
      g.appendChild(el('rect', { class: 'de-rs-handle', ...ids, 'data-dir': dir, x: x - s / 2, y: y - s / 2, width: s, height: s, cursor: CUR[dir] }));
    }
    this.renderer.world.appendChild(g);
    this.rsHandles = { id: n.id };
  }

  // §163 回した箱（rotate）の上の点を、回す前の向きへ戻す（つまみの当たりと大きさ変えに使う）
  unrotatePoint(n, p) {
    if (!n?.rotate) return p;
    const t = -n.rotate * Math.PI / 180, cx = n.x + n.w / 2, cy = n.y + n.h / 2 + (this.renderer.dyOf?.(n.layer) || 0), dx = p.x - cx, dy = p.y - cy;
    return { x: cx + dx * Math.cos(t) - dy * Math.sin(t), y: cy + dx * Math.sin(t) + dy * Math.cos(t) };
  }

  hitResizeHandle(clientX, clientY) {
    if (!this.rsHandles) return null;
    const n = nodeById(this.model, this.rsHandles.id);
    if (!n) return null;
    const p = this.unrotatePoint(n, this.renderer.toLogical(clientX, clientY));
    const tol = (this._pointerType === 'touch' ? 18 : 7) / (this.renderer.getView?.().k || 1);
    for (const [dir, x, y] of this.resizeHandleSpots(n)) {
      if (Math.abs(p.x - x) <= tol && Math.abs(p.y - y) <= tol) return { id: n.id, dir };
    }
    return null;
  }

  // 掴んだ辺・角だけを動かす（反対側は固定）。最小 20。円は真円のまま（大きい方の変化に合わせる）
  resizeTo(e) {
    const d = this.drag, n = nodeById(this.model, d.id), o = d.orig;
    const p = this.unrotatePoint(n, this.renderer.toLogical(e.clientX, e.clientY));
    const g = this.model.meta.grid, MIN = 20;
    let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
    const dy = this.renderer.dyOf?.(n.layer) || 0, py = p.y - dy;
    if (d.dir.includes('w')) x0 = Math.min(snap(p.x, g), x1 - MIN);
    if (d.dir.includes('e')) x1 = Math.max(snap(p.x, g), x0 + MIN);
    if (d.dir.includes('n')) y0 = Math.min(snap(py, g), y1 - MIN);
    if (d.dir.includes('s')) y1 = Math.max(snap(py, g), y0 + MIN);
    let w = x1 - x0, h = y1 - y0;
    if (n.type === 'circle') {
      const side = (d.dir.length === 1 ? (d.dir === 'n' || d.dir === 's' ? h : w) : Math.max(w, h));
      if (d.dir.includes('w')) x0 = x1 - side; else x1 = x0 + side;
      if (d.dir.includes('n')) y0 = y1 - side; else y1 = y0 + side;
      w = h = side;
    }
    Object.assign(n, { x: x0, y: y0, w, h });
    d.moved = true;
    this.renderer.update(this.model);
  }

  // §46 区間 i（pts[i]→pts[i+1]）を平行移動する準備。水平/垂直でなければ null（頂点追加に回す）。
  // 箱につながる端の区間は、端点に同じ点を 1 つ足してから動かす＝ポートから短い足が出て、
  // 線は箱から離れない。動かすのは区間の両端の経由点の、区間に垂直な座標だけ。
  beginSegmentMove(edge, i) {
    const pts = this.wpHandles?.pts;
    if (!pts || !pts[i + 1]) return null;
    const a = pts[i], b = pts[i + 1];
    const axis = Math.abs(a.y - b.y) < 0.5 ? 'y' : Math.abs(a.x - b.x) < 0.5 ? 'x' : null;
    if (!axis || Math.hypot(a.x - b.x, a.y - b.y) < 1) return null;
    const before = JSON.stringify(edge.waypoints || null);
    const wps = pts.slice(1, -1).map(p => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    let ia = i - 1, ib = i;                          // pts の添字 → waypoints の添字
    if (i === 0) { wps.unshift({ x: Math.round(a.x), y: Math.round(a.y) }); ia = 0; ib = 1; }
    if (i + 1 === pts.length - 1) { wps.push({ x: Math.round(b.x), y: Math.round(b.y) }); ib = wps.length - 1; }
    edge.waypoints = wps;
    return { mode: 'segment', edge, axis, idx: [ia, ib], before };
  }

  hitWaypointHandle(clientX, clientY) {
    if (!this.wpHandles) return null;
    const p = this.renderer.toLogical(clientX, clientY);
    const tol = 8 / this.renderer.getView().k;
    for (const h of this.wpHandles.handles.filter(h => h.type === 'wp')) {
      if (Math.hypot(p.x - h.x, p.y - h.y) <= tol) return h;
    }
    for (const h of this.wpHandles.handles.filter(h => h.type === 'mid')) {
      if (Math.hypot(p.x - h.x, p.y - h.y) <= tol) return h;
    }
    return null;
  }

  // ─── インスペクタ ───
  renderInspector() {
    if (!this.inspector) return;
    const box = this.inspector;
    const stlFocus = this.stlOpen && box.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
    box.innerHTML = '<h3>Inspector</h3>';
    delete box.dataset.proposal;
    // §11.3: 提案を選んでいる間は右ペインが提案詳細になる（✕ / タブ離脱 / 別提案で元へ戻る）
    if (this.proposalSel && this.selectedProposal()) {
      // 折りたたみ（makeInspectorCollapsible）は通さない。op 一覧が既定 closed で隠れると
      // 「✓ / ✗ を付ける」という唯一の目的が最初のクリックの前に達成できなくなるため。
      this.renderProposalDetail(box);
      return;
    }
    delete box.dataset.codeView;
    delete box.dataset.stl;
    if (this.stlOpen) { this.renderStlInspector(box, stlFocus); return; }   // §78 STL を開いている間は右ペインが STL の欄
    // §125 コードだけの枠は常にコード（開けない箱・未選択なら案内）
    if (this.solo === 'code') {
      this.codeView = true;
      const n = this.selection?.kind === 'node' ? nodeById(this.model, this.selection.id) : null;
      let t = n && openTargetOf(this.project, n);
      // 掘り先（href・link）を持つ箱や、path を台帳だけが持つ箱でも、ソースの path があればそのコードを出す
      if (n && !isCodeTarget(t)) { const r = this.withLedgerProps(n); t = openTargetOf(this.project, { ...r, entityId: undefined, href: '', props: { ...(r.props || {}), href: '' } }); }
      if (t && isCodeTarget(t)) { this.renderCodeView(box, n, t); return; }
      box.innerHTML = '';
      const h = document.createElement('div'); h.className = 'de-help'; h.dataset.role = 'solo-code-empty';
      h.textContent = n ? `「${n.label || n.id}」には開けるコードがありません。` : '箱を選ぶと（ほかの枠で選んでも）、ここにその箱のコードが出ます。';
      box.append(h);
      return;
    }
    if (!this.selection) {
      this.codeView = false;   // §68 選択を外したら説明欄へ戻る
      this.renderViewSummary(box);
      return;
    }
    // §68 コード表示中は、選んだ箱のコードを右ペインに出す（開けない箱なら説明欄へ戻る）
    if (this.codeView && this.selection.kind === 'node' && !(this.multi?.length > 1)) {
      const n = nodeById(this.model, this.selection.id);
      const t = n && openTargetOf(this.project, n);
      if (t && isCodeTarget(t)) { this.renderCodeView(box, n, t); return; }
      this.codeView = false;
    }
    // §53 複数選択: 書式だけを出し、全員にまとめて効かせる（値の表示は最後に選んだ 1 個のもの）
    if (this.multi?.length > 1) {
      const nodes = this.selectedNodes();
      const prim = nodeById(this.model, this.selection.id) || nodes[0];
      box.insertAdjacentHTML('beforeend', `<div class="de-help" data-role="multi-count"><b>${nodes.length} selected</b> — formatting here applies to all of them</div>`);
      if (this.canEditContent && prim) {
        const field = (label, value, apply, tag = 'input', opts = null) => {
          const l = document.createElement('label'); l.textContent = label;
          const i = document.createElement(tag);
          if (tag === 'select') for (const o of opts) {
            const e = document.createElement('option'); e.value = o; e.textContent = o || '(none)';
            if (o === (value ?? '')) e.selected = true;
            i.appendChild(e);
          } else i.value = value ?? '';
          i.addEventListener('change', () => { apply(i.value); nodes.forEach(n => this.markHandPlaced(n)); this.commit(); this.renderInspector(); });
          box.append(l, i);
        };
        this.renderFormat(box, 'node', prim, field, nodes);
        this.renderArrange(box, nodes.length);
      }
      this.makeInspectorCollapsible(box);
      return;
    }
    const { kind, id } = this.selection;
    const obj = kind === 'node' ? nodeById(this.model, id)
      : kind === 'edge' ? this.model.edges.find(e => e.id === id)
      : this.model.groups.find(g => g.id === id);
    if (!obj) return;
    // GRAPH_CONTRACT.md §8: 要約4項目（種類/階層/種別/説明）は常時表示・先頭固定（折りたためない）。
    // §52 例外: 人が描いている図（手描き・錠を外している）では先頭を「書式」にし、要約は末尾の「情報」へ回す。
    //   描いている人にとって「エンティティ / 階層 / 公開範囲」は先頭に要らない（実測: 円を置くと最初に出ていた）。
    // 「描く図」＝graph から選ぶ図（select を持つ: dir / imports など）でも生成図でもない、純粋に手で描いた図
    const drawing = this.canEditContent && !this.isGenerated && !this.model.select && (kind === 'node' || kind === 'edge');
    // §110 読むもの（説明か台帳の実体）がある箱は、描く図でも「情報」を先頭に出す（コードマップの箱を錠を外して触ると、
    //   説明が書式・配置の下に沈んでいた）。読むものの無い手描きの図形は §52 のまま書式が先頭
    const infoFirst = drawing && !!(obj.description || obj.entityId || entityById(this.project, obj.id)?.description);
    if (infoFirst) { box.insertAdjacentHTML('beforeend', '<h3 data-key="InfoTop">Info</h3>'); this.renderSummary(box, kind, id, obj); }
    if (!drawing) this.renderSummary(box, kind, id, obj);
    if (kind === 'node' || kind === 'edge') this.renderComments(box, kind, obj);   // §77 要約の直下（描く図では先頭）

    const field = (label, value, apply, tag = 'input', opts = null) => {
      const l = document.createElement('label'); l.textContent = label;
      const i = document.createElement(tag);
      if (tag === 'select') for (const o of opts) {
        const e = document.createElement('option'); e.value = o; e.textContent = o || '(none)';
        if (o === (value ?? '')) e.selected = true;
        i.appendChild(e);
      } else i.value = value ?? '';
      i.addEventListener('change', () => { apply(i.value); if (kind === 'node') this.markHandPlaced(obj); this.commit(); this.renderInspector(); });
      box.append(l, i);
    };

    // §24 右ペインは「読む」が既定。編集欄は錠を外したときだけ出す。
    //
    // なぜ: 実測（2026-09-20・ある実リポジトリの ~scope/kas を選択し全セクションを開いた状態）で、
    // 読むための行が 7 に対し編集欄が 23 あり、読み手に必要な情報が埋もれていた。しかも
    //   - 907 ノード中 priority / rationale / verification / refPath は **0 件**、status は 4 件
    //   - `type` `provenance` `status` `description` `name/label` の 5 組が「基本」と
    //     「台帳エンティティ」の両方に出ていた（前者は図ローカルの投影、後者は graph.nodes の正本）
    //   - **生成ビューでは図ローカル側の編集は保存時に捨てられる**（__derived は stripDerived で消える）
    // ＝ 使えない欄・効かない欄が読む邪魔をしていた。錠（既定 ON）はもともと
    // 「読んでいる状態」を表しているので、同じ錠を編集欄の出し分けにも使う。
    const editing = this.canEditContent;
    if (!editing) {
      const why = this.isGenerated
        ? 'この図は抽出器が作る生成ビューです。箱と線は graph から毎回作り直されるので、ここでの編集は保存されません（形を変えるなら rules / overlay を直す）。'
        : '読み取りモードです。編集するには L キーか錠アイコンでロックを解除してください。';
      box.insertAdjacentHTML('beforeend', `<div class="de-help" style="margin-top:10px">${why}</div>`);
      if (kind === 'node') { this.renderRelations(box, id); this.renderEntityTrace(box, obj); }
      this.makeInspectorCollapsible(box);
      return;
    }

    if (drawing) this.renderFormat(box, kind, obj, field);
    if (drawing && kind === 'node') this.renderArrange(box, 1);   // §54 1 個でも重なり順は使う
    box.insertAdjacentHTML('beforeend', drawing ? (kind === 'node' ? '<h3>3D &amp; Icon</h3>' : '<h3>Details</h3>') : '<h3>基本</h3>');
    box.insertAdjacentHTML('beforeend', `<div class="de-help">${kind}: <b>${id}</b></div>`);
    if (!drawing) field('label', obj.label, v => { obj.label = v; ownField(obj, 'label'); });
    if (kind === 'node' && drawing) {
      // 3D・アイコン → 詳細 の順。図形・文字・色・サイズは上の「書式」
      this.iconPicker(box, obj);
      field('shape3d（3D形状）', obj.shape3d || '', v => obj.shape3d = v || undefined, 'select', ['', ...SHAPE3D_NAMES]);
      box.insertAdjacentHTML('beforeend', '<h3>Details</h3>');
      field('sublabel', obj.sublabel, v => obj.sublabel = v || undefined);
    }
    if (kind === 'node' && !drawing) {
      field('sublabel', obj.sublabel, v => obj.sublabel = v || undefined);
      // §24 type の正本は台帳（graph.nodes）側。裏打ちのあるノードでは「台帳エンティティ」に
      // 同じ `type` が出るので、ここには出さない（同じ名前の欄が 2 つあり、片方は
      // この図だけ・もう片方は全図という違いが名前からは読めなかった）。
      // label は台帳の `name（名称）` と名前が別なので、この図だけの言い換えとして残す。
      if (!(obj.entityId && entityById(this.project, obj.entityId))) {
        field('type', obj.type, v => obj.type = v, 'select', NODE_TYPES_LIST);
      }
      this.iconPicker(box, obj);
      field('shape3d（3D形状）', obj.shape3d || '', v => obj.shape3d = v || undefined, 'select', ['', ...SHAPE3D_NAMES]);
      field('w', obj.w, v => obj.w = +v || obj.w);
      field('h', obj.h, v => obj.h = +v || obj.h);
    }
    if (kind === 'node') {
      field('accent', obj.style?.accent ? 'yes' : 'no', v => {
        obj.style = obj.style || {};
        obj.style.accent = v === 'yes' || undefined;
      }, 'select', ['no', 'yes']);
      // ドリルダウンリンク
      const others = this.project.diagrams.map(d => d.meta.id).filter(x => x !== this.currentId);
      field('link（図へ遷移）', obj.link || '', v => obj.link = v || undefined, 'select', ['', ...others]);
      field('href（外部URL）', obj.href || '', v => obj.href = v || undefined);
      if (obj.link) {
        const lb = this.btn(`↗ ${obj.link} を開く`, () => this.goToDiagram(obj.link));
        lb.style.marginTop = '8px';
        box.appendChild(lb);
      }
      // ポート追加/削除
      const pb = this.btn('+ port', () => {
        obj.ports = obj.ports || [];
        obj.ports.push({ id: `p${obj.ports.length + 1}`, side: 'right', offset: 0.5, kind: 'inout' });
        this.commit(); this.renderInspector();
      });
      const pd = this.btn('- port', () => {
        obj.ports?.pop(); this.commit(); this.renderInspector();
      });
      pb.style.marginTop = '8px'; pd.style.marginTop = '8px'; pd.style.marginLeft = '6px';
      box.append(pb, pd);
      this.renderNodeProps(box, obj, field);
      this.renderRelations(box, id);
      this.renderEntityTrace(box, obj);
      this.renderEntityEditor(box, obj);
      this.renderPromote(box, obj);
    }
    if (kind === 'edge') {
      field('rel（型付き関係）', obj.rel || '', v => {
        if (v) {
          obj.rel = v;
          // rel の意味に対応する見た目を自動適用（明示 preset/arrow はここでリセット）
          Object.assign(obj, { arrowStart: 'none', arrowEnd: 'none', line: 'solid' }, EDGE_PRESETS[REL_PRESETS[v]] || {});
          delete obj.preset;
        } else {
          delete obj.rel;
        }
      }, 'select', ['', ...REL_NAMES]);
      if (!drawing) field('preset（見た目）', obj.preset || '', v => {
        if (v) {
          obj.preset = v;
          Object.assign(obj, { arrowStart: 'none', arrowEnd: 'none', line: 'solid' }, EDGE_PRESETS[v]);
        } else {
          delete obj.preset;
        }
      }, 'select', ['', ...EDGE_PRESET_NAMES]);
      if (!drawing) {
        field('kind（経路）', obj.kind, v => obj.kind = v, 'select', EDGE_KINDS);
        field('arrowStart', obj.arrowStart, v => { obj.arrowStart = v; delete obj.preset; }, 'select', ARROW_HEAD_NAMES);
        field('arrowEnd', obj.arrowEnd, v => { obj.arrowEnd = v; delete obj.preset; }, 'select', ARROW_HEAD_NAMES);
        field('line', obj.line, v => { obj.line = v; delete obj.preset; }, 'select', LINE_STYLE_NAMES);
      }
      field('accent', obj.style?.accent ? 'yes' : 'no', v => {
        obj.style = obj.style || {};
        obj.style.accent = v === 'yes' || undefined;
      }, 'select', ['no', 'yes']);
      if (obj.waypoints?.length) {
        const wb = this.btn(`経由点 ${obj.waypoints.length} 個をクリア`, () => {
          delete obj.waypoints; this.commit(); this.renderInspector();
        });
        wb.style.marginTop = '8px';
        box.appendChild(wb);
      }
      this.renderEdgePromote(box, obj);
    }
    if (drawing && !infoFirst) { box.insertAdjacentHTML('beforeend', '<h3>Info</h3>'); this.renderSummary(box, kind, id, obj); }
    this.makeInspectorCollapsible(box);
  }

  // ─── §52 書式（PowerPoint の「図形の書式」に当たるもの）────────────────────────
  // 値は style に持つ（fill / stroke / strokeWidth / dash / textColor / fontSize / bold）。描画は flat_svg の
  // paint() がインラインスタイルで当てる（CSS のクラス指定に負けないように）。3D も fill / stroke を引き継ぐ。
  renderFormat(box, kind, obj, field, targets = [obj]) {   // §53 targets＝複数選択ならまとめて効く
    box.insertAdjacentHTML('beforeend', '<h3>Format</h3>');
    const stOf = (t) => (t.style = t.style || {});
    const setStyle = (key, v) => targets.forEach(t => { if (v === '' || v === undefined || v === null) { if (t.style) delete t.style[key]; } else stOf(t)[key] = v; });
    const color = (label, key, dflt, { none = false } = {}) => {
      const l = document.createElement('label'); l.textContent = label;
      const row = document.createElement('div'); row.className = 'de-color-row';
      const i = document.createElement('input'); i.type = 'color'; i.dataset.styleKey = key;
      const cur = obj.style?.[key];
      i.value = /^#[0-9a-f]{6}$/i.test(cur || '') ? cur : dflt;
      const state = document.createElement('span'); state.className = 'de-color-state';
      state.textContent = cur ? (cur === 'none' ? 'None' : cur) : 'Default';
      i.addEventListener('input', () => { setStyle(key, i.value); state.textContent = i.value; this.renderer.update(this.model); });
      i.addEventListener('change', () => { setStyle(key, i.value); this.commit(); });
      const reset = this.btn('Default', () => { setStyle(key, ''); this.commit(); this.renderInspector(); });
      reset.classList.add('de-btn-mini');
      row.append(i, state, reset);
      if (none) {
        const nb = this.btn('None', () => { setStyle(key, 'none'); this.commit(); this.renderInspector(); });
        nb.classList.add('de-btn-mini'); row.append(nb);
      }
      box.append(l, row);
    };
    const DASH = { Solid: '', Dashed: '6 4', Dotted: '2 3', 'Long dash': '12 5' };
    const dashName = (v) => Object.keys(DASH).find(k => DASH[k] === (v || '')) || 'Solid';
    if (kind === 'node') {
      field('Shape', obj.type || 'block', v => targets.forEach(t => { t.type = v; ownField(t, 'type'); }), 'select', NODE_TYPES_LIST);
      if (targets.length === 1) field('Text', obj.label, v => { obj.label = v; ownField(obj, 'label'); });
      color('Fill', 'fill', '#ffffff', { none: true });
      color('Line color', 'stroke', '#333333', { none: true });
      field('Line width', String(obj.style?.strokeWidth ?? ''), v => setStyle('strokeWidth', v === '' ? '' : Number(v)), 'select', ['', '0.5', '1', '1.5', '2', '3', '4', '6']);
      field('Line style', dashName(obj.style?.dash), v => setStyle('dash', DASH[v]), 'select', Object.keys(DASH));
      color('Text color', 'textColor', '#222222');
      field('Font size', String(obj.style?.fontSize ?? ''), v => setStyle('fontSize', v === '' ? '' : Number(v)), 'select', ['', '10', '12', '14', '16', '18', '20', '24', '28', '32', '40']);
      field('Bold', obj.style?.bold ? 'Yes' : 'No', v => setStyle('bold', v === 'Yes' ? true : ''), 'select', ['No', 'Yes']);
      field('Width', obj.w, v => targets.forEach(t => { t.w = +v || t.w; }));
      field('Height', obj.h, v => targets.forEach(t => { t.h = +v || t.h; }));
    } else {
      field('Relation', obj.preset || '', v => {
        if (v) { obj.preset = v; Object.assign(obj, { arrowStart: 'none', arrowEnd: 'none', line: 'solid' }, EDGE_PRESETS[v]); }
        else delete obj.preset;
      }, 'select', ['', ...EDGE_PRESET_NAMES]);
      field('Route', obj.kind, v => obj.kind = v, 'select', EDGE_KINDS);
      field('Label', obj.label, v => obj.label = v);
      color('Line color', 'stroke', '#333333');
      field('Line width', String(obj.style?.strokeWidth ?? ''), v => setStyle('strokeWidth', v === '' ? '' : Number(v)), 'select', ['', '0.5', '1', '1.5', '2', '3', '4', '6']);
      field('Line style', obj.line, v => { obj.line = v; delete obj.preset; }, 'select', LINE_STYLE_NAMES);
      field('Start arrow', obj.arrowStart, v => { obj.arrowStart = v; delete obj.preset; }, 'select', ARROW_HEAD_NAMES);
      field('End arrow', obj.arrowEnd, v => { obj.arrowEnd = v; delete obj.preset; }, 'select', ARROW_HEAD_NAMES);
    }
  }

  // ─── Summary（GRAPH_CONTRACT.md §8）: 種類/階層/種別/説明を常時表示・先頭固定（折りたたまない） ───
  summaryRow(labelText, value) {
    const row = document.createElement('div'); row.className = 'de-inspsum-row';
    const k = document.createElement('div'); k.className = 'de-inspsum-k'; k.textContent = labelText;
    const v = document.createElement('div'); v.className = 'de-inspsum-v'; v.textContent = value;
    row.append(k, v);
    return row;
  }

  // 説明（インライン編集・auto-grow）。graph-backed（entityId/edge.relationId）は台帳側の
  // props.description へ書いて rebuildLedger（全図へ反映）。lifted エッジ（relationId 無し＝
  // 複数 relation の集約で単一の台帳先を持たない）と diagram-local はそのオブジェクト自身の
  // props.description へ書いて commit（この図のみ）。label は互換のため英語プレフィクスを維持
  // （mbse2 の verify がラベルテキスト 'description' 前方一致＋nextElementSibling で検出する）。
  // §9 説明の来歴バッジ。source=抽出器がリポジトリから機械的に取った / ai=AI 生成（basis 不一致なら要再確認）/
  // human=人が書いた。来歴を持たない説明（旧データ）はバッジを出さない。
  descriptionBadge(props) {
    if (!props || !props.description) return null;
    const src = props.descriptionSource;
    const spec = src === 'source'
      ? { text: '✓ 抽出', cls: 'source', tip: 'source: リポジトリ（README / 先頭コメント / frontmatter 等）から機械的に取った説明。元が変われば再抽出で作り直される。' }
      : src === 'ai'
        ? (props.descriptionStale
          ? { text: '⚠ AI・要再確認', cls: 'stale', tip: 'ai（要再確認）: AI が書いた説明。もとになったファイルの内容が書かれた当時から変わっている（descriptionBasis 不一致）。読み直して直す。' }
          : { text: '▲ AI', cls: 'ai', tip: 'ai: AI が書いた説明。overlay に保存され、再抽出しても消えない。' })
        : src === 'human'
          ? { text: '✎ 人', cls: 'human', tip: 'human: 人が書いた説明。再抽出でも AI でも上書きしない。' }
          : null;
    if (!spec) return null;
    const b = document.createElement('span');
    b.className = 'de-desc-badge de-desc-badge-' + spec.cls;
    b.dataset.source = spec.cls;
    b.textContent = spec.text;
    b.title = spec.tip;
    return b;
  }

  descriptionRow(kind, obj) {
    const row = document.createElement('div'); row.className = 'de-inspsum-row de-inspsum-desc';
    const l = document.createElement('label'); l.className = 'de-inspsum-k'; l.textContent = 'description（説明）';
    const ta = document.createElement('textarea'); ta.className = 'de-desc-input'; ta.rows = 1;
    ta.placeholder = '説明を追加…';
    let target = obj, isGraph = false;
    if (kind === 'node' && obj.entityId) {
      const ent = entityById(this.project, obj.entityId);
      if (ent) { target = ent; isGraph = true; }
    } else if (kind === 'edge' && obj.relationId) {
      const rel = relationById(this.project, obj.relationId);
      if (rel) { target = rel; isGraph = true; }
    }
    ta.value = target?.props?.description || '';
    // box-sizing:border-box なので枠線 2px を足す（足さないと折り返した最終行が数 px 欠ける）
    const grow = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
    ta.addEventListener('input', grow);
    ta.addEventListener('change', () => {
      const v = ta.value.trim();
      const before = target.props?.description || '';
      target.props = target.props || {};
      if (v) {
        target.props.description = v;
        // 人が触った説明は human 層へ（§9.1）。⚠ は解消し、basis は「人が見た版」の記録として残す。
        if (v !== before) {
          target.props.descriptionSource = 'human';
          delete target.props.descriptionStale;
        }
      } else {
        delete target.props.description;
        delete target.props.descriptionSource;
        delete target.props.descriptionBasis;
        delete target.props.descriptionStale;
      }
      if (!Object.keys(target.props).length) delete target.props;
      if (isGraph) { this.rebuildLedger(); } // 内部で select() → renderInspector（バッジも張り直る）
      else { this.commit(); this.renderInspector(); }
    });
    // バッジはテキストの「後」に置く（label.nextElementSibling が textarea である前提の
    // 既存チェック mbse2 を壊さないため。CSS で値の列へ回り込ませる）
    row.append(l, ta);
    // §112 ツアーと説明欄を共用する: この箱を指すツアーの歩の説明（note・say）があれば説明の下に出し、🔊 で読み上げる
    if (kind === 'node') {
      const tn = this.tourNoteFor(obj);
      const desc = String(target?.props?.description || '').trim();
      if (tn?.note && tn.note.trim() !== desc) {
        const t = document.createElement('div'); t.className = 'de-desc-tour'; t.dataset.role = 'desc-tour';
        const k = document.createElement('span'); k.className = 'de-desc-tour-k'; k.textContent = `TOUR · ${tn.tour}`;
        const v = document.createElement('div'); v.className = 'de-desc-tour-v'; v.textContent = tn.note;
        t.append(k, v); row.append(t);
      }
      const title = String(langText(obj.label || target?.name || obj.id)).replace(/\s*\n\s*/g, ' ');
      // 読む文: 箱の props.say（データ側が書く読み上げ文）→ ツアーの歩の say → 「題。説明」を整えたもの
      const ownSay = [target?.props?.say, obj.props?.say].find(x => typeof x === 'string' && x.trim()) || '';
      const speech = tourSpeech({ say: ownSay || tn?.say || '', title, note: desc || tn?.note || '' });
      if (speech && typeof window !== 'undefined' && window.speechSynthesis) {
        const sp = document.createElement('button'); sp.type = 'button'; sp.className = 'de-desc-speak'; sp.dataset.role = 'desc-speak';
        const on = () => this._descSpeaking === obj.id;
        const paint = () => { sp.textContent = on() ? '■' : '🔊'; sp.title = on() ? '読み上げを止める' : '説明を読み上げる（ツアーと同じ声）'; sp.setAttribute('aria-pressed', String(on())); };
        sp.addEventListener('click', () => { if (on()) this.speakStop(); else this.speakText(speech, obj.id, paint); paint(); });
        paint(); l.append(sp);
      }
    }
    const badge = this.descriptionBadge(target?.props);
    if (badge) row.append(badge);
    // §72 AI に頼む（依頼文をコピーするだけ。説明はここでは書き換えない）
    if (kind === 'node') {
      const ask = this.btn('AI に頼む', () => this.copyDescribeRequest([obj], 'この箱'));
      ask.classList.add('de-btn-mini', 'de-desc-ask'); ask.dataset.role = 'desc-ask';
      ask.title = 'この箱の説明を AI に頼む依頼文をコピー（周りの箱・ソースの場所・掘り下げ先を入れる）';
      row.append(ask);
    }
    requestAnimationFrame(grow);
    return row;
  }

  renderSummary(box, kind, id, obj) {
    const wrap = document.createElement('div'); wrap.className = 'de-inspsummary';
    if (kind === 'group') {
      wrap.appendChild(this.summaryRow('種類', 'グループ'));
      wrap.appendChild(this.descriptionRow(kind, obj));
      box.appendChild(wrap);
      return;
    }
    const depthOfRef = raw => {
      const n = nodeById(this.model, String(raw).split(':')[0]);
      const gid = n?.entityId || n?.id;
      const ent = gid ? entityById(this.project, gid) : null;
      return ent ? graphAncestry(this.project, ent).depth : null;
    };
    if (kind === 'node') {
      const ent = obj.entityId ? entityById(this.project, obj.entityId) : null;
      wrap.appendChild(this.summaryRow('種類', 'エンティティ'));
      if (ent) {
        const { depth, path } = graphAncestry(this.project, ent);
        wrap.appendChild(this.summaryRow('階層', `${depth} · ${path}`));
        wrap.appendChild(this.summaryRow('種別', kindLabelForNode(ent)));
      } else {
        wrap.appendChild(this.summaryRow('階層', '—'));
        wrap.appendChild(this.summaryRow('種別', kindLabelForNode(obj)));
      }
      // §13: 「これは世界から読めるのか」を要約の最低限の 1 行として出す
      const vis = visibilityOf(this.project, obj);
      if (vis) {
        const href = (obj.props?.href) || (ent?.props?.href);
        // G16: ここも絵文字をやめる。OS が鍵を黄色で描くため、単色で通している
        // この UI から浮く（キャンバスのバッジは Tabler の線画アイコンに置換済み）。
        wrap.appendChild(this.summaryRow('公開範囲', vis === 'public'
          ? `公開${href ? ` · ${originLabel(href)}` : ''}`
          : '非公開（この実体は公開されていません）'));
      }
    } else if (kind === 'edge') {
      const count = obj.props?.count;
      wrap.appendChild(this.summaryRow('種類', obj.__lifted ? `エッジ（集約 ×${count ?? '?'}）` : 'エッジ'));
      const fd = depthOfRef(obj.from), td = depthOfRef(obj.to);
      wrap.appendChild(this.summaryRow('階層', `${fd ?? '—'} → ${td ?? '—'}`));
      const relLabel = obj.rel || obj.preset || obj.label || '—';
      const sub = obj.__lifted ? `（集約 ×${count ?? '?'}）` : (obj.preset && obj.preset !== relLabel ? `（${obj.preset}）` : '');
      wrap.appendChild(this.summaryRow('種別', `${relLabel}${sub}`));
    }
    wrap.appendChild(this.descriptionRow(kind, obj));
    if (kind === 'node') wrap.appendChild(this.openRow(obj));
    box.appendChild(wrap);
  }

  // GRAPH_CONTRACT.md §12: 要約の直下に「開く」。開き先が無いノードでは押せない
  // （無効なボタンは出すが disabled。「このノードは開けない」こと自体が情報なので隠さない）。
  // §12.1: フォルダは「開く」対象ではなく **掘る**対象なので、先頭に「中を見る」を出す。
  // 以前はフォルダにも「開く」だけを出していて、押すと必ず 404 になっていた。
  openRow(obj) {
    const row = document.createElement('div'); row.className = 'de-inspsum-row de-open-row';
    const k = document.createElement('div'); k.className = 'de-inspsum-k'; k.textContent = '実体';
    const wrap = document.createElement('div'); wrap.className = 'de-inspsum-v de-open-cell';
    const t = openTargetOf(this.project, obj);
    const gid = obj.entityId || obj.id;
    const folder = isFolderNode(this.project, obj);
    const kids = folder ? childCountOf(this.project, gid) : 0;
    if (kids) {
      const d = this.btn(`中を見る（${kids}）`, () => this.goToDiagram(VIRTUAL_VIEW_PREFIX + gid));
      d.classList.add('de-open-btn');
      d.dataset.role = 'drill';
      d.dataset.drillCount = String(kids);
      d.title = `${gid} を root にした階層図へ降りる（直下に ${kids} 件）`;
      wrap.appendChild(d);
    }
    const b = this.btn(openLabelOf(t), () => this.openSelectedNode());
    b.classList.add('de-open-btn');
    b.dataset.role = 'open';
    if (!t) {
      b.disabled = true;
      b.title = folder
        ? 'フォルダなので開ける実体（ファイル）がありません。' + (kids ? '「中を見る」で階層を掘ってください' : 'この下には何もありません')
        : '開き先がありません（props.href / project.sourceRoot＋props.path / props.preview のいずれも無い）';
      b.dataset.openKind = '';
    } else {
      b.dataset.openKind = t.kind;
      b.dataset.openUrl = t.url || '';
      const mode = t.kind === 'preview' ? '抜粋のみ' : (t.sameOrigin ? '同一オリジン' : '別オリジン（新しいタブ）');
      b.title = `${t.url || '(抜粋のみ・URL なし)'} — ${mode} ／ ${OPEN_KIND_TEXT[t.kind] || t.kind}（O キーでも開く）`;
    }
    wrap.appendChild(b);
    row.append(k, wrap);
    return row;
  }

  // 何も選んでいないとき: 現在のビューの要約（種類=ビュー / タイトル / ノード数・エッジ数 / select・layout 要旨）
  renderViewSummary(box) {
    const d = this.model;
    const wrap = document.createElement('div'); wrap.className = 'de-inspsummary';
    wrap.appendChild(this.summaryRow('種類', 'ビュー'));
    // §97 図のときは 種類・数・説明だけ（タイトルは上に出ている・select / layout は JSON タブで読める）
    wrap.appendChild(this.summaryRow('数', `${d?.nodes?.length ?? 0} 箱・${d?.edges?.length ?? 0} 線`));   // §98 見出しは短く
    // §77 この図のコメント（済でないもの）。まとめて AI に頼める
    const openC = d ? this.openCommentsInView() : [];
    if (openC.length) {
      const row = this.summaryRow('コメント', `${openC.length} 件`);
      const ask = this.btn('🤖 まとめて AI に頼む', () => this.copyCommentRequest(this.openCommentsInView(), 'この図'));
      ask.classList.add('de-btn-mini'); ask.dataset.role = 'comment-ask-all';
      row.lastChild.append(' ', ask);
      wrap.appendChild(row);
    }
    // §38 説明（キャプション）の**本籍はここ**。キャンバス側は ⓘ を押したときだけ出す
    // （ユーザー指摘 2026-09-22:「図の下に注釈がいっぱい入っていて見苦しい。
    //  基本的にはプロパティのところに Description をつけて、そこに書くべき」）。
    // 長文なので summaryRow の 1 行ではなく、折り返す段落として置く。
    if (d?.meta?.caption) {
      const row = document.createElement('div'); row.className = 'de-inspsum-row de-caption-row';
      const k = document.createElement('div'); k.className = 'de-inspsum-k'; k.textContent = '説明';
      const v = document.createElement('div'); v.className = 'de-inspsum-v de-selectable';
      v.textContent = d.meta.caption;                      // textContent のみ（§12.4 の不変条件）
      row.appendChild(k); row.appendChild(v); wrap.appendChild(row);
    }
    box.appendChild(wrap);
  }

  // インスペクタ内の各 h3 見出し以下をトグルで折りたためるセクションに再構成（先頭 Inspector 見出しは除く）。
  // GRAPH_CONTRACT.md §8: 詳細セクションは既定 closed。開閉状態は見出し文言ではなく安定キー
  // （h.dataset.key。無ければ textContent）ごとに記憶する＝件数入りの動的見出し（例: 関係（この図・N））
  // でも記憶が切れない。
  // 例外: '基本' は既定 open のまま残す（verify.mjs #22・G6 が「.de-inspsec-body label:text-is("w")
  // + input」を実クリック不要な Playwright ロケータで直接 .fill() する既存回帰テストを持っており、
  // 既定 closed にすると要素が可視化されず timeout でスイート全体が落ちる。GRAPH_CONTRACT §8 は
  // 基本も既定 closed を求めており、verify.mjs 側でそのフィールドを開いてから操作するよう直せば
  // 撤廃できる — 詳細は本タスクの報告を参照）。
  makeInspectorCollapsible(box) {
    const kids = [...box.children];
    const groups = []; let cur = null;
    for (const el of kids) {
      if (el.tagName === 'H3' && el.textContent !== 'Inspector') {
        cur = { title: el.textContent, key: el.dataset.key || el.textContent, head: el, body: [] };
        groups.push(cur);
      } else if (cur) cur.body.push(el);
    }
    for (const g of groups) {
      const remembered = this.inspSecState?.get(g.key);
      const open = remembered !== undefined ? remembered : DEFAULT_OPEN_INSPSECS.has(g.key);
      const wrap = document.createElement('div'); wrap.className = 'de-inspsec';
      const head = document.createElement('button'); head.className = 'de-inspsec-head'; head.dataset.role = 'inspsec-toggle';
      const car = document.createElement('span'); car.className = 'de-inspsec-caret'; car.textContent = open ? '▾' : '▸';
      head.append(car, document.createTextNode(g.title));
      const bodyEl = document.createElement('div'); bodyEl.className = 'de-inspsec-body'; if (!open) bodyEl.classList.add('de-collapsed');
      g.head.replaceWith(wrap);
      for (const b of g.body) bodyEl.appendChild(b); // 既存ノードを移設（リスナー保持）
      wrap.append(head, bodyEl);
      head.addEventListener('click', () => {
        const collapsedNow = bodyEl.classList.toggle('de-collapsed'); car.textContent = collapsedNow ? '▸' : '▾';
        this.inspSecState = this.inspSecState || new Map();
        this.inspSecState.set(g.key, !collapsedNow); // 再描画後も開閉状態を保持（既定からの差分として）
      });
    }
  }

  // ─── View ▸ Layout（GRAPH_CONTRACT.md §2/§3: 図の select/layout を選び直す） ───

  // GRAPH_CONTRACT §7.1: Layout の選択と Re-layout は「そのビューの全ノードを再配置する」。
  // 明示操作＝上書き（undo 可）なので、手置き・Freeze 済み・過去にドラッグしたノードも含めて
  // x/y を捨てる（`node.pinned === true` のノードだけ除外）。捨てた後 rebuildLedger →
  // applyLayouts が「x/y の無いノード」へ新しい配置を入れる。
  // 旧実装は `if (!d.select)` の時だけ x/y を捨てていたため、Freeze 後（＝全ノードが手置き）に
  // アルゴリズムを選んでも 1px も動かず「壊れている」ように見えた。
  resetLayoutPositions(d) {
    let moved = 0;
    for (const n of d.nodes) {
      if (n.pinned === true) continue;                 // 個別ピン留めは再配置から除外
      if (typeof n.x === 'number' || typeof n.y === 'number') moved++;
      delete n.x; delete n.y; n.__autoPos = true;
    }
    return moved;
  }

  // x/y を捨てた図は「layout 宣言があるから座標が無い」状態で保存される。validate は
  // select も layout も無い図の x/y 欠落を error にするので、宣言を必ず備えてから捨てる
  // （そうしないと undo の restoreHistory→loadProject が検証エラーで読めなくなる）。
  ensureLayout(d, patch = {}) {
    d.layout = Object.assign({ algorithm: 'none', direction: 'TB', nodeSep: 40, rankSep: 90, seed: 1, iterations: 300 }, d.layout, patch);
    return d.layout;
  }

  setLayoutAlgorithm(algorithm) {
    const d = this.model;
    if (!d) return;
    this.ensureLayout(d, { algorithm });
    const n = this.resetLayoutPositions(d);
    this.rebuildLedger();
    this.commit();
    this.setStatus(`レイアウト: ${algorithm}（${n} ノードを再配置）`);
  }

  setLayoutDirection(direction) {
    const d = this.model;
    if (!d) return;
    this.ensureLayout(d, { direction });
    this.resetLayoutPositions(d);
    this.rebuildLedger();
    this.commit();
    this.setStatus(`レイアウト方向: ${direction}`);
  }

  // 自動配置ノードの x/y を本物にして保存へ焼き込む（__autoPos を外す）。select 由来の派生ノード
  // (__derived) は projectToJSON が無条件で保存から落とす（GRAPH_CONTRACT §2-3）ので、Freeze の
  // 「座標を確定して保存に残す」という目的を果たすには、ここで派生から手置きへ昇格させる必要がある
  // （__derived を外す。entityId は正規の紐付けフィールドとして残る）。以後の再導出では、この id は
  // 手置きノードとして扱われ、graph 側の変化で上書きされなくなる。
  freezeLayout() {
    const d = this.model;
    if (!d) return;
    let n = 0;
    for (const node of d.nodes) {
      if (node.__autoPos) { delete node.__autoPos; n++; }
      if (node.__derived) delete node.__derived;
      if (node.__derivedEntityId) delete node.__derivedEntityId;
    }
    d.layout = Object.assign({}, d.layout, { algorithm: 'none' });
    this.rebuildLedger();
    this.commit();
    this.setStatus(`レイアウトを固定しました（${n} ノードの座標を確定）`);
  }

  // ユーザが直接触った派生/自動配置ノードを「手置き」へ昇格する（GRAPH_CONTRACT §2-1「手置きが勝つ」）。
  // ドラッグ移動・インスペクタ編集・ラベル直編集・アイコン選択の各経路から呼ぶ。これを怠ると
  // stripDerived が保存時に __derived ノードは行ごと／__autoPos は x/y だけ剥がし、ユーザの操作が
  // 保存・再読込・undo/redo の往復で静かに消える（実測: ドラッグ後の保存 JSON にノードが無い）。
  // __derivedEntityId（手置きノードへ補った entityId）は触らない＝元から手置きのノードの保存形は不変。
  markHandPlaced(node) {
    if (!node) return;
    delete node.__autoPos;
    delete node.__derived;
    // §7.4: 仮想ビューの中で手置きしたら、そのビュー自体を実ビューへ昇格させる
    // （昇格しないと projectToJSON がビューごと落とし、ユーザの操作が保存で静かに消える）
    this.promoteVirtualView();
  }

  // §7.1: Re-layout も「全ノード」を再配置する（pinned だけ除外）。手置き座標も捨てる＝
  // 明示操作による上書き。undo で元の座標へ戻る。
  relayout() {
    const d = this.model;
    if (!d) return;
    this.ensureLayout(d);
    const n = this.resetLayoutPositions(d);
    this.rebuildLedger();
    this.commit();
    this.setStatus(`レイアウトを再計算しました（${n} ノード・pinned は除外）`);
  }

  // §7.3 段階展開: ▸/▾ クリックで select.expanded を切り替え → 再派生・再レイアウト・commit（undo 可・保存される）。
  // 閉じるときは子孫 id も expanded から除く（開き直したとき「孫まで一気に出る」のを防ぐ）。
  toggleExpanded(nodeId) {
    const d = this.model;
    // §141 自動で畳んだ枠（~fold~<枠 id>）: 押すと開く／開いた枠の ▾ で畳み直す（layout.unfolded）
    if (String(nodeId).startsWith('~fold~')) {
      const gid = String(nodeId).slice(6);
      d.layout = d.layout || {};
      const cur = new Set(Array.isArray(d.layout.unfolded) ? d.layout.unfolded : []);
      const open = !cur.has(gid);
      if (open) cur.add(gid); else cur.delete(gid);
      if (cur.size) d.layout.unfolded = [...cur]; else delete d.layout.unfolded;
      this.rebuildLedger();
      this.commit();
      this.setStatus(`${gid} を${open ? '開き' : '畳み'}ました`);
      return;
    }
    if (!d?.select) { this.setStatus('この図は select を持たないため展開できません'); return; }
    const gid = nodeById(d, nodeId)?.entityId || nodeId;
    const cur = new Set(Array.isArray(d.select.expanded) ? d.select.expanded : []);
    if (cur.has(gid)) {
      cur.delete(gid);
      for (const x of [...cur]) if (isDescendantOf(this.project, x, gid)) cur.delete(x);
    } else {
      cur.add(gid);
    }
    if (cur.size) d.select.expanded = [...cur]; else delete d.select.expanded;
    this.rebuildLedger();
    this.commit();
    this.setStatus(`${gid} を${cur.has(gid) ? '展開' : '折りたたみ'}しました`);
  }

  // ─── MBSE Promote（図ローカル要素 → グローバル台帳） ───

  // projectToJSON→normalizeProject でプロジェクトを再構築（index/実体化を更新）。現在図と選択を保持。
  rebuildLedger() { this.rebuildProject(); }

  // projectToJSON→normalizeProject の往復で再構築する共通経路。§7.4 の仮想ビューは保存 JSON から
  // 落ちるので raw へ戻してから正規化する（戻さないと、ドリルダウン先で ▸ を押した瞬間に
  // 今見ている図が消えて entry へ飛ぶ）。history:false は「編集ではない再構築」（仮想ビュー生成）用。
  rebuildProject({ history = true } = {}) {
    const cur = this.currentId, sel = this.selection;
    this.project = normalizeProject(this.injectVirtualViews(JSON.parse(projectToJSON(this.project))));
    this.openDiagram(cur);
    if (sel) {
      const exists = sel.kind === 'node' ? nodeById(this.model, sel.id)
        : sel.kind === 'edge' ? this.model.edges.find(e => e.id === sel.id)
        : this.model.groups.find(g => g.id === sel.id);
      if (exists) this.select(sel);
    }
    if (history) this.pushHistory();
  }

  // ノードをグローバル・エンティティ台帳へ昇格（entityId を付与し、実体化されるフィールドを剥がす）
  promoteNodeToEntity(node) {
    if (node.entityId) return;
    const proj = this.project;
    const id = entityFreshId(proj);
    const ent = { id, type: node.type || 'block', name: node.label || node.id };
    if (node.sublabel) ent.sublabel = node.sublabel;
    if (node.icon) ent.icon = node.icon;
    if (node.shape3d) ent.shape3d = node.shape3d;
    if (node.props) ent.props = structuredClone(node.props);
    proj.entities.push(ent);
    node.entityId = id;
    // entity と同値のフィールドは node から外す＝台帳から再実体化される（保存 JSON も二重化しない）
    delete node.label; delete node.type; delete node.sublabel; delete node.icon; delete node.shape3d; delete node.props;
    this.rebuildLedger();
    this.setStatus(`エンティティ ${id}（${ent.name}）を台帳に作成し、このノードを紐付けました`);
  }

  // 同名・同型で entityId 未設定の他ノード（全図）を候補として返す
  findSimilarNodes(ent, exclude) {
    const out = [];
    for (const d of this.project.diagrams) for (const n of d.nodes) {
      if (n.entityId) continue;
      if (exclude && d.meta.id === exclude.diagramId && n.id === exclude.nodeId) continue;
      if ((n.label || '') === (ent.name || '') && (n.type || 'block') === (ent.type || 'block')) {
        out.push({ diagramId: d.meta.id, nodeId: n.id });
      }
    }
    return out;
  }

  // 候補ノードを既存エンティティへ統合（entityId を付与・照合キー label/type を剥がして再実体化）
  mergeNodeIntoEntity(diagramId, nodeId, entityId) {
    const d = this.project.diagrams.find(x => x.meta.id === diagramId);
    const n = d?.nodes.find(x => x.id === nodeId);
    if (!n) return;
    n.entityId = entityId;
    delete n.label; delete n.type; // 照合済み＝entity と同値。sublabel/icon 等は個別 override として保持
    this.rebuildLedger();
    this.setStatus(`ノード ${diagramId}:${nodeId} をエンティティ ${entityId} に統合しました`);
  }

  // ノード台帳アクション: 未昇格なら「エンティティ化」ボタン、昇格済みなら統合候補一覧
  renderPromote(box, node) {
    if (!node.entityId) {
      const b = this.btn('＋ エンティティ化（台帳へ登録）', () => this.promoteNodeToEntity(node));
      b.classList.add('accent'); b.style.marginTop = '12px'; b.style.width = '100%';
      box.appendChild(b);
      return;
    }
    const ent = entityById(this.project, node.entityId);
    if (!ent) return;
    const sims = this.findSimilarNodes(ent, { diagramId: this.currentId, nodeId: node.id });
    if (!sims.length) return;
    const h = document.createElement('h3'); h.textContent = `統合候補（同名同型・${sims.length}）`; h.style.marginTop = '12px';
    box.appendChild(h);
    const list = document.createElement('div'); list.className = 'de-relations'; list.dataset.role = 'dedup-candidates';
    for (const s of sims) {
      const d = this.project.diagrams.find(x => x.meta.id === s.diagramId);
      const row = document.createElement('div'); row.className = 'de-relrow';
      const nm = document.createElement('span'); nm.className = 'de-relother'; nm.textContent = `${d?.meta.title || s.diagramId} : ${s.nodeId}`;
      const mb = this.btn('統合', () => this.mergeNodeIntoEntity(s.diagramId, s.nodeId, node.entityId));
      mb.style.padding = '2px 8px'; mb.style.fontSize = '10px';
      row.append(nm, mb);
      list.appendChild(row);
    }
    box.appendChild(list);
  }

  // エッジをグローバル関係台帳へ昇格（両端ノードが entityId を持つ必要あり）
  promoteEdgeToRelation(edge) {
    const fromN = nodeById(this.model, edge.from.split(':')[0]);
    const toN = nodeById(this.model, edge.to.split(':')[0]);
    if (!fromN?.entityId || !toN?.entityId) { this.setStatus('両端のノードを先にエンティティ化してください', true); return; }
    const proj = this.project;
    const id = relationFreshId(proj);
    const rel = { id, from: fromN.entityId, to: toN.entityId };
    if (edge.rel) rel.rel = edge.rel;
    proj.relations.push(rel);
    edge.relationId = id;
    if (rel.rel) delete edge.rel; // relation から再実体化
    this.rebuildLedger();
    this.setStatus(`関係 ${id} を台帳に作成しました`);
  }

  // 台帳フィールド編集ヘルパ（変更で rebuildLedger＝全出現へ反映）。opts は string か {value,label}。
  ledgerField(box, label, value, apply, tag = 'input', opts = null) {
    const l = document.createElement('label'); l.textContent = label;
    const i = document.createElement(tag);
    if (tag === 'select') for (const o of opts) {
      const val = typeof o === 'object' ? o.value : o;
      const e = document.createElement('option'); e.value = val;
      e.textContent = typeof o === 'object' ? o.label : (o || '(none)');
      if (val === (value ?? '')) e.selected = true;
      i.appendChild(e);
    } else i.value = value ?? '';
    i.addEventListener('change', () => { apply(i.value); this.rebuildLedger(); });
    box.append(l, i);
  }

  // 台帳エンティティ編集（node.entityId）。name/type/parent/props を編集→全図の出現へ反映。
  renderEntityEditor(box, node) {
    if (!node.entityId) return;
    const ent = entityById(this.project, node.entityId);
    if (!ent) return;
    const h = document.createElement('h3'); h.textContent = '台帳エンティティ（全図に反映）'; h.style.marginTop = '12px';
    box.appendChild(h);
    this.ledgerField(box, 'name（名称）', ent.name || '', v => ent.name = v || undefined);
    this.ledgerField(box, 'type', ent.type || 'block', v => ent.type = v, 'select', NODE_TYPES_LIST);
    const others = this.project.entities.filter(e => e.id !== ent.id).map(e => ({ value: e.id, label: e.name || e.id }));
    this.ledgerField(box, 'parent（親）', ent.parent || '', v => ent.parent = v || undefined, 'select', ['', ...others]);
    const ph = document.createElement('div'); ph.className = 'de-help'; ph.style.marginTop = '6px'; ph.textContent = '台帳プロパティ'; box.appendChild(ph);
    const setP = (k, v) => { ent.props = ent.props || {}; if (v === '' || v == null) delete ent.props[k]; else ent.props[k] = v; if (!Object.keys(ent.props).length) delete ent.props; };
    const p = ent.props || {};
    this.ledgerField(box, 'provenance', p.provenance || '', v => setP('provenance', v || undefined), 'select', ['', 'human', 'ai-assign', 'ai-draft', 'doc']);
    this.ledgerField(box, 'status', p.status || '', v => setP('status', v || undefined));
    this.ledgerField(box, 'description', p.description || '', v => setP('description', v || undefined), 'textarea');
  }

  // 台帳関係編集（edge.relationId）。rel と props を編集→全図の該当エッジへ反映。
  renderRelationEditor(box, edge) {
    const rel = relationById(this.project, edge.relationId);
    if (!rel) { box.insertAdjacentHTML('beforeend', `<div class="de-help" style="margin-top:10px">relationId <b>${edge.relationId}</b> は台帳に未登録</div>`); return; }
    const h = document.createElement('h3'); h.textContent = '台帳関係（全図に反映）'; h.style.marginTop = '12px';
    box.appendChild(h);
    const ents = entitiesOf(this.project, edge.relationId);
    box.insertAdjacentHTML('beforeend', `<div class="de-help"><b>${rel.id}</b>: ${ents?.from?.name || rel.from} → ${ents?.to?.name || rel.to}</div>`);
    this.ledgerField(box, 'rel（型付き関係）', rel.rel || '', v => rel.rel = v || undefined, 'select', ['', ...REL_NAMES]);
  }

  // エッジ台帳アクション: relationId が無く両端が entityId を持てば「関係を台帳化」ボタン
  renderEdgePromote(box, edge) {
    if (edge.relationId) {
      this.renderRelationEditor(box, edge);
      return;
    }
    const fromN = nodeById(this.model, edge.from.split(':')[0]);
    const toN = nodeById(this.model, edge.to.split(':')[0]);
    const b = this.btn('＋ 関係を台帳化', () => this.promoteEdgeToRelation(edge));
    b.classList.add('accent'); b.style.marginTop = '12px'; b.style.width = '100%';
    if (!fromN?.entityId || !toN?.entityId) {
      b.disabled = true; b.title = '両端ノードを先にエンティティ化してください';
    }
    box.appendChild(b);
  }

  // MBSE プロパティDB編集（node.props・全 optional・後方互換）。field は renderInspector のクロージャ。
  // §24 図ローカルのプロパティ。台帳（graph.nodes）に裏打ちされたノードでは**出さない** ——
  // 同じ名前の欄が「台帳エンティティ」にもあり、そちらが正本だから（実測: `provenance` `status`
  // `description` `type` `name/label` の 5 組が二重に出ていた）。図ローカルのノードだけが持ち主。
  //
  // 欄も実績で絞った（実測 2026-09-20・ある実リポジトリの graph.nodes 907 件）:
  //   priority 0 件 / rationale 0 件 / verification 0 件 / refPath 0 件 → 落とした
  //   provenance 13 件 / status 4 件 / tags 849 件 → 残す
  // 落とした 4 つはスキーマからは消していない（既存データは読める）。書く口が無くなっただけ。
  renderNodeProps(box, obj, field) {
    if (obj.entityId && entityById(this.project, obj.entityId)) return;   // 正本は台帳側にある
    const h = document.createElement('h3');
    h.textContent = 'プロパティ（この図のみ）'; h.style.marginTop = '14px';
    box.appendChild(h);
    const set = (k, v) => {
      obj.props = obj.props || {};
      if (v === '' || v == null) delete obj.props[k]; else obj.props[k] = v;
      if (!Object.keys(obj.props).length) delete obj.props;
    };
    const p = obj.props || {};
    field('provenance（来歴）', p.provenance || '', v => set('provenance', v || undefined), 'select', ['', 'human', 'ai-assign', 'ai-draft', 'doc']);
    field('status（状態）', p.status || '', v => set('status', v || undefined));
    // description は Summary（§8・常時表示）へ集約。ここでは重複させない。
    field('tags（カンマ区切り）', (p.tags || []).join(', '), v => {
      const arr = v.split(',').map(s => s.trim()).filter(Boolean);
      set('tags', arr.length ? arr : undefined);
    });
  }

  // 別図の当該ノードへジャンプ（図切替→選択）
  jumpToOccurrence(diagramId, nodeId) {
    if (diagramId !== this.currentId) this.goToDiagram(diagramId);
    if (nodeId && nodeById(this.model, nodeId)) this.select({ kind: 'node', id: nodeId });
  }

  // MBSE エンティティ・トレース: entityId 参照ノードの「出現（Used in）」と「関係台帳」を表示し、図跨ぎジャンプ。
  renderEntityTrace(box, node) {
    if (!node.entityId) return;
    const h = document.createElement('h3'); h.textContent = 'エンティティ・トレース'; h.style.marginTop = '14px';
    box.appendChild(h);
    const ent = entityById(this.project, node.entityId);
    if (!ent) {
      box.insertAdjacentHTML('beforeend', `<div class="de-help">entityId <b>${node.entityId}</b> は台帳に未登録（未配置）</div>`);
      return;
    }
    box.insertAdjacentHTML('beforeend', `<div class="de-help">entity: <b>${ent.id}</b>${ent.name ? '（' + ent.name + '）' : ''}</div>`);

    // 出現（Used in）: このエンティティを配置する全図のノード
    const occ = occurrencesOf(this.project, node.entityId);
    const uh = document.createElement('div'); uh.className = 'de-help'; uh.style.marginTop = '6px';
    uh.textContent = `出現（${occ.length} 箇所）`; box.appendChild(uh);
    const ulist = document.createElement('div'); ulist.className = 'de-relations'; ulist.dataset.role = 'trace-occurrences';
    for (const o of occ) {
      const d = this.project.diagrams.find(x => x.meta.id === o.diagramId);
      const here = o.diagramId === this.currentId && o.nodeId === node.id;
      const row = document.createElement('button'); row.className = 'de-relrow'; if (here) row.classList.add('current');
      const dir = document.createElement('span'); dir.className = 'de-reldir'; dir.textContent = here ? '◉' : '↗';
      const nm = document.createElement('span'); nm.className = 'de-relother'; nm.textContent = d?.meta.title || o.diagramId;
      const kd = document.createElement('span'); kd.className = 'de-relkind'; kd.textContent = o.nodeId;
      row.append(dir, nm, kd);
      row.title = `${o.diagramId} : ${o.nodeId}`;
      row.addEventListener('click', () => this.jumpToOccurrence(o.diagramId, o.nodeId));
      ulist.appendChild(row);
    }
    box.appendChild(ulist);

    // 関係台帳: このエンティティに接続する型付き関係
    const rels = relationsOf(this.project, node.entityId);
    const rh = document.createElement('div'); rh.className = 'de-help'; rh.style.marginTop = '6px';
    rh.textContent = `関係台帳（${rels.length}）`; box.appendChild(rh);
    if (!rels.length) { box.insertAdjacentHTML('beforeend', '<div class="de-help">台帳の関係はありません</div>'); return; }
    const rlist = document.createElement('div'); rlist.className = 'de-relations'; rlist.dataset.role = 'trace-relations';
    for (const r of rels) {
      const outgoing = r.from === node.entityId;
      const otherId = outgoing ? r.to : r.from;
      const other = entityById(this.project, otherId);
      const row = document.createElement('button'); row.className = 'de-relrow';
      const dir = document.createElement('span'); dir.className = 'de-reldir'; dir.textContent = outgoing ? '→' : '←';
      const nm = document.createElement('span'); nm.className = 'de-relother'; nm.textContent = other?.name || otherId;
      const kd = document.createElement('span'); kd.className = 'de-relkind'; kd.textContent = r.rel || 'rel';
      row.append(dir, nm, kd);
      row.title = `関係 ${r.id}: ${r.from} —${r.rel || ''}→ ${r.to}`;
      // 相手エンティティが出現する図へジャンプ（現在図優先）
      const oOcc = occurrencesOf(this.project, otherId);
      if (oOcc.length) {
        const target = oOcc.find(o => o.diagramId === this.currentId) || oOcc[0];
        row.addEventListener('click', () => this.jumpToOccurrence(target.diagramId, target.nodeId));
      } else { row.disabled = true; row.title += '（未配置）'; }
      rlist.appendChild(row);
    }
    box.appendChild(rlist);
  }

  // 関係パネル: 選択ノードの入出力エッジ一覧。相手端点クリックで図内トレース（相互ジャンプ）。
  renderRelations(box, nodeId) {
    const inc = this.model.edges.filter(e => e.from.split(':')[0] === nodeId || e.to.split(':')[0] === nodeId);
    const h = document.createElement('h3');
    h.textContent = `関係（この図・${inc.length}）`; h.style.marginTop = '14px';
    h.dataset.key = 'relations'; // 見出しは件数入りで変動する＝開閉記憶は安定キーで（GRAPH_CONTRACT §8）
    box.appendChild(h);
    if (!inc.length) {
      box.insertAdjacentHTML('beforeend', '<div class="de-help">この図での接続はありません</div>');
      return;
    }
    const list = document.createElement('div'); list.className = 'de-relations'; list.dataset.role = 'relations';
    for (const e of inc) {
      const outgoing = e.from.split(':')[0] === nodeId;
      const otherId = (outgoing ? e.to : e.from).split(':')[0];
      const other = nodeById(this.model, otherId);
      const rel = e.rel || e.preset || e.label || (e.arrowEnd && e.arrowEnd !== 'none' ? '関連' : '—');
      const row = document.createElement('button'); row.className = 'de-relrow';
      row.title = `エッジ ${e.id}: ${e.from} → ${e.to}`;
      const dir = document.createElement('span'); dir.className = 'de-reldir'; dir.textContent = outgoing ? '→' : '←';
      const nm = document.createElement('span'); nm.className = 'de-relother'; nm.textContent = other?.label || otherId;
      const kd = document.createElement('span'); kd.className = 'de-relkind'; kd.textContent = rel;
      row.append(dir, nm, kd);
      row.addEventListener('click', () => this.select({ kind: 'node', id: otherId }));
      list.appendChild(row);
    }
    box.appendChild(list);
  }

  // アイコン検索ピッカー（名前 + 日英タグ + カテゴリチップ、409 個から絞込み）
  iconPicker(box, node) {
    const l = document.createElement('label'); l.textContent = `icon（${node.icon || 'なし'}）`;
    const input = document.createElement('input');
    input.placeholder = '検索: pump / ポンプ / 抵抗 …';
    this.iconSearchInput = input;
    // カテゴリチップ
    const cats = [...new Set(Object.values(ICON_META).map(m => m.tags[0]))].sort();
    const chips = document.createElement('div');
    chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:3px;margin-top:5px;';
    let activeCat = '';
    const grid = document.createElement('div');
    grid.className = 'de-iconpicker';
    grid.style.cssText = 'margin-top:6px;max-height:180px;overflow-y:auto;';
    const count = document.createElement('div');
    count.className = 'de-help';
    let shown = 120;
    const renderGrid = () => {
      grid.textContent = '';
      const q = input.value.trim();
      let names = searchIcons(q);
      if (activeCat) names = names.filter(n => ICON_META[n]?.tags[0] === activeCat);
      count.textContent = `${names.length} 件`;
      const noneBtn = document.createElement('button');
      noneBtn.textContent = '×'; noneBtn.title = 'アイコンなし';
      if (!node.icon) noneBtn.classList.add('selected');
      noneBtn.addEventListener('click', () => { delete node.icon; this.markHandPlaced(node); this.commit(); this.renderInspector(); });
      grid.appendChild(noneBtn);
      for (const name of names.slice(0, shown)) {
        const b = document.createElement('button');
        b.title = name;
        b.appendChild(iconSVG(document, name, 16));
        if (name === node.icon) b.classList.add('selected');
        b.addEventListener('click', () => { node.icon = name; l.textContent = `icon（${name}）`; this.markHandPlaced(node); this.commit(); });
        grid.appendChild(b);
      }
      if (names.length > shown) {
        const more = document.createElement('button');
        more.textContent = '…'; more.title = `さらに表示（残り ${names.length - shown}）`;
        more.addEventListener('click', () => { shown += 120; renderGrid(); });
        grid.appendChild(more);
      }
    };
    for (const c of ['', ...cats]) {
      const chip = document.createElement('button');
      chip.className = 'de-btn';
      chip.style.cssText = 'padding:1px 7px;font-size:10px;';
      chip.textContent = c || 'all';
      chip.addEventListener('click', () => {
        activeCat = c;
        for (const x of chips.children) x.classList.toggle('active', x === chip);
        shown = 120; renderGrid();
      });
      if (c === '') chip.classList.add('active');
      chips.appendChild(chip);
    }
    let t;
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { shown = 120; renderGrid(); }, 150); });
    renderGrid();
    box.append(l, input, chips, count, grid);
  }
}

// インスペクタ/台帳エディタの type select 候補。パレットの 8 種に加えて抽出器（bin/extract.mjs）が
// 付ける型も並べる＝folder ノードを選んだとき select が先頭の 'block' を表示する誤解を防ぐ。
const NODE_TYPES_LIST = [...BASIC_SHAPES.map(p => p.type), 'ink', 'image', ...NODE_PALETTE.map(p => p.type), ...EXTRACTOR_NODE_TYPES];   // §157 ink・image も選べる（触って rect に化けない）

function sep() {
  const s = document.createElement('span');
  s.className = 'de-toolbar-sep';
  return s;
}
