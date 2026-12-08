#!/usr/bin/env node
// 言い換え表（tazuna-wording）の検索と追記。依存なし。
//   node .claude/skills/tazuna-wording/bin/wording.mjs check <ファイルかフォルダ…>   表の左の語が残っている所を出す（あれば 1 で終わる）
//   node .claude/skills/tazuna-wording/bin/wording.mjs add <使わない語> <使う語> [--note 条件]   リポジトリの表に 1 行足す
//   node .claude/skills/tazuna-wording/bin/wording.mjs list                                  種の表とリポジトリの表を合わせて出す
//   node .claude/skills/tazuna-wording/bin/wording.mjs readings                              読みの表を JSON で出す（読み上げ用）
// 表: このスキルの terms.json（種）＋ リポジトリ直下の tazuna/wording.json（育てる表。同じ from はこちらが勝つ）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.join(HERE, '..', 'terms.json');
const REPO_TABLE = path.join(process.cwd(), 'tazuna', 'wording.json');
const TEXT_EXT = new Set(['.md', '.json', '.html', '.htm', '.py', '.mjs', '.js', '.ts', '.svg', '.txt', '.csv', '.yaml', '.yml', '.tex', '.r', '.m']);
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', 'dist', 'vendor']);

function readTable(p) {
  if (!fs.existsSync(p)) return { replace: [], readings: [] };
  const t = JSON.parse(fs.readFileSync(p, 'utf8'));
  return { replace: t.replace || [], readings: t.readings || [] };
}

export function loadTable(repoTable = REPO_TABLE) {
  const seed = readTable(SEED), repo = readTable(repoTable);
  const merge = (a, b, key) => { const m = new Map(); for (const r of [...a, ...b]) m.set(r[key], r); return [...m.values()]; };
  return { replace: merge(seed.replace, repo.replace, 'from'), readings: merge(seed.readings, repo.readings, 'term') };
}

function* walk(p) {
  const st = fs.statSync(p);
  if (st.isFile()) { yield p; return; }
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const q = path.join(p, e.name);
    if (e.isDirectory()) yield* walk(q);
    else if (TEXT_EXT.has(path.extname(e.name).toLowerCase())) yield q;
  }
}

export function check(paths, table = loadTable()) {
  const own = new Set([path.resolve(SEED), path.resolve(REPO_TABLE)]);
  const hits = [];
  for (const root of paths) for (const f of walk(root)) {
    if (own.has(path.resolve(f))) continue;
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const r of table.replace) if (r.from && line.includes(r.from) && !line.includes(r.to)) {
        hits.push({ file: f, line: i + 1, from: r.from, to: r.to, note: r.note || '' });
      }
    });
  }
  return hits;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'check') {
    if (!rest.length) { console.error('使い方: wording.mjs check <ファイルかフォルダ…>'); return 2; }
    const hits = check(rest);
    for (const h of hits) console.log(`${h.file}:${h.line}: 「${h.from}」→「${h.to}」${h.note ? `（${h.note}）` : ''}`);
    console.log(hits.length ? `\n${hits.length} 件。図の中の文字は作図のコードを直して図を作り直す` : '✓ 表の左の語は残っていない');
    return hits.length ? 1 : 0;
  }
  if (cmd === 'add') {
    const ni = rest.indexOf('--note');
    const note = ni >= 0 ? rest.splice(ni, 2)[1] : undefined;
    const [from, to] = rest;
    if (!from || !to) { console.error('使い方: wording.mjs add <使わない語> <使う語> [--note 条件]'); return 2; }
    const t = fs.existsSync(REPO_TABLE) ? JSON.parse(fs.readFileSync(REPO_TABLE, 'utf8'))
      : { _comment: 'このリポジトリの言い換え表（tazuna-wording）。言葉の指摘を受けたら 1 行足す。種の表と同じ from はこちらが勝つ', replace: [], readings: [] };
    t.replace = (t.replace || []).filter((r) => r.from !== from);
    t.replace.push(note ? { from, to, note } : { from, to });
    fs.mkdirSync(path.dirname(REPO_TABLE), { recursive: true });
    fs.writeFileSync(REPO_TABLE, JSON.stringify(t, null, 2) + '\n');
    console.log(`✓ ${path.relative(process.cwd(), REPO_TABLE)} に「${from}」→「${to}」を足した`);
    return 0;
  }
  if (cmd === 'list') {
    const t = loadTable();
    for (const r of t.replace) console.log(`${r.from}\t→ ${r.to}${r.note ? `\t（${r.note}）` : ''}`);
    for (const r of t.readings) console.log(`読み: ${r.term}\t${r.read}`);
    return 0;
  }
  if (cmd === 'readings') { console.log(JSON.stringify(loadTable().readings, null, 2)); return 0; }
  console.error('使い方: wording.mjs check|add|list|readings');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
