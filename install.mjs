#!/usr/bin/env node
// install.mjs — tazuna を使う側のリポジトリへ入れる・更新する。ネットワークには触れない。
//
//   cd <使うリポジトリ>
//   node <パッケージ>/install.mjs                 # 初めて入れる（差分を見せて書く）
//   node <パッケージ>/install.mjs --update        # 何が変わるかを見せるだけ
//   node <パッケージ>/install.mjs --update --yes  # 置き換える
//   node <パッケージ>/install.mjs --update --yes --force  # 手で変えたファイルがあっても置き換える
//   node <パッケージ>/install.mjs --upgrade       # 上げる（1 回で全部）: 入っている部品を記録から見つけて全部入れ、新しい部品も入れる。
//                                                #   手で変えたファイルは止まらずに tools/tazuna/.upgrade-backup/<版>/ へよけてから置き換え、
//                                                #   hub があれば立ち上げの書き直し（今の答えを引き継ぎ、新しい問いは ★）・hub の決まりの置き換え・点検まで回す
//   node <パッケージ>/install.mjs --upgrade --keep-edited  # hub の手順書（ops/*.md など）で手で変えたものは置き換えず、新しいひな形を <名前>.new に置いて差分の行数を出す
//                                                #   （一度付けると hub の ops/.templates.json に残り、次からも残す。戻すのは --no-keep-edited）
//   オプション: --target <リポジトリ>（既定: いまの場所） --parts engine,repo-map,code-map,docs,skills（既定: 全部）
//             --no-claude-md（CLAUDE.md に確認ゲートの節を書かない）
//
// 入る場所:
//   engine/            → tools/tazuna/engine/
//   repo-map/          → tools/tazuna/repo-map/
//   code-map/          → tools/tazuna/code-map/
//   docs/              → tools/tazuna/docs/
//   ui/ security/ modeling/ → tools/tazuna/ の同じ名前（資料・解析・スキルが呼ぶ共通の道具）
//   skills/<name>/     → .claude/skills/<name>/
//   VERSION README.md LICENSE → tools/tazuna/
//   skills/tazuna-gate/CLAUDE_SECTION.md → CLAUDE.md の印（tazuna:gate:start〜end）の間（無ければ末尾に足す）
// 決まり:
//   - tazuna.config.json（そのリポジトリ専用の設定）は作らない・上書きしない・消さない
//   - 作業用の一時物（scratchpad/ dist/ node_modules/ __pycache__/）は触らない
//   - 入れた先にあってパッケージに無いファイルは、更新のときに消す（配ったフォルダは直接いじらない決まりのため）
//   - 入れたファイルのハッシュを tools/tazuna/.installed.json に残す。更新のとき、手で変えた・足したファイルを
//     名指しで出し、--force が無ければ書かずに止める（更新で黙って消えないように）
//   - CLAUDE.md は印の間だけ書く。印の外は触らない。印の間を手で変えていたら、ほかのファイルと同じく --force が無ければ止まる
// 依存ゼロ（Node 18+ の標準モジュールのみ）。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = dirname(fileURLToPath(import.meta.url));
const CONFIG = 'tazuna.config.json';
const RECORD = 'tools/tazuna/.installed.json';
const ALL_PARTS = ['engine', 'repo-map', 'code-map', 'docs', 'skills'];
const BACKUP = 'tools/tazuna/.upgrade-backup';
const KEEP_DIRS = ['scratchpad', 'dist', 'node_modules', '__pycache__', '.git'];
const toPosix = (p) => p.split(sep).join('/');
const hash = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const hashText = (t) => createHash('sha256').update(t).digest('hex');
const CLAUDE_MD = 'CLAUDE.md';
const SECTION_SRC = join(PKG, 'skills', 'tazuna-gate', 'CLAUDE_SECTION.md');
const MARK_START = '<!-- tazuna:gate:start（install.mjs が書く。印の間は更新で置き換わる。変えたいことは印の外に書く） -->';
const MARK_END = '<!-- tazuna:gate:end -->';
const MARK_RE = /<!-- tazuna:gate:start[^>]*-->\n?([\s\S]*?)<!-- tazuna:gate:end -->/;

// CLAUDE.md の確認ゲートの節をどうするか。{ action: 'add'|'update'|'same'|'none', text, body, current }
export function claudeMdPlan(target, parts, enabled = true) {
  if (!enabled || !parts.includes('skills') || !existsSync(SECTION_SRC)) return { action: 'none' };
  const body = readFileSync(SECTION_SRC, 'utf8').replace(/\s+$/, '') + '\n';
  const p = join(target, CLAUDE_MD);
  const old = existsSync(p) ? readFileSync(p, 'utf8') : '';
  const block = `${MARK_START}\n${body}${MARK_END}`;
  const m = old.match(MARK_RE);
  if (!m) {
    const sep = !old ? '' : old.endsWith('\n\n') ? '' : old.endsWith('\n') ? '\n' : '\n\n';
    return { action: 'add', text: old + sep + block + '\n', body, current: null };
  }
  if (m[1] === body) return { action: 'same', body, current: m[1] };
  return { action: 'update', text: old.replace(MARK_RE, block), body, current: m[1] };
}

function walk(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (KEEP_DIRS.includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) out.push(toPosix(relative(base, p)));
  }
  return out.sort();
}

// パッケージの中身 → 入れる先の対応 [{src, dst, part}]（dst は対象リポジトリからの相対パス）
function mapping(parts) {
  const out = [];
  const add = (srcDir, dstDir, part) => {
    for (const rel of walk(join(PKG, srcDir))) {
      if (rel.split('/').pop() === CONFIG) continue;
      out.push({ src: join(PKG, srcDir, rel), dst: toPosix(join(dstDir, rel)), part });
    }
  };
  if (parts.includes('engine')) add('engine', 'tools/tazuna/engine', 'engine');
  if (parts.includes('repo-map') && existsSync(join(PKG, 'repo-map'))) add('repo-map', 'tools/tazuna/repo-map', 'repo-map');
  if (parts.includes('code-map') && existsSync(join(PKG, 'code-map'))) add('code-map', 'tools/tazuna/code-map', 'code-map');
  if (parts.includes('docs')) add('docs', 'tools/tazuna/docs', 'docs');
  // 画面の共通の殻（左ペイン・畳む・アイコン）。資料のビュー・ダッシュボード・常駐レポートが読む（v1.75.0 から。入れ忘れると資料が作れなかった）
  if ((parts.includes('docs') || parts.includes('skills')) && existsSync(join(PKG, 'ui'))) add('ui', 'tools/tazuna/ui', parts.includes('docs') ? 'docs' : 'skills');
  // セキュリティチェックの機械の読み（v1.79.0 から）。リポジトリ解析・コード解析とスキル tazuna-security が呼ぶ
  if ((parts.includes('repo-map') || parts.includes('code-map') || parts.includes('skills')) && existsSync(join(PKG, 'security'))) add('security', 'tools/tazuna/security', parts.includes('repo-map') ? 'repo-map' : parts.includes('code-map') ? 'code-map' : 'skills');
  // 物理モデルの道具（式を探す find_formula）。スキル tazuna-modeling が呼ぶ（v1.88.0 まで入れ忘れていて、配った先で動かなかった）
  if (parts.includes('skills') && existsSync(join(PKG, 'modeling'))) add('modeling', 'tools/tazuna/modeling', 'skills');
  if (parts.includes('skills') && existsSync(join(PKG, 'skills'))) {
    for (const name of readdirSync(join(PKG, 'skills'))) {
      if (statSync(join(PKG, 'skills', name)).isDirectory()) add(join('skills', name), join('.claude/skills', name), 'skills');
    }
  }
  for (const f of ['VERSION', 'README.md', 'LICENSE']) {
    if (existsSync(join(PKG, f))) out.push({ src: join(PKG, f), dst: `tools/tazuna/${f}`, part: 'meta' });
  }
  return out;
}

// 入れる先の、パッケージが持っている領域（ここにあってパッケージに無いもの＝更新で消える）
function ownedFiles(target, parts) {
  const dirs = [];
  if (parts.includes('engine')) dirs.push('tools/tazuna/engine');
  if (parts.includes('repo-map') && existsSync(join(PKG, 'repo-map'))) dirs.push('tools/tazuna/repo-map');
  if (parts.includes('code-map') && existsSync(join(PKG, 'code-map'))) dirs.push('tools/tazuna/code-map');
  if (parts.includes('docs')) dirs.push('tools/tazuna/docs');
  if ((parts.includes('docs') || parts.includes('skills')) && existsSync(join(PKG, 'ui'))) dirs.push('tools/tazuna/ui');
  if ((parts.includes('repo-map') || parts.includes('code-map') || parts.includes('skills')) && existsSync(join(PKG, 'security'))) dirs.push('tools/tazuna/security');
  if (parts.includes('skills') && existsSync(join(PKG, 'modeling'))) dirs.push('tools/tazuna/modeling');
  if (parts.includes('skills') && existsSync(join(PKG, 'skills'))) {
    for (const name of readdirSync(join(PKG, 'skills'))) dirs.push(`.claude/skills/${name}`);
  }
  const out = [];
  for (const d of dirs) for (const rel of walk(join(target, d))) {
    if (rel.split('/').pop() === CONFIG) continue;
    out.push(toPosix(join(d, rel)));
  }
  return out;
}

export function plan(target, parts) {
  const items = mapping(parts);
  const want = new Set(items.map((i) => i.dst));
  const added = [], changed = [], same = [];
  for (const i of items) {
    const d = join(target, i.dst);
    if (!existsSync(d)) added.push(i);
    else if (hash(d) !== hash(i.src)) changed.push(i);
    else same.push(i);
  }
  const removed = ownedFiles(target, parts).filter((f) => !want.has(f));
  return { items, added, changed, same, removed };
}

function readRecord(target) {
  try { return JSON.parse(readFileSync(join(target, RECORD), 'utf8')); } catch { return null; }
}

// 手で変えた・足したファイル（記録が無ければ null＝見分けられない）
export function localEdits(target, p, record = readRecord(target)) {
  if (!record || !record.files) return null;
  const rec = record.files;
  const edited = [], added = [];
  for (const i of p.changed) {
    if (rec[i.dst] && hash(join(target, i.dst)) !== rec[i.dst]) edited.push(i.dst);
  }
  for (const f of p.removed) {
    if (!rec[f]) added.push(f);
    else if (hash(join(target, f)) !== rec[f]) edited.push(f);
  }
  return { edited, added };
}

function writeRecord(target, p, version, cm, parts = ALL_PARTS) {
  const prev = readRecord(target);
  const files = { ...(prev && prev.files) };
  for (const f of p.removed) delete files[f];
  for (const i of p.items) files[i.dst] = hash(i.src);
  const sorted = Object.fromEntries(Object.keys(files).sort().map((k) => [k, files[k]]));
  const rec = { _comment: 'install.mjs が書く。手で直さない', version, parts: [...new Set([...((prev && prev.parts) || []), ...parts])], files: sorted };
  const section = cm && cm.action !== 'none' ? hashText(cm.body) : prev && prev.claude_md_section;
  if (section) rec.claude_md_section = section;
  writeFileSync(join(target, RECORD), JSON.stringify(rec, null, 2) + '\n');
}

function readVersion(p) {
  try { return readFileSync(p, 'utf8').trim(); } catch { return null; }
}

function printPlan(p, from, to, cm, brief = false) {
  console.log(`tazuna ${from ? `${from} → ` : ''}${to}`);
  console.log(`  追加 ${p.added.length}・変更 ${p.changed.length}・削除 ${p.removed.length}・同じ ${p.same.length}`);
  if (brief) { console.log('  （ファイルの一覧は --list を付けると出ます）'); return; }
  const show = (mark, list) => { for (const x of list) console.log(`  ${mark} ${typeof x === 'string' ? x : x.dst}`); };
  show('+', p.added);
  show('~', p.changed);
  show('-', p.removed);
  if (cm && cm.action === 'add') console.log(`  + ${CLAUDE_MD}（確認ゲートの節を印つきで足す）`);
  if (cm && cm.action === 'update') console.log(`  ~ ${CLAUDE_MD}（確認ゲートの節を置き換える）`);
}

// 入っている部品: 記録の parts。古い記録（parts 無し）は入っているフォルダから見る
export function installedParts(target) {
  const rec = readRecord(target); if (rec && Array.isArray(rec.parts) && rec.parts.length) return rec.parts.filter((p) => ALL_PARTS.includes(p));
  const at = { engine: 'tools/tazuna/engine', 'repo-map': 'tools/tazuna/repo-map', 'code-map': 'tools/tazuna/code-map', docs: 'tools/tazuna/docs', skills: '.claude/skills/tazuna-auto' };
  return ALL_PARTS.filter((p) => existsSync(join(target, at[p])));
}
// 上げた後の決まった手順（--upgrade）: AI が選ばずに全部回す。どれかが ✗ なら 5 で終わり、止まった行をそのまま人に見せる
// 会社のテンプレートを使っていれば、融合の設定（テンプレートの隣の <名前>.fuse.json）が無い・作法が変わった、を知らせる。
// 立ち上げ・更新のたびに自動で回すので、人が fuse.py を覚えていなくてよい（2026-12-19 人「最初の展開・アップグレードで自動で回る様に」）
export function fuseTemplate(target, env = process.env) {
  let tpl = env.TAZUNA_PPTX_TEMPLATE || null;
  if (!tpl && existsSync(join(target, CONFIG))) {
    try { tpl = JSON.parse(readFileSync(join(target, CONFIG), 'utf8')).pptx_template || null; } catch { tpl = null; }
    if (tpl && !tpl.startsWith('~') && !tpl.startsWith('/') && !/^[A-Za-z]:/.test(tpl)) tpl = join(target, tpl);
  }
  if (tpl && tpl.startsWith('~')) tpl = join(env.HOME || env.USERPROFILE || '', tpl.slice(1));
  return tpl;
}

export function fuseCheck(target, { run = execFileSync, env = process.env, log = console.log } = {}) {
  const tpl = fuseTemplate(target, env);
  if (!tpl) return 'no-template';
  if (!existsSync(tpl)) { log(`・会社のテンプレートが見つかりません: ${tpl}（tazuna.config.json の pptx_template か環境変数 TAZUNA_PPTX_TEMPLATE）`); return 'missing'; }
  const py = process.platform === 'win32' ? 'python' : 'python3';
  try {
    const out = run(py, [join(target, 'tools/tazuna/docs/fuse.py'), 'check', tpl], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    log(`・融合の設定: ${String(out).trim()}`);
    return 'ok';
  } catch (e) {
    const out = String(e.stdout || '').trim();
    if (e.status === 1 && out) { log('・融合の段（会社の型と作法を混ぜる）:'); out.split('\n').forEach((l) => log(`  ${l}`)); return 'needs'; }
    log(`・融合の設定を調べられませんでした（${py} と python-pptx が要る: pip install -r tools/tazuna/docs/requirements.txt）`);
    return 'error';
  }
}

export function afterUpgrade(target, to, hub, { run = execFileSync, keepEdited = null, from = null } = {}) {
  const auto = join(target, '.claude/skills/tazuna-auto/bin/auto.mjs'); const hubAbs = join(target, hub); const steps = []; let bad = 0;
  const step = (name, args, env = {}) => { try { const out = run(process.execPath, [auto, ...args], { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TAZUNA_NO_TRY: '1', ...env } }); steps.push(`✓ ${name}`); return String(out || ''); } catch (e) { bad++; steps.push(`✗ ${name}\n${String(e.stdout || '')}${String(e.stderr || e.message || '')}`.trim()); return null; } };
  if (!existsSync(auto)) { console.log('・tazuna-auto が入っていないので、立ち上げの書き直しは飛ばしました'); return 0; }
  noteUpgrade(target, hub, from, to);
  if (existsSync(join(hubAbs, 'setup.json'))) {
    let before = {}; try { before = JSON.parse(readFileSync(join(hubAbs, 'setup.json'), 'utf8')).answers || {}; } catch { /* 読めない */ }
    // 今の答えは引き継ぎ、新しい問いだけ ★ で埋める。hub の決まり（ops/*.md など）は手で変えていてもよけてから新しいひな形にする
    const so = step('立ち上げの書き直し（setup --defaults --write）', ['setup', '--dir', hub, '--defaults', '--write'], { TAZUNA_UPGRADE_BACKUP: join(target, BACKUP, String(to)), ...(keepEdited === null ? {} : { TAZUNA_KEEP_EDITED: keepEdited ? '1' : '0' }) });
    for (const l of String(so || '').split('\n').filter((x) => /^\s*✓ .*(新しいひな形にした|を置いた)|手で変えてあるので残した/.test(x))) steps.push(`  ${l.trim()}`);
    let after = {}; try { after = JSON.parse(readFileSync(join(hubAbs, 'setup.json'), 'utf8')).answers || {}; } catch { /* 読めない */ }
    const added = Object.keys(after).filter((k) => !(k in before));
    if (added.length) steps.push(`・新しい問いは ★ で入れました: ${added.map((k) => `${k}=${after[k]}`).join('・')}（変えるなら setup --dir ${hub} --answer ${added[0]}=<値> --write）`);
    step('上げた後の点検（upgrade-check）', ['upgrade-check', '--dir', hub]);
  } else steps.push(`・${hub}/setup.json が無いので、立ち上げの書き直しは飛ばしました（まだ tazuna-auto を立ち上げていない。使うなら「tazuna を立ち上げて」）`);
  const v = readVersion(join(target, 'tools/tazuna/VERSION')); if (v !== to) { bad++; steps.push(`✗ tools/tazuna/VERSION が ${v}（${to} のはず）`); } else steps.push(`✓ 版 ${to}`);
  noteUpgrade(target, hub, from, to); // 立ち上げの書き直しでよけた手順書も入れる
  console.log(`\n## 上げた後の手順（--upgrade が全部回した）\n${steps.join('\n')}\n\n## 試す（この環境で動くか。AI は使わない・1〜2 分）`);
  // 使えるかを実際に動かして出す。壊れている（前は動いていた）だけを ✗ に数え、設定が要る物は止まりにしない
  try { console.log(String(run(process.execPath, [auto, 'features', '--dir', hub, '--try'], { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: process.env }) || '').trim()); } catch (e) { bad++; console.log(String(e.stdout || e.message).trim()); }
  if (existsSync(join(hubAbs, 'setup.json'))) try { run(process.execPath, [auto, 'room', '--dir', hub], { cwd: target, stdio: 'ignore' }); console.log(`・ダッシュボードの「Environment」にも同じ結果が出ます（${hub}/room.html か手元のサーバー）`); } catch { /* 上の「ダッシュボード」の行に出る */ }
  console.log(bad ? `\n✗ ${bad} 件止まりました。止まった行をそのまま人に見せてください（飛ばしたり選んだりしない）` : '\n✓ 上げ終わりました。git add tools/tazuna .claude/skills tazuna/hub CLAUDE.md してコミットします');
  return bad ? 5 : 0;
}

// 上げた記録: どの版から・よけたファイルの元の場所。「この環境」の画面と features が読む（.local は git に入れない）
export function noteUpgrade(target, hub, from, to) {
  const d = join(target, hub, '.local'); mkdirSync(d, { recursive: true });
  if (!existsSync(join(d, '.gitignore'))) writeFileSync(join(d, '.gitignore'), '*\n');
  const read = (f) => { try { return JSON.parse(readFileSync(join(d, f), 'utf8')); } catch { return {}; } };
  const prev = read('upgrade.json'); const base = from && from !== to ? from : prev.to === to ? prev.from : from; // 同じ版を入れ直しただけなら、前の「どこから」を残す
  const bk = `${BACKUP}/${to}`; const moved = walk(join(target, bk)).map((f) => ({ file: f, backup: `${bk}/${f}` }));
  writeFileSync(join(d, 'upgrade.json'), `${JSON.stringify({ from: base || '', to, at: new Date().toISOString(), moved }, null, 1)}\n`);
  const rec = read('features.json'); writeFileSync(join(d, 'features.json'), `${JSON.stringify({ tried: {}, off: [], ...rec, from: base || '' }, null, 1)}\n`);
}

export function main(argv = process.argv.slice(2)) {
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const has = (n) => argv.includes(n);
  if (has('-h') || has('--help')) {
    console.log('使い方: node install.mjs [--target <リポジトリ>] [--upgrade [--hub tazuna/hub] [--keep-edited] [--list]] [--update [--yes [--force]]] [--parts engine,repo-map,code-map,docs,skills] [--no-claude-md]');
    return 0;
  }
  const target = resolve(opt('--target') || process.cwd());
  const asked = (opt('--parts') || ALL_PARTS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of asked) if (!ALL_PARTS.includes(p)) { console.error(`誤り: 知らない部品 ${p}`); return 2; }
  // 上げるときは、前に入れた部品を記録（.installed.json の parts・無ければ入っているフォルダ）から見つけて必ず入れる。--parts で減らせない（入れ忘れで壊れないように）
  const had = installedParts(resolve(opt('--target') || process.cwd()));
  const parts = [...new Set([...asked, ...had])];
  if (resolve(target) === resolve(PKG)) { console.error('誤り: パッケージ自身には入れられません。使うリポジトリの直下で実行してください'); return 2; }
  if (!existsSync(join(target, '.git'))) {
    console.error(`誤り: ${target} は git リポジトリの直下ではありません。使うリポジトリの直下で実行するか --target で指定してください`);
    return 2;
  }
  const upgrade = has('--upgrade');
  const update = has('--update') || upgrade;
  const from = readVersion(join(target, 'tools/tazuna/VERSION'));
  const to = readVersion(join(PKG, 'VERSION')) || '(版なし)';
  const p = plan(target, parts);
  const cm = claudeMdPlan(target, parts, !has('--no-claude-md'));

  if (!update && (from || p.changed.length || p.removed.length)) {
    printPlan(p, from, to, cm);
    console.error('\nすでに入っています。更新は --update で差分を確かめてから --update --yes で行ってください');
    return 3;
  }
  printPlan(p, from, to, cm, upgrade && !has('--list')); // 上げるときは要約だけ（全ファイルの名前は読まれず、使えるかも分からない）
  const local = localEdits(target, p);
  // CLAUDE.md の印の間を手で変えていたら、ほかの手の変更と同じに扱う
  const rec = readRecord(target);
  if (local && cm.action === 'update' && rec && rec.claude_md_section && hashText(cm.current) !== rec.claude_md_section) {
    local.edited.push(`${CLAUDE_MD}（確認ゲートの印の間）`);
  }
  if (local && (local.edited.length || local.added.length)) {
    console.log(upgrade ? '\n・手で変えた・足したファイルがあります。よけてから置き換えます（止めません）:' : '\n⚠ 手で変えた・足したファイルがあります。更新で上書き・削除されます:');
    for (const f of local.edited) console.log(`  変えた ${f}`);
    for (const f of local.added) console.log(`  足した ${f}`);
    console.log(`  残したいものは ${CONFIG}・tazuna/ などツールの外へ移してください（README「上書きされる場所と、されない場所」）`);
  } else if (!local && update && (p.changed.length || p.removed.length)) {
    console.log(`\n・${RECORD} が無いので、手で変えたファイルかどうか見分けられません。~ と - の一覧を確かめてください`);
  }
  if (update && !has('--yes') && !upgrade) {
    console.log('\n（見せただけで、書いていません。置き換えるなら --update --yes）');
    return 0;
  }
  const backups = [];
  if (local && (local.edited.length || local.added.length) && upgrade) { // 上げるときは止めない: 手で変えた・足したファイルをよけてから置き換える（消えない・入れ忘れない）
    for (const f of [...local.edited, ...local.added]) { const src = join(target, f.replace(/（.*$/, '')); if (!existsSync(src)) continue; const d = join(target, BACKUP, String(to), f.replace(/（.*$/, '')); mkdirSync(dirname(d), { recursive: true }); copyFileSync(src, d); backups.push(toPosix(relative(target, d))); }
  } else if (local && (local.edited.length || local.added.length) && !has('--force')) {
    console.error('\n止めました（何も書いていません）。移してからやり直すか、上書きしてよければ --force を付けてください');
    return 4;
  }
  for (const i of [...p.added, ...p.changed]) {
    const d = join(target, i.dst);
    mkdirSync(dirname(d), { recursive: true });
    copyFileSync(i.src, d);
  }
  for (const f of p.removed) rmSync(join(target, f), { force: true });
  if (cm.action === 'add' || cm.action === 'update') writeFileSync(join(target, CLAUDE_MD), cm.text);
  writeRecord(target, p, to, cm, parts);

  console.log(`\n✓ ${update ? '更新' : '導入'}しました（${to}・部品 ${parts.join(',')}）。git diff で確かめてコミットしてください`);
  if (backups.length) { console.log(`・手で変えていた ${backups.length} 件は ${BACKUP}/${to}/ へよけてから置き換えました。要る変更があれば ${CONFIG}・tazuna/ など上書きされない場所へ移します:`); backups.forEach((b) => console.log(`  ${b}`)); }
  if (parts.includes('docs')) fuseCheck(target);
  if (upgrade) return afterUpgrade(target, to, opt('--hub') || 'tazuna/hub', { from, keepEdited: has('--keep-edited') ? true : has('--no-keep-edited') ? false : null });
  console.log('・tools/tazuna/ と .claude/skills/tazuna-* は次の更新で上書きされます。変えたいことは ' + CONFIG + ' か tazuna/ に書いてください');
  if (!existsSync(join(target, CONFIG))) {
    console.log(`・設定（見た目・PPTX のテンプレート）は ${CONFIG} に書きます（無くても既定値で動きます。書き方は tools/tazuna/docs/DECK_FORMAT.md）`);
  } else {
    console.log(`・${CONFIG} はそのままです`);
  }
  if (cm.action === 'add') console.log(`・${CLAUDE_MD} に確認ゲート（/tazuna-gate）の節を足しました。置き場所などを変えるときは印の外に書いてください`);
  console.log('・PPTX を出すなら: pip install -r tools/tazuna/docs/requirements.txt');
  if (parts.includes('repo-map')) console.log('・構造図を作るなら: node tools/tazuna/repo-map/repo_map.mjs init（置き場所は tazuna.config.json の repo_map）');
  if (parts.includes('code-map')) console.log('・コードの中身の図を作るなら: python3 tools/tazuna/code-map/code_map.py langs（Python・C・JS・VBA とも追加の導入なし）');
  if (parts.includes('skills')) console.log('・tazuna-auto（統括・当番・ダッシュボード・承認条件・常駐説明者）を立ち上げるなら: node .claude/skills/tazuna-auto/bin/auto.mjs setup --dir tazuna/hub --ask（1 問ずつ選び、最後に動くかを試す。今ある設定は引き継ぐ。Claude Code に「tazuna を立ち上げて」でも同じ）');
  if (parts.includes('skills')) console.log('・この環境で何が使えるかを試すなら: node .claude/skills/tazuna-auto/bin/auto.mjs features --try（AI は使わない・1〜2 分）');
  console.log('・.gitignore に足すとよいもの: tools/tazuna/engine/scratchpad/  tools/tazuna/engine/dist/  __pycache__/');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
