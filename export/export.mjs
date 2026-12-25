#!/usr/bin/env node
// export.mjs — tazuna の公開パッケージを作る**唯一の経路**。
//
// 開発元のリポジトリから、明示リスト（export_manifest.json）に載ったファイルだけをステージングへ写し、
// 検査を全部通ったときだけ、手元に clone した公開リポジトリへコミットする（push はしない）。
//
//   node export.mjs --deny <deny.json> --out <ステージング先> [--manifest <file>] [--root <開発元の root>]
//                   [--check-only] [--allow-no-license]
//                   [--to-repo <公開リポジトリの手元 clone> --branch <ブランチ名>]
//
// 3 重の防御のうち ① と ② を受け持つ（③ は人の確認＝PR をユーザーがマージ）:
//   ① 明示リスト: マニフェストに 1 件ずつ書いたファイル、またはフォルダ＋拾う名前の表だけを写す。
//      丸ごとの glob（** や 拡張子なしの *）は書けない。
//   ② 検査: ステージングの最終状態を走査し、1 件でも当たれば止める（基準値・例外の持ち越しは無い）。
//      - マニフェストに無いファイルが無いこと
//      - 禁止語（--deny の JSON。tiers / words[{pattern, flags}] / allow）。本文とパス、
//        zip 形式（pptx / docx / xlsx）の中の XML、PNG のテキスト chunk まで見る
//      - 汎用の漏れ: 手元の絶対パス・メールアドレス・API キー風の文字列・秘密鍵、
//        private を宣言した図のプロジェクト JSON・props.preview / composition・.public-deny マーカー
//      - 大きさ（2 MB 超は警告・20 MB 超は失敗）
//      - 再現性（同じ入力から 2 回作って、ファイル一覧とハッシュが一致すること）
//   止まったら検査を緩めず、**送る中身の側を直す**。
//
// 禁止語の表はこのファイルに書かない（このファイル自体が公開されるため）。必ず --deny で渡す。
// 依存ゼロ（Node 18+ の標準モジュールのみ）。ネットワークには一切触れない。

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync, inflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const MB = 1024 * 1024;
export const SIZE_WARN = 2 * MB;
export const SIZE_FAIL = 20 * MB;
const STAGING_MARK = '.tazuna-staging';
const PKG_DIR = 'package';
const REPORT = 'EXPORT_REPORT.md';
const PROTECTED_BRANCHES = ['main', 'master'];

// ───────────────────────── 小道具 ─────────────────────────

const toPosix = (p) => p.split(sep).join('/');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

function findRepoRoot(start) {
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return d;
    if (dirname(d) === d) return null;
  }
}

function walk(dir, base = dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) out.push(toPosix(relative(base, p)));
  }
  return out.sort();
}

class UsageError extends Error {}

// ───────────────────────── マニフェスト ─────────────────────────

// 1 セグメント内の * だけを許す簡易 glob（** は書けない）。
function segRe(seg) {
  return new RegExp('^' + seg.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');
}
function globRe(pattern) {
  const segs = pattern.split('/');
  const res = segs.map(segRe);
  return (rel) => {
    const parts = rel.split('/');
    return parts.length === res.length && parts.every((p, i) => res[i].test(p));
  };
}

// 丸ごとの glob を拒む: ** ・ 拡張子の無い * ・ フォルダ部分の *
export function validatePattern(p, where) {
  const errs = [];
  if (typeof p !== 'string' || !p) errs.push(`${where}: 空のパターン`);
  else {
    if (p.includes('**')) errs.push(`${where}: "${p}" — ** は使えない（丸ごとの glob 禁止）`);
    if (p.startsWith('/') || p.split('/').includes('..')) errs.push(`${where}: "${p}" — 外へ出るパスは書けない`);
    const segs = p.split('/');
    const last = segs[segs.length - 1];
    if (segs.slice(0, -1).some((s) => s.includes('*'))) errs.push(`${where}: "${p}" — フォルダ部分に * は書けない（フォルダは名前で列挙する）`);
    if (last.includes('*') && !/^[^*]*\*[^*]*\.[A-Za-z0-9]+$/.test(last)) {
      errs.push(`${where}: "${p}" — * を使うときは拡張子まで書く（例 "*.js"）`);
    }
  }
  return errs;
}

export function loadManifest(path) {
  const m = JSON.parse(readFileSync(path, 'utf8'));
  const errs = [];
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) errs.push('version は X.Y.Z で書く');
  if (m.name !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(m.name)) errs.push('name は英数字と . _ - で書く');
  if (!Array.isArray(m.entries) || !m.entries.length) errs.push('entries が空');
  for (const [i, e] of (m.entries || []).entries()) {
    const w = `entries[${i}]`;
    if (!e.from || !e.to) { errs.push(`${w}: from と to が要る`); continue; }
    for (const k of ['from', 'to']) {
      if (e[k].startsWith('/') || e[k].split('/').includes('..')) errs.push(`${w}.${k}: 外へ出るパスは書けない`);
    }
    if (e.include !== undefined) {
      if (!Array.isArray(e.include) || !e.include.length) errs.push(`${w}: include は 1 件以上の配列`);
      if (!Array.isArray(e.exclude)) errs.push(`${w}: フォルダの項目は exclude を明示する（無ければ []）`);
      for (const p of e.include || []) errs.push(...validatePattern(p, `${w}.include`));
      for (const p of e.exclude || []) {
        if (typeof p !== 'string' || !p || p.includes('**')) errs.push(`${w}.exclude: "${p}" — ** は使えない`);
      }
    }
  }
  for (const [i, r] of (m.rewrites || []).entries()) {
    if (!Array.isArray(r.files) || !r.files.length || typeof r.from !== 'string' || !r.from || typeof r.to !== 'string') {
      errs.push(`rewrites[${i}]: files（書き出し先のパスの配列）・from・to が要る`);
    }
  }
  if (m.complete) {
    if (!Array.isArray(m.complete.roots) || !m.complete.roots.length) errs.push('complete.roots は 1 件以上の配列');
    for (const r of m.complete.roots || []) if (typeof r !== 'string' || !r || r.startsWith('/') || r.split('/').includes('..') || /\*./.test(r)) errs.push(`complete.roots: "${r}" — * は末尾にだけ書ける`);
    for (const [i, x] of (m.complete.except || []).entries()) if (!x || !x.path || !x.why) errs.push(`complete.except[${i}]: path と why（配らない理由）が要る`);
  }
  if (m.license && (!m.license.from || !m.license.to)) errs.push('license: from と to が要る');
  if (errs.length) throw new UsageError('マニフェストの誤り:\n  ' + errs.join('\n  '));
  return m;
}

// マニフェスト → [{from, to}]（開発元の root からの相対パス）
export function planFiles(manifest, root) {
  const plan = [];
  const findings = [];
  for (const [i, e] of manifest.entries.entries()) {
    const abs = join(root, e.from);
    if (!existsSync(abs)) { findings.push({ check: 'manifest', file: e.from, msg: `entries[${i}] の元がありません` }); continue; }
    const st = statSync(abs);
    if (st.isFile()) {
      if (e.include) findings.push({ check: 'manifest', file: e.from, msg: `entries[${i}] はファイルなので include は書かない` });
      plan.push({ from: e.from, to: e.to });
      continue;
    }
    if (!e.include) { findings.push({ check: 'manifest', file: e.from, msg: `entries[${i}] はフォルダなので include（拾う名前の表）が要る` }); continue; }
    const all = walk(abs);
    const inc = e.include.map((p) => [p, globRe(p)]);
    const exc = e.exclude.map(globRe);
    const used = new Set();
    for (const rel of all) {
      const hit = inc.find(([, re]) => re(rel));
      if (!hit) continue;
      if (exc.some((re) => re(rel))) continue;
      used.add(hit[0]);
      plan.push({ from: toPosix(join(e.from, rel)), to: toPosix(join(e.to, rel)) });
    }
    for (const [p] of inc) {
      if (!used.has(p)) findings.push({ check: 'manifest', file: e.from, msg: `include "${p}" に当たるファイルがありません（古い表になっていないか）` });
    }
  }
  if (manifest.license) {
    if (existsSync(join(root, manifest.license.from))) plan.push({ from: manifest.license.from, to: manifest.license.to, license: true });
  }
  const seen = new Map();
  for (const f of plan) {
    if (seen.has(f.to)) findings.push({ check: 'manifest', file: f.to, msg: `書き出し先が重複（${seen.get(f.to)} と ${f.from}）` });
    seen.set(f.to, f.from);
  }
  if (seen.has('VERSION')) findings.push({ check: 'manifest', file: 'VERSION', msg: 'VERSION は version から生成するので entries に書かない' });
  return { plan: plan.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0)), findings };
}

// 配り忘れの検査: complete.roots の中の追跡しているファイルが、書き出しにも except にも無ければ findings に出す
export function missingFiles(manifest, root, plan) {
  if (!manifest.complete) return [];
  const shipped = new Set(plan.map((f) => f.from)); const except = manifest.complete.except || []; const used = new Set(); const findings = [];
  for (const r of manifest.complete.roots) {
    const star = r.endsWith('*'); const base = star ? dirname(r) : r; const head = star ? r.slice(base.length + 1, -1) : '';
    if (!existsSync(join(root, base))) { findings.push({ check: 'complete', file: r, msg: 'complete.roots のフォルダがありません' }); continue; }
    let files; // git が追跡しているものだけを見る（__pycache__ などの生成物は数えない）
    try { files = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '--', base], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); } catch { files = []; }
    for (const f of files) {
      if (star && !f.slice(base.length + 1).startsWith(head)) continue;
      if (shipped.has(f)) continue;
      const ex = except.find((x) => x.path === f || f.startsWith(`${x.path.replace(/\/$/, '')}/`));
      if (ex) { used.add(ex.path); continue; }
      findings.push({ check: 'complete', file: f, msg: '配る表（entries）に載っていません。載せるか、配らない理由を complete.except に書く' });
    }
  }
  for (const x of except) if (!used.has(x.path)) findings.push({ check: 'complete', file: x.path, msg: 'complete.except に当たるファイルがありません（古い表になっていないか）' });
  return findings;
}

// ───────────────────────── ステージング ─────────────────────────

function prepareOut(out) {
  if (existsSync(out)) {
    const names = readdirSync(out);
    if (names.length && !names.includes(STAGING_MARK)) {
      throw new UsageError(`--out ${out} は空ではなく、前回のステージングでもありません（消さないので別の場所を指定してください）`);
    }
    rmSync(join(out, PKG_DIR), { recursive: true, force: true });
    rmSync(join(out, REPORT), { force: true });
  }
  mkdirSync(join(out, PKG_DIR), { recursive: true });
  writeFileSync(join(out, STAGING_MARK), 'tazuna export staging\n');
}

const TEXT_EXT = /\.(md|txt|json|js|mjs|cjs|css|html|svg|py|yaml|yml|toml|csv|xml|rels|sh)$/i;

// 写す（rewrites はテキストにだけ当てる）。戻り値: 書き換えの記録
export function stage(plan, manifest, root, pkgDir) {
  const rewrites = (manifest.rewrites || []).map((r) => ({ ...r, hits: {} }));
  const byFile = new Map();
  for (const r of rewrites) for (const f of r.files) (byFile.get(f) || byFile.set(f, []).get(f)).push(r);
  for (const f of plan) {
    const dst = join(pkgDir, f.to);
    mkdirSync(dirname(dst), { recursive: true });
    const rs = byFile.get(f.to);
    if (!rs) { copyFileSync(join(root, f.from), dst); continue; }
    let text = readFileSync(join(root, f.from), 'utf8');
    for (const r of rs) {
      const n = text.split(r.from).length - 1;
      r.hits[f.to] = n;
      text = text.split(r.from).join(r.to);
    }
    writeFileSync(dst, text);
  }
  writeFileSync(join(pkgDir, 'VERSION'), manifest.version + '\n');
  const findings = [];
  const planned = new Set(plan.map((f) => f.to));
  for (const r of rewrites) {
    for (const f of r.files) {
      if (!planned.has(f)) findings.push({ check: 'rewrite', file: f, msg: `書き換え "${r.from}" の対象が書き出しに含まれていません` });
      else if (!r.hits[f]) findings.push({ check: 'rewrite', file: f, msg: `書き換え "${r.from}" が 1 件も当たりません（古い表になっていないか）` });
    }
  }
  return { rewrites, findings };
}

export function hashTree(dir) {
  return walk(dir).map((rel) => {
    const buf = readFileSync(join(dir, rel));
    return { path: rel, size: buf.length, sha256: sha256(buf) };
  });
}

// ───────────────────────── 中身の取り出し（検査用） ─────────────────────────

const isZip = (b) => b.length > 4 && b.readUInt32LE(0) === 0x04034b50;
const isPng = (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const hasNul = (b) => b.subarray(0, 8000).includes(0);

// zip（pptx / docx / xlsx）の中身を [{name, data}] で返す。読めない形式は throw。
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip の終端（EOCD）が見つかりません');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip の目次が壊れています');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const loff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const ln = buf.readUInt16LE(loff + 26);
    const lx = buf.readUInt16LE(loff + 28);
    const raw = buf.subarray(loff + 30 + ln + lx, loff + 30 + ln + lx + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = inflateRawSync(raw);
    else throw new Error(`zip の圧縮方式 ${method} は読めません（${name}）`);
    out.push({ name, data });
  }
  return out;
}

// PNG のテキスト chunk（tEXt / zTXt / iTXt / eXIf）。作成者名などのメタデータが入りうる所だけ。
export function pngText(buf) {
  const parts = [];
  let p = 8;
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.subarray(p + 4, p + 8).toString('latin1');
    const data = buf.subarray(p + 8, p + 8 + len);
    p += 12 + len;
    try {
      if (type === 'tEXt') parts.push(data.toString('latin1').replace('\0', ': '));
      else if (type === 'zTXt') {
        const z = data.indexOf(0);
        parts.push(data.subarray(0, z).toString('latin1') + ': ' + inflateSync(data.subarray(z + 2)).toString('latin1'));
      } else if (type === 'iTXt') {
        const z = data.indexOf(0);
        const comp = data[z + 1];
        let q = data.indexOf(0, z + 3); q = data.indexOf(0, q + 1);
        const body = data.subarray(q + 1);
        parts.push(data.subarray(0, z).toString('utf8') + ': ' + (comp ? inflateSync(body) : body).toString('utf8'));
      } else if (type === 'eXIf') parts.push(data.toString('latin1').replace(/[^\x20-\x7e]+/g, '\n'));
    } catch { parts.push(`(${type} chunk を読めませんでした)`); }
    if (type === 'IEND') break;
  }
  return parts.join('\n');
}

// 1 ファイル → 検査する文字列の一覧 [{where, text}]。読めないバイナリは unreadable を返す。
export function textsOf(rel, buf) {
  const texts = [{ where: rel + ' (パス)', text: rel, line0: true }];
  if (isZip(buf)) {
    let entries;
    try { entries = readZip(buf); } catch (e) { return { texts, unreadable: e.message }; }
    for (const { name, data } of entries) {
      texts.push({ where: `${rel}!${name} (パス)`, text: name, line0: true });
      if (isPng(data)) { const t = pngText(data); if (t) texts.push({ where: `${rel}!${name}`, text: t }); }
      else if (!hasNul(data)) texts.push({ where: `${rel}!${name}`, text: data.toString('utf8') });
      // それ以外（jpeg・emf などの画像）は中身を読まない。テンプレートの画像は人の確認に任せる
    }
    return { texts };
  }
  if (isPng(buf)) {
    const t = pngText(buf);
    if (t) texts.push({ where: rel, text: t });
    return { texts };
  }
  if (hasNul(buf)) return { texts, unreadable: 'zip でも PNG でもないバイナリ（中身を検査できない）' };
  texts.push({ where: rel, text: buf.toString('utf8') });
  return { texts };
}

const lineAt = (text, idx) => text.slice(0, idx).split('\n').length;

// 長さを保ったまま allow の部分を空白にする（行番号を狂わせない）
function blank(text, res) {
  for (const re of res) text = text.replace(re, (m) => m.replace(/[^\n]/g, ' '));
  return text;
}

function scanTexts(texts, rules, allow, check) {
  const out = [];
  for (const t of texts) {
    const body = blank(t.text, allow);
    for (const r of rules) {
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(body))) {
        if (!m[0]) { r.re.lastIndex++; continue; }
        if (r.skip && r.skip(m[0])) continue;
        const line = t.line0 ? 0 : lineAt(body, m.index);
        const snippet = m[0].length > 40 ? m[0].slice(0, 37) + '…' : m[0];
        out.push({ check, file: t.where, line, msg: `${r.label}: "${snippet}"` });
      }
    }
  }
  return out;
}

// ───────────────────────── 検査 ─────────────────────────

export function loadDeny(path) {
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(cfg.words) || !cfg.words.length) throw new UsageError(`--deny ${path}: words が空です`);
  const mk = (w) => ({
    re: new RegExp(w.pattern, 'g' + (w.flags || '').replace('g', '')),
    label: `禁止語 [${w.tier || '?'}] ${w.id || w.pattern}`,
  });
  // tier "W" は警告のみ（止めない）。名前・会社名らしい並びなど、誤検知を含む検出に使う
  const rules = cfg.words.filter((w) => w.tier !== 'W').map(mk);
  const warnRules = cfg.words.filter((w) => w.tier === 'W').map(mk);
  const allow = (cfg.allow || []).map((a) => new RegExp(a.pattern, 'g'));
  return { rules, warnRules, allow, count: rules.length };
}

// 汎用の漏れ（どのリポジトリでも公開してはいけない形）。ここに個別の語は書かない。
const ALLOWED_EMAIL = /@example\.(?:com|org|net)$|^a@b\.co$/i;
export const LEAK_RULES = [
  { re: /\/home\/[A-Za-z0-9._-]+/g, label: '手元の絶対パス（/home/…）' },
  { re: /\/Users\/[A-Za-z0-9._-]+\//g, label: '手元の絶対パス（/Users/…）' },
  { re: /(?<![\w.-])\/root\/[A-Za-z0-9._-]/g, label: '手元の絶対パス（/root/…）' },
  { re: /\/tmp\/claude/g, label: 'セッションの一時フォルダ（tmp の claude…）' },
  {
    re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
    label: 'メールアドレス', skip: (s) => ALLOWED_EMAIL.test(s),
  },
  { re: /\bsk-[A-Za-z0-9_-]{20,}/g, label: 'API キー風（sk-…）' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g, label: 'GitHub トークン風' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, label: 'GitHub トークン風' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, label: 'AWS アクセスキー風' },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g, label: 'Google API キー風' },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, label: 'Slack トークン風' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, label: '秘密鍵' },
];

// 図のプロジェクト JSON の公開可否（public_sync_guard と同じ考え方）
export function jsonFindings(rel, text) {
  if (!rel.endsWith('.json') || !text.includes('"project"')) return [];
  let doc;
  try { doc = JSON.parse(text); } catch { return []; }
  if (!doc || typeof doc.project !== 'object' || doc.project === null) return [];
  if (!doc.graph && !Array.isArray(doc.diagrams)) return [];
  const out = [];
  if (doc.project.visibility === 'private') out.push({ check: 'leak', file: rel, line: 0, msg: 'project.visibility が "private"（非公開の構造図）' });
  const nodes = [...(doc.graph?.nodes || []), ...(doc.diagrams || []).flatMap((d) => d?.nodes || [])];
  const pv = nodes.filter((n) => n?.props?.preview !== undefined).length;
  if (pv) out.push({ check: 'leak', file: rel, line: 0, msg: `${pv} 件のノードに props.preview（ファイル本文の抜粋）` });
  const cp = nodes.filter((n) => n?.props?.composition !== undefined).length;
  if (cp) out.push({ check: 'leak', file: rel, line: 0, msg: `${cp} 件のノードに props.composition（中身から数えた内訳）` });
  return out;
}

export function checkStaged(pkgDir, plan, deny) {
  const findings = [];
  const warnings = [];
  const files = walk(pkgDir);
  const expected = new Set([...plan.map((f) => f.to), 'VERSION']);
  for (const f of files) if (!expected.has(f)) findings.push({ check: 'manifest', file: f, line: 0, msg: 'マニフェストに無いファイルがステージングにある' });
  for (const f of expected) if (!files.includes(f)) findings.push({ check: 'manifest', file: f, line: 0, msg: 'マニフェストにあるのにステージングに無い' });
  let total = 0;
  for (const rel of files) {
    const buf = readFileSync(join(pkgDir, rel));
    total += buf.length;
    if (rel.split('/').includes('.public-deny')) findings.push({ check: 'leak', file: rel, line: 0, msg: '.public-deny マーカー（公開しない指定）' });
    if (buf.length > SIZE_FAIL) findings.push({ check: 'size', file: rel, line: 0, msg: `${(buf.length / MB).toFixed(1)} MB（上限 20 MB）` });
    else if (buf.length > SIZE_WARN) warnings.push({ check: 'size', file: rel, line: 0, msg: `${(buf.length / MB).toFixed(1)} MB（2 MB 超）` });
    const { texts, unreadable } = textsOf(rel, buf);
    if (unreadable) findings.push({ check: 'binary', file: rel, line: 0, msg: unreadable });
    findings.push(...scanTexts(texts, deny.rules, deny.allow, 'deny'));
    findings.push(...scanTexts(texts, LEAK_RULES, [], 'leak'));
    warnings.push(...scanTexts(texts, deny.warnRules || [], deny.allow, 'deny-warn'));
    if (!isZip(buf) && !hasNul(buf)) findings.push(...jsonFindings(rel, buf.toString('utf8')));
  }
  return { findings, warnings, count: files.length, total };
}

// ───────────────────────── 本体 ─────────────────────────

function trackedSet(root) {
  try {
    return new Set(git(root, ['ls-files', '-z']).split('\0').filter(Boolean));
  } catch { return null; }
}

// 開発元のコミット。書き出す元のファイルに未コミットの変更があればそう書く。
// 開発元は非公開のことがあるので、公開される報告（EXPORT_REPORT.md）には書かず、手元の端末にだけ出す。
function sourceCommit(root, plan) {
  let head;
  try { head = git(root, ['rev-parse', '--short=12', 'HEAD']).trim(); } catch { return '(git 管理外)'; }
  try {
    const froms = plan.map((f) => f.from);
    let dirty = false;
    for (let i = 0; i < froms.length && !dirty; i += 200) {
      dirty = !!git(root, ['status', '--porcelain', '--untracked-files=no', '--', ...froms.slice(i, i + 200)]).trim();
    }
    return dirty ? `${head}（＋未コミットの変更）` : head;
  } catch { return head; }
}

function areaOf(to) {
  const i = to.indexOf('/');
  return i < 0 ? '(直下)' : to.slice(0, i) + '/';
}

export function runExport(o) {
  const deny = loadDeny(o.deny);
  const manifest = loadManifest(o.manifest);
  const root = o.root;
  const out = resolve(o.out);
  prepareOut(out);
  const pkgDir = join(out, PKG_DIR);

  const { plan, findings: planFindings } = planFiles(manifest, root);
  planFindings.push(...missingFiles(manifest, root, plan));
  const findings = planFindings.map((f) => ({ line: 0, ...f }));

  // 開発元が git なら、追跡していないファイル（手元の一時物）は書き出さない
  const tracked = trackedSet(root);
  if (tracked) {
    for (const f of plan) if (!tracked.has(f.from)) findings.push({ check: 'manifest', file: f.from, line: 0, msg: 'git が追跡していないファイル（手元の一時物は書き出さない）' });
  }

  const { rewrites, findings: rwFindings } = stage(plan, manifest, root, pkgDir);
  findings.push(...rwFindings.map((f) => ({ line: 0, ...f })));
  const staged = checkStaged(pkgDir, plan, deny);
  findings.push(...staged.findings);
  const warnings = [...staged.warnings];

  // 再現性: もう一度別の場所に作って、一覧とハッシュを比べる
  const hashes = hashTree(pkgDir);
  const again = join(out, '.repro');
  rmSync(again, { recursive: true, force: true });
  mkdirSync(again, { recursive: true });
  stage(plan, manifest, root, again);
  const hashes2 = hashTree(again);
  rmSync(again, { recursive: true, force: true });
  const a = JSON.stringify(hashes), b = JSON.stringify(hashes2);
  const reproducible = a === b;
  if (!reproducible) findings.push({ check: 'repro', file: '(全体)', line: 0, msg: '2 回作った結果が一致しない（時刻などが混ざっていないか）' });

  const hasLicense = plan.some((f) => f.license);
  if (!hasLicense) {
    const msg = `LICENSE がありません（${manifest.license?.from || 'manifest.license'}）。公開前にユーザーがライセンスを選ぶこと`;
    if (o.toRepo || !o.allowNoLicense) findings.push({ check: 'license', file: manifest.license?.to || 'LICENSE', line: 0, msg });
    else warnings.push({ check: 'license', file: manifest.license?.to || 'LICENSE', line: 0, msg: msg + '（--allow-no-license で続行）' });
  }

  const result = {
    name: manifest.name || 'tazuna', version: manifest.version, commit: sourceCommit(root, plan), plan, hashes, rewrites,
    findings, warnings, count: staged.count, total: staged.total, reproducible, denyCount: deny.count,
  };
  const report = renderReport(result);
  // 報告書も公開される（PR の本文になる）ので、同じ検査を当てる
  const selfCheck = [
    ...scanTexts([{ where: REPORT, text: report }], deny.rules, deny.allow, 'deny'),
    ...scanTexts([{ where: REPORT, text: report }], LEAK_RULES, [], 'leak'),
  ];
  if (selfCheck.length) {
    findings.push(...selfCheck);
    result.findings = findings;
  }
  writeFileSync(join(out, REPORT), selfCheck.length ? renderReport(result) : report);
  result.pkgDir = pkgDir;
  result.reportPath = join(out, REPORT);
  return result;
}

export function renderReport(r) {
  const L = [];
  const ok = !r.findings.length;
  L.push(`# ${r.name} v${r.version} の書き出し`);
  L.push('');
  L.push(`- 版: **${r.version}**`);
  L.push(`- ファイル: ${r.count} 件・合計 ${(r.total / MB).toFixed(2)} MB`);
  L.push(`- 検査: ${ok ? '**すべて通過**' : `**${r.findings.length} 件の指摘で停止**`}（禁止語 ${r.denyCount} 語・汎用の漏れ ${LEAK_RULES.length} 種・明示リスト・大きさ・再現性）`);
  L.push('');
  L.push('## 部品ごとの件数');
  L.push('');
  L.push('| 部品 | 件数 |');
  L.push('|---|---|');
  const areas = {};
  for (const h of r.hashes) areas[areaOf(h.path)] = (areas[areaOf(h.path)] || 0) + 1;
  for (const k of Object.keys(areas).sort()) L.push(`| \`${k}\` | ${areas[k]} |`);
  L.push('');
  L.push('## 検査結果');
  L.push('');
  const checks = [
    ['manifest', '明示リストの通りであること（余計なファイル・追跡外のファイルが無い）'],
    ['deny', '禁止語（本文・パス・JSON などの設定ファイル（`*.lock.json` を含む）・zip の中の XML・PNG のテキスト）'],
    ['leak', '汎用の漏れ（絶対パス・メール・鍵・private な図・preview・.public-deny）'],
    ['binary', '検査できないバイナリが無い'],
    ['size', '大きさ（20 MB 超で失敗）'],
    ['repro', '再現性（2 回作って一致）'],
    ['rewrite', '書き換え表がすべて当たる'],
    ['license', 'LICENSE がある'],
  ];
  L.push('| 検査 | 結果 |');
  L.push('|---|---|');
  for (const [k, label] of checks) {
    const n = r.findings.filter((f) => f.check === k).length;
    const w = r.warnings.filter((f) => f.check === k).length;
    L.push(`| ${label} | ${n ? `✗ ${n} 件` : w ? `△ 警告 ${w} 件` : '✓'} |`);
  }
  if (r.findings.length) {
    L.push('');
    L.push('### 指摘');
    L.push('');
    for (const f of r.findings) L.push(`- [${f.check}] \`${f.file}${f.line ? ':' + f.line : ''}\` ${f.msg}`);
  }
  if (r.warnings.length) {
    L.push('');
    L.push('### 警告');
    L.push('');
    for (const f of r.warnings) L.push(`- [${f.check}] \`${f.file}\` ${f.msg}`);
  }
  const rws = (r.rewrites || []).filter((x) => Object.keys(x.hits).length);
  if (rws.length) {
    L.push('');
    L.push('## 書き換え（開発元の場所 → 配る場所）');
    L.push('');
    L.push('| ファイル | 置き換え | 件数 |');
    L.push('|---|---|---|');
    for (const x of rws) for (const [f, n] of Object.entries(x.hits)) L.push(`| \`${f}\` | \`${x.from}\` → \`${x.to}\` | ${n} |`);
  }
  L.push('');
  L.push('## ファイル一覧');
  L.push('');
  L.push('| ファイル | 大きさ | sha256 |');
  L.push('|---|---:|---|');
  for (const h of r.hashes) L.push(`| \`${h.path}\` | ${h.size} | \`${h.sha256}\` |`);
  L.push('');
  return L.join('\n');
}

// 公開リポジトリの手元 clone へ反映してコミットする。push とリモート操作は一切しない。
export function toRepo(pkgDir, clone, branch, version, name = 'tazuna') {
  clone = resolve(clone);
  if (!branch) throw new UsageError('--to-repo には --branch が要ります');
  if (PROTECTED_BRANCHES.includes(branch)) throw new UsageError(`--branch ${branch} には書けません（main へは PR で入れる）`);
  if (!/^[A-Za-z0-9._\/-]+$/.test(branch) || branch.startsWith('-')) throw new UsageError(`--branch の名前が不正です: ${branch}`);
  let top;
  try { top = git(clone, ['rev-parse', '--show-toplevel']).trim(); } catch { throw new UsageError(`--to-repo ${clone} は git のリポジトリではありません`); }
  if (resolve(top) !== clone) throw new UsageError(`--to-repo はリポジトリの直下を指定してください（${top}）`);
  const status = git(clone, ['status', '--porcelain']).trim();
  if (status) throw new UsageError(`--to-repo ${clone} に未コミットの変更があります。片付けてから実行してください:\n${status}`);
  const exists = (() => { try { git(clone, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]); return true; } catch { return false; } })();
  git(clone, exists ? ['checkout', '--quiet', branch] : ['checkout', '--quiet', '-b', branch]);
  const cur = git(clone, ['symbolic-ref', '--short', 'HEAD']).trim();
  if (cur !== branch || PROTECTED_BRANCHES.includes(cur)) throw new UsageError(`ブランチの切り替えに失敗しました（いま ${cur}）`);

  const want = new Set(walk(pkgDir));
  const have = git(clone, ['ls-files', '-z']).split('\0').filter(Boolean);
  const removed = [];
  for (const f of have) {
    if (!want.has(f)) { rmSync(join(clone, f), { force: true }); removed.push(f); }
  }
  for (const f of want) {
    const dst = join(clone, f);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(join(pkgDir, f), dst);
  }
  git(clone, ['add', '-A']);
  const changed = git(clone, ['diff', '--cached', '--name-status']).trim();
  if (!changed) return { committed: false, branch, removed, changed: '' };
  git(clone, ['commit', '--quiet', '-m', `export: ${name} v${version}`]);
  return { committed: true, branch, removed, changed, head: git(clone, ['rev-parse', '--short', 'HEAD']).trim() };
}

function parseArgs(argv) {
  const o = { checkOnly: false, allowNoLicense: false };
  const need = (i, name) => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new UsageError(`${name} に値がありません`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--deny': o.deny = need(i, a); i++; break;
      case '--out': o.out = need(i, a); i++; break;
      case '--manifest': o.manifest = need(i, a); i++; break;
      case '--root': o.root = need(i, a); i++; break;
      case '--to-repo': o.toRepo = need(i, a); i++; break;
      case '--branch': o.branch = need(i, a); i++; break;
      case '--check-only': o.checkOnly = true; break;
      case '--allow-no-license': o.allowNoLicense = true; break;
      case '-h': case '--help': o.help = true; break;
      default: throw new UsageError(`知らない引数: ${a}`);
    }
  }
  return o;
}

const USAGE = `使い方:
  node export.mjs --deny <deny.json> --out <ステージング先> [--manifest <file>] [--root <開発元の root>]
                  [--check-only] [--allow-no-license]
                  [--to-repo <公開リポジトリの手元 clone> --branch <ブランチ名>]

  --deny       禁止語の表（必須。tiers / words[{tier,id,pattern,flags}] / allow の JSON）
  --out        ステージング先（空か、前回のステージング）。package/ と ${REPORT} を書く
  --manifest   明示リスト（既定: このファイルの隣の export_manifest.json）
  --root       開発元のリポジトリ root（既定: マニフェストのある所から上へ .git を探す）
  --check-only 作って検査するだけ（--to-repo と併用不可）
  --allow-no-license  LICENSE が無くても止めない（試しの実行用。--to-repo では使えない）
  --to-repo    検査が全部通ったら、手元 clone の --branch に反映してコミットする（push はしない）`;

export function main(argv = process.argv.slice(2)) {
  let o;
  try {
    o = parseArgs(argv);
    if (o.help) { console.log(USAGE); return 0; }
    if (!o.deny) throw new UsageError('--deny <deny.json> が必要です（禁止語の表なしでは書き出さない）');
    if (!existsSync(o.deny)) throw new UsageError(`--deny のファイルがありません: ${o.deny}`);
    if (!o.out) throw new UsageError('--out <ステージング先> が必要です');
    if (o.checkOnly && o.toRepo) throw new UsageError('--check-only と --to-repo は一緒に使えません');
    if (o.toRepo && o.allowNoLicense) throw new UsageError('--to-repo では --allow-no-license は使えません（ライセンスを選んでから）');
    if (o.branch && !o.toRepo) throw new UsageError('--branch は --to-repo と一緒に使います');
    o.manifest = resolve(o.manifest || join(HERE, 'export_manifest.json'));
    if (!existsSync(o.manifest)) throw new UsageError(`マニフェストがありません: ${o.manifest}`);
    o.root = resolve(o.root || findRepoRoot(dirname(o.manifest)) || process.cwd());
    if (o.toRepo && resolve(o.toRepo) === o.root) throw new UsageError('--to-repo に開発元のリポジトリ自身は指定できません');
  } catch (e) {
    if (e instanceof UsageError) { console.error('誤り: ' + e.message + '\n\n' + USAGE); return 2; }
    throw e;
  }

  let r;
  try { r = runExport(o); } catch (e) {
    if (e instanceof UsageError) { console.error('誤り: ' + e.message); return 2; }
    throw e;
  }
  for (const f of r.findings) console.error(`✗ [${f.check}] ${f.file}${f.line ? ':' + f.line : ''}  ${f.msg}`);
  for (const f of r.warnings) console.log(`△ [${f.check}] ${f.file}  ${f.msg}`);
  const areas = {};
  for (const h of r.hashes) areas[areaOf(h.path)] = (areas[areaOf(h.path)] || 0) + 1;
  console.log(`${r.name} v${r.version}: ${r.count} ファイル（${Object.entries(areas).map(([k, n]) => `${k} ${n}`).join('・')}）・${(r.total / MB).toFixed(2)} MB`);
  console.log(`報告: ${r.reportPath}`);
  console.log(`開発元のコミット（手元だけに表示・報告には書かない）: ${r.commit}`);
  if (r.findings.length) {
    console.error(`✗ ${r.findings.length} 件の指摘で停止しました。検査を緩めず、送る中身の側を直してください。`);
    return 1;
  }
  console.log('✓ 検査はすべて通りました');
  if (!o.toRepo) return 0;
  try {
    const t = toRepo(r.pkgDir, o.toRepo, o.branch, r.version, r.name);
    if (!t.committed) console.log(`変更なし（${t.branch}）。コミットしませんでした`);
    else console.log(`コミットしました: ${t.branch} ${t.head}「export: ${r.name} v${r.version}」（push はしていません。PR は人が作る）`);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) { console.error('誤り: ' + e.message); return 2; }
    throw e;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
