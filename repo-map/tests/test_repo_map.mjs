#!/usr/bin/env node
// test_repo_map.mjs — repo_map.mjs の検査。一時フォルダに小さな架空のリポジトリを作り、init → build → open を通す。
//   node tools/tazuna/repo-map/tests/test_repo_map.mjs
// 依存ゼロ（Node 標準と git）。ネットワークには触れない。図エンジンは配った形（../engine）か開発中の場所から探す。

import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, VENDORED, findEngine, resolvePaths, viewInfo } from '../repo_map.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = join(HERE, '..', 'repo_map.mjs');
const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const TMP = mkdtempSync(join(tmpdir(), 'tazuna-repo-map-test-'));
const write = (root, rel, body) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), body); };
const run = (cwd, ...args) => spawnSync(process.execPath, [TOOL, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

// ── 架空のリポジトリ（小さな在庫管理アプリ） ──
function makeRepo(name) {
  const root = join(TMP, name);
  mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  write(root, 'README.md', '# Shelfkeeper\n\nSee [the guide](docs/guide.md) and [api notes](docs/api.md).\n');
  write(root, 'docs/guide.md', '# Guide\n\nBack to [README](../README.md).\n');
  write(root, 'docs/api.md', '# API\n\nThe server lives in `server/`.\n');
  write(root, 'server/app.js', "import { listItems } from './store/items.js';\nexport const routes = { items: listItems };\n");
  write(root, 'server/store/items.js', "import { db } from './db.js';\nexport const listItems = () => db.all();\n");
  write(root, 'server/store/db.js', 'export const db = { all: () => [] };\n');
  write(root, 'web/index.html', '<!doctype html><title>Shelfkeeper</title>\n');
  write(root, 'web/main.js', "import { routes } from '../server/app.js';\nconsole.log(routes);\n");
  return root;
}

const engine = findEngine(null);
ok('図エンジンが見つかる', engine, engine || '');

try {
  // 1. 設定なし: 既定の置き場所に規則を作る
  const A = makeRepo('plain');
  let r = run(A, 'init', '--yes');
  const rulesA = join(A, DEFAULTS.rules);
  ok('init（設定なし）が成功', r.status === 0, r.stderr.slice(-400));
  ok('既定の場所に規則ファイル', existsSync(rulesA));
  const rA = existsSync(rulesA) ? readJson(rulesA) : {};
  ok('visibility は既定で private', rA.visibility === 'private', String(rA.visibility));
  ok('scopes が提案されている', Array.isArray(rA.scopes) && rA.scopes.length >= 2, JSON.stringify((rA.scopes || []).map((s) => s.id)));
  ok('graph JSON 自体を exclude に足す', (rA.exclude || []).includes('/' + DEFAULTS.out), JSON.stringify(rA.exclude));
  ok('init（開発中の形）は配った tazuna を外さない（そこにはまだ入っていない）', !VENDORED.some((p) => (rA.exclude || []).includes(p)), JSON.stringify(rA.exclude));
  ok('init は bootstrap の締めの案内を出させない', !r.stdout.includes('次にこれを叩くと図ができます'), r.stdout.slice(-300));

  // 2. init は上書きしない
  const before = readFileSync(rulesA, 'utf8');
  writeFileSync(rulesA, before.replace('"visibility": "private"', '"visibility": "private", "_mark": "human-edit"'));
  r = run(A, 'init', '--yes');
  ok('2 回目の init は成功で終わる', r.status === 0);
  ok('2 回目の init は規則を上書きしない', readFileSync(rulesA, 'utf8').includes('human-edit'));
  ok('2 回目の init は「上書きしません」と言う', r.stdout.includes('上書きしません'));

  // 3. build: graph を書く・scopes・imports・links・private
  r = run(A, 'build');
  const outA = join(A, DEFAULTS.out);
  ok('build が成功', r.status === 0, r.stderr.slice(-400));
  const g = existsSync(outA) ? readJson(outA) : { graph: { nodes: [], edges: [] }, project: {} };
  const ids = g.graph.nodes.map((n) => n.id);
  const rels = new Set(g.graph.edges.map((e) => e.rel));
  ok('graph にスコープの箱', g.graph.nodes.some((n) => n.type === 'scope'));
  ok('graph に imports の線', rels.has('imports'));
  ok('graph に links の線（md のリンク）', rels.has('links'));
  ok('server/store/items.js → db.js の import', g.graph.edges.some((e) => e.rel === 'imports' && e.from === 'server/store/items.js' && e.to === 'server/store/db.js'));
  ok('project.visibility = private', g.project.visibility === 'private', String(g.project.visibility));
  ok('graph JSON 自身はノードにならない', !ids.includes(DEFAULTS.out));
  ok('build の出力に非公開の注意', r.stdout.includes('公開ホストへ置かない'));
  // 1 回目は graph JSON がまだ無いので、除外の件数（coverage）だけ 2 回目と違う。2 回目と 3 回目で比べる
  run(A, 'build');
  const second = readFileSync(outA, 'utf8');
  run(A, 'build');
  ok('build は決定的（同じ入力で同じバイト列）', readFileSync(outA, 'utf8') === second);

  // 4. overlay があれば重ねる
  write(A, DEFAULTS.overlay, JSON.stringify({ nodes: [{ id: 'server', props: { description: '在庫 API（架空）' } }] }, null, 2));
  r = run(A, 'build');
  const g2 = readJson(outA);
  ok('overlay が重なる', g2.graph.nodes.find((n) => n.id === 'server')?.props?.description === '在庫 API（架空）');
  ok('build が overlay 込みと言う', r.stdout.includes('overlay 込み'));

  // 5. visibility の無い規則では build しない
  const noVis = readJson(rulesA); delete noVis.visibility;
  writeFileSync(rulesA, JSON.stringify(noVis, null, 2));
  r = run(A, 'build');
  ok('visibility が無ければ build を断る', r.status === 2 && r.stderr.includes('visibility'));

  // 6. 規則が無ければ build を断る
  const B = makeRepo('norules');
  r = run(B, 'build');
  ok('規則が無ければ build を断る（終了コード 2）', r.status === 2 && r.stderr.includes('init'));

  // 7. 設定ファイルの置き場所が効く（設定ファイルからの相対・下のフォルダから実行しても見つかる）
  const C = makeRepo('configured');
  write(C, 'tazuna.config.json', JSON.stringify({ repo_map: { rules: 'meta/map_rules.json', out: 'meta/out/map.json', overlay: 'meta/map_overlay.json', color: 'x' } }, null, 2));
  r = run(join(C, 'server', 'store'), 'init', '--yes');
  ok('設定ありの init が成功', r.status === 0, r.stderr.slice(-400));
  ok('設定の rules の場所に作る', existsSync(join(C, 'meta/map_rules.json')));
  ok('知らないキーは注意だけ', r.stderr.includes("知らないキー 'color'"));
  r = run(join(C, 'docs'), 'build');
  ok('設定の out の場所に書く', r.status === 0 && existsSync(join(C, 'meta/out/map.json')), r.stderr.slice(-400));
  const P = resolvePaths(join(C, 'web'));
  ok('resolvePaths が設定ファイルを見つける', P.configPath === join(C, 'tazuna.config.json'));

  // 8. open: URL の相対パス（配った形 tools/tazuna/engine/ を想定）
  const fakeEngine = join(C, 'tools', 'tazuna', 'engine');
  const v = viewInfo(P, fakeEngine, 9000);
  ok('open の URL', v.url === 'http://localhost:9000/tools/tazuna/engine/interactive/index.html?src=../../../../meta/out/map.json&root=../../../../', v.url);
  ok('open はリポジトリ直下でサーバを立てる', v.serveRoot === C);
  r = run(A, 'open');
  ok('図エンジンがリポジトリの外なら open は断る（開発中の形）', r.status === 2 || r.stdout.includes('http://localhost:'), r.stderr);

  // 9. 入れた形（tools/tazuna/ に図エンジンと repo-map がある）: 配った tazuna は図に入れない
  const E = makeRepo('installed');
  cpSync(join(engine, 'bin'), join(E, 'tools/tazuna/engine/bin'), { recursive: true });
  cpSync(join(engine, 'src'), join(E, 'tools/tazuna/engine/src'), { recursive: true });
  cpSync(join(engine, 'interactive/index.html'), join(E, 'tools/tazuna/engine/interactive/index.html'));
  cpSync(TOOL, join(E, 'tools/tazuna/repo-map/repo_map.mjs'));
  write(E, '.claude/skills/tazuna-demo/SKILL.md', '# demo\n');
  const runE = (...args) => spawnSync(process.execPath, [join(E, 'tools/tazuna/repo-map/repo_map.mjs'), ...args], { cwd: E, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  r = runE('init', '--yes');
  ok('入れた形で init が成功', r.status === 0, r.stderr.slice(-400));
  const rE = readJson(join(E, DEFAULTS.rules));
  ok('配った tazuna を exclude に足す', VENDORED.every((p) => rE.exclude.includes(p)), JSON.stringify(rE.exclude));
  ok('配った tazuna だけのスコープは提案すらされない（走査の前に外れている）', !rE.scopes.some((sc) => sc.id === 'tools' || sc.id === 'claude'), JSON.stringify(rE.scopes.map((sc) => sc.id)));
  ok('外したものは bootstrap の走査の時点で言う（--exclude）', r.stdout.includes('除外（--exclude）') && VENDORED.every((p) => r.stdout.includes(p)), r.stdout.slice(0, 400));
  ok('外したものを init の最後にも言う', r.stdout.includes('抽出から外したもの'));
  ok('bootstrap の締めにエンジン相対のコマンドを出さない（案内は repo-map の build）',
    !r.stdout.includes('bin/extract.mjs') && !r.stdout.includes('http.server') && r.stdout.includes('次: build'), r.stdout.slice(-400));
  ok('自分の中身のスコープは残る', rE.scopes.some((sc) => sc.id === 'server'));
  r = runE('build');
  const gE = readJson(join(E, DEFAULTS.out));
  ok('入れた形で build が成功', r.status === 0, r.stderr.slice(-400));
  ok('graph に配った tazuna のファイルが無い', !gE.graph.nodes.some((n) => n.id.startsWith('tools/tazuna/') || n.id.startsWith('.claude/skills/tazuna-')));
  r = runE('open');
  ok('入れた形で open が URL を出す', r.status === 0 && r.stdout.includes('/tools/tazuna/engine/interactive/index.html?src=../../../../tazuna/repo_map/graph.json&root=../../../../'), r.stdout + r.stderr);

  // 10. git の外では断る
  const D = join(TMP, 'not-a-repo'); mkdirSync(D);
  r = run(D, 'build');
  ok('git の外では断る', r.status === 2 && r.stderr.includes('.git'));
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

const failed = results.filter((x) => !x.pass);
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'}  ${x.name}${!x.pass && x.extra ? `  — ${x.extra}` : ''}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exitCode = failed.length ? 1 : 0;
