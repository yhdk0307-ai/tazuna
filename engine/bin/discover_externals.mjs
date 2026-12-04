#!/usr/bin/env node
// discover_externals.mjs — 外部サービスとの関係の候補を、証拠つきで挙げる（GRAPH_CONTRACT.md §36）
//
// 使い方:
//   node bin/discover_externals.mjs <root> [--rules <rules.json>] [--json] [--all]
//
// 既に rules がある既存プロジェクト向けの入口。新規プロジェクトは bootstrap.mjs の
// EXTERNALS ステージが同じエンジンを呼ぶので、そちらを使えばよい。
//
// **確定はしない。** 出すのは候補と証拠（ファイル・行番号・原文の断片）だけで、
// どれを採るかは人が決める。--json で機械可読な報告を出し、面談や別のツールへ渡せる。

import { readFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { globMatch, parseIgnoreFile, isExcluded, isAlwaysSkipped } from './lib/glob.mjs';
import { discoverExternals, EVIDENCE_WEIGHT } from './lib/externals_discovery.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const a = { root: '.', rules: null, json: false, all: false };
  const rest = [];
  for (let i = 2; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--rules') a.rules = argv[++i];
    else if (v === '--json') a.json = true;
    else if (v === '--all') a.all = true;
    else rest.push(v);
  }
  if (rest[0]) a.root = rest[0];
  return a;
}

function makeSkip(root, exclude) {
  const ignores = [];
  for (const f of ['.gitignore', '.ignore']) {
    const p = join(root, f);
    if (existsSync(p)) { try { ignores.push(...parseIgnoreFile(readFileSync(p, 'utf8'))); } catch { /* 読めなければ無視 */ } }
  }
  return (name, rel, isDir) => isAlwaysSkipped(name)
    || exclude.some(p => globMatch(p, rel, isDir)) || isExcluded(rel, isDir, ignores);
}

const KIND_LABEL = {
  'ci-secret': 'CI の secrets',
  'ci-action': 'CI の action',
  'config-url': '設定・スクリプト中の URL',
  'manifest-dep': '依存マニフェスト',
  'doc-url': '文書中の URL',
  'prose-name': '名前の言及のみ',
};
const REL_LABEL = {
  publishes: '成果物が出ていく',
  depends: '動作に必要',
  hostedOn: '実行基盤に載っている',
  sellsOn: 'そこで売っている',
  cites: '引用・ただの参照',
};

function main() {
  const args = parseArgs(process.argv);
  const root = resolve(args.root);
  const catalog = JSON.parse(readFileSync(join(HERE, 'rules', 'service_catalog.json'), 'utf8'));

  let rules = {};
  if (args.rules && existsSync(args.rules)) rules = JSON.parse(readFileSync(args.rules, 'utf8'));
  const exclude = Array.isArray(rules.exclude) ? rules.exclude : [];
  const knownOrigins = Object.values(rules.externals || {}).map(v => v && v.baseUrl).filter(Boolean);

  const { candidates, stats } = discoverExternals({
    root, skip: makeSkip(root, exclude), catalog, knownOrigins,
  });

  if (args.json) { console.log(JSON.stringify({ candidates, stats }, null, 2)); return; }

  // 既定は「確度 高」＋「カタログで正体の分かっている相手」だけ。実測で候補は 290 件あり、
  // その大半は記事本文から引いた一度きりのニュースサイトだった。面談に 290 件を出したら
  // 人は読まない——読まれない一覧は、無いのと同じ。全部見るときは --all。
  const shown = args.all ? candidates : candidates.filter(c => c.confidence === 'high' || c.inCatalog);
  console.log(`走査 ${stats.filesScanned} ファイル / URL ${stats.urlsSeen} 件`);
  console.log(`  除外したノイズ ${stats.ignoredHostHits} 件（xmlns・フィクスチャ等）`
    + ` / モデル化済みの配信先 ${stats.knownOriginHits} 件 / ロックファイル ${stats.lockfileUrls} 件`);
  console.log(`候補 ${candidates.length} 件（表示 ${shown.length} 件）\n`);

  for (const grp of ['high', 'medium', 'low']) {
    const g = shown.filter(c => c.confidence === grp);
    if (!g.length) continue;
    const head = { high: '確度 高（機械可読な証拠あり）', medium: '確度 中（URL はあるが引用かもしれない）', low: '確度 低（名前の言及だけ・要確認）' }[grp];
    console.log(`── ${head} ── ${g.length} 件`);
    for (const c of g) {
      console.log(`  ${c.name}  [${c.key}]  → 提案: ${c.suggestedRel}（${REL_LABEL[c.suggestedRel]}）`);
      if (c.hosts.length) console.log(`      ホスト: ${c.hosts.join(', ')}`);
      for (const e of c.evidence.slice(0, 3)) {
        console.log(`      ${KIND_LABEL[e.kind] || e.kind}: ${e.file}:${e.line}  ${e.text.slice(0, 70)}`);
      }
      if (c.evidenceCount > 3) console.log(`      …他 ${c.evidenceCount - 3} 件の証拠`);
    }
    console.log('');
  }
  console.log('※ これは候補であって確定ではない。採否と関係の種類は人が決める（--json で機械可読な報告）。');
}

main();
