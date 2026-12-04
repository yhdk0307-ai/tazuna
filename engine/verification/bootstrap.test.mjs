#!/usr/bin/env node
// bootstrap.test.mjs — bin/bootstrap.mjs（§22 対話ブートストラップ）の回帰検証
//
// 使い方: cd tools/tazuna/engine && node verification/bootstrap.test.mjs
// 依存ゼロ（node:fs / node:path / node:child_process / node:os のみ）。
//
// 守るのは 8 つ:
//  ① プリセットの 3 層がそのまま宣言になり、**先頭が第1層（土台）**
//  ② 対話が見せる候補と extract が実際に出す第1階層が**一致する**
//     （ここがずれると「スコープにしますか」と聞いたフォルダを extract が 1 件も出さない）
//  ③ 出した rules がそのまま extract を通り、層・帯つきの要約図になる
//  ④ 更新モードは既存を壊さず、**増えた分だけ**足す
//  ⑤ 決定的（同じ入力なら 2 回ともバイト同一）
//  ⑥ §22.7 INDEX: 索引文書から拾った候補を選ぶと、複数フォルダにまたがるスコープになり、
//     宣言順（先に置く）のおかげでフォルダ確認が「もう入っている」と自動で判定する
//  ⑦ §22.7 の宣言順チェック: 索引文書由来の2スコープが入れ子なのに宣言順が逆だと警告が出る
//  ⑧ §22.8 GLOBALS: visibility/externals/relations(references・publishes)/hrefs/sourceRoot を
//     対話が聞き、書いた rules がそのまま extract を通って公開範囲・配信マップ・href に反映される
//  ⑨ §22.9 VERIFY: 書いた直後に実際に抽出を走らせ、§30 の意味の警告をその場で見せる

import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = join(HERE, '..');
const BOOTSTRAP = join(ENGINE_DIR, 'bin', 'bootstrap.mjs');
const EXTRACT = join(ENGINE_DIR, 'bin', 'extract.mjs');

// 作業場所: 環境変数 DE_SCRATCHPAD があればそこ、無ければ OS の一時フォルダ（どの PC でもそのまま動く）。
const SCRATCHPAD = process.env.DE_SCRATCHPAD && existsSync(process.env.DE_SCRATCHPAD) ? process.env.DE_SCRATCHPAD : tmpdir();
// ⚠ 対象リポジトリと出力は**別の場所**に置く。出力を対象の中に書くと 2 回目の走査が
//    1 回目の出力を拾い、「決定的か」の検査が自分の副作用で落ちる（extract.test.mjs で 2 回踏んだ罠）。
const FIXTURE = join(SCRATCHPAD, 'bootstrap_fixture');
const OUTDIR = join(SCRATCHPAD, 'bootstrap_out');

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const run = (args) => execFileSync('node', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// ────────────────────────────── 対象リポジトリ（Web アプリの形）──────────────────────────────
rmSync(FIXTURE, { recursive: true, force: true });
rmSync(OUTDIR, { recursive: true, force: true });
mkdirSync(OUTDIR, { recursive: true });
const put = (rel, body) => {
  mkdirSync(dirname(join(FIXTURE, rel)), { recursive: true });
  writeFileSync(join(FIXTURE, rel), body);
};
// FOUNDATION 相当
put('.github/workflows/ci.yml', 'name: ci\n');
put('docs/design.md', '# Design\n\n設計メモ。\n');
put('docs/ops.md', '# Ops\n\n運用メモ。\n');
// BACKEND 相当
put('server/index.js', "import { db } from './db.js';\nexport default db;\n");
put('server/db.js', 'export const db = 1;\n');
put('server/routes.js', "import { db } from './db.js';\nexport const routes = [db];\n");
// FRONTEND 相当
put('web/main.js', "import { view } from './view.js';\nexport default view;\n");
put('web/view.js', 'export const view = 2;\n');
put('web/style.css', 'body{}\n');
// 追跡外（.gitignore）— 候補に出てはいけない
put('.gitignore', 'tmp_build/\n');
put('tmp_build/out.js', '// generated\n');

// ────────────────────────────── ① 新規（webapp プリセット）──────────────────────────────
const rulesA = join(OUTDIR, 'rules_a.json');
const logA = run([BOOTSTRAP, FIXTURE, '--preset', 'webapp', '--yes', '--out', rulesA]);
const A = JSON.parse(readFileSync(rulesA, 'utf8'));

ok('§22: the chosen preset\'s three layers become summaries[].layers verbatim, first = the bottom layer',
  JSON.stringify(A.summaries?.[0]?.layers) === JSON.stringify(['FOUNDATION', 'BACKEND', 'FRONTEND']),
  JSON.stringify(A.summaries?.[0]?.layers));

const idsA = (A.scopes || []).map((s) => s.id).sort();
ok('§22: every first-level folder with content becomes a scope proposal (the interview offers them; --yes accepts the defaults)',
  idsA.includes('server') && idsA.includes('web') && idsA.includes('docs'), idsA.join(','));

ok('§22: a .gitignore\'d folder is NOT offered as a scope — the interview must not ask about something the extractor will never emit',
  // §4b VERIFY (§22.9) legitimately names the exclude RULE pattern in its coverage summary
  // (that's §27/§28's design, pre-dating this change — a pattern name, not a file name), so this
  // check is scoped to the interview transcript itself (before [4b/4]), not the whole log.
  !idsA.includes('tmp_build') && !logA.split('[4b/4]')[0].includes('tmp_build'), idsA.join(','));

const layerOf = (id) => (A.scopes || []).find((s) => s.id === id)?.layer;
ok('§22: the name hints put the obvious folders on the obvious layer (a starting point the interview shows, not a decision it makes)',
  layerOf('server') === 'BACKEND' && layerOf('web') === 'FRONTEND' && layerOf('docs') === 'FOUNDATION',
  JSON.stringify({ server: layerOf('server'), web: layerOf('web'), docs: layerOf('docs') }));

// ⚠ ここは一度「スコープごとに layer: タグのロールを生やす」ことを検査していたが、**主張が誤りだった**。
//   要約図に出るのはスコープノードで、その層タグは applyScopes が scopes[].layer から直接付ける。
//   roles を全部消しても層 3 枚・帯 3 枚がそのまま出る（下の検査がそれを固定する）。
//   しかも extract は一致した全ルールの tags を合併するので、手書きの層タグと二重になっていた。
ok('§22: the interview does NOT write into roles — roles is where the human declares types/icons/tags, and the scope\'s layer already reaches the figure through scopes[].layer',
  !('roles' in A) || (A.roles || []).length === 0, JSON.stringify(A.roles));

// ────────────────────────────── ② 候補と extract の第1階層が一致する ──────────────────────────
const graphA = join(OUTDIR, 'graph_a.json');
run([EXTRACT, FIXTURE, '--rules', rulesA, '--out', graphA, '--no-descriptions']);
const GA = JSON.parse(readFileSync(graphA, 'utf8'));
const extractTops = GA.graph.nodes.filter((n) => n.parent === '.').map((n) => n.id).sort();
// 対話のログに出た第1階層（[1/4] の走査ブロック）
// ⚠ 絵文字は UTF-16 のサロゲートペアなので、文字クラスに入れるには u フラグが要る。
//    付け忘れると [📁📄] が「サロゲートの片割れ」として扱われ、1 行も一致しない（実際に空配列になった）。
const scanTops = logA.split('\n')
  .filter((l) => /^ {4}[📁📄] /u.test(l))
  .map((l) => l.trim().replace(/^[📁📄]\s+/u, '').split(/\s{2,}/)[0])
  .sort();
ok('§22: the first-level entries the interview shows are EXACTLY the ones the extractor emits — same exclude rules, same glob implementation (bin/lib/glob.mjs)',
  JSON.stringify(scanTops) === JSON.stringify(extractTops),
  JSON.stringify({ interview: scanTops, extract: extractTops }));

// ────────────────────────────── ③ 出した rules がそのまま図になる ──────────────────────────
const viewA = (GA.diagrams || []).find((d) => d.meta.id === 'overview_auto');
ok('§22: the generated rules go straight through extract into a summary view (the interview writes rules, the extractor draws — no hand step in between)',
  !!viewA && viewA.meta.generated === true, JSON.stringify(viewA?.meta?.id));
ok('§22: the layers reach the figure through scopes[].layer alone (applyScopes tags the scope node) — no roles entry is involved, which is why the interview can leave roles untouched',
  (GA.graph.nodes.filter((n) => n.id.startsWith('~scope/')))
    .every((n) => (n.tags || []).some((t) => t.startsWith('layer:'))),
  JSON.stringify(GA.graph.nodes.filter((n) => n.id.startsWith('~scope/')).map((n) => [n.id, n.tags])));

ok('§22: that view carries the declared layers and a plate per layer, so the three-layer reading is there from the first run',
  JSON.stringify((viewA?.layers || []).map((l) => l.id)) === JSON.stringify(['FOUNDATION', 'BACKEND', 'FRONTEND'])
  && (viewA?.groups || []).filter((g) => g.kind === 'platform').length >= 2,
  JSON.stringify({ layers: (viewA?.layers || []).map((l) => l.id), plates: (viewA?.groups || []).filter((g) => g.kind === 'platform').map((g) => g.layer) }));

// ────────────────────────────── ④ 更新は差分だけ ──────────────────────────────────────────
put('workers/queue.js', 'export const queue = [];\n');
put('workers/retry.js', 'export const retry = 1;\n');
const rulesB = join(OUTDIR, 'rules_b.json');
writeFileSync(rulesB, readFileSync(rulesA, 'utf8'));
const logB = run([BOOTSTRAP, FIXTURE, '--rules', rulesB, '--yes']);
const B = JSON.parse(readFileSync(rulesB, 'utf8'));

ok('§22: update mode asks ONLY about what is not covered by an existing scope',
  logB.includes('workers') && !logB.includes('\n  📁 server') && !logB.includes('\n  📁 web'),
  logB.split('[3/4]')[1]?.slice(0, 240));

ok('§22: the new folder is appended as a scope and every existing scope keeps its id, name and layer (ids are what you point at from chat — they must not move)',
  B.scopes.some((s) => s.id === 'workers')
  && A.scopes.every((a) => B.scopes.some((b) => b.id === a.id && b.name === a.name && b.layer === a.layer)),
  JSON.stringify(B.scopes.map((s) => [s.id, s.layer])));

ok('§22: update mode keeps the layer declaration as-is (re-asking would let an unrelated run silently reorder the stack)',
  JSON.stringify(B.summaries[0].layers) === JSON.stringify(A.summaries[0].layers)
  && logB.includes('既存の宣言をそのまま使います'),
  JSON.stringify(B.summaries[0].layers));

ok('§22: a second update with nothing new leaves the file untouched and says so (re-running must not churn the file, or an empty git diff looks like a change)',
  (() => {
    const before = readFileSync(rulesB, 'utf8');
    const log = run([BOOTSTRAP, FIXTURE, '--rules', rulesB, '--yes']);
    return readFileSync(rulesB, 'utf8') === before && log.includes('変更なし（書き換えていません）');
  })(), '');

// 手で書いた rules（整形の癖が違う・コメントキー入り）に対しても、中身が同じなら書き換えない。
// ⚠ 一度これを**テキスト比較**にしていて、ある実リポジトリの手書き rules に対して毎回書き換わっていた。
//    さらに当時は scopes のキーを並べ替え、summaries の title を末尾へ飛ばしていたので、
//    「何も増えていない更新」の git 差分が意味の無い行の入れ替えで埋まった。
ok('§22: a hand-written rules file (different indentation, _comment_ keys, its own key order) is left untouched when nothing changed — the comparison is on CONTENT, and the interview does not reorder keys',
  (() => {
    const hand = join(OUTDIR, 'rules_hand.json');
    const src = JSON.parse(readFileSync(rulesB, 'utf8'));
    // 人が書いたような形にする: コメントキー・4 スペース・scopes のキー順を入れ替え
    const handObj = { _comment: 'hand written', ...src };
    handObj.scopes = handObj.scopes.map((s) => ({ id: s.id, layer: s.layer, name: s.name, include: s.include, ...(s.description ? { description: s.description } : {}) }));
    const before = JSON.stringify(handObj, null, 4) + '\n';
    writeFileSync(hand, before);
    const log = run([BOOTSTRAP, FIXTURE, '--rules', hand, '--yes']);
    return readFileSync(hand, 'utf8') === before && log.includes('変更なし（書き換えていません）');
  })(), '');

// ────────────────────────────── ⑤ 決定的 ──────────────────────────────────────────────────
const rulesC = join(OUTDIR, 'rules_c.json');
const rulesD = join(OUTDIR, 'rules_d.json');
run([BOOTSTRAP, FIXTURE, '--preset', 'webapp', '--yes', '--out', rulesC]);
run([BOOTSTRAP, FIXTURE, '--preset', 'webapp', '--yes', '--out', rulesD]);
ok('§22: two runs over the same tree produce byte-identical rules (ties broken by size then id, never by directory iteration order)',
  readFileSync(rulesC, 'utf8') === readFileSync(rulesD, 'utf8'), '');

// custom プリセット: 段の名前を自分で決められる
const rulesE = join(OUTDIR, 'rules_e.json');
run([BOOTSTRAP, FIXTURE, '--preset', 'embedded', '--yes', '--out', rulesE]);
ok('§22: the embedded preset declares SOURCES / ONTOLOGY / APPLICATIONS (the tool is not tied to one vocabulary)',
  JSON.stringify(JSON.parse(readFileSync(rulesE, 'utf8')).summaries[0].layers) === JSON.stringify(['SOURCES', 'ONTOLOGY', 'APPLICATIONS']), '');

// ────────────────────────────── ⑥ 実際に「答える」経路 ────────────────────────────────────
// --yes は既定を採るだけで、**質問に答える経路を 1 行も通らない**。そこが壊れていても
// 上の検査は全部通る。実際 rl.question を素で使っていたときは、パイプで流した 2 問目以降を
// 取りこぼして無限に待ち、--yes のテストだけが緑だった。
{
  const answers = [
    '3', '',                                       // preset=webapp / 段はそのまま
    '',                                             // §2b INDEX: 索引文書なし → スキップ
    'y', 'srv', 'Server', 'BACKEND', 'API とデータベース',
    'y', 'gw', 'Web Client', 'FRONTEND', 'ブラウザ側の画面',
    'n', 'n', 'n', 'n',                            // 残りは見送り
    '', '', '', '', '',                            // §3b GLOBALS: 全部スキップ（既定 private のまま）
  ].join('\n') + '\n';
  const rulesF = join(OUTDIR, 'rules_f.json');
  const log = execFileSync('node', [BOOTSTRAP, FIXTURE, '--out', rulesF],
    { encoding: 'utf8', input: answers, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
  const F = JSON.parse(readFileSync(rulesF, 'utf8'));
  ok('§22: the interview actually consumes piped answers to the end — id, display name, layer and description all come from what was typed, not from the defaults',
    F.scopes.length === 2
    && F.scopes[0].id === 'srv' && F.scopes[0].name === 'Server' && F.scopes[0].layer === 'BACKEND'
    && F.scopes[0].description === 'API とデータベース'
    && F.scopes[1].id === 'gw' && F.scopes[1].layer === 'FRONTEND',
    JSON.stringify(F.scopes.map((s) => [s.id, s.name, s.layer, s.description])));
  ok('§22: answering "n" really skips a candidate (the four declined folders are absent from the result)',
    !F.scopes.some((s) => ['docs', 'workers', 'github', 'gitignore'].includes(s.id)) && log.includes('[4/4]'),
    JSON.stringify(F.scopes.map((s) => s.id)));
  ok('§22.8: visibility defaults to private when the question is skipped (safe by default)',
    F.visibility === 'private', F.visibility);
  ok('§22.9: the interview runs a real extraction at the end and shows it (VERIFY step)',
    log.includes('[4b/4]') && log.includes('extract:') && log.includes('scope semantics'),
    log.split('[4b/4]')[1]?.slice(0, 200));
}

// 途中で入力が尽きても止まらない（残りは既定を採って最後まで走る）
{
  const rulesG = join(OUTDIR, 'rules_g.json');
  execFileSync('node', [BOOTSTRAP, FIXTURE, '--out', rulesG],
    { encoding: 'utf8', input: '2\n', stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
  const G = JSON.parse(readFileSync(rulesG, 'utf8'));
  ok('§22: if the input runs out mid-interview the run finishes on defaults instead of hanging (a half-written answer file must not wedge the tool)',
    JSON.stringify(G.summaries[0].layers) === JSON.stringify(['SOURCES', 'ONTOLOGY', 'APPLICATIONS'])
    && G.scopes.length > 0,
    JSON.stringify({ layers: G.summaries[0].layers, scopes: G.scopes.map((s) => s.id) }));
}

// ────────────────────────────── ⑦ §22.5 層の推測は「当てたのか勘なのか」を区別する ──────────
// ⚠ 以前は外したときも黙って第2層を返していた。新規プロジェクトで試したら成果物フォルダ（artifacts/）が
//    DEVELOPMENT に入り **PUBLISH の段が空のまま**図ができた — 推測が外れたことがどこにも
//    出ないので、人は直す機会すら持てなかった。
{
  const rulesU = join(OUTDIR, 'rules_unsure.json');
  const log = run([BOOTSTRAP, FIXTURE, '--preset', 'generic', '--yes', '--out', rulesU]);
  ok('§22.5 with --yes the run NAMES every folder whose layer was only a guess, instead of silently filing it under the middle layer',
    /層を推測で置いたものが \d+ 件/.test(log) && log.includes('workers'),
    (log.split('層を推測で置いたものが')[1] || '').slice(0, 120));

  // 対話では既定を出さずに必ず選ばせる（番号でも層名でも受ける）
  const answers = [
    '1', '',                       // preset=generic / 段はそのまま
    '',                             // §2b INDEX: スキップ
    'y', '', 'Server', '3', '',          // server: 子フォルダが無いので分割は聞かれない。推測できない → 3 (PUBLISH) を明示
    'n', 'n', 'n', 'n', 'n', 'n', 'n',
    '', '', '', '', '',             // §3b GLOBALS: 全部スキップ
  ].join('\n') + '\n';
  const rulesU2 = join(OUTDIR, 'rules_unsure2.json');
  const log2 = execFileSync('node', [BOOTSTRAP, FIXTURE, '--out', rulesU2],
    { encoding: 'utf8', input: answers, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
  const U2 = JSON.parse(readFileSync(rulesU2, 'utf8'));
  ok('§22.5 when the guess fails the interview offers NO default and takes the answer by number — a pre-filled default would look like the tool knew',
    log2.includes('層を推測できませんでした')
    && /どの層ですか？ 1=FOUNDATION \/ 2=DEVELOPMENT \/ 3=PUBLISH/.test(log2)
    && U2.scopes.find((s) => s.id === 'server')?.layer === 'PUBLISH',
    JSON.stringify(U2.scopes.map((s) => [s.id, s.layer])));
}

// ────────────────────────────── ⑧ §22.6 1 つのフォルダを複数のスコープに割る ──────────────
// ある実リポジトリの第1層は `.claude/skills/**` を `.claude/**` から切り出している。その形が対話から
// 出てこず rules を手で書くしかなかったので、インタビューに入れた。
{
  const SPLIT = join(SCRATCHPAD, 'bootstrap_split_fixture');
  rmSync(SPLIT, { recursive: true, force: true });
  const put2 = (rel, body) => { mkdirSync(dirname(join(SPLIT, rel)), { recursive: true }); writeFileSync(join(SPLIT, rel), body); };
  put2('.claude/rules/a.yaml', 'a: 1\n');
  put2('.claude/rules/b.yaml', 'b: 2\n');
  put2('.claude/skills/one.md', '# one\n');
  put2('.claude/skills/two.md', '# two\n');
  put2('src/main.js', 'export const m = 1;\n');

  const answers = [
    '1', '',                                        // preset=generic / 段はそのまま
    '',                                              // §2b INDEX: スキップ
    'y', 'skills',                                  // .claude を採る → skills を切り出す
    'skills', 'Skills & Agents', '1', '',           // 切り出した子
    'rules', 'Rules', '', '',                       // 親（残り）。.claude はヒントに当たるので既定 FOUNDATION
    'y', '', 'Sources', '2', '',                    // src
    '', '', '', '', '',                             // §3b GLOBALS: 全部スキップ
  ].join('\n') + '\n';
  const rulesS = join(OUTDIR, 'rules_split.json');
  const log = execFileSync('node', [BOOTSTRAP, SPLIT, '--out', rulesS],
    { encoding: 'utf8', input: answers, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
  const S = JSON.parse(readFileSync(rulesS, 'utf8'));
  const ids = S.scopes.map((s) => s.id);
  const inc = Object.fromEntries(S.scopes.map((s) => [s.id, s.include]));

  ok('§22.6 a first-level folder can be split into several scopes — the interview lists its children and takes the ones to carve out',
    log.includes('中に 2 個あります') && ids.includes('skills') && ids.includes('rules'),
    JSON.stringify(ids));

  ok('§22.6 the carved-out child is declared BEFORE the parent and keeps the sub-path, while the parent keeps the catch-all — scopes match in declaration order, so the other way round the parent would swallow the child whole',
    ids.indexOf('skills') < ids.indexOf('rules')
    && JSON.stringify(inc.skills) === JSON.stringify(['/.claude/skills/**'])
    && JSON.stringify(inc.rules) === JSON.stringify(['/.claude/**']),
    JSON.stringify({ order: ids, skills: inc.skills, rules: inc.rules }));

  // 宣言だけでなく**実際の割り当て**を見る（ここがずれたら図の箱の中身が入れ替わる）
  const outS = join(OUTDIR, 'graph_split.json');
  run([EXTRACT, SPLIT, '--rules', rulesS, '--out', outS, '--no-descriptions']);
  const GS = JSON.parse(readFileSync(outS, 'utf8'));
  const scopeOf = (p) => GS.graph.nodes.find((n) => n.props?.path === p)?.props?.scope;
  ok('§22.6 extraction really files the child\'s files under the child scope and everything else under the parent',
    scopeOf('.claude/skills/one.md') === 'skills' && scopeOf('.claude/rules/a.yaml') === 'rules',
    JSON.stringify({ skill: scopeOf('.claude/skills/one.md'), rule: scopeOf('.claude/rules/a.yaml') }));

  // ⚠ ログ全体で数える。`log.split('📁 src')[1]` は [1/4] の走査一覧の '📁 src' で切れてしまい、
  //    そのあとに続く .claude の分割質問まで拾ってしまう（最初そう書いて誤検出した）。
  const splitAsks = (log.match(/別々のスコープに分けたい/g) || []).length;
  ok('§22.6 only the folder that HAS two or more children is asked about splitting — src has one file and no children, so it is never asked',
    splitAsks === 1, `asked ${splitAsks} time(s)`);
}

// ────────────────────────────── ⑨ §22.7 INDEX（索引文書から箱の候補を拾う）──────────
// NEXT.md 項目7・穴1: 「何を1つの箱にすべきか」の助けが無い問題。ある実リポジトリで分かった正解は
// 「フォルダではなく、そのプロジェクト自身が持っている索引文書」だった。ここでは CLAUDE.md の
// サブシステム表を模した README.md を用意し、そこから拾った候補が**複数フォルダにまたがる
// スコープ**になり、フォルダ確認がそれを二重に聞かないことを実際の CLI 経由で確認する。
{
  const IDX = join(SCRATCHPAD, 'bootstrap_index_fixture');
  rmSync(IDX, { recursive: true, force: true });
  const put3 = (rel, body) => { mkdirSync(dirname(join(IDX, rel)), { recursive: true }); writeFileSync(join(IDX, rel), body); };
  put3('README.md', [
    '# Demo', '', '## Subsystems', '',
    '| System | Summary |', '|---|---|',
    '| **CORE** | Engine and its plugin (`core/` and `extras/plugin.js`) |', '',
  ].join('\n'));
  put3('core/engine.js', 'export const engine = 1;\n');
  put3('core/util.js', 'export const util = 1;\n');
  put3('extras/plugin.js', 'export const plugin = 1;\n');
  put3('misc/notes.md', '# notes\n');

  const answers = [
    '1', '',                                  // preset=generic / 段はそのまま
    'README.md',                              // §2b: 見つかった索引文書をそのまま使う
    '1',                                       // 候補 "CORE" を選ぶ
    'core', 'CORE', '2', '/core/**, /extras/plugin.js', '',   // id/name/layer/include(複数)/desc
    'n', 'n',                                 // README.md 自身・misc は見送り（core/extras は自動で「もう入っている」）
    '', '', '', '', '',                       // §3b GLOBALS: 全部スキップ
  ].join('\n') + '\n';
  const rulesIdx = join(OUTDIR, 'rules_index.json');
  const log = execFileSync('node', [BOOTSTRAP, IDX, '--out', rulesIdx],
    { encoding: 'utf8', input: answers, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
  const IDXR = JSON.parse(readFileSync(rulesIdx, 'utf8'));

  ok('§22.7 the interview finds a candidate index document on its own and shows it',
    log.includes('見つかりました: README.md'), log.split('[2b/4]')[1]?.slice(0, 80));

  ok('§22.7 a table row with a bold first cell is picked up as a candidate WITH evidence (name, source line, snippet) — nothing is decided yet',
    /CORE.*— "\| \*\*CORE\*\*.*"\s+\(L7\)/.test(log),
    log.split('候補を拾いました')[1]?.split('\n')[1]);

  ok('§22.7 picking a candidate can span MULTIPLE folders in one scope (e.g. a notes scope = notes/ + ideas/ + artifacts/portfolio/ — the same shape)',
    JSON.stringify(IDXR.scopes.find((s) => s.id === 'core')?.include) === JSON.stringify(['/core/**', '/extras/plugin.js']),
    JSON.stringify(IDXR.scopes.map((s) => [s.id, s.include])));

  const askedSectionIdx = log.split('[3/4]')[1] || '';
  ok('§22.7 the index-doc scope is declared FIRST — the folder loop sees it is already covered and does not ask about core/ or extras/ again',
    IDXR.scopes[0].id === 'core' && IDXR.scopes.length === 1
    && log.includes('§2b で 1 件のスコープを先に置きました')
    && !askedSectionIdx.includes('📁 core ') && !askedSectionIdx.includes('📁 extras '),
    askedSectionIdx.slice(0, 200));

  // 割り当てが本当にそうなっているか（extract を通す）
  const graphIdx = join(OUTDIR, 'graph_index.json');
  execFileSync('node', [EXTRACT, IDX, '--rules', rulesIdx, '--out', graphIdx, '--no-descriptions'], { encoding: 'utf8' });
  const GI = JSON.parse(readFileSync(graphIdx, 'utf8'));
  const scopeOfI = (p) => GI.graph.nodes.find((n) => n.props?.path === p)?.props?.scope;
  ok('§22.7 extraction really assigns files from BOTH folders to the one scope, and leaves the unrelated folder unassigned',
    scopeOfI('core/engine.js') === 'core' && scopeOfI('extras/plugin.js') === 'core' && !scopeOfI('misc/notes.md'),
    JSON.stringify({ core: scopeOfI('core/engine.js'), extras: scopeOfI('extras/plugin.js'), misc: scopeOfI('misc/notes.md') }));
}

// ────────────────────────────── ⑩ §22.7 宣言順の警告（NEXT.md 項目7・穴1の⚠部分）──────────
// 索引文書から選んだ2つの候補が入れ子（SUB は ALL の内側）なのに、文書に出てきた順（ALL→SUB）で
// 選ぶと宣言順が逆になる。§22.6（1フォルダの分割）は子を必ず先に push するので自動で防げるが、
// §22.7 は include を人が手で書くため、**警告する**（自動で並べ替えない理由は checkScopeOrder
// の定義コメント参照）。
{
  const ORD = join(SCRATCHPAD, 'bootstrap_order_fixture');
  rmSync(ORD, { recursive: true, force: true });
  const put4 = (rel, body) => { mkdirSync(dirname(join(ORD, rel)), { recursive: true }); writeFileSync(join(ORD, rel), body); };
  put4('README.md', ['# Demo', '', '| System | Summary |', '|---|---|',
    '| **ALL** | everything (`app/`) |', '| **SUB** | just the auth part (`app/auth/`) |', ''].join('\n'));
  put4('app/main.js', 'export const m = 1;\n');
  put4('app/auth/login.js', 'export const login = 1;\n');

  const answers = [
    '1', '', 'README.md', '1,2',
    'all', 'ALL', '2', '/app/**', '',
    'sub', 'SUB', '2', '/app/auth/**', '',
    'n',                                       // README.md 自身は見送り
    '', '', '', '', '',                        // §3b GLOBALS: 全部スキップ
  ].join('\n') + '\n';
  const rulesOrd = join(OUTDIR, 'rules_order.json');
  const log = execFileSync('node', [BOOTSTRAP, ORD, '--out', rulesOrd],
    { encoding: 'utf8', input: answers, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });

  ok('§22.7 declaring a nested pair in doc order (broad THEN narrow) triggers the order warning, naming both ids and telling the human to move the narrow one earlier',
    /宣言順が怪しい組み合わせ/.test(log) && /'sub'.*'all'.*前へ動かしてください/.test(log),
    log.split('宣言順が怪しい組み合わせ')[1]?.split('\n')[1]);

  // §30（S4b VERIFY）も同じ事故を別の角度から検知する（belt-and-suspenders）——
  // 'sub' が実ファイルを1つも持たない（全部 'all' に吸われた）ことと include の重なりの両方。
  ok('§22.9 VERIFY independently catches the same mistake from the semantics side (0 files in \'sub\', include fully covered by \'all\')',
    /scope 'sub' \(SUB\) has only 0 file/.test(log) && /'sub''s include is fully covered by 'all'/.test(log),
    log.split('[4b/4]')[1]?.slice(0, 400));
}

// ────────────────────────────── ⑪ §22.8 GLOBALS（線・配信先・公開範囲・開き先）──────────────
// NEXT.md 項目7・穴2: relations/externals/hrefs/visibility/sourceRoot を一切聞いていなかった
// 問題。visibility・externals（baseUrl/public/name/description）・CI の配信マップからの
// publishes 自動検出・hrefs までを対話で作り、**それが本当に extract を通って公開範囲判定・
// href・配信の線に反映される**ところまで確認する（rules を書いて終わりにしない）。
{
  const GLB = join(SCRATCHPAD, 'bootstrap_globals_fixture');
  rmSync(GLB, { recursive: true, force: true });
  const put5 = (rel, body) => { mkdirSync(dirname(join(GLB, rel)), { recursive: true }); writeFileSync(join(GLB, rel), body); };
  put5('site/index.html', '<html></html>\n');
  put5('site/app.js', 'console.log(1)\n');
  put5('.github/workflows/deploy.yml', ['name: deploy', 'MAP:', '  site|mysite', ''].join('\n'));

  const answers = [
    '1', '', '',                                              // preset/layers/§2b(索引文書なし)
    'y', 'site', 'Site', '', '',                              // site を採る（層は既定 PUBLISH を採用: 'site' はヒント語）
    'n',                                                       // .github は見送り
    'public',                                                  // visibility
    'cdn', 'https://example.pages.dev/', 'y', 'CDN', 'test',   // externals.cdn
    '',                                                        // externals loop end
    '',                                                        // relations references: skip
    '.github/workflows/deploy.yml', 'cdn',                     // relations CI map → publishes
    'site/*', 'cdn', 'pub/site/${name}', '',                   // hrefs: 1件 → loop end
    '',                                                        // sourceRoot: skip
  ].join('\n') + '\n';
  const rulesG2 = join(OUTDIR, 'rules_globals.json');
  const log = execFileSync('node', [BOOTSTRAP, GLB, '--out', rulesG2],
    { encoding: 'utf8', input: answers, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });
  const G2 = JSON.parse(readFileSync(rulesG2, 'utf8'));

  ok('§22.8 visibility is asked and recorded verbatim (public here — the safe default private is covered by test ⑥)',
    G2.visibility === 'public', G2.visibility);

  ok('§22.8 an external is recorded with baseUrl/public/name/description, matching the shape rules.json already uses (§12.5/§13.4)',
    JSON.stringify(G2.externals?.cdn) === JSON.stringify({ baseUrl: 'https://example.pages.dev/', public: true, name: 'CDN', description: 'test' }),
    JSON.stringify(G2.externals));

  ok('§22.8 a CI file with "src|dest" lines is detected generically and turned into a publishes relation, WITH the caveat that this treats every matching line in the file as the same destination',
    G2.relations?.some((r) => r.rel === 'publishes' && r.match === '.github/workflows/deploy.yml' && r.to === 'cdn:$2')
    && /この検出はファイル内の該当行を\*\*全部同じ配信先\*\*として扱います/.test(log),
    JSON.stringify(G2.relations));

  ok('§22.8 an href is recorded against the chosen external\'s baseUrl (§12.1: never built with an empty URL)',
    JSON.stringify(G2.hrefs) === JSON.stringify([{ match: 'site/*', url: 'https://example.pages.dev/pub/site/${name}' }]),
    JSON.stringify(G2.hrefs));

  ok('§22.8 the summary view picks up includeExternals/externalsLayer once an external exists, and \'publishes\' joins its rels — otherwise externals declared here would never show on the one figure this tool draws',
    G2.summaries[0].includeExternals === true && G2.summaries[0].externalsLayer === 'PUBLISH'
    && G2.summaries[0].rels.includes('publishes'),
    JSON.stringify(G2.summaries[0]));

  // rules を書いて終わりにしない — 実際に extract を通し、公開範囲・href・配信の線が
  // 本当に反映されることを見る。
  const graphG2 = join(OUTDIR, 'graph_globals.json');
  const extractLog = execFileSync('node', [EXTRACT, GLB, '--rules', rulesG2, '--out', graphG2, '--no-descriptions'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const GG2 = JSON.parse(readFileSync(graphG2, 'utf8'));
  ok('§22.8 → §13: the rules this interview wrote really flip a node to public through extract (project.visibility=public + a public external baseUrl)',
    GG2.project?.visibility === 'public' && (GG2.project?.publicOrigins || []).includes('https://example.pages.dev'),
    JSON.stringify(GG2.project?.publicOrigins));
  ok('§22.8 → §26: the publishes relation this interview wrote really produces an edge (site → ~ext/cdn/mysite)',
    GG2.graph.edges.some((e) => e.rel === 'publishes' && e.to?.startsWith('~ext/cdn')),
    JSON.stringify(GG2.graph.edges.filter((e) => e.rel === 'publishes')));
  ok('§22.8 → §12: the href this interview wrote really lands on a node (site/index.html or site/app.js opens at the declared URL)',
    GG2.graph.nodes.some((n) => n.props?.path?.startsWith('site/') && n.props?.href?.startsWith('https://example.pages.dev/pub/site/')),
    JSON.stringify(GG2.graph.nodes.filter((n) => n.props?.path?.startsWith('site/')).map((n) => [n.props.path, n.props.href])));
  ok('§22.9 VERIFY reports the same visibility outcome in its own words, right there in the interview log',
    /visibility: project=public.*1 declared public origin/.test(extractLog) || /visibility: project=public/.test(log),
    log.split('[4b/4]')[1]?.slice(0, 300));
}

// ────────────── --exclude（走査の前に外す）／ --next-hint（締めの案内を包む側に譲る）──────────────
// 包む側（例: repo-map）が「このリポジトリの中身ではないもの」（配った道具・書き出した図）を外す口。
// 以前は包む側が後から rules を書き換えていたので、走査は道具のフォルダを数えたままスコープ候補に出していた。
{
  const rulesX = join(OUTDIR, 'rules_x.json');
  const logX = run([BOOTSTRAP, FIXTURE, '--preset', 'webapp', '--yes', '--out', rulesX,
    '--exclude', '/web/**', '--exclude', '/docs/ops.md', '--exclude', '/web/**', '--next-hint', 'run the wrapper build next']);
  const X = JSON.parse(readFileSync(rulesX, 'utf8'));
  const idsX = (X.scopes || []).map((s) => s.id);
  ok('bootstrap --exclude: the excluded folder is never offered as a scope (it is skipped BEFORE the scan), the rest still are',
    !idsX.includes('web') && idsX.includes('server') && idsX.includes('docs'), idsX.join(','));
  ok('bootstrap --exclude: the patterns are appended to rules.exclude once each (repeatable, de-duplicated) after the defaults, so extract leaves out the same files',
    X.exclude.filter((p) => p === '/web/**').length === 1 && X.exclude.includes('/docs/ops.md')
    && X.exclude.indexOf('/web/**') > X.exclude.indexOf('node_modules'), JSON.stringify(X.exclude));
  ok('bootstrap --exclude: the scan says what it left out', logX.includes('除外（--exclude）: /web/**, /docs/ops.md, /web/**'), logX.split('\n').find((l) => l.includes('--exclude')) || '');
  ok('bootstrap --next-hint: the wrapper\'s hint replaces the engine-relative "next commands" block',
    logX.includes('次: run the wrapper build next') && !logX.includes('次にこれを叩くと図ができます'), logX.split('[4/4]')[1]?.slice(0, 300));
  const logQ = run([BOOTSTRAP, FIXTURE, '--preset', 'webapp', '--yes', '--out', join(OUTDIR, 'rules_q.json'), '--next-hint', '']);
  ok('bootstrap --next-hint \'\': prints no closing hint at all', !logQ.includes('次にこれを叩くと図ができます') && !/\n\s*次: /.test(logQ));
  const shown = /node (\S*extract\.mjs) /.exec(logA)?.[1];
  ok('bootstrap without --next-hint: the closing hint names extract.mjs by a path that works from where it was run (resolves to the real extract.mjs from the cwd — not a bare bin/extract.mjs that only works inside the engine folder)',
    !!shown && resolve(process.cwd(), shown) === resolve(EXTRACT), String(shown));
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const fails = results.filter((r) => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
