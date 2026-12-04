#!/usr/bin/env node
// repo_map.mjs — リポジトリの構造図（graph JSON）を作る。図エンジンの抽出器（bootstrap / extract）を、
// そのリポジトリの tazuna.config.json に書いた置き場所で呼ぶだけの薄い入口。
//
//   node tools/tazuna/repo-map/repo_map.mjs init            # 規則ファイルを作る（あれば何もしない。対話）
//   node tools/tazuna/repo-map/repo_map.mjs init --yes      # 同上・既定を採用（対話なし）
//   node tools/tazuna/repo-map/repo_map.mjs init --update   # 既存の規則に、増えたフォルダの分だけ聞いて足す
//   node tools/tazuna/repo-map/repo_map.mjs build           # 抽出して graph JSON を書く（overlay があれば重ねる）
//   node tools/tazuna/repo-map/repo_map.mjs open            # 見る方法（サーバのコマンドと URL）を出す
//   node tools/tazuna/repo-map/repo_map.mjs paths           # 使う置き場所を出すだけ
//   共通オプション: --engine <図エンジンのフォルダ>  --port <番号>（open。既定 8931）
//   build の -- 以降は抽出器へそのまま渡す（例: -- --max-depth 3）
//
// 設定（tazuna.config.json の "repo_map"。パスは設定ファイルのある場所からの相対。無ければ既定値）:
//   root    抽出する範囲          既定 "."
//   rules   規則ファイル          既定 "tazuna/repo_map/rules.json"
//   overlay 人が育てる重ね書き    既定 "tazuna/repo_map/overlay.json"（あるときだけ使う）
//   out     書き出す graph JSON   既定 "tazuna/repo_map/graph.json"
// tazuna.config.json は今いる場所から上へ探し、.git のある所で止める。無ければ .git のある所を基準にする。
//
// 決まり:
//   - 規則ファイルは上書きしない（作り直すときは人が消すか --update）
//   - 規則に visibility が無ければ build しない（非公開リポジトリの全ファイルツリーが図に入るため。既定は private）
//   - 書き出した graph JSON 自体は抽出の対象から外す（init が bootstrap に --exclude で渡す＝走査の前に外れ、
//     規則の exclude にも書かれる）
//   - 配った tazuna（tools/tazuna/・.claude/skills/tazuna-*/）は、そのリポジトリの中身ではないので外す（同上）。
//     走査の前に外れるので、中身が道具だけのスコープ（tools だけの箱など）はそもそも提案されない
// 依存ゼロ（Node 18+ の標準モジュールのみ）。ネットワークには触れない。

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CONFIG_NAME = 'tazuna.config.json';
export const DEFAULTS = Object.freeze({
  root: '.',
  rules: 'tazuna/repo_map/rules.json',
  overlay: 'tazuna/repo_map/overlay.json',
  out: 'tazuna/repo_map/graph.json',
});
// 図エンジンの場所: 指定 → 配った形（tools/tazuna/engine/）→ 開発中の場所の順に探す
const ENGINE_CANDIDATES = [join(HERE, '../engine'), join(HERE, '../../diagram_engine')];

const toPosix = (p) => p.split(sep).join('/');
const relPosix = (from, to) => toPosix(relative(from, to)) || '.';

export function findRepoRoot(start) {
  let d = resolve(start);
  while (true) {
    if (existsSync(join(d, '.git'))) return d;
    if (dirname(d) === d) return null;
    d = dirname(d);
  }
}

export function findConfig(start) {
  let d = resolve(start);
  while (true) {
    const p = join(d, CONFIG_NAME);
    if (existsSync(p)) return p;
    if (existsSync(join(d, '.git')) || dirname(d) === d) return null;
    d = dirname(d);
  }
}

export function findEngine(explicit) {
  const list = explicit ? [resolve(explicit)] : ENGINE_CANDIDATES;
  return list.find((d) => existsSync(join(d, 'bin', 'extract.mjs')) && existsSync(join(d, 'bin', 'bootstrap.mjs'))) || null;
}

// 使う置き場所を決める。{ base, configPath, root, rules, overlay, out, notes }（すべて絶対パス）
export function resolvePaths(cwd = process.cwd()) {
  const notes = [];
  const configPath = findConfig(cwd);
  let cfg = {};
  if (configPath) {
    let all;
    try { all = JSON.parse(readFileSync(configPath, 'utf8')); } catch (e) { throw new Error(`${CONFIG_NAME} が JSON として読めません: ${e.message}`); }
    cfg = (all && typeof all.repo_map === 'object' && all.repo_map) || {};
    for (const k of Object.keys(cfg)) {
      if (!(k in DEFAULTS) && !k.startsWith('_')) notes.push(`${CONFIG_NAME}: repo_map の知らないキー '${k}' は無視します（使えるキー: ${Object.keys(DEFAULTS).join(', ')}）`);
    }
  }
  const base = configPath ? dirname(configPath) : findRepoRoot(cwd);
  if (!base) throw new Error('git リポジトリの中で実行してください（.git が見つかりません）');
  const pick = (k) => {
    const v = typeof cfg[k] === 'string' && cfg[k] ? cfg[k] : DEFAULTS[k];
    return isAbsolute(v) ? v : resolve(base, v);
  };
  return { base, configPath, root: pick('root'), rules: pick('rules'), overlay: pick('overlay'), out: pick('out'), notes };
}

function readJson(p) { return JSON.parse(readFileSync(p, 'utf8')); }

function runNode(script, args, { inherit = false } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  if (!inherit) { if (r.stdout) process.stdout.write(r.stdout); if (r.stderr) process.stderr.write(r.stderr); }
  return r.status ?? 1;
}

function scopeSummary(rules) {
  const scopes = Array.isArray(rules.scopes) ? rules.scopes : [];
  const lines = [`  公開範囲: ${rules.visibility || '（未宣言）'}`, `  スコープ ${scopes.length} 件:`];
  for (const s of scopes) lines.push(`    - ${s.id}${s.layer ? ` [${s.layer}]` : ''}${s.parent ? ` ⊂ ${s.parent}` : ''}  ${(s.include || []).join(' ')}`);
  return lines.join('\n');
}

async function cmdInit(P, engine, argv) {
  const update = argv.includes('--update');
  const pass = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--yes' || argv[i] === '-y') pass.push('--yes');
    else if (argv[i] === '--preset' || argv[i] === '--title') pass.push(argv[i], argv[++i]);
  }
  const bootstrap = join(engine, 'bin', 'bootstrap.mjs');
  if (existsSync(P.rules) && !update) {
    console.log(`規則ファイルはもうあります（上書きしません）: ${relPosix(P.base, P.rules)}`);
    console.log(scopeSummary(readJson(P.rules)));
    console.log('増えたフォルダの分だけ足すなら: init --update ／ 作り直すなら規則ファイルを消してから init');
    return 0;
  }
  if (update && !existsSync(P.rules)) { console.error(`誤り: 規則ファイルがありません: ${relPosix(P.base, P.rules)}（先に init）`); return 2; }
  mkdirSync(dirname(P.rules), { recursive: true });
  // 外すものは bootstrap に**走査の前に**渡す（--exclude）。後から規則を書き換えて外していた頃は、
  // 走査が配った tazuna を数えたまま「tools」のような中身が道具だけの箱を提案し、ここでそれを
  // 消して回っていた。前で外せば、そもそも提案されない。
  const exclude = excludesFor(P, engine);
  const args = update ? [P.root, '--rules', P.rules, ...pass] : [P.root, '--out', P.rules, ...pass];
  for (const pat of exclude) args.push('--exclude', pat);
  // bootstrap の締めの案内（エンジンの bin/extract.mjs を叩けという手順）は、この入口では build に当たる。
  // 案内はこちらが最後に出すので、bootstrap 側は出さない
  args.push('--next-hint', '');
  const code = runNode(bootstrap, args, { inherit: true });
  if (code !== 0 || !existsSync(P.rules)) { console.error(`誤り: 規則ファイルを作れませんでした（bootstrap の終了コード ${code}）`); return code || 1; }

  const rules = readJson(P.rules);
  console.log(`\n✓ 規則ファイル: ${relPosix(P.base, P.rules)}`);
  if (exclude.length) console.log(`  抽出から外したもの（このリポジトリの中身ではない）: ${exclude.join(', ')}`);
  console.log(scopeSummary(rules));
  console.log('次: build で図を作る。スコープの名前・層・範囲は規則ファイルを直すか init --update で足す');
  return 0;
}

// 配った tazuna の置き場所（install.mjs が入れる所）。そのリポジトリの構造図には入れない
export const VENDORED = ['/tools/tazuna/', '/.claude/skills/tazuna-*/'];

// 抽出から外すもの: 書き出した graph JSON（図が自分自身を数えて、作るたびに変わるのを防ぐ）と、
// このリポジトリに入れた形のときだけ、配った tazuna（図エンジンが <root>/tools/tazuna/engine にある）
export function excludesFor(P, engine) {
  const out = [];
  const outRel = relative(P.root, P.out);
  if (outRel && !outRel.startsWith('..') && !isAbsolute(outRel)) out.push('/' + toPosix(outRel));
  if (resolve(engine) === resolve(P.root, 'tools/tazuna/engine')) out.push(...VENDORED);
  return out;
}

function cmdBuild(P, engine, argv) {
  if (!existsSync(P.rules)) { console.error(`誤り: 規則ファイルがありません: ${relPosix(P.base, P.rules)}（先に init）`); return 2; }
  const rules = readJson(P.rules);
  if (rules.visibility !== 'private' && rules.visibility !== 'public') {
    console.error(`誤り: 規則ファイルに "visibility" がありません。非公開のリポジトリなら "visibility": "private" を書いてください（${relPosix(P.base, P.rules)}）`);
    return 2;
  }
  const dd = argv.indexOf('--');
  const extra = dd >= 0 ? argv.slice(dd + 1) : [];
  mkdirSync(dirname(P.out), { recursive: true });
  const args = [P.root, '--rules', P.rules, '--out', P.out];
  if (existsSync(P.overlay)) args.push('--overlay', P.overlay);
  const code = runNode(join(engine, 'bin', 'extract.mjs'), [...args, ...extra]);
  if (code !== 0) return code;
  console.log(`✓ ${relPosix(P.base, P.out)}（${rules.visibility === 'private' ? '🔒 private' : '🌐 public'}${existsSync(P.overlay) ? '・overlay 込み' : ''}）`);
  if (rules.visibility === 'private') console.log('  ⚠ この図はリポジトリの全ファイルツリーを含みます。公開ホストへ置かないでください');
  console.log('  見る: open');
  return 0;
}

export function viewInfo(P, engine, port = 8931) {
  const ui = join(engine, 'interactive');
  const insideRoot = !relative(P.base, engine).startsWith('..');
  const serveRoot = insideRoot ? P.base : null;
  const src = relPosix(ui, P.out);
  const root = relPosix(ui, P.root) + '/';
  const page = insideRoot ? relPosix(P.base, join(ui, 'index.html')) : null;
  const url = page ? `http://localhost:${port}/${page}?src=${src}&root=${root}` : null;
  return { serveRoot, url, src, root };
}

function cmdOpen(P, engine, argv) {
  const i = argv.indexOf('--port');
  const port = i >= 0 ? Number(argv[i + 1]) || 8931 : 8931;
  if (!existsSync(P.out)) { console.error(`誤り: 図がまだありません: ${relPosix(P.base, P.out)}（先に build）`); return 2; }
  if (!existsSync(join(engine, 'interactive', 'index.html'))) { console.error(`誤り: 図ツール（${join(engine, 'interactive', 'index.html')}）がありません`); return 2; }
  const v = viewInfo(P, engine, port);
  if (!v.url) {
    console.error('誤り: 図エンジンがこのリポジトリの外にあります。リポジトリの中（tools/tazuna/engine/）に入れてから開いてください');
    return 2;
  }
  let vis = null;
  try { vis = readJson(P.out).project?.visibility || null; } catch {}
  console.log('リポジトリの直下で静的サーバを立てて、ブラウザで開きます（file:// では読めません）:\n');
  console.log(`  cd ${v.serveRoot}`);
  console.log(`  python3 -m http.server ${port} --bind 127.0.0.1`);
  console.log(`  → ${v.url}\n`);
  console.log('・ノードを選んで「開く」（O キー）でファイルの中身がその場で読めます（?root= があるため）');
  if (vis === 'private') console.log('・🔒 private の図です。公開ホストへ置かないでください（公開ホストから開くと赤帯で警告が出ます）');
  return 0;
}

export async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help' || !['init', 'build', 'open', 'paths'].includes(cmd)) {
    console.log('使い方: node tools/tazuna/repo-map/repo_map.mjs <init|build|open|paths> [--yes] [--update] [--engine <dir>] [--port N] [-- 抽出器への引数]');
    return cmd && !['-h', '--help'].includes(cmd) ? 2 : 0;
  }
  const rest = argv.slice(1);
  const ei = rest.indexOf('--engine');
  const engine = findEngine(ei >= 0 ? rest[ei + 1] : null);
  if (!engine) { console.error('誤り: 図エンジンが見つかりません（tools/tazuna/engine/）。--engine で指定してください'); return 2; }
  let P;
  try { P = resolvePaths(process.cwd()); } catch (e) { console.error('誤り: ' + e.message); return 2; }
  for (const n of P.notes) console.error('注意: ' + n);
  if (cmd === 'paths') {
    const show = (k) => console.log(`  ${k.padEnd(8)} ${relPosix(P.base, P[k])}${existsSync(P[k]) ? '' : '（まだ無い）'}`);
    console.log(`設定: ${P.configPath ? relPosix(P.base, P.configPath) : '（無し・既定値）'}`);
    ['root', 'rules', 'overlay', 'out'].forEach(show);
    console.log(`  engine   ${engine}`);
    return 0;
  }
  if (cmd === 'init') return await cmdInit(P, engine, rest);
  if (cmd === 'build') return cmdBuild(P, engine, rest);
  return cmdOpen(P, engine, rest);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
