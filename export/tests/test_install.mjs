#!/usr/bin/env node
// test_install.mjs — install.mjs の検査。一時フォルダに架空のパッケージと使う側のリポジトリを作って入れる・更新する。
//   node tools/tazuna/tests/test_install.mjs
// 依存ゼロ（Node 標準と git）。ネットワークには触れない。

import { spawnSync, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// 開発元では tools/tazuna/package/install.mjs、書き出した先では export/tests/ から見て ../../install.mjs
const INSTALL = [join(HERE, '..', 'package', 'install.mjs'), join(HERE, '..', '..', 'install.mjs')].find((p) => existsSync(p));
const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const TMP = mkdtempSync(join(tmpdir(), 'tazuna-install-test-'));
const write = (root, rel, body) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), body); };
const read = (root, rel) => readFileSync(join(root, rel), 'utf8');

// ── 架空のパッケージ ──
const PKG = join(TMP, 'pkg');
mkdirSync(PKG, { recursive: true });
copyFileSync(INSTALL, join(PKG, 'install.mjs'));
write(PKG, 'VERSION', '0.1.0\n');
write(PKG, 'engine/a.js', 'a1\n');
write(PKG, 'engine/b.js', 'b1\n');
write(PKG, 'docs/c.py', 'c1\n');

// ── 使う側のリポジトリ ──
const REPO = join(TMP, 'repo');
mkdirSync(REPO, { recursive: true });
execFileSync('git', ['init', '--quiet'], { cwd: REPO });
write(REPO, 'tazuna.config.json', '{"theme":"mine"}\n');

const run = (...args) => spawnSync(process.execPath, [join(PKG, 'install.mjs'), ...args], { cwd: REPO, encoding: 'utf8' });

// 1. 初めて入れる → 記録ができる
let r = run('--parts', 'engine,docs');
ok('導入は 0 で終わる', r.status === 0, r.stderr);
ok('ファイルが入る', read(REPO, 'tools/tazuna/engine/a.js') === 'a1\n');
const rec = JSON.parse(read(REPO, 'tools/tazuna/.installed.json'));
ok('記録に入れたファイルが全部ある', ['tools/tazuna/engine/a.js', 'tools/tazuna/engine/b.js', 'tools/tazuna/docs/c.py', 'tools/tazuna/VERSION'].every((f) => rec.files[f]));
ok('導入の後に上書きの注意が出る', /次の更新で上書きされます/.test(r.stdout));

// 2. 上流だけが変わった更新 → 警告なしで置き換わる
write(PKG, 'VERSION', '0.2.0\n');
write(PKG, 'engine/a.js', 'a2\n');
r = run('--update', '--yes', '--parts', 'engine,docs');
ok('上流だけの変更は止めない', r.status === 0 && !/手で変えた/.test(r.stdout), r.stdout + r.stderr);
ok('上流の変更が入る', read(REPO, 'tools/tazuna/engine/a.js') === 'a2\n');

// 3. 手で変えた・足したファイルがある更新 → 名指しして止める（何も書かない）
write(PKG, 'VERSION', '0.3.0\n');
write(PKG, 'engine/a.js', 'a3\n');
write(REPO, 'tools/tazuna/engine/b.js', 'b-mine\n');
write(REPO, 'tools/tazuna/docs/mine.py', 'mine\n');
r = run('--update', '--parts', 'engine,docs');
ok('見るだけでも名指しで出る', r.status === 0 && /変えた tools\/tazuna\/engine\/b\.js/.test(r.stdout) && /足した tools\/tazuna\/docs\/mine\.py/.test(r.stdout), r.stdout);
r = run('--update', '--yes', '--parts', 'engine,docs');
ok('--yes でも止める（4）', r.status === 4, `status=${r.status}`);
ok('止めたときは何も書かない', read(REPO, 'tools/tazuna/engine/a.js') === 'a2\n' && existsSync(join(REPO, 'tools/tazuna/docs/mine.py')));

// 4. --force なら置き換える・設定は触らない
r = run('--update', '--yes', '--force', '--parts', 'engine,docs');
ok('--force で置き換える', r.status === 0 && read(REPO, 'tools/tazuna/engine/b.js') === 'b1\n' && !existsSync(join(REPO, 'tools/tazuna/docs/mine.py')), r.stderr);
ok('tazuna.config.json はそのまま', read(REPO, 'tazuna.config.json') === '{"theme":"mine"}\n');
const rec2 = JSON.parse(read(REPO, 'tools/tazuna/.installed.json'));
ok('記録が新しい版になる', rec2.version === '0.3.0' && !rec2.files['tools/tazuna/docs/mine.py']);

// 5. 記録の無い古い導入 → 見分けられないと知らせる（止めない）
rmSync(join(REPO, 'tools/tazuna/.installed.json'));
write(PKG, 'engine/a.js', 'a4\n');
r = run('--update', '--parts', 'engine,docs');
ok('記録が無いときは見分けられないと出す', r.status === 0 && /見分けられません/.test(r.stdout), r.stdout);

// 6. CLAUDE.md の確認ゲートの節 — 印の間だけ書く・印の外は触らない・手の変更は止める
const REPO2 = join(TMP, 'repo2');
mkdirSync(REPO2, { recursive: true });
execFileSync('git', ['init', '--quiet'], { cwd: REPO2 });
write(REPO2, 'CLAUDE.md', '# 自分のメモ\n');
write(PKG, 'skills/tazuna-gate/SKILL.md', 'g1\n');
write(PKG, 'skills/tazuna-gate/CLAUDE_SECTION.md', '## 確認ゲート\n- 版1\n');
const run2 = (...args) => spawnSync(process.execPath, [join(PKG, 'install.mjs'), ...args], { cwd: REPO2, encoding: 'utf8' });
r = run2('--parts', 'skills');
let md = read(REPO2, 'CLAUDE.md');
ok('節が印つきで末尾に足される', r.status === 0 && md.startsWith('# 自分のメモ\n') && /tazuna:gate:start[\s\S]*- 版1\n<!-- tazuna:gate:end -->/.test(md), md + r.stderr);
write(REPO2, 'CLAUDE.md', md + '\n## 印の外の追記\n');
write(PKG, 'skills/tazuna-gate/CLAUDE_SECTION.md', '## 確認ゲート\n- 版2\n');
r = run2('--update', '--yes', '--parts', 'skills');
md = read(REPO2, 'CLAUDE.md');
ok('更新で印の間だけ置き換わる', r.status === 0 && /- 版2\n/.test(md) && !/- 版1/.test(md) && /## 印の外の追記/.test(md) && (md.match(/tazuna:gate:start/g) || []).length === 1, md + r.stderr);
write(REPO2, 'CLAUDE.md', md.replace('- 版2', '- 手で変えた'));
write(PKG, 'skills/tazuna-gate/CLAUDE_SECTION.md', '## 確認ゲート\n- 版3\n');
r = run2('--update', '--yes', '--parts', 'skills');
ok('印の間を手で変えていたら止める', r.status === 4 && /- 手で変えた/.test(read(REPO2, 'CLAUDE.md')), r.stdout);
r = run2('--update', '--yes', '--force', '--parts', 'skills');
ok('--force なら置き換える', r.status === 0 && /- 版3/.test(read(REPO2, 'CLAUDE.md')), r.stderr);
const REPO3 = join(TMP, 'repo3');
mkdirSync(REPO3, { recursive: true });
execFileSync('git', ['init', '--quiet'], { cwd: REPO3 });
r = spawnSync(process.execPath, [join(PKG, 'install.mjs'), '--parts', 'skills', '--no-claude-md'], { cwd: REPO3, encoding: 'utf8' });
ok('--no-claude-md なら CLAUDE.md を作らない', r.status === 0 && !existsSync(join(REPO3, 'CLAUDE.md')), r.stderr);

// 7. 新しい版でスキルが増えた更新（v0.3.x → v1.0.0 の形）→ 手の変更とみなさず、新しいフォルダごと入る
const REPO4 = join(TMP, 'repo4');
mkdirSync(REPO4, { recursive: true });
execFileSync('git', ['init', '--quiet'], { cwd: REPO4 });
const run4 = (...args) => spawnSync(process.execPath, [join(PKG, 'install.mjs'), '--parts', 'skills', '--no-claude-md', ...args], { cwd: REPO4, encoding: 'utf8' });
write(PKG, 'skills/tazuna-old/SKILL.md', 'old\n');
r = run4();
write(PKG, 'VERSION', '1.0.0\n');
write(PKG, 'skills/tazuna-new/SKILL.md', 'new\n');
write(PKG, 'skills/tazuna-new/bin/x.mjs', 'x\n');
r = run4('--update', '--yes');
ok('スキルが増えた更新は止めずに入る', r.status === 0 && read(REPO4, '.claude/skills/tazuna-new/bin/x.mjs') === 'x\n' && read(REPO4, '.claude/skills/tazuna-old/SKILL.md') === 'old\n', r.stdout + r.stderr);
ok('増えたスキルも記録に入る', !!JSON.parse(read(REPO4, 'tools/tazuna/.installed.json')).files['.claude/skills/tazuna-new/SKILL.md']);

// 8. 上げる（--upgrade）: 入っている部品を記録から見つけて全部入れる・手で変えたものはよけてから置き換える（止まらない・入れ忘れない）
const REPO5 = join(TMP, 'repo5');
mkdirSync(REPO5, { recursive: true });
execFileSync('git', ['init', '--quiet'], { cwd: REPO5 });
const run5 = (...args) => spawnSync(process.execPath, [join(PKG, 'install.mjs'), '--no-claude-md', ...args], { cwd: REPO5, encoding: 'utf8' });
r = run5('--parts', 'engine,skills');
ok('記録に入れた部品が残る', JSON.stringify(JSON.parse(read(REPO5, 'tools/tazuna/.installed.json')).parts.sort()) === '["engine","skills"]', read(REPO5, 'tools/tazuna/.installed.json'));
write(PKG, 'VERSION', '1.1.0\n');
write(PKG, 'engine/a.js', 'a5\n');
write(PKG, 'skills/tazuna-new/SKILL.md', 'new2\n');
write(REPO5, 'tools/tazuna/engine/b.js', 'b-mine5\n');
r = run5('--upgrade', '--parts', 'engine');
ok('上げる: --parts で減らしても、前に入れた部品（skills）も入る', r.status === 0 && read(REPO5, '.claude/skills/tazuna-new/SKILL.md') === 'new2\n' && read(REPO5, 'tools/tazuna/engine/a.js') === 'a5\n', r.stdout + r.stderr);
ok('上げる: 手で変えたファイルで止まらず、よけてから置き換える', read(REPO5, 'tools/tazuna/engine/b.js') !== 'b-mine5\n' && read(REPO5, 'tools/tazuna/.upgrade-backup/1.1.0/tools/tazuna/engine/b.js') === 'b-mine5\n' && /よけてから置き換えました/.test(r.stdout), r.stdout);
ok('上げる: tazuna-auto が無ければ立ち上げの書き直しは飛ばすと言う', /立ち上げの書き直しは飛ばしました/.test(r.stdout), r.stdout);

// 9. パッケージの道具のフォルダは全部入る（modeling・ops-local の入れ忘れで、配った先のスキルが動かなかった・v1.89.0）／上げた記録
write(PKG, 'modeling/find_formula.py', 'm\n'); write(PKG, 'security/scan.py', 's\n'); write(PKG, 'ui/shell.css', 'u\n'); write(PKG, 'VERSION', '1.2.0\n');
r = run5('--upgrade');
ok('上げる: modeling・security・ui も入る', ['modeling/find_formula.py', 'security/scan.py', 'ui/shell.css'].every((f) => existsSync(join(REPO5, 'tools/tazuna', f))), r.stdout);
ok('上げる: 全ファイルの一覧は出さず、--list で出す', !/\+ tools\/tazuna\/modeling/.test(r.stdout) && /--list/.test(r.stdout), r.stdout);
{
  const { noteUpgrade } = await import(INSTALL);
  write(REPO5, 'tools/tazuna/.upgrade-backup/1.3.0/a.md', 'x\n'); noteUpgrade(REPO5, 'tazuna/hub', '1.2.0', '1.3.0'); noteUpgrade(REPO5, 'tazuna/hub', '1.3.0', '1.3.0');
  const up = JSON.parse(read(REPO5, 'tazuna/hub/.local/upgrade.json'));
  ok('上げた記録: 入れ直しても「どの版から」を残し、よけたファイルを並べる・git に入れない', up.from === '1.2.0' && up.moved[0].file === 'a.md' && read(REPO5, 'tazuna/hub/.local/.gitignore') === '*\n', JSON.stringify(up));
}

// 融合の段: 立ち上げ・更新の最後に、会社のテンプレートがあれば fuse.py check を回す（2026-12-19）
{
  const { fuseTemplate, fuseCheck } = await import('../package/install.mjs');
  const t = join(TMP, 'fuse_target');
  mkdirSync(t, { recursive: true });
  ok('融合: テンプレートの指定が無ければ何もしない', fuseCheck(t, { env: {}, log: () => {} }) === 'no-template');
  writeFileSync(join(t, 'tazuna.config.json'), JSON.stringify({ pptx_template: 'tpl/company.potx' }));
  ok('融合: 設定の pptx_template はリポジトリからの場所', fuseTemplate(t, {}) === join(t, 'tpl/company.potx'));
  ok('融合: 環境変数が設定より先', fuseTemplate(t, { TAZUNA_PPTX_TEMPLATE: '/x/a.pptx' }) === '/x/a.pptx');
  ok('融合: テンプレートが無ければ知らせる', fuseCheck(t, { env: {}, log: () => {} }) === 'missing');
  mkdirSync(join(t, 'tpl'), { recursive: true });
  writeFileSync(join(t, 'tpl/company.potx'), '');
  const lines = [];
  const needs = fuseCheck(t, { env: {}, log: (l) => lines.push(l), run: () => { const e = new Error('x'); e.status = 1; e.stdout = '設定がありません\n  ⚡ 本文の字'; throw e; } });
  ok('融合: 設定が無ければ表を出す', needs === 'needs' && lines.join('\n').includes('⚡ 本文の字'));
  ok('融合: 合っていれば 1 行', fuseCheck(t, { env: {}, log: () => {}, run: () => '✓ 合っています' }) === 'ok');
}

rmSync(TMP, { recursive: true, force: true });
const failed = results.filter((x) => !x.pass);
for (const x of results) console.log(`${x.pass ? '✓' : '✗'} ${x.name}${x.pass || !x.extra ? '' : `\n    ${x.extra.trim().split('\n').join('\n    ')}`}`);
console.log(`\n${results.length - failed.length}/${results.length} 件 通過`);
process.exitCode = failed.length ? 1 : 0;
