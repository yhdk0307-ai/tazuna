#!/usr/bin/env node
// export_figures.mjs — deck.json の図ノードが指す図（図エンジンの図）を PNG に書き出す。PPTX に貼るため。
//
//   node tools/tazuna/docs/export_figures.mjs <deck.json> [--out <フォルダ>] [--engine <図エンジンの index.html>] [--scale 2]
//
// 対象: kind=figure で props.diagram を持つノード。props.diagram の書き方:
//   "figures/flow.json"            … 図エンジンの JSON（単図）。deck のフォルダからの相対パス
//   "figures/system.json#overview" … プロジェクト JSON の中の図 1 枚（# の後ろ = 図の id）
//   "#storyboard"                  … deck.json 自身の図（diagrams[] の id）
// 書き出し先: <deck のフォルダ>/figures/<図ノードの id>.png（--out で変更）。build.py --pptx はここを見る。
//
// 仕組み: 図エンジン（ブラウザのツール）をヘッドレスの Chromium で開き、エンジン自身の SVG 書き出し
// （flat / iso 投影）を取り出して PNG にする。描き方を真似しないので、図ツールで見たものと同じになる。
// 要るもの: Node 18+ と playwright（または playwright-core）＋ Chromium。webgl 投影（3D）は書き出せない。

import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def = null) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));

// 図エンジンの場所: 指定 → 配った形（tools/tazuna/engine/）→ 開発中の場所の順に探す
const ENGINE_CANDIDATES = [
  join(HERE, '../engine/index.html'),
  join(HERE, '../engine/interactive/index.html'),
  join(HERE, '../../diagram_engine/interactive/index.html'),
];

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

function fail(msg, code = 2) {
  console.error('誤り: ' + msg);
  process.exit(code);
}

async function loadChromium() {
  for (const spec of ['playwright-core', 'playwright']) {
    try { return (await import(spec)).chromium; } catch {}
  }
  for (const base of ['/opt/node22/lib/node_modules/', process.env.NODE_PATH].filter(Boolean)) {
    const req = createRequire(base.endsWith('/') ? base : base + '/');
    for (const spec of ['playwright-core', 'playwright']) {
      try { return req(spec).chromium; } catch {}
    }
  }
  return null;
}

// 2 つのフォルダだけを配る静的サーバ（/engine/ → 図エンジン、/data/ → deck のフォルダ）。外へは出さない
async function serve(mounts) {
  const server = createServer((req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const [, mount, ...rest] = p.split('/');
      const root = mounts[mount];
      if (!root) throw new Error('no mount');
      const file = normalize(join(root, ...rest));
      if (file !== root && !file.startsWith(root + sep)) throw new Error('path escape');
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(readFileSync(file));
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

export function parseRef(ref) {
  const i = ref.indexOf('#');
  return i < 0 ? { file: ref, view: null } : { file: ref.slice(0, i), view: ref.slice(i + 1) || null };
}

async function main() {
  const deckPath = positional[0];
  if (!deckPath || !existsSync(deckPath)) fail('deck.json を指定してください（node export_figures.mjs <deck.json>）');
  const deckDir = resolve(dirname(deckPath));
  const deck = JSON.parse(readFileSync(deckPath, 'utf8'));
  const figs = (deck.graph?.nodes || []).filter(n => n.props?.kind === 'figure' && typeof n.props?.diagram === 'string' && n.props.diagram);
  if (!figs.length) { console.error('図の参照（props.diagram）を持つ図ノードがありません。何もしません'); return; }

  const engine = opt('--engine') ? resolve(opt('--engine')) : ENGINE_CANDIDATES.find(p => existsSync(p));
  if (!engine || !existsSync(engine)) fail('図エンジンの index.html が見つかりません。--engine で指定してください');
  const outDir = resolve(opt('--out') || join(deckDir, 'figures'));
  const scale = Number(opt('--scale', '2')) || 2;
  const chromium = await loadChromium();
  if (!chromium) fail('playwright が見つかりません（npm i -g playwright し、npx playwright install chromium）', 3);

  const { server, base } = await serve({ engine: dirname(engine), data: deckDir });
  const exe = process.env.TAZUNA_CHROMIUM || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
  const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
  mkdirSync(outDir, { recursive: true });
  let ok = 0, ng = 0;
  try {
    for (const f of figs) {
      const { file, view } = parseRef(f.props.diagram);
      const src = file ? resolve(deckDir, file) : resolve(deckPath);
      const rel = relative(deckDir, src).split(sep).join('/');
      if (rel.startsWith('..') || !existsSync(src)) { console.error(`誤り [${f.id}] 図のファイルがありません（deck のフォルダの中だけ）: ${f.props.diagram}`); ng++; continue; }
      const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, colorScheme: 'light' });
      const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      await page.goto(`${base}/engine/${encodeURI(engine.split(sep).pop())}?mode=view&src=${encodeURIComponent('../data/' + rel)}`);
      await page.waitForFunction(() => window.diagramEditor && window.diagramEditor.renderer, null, { timeout: 15000 });
      const svg = await page.evaluate((v) => {
        const ed = window.diagramEditor;
        if (v) {
          if (!ed.project || !ed.project.diagrams.some(d => d.meta.id === v)) return { err: `図 '${v}' がありません` };
          ed.goToDiagram(v, { push: false });
        }
        if (!ed.renderer.exportSVG) return { err: 'この投影は SVG に書き出せません（flat / iso だけ）' };
        return { svg: ed.renderer.exportSVG() };
      }, view);
      await page.close();
      if (svg.err) { console.error(`誤り [${f.id}] ${svg.err}`); ng++; continue; }
      // SVG を白地のページに置いて撮る（PNG）
      const shot = await browser.newPage({ deviceScaleFactor: scale, colorScheme: 'light' });
      await shot.setContent(`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#fff}svg{display:block}</style>${svg.svg}`);
      const el = await shot.$('svg');
      const out = join(outDir, `${f.id}.png`);
      writeFileSync(out, await el.screenshot({ type: 'png', omitBackground: false }));
      await shot.close();
      if (errors.length) console.error(`注意 [${f.id}] 図ツールのエラー: ${errors[0]}`);
      console.error(`書きました: ${relative(process.cwd(), out)}（${f.props.diagram}）`);
      ok++;
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.error(`図 ${ok} 枚を書き出しました` + (ng ? `・失敗 ${ng} 枚` : ''));
  if (ng) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(); // Windows でも同じに比べる（file:///C:/…）
