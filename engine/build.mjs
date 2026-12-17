#!/usr/bin/env node
// build.mjs — 自己完結 dist / リリースパッケージを生成する簡易ビルド（Node 標準のみ・依存ゼロ）
//
// 方式: src の ES モジュールを依存順に連結し、import/export 行を除去して単一
// <script type="module"> に畳む。theme.css・examples・vendor/three もインライン化。
// Three.js は ESM → classic script 変換（window.__DE_THREE_NS__）でどんな CSP 配下でも 3D が動く。
//
// 使い方:
//   node build.mjs                                        # dist/diagram-engine.html + dist/diagram_engine_artifact.html
//   node build.mjs --release <project.json> [-o out.html] # 閲覧専用リリースパッケージ（編集UI なし・単一HTML）

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const read = p => readFileSync(join(ROOT, p), 'utf8');

// 依存順（前が後から import される側）
const MODULES = [
  'src/model.js',
  'src/layout_algos.js', // 自動レイアウト（純関数）。model.js の layoutGraph 解決がバンドル内スコープで拾う
  'src/layout.js',
  'src/icons_catalog.js',
  'src/icons.js',
  'src/markers.js',
  'src/process_line.js', 'src/sequence.js',   // §151 工程線の配置（純関数）
  'src/shapes3d.js',
  'src/renderers/renderer.js',
  'src/renderers/flat_svg.js',
  'src/renderers/iso_shapes.js',
  'src/renderers/iso_svg.js',
  'src/renderers/webgl_three.js',
  'src/stl.js',
  'src/stl_view.js',
  'src/serialize.js',
  'src/markdown.js',
  'src/code_view.js',
  'src/focus.js',
  'src/split_view.js',
  'src/search_index.js',
  'src/project_diff.js',
  'src/editor.js',
];

function stripModule(src, name) {
  return `// ═══ ${name} ═══\n` + src
    .replace(/^import\s[^;]*;\s*$/gm, '')
    .replace(/^export\s+\{[^}]*\};?\s*$/gm, '')
    .replace(/^export\s+(?=(const|let|function|class|async))/gm, '');
}

function checkCollisions(bundle) {
  const decl = /^(?:const|let|class|function|async function)\s+([A-Za-z_$][\w$]*)/gm;
  const seen = new Map();
  let m;
  while ((m = decl.exec(bundle))) {
    if (seen.has(m[1])) throw new Error(`トップレベル宣言が重複: '${m[1]}' — モジュール間でリネームしてください`);
    seen.set(m[1], true);
  }
}

// HTML の <script> はタグ内の "</script" 文字列で分断される（文字列リテラル内でも）。
// </body> </html> も同じく割る: 配信側が「</body> の前に <script> を差し込む」加工をしても、
// 文字列の中の </body> に当たってスクリプトが途中で切れないようにする（§109・2026-11-10 図ツールが真っ白になった）。
const escapeInline = s => s.replace(/<\/(script|body|html)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
// JSON 用: \/ は JSON でも有効なエスケープ（<\!-- は JSON 不正になるため使わない）
const escapeJSONInline = s => s.replace(/<\//g, '<\\/');

// Three.js ESM → classic script（window.__DE_THREE_NS__）。CSP 安全（blob:/eval 不要）。
function convertThreeToClassic(src) {
  const m = src.match(/export\s*\{([^}]*)\}\s*;?\s*$/);
  if (!m) throw new Error('three.module.min.js の末尾 export 文が想定形ではありません');
  if ((src.match(/\bexport\b/g) || []).length !== 1) throw new Error('three.module.min.js に複数の export があります');
  const entries = m[1].split(',').map(e => {
    const [local, exported] = e.trim().split(/\s+as\s+/);
    return `${(exported || local).trim()}:${local.trim()}`;
  }).join(',');
  return `(function(){\n${src.slice(0, m.index)}\nwindow.__DE_THREE_NS__={${entries}};\n})();`;
}

const bundle = MODULES.map(p => stripModule(read(p), p)).join('\n');
checkCollisions(bundle);
const themeCSS = read('src/theme.css');
// §40.7 版の指紋。**中身から決まる**ので、同じソースなら何度ビルドしても同じ値になる
// （時刻を入れると、ソースが変わっていないのに生成物だけ差分が出る＝再ビルドの空コミットを生む）。
// 用途は 1 つ: 「いま画面に出ているのは新しい版か」を**端末側で確かめられる**ようにすること。
// 実測 2026-09-27: 配信は成功しているのにスマホには新機能が出ない、という報告があり、
// 端末が前の版を掴んでいるのか実装が悪いのかを切り分ける手段が無かった。
const BUILD_ID = createHash('sha1').update(bundle + themeCSS).digest('hex').slice(0, 7);
const threeClassic = convertThreeToClassic(read('vendor/three.module.min.js'));

// ボディ断片を生成。mode/project はプレースホルダのままにも、確定値にもできる。
function makeBody({ modeScript = '<!--DE:MODE-->', projectScript = '<!--DE:PROJECT-->', examples = [] }) {
  return `<title>Diagram Engine</title>
<style>
${themeCSS}
html, body { margin: 0; height: 100%; overflow: hidden; }
</style>
<div id="app"></div>
${modeScript}
${projectScript}
<script>
// Three.js v0.166 (MIT © Three.js Authors) — classic script 化してローカルインライン。CDN 通信なし。
${escapeInline(threeClassic)}
</script>
<script type="module">
window.__DE_BUILD__ = '${BUILD_ID}';   // §40.7 版の指紋（Help に出る）
${escapeInline(bundle)}

// ─── 起動（例外時も白画面にせず、リセット手段を必ず提示する） ───
try {
  // §78 ?src=<…>.stl は図の編集画面を作らず、STL の 3D 表示だけを出す（graph JSON に変換しない）
  const STL_SRCS = new URLSearchParams(location.search).getAll('src');
  boot: {
  // §78.5 ?pose=<…>.json は配置の JSON を読んで STL を同じ配置で並べる
  const POSE = new URLSearchParams(location.search).get('pose');
  const STL_LINK = !!POSE || isStlUrl(STL_SRCS[0]);
  // §78.7 &mode=stl-only のときだけ従来の単独画面（メニュー・左ペインなし）
  if (STL_LINK && new URLSearchParams(location.search).get('mode') === 'stl-only') {
    if (POSE) await openStlFromPose(document.getElementById('app'), POSE);
    else await openStlFromUrl(document.getElementById('app'), STL_SRCS[0], { extraSrcs: STL_SRCS.slice(1) });
    break boot;
  }
  const EXAMPLES = ${escapeInline(JSON.stringify(examples))};
  const MODE = window.__DE_MODE__ || new URLSearchParams(location.search).get('mode') || 'edit';
  const editor = new DiagramEditor(document.getElementById('app'), { examples: EXAMPLES, mode: MODE });
  window.diagramEditor = editor;
  // 検証から幾何の設計（§23.3 幹線・バスバーなど）を直接見るための窓。描画を再現せずに確かめられる。
  window.DiagramLayout = { edgePolyline, computeTrunks, computeBusbar, busbarPorts };

  // 優先順: ?src=URL > 埋込みプロジェクト > 埋込み単図 > 先頭 example。自動保存は非モーダルのバナーで提案
  // ?src= は同一オリジンの JSON を読み込む（例: /tools/diagram_drawer/?src=../../data/diagrams/graph.json）。
  const SRC = new URLSearchParams(location.search).get('src');
  // ?root= … §12.1 の sourceRoot 上書き（例: ローカルで ?src=graph.json&root=../）。
  // project.sourceRoot 自体は書き換えない（保存 JSON に URL パラメータを混ぜない）。
  const ROOT = new URLSearchParams(location.search).get('root');
  if (ROOT) editor.setSourceRoot(ROOT);
  // §78.7 STL のリンクは図ツールの画面の中で開く（一時プロジェクト・保存しない）。配置の JSON が読めなければ単独画面で理由を出す
  if (STL_LINK) {
    try { await editor.openStlLinks(STL_SRCS, { poseUrl: POSE, graphUrl: new URLSearchParams(location.search).get('graph') }); }
    catch (e) {
      console.warn('?pose= の読み込みに失敗: ' + (e && e.message || e));
      await openStlFromPose(document.getElementById('app'), POSE);
    }
    break boot;
  }
  const embeddedProj = document.getElementById('diagram-project');
  const embedded = document.getElementById('diagram-model');
  let srcLoaded = false;
  if (SRC) {
    try {
      const res = await fetch(SRC, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      editor.loadProject(await res.text(), { source: SRC });
      srcLoaded = true;
    } catch (e) {
      console.warn('?src= の読み込みに失敗: ' + (e && e.message || e));
      // 無言フォールバックは混乱の元なので、失敗を非モーダルバナーで明示する（§96 画面の下に出す。上はメニューとボタンの 1 行なので隠さない）
      const bar = document.createElement('div');
      bar.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:9999;background:#1a1a1a;color:#fff;'
        + 'font:12.5px/1.6 sans-serif;padding:8px 40px 8px 14px;text-align:center;';
      bar.textContent = '⚠ ?src= の読み込みに失敗しました: ' + SRC + ' — URL を確認してください。'
        + 'サブパス配下のサイトでは「../」始まりの相対パスを推奨（例: ?src=../diagrams/xxx.json）。以下はサンプル表示です。';
      const x = document.createElement('button');
      x.textContent = '×';
      x.style.cssText = 'position:absolute;right:10px;top:6px;background:none;border:1px solid #fff;color:#fff;cursor:pointer;border-radius:3px;';
      x.addEventListener('click', () => bar.remove());
      bar.appendChild(x);
      document.body.appendChild(bar);
    }
  }
  // §125 ⧉ で開いた窓（?pane= で ?src= が無い）は、元の窓が置いた図を 1 回だけ読む
  if (!srcLoaded && editor.solo) {
    let handed = null;
    try { handed = localStorage.getItem('de-pane-project'); } catch { /* */ }
    if (handed && editor.loadProject(handed, { autosave: false })) srcLoaded = true;
  }
  // §157 ?new … 白紙の新しい図（アイデアを描いて AI へ送る入口）。?src= があればそちらが先
  if (!srcLoaded && new URLSearchParams(location.search).has('new')) { editor.newIdea(); srcLoaded = true; }
  // §162 ?memo=1 … メモの表示（描く道具と保存だけ・いつもスライドの枠）。保存の行き先は ?to= か #to=（# なら入口が先読みした同じ URL で開ける）
  if (editor.memo) { const q = new URLSearchParams(location.search); if (srcLoaded && !editor.ideaMode) editor.ideaMode = true; const h = new URLSearchParams(location.hash.replace(/^#/, '')); editor.startMemo({ to: q.get('to') || h.get('to') || '', re: q.get('re') || h.get('re') || '' }); srcLoaded = true; }
  if (!srcLoaded) {
    if (embeddedProj) editor.loadProject(embeddedProj.textContent);
    else if (embedded) editor.loadProject(embedded.textContent);
    else {
      editor.loadProject(structuredClone(EXAMPLES[0].data));
      editor.offerAutosaveRestore();
    }
  }
  // §125 ?view=<図の id>・?node=<箱の id> … その図・その箱を選んだ状態で開く（分割の枠・⧉ の窓が使う）
  editor.applyPaneParams({ view: new URLSearchParams(location.search).get('view'), node: new URLSearchParams(location.search).get('node') });
  // §73 ?proposals= … 提案ファイルを URL から読んで PROPOSALS に出す（リンク 1 つで ✓ / ✗ まで）。
  // &proposal=<id> でその提案を選んだ状態で開く。読むのは同一オリジンだけ（他所の JSON を混ぜない）。
  const PROPS = new URLSearchParams(location.search).get('proposals');
  if (PROPS) await editor.loadProposalsFromUrl(PROPS, new URLSearchParams(location.search).get('proposal'));
  // §77 ?comments= … コメントファイルを URL から読んでブラウザの下書きへ混ぜる（同一オリジンだけ）
  const CMTS = new URLSearchParams(location.search).get('comments');
  if (CMTS) await editor.loadCommentsFromUrl(CMTS);
  // §80 ?tour=<id>&step=<n>（1 から）… その歩から読む順番を始める
  const TOUR = new URLSearchParams(location.search).get('tour');
  if (TOUR) editor.startTour(TOUR, Math.max(0, (Number(new URLSearchParams(location.search).get('step')) || 1) - 1));
  } // boot
} catch (err) {
  const app = document.getElementById('app');
  app.textContent = '';
  const box = document.createElement('div');
  box.style.cssText = 'padding:24px;font-family:sans-serif;max-width:560px;margin:40px auto;';
  const h = document.createElement('h3'); h.textContent = '読み込みエラー';
  const p = document.createElement('p'); p.style.cssText = 'font-size:13px;color:#666;word-break:break-all;';
  p.textContent = String(err && err.message || err);
  const b = document.createElement('button');
  b.textContent = 'ローカルデータをリセットして再読込';
  b.style.cssText = 'padding:8px 16px;cursor:pointer;';
  b.addEventListener('click', () => { try { localStorage.clear(); } catch {} location.reload(); });
  box.append(h, p, b);
  app.appendChild(box);
}
</script>`;
}

const BANNER = `<!--
  ⚠ AUTO-GENERATED — 手編集禁止 / DO NOT EDIT
  生成元: このフォルダの 1 つ上の src/（src/ を編集し、図エンジンのフォルダで \`node build.mjs\` を実行）
  配信用の 1 枚: interactive/index.html（利用側の配信ワークフローが公開先へ転送）
-->`;

const wrap = body => `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
</head>
<body>
${BANNER}
${body}
</body>
</html>
`;

const args = process.argv.slice(2);
if (args[0] === '--release') {
  // 閲覧専用リリースパッケージ
  const projPath = args[1];
  if (!projPath) { console.error('usage: node build.mjs --release <project.json> [-o out.html]'); process.exit(1); }
  const oIdx = args.indexOf('-o');
  const raw = readFileSync(projPath, 'utf8');
  const proj = JSON.parse(raw); // 構文検証
  const name = proj.project?.id || basename(projPath, '.json');
  const out = oIdx > -1 ? args[oIdx + 1] : join(ROOT, `dist/${name}_release.html`);
  const body = makeBody({
    modeScript: '<script>window.__DE_MODE__="view";</script>',
    projectScript: `<script type="application/json" id="diagram-project">\n${escapeJSONInline(raw)}\n</script>`,
    examples: [],
  });
  writeFileSync(out, wrap(body));
  console.log(`${out}: ${(body.length / 1024).toFixed(0)} KB (view-only release)`);
} else {
  // EXAMPLES[0] が起動時の既定表示。WebGL 依存を避けるため軽量な 2D を先頭に置く
  // （3D デモ Drilldown はドロップダウンからいつでも開ける）。
  const examples = [
    { label: 'ACC SAB (2D)', data: JSON.parse(read('examples/acc_sab.json')) },
    { label: 'Drilldown Project (3D→2D)', data: JSON.parse(read('examples/drilldown_project.json')) },
    { label: 'Foundry Ontology (iso)', data: JSON.parse(read('examples/foundry_ontology.json')) },
    { label: 'Connector Semantics (UML)', data: JSON.parse(read('examples/uml_semantics.json')) },
  ];
  const body = makeBody({ examples });
  const full = wrap(body);

  // 公開スライス: 本ツールの home 内の interactive/ に置く（学習ゴールの interactive/ と同じ規約）。
  // これが「唯一のコミット生成物」であり、他プロジェクトへの移設用の単一 HTML も兼ねる。
  // main へ push すると配信ワークフローが interactive/ を公開先へ転送する（利用側の設定次第）。
  // §109 </body> と </html> はファイルの末尾に 1 つずつだけ（中身の文字列に残っていると、配信の差し込みで壊れる）
  for (const tag of ['</body>', '</html>']) {
    const n = full.split(tag).length - 1;
    if (n !== 1) throw new Error(`interactive/index.html に ${tag} が ${n} 個あります（1 個だけのはず。文字列の中のものは escapeInline で割る）`);
  }
  mkdirSync(join(ROOT, 'interactive'), { recursive: true });
  writeFileSync(join(ROOT, 'interactive/index.html'), full);
  // §162 メモの入口（左下の ✏）。ページ側は <script src="…/memo.js"> の 1 行で使う。図ツールと同じ場所に置く
  writeFileSync(join(ROOT, 'interactive/memo.js'), readFileSync(join(ROOT, 'src/memo_launcher.js'), 'utf8'));
  console.log(`interactive/index.html: ${(full.length / 1024).toFixed(0)} KB（公開スライス・唯一のコミット生成物）`);

  // Artifact 公開用の body 断片（ローカル一時・.gitignore）。
  mkdirSync(join(ROOT, 'dist'), { recursive: true });
  writeFileSync(join(ROOT, 'dist/diagram_engine_artifact.html'), body + '\n');
  console.log('dist/diagram_engine_artifact.html: Artifact 用ボディ断片（.gitignore）');
}
