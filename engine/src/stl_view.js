// stl_view.js — STL を 3D で見る（§78）
// STL は graph JSON に変換しない。読み取り・測定は stl.js（純関数）。three.js は webgl_three.js と同じ同梱版（loadThree）。
//
// 部品は 2 つ（§78.2・§78.3）:
//   StlScene      … three の場・軌道カメラ・部品の一覧（parts[]）・断面・2 点距離・メッシュ表示。DOM はキャンバスだけ
//   renderStlPane … 右の欄。見出し「部品 / 形状 / 表示 / 測る」。scene が変わるたびに書き直す
// 単独画面（?src=*.stl・openStlFromUrl）と、図ツールの中央＋右ペイン（editor.js の openStl）の両方がこれを使う。
//
// 座標: STL の Z を上として表示する（CAD の向き）。単位は mm とみなす。
// 操作: 1 本指/左ドラッグ = 回転、2 本指 = ズーム＋移動、ホイール = ズーム、右/Shift ドラッグ = 移動。
//       📏 を押してから 2 回タップ = 2 点距離（面のいちばん近い頂点へ吸着）。断面は 1 軸。
// 複数の部品: parts[] に足していく（位置は STL の座標のまま重ねる）。色は STL_PALETTE を順に割り当てる。

import { parseStl, measureStl, boundaryEdges, StlError, STL_SIZE_SOFT, STL_SIZE_HARD, poseOf, placementFromPose, partsFromPose, stlResultsUrl, stlResultsOf, creasedNormals } from './stl.js';
import { loadThree } from './renderers/webgl_three.js';
// §113 右の欄の項目名は英語に固定（ユーザー: 一度 JA/EN 切り替えを選んだあと「英語のままでよい」）。日本語はヒント（title）に残す
const jaEn = (ja, en) => en;

const stlMB = b => b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB';
const stlNum = (v, d = 1) => v.toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d });
// 部品に順に割り当てる色（控えめな 8 色。最初の 1 色が単品のときの色）
export const STL_PALETTE = ['#8fa7b8', '#d39b6a', '#7fb08a', '#b48ead', '#c9b458', '#6f9fd8', '#d07a7a', '#9a9a96'];
// §93 単色の表示。外装は明るい金属グレー、電装・締結の部品（名前で見分ける）は濃いグレー、選んだ部品だけ強調色
export const STL_MONO = { body: '#eceae5', dark: '#6b6f75', accent: '#e0884a' };   // §100 グレーの舞台にマットホワイト
const STL_DARK_PART = /servo|motor|board|pcb|cell|batter|screw|bolt|nut|wire|cable/i;
// §93 光の 2 つの見た目。show = 斜めの強い光と濃い影（迫力）、measure = 平らな光（段差・穴・断面を読む）
const STL_LOOKS = {
  show: { tone: true, exposure: 0.95, hemi: 0.45, ground: 0x6c7076, sun: 4.3, shadowSun: 1.6, floor: 0.6, radius: 3, rough: 0.82, metal: 0 },   // §113 影を濃く・§114 手前の光を強く（影の濃さは shadowSun のまま）
  measure: { tone: false, exposure: 1, hemi: 1.6, ground: 0x8a8a8a, sun: 1.4, shadowSun: 0.25, floor: 0.16, radius: 6, rough: 0.65, metal: 0.05 },
};
export const STL_EXPLODE_GAIN = 1.3;   // 分解 1 のとき、部品は組立の中心からの距離の 1.3 倍だけ外へ動く
const STL_MESH_MODES = [['face', '面', 'Face'], ['both', '面＋辺', 'Face + Edge'], ['edge', '辺', 'Edge']];   // §113 JA / EN

const STL_CSS = `
.stl-root { position:fixed; inset:0; display:flex; flex-direction:column; background:var(--de-paper,#fafafa);
  color:var(--de-ink,#1a1a1a); font:13px/1.5 var(--de-font,sans-serif); }
.stl-bar { display:flex; gap:8px; align-items:center; padding:6px 10px; border-bottom:1px solid var(--de-grid,#ececea);
  background:var(--de-bg,#fff); flex-wrap:wrap; }
.stl-bar b { font-weight:600; word-break:break-all; }
.stl-body { flex:1; min-height:0; display:flex; }
.stl-side { width:300px; flex:none; overflow:auto; border-left:1px solid var(--de-grid,#ececea); background:var(--de-bg,#fff); padding:8px 12px; }
@media (max-width: 700px) { .stl-body { flex-direction:column; } .stl-side { width:auto; max-height:45%; border-left:0; border-top:1px solid var(--de-grid,#ececea); } }
.stl-sub { color:var(--de-soft,#8a8a8a); font-size:12px; }
.stl-btn { border:1px solid var(--de-muted,#b5b5b3); background:var(--de-bg,#fff); color:inherit; border-radius:5px;
  padding:3px 9px; font:inherit; cursor:pointer; }
.stl-btn[aria-pressed="true"] { border-color:var(--de-accent,#3fb98f); background:var(--de-accent-soft,#d9f0e7); }
.stl-stage { position:relative; flex:1; min-height:0; min-width:0; touch-action:none; }
.stl-stage canvas { display:block; width:100%; height:100%; cursor:grab; }
.stl-labels { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; z-index:1; overflow:visible;
  font:12px var(--de-font, system-ui, sans-serif); }
.stl-labels .ld { fill:none; stroke:var(--de-ink,#2e2e2e); stroke-width:1; opacity:.7; }
.stl-labels .dot { fill:var(--de-ink,#2e2e2e); }
.stl-labels .bg { fill:var(--de-bg,#fff); fill-opacity:.88; stroke:var(--de-grid,#d0d0ce); }
.stl-labels .sw { stroke:rgba(0,0,0,.35); }
.stl-labels text { fill:var(--de-ink,#2e2e2e); }
.stl-labels .sel text { font-weight:700; }
.stl-labels .sel .bg { stroke:var(--de-accent,#3fb98f); stroke-width:1.5; }
.stl-stage > .stl-msg { position:absolute; left:50%; top:16px; transform:translateX(-50%); margin:0; z-index:2; width:min(520px, calc(100% - 32px)); box-sizing:border-box; }
.stl-ok { color:var(--de-accent,#3fb98f); } .stl-warn { color:var(--de-danger,#c0564f); }
.stl-msg { margin:40px auto; max-width:560px; padding:20px 24px; background:var(--de-bg,#fff); border:1px solid var(--de-grid,#ececea);
  border-radius:8px; }
.stl-msg h3 { margin:0 0 8px; font-size:16px; }
.stl-msg p { margin:6px 0; word-break:break-all; }
.stl-pane { font-size:12.5px; line-height:1.6; }
.stl-sec { margin:0 0 10px; padding-bottom:8px; border-bottom:1px solid var(--de-grid,#ececea); }
.stl-sec:last-child { border-bottom:0; }
.stl-sec > h4 { margin:2px 0 6px; font-size:11px; font-weight:600; letter-spacing:.04em; color:var(--de-soft,#8a8a8a); }
.stl-sec > h4.stl-fold { cursor:pointer; user-select:none; }
.stl-sec > h4.stl-fold::before { content:'▾ '; }
.stl-sec > h4.stl-fold[aria-expanded="false"]::before { content:'▸ '; }
.stl-sec[data-folded] > :not(h4) { display:none; }
.stl-tbl { border-collapse:collapse; width:100%; font-variant-numeric:tabular-nums; }
.stl-tbl th { font-weight:400; color:var(--de-soft,#8a8a8a); text-align:right; padding:0 0 0 8px; font-size:11px; }
.stl-tbl th:first-child, .stl-tbl td:first-child { text-align:left; padding-left:0; white-space:nowrap; }
.stl-tbl td { text-align:right; padding:1px 0 1px 8px; font-family:var(--de-mono,monospace); }
.stl-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin:4px 0; }
.stl-pane .k, .stl-row > .k { color:var(--de-soft,#8a8a8a); min-width:3.5em; }
.stl-swatch { width:22px; height:22px; border:1px solid var(--de-line,#2e2e2e); border-radius:4px; padding:0; cursor:pointer; flex:none; }
.stl-swatch-sm { width:12px; height:12px; border-radius:2px; border:1px solid rgba(0,0,0,.35); flex:none; display:inline-block; }
.stl-hex { font-family:var(--de-mono,monospace); font-size:12px; }
.stl-seg { display:inline-flex; border:1px solid var(--de-muted,#b5b5b3); border-radius:5px; overflow:hidden; }
.stl-seg button { border:0; border-right:1px solid var(--de-muted,#b5b5b3); background:var(--de-bg,#fff); color:inherit; padding:2px 9px; font:inherit; cursor:pointer; }
.stl-seg button:last-child { border-right:0; }
.stl-seg button[aria-pressed="true"] { background:var(--de-accent-soft,#d9f0e7); font-weight:600; }
.stl-parts { list-style:none; margin:0; padding:0; }
.stl-parts li { display:flex; gap:6px; align-items:center; padding:2px 4px; border-radius:4px; cursor:pointer; }
.stl-parts li[aria-selected="true"] { background:var(--de-accent-soft,#d9f0e7); }
.stl-parts li .n { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.stl-parts li[data-hidden="1"] .n { color:var(--de-soft,#8a8a8a); text-decoration:line-through; }
.stl-parts li button { border:0; background:none; color:inherit; cursor:pointer; padding:0 2px; font:inherit; }
/* 右ペインの入力欄の既定（幅 100%・小さい見出し文字）より強く効かせる */
.stl-pane .stl-sec label { display:flex; gap:6px; align-items:center; margin:4px 0; font-size:inherit; color:inherit; letter-spacing:0; }
.stl-pane .stl-sec input[type=range] { width:120px; padding:0; border:0; }
.stl-pane .stl-sec input[type=checkbox] { width:auto; margin:0; }
.stl-pane .stl-sec select { width:auto; padding:2px 4px; }
.stl-pane .stl-tbl th:first-child { color:var(--de-soft,#8a8a8a); }
.stl-v { font-family:var(--de-mono,monospace); font-weight:600; }
.stl-pane .stl-sec input.stl-num { width:100%; min-width:0; box-sizing:border-box; text-align:right; padding:1px 3px; font-family:var(--de-mono,monospace); font-size:12px; }
.stl-pane .stl-tbl td:has(> input.stl-num) { padding-left:4px; }
.stl-btn:disabled { opacity:.4; cursor:default; }
.stl-parts li.stl-res { display:block; cursor:default; padding:0 4px 4px 22px; font-size:11.5px; line-height:1.5; }
.stl-res-line { display:flex; gap:6px; align-items:baseline; }
.stl-res-line a { color:var(--de-link,#2a6fb0); }
.stl-res-sub { padding-left:14px; font-size:11px; }
.stl-pane textarea.stl-pose { width:100%; box-sizing:border-box; font:11px/1.4 var(--de-mono,monospace); margin-top:4px; }
/* §113 CAD の右の欄を LP 調に: 見出しは細字・字間広めの大文字、項目名は小さい大文字、切り替えは細い線のピル、
   チェックはスイッチ。項目名は英語（数値・単位・注意書きは日本語のまま） */
.stl-pane { font-size:12.5px; }
.stl-sec { padding-bottom:12px; margin-bottom:12px; }
.stl-sec > h4 { font-size:11px; font-weight:500; letter-spacing:.24em; text-transform:uppercase; color:var(--de-ink,#222); opacity:.72; margin:2px 0 10px; }
.stl-pane .k, .stl-row > .k, .stl-pane .stl-tbl td:first-child { font-size:10.5px; font-weight:500; letter-spacing:.14em; text-transform:uppercase; color:var(--de-soft,#8a8a8a); }
.stl-pane .k, .stl-row > .k { min-width:6.2em; }
.stl-row { margin:6px 0; }
.stl-seg { border:1px solid color-mix(in srgb, var(--de-ink,#222) 28%, transparent); border-radius:999px; background:transparent; }
.stl-seg button { border:0; border-right:0; background:transparent; padding:2px 12px; font-size:11px; font-weight:500; letter-spacing:.08em; border-radius:999px; }
.stl-seg button[aria-pressed="true"] { background:var(--de-ink,#222); color:var(--de-paper,#fff); font-weight:500; }
.stl-pane .stl-btn { border:1px solid color-mix(in srgb, var(--de-ink,#222) 28%, transparent); background:transparent; color:inherit; border-radius:999px; padding:3px 12px; font-size:11px; font-weight:500; letter-spacing:.08em; cursor:pointer; }
.stl-pane .stl-btn[aria-pressed="true"] { background:var(--de-ink,#222); color:var(--de-paper,#fff); }
.stl-pane .stl-sec label > span:first-of-type { font-size:10.5px; font-weight:500; letter-spacing:.14em; text-transform:uppercase; color:var(--de-soft,#8a8a8a); }
.stl-pane .stl-sec input[type=checkbox] { appearance:none; -webkit-appearance:none; width:28px; height:16px; border-radius:999px; background:color-mix(in srgb, var(--de-ink,#222) 22%, transparent); position:relative; cursor:pointer; flex:none; transition:background .15s; }
.stl-pane .stl-sec input[type=checkbox]::after { content:''; position:absolute; top:2px; left:2px; width:12px; height:12px; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.25); transition:left .15s; }
.stl-pane .stl-sec input[type=checkbox]:checked { background:var(--de-ink,#222); }
.stl-pane .stl-sec input[type=checkbox]:checked::after { left:14px; }
.stl-pane .stl-sec input[type=range] { accent-color:var(--de-ink,#222); }
`;

// 解析結果（§78.6）: <STL>.json を、開いている間 STL の URL ごとに 1 回だけ取りに行く（複製・2 つ目は使い回す。
// cache は StlScene ごとなので、開き直せば読み直す）。戻り値 null = 無い（404 など。何も出さない）／{ items, skipped }／{ error }
export function loadStlResults(stlUrl, stlResultsCache = new Map()) {
  let abs;
  try { abs = new URL(stlUrl, location.href).href; } catch { return Promise.resolve(null); }
  if (!stlResultsCache.has(abs)) {
    stlResultsCache.set(abs, (async () => {
      let res;
      try { res = await fetch(stlResultsUrl(abs), { cache: 'no-store' }); } catch { return null; }
      if (!res.ok) return null;   // 任意のファイルなので、無ければ黙って何も出さない
      try { return stlResultsOf(await res.json(), abs, location.origin); }
      catch (e) { return { error: e instanceof StlError ? e.message : '結果の json を読めません' }; }
    })());
  }
  return stlResultsCache.get(abs);
}

const stlAt = at => {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return '';
  const p2 = n => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
};
const STL_OK_MARK = { true: ['✓', 'stl-ok', '合格'], false: ['✗', 'stl-warn', '不合格'], null: ['–', 'stl-sub', '判定なし'] };

export function stlInjectCss() {
  if (document.getElementById('stl-view-css')) return;
  const st = document.createElement('style');
  st.id = 'stl-view-css'; st.textContent = STL_CSS;
  document.head.appendChild(st);
}

export function stlFileName(url) {
  return decodeURIComponent(String(url).split(/[?#]/)[0].split('/').pop() || 'model.stl');
}

// URL の STL を取って読む。進み具合・確認・失敗は host の中の欄に出す（白画面にしない）。
// 戻り値: { name, url, bytes, stl, m } か、読めなかった・開かなかったときは null。
// hint: 失敗したときの「次の手」（単独画面は ?src= のパス、図の画面は配信の置き場所）
export async function loadStlPart(host, url, { name = stlFileName(url), hint = '?src= のパスを確かめてください（サブパス配下では ../ 始まりの相対パス）。' } = {}) {
  stlInjectCss();
  const msg = stlMessage(host, '読み込み中…', name);
  let res;
  try { res = await fetch(url, { cache: 'no-store' }); }
  catch (e) { return stlFail(msg, name, `取得できません（${e?.message || e}）`, hint); }
  if (!res.ok) return stlFail(msg, name, `HTTP ${res.status}`, hint);
  const len = Number(res.headers.get('content-length')) || 0;
  if (len > STL_SIZE_HARD) {
    try { res.body?.cancel(); } catch { /* 止められなくてもよい */ }
    return stlFail(msg, name, `${stlMB(len)} あり、上限 ${stlMB(STL_SIZE_HARD)} を超えています`, '粗いメッシュで書き出し直してください。');
  }
  if (len > STL_SIZE_SOFT && !await stlConfirmBig(msg, name, len)) return null;
  let buf;
  try { buf = await res.arrayBuffer(); }
  catch (e) { return stlFail(msg, name, `読み込みが途中で切れました（${e?.message || e}）`, 'もう一度開いてください。'); }
  if (buf.byteLength > STL_SIZE_HARD) return stlFail(msg, name, `${stlMB(buf.byteLength)} あり、上限 ${stlMB(STL_SIZE_HARD)} を超えています`, '粗いメッシュで書き出し直してください。');
  if (!len && buf.byteLength > STL_SIZE_SOFT && !await stlConfirmBig(msg, name, buf.byteLength)) return null;
  let stl, m;
  try { stl = parseStl(buf); m = measureStl(stl.positions); }
  catch (e) {
    if (e instanceof StlError) return stlFail(msg, name, e.message, 'STL（binary か ASCII）として書き出し直してください。');
    throw e;
  }
  msg.box.remove();
  return { name, url, bytes: buf.byteLength, stl, m };
}

// ?src= の .stl を読み、単独画面を出す（§78.1）。?src= を繰り返すと部品を並べる（§78.3）。
// 右の欄は図の画面の右ペインと同じ renderStlPane。図の画面にはメニューの Fit があるので、ここでは上の帯に置く。
export async function openStlFromUrl(app, url, { extraSrcs = [] } = {}) {
  stlInjectCss();
  app.textContent = '';
  const root = document.createElement('div');
  root.className = 'stl-root';
  root.innerHTML = `
    <div class="stl-bar">
      <b data-role="stl-name"></b>
      <span style="margin-left:auto"></span>
      <button class="stl-btn" data-act="fit" title="全体を表示">Fit</button>
    </div>
    <div class="stl-body"><div class="stl-stage"></div><div class="stl-side"></div></div>`;
  app.appendChild(root);
  const stage = root.querySelector('.stl-stage'), side = root.querySelector('.stl-side');
  const urls = [url, ...extraSrcs];
  root.querySelector('[data-role=stl-name]').textContent = urls.length > 1 ? `${stlFileName(url)} ほか ${urls.length - 1} 件` : stlFileName(url);
  let scene = null;
  for (const u of urls) {
    const part = await loadStlPart(stage, u);
    if (!part) continue;   // 読めない部品は理由を残して飛ばす（ほかの部品は出す）
    if (!scene) {
      scene = new StlScene(stage);
      await scene.init();
      scene.onChange = () => renderStlPane(side, scene);
      root.querySelector('[data-act=fit]').addEventListener('click', () => scene.fit());
      window.stlViewer = scene;   // 検証用の窓（E2E から測定値を読む）
    }
    scene.addPart(part);
  }
  if (!scene) { root.querySelector('.stl-body').replaceWith(...stage.childNodes); return null; }
  return scene;
}

// ?pose=<url>（§78.5）: 配置の JSON を読み、同じ配置で部品を並べる単独画面。
// 同じ file は 1 回だけ取りに行き、2 つ目からは読んだ形を使い回す
export async function openStlFromPose(app, poseUrl) {
  stlInjectCss();
  app.textContent = '';
  const root = document.createElement('div');
  root.className = 'stl-root';
  root.innerHTML = `
    <div class="stl-bar">
      <b data-role="stl-name"></b>
      <span style="margin-left:auto"></span>
      <button class="stl-btn" data-act="fit" title="全体を表示">Fit</button>
    </div>
    <div class="stl-body"><div class="stl-stage"></div><div class="stl-side"></div></div>`;
  app.appendChild(root);
  const stage = root.querySelector('.stl-stage'), side = root.querySelector('.stl-side');
  const base = new URL(poseUrl, location.href).href;
  root.querySelector('[data-role=stl-name]').textContent = `配置: ${stlFileName(poseUrl)}`;
  let entries;
  try {
    const res = await fetch(base, { cache: 'no-store' });
    if (!res.ok) throw new StlError(`HTTP ${res.status}`);
    entries = partsFromPose(await res.json(), base);
    if (!entries.length) throw new StlError('部品が 1 つもありません');
  } catch (e) {
    stlFail(stlMessage(stage, '', ''), stlFileName(poseUrl), `配置の JSON を読めません（${e?.message || e}）`, '?pose= のパスと JSON の形（[{file,pos,rot}] か { links: [{ meshes }] }）を確かめてください。');
    return null;
  }
  let scene = null;
  const loaded = new Map();   // url → 読んだ部品（読めなければ null）
  for (const [i, e] of entries.entries()) {
    if (!loaded.has(e.url)) loaded.set(e.url, await loadStlPart(stage, e.url, { name: e.file, hint: 'file は配置の JSON の場所から見た相対パスです。STL が同じ場所にあるか確かめてください。' }));
    const part = loaded.get(e.url);
    if (!part) continue;   // 読めない部品は理由を残して飛ばす
    if (!scene) {
      scene = new StlScene(stage);
      await scene.init();
      scene.onChange = () => renderStlPane(side, scene);
      root.querySelector('[data-act=fit]').addEventListener('click', () => scene.fit());
      window.stlViewer = scene;
    }
    const n = scene.parts.filter(p => p.url === part.url).length;
    const t = placementFromPose(part.m, e);
    scene.addPart({ ...part, id: `${e.link ? e.link + '/' : ''}${e.file}#${i + 1}`, name: n ? `${part.name} (${n + 1})` : part.name, pos: t.pos, rot: t.rot });
  }
  scene?.fit();
  return scene;
}

export function stlMetaText(part) {
  return `${part.stl.format} · ${stlNum(part.stl.triangles, 0)} 面 · ${stlMB(part.bytes)}`;
}

function stlMessage(host, title, body) {
  const box = document.createElement('div');
  box.className = 'stl-msg';
  box.innerHTML = `<h3></h3><p class="stl-sub"></p>`;
  box.querySelector('h3').textContent = title;
  box.querySelector('p').textContent = body;
  host.appendChild(box);
  return { box, set(t, b) { box.querySelector('h3').textContent = t; box.querySelector('p').textContent = b; } };
}

function stlFail(msg, name, why, next) {
  msg.box.innerHTML = '';
  const h = document.createElement('h3'); h.className = 'stl-warn'; h.textContent = '✗ STL を読めません';
  const p1 = document.createElement('p'); p1.textContent = `${name}: ${why}`;
  const p2 = document.createElement('p'); p2.className = 'stl-sub'; p2.textContent = next;
  msg.box.append(h, p1, p2);
  msg.box.dataset.role = 'stl-error';
  return null;
}

function stlConfirmBig(msg, name, bytes) {
  return new Promise(resolve => {
    msg.box.innerHTML = '';
    const h = document.createElement('h3'); h.textContent = '⚠ 大きいファイルです';
    const p = document.createElement('p');
    p.textContent = `${name}: ${stlMB(bytes)}（binary なら約 ${stlNum(Math.round(bytes / 50), 0)} 面）。スマホでは重くなります。`;
    const b = document.createElement('button'); b.className = 'stl-btn'; b.textContent = 'それでも開く';
    b.dataset.role = 'stl-open-big';
    b.addEventListener('click', () => { msg.set('読み込み中…', name); resolve(true); });
    msg.box.append(h, p, b);
  });
}

const stlEl = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const stlSec = (box, title, role) => {
  const sec = stlEl('div', 'stl-sec'); sec.dataset.sec = role;
  sec.appendChild(stlEl('h4', null, title));
  box.appendChild(sec);
  return sec;
};

// 右の欄（§78.3）。見出し「部品 / 形状 / 表示 / 測る」。scene.onChange のたびに書き直す
// （色・透明・断面のスライダーは onChange を起こさないので、動かしている最中に作り直されることはない）
export function renderStlPane(box, scene) {
  // 書き直しても入力中の欄からフォーカスを外さない（配置の数値を矢印キーで続けて動かせるように）
  const focusKey = box.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
  box.classList.add('stl-pane');
  box.dataset.role = 'stl-pane';
  box.textContent = '';
  const parts = scene.parts;
  if (!parts.length) return;
  const sel = scene.selectedPart();
  const dg = scene.digits();
  const L = v => stlNum(v, dg);

  // 部品 / parts — 選ぶと「表示」がその部品に効く。👁 で隠す・✕ で外す
  const ps = stlSec(box, `Parts (${parts.length})`, 'parts');
  // §110 部品の一覧は最初は畳む（28 件の組立だと右の欄が部品だけで埋まる）。見出しを押すと開く・閉じる
  const ph4 = ps.querySelector('h4');
  ph4.classList.add('stl-fold'); ph4.setAttribute('role', 'button'); ph4.tabIndex = 0;
  ph4.setAttribute('aria-expanded', String(!!scene.partsOpen));
  ph4.dataset.act = 'parts-fold';
  const fold = () => { scene.partsOpen = !scene.partsOpen; renderStlPane(box, scene); };
  ph4.addEventListener('click', fold);
  ph4.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fold(); } });
  const ul = stlEl('ul', 'stl-parts');
  if (!scene.partsOpen) ps.dataset.folded = '1';
  for (const p of parts) {
    const li = stlEl('li'); li.dataset.part = p.id;
    li.setAttribute('aria-selected', String(p.id === sel?.id));
    if (!p.visible) li.dataset.hidden = '1';
    const sw = stlEl('span', 'stl-swatch-sm'); sw.style.background = scene.shownColor(p);
    const n = stlEl('span', 'n', p.name); n.title = `${p.name} · ${stlMetaText(p)}`;
    const eye = stlEl('button', null, p.visible ? '👁' : '◌'); eye.title = p.visible ? '隠す' : '表示する'; eye.dataset.act = 'part-visible';
    eye.addEventListener('click', ev => { ev.stopPropagation(); scene.setVisible(p.id, !p.visible); });
    const dup = stlEl('button', null, '⧉'); dup.title = '同じ部品をもう 1 つ置く（横にずらす）'; dup.dataset.act = 'part-dup';
    dup.addEventListener('click', ev => { ev.stopPropagation(); scene.duplicatePart(p.id); });
    const x = stlEl('button', null, '✕'); x.title = '外す'; x.dataset.act = 'part-remove';
    x.addEventListener('click', ev => { ev.stopPropagation(); scene.removePart(p.id); });
    li.append(sw, n, dup, eye, x);
    li.addEventListener('click', () => scene.selectPart(p.id));
    ul.appendChild(li);
    // 解析結果（§78.6）: 部品の行の下に、結果ごとの印・リンク・要約と日時
    // §97 組立（部品が 2 つ以上）では出さない（どの部品にも同じ検査・組立のリンクが並んでうるさい）
    const rs = parts.length === 1 ? p.results : null;
    if (rs?.items?.length || rs?.error) {
      const ri = stlEl('li', 'stl-res'); ri.dataset.resFor = p.id;
      if (rs.error) ri.appendChild(stlEl('div', 'stl-sub', '結果の json を読めません'));
      for (const it of rs.items || []) {
        const [mark, cls, word] = STL_OK_MARK[String(it.ok)];
        const line = stlEl('div', 'stl-res-line');
        const m = stlEl('span', cls, mark); m.title = word; m.dataset.ok = String(it.ok);
        let lab;
        if (it.url) {
          lab = document.createElement('a'); lab.href = it.url; lab.target = '_blank'; lab.rel = 'noopener';
          lab.textContent = it.label + ' ↗'; lab.dataset.act = 'result-link';
        } else lab = stlEl('span', null, it.label);
        line.append(m, lab);
        ri.appendChild(line);
        const sub = [it.summary, stlAt(it.at)].filter(Boolean).join(' · ');
        if (sub) ri.appendChild(stlEl('div', 'stl-sub stl-res-sub', sub));
      }
      ul.appendChild(ri);
      if (rs.items?.some(it => it.ok === false)) n.appendChild(Object.assign(stlEl('span', 'stl-warn', ' ✗'), { title: '不合格の結果があります' }));
    }
  }
  ps.appendChild(ul);
  if (parts.length === 1) ps.appendChild(stlEl('div', 'stl-sub', stlMetaText(parts[0])));

  // 配置 / placement — 選んだ部品の移動（mm）と回転（度・rpy＝固定軸 X→Y→Z。§78.4・§78.5）。動かすのは表示だけで STL は変えない
  const pl = stlSec(box, 'Placement', 'placement');
  const ptbl = stlEl('table', 'stl-tbl'); ptbl.dataset.role = 'stl-place';
  const ph = stlEl('tr'); for (const h of ['mm · °', 'X', 'Y', 'Z']) ph.appendChild(stlEl('th', null, h));
  const step = scene.placeStep || 1;
  const numRow = (label, key, title) => {
    const tr = stlEl('tr'); tr.appendChild(stlEl('td', null, label));
    for (let k = 0; k < 3; k++) {
      const td = stlEl('td');
      const inp = document.createElement('input'); inp.type = 'number'; inp.step = String(step); inp.className = 'stl-num'; inp.title = title;
      inp.value = String(+sel[key][k].toFixed(6)); inp.dataset.act = key; inp.dataset.axis = String(k); inp.dataset.focusKey = key + k;
      const apply = v => { if (!Number.isFinite(v)) return; const arr = [...sel[key]]; arr[k] = Math.round(v * 1e6) / 1e6; scene.setPlacement(sel.id, { [key]: arr }); };
      inp.addEventListener('change', () => apply(parseFloat(inp.value)));
      inp.addEventListener('keydown', ev => {   // 矢印キーは刻みで動かして、すぐに効かせる
        if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
        ev.preventDefault();
        apply(sel[key][k] + (ev.key === 'ArrowUp' ? step : -step));
      });
      td.appendChild(inp); tr.appendChild(td);
    }
    return tr;
  };
  ptbl.append(ph, numRow(jaEn('移動', 'Move'), 'pos', '移動（mm）。Enter で効く・↑↓ で刻みずつ'), numRow(jaEn('回転', 'Rotate'), 'rot', '回転（度）。固定軸 X→Y→Z の順（URDF の rpy）。部品の中心まわり'));
  pl.appendChild(ptbl);
  const rr = stlEl('div', 'stl-row'); rr.appendChild(stlEl('span', 'k', '90°'));
  ['X', 'Y', 'Z'].forEach((ax, k) => {
    const bt = stlEl('button', 'stl-btn', `${ax}↻`); bt.dataset.act = 'rot90'; bt.dataset.axis = String(k);
    bt.title = `${ax} の回転に 90° 足す（部品の中心まわり）`;
    bt.addEventListener('click', () => { const rot = [...sel.rot]; rot[k] += 90; scene.setPlacement(sel.id, { rot }); });
    rr.appendChild(bt);
  });
  pl.appendChild(rr);
  const sr2 = stlEl('div', 'stl-row'); sr2.appendChild(stlEl('span', 'k', jaEn('刻み', 'Step')));
  const ss = document.createElement('select'); ss.dataset.act = 'place-step';
  for (const v of [0.1, 1, 10]) { const o = document.createElement('option'); o.value = String(v); o.textContent = `${v} mm · °`; ss.appendChild(o); }
  ss.value = String(step);
  ss.addEventListener('change', () => { scene.placeStep = Number(ss.value); for (const i of pl.querySelectorAll('input.stl-num')) i.step = ss.value; });
  const reset = stlEl('button', 'stl-btn', jaEn('元へ', 'Reset')); reset.dataset.act = 'place-reset'; reset.title = 'STL の座標のまま（移動 0・回転 0）に戻す';
  reset.disabled = sel.pos.every(v => v === 0) && sel.rot.every(v => v === 0);
  reset.addEventListener('click', () => scene.setPlacement(sel.id, { pos: [0, 0, 0], rot: [0, 0, 0] }));
  sr2.append(ss, reset);
  pl.appendChild(sr2);
  // 配置をコピー（§78.5）: 全部品の [{file,pos,rot}]。x_world = R·x_stl + pos（中心まわりの回転は pos に畳み込む）
  const cr2 = stlEl('div', 'stl-row');
  const cp = stlEl('button', 'stl-btn', jaEn('⧉ 配置をコピー', '⧉ Copy pose')); cp.dataset.act = 'pose-copy';
  cp.title = '全部品の {file, pos[mm], rot[度]} を JSON でコピー（robot.json の meshes に貼れる形）';
  const msg = stlEl('span', 'stl-sub', scene.poseNote || '');
  cp.addEventListener('click', async () => {
    const text = scene.poseJSON();
    let done = false;
    try { await navigator.clipboard.writeText(text); done = true; } catch { /* 下の欄から手でコピーする */ }
    scene.poseText = text;
    scene.poseNote = done ? 'コピーしました' : 'この欄を選んでコピーしてください';
    scene.onChange?.();
  });
  cr2.append(cp, msg);
  pl.appendChild(cr2);
  if (scene.poseText) {
    const ta = document.createElement('textarea'); ta.readOnly = true; ta.rows = Math.min(8, scene.parts.length + 2);
    ta.className = 'stl-pose'; ta.dataset.role = 'stl-pose-text'; ta.value = scene.poseText;
    ta.addEventListener('focus', () => ta.select());
    pl.appendChild(ta);
  }

  // 形状 / geometry — 全部品を合わせた外寸と体積。X・Y・Z の列で桁をそろえる
  const gs = stlSec(box, 'Geometry', 'geometry');
  const b = scene.bounds();
  const tbl = stlEl('table', 'stl-tbl'); tbl.dataset.role = 'stl-size';
  const head = stlEl('tr'); for (const h of ['mm', 'X', 'Y', 'Z']) head.appendChild(stlEl('th', null, h));
  const row = (k, vals) => { const tr = stlEl('tr'); tr.appendChild(stlEl('td', null, k)); for (const v of vals) tr.appendChild(stlEl('td', null, L(v))); return tr; };
  tbl.append(head, row(jaEn('外寸', 'Size'), [0, 1, 2].map(k => b.max[k] - b.min[k])), row(jaEn('最小', 'Min'), b.min), row(jaEn('最大', 'Max'), b.max));
  gs.appendChild(tbl);
  const volume = parts.reduce((s, p) => s + p.m.volume, 0);
  const vol = volume >= 1000 ? `${stlNum(volume / 1000, 2)} cm³` : `${stlNum(volume, Math.min(6, dg + 1))} mm³`;
  const open = parts.filter(p => !p.m.closed);
  const vr = stlEl('div', 'stl-row');
  const vv = stlEl('span', 'stl-v', vol); vv.dataset.role = 'stl-volume';
  vr.append(stlEl('span', 'k', jaEn('体積', 'Volume')), vv);
  vr.appendChild(open.length
    ? stlEl('span', 'stl-warn', `⚠ 閉じていない（穴の縁 ${open.reduce((s, p) => s + p.m.openEdges, 0)} 辺）・参考値`)
    : stlEl('span', 'stl-ok', '✓ 閉じている'));
  gs.appendChild(vr);
  const faces = parts.reduce((s, p) => s + p.stl.triangles, 0);
  gs.appendChild(stlEl('div', 'stl-sub', `${stlNum(faces, 0)} 面${parts.length > 1 ? `（${parts.length} 部品の合計）` : ''} · 単位 mm とみなす`));
  if (scene.diag < 5) gs.appendChild(stlEl('div', 'stl-warn', 'とても小さい値です。m 単位の STL かもしれません（mm には ×1000）'));
  if (parts.some(p => p.m.inverted)) gs.appendChild(stlEl('div', 'stl-sub', '面の向きが内向きの部品があります（体積は絶対値）'));
  for (const n of scene.notes || []) gs.appendChild(stlEl('div', 'stl-warn', n));

  // 表示 / display — 色と透明は選んだ部品に、メッシュ表示と穴の縁は全部品に効く
  const ds = stlSec(box, 'Display', 'display');
  // §93 見た目（光）・色分け・分解は全部品に効く
  const lrow = stlEl('div', 'stl-row'); lrow.appendChild(stlEl('span', 'k', jaEn('見た目', 'Style')));
  const lseg = stlEl('span', 'stl-seg'); lseg.dataset.role = 'stl-look';
  for (const [look, label, tip] of [['show', jaEn('見せる', 'Show'), '手前からの強い光と濃い影'], ['measure', jaEn('測る', 'Measure'), '平らな光（段差・穴が読みやすい）']]) {
    const bt = stlEl('button', null, label); bt.dataset.look = look; bt.title = tip;
    bt.setAttribute('aria-pressed', String(scene.look === look));
    bt.addEventListener('click', () => scene.setLook(look));
    lseg.appendChild(bt);
  }
  lrow.appendChild(lseg);
  ds.appendChild(lrow);
  if (parts.length > 1) {
    const erow = stlEl('div', 'stl-row');
    const ex = document.createElement('input'); ex.type = 'range'; ex.min = '0'; ex.max = '100'; ex.value = String(Math.round(scene.explode * 100)); ex.dataset.act = 'explode';
    ex.title = '部品を組立の中心から離す（見た目だけ。外寸・配置は組立のまま）';
    const ev = stlEl('span', 'stl-sub', `${ex.value}%`);
    ex.addEventListener('input', () => { scene.setExplode(Number(ex.value) / 100); ev.textContent = `${ex.value}%`; });
    erow.append(stlEl('span', 'k', jaEn('分解', 'Explode')), ex, ev);
    ds.appendChild(erow);
    const pl2 = document.createElement('label');
    const pc = document.createElement('input'); pc.type = 'checkbox'; pc.checked = scene.colorMode === 'parts'; pc.dataset.act = 'color-parts';
    pc.addEventListener('change', () => scene.setColorMode(pc.checked ? 'parts' : 'mono'));
    pl2.append(pc, Object.assign(stlEl('span', null, jaEn('色分け', 'Color by part')), { title: '部品ごとに色を変える' }));
    ds.appendChild(pl2);
  }
  const cr = stlEl('div', 'stl-row'); cr.appendChild(stlEl('span', 'k', jaEn('色', 'Color')));
  const swatch = stlEl('button', 'stl-swatch'); swatch.dataset.act = 'color-swatch'; swatch.title = '色を選ぶ';
  const shown = scene.shownColor(sel);
  swatch.style.background = shown;
  const hex = stlEl('span', 'stl-hex', shown); hex.dataset.role = 'stl-color-hex';
  const picker = document.createElement('input'); picker.type = 'color'; picker.value = shown; picker.dataset.act = 'color';
  picker.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none';
  swatch.addEventListener('click', () => picker.click());
  picker.addEventListener('input', () => {
    scene.setColor(sel.id, picker.value);
    swatch.style.background = picker.value; hex.textContent = picker.value;
    const small = box.querySelector(`li[data-part="${CSS.escape(sel.id)}"] .stl-swatch-sm`);
    if (small) small.style.background = picker.value;
  });
  cr.append(swatch, hex, picker);
  ds.appendChild(cr);
  const orow = stlEl('div', 'stl-row');
  const op = document.createElement('input'); op.type = 'range'; op.min = '10'; op.max = '100'; op.value = String(Math.round(sel.opacity * 100)); op.dataset.act = 'opacity';
  const ov = stlEl('span', 'stl-sub', `${op.value}%`);
  op.addEventListener('input', () => { scene.setOpacity(sel.id, Number(op.value) / 100); ov.textContent = `${op.value}%`; });
  orow.append(stlEl('span', 'k', jaEn('不透明度', 'Opacity')), op, ov);
  ds.appendChild(orow);
  const mrow = stlEl('div', 'stl-row'); mrow.appendChild(stlEl('span', 'k', jaEn('メッシュ', 'Mesh')));
  const seg = stlEl('span', 'stl-seg'); seg.dataset.role = 'stl-mesh-mode';
  for (const [mode, ja, en] of STL_MESH_MODES) {
    const label = jaEn(ja, en);
    const bt = stlEl('button', null, label); bt.dataset.mode = mode;
    bt.setAttribute('aria-pressed', String(scene.meshMode === mode));
    bt.addEventListener('click', () => scene.setMeshMode(mode));
    seg.appendChild(bt);
  }
  mrow.appendChild(seg);
  ds.appendChild(mrow);
  const hl = document.createElement('label');
  const hc = document.createElement('input'); hc.type = 'checkbox'; hc.checked = scene.showHoles; hc.dataset.act = 'holes';
  hc.addEventListener('change', () => scene.setHoles(hc.checked));
  hl.append(hc, Object.assign(stlEl('span', null, jaEn('穴の縁', 'Open edges')), { title: '穴の縁（閉じていない辺）を赤で示す' }), stlEl('span', 'stl-sub', open.length ? ` ${open.length}` : ' 0'));
  ds.appendChild(hl);
  const ll = document.createElement('label');
  const lc = document.createElement('input'); lc.type = 'checkbox'; lc.checked = scene.labelsOn(); lc.dataset.act = 'labels';
  lc.addEventListener('change', () => scene.setLabels(lc.checked));
  ll.append(lc, Object.assign(stlEl('span', null, jaEn('名前', 'Labels')), { title: '名前ラベル（引き出し線）' }));
  ds.appendChild(ll);

  // 測る / measure — 2 点距離と断面（全部品）
  const ms = stlSec(box, 'Measure', 'measure');
  const mr = stlEl('div', 'stl-row');
  const mb = stlEl('button', 'stl-btn', jaEn('📏 2 点距離', '📏 Distance')); mb.dataset.act = 'measure';
  mb.setAttribute('aria-pressed', String(scene.measuring)); mb.title = '2 回タップした頂点の距離';
  mb.addEventListener('click', () => scene.setMeasuring(!scene.measuring));
  mr.appendChild(mb);
  ms.appendChild(mr);
  const picks = scene.picks;
  if (picks.length === 2) {
    const [a, c] = picks;
    const d = [c.x - a.x, c.y - a.y, c.z - a.z];
    const dr = stlEl('div', 'stl-row');
    const dv = stlEl('span', 'stl-v', `${stlNum(Math.hypot(...d), dg + 1)} mm`); dv.dataset.role = 'stl-dist';
    dr.append(stlEl('span', 'k', jaEn('距離', 'Distance')), dv);
    ms.appendChild(dr);
    const dt = stlEl('table', 'stl-tbl');
    const h2 = stlEl('tr'); for (const h of ['', 'X', 'Y', 'Z']) h2.appendChild(stlEl('th', null, h));
    dt.append(h2, row('差 Δ', d));
    ms.appendChild(dt);
  } else if (picks.length === 1) ms.appendChild(stlEl('div', 'stl-sub', `1 点目 (${L(picks[0].x)}, ${L(picks[0].y)}, ${L(picks[0].z)})。もう 1 点をタップ`));
  else if (scene.measuring) ms.appendChild(stlEl('div', 'stl-sub', '測りたい 1 点目をタップ'));
  const sr = document.createElement('label');
  const axis = document.createElement('select'); axis.dataset.act = 'sec-axis';
  for (const [v, t] of [['', jaEn('なし', 'Off')], ['0', 'X'], ['1', 'Y'], ['2', 'Z']]) { const o = document.createElement('option'); o.value = v; o.textContent = t; axis.appendChild(o); }
  const t = document.createElement('input'); t.type = 'range'; t.min = '0'; t.max = '1000'; t.value = '500'; t.dataset.act = 'sec-t';
  if (scene.section) { axis.value = String(scene.section.axis); t.value = String(Math.round(scene.section.t * 1000)); } else t.disabled = true;
  const applySec = () => { t.disabled = axis.value === ''; scene.setSection(axis.value === '' ? null : Number(axis.value), Number(t.value) / 1000); };
  axis.addEventListener('change', applySec);
  t.addEventListener('input', applySec);
  sr.append(stlEl('span', 'k', jaEn('断面', 'Section')), axis, t);
  ms.appendChild(sr);
  box.insertBefore(ds, box.firstChild);   // §93.1 「表示」はいちばん上（見せる/測る・分解をすぐ触れるように）
  if (focusKey) box.querySelector(`[data-focus-key="${focusKey}"]`)?.focus();
}

// three の場。stage（大きさを持つ要素）にキャンバスを 1 枚置く
const LABEL_AUTO_MAX = 20;   // §91 これより部品が多い図は、名前ラベルを既定で出さない（線が込み合うので ☐ で出す）
export class StlScene {
  constructor(stage) {
    this.stage = stage;
    this.parts = [];          // { id, name, url, bytes, stl, m, color, opacity, visible, mesh, material }
    this.measuring = false;
    this.picks = [];
    this.section = null;      // { axis, t }
    this.notes = [];
    this.diag = 1;
    this.selected = null;     // 色・透明を効かせる部品の id
    this.meshMode = 'face';   // 'face' | 'both' | 'edge'（§78.3）
    this.showHoles = false;   // 閉じていない部品の穴の縁を赤で出す（§93.1 既定 OFF・右の欄で出す。閉じた部品には線が無い）
    this.onChange = null;     // 欄の書き直し（renderStlPane）
    this.resultsCache = new Map();   // 解析結果の json（§78.6）。URL ごとに 1 回
    this.labels = null;       // §91 引き出し線つきの名前ラベル。null＝既定（部品が LABEL_AUTO_MAX 個まで出す）
    this.look = 'show';       // §93 'show'（既定・迫力）| 'measure'（平らな光）。計測・断面の間は measure にする
    this.autoMeasure = false; // 計測・断面のために自動で measure にしたか（終わったら show へ戻す）
    this.colorMode = 'mono';  // §93 'mono'（単色＋強調色）| 'parts'（部品ごとに色分け）
    this.highlight = null;    // §93 強調色で塗る部品（木・ラベル・3D で選んだもの）
    this.explode = 0;         // §93 分解 0..1（見た目だけ。配置・外寸・検査は組立の位置のまま）
  }

  async init() {
    const T = this.T = await loadThree();
    const renderer = this.renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.localClippingEnabled = true;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap;   // §92 床に落ちる影
    this.stage.insertBefore(renderer.domElement, this.stage.firstChild);
    const scene = this.scene = new T.Scene();
    this.hemi = new T.HemisphereLight(0xffffff, 0x8a8a8a, 1.6);
    scene.add(this.hemi);
    this.sun = new T.DirectionalLight(0xffffff, 1.4);
    scene.add(this.sun);
    // §92 影: 真上やや斜めの弱い光が、模型の下の床（影だけ見える面）へ影を落とす。カメラに付いた sun は影を作らない
    this.shadowSun = new T.DirectionalLight(0xffffff, 0.25);
    this.shadowSun.castShadow = true;
    this.shadowSun.shadow.mapSize.set(2048, 2048);
    this.shadowSun.shadow.radius = 6;
    scene.add(this.shadowSun, this.shadowSun.target);
    this.floor = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShadowMaterial({ opacity: 0.16 }));
    this.floor.receiveShadow = true;
    scene.add(this.floor);
    this.buildGrid();
    this.buildAxisGizmo();
    this.camera = new T.PerspectiveCamera(40, 1, 0.1, 1e7);
    this.camera.up.set(0, 0, 1);       // STL の Z が上
    this.clip = new T.Plane(new T.Vector3(0, 0, -1), 0);
    this.helpers = new T.Group();      // 原点の軸と外寸の枠（部品が変わるたびに作り直す）
    scene.add(this.helpers);
    this.markGroup = new T.Group();    // 2 点距離の印
    scene.add(this.markGroup);
    // §91 名前ラベルの層（3D の上に重ねる SVG。線と名前だけで、操作は下のキャンバスへ通す）
    this.labelSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.labelSvg.setAttribute('class', 'stl-labels'); this.labelSvg.dataset.role = 'stl-labels';
    this.stage.appendChild(this.labelSvg);
    this.orbit = { theta: -Math.PI / 3, phi: 1.1, dist: 10, target: new T.Vector3() };
    this.bindOrbit();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.stage);
    this.applyLook();
    const loop = () => { this.draw(); this.raf = requestAnimationFrame(loop); };
    loop();
  }

  // §166 床の格子（CAD の作業面）。細線 10 mm・太線 100 mm（以降 1 m・10 m と 10 倍ずつ）。
  // 線の本数ではなく画面の 1 画素あたりの長さで濃さを決めるので、寄っても引いても線がつぶれず、遠くは薄く消える。
  buildGrid() {
    const T = this.T;
    const mat = this.gridMat = new T.ShaderMaterial({
      transparent: true, depthWrite: false, side: T.DoubleSide,
      uniforms: { uColor: { value: new T.Color(0x2a3a44) }, uCenter: { value: new T.Vector2() }, uRadius: { value: 1 }, uStrength: { value: 1 } },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: [
        'varying vec3 vW; uniform vec3 uColor; uniform vec2 uCenter; uniform float uRadius; uniform float uStrength;',
        'float ln(vec2 p, float s, float w){ vec2 q = p / s; vec2 g = abs(fract(q - 0.5) - 0.5) / max(fwidth(q), vec2(1e-6)); return 1.0 - clamp(min(g.x, g.y) / w, 0.0, 1.0); }',
        'void main(){',
        '  vec2 p = vW.xy; float fw = max(max(fwidth(p.x), fwidth(p.y)), 1e-6);',
        '  float a = ln(p, 10.0, 1.0) * 0.38 * smoothstep(3.0, 10.0, 10.0 / fw);',
        '  a = max(a, ln(p, 100.0, 1.5) * 0.6 * smoothstep(3.0, 10.0, 100.0 / fw));',
        '  a = max(a, ln(p, 1000.0, 1.5) * 0.6 * smoothstep(3.0, 10.0, 1000.0 / fw));',
        '  a = max(a, ln(p, 10000.0, 1.5) * 0.6 * smoothstep(3.0, 10.0, 10000.0 / fw));',
        '  float fade = 1.0 - smoothstep(uRadius * 0.3, uRadius, length(p - uCenter));',
        '  gl_FragColor = vec4(uColor, a * fade * uStrength);',
        '}'].join('\n'),
    });
    this.grid = new T.Mesh(new T.PlaneGeometry(1, 1), mat);
    this.grid.renderOrder = -1; this.grid.frustumCulled = false; this.grid.visible = false;
    this.scene.add(this.grid);
  }

  // §166 画面の隅の小さな XYZ 軸（X 赤・Y 緑・Z 青）。本体と同じ向きで回る。別の小さな場面を、隅の枠だけに描く
  buildAxisGizmo() {
    const T = this.T;
    this.axScene = new T.Scene();
    this.axCam = new T.OrthographicCamera(-1.75, 1.75, 1.75, -1.75, 0.1, 30);
    const Y = new T.Vector3(0, 1, 0);
    for (const [dir, color, name] of [[new T.Vector3(1, 0, 0), 0xe0463c, 'X'], [new T.Vector3(0, 1, 0), 0x3aa655, 'Y'], [new T.Vector3(0, 0, 1), 0x3b72e0, 'Z']]) {
      const g = new T.Group(), mat = new T.MeshBasicMaterial({ color });
      const shaft = new T.Mesh(new T.CylinderGeometry(0.05, 0.05, 0.9, 12), mat); shaft.position.y = 0.45;
      const head = new T.Mesh(new T.ConeGeometry(0.13, 0.3, 16), mat); head.position.y = 1.05;
      g.add(shaft, head); g.quaternion.setFromUnitVectors(Y, dir);
      this.axScene.add(g);
      const cv = document.createElement('canvas'); cv.width = cv.height = 64;
      const cx = cv.getContext('2d'); cx.fillStyle = '#' + color.toString(16).padStart(6, '0'); cx.font = '700 44px sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText(name, 32, 34);
      const sp = new T.Sprite(new T.SpriteMaterial({ map: new T.CanvasTexture(cv), depthTest: false, transparent: true }));
      sp.position.copy(dir).multiplyScalar(1.5); sp.scale.set(0.6, 0.6, 1);
      this.axScene.add(sp);
    }
    const o = new T.Mesh(new T.SphereGeometry(0.08, 12, 8), new T.MeshBasicMaterial({ color: 0x8a949b })); this.axScene.add(o);
  }

  drawAxisGizmo() {
    const r = this.renderer, c = this.camera;
    if (!this.axScene || !this.parts.length) return;
    const W = this.stage.clientWidth || 1, H = this.stage.clientHeight || 1;
    const size = Math.max(64, Math.min(104, Math.round(Math.min(W, H) * 0.2)));
    const ins = this.labelInsets?.() || { left: 0, right: 0 };
    const x = Math.round(Math.max(0, ins.left - 12) + 14), y = 14;
    this.axCam.position.copy(c.position).sub(this.orbit.target).normalize().multiplyScalar(8);
    this.axCam.up.set(0, 0, 1); this.axCam.lookAt(0, 0, 0);
    r.autoClear = false; r.clearDepth();
    r.setScissorTest(true); r.setViewport(x, y, size, size); r.setScissor(x, y, size, size);
    r.render(this.axScene, this.axCam);
    r.setScissorTest(false); r.setViewport(0, 0, W, H); r.autoClear = true;
  }

  // 部品を足す（位置は STL の座標のまま）。id が同じなら差し替える。色を省くとパレットを順に使う
  addPart({ id, name, url, bytes, stl, m, color, opacity = 1, pos = [0, 0, 0], rot = [0, 0, 0] }) {
    const T = this.T;
    id = id || url || name;
    this.removePart(id, { quiet: true });
    color = color || STL_PALETTE[this.parts.length % STL_PALETTE.length];
    const geom = new T.BufferGeometry();
    geom.setAttribute('position', new T.BufferAttribute(stl.positions, 3));
    // §97 角は残して面をなめらかに見せる（面ごとの法線のままだと、間引いた STL の細かい面がざらざらに見える）
    geom.setAttribute('normal', new T.BufferAttribute(creasedNormals(stl.positions, 35), 3));
    const material = new T.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.05, side: T.DoubleSide, clippingPlanes: [],
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });   // 辺の線が面に埋もれないよう面を奥へずらす
    const mesh = new T.Mesh(geom, material);
    mesh.castShadow = true;   // §92
    // 配置（§78.4）: group が位置と回転を持つ。回転は部品の外寸の中心まわり（inner を中心の分だけ戻す）
    const group = new T.Group(), inner = new T.Group();
    inner.position.set(-(m.min[0] + m.max[0]) / 2, -(m.min[1] + m.max[1]) / 2, -(m.min[2] + m.max[2]) / 2);
    group.add(inner);
    inner.add(mesh);
    this.scene.add(group);
    // 穴の縁（閉じていない部品だけ線がある）。辺（ワイヤーフレーム）は重いので要るときに作る
    let holes = null;
    if (!m.closed) {
      const hg = new T.BufferGeometry();
      hg.setAttribute('position', new T.BufferAttribute(boundaryEdges(stl.positions), 3));
      holes = new T.LineSegments(hg, new T.LineBasicMaterial({ color: 0xd03a2f, clippingPlanes: [] }));
      holes.renderOrder = 5;
      inner.add(holes);
    }
    mesh.receiveShadow = true;   // §93 見せるでは部品どうしの影も落とす
    const part = { id, name, url, bytes, stl, m, color, opacity: 1, visible: true, mesh, material, holes, wire: null,
      group, inner, pos: [...pos], rot: [...rot], ex: [0, 0, 0], file: stlFileName(url || name), userColor: false };
    this.parts.push(part);
    this.selected = id;
    this.applyPlacement(part);
    if (url) loadStlResults(url, this.resultsCache).then(r => { if (r && this.parts.includes(part)) { part.results = r; this.onChange?.(); } });
    this.setOpacity(id, opacity);
    this.paint(part);
    this.picks = [];
    this.applyVisibility(part);
    this.refresh({ fit: true });
    return part;
  }

  removePart(id, { quiet = false } = {}) {
    const i = this.parts.findIndex(p => p.id === id);
    if (i < 0) return;
    const [p] = this.parts.splice(i, 1);
    this.scene.remove(p.group);
    for (const o of [p.mesh, p.holes, p.wire]) if (o) { o.geometry.dispose(); o.material.dispose(); }
    if (this.selected === id) this.selected = this.parts[this.parts.length - 1]?.id || null;
    this.picks = [];
    if (!quiet) this.refresh({ fit: false });
  }

  selectedPart() { return this.parts.find(p => p.id === this.selected) || this.parts[0] || null; }

  selectPart(id) {
    if (!this.parts.some(p => p.id === id)) return;
    this.selected = id;
    this.highlight = id;      // §93 人が選んだ部品だけ強調色（読み込んだ直後は塗らない）
    this.paintAll();
    this.onChange?.();
  }

  // §93 見えている色。手で選んだ色 > 色分け（パレット）> 単色（選んだ部品は強調色）
  shownColor(p) {
    if (p.userColor || this.colorMode === 'parts') return p.color;
    if (this.highlight === p.id && this.parts.length > 1) return STL_MONO.accent;
    return STL_DARK_PART.test(p.name || '') ? STL_MONO.dark : STL_MONO.body;
  }
  paint(p) {
    const L = STL_LOOKS[this.look] || STL_LOOKS.measure, dark = this.colorMode === 'mono' && !p.userColor && STL_DARK_PART.test(p.name || '');
    p.material.color.set(this.shownColor(p));
    p.material.roughness = dark ? Math.min(L.rough, 0.5) : L.rough;
    p.material.metalness = dark ? Math.max(L.metal, 0.3) : L.metal;
    p.material.needsUpdate = true;
  }
  paintAll() { for (const p of this.parts) this.paint(p); this._labelKey = null; }
  setColorMode(mode) {
    if (mode !== 'mono' && mode !== 'parts') return;
    this.colorMode = mode; this.paintAll(); this.onChange?.();
  }

  // §93 光の見た目を切り替える（show / measure）
  setLook(look, { auto = false } = {}) {
    if (!STL_LOOKS[look]) return;
    this.look = look; this.autoMeasure = auto && look === 'measure';
    this.applyLook(); this.onChange?.();
  }
  applyLook() {
    const L = STL_LOOKS[this.look] || STL_LOOKS.measure, T = this.T, r = this.renderer;
    if (!T || !r) return;
    r.toneMapping = L.tone ? T.ACESFilmicToneMapping : T.NoToneMapping;
    r.toneMappingExposure = L.exposure;
    this.hemi.intensity = L.hemi; this.hemi.groundColor.set(L.ground);
    this.sun.intensity = L.sun;
    this.shadowSun.intensity = L.shadowSun; this.shadowSun.shadow.radius = L.radius;
    this.floor.material.opacity = L.floor;
    this.paintAll();
  }
  // 計測・断面を始めたら平らな光と組立の位置に戻す。両方終わったら、自動で変えた分だけ見せるへ戻す
  measureMode() {
    const busy = this.measuring || !!this.section;
    if (busy && this.explode) this.setExplode(0);
    if (busy && this.look === 'show') this.setLook('measure', { auto: true });
    else if (!busy && this.autoMeasure) this.setLook('show');
  }

  // §93 分解。各部品を「組立の中心 → 部品の中心」の向きへ (距離 × k × STL_EXPLODE_GAIN) 動かす。見た目だけ
  setExplode(k) {
    k = Math.max(0, Math.min(1, Number(k) || 0));
    this.explode = k;
    const b = this.bounds();
    const C = [0, 1, 2].map(i => (b.min[i] + b.max[i]) / 2);
    for (const p of this.parts) {
      const pb = this.partBounds(p);
      p.ex = [0, 1, 2].map(i => ((pb.min[i] + pb.max[i]) / 2 - C[i]) * k * STL_EXPLODE_GAIN);
      this.applyPlacement(p);
    }
    this._labelKey = null;
    this.refresh({ fit: false, quiet: true });   // 欄を書き直さない（スライダーを動かしている最中なので）
  }

  setVisible(id, on) {
    const p = this.parts.find(x => x.id === id);
    if (!p) return;
    p.visible = !!on;
    this.applyVisibility(p);
    this.onChange?.();
  }

  // メッシュ表示（§78.3）: face = 面のみ / both = 面＋辺 / edge = 辺のみ。全部品に効く
  setMeshMode(mode) {
    if (!STL_MESH_MODES.some(([m]) => m === mode)) return;
    this.meshMode = mode;
    for (const p of this.parts) this.applyVisibility(p);
    this.onChange?.();
  }

  setHoles(on) {
    this.showHoles = !!on;
    for (const p of this.parts) this.applyVisibility(p);
    this.onChange?.();
  }

  applyVisibility(p) {
    const T = this.T;
    const wantWire = p.visible && this.meshMode !== 'face';
    if (wantWire && !p.wire) {
      p.wire = new T.LineSegments(new T.WireframeGeometry(p.mesh.geometry),
        new T.LineBasicMaterial({ color: 0x2e2e2e, transparent: true, opacity: 0.35, clippingPlanes: p.material.clippingPlanes }));
      p.inner.add(p.wire);
    }
    p.mesh.visible = p.visible && this.meshMode !== 'edge';
    if (p.wire) {
      p.wire.visible = wantWire;
      p.wire.material.opacity = this.meshMode === 'edge' ? 0.85 : 0.35;
    }
    if (p.holes) p.holes.visible = p.visible && this.showHoles;
  }

  // 全部品の外寸
  // 全部品を合わせた外寸（動かした後の形で測る。回転は 90° 刻みなので外寸の箱の 8 隅で正確に出る）
  // shown = 分解して見えている位置（§93）。既定は組立の位置（外寸・配置・検査に使う）
  bounds({ shown = false } = {}) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of this.parts) {
      const b = this.partBounds(p, { shown });
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); }
    }
    return this.parts.length ? { min, max } : { min: [0, 0, 0], max: [0, 0, 0] };
  }

  partBounds(p, { shown = false } = {}) {
    const b = this.partBoundsAt(p), e = p.ex || [0, 0, 0];
    if (!e.some(v => v)) return b;
    // group の位置には分解のずれが入っている。速い道（STL の外寸そのまま）には入っていない
    const fast = !p.group || (p.pos.every(v => v === 0) && p.rot.every(v => v === 0));
    const s = fast ? (shown ? 1 : 0) : (shown ? 0 : -1);
    return s ? { min: b.min.map((v, k) => v + s * e[k]), max: b.max.map((v, k) => v + s * e[k]) } : b;
  }

  partBoundsAt(p) {
    if (!p.group || (p.pos.every(v => v === 0) && p.rot.every(v => v === 0))) return { min: p.m.min, max: p.m.max };
    p.group.updateMatrixWorld(true);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const v = new this.T.Vector3();
    if (p.rot.some(d => d % 90)) {   // 90° 刻みでない回転は外寸の箱の隅だと大きめに出るので、全頂点で測る
      const pos = p.stl.positions, e = p.inner.matrixWorld.elements;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        const a = [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
        for (let k = 0; k < 3; k++) { if (a[k] < min[k]) min[k] = a[k]; if (a[k] > max[k]) max[k] = a[k]; }
      }
      const r6 = x => Math.round(x * 1e6) / 1e6 || 0;   // float32 の頂点と回転の誤差（1e-8 級）を落とす
      return { min: min.map(r6), max: max.map(r6) };
    }
    for (let i = 0; i < 8; i++) {
      v.set(i & 1 ? p.m.max[0] : p.m.min[0], i & 2 ? p.m.max[1] : p.m.min[1], i & 4 ? p.m.max[2] : p.m.min[2]).applyMatrix4(p.inner.matrixWorld);
      const a = [v.x, v.y, v.z].map(x => Math.round(x * 1e6) / 1e6);   // 回転の丸め誤差（1e-16 級）を落とす
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], a[k]); max[k] = Math.max(max[k], a[k]); }
    }
    return { min, max };
  }

  applyPlacement(p) {
    const c = [0, 1, 2].map(k => (p.m.min[k] + p.m.max[k]) / 2);
    const e = p.ex || [0, 0, 0];   // §93 分解のずれ（見た目だけ）
    p.group.position.set(p.pos[0] + c[0] + e[0], p.pos[1] + c[1] + e[1], p.pos[2] + c[2] + e[2]);
    p.group.rotation.set(...p.rot.map(d => d * Math.PI / 180), 'ZYX');   // three の 'ZYX' = R = Rz·Ry·Rx = 固定軸 X→Y→Z（URDF の rpy）
    p.group.updateMatrixWorld(true);
  }

  // 位置（mm・STL の座標からのずれ）と回転（度）を変える。外寸・断面・2 点距離は動かした後で測り直す
  setPlacement(id, { pos, rot } = {}) {
    const p = this.parts.find(x => x.id === id);
    if (!p) return;
    if (pos) p.pos = pos.map(Number);
    if (rot) p.rot = rot.map(d => { const x = Math.round((((Number(d) % 360) + 360) % 360) * 1e6) / 1e6; return x === 360 ? 0 : x; });
    this.applyPlacement(p);
    this.picks = [];
    if (this.explode) { this.setExplode(this.explode); this.onChange?.(); }   // 組立が変わったら、分解のずれも測り直す
    else this.refresh({ fit: false });
  }

  // 配置の JSON（§78.5）。file は STL のファイル名、pos は c + t − R·c（mm）、rot は度（rpy）
  poseJSON() {
    const rows = this.parts.map(p => ({ file: p.file || stlFileName(p.url || p.name), ...poseOf(p) }));
    return '[\n' + rows.map(r => '  ' + JSON.stringify(r)).join(',\n') + '\n]';
  }

  // 同じ STL をもう 1 つ置く（読み直さない）。重ならないよう、いま並んでいる全部品の右（＋X）に 10 mm 空けて置く
  duplicatePart(id) {
    const src = this.parts.find(x => x.id === id);
    if (!src) return null;
    let n = 2;
    const base = src.dupOf || src.id, baseName = src.baseName || src.name;
    while (this.parts.some(p => p.id === `${base}#${n}`)) n++;
    const b = this.partBounds(src), all = this.bounds();
    const pos = [src.pos[0] + (all.max[0] - b.min[0]) + 10, src.pos[1], src.pos[2]];
    const part = this.addPart({ id: `${base}#${n}`, name: `${baseName} (${n})`, url: src.url, bytes: src.bytes, stl: src.stl, m: src.m,
      opacity: src.opacity, pos, rot: src.rot });
    part.dupOf = base; part.baseName = baseName;
    return part;
  }


  // 表示の桁は模型の大きさで決める（1 m 級なら 0.1 mm まで、数 mm なら 0.001 mm まで）
  digits() { return Math.min(6, Math.max(1, 3 - Math.floor(Math.log10(this.diag || 1)))); }

  refresh({ fit = false, quiet = false } = {}) {
    const T = this.T, g = this.helpers;
    this.poseText = null; this.poseNote = '';   // 部品や配置が変わったら、前にコピーした JSON は古いので消す
    while (g.children.length) { const c = g.children.pop(); c.geometry?.dispose(); c.material?.dispose(); }
    const b = this.bounds({ shown: true });   // 枠・影・Fit は見えている位置で
    this.diag = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) || 1;
    this.center = new T.Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
    if (this.parts.length) {
      g.add(new T.AxesHelper(this.diag * 0.15));   // 原点の軸（赤 X・緑 Y・青 Z）
      g.add(new T.Box3Helper(new T.Box3(new T.Vector3(...b.min), new T.Vector3(...b.max)), 0xb5b5b3));
    }
    this.placeShadow(b);
    if (this.section) this.setSection(this.section.axis, this.section.t);
    this.drawMarks();
    if (fit) this.fit();
    if (!quiet) this.onChange?.();
  }

  // §92 床は模型のいちばん下（Z が上）。光は模型の上、少し斜めから
  placeShadow(b) {
    const d = this.diag, c = this.center, f = this.floor, L = this.shadowSun;
    if (!f || !L) return;
    f.visible = this.parts.length > 0;
    if (this.grid) {   // §166 格子は模型の最下面（影の床のすぐ下）。遠くは薄く消えるので、模型の 3 倍の広さまで
      const R = Math.max(d * 3, 40);
      this.grid.visible = this.parts.length > 0;
      this.grid.scale.set(R * 2.4, R * 2.4, 1);
      this.grid.position.set(c.x, c.y, b.min[2] - d * 0.004);
      this.gridMat.uniforms.uCenter.value.set(c.x, c.y); this.gridMat.uniforms.uRadius.value = R;
    }
    f.scale.set(d * 4, d * 4, 1);
    f.position.set(c.x, c.y, b.min[2] - d * 0.002);
    L.position.set(c.x + d * 0.35, c.y - d * 0.25, b.max[2] + d * 1.5);
    L.target.position.set(c.x, c.y, b.min[2]);
    const sc = L.shadow.camera;
    sc.left = sc.bottom = -d; sc.right = sc.top = d; sc.near = d * 0.1; sc.far = d * 4;
    sc.updateProjectionMatrix();
    L.shadow.bias = -0.0005 * d / Math.max(1, d);
    // §147 部品が自分の影を受ける（§93）と、曲面に影の縞（シャドウアクネ）が出る GPU がある（§113・§114 で影を濃くしてから目立った）。
    //   影を調べる点を面の向きへ少し浮かせる。量は影の 1 画素（2d / mapSize）の約 2 倍
    L.shadow.normalBias = 4 * d / L.shadow.mapSize.x;
  }

  setColor(id, color) {
    const p = this.parts.find(x => x.id === id);
    if (p) { p.color = color; p.userColor = true; this.paint(p); this._labelKey = null; }
  }

  setOpacity(id, a) {
    const p = this.parts.find(x => x.id === id);
    if (!p) return;
    p.opacity = a;
    p.material.opacity = a;
    p.material.transparent = a < 1;
    p.material.depthWrite = a >= 1;
    p.material.needsUpdate = true;
  }

  // 断面: axis の座標が全体の bbox の t（0..1）の位置より大きい側を切り落とす（全部品に効く）
  setSection(axis, t = 0.5) {
    const planes = [];
    if (axis == null) this.section = null;
    else {
      const b = this.bounds();
      const n = [0, 0, 0]; n[axis] = -1;
      this.clip.normal.set(...n);
      this.clip.constant = b.min[axis] + (b.max[axis] - b.min[axis]) * t;
      this.section = { axis, t };
      planes.push(this.clip);
    }
    if (this.renderer) this.measureMode();
    for (const p of this.parts) {
      for (const mat of [p.material, p.wire?.material, p.holes?.material]) if (mat) { mat.clippingPlanes = planes; mat.needsUpdate = true; }
    }
  }

  setMeasuring(on) {
    this.measuring = !!on;
    if (!this.measuring) { this.picks = []; this.drawMarks(); }
    this.measureMode();
    this.onChange?.();
  }

  fit() {
    const r = this.diag / 2;
    this.orbit.target.copy(this.center || this.orbit.target);
    const vf = this.camera.fov * Math.PI / 180;
    // §91 浮かぶパネルが重なる分は、見える幅から外して収める
    const ins = this.labelInsets?.() || { left: 0, right: 0 }, W = this.stage.clientWidth || 1, H = this.stage.clientHeight || 1;
    // 名前ラベルを出すときは、模型の左右に札の列の幅を空ける
    const lw = this.labelsOn() && this.parts.length ? 36 + Math.max(...this.parts.map(p => 22 + String(p.name).replace(/\.stl$/i, '').length * 6.8)) : 0;
    const aspect = Math.max(0.2, (W - ins.left - ins.right - 2 * lw) / H);
    const hf = 2 * Math.atan(Math.tan(vf / 2) * aspect);   // 縦長の画面（スマホ）では横の画角で決まる
    this.orbit.dist = r / Math.sin(Math.min(vf, hf) / 2) * 1.05;
  }

  resize() {
    const w = this.stage.clientWidth || 1, h = this.stage.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  draw() {
    const { theta, phi, dist, target } = this.orbit;
    const c = this.camera;
    c.position.set(
      target.x + dist * Math.sin(phi) * Math.cos(theta),
      target.y + dist * Math.sin(phi) * Math.sin(theta),
      target.z + dist * Math.cos(phi));
    c.near = Math.max(dist / 1000, 1e-3); c.far = dist * 100 + this.diag * 10;
    // §91 浮かぶパネルが重なる分だけ、見る中心を空いている側へずらす（模型がパネルの下に入らない）
    const ins = this.labelInsets?.() || { left: 0, right: 0 };
    if (ins.left || ins.right) {
      const W = this.stage.clientWidth || 1, H = this.stage.clientHeight || 1;
      c.setViewOffset(W, H, (ins.right - ins.left) / 2, 0, W, H);
    } else if (c.view) c.clearViewOffset();
    c.updateProjectionMatrix();
    c.lookAt(target);
    // §113 光は手前（カメラ）から中央へ。真正面だと面が平らに見えるので、少し上・左から当てて陰影を付ける
    { const T = this.T, dist = c.position.distanceTo(target);
      const up = new T.Vector3(0, 1, 0).applyQuaternion(c.quaternion), right = new T.Vector3(1, 0, 0).applyQuaternion(c.quaternion);
      this.sun.position.copy(c.position).addScaledVector(up, dist * 0.45).addScaledVector(right, -dist * 0.25); }
    // §166 格子の色は地に合わせる（明るい地には濃い線・暗い地には明るい線）
    if (this.gridMat) {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      this.gridMat.uniforms.uColor.value.set(dark ? 0xc9d3da : 0x2a3a44); this.gridMat.uniforms.uStrength.value = dark ? 0.5 : 0.55;
    }
    this.renderer.render(this.scene, c);
    this.drawAxisGizmo();
    this.drawLabels();
  }

  // §91 名前ラベル。部品の外寸の中心から引き出し線を出し、名前は模型の外側の左右の列に並べる（部品を隠さない）。
  // 模型の左半分にある部品は左の列、右半分は右の列。列の中は上下の順を保ち、重ならないよう詰める
  labelsOn() { return this.labels == null ? this.parts.length <= LABEL_AUTO_MAX : !!this.labels; }
  setLabels(on) { this.labels = !!on; this._labelKey = null; this.drawLabels(); this.onChange?.(); }
  drawLabels() {
    const svg = this.labelSvg;
    if (!svg) return;
    const W = this.stage.clientWidth || 1, H = this.stage.clientHeight || 1;
    const vis = this.labelsOn() ? this.parts.filter(p => p.visible) : [];
    const o = this.orbit;
    const ins = this.labelInsets?.() || { left: 0, right: 0 };
    const key = vis.length ? [W, H, ins.left, ins.right, o.theta, o.phi, o.dist, o.target.x, o.target.y, o.target.z, this.selected,
      ...vis.map(p => `${p.id}|${p.name}|${this.shownColor(p)}|${p.pos}|${p.rot}|${p.ex}`)].join(',') : 'off';
    if (key === this._labelKey) return;
    this._labelKey = key;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.textContent = '';
    if (!vis.length) return;
    const T = this.T, v = new T.Vector3();
    const proj = (x, y, z) => { v.set(x, y, z).project(this.camera); return { x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H, front: v.z < 1 }; };
    const b = this.bounds({ shown: true });
    let bx1 = Infinity, bx2 = -Infinity;
    for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) {
      const q = proj(x, y, z); bx1 = Math.min(bx1, q.x); bx2 = Math.max(bx2, q.x);
    }
    const cx = (bx1 + bx2) / 2, GAP = 20, M = 8;
    const items = vis.map(p => {
      const pb = this.partBounds(p, { shown: true });
      const a = proj((pb.min[0] + pb.max[0]) / 2, (pb.min[1] + pb.max[1]) / 2, (pb.min[2] + pb.max[2]) / 2);
      return { p, a, name: String(p.name).replace(/\.stl$/i, ''), w: 22 + String(p.name).replace(/\.stl$/i, '').length * 6.8 };
    }).filter(it => it.a.front);
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
    for (const side of ['left', 'right']) {
      const col = items.filter(it => (it.a.x < cx) === (side === 'left')).sort((a, b) => a.a.y - b.a.y);
      if (!col.length) continue;
      // 上から詰め、下にはみ出したら下から押し戻す
      let y = M + 8;
      for (const it of col) { it.y = Math.max(it.a.y, y); y = it.y + GAP; }
      let floor = H - M - 4;
      for (let i = col.length - 1; i >= 0; i--) { col[i].y = Math.min(col[i].y, floor); floor = col[i].y - GAP; }
      // 列は模型のすぐ外。名前が画面（浮かぶパネルの下を除く）からはみ出すなら内側へ寄せる
      const wMax = Math.max(...col.map(it => it.w));
      const colX = side === 'left' ? Math.max(ins.left + M + wMax, bx1 - 28) : Math.min(W - ins.right - M - wMax, bx2 + 28);
      for (const it of col) {
        const g = el('g', { 'data-part': it.p.id, class: it.p.id === this.selected ? 'sel' : '' });
        const ex = side === 'left' ? colX + 6 : colX - 6;
        g.appendChild(el('polyline', { points: `${it.a.x},${it.a.y} ${ex},${it.y} ${colX},${it.y}`, class: 'ld' }));
        g.appendChild(el('circle', { cx: it.a.x, cy: it.a.y, r: 2.6, class: 'dot' }));
        const bg = el('rect', { y: it.y - 9, height: 18, rx: 4, class: 'bg' }), sw = el('rect', { y: it.y - 4, width: 8, height: 8, rx: 1.5, fill: this.shownColor(it.p), class: 'sw' });
        const t = el('text', { y: it.y + 4 }); t.textContent = it.name;
        g.append(bg, sw, t);
        svg.appendChild(g);
        let tw = 0; try { tw = t.getComputedTextLength(); } catch { /* 測れない環境は見積もり */ }
        const w = (tw > 0 ? tw : it.w - 22) + 22, lx = side === 'left' ? colX - w : colX;
        bg.setAttribute('x', lx); bg.setAttribute('width', w); sw.setAttribute('x', lx + 5); t.setAttribute('x', lx + 17);
      }
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    for (const p of [...this.parts]) this.removePart(p.id, { quiet: true });
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelSvg?.remove();
  }

  // 軌道カメラ（Z 上）。webgl_three.js の bindOrbit と同じ操作感にそろえる
  bindOrbit() {
    const el = this.renderer.domElement;
    const pointers = new Map();
    let drag = null, pinch = null;
    const pan = (dx, dy) => {
      const T = this.T;
      const fwd = new T.Vector3().subVectors(this.orbit.target, this.camera.position).normalize();
      const right = new T.Vector3().crossVectors(fwd, this.camera.up).normalize();
      const up = new T.Vector3().crossVectors(right, fwd).normalize();
      const k = this.orbit.dist * 0.0016;
      this.orbit.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k);
    };
    const zoom = f => { this.orbit.dist = Math.min(this.diag * 50, Math.max(this.diag * 0.02, this.orbit.dist * f)); };
    el.addEventListener('pointerdown', e => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { el.setPointerCapture(e.pointerId); } catch { /* 合成イベント等 */ }
      if (pointers.size === 2) {
        drag = null;
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
        return;
      }
      drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, mode: (e.button === 2 || e.shiftKey) ? 'pan' : 'rotate' };
      el.style.cursor = 'grabbing';
      e.preventDefault();
    });
    el.addEventListener('pointermove', e => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist > 0 && pinch.dist > 0) zoom(pinch.dist / dist);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        pan(mid.x - pinch.mid.x, mid.y - pinch.mid.y);
        pinch = { dist, mid };
        return;
      }
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (drag.mode === 'rotate') {
        this.orbit.theta -= dx * 0.006;
        this.orbit.phi = Math.min(Math.PI - 0.05, Math.max(0.05, this.orbit.phi - dy * 0.006));
      } else pan(dx, dy);
    });
    const end = e => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (drag && e.type === 'pointerup' && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 5 && this.measuring) this.pick(e);
      if (pointers.size === 0) { drag = null; el.style.cursor = 'grab'; }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0015)); }, { passive: false });
  }

  // タップした面のいちばん近い頂点を拾う（断面で切り落とした側は拾わない）
  pick(e) {
    const T = this.T;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new T.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new T.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const clipped = this.section ? this.clip : null;
    const meshes = this.parts.filter(p => p.visible).map(p => p.mesh);   // 辺だけの表示でも面に当てて頂点を拾う
    const hit = ray.intersectObjects(meshes, false).find(h => !clipped || clipped.distanceToPoint(h.point) >= 0);
    if (!hit) return;
    const part = this.parts.find(p => p.mesh === hit.object);
    const pos = part.stl.positions, f = hit.faceIndex * 9;
    let best = null, bd = Infinity;
    for (let k = 0; k < 3; k++) {
      const v = new T.Vector3(pos[f + k * 3], pos[f + k * 3 + 1], pos[f + k * 3 + 2]).applyMatrix4(part.mesh.matrixWorld);
      const d = v.distanceTo(hit.point);
      if (d < bd) { bd = d; best = v; }
    }
    if (this.picks.length >= 2) this.picks = [];
    this.picks.push(best);
    this.drawMarks();
    this.onChange?.();
  }

  drawMarks() {
    const T = this.T, g = this.markGroup;
    while (g.children.length) { const c = g.children.pop(); c.geometry?.dispose(); c.material?.dispose(); }
    const r = this.diag * 0.008;
    for (const p of this.picks) {
      const s = new T.Mesh(new T.SphereGeometry(r, 16, 12), new T.MeshBasicMaterial({ color: 0xc0564f, depthTest: false }));
      s.position.copy(p); s.renderOrder = 10;
      g.add(s);
    }
    if (this.picks.length === 2) {
      const l = new T.Line(new T.BufferGeometry().setFromPoints(this.picks), new T.LineBasicMaterial({ color: 0xc0564f, depthTest: false }));
      l.renderOrder = 10;
      g.add(l);
    }
  }
}
