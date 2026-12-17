// model.js — ダイアグラムモデルのロード/検証/正規化/参照解決
// JSON が単一の真実。ここで正規化したモデルを全レンダラ・エディタが共有する。

export const NODE_TYPES = ['block', 'function', 'actor', 'db', 'server', 'device', 'note', 'pictogram', 'circle',
  'rect', 'rounded', 'ellipse', 'diamond', 'triangle', 'callout', 'text', 'ink', 'image'];   // §52 基本図形・§157 手描き線と画像
// 抽出器（bin/extract.mjs + rules）が付ける type 群。描画は block と同じだが、インスペクタの type
// select がこれらを知らないと folder ノードを選んだとき先頭の 'block' が表示され、触ると block へ
// 上書きされてしまう（G5 で報告した既知の落とし穴）。UI 用の語彙としてここで一元管理する。
export const EXTRACTOR_NODE_TYPES = ['folder', 'file', 'doc', 'module', 'test', 'config', 'ci', 'tool', 'output', 'knowledge', 'idea', 'skill', 'rule', 'bootstrap', 'external'];
export const SIDES = ['top', 'right', 'bottom', 'left'];
export const PROJECTIONS = ['flat', 'iso', 'webgl'];

// §102 箱の重要度（graph.nodes[].importance）→ 箱の倍率と字の上限の倍率
export const IMPORTANCE = { 3: { box: 1.6, font: 1.4 }, 2: { box: 1.3, font: 1.2 } };
// ─── §102 重要度で箱と字の大きさを決める（layout.sizing: "importance"）───
// 同じ重要度の箱は同じ字の大きさ・同じ箱の大きさ。その段で一番長い名前が 1 行で入る幅を取り、
// 上限を超えるなら 2 行に折って入る幅にする。2 段目（英語・コード）は 1 行だけ小さく添える。
// 箱の w/h は名前から決まる＝何度読み直しても同じ値（保存しても大きくなり続けない）。
export const TIER_FONT = { 1: 22, 2: 28, 3: 40 };   // §106 1 言語表示にして字を上げた（旧 20/25/36）          // 基準 15px のときの px（文字サイズ設定の倍率で伸びる）
const TIER_ONE_W = { 1: 280, 2: 340, 3: 600 };   // 1 行で入れる幅の上限（超える段は 2 行に折る）
const TIER_MAX_W = { 1: 360, 2: 420, 3: 680 };
const TIER_MIN_W = { 1: 200, 2: 240, 3: 280 };
const TIER_SUB_RATIO = 0.7;
const RE_TOKEN = /\s+|[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef\u3040-\u30ff]|[^\s\u3000-\u9fff\uf900-\ufaff\uff00-\uffef\u3040-\u30ff]+/g;
export function countLines(text, px, maxW) {
  let lines = 1, w = 0;
  for (const tok of String(text || '').match(RE_TOKEN) || []) {
    const tw = textWidthPx(tok, px);
    if (/^\s+$/.test(tok)) { if (w) w += tw; continue; }
    if (w + tw <= maxW) { w += tw; continue; }
    if (w > 0) { lines++; w = 0; }
    if (tw <= maxW) { w = tw; continue; }
    const n = Math.ceil(tw / maxW); lines += n - 1; w = tw - (n - 1) * maxW;   // 切れない長い語は文字で割る
  }
  return lines;
}
export function tierOf(n, ent, autoMain) {
  const v = Number(n.importance ?? importanceOf(ent) ?? (autoMain ? 3 : 1));
  return v >= 3 ? 3 : v >= 2 ? 2 : 1;
}
// §134 フロー（TB で列を折る図 = layout.columns）は既定で重要度の大きさ（字 22px）・箱の間を詰める。
//   書いてある layout.sizing / rankSep が優先（"none" で従来どおり）
export const isFlowLayout = d => !!d?.layout?.columns && (d.layout.direction || 'TB') === 'TB';
export const FLOW_RANK_SEP = 36;   // §138 50 → 36（全体表示の字を大きくするため段の間を詰める）
const COL_MARK_GAP = 36;           // 列の印と箱の間（layout_algos.js の COL_MARK_SPACE = 40 + これ）
// §137 枠を塊で並べる図（groupBlocks: モジュール構成・関数構成など）も既定で重要度の大きさ
// §145 手で置いた図（layout.algorithm が無い / none）には当てない。置いた座標は書いてある w/h を前提にしているので、
//   箱だけ大きくすると隣の箱と重なり、名前が箱からはみ出す（2026-11-12 Publish Pipeline で起きた）
// §145 箱どうしの重なり（中に積む箱 inside と入れ物は除く）。text_size.mjs が図ごとに数えて出す
export function boxOverlaps(d) {
  const ns = (d.nodes || []).filter(n => [n.x, n.y, n.w, n.h].every(Number.isFinite) && !n.__colMark);
  const out = [];
  for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
    const a = ns[i], b = ns[j];
    if (a.inside === b.id || b.inside === a.id) continue;
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (ox > 2 && oy > 2) out.push([a.id, b.id]);
  }
  return out;
}
export function sizingOf(d) {
  const a = d?.layout?.algorithm;
  if (!a || a === 'none') return undefined;
  return d?.layout?.sizing ?? (isFlowLayout(d) || d?.layout?.groupBlocks === true ? 'importance' : undefined);
}
export function sizeByImportance(d, gnodes = []) {
  if (sizingOf(d) !== 'importance') return;
  const S = nodeTextScale();
  const byId = new Map(gnodes.map(n => [n.id, n]));
  // 主役の既定（重要度を書いていない図でも中心が大きく出るように）:
  //   帯の真ん中（band: center）の枠にただ 1 つ居る箱／帯の図で枠に入っていない箱がただ 1 つ／中に箱を積む入れ物（§89 inside）
  const autoMain = new Set();
  for (const g of d.groups || []) if (g.band === 'center' && (g.members || []).length === 1) autoMain.add(g.members[0]);
  const kidIds = new Set((d.nodes || []).filter(n => typeof n.inside === 'string').map(n => n.id));
  for (const n of d.nodes || []) if (kidIds.has(n.id)) continue; else if ((d.nodes || []).some(k => k.inside === n.id)) autoMain.add(n.id);
  if ((d.groups || []).some(g => g.band)) {
    const grouped = new Set((d.groups || []).flatMap(g => g.members || []));
    const free = (d.nodes || []).filter(n => !grouped.has(n.id) && !kidIds.has(n.id));
    if (free.length === 1) autoMain.add(free[0].id);
  }
  // §111 字と箱の大きさは枠の単位で決める: 同じ枠の箱は、枠の中で一番高い重要度に全員そろえる
  //   （出力の枠で付加質量だけ大きく漂流力は小さい、が「同じ種類なのに違う」に見えた）。
  //   対象は一番内側の枠だけ（他の枠を丸ごと含む外枠＝リポジトリ全体の入れ物などは数えない）。主役（自動）はそのまま
  const raw = new Map();
  for (const n of d.nodes || []) {
    if (!n.label && !byId.get(n.entityId || n.id)?.name) continue;
    raw.set(n.id, tierOf(n, byId.get(n.entityId || n.id), autoMain.has(n.id)));
  }
  const frameTier = new Map();
  const groups = (d.groups || []).filter(g => (g.members || []).length);
  for (const g of groups) {
    const mem = new Set(g.members);
    if (groups.some(o => o !== g && o.members.length < g.members.length && o.members.every(m => mem.has(m)))) continue;
    const ids = g.members.filter(id => raw.has(id) && !autoMain.has(id));
    const top = Math.max(1, ...ids.map(id => raw.get(id)));
    for (const id of ids) frameTier.set(id, Math.max(frameTier.get(id) || 1, top));
  }
  // §128 枠の無い図（計算フローのような 1 本の並び）は、箱どうしが同じ並びの仲間なので全員ふつうの大きさにそろえる。
  //   重要度は大きさでなく縁の太さで見せる（__emph → レンダラの .de-imp-2 / .de-imp-3）。
  //   以前は重要度の付いた箱だけ字が大きくなり、「連立方程式求解だけ極大」のようにばらついて見えた
  //   §134 フローの枠（ループ・分岐）は仲間の区切りではないので、フローも全員ふつうの大きさ（重要度は縁で見せる）
  const flat = !groups.length || isFlowLayout(d);
  for (const n of d.nodes || []) delete n.__emph;
  const tiers = new Map();
  for (const n of d.nodes || []) {
    if (!raw.has(n.id)) continue;
    let t = frameTier.get(n.id) ?? raw.get(n.id);
    if (flat && !autoMain.has(n.id) && !kidIds.has(n.id)) { if (t > 1) n.__emph = t; t = 1; }
    if (!tiers.has(t)) tiers.set(t, []);
    tiers.get(t).push(n);
  }
  for (const [t, nodes] of tiers) {
    const px = TIER_FONT[t] * S, subPx = px * TIER_SUB_RATIO;
    const lr = (d.layout?.direction || 'TB') === 'LR';
    const inset = n => ((n.icon || byId.get(n.entityId || n.id)?.icon) ? labelIconInset() : labelPad()) + labelPad() + 2 * 13 * S   // 右上の ↗ の札ぶん（字は中央寄せなので両側に取る）
      + (lr ? expanderReserve(n.__childCount) : 0);                                          // LR の ▸N の札ぶん（レンダラと同じ）
    const first = n => String(langText(n.label ?? byId.get(n.entityId || n.id)?.name ?? '')).split('\n')[0];
    const hasSub = nodes.some(n => String(langText(n.label || '')).includes('\n') || n.sublabel);
    const maxW = TIER_MAX_W[t] * S, minW = TIER_MIN_W[t] * S;
    const one = Math.max(minW, ...nodes.map(n => textWidthPx(first(n), px) + inset(n)));
    let w = one, lines = 1;
    if (one > TIER_ONE_W[t] * S) {
      // 2 行に折る段: 一番長い名前が半分ずつ収まる幅から探し、少し余裕（1 字ぶん）を足す（語の途中で折れにくくする）
      lines = 2; w = maxW;
      const start = Math.max(minW, Math.max(...nodes.map(n => textWidthPx(first(n), px) / 2 + inset(n))) + px);
      for (let c = start; c <= maxW; c += 10 * S) {
        if (nodes.every(n => countLines(first(n), px, c - inset(n)) <= 2)) { w = c; break; }
      }
    }
    const lh = px * (16 / 13);
    const h = Math.ceil(lines * lh + (hasSub ? subPx * (16 / 13) + 4 * S : 0) + 22 * S);
    for (const n of nodes) {
      n.w = Math.ceil(w); n.h = h;
      n.__tierFont = px; n.__tierSubFont = subPx; n.__tierLines = lines;
    }
  }
  // §89 中に積む箱（inside）が入るよう、入れ物の幅を広げる
  const byNode = new Map((d.nodes || []).map(n => [n.id, n]));
  for (const n of d.nodes || []) {
    const host = typeof n.inside === 'string' ? byNode.get(n.inside) : null;
    if (host && host.__tierFont) host.w = Math.max(host.w, n.w + 2 * 16);
  }
}

// ─── §106 表示言語（日本語 ⇄ 英語）───
// データは「日本語 / English」や「日本語＼nEnglish」の併記のまま持ち、描くときに片方だけを出す。
// 片方しかない語（固有名詞・ファイル名・英語の方が分かりやすい語）はどちらの言語でもそのまま出る。
let displayLang = 'ja';
export function setDisplayLang(l) { displayLang = l === 'en' ? 'en' : 'ja'; }
export function getDisplayLang() { return displayLang; }
const RE_LANG_CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]/;
const RE_LANG_EN = /[A-Za-z]{2}/;
const RE_LANG_CODE = /[=_#{}<>\[\]`]|\.(py|js|mjs|json|md|html|f|stl)\b/i;
function splitSlash(line) {
  // 「日本語 / English」: スラッシュの片側に空白がある所で切る（a/b のようなパスは切らない）
  const m = /^(.*?[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff）」』】])\s*[\/／]\s+(.+)$|^(.*?[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff）」』】])\s+[\/／]\s*(.+)$/.exec(line);
  if (!m) return null;
  const ja = m[1] ?? m[3], rest = m[2] ?? m[4];
  // 右側の「 — 」以降は片方しかない説明。両方の言語に付ける
  const dash = rest.indexOf(' — ');
  const en = dash >= 0 ? rest.slice(0, dash) : rest, tail = dash >= 0 ? rest.slice(dash) : '';
  if (RE_LANG_CJK.test(en) || !RE_LANG_EN.test(en)) return null;
  // 「↑ 使う側 / user」の ↑ のような左の記号は英語側にも付ける
  const sym = /^[^\p{L}\p{N}]+/u.exec(ja)?.[0] || '';
  // 「np.linalg.solve（直接法 / direct）」: 括弧の中だけが併記。括弧の前は両方に付け、閉じ括弧は日本語側にも付ける
  const open = Math.max(ja.lastIndexOf('（'), ja.lastIndexOf('('));
  if (open >= 0 && !/[）)]/.test(ja.slice(open)) && /[）)]$/.test(en)) {
    return { ja: ja + en.slice(-1) + tail, en: ja.slice(0, open + 1) + en + tail };
  }
  return { ja: ja + tail, en: (sym && !en.startsWith(sym.trim()) ? sym : '') + en + tail };
}
export function langText(text, lang = displayLang) {
  if (text == null) return text;
  const s = String(text);
  if (!RE_LANG_CJK.test(s)) return s;
  const lines = s.split('\n'), out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], sp = splitSlash(l);
    if (sp) { out.push(sp[lang]); continue; }
    const nx = lines[i + 1];
    // 「日本語＼nEnglish」: 日本語の行のすぐ下に英語だけの行（コードらしい行は除く）
    if (RE_LANG_CJK.test(l) && nx != null && !RE_LANG_CJK.test(nx) && RE_LANG_EN.test(nx) && !RE_LANG_CODE.test(nx)) {
      out.push(lang === 'en' ? nx : l); i++; continue;
    }
    out.push(l);
  }
  return out.join('\n');
}

export function importanceOf(ent) { return ent?.importance ?? ent?.props?.importance; }
const DEFAULT_NODE = { type: 'block', w: 140, h: 60, layer: 'base', ports: [], collapsed: false };
const DEFAULT_EDGE = { kind: 'orthogonal' };
const DEFAULT_LAYER_GAP = 240; // iso/webgl の 1 段あたり標高

// コネクタの意味プリセット（SysML/UML）。normalize で arrowStart/arrowEnd/line に展開する。
// 明示指定（arrowStart 等）が常にプリセットより優先。視覚定義は markers.js。
export const EDGE_PRESETS = {
  flow:           { arrowEnd: 'arrow', line: 'solid' },            // 一般フロー
  dependency:     { arrowEnd: 'arrow-open', line: 'dashed' },      // 依存 «depend»
  generalization: { arrowEnd: 'triangle-open', line: 'solid' },    // 汎化（is-a）
  realization:    { arrowEnd: 'triangle-open', line: 'dashed' },   // 実現 «realize»
  composition:    { arrowStart: 'diamond', arrowEnd: 'none', line: 'solid' },       // コンポジション（全体側=start）
  aggregation:    { arrowStart: 'diamond-open', arrowEnd: 'none', line: 'solid' },  // 集約
  association:    { arrowEnd: 'none', line: 'solid' },             // 関連（無方向）
  signal:         { arrowEnd: 'arrow', line: 'dotted' },           // 信号・イベント
  bus:            { arrowEnd: 'none', line: 'thick' },             // バス・幹線
  'item-flow':    { arrowEnd: 'circle', line: 'solid' },           // アイテムフロー
};
export const EDGE_PRESET_NAMES = Object.keys(EDGE_PRESETS);

// 型付き意味関係（MBSE/SysML）。edge.rel に意味を保持し、見た目は下表で EDGE_PRESETS へ写像する。
// «satisfy/verify/refine/allocate/trace» 系は SysML では破線矢印（dependency）を共有し、
// 区別は関係名（rel）が担う。明示 preset/arrow が常に rel 由来の見た目より優先。
// Stage 4 の relation.rel と同一語彙（relation-ready）。
export const REL_PRESETS = {
  flow:        'flow',
  realizes:    'realization',
  generalizes: 'generalization',
  composes:    'composition',
  aggregates:  'aggregation',
  associates:  'association',
  depends:     'dependency',
  satisfies:   'dependency',
  verifies:    'dependency',
  refines:     'dependency',
  allocates:   'dependency',
  traces:      'dependency',
  signal:      'signal',
  bus:         'bus',
  itemFlow:    'item-flow',
};
export const REL_NAMES = Object.keys(REL_PRESETS);

// ─── ラベル幅の見積り（G10・依存ゼロ・DOM 不使用） ───
// de-node-label（semibold）の粗い近似。G10 では 13px 固定で ASCII 7.2px / CJK 13px と実測したので、
// **その比だけを保存してフォントサイズから毎回スケールする**（定数を焼き込むと View ▸ 文字サイズ で
// 「幅は足りているのに … が出る／箱からはみ出す」ずれが出る）。
// 派生ノードの自動幅（下の deriveViews）と flat レンダラの省略表示が同じ尺度を使うために一本化する。
// G13: 基準は theme.css の --de-node-font-base（15px）。エディタが起動時／文字サイズ変更時に
// setNodeFontPx(基準 × scale) を呼び、CSS と幅計算の尺度を 1 つに保つ。
export const BASE_NODE_FONT = 15;                    // theme.css の --de-node-font-base と同値
const RE_WIDE = /[　-鿿豈-﫿＀-￯぀-ヿ]/;
const ASCII_RATIO = 7.2 / 13, CJK_RATIO = 13 / 13;   // G10 実測（13px 基準）の比だけを残す
let nodeFontPx = BASE_NODE_FONT;
export function setNodeFontPx(px) {
  const v = Number(px);
  nodeFontPx = Number.isFinite(v) && v > 0 ? v : BASE_NODE_FONT;
}
export function getNodeFontPx() { return nodeFontPx; }
// 基準 15px に対する現在の倍率。レンダラの行高・スプライト寸法など「px で焼いてある幾何」を揃えるのに使う
export function nodeTextScale() { return nodeFontPx / BASE_NODE_FONT; }
// §138: 箱の名前（1 段目）の字 px。重要度で決めた字（§102）があればそれ、無ければ基準の字
export function nameFontPx(n) { return (n && n.__tierFont) || nodeFontPx; }
// §138: 空きの形（screen = 幅/高さ）・高さ height px で全体表示したときの、箱の名前の見かけの字 px（最小の箱で測る）。
// 自動で置いた箱が無い図（手描き）は null。2 段目のキャプション・線の札は測らない
export function diagramTextSize(d, { screen = 1, height = 800 } = {}) {
  const ns = (d.nodes || []).filter(n => !n.__colMark && n.__autoPos);
  if (!ns.length) return null;
  const b = contentBounds(d, 0);
  const scale = height / Math.max(b.w / screen, b.h, 1);
  const font = Math.min(...ns.map(nameFontPx));
  return { px: font * scale, font, scale, nodes: ns.length, w: Math.round(b.w), h: Math.round(b.h) };
}
export function textWidthPx(text, fontPx = nodeFontPx) {
  let w = 0;
  for (const ch of String(text == null ? '' : text)) w += fontPx * (RE_WIDE.test(ch) ? CJK_RATIO : ASCII_RATIO);
  return w;
}
// ラベルに使える横幅: アイコンがある派生ノードはアイコン（左 9px + 18px）の右から書き始める。
// 中央寄せのままアイコンへ食い込むのが G10 で報告された「長いラベルがアイコンに重なる」バグ。
// G15: これらは「基準フォント 15px で焼いた px」。文字サイズを上げるとアイコンもバッジも
// 一緒に大きくなるので、インセットも同じ倍率で伸ばさないとラベルがアイコンへ食い込む。
// 定数は基準値として残し、実際に使うのは常に下のスケール済み関数のほう。
export const LABEL_ICON_INSET = 32;   // アイコンありのときの左インセット（9 + 18 + 5）
export const LABEL_PAD = 8;           // 左右の余白
export function labelIconInset() { return LABEL_ICON_INSET * nodeTextScale(); }
export function labelPad() { return LABEL_PAD * nodeTextScale(); }
// §7.3 の ▸N トグルは LR ではノードの右辺・ラベルと同じ高さに出る。その幅ぶんラベル領域から引く
// （引かないと「diagram_engine」がバッジの下に潜る）。幾何は flat_svg.expanderRect と 1:1。
export function expanderReserve(childCount) {
  return childCount ? (13 + String(childCount).length * 6 + 7) * nodeTextScale() : 0;
}
export function labelBoxWidth(w, hasIcon, expanderW = 0) {
  const pad = labelPad();
  return Math.max(24, w - (hasIcon ? labelIconInset() : pad) - pad - expanderW);
}

// 軽量バリデーション（外部ライブラリなし）。致命的な問題のみ errors、軽微は warnings。
// §2/§18.4: select を持つ図のノードは**派生でしか現れない**（検証は正規化の前に走るので
// diagrams[].nodes はまだ空）。そこへ手で足したエッジ（折衷の「意味の線」）を
// 「参照先が無い」と error にすると、**正しい図が読み込めなくなる**（実際にそうなった）。
// graph に実在する id なら通す — 派生で必ず図に入ってくるため。
// graph も知らない id は従来どおり error（打ち間違いは今までどおり捕まる）。
export function validate(raw, knownGraphIds = null) {
  const errors = [], warnings = [];
  if (!raw || typeof raw !== 'object') { errors.push('モデルがオブジェクトではありません'); return { errors, warnings }; }
  if (!raw.meta || !raw.meta.id) errors.push('meta.id は必須です');
  if (!Array.isArray(raw.nodes)) errors.push('nodes は配列で必須です');
  const ids = new Set();
  for (const n of raw.nodes || []) {
    if (!n.id) { errors.push('id のないノードがあります'); continue; }
    if (ids.has(n.id)) errors.push(`ノードID重複: ${n.id}`);
    ids.add(n.id);
    if (typeof n.x !== 'number' || typeof n.y !== 'number') {
      // G1: select/layout を持つ view は x/y を自動配置で埋めるので「欠落」は warning に留める
      // select の図では、座標の無い手置きは派生した箱への重ね書き（link・style だけ等・§2-1）＝想定どおりなので黙る
      // layout を持つ図（layered 等）では座標を書かないのが普通の使い方なので、これも黙る（§69 の後・③ の指摘）。
      // 自動配置の無い図（layout が無い・algorithm: none）だけが「x,y が無い」を咎める
      if (raw.select) { /* 重ね書き */ }
      else if (raw.layout && raw.layout.algorithm !== 'none') { /* 自動配置 */ }
      else if (raw.layout) warnings.push(`ノード ${n.id}: x,y 未指定 → layout/grid で自動配置`);
      else errors.push(`ノード ${n.id}: x,y は数値で必須です`);
    }
    if (n.type && !NODE_TYPES.includes(n.type)) warnings.push(`ノード ${n.id}: 未知の type '${n.type}' → block 扱い`);
    const pids = new Set();
    for (const p of n.ports || []) {
      if (!p.id || pids.has(p.id)) errors.push(`ノード ${n.id}: ポートIDが欠落または重複 (${p.id})`);
      pids.add(p.id);
      if (!SIDES.includes(p.side)) errors.push(`ノード ${n.id}.${p.id}: side は top/right/bottom/left`);
    }
  }
  for (const e0 of raw.edges || []) {
    const e = stateEdge(e0);   // §160 状態の札は on を from・to として確かめる
    if (!e.id || !e.from || !e.to) { errors.push(`エッジに id/from/to が欠けています (${e.id || '?'})`); continue; }
    for (const ref of [e.from, e.to]) {
      const nodeId = ref.split(':')[0];
      if (ids.has(nodeId)) continue;
      if ((raw.select || raw.layout) && knownGraphIds?.has(nodeId)) continue;   // 派生で入る
      errors.push(`エッジ ${e.id}: 参照先ノード '${nodeId}' が存在しません`);
    }
    if (e.rel && !REL_PRESETS[e.rel]) warnings.push(`エッジ ${e.id}: 未知の rel '${e.rel}' → 見た目は既定`);
  }
  for (const g of raw.groups || []) {
    for (const m of g.members || []) {
      if (ids.has(m)) continue;
      // エッジと同じ理由（上）: select を持つ図のメンバーは派生でしか現れない。
      // 生成した接地枠・層の帯（§16 summaryGroups）がここで 19 件の警告を出していた。
      if ((raw.select || raw.layout) && knownGraphIds?.has(m)) continue;
      warnings.push(`グループ ${g.id}: メンバー '${m}' が存在しません`);
    }
  }
  return { errors, warnings };
}

// エッジの見た目（arrowStart/arrowEnd/line）を既定・preset・rel から導出する。
// 明示 preset 優先、無ければ rel から写像した preset で導出（rel 自体は意味データとして保持）。
function applyEdgeLook(e) {
  const p = EDGE_PRESETS[e.preset || (e.rel ? REL_PRESETS[e.rel] : undefined)];
  if (p) {
    if (e.arrowStart === undefined) e.arrowStart = p.arrowStart;
    if (e.arrowEnd === undefined) e.arrowEnd = p.arrowEnd;
    if (e.line === undefined) e.line = p.line;
  }
  if (e.arrowStart === undefined && e.arrowEnd === undefined) {
    // 旧 arrow フィールド（end|start|both|none）の後方互換解釈
    const a = e.arrow || 'end';
    e.arrowEnd = (a === 'end' || a === 'both') ? 'arrow' : 'none';
    e.arrowStart = (a === 'start' || a === 'both') ? 'arrow' : 'none';
  }
  if (e.arrowStart === undefined) e.arrowStart = 'none';
  if (e.arrowEnd === undefined) e.arrowEnd = 'none';
  if (e.line === undefined) e.line = 'solid';
  delete e.arrow; // 正規化後は新語彙に一本化
  return e;
}

// 正規化: 既定値を埋め、レイヤ/参照を解決した作業用モデルを返す（raw は変更しない）
// §160 シーケンス図の状態の札 { kind: "state", on: <登場者>, label }。from・to が無ければ on を入れる
// （ほかの図・検査は「自分から自分」の線として扱う。描き分けるのはシーケンス図だけ）
export function stateEdge(e) {
  return e && e.kind === 'state' && e.on && (!e.from || !e.to) ? { ...e, from: e.from || e.on, to: e.to || e.on } : e;
}

export function normalize(raw) {
  const model = structuredClone(raw);
  model.meta = Object.assign({ projection: 'flat', theme: 'mono-light', grid: 20 }, model.meta);
  model.layers = (model.layers && model.layers.length) ? model.layers : [{ id: 'base', label: '', z: 0 }];
  for (const l of model.layers) {
    if (typeof l.z !== 'number') l.z = 0;
    if (typeof l.elevation !== 'number') l.elevation = l.z * DEFAULT_LAYER_GAP;
  }
  model.layers.sort((a, b) => a.z - b.z);
  model.nodes = (model.nodes || []).map(n => Object.assign({}, DEFAULT_NODE, { ports: [] }, n));
  for (const n of model.nodes) {
    n.ports = (n.ports || []).map(p => Object.assign({ offset: 0.5, kind: 'inout' }, p));
    if (!model.layers.some(l => l.id === n.layer)) n.layer = model.layers[0].id;
  }
  model.edges = (model.edges || []).map(e => Object.assign({}, DEFAULT_EDGE, stateEdge(e)));
  for (const e of model.edges) applyEdgeLook(e);
  model.groups = (model.groups || []).map(g => Object.assign({ kind: 'container', members: [] }, g));
  return model;
}

export function nodeById(model, id) { return model.nodes.find(n => n.id === id); }
export function layerById(model, id) { return model.layers.find(l => l.id === id) || model.layers[0]; }

// 'nodeId:portId' → { node, port|null }
export function resolveEndpoint(model, ref) {
  const [nodeId, portId] = String(ref).split(':');
  const node = nodeById(model, nodeId);
  if (!node) return null;
  const port = portId ? (node.ports || []).find(p => p.id === portId) || null : null;
  return { node, port };
}

// §37 接地枠（kind:'container'）の pad が、メンバーでない箱に重なる欠陥の修正。
// 「メンバーの外接矩形＋pad」をそのまま矩形にすると、隣の非メンバーの箱まで pad が届いてしまうこと
// がある（実測: ある実リポジトリの frame_externals_auto が ~ext/* の8箱に水平23pxずつ食い込んでいた）。
// 枠は「ここまでが自分の持ち物」を表すので、メンバーでない箱には**0pxも**重なってはいけない。
//
// 直し方（4辺は独立に詰める）: ある辺の外側に非メンバーの箱があるときだけ、その箱の手前まで
// その辺の pad を詰める。詰めるのは食い込みが起きている辺だけで、反対側・直交する辺の pad は
// 変えない（隣に何も無い側は今までどおりの余白のまま＝条件3）。矩形どうしの分離定理により、
// x軸かy軸のどちらか一方で重なりが無ければ2つの矩形は交わらないので、1つの障害物につき
// 4辺のうち「実際にその向きにある」辺を1つだけ詰めれば十分（他の辺は一切動かさない）。
// pad の意味（枠と中身の余白）を保つため、pad を一律に縮める近道は取らない。
// 特定リポジトリ固有の名前・個数は一切参照しない（他プロジェクトのグラフでもそのまま効く）。
export function clampPadToObstacles(bbox, padSides, obstacles) {
  const pads = { ...padSides };
  for (const o of obstacles) {
    const ox1 = o.x, oy1 = o.y, ox2 = o.x + o.w, oy2 = o.y + o.h;
    const isRight = ox1 >= bbox.x2, isLeft = ox2 <= bbox.x1;
    const isBelow = oy1 >= bbox.y2, isAbove = oy2 <= bbox.y1;
    const cand = [];
    if (isRight) cand.push(['right', ox1 - bbox.x2]);
    if (isLeft) cand.push(['left', bbox.x1 - ox2]);
    if (isBelow) cand.push(['bottom', oy1 - bbox.y2]);
    if (isAbove) cand.push(['top', bbox.y1 - oy2]);
    if (!cand.length) continue; // 箱がメンバーの生矩形自体と x/y 両方で重なっている＝pad では解決できない（レイアウト側の責務）
    cand.sort((a, b) => b[1] - a[1]);          // 縮み幅が最小で済む辺（＝最も緩い制約）を選ぶ
    const [side, limit] = cand[0];
    pads[side] = Math.max(0, Math.min(pads[side], limit));
  }
  return pads;
}

// グループの実効矩形: x,y,w,h 明示ならそれを、なければ members のバウンディング+pad
// group.pad があればそれが呼び出し側の既定 pad より優先する（§7.4 入れ子コンテナは、外側ほど
// 大きい pad を持たせて内側のコンテナとの間に隙間を作る。レンダラごとに pad が違っても形が崩れない）。
// §76 枠の見出し（.de-group-label: 11px・大文字・字間 .08em・左 10px）が収まる幅。
// layout.groupBlocks の図では枠をこの幅まで右へ広げ、レイアウトも同じ幅を確保する（見出しが隣の枠へはみ出さない）。
export function groupLabelWidth(label) {
  const t = String(langText(label) || '').toUpperCase();
  return t ? Math.ceil(textWidthPx(t, 22) + [...t].length * 4.4 + 24) : 0;   // §111 22px・字間 .2em
}
function rawGroupRect(model, group, pad = 24) {
  if ([group.x, group.y, group.w, group.h].every(v => typeof v === 'number')) {
    return { x: group.x, y: group.y, w: group.w, h: group.h };
  }
  if (typeof group.pad === 'number' && group.pad >= 0) pad = group.pad;
  const members = (group.__partMembers || group.members).map(id => nodeById(model, id)).filter(Boolean);
  if (!members.length) return { x: 0, y: 0, w: 200, h: 120 };
  let x1 = Math.min(...members.map(n => n.x)), y1 = Math.min(...members.map(n => n.y));
  let x2 = Math.max(...members.map(n => n.x + n.w)), y2 = Math.max(...members.map(n => n.y + n.h));
  // §135 フローで入れ子の枠（列の頭で続くループなど）が同じ所から始まる・終わるときは、内側の枠を包む
  if ((model.layout?.columns || model.layout?.groupBlocks === true) && group.kind === 'container' && !group.__nesting) {   // §155 枠を塊で並べる図も
    const mine = new Set(group.__partMembers || group.members);
    for (const o of model.groups || []) {
      if (o === group || o.kind !== 'container') continue;
      const om = o.__partMembers || o.members || [];
      if (!om.length || om.length >= mine.size || !om.every(id => mine.has(id))) continue;
      group.__nesting = true;
      let ir; try { ir = rawGroupRect(model, o, pad); } finally { delete group.__nesting; }
      x1 = Math.min(x1, ir.x); y1 = Math.min(y1, ir.y); x2 = Math.max(x2, ir.x + ir.w); y2 = Math.max(y2, ir.y + ir.h);
    }
  }
  let pads = { left: pad, right: pad, top: pad + 34, bottom: pad };   // §111 枠の名前 22px ぶん
  if (group.kind === 'container') {
    const memberIds = new Set(group.members);
    const obstacles = (model.nodes || []).filter(n => !memberIds.has(n.id) &&
      Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.w) && Number.isFinite(n.h));
    pads = clampPadToObstacles({ x1, y1, x2, y2 }, pads, obstacles);
  }
  const w = x2 - x1 + pads.left + pads.right;
  const minW = group.kind === 'container' && model.layout?.groupBlocks === true ? groupLabelWidth(group.label) : 0;
  return { x: x1 - pads.left, y: y1 - pads.top, w: Math.max(w, minW), h: y2 - y1 + pads.top + pads.bottom };
}

// §23.1 段の帯（platform）は**幅を揃える**。中身の数でそのまま幅が変わると、同じ「段」なのに
// 大きさの違う板が並び、板の大小が何かを意味しているように読めてしまう
// （実測: GOVERNANCE 238 / DEVELOPMENT 698 / PUBLISH 518）。揃えるのは**積む向きと直交する軸**
// だけで、進行方向の厚みは中身に従う＝「段ごとに中身の多さは違う」は保つ。
// 揃える軸は板の並び方から決める（互いに素なのが y なら縦積み＝幅 x を揃える）。
// レンダラ 3 つが同じ関数を通るので、2D・2.5D・3D で自動的に一致する。
function alignPlatforms(model, rect, pad, kind = 'platform') {
  const plates = (model.groups || []).filter(g => g.kind === kind && !(kind === 'container' && g.__derived));
  if (plates.length < 2) return rect;
  if (kind === 'container') return alignNeighbors(model, rect, plates, pad);
  // ⚠ 他の板も**呼び出し元と同じ余白**で測る。24 固定にしていたとき、webgl（pad 40）から呼ぶと
  //    自分の高さは pad 40・揃えた幅は pad 24 由来という食い違いが出た。
  const rects = plates.map(g => rawGroupRect(model, g, pad));
  const disjoint = (a, b, lo, hi) => a[hi] <= b[lo] || b[hi] <= a[lo];
  const spans = r => ({ x0: r.x, x1: r.x + r.w, y0: r.y, y1: r.y + r.h });
  let vertical = 0, horizontal = 0;
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = spans(rects[i]), b = spans(rects[j]);
    if (disjoint(a, b, 'y0', 'y1')) vertical++;
    if (disjoint(a, b, 'x0', 'x1')) horizontal++;
  }
  if (vertical === 0 && horizontal === 0) return rect;         // 重なっている＝揃える意味が無い
  if (vertical >= horizontal) {                                 // 縦積み → 幅を揃える
    // §137 帯を列に折った図では、同じ列（横の範囲が重なる板）とだけ揃える
    const col = rects.filter(r => r.x < rect.x + rect.w && rect.x < r.x + r.w);
    const x = Math.min(...col.map(r => r.x));
    const w = Math.max(...col.map(r => r.x + r.w)) - x;
    return { ...rect, x, w };
  }
  const y = Math.min(...rects.map(r => r.y));                   // 横並び → 高さを揃える
  const h = Math.max(...rects.map(r => r.y + r.h)) - y;
  return { ...rect, y, h };
}

// §86 枠（container）は**隣どうし**でそろえる。同じ列（横の範囲が重なり、縦に積まれた枠）とは幅を、
// 同じ行（縦の範囲が重なり、横に並んだ枠）とは高さを、その列・行の外形に合わせる。図全体で 1 つの幅に
// そろえると、枠を 2 列以上に並べた図（§86 の折り返し・帯の配置）で列どうしが重なる。
// そろえた結果がほかの枠に重なる向きはそろえない（例: 左に 3 つ積んだ枠と、右の背の高い 1 つの枠）。
function alignNeighbors(model, rect, plates, pad) {
  const rs = plates.map(g => rawGroupRect(model, g, pad));
  const self = rs.findIndex(r => r.x === rect.x && r.y === rect.y && r.w === rect.w && r.h === rect.h);
  const ov = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;
  // 今の自分と重なっている枠（入れ子の親・子）は隣ではない。比べる相手から外す
  const others = rs.filter((o, i) => i !== self && !(ov(rect.x, rect.x + rect.w, o.x, o.x + o.w) && ov(rect.y, rect.y + rect.h, o.y, o.y + o.h)));
  // 自分の枠に入らない箱（凡例・注記・ほかの枠の中身）を新たに覆う向きもそろえない
  const g = plates[self], mine = new Set(g?.members || []);
  const loose = (model.nodes || []).filter(n => !mine.has(n.id) && [n.x, n.y, n.w, n.h].every(Number.isFinite));
  const covers = (r, n) => ov(r.x, r.x + r.w, n.x, n.x + n.w) && ov(r.y, r.y + r.h, n.y, n.y + n.h);
  const newly = r => loose.some(n => covers(r, n) && !covers(rect, n));
  const hits = r => others.some(o => ov(r.x, r.x + r.w, o.x, o.x + o.w) && ov(r.y, r.y + r.h, o.y, o.y + o.h)) || newly(r);
  let out = { ...rect };
  const col = others.filter(o => ov(rect.x, rect.x + rect.w, o.x, o.x + o.w) && !ov(rect.y, rect.y + rect.h, o.y, o.y + o.h));
  if (col.length) {
    const x = Math.min(rect.x, ...col.map(o => o.x)), w = Math.max(rect.x + rect.w, ...col.map(o => o.x + o.w)) - x;
    const c = { ...out, x, w };
    if (!hits(c)) out = c;
  }
  const row = others.filter(o => ov(rect.y, rect.y + rect.h, o.y, o.y + o.h) && !ov(rect.x, rect.x + rect.w, o.x, o.x + o.w));
  if (row.length) {
    const y = Math.min(rect.y, ...row.map(o => o.y)), h = Math.max(rect.y + rect.h, ...row.map(o => o.y + o.h)) - y;
    const c = { ...out, y, h };
    if (!hits(c)) out = c;
  }
  return out;
}

// §23.1b 3D では段を**真上に積む**（板の footprint を揃え、標高だけで分ける）。
// 2D / 2.5D は帯をずらして並べることで層を見せているが、3D は標高が本物の第 3 軸なので
// ずらす必要が無く、ずらすと階段状になって「同じ場所の別の層」に見えない。
// 戻り値は層 id → その層の帯が共通原点からどれだけずれているか。webgl はこれを**引く**。
// platform の板が無い図・板が重なっている図では全部 0（＝従来と同一）。
export function layerBandOffset(model, pad = 24) {
  const out = new Map();
  const plates = (model.groups || []).filter(g => g.kind === 'platform' && g.layer);
  if (plates.length < 2) return out;
  const rects = plates.map(g => ({ layer: g.layer, r: groupRect(model, g, pad) }));
  const x0 = Math.min(...rects.map(o => o.r.x)), y0 = Math.min(...rects.map(o => o.r.y));
  for (const o of rects) out.set(o.layer, { dx: o.r.x - x0, dy: o.r.y - y0 });
  return out;
}

export function groupRect(model, group, pad = 24) {
  const rect = rawGroupRect(model, group, pad);
  // §75 container 枠も揃える。§87 から既定で揃える（隣の枠とだけ・§86）。layout.alignFrames:false で各枠の大きさのまま。
  // nested の派生枠（入れ子の宣言から作った枠）は入れ子の形そのものなので揃えない
  const frames = group.kind === 'platform' || (group.kind === 'container' && !group.__derived && model.layout?.alignFrames !== false);
  if (!frames) return rect;
  if ([group.x, group.y, group.w, group.h].every(v => typeof v === 'number')) return rect;  // 明示矩形は人の意図
  return alignPlatforms(model, rect, typeof group.pad === 'number' && group.pad >= 0 ? group.pad : pad, group.kind);
}

// 論理キャンバスサイズ（meta.size 優先、なければ内容から）
export function contentBounds(model, pad = 60) {
  if (model.meta.size && model.meta.size.w) return { x: 0, y: 0, w: model.meta.size.w, h: model.meta.size.h };
  const rects = [
    ...model.nodes.map(n => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
    ...model.groups.map(g => groupRect(model, g)),
  ];
  if (!rects.length) return { x: 0, y: 0, w: 800, h: 600 };
  const x1 = Math.min(...rects.map(r => r.x)), y1 = Math.min(...rects.map(r => r.y));
  const x2 = Math.max(...rects.map(r => r.x + r.w)), y2 = Math.max(...rects.map(r => r.y + r.h));
  return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
}

// ─── プロジェクト（複数図 + ナビゲーション + MBSE 台帳） ───
// 単一 diagram JSON は 1 図プロジェクトへ包む（後方互換）。diagrams は正規化済みで保持する。
const DEFAULT_ENTITY = { type: 'block' };

export function normalizeProject(raw) {
  let proj, rawDiagrams;
  if (raw && Array.isArray(raw.diagrams)) {
    rawDiagrams = raw.diagrams;
    proj = { project: Object.assign({}, raw.project), diagrams: raw.diagrams.map(d => normalize(d)) };
  } else {
    rawDiagrams = [raw];
    proj = {
      project: { id: `DGP-${raw?.meta?.id || 'untitled'}`, title: raw?.meta?.title || 'Untitled' },
      diagrams: [normalize(raw)],
    };
  }
  proj.project = Object.assign({ id: 'DGP-untitled', title: 'Untitled' }, proj.project);
  if (!proj.project.entry || !proj.diagrams.some(d => d.meta.id === proj.project.entry)) {
    proj.project.entry = proj.diagrams[0]?.meta.id;
  }
  // ── G1: graph が単一の真実（canonical store）──
  // 旧 entities[]/relations[] は同形の別名としてロード時に受理し graph へ畳む（保存は常に graph.*）。
  // graph を持たない既存プロジェクトは空配列＝以降の処理は完全に no-op（後方互換）。
  proj.graph = {
    nodes: mergeById(raw?.graph?.nodes, raw?.entities).map(e => Object.assign({}, DEFAULT_ENTITY, structuredClone(e))),
    edges: mergeById(raw?.graph?.edges, raw?.relations).map(r => structuredClone(r)),
  };
  // 非推奨エイリアス（**同一配列参照**）。既存の editor/verify は proj.entities/relations のまま動く。
  proj.entities = proj.graph.nodes;
  proj.relations = proj.graph.edges;
  deriveViews(proj);            // §2-1: select → nodes/edges を合成（手置きが勝つ）
  for (const d of proj.diagrams) sizeByImportance(d, proj.graph.nodes);   // §102 重要度で箱と字の大きさをそろえる
  resolveLedger(proj, rawDiagrams);
  applyLayouts(proj);           // §2-2: x/y 未指定ノードだけ自動配置（__autoPos）
  deriveVisibility(proj);       // §13: 各図ノードへ公開範囲を焼く（派生＝保存時に剥がす）
  deriveDrillLinks(proj);       // §7.4: 子を持つノードへ ↗（view~）を自動で与える（同上）
  deriveOrigin(proj);           // §18: 決定論的に抽出されたものか、人が描いたものか
  proj.index = buildIndex(proj);
  applyTagStyles(proj);         // §65: tag → 見た目の表を箱へ当て、凡例の行を図ごとに数える（派生）
  return proj;
}

// ─── §7.4 遅延ドリルダウンの自動付与 ───
// graph に子を持つエンティティに結びついた図ノードへ ↗（view~<id>）を与える。
// これまでこの規則は **nested レイアウトの中にしか無かった**ので、手で置いた要約図からは
// 実データへ降りられなかった（System Overview の tools/diagram_engine が実際に行き止まりだった）。
// 「降り口を付けるか」は人の判断を要さない — **子がいるかどうか**で決まる機械判定なので、
// レイアウトに関係なく全図へ同じ規則を当てる。手置きの link があればそれが勝つ（人の意図が優先）。
// __derivedLink は stripDerived が剥がす＝保存 JSON はバイト同一のまま（§6）。
function deriveDrillLinks(proj) {
  const childCount = new Map();
  for (const n of proj.graph.nodes) {
    if (n.parent) childCount.set(n.parent, (childCount.get(n.parent) || 0) + 1);
    // §17 スコープの中身も「子」として数える。スコープはフォルダ階層と一致しないので
    // parent では繋がっておらず、これが無いとスコープの箱だけ掘れない行き止まりになる。
    // §42 入れ子のスコープでは、子スコープの成員は親スコープの成員でもある
    const sc = n.props?.scope;
    if (sc) for (const anc of scopeChain(sc)) { const k = SCOPE_PREFIX + anc; childCount.set(k, (childCount.get(k) || 0) + 1); }
  }
  if (!childCount.size) return;
  for (const d of proj.diagrams) {
    for (const n of d.nodes) {
      if (n.link) continue;                         // 手置き／nested 由来が既にある
      const gid = n.entityId || n.id;
      if (!childCount.get(gid)) continue;
      n.link = VIRTUAL_VIEW_PREFIX + gid;
      n.__derivedLink = true;
    }
  }
}

// ─── §18 来歴（この箱・この線は誰が置いたか）───
// 2 分類だけにする。**人と AI は分けない** — 読み手にとっては「機械が事実から出したもの」か
// 「人（または AI）が意味づけて描いたもの」かの違いだけが意味を持ち、後者の中の内訳は
// props.provenance に残っているので必要なら右ペインで見られる。
//
//   extracted … select から派生した＝決定論的に抽出された事実
//   authored  … JSON に手で書かれた＝人の解釈（位置・呼び名・意味の線）
//
// 表現は**線の太さ**にする。破線・波線は「点線＝予定」「破線＝弱い関係」のような
// 別の意味と衝突するうえ、細かい図で見分けにくい。太さなら意味が衝突せず、
// 縮小しても残る（色に載せないのは、印刷・スクショ・色覚特性で落ちるため）。
export const ORIGIN_EXTRACTED = 'extracted';
export const ORIGIN_AUTHORED = 'authored';

function deriveOrigin(proj) {
  for (const d of proj.diagrams) {
    for (const n of d.nodes) n.__origin = n.__derived ? ORIGIN_EXTRACTED : ORIGIN_AUTHORED;
    for (const e of d.edges) e.__origin = e.__derived ? ORIGIN_EXTRACTED : ORIGIN_AUTHORED;
  }
}

// §18.3 図の中身のハッシュ。複製元が変わったかを判定するためのもの。
// **位置は含めない** — 自動レイアウトは文字サイズや窓幅で動くので、位置まで見ると
// 「何も変わっていないのに変わったと言う」ようになる。見るのは「何が出ているか」だけ。
// 依存ゼロを守るため crypto は使わず、順序に依存しない安定な 32bit ハッシュにする。
export function viewContentHash(d) {
  const parts = [];
  for (const n of d?.nodes || []) parts.push('n:' + (n.entityId || n.id) + '|' + (n.label ?? ''));
  for (const e of d?.edges || []) parts.push('e:' + String(e.from) + '>' + String(e.to) + '|' + (e.label ?? ''));
  parts.sort();
  let h = 2166136261;
  for (const ch of parts.join('\n')) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

// 複製した手描き図の「元」が変わっていないか。変わっていればその図 id とハッシュを返す。
export function staleForks(proj) {
  const byId = new Map((proj?.diagrams || []).map(d => [d.meta.id, d]));
  const out = [];
  for (const d of proj?.diagrams || []) {
    const from = d.meta?.forkedFrom;
    if (!from || !d.meta.forkedAtHash) continue;
    const src = byId.get(from);
    if (!src) { out.push({ id: d.meta.id, from, reason: 'missing' }); continue; }
    const now = viewContentHash(src);
    if (now !== d.meta.forkedAtHash) out.push({ id: d.meta.id, from, reason: 'changed', was: d.meta.forkedAtHash, now });
  }
  return out;
}

// 図の内訳（見出しに出す「自動 N・手描き M」）。
export function originBreakdown(d) {
  let extracted = 0, authored = 0;
  for (const x of [...(d?.nodes || []), ...(d?.edges || [])]) {
    if (x.__origin === ORIGIN_AUTHORED) authored++; else extracted++;
  }
  return { extracted, authored, total: extracted + authored };
}

// graph 上でそのノードの直接の子が何件あるか（＝「中を見る」に意味があるか）。
export function childCountOf(proj, id) {
  const scope = typeof id === 'string' && id.startsWith(SCOPE_PREFIX) ? id.slice(SCOPE_PREFIX.length) : null;
  let n = 0;
  for (const e of proj?.graph?.nodes || []) {
    if (e.parent === id) n++;
    else if (scope && inScope(e.props?.scope, scope)) n++;   // §17/§42 スコープ（と子スコープ）の成員
  }
  return n;
}

// §12.1: フォルダには **取得すべきファイルが無い**。sourceRoot＋path で URL を組み立てると
// 必ず 404 になる（配信はファイルだけを置くため）。右ペインは「種別: フォルダ」と既に
// 表示できていたのに、「開く」だけがそれを見ていなかった＝フォルダを選ぶと必ず 404 を出していた。
// 拡張子があるものは（roles が type/icon を上書きしていても）ファイルなので除外する。
export function isFolderNode(proj, node) {
  if (!node) return false;
  const gid = node.entityId || node.id;
  const ent = entityById(proj, gid) || node;
  const ext = ent?.props?.ext ?? node?.props?.ext;
  if (typeof ext === 'string' && ext) return false;
  if (ent?.icon === 'folder' || ent?.type === 'folder') return true;
  return childCountOf(proj, gid) > 0;               // icon を出さない抽出器への保険
}

// §13: レンダラは proj を持たない（model = 1 枚の図）ので、公開範囲をノード側へ派生させておく。
// __ 接頭辞＝ stripDerived が保存時に必ず剥がす＝ projectToJSON はバイト安定のまま。
function deriveVisibility(proj) {
  if (!projectVisibility(proj)) return;   // 宣言の無いプロジェクトでは鍵も地球も出さない
  for (const d of proj.diagrams) {
    for (const n of d.nodes) {
      const v = visibilityOf(proj, n);
      if (v) n.__visibility = v;
    }
  }
}

// ─── §65 見た目の表（tagStyles）と凡例 ───
// project.tagStyles = { "<tag>": { label, style } }。図の meta.tagStyles が同じ tag を上書き・追加する。
// 人が付けた style（node.style）がある箱には当てない。当てた style は派生＝保存時に剥がす
// （ただし人がその後で書式を変えていたら、それは人の style として残す）。
// 凡例の行（d.__legend）は「その図に出ている箱が持つ tag」だけを、表の並び順で数える。
// meta.legend === false の図は凡例を出さない（箱の見た目は当てる）。
export function tagStylesOf(proj, d) {
  const base = proj?.project?.tagStyles, own = d?.meta?.tagStyles;
  const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
  if (!isObj(base) && !isObj(own)) return null;
  return Object.assign({}, isObj(base) ? base : {}, isObj(own) ? own : {});
}
function applyTagStyles(proj) {
  for (const d of proj.diagrams) {
    delete d.__legend;
    const table = tagStylesOf(proj, d);
    if (!table) continue;
    const keys = Object.keys(table).filter(k => table[k] && typeof table[k] === 'object');
    if (!keys.length) continue;
    const used = new Set();
    for (const n of d.nodes) {
      const ent = n.entityId ? entityById(proj, n.entityId) : entityById(proj, n.id);
      const tags = new Set([...(Array.isArray(n.tags) ? n.tags : []), ...(Array.isArray(ent?.tags) ? ent.tags : [])]);
      const hit = keys.find(k => tags.has(k));
      if (!hit) continue;
      used.add(hit);
      if (n.style && !n.__tagStyle) continue;          // 人が付けた style が勝つ
      const st = Object.assign({}, table[hit].style || {});
      n.style = st; n.__tagStyle = JSON.stringify(st);
    }
    if (d.meta?.legend === false) continue;
    const rows = keys.filter(k => used.has(k)).map(k => ({
      tag: k, label: String(table[k].label ?? k), style: Object.assign({}, table[k].style || {}),
    }));
    if (rows.length) d.__legend = rows;
  }
}
// 凡例の枠と行の位置（純関数）。content は凡例を除いた図の外接矩形（pad なし）。
// 右端の外へ gap だけ離し、上端をそろえる。fontPx は箱の文字と同じ尺度。
export function legendLayout(rows, content, fontPx = getNodeFontPx()) {
  if (!rows?.length || !content) return null;
  const pad = 12, sw = 32, sh = 16, gapX = 10, rowH = Math.max(sh, fontPx * 1.25) + 8, gap = 32;
  const title = '凡例';
  const titleW = textWidthPx(title, fontPx), titleH = fontPx * 1.25 + 6;
  const textW = Math.max(...rows.map(r => textWidthPx(r.label, fontPx)));
  const w = Math.ceil(pad * 2 + Math.max(titleW, sw + gapX + textW));
  const h = Math.ceil(pad * 2 + titleH + rows.length * rowH - 8);
  const x = content.x + content.w + gap, y = content.y;
  return {
    x, y, w, h, title: { x: x + pad, y: y + pad + fontPx },
    rows: rows.map((r, i) => {
      const ry = y + pad + titleH + i * rowH;
      return { ...r, swatch: { x: x + pad, y: ry + (rowH - 8 - sh) / 2, w: sw, h: sh },
        text: { x: x + pad + sw + gapX, y: ry + (rowH - 8) / 2 + fontPx * 0.36 } };
    }),
  };
}

// graph.* と旧 entities/relations を id 重複なしで連結（先勝ち＝graph.* が正）
function mergeById(primary, legacy) {
  const out = [], seen = new Set();
  for (const item of [...(primary || []), ...(legacy || [])]) {
    if (item && item.id !== undefined) { if (seen.has(item.id)) continue; seen.add(item.id); }
    out.push(item);
  }
  return out;
}

// ─── §2 派生（view = graph に対する select + layout の投影） ───

// select.rels によるエッジ絞り込み（未指定なら全件）
function selectEdges(gedges, sel) {
  if (!Array.isArray(sel?.rels) || !sel.rels.length) return gedges;
  const keep = new Set(sel.rels);
  return gedges.filter(e => keep.has(e.rel));
}

// graph の parent 階層 → parentId → 子 id[]（登場順）
// §146 parent を持たない graph（資料の deck.json など。親子を contains の線で持つ）は、hierarchyRel（既定 contains）の線
//   from → to を親 → 子として使う（子の親は 1 つ・最初の線。兄弟の順 = 線の並ぶ順）。parent があればそちらが勝つ
function childrenIndex(gnodes, gedges = [], rel = 'contains') {
  const childrenOf = new Map();
  const add = (p, c) => { let a = childrenOf.get(p); if (!a) { a = []; childrenOf.set(p, a); } a.push(c); };
  const hasParent = new Set();
  for (const n of gnodes) if (n.parent) { add(n.parent, n.id); hasParent.add(n.id); }
  const ids = new Set(gnodes.map(n => n.id));
  for (const e of gedges || []) {
    if (e.rel !== rel || !ids.has(e.from) || !ids.has(e.to) || e.from === e.to || hasParent.has(e.to)) continue;
    hasParent.add(e.to);
    add(e.from, e.to);
  }
  return childrenOf;
}

// select → 採用する graph ノード id 集合
// roots+depth は parent 階層を、neighborsOf+hops は（rels 絞り込み後の）エッジを無向 BFS で辿る。
// roots も neighborsOf も無ければ graph 全ノードが母集合。types/tags は最後に掛ける絞り込み。
function selectNodeIds(sel, gnodes, gedges, rel = 'contains') {
  const byId = new Map(gnodes.map(n => [n.id, n]));
  const picked = new Set();
  const roots = (Array.isArray(sel.roots) ? sel.roots : []).filter(id => byId.has(id));
  const nbId = (typeof sel.neighborsOf === 'string' && byId.has(sel.neighborsOf)) ? sel.neighborsOf : null;
  if (roots.length) {
    const childrenOf = childrenIndex(gnodes, gedges, rel);
    const depth = (typeof sel.depth === 'number' && sel.depth >= 0) ? sel.depth : Infinity;
    let frontier = [];
    for (const r of roots) if (!picked.has(r)) { picked.add(r); frontier.push(r); }
    for (let d = 0; d < depth && frontier.length; d++) {
      const next = [];
      for (const id of frontier) for (const c of childrenOf.get(id) || []) {
        if (!picked.has(c)) { picked.add(c); next.push(c); }
      }
      frontier = next;
    }
    // §7.3 段階展開: expanded[] のノードは depth を超えて「その子だけ」を追加で出す（再帰しない）。
    // 孫を出すには孫の親（＝子）の id も expanded に足す＝1 クリック 1 段の素直な操作に対応する。
    // expanded に親と子が同時に並ぶ（例 ["tools","tools/diagram_engine"]）ケースを満たすため、
    // 「新しく入ったノードが expanded に居たらその子も足す」を変化が無くなるまで繰り返す。
    const expanded = new Set((Array.isArray(sel.expanded) ? sel.expanded : []).filter(id => byId.has(id)));
    for (let guard = 0; guard < 1000; guard++) {
      let changed = false;
      for (const id of expanded) {
        if (!picked.has(id)) continue;
        for (const c of childrenOf.get(id) || []) if (!picked.has(c)) { picked.add(c); changed = true; }
      }
      if (!changed) break;
    }
  }
  if (nbId) {
    const adj = new Map();
    const link = (a, b) => { let s = adj.get(a); if (!s) { s = []; adj.set(a, s); } s.push(b); };
    for (const e of selectEdges(gedges, sel)) {
      if (!byId.has(e.from) || !byId.has(e.to)) continue;
      link(e.from, e.to); link(e.to, e.from);   // 無向
    }
    const hops = (typeof sel.hops === 'number' && sel.hops >= 0) ? sel.hops : 1;
    const seen = new Set([nbId]);
    let frontier = [nbId];
    for (let h = 0; h < hops && frontier.length; h++) {
      const next = [];
      for (const id of frontier) for (const o of adj.get(id) || []) if (!seen.has(o)) { seen.add(o); next.push(o); }
      frontier = next;
    }
    for (const id of seen) picked.add(id);
  }
  let ids = (roots.length || nbId) ? [...picked] : gnodes.map(n => n.id);
  // §17 select.scopes: そのスコープに属するノードだけ（props.scope で判定）。
  // スコープの中身へ降りる（ドリルダウン）ときに使う。roots は parent 連鎖を辿るので、
  // フォルダ階層と一致しないスコープは roots では表せない。
  if (Array.isArray(sel.scopes) && sel.scopes.length) {
    // §42 子スコープの成員も親スコープの選択に入る（前方一致）
    const want = [...sel.scopes];
    const hit = (s) => want.some(w => inScope(s, w));
    const members = gnodes.filter(n => hit(n.props?.scope)).map(n => n.id);
    ids = (roots.length || nbId) ? ids.filter(id => hit(byId.get(id)?.props?.scope)) : members;
  }
  // §16 select.ids: 明示的な白リスト。「どれを出すか」の判断を**抽出器が決めて焼く**ための口で、
  // 要約図（summaries）がこれを使う。roots/neighborsOf と併用したときは積（さらに絞る）。
  // 単独で使えば「この id だけ」。graph に無い id は黙って落とす（参照切れは warning・§1）。
  if (Array.isArray(sel.ids) && sel.ids.length) {
    const want = new Set(sel.ids.filter(id => byId.has(id)));
    ids = (roots.length || nbId) ? ids.filter(id => want.has(id)) : [...want];
  }
  if (Array.isArray(sel.types) && sel.types.length) {
    const keep = new Set(sel.types);
    ids = ids.filter(id => keep.has(byId.get(id)?.type || 'block'));
  }
  // §7.5 select.tags: いずれか 1 つでも持つノードだけ（AND ではなく OR）
  if (Array.isArray(sel.tags) && sel.tags.length) {
    const want = new Set(sel.tags);
    ids = ids.filter(id => (byId.get(id)?.tags || []).some(t => want.has(t)));
  }
  return new Set(ids);
}

// §7.2 ツリーの線とポート: tree|layered の派生エッジは direction に応じた辺のポートで結ぶ。
// LR → 親（from）の右辺 'out' → 子（to）の左辺 'in'、TB → 下辺 'out' → 上辺 'in'。
// 合成ポートは派生物（__derived）＝保存時に剥がす。手置きで同 id のポートが既にあればそれを使う
// （手置きが勝つ）。ポートを与えることで直交ルータが列間ギャップで曲がり、縦積みの兄弟を貫通しない。
function ensurePort(node, id, side) {
  node.ports = node.ports || [];
  const hit = node.ports.find(p => p.id === id);
  if (hit) return hit;
  const p = { id, side, offset: 0.5, kind: id === 'in' ? 'in' : 'out', __derived: true };
  node.ports.push(p);
  return p;
}

function applyTreePorts(d, byNodeId) {
  const algo = d.layout?.algorithm;
  if (algo !== 'tree' && algo !== 'layered') return;
  const lr = (d.layout?.direction || 'TB') === 'LR';
  const outSide = lr ? 'right' : 'bottom';
  const inSide = lr ? 'left' : 'top';
  for (const e of d.edges) {
    if (!e.__derived) continue;                       // 手置きエッジの端点は触らない
    const fromId = String(e.from).split(':')[0], toId = String(e.to).split(':')[0];
    if (fromId === toId) continue;                    // 自己ループにポートは付けない
    const fn = byNodeId.get(fromId), tn = byNodeId.get(toId);
    if (!fn || !tn) continue;
    if (String(e.from).includes(':') || String(e.to).includes(':')) continue;  // 既に明示ポート指定
    // §23.4 **層をまたぐ線にはポートを固定しない**。TB では out=下・in=上 と決め打ちなので、
    // 上の段へ向かう線が「下から出て上へ入る」ことになり、箱を避けて大きく回り込む
    // （実測: diagram_engine → host_private が直線距離の 2.2 倍）。
    // ポートを付けなければルータが向かい合う辺を自分で選ぶ（autoSide）。
    if ((fn.layer || 'base') !== (tn.layer || 'base')) continue;
    ensurePort(fn, 'out', outSide);
    ensurePort(tn, 'in', inSide);
    e.from = `${fromId}:out`; e.to = `${toId}:in`;
    e.__derivedPorts = true;
  }
}

// §7.5 select.layerBy: "tag:layer:" … graph ノードの `layer:XXX` タグを図の layers[]（iso/webgl の段）へ写像。
// 初出順に z=0,1,2… を割り当て、図が同 id のレイヤを既に宣言していればそれを使う（宣言が勝つ）。
// 合成したレイヤとノードへの割当は派生物＝保存時に剥がす。
function applyLayerBy(d, ids, byId) {
  const spec = d.select?.layerBy;
  if (typeof spec !== 'string' || !spec.startsWith('tag:')) return;
  const prefix = spec.slice(4);
  if (!prefix) return;
  const maxZ = Math.max(0, ...d.layers.map(l => l.z || 0));
  let next = maxZ + 1;
  const assign = new Map();   // layerId → z
  for (const n of d.nodes) {
    const gid = n.entityId || n.id;
    if (!ids.has(gid)) continue;
    const tag = (byId.get(gid)?.tags || []).find(t => typeof t === 'string' && t.startsWith(prefix));
    if (!tag) continue;
    const layerId = tag.slice(prefix.length);
    if (!layerId) continue;
    if (!d.layers.some(l => l.id === layerId) && !assign.has(layerId)) {
      assign.set(layerId, next++);
      d.layers.push({ id: layerId, label: layerId, z: assign.get(layerId), elevation: assign.get(layerId) * DEFAULT_LAYER_GAP, __derived: true });
    }
    if (n.layer !== layerId) { n.__layerPrev = n.layer; n.layer = layerId; }
  }
  if (!assign.size) return;
  // 既定の 'base' 段に 1 つもノードが残らなかったら落とす。残すと iso/3D で**空の段**が
  // 描かれ、「ここには何かあるはずだが見えていない」と読めてしまう（要約図で実際に出た）。
  // 落とすのは自動生成された既定段だけ（ラベル付き＝人が宣言した段は空でも残す）。
  const used = new Set(d.nodes.map(n => n.layer));
  d.layers = d.layers.filter(l => !(l.id === 'base' && !l.label && !used.has('base')));
  if (!d.layers.length) d.layers = [{ id: 'base', label: '', z: 0, elevation: 0 }];
  d.layers.sort((a, b) => (a.z || 0) - (b.z || 0));
}

// ─── §7.4 入れ子（nested / FFBD・IBD）と遅延ドリルダウン・エッジのリフティング ───
// 派生 id の名前空間（どちらも派生物＝保存 JSON には出ない）
export const NESTED_GROUP_PREFIX = 'nested~';   // container グループ id: nested~<nodeId>
export const VIRTUAL_VIEW_PREFIX = 'view~';     // 仮想ビュー id: view~<nodeId>（クリック時に生成）
export const SCOPE_PREFIX = '~scope/';          // §17 スコープノード id: ~scope/<id>
// §42 スコープは入れ子にできる（id は `親/子`）。所属は**前方一致**で見る——
// `tool_x` の箱は `tool_x/solver` の成員も含む。区切りまで含めて比べるので
// `tool_x_old` のような別スコープは拾わない。
export function inScope(nodeScope, wantScope) {
  if (!nodeScope || !wantScope) return false;
  return nodeScope === wantScope || String(nodeScope).startsWith(`${wantScope}/`);
}
// 自分から先祖へ（`a/b/c` → ['a/b/c','a/b','a']）。図に親の箱しか出ていないとき、
// 子スコープの成員から出る線をその親まで持ち上げるのに使う。
export function scopeChain(full) {
  const parts = String(full || '').split('/').filter(Boolean);
  const out = [];
  for (let i = parts.length; i > 0; i--) out.push(parts.slice(0, i).join('/'));
  return out;
}
const NESTED_PAD_BASE = 20, NESTED_PAD_STEP = 22;

// mode:'nested' の図を「コンテナ＋中のブロック」へ組み替える。
//  - 表示中の子を持つ**派生**ノード → container グループ（ノードとしては描かない＝枠そのものになる）
//  - それ以外の表示ノード → ブロック（箱）。子を graph に持つブロックには view~<id> リンク（遅延ドリルダウン）
//  - contains 以外のエッジは「異なるブロックの子孫どうし」を 1 本へ集約（リフティング）
function applyNested(d, sel, ids, byId, childrenOf, gedges) {
  const byGid = new Map();                       // graph id → 図のノード（先勝ち）
  for (const n of d.nodes) { const g = n.entityId || n.id; if (!byGid.has(g)) byGid.set(g, n); }
  const shown = new Set(byGid.keys());
  const kidsShown = gid => (childrenOf.get(gid) || []).filter(c => shown.has(c));
  // コンテナになれるのは派生ノードだけ（手置きノードは「手置きが勝つ」＝箱のまま置いておく）
  const containerGids = [...byGid.keys()].filter(g => byGid.get(g).__derived && kidsShown(g).length > 0);
  if (!containerGids.length && !(sel.roots || []).length) return;
  const containerSet = new Set(containerGids);
  const nearestContainer = gid => {
    let cur = byId.get(gid)?.parent;
    for (let guard = 0; cur && guard < 1000; guard++) {
      if (containerSet.has(cur)) return cur;
      cur = byId.get(cur)?.parent;
    }
    return null;
  };
  const blockGids = [...byGid.keys()].filter(g => !containerSet.has(g));
  const blockSet = new Set(blockGids);

  // members: そのコンテナの子孫にあたる全ブロック（groupRect が矩形を members から再計算するため）
  // direct: 最も近い祖先コンテナが自分であるブロック（内側レイアウトの直接の要素）
  const members = new Map(containerGids.map(g => [g, []]));
  const direct = new Map(containerGids.map(g => [g, []]));
  for (const b of blockGids) {
    const nodeId = byGid.get(b).id;
    let cur = byId.get(b)?.parent, first = true;
    for (let guard = 0; cur && guard < 1000; guard++) {
      if (containerSet.has(cur)) {
        members.get(cur).push(nodeId);
        if (first) { direct.get(cur).push(nodeId); first = false; }
      }
      cur = byId.get(cur)?.parent;
    }
  }
  // pad は「自分より下に何段コンテナがあるか」で決める（外側ほど大きく＝内側の枠と重ならない）
  const childContainers = new Map(containerGids.map(g => [g, []]));
  for (const g of containerGids) { const p = nearestContainer(g); if (p) childContainers.get(p).push(g); }
  const depthBelow = new Map();
  const depthOf = gid => {
    if (depthBelow.has(gid)) return depthBelow.get(gid);
    depthBelow.set(gid, 0);                                   // cycle 保険
    let m = 0;
    for (const c of childContainers.get(gid) || []) m = Math.max(m, depthOf(c) + 1);
    depthBelow.set(gid, m);
    return m;
  };

  const haveGroups = new Set((d.groups || []).map(g => g.id));
  const layer0 = d.layers[0].id;
  for (const gid of containerGids) {
    const gnode = byGid.get(gid);
    const id = NESTED_GROUP_PREFIX + gid;
    if (haveGroups.has(id)) continue;                          // 手置きグループが勝つ
    const group = {
      id, kind: 'container', layer: gnode.layer || layer0,
      label: gnode.label || byId.get(gid)?.name || gid,
      members: members.get(gid) || [],
      pad: NESTED_PAD_BASE + NESTED_PAD_STEP * depthOf(gid),
      __derived: true, __nodeId: gid,
      __containerParent: nearestContainer(gid) ? NESTED_GROUP_PREFIX + nearestContainer(gid) : null,
      __directMembers: direct.get(gid) || [],
    };
    // §7.3 の ▾ トグルはコンテナ側へ移す（expanded[] に居るノードだけ＝押して意味のあるものだけ）
    if (gnode.__expanded) { group.__childCount = gnode.__childCount; group.__expanded = true; }
    d.groups.push(group);
  }

  // コンテナになったノードは箱としては描かない（枠が本体）。それに繋がる派生エッジも落とす。
  const dropped = new Set(containerGids.map(g => byGid.get(g).id));
  if (dropped.size) {
    d.nodes = d.nodes.filter(n => !dropped.has(n.id));
    d.edges = d.edges.filter(e => !dropped.has(String(e.from).split(':')[0]) && !dropped.has(String(e.to).split(':')[0]));
  }

  // 遅延ドリルダウン: graph に子を持つブロックへ view~<id> リンク（手置きの link が既にあればそれが勝つ）
  for (const n of d.nodes) {
    const gid = n.entityId || n.id;
    if (!(childrenOf.get(gid) || []).length || n.link) continue;
    n.link = VIRTUAL_VIEW_PREFIX + gid;
    n.__derivedLink = true;
  }

  // エッジのリフティング（contains 以外）: 両端が「異なるブロックの子孫」なら 1 本へ集約する
  const blockOfGid = gid => {
    let cur = gid;
    for (let guard = 0; cur && guard < 1000; guard++) {
      if (blockSet.has(cur)) return cur;
      cur = byId.get(cur)?.parent;
    }
    return null;
  };
  const cache = new Map();
  const blockOf = gid => { if (!cache.has(gid)) cache.set(gid, blockOfGid(gid)); return cache.get(gid); };
  const lifted = new Map();
  for (const ge of selectEdges(gedges, sel)) {
    if (!ge || !ge.rel || ge.rel === 'contains') continue;
    if (!byId.has(ge.from) || !byId.has(ge.to)) continue;
    const a = blockOf(ge.from), b = blockOf(ge.to);
    if (!a || !b || a === b) continue;                       // ブロック内に閉じる／表示外へ出る → 描かない
    if (a === ge.from && b === ge.to) continue;              // 両端が直接表示 → 通常の派生エッジのまま
    const key = `${ge.rel}~${a}~${b}`;
    let agg = lifted.get(key);
    if (!agg) { agg = { rel: ge.rel, a, b, count: 0, samples: [] }; lifted.set(key, agg); }
    agg.count++;
    if (agg.samples.length < 5) agg.samples.push(ge.id);
  }
  const haveEdges = new Set(d.edges.map(e => e.id));
  for (const [key, agg] of lifted) {
    const id = `lift~${key}`;
    if (haveEdges.has(id)) continue;
    const e = Object.assign({}, DEFAULT_EDGE, {
      id, rel: agg.rel, from: byGid.get(agg.a).id, to: byGid.get(agg.b).id,
      label: liftLabel(d, agg.rel, agg.count),
      props: { count: agg.count, samples: agg.samples },
      __lifted: true, __derived: true,
    });
    d.edges.push(applyEdgeLook(e));
  }
}

// §75 集約線のラベル。既定は「<rel> ×N」。layout.liftLabel: "count" の図は数だけで、1 本のときは出さない
//   （「calls ×1」は線そのものと同じことしか言っていない・2026-10-25 ユーザー指摘）。本数は props.count に残る。
function liftLabel(d, rel, count, back = null) {
  if (d.layout?.liftLabel === 'count') {
    if (back != null) return Math.max(count, back) >= 2 ? `×${count}/${back}` : '';
    return count >= 2 ? `×${count}` : '';
  }
  return back != null ? `${rel} ×${count}/${back}` : `${rel} ×${count}`;
}

// §16 エッジのリフティング（nested を使わない図むけ）。
// 規則は §7.4 の nested と**同じ**: contains 以外で、両端が「異なる表示ノードの子孫」にある
// エッジを 1 本へ集約し `label = "<rel> ×N"` にする。違いは「表示ノード」の決め方だけで、
// nested は container ブロック、こちらは図に載っている派生ノードそのもの。
//
// なぜ要るか: 要約図は第 1 階層の箱しか出さない。graph のエッジはファイル間（深い階層）に
// あるので、素の deriveViews は「両端が図に載っているものだけ」を採る＝**1 本も残らない**。
// 箱だけ出て関係が見えない図は、要約図としての役目を果たさない。
function liftEdges(d, sel, byId, gedges) {
  const shown = new Map();                      // graph id → 図ノード id
  for (const n of d.nodes) shown.set(n.entityId || n.id, n.id);
  if (!shown.size) return;
  // §17: 「この箱の中身か」の判定は **スコープ → 親連鎖** の順。スコープはフォルダ階層と
  // 一致しないので、親連鎖だけだとスコープの箱へエッジが集まらない。
  const ownerOf = gid => {
    let cur = gid;
    for (let guard = 0; cur && guard < 1000; guard++) {
      if (shown.has(cur)) return cur;
      const sc = byId.get(cur)?.props?.scope;
      // §42 図に出ているのが親の箱でも、そこまで持ち上げる
      if (sc) for (const anc of scopeChain(sc)) if (shown.has(SCOPE_PREFIX + anc)) return SCOPE_PREFIX + anc;
      cur = byId.get(cur)?.parent;
    }
    return null;
  };
  const cache = new Map();
  const owner = gid => { if (!cache.has(gid)) cache.set(gid, ownerOf(gid)); return cache.get(gid); };
  const lifted = new Map();
  for (const ge of selectEdges(gedges, sel)) {
    if (!ge || !ge.rel || ge.rel === 'contains') continue;
    if (!byId.has(ge.from) || !byId.has(ge.to)) continue;
    const a = owner(ge.from), b = owner(ge.to);
    if (!a || !b || a === b) continue;                    // 箱の中に閉じる／図の外へ出る → 描かない
    if (a === ge.from && b === ge.to) continue;           // 両端が直接載っている → 通常の派生エッジ
    const key = `${ge.rel}~${a}~${b}`;
    let agg = lifted.get(key);
    if (!agg) { agg = { rel: ge.rel, a, b, count: 0, samples: [] }; lifted.set(key, agg); }
    agg.count++;
    if (agg.samples.length < 5) agg.samples.push(ge.id);
  }
  // §23.2 双方向は 1 本に束ねる。A→B と B→A を別々に描くと、**復路が往路を避けて回り込み**、
  // 13 折れの弧になる（実測: Knowledge Base ↔ App がまさにこれで、図に半弧が出ていた）。
  // 「互いに参照し合っている」は 1 本の両端矢印で言い切れるので、線を 2 本使う理由が無い。
  // 残すのは **id が辞書順で先の向き**（決定的）。逆向きの本数は label と props に残す。
  for (const [key, agg] of [...lifted]) {
    const back = lifted.get(`${agg.rel}~${agg.b}~${agg.a}`);
    if (!back || back === agg) continue;
    const forward = `${agg.a}\u0000${agg.b}` < `${agg.b}\u0000${agg.a}`;
    if (!forward) continue;                     // 逆側の番で処理する
    agg.backCount = back.count;
    agg.backSamples = back.samples;
    lifted.delete(`${agg.rel}~${agg.b}~${agg.a}`);
    void key;
  }
  const have = new Set(d.edges.map(e => e.id));
  for (const [key, agg] of lifted) {
    const id = `lift~${key}`;
    if (have.has(id)) continue;
    const two = agg.backCount > 0;
    d.edges.push(applyEdgeLook(Object.assign({}, DEFAULT_EDGE, {
      id, rel: agg.rel, from: shown.get(agg.a), to: shown.get(agg.b),
      label: liftLabel(d, agg.rel, agg.count, two ? agg.backCount : null),
      ...(two ? { arrowStart: 'arrow', arrowEnd: 'arrow' } : {}),
      props: two
        ? { count: agg.count, samples: agg.samples, backCount: agg.backCount, backSamples: agg.backSamples }
        : { count: agg.count, samples: agg.samples },
      __lifted: true, __derived: true,
    })));
  }
}

// §2-1: select を持つ図へ graph からノード/エッジを合成する（__derived）。
// 同 id の手置きノード/エッジが既にあれば手置きが勝つ（位置・見た目の上書き）。
// 手置き側に entityId が無いときだけ graph id で補い、保存時に剥がす（__derivedEntityId）。
function deriveViews(proj) {
  const gnodes = proj.graph.nodes, gedges = proj.graph.edges;
  if (!gnodes.length && !gedges.length) return;
  const byId = new Map(gnodes.map(n => [n.id, n]));
  const kidsByRel = new Map();
  for (const d of proj.diagrams) {
    const sel = d.select;
    if (!sel || typeof sel !== 'object') continue;
    const hrel = d.layout?.hierarchyRel || 'contains';
    if (!kidsByRel.has(hrel)) kidsByRel.set(hrel, childrenIndex(gnodes, gedges, hrel));
    const childrenOf = kidsByRel.get(hrel);
    const ids = selectNodeIds(sel, gnodes, gedges, hrel);
    const have = new Map((d.nodes || []).map(n => [n.id, n]));
    const layer0 = d.layers[0].id;
    // §7.1 layout.node: 派生ノードの既定サイズ（ビュー単位。抽出器の既定ビューはコンパクト h=44）
    // G15: 箱そのものを文字サイズと同じ倍率で伸ばす。ここを固定にしていたのが「特大にすると
    // 字が箱からはみ出す」の主因＝170×44 のまま字だけ 1.45 倍になっていた。w は下の autoWidth が
    // ラベル実測でさらに広げるが、h はここでしか伸びない（行高 lineH() は倍率で伸びるため）。
    const boxScale = nodeTextScale();
    const size = {
      w: Math.round(((typeof d.layout?.node?.w === 'number') ? d.layout.node.w : DEFAULT_NODE.w) * boxScale),
      h: Math.round(((typeof d.layout?.node?.h === 'number') ? d.layout.node.h : DEFAULT_NODE.h) * boxScale),
    };
    // §7.1 追補（G10）: layout.node を宣言したビューでは、ラベルが入る幅まで派生ノードを自動で広げる
    // （170×44 の箱に `icon_pack_selection.json` が入らずアイコン／サブラベルへ食い込んでいた）。
    // 上限は 2.2×w（それ以上は箱が図を壊すのでレンダラ側が … で省略し title に全文を入れる）。
    const autoWidth = typeof d.layout?.node?.w === 'number';
    const MAX_AUTO_W = 2.2;
    for (const id of ids) {
      const hand = have.get(id);
      if (hand) {
        if (!hand.entityId && byId.has(id)) { hand.entityId = id; hand.__derivedEntityId = true; }
        const hi = IMPORTANCE[importanceOf(byId.get(id))];
        if (hi) hand.__fontScale = hi.font;   // §102 手置きの箱は大きさを変えず、字の上限だけ上げる
        continue;
      }
      // 位置は持たせない（layout / grid フォールバックが後段で埋める）。w/h は layout.node か既定値。
      const n = Object.assign({}, DEFAULT_NODE, size, { ports: [], id, entityId: id, layer: layer0, __derived: true });
      if (autoWidth) {
        const ent = byId.get(id);
        const need = textWidthPx(langText(ent?.name ?? id)) + (ent?.icon ? labelIconInset() : labelPad()) + labelPad();
        // G13: ここは Math.round ではなく **ceil**。必要幅が 239.4px のとき round は 239 へ切り下げ、
        // labelBoxWidth が 0.4px 足りずレンダラが「幅は足りているはずのラベル」を … で省略する。
        // 13px 時代は端数がたまたま上へ丸まっていただけで、フォントを変えた瞬間に露見した。
        n.w = Math.min(Math.round(size.w * MAX_AUTO_W), Math.ceil(Math.max(size.w, need)));
      }
      // §102 重要度: graph の箱の importance（3＝主役・2＝重要）で箱を大きくし、字の上限も上げる
      const imp = IMPORTANCE[importanceOf(byId.get(id))];
      if (imp) { n.w = Math.round(n.w * imp.box); n.h = Math.round(n.h * imp.box); n.__fontScale = imp.font; }
      d.nodes.push(n); have.set(id, n);
    }
    // §7.3 段階展開のトグル描画用メタ（子の総数と展開状態）。派生フィールド＝保存時に剥がす。
    const expandedSet = new Set(Array.isArray(sel.expanded) ? sel.expanded : []);
    // roots/depth で階層を切り出すビューだけがトグルを持つ（rel だけで絞る図の ▸ は押しても
    // 何も起きない＝死んだ UI になるので描かない）。
    const hierarchical = Array.isArray(sel.roots) && sel.roots.length > 0;
    for (const n of (hierarchical ? d.nodes : [])) {
      const gid = n.entityId || n.id;
      if (!ids.has(gid)) continue;
      const kids = childrenOf.get(gid) || [];
      if (!kids.length) continue;
      const hidden = kids.some(c => !ids.has(c));   // まだ図に出ていない子がある＝▸ で開ける
      const isExpanded = expandedSet.has(gid);      // expanded[] 由来＝▾ で閉じられる
      if (!hidden && !isExpanded) continue;         // depth で全部出ている＝トグルは描かない（depth 意味論は不変）
      n.__childCount = kids.length;
      n.__expanded = isExpanded;
      // LR では ▸N バッジがラベルと同じ行に出るので、その幅ぶん余分に広げておく（G10）
      if (autoWidth && n.__derived && (d.layout?.direction || 'TB') === 'LR') {
        const ent = byId.get(gid);
        const need = textWidthPx(langText(ent?.name ?? gid)) + (ent?.icon ? labelIconInset() : labelPad()) + labelPad() + expanderReserve(kids.length);
        n.w = Math.min(Math.round(size.w * MAX_AUTO_W), Math.ceil(Math.max(n.w, need)));
      }
    }
    // §146 layout.node.wrap: true … 長い文の箱（資料の構成ツリーなど）。幅は layout.node.w のまま、名前が全部入るまで高さを伸ばす
    //   （既定は 1 行に収まる幅まで広げ、入らない分は … で省く）。位置を持たない箱（手で書いた副ラベル・破線だけの箱も）が対象
    if (d.layout?.node?.wrap === true) {
      const S = nodeTextScale(), lh = getNodeFontPx() * (16 / 13);
      for (const n of d.nodes) {
        if (!ids.has(n.entityId || n.id) || typeof n.x === 'number') continue;
        const ent = byId.get(n.entityId || n.id);
        const text = String(langText(n.label ?? ent?.name ?? n.id));
        const sub = n.sublabel ?? ent?.sublabel;
        n.w = size.w;
        const lines = text.split('\n').reduce((c, t) => c + countLines(t, getNodeFontPx(), labelBoxWidth(n.w, !!(n.icon || ent?.icon))), 0);
        n.h = Math.max(size.h, Math.ceil(lines * lh + (sub ? 20 : 8) * S + 16 * S + (n.__childCount ? 24 * S : 0)));   // 下辺の ▸N に字が潜らない
      }
    }
    const handEdges = new Set((d.edges || []).map(e => e.id));
    for (const ge of selectEdges(gedges, sel)) {
      if (!ge || handEdges.has(ge.id)) continue;
      if (!have.has(ge.from) || !have.has(ge.to)) continue;   // 両端が図に載っているものだけ
      const e = Object.assign({}, DEFAULT_EDGE, {
        id: ge.id, from: ge.from, to: ge.to, relationId: ge.id, __derived: true,
      });
      if (ge.label !== undefined) e.label = ge.label;
      d.edges.push(applyEdgeLook(e));
      handEdges.add(ge.id);
    }
    // select.connectedOnly (GRAPH_CONTRACT.md §2): rel-only selects (no roots/neighborsOf) pull
    // in every graph node of the matched type regardless of whether it actually carries that
    // rel, flooding the view with isolated dots. Drop derived nodes with no edge in the view;
    // hand-placed nodes are authored on purpose and are never dropped.
    if (sel.connectedOnly) {
      const connected = new Set();
      for (const e of d.edges) { connected.add(String(e.from).split(':')[0]); connected.add(String(e.to).split(':')[0]); }
      d.nodes = d.nodes.filter(n => !n.__derived || connected.has(n.id));
    }
    // §7.4 入れ子（container 合成・ドリルダウンリンク・エッジのリフティング）。
    // ノード集合を組み替えるので、ポート合成（§7.2）やレイヤ写像（§7.5）より先に行う。
    if (sel.mode === 'nested') applyNested(d, sel, ids, byId, childrenOf, gedges);
    // §16 select.lift: nested を使わない図でも子孫どうしのエッジを束ねて上げる。
    // 要約図は「第1階層の箱」だけを出すので、エッジ（ファイル間の import 等）は**必ず**
    // 両端とも図に載らず 1 本も描かれない＝「箱は出たが関係が見えない」図になる。
    else if (sel.lift) liftEdges(d, sel, byId, gedges);
    // §43 外枠: 「いま自分はどの箱の中にいるか」を図の上で示す。System Overview の外枠と
    // 同じ役割で、掘った先でも同じ形に揃える。members は**この図に出ている全ノード**なので、
    // 「メンバーでない箱に重なる」（§37）は構造上起こり得ない。
    // 既に同じ id の枠があれば作らない（手置き・生成済みが勝つ）。
    if (sel.frame && d.nodes.length) {
      const fid = `frame_${d.meta?.id || 'view'}`;
      if (!d.groups.some(g => g.id === fid)) {
        d.groups.push({
          id: fid, kind: 'container',
          label: typeof sel.frame === 'string' ? sel.frame : (sel.frame.label || ''),
          pad: Number.isFinite(sel.frame?.pad) ? sel.frame.pad : 110,
          members: d.nodes.map(n => n.id),
          __derived: true,
        });
      }
    }
    // ⚠ 順序が逆だと applyTreePorts が層を知らない（§23.4 で層またぎを見分ける必要がある）。
    applyLayerBy(d, ids, byId);                                 // §7.5
    applyTreePorts(d, new Map(d.nodes.map(n => [n.id, n])));   // §7.2
  }
}

// ─── §3 自動レイアウトのフック（実装は src/layout_algos.js＝別納品。ここは呼び出し側のみ） ───
// 契約: layoutGraph(nodes, edges, opts) → Map<id,{x,y}>
//   nodes: [{id,w,h,parent?}] / edges: [{from,to,rel?}] / opts: {algorithm,direction,nodeSep,rankSep,seed,iterations,hierarchyRel}
let layoutEngine = null;
let layoutProbe = null;
export function setLayoutEngine(fn) { layoutEngine = (typeof fn === 'function') ? fn : null; }
function resolveLayoutEngine() {
  if (layoutEngine) return layoutEngine;
  // ① 単一 HTML バンドル: build.mjs が layout_algos.js を連結すると同一スコープの関数として見える
  let bundleOrGlobalFound = false;
  try { if (typeof layoutGraph === 'function') { layoutEngine = layoutGraph; bundleOrGlobalFound = true; } } catch { /* TDZ/未定義 */ }
  // ② グローバル公開
  if (!bundleOrGlobalFound) {
    try {
      const g = globalThis.layoutGraph || globalThis.DiagramLayout?.layoutGraph;
      if (typeof g === 'function') { layoutEngine = g; bundleOrGlobalFound = true; }
    } catch { /* noop */ }
  }
  if (bundleOrGlobalFound) return layoutEngine;
  // ③ ネイティブ ESM: ①②が両方とも失敗したときだけ動的 import を 1 回だけ試す（G2 が届いたら次回 normalize
  // から効く）。単一 HTML バンドルでは①が常に成功する（layout_algos.js が同一スコープへ連結されるため）ので
  // ここには到達しない＝バンドル済み index.html が './layout_algos.js' への相対 fetch を発行して 404 を
  // console に出す事故を構造的に防ぐ。失敗（404 含む）は黙って握りつぶし、二度と再試行しない。
  if (!layoutProbe) {
    layoutProbe = (async () => {
      try { const m = await import('./layout_algos.js'); setLayoutEngine(m?.layoutGraph); } catch { /* 未提供・404 含め無言で諦める */ }
    })().catch(() => { /* 保険: 上の try/catch に加えて念のため rejection も握りつぶす */ });
  }
  return null;
}

// 依存ゼロの最終防衛: 決定的な格子詰め（layout_algos.js が無い/失敗しても NaN 座標を作らない）
function gridPositions(nodes, opts = {}) {
  const gapX = typeof opts.nodeSep === 'number' ? opts.nodeSep : 40;
  const gapY = typeof opts.rankSep === 'number' ? opts.rankSep : 60;
  const cw = Math.max(...nodes.map(n => n.w || DEFAULT_NODE.w), DEFAULT_NODE.w) + gapX;
  const ch = Math.max(...nodes.map(n => n.h || DEFAULT_NODE.h), DEFAULT_NODE.h) + gapY;
  const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
  const pos = new Map();
  nodes.forEach((n, i) => pos.set(n.id, { x: 60 + (i % cols) * cw, y: 60 + Math.floor(i / cols) * ch }));
  return pos;
}

// §2-2: x/y を持たないノードだけへ位置を入れる（手置き x/y は動かさない）。入れた位置は __autoPos。
function layoutOptsOf(d) {
    const opts = Object.assign({ direction: 'TB', nodeSep: 40, rankSep: isFlowLayout(d) ? FLOW_RANK_SEP : 90, seed: 1, iterations: 300, hierarchyRel: 'contains' },
      d.layout || {});
    // §7.4 nested: 合成済みの container グループを「入れ子の宣言」としてレイアウトへ渡す
    // （どのブロックがどの枠の直接の中身か・枠の pad は model 側にしか無い情報）。
    if (opts.algorithm === 'nested') {
      opts.containers = (d.groups || []).filter(g => g.__derived && g.__nodeId)
        .map(g => ({ id: g.id, parent: g.__containerParent || null, members: g.__directMembers || [], pad: g.pad }));
    }
    // §67 #3 layered: 枠（段の帯 platform と派生の枠を除く）をレイアウトへ渡す。メンバーを寄せ、外の箱を枠の外へ出す
    if (opts.algorithm === 'layered') {
      opts.frames = (d.groups || []).filter(g => !g.__derived && g.kind !== 'platform' && Array.isArray(g.members) && g.members.length &&
        ![g.x, g.y, g.w, g.h].every(v => typeof v === 'number'))
        .map(g => ({ id: g.id, members: g.members, pad: typeof g.pad === 'number' && g.pad >= 0 ? g.pad : 24,
          ...(opts.groupBlocks === true && g.kind === 'container' ? { minW: groupLabelWidth(g.label) } : {}),
          ...(typeof g.band === 'string' ? { band: g.band } : {}) }));   // §86 枠の置き場（groupBlocks のとき）
    }
    // §21 層帯: 層が 2 つ以上ある図では、同じ層のノードを 1 本の帯へまとめる。
    // 順は **z の降順**＝上端が最上段。iso の標高（z が高いほど上）と向きを揃えるためで、
    // 逆順にすると帯のずれと標高のずれが打ち消し合って段が再び重なる（2026-09-19 実測）。
    // layout.bandByLayer:false で従来の配置（層を見ない）へ戻せる。
    if (opts.bandByLayer !== false && (d.layers || []).length >= 2) {
      opts.layerBands = [...d.layers].sort((a, b) => (b.z || 0) - (a.z || 0)).map(l => l.id);
    }
    // §146 長い文の木（layout.node.wrap）は、葉が 2 つからでも親の下に縦に積む形を候補にする（横 1 列だと横長になりすぎる）
    if (opts.algorithm === 'tree' && d.layout?.node?.wrap === true && opts.leafMin == null) opts.leafMin = 2;
    return opts;
}
function runLayoutEngine(d, opts, gById) {
    let pos = null;
    if (opts.algorithm && opts.algorithm !== 'none') {
      const engine = resolveLayoutEngine();
      if (engine) {
        // §89 inside: 別の箱の中に積む箱（モデルの箱の中のボタンなど）はレイアウトに入れず、入れ物の箱を中身の分だけ高くする
        const inner = insideMap(d);
        const lnodes = d.nodes.filter(n => !inner.kids.has(n.id)).map(n => ({
          id: n.id, w: n.w, h: inner.minH.has(n.id) ? Math.max(n.h, inner.minH.get(n.id)) : n.h,
          parent: gById.get(n.entityId)?.parent,
          layer: n.layer,
          breakBefore: n.breakBefore,
        }));
        const ledges = d.edges.map(e => ({ from: String(e.from).split(':')[0], to: String(e.to).split(':')[0], rel: e.rel }))
          .filter(e => !inner.kids.has(e.from) && !inner.kids.has(e.to));
        try { pos = engine(lnodes, ledges, opts); } catch { pos = null; }
        if (pos && typeof pos.get !== 'function') pos = new Map(Object.entries(pos));
      }
    }
    return pos;
}
function applyLayouts(proj) {
  const gById = new Map(proj.graph.nodes.map(n => [n.id, n]));
  for (const d of proj.diagrams) {
    if (!(d.nodes || []).some(n => typeof n.x !== 'number' || typeof n.y !== 'number')) continue;
    autoFold(d, gById);   // §141 全体表示で字が 14px に届かない図は、届くまで箱の多い枠から畳む
    const missing = (d.nodes || []).filter(n => typeof n.x !== 'number' || typeof n.y !== 'number');
    const opts = layoutOptsOf(d);
    const pos = runLayoutEngine(d, opts, gById);
    const fallback = gridPositions(missing, opts);
    for (const n of missing) {
      const p = (pos && pos.get(n.id)) || fallback.get(n.id);
      if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') continue;
      n.x = p.x; n.y = p.y; n.__autoPos = true;
      if (Number.isInteger(p.col)) n.__col = p.col; else delete n.__col;
      if (pos && pos.get(n.id) === p && Number.isFinite(p.h) && p.h > n.h) n.h = p.h;   // §89 帯の高さまで伸ばした真ん中の箱
      else if (pos && pos.get(n.id) === p && insideMap(d).minH.has(n.id)) n.h = Math.max(n.h, insideMap(d).minH.get(n.id));
    }
    placeInside(d);
    if (pos && opts.algorithm === 'layered' && (opts.columns || pos.__columns) && opts.direction !== 'LR') addColumnMarks(d);   // §86 自動で列にしたときも
    splitFramesByColumn(d);
  }
}

// ─── §141 自動で畳む ───
// 自動で置く図を、空きの形（layout_algos の layoutScreen）・高さ 800px で全体表示したとき、箱の名前の字（§138）が
// 14px に届かなければ、届くまで箱の多い枠から順に 1 箱（▸N）へ畳む。押すと開く（layout.unfolded に枠の id が入る）。
// 畳んだ枠の中身・線は保存しない形で隠すだけ（stripDerived が元に戻す）。layout.fold: false で畳まない
export const FOLD_TARGET_PX = 10, FOLD_VIEW_H = 800, FOLD_MIN_LEFT = 4;
export const foldNodeId = gid => `~fold~${gid}`;
function foldCandidates(d) {
  const byId = new Map(d.nodes.map(n => [n.id, n]));
  const gs = (d.groups || []).filter(g => g.kind === 'container' && (!g.__derived || g.__dirFold) && Array.isArray(g.members) && g.members.length >= 2 &&
    ![g.x, g.y, g.w, g.h].every(v => typeof v === 'number'));
  return gs.filter(g =>
    g.members.every(id => byId.has(id) && typeof byId.get(id).x !== 'number' && !byId.get(id).inside) &&
    !gs.some(o => o !== g && o.members.every(id => g.members.includes(id))) &&   // 中に別の枠を持つ枠は畳まない
    d.nodes.length - g.members.length + 1 >= FOLD_MIN_LEFT);                       // 図のほとんどを包む枠（全体の入れ物）は畳まない
}
function foldMeasure(d, pos, screen) {
  // 置いた位置を当てた写しで、§138 と同じ測り方で測る（枠の余白・名前も入る）。位置の無い箱（§89 inside の中身）は外す
  const nodes = d.nodes.filter(n => pos.has(n.id)).map(n => ({ ...n, x: pos.get(n.id).x, y: pos.get(n.id).y, __autoPos: true }));
  const ids = new Set(nodes.map(n => n.id));
  const groups = (d.groups || []).map(g => ({ ...g, members: (g.members || []).filter(id => ids.has(id)) })).filter(g => g.members.length);
  const r = diagramTextSize({ ...d, nodes, groups }, { screen, height: FOLD_VIEW_H });
  return r && Number.isFinite(r.px) ? r.px : Infinity;
}
function foldGroup(d, g) {
  const mem = new Set(g.members);
  const kids = d.nodes.filter(n => mem.has(n.id));
  const fid = foldNodeId(g.id);
  // 畳んだ箱は図のふつうの箱（一番小さい字の箱）と同じ大きさ・字にそろえる（§102 同じ重要度は同じ大きさ）。
  //   名前は枠の名前の「 — 」より前だけ（後ろの説明は開いた枠に出る）
  const base = d.nodes.filter(n => !n.__fold && !n.__colMark).reduce((a, n) => (nameFontPx(n) < nameFontPx(a) ? n : a), kids[0]);
  const [name] = String(langText(g.label || g.id)).split(/\s+[—–]\s+/);
  const font = nameFontPx(base);
  const w = Math.max(base.w, Math.ceil(textWidthPx(name.split('\n')[0], font) + 2 * labelPad() + 2 * 13 * nodeTextScale() + expanderReserve(kids.length)));
  const fn = Object.assign({}, DEFAULT_NODE, { id: fid, type: 'block', label: name,
    w, h: base.h, layer: kids[0].layer, ports: [],
    __derived: true, __fold: g.id, __childCount: kids.reduce((c, k) => c + (k.__fold ? k.__childCount || 1 : 1), 0), __expanded: false,
    ...(base.__tierFont ? { __tierFont: base.__tierFont, __tierSubFont: base.__tierSubFont, __tierLines: 1 } : {}) });
  if (!d.__preFold) d.__preFold = { nodes: d.nodes, edges: d.edges, groups: d.groups };
  const idx = d.nodes.findIndex(n => mem.has(n.id));
  d.nodes = d.nodes.filter(n => !mem.has(n.id));
  d.nodes.splice(Math.max(0, idx), 0, fn);
  const seen = new Set(), edges = [];
  for (const e of d.edges) {
    const a = String(e.from).split(':')[0], b = String(e.to).split(':')[0];
    if (!mem.has(a) && !mem.has(b)) { edges.push(e); continue; }
    const from = mem.has(a) ? fid : e.from, to = mem.has(b) ? fid : e.to;
    if (from === to) continue;
    const key = `${String(from).split(':')[0]}\u0000${String(to).split(':')[0]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push(Object.assign({}, e, { from: String(from).split(':')[0], to: String(to).split(':')[0], __derived: true, __foldEdge: true }));
  }
  d.edges = edges;
  // 畳んだ枠の中だけにある枠（入れ子の枠・層の板）は消す。残すと 1 箱に枠が重なり、名前が重なって読めない
  d.groups = d.groups.filter(o => o !== g && !((o.members || []).length && o.members.every(id => mem.has(id)))).map(o => (o.members || []).some(id => mem.has(id))
    ? Object.assign({}, o, { members: [...o.members.filter(id => !mem.has(id)), ...(o.members.includes(fid) ? [] : [fid])] }) : o);
}
// 枠の無い図で、箱を graph の親（フォルダ）ごとに束ねた仮の枠（派生・畳む候補にだけ使う）
function addDirGroups(d, gById, only = null) {
  if ((d.groups || []).some(g => g.kind === 'container' && !g.__derived)) return false;
  const by = new Map();
  for (const n of d.nodes) {
    if (typeof n.x === 'number' || n.inside) continue;
    // 畳んだフォルダの箱は、そのフォルダの親で束ねる（フォルダを上へ順に畳む）
    const dir = typeof n.__fold === 'string' && n.__fold.startsWith('~dir~') ? n.__fold.slice(5) : null;
    const par = gById.get(dir || n.entityId || n.id)?.parent;
    if (!par) continue;
    if (!by.has(par)) by.set(par, []);
    by.get(par).push(n.id);
  }
  // 同じフォルダがもう畳んである（そのフォルダの直下の箱を先に畳んだ）とき、あとから来た子フォルダの箱はその畳んだ箱と一緒に束ねる。
  //   別々に束ねると同じ id（~fold~~dir~<フォルダ>）の箱が 2 つでき、同じ所に重なって描かれる（2026-11-12 references）
  for (const n of d.nodes) {
    const dir = typeof n.__fold === 'string' && n.__fold.startsWith('~dir~') ? n.__fold.slice(5) : null;
    if (!dir || !by.has(dir)) continue;
    for (const [, list] of by) { const i = list.indexOf(n.id); if (i >= 0) list.splice(i, 1); }
    by.get(dir).push(n.id);
  }
  const add = [];
  for (const [par, members] of by) {
    if (members.length < 2 || d.groups.some(g => g.id === `~dir~${par}`) || (only && !only.includes(`~dir~${par}`))) continue;
    // 名前は親も添える（同じ名前のフォルダ scripts/ などを見分けるため）
    add.push({ id: `~dir~${par}`, kind: 'container', label: String(par).split('/').filter(Boolean).slice(-2).join('/') + '/', members,
      __derived: true, __dirFold: true });
  }
  if (add.length) d.groups = [...(d.groups || []), ...add];   // 元の配列は書き換えない（戻すときの写しが汚れないように）
  return add.length > 0;
}
function autoFold(d, gById) {
  if (d.layout?.fold === false || !d.layout?.algorithm || d.layout.algorithm === 'none') return;
  const engine = resolveLayoutEngine();
  if (!engine) return;
  const screen = typeof engine.getScreen === 'function' ? engine.getScreen() : 1.5;
  const measure = () => { const pos = runLayoutEngine(d, layoutOptsOf(d), gById); return pos ? foldMeasure(d, pos, screen) : Infinity; };
  const snap = () => ({ nodes: d.nodes, edges: d.edges, groups: d.groups, pre: d.__preFold });
  const back = sn => { d.nodes = sn.nodes; d.edges = sn.edges; d.groups = sn.groups; if (sn.pre) d.__preFold = sn.pre; else delete d.__preFold; };
  const folded = [];
  let px = measure();
  if (px >= FOLD_TARGET_PX) return;
  let best = { px, sn: snap(), n: 0 };
  if (foldCandidates(d).length) {
    // 枠のある図: 試しに畳んで一番大きく見える枠を 1 つずつ（同じなら箱の多い枠）
    for (let guard = 0; guard < 50 && px < FOLD_TARGET_PX; guard++) {
      const cands = foldCandidates(d);
      if (!cands.length) break;
      let pick = null;
      for (const g of cands) {
        const sn = snap();
        foldGroup(d, g);
        const v = measure();
        back(sn);
        if (!pick || v > pick.v + 0.05 || (Math.abs(v - pick.v) <= 0.05 && g.members.length > pick.g.members.length)) pick = { g, v };
      }
      foldGroup(d, pick.g);
      folded.push(pick.g.id);
      px = pick.v;
      if (px > best.px + 0.05) best = { px, sn: snap(), n: folded.length };
    }
  } else if (d.layout.algorithm === 'layered' && Array.isArray(d.select?.rels) && d.select.rels.length && !d.select.rels.includes('contains')) {
    // 枠の無い線の図（select の rels で作る依存図など。木・入れ子の図は ▸ の段階展開があるので対象外）: 親フォルダごとの仮の枠を作り、深いフォルダから 1 段ずつまとめて畳む
    for (let guard = 0; guard < 20 && px < FOLD_TARGET_PX; guard++) {
      if (!addDirGroups(d, gById)) break;
      const cands = foldCandidates(d).filter(g => g.__dirFold);
      for (const g of cands) { foldGroup(d, g); folded.push(g.id); }
      d.groups = d.groups.filter(g => !g.__dirFold);   // 畳まなかった（畳めなかった）仮の枠は描かない
      if (!cands.length) break;
      px = measure();
      if (px > best.px + 0.05) best = { px, sn: snap(), n: folded.length };
    }
  }
  // 畳んでも大きくならなかった分は戻す（一番大きく見えた所まで）
  if (px < FOLD_TARGET_PX && best.n < folded.length) { back(best.sn); folded.length = best.n; }
  // 人が開いた枠（layout.unfolded）は畳まない。開いても別の枠が新しく畳まれないよう、畳む枠は「誰も開いていないとき」の集合から選ぶ
  const unfolded = new Set(Array.isArray(d.layout?.unfolded) ? d.layout.unfolded : []);
  if (d.__preFold && folded.some(id => unfolded.has(id))) {
    const keep = folded.filter(id => !unfolded.has(id));
    const dirsUsed = folded.some(id => String(id).startsWith('~dir~'));
    back({ nodes: d.__preFold.nodes, edges: d.__preFold.edges, groups: d.__preFold.groups });
    if (dirsUsed) { for (let k = 0; k < 20 && addDirGroups(d, gById, keep); k++) for (const g of d.groups.filter(o => o.__dirFold && keep.includes(o.id))) foldGroup(d, g); d.groups = d.groups.filter(g => !g.__dirFold); }
    for (const id of keep) { const g = d.groups.find(o => o.id === id); if (g) foldGroup(d, g); }
  }
  // 開いた枠（layout.unfolded）には右上に ▾ を付ける（押すと畳み直す）
  for (const id of unfolded) {
    const g = (d.groups || []).find(o => o.id === id);
    if (g) { g.__expanded = true; g.__childCount = (g.members || []).length; g.__nodeId = foldNodeId(g.id); }
  }
}

// §89 node.inside = 入れ物の箱の id。入れ物の下側に、中身の箱を上から順に縦に積む（入れ物の字は上半分に残る）。
// 位置を持たない中身だけを置く（手置きの x / y は動かさない）。描く順は入れ物の後ろ（上に重ねて見せる）
const INSIDE_PAD = 16, INSIDE_GAP = 10, INSIDE_LABEL = 36;
function insideMap(d) {
  const byId = new Map((d.nodes || []).map(n => [n.id, n]));
  const kids = new Map(), minH = new Map();
  for (const n of d.nodes || []) {
    if (typeof n.inside !== 'string' || n.inside === n.id || !byId.has(n.inside) || byId.get(n.inside).inside) continue;
    if (!kids.has(n.inside)) kids.set(n.inside, []);
    kids.get(n.inside).push(n);
  }
  const ids = new Set();
  for (const [host, list] of kids) {
    list.forEach(n => ids.add(n.id));
    const stack = list.reduce((s, n) => s + n.h, 0) + INSIDE_GAP * (list.length - 1) + INSIDE_PAD;
    minH.set(host, 2 * (stack + INSIDE_LABEL));   // 字は真ん中に描かれるので、中身は下半分に収める
  }
  return { kids: ids, byHost: kids, minH };
}
function placeInside(d) {
  const { byHost } = insideMap(d);
  if (!byHost.size) return;
  const byId = new Map(d.nodes.map(n => [n.id, n]));
  for (const [hid, list] of byHost) {
    const h = byId.get(hid);
    if (![h.x, h.y, h.w, h.h].every(Number.isFinite)) continue;
    let y = h.y + h.h - INSIDE_PAD - (list.reduce((s, n) => s + n.h, 0) + INSIDE_GAP * (list.length - 1));
    for (const n of list) {
      if (typeof n.x !== 'number' || typeof n.y !== 'number' || n.__autoPos) { n.x = Math.round(h.x + (h.w - n.w) / 2); n.y = Math.round(y); n.__autoPos = true; }
      y += n.h + INSIDE_GAP;
    }
  }
  // 描く順: 中身は入れ物の後ろ
  const kidIds = new Set([...byHost.values()].flat().map(n => n.id));
  const rest = d.nodes.filter(n => !kidIds.has(n.id)), out = [];
  for (const n of rest) { out.push(n); if (byHost.has(n.id)) out.push(...byHost.get(n.id)); }
  d.nodes.splice(0, d.nodes.length, ...out);
}

// §135 列をまたぐ枠（長いループ）は列ごとに分けて描く。最初の列の部分は元の枠（__partMembers で中身を絞る）、
// 続きの列の部分は派生の枠（名前の頭に「…」）。保存は元の枠のまま
function splitFramesByColumn(d) {
  d.groups = (d.groups || []).filter(g => !g.__splitOf);
  const byId = new Map(d.nodes.map(n => [n.id, n]));
  for (const g of [...d.groups]) {
    delete g.__partMembers;
    if (g.kind === 'platform' || g.__derived || !Array.isArray(g.members)) continue;
    const cols = [...new Set(g.members.map(id => byId.get(id)?.__col).filter(Number.isInteger))].sort((a, b) => a - b);
    if (cols.length < 2) continue;
    const of = k => g.members.filter(id => byId.get(id)?.__col === k);
    g.__partMembers = of(cols[0]);
    cols.slice(1).forEach(k => d.groups.push({ ...g, id: `${g.id}~cont${k}`, label: g.label ? `… ${g.label}` : g.label,
      members: of(k), __partMembers: undefined, __derived: true, __splitOf: g.id }));
  }
}

// §69 列をまたぐ線を ①②… の印に付け替える（派生・保存しない）。
// 列をまたぐ線＝前向きなのに行き先が出どころより上にあり、右の列にある線（戻り線は同じ列の中で上を向く）。
// 元の線は出どころ→下の印までを描き（__viaOut）、上の印→行き先は派生の線で描く。
const COL_MARKS = '①②③④⑤⑥⑦⑧⑨⑩';
function addColumnMarks(d) {
  const byId = new Map(d.nodes.map(n => [n.id, n]));
  const crossing = d.edges.filter(e => {
    const a = byId.get(String(e.from).split(':')[0]), b = byId.get(String(e.to).split(':')[0]);
    return a && b && a.__autoPos && b.__autoPos && b.y + b.h <= a.y && b.x >= a.x + a.w;
  }).sort((p, q) => byId.get(String(p.from).split(':')[0]).x - byId.get(String(q.from).split(':')[0]).x);
  crossing.forEach((e, i) => {
    const a = byId.get(String(e.from).split(':')[0]), b = byId.get(String(e.to).split(':')[0]);
    const label = COL_MARKS[i] || String(i + 1);
    const mk = (id, x, y) => ({ ...DEFAULT_NODE, id, type: 'circle', label, x, y, w: 40, h: 40, ports: [], layer: a.layer,
      style: { stroke: '#c2410c', strokeWidth: 2 }, __derived: true, __colMark: true });
    // §135 列をまたぐ枠の中で切ったときは、枠の見出し・余白の外に印を置く
    const spans = (n, before) => (d.groups || []).filter(g => g.kind === 'container' && !g.__derived && (g.members || []).includes(n.id) &&
      g.members.some(id => { const m = byId.get(id); return m && Number.isInteger(m.__col) && Number.isInteger(n.__col) && (before ? m.__col < n.__col : m.__col > n.__col); }));
    const padOf = g => typeof g.pad === 'number' && g.pad >= 0 ? g.pad : 24;
    const below = spans(a, false).reduce((t, g) => t + padOf(g), 0), above = spans(b, true).reduce((t, g) => t + padOf(g) + 34, 0);
    const out = mk(`~col${i + 1}~out`, Math.round(a.x + a.w / 2 - 20), Math.round(a.y + a.h + COL_MARK_GAP + Math.max(0, below - 24)));
    const inn = mk(`~col${i + 1}~in`, Math.round(b.x + b.w / 2 - 20), Math.round(b.y - 40 - COL_MARK_GAP - above));
    d.nodes.push(out, inn);
    e.__viaOut = out.id;
    d.edges.push(Object.assign({}, DEFAULT_EDGE, { id: `~col${i + 1}~edge`, from: inn.id, to: e.to, arrowEnd: 'arrow', arrowStart: 'none', line: 'solid', __derived: true }));
  });
  // §135 ループの枠を列の途中で切ったとき、前の列へ戻る線（ループの戻り線）も印で繋ぐ。
  //   印は箱（とその列の枠）の右に置き、線の種類（点線など）は元の線のまま
  const colOf = n => Number.isInteger(n.__col) ? n.__col : null;
  const backs = d.edges.filter(e => {
    if (e.__viaOut) return false;
    const a = byId.get(String(e.from).split(':')[0]), b = byId.get(String(e.to).split(':')[0]);
    return a && b && a.__autoPos && b.__autoPos && colOf(a) != null && colOf(b) != null && colOf(a) > colOf(b);
  });
  const rightOf = n => {
    let r = n.x + n.w;
    for (const g of d.groups || []) {
      if (g.kind !== 'container' || g.__derived || !(g.members || []).includes(n.id)) continue;
      const ms = g.members.map(id => byId.get(id)).filter(m => m && colOf(m) === colOf(n));
      r = Math.max(r, ...ms.map(m => m.x + m.w + (typeof g.pad === 'number' && g.pad >= 0 ? g.pad : 24)));
    }
    return r;
  };
  backs.forEach((e, j) => {
    const i = crossing.length + j;
    const a = byId.get(String(e.from).split(':')[0]), b = byId.get(String(e.to).split(':')[0]);
    const label = COL_MARKS[i] || String(i + 1);
    const mk = (id, n) => ({ ...DEFAULT_NODE, id, type: 'circle', label, x: Math.round(rightOf(n) + 16), y: Math.round(n.y + n.h / 2 - 20), w: 40, h: 40, ports: [], layer: a.layer,
      style: { stroke: '#c2410c', strokeWidth: 2 }, __derived: true, __colMark: true });
    const out = mk(`~col${i + 1}~out`, a), inn = mk(`~col${i + 1}~in`, b);
    d.nodes.push(out, inn);
    e.__viaOut = out.id;
    d.edges.push(Object.assign({}, DEFAULT_EDGE, { id: `~col${i + 1}~edge`, from: inn.id, to: e.to, arrowEnd: 'arrow', arrowStart: 'none',
      line: e.line || 'solid', ...(e.style ? { style: e.style } : {}), __derived: true }));
  });
}

// entityId/relationId を解決し、表示フィールドを台帳から実体化する。
// 実体化は override 未指定のキーのみ。継承したキーは __inherited(Props/Rel) に記録し、
// projectToJSON/toJSON で剥がすことで保存 JSON に台帳データが二重化しない（ラウンドトリップ保持）。
// __ 始まりの派生フィールドは非シリアライズ（シリアライズ関数が削除する）。
function resolveLedger(proj, rawDiagrams) {
  const entMap = new Map(proj.graph.nodes.map(e => [e.id, e]));
  const relMap = new Map(proj.graph.edges.map(r => [r.id, r]));
  proj.diagrams.forEach((d, di) => {
    const rawNodes = new Map((rawDiagrams[di]?.nodes || []).map(n => [n.id, n]));
    for (const node of d.nodes) {
      if (!node.entityId) continue;
      const ent = entMap.get(node.entityId);
      if (!ent) continue; // dangling は warning（validate）・描画は node の素の値でグレースフル
      node.__entity = ent;
      const rn = rawNodes.get(node.id) || {};
      const inh = [];
      const take = (key, val) => { if (val !== undefined && rn[key] === undefined) { node[key] = val; inh.push(key); } };
      if (rn.label === undefined && ent.name !== undefined) { node.label = ent.name; inh.push('label'); }
      take('type', ent.type);
      take('sublabel', ent.sublabel);
      take('icon', ent.icon);
      take('shape3d', ent.shape3d);
      if (ent.props) {
        const rp = rn.props || {};
        node.props = Object.assign({}, ent.props, node.props || {}); // entity 既定 + node override（node 優先）
        node.__inheritedProps = Object.keys(ent.props).filter(k => rp[k] === undefined);
      }
      node.__inherited = inh;
    }
    const rawEdges = new Map((rawDiagrams[di]?.edges || []).map(e => [e.id, e]));
    for (const edge of d.edges) {
      if (!edge.relationId) continue;
      const rel = relMap.get(edge.relationId);
      if (!rel) continue;
      edge.__relation = rel;
      const re = rawEdges.get(edge.id) || {};
      if (re.rel === undefined && rel.rel !== undefined) {
        edge.rel = rel.rel; edge.__inheritedRel = true;
        // 見た目の明示指定が raw に一切なければ rel から導出。導出した look は __inheritedRelLook で記録し
        // serialize 時に剥がす＝関係台帳の rel を後編集しても次の normalize で新 rel から look が再導出される。
        if (re.preset === undefined && re.arrowStart === undefined && re.arrowEnd === undefined && re.line === undefined) {
          const p = EDGE_PRESETS[REL_PRESETS[rel.rel]];
          if (p) { edge.arrowStart = p.arrowStart ?? 'none'; edge.arrowEnd = p.arrowEnd ?? 'none'; edge.line = p.line ?? 'solid'; edge.__inheritedRelLook = true; }
        }
      }
    }
  });
}

// 双方向トレースの派生インデックス（Map・非シリアライズ）。normalizeProject で 1 回構築。
function buildIndex(proj) {
  const push = (map, key, val) => { let a = map.get(key); if (!a) { a = []; map.set(key, a); } a.push(val); };
  const entities = new Map(proj.graph.nodes.map(e => [e.id, e]));
  const relations = new Map(proj.graph.edges.map(r => [r.id, r]));
  const occurrences = new Map();     // entityId → [{diagramId,nodeId}]
  const edgeOccurrences = new Map(); // relationId → [{diagramId,edgeId}]
  const relByEntity = new Map();     // entityId → Set(relationId)
  const childrenOf = new Map();      // parentId → [entityId]
  for (const d of proj.diagrams) {
    for (const n of d.nodes) if (n.entityId) push(occurrences, n.entityId, { diagramId: d.meta.id, nodeId: n.id });
    for (const e of d.edges) if (e.relationId) push(edgeOccurrences, e.relationId, { diagramId: d.meta.id, edgeId: e.id });
  }
  for (const r of proj.graph.edges) for (const eid of [r.from, r.to]) if (eid) {
    let s = relByEntity.get(eid); if (!s) { s = new Set(); relByEntity.set(eid, s); } s.add(r.id);
  }
  for (const e of proj.graph.nodes) if (e.parent) push(childrenOf, e.parent, e.id);
  return { entities, relations, occurrences, edgeOccurrences, relByEntity, childrenOf };
}

// ─── 台帳ヘルパ（双方向トレース） ───
export function entityById(proj, id) { return proj?.index?.entities.get(id) || (proj?.entities || []).find(e => e.id === id) || null; }
export function relationById(proj, id) { return proj?.index?.relations.get(id) || (proj?.relations || []).find(r => r.id === id) || null; }
export function occurrencesOf(proj, entityId) { return proj?.index?.occurrences.get(entityId) || []; }
export function edgeOccurrencesOf(proj, relationId) { return proj?.index?.edgeOccurrences.get(relationId) || []; }
export function relationsOf(proj, entityId) {
  const ids = proj?.index?.relByEntity.get(entityId);
  return ids ? [...ids].map(id => relationById(proj, id)).filter(Boolean) : [];
}
export function entitiesOf(proj, relationId) {
  const r = relationById(proj, relationId);
  return r ? { from: entityById(proj, r.from), to: entityById(proj, r.to) } : null;
}
export function childEntities(proj, parentId) {
  return (proj?.index?.childrenOf.get(parentId) || []).map(id => entityById(proj, id)).filter(Boolean);
}
// §7.3 折りたたみ時に子孫 id を expanded[] から除くための祖先判定（parent 鎖を上へ辿る・cycle 安全）
export function isDescendantOf(proj, id, ancestorId) {
  let cur = entityById(proj, id)?.parent;
  for (let guard = 0; cur && guard < 1000; guard++) {
    if (cur === ancestorId) return true;
    cur = entityById(proj, cur)?.parent;
  }
  return false;
}

export function rootEntities(proj) {
  return (proj?.entities || []).filter(e => !e.parent || !entityById(proj, e.parent));
}
export function entityFreshId(proj, prefix = 'E-') {
  const taken = new Set((proj?.entities || []).map(e => e.id));
  let i = 0, id;
  do { id = `${prefix}${(++i).toString(36)}`; } while (taken.has(id));
  return id;
}
export function relationFreshId(proj, prefix = 'R-') {
  const taken = new Set((proj?.relations || []).map(r => r.id));
  let i = 0, id;
  do { id = `${prefix}${(++i).toString(36)}`; } while (taken.has(id));
  return id;
}

// ─── §13 公開範囲（visibility）— 純関数・DOM 非依存 ───
// 「このノードの実体は世界から読めるのか」をモデルの一級の属性として持つ。
// これが無かったために、private リポジトリの構造図が public な配信先に載っていることを
// ツール上から誰も見て取れなかった（§13 の動機）。
//   project.visibility   … このプロジェクトの正本の置き場所（'public' | 'private'）
//   project.publicOrigins… 公開だと**宣言済み**のオリジン（抽出器が rules.externals の public から書く）
//   node.props.visibility… 個別指定。無ければ href の行き先が公開オリジンなら public、でなければ
//                          プロジェクトの visibility を継承する
export function projectVisibility(proj) {
  const v = proj?.project?.visibility;
  return v === 'public' || v === 'private' ? v : null;
}
function publicOriginsOf(proj) {
  const list = proj?.project?.publicOrigins;
  return Array.isArray(list) ? list.filter(s => typeof s === 'string' && s) : [];
}
function originOf(url) {
  try { return new URL(String(url)).origin; } catch { return null; }
}
// ノード（図ノード / 台帳エンティティのどちらでも）の公開範囲。判定できなければ null。
export function visibilityOf(proj, node) {
  if (!node) return null;
  let props = node.props || null;
  if (node.entityId && (!props || props.visibility === undefined)) {
    const ent = entityById(proj, node.entityId);
    if (ent?.props) props = Object.assign({}, ent.props, props || {});
  }
  const explicit = props?.visibility;
  if (explicit === 'public' || explicit === 'private') return explicit;
  const href = props?.href;
  if (href) {
    const o = originOf(href);
    if (o && publicOriginsOf(proj).includes(o)) return 'public';
  }
  return projectVisibility(proj);
}
// §13.2 露出検知: private を宣言しているプロジェクトが、そのプロジェクト自身が「公開」と
// 宣言したオリジンから配信されている状態。**これがツールに出ていれば今回の件は初回で気づけた**。
// 戻り値は検知した公開オリジン（無ければ null）。origin は呼び出し側が渡す（DOM 非依存を保つため）。
export function publicHostExposure(proj, origin) {
  if (projectVisibility(proj) !== 'private') return null;
  if (!origin || origin === 'null') return null;
  return publicOriginsOf(proj).includes(origin) ? origin : null;
}

// ─── §12 ノードの実体を開く（open）— 純関数・DOM 非依存 ───
// 「このノードはどこで開けるか」だけを決める。実際の表示（iframe / img / pre）は editor.js。
// 優先順（§12.1）: ① props.href（明示・抽出器の rules.hrefs / externals 由来）
//                  ② sourceRoot ＋ props.path（このファイル群がどこで配信されているかの基点）
//                  ③ props.preview（抽出時に埋めた抜粋＝fetch できない環境の最後の砦）
// どれも無ければ null＝「開く」ボタンを出さない（無効なボタンを出さない）。
const OPEN_HTML_EXTS = new Set(['.html', '.htm']);
// §78 STL は図ツールの中央で 3D 表示する（テキストとして取りに行かない・抽出器も中身を読まない）
const OPEN_STL_EXTS = new Set(['.stl']);
const OPEN_IMAGE_EXTS = new Set(['.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp']);
// §12.5 テキストとして読んでも意味が無いもの。**取りに行かない**。
// ⚠ 2026-09-20 実測: 6.3 MiB の .lz4 を開くと 6.6 MB を全部落として UTF-8 で復号し、
//    200 KB 分の文字化け（\u0000 混じり）を <pre> に出していた（4.1 秒・警告なし）。
//    グラフには props.ext も props.size も入っているのに、どちらも見ていなかった。
const OPEN_BINARY_EXTS = new Set([
  '.lz4', '.zst', '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar',
  '.bin', '.dat', '.db', '.sqlite', '.wasm', '.pack', '.idx',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.ico', '.icns',
  '.pdf', '.mp3', '.mp4', '.mov', '.wav', '.ogg', '.webm', '.psd',
  // 2026-09-21 追加。§33 で除外をやめ、抽出器が「バイナリはノードにするが読まない」の判定を
  // ここへ一本化した（bin/extract.mjs の isBinaryOrImagePath が openKindOfPath を流用する）。
  // そのとき、旧 extract.mjs 側のリストにあってここに無い 9 種が判明した。
  // 片方にしかない状態を残すと、また 2 つのリストが食い違う（このプロジェクトが何度も踏んだ形）。
  '.tar', '.jar', '.class', '.exe', '.dll', '.so', '.dylib', '.pyc', '.o', '.a',
]);

// ?root= の上書き（§12.1）。起動スクリプトが URL から読んで一度だけ入れる。
// **project.sourceRoot 自体は書き換えない**（authored data を URL パラメータで汚すと
// projectToJSON がバイト同一でなくなり §6/§12.4 のハードゲートを破るため）。
let sourceRootOverride = null;
export function setSourceRootOverride(root) {
  const v = typeof root === 'string' ? root.trim() : '';
  sourceRootOverride = v || null;
}
export function getSourceRootOverride() { return sourceRootOverride; }

function openBaseURI() {
  if (typeof document !== 'undefined' && document.baseURI) return document.baseURI;
  if (typeof location !== 'undefined' && location.href) return location.href;
  return 'http://localhost/';   // node（verify.mjs が model.js を直 import するとき）の既定
}
function openPageOrigin(base) {
  if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') return location.origin;
  try { return new URL(base).origin; } catch { return null; }
}
// §81 開き先が「この図ツール自身（同じオリジン・同じパス）＋ ?src=<…>.json」なら、図への入口とみなす。
// 拡張子が無いのでそのままだとテキスト扱いになり、図ツールの HTML が右ペインに出てしまう（2026-11-07 ユーザー報告）。
// 返り値: { src: 絶対 URL, tour, step } か null。src はリンクの URL を基準に解決する
const toolPathOf = p => String(p || '').replace(/\/index\.html?$/i, '/');
export function diagramLinkOf(url, base = openBaseURI(), pageOrigin = openPageOrigin(base)) {
  let u, b;
  try { u = new URL(url, base); b = new URL(base); } catch { return null; }
  if (!pageOrigin || u.origin !== pageOrigin || toolPathOf(u.pathname) !== toolPathOf(b.pathname)) return null;
  const src = u.searchParams.get('src');
  if (!src || !/\.json$/i.test(src.split(/[?#]/)[0])) return null;
  let abs;
  try { abs = new URL(src, u).href; } catch { return null; }
  const step = Number(u.searchParams.get('step'));
  return { src: abs, tour: u.searchParams.get('tour') || null, step: Number.isInteger(step) && step > 0 ? step : null };
}
// 拡張子だけで表示方法を決める（§12.3）。拡張子なし＝テキスト扱い。
export function openKindOfPath(p) {
  const m = String(p || '').toLowerCase().match(/\.[a-z0-9]+$/);
  const ext = m ? m[0] : '';
  if (OPEN_HTML_EXTS.has(ext)) return 'html';
  if (OPEN_STL_EXTS.has(ext)) return 'stl';
  if (OPEN_IMAGE_EXTS.has(ext)) return 'image';
  if (OPEN_BINARY_EXTS.has(ext)) return 'binary';
  return 'text';
}

// §66 ソースの行。props.line（1 始まり）があれば開き先に line を足し、private の図で
// project.sourceUrl（`${path}` `${line}` を置き換える URL の型）があれば、その行を開く URL（lineUrl）も足す。
// lineUrl は別のタブで開くリンクにだけ使う（取得も埋め込みもしない・§12.4）。public の図では作らない
// （private のリポジトリの場所を世界へ出さない）。開き先が他に無くても lineUrl だけで「開く」を出す。
export function sourceLineUrl(proj, path, line) {
  const tpl = proj?.project?.sourceUrl;
  if (typeof tpl !== 'string' || !tpl.trim() || projectVisibility(proj) !== 'private' || !path) return null;
  const p = String(path).replace(/^\/+/, '').replace(/^\.\//, '');
  const enc = p.split('/').map(encodeURIComponent).join('/');
  let u = tpl.trim();
  u = line ? u.replaceAll('${line}', String(line)) : u.replace(/#[^#]*\$\{line\}.*$/, '').replaceAll('${line}', '');
  u = u.replaceAll('${path}', enc);
  try { const url = new URL(u); return /^https?:$/.test(url.protocol) ? url.href : null; } catch { return null; }
}
export function openTargetOf(proj, node) {
  if (!node) return null;
  let props = node.props || {};
  if (node.entityId) { const ent = entityById(proj, node.entityId); if (ent?.props) props = Object.assign({}, ent.props, node.props || {}); }
  const n = Number(props.line);
  const line = Number.isInteger(n) && n > 0 ? n : null;
  const path = typeof props.path === 'string' ? props.path.trim() : '';
  const lineUrl = path && !isFolderNode(proj, node) ? sourceLineUrl(proj, path, line) : null;
  let t = openTargetBase(proj, node);
  if (!t && lineUrl) t = { kind: 'preview', url: null, sameOrigin: false, preview: null, previewTruncated: false, source: 'sourceUrl', path };
  if (!t) return null;
  if (line) t.line = line;
  if (lineUrl) t.lineUrl = lineUrl;
  // §82 「開く」ボタンの文言（任意・40 字まで）。例: 「コード解析を開く」
  if (typeof props.openLabel === 'string' && props.openLabel.trim()) t.openLabel = props.openLabel.trim().slice(0, 40);
  return t;
}
function openTargetBase(proj, node) {
  if (!node) return null;
  // 図ノードは resolveLedger で entity の props を継承済みだが、台帳ノードを直接渡された場合や
  // 継承前の生ノードでも動くよう entityId からも引く（node 側が優先）。
  let props = node.props || null;
  if (node.entityId && (!props || (props.href === undefined && props.path === undefined && props.preview === undefined))) {
    const ent = entityById(proj, node.entityId);
    if (ent?.props) props = Object.assign({}, ent.props, props || {});
  }
  props = props || {};
  const preview = typeof props.preview === 'string' && props.preview ? props.preview : null;
  const previewTruncated = !!props.previewTruncated;
  const base = openBaseURI();
  const pageOrigin = openPageOrigin(base);
  // ⚠ 開き先の形を作るのは**この関数だけ**にする。以前は sourceRoot+path の枝が同じ形を
  //    その場で組み立てており、props.size を足したとき片方にしか入らなかった（§12.5 の
  //    「全体は N MiB」がローカル経路でだけ出ない、という形で出た）。
  const mk = (source, raw, label, from = base) => {
    let u;
    try { u = new URL(raw, from); } catch { return null; }
    const diagram = diagramLinkOf(u.href, base, pageOrigin);   // §81
    return {
      kind: diagram ? 'diagram' : openKindOfPath(u.pathname), url: u.href, ...(diagram ? { diagram } : {}),
      sameOrigin: !!pageOrigin && u.origin === pageOrigin,
      preview, previewTruncated, source, path: label,
      // §12.5 抽出時に分かっている大きさ。取りに行く前に「重いです」と言うために使う。
      size: typeof props.size === 'number' ? props.size : null,
    };
  };
  // ① href（props.href が正。node.href は図ノードの「外部URL」欄＝互換のため後段で受ける）
  const href = typeof props.href === 'string' && props.href.trim() ? props.href.trim()
    : (typeof node.href === 'string' && node.href.trim() ? node.href.trim() : '');
  if (href) { const t = mk('href', href, href); if (t) return t; }
  // ② sourceRoot（?root= の上書きが優先）＋ path
  const rootRaw = sourceRootOverride ?? proj?.project?.sourceRoot;
  const root = typeof rootRaw === 'string' ? rootRaw.trim() : '';
  const path = typeof props.path === 'string' ? props.path.trim() : '';
  // フォルダは path を持つが実体（ファイル）が無い＝組み立てた URL は必ず 404 になる。
  // ① の href は通す（公開スライスのフォルダは配信先 URL を持つため）。
  if (root && path && !isFolderNode(proj, node)) {
    const dir = root.endsWith('/') ? root : root + '/';
    let rootURL;
    try { rootURL = new URL(dir, base); } catch { rootURL = null; }
    if (rootURL) {
      const rel = path.replace(/^\/+/, '').replace(/^\.\//, '');
      const t = mk('sourceRoot', rel, path, rootURL);
      if (t) return t;
    }
  }
  // ③ preview のみ
  if (preview) return { kind: 'preview', url: null, sameOrigin: false, preview, previewTruncated, source: 'preview', path: path || null };
  return null;
}

export function validateProject(raw) {
  const errors = [], warnings = [];
  const diagrams = Array.isArray(raw?.diagrams) ? raw.diagrams : [raw];
  if (!diagrams.length) { errors.push('diagrams が空です'); return { errors, warnings }; }
  const ids = new Set();
  const graphIds = new Set((raw?.graph?.nodes || raw?.entities || []).map(n => n?.id).filter(Boolean));
  for (const d of diagrams) {
    const r = validate(d, graphIds);
    errors.push(...r.errors.map(e => `[${d?.meta?.id || '?'}] ${e}`));
    warnings.push(...r.warnings.map(w => `[${d?.meta?.id || '?'}] ${w}`));
    const id = d?.meta?.id;
    if (id) { if (ids.has(id)) errors.push(`diagram ID 重複: ${id}`); ids.add(id); }
  }
  for (const d of diagrams) {
    for (const n of d?.nodes || []) {
      // view~… は §7.4 の遅延ドリルダウン先（クリック時に生成される仮想ビュー）＝未存在で正常
      if (n.link && !ids.has(n.link) && !String(n.link).startsWith(VIRTUAL_VIEW_PREFIX)) {
        warnings.push(`[${d?.meta?.id}] ノード ${n.id}: link '${n.link}' の図が存在しません`);
      }
    }
  }
  if (raw?.project?.entry && !ids.has(raw.project.entry)) warnings.push(`entry '${raw.project.entry}' の図が存在しません → 先頭の図を使用`);
  // graph（＝旧 MBSE 台帳）の検証（重複=error、参照切れ=warning：AI 編集途中もロード可能に）
  // 重複 id を検出するため validate 側は畳まずに連結する（normalizeProject は先勝ちで畳む）
  const gNodes = [...(raw?.graph?.nodes || []), ...(raw?.entities || [])];
  const gEdges = [...(raw?.graph?.edges || []), ...(raw?.relations || [])];
  const entIds = new Set();
  for (const e of gNodes) {
    if (!e.id) { errors.push('id のないエンティティがあります'); continue; }
    if (entIds.has(e.id)) errors.push(`エンティティID重複: ${e.id}`);
    entIds.add(e.id);
    // GRAPH_CONTRACT.md §1: ':' はエッジ端点の 'nodeId:portId' 構文と衝突する（resolveEndpoint が
    // split(':') で誤分割し、参照が解決できなくなる）。致命ではないので warning に留める。
    if (String(e.id).includes(':')) warnings.push(`エンティティ ${e.id}: id に ':' を含めない（'nodeId:portId' 端点構文と衝突します）`);
  }
  const relIds = new Set();
  for (const r of gEdges) {
    if (!r.id) { errors.push('id のない関係があります'); continue; }
    if (relIds.has(r.id)) errors.push(`関係ID重複: ${r.id}`);
    relIds.add(r.id);
    for (const eid of [r.from, r.to]) if (eid && !entIds.has(eid)) warnings.push(`関係 ${r.id}: エンティティ '${eid}' が台帳にありません`);
  }
  for (const d of diagrams) {
    for (const n of d?.nodes || []) if (n.entityId && !entIds.has(n.entityId)) warnings.push(`[${d?.meta?.id}] ノード ${n.id}: entityId '${n.entityId}' が台帳にありません`);
    for (const e of d?.edges || []) {
      if (e.relationId && !relIds.has(e.relationId)) warnings.push(`[${d?.meta?.id}] エッジ ${e.id}: relationId '${e.relationId}' が台帳にありません`);
    }
    // select の参照切れは warning・never error（graph 編集途中でもロード可能に保つ）
    const sel = d?.select;
    if (sel && typeof sel === 'object') {
      for (const r of Array.isArray(sel.roots) ? sel.roots : []) {
        if (!entIds.has(r)) warnings.push(`[${d?.meta?.id}] select.roots '${r}' が graph にありません`);
      }
      if (typeof sel.neighborsOf === 'string' && !entIds.has(sel.neighborsOf)) {
        warnings.push(`[${d?.meta?.id}] select.neighborsOf '${sel.neighborsOf}' が graph にありません`);
      }
    }
  }
  return { errors, warnings };
}

// ノード/エッジから台帳由来の実体化フィールド・派生ポインタを剥がす（保存 JSON をクリーンに）
function stripLedgerArtifacts(d) {
  for (const n of d.nodes || []) {
    if (n.__inherited) for (const k of n.__inherited) delete n[k];
    if (n.__inheritedProps && n.props) {
      for (const k of n.__inheritedProps) delete n.props[k];
      if (!Object.keys(n.props).length) delete n.props;
    }
    delete n.__entity; delete n.__inherited; delete n.__inheritedProps;
  }
  for (const e of d.edges || []) {
    if (e.__inheritedRel) delete e.rel;
    // rel から導出した look も剥がす＝relation.rel 後編集時に新 rel から再導出される（焼き付き防止）
    if (e.__inheritedRelLook) { delete e.arrowStart; delete e.arrowEnd; delete e.line; }
    delete e.__relation; delete e.__inheritedRel; delete e.__inheritedRelLook;
  }
}

// §2-3: 派生物（select 由来ノード/エッジ・自動配置 x/y・補填 entityId）を剥がす。
// 派生は保存しない＝JSON に二重化しない・graph を編集すれば次回 normalize で作り直される。
function stripDerived(d) {
  // §141 畳んだ図は畳む前の箱・線・枠へ戻す（畳みは派生）
  if (d.__preFold) { d.nodes = d.__preFold.nodes; d.edges = d.__preFold.edges; d.groups = d.__preFold.groups; delete d.__preFold; }
  for (const g of d.groups || []) { if (g.__nodeId?.startsWith?.('~fold~')) { delete g.__expanded; delete g.__childCount; delete g.__nodeId; } }
  delete d.__legend;       // §65 凡例の行は派生（正本は tagStyles と tags）
  d.nodes = (d.nodes || []).filter(n => !n.__derived);
  d.edges = (d.edges || []).filter(e => !e.__derived);
  for (const e of d.edges) { delete e.__origin; delete e.__viaOut; }   // §18・§69 派生＝保存へ出さない
  // §7.4 合成した container グループも派生物（graph と select から作り直される）
  d.groups = (d.groups || []).filter(g => !g.__derived);
  for (const n of d.nodes) {
    if (n.__autoPos) { delete n.x; delete n.y; delete n.__autoPos; }
    if (n.__derivedEntityId) { delete n.entityId; delete n.__derivedEntityId; }
    // §7.4 遅延ドリルダウンの link（view~…）は派生物＝保存しない（仮想ビューは事前生成しない）
    if (n.__derivedLink) { delete n.link; delete n.__derivedLink; }
    // §7.2 合成ポート・§7.3 展開メタ・§7.5 レイヤ割当は派生物＝保存へ出さない
    if (n.ports?.length) n.ports = n.ports.filter(p => !p.__derived);
    if ('__layerPrev' in n) { n.layer = n.__layerPrev; delete n.__layerPrev; }
    delete n.__childCount; delete n.__expanded;
    delete n.__visibility;   // §13 公開範囲も派生（正本は project.visibility と props.visibility）
    delete n.__origin;       // §18 来歴も派生（正本は「__derived かどうか」＝その場で決まる）
    // §65 表から当てた style は派生。人がその後で書式を変えていなければ剥がす
    if ('__tagStyle' in n) { if (n.style && JSON.stringify(n.style) === n.__tagStyle) delete n.style; delete n.__tagStyle; }
  }
  // §7.5 合成レイヤ（layerBy）も剥がす。全部消えたら既定の単一レイヤへ戻す（normalize と同じ形）
  if (d.layers?.some(l => l.__derived)) {
    d.layers = d.layers.filter(l => !l.__derived);
    if (!d.layers.length) d.layers = [{ id: 'base', label: '', z: 0, elevation: 0 }];
  }
}

export function projectToJSON(proj) {
  const { index, ...rest } = proj;      // 派生インデックス（Map）はクローン前に除外
  const out = structuredClone(rest);    // entities/relations は graph.* と同一参照＝clone 後も共有
  // §7.4 仮想ビュー（view~<nodeId>・ドリルダウンでその場生成）は保存しない＝事前生成しない
  out.diagrams = out.diagrams.filter(d => !d.__virtual);
  for (const d of out.diagrams) {
    stripDerived(d);
    for (const n of d.nodes) if (n.ports && !n.ports.length) delete n.ports;
    stripLedgerArtifacts(d);
  }
  delete out.entities; delete out.relations;   // 旧キーでは書き出さない（正本は graph.*）
  // graph が空ならキー自体を出さない（graph を持たない既存 JSON がバイト安定であるための要）
  if (out.graph && !out.graph.nodes?.length && !out.graph.edges?.length) delete out.graph;
  return JSON.stringify(out, null, 2);
}

let seq = 0;
export function freshId(model, prefix) {
  const taken = new Set([...model.nodes.map(n => n.id), ...model.edges.map(e => e.id), ...model.groups.map(g => g.id)]);
  let id;
  do { id = `${prefix}${++seq}`; } while (taken.has(id));
  return id;
}

// エディタ変更後、正規化モデル → 保存用の素の JSON へ戻す（既定値の刈り込みは最小限）
export function toJSON(model) {
  const out = structuredClone(model);
  delete out.__virtual;   // §7.4 仮想ビューの印は内部状態（JSON パネルへ出さない＝編集すれば実ビューになる）
  stripDerived(out); // select 由来の派生ノード/エッジ・自動配置 x/y を単図 JSON からも剥がす
  for (const n of out.nodes) if (n.ports && !n.ports.length) delete n.ports;
  stripLedgerArtifacts(out); // 台帳由来の実体化フィールドを剥がして単一図パネル JSON をクリーンに
  return JSON.stringify(out, null, 2);
}
