// features.mjs — この環境で、入れた機能が使えるか（機能の表 templates/features.json が正本）。auto.mjs から呼ぶ。依存ゼロ（Node 標準のみ）。
//   見る（普段）: 要る物があるかだけ。すぐ終わる
//   試す（--try。上げた時・立ち上げた時）: 道具を一時フォルダで小さく動かす。AI は使わない
//   試した記録は <hub>/.local/features.json（git に入れない・この PC の外へ出ない）。「使わない」は setup.json の features_off（まだ無ければ記録の off）
//   状態: ok 使える ／ later 使うときに入れる（部品が無いのが正常。頼まれたら道具が自分で入れる） ／ setup 設定が要る ／ broken 前は動いていたのに動かない ／ off 使わない（人が選んだ）

import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL, loadSetup } from './setup.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FEATURES_FILE = join(HERE, '../templates/features.json');
export const STATES = { broken: ['✗', '壊れている'], setup: ['!', '設定が要る'], ok: ['✓', '使える'], later: ['○', '使うときに入れる'], off: ['・', '使わない'] };
const PY = process.platform === 'win32' ? 'python' : 'python3';
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const posix = (p) => String(p).split('\\').join('/');
const num = (v) => String(v || '0').split('.').map((x) => Number(x) || 0);
export const newer = (a, b) => { const x = num(a); const y = num(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

export const loadFeatures = (file = FEATURES_FILE) => (readJson(file) || {}).features || [];
// 図エンジンの置き場所（リポジトリからの相対）: 開発元か、入れた先
export const engineOf = (root) => ['tools/tazuna/engine', 'tools/diagram_engine'].find((d) => existsSync(join(root, d, 'bin/svg.mjs'))) || 'tools/tazuna/engine';
const recFile = (dir) => join(dir, LOCAL, 'features.json');
export const loadRecord = (dir) => ({ tried: {}, off: [], ...(readJson(recFile(dir)) || {}) });
export function saveRecord(dir, rec) {
  mkdirSync(join(dir, LOCAL), { recursive: true });
  if (!existsSync(join(dir, LOCAL, '.gitignore'))) writeFileSync(join(dir, LOCAL, '.gitignore'), '*\n');
  writeFileSync(recFile(dir), `${JSON.stringify(rec, null, 1)}\n`);
}
export function forgetChecks(dir) { const rec = loadRecord(dir); const ids = loadFeatures().filter((f) => f.check && rec.tried[f.id]); if (!ids.length) return; for (const f of ids) delete rec.tried[f.id]; saveRecord(dir, rec); }
export const offIds = (dir) => new Set([...(loadSetup(dir).features_off || []), ...(loadRecord(dir).off || [])]);
export function setOff(dir, id, off) {
  if (!loadFeatures().some((f) => f.id === id)) return false;
  const f = join(dir, 'setup.json'); const su = readJson(f); const edit = (xs) => [...(xs || []).filter((x) => x !== id), ...(off ? [id] : [])];
  const rec = loadRecord(dir); rec.off = su ? (rec.off || []).filter((x) => x !== id) : edit(rec.off); saveRecord(dir, rec);
  if (su) { su.features_off = edit(su.features_off); if (!su.features_off.length) delete su.features_off; writeFileSync(f, `${JSON.stringify(su, null, 2)}\n`); }
  return true;
}

// 表の抜け: 入っている tazuna のスキル・道具のフォルダのうち、受け持つ行が無いもの（機能を足したのに表に足し忘れた）
export const NOT_FEATURE = ['tests', 'package']; // 開発元だけにあるもの
export function featureGaps(root, features = loadFeatures()) {
  const have = new Set(features.flatMap((f) => f.covers || [])); const ls = (d) => { try { return readdirSync(join(root, d), { withFileTypes: true }).filter((e) => e.isDirectory() && !/^[._]/.test(e.name)).map((e) => e.name); } catch { return []; } };
  return [...ls('.claude/skills').filter((n) => /^tazuna-/.test(n)).map((n) => `skill:${n}`), ...ls('tools/tazuna').filter((n) => !NOT_FEATURE.includes(n)).map((n) => `tool:${n}`)].filter((x) => !have.has(x));
}

// 要る Python の部品をまとめて 1 回で調べる（読み込まずに場所だけ見る）。Python が無ければ null
export function pyMissing(mods, run = execFileSync) {
  if (!mods.length) return new Set();
  try { const out = run(PY, ['-c', `import importlib.util as u,sys\nprint(' '.join(m for m in sys.argv[1:] if u.find_spec(m) is None))`, ...mods], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }); return new Set(String(out).trim().split(/\s+/).filter(Boolean)); } catch { return null; }
}
const fill = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
const usesPy = (f) => (f.needs || []).some((n) => n.startsWith('py:')) || (f.try || []).some((a) => a[0] === '{py}');

// 1 機能 1 行の状態。checks = { 名前: () => ({ ok, why }) }（運用の点検。auto.mjs が渡す）
export function featureRows(dir, { root = '.', checks = {}, features = loadFeatures(), run = execFileSync } = {}) {
  const a = loadSetup(dir).answers || {}; const rec = loadRecord(dir); const off = offIds(dir);
  const vars = { node: 'node', py: PY, auto: '.claude/skills/tazuna-auto/bin/auto.mjs', engine: engineOf(root), hub: posix(relative(root, dir)) || '.', tmp: '' };
  const list = features.filter((f) => (f.covers || []).some((c) => c.startsWith('skill:') && existsSync(join(root, '.claude/skills', c.slice(6), 'SKILL.md'))))
    .filter((f) => Object.entries(f.when || {}).every(([k, vs]) => vs.includes(a[k])));
  const act = list.filter((f) => !off.has(f.id));
  const miss = act.some(usesPy) ? pyMissing([...new Set(act.flatMap((f) => (f.needs || []).filter((n) => n.startsWith('py:')).map((n) => n.slice(3))))].concat('sys'), run) : new Set();
  return list.map((f) => {
    const row = { id: f.id, group: f.group, name: f.name, what: f.what, say: f.say || '', since: f.since, fix: fill(f.fix || '', vars), fixNote: f.note || '', isNew: !!rec.from && newer(f.since, rec.from), why: '', tried: rec.tried[f.id]?.at || '' };
    if (off.has(f.id)) return { ...row, state: 'off' };
    const bad = []; let part = false;
    if (usesPy(f) && miss === null) { bad.push(`${PY} が動かない`); row.fix = ''; row.fixNote = 'Python 3.9 以上を入れる'; }
    else for (const n of f.needs || []) { const v = n.slice(n.indexOf(':') + 1); if (n.startsWith('py:') ? miss.has(v) : !existsSync(join(root, v))) { bad.push(`${v} が無い`); part = n.startsWith('py:'); } }
    if (f.on_demand && part) return { ...row, state: 'later' };
    if (!bad.length && f.check && checks[f.check]) { const r = checks[f.check](); if (!r.ok) bad.push(r.why); else if (r.note) row.last = r.note; }
    const t = rec.tried[f.id];
    if (!bad.length && t && !t.ok) bad.push(`試したら止まった: ${t.why}`);
    if (!bad.length) return { ...row, state: 'ok' };
    return { ...row, state: t?.last_ok ? 'broken' : 'setup', why: bad.join('・') };
  });
}

// 小さく動かす。要る物がそろっている機能だけ・同時に 3 つまで
export async function tryFeatures(dir, { root = '.', checks = {}, only = null, version = '', now = new Date().toISOString(), features = loadFeatures(), log = () => {} } = {}) {
  const rec = loadRecord(dir); const before = { ...rec.tried };
  if (only) delete rec.tried[only]; else rec.tried = {};
  // 前の試しの失敗に引きずられないよう、記録を外して要る物だけを見る（前に動いた時刻は残す）
  for (const [id, t] of Object.entries(before)) if (t.last_ok && !rec.tried[id]) rec.tried[id] = { ok: true, last_ok: t.last_ok, at: t.at };
  saveRecord(dir, rec);
  const rows = featureRows(dir, { root, checks, features }); const tmp = mkdtempSync(join(tmpdir(), 'tazuna-try-'));
  const vars = { node: process.execPath, py: PY, auto: join(HERE, 'auto.mjs'), engine: engineOf(root), hub: posix(relative(root, dir)) || '.', tmp };
  const sh = (argv) => new Promise((done) => execFile(argv[0], argv.slice(1), { cwd: root, encoding: 'utf8', timeout: 300000, maxBuffer: 16 << 20, windowsHide: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' } }, (e, out, err) => done({ code: e ? e.code ?? 1 : 0, out: `${out || ''}${err || ''}`, killed: !!e?.killed })));
  const todo = rows.filter((r) => r.state === 'ok' && (!only || r.id === only)).map((r) => features.find((f) => f.id === r.id));
  const one = async (f) => {
    let why = '';
    for (const c of f.try || []) {
      const r = await sh(c.map((x) => fill(x, vars)));
      if (r.code !== 0) { why = r.killed ? '5 分で終わらない' : (r.out.trim().split('\n').filter((l) => /誤り|Error|error|✗|見つから|not found/.test(l)).pop() || r.out.trim().split('\n').pop() || `終わりの番号 ${r.code}`).trim().slice(0, 160); break; }
      if (f.deny) { const l = r.out.split('\n').find((x) => new RegExp(f.deny).test(x)); if (l) { why = l.trim().slice(0, 160); break; } }
    }
    if (!why) { const w = (f.want || []).find((x) => { try { return statSync(join(tmp, x)).size === 0; } catch { return true; } }); if (w) why = `${w} が出来ていない`; }
    rec.tried[f.id] = { ok: !why, at: now, ...(why ? { why, ...(before[f.id]?.last_ok ? { last_ok: before[f.id].last_ok } : {}) } : { last_ok: now }) };
    log(`${why ? '✗' : '✓'} ${f.name}${why ? `　${why}` : ''}`);
  };
  const q = [...todo]; try { await Promise.all(Array.from({ length: 3 }, async () => { while (q.length) await one(q.shift()); })); } finally { rmSync(tmp, { recursive: true, force: true }); }
  if (!only) { rec.at = now; if (version) rec.version = version; }
  saveRecord(dir, rec);
  return featureRows(dir, { root, checks, features });
}

// 立ち上げの答えと実際のずれ（答えはあるのに、実際はそう動いていない）。p = runPattern の結果
//   actual: 答えを実際に合わせるときの値、how: 実際を答えに合わせるときにすること
export function drifts(answers, p) {
  const a = answers || {}; const out = []; if (a.use !== 'auto' || !p) return out;
  const cloudWake = !a.wake || !['interval', 'send', 'resume'].includes(a.wake);
  if (a.leads === 'claude-ai' && !p.github) out.push({ key: 'leads', answer: '統括は claude.ai のスレッド', actual: 'local', real: 'GitHub につながっていない（claude.ai からこのリポジトリが見えない）', how: 'GitHub に置き、claude.ai のプロジェクトにつなぐ' });
  if (cloudWake && a.wake && p.wake !== 'fire' && p.sessions !== 'app') out.push({ key: 'wake', answer: '起動用 URL ですぐ起こす', actual: 'interval', real: '起動用 URL の id（fire.json）がまだ無く、定期の回だけで動いている', how: '受け取り箱の定期実行を作り、id を fire.json に書く' });
  if (a.secretary === 'chat' && p.secretary === 'file') out.push({ key: 'secretary', answer: '秘書は Claude チャット', actual: 'file', real: 'GitHub が無いので、チャットの秘書は台帳を読めない', how: 'GitHub に置く' });
  return out;
}

// 上げた時にぶつかった物（install.mjs --upgrade が <hub>/.local/upgrade.json に書く）: { from, to, at, counts, moved: [{ file, backup }] }
export const loadUpgrade = (dir) => readJson(join(dir, LOCAL, 'upgrade.json'));
// 手で直した手順書: 前に選んでいなければ聞く（置き換えた分はよけてあるので、後から選べる）
export function conflicts(dir, root = '.') {
  const up = loadUpgrade(dir); const moved = (up?.moved || []).filter((m) => existsSync(join(root, m.backup))); const hub = `${posix(relative(root, dir))}/`;
  const rec = readJson(join(dir, 'ops/.templates.json')) || {};
  return { moved, hub: moved.filter((m) => m.file.startsWith(hub)), ask: rec._keep_edited === undefined };
}
// 選んだ扱いを残す。keep: よけた手順書を戻し、新しいひな形は <名前>.new に置く。replace: 今のまま。どちらも次からは聞かない
export function resolveConflict(dir, root, how) {
  const f = join(dir, 'ops/.templates.json'); const rec = readJson(f) || {}; const c = conflicts(dir, root); const back = [];
  if (how === 'keep') for (const m of c.hub) { const to = join(root, m.file); if (existsSync(to)) writeFileSync(`${to}.new`, readFileSync(to)); writeFileSync(to, readFileSync(join(root, m.backup))); back.push(m.file); }
  rec._keep_edited = how === 'keep'; mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, `${JSON.stringify(rec, null, 1)}\n`);
  return back;
}

export const countRows = (rows) => Object.fromEntries(Object.keys(STATES).map((k) => [k, rows.filter((r) => r.state === k).length]));
// 直す物（「使うときに入れる」は数えない）
export const needFix = (rows) => rows.filter((r) => r.state === 'broken' || r.state === 'setup');

export function featuresText(rows, { version = '', from = '', drift = [], conf = null, gaps = [], cmd = 'auto.mjs', hub = 'tazuna/hub', all = false } = {}) {
  const D = hub === 'tazuna/hub' ? '' : ` --dir ${hub}`;
  const n = countRows(rows); const L = [`# この環境　tazuna ${version}${from && from !== version ? `（${from} から）` : ''}`, `使える ${n.ok}・使うときに入れる ${n.later}・設定が要る ${n.setup}・壊れている ${n.broken}・使わない ${n.off}`];
  const nw = rows.filter((r) => r.isNew); if (nw.length) L.push(`★ 新しく入った: ${nw.map((r) => r.name).join('・')}`);
  const bad = rows.filter((r) => r.state === 'broken' || r.state === 'setup').sort((a, b) => (a.state === 'broken' ? 0 : 1) - (b.state === 'broken' ? 0 : 1));
  if (bad.length) { L.push('', '## 直す（人に見せて「直す」か「今は使わない」を選んでもらう）'); for (const r of bad) L.push(`${STATES[r.state][0]} ${r.name}　${r.why}`, `   直す: ${[r.fix, r.fixNote].filter(Boolean).join('　… ')}`, `   今は使わない: ${cmd} features${D} --off ${r.id}`); }
  if (drift.length) { L.push('', '## 答えと実際のずれ（どちらに合わせるかを人に聞く）'); for (const d of drift) L.push(`! 答え「${d.answer}」だが、${d.real}`, `   答えを実際に合わせる: ${cmd} setup${D} --answer ${d.key}=${d.actual}`, `   実際を答えに合わせる: ${d.how}`); }
  if (conf?.hub.length && conf.ask) L.push('', `## 手で直した手順書 ${conf.hub.length} 件（新しい版に置き換え、元はよけてある。人に聞く。選んだ方は次からも効く）`, ...conf.hub.map((m) => `・${m.file}　元: ${m.backup}`), `   このまま新しい版を使う: ${cmd} features${D} --edited replace`, `   自分の版へ戻す: ${cmd} features${D} --edited keep`);
  if (gaps.length) L.push('', `✗ 機能の表に無い: ${gaps.join('・')}（templates/features.json に 1 行足す）`);
  if (all) { L.push('', '## 使える'); for (const r of rows.filter((x) => x.state === 'ok')) L.push(`✓ ${r.name}　${r.what}${r.say ? `（「${r.say}」）` : ''}${r.tried ? '' : '　まだ試していない'}`); }
  if (all) for (const r of rows.filter((x) => x.state === 'later')) L.push(`○ ${r.name}　${r.what}${r.say ? `（「${r.say}」）` : ''}　${r.fixNote}`);
  if (!bad.length && !drift.length && !(conf?.hub.length && conf.ask) && !gaps.length) L.push('✓ 直す物は無い');
  return `${L.join('\n')}\n`;
}

// ダッシュボードの「この環境」。served: 手元のサーバー（ボタンがその PC の中で動く）。それ以外は「直す 1 行」のコピーだけ
export function envHtml(e, esc) {
  const { rows, version, rec, drift, conf, served, setup, flow } = e; const n = countRows(rows);
  const btn = (label, body) => (served ? `<button type="button" data-env='${esc(JSON.stringify(body))}'>${esc(label)}</button>` : '');
  const copy = (label, text) => `<button type="button" data-envcopy="${esc(text)}">${esc(label)}</button>`;
  const A = `node .claude/skills/tazuna-auto/bin/auto.mjs`; const D = `--dir ${e.hub}`;
  const at = rec.at ? new Date(Date.parse(rec.at) + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' ').replace('-', '/') : '';
  const line = (r) => `<div class="env-row ${r.state}" data-feature="${esc(r.id)}"><span class="env-st">${esc(r.state === 'later' ? '使うとき' : STATES[r.state][1])}</span><div><b>${esc(r.name)}</b>${r.isNew ? ' <span class="env-new">★ 新しい</span>' : ''}<div class="meta">${esc(r.what)}${r.say ? `　「${esc(r.say)}」と言う` : ''}</div>${r.why ? `<div>${esc(r.why)}</div><div class="env-fix">${r.fix ? `<code>${esc(r.fix)}</code>` : ''}${r.fixNote ? `<div class="meta">${esc(r.fixNote)}</div>` : ''}</div>` : ''}${r.state === 'later' ? `<div class="meta">${esc(r.fixNote)}。今することは無い</div>` : ''}${r.last ? `<div class="meta">${esc(r.last)}</div>` : ''}<div class="links">${r.state === 'broken' || r.state === 'setup' ? `${(r.fix ? copy('直す 1 行をコピー', r.fix) : '')}${btn('試し直す', { do: 'try', id: r.id })}${served ? btn('今は使わない', { do: 'off', id: r.id }) : copy('「今は使わない」をコピー', `${A} features ${D} --off ${r.id}`)}` : r.state === 'off' ? (served ? btn('使う', { do: 'on', id: r.id }) : copy('「使う」をコピー', `${A} features ${D} --on ${r.id}`)) : ''}</div></div></div>`;
  const pick = (xs) => xs.map(line).join('');
  const bad = [...rows.filter((r) => r.state === 'broken'), ...rows.filter((r) => r.state === 'setup')]; const act = rows.filter((r) => r.state !== 'off' && r.state !== 'later');
  const box = (t, inner, open = false) => (inner ? `<details class="more"${open ? ' open' : ''}><summary>${esc(t)}</summary>${inner}</details>` : '');
  const optOf = (d) => (flow?.states || []).find((s) => s.id === d.key)?.options.find((x) => x.id === d.actual)?.label.replace(/（.*$/, '') || d.actual;
  const driftHtml = drift.map((d) => `<div class="env-row setup"><span class="env-st">ずれ</span><div><b>${esc(d.answer)}</b>（立ち上げの答え）<div>${esc(d.real)}</div><div class="links">${served ? btn(`答えを「${optOf(d)}」に変える`, { do: 'answer', id: d.key, value: d.actual }) : copy('「答えを実際に合わせる」をコピー', `${A} setup ${D} --answer ${d.key}=${d.actual}`)}</div><div class="meta">答えのままにするなら: ${esc(d.how)}</div></div></div>`).join('');
  const confHtml = conf.moved.length ? `${conf.hub.length && conf.ask ? `<div class="env-row setup"><span class="env-st">選ぶ</span><div>手で直した手順書 ${conf.hub.length} 件を新しい版に置き換えた（元はよけてある）。<div class="links">${served ? btn('新しい版を使う', { do: 'edited', value: 'replace' }) + btn('自分の版へ戻す', { do: 'edited', value: 'keep' }) : copy('「新しい版を使う」をコピー', `${A} features ${D} --edited replace`) + copy('「自分の版へ戻す」をコピー', `${A} features ${D} --edited keep`)}</div><div class="meta">選んだ方は次からも効く</div></div></div>` : ''}${box(`よけたファイル ${conf.moved.length} 件`, `<ul>${conf.moved.map((m) => `<li>${esc(m.file)}<div class="meta">元: ${esc(m.backup)}</div></li>`).join('')}</ul>`)}` : '';
  const ans = (flow?.states || []).filter((s) => s.id in (setup.answers || {})).map((s) => { const v = setup.answers[s.id]; const o = s.options.find((x) => x.id === v); return `<div class="env-ans"><div class="meta">${esc(s.title)}</div>${served && s.options.length ? `<select data-envans="${esc(s.id)}">${s.options.filter((x) => !x.only_if || x.id === v).map((x) => `<option value="${esc(x.id)}"${x.id === v ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select>` : esc(o ? o.label : v)}</div>`; }).join('');
  const up = e.upgrade; const nw = rows.filter((r) => r.isNew);
  return `<style>.env-row{display:flex;gap:12px;padding:10px 0;border-top:1px solid var(--line,#ddd);align-items:flex-start}.env-row>div{flex:1;min-width:0}.env-st{flex:0 0 5.6em;font-size:12px;text-align:center;border:1px solid currentColor;border-radius:4px;padding:2px 0;opacity:.6}.env-row.broken .env-st{color:var(--red,#b3261e);opacity:1;font-weight:700}.env-row.setup .env-st{opacity:1;font-weight:700}.env-fix code{display:block;overflow-wrap:anywhere;white-space:pre-wrap;margin:4px 0}.env-new{font-size:12px;opacity:.8}.env-n{display:flex;flex-wrap:wrap;gap:6px 18px;margin:6px 0}.env-n b{font-size:22px}.env-ans{padding:6px 0}.env-ans select{font:inherit;font-size:14px;max-width:100%;width:560px}.env-row .links{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}.env-row .links button,.env-top2 button{font-size:13px;padding:5px 10px;min-height:32px;margin:0;background:transparent;color:inherit;border:1px solid currentColor;border-radius:4px}</style>
<div class="row env-top2"><div class="meta">tazuna ${esc(version)}${up?.from && up.from !== version ? `（${esc(up.from)} から上げた）` : ''}　${at ? `最後に試した ${esc(at)}` : 'まだ試していない'}　${served ? btn('全部試し直す（1〜2 分）', { do: 'try' }) : copy('「全部試し直す」をコピー', `${A} features ${D} --try`)}</div>
<div class="env-n"><span>使える <b>${n.ok}</b></span><span>使うときに入れる <b>${n.later}</b></span><span>設定が要る <b>${n.setup}</b></span><span>壊れている <b>${n.broken}</b></span><span>使わない <b>${n.off}</b></span></div>
${nw.length ? `<div>★ 今回新しく入った ${nw.length} 件: ${nw.map((r) => esc(r.name)).join('・')}</div>` : ''}<div class="said" data-envsaid></div></div>
<div class="row"><div class="sec-title">直す・選ぶ（残り ${bad.length + drift.length + (conf.hub.length && conf.ask ? 1 : 0)}・そろった機能 ${n.ok} / ${act.length}）</div>${driftHtml}${confHtml}${pick(bad) || (drift.length || confHtml ? '' : '<div class="row none">直す物は無い。</div>')}
${box(`使える ${n.ok}`, pick(rows.filter((r) => r.state === 'ok')))}${box(`使うときに入れる ${n.later}`, pick(rows.filter((r) => r.state === 'later')))}${box(`使わない ${n.off}`, pick(rows.filter((r) => r.state === 'off')))}${box('この環境の設定（選び直す）', ans ? `${ans}${served ? '' : `<div class="meta">選び直しは <code>${esc(`${A} setup ${D} --answer <名前>=<値>`)}</code></div>`}` : '')}
<div class="meta">この画面の中身はこの環境の中だけで作る。外へは送らない</div></div>
<script>(function(){var said=function(m){var s=document.querySelector('[data-envsaid]');if(s){s.textContent=m;}};var send=function(b){said('動かしています…（1〜2 分かかることがあります）');[].forEach.call(document.querySelectorAll('[data-env],[data-envans]'),function(x){x.disabled=true;});fetch('/api/env',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(function(r){return r.json();}).then(function(r){if(r.ok){location.hash='env';location.reload();}else{said('止まった: '+(r.error||''));[].forEach.call(document.querySelectorAll('[data-env],[data-envans]'),function(x){x.disabled=false;});}},function(){said('サーバーに届かない。');});};
document.addEventListener('click',function(ev){var t=ev.target.closest&&ev.target.closest('[data-env],[data-envcopy]');if(!t)return;if(t.hasAttribute('data-env'))return send(JSON.parse(t.getAttribute('data-env')));var x=t.getAttribute('data-envcopy');var done=function(){said('コピーした: '+x);};if(navigator.clipboard)navigator.clipboard.writeText(x).then(done,function(){said(x);});else said(x);});
document.addEventListener('change',function(ev){var t=ev.target;if(t.hasAttribute&&t.hasAttribute('data-envans'))send({do:'answer',id:t.getAttribute('data-envans'),value:t.value});});})();</script>`;
}
// 手元のサーバーのボタン → 回す命令（決まった形だけ。ほかは null）
export function envCommand(v, dir) {
  const id = String(v?.id || ''); const val = String(v?.value || ''); const known = loadFeatures().some((f) => f.id === id);
  if (v?.do === 'try') return id ? (known ? ['features', '--dir', dir, '--try', '--only', id] : null) : ['features', '--dir', dir, '--try'];
  if (v?.do === 'off' || v?.do === 'on') return known ? ['features', '--dir', dir, `--${v.do}`, id] : null;
  if (v?.do === 'edited') return ['keep', 'replace'].includes(val) ? ['features', '--dir', dir, '--edited', val] : null;
  if (v?.do === 'answer') return /^[a-z_]+$/.test(id) && /^[\w-]+$/.test(val) ? ['setup', '--dir', dir, '--answer', `${id}=${val}`] : null;
  return null;
}
