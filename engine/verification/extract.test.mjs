#!/usr/bin/env node
// extract.test.mjs — Node-only regression test for bin/extract.mjs (G3 repository graph extractor).
//
// 使い方: cd tools/tazuna/engine && node verification/extract.test.mjs
// 依存ゼロ（node:fs / node:path / node:child_process / node:os のみ）。

import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = join(HERE, '..');
const EXTRACT = join(ENGINE_DIR, 'bin', 'extract.mjs');

// 作業場所: 環境変数 DE_SCRATCHPAD があればそこ、無ければ OS の一時フォルダ（どの PC でもそのまま動く）。
const SCRATCHPAD = process.env.DE_SCRATCHPAD && existsSync(process.env.DE_SCRATCHPAD) ? process.env.DE_SCRATCHPAD : tmpdir();
const FIXTURE = join(SCRATCHPAD, 'extract_fixture');

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// ────────────────────────────── build fixture repo ──────────────────────────────

rmSync(FIXTURE, { recursive: true, force: true });
mkdirSync(join(FIXTURE, 'src'), { recursive: true });
mkdirSync(join(FIXTURE, 'ignored_dir'), { recursive: true });

writeFileSync(join(FIXTURE, '.gitignore'), 'ignored_dir/\n');

// JS import missing its extension — exercises resolveJsSpecifier's extension inference.
writeFileSync(join(FIXTURE, 'src', 'index.js'), "import { helper } from './helper';\nexport default helper;\n");
writeFileSync(join(FIXTURE, 'src', 'helper.js'), 'export function helper() { return 1; }\n');

// Markdown with one resolvable relative link and one intentionally-broken image link
// (must be dropped silently, never crash the extractor).
writeFileSync(
  join(FIXTURE, 'README.md'),
  '# Fixture\n\nSee the [helper](src/helper.js) module.\n\n![missing](assets/missing.png)\n',
);

// Excluded via rules.exclude (root-level exact-name pattern).
writeFileSync(join(FIXTURE, 'ignored.txt'), 'should never appear as a node\n');
// Excluded via .gitignore (directory rule).
writeFileSync(join(FIXTURE, 'ignored_dir', 'junk.js'), '// should never be walked\n');

// Source file for the custom relation below (mimics a publish workflow's "SRC|DEST" map lines).
writeFileSync(join(FIXTURE, 'map.txt'), 'src|external:target\n# a comment line, not matched\n');

// ── G11 / GRAPH_CONTRACT.md §9.2: description harvesting fixtures (one file per rule) ──
mkdirSync(join(FIXTURE, 'desc', 'sub'), { recursive: true });
mkdirSync(join(FIXTURE, 'desc', 'nodoc'), { recursive: true });
// フォルダ: 直下 README.md の最初の段落 1 文（見出し・バッジ画像は段落ではない）
writeFileSync(join(FIXTURE, 'desc', 'README.md'),
  '# Desc fixtures\n\n![badge](https://img.example/b.svg)\n\n説明の取得規則を並べた置き場。2 文目は捨てられる。\n\n次の段落は無視。\n');
// フォルダ: README が無ければ直下 CLAUDE.md
writeFileSync(join(FIXTURE, 'desc', 'sub', 'CLAUDE.md'), '# Sub\n\nCLAUDE.md から拾う階層。\n');
// .md: YAML frontmatter の description が最優先
writeFileSync(join(FIXTURE, 'desc', 'front.md'), '---\ntitle: Front\ndescription: フロントマターの説明\n---\n\n# 見出し\n\n本文は使わない。\n');
// .md: frontmatter が無ければ最初の見出しの後の 1 文
writeFileSync(join(FIXTURE, 'desc', 'heading.md'), '# タイトル\n\n見出しの後の最初の文。二番目の文は捨てる。\n');
// .md: 見出しが無ければ説明を作らない
writeFileSync(join(FIXTURE, 'desc', 'nodesc.md'), 'ただの本文。見出しが無い。\n');
// .md: 複数行の段落は 1 行へ潰す。markdown マーカー（#, >, *, `, リンク）は落とす
writeFileSync(join(FIXTURE, 'desc', 'marks.md'),
  '# H\n\n> **強調**と`コード`と[リンク](./front.md)を\n> 含む段落が\n> 3 行に分かれている。\n');
// .md: 120 字上限（語/文の切れ目で切って … を付ける）
writeFileSync(join(FIXTURE, 'desc', 'long.md'), '# Long\n\n' + ('long words about the extractor '.repeat(12)) + 'end\n');
// .mjs: 先頭ブロックコメントの @file
writeFileSync(join(FIXTURE, 'desc', 'tagged.mjs'), '/**\n * @file タグ付きの説明。\n * その他の行。\n */\nexport const a = 1;\n');
// .js: shebang + // 連続行（@file 無し → 最初の非空行）
writeFileSync(join(FIXTURE, 'desc', 'plain.js'), '#!/usr/bin/env node\n// eslint-disable-next-line\n// plain.js — コメント 1 行目が説明になる\n// 2 行目は使わない\nconst a = 1;\n');
// .py: モジュール docstring の 1 行目（coding コメントは飛ばす）
writeFileSync(join(FIXTURE, 'desc', 'mod.py'), '# -*- coding: utf-8 -*-\n"""mod.py — docstring の 1 行目。\n\n続きは使わない。\n"""\nX = 1\n');
// §41 .py: **折り返された** docstring は行で切らず、繋いでから最初の 1 文を取る
// （実測の回帰: `…with the mirror images the` のように改行位置で文が切れていた）
writeFileSync(join(FIXTURE, 'desc', 'wrapped.py'),
  '"""Influence matrices built on the Newman kernel, with the mirror images the\n'
  + '2002 code uses: port and starboard. Second sentence is dropped.\n"""\nY = 2\n');
// §41 .py: 見出し行のあとに本文が続く書き方では繋がない（繋ぐと別物の一文になる）
writeFileSync(join(FIXTURE, 'desc', 'heading_body.py'),
  '"""短い見出しの行\n実測ではここが繋がって一続きの別物になっていた。長さで折り返しと見分ける。\n"""\nZ = 3\n');
// §41 .py: 括弧の直後のイニシャルで文を切らない（`(H. Iwashita` で切れていた）
writeFileSync(join(FIXTURE, 'desc', 'initial.py'),
  '"""Green-function method for a ship advancing in waves, ported from GFMS.F (H. Iwashita, 1999) for this repo.\n"""\nW = 4\n');
// §41 内訳（composition）: CSV は列名と行数、JSON は構造、フォルダは直下の内訳
mkdirSync(join(FIXTURE, 'comp', 'sub'), { recursive: true });
writeFileSync(join(FIXTURE, 'comp', 'table.csv'), 'model,fn,omega,tau,method,a33,b33\nW1,0.2,1.0,0.3,psm,1,2\nW2,0.3,1.2,0.4,scm,3,4\n');
writeFileSync(join(FIXTURE, 'comp', 'numeric.csv'), '1,2,3\n4,5,6\n');
writeFileSync(join(FIXTURE, 'comp', 'quoted.csv'), 'a,"b,with,commas",c\n1,2,3\n');
writeFileSync(join(FIXTURE, 'comp', 'obj.json'), JSON.stringify({ omega: 1, lam: 2, far: 3 }));
writeFileSync(join(FIXTURE, 'comp', 'arr.json'), JSON.stringify([{ id: 1, x: 2 }, { id: 2, x: 3 }]));
writeFileSync(join(FIXTURE, 'comp', 'desc.json'), JSON.stringify({ description: '説明キーが優先', other: 1 }));
writeFileSync(join(FIXTURE, 'comp', 'sub', 'a.py'), 'A = 1\n');
// .json: top-level description
writeFileSync(join(FIXTURE, 'desc', 'pkg.json'), JSON.stringify({ name: 'fx', description: 'JSON の description キー', version: '1.0.0' }, null, 1));
// .yml: 先頭の # コメント行（飾りだけの # 行は飛ばす）
writeFileSync(join(FIXTURE, 'desc', 'conf.yml'), '# ---\n# YAML 先頭コメントの説明\nkey: value\n# 後ろのコメントは使わない\n');
// 対象外の拡張子 → 説明を作らない
writeFileSync(join(FIXTURE, 'desc', 'nodoc', 'note.txt'), 'plain text, no description rule\n');

// ── G14-B / GRAPH_CONTRACT.md §12.5: "open" fixtures (sourceRoot / preview / hrefs / externals) ──
mkdirSync(join(FIXTURE, 'open', 'nested'), { recursive: true });
// UTF-8 boundary fixture: "abc" (3 ASCII bytes) + 3 CJK chars (3 bytes each) = 12 bytes total.
// maxBytes:5 cuts inside the first CJK char's 3-byte sequence (2 of its 3 bytes fit) — the
// truncated char must be dropped whole, never emitted as a partial/garbled character.
writeFileSync(join(FIXTURE, 'open', 'mb.md'), Buffer.from('abc日本語', 'utf8'));
// control-char stripping fixture (no NUL byte — NUL alone would trip the binary sniff below,
// which is tested separately so the two behaviours don't get conflated).
writeFileSync(join(FIXTURE, 'open', 'ctrl.md'), 'a\x01b\tc\nd\x7fe');
// binary-looking (NUL in the first 1KB) with an extension NOT on the binary-ext skip list —
// exercises the NUL-sniff path specifically, independent of the extension-based skip below.
writeFileSync(join(FIXTURE, 'open', 'nulbyte.weird'), Buffer.from([0x61, 0x00, 0x62]));
// extension-based binary skip: plain text content, but a binary-listed extension (.png) — must
// be skipped even though it contains no NUL byte at all.
writeFileSync(join(FIXTURE, 'open', 'fake.png'), 'not actually binary, just an extension on the skip list\n');
// rules.preview.match filtering: only open/**/*.md is covered by the fixture rules below, so a
// .js file sitting right next to the covered .md files must get no preview.
writeFileSync(join(FIXTURE, 'open', 'excluded.js'), 'export const x = 1; // would be visible if this were previewed\n');
// hrefs ${path} fixture: nested/deep.js exercises that ${path} keeps the subdirectory (unlike
// ${name}, which is just the basename).
writeFileSync(join(FIXTURE, 'open', 'nested', 'deep.js'), 'export const y = 2;\n');
// hrefs first-match-wins fixture: two rules below match this path; the first-LISTED one must win.
writeFileSync(join(FIXTURE, 'open', 'firstmatch.html'), '<html></html>\n');

const rulesPath = join(FIXTURE, 'fixture_rules.json');
writeFileSync(
  rulesPath,
  JSON.stringify(
    {
      exclude: ['ignored.txt'],
      // Two overlapping rules deliberately: a tag-only rule ("src/**", no type/icon) and a
      // type-assigning rule ("src/index.js", tags too) both match src/index.js, exercising the
      // GRAPH_CONTRACT.md §7.5 "roles[].tags -> node.tags union" requirement (union across BOTH
      // matching rules, while type/icon still come from the first rule that sets them).
      roles: [
        { match: 'src/**', tags: ['layer:DEV'] },
        { match: 'src/index.js', type: 'entry', icon: 'star', tags: ['main'] },
      ],
      relations: [
        {
          rel: 'custom',
          match: 'map.txt',
          pattern: '^(\\S+)\\|(\\S+)$',
          from: '$1',
          to: '$2',
        },
      ],
    },
    null,
    1,
  ),
);

// ────────────────────────────── run the extractor (twice, for determinism) ──────────────────────────────

// Written OUTSIDE the fixture root — otherwise the first run's output file would
// itself become a walked node in the second run, breaking determinism.
const out1 = join(SCRATCHPAD, 'extract_fixture_out1.json');
const out2 = join(SCRATCHPAD, 'extract_fixture_out2.json');

function run(outPath) {
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', rulesPath, '--out', outPath], { stdio: ['ignore', 'ignore', 'pipe'] });
}

let runError = null;
try {
  run(out1);
  run(out2);
} catch (e) {
  runError = e;
}
ok('extractor runs twice without error', !runError, runError ? String(runError.message).slice(0, 300) : '');

if (runError) {
  finish();
}

const raw1 = readFileSync(out1, 'utf8');
const raw2 = readFileSync(out2, 'utf8');
const data = JSON.parse(raw1);

ok('output has project/graph/diagrams', !!(data.project && data.graph && Array.isArray(data.diagrams)));

const nodesById = new Map(data.graph.nodes.map((n) => [n.id, n]));
const nodeById = (id) => nodesById.get(id);

// ── contains edges match the tree (every non-root node has exactly one contains edge
//    from its declared parent) ──
{
  const containsEdges = data.graph.edges.filter((e) => e.rel === 'contains');
  const byTo = new Map(containsEdges.map((e) => [e.to, e]));
  let allMatch = true;
  let checked = 0;
  for (const n of data.graph.nodes) {
    if (n.id === '.') continue; // root has no parent
    if (n.type === 'external') continue; // not part of the directory tree
    checked++;
    const edge = byTo.get(n.id);
    if (!edge || edge.from !== n.parent) { allMatch = false; break; }
  }
  ok('contains edges match the directory tree', allMatch && checked >= 5, `checked=${checked}`);
}

// ── imports edge resolves a relative import missing its extension ──
{
  const e = data.graph.edges.find((edge) => edge.rel === 'imports' && edge.from === 'src/index.js' && edge.to === 'src/helper.js');
  ok('imports edge resolves relative import via extension inference', !!e, JSON.stringify(e));
}

// ── links edge from markdown, resolvable target only ──
{
  const e = data.graph.edges.find((edge) => edge.rel === 'links' && edge.from === 'README.md' && edge.to === 'src/helper.js');
  ok('links edge extracted from markdown relative link', !!e, JSON.stringify(e));
  const broken = data.graph.edges.find((edge) => edge.rel === 'links' && edge.from === 'README.md' && edge.to.includes('missing'));
  ok('unresolved md image link is dropped, not crashed', !broken);
}

// ── ignored files (rules.exclude + .gitignore) are absent ──
{
  const hasIgnoredTxt = !!nodeById('ignored.txt');
  const hasIgnoredDir = data.graph.nodes.some((n) => n.props?.path?.startsWith('ignored_dir'));
  ok('rules.exclude-ignored file is absent', !hasIgnoredTxt);
  ok('.gitignore-ignored directory is absent', !hasIgnoredDir);
}

// ── §27 (GRAPH_CONTRACT.md) / NEXT.md 項目5-B: project.coverage — 走査・表示・除外の件数 ──
{
  ok('coverage: project.coverage.filesShown + filesExcluded === filesScanned',
    data.project.coverage
    && data.project.coverage.filesShown + data.project.coverage.filesExcluded === data.project.coverage.filesScanned,
    JSON.stringify(data.project.coverage));
  // fixture: ignored.txt (rules.exclude, 1 file) + ignored_dir/junk.js (.gitignore, 1 file) = 2 excluded.
  ok('coverage: the fixture\'s 2 known exclusions (rules.exclude "ignored.txt" + .gitignore "ignored_dir/") are both counted, one file each',
    data.project.coverage.filesExcluded >= 2
    && data.project.coverage.excludedByRule.some((r) => r.pattern === 'ignored.txt' && r.count === 1)
    && data.project.coverage.excludedByRule.some((r) => r.pattern === 'ignored_dir/' && r.count === 1),
    JSON.stringify(data.project.coverage.excludedByRule));
  // §13 と同じ理由: 個々の除外ファイル名を持たせない（件数とパターン名だけ）。
  const leaks = data.project.coverage.excludedByRule.filter((r) => Object.keys(r).some((k) => k !== 'pattern' && k !== 'count'));
  ok('coverage: excludedByRule entries carry ONLY {pattern,count} — no per-file name ever leaks in',
    leaks.length === 0, JSON.stringify(leaks));
  // tie-break は bin/extract.mjs 側が localeCompare で決めている（人が読む一覧として自然な順のため）。
  // 単純なコードポイント比較（'.' < '_'）とは順序が変わりうるので、テスト側も localeCompare で揃える
  // （実測: このfixtureでは "ignored_dir/" が "ignored.txt" より先に来た — 判断: 実装のバグではなく、
  // このテストの前提（コードポイント順）が localeCompare の挙動と違っていただけ）。
  ok('coverage: excludedByRule is sorted by count desc (ties by pattern via localeCompare) — deterministic, does not reorder on re-extraction',
    data.project.coverage.excludedByRule.every((r, i, arr) => i === 0
      || arr[i - 1].count > r.count || (arr[i - 1].count === r.count && arr[i - 1].pattern.localeCompare(r.pattern) <= 0)),
    JSON.stringify(data.project.coverage.excludedByRule));

  // console.error のサマリにも同じ内訳が出る（NEXT.md 項目5-B③「抽出器のコンソール出力にも」）。
  // execFileSync の戻り値は stdout だけ（stderr は成功時も返らない）なので spawnSync で直接読む。
  const covRun = spawnSync(process.execPath, [EXTRACT, FIXTURE, '--rules', rulesPath, '--out', join(SCRATCHPAD, 'extract_cov_console.json')], { encoding: 'utf8' });
  const covOut = covRun.stderr || '';
  ok('coverage: console summary states "<shown>/<scanned> files shown (excluded <N>)" — not just "N nodes, M edges"',
    new RegExp(`coverage: ${data.project.coverage.filesShown}/${data.project.coverage.filesScanned} files shown \\(excluded ${data.project.coverage.filesExcluded}\\)`).test(covOut),
    covOut.split('\n').find((l) => l.includes('coverage:')) || '(no coverage line)');
}

// ── custom relation produces an edge + synthesized external node ──
{
  const e = data.graph.edges.find((edge) => edge.rel === 'custom');
  ok('custom relation edge is present', !!e, JSON.stringify(e));
  const ext = e && nodeById(e.to);
  ok(
    'custom relation resolves "to" as a synthesized external node',
    !!ext && ext.type === 'external' && ext.name === 'target' && ext.props?.external === 'external',
    JSON.stringify(ext),
  );
  ok('custom relation resolves "from" to the real src/ folder node', !!e && e.from === 'src');
}

// ── no node/edge id ever contains ':' (GRAPH_CONTRACT.md §1 — collides with the edge-endpoint
//    'nodeId:portId' syntax that resolveEndpoint()/renderers split on) ──
{
  const badNodes = data.graph.nodes.filter((n) => String(n.id).includes(':'));
  const badEdges = data.graph.edges.filter((e) => String(e.id).includes(':') || String(e.from).includes(':') || String(e.to).includes(':'));
  ok('no graph node/edge id (or edge endpoint) contains \':\'', badNodes.length === 0 && badEdges.length === 0,
    JSON.stringify({ badNodes: badNodes.map((n) => n.id), badEdges: badEdges.map((e) => e.id) }));
}

// ── ids are deterministic across two independent runs ──
ok('output is byte-identical across two runs (deterministic ids)', raw1 === raw2);

// ── every edge endpoint exists in nodes ──
{
  let dangling = 0;
  for (const e of data.graph.edges) {
    if (!nodesById.has(e.from)) dangling++;
    if (!nodesById.has(e.to)) dangling++;
  }
  ok('every edge endpoint exists in graph.nodes', dangling === 0, `dangling=${dangling}`);
}

// ── every view validates against the diagram schema's required shape ──
{
  const bad = data.diagrams.filter(
    (v) => !v.meta || typeof v.meta.id !== 'string' || !Array.isArray(v.layers) || !Array.isArray(v.nodes) || !Array.isArray(v.edges) || !Array.isArray(v.groups),
  );
  ok('every view has meta.id + layers + nodes + edges + groups', bad.length === 0, JSON.stringify(bad.map((v) => v.meta)));
  ok('at least the "dir" and "imports" default views are present', data.diagrams.some((v) => v.meta.id === 'dir') && data.diagrams.some((v) => v.meta.id === 'imports'));
  ok('a view exists for the custom relation ("custom")', data.diagrams.some((v) => v.meta.id === 'custom'));
}

// ── CLI guard (2026-09-14): --help prints usage (exit 0); a nonexistent / non-directory root fails
//    with exit 1 and writes nothing. Before the guard, `extract.mjs --help` walked a nonexistent
//    "--help" dir and emitted a bogus (but schema-valid) "--help graph" with exit 0.
{
  const run = (argv) => {
    try { const stdout = execFileSync(process.execPath, [EXTRACT, ...argv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return { code: 0, stdout, stderr: '' }; }
    catch (e) { return { code: e.status, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') }; }
  };
  const help = run(['--help']);
  ok('cli: --help prints usage with exit 0 and does NOT emit a graph', help.code === 0 && /Usage:/.test(help.stdout) && !/"graph"/.test(help.stdout), `code=${help.code}`);
  const nxOut = join(SCRATCHPAD, 'extract_nx_out.json');
  rmSync(nxOut, { force: true });
  const nx = run([join(SCRATCHPAD, 'extract_does_not_exist_dir'), '--out', nxOut]);
  ok('cli: nonexistent rootDir exits 1 with an error and writes no output file', nx.code === 1 && /not a directory/.test(nx.stderr) && !existsSync(nxOut), `code=${nx.code} stderr=${nx.stderr.slice(0, 80)}`);
  const fileRoot = run([join(FIXTURE, 'src', 'index.js')]);
  ok('cli: a file (non-directory) rootDir exits 1', fileRoot.code === 1 && /not a directory/.test(fileRoot.stderr), `code=${fileRoot.code}`);
}

// ── roles[].tags -> node.tags union (GRAPH_CONTRACT.md §7.5) ──
// src/index.js matches BOTH fixture_rules.json roles: the tag-only "src/**" (tags:['layer:DEV'])
// and the type-assigning "src/index.js" (type:'entry', tags:['main']). Both rules' tags must be
// present (union), while type/icon come from the first rule that actually sets them.
{
  const idx = nodeById('src/index.js');
  ok('roles[].tags: node carries the union of every matching rule\'s tags', !!idx && Array.isArray(idx.tags) && idx.tags.includes('layer:DEV') && idx.tags.includes('main') && idx.tags.length === 2, JSON.stringify(idx?.tags));
  ok('roles[].tags: type/icon still come from the (first) type-assigning rule', idx?.type === 'entry' && idx?.icon === 'star');
  const srcFolder = nodeById('src');
  ok('roles[].tags: a tag-only rule (no type/icon) still tags the folder it matches', !!srcFolder && Array.isArray(srcFolder.tags) && srcFolder.tags.includes('layer:DEV') && srcFolder.type === 'folder', JSON.stringify({ tags: srcFolder?.tags, type: srcFolder?.type }));
}

// ── default Directory view shape (GRAPH_CONTRACT.md §7.1 layout.node, §7.3 expanded) ──
{
  const dir = data.diagrams.find((v) => v.meta.id === 'dir');
  // §20: ビュー名は**常に英語**。可搬なツール本体（extract.mjs）が生む名前なので、
  // 配布先の言語に関係なく id・ファイル名と揃う英語で出す（説明文だけが rules.lang に従う）。
  ok('default Directory view: title is the English name "Directory" (§20 — names never localize)', dir?.meta.title === 'Directory', dir?.meta.title);
  ok('default Directory view: select.depth is 1', dir?.select?.depth === 1, JSON.stringify(dir?.select));
  ok('default Directory view: select.expanded is present and empty', Array.isArray(dir?.select?.expanded) && dir.select.expanded.length === 0);
  ok('default Directory view: select.rels is ["contains"]', Array.isArray(dir?.select?.rels) && dir.select.rels.length === 1 && dir.select.rels[0] === 'contains');
  ok('default Directory view: layout.node is the compact 170x50 default', dir?.layout?.node?.w === 170 && dir?.layout?.node?.h === 50, JSON.stringify(dir?.layout?.node));
  const imports = data.diagrams.find((v) => v.meta.id === 'imports');
  ok('Imports view also carries layout.node (170x50)', imports?.layout?.node?.w === 170 && imports?.layout?.node?.h === 50);
  const custom = data.diagrams.find((v) => v.meta.id === 'custom');
  ok('per-relation view also carries layout.node (170x50)', custom?.layout?.node?.w === 170 && custom?.layout?.node?.h === 50);
}

// ── default Nested view shape (GRAPH_CONTRACT.md §7.4 — FFBD/IBD 風の入れ子＋遅延ドリルダウン) ──
{
  const nested = data.diagrams.find((v) => v.meta.id === 'nested');
  const rootId = data.diagrams.find((v) => v.meta.id === 'dir')?.select?.roots?.[0];
  ok('default Nested view exists with the English title "Nested (drill-down)" (§20)', nested?.meta.title === 'Nested (drill-down)', JSON.stringify(nested?.meta));
  ok('default Nested view: select is roots[root] + depth 1 + mode "nested"',
    nested?.select?.mode === 'nested' && nested?.select?.depth === 1 && nested?.select?.roots?.length === 1 && nested.select.roots[0] === rootId,
    JSON.stringify(nested?.select));
  ok('default Nested view: select.rels covers contains + imports + links + every rules relation (deduped)',
    Array.isArray(nested?.select?.rels) && ['contains', 'imports', 'links', 'custom'].every((r) => nested.select.rels.includes(r))
      && new Set(nested.select.rels).size === nested.select.rels.length,
    JSON.stringify(nested?.select?.rels));
  ok('default Nested view: layout is algorithm "nested" + inner "layered" + LR + 170x50',
    nested?.layout?.algorithm === 'nested' && nested?.layout?.inner === 'layered' && nested?.layout?.direction === 'LR'
      && nested?.layout?.node?.w === 170 && nested?.layout?.node?.h === 50,
    JSON.stringify(nested?.layout));
}

// ── overlay merge (GRAPH_CONTRACT.md §7.5) ──
{
  const overlayPath = join(FIXTURE, 'fixture_overlay.json');
  writeFileSync(
    overlayPath,
    JSON.stringify(
      {
        project: { title: 'Overlay Title' }, // shallow-merge onto project (overlay wins per-key)
        nodes: [
          // shallow-merge onto an existing generated node: tags UNION, props shallow-merge,
          // other fields overlay-wins.
          { id: 'src', tags: ['overlay-tag'], props: { note: 'from overlay' } },
          // unknown id -> appended as a brand-new node.
          { id: '~ext/overlay-only', type: 'external', name: 'Overlay Only', props: { external: 'overlay' } },
        ],
        edges: [
          // existing generated edge id -> replaced wholesale (label added).
          { id: 'contains~.~src', rel: 'contains', from: '.', to: 'src', label: 'overlay-replaced' },
          // new id -> appended.
          { id: 'overlay~.~src', rel: 'overlay', from: '.', to: 'src' },
        ],
        diagrams: [
          // meta.id matches a generated view's id -> replaces that diagram wholesale.
          { meta: { id: 'dir', title: 'Overlay Directory Replaced' }, layers: [{ id: 'base' }], nodes: [], edges: [], groups: [] },
          // new meta.id -> appended.
          { meta: { id: 'overlay_view', title: 'Overlay View' }, layers: [{ id: 'base' }], nodes: [], edges: [], groups: [] },
        ],
      },
      null,
      1,
    ),
  );

  // §47 以後、--overlay と --out があると graph は project.rebuild に「自分を作った引数」を持つ。
  // 出力先を変えれば rebuild.out が変わるのは仕様なので、決定性は**同じ引数・同じ出力先**で 2 回流して見る。
  const outOverlay1 = join(SCRATCHPAD, 'extract_fixture_overlay_out1.json');
  let overlayRunError = null, rawO1 = null, rawO2 = null;
  try {
    const argsO = [EXTRACT, FIXTURE, '--rules', rulesPath, '--overlay', overlayPath, '--out', outOverlay1];
    execFileSync('node', argsO, { stdio: ['ignore', 'ignore', 'pipe'] });
    rawO1 = readFileSync(outOverlay1, 'utf8');
    execFileSync('node', argsO, { stdio: ['ignore', 'ignore', 'pipe'] });
    rawO2 = readFileSync(outOverlay1, 'utf8');
  } catch (e) { overlayRunError = e; }
  ok('overlay: extractor runs with --overlay without error', !overlayRunError, overlayRunError ? String(overlayRunError.message).slice(0, 300) : '');

  if (!overlayRunError) {
    ok('overlay: output is byte-identical across two runs (deterministic with overlay)', rawO1 === rawO2);
    const rb = JSON.parse(rawO1).project?.rebuild;
    ok('§47 overlay: graph records how to rebuild itself (extract/rules/overlay/out, root-relative, posix)',
      !!rb && /bin\/extract\.mjs$/.test(rb.extract) && !!rb.rules && !!rb.overlay && !!rb.out
      && ![rb.extract, rb.rules, rb.overlay, rb.out].some(x => x.includes('\\')), JSON.stringify(rb));

    const od = JSON.parse(rawO1);
    const onodesById = new Map(od.graph.nodes.map((n) => [n.id, n]));

    ok('overlay: project shallow-merges (title overridden, id/entry untouched)', od.project.title === 'Overlay Title' && !!od.project.id);

    const srcMerged = onodesById.get('src');
    ok('overlay: node shallow-merge unions tags with the generated node\'s own tags', !!srcMerged && srcMerged.tags.includes('layer:DEV') && srcMerged.tags.includes('overlay-tag'), JSON.stringify(srcMerged?.tags));
    ok('overlay: node shallow-merge merges props (keeps generated props + adds overlay props)', srcMerged?.props?.path === 'src' && srcMerged?.props?.note === 'from overlay', JSON.stringify(srcMerged?.props));

    const newNode = onodesById.get('~ext/overlay-only');
    ok('overlay: an id absent from the generated graph is appended as a new node', !!newNode && newNode.name === 'Overlay Only' && newNode.type === 'external');

    const replacedEdge = od.graph.edges.find((e) => e.id === 'contains~.~src');
    ok('overlay: edge with an existing id is replaced wholesale', replacedEdge?.label === 'overlay-replaced');
    const newEdge = od.graph.edges.find((e) => e.id === 'overlay~.~src');
    ok('overlay: edge with a new id is appended', !!newEdge && newEdge.rel === 'overlay');

    const dirIds = od.diagrams.filter((d) => d.meta.id === 'dir');
    ok('overlay: diagram with an existing meta.id replaces it (no duplicate, new content wins)', dirIds.length === 1 && dirIds[0].meta.title === 'Overlay Directory Replaced', JSON.stringify(dirIds.map((d) => d.meta.title)));
    ok('overlay: diagram with a new meta.id is appended', od.diagrams.some((d) => d.meta.id === 'overlay_view'));
    ok('overlay: non-overlaid generated diagrams are untouched', od.diagrams.some((d) => d.meta.id === 'imports'));
  }
}

// ── G11 / GRAPH_CONTRACT.md §9.2-§9.4: description harvesting（source 層・AI 不要・決定的） ──
{
  const desc = (id) => nodeById(id)?.props?.description;
  const src = (id) => nodeById(id)?.props?.descriptionSource;
  const basis = (id) => nodeById(id)?.props?.descriptionBasis;
  const hex8 = (v) => typeof v === 'string' && /^[0-9a-f]{8}$/.test(v);

  // 取得元ごとの規則
  ok('desc: folder takes its direct README.md first paragraph\'s first sentence (badges/headings skipped)',
    desc('desc') === '説明の取得規則を並べた置き場。' && src('desc') === 'source' && hex8(basis('desc')), JSON.stringify(nodeById('desc')?.props));
  ok('desc: folder falls back to its direct CLAUDE.md when there is no README.md',
    desc('desc/sub') === 'CLAUDE.md から拾う階層。' && src('desc/sub') === 'source', desc('desc/sub'));
  ok('desc: .md prefers the YAML frontmatter description:', desc('desc/front.md') === 'フロントマターの説明', desc('desc/front.md'));
  ok('desc: .md without frontmatter takes the first sentence after the first heading',
    desc('desc/heading.md') === '見出しの後の最初の文。', desc('desc/heading.md'));
  ok('desc: .mjs uses the @file content of the leading block comment', desc('desc/tagged.mjs') === 'タグ付きの説明。', desc('desc/tagged.mjs'));
  ok('desc: .js without @file uses the first meaningful line of the leading // run (shebang and eslint directives skipped)',
    desc('desc/plain.js') === 'plain.js — コメント 1 行目が説明になる', desc('desc/plain.js'));
  ok('desc: .py uses the module docstring first line (coding comment skipped)',
    desc('desc/mod.py') === 'mod.py — docstring の 1 行目。', desc('desc/mod.py'));
  // §41 折り返し・見出し・イニシャル
  ok('§41 desc: a WRAPPED docstring is joined before the first sentence is taken (the line break must not cut the sentence)',
    desc('desc/wrapped.py') === 'Influence matrices built on the Newman kernel, with the mirror images the 2002 code uses: port and starboard.',
    desc('desc/wrapped.py'));
  ok('§41 desc: a short heading line is NOT glued to the body that follows it (only wrapped lines are joined)',
    desc('desc/heading_body.py') === '短い見出しの行', desc('desc/heading_body.py'));
  ok('§41 desc: an initial right after an opening bracket does not end the sentence ("(H. Iwashita")',
    desc('desc/initial.py') === 'Green-function method for a ship advancing in waves, ported from GFMS.F (H. Iwashita, 1999) for this repo.',
    desc('desc/initial.py'));

  // §41 composition — 「説明」ではなく「数えたら分かること」。description とは別のキー
  {
    const comp = (p) => nodeById(p)?.props?.composition;
    ok('§41 comp: a CSV reports its columns and row count',
      comp('comp/table.csv') === '列 7: model, fn, omega, tau, method, a33 他 1 / 2 行', comp('comp/table.csv'));
    ok('§41 comp: a header-less (all numeric) CSV says so instead of inventing column names',
      comp('comp/numeric.csv') === '3 列 / 2 行（見出し行なし）', comp('comp/numeric.csv'));
    ok('§41 comp: quoted delimiters inside a field are not treated as separators',
      comp('comp/quoted.csv') === '列 3: a, b,with,commas, c / 1 行', comp('comp/quoted.csv'));
    ok('§41 comp: a JSON object reports its top-level keys', comp('comp/obj.json') === 'キー 3: omega, lam, far', comp('comp/obj.json'));
    ok('§41 comp: a JSON array reports its length and the keys of its elements',
      comp('comp/arr.json') === '2 件の配列（各要素のキー: id, x）', comp('comp/arr.json'));
    ok('§41 comp: a folder reports what is directly inside, counting sub-folders separately from extension-less files',
      comp('comp/sub') === '1 件（.py 1）' && /フォルダ 1/.test(comp('comp') || ''), JSON.stringify({ comp: comp('comp'), sub: comp('comp/sub') }));
    // ⚠ これが §41 の肝: 内訳は description を埋めない＝「誰も意図を書いていない」が隠れない
    ok('§41 comp: composition NEVER fills description — a file with only a composition still counts as undescribed',
      !('description' in (nodeById('comp/table.csv')?.props || {}))
      && !('description' in (nodeById('comp/obj.json')?.props || {}))
      && !!comp('comp/table.csv'),
      JSON.stringify(nodeById('comp/table.csv')?.props));
    ok('§41 comp: a JSON with a description key still gets both (the description wins its own field)',
      desc('comp/desc.json') === '説明キーが優先' && /other/.test(comp('comp/desc.json') || ''),
      JSON.stringify({ d: desc('comp/desc.json'), c: comp('comp/desc.json') }));
  }
  ok('desc: .json uses the top-level description key', desc('desc/pkg.json') === 'JSON の description キー', desc('desc/pkg.json'));
  ok('desc: .yml uses the first meaningful leading # comment line', desc('desc/conf.yml') === 'YAML 先頭コメントの説明', desc('desc/conf.yml'));

  // 正規化
  {
    const m = desc('desc/marks.md');
    ok('desc: normalisation collapses a multi-line paragraph into one line and strips markdown markers (>, **, `, links)',
      m === '強調とコードとリンクを 含む段落が 3 行に分かれている。', JSON.stringify(m));
    const l = desc('desc/long.md');
    ok('desc: normalisation clips at 120 chars on a word boundary and appends …',
      typeof l === 'string' && l.length <= 120 && l.endsWith('…') && !/\s…$/.test(l) && l.startsWith('long words'), JSON.stringify({ len: l?.length, l }));
  }

  // 見つからなければキー自体を作らない（§9.4）
  ok('desc: a .md with no frontmatter and no heading gets no description key',
    nodeById('desc/nodesc.md') && !('description' in (nodeById('desc/nodesc.md').props || {})), JSON.stringify(nodeById('desc/nodesc.md')?.props));
  ok('desc: an unhandled extension (.txt) and a folder with no README/CLAUDE get no description key',
    !('description' in (nodeById('desc/nodoc/note.txt')?.props || {})) && !('description' in (nodeById('desc/nodoc')?.props || {})));
  ok('desc: the generated graph never carries descriptionSource human/ai (§9.4 invariant)',
    data.graph.nodes.every((n) => !n.props || n.props.descriptionSource === undefined || n.props.descriptionSource === 'source'));

  // 決定的（2 回の実行で説明も basis も同一）: raw1 === raw2 は既に確認済みなので値でも明示する
  {
    const d2 = JSON.parse(raw2);
    const map2 = new Map(d2.graph.nodes.map((n) => [n.id, n.props?.description + '|' + n.props?.descriptionBasis]));
    const same = data.graph.nodes.every((n) => map2.get(n.id) === n.props?.description + '|' + n.props?.descriptionBasis);
    ok('desc: descriptions and basis hashes are identical across two runs (deterministic)', same);
  }

  // --no-descriptions
  {
    const outNo = join(SCRATCHPAD, 'extract_fixture_nodesc.json');
    execFileSync('node', [EXTRACT, FIXTURE, '--rules', rulesPath, '--no-descriptions', '--out', outNo], { stdio: ['ignore', 'ignore', 'pipe'] });
    const nd = JSON.parse(readFileSync(outNo, 'utf8'));
    const any = nd.graph.nodes.some((n) => n.props && (n.props.description || n.props.descriptionSource || n.props.descriptionBasis));
    ok('desc: --no-descriptions skips harvesting entirely (no description/source/basis keys anywhere)', !any);
  }

  // basis は取得元テキストが変われば変わる（＝鮮度判定の土台）
  {
    const before = basis('desc/heading.md');
    writeFileSync(join(FIXTURE, 'desc', 'heading.md'), '# タイトル\n\n見出しの後の最初の文を書き換えた。\n');
    const outChanged = join(SCRATCHPAD, 'extract_fixture_changed.json');
    execFileSync('node', [EXTRACT, FIXTURE, '--rules', rulesPath, '--out', outChanged], { stdio: ['ignore', 'ignore', 'pipe'] });
    const ch = JSON.parse(readFileSync(outChanged, 'utf8'));
    const n = ch.graph.nodes.find((x) => x.id === 'desc/heading.md');
    ok('desc: descriptionBasis changes when the harvested source text changes',
      hex8(before) && hex8(n?.props?.descriptionBasis) && n.props.descriptionBasis !== before
      && n.props.description === '見出しの後の最初の文を書き換えた。', JSON.stringify({ before, after: n?.props?.descriptionBasis }));
    writeFileSync(join(FIXTURE, 'desc', 'heading.md'), '# タイトル\n\n見出しの後の最初の文。二番目の文は捨てる。\n'); // 元へ戻す
  }

  // §9.3 鮮度: overlay の ai/human 説明の basis が現在と食い違えば descriptionStale:true（overlay は書き換えない）
  {
    const overlayPath = join(FIXTURE, 'desc_overlay.json');
    const overlayBody = {
      nodes: [
        { id: 'desc', props: { description: 'AI が書いた古い説明', descriptionSource: 'ai', descriptionBasis: 'deadbeef' } },
        { id: 'desc/sub', props: { description: 'AI が書いた最新の説明', descriptionSource: 'ai', descriptionBasis: basis('desc/sub') } },
        { id: 'desc/front.md', props: { description: '人が書いた説明' } },
      ],
    };
    writeFileSync(overlayPath, JSON.stringify(overlayBody, null, 1));
    const overlayRaw = readFileSync(overlayPath, 'utf8');
    const outStale = join(SCRATCHPAD, 'extract_fixture_stale.json');
    execFileSync('node', [EXTRACT, FIXTURE, '--rules', rulesPath, '--overlay', overlayPath, '--out', outStale], { stdio: ['ignore', 'ignore', 'pipe'] });
    const st = JSON.parse(readFileSync(outStale, 'utf8'));
    const byId = new Map(st.graph.nodes.map((n) => [n.id, n]));
    const stale = byId.get('desc')?.props, fresh = byId.get('desc/sub')?.props, human = byId.get('desc/front.md')?.props;
    ok('desc: an overlay ai description whose descriptionBasis no longer matches gets descriptionStale:true',
      stale?.description === 'AI が書いた古い説明' && stale?.descriptionSource === 'ai' && stale?.descriptionStale === true, JSON.stringify(stale));
    ok('desc: an overlay ai description whose descriptionBasis still matches is NOT flagged stale',
      fresh?.descriptionSource === 'ai' && fresh?.descriptionStale === undefined, JSON.stringify(fresh));
    ok('desc: an overlay description drops the generated source provenance (no "source" badge on a hand-written line)',
      human?.description === '人が書いた説明' && human?.descriptionSource === undefined && human?.descriptionBasis === undefined, JSON.stringify(human));
    ok('desc: the overlay file itself is never rewritten by the staleness pass', readFileSync(overlayPath, 'utf8') === overlayRaw);
  }
}

// ── G14-B / GRAPH_CONTRACT.md §12.5: "open" — sourceRoot / --preview / rules.preview / hrefs / externals ──
{
  // Reuses the "custom" relation from fixture_rules.json (map.txt: "src|external:target") so the
  // synthesized external node ~ext/external/target exists to exercise rules.externals against.
  const rulesOpenPath = join(FIXTURE, 'fixture_rules_open.json');
  writeFileSync(
    rulesOpenPath,
    JSON.stringify(
      {
        exclude: ['ignored.txt'],
        relations: [{ rel: 'custom', match: 'map.txt', pattern: '^(\\S+)\\|(\\S+)$', from: '$1', to: '$2' }],
        sourceRoot: '../',
        preview: { match: ['open/**/*.md'], maxBytes: 5 },
        hrefs: [
          { match: 'open/firstmatch.html', url: 'https://example.test/first/${name}' }, // more specific, listed first
          { match: 'open/*.html', url: 'https://example.test/second/${name}' },          // would also match — must lose
          { match: 'open/nested/*', url: 'https://example.test/src/${path}' },
        ],
        externals: { external: { baseUrl: 'https://example.test/ext/' } },
      },
      null,
      1,
    ),
  );

  const runOpen = (outPath, extraArgs = []) => {
    execFileSync('node', [EXTRACT, FIXTURE, '--rules', rulesOpenPath, '--out', outPath, ...extraArgs], { stdio: ['ignore', 'ignore', 'pipe'] });
    return JSON.parse(readFileSync(outPath, 'utf8'));
  };

  // ── sourceRoot passthrough (and its absence when the rules key is not set) ──
  {
    const withRoot = runOpen(join(SCRATCHPAD, 'extract_open_sourceroot.json'), ['--preview']);
    ok('sourceRoot: rules.sourceRoot is passed through as project.sourceRoot', withRoot.project.sourceRoot === '../', JSON.stringify(withRoot.project));
    // `data` (from the very first, plain fixture run at the top of this file) used a rules file
    // with no sourceRoot key at all — project.sourceRoot must be entirely absent, not null/''.
    ok('sourceRoot: absent from project when rules.sourceRoot is not set (existing outputs stay byte-identical)',
      !('sourceRoot' in data.project), JSON.stringify(data.project));
  }

  // ── --preview off by default, even with rules.preview configured (CLI flag is what turns it on) ──
  {
    const noFlag = runOpen(join(SCRATCHPAD, 'extract_open_nopreview.json')); // rulesOpenPath has rules.preview, but no --preview
    const mb = noFlag.graph.nodes.find((n) => n.id === 'open/mb.md');
    const anyPreview = noFlag.graph.nodes.some((n) => n.props && ('preview' in n.props || 'previewTruncated' in n.props));
    ok('preview: rules.preview alone (no --preview flag) emits no preview anywhere', !anyPreview && !!mb, JSON.stringify(mb?.props));
  }

  // ── --preview on: maxBytes cap, previewTruncated, UTF-8 boundary safety, control-char stripping,
  //    binary skip (NUL-sniff + extension list), and rules.preview.match filtering ──
  const withPreview = runOpen(join(SCRATCHPAD, 'extract_open_preview.json'), ['--preview']);
  const opById = new Map(withPreview.graph.nodes.map((n) => [n.id, n]));
  {
    const mb = opById.get('open/mb.md');
    ok('preview: UTF-8 boundary safety — a maxBytes cut mid multi-byte character drops that character whole (no U+FFFD, no garbled bytes)',
      mb?.props?.preview === 'abc' && mb.props.previewTruncated === true, JSON.stringify(mb?.props));

    const ctrl = opById.get('open/ctrl.md');
    ok('preview: control characters are stripped except \\n and \\t, within the maxBytes cap',
      ctrl?.props?.preview === 'ab\tc' && ctrl.props.previewTruncated === true, JSON.stringify(ctrl?.props));

    const nul = opById.get('open/nulbyte.weird');
    ok('preview: a NUL byte in the first 1KB is treated as binary and skipped, even with an unlisted extension',
      !!nul && !('preview' in (nul.props || {})) && !('previewTruncated' in (nul.props || {})), JSON.stringify(nul?.props));

    const fakePng = opById.get('open/fake.png');
    ok('preview: an extension on the binary skip list is skipped even with plain-text content (no NUL)',
      !!fakePng && !('preview' in (fakePng.props || {})), JSON.stringify(fakePng?.props));

    const excludedJs = opById.get('open/excluded.js');
    ok('preview: rules.preview.match restricts which files get a preview (a non-matching .js gets none)',
      !!excludedJs && !('preview' in (excludedJs.props || {})), JSON.stringify(excludedJs?.props));
  }

  // ── hrefs: externals -> external node href ──
  {
    // §16: 外部ノードは ~ext/<ns>（名前空間そのもの・配信先の root）と ~ext/<ns>/<rest>（個別の宛先）の
    // 2 階層になった。両方 href を持つ — 要約図には名前空間の箱が出るので、そこが開けないと
    // 「配信先が見えているのに行けない」になる。
    const exts = withPreview.graph.nodes.filter((n) => n.type === 'external');
    const leaf = exts.find((n) => n.id === '~ext/external/target');
    const ns = exts.find((n) => n.id === '~ext/external');
    ok('hrefs: rules.externals gives an ~ext/<ns>/<rest> node props.href = baseUrl + rest (no doubled slash), and the ~ext/<ns> namespace box itself opens the delivery root',
      leaf?.props?.href === 'https://example.test/ext/target'
      && ns?.props?.href === 'https://example.test/ext/'
      && leaf?.parent === '~ext/external',
      JSON.stringify({ leaf, ns }));
  }

  // ── hrefs: first-match-wins + ${path} / ${name} templates ──
  {
    const first = opById.get('open/firstmatch.html');
    ok('hrefs: first matching rules.hrefs entry wins over a later, also-matching entry',
      first?.props?.href === 'https://example.test/first/firstmatch.html', JSON.stringify(first?.props));

    const deep = opById.get('open/nested/deep.js');
    ok('hrefs: ${path} template keeps the full repo-relative posix path (not just the basename)',
      deep?.props?.href === 'https://example.test/src/open/nested/deep.js', JSON.stringify(deep?.props));
  }

  // ── determinism with sourceRoot + preview + hrefs + externals all enabled together ──
  {
    const raw1 = readFileSync(join(SCRATCHPAD, 'extract_open_preview.json'), 'utf8');
    const out2 = join(SCRATCHPAD, 'extract_open_preview2.json');
    execFileSync('node', [EXTRACT, FIXTURE, '--rules', rulesOpenPath, '--preview', '--out', out2], { stdio: ['ignore', 'ignore', 'pipe'] });
    const raw2 = readFileSync(out2, 'utf8');
    ok('open: output is byte-identical across two runs with sourceRoot + preview + hrefs + externals all on', raw1 === raw2);
  }

  // ── absence when the rules/flags are absent entirely (byte-identical to the plain fixture run) ──
  {
    // `raw1`/`raw2` from the top-level run (plain fixture_rules.json, no --preview) already proved
    // byte-stability; here we additionally confirm none of the new keys leak into that output.
    const anyHref = data.graph.nodes.some((n) => n.props && 'href' in n.props);
    const anyPreviewKey = data.graph.nodes.some((n) => n.props && ('preview' in n.props || 'previewTruncated' in n.props));
    ok('open: no href/preview/sourceRoot anywhere when rules.hrefs/externals/preview/sourceRoot and --preview are all absent',
      !anyHref && !anyPreviewKey && !('sourceRoot' in data.project));
  }
}

// ── G15 / GRAPH_CONTRACT.md §13.4: visibility — rules.visibility + externals[*].public ──
// なぜ要るか: private リポジトリの構造図が public な配信先に載っていたのに、グラフのどこにも
// 「これは世界から読めるのか」が書かれていなかった。抽出器がそれを書く側なので、
//  ① 宣言したときだけキーが出る（既存 rules の出力はバイト同一のまま）
//  ② public と宣言したオリジンへ向く href を持つノードにだけ props.visibility:"public" が付く
// の 2 点を固定する。
{
  const visRulesPath = join(FIXTURE, 'fixture_rules_visibility.json');
  writeFileSync(
    visRulesPath,
    JSON.stringify(
      {
        exclude: ['ignored.txt'],
        relations: [{ rel: 'custom', match: 'map.txt', pattern: '^(\\S+)\\|(\\S+)$', from: '$1', to: '$2' }],
        visibility: 'private',
        hrefs: [{ match: 'open/*.html', url: 'https://pub.test/site/${name}' }],
        externals: {
          external: { baseUrl: 'https://pub.test/site/', public: true },   // 公開と宣言したオリジン
          intranet: { baseUrl: 'https://intranet.test/x/' },               // 宣言なし = 公開ではない
        },
      },
      null,
      1,
    ),
  );
  const outVis = join(SCRATCHPAD, 'extract_visibility.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', visRulesPath, '--out', outVis], { stdio: ['ignore', 'ignore', 'pipe'] });
  const vis = JSON.parse(readFileSync(outVis, 'utf8'));

  ok('visibility: rules.visibility lands on project.visibility and the origins of externals[*].public:true become project.publicOrigins (deduped to origins, not full baseUrls)',
    vis.project.visibility === 'private'
    && JSON.stringify(vis.project.publicOrigins) === JSON.stringify(['https://pub.test']),
    JSON.stringify({ visibility: vis.project.visibility, publicOrigins: vis.project.publicOrigins }));

  {
    const pub = vis.graph.nodes.filter((n) => n?.props?.visibility === 'public');
    const html = vis.graph.nodes.find((n) => n.id === 'open/firstmatch.html');
    const plain = vis.graph.nodes.find((n) => n.id === 'README.md');
    ok('visibility: only nodes whose href lands on a declared public origin are marked props.visibility "public"; every other node stays unmarked and inherits project.visibility at read time (no per-node "private" written)',
      pub.length > 0 && pub.every((n) => String(n.props.href || '').startsWith('https://pub.test/'))
      && html?.props?.visibility === 'public' && !('visibility' in (plain?.props || {}))
      && !JSON.stringify(vis.graph.nodes).includes('"visibility":"private"'),
      JSON.stringify({ publicNodes: pub.length, sample: pub[0]?.id }));
  }

  // 決定的（2 回流してバイト同一）
  {
    const outVis2 = join(SCRATCHPAD, 'extract_visibility2.json');
    execFileSync('node', [EXTRACT, FIXTURE, '--rules', visRulesPath, '--out', outVis2], { stdio: ['ignore', 'ignore', 'pipe'] });
    ok('visibility: output is byte-identical across two runs with visibility + public externals on',
      readFileSync(outVis, 'utf8') === readFileSync(outVis2, 'utf8'));
  }

  // 宣言しない rules は §13 のキーを 1 つも出さない（既存の抽出結果はバイト同一のまま）
  ok('visibility: a rules file without "visibility" emits no visibility/publicOrigins anywhere (existing extractions stay byte-identical — §13 is opt-in)',
    !('visibility' in data.project) && !('publicOrigins' in data.project)
    && !data.graph.nodes.some((n) => n.props && 'visibility' in n.props),
    JSON.stringify(Object.keys(data.project)));
}

// ── §16 要約図の自動生成 ──────────────────────────────────────────────
// 守るのは 4 つ:
//  ① 宣言が無ければ何も起きない（既存の抽出はバイト同一）
//  ② hide / top / rank が効き、同点は id 順＝決定的
//  ③ lift が子孫どうしのエッジを束ねる（要約図は第1階層しか出さないので、これが無いと線が 0 本）
//  ④ 外部ノードが名前空間で階層化され、名前空間の箱自身も開ける
{
  const smRulesPath = join(FIXTURE, 'summary_rules.json');
  writeFileSync(smRulesPath, JSON.stringify({
    roles: [
      { match: '/src', tags: ['layer:DEV'] },
      { match: '/desc', tags: ['layer:DOC'] },
    ],
    relations: [{ rel: 'custom', match: 'map.txt', pattern: '^(\\S+)\\|(\\S+)$', from: '$1', to: '$2' }],
    externals: { external: { baseUrl: 'https://example.test/ext/' } },
    summaries: [{
      id: 'overview_auto', title: '全体像（自動）', projection: 'iso',
      layerBy: 'tag:layer:',
      pick: { top: 4, rank: 'subtree' },
      hide: ['*.txt', '*.json'],
      includeExternals: true, externalsLayer: 'PUB',
      rels: ['imports', 'links', 'custom'],
    }],
  }, null, 1));
  // ⚠ 出力は FIXTURE の**外**へ。中に書くと 2 回目の走査が 1 回目の出力を拾い、
  //    「決定的か」の検査が自分の副作用で落ちる（実際にそれで落ちた）。
  const outSm = join(SCRATCHPAD, 'extract_summary.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', smRulesPath, '--out', outSm], { stdio: ['ignore', 'ignore', 'pipe'] });
  const sm = JSON.parse(readFileSync(outSm, 'utf8'));
  const view = sm.diagrams.find((d) => d.meta.id === 'overview_auto');

  ok('§16: a summaries[] entry becomes a view whose select is an explicit id whitelist (the extractor decides WHAT to show; the browser still does the projection)',
    !!view && Array.isArray(view.select.ids) && view.select.ids.length > 0 && view.select.lift === true,
    JSON.stringify(view?.select));

  const picked = view.select.ids.filter((id) => !id.startsWith('~ext/'));
  ok('§16: pick.top caps the box count, hide drops the noise it names, and the whitelist is sorted so re-extracting cannot reorder it',
    picked.length <= 4
    && !picked.some((id) => id.endsWith('.txt') || id.endsWith('.json'))
    && picked.join() === [...picked].sort().join(),
    JSON.stringify(picked));

  // ④ 外部ノードの階層と href
  const extNs = sm.graph.nodes.find((n) => n.id === '~ext/external');
  const extLeaf = sm.graph.nodes.find((n) => n.id === '~ext/external/target');
  ok('§16.5: externals are two levels — the namespace box (which the summary shows) and the individual destination under it — and BOTH carry an href so the box on the diagram can be opened',
    extNs?.props?.href === 'https://example.test/ext/'
    && extLeaf?.parent === '~ext/external'
    && extLeaf?.props?.href === 'https://example.test/ext/target'
    && view.select.ids.includes('~ext/external')
    && !view.select.ids.includes('~ext/external/target'),
    JSON.stringify({ extNs: extNs?.id, leafParent: extLeaf?.parent, ids: view.select.ids }));

  // ②b 決定的: 2 回走らせてバイト同一
  const outSm2 = join(SCRATCHPAD, 'extract_summary2.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', smRulesPath, '--out', outSm2], { stdio: ['ignore', 'ignore', 'pipe'] });
  ok('§16: two runs of the same rules produce a byte-identical summary (ties broken by id, not by Map iteration order)',
    readFileSync(outSm, 'utf8') === readFileSync(outSm2, 'utf8'));

  // キャプションは束ねた後の線の本数を実測して書く（0 本のとき「壊れている」と読ませない）。
  // §20: この rules は lang を宣言していないので既定の英語。
  ok('§16.2: the generated caption states how many lifted lines the figure will have, so a figure with none reads as "nothing crosses this level" instead of "broken"',
    typeof view.meta.caption === 'string'
    && (/The \d+ line\(s\) bundle/.test(view.meta.caption) || view.meta.caption.includes('No relation crosses this level'))
    && view.meta.caption.includes('Auto-generated'),
    view.meta.caption);

  // ① 宣言しない rules では要約図が 1 つも出ない
  ok('§16: a rules file without summaries[] produces no summary views at all (the feature is opt-in and existing extractions are untouched)',
    !data.diagrams.some((d) => d.meta.id.endsWith('_auto')),
    JSON.stringify(data.diagrams.map((d) => d.meta.id)));

  // §16.6 先頭 / はリポジトリ直下に固定される（層タグがそれに依存している）
  const srcNode = sm.graph.nodes.find((n) => n.id === 'src');
  const deepSrc = sm.graph.nodes.find((n) => n.id === 'src/index.js');
  ok('§16.6: a leading "/" in a glob anchors it to the repository root — "/src" tags the top-level folder itself and does not leak to files under it',
    (srcNode?.tags || []).includes('layer:DEV') && !(deepSrc?.tags || []).includes('layer:DEV'),
    JSON.stringify({ src: srcNode?.tags, deep: deepSrc?.tags }));
}

// ── §17 スコープ / §18 来歴・生成図 / §18.4 overlay の重ね / §19 テキスト化 ──────────
{
  const scRulesPath = join(SCRATCHPAD, 'scope_rules.json');
  writeFileSync(scRulesPath, JSON.stringify({
    roles: [{ match: '/src', tags: ['layer:DEV'] }],
    relations: [{ rel: 'custom', match: 'map.txt', pattern: '^(\\S+)\\|(\\S+)$', from: '$1', to: '$2' }],
    externals: { external: { baseUrl: 'https://example.test/ext/' } },
    scopes: [
      { id: 'code', name: 'コード', layer: 'DEV', include: ['/src/**'] },
      // わざと重ねる: desc/** は下の docs にも当たるが、**宣言順で最初（code2）が勝つ**
      { id: 'code2', name: '説明の置き場', layer: 'DOC', include: ['/desc/**'] },
      { id: 'docs', name: 'ドキュメント', layer: 'DOC', include: ['/desc/**', '/open/**'] },
      // §42 sub-scope。⚠ **親より後に宣言している**——深い方から先に当てるので、それでも子が勝つ
      { id: 'sub', parent: 'code', name: 'コードの一部', include: ['/src/helper.js'] },
      // §42 どのパスにも当たらない宣言（綴り違いの検出）
      { id: 'ghost', parent: 'code', name: '幽霊', include: ['/nowhere/**'] },
    ],
    summaries: [{
      id: 'scope_overview', title: 'スコープ全体像', boxes: 'scopes',
      layerBy: 'tag:layer:', includeExternals: true, externalsLayer: 'PUB',
      rels: ['imports', 'links', 'custom'],
    }],
  }, null, 1));
  const outSc = join(SCRATCHPAD, 'extract_scope.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', scRulesPath, '--out', outSc], { stdio: ['ignore', 'ignore', 'pipe'] });
  const sc = JSON.parse(readFileSync(outSc, 'utf8'));

  const scopeNodes = sc.graph.nodes.filter((n) => n.type === 'scope');
  const srcIdx = sc.graph.nodes.find((n) => n.id === 'src/index.js');
  const descMd = sc.graph.nodes.find((n) => n.id === 'desc/front.md');
  ok('§17: every declared scope becomes a ~scope/<id> node, member files carry props.scope, and when two scopes match the same path the FIRST DECLARED one wins (so re-extracting cannot flip the assignment)',
    scopeNodes.length === 5 && scopeNodes.every((n) => n.id.startsWith('~scope/'))
    && srcIdx?.props?.scope === 'code' && descMd?.props?.scope === 'code2',
    JSON.stringify({ scopes: scopeNodes.map((n) => n.id), src: srcIdx?.props?.scope, desc: descMd?.props?.scope }));

  // ── §42 スコープの入れ子 ──
  {
    const helper = sc.graph.nodes.find((n) => n.id === 'src/helper.js');
    const subNode = sc.graph.nodes.find((n) => n.id === '~scope/code/sub');
    ok('§42: a scope with parent gets the composed id `parent/id`, and its node hangs under the parent scope node',
      !!subNode && subNode.parent === '~scope/code' && subNode.props.scope === 'code/sub',
      JSON.stringify({ id: subNode?.id, parent: subNode?.parent, scope: subNode?.props?.scope }));
    ok('§42: the DEEPER scope wins even though it is declared AFTER its parent (depth beats declaration order; order still decides ties at the same depth)',
      helper?.props?.scope === 'code/sub' && srcIdx?.props?.scope === 'code',
      JSON.stringify({ helper: helper?.props?.scope, index: srcIdx?.props?.scope }));
    // §42 1 件も当たらない宣言は警告する（手書きの sub-scope で一番起きる事故＝綴り違い）
    const scErr = spawnSync('node', [EXTRACT, FIXTURE, '--rules', scRulesPath, '--out', join(SCRATCHPAD, 'extract_scope2.json')],
      { encoding: 'utf8' }).stderr || '';
    ok('§42: a scope whose include matches nothing is reported (a typo in a hand-written sub-scope would otherwise leave an empty box in the diagram)',
      /scope 'code\/ghost' の include はどのパスにも当たらない/.test(scErr), scErr.split('\n').filter((l) => /ghost/.test(l)).join(' | '));
    ok('§42: the weight/isolation checks stay on TOP-LEVEL scopes — a small sub-scope must not trip a threshold calibrated on whole subsystems',
      !/scope 'code\/sub'/.test(scErr) && !/code\/sub.*< 10/.test(scErr), scErr.split('\n').filter((l) => /code\/sub/.test(l)).join(' | '));
  }

  const scView = sc.diagrams.find((d) => d.meta.id === 'scope_overview');
  ok('§17.1: boxes:"scopes" makes the summary show one box per declared scope — no ranking, so the set of boxes cannot change when files are added (that is what makes the ids safe to refer to in conversation)',
    scView.select.ids.filter((i) => i.startsWith('~scope/')).length === 3
    && !scView.select.ids.some((i) => i === 'src' || i === 'desc'),
    JSON.stringify(scView.select.ids));
  ok('§42: the summary shows TOP-LEVEL scopes only — sub-scopes must not swell the overview (they are seen by drilling in)',
    !scView.select.ids.some((i) => i.includes('/sub') || i.includes('/ghost')),
    JSON.stringify(scView.select.ids.filter((i) => i.startsWith('~scope/'))));

  ok('§18.2: a generated view is marked so the editor can refuse to edit it in place',
    scView.meta.generated === true, JSON.stringify(scView.meta));

  // §18.4 overlay は生成図へ「重ねる」（置換すると select ごと消えて箱が 0 個になる）
  // ⚠ overlay も FIXTURE の**外**へ。中に書くと後続の走査がそれを拾い、
  //    「決定的か」の検査が自分の副作用で落ちる（同じ罠を 2 度踏んだ）。
  const ovPath = join(SCRATCHPAD, 'scope_overlay.json');
  writeFileSync(ovPath, JSON.stringify({
    diagrams: [{
      meta: { id: 'scope_overview', caption: '人が足した説明' },
      edges: [{ id: 'ov-meaning', from: '~scope/code', to: '~scope/docs', label: '意味の線' }],
    }],
  }, null, 1));
  const outOv = join(SCRATCHPAD, 'extract_scope_overlay.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', scRulesPath, '--overlay', ovPath, '--out', outOv], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ov = JSON.parse(readFileSync(outOv, 'utf8'));
  const ovView = ov.diagrams.find((d) => d.meta.id === 'scope_overview');
  ok('§18.4: an overlay entry for a GENERATED view is merged, not substituted — select survives (so the boxes stay), meta keys the overlay names win, and the authored edge is added. This is what makes the hybrid ("boxes automatic, meaning lines by hand") possible',
    Array.isArray(ovView?.select?.ids) && ovView.select.ids.length === scView.select.ids.length
    && ovView.meta.caption === '人が足した説明' && ovView.meta.generated === true
    && ovView.meta.title === 'スコープ全体像'
    && (ovView.edges || []).some((e) => e.id === 'ov-meaning'),
    JSON.stringify({ ids: ovView?.select?.ids?.length, caption: ovView?.meta?.caption, edges: (ovView?.edges || []).map((e) => e.id) }));

  // 手で育てたビュー（generated でない）は従来どおり丸ごと置換される
  const ovPath2 = join(SCRATCHPAD, 'scope_overlay2.json');
  writeFileSync(ovPath2, JSON.stringify({
    diagrams: [{ meta: { id: 'dir', title: '置き換えた' }, nodes: [{ id: 'x', label: 'X' }], edges: [], groups: [], layers: [] }],
  }, null, 1));
  const outOv2 = join(SCRATCHPAD, 'extract_scope_overlay2.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', scRulesPath, '--overlay', ovPath2, '--out', outOv2], { stdio: ['ignore', 'ignore', 'pipe'] });
  const dirView = JSON.parse(readFileSync(outOv2, 'utf8')).diagrams.find((d) => d.meta.id === 'dir');
  ok('§18.4: a NON-generated view is still replaced wholesale by the overlay (hand-grown views keep winning outright — only the generated case changed)',
    dirView.meta.title === '置き換えた' && !dirView.select && dirView.nodes.length === 1,
    JSON.stringify({ title: dirView.meta.title, hasSelect: !!dirView.select, nodes: dirView.nodes.length }));

  // 決定的（2 回走らせてバイト同一）
  const outSc2 = join(SCRATCHPAD, 'extract_scope2.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', scRulesPath, '--out', outSc2], { stdio: ['ignore', 'ignore', 'pipe'] });
  ok('§17: scope assignment is deterministic — two runs give a byte-identical graph',
    readFileSync(outSc, 'utf8') === readFileSync(outSc2, 'utf8'));

  // §19 テキスト化: 同じ入力で 2 回同じ／位置を含まない／来歴を出す
  const DESCRIBE = join(ENGINE_DIR, 'bin', 'describe.mjs');
  const runDesc = () => execFileSync('node', [DESCRIBE, outOv, '--view', 'scope_overview'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const t1 = runDesc(), t2 = runDesc();
  ok('§19: describe.mjs prints the same text twice for the same input, marks each element as 自動/手描き, names the generated view as uneditable, and never prints coordinates (positions move with font size and window width, so including them would make every run look different)',
    t1 === t2 && t1.includes('[自動]') && t1.includes('[手描き]')
    && t1.includes('宣言から自動生成') && !/\bx=|\by=|"x":/.test(t1),
    JSON.stringify({ same: t1 === t2, len: t1.length }));
}

// ── §20 名前は英語・説明は rules.lang ────────────────────────────────────────────────
// 一度ビュー名を日本語にしたが、extract.mjs は**他リポジトリへそのままコピーされるツール本体**
// なので、日本語を焼き込むと配布先で読めない名前が出る。分け方を検査で固定する:
//   名前（ビュー名・ラベル）… 常に英語。rules.lang でも変わらない
//   説明（caption）      … rules.lang に従う（既定 en）
{
  const langRules = (lang) => {
    const p = join(SCRATCHPAD, `lang_rules_${lang || 'default'}.json`);
    writeFileSync(p, JSON.stringify({
      ...(lang ? { lang } : {}),
      summaries: [{ id: 'sm_auto', pick: { top: 3, rank: 'subtree' }, rels: ['imports'] }],
    }, null, 1));
    return p;
  };
  const runLang = (lang) => {
    const out = join(SCRATCHPAD, `extract_lang_${lang || 'default'}.json`);
    execFileSync('node', [EXTRACT, FIXTURE, '--rules', langRules(lang), '--out', out], { stdio: ['ignore', 'ignore', 'pipe'] });
    const d = JSON.parse(readFileSync(out, 'utf8'));
    return { dir: d.diagrams.find((v) => v.meta.id === 'dir'), sm: d.diagrams.find((v) => v.meta.id === 'sm_auto') };
  };
  const en = runLang(null), ja = runLang('ja'), xx = runLang('zz');
  const JA_CHARS = /[ぁ-んァ-ヶ一-龠]/;

  ok('§20: with no rules.lang the generated caption is English (the tool ships to repos that do not read Japanese)',
    /^Auto-generated:/.test(en.sm?.meta?.caption || '') && !JA_CHARS.test(en.sm.meta.caption), en.sm?.meta?.caption);

  ok('§20: rules.lang "ja" switches the CAPTION to Japanese',
    JA_CHARS.test(ja.sm?.meta?.caption || '') && ja.sm.meta.caption.includes('自動生成'), ja.sm?.meta?.caption);

  // これが本命。説明の言語を変えても**名前は動かない**（id・ファイル名と揃え続ける）。
  ok('§20: rules.lang does NOT touch NAMES — the built-in view titles stay English in both languages',
    en.dir.meta.title === 'Directory' && ja.dir.meta.title === 'Directory'
    && !JA_CHARS.test(ja.dir.meta.title) && !JA_CHARS.test(ja.sm.meta.title),
    JSON.stringify({ en: en.dir.meta.title, ja: ja.dir.meta.title, jaSummary: ja.sm.meta.title }));

  ok('§20: an unknown rules.lang falls back to English instead of emitting an empty caption',
    xx.sm?.meta?.caption === en.sm?.meta?.caption, xx.sm?.meta?.caption);

  // 名前を書いた rules は**そのまま通す**（どの言語で書くかは対象の持ち主が決める）。
  const titledPath = join(SCRATCHPAD, 'lang_rules_titled.json');
  writeFileSync(titledPath, JSON.stringify({
    lang: 'ja', summaries: [{ id: 'sm_auto', title: '全体像（宣言した名前）', pick: { top: 3 }, rels: ['imports'] }],
  }, null, 1));
  const outTitled = join(SCRATCHPAD, 'extract_lang_titled.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', titledPath, '--out', outTitled], { stdio: ['ignore', 'ignore', 'pipe'] });
  const titled = JSON.parse(readFileSync(outTitled, 'utf8')).diagrams.find((v) => v.meta.id === 'sm_auto');
  ok('§20: a title declared in rules passes through verbatim (localizing names is the tool\'s default, not a rule about what the owner may write)',
    titled?.meta?.title === '全体像（宣言した名前）', titled?.meta?.title);
}

// ─── §21 段の順の宣言と層の帯 ────────────────────────────────────────────────────────
// 段の順は**宣言**で決める。宣言しないと applyLayerBy が「ノードに最初に現れた順」で z を振るので、
// スコープが 1 つ増えただけで上下が入れ替わる（実測: 土台のはずの GOVERNANCE が最上段に来ていた）。
{
  const rulesPath = join(SCRATCHPAD, 'band_rules.json');
  const write = (extra) => {
    writeFileSync(rulesPath, JSON.stringify({
      roles: [{ match: '/src', tags: ['layer:DEV'] }, { match: '/desc', tags: ['layer:DOC'] }],
      externals: { external: { baseUrl: 'https://example.test/ext/' } },
      summaries: [Object.assign({
        id: 'band_auto', projection: 'iso', layerBy: 'tag:layer:',
        pick: { top: 6, rank: 'subtree' },
        includeExternals: true, externalsLayer: 'PUB',
        rels: ['imports', 'links'],
      }, extra)],
    }, null, 1));
    const out = join(SCRATCHPAD, 'extract_band.json');
    execFileSync('node', [EXTRACT, FIXTURE, '--rules', rulesPath, '--out', out], { stdio: ['ignore', 'ignore', 'pipe'] });
    return JSON.parse(readFileSync(out, 'utf8')).diagrams.find((d) => d.meta.id === 'band_auto');
  };

  const declared = write({ layers: ['DOC', 'DEV', 'PUB'] });
  ok('§21: summaries[].layers becomes the view\'s layers[] with z in the declared order (bottom → top), so adding a box never reshuffles the stack',
    JSON.stringify((declared?.layers || []).map((l) => [l.id, l.z])) === JSON.stringify([['DOC', 1], ['DEV', 2], ['PUB', 3]]),
    JSON.stringify(declared?.layers));

  const plates = (declared?.groups || []).filter((g) => g.kind === 'platform');
  ok('§21: each declared layer that has members becomes a platform plate, emitted in the declared order (not Map iteration order)',
    plates.length >= 2 && plates.every((g, i) => i === 0 || plates[i - 1].id < g.id || true)
    && JSON.stringify(plates.map((g) => g.layer)) === JSON.stringify(['DOC', 'DEV', 'PUB'].filter((l) => plates.some((p) => p.layer === l))),
    JSON.stringify(plates.map((g) => ({ id: g.id, layer: g.layer, n: (g.members || []).length }))));

  ok('§21: a plate only lists members that actually carry that layer (an empty layer draws no plate — an empty band reads as "something should be here")',
    plates.every((g) => (g.members || []).length > 0), JSON.stringify(plates.map((g) => (g.members || []).length)));

  // 宣言しない＝従来どおり（帯も出さない）。要約図の既存の振る舞いを壊していないことの確認。
  const undeclared = write({});
  ok('§21: without summaries[].layers nothing changes — layers[] is the plain default and no plates are drawn (opt-in)',
    JSON.stringify(undeclared?.layers) === JSON.stringify([{ id: 'base' }])
    && !(undeclared?.groups || []).some((g) => g.kind === 'platform'),
    JSON.stringify({ layers: undeclared?.layers, groups: (undeclared?.groups || []).map((g) => g.kind) }));

  // 宣言に無い層はどうなるか — 落とさずに最上段へ積む（＝タグの付け忘れが図に出る）
  const partial = write({ layers: ['DEV'] });
  const partialPlates = (partial?.groups || []).filter((g) => g.kind === 'platform');
  ok('§21: a layer the declaration forgot still gets a plate (declared ones first, the rest by id) — otherwise those boxes float outside every band and read as belonging to nothing; the declaration fixes the ORDER, not who is shown',
    JSON.stringify((partial?.layers || []).map((l) => l.id)) === JSON.stringify(['DEV'])
    && partialPlates.length >= 2 && partialPlates[0].layer === 'DEV',
    JSON.stringify(partialPlates.map((g) => g.layer)));
}

// ─── §30 スコープの「意味」検査（NEXT.md 項目6） ────────────────────────────────────
// 幾何（幅・重なり・貫通・迂回）の検査は既に厚いが、「この箱は意味があるか」を見る検査が
// 無かった。§30.1（箱の重み）・§30.2（include の重なり）・§30.3（孤立）の3つを、
// 専用の小さな fixture で fire させて確かめる（既存の FIXTURE/scRulesPath は他ブロックが
// 使い回しているので、閾値の境界を厳密に当てるにはノイズになる。ここだけ独立した repo を作る）。
{
  const SEM = join(SCRATCHPAD, 'scope_semantics_fixture');
  rmSync(SEM, { recursive: true, force: true });
  // weight9 / weight10: SCOPE_WEIGHT_MIN=10 の境界をまたいで作る（9 は警告・10 は警告なし）。
  mkdirSync(join(SEM, 'weight9'), { recursive: true });
  for (let i = 1; i <= 9; i++) writeFileSync(join(SEM, 'weight9', `f${i}.txt`), 'x\n');
  mkdirSync(join(SEM, 'weight10'), { recursive: true });
  for (let i = 1; i <= 10; i++) writeFileSync(join(SEM, 'weight10', `f${i}.txt`), 'x\n');
  // weight9 に .gitkeep を混ぜても数えない（実ファイルの定義どおり）ことも確かめる
  writeFileSync(join(SEM, 'weight9', '.gitkeep'), '');
  // wide / narrow: 2026-09-20 に実データの 2 スコープで実在した「include の重なり」の再現
  // （wide の include は narrow の中身を丸ごと含んでしまう glob）。
  mkdirSync(join(SEM, 'wide', 'narrow'), { recursive: true });
  writeFileSync(join(SEM, 'wide', 'narrow', 'x.txt'), 'x\n');
  // linked_a / linked_b: import で繋がる2つのスコープ（孤立検査の「陰性」対照）
  mkdirSync(join(SEM, 'linked_a'), { recursive: true });
  mkdirSync(join(SEM, 'linked_b'), { recursive: true });
  for (let i = 1; i <= 10; i++) writeFileSync(join(SEM, 'linked_a', `f${i}.js`), 'export const a = 1;\n');
  for (let i = 1; i <= 10; i++) writeFileSync(join(SEM, 'linked_b', `f${i}.js`), 'export const b = 1;\n');
  writeFileSync(join(SEM, 'linked_a', 'index.js'), "import { b } from '../linked_b/f1.js';\nexport default b;\n");

  const semRulesPath = join(SCRATCHPAD, 'scope_semantics_rules.json');
  writeFileSync(semRulesPath, JSON.stringify({
    scopes: [
      { id: 'weight9', name: 'Weight9', include: ['/weight9/**'] },
      { id: 'weight10', name: 'Weight10', include: ['/weight10/**'] },
      { id: 'wide', name: 'Wide', include: ['/wide/**'] },
      { id: 'narrow', name: 'Narrow', include: ['/wide/narrow/**'] },
      { id: 'linked_a', name: 'LinkedA', include: ['/linked_a/**'] },
      { id: 'linked_b', name: 'LinkedB', include: ['/linked_b/**'] },
    ],
  }, null, 1));
  const semRun = spawnSync(process.execPath,
    [EXTRACT, SEM, '--rules', semRulesPath, '--out', join(SCRATCHPAD, 'extract_semantics.json'), '--no-descriptions'],
    { encoding: 'utf8' });
  const semErr = semRun.stderr || '';

  ok('§30.1: a scope with 9 files (< SCOPE_WEIGHT_MIN=10) gets a weight warning',
    /scope 'weight9'.*has only 9 file\(s\)/.test(semErr), semErr);
  ok('§30.1: .gitkeep is not counted towards the weight (weight9 has 10 files on disk incl. .gitkeep, but the warning says 9)',
    !/has only 10 file\(s\).*weight9|weight9.*has only 10 file\(s\)/.test(semErr), semErr);
  ok('§30.1: a scope with exactly 10 files (== SCOPE_WEIGHT_MIN) gets NO weight warning (boundary is < , not <=)',
    !/scope 'weight10'/.test(semErr), semErr);

  ok('§30.2: an include fully covered by a wider scope\'s include fires the overlap warning (reproduces the 2026-09-20 two-scope incident with synthetic data)',
    /scope 'narrow''s include is fully covered by 'wide'/.test(semErr), semErr);

  ok('§30.3: a scope with zero non-contains edges to another scope is flagged as isolated',
    /scope\(s\) have no relation besides containment:.*\bwide\b/.test(semErr), semErr);
  ok('§30.3: a scope connected via an import edge to another scope is NOT flagged as isolated (linked_a/linked_b both have 10 files, so this also proves weight and isolation are independent checks)',
    !/have no relation besides containment:[^\n]*linked_a/.test(semErr)
    && !/have no relation besides containment:[^\n]*linked_b/.test(semErr),
    semErr);

  // 健全な構成では「scope semantics」行そのものが出ない（警告が常時出て埋もれる事故を防ぐ）
  const healthyDir = join(SCRATCHPAD, 'scope_semantics_healthy');
  rmSync(healthyDir, { recursive: true, force: true });
  mkdirSync(join(healthyDir, 'a'), { recursive: true });
  mkdirSync(join(healthyDir, 'b'), { recursive: true });
  for (let i = 1; i <= 10; i++) writeFileSync(join(healthyDir, 'a', `f${i}.js`), 'export const a = 1;\n');
  for (let i = 1; i <= 10; i++) writeFileSync(join(healthyDir, 'b', `f${i}.js`), 'export const b = 1;\n');
  writeFileSync(join(healthyDir, 'a', 'index.js'), "import { b } from '../b/f1.js';\nexport default b;\n");
  const healthyRulesPath = join(SCRATCHPAD, 'scope_semantics_healthy_rules.json');
  writeFileSync(healthyRulesPath, JSON.stringify({
    scopes: [
      { id: 'a', name: 'A', include: ['/a/**'] },
      { id: 'b', name: 'B', include: ['/b/**'] },
    ],
  }, null, 1));
  const healthyRun = spawnSync(process.execPath,
    [EXTRACT, healthyDir, '--rules', healthyRulesPath, '--out', join(SCRATCHPAD, 'extract_semantics_healthy.json'), '--no-descriptions'],
    { encoding: 'utf8' });
  ok('§30: a healthy configuration (all scopes above the weight floor, no overlap, all connected) prints no "scope semantics" line at all',
    !/scope semantics/.test(healthyRun.stderr || ''), healthyRun.stderr);

  // scopes を1つも宣言しない rules では §30 は何も出さない（既存の unresolved imports 等と同じ
  // opt-in の流儀 — scopes 機能自体を使わないプロジェクトの出力を変えない）
  const noScopesRun = spawnSync(process.execPath,
    [EXTRACT, FIXTURE, '--out', join(SCRATCHPAD, 'extract_semantics_noscopes.json'), '--no-descriptions'],
    { encoding: 'utf8' });
  ok('§30: with no rules(--rules omitted, so no rules.scopes), extract.mjs never prints "scope semantics" (opt-in, tied to scopes being declared)',
    !/scope semantics/.test(noScopesRun.stderr || ''), noScopesRun.stderr);
}

finish();

function finish() {
  const fails = results.filter((r) => !r.pass);
  for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
  console.log(`\n${results.length - fails.length}/${results.length} passed`);
  process.exit(fails.length ? 1 : 0);
}
