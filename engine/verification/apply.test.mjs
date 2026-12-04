#!/usr/bin/env node
// apply.test.mjs — G12-A: bin/apply.mjs（GRAPH_CONTRACT.md §11.4「適用」）の Node 専用回帰テスト。
//
// 使い方: cd tools/tazuna/engine && node verification/apply.test.mjs
// 依存ゼロ（node:fs / node:path / node:child_process / node:os のみ）。extract.test.mjs と同じ ok() 流儀。
//
// 収録方針: 「過去に実際に起きた／起きうる事故」を回帰として押さえる。
//   - 7 つの op 語彙がすべて §7.5 の規則どおり overlay へ入る
//   - **冪等**（2 回流してもバイト同一）・**決定的**（別の出力先へ 2 回流してもバイト同一）
//   - reject / defer / 未判定は 1 バイトも書かない
//   - 参照切れは warning であって error ではない（exit 0）
//   - --dry-run は何も書かない
//   - stderr に却下理由と質問への回答が出る（AI が次に読む「返事」の実体）

import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = join(HERE, '..');
const APPLY = join(ENGINE_DIR, 'bin', 'apply.mjs');
const PROPOSALS = join(HERE, 'fixtures', 'sample.proposals.json');

// 作業場所: 環境変数 DE_SCRATCHPAD があればそこ、無ければ OS の一時フォルダ（どの PC でもそのまま動く）。
const SCRATCHPAD = process.env.DE_SCRATCHPAD && existsSync(process.env.DE_SCRATCHPAD) ? process.env.DE_SCRATCHPAD : tmpdir();
const WORK = join(SCRATCHPAD, 'apply_fixture');

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });

// ────────────────────────────── フィクスチャ ──────────────────────────────

// overlay は抽出器が書く overlay と同じ **1 スペースインデント**（インデント保存の回帰にもなる）
const OVERLAY_SRC = `{
 "project": {
  "title": "fixture overlay",
  "entry": "overview"
 },
 "nodes": [
  {
   "id": "E-outputs",
   "tags": [
    "layer:DEVELOPMENT"
   ],
   "props": {
    "role": "out"
   }
  }
 ],
 "edges": [
  {
   "id": "o5",
   "rel": "flow",
   "from": "gh_workflows",
   "to": "E-viewer"
  }
 ],
 "diagrams": [
  {
   "meta": {
    "id": "overview",
    "title": "ov"
   },
   "select": {
    "depth": 2
   },
   "layout": {
    "algorithm": "tree"
   }
  }
 ]
}
`;

// 参照先の実在確認に使う生成 graph（--graph）
const GRAPH = {
  project: { id: 'DGP-FIX', title: 'fix', entry: 'overview' },
  graph: {
    nodes: [
      { id: 'E-outputs', name: 'outputs', tags: ['layer:DEVELOPMENT'] },
      { id: 'E-viewer', name: 'viewer' },
      { id: 'E-tools', name: 'tools' },
      { id: 'gh_workflows', name: 'workflows' },
    ],
    edges: [{ id: 'gen~edge', rel: 'contains', from: 'E-outputs', to: 'E-viewer' }],
  },
  diagrams: [{ meta: { id: 'gen_view', title: 'generated' }, select: { depth: 1 }, layout: { algorithm: 'tree' }, nodes: [], edges: [], groups: [] }],
};

// 全 7 op を accept する判定（P-0001#4 は意図的に参照切れ）
const DEC_ALL = {
  decisions: [
    {
      proposal: 'P-0001', by: 'human', at: '2026-09-16T11:00:00Z',
      results: [
        { op: 0, verdict: 'accept' }, { op: 1, verdict: 'accept' },
        { op: 2, verdict: 'accept' }, { op: 3, verdict: 'accept' },
        { op: 4, verdict: 'accept' },
      ],
      answers: [{ id: 'Q1', text: 'Development（公開は artifacts/publish だけ）' }, { id: 'Q2', text: 'ツールごとに分ける' }],
    },
    {
      proposal: 'P-0002', by: 'human', at: '2026-09-16T11:00:00Z',
      results: [{ op: 0, verdict: 'accept' }, { op: 1, verdict: 'accept' }, { op: 2, verdict: 'accept' }],
    },
  ],
};

// reject / defer / 未判定しか無い判定（1 バイトも書かれてはいけない）
const DEC_NONE = {
  decisions: [{
    proposal: 'P-0002', by: 'human', at: '2026-09-16T11:00:00Z',
    results: [
      { op: 0, verdict: 'reject', reason: 'overview は増やさない' },
      { op: 1, verdict: 'defer' },
      { op: 2, verdict: 'reject', reason: 'o5 は publish_flow で意味を持つので残す' },
    ],
    answers: [{ id: 'Qx', text: '層の話はあとで' }],
  }],
};

// 存在しない提案 / op index を指す判定（参照切れ・警告のみ）
const DEC_DANGLING = {
  decisions: [
    { proposal: 'P-9999', results: [{ op: 0, verdict: 'accept' }] },
    { proposal: 'P-0001', results: [{ op: 99, verdict: 'accept' }] },
  ],
};

// 生成側のものは overlay からは消せない（rules を直すしかない）ことを警告する
const P_GEN = {
  proposals: [{
    id: 'P-GEN', author: 'ai', title: '生成物を消そうとする',
    ops: [
      { op: 'set-tags', target: 'E-outputs', add: [], remove: ['layer:DEVELOPMENT'] },
      { op: 'remove-edge', target: 'gen~edge' },
    ],
  }],
};
const DEC_GEN = { decisions: [{ proposal: 'P-GEN', results: [{ op: 0, verdict: 'accept' }, { op: 1, verdict: 'accept' }] }] };

const path = (n) => join(WORK, n);
writeFileSync(path('graph.json'), JSON.stringify(GRAPH, null, 1) + '\n');
writeFileSync(path('all.decisions.json'), JSON.stringify(DEC_ALL, null, 2) + '\n');
writeFileSync(path('none.decisions.json'), JSON.stringify(DEC_NONE, null, 2) + '\n');
writeFileSync(path('dangling.decisions.json'), JSON.stringify(DEC_DANGLING, null, 2) + '\n');
writeFileSync(path('gen.proposals.json'), JSON.stringify(P_GEN, null, 2) + '\n');
writeFileSync(path('gen.decisions.json'), JSON.stringify(DEC_GEN, null, 2) + '\n');

function freshOverlay(name) { writeFileSync(path(name), OVERLAY_SRC); return path(name); }
function run(args) {
  const r = spawnSync(process.execPath, [APPLY, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
const readText = (p) => readFileSync(p, 'utf8');
const readJSON = (p) => JSON.parse(readText(p));

// ────────────────────────────── 1. 7 つの op すべてを適用 ──────────────────────────────

const ov1 = freshOverlay('a.overlay.json');
const r1 = run(['--overlay', ov1, '--proposals', PROPOSALS, '--decisions', path('all.decisions.json'), '--graph', path('graph.json')]);
const o1 = readJSON(ov1);
const node = (id) => (o1.nodes || []).find((n) => n.id === id);
const edge = (id) => (o1.edges || []).find((e) => e.id === id);
const view = (id) => (o1.diagrams || []).find((d) => d.meta?.id === id);

ok('apply: exits 0 on a normal run', r1.code === 0, `code=${r1.code} ${r1.err.slice(0, 160)}`);
ok('op set-props(node): props are shallow-merged into the overlay node, keeping the props it already had',
  node('E-outputs')?.props?.description?.startsWith('site へ送る公開スライス') && node('E-outputs')?.props?.role === 'out',
  JSON.stringify(node('E-outputs')?.props));
ok('op set-props(node): the §9 provenance keys ride along with the description (descriptionSource/Basis)',
  node('E-outputs')?.props?.descriptionSource === 'ai' && node('E-outputs')?.props?.descriptionBasis === '1a2b3c4d');
ok('op set-tags: tags are a UNION with what the overlay already carried (§7.5)',
  JSON.stringify(node('E-outputs')?.tags) === JSON.stringify(['layer:DEVELOPMENT', 'layer:PUBLISH']),
  JSON.stringify(node('E-outputs')?.tags));
ok('op add-node: the whole node shape lands in overlay.nodes[]',
  node('E-reports')?.parent === 'E-outputs' && node('E-reports')?.type === 'output',
  JSON.stringify(node('E-reports')));
ok('op add-edge: the edge lands in overlay.edges[] verbatim',
  edge('publishes~reports~viewer')?.rel === 'publishes' && edge('publishes~reports~viewer')?.to === 'E-viewer');
ok('op remove-edge: the overlay edge is dropped', edge('o5') === undefined, JSON.stringify(o1.edges));
ok('op add-view: the view is appended to overlay.diagrams[] by meta.id',
  view('pub_only')?.layout?.direction === 'LR', JSON.stringify(view('pub_only')?.meta));
ok('op set-view: the patch is SHALLOW-merged — the patched key is replaced, untouched keys survive',
  view('overview')?.layout?.algorithm === 'force' && view('overview')?.select?.depth === 2,
  JSON.stringify(view('overview')));
ok('apply: a dangling set-props target is a WARNING, not an error — exit stays 0 and the op is still written as a new overlay entry',
  r1.code === 0 && node('no/such/node')?.props?.description !== undefined && /dangling/.test(r1.err),
  r1.err.split('\n').filter((l) => l.includes('no/such/node')).join(' | '));

// ────────────────────────────── 2. stderr サマリ（§11.4） ──────────────────────────────

ok('stderr: the head line is `適用 N 件 / 却下 M 件 / 参照切れ K 件` with the real counts',
  /^apply: 適用 8 件 \/ 却下 0 件 \/ 参照切れ 1 件/m.test(r1.err), r1.err.split('\n')[0]);
ok('stderr: every question answer is echoed back (this is the reply the AI reads next round)',
  /answers（質問への回答）/.test(r1.err) && r1.err.includes('P-0001 Q1') && r1.err.includes('Development（公開は artifacts/publish だけ）'),
  r1.err.split('\n').filter((l) => l.includes('Q1')).join(' | '));
ok('stderr: each applied op is listed with its human-readable one-liner',
  r1.err.includes('P-0001#0  説明を設定: E-outputs') && r1.err.includes('P-0001#1  タグ追加: layer:PUBLISH → E-outputs')
  && r1.err.includes('P-0002#0  ビュー追加: pub_only'),
  r1.err.split('\n').filter((l) => /P-000\d#/.test(l)).slice(0, 4).join(' | '));

// ────────────────────────────── 3. 冪等・決定的 ──────────────────────────────

const after1 = readText(ov1);
const r1b = run(['--overlay', ov1, '--proposals', PROPOSALS, '--decisions', path('all.decisions.json'), '--graph', path('graph.json')]);
const after2 = readText(ov1);
ok('idempotent: running the same apply twice leaves the overlay BYTE-identical', r1b.code === 0 && after1 === after2,
  after1 === after2 ? '' : `${after1.length} vs ${after2.length}`);

const ovA = freshOverlay('det_a.overlay.json'), ovB = freshOverlay('det_b.overlay.json');
run(['--overlay', ovA, '--proposals', PROPOSALS, '--decisions', path('all.decisions.json'), '--graph', path('graph.json')]);
run(['--overlay', ovB, '--proposals', PROPOSALS, '--decisions', path('all.decisions.json'), '--graph', path('graph.json')]);
ok('deterministic: two independent runs from the same pristine overlay produce identical bytes',
  readText(ovA) === readText(ovB));
ok('deterministic: the same run without --graph also produces the same overlay bytes (only the warnings differ)',
  (() => { const p = freshOverlay('det_c.overlay.json'); run(['--overlay', p, '--proposals', PROPOSALS, '--decisions', path('all.decisions.json')]); return readText(p) === readText(ovA); })());
ok('formatting: the overlay keeps its original 1-space indentation and trailing newline (no whole-file diff on first apply)',
  /^\{\n "project": \{\n  "title"/.test(after1) && after1.endsWith('}\n'), JSON.stringify(after1.slice(0, 40)));
ok('key order: keys the overlay already had stay in place; new sections are only appended when an op needs them',
  JSON.stringify(Object.keys(o1)) === JSON.stringify(['project', 'nodes', 'edges', 'diagrams']), JSON.stringify(Object.keys(o1)));

// ────────────────────────────── 4. reject / defer / 未判定は書かない ──────────────────────────────

const ovN = freshOverlay('none.overlay.json');
const rN = run(['--overlay', ovN, '--proposals', PROPOSALS, '--decisions', path('none.decisions.json'), '--graph', path('graph.json')]);
ok('reject/defer/undecided: NOTHING is written — the overlay is byte-identical to before',
  rN.code === 0 && readText(ovN) === OVERLAY_SRC, `${readText(ovN).length} vs ${OVERLAY_SRC.length}`);
ok('stderr: the reject reasons are listed verbatim under `rejected（AI への返事・却下理由）`',
  /rejected（AI への返事・却下理由）/.test(rN.err) && rN.err.includes('overview は増やさない')
  && rN.err.includes('o5 は publish_flow で意味を持つので残す'),
  rN.err.split('\n').filter((l) => l.includes('—')).slice(0, 3).join(' | '));
ok('stderr: a `defer` verdict is reported as 保留 and never counted as applied',
  /保留 1 件/.test(rN.err) && /^apply: 適用 0 件 \/ 却下 2 件/m.test(rN.err), rN.err.split('\n')[0]);

// ────────────────────────────── 5. 参照切れは warning（exit 0） ──────────────────────────────

const ovD = freshOverlay('dang.overlay.json');
const rD = run(['--overlay', ovD, '--proposals', PROPOSALS, '--decisions', path('dangling.decisions.json'), '--graph', path('graph.json')]);
ok('dangling: a decision pointing at an unknown proposal / op index warns and exits 0, writing nothing',
  rD.code === 0 && readText(ovD) === OVERLAY_SRC && /参照切れ 2 件/.test(rD.err)
  && rD.err.includes('proposals に P-9999 がありません') && rD.err.includes('ops[99]'),
  rD.err.split('\n').filter((l) => l.includes('ありません')).join(' | '));

const ovG = freshOverlay('gen.overlay.json');
const rG = run(['--overlay', ovG, '--proposals', path('gen.proposals.json'), '--decisions', path('gen.decisions.json'), '--graph', path('graph.json')]);
ok('warning: §7.5 tags are a union and edges are re-derived, so the overlay cannot delete what the extractor generates — apply says so instead of silently doing nothing',
  rG.code === 0 && /warnings:/.test(rG.err)
  && rG.err.includes("タグ 'layer:DEVELOPMENT' は生成側（rules）が付けています")
  && rG.err.includes("edge 'gen~edge' は生成側（抽出器）のものです"),
  rG.err.split('\n').filter((l) => l.includes('生成側')).join(' | '));

// ────────────────────────────── 6. --dry-run / --out ──────────────────────────────

const ovDry = freshOverlay('dry.overlay.json');
const dryBefore = statSync(ovDry).mtimeMs;
const filesBefore = readdirSync(WORK).sort().join(',');
const rDry = run(['--overlay', ovDry, '--proposals', PROPOSALS, '--decisions', path('all.decisions.json'), '--graph', path('graph.json'), '--dry-run']);
ok('--dry-run: writes NOTHING (same bytes, same mtime, no new files) and still reports what would change',
  rDry.code === 0 && readText(ovDry) === OVERLAY_SRC && statSync(ovDry).mtimeMs === dryBefore
  && readdirSync(WORK).sort().join(',') === filesBefore && /dry-run: .*書き換えていません（差分あり/.test(rDry.err),
  rDry.err.split('\n').slice(-1)[0]);
ok('--dry-run: the summary counts are the same as a real run (so the preview is trustworthy)',
  /^apply: 適用 8 件 \/ 却下 0 件 \/ 参照切れ 1 件/m.test(rDry.err), rDry.err.split('\n')[0]);

const ovOutSrc = freshOverlay('out_src.overlay.json');
const outDst = path('sub/out_dst.overlay.json');
const rOut = run(['--overlay', ovOutSrc, '--proposals', PROPOSALS, '--decisions', path('all.decisions.json'), '--graph', path('graph.json'), '--out', outDst]);
ok('--out: the result goes to the given path (creating its directory) and the input overlay is left untouched',
  rOut.code === 0 && readText(ovOutSrc) === OVERLAY_SRC && readText(outDst) === after1,
  `${existsSync(outDst)}`);

// apply.mjs は overlay 以外のファイルを書かない（§11.5）
const beforeSet = new Map(readdirSync(WORK).filter((f) => statSync(path(f)).isFile()).map((f) => [f, readText(path(f))]));
run(['--overlay', path('a.overlay.json'), '--proposals', PROPOSALS, '--decisions', path('all.decisions.json'), '--graph', path('graph.json')]);
const untouched = [...beforeSet].filter(([f, t]) => f !== 'a.overlay.json' && readText(path(f)) !== t);
ok('apply.mjs writes the overlay and nothing else — proposals / decisions / graph files are never modified',
  untouched.length === 0, untouched.map(([f]) => f).join(','));

// ────────────────────────────── 7. 壊れた入力だけが exit 1 ──────────────────────────────

writeFileSync(path('broken.json'), '{ this is not json ');
const ovB2 = freshOverlay('broken.overlay.json');
ok('exit 1: malformed proposals JSON',
  (() => { const r = run(['--overlay', ovB2, '--proposals', path('broken.json'), '--decisions', path('all.decisions.json')]); return r.code === 1 && /壊れています/.test(r.err); })());
ok('exit 1: malformed overlay JSON',
  (() => { const r = run(['--overlay', path('broken.json'), '--proposals', PROPOSALS, '--decisions', path('all.decisions.json')]); return r.code === 1; })());
ok('exit 1: a proposals file without proposals[] is malformed',
  (() => { writeFileSync(path('noprops.json'), '{"foo":1}'); const r = run(['--overlay', ovB2, '--proposals', path('noprops.json'), '--decisions', path('all.decisions.json')]); return r.code === 1 && /proposals\[\] がありません/.test(r.err); })());
// §44 以降 --tweaks が独立した入口になったので、必須の言い方が変わった（性質は同じ）:
// overlay は常に必須、そのうえで proposals+decisions か tweaks のどちらかが要る。
ok('exit 1: missing required args prints the usage',
  (() => { const r = run(['--overlay', ovB2]); return r.code === 1 && /--proposals \/ --decisions（または --tweaks \/ --views）/.test(r.err) && /Usage:/.test(r.err); })());
ok('exit 1: --tweaks alone (no --overlay) is still refused — the overlay is the only file apply may write',
  (() => { const r = run(['--tweaks', path('noprops.json')]); return r.code === 1 && /--overlay は必須/.test(r.err); })());
ok('exit 0 + usage on --help', (() => { const r = run(['--help']); return r.code === 0 && /Usage:/.test(r.out); })());

// 存在しない overlay は「新規に作る」（エラーにしない）
const ovNew = path('brand_new.overlay.json');
const rNew = run(['--overlay', ovNew, '--proposals', PROPOSALS, '--decisions', path('all.decisions.json')]);
ok('a not-yet-existing overlay is created rather than erroring (first round of a conversation)',
  rNew.code === 0 && existsSync(ovNew) && readJSON(ovNew).nodes.some((n) => n.id === 'E-reports'),
  `${rNew.code}`);
ok('a freshly created overlay only contains the sections the accepted ops actually needed',
  JSON.stringify(Object.keys(readJSON(ovNew))) === JSON.stringify(['nodes', 'edges', 'diagrams']),
  JSON.stringify(Object.keys(readJSON(ovNew))));

// ───────────── §44 手直しの取り込み（--tweaks） ─────────────
// 人がブラウザで生成図を動かした結果を overlay へ持ち帰る経路。見たい性質は 4 つ:
//  ① proposals/decisions が無くても使える（人の手直しだけの往復）
//  ② 同じビューへ**重なる**（前回の手直しが消えない）
//  ③ 冪等（2 回流してバイト同一）
//  ④ 触っていないものは 1 バイトも変えない
{
  const dir = join(WORK, 'tweaks');
  mkdirSync(dir, { recursive: true });
  const ov = join(dir, 'overlay.json');
  writeFileSync(ov, OVERLAY_SRC);
  const t1 = join(dir, 't1.json');
  writeFileSync(t1, JSON.stringify({
    diagrams: [{ meta: { id: 'overview' }, nodes: [{ id: 'a', x: 10, y: 20 }], edges: [{ id: 'e1', waypoints: [{ x: 1, y: 2 }] }] }],
  }, null, 1));

  const r1 = run(['--overlay', ov, '--tweaks', t1]);
  const after1 = readJSON(ov);
  const view1 = after1.diagrams.find((d) => d.meta.id === 'overview');
  ok('§44: --tweaks works on its own (no --proposals/--decisions) — a human tweak is its own round trip',
    r1.code === 0 && view1?.nodes?.length === 1 && view1.nodes[0].x === 10 && view1.edges[0].waypoints[0].y === 2,
    `code=${r1.code} ${JSON.stringify(view1?.nodes)}`);
  ok('§44: the existing view keeps the fields it already had (select/layout are not wiped by a tweak)',
    view1.select?.depth === 2 && view1.layout?.algorithm === 'tree', JSON.stringify({ select: view1.select, layout: view1.layout }));

  // ② 別のノードを動かしても前回の手直しが残る（丸ごと置換ではなく重ね）
  const t2 = join(dir, 't2.json');
  writeFileSync(t2, JSON.stringify({ diagrams: [{ meta: { id: 'overview' }, nodes: [{ id: 'b', x: 99, y: 98 }] }] }, null, 1));
  run(['--overlay', ov, '--tweaks', t2]);
  const view2 = readJSON(ov).diagrams.find((d) => d.meta.id === 'overview');
  ok('§44: a second tweak MERGES — the earlier one is still there (mergeDiagramInto would have replaced the whole view)',
    view2.nodes.length === 2 && view2.nodes.some((n) => n.id === 'a' && n.x === 10) && view2.nodes.some((n) => n.id === 'b' && n.x === 99),
    JSON.stringify(view2.nodes));

  // ③ 冪等
  const before = readText(ov);
  run(['--overlay', ov, '--tweaks', t2]);
  ok('§44: applying the same tweak twice leaves the overlay byte-identical (idempotent)', readText(ov) === before);

  // ④ 触っていないセクションは不変
  ok('§44: sections the tweak does not mention are untouched (nodes/edges of the overlay itself)',
    readJSON(ov).nodes.length === 1 && readJSON(ov).edges.length === 1);

  // 新しいビューへの手直しは、そのビューのエントリを作って入る
  const t3 = join(dir, 't3.json');
  writeFileSync(t3, JSON.stringify({ diagrams: [{ meta: { id: 'brand_new' }, nodes: [{ id: 'z', x: 1, y: 1 }] }] }, null, 1));
  run(['--overlay', ov, '--tweaks', t3]);
  const v3 = readJSON(ov).diagrams.find((d) => d.meta.id === 'brand_new');
  ok('§44: a tweak on a view the overlay has never seen creates that entry (nothing else is disturbed)',
    !!v3 && v3.nodes[0].id === 'z' && readJSON(ov).diagrams.length === 2, JSON.stringify(v3));

  // 壊れた入力は exit 1（黙って無視しない）
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, JSON.stringify({ nope: true }));
  const rb = run(['--overlay', ov, '--tweaks', bad]);
  ok('§44: a tweak file without diagrams[] fails loudly instead of silently doing nothing',
    rb.code === 1 && /diagrams\[\]/.test(rb.err), `code=${rb.code}`);
}

// ───────────── §48 人が描いた図を丸ごと取り込む（--views） ─────────────
{
  const dir = join(WORK, 'views');
  mkdirSync(dir, { recursive: true });
  const ov = join(dir, 'overlay.json');
  writeFileSync(ov, JSON.stringify({ entities: [], diagrams: [{ meta: { id: 'keep_me' }, nodes: [{ id: 'k', x: 1, y: 2 }] }] }, null, 1) + '\n');
  const view = { meta: { id: 'my_flow', title: '私の流れ' }, layers: [{ id: 'base' }],
    nodes: [{ id: 'a', label: 'A', x: 0, y: 0, w: 120, h: 50 }, { id: 'b', label: 'B', x: 200, y: 0, w: 120, h: 50 }],
    edges: [{ id: 'e1', from: 'a', to: 'b', label: 'つながる' }], groups: [] };
  const v1 = join(dir, 'v1.json');
  writeFileSync(v1, JSON.stringify({ diagrams: [view] }));
  const r1 = run(['--overlay', ov, '--views', v1]);
  const o1 = JSON.parse(readFileSync(ov, 'utf8'));
  const got = o1.diagrams.find((d) => d.meta.id === 'my_flow');
  ok('§48: --views adds a hand-drawn view WHOLE (nodes, edges, title) on its own, leaving other views untouched',
    r1.code === 0 && got && got.meta.title === '私の流れ' && got.nodes.length === 2 && got.edges.length === 1
    && o1.diagrams.some((d) => d.meta.id === 'keep_me' && d.nodes[0].x === 1), `code=${r1.code} ${r1.err.slice(0, 160)}`);

  const r2 = run(['--overlay', ov, '--views', v1]);
  ok('§48: the same id again is REFUSED without --replace (a silent overwrite would lose the earlier drawing)',
    r2.code === 1 && /--replace/.test(r2.err), `code=${r2.code}`);

  const v2 = join(dir, 'v2.json');
  writeFileSync(v2, JSON.stringify({ diagrams: [{ ...view, nodes: [view.nodes[0]], edges: [] }] }));
  const r3 = run(['--overlay', ov, '--views', v2, '--replace']);
  const o3 = JSON.parse(readFileSync(ov, 'utf8'));
  ok('§48: --replace swaps the whole view (a redrawn view comes back as it is now, not merged with the old one)',
    r3.code === 0 && o3.diagrams.filter((d) => d.meta.id === 'my_flow').length === 1
    && o3.diagrams.find((d) => d.meta.id === 'my_flow').nodes.length === 1, `code=${r3.code}`);

  const vg = join(dir, 'gen.json');
  writeFileSync(vg, JSON.stringify({ diagrams: [{ meta: { id: 'auto_x', generated: true }, select: { rels: ['imports'] }, nodes: [{ id: 'z' }] }] }));
  const r4 = run(['--overlay', ov, '--views', vg]);
  ok('§48: a generated view (select / meta.generated) is refused — those are built by the extractor, not stored',
    r4.code === 1 && /生成図/.test(r4.err), `code=${r4.code}`);
}

// ────────────────────────────── 結果 ──────────────────────────────

const fails = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
