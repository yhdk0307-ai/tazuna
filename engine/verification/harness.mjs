// harness.mjs — ブラウザ検証スイートの共通土台（verify.mjs と、リポジトリ固有データの検査が共有する）
//
// 提供するもの:
//   - playwright-core の解決（ローカル → グローバル /opt/node22）
//   - リポジトリ直下を root にした静的 HTTP サーバ（?src= の fetch 検証に http が必須。Range にも応える）
//   - ブラウザと既定ページ（OS ダーク設定を emulate）・pageerror / console error の収集
//   - ok() と結果の集計・終了コード
//   - 左ペイン／インスペクタ区画／MODEL の木を「人が開いてから触る」順に開くヘルパ
//
// 使い方:
//   import { startSuite, openInspSec } from './harness.mjs';
//   const S = await startSuite();
//   const { BASE, APP, REPO, browser, page, errors, ok } = S;
//   ... ok('name', cond, extra) ...
//   await S.finish();   // ブラウザとサーバを閉じ、PASS/FAIL を出して exit する
//
// 依存: playwright-core + /opt/pw-browsers/chromium（Claude Code リモート環境に既設）。それ以外は Node 標準のみ。

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, extname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// 図エンジンのフォルダ（verification/ の 1 つ上）。置き場所はリポジトリごとに違う
// （開発元・配った先の tools/tazuna/engine/・パッケージ単体の engine/）ので、決め打ちしない。
export const ENGINE_DIR = normalize(join(dirname(fileURLToPath(import.meta.url)), '..'));
// 静的サーバが配信する root = エンジンを含むリポジトリの root（.git のある所）。
// 見つからなければ（git 管理外に置いたパッケージ単体など）エンジンの 1 つ上。
function findRepoRoot(start) {
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (dirname(d) === d) return dirname(start);
  }
}
export const REPO = findRepoRoot(ENGINE_DIR);
// root から見たエンジンの場所（URL のパス。例 '/tools/x/engine'）と、
// interactive/index.html から root へ戻る相対パス（例 '../../../'）。検査はこの 2 つだけで場所を組み立てる。
export const ENGINE_REL = relative(REPO, ENGINE_DIR).split('\\').join('/');
export const ENGINE = '/' + ENGINE_REL;
export const UP = '../'.repeat(ENGINE_REL.split('/').filter(Boolean).length + 1);
export const APP = ENGINE + '/interactive/index.html';
export const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml' };

// playwright-core の解決: ローカル → グローバル(/opt/node22) の順で探す（依存追加なしで動かす）
export async function loadChromium() {
  for (const spec of ['playwright-core', 'playwright']) {
    try { return (await import(spec)).chromium; } catch {}
  }
  try {
    const req = createRequire('/opt/node22/lib/node_modules/');
    for (const spec of ['playwright-core', 'playwright']) {
      try { return req(spec).chromium; } catch {}
    }
  } catch {}
  throw new Error('playwright(-core) が見つかりません: npm i -g playwright するか、実行場所に install してください');
}

// 静的 HTTP サーバ。root の外へは出さない。
export async function startServer(root = REPO) {
  const server = createServer(async (req, res) => {
    try {
      const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
      const file = join(root, path);
      if (!file.startsWith(root)) throw new Error('path escape');
      const body = await readFile(file);
      const type = MIME[extname(file)] || 'application/octet-stream';
      // §12.5 Range に応える。本番の配信先（静的ホスティング）は 206 を返すので、
      // ここが 200 しか返さないと「先頭だけ取る」経路が検査で一度も通らない
      // （python の http.server は Range を無視するため、手元の実測でもそこは通っていなかった）。
      const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      if (m) {
        const start = Number(m[1]);
        if (start >= body.length) {
          res.writeHead(416, { 'content-range': `bytes */${body.length}` }); return res.end();
        }
        const end = Math.min(m[2] ? Number(m[2]) : body.length - 1, body.length - 1);
        const slice = body.subarray(start, end + 1);
        res.writeHead(206, {
          'content-type': type, 'accept-ranges': 'bytes',
          'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': slice.length,
        });
        return res.end(slice);
      }
      res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes' });
      res.end(body);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, BASE: `http://127.0.0.1:${server.address().port}` };
}

// 検査結果の入れ物。
export function createResults() {
  const results = [];
  const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
  return { results, ok };
}

// 結果を出して終了コードを返す（exit はしない）。
export function report(results) {
  const fails = results.filter(r => !r.pass);
  for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  return fails.length ? 1 : 0;
}

// サーバ・ブラウザ・既定ページをまとめて起こす。
export async function startSuite({ root = REPO } = {}) {
  const chromium = await loadChromium();
  const { server, BASE } = await startServer(root);
  const { results, ok } = createResults();
  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
  // OS ダーク設定を再現（過去バグ: prefers-color-scheme に追従して初見がダークになった）
  // §92 既定は浮かぶパネルだが、以前からの検査はペインを前提に測る。どのページも開く前にペインに決めておく
  // （§91・§92 の検査は、この値を消して既定を確かめる）
  const paneFirst = () => { try { localStorage.setItem('de-float2', JSON.stringify({ diagram: false, stl: false })); } catch { /* noop */ } };
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => { const pg = await newPage(...a); await pg.addInitScript(paneFirst); return pg; };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message.slice(0, 160)));
  // G4: layout_algos.js 動的 import の 404 回帰検出用（Chromium の「Failed to load resource」は
  // pageerror ではなく console イベントで届き、失敗した URL は location().url に入る）
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push({ text: m.text(), url: m.location()?.url || '' }); });
  const finish = async () => {
    await browser.close();
    server.close();
    process.exit(report(results));
  };
  return { REPO: root, APP, ENGINE, ENGINE_REL, UP, BASE, server, browser, page, errors, consoleErrors, results, ok, finish };
}

// インスペクタの折りたたみセクション（GRAPH_CONTRACT §8: 詳細は既定 closed）を「開いた状態」にする。
// 既に開いていれば何もしない＝既定が open でも closed でも同じ手順で動く（DEFAULT_OPEN_INSPSECS を
// 変えてもテストが壊れない）。playwright の fill()/click() は非表示要素で 30 秒タイムアウトするので、
// .de-inspsec-body の中を触るチェックは必ずこれを先に呼ぶ。
export async function openInspSec(pg, headText) {
  const state = await pg.evaluate(t => {
    const sec = [...document.querySelectorAll('.de-inspsec')]
      .find(s => s.querySelector('.de-inspsec-head')?.textContent.includes(t));
    if (!sec) return 'missing';
    return sec.querySelector('.de-inspsec-body')?.classList.contains('de-collapsed') ? 'closed' : 'open';
  }, headText);
  if (state !== 'closed') return state === 'open';
  await pg.locator('.de-inspsec-head', { hasText: headText }).first().click();
  await pg.waitForTimeout(150);
  return true;
}

// 左ペイン（MODEL / VIEWS）は 2026-09-21 から**既定で畳まれている**（初見で図が主役になるように）。
// `.de-railed > * { display: none }` なので、畳んだままでは中の行を**クリックできない**
// （querySelectorAll では見つかるので、読むだけの検査は影響を受けない）。
// 左ペインを操作する検査は必ずこれを先に呼ぶ ——「人が畳まれたペインを開いてから触る」のと同じ順序。
export async function openLeftPane(pg) {
  await pg.evaluate(() => {
    const ed = window.diagramEditor;
    if (ed?.paneLayout?.rails?.left) ed.toggleRail('left');
  });
  await pg.waitForTimeout(150);
}

// MODEL の木は 2026-09-21 から**子を持つノードを既定で畳む**（ユーザー要望:「ルートや EXTERNAL の
// 第一階層がデフォルトで折りたたまれていない」）。畳んだ状態では子の行が DOM に出ないので、
// **木の構造（字下げ・行数・親子）を測る検査**は必ずこれを先に呼ぶ ——
// 「人が ▸ を全部開いてから構造を確かめる」のと同じ順序。
// ⚠ 既定がどちらかを見る検査（あれば）はこれを呼んではいけない。ここで守るのは
//   「開いたときに正しい構造が出ること」であって「既定で開いていること」ではない。
export async function expandEntityTree(pg) {
  await pg.evaluate(() => {
    const ed = window.diagramEditor;
    if (!ed) return;
    ed.entCollapsed = new Set();   // 全部開く
    ed.renderEntityTree();
  });
  await pg.waitForTimeout(150);
}
