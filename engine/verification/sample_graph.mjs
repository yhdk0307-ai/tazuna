#!/usr/bin/env node
// sample_graph.mjs — 架空のリポジトリ（fixtures/sample_repo/）から見本の構造図 fixtures/sample_graph.json を作る。
//
// 使い方（エンジンのフォルダから）:
//   node verification/sample_graph.mjs           # 作り直して書く
//   node verification/sample_graph.mjs --check   # 書かずに、コミット済みのものと一致するかだけ見る（違えば exit 1）
//
// 中でしていることは次の 1 行と同じ（rules と overlay も fixtures/ にある）:
//   node bin/extract.mjs verification/fixtures/sample_repo \
//     --rules verification/fixtures/sample_repo_rules.json \
//     --overlay verification/fixtures/sample_repo_overlay.json \
//     --out verification/fixtures/sample_graph.json
//
// なぜあるか: verify.mjs の「抽出した図」を相手にする検査（ドラッグの昇格・枠・層帯・吹き出し・手直し…）は、
// 以前は特定の実リポジトリの図でしか回っていなかった。道具の検査が道具の外のデータに依存しないよう、
// 同じ形（スコープの入れ子・層・配信表・外部・説明・内訳・大きいファイル・バイナリ）を持つ架空の
// リポジトリを置き、そこから抽出した図で同じ性質を確かめる。抽出は決定的なので、コミット済みの図が
// 「いま抽出し直した図」と 1 バイトも違わないことも検査の 1 つにしている（sampleGraphIsFresh）。
//
// 依存ゼロ（Node 標準のみ）。

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ENGINE_DIR = join(HERE, '..');
export const FIXTURES = join(HERE, 'fixtures');
export const SAMPLE_REPO = join(FIXTURES, 'sample_repo');
export const SAMPLE_RULES = join(FIXTURES, 'sample_repo_rules.json');
export const SAMPLE_OVERLAY = join(FIXTURES, 'sample_repo_overlay.json');
export const SAMPLE_GRAPH = join(FIXTURES, 'sample_graph.json');

// いま抽出し直した図（文字列）。--out の置き場所だけは一時フォルダなので、project.rebuild.out を
// 本来の置き場所（sample_repo から見た ../sample_graph.json）に戻してから返す。
export function freshSampleGraph() {
  const tmp = mkdtempSync(join(tmpdir(), 'sample-graph-'));
  try {
    const out = join(tmp, 'sample_graph.json');
    const r = spawnSync(process.execPath, [join(ENGINE_DIR, 'bin/extract.mjs'), SAMPLE_REPO,
      '--rules', SAMPLE_RULES, '--overlay', SAMPLE_OVERLAY, '--out', out], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`extract failed (${r.status}): ${r.stderr.slice(0, 400)}`);
    const doc = JSON.parse(readFileSync(out, 'utf8'));
    if (doc.project?.rebuild) doc.project.rebuild.out = '../sample_graph.json';
    return JSON.stringify(doc, null, 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function sampleGraphIsFresh() {
  let committed = null;
  try { committed = readFileSync(SAMPLE_GRAPH, 'utf8'); } catch { return { fresh: false, reason: 'missing' }; }
  const fresh = freshSampleGraph();
  if (fresh === committed) return { fresh: true };
  let line = 0;
  const a = fresh.split('\n'), b = committed.split('\n');
  while (line < a.length && a[line] === b[line]) line++;
  return { fresh: false, reason: `first difference at line ${line + 1}`, got: (a[line] || '').trim().slice(0, 120), committed: (b[line] || '').trim().slice(0, 120) };
}

// 図が無ければ作る（配った先で fixtures/sample_graph.json を同梱しない場合に備える）。
export function ensureSampleGraph() {
  try { readFileSync(SAMPLE_GRAPH); return false; } catch { /* 無いので作る */ }
  writeFileSync(SAMPLE_GRAPH, freshSampleGraph());
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--check')) {
    const r = sampleGraphIsFresh();
    console.log(r.fresh ? 'sample_graph.json is up to date' : `sample_graph.json is stale: ${JSON.stringify(r)}`);
    process.exit(r.fresh ? 0 : 1);
  }
  writeFileSync(SAMPLE_GRAPH, freshSampleGraph());
  console.log(`wrote ${SAMPLE_GRAPH}`);
}
