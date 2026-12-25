#!/usr/bin/env node
// test_export.mjs — export.mjs の検査。一時フォルダに小さな架空のリポジトリを作って書き出す。
//   node tools/tazuna/tests/test_export.mjs
// 依存ゼロ（Node 標準と git）。ネットワークには触れない。
// ⚠ このファイルも公開される。漏れの見本の文字列は実行時に組み立て、ファイルの字面には残さない。

import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXPORT = join(HERE, '..', 'export.mjs');
const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const TMP = mkdtempSync(join(tmpdir(), 'tazuna-export-test-'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const gitInit = (dir) => {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '--quiet', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
};
const write = (root, rel, body) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), body); };

// ── 架空の禁止語の表（本物と同じ形） ──
const DENY = join(TMP, 'deny.json');
writeFileSync(DENY, JSON.stringify({
  allow: [{ pattern: 'zorblax-demo', why: '見本の名前' }],
  tiers: { A: '個人', C: '構造' },
  words: [
    { tier: 'A', id: 'codename', pattern: 'zorblax', flags: 'i' },
    { tier: 'C', id: 'private_dir', pattern: 'secret_notes/', flags: '' },
    { tier: 'W', id: 'warn_title', pattern: 'Dr\\.\\s[A-Z][a-z]+', flags: '' },
  ],
}, null, 2));

// ── 架空の開発元リポジトリ ──
function makeSource(name, { license = true } = {}) {
  const root = join(TMP, name);
  gitInit(root);
  write(root, 'tools/eng/README.md', '# Engine\n\nA generic engine.\n');
  write(root, 'tools/eng/src/a.js', 'export const a = 1;\n');
  write(root, 'tools/eng/src/sub/b.js', 'export const b = 2;\n');
  write(root, 'tools/eng/src/notes.txt', 'not listed\n');
  write(root, 'tools/eng/doc.md', 'Run it from tools/devplace/eng.\n');
  write(root, 'tools/pkg/README.md', '# pkg\n');
  if (license) write(root, 'tools/pkg/LICENSE', 'Example license text\n');
  write(root, 'secret_notes/plan.md', 'do not ship\n');
  const manifest = {
    name: 'demo', version: '1.2.3',
    license: { from: 'tools/pkg/LICENSE', to: 'LICENSE' },
    entries: [
      { from: 'tools/pkg/README.md', to: 'README.md' },
      { from: 'tools/eng/doc.md', to: 'engine/doc.md' },
      { from: 'tools/eng/src', to: 'engine/src', include: ['*.js', 'sub/*.js'], exclude: [] },
    ],
    rewrites: [{ files: ['engine/doc.md'], from: 'tools/devplace/eng', to: 'tools/demo/engine' }],
  };
  write(root, 'tools/pkg/manifest.json', JSON.stringify(manifest, null, 2));
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'init');
  return { root, manifestPath: join(root, 'tools/pkg/manifest.json'), manifest };
}

function run(src, extra = [], { deny = DENY, out } = {}) {
  out = out || mkdtempSync(join(TMP, 'out-'));
  const args = [EXPORT, '--manifest', src.manifestPath, '--root', src.root, '--out', out, ...(deny ? ['--deny', deny] : []), ...extra];
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { code: r.status, out, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr };
}
const commit = (src, msg = 'change') => { git(src.root, 'add', '-A'); git(src.root, 'commit', '--quiet', '-m', msg); };
const setManifest = (src, fn) => { const m = JSON.parse(readFileSync(src.manifestPath, 'utf8')); fn(m); writeFileSync(src.manifestPath, JSON.stringify(m, null, 2)); };

// 最小の zip（pptx と同じ形式）。stored と deflate の両方を作れる
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function makeZip(files, deflate = false) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const comp = deflate ? deflateRawSync(data) : data;
    const nm = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc32(data), 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc32(data), 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, comp); centrals.push(ch, nm);
    off += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

try {
  // 1. --deny なしは拒否
  {
    const s = makeSource('src_nodeny');
    const r = run(s, [], { deny: null });
    ok('--deny が無ければ書き出さない（exit 2）', r.code === 2 && /--deny/.test(r.stderr), r.all);
    const r2 = run(s, [], { deny: join(TMP, 'missing.json') });
    ok('--deny のファイルが無ければ拒否', r2.code === 2, r2.all);
  }

  // 2. きれいな書き出し: マニフェストのものだけ・書き換え・VERSION・報告
  const clean = makeSource('src_clean');
  {
    const r = run(clean);
    ok('きれいな開発元は通る（exit 0）', r.code === 0, r.all);
    const rep = readFileSync(join(r.out, 'EXPORT_REPORT.md'), 'utf8');
    const files = [...rep.matchAll(/^\| `([^`]+)` \| \d+ \| `[0-9a-f]{64}` \|$/gm)].map((m) => m[1]).sort();
    ok('ステージングはマニフェストのものだけ（notes.txt・secret_notes/・manifest は入らない）',
      JSON.stringify(files) === JSON.stringify(['LICENSE', 'README.md', 'VERSION', 'engine/doc.md', 'engine/src/a.js', 'engine/src/sub/b.js']), JSON.stringify(files));
    ok('VERSION は manifest の version', readFileSync(join(r.out, 'package/VERSION'), 'utf8') === '1.2.3\n');
    ok('名前と版は manifest の name・version で表示する', /^demo v1\.2\.3: /m.test(r.stdout) && rep.startsWith('# demo v1.2.3 の書き出し'), r.stdout);
    ok('書き換え表が当たる（配る場所のパスへ）', readFileSync(join(r.out, 'package/engine/doc.md'), 'utf8').includes('tools/demo/engine') && /tools\/devplace\/eng.*tools\/demo\/engine.*\| 1 \|/.test(rep));
    ok('報告に絶対パスが入らない', !rep.includes(TMP), '');
    // 再現性: 2 回作って一致
    const r2 = run(clean);
    const rep2 = readFileSync(join(r2.out, 'EXPORT_REPORT.md'), 'utf8');
    ok('2 回作るとファイル一覧とハッシュが一致する（報告もバイト一致）', rep === rep2);
    // 同じ --out に上書きできる。関係ない中身のフォルダは消さずに拒否
    const r3 = run(clean, [], { out: r.out });
    ok('前回のステージングには上書きできる', r3.code === 0, r3.all);
    const foreign = mkdtempSync(join(TMP, 'foreign-'));
    writeFileSync(join(foreign, 'keep.txt'), 'x');
    const r4 = run(clean, [], { out: foreign });
    ok('関係ない中身のある --out は消さずに拒否', r4.code === 2 && existsSync(join(foreign, 'keep.txt')), r4.all);
  }

  // 3. 禁止語（本文）→ file:line 付きで止まる。allow は通る
  {
    const s = makeSource('src_deny');
    write(s.root, 'tools/eng/src/a.js', 'export const a = 1;\n// made for ZORBLAX\n');
    commit(s);
    const r = run(s);
    ok('本文の禁止語で止まり、file:line を出す', r.code === 1 && /engine\/src\/a\.js:2/.test(r.stderr) && /codename/.test(r.stderr), r.all);
    write(s.root, 'tools/eng/src/a.js', 'export const a = 1;\n// see zorblax-demo\n');
    commit(s);
    const r2 = run(s);
    ok('allow の見本の名前は通る', r2.code === 0, r2.all);
    write(s.root, 'tools/eng/src/zorblax.js', '1;\n');
    commit(s);
    const r3 = run(s);
    ok('パス（ファイル名）の禁止語でも止まる', r3.code === 1 && /engine\/src\/zorblax\.js/.test(r3.stderr), r3.all);
  }

  // 4. zip（pptx）の中の XML の禁止語
  for (const deflate of [false, true]) {
    const s = makeSource(`src_zip_${deflate ? 'deflate' : 'stored'}`);
    write(s.root, 'tools/eng/src/deck.pptx', makeZip({
      '[Content_Types].xml': '<Types/>',
      'ppt/slides/slide1.xml': '<p:sld>\n<a:t>Hello</a:t>\n<a:t>by Zorblax team</a:t>\n</p:sld>',
    }, deflate));
    setManifest(s, (m) => { m.entries[2].include.push('*.pptx'); });
    commit(s);
    const r = run(s);
    ok(`zip の中の XML の禁止語で止まる（${deflate ? 'deflate' : 'stored'}）`,
      r.code === 1 && r.stderr.includes('engine/src/deck.pptx!ppt/slides/slide1.xml:3'), r.all);
  }
  {
    const s = makeSource('src_zip_clean');
    write(s.root, 'tools/eng/src/deck.pptx', makeZip({ 'ppt/slides/slide1.xml': '<a:t>Hello</a:t>' }, true));
    write(s.root, 'tools/eng/src/core.docx', makeZip({ 'docProps/core.xml': '<dc:creator>someone at secret_notes/</dc:creator>' }, true));
    setManifest(s, (m) => { m.entries[2].include.push('*.pptx', '*.docx'); });
    commit(s);
    const r = run(s);
    ok('docx の docProps（作成者欄など）も見る', r.code === 1 && r.stderr.includes('engine/src/core.docx!docProps/core.xml:1') && !r.stderr.includes('deck.pptx'), r.all);
  }

  // 5. 汎用の漏れ
  const leaks = {
    'home パス': '/ho' + 'me/someone/work/x.md',
    'tmp の claude': '/tm' + 'p/claude-0/abc',
    'メール': 'someone' + '@' + 'corp-mail.test',
    'GitHub トークン': 'gh' + 'p_' + 'A1b2C3d4'.repeat(5),
    'AWS キー': 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP',
    '秘密鍵': '-----BEGIN ' + 'RSA PRIVATE KEY-----',
    'sk キー': 's' + 'k-' + 'abcdefghij'.repeat(3),
  };
  for (const [label, text] of Object.entries(leaks)) {
    const s = makeSource('src_leak_' + Object.keys(leaks).indexOf(label));
    write(s.root, 'tools/eng/src/a.js', `export const a = 1;\nconst x = '${text}';\n`);
    commit(s);
    const r = run(s);
    ok(`汎用の漏れで止まる: ${label}`, r.code === 1 && /\[leak\] engine\/src\/a\.js:2/.test(r.stderr), r.all);
  }
  {
    const s = makeSource('src_email_ok');
    write(s.root, 'tools/eng/src/a.js', `const x = 'user${'@'}example.com and a${'@'}b.co';\n`);
    commit(s);
    const r = run(s);
    ok('example.com と既存のダミー a@b.co は通る', r.code === 0, r.all);
  }
  for (const [label, doc] of [
    ['visibility private', { project: { id: 'p', visibility: 'private' }, graph: { nodes: [] } }],
    ['props.preview', { project: { id: 'p' }, graph: { nodes: [{ id: 'n', props: { preview: 'file body' } }] } }],
    ['props.composition', { project: { id: 'p' }, diagrams: [{ nodes: [{ id: 'n', props: { composition: { a: 1 } } }] }] }],
  ]) {
    const s = makeSource('src_json_' + label.replace(/\W/g, '_'));
    write(s.root, 'tools/eng/src/g.json', JSON.stringify(doc));
    setManifest(s, (m) => { m.entries[2].include.push('*.json'); });
    commit(s);
    const r = run(s);
    ok(`図の JSON の公開可否で止まる: ${label}`, r.code === 1 && /\[leak\] engine\/src\/g\.json/.test(r.stderr), r.all);
  }
  {
    const s = makeSource('src_marker');
    write(s.root, 'tools/eng/src/sub/.public-deny', '');
    setManifest(s, (m) => { m.entries[2].include.push('sub/.public-deny'); });
    commit(s);
    const r = run(s);
    ok('.public-deny マーカーで止まる', r.code === 1 && /public-deny/.test(r.stderr), r.all);
  }

  // 6. 明示リストの規則
  {
    const s = makeSource('src_glob');
    setManifest(s, (m) => { m.entries[2].include = ['**/*.js']; });
    commit(s);
    const r = run(s);
    ok('** は書けない（exit 2）', r.code === 2 && /\*\*/.test(r.stderr), r.all);
    setManifest(s, (m) => { m.entries[2].include = ['*']; });
    commit(s);
    ok('拡張子なしの * は書けない', run(s).code === 2);
    setManifest(s, (m) => { m.entries[2].include = ['*.js']; delete m.entries[2].exclude; });
    commit(s);
    ok('フォルダの項目は exclude を明示する', run(s).code === 2);
  }
  {
    const s = makeSource('src_untracked');
    write(s.root, 'tools/eng/src/tmp_local.js', '1;\n');   // コミットしない
    const r = run(s);
    ok('git が追跡していないファイルは書き出さない（止まる）', r.code === 1 && /tmp_local\.js/.test(r.stderr) && /追跡/.test(r.stderr), r.all);
  }
  {
    const s = makeSource('src_stale');
    setManifest(s, (m) => { m.entries[2].include.push('*.ts'); m.rewrites[0].from = 'no/such/path'; });
    commit(s);
    const r = run(s);
    ok('当たらない include と書き換えは古い表として止める', r.code === 1 && /\*\.ts/.test(r.stderr) && /no\/such\/path/.test(r.stderr), r.all);
  }

  // 7. LICENSE
  {
    const s = makeSource('src_nolicense', { license: false });
    const r = run(s, ['--check-only']);
    ok('LICENSE が無ければ止まる', r.code === 1 && /\[license\]/.test(r.stderr), r.all);
    const r2 = run(s, ['--check-only', '--allow-no-license']);
    ok('--allow-no-license なら警告で通る', r2.code === 0 && /license/.test(r2.stdout), r2.all);
  }

  // 8. --to-repo: 手元 clone にコミットするが push はしない
  {
    const pub = join(TMP, 'pub');
    gitInit(pub);
    write(pub, 'old.txt', 'stale\n');
    git(pub, 'add', '-A'); git(pub, 'commit', '--quiet', '-m', 'old');
    const bare = join(TMP, 'remote.git');
    execFileSync('git', ['init', '--quiet', '--bare', bare]);
    git(pub, 'remote', 'add', 'origin', bare);

    ok('--check-only と --to-repo は併用できない', run(clean, ['--check-only', '--to-repo', pub, '--branch', 'export/x']).code === 2);
    ok('--to-repo と --allow-no-license は併用できない', run(clean, ['--allow-no-license', '--to-repo', pub, '--branch', 'export/x']).code === 2);
    ok('main へは書かない', run(clean, ['--to-repo', pub, '--branch', 'main']).code === 2);
    ok('--branch が無ければ拒否', run(clean, ['--to-repo', pub]).code === 2);
    ok('開発元自身へは書かない', run(clean, ['--to-repo', clean.root, '--branch', 'export/x']).code === 2);
    write(pub, 'dirty.txt', 'x');
    const rd = run(clean, ['--to-repo', pub, '--branch', 'export/x']);
    ok('未コミットの変更がある clone は拒否', rd.code === 2 && /未コミット/.test(rd.stderr), rd.all);
    rmSync(join(pub, 'dirty.txt'));

    const r = run(clean, ['--to-repo', pub, '--branch', 'export/v1.2.3']);
    ok('検査が通れば clone のブランチにコミットする', r.code === 0, r.all);
    const msg = git(pub, 'log', '-1', '--format=%s').trim();
    const br = git(pub, 'symbolic-ref', '--short', 'HEAD').trim();
    const tracked = git(pub, 'ls-files').trim().split('\n').sort();
    ok('コミットの名前は "export: <name> vX.Y.Z"、ブランチは指定のもの', msg === 'export: demo v1.2.3' && br === 'export/v1.2.3', `${msg} / ${br}`);
    ok('clone の中身はパッケージと同じ（マニフェストに無い old.txt は消える）',
      JSON.stringify(tracked) === JSON.stringify(['LICENSE', 'README.md', 'VERSION', 'engine/doc.md', 'engine/src/a.js', 'engine/src/sub/b.js']), JSON.stringify(tracked));
    ok('main は動かない', git(pub, 'log', '-1', '--format=%s', 'main').trim() === 'old');
    const remoteRefs = execFileSync('git', ['for-each-ref'], { cwd: bare, encoding: 'utf8' }).trim();
    ok('push しない（リモートは空のまま）', remoteRefs === '', remoteRefs);
    const r2 = run(clean, ['--to-repo', pub, '--branch', 'export/v1.2.3']);
    ok('変わっていなければコミットしない', r2.code === 0 && /変更なし/.test(r2.stdout) && git(pub, 'rev-list', '--count', 'HEAD').trim() === '2', r2.all);

    // 禁止語があれば clone に触れない
    const s = makeSource('src_toRepo_bad');
    write(s.root, 'tools/eng/src/a.js', '// zorblax\n');
    commit(s);
    const head = git(pub, 'rev-parse', 'HEAD').trim();
    const r3 = run(s, ['--to-repo', pub, '--branch', 'export/v1.2.3']);
    ok('検査で止まったら clone に触れない', r3.code === 1 && git(pub, 'rev-parse', 'HEAD').trim() === head && git(pub, 'status', '--porcelain').trim() === '', r3.all);
  }
  {
    // 配り忘れ: complete の場所にある追跡ファイルは、表に入れるか、理由を書いて外す（v1.89.0）
    const { missingFiles } = await import('../export.mjs');
    const s = makeSource('src_missing'); write(s.root, 'tools/eng/src/wasure.js', 'x\n'); commit(s);
    const plan = [{ from: 'tools/eng/src/a.js' }]; const all = missingFiles({ entries: [], complete: { roots: ['tools/eng/src'], except: [] } }, s.root, plan).map((x) => x.path || x.file || JSON.stringify(x));
    ok('配り忘れたファイルを挙げる', all.some((x) => /wasure\.js/.test(x)) && !all.some((x) => /\/a\.js/.test(x)), JSON.stringify(all));
    ok('理由を書いて外せば通る', !missingFiles({ entries: [], complete: { roots: ['tools/eng/src'], except: [{ path: 'tools/eng/src/wasure.js', why: '試し' }] } }, s.root, plan).some((x) => /wasure/.test(JSON.stringify(x))));
    // 機能の表: 配るスキル・道具のフォルダには、受け持つ行がある
    const F = [join(HERE, '../../../.claude/skills/tazuna-auto/bin/features.mjs')].find((f) => existsSync(f));
    if (F) { const { featureGaps, loadFeatures } = await import(F); const g = featureGaps(join(HERE, '../../..')); ok('機能の表（features.json）に抜けが無い', loadFeatures().length > 10 && g.length === 0, g.join(' ')); }
  }
  {
    // 警告段（tier W）は止めずに警告だけにする
    const { loadDeny, checkStaged } = await import('../export.mjs');
    const dn = loadDeny(DENY);
    ok('tier W は止める語に入らず警告の語になる', dn.rules.length === 2 && dn.warnRules.length === 1);
    const pk = join(TMP, 'warnpkg');
    write(pk, 'a.md', 'Dr. Smith wrote this\n');
    write(pk, 'VERSION', '1\n');
    const st = checkStaged(pk, [{ to: 'a.md' }], dn);
    ok('tier W は findings でなく warnings に出る', st.findings.length === 0 && st.warnings.some((w) => /warn_title/.test(w.msg)), JSON.stringify(st));
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

const fails = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${!r.pass && r.extra ? '\n  ' + String(r.extra).slice(0, 1500).replace(/\n/g, '\n  ') : ''}`);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
