// 立ち上げの通し試験（v1.2.0）: 空のリポジトリ・v1.0.0 から・v1.1.0 から の 3 通り。
//   一時フォルダに git リポジトリを作り、このスキルを写して auto.mjs setup を回す。依存ゼロ。
//   node tests/test_setup_e2e.mjs
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..');
const results = []; const ok = (name, pass, extra = '') => results.push({ name, pass: !!pass, extra });
const H = 'tazuna/hub';
function repo(label) {
  const r = mkdtempSync(join(tmpdir(), `tazuna-e2e-${label}-`));
  execFileSync('git', ['init', '-q', '-b', 'main', r]);
  cpSync(SKILL, join(r, '.claude/skills/tazuna-auto'), { recursive: true });
  return r;
}
const auto = (r, ...args) => spawnSync('node', ['.claude/skills/tazuna-auto/bin/auto.mjs', ...args], { cwd: r, encoding: 'utf8' });
const J = (r, f) => JSON.parse(readFileSync(join(r, f), 'utf8'));
const W = (r, f, v) => { mkdirSync(dirname(join(r, f)), { recursive: true }); writeFileSync(join(r, f), typeof v === 'string' ? v : `${JSON.stringify(v, null, 2)}\n`); };

// ① 空のリポジトリ: 既定（★）で全部入り
{
  const r = repo('empty');
  const pv = auto(r, 'setup', '--dir', H, '--defaults', '--preview');
  ok('空: --preview は変わるものを並べ、何も書かない', /変わるもの/.test(pv.stdout) && /delegation\.json/.test(pv.stdout) && !existsSync(join(r, H, 'setup.json')), pv.stdout.slice(-400));
  const w = auto(r, 'setup', '--dir', H, '--defaults', '--write');
  ok('空: setup --defaults --write が 0', w.status === 0, w.stderr || w.stdout.slice(-300));
  const su = J(r, `${H}/setup.json`);
  ok('空: setup.json に版と新しい問いの答え（project・roles・preset・explainer）', su.version === '1.2.0' && su.answers.project === 'tazuna' && su.answers.roles === 'all' && su.answers.preset === 'standard' && su.answers.explainer === 'on', JSON.stringify(su.answers));
  const reg = J(r, `${H}/registry.json`);
  ok('空: registry.json に P1 と 7 役（品質担当を含む）', reg.projects.length === 1 && reg.projects[0].code === 'P1' && reg.projects[0].threads.length === 7, JSON.stringify(reg).slice(0, 200));
  ok('空: registry の新しいプロジェクトに wake（番人の名残）を書かない', reg.projects[0].wake === undefined, JSON.stringify(reg.projects[0].wake));
  const del = J(r, `${H}/delegation.json`);
  ok('空: delegation.json は標準 24 件から duet だけの 2 件を除いた 22 件', del.items.length === 22 && !del.items.some((x) => x.id === 'secretary-press'), String(del.items.length));
  const md = readFileSync(join(r, 'CLAUDE.md'), 'utf8');
  ok('空: CLAUDE.md の印の間に決まりの節', /tazuna:auto:start/.test(md) && /### 研究の案件/.test(md) && /tazuna:auto:end/.test(md));
  ok('空: CLAUDE.md の印の間にスレッドの書き方（カードの id をそのまま answered へ・waiting にカードの id）', /### スレッドのステータスとカード/.test(md) && /カードの id をそのまま/.test(md));
  const dl = auto(r, 'delegation', '--dir', H);
  ok('空: auto.mjs delegation が通る（見出しの実在まで）', dl.status === 0, dl.stdout.slice(-300));
  ok('空: operations.json・ops のひな形が置かれ、受け取り箱に seen', J(r, `${H}/operations.json`).duties.find((d) => d.id === 'inbox').seen === 'handoff' && existsSync(join(r, H, 'ops/hub-duty.md')));
  ok('空: auto.mjs threads・ops が通る', auto(r, 'threads', '--dir', H).status === 0 && auto(r, 'ops', '--dir', H).status !== 2);
  auto(r, 'init', 'demo', '--dir', H);
  ok('空: 新しい案件の brief.yaml に常駐説明者（keep_going）', /^keep_going: \{ every_minutes: 55, per_day: 8/m.test(readFileSync(join(r, H, 'demo/brief.yaml'), 'utf8')));
  const again = auto(r, 'setup', '--dir', H, '--write');
  ok('空: もう一度 --write しても registry・delegation・CLAUDE.md は変わらない', !/registry\.json|delegation\.json|CLAUDE\.md/.test(again.stdout.split('## 変えたもの')[1] || ''), again.stdout.slice(-300));
  { // 前の版（v1.2.4）の節は差し替える: 古い行が消え、定期実行の名前の決まりが 1 つだけ入る。人の文と他の節は残る
    const old = readFileSync(join(r, 'CLAUDE.md'), 'utf8').replace(/### スレッドのステータスとカード\n[\s\S]*?(?=\n### |<!-- tazuna:auto:end)/, '### スレッドのステータスとカード\n\n- 古い 1 行\n');
    W(r, 'CLAUDE.md', `# 人の文\n\n${old}`);
    auto(r, 'setup', '--dir', H, '--defaults', '--write');
    const nw = readFileSync(join(r, 'CLAUDE.md'), 'utf8');
    ok('空: 前の版の「スレッドのステータスとカード」は差し替わる（古い行が消え、定期実行の名前が 1 回・人の文と研究の節は残る）', !/古い 1 行/.test(nw) && (nw.match(/\[Scheduled\] <プロジェクトの番号>/g) || []).length === 1 && nw.startsWith('# 人の文') && /### 研究の案件/.test(nw), nw.slice(-600));
  }
  auto(r, 'setup', '--dir', H, '--answer', 'explainer=off');
  auto(r, 'init', 'demo2', '--dir', H);
  ok('空: 常駐説明者を off に選び直すと、新しい案件に keep_going を書かない', !/keep_going/.test(readFileSync(join(r, H, 'demo2/brief.yaml'), 'utf8').replace(/^#.*$/mg, '')));
  const sm = auto(r, 'setup', '--dir', H, '--answer', 'preset=small');
  ok('空: 承認条件を控えめに選び直すと delegation は 9 件・CLAUDE.md の印の間も置き換わる', J(r, `${H}/delegation.json`).items.length === 9 && !/### 研究の案件/.test(readFileSync(join(r, 'CLAUDE.md'), 'utf8')), sm.stdout.slice(-300));
  rmSync(r, { recursive: true, force: true });
}

// ② v1.0.0 から: setup.json が無く、人が作った operations・room・registry・delegation・CLAUDE.md がある
{
  const r = repo('v100');
  W(r, `${H}/operations.json`, { projects: [{ code: 'P0', name: '運用', instruction: 'ops/P0.md' }], duties: [] });
  W(r, `${H}/room.json`, { title: '私のダッシュボード', page_base: 'https://example.invalid/room/', reply_script: '/x.js' });
  const reg0 = { projects: [{ id: 'mine', code: 'P2', name: '私の仕事', threads: [{ role: '統括', code: 'P2-00', kind: 'role' }] }] };
  W(r, `${H}/registry.json`, reg0);
  const del0 = { note: '人が書いた表', items: [{ id: 'mine', what: '私の決まり', who: '統括', kind: 'merge', since: '2026-11-01', by: '人', check: 'x', stop: 'y' }] };
  W(r, `${H}/delegation.json`, del0);
  W(r, 'CLAUDE.md', '# 私の指示\n');
  const look = auto(r, 'setup', '--dir', H);
  ok('v1.0.0: 0 いまを調べる が既にある設定から答えを引き継ぐ', /いまを調べる/.test(look.stdout) && /dashboard = cloud/.test(look.stdout) && /roles = keep/.test(look.stdout) && /preset = keep/.test(look.stdout) && /project = 私の仕事/.test(look.stdout), look.stdout.slice(0, 600));
  ok('v1.0.0: 見るだけでは何も書かない', !existsSync(join(r, H, 'setup.json')));
  const w = auto(r, 'setup', '--dir', H, '--defaults', '--write');
  ok('v1.0.0: --defaults --write が 0', w.status === 0, w.stderr);
  const md1 = readFileSync(join(r, 'CLAUDE.md'), 'utf8');
  ok('v1.0.0: registry・delegation・room.json は人が書いたまま、CLAUDE.md は人の文の後ろに印の間（スレッドの書き方だけ）を足す', JSON.stringify(J(r, `${H}/registry.json`)) === JSON.stringify(reg0) && JSON.stringify(J(r, `${H}/delegation.json`)) === JSON.stringify(del0) && J(r, `${H}/room.json`).title === '私のダッシュボード' && md1.startsWith('# 私の指示\n') && /### スレッドのステータスとカード/.test(md1) && !/### 研究の案件/.test(md1), md1.slice(0, 300));
  const rr = auto(r, 'setup', '--dir', H, '--answer', 'roles=all');
  const reg1 = J(r, `${H}/registry.json`);
  ok('v1.0.0: 役を選び直すと、無い役だけを足す（人の役は残す・番号は P2）', reg1.projects[0].threads[0].role === '統括' && reg1.projects[0].threads.length === 7 && reg1.projects[0].threads.some((t) => t.code === 'P2-40'), rr.stdout.slice(-300));
  rmSync(r, { recursive: true, force: true });
}

// ③ v1.1.0 から: setup.json（6 問の答え・版なし）がある → 新しい問いだけを聞く
{
  const r = repo('v110');
  const old = { answers: { use: 'auto', leads: 'local', schedule: 'local', dashboard: 'workstation', receiver: 'server', secretary: 'duet' }, server: { host: '0.0.0.0', port: 9000, allow: ['10.0.0.5'] }, places: [{ id: 'secb', node: 'secb', role: '秘書への連絡', where: '人が決めた', store: 'x', seen: 'manual', keep: true }] };
  W(r, `${H}/setup.json`, old);
  const nx = JSON.parse(auto(r, 'setup', '--dir', H, '--json').stdout);
  ok('v1.1.0: 次に聞くのは新しい問い（wake）', nx.next && nx.next.id === 'wake', JSON.stringify(nx.next));
  const w = auto(r, 'setup', '--dir', H, '--answer', 'wake=fire,project=会社の研究,roles=research,preset=standard,explainer=light');
  const su = J(r, `${H}/setup.json`);
  ok('v1.1.0: 古い答え・server・keep の行はそのまま', su.answers.leads === 'local' && su.answers.dashboard === 'workstation' && su.server.port === 9000 && su.server.allow[0] === '10.0.0.5' && su.places.find((p) => p.id === 'secb').where === '人が決めた', JSON.stringify(su).slice(0, 300));
  ok('v1.1.0: 研究の役（＋品質担当）の registry と、duet の件を含む delegation 24 件', J(r, `${H}/registry.json`).projects[0].threads.length === 4 && J(r, `${H}/delegation.json`).items.length === 24, w.stdout.slice(-300));
  ok('v1.1.0: 手元のサーバーなので room.json に approve: true', J(r, `${H}/room.json`).approve === true);
  auto(r, 'init', 'demo', '--dir', H);
  ok('v1.1.0: 控えめの常駐説明者（2 時間おき・4 回）', /^keep_going: \{ every_hours: 2, per_day: 4/m.test(readFileSync(join(r, H, 'demo/brief.yaml'), 'utf8')));
  rmSync(r, { recursive: true, force: true });
}

const failed = results.filter((x) => !x.pass);
for (const x of results) console.log(`${x.pass ? '✓' : '✗'} ${x.name}${x.pass || !x.extra ? '' : `\n    ${x.extra}`}`);
console.log(`\n${results.length - failed.length}/${results.length} 件`);
process.exit(failed.length ? 1 : 0);
