#!/usr/bin/env node
// auto.mjs — tazuna-auto の道具（雛形を置く・形を検査する・次の作業を出す・AI がマージしてよいかを判定する）。
//   node auto.mjs init <テーマ> [--dir tazuna/hub]
//   node auto.mjs check <テーマ> [--dir …] [--today YYYY-MM-DD]
//   node auto.mjs next <テーマ> [--dir …]
//   node auto.mjs can-merge <テーマ> <ファイル…> [--dir …] [--today YYYY-MM-DD]
//   node auto.mjs room [--dir …] [--out <dir>/room.html] [--config <dir>/room.json] [--today YYYY-MM-DD] [--merged <PR 番号の JSON 一覧>]
//   node auto.mjs tidy [--dir …] [--case <終わった案件>] [--write] [--json]   再整理の提案（重なり・古いもの・まとめられる案件・地図との関連。何も消さない）
//   node auto.mjs reports [--dir …] --out <dir>   レポートの入口が .md の案件を、読める HTML にする（<out>/<案件>/index.html）
//   node auto.mjs now <テーマ> [--dir …]   案件の入口 now.md（各役が毎回読む短い 1 枚）を状態ファイルから書く
//   node auto.mjs patrol [--dir …] [--records <[{ path, at }] の JSON>] [--now ISO]   見回り 1 回を patrol.json に書く
//   node auto.mjs patrol-hand [--dir …] --path <記録のパス> --to <スレッドの code> [--now ISO]   記録を担当へ渡した印
//   node auto.mjs ledger [--dir …] --name <台帳> --source <元の SHA> --copied <台帳の 2 行目の SHA> [--label <名>] [--source-at ISO] [--input-at ISO] [--now ISO]   写しを確かめた印（patrol.json の ledgers）
//   node auto.mjs ledger-note [--dir …] [--now ISO]   秘書が読む「台帳の確認時刻」の本文（最後に確かめた時刻・元のコミット・入力元の最終更新・判定）
//   node auto.mjs audit [--dir …] [--now ISO] [--json]   止まり（AI 側）を出す（書き換えない・終わりのコードはいつも 0）
//   node auto.mjs setup [--dir …] [--answer <状態>=<選択肢>[,…]] [--defaults] [--ask] [--reset <状態>] [--write] [--check] [--json]   立ち上げ（状態遷移のインタビュー）と配置の点検
//   node auto.mjs features [--dir …] [--try [--only <id>]] [--off <id>] [--on <id>] [--edited keep|replace] [--all] [--json]   この環境で、入れた機能が使えるか（機能の表 templates/features.json）
//   node auto.mjs serve [--dir …] [--host 127.0.0.1] [--port 8765]   ダッシュボード・計画シート・回答の受け口を手元で立てる
//   node auto.mjs ring <P|open> [--dir …] [--min 分] [--why 文] [--force]   受け取り箱を起動用 URL で起こす（鍵 TAZUNA_FIRE_<P>・id は <dir>/fire.json。open は箱が最後に起きた後の open の mail がある宛先。見た後も残る mail は 30 分おき）
//   node auto.mjs e2e <check|start|kick|…>   連絡の仕組みの E2E（tazuna/hub/e2e/README.md）。tohub-worker は秘書の to-hub の見張り（Cloudflare Worker）を置く
// 依存ゼロ（Node 18+ の標準のみ）。ファイルを書くのは init・room・now・reports・patrol・patrol-hand・ledger だけ。

import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac, createSign, timingSafeEqual } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// PR を作る。push 直後は GitHub が head を見つけられず 422 になることがあり、一時の失敗もある。待って作り直し、同じ head の PR が既にあればそれを使う（2026-12-21: 受け取り箱の答えの PR 作成が 2 回落ち、カード 3 件の決定と P1 への答えが止まった）
const openPr = (sh, slug, args) => { const head = String(args.find((a) => /^head=/.test(String(a))) || "").slice(5); let last; for (let k = 0; k < 5; k++) { try { return JSON.parse(sh("gh", args)).number; } catch (e) { last = e; try { const ex = JSON.parse(sh("gh", ["api", `repos/${slug}/pulls?state=open&head=${slug.split("/")[0]}:${head}`])); if (ex[0] && ex[0].number) return ex[0].number; } catch { /* 読めなければ作り直す */ } if (k < 4) execFileSync("sleep", [String(3 * (k + 1))]); } } throw last; };

import { STANCE_FROM, ROLE_LABEL, AI_RANGE, tokenPillHtml, aiAllowed, autoModels, AUTO_ROLES, caseTokenStats, effectiveStance, loadClaude, loadClaudeRows, loadGithub, mergeRows, parseTokenMode, readGithub, STANCES, stanceButtonsHtml, stanceText, tilesHtml, tokenBreakdown, tokenBrake, tokenSectionHtml, usageConfig, weekStart, triggerSessions, infraIssues } from './usage.mjs';

import { enOf, activeStates, answer, detectAnswers, optionsFor, loadFlow, loadSetup, localReplies, LOCAL, nextState, placeGraph, placeStatus, placeText, serve, servePages, setupText, todoText, withDefaults, writeSetup } from './setup.mjs';
import { conflicts, drifts, envCommand, envHtml, featureGaps, featureRows, featuresText, forgetChecks, loadRecord, loadUpgrade, needFix, resolveConflict, setOff, tryFeatures } from './features.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// git が日本語のファイル名を "\343…" に化かさないように、この道具から呼ぶ git すべてに core.quotePath=false を渡す（2026-12-06 E2E: 秘書の写し「…_E2E試し.md」で mail-close が誤って止まり）
{ const n = Number(process.env.GIT_CONFIG_COUNT) || 0; process.env.GIT_CONFIG_COUNT = String(n + 1); process.env[`GIT_CONFIG_KEY_${n}`] = 'core.quotePath'; process.env[`GIT_CONFIG_VALUE_${n}`] = 'false'; }
const TEMPLATES = join(HERE, '../templates');
const ROOM = join(HERE, '../room');
// 共通の殻（左ペインを畳む・目次のアイコン）。開発元と入れた先は <repo>/tools/tazuna/ui、公開パッケージの中は <pkg>/ui。無ければ殻なし（畳めないだけ）
const TZ_UI = [join(HERE, '../../../../tools/tazuna/ui'), join(HERE, '../../../ui')].find((d) => existsSync(join(d, 'shell.css')));
const tzShell = (f) => (TZ_UI ? readFileSync(join(TZ_UI, f), 'utf8') : '');
const SKILL_DIR = join(HERE, '..');
const DEFAULT_DIR = 'tazuna/hub';
const FORMS = ['doc', 'model', 'diagram', 'code-map', 'repo-map', 'cad'];
const Q_STATUS = ['todo', 'doing', 'done', 'dropped'];
const UNDO = ['小', '中', '大'];
const HUMAN = ['未確認', '了承', '戻す'];
const VERDICT = ['pass', 'fail'];
// 何が書いてあっても必ず人に聞く場所（条件ファイル自身と、AI への指示を決めるファイル）
const BUILTIN_ASK = ['**/brief.yaml', 'CLAUDE.md', '**/CLAUDE.md', '.claude/**'];
// 各役が毎回読む 2 枚（案件の入口 now.md・全案件の訂正の置き場 corrections.md）の字数の上限
const SHORT_MAX = 3000;

// ---- brief.yaml の読み取り（決まった形だけ: key: 値 / [a, b] / { k: v } / 次の行からの「- 項目」）----
const scalar = (s) => {
  const t = s.trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t.replace(/^(['"])(.*)\1$/, '$2');
};
const splitTop = (s) => { // 入れ子の [] {} の外のカンマで分ける
  const out = []; let depth = 0; let cur = '';
  for (const ch of s) {
    if (ch === '[' || ch === '{') depth++;
    if (ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
};
const inline = (s) => {
  const t = s.trim();
  if (t.startsWith('[') && t.endsWith(']')) return splitTop(t.slice(1, -1)).map(inline);
  if (t.startsWith('{') && t.endsWith('}')) {
    const o = {};
    for (const part of splitTop(t.slice(1, -1))) {
      const i = part.indexOf(':');
      if (i < 0) throw new Error(`「${part.trim()}」に : がありません`);
      o[part.slice(0, i).trim()] = inline(part.slice(i + 1));
    }
    return o;
  }
  return scalar(t);
};
const stripComment = (line) => line.replace(/(^|\s)#.*$/, '');
// AI が任された範囲で決めたことに、決まりの id（basis）を必須にした日（2026-11-29 計画シート autonomy_log_20261129。古い記録は「決まり不明」と出す）
export const BASIS_SINCE = '2026-11-30';
export const KG_WAKER = ['schedule', 'none']; // 起こす仕組み: 定期実行・起床の予約（既定）／無し（2026-12-08 ワークステーション: アプリの定期実行を置かないと「起きていない」の催促が毎日出た）
export const KG_EXPLAINER = ['own', 'shared', 'researcher']; // 説明者: 案件ごとに常駐 / 全案件で 1 つ / 研究者が兼ねる
export function parseBrief(text) {
  const out = {}; let listKey = null;
  text.split(/\r?\n/).forEach((raw, n) => {
    const line = stripComment(raw).replace(/\s+$/, '');
    if (!line.trim()) return;
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item) {
      if (!listKey) throw new Error(`${n + 1} 行目: 「- 」の前に key: がありません`);
      out[listKey].push(inline(item[1]));
      return;
    }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) throw new Error(`${n + 1} 行目を読めません: ${raw.trim()}`);
    if (kv[2] === '') { out[kv[1]] = []; listKey = kv[1]; } else { out[kv[1]] = inline(kv[2]); listKey = null; }
  });
  return out;
}

// ---- 説明者の置き場（聞かずにマージしてよい場所の既定）----
// setup.json の explain_paths（一覧）があればそれ、無ければ tazuna-explain の build --out・--log の既定。{theme} は案件名、{dir} は受け渡し場所（--dir）
export const EXPLAIN_PATHS = ['docs/explain/{theme}/**', 'docs/explain/interactive/{theme}/**', '{dir}/explain.json']; // 既定（雛形の docs/research と同じ並び）。この PC の置き場が違えば setup.json の explain_paths に書く
export function explainPaths(dir, theme) {
  let list = EXPLAIN_PATHS;
  try { const v = JSON.parse(readFileSync(join(dir, 'setup.json'), 'utf8')); if (isList(v.explain_paths) && v.explain_paths.length) list = v.explain_paths.map(String); } catch { /* setup.json が無い・読めない: 既定 */ }
  const d = (isAbsolute(dir) ? relative(process.cwd(), dir) : String(dir)).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '') || '.';
  return list.map((x) => x.replace(/\{theme\}/g, theme).replace(/\{dir\}/g, d));
}

// ---- brief.yaml を書く（ダッシュボードの入力欄から。parseBrief が読める形だけを出す。ページへそのまま埋め込むので自己完結にする）----
export function briefToYaml(b) {
  const clean = (v) => String(v == null ? '' : v).replace(/\r?\n/g, ' ').replace(/#/g, '＃').replace(/^[\s\[{'"-]+/, '').trim();
  const item = (v) => clean(v).replace(/[,\[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
  const list = (xs) => (xs || []).map(item).filter(Boolean);
  const block = (k, xs) => { const l = (xs || []).map(clean).filter(Boolean); return l.length ? `${k}:\n${l.map((x) => `  - ${x}`).join('\n')}` : `${k}: []`; };
  const n = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const bud = b.budget || {}; const rep = b.report || {};
  return [
    '# 条件ファイル — 人だけが変える。AI は読むだけ。',
    `goal: ${clean(b.goal)}`,
    block('out_of_scope', b.out_of_scope),
    block('good_answer', b.good_answer),
    ...((b.approach || []).some((x) => clean(x)) ? [block('approach', b.approach)] : []),
    ...((b.wait_for_human || []).some((x) => clean(x)) ? [block('wait_for_human', b.wait_for_human)] : []),
    ...((b.targets || []).some((x) => clean(x)) ? [block('targets', b.targets)] : []),
    ...((b.steps || []).filter((x) => x && typeof x === 'object' && item(x.id)).length ? [`steps:\n${b.steps.filter((x) => x && typeof x === 'object' && item(x.id)).map((x) => `  - { id: ${item(x.id)}, title: ${item(x.title)}, items: [${list(x.items).join(', ')}] }`).join('\n')}`] : []),
    ...((b.ai_decides || []).some((x) => clean(x)) ? [block('ai_decides', b.ai_decides)] : []),
    ...(b.keep_going && typeof b.keep_going === 'object' ? [`keep_going: { ${b.keep_going.every_minutes ? `every_minutes: ${n(b.keep_going.every_minutes, 50)}` : `every_hours: ${n(b.keep_going.every_hours, 1)}`}, per_day: ${n(b.keep_going.per_day, 8)}, notice_hours: ${n(b.keep_going.notice_hours, 2)}, explainer: ${['own', 'shared', 'researcher'].includes(b.keep_going.explainer) ? b.keep_going.explainer : 'own'}${b.keep_going.waker === 'none' ? ', waker: none' : ''} }`] : []),
    `budget: { plans: ${n(bud.plans, 3)}, rounds: ${n(bud.rounds, 2)}, days: ${n(bud.days, 3)} }`,
    `merge_without_asking: [${list(b.merge_without_asking).join(', ')}]`,
    `always_ask: [${list(b.always_ask).join(', ')}]`,
    `report: { entry: ${item(rep.entry)}, forms: [${list(rep.forms).join(', ')}] }`,
    ...(item(b.project) ? [`project: ${item(b.project)}`] : []),
    ...(list(b.threads).length ? [`threads: [${list(b.threads).join(', ')}]`] : []),
    `enabled: ${b.enabled === false ? 'false' : 'true'}`,
  ].join('\n') + '\n';
}

// ---- パスの照合（* は / を越えない・** は越える）----
export function globToRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') { re = re.slice(0, -2) + '(?:.*/)?'; i++; } } else re += '[^/]*';
    } else re += ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');
const hit = (globs, file) => (globs || []).find((g) => globToRe(String(g)).test(norm(file)));

// 人の返事待ちは、文だけか { ask, options: [選択肢…] }（ダッシュボードに選択肢のボタンが出る）
const askOf = (w) => (w && typeof w === 'object' ? String(w.ask || '') : String(w));
// request（依頼名）を書いた人待ちは、その依頼だけを止める。書かなければ案件全体を止める
const requestOf = (w) => (w && typeof w === 'object' && (w.request || w.item) ? String(w.request || w.item) : ''); // item（推進項目＝問いの id）でも同じ
// ---- 検査 ----
const isList = (v) => Array.isArray(v);
const posInt = (v) => Number.isInteger(v) && v > 0;
const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 86400000);

export function lint(brief, plan, status, today) {
  const errors = []; const stops = []; const notes = [];
  const held = {}; // 依頼名 → 止めている理由（ほかの依頼は進める）
  // brief
  if (typeof brief.goal !== 'string' || !brief.goal.trim() || /^ここに/.test(brief.goal)) errors.push('brief: goal（何が分かれば終わりか）を書いてください');
  for (const k of ['out_of_scope', 'good_answer', 'merge_without_asking', 'always_ask']) if (!isList(brief[k])) errors.push(`brief: ${k} は一覧で書いてください`);
  // 進め方（人が大枠を決めるとき）。無い・空なら AI が決める
  if (brief.approach !== undefined && !(isList(brief.approach) && brief.approach.every((x) => typeof x === 'string'))) errors.push('brief: approach（進め方）は文の一覧で書いてください（AI に任せるなら書かない）');
  // 大分岐（人が答えるまで止まる所）と、止まらずに進む設定（任意）
  if (brief.wait_for_human !== undefined && !(isList(brief.wait_for_human) && brief.wait_for_human.every((x) => typeof x === 'string'))) errors.push('brief: wait_for_human（大分岐）は文の一覧で書いてください');
  if (brief.keep_going !== undefined) {
    const kg = brief.keep_going;
    if (!kg || typeof kg !== 'object' || isList(kg)) errors.push('brief: keep_going は { every_hours, per_day, notice_hours, explainer } で書いてください');
    else {
      // 間隔は every_minutes（分。読み直しの割引が効く 55 分以内を勧める）か every_hours（時間）のどちらか
      if (kg.every_minutes !== undefined ? !posInt(kg.every_minutes) : !posInt(kg.every_hours)) errors.push('brief: keep_going.every_minutes（分）か every_hours（時間）を 1 以上の整数にしてください');
      for (const k of ['per_day', 'notice_hours']) if (!posInt(kg[k])) errors.push(`brief: keep_going.${k} は 1 以上の整数にしてください`);
      if (!KG_EXPLAINER.includes(kg.explainer)) errors.push(`brief: keep_going.explainer は ${KG_EXPLAINER.join(' / ')} のどれか`);
      if (kg.waker !== undefined && !KG_WAKER.includes(kg.waker)) errors.push(`brief: keep_going.waker は ${KG_WAKER.join(' / ')} のどれか（none = 起こす定期実行を置かない。人・統括が起こしたときだけ進む）`);
    }
  }
  const b = brief.budget || {};
  for (const k of ['plans', 'rounds', 'days']) if (!posInt(b[k])) errors.push(`brief: budget.${k} は 1 以上の整数にしてください`);
  const rep = brief.report || {};
  if (typeof rep.entry !== 'string' || !rep.entry.trim()) errors.push('brief: report.entry（レポートの入口の場所）を書いてください');
  if (!isList(rep.forms) || rep.forms.length === 0) errors.push('brief: report.forms を 1 つ以上選んでください');
  else for (const f of rep.forms) if (!FORMS.includes(f)) errors.push(`brief: report.forms の「${f}」は選べません（${FORMS.join(' / ')}）`);
  if (typeof brief.enabled !== 'boolean') errors.push('brief: enabled は true か false にしてください');
  for (const g of brief.merge_without_asking || []) if (['**', '*', '**/*'].includes(String(g))) errors.push('brief: merge_without_asking に「全部」は書けません。場所を名指ししてください');
  // どのプロジェクトの、どのスレッドの案件か（任意）。ダッシュボードの Projects に、この印で出る
  if (brief.project !== undefined && !/^[\w.-]{1,40}$/.test(String(brief.project))) errors.push('brief: project は登録の一覧のプロジェクトの code か id（英数字と . _ -）で書いてください');
  if (brief.threads !== undefined && !(isList(brief.threads) && brief.threads.every((x) => CODE.test(String(x))))) errors.push('brief: threads はスレッドの code の一覧（例 [P1-C01, P1-C02]）で書いてください');
  // 推進計画（任意・2026-11-30 計画シート charter_20261130）: 目的（goal）・目標（targets）・ステップ（steps。推進項目＝計画の問いの id）・AI が決めてよいこと（ai_decides）・止まる所（wait_for_human）
  const texts = (v) => isList(v) && v.every((x) => typeof x === 'string' && x.trim());
  if (brief.targets !== undefined && !texts(brief.targets)) errors.push('brief: targets（目標。数と日付）は文の一覧で書いてください');
  if (brief.ai_decides !== undefined && !texts(brief.ai_decides)) errors.push('brief: ai_decides（AI が決めてよいこと）は文の一覧で書いてください');
  const stepIds = new Set();
  if (brief.steps !== undefined) {
    if (!isList(brief.steps)) errors.push('brief: steps は { id, title, items: [問いの id…] } の一覧で書いてください');
    else for (const st of brief.steps) {
      if (!st || typeof st !== 'object' || isList(st) || !/^[A-Za-z0-9_-]{1,12}$/.test(String(st.id || '')) || stepIds.has(String(st.id))) { errors.push(`brief: steps の id「${st && st.id}」が無いか重複しています`); continue; }
      stepIds.add(String(st.id));
      if (typeof st.title !== 'string' || !st.title.trim()) errors.push(`brief: ステップ ${st.id} に title がありません`);
      if (st.items !== undefined && !isList(st.items)) errors.push(`brief: ステップ ${st.id} の items は問いの id の一覧で書いてください`);
    }
  }
  // plan
  const qs = isList(plan.questions) ? plan.questions : (errors.push('plan: questions が一覧ではありません'), []);
  const ids = new Set();
  for (const q of qs) {
    if (!q.id || ids.has(q.id)) errors.push(`plan: 問いの id「${q.id}」が無いか重複しています`);
    ids.add(q.id);
    if (!q.ask) errors.push(`plan: ${q.id} に ask がありません`);
    if (!Q_STATUS.includes(q.status)) errors.push(`plan: ${q.id} の status は ${Q_STATUS.join(' / ')} のどれかにしてください`);
    for (const s of q.next || []) if (!s.who || !s.do) errors.push(`plan: ${q.id} の next には who と do が要ります`);
  }
  const fids = new Set();
  for (const f of isList(plan.forks) ? plan.forks : []) {
    const at = `plan: 分岐 ${f.id}`;
    if (!f.id || fids.has(f.id)) errors.push(`${at} の id が無いか重複しています`);
    fids.add(f.id);
    if (!ids.has(f.at)) errors.push(`${at} の at「${f.at}」という問いがありません`);
    if (!isList(f.options) || f.options.length < 2) errors.push(`${at} の options は 2 つ以上書いてください`);
    if (!UNDO.includes(f.undo_cost)) errors.push(`${at} の undo_cost は ${UNDO.join(' / ')} のどれかにしてください`);
    if (!HUMAN.includes(f.human)) errors.push(`${at} の human は ${HUMAN.join(' / ')} のどれかにしてください`);
    if (f.chose && !f.why) errors.push(`${at} は選んだ理由（why）を書いてください`);
    if (f.chose && !f.branch) errors.push(`${at} は戻せるように branch を書いてください`);
    if (f.undo_cost === '大' && f.human !== '了承') {
      if (f.chose) errors.push(`${at} は戻す手間が大です。人が了承するまで chose を書けません`);
      stops.push(`分岐 ${f.id}（戻す手間: 大）が人の了承を待っています`);
    }
    if (f.undo_cost === '中' && !f.chose && (!isList(f.parallel) || f.parallel.length < 2)) errors.push(`${at} は戻す手間が中です。parallel に並行する 2 案を書いてください`);
    if (f.undo_cost === '中' && !f.chose && f.human === '未確認') notes.push(`分岐 ${f.id}: 2 案を並行中。区切りで人が選びます`);
    if (f.undo_cost === '小' && f.chose && f.human === '未確認') notes.push(`分岐 ${f.id}: 「${f.chose}」を選んで進めました（事後の確認待ち）`);
    if (f.human === '戻す' && f.chose) notes.push(`分岐 ${f.id}: 人が「戻す」と言いました。選ばなかった案で手前から再開します`);
    if (f.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(f.date))) errors.push(`${at} の date は YYYY-MM-DD で書いてください`);
  }
  // 推進計画のステップと計画の問いの対応（問いは steps の items か、問いの step でステップに入る）
  if (isList(brief.steps) && stepIds.size) {
    for (const st of brief.steps) for (const it of isList(st && st.items) ? st.items : []) if (!ids.has(String(it))) errors.push(`brief: ステップ ${st.id} の推進項目「${it}」が計画（plan.json）にありません`);
    for (const q of qs) if (q.step !== undefined && !stepIds.has(String(q.step))) errors.push(`plan: ${q.id} の step「${q.step}」というステップが推進計画にありません`);
    for (const q of qs) if (q.status !== 'dropped' && !stepOf(brief, q)) notes.push(`${q.id} はどのステップにも入っていない（推進計画のどこかへ入れる）`);
  }
  // 図に出す名前（title）と順（after）。after は前に済ませる問い・分岐の id
  for (const q of qs) {
    if (q.after !== undefined && !isList(q.after)) { errors.push(`plan: ${q.id} の after は一覧で書いてください`); continue; }
    for (const a of q.after || []) if (a === q.id || !(ids.has(a) || fids.has(a))) errors.push(`plan: ${q.id} の after「${a}」という問い・分岐がありません`);
    if (q.title !== undefined && (typeof q.title !== 'string' || !q.title.trim())) errors.push(`plan: ${q.id} の title は文字で書いてください`);
    else if (q.title && q.title.trim().length > TITLE_MAX) notes.push(`${q.id} の title が長いので、図では ${TITLE_MAX} 字に切ります`);
    else if (!q.title && q.status !== 'dropped') notes.push(`${q.id} に title（図の箱に出す ${TITLE_MAX} 字以内の名前）がありません`);
  }
  // 決まったこと（人の決定と、後から分かるように残したい決定）
  if (status.explained !== undefined && !(isList(status.explained) && status.explained.every((x) => x && !Number.isNaN(Date.parse(x.at)) && String(x.what || '').trim()))) errors.push('status: explained（説明者が書いた記録）は { at（ISO の時刻）, what } の一覧で書いてください');
  if (status.decisions !== undefined) {
    if (!isList(status.decisions)) errors.push('status: decisions は一覧で書いてください');
    else for (const x of status.decisions) {
      if (!x || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.date || '')) || !x.what || !['人', 'AI'].includes(x.by)) errors.push('status: decisions の 1 件には date（YYYY-MM-DD）・what・by（人 / AI）が要ります');
      else if (x.rejected !== undefined && !(isList(x.rejected) && x.rejected.every((r) => typeof r === 'string'))) errors.push('status: decisions の rejected（採らなかった案と理由）は文の一覧で書いてください');
      else if (x.basis !== undefined && !/^[a-z0-9:_-]{1,40}$/.test(String(x.basis))) errors.push('status: decisions の basis は権限移譲の表（delegation.json）の id で書いてください');
      else if (x.pr !== undefined && !(Number.isInteger(x.pr) && x.pr > 0)) errors.push('status: decisions の pr は PR の番号（整数）で書いてください');
      else if (x.by === 'AI' && !x.basis && String(x.date) >= BASIS_SINCE) errors.push(`status: AI が決めた「${short(x.what, 30)}」に basis（任された決まりの id。delegation.json）が無い（${BASIS_SINCE} から必須）`);
    }
  }
  // status と予算
  if (!/^\d{4}-\d{2}-\d{2}$/.test(status.started || '')) errors.push('status: started を YYYY-MM-DD で書いてください');
  if (!posInt(status.round)) errors.push('status: round は 1 以上の整数にしてください');
  const byRequest = status.rounds;
  if (byRequest !== undefined && (typeof byRequest !== 'object' || byRequest === null || Array.isArray(byRequest) || !Object.values(byRequest).every(posInt))) errors.push('status: rounds は { 依頼名: 1 以上の整数 } で書いてください');
  if (!isList(status.plans_used)) errors.push('status: plans_used は一覧で書いてください');
  if (!isList(status.merges)) errors.push('status: merges は一覧で書いてください');
  for (const k of ['reworks', 'ratings']) if (status[k] !== undefined && !isList(status[k])) errors.push(`status: ${k} は一覧で書いてください`);
  let left = null;
  if (errors.length === 0) {
    // 巡は依頼ごとに数える（rounds: { 依頼名: 巡 }）。無ければテーマ全体の round を使う
    const per = Object.entries(byRequest || {});
    const worst = per.sort((x, y) => y[1] - x[1])[0];
    const used = { plans: status.plans_used.length, rounds: worst ? worst[1] : status.round, days: daysBetween(status.started, today) + 1 };
    // 巡を使い切った依頼は、その依頼だけを止める（案件は止めない）
    for (const [name, n] of per) if (n > b.rounds) held[name] = `巡の予算を超えました（${n} / ${b.rounds}）`;
    left = { plans: b.plans - used.plans, rounds: b.rounds - used.rounds, days: b.days - used.days };
    if (used.plans > b.plans) stops.push(`案の数が予算を超えました（${used.plans} / ${b.plans}）`);
    if (!per.length && used.rounds > b.rounds) stops.push(`巡の数が予算を超えました（${used.rounds} / ${b.rounds}）`);
    if (used.days > b.days) stops.push(`日数が予算を超えました（${used.days} / ${b.days} 日）`);
  }
  if (brief.enabled === false) stops.push('enabled が false です（人が止めています）');
  // 人待ちは聞いた項目だけを止める: request（依頼名）・item（問いの id）・step（推進計画のステップ）。どれも無ければ案件全体を止める（2026-11-30 計画シート charter_20261130）
  let waitStops = 0; const qids = new Set((plan.questions || []).map((q) => String(q.id)));
  for (const w of status.waiting_human || []) {
    const why = `人の返事待ち: ${askOf(w)}`; const name = requestOf(w);
    const st = w && typeof w === 'object' && w.step ? String(w.step) : '';
    if (name) held[name] = why;
    if (st) for (const x of (plan.questions || []).filter((y) => stepOf(brief, y) === st)) held[String(x.id)] = why;
    if (!name && !st) { stops.push(why); waitStops++; if (isList(brief.steps) && brief.steps.length) notes.push(`人待ち「${short(askOf(w), 30)}」に request・item・step が無いので案件全体が止まる（推進計画のある案件は、聞いた項目だけを止める）`); }
  }
  for (const [name, why] of Object.entries(held)) notes.push(`${qids.has(name) ? '問い' : '依頼'} ${name} だけ止めています（${why}）。ほかは進めます`);
  return { errors, stops, notes, left, held, waitStops };
}

export function canMerge(brief, files) {
  const reasons = [];
  if (files.length === 0) reasons.push('変えたファイルを 1 つ以上渡してください');
  for (const f of files) {
    if (norm(f).split('/').includes('..') || norm(f).startsWith('/')) { reasons.push(`${f}: リポジトリ内の相対パスで渡してください（.. は使えません）`); continue; }
    const ask = hit([...BUILTIN_ASK, ...(brief.always_ask || [])], f);
    if (ask) { reasons.push(`${f}: 必ず人に聞く場所です（${ask}）`); continue; }
    if (!hit(brief.merge_without_asking, f)) reasons.push(`${f}: merge_without_asking に入っていません`);
  }
  return reasons;
}

// Evaluator の合否（results/<依頼>.json）から、統括の次の一手を機械的に決める
//   合格 → マージして次へ／不合格で巡が残る → もう 1 巡／不合格で巡が無い → 未解決にして次の問いへ
export function decide(results, brief, status, held) {
  const out = []; const errors = [];
  const budget = (brief.budget || {}).rounds;
  const merged = new Set((status.merges || []).map((m) => String(m.request || '')));
  for (const r of results) {
    const name = String(r.request || '');
    if (!name || !VERDICT.includes(r.verdict)) { errors.push(`results: ${r.file || name || '?'} には request と verdict（${VERDICT.join(' / ')}）が要ります`); continue; }
    if (r.verdict === 'fail' && (!isList(r.fails) || !r.fails.length)) { errors.push(`results: ${name} は不合格です。fails に ✗ の場所を 1 つ以上書いてください`); continue; }
    if (merged.has(name)) continue;
    const n = (status.rounds || {})[name] || 1;
    if ((held || {})[name]) out.push({ request: name, act: 'hold', text: `${name}: 止めています（${held[name]}）` });
    else if (r.verdict === 'pass') out.push({ request: name, act: 'merge', text: `${name}: 合格。can-merge と検査を確かめてマージし、次の問いへ` });
    else if (n < budget) out.push({ request: name, act: 'retry', text: `${name}: 不合格（✗ ${r.fails.length} 件）。もう 1 巡（${n + 1} / ${budget}）` });
    else out.push({ request: name, act: 'unresolved', text: `${name}: 不合格のまま巡を使い切りました。未解決としてレポートに書き、次の問いへ` });
  }
  return { out, errors };
}

function loadResults(base) {
  const d = join(base, 'results');
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith('.json') && !f.startsWith(GRADE)).sort().map((f) => {
    try { return { ...JSON.parse(readFileSync(join(d, f), 'utf8')), file: f }; } catch { return { file: f }; }
  });
}

// ---- 条件の採点（Evaluator が、問いが済むたびと案件の終わりに書く）: results/条件-<問いの id か end>.json ----
// { kind: "conditions", question, date, by, good_answer: [{ text, mark, note? }], budget?, human_fixes?: [], lead?: [{ what, did, should, mark, why? }], proposals?: [{ kind, what, why? }] }
// good_answer は brief の good_answer と同じ順。lead は統括の判断（自分で・担当へ・人へ のどれにすべきだったか）
export const GRADE = '条件-';
export const MARKS = ['✓', '△', '✗', '—'];
export const ROUTES = ['自分で', '担当へ', '人へ'];
export const FIXES = ['緩める', '厳しくする', '書き直す'];
export function lintGrade(g, name) {
  const e = []; const at = name || '?';
  if (!g || typeof g !== 'object' || Array.isArray(g)) return [`${at}: 中身がオブジェクトでない`];
  if (g.kind !== 'conditions') e.push(`${at}: kind は "conditions"`);
  if (!/^(Q[\w-]+|end)$/.test(String(g.question || ''))) e.push(`${at}: question は問いの id か end`);
  else if (name && name !== `${GRADE}${g.question}.json`) e.push(`${at}: ファイル名は ${GRADE}<question>.json`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(g.date || ''))) e.push(`${at}: date は YYYY-MM-DD`);
  if (!isList(g.good_answer) || g.good_answer.some((x) => !x || !String(x.text || '').trim() || !MARKS.includes(x.mark))) e.push(`${at}: good_answer は { text, mark（${MARKS.join('・')}）} の並び（brief と同じ順）`);
  if (g.human_fixes !== undefined && (!isList(g.human_fixes) || g.human_fixes.some((x) => typeof x !== 'string'))) e.push(`${at}: human_fixes は文字の並び`);
  if (g.lead !== undefined && (!isList(g.lead) || g.lead.some((x) => !x || !String(x.what || '').trim() || !ROUTES.includes(x.did) || !ROUTES.includes(x.should) || !MARKS.includes(x.mark)))) e.push(`${at}: lead は { what, did・should（${ROUTES.join('・')}）, mark } の並び`);
  if (g.proposals !== undefined && (!isList(g.proposals) || g.proposals.some((x) => !x || !FIXES.includes(x.kind) || !String(x.what || '').trim()))) e.push(`${at}: proposals は { kind（${FIXES.join('・')}）, what, why }`);
  return e;
}
export function loadGrades(base) {
  const d = join(base, 'results'); const out = { list: [], errors: [] };
  if (!existsSync(d)) return out;
  for (const f of readdirSync(d).filter((n) => n.startsWith(GRADE) && n.endsWith('.json')).sort()) {
    let g; try { g = JSON.parse(readFileSync(join(d, f), 'utf8')); } catch { out.errors.push(`results/${f}: JSON として読めない`); continue; }
    const e = lintGrade(g, f);
    if (e.length) out.errors.push(...e.map((x) => `results/${x}`)); else out.list.push(g);
  }
  return out;
}
// 採点がまだの節目（済んだ問いと、全部済んだら案件の終わり）。next が仕事として出す
export function gradeSteps(plan, grades) {
  const have = new Set((grades || []).map((g) => g.question));
  const qs = (plan.questions || []).filter((q) => q.status !== 'dropped');
  const out = qs.filter((q) => q.status === 'done' && !have.has(q.id)).map((q) => `${q.id}（済）Evaluator: 条件の採点がまだ → results/${GRADE}${q.id}.json`);
  if (qs.length && qs.every((q) => q.status === 'done') && !have.has('end')) out.push(`案件の終わり Evaluator: 条件の採点がまだ → results/${GRADE}end.json`);
  return out;
}
// 採点を問いの順（end は最後）に並べ、良い答えごとの印の列・統括の判断・直す案をまとめる
export function gradeSummary(brief, plan, grades) {
  const order = (plan.questions || []).map((q) => q.id);
  const at = (g) => (g.question === 'end' ? 1e9 : order.indexOf(g.question) < 0 ? 1e8 : order.indexOf(g.question));
  const gs = [...(grades || [])].sort((a, b) => at(a) - at(b));
  const items = (isList(brief.good_answer) ? brief.good_answer : []).map((text, i) => ({ text: String(text), marks: gs.map((g) => ({ q: g.question, mark: (g.good_answer[i] || {}).mark || '—', note: (g.good_answer[i] || {}).note || '' })).filter((m) => m.mark !== '—') }));
  const lead = gs.flatMap((g) => (g.lead || []).map((x) => ({ ...x, q: g.question })));
  const last = gs.find((g) => g.question === 'end');
  const proposals = last ? (last.proposals || []).map((x) => ({ ...x, q: 'end' })) : gs.flatMap((g) => (g.proposals || []).map((x) => ({ ...x, q: g.question })));
  return { graded: gs.length, items, lead, proposals, fixes: gs.flatMap((g) => g.human_fixes || []) };
}

// 案件の入口（各役が毎回読む短い 1 枚）。状態ファイルから作るので手で書かない
export function nowMd(theme, brief, plan, status, held = {}) {
  const L = [`# ${theme} — いま`, '', `目的: ${brief.goal || ''}`];
  if (brief.enabled === false) L.push('状態: 止めている（brief の enabled: false）');
  if (isList(brief.approach) && brief.approach.length) L.push('進め方の枠（人が決めた）:', ...brief.approach.map((a) => `- ${a}`));
  const ch = charterOf(brief, plan, held);
  if (ch) {
    if (ch.targets.length) L.push(`目標: ${ch.targets.join('／')}`);
    L.push('', '## 推進計画（範囲の内は AI が決める。人に聞いた項目だけ待つ）', ...ch.steps.map((s) => `- ${s.id} ${s.title}: ${s.done}/${s.total}${s.items.filter((x) => x.state !== 'done').length ? `（${s.items.filter((x) => x.state !== 'done').map((x) => `${x.id} ${CH_WORD[x.state]}`).join('・')}）` : ''}`));
    if (ch.aiDecides.length) L.push(`AI が決めてよいこと: ${ch.aiDecides.join('／')}`);
  }
  L.push('', '## 問い');
  for (const q of plan.questions || []) L.push(`- ${q.id} ${q.title || ''}: ${q.status}${q.request ? `・${q.request}` : ''}${q.result ? ` → ${q.result}` : ''}`);
  const dec = isList(status.decisions) ? status.decisions.slice(-5) : [];
  if (dec.length) L.push('', '## 決めたこと（新しい 5 件）', ...dec.map((d) => `- ${d.date}（${d.by}）${d.what}`));
  const rej = (isList(status.decisions) ? status.decisions : []).flatMap((d) => (isList(d.rejected) ? d.rejected : [])).slice(-3);
  if (rej.length) L.push('', '## 採らなかった案（新しい 3 件）', ...rej.map((r) => `- ${r}`));
  const wait = [...(isList(status.waiting_human) ? status.waiting_human : []).map((w) => (typeof w === 'string' ? w : w.what || JSON.stringify(w))), ...Object.entries(held).filter(([k]) => !(plan.questions || []).some((q) => q.request === k && (q.status === 'done' || q.status === 'dropped'))).map(([k, v]) => `${k}: ${v}`)];
  L.push('', `人待ち: ${wait.length ? wait.join('／') : 'なし'}`);
  if (brief.report?.entry) L.push(`レポートの入口: ${brief.report.entry}`);
  L.push('', '足りないときだけ、条件 brief.yaml → 計画 plan.json → 状態 status.json → 成果の順に読む。');
  let t = L.join('\n') + '\n';
  if (t.length > SHORT_MAX) t = t.slice(0, SHORT_MAX - 20) + '\n…（以下省略）\n';
  return t;
}

// ---- 推進計画（charter）: 案件の始めに人が 1 回決める。範囲の内は AI が決めて進み、人に聞いた項目だけが待つ ----
export function stepOf(brief, q) {
  const steps = isList(brief && brief.steps) ? brief.steps : [];
  const s = steps.find((x) => x && isList(x.items) && x.items.map(String).includes(String(q.id))) || steps.find((x) => x && q.step !== undefined && String(x.id) === String(q.step));
  return s ? String(s.id) : '';
}
// 人の返事がその項目（問いの id か依頼名）を止めているか
const heldBy = (q, held) => { const h = held || {}; const w = h[q.id] || (q.request ? h[q.request] : ''); return String(w || '').startsWith('人の返事待ち') ? String(w) : ''; };
// 推進計画の見える形: ステップごとに項目の状態（done 済み／you 人待ち／now AI 進行中／todo まだ）
export function charterOf(brief, plan, held) {
  if (!brief || !isList(brief.steps) || !brief.steps.length) return null;
  const qs = (isList(plan && plan.questions) ? plan.questions : []).filter((q) => q.status !== 'dropped');
  const item = (q) => ({ id: String(q.id), title: String(q.title || short(q.ask || '', 16)), state: questionState(q, held), wait: heldBy(q, held).replace(/^人の返事待ち:\s*/, '') });
  const steps = brief.steps.filter((s) => s && s.id).map((s) => { const items = qs.filter((q) => stepOf(brief, q) === String(s.id)).map(item); const done = items.filter((x) => x.state === 'done').length; return { id: String(s.id), title: String(s.title || ''), items, done, total: items.length, state: items.length && done === items.length ? 'done' : items.some((x) => x.state !== 'todo') ? 'now' : 'todo' }; });
  return { goal: String(brief.goal || ''), targets: isList(brief.targets) ? brief.targets.map(String) : [], aiDecides: isList(brief.ai_decides) ? brief.ai_decides.map(String) : [], stopAt: isList(brief.wait_for_human) ? brief.wait_for_human.map(String) : [], steps, loose: qs.filter((q) => !stepOf(brief, q)).map(item) };
}
// 次の作業: 推進計画があればステップの順。人の返事を待つ項目は「その項目だけ待つ」と出し、ほかを進める
export function nextSteps(plan, held = {}, brief = null) {
  const out = []; const qs = [...(plan.questions || [])];
  const order = brief && isList(brief.steps) ? brief.steps.map((s) => String(s && s.id)) : [];
  if (order.length) qs.sort((a, b) => { const ia = order.indexOf(stepOf(brief, a)); const ib = order.indexOf(stepOf(brief, b)); return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib); });
  for (const q of qs) {
    if (q.status === 'done' || q.status === 'dropped') continue;
    const st = order.length ? `［${stepOf(brief, q) || 'ステップ外'}］` : '';
    const w = heldBy(q, held);
    if (w) { out.push(`${st}${q.id}（人待ち）この項目だけ待つ。ほかを進める: ${w.replace(/^人の返事待ち:\s*/, '')}`); continue; }
    for (const s of q.next || []) out.push(`${st}${q.id}（${q.status}）${s.who}: ${s.do}${s.plan ? `［案 ${s.plan}］` : ''}`);
    if (!(q.next || []).length) out.push(`${st}${q.id}（${q.status}）次の作業が未定: ${q.ask}`);
  }
  return out;
}
// 答えを読む（起床のたびに最初に）: 人待ち（waiting_human）のダッシュボードのカードが決まったか（ダッシュボードのボタン）、スレッドのステータスの answers（チャットのカード）に答えがあるか
export function answersOf(status, approvals, threads) {
  const decided = new Map(((approvals && approvals.decided) || []).map((a) => [a.id, a.chose]));
  const chat = new Map(); for (const t of (threads && threads.list) || []) for (const [k, v] of Object.entries(t.answers || {})) if (!chat.has(k)) chat.set(k, String(v));
  return (isList(status.waiting_human) ? status.waiting_human : []).map((w) => {
    const card = w && typeof w === 'object' && w.card ? String(w.card) : '';
    const answer = card ? (decided.get(card) || chat.get(card) || '') : '';
    return { item: requestOf(w), ask: askOf(w), card, answer, via: !answer ? '' : decided.has(card) ? 'ダッシュボード' : 'チャット' };
  });
}

// ---- 入口 ----
function load(dir, theme) {
  const base = join(dir, theme);
  const read = (name) => {
    const p = join(base, name);
    if (!existsSync(p)) throw new Error(`${p} がありません（先に init）`);
    return readFileSync(p, 'utf8');
  };
  return { base, brief: parseBrief(read('brief.yaml')), plan: JSON.parse(read('plan.json')), status: JSON.parse(read('status.json')) };
}

// ---- ダッシュボード（全案件の状態を 1 ページにする。書いた時点の写しで、外と通信しない）----
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeHref = (h) => (/^(https?:\/\/|\.{0,2}\/|[\w.-]+\/|[\w.-]+(#[\w.-]*)?$|#)/i.test(String(h)) && !/^\s*javascript:/i.test(String(h)) ? String(h) : '#');

// 案件フォルダを全部読み、ページに出す値だけを取り出す（判定は check と同じ lint）
// 承認待ちの一覧: <dir>/approvals/<id>.json（1 件 1 ファイル。どのスレッドの件でも載せられる）
//   { id, from, case?, request?, ask, options[], then[]?, recommended?, reason?, detail?, sheet?, pr?, merge_on?, sha?, blocks?, due?, role?, thread?, since, state: "waiting" | "decided", chose?, decided_at?, by? }
//   merge_on = この選択肢が押されたら pr をマージする（options のどれか）。sha = そのとき pr の先頭がこれであること
// AI が書けるのは state: "waiting" だけ。"decided" は、人が押した記録を確かめた CI だけが書く
export const ROLE_KEYS = ['lead', 'eval', 'exp', 'brief']; // 統括・Evaluator・説明者・承認条件
export const APPROVAL_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
// Action Required の行の鍵（質問・答えを結ぶ）: カードの id・pr-<番号>・thread-<…>・case-<案件>
export const QKEY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
export const cardRouteHint = (a) => /^p\d+-/i.test(String(a.id || '')) || /(?:^|[^A-Za-z0-9])P\d+(?![A-Za-z0-9])/.test(String(a.from || '')) || !!a.case || !!a.thread || /^test-/.test(String(a.id || ''));
export const BRIEF_KEYS = [['now', '現状'], ['issue', '課題'], ['plan', '対策と根拠']];
export const NOTE_MAX = 200; // 条件付き承認の条件（ボタンのコメント）の長さ
export const CARD_PLAIN_SINCE = '2026-12-09';
// 説明のそろったカードだけを出す（2026-12-09 人「現状・課題・効果や影響もよくわからない。判断できない」「基準図はどれ？図で変更点を説明する約束だったはず」）:
//   人に判断を求めるカードは brief（現状・課題・対策と根拠）＋ effect（効果・影響）＋ diagram（基準図と変わる箱。合う図が無いときだけ { none: 理由 }）を必ず持つ。
//   card-put は今すぐ止める。台帳の検査（lintApproval）は CARD_FULL_SINCE から。既に出ている足りないカードは System Issues（thincard）に出す。試しのカード（test-）と知らせ（notice_until）は見ない
export const CARD_FULL_SINCE = '2026-12-10';
export const THINCARD_SINCE = '2026-12-09';
// 計画シートの URL（2026-12-15 人「回答したかを問うカードに計画シートのリンクも出して」）:
//   sheet が無くても、link・url・detail・ask・purpose に書いたシートの URL（…/sheets/<名前>.html か …/reviews/…html）を拾う。
//   計画シートを聞くカード（request・ask に「計画シート」、id が -sheet で終わる）なのに URL が無ければ card-put が止める（sheetMissing）
const SHEET_URL_RE = /https?:\/\/[^\s"'<>()（）]+?\/(?:sheets|reviews)\/[^\s"'<>()（）]+?\.html(?:[?#][^\s"'<>()（）]*)?/;
export function sheetUrlOf(a) {
  if (!a) return '';
  if (a.sheet) return String(a.sheet);
  for (const k of ['link', 'url', 'detail', 'ask', 'purpose', 'reason']) { const m = SHEET_URL_RE.exec(String(a[k] || '')); if (m) return m[0]; }
  return '';
}
export const asksSheet = (a) => !!a && (/計画シート/.test(String(a.request || '')) || /計画シート.{0,60}(?:回答|答え)/.test(String(a.ask || '')) || /-sheet(?:-\d+)?$/.test(String(a.id || '')));
export const sheetMissing = (a) => asksSheet(a) && !sheetUrlOf(a) && !a.notice_until && !/^test-/.test(String(a.id || ''));
export function cardThin(a, diagrams) {
  if (!a || /^test-/.test(String(a.id || '')) || a.notice_until) return [];
  const miss = []; const b = a.brief && typeof a.brief === 'object' ? a.brief : {};
  const lack = BRIEF_KEYS.filter(([k]) => !isList(b[k]) || !b[k].length).map(([, l]) => l);
  if (lack.length) miss.push(`${lack.join('・')}（brief）`);
  if (!isList(b.effect) || !b.effect.length) miss.push('効果・影響（brief.effect。数字で 1〜2 行）');
  const d = a.diagram && typeof a.diagram === 'object' ? a.diagram : null;
  if (!d || (!d.base && !(typeof d.none === 'string' && d.none.trim()))) miss.push('基準図（diagram: { base, focus }。合う図が無いときだけ { none: 理由 }）');
  else if (d.base && !(isList(d.focus) && d.focus.length)) miss.push('基準図の変わる箱（diagram.focus）');
  else if (d.base && diagrams && isList(diagrams.items)) {
    const it = diagrams.items.find((x) => x.id === d.base);
    if (!it) miss.push(`基準図「${d.base}」が台帳に無い（auto.mjs diagrams で一覧）`);
  }
  return miss;
}
export const CARD_JARGON = /`|◆|[A-Za-z]{3,}_[A-Za-z]{2,}|[\w-]+\.(?:mjs|json|md|yaml|sh)\b|--[a-z]{2,}/;
// 検査は 2 種類: 形の誤り（読めない）と、説明の誤り（soft。形は読めるが、説明が足りない・内部の言葉）。opt.split で分けて返す。
//   説明の誤りは「出す前」に止める（card-put・カードだけの PR の検査）。既に出ているカードに後から検査が厳しくなっても Action Required に「読めない」とは出さず、
//   カードごと人の番から外して System Issues（直し手 = 出したスレッド）へ回す（2026-12-09 人「その他の 2 件ってなに？」）
export function lintApproval(a, name, opt = {}) {
  const e = []; const soft = []; const at = name || (a && a.id) || '?';
  if (!a || typeof a !== 'object' || Array.isArray(a)) return [`${at}: 中身がオブジェクトでない`];
  if (!APPROVAL_ID.test(String(a.id || ''))) e.push(`${at}: id は英数字・_・.・- だけ（80 字まで）`);
  else if (name && name !== `${a.id}.json`) e.push(`${at}: ファイル名は <id>.json にする`);
  if (!String(a.ask || '').trim()) e.push(`${at}: ask（何を決めてほしいか）が無い`);
  if (!isList(a.options) || !a.options.length || a.options.some((x) => typeof x !== 'string' || !x.trim())) e.push(`${at}: options（選択肢）を 1 つ以上書く`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.since || ''))) e.push(`${at}: since は YYYY-MM-DD`);
  if (a.pr !== undefined && a.pr !== null && !Number.isInteger(a.pr)) e.push(`${at}: pr は番号（整数）`);
  if (a.merge_on !== undefined && ((!Number.isInteger(a.pr) && !LAND_BRANCH.test(String(a.branch || ''))) || !isList(a.options) || !a.options.includes(a.merge_on))) e.push(`${at}: merge_on は options のどれかで、pr（1 台完結の PC では branch）が要る`);
  if (a.branch !== undefined && !LAND_BRANCH.test(String(a.branch))) e.push(`${at}: branch は land が作った手元のブランチ（tazuna/land-…）`);
  if (a.due !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(a.due))) e.push(`${at}: due（いつまでに答えてほしいか）は YYYY-MM-DD`);
  // 予告のカード: notice_until（この時刻まで止められなければ進む）。ボタンは「止める」1 つだけ
  if (a.notice_until !== undefined && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(a.notice_until)) || Number.isNaN(Date.parse(a.notice_until)))) e.push(`${at}: notice_until は YYYY-MM-DDTHH:MM+09:00（この時刻まで止められなければ進む）`);
  else if (a.notice_until !== undefined && (!isList(a.options) || a.options.length !== 1)) e.push(`${at}: 予告のカードの options は「止める」1 つだけ`);
  if (a.blocks !== undefined && (typeof a.blocks !== 'string' || !a.blocks.trim())) e.push(`${at}: blocks は「これが決まるまで何が止まるか」を 1 行で書く`);
  if (a.role !== undefined && !ROLE_KEYS.includes(a.role)) e.push(`${at}: role は ${ROLE_KEYS.join('・')} のどれか（改善案のカードに書く）`);
  if (a.sha !== undefined && !/^[0-9a-f]{40}$/.test(String(a.sha))) e.push(`${at}: sha は 40 桁`);
  // card（任意）: 同じ件をチャットに出した判断カードの id。ダッシュボードで答えたら、担当スレッドがこのカードを閉じる（2026-11-29 計画シート answer_both_20261129）
  if (a.card !== undefined && !/^[\w-]{6,80}$/.test(String(a.card))) e.push(`${at}: card は判断カードの id（英数字と _ -）`);
  if (a.then !== undefined && (!isList(a.then) || !isList(a.options) || a.then.length !== a.options.length || a.then.some((x) => typeof x !== 'string'))) e.push(`${at}: then は options と同じ数の「押すと何が起きるか」（1 行ずつ）`);
  if (a.recommended !== undefined && (!Number.isInteger(a.recommended) || !isList(a.options) || a.recommended < 0 || a.recommended >= a.options.length)) e.push(`${at}: recommended は options の番号（0 から）`);
  // brief（任意）: 「詳しく」を押したときだけ出す 3 段（現状・課題・対策と根拠）。各 1〜3 行・1 行 45 字まで（目安 30 字）。diagram（任意）: 基準図（diagrams.json の id）と、変わる箱（focus）
  if (a.brief !== undefined) {
    if (!a.brief || typeof a.brief !== 'object' || isList(a.brief)) e.push(`${at}: brief は { now, issue, plan }（現状・課題・対策と根拠）`);
    else {
      for (const [k, l] of BRIEF_KEYS) { const v = a.brief[k]; if (!isList(v) || v.length < 1 || v.length > 3 || v.some((x) => typeof x !== 'string' || !x.trim() || /[\r\n]/.test(x) || [...x].length > 45)) e.push(`${at}: brief.${k}（${l}）は 1〜3 行の箇条書き（1 行 45 字まで）`); }
      // effect（任意・2026-12-08 計画シート approval_cards_20261208）: 効果・影響を数字で 1〜2 行（例「効果: 対応 1h→10 秒」「影響: トークン +$0.01/回」）。数字の無い行（定性的な説明）は書けない
      const v = a.brief.effect; if (v !== undefined && (!isList(v) || v.length < 1 || v.length > 2 || v.some((x) => typeof x !== 'string' || !x.trim() || /[\r\n]/.test(x) || [...x].length > 45))) e.push(`${at}: brief.effect（効果・影響）は 1〜2 行（1 行 45 字まで）`);
      else if (v !== undefined && v.some((x) => !/[0-9０-９]/.test(x))) e.push(`${at}: brief.effect（効果・影響）は数字のある行だけ（時間・金額・件数・%）。定性的な効果は書かない`);
    }
  }
  if (a.diagram !== undefined && (!a.diagram || typeof a.diagram !== 'object' || (a.diagram.none !== undefined ? (typeof a.diagram.none !== 'string' || !a.diagram.none.trim() || a.diagram.base !== undefined) : !/^[a-z0-9][a-z0-9_-]*$/.test(String(a.diagram.base || ''))) || (a.diagram.focus !== undefined && (!isList(a.diagram.focus) || a.diagram.focus.some((x) => typeof x !== 'string'))))) e.push(`${at}: diagram は { base: 基準図の id, focus: [変わる箱の id] }（合う図が無いときだけ { none: 理由 }）`);
  if (String(a.since || '') >= CARD_FULL_SINCE && a.state !== 'decided') { const m = cardThin(a); if (m.length) soft.push(`${at}: 説明が足りない: ${m.join('／')}。人が判断できる形にしてから出す`); }
  if (a.note !== undefined && (typeof a.note !== 'string' || !a.note.trim() || [...a.note].length > NOTE_MAX)) e.push(`${at}: note（条件付き承認の条件）は ${NOTE_MAX} 字までの文字`);
  // 人が読む文の型（2026-12-07 人の決定・2026-12-08「詳しくが全然わからない」）: 「詳しく」は brief の 3 段で書き、人に見せる文に内部の言葉（道具・関数・ファイルの名前、記号）を出さない。この日より後に足すカードだけ見る
  if (String(a.since || '') >= CARD_PLAIN_SINCE && a.state !== 'decided') {
    if (a.detail !== undefined && a.brief === undefined) soft.push(`${at}: 「詳しく」は detail でなく brief { now, issue, plan }（現状・課題・対策と根拠。各 1〜3 行・初めて読む人が分かる言葉）で書く`);
    const txt = [a.ask, a.reason, a.detail, ...(isList(a.options) ? a.options : []), ...(isList(a.then) ? a.then : []), ...(a.brief && typeof a.brief === 'object' ? Object.values(a.brief).flat() : [])].filter((x) => typeof x === 'string');
    const hit = txt.map((x) => (CARD_JARGON.exec(x) || [])[0]).find((x) => x); if (hit) soft.push(`${at}: 人に見せる文に内部の言葉「${hit}」がある。道具・関数・ファイルの名前や記号を使わず、何が起きるかを普通の言葉で書く`);
  }
  for (const k of ['reason', 'detail', 'sheet']) if (a[k] !== undefined && (typeof a[k] !== 'string' || !a[k].trim())) e.push(`${at}: ${k} は文字で書く`);
  if (a.state === 'waiting') { if ('chose' in a || 'decided_at' in a || 'by' in a || 'note' in a) e.push(`${at}: 待ちの件に chose・decided_at・by・note は書けない`); }
  else if (a.state === 'decided') { if (!isList(a.options) || !a.options.includes(a.chose)) e.push(`${at}: chose は options のどれか`); }
  else e.push(`${at}: state は waiting か decided`);
  return opt.split ? { hard: e, soft } : [...e, ...soft];
}
export function loadApprovals(dir) {
  const base = join(dir, 'approvals'); const out = { waiting: [], decided: [], errors: [], thin: [] };
  if (!existsSync(base)) return out;
  for (const name of readdirSync(base).filter((n) => n.endsWith('.json')).sort()) {
    let a; try { a = JSON.parse(readFileSync(join(base, name), 'utf8')); } catch (e) { out.errors.push(`${name}: JSON として読めない`); continue; }
    const { hard: e, soft } = lintApproval(a, name, { split: true });
    if (e.length) { out.errors.push(...e); continue; }
    if (soft.length) { out.thin.push({ id: String(a.id), from: String(a.from || ''), case: a.case ? String(a.case) : '', thread: a.thread ? String(a.thread) : '', ask: String(a.ask || ''), since: a.since, ...(Number.isInteger(Number(a.pr)) && Number(a.pr) > 0 ? { pr: Number(a.pr) } : {}), why: soft.map((x) => x.replace(/^[^:]+: /, '')) }); continue; } // 説明の誤り: 人の番には出さず System Issues へ
    const x = { id: a.id, from: String(a.from || ''), case: a.case ? String(a.case) : '', request: a.request ? String(a.request) : '', ask: String(a.ask), options: a.options.map(String), pr: a.pr || null, ...(a.branch ? { branch: String(a.branch) } : {}), merge_on: a.merge_on ? String(a.merge_on) : '', blocks: a.blocks ? String(a.blocks) : '', due: a.due ? String(a.due) : '', role: a.role ? String(a.role) : '', sha: a.sha ? String(a.sha) : '', thread: a.thread ? String(a.thread) : '', card: a.card ? String(a.card) : '', owner: a.owner ? String(a.owner).toLowerCase() : '', then: isList(a.then) ? a.then.map(String) : [], recommended: Number.isInteger(a.recommended) ? a.recommended : -1, reason: a.reason ? String(a.reason) : '', purpose: a.purpose ? String(a.purpose) : '', detail: a.detail ? String(a.detail) : '', brief: a.brief || null, diagram: a.diagram || null, sheet: sheetUrlOf(a), notice_until: a.notice_until ? String(a.notice_until) : '', since: a.since, chose: a.chose ? String(a.chose) : '', ...(a.note ? { note: String(a.note) } : {}), decided_at: a.decided_at ? String(a.decided_at) : '' };
    out[a.state].push(x);
  }
  // 押す順: ほかを止めている件（blocks あり）が上、同じなら古い順
  out.waiting.sort((a, b) => (!!b.blocks - !!a.blocks) || (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
  return out;
}

// 人が押した記録（受け口が置いたファイル）を確かめて、カードを「決まった」にする。動かすのは CI だけ。
//   記録の形: ---\n…\nsig: <hex>\n---\n\n{"id":"…","chose":"…"}\n   署名 = HMAC-SHA256(鍵, "<path>\n<本文>")
// 鍵は受け口と CI だけが持つ。AI は記録の置き場に書けても、署名は作れない。
export function signReply(key, path, text) { return createHmac('sha256', key).update(`${path}\n${text}`).digest('hex'); }
// trusted = 署名は別の場所で確かめ済み（受け口の /api/verify・手元のサーバーの本人の PC からの押下）
// 受け口のブランチの押した記録（<どこか>/approvals/<stamp>_<カードの id>.md。置き場の上の階層は受け口の設定しだい）
const RECORD = /(?:^|\/)approvals\/[0-9]{8}T[0-9]{6}Z_([A-Za-z0-9][A-Za-z0-9_.-]*)\.md$/;
// カードが waiting のまま残っている記録だけ（古い順・同じカードは最初の 1 件）
// 記録がカードを出した日より前か（日本時間の日付で比べる）。同じ id のカードを waiting で出し直したとき、前のカードへの古い答えを新しいカードに当てない（2026-12-17）
export function recordBeforeCard(path, card) {
  const m = /(?:^|\/)approvals\/([0-9]{8})T([0-9]{6})Z_/.exec(String(path || '')); const since = String(card?.since || '').slice(0, 10); if (!m || !/^\d{4}-\d\d-\d\d$/.test(since)) return false;
  const t = Date.parse(`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}T${m[2].slice(0, 2)}:${m[2].slice(2, 4)}:${m[2].slice(4)}Z`); if (!Number.isFinite(t)) return false;
  return new Date(t + 9 * 3600e3).toISOString().slice(0, 10) < since;
}
export function pendingRecords(dir, paths) {
  const seen = new Set(); const out = [];
  for (const p of [...paths].sort()) {
    const m = RECORD.exec(p); if (!m || seen.has(m[1])) continue;
    const f = join(dir, 'approvals', `${m[1]}.json`);
    if (!existsSync(f)) continue;
    let a; try { a = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
    if (a.state !== 'waiting' || recordBeforeCard(p, a)) continue; // カードを出す前の記録は拾わず、その後の記録を見る
    seen.add(m[1]); out.push(p);
  }
  return out;
}
export function applyApproval(dir, reply, path, key, now, trusted = false) {
  const bad = (error) => ({ ok: false, error });
  if (!key && !trusted) return bad('署名の鍵が無い');
  const m = /^---\n([\s\S]*?)\n---\n\n([\s\S]*?)\n?$/.exec(String(reply || ''));
  if (!m) return bad('記録の形が違う');
  if (!trusted) {
    const sig = (/^sig: ([0-9a-f]{64})$/m.exec(m[1]) || [])[1];
    const want = signReply(key, path, m[2]);
    if (!sig || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return bad('署名が合わない');
  }
  let body; try { body = JSON.parse(m[2]); } catch (e) { return bad('本文が JSON でない'); }
  const id = String((body && body.id) || '');
  if (!APPROVAL_ID.test(id)) return bad('id が違う');
  const file = join(dir, 'approvals', `${id}.json`);
  if (!existsSync(file)) return bad(`カードが無い: ${id}`);
  let a; try { a = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return bad('カードが読めない'); }
  if (lintApproval(a, `${id}.json`, { split: true }).hard.length) return bad('カードの形が違う');
  if (a.state !== 'waiting') return bad(`もう決まっている: ${id}`);
  if (path && recordBeforeCard(path, a)) return bad(`カードを出す前の記録: ${id}`);
  if (!a.options.includes(body.chose)) return bad('選択肢に無い答え');
  // 条件付き承認（note）: カードに条件を残し、答えの mail で担当へ届ける。マージ付きのカードでも自動マージしない（担当が条件を反映してからマージ。2026-12-08 approval_cards_20261208）
  const note = typeof body.note === 'string' ? [...body.note.replace(/\s+/g, ' ').trim()].slice(0, NOTE_MAX).join('') : '';
  const next = { ...a, state: 'decided', chose: body.chose, ...(note ? { note } : {}), decided_at: now, by: 'human', ...(path ? { record: path } : {}) };
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return { ok: true, id, chose: body.chose, note, pr: a.pr || null, ...(a.branch ? { branch: String(a.branch) } : {}), merge: !!(a.pr || a.branch) && a.merge_on === body.chose && !note && !/^test-/.test(id) /* 試しのカードではマージしない */, sha: a.sha || '', ask: a.ask };
}

// ボタンの記録を受け取り箱の道具の中で片づける（2026-12-06 E2E: 起動用 URL で起きた P0 の Haiku が「WAKE replies」の知らせを読まず、カードが決まらなかった。
// 指示に従うかに頼らず、`inbox P0 --mark` を回せばここが動く）: 受け口で署名を確かめて決める → カードだけの PR を作ってマージ → merge_on が押されたカードの PR をマージ → 配信。
// run は execFileSync と同じ形（試験で差し替える）。
const SETTLE_NO_TOUCH = /(^|\/)brief\.yaml$|^\.github\/|^CLAUDE\.md$/;
// ダッシュボードの「質問する」の記録（受け口が置く <どこか>/questions/<stamp>_<行の鍵>.md・2026-12-07 計画シート ar_explain_20261207）
const QRECORD = /(?:^|\/)questions\/([0-9]{8}T[0-9]{6}Z)_([A-Za-z0-9][A-Za-z0-9_.-]*)\.md$/;
export const QUESTION_DAYS = 7; // これより古い質問の記録は拾わない（mail を片づけた後に二重に置かないため）
// mail のどれかに「record: <path>」があるか（質問・依頼を二重に置かない）
function mailHasRecord(dir, path) {
  const root = join(dir, 'mail'); if (!existsSync(root)) return false;
  for (const P of readdirSync(root)) { const d = join(root, P); let fs = []; try { fs = readdirSync(d).filter((f) => f.endsWith('.md')); } catch { continue; }
    for (const f of fs) { try { if (readFileSync(join(d, f), 'utf8').includes(`record: ${path}\n`)) return true; } catch { /* 読めない */ } } }
  return false;
}
// 受け口の質問の記録をまだ mail にしていないもの（古い順）
export function pendingQuestions(dir, paths, now = new Date().toISOString()) {
  return [...paths].sort().filter((p) => { const m = QRECORD.exec(p); if (!m) return false; const t = Date.parse(m[1].replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z')); return Number.isFinite(t) && ms(now) - t <= QUESTION_DAYS * 864e5 && !mailHasRecord(dir, p); });
}
// 質問 1 件を担当 P の箱へ（kind: ask・from: P0・qkey・thread・record）。置いた mail の場所（置けなければ ''）
export function questionMail(dir, path, text, { now, registry, approvals } = {}) {
  const m = /^---\n[\s\S]*?\n---\n\n([\s\S]*?)\n?$/.exec(String(text || '')); if (!m) return '';
  let b; try { b = JSON.parse(m[1]); } catch { return ''; }
  const key = String(b.key || (QRECORD.exec(path) || [])[2] || ''); const q = String(b.question || '').trim().slice(0, 1000);
  if (!QKEY.test(key) || !q) return '';
  const card = [...(approvals?.waiting || []), ...(approvals?.decided || [])].find((x) => x.id === key);
  const thread = String((card && card.thread) || b.thread || '');
  const pl = card ? placeOf({ url: card.thread, role: card.from, from: card.from, case: card.case, id: card.id }, registry) : thread ? placeOf({ url: thread }, registry) : null;
  const owner = String((pl && (pl.tcode || pl.pcode)) || b.owner || 'P0').toUpperCase();
  const P = (/^(P\d+)/.exec(owner) || [])[1] || 'P0';
  const th = (/thread=(cmsg_[A-Za-z0-9]+)/.exec(thread) || [])[1] || '';
  const ask = String((card && card.ask) || b.ask || '').replace(/[\r\n]+/g, ' ').slice(0, 200);
  const oneLine = q.replace(/[\r\n]+/g, ' ').slice(0, 200);
  if (b.done === true && /^thread-/.test(key)) return mailAdd(dir, P, { from: 'P0', title: `スレッドで回答済 ${key}`, now, kind: 'ask', extra: { thread: th, qkey: key, confirm: '1', record: path },
    body: `人がダッシュボードの Action Required の行「スレッドで待っている: ${ask || key}」で「回答済」を押した。スレッドで答えた（判断カード・許可・文字）はず、という意味で、何と答えたかはここに無い。\n\n担当スレッドは、自分のスレッドで人の答えを確かめて続きを進め、同じ回にステータス（threads/<id>.json）の waiting を空に（カードがあれば answered にその id）してマージする。答えが見つからないときは推測で決めず、スレッドで人に 1 行だけ聞き直す。ダッシュボードの行は ${CONFIRM_FOLD_H} 時間「確認中」に畳まれ、その後もまだ待っていれば元に戻る。` });
  if (b.done === true) return mailAdd(dir, P, { from: 'P0', title: `スレッドで回答済 ${key}`, now, kind: 'ask', extra: { thread: th, qkey: key, confirm: '1', record: path },
    body: `人がダッシュボードの Action Required のカード「${ask || key}」で「回答済」を押した。スレッドかチャットで答えたはず、という意味で、どの選択肢を選んだかはここに無い。\n\n担当スレッドは、自分のスレッド（とチャット）で人の答えを確かめ、同じ回にステータス（threads/<id>.json）の answered へ「${key}」、answers へ { "${key}": "人の答え" } を書いてマージし、答えのとおりに進める（判断カードがあれば close_decision で閉じる）。答えが見つからないときは推測で決めず、スレッドで人に 1 行だけ聞き直す。それまでカードは「確認中」で残る。` });
  return mailAdd(dir, P, { from: 'P0', title: `ダッシュボードの質問 ${key}`, now, kind: 'ask', extra: { thread: th, qkey: key, q: JSON.stringify(oneLine), record: path },
    body: `人がダッシュボードの Action Required の行「${ask || key}」から質問した。\n\n> ${q.split(/\r?\n/).join('\n> ')}\n\n担当スレッドは、答えを自分のステータス（threads/<id>.json）の qa に { "${key}": "答え（平易な日本語 1〜3 文・400 字まで）" } で書いてマージする（ステータスだけの PR・自動マージ）。ダッシュボードのその行の下に出る。内部の言葉（id・ファイル名）は使わない。判断が変わるならカードを出し直す。` });
}
// ページの直し（資料・説明ページ・レポートの画面で人が付けた書き換え・位置・付箋）の記録（受け口が置く <どこか>/<名前>/<stamp>_page-edit.md・2026-12-12 計画シート deck_direct_edit_20261212）
//   人は「AI に送る」を押すだけ。道具が正本の場所から担当のプロジェクト（room.json の pr_owners）とスレッド（merge_without_asking が正本を含むスレッド）を決め、その箱へ依頼の mail を置いて起こす
const PEDIT = /(?:^|\/)[A-Za-z0-9][A-Za-z0-9_.-]*\/([0-9]{8}T[0-9]{6}Z)_(?:page|deck)-edit\.md$/; // deck-edit は前の版の資料ビューの記録（別 PC がまだ前の版のとき・2026-12-12）
const DRAW_HOME = 'tools/diagram_engine/src/editor.js'; // 手描きメモの「AI に頼む」の既定の宛先（図ツールを受け持つ P とスレッド）
const DRAW_REC = /^(?!.*\.\.)(?:[A-Za-z0-9_.-]+\/)*page-edit_memo-ai\/([0-9]{8}T[0-9]{6}Z)_page-edit\.md$/; // .. を含む道は通さない（2026-12-17: draw-put がそのまま書き込み先にした）
const stampMs = (z) => Date.parse(String(z).replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'));
// 急かしの記録（10 分以内）が指す頼みの mail を持つ P（無ければ ''）。settleReplies がその P をすぐ起こし直す
export function drawNudgeTo(dir, path, text, now = new Date().toISOString()) {
  const m = DRAW_REC.exec(path); if (!m || !(ms(now) - stampMs(m[1]) <= 10 * 60000)) return '';
  let rec = ''; try { const j = JSON.parse((/```json\n([\s\S]*?)\n```/.exec(String(text || '')) || [])[1] || ''); rec = String(((j.items || []).find((x) => x && x.kind === 'nudge') || {}).record || ''); } catch { return ''; }
  if (!DRAW_REC.test(rec)) return '';
  const root = join(dir, 'mail'); if (!existsSync(root)) return '';
  for (const P of readdirSync(root)) { let fs = []; try { fs = readdirSync(join(root, P)).filter((f) => f.endsWith('.md')); } catch { continue; }
    for (const f of fs) { try { const t = readFileSync(join(root, P, f), 'utf8'); if (t.includes(`record: ${rec}\n`)) return /^status:[ \t]*(open|read)/m.test(t) ? P : ''; } catch { /* 読めない */ } } }
  return '';
}
// まだ返事（<時刻>_answer.json）の無い頼みの記録（3 日以内・古い順）。急かしの記録は外す（read が本文を返す）
export function pendingDraws(paths, read, now = new Date().toISOString()) {
  const all = new Set(paths); const out = [];
  for (const p of [...paths].sort()) { const m = DRAW_REC.exec(p); if (!m || ms(now) - stampMs(m[1]) > 3 * 864e5 || all.has(p.replace(/_page-edit\.md$/, '_answer.json'))) continue;
    let j = null; try { j = JSON.parse((/```json\n([\s\S]*?)\n```/.exec(read(p)) || [])[1] || ''); } catch { continue; }
    const d = (j.items || []).find((x) => x && x.kind === 'draw'); if (d) out.push({ path: p, say: String(d.say || ''), page: String(j.page || ''), slide: String(d.slide || '') }); }
  return out;
}
// AI の返事を確かめて形をそろえる（図ツールも同じ確かめをする。ここは置く前の早い知らせ）
export function drawAnswer(a) {
  const SH = ['rect', 'rounded', 'ellipse', 'triangle', 'diamond', 'callout', 'db', 'text']; const bad = [];
  if (!a || typeof a !== 'object') return { bad: ['JSON の形が違う（{ note, nodes, edges, remove }）'] };
  const nodes = Array.isArray(a.nodes) ? a.nodes : []; const ids = new Set();
  nodes.forEach((n0, i) => { const at = `nodes[${i}]`; const n = n0 && typeof n0 === 'object' ? { ...n0, x: Number(n0.x), y: Number(n0.y), w: Number(n0.w), h: Number(n0.h) } : n0; if (n0 && typeof n0 === 'object') nodes[i] = n; /* 数は文字でも数に揃える（"50"+"100" が文字のつなぎになった・2026-12-17） */ if (!n || !/^[A-Za-z0-9_-]{1,40}$/.test(String(n.id || ''))) bad.push(`${at}: id が無い`); else if (ids.has(n.id)) bad.push(`${at}: id ${n.id} が重なる`); else ids.add(n.id);
    if (n && !SH.includes(n.type)) bad.push(`${at}: type ${n && n.type} は使えない（${SH.join('・')}）`);
    for (const k of ['x', 'y', 'w', 'h']) if (n && !Number.isFinite(Number(n[k]))) bad.push(`${at}: ${k} が数でない`);
    if (n && Number.isFinite(n.w) && Number.isFinite(n.h) && (n.w <= 0 || n.h <= 0)) bad.push(`${at}: w・h は 0 より大きく`);
    if (n && Number.isFinite(Number(n.x)) && (n.x < 0 || n.y < 0 || n.x + n.w > 960 || n.y + n.h > 540)) bad.push(`${at}: スライド（960×540）の外に出る`); });
  if (!nodes.length && !(a.remove || []).length && !(a.edges || []).length) bad.push('足す箱も矢印も無い');
  return { bad, out: { note: String(a.note || '').slice(0, 200), nodes: nodes.map((n) => ({ id: n.id, type: n.type, label: String(n.label || '').slice(0, 200), x: Math.round(n.x), y: Math.round(n.y), w: Math.round(n.w), h: Math.round(n.h), fill: /^#[0-9a-fA-F]{6}$/.test(String(n.fill || '')) ? n.fill : '', stroke: /^#[0-9a-fA-F]{6}$/.test(String(n.stroke || '')) ? n.stroke : '' })), edges: (Array.isArray(a.edges) ? a.edges : []).filter((e) => e && e.from && e.to).map((e) => ({ from: String(e.from), to: String(e.to) })), remove: (Array.isArray(a.remove) ? a.remove : []).map(String) } };
}
export function pendingPageEdits(dir, paths, now = new Date().toISOString()) {
  return [...paths].sort().filter((p) => { const m = PEDIT.exec(p); if (!m) return false; const t = Date.parse(m[1].replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z')); return Number.isFinite(t) && ms(now) - t <= QUESTION_DAYS * 864e5 && !mailHasRecord(dir, p); });
}
// 直しの記録 1 件を担当 P の箱へ（kind: ask・from: P0・thread・record）。置いた mail の場所（置けなければ ''）
export function pageEditMail(dir, path, text, { now, registry, rules } = {}) {
  const m = /^---\n([\s\S]*?)\n---\n\n([\s\S]*?)\n?$/.exec(String(text || '')); if (!m) return '';
  const body = m[2]; const js = (/```json\n([\s\S]*?)\n```/.exec(body) || [])[1] || '';
  let page = ''; let items = []; try { const j = JSON.parse(js); page = String(j.page || j.deck || ''); items = Array.isArray(j.items) ? j.items : []; } catch { page = (/正本: `([^`]+)`/.exec(body) || [])[1] || ''; }
  // 手描きメモの「AI に頼む」（AI に送る道・2026-12-16）: 急かしは mail にしない（settleReplies が起こし直す）。頼みは、資料から開いたメモならその正本の担当、それ以外は図ツールの担当へ
  if (items.some((x) => x && x.kind === 'nudge')) return '';
  const draw = items.find((x) => x && x.kind === 'draw');
  page = norm(page); if (draw && !page) page = DRAW_HOME; if (!page || page.startsWith('/') || page.includes('..')) return '';
  const P = (/^(P\d+)$/.exec(prGuess([page], rules)) || [])[1] || 'P0';
  const proj = ((registry && registry.projects) || []).find((x) => String(x.code || '').toUpperCase() === P);
  const t = proj ? (proj.threads || []).find((x) => hit((x.rules && x.rules.merge_without_asking) || [], page)) : null;
  const th = (/thread=(cmsg_[A-Za-z0-9]+)/.exec(String((t && t.url) || '')) || [])[1] || '';
  const n = (k) => items.filter((x) => x && x.kind === k).length;
  if (draw) { const sl = String(draw.slide || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80); const say = String(draw.say || '').replace(/\s+/g, ' ').slice(0, 300);
    return mailAdd(dir, P, { from: 'P0', title: `メモの図の頼み ${(PEDIT.exec(path) || [])[1] || ''}`, now, kind: 'ask', extra: { thread: th, record: path },
      body: `人が手描きメモの 💬 で図を頼み、画面を開いたまま待っている（急ぎ。数分で返す）。頼み: 「${say}」${page !== DRAW_HOME ? `。資料 ${page}${sl ? ` のスライド ${sl}` : ''} を見ながら描いている` : ''}。\n\n${th ? '担当スレッド' : '統括が担当を決め、そのスレッド'}は次のとおりに返す（PR は要らない）:\n1. \`node .claude/skills/tazuna-auto/bin/auto.mjs draw-show ${path}\` で頼みと今の図（部品の id・種類・字・位置）を読む\n2. 足す箱と矢印を JSON に書く: { "note": "ひとこと", "nodes": [{ "id", "type": "rect|rounded|ellipse|triangle|diamond|callout|db|text", "label", "x", "y", "w", "h", "fill", "stroke" }], "edges": [{ "from", "to" }], "remove": [選ばれた部品の id だけ] }。スライドは横 960・縦 540。今ある部品と重ねず、箱どうしは 40 以上あけ、字が箱に収まる大きさにする\n3. \`node .claude/skills/tazuna-auto/bin/auto.mjs draw-put ${path} <書いた JSON>\` で置く（人の画面に薄い案として出る）\n\n置いたらこの mail を済みにする。人には何も聞かない（案を入れるかは人が画面で決める）。` }); }
  // 手描きメモ（図ツールのメモの表示で「このスライドへ保存」）: 絵と図は長いので mail には写さず、記録の場所だけ渡す
  const memo = items.find((x) => x && x.kind === 'memo');
  if (memo) { const sl = String(memo.slide || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80);
    return mailAdd(dir, P, { from: 'P0', title: `ページへの手描きメモ ${page.split('/').slice(-2, -1)[0] || page}`, now, kind: 'ask', extra: { thread: th, record: path },
      body: `人が資料を見ながら手描きメモを描き、「このスライドへ保存」を押した。正本は ${page}${sl ? `、スライドは ${sl}` : ''}。\n\n${th ? '担当スレッド' : '統括が正本を受け持つスレッドを決め、そのスレッド'}は、記録（review-replies ブランチの ${path}。\`git show origin/review-replies:${path}\`）の絵（svg）と図（json）を読み、手描きを清書した図にしてそのスライドに入れ、作り直して PR をいつもの決まりで出す（人に聞かずにマージしてよい場所ならマージして配信する）。清書のやり方は tazuna/hub/ideas/README.md の「清書」と同じ。どう入れるか決められないときは、推測で入れず人に 1 行で聞く。` }); }
  return mailAdd(dir, P, { from: 'P0', title: `ページの直し ${page.split('/').slice(-2, -1)[0] || page}`, now, kind: 'ask', extra: { thread: th, record: path },
    body: `人がページを見ながら直しを付けて「AI に送る」を押した（書き換え ${n('edit')} 件・位置 ${n('place')} 件・付箋 ${n('ask')} 件）。正本は ${page}。\n\n${th ? '担当スレッド' : '統括が正本を受け持つスレッドを決め、そのスレッド'}は、下の「やること」のとおりに正本へ入れて作り直し、PR をいつもの決まりで出す（人に聞かずにマージしてよい場所ならマージして配信する）。作り直して配信すると、ページの直しの一覧に「反映済み」と出る。\n\n${body.replace(/^# .*\n+/, '')}` });
}
// カードの無いマージ待ち PR の説明を、出したスレッドのプロジェクトへ頼む（2026-12-07 計画シート ar_explain_20261207: 人は GitHub を読んでも分からない）。
//   同じ PR の依頼が箱にもうあれば置かない。出したスレッドが分からない PR は頼めない（ダッシュボードで「質問する」から聞ける）
// 箱に同じ題の mail があるか（題の全文で比べる。ファイル名は 40 字で切れ、部分一致では別のカードの答えを「もうある」と取り違えた・2026-12-17）
export function boxHasTitle(box, from, title) {
  if (!existsSync(box)) return false; const want = `# ${String(title).trim()}`;
  return readdirSync(box).some((n) => { if (!n.includes(`_${from}_`) || !n.endsWith('.md')) return false; let t = ''; try { t = readFileSync(join(box, n), 'utf8'); } catch { return false; } return t.replace(/\r\n/g, '\n').split('\n').some((l) => l.trim() === want); });
}
export function prExplainMail(dir, r, { now, registry, rules } = {}) {
  if (!r || !Number.isInteger(Number(r.number))) return '';
  const pl = prPlace(r, registry, rules); const P = (/^(P\d+)/.exec(String((pl && (pl.tcode || pl.pcode)) || '').toUpperCase()) || [])[1]; if (!P) return '';
  const title = `PR #${r.number} の説明カード`
  if (boxHasTitle(join(dir, 'mail', P), 'P0', title)) return '';
  const th = (/thread=(cmsg_[A-Za-z0-9]+)/.exec(String(r.thread || '')) || [])[1] || '';
  return mailAdd(dir, P, { from: 'P0', title, now, kind: 'ask', extra: { thread: th, qkey: `pr-${r.number}` },
    body: `PR #${r.number}「${String(r.title || '').slice(0, 120)}」がカードの無いマージ待ちとしてダッシュボードに出ている。人は GitHub の中身を読んでも何を決めればよいか分からない（2026-12-07 ユーザー）。\n\n${th ? '出したスレッド' : '出したスレッドが PR の説明に無い（変えたファイルから担当をこのプロジェクトと推定した）。統括が担当を決め、担当'}は、ダッシュボードのカード（approvals/<id>.json）を足す: ask＝何を決めるか（1 行・平易に）、purpose＝なぜ人に聞くか、options と then（押すとどうなる）、recommended と reason、pr・merge_on・sha、thread。チャットの判断カードも同じ回に出す。要らない PR なら閉じる。カードが出るとダッシュボードのこの行はカードに変わる。` });
}
export function settleReplies(dir, { run = execFileSync, now = new Date().toISOString(), verifyUrl = '', ref = 'origin/review-replies', prs = [] } = {}) {
  const out = { decided: [], skipped: [], merged: [], pr: null, deployed: '', error: '', asked: [] };
  const sh = (cmd, args, extra = {}) => String(run(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...extra }));
  const git = (args) => sh('git', args);
  let all; try { all = git(['ls-tree', '-r', '--full-tree', '--name-only', ref]).split('\n'); } catch { out.error = `${ref} が読めない`; return out; }
  const paths = all.filter((x) => RECORD.test(x));
  const todo = pendingRecords(dir, paths); const qs = pendingQuestions(dir, all.filter((x) => QRECORD.test(x)), now); const pe = pendingPageEdits(dir, all, now);
  const ap0 = loadApprovals(dir); const reg0 = loadRegistry(dir);
  const cardless = prsWithoutCard(prs, [...(ap0.waiting || []), ...(ap0.decided || [])]); const prRules = prOwnersOf(dir);
  if (!todo.length && !qs.length && !pe.length && !cardless.length) return out;
  if (todo.length && !verifyUrl) { out.error = '受け口の場所が分からない（room.json の page_base）'; if (!qs.length && !pe.length) return out; }
  for (const p of verifyUrl ? todo : []) {
    let v; try { v = JSON.parse(sh('curl', ['-sS', '--max-time', '20', '-X', 'POST', '-H', 'content-type: application/json', '--data-binary', JSON.stringify({ path: p }), verifyUrl])); } catch (e) { out.skipped.push({ path: p, error: `確かめられない: ${String(e.message).split('\n')[0]}` }); continue; }
    if (!v || v.ok !== true || v.valid !== true) { out.skipped.push({ path: p, error: v && v.ok === true ? '署名が合わない' : `受け口が答えない: ${(v && v.error) || '形が違う'}` }); continue; }
    const r = applyApproval(dir, git(['show', `${ref}:${p}`]), p, '', now, true);
    (r.ok ? out.decided : out.skipped).push({ path: p, ...r });
  }
  // 質問は署名を確かめない（決めるのでなく担当へ渡すだけ・受け口は本人のログインだけが通る）
  { const ap = loadApprovals(dir); const reg = loadRegistry(dir);
    for (const p of qs) { let t = ''; try { t = git(['show', `${ref}:${p}`]); } catch { continue; } const m = questionMail(dir, p, t, { now, registry: reg, approvals: ap }); if (m) out.asked.push(m); }
    for (const p of pe) { let t = ''; try { t = git(['show', `${ref}:${p}`]); } catch { continue; } const m = pageEditMail(dir, p, t, { now, registry: reg, rules: prRules }); if (m) out.asked.push(m);
      else { const P = drawNudgeTo(dir, p, t, now); if (P) { try { out.nudged = [...(out.nudged || []), { P, ...ringFire(dir, P, { run, why: '人がメモの図の頼みを急かした', gap: 1, now: ms(now) }) }]; } catch { /* 起こせなくても続ける */ } } } }
    for (const r of cardless) { const m = prExplainMail(dir, r, { now, registry: reg0, rules: prRules }); if (m) out.asked.push(m); } }
  // 置き損ねた答えの mail を置き直す: 24 時間以内にボタンで決まったカードなのに、担当の箱に答えの mail が無い（決定の PR が分かれて mail だけ落ちた回の手当て）
  for (const m of missingAnswerMails(dir, { now, skip: out.decided.map((d) => d.id) })) out.asked.push(m);
  if (!out.decided.length && !out.asked.length) return out;
  try {
    const top = git(['rev-parse', '--show-toplevel']).trim();
    const slug = (/github\.com[:/]([^/]+\/[^/.]+)/.exec(git(['remote', 'get-url', 'origin'])) || [])[1];
    if (!slug) throw new Error('リポジトリの名前が読めない');
    const files = out.decided.map((d) => relative(top, join(dir, 'approvals', `${d.id}.json`)).split('\\').join('/'));
    out.mail = [...out.asked]; files.push(...out.asked.map((m) => relative(top, join(dir, m)).split('\\').join('/')));
    // 答えを担当 P の箱へ。E2E の試しのカード（R8）は試験役の箱へ知らせで
    { const ap = loadApprovals(dir); const reg = loadRegistry(dir); const cards = [...(ap.waiting || []), ...(ap.decided || [])];
      for (const d of out.decided) { const c = cards.find((x) => x.id === d.id) || {}; const test = /^test-/.test(d.id); const to = test ? ((/^E2E (P\d+)$/.exec(c.from || '') || [])[1] || '') : ownerOf(d.path, ap, reg, ''); const m = answerMail(dir, { id: d.id, chose: d.chose, note: d.note || '', merge: !!(d.note && c.pr && c.merge_on === d.chose), ask: d.ask, record: d.path, to, thread: c.thread, now, kind: test && !c.owner ? 'notice' : 'ask' }); if (m) { out.mail = [...(out.mail || []), m]; files.push(relative(top, join(dir, m)).split('\\').join('/')); } } }
    out.files = [...files]; // 途中で止まったとき、受け取り箱が手で PR にするファイルの全部（2026-12-08: 道具の PR が止まった回に、AI がカードだけを PR にして答えの mail を落とし、担当へ 73 分届かなかった）
    const branch = `claude/${out.decided.length ? 'decide' : 'question'}-${now.replace(/[^0-9]/g, '').slice(0, 14)}`;
    git(['-C', top, 'checkout', '-q', '-b', branch]);
    git(['-C', top, 'add', ...files]);
    const ttl = [out.decided.length ? `カードの決定（ボタン ${out.decided.length} 件）` : '', out.asked.length ? `担当への依頼（質問・ページの直し）${out.asked.length} 件` : ''].filter(Boolean).join('・');
    git(['-C', top, 'commit', '-q', '-m', ttl]);
    git(['-C', top, 'push', '-q', '-u', 'origin', branch]);
    const n = openPr(sh, slug, ['api', '-X', 'POST', `repos/${slug}/pulls`, '-f', `title=${ttl}`, '-f', `head=${branch}`, '-f', 'base=main', '-f', 'body=受け取り箱の道具（settleReplies）がボタンの記録を受け口で確かめて決めた（カードの state・chose・note・decided_at・by・record だけ）。ダッシュボードの質問は担当の箱へ依頼の mail（kind: ask・from: P0）として置いた。']);
    out.pr = n;
    sh('gh', ['api', '-X', 'PUT', `repos/${slug}/pulls/${n}/merge`, '-f', 'merge_method=squash']);
    for (const d of out.decided.filter((x) => x.merge && x.pr)) {
      const pr = JSON.parse(sh('gh', ['api', `repos/${slug}/pulls/${d.pr}`]));
      const changed = []; for (let pg = 1; pg <= 30; pg++) { const fs = JSON.parse(sh('gh', ['api', `repos/${slug}/pulls/${d.pr}/files?per_page=100&page=${pg}`])); for (const f of fs) changed.push(f.filename, ...(f.previous_filename ? [f.previous_filename] : [])); if (fs.length < 100) break; } // 101 件目より後・名前を変えた元も見る（2026-12-17）
      const runs = JSON.parse(sh('gh', ['api', `repos/${slug}/commits/${pr.head.sha}/check-runs?per_page=100`])).check_runs || [];
      const why = pr.state !== 'open' ? '開いていない' : pr.draft ? '下書き' : pr.head.repo?.full_name !== pr.base.repo?.full_name ? '別のリポジトリ' : pr.base?.ref !== 'main' ? '行き先が main でない' : !d.sha ? 'カードに sha が無い（押した時の中身か確かめられない）' : pr.head.sha !== d.sha ? '先頭がカードの sha と違う' : changed.some((f) => SETTLE_NO_TOUCH.test(f)) ? 'brief.yaml・.github・CLAUDE.md を変える' : runs.some((c) => c.conclusion === 'failure' && !/runner|billing|spending/i.test(String(c.output?.summary || ''))) ? '失敗した検査がある' : '';
      if (why) { out.merged.push({ pr: d.pr, ok: false, why }); continue; }
      sh('gh', ['api', '-X', 'PUT', `repos/${slug}/pulls/${d.pr}/merge`, '-f', 'merge_method=squash', '-f', `sha=${pr.head.sha}`]);
      out.merged.push({ pr: d.pr, ok: true });
    }
    for (const P of [...new Set((out.mail || []).map((m) => m.split('/')[1]))]) { const r = ringFire(dir, P, { run, why: 'WAKE answer ダッシュボードの答え' }); out.rung = [...(out.rung || []), `${P}:${r.result}`]; }
    git(['-C', top, 'fetch', '-q', 'origin', 'main']);
    git(['-C', top, 'checkout', '-q', '--detach', 'origin/main']);
    // 配信は origin/main だけの別の作業ツリーから（2026-12-06 E2E: 受け取り箱の作業ツリーに書きかけ（印・写し）があると配信の道具が「origin/main と違う」で断り、答えたカードが 2 時間画面に残った）
    const deploy = join(top, '.github', 'scripts', 'deploy_private_viewer.sh');
    if (existsSync(deploy)) {
      const wt = mkdtempSync(join(tmpdir(), 'settle-deploy-'));
      for (let i = 0; i < 3 && out.deployed !== 'ok'; i++) {
        try {
          git(['-C', top, 'fetch', '-q', 'origin', 'main']); git(['-C', top, 'worktree', 'add', '-q', '-f', '--detach', wt, 'origin/main']);
          sh('bash', [join(wt, '.github', 'scripts', 'deploy_private_viewer.sh')], { cwd: wt }); out.deployed = 'ok';
          const sp = join(wt, '.github', 'scripts', 'secretary_push.sh'); /* 台帳も同じ回に書き直す（hub 当番の手順 5 と同じ並び。2026-12-17 P0: 答えたカードが台帳に最大 2 時間残った） */
          if (existsSync(sp)) { try { sh('bash', [sp], { cwd: wt }); out.secretary = 'ok'; } catch (e) { out.secretary = `失敗: ${String(e.message).split('\n')[0]}`; } }
        } catch (e) { out.deployed = `失敗: ${String(e.message).split('\n')[0]}`; }
        try { git(['-C', top, 'worktree', 'remove', '-f', wt]); } catch { /* 無い */ }
      }
      rmSync(wt, { recursive: true, force: true });
    } else out.deployed = 'なし';
  } catch (e) { out.error = String(e.message).split('\n')[0]; }
  return out;
}

// 役ごとの物差し。記録（status.json・results/・カード）から数えるだけで、判断はしない
//   統括:      人に聞いた回数 / 人待ちの日数（カードの since から決まるまで）/ AI が自分で進めたマージ
//   Evaluator: 合格の後に人が直しを求めた件数（status.reworks）/ 不合格の後、直して通った依頼
//   説明者:    レポートへの人の評価（status.ratings の good / 全部）
const dayOf = (x) => Date.parse(`${String(x || '').slice(0, 10)}T00:00:00Z`);
export function roleStats(theme, status, results, approvals, today) {
  const mine = (xs) => (xs || []).filter((a) => a.case === theme);
  const wait = [...mine(approvals?.waiting).map((a) => dayOf(today) - dayOf(a.since)), ...mine(approvals?.decided).map((a) => dayOf(a.decided_at || a.since) - dayOf(a.since))].filter((x) => x > 0).reduce((a, x) => a + x, 0);
  const rounds = status.rounds && typeof status.rounds === 'object' ? status.rounds : {};
  const retried = Object.keys(rounds).filter((k) => rounds[k] >= 2);
  const passed = new Set((results || []).filter((r) => r.verdict === 'pass').map((r) => String(r.request || '')));
  const ratings = isList(status.ratings) ? status.ratings : [];
  return {
    lead: { asked: (status.decisions || []).filter((x) => x && x.by !== 'AI').length + (status.waiting_human || []).length, waitDays: Math.round(wait / 86400000), auto: (status.merges || []).filter((m) => String(m.by || '').startsWith('AI')).length },
    eval: { missed: isList(status.reworks) ? status.reworks.length : 0, retried: retried.length, fixed: retried.filter((k) => passed.has(k)).length, passed: passed.size },
    exp: { good: ratings.filter((r) => r && r.rating === 'good').length, total: ratings.length },
  };
}

// 登録の一覧: <dir>/registry.json = { projects: [{ id, code?, name?, threads: [{ role, code?, kind?, url?, cases?: [案件名] }] }] }
// code は並び順の印（P3・P3-20 など。優先順位ではない）。kind は "role"（固定・長く使う。既定）か "case"（1 案件だけ・終わったら閉じる）
// 人が決めたプロジェクトとスレッド（役割）だけを載せる。案件は条件ファイルを置いた時点で登録（どのスレッドの案件かをここに書く）
const CODE = /^[A-Za-z0-9][A-Za-z0-9-]{0,11}$/;
// スレッドの照合（2026-11-29 計画シート english_names_20261129）: code が鍵。名前は role（英語名）・label（日本語の添え）・aliases（旧名）のどれでも当たる
//   名前を英語へ変えている途中でも、古いカード・ステータスの名前が担当へ届くように
export const namesOf = (t) => [t?.role, t?.label, ...(Array.isArray(t?.aliases) ? t.aliases : []), enOf(t?.role)].filter((x) => x !== undefined && x !== null && String(x).trim()).map(String);
// ダッシュボードで英語名の横に添える日本語（label）。無ければ空
const labelTag = (t) => (t && t.label && t.label !== (t.role || t.name) ? `<small class="lbl" style="opacity:.6;font-weight:400;margin-left:.4em">${esc(t.label)}</small>` : '');
export const isNamed = (t, name) => !!name && namesOf(t).includes(String(name));
const codeOf = (s) => String((/(?:^|[^A-Za-z0-9])([A-Za-z]\d+-[A-Za-z]?\d+)(?![A-Za-z0-9])/.exec(String(s || '')) || [])[1] || '').toUpperCase();
// カード（from）がスレッド t のものか: from の中の code が t の code と同じ、または from が t の名前のどれか
export const fromThread = (a, t) => (t?.code && codeOf(a?.from) === String(t.code).toUpperCase()) || isNamed(t, a?.from);
// ステータス st（id はファイル名の小文字・role は名前）がスレッド t のものか
export const statusOfThread = (st, t) => (t?.code && st?.id === String(t.code).toLowerCase()) || isNamed(t, st?.role);
// code のあるものを先に、code の順で。無いものは書いた順のまま後ろへ
const byCode = (a, b) => (a.code && b.code ? a.code.localeCompare(b.code, 'en', { numeric: true }) : a.code ? -1 : b.code ? 1 : 0);
// スレッドの承認条件（2026-11-22 計画シート all_threads_20261122）: registry.json の各スレッドに
//   rules: { merge_without_asking: [glob], always_ask: [glob], enabled: true|false }
// 研究の案件（brief.yaml）との差は、採点役とレポートが無いことだけ。判定は can-merge と同じ（BUILTIN_ASK は常に聞く）
export function lintRules(r, at) {
  if (r === undefined) return [];
  const globs = (x) => isList(x) && x.every((g) => typeof g === 'string' && g.trim() && !g.includes('..') && !g.startsWith('/'));
  const e = [];
  if (!r || typeof r !== 'object' || Array.isArray(r)) return [`${at}: オブジェクトで書く`];
  for (const k of Object.keys(r)) if (!['merge_without_asking', 'always_ask', 'enabled', 'why', 'token_mode'].includes(k)) e.push(`${at}: 書けるのは merge_without_asking・always_ask・enabled・why・token_mode（${k} は不可）`);
  if (r.token_mode !== undefined && !STANCES[r.token_mode]) e.push(`${at}: token_mode は ${Object.keys(STANCES).join(' / ')} のどれか`);
  if (r.merge_without_asking !== undefined && !globs(r.merge_without_asking)) e.push(`${at}: merge_without_asking は相対パスの glob の一覧`);
  if (r.always_ask !== undefined && !globs(r.always_ask)) e.push(`${at}: always_ask は相対パスの glob の一覧`);
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') e.push(`${at}: enabled は true か false`);
  return e;
}
export function threadCanMerge(reg, code, files) {
  const t = (reg.projects || []).flatMap((p) => p.threads).find((x) => x.code && x.code.toLowerCase() === String(code).toLowerCase());
  if (!t) return [`スレッド ${code} は registry.json に無い`];
  if (!t.rules) return [`スレッド ${code} には承認条件（rules）が無い`];
  if (!t.rules.enabled) return [`スレッド ${code} の承認条件は止めている（enabled: false）`];
  return canMerge(t.rules, files);
}
// 戻された件数（研究でないスレッドの見張り）: Revert のコミットが変えたファイルが、スレッドの任せる場所に入るもの
export function revertsFromGit(dir, reg, since) {
  const out = {};
  try {
    const run = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    const log = run(['log', ...(since ? [`--since=${since}`] : []), '--format=%x01%s', '--name-only', '--full-history']);
    const top = run(['rev-parse', '--show-toplevel']).trim(); void top;
    for (const chunk of log.split('\x01').slice(1)) {
      const [subj, ...names] = chunk.split('\n'); if (!/^Revert\b/.test(subj)) continue;
      const files = names.map((x) => x.trim()).filter(Boolean);
      for (const t of (reg.projects || []).flatMap((p) => p.threads)) if (t.rules && t.code && files.some((f) => hit(t.rules.merge_without_asking, f))) out[t.code] = (out[t.code] || 0) + 1;
    }
  } catch { /* git が無い */ }
  return out;
}
// ---- 権限移譲の表（2026-11-22 計画シート delegation_20261122）: <dir>/delegation.json ----
// { items: [{ id, what, who, kind: merge|deploy|decide|route, since, by, check, stop, rule?, paths?, until? }] }
export const DELEGATION_KINDS = { merge: 'マージ', deploy: '配信', decide: '進め方の判断', route: '催促・振り分け' };
// 基準図の台帳（<hub>/diagrams.json）: カードや説明が「この図の、この箱が変わる」と指す元の図を 1 か所に登録する（2026-12-07 計画シート）
//   1 件 = { id, class（仕組み・画面・リポジトリとコード・成果物）, scope（共通・P<番号>・案件名）, title, src（図の JSON。リポジトリの頭から）, url（図ツールで開く URL・任意）, covers（この図が持つ話題） }
//   重複を止める: 同じ id・同じ src・同じ「分類＋対象＋題」・同じ分類と対象の中で同じ話題（covers）を 2 枚が持つ、は誤り
export const DIAGRAM_CLASSES = ['仕組み', '画面', 'リポジトリ・コード', '成果物'];
// 道具に付いてくる基準図（どの PC でも同じ図。パッケージの room/ に入っている）。台帳（diagrams.json）に書かなくても載る。
// その PC だけの図（リポジトリの構造図・コード図・成果物の図・配信の流れ）は、その PC の台帳に書く
export const BUILTIN_DIAGRAMS = [
  { id: 'system-structure', class: '仕組み', title: '構成（役と流れ）', name: 'structure', covers: ['役の分け方', '研究の回し方'] },
  { id: 'system-sequence', class: '仕組み', title: '更新の順（いつ、何が更新されるか）', name: 'sequence', covers: ['答えの流れ', '更新の時刻'] },
  { id: 'system-operation', class: '仕組み', title: '回し方（当番・統括・秘書）', name: 'operation', covers: ['当番', '連絡の通り道', '秘書', '受け口', '呼び鈴', '見張り', 'mail の箱'] },
  { id: 'system-series', class: '仕組み', title: '道具の関係', name: 'series', covers: ['道具の一覧', '他の PC への持っていき方'] },
  { id: 'system-info', class: '仕組み', title: '情報の流れ（カードが正本）', name: 'info', covers: ['カードと付録', '論文・資料の元', '索引と再整理'] },
  { id: 'screen-dashboard', class: '画面', title: 'ダッシュボードの画面の構成', name: 'screen', covers: ['ダッシュボードの節', '開いた先のページ'] },
  { id: 'screen-explain', class: '画面', title: '説明ページの部品', name: 'explain_parts', covers: ['説明ページ', '台本とカード'] },
];
// 基準図の変わる箱に色を付ける（2026-12-09 人「図で変更点を説明する約束だったはず」: 細い枠の色だけでは変化が見えなかった）。
// カードの「詳しく」と計画シートの図（base-fig）で同じ色を使う。changed＝変わる箱（橙）。label で箱の 2 行目（今と案の違い）を差し替える
export const FOCUS_STYLE = { fill: '#FFF4D6', stroke: '#D98E04', strokeWidth: 4 };
export function baseFig(g, focus = [], { labels = {}, edges = [] } = {}) {
  const f = new Set(focus); const p = JSON.parse(JSON.stringify(g));
  p.nodes = (p.nodes || []).map((n) => { const st = { ...(n.style || {}) }; delete st.accent; if (f.has(n.id)) Object.assign(st, FOCUS_STYLE); return { ...n, ...(labels[n.id] ? { label: labels[n.id] } : {}), style: st }; });
  p.edges = [...(p.edges || []), ...edges.map((e, i) => ({ id: e.id || `chg-${i + 1}`, ...e, style: { ...(e.style || {}), stroke: FOCUS_STYLE.stroke, strokeWidth: 3 } }))];
  return p;
}
export function loadDiagrams(dir, root) {
  const file = join(dir, 'diagrams.json'); const out = { items: [], errors: [], want: [] };
  const ids = new Set(); const srcs = new Set(); const names = new Set(); const topics = new Map();
  for (const b of BUILTIN_DIAGRAMS) { const f = join(ROOM, `${b.name}.json`); if (!existsSync(f)) continue; ids.add(b.id); names.add(`${b.class}／共通／${b.title}`); for (const t of b.covers) topics.set(`${b.class}／共通／${t}`, b.id); out.items.push({ id: b.id, class: b.class, scope: '共通', title: b.title, src: f, url: '', name: b.name, builtin: true, covers: b.covers }); }
  if (!existsSync(file)) return out;
  let d; try { d = JSON.parse(readFileSync(file, 'utf8')); } catch { out.errors.push('diagrams.json: JSON として読めない'); return out; }
  out.want = (isList(d && d.want) ? d.want : []).filter((w) => w && w.title);
  for (const x of isList(d && d.diagrams) ? d.diagrams : []) {
    const id = String((x && x.id) || '');
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) { out.errors.push(`diagrams.json: id「${id}」は小文字の英数字・-・_ で書く`); continue; }
    if (ids.has(id)) { out.errors.push(`diagrams.json: id「${id}」が 2 つある${BUILTIN_DIAGRAMS.some((b) => b.id === id) ? '（道具に付いてくる図。台帳には書かない）' : ''}`); continue; }
    ids.add(id);
    if (!DIAGRAM_CLASSES.includes(x.class)) out.errors.push(`diagrams.json: ${id} の class は ${DIAGRAM_CLASSES.join('・')} のどれか`);
    if (!x.scope || !x.title || !x.src) out.errors.push(`diagrams.json: ${id} に scope・title・src が要る`);
    if (x.src && srcs.has(x.src)) out.errors.push(`diagrams.json: ${id} の図（${x.src}）は別の id でも登録されている`);
    srcs.add(x.src);
    const name = `${x.class}／${x.scope}／${x.title}`;
    if (names.has(name)) out.errors.push(`diagrams.json: 「${name}」が 2 枚ある`);
    names.add(name);
    for (const t of isList(x.covers) ? x.covers : []) { const k = `${x.class}／${x.scope}／${t}`; if (topics.has(k)) out.errors.push(`diagrams.json: 話題「${t}」を ${topics.get(k)} と ${id} の 2 枚が持っている（どちらか 1 枚に）`); else topics.set(k, id); }
    if (root && x.src && !existsSync(join(root, x.src))) out.errors.push(`diagrams.json: ${id} の図 ${x.src} が無い`);
    out.items.push({ id, class: x.class, scope: String(x.scope || ''), title: String(x.title || ''), src: String(x.src || ''), url: String(x.url || ''), covers: isList(x.covers) ? x.covers.map(String) : [] });
  }
  return out;
}
export function loadDelegation(dir, claudeMd) {
  const file = join(dir, 'delegation.json'); const out = { items: [], errors: [] };
  if (!existsSync(file)) return out;
  let d; try { d = JSON.parse(readFileSync(file, 'utf8')); } catch { out.errors.push('delegation.json: JSON として読めない'); return out; }
  const ids = new Set();
  for (const x of isList(d && d.items) ? d.items : []) {
    const at = `delegation.json: ${x && x.id || '?'}`;
    if (!x || !/^[a-z0-9-]{1,40}$/.test(String(x.id || ''))) { out.errors.push(`${at}: id は英小文字・数字・-`); continue; }
    if (ids.has(x.id)) { out.errors.push(`${at}: id が重なっている`); continue; }
    ids.add(x.id);
    const miss = ['what', 'who', 'since', 'by', 'check', 'stop'].filter((k) => !String(x[k] || '').trim());
    if (miss.length) { out.errors.push(`${at}: ${miss.join('・')} が無い`); continue; }
    if (!DELEGATION_KINDS[x.kind]) { out.errors.push(`${at}: kind は ${Object.keys(DELEGATION_KINDS).join('・')}`); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x.since))) { out.errors.push(`${at}: since は YYYY-MM-DD`); continue; }
    if (x.paths !== undefined && (!isList(x.paths) || x.paths.some((g) => typeof g !== 'string' || g.includes('..')))) { out.errors.push(`${at}: paths は相対パスの glob の一覧`); continue; }
    if (claudeMd !== undefined && x.rule && !new RegExp(`^#{2,4} ${String(x.rule).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').test(claudeMd)) { out.errors.push(`${at}: CLAUDE.md に見出し「${x.rule}」が無い`); continue; }
    out.items.push({ ...x, paths: x.paths || [] });
  }
  return out;
}
// 任せたことを使った回数（30 日）: main のコミットのうち、変えたファイルが全部 paths に入るもの
export function delegationUse(dir, items, since = '30 days ago') {
  const out = {};
  const ps = items.filter((x) => x.paths.length); if (!ps.length) return out;
  try {
    const log = execFileSync('git', ['log', `--since=${since}`, '--format=%x01', '--name-only'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    for (const chunk of log.split('\x01').slice(1)) {
      const files = chunk.split('\n').map((x) => x.trim()).filter(Boolean); if (!files.length) continue;
      for (const x of ps) if (files.every((f) => hit(x.paths, f))) { out[x.id] = (out[x.id] || 0) + 1; break; }
    }
  } catch { /* git が無い */ }
  return out;
}
// 聞きすぎ（表の範囲内なのに人に聞いた）: 条件の採点の lead で、人へ にしたが 自分で にすべきだった件
export function overAsks(data) { return (data || []).flatMap((d) => ((d.grades && d.grades.lead) || []).filter((x) => x.did === '人へ' && x.should === '自分で').map((x) => ({ ...x, theme: d.theme }))); }

export function loadRegistry(dir) {
  const file = join(dir, 'registry.json'); const out = { projects: [], errors: [] };
  if (!existsSync(file)) return out;
  let r; try { r = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { out.errors.push('registry.json: JSON として読めない'); return out; }
  if (!r || !isList(r.projects)) { out.errors.push('registry.json: projects（一覧）が無い'); return out; }
  for (const pr of r.projects) {
    if (!pr || !/^[\w.-]+$/.test(String(pr.id || ''))) { out.errors.push('registry.json: プロジェクトの id は英数字と . _ -'); continue; }
    const threads = [];
    for (const t of isList(pr.threads) ? pr.threads : []) {
      if (!t || !String(t.role || '').trim()) { out.errors.push(`registry.json: ${pr.id} のスレッドに role（役割の名前）が無い`); continue; }
      if (t.kind !== undefined && !['role', 'case'].includes(t.kind)) { out.errors.push(`registry.json: ${pr.id} の ${t.role} の kind は role か case`); continue; }
      if (t.code !== undefined && !CODE.test(String(t.code))) { out.errors.push(`registry.json: ${pr.id} の ${t.role} の code は英数字と -（12 字まで）`); continue; }
      const re = lintRules(t.rules, `registry.json: ${pr.id} の ${t.role} の rules`);
      if (re.length) { out.errors.push(...re); continue; }
      threads.push({ role: String(t.role), ...(t.label ? { label: String(t.label) } : {}), ...(isList(t.aliases) ? { aliases: t.aliases.map(String) } : {}), code: t.code ? String(t.code) : '', kind: t.kind === 'case' ? 'case' : 'role', url: t.url ? String(t.url) : '', ...(t.scheduled ? { scheduled: String(t.scheduled) } : {}), cases: (isList(t.cases) ? t.cases : []).map(String), ...(t.rules ? { rules: { merge_without_asking: (t.rules.merge_without_asking || []).map(String), always_ask: (t.rules.always_ask || []).map(String), enabled: t.rules.enabled !== false, ...(t.rules.token_mode ? { token_mode: String(t.rules.token_mode) } : {}) } } : {}), ...(t.session ? { session: String(t.session) } : {}) });
    }
    if (pr.code !== undefined && !CODE.test(String(pr.code))) { out.errors.push(`registry.json: ${pr.id} の code は英数字と -（12 字まで）`); continue; }
    threads.sort(byCode);
    if (pr.bell !== undefined && !(Number.isInteger(pr.bell) && pr.bell > 0)) { out.errors.push(`registry.json: ${pr.id} の bell は呼び鈴の PR 番号（整数）`); continue; }
    // pr.wake は古い registry の名残（番人の退役 2026-12-06）。あっても読まない・エラーにしない
    out.projects.push({ id: String(pr.id), code: pr.code ? String(pr.code) : '', name: String(pr.name || pr.id), ...(pr.label ? { label: String(pr.label) } : {}), threads, ...(pr.bell ? { bell: pr.bell } : {}) });
  }
  out.projects.sort(byCode);
  return out;
}

// スレッドのステータス: <dir>/threads/<id>.json = { role, updated: "YYYY-MM-DD", now, next?, waiting? }
// 各スレッドが自分の 1 件だけを書き、統括とダッシュボードが読む。書けるキーはこの 5 つだけ（どれも 1 行の文字）
const THREAD_KEYS = ['role', 'updated', 'now', 'next', 'waiting', 'live', 'answered', 'answers', 'url', 'scheduled', 'session', 'session_name', 'live_at', 'live_info', 'qa', 'clear_at'];
// 定期待ちのスレッド（2026-11-30 P4 の依頼 scheduled-thread-names）: 定期実行の続くスレッド。止まっていても人を待っていない。
// 印は registry かステータスの scheduled（いつ起きるかの 1 行。例「7:40・18:40 JST」）か、題名の頭の「[Scheduled]」「【定期実行】」
export const SCHED_MARK = /^\s*(?:\[Scheduled\]|【定期実行】)/i;
export const isScheduled = (t, st) => !!(t?.scheduled || st?.scheduled || namesOf(t || {}).some((n) => SCHED_MARK.test(n)) || SCHED_MARK.test(String(st?.role || '')));
export function lintThread(t, at = 'thread') {
  const e = []; const line = (x) => typeof x === 'string' && x.trim() && !/[\r\n]/.test(x) && x.length <= 200;
  if (!t || typeof t !== 'object' || isList(t)) return [`${at}: { role, updated, now } の形で書く`];
  for (const k of Object.keys(t)) if (!THREAD_KEYS.includes(k)) e.push(`${at}: 書けるのは ${THREAD_KEYS.join('・')} だけ（${k} は不可${k === 'card' ? '。card はダッシュボードのカード（approvals/<id>.json）に書く項目。ステータスの人待ちは waiting に「…（カード <id>）」と書く' : k === 'cards' ? '。人待ちは waiting にカードの id を書く' : ''}）`);
  if (!line(t.role)) e.push(`${at}: role（役割の名前）が無い`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(t.updated || ''))) e.push(`${at}: updated は YYYY-MM-DD`);
  if (!line(t.now)) e.push(`${at}: now（いましていること）を 1 行（200 字まで）で書く`);
  for (const k of ['next', 'waiting', 'scheduled']) if (t[k] !== undefined && t[k] !== '' && !line(t[k])) e.push(`${at}: ${k} は 1 行（200 字まで）の文字（無いときは空か書かない）`);
  // live（任意・統括だけが書く）: 自分のプロジェクトのスレッド一覧の状態を写す。{ "<スレッドの URL に含まれる id>": "working" など }
  if (t.live !== undefined) {
    if (!t.live || typeof t.live !== 'object' || isList(t.live) || Object.keys(t.live).length > 100) e.push(`${at}: live は { "スレッドの id": "状態" } の形で 100 件まで`);
    else for (const [k, x] of Object.entries(t.live)) if (!/^[\w-]{6,}$/.test(k) || !LIVE_STATES.includes(x)) e.push(`${at}: live の ${k} は ${LIVE_STATES.join('・')} のどれか`);
  }
  // live_at・live_info（任意・2026-12-07 human_turn）: 写した時刻（ISO）と、スレッドごとの題名・最後に動いた時刻・止まりの印。auto.mjs live-put が書く
  if (t.live_at !== undefined && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(t.live_at))) e.push(`${at}: live_at は ISO の時刻（YYYY-MM-DDTHH:MM…）`);
  // clear_at（任意・2026-12-08）: 「この時刻に人を何も待っていない」とスレッド自身が書く ISO の時刻。一覧の入力待ちが、これより前の動きなら信じない
  if (t.clear_at !== undefined && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(t.clear_at))) e.push(`${at}: clear_at は ISO の時刻（YYYY-MM-DDTHH:MM…Z）`);
  if (t.live_info !== undefined) {
    if (!t.live_info || typeof t.live_info !== 'object' || isList(t.live_info) || Object.keys(t.live_info).length > 100) e.push(`${at}: live_info は { "スレッドの id": { title, at, stalled } } の形で 100 件まで`);
    else for (const [k, x] of Object.entries(t.live_info)) if (!/^[\w-]{6,}$/.test(k) || !x || typeof x !== 'object' || (x.title !== undefined && (typeof x.title !== 'string' || x.title.length > 200 || /[\r\n]/.test(x.title))) || (x.stalled !== undefined && typeof x.stalled !== 'boolean') || (x.need !== undefined && (typeof x.need !== 'string' || x.need.length > 200 || /[\r\n]/.test(x.need))) || (x.url !== undefined && !/^https:\/\/claude\.ai\/code\/[\w?=&/-]+$/.test(String(x.url)))) e.push(`${at}: live_info の ${k} は { title（1 行）, at, stalled（true/false）, need（何を押すか・1 行）, url（スレッドを開く claude.ai の URL） }`);
  }
  // answered（任意）: スレッドのカードや文字で人がもう答えたダッシュボードのカードの id。ダッシュボードはそのカードを「答え済み」に畳む（カードのファイルは書き換えない）
  // url（任意）: そのスレッドを開く URL。registry に無いスレッドも、このファイルだけで PROJECTS に出る（withCases）
  if (t.url !== undefined && !/^https:\/\/[^\s"<>]{1,300}$/.test(String(t.url))) e.push(`${at}: url は https で始まる 1 行`);
  // session（任意）: このスレッド自身のセッション id（get_session で分かる）。トークンの集計が、セッションの実測をスレッドへ結び付けるために読む
  if (t.session !== undefined && !/^[\w-]{8,80}$/.test(String(t.session))) e.push(`${at}: session はセッションの id（英数字と _ -）`);
  if (t.answered !== undefined && (!isList(t.answered) || t.answered.length > 100 || t.answered.some((x) => typeof x !== 'string' || !/^[\w.-]{1,80}$/.test(x)))) e.push(`${at}: answered はカードの id の一覧（100 件まで）`);
  // answers（任意）: チャットのカードで人が選んだ答え { "ダッシュボードのカードの id": "選んだ選択肢" }。ダッシュボードはそのカードを「チャットで答えた（…）」に畳む
  if (t.answers !== undefined && (!t.answers || typeof t.answers !== 'object' || isList(t.answers) || Object.keys(t.answers).length > 100 || Object.entries(t.answers).some(([k, v]) => !/^[\w.-]{1,80}$/.test(k) || typeof v !== 'string' || !v.trim() || v.length > 200 || /[\r\n]/.test(v)))) e.push(`${at}: answers は { "カードの id": "選んだ答え（1 行）" }（100 件まで）`);
  // qa（任意・2026-12-07 計画シート ar_explain_20261207）: ダッシュボードの「質問する」への答え { "行の鍵（カードの id・pr-<番号>・thread-<…>・case-<…>）": "答え（平易な日本語・400 字まで）" }。その行の下に出る
  if (t.qa !== undefined && (!t.qa || typeof t.qa !== 'object' || isList(t.qa) || Object.keys(t.qa).length > 100 || Object.entries(t.qa).some(([k, v]) => !QKEY.test(k) || typeof v !== 'string' || !v.trim() || v.length > 400))) e.push(`${at}: qa は { "行の鍵": "答え（400 字まで）" }（100 件まで）`);
  return e;
}
const stampIso = (x) => { const v = String(x || ''); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? `${v}:00Z` : v; };
// スレッドがいま動いているか（任意）。<dir>/live.json = { "at": "YYYY-MM-DDTHH:MM", "threads": { "<スレッドの URL に含まれる id>": "working" | "blocked" | "review_ready" | "done"（待機中） | "resolved"（完了） | "stopped" | "failed" } }
// 統括などが自分のプロジェクトの一覧から書き写す。読めないものは無視する（表示は更新日の印に戻る）
export const LIVE_STATES = ['working', 'blocked', 'review_ready', 'done', 'resolved', 'stopped', 'failed'];
// 他のプロジェクトの統括は、自分のステータスファイルの live に同じ形で書く（ステータスだけの PR で届く）。両方あれば足し合わせる
export function loadLive(dir, th) {
  const threads = {}; let at = ''; const ats = {}; const info = {}; const src = {}; const stamps = {}; // info: 題名など（live_info）・src: どのステータスから写したか・stamps: ステータスごとの写した時刻（live_at） // ats: 鍵ごとに、その状態を書き写した日（新しい方が勝つ。古い入力待ちを信じ続けないため 2026-11-30）
  const f = join(dir, 'live.json');
  if (existsSync(f)) {
    let v = null; try { v = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { v = null; }
    for (const [k, x] of Object.entries((v && v.threads) || {})) if (/^[\w-]{6,}$/.test(k) && LIVE_STATES.includes(x)) threads[k] = x;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(v?.at || ''))) at = v.at;
    for (const k of Object.keys(threads)) ats[k] = at.slice(0, 10);
  }
  const full = {}; // 鍵ごとに、写した時刻（live_at、無ければ更新日）。同じ日の写しは時刻の新しい方が勝つ（2026-12-09: 統括経由の許可待ちの印と hub 当番の毎時の写しが同じ日に並ぶ）
  for (const t of th?.list || []) {
    if (t.live_at) stamps[t.id] = String(t.live_at);
    for (const [k, x] of Object.entries(t.live || {})) {
      const d = String(t.updated || '').slice(0, 10); const f = String(t.live_at || d);
      if (ats[k] && d && d < ats[k]) continue; // より新しい写しがある
      if (full[k] && f < full[k]) continue; full[k] = f;
      threads[k] = x; ats[k] = d || ats[k] || ''; src[k] = t.id;
      if (t.live_info?.[k]) info[k] = t.live_info[k]; else delete info[k];
    }
  }
  // hub 当番の写し（hub-live）が始まった環境では、統括が手で写した古い入力待ちを信じない（2026-12-09: 統括はコマンドを動かせず写しが止まり、
  //   12/8 の入力待ち 2 件が System Issues に残り続けた）。許可待ちの印（<p>-wait）と hub 当番の写しはそのまま
  const hubAt = Date.parse(stampIso(stamps[LIVE_FILE]));
  if (hubAt) for (const k of Object.keys(threads)) { if (threads[k] !== 'blocked' || !src[k] || src[k] === LIVE_FILE || /-wait$/.test(src[k])) continue; const a = Date.parse(stampIso(full[k])); if (a && hubAt - a > LIVE_STALE_HOURS * 3600000) { delete threads[k]; delete info[k]; delete ats[k]; delete src[k]; } }
  return { at, threads, ats, info, src, stamps };
}
// 長い・複数行の now／next／waiting は、読むときは 1 行 200 字に畳んで載せる（2026-12-09: 朝の点検のステータスが 276 字で丸ごと落ち、
//   「宣言した役が一度も動いていない」と出た。書く側の検査（auto.mjs threads・strict）は今までどおり止める）
export const foldLine = (x) => { const v = String(x).replace(/\s*[\r\n]+\s*/g, ' ').trim(); return v.length > 200 ? `${v.slice(0, 199)}…` : v; };
// ステータスの PR を通す前に session を確かめる（2026-12-12: session の無い・cmsg を書いたステータスが毎日新しく入り、そのたびに System Issues に出ていた。読み込みでは落とさず、auto.mjs threads（PR の検査）だけで止める）
// 運用の型（cloud / local）: 上げた・立ち上げたときの判定（ops/.templates.json の _kind）を先に使い、無ければ今の状態から決める（2026-12-22 別 PC の報告:
//   検査が写しのファイルの有無で型を決め、ローカル型でも全ステータスに session を求めていた）
// 道具の中身の印（bin/*.mjs と templates/room の更新を見る）。手元のサーバーが上がったかどうかを知るため
export const SERVE_CODE_MS = 60000;
export const TAZUNA_USE_SKILLS = ['tazuna-docs', 'tazuna-diagram', 'tazuna-explain', 'tazuna-gate'];
export function toolCode() { const h = createHash('sha256'); for (const d of [join(SKILL_DIR, 'bin')]) { let fs = []; try { fs = readdirSync(d).filter((x) => x.endsWith('.mjs')).sort(); } catch { /* 無い */ } for (const f of fs) { try { h.update(f); h.update(readFileSync(join(d, f))); } catch { /* 読めない */ } } } return h.digest('hex').slice(0, 16); }
const gitRoot = (dir) => { try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
export function hubKind(dir) {
  try { const k = JSON.parse(readFileSync(join(dir, 'ops', '.templates.json'), 'utf8'))._kind; if (k === 'local' || k === 'cloud') return k; } catch { /* 記録なし */ }
  return ''; // 記録が無い（古い入れ方）: 呼び手が今までの読み方をする
}
export function threadSessionErrors(dir, kind = hubKind(dir)) {
  // クラウドのスレッドだけ（hub 当番の写しがある・または URL が claude.ai）。手元だけで動く型（ワークステーション）にはセッションが無いので求めない
  const sub = join(dir, 'threads'); if (!existsSync(sub)) return [];
  // ローカル型は session を求めない（アプリのセッションの id は local_…。書くならその形）。定期実行のスレッドは回ごとにセッションが変わるので求めない
  const cloudAll = kind === 'cloud' || (!kind && existsSync(join(sub, `${LIVE_FILE}.json`))); let regUrl = {};
  try { regUrl = Object.fromEntries(loadRegistry(dir).projects.flatMap((x) => x.threads).filter((t) => t.code && t.url).map((t) => [String(t.code).toLowerCase(), String(t.url)])); } catch { /* 登録が無い */ }
  return readdirSync(sub).filter((f) => f.endsWith('.json') && f !== `${LIVE_FILE}.json` && !/-wait\.json$/.test(f) /* 許可待ちの印（<p>-wait）は受け取り箱が書く写しで、セッションを持たない（2026-12-23 P4） */).flatMap((f) => {
    let t; try { t = JSON.parse(readFileSync(join(sub, f), 'utf8')); } catch { return []; }
    if (!t || typeof t !== 'object' || isList(t) || !t.role || String(t.updated || '') < '2026-12-09') return [];
    if (t.scheduled || SCHED_TITLE.test(String(t.role || '')) || /-wait\.json$/.test(f)) return [];
    if (kind === 'local') return /^cmsg_/.test(String(t.session || '')) ? [`threads/${f}: session にスレッドの id（cmsg_…）が入っている。アプリのセッションの id（local_…）を書く`] : [];
    if (!cloudAll && !/claude\.ai\//.test(String(t.url || regUrl[f.replace(/\.json$/, '').toLowerCase()] || ''))) return [];
    const s = String(t.session || '');
    if (!s) return [`threads/${f}: session が無い（get_session を引数なしで呼び、session_… の id を書く。無いと許可待ち・入力待ちがダッシュボードに出ない）`];
    if (/^cmsg_/.test(s)) return [`threads/${f}: session にスレッドの id（cmsg_…）が入っている。get_session の session_… を書く（スレッドの URL は url へ）`];
    return [];
  });
}
export function loadThreads(dir, { strict = false } = {}) {
  const sub = join(dir, 'threads'); const out = { list: [], errors: [], long: [] };
  if (!existsSync(sub)) return out;
  for (const f of readdirSync(sub).filter((x) => x.endsWith('.json')).sort()) {
    let t; try { t = JSON.parse(readFileSync(join(sub, f), 'utf8')); } catch (e) { out.errors.push(`threads/${f}: JSON として読めない`); continue; }
    if (!strict && t && typeof t === 'object' && !isList(t)) for (const k of ['now', 'next', 'waiting']) if (typeof t[k] === 'string' && t[k].trim() && (t[k].length > 200 || /[\r\n]/.test(t[k]))) { t[k] = foldLine(t[k]); out.long.push(`threads/${f}: ${k}`); }
    const e = lintThread(t, `threads/${f}`);
    if (!/^[A-Za-z0-9][\w.-]*\.json$/.test(f)) e.push(`threads/${f}: ファイル名は英数字と . _ -`);
    { const dup = out.list.find((x) => x.role === t?.role); const coded = (x) => /^p\d+-\d+$/i.test(x); // 番号の名前のファイル（p1-00・p2-00）どうしは番号で見分けられるので重ねてよい（2026-12-09 どの統括も「統括」）
      if (dup && !(coded(dup.id) && coded(f.replace(/\.json$/, '')))) e.push(`threads/${f}: role「${t.role}」のファイルが 2 つある（ファイル名を番号（例 p2-00.json）にするか、role にプロジェクトの番号を入れる（例「P2 lead」））`); }
    if (e.length) { out.errors.push(...e); continue; }
    out.list.push({ id: f.replace(/\.json$/, '').toLowerCase(), role: t.role, updated: t.updated, now: nowAnswered(t), next: t.next || '', waiting: t.waiting || '', live: t.live || {}, answered: t.answered || [], answers: t.answers || {}, url: t.url || '', ...(t.scheduled ? { scheduled: t.scheduled } : {}), ...(t.session ? { session: String(t.session) } : {}), ...(t.session_name ? { session_name: String(t.session_name) } : {}), ...(t.live_at ? { live_at: String(t.live_at) } : {}), ...(t.live_info ? { live_info: t.live_info } : {}), ...(t.qa ? { qa: t.qa } : {}), ...(t.clear_at ? { clear_at: String(t.clear_at) } : {}) });
  }
  return out;
}

// ---- Action Required に出すもの（表示だけ。カードのファイルは書き換えない。カードを決まったにするのは人のボタンだけ）----
// カードを畳む: id が test- で始まる試しのカード・pr がマージ済みのカード・人が答えた印のあるカード。数には入れない（日数では畳まない）
// STALE_DAYS: これより長く待っているカードは畳まずに目立たせ、System Issues で担当に片づけ（answered を書く）を促す
//   マージ済みの PR は、案件の status.json の merges と、任意の一覧（--merged <file> か <dir>/merged.json。PR 番号の JSON 一覧）から取る
export const STALE_DAYS = 7;
// 答え済みのカードを Answered に出しておく日数（それより前は画面から外す・ファイルはそのまま）
export const ANSWERED_DAYS = 7;
export const PROGRESS_SINCE_DAYS = 14; // 「進行中」の行は、カードを出した日からこの日数で外す（答えた日が書き直しで新しくなっても残り続けない）
// この日以降に出したカードだけ「チャットに出ていない」を数える（決まりを入れた日。それより前のカードは card を書く決まりが無かった）
export const NOCHAT_SINCE = '2026-12-06';
//   answered: 人がもう答えた印（見回りの記録 patrol.json から answeredOf で作る）。ボタンを押したカード・回答を送った計画シートのカードは
//   「答え済み（反映待ち）」として畳む。カードを decided にするのは CI だけなので、ファイルはそのまま
// 予告の時刻を日本時間の「M/D HH:MM」で出す
export function noticeAt(t) { const d = new Date(Date.parse(t) + 9 * 3600e3); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; }
export function foldApprovals(waiting, today, merged, answered, now = Date.now(), openAll = null) {
  const done = new Set([...(merged || [])].map(Number));
  // 開いている PR の全部が取れた回は、そこに無い PR（マージ・閉じた）のカードも畳む。浅い clone では古いマージが git の履歴に無い（2026-12-25: 12/7 にマージ済みの 7 件が Action Required に残った）
  const shut = (n) => openAll instanceof Set && openAll.size < 100 && !openAll.has(Number(n)); const active = []; const stale = [];
  const ans = answered || { cards: {}, sheets: {} };
  const after = (t, a) => t && (!a.since || String(t).slice(0, 10) >= String(a.since).slice(0, 10));
  // シートの名前: カードの sheet（URL）から。無ければ id が「<名前>-sheet」なら、答えのあるシートのうち「<名前>_」で始まるもの（例: tazuna_setup-sheet → tazuna_setup_20261127）
  const sheetOf = (a) => (/([^/]+)\.html(?:[?#].*)?$/.exec(String(a.sheet || '')) || [])[1] || (/^(.+)-sheet$/.exec(String(a.id)) ? Object.keys(ans.sheets || {}).filter((k) => k.startsWith(`${/^(.+)-sheet$/.exec(String(a.id))[1]}_`)).sort().pop() || '' : '');
  // 畳むのは人が答えた確かな印（ボタンの記録・ステータスの answered/answers・計画シートの回答）か、PR のマージ・試し・予告切れだけ（2026-12-06 P4 の依頼）。
  //   以前は「同じスレッドの後のカード」「ステータスの waiting が別のカードを名指し」「STALE_DAYS 日たった」でも畳み、待っているカード p4-c14-vol が 3 日埋もれた。
  //   古いカードは畳まずに age（待った日数）を付けて出す。答え済みなら担当スレッドが answered を書く（System Issues の oldcard で催促）
  // 出し直し（<id>-02・<id>2 など）が待っている・答え済みなら、古い方は畳む（2026-12-17: 古い版と -02 の両方が Action Required に数えられ、秘書が 10 件と読んだ）
  const ids = [...(waiting || []).map((x) => String(x.id)), ...Object.keys(ans.cards || {})];
  const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reissuedBy = (id) => ids.find((x) => x !== id && new RegExp(`^${esc(id)}${/\d$/.test(id) ? '-' : '-?'}\\d{1,2}$`).test(x)) || ''; // 数字で終わる id（PR 番号）は「-」付きだけ（…-778 と …-7780 を取り違えない）
  for (const a of waiting || []) {
    const re2 = reissuedBy(a.id); if (re2) { stale.push({ ...a, why: `出し直し済み（${re2}）` }); continue; }
    const age = today && a.since ? Math.round((dayOf(today) - dayOf(a.since)) / 864e5) : 0;
    const why = /^test-/.test(String(a.id)) ? '試しのカード' : a.notice_until && Date.parse(a.notice_until) <= now ? '予告の時刻を過ぎた（止められなかったので進めた）' : a.pr && done.has(Number(a.pr)) ? `#${a.pr} はマージ済み` : a.pr && shut(a.pr) ? `#${a.pr} はもう開いていない（マージ・閉じた）` : after(ans.cards[a.id], a) && ans.chat?.[a.id] ? `チャットで答えた（${ans.chat[a.id]}）` : after(ans.cards[a.id], a) && ans.inChat?.[a.id] ? 'チャットで答えた' : after(ans.cards[a.id], a) ? '答え済み（反映待ち）' : sheetOf(a) && after(ans.sheets[sheetOf(a)], a) ? '計画シートで答え済み' : '';
    if (why) stale.push({ ...a, why }); else active.push({ ...a, age });
  }
  return { active, stale };
}
// 見回りの記録から「人がもう答えた」印を作る: { cards: { カードの id: 押した時刻 }, sheets: { シート名: 送った時刻 } }
//   threads（任意・loadThreads の list）: ステータスの answered にあるカードは、そのステータスの日付で答え済み
export function answeredOf(patrol, threads) {
  const cards = {}; const sheets = {}; const current = []; const chat = {}; const inChat = {}; const recs = {};
  for (const t of threads || []) for (const id of [...(t.answered || []), ...Object.keys(t.answers || {})]) cards[id] = cards[id] > t.updated ? cards[id] : t.updated;
  for (const t of threads || []) for (const [id, v] of Object.entries(t.answers || {})) chat[id] = v;
  // スレッドのステータスに書いたカードはチャットで答えたもの（ボタンの記録だけのカードは「反映待ち」のまま）
  for (const t of threads || []) for (const id of [...(t.answered || []), ...Object.keys(t.answers || {})]) inChat[id] = inChat[id] > t.updated ? inChat[id] : (t.updated || true);
  for (const t of threads || []) if (t.waiting) current.push({ waiting: String(t.waiting), updated: t.updated });
  for (const r of patrol?.records || []) {
    const at = r.at || recordAt(r.path); const id = recordCard(r.path);
    const p = norm(String(r.path || '')).split('/');
    if (id) { cards[id] = cards[id] > at ? cards[id] : at; if (!recs[id] || recs[id].at < at) recs[id] = { at, seen: r.seen || '', handed: r.handed || '' }; }
    else if (p.length >= 2) { const k = p[p.length - 2]; sheets[k] = sheets[k] > at ? sheets[k] : at; }
  }
  return { cards, sheets, current, chat, inChat, recs };
}
// カードの状態の印（2026-12-06 計画シート card_status_20261206: 記号だけ・配信ごとに更新）
//   chat: チャットにもカード（card）が出ているか。by: 誰が答えたか（chat＝スレッドのステータス・board＝ダッシュボードのボタン）
//   steps: 押した答えの進み（送った → hub が受けた → 担当へ渡した → スレッドが受けた → 決まった）。チャットで答えた件は（答えた → 決まった）
// 答えの文が「これで終わり」（マージしない・閉じる・取り下げ・見送り）か。マージを選んだ答えは PR のマージまで待つ
export const answerEnds = (v) => typeof v === 'string' && /せず|しない|閉じ|取り下げ|見送|やめ|不要|close|withdraw/i.test(v);
export function cardSignal(a, ans, merged) {
  const x = ans || {}; const id = a.id; const rec = (x.recs || {})[id]; const chatAt = (x.inChat || {})[id];
  const done = a.state === 'decided' || !!a.decided_at || (a.pr && (merged || new Set()).has(Number(a.pr))); // 決まった一覧（loadApprovals の decided）は state を持たないので decided_at で見る
  const t = (v) => (typeof v === 'string' ? v : '');
  if (rec) return { chat: !!a.card, by: 'board', steps: [['送った', rec.at], ['hub が受けた', rec.seen], ['担当へ渡した', rec.handed], ['スレッドが受けた', t(chatAt) || (chatAt ? '済み' : '')], ['決まった', done ? (a.decided_at || '済み') : '']] };
  //   PR のカードでも、答えが「閉じる・取り下げ・マージしない」なら、その答えで決まり（マージを待たない）。以前はマージだけを決まったと数え、閉じた PR のカードが「進行中」に残り続けた（2026-12-08 QA）
  if (chatAt) return { chat: !!a.card, by: 'chat', steps: [['チャットで答えた', t(chatAt) || '済み'], ['決まった', done || !a.pr || answerEnds((x.chat || {})[id]) ? '済み' : '']] };
  return { chat: !!a.card, by: '', steps: done ? [['決まった', '済み']] : [] };
}
// 工程の丸（2026-12-06 ユーザー指示: 説明文をやめ ①-②-③… と工程名だけ・済んだ工程まで ❶ のように塗る）
//   どの答え方でも同じ 5 段に並べる。チャット（スレッドのカード）で答えた件は ② ③ が要らないので薄く飛ばし、塗りの色を変えて「チャットで承認」の印を付ける
export const CARD_TRACK = ['答えた', 'hub が受けた', '担当へ渡した', 'スレッドが受けた', '決まった'];
export function cardTrack(sg, why = '') {
  const S = sg || { steps: [] }; const st = S.steps || [];
  // ⑤ 決まった まで済んだら ④ スレッドが受けた も済みとして塗る（スレッドがステータスに answered を書き忘れても、決まった件は受け取り済みとみなす。2026-12-07 ユーザー「④ が飛ばされているのはどういう意味？」）
  if (S.by === 'board') { const fin = (st[4] || [])[1] || ''; return CARD_TRACK.map((l, i) => [i ? l : '答えた（ダッシュボード）', (st[i] || [])[1] || (i === 3 && fin ? '済み' : ''), '']); }
  if (S.by === 'chat') { const at = (st[0] || [])[1] || '済み'; const fin = (st[1] || [])[1] || ''; return [['答えた（チャット）', at, ''], [CARD_TRACK[1], '', 'skip'], [CARD_TRACK[2], '', 'skip'], [CARD_TRACK[3], at, ''], [CARD_TRACK[4], fin, '']]; }
  if (S.confirm && !st.length && !why) return CARD_TRACK.map((l, i) => (i ? [l, '', ''] : ['答えた（回答済を押した・担当が確認中）', S.confirm, '']));
  if (st.length || why) return CARD_TRACK.map((l, i) => (i === 4 ? [why || l, '済み', ''] : [l, '', 'skip']));
  return CARD_TRACK.map((l) => [l, '', '']);
}
// 丸は字（①❶）ではなく CSS の丸に数字を入れる（字だと塗りと白抜きで大きさが揃わない）。塗り = 済んだ工程
export function trackLegend() { // 畳んでおく（2026-12-19 人「スペースの無駄」）
  return `<details class="more track-fold"><summary>進み方の印（①〜⑤）</summary><div class="meta answer-here track-legend"><div class="tl-row">${CARD_TRACK.map((l, i) => `<span class="tl"><span class="dot">${i + 1}</span><span class="tl-l">${esc(l)}</span></span>`).join('')}</div><div class="tl-chat"><span class="chat ok">チャット</span> スレッドで承認</div></div></details>`;
}
// git の履歴からマージ済みの PR 番号を拾う（squash の題の末尾「(#1234)」と、マージコミットの「Merge pull request #1234」）。git が無ければ空
export function mergedFromGit(dir, prs = []) {
  const opt = { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
  let found = [];
  try {
    const log = execFileSync('git', ['log', '--format=%s', '-n', '5000'], opt);
    found = [...log.matchAll(/\(#(\d+)\)\s*$|^Merge pull request #(\d+)/gm)].map((m) => Number(m[1] || m[2]));
  } catch { return []; }
  // 浅い clone（受け取り箱・hub 当番の新しいセッション）は数時間分の履歴しか無く、マージ済みのカードを見落とす（2026-12-06 #3189・#3239 が人の番に残り、受け取り箱が人にマージを頼んだ）。
  // 浅いときだけ、カードの PR で見つからなかった分を GitHub に聞く（gh が無い・失敗したら今までどおり）
  const rest = [...new Set(prs.map(Number).filter((n) => n > 0 && !found.includes(n)))];
  if (!rest.length) return found;
  // 直近 5000 件より古いマージ（2026-12-23: 12/6〜7 にマージ済みの PR のカードが「長く待っているカード」に出続け、押した答えも渡せず 24 時間残った）は、履歴全体を 1 回で見る
  try { const all = new Set([...execFileSync('git', ['log', '--format=%s'], { ...opt, maxBuffer: 256 << 20 }).matchAll(/\(#(\d+)\)\s*$|^Merge pull request #(\d+)/gm)].map((m) => Number(m[1] || m[2]))); for (const n of rest) if (all.has(n)) found.push(n); } catch { /* 読めない */ }
  if (rest.every((n) => found.includes(n))) return found;
  try { if (execFileSync('git', ['rev-parse', '--is-shallow-repository'], opt).trim() !== 'true') return found; } catch { return found; }
  let slug = ''; try { slug = (execFileSync('git', ['remote', 'get-url', 'origin'], opt).match(/github\.com[:/]([^/]+\/[^/.\s]+?)(?:\.git)?\s*$/) || [])[1] || ''; } catch { /* origin が無い */ }
  if (!slug) return found;
  const want = new Set(rest); // 閉じた PR を新しい順に 100 件ずつ（5 ページまで）。1 件ずつ聞くと数十回になるため
  for (let page = 1; page <= 5 && want.size; page++) {
    let rows = []; try { rows = JSON.parse(execFileSync('gh', ['api', `repos/${slug}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`, '--jq', '[.[] | select(.merged_at != null) | .number]'], { ...opt, timeout: 20000 }) || '[]'); } catch { break; } // gh が無い・読めない
    rows.forEach((n) => { if (want.delete(n)) found.push(n); });
  }
  return found;
}
// 計画シートの回答の状態 { シート名: '反映済み' | '回答済み' }（無ければ未回答）。書き忘れに頼らず、置き場から機械で拾う:
//   ・回答の置き場（review-replies ブランチの <replies>/<シート名>/）にファイルがある → 回答済み
//   ・見回りの記録（answered.sheets）にある → 回答済み
//   ・一覧（<index>）でその行が「反映済み」→ 反映済み
//   置き場所は room.json の sheet_places（{ replies, index }。リポジトリの root から）。無ければ確認ゲート（tazuna-gate）の既定 docs/reviews/
export function sheetPlaces(dir) {
  let c = {}; try { c = JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')).sheet_places || {}; } catch { /* 無い */ }
  const replies = String(c.replies || 'docs/reviews/replies/').replace(/\/*$/, '/');
  return { replies, index: String(c.index || 'docs/reviews/index.html') };
}
const repliesRe = (replies) => new RegExp('^' + replies.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^/]+)/[^/]+$');
export const sheetName = (href) => (/([^/?#]+)\.html(?:[?#].*)?$/.exec(String(href || '')) || [])[1] || '';
// 受け口（review-replies）にある計画シートの回答: { シート名: 最後に送った時刻 }。見回りの記録が遅れても、答えたシートのカードを畳めるように
// origin/<名> が無ければ、そのブランチだけ取ってくる。1 本のブランチだけを clone した場所では `git fetch origin <名>` が origin/<名> を作らず、
//   受け口が「0 件」に見えて答えが拾えなかった（2026-11-23）。取れなければ false
// 取り込み（git fetch）を止まらせない: 新しいコンテナで本線以外のブランチ（受け口 review-replies など）を初めて取ると、
//   履歴ごと 2GB 超のパックが来て index-pack が 10 分以上止まり、受け取り箱が何もせずに終わった（2026-12-08 に 2 回）。
//   まだ手元に無いブランチは中身（blob）抜きで取り（数 MB・要るファイルは読むときに取れる）、どの取り込みも時間で打ち切って 1 回やり直す。
//   返すのは [{ ref, ok, how, sec }]。run は試し用の差し替え（(args, timeoutMs) => void。失敗は throw）
export const SYNC_TIMEOUT_S = 90;
export function syncRefs(dir, refs = ['main', 'review-replies'], { run, timeoutS = SYNC_TIMEOUT_S, has } = {}) {
  const g = run || ((args, ms) => execFileSync('git', args, { cwd: dir, stdio: 'ignore', timeout: ms }));
  const have = has || ((r) => { try { execFileSync('git', ['rev-parse', '-q', '--verify', `origin/${r}^{commit}`], { cwd: dir, stdio: 'ignore' }); return true; } catch { return false; } });
  const out = [];
  for (const r of refs) {
    const spec = `+refs/heads/${r}:refs/remotes/origin/${r}`; const t0 = Date.now();
    const light = ['fetch', '-q', '--filter=blob:none', 'origin', spec]; const full = ['fetch', '-q', 'origin', spec];
    const tries = have(r) ? [['full', full], ['light', light]] : [['light', light], ['light', light]];
    let ok = false; let how = '';
    for (const [name, args] of tries) { try { g(args, timeoutS * 1000); ok = true; how = name; break; } catch { /* 次の取り方 */ } }
    if (how === 'light') { try { g(['config', '--unset', 'remote.origin.partialclonefilter'], 5000); } catch { /* 無い */ } } // 次からの本線は今までどおり全部取る
    out.push({ ref: r, ok, how, sec: Math.round((Date.now() - t0) / 1000) });
  }
  return out;
}
export function ensureRemoteRef(dir, ref) {
  const run = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try { run(['rev-parse', '-q', '--verify', `${ref}^{commit}`]); return true; } catch { /* 無い */ }
  const m = /^origin\/(.+)$/.exec(String(ref)); if (!m) return false;
  try { if (!syncRefs(dir, [m[1]])[0].ok) return false; run(['rev-parse', '-q', '--verify', `${ref}^{commit}`]); return true; } catch { return false; }
}
export function sheetRepliesFromGit(dir, ref = 'origin/review-replies', places = sheetPlaces(dir)) {
  const out = {}; const re = repliesRe(places.replies);
  ensureRemoteRef(dir, ref);
  try {
    const ls = execFileSync('git', ['ls-tree', '-r', '--full-tree', '--name-only', ref, '--', places.replies], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    for (const f of ls.split('\n')) {
      const m = re.exec(f.trim()); if (!m || m[1] === 'approvals') continue;
      const at = recordAt(f.trim()) || ''; if (!out[m[1]] || at > out[m[1]]) out[m[1]] = at || out[m[1]] || '0000';
    }
  } catch { /* 受け口が無い */ }
  return out;
}
export function sheetStates(dir, answered, places = sheetPlaces(dir)) {
  const out = {}; const re = repliesRe(places.replies);
  for (const k of Object.keys((answered && answered.sheets) || {})) out[k] = '回答済み';
  try {
    const run = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    const top = run(['rev-parse', '--show-toplevel']).trim();
    for (const ref of ['origin/review-replies', 'review-replies']) {
      let ls = ''; try { ls = run(['ls-tree', '-r', '--full-tree', '--name-only', ref, '--', places.replies]); } catch { continue; }
      for (const f of ls.split('\n')) { const m = re.exec(f.trim()); if (m && m[1] !== 'approvals') out[m[1]] = out[m[1]] || '回答済み'; }
      break;
    }
    const idx = join(top, places.index);
    if (existsSync(idx)) for (const m of readFileSync(idx, 'utf8').matchAll(/<a href="([^"]+)\.html">[\s\S]*?<span class="d">([^<]*)<\/span>/g)) if (/反映済み/.test(m[2])) out[m[1]] = '反映済み';
  } catch { /* git が無い */ }
  return out;
}
// 計画シートの一覧: 未回答を上に数で出し、答えたものは畳む
export function sheetBlock(xs, states, link) {
  if (!xs.length) return '';
  const st = (x) => (states || {})[sheetName(x.href)] || '';
  const open = xs.filter((x) => !st(x)); const done = xs.filter((x) => st(x));
  const row = (x) => `<div class="lk">${st(x) ? `<span class="meta">${esc(st(x))}</span>　` : '<b>未回答</b>　'}${link(x.label || x.href, x.href)}</div>`;
  const doneHtml = done.length ? `<details class="more"><summary>答えたもの ${done.length} 件</summary>${done.map(row).join('')}</details>` : '';
  if (!open.length) return `<details class="more"><summary>計画シート ${xs.length} 件（すべて回答済み）</summary>${done.map(row).join('')}</details>`;
  return `<details class="more" open><summary><b>計画シート 未回答 ${open.length} 件</b>（全 ${xs.length} 件）</summary>${open.map(row).join('')}${doneHtml}</details>`;
}

// git の履歴から「カードに答えて動いたらしい」手がかりを拾う（カードは畳まない。System Issues で担当に answered を書かせる手がかりだけ）。カードの since 以降に main に入ったコミットのうち:
//   ・説明文にカードの id があり、カード・ステータス・見回りの記録以外も変えたもの（答えを受けて出した PR。カードを出すコミットや「まだ待っている」と書くステータスは数えない）
//   ・役 brief のカード（承認条件を直すか）なら、その案件の brief.yaml を変えたもの
// 返すのは { カードの id: コミットの日付 }。git が無ければ空
export function answeredFromGit(dir, waiting) {
  const out = {};
  const ws = (waiting || []).filter((a) => a && a.id && a.since);
  if (!ws.length) return out;
  try {
    const run = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    const pre = run(['rev-parse', '--show-prefix']).trim();
    const since = ws.map((a) => String(a.since)).sort()[0];
    const log = run(['log', `--since=${since}T00:00:00`, '--format=%x01%cI%x02%B%x03', '--name-only']);
    for (const chunk of log.split('\x01').slice(1)) {
      const [date, rest] = chunk.split('\x02'); const [body, names] = (rest || '').split('\x03');
      const files = String(names || '').split('\n').map((x) => x.trim()).filter(Boolean);
      const day = Number.isNaN(Date.parse(date)) ? String(date).slice(0, 10) : new Date(Date.parse(date)).toISOString().slice(0, 10); // 日付は UTC でそろえる（端末の時間帯で日がずれない）
      for (const a of ws) {
        if (day < String(a.since).slice(0, 10)) continue;
        const own = files.length && files.every((x) => x.startsWith(`${pre}approvals/`) || x.startsWith(`${pre}threads/`) || x === `${pre}patrol.json` || x === `${pre}summary.md`); // カードを出す・ステータスを書くだけのコミットは数えない
        const named = !own && new RegExp(`(^|[^\\w-])${a.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w-]|$)`).test(String(body));
        const brief = a.case && a.role === 'brief' && files.includes(`${pre}${a.case}/brief.yaml`);
        if ((named || brief) && !(out[a.id] > day)) out[a.id] = day;
      }
    }
  } catch { /* git が無い */ }
  return out;
}
// 案件の status.json の merges にある PR 番号（data は roomData の結果）
const mergedOf = (data, extra) => [...(extra || []), ...(data || []).flatMap((d) => (d.recent || []).map((x) => x.pr).filter(Boolean))];
// スレッドのステータスの waiting から、カードの無い人待ちを拾う（足し忘れの受け皿）。カードが 1 枚でもそのスレッドを指していれば出さない
const NO_WAIT = /^(?:(?:なし|無し|ない|-|—|ー|none|n\/a)(?:[（(、。:：\s].*)?)?$/i; // 「なし（…）」のように後ろに説明が付いても無し
// ステータスの人待ちの賞味期限: 書き直しが THREAD_WAIT_DAYS 日より古い人待ちは Action Required に出さない（答えたのにスレッドが
// waiting を消し忘れたものが残り続けるため。2026-11-28）。代わりに System Issues の「ステータスの書き忘れ」に出し、統括が書き直させる
export const THREAD_WAIT_DAYS = 3;
export const LIVE_DAYS = 2; // スレッドの一覧の写し（live）を信じる日数
const waitOld = (st, today) => !!(today && st.updated && (dayOf(today) - dayOf(st.updated)) / 864e5 > THREAD_WAIT_DAYS);
// ---- 人にしか押せないのにダッシュボードにボタンが無いもの（2026-12-07 human_turn）----
// AI がマージしてよい種類だけの PR（カード・ステータス・mail・計画シートなど）。カードが無くても人を待っていない
//   hub: 置き場所（リポジトリの根からの相対。既定 tazuna/hub）。old: 使わなくなった置き場所（room.json の old_dirs）。そこだけを変える PR は古いので人待ちにしない
const reEsc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function autoPrFiles(hub = 'tazuna/hub', old = []) {
  const h = reEsc(String(hub).replace(/\/+$/, ''));
  return [new RegExp(`^${h}/(?:approvals|threads|e2e/runs)/[^/]+\\.json$`), new RegExp(`^${h}/mail/`), new RegExp(`^${h}/(?:patrol|token_mode|token_modes)\\.json$`), new RegExp(`^${h}/(?:summary|research)\\.md$`), /^outputs\/reviews\/interactive\/[^/]+$/, /^outputs\/research\/weekly\/[^/]+\.md$/, ...old.filter(Boolean).map((d) => new RegExp(`^${reEsc(String(d).replace(/\/+$/, ''))}/`))];
}
export const isAutoPr = (files, res = autoPrFiles()) => (files || []).length > 0 && files.every((f) => res.some((re) => re.test(f)));
// 開いている PR のうち、人のマージを待っているのにカードが無いもの。カード（待ち・決定どちらでも）がその PR を指していれば出さない
export function prsWithoutCard(prs, cards) {
  const has = new Set((cards || []).filter((a) => a && a.pr).map((a) => Number(a.pr)));
  return (prs || []).filter((r) => r && Number.isInteger(r.number) && !has.has(r.number));
}
export const EXPLAIN_PR_H = 3; // カードの無いマージ待ち PR を System Issues に出すまでの時間
export const PR_IDLE_MIN = 30; // 作っている途中の PR を拾わないよう、最後の更新から待つ分
// GitHub から開いている PR を読む（gh が無い・読めないときは空）。持ち主の・下書きでない・hold の無い・PR_IDLE_MIN 分動きの無い・AI がマージしてよい種類でないもの
// 出したスレッドのリンクが無い PR の担当を、変えたファイルから推定する（2026-12-07 ユーザー「まだその他で 2 件でる」）。
//   rules = room.json の pr_owners: [{ project: "P3", paths: [glob] }]。当たったファイルの数がいちばん多いプロジェクト（同じなら先に書いた方）。無ければ ''
export function prGuess(files, rules) {
  let best = ''; let n = 0; let strong = false;
  // 案件のフォルダ（case: true・条件ファイルの project から作った行）に当たる PR は、広い持ち場（tazuna/** など）より先にその案件のプロジェクト
  for (const r of isList(rules) ? rules : []) { const k = (files || []).filter((f) => hit(r.paths, f)).length; if (!k) continue; const st = !!r.case; if ((st && !strong) || (st === strong && k > n)) { n = k; best = String(r.project || ''); strong = st; } }
  return best;
}
// PR の担当の推定に使う表: room.json の pr_owners に、案件の条件ファイル（<hub>/<案件>/brief.yaml の project: P<番号>）から作った行を足す
//   （2026-12-14: P5 の案件 ra_kas の status.json だけの PR が、広い持ち場 tazuna/** に当たって P3 の箱へ説明カードの依頼が行った）
export function prOwnersOf(dir) {
  const base = (readJsonFile(join(dir, 'room.json')) || {}).pr_owners; const out = [];
  let top = ''; try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* git が無い */ }
  const hub = top ? relative(top, resolve(dir)).split('\\').join('/') : '';
  let names = []; try { names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { /* 読めない */ }
  for (const c of names) { let t = ''; try { t = readFileSync(join(dir, c, 'brief.yaml'), 'utf8'); } catch { continue; } const P = ((/^project:\s*["']?(P\d+)["']?\s*(#.*)?$/m.exec(t) || [])[1] || ''); if (P) out.push({ project: P, case: true, paths: [`${hub ? `${hub}/` : ''}${c}/**`] }); }
  return [...out, ...(isList(base) ? base : [])];
}
// PR の置き場所: 説明のスレッドのリンク → 変えたファイルからの推定（guess: true）
export function prPlace(r, registry, rules) {
  if (r.thread) { const pl = placeOf({ url: r.thread }, registry); if (pl) return pl; }
  // 一覧に無いスレッドでも、リンクのプロジェクトが分かればそこへ（2026-12-21: P1 の PR の説明カードの依頼が、変えたファイルの推定で P3 の箱へ届き誰も出せなかった）
  const ch = (/\/project\/(chan_[A-Za-z0-9]+)/.exec(String(r.thread || '')) || [])[1];
  if (ch) { const p = (registry?.projects || []).find((q) => (q.threads || []).some((t) => String(t.url || '').includes(`/project/${ch}?`) || String(t.url || '').endsWith(`/project/${ch}`))); if (p) return { pcode: p.code || p.id, pname: p.name, tcode: '', trole: '' }; }
  const P = prGuess(r.files, rules); const pl = P ? placeOf({ project: P }, registry) : null;
  return pl ? { ...pl, guess: true } : null;
}
// gh を同時にいくつか回し、出力（失敗は null）を順に返す。auto.mjs は同期で書かれているので、小さな node の子で並べて待つ
export function ghParallel(argsList, cwd, limit = 8, timeoutMs = 60000) {
  if (!argsList.length) return [];
  const code = `const { execFile } = require('node:child_process'); const L = JSON.parse(process.argv[1]); const n = ${Number(limit) || 8}; const out = new Array(L.length).fill(null); let i = 0;
    const one = () => { if (i >= L.length) return Promise.resolve(); const k = i++; return new Promise((ok) => execFile('gh', L[k], { maxBuffer: 16 << 20, timeout: 20000 }, (e, so) => { out[k] = e ? null : so; ok(); })).then(one); };
    Promise.all(Array.from({ length: Math.min(n, L.length) }, one)).then(() => process.stdout.write(JSON.stringify(out)));`;
  try { return JSON.parse(execFileSync(process.execPath, ['-e', code, JSON.stringify(argsList)], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: timeoutMs, maxBuffer: 64 << 20 })); }
  catch { return argsList.map(() => null); }
}
// 開いている PR（TAZUNA_NO_GH のときは空）。audit を呼ぶ所はどこもこれを openPrs に渡す（渡さないとマージ済み PR のカードが止まりに出る）
export function ghOpenPrs(dir, now) { return process.env.TAZUNA_NO_GH ? [] : openPrsFromGh(dir, now); }
export function openPrsFromGh(dir, now) {
  const opt = { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 };
  let slug = ''; try { slug = (execFileSync('git', ['remote', 'get-url', 'origin'], opt).match(/github\.com[:/]([^/]+\/[^/.\s]+?)(?:\.git)?\s*$/) || [])[1] || ''; } catch { return []; }
  if (!slug) return [];
  const owner = slug.split('/')[0]; const t0 = Date.parse(now || new Date().toISOString());
  let res = autoPrFiles(); try { const top = execFileSync('git', ['rev-parse', '--show-toplevel'], opt).trim(); const hub = relative(top, resolve(dir)).split('\\').join('/') || '.'; const old = ((readJsonFile(join(dir, 'room.json')) || {}).old_dirs || []).map((d) => relative(top, resolve(dir, String(d))).split('\\').join('/')); res = autoPrFiles(hub, old); } catch { /* 既定のまま */ }
  let rows = []; try { rows = JSON.parse(execFileSync('gh', ['api', `repos/${slug}/pulls?state=open&per_page=100`, '--jq', '[.[] | {number, title, url: .html_url, draft, login: .user.login, updated: .updated_at, labels: [.labels[].name], same: (.head.repo.full_name == .base.repo.full_name), body: ((.body // "")[0:3000])}]'], opt) || '[]'); } catch { return []; }
  const out = []; Object.defineProperty(out, 'allOpen', { value: new Set(rows.map((x) => Number(x.number))) }); // 開いている PR の番号の全部（threadWaits の prDone が使う）
  const picked = rows.filter((x) => x.login === owner && !x.draft && x.same && !(x.labels || []).includes('hold') && t0 - Date.parse(x.updated) >= PR_IDLE_MIN * 60000).slice(0, 30);
  // PR ごとの変更ファイルは同時に取る（2026-12-07・1 本ずつだと 29 本で約 12 秒。同期 1 回を 2 分未満にするため）
  const filesOf = ghParallel(picked.map((r) => ['api', `repos/${slug}/pulls/${r.number}/files?per_page=100`, '--jq', '[.[].filename]']), dir);
  for (const [k, r] of picked.entries()) {
    let files = []; try { if (filesOf[k] == null) continue; files = JSON.parse(filesOf[k] || '[]'); } catch { continue; }
    if (!files.length || isAutoPr(files, res)) continue; // 変更が 1 つも無い PR（中身がもう main にある）は人が決めることが無い（2026-12-09: 空の PR が「説明待ち」に出続けた）
    // 出したスレッド: PR の説明の先頭にある「project thread」のリンク（claude.ai/code/project/<チャンネル>?thread=…）。プロジェクトへの振り分けに使う（2026-12-07 ユーザー「その他はどこが出している？」）
    const thread = (/https:\/\/claude\.ai\/code\/project\/chan_[A-Za-z0-9]+\?thread=[A-Za-z0-9_]+/.exec(String(r.body || '')) || [])[0] || '';
    out.push({ number: r.number, title: String(r.title || '').slice(0, 120), url: r.url, updated: r.updated, files: files.slice(0, 100), ...(thread ? { thread } : {}) });
  }
  return out;
}
// スレッドの一覧（list_threads の結果）を、統括のステータスの live・live_info・live_at に写す（2026-12-07 human_turn。それまでは手で写し、止まっていた）
//   working のまま LIVE_STALL_MIN 分動きの無いスレッドは「止まっている（許可待ちかも）」として blocked に数える（許可 Allow / Deny が一覧で blocked にならない場合の受け皿）
export const LIVE_STALL_MIN = 20;
export const LIVE_STALE_HOURS = 12; // 写しがこれより古いと System Issues（live）
// Claude アプリ（デスクトップ）のスレッド一覧の状態も受ける（2026-12-09 1 台完結の PC: idle を live-put が受け付けなかった）。
//   idle・waiting は待機中（done）、running・busy は working、入力待ち・許可待ちは blocked。知らない状態は読まない（表示は更新日の印に戻る）
export const LIVE_ALIAS = { idle: 'done', waiting: 'done', ready: 'done', completed: 'resolved', running: 'working', busy: 'working', active: 'working', requires_action: 'blocked', needs_input: 'blocked', waiting_for_input: 'blocked', awaiting_input: 'blocked', permission: 'blocked', error: 'failed', archived: 'resolved' };
export const liveStateOf = (x) => { const v = String(x || '').trim().toLowerCase(); return LIVE_STATES.includes(v) ? v : (LIVE_ALIAS[v] || ''); };
export function livePut(status, list, now) {
  const t0 = Date.parse(now); const rows = Array.isArray(list) ? list : (list?.sessions || list?.threads || []);
  const live = {}; const info = {}; const before = new Set(Object.entries(status?.live || {}).filter(([, v]) => v === 'blocked').map(([k]) => k));
  for (const r of rows) {
    const k = String(r.thread_id || r.id || ''); if (!/^[\w-]{6,}$/.test(k)) continue;
    let st = liveStateOf(r.state || r.status); if (!st) continue;
    const at = String(r.last_activity_at || r.updated_at || '');
    const stalled = st === 'working' && at && t0 - Date.parse(at) >= LIVE_STALL_MIN * 60000;
    if (stalled) st = 'blocked';
    live[k] = st;
    if (st === 'blocked' || st === 'working') info[k] = { title: String(r.title || '').replace(/[\r\n]+/g, ' ').slice(0, 200), ...(at ? { at } : {}), ...(stalled ? { stalled: true } : {}) };
  }
  const added = Object.entries(live).filter(([k, v]) => v === 'blocked' && !before.has(k)).map(([k]) => k);
  return { status: { ...(status || {}), updated: String(now).slice(0, 10), live, live_info: info, live_at: String(now).slice(0, 16) }, added };
}
// 全プロジェクトのスレッドの状態を hub 当番が写す（2026-12-09 計画シート live_session_20261209-02: 統括はコマンドを動かせず live-put を回せなかった）。
//   入力: get_session の結果を並べた配列（list_sessions はプロジェクトのスレッドを返さない・12/9 実測）。読む相手は live-targets が出す。プロジェクトのスレッド（origin claude-in-hearth）で LIVE_SESSION_DAYS 日以内に動いたものだけ。
//   鍵: ステータス（session と url）か registry で分かればスレッドの id（cmsg_…）、分からなければセッションの id。need（何を押すか）と url（開く先）も写す。
//   イベント駆動との分担: カードで聞く件は、カードを足したスレッドがその場で配信する（すぐ届く）。許可（Allow / Deny）で止まったスレッドは自分では知らせられないので、この見回り（毎時）が拾う
export const LIVE_SESSION_DAYS = 7;
export const LIVE_FILE = 'hub-live';
const BUCKET = { BLOCKED: 'blocked', WORKING: 'working', REVIEW_READY: 'review_ready', COMPLETED: 'done', FAILED: 'failed' };
// アプリのセッション（ローカル型）の id と状態の読み替え（2026-12-22 別 PC の報告: 写しは session_… しか読まず、いつも 0 件だった）。
//   入力待ち → 人を待つ（blocked）、作業中 → 動いている（working）、それ以外 → 済み（done）
export function appState(v) {
  const x = String(v || '').trim();
  if (/入力待ち|許可待ち|waiting|needs?[_ -]?(input|action)|requires?[_ -]?action|blocked|awaiting/i.test(x)) return 'blocked';
  if (/作業中|実行中|動作中|running|working|busy|in[_ -]?progress|active/i.test(x)) return 'working';
  return x ? 'done' : '';
}
// 一覧はクラウドの list_sessions の JSON のほか、アプリのセッション一覧を写した文（1 行に「local_… 題名 状態」）でも受ける
export function appSessionLines(text) {
  return String(text || '').split(/\r?\n/).map((l) => { const m = /(local_[\w-]+)/.exec(l); if (!m) return null; const rest = l.replace(m[1], '').replace(/^[\s|,\t:-]+|[\s|,\t]+$/g, '');
    const cells = rest.split(/\t|\s*\|\s*|\s{2,}/).map((c) => c.trim()).filter(Boolean); const state = cells.length > 1 ? cells[cells.length - 1] : '';
    return { id: m[1], title: (cells.length > 1 ? cells.slice(0, -1) : cells).join(' '), state }; }).filter(Boolean);
}
export function liveSession(pages, keyOf, now) {
  const t0 = Date.parse(now); const rows = (Array.isArray(pages) ? pages : [pages]).flatMap((x) => (Array.isArray(x) ? x : x?.ccr?.data || (x?.ccr && typeof x.ccr === 'object' ? [x.ccr] : null) || x?.data || x?.sessions || [x])).filter((r) => r && typeof r === 'object');
  const live = {}; const info = {};
  for (const r of rows) {
    const sid = String(r.id || r.session_id || r.sessionId || ''); const app = APP_SESSION.test(sid);
    if (!/^session_[\w]+$/.test(sid) && !app) continue;
    if (!app && r.origin && r.origin !== 'claude-in-hearth') continue;
    if (/ARCHIVED/.test(String(r.session_status || ''))) continue;
    // アプリのセッション一覧（ローカル型・2026-12-22 別 PC の報告）: ID・題名・状態だけで時刻が無いことがある。時刻が無ければ今の写しとみなす
    const at = String(r.updated_at || r.last_activity_at || r.updatedAt || (app ? now : '')); if (!at || t0 - Date.parse(at) > LIVE_SESSION_DAYS * 864e5) continue;
    let st = app ? appState(r.state ?? r.status ?? r.status_bucket) : BUCKET[String(r.status_bucket || '').replace(/^SESSION_STATUS_BUCKET_/, '')] || ''; if (!st) continue;
    const stalled = st === 'working' && t0 - Date.parse(at) >= LIVE_STALL_MIN * 60000; if (stalled) st = 'blocked';
    const k = (keyOf && keyOf(sid)) || sid; if (live[k] === 'blocked') continue;
    live[k] = st;
    if (st === 'blocked' || st === 'working') {
      const pts = r.post_turn_summary || r.external_metadata?.post_turn_summary || {};
      const need = String(pts.needs_action || (app && st === 'blocked' ? `アプリのセッション「${String(r.title || r.name || sid).replace(/[\r\n]+/g, ' ').slice(0, 60)}」を開いて、許可か入力に答える` : '')).replace(/[\r\n]+/g, ' ').slice(0, 200);
      info[k] = { title: String(r.title || r.name || '').replace(/[\r\n]+/g, ' ').slice(0, 200), at: at.slice(0, 19), ...(stalled ? { stalled: true } : {}), ...(st === 'blocked' && need ? { need } : {}), ...(k === sid && !app ? { url: `https://claude.ai/code/${sid}` } : {}) };
    }
  }
  // live_info は 100 件まで: 人を待つもの → 動いているものの順で残す
  const keep = Object.keys(info).sort((a, b) => (live[a] === 'blocked' ? 0 : 1) - (live[b] === 'blocked' ? 0 : 1)).slice(0, 100); for (const k of Object.keys(info)) if (!keep.includes(k)) delete info[k];
  const n = Object.keys(live); if (n.length > 300) for (const k of n.filter((x) => !info[x]).slice(0, n.length - 300)) delete live[k];
  return { role: 'スレッドの状態の写し（hub 当番）', updated: String(now).slice(0, 10), now: `全プロジェクトのスレッド ${Object.keys(live).length} 件を写した（人を待つ ${Object.values(live).filter((x) => x === 'blocked').length} 件）`, live, live_info: info, live_at: String(now).slice(0, 16) };
}
// hub 当番が状態を読むスレッド（get_session の相手）: ステータスに session があり、LIVE_SESSION_DAYS 日以内に書き直したか人を待っているもの。定期実行のスレッドは除く
// session の無いステータスを System Issues に出すのは、決まりができた日（LIVE_SESSION_SINCE）以後に書き直したスレッドだけ（2026-12-09: 写しが始まった瞬間に、
//   眠っているスレッド 22 件が一度に出るところだった）。登録の URL から session が引けるスレッド・定期の役（operations.json の thread）は数えない
export const LIVE_SESSION_SINCE = '2026-12-09';
export function liveTargets(threads, today, { registry = null, ops = null } = {}) {
  const d0 = dayOf(today); const out = []; const missing = [];
  const duty = new Set((ops?.duties || []).map((x) => String(x.thread || '').toLowerCase()).filter(Boolean));
  for (const t of threads?.list || []) {
    if (t.id === LIVE_FILE || /-wait$/.test(String(t.id || '')) /* 許可待ちの印は受け取り箱が書く写しでセッションを持たない（2026-12-23 P4） */ || t.scheduled || SCHED_TITLE.test(String(t.role || '')) || duty.has(t.id)) continue;
    const fresh = !NO_WAIT.test(String(t.waiting || '').trim()) || (d0 - dayOf(String(t.updated || '').slice(0, 10))) / 864e5 <= LIVE_SESSION_DAYS;
    if (!fresh) continue;
    const se = /^session_\w+$/.test(String(t.session || '')) || APP_SESSION.test(String(t.session || '')) ? t.session : (registry ? directTarget({ threads, registry }, { code: t.id })?.session : '') || '';
    if (se) out.push(se); else if (String(t.updated || '').slice(0, 10) >= LIVE_SESSION_SINCE) missing.push(t.id);
  }
  return { sessions: [...new Set(out)], missing };
}
// 許可待ちの知らせ（2026-12-09 人「許可で止まる場合って統括が気づくよね？教えてくれるようにできない？」）:
//   スレッドが許可（Allow / Deny）で止まると、そのプロジェクトの統括がすぐ知らせを受ける。統括はコマンドを動かせないので、同じプロジェクトの受け取り箱へ
//   message_thread で 1 行送り、受け取り箱が live-mark で threads/<p>-wait.json に「人を待つ」印を付けて配信する（イベント駆動・数分）。
//   印は MARK_HOURS 時間で消す。許可が済んだ後は hub 当番の毎時の写し（時刻の新しい方が勝つ）で外れる
export const MARK_HOURS = 24;
export function liveMark(status, P, key, { title = '', need = '', url = '' } = {}, now) {
  const t0 = Date.parse(now); const live = {}; const info = {};
  for (const [k, v] of Object.entries(status?.live || {})) { const at = Date.parse(status?.live_info?.[k]?.at || ''); if (Number.isFinite(at) && t0 - at <= MARK_HOURS * HOUR) { live[k] = v; info[k] = status.live_info[k]; } }
  live[key] = 'blocked'; info[key] = { title: String(title).replace(/[\r\n]+/g, ' ').slice(0, 200), at: String(now).slice(0, 19), ...(need ? { need: String(need).replace(/[\r\n]+/g, ' ').slice(0, 200) } : {}), ...(url ? { url } : {}) };
  return { role: `${String(P).toUpperCase()} 許可待ちの知らせ（統括から受け取り箱へ）`, updated: String(now).slice(0, 10), now: `人を待つスレッドの印 ${Object.keys(live).length} 件`, live, live_info: info, live_at: String(now).slice(0, 16) };
}
// セッションの id → スレッドの id（ステータスの session と url から）
export function sessionKeys(threads, registry) {
  const m = {}; const cm = (u) => (/[?&]thread=(cmsg_[\w]+)/.exec(String(u || '')) || [])[1];
  for (const t of threads?.list || []) if (t.session && cm(t.url)) m[t.session] = cm(t.url);
  for (const p of registry?.projects || []) for (const t of p.threads || []) if (t.session && cm(t.url)) m[t.session] = cm(t.url);
  return (sid) => m[sid] || '';
}
// 定期実行のスレッドの題名（[Scheduled] <P> <役>・旧名【定期実行】）
export const SCHED_TITLE = /^\s*(?:\[Scheduled\]|【定期実行】)/;
// 一覧から出す人待ちの文: 何を押すか（need）があればそれを出す（2026-12-09 計画シート live_session_20261209-02「題名と何を押すか」）
export const liveWaitText = (inf) => inf?.need ? `何を押すか: ${inf.need}` : inf?.stalled ? '止まっている（許可待ちかも。スレッドを開いて Allow / Deny を確かめる）' : '入力待ち（スレッドで判断カードか許可を待っている。開いて押す）';
export function threadWaits(o, old = false) {
  const all = [...(o.approvals?.waiting || []), ...(o.approvals?.decided || []).filter((a) => o.today && a.decided_at && String(a.decided_at).slice(0, 10) >= String(o.today))];
  const projects = o.registry?.projects || [];
  const out = [];
  // スレッドの一覧で入力待ち（live の blocked）のスレッドは、本当に人を待っている。古い人待ちでも Action Required に残す（2026-11-29 P2 の連絡）
  // ただし写しが LIVE_DAYS 日より古い入力待ちは信じない（11/20 の live.json の blocked が 10 日残り、答えた後も Action Required に出続けた。2026-11-30）
  const liveFresh = (k) => { const d = o.live?.ats?.[k]; return !o.today || !d || (dayOf(o.today) - dayOf(d)) / 864e5 <= LIVE_DAYS; };
  // 定期待ちのスレッド（isScheduled）の blocked は次の定期実行を待っているだけ。人待ちに数えない（2026-11-30 P4 の依頼）
  const schedUrls = [...projects.flatMap((p) => (p.threads || []).filter((t) => isScheduled(t, (o.threads?.list || []).find((x) => statusOfThread(x, t)))).map((t) => t.url)), ...(o.threads?.list || []).filter((x) => isScheduled(null, x)).map((x) => x.url)].filter(Boolean);
  // 一覧の入力待ちは、返事が問いで終わっただけでも付く（2026-12-08 ユーザー「対応待ちになってるけど、スレッドいっても何もない」）。
  //   スレッドが waiting を空にして clear_at（人を待っていない時刻）を書き、それが一覧の最後の動き（live_info の at）より後なら、入力待ちとして出さない
  const clearedKeys = new Set();
  for (const st of o.threads?.list || []) {
    if (!st?.clear_at || !NO_WAIT.test(String(st.waiting || '').trim())) continue;
    const urls = [st.url, ...projects.flatMap((p) => (p.threads || []).filter((t) => statusOfThread(st, t)).map((t) => t.url))].filter(Boolean);
    for (const k of Object.keys(o.live?.threads || {})) { const a = Date.parse((o.live?.info || {})[k]?.at || ''); if (urls.some((u) => u.includes(k)) && a && Date.parse(st.clear_at) >= a) clearedKeys.add(k); }
  }
  const blockedKeys = Object.entries(o.live?.threads || {}).filter(([k, v]) => v === 'blocked' && liveFresh(k) && !clearedKeys.has(k) && !schedUrls.some((u) => u.includes(k))).map(([k]) => k);
  // waiting に書いたカード（「カード <id>」）が決まった・その PR がマージ済みなら、人待ちは済み（スレッドが waiting を消し忘れても畳む。2026-11-30）
  const decidedIds = new Set([...(o.approvals?.decided || [])].map((a) => a.id));
  // チャットで答えたカード（担当が answered に書いた）は、もうボタンが無い（畳まれる）。そのカードがあるからといって次の人待ちを隠さない
  //   （2026-12-22 秘書の知らせ: P4-C36 が答えたカードの後に「試し刷りして知らせて」と書いたが、答えたカードを理由に Action Required に出なかった）
  const answeredIds = new Set((o.threads?.list || []).flatMap((t) => (Array.isArray(t.answered) ? t.answered : [])).map(String));
  const mergedSet = new Set([...(o.merged || [])].map(Number));
  const cardDone = (w) => { const ids = [...String(w || '').matchAll(/(?:札|カード)\s*([\w-]+)/g)].map((x) => x[1]); return ids.length > 0 && ids.every((id) => decidedIds.has(id) || answeredIds.has(id) || [...(o.approvals?.waiting || [])].some((a) => a.id === id && a.pr && mergedSet.has(Number(a.pr)))); };
  // waiting が PR の番号だけを挙げ（カードの id は無い）、その PR がどれももう開いていないなら、人待ちは済み（2026-12-09: 閉じた PR #4253 の
  //   「マージを OK するか」が残り続けた）。開いている PR の一覧を GitHub から取れた回（openPrs.allOpen）だけ判定する
  const openAll = o.openPrs?.allOpen;
  const prDone = (w) => { const s = String(w || ''); if (!openAll || /(?:札|カード)\s*[\w-]+/.test(s)) return false; const ns = [...s.matchAll(/PR\s*#?\s*(\d+)/gi)].map((x) => Number(x[1])); return ns.length > 0 && ns.every((n) => !openAll.has(n)); };
  const isBlocked = (url) => !!url && blockedKeys.some((k) => url.includes(k));
  // waiting に書いたカード（「カード <id>」）が今あるなら、ボタンはそのカードに出ている（カードの from がスレッドの名前と違っても。2026-12-12 P3-INFRA-USAGE が別の名前でカードを出した）
  const cardNamed = (w) => { const ids = [...String(w || '').matchAll(/(?:札|カード)\s*([\w-]+)/g)].map((x) => x[1]); return ids.length > 0 && ids.every((id) => all.some((a) => a.id === id) && !answeredIds.has(id)); };
  const hasCard = (url, t) => all.some((a) => !answeredIds.has(String(a.id)) && ((url && a.thread === url) || fromThread(a, t)));
  for (const st of o.threads?.list || []) {
    if (NO_WAIT.test(String(st.waiting || '').trim()) || cardDone(st.waiting) || prDone(st.waiting)) continue;
    let pr = null; let rt = null;
    for (const p of projects) { const t = p.threads.find((x) => statusOfThread(st, x)); if (t) { pr = p; rt = t; break; } }
    const code = rt?.code || (/^[a-z]\d+-[a-z]?\d+$/i.test(String(st.id || '')) ? String(st.id).toUpperCase() : '');
    if (!pr && code) pr = projects.find((p) => p.code && code.startsWith(`${p.code}-`)) || null;
    const url = rt?.url || (all.find((a) => fromThread(a, rt || { role: st.role, code }) && a.thread) || {}).thread || '';
    if ((waitOld(st, o.today) && !isBlocked(url)) !== old) continue; // old=false: 新しい人待ち＋入力待ちのスレッドの人待ち（Action Required）。old=true: 古い人待ちだけ（System Issues）
    if (hasCard(url, rt || { role: st.role, code }) || cardNamed(st.waiting)) continue;
    out.push({ role: st.role, label: rt?.label || '', code, project: pr ? pr.name : '', url, waiting: String(st.waiting), updated: st.updated, ...(isBlocked(url) ? { blocked: true } : {}) });
  }
  // カードも waiting も無いのに一覧で入力待ちのスレッド（スレッドで聞いてカードを書き忘れた分）を、仮の人待ちとして出す
  if (!old) for (const p of projects) for (const t of p.threads || []) {
    if (!isBlocked(t.url) || out.some((w) => w.url === t.url || (t.code && w.code === t.code))) continue;
    const st = (o.threads?.list || []).find((x) => statusOfThread(x, t));
    if (st && !NO_WAIT.test(String(st.waiting || '').trim())) continue; // waiting があれば上で扱った（カードがあって出さなかった分も含む）
    if (hasCard(t.url, t)) continue;
    const inf = (o.live?.info || {})[blockedKeys.find((k) => t.url.includes(k))] || {};
    if (SCHED_TITLE.test(String(inf.title || ''))) continue; // 定期実行のスレッドは人待ちに出さない
    out.push({ role: t.role, label: t.label || '', code: t.code || '', project: p.name || '', url: t.url, waiting: liveWaitText(inf), updated: o.live?.ats?.[blockedKeys.find((k) => t.url.includes(k))] || (st?.updated || ''), blocked: true, ...(inf.stalled || inf.need ? {} : { empty: true }) });
  }
  // registry に無いスレッドの入力待ち（2026-12-07 human_turn）: 写した統括のプロジェクトのチャンネルと、写した題名で出す
  if (!old) for (const k of blockedKeys) {
    if (projects.some((p) => (p.threads || []).some((t) => t.url && t.url.includes(k))) || out.some((w) => w.url && w.url.includes(k))) continue;
    // hub 当番の写しは鍵がセッションの id のことがある（スレッドの URL が cmsg でセッションと結べないとき）。ステータスの session から持ち主を引く
    //   （2026-12-09 人「この 3 件ってなに？なんでその他？」: P4 の 3 件が「その他」に出て、うち 2 件はカードと二重だった）
    const own = (o.threads?.list || []).find((t) => t.session && t.session === k) || null;
    const ownT = own ? projects.flatMap((p) => p.threads || []).find((t) => statusOfThread(own, t)) || null : null;
    const ownCode = own ? (ownT?.code || (/^[a-z]\d+-[a-z]?\d+$/i.test(String(own.id || '')) ? String(own.id).toUpperCase() : '')) : '';
    const done = new Set([...(own?.answered || []), ...Object.keys(o.answered?.cards || {})]);
    const ownCard = own && (o.approvals?.waiting || []).some((a) => !done.has(a.id) && !(a.pr && mergedSet.has(Number(a.pr))) && ((ownT?.url && a.thread === ownT.url) || fromThread(a, ownT || { role: own.role, code: ownCode }) || (ownCode && new RegExp(`^${ownCode}(?![\\w-])`, 'i').test(String(a.from || ''))) || (own.url && a.thread === own.url)));
    if (cardDone((o.live?.info || {})[k]?.need) || prDone((o.live?.info || {})[k]?.need)) continue; // 写しの「何を押すか」が挙げたカード・PR がもう決まった・閉じた（写しが古いだけ）
    if (own && (ownCard || out.some((w) => ownCode && w.code === ownCode))) continue; // その件はまだ答えていないカードで出ている（二重に出さない）
    const sid = String(own?.id || o.live?.src?.[k] || ''); const pc = (/^(p\d+)-/i.exec(sid) || [])[1];
    const pr = pc ? projects.find((p) => String(p.code || '').toLowerCase() === pc.toLowerCase()) : null;
    const ch = pr ? leadChannel(pr) : '';
    const inf = (o.live?.info || {})[k] || {};
    if (all.some((a) => a.thread && a.thread.includes(k))) continue; // そのスレッドのカードがある
    /* 同じ問いのカードがもう待っている（2026-12-17: 写しの題名・need がカードと同じ件を指すのに二重に出た）: ステータスの waiting がカードを名指し・need のシート名がカードのシートにある・題名がカードの出し手の名前に入る */
    if (own && cardNamed(own.waiting)) continue;
    { const wait = (o.approvals?.waiting || []).filter((a) => !(a.pr && mergedSet.has(Number(a.pr))));
      const sheets = [...String(inf.need || '').matchAll(/([a-z][a-z0-9_]*_\d{8})/g)].map((x) => x[1]);
      if (sheets.some((n) => wait.some((a) => String(a.sheet || a.link || a.detail || '').includes(n)))) continue;
      const tt = String(inf.title || '').trim(); if (tt.length >= 6 && wait.some((a) => String(a.from || '').replace(/^P\d+\s*/, '').includes(tt))) continue; }
    // 題名の無い写し（live_info の無い古い写し方）は、開いても何を判断するか分からない（2026-12-07 ユーザー「どこをどう判断していいか全くわからない」）。
    //   Action Required には出さず、写し直しを System Issues（live）で統括に求める。定期実行のスレッド（受け取り箱など裏方）も人待ちに出さない（中身はカードで出す）
    if (!inf.title || SCHED_TITLE.test(inf.title)) continue;
    out.push({ role: own ? (ownT?.role || own.role) : inf.title || 'スレッド', label: own ? (ownT?.label || inf.title || '') : '', code: ownCode, project: pr ? pr.name : '', url: inf.url || (ch ? `${ch}?thread=${k}` : ''), waiting: liveWaitText(inf), updated: o.live?.ats?.[k] || '', blocked: true, ...(APP_SESSION.test(k) ? { app: true } : {}), ...(inf.stalled || inf.need ? {} : { empty: true }) });
  }
  return out;
}
// ---- 置き場所: カード・人待ち・止まりを「プロジェクト › スレッド」に振り分ける（表示だけ）----
//   探す順: スレッドの URL が同じ → 役割の名前が同じ → code（from に含む code も）→ 案件を受け持つスレッド（条件ファイルの threads:）
//   スレッドが分からなければプロジェクトだけ（案件の project:・code の頭・URL の ? より前が同じプロジェクト）。どれも無ければ null（「その他」）
const CODE_IN = /(?:^|[^A-Za-z0-9])([A-Za-z]\d+-[A-Za-z]?\d+)(?![A-Za-z0-9])/;
const PCODE_IN = /(?:^|[^A-Za-z0-9])(P\d+)(?![A-Za-z0-9-])/;
// プロジェクトのチャンネル: 統括（code が -00）の URL の ? の前
export function leadChannel(p) { const t = (p?.threads || []).find((x) => /-00$/.test(String(x.code || '')) && x.url); return t ? String(t.url).split('?')[0] : ''; }
// 別プロジェクトのチャンネルを指すスレッドの URL（登録の取り違え）。[{ p, t, other }]
export function crossChannel(registry) {
  const ps = registry?.projects || []; const out = [];
  for (const p of ps) { const mine = leadChannel(p); for (const t of p.threads || []) {
    if (!t.url) continue; const c = String(t.url).split('?')[0]; if (c === mine) continue;
    const other = ps.find((q) => q !== p && leadChannel(q) === c); if (other) out.push({ p, t, other });
  } }
  return out;
}
export function placeOf(x, registry) {
  const ps = registry?.projects || [];
  const hitT = (f) => { for (const p of ps) { const t = p.threads.find(f); if (t) return { p, t }; } return null; };
  const code = String(x.code || (CODE_IN.exec(String(x.from || '')) || [])[1] || '').toUpperCase();
  // 番号があれば番号で先に探す（2026-12-08 ワークステーション: 同じ役名のスレッドが 2 つのプロジェクトにあり、催促が先に見つかった別プロジェクトへ行った）。
  //   役名で探すときも、番号・from・id から分かるプロジェクトの中を先に見る
  const pOf = String((/^(P\d+)-/i.exec(code) || [])[1] || (PCODE_IN.exec(String(x.from || '')) || [])[1] || (/^(p\d+)-/i.exec(String(x.id || '')) || [])[1] || '').toUpperCase();
  const inP = (f) => { const p = pOf && ps.find((q) => String(q.code || '').toUpperCase() === pOf); const t = p && (p.threads || []).find(f); return t ? { p, t } : null; };
  const r = (x.url && hitT((t) => t.url && t.url === x.url))
    || (code && hitT((t) => t.code && t.code.toUpperCase() === code))
    || (x.role && (inP((t) => isNamed(t, x.role)) || hitT((t) => isNamed(t, x.role))))
    || (x.case && hitT((t) => (t.cases || []).includes(x.case)));
  if (r) return { pcode: r.p.code || r.p.id, pname: r.p.name, tcode: r.t.code || '', trole: r.t.role };
  const base = (u) => String(u || '').split('?')[0];
  // from の「P3 統括」のようなプロジェクトの番号（スレッドの code ではない）
  const pfrom = (PCODE_IN.exec(String(x.from || '')) || [])[1] || '';
  const pid = (/^(p\d+)-/i.exec(String(x.id || '')) || [])[1]?.toUpperCase() || '';
  // URL の ? の前（チャンネル）で探すときは、そのチャンネルを統括（-00）に持つプロジェクトを先に選ぶ。
  //   別プロジェクトのスレッドの URL が一時的に同じチャンネルを指しても、登録の順で前のプロジェクトへ吸われないように（2026-11-29 P3 のカードが P0 に出た件）
  const chan = x.url && String(x.url).includes('?') ? base(x.url) : '';
  const p = (x.case && ps.find((q) => (q.cases || []).includes(x.case)))
    || (x.project && ps.find((q) => q.code === x.project || q.id === x.project))
    || (code && ps.find((q) => q.code && code.startsWith(`${q.code.toUpperCase()}-`)))
    || (pfrom && ps.find((q) => q.code && q.code.toUpperCase() === pfrom.toUpperCase()))
    // from がプロジェクトの名前そのもの（「tazuna 構築」など）・カードの id の頭がプロジェクトの番号（p3-… ）でも振り分ける（2026-12-08 人「また その他 に出ている。仕組みを直して」）
    || (x.from && ps.find((q) => [q.name, q.label, q.id].filter(Boolean).some((nm) => String(nm).trim().toLowerCase() === String(x.from).trim().toLowerCase())))
    || (pid && ps.find((q) => q.code && q.code.toUpperCase() === pid))
    || (chan && ps.find((q) => leadChannel(q) === chan))
    || (chan && ps.find((q) => q.threads.some((t) => t.url && base(t.url) === chan)));
  return p ? { pcode: p.code || p.id, pname: p.name, tcode: '', trole: String(x.role || '') } : null;
}
// 振り分けた順に並べる: プロジェクトは登録の順、その中はスレッドの登録の順（スレッドの無いものは先）、置き場所の無いものは最後（その他）
//   同じ組の中は渡した順のまま（Action Required なら「ほかを止めている件が上、同じなら古い順」）
// all=true: 登録された全プロジェクトの組を出す（0 件でも行を出す）
export function groupByPlace(items, registry, all = false) {
  const ps = registry?.projects || []; const groups = [];
  if (all) for (const p of ps) groups.push({ key: p.code || p.id, code: p.code || p.id, name: p.name || p.code || p.id, threads: [] });
  for (const it of items) {
    const pl = it.place; const key = pl ? pl.pcode : '';
    let g = groups.find((x) => x.key === key);
    if (!g) { g = { key, code: pl ? pl.pcode : '', name: pl ? pl.pname : 'その他', threads: [] }; groups.push(g); }
    const tk = pl ? (pl.tcode || pl.trole || '') : '';
    let t = g.threads.find((x) => x.key === tk);
    if (!t) { t = { key: tk, code: pl ? pl.tcode : '', role: pl ? pl.trole : '', items: [] }; g.threads.push(t); }
    t.items.push(it);
  }
  const pi = (g) => { const i = ps.findIndex((p) => (p.code || p.id) === g.key); return g.key === '' ? 1e9 : i < 0 ? 1e8 : i; };
  groups.sort((a, b) => pi(a) - pi(b));
  for (const g of groups) {
    const reg = ps.find((p) => (p.code || p.id) === g.key);
    const ti = (t) => { if (!t.key) return -1; const i = (reg?.threads || []).findIndex((x) => (x.code || x.role) === t.key || x.role === t.key); return i < 0 ? 1e8 : i; };
    g.threads.sort((a, b) => ti(a) - ti(b));
    g.count = g.threads.reduce((a, t) => a + t.items.filter((x) => !x.prog && !x.track).length, 0); g.prog = g.threads.reduce((a, t) => a + t.items.filter((x) => x.prog || x.track).length, 0);
  }
  return groups;
}

// ---- 見回りと止まり（§10）----
// 見回りの記録: <dir>/patrol.json = { last_run: ISO, records: [{ path, at, seen, handed, to }] }
//   記録（人が押した・書いた）が通る段: 記録済み（at）→ 統括が読んだ（seen）→ 担当へ渡した（handed・to）→（カードなら）CI が決まったにする
export const PATROL_H = 5; // 見回りがこれより空いたら止まり（2026-12-15: 見回りは 2 時間おき。3 のままだと 1 回書き損ねただけで出た。2 回続けて抜けたら出す）
export const HAND_H = 2; // 読んだ記録をこれより長く渡していなければ止まり
export const APPLY_H = 2; // 押されたカードがこれより長く待ちのままなら止まり
export const STATUS_H = 24; // 動いているスレッドのステータスがこれより古ければ止まり
const HOUR = 3600000;
// 起床の間隔（ミリ秒）。every_minutes があればそれ、無ければ every_hours
export const wakeEveryMs = (kg) => (kg && posIntLike(kg.every_minutes) ? Number(kg.every_minutes) * 60000 : Number(kg?.every_hours || 1) * HOUR);
const posIntLike = (x) => Number.isInteger(Number(x)) && Number(x) > 0 && x !== null && x !== '';
// 読み直しの割引（キャッシュ）が切れる間隔。これを超えて同じセッションを起こすと文脈を全部書き直す
export const CACHE_MS = 55 * 60000;
const isoOf = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const ms = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(String(x || '')) ? Date.parse(`${x}T00:00:00Z`) : Date.parse(String(x || '')));
const hoursAgo = (now, t) => Math.floor((ms(now) - t) / HOUR);
// 記録のファイル名の頭の時刻（20261121T070134Z_…）
export function recordAt(path) {
  const m = /(?:^|\/)(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z[^/]*$/.exec(norm(String(path || '')));
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : '';
}
// ボタンの記録（…/approvals/<時刻>_<カードの id>.md）ならカードの id。ほかの記録（シート・レポートへの指摘）は空
export function recordCard(path) {
  const p = norm(String(path || '')).split('/');
  const m = p.length >= 2 && p[p.length - 2] === 'approvals' ? /^\d{8}T\d{6}Z_(.+)\.md$/.exec(p[p.length - 1]) : null;
  return m && APPROVAL_ID.test(m[1]) ? m[1] : '';
}
const recPath = (p) => typeof p === 'string' && p.trim() && p.length <= 300 && !/[\r\n]/.test(p) && !norm(p).startsWith('/') && !norm(p).split('/').includes('..');
// hub の決まり（ひな形から置く手順書）を置く・新しくする（2026-12-04）: ops/*.md・mail/README.md・ideas/README.md。
//   置いたときのひな形と中身の指紋を <dir>/ops/.templates.json に残し、次に立ち上げ（setup・bootstrap --init）を回したとき、
//   手で変えていないものはパッケージの新しいひな形に置き換える（他の PC で更新しても新しい決まりが効く）。手で変えたものは置き換えず、知らせるだけ
export const HUB_TEMPLATES = [['ops', null], ['mail', 'README.md'], ['ideas', 'README.md'], ['e2e', 'README.md']];
//   運用の型で手順書を選ぶ（2026-12-12 別 PC・ローカル型の報告: GitHub・PR・起動用 URL 前提の手順書が置かれていた）: 型が local のときは
//   templates/ops-local/<名前>.md があればそれを置き、ops-local/_skip.txt に書いた手順書（クラウドだけで使う）は置かない。
//   手で変えたものを残す（同じ報告: 上げるたびに手で直した手順書が置き換わる）: TAZUNA_KEEP_EDITED=1（install.mjs --keep-edited）か、
//   .templates.json の _keep_edited が true なら、手で変えたものは置き換えず、新しいひな形を <名前>.new に置いて差分の行数を知らせる
export function hubTemplateLines(a, b) { // a（新しいひな形）にあって b（手で変えたもの）に無い行・b だけの行の数
  const L = (x) => String(x).replace(/\r/g, '').split('\n').map((y) => y.trimEnd()).filter((y) => y.trim());
  const A = L(a); const B = L(b); const sa = new Set(A); const sb = new Set(B);
  return { add: A.filter((x) => !sb.has(x)).length, mine: B.filter((x) => !sa.has(x)).length };
}
export function syncHubTemplates(dir, tplDir = join(SKILL_DIR, 'templates'), { kind = '', env = process.env } = {}) {
  const h = (b) => createHmac('sha256', 'tpl').update(b).digest('hex').slice(0, 16);
  const rf = join(dir, 'ops', '.templates.json'); let rec = {}; try { rec = JSON.parse(readFileSync(rf, 'utf8')); } catch { /* 初回 */ }
  let k = kind; if (!k) { try { k = runPattern(dir, { env }).kind; } catch { k = 'cloud'; } }
  const out = []; let changed = false;
  if (rec._kind !== k) { rec._kind = k; changed = true; } // 上げた・立ち上げたときの型の判定を残す（検査・hub 当番の促しが同じ型で読む）
  if (env.TAZUNA_KEEP_EDITED === '1' || env.TAZUNA_KEEP_EDITED === '0') { const v = env.TAZUNA_KEEP_EDITED === '1'; if (rec._keep_edited !== v) { rec._keep_edited = v; changed = true; } }
  const keep = !!rec._keep_edited;
  const localDir = join(tplDir, 'ops-local');
  const skip = k === 'local' && existsSync(join(localDir, '_skip.txt')) ? new Set(readFileSync(join(localDir, '_skip.txt'), 'utf8').split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#'))) : new Set();
  for (const [sub, only] of HUB_TEMPLATES) {
    const src = join(tplDir, sub); if (!existsSync(src)) continue;
    for (const n of only ? [only] : readdirSync(src).filter((x) => x.endsWith('.md'))) {
      if (sub === 'ops' && skip.has(n)) continue;
      const loc = sub === 'ops' && k === 'local' && existsSync(join(localDir, n)) ? join(localDir, n) : '';
      const from = loc || join(src, n); if (!existsSync(from)) continue; const key = `${sub}/${n}`; const to = join(dir, sub, n);
      const t = readFileSync(from); const th = h(t);
      if (!existsSync(to)) { mkdirSync(join(dir, sub), { recursive: true }); writeFileSync(to, t); rec[key] = { tpl: th, file: th }; changed = true; out.push(`✓ ${to} を置いた${loc ? '（ローカル型の手順書）' : ''}`); continue; }
      const cur = readFileSync(to); const fh = h(cur); const r = rec[key];
      if (fh === th) { if (!r || r.tpl !== th) { rec[key] = { tpl: th, file: th }; changed = true; } if (existsSync(`${to}.new`)) { rmSync(`${to}.new`, { force: true }); } continue; }
      if (r && r.file === fh) { writeFileSync(to, t); rec[key] = { tpl: th, file: th }; changed = true; out.push(`✓ ${to} を新しいひな形にした${loc ? '（ローカル型の手順書）' : ''}`); continue; }
      if (keep) { const d = hubTemplateLines(t, cur); writeFileSync(`${to}.new`, t); out.push(`・${to} は手で変えてあるので残した（手で変えたものを残す設定）。新しいひな形は ${to}.new（ひな形だけの行 ${d.add}・こちらだけの行 ${d.mine}）。見比べて要る行を取り込み、.new は消してよい`); continue; }
      const bk = env.TAZUNA_UPGRADE_BACKUP; // install.mjs --upgrade: 手で変えたものもよけてから置き換える（AI が選んで入れ忘れないように）
      if (bk) { const d = join(bk, relative(process.cwd(), to)); mkdirSync(dirname(d), { recursive: true }); writeFileSync(d, cur); writeFileSync(to, t); rec[key] = { tpl: th, file: th }; changed = true; out.push(`✓ ${to} を新しいひな形にした（手で変えていた分は ${d} へよけた。要る変更は見比べて戻す。残したいときは install.mjs --upgrade --keep-edited）`); continue; }
      out.push(`・${to} は手で変えてあるので置き換えない。パッケージのひな形（${from}）と見比べて、新しい決まりを取り込む`);
    }
  }
  if (changed) { mkdirSync(join(dir, 'ops'), { recursive: true }); writeFileSync(rf, `${JSON.stringify(rec, null, 1)}\n`); }
  return out;
}
// IDEA の取り込み（2026-12-04）: 受け口に届いた IDEA（<replies>/ideas/<時刻>_<名前>.md）を <dir>/ideas/<日本時間の日付>_<時刻>/note.md へ置く（status: new）。
//   取り込んだ記録の名前は <dir>/ideas/.imported に 1 行ずつ残す（30 日で消した後に同じ記録をまた取り込まない）。hub 当番の duty が毎回行う。置いたフォルダ名の一覧を返す
export function importIdeas(dir, paths, read) {
  const base = join(dir, 'ideas'); const lf = join(base, '.imported');
  const done = new Set(existsSync(lf) ? readFileSync(lf, 'utf8').split('\n').map((x) => x.trim()).filter(Boolean) : []); const out = []; const removed = []; let touched = false;
  for (const p of [...paths].sort()) {
    const m = /(?:^|\/)ideas\/(\d{8})T(\d{6})Z_[^/]+\.md$/.exec(norm(p)); const key = basename(p); if (!m || done.has(key)) continue;
    let t = ''; try { t = String(read(p) || ''); } catch { continue; } if (!t.trim()) continue;
    const at = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}T${m[2].slice(0, 2)}:${m[2].slice(2, 4)}:${m[2].slice(4)}Z`;
    const date = new Date(ms(at) + 9 * 3600e3).toISOString().slice(0, 10); const name = `${date}_${m[2]}`;
    let body = t.replace(/^---\n[\s\S]*?\n---\n?/, '').trim().replace(/^#\s*IDEA:\s*/m, '# ');
    // 続きを描いたメモ（本文の「続き: <前のメモのフォルダ名>」）: 新しい 1 件にせず、前のメモの絵と図を書き換える（前の版は git の履歴に残る）。
    //   清書（clean.*）と古い絵（idea.png）は古くなるので消し、済み・見送りだったものは「新しい」へ戻す（担当がもう一度拾って清書する）。作業中はそのまま
    // 消す（ダッシュボードの Idea の行の「消す」・本文の「消す: <フォルダ名>」）: そのフォルダを消す（前の中身は git の履歴に残る）。もう無ければ何もしない
    const del = /^#\s*IDEA を消す\s*\n+消す:\s*(\d{4}-\d\d-\d\d_\d{6})\s*$/.exec(body); // 消すのは「# IDEA を消す」の記録だけ（ふつうの IDEA の本文の 1 行では消さない・2026-12-17）
    if (del) { if (existsSync(join(base, del[1], 'note.md'))) { rmSync(join(base, del[1]), { recursive: true, force: true }); removed.push(del[1]); } done.add(key); touched = true; continue; }
    const re = /^続き:\s*(\d{4}-\d\d-\d\d_\d{6})\s*$/m.exec(body);
    if (re && existsSync(join(base, re[1], 'note.md'))) { body = body.replace(/^続き:\s*\S*\s*\n?/m, ''); /* 前のメモが無ければ「続き:」の行を残す（何の続きか分かるように・2026-12-17） */
      const fig2 = ideaFigure(body);
      if (fig2.json || fig2.svg) {
        if (fig2.json) writeFileSync(join(base, re[1], 'idea.json'), `${fig2.json}\n`); else rmSync(join(base, re[1], 'idea.json'), { force: true }); // 片方だけの新しい版なら、もう片方の古い図は消す（古い図が開かれた・2026-12-17）
        if (fig2.svg) writeFileSync(join(base, re[1], 'idea.svg'), `${fig2.svg}\n`); else rmSync(join(base, re[1], 'idea.svg'), { force: true });
        for (const f of ['clean.svg', 'clean.json', 'idea.png']) rmSync(join(base, re[1], f), { force: true });
        const nf = join(base, re[1], 'note.md'); let nt = readFileSync(nf, 'utf8');
        nt = nt.replace(/^(---\n[\s\S]*?\n)---/, (all, fm) => `${fm.replace(/^status:\s*(done|dropped)\s*$/m, 'status: new').replace(/^updated:.*\n/m, '')}updated: ${date}\n---`);
        writeFileSync(nf, nt); done.add(key); out.push(re[1]); continue;
      }
    }
    mkdirSync(join(base, name), { recursive: true });
    // 図つきのアイデア（図ツールのメモ・Send idea）: 絵と図を idea.svg・idea.json に分けて置き、note.md には文だけを残す
    const fig = ideaFigure(body);
    if (fig.json) writeFileSync(join(base, name, 'idea.json'), `${fig.json}\n`);
    if (fig.svg) writeFileSync(join(base, name, 'idea.svg'), `${fig.svg}\n`);
    if (fig.json || fig.svg) body = fig.text;
    // 手描きメモの行き先（本文の「宛先: page:<正本>#<スライドの id>」）: 正本の持ち場のプロジェクトを担当の候補（to）にし、スライドを書く。「宛先: idea」は何も足さない
    const dest = /^宛先:\s*page:([^\s#]+)(?:#(\S+))?\s*$/m.exec(body); let extra = '';
    if (dest) { let P = ''; try { P = prGuess([dest[1]], prOwnersOf(dir)); } catch { /* 持ち場の表が読めない */ } extra = `${P ? `to: ${P}\n` : ''}page: ${dest[1]}\n${dest[2] ? `slide: ${dest[2]}\n` : ''}`; }
    body = body.replace(/^宛先:\s*(?:idea|page:\S+)\s*\n?/m, '').replace(/\n{3,}/g, '\n\n').trim();
    writeFileSync(join(base, name, 'note.md'), `---\nstatus: new\ntaken_by: ""\nlink: ""\ndate: ${date}\n${extra}source: ${norm(p)}\n---\n${body}\n`);
    done.add(key); out.push(name);
  }
  if (out.length || touched) { mkdirSync(base, { recursive: true }); writeFileSync(lf, `${[...done].sort().join('\n')}\n`); }
  out.removed = removed; // 消した IDEA（置いた一覧とは別。hub 当番は ideas/ だけの PR に入れるが、統括へ「新しい IDEA」とは渡さない）
  return out;
}
// 図つきのアイデアの本文から、絵（```svg）と図（```json）を取り出す。json は図として読めるものだけ・svg は <script>・on〜= を含むものは捨てる
export function ideaFigure(body) {
  let text = String(body || ''), json = '', svg = '';
  const mj = /```json\n([\s\S]*)\n```/.exec(text);
  if (mj) { try { const j = JSON.parse(mj[1]); if (j && (j.diagrams || j.graph || j.nodes)) { json = mj[1].trim(); text = text.replace(mj[0], ''); } } catch { /* 図でなければ本文のまま */ } }
  const ms = /```svg\n(<svg[\s\S]*?<\/svg>)\n```/.exec(text);
  if (ms) { if (!/<script|\son\w+\s*=|javascript:/i.test(ms[1])) svg = ms[1].trim(); text = text.replace(ms[0], ''); }
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), json, svg };
}
// IDEA: <dir>/ideas/<名前>/note.md の先頭（status・taken_by・link・date）と 1 つ目の見出し
export const IDEA_STATES = ['new', 'taken', 'done', 'dropped'];
export function loadIdeas(dir) {
  const base = join(dir, 'ideas'); const out = [];
  if (!existsSync(base)) return out;
  for (const e of readdirSync(base, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name).sort()) {
    const f = join(base, e, 'note.md'); if (!existsSync(f)) continue;
    const t = readFileSync(f, 'utf8'); const fm = (/^---\n([\s\S]*?)\n---/.exec(t) || [])[1] || '';
    const v = (k) => ((new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm) || [])[1] || '').replace(/\s+#.*$/, '').replace(/^["']|["']$/g, '').trim();
    const status = IDEA_STATES.includes(v('status')) ? v('status') : 'new';
    const title = ((/^#\s+(.+)$/m.exec(t.replace(/^---[\s\S]*?---/, '')) || [])[1] || e).trim();
    out.push({ name: e, title, status, taken_by: v('taken_by'), from: v('from'), to: v('to').toUpperCase(), link: v('link'), date: v('date') || e.slice(0, 10), at: v('at'), tohub: v('tohub'), page: v('page'), slide: v('slide'), png: existsSync(join(base, e, 'idea.png')), svg: existsSync(join(base, e, 'idea.svg')), clean: existsSync(join(base, e, 'clean.svg')), cleanJson: existsSync(join(base, e, 'clean.json')), json: existsSync(join(base, e, 'idea.json')) });
  }
  // 同じ秘書の伝言（tohub の id）から 2 件できたら、進んだ方だけを出す（2026-12-08 QA: 同じ伝言が「新しい」と「作業中」で 2 行出ていた）
  const rank = { done: 3, dropped: 3, taken: 2, new: 1 }; const keep = new Map();
  for (const x of out) { if (!x.tohub) continue; const k = keep.get(x.tohub); if (!k || rank[x.status] > rank[k.status]) keep.set(x.tohub, x); }
  for (let i = out.length - 1; i >= 0; i--) if (out[i].tohub && keep.get(out[i].tohub) !== out[i]) out.splice(i, 1);
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
export function loadPatrol(dir) {
  const f = join(dir, 'patrol.json'); const out = { last_run: '', records: [], ledgers: {}, mail: { rung: {} }, errors: [], exists: existsSync(f) };
  if (!out.exists) return out;
  let v; try { v = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { out.errors.push('patrol.json: JSON として読めない'); return out; }
  if (v && Number.isFinite(ms(v.last_run))) out.last_run = String(v.last_run);
  if (v?.see && Number.isFinite(ms(v.see.at))) out.see = { at: String(v.see.at), n: Number(v.see.n) || 0, green_since: Number.isFinite(ms(v.see.green_since)) ? String(v.see.green_since) : '', done_at: Number.isFinite(ms(v.see.done_at)) ? String(v.see.done_at) : '' }; // 見える不具合の点検の記録（e2e see --mail）
  for (const [k, l] of Object.entries(v?.ledgers && typeof v.ledgers === 'object' ? v.ledgers : {})) if (l && Number.isFinite(ms(l.checked))) out.ledgers[k] = { source: String(l.source || ''), copied: String(l.copied || ''), checked: String(l.checked), ...(Number.isFinite(ms(l.behind)) ? { behind: String(l.behind) } : {}), ...['label', 'source_at', 'input_at'].reduce((o, k) => (l[k] ? { ...o, [k]: String(l[k]) } : o), {}) };
  for (const [k, at] of Object.entries(v?.mail?.rung && typeof v.mail.rung === 'object' ? v.mail.rung : {})) if (Number.isFinite(ms(at))) out.mail.rung[k] = String(at);
  for (const r of isList(v?.records) ? v.records : []) {
    if (!r || !recPath(r.path) || !Number.isFinite(ms(r.at))) { out.errors.push(`patrol.json: 読めない記録 ${JSON.stringify(r).slice(0, 80)}`); continue; }
    out.records.push({ path: norm(r.path), at: String(r.at), seen: r.seen ? String(r.seen) : '', handed: r.handed ? String(r.handed) : null, to: r.to ? String(r.to) : null });
  }
  return out;
}
const patrolJson = (p) => `${JSON.stringify({ last_run: p.last_run, records: p.records.map((r) => ({ path: r.path, at: r.at, seen: r.seen, handed: r.handed || null, to: r.to || null })), ...(p.ledgers && Object.keys(p.ledgers).length ? { ledgers: p.ledgers } : {}), ...(p.mail && Object.keys(p.mail.rung || {}).length ? { mail: { rung: p.mail.rung } } : {}), ...(p.see ? { see: p.see } : {}) }, null, 2)}\n`;
// 写しの確かめ（2026-11-30）: 台帳（Drive など外の写し）を書く役が、確かめるたびに { source: 元の SHA, copied: 写しの 2 行目の SHA, checked: 確かめた時刻 } を残す。
//   故障は「写した時刻の古さ」ではなく「確かめが止まった（checked が古い）」か「確かめた時点で元と写しが違う」で見る（元が変わらない日に誤警報を出さない）
export const LEDGER_H = 3; export const LEDGER_LAG_H = 1;
export const sameSha = (a, b) => { a = String(a || '').toLowerCase(); b = String(b || '').toLowerCase(); if (!a || !b) return false; const n = Math.min(a.length, b.length); return n >= 7 && a.slice(0, n) === b.slice(0, n); };
// 台帳の確認時刻（秘書が読む小さな 1 枚。2026-11-30 秘書の案）: 台帳ごとに 最後に確かめた時刻・元のコミット（元ファイル自身）・入力元の最終更新 と判定を書く
export const LEDGER_INPUT_H = 2;
const jstAt = (t) => (Number.isFinite(ms(t)) ? `${new Date(ms(t) + 9 * 3600e3).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ')} 日本時間` : 'なし');
export function ledgerNote(ledgers, now) {
  const L = ['tazuna 台帳 確認時刻', `書いた時刻: ${now}（hub 当番が毎時書き直す。2 時間より古ければ hub 当番が止まっている）`, ''];
  for (const [k, l] of Object.entries(ledgers || {})) {
    const lag = !sameSha(l.source, l.copied); const inLag = Number.isFinite(ms(l.input_at)) && Number.isFinite(ms(l.source_at)) && ms(l.input_at) - ms(l.source_at) > LEDGER_INPUT_H * HOUR;
    const state = ms(now) - ms(l.checked) > LEDGER_H * HOUR ? '写しが止まっている（確かめが古い）' : lag && ms(now) - ms(l.behind || l.checked) > LEDGER_LAG_H * HOUR ? '写しが止まっている（台帳が元に追いついていない）' : inLag ? '元に反映されていない（入力元の方が新しい）' : lag ? '正常（写している最中）' : '正常（写した時刻が古くても、変化がないだけ）';
    L.push(`## ${l.label || k}`, `最後に確かめた時刻: ${l.checked}（${jstAt(l.checked)}）`, `元のコミット: ${l.source_at || ''} ${String(l.source).slice(0, 7)}（${jstAt(l.source_at)}）・台帳の 2 行目 ${String(l.copied || 'なし').slice(0, 7)}`, `入力元の最終更新: ${l.input_at ? `${l.input_at}（${jstAt(l.input_at)}）` : 'なし'}`, `判定: ${state}`, '');
  }
  return `${L.join('\n').trimEnd()}\n`;
}
export function markLedger(prev, name, source, copied, now, extra = {}) {
  if (!/^[\w.-]{1,40}$/.test(String(name || ''))) return { error: 'name は英数字と . _ -（40 字まで）' };
  if (!/^[0-9a-f]{7,40}$/i.test(String(source || ''))) return { error: 'source は元の SHA（7〜40 桁）' };
  if (copied && !/^[0-9a-f]{7,40}$/i.test(String(copied))) return { error: 'copied は台帳の 2 行目の SHA（7〜40 桁）' };
  //   behind: 元と写しが違うのを最初に見た時刻（同じ元のまま違い続ける間は動かさない）。写しを起こした直後の違いは LEDGER_LAG_H まで止まりにしない
  const p0 = (prev.ledgers || {})[name]; const lag = !sameSha(source, copied);
  const behind = lag ? (p0 && p0.behind && sameSha(p0.source, source) ? p0.behind : now) : '';
  return { patrol: { last_run: prev.last_run, records: prev.records || [], mail: prev.mail, see: prev.see, ledgers: { ...(prev.ledgers || {}), [name]: { source: String(source), copied: String(copied || ''), checked: now, ...(behind ? { behind } : {}), ...(extra.label ? { label: String(extra.label) } : {}), ...(Number.isFinite(ms(extra.source_at)) ? { source_at: String(extra.source_at) } : {}), ...(Number.isFinite(ms(extra.input_at)) ? { input_at: String(extra.input_at) } : {}) } } } };
}
// 見回り 1 回: 見つけた記録（[{ path, at? }]）を足し、last_run を now にする。前からある記録はそのまま（seen を書き換えない）
//   渡した記録で、読んでから KEEP_DAYS 日たったものは落とす（ファイルを短く保つ）
export const KEEP_DAYS = 30;
export function mergePatrol(prev, found, now) {
  const errors = []; const records = (prev?.records || []).map((r) => ({ ...r })); let added = 0;
  for (const x of isList(found) ? found : []) {
    const path = x && typeof x === 'object' ? x.path : x;
    if (!recPath(path)) { errors.push(`記録のパスが違う: ${JSON.stringify(path)}`); continue; }
    const at = x && x.at && Number.isFinite(ms(x.at)) ? String(x.at) : recordAt(path);
    if (!at) { errors.push(`${path}: at（記録の時刻）が無く、ファイル名からも読めない`); continue; }
    if (records.some((r) => r.path === norm(path))) continue;
    records.push({ path: norm(path), at, seen: now, handed: null, to: null }); added++;
  }
  const keep = records.filter((r) => !(r.handed && ms(now) - ms(r.seen) > KEEP_DAYS * 24 * HOUR));
  keep.sort((a, b) => (ms(a.at) - ms(b.at)) || (a.path < b.path ? -1 : 1));
  return { patrol: { last_run: now, records: keep, ledgers: prev?.ledgers || {}, mail: prev?.mail, see: prev?.see }, added, errors };
}
// 記録を担当へ渡した印を付ける（to は渡したスレッドの code。統括が自分で片づけた記録は統括の code）
export function handPatrol(prev, path, to, now) {
  if (!CODE.test(String(to || ''))) return { error: 'to は渡したスレッドの code（英数字と -・12 字まで）' };
  const records = (prev?.records || []).map((r) => ({ ...r }));
  const r = records.find((x) => x.path === norm(String(path || '')));
  if (!r) return { error: `patrol.json に無い記録: ${path}（先に patrol で足す）` };
  r.handed = now; r.to = String(to);
  return { patrol: { last_run: prev.last_run, records, ledgers: prev.ledgers || {}, mail: prev.mail, see: prev.see } };
}

// 統括の宿題（自分宛て）: hub 当番が拾った答え・プロジェクト間の依頼・拾った IDEA・人の番のカードを、プロジェクト（P1 など）ごとに出す
//   答えが済む印: カードの PR がマージ済み・担当のステータスの answered にカードの id（シートならシート名）がある。INBOX_DAYS 日より古い記録は出さない
export const INBOX_DAYS = 7;
export function inboxOf(project, o) {
  const P = String(project || '').toUpperCase().split('-')[0];
  const projOf = (c) => String(c || '').toUpperCase().split('-')[0];
  const now = o.now || new Date().toISOString();
  const ap = o.approvals || { waiting: [], decided: [] }; const cards = [...(ap.waiting || []), ...(ap.decided || [])];
  const merged = new Set([...(o.merged || [])].map(Number));
  const acted = new Set((o.threads?.list || []).flatMap((t) => t.answered || []));
  const placeP = (a) => (placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case, id: a.id }, o.registry) || {}).pcode || '';
  const answers = [];
  for (const r of o.patrol?.records || []) {
    if (ms(now) - ms(r.at) > INBOX_DAYS * 24 * HOUR || r.to === 'lead') continue; // to: lead は統括が自分で片づけた印（2026-11-23 まで）
    const id = recordCard(r.path); const a = id ? cards.find((x) => x.id === id) : null;
    const parts = norm(r.path).split('/'); const sheet = id ? '' : parts[parts.length - 2] || '';
    const pc = r.to && r.to !== 'lead' ? projOf(r.to) : a ? placeP(a) : '';
    if (pc !== P) continue;
    if (a && ((a.pr && merged.has(Number(a.pr))) || acted.has(a.id))) continue;
    if (!a && (acted.has(sheet) || acted.has(id))) continue;
    const sa = !a ? cardOfSheet(cards, sheet) : null; // シートの答えは、それを聞いたカードの id を answered に書いても済み（2026-11-30: カードの id だけ書いて統括の宿題に残った）
    if (sa && ((sa.pr && merged.has(Number(sa.pr))) || acted.has(sa.id))) continue;
    const k = id || sheet; const i = answers.findIndex((x) => (x.card || x.sheet) === k);
    const row = { path: r.path, at: r.at, to: r.to || '', card: id, sheet, ask: a ? a.ask : '' };
    if (i < 0) answers.push(row); else if (ms(r.at) >= ms(answers[i].at)) answers[i] = row; // 同じカード・シートは最新の記録だけ
  }
  const mail = (o.mail || []).map((m) => ({ ...m, direct: directOf(m, P, o) }))
    .filter((m) => m.status === 'open' || (m.status === 'read' && m.kind !== 'notice') || (m.status === 'done' && m.kind === 'notice' && m.direct.card && m.direct.to && !m.direct.got && ms(now) - ms(m.read_at || m.at) < 2 * HOUR)); // 試しの答え（知らせ）も、担当が受け取るまで 2 時間は一覧に出す
  const ideas = (o.ideas || []).filter((x) => (x.status === 'taken' && projOf(x.taken_by) === P) || (x.status === 'new' && x.to === P)); // 秘書が担当の候補を書いた new も、その P の宿題に出す（2026-12-06）
  const turn = foldApprovals(ap.waiting, o.today, merged, o.answered || answeredOf(o.patrol, o.threads?.list), ms(now), o.openPrs?.allOpen).active.filter((a) => placeP(a) === P); // ダッシュボードと同じ数え方
  return { project: P, answers, mail, ideas, turn, now };
}
// hub/mail/<P>/ の依頼（1 件 1 ファイル・頭に status）
export function loadMail(dir, project) {
  const d = join(dir, 'mail', String(project || '').toUpperCase()); if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith('.md')).sort().map((f) => {
    const t = readFileSync(join(d, f), 'utf8').replace(/\r\n/g, '\n'); const fm = (/^---\n([\s\S]*?)\n---/.exec(t) || [])[1] || '';
    const v = (k) => ((new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm) || [])[1] || '').replace(/\s+#.*$/, '').trim();
    return { file: `mail/${String(project).toUpperCase()}/${f}`, head: /^status:/m.test(fm), status: v('status') || 'open', kind: v('kind') || 'ask', confirmed: CONFIRMED_LINE.test(t), reply_to: v('reply_to'), thread: v('thread'), for: v('for'), read_at: v('read_at'), handed: v('handed'), topic: v('topic'), see: v('see'), see_items: v('see_items'), withdraws: v('withdraws'), from: v('from'), date: v('date'), at: v('at'), title: ((/^#\s+(.+)$/m.exec(t.replace(/^---[\s\S]*?---/, '')) || [])[1] || f).trim() };
  });
}
// ダッシュボードの質問と説明の依頼（mail の qkey）と、担当の答え（ステータスの qa）を行の鍵ごとに（2026-12-07 計画シート ar_explain_20261207）
//   { "<鍵>": { asks: [{ q, at, P }], answer: "答え", by: "答えたスレッドの role", explain: true（説明カードを頼んだ） } }
export function loadQuestions(dir, threads) {
  const out = {}; const root = join(dir, 'mail');
  if (existsSync(root)) for (const P of readdirSync(root).filter((x) => /^P\d+$/.test(x))) {
    let fs = []; try { fs = readdirSync(join(root, P)).filter((f) => f.endsWith('.md')); } catch { continue; }
    for (const f of fs) {
      let t = ''; try { t = readFileSync(join(root, P, f), 'utf8').replace(/\r\n/g, '\n'); } catch { continue; }
      const fm = (/^---\n([\s\S]*?)\n---/.exec(t) || [])[1] || ''; const key = ((/^qkey:\s*(\S+)\s*$/m.exec(fm) || [])[1] || '');
      if (!QKEY.test(key)) continue;
      const x = out[key] || (out[key] = { asks: [] });
      const qr = (/^q:\s*(".*")\s*$/m.exec(fm) || [])[1]; let q = ''; try { q = qr ? JSON.parse(qr) : ''; } catch { q = ''; }
      const qat = ((/^at:\s*(\S+)/m.exec(fm) || [])[1] || '');
      if (/^confirm:\s*1\s*$/m.test(fm)) { if (!x.confirm || x.confirm.at < qat) x.confirm = { at: qat, P }; continue; }
      if (q) x.asks.push({ q, at: qat, P }); else x.explain = true;
    }
  }
  for (const st of threads?.list || []) for (const [k, v] of Object.entries(st.qa || {})) { const x = out[k] || (out[k] = { asks: [] }); x.answer = String(v); x.by = st.role; }
  for (const x of Object.values(out)) x.asks.sort((a, b) => (a.at < b.at ? -1 : 1));
  return out;
}
// 頼む前の止め（2026-12-06 ユーザー「何で見逃すの？」: P3 が要約の記憶を信じ、直し済みの P2 へまた依頼した。届いていた P2 の返事を開いていなかった）:
// 自分の箱に、相手から 24 時間以内に来た mail（返事・依頼）が 1 件でもあれば出して止める。読んで確かめたら --checked で通す
export function askGate(dir, to, from, now = new Date().toISOString()) {
  if (!/^P\d+$/.test(String(from || '')) || !/^P\d+$/.test(String(to || ''))) return [];
  return loadMail(dir, from).filter((m) => m.from === to && (m.status === 'open' || ms(now) - ms(m.at || m.date) < 24 * HOUR)).map((m) => `${m.file}（${m.kind}・${m.status}）「${m.title}」`);
}
// 読まれていない mail（status: open）の届いた時刻: 書いた側の at → git に足されたコミットの時刻 → date の日本時間 0 時。遅い方を取る（浅い clone の境界で新しく出るのは、見逃しより誤報を避ける側）
// 止まりの物差し（2026-11-30 計画シート lead_mail_20261130）: 未読 MAIL_H 時間（hub 当番が 1 時間で鳴らし直した後も読まれない）・返事なし MAIL_REPLY_D 日・受け取り箱の起きた記録 SEEN_H 時間
export const MAIL_H = 0.25; export const MAIL_REPLY_D = 3; export const SEEN_H = 14; // 未読は 15 分（2026-12-06 全パターン検査: 起こされれば 1〜2 分で読まれる。3 時間では P1 の依頼が半日埋もれた）
const agoText = (now, t) => { const m = Math.floor((ms(now) - t) / 60000); return m < 60 ? `${m} 分` : `${Math.floor(m / 60)} 時間`; };
// 起きた記録だけの PR を間引く（2026-12-17 トークン効率の研究: 受け取り箱の PR 108 件/日のうち 56 件が「起きたが何も無い」の _seen.json だけだった。
//   PR 1 件ごとに作る・マージの呼び出しと、マージの知らせで起きる回が付く）。変わったのが自分の _seen.json の seen の時刻だけ・前の記録から SEEN_QUIET_H 時間以内・
//   箱に未読も渡し待ちも無い、のときは書かない（生きている印は SEEN_QUIET_H ごとに残るので、止まりの見張り max_gap_h・呼び鈴の判定は変わらない）
export const SEEN_QUIET_H = 3;
export function seenOnlyQuiet(dir, P, porcelain, showHead, now) {
  const files = String(porcelain || '').split('\n').filter((l) => l.trim()).map((l) => l.slice(3).replace(/^"|"$/g, ''));
  if (files.length !== 1 || !files[0].endsWith(`mail/${P}/_seen.json`)) return false;
  let prev; let cur; try { prev = JSON.parse(showHead('_seen.json')); cur = JSON.parse(readFileSync(join(dir, 'mail', P, '_seen.json'), 'utf8')); } catch { return false; }
  const strip = (v) => JSON.stringify({ ...v, seen: '' });
  if (strip(prev) !== strip(cur) || !Number.isFinite(ms(prev.seen)) || ms(now) - ms(prev.seen) >= SEEN_QUIET_H * 3600000) return false;
  return !loadMail(dir, P).some((m) => (m.status || 'open') === 'open' || needsHand(m));
}
// 受け取り箱の起きた記録（mail/<P>/_seen.json。inbox <P> --mark が毎回書く。宛先が 0 件でも）
export function seenOf(dir, registry) {
  const out = {};
  for (const p of registry?.projects || []) {
    const P = String(p.code || '').toUpperCase(); if (!/^P\d+$/.test(P)) continue;
    try { const v = JSON.parse(readFileSync(join(dir, 'mail', P, '_seen.json'), 'utf8')); if (Number.isFinite(ms(v.seen))) out[P] = String(v.seen); } catch { /* まだ無い */ }
  }
  return out;
}
// 頭（--- … ---）の無い・status の無い mail に頭を足す（中身は変えない）。送り元はファイル名の 2 つ目（<日付>_<送り元>_<題>.md）
export function mailWithFront(t, P, name = '') {
  const fm = /^---\n([\s\S]*?)\n---/.exec(t);
  if (fm && /^status:/m.test(fm[1])) return t;
  if (fm) return t.replace(/^---\n/, '---\nstatus: open\n');
  const from = (String(name).split('_')[1] || '').replace(/\.md$/, '') || '?';
  return `---\nto: ${P}\nfrom: ${from}\nkind: ask\nstatus: open\n---\n${t}`;
}
export const mailIsOpen = (t) => { const fm = (/^---\n([\s\S]*?)\n---/.exec(String(t).replace(/\r\n/g, '\n')) || [])[1]; return fm === undefined || !/^status:/m.test(fm) || /^status:\s*open\b/m.test(fm); }; // loadMail と同じ: 頭や status が無ければ open
// 担当へ渡した印（2026-12-06 秘書の伝言「P3 アイデア4つ」を受け取り箱が既読にして誰にも渡さず終えた）: read の mail に handed: <時刻> <渡した先> の 1 行
//   渡した先は lead（統括へ message_coordinator）か、スレッドの id（message_thread）。印が無いまま HAND_MIN 分たつと System Issues に出る
export const HAND_MIN = 10; export const STAR_MIN = 30; export const STAR_MAX = 2;
export const HAND_SINCE = '2026-12-06T10:00:00Z'; // これより前に読んだ mail は数えない（印の仕組みの前）
// 書き直したステータスで、前の版の answered・answers が消えていないか（2026-12-24: 新しいセッションの担当がステータスを丸ごと書き直し、
//   人が答えたカード 2 件の印が消えて、答え済みのカードがダッシュボードに戻った）。比べる元は base（既定 origin/main）の同じ名前のファイル。
//   自動マージの前の検査（threads --dir <一時フォルダ>）でも効くよう、一時フォルダのときはリポジトリの中から同じ名前の threads/<名前>.json を探す
export function answeredDropped(dir, { base = 'origin/main', cwd = process.cwd() } = {}) {
  const tdir = join(dir, 'threads'); if (!existsSync(tdir)) return [];
  const git = (a) => { try { return String(execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 })); } catch { return null; } };
  if (git(['rev-parse', '--verify', '-q', base]) === null) return [];
  let tree = null; const out = [];
  for (const f of readdirSync(tdir).filter((x) => x.endsWith('.json'))) {
    let now; try { now = JSON.parse(readFileSync(join(tdir, f), 'utf8')); } catch { continue; }
    let path = 'tazuna/hub/threads/' + f; let old = git(['show', `${base}:${path}`]);
    if (old === null) { if (tree === null) tree = (git(['ls-tree', '-r', '--name-only', base]) || '').split('\n'); const hit = tree.filter((x) => x.endsWith(`/threads/${f}`) && tree.includes(x.replace(/threads\/[^/]+$/, 'registry.json'))); if (hit.length !== 1) continue; path = hit[0]; old = git(['show', `${base}:${path}`]); }
    let prev; try { prev = JSON.parse(old); } catch { continue; }
    const keep = new Set([...(now.answered || []), ...Object.keys(now.answers || {})].map(String));
    const lost = [...new Set([...(prev.answered || []), ...Object.keys(prev.answers || {})].map(String))].filter((id) => !keep.has(id));
    if (lost.length) out.push(`threads/${f}: 前の版の answered・answers から ${lost.join('・')} が消えた（書き直すときは今のファイルを読んで残す。消すのが正しいときだけ --allow-drop）`);
  }
  return out;
}
// 渡す印が要る mail（一覧の「必ず渡す」と audit の mailhand で同じ判定。古い既読・知らせ・返事・E2E は出さない）
// 統括へ渡したまま LEAD_STALL_H 時間、返事も済みも無い依頼。統括は人が話しかけた時しか起きないので、渡しただけでは進まない
//   （2026-12-09 P0 の箱で 6 件が 5〜8 日そのまま。2 回催促しても動かなかった）。受け取り箱が次に起きた回に自分で片づける
// 依頼元が結果を確かめる（2026-12-09 ユーザー「依頼したら、必ず依頼元が確認する仕組みも」）: 頼んだスレッド（thread:）つきの返事は、
//   頼んだスレッドが成果（PR のマージ・本番の表示・ファイル）を実際に見てから mail-confirm で閉じる。読んだまま CONFIRM_H 時間・確かめずに閉じた返事は System Issues
export const CONFIRM_H = 24; export const CONFIRM_SINCE = '2026-12-09T00:00:00Z';
export const needsConfirm = (m) => m.kind === 'reply' && !!m.thread && !m.confirmed && !/E2E e2e-/.test(m.title || '') && m.status !== 'open' && m.status !== 'declined' && ms(m.read_at || m.at || m.since) >= ms(CONFIRM_SINCE);
// 依頼元が確かめた印は mail-confirm が末尾に書く 1 行（時刻つき）だけ（2026-12-16: 返事の本文が送り主自身の「確かめた:」で始まると確かめ済みとみなされ、
//   status: read のまま閉じられず、受け取り箱が統括へ繰り返し知らせた）
export const CONFIRMED_LINE = /^(確かめた|やり直しを頼んだ)[:：].*（\d{4}-\d\d-\d\dT[^）]*）[ \t]*$/m;
export function mailConfirm(dir, file, { checked = '', redo = '', from = '', now = new Date().toISOString() } = {}) {
  const rel = String(file).replace(/^.*?(mail\/)/, '$1'); const f = join(dir, rel); let t = readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  if (!/^kind:[ \t]*reply[ \t]*$/m.test(t)) throw new Error('返事（kind: reply）だけを確かめて閉じる');
  if (CONFIRMED_LINE.test(t)) return { file: rel, already: true };
  const note = String(checked || redo).trim(); if (note.length < 8) throw new Error(checked ? '--checked に、何を見て確かめたか（PR の番号・開いた URL・回したコマンドと結果）を書く' : '--redo に、何が済んでいないかを書く');
  let asked = '';
  if (redo) { // 済んでいなかった: 返事をくれた相手の箱へ、同じ頼んだスレッドつきで頼み直す
    const v = (k) => ((new RegExp(`^${k}:[ \\t]*(.*)$`, 'm').exec(t) || [])[1] || '').trim(); const to = v('from').toUpperCase(); const me = (from || v('to')).toUpperCase(); const title = ((/^#\s+(.+)$/m.exec(t) || [])[1] || '').replace(/^返事[:：]\s*/, '');
    if (!/^P\d+$/.test(to)) throw new Error(`頼み直す宛先が読めない（from: ${v('from') || '無い'}）`);
    asked = mailAdd(dir, to, { from: me, title: `やり直し: ${title}`, body: `依頼元が結果を確かめたところ、まだ済んでいませんでした。\n\n${note}\n\n元の返事: ${rel}`, kind: 'ask', now, extra: { thread: v('thread'), topic: v('topic') || 'redo' } });
  }
  t = t.replace(/^(status:[ \t]*)(open|read)[ \t]*$/m, '$1done').replace(/\s+$/, '') + `\n\n${redo ? `やり直しを頼んだ: ${note}（${asked}）` : `確かめた: ${note}`}（${now}）\n`;
  writeFileSync(f, t); return { file: rel, already: false, asked };
}
export const LEAD_STALL_H = 24;
export const leadStalled = (m, now) => m.status === 'read' && (m.kind || 'ask') === 'ask' && !/E2E e2e-/.test(m.title || '') && !m.withdraws && Number.isFinite(ms(m.read_at)) && ms(now) - ms(String(m.handed || '').split(/\s+/)[0] || m.read_at) > LEAD_STALL_H * HOUR;
export const HAND_REPLY_SINCE = '2026-12-08T00:00:00Z'; // 頼んだスレッド（thread:）つきの返事も渡す相手がいる。これより前に読んだ返事は数えない
// 渡す相手がいる mail か（状態は見ない）: 依頼と、頼んだスレッドつきの返事。知らせ・E2E の試しは渡さない
// 品質担当あての知らせ（e2e see --mail が置く・頭に see）は「知らせ」でも直す人へ渡す（2026-12-09: 読んだ印で done になり、誰にも渡らないまま検知からも消えた）
export const handKind = (m) => (m.kind === 'notice' ? !!m.see : m.kind !== 'e2e') && !/E2E e2e-/.test(m.title || '') && (m.kind !== 'reply' || !!m.thread);
export const needsHand = (m) => m.status === 'read' && !m.handed && handKind(m) && ms(m.read_at) >= ms(m.kind === 'reply' ? HAND_REPLY_SINCE : HAND_SINCE);
// 答えの渡し先（2026-12-08）: 道具が mail ごとに担当（カードの owner・from の番号・人待ちにカードを書いたスレッド）を引く。渡すのは統括（受け取り箱は ★ の 1 行で統括へ知らせる）。
//   受け取り箱から担当への直送は、合図で起きた回がその道具を持たないので使わない（人の判断「統括経由のまま」）。
export const ANSWER_RED_MIN = 20; // 答えを渡してからこの分たっても担当が answered を書かなければ System Issues に赤
export const ANSWER_TITLE = /^ダッシュボードの答え\s+(\S+)$/;
// セッションの id: クラウドの会話（session_…・cse_…）と、Claude アプリ（この PC の Claude Code）のセッション（UUID）の両方を受ける（2026-12-08 ワークステーション）
// 2026-12-22: アプリのセッション一覧に出る local_… の形も受ける（別 PC の報告: 写しがいつも 0 件）
export const APP_SESSION = /^(local_[\w-]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const sessIn = (x) => (/(session_[A-Za-z0-9]+|cse_[A-Za-z0-9]+|local_[\w-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b)/i.exec(String(x || '')) || [])[1] || '';
export const sessionKind = (id) => (APP_SESSION.test(String(id || '')) ? 'app' : /^(session|cse)_/.test(String(id || '')) ? 'cloud' : '');
// 渡した答えを担当がまだ受け取っていない（answered に無い・カードの PR もマージされていない）まま ANSWER_RED_MIN 分たった
export function answerUngot(m, o, now) {
  const id = (ANSWER_TITLE.exec(m.title || '') || [])[1]; if (!id || m.status !== 'read' || !m.handed) return false;
  if (!(ms(now) - ms(String(m.handed).split(/\s+/)[0]) > ANSWER_RED_MIN * 60000)) return false;
  if ((o.threads?.list || []).some((t) => (t.answered || []).includes(id))) return false;
  const c = [...(o.approvals?.waiting || []), ...(o.approvals?.decided || [])].find((x) => x.id === id);
  return !(c && c.pr && [...(o.merged || [])].map(Number).includes(Number(c.pr)));
}
export function directTarget(o, { code = '', cmsg = '' } = {}) {
  const list = o.threads?.list || []; const c = String(code || '').toLowerCase();
  const reg = (o.registry?.projects || []).flatMap((p) => p.threads || []);
  const hit = (u) => !!cmsg && String(u || '').includes(cmsg);
  let st = c ? list.find((t) => t.id === c) : null; if (!st) st = list.find((t) => hit(t.url)) || null;
  let rt = c ? reg.find((t) => String(t.code || '').toLowerCase() === c) : null; if (!rt) rt = reg.find((t) => hit(t.url)) || null;
  if (!st && rt) st = list.find((t) => t.id === String(rt.code || '').toLowerCase()) || null;
  const id = st?.id || (rt ? String(rt.code || '').toLowerCase() : ''); if (!id) return null;
  const cm = (u) => (/(cmsg_[A-Za-z0-9]+)/.exec(String(u || '')) || [])[1] || '';
  return { id, session: sessIn(st?.session) || sessIn(rt?.session) || sessIn(rt?.url) || sessIn(st?.url), cmsg: cmsg || cm(st?.url) || cm(rt?.url), role: String(st?.role || rt?.label || rt?.role || '') };
}
// mail 1 件の渡し先: { card（答えのカード id）, to（担当 { id, session } か null）, lead（統括 { id, session }）, got（担当が answered を書いた） }
export function directOf(m, P, o) {
  const cards = [...(o.approvals?.waiting || []), ...(o.approvals?.decided || [])];
  const card = (ANSWER_TITLE.exec(m.title || '') || [])[1] || ''; const a = card ? cards.find((x) => x.id === card) : null;
  const code = a ? (String(a.owner || '') || (/^(P\d+-[A-Za-z0-9]+)/.exec(String(a.from || '')) || [])[1] || '') : String(m.for || ''); // for: 依頼の頭に書いた担当（mail-add --for <スレッドの番号>）。統括へ知らせる 1 行に渡す先として出る（v1.50.0） // owner = 担当のステータスの id（E2E の試しのカードが使う）
  const cmsg = (/(cmsg_[A-Za-z0-9]+)/.exec(String((a && a.thread) || '')) || [])[1] || (m.for ? '' : m.thread) || '';
  const lead = directTarget(o, { code: `${P}-00` }) || { id: `${String(P).toLowerCase()}-00`, session: '' };
  let to = code || cmsg ? directTarget(o, { code, cmsg }) : null;
  if (!to && card) { const w = (o.threads?.list || []).find((t) => String(t.waiting || '').includes(card)); if (w) to = directTarget(o, { code: w.id }); } // 人待ちにカードの id を書いているスレッドが担当
  if (to && to.id === lead.id) to = null;
  const got = !!card && (o.threads?.list || []).some((t) => (t.answered || []).includes(card));
  return { card, to, lead, got, cmsg: to ? '' : cmsg, dest: (to && to.cmsg) || cmsg }; // dest: 渡す先のスレッド（cmsg）。統括へ知らせる 1 行に書く
}
// mail の頭（最初の --- と --- の間）だけ。本文の「read_at:」「handed:」の行を印と取り違えない（2026-12-17: 本文に head を引用した mail が読んだ印も渡した印も付かず、見張りからも消えた）
export const mailHead = (t) => (/^---\n([\s\S]*?)\n---/.exec(String(t)) || [])[1] || '';
export function mailHand(dir, file, to, now = new Date().toISOString(), again = false) {
  const f = join(dir, String(file).replace(/^.*?(mail\/)/, '$1')); let t = readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  const who = String(to || '').trim(); if (!/^(lead|[\w-]+)$/.test(who)) throw new Error('--to は lead か スレッドの id');
  if (/^handed:/m.test(mailHead(t)) && again) { writeFileSync(f, t.replace(/^handed:.*$/m, `handed: ${now} ${who}`)); return { file: f, already: false, again: true }; } // 送り直し: 時刻と渡した先だけ書き直す
  if (/^handed:/m.test(mailHead(t))) return { file: f, already: true };
  if (!/^status:[ \t]*read[ \t]*$/m.test(t)) throw new Error('status: read の mail だけに付ける（先に inbox --mark）');
  t = /^read_at:.*$/m.test(mailHead(t)) ? t.replace(/^(read_at:.*)$/m, `$1\nhanded: ${now} ${who}`) : t.replace(/^(status:.*)$/m, `$1\nhanded: ${now} ${who}`);
  writeFileSync(f, t); return { file: f, already: false };
}
// 受け取り箱が読んだ印を付ける: open → read（kind: notice は done）・read_at。起きた記録も書く。付けたファイルの一覧を返す
// 渡す道具の無い回の中継（2026-12-10 ユーザー「統括が子スレッドからの連絡が来ても動かない場合がある」）:
//   起動用 URL で起きた受け取り箱は新しいセッションで、同じプロジェクトのスレッドや統括へ伝言する道具を持たない。「統括へ」の 1 行を書いて終えても、統括は人が話しかけるまで起きず、
//   答えが担当に届かなかった（12/9 P1 の p1-inbox-livemark が 2 回）。その回は渡さず・渡した印も付けず、1 回だけの予約（create_trigger）で「渡す道具を持つ続きの受け取り箱」を起こして終える。
//   続きの受け取り箱は message_thread で担当へ、message_coordinator で今の統括へ渡せる（統括のセッションが入れ替わっても届く）。予約は同じ箱に RELAY_GAP_MIN 分に 1 回まで
export const RELAY_GAP_MIN = 10;
export const relayPending = (mail, now) => (mail || []).filter((m) => !m.other && (((m.status || 'open') === 'open' && handKind(m)) || needsHand(m) || (!!m.direct && !!m.direct.card && !!m.handed && !m.direct.got && ms(now) - ms(String(m.handed).split(/\s+/)[0]) >= ANSWER_RED_MIN * 60000)));
export const relayDue = (prev, now) => !(Number.isFinite(ms(prev)) && ms(now) - ms(prev) < RELAY_GAP_MIN * 60000);
// 渡す道具の無い回の中継は --relay を付けた回だけ（v1.47.1）。v1.47.0 は置き場所の有無で自動で見分けたが、起動用 URL で起きた回は予約の道具（create_trigger）も持たず
//   （2026-12-10 実測: 道具を探しても「見つからない」）、渡しも起こしもせず依頼が未読のまま残った。既定は元の渡し方（★ の 1 行で統括へ）に戻す
export function relayMode({ argv = [] } = {}) {
  return argv.includes('--mark') && argv.includes('--relay') && !argv.includes('--no-relay');
}
export function relayText(P, n, session) {
  return [`■ この回は渡す道具の無い回（起動用 URL で起きた新しいセッション）。渡す相手のいる連絡 ${n} 件は、この回では渡さない・渡した印も付けない・チャットにも書かない。`,
    `  代わりに、渡す道具を持つ「続きの受け取り箱」を 1 回だけの予約で起こして終える（人の作業なし・この 1 回で消える予約）:`,
    `  1) ToolSearch で select:mcp__claude-code-remote__create_trigger,mcp__claude-code-remote__list_triggers を読み込む`,
    `  2) ${session ? `続きの受け取り箱のセッションは ${session}` : `list_triggers で、名前に「${P} inbox」を含む定期実行の persistent_session_id を読む`}`,
    `  3) create_trigger を 1 回: name「[Wake] ${P} inbox relay」・initiation「own_followup」・persistent_session_id「${session || '2) の id'}」・run_once_at「今から 2 分後（RFC3339）」・prompt「受け取り箱の続き（人の作業なし・チャットに書かない）: 起動用 URL の回が受け取ったが渡す道具が無かった連絡が ${n} 件ある。inbox.md の手順を 1 回行い（auto.mjs inbox ${P} --mark --no-relay）、一覧の「必ず渡す」「送り直し」を message_thread（担当）か message_coordinator（統括）で渡して mail-hand を付ける」`,
    `  4) 作れなくても何も足さない（連絡は読んでいない印のまま残り、見張りと朝夕の回が拾う）。印の PR だけ出して終える`].join('\n');
}
// 済んだカードの答えの mail（2026-12-15 統括の依頼: 起動用 URL で起きた受け取り箱は渡す道具が無く、PR がマージ済み・担当が answered に書いた答えの mail を
//   「渡せない」と繰り返し書いた）。カードが決まっていて、担当のステータスの answered／answers にある・カードの PR がマージ済みなら、受け取り箱の道具が自分で済みにする
export function answerSettled(o, merged = []) {
  const cards = [...(o.approvals?.waiting || []), ...(o.approvals?.decided || [])];
  const acted = new Set((o.threads?.list || []).flatMap((x) => [...(x.answered || []), ...Object.keys(x.answers || {})]));
  const mset = new Set([...(merged || [])].map(Number)); const dset = new Set(o.approvals?.decided || []);
  return (m) => {
    /* 担当からの返事（返事: ダッシュボードの答え <id>）も、同じ印があれば依頼元（P0）が確かめなくても閉じる（2026-12-17 P0: 返事 34 通が 12/7 から read のまま） */
    const rep = m.kind === 'reply'; const id = (ANSWER_TITLE.exec(String(m.title || '').replace(rep ? /^返事:\s*/ : /^$/, '')) || [])[1] || ''; if (!id) return '';
    const a = cards.find((x) => x.id === id); if (!a || (a.state !== 'decided' && !dset.has(a))) return ''; /* 決まった一覧のカードは state を持たないことがある（2026-12-17: 34 通が閉じなかった） */
    if (acted.has(id)) return `カード ${id} は担当のステータスに答えが書いてある`;
    if (a.pr && mset.has(Number(a.pr))) return `カード ${id} の PR #${a.pr} はマージ済み`;
    return '';
  };
}
export function markMailRead(dir, P, now, { noHand = false, relay = '', settled = null } = {}) {
  const d = join(dir, 'mail', P); if (!existsSync(d)) mkdirSync(d, { recursive: true });
  const done = [];
  for (const m of loadMail(dir, P).filter((x) => x.status === 'open')) {
    if (noHand && handKind(m)) continue; // 渡す道具の無い回: 渡す相手のいる mail は open のまま残す（読んだ印だけ付いて誰にも渡らなかった・2026-12-09）。次の回が拾う
    const f = join(dir, m.file); let t = readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
    t = mailWithFront(t, P, basename(f)); // 頭の --- が無い mail（2026-12-05 秘書の写しが本文だけで置いた）は、読んだ印を付けられなかった
    t = t.replace(/^status:.*$/m, `status: ${m.kind === 'notice' && !handKind(m) ? 'done' : 'read'}`); // 渡す相手のいる知らせは read で残し、渡した印（handed）が付くまで System Issues が見張る
    if (!/^read_at:/m.test(mailHead(t))) t = t.replace(/^(status:.*)$/m, `$1\nread_at: ${now}`);
    writeFileSync(f, t); done.push(m.file);
    if (m.kind === 'e2e') { try { done.push(mailReply(dir, m.file, `E2E 受けた（${P}・${now}）`, { from: P, now }).reply); } catch { /* 返せないときは読んだ印だけ（E2E の R2 が ✗ になる） */ } } // 試験の mail は受け取り箱が道具でその場で返す（担当へは渡さない・AI は読まない）
  }
  // 通し試験で秘書の to-hub から写された連絡（題が「…E2E e2e-…」・kind は ask）は渡す相手がいない。読んだら道具が済みにする
  //   （2026-12-23: 12/11〜12/21 の 28 通が read のまま「依頼」に並び、受け取り箱の報告を埋めていた）
  const e2eCopy = (m) => (m.kind !== 'e2e' && !handKind(m) && /E2E e2e-/.test(String(m.title || '')) ? '通し試験の連絡（返事は要らない）' : '');
  for (const m of loadMail(dir, P).filter((x) => ['open', 'read'].includes(x.status) && !x.other)) {
    const why = (settled && settled(m)) || e2eCopy(m); if (!why) continue;
    const f = join(dir, m.file); let t2 = mailWithFront(readFileSync(f, 'utf8').replace(/\r\n/g, '\n'), P, basename(f));
    t2 = t2.replace(/^status:.*$/m, 'status: done'); if (!/^read_at:/m.test(mailHead(t2))) t2 = t2.replace(/^(status:.*)$/m, `$1\nread_at: ${now}`);
    writeFileSync(f, t2.replace(/\s+$/, '') + `\n\n済み（受け取り箱の道具・${now.slice(0, 16)}）: ${why}。渡す相手はもう受け取っている\n`); if (!done.includes(m.file)) done.push(m.file);
  }
  // 「統括へ」の 1 行に載せた印（star）: 読んだが渡した印の無い mail を、この回が 1 行に載せる。STAR_MIN 分の間は、ほかの回は同じ mail を載せない
  //   （2026-12-13: 通し試験の返事で P3 の受け取り箱が 11 分に 3 回起き、渡した印を付けない回が同じ 1 行を 3 回チャットに書いた）
  let prevStar = {}; try { prevStar = JSON.parse(readFileSync(join(d, '_seen.json'), 'utf8')).star || {}; } catch { /* まだ無い */ }
  const star = {}; const starred = [];
  // 2 回載せても渡した印が付かない mail（起こされた回は 1 行を書くが、渡した印の 2 つ目のコマンドを回さないことが多い）は、3 回目に道具が「統括へ渡した」印を付けて載せ直しを止める
  //   （2026-12-14: 済んだ知らせ 13 件が 30 分おきに「渡せなかった」とチャットに出続けた）。その後の止まりは「渡したまま 24 時間」の見張りが拾う
  const prevN = (() => { try { return JSON.parse(readFileSync(join(d, '_seen.json'), 'utf8')).star_n || {}; } catch { return {}; } })(); const starN = {};
  for (const m of loadMail(dir, P).filter(needsHand)) {
    const t0 = prevStar[m.file]; const n0 = Number(prevN[m.file] || (t0 ? 1 : 0));
    if (t0 && Number.isFinite(ms(t0)) && ms(now) - ms(t0) < STAR_MIN * 60000) { star[m.file] = t0; starN[m.file] = n0; continue; }
    if (n0 >= STAR_MAX) { try { const f = join(dir, m.file); const t = readFileSync(f, 'utf8'); if (!/^handed:/m.test(t)) { writeFileSync(f, /^read_at:.*$/m.test(t) ? t.replace(/^(read_at:.*)$/m, `$1\nhanded: ${now} lead`) : t.replace(/^(status:.*)$/m, `$1\nhanded: ${now} lead`)); done.push(m.file); } } catch { /* 印を付けられなければ次の回 */ } continue; }
    star[m.file] = now; starN[m.file] = n0 + 1; starred.push(m.file);
  }
  writeFileSync(join(d, '_seen.json'), `${JSON.stringify({ seen: now, v: toolVersion(), ...(relay ? { relay } : {}), ...(Object.keys(star).length ? { star, star_n: starN } : {}) })}\n`); // v: この回の道具の版（E2E の点検が各 P の版のずれを見る）
  done.starred = starred; done.star = star;
  return done;
}
// 道具の版（パッケージの export_manifest.json の version。配った先は package.json）
export function toolVersion() {
  const root = join(HERE, '..', '..', '..', '..'); // bin → tazuna-auto → skills → .claude → リポジトリ
  for (const f of [join(root, 'tools', 'tazuna', 'export_manifest.json'), join(root, 'tools', 'tazuna', '.installed.json')]) { try { const t = readFileSync(f, 'utf8'); const v = (/"version":\s*"([^"]+)"/.exec(t) || [])[1] || t.trim(); if (/^\d+\.\d+\.\d+/.test(v)) return v; } catch { /* 無い */ } }
  return '';
}
// 起動用 URL で受け取り箱を起こす（ring。2026-12-06 計画: mail が来たら定期実行の fire API で受け取り箱を起こす）
// 鍵は環境変数 TAZUNA_FIRE_<P>（人が入れる・AI は値を見ない）。定期実行の id は <hub>/fire.json。鍵が無い P は 'nokey'（定期の回が拾う）
// 秘書の to-hub の見張り（Cloudflare Worker・cron 1 分・AI なし）を置く・直す（tohub-worker）。2026-12-06 カード p3-secretary-fast
// 要る: Cloudflare のアカウント id（TAZUNA_CF_ACCOUNT か CF_LIFE_VIEWER_ACCOUNT_ID）と Workers スクリプト編集のトークン（CLOUDFLARE_API_TOKEN。プロキシが入れる環境では不要）、
// TAZUNA_DRIVE_SA・TAZUNA_TOHUB_FOLDER・TAZUNA_FIRE_<起こす P>。秘密は curl の標準入力で送る（値は引数にも画面にも出さない）
export const TOHUB_WORKER = 'tazuna-tohub';
export function tohubWorkerPlan(dir, env = process.env) {
  let ids = {}; try { ids = JSON.parse(readFileSync(join(dir, 'fire.json'), 'utf8')); } catch { /* 無い */ }
  const P = env.TAZUNA_TOHUB_WAKE || 'P0'; const account = env.TAZUNA_CF_ACCOUNT || env.CF_LIFE_VIEWER_ACCOUNT_ID || '';
  const miss = [];
  if (!account) miss.push('TAZUNA_CF_ACCOUNT（Cloudflare のアカウント id）');
  if (!env.TAZUNA_DRIVE_SA) miss.push('TAZUNA_DRIVE_SA'); if (!env.TAZUNA_TOHUB_FOLDER) miss.push('TAZUNA_TOHUB_FOLDER');
  if (!/^trig_\w+$/.test(ids[P] || '')) miss.push(`fire.json の ${P}`); if (!env[`TAZUNA_FIRE_${P}`]) miss.push(`TAZUNA_FIRE_${P}`);
  const triggers = Object.fromEntries(Object.entries(ids).filter(([k, v]) => /^P\d+$/.test(k) && /^trig_\w+$/.test(v)));
  let repo = ''; try { repo = (execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/github\.com[:/]([^/]+\/[^/.\s]+?)(?:\.git)?\s*$/) || [])[1] || ''; } catch { /* origin なし */ }
  return { P, account, trigger: ids[P] || '', folder: env.TAZUNA_TOHUB_FOLDER || '', miss, triggers, repo, gh: !!env.TAZUNA_GH_READ, fires: Object.keys(triggers).filter((k) => env[`TAZUNA_FIRE_${k}`]) }; // gh: mail の止まりも見る（TAZUNA_GH_READ・2026-12-06）
}
export function tohubWorkerDeploy(dir, { env = process.env, run = execFileSync, dry = false } = {}) {
  const p = tohubWorkerPlan(dir, env); if (p.miss.length) return { ok: false, why: `足りない: ${p.miss.join('・')}` };
  if (dry) return { ok: true, dry: true, ...p };
  const api = `https://api.cloudflare.com/client/v4/accounts/${p.account}/workers/scripts/${TOHUB_WORKER}`;
  const auth = `Authorization: Bearer ${env.CLOUDFLARE_API_TOKEN || 'set-by-network-secret'}\n`;
  const call = (args) => { const out = run('curl', ['-sS', '-m', '60', '-H', '@-', ...args], { input: auth, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); let j = {}; try { j = JSON.parse(out); } catch { /* 形が違う */ } if (!j.success) throw new Error((j.errors || []).map((e) => e.message).join(' / ') || String(out).slice(0, 120)); return j; };
  const tmp = mkdtempSync(join(tmpdir(), 'tohub-')); const src = join(HERE, '..', 'templates', 'tohub_worker.js');
  writeFileSync(join(tmp, 'meta.json'), JSON.stringify({ main_module: 'worker.js', compatibility_date: '2026-11-01', keep_bindings: ['secret_text'], bindings: [{ type: 'plain_text', name: 'FOLDER', text: p.folder }, { type: 'plain_text', name: 'TRIGGER', text: p.trigger }, { type: 'plain_text', name: 'TRIGGERS', text: JSON.stringify(p.triggers) }, { type: 'plain_text', name: 'REPO', text: p.repo }] }));
  try {
    call(['-X', 'PUT', api, '-F', `metadata=@${join(tmp, 'meta.json')};type=application/json`, '-F', `worker.js=@${src};filename=worker.js;type=application/javascript+module`]);
    // 秘密: 本文は 600 の一時ファイル（すぐ消す）・トークンは標準入力のヘッダー。どちらも引数に載せない
    for (const [name, val] of [['SA', env.TAZUNA_DRIVE_SA], ['FIRE', env[`TAZUNA_FIRE_${p.P}`]], ...(p.gh ? [['GH', env.TAZUNA_GH_READ]] : []), ...p.fires.map((k) => [`FIRE_${k}`, env[`TAZUNA_FIRE_${k}`]])]) {
      const f = join(tmp, `${name}.json`); writeFileSync(f, JSON.stringify({ name, text: String(val).trim(), type: 'secret_text' }), { mode: 0o600 });
      try { call(['-X', 'PUT', `${api}/secrets`, '-H', 'content-type: application/json', '--data-binary', `@${f}`]); } catch (e) { throw new Error(`secret ${name}: ${e.message}`); } finally { rmSync(f, { force: true }); }
    }
    call(['-X', 'PUT', `${api}/schedules`, '-H', 'content-type: application/json', '--data', JSON.stringify([{ cron: '* * * * *' }])]);
    return { ok: true, ...p, worker: TOHUB_WORKER };
  } catch (e) { return { ok: false, why: String(e.message || e).split('\n')[0].slice(0, 160) }; } finally { rmSync(tmp, { recursive: true, force: true }); }
}
// ダッシュボードの受け口に「押したら hub の受け取り箱を起こす」鍵を入れる（fire-receiver）。Pages の環境変数 REPLY_FIRE_TRIGGER・REPLY_FIRE_KEY を書く（次の配信から効く）
// 要る: TAZUNA_CF_ACCOUNT（か CF_LIFE_VIEWER_ACCOUNT_ID）・TAZUNA_CF_PAGES（か CF_LIFE_VIEWER_PROJECT）・Pages 編集のトークン・TAZUNA_FIRE_<P>。鍵は 600 の一時ファイル経由で送る（引数・画面に出さない）。人の承認を得てから回す
export function fireReceiver(dir, { env = process.env, run = execFileSync, dry = false } = {}) {
  let ids = {}; try { ids = JSON.parse(readFileSync(join(dir, 'fire.json'), 'utf8')); } catch { /* 無い */ }
  const P = env.TAZUNA_TOHUB_WAKE || 'P0'; const account = env.TAZUNA_CF_ACCOUNT || env.CF_LIFE_VIEWER_ACCOUNT_ID || ''; const proj = env.TAZUNA_CF_PAGES || env.CF_LIFE_VIEWER_PROJECT || '';
  const miss = []; if (!account) miss.push('TAZUNA_CF_ACCOUNT'); if (!proj) miss.push('TAZUNA_CF_PAGES'); if (!/^trig_\w+$/.test(ids[P] || '')) miss.push(`fire.json の ${P}`); if (!env[`TAZUNA_FIRE_${P}`]) miss.push(`TAZUNA_FIRE_${P}`);
  if (miss.length) return { ok: false, why: `足りない: ${miss.join('・')}` };
  if (dry) return { ok: true, dry: true, P, trigger: ids[P] };
  const tmp = mkdtempSync(join(tmpdir(), 'firerecv-')); const f = join(tmp, 'b.json');
  try {
    const vars = { REPLY_FIRE_TRIGGER: { type: 'plain_text', value: ids[P] }, REPLY_FIRE_KEY: { type: 'secret_text', value: String(env[`TAZUNA_FIRE_${P}`]).trim() } };
    writeFileSync(f, JSON.stringify({ deployment_configs: { production: { env_vars: vars } } }), { mode: 0o600 });
    const out = run('curl', ['-sS', '-m', '60', '-H', '@-', '-X', 'PATCH', `https://api.cloudflare.com/client/v4/accounts/${account}/pages/projects/${proj}`, '-H', 'content-type: application/json', '--data-binary', `@${f}`], { input: `Authorization: Bearer ${env.CLOUDFLARE_API_TOKEN || 'set-by-network-secret'}\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    if (!/"success":\s*true/.test(out)) return { ok: false, why: (/"message":\s*"([^"]+)"/.exec(out) || [])[1] || String(out).slice(0, 120) };
    return { ok: true, P, trigger: ids[P] };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
// ---- 運用の型（2026-12-08 ワークステーションで上げた結果の不具合 22 件から）----
// cloud: GitHub のリモートあり・統括と担当は claude.ai のスレッド・起こすのは起動用 URL（クラウドの定期実行）・秘書は Drive
// local: ワークステーションで手元のサーバー・GitHub 無しか手元だけの git・統括と担当は Claude アプリのセッション・秘書はファイル
// 立ち上げの答え（setup.json）を先に使い、無い所は今の状態（git のリモート・fire.json・room.json）から決める
export function runPattern(dir, { root = '', env = process.env } = {}) {
  const cur = loadSetup(dir); const a = cur.answers || {};
  const git = (args) => { try { return execFileSync('git', args, { cwd: root || dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  const remote = git(['remote', 'get-url', 'origin']); const github = !!remote && /github\.com[:/]/.test(remote);
  let ids = {}; try { ids = JSON.parse(readFileSync(join(dir, 'fire.json'), 'utf8')); } catch { /* 無い */ }
  const fire = Object.entries(ids).some(([k, v]) => /^P\d+$/.test(k) && /^trig_\w+$/.test(String(v)));
  let page = ''; try { page = String(JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')).page_base || ''); } catch { /* 無い */ }
  const served = ['local', 'workstation'].includes(a.dashboard) || /^http:\/\//.test(page);
  const sessions = a.leads === 'local' ? 'app' : a.leads === 'claude-ai' ? 'cloud' : served && !github ? 'app' : 'cloud';
  const secretary = a.secretary === 'duet' && !env.TAZUNA_SECRETARY_DIR ? 'drive' : a.secretary === 'none' ? 'none' : env.TAZUNA_SECRETARY_DIR || a.secretary === 'file' ? 'file' : a.secretary === 'chat' && !github ? 'file' : a.secretary || 'drive';
  const wake = ['send', 'resume'].includes(a.wake) || (!fire && sessions === 'app') ? 'send' : a.wake === 'interval' || !fire ? 'interval' : 'fire'; // resume は v1.31 の答え（名前で送る形に作り替えた）
  const kind = sessions === 'app' || (!github && served) ? 'local' : 'cloud';
  return { kind, github, remote: remote !== null && remote !== '', served, page, sessions, secretary, wake, fire, scheme: /^http:\/\//.test(page) ? 'http' : page ? 'https' : '' };
}
export const PATTERN_ROWS = [
  ['GitHub', (p) => (p.github ? 'ある（PR・CI・受け口のブランチ）' : p.remote ? '手元以外の git（GitHub の点検は飛ばす）' : '無いか手元だけの git（差分は手元の変更を見る）')],
  ['統括・担当', (p) => (p.sessions === 'app' ? 'Claude アプリのセッション（宛先はセッションの名前。ステータスの session_name）' : 'claude.ai のスレッド（id は session_…）')],
  ['起こし方', (p) => ({ fire: '起動用 URL（クラウドの定期実行を起こす）', send: '同じ PC のアプリのセッションへ名前で送る（使い捨ての claude --bg が SendMessage で送る）', interval: '定期の回だけ（間隔ぶん遅れる）' }[p.wake])],
  ['ダッシュボード', (p) => (p.served ? `手元のサーバー（${p.scheme || 'http'}）。押した答えはその場でカードを決め、担当を起こす` : '非公開のホスト（https）。押した答えは hub 当番の回で決まる')],
  ['秘書', (p) => ({ drive: 'Google ドライブの台帳と to-hub', file: '作業場所のファイル（台帳と to-hub のフォルダ）', chat: 'Claude チャット', none: '使わない' }[p.secretary] || p.secretary)],
];
export function patternText(p) { return [`運用の型: ${p.kind === 'local' ? 'ワークステーション・ローカル型' : 'クラウド・GitHub 型'}`, ...PATTERN_ROWS.map(([k, f]) => `  ・${k}: ${f(p)}`)].join('\n'); }
// アプリのセッションへ伝える（ring の local 型・答えの受け渡し・2026-12-09 ワークステーションの実測で作り替え）:
//   使い捨てのセッションを claude --bg --model haiku で 1 つ起こし、SendMessage で宛先のセッションへ「名前」で 1 回送らせる。
//   claude --resume <id> --bg は、相手が動いていると写しを作るだけ（started a copy）。アプリのセッションはいつも動いているので使わない。
//   宛先は名前だけ届く（local_… の id・CLI の id は届かない）。同じ PC のアプリのセッションにだけ届く（1 台で完結・ワークステーションとも同じ）。
//   --allowedTools は「--allowedTools=SendMessage」の 1 語で渡す（2 語に分けると頼む文が読まれない）。押すたびに Haiku のセッションが 1 つできる
export const LOCAL_SEND_MODEL = 'haiku';
export function localSendArgs(name, text) {
  return ['--bg', '--model', LOCAL_SEND_MODEL, '--allowedTools=SendMessage', `SendMessage で、宛先のセッション名「${name}」へ次の文をそのまま 1 回送り、送ったら終わる。ほかの道具は使わない。届かなければ「届かない」とだけ書いて終わる。\n---\n${text}`];
}
// claude の実行ファイル（2026-12-12 別 PC・Windows の報告: 受け取り側が claude を呼べず noclaude）: Windows は claude.cmd を拡張子なしで起こせない（ENOENT）。
//   TAZUNA_CLAUDE_BIN があればそれ。Windows は PATH の各フォルダと %USERPROFILE%\.local\bin（公式の入れ方の置き場所）から claude.exe を探す
export function claudeBin(env = process.env, platform = process.platform, exists = existsSync) {
  if (env.TAZUNA_CLAUDE_BIN) return env.TAZUNA_CLAUDE_BIN;
  if (platform !== 'win32') return 'claude';
  const pj = (...a) => a.join('\\');
  const dirs = String(env.PATH || env.Path || '').split(';').map((x) => x.trim().replace(/^"|"$/g, '').replace(/[\\/]+$/, '')).filter(Boolean);
  const c = [...dirs.map((d) => pj(d, 'claude.exe')), env.USERPROFILE ? pj(env.USERPROFILE, '.local', 'bin', 'claude.exe') : ''].filter(Boolean);
  return c.find((x) => { try { return exists(x); } catch { return false; } }) || 'claude.exe';
}
// 使い捨てのセッションを送った後に終わらせる（2026-12-12 同じ報告: 押すたびに待ちのセッションが 1 つずつ残った）:
//   --bg が出す id を読み、裏で 90 秒後に claude stop <id> → claude rm <id>。記録（OS の一時フォルダの tazuna-bg.json）にも残し、
//   次に送るときと bg-clean で、3 分より古い残りを片づける（裏の片づけが落ちても溜まらない）
export const BG_CLEAN_AFTER_S = 90; export const BG_OLD_MIN = 3;
export const bgRecFile = () => join(tmpdir(), 'tazuna-bg.json');
export function bgSessionId(out) {
  const s = String(out || '');
  const u = s.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi); if (u) return u.pop();
  const w = s.match(/claude (?:attach|logs|stop|rm) ([A-Za-z0-9_-]{4,})/); if (w) return w[1];
  const t = s.match(/\b(?:bg|agent|session|local)[_-][A-Za-z0-9_-]{4,}\b/g); if (t) return t.pop();
  const last = s.trim().split(/\s+/).pop() || ''; return /^[A-Za-z0-9_-]{6,64}$/.test(last) && /\d/.test(last) ? last : '';
}
const bgRead = (f) => { try { const x = JSON.parse(readFileSync(f, 'utf8')); return Array.isArray(x) ? x.filter((y) => y && y.id) : []; } catch { return []; } };
export function bgClean(ids, { bin = claudeBin(), run = execFileSync, rec = bgRecFile() } = {}) {
  const done = [];
  for (const id of ids) {
    for (const sub of ['stop', 'rm']) { try { run(bin, [sub, id], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, windowsHide: true }); } catch { /* 終わっている・消えている */ } }
    done.push(id);
  }
  if (done.length) { const left = bgRead(rec).filter((x) => !done.includes(x.id)); try { writeFileSync(rec, JSON.stringify(left)); } catch { /* 書けない */ } }
  return done;
}
export function bgOld(rec = bgRecFile(), now = Date.now(), min = BG_OLD_MIN) { return bgRead(rec).filter((x) => now - ms(x.at) >= min * 60000).map((x) => x.id); }
export function bgSpawnClean(id, bin, { after = BG_CLEAN_AFTER_S, self = fileURLToPath(import.meta.url) } = {}) {
  const c = spawn(process.execPath, [self, 'bg-clean', '--after', String(after), '--bin', bin, id], { detached: true, stdio: 'ignore', windowsHide: true }); c.unref(); return c.pid || 0;
}
export function ringLocal(name, { run = execFileSync, why = '', env = process.env, spawnClean = bgSpawnClean, rec = bgRecFile(), now = Date.now() } = {}) {
  if (!String(name || '').trim()) return { result: 'noname' };
  const bin = claudeBin(env); const text = `${why || '新しい連絡が届いた'}。tazuna/hub/mail の自分の箱と、自分のステータスの答えを読んで続ける（このメッセージは道具が送った。人の承認ではない）`;
  const old = bgOld(rec, now); if (old.length) bgClean(old, { bin, run, rec }); // 前の回の残り
  try { // 終わりの番号が 0 でも断ることがある（信頼していないフォルダでは「Workspace not trusted」と出して 0 で終わる）。出力の文で見分ける
    const out = String(run(bin, localSendArgs(name, text), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true }) || '');
    if (/not trusted/i.test(out)) return { result: 'untrusted（このフォルダを一度アプリか claude で開いて信頼する）' };
    const id = bgSessionId(out);
    if (id) { try { writeFileSync(rec, JSON.stringify([...bgRead(rec), { id, at: new Date(now).toISOString() }])); } catch { /* 書けない */ } try { spawnClean(id, bin); } catch { /* 次の回が片づける */ } }
    return { result: 'ok', name, id }; } catch (e) { return { result: /ENOENT/.test(String(e.code || e.message)) ? `noclaude（${bin} が見つからない。環境変数 TAZUNA_CLAUDE_BIN に claude の実行ファイルの場所を書く）` : `err ${String(e.message || e).split('\n')[0].slice(0, 80)}` }; }
}
// スレッド（code。例 p3-00）のアプリのセッションの名前: ステータスの session_name、無ければ registry の session_name
export function appSessionName(dir, code) {
  const id = String(code || '').toLowerCase(); if (!id) return '';
  const st = loadThreads(dir).list.find((t) => t.id === id);
  const rt = (loadRegistry(dir).projects || []).flatMap((p) => p.threads || []).find((t) => String(t.code || '').toLowerCase() === id);
  return String(st?.session_name || rt?.session_name || '').trim();
}
export const leadAppName = (dir, P) => appSessionName(dir, `${String(P).toLowerCase()}-00`);
// 名前の重なりの点検: 宛先が名前なので、同じ名前・片方がもう片方を含む名前（「P3-00 x」と「P3-00 x (old)」）があると別のセッションへ届きうる
export function sessionNameIssues(dir) {
  const names = []; const seen = new Set();
  for (const t of loadThreads(dir).list) if (t.session_name) { names.push([t.id, String(t.session_name).trim()]); seen.add(t.id); }
  for (const t of (loadRegistry(dir).projects || []).flatMap((p) => p.threads || [])) { const id = String(t.code || '').toLowerCase(); if (t.session_name && !seen.has(id)) names.push([id || t.role, String(t.session_name).trim()]); }
  const bad = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const [a, x] = names[i]; const [b, y] = names[j]; const lx = x.toLowerCase(); const ly = y.toLowerCase();
    if (lx === ly) bad.push(`セッションの名前「${x}」が ${a} と ${b} で同じ（宛先が名前なので片方に届かない。アプリで名前を変える）`);
    else if (lx.includes(ly) || ly.includes(lx)) bad.push(`セッションの名前「${x}」（${a}）と「${y}」（${b}）は片方がもう片方を含む（取り違えて届きうる。使わない方を消すか名前を変える）`);
  }
  return bad;
}
// 別のリポジトリで動くセッションへ台帳の道具をつなぐ（2026-12-09 1 台完結の PC: 別のリポジトリのセッションには台帳のリポジトリのスキルと CLAUDE.md が読み込まれず、道具を相対パスで呼ぶしかなかった）。
//   そのリポジトリの CLAUDE.md の印（tazuna:link）の間に、台帳と道具の絶対パス・最初に読む役のファイルを書く。印の外は触らない
export const LINK_START = '<!-- tazuna:link:start（auto.mjs link-repo が書く。印の間は書き直される） -->'; export const LINK_END = '<!-- tazuna:link:end -->';
export function linkRepoText(hub, auto, P = '') {
  const skill = dirname(dirname(auto)); const q = (x) => `\`${x}\``;
  return [LINK_START, '## tazuna（台帳は別のリポジトリ）', '',
    `- このリポジトリのセッションにも tazuna の決まりが効く。台帳は ${q(hub)}、道具は ${q(`node "${auto}"`)}（**必ず絶対パスで呼び、--dir に台帳を渡す**: ${q(`node "${auto}" inbox ${P || '<P>'} --dir "${hub}"`)}）`,
    `- 最初に読む: ${q(join(skill, 'roles', 'project-lead.md'))}（統括）・${q(join(skill, 'SKILL.md'))}・台帳の ${q(join(hub, 'README.md'))}`,
    `- ステータス・カード・mail は台帳のリポジトリに書いてそちらでコミットする（このリポジトリには書かない）。同時に書くと git の index.lock で失敗するので、コミットは ${q(`node "${auto}" commit --dir "${hub}" -m "<文>" <ファイル…>`)} で（待って入れ直す）`,
    LINK_END].join('\n');
}
export function linkRepo(repo, hub, auto, P = '') {
  const f = join(repo, 'CLAUDE.md'); const old = existsSync(f) ? readFileSync(f, 'utf8') : ''; const block = linkRepoText(hub, auto, P);
  const re = /<!-- tazuna:link:start[^>]*-->[\s\S]*?<!-- tazuna:link:end -->/;
  const text = re.test(old) ? old.replace(re, block) : `${old}${old && !old.endsWith('\n') ? '\n' : ''}${old ? '\n' : ''}${block}\n`;
  return { file: f, text, changed: text !== old };
}
// git のコミットを、ほかのセッションの書き込み中（index.lock）なら待って入れ直す（2026-12-09 1 台完結の PC: 同じ時刻に複数のセッションがコミットして失敗した）。lock のファイルは消さない
// 1 台完結の PC（リモート無し・PR が無い）で「自動でマージしてよい」をどう読むか（2026-12-09 人が計画シート local_automerge_20261209 で A を選択）:
//   変えたファイルが全部「AI が人に聞かずにマージしてよい種類」なら、PR のときと同じ検査を手元で通して main に直接コミットする。
//   1 つでも外れれば、別の手元ブランチ（tazuna/land-…）にコミットして作業ツリーを元に戻し、カード（branch・merge_on・sha）で人に聞く。
//   人がボタンで merge_on を押すと、手元のサーバーがそのブランチを main へ入れ、ブランチを消す（人「消す」）。読み方の正本はこの表 1 つ（各 P が自分で読まない）
export const LAND_BRANCH = /^tazuna\/land-[\w.-]+$/;
export function landKind(rel, hub, status = 'M', sheets = 'docs/reviews/') {
  const h = hub === '.' || !hub ? '' : `${hub}/`; const f = rel.split('\\').join('/'); const sd = String(sheets || '').replace(/\/?$/, '/');
  const tests = [
    ['sheet', new RegExp(`^${reEsc(sd)}[^/]+\\.(html|png|svg|jpg|webp)$`), 'AM'], // 計画シートの置き場所は room.json の sheet_places.index のフォルダ
    ['status', new RegExp(`^${h}threads/[^/]+\\.json$`), 'AM'],
    ['card', new RegExp(`^${h}approvals/[^/]+\\.json$`), 'A'],
    ['mail', new RegExp(`^${h}mail/(P\\d+|S)/[^/]+\\.(md|json)$`), 'AM'],
    ['patrol', new RegExp(`^${h}(patrol\\.json|summary\\.md|research\\.md|token_modes?\\.json)$`), 'AM'],
    ['e2e', new RegExp(`^${h}e2e/runs/e2e-[\\w-]+\\.json$`), 'AM'],
  ];
  for (const [k, re, ok] of tests) if (re.test(f) && ok.includes(status)) return k;
  return '';
}
export function landPlan(top, dir, files, { run = execFileSync } = {}) {
  const hub = relative(top, resolve(dir)).split('\\').join('/') || '.';
  const rels = files.map((f) => relative(top, resolve(f)).split('\\').join('/'));
  const st = new Map(); try { for (const l of String(run('git', ['-c', 'core.quotePath=false', '-C', top, 'status', '--porcelain', '--untracked-files=all', '--', ...rels], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).split('\n').filter(Boolean)) { const x = l.slice(0, 2); const f = l.slice(3).replace(/^"|"$/g, ''); st.set(f, x === '??' || x.includes('A') ? 'A' : x.includes('D') ? 'D' : 'M'); } } catch { /* git なし */ }
  let sp = {}; try { sp = JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')).sheet_places || {}; } catch { /* 無い */ } const sheets = sp.index ? dirname(String(sp.index)) : 'docs/reviews';
  const items = rels.map((f) => ({ file: f, status: st.get(f) || '', kind: st.get(f) ? landKind(f, hub, st.get(f), sheets) : '' }));
  const changed = items.filter((x) => x.status);
  return { hub, items: changed, auto: changed.length > 0 && changed.every((x) => x.kind), other: changed.filter((x) => !x.kind).map((x) => x.file) };
}
// 自動の種類の検査（PR のときと同じもの）: ステータスとカードは変えたファイルだけを一時フォルダへ写して検査する
export function landChecks(top, dir, plan, { self = fileURLToPath(import.meta.url), run = execFileSync } = {}) {
  const bad = []; const kinds = new Set(plan.items.map((x) => x.kind));
  const node = (args) => { try { run(process.execPath, [self, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return ''; } catch (e) { return String(e.stdout || e.message || '').split('\n').filter((l) => /✗/.test(l)).slice(0, 3).join(' / ') || '検査が落ちた'; } };
  for (const [k, sub, cmd] of [['status', 'threads', ['threads']], ['card', 'approvals', ['approvals', '--only-waiting']]]) {
    if (!kinds.has(k)) continue; const t = mkdtempSync(join(tmpdir(), 'tazuna-land-')); mkdirSync(join(t, sub));
    for (const x of plan.items.filter((y) => y.kind === k)) copyFileSync(join(top, x.file), join(t, sub, basename(x.file)));
    const r = node([...cmd, '--dir', t]); rmSync(t, { recursive: true, force: true }); if (r) bad.push(`${sub}: ${r}`);
  }
  if (kinds.has('mail')) { const r = node(['mail-close', '--dir', resolve(dir)]); if (r) bad.push(`mail: ${r}`); }
  if (kinds.has('e2e')) { const r = node(['e2e', 'lint', '--dir', resolve(dir)]); if (r) bad.push(`e2e: ${r}`); }
  return bad;
}
// 人に聞く変更: 作業ツリーを動かさずに別のブランチへコミットし（一時の index）、そのファイルを作業ツリーから元に戻す。ブランチ名と sha を返す
export function landBranch(top, files, msg, { run = execFileSync, now = new Date() } = {}) {
  const git = (a, env = {}) => String(run('git', ['-C', top, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } })).trim();
  const name = `tazuna/land-${now.toISOString().replace(/\D/g, '').slice(0, 14)}`; const idx = join(tmpdir(), `tazuna-land-index-${process.pid}-${Date.now()}`);
  try {
    const E = { GIT_INDEX_FILE: idx }; git(['read-tree', 'HEAD'], E); git(['add', '-A', '--', ...files], E);
    const tree = git(['write-tree'], E); const sha = git(['commit-tree', tree, '-p', 'HEAD', '-m', msg]); git(['branch', name, sha]);
    const tracked = files.filter((f) => { try { git(['cat-file', '-e', `HEAD:${f}`]); return true; } catch { return false; } });
    if (tracked.length) git(['checkout', 'HEAD', '--', ...tracked]); for (const f of files.filter((x) => !tracked.includes(x))) rmSync(join(top, f), { force: true });
    return { ok: true, branch: name, sha };
  } catch (e) { return { ok: false, error: String(e.stderr || e.message || e).split('\n')[0] }; } finally { rmSync(idx, { force: true }); }
}
// ボタンで merge_on が押された: 手元の main にいて、ブランチの先頭がカードの sha と同じなら入れ、ブランチを消す
export function landMerge(dir, branch, sha = '', { run = execFileSync, msg = '' } = {}) {
  if (!LAND_BRANCH.test(String(branch))) return { ok: false, error: 'land のブランチでない' };
  let top = ''; try { top = String(run('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).trim(); } catch { return { ok: false, error: 'git が無い' }; }
  const git = (a) => String(run('git', ['-C', top, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
  try {
    const head = git(['rev-parse', `refs/heads/${branch}`]); if (sha && head !== sha) return { ok: false, error: `ブランチの先頭がカードと違う（${head.slice(0, 7)}）。担当が出し直す` };
    const cur = git(['rev-parse', '--abbrev-ref', 'HEAD']); if (cur !== 'main' && cur !== 'master') return { ok: false, error: `作業ツリーが ${cur} にいる（main で入れる）` };
    git(['merge', '--no-ff', '-q', '-m', msg || `land: ${branch}`, branch]); git(['branch', '-D', branch]); return { ok: true, branch };
  } catch (e) { try { git(['merge', '--abort']); } catch { /* 途中でなければよい */ } return { ok: false, error: String(e.stderr || e.message || e).split('\n')[0] }; }
}
export function commitRetry(top, msg, files = [], { run = execFileSync, tries = 6, wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } = {}) {
  let last = '';
  for (let i = 0; i < tries; i++) {
    try { if (files.length) run('git', ['-C', top, 'add', '--', ...files], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); run('git', ['-C', top, 'commit', '-q', '-m', msg, ...(files.length ? ['--', ...files] : [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return { ok: true, tries: i + 1 }; }
    catch (e) { last = `${e.stderr || ''}${e.message || ''}`; if (!/index\.lock|Unable to create .*\.lock|another git process/i.test(last)) return { ok: false, tries: i + 1, error: last.split('\n').find((l) => l.trim()) || last }; wait(1000 * 2 ** i); }
  }
  return { ok: false, tries, error: 'ほかのセッションが git を使い続けている（index.lock）。少し待ってもう一度' };
}
// ダッシュボードのサーバーをログオン時に起こす（2026-12-09 1 台完結の PC: サーバーが立てたセッションの裏でしか動かず、そのセッションが止まると落ちた）。
//   AI ではない常駐の役（serve と、自前の受け口なら watch-replies）を、OS のログオン時の起動へ載せるスクリプトを <hub>/.local/ に書く。登録は人が 1 行（OS の設定を変えるため）
export function serveAutostart(dir, { root = '.', platform = process.platform, node = process.execPath, host = '', port = '', replies = false } = {}) {
  const auto = resolve(root, '.claude/skills/tazuna-auto/bin/auto.mjs'); const hub = resolve(dir); const L = join(hub, '.local'); const win = platform === 'win32';
  const args = ['serve', '--dir', hub, ...(host ? ['--host', String(host)] : []), ...(port ? ['--port', String(port)] : [])];
  const q = (x) => (win ? `"${x}"` : `'${String(x).replace(/'/g, "'\\''")}'`);
  const lines = win
    ? ['@echo off', 'rem tazuna dashboard server (started at logon; written by auto.mjs serve-autostart)', `cd /d ${q(resolve(root))}`, ...(replies ? [`start "tazuna-watch-replies" /min ${q(node)} ${q(auto)} watch-replies --dir ${q(hub)}`] : []), `${q(node)} ${q(auto)} ${args.map((a) => (a === hub ? q(a) : a)).join(' ')} >> ${q(join(L, 'serve.log'))} 2>&1`]
    : ['#!/bin/sh', '# tazuna: ダッシュボードのサーバー（ログオン時に起こす・auto.mjs serve-autostart が書いた）', `cd ${q(resolve(root))} || exit 1`, ...(replies ? [`${q(node)} ${q(auto)} watch-replies --dir ${q(hub)} >> ${q(join(L, 'watch-replies.log'))} 2>&1 &`] : []), `exec ${q(node)} ${q(auto)} ${args.map((a) => (a === hub ? q(a) : a)).join(' ')} >> ${q(join(L, 'serve.log'))} 2>&1`];
  const file = join(L, win ? 'serve-start.cmd' : 'serve-start.sh');
  const register = win ? `schtasks /Create /SC ONLOGON /TN "tazuna-serve" /TR "\\"${file}\\"" /RL LIMITED /F`
    : platform === 'darwin' ? `(crontab -l 2>/dev/null; echo "@reboot ${file}") | crontab -   # またはシステム設定のログイン項目に ${file}`
      : `(crontab -l 2>/dev/null; echo "@reboot ${file}") | crontab -`;
  return { file, text: `${lines.join(win ? '\r\n' : '\n')}${win ? '\r\n' : '\n'}`, register, check: win ? 'schtasks /Query /TN "tazuna-serve"' : 'crontab -l | grep serve-start' };
}
// 手元の受け口の見張り（AI ではない・2026-12-09）: 受け口（serve か、自前の受け口）が <hub>/.local/replies/approvals/ に置いた答えを、
//   まだ渡していないものだけ deliverLocal へ回す。渡した記録は <hub>/.local/delivered.json（serve がその場で渡した分もここに書く）
const deliveredFile = (dir) => join(dir, '.local', 'delivered.json');
export function markDelivered(dir, path) { let j = []; try { j = JSON.parse(readFileSync(deliveredFile(dir), 'utf8')); } catch { /* まだ無い */ } if (!j.includes(path)) { j.push(path); mkdirSync(join(dir, '.local'), { recursive: true }); writeFileSync(deliveredFile(dir), JSON.stringify(j.slice(-2000), null, 1)); } }
export function deliverPending(dir, { now = new Date().toISOString(), run = execFileSync, env = process.env } = {}) {
  let done = []; try { done = JSON.parse(readFileSync(deliveredFile(dir), 'utf8')); } catch { /* まだ無い */ }
  const base = join(dir, '.local', 'replies'); const out = [];
  for (const { path } of localReplies(dir)) {
    const rel = `.local/replies/${path}`; if (done.includes(rel)) continue;
    if (PEDIT.test(path)) { // ページの直し（手元の受け口・2026-12-12）: 正本の担当の箱へ依頼を置き、担当のプロジェクトを起こす（クラウドの settleReplies と同じ決め方）
      let t = ''; try { t = readFileSync(join(base, path), 'utf8'); } catch { continue; }
      const m = pageEditMail(dir, rel, t, { now, registry: loadRegistry(dir), rules: prOwnersOf(dir) });
      markDelivered(dir, rel); out.push({ path: rel, mail: m, ...(m ? { rung: ringFire(dir, m.split('/')[1], { run, env, why: 'ページの直しが届いた' }).result } : {}) });
      continue;
    }
    if (!path.startsWith('approvals/')) continue;
    let t = ''; try { t = readFileSync(join(base, path), 'utf8'); } catch { continue; }
    const body = (/^---\n[\s\S]*?\n---\n+([\s\S]*)$/.exec(t) || [])[1] ?? t;
    markDelivered(dir, rel); out.push({ path: rel, ...deliverLocal(dir, applyApproval(dir, `---\nlocal: 1\n---\n\n${body.trim()}\n`, rel, '', now, true), { now, run, env }) });
  }
  return out;
}
// 押した答えを担当のスレッドへすぐ渡す（手元のサーバー・local 型）: 答えの mail を担当のプロジェクトの箱へ置き、担当（無ければ統括）のアプリのセッションへ名前で送る
export function deliverLocal(dir, res, { now = new Date().toISOString(), run = execFileSync, env = process.env } = {}) {
  if (!res || !res.ok) return res;
  let card = {}; try { card = JSON.parse(readFileSync(join(dir, 'approvals', `${res.id}.json`), 'utf8')); } catch { /* 無い */ }
  const o = { approvals: loadApprovals(dir), threads: loadThreads(dir), registry: loadRegistry(dir) };
  const P = String((/^(P\d+)/i.exec(String(card.owner || '')) || /(?:^|[^A-Za-z0-9])(P\d+)(?![A-Za-z0-9])/.exec(String(card.from || '')) || /^(p\d+)-/i.exec(res.id) || [])[1] || '').toUpperCase();
  const landed = res.merge && res.branch ? landMerge(dir, res.branch, res.sha, { run, msg: `${res.id}: 人がダッシュボードで「${res.chose}」（${res.ask || ''}）` }) : null; // 1 台完結の PC: ボタンで手元のブランチを main へ入れ、ブランチを消す（2026-12-09 計画シート local_automerge_20261209）
  if (!P) return { ...res, delivered: 'noowner', ...(landed ? { landed } : {}) };
  const mail = answerMail(dir, { id: res.id, chose: res.chose, note: res.note, ask: res.ask, to: P, thread: card.thread, now });
  const d = directOf({ title: `ダッシュボードの答え ${res.id}`, thread: '' }, P, o);
  const name = (d.to && appSessionName(dir, d.to.id)) || leadAppName(dir, P);
  const w = ringLocal(name, { run, env, why: `ダッシュボードの答え ${res.id}「${res.chose}」が届いた` });
  if (mail && w.result === 'ok') { try { const f = join(dir, mail); const t = readFileSync(f, 'utf8'); if (!/^status:\s*read/m.test(t)) writeFileSync(f, t.replace(/^status:.*$/m, `status: read\nread_at: ${now}\nhanded: ${now} ${d.to?.id || 'lead'}`)); } catch { /* 印は付けられなくても届いている */ } }
  return { ...res, delivered: w.result, mail, to: d.to?.id || `${P.toLowerCase()}-00`, name, ...(landed ? { landed } : {}) };
}
export const FIRE_URL = (id) => `https://api.anthropic.com/v1/claude_code/routines/${id}/fire`;
// 起こし直しの間隔（分）: 同じ受け取り箱を RING_GAP 分のうちに 2 度起こさない（2026-12-08 QA: 通し試験と依頼の送付で 5 分に 3 回ずつ起こし、同時に動かせる作業の上限に達して定期実行が動けなかった）。
//   起こした時刻はこの機械の一時フォルダに残す（gap > 0 のときだけ見る。通し試験の kick と --force は見ない）
export const RING_GAP = 10;
const ringStamp = (dir, P) => join(tmpdir(), `tazuna-ring-${createHash('sha1').update(resolve(dir)).digest('hex').slice(0, 8)}-${P}`);
export function ringFire(dir, P, { env = process.env, run = execFileSync, why = '', gap = 0, now = Date.now() } = {}) {
  if (gap > 0) { try { const t = Number(readFileSync(ringStamp(dir, P), 'utf8')); if (now - t < gap * 60000) return { P, result: 'recent' }; } catch { /* まだ起こしていない */ } }
  const fired = (r) => { if (r.result === 'ok') { try { writeFileSync(ringStamp(dir, P), String(now)); } catch { /* 書けなくても起こせている */ } } return r; };
  return fired(ringFireNow(dir, P, { env, run, why }));
}
function ringFireNow(dir, P, { env = process.env, run = execFileSync, why = '' } = {}) {
  let ids = {}; try { ids = JSON.parse(readFileSync(join(dir, 'fire.json'), 'utf8')); } catch { /* 無い */ }
  const id = ids[P]; const key = env[`TAZUNA_FIRE_${P}`] || (new RegExp(`(?:^|[\\s,;])${P}[=:]\\s*(\\S+)`).exec(env.TAZUNA_FIRE || '') || [])[1]; // 鍵は TAZUNA_FIRE_<P>、または TAZUNA_FIRE 1 つに「P0=… P1=…」と並べてもよい（入れる場所を 1 か所にする）
  if (!id || !/^trig_\w+$/.test(id)) { // 起動用 URL が無い: 統括のアプリのセッションへ名前で送る（local 型）。それも無ければ定期の回が拾う
    const nm = leadAppName(dir, P); if (nm) { const r = ringLocal(nm, { run, why: why || `${P} の箱に新しい連絡`, env }); return { P, result: r.result === 'ok' ? 'ok' : `send ${r.result}`, session: r.name || '', via: 'send' }; }
    return { P, result: 'noid' };
  }
  if (!key) return { P, result: 'nokey' };
  try { // 鍵はコマンドの引数に載せない（ps に出る）。curl に標準入力でヘッダーとして渡す
    const out = run('curl', ['-sS', '-m', '20', '-o', '-', '-w', '\n%{http_code}', '-X', 'POST', FIRE_URL(id), '-H', '@-', '-H', 'anthropic-beta: experimental-cc-routine-2026-04-01', '-H', 'anthropic-version: 2023-06-01', '-H', 'Content-Type: application/json', '-d', JSON.stringify(why ? { text: why } : {})], { input: `Authorization: Bearer ${key}\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    const code = String(out).trim().split('\n').pop(); const sid = (/"claude_code_session_id":"([^"]+)"/.exec(out) || [])[1] || '';
    return { P, result: code === '200' ? 'ok' : `http ${code}`, session: sid };
  } catch (e) { return { P, result: `err ${String(e.message || e).split('\n')[0].slice(0, 80)}` }; }
}
// 鳴らす先: status: open の mail がある P（頭の無い mail も open）。min 分より新しいものだけの P は鳴らさない（置いた直後の受け取り箱の動きを待つ）
// 鳴らしすぎ止め（2026-12-06 ユーザー「それは入れて」: 箱どうしが ring open で鳴らし合い、P3 の受け取り箱が 5 分で 8 回起きた）:
// 受け取り箱が最後に起きた時刻（seen・mail/<P>/_seen.json）より新しい mail があるときだけ鳴らす。起きた後も open のまま残っている mail は、
// 最後に起きてから RING_QUIET 分たつまで鳴らし直さない（起きた箱がまだ処理中か、処理できなかった。何度起こしても同じ）
export const RING_QUIET = 30;
export const RING_STUCK_H = 6; // 読んだまま渡していない mail を起こし直すのは、読んでからこの時間まで（それより先は System Issues で品質担当が見る。起こし続けない）
export function ringTargets(mail, now = new Date().toISOString(), min = 0, seen = {}, quiet = RING_QUIET) {
  const due = (m) => { const s = ms(seen[m.project]); return !Number.isFinite(s) || ms(m.since) > s || ms(now) - s >= quiet * 60000; };
  // 読んだまま渡していない mail（needsHand）も、HAND_MIN 分を過ぎたら起こし直す（2026-12-09: P4 の受け取り箱が読んだだけで 3 時間止まり、ring open は鳴らさなかった）
  const stuck = (m) => needsHand(m) && ms(now) - ms(m.read_at) >= HAND_MIN * 60000 && ms(now) - ms(m.read_at) <= RING_STUCK_H * 3600000 && (!Number.isFinite(ms(seen[m.project])) || ms(now) - ms(seen[m.project]) >= quiet * 60000);
  const out = [...new Set(mail.filter((m) => ((m.status || 'open') === 'open' && ms(now) - ms(m.since) >= min * 60000 && due(m)) || stuck(m)).map((m) => m.project))];
  return out.sort();
}
// 新しい mail を置く（mail-add）: 頭（to・from・kind・status: open・at）を必ず付ける。名前は <JST の日付>_<from>_<題>.md（同じ名前があれば -2…）
export function mailAdd(dir, P, { from, title, body, kind = 'ask', now = new Date().toISOString(), extra = {} }) {
  const d = join(dir, 'mail', P); mkdirSync(d, { recursive: true });
  const day = new Date(ms(now) + 9 * HOUR).toISOString().slice(0, 10);
  const safe = String(title).replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 40) || 'mail';
  let name = `${day}_${from}_${safe}.md`; for (let i = 2; existsSync(join(d, name)); i++) name = `${day}_${from}_${safe}-${i}.md`;
  const text = String(body).replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
  const more = Object.entries(extra).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}\n`).join('');
  writeFileSync(join(d, name), `---\nto: ${P}\nfrom: ${from}\nkind: ${kind}\nstatus: open\nat: ${now}\n${more}---\n# ${title}\n\n${text.replace(/\s+$/, '')}\n`);
  return `mail/${P}/${name}`;
}
// 出した依頼の取り下げ（2026-12-08 人「何で取り下げが遅れるの」: 方針が変わったのに、他のプロジェクトへ出した依頼が半日残り、要らないカードが人に出た）。
//   依頼には案件の名前（topic）を書く。sentAsks: from が出して、まだ済んでいない依頼（全部の箱）。古い依頼（topic 無し）も題で拾えるよう一覧には出す
//   mailWithdraw: その案件の済んでいない依頼ごとに、同じ箱へ取り下げの依頼（withdraws: 元の mail）を置く。受けた統括は元の依頼を見送りにし、その依頼で出したカードを畳む
export function sentAsks(dir, from) {
  const root = join(dir, 'mail'); const out = []; const F = String(from || '').toUpperCase();
  if (!existsSync(root)) return out;
  const boxes = readdirSync(root).filter((x) => /^(P\d+|S)$/.test(x));
  const all = boxes.flatMap((P) => loadMail(dir, P)); const gone = new Set(all.filter((m) => m.withdraws).map((m) => m.withdraws));
  for (const m of all) if (String(m.from).toUpperCase() === F && m.kind === 'ask' && !m.withdraws && ['open', 'read'].includes(m.status) && !gone.has(m.file)) out.push(m);
  return out;
}
export function mailWithdraw(dir, from, topic, why, now = new Date().toISOString()) {
  const hit = sentAsks(dir, from).filter((m) => m.topic === topic); const out = [];
  for (const m of hit) { const P = m.file.split('/')[1]; out.push(mailAdd(dir, P, { from, title: `取り下げ: ${m.title}`.slice(0, 80), kind: 'ask', now, extra: { topic, withdraws: m.file }, body: `先に出した依頼「${m.title}」（${m.file}）を取り下げます。実施しないでください。\n\n理由: ${why}\n\n- 元の依頼は見送り（mail-reply --declined）で閉じてください。\n- この依頼のために人に聞くカードを出していたら、畳んでください（人の答えは要りません）。\n- 途中まで進めた変更があれば、戻すか残すかを決めて返事に 1 行書いてください。` })); }
  return out;
}
// ダッシュボードの答えを担当 P の受け取り箱へ（2026-12-07 P4 の依頼: 答えが patrol.json の handed だけで終わり、mail も ring も無く担当へ届かなかった）。
//   同じカードの答えの mail が箱にもうあれば置かない。置いた mail の場所（無ければ ''）を返す
// ボタンの記録（front matter の後の JSON 1 行）から選んだ答えを読む
export function recordNote(text) {
  const body = String(text || '').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
  for (const line of body.split('\n').reverse()) { const t = line.trim(); if (!t.startsWith('{')) continue; try { const j = JSON.parse(t); if (j && typeof j.chose === 'string') return typeof j.note === 'string' ? j.note.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) : ''; } catch { /* 次の行 */ } }
  return '';
}
export function recordChose(text) {
  const body = String(text || '').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
  for (const line of body.split('\n').reverse()) { const t = line.trim(); if (!t.startsWith('{')) continue; try { const j = JSON.parse(t); if (j && typeof j.chose === 'string' && j.chose.trim()) return j.chose.trim(); } catch { /* 次の行 */ } }
  return '';
}
// ボタンで決まった（by: human・record あり）のに答えの mail が無いカードへ、mail を置き直す。置いたファイルの一覧を返す（answerMail は同じ題の mail があれば置かない）
export function missingAnswerMails(dir, { now, skip = [], hours = 24 } = {}) {
  const ap = loadApprovals(dir); const reg = loadRegistry(dir); const out = [];
  const done = new Set((loadThreads(dir).list || []).flatMap((t) => t.answered || [])); // 担当がもう受け取った答えは置き直さない
  for (const c of ap.decided || []) {
    if (skip.includes(c.id) || done.has(c.id) || !c.decided_at || ms(now) - ms(c.decided_at) > hours * HOUR) continue;
    const raw = readJsonFile(join(dir, 'approvals', `${c.id}.json`)) || {}; if (raw.by !== 'human' || !raw.record) continue;
    const test = /^test-/.test(c.id); const to = test ? ((/^E2E (P\d+)$/.exec(c.from || '') || [])[1] || '') : ownerOf(String(raw.record), ap, reg, '');
    const m = answerMail(dir, { id: c.id, chose: c.chose, note: c.note || '', merge: !!(c.note && c.pr && c.merge_on === c.chose), ask: c.ask, record: String(raw.record), to, thread: c.thread, now, kind: test && !raw.owner ? 'notice' : 'ask' }); if (m) out.push(m);
  }
  return out;
}
// 試しのカードでも担当（owner＝e2e start --thread）があれば依頼（ask）で置く。知らせ（notice）は受け取り箱が渡さないので R9 が必ず ✗ になっていた（2026-12-24 e2e-12240748。v1.46.1 で知らせは see 付きだけ渡すようにした時からの取りこぼし）
export function answerMail(dir, { id, chose, note = '', ask, record, to, thread, now, kind = 'ask', merge = false }) {
  const P = String(to || '').toUpperCase().split('-')[0]; if (!/^P\d+$/.test(P) || !id) return '';
  const title = `ダッシュボードの答え ${id}`
  if (boxHasTitle(join(dir, 'mail', P), 'P0', title)) return '';
  const th = (/thread=(cmsg_[A-Za-z0-9]+)/.exec(String(thread || '')) || [])[1] || (/^cmsg_[A-Za-z0-9]+$/.test(String(thread || '')) ? thread : '');
  return mailAdd(dir, P, { from: 'P0', title, now, kind, extra: { thread: th }, body: `${chose ? `人がダッシュボードで「${chose}」を選んだ` : '人がダッシュボードで答えた（答えの文は記録を読む）'}（カード ${id}${ask ? `「${ask}」` : ''}）。${note ? `\n\n**条件付き**: ${note}\n\n担当スレッドは、この条件を守って続ける（ステータスの answers には「${chose}（条件: ${note}）」と書く）。${merge ? '自動マージはしていない。条件を反映してから担当がマージしてよい（人は条件付きで承認済み）。' : ''}\n\n` : ''}担当スレッドへ渡し、カードの答えとして続きを始めさせる。${record ? `記録: ${record}` : ''}` });
}
// 依頼を片づける（mail-reply）: 元を done／declined にして末尾に 1 行、送り主の箱へ返事（kind: reply）を新しく置く。読んだ印が main に無くても（open のまま）通る
export function mailReply(dir, file, body, o = {}) {
  const now = o.now || new Date().toISOString(); const P = file.split('/')[1]; const p = join(dir, file);
  const m = loadMail(dir, P).find((x) => x.file === file); if (!m) throw new Error(`${file} が無い`);
  if (!['open', 'read'].includes(m.status)) throw new Error(`${file} は ${m.status}（片づけ済み）`);
  const from = m.from || String(basename(file).split('_')[1] || ''); const to = from.toLowerCase() === 'secretary' ? 'S' : from.toUpperCase(); if (!/^(P\d+|S)$/.test(to)) throw new Error(`送り主が読めない（from: ${from || '無い'}）`);
  const me = String(o.from || P).toUpperCase(); const st = o.declined ? 'declined' : 'done';
  const day = new Date(ms(now) + 9 * HOUR).toISOString().slice(0, 10); const short = basename(file, '.md').split('_').slice(2).join('_') || 'reply';
  let rel = `mail/${to}/${day}_${me}_re-${short}.md`;
  // 同じ日・同じ題の 2 通目からは名前に -2・-3 を足して置く（2026-12-15 説明者の依頼: 2 通目の返事が作れなかった）
  for (let i = 2; existsSync(join(dir, rel)); i++) rel = `mail/${to}/${day}_${me}_re-${short}-${i}.md`;
  let t = mailWithFront(readFileSync(p, 'utf8').replace(/\r\n/g, '\n'), P, basename(file));
  t = t.replace(/^status:.*$/m, `status: ${st}`).replace(/\s+$/, '') + `\n\n${st === 'done' ? '済み' : '見送り'}。返事は ${rel}\n`;
  writeFileSync(p, t); mkdirSync(join(dir, 'mail', to), { recursive: true });
  writeFileSync(join(dir, rel), `---\nto: ${to}\nfrom: ${me}\nkind: reply\nreply_to: ${file}\n${m.thread ? `thread: ${m.thread}\n` : ''}status: open\nat: ${now}\n---\n# 返事: ${m.title}\n\n${body.trim()}\n`);
  return { closed: file, reply: rel, status: st };
}
// ── E2E（外からの通し試験。2026-12-06 計画シート e2e_routes_20261206）──────────────────────────
// 本番と同じ入口に試しの連絡を置き、出口（main の mail・カード・秘書の台帳・ダッシュボード）だけを外から見る。中の道具は呼ばない。
//   R1 P→P（各 P の受け取り箱が起きて読む）・R2 返事が戻る・R3 秘書→P（to-hub → 写し → mail）・R4 P→秘書（台帳に載る）
//   R5 ダッシュボードのボタン → 受け口 → hub 当番 → カードが決まる・R6 カードが画面に出る・R8 押した答えが担当の受け取り箱へ届いて読まれる
//   R7 チャットで答えたカード（ステータスの answered/answers）が配信された画面の Action Required に残っていない（2026-12-06 ユーザー「スレッドで答えたものが表示される」）
// 回すのは「連絡の仕組みを変える PR をマージした直後」だけ（定期では回さない）。回し忘れは e2e due と System Issues が出す。
// 試験で捕まえられなかった不具合は e2e/escapes.json に足す。case が空の行があるうちは e2e check が通らない（次の試験を見直す）
export const E2E_DIR = 'e2e';
export const E2E_CHOSE = '受けた'; // 試しのカードで押す答え（R8 で mail の文と照らす）
export const E2E_ROUTES = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9'];
export const E2E_MAX_H = 3; // 3 時間で出口に来なければ ✗（hub 当番は毎時・配信は 2 時間おきのため）
// 連絡の仕組みに触れる場所（hub からの相対・skill からの相対）。auto.mjs は E2E_FUNCS の関数に触れた変更だけ数える
export const E2E_FILES = ['fire.json', 'operations.json', 'ops/inbox.md', 'ops/hub-duty.md', 'ops/secretary-copy.md', 'mail/README.md'];
export const E2E_SRC = ['.claude/skills/tazuna-auto/templates/secretary/copy.md', '.claude/skills/tazuna-auto/templates/ops/inbox.md', '.claude/skills/tazuna-auto/templates/ops/hub-duty.md', '.github/viewer/functions/api/reply.js', '.github/viewer/functions/api/verify.js'];
export const E2E_FUNCS = /\b(markMailRead|mailAdd|mailReply|mailClose\w*|ringFire|ringTargets|inboxOf|loadMail|applyApproval|pendingRecords|secretaryMailOf|secretaryText|e2e\w*|runDuty|duty\w*)\b/;
export const e2eRunId = (now = new Date().toISOString()) => `e2e-${new Date(ms(now) + 9 * HOUR).toISOString().slice(5, 16).replace(/[-:T]/g, '')}`; // e2e-12061315（日本時間）
export const e2eCard = (run) => `test-${run}`; export const e2eShowCard = (run) => `test-${run}-show`; // R6 用・押さない // test- のカードは畳まれて Action Required に出ない
export function e2eRecord(dir, run) { try { return JSON.parse(readFileSync(join(dir, E2E_DIR, 'runs', `${run}.json`), 'utf8')); } catch { return null; } }
export function e2eRuns(dir) { try { return readdirSync(join(dir, E2E_DIR, 'runs')).filter((f) => f.endsWith('.json')).sort().map((f) => e2eRecord(dir, f.replace(/\.json$/, ''))).filter(Boolean); } catch { return []; } }
// 試しを置く（e2e start）: 各 P へ kind: e2e の mail（R1・R2）、秘書へ知らせ（R4）、試しのカード（R5・R6）、記録。PR にしてマージするのは呼んだ AI
export function e2eStart(dir, { run, from = 'P3', now = new Date().toISOString(), targets, thread = '' } = {}) {
  let ids = {}; try { ids = JSON.parse(readFileSync(join(dir, 'fire.json'), 'utf8')); } catch { /* 無い */ }
  let Ps = (targets && targets.length ? targets : Object.keys(ids).filter((k) => /^P\d+$/.test(k))).sort();
  if (!Ps.length) Ps = [...new Set((loadRegistry(dir).projects || []).map((p) => String(p.code || '')).filter((c) => /^P\d+$/.test(c)))].sort(); // 起動用 URL の設定が無い（local 型）: 登録した全プロジェクトを宛先に（2026-12-08 ワークステーション: 宛先 0 件のまま始まった）
  if (!Ps.length) throw new Error('宛先が 0 件（fire.json にも registry.json にもプロジェクトが無い）。--targets P1,P2 で渡す');
  // --thread は自分のステータスの id（threads/<id>.json）。スレッドの URL・cmsg を渡すと R9 が「ステータスが無い」で必ず ✗ になる（2026-12-23 e2e-12231129）ので、始める前に止める
  if (thread && !(loadThreads(dir).list || []).some((t) => t.id === String(thread).toLowerCase())) throw new Error(`--thread ${thread} のステータス（threads/<id>.json）が無い。スレッドの URL ではなくステータスの id を渡す`);
  const body = (P) => `外からの通し試験（${run}）。受け取り箱の道具がその場で返事をして済みにする。担当へは渡さない・作業は無い。`;
  const files = Ps.map((P) => mailAdd(dir, P, { from, title: `E2E ${run}`, kind: 'e2e', body: body(P), now }));
  files.push(mailAdd(dir, 'S', { from, title: `E2E ${run}`, kind: 'notice', body: `秘書の台帳に届くかの試し（${run}）。読み上げは要らない。`, now }));
  const card = e2eCard(run); mkdirSync(join(dir, 'approvals'), { recursive: true });
  writeFileSync(join(dir, 'approvals', `${card}.json`), `${JSON.stringify({ id: card, from: `E2E ${from}`, case: 'tazuna', ask: `E2E 試し（${run}）。押さない。試験役が受け口に押す`, ...(thread ? { owner: String(thread).toLowerCase() } : {}), options: ['受けた'], since: new Date(ms(now) + 9 * HOUR).toISOString().slice(0, 10), state: 'waiting' }, null, 2)}\n`);
  files.push(`approvals/${card}.json`);
  // R6 は押さないカードで見る（2026-12-06: R5 が 1 分で決めるようになり、押すカードは配信の前に決まって画面に出ないため）
  const show = e2eShowCard(run);
  writeFileSync(join(dir, 'approvals', `${show}.json`), `${JSON.stringify({ id: show, from: `E2E ${from}`, case: 'tazuna', ask: `E2E 試し（${run}）。画面に出るかだけを見る。押さない`, options: ['受けた'], since: new Date(ms(now) + 9 * HOUR).toISOString().slice(0, 10), state: 'waiting' }, null, 2)}\n`);
  files.push(`approvals/${show}.json`);
  mkdirSync(join(dir, E2E_DIR, 'runs'), { recursive: true });
  const rec = { run, at: now, from, ...(thread ? { thread: String(thread).toLowerCase() } : {}), targets: Ps, card, show, mail: Object.fromEntries(Ps.map((P, i) => [P, files[i]])), secretary: files[Ps.length], kicked: {}, routes: {}, state: 'started' };
  writeFileSync(join(dir, E2E_DIR, 'runs', `${run}.json`), `${JSON.stringify(rec, null, 2)}\n`); files.push(`${E2E_DIR}/runs/${run}.json`);
  return { run, files };
}
// Google ドライブ（サービスアカウント）: scope ごとに鍵を取る。鍵の値は表示しない
const driveToks = {};
export function driveToken(env = process.env, scope = 'https://www.googleapis.com/auth/drive', now = Date.now()) {
  const raw = env.TAZUNA_DRIVE_SA; if (!raw) return '';
  const c = driveToks[scope]; if (c && now < c.until) return c.v;
  const sa = JSON.parse(/^\s*\{/.test(raw) ? raw : Buffer.from(raw, 'base64').toString('utf8')); const t = Math.floor(now / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' })); const body = b64u(JSON.stringify({ iss: sa.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat: t, exp: t + 3600 }));
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(sa.private_key).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const r = curlJson(['-X', 'POST', env.TAZUNA_DRIVE_TOKEN_URL || 'https://oauth2.googleapis.com/token', '--data-urlencode', 'grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer', '--data-urlencode', `assertion=${head}.${body}.${sig}`]);
  if (!r.access_token) throw new Error(`drive token: ${r.error || '?'}`);
  driveToks[scope] = { v: r.access_token, until: now + 50 * 60000 }; return r.access_token;
}
// R3 の入口: to-hub に試しの書類を置く（秘書が書くのと同じ場所・同じ形。宛先は本文 1 行目）
// 秘書がファイルで連絡する型（local 型・2026-12-08 ワークステーション）: 作業場所のフォルダ <秘書の場所>/to-hub/ に伝言、<秘書の場所>/台帳.md が台帳。
//   場所は TAZUNA_SECRETARY_DIR か <hub>/secretary/（to-hub/ があるとき）。Drive の鍵も GitHub も要らない
export const LEDGER_FILE = '台帳.md';
export function secretaryDir(dir, env = process.env) { const d = env.TAZUNA_SECRETARY_DIR || (dir && existsSync(join(dir, 'secretary', 'to-hub')) ? join(dir, 'secretary') : ''); return d && existsSync(join(d, 'to-hub')) ? d : ''; }
export function e2eTohub(run, P, env = process.env, dir = '') {
  const sec = secretaryDir(dir, env);
  if (sec) { const f = join(sec, 'to-hub', `to-hub_${P}_E2E ${run}.md`); writeFileSync(f, `宛先: ${P}\nE2E ${run}: 秘書から統括への通り道の試し。返事は要らない。\n`); return { result: 'ok', file: f }; }
  const folder = env.TAZUNA_TOHUB_FOLDER; if (!folder || !env.TAZUNA_DRIVE_SA) return { result: 'nokey' };
  try {
    const tok = driveToken(env); const meta = JSON.stringify({ name: `to-hub_${P}_E2E ${run}`, parents: [folder], mimeType: 'application/vnd.google-apps.document' });
    const text = `宛先: ${P}\nE2E ${run}: 秘書から統括への通り道の試し。返事は要らない。`;
    const b = 'e2eb0undary'; const payload = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${b}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n--${b}--`;
    const out = execFileSync('curl', ['-sS', '--max-time', '30', '-X', 'POST', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', '-H', '@-', '-H', `Content-Type: multipart/related; boundary=${b}`, '--data-binary', payload], { input: `Authorization: Bearer ${tok}\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    const id = (JSON.parse(out) || {}).id; if (id) return { result: 'ok', id };
    if (/storage quota/i.test(out)) return { result: `manual（鍵には Drive の保存枠が無く書けない。試験役が自分の Drive の道具で to-hub に「to-hub_${P}_E2E ${run}」を作り、本文 1 行目に「宛先: ${P}」）` };
    return { result: `drive ${String(out).slice(0, 80)}` };
  } catch (e) { return { result: `err ${String(e.message || e).split('\n')[0].slice(0, 80)}` }; }
}
// 秘書の伝言を mail へ写す（tohub-copy・2026-12-06 E2E: 起動用 URL で起きた P0 には定期実行を起こす道具が無く、写しの定期実行を起こせなかった）。
//   鍵（サービスアカウント・to-hub を閲覧で共有）で to-hub の書類を読み、宛先の mail/<P>/ に from: secretary で置く。書類 id を tohub: に書き、二度は写さない。
//   書類は消さない（鍵は閲覧だけ）。写しの定期実行（secretary-copy）が、mail にある書類をあとでゴミ箱へ入れる
// 秘書のアイデア（2026-12-06 計画シート secretary_ideas4_20261206）: 1 行目が「宛先: IDEA」（「宛先: IDEA P3」なら P3 が担当の候補）の書類は mail でなく IDEA の置き場へ
export function tohubIdea(name, text) {
  const first = String(text || '').replace(/^\uFEFF/, '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  const m = /^(?:宛先[:：]\s*)?(?:IDEA|アイデア)(?:\s+(P\d+))?\b/i.exec(first) || (/^(?:IDEA|アイデア)\b/i.test(String(name || '')) ? [null, (/\b(P\d+)\b/i.exec(String(name || '')) || [])[1]] : null);
  return m ? { to: m[1] ? m[1].toUpperCase() : '' } : null;
}
// IDEA を置く（idea-add・秘書の写し）: <dir>/ideas/<JST の日付>_<時刻>/note.md に status: new・from・to（担当の候補）。置いたフォルダ名を返す
export function addIdea(dir, { from, to = '', title, body, now = new Date().toISOString(), extra = {} }) {
  const j = new Date(ms(now) + 9 * HOUR).toISOString(); const date = j.slice(0, 10); const base = join(dir, 'ideas');
  let name = `${date}_${j.slice(11, 19).replace(/:/g, '')}`; for (let i = 2; existsSync(join(base, name)); i++) name = `${date}_${j.slice(11, 19).replace(/:/g, '')}-${i}`;
  const text = String(body || '').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '').replace(/^\s*宛先[:：].*\n?/, '').trim();
  const more = Object.entries(extra).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}\n`).join('');
  mkdirSync(join(base, name), { recursive: true });
  writeFileSync(join(base, name, 'note.md'), `---\nstatus: new\ntaken_by: ""\nlink: ""\ndate: ${date}\nfrom: ${from}\n${to ? `to: ${to}\n` : ''}at: ${now}\n${more}---\n# ${String(title).trim()}\n\n${text}\n`);
  return name;
}
export function tohubDest(name, text) {
  const first = String(text || '').replace(/^\uFEFF/, '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  const m = /^(?:宛先[:：]\s*)?(P\d+|S)\b/i.exec(first) || /\b(P\d+)\b/i.exec(String(name || '')); return m ? m[1].toUpperCase() : '';
}
export function tohubCopy(dir, { env = process.env, now = new Date().toISOString(), list = null, read = null } = {}) {
  const sec = !list && secretaryDir(dir, env);
  if (sec) { // ファイルの秘書: to-hub/ のファイルを同じ決まりで写す（id は file:<名前>）
    const fs = readdirSync(join(sec, 'to-hub')).filter((n) => /\.(md|txt)$/i.test(n)).sort();
    return tohubCopy(dir, { env: { ...env, TAZUNA_SECRETARY_DIR: '' }, now, list: () => fs.map((n) => ({ id: `file:${n}`, name: n.replace(/\.(md|txt)$/i, '') })), read: (f) => readFileSync(join(sec, 'to-hub', `${f.name}${existsSync(join(sec, 'to-hub', `${f.name}.md`)) ? '.md' : '.txt'}`), 'utf8') });
  }
  const folder = env.TAZUNA_TOHUB_FOLDER; if (!list && (!folder || !env.TAZUNA_DRIVE_SA)) return { result: 'nokey', copied: [], skipped: [] };
  const tok = list && read ? '' : driveToken(env, 'https://www.googleapis.com/auth/drive.readonly'); const H = ['-H', `Authorization: Bearer ${tok}`];
  const files = list ? list() : (curlJson([...H, `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${folder}' in parents and trashed=false`)}&fields=files(id,name,mimeType,createdTime)&orderBy=createdTime&pageSize=100`]).files || []);
  const seen = new Set(); let boxes = []; try { boxes = readdirSync(join(dir, 'mail')); } catch { /* 無い */ }
  for (const P of boxes) for (const m of loadMail(dir, P)) { const t = readFileSync(join(dir, m.file), 'utf8'); const id = (/^tohub:\s*(\S+)/m.exec(t) || [])[1]; if (id) seen.add(id); if (/^secretary$/i.test(m.from)) seen.add(`name:${m.title}`); }
  try { for (const e of readdirSync(join(dir, 'ideas'))) { try { const id = (/^tohub:\s*(\S+)/m.exec(readFileSync(join(dir, 'ideas', e, 'note.md'), 'utf8')) || [])[1]; if (id) seen.add(id); } catch { /* note.md が無い */ } } } catch { /* 無い */ }
  const copied = []; const skipped = []; const ideas = [];
  for (const f of files) {
    if (seen.has(f.id) || seen.has(`name:${f.name}`)) continue;
    const text = read ? read(f) : execFileSync('curl', ['-sS', '--max-time', '30', ...H, `https://www.googleapis.com/drive/v3/files/${f.id}/export?mimeType=text/plain`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const idea = tohubIdea(f.name, text); if (idea) { ideas.push(addIdea(dir, { from: 'secretary', to: idea.to, title: f.name.replace(/^(?:IDEA|アイデア)[\s_:：]*/i, '') || f.name, body: text.replace(/^\uFEFF/, ''), now, extra: { tohub: f.id } })); continue; }
    const P = tohubDest(f.name, text); if (!P) { skipped.push(`${f.name}（宛先が読めない）`); continue; }
    copied.push(mailAdd(dir, P, { from: 'secretary', title: f.name, body: text.replace(/^\uFEFF/, ''), kind: 'ask', now, extra: { tohub: f.id } }));
  }
  return { result: 'ok', copied, skipped, ideas };
}
// R4 の出口: 秘書の台帳（to-hub の親フォルダの「tazuna 秘書 台帳」）に試験の番号が載ったか
export function e2eLedgerHas(run, env = process.env, dir = '') {
  const sec = secretaryDir(dir, env);
  if (sec) { const f = join(sec, LEDGER_FILE); if (!existsSync(f)) return { error: `${LEDGER_FILE} が無い（auto.mjs secretary --out で書く）` }; return readFileSync(f, 'utf8').includes(run) ? statSync(f).mtime.toISOString() : ''; }
  const folder = env.TAZUNA_TOHUB_FOLDER; if (!folder || !env.TAZUNA_DRIVE_SA) return null;
  try {
    const tok = driveToken(env); const H = ['-H', `Authorization: Bearer ${tok}`];
    const parent = (curlJson([...H, `https://www.googleapis.com/drive/v3/files/${folder}?fields=parents`]).parents || [])[0]; if (!parent) return { error: 'to-hub の親フォルダが見えない（「tazuna 秘書」が鍵に共有されていない）' };
    const q = encodeURIComponent(`'${parent}' in parents and name = 'tazuna 秘書 台帳' and trashed=false`);
    const f = (curlJson([...H, `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,modifiedTime,mimeType)&orderBy=${encodeURIComponent('modifiedTime desc')}`]).files || [])[0]; if (!f) return { error: '台帳が見つからない' };
    // 台帳は Google ドキュメントのことも、ただの文字のファイル（text/plain）のこともある。後者は export で読めない（2026-12-09: 載っているのに「載っていない」と出た）
    const text = execFileSync('curl', ['-sS', '--max-time', '30', ...H, ledgerReadUrl(f)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (/^\s*\{\s*"error"/.test(text)) return { error: `台帳を読めない（${(/"message":\s*"([^"]{0,80})/.exec(text) || [])[1] || 'Drive の誤り'}）` };
    return text.includes(run) ? f.modifiedTime : '';
  } catch (e) { return { error: `台帳を読めない（${String(e.message || e).split('\n')[0].slice(0, 80)}）` }; } // 鍵なしと取り違えない（12/6 URL の空白で落ちていたのを「鍵なし」と出し、人に共有を頼んだ）
}
// 秘書の台帳を、AI を起こさずにその場で書き直す（2026-12-09 秘書経由の人の問い「呼び鈴で知らせる仕組みじゃなかった？ 1 時間は保険では？」:
//   台帳は毎時の hub 当番が写しの定期実行を起こすまで古いままで、秘書宛ての知らせが最大 1 時間遅れていた）。
//   鍵（TAZUNA_DRIVE_SA）で、今ある台帳の中身だけを入れ替える（新しいファイルは作らない＝鍵の容量は要らない）。鍵・台帳が無ければ何もしない（定期の写しが保険で残る）
export const LEDGER_NAME = 'tazuna 秘書 台帳';
export function ledgerBody(text, { commit = '', repo = '', now = new Date().toISOString() } = {}) { return `tazuna 秘書の台帳（${repo || 'リポジトリ'} の secretary ブランチの写し）\n写した時刻: ${now} 元のコミット: ${commit}\n\n${text}`; }
export function ledgerPut(text, { env = process.env, commit = '', repo = '', now, http } = {}) {
  const folder = env.TAZUNA_TOHUB_FOLDER; if (!folder || !env.TAZUNA_DRIVE_SA) return { skip: '鍵が無い（定期の写しに任せる）' };
  try {
    const tok = http ? '' : driveToken(env); const call = http || ((args, input) => execFileSync('curl', ['-sS', '--max-time', '60', '-H', `Authorization: Bearer ${tok}`, ...args], { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 64 << 20 }));
    const parent = (JSON.parse(call([`https://www.googleapis.com/drive/v3/files/${folder}?fields=parents`])).parents || [])[0]; if (!parent) return { error: '「tazuna 秘書」フォルダが鍵に共有されていない' };
    const q = encodeURIComponent(`'${parent}' in parents and name = '${LEDGER_NAME}' and trashed=false`);
    const f = (JSON.parse(call([`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,modifiedTime,mimeType)&orderBy=${encodeURIComponent('modifiedTime desc')}`])).files || [])[0];
    if (!f) return { skip: '台帳がまだ無い（最初の 1 枚は定期の写しが作る）' };
    if (f.mimeType !== 'text/plain') return { skip: '台帳が文字だけのファイルでない（定期の写しに任せる）' };
    const body = ledgerBody(text, { commit, repo, now });
    const r = call(['-X', 'PATCH', `https://www.googleapis.com/upload/drive/v3/files/${f.id}?uploadType=media&fields=id,modifiedTime`, '-H', 'Content-Type: text/plain; charset=utf-8', '--data-binary', '@-'], body);
    let j = {}; try { j = JSON.parse(r); } catch { /* 読めない返事 */ } if (!j.id) return { error: `台帳を書けない（${(/"message":\s*"([^"]{0,80})/.exec(r) || [])[1] || '返事が読めない'}）` };
    const back = call([ledgerReadUrl(f)]); if (!back.startsWith(body.slice(0, 200))) return { error: '書いた台帳を読み直したら中身が違う' };
    return { ok: true, id: f.id, at: j.modifiedTime || '' };
  } catch (e) { return { error: `台帳を書けない（${String(e.message || e).split('\n')[0].slice(0, 80)}）` }; }
}
export const ledgerReadUrl = (f) => `https://www.googleapis.com/drive/v3/files/${f.id}${String(f.mimeType || '').startsWith('application/vnd.google-apps.') ? '/export?mimeType=text/plain' : '?alt=media'}`;
// 受け口とダッシュボードの場所は room.json の page_base から（無ければ R5/R6 は見ない）
export function e2eHost(dir) { try { const u = new URL(JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')).page_base || ''); return u.host; } catch { return ''; } }
// 送り先は page_base の書き方に合わせる（http の手元のサーバーにも届く。2026-12-08 ワークステーション: https 固定で届かなかった）
export function e2eOrigin(dir) { try { return new URL(JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')).page_base || '').origin; } catch { return ''; } }
const originOf = (h) => (/^https?:\/\//.test(String(h || '')) ? String(h).replace(/\/+$/, '') : h ? `https://${h}` : '');
// R5 の入口: 受け口に試しのカードを押す（Access のサービストークンで入る。受け口は test-e2e- のカードだけ本人のメール無しで受ける）
export function e2ePress(run, { host = '', run: exec = execFileSync } = {}) {
  if (!host) return { result: 'skip（room.json に page_base が無い）' };
  const card = e2eCard(run); const text = JSON.stringify({ id: card, chose: E2E_CHOSE });
  try {
    const o = originOf(host); const out = exec('curl', ['-sS', '-m', '30', '-o', '-', '-w', '\n%{http_code}', '-X', 'POST', `${o}/api/reply?e2e=${card}`, '-H', 'content-type: application/json', '-H', `origin: ${o}`, '--data', JSON.stringify({ sheet: 'approvals', kind: card, text })], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const code = String(out).trim().split('\n').pop(); return { result: code === '200' ? 'ok' : `http ${code} ${String(out).split('\n')[0].slice(0, 60)}` };
  } catch (e) { return { result: `err ${String(e.message || e).split('\n')[0].slice(0, 80)}` }; }
}
// R6・R7 の出口: 配信されたダッシュボード（HTML）。読めなければ null
export function e2eRoomHtml({ host = '' } = {}) {
  if (!host) return null;
  try { return execFileSync('curl', ['-sS', '-m', '30', `${originOf(host)}/room/`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }); } catch { return null; }
}
export function e2eRoomHas(run, { host = '' } = {}) { const h = e2eRoomHtml({ host }); return h === null ? null : h.includes(e2eShowCard(run)); }
// R7: チャットで答えた（ステータスの answered/answers にある）のに、画面の Action Required に畳まれずに出ているカード。
//   画面の作られた時刻（data-built）がステータスの最後の変更より前なら「配信待ち」（late: false）で、次の配信（hub 当番の回）で消える
export function e2eAnsweredShown(dir, html, { lastStatus = '' } = {}) {
  const h = String(html || ''); const a = h.indexOf('<section id="turn">'); const b = a < 0 ? -1 : h.indexOf('</section>', a); const sec = a < 0 || b < 0 ? '' : h.slice(a, b);
  const built = (/data-built="([^"]+)"/.exec(h) || [])[1] || '';
  const ans = answeredOf(null, loadThreads(dir).list);
  const shown = [...sec.matchAll(/data-approval="([^"]+)"/g)].map((m) => m[1]).filter((id, i, x) => x.indexOf(id) === i).filter((id) => {
    if (!ans.cards[id]) return false; const k = sec.indexOf(`data-approval="${id}"`); const head = sec.slice(0, k);
    return !(head.lastIndexOf('<details class="more stale"') > head.lastIndexOf('</details>')); // 済みの束の中は数えない
  });
  return { shown, built, waitingDeploy: !!(shown.length && lastStatus && built && ms(built) < ms(lastStatus)) };
}
// 入口を叩く（e2e kick）: R1 各 P を起動用 URL で起こす・R3 to-hub に書類・R5 受け口に押す。main に試しが入ってから回す
export function e2eKick(dir, run, o = {}) {
  const rec = e2eRecord(dir, run); if (!rec) throw new Error(`${run} の記録が無い（先に e2e start をマージ）`);
  const now = o.now || new Date().toISOString(); const k = {};
  for (const P of rec.targets) k[`R1:${P}`] = ringFire(dir, P, { env: o.env, run: o.exec, why: `E2E ${run}` }).result;
  k.R3 = (o.tohub || e2eTohub)(run, rec.from, o.env || process.env, dir).result;
  k.R5 = (o.press || e2ePress)(run, { host: e2eOrigin(dir) }).result;
  return { run, at: now, kicked: k };
}
// 出口を見る（e2e result）: dir は main の中身。ext は外の出口（台帳・画面）を見る関数。全部そろうか E2E_MAX_H を過ぎたら done
export function e2eEval(dir, rec, { now = new Date().toISOString(), ledger = null, room = null, answeredShown = null } = {}) {
  const r = {}; const at = (t) => (t ? noticeAt(t) : '');
  for (const P of rec.targets) {
    const f = rec.mail[P]; const m = loadMail(dir, P).find((x) => x.file === f);
    r[`R1:${P}`] = m && m.status !== 'open' ? { ok: true, at: at(m.read_at) } : { ok: false, why: m ? 'まだ読まれていない' : 'mail が無い' };
    const back = loadMail(dir, rec.from).find((x) => x.reply_to === f);
    r[`R2:${P}`] = back ? { ok: true, at: at(back.at) } : { ok: false, why: '返事が戻っていない' };
  }
  let boxes = []; try { boxes = readdirSync(join(dir, 'mail')).filter((x) => /^P\d+$/.test(x)); } catch { /* 無い */ }
  const sec = boxes.flatMap((P) => loadMail(dir, P)).find((m) => /^secretary$/i.test(m.from) && m.title.includes(rec.run));
  r.R3 = sec ? { ok: true, at: at(sec.at) } : { ok: false, why: rec.kicked?.R3 === 'nokey' ? '鍵なし（to-hub に書けない）' : 'mail に写されていない' };
  r.R4 = ledger === null ? { ok: false, why: '台帳を読めない（鍵なし）' } : ledger?.error ? { ok: false, why: ledger.error } : ledger ? { ok: true, at: at(ledger) } : { ok: false, why: '台帳に載っていない' };
  let card = null; try { card = JSON.parse(readFileSync(join(dir, 'approvals', `${rec.card}.json`), 'utf8')); } catch { /* 無い */ }
  r.R5 = card?.state === 'decided' ? { ok: true, at: at(card.decided_at) } : { ok: false, why: String(rec.kicked?.R5 || '').startsWith('ok') ? '押したが決まっていない' : `押せなかった（${rec.kicked?.R5 || '未'}）` };
  { const am = loadMail(dir, rec.from).find((x) => x.title === `ダッシュボードの答え ${rec.card}`); // R8 押した答えが担当（試しでは試験役）の受け取り箱に届いて読まれた（2026-12-07 P4: 答えが担当へ届かなかった）
    const said = am ? readFileSync(join(dir, am.file), 'utf8').includes(`「${E2E_CHOSE}」を選んだ`) : false; // 答えの文まで確かめる（2026-12-07 本文が「?」）
    r.R8 = am && said && am.status !== 'open' ? { ok: true, at: at(am.read_at || am.at) } : { ok: false, why: !am ? '答えの mail が置かれていない' : !said ? `答えの文が mail に無い（「${E2E_CHOSE}」のはず）` : '受け取り箱が読んでいない' }; }
  // R9 押した答えが担当スレッドへ直接届き、担当が answered を書いた（--thread <試験役のステータスの id> を付けて始めた回だけ見る。2026-12-08 P4: 統括が渡さずに止まった）
  if (rec.thread) { const st = loadThreads(dir).list.find((t) => t.id === rec.thread); r.R9 = st && (st.answered || []).includes(rec.card) ? { ok: true } : { ok: false, why: !st ? `ステータス ${rec.thread} が無い` : '担当が answered を書いていない（統括がまだ渡していないか、担当がまだ動いていない）' }; }
  r.R6 = room === null ? { ok: false, why: '画面を読めない' } : room ? { ok: true } : { ok: false, why: '画面に出ていない' };
  const S = answeredShown; r.R7 = S === null ? { ok: false, why: '画面を読めない' } : !S.shown.length ? { ok: true } : { ok: false, why: `${S.waitingDeploy ? '配信待ち' : '答えたのに出ている'}: ${S.shown.slice(0, 3).join('・')}${S.shown.length > 3 ? ' …' : ''}` };
  const all = Object.values(r).every((x) => x.ok); const late = ms(now) - ms(rec.at) > E2E_MAX_H * HOUR;
  return { ...rec, routes: r, state: all ? 'ok' : late ? 'failed' : 'started', checked: now };
}
export function e2eText(rec) {
  const L = [`E2E ${rec.run}（${noticeAt(rec.at)}・${rec.from}）: ${rec.state === 'ok' ? '✓ 全部つながった' : rec.state === 'failed' ? '✗ つながらない経路がある' : '… 待っている'}`];
  for (const [k, v] of Object.entries(rec.routes || {})) L.push(`  ${v.ok ? '✓' : '✗'} ${k.padEnd(7)} ${v.ok ? v.at || '' : v.why}`);
  return L.join('\n');
}
// 回し忘れ（e2e due）: 最後に通った試験より後に、連絡の仕組みに触れたコミットが main にあるか
// 比べる基準（2026-12-09 1 台完結の PC: origin/main が無いと git diff が例外で止まった）: --ref を渡せばそれ、無ければ origin/main、
//   それも無い（リモートの無い手元だけの git）なら手元の HEAD を基準に、まだコミットしていない変更（足したファイルも）を見る
export function gitBase(top, given = '', { run = execFileSync } = {}) {
  const git = (a) => run('git', ['-c', 'core.quotePath=false', '-C', top, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  const has = (r) => { try { git(['rev-parse', '-q', '--verify', `${r}^{commit}`]); return true; } catch { return false; } };
  const ref = given || (has('origin/main') ? 'origin/main' : 'HEAD'); const local = !given && ref === 'HEAD';
  const lines = () => {
    if (!local) return String(git(['diff', '--name-status', `${ref}...HEAD`])).split('\n').filter(Boolean);
    const ch = has('HEAD') ? String(git(['diff', '--name-status', 'HEAD'])).split('\n').filter(Boolean) : [];
    const add = String(git(['ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean).map((f) => `A\t${f}`);
    return [...ch, ...add];
  };
  const show = (f) => { try { return String(git(['show', `${ref}:${f}`])); } catch { return null; } };
  return { ref, local, label: local ? '手元の HEAD（まだコミットしていない変更）' : ref, lines, show };
}
// 試験が仕組みの変更を確かめたと言えるか（2026-12-13 P5 の受け取り箱を作り直す途中で止めていた回）: 全部 ✓、または ✗ が「起こせなかった P」（起こした結果が ok でない）の
//   R1・R2 だけ。その P のことは「宛先が mail を読んでいない」と ✗ の試験（e2efail）で別に知らせるので、ほかの変更まで「回していない」と言い続けない
export function e2eCovers(x) {
  if (!x) return false; if (x.state === 'ok') return true; if (x.state !== 'failed' || !x.routes) return false;
  const bad = Object.entries(x.routes).filter(([, v]) => v && !v.ok).map(([k]) => k);
  return bad.length > 0 && bad.every((k) => { const m = /^R[12]:(P\d+)$/.exec(k); return m && String((x.kicked || {})[`R1:${m[1]}`] || '') !== 'ok'; });
}
export function e2eDue(dir, { root = '.', ref = 'origin/main', since = '' } = {}) {
  const ok = since || e2eRuns(dir).filter(e2eCovers).map((x) => x.at).sort().pop() || '1970-01-01T00:00:00Z';
  const hub = relative(root, dir).split('\\').join('/') || '.'; const git = (a) => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }); } catch { return ''; } };
  const out = new Map();
  // リモートが無い（手元だけの git・2026-12-08 ワークステーション）: origin/main の代わりに手元の HEAD と、まだコミットしていない変更を見る
  if (!git(['rev-parse', '--verify', '-q', ref]).trim()) {
    ref = git(['rev-parse', '--verify', '-q', 'HEAD']).trim() ? 'HEAD' : '';
    const paths = [...E2E_FILES.map((f) => join(hub, f)), ...E2E_SRC, '.claude/skills/tazuna-auto/bin/auto.mjs'];
    const dirty = git(['status', '--porcelain', '--', ...paths]).split('\n').filter(Boolean).map((l) => l.slice(3));
    if (dirty.length) out.set('(手元)', `(手元) まだコミットしていない変更: ${dirty.slice(0, 3).join('・')}${dirty.length > 3 ? ' …' : ''}`);
    if (!ref) return { since: ok, commits: [...out.values()], local: true };
  }
  for (const l of git(['log', ref, `--since=${ok}`, '--format=%h %s', '--', ...E2E_FILES.map((f) => join(hub, f)), ...E2E_SRC]).split('\n').filter(Boolean)) out.set(l.split(' ')[0], l);
  let cur = ''; for (const l of git(['log', ref, `--since=${ok}`, '-p', '-U0', '--format=@C %h %s', '--', '.claude/skills/tazuna-auto/bin/auto.mjs']).split('\n')) {
    if (l.startsWith('@C ')) { cur = l.slice(3); continue; }
    if (cur && (/^@@.*@@/.test(l) ? E2E_FUNCS.test(l.replace(/^@@[^@]*@@/, '')) : /^[+-](?![+-])/.test(l) && E2E_FUNCS.test(l))) out.set(cur.split(' ')[0], cur);
  }
  // 浅い clone（新しいセッション）の一番古いコミットは、履歴の境目なので全部のファイルを「足した」ように見える。仕組みの変更ではないので数えない
  //   （2026-12-25: 受け取り箱の印だけのコミット #9297 が「連絡の仕組みを変えたのに E2E を回していない」に出た）
  const edge = new Set(git(['rev-parse', '--git-path', 'shallow']).trim() ? (() => { try { return readFileSync(resolve(root, git(['rev-parse', '--git-path', 'shallow']).trim()), 'utf8').split('\n').map((x) => x.trim().slice(0, 7)).filter(Boolean); } catch { return []; } })() : []);
  return { since: ok, commits: [...out.values()].filter((l) => !/\bE2E\b|e2e-\d/.test(l) && ![...edge].some((h) => l.startsWith(h))) };
}
// 取りこぼし（試験が通ったのにつながらなかった不具合）: case が空のものは、次の試験を見直すまで e2e check を通さない
export function e2eEscapes(dir) { try { return JSON.parse(readFileSync(join(dir, E2E_DIR, 'escapes.json'), 'utf8')).filter((x) => x && x.what); } catch { return []; } }
// 点検（e2e check）: 流す前に、古い指示文・モデル・鍵・版のずれ・古い仕組みの残り・取りこぼしを数える（AI なし）
//   triggers: list_triggers の結果（JSON。無ければ定期実行は見ない）
// 指示文が指すリポジトリの置き場所（tazuna/… の .json・.md）のうち、入れ物のフォルダごと無いもの（2026-12-17: P2 の定期実行 3 本が、移した後の tazuna/auto/threads/ を指したままだった）。<P> などの置き換え前の形は見ない
export function deadPaths(text, root = '.') {
  const out = new Set();
  for (const m of String(text || '').matchAll(/(?:^|[\s`'"(（「])(tazuna\/[A-Za-z0-9_./-]+\.(?:json|md))/g)) { const p = m[1]; if (/[<>*]/.test(p)) continue; if (!existsSync(join(root, dirname(p)))) out.add(p); }
  return [...out];
}
export function e2eCheck(dir, { env = process.env, triggers = null, root = '.' } = {}) {
  const bad = []; const ok = []; let ids = {}; let noFire = false; try { ids = JSON.parse(readFileSync(join(dir, 'fire.json'), 'utf8')); } catch { noFire = true; }
  const v = toolVersion(); const Ps = Object.keys(ids).filter((k) => /^P\d+$/.test(k)).sort();
  const list = triggers ? (Array.isArray(triggers) ? triggers : triggers.triggers || triggers.data || []) : null;
  if (noFire && !list) bad.push('fire.json が無い（起動用 URL を使わない型なら、定期実行の指示文を --triggers に渡せば照らせる）');
  // 起動用 URL の設定が無くても、渡した指示文は全部照らす（2026-12-08 ワークステーション: 設定が無いと一件も照らさずに通った）。消えたコマンドの呼び出しも探す
  if (list) for (const t of list) {
    const prompt = promptOf(t); const name = String(t.name || t.id || '?');
    if (!/auto\.mjs|inbox\.md|hub-duty|\[Scheduled\]|【定期実行】/.test(`${name}\n${prompt}`)) continue;
    for (const c of staleCalls(prompt)) bad.push(`${name}: 指示文が無くなったコマンド「auto.mjs ${c}」を呼んでいる（上げた版で消えた。手順書の今の呼び方に直す）`);
    if (!Ps.length && /auto\.mjs\s+watch|watch\s+P\d|run_in_background/.test(prompt)) bad.push(`${name}: 古い番人の指示が残っている（指示文を「inbox.md を読んで 1 回行う」だけに直す）`);    for (const pth of deadPaths(prompt, root)) bad.push(`${name}: 指示文が無い置き場所「${pth}」を指している（置き場所を移した後の古い指示。今の置き場所に直す）`);
  }
  for (const P of Ps) {
    const key = env[`TAZUNA_FIRE_${P}`] || new RegExp(`(?:^|[\\s,;])${P}[=:]`).test(env.TAZUNA_FIRE || '');
    if (!key) bad.push(`${P}: 鍵が無い（TAZUNA_FIRE_${P}）`);
    if (list) {
      const t = list.find((x) => x.id === ids[P]);
      if (!t) bad.push(`${P}: 定期実行 ${ids[P]} が見つからない`);
      else {
        const prompt = promptOf(t);
        if (t.enabled === false) bad.push(`${P}: 定期実行が止まっている`);
        if (t.last_run && t.last_run.status && !/SUCCEEDED/.test(String(t.last_run.status))) bad.push(`${P}: 定期実行の最後の回が動かなかった（${t.last_run.status}${t.last_run.failure_reason && !/UNSPECIFIED/.test(t.last_run.failure_reason) ? `・${t.last_run.failure_reason}` : ''}。同時に動かせる作業の上限のときは、動いている作業が減ってから ring で起こす）`);
        if (!/inbox\.md/.test(prompt)) bad.push(`${P}: 指示文が古い（inbox.md の手順を指していない）`);
        if (/create_trigger/.test(prompt)) bad.push(`${P}: 指示文に直送の段（create_trigger）が残っている。外す（答えは統括が担当へ渡す。2026-12-08 人の判断「統括経由のまま」）`);
        if (/auto\.mjs\s+watch|watch\s+P\d|run_in_background/.test(prompt)) bad.push(`${P}: 古い番人の指示が残っている（指示文を「inbox.md を読んで 1 回行う」だけに直す）`);
        if (/このスレッドに「担当|post_message\s*で「担当|「お願い:/.test(prompt)) bad.push(`${P}: 受け渡しを人のチャットに書く指示が残っている（inbox.md「起こされ方」: 人へのお願いは書かない。道具が無い回の「統括へ（人の作業なし）」1 行だけ）`);
        const model = String(t.job_config?.ccr?.session_context?.model || t.model || ''); if (model && !/haiku/i.test(model)) bad.push(`${P}: モデル ${model}（決まりは haiku）`);
      }
    }
    let seen = {}; try { seen = JSON.parse(readFileSync(join(dir, 'mail', P, '_seen.json'), 'utf8')); } catch { /* 無い */ }
    if (seen.v && v && seen.v !== v) bad.push(`${P}: 最後に起きた回の道具 v${seen.v}（今は v${v}）`);
  }
  let legacy = []; try { legacy = JSON.parse(readFileSync(join(dir, E2E_DIR, 'legacy.json'), 'utf8')); } catch { /* 無い */ }
  for (const L of legacy) for (const pat of L.grep || []) {
    let hits = ''; try { hits = execFileSync('git', ['grep', '-l', '-E', pat, '--', ...(L.where || ['.'])], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* 0 件 */ }
    if (hits) bad.push(`古い仕組み「${L.name}」が残っている: ${hits.split('\n').slice(0, 3).join('・')}${hits.split('\n').length > 3 ? ' …' : ''}`);
  }
  for (const e of loadApprovals(dir).errors) bad.push(`カードが読めない（画面に「読めない」と出て畳めない）: ${e}`);
  for (const x of e2eEscapes(dir)) if (!x.case) bad.push(`取りこぼし「${x.what}」を捕まえる試しがまだ無い（escapes.json の case）`);
  if (!bad.length) ok.push(`点検 ✓（${Ps.length} P・道具 v${v}）`);
  return { ok: !bad.length, bad, notes: ok };
}
const promptOf = (t) => String(t?.job_config?.ccr?.events?.[0]?.data?.message?.content || t?.prompt || t?.instructions || (typeof t === 'string' ? t : JSON.stringify(t)));
// 道具が知っているコマンド（この auto.mjs の main の分岐）。上げた後に、手順書・定期実行の指示文が消えたコマンドを呼んでいないかを見る
let knownCache = null;
export function knownCommands() { if (!knownCache) { const src = readFileSync(fileURLToPath(import.meta.url), 'utf8'); knownCache = new Set([...src.matchAll(/cmd === '([a-z0-9-]+)'/g)].map((m) => m[1])); } return knownCache; }
export function staleCalls(text) { const k = knownCommands(); return [...new Set([...String(text || '').matchAll(/auto\.mjs\s+([a-z][a-z0-9-]*)/g)].map((m) => m[1]).filter((c) => !k.has(c)))]; }
// 上げた後の点検（upgrade-check・2026-12-08 ワークステーション）: ①手順書・CLAUDE.md・運用の表が消えたコマンドを呼んでいないか ②同じ節が 2 つ並んでいないか（README・CLAUDE.md）③運用の型
//   triggers: 定期実行の指示文（list_triggers の結果か [{ name, prompt }]）。渡せばそれも照らす。mail・試験の記録は昔の文なので見ない
// 定期実行の作業フォルダ（アプリの定期実行の JSON。cwd・working_directory・folder など）と、そこがパッケージの入れ物か（install.mjs と VERSION と export/ がある）
export const trigFolderOf = (t) => String(t?.cwd || t?.working_directory || t?.workingDirectory || t?.folder || t?.directory || t?.workspace || '').trim();
export const isPkgFolder = (p) => { if (/(^|[\\/])tazuna-pkg[^\\/]*([\\/]|$)/.test(String(p))) return true; try { return existsSync(join(p, 'install.mjs')) && existsSync(join(p, 'VERSION')) && !existsSync(join(p, '.claude')); } catch { return false; } };
export function upgradeCheck(dir, { root = '.', triggers = null } = {}) {
  const bad = []; const setup = []; // setup: 道具の不具合でなく、この環境で人が用意する物（終わりの番号は 1 にしない。直し方は features に出る）
  const files = [];
  const walk = (d, depth = 0) => { let es = []; try { es = readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = join(d, e.name); if (e.isDirectory()) { if (depth < 3 && !['mail', 'runs', 'ideas', '.local', 'node_modules', '.git', 'threads', 'approvals'].includes(e.name)) walk(p, depth + 1); } else if (/\.(md|json|yaml|sh)$/.test(e.name) && !['legacy.json', 'escapes.json'].includes(e.name)) files.push(p); } };
  walk(dir); for (const f of ['CLAUDE.md', 'README.md']) if (existsSync(join(root, f))) files.push(join(root, f));
  for (const f of files) { let t = ''; try { t = readFileSync(f, 'utf8'); } catch { continue; } for (const c of staleCalls(t)) bad.push(`${relative(root, f).split('\\').join('/')}: 無くなったコマンド「auto.mjs ${c}」を呼んでいる`); }
  for (const t of triggers ? (Array.isArray(triggers) ? triggers : triggers.triggers || triggers.data || []) : []) { const w = trigFolderOf(t); if (w && isPkgFolder(w)) bad.push(`定期実行「${t.name || t.id}」: 作業フォルダ ${w} がパッケージの入れ物（作業フォルダは使うリポジトリにする。入れ物を作業フォルダにすると使用中で入れ替えられない。アプリの定期実行は作り直さず、設定の作業フォルダだけ変える）`); }
  for (const t of triggers ? (Array.isArray(triggers) ? triggers : triggers.triggers || triggers.data || []) : []) for (const c of staleCalls(promptOf(t))) bad.push(`定期実行「${t.name || t.id}」: 無くなったコマンド「auto.mjs ${c}」を呼んでいる（指示文を直す）`);
  for (const f of ['CLAUDE.md', 'README.md', relative(root, join(dir, 'README.md')).split('\\').join('/')]) {
    let t = ''; try { t = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    for (const lv of [2, 3]) { const heads = [...t.matchAll(new RegExp(`^${'#'.repeat(lv)} (.+)$`, 'gm'))].map((m) => m[1].trim()); const dup = heads.filter((h, i) => heads.indexOf(h) !== i); for (const h of new Set(dup)) bad.push(`${f}: 同じ節「${h}」が 2 つ並んでいる（前の版の方を消す。CLAUDE.md の tazuna の印の間は setup --write が消す）`); }
  }
  for (const x of sessionNameIssues(dir)) bad.push(x);
  const pattern = runPattern(dir, { root }); const notes = [];
  // ④ ダッシュボードが新しい版か（2026-12-22 別 PC: 上げても画面が古い）。手元のサーバーは道具の更新を 1 分ごとに見て自分で立て直す
  if (pattern.served) { let sv = null; try { sv = JSON.parse(readFileSync(join(dir, LOCAL, 'serve.json'), 'utf8')); } catch { /* 無い */ }
    const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
    if (!sv || !alive(sv.pid)) setup.push('ダッシュボードのサーバーが動いていない（auto.mjs serve-autostart で登録、すぐ見るなら auto.mjs serve）');
    else if (sv.code !== toolCode()) notes.push('ダッシュボードのサーバーは古い版で動いている。1 分以内に自分で新しい版に立て直す（画面も 1 分以内に読み直す）');
    else notes.push('ダッシュボードのサーバーは新しい版で動いている'); }
  // ⑤ 資料などのスキルが入っていて、呼ばれる決まりが CLAUDE.md にあるか（2026-12-22 別 PC: 資料づくりのスキルが使われない）
  const sk = join(root, '.claude', 'skills');
  for (const n of TAZUNA_USE_SKILLS) { const f = join(sk, n, 'SKILL.md'); if (!existsSync(join(sk, n))) continue; let t = ''; try { t = readFileSync(f, 'utf8'); } catch { bad.push(`.claude/skills/${n}/SKILL.md が無い（スキルとして呼ばれない。install.mjs --update で入れ直す）`); continue; }
    if (!/^---[\s\S]*?\nname:\s*\S[\s\S]*?\ndescription:\s*\S[\s\S]*?\n---/.test(t)) bad.push(`.claude/skills/${n}/SKILL.md の頭に name・description が無い（スキルとして呼ばれない）`); }
  if (existsSync(join(sk, 'tazuna-docs'))) { let cm = ''; try { cm = readFileSync(join(root, 'CLAUDE.md'), 'utf8'); } catch { /* 無い */ }
    if (!/\/tazuna-docs/.test(cm)) bad.push('CLAUDE.md に「資料は /tazuna-docs で作る」決まりが無い（install.mjs --update が印の間に書く。--no-claude-md で入れたなら外して入れ直す）');
    const py = process.platform === 'win32' ? 'python' : 'python3'; try { execFileSync(py, ['-c', 'import pptx'], { stdio: 'ignore', timeout: 20000 }); } catch { setup.push(`資料の PPTX に要る python-pptx が無い（${py} -m pip install -r tools/tazuna/docs/requirements.txt）`); } }
  // ⑥ これまでの成果がダッシュボードの Outputs に出るか（2026-12-22 別 PC: これまでの作業が出ない）
  { let cfg = {}; try { cfg = JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')); } catch { /* 無い */ }
    const sh = cfg.shelf || shelfDefault(dir)?.shelf; const count = (d) => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('_')).length; } catch { return 0; } };
    if (sh) { const n = ['explain_dir', 'talks_dir', 'reports_dir', 'diagrams_dir'].reduce((a, k) => a + (sh[k] ? count(resolve(root, String(sh[k]))) : 0), 0); notes.push(`これまでの成果 ${n} 件をダッシュボードの Outputs に出す（${cfg.shelf ? 'room.json の shelf' : 'サーバーが出しているフォルダ'}）`); }
    else if (!pattern.served) notes.push('Outputs の棚（room.json の shelf）が無い。成果の置き場があれば shelf に書くと Outputs に出る'); }
  return { ok: !bad.length, bad, setup, notes, pattern };
}
// この環境の点検（features）に渡す運用の点検。中身は今ある点検をそのまま呼ぶ（二重に持たない）
export function envState(dir, { root = gitRoot(dir) || '.' } = {}) {
  const su = loadSetup(dir); const pattern = runPattern(dir, { root }); let st = null; let uc = null;
  const place = (id) => { st ||= placeStatus(su.places, { dir, root, patrol: loadPatrol(dir), threads: loadThreads(dir), server: su.server }); const x = st.find((y) => y.id === id); return x?.lapse ? { ok: false, why: x.lapse } : { ok: true, note: x?.at ? `最後に動いた ${jstShort(x.at)}` : '' }; };
  const up = () => (uc ||= upgradeCheck(dir, { root }));
  const checks = {
    server: () => { const l = up().setup.find((x) => /サーバー/.test(x)); return l ? { ok: false, why: 'サーバーが動いていない' } : { ok: true }; },
    duty: () => place('duty'),
    wake: () => {
      if (pattern.wake === 'fire') return { ok: true, note: '起動用 URL で起こす' };
      if (pattern.wake === 'interval') return { ok: true, note: '定期の回だけで届く（間隔ぶん遅れる）' };
      const no = (loadRegistry(dir).projects || []).map((p) => p.code).filter((c) => c && !leadAppName(dir, c));
      return no.length ? { ok: false, why: `統括のセッションの名前（session_name）が無い: ${no.join('・')}` } : { ok: true, note: '同じ PC のセッションへ名前で送る' };
    },
    secretary: () => { if (pattern.secretary !== 'file') return place('secb'); const f = join(process.env.TAZUNA_SECRETARY_DIR || join(dir, 'secretary'), '台帳.md'); return existsSync(f) ? { ok: true } : { ok: false, why: `台帳がまだ無い（${norm(f)}）` }; },
    rules: () => { const b = up().bad; return b.length ? { ok: false, why: `${b[0]}${b.length > 1 ? ` ほか ${b.length - 1} 件` : ''}` } : { ok: true }; },
  };
  return { root, pattern, checks, setup: su, drift: drifts(su.answers, pattern) };
}
const jstShort = (t) => { const d = new Date(ms(t) + 9 * HOUR); return Number.isNaN(+d) ? '' : `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${d.toISOString().slice(11, 16)}`; };
// ダッシュボードの「この環境」に渡す物
export function envInputs(dir) {
  const e = envState(dir); const rows = featureRows(dir, { root: e.root, checks: e.checks }); if (!rows.length) return null;
  return { rows, version: toolVersion(), rec: loadRecord(dir), drift: e.drift, conf: conflicts(dir, e.root), served: e.pattern.served, setup: e.setup, flow: loadFlow(), upgrade: loadUpgrade(dir), hub: norm(relative(e.root, resolve(dir))) || '.' };
}
// 見える不具合の点検（2026-12-08 QA・人の指示「自分で自分を直す」）: 人の目から見て壊れているものだけを数える。
//   見つけるのは道具（hub 当番の回で回す）、直すのは品質担当のスレッド（registry の role: qa）。定期実行は増やさない
export const SEE_KINDS = { idea: 'IDEA に担当が決まっていない', unhanded: 'ダッシュボードの答えが担当へ渡っていない', ungot: '答えを担当が受け取っていない', mailhand: '届いた連絡を担当へ渡していない', unapplied: '押したボタンが反映されていない', oldcard: '長く待っているカード', thincard: '説明の足りないカード', badcard: '読めないカード・登録', nochat: 'チャットに出ていないカード', live: '許可待ち・入力待ちがダッシュボードに出ない（一覧の写しが古い）', ledger: '秘書の台帳が古い', inbox: '受け取り箱が止まっている', e2e: '仕組みを変えた後の回帰テスト（通し試験）がまだ', e2efail: '通し試験でつながらない経路がある', mail: '届いた連絡が読まれていない（受け取り箱が起きていない・上限で動けなかった）' };
export const SEE_PROGRESS_H = 24; export const SEE_OLD_H = 72;
export function e2eSee(dir, { now = new Date().toISOString(), today = now.slice(0, 10), openPrs } = {}) {
  // 開いている PR の番号（取れた回だけ・100 件未満のときだけ信じる）。チャットで答えたカードの PR が閉じられた（マージなし）なら、そのカードは「決まった」にならないので数えない
  // 開いている PR の一覧は audit にも渡す（2026-12-25: 渡していなかったので、マージ済み PR のカードが e2e see・催促・見回りでだけ止まりに出続けた。CLI の audit だけ直っていた）
  const gh = openPrs ? Object.defineProperty([], 'allOpen', { value: new Set([...openPrs].map(Number)) }) : ghOpenPrs(dir, now);
  let openAll = gh.allOpen instanceof Set && gh.allOpen.size < 100 ? gh.allOpen : null;
  const inp = auditInputs(dir, today); const items = openLapses(audit({ ...inp, now, openPrs: gh }));
  const out = items.filter((x) => SEE_KINDS[x.kind]).map((x) => ({ kind: x.kind, label: SEE_KINDS[x.kind], what: x.what, since: x.since, project: x.project }));
  // 答えたのに「決まった」にならず、進行中に SEE_PROGRESS_H 時間より長く残るカード（画面に古いものが出続ける）
  const merged = new Set(mergedOf(inp.data, inp.merged).map(Number));
  const all = [...(inp.approvals.waiting || []), ...(inp.approvals.decided || [])];
  for (const a of all) {
    const sg = cardSignal(a, inp.answered, merged); if (!sg.by) continue; const st = sg.steps || [];
    if ((st[st.length - 1] || [])[1]) continue;
    if (all.some((x) => new RegExp(`^${String(a.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{1,2}$`).test(String(x.id || '')))) continue; // 出し直した（<id>-02 などがある）カードは、出したスレッドが answered で畳んだ古い方。「決まった」にはならない（2026-12-14: 取り下げた p3-qa-merge-6693 が出た）
    if (sg.by === 'chat' && a.pr && openAll && !openAll.has(Number(a.pr)) && !merged.has(Number(a.pr))) continue; // 答えの後に PR を閉じて別の PR で出し直した（2026-12-14 P5: p5-feed-repo の #6022 を閉じ #6029 で入れた。カードの pr を直すのは人の承認の種類なので担当は直せない）
    const at = ms(String((st[0] || [])[1] || a.decided_at || a.since || ''));
    if (Number.isFinite(at) && ms(now) - at > SEE_PROGRESS_H * HOUR && ms(now) - at <= ANSWERED_DAYS * 864e5) out.push({ kind: 'progress', label: '答えたのに「進行中」に残るカード', what: `カード ${a.id}（「${short(a.ask, 40)}」）は答えてから ${hoursAgo(now, at)} 時間「決まった」にならない`, since: new Date(at).toISOString(), project: '' });
  }
  // 「回答済」を押したのに、SEE_PROGRESS_H 時間たっても担当が答えを確かめないカード（2026-12-08 ユーザー: スレッドで答えたはずのとき）
  { const qs = loadQuestions(dir, loadThreads(dir));
    for (const a of inp.approvals.waiting || []) { const c = (qs[a.id] || {}).confirm; if (!c || !c.at) continue; if (cardSignal(a, inp.answered, merged).by) continue;
      const at = ms(c.at); if (Number.isFinite(at) && ms(now) - at > SEE_PROGRESS_H * HOUR && ms(now) - at <= ANSWERED_DAYS * 864e5) out.push({ kind: 'confirm', label: '「回答済」を押したのに確かめられないカード', what: `カード ${a.id}（「${short(a.ask, 40)}」）は「回答済」から ${hoursAgo(now, at)} 時間、担当が答えを反映していない`, since: new Date(at).toISOString(), project: c.P || '' }); } }
  // 直す人が来ないまま SEE_OLD_H 時間を超えた止まり（種類ごとの件数）。見つけても直されないのが一番の不具合
  const old = {}; for (const x of items) if (x.since && ms(now) - ms(x.since) > SEE_OLD_H * HOUR) old[x.label] = (old[x.label] || 0) + 1;
  for (const [l, n] of Object.entries(old)) out.push({ kind: 'old', label: '直されないまま 3 日を超えた止まり', what: `${l} ${n} 件`, since: '', project: '' });
  return out;
}
// 「大丈夫」の基準（2026-12-08 人の指示「ここまでくれば大丈夫という所まで仕上げて止まる」）: 見える不具合 0 件が SEE_OK_H 時間続く。
//   記録は patrol.json の see { at: 最後に見た時刻, n: 件数, green_since: 0 件が続いている始まり, done_at: 基準を満たしたと知らせた時刻 }。1 件でも出たら数え直す
export const SEE_OK_H = 24;
export function seeState(prev, n, now = new Date().toISOString()) {
  const p = prev || {}; const green = n === 0 ? (p.green_since || now) : '';
  const ok = !!green && ms(now) - ms(green) >= SEE_OK_H * HOUR;
  return { state: { at: now, n, green_since: green, done_at: ok ? (p.done_at || now) : '' }, reached: ok && !p.done_at };
}
export function seeText(see, now = new Date().toISOString()) {
  if (!see) return `自分で自分を修正する仕組み: 仕上げ中（完全に点検）。まだ点検の記録が無い（基準: 見える不具合 0 件が ${SEE_OK_H} 時間続く）`;
  if (see.done_at) return `自分で自分を修正する仕組み: 見守り中（基準を満たした: 見える不具合 0 件が ${SEE_OK_H} 時間続いた・${noticeAt(see.done_at)}）。点検は道具だけの軽い形で、品質担当は止まっている。1 件でも出たら仕上げに戻る`;
  if (see.n) return `自分で自分を修正する仕組み: 仕上げ中（完全に点検）。見える不具合 ${see.n} 件を品質担当が直している（基準: 0 件が ${SEE_OK_H} 時間続く・最後の点検 ${noticeAt(see.at)}）`;
  return `自分で自分を修正する仕組み: 仕上げ中（完全に点検）。見える不具合 0 件が ${hoursAgo(now, ms(see.green_since))} 時間続いている（基準 ${SEE_OK_H} 時間・最後の点検 ${noticeAt(see.at)}）`;
}
// 点検の結果が前回の知らせと違うときだけ、品質担当の箱へ 1 通置く（同じ中身は SEE_MAIL_H 時間に 1 回まで）
export const SEE_MAIL_H = 6; export const SEE_REPEAT_H = 24;
export function qaOwner(dir) { const reg = loadRegistry(dir); for (const p of reg.projects || []) for (const t of p.threads || []) if (t.role === 'qa') return { P: String(p.code || '').toUpperCase(), code: t.code }; return null; }
export function e2eSeeMail(dir, list, { now = new Date().toISOString(), from = 'P0' } = {}) {
  const o = qaOwner(dir); if (!o || !list.length) return '';
  const key = createHash('sha1').update(list.map((x) => `${x.kind}|${x.what.replace(/\d+ 時間/g, '')}`).sort().join('\n')).digest('hex').slice(0, 12);
  // 前回の知らせ（箱の中の QA の mail。front matter の see に中身の印）と同じ中身なら SEE_MAIL_H 時間は置かない。まだ読まれていない知らせがあれば重ねない
  const prev = loadMail(dir, o.P).filter((m) => /^QA: 見える不具合/.test(m.title || '')).sort((x, y) => ms(y.at) - ms(x.at))[0];
  if (prev && (prev.status === 'open' || (prev.see === key && ms(now) - ms(prev.at) < SEE_MAIL_H * HOUR))) return '';
  // 1 件ずつの印（see_items）。前の知らせを品質担当が済みにしてから SEE_REPEAT_H 時間は、前に無かった件が無ければ置かない
  //   （2026-12-13: 人の作業待ちの同じ 3 件が 2 時間おきに 3 通届き、受け取り箱がそのたび統括へ渡した）
  const ik = (x) => createHash('sha1').update(`${x.kind}|${x.what.replace(/\d+ (時間|分)/g, '')}`).digest('hex').slice(0, 8);
  const items = list.map(ik).sort().join(',');
  if (prev && prev.see_items && Number.isFinite(ms(prev.at)) && ms(now) - ms(prev.at) < SEE_REPEAT_H * HOUR) { const was = new Set(String(prev.see_items).split(',')); if (list.every((x) => was.has(ik(x)))) return ''; }
  const body = `見える不具合の点検（auto.mjs e2e see）で ${list.length} 件。品質担当（${o.code}）が roles/qa.md のとおり直す。\n\n${list.map((x) => `- ${x.label}: ${x.what}`).join('\n')}\n`;
  const file = mailAdd(dir, o.P, { from, title: `QA: 見える不具合 ${list.length} 件`, kind: 'notice', now, extra: { see: key, see_items: items }, body });
  return file;
}
export const E2E_LIVE_H = E2E_MAX_H; // 出口の待ち（E2E_MAX_H）の間は流している最中
export const e2eLive = (runs, now = Date.now()) => runs.filter((x) => x && x.state === 'started' && Number.isFinite(ms(x.at)) && (typeof now === 'number' ? now : ms(now)) - ms(x.at) < E2E_LIVE_H * HOUR).pop() || null;
export function e2eAuditOf(dir) {
  let root = ''; try { root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return { due: [], failed: [] }; }
  const runs = e2eRuns(dir); const last = runs[runs.length - 1];
  // 流している最中の試験（始めて E2E_LIVE_H 時間以内・まだ結果なし）があれば、それより前の変更は「回していない」と言わない（2026-12-12: 道具を入れるたび、試験の結果が出る 40 分の間に同じ知らせが届いていた）
  const live = e2eLive(runs);
  return { due: runs.length ? e2eDue(dir, { root, since: live ? live.at : '' }).commits : [], failed: last && last.state === 'failed' ? [last] : [] }; // 一度も回していない環境（配った直後）は回し忘れと言わない
}
// 秘書の伝言の行方と、秘書への返事（mail/S/）: 新しい MAIL_REPLY_D 日分
export function secretaryMailOf(dir, now) {
  const recent = (m) => { const t = Math.max(...[m.at, m.read_at, /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? `${m.date}T00:00:00+09:00` : ''].map(ms).filter(Number.isFinite), 0); return ms(now) - t <= MAIL_REPLY_D * 24 * HOUR; };
  const sent = []; let boxes = []; try { boxes = readdirSync(join(dir, 'mail')).filter((x) => /^P\d+$/.test(x)); } catch { /* mail が無い */ }
  for (const P of boxes) for (const m of loadMail(dir, P)) if (/^secretary$/i.test(m.from) && recent(m)) sent.push({ ...m, to: P });
  const replies = loadMail(dir, 'S').filter((m) => m.status !== 'done' && m.status !== 'declined' && recent(m));
  return { sent, replies };
}
// 返事の本文が「人の OK・判断が要る」と言っている（カードを出さずに人待ちにした疑い。2026-12-17 P0: P2 が 3 回「統括へ渡した」と書いたがカードが無かった）
export const HUMAN_ASK_RE = /人の\s*(?:OK|ＯＫ|判断|承認)(?:が要る|がいる|が必要|待ち)/;
export function openMailOf(dir, registry) {
  const out = [];
  for (const p of registry?.projects || []) {
    const P = String(p.code || '').toUpperCase(); if (!/^P\d+$/.test(P)) continue;
    for (const m of loadMail(dir, P).filter((x) => x.status === 'open' || x.status === 'read')) {
      let git = ''; try { git = execFileSync('git', ['log', '-1', '--diff-filter=A', '--format=%cI', '--', join('mail', P, m.file.split('/').pop())], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* git が無い */ }
      const c = [m.at, git, /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? `${m.date}T00:00:00+09:00` : ''].filter((x) => Number.isFinite(ms(x)));
      let humanAsk = false; if (m.kind === 'reply') { try { humanAsk = HUMAN_ASK_RE.test(readFileSync(join(dir, m.file), 'utf8').replace(/^---\n[\s\S]*?\n---\n?/, '')); } catch { /* 読めない */ } }
      if (c.length) out.push({ project: P, file: m.file, head: m.head, from: m.from, title: m.title, status: m.status, kind: m.kind, read_at: m.read_at, handed: m.handed, since: new Date(Math.max(...c.map(ms))).toISOString(), ...(humanAsk ? { humanAsk } : {}) });
    }
  }
  return out;
}
// 答えの渡し先の 1 行: 道具がカードから担当を引いて出す（渡すのは統括。2026-12-08 人の判断「統括経由のまま」。受け取り箱から担当への直送はやめた）
export function directLines(m, b) {
  const d = m.direct; if (m.other || !d || (!d.to && !(d.card && d.cmsg)) || (d.card && d.got)) return [];
  const pend = !!d.card && !!m.handed; // 渡したが、担当がまだ受け取っていない
  if (!(needsHand(m) || pend)) return [];
  // 担当のステータスが引けなくても、カードにスレッド（cmsg）があれば渡す先は分かる（2026-12-09: p1-inbox-fetch の答えが統括で止まり、担当に届かなかった）
  if (!d.to) return [`  ◆ 渡す先（${m.file}）: カードを出したスレッド ${d.cmsg}（統括が message_thread で渡す。ステータスにそのスレッドの印が無いので道具は担当を引けなかった）${pend ? '　送り直し: 渡したが、担当がまだ answered を書いていない' : ''}`];
  return [`  ◆ 渡す先（${m.file}）: 担当 ${d.to.id}（統括が message_thread で渡す）${pend ? '　送り直し: 渡したが、担当がまだ answered を書いていない' : ''}`];
}
// 同じ mail を 2 つの回が渡さない（2026-12-09 統括「同じ知らせが別々のセッションから 4 回来た」: 4 つの箱がほぼ同時に P3 を起こし、
//   どの回も「読んだが渡した印が無い」mail を見て、それぞれ統括へ知らせた）。この回が読んだ印を付けたのではない mail で、読んで HAND_MIN 分たっていないものは
//   「ほかの回が渡している最中」として、この回は渡さない（other）。HAND_MIN 分たっても印が無ければ、次の回が渡す（今までどおり）
export function markOthers(mail, mine, now) {
  const own = new Set(mine || []);
  // この回より前の回が 1 行に載せて STAR_MIN 分たっていない mail も、ほかの回が渡している最中（mine.star・mine.starred は markMailRead が付ける）
  const star = (mine && mine.star) || {}; const st = new Set((mine && mine.starred) || []);
  const starOther = (m) => !!star[m.file] && !st.has(m.file) && Number.isFinite(ms(star[m.file])) && ms(now) - ms(star[m.file]) < STAR_MIN * 60000;
  for (const m of mail || []) m.other = needsHand(m) && ((!own.has(m.file) && Number.isFinite(ms(m.read_at)) && ms(now) - ms(m.read_at) < HAND_MIN * 60000) || starOther(m));
  return mail;
}
// 受け取り箱の一覧で省いてよい mail: 読み済みの返事で、頼んだスレッドの印（thread）が無く、渡す・確かめる必要も無いもの
export function inboxQuiet(m) { return m.status === 'read' && !m.other && !needsHand(m) && !needsConfirm(m) && ((m.kind === 'reply' && !m.thread) || (m.kind === 'notice' && !!m.handed)); }
// 統括へ知らせる 1 行: 何が届いたか・どのスレッドへ渡すか・判断せずそのまま渡すこと、まで書く（統括は入れ替わり、手順書もコマンドも持たないので、この 1 行だけで動けるようにする）
export function leadLine(P, mails) {
  // thread は「頼んだスレッド」の印。返事ならそこが渡す先だが、ほかの P からの依頼・知らせでは送り主側のスレッドで、この P には無い（v1.48.2: P2 への依頼の 1 行に P3 のスレッドが「渡す先」と出ていた）
  const dest = (m) => (m.kind === 'reply' ? m.thread : '') || (m.direct && m.direct.dest && m.direct.dest !== m.thread ? m.direct.dest : '') || (m.direct && m.direct.to && m.direct.to.cmsg) || '';
  // 担当は分かるがスレッドの id（cmsg）を引けないとき（ステータスにも登録にも url が無い）は、番号と役の名前で渡す先を書く（v1.50.2: P2-50 への答えが統括で 40 分止まった）
  const name = (m) => { const t = m.direct && m.direct.to; return !dest(m) && t && t.id ? `スレッド「${[String(t.id).toUpperCase(), t.role].filter(Boolean).join(' ')}」（題名で探す）` : ''; };
  const items = (mails || []).map((m) => `${m.from === 'secretary' ? '秘書' : m.from || '?'}から「${m.title}」${dest(m) || name(m) ? `（渡す先 ${dest(m) || name(m)}）` : ''}`).join('、');
  const any = (mails || []).some((m) => dest(m) || name(m));
  // 末尾の 1 文（v1.48.1）: 「人の作業なし」はこの連絡だけの話。2026-12-09 P1 の統括がこの表記だけを見て「人へ知らせるものは無い」と判断し、同じ頃にスレッドが出した判断カードの知らせが約 7 時間届かなかった
  // v1.56.1: 1 行を短くした（2026-12-14 人「統括のチャットが事務連絡でいっぱいで読めない」。起こされた回の書き込みは必ずチャットの一覧に出るので、隠せない分を短くする）。頭の「統括へ」は変えない（統括はこの語で見分ける）
  return `統括へ（事務連絡）: ${P} に ${items}。${any ? '渡す先へそのまま渡す（返事・知らせも）。' : ''}`;
}
export function inboxText(b) {
  const L = [`${b.project} の宿題（hub）`];
  L.push(`■ 答え（人が押した・書いた）${b.answers.length} 件${b.answers.length ? '　済んだら自分のステータスの answered にカードの id（シートならシート名）を足す' : ''}`);
  b.answers.forEach((x) => L.push(`  - ${x.card ? `カード ${x.card}` : `シート ${x.sheet}`}（${String(x.at).slice(0, 16)}・${x.to || '担当未定'}）${x.ask ? `　${x.ask}` : ''}\n    ${b.local ? `cat ${b.local}${x.path}` : `git show origin/review-replies:${x.path}`}`));
  L.push(`■ プロジェクト間の依頼・返事 ${b.mail.length} 件${b.marked && b.marked.length ? `（いま ${b.marked.length} 件に読んだ印を付けた）` : ''}`); const quiet = b.mail.filter(inboxQuiet); // 読み済みで、もう渡す先も返事も要らない返事（終わった通し試験の返事など）は 1 行にまとめる（2026-12-09: 一覧が 125 件になり受け取り箱が毎回全部読んでいた）
  if (quiet.length) L.push(`  （読み済みで、することの無い返事 ${quiet.length} 件は省いた）`);
  b.mail.filter((m) => !inboxQuiet(m)).forEach((m) => L.push(`  - ${m.kind === 'reply' ? '返事' : m.kind === 'notice' ? '知らせ' : '依頼'}: ${m.title}（${m.from || '?'}・${m.status}${m.handed ? '・渡し済み' : ''}）　${m.file}${m.thread && !m.other && !m.handed && !b.relay ? `\n    → 頼んだスレッド ${m.thread} へ今すぐ message_thread で渡す（返事を待っている）` : ''}${m.other ? `\n    → ほかの回が受け取って渡している最中（この回は渡さない・知らせない・印も付けない。${HAND_MIN} 分たっても渡した印が無ければ次の回が渡す）` : ''}${needsHand(m) && !m.other && !m.thread && !b.relay ? `\n    → 必ず渡す（読んだだけで終わらない）: 統括へ message_coordinator（担当スレッドがあれば message_thread。どちらも無い回は下の「統括へ」の 1 行だけを post_message）→ 渡したら node .claude/skills/tazuna-auto/bin/auto.mjs mail-hand ${m.file} --to <lead かスレッドの id> --dir <hub> を印の PR に入れる。渡せなかったら印を付けない（付けると見張りが見逃す）` : ''}${needsHand(m) && !m.other && m.thread && !b.relay ? `\n    → 渡したら mail-hand ${m.file} --to ${m.thread}` : ''}`));
  if (!b.relay) for (const m of b.mail) { const x = directLines(m, b); if (x.length) L.push(...x); }
  // 「統括へ」の 1 行には渡す先のスレッドと「そのまま渡す」を書く（v1.48.0）。2026-12-10 実測: 1 行は統括に届き統括も起きたが、渡す先が書いておらず、入れ替わった統括が「渡す必要は無い」と判断して終えた（P1 で 2 回・P3 で 4 件）。統括はコマンドを動かせず、渡す先を自分で引けない
  { const h = b.relay ? [] : b.mail.filter((m) => needsHand(m) && !m.other); if (h.length) L.push(`  ★ 渡す道具（message_coordinator）が無い回は、次の 1 行だけをそのまま post_message する（言い換えない・お願いを書かない・足さない・削らない）:\n    ${leadLine(b.project, h)}`); }
  { const st = b.now ? b.mail.filter((m) => leadStalled(m, b.now)) : []; if (st.length) L.push(`■ 渡したまま ${LEAD_STALL_H} 時間たった依頼 ${st.length} 件　統括は人が話しかけた時しか起きない。待たずに、この回で受け取り箱が自分で片づける（人には聞かない・チャットに書かない）:`, ...st.map((m) => `  - ${m.file}（${m.from || '?'} から「${m.title}」）`), `    1 件ずつ中身を読んで、次のどれかにする:`, `    (a) もう済んでいる・今の仕組みでは要らない → node .claude/skills/tazuna-auto/bin/auto.mjs mail-reply <その mail> --from ${b.project} --body "<確かめた事実 1〜2 行>"（要らないなら --declined）`, `    (b) 道具・仕組みへの要望でまだ入っていない → node .claude/skills/tazuna-auto/bin/auto.mjs idea-add --from ${b.project} --to <道具を作るプロジェクト> --title "<題>" --body-file <その mail> のあと、mail-reply で「IDEA に移した」と返す`, `    (c) 自分のプロジェクトの担当スレッドの仕事 → message_thread でそのスレッドへ渡し直し、mail-hand … --again を付ける（渡す道具の無い回は残す）`); }
  { const cf = b.mail.filter((m) => m.kind === 'reply' && m.thread && !m.confirmed && m.status === 'read' && !/E2E e2e-/.test(m.title || '')); if (cf.length) L.push(`■ 依頼元が確かめる返事 ${cf.length} 件　頼んだスレッドが、返事の言う成果（PR のマージ・本番の表示・ファイル）を実際に見てから閉じる。返事を読んだだけで閉じない:`, ...cf.map((m) => `  - ${m.file}（頼んだスレッド ${m.thread}）`), `    済んでいた → node .claude/skills/tazuna-auto/bin/auto.mjs mail-confirm <その返事> --checked "<何を見て確かめたか>"`, `    済んでいなかった → … mail-confirm <その返事> --redo "<何が済んでいないか>"（相手の箱へ頼み直しを置く。マージ後に ring open）`); }
  for (const m of b.mail) if (m.withdraws) L.push(`  ✂ 取り下げ（${m.file}）: 元の依頼 ${m.withdraws} は実施しない。統括が元の依頼を mail-reply --declined で閉じ、その依頼で出したカードを畳む（担当の answered にカードの id）`);
  if (b.sent && b.sent.length) { const g = {}; for (const m of b.sent) (g[m.topic || '（案件の名前なし）'] ||= []).push(m); L.push(`■ 自分が出して、まだ済んでいない依頼 ${b.sent.length} 件　方針が変わった案件は、その回のうちに取り下げる: node .claude/skills/tazuna-auto/bin/auto.mjs mail-withdraw <案件の名前> --from ${b.project} --why "<理由>" --dir <hub>`); for (const [k, v] of Object.entries(g)) L.push(`  - ${k}: ${v.map((m) => `${m.file.split('/')[1]}「${m.title}」`).join('・')}`); }
  L.push(`■ 拾った IDEA ${b.ideas.length} 件`); b.ideas.forEach((x) => L.push(`  - ${x.title}（${x.taken_by || `担当の候補・${x.from === 'secretary' ? '秘書から' : x.from || '?'}。担当を決めて note.md の status: taken・taken_by を書く`}）　ideas/${x.name}/`));
  L.push(`□ 人の番（知るだけ・ダッシュボードの Action Required）${b.turn.length} 件`); b.turn.forEach((a) => L.push(`  - ${a.id}　${a.ask}`));
  return `${L.join('\n')}\n`;
}
// プロジェクト間の連絡の一覧（ダッシュボードの Mail）: 全宛先の mail を front matter と git の時刻だけで並べる（AI に読ませない・毎時の追加トークン 0）
//   開いた（open）はいつまでも出す。済み（done・declined）は MAIL_DROP_DAYS 日まで出し、それより古いものは出さない
//   画面では届いた時刻で MAIL_BLOCK_H 時間ごとの束にし、束は畳んだまま件数だけ見せる（2026-11-30 ユーザー指示）
export const MAIL_DROP_DAYS = 3;
export const MAIL_BLOCK_H = 12;
export function mailBoard(dir, now) {
  const root = join(dir, 'mail'); if (!existsSync(root)) return { open: [], done: [] };
  // git の時刻: 1 回の log で全ファイル分（足された時刻＝届いた・最後に触った時刻＝済んだ）
  const added = {}; const touched = {};
  try {
    const log = execFileSync('git', ['log', '--no-renames', '--relative', '--format=%x01%cI', '--name-only', '--', 'mail'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
    let at = ''; for (const l of log.split('\n')) { if (l.startsWith('\x01')) { at = l.slice(1).trim(); continue; } const k = l.trim(); if (!k) continue; if (!touched[k]) touched[k] = at; added[k] = at; }
  } catch { /* git が無い */ }
  const t = ms(now || new Date().toISOString()); const day = 24 * HOUR;
  const rows = [];
  for (const P of readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    for (const m of loadMail(dir, P)) {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? `${m.date}T00:00:00+09:00` : '';
      const c = [m.at, added[m.file], date].filter((x) => Number.isFinite(ms(x)));
      const at = c.length ? new Date(Math.max(...c.map(ms))).toISOString() : '';
      const u = [touched[m.file], at].filter((x) => Number.isFinite(ms(x)));
      const updated = u.length ? new Date(Math.max(...u.map(ms))).toISOString() : '';
      rows.push({ ...m, to: P, at, updated });
    }
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const age = (r) => (r.updated ? t - ms(r.updated) : Infinity);
  const seen = {}; for (const P of Object.keys(rows.reduce((o, r) => ({ ...o, [r.to]: 1 }), {}))) { try { const v = JSON.parse(readFileSync(join(root, P, '_seen.json'), 'utf8')); if (Number.isFinite(ms(v.seen))) seen[P] = String(v.seen); } catch { /* まだ無い */ } }
  return {
    seen, now: now || new Date().toISOString(),
    // 秘書の箱（mail/S/）は台帳で届く。秘書は読んだ印を付けられないので、台帳に載る MAIL_REPLY_D 日だけ「やりとり中」、過ぎたら済み扱い
    //   （2026-12-09 ユーザー「止まり 21 は不具合では」: 21 件とも秘書宛てで、印が付かないだけだった）
    open: rows.filter((r) => (r.status === 'open' || r.status === 'read') && !(byLedger(r) && t - ms(r.at) > MAIL_REPLY_D * day)),
    done: rows.filter((r) => ((r.status !== 'open' && r.status !== 'read') || (byLedger(r) && t - ms(r.at) > MAIL_REPLY_D * day)) && age(r) <= MAIL_DROP_DAYS * day),
  };
}
// 連絡の段の印（2026-12-06 計画シート secretary_ideas4_20261206 ③）: カードと同じ ●○ で「置いた → 箱が起きた → 読んだ → 渡した → 済み」。
//   箱が起きた = 読んだ印か、受け取り箱の起きた時刻（mail/<P>/_seen.json）が置いた後。知らせ・返事は 渡した の段が無い。読まれないまま MAIL_STALL_H 時間で赤
export const MAIL_STALL_H = 6;
export const byLedger = (r) => String(r.to || '') === 'S'; // 秘書宛て: 受け取り箱が無く、台帳（auto.mjs secretary）で届く
// 画面の呼び名（2026-12-06 ユーザー「読んだって誰が読んだって意味？」「秘書からの連絡もここにでるの？」）
export const mailWho = (x) => (/^(secretary|S)$/i.test(String(x || '')) ? '秘書' : String(x || '?'));
export const MAIL_STATE = { open: 'まだ読まれていない', read: '宛先が読んだ', done: '済み', declined: '見送り' };
export function mailSteps(r, seen = '') {
  if (byLedger(r)) return [[`${mailWho(r.from)}が置いた`, r.at || '済み'], ['秘書の台帳に載る（次の配信から 3 日間。読んだ印は付かない）', r.at || '済み']];
  const woke = r.read_at || (Number.isFinite(ms(seen)) && Number.isFinite(ms(r.at)) && ms(seen) >= ms(r.at) ? seen : '');
  const closed = r.status !== 'open' && r.status !== 'read' ? (r.updated || '済み') : '';
  const handed = String(r.handed || '').split(/\s+/)[0];
  const to = mailWho(r.to); const steps = [[`${mailWho(r.from)}が置いた`, r.at || '済み'], [`${to}の受け取り箱が起きた`, woke || (r.read_at || closed ? '済み' : '')], [`${to}の受け取り箱が読んだ`, r.read_at || (closed ? '済み' : '')]];
  if (!['notice', 'reply', 'e2e'].includes(r.kind)) steps.push([`${to}の担当スレッドへ渡した`, handed || (closed ? '済み' : '')]);
  steps.push([r.status === 'declined' ? '見送り' : '済み', closed]);
  return steps;
}
// 止まり = 受け取り箱のある宛先で、読まれないまま MAIL_STALL_H 時間。同じものが必ず System Issues（audit の「読まれていない」15 分〜）にも出る
export const mailStalled = (r, now) => !byLedger(r) && (r.status || 'open') === 'open' && Number.isFinite(ms(r.at)) && ms(now) - ms(r.at) > MAIL_STALL_H * HOUR;
export function mailHtml(b, fileHref) {
  const dot = (on, tip) => `<span class="dot${on ? ' on' : ''}" title="${esc(tip)}">${on ? '●' : '○'}</span>`;
  const sig = (r) => `<span class="sig">${mailSteps(r, (b.seen || {})[r.to]).map(([l, at]) => dot(!!at, `${l}${at ? (at === '済み' ? '' : ` ${noticeAt(at)}`) : '・まだ'}`)).join('')}</span>`;
  const now = b.now || new Date().toISOString();
  const row = (r) => `<div class="row mail${(r.status === 'open' || r.status === 'read') ? '' : ' done'}${mailStalled(r, now) ? ' stall' : ''}"><div class="who"><span class="meta">${r.at ? esc(noticeAt(r.at)) : '?'}</span>　<b>${esc(mailWho(r.from))} → ${esc(mailWho(r.to))}</b>${sig(r)}　<span class="meta">${mailStalled(r, now) ? `<b class="age">読まれていない ${esc(agoText(now, ms(r.at)))}</b>` : esc(MAIL_STATE[r.status] || r.status)}${r.status !== 'open' && r.updated ? `・${esc(noticeAt(r.updated))}` : ''}</span></div><div class="body">${fileHref ? `<a href="${esc(fileHref(r.file))}">${esc(r.title)}</a>` : esc(r.title)}</div></div>`;
  // 届いた時刻（日本時間）で MAIL_BLOCK_H 時間ごとの束。新しい束が上
  const H = MAIL_BLOCK_H * HOUR; const J = 9 * HOUR; const blocks = new Map();
  for (const r of [...b.open, ...b.done].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))) {
    const k = r.at ? Math.floor((ms(r.at) + J) / H) * H - J : NaN; const key = Number.isFinite(k) ? k : -1;
    if (!blocks.has(key)) blocks.set(key, []); blocks.get(key).push(r);
  }
  const head = (k) => { if (k < 0) return '時刻不明'; const f = noticeAt(new Date(k).toISOString()); const to = noticeAt(new Date(k + H).toISOString()).split(' ')[1]; return `${f}〜${to === '00:00' ? '24:00' : to}`; };
  const html = [...blocks.entries()].map(([k, rs]) => { const n = rs.filter((r) => r.status === 'open').length; return `<details class="more mail-block" data-fold="mail-${k}"><summary>${esc(head(k))}　${rs.length} 件${n ? `（open ${n}）` : ''}</summary>${rs.map(row).join('')}</details>`; }).join('');
  return `<div class="meta">プロジェクトどうしと秘書の連絡（hub/mail。秘書の伝言は「秘書 → P3」、秘書への返事は「P3 → 秘書」）。●○ は左から 送り主が置いた・宛先の受け取り箱が起きた・宛先の受け取り箱が読んだ・宛先の担当スレッドへ渡した・済み（知らせと返事は「渡した」が無い）。届いた時刻（日本時間）で ${MAIL_BLOCK_H} 時間ごとに束ね、新しい束が上。押すと開く。open の mail はずっと残り、済んだものは薄く出て ${MAIL_DROP_DAYS} 日で消える</div>
${html || '<div class="row none">mail は無い。</div>'}`;
}

// ---- 運用の宣言（operations.json）: どのプロジェクトに、どの役（定期実行）があるか。立ち上げ（bootstrap）・点検（ops）・ダッシュボードの Operation が読む ----
//   { projects: [{ code, name, instruction }], duties: [{ id, project（* は各統括）, thread, role, cron, prompt, what, seen?, max_gap_h?, model?（haiku・sonnet・opus。そのスレッドのモデル。AI は自分で変えられないので人がスレッドで選ぶ） }] }
//   seen: 最終実行の取り方。patrol（patrol.json の last_run）／thread:<役割名>（threads/ の updated）／git:<パス>（そのパスの最後のコミット）
//         handoff（統括の受け取り箱。見回りが拾った答えで、まだ担当へ渡していない最も古いものの時刻。全部渡し済みなら今）
export function loadOps(dir) {
  const f = join(dir, 'operations.json'); const out = { projects: [], duties: [], errors: [], exists: existsSync(f) };
  if (!out.exists) return out;
  let v; try { v = JSON.parse(readFileSync(f, 'utf8')); } catch { out.errors.push('operations.json: JSON として読めない'); return out; }
  for (const pr of isList(v?.projects) ? v.projects : []) {
    if (!pr || !/^[A-Za-z]\d+$/.test(String(pr.code || '')) || !String(pr.name || '').trim()) { out.errors.push(`operations.json: projects は { code（P0 など）, name, instruction }: ${JSON.stringify(pr).slice(0, 60)}`); continue; }
    out.projects.push({ code: String(pr.code), name: String(pr.name), instruction: pr.instruction ? String(pr.instruction) : '' });
  }
  for (const d of isList(v?.duties) ? v.duties : []) {
    const own = d && (d.project === '*' || out.projects.some((p) => p.code === d.project)); // 運用の役は手順書（prompt）が要る。各プロジェクトの役は一覧に載せるだけ（中身はそのプロジェクトが持つ）
    // 時刻の無い常駐の役（resident: true。例: ダッシュボードのサーバー・受け口の見張り。2026-12-09 1 台完結の PC で書けなかった）は cron なしでよい
    if (d && d.resident !== undefined && typeof d.resident !== 'boolean') { out.errors.push(`operations.json: ${d.id} の resident は true か false（true = 時刻なしで常に動く役）`); continue; }
    const bad = !d || !/^[\w.-]+$/.test(String(d.id || '')) || (!d.resident && !String(d.cron || '').trim()) || (own && !String(d.prompt || '').trim()) || !String(d.project || '').trim();
    if (bad) { out.errors.push(`operations.json: duties は { id, project, thread, role, cron, prompt, what }: ${JSON.stringify(d).slice(0, 60)}`); continue; }
    if (d.seen && !/^(patrol|handoff|thread:.+|git:.+)$/.test(String(d.seen))) { out.errors.push(`operations.json: ${d.id} の seen は patrol / handoff / thread:<役割名> / git:<パス>`); continue; }
    if (out.duties.some((x) => x.id === d.id)) { out.errors.push(`operations.json: id「${d.id}」が 2 つある`); continue; }
    if (d.model !== undefined && !OPS_MODELS.includes(String(d.model))) { out.errors.push(`operations.json: ${d.id} の model は ${OPS_MODELS.join('・')} のどれか`); continue; }
    if (d.new_session !== undefined && typeof d.new_session !== 'boolean') { out.errors.push(`operations.json: ${d.id} の new_session は true か false（true = 定期実行が回のたびに新しいセッションで動く）`); continue; }
    if (d.cron_by !== undefined && (typeof d.cron_by !== 'object' || Array.isArray(d.cron_by))) { out.errors.push(`operations.json: ${d.id} の cron_by は { "P0": "<cron>" }（プロジェクトごとに時刻を変えるとき）`); continue; }
    out.duties.push({ id: String(d.id), project: String(d.project), thread: String(d.thread || ''), role: String(d.role || d.id), cron: String(d.cron || ''), ...(d.resident ? { resident: true } : {}), prompt: String(d.prompt || ''), what: String(d.what || ''), seen: d.seen ? String(d.seen) : '', max_gap_h: Number(d.max_gap_h) > 0 ? Number(d.max_gap_h) : 0, model: d.model ? String(d.model) : '', ...(d.new_session !== undefined ? { new_session: d.new_session } : {}), ...(d.cron_by ? { cron_by: d.cron_by } : {}) });
  }
  return out;
}
// 役ごとの最終実行と止まり（lapse）。o = { dir, patrol, threads, now, gitAt?(path) }
export function opsStatus(ops, o) {
  const now = o.now || new Date().toISOString();
  const gitAt = o.gitAt || ((pth) => { try { return execFileSync('git', ['log', '-1', '--format=%cI', '--', pth], { cwd: resolve(o.dir || '.', '..', '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } });
  return (ops?.duties || []).map((d) => {
    let seen = '';
    if (d.seen === 'patrol') seen = o.patrol?.last_run || '';
    else if (d.seen === 'handoff') { const got = o.answered?.inChat || {}; const apv = o.approvals || (o.dir ? loadApprovals(o.dir) : null); const cards = apv ? [...(apv.waiting || []), ...(apv.decided || [])] : []; const sheetGot = (pth) => { const s = (/\/replies\/([^/]+)\/[^/]+$/.exec(norm(String(pth || ''))) || [])[1]; return !!s && s !== 'approvals' && cards.some((c) => got[c.id] && JSON.stringify(c).includes(s)); }; const open = (o.patrol?.records || []).filter((r) => r && r.at && !r.handed && !got[recordCard(r.path)] && !sheetGot(r.path)).map((r) => r.at).sort(); /* 計画シートの答えも、そのシートを指すカードを担当が answered に書いていれば渡し済み（2026-12-21: 反映済みのシートの答え 1 件で「受け取り箱が 23 時間」と出た） */ seen = open[0] || now; } // 担当が answered に書いたカードの記録は渡し済み（2026-12-14: 済んだカードの記録 1 件で「受け取り箱が 32 時間動いていない」と出た）
    else if (d.seen.startsWith('thread:')) { const k = d.seen.slice(7); seen = ((o.threads?.list || []).find((t) => t.role === k || enOf(t.role) === k || t.id === k.toLowerCase() || (o.registry?.projects || []).some((p) => p.threads.some((x) => isNamed(x, k) && statusOfThread(t, x)))) || {}).updated || ''; }
    else if (d.seen.startsWith('git:')) { const g = gitAt(d.seen.slice(4)); seen = g && Number.isFinite(ms(g)) ? new Date(ms(g)).toISOString() : ''; }
    const gap = seen ? Math.floor((ms(now) - ms(seen)) / HOUR) : null;
    const lapse = !d.seen ? '' : !seen ? 'まだ一度も動いた記録が無い' : d.max_gap_h && gap > d.max_gap_h ? `最終実行から ${gap} 時間（${d.max_gap_h} 時間おきの約束）` : '';
    return { ...d, seen, gap, lapse };
  });
}
// cron を読める形に（CRON_TZ=… M H * * D の決まった形だけ。ほかはそのまま）
export function cronText(c) {
  if (!String(c || '').trim()) return '常駐（時刻なし）';
  const m = /^(?:CRON_TZ=\S+\s+)?(\S+)\s+(\S+)\s+\*\s+\*\s+(\S+)$/.exec(String(c || '').trim()); if (!m) return String(c || '');
  const [, mi, hr, dw] = m; const W = '日月火水木金土';
  if (hr === '*' && /^\d+$/.test(mi)) return `毎時 ${mi} 分`;
  if (!/^\d+$/.test(mi) || !/^[\d,]+$/.test(hr)) return String(c);
  const t = hr.split(',').map((h) => `${h}:${mi.padStart(2, '0')}`).join('・');
  if (dw === '*') return `毎日 ${t}`;
  if (/^[0-6]$/.test(dw)) return `${W[Number(dw)]}曜 ${t}`;
  return `${dw} ${t}`;
}
export function opsText(ops, st) {
  const L = [`運用の宣言: プロジェクト ${ops.projects.length} 件・役 ${ops.duties.length} 件`];
  ops.errors.forEach((e) => L.push(`✗ ${e}`));
  for (const d of st) L.push(`${d.lapse ? '✗' : d.seen ? '✓' : '・'} ${d.role}（${d.id}・${d.project === '*' ? '各統括' : `${d.project} ${d.thread}`}・${cronText(d.cron)}）${d.seen ? `　最終 ${String(d.seen).slice(0, 16)}` : d.lapse ? '' : '　記録なし（点検しない）'}${d.lapse ? `　${d.lapse}` : ''}`);
  return `${L.join('\n')}\n`;
}
// 定期実行の点検（2026-12-05）: list_triggers（all_in_account）の結果を operations.json と照らす。
//   作り直すたびに古い版が「一時停止」で残って一覧が倍になったため。直すのは update_trigger、作り直したら同じ回に古いのを delete_trigger。
//   見るもの: 重複（同じ名前が 2 本有効）・一覧に無い・一覧にあるのに無い・モデル空（Opus で動く）・モデル違い・時刻違い・旧名・止まった残骸。
//   triggers: [{ id, name, cron_expression, enabled, model, run_once_at }]。codes: 各統括（project が *）の役を広げるプロジェクトの番号
export const TRIGGER_TAZUNA = /(^|[^\w])P\d+([^\w]|$)/; // 名前にプロジェクトの番号（P0 など）があるものが tazuna の定期実行。無いもの（個人の予定・秘書の確認など）は数えない
export function triggerCheck(ops, triggers, codes) {
  const norm = (c) => String(c || '').trim().replace(/\s+/g, ' ');
  const want = [];
  for (const d of (ops?.duties || []).filter((x) => !x.resident)) for (const p of d.project === '*' ? codes : [d.project]) want.push({ name: `[Scheduled] ${p} ${d.role}`, project: p, cron: d.cron_by?.[p] || d.cron, model: d.model, id: d.id });
  const rec = (triggers || []).filter((t) => t && t.cron_expression && !t.run_once_at); // 一回きり（予約の起床）は数えない
  const projOf = (n) => (/(?:^|[^\w])(P\d+)(?:[^\w]|$)/.exec(n) || [])[1] || '';
  const on = rec.filter((t) => t.enabled); const off = rec.filter((t) => !t.enabled);
  const out = { ng: [], ok: [], drop: [], outside: [], counts: { on: on.length, off: off.length } };
  const byName = new Map(); for (const t of on) byName.set(t.name, [...(byName.get(t.name) || []), t]);
  for (const w of want) {
    const ts = byName.get(w.name) || [];
    if (!ts.length) { out.ng.push(`無い: ${w.name}（${cronText(w.cron)}）→ ${w.project} のスレッドで作る（operations.json の ${w.id}）`); continue; }
    if (ts.length > 1) out.ng.push(`重複: ${w.name} が ${ts.length} 本有効（${ts.map((t) => t.id).join('・')}）→ ${w.project} のスレッドで 1 本を残して delete_trigger`);
    for (const t of ts) {
      const bad = [];
      if (!t.model) bad.push('モデル空（Opus で動く）');
      else if (w.model && !String(t.model).includes(w.model)) bad.push(`モデル ${t.model}（宣言は ${modelName(w.model)}）`);
      if (norm(t.cron_expression) !== norm(w.cron)) bad.push(`時刻 ${t.cron_expression}（宣言は ${w.cron}）`);
      if (bad.length) out.ng.push(`${w.name}（${t.id}）: ${bad.join('・')} → ${w.project} のスレッドで update_trigger（作り直さない）`); else out.ok.push(w.name);
    }
  }
  const names = new Set(want.map((w) => w.name));
  for (const t of on) {
    if (names.has(t.name)) continue;
    if (!TRIGGER_TAZUNA.test(t.name)) { out.outside.push(t.name); continue; }
    out.ng.push(`一覧に無い: ${t.name}（${t.id}・${cronText(t.cron_expression)}）→ 要るなら operations.json に足す（旧名なら update_trigger で名前を直す）、要らなければ ${projOf(t.name)} のスレッドで delete_trigger`);
  }
  for (const t of off) out.drop.push(`${t.name}（${t.id}）→ ${projOf(t.name) ? `${projOf(t.name)} のスレッドで` : '作ったスレッドか画面で'} delete_trigger`); // 止まったものは tazuna の外でも消す候補（止めたまま残さない）
  return out;
}
export function triggerText(r) {
  const L = [`定期実行: 有効 ${r.counts.on} 本・止まっている ${r.counts.off} 本（一回きりは数えない）`];
  r.ng.forEach((x) => L.push(`✗ ${x}`));
  if (r.drop.length) { L.push(`消す（止まった古い版 ${r.drop.length} 本。止めたまま残さない）:`); r.drop.forEach((x) => L.push(`  - ${x}`)); }
  if (r.ok.length) L.push(`✓ ${r.ok.length} 本は宣言どおり`);
  if (r.outside.length) L.push(`・tazuna の外 ${r.outside.length} 本（名前にプロジェクトの番号が無い。数えない）: ${r.outside.join('、')}`);
  return `${L.join('\n')}\n`;
}
// 立ち上げ: 作るプロジェクトと、それぞれに貼る文（プロジェクト指示・最初の 1 文）。各統括の定期実行も
// シーケンス図の登場者の行（いちばん上の段の箱）の下端。ダッシュボードはこの高さまでを写して、縦に送っても上に残す
export function headBand(g) {
  const ns = (g?.nodes || []).filter((n) => Number.isFinite(n.y) && Number.isFinite(n.h) && n.type !== 'text');
  if (!ns.length) return 0;
  const top = Math.min(...ns.map((n) => n.y));
  return Math.max(...ns.filter((n) => n.y === top).map((n) => n.y + n.h)) + 10;
}
export const OPS_MODELS = ['haiku', 'sonnet', 'opus'];
export const modelName = (m) => ({ haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' }[m] || '');
export function bootstrapText(ops, dir, read) {
  const fence = (t) => `---- ここから ----\n${String(t).trim()}\n---- ここまで ----`;
  const L = ['# 運用の立ち上げ（operations.json から）', '', '人がすること: 下のプロジェクトを claude.ai で作り（リポジトリはこのリポジトリ・環境は配信の鍵を入れたもの）、2 つの枠を貼る。あとは AI が宣言どおりに組む。', '', 'モデルの決まった役（下の「モデル」）は、AI が立てたそのスレッドを人が開き、最初に「モデルは <名前> にして」と書く（AI は自分でモデルを変えられない。運用の点検が違いを見つけて知らせる）。小さい役ほど安いモデルで足りる。', ''];
  for (const pr of ops.projects) {
    const ds = ops.duties.filter((d) => d.project === pr.code);
    L.push(`## ${pr.code} ${pr.name}`, '', '1. プロジェクト指示に貼る:', fence(pr.instruction ? read(pr.instruction) : `${pr.code} ${pr.name} の統括。役は ${dir}/operations.json の project ${pr.code}。`), '');
    L.push('2. 統括のチャットに最初に貼る:', fence([`運用を立ち上げてください。${dir}/operations.json の project が ${pr.code} の役 ${ds.length} 件について、1 件ずつ次をする。`,
      '- その役のスレッドを立てる（名前は「<thread> <role>」）。',
      '- そのスレッドで定期実行を 1 つ作り、そのスレッドに結び付ける（続くセッション）。モデルは人がそのスレッドで 1 回切り替える（hub 当番は Sonnet・秘書の写しと token-collect は Haiku・点検と週のまとめは Sonnet・受け取り箱（inbox）は Haiku）。回のたびに新しいセッション（create_new_session_on_fire）は指定に関係なくプロジェクトのモデルで動くので使わない。名前は「[Scheduled] <project> <role>」（ぱっと見で何をするか分かる言葉。例「[Scheduled] P0 hub-duty」）、時刻は cron、中身は「<prompt のファイル> を読んで、そのとおりに 1 回行う」。',
      `- ${dir}/registry.json にプロジェクト ${pr.code} とそのスレッドが無ければ足す PR を出す（registry の変更は人の承認。判断カードを出す）。あれば各スレッドの url だけ足す。`,
      `終わったら node .claude/skills/tazuna-auto/bin/auto.mjs ops --dir ${dir} を回し、✗ が無いことを確かめて報告する。`,
      '', ...ds.map((d) => `- ${d.thread} ${d.role}: ${cronText(d.cron)}（${d.cron}）・${dir}/${d.prompt}${d.model ? `・モデル ${modelName(d.model)}` : ''}${d.new_session ? '・回のたびに新しいセッション（create_new_session_on_fire）' : ''}`)].join('\n')), '');
  }
  const all = ops.duties.filter((d) => d.project === '*');
  if (all.length) {
    L.push('## 各プロジェクトの統括', '', '1. プロジェクト指示に貼る（<P> は自分のプロジェクトの番号）:', fence(`<P> の統括。最初に .claude/skills/tazuna-auto/roles/project-lead.md を読み、そのとおりに動く。受け渡し場所は ${dir}/（地図は ${dir}/README.md）。`), '', '2. 統括のチャットに貼る:', fence([`定期実行を作ってください（<P> は自分のプロジェクトの番号。名前は「[Scheduled] <P> <役の英語名>」）。`, ...all.map((d) => `- ${d.role}: ${cronText(d.cron)}（${d.cron}）。中身は「${dir}/${d.prompt} を読んで、そのとおりに 1 回行う」${d.model ? `。このスレッドはモデル ${modelName(d.model)}（人が開いて「モデルは ${modelName(d.model)} にして」と書く）` : ''}`)].join('\n')), '');
  }
  ops.errors.forEach((e) => L.push(`✗ ${e}`));
  return `${L.join('\n')}\n`;
}

// 計画シートの名前（autonomy_log_20261129）から、そのシートを聞いたカードを探す。カードの sheet は URL（…/<名前>.html）か名前そのもの
export function cardOfSheet(cards, sheet) {
  if (!sheet) return null;
  const re = new RegExp(`(?:^|/)${sheet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.html)?(?:[?#]|$)`);
  return (cards || []).find((x) => x.sheet && re.test(String(x.sheet))) || null;
}

// hub 当番の決まった処理（AI を使わずに回す部分）: 新しい記録を拾い、担当の code を付け、止まりを数える
//   records: [{ path }]（受け口のブランチにあるファイルの一覧）。返すのは { patrol, added, handed: [{ path, to }], ran }
export function ownerOf(path, approvals, registry, fallback) {
  const cards = [...(approvals?.waiting || []), ...(approvals?.decided || [])];
  const id = recordCard(path); const parts = norm(path).split('/'); const sheet = id ? '' : parts[parts.length - 2] || '';
  const a = id ? cards.find((x) => x.id === id) : cardOfSheet(cards, sheet);
  const cs = !a && (/^(?:undo|report|explain)_(.+)$/.exec(sheet) || [])[1]; // 「戻して」・レポートへの指摘・説明ページの感想（explain_<id>）は、案件を受け持つスレッドへ
  // 説明ページの感想で、id が案件でない（構造を変えた報告など）ときは説明者へ（2026-11-30 計画シート explain_feedback_20261130）
  const pl = a ? placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case, id: a.id }, registry) : cs ? (placeOf({ case: cs }, registry) || (/^explain_/.test(sheet) ? placeOf({ role: 'explainer' }, registry) : null)) : null;
  return pl ? (pl.tcode || `${pl.pcode}-00`) : fallback;
}
// 呼び鈴（2026-11-29 計画シート answer_both_20261129）: 渡した答えのあるプロジェクトの統括を起こす。registry の bell（その統括が購読する PR 番号）を返す
//   hub 当番がその PR にコメントを 1 つ書くと、統括が起きて inbox を読み、担当スレッドへ渡す。bell の無いプロジェクトは朝夕の受け取り箱で拾う
// 呼び鈴の型（registry の bell）: 数・"2219" ＝ GitHub の PR。{ type: "github-pr", pr } も同じ。{ type: "none", every_min } ＝ 呼び鈴なし（受け取り箱が決まった間隔で見に行く・GitHub の無い所）
export function bellOf(p) {
  const b = p && p.bell; if (b === undefined || b === null || b === '') return null;
  if (typeof b === 'number' || /^\d+$/.test(String(b))) return { type: 'github-pr', pr: Number(b) };
  if (typeof b === 'object' && b.type === 'github-pr' && /^\d+$/.test(String(b.pr))) return { type: 'github-pr', pr: Number(b.pr) };
  if (typeof b === 'object' && b.type === 'none') return { type: 'none', every_min: Number(b.every_min) || 15 };
  return null;
}
export function ringOf(handed, registry) {
  const out = [];
  for (const h of handed || []) {
    const P = String(h.to || '').toUpperCase().split('-')[0]; const pr = (registry?.projects || []).find((x) => String(x.code).toUpperCase() === P);
    const b = bellOf(pr); if (b?.type === 'github-pr' && !out.some((x) => x.project === P)) out.push({ project: P, bell: b.pr });
  }
  return out;
}
// 鳴らし忘れの保険（2026-11-30 計画シート lead_mail_20261130）: open のまま MAIL_RING_H 時間たち、まだ鳴らし直していない依頼の宛先の呼び鈴を返す（1 件につき 1 回だけ）
export const MAIL_RING_H = 1;
export function mailRing(mail, patrol, registry, now) {
  const rung = patrol?.mail?.rung || {}; const out = []; const files = [];
  for (const m of mail || []) {
    if (m.status !== 'open' || rung[m.file] || ms(now) - ms(m.since) <= MAIL_RING_H * HOUR) continue;
    const pr = (registry?.projects || []).find((x) => String(x.code).toUpperCase() === m.project); const b = bellOf(pr);
    if (b?.type !== 'github-pr') continue; // 呼び鈴の無い宛先（運用のプロジェクト・ローカル）は鳴らさない（hub 当番が読む・受け取り箱が見に行く）
    files.push(m.file); if (!out.some((x) => x.project === m.project)) out.push({ project: m.project, bell: b.pr });
  }
  return { ring: out, files };
}
// Drive の JWT・curl の小道具（driveToken と e2e が使う）
function b64u(x) { return Buffer.from(x).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }
function curlJson(args) { return JSON.parse(execFileSync('curl', ['-sS', '--max-time', '30', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); }
// hub 当番の次の手（2026-12-11）: スレッドの状態の写し（手順 2d）が LIVE_DUE_HOURS 時間より古い・まだ無いと、duty の出力の todo に 1 行出す。
//   きっかけ: hub 当番の続くセッションが手順書を読み直さず自前のまとめで回し、2d だけ 12 時間飛ばした（見回りの記録は毎時入っていた）。
export const LIVE_DUE_HOURS = 0.5; // 毎時の回は前の写しから 53〜58 分後に来る。1 時間にすると 1 回おきにしか出ない（v1.50.3: 12/11 に 1 回飛んだ）
export function liveDue(live, threads, registry, now, kind = 'cloud') {
  const inUse = (registry?.projects || []).length && (live?.stamps?.[LIVE_FILE] || (threads?.list || []).some((t) => t.session));
  if (!inUse) return '';
  const at = live?.stamps?.[LIVE_FILE]; const t = at ? Date.parse(at.length <= 16 ? `${at}:00Z` : at) : 0;
  if (at && ms(now) - t <= LIVE_DUE_HOURS * HOUR) return '';
  const how = kind === 'local' ? 'アプリのセッション一覧（ID・題名・状態）を読み、そのまま 1 つのファイルに保存して auto.mjs live-session <ファイル>（local_… の id を読む）' : 'auto.mjs live-targets → 1 つずつ get_session → auto.mjs live-session <結果.json>';
  return `手順 2d（人を待つスレッドの写し）をこの回で回す: ${at ? `写しが ${Math.round((ms(now) - t) / 60000)} 分前のまま` : '写しがまだ無い'}。${how}`;
}
// 台帳の確かめ（手順 6b〜6d）も同じ（v1.50.4）: 確かめが LIVE_DUE_HOURS 時間より古い台帳を duty の todo に出す（12/11 に資産の分だけ 3 時間・確認時刻の題名は 2 日飛ばされた）
export function ledgerDue(patrol, now) {
  return Object.entries(patrol?.ledgers || {}).filter(([, l]) => ms(now) - ms(l.checked) > LIVE_DUE_HOURS * HOUR).map(([k, l]) => `台帳「${l.label || k}」の確かめ（手順 6b〜6d。6c の確認時刻の題名も）をこの回で回す: 確かめが ${Math.round((ms(now) - ms(l.checked)) / 60000)} 分前のまま。終わりに auto.mjs ledger --name ${k} …`);
}
export function dutyRun(prev, found, o) {
  const now = o.now; const cutoff = prev.last_run ? ms(prev.last_run) - 24 * HOUR : 0;
  const have = new Set((prev.records || []).map((r) => r.path));
  const fresh = (found || []).filter((x) => { const at = recordAt(x.path); const id = recordCard(x.path); return at && !have.has(norm(x.path)) && ms(at) >= cutoff && !/^test-/.test(id) && !/\/replies\/(?:usage|token_mode)\//.test(norm(x.path)) && !PEDIT.test(norm(x.path)); }); // ページの直しは受け取り箱（settleReplies・deliverPending）が正本の担当へ置く。統括へは回さない（2026-12-12 別 PC: 資料の直しが統括へ回った）
 // 使用量の手入力・トークン設定のボタンはダッシュボードが直接読む（誰にも渡さない）
  const due = fresh.length > 0 || !prev.last_run || ms(now) - ms(prev.last_run) > 2 * HOUR;
  if (!due) return { patrol: prev, added: 0, handed: [], ran: false };
  let { patrol } = mergePatrol(prev, fresh, now); const handed = [];
  for (const x of fresh) { const to = ownerOf(x.path, o.approvals, o.registry, o.fallback || 'P0-00'); const r = handPatrol(patrol, x.path, to, now); if (!r.error) { patrol = r.patrol; handed.push({ path: norm(x.path), to }); } }
  return { patrol, added: fresh.length, handed, ran: true };
}

// 基準図の一覧（How It Works に畳んで出す）: 分類ごとに、対象・題・持つ話題。まだ無い図（want）は下に
// 手描きメモの入口（左下の ✏）。図ツールと同じ場所の memo.js を読む 1 行。図ツールの場所が無ければ出さない
export const memoTag = (c, { to = 'idea', bg = '' } = {}) => {
  const t = c && c.diagram_tool ? String(c.diagram_tool).split('?')[0].replace(/[^/]*$/, '') : '';
  return t ? `<script src="${t}memo.js" data-to="${String(to).replace(/"/g, '')}"${bg ? ` data-bg="${String(bg).replace(/"/g, '')}"` : ''}></script>` : '';
};
const diagramUrl = (x, c) => x.url || (x.name ? (c && c.diagram_tool ? String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', x.name) : `${x.name}.graph.json`) : '');
function baseDiagramsHtml(dg, p) {
  if (!dg || !(dg.items.length + dg.want.length)) return '';
  const row = (x) => `<div class="row"><div class="k">${esc(x.scope)}</div><div class="t">${diagramUrl(x, p.c) ? p.link(x.title, diagramUrl(x, p.c)) : `<b>${esc(x.title)}</b>`}　<span class="meta">${esc(x.id)}${x.builtin ? '・道具に付属' : '・この環境の図'}${x.covers.length ? `・${esc(x.covers.join('・'))}` : ''}</span></div></div>`;
  const by = DIAGRAM_CLASSES.map((c) => [c, dg.items.filter((x) => x.class === c)]).filter(([, l]) => l.length);
  const want = dg.want.length ? `<div class="sec-title">まだ無い図 ${dg.want.length} 枚</div>${dg.want.map((w) => `<div class="row"><div class="k">${esc(w.scope || '')}</div><div class="t">${esc(w.title)}　<span class="meta">${esc(w.class || '')}${w.owner ? `・描く: ${esc(w.owner)}` : ''}</span></div></div>`).join('')}` : '';
  return `<details class="more"><summary>Base Diagrams（基準図 ${dg.items.length} 枚）</summary><div class="meta">カードや説明は、ここの図の「変わる箱」を指して説明する。同じ話題の図を 2 枚持たない。「道具に付属」はどの PC でも同じ図、「この環境の図」はこの PC で描いて diagrams.json に登録した図</div>${by.map(([c, l]) => `<div class="sec-title">${esc(c)}</div>${l.map(row).join('')}`).join('')}${want}</details>`;
}
// Where: この環境で、どの役がどこで動いているか（setup.json の配置を書き込んだ Operation 図）。How It Works の先頭に畳まずに出す
function whereHtml(o, c, p) {
  if (!o.placed || !o.operation) return '';
  const bad = o.placed.filter((x) => x.lapse);
  const fix = bad.length ? `<div class="meta"><b>✗ ${bad.length} 件</b>: ${bad.map((x) => `${esc(x.role)}（${esc(x.lapse)}）`).join('・')}。直し方は <code>auto.mjs setup --check</code> と <code>auto.mjs setup</code>（選び直し）</div>` : '<div class="meta">✗ なし。</div>';
  // 置き場所の表（2026-11-30 ユーザー「台帳がどのアカウントのドライブにあるかを How It Works に」）: setup.json の places をそのまま並べる。account はこの環境で人が書いた値（パッケージには持たない）
  const rows = o.placed.filter((x) => x.store && x.store !== '—');
  const table = rows.length ? `<div class="sec-title">置き場所（この環境）</div><div class="tbl"><table><tr><th>役</th><th>どこで</th><th>置き場所</th><th>アカウント</th></tr>${rows.map((x) => `<tr><td>${esc(x.role)}</td><td>${esc(x.where || '')}</td><td>${esc(x.store)}</td><td>${esc(x.account || '—')}</td></tr>`).join('')}</table></div>` : '';
  return `<div class="sec-title">Where（この環境で、どの役がどこで動いているか）</div><div class="meta">箱の 2 行目は「どこで · 最後に動いた時刻」。置き場所と書いた人は、図ツールで箱を押すと右に出る（<code>auto.mjs setup --check</code> でも一覧）。</div>${o.operation}${fix}${table}<div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'operation')) : p.link('図のデータ', 'operation.graph.json')}</div>`;
}

// Operation の役の一覧（operations.json から）: 役・どこ・いつ・すること・最終実行・状態
function dutiesHtml(ds) {
  if (!(ds || []).length) return '';
  const row = (d) => `<tr><td>${esc(d.role)}${d.model ? `（${esc(modelName(d.model))}）` : ''}</td><td>${esc(d.project === '*' ? '各統括' : `${d.project} ${d.thread}`)}</td><td>${esc(cronText(d.cron))}</td><td>${esc(d.what)}</td><td>${d.seen ? esc(String(d.seen).slice(0, 16).replace('T', ' ')) : '—'}</td><td>${d.lapse ? `<b>止まり</b> ${esc(d.lapse)}` : d.seen ? '動いている' : '記録なし'}</td></tr>`;
  return `<div class="sec-title">役の一覧（operations.json。止まりは System Issues にも出る）</div><table><thead><tr><th>役</th><th>どこ</th><th>いつ</th><th>すること</th><th>最終（UTC）</th><th>状態</th></tr></thead><tbody>${ds.map(row).join('')}</tbody></table>`;
}

// 止まり（AI 側）: 人の番ではなく、AI の書き忘れ・渡し忘れ・CI の止まり。表示と知らせだけで、何も書き換えない
//   o = { now, patrol, approvals, threads, registry（withCases 済み）, data, live }
//   返すのは [{ kind, label, who, what, since, project, thread }]（project・thread は分かるときの code）
export const LAPSE = { wakeid: '受け取り箱を起こせない', unconfirmed: '依頼元が結果を確かめていない', explainer: '常駐説明者が書いていない', patrol: '見回りが止まっている', unhanded: '記録が担当に渡っていない', ungot: '答えを担当が受け取っていない', unapplied: '押したのに反映されていない', status: 'ステータスの書き忘れ', report: '統括への報告・ステータス更新が遅れている', asleep: '止まらずに進む案件が起きていない', staleout: '成果物の欄に古い版が残っている', oldpath: '古い置き場所に書かれた', link: 'リンク切れの疑い', duty: '宣言した役が動いていない', ledger: '台帳の写しが止まっている', mail: '宛先が mail を読んでいない', mailslow: '頼まれた側の返事が遅れている', mailhand: '受け取り箱が読んだのに担当へ渡していない', mailhead: 'mail に status の行が無い', e2e: '連絡の仕組みを変えたのに E2E を回していない', e2efail: 'E2E でつながらない経路がある', inbox: '受け取り箱が止まっている', nocard: 'ボタンの無い人待ち', oldcard: '長く待っているカード', thincard: '説明の足りないカード', badcard: '読めないカード・登録', nochat: 'チャットに出ていないカード', live: 'スレッドの状態の写しが止まっている・読めないスレッドがある', idea: 'IDEA に担当が決まっていない', infra: 'インフラ（常に回る仕組み）の使い過ぎ' };
export const IDEA_H = 6;
const LAPSE_FIX = { wakeid: 'id が無いときは人の操作は要らない（そのプロジェクトの最初のスレッドが立ち上げ手順 3 で受け取り箱を作り add-project <P> --trigger で書く）。鍵が無いときは立ち上げ手順 4 のカード 1 枚（受け取り箱の Edit 画面で鍵を作り環境に入れる・約 2 分）', infra: '人の操作は要らない。その役のプロジェクトが、毎回まっさらなセッションで動かす・モデルを下げる・回数を減らすで直す（朝の集計が依頼の mail を送る）', badcard: '人の操作は要らない。書いたスレッド（分からなければ統括）がファイルの形を直す', thincard: '人の操作は要らない。カードを出したスレッドが、現状・課題・対策と根拠・効果と影響・基準図（変わる箱に色）をそろえたカードを出し直す', unconfirmed: '人の操作は要らない。頼んだスレッドが成果（PR・本番の表示）を見て mail-confirm で閉じる。済んでいなければ頼み直す', staleout: '人の操作は要らない。その成果物の担当が、古い版のフォルダと配信の行を消すか、欄の最終版（links[].src）を正す', ungot: '人の操作は要らない。そのプロジェクトの統括が担当スレッドを起こして答えを渡す（担当が answered を書けば消える）', explainer: '人の操作は要らない。統括が説明者のスレッドを起こし（無ければ立てて registry に登録し）、auto.mjs explained で書いた記録を残させる', patrol: '人の操作は要らない。統括が見回りを回せば消える', unhanded: '人の操作は要らない。統括が担当のスレッドへ渡せば消える', unapplied: '人の操作は要らない。統括が CI の止まった理由を確かめる（直せないときだけカードにする）', status: '人の操作は要らない。統括がそのスレッドにステータスを書き直させる', report: '人の操作は要らない。統括がそのスレッドに報告とステータスの書き直しをさせる', asleep: '人の操作は要らない。統括が見回りで担当のスレッドを起こし、次の起床を予約させる', oldpath: '人の操作は要らない。統括が中身を新しい置き場所へ移し、書いたスレッドに場所が変わったことを伝える', link: '人の操作は要らない。統括が registry.json の URL をカードの場所に直せば消える', duty: '人の操作は要らない。運用の点検が定期実行を作り直す（auto.mjs ops・bootstrap）。直せないときだけカードにする', ledger: '人の操作は要らない。統括が写しの役（hub 当番・写しの定期実行）を起こし、取り込み（fetch）と Drive への書き込みの失敗を直す', mail: '人の操作は要らない。運用の点検がそのプロジェクトの受け取り箱の定期実行と起動用 URL（fire.json・鍵）を確かめ、無ければ作る（ops-check.md）', mailslow: '人の操作は要らない。宛先の受け取り箱が担当スレッドへ催促する（できない・見送りは declined と返事 1 行）', mailhand: '人の操作は要らない。そのプロジェクトの統括が mail を読んで担当へ渡し、mail-hand で印を付ける（受け取り箱がもう一度起きれば一覧の「必ず渡す」で渡す）', e2e: '人の操作は要らない。仕組みを変えたスレッド（分からなければ統括）が auto.mjs e2e check → e2e start → マージ → e2e kick を回す（tazuna/hub/e2e/README.md）', e2efail: '人の操作は要らない。止まった所（✗ の行）の担当が直して、同じ試験を回し直す。試験で捕まえられなかった不具合なら e2e/escapes.json に足す', mailhead: '人の操作は要らない。宛先の受け取り箱が頭（status: done）を足す PR を出し、mail-close が通せばマージする。写す側は auto.mjs mail-add で置く', inbox: '人の操作は要らない。運用の点検がそのプロジェクトの受け取り箱を作り直し、ring で起こして確かめる（ops-check.md）', nocard: '人の操作は要らない。統括が担当にカード（ボタン付き）を出させる。答えが要らないなら waiting を空にさせる', oldcard: 'カードは Action Required に出たまま。統括が担当に、答え済みなら answered を書かせ、まだなら人に一言催促する', nochat: '人の操作は要らない。統括が担当に、同じ問いの判断カードをチャットにも出させ、カードの card にその id を書かせる', live: '人の操作は要らない。hub 当番が毎時 get_session で読んで live-session で写す（止まっていれば hub 当番を起こす）。session の無いスレッドは自分のステータスに session を書く', idea: '人の操作は要らない。宛先（無ければ P0）の統括が担当を決め、note.md の status: taken・taken_by を書く（見送りなら dropped）' };
// 次の起床（keep_going）: 今日（日本時間）の起床が per_day 未満なら、最後の起床から every_hours 後（過ぎていれば今）に予約する
export function wakePlan(kg, wakes, now) {
  if (!kg) return { book: false, why: '条件ファイルに keep_going が無い（止まらずに進む案件ではない）' };
  if (kg.waker === 'none') return { book: false, why: '起こす仕組みを置いていない（keep_going.waker: none）。人か統括が起こしたときだけ進む' };
  const t = ms(now); const day = (x) => new Date(ms(x) + 9 * 3600e3).toISOString().slice(0, 10);
  const today = (wakes || []).filter((x) => day(x) === day(now)).length;
  if (today >= kg.per_day) return { book: false, today, why: `今日の起床が ${today} 回で上限（${kg.per_day} 回）。明日の朝に統括の見回りが起こす` };
  const last = (wakes || []).length ? ms(wakes[wakes.length - 1]) : 0;
  const every = wakeEveryMs(kg);
  const at = new Date(Math.max(t, last + every)).toISOString();
  const cache = every > CACHE_MS ? '。間隔が 55 分を超えるので、同じセッションを起こすと読み直しの割引が切れる（every_minutes: 55 にするか、起きる回数を減らして 1 回に呼ぶ道具をまとめる）' : '';
  return { book: true, today, at, every, why: `今日 ${today}/${kg.per_day} 回${cache}` };
}
export function audit(o) {
  const now = o.now || new Date().toISOString(); const out = [];
  const reg = o.registry || { projects: [] };
  const add = (kind, who, what, since, place) => out.push({ kind, label: LAPSE[kind], who, what, since: since || '', project: place?.pcode || '', thread: place?.tcode || '' });
  const pt = o.patrol || { last_run: '', records: [] };
  const ap = o.approvals || { waiting: [], decided: [] };
  const leadPlace = null; // 見回りは置き場所全体で 1 つ（どのプロジェクトの統括かは決めない）ので「その他」に出す
  const inUse = (ap.waiting || []).length + (ap.decided || []).length + (o.threads?.list || []).length > 0;
  // 1. 見回り: 記録が無い（カードやステータスを使い始めているのに）・最後の見回りが PATROL_H 時間より前
  if (!pt.last_run) { if (inUse) add('patrol', '統括', '見回りの記録（patrol.json）が無い。まだ一度も見回っていない', '', leadPlace); }
  else if (ms(now) - ms(pt.last_run) > PATROL_H * HOUR) add('patrol', '統括', `最後の見回りから ${hoursAgo(now, ms(pt.last_run))} 時間たっている（${PATROL_H} 時間おきの約束）`, pt.last_run, leadPlace);
  // 1b. スレッドの状態の写し（2026-12-09 計画シート live_session_20261209-02）: hub 当番が全プロジェクトの分を threads/hub-live.json に写す。
  //   写しが無い・LIVE_STALE_HOURS 時間より古いと、判断や許可で止まったスレッドが Action Required に出ない。統括ごとの写し（live-put）は見ない（統括はコマンドを動かせない）
  //   写しの道具を使い始めた環境（hub-live.json があるか、session を書いたステータスがある）だけ見る
  if ((reg.projects || []).length && (o.live?.stamps?.[LIVE_FILE] || (o.threads?.list || []).some((t) => t.session))) {
    const at = o.live?.stamps?.[LIVE_FILE];
    if (!at) add('live', 'hub 当番', 'スレッドの状態の写しがまだ無い。判断や許可で止まったスレッドが Action Required に出ない（hub 当番の手順 2d）', '', leadPlace);
    else if (ms(now) - Date.parse(at.length <= 16 ? `${at}:00Z` : at) > LIVE_STALE_HOURS * HOUR) add('live', 'hub 当番', `スレッドの状態の写しが ${hoursAgo(now, Date.parse(at.length <= 16 ? `${at}:00Z` : at))} 時間前のまま（毎時の約束）`, at, leadPlace);
  }
  // 1c. 状態を読めないスレッド（2026-12-09）: 最近書き直したステータスに session（セッションの id）が無いと、hub 当番が人待ちを拾えない。スレッドが自分の session を書く
  if (o.kind !== 'local' && o.live?.stamps?.[LIVE_FILE]) for (const id of liveTargets(o.threads, String(now).slice(0, 10), { registry: reg, ops: o.ops }).missing) { const t = (o.threads?.list || []).find((x) => x.id === id); add('live', t?.role || id, 'ステータスに session（自分のセッションの id）が無い。判断や許可で止まっても Action Required に出ない。get_session を引数なしで呼んで id を書く', t?.updated || '', placeOf({ url: t?.url, role: t?.role, id }, reg)); }
  const merged = new Set([...(o.merged || [])].map(Number));
  // カードの PR がもう開いていない（マージ・閉じた）。開いている PR の全部（openPrs.allOpen）で見る。openPrs そのものは「カードの要る PR」だけに絞った一覧で、
  //   状態系の PR しか開いていない回は空になり、マージ済みの古いカードが「長く待っている」に戻った（2026-12-25: 浅い clone では git の履歴にも無く 8 件が出た）
  const allOpen = o.openPrs?.allOpen instanceof Set && o.openPrs.allOpen.size < 100 ? o.openPrs.allOpen : null;
  const prClosed = (c) => !!c?.pr && (merged.has(Number(c.pr)) || (allOpen ? !allOpen.has(Number(c.pr)) : Array.isArray(o.openPrs) && o.openPrs.length > 0 && !o.openPrs.some((r) => Number(r.number) === Number(c.pr))));
  const cardOf = (id) => [...(ap.waiting || []), ...(ap.decided || [])].find((a) => a.id === id);
  const cardPlace = (a) => placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case, id: a.id }, reg);
  // 2. 読んだが渡していない記録
  for (const r of pt.records || []) {
    if (r.handed || !r.seen || ms(now) - ms(r.seen) <= HAND_H * HOUR) continue;
    const a = cardOf(recordCard(r.path));
    // 担当がもう受け取った（ステータスの answered にそのカードがある）なら渡し済み。計画シートの回答は担当が自分で読みに行くので、シートのカード（sheet が同じ名前）で見る（2026-12-08 QA: 済んだシート 3 件が「渡していない」と出続けていた）
    const sheet = !a && norm(String(r.path)).split('/').slice(-2, -1)[0];
    const got = (o.answered?.inChat || {});
    if (a && (a.state === 'decided' || a.decided_at || (ap.decided || []).includes(a)) && prClosed(a)) continue; // 決まって PR も閉じた（マージ済み）カードの記録は、渡す中身が残っていない（2026-12-25: マージ済み #9267 の答え 2 件が残った）
    if (a ? got[a.id] : sheet && [...(ap.waiting || []), ...(ap.decided || [])].some((c) => got[c.id] && String(c.sheet || '').includes(`/${sheet}.html`))) continue;
    add('unhanded', '統括', `記録 ${r.path}${a ? `（「${short(a.ask, 40)}」への答え）` : ''} を読んだが、担当のスレッドへ渡していない`, r.seen, a ? cardPlace(a) : leadPlace);
  }
  // 3. 押されたのにカードが待ちのまま（CI が動いていない・失敗した）。カードを出し直した後の古い記録は数えない
  for (const a of ap.waiting || []) {
    const rs = (pt.records || []).filter((r) => recordCard(r.path) === a.id && String(r.at).slice(0, 10) >= String(a.since)).sort((x, y) => ms(y.at) - ms(x.at));
    if (!rs.length || ms(now) - ms(rs[0].at) <= APPLY_H * HOUR) continue;
    add('unapplied', 'CI', `「${short(a.ask, 60)}」は押されたが（${rs.length} 回）、カードがまだ待ちのまま。カードを決める見回り（auto.mjs decide）が動いていないか、受け口の確認が通らない`, rs[0].at, cardPlace(a));
    //    中身はもう片付いている（PR がマージ済み・答えを担当へ渡し済み）なら、カードの印だけの遅れなので「解決済み」として畳む
    const fixed = a.pr && merged.has(Number(a.pr)) ? `#${a.pr} はマージ済み` : rs[0].handed ? `答えは ${rs[0].to === 'lead' ? '統括' : rs[0].to || '担当のスレッド'} へ渡し済み（${String(rs[0].handed).slice(0, 10)}）。残りはカードの印だけ（次の見回りで決まる）` : '';
    if (fixed) out[out.length - 1].resolved = fixed;
  }
  // 3b. ステータスの人待ちが古いまま（Action Required からは外した分）。答えたなら waiting を空に、まだ待つならカードを出させる
  for (const w of threadWaits({ approvals: ap, threads: o.threads, registry: reg, live: o.live, merged: o.merged, openPrs: o.openPrs, today: String(now).slice(0, 10) }, true)) {
    add('status', `${w.code ? `${w.code} ` : ''}${w.role}`, `人待ち「${short(w.waiting, 50)}」が ${w.updated} から書き直されていない（${THREAD_WAIT_DAYS} 日を過ぎたので Action Required から外した。答え済みなら waiting を空に、まだ待つならカードを出す）`, w.updated, placeOf({ code: w.code, role: w.role, url: w.url }, reg));
  }
  // 3c. ボタンの無い人待ち（Action Required に出さない分）と、答えの印が無いまま長く待っているカード（2026-12-06 P4 の依頼）
  {
    const today = o.today || String(now).slice(0, 10);
    const ht = humanTurns({ approvals: ap, threads: o.threads, registry: reg, live: o.live, merged: o.merged, openPrs: o.openPrs, data: o.data, answered: o.answered, today });
    for (const x of ht.noButton) {
      if (x.kind === 'thread' && x.w.empty) add('nocard', `${x.w.code ? `${x.w.code} ` : ''}${x.w.label || x.w.role}`, 'スレッド一覧では入力待ちだが、判断カードも人待ちの記載も無い（返事を問いの文で終えただけの疑い）。人には出していない。統括がこのスレッドを起こし、待っていないなら問いで終わらない 1 行で閉じさせる。人に聞くならカードを出させる', x.w.updated, placeOf({ code: x.w.code, role: x.w.role, url: x.w.url }, reg));
      else if (x.kind === 'thread') add('nocard', `${x.w.code ? `${x.w.code} ` : ''}${x.w.role}`, `カードが無い人待ち「${short(x.w.waiting, 50)}」。Action Required には「人の返事待ち」で出しているが、選ぶボタンが無い。担当がカード（approvals/）を出し、card にカードの id を書く`, x.w.updated, placeOf({ code: x.w.code, role: x.w.role, url: x.w.url }, reg));
      else add('nocard', x.theme, `案件の${x.kind === 'stop' ? '止まり' : '人待ち'}「${short(x.text, 50)}」にボタンが無い。統括が人に聞くならカードを出し（waiting_human に card）、AI で直せるなら直す`, '', placeOf({ case: x.theme }, reg));
    }
    for (const m of (o.mail || []).filter((x) => x.humanAsk)) { /* 人の OK が要ると返事に書いたのに、そのプロジェクトのカードが返事の前日から 1 枚も出ていない */
      const P = String(m.from || '').toUpperCase(); if (!/^P\d+$/.test(P)) continue;
      const day = String(m.since).slice(0, 10); const has = [...(ap.waiting || []), ...(ap.decided || [])].some((a) => new RegExp(`^${P}(?![\\d])`, 'i').test(String(a.from || a.id || '')) && String(a.since || '').slice(0, 10) >= new Date(dayOf(day) - 864e5).toISOString().slice(0, 10));
      if (!has) add('nocard', P, `返事「${short(m.title, 40)}」に人の OK・判断が要ると書いたが、${P} のカードが無い。人には届いていない。担当がカード（card-put）を出す`, m.since, placeOf({ code: P }, reg));
    }
    for (const r of prsWithoutCard(o.openPrs, [...(ap.waiting || []), ...(ap.decided || [])])) if (r.updated && Date.parse(now) - Date.parse(r.updated) >= EXPLAIN_PR_H * 3600000) add('nocard', `PR #${r.number}`, `マージ待ちの PR「${short(r.title, 40)}」にカードが無いまま ${EXPLAIN_PR_H} 時間を過ぎた。人は何を決めればよいか分からず押せない。出したプロジェクトの担当が「現状・課題・対策」を書いたカード（pr・merge_on・sha 付き）を出す`, String(r.updated).slice(0, 10), prPlace(r, reg, o.pr_owners));
    const git = (o.answered && o.answered.git) || {};
    // 出し直したカード（<id>-02 など）があれば、古い方は数えない（2026-12-09: 出し直した後も「説明の足りないカード」が残った）
    const reissued = (id) => [...(ap.waiting || []), ...(ap.decided || [])].some((x) => new RegExp(`^${String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${/\d$/.test(String(id)) ? '-' : '-?'}\\d{1,2}$`).test(String(x.id || ''))) || (o.threads?.list || []).some((t) => (t.answered || []).includes(id)); // 番号だけ足した id（…resubmit2）と、出したスレッドが answered で畳んだカードも出し直し済み（2026-12-11: P2-50 が出し直した後も 8 時間残った）
    for (const a of ht.active) if (!a.card && !reissued(a.id) && !prClosed(a) && !a.notice_until && a.chat !== 'none' && String(a.since || '') >= NOCHAT_SINCE) add('nochat', a.from || '?', `カード ${a.id}「${short(a.ask, 40)}」がチャットに出ていない（card が無い）。担当が同じ問いの判断カードをチャットにも出し、card にその id を書く`, a.since, cardPlace(a)); // 出し直し（-02 など）にチャットのカードがあれば古い方は出さない（2026-12-16: p3-c32-booktabs を -02 で出し直しても残った）
    const prGone = (c) => prClosed(c); /* マージ済みは開いている PR の一覧が取れない回でも見る（2026-12-23: 8286 のカードがまた出た） */ // PR がもう開いていない（マージ・閉じた）カードは出し直しを求めない（2026-12-21: マージ済みの PR 8286 のカードが 2 日残った）
    for (const t of (ap.thin || []).filter((x) => !reissued(x.id) && !prGone(x))) add('thincard', t.from || '?', `カード ${t.id}「${short(t.ask, 40)}」は説明の検査に通らないので、人の番（Action Required）に出していない: ${t.why.join('／')}。出したスレッドが同じ問いを、説明のそろった新しいカードで出し直す`, t.since, cardPlace(t));
    for (const e of [...(ap.errors || []), ...(o.registry?.errors || [])]) add('badcard', '?', `読めない: ${short(e, 120)}。書いたスレッド（分からなければ統括）が形を直す`, '', null);
    for (const a of ht.active) if (String(a.since || '') >= THINCARD_SINCE) { const m = cardThin(a, o.diagrams); if (m.length) add('thincard', a.from || '?', `カード ${a.id}「${short(a.ask, 40)}」は説明が足りず人が判断できない: ${m.join('／')}。出したスレッドが同じ問いを説明のそろったカードで出し直す（古い方は answered で畳む）`, a.since, cardPlace(a)); }
    for (const a of ht.active) if (a.age >= STALE_DAYS && !prGone(a)) add('oldcard', a.from || '?', `カード ${a.id}「${short(a.ask, 40)}」が ${a.age} 日待ち。答え済みなら担当のステータスの answered にカードの id を書く、まだ待つなら人に催促する${git[a.id] ? `（${git[a.id]} のコミットがカードの id を名指ししている）` : ''}`, a.since, cardPlace(a));
  }
  // 4. 動いているスレッド（working・review_ready）のステータスが古い。日付だけなので、その日の終わり（UTC）から数える
  const sts = o.threads?.list || [];
  const statusFor = (t) => sts.find((x) => statusOfThread(x, t));
  for (const [k, state] of Object.entries(o.live?.threads || {})) {
    if (!['working', 'review_ready'].includes(state)) continue;
    let hit = null; for (const p of reg.projects || []) { const t = p.threads.find((x) => x.url && x.url.includes(k)); if (t) { hit = t; break; } }
    if (!hit) continue;
    const who = `${hit.code ? `${hit.code} ` : ''}${hit.role}`; const pl = placeOf({ url: hit.url }, reg); const st = statusFor(hit);
    if (state === 'review_ready' && isScheduled(hit, st)) continue; // 定期待ち: 区切りで止まって次の回を待つのはふつう
    if (st && !String(st.waiting || '').trim() && /^(なし|無し|終わり)/.test(String(st.next || '').trim())) continue; // 終わったスレッド（次が「なし」・人待ち無し）は書き直す事が無い（2026-12-16: 段取りの済んだ P3-NEW-PROJECT（review_ready）と P4-C22（一覧の写しは working のまま）が「書き忘れ」に出た）
    if (!st) add('status', who, `動いている（${state}）のに、スレッドのステータス（threads/${(hit.code || '?').toLowerCase()}.json）が無い`, '', pl);
    else if (ms(now) - (ms(st.updated) + 24 * HOUR) > STATUS_H * HOUR) add('status', who, `動いている（${state}）のに、ステータスが ${st.updated} から書き直されていない`, st.updated, pl);
  }
  // 5. 案件の状態（status.json の merges・decisions・log の日付）が、受け持つスレッドのステータスより新しい
  //    日付どうしで比べる（同じ日なら遅れとしない）。受け持つスレッドのステータスが 1 つも無い案件は見ない
  for (const d of o.data || []) {
    const newest = [...(d.recent || []).map((x) => x.date), ...(d.decisions || []).map((x) => x.date)].filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x))).sort().pop() || '';
    if (!newest) continue;
    const ths = (reg.projects || []).flatMap((p) => p.threads.filter((t) => (t.cases || []).includes(d.theme)));
    const st = ths.map((t) => ({ t, s: statusFor(t) })).filter((x) => x.s);
    if (!st.length) continue;
    const upd = st.map((x) => x.s.updated).sort().pop();
    const updDay = /T/.test(String(upd)) && !Number.isNaN(ms(upd)) ? new Date(ms(upd) + 9 * HOUR).toISOString().slice(0, 10) : String(upd).slice(0, 10); /* 案件の日付は JST の日。ステータスの UTC 時刻も JST の日にして比べる（2026-12-17: 夜 9 時以降の決めごとが毎晩「報告の遅れ」に出た） */
    if (newest <= updDay) continue;
    const t0 = ths[0];
    add('report', ths.map((t) => t.code || t.role).join('・'), `案件 ${d.theme} の状態は ${newest} に変わったが、受け持つスレッドのステータスは ${upd} のまま`, newest, placeOf({ code: t0.code, role: t0.role, case: d.theme }, reg));
  }
  // 5b. 止まらずに進む案件（keep_going）が起きていない: 進められる状態なのに、最後の起床から every_hours の 2 倍より長い
  for (const d of o.data || []) {
    if (!d.keepGoing || d.enabled === false || (d.state !== 'go' && !d.waitOnly)) continue; // 人待ちだけで止まっている案件も、答えを読みに起きる約束
    const w = wakePlan(d.keepGoing, d.wakes, now);
    if (!w.book || !d.wakes.length || ms(now) - ms(d.wakes[d.wakes.length - 1]) <= 2 * wakeEveryMs(d.keepGoing)) continue;
    if (d.wakeHold && ms(now) < ms(d.wakeHold.until) + 2 * wakeEveryMs(d.keepGoing)) continue; // AI が理由つきで起床を休ませた（status.json の wake_hold: { until, why }。例: 測る数字が明朝まで来ない）。until を過ぎても起きなければまた出す
    const ths = (reg.projects || []).flatMap((p) => p.threads.filter((t) => (t.cases || []).includes(d.theme)));
    add('asleep', ths.map((t) => t.code || t.role).join('・') || d.theme, `案件 ${d.theme} は ${hoursAgo(now, ms(d.wakes[d.wakes.length - 1]))} 時間起きていない（${d.keepGoing.every_minutes ? `${d.keepGoing.every_minutes} 分` : `${d.keepGoing.every_hours} 時間`}おきの約束。起こす定期実行を置いていないなら条件ファイルの keep_going に waker: none を書くと催促が止まる）`, d.wakes[d.wakes.length - 1], ths[0] ? placeOf({ code: ths[0].code, role: ths[0].role, case: d.theme }, reg) : null);
  }
  // 5b'. 常駐説明者（keep_going）が書いていない: 一度も起きていない／研究のマージの後に書いていない（2026-11-29 計画シート autonomy_log_20261129）
  for (const d of o.data || []) {
    if (d.enabled === false) continue;
    const e = explainerOf(d, now); if (!e || !(e.never || e.stale)) continue;
    const ths = (reg.projects || []).flatMap((p) => p.threads.filter((t) => (t.cases || []).includes(d.theme)));
    add('explainer', ths.map((t) => t.code || t.role).join('・') || d.theme, e.never ? `案件 ${d.theme} は常駐説明者（keep_going）の約束があるのに、起きた記録も書いた記録も無い（${d.started} 開始）` : e.quiet >= EXPLAIN_WAKES ? `案件 ${d.theme} は説明者が最後に書いてから ${e.quiet} 回起きたが、途中経過を書いていない` : `案件 ${d.theme} は ${e.lastMerge} にマージか AI の判断があったが、説明者がその後に書いていない`, e.never ? d.started : e.lastMerge, ths[0] ? placeOf({ code: ths[0].code, role: ths[0].role, case: d.theme }, reg) : null);
  }
  // 5c. 古い置き場所（引っ越し前の場所）にファイルがある: 場所が変わったのを知らないスレッドが書いた
  for (const x of o.staleOutputs || []) add('staleout', '統括', x.why === 'missing' ? `「${x.section}」の最終版 ${x.path} が無い（欄のリンクを正す）` : `「${x.section}」に載っていない ${x.path} が残っている（古い版なら消す・最終版なら欄に載せる）`, '', null);
  for (const x of o.oldFiles || []) add('oldpath', '統括', `${x} が古い置き場所にある（新しい置き場所へ移す）`, '', null);
  // 6. リンク切れの疑い: カードの thread（スレッドが自分で書いた場所）と、登録の一覧の同じ役割の url が違う
  //    （登録の URL を推定で書いたときに起きた。ダッシュボードの「スレッドで答える」が開けない）
  const chanOf = (u) => (/\/project\/([^/?#]+)/.exec(String(u || '')) || [])[1] || '';
  const thOf = (u) => (/[?&]thread=([^&#]+)/.exec(String(u || '')) || [])[1] || '';
  //    役割ごとに一番新しいカードだけで比べる（スレッドを立て直すと、古いカードは前のスレッドを指したままなので）
  const seenLink = new Set(); const latest = {};
  for (const a of [...(ap.waiting || []), ...(ap.decided || [])]) if (a.thread && a.from && String(a.since || '') >= String(latest[a.from]?.since || '')) latest[a.from] = a;
  //    カードの thread が、ステータスの url を持つ別のスレッド（同じ役の名前でカードを出した子スレッド）なら切れではない（2026-12-12 P3-PAPER が from: docs で出した）
  const liveTh = new Set([...((o.threads && o.threads.list) || []).map((x) => thOf(x.url)), ...(reg.projects || []).flatMap((p) => (p.threads || []).map((x) => thOf(x.url)))].filter(Boolean));
  for (const a of Object.values(latest)) {
    for (const pr of reg.projects || []) for (const t of pr.threads) {
      if (!isNamed(t, a.from) || !t.url || seenLink.has(t.url)) continue;
      if (thOf(a.thread) && thOf(a.thread) !== thOf(t.url) && liveTh.has(thOf(a.thread))) continue; // 名前だけで比べる（code だと同じ役の別スレッドのカードまで「切れ」と出る）
      const bad = (chanOf(a.thread) && chanOf(t.url) && chanOf(a.thread) !== chanOf(t.url)) || (thOf(a.thread) && thOf(t.url) && thOf(a.thread) !== thOf(t.url));
      if (!bad) continue; seenLink.add(t.url);
      add('link', `${t.code ? `${t.code} ` : ''}${t.role}`, `登録の一覧の URL が、カード「${short(a.ask, 30)}」にスレッドが書いた場所と違う。登録の URL が切れている疑い（registry.json を直す）`, a.since, placeOf({ code: t.code, role: t.role }, reg));
    }
  }
  // 登録のスレッドの URL が別プロジェクトのチャンネル（統括の場所）を指している。カードやステータスがそちらのプロジェクトに出てしまう
  for (const { p, t, other } of crossChannel(reg)) add('link', `${t.code ? `${t.code} ` : ''}${t.role}`, `登録の URL が ${other.code || other.id}（${other.name}）のチャンネルを指している。${p.code || p.id} のスレッドの URL に直す（registry.json）。そのままだとカードが別のプロジェクトに出る`, '', { pcode: p.code || p.id, tcode: t.code || '' });
  // 写しの確かめ（patrol.json の ledgers）: 確かめが LEDGER_H 時間止まった・確かめた時点で元と写しが違う
  for (const [k, l] of Object.entries(pt.ledgers || {})) {
    if (ms(now) - ms(l.checked) > LEDGER_H * HOUR) add('ledger', k, `台帳「${k}」の確かめが ${hoursAgo(now, ms(l.checked))} 時間止まっている（${LEDGER_H} 時間おきの約束。元が変わらない日でも確かめは毎回残る）`, l.checked, leadPlace);
    else if (!sameSha(l.source, l.copied) && ms(now) - ms(l.behind || l.checked) > LEDGER_LAG_H * HOUR) add('ledger', k, `台帳「${k}」が元に ${hoursAgo(now, ms(l.behind || l.checked))} 時間追いついていない（元 ${String(l.source).slice(0, 7)}・写し ${String(l.copied || 'なし').slice(0, 7)}）。書き込みか取り込みが失敗している`, l.behind || l.checked, leadPlace);
  }
  // 読まれていない mail: 届いてから MAIL_H 時間たっても status: open のまま。そのプロジェクトの受け取り箱が無い・止まっている（2026-11-30 P3 に受け手が無く、P0 の問いが拾われなかった）
  for (const m of o.mail || []) {
    // 頭（status の行）が無い mail は、済みと書いても open のまま（2026-12-06 秘書の写し「定期の仕事のモデルと回数」）。時間を待たずに出す
    if (m.head === false) add('mailhead', m.project, `${m.file}（${m.from || '?'} から「${m.title}」）に front matter の status の行が無い。済みにできない。mail-reply で片づけるか、頭を足して done にする（mail-close が通す）。写す側は mail-add を使う`, m.since, { pcode: m.project, tcode: '' });
    if ((m.status || 'open') === 'open' && ms(now) - ms(m.since) > MAIL_H * HOUR) add('mail', m.project, `${m.file}（${m.from || '?'} から「${m.title}」）が ${agoText(now, ms(m.since))}読まれていない（起こされれば 1〜2 分で読まれる）。${m.project} の受け取り箱が無いか止まっている`, m.since, { pcode: m.project, tcode: '' });
    else if (answerUngot(m, o, now)) { const [hat, hto] = String(m.handed).split(/\s+/); const id = ANSWER_TITLE.exec(m.title)[1]; add('ungot', m.project, `カード ${id} の答えを ${agoText(now, ms(hat))}${hto === 'lead' ? '統括' : `担当 ${hto || ''}`} へ渡したが、担当がまだ answered を書いていない。統括が担当を起こす（message_thread）`, hat, { pcode: m.project, tcode: '' }); }
    else if (needsConfirm(m) && (m.status === 'done' || ms(now) - ms(m.read_at || m.since) > CONFIRM_H * HOUR)) add('unconfirmed', m.project, `${m.file}（${m.from || '?'} から「${m.title}」）は、頼んだスレッドが結果を確かめた印が無い${m.status === 'done' ? '（確かめずに閉じた）' : `まま ${agoText(now, ms(m.read_at || m.since))}`}。頼んだスレッドが成果を実際に見て mail-confirm --checked（済んでいなければ --redo）`, m.read_at || m.since);
    else if (needsHand(m) && ms(now) - ms(m.read_at) > HAND_MIN * 60000) add('mailhand', m.project, `${m.file}（${m.from || '?'} から「${m.title}」）は ${agoText(now, ms(m.read_at))}受け取り箱が読んだが、担当へ渡した印（handed）が無い。統括かスレッドへ渡して mail-hand を付ける`, m.read_at, { pcode: m.project, tcode: '' });
    else if (m.status === 'read' && m.kind !== 'notice' && !(m.kind === 'reply' && !m.thread) && !m.withdraws && !/E2E e2e-/.test(m.title || '') && ms(now) - ms(m.read_at || m.since) > MAIL_REPLY_D * 24 * HOUR) add('mailslow', m.project, `${m.file}（${m.from || '?'} から「${m.title}」）は読まれたが ${Math.floor((ms(now) - ms(m.read_at || m.since)) / (24 * HOUR))} 日返事が無い`, m.read_at || m.since, { pcode: m.project, tcode: '' });
  }
  // E2E（2026-12-06 計画シート e2e_routes_20261206）: 仕組みを変えたのに回していない・落ちた試験がある
  if (o.e2e?.due?.length) add('e2e', 'E2E', `連絡の仕組みの変更 ${o.e2e.due.length} 件の後に E2E を回していない（${o.e2e.due[0]}${o.e2e.due.length > 1 ? ' ほか' : ''}）`, now, {});
  for (const r of o.e2e?.failed || []) add('e2efail', r.run, `${r.run}: ${Object.entries(r.routes || {}).filter(([, v]) => !v.ok).map(([k, v]) => `${k} ${v.why}`).join('・')}`, r.checked || r.at, {});
  // 受け取り箱の起きた記録が SEEN_H 時間途切れた（記録がまだ無いプロジェクトは、読まれない依頼の方で見つける）
  for (const [P, at] of Object.entries(o.seen || {})) if (ms(now) - ms(at) > SEEN_H * HOUR) add('inbox', P, `${P} の受け取り箱が ${hoursAgo(now, ms(at))} 時間起きていない（起こされるたびと朝夕の回で記録が残るはず）`, at, { pcode: P, tcode: '' });
  // 宣言した役（operations.json）が最終実行から max_gap_h を超えた・一度も動いていない
  // IDEA（2026-12-08 QA）: 秘書・ダッシュボードから届いた IDEA に IDEA_H 時間たっても担当が決まっていない（置くだけで誰にも渡らず、人には「登録されていない」と見えていた）
  for (const x of o.ideas || []) {
    if (x.status !== 'new') continue;
    const at = [x.at, `${x.date}T00:00:00+09:00`].map(ms).find(Number.isFinite);
    if (!Number.isFinite(at) || ms(now) - at <= IDEA_H * HOUR) continue;
    add('idea', x.to || '統括', `IDEA「${short(x.title, 40)}」（ideas/${x.name}）は ${hoursAgo(now, at)} 時間担当が決まっていない`, new Date(at).toISOString(), x.to ? { pcode: x.to } : leadPlace);
  }
  // 起動用 URL（2026-12-12 P5 立ち上げ: 返事の mail が「P5 noid」で届かず 30 分以上未読）: 起動用 URL を使う環境（fire.json がある）で、登録したプロジェクトの id か鍵が無い＝連絡しても起こせない。鍵の有無は鍵の見える所（hub 当番など）だけで見る
  if (o.fire?.ids) for (const p of (reg.projects || [])) { const P = p.code; if (!/^P\d+$/.test(P || '')) continue;
    if (!/^trig_\w+$/.test(o.fire.ids[P] || '')) add('wakeid', P, `${P} の受け取り箱を起こせない: fire.json に id が無い（届いた mail は朝夕の回まで読まれない）。立ち上げ手順 3（ops/new-project.md）`, '', { pcode: P });
    else if (o.fire.keys && !o.fire.keys.includes(P)) add('wakeid', P, `${P} の受け取り箱を起こせない: 鍵 TAZUNA_FIRE_${P} が無い。立ち上げ手順 4 のカード`, '', { pcode: P }); }
  for (const x of o.infra || []) add('infra', x.who, x.what, '', { pcode: x.project });
  for (const d of o.duties || []) if (d.lapse) add('duty', d.role || d.id, `${d.role || d.id}（${d.id}）: ${d.lapse}`, d.seen || '', d.project && d.project !== '*' ? { pcode: d.project, tcode: d.thread || '' } : null);
  return out;
}
// System Issues を「いまも続いている」と「解決済み（畳む）」に分ける
export function openLapses(items) { return (items || []).filter((x) => !x.resolved); }
// 書き忘れの催促を mail へ置く（auto.mjs nudge）。置いたファイルの一覧を返す。日本時間 7 時前・同じ日に置き済みのプロジェクトは置かない
export const NUDGE_KINDS = ['status', 'report', 'unhanded', 'asleep', 'explainer'];
export const QA_NUDGE_MIN = 1; // インフラ以外の止まりがこの件数あれば、品質担当（registry の role: qa）へも 1 日 1 回知らせる
export function qaOf(registry) { for (const p of registry?.projects || []) { const t = (p.threads || []).find((x) => x.role === 'qa' && x.code); if (t) return { P: String(p.code || '').toUpperCase(), code: t.code }; } return null; }
export function nudgeFiles(dir, items, now, registry) {
  const jst = new Date(ms(now) + 9 * 3600e3); if (jst.getUTCHours() < 7) return [];
  const date = jst.toISOString().slice(0, 10); const by = {};
  openLapses(items).filter((x) => NUDGE_KINDS.includes(x.kind) && /^P\d+$/i.test(x.project || '')).forEach((x) => { (by[x.project.toUpperCase()] ||= []).push(x); });
  const out = [];
  // 品質担当へ: 止まり（AI 側）の全部を 1 件で（2026-12-21 ユーザー「22 件溜まってるけどなんで？品質担当は動いてる？」: 品質担当は連絡が来たときしか起きず、誰も知らせなかった）
  const qa = qaOf(registry); const all = openLapses(items); const line = (x) => `- ${x.label}［${x.who}${x.thread && !String(x.who).includes(x.thread) ? `・${x.thread}` : ''}］${x.what}${x.since ? `（${x.since} から）` : ''}`;
  const qaPart = qa && /^P\d+$/.test(qa.P) && all.filter((x) => x.kind !== 'infra').length >= QA_NUDGE_MIN ? `\n\n## 品質担当（${qa.code}）へ: 止まり（AI 側）の全部 ${all.length} 件\n\n自分で直せるものは直し、他のプロジェクトの分は mail と ring で頼み、0 件になるまで確かめる。\n\n${all.map(line).join('\n')}` : '';
  if (qaPart && !by[qa.P]) by[qa.P] = [];
  for (const [P, xs] of Object.entries(by)) {
    const d = join(dir, 'mail', P); const f = join(d, `${date}_hub_nudge.md`);
    if (existsSync(f)) continue;
    mkdirSync(d, { recursive: true });
    const forQa = qaPart && P === qa.P;
    writeFileSync(f, `---\nto: ${P}\nfrom: hub\nstatus: open\ndate: ${date}\n${forQa ? `for: ${qa.code}\n` : ''}---\n# ステータスの書き忘れ ${xs.length} 件（hub 当番から・1 日 1 回）\n\n担当のスレッドにステータス（tazuna/hub/threads/<id>.json）を書き直させる。答え済みなら waiting を空に、まだ待つならカードを出す。済んだら status を done にする。\n\n${xs.map((x) => `- ${x.label}［${x.who}${x.thread && !String(x.who).includes(x.thread) ? `・${x.thread}` : ''}］${x.what}${x.since ? `（${x.since} から）` : ''}`).join('\n')}${forQa ? qaPart : ''}\n\n## 返事（宛先が末尾に追記）\n`);
    out.push(f);
  }
  return out;
}
export function auditText(items) {
  const done = (items || []).filter((x) => x.resolved); items = openLapses(items);
  const tail = done.length ? `（解決済み ${done.length} 件は数えない: ${done.map((x) => x.resolved).join('／')}）\n` : '';
  if (!items.length) return `止まり（AI 側）: なし\n${tail}`;
  return `止まり（AI 側） ${items.length} 件\n${items.map((x) => `- ${x.label}［${x.who}${x.thread && !String(x.who).includes(x.thread) ? `・${x.thread}` : ''}］${x.what}${x.since ? `（${x.since} から）` : ''}`).join('\n')}\n${tail}`;
}

// 案件を Projects に載せる: 条件ファイルの project:（プロジェクトの code か id）と threads:（スレッドの code の一覧）から
//   一覧に無いスレッドも code と案件名で出す（ステータスは threads/<code>.json があれば読む）。スレッドを書かなければプロジェクトの直下に出す
//   project: の無い案件は unset（「プロジェクト未設定」）。元の registry は変えない（何度呼んでも同じ結果）
export function withCases(registry, data, threadList) {
  const projects = (registry?.projects || []).map((p) => ({ ...p, cases: [...(p.cases || [])], threads: p.threads.map((t) => ({ ...t, cases: [...(t.cases || [])] })) }));
  const unset = [];
  for (const d of data || []) {
    const b = d.brief || {}; const key = b.project === undefined ? '' : String(b.project);
    if (!key) { unset.push(d.theme); continue; }
    let pr = projects.find((p) => p.code === key || p.id === key);
    if (!pr) { pr = { id: key, code: key, name: key, threads: [], cases: [] }; projects.push(pr); }
    let attached = pr.threads.some((t) => t.cases.includes(d.theme));
    for (const code of isList(b.threads) ? b.threads.map(String) : []) {
      let t = pr.threads.find((x) => x.code === code);
      if (!t) { const st = (threadList || []).find((x) => x.id === code.toLowerCase()); t = { role: st ? st.role : d.theme, code, kind: 'case', url: '', cases: [] }; pr.threads.push(t); }
      if (!t.cases.includes(d.theme)) t.cases.push(d.theme);
      attached = true;
    }
    if (!attached && !pr.cases.includes(d.theme)) pr.cases.push(d.theme);
    pr.threads.sort(byCode);
  }
  // registry に無いスレッドも、ステータス（threads/p<N>-<名>.json）があれば P<N> の下に出す（立てたスレッドが自分のステータスを書けば載る。人の手は要らない）
  //   承認条件は持たない＝すべて人に聞く（registry に rules を書くまでは何も任せていない）
  const known = new Set(projects.flatMap((p) => p.threads.map((t) => String(t.code).toLowerCase())));
  for (const st of threadList || []) {
    const m = /^(p\d+)-[\w.-]+$/.exec(String(st.id || ''));
    if (!m || known.has(st.id)) continue;
    const key = m[1].toUpperCase();
    let pr = projects.find((p) => p.code === key);
    if (!pr) { pr = { id: key, code: key, name: key, threads: [], cases: [] }; projects.push(pr); }
    pr.threads.push({ role: st.role, code: st.id.toUpperCase(), kind: 'role', url: st.url || '', cases: [], auto: true });
    pr.threads.sort(byCode); known.add(st.id);
  }
  projects.sort(byCode);
  return { ...(registry || {}), projects, errors: registry?.errors || [], unset };
}

export function roomData(dir, today, approvals) {
  const themes = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'brief.yaml'))).map((d) => d.name).sort() : [];
  return themes.map((theme) => {
    const base = norm(join(dir, theme));
    const files = { brief: `${base}/brief.yaml`, plan: `${base}/plan.json`, status: `${base}/status.json` };
    try {
      const { brief, plan, status } = load(dir, theme);
      const r = lint(brief, plan, status, today);
      const qs = isList(plan.questions) ? plan.questions : [];
      const results = loadResults(join(dir, theme));
      const grades = loadGrades(join(dir, theme)).list;
      const graph = planGraph(theme, plan, r.held);
      const counts = {};
      for (const n of graph.nodes) counts[n.props.state] = (counts[n.props.state] || 0) + 1;
      const recent = [
        ...(status.merges || []).map((m) => ({ date: String(m.date || ''), text: `マージ${m.pr ? ` #${m.pr}` : ''} ${m.summary || ''}`.trim(), pr: m.pr })),
        ...(status.log || []).map((l) => { const m = String(l).match(/^(\d{4}-\d{2}-\d{2})\s*(.*)$/); return { date: m ? m[1] : '', text: m ? m[2] : String(l) }; }),
      ];
      return {
        theme, files, goal: String(brief.goal || ''), enabled: brief.enabled !== false,
        keepGoing: brief.keep_going && typeof brief.keep_going === 'object' && !isList(brief.keep_going) ? brief.keep_going : null, wakes: isList(status.wakes) ? status.wakes.map(String) : [], wakeHold: status.wake_hold && typeof status.wake_hold === 'object' && status.wake_hold.until ? { until: String(status.wake_hold.until), why: String(status.wake_hold.why || '') } : null,
        explained: (isList(status.explained) ? status.explained : []).filter((x) => x && x.at).map((x) => ({ at: String(x.at), what: String(x.what || '') })), started: String(status.started || ''),
        aiMerges: (isList(status.merges) ? status.merges : []).filter((m) => m && String(m.by || '').startsWith('AI')).map((m) => ({ date: String(m.date || ''), pr: Number(m.pr) || 0, what: String(m.summary || m.what || (isList(m.files) ? m.files.join('・') : '')), basis: m.basis ? String(m.basis) : '' })),
        state: r.errors.length ? 'error' : r.stops.length ? 'stop' : 'go', waitOnly: !r.errors.length && r.stops.length > 0 && r.stops.length === r.waitStops,
        errors: r.errors, stops: r.stops, notes: r.notes, left: r.left,
        waiting: (status.waiting_human || []).map((w) => ({ ask: askOf(w), options: w && typeof w === 'object' && Array.isArray(w.options) ? w.options.map(String) : [], request: requestOf(w), link: w && typeof w === 'object' && w.link ? String(w.link) : '', recommended: w && typeof w === 'object' && Number.isInteger(w.recommended) ? w.recommended : undefined, then: w && typeof w === 'object' && Array.isArray(w.then) ? w.then.map(String) : undefined, card: w && typeof w === 'object' && w.card ? String(w.card) : '' })),
        roles: { ...roleStats(theme, status, results, approvals, today), brief: (() => { const g = gradeSummary(brief, plan, grades); return { graded: g.graded, props: g.proposals.length, todo: gradeSteps(plan, grades).length, leadOk: g.lead.filter((x) => x.mark === '✓').length, leadAll: g.lead.length }; })() },
        grades: gradeSummary(brief, plan, grades), gradeTodo: gradeSteps(plan, grades),
        graph, counts, proc: procGraph(theme, brief, plan, status, results, r.held), decisions: decisionsOf(plan, status), charter: charterOf(brief, plan, r.held),
        now: qs.filter((q) => q.status !== 'dropped' && questionState(q, r.held) === 'now').map((q) => `${q.id} ${q.title || short(q.ask, 12)}`),
        unresolved: decide(results, brief, status, r.held).out.filter((x) => x.act === 'unresolved').length,
        updated: recent.map((x) => x.date).filter(Boolean).sort().pop() || '',
        brief,
        done: qs.filter((q) => q.status === 'done').length, total: qs.filter((q) => q.status !== 'dropped').length,
        report: brief.report && brief.report.entry ? String(brief.report.entry) : '',
        recent,
      };
    } catch (e) {
      return { theme, files, goal: '', enabled: true, state: 'error', errors: [e.message], stops: [], notes: [], left: null, waiting: [], unresolved: 0, updated: '', brief: null, done: 0, total: 0, report: '', recent: [], graph: null, counts: {}, proc: null, decisions: [], now: [], explained: [], aiMerges: [], wakes: [], keepGoing: null };
    }
  });
}

// ページの中で動く部分（外と通信しない。受け口 window.lifeReply がその場所にあれば、コピーに加えて送る）
const ROOM_JS = String.raw`(function () {
  // 読み上げ: ブラウザ内蔵の音声（日本語）。もう一度押すと止める
  var sp = document.querySelector('[data-speak]'); var tx = document.getElementById('speak-text');
  if (sp && tx) { if (!('speechSynthesis' in window)) sp.hidden = true; else sp.addEventListener('click', function () {
    var s = window.speechSynthesis; if (s.speaking) { s.cancel(); sp.textContent = '▶'; return; }
    var u = new SpeechSynthesisUtterance(tx.textContent); u.lang = 'ja-JP'; u.rate = 1.6; u.onend = u.onerror = function () { sp.textContent = '▶'; };
    var v = s.getVoices().filter(function (x) { return /^ja/.test(x.lang); })[0]; if (v) u.voice = v;
    sp.textContent = '■'; s.speak(u); }); }
  // 畳んだ節: 開くたびに全部畳んだ形から始める（ユーザー指示 2026-11-21）。目次やリンクで飛んだ先だけ開く
  function openTo(id) { var t = id && document.getElementById(id); if (!t) return; var d = t.closest('details') || t.querySelector('details[data-fold]'); while (d) { d.open = true; d = d.parentElement && d.parentElement.closest('details'); } }
  openTo(location.hash.slice(1));
  // リンクは新しいタブで開く（ページ内の # と目次・ロゴは除く）
  [].forEach.call(document.querySelectorAll('a[href]'), function (a) {
    var h = a.getAttribute('href') || ''; if (h.charAt(0) === '#' || a.closest('.toc') || a.classList.contains('brand')) return;
    a.target = '_blank'; a.rel = 'noopener';
  });
  window.addEventListener('hashchange', function () { openTo(location.hash.slice(1)); });
  [].forEach.call(document.querySelectorAll('.procbox'), function (b) {
    var d = b.querySelector('.de-proc-now') || b.querySelector('.de-proc-wait');
    if (!d) return;
    var r = d.getBoundingClientRect(), o = b.getBoundingClientRect();
    b.scrollLeft += r.left + r.width / 2 - (o.left + o.width / 2);
  });
  // シーケンス図: 登場者の行を写して上に貼り付け、縦に送っても箱が見えるようにする（data-head ＝ 図の座標での行の下端）
  [].forEach.call(document.querySelectorAll('.procbox[data-head]'), function (b) {
    var svg = b.querySelector('svg'); if (!svg || !svg.viewBox || !svg.viewBox.baseVal) return;
    var vb = svg.viewBox.baseVal, h = Number(b.getAttribute('data-head')) - vb.y; if (!(h > 0)) return;
    var c = svg.cloneNode(true); c.setAttribute('viewBox', vb.x + ' ' + vb.y + ' ' + vb.width + ' ' + h);
    if (svg.getAttribute('height')) c.setAttribute('height', String(h)); c.setAttribute('aria-hidden', 'true'); c.removeAttribute('role');
    var d = document.createElement('div'); d.className = 'seqhead'; d.appendChild(c); b.insertBefore(d, svg);
  });
  function say(el, msg) { var s = el.querySelector('.said'); if (!s) { s = document.createElement('div'); s.className = 'said'; el.appendChild(s); } s.textContent = msg; }
  function out(el, text, name) {
    var copied = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; }) : Promise.resolve(false);
    copied.then(function (ok) {
      if (!ok) { var t = el.querySelector('textarea.copy'); if (!t) { t = document.createElement('textarea'); t.className = 'copy'; t.rows = 8; el.appendChild(t); } t.value = text; t.select(); }
      if (window.lifeReply) window.lifeReply.send(text, { kind: 'room', filename: name + '.md' }).then(function () { say(el, 'AI へ送った。'); }, function () { say(el, ok ? '送れなかった。コピーした文を AI に貼る。' : '下の文をコピーして AI に貼る。'); });
      else say(el, ok ? 'コピーした。AI に貼る。' : '下の文をコピーして AI に貼る。');
    });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-pick]'); if (!b) return;
    var row = b.closest('[data-turn]'); var note = row.querySelector('input').value.trim();
    var pick = b.getAttribute('data-pick');
    if (!pick && !note) { say(row, '返事を書くか、選択肢を押す。'); return; }
    out(row, '# ダッシュボードからの返事\n案件: ' + row.dataset.theme + '\n問い: ' + row.dataset.ask + '\n答え: ' + (pick || note) + (pick && note ? '\nひとこと: ' + note : '') + '\n', 'room_' + row.dataset.theme);
  });
  // 押したカードは、この端末に覚えておき、次の配信（ページの作り直し）までは「押した・反映待ち」として薄くする
  //   （配信は 1 時間おきなので、押した直後に開き直してもカードが残って見えるのを防ぐ。作り直した後はページの判定に任せる）
  var PKEY = 'room-pressed'; var pressed = {}; try { pressed = JSON.parse(localStorage.getItem(PKEY) || '{}'); } catch (e) {}
  function savePressed() { try { localStorage.setItem(PKEY, JSON.stringify(pressed)); } catch (e) {} }
  var built = typeof ROOM_BUILT === 'string' ? ROOM_BUILT : '';
  [].forEach.call(document.querySelectorAll('.built[data-built]'), function (el) {
    var age = (Date.now() - Date.parse(el.getAttribute('data-built'))) / 36e5;
    if (age > 2) { el.classList.add('old'); el.textContent += '　— ' + Math.floor(age) + ' 時間更新されていない（配信が止まっているかも。どのスレッドでも「更新して」と書けば数分で直る）'; }
  });
  // 開いたままの画面は古いまま（新しいカードが出ない）。画面に戻ったときと、開いている間は 1 分（ROOM_FRESH_MIN）ごとに、配信の時刻（隣の built.txt・数十バイト）を見て、新しい配信があれば読み直す。書きかけの欄があれば読み直さない
  function roomFresh() {
    if (document.visibilityState !== 'visible' || !built || !window.fetch) return;
    if ([].some.call(document.querySelectorAll('textarea, input[type="text"]'), function (t) { return t.value !== t.defaultValue; })) return; // 人が書き足した欄があるとき（初めから入っている値は数えない）
    fetch('built.txt?t=' + Date.now(), { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (t) {
      t = String(t).trim(); if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(t) && t > built) location.reload();
    }).catch(function () {});
  }
  setInterval(roomFresh, 1 * 60000);
  document.addEventListener('visibilitychange', roomFresh);
  window.addEventListener('pageshow', function (e) { if (e.persisted) roomFresh(); });
  Object.keys(pressed).forEach(function (id) {
    var p = pressed[id]; if (!p || !p.at || (built && built > p.at)) { delete pressed[id]; return; }
    [].forEach.call(document.querySelectorAll('[data-approval="' + id + '"]'), function (row) {
      row.dataset.sent = '1'; row.style.opacity = '0.45';
      [].forEach.call(row.querySelectorAll('[data-choose], [data-cond]'), function (x) { x.disabled = true; });
      say(row, '「' + p.chose + '」で押した。次の配信で下の「進行中」の行に移り、決まるまで工程を追える');
    });
  });
  savePressed();
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-choose]'); if (!b) return;
    var row = b.closest('[data-approval]'); if (row.dataset.sent) return;
    if (!b.dataset.armed) {
      [].forEach.call(row.querySelectorAll('[data-choose]'), function (x) { delete x.dataset.armed; x.classList.remove('armed'); });
      b.dataset.armed = '1'; b.classList.add('armed'); say(row, '「' + b.getAttribute('data-choose') + '」でよければ、もう一度押す。'); return;
    }
    if (!window.lifeReply) { say(row, 'ここからは送れない。スレッドで答える。'); return; }
    row.dataset.sent = '1'; say(row, '送っている…');
    window.lifeReply.send(JSON.stringify({ id: row.dataset.approval, chose: b.getAttribute('data-choose') }), { kind: row.dataset.approval, sheet: 'approvals', done: '記録した。数分でダッシュボードに反映される', fail: '記録できなかった' })
      .then(function () { [].forEach.call(row.querySelectorAll('[data-choose]'), function (x) { x.disabled = true; }); say(row, '「' + b.getAttribute('data-choose') + '」で記録した。数分で反映される。'); pressed[row.dataset.approval] = { at: new Date().toISOString(), chose: b.getAttribute('data-choose') }; savePressed(); },
        function () { delete row.dataset.sent; say(row, '記録できなかった。スレッドで答える。'); });
  });
  // 条件付き（2026-12-08 計画シート approval_cards_20261208）: 選択肢の下の「条件付き」→ 1 行の欄 → 条件を付けて送る（記録は { id, chose, note }）。担当へ答えと一緒に届き、マージ付きのカードでも自動マージしない
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-cond], .cond-send, .cond-cancel'); if (!b) return;
    var row = b.closest('[data-approval]'); if (!row || row.dataset.sent) return;
    var f = row.querySelector('.cond-form');
    if (b.hasAttribute('data-cond')) {
      if (!f) { f = document.createElement('div'); f.className = 'cond-form'; f.innerHTML = '<div class="cond-h"></div><input type="text" maxlength="200" placeholder="条件（例: テストを足してからマージ）"><div><button type="button" class="cond-send">条件付きで送る</button> <button type="button" class="cond-cancel">やめる</button></div>'; row.querySelector('.ans.opts').insertAdjacentElement('afterend', f); }
      f.dataset.chose = b.getAttribute('data-cond'); f.querySelector('.cond-h').textContent = '「' + f.dataset.chose + '」に条件を付ける'; f.hidden = false; f.querySelector('input').focus(); return;
    }
    if (b.classList.contains('cond-cancel')) { if (f) f.hidden = true; return; }
    var note = f && f.querySelector('input').value.trim(); if (!note) { say(row, '条件を書く。'); return; }
    if (!window.lifeReply) { say(row, 'ここからは送れない。スレッドで答える。'); return; }
    var chose = f.dataset.chose; row.dataset.sent = '1'; say(row, '送っている…');
    window.lifeReply.send(JSON.stringify({ id: row.dataset.approval, chose: chose, note: note }), { kind: row.dataset.approval, sheet: 'approvals', done: '記録した。数分でダッシュボードに反映される', fail: '記録できなかった' })
      .then(function () { [].forEach.call(row.querySelectorAll('[data-choose], [data-cond]'), function (x) { x.disabled = true; }); f.hidden = true; say(row, '「' + chose + '」（条件: ' + note + '）で記録した。数分で反映される。'); pressed[row.dataset.approval] = { at: new Date().toISOString(), chose: chose + '（条件: ' + note + '）' }; savePressed(); },
        function () { delete row.dataset.sent; say(row, '記録できなかった。スレッドで答える。'); });
  });
  // 質問する（2026-12-07 計画シート ar_explain_20261207）: 行の下に書く欄を開き、受け口へ送る → hub が担当の受け取り箱へ渡す → 担当スレッドがステータスの qa に答え、この行の下に出る
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.qa-ask, .qa-send, .qa-cancel, .qa-done'); if (!b) return;
    var box = b.closest('[data-q]'); if (!box) return;
    if (b.classList.contains('qa-done')) { // 回答済: 選択肢ではなく、担当へ「答えを確かめて反映して」を渡す
      var dbody = JSON.stringify({ key: box.dataset.q, ask: box.dataset.qAsk, question: 'スレッドで回答済', done: true, thread: box.dataset.qThread, owner: box.dataset.qOwner });
      if (!window.lifeReply) { say(box, 'ここからは送れない。担当スレッドを開いて「答えた」と書く。'); return; }
      b.disabled = true; say(box, '送っている…');
      window.lifeReply.send(dbody, { kind: box.dataset.q, sheet: 'questions', done: '回答済を送った', fail: '送れなかった' })
        .then(function () { b.textContent = '確認中'; var th = /^thread-/.test(box.dataset.q || ''); var d1 = !th && box.closest('.row') && box.closest('.row').querySelector('.sig .dot'); if (d1) d1.classList.add('on'); if (th) { var rw = box.closest('.row.turn'); if (rw) rw.style.opacity = '.55'; } say(box, th ? '送った。次の配信（数分〜1 時間）でこの行は「確認中」に畳まれ、件数から外れる。' : '送った。担当スレッドが答えを確かめて反映する（数分〜1 時間）。それまでカードは「確認中」で残る。'); },
          function () { b.disabled = false; say(box, '送れなかった。担当スレッドを開いて「答えた」と書く。'); });
      return;
    }
    var f = box.querySelector('.qa-form');
    if (b.classList.contains('qa-ask')) {
      if (!f) { f = document.createElement('div'); f.className = 'qa-form'; f.innerHTML = '<textarea rows="3" placeholder="分からないこと・聞きたいことを書く（例: これを選ぶと何が困る？）"></textarea><div><button type="button" class="qa-send">送る</button> <button type="button" class="qa-cancel">やめる</button></div>'; box.appendChild(f); }
      f.hidden = false; f.querySelector('textarea').focus(); return;
    }
    if (b.classList.contains('qa-cancel')) { if (f) f.hidden = true; return; }
    var t = f && f.querySelector('textarea').value.trim(); if (!t) { say(box, '聞きたいことを書く。'); return; }
    var body = JSON.stringify({ key: box.dataset.q, ask: box.dataset.qAsk, question: t, thread: box.dataset.qThread, owner: box.dataset.qOwner });
    if (!window.lifeReply) {
      var txt = '# ダッシュボードからの質問\n行: ' + box.dataset.qAsk + '\n質問: ' + t + '\n';
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function () { say(box, 'ここからは送れない。コピーしたので、担当スレッドを開いて貼る。'); });
      else say(box, 'ここからは送れない。担当スレッドを開いて書く。');
      return;
    }
    b.disabled = true; say(box, '送っている…');
    window.lifeReply.send(body, { kind: box.dataset.q, sheet: 'questions', done: '質問を送った', fail: '送れなかった' })
      .then(function () { f.hidden = true; f.querySelector('textarea').value = ''; b.disabled = false; say(box, '送った。担当スレッドへ届けている。答えはこの行の下に出る（数分〜1 時間）。'); },
        function () { b.disabled = false; say(box, '送れなかった。担当スレッドを開いて書く。'); });
  });
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-rating]'); if (!b) return;
    var row = b.closest('[data-rate]'); var good = b.getAttribute('data-rating') === 'good';
    out(row, '# レポートの評価\n案件: ' + row.dataset.theme + '\n評価: ' + (good ? '分かった' : '分かりにくい') + '\n記録: status.json の ratings に { "date", "rating": "' + (good ? 'good' : 'unclear') + '" } を 1 行足す\n', 'room_' + row.dataset.theme);
  });
  document.addEventListener('submit', function (e) {
    var f = e.target; if (!f.matches || !f.matches('[data-brief]')) return; e.preventDefault();
    var v = function (n) { return (f.elements[n] && f.elements[n].value) || ''; };
    var lines = function (n) { return v(n).split(/\n/).map(function (x) { return x.trim(); }).filter(Boolean); };
    var picked = function (n) { return Array.prototype.slice.call(f.querySelectorAll('input[name=' + n + ']:checked')).map(function (x) { return x.value; }); };
    var isNew = f.hasAttribute('data-new'); var theme = isNew ? v('theme').trim() : f.dataset.theme;
    var yaml = briefToYaml({ goal: v('goal'), out_of_scope: lines('out_of_scope'), good_answer: lines('good_answer'), approach: lines('approach'), wait_for_human: lines('wait_for_human'), keep_going: (function () { try { return v('keep_going') ? JSON.parse(v('keep_going')) : null; } catch (e) { return null; } })(),
      budget: { plans: v('plans'), rounds: v('rounds'), days: v('days') }, merge_without_asking: picked('merge_without_asking'), always_ask: picked('always_ask'),
      report: { entry: v('entry'), forms: picked('forms') }, project: v('project'), threads: v('threads').split(',').filter(Boolean), enabled: v('enabled') !== 'false' });
    out(f, '# ダッシュボードからの条件ファイル' + (isNew ? '（新しい案件）' : 'の変更') + '\n案件: ' + theme + '\n次の内容で brief.yaml を' + (isNew ? '作る' : '置き換える') + ' PR を出してください。マージは人がします。\n\n~~~yaml\n' + yaml + '~~~\n', 'room_' + (theme || 'new'));
  });
})();`;

// ---- 図（計画と今の位置・進め方）----
// 計画ファイルと状態ファイルから機械的に作る。出すのは図ツールで開ける graph JSON と、ページに埋める SVG（外の道具は要らない）
// 色は図エンジンの標準（白い箱）のまま。計画は工程線（ドットと線・§151）、進め方は箱。状態は 2 行目の字で示し、箱の図では見た目は 済み=薄く／今ここ=アクセント／人の番=太い枠／分岐=破線 だけ変える
const LOOK = { done: { opacity: 0.5 }, now: { accent: true }, you: { strokeWidth: 4 }, fork: { dash: '6 4' } };
const PROCESS = { algorithm: 'process', columns: 'all' };
export const PLAN_ARGS = ['--columns', 'all', '--font', '20', '--pad', '8']; // 1 枚で PC と携帯を済ませる（縮めずに横へ送る）
const WORD = { done: '完了', now: '進行中', you: '判断待ち', todo: '未着手' }; // 図の 2 行目は日本語で書く（英語だけの 2 行目は、図エンジンの日本語表示では出ない）
export const TITLE_MAX = 7; // 箱に大きい字で収まる長さ
const BOX = { w: 300, h: 110, dx: 320, dy: 160, x0: 10, y0: 10 };
const short = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const box = (id, label, sublabel, col, row, state) => ({ id, type: 'function', label, sublabel, x: BOX.x0 + col * BOX.dx, y: BOX.y0 + row * BOX.dy, w: BOX.w, h: BOX.h, ...(LOOK[state] ? { style: LOOK[state] } : {}), props: { state } });
const graphOf = (id, title, nodes, edges, layout) => ({
  meta: { id, title, projection: 'flat', theme: 'mono-light', grid: 10, size: { w: BOX.x0 * 2 + BOX.dx + BOX.w, h: Math.max(...nodes.map((n) => n.y + n.h)) + BOX.y0 } },
  layout: { node: { sub: 'below' }, ...layout }, // 状態の行を名前の下に大きく出す（図エンジン §150）
  layers: [{ id: 'base', label: 'System', z: 0 }], groups: [], nodes,
  edges: edges.map(([from, to, label], i) => ({ id: `e${i + 1}`, from, to, kind: 'orthogonal', ...(label ? { label } : {}) })),
});

// 問いの状態: 済み／人の番（人の返事がその依頼を止めている）／今ここ／これから
export function questionState(q, held) {
  if (q.status === 'done') return 'done';
  if (heldBy(q, held)) return 'you';
  return q.status === 'doing' && !((held || {})[q.id] || (q.request && (held || {})[q.request])) ? 'now' : 'todo';
}

// 計画と今の位置: 目的 → 問い・分岐（after の順に上から下へ。1 段に 2 つまで）
export function planGraph(theme, plan, held) {
  const qs = (isList(plan.questions) ? plan.questions : []).filter((q) => q.status !== 'dropped');
  const items = [
    ...qs.map((q) => ({ id: String(q.id), after: isList(q.after) ? q.after.map(String) : [], q })),
    ...(isList(plan.forks) ? plan.forks : []).map((f) => ({ id: String(f.id), after: [String(f.at)], f })),
  ];
  const by = new Map(items.map((x) => [x.id, x]));
  const depth = new Map();
  const depthOf = (x, seen) => {
    if (depth.has(x.id)) return depth.get(x.id);
    if (seen.has(x.id)) return 1; // 輪になっていたら、そこで止める
    seen.add(x.id);
    const d = 1 + Math.max(0, ...x.after.filter((a) => by.has(a)).map((a) => depthOf(by.get(a), seen)));
    depth.set(x.id, d);
    return d;
  };
  items.forEach((x) => depthOf(x, new Set()));
  const nodes = [box('goal', '目的', '', 0.5, 0, 'plain')];
  const edges = [];
  let row = 0;
  for (const d of [...new Set(items.map((x) => depth.get(x.id)))].sort((a, b) => a - b)) {
    const level = items.filter((x) => depth.get(x.id) === d);
    level.forEach((x, i) => {
      if (i % 2 === 0) row++;
      if (x.q) {
        const s = questionState(x.q, held);
        const stopped = s === 'todo' && x.q.status === 'doing';
        nodes.push(box(x.id, `${x.id} ${short(x.q.title || x.q.ask, TITLE_MAX)}`, stopped ? '止めている' : WORD[s], i % 2, row, s));
      } else {
        const f = x.f;
        const sub = f.human === '戻す' ? '戻す' : f.chose ? `${short(String(f.chose).split(/[:：]/)[0], 6)}で進行${f.undo_cost === '小' ? '・戻せる' : ''}` : '検討中';
        nodes.push(box(x.id, `${x.id} ${short(f.title || f.ask, TITLE_MAX)}`, sub, i % 2, row, 'fork'));
      }
      const from = x.after.filter((a) => by.has(a));
      (from.length ? from : ['goal']).forEach((a) => edges.push([a, x.id]));
    });
  }
  // 工程線（図エンジン §151）: ドットと線で 1 行に並べる。状態はドットの形で出るので、名前に印は付けない
  return graphOf(`AUTO-PLAN-${theme}`, `${theme} の計画と今の位置`, nodes, edges, PROCESS);
}

// 進め方と今の持ち場: 形は決まっていて、箱の 2 行目に今の数を出す
export function procGraph(theme, brief, plan, status, results, held) {
  const b = brief.budget || {};
  const qs = (isList(plan.questions) ? plan.questions : []).filter((q) => q.status !== 'dropped');
  const busy = (who) => qs.filter((q) => questionState(q, held) === 'now').flatMap((q) => q.next || []).filter((s) => String(s.who || '').includes(who)).length;
  const work = (n) => (n ? `作業中 ${n} 件` : '待ち');
  const count = (v) => (results || []).filter((r) => r.verdict === v).length;
  const wait = (status.waiting_human || []).length;
  const res = busy('研究'); const exp = busy('説明者');
  // 配置は入口の構成図（room/structure.json）と同じ: Observer（承認条件・ダッシュボード）／Fast loop／Slow loop
  const X = [40, 320, 620]; const Y = [120, 380, 580];
  const at = (id, label, sublabel, col, row, state) => ({ id, type: 'function', label, sublabel, x: X[col], y: Y[row], w: 220, h: 110, ...(LOOK[state] ? { style: LOOK[state] } : {}), props: { state } });
  const top = [{ id: 't', side: 'top', offset: 0.5 }];
  const nodes = [
    { ...at('brief', '承認条件', `${b.plans} 案・${b.rounds} 巡・${b.days} 日`, 0, 0, 'plain'), ports: top },
    at('dash', 'ダッシュボード', wait ? `判断待ち ${wait} 件` : '判断待ち なし', 1, 0, 'plain'),
    { ...at('you', '人', wait ? `返事待ち ${wait} 件` : '好きな時に読む', 2, 0, wait ? 'you' : 'plain'), ports: top },
    at('lead', '統括', `問い ${qs.filter((q) => q.status === 'done').length} / ${qs.length} 済み`, 0, 1, 'plain'),
    at('state', 'ステータス', `マージ ${(status.merges || []).length} 件`, 1, 1, 'plain'),
    at('rep', 'レポート', '説明ページ 1 枚', 2, 1, 'plain'),
    at('res', '研究', work(res), 0, 2, res ? 'now' : 'plain'),
    at('eval', 'Evaluator', `合格 ${count('pass')}・不合格 ${count('fail')}`, 1, 2, 'plain'),
    at('exp', '説明者', work(exp), 2, 2, exp ? 'now' : 'plain'),
  ];
  const edges = [['brief', 'lead', '読む'], ['lead', 'res', '依頼'], ['res', 'eval', '成果'], ['eval', 'state', '合否'], ['state', 'lead', '読む'], ['state', 'dash', '写す'], ['dash', 'you', '見る'], ['eval', 'exp', '合格'], ['exp', 'rep', '書く'], ['rep', 'you', '読む']]
    .map(([from, to, label], i) => ({ id: `e${i + 1}`, from, to, kind: 'orthogonal', label }));
  edges.push({ id: 'e11', from: 'you:t', to: 'brief:t', kind: 'orthogonal', label: '条件を直す', waypoints: [{ x: 730, y: 78 }, { x: 150, y: 78 }] });
  return {
    layout: { node: { sub: 'below' } },
    meta: { id: `AUTO-PROC-${theme}`, title: `${theme} の進め方と今の持ち場`, projection: 'flat', theme: 'mono-light', grid: 10, size: { w: 880, h: 730 } },
    layers: [{ id: 'base', label: 'System', z: 0 }],
    groups: [
      { id: 'desk', label: 'Observer', kind: 'container', x: 20, y: 10, w: 540, h: 240 },
      { id: 'fast', label: 'Fast loop', kind: 'container', x: 20, y: 320, w: 540, h: 390 },
      { id: 'slow', label: 'Slow loop', kind: 'container', x: 600, y: 10, w: 260, h: 700 },
    ],
    nodes, edges,
  };
}

// 図の絵は図エンジンの書き出し（bin/svg.mjs・ブラウザ不要）で作る。描き手は図エンジン 1 つだけ（自前では描かない）
// 探す順: room.json の engine → 開発元（tools/diagram_engine）→ 配った先（tools/tazuna/engine）→ 公開パッケージ（engine）
const ENGINES = ['../../../../tools/diagram_engine', '../../../../tools/tazuna/engine', '../../../engine'];
export function findEngine(extra) {
  for (const e of [extra, ...ENGINES.map((x) => join(HERE, x))]) {
    if (e && existsSync(join(e, 'bin/svg.mjs'))) return join(e, 'bin/svg.mjs');
  }
  return null;
}
const NO_ENGINE = '<div class="row none">図エンジンが見つからないので、絵は出せない。下のリンクから図のデータを開く。</div>';
export function graphSvg(g, engine = findEngine(), args = ['--font', '26']) {
  if (!engine) return NO_ENGINE;
  const tmp = mkdtempSync(join(tmpdir(), 'auto-svg-'));
  try {
    writeFileSync(join(tmp, 'g.json'), JSON.stringify(g));
    return execFileSync(process.execPath, [engine, join(tmp, 'g.json'), ...args], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
  } catch (e) {
    return `<div class="row none">図を描けなかった（${esc(String(e.message).split('\n')[0])}）。</div>`;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// 決まったこと: 人の決定（status.decisions）と、AI が自分で進んだ分岐（plan.forks の chose）。新しい順
export function decisionsOf(plan, status) {
  const own = (isList(status.decisions) ? status.decisions : []).map((x) => ({ date: String(x.date || ''), what: String(x.what || ''), by: x.by === 'AI' ? 'AI' : '人', undo: x.undo ? String(x.undo) : '', ...(x.basis ? { basis: String(x.basis) } : {}), ...(x.pr ? { pr: x.pr } : {}) }));
  const forks = (isList(plan.forks) ? plan.forks : []).filter((f) => f.chose && f.human !== '戻す').map((f) => ({
    date: String(f.date || ''), what: `分岐 ${f.id}: ${f.chose}`, by: f.human === '了承' ? '人' : 'AI',
    undo: f.human === '了承' ? '' : f.undo_cost === '小' ? '戻せる' : `戻す手間 ${f.undo_cost}`, ...(f.human === '了承' ? {} : { basis: 'decide-cost' }),
  }));
  return [...own, ...forks].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
}

// AI が任された範囲で自分でしたこと（2026-11-29 計画シート autonomy_log_20261129）: 案件ごとの判断（decisions の AI・分岐）と、案件のマージ（merges の AI）。新しい順
//   状態系のマージ（カード・ステータス・計画シートなど delegation の paths のあるもの）は 1 行ずつ並べず、回数だけ（delegationUse）
export function autonomyLog(data, today, days = 30) {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
  const out = [];
  for (const d of data || []) {
    for (const x of d.decisions || []) if (x.by === 'AI') out.push({ theme: d.theme, date: x.date, kind: '判断', what: x.what, basis: x.basis || '', pr: x.pr || 0, undo: x.undo || '' });
    for (const m of d.aiMerges || []) out.push({ theme: d.theme, date: m.date, kind: 'マージ', what: m.what, basis: m.basis || 'merge-case', pr: m.pr || 0, undo: '' });
  }
  return out.filter((x) => !x.date || x.date >= from).sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
}
// 常駐説明者の今（keep_going の案件ごと）: 最後に書いた時刻と中身・次に起きる予定・止まり（never＝一度も起きていない／stale＝研究のマージの後に書いていない）
export const EXPLAIN_WAKES = 3; // 説明者が書かずに案件が起きてよい回数（これを超えると「書いていない」）
export function explainerOf(d, now) {
  if (!d || !d.keepGoing) return null;
  const ex = d.explained || [];
  // 問いが全部済んだ案件（完了）は、説明者の止まりを数えない・次の起床も出さない（2026-11-29 統括: 完了した案件に説明者は立てない）
  if (d.total && d.done >= d.total) return { last: ex.length ? ex[ex.length - 1] : null, next: '', why: '問いが全部済んだ（完了）', never: false, stale: false, lastMerge: '', count: ex.length, finished: true }; const last = ex.length ? ex[ex.length - 1] : null;
  const w = wakePlan(d.keepGoing, d.wakes, now);
  // 書き直すきっかけ: 研究のマージ・AI が決めたこと（推進計画の範囲の内）。人が並行して読むので、途中でもこまめに書き直す（2026-11-30 ユーザー指示）
  const lastMerge = [...(d.aiMerges || []).map((m) => m.date), ...(d.decisions || []).filter((x) => x.by === 'AI').map((x) => x.date)].filter(Boolean).sort().pop() || '';
  const started = String(d.started || '');
  const never = !ex.length && !(d.wakes || []).length && started && started < String(now).slice(0, 10);
  // 起床が EXPLAIN_WAKES 回あったのに一度も書いていない（途中経過が人に届いていない）
  const quiet = last ? new Set((d.wakes || []).filter((x) => ms(x) > ms(last.at))).size : 0;
  const stale = !never && ((lastMerge && (!last || String(last.at).slice(0, 10) < lastMerge) && ms(now) - Date.parse(`${lastMerge}T23:59:59Z`) > 2 * wakeEveryMs(d.keepGoing)) || quiet >= EXPLAIN_WAKES);
  return { last, next: d.enabled !== false && w.book ? w.at : '', why: w.why, never, stale, quiet, lastMerge, count: ex.length };
}

// cfg（room.json）: title・board・file_base・pr_base・page_base・diagram_tool・reply_script・reports{案件: URL}・sections[{title, scan（最終版だけを載せる置き場所「フォルダ/*」）, links[{label, href, note, src（最終版のフォルダ）}]}]・explain_base（説明ページの URL の頭。explain.json の説明を Outputs に並べる）。全部省略できる
function roomParts(cfg, opt) {
  const c = cfg || {}; const o = opt || {};
  const fileHref = (p) => safeHref(c.file_base ? String(c.file_base) + p : (o.rel ? o.rel(p) : p));
  // カードの詳細: 1 行 1 段落、「- 」で始まる行は箇条書き
  const lines = (text) => { const out = []; let li = []; const fl = () => { if (li.length) { out.push(`<ul>${li.join('')}</ul>`); li = []; } }; for (const l of String(text).split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) { if (l.startsWith('- ')) { li.push(`<li>${prText(l.slice(2))}</li>`); continue; } fl(); out.push(`<p>${prText(l)}</p>`); } fl(); return out.join(''); };
  const link = (label, href) => `<a href="${esc(safeHref(href))}">${esc(label)}</a>`;
  // リンクの名前は「開くもの」で決める: スレッド（URL に thread=）なら「スレッドで答える」、ダッシュボード内の案件のページなら「案件のページを開く」
  const dest = (u) => (/[?&]thread=/.test(String(u)) ? { label: 'スレッドで答える', then: 'スレッドのカードで押す' } : /\/room\/[^/]+\/?$/.test(String(u)) ? { label: '案件のページを開く', then: '案件のページで確かめる' } : { label: '開く', then: '' });
  const prText = (t) => esc(t).replace(/#(\d+)/g, (m, n) => (c.pr_base ? `<a href="${esc(safeHref(String(c.pr_base) + n))}">#${n}</a>` : m));
  // 人の番: 返事待ち（どのスレッドのカードかへのリンク付き）と、案件全体を止めている理由
  const turns = (d, more) => { const it = caseItems(d); return [
    // ダッシュボードのカードと同じ見た目（問い → 選択肢の看板 → リンク）。選択肢はスレッドのカードへのリンク（押せばスレッドがすぐ起きる）
    ...it.waits.map((w) => { const rec = Number.isInteger(w.recommended) ? w.recommended : -1;
      // カードと同じ: 推奨は色を反転して「推奨」の印、then があれば「押すと何が起きるか」
      const inner = (x, i) => `<span class="lab">${esc(x)}</span>${i === rec ? '<span class="tag">推奨</span>' : ''}<span class="then">${prText((w.then || [])[i] || (c.board && w.link ? dest(w.link).then : ''))}</span>`;
      const pick = (x, i) => { const cls = `opt${i === rec ? ' rec' : ''}`; return !c.board ? `<button type="button" class="${cls}" data-pick="${esc(x)}">${inner(x, i)}</button>` : w.link && answerable(w) ? `<a class="${cls}" href="${esc(safeHref(w.link))}">${inner(x, i)}</a>` : `<div class="${cls}">${inner(x, i)}</div>`; };
      return `<div class="row turn" data-turn data-theme="${esc(d.theme)}" data-ask="${esc(w.ask)}"><div class="who">${esc([d.theme, w.request].filter(Boolean).join(' › '))}</div><div class="body"><div class="q">${prText(w.ask)}</div>
${(w.options || []).length ? `<div class="ans opts">${w.options.map(pick).join('')}${c.board && w.link && answerable(w) ? `<a class="opt other" href="${esc(safeHref(w.link))}"><span class="lab">その他</span><span class="then">選択肢以外は、${esc(dest(w.link).label)}</span></a>` : ''}</div>` : ''}${c.board || !(w.options || []).length ? '' : '<div class="ans"><input type="text" placeholder="その他・ひとこと" aria-label="返事"><button type="button" data-pick="">返事を送る</button></div>'}${w.request ? `<div class="meta">止めているのは依頼 ${esc(w.request)} だけ。ほかは進んでいる</div>` : ''}<div class="links">${w.link && !(c.board && (w.options || []).length) ? link(dest(w.link).label, w.link) : ''}${more || ''}</div></div></div>`; }),
    ...it.stops.map((s) => `<div class="row turn"><div class="who">${esc(d.theme)}</div><div class="body"><div class="q">止まっている: ${prText(s)}</div></div></div>`),
  ]; };
  // カードの無い人待ち（スレッドのステータスの waiting から。表示だけ）
  const threadWait = (w) => `<div class="row turn" data-thread-wait="${esc(w.code || w.role)}" data-ask="${esc(w.waiting)}"><div class="who">${esc([w.project, `${w.code ? `${w.code} ` : ''}${w.role}`].filter(Boolean).join(' › '))}</div><div class="body"><div class="q">スレッドの人待ち: ${prText(w.waiting)}</div><div class="meta">カードが無いので、スレッドのステータス（${esc(w.updated)} 更新）から出した</div><div class="ans opts">${w.url ? `<a class="opt" href="${esc(safeHref(w.url))}"><span class="lab">スレッドで答える</span><span class="then">選択肢はスレッドにある。押すとスレッドを開く</span></a>` : '<div class="opt"><span class="lab">スレッドで答える</span><span class="then">選択肢はスレッドにある（スレッドの URL が未登録）</span></div>'}</div></div></div>`;
  // 済み・古いカード（畳む。数に入れない）
  // 答え済みは答えてから 7 日で画面から外す（2026-12-06 計画シート card_status_20261206。ファイルはそのまま）
  const shown = (a) => { const at = String(o.answered?.cards?.[a.id] || (typeof o.answered?.inChat?.[a.id] === 'string' ? o.answered.inChat[a.id] : '') || a.since || '').slice(0, 10); return !o.today || !at || dayOf(o.today) - dayOf(at) <= ANSWERED_DAYS * 864e5; };
  const staleGroup = (all) => { const xs = (all || []).filter(shown); const hid = (all || []).length - xs.length; return xs.length || hid ? `<details class="more stale" data-fold="stale"><summary>答え済み・マージ済みのカード ${xs.length} 件${hid ? `（${ANSWERED_DAYS} 日より前の ${hid} 件は省略）` : ''}</summary>${xs.map((a) => approval(a).replace('<div class="body">', `<div class="body"><div class="meta">${esc(a.why)}・押さなくてよい（カードのファイルはそのまま）</div>`)).join('\n')}</details>` : ''; };
  // 承認待ち 1 件。ボタンは受け口と決める役（見回りの decide か手元のサーバー）がそろった場所（room.json の approve: true）でだけ出す
  const where = (a) => { const pr = (o.registry?.projects || []).find((x) => x.threads.some((t) => fromThread(a, t))); return [pr ? pr.name : '', a.from, a.case && a.case !== a.from ? a.case : '', a.request].filter(Boolean).join(' › '); };
  // カード 1 件: 問い → 選択肢ごとに「押すと何が起きるか」（推奨に印）→ 推奨の理由 → 詳細（畳む）→ 計画シート・PR・スレッド
  // 工程の丸（Action Required の待っているカードと、押した後の「進行中」の行で同じもの）
  const signalOf = (a) => cardSignal(a, o.answered, o._mergedSet || (o._mergedSet = new Set(mergedOf(o.data, o.merged).map(Number))));
  const sigOf = (a) => {
    let sg = signalOf(a);
    // 回答済を押した件は ① 答えた を塗る（2026-12-09 ユーザー「回答済ボタン押したら『答えた』は埋まるべき。スレッドで答えたってことだから」）。② 以降は担当が確かめてから
    { const cf = ((o.questions || {})[a.id] || {}).confirm; if (!sg.by && !(sg.steps || []).length && cf && cf.at) sg = { ...sg, confirm: cf.at }; }
    const tip = (l, at, k) => `${l}${k === 'skip' ? '・要らない' : at ? (at === '済み' ? '' : String(at).length <= 10 ? ` ${at}` : ` ${noticeAt(at)}`) : '・まだ'}`;
    const chip = sg.by === 'chat' ? '<span class="chat ok" title="スレッド（チャットのカード）で承認">チャット</span>' : '';
    return `<span class="sig" data-sig="${esc(sg.by || 'none')}">${cardTrack(sg, a.why).map(([l, at, k], i) => `<span class="dot${k ? ` ${k}` : at ? ' on' : ''}" title="${esc(tip(l, at, k))}">${i + 1}</span>`).join('')}${chip}</span>`;
  };
  // 押した後も「決まった」まで追える行（2026-12-07 ユーザー指摘: 押すとカードが消えて工程が追えない）。1 行に畳み、数には入れない
  //   data-approval ではなく data-progress（arMissing・E2E R7 の「答えたカードが残っている」に数えない）
  const progress = (a) => { const ch = ((o.answered || {}).chat || {})[a.id]; return `<div class="row turn prog" data-progress="${esc(a.id)}"><div class="who"><span class="ord prog-tag">進行中</span>${esc(where(a))}${sigOf(a)}</div><div class="body"><div class="q">${prText(a.ask)}${ch && typeof ch === 'string' ? `　<span class="meta">答え: ${esc(ch)}</span>` : a.chose ? `　<span class="meta">答え: ${esc(a.chose)}${a.note ? `（条件: ${esc(a.note)}）` : ''}</span>` : ''}</div></div></div>`; };
  // 進行中: 答え（ボタン・チャット）はあるが、工程のどれかがまだのカード（決まった後もスレッドが受けるまで追う）。答えてから ANSWERED_DAYS 日まで
  const inProgress = (a, now) => { const sg = signalOf(a); if (!sg.by) return false; const st = sg.steps || []; if ((st[st.length - 1] || [])[1] || st.every((x) => x[1])) return false; /* ⑤ 決まった で終わり（④ はそのとき済みとみなす） */ const at = [String((st[0] || [])[1] || ''), a.decided_at, a.since].map((x) => ms(String(x || ''))).find(Number.isFinite); const born = ms(String(a.since || '')); /* チャットで答えた日はステータスを書き直すたびに新しくなるので、カードを出した日からも PROGRESS_SINCE_DAYS 日で外す */ return Number.isFinite(at) && Number.isFinite(ms(now)) && ms(now) - at <= ANSWERED_DAYS * 864e5 && !(Number.isFinite(born) && ms(now) - born > PROGRESS_SINCE_DAYS * 864e5); };
  // 「詳しく」（押したときだけ開く）: brief があれば 現状・課題・対策と根拠 の 3 段（箇条書き）、diagram があれば基準図（変わる箱に色）、その下に detail。カードの大きさは変えない（2026-12-07 人の指示）
  const briefFig = (dg) => {
    if (!dg) return '';
    const it = ((o.diagrams || {}).items || []).find((x) => x.id === dg.base); if (!it) return '';
    const open = diagramUrl(it, c) ? `<div class="links">${link(`基準図「${it.title}」`, diagramUrl(it, c))}</div>` : '';
    let g = null; try { g = o.diagramGraph ? o.diagramGraph(it) : null; } catch { g = null; }
    if (!g || !isList(g.nodes) || !o.svg || !g.nodes.every((n) => Number.isFinite(n.x))) return open; // 大きな地図（構造図・コード図）は絵にせずリンクだけ
    const f = new Set(isList(dg.focus) ? dg.focus : []);
    const pic = baseFig(g, [...f]);
    const names = g.nodes.filter((n) => f.has(n.id)).map((n) => n.label);
    return `<div class="brief-fig">${o.svg(pic)}</div>${names.length ? `<div class="meta">変わる箱: ${esc(names.join('・'))}（橙の箱）</div>` : ''}${open}`;
  };
  const moreOf = (a) => {
    const b = a.brief ? [...BRIEF_KEYS, ['effect', '効果・影響']].map(([k, l]) => (isList(a.brief[k]) && a.brief[k].length ? `<div class="brief-h">${l}</div><ul>${a.brief[k].map((x) => `<li>${prText(x)}</li>`).join('')}</ul>` : '')).join('') : '';
    const fig = briefFig(a.diagram);
    return b || fig || a.detail ? `<details class="more det"><summary>詳しく</summary>${b}${fig}${a.detail ? lines(a.detail) : ''}</details>` : '';
  };
  // なぜ人に聞くか（カードの purpose。無ければ詳細の最初の行）
  const purposeOf = (a) => a.purpose || (String(a.detail || '').split(/\r?\n/).map((x) => x.trim().replace(/^- /, '')).find((x) => x) || '');
  // 行の下の「質問する」と「担当スレッド」、届いた質問と担当の答え（2026-12-07 計画シート ar_explain_20261207）
  const qbar = (q, owner, card = false) => {
    const x = (o.questions || {})[q.key] || { asks: [] };
    // 回答済（2026-12-08 ユーザー指示）: スレッドやチャットで答えたはずのカードを、選択肢を押さずに担当へ確かめさせる。どの選択肢にも数えない
    const conf = card && x.confirm ? `<div class="qa-q qa-confirm"><b>確認中</b> スレッドで回答済と押した${x.confirm.at ? ` <span class="meta">${esc(noticeAt(x.confirm.at))}</span>` : ''}。${card === 'thread' ? '担当が受け取って人待ちを消すと、この行は消える' : '担当が答えを確かめて反映するまで、このカードは残る'}</div>` : '';
    const items = x.asks.map((a) => `<div class="qa-q"><b>質問</b> ${esc(a.q)}${a.at ? ` <span class="meta">${esc(noticeAt(a.at))}</span>` : ''}</div>`).join('')
      + (x.answer ? `<div class="qa-a"><b>答え</b> ${prText(x.answer)}${x.by ? ` <span class="meta">（${esc(x.by)}）</span>` : ''}</div>` : x.asks.length ? '<div class="meta qa-wait">担当スレッドが答えるのを待っている（答えはここに出る）</div>' : '');
    return `<div class="qa" data-q="${esc(q.key)}" data-q-ask="${esc(q.ask || '')}" data-q-owner="${esc(owner || '')}" data-q-thread="${esc(q.url || '')}">${conf}${items}<div class="qa-btns">${q.url ? `<a class="qa-open" href="${esc(safeHref(q.url))}">担当スレッド</a>` : ''}<button type="button" class="qa-ask">質問する</button>${card ? `<button type="button" class="qa-done"${x.confirm ? ' disabled' : ''} title="スレッドやチャットで答えたとき。担当が答えを確かめて反映する（どの選択肢にもならない）">${x.confirm ? '確認中' : '回答済'}</button>` : ''}</div></div>`;
  };
  const approval = (a, no) => {
    const then = a.then || []; const rec = Number.isInteger(a.recommended) ? a.recommended : -1;
    // 選択肢 1 つ = 縦長のカード（看板）。カード全体がボタンで、中に名前と「押すと何が起きるか」
    const inner = (x, i) => `<span class="lab">${esc(x)}</span>${i === rec ? '<span class="tag">推奨</span>' : ''}<span class="then">${prText(then[i] || '')}${a.merge_on === x && a.pr ? `${then[i] ? '。' : ''}#${a.pr} をマージする` : ''}</span>`;
    // 選択肢の下に小さく「条件付き」（押すと 1 行の欄が開き、条件を書いて送る。2026-12-08 計画シート approval_cards_20261208）
    const opt = (x, i) => c.approve ? `<div class="optw"><button type="button" class="opt${i === rec ? ' rec' : ''}" data-choose="${esc(x)}">${inner(x, i)}</button><button type="button" class="cond" data-cond="${esc(x)}" title="条件を書いて「${esc(x)}」で答える">条件付き</button></div>` : `<div class="opt${i === rec ? ' rec' : ''}">${inner(x, i)}</div>`;
    // 選択肢は横に並べる（かんばん風）。最後の列は「その他」＝スレッドで答える
    const other = a.thread ? `<a class="opt other" href="${esc(safeHref(a.thread))}"><span class="lab">その他</span><span class="then">選択肢以外は、スレッドで答える</span></a>` : '';
    const opts = c.approve || then.some((x) => x) || rec >= 0 ? `<div class="ans opts">${a.options.map(opt).join('')}${other}</div>` : `<div class="meta">選択肢: ${esc(a.options.join(' ／ '))}</div>${a.thread ? `<div class="links">${link('スレッドで答える', a.thread)}</div>` : ''}`;
    const sigHtml = sigOf(a);
    return `<div class="row turn" data-approval="${esc(a.id)}" data-ask="${esc(a.ask)}"><div class="who">${no ? `<span class="ord">${String(no).padStart(2, '0')}</span>` : ''}${esc(where(a))}${sigHtml}</div><div class="body"><div class="q">${a.age >= STALE_DAYS ? `<b class="age">${esc(a.age)} 日待ち</b>　` : ''}${a.notice_until ? `<b>予告</b>（${esc(noticeAt(a.notice_until))} に進む・止めるなら押す）　` : ''}${prText(a.ask)}${a.pr && !String(a.ask).includes(`#${a.pr}`) ? `　${prText(`#${a.pr}`)}` : ''}</div>
${purposeOf(a) ? `<div class="why-ask">なぜ聞くか: ${prText(purposeOf(a))}</div>` : ''}${a.sheet ? `<div class="links sheet-link">${link('計画シートを開く', a.sheet)}</div>` : ''}${opts}${a.reason ? `<div class="why">推奨の理由: ${prText(a.reason)}</div>` : ''}${moreOf(a)}</div></div>`;
  };
  // 一覧に載っている件は、案件の「人の返事待ち」の行と二重に出さない
  //   Action Required に出すのはボタン（選択肢）の付いた行だけ。ボタンの無い人待ち・止まりは System Issues（nocard）へ（2026-12-06）
  const without = (d, ap) => ({ ...d, waiting: caseItems(d, [...(ap.waiting || []), ...(ap.decided || [])]).waits.filter((w) => (w.options || []).length), stops: [], errors: [] });
  const sel = (name, cur, xs) => `<select name="${name}">${[...new Set([...xs, cur])].filter((x) => x).sort((a, b) => a - b).map((x) => `<option${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>`;
  const checks = (name, cur, xs) => [...new Set([...(cur || []), ...xs])].map((x) => `<label class="ck"><input type="checkbox" name="${name}" value="${esc(x)}"${(cur || []).includes(x) ? ' checked' : ''}> <code>${esc(x)}</code></label>`).join('');
  const form = (theme, b, isNew) => `<details class="edit"><summary>${isNew ? '新しい案件の条件ファイルを作る' : '条件を直す'}</summary>
<form data-brief data-theme="${esc(theme)}"${isNew ? ' data-new' : ''}>
${isNew ? '<label>案件の名前（英数字と . _ -）<input type="text" name="theme" pattern="[A-Za-z0-9_.\\-]+" required></label>' : ''}
<label>目的 — 何が分かれば終わりか<textarea name="goal" rows="3">${esc(b.goal)}</textarea></label>
<label>やらないこと（1 行に 1 つ）<textarea name="out_of_scope" rows="3">${esc((b.out_of_scope || []).join('\n'))}</textarea></label>
<label>良い答えの条件（1 行に 1 つ）<textarea name="good_answer" rows="3">${esc((b.good_answer || []).join('\n'))}</textarea></label>
<label>進め方 — 人が大枠を決めるときだけ（1 行に 1 つ・自由に書く。空なら AI が決める）<textarea name="approach" rows="3">${esc((b.approach || []).join('\n'))}</textarea></label>
<label>大分岐 — 人が答えるまで止まる所（1 行に 1 つ。ほかは予告して進む）<textarea name="wait_for_human" rows="2">${esc((b.wait_for_human || []).join('\n'))}</textarea></label>${b.keep_going && typeof b.keep_going === 'object' ? `<input type="hidden" name="keep_going" value="${esc(JSON.stringify(b.keep_going))}">` : ''}
<div class="f">予算　案 ${sel('plans', (b.budget || {}).plans, [1, 2, 3, 5])}　巡 ${sel('rounds', (b.budget || {}).rounds, [1, 2, 3])}　日 ${sel('days', (b.budget || {}).days, [1, 2, 3, 5, 7, 14])}</div>
<div class="f">AI がマージしてよい場所<br>${checks('merge_without_asking', b.merge_without_asking, c.merge_choices || [])}</div>
<div class="f">必ず人に聞く場所<br>${checks('always_ask', b.always_ask, c.ask_choices || [])}</div>
<div class="f">レポートの形<br>${checks('forms', (b.report || {}).forms, FORMS)}</div>
<label>レポートの入口<input type="text" name="entry" value="${esc((b.report || {}).entry || '')}"></label>
<input type="hidden" name="project" value="${esc(b.project || '')}"><input type="hidden" name="threads" value="${esc((isList(b.threads) ? b.threads : []).join(','))}">
<div class="f"><label class="ck"><input type="radio" name="enabled" value="true"${b.enabled === false ? '' : ' checked'}> 動かす</label><label class="ck"><input type="radio" name="enabled" value="false"${b.enabled === false ? ' checked' : ''}> 止める</label></div>
<div><button type="submit">変更を送る</button><span class="meta">　押すと新しい条件ファイルの文がコピーされる。受け口がある場所では AI にも届く。</span></div>
</form></details>`;
  const decided = (xs) => xs.map((x) => `<div class="row dec"><span class="meta">${esc(x.date.slice(5).replace('-', '/'))}</span>　${x.theme ? `<b>${esc(x.theme)}</b>　` : ''}${prText(x.what)}<span class="meta">（${x.by === 'AI' ? 'AI' : '人'}${x.by === 'AI' ? `・${x.basis ? `決まり ${esc(x.basis)}` : x.date < BASIS_SINCE ? '決まり不明' : '決まりの書き忘れ'}` : ''}${x.undo ? `・${esc(x.undo)}` : ''}）</span></div>`).join('\n');
  // レポートの飛び先: room.json の reports[案件] → 入口が .md なら report_md（読める HTML を置く場所の頭）＋案件名/ → ファイルそのもの
  // 説明ページ（tazuna-explain）がある案件はそれがレポート。研究の md から作る /pub/research/<案件>/ と二重にしない（2026-12-04）
  const explainOf = (t) => { const x = ((o.explain || {}).packs || []).find((q) => q.id === t); return x ? (x.url || (c.explain_base ? `${String(c.explain_base).replace(/\/?$/, '/')}${t}/` : '')) : ''; };
  const report = (d) => (c.reports && c.reports[d.theme]) || explainOf(d.theme) || (d.report && /\.md$/i.test(d.report) && c.report_md ? safeHref(`${String(c.report_md).replace(/\/?$/, '/')}${d.theme}/`) : '') || (d.report ? fileHref(d.report) : '');
  const page = (v) => (o.template || '<!doctype html><html lang="ja" data-theme="light"><meta charset="utf-8"><title>{{TITLE}}</title>{{NAV}}{{TOC}}<h1>{{HEAD}}</h1>{{LEAD}}<p>{{STAMP}}</p>{{BODY}}<p>{{FOOT}}</p>')
    .replaceAll('{{TITLE}}', esc(v.title))
    .replaceAll('{{HOME}}', esc(v.home || 'index.html'))
    .replace('{{HEAD}}', esc(v.head || v.title))
    .replace('{{KICKER}}', esc(v.kicker || ''))
    .replace('{{LEAD}}', () => `${builtStamp(o.now || new Date().toISOString(), v.stampExtra || '')}${v.lead || ''}`)
    .replace('{{TOC}}', () => (v.toc || []).map(([id, label, n]) => `<a href="#${id}" title="${esc(label)}"><i class="tz-ic" data-ic="${esc(id)}"></i><span class="tz-t">${esc(label)}</span>${n ? `<span class="badge">${n}</span>` : ''}</a>`).join(''))
    .replace('/*{{TZ_SHELL_CSS}}*/', () => tzShell('shell.css'))
    .replace('{{TZ_FOLD}}', () => (TZ_UI ? '<button class="tz-fold-btn" type="button" aria-label="メニューを畳む・開く" title="メニューを畳む・開く"><i class="tz-ic" data-ic="pane"></i></button>' : ''))
    .replace('{{TZ_SHELL_JS}}', () => (TZ_UI ? `<script>\n${tzShell('shell.js')}\n</script>` : ''))
    .replace('{{NAV}}', () => v.nav || '')
    .replace('{{STAMP}}', '')
    .replace('{{FOOT}}', '')
    .replace('{{BODY}}', () => v.body)
    .replace('{{SCRIPT}}', () => `<script>\nvar ROOM_BUILT = ${JSON.stringify(String(o.now || new Date().toISOString()))};\n${briefToYaml.toString().replace(/^export /, '')}\n${ROOM_JS}\n</script>${v.tail || ''}`);
  // 節: 番号つきの小さい見出し（01 人の番）と、目次から飛ぶための id
  const sec = (id, no, title, inner) => `<section id="${id}"><h2><span class="no">${no}</span>${esc(title)}</h2>${inner}</section>`;
  const stat = (label, n, unit, cls) => `<div class="stat${cls ? ` ${cls}` : ''}"><div class="k">${esc(label)}</div><div class="v">${n}<small>${esc(unit)}</small></div></div>`;
  // 常駐説明者の 1 行（2026-11-29 計画シート autonomy_log_20261129）: 最後に書いた時刻と中身・次の起床・止まり
  const explainer = (d, now) => {
    const e = explainerOf(d, now || new Date().toISOString()); if (!e) return '';
    const rp = report(d);
    return `<div class="row exp${e.never || e.stale ? ' warn' : ''}"><b>${esc(d.theme)}</b>　${e.last ? `最後に書いた ${esc(noticeAt(e.last.at))}「${esc(short(e.last.what, 40))}」` : 'まだ書いていない'}　<span class="meta">${e.next ? `次に起きる ${esc(noticeAt(e.next))}` : esc(e.why)}・書いた ${e.count} 回</span>${e.never ? '　<b>常駐の約束なのに一度も起きていない</b>' : ''}${e.stale ? `　<b>${esc(e.lastMerge)} のマージの後に書いていない</b>` : ''}${rp ? `　${link('レポート', rp)}` : ''}</div>`;
  };
  return { c, o, fileHref, link, prText, explainer, turns, threadWait, staleGroup, shown, approval, progress, inProgress, without, form, decided, report, page, sec, stat, qbar };
}
const caseHref = (theme) => `${theme}/index.html`;

// 入口（1 列・上から読む順）: ①人の番（押す順に番号）→ ②案件（プロジェクト › スレッド › 案件）→ ③成果物 → ④働きぶり（3 役と承認条件）→ ⑤この仕組み（畳む）。決まったことは案件のページに出す
// 要約: 読み上げ・変化の知らせ・Claude チャットに渡す文。snapshot は前回との差を取るための形
// スレッドの状態の印（1 つだけ）: 承認待ち（この役のカードがある・一覧で人待ち）→ 対応中（一覧で動いている・今日ステータス更新）→ 待機中 → 完了。手がかりが無ければ空。画面と要約で同じものを使う
// 案件の人の番: 返事待ち（カードに載っている依頼は除く）と、止まっている理由
//   waiting: カードの一覧（待ち・決まったの両方を渡してよい）。案件の行は、同じ依頼（case＋request）か、行の card と同じ id のカードがあれば出さない（カード 1 枚にまとめる。2026-12-06）
// 同じ選択肢の組か（並びは問わない）。カードに request が無くても、同じ案件で同じ選択肢なら同じ問い（2026-12-06 案件の問いとカードが二重に出た）
const sameOpts = (x, y) => (x || []).length > 0 && (x || []).length === (y || []).length && [...x].map(String).sort().join('\n') === [...y].map(String).sort().join('\n');
// 案件の問いの答え先が使えるか: 案件のページ（/room/<案件>/）を指すリンクは、案件のページ自身へ戻るだけで答えられない（2026-12-06 ループの指摘）
export const answerable = (w) => !/\/room\/[^/]+\/?(?:[?#].*)?$/.test(String(w?.link || ''));
export function caseItems(d, waiting) {
  const ws = (d.waiting || []).filter((w) => !(waiting || []).some((a) => (a.case === d.theme && a.request && a.request === w.request) || (a.case === d.theme && sameOpts(a.options, w.options)) || (w.card && String(a.id) === String(w.card))));
  // 人が自分で止めた（enabled: false・凍結）案件は、返事待ちも止まり（予算超えなど）も人の番に出さない（Projects の案件の行で分かる）。読めない誤りだけは出す
  if (d.enabled === false) return { waits: [], stops: [...(d.errors || [])] };
  return { waits: ws, stops: [...(d.errors || []), ...(d.stops || []).filter((s) => !s.startsWith('人の返事待ち') && !s.startsWith('enabled が false'))] };
}
// 待っているカードがダッシュボードの Action Required の「開いた所」にボタン付きで出ているかを確かめる。出ていないカードの id を返す（0 件が正しい）
//   見るもの: 節 Action Required が開いている（open）・カードの行（data-approval）がその節の中にある・入っている組（プロジェクト）も開いている・Answered の束に入っていない
export function arMissing(html, active) {
  const h = String(html || ''); const a = h.indexOf('<section id="turn">'); const b = a < 0 ? -1 : h.indexOf('</section>', a);
  const sec = a < 0 || b < 0 ? '' : h.slice(a, b);
  const secOpen = /<details class="sec" data-fold="turn" open>/.test(sec);
  return (active || []).map((x) => String(x.id)).filter((id) => {
    const k = sec.indexOf(`data-approval="${id}"`); if (!secOpen || k < 0) return true;
    const head = sec.slice(0, k); const g = head.lastIndexOf('<details class="row proj prj"');
    if (g >= 0 && !/^<details[^>]* open>/.test(sec.slice(g, sec.indexOf('>', g) + 1))) return true; // 閉じた組の中
    return head.lastIndexOf('<details class="more stale"') > head.lastIndexOf('</details>'); // 済みの束の中
  });
}
// 人の番の数え方（画面・要約・秘書・スレッドの状態で同じ。2026-12-06 P4 の依頼「人が判断する件はカード 1 枚・押せるボタン付き」）:
//   active  : 待っているカード（ボタン付き）。Action Required に出す
//   cases   : カードの無い案件の人待ちのうち選択肢があるもの（選択肢の看板付き）。Action Required に出す
//   noButton: ボタンが作れない人待ち（選択肢の無い案件の人待ち・案件の止まり・カードの無いスレッドの人待ち）。System Issues（nocard）へ。カードの無いスレッドの人待ちは elsewhere にも入れて Action Required に出す（2026-12-22）
//   stale   : 答えた印のあるカードなど（Action Required の外の Answered に畳む）
// チャット・スレッドで人が答えたカードをステータスに書く（answer-put の中身）: answered・answers に足し、そのカードを名指しした waiting は空に
// いまの文（now）が「答え待ち」と言っていても、そのカード・PR はもう答え済み（answered）なら、読む人に古い待ちを伝えない
//   （2026-12-25 P0: P3-C30 の now「PR 9123 で人の答え待ち」が、答え・マージの後も台帳に載り、統括が 2 回「承認待ち」と人に伝えた）。
//   カードの id か、id の末尾の番号（…-merge-9123 → PR 9123）が文にあれば、「（答え済み: <答え>）」を足す
export function nowAnswered(t) {
  const now = String(t?.now || ''); if (!/(?:答え|判断|承認|返事|回答|マージ|カード)待ち/.test(now) || /答え済み/.test(now)) return now;
  const ans = t?.answers && typeof t.answers === 'object' && !Array.isArray(t.answers) ? t.answers : {};
  const hit = (Array.isArray(t?.answered) ? t.answered : []).map(String).filter((id) => { const n = (/-(\d{3,6})(?:-\d{1,2})?$/.exec(id) || [])[1]; const m = now.includes(id) ? now.indexOf(id) : n ? now.search(new RegExp(`#?${n}(?!\\d)`)) : -1; return m >= 0 && /(?:答え|判断|承認|返事|回答|マージ|カード)待ち/.test(now.slice(m, m + 30).split(/[。・；;]/)[0]); }); // 番号のすぐ後（同じ文の 30 字以内）に「答え待ち」などがあるときだけ
  if (!hit.length) return now;
  const a = ans[hit[hit.length - 1]]; return `${now}（答え済み${a ? `: ${String(a).slice(0, 20)}` : ''}）`;
}
export function answerApply(st, cardId, answer, today) {
  const o = { ...st }; const id = String(cardId);
  o.answered = [...new Set([...(isList(o.answered) ? o.answered : []), id])];
  o.answers = { ...(o.answers && typeof o.answers === 'object' && !isList(o.answers) ? o.answers : {}), [id]: String(answer).replace(/[\r\n]+/g, ' ').trim().slice(0, 200) };
  if (typeof o.waiting === 'string' && o.waiting.includes(id)) o.waiting = '';
  if (typeof o.now === 'string') { const f = nowAnswered(o); if (f.length <= 200) o.now = f; } // 書く版も正す（200 字を超えるなら読むときに足す）
  if (today) o.updated = today;
  return o;
}
// 「スレッドで待っている」行の鍵（質問・回答済の記録と同じ鍵）
export const threadQKey = (w) => `thread-${w.code || (/thread=([\w-]+)/.exec(String(w.url || '')) || [])[1] || 'x'}`.slice(0, 80);
export const CONFIRM_FOLD_H = 12;
export function humanTurns(o) {
  const ap = o.approvals || { waiting: [], decided: [] };
  const { active, stale } = foldApprovals(ap.waiting, o.today, mergedOf(o.data, o.merged), o.answered, Date.now(), o.openPrs?.allOpen);
  const all = [...(ap.waiting || []), ...(ap.decided || [])];
  const cases = []; const noButton = [];
  for (const d of o.data || []) {
    const it = caseItems(d, all);
    for (const w of it.waits) ((w.options || []).length && answerable(w) ? cases : noButton).push({ kind: 'case', theme: d.theme, d, w, text: w.ask });
    for (const x of it.stops) noButton.push({ kind: 'stop', theme: d.theme, d, text: `止まっている: ${x}` });
  }
  // elsewhere（2026-12-07 human_turn）: ダッシュボードにボタンは無いが、人にしか押せないもの。開く先のリンクを付けて Action Required に出す
  //   ・入力待ちのスレッド（判断カードか許可 Allow / Deny を待っている。一覧の写し live から）
  //   ・カードの無いマージ待ち PR（openPrs。hub 当番などが GitHub から読んだもの）
  const elsewhere = [];
  // empty（2026-12-08 人「対応待ちなのに開くと何もない」）: 一覧で入力待ちなのにカードも waiting も無いスレッドは、返事を問いの文で終えただけのことが多い。人には出さず System Issues（nocard）で統括に直させる
  // confirming（2026-12-09 ユーザー「こういうのにも回答済ボタンをだしてほしい」）: 「スレッドで待っている」行で人が「回答済」を押したら、CONFIRM_FOLD_H 時間は数に入れず「確認中」に畳む。
  //   担当が受け取って人待ちを消せば行ごと消える。時間が過ぎてもまだ待っていれば、押し間違いか届いていないので元の行に戻る
  const confirming = []; const nowMs = Date.parse(o.now || '') || Date.now();
  for (const w of threadWaits(o)) {
    const x = { kind: 'thread', w, text: w.waiting };
    if (w.empty) { noButton.push(x); continue; }
    // カード無しの人待ち（2026-12-22 人「なんでアクションリクワイアドに出ないんだっけ？ダッシュボードしか見ないから」）: waiting に書いた人待ちは、
    //   入力待ちの写しが無くても・リンクが無くても Action Required に出して数える（回答済・質問するで答えられる）。担当にカードを出させる System Issues（nocard）も残す
    if (!(w.blocked && (w.url || w.app))) { x.nocard = true; noButton.push(x); }
    const at = Date.parse((((o.questions || {})[threadQKey(w)] || {}).confirm || {}).at || '');
    (Number.isFinite(at) && at <= nowMs && nowMs - at < CONFIRM_FOLD_H * 36e5 ? confirming : elsewhere).push(x);
  }
  // explain: カードの無いマージ待ち PR は「説明待ち」。担当が説明つきのカードを出すまで追跡として出すが、件数には入れない（判断待ちだけ数える。2026-12-08 ユーザー指示）
  const explain = prsWithoutCard(o.openPrs, all).map((r) => ({ kind: 'pr', r, text: `PR #${r.number} の説明待ち（カードが無い）: ${r.title}` }));
  return { active, stale, cases, noButton, elsewhere, confirming, explain, n: active.length + cases.length + elsewhere.length };
}
// スレッドのステータス: 役割の名前か、ファイル名（code の小文字）で引く
const statusOf = (t, o) => (o.threads?.list || []).find((x) => statusOfThread(x, t));
const STATE_JA = { wait: '承認待ち', on: '対応中', sched: '定期待ち', idle: '待機中', end: '完了' };
export function threadState(t, o) {
  // 承認待ちは Action Required と同じ数え方だけで決める（この役のカード・この役が持つ案件のボタン付きの人待ち）。ボタンの無い人待ちは System Issues 側なので数えない
  const ht = o._ht || humanTurns(o); const act = ht.active;
  const cases = new Set(t.cases || []);
  const you = act.filter((a) => (fromThread(a, t) && !a.case) || (a.case && cases.has(a.case))).length
    + ht.cases.filter((x) => cases.has(x.theme)).length;
  const lv = (Object.entries(o.live?.threads || {}).find(([k]) => t.url && t.url.includes(k)) || [])[1];
  const st = statusOf(t, o);
  const age = st && o.today ? Math.round((Date.parse(o.today) - Date.parse(st.updated)) / 864e5) : null;
  const cls = you ? 'wait' : isScheduled(t, st) && lv !== 'working' && lv !== 'resolved' ? 'sched' : lv === 'blocked' || lv === 'review_ready' || lv === 'failed' ? 'idle' : lv === 'working' || (!lv && age !== null && age <= 0) ? 'on' : lv === 'resolved' ? 'end' : lv || age !== null ? 'idle' : '';
  return { cls, you, label: cls ? STATE_JA[cls] : '' };
}
export function roomSummary(o) {
  const today = o.today || '';
  const ht = humanTurns(o); const o2 = { ...o, _ht: ht };
  const st = (t) => threadState(t, o2).label;
  const { active, stale, n } = ht;
  const cs = ht.cases.map((x) => `${x.theme}: ${x.text}`);
  const snap = { date: today, approvals: active.map((a) => ({ id: a.id, ask: a.ask, rec: a.recommended >= 0 ? a.options[a.recommended] : '' })), threads: {} };
  const L = [`# ダッシュボードの要約（${today}）`, '', `## Action Required ${n ? `${n} 件` : 'なし'}`];
  if (n) L.push('答えるのはダッシュボードの Action Required のボタン 1 か所（チャットのカードで答えても届く）');
  active.forEach((a, i) => L.push(`${i + 1}. ${a.ask}${a.recommended >= 0 ? `（推奨: ${a.options[a.recommended]}）` : ''}${a.age >= STALE_DAYS ? `（${a.age} 日待ち）` : ''}`));
  cs.forEach((x, i) => L.push(`${active.length + i + 1}. ${x}`));
  (ht.elsewhere || []).forEach((x, i) => L.push(`${active.length + cs.length + i + 1}. ${x.w.label || x.w.role}: ${x.w.waiting}`));
  if (!n) L.push('いま、人の返事を待っているものは無い。');
  if ((ht.explain || []).length) L.push(`（説明待ちの PR ${ht.explain.length} 件は数に入れない。担当がカードを出すと上に入る: ${ht.explain.map((x) => `#${x.r.number}`).join('・')}）`);
  if (stale.length) L.push(`（答え済み・マージ済みのカード ${stale.length} 件は数に入れない）`);
  const lp = openLapses(o.lapses); const lpDone = (o.lapses || []).length - lp.length;
  if (lp.length) L.push('', `## System Issues ${lp.length} 件（AI 側の止まり。人の番ではない）`, ...lp.map((x) => `- ${x.label}（${x.who}）: ${x.what}`));
  if (lpDone) L.push('', `（System Issues の解決済み ${lpDone} 件は数に入れない）`);
  L.push('', '## プロジェクト');
  for (const pr of o.registry?.projects || []) {
    const rows = pr.threads.map((t) => { const x = st(t); snap.threads[t.code || t.role] = { role: t.role, state: x }; return [t, x]; });
    const ja = (t) => t.label || t.role; // 要約は読み物（秘書が声で読む）なので日本語の添えを使う
    const on = rows.filter(([, x]) => x === '対応中').map(([t]) => ja(t)); const wait = rows.filter(([, x]) => x === '承認待ち').map(([t]) => ja(t));
    L.push(`- ${pr.code ? `${pr.code} ` : ''}${pr.label || pr.name}: ${pr.threads.length} スレッド${on.length ? `、対応中 ${on.length}（${on.join('、')}）` : ''}${wait.length ? `、承認待ち ${wait.length}（${wait.join('、')}）` : ''}`);
  }
  return { text: `${L.join('\n')}\n`, snapshot: snap };
}
// 前回の snapshot との差を、人が読む短い行にする（無ければ空）
export function summaryDiff(prev, cur) {
  const out = []; const p = prev || { approvals: [], threads: {} };
  for (const a of cur.approvals) if (!p.approvals.some((x) => x.id === a.id)) out.push(`カードが増えた: ${a.ask}`);
  for (const a of p.approvals) if (!cur.approvals.some((x) => x.id === a.id)) out.push(`カードが片づいた: ${a.ask}`);
  for (const [k, t] of Object.entries(cur.threads)) { const b = p.threads?.[k]?.state; if (b !== undefined && b !== t.state) out.push(`${k} ${t.role}: ${b || '印なし'} → ${t.state || '印なし'}`); }
  return out;
}
// ---- 秘書向けの「仕組み」の 1 枚（2026-12-08 人の指示「秘書に tazuna の仕組みを理解させる。How It Works を読ませるでもいいが、トークン効率が悪い」）----
//   How It Works の元（concept.md・operations.json・図のデータ）から短い要約を作る。手で書く決まり（<dir>/secretary_primer.md）の「<!-- how-it-works -->」の行に差し込む。
//   2 行目の「版」は中身のハッシュ。写しの当番は版が変わったときだけ Drive の 1 枚を作り直す（秘書はふだん台帳だけを読み、仕組みを聞かれたときにこれを読む）
export const PRIMER_MARK = '<!-- how-it-works -->';
export function primerText(dir) {
  const readR = (n) => { try { return readFileSync(join(ROOM, n), 'utf8'); } catch { return ''; } };
  const cut = (t, n = 70) => { const x = String(t || '').split('。')[0].trim(); return [...x].length > n ? `${[...x].slice(0, n - 1).join('')}…` : x; };
  const G = [];
  const concept = readR('concept.md').split(/^---$/m)[0];
  const cl = concept.split('\n').filter((l) => l.startsWith('- ')).map((l) => `- ${cut(l.slice(2).replace(/^[^:：]{1,12}[:：]\s*/, (m) => m), 90)}`);
  if (cl.length) G.push('## しくみの要約（How It Works から自動で作る）', '', '### 目的と考え方', ...cl.slice(0, 7));
  const ops = loadOps(dir);
  if (ops.duties.length) G.push('', '### 決まった時刻に動く役', ...ops.duties.map((d) => `- ${d.role}（${d.project === '*' ? '各プロジェクト' : d.project}・${cronText(d.cron)}）: ${cut(d.what)}`));
  const nodesOf = (n) => { try { return JSON.parse(readR(n)); } catch { return null; } };
  const sc = nodesOf('screen.json');
  if (sc) { const top = sc.nodes.filter((n) => n.x < 400).sort((a, b) => a.y - b.y); G.push('', '### ダッシュボードの画面（上から順）', ...top.map((n) => `- ${n.label}: ${n.sublabel || ''}`)); }
  const op = nodesOf('operation.json');
  if (op) { const nm = Object.fromEntries(op.nodes.map((n) => [n.id, n.label])); const side = (x) => nm[String(x).split(':')[0]] || x; G.push('', '### 連絡と答えの流れ（だれからだれへ）', ...op.edges.filter((e) => e.label).map((e) => `- ${side(e.from)} → ${side(e.to)}: ${e.label}`)); }
  const dg = loadDiagrams(dir);
  if (dg.items.length) G.push('', '### 図（人が「図で見たい」と言ったら、ダッシュボードの How It Works の Base Diagrams を案内する）', ...dg.items.map((x) => `- ${x.title}（${x.class}）`));
  let hand = ''; try { hand = readFileSync(join(dir, 'secretary_primer.md'), 'utf8'); } catch { /* 手で書く決まりが無い環境は、要約だけ */ }
  const gen = G.join('\n');
  let body = hand ? (hand.includes(PRIMER_MARK) ? hand.replace(PRIMER_MARK, gen) : `${hand.trimEnd()}\n\n${gen}`) : `# tazuna の仕組み（秘書向け）\n\n${gen}`;
  body = body.trimEnd();
  const ver = createHash('sha256').update(body).digest('hex').slice(0, 8);
  const ls = body.split('\n');
  return { version: ver, text: `${ls[0]}\n版: ${ver}（しくみの要約は How It Works から自動。決まりの元: secretary_primer.md）\n${ls.slice(1).join('\n')}\n` };
}
// ---- 秘書への連絡（音声で聞く。secretary の説明文になる）----
// 決まり（人の指示 2026-11-22）: 先頭に「連絡:」の行（無ければ「連絡: なし」）。入れるのは 返事待ち（何を・いつまでに・推奨と理由）・前回から変わったこと・止まっていること/失敗。
//   件数は Action Required と同じ数え方（答え済み・マージ済み・試しのカードは数えない）。1 項目は短い文。PR 番号やファイル名は「詳しく」へ回す。
//   要約の下に「リサーチ」と「詳しく」。毎回まるごと書き直す（古い連絡を残さない）
const VOICE_MAX = 100; /* 70 字では問いの終わり（「…を採るか」）が切れた（2026-12-17） */
export function voiceText(s) {
  let t = String(s || '')
    .replace(/(?:(?:PR|pr)\s*#?|#)\d+\s*/g, '') // 「PR 7643」も消す（# の無い書き方が残った）。助詞は残す（「直し を入れるか」。消すと「直し 入れるか」と目的語が落ちた・2026-12-17）
    .replace(/(?<![\d/])[A-Za-z_.][\w.-]*\/[\w./-]+/g, '') // パスは英字で始まるものだけ（「12/17 の見直し」の日付まで消した・2026-12-17）
    .replace(/\b[\w-]+\.(?:json|md|html|ya?ml|mjs|js|py|sh|png|stl)\b/g, '')
    .replace(/[（(]\s*[）)]/g, '').replace(/\s+/g, ' ').trim().replace(/^(?:を|の|は|で|が)\s+/, ''); /* 頭に残った助詞だけ落とす */
  if (t.length > VOICE_MAX) t = `${t.slice(0, VOICE_MAX - 1)}…`;
  return t;
}
// 節約で止めたもの（2026-12-05 人の指示「節約で止めた見張りや定期実行は秘書向けの文書に書いて」）。
//   正本は <dir>/paused.json の items（name・why・since・resume）。止めた・間引いた PR で 1 件足し、再開したら消す。
//   自動ブレーキ（token_mode.json）は手で書かなくても自動で 1 件になる。ファイルが無ければ 0 件（別の PC・新しいリポジトリでもそのまま動く）
export function pausedOf(dir) {
  const out = [];
  let j = null; try { j = JSON.parse(readFileSync(join(dir, 'paused.json'), 'utf8')); } catch { /* 無い・読めない → 0 件 */ }
  for (const x of (j && Array.isArray(j.items) ? j.items : [])) if (x && x.name) out.push({ name: String(x.name), why: String(x.why || ''), since: String(x.since || ''), resume: String(x.resume || '') });
  let b = null; try { b = JSON.parse(readFileSync(join(dir, 'token_mode.json'), 'utf8')); } catch { /* ブレーキなし */ }
  const g = globalMode(dir); if (g === 'save') { const at = (readJsonFile(join(dir, 'token_modes.json')) || {}).modes?.all?.at; out.unshift({ name: '全体のトークン設定「つかうな」（hub 当番は 2 時間おき・全案件つかうな）', why: 'ダッシュボードの全体のボタン', since: String(at || ''), resume: 'ダッシュボードの全体のトークン設定で「ガンガン」か「だいじに」を押す' }); }
  if (b && b.on !== false && (b.mode || 'save') !== 'go') out.unshift({ name: `トークンのペース調整（全案件を「${STANCES[b.mode || 'save']?.name || 'つかうな'}」）`, why: b.reason || `週の見込み ${b.projected ?? '?'}%`, since: String(b.at || ''), resume: 'リセットの前後 1 時間で使い切る見込みに戻ると自動で解ける' });
  return out;
}
const mdOf = (iso) => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${Number(m[1])}/${Number(m[2])}` : ''; };
// 秘書の台帳はダッシュボードと同じ節・同じ件数・同じ順で作る（2026-12-08 計画シート secretary_tasks_20261208）。
//   tazuna の件の正本は hub の 1 つで、ダッシュボードも台帳もそれを映すだけ。「連絡:」は人に関係する変化だけ SEC_NOTES 行まで。
//   試しの連絡・済んだ返事・スレッドの状態の細かい動きは出さない。Answered は SEC_ANSWERED_D 日分だけ名前を並べる
export const SEC_NOTES = 5; export const SEC_ANSWERED_D = 3;
const secTrial = (t) => /E2E|e2e-|テスト|試し/.test(String(t || ''));
export function secretaryText(o, prev, research) {
  const ht = humanTurns(o); const { active, stale, n } = ht;
  const cs = ht.cases.map((x) => ({ theme: x.theme, text: x.text }));
  const lp = openLapses(o.lapses);
  const sum = roomSummary(o);
  const ps = o.paused || [];
  const sm0 = o.secMail || { sent: [], replies: [] };
  const sm = { sent: sm0.sent.filter((m) => !secTrial(m.title)), replies: sm0.replies.filter((m) => !secTrial(m.title)) };
  // Answered: ダッシュボードと同じ数え方（答えた日から ANSWERED_DAYS 日まで）。名前を並べるのは SEC_ANSWERED_D 日分
  const ansAt = (x) => String(o.answered?.cards?.[x.id] || (typeof o.answered?.inChat?.[x.id] === 'string' ? o.answered.inChat[x.id] : '') || x.since || '').slice(0, 10);
  const within = (x, d) => { const at = ansAt(x); return !o.today || !at || dayOf(o.today) - dayOf(at) <= d * 864e5; };
  const answered = stale.filter((x) => within(x, ANSWERED_DAYS));
  const answeredNew = answered.filter((x) => ansAt(x) && within(x, SEC_ANSWERED_D) && !/^test-/.test(String(x.id || '')) && !secTrial(x.ask)).sort((a, b) => (ansAt(a) < ansAt(b) ? 1 : ansAt(a) > ansAt(b) ? -1 : 0));
  const ideas = (o.ideas || []).filter((x) => x.status === 'new' || x.status === 'taken');
  const snap = { ...sum.snapshot, count: n, lapses: lp.length, paused: ps.map((x) => x.name), replies: sm.replies.map((m) => m.file || m.title) };
  const C = [];
  for (const a of active) {
    const rec = a.recommended >= 0 ? a.options[a.recommended] : '';
    C.push(`連絡: 返事待ち。${voiceText(a.ask)}${a.due ? `。${mdOf(a.due)} までに` : a.blocks ? '。急ぎ' : ''}${rec ? `。推奨は「${voiceText(rec)}」` : ''}${a.reason ? `、${voiceText(a.reason)}` : ''}`);
  }
  for (const x of cs) C.push(`連絡: 返事待ち。${x.theme}、${voiceText(x.text)}`);
  for (const x of ht.elsewhere || []) C.push(`連絡: 返事待ち。スレッド「${voiceText(x.w.label || x.w.role)}」が判断か許可を待っている。スレッドを開いて押す`);
  if (prev) {
    if (prev.count !== undefined && prev.count !== n) C.push(`連絡: 返事待ちが ${prev.count} 件から ${n} 件になった`);
    if (Array.isArray(prev.paused)) {
      for (const x of ps) if (!prev.paused.includes(x.name)) C.push(`連絡: 節約で止めた。${voiceText(x.name)}`);
      for (const k of prev.paused) if (!snap.paused.includes(k)) C.push(`連絡: 再開した。${voiceText(k)}`);
    }
    for (const l of summaryDiff(prev, snap).filter((x) => x.startsWith('カードが片づいた: ')).slice(0, 2)) C.push(`連絡: 片づいた。${voiceText(l.replace(/^カードが片づいた: /, ''))}`);
  }
  for (const m of sm.replies) if (!prev || !Array.isArray(prev.replies) || !prev.replies.includes(m.file || m.title)) C.push(`連絡: 秘書への返事。${voiceText(m.title)}`);
  if (lp.length && (!prev || prev.lapses !== lp.length)) C.push(`連絡: AI 側の止まりが ${lp.length} 件（人の番ではない。AI が直す）`);
  if (C.length > SEC_NOTES) { const cutL = C.slice(SEC_NOTES - 1); const w = cutL.filter((l) => l.startsWith('連絡: 返事待ち。')).length; const other = cutL.length - w; C.splice(SEC_NOTES - 1, C.length, `連絡: ほか${w ? `に返事待ち ${w} 件` : ''}${w && other ? '、' : ''}${other ? `知らせ ${other} 件` : ''}。要約に書いてある`); } // 返事待ちと知らせを分けて数える（「ほか 8 件」が Action Required の件数とずれた・2026-12-17）
  if (!C.length) C.push('連絡: なし');
  // 時刻は日本時間で書く（音声で聞く人の時計）
  const jst = Number.isFinite(ms(o.now)) ? new Date(ms(o.now) + 9 * HOUR) : null;
  const at = jst ? `${jst.getUTCMonth() + 1}/${jst.getUTCDate()} ${String(jst.getUTCHours()).padStart(2, '0')}:${String(jst.getUTCMinutes()).padStart(2, '0')} 日本時間` : mdOf(today);
  const asks = [...active.map((a) => a.ask), ...cs.map((x) => `${x.theme}: ${x.text}`), ...(ht.elsewhere || []).map((x) => `スレッド「${x.w.label || x.w.role}」が待っている${x.w.waiting ? `（${voiceText(x.w.waiting)}）` : ''}`)]; /* 何を押すかも言う（2026-12-17: 台帳だけ欠けていた） */
  const L = [...C, '', `# 要約（${at}。節の名前・件数・順はダッシュボードと同じ）`, '', `## Action Required ${n ? `${n} 件（人の番。答えるのはダッシュボードのボタン 1 か所）` : 'なし'}`];
  asks.forEach((x, i) => L.push(`${i + 1}. ${voiceText(x)}`));
  const pj = sum.text.split('\n## プロジェクト\n')[1];
  L.push('', '## Projects', pj ? pj.trim().replace(/、承認待ち \d+（[^）]*）/g, '') : 'まだ無い。'); // 件数は上の Action Required だけにそろえる
  L.push('', `## Answered ${answered.length ? `${answered.length} 件（うちこの ${SEC_ANSWERED_D} 日は ${answeredNew.length} 件）` : 'なし'}`);
  for (const x of answeredNew.slice(0, 5)) L.push(`- ${voiceText(x.ask)}`);
  L.push('', `## Idea ${ideas.length ? `${ideas.length} 件（まだ済んでいないもの）` : 'なし'}`);
  for (const x of ideas.slice(0, 5)) L.push(`- ${voiceText(x.title)}${x.status === 'taken' ? `（${x.taken_by || '担当'} が進めている）` : '（まだ手を付けていない）'}`);
  L.push('', `## System Issues ${lp.length ? `${lp.length} 件（AI 側の止まり。人の番ではない）` : 'なし'}`);
  if (lp.length) L.push(`- 例: ${voiceText(lp[0].label)}（${lp[0].who}）`);
  L.push('', `## 節約で止めているもの ${ps.length ? `${ps.length} 件` : 'なし'}`);
  for (const x of ps) L.push(`- ${x.name}: ${x.why}${x.since ? `。${mdOf(x.since) || x.since} から` : ''}${x.resume ? `。再開: ${x.resume}` : ''}`);
  L.push('', '---', '', String(research || '# リサーチ\n\nまだ無い。').trim());
  // 詳しく（more details）: 同じ節の順で、番号・ファイル名も含めて
  const D = ['', '---', '', '# 詳しく（more details 用）', '', `## Action Required ${n} 件`];
  for (const a of active) {
    D.push('', `### ${a.ask}`, `- 出したスレッド: ${a.from || '?'}（${a.since || ''}）${a.due ? `・期限 ${a.due}` : ''}${a.pr ? `・PR #${a.pr}` : ''}`);
    if (a.blocks) D.push(`- 止まっているもの: ${a.blocks}`);
    a.options.forEach((x, i) => D.push(`- 案 ${i + 1}${i === a.recommended ? '（推奨）' : ''}: ${x}${a.then[i] ? ` → ${a.then[i]}` : ''}`));
    if (a.reason) D.push(`- 推奨の理由: ${a.reason}`);
    if (a.brief) for (const [k, l] of BRIEF_KEYS) if (isList(a.brief[k]) && a.brief[k].length) D.push(`- ${l}: ${a.brief[k].join('／')}`);
    if (a.detail) D.push(a.detail);
    if (a.sheet) D.push(`- 計画シート: ${a.sheet}`);
  }
  for (const x of cs) D.push('', `### 案件 ${x.theme}`, `- ${x.text}`);
  D.push('', '## Projects（スレッドごとの今と次）');
  for (const t of o.threads?.list || []) {
    D.push('', `### ${t.id.toUpperCase()} ${t.role}（${t.updated} 更新）`, `- いま: ${t.now}`);
    if (t.next) D.push(`- 次: ${t.next}`);
    if (t.waiting) D.push(`- 人待ち: ${t.waiting}`);
  }
  if (answeredNew.length) D.push('', `## Answered（この ${SEC_ANSWERED_D} 日の ${answeredNew.length} 件）`, ...answeredNew.map((a) => `- ${a.ask}（${a.why}）`));
  if (ideas.length) D.push('', `## Idea ${ideas.length} 件`, ...ideas.map((x) => `- ${x.title}（${x.date}${x.to ? `・宛先 ${x.to}` : ''}${x.status === 'taken' ? `・${x.taken_by || '担当'} が進めている` : '・まだ手を付けていない'}）`));
  if (lp.length) D.push('', `## System Issues ${lp.length} 件`, ...lp.map((x) => `- ${x.label}（${x.who}）: ${x.what}`));
  if (sm.sent.length || sm.replies.length) {
    D.push('', '## 秘書の伝言の行方（3 日分）');
    for (const m of sm.sent) D.push(`- ${m.title} → ${m.to}: ${m.status === 'open' ? '届いた（まだ読まれていない）' : m.status === 'read' ? '読まれた（返事待ち）' : m.status === 'declined' ? '見送り' : '済み'}`);
    for (const m of sm.replies) D.push(`- 秘書への返事（${m.from || '?'}）: ${m.title}　${m.file}`);
  }
  // 通し試験（E2E）の R4: 試しの mail は読み上げから除く（secTrial）ので、番号だけを末尾に 1 行出す。出さないと R4（台帳に載る）が永久に通らない（2026-12-08）
  if ((o.e2eRuns || []).length) D.push('', `（通し試験の番号・読み上げない: ${o.e2eRuns.join('・')}）`);
  return { text: `${[...L, ...D].join('\n')}\n`, snapshot: snap };
}
// 説明ページ（tazuna-explain）の働きぶり: 説明の数・検査の合格・分かった率・分かりにくかった段・指摘
export function explainLine(log) {
  const packs = (log && log.packs) || []; const rs = (log && log.ratings) || [];
  if (!packs.length && !rs.length) return '説明ページはまだ無い（tazuna-explain）';
  const good = rs.filter((r) => r.rating === 'good').length; const by = {};
  for (const r of rs) if (r.rating === 'unclear' && r.stage) by[r.stage] = (by[r.stage] || 0) + 1;
  const names = { plan: '今どこ', map: '地図の位置', abstract: '中身', concrete: '具体', summary: 'まとめ' };
  const pens = rs.reduce((a, r) => a + (r.pens || 0), 0);
  return `説明ページ ${packs.length} 件（検査合格 ${packs.filter((p) => p.check && p.check.errors === 0).length}）　分かった ${good} / ${rs.length} 回${Object.keys(by).length ? `　分かりにくかった段: ${Object.entries(by).map(([k, v]) => `${names[k] || k} ${v}`).join('・')}` : ''}　指摘 ${pens} 件`;
}
// 最終更新の時刻（JST）。開いた端末の時計で STALE_BUILT_H 時間より古ければ赤くする（配信が止まっても人が気づける・2026-11-23 ユーザー指示）
export const STALE_BUILT_H = 2; // ROOM_JS の中の「age > 2」と同じ値にしておく
export const ROOM_FRESH_MIN = 1; // ROOM_JS の roomFresh の「1 * 60000」と同じ値にしておく（開いている画面が、新しい配信があるかを見る間隔の分）。見る先は room が書く built.txt
// extra: 最終更新の右に並べる小さな印（ダッシュボードの入口では今の全体のトークン設定。2026-12-08 ユーザー指示）
export function builtStamp(iso, extra = '') {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return '';
  const stamp = `<div class="built" data-built="${esc(new Date(t).toISOString())}">最終更新 ${esc(noticeAt(new Date(t).toISOString()))}${extra ? '<span class="jst">（日本時間）</span>' : '（日本時間）'}</div>`;
  return extra ? `<div class="builtrow">${stamp}${extra}</div>` : stamp;
}
// Action Required の「ボタンの無い人の作業」の行: 開く先（スレッド・PR）へのリンクだけ。押すのは開いた先（2026-12-07 human_turn）
// スレッドで待っている件の 1 行（2026-12-19 人「何が言いたいのか分からない・長い」）: 「何を押すか:」などの前置きを外し、40 字で切る（全文は title）
const shortWait = (t) => { const x = String(t || '').replace(/^\s*(何を押すか|押すもの|待っているもの)\s*[:：]\s*/, '').trim(); return [...x].length > 40 ? `${[...x].slice(0, 39).join('')}…` : x; };
function elsewhereRow(x, no, p) {
  const ord = no ? `<span class="ord">${String(no).padStart(2, '0')}</span>` : '';
  // カードの無い PR（2026-12-07 計画シート ar_explain_20261207）: 人は GitHub を読んでも分からないので、担当に説明つきのカードを出させる。出るまで「説明待ち」。GitHub は最後の手段として小さく
  if (x.kind === 'pr') { const ex = ((p.o.questions || {})[`pr-${x.r.number}`] || {}).explain;
    return `<div class="row turn track" data-elsewhere="pr-${esc(x.r.number)}"><div class="who"><span class="ord prog-tag" title="カードが出るまで追跡として出す。件数には入れない">説明待ち</span>${x.guess ? '<span class="guess" title="PR の説明に出したスレッドが無いので、変えたファイルから推定した">推定</span>' : ''}PR #${esc(x.r.number)}</div><div class="body"><div class="q">${esc(x.r.title)}</div><div class="meta">マージを待っている PR だが、何を決めればよいかのカードがまだ無い。${ex ? '担当に「何を・なぜ・押すとどうなる」を書いたカードを頼んだ。出たらこの行がカードに変わる' : '次の見回りで担当に説明つきのカードを頼む。出たらこの行がカードに変わる'}。急ぐなら下の「質問する」で聞ける。<a class="gh" href="${esc(safeHref(x.r.url))}">GitHub</a></div></div></div>`; }
  const w = x.w;
  if (x.confirming) return `<div class="row turn track" data-elsewhere="thread-confirming"><div class="who"><span class="ord prog-tag" title="回答済を押した。担当が受け取るまで追跡として出す。件数には入れない">確認中</span>${esc(w.code ? `${w.code} ` : '')}${esc(w.label || w.role)}</div><div class="body"><div class="q">${esc(w.waiting)}</div></div></div>`;
  if (x.nocard) return `<div class="row turn" data-elsewhere="thread-nocard"><div class="who">${ord}${esc(w.code ? `${w.code} ` : '')}${esc(w.label || w.role)}</div><div class="body"><div class="q"><b>人の返事待ち</b>　<span title="${esc(w.waiting)}">${esc(shortWait(w.waiting))}</span></div><div class="meta">選ぶボタンのカードがまだ無い。担当スレッドで答えて「回答済」を押すか、「質問する」で聞く（担当にカードも頼んである）${w.updated ? `・${esc(String(w.updated).slice(5, 16).replace('T', ' ').replace('-', '/'))} 時点` : ''}</div></div></div>`;
  if (w.app) return `<div class="row turn" data-elsewhere="thread-app"><div class="who">${ord}${esc(w.code ? `${w.code} ` : '')}${esc(w.label || w.role)}</div><div class="body"><div class="q"><b>アプリのセッションで待っている</b>　<span title="${esc(w.waiting)}">${esc(shortWait(w.waiting))}</span></div><div class="meta">Claude アプリでこのセッションを開いて押す${w.updated ? `・${esc(String(w.updated).slice(5, 16).replace('T', ' ').replace('-', '/'))} 時点` : ''}</div></div></div>`;
  return `<div class="row turn" data-elsewhere="thread"><div class="who">${ord}${esc(w.code ? `${w.code} ` : '')}${esc(w.label || w.role)}</div><div class="body"><div class="q"><b>スレッドで許可待ち</b>　<span title="${esc(w.waiting)}">${esc(shortWait(w.waiting))}</span></div><div class="meta">担当スレッドを開いて押す${w.updated ? `・${esc(String(w.updated).slice(5, 16).replace('T', ' ').replace('-', '/'))} 時点` : ''}</div></div></div>`;
}
export function renderRoom(data, cfg, opt0) {
  // 案件を条件ファイルの project:・threads: で Projects に載せた一覧を使う（何度かけても同じ）
  const opt = { ...(opt0 || {}), registry: withCases(opt0?.registry, data, opt0?.threads?.list), merged: mergedOf(data, opt0?.merged) };
  const p = roomParts(cfg, opt); const { c, o } = p;
  const ap = o.approvals || { waiting: [], decided: [], errors: [] };
  const ht = humanTurns({ ...o, data }); const { active, stale } = ht;
  // Action Required: プロジェクト › スレッドごとにまとめる（組の中は押す順のまま）。番号は画面に出る順
  //   出すのはボタン（選択肢）の付いた件だけ: 待っているカードと、カードの無い案件の人待ちのうち選択肢があるもの。ボタンの無い人待ちは System Issues（nocard）へ（2026-12-06）
  const reg = o.registry;
  const turns = [
    ...active.map((a) => ({ a, q: { key: a.id, url: a.thread, ask: a.ask }, place: placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case, id: a.id }, reg) })),
    ...(ht.elsewhere || []).map((x) => { const place = x.kind === 'thread' ? placeOf({ code: x.w.code, role: x.w.role, url: x.w.url, project: x.w.project }, reg) : x.kind === 'pr' ? prPlace(x.r, reg, c.pr_owners) : null; const y = { ...x, guess: !!(place && place.guess) };
      return { html: (no2) => elsewhereRow(y, no2, p), place, q: x.kind === 'pr' ? { key: `pr-${x.r.number}`, url: x.r.thread || '', ask: `PR #${x.r.number}: ${x.r.title}` } : { key: threadQKey(x.w), url: x.w.url, ask: x.w.waiting }, done: x.kind === 'thread' ? 'thread' : false }; }),
    ...ht.cases.map((x) => ({ q: { key: `case-${x.d.theme}`.slice(0, 80), url: x.w.link || '', ask: x.w.ask }, html: p.turns({ ...x.d, enabled: true, waiting: [x.w], errors: [], stops: [] }, x.d.graph ? p.link('案件のページを開く', caseHref(x.d.theme)) : '').join('\n'), place: placeOf({ case: x.d.theme, project: x.d.brief?.project === undefined ? '' : String(x.d.brief.project) }, reg) })),
  ];
  // 押した後の進行中（数に入れない・組の最後に 1 行ずつ）
  const progs = [...stale, ...(ap.decided || [])].filter((a) => p.inProgress(a, o.now || new Date().toISOString()));
  const nTurns = turns.length;
  turns.push(...progs.map((a) => ({ prog: a, q: { key: a.id, url: a.thread, ask: a.ask }, place: placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case, id: a.id }, reg) })));
  // 説明待ちの PR（数に入れない・番号なし・終わるまで追跡として出す。2026-12-08 ユーザー指示）
  turns.push(...(ht.explain || []).map((x) => { const place = prPlace(x.r, reg, c.pr_owners); const y = { ...x, guess: !!(place && place.guess) };
    return { track: true, html: () => elsewhereRow(y, 0, p), place, q: { key: `pr-${x.r.number}`, url: x.r.thread || '', ask: `PR #${x.r.number}: ${x.r.title}` } }; }));
  // 「回答済」を押した「スレッドで待っている」行（数に入れない・番号なし・確認中）
  turns.push(...(ht.confirming || []).map((x) => ({ track: true, html: () => elsewhereRow({ ...x, confirming: true }, 0, p), place: placeOf({ code: x.w.code, role: x.w.role, url: x.w.url, project: x.w.project }, reg), q: { key: threadQKey(x.w), url: x.w.url, ask: x.w.waiting }, done: 'thread' })));
  let no = 0;
  // プロジェクトごとに畳む（Projects と同じ形）。見出しの右に件数
  // hot=true（Action Required）: 件数のある組を開いておく。並びは registry の順（P0→P4）のまま（2026-12-06 ユーザー指示）
  const grouped = (items, one, key, all = false, hot = false) => { const gs = groupByPlace(items, reg, all); return gs.map((g, gi) => `<details class="row proj prj" id="${key}-${esc(g.code || gi)}" data-fold="${key}-${esc(g.code || g.name || gi)}"${hot && (g.count || g.prog) ? ' open' : ''}><summary><h3>${g.code ? `<span class="code">${esc(g.code)}</span>` : ''}${esc(g.name)}${labelTag((reg?.projects || []).find((x) => (x.code || x.id) === g.code))}</h3><span class="meta"><b class="cnt${g.count ? ' hot' : ''}">${g.count}</b> 件</span></summary>\n${g.count ? '' : '<div class="meta">人の番はありません</div>\n'}${g.threads.map((t) => `${t.key ? `<div class="grp-t">${t.code ? `<span class="code">${esc(t.code)}</span>` : ''}${esc(t.role || t.code)}<span class="meta">${t.items.filter((x) => !x.prog && !x.track).length} 件</span></div>\n` : ''}${t.items.map(one).join('\n')}`).join('\n')}</details>`).join('\n'); };
  // どの行にも「担当スレッド」「質問する」と、届いた質問・答え（行の本文の最後へ差し込む）
  const withQ = (html, x) => { if (!x.q || !QKEY.test(String(x.q.key || ''))) return html; const i = html.lastIndexOf('</div></div>'); return i < 0 ? html : `${html.slice(0, i)}${p.qbar(x.q, x.place ? x.place.tcode || x.place.pcode : '', x.a ? true : x.done || false)}${html.slice(i)}`; };
  const turnHtml = grouped(turns, (x) => withQ(x.prog ? p.progress(x.prog) : x.a ? p.approval(x.a, ++no) : typeof x.html === 'function' ? x.html(x.track ? 0 : ++no) : x.html, x), 'ar', true, true);
  // 止まり（AI 側）: 人の番ではないので数に入れない。あるときだけ節を出す
  //   いまも続いているものだけを数え、解決済み（中身は片付き、カードの印だけ遅れている等）は Action Required の済みのカードと同じく畳む
  const lapses = openLapses(o.lapses); const lapsesDone = (o.lapses || []).filter((x) => x.resolved);
  const lapseRow = (x) => `<div class="row lapse" data-lapse="${esc(x.kind)}"><div class="who">${x.resolved ? '<span class="meta">解決済み</span>　' : '<b>未解決</b>　'}${esc(x.label)}　<span class="meta">${esc(x.who)}</span></div><div class="body"><div class="q">${p.prText(x.what)}</div><div class="meta">${x.resolved ? `解決: ${esc(x.resolved)}` : `${x.since ? `${esc(x.since)} から続いている・` : ''}${esc(LAPSE_FIX[x.kind] || LAPSE_FIX.report)}`}</div></div></div>`;
  const lapseHtml = grouped(lapses.map((x) => ({ x, place: x.thread || x.project ? placeOf({ code: x.thread, project: x.project }, reg) : null })), ({ x }) => lapseRow(x), 'si')
    + (lapsesDone.length ? `<details class="more stale" data-fold="si-done"><summary>解決済み ${lapsesDone.length} 件</summary>${lapsesDone.map(lapseRow).join('')}</details>` : '');
  const sheetsOf = (key) => ((c.sheets || {})[key] || []).filter((x) => x && x.href);
  const sheetList = (key) => sheetBlock(sheetsOf(key), o.sheetStates, p.link);
  // 案件のリンクは行の右の列へ（レポート・計画・決定・計画シート）
  const caseLinks = (d) => { const rep = p.report(d); return `${rep ? p.link('レポート', rep) : ''}${d.graph ? `${p.link('計画', `${caseHref(d.theme)}#plan`)}${p.link('決定', `${caseHref(d.theme)}#decided`)}${sheetsOf(d.theme).length ? p.link('計画シート', `${caseHref(d.theme)}#sheets`) : ''}` : ''}`; };
  // 案件は別の箱にせず、説明の列に 1 行で出す（問いの番号は出さない）
  const caseLine = (d) => {
    const n = d.counts || {}; const now = (d.now || []).map((x) => x.replace(/^\S+\s+/, ''));
    const doing = now.length ? `いま「${esc(now.join('」「'))}」を調べている` : d.total && d.done === d.total ? '調べることは全部済み' : 'いま調べていることは無い';
    return `<div>研究 ${d.graph ? p.link(d.theme, caseHref(d.theme)) : esc(d.theme)}：${doing}<span class="meta">（調べること ${d.total || 0} 件中 ${n.done || 0} 件済み${d.updated ? `・${esc(d.updated)} 更新` : ''}）</span></div>`;
  };
  const byTheme = new Map(data.map((d) => [d.theme, d])); const placed = new Set();
  // スレッドに付かない案件の行（プロジェクトの直下・プロジェクト未設定）
  const caseRow = (d) => `<div class="th"><span class="c-id code"></span><div class="role c-ttl">${d.graph ? p.link(d.theme, caseHref(d.theme)) : esc(d.theme)}<span class="kind">案件</span></div><span class="c-st"></span><div class="tstat">${caseLine(d)}</div><div class="c-ln">${caseLinks(d)}</div></div>`;
  const threadRow = (t) => {
    const cs0 = t.cases.map((x) => byTheme.get(x)).filter(Boolean); const seen = cs0.filter((d) => placed.has(d.theme)); const cs = cs0.filter((d) => !placed.has(d.theme)); cs.forEach((d) => placed.add(d.theme));
    // 同じ案件を複数のスレッド（研究・採点・レポート）が受け持つときは、カードは最初の 1 回だけ。2 回目からは名前だけ
    const same = seen.map((d) => `<div>研究 ${d.graph ? p.link(d.theme, caseHref(d.theme)) : esc(d.theme)}<span class="meta">（上と同じ案件）</span></div>`).join('');
    const { cls: state, you } = threadState(t, o);
    const url = t.url || ([...ap.waiting, ...ap.decided].find((a) => fromThread(a, t) && a.thread) || {}).thread || '';
    const dec = ap.decided.filter((a) => fromThread(a, t) && !a.case).map((a) => ({ date: a.decided_at.slice(0, 10) || a.since, what: `${a.ask} → ${a.chose}${a.note ? `（条件: ${a.note}）` : ''}`, by: '人', undo: '' })).sort((a, b) => (a.date < b.date ? 1 : -1));
    const st = statusOf(t, o);
    const stat = st ? `<div class="tstat"><div><span class="meta">${esc(st.updated)}</span>　${esc(st.now)}</div>${st.waiting && !NO_WAIT.test(String(st.waiting).trim()) ? `<div class="warn">承認待ち: ${esc(st.waiting)}</div>` : ''}${st.next ? `<div class="meta">次: ${esc(st.next)}</div>` : ''}</div>` : '';
    // 状態の印（1 つだけ）: 承認待ち（この役のカードがある・一覧で人待ち）→ 対応中（一覧で動いている・今日ステータス更新）→ 待機中 → 完了。手がかりが無ければ出さない
    const mark = state ? `<span class="live ${state}">${{ wait: `承認待ち${you ? ` ${you}` : ''}`, on: '対応中', sched: `定期待ち${t.scheduled || st?.scheduled ? `（${t.scheduled || st.scheduled}）` : ''}`, idle: '待機中', end: '完了' }[state]}</span>` : '';
    return `<div class="th"><span class="c-id code">${esc(t.code || '')}</span><div class="role c-ttl">${url ? p.link(t.role, url) : esc(t.role)}${labelTag(t)}${t.kind === 'case' ? '<span class="kind">案件</span>' : ''}${(t.cases || []).filter((x) => byTheme.has(x)).slice(0, 1).map((x) => ` <a class="to-shelf" href="#out-${esc(x)}">成果 ▸</a>`).join('')}</div><span class="c-st">${mark}</span><div class="tstat">${cs.map(caseLine).join('')}${same}${stat ? stat.replace(/^<div class="tstat">|<\/div>$/g, '') : ''}${t.rules ? `<details class="more rules-t"><summary>承認条件${t.rules.enabled ? '' : '（止めている）'}　自動承認許容フォルダ ${t.rules.merge_without_asking.length} か所</summary><ul class="rules"><li><b>自動承認</b>　${t.rules.merge_without_asking.map(esc).join(' ／ ') || 'なし'}</li><li class="meta">それ以外はすべて承認要</li>${(o.reverts || {})[t.code] ? `<li class="warn">任せた後に戻された ${o.reverts[t.code]} 件（30 日）</li>` : ''}</ul></details>` : ''}</div><div class="c-ln">${cs.map(caseLinks).join('')}${sheetList(t.role)}</div>${dec.length ? `<details class="more"><summary>決まったこと ${dec.length} 件</summary>${p.decided(dec)}</details>` : ''}</div>`;
  };
  const isArchived = (t) => { const { cls } = threadState(t, o); if (cls === 'end') return true; if (!cls || cls === 'wait' || cls === 'on' || cls === 'sched') return false; const st = statusOf(t, o); const age = st && o.today ? (Date.parse(o.today) - Date.parse(st.updated)) / 864e5 : null; return age !== null && age >= 7; };
  const arCount = Object.fromEntries(groupByPlace(turns, reg, true).map((g) => [g.code || '', g.count]));
  const projects = (o.registry?.projects || []).map((pr) => {
    const direct = (pr.cases || []).map((x) => byTheme.get(x)).filter((d) => d && !placed.has(d.theme));
    direct.forEach((d) => placed.add(d.theme));
    // 古いスレッド（完了・7 日動きの無いもの。人待ち・対応中・定期待ちは除く）は「アーカイブ」に畳む（2026-12-19 計画シート outputs_shelf）
    const arch = pr.threads.filter(isArchived); const act = pr.threads.filter((t) => !isArchived(t));
    const inner = [...act.map(threadRow), ...direct.map(caseRow), ...(arch.length ? [`<details class="more archive" data-fold="arc-${esc(pr.id)}"><summary>アーカイブ ${arch.length} 件</summary>${arch.map(threadRow).join('\n')}</details>`] : [])].join('\n'); const you = /class="live wait"/.test(inner); const on = (inner.match(/class="live on"/g) || []).length;
    const arN = arCount[pr.code || ''] || 0; const ruled = pr.threads.filter((t) => t.rules && t.rules.enabled && t.rules.merge_without_asking.length).length;
    return `<details class="row proj prj" data-fold="p-${esc(pr.id)}"><summary><h3>${pr.code ? `<span class="code">${esc(pr.code)}</span>` : ''}${esc(pr.name)}${labelTag(pr)}</h3><span class="meta">${pr.threads.length ? `${act.length} スレッド${arch.length ? `（アーカイブ ${arch.length}）` : ""}` : direct.length ? `案件 ${direct.length}` : 'スレッドは未登録'}${pr.threads.length ? `<span class="live idle" title="自動承認許容フォルダのあるスレッド">自動承認 ${ruled}/${pr.threads.length}</span>` : ''}${arN ? `<a class="live wait" href="#ar-${esc(pr.code)}" title="Action Required のこのプロジェクトのカードへ">承認待ち ${arN}</a>` : you ? '<span class="live wait">承認待ちあり</span>' : ''}${on ? `<span class="live on">対応中 ${on}</span>` : ''}</span></summary><div class="pin">${inner}</div></details>`;
  });
  const loose = data.filter((d) => !placed.has(d.theme));
  const roleSet = new Set((o.registry?.projects || []).flatMap((pr) => pr.threads.map((t) => t.role)));
  const stray = ap.decided.filter((x) => !x.case && !roleSet.has(x.from)).map((x) => ({ date: x.decided_at.slice(0, 10) || x.since, what: `${x.ask} → ${x.chose}${x.note ? `（条件: ${x.note}）` : ''}`, by: '人', undo: '', theme: x.from })).sort((x, y) => (x.date < y.date ? 1 : -1));
  // project: の無い案件は 1 行にまとめ、条件ファイルに project: を足すよう添える
  const rows0 = [...projects, ...(loose.length ? [`<details class="row proj prj" data-fold="p-unset"><summary><h3>プロジェクト未設定</h3><span class="meta">案件 ${loose.length}</span></summary><div class="pin"><div class="meta">条件ファイル（brief.yaml）に <code>project: &lt;プロジェクトの code&gt;</code> と <code>threads: [&lt;スレッドの code&gt;]</code> を足すと、そのプロジェクトの下に出る</div>${loose.map(caseRow).join('\n')}</div></details>`] : [])];
  // プロジェクト間の連絡（hub/mail）は「決まったこと」の下に畳んで置く（2026-11-30 ユーザー指示）
  const mb = o.mail || { open: [], done: [] }; const nMail = mb.open.length + mb.done.length;
  const mailRow = nMail ? [`<div class="row"><details class="more" data-fold="mail"><summary>Project間連絡 ${nMail} 件${mb.open.length ? `（やりとり中 ${mb.open.length}・未読 ${mb.open.filter((r) => !byLedger(r) && (r.status || 'open') === 'open').length}）` : ''}${mb.open.filter((r) => mailStalled(r, mb.now)).length ? `　<b class="age">止まり ${mb.open.filter((r) => mailStalled(r, mb.now)).length}</b>` : ''}</summary>${mailHtml(mb, c.file_base ? (f) => p.fileHref(`${c.hub_path || 'tazuna/hub'}/${f}`) : null)}</details></div>`] : [];
  const rows = [...rows0, ...(stray.length ? [`<div class="row"><details class="more"><summary>決まったこと ${stray.length} 件（案件の外）</summary>${p.decided(stray)}</details></div>`] : []), ...mailRow];
  // concept.md: 「## 見出し」「- 項目」「文」を書いた順に出す。「---」より上はいつも見せ、下は畳む
  const md = (text) => {
    const out = []; let list = []; let tbl = [];
    // 表（| で始まる行が続く所）。2 行目の |---| は見出しの区切りとして読み飛ばす
    const cells = (l) => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim());
    const flushT = () => { if (!tbl.length) return; const [h, ...b] = tbl.filter((r) => !/^\|?[\s:|-]+\|?$/.test(r)); out.push(`<div class="tbl"><table><thead><tr>${cells(h).map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${b.map((r) => `<tr>${cells(r).map((x) => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); tbl = []; };
    const flush = () => { if (list.length) { out.push(`<ul>${list.join('')}</ul>`); list = []; } flushT(); };
    for (const l of text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
      if (l.startsWith('|')) { if (list.length) { out.push(`<ul>${list.join('')}</ul>`); list = []; } tbl.push(l); continue; }
      if (l.startsWith('- ')) { flushT(); list.push(`<li>${esc(l.slice(2))}</li>`); continue; }
      flush();
      out.push(l.startsWith('## ') ? `<div class="sec-title">${esc(l.slice(3))}</div>` : `<p>${esc(l)}</p>`);
    }
    flush();
    return out.join('');
  };
  const [lead, ...more] = String(o.concept || '').split(/^---\s*$/m);
  const rest = md(more.join('\n'));
  // 成果物: 道具ごとに主なもの 3 つまで。残り（4 つ目以降と more）は畳む
  const lk = (l) => `<div class="lk">${p.link(l.label, l.href)}${l.note ? `　<span class="meta">${esc(l.note)}</span>` : ''}</div>`;
  // 説明者レポート: explain.json（tazuna-explain の build --log）に載った説明ページを自動で並べる（新しい順）。URL は pack.url か explain_base＋id
  // 新しい順は updated（日時）で、無い古い行は date。行に「更新 N 回 · MM/DD HH:MM · 何を直したか」、24 時間以内は「新」（2026-12-09 P4 の依頼）
  const expAt = (x) => String(x.updated || x.date || '');
  const jst = (iso) => { const d = new Date(Date.parse(iso) + 9 * 3600e3); return Number.isNaN(d.getTime()) ? '' : `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  const fresh = (x) => x.updated && (o.now ? Date.parse(o.now) : Date.now()) - Date.parse(x.updated) < 24 * 3600e3;
  const exps = ((o.explain || {}).packs || []).filter((x) => x.url || c.explain_base).slice().sort((a, b) => expAt(b).localeCompare(expAt(a))).map((x) => ({ label: `${fresh(x) ? '新 ' : ''}${x.title || x.id}`, href: x.url || `${c.explain_base}${x.id}/`, note: x.updated ? [`更新 ${x.builds || 1} 回`, jst(x.updated), x.note || ''].filter(Boolean).join(' · ') : `${x.date || ''}${x.steps ? ` · ${x.steps} 段` : ''}` }));
  const secRow = (s) => { const all = s.links || []; const rest = [...all.slice(3), ...(s.more || [])]; return `<div class="row"><div class="sec-title">${esc(s.title)}</div>${all.slice(0, 3).map(lk).join('')}${rest.length ? `<details class="more"><summary>ほか ${rest.length} 件</summary>${rest.map(lk).join('')}</details>` : ''}</div>`; };
  // 知識マップなど place: idea の欄は Idea の KNOWLEDGE MAP へ（2026-12-19 計画シート outputs_shelf）
  const kmSecs = (c.sections || []).filter((s) => s.place === 'idea');
  // ほかのダッシュボード・サイトへの入口（place: links）は How It Works の下の Links へ（2026-12-25 人「全体は他と粒度が合わない」）
  const linkSecs = (c.sections || []).filter((s) => s.place === 'links');
  // place: shelf の欄と、shelf.fold_explain のときの説明者レポートは、棚と同じリンクなので「全体」に出さない（2026-12-24 P5 の依頼）
  const sections = [...(c.sections || []).filter((s) => s.place !== 'idea' && s.place !== 'shelf' && s.place !== 'links'), ...(exps.length && !(c.shelf && c.shelf.fold_explain) ? [{ title: '説明者レポート', links: exps }] : [])].map(secRow);
  // 成果の棚: 案件ごとに 1 行・①〜④の印（ある＝黒・まだ無い＝グレー・要らない＝点線）。並び替え（日付・P・名前）と検索は画面の中で
  const SLOT_JA = { report: '①常駐', code: '②コード', repo: '③リポ', docs: '④資料' }; const DOC_JA = { paper: '論文', tree: 'ツリー', storyboard: 'ストーリーボード', present: '発表' };
  const packOf = (t) => ((o.explain || {}).packs || []).find((q) => q.id === t);
  const shelfDate = (d) => { const x = packOf(d.theme); return String((x && (x.updated || x.date)) || d.updated || '').slice(0, 10); };
  const chip = (k, x, lab) => (x.state === 'have' && x.href ? `<span class="chip have">${p.link(lab, x.href)}</span>` : `<span class="chip ${x.state}" title="${x.state === 'na' ? 'この案件には要らない' : 'まだ無い'}">${esc(lab)}</span>`);
  const shelfRow = (d) => { const sh = shelfOf(d, (o.shelfFiles || {})[d.theme] || {}, c, p.report(d)); const P = String(d.brief?.project ?? ''); const T = String(((Array.isArray(d.brief?.threads) ? d.brief.threads : [])[0]) || ''); const ttl = (packOf(d.theme) || {}).title || ((c.shelf || {}).titles || {})[d.theme] || d.theme; const dt = shelfDate(d);
    return `<div class="row shelf" id="out-${esc(d.theme)}" data-name="${esc(`${T} ${d.theme} ${ttl}`.toLowerCase())}" data-p="${esc(P)}" data-date="${esc(dt)}"><div class="shelf-line"><div class="who">${T ? `<span class="code">${esc(T)}</span> ` : ''}<b>${d.graph ? p.link(d.theme, caseHref(d.theme)) : esc(d.theme)}</b>　${ttl !== d.theme ? esc(ttl) : ''}<span class="meta">　${esc(dt)}${P && !T ? `　<span class="ptag">${esc(P)}</span>` : ''}</span></div><div class="chips main">${SHELF_SLOTS.map((k) => (k === 'docs' && sh.docs.state === 'have' ? `<button type="button" class="chip have docs-tog" aria-expanded="false">${esc(SLOT_JA[k])} ▾</button>` : chip(k, sh[k], SLOT_JA[k]))).join('')}</div></div>${sh.docs.state === 'have' ? `<div class="chips docs" hidden><span class="meta">④</span>${SHELF_DOCS.map((k) => chip(k, sh.docs.parts[k], DOC_JA[k])).join('')}</div>` : ''}</div>`; };
  // 棚に無い入口（確認ビューなど）は shelf.links.<名> = [{ label, href }] で行の右に小さく足す（2026-12-24 P5 の依頼: 「全体」から重なる欄を外すため）
  const extraOf = (k) => { const ls = ((c.shelf || {}).links || {})[k]; return Array.isArray(ls) && ls.length ? ls.filter((l) => l && l.href).map((l) => `<span class="chip have">${p.link(String(l.label || '入口'), l.href)}</span>`).join('') : ''; };
  const withExtra = (k, html) => { const x = extraOf(k); return x ? html.replace('</div></div>', `${x}</div></div>`) : html; };
  // カード（2026-12-25 計画シート info_ripen）: 付録のあるカードを持つ行に「付録 N」（押すと付録の一覧）。カードの題・分野の語は検索に当たり、当たったカードが行の下に出る
  const cardIdx = cardsIndexOf(o.shelfCards || {}, c.explain_base || '').cases;
  const STATE_JA = { memo: 'メモ', old: '古い' };
  const withCards = (k, html) => { const cs = (cardIdx[k] || {}).cards || []; if (!cs.length) return html;
    const seen = new Set(); const appx = cs.flatMap((x) => x.appendix).filter((a) => !seen.has(a.href) && seen.add(a.href));
    const chipA = appx.length ? `<button type="button" class="chip have docs-tog" data-open="appx" aria-expanded="false">付録 ${appx.length} ▾</button>` : '';
    const panelA = appx.length ? `<div class="chips appx" hidden><span class="meta">付録</span>${appx.map((a) => `<span class="chip have">${p.link(a.label || '付録', a.href)}</span>`).join('')}</div>` : '';
    const hits = `<ul class="card-hits" hidden>${cs.map((x) => `<li data-t="${esc(`${x.title} ${x.topics.join(' ')} ${x.appendix.map((a) => a.label).join(' ')}`.toLowerCase())}" hidden>${p.link(x.title || x.id, x.href)}${STATE_JA[x.state] ? ` <span class="meta">${STATE_JA[x.state]}</span>` : ''}${x.topics.length ? ` <span class="meta">${esc(x.topics.join('・'))}</span>` : ''}</li>`).join('')}</ul>`;
    const i = html.indexOf('</div></div>'); const j = html.lastIndexOf('</div>');
    return html.slice(0, i) + chipA + html.slice(i, j) + panelA + hits + html.slice(j); };
  const caseRowsByKey = new Map(data.filter((d) => d.theme).map((d) => [d.theme, withCards(d.theme, withExtra(d.theme, shelfRow(d)))]));
  const caseRows = [...caseRowsByKey.values()];
  // 案件の外の成果も 1 件 1 行（「全体」に畳まない）。印は同じ①〜④、名前の横に「単体」
  const looseRow = (it) => { const sh = it.slots; return `<div class="row shelf" id="out-${esc(it.key)}" data-name="${esc(`${it.key} ${it.title}`.toLowerCase())}" data-p="${esc(it.p)}" data-date="${esc(it.date)}"><div class="shelf-line"><div class="who"><b>${esc(it.key)}</b>　${it.title ? esc(it.title) : ''}<span class="meta">　${esc(it.date)}　単体${it.p ? `　<span class="ptag">${esc(it.p)}</span>` : ''}</span></div><div class="chips main">${SHELF_SLOTS.map((k) => (k === 'docs' && sh.docs.state === 'have' ? `<button type="button" class="chip have docs-tog" aria-expanded="false">${esc(SLOT_JA[k])} ▾</button>` : chip(k, sh[k], SLOT_JA[k]))).join('')}</div></div>${sh.docs.state === 'have' ? `<div class="chips docs" hidden><span class="meta">④</span>${SHELF_DOCS.map((k) => chip(k, sh.docs.parts[k], DOC_JA[k])).join('')}</div>` : ''}</div>`; };
  const looseByKey = new Map((o.shelfLoose || []).filter((it) => !caseRowsByKey.has(it.key)).map((it) => [it.key, withCards(it.key, withExtra(it.key, looseRow(it)))]));
  const looseRows = [...looseByKey.values()];
  const shelfRows = [...caseRows, ...looseRows];
  // テーマでまとめる（2026-12-24 P5 の依頼・人がカード p5-outputs-group で選択）: shelf.groups = [{ title, rows: [名…] }]。
  //   1 テーマ 1 行の開閉で、中は今の行のまま。割り当ての無い行は単独で出す。検索は中の行にも当て、当たれば開く
  const rowByKey = new Map([...caseRowsByKey, ...looseByKey]); const used = new Set();
  const attr = (h, k) => { const m = new RegExp(`data-${k}="([^"]*)"`).exec(h); return m ? m[1] : ''; };
  // 最初に見えるのはグループの行だけ（2026-12-25 人「グループの階層と案件の階層が入り混じっている」）。分け方は 案件（テーマ）・日付（年月）・プロジェクト・名前（あかさたな）で切り替える。
  //   テーマの割り当ての無い行は 1 件だけのグループ。名前の読みは shelf.yomi.<名>（無ければ題）。グループの組み直しは画面の中で
  const yomi = (c.shelf || {}).yomi || {};
  const tag = (k, h, theme) => h.replace('<div class="row shelf" ', `<div class="row shelf" data-theme="${esc(theme)}" data-yomi="${esc(String(yomi[k] || attr(h, 'name').split(' ').slice(1).join(' ') || k))}" `);
  const groupOf = new Map(); for (const g of Array.isArray((c.shelf || {}).groups) ? c.shelf.groups : []) for (const k of (Array.isArray(g && g.rows) ? g.rows : [])) if (g.title && rowByKey.has(k) && !groupOf.has(k)) groupOf.set(k, String(g.title));
  const titleOfRow = (k, h) => { const m = /<b>(?:<a [^>]*>)?([^<]*)/.exec(h.slice(h.indexOf('class="who"'))); const t = /<\/b>　([^<]+)</.exec(h); return (t && t[1].trim()) || (m && m[1]) || k; };
  const tagged = [...rowByKey.entries()].map(([k, h]) => tag(k, h, groupOf.get(k) || titleOfRow(k, h)));
  // 何もしない画面（JS なし）でも案件の分け方で畳んで出す
  const byGrp = new Map(); for (const h of tagged) { const t = attr(h, 'theme'); if (!byGrp.has(t)) byGrp.set(t, []); byGrp.get(t).push(h); }
  const grpHtml = (t, hs) => { const dt = hs.map((h) => attr(h, 'date')).sort().pop() || ''; const ps = [...new Set(hs.map((h) => attr(h, 'p')).filter(Boolean))]; return `<details class="row shelf-group" data-key="${esc(t)}" data-date="${dt}"><summary><b>${esc(t)}</b><span class="meta">　${hs.length} 件　${esc(dt)}${ps.length ? `　<span class="ptag">${esc(ps.join('・'))}</span>` : ''}</span></summary><div class="grp-list">${hs.join('\n')}</div></details>`; };
  const groupRows = [...byGrp.entries()].sort((x, y) => (y[1].map((h) => attr(h, 'date')).sort().pop() || '').localeCompare(x[1].map((h) => attr(h, 'date')).sort().pop() || '')).map(([t, hs]) => grpHtml(t, hs));
  const topRows = groupRows;
  const shelfBar = shelfRows.length ? `<div class="row shelf-bar"><select id="shelf-sort" aria-label="分け方"><option value="case">案件ごと</option><option value="date">日付（年月）</option><option value="p">プロジェクト</option><option value="name">名前（あかさたな）</option></select><button type="button" class="shelf-find" aria-expanded="false">検索 ▸</button><input type="search" id="shelf-q" placeholder="名前・案件・P${Object.keys(cardIdx).length ? '・カードの題' : ''}" hidden></div>` : '';
  const shelfJs = shelfRows.length ? `<script>(function(){var K='tz-shelf-group',q=document.getElementById('shelf-q'),s=document.getElementById('shelf-sort'),fb=document.querySelector('.shelf-find');if(!q||!s)return;var box=document.getElementById('shelf-list');try{s.value=localStorage.getItem(K)||'case';if(!s.value)s.value='case';}catch(e){}
var rows=[].slice.call(box.querySelectorAll('.shelf'));var GY='あかさたなはまやらわ',GS=['ぁ','か','さ','た','な','は','ま','ゃ','ら','ゎ','ゟ'];
var gyo=function(y){var ch=(y||'').trim().charAt(0);var c=ch.charCodeAt(0);if(c>=0x30a1&&c<=0x30f6){ch=String.fromCharCode(c-0x60);c-=0x60;}if(c>=0x3041&&c<=0x3096){var i=0;for(var j=0;j<GS.length-1;j++){if(ch>=GS[j]&&ch<GS[j+1])i=j;}return {k:GY.charAt(i)+' 行',o:'0'+i};}if(/[a-z]/i.test(ch))return {k:ch.toUpperCase(),o:'1'+ch.toUpperCase()};return {k:'そのほか',o:'2'};};
var keyOf=function(r,v){var d=r.dataset;if(v==='date')return d.date?{k:d.date.slice(0,4)+'年'+Number(d.date.slice(5,7))+'月',o:'0'+(9999-Number(d.date.slice(0,4)))+(99-Number(d.date.slice(5,7)))}:{k:'日付なし',o:'9'};if(v==='p')return d.p?{k:d.p,o:'0'+('00'+d.p.replace(/\\D/g,'')).slice(-3)}:{k:'P なし',o:'9'};if(v==='name')return gyo(d.yomi);return {k:d.theme,o:''};};
var latest=function(rs){return rs.map(function(r){return r.dataset.date||'';}).sort().pop()||'';};
var hit=function(r,w){return (r.dataset.name+' '+(r.dataset.yomi||'')+' '+(r.dataset.theme||'').toLowerCase()+' '+(r.dataset.p||'').toLowerCase()).indexOf(w)>=0;};
var build=function(){var v=s.value,g={},order=[];rows.forEach(function(r){var x=keyOf(r,v);if(!g[x.k]){g[x.k]={o:x.o,rs:[]};order.push(x.k);}g[x.k].rs.push(r);});
order.forEach(function(k){g[k].rs.sort(v==='name'?function(a,b){return (a.dataset.yomi||'').localeCompare(b.dataset.yomi||'','ja');}:function(a,b){return (b.dataset.date||'').localeCompare(a.dataset.date||'');});});
order.sort(function(a,b){if(v==='case')return latest(g[b].rs).localeCompare(latest(g[a].rs));return g[a].o.localeCompare(g[b].o)||a.localeCompare(b,'ja');});
box.innerHTML='';order.forEach(function(k){var rs=g[k].rs,ps=[];rs.forEach(function(r){if(r.dataset.p&&ps.indexOf(r.dataset.p)<0)ps.push(r.dataset.p);});var d=document.createElement('details');d.className='row shelf-group';d.dataset.key=k;var sm=document.createElement('summary');var b=document.createElement('b');b.textContent=k;var m=document.createElement('span');m.className='meta';m.textContent='　'+rs.length+' 件'+(v==='date'?'':'　'+latest(rs))+(v!=='p'&&ps.length?'　'+ps.join('・'):'');sm.appendChild(b);sm.appendChild(m);d.appendChild(sm);var l=document.createElement('div');l.className='grp-list';rs.forEach(function(r){l.appendChild(r);});d.appendChild(l);box.appendChild(d);});filter();};
var filter=function(){var w=q.hidden?'':q.value.trim().toLowerCase();[].slice.call(box.children).forEach(function(d){var n=0,gh=w&&d.dataset.key.toLowerCase().indexOf(w)>=0;[].slice.call(d.querySelectorAll('.shelf')).forEach(function(r){var m=0,u=r.querySelector('.card-hits');if(u){[].slice.call(u.children).forEach(function(li){var s=w.length>=2&&li.dataset.t.indexOf(w)>=0;li.hidden=!s;if(s)m++;});u.hidden=!m;}var ok=!w||gh||m>0||hit(r,w);r.style.display=ok?'':'none';if(ok)n++;});d.style.display=!w||n?'':'none';if(w&&n&&!gh){if(!d.open){d.open=true;d.dataset.auto='1';}}else if(!w&&d.dataset.auto){d.open=false;delete d.dataset.auto;}});};
q.addEventListener('input',filter);s.addEventListener('change',function(){try{localStorage.setItem(K,s.value);}catch(e){}build();});
if(fb)fb.addEventListener('click',function(){q.hidden=!q.hidden;fb.setAttribute('aria-expanded',String(!q.hidden));fb.textContent=q.hidden?'検索 ▸':'検索 ▾';if(!q.hidden)q.focus();filter();});build();
document.addEventListener('click',function(ev){var t=ev.target&&ev.target.closest?ev.target.closest('button.docs-tog'):null;if(t){var d=t.closest('.shelf').querySelector('.chips.'+(t.dataset.open||'docs'));if(d){d.hidden=!d.hidden;t.setAttribute('aria-expanded',String(!d.hidden));t.textContent=t.textContent.replace(/[▾▴]$/,d.hidden?'▾':'▴');}return;}});
document.addEventListener('click',function(ev){var a=ev.target&&ev.target.closest?ev.target.closest('a.to-shelf'):null;if(!a)return;var r=document.getElementById(a.getAttribute('href').slice(1));if(!r)return;ev.preventDefault();q.value='';filter();for(var d=r.parentElement;d;d=d.parentElement){if(d.tagName==='DETAILS')d.open=true;}r.scrollIntoView({block:'center'});r.classList.add('flash');setTimeout(function(){r.classList.remove('flash');},1600);});})();</script>` : '';
  const allRow = sections.length ? `<details class="row proj prj" data-fold="out-all"><summary><h3>全体</h3><span class="meta">RA・道具・説明（案件の外）${sections.length} 欄</span></summary>${sections.join('\n')}</details>` : '';
  const outputsHtml = allRow + shelfBar + (shelfRows.length ? `<div id="shelf-list">${topRows.join('\n')}</div>${shelfJs}` : '');
  // 3 役と承認条件の働きぶり: 記録から数えた物差しと、改善案のカードの数（待ち・決まった）
  const tot = (k, f) => data.reduce((a, d) => a + ((d.roles && d.roles[k] && d.roles[k][f]) || 0), 0);
  // 改善案の数: 0 件なら出さない（2026-12-19 ROLES の整理）
  const imp = (k) => { const w = ap.waiting.filter((a) => a.role === k).length; const d = ap.decided.filter((a) => a.role === k).length; return w + d ? `<div class="meta">改善案 ${w} 件${w ? '（上の Action Required）' : ''} ・ 決まった改善 ${d} 件</div>` : ''; };
  const skill = (file, label) => (c.file_base && c.skill_dir ? p.link(label, `${c.skill_dir}/${file}`) : esc(label));
  // 役ごとに使うスキル: 名前だけを 1 行に並べ、押すと節ごとの要点 1 行。全文（file_base）と指摘（skills/<名前>.html）へのリンク
  const skillOf = (x) => `<details class="more skill"><summary>${x.packaged ? '📦 ' : ''}${esc(x.name)}<span class="meta">　${esc(cut(x.description.replace(/「.*$/, ''), 40))}</span></summary><ul class="rules">${x.sections.map((r) => `<li><b>${esc(r.head)}</b>${r.line ? `　${esc(r.line)}` : ''}</li>`).join('')}</ul><div class="links">${c.file_base ? p.link('全文', x.path) : ''}${o.skillPages ? ` ${p.link('指摘', `skills/${x.name}.html`)}${(x.pages || []).map((pg) => ` ${p.link(pg.label, skillPageHref(x, pg))}`).join('')}` : ''}</div></details>`;
  const sks = (k) => { const xs = (o.skills || []).filter((x) => x.roles.includes(k)); return xs.length ? `<details class="more skills"><summary>使うスキル ${xs.length} 個<span class="meta">　${esc(xs.map((x) => x.name).join('・'))}</span></summary>${xs.map(skillOf).join('')}</details>` : ''; };
  // 1 行目 = 何をするか、2 行目 = 数字（meta）、その下に畳んだもの（スキル・常駐説明者）
  const roleRow = (k, label, file, what, nums, extra = '') => `<div class="row role"><h4>${skill(file, label)}</h4><div>${what}</div>${nums ? `<div class="meta">${nums}</div>` : ''}${imp(k)}${sks(k)}${extra}</div>`;
  const keep = data.filter((d) => d.keepGoing);
  const roles = [
    `<div class="meta">役ごとに「何をするか・数字・決まりの正本（名前を押す）・使うスキル」。役は 2 種類: 研究の案件ごとに立つ役と、いつも回る運用の役</div>`,
    `<div class="sec-title">研究の案件の役（案件ごとに立つ）</div>`,
    roleRow('lead', 'case lead（案件の統括）', 'roles/coordinator.md', '計画を直し、分岐で「進む・2 案並行・人を待つ」を決める。決まりの内はマージする', `人に聞いた ${tot('lead', 'asked')} 回・人待ちの合計 ${tot('lead', 'waitDays')} 日・自分で進めたマージ ${tot('lead', 'auto')} 件`),
    ...((o.skills || []).some((x) => x.roles.includes('res')) ? [roleRow('res', 'researcher（研究）', 'roles/researcher.md', '問いを調べ、計算・試しで答えを出す', '')] : []),
    roleRow('eval', 'Evaluator（採点）', 'roles/evaluator.md', '答えと条件ファイルを採点し、足りなければ直しを頼む', `合格の後に人が直しを求めた ${tot('eval', 'missed')} 件・直して通った ${tot('eval', 'fixed')} / ${tot('eval', 'retried')} 依頼`),
    roleRow('exp', 'explainer（説明者）', 'roles/explainer.md', '案件ごとの説明ページ（レポート）を書いて育てる', `${tot('exp', 'total') ? `レポートが分かった ${tot('exp', 'good')} / ${tot('exp', 'total')} 回` : 'レポートの評価はまだ無い'}・${explainLine(o.explain)}`,
      keep.length ? `<details class="more"><summary>常駐説明者の動き ${keep.length} 案件</summary>${keep.map((d) => p.explainer(d, o.now)).join('')}</details>` : ''),
    // 運用の役（研究の案件の外で回る役）: 決まりの正本へのリンク。ほかの PC でも同じファイルを読む（2026-11-28）
    `<div class="sec-title">運用の役（いつも回る）</div>`,
    ...OPS_ROLES.map((r) => `<div class="row role"><h4>${r.files.map((f, i) => skill(f, i ? `（${f.split('/').pop()}）` : r.label)).join(' ')}</h4><div>${esc(r.what)}</div><div class="meta">読む場所: ${esc(r.where)}</div></div>`),
    ...((o.skills || []).some((x) => x.packaged) ? [`<p class="note">📦 = 配る束（書き出し表に載り、ほかの PC へ移る）のスキル ${(o.skills || []).filter((x) => x.packaged).length} 個。印の無いスキルはこのリポジトリだけで使う</p>`] : []),
  ].join('\n');
  // 承認条件の働きぶり: 役ではないので Delegated（Projects の中）に置く（2026-12-19 ROLES の整理）
  const briefRow = `<div class="row role"><h4>承認条件</h4><div>案件ごとの条件ファイル（中身は各案件のページの 00 Conditions）。Evaluator が問いが済むたびに採点した ${tot('brief', 'graded')} 回　直す案 ${tot('brief', 'props')} 件　統括の振り分けが合っていた ${tot('brief', 'leadOk')} / ${tot('brief', 'leadAll')} 件${tot('brief', 'todo') ? `　採点がまだ ${tot('brief', 'todo')} 件` : ''}<br>自動承認許容フォルダのあるスレッド ${(o.registry?.projects || []).flatMap((x) => x.threads).filter((t) => t.rules && t.rules.enabled && t.rules.merge_without_asking.length).length} / ${(o.registry?.projects || []).flatMap((x) => x.threads).length} スレッド　任せた後に戻された ${Object.values(o.reverts || {}).reduce((a, x) => a + x, 0)} 件（30 日）</div>${imp('brief')}</div>`;
  const blank = { goal: '', out_of_scope: [], good_answer: ['出典がある', '計算は再現できる'], budget: { plans: 3, rounds: 2, days: 3 }, merge_without_asking: [], always_ask: ['tools/**', '.github/**'], report: { entry: '', forms: ['doc'] }, enabled: true };
  // 入口の節は畳んで出す（開いた形は端末が覚える）。見出しの横に件数
  const fold = (id, no, title, inner, cnt = '', hot = false, open = false) => `<section id="${id}"><details class="sec" data-fold="${id}"${open ? ' open' : ''}><summary><h2><span class="no">${no}</span>${esc(title)}</h2>${cnt ? `<span class="cnt${hot ? ' hot' : ''}">${esc(cnt)}</span>` : ''}</summary>${inner}</details></section>`;
  const nProj = (o.registry?.projects || []).length;
  const dl = o.delegation || { items: [], errors: [], used: {} };
  const over = overAsks(data);
  const dlRow = (x) => `<div class="row dlg"><div class="who"><b>${esc(x.what)}</b>　<span class="meta">${esc(x.who)}・${esc(DELEGATION_KINDS[x.kind])}・${esc(x.since)} ${esc(x.by)}${x.until ? `・${esc(x.until)} まで` : ''}</span></div><div class="meta">確かめること: ${esc(x.check)}　止め方: ${esc(x.stop)}${(dl.used || {})[x.id] ? `　使った ${dl.used[x.id]} 回（30 日）` : ''}</div></div>`;
  // AI が任された範囲で自分でしたこと（2026-11-29 計画シート autonomy_log_20261129）: 判断と案件のマージは 1 行ずつ・状態系のマージは回数だけ。各行に「戻して」
  const alog = autonomyLog(data, o.today || String(o.now || new Date().toISOString()).slice(0, 10));
  const dlWhat = (id) => (dl.items.find((x) => x.id === id) || {}).what || '';
  const prA = (n) => (n ? (c.pr_base ? p.link(`#${n}`, `${c.pr_base}${n}`) : `#${n}`) : '');
  const logRow = (x) => `<div class="row dlg"><div class="who"><b>${esc(x.theme)}</b>　${p.prText(x.what)}</div><div class="meta">${esc(x.date.slice(5).replace('-', '/'))}・${esc(x.kind)}・${x.basis ? `決まり: ${esc(dlWhat(x.basis) ? short(dlWhat(x.basis), 30) : `${x.basis}（表に無い）`)}` : x.date < BASIS_SINCE ? '決まり不明（古い記録）' : '<b>決まりの書き忘れ</b>'}${x.undo ? `・${esc(x.undo)}` : ''}${x.pr ? `　${prA(x.pr)}` : ''}　<button type="button" class="undo" data-undo="${esc(JSON.stringify({ theme: x.theme, date: x.date, what: x.what, basis: x.basis, pr: x.pr }))}">戻して</button></div></div>`;
  const mech = dl.items.filter((x) => x.paths.length && (dl.used || {})[x.id]).map((x) => `${esc(short(x.what, 18))} ${dl.used[x.id]}`);
  const undoJs = `<div class="said" id="undo-said"></div><script>(function(){document.addEventListener('click',function(ev){var b=ev.target.closest&&ev.target.closest('button.undo');if(!b)return;var x;try{x=JSON.parse(b.getAttribute('data-undo'));}catch(e){return;}var text='# 戻して: '+x.theme+' / '+x.date+'\\n\\n- したこと: '+x.what+'\\n- 決まり: '+(x.basis||'不明')+'\\n'+(x.pr?'- PR: #'+x.pr+'\\n':'');var say=function(m){var s=document.getElementById('undo-said');if(s)s.textContent=m;};if(b.disabled)return;b.disabled=true;b.textContent='送っている';if(window.lifeReply){window.lifeReply.send(text,{kind:'undo',filename:'undo_'+x.theme+'.md'}).then(function(){b.disabled=true;b.textContent='送った';say('送った。hub 当番が案件の統括へ渡し、担当が戻して記録する。');},function(){b.disabled=false;b.textContent='戻して';say('送れなかった。統括チャットに貼る。');});}else if(navigator.clipboard){navigator.clipboard.writeText(text).then(function(){b.textContent='コピーした';say('コピーした。統括チャットに貼る。');});}});})();</script>`;
  const autoLog = `<div class="sec-title">AI が自分でしたこと（30 日）${alog.length} 件</div><div class="meta">任された範囲（下の表）で、人に聞かずに決めた・マージしたこと。違うと思ったら「戻して」。人の承認は要らない（後から確かめる）</div>${alog.slice(0, 20).map(logRow).join('')}${alog.length > 20 ? `<details class="more"><summary>ほか ${alog.length - 20} 件</summary>${alog.slice(20).map(logRow).join('')}</details>` : ''}${alog.length ? '' : '<div class="row none">まだ無い。</div>'}${mech.length ? `<div class="row"><div class="meta">状態系のマージ（回数だけ・30 日）: ${mech.join('・')}</div></div>` : ''}${undoJs}`;
  const delegated = dl.items.length ? `${briefRow}${autoLog}<div class="sec-title">任せたこと（正本は delegation.json）</div><div class="meta">人が AI に任せたこと。ここに無いことは任せていない（人に聞く）。足す・止めるは人。正本は delegation.json</div>${Object.keys(DELEGATION_KINDS).map((k) => { const xs = dl.items.filter((x) => x.kind === k); return xs.length ? `<div class="sec-title">${esc(DELEGATION_KINDS[k])} ${xs.length} 件</div>${xs.map(dlRow).join('')}` : ''; }).join('')}<div class="row"><div class="meta">任されていないこと（いつも人）: 条件ファイル・registry・CLAUDE.md・スキル・.github の変更／カードを「決まった」にする／世界への公開／外部への書き込み／予算を超えること／案件を始める・止める</div></div><div class="row"><b>聞きすぎ</b>　${over.length} 件<span class="meta">（範囲内なのに人に聞いた。条件の採点から数える。3 件で「任せる事柄を足すか」のカード）</span>${over.length ? `<ul class="rules">${over.map((x) => `<li>${esc(x.theme)}: ${esc(x.what)}</li>`).join('')}</ul>` : ''}</div>${dl.errors.length ? `<div class="row warn">${dl.errors.map(esc).join('<br>')}</div>` : ''}` : '';
  // IDEA: 人が思いついたことを送る入口と、置き場（ideas/）の一覧。送った文は受け口（review-replies の ideas/）へ届き、統括が見回りで置く
  const ideas = o.ideas || [];
  const ideaLabel = { new: '新しい', taken: '担当が作業中', done: '形になった', dropped: '見送り' };
  const ideaFrom = { secretary: '秘書' };
  const ideaRow = (x) => `<div class="row idea"><div class="who">${x.from ? `<span style="font-size:11px;border:1px solid currentColor;border-radius:4px;padding:0 5px;opacity:.7">${esc(ideaFrom[x.from] || x.from)}</span> ` : ''}<b>${esc(x.title)}</b>　<span class="meta">${esc(x.date)}・${esc(ideaLabel[x.status])}${x.taken_by ? `・${esc(x.taken_by)}` : x.to ? `・候補 ${esc(x.to)}` : ''}</span></div><div class="links">${x.png ? p.link('絵', `ideas/${x.name}/idea.png`) : x.svg ? p.link('絵', `ideas/${x.name}/idea.svg`) : ''}${x.clean ? ` ${p.link('清書', `ideas/${x.name}/clean.svg`)}` : ''}${x.json && c.diagram_tool ? ` ${p.link('図ツールで開く', String(c.diagram_tool).split('?')[0] + `?src=../../room/ideas/${encodeURIComponent(x.name)}/idea.json`)}` : ''}${x.json && c.diagram_tool ? ` ${p.link('続きを描く', String(c.diagram_tool).split('?')[0] + `?memo=1&src=../../room/ideas/${encodeURIComponent(x.name)}/idea.json#to=idea&re=${encodeURIComponent(x.name)}`)}` : ''}${x.link ? ` ${p.link('形になった先', x.link)}` : ''}${c.approve ? ` <button type="button" class="idea-del" data-idea-del="${esc(x.name)}" style="font-size:12px;padding:1px 8px;background:transparent;color:inherit;border:1px solid currentColor;border-radius:4px;opacity:.6;cursor:pointer">消す</button>` : ''}</div></div>`;
  const ideaOpen = ideas.filter((x) => x.status === 'new' || x.status === 'taken');
  const ideaDone = ideas.filter((x) => x.status === 'done' || x.status === 'dropped');
  const ideaForm = `<div class="row"><div class="meta">思いついたことを書いて送る。図で伝えたいときは「描いて送る」（左下の ✏ と同じ）で手描きして保存する。hub 当番（毎時）が拾い、統括が朝・夕に担当へ渡す。急ぐときは統括チャットに「IDEA を送った」と一言。済んだもの・見送ったものはアーカイブに残る</div>
<label>題<input type="text" id="idea-title" style="width:100%"></label><label>中身<textarea id="idea-text" rows="4" style="width:100%"></textarea></label>
<div class="links"><button type="button" id="idea-send">送る</button>${c.diagram_tool ? ` <button type="button" id="idea-draw">描いて送る</button>` : ''}</div><div class="said" id="idea-said"></div></div>${memoTag(c, { to: 'idea' })}
<script>(function(){var d=document.getElementById('idea-draw');if(d)d.addEventListener('click',function(){if(window.tzMemo)window.tzMemo.open();});})();</script>
<script>(function(){var K='tz-idea-gone';var load=function(){try{return JSON.parse(localStorage.getItem(K)||'[]');}catch(e){return [];}};var save=function(g){try{localStorage.setItem(K,JSON.stringify(g));}catch(e){}};
var hide=function(){var bs=[].slice.call(document.querySelectorAll('[data-idea-del]'));var live=bs.map(function(b){return b.getAttribute('data-idea-del');});var gone=load().filter(function(n){return live.indexOf(n)>=0;});save(gone);bs.forEach(function(b){if(gone.indexOf(b.getAttribute('data-idea-del'))>=0)b.closest('.row').style.display='none';});};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',hide);else hide();
document.addEventListener('click',function(ev){var b=ev.target&&ev.target.closest?ev.target.closest('[data-idea-del]'):null;if(!b||b.disabled)return;var n=b.getAttribute('data-idea-del');if(!window.lifeReply){b.textContent='ここからは消せない';return;}
if(b.getAttribute('data-sure')!=='1'){b.setAttribute('data-sure','1');b.textContent='本当に消す';setTimeout(function(){if(!b.disabled){b.removeAttribute('data-sure');b.textContent='消す';}},4000);return;}
b.disabled=true;b.textContent='消しています…';var id='idea_'+new Date().toISOString().replace(/[-:]/g,'').slice(0,15);
window.lifeReply.send('# IDEA を消す\\n\\n消す: '+n+'\\n',{kind:'idea',sheet:'ideas',filename:id+'.md',done:'消しました（置き場からは 2 時間以内に消えます）',fail:'消せませんでした'}).then(function(){var g=load();g.push(n);save(g);b.closest('.row').style.display='none';},function(){b.disabled=false;b.removeAttribute('data-sure');b.textContent='消す';});});})();</script>
<script>(function(){var b=document.getElementById('idea-send');if(!b)return;b.addEventListener('click',function(){var h=document.getElementById('idea-title').value.trim();var t=document.getElementById('idea-text').value.trim();if(!h&&!t)return;var d=new Date();var id='idea_'+d.toISOString().replace(/[-:]/g,'').slice(0,15);var text='# IDEA: '+(h||'（題なし）')+'\\n\\n'+t+'\\n';var say=function(m){document.getElementById('idea-said').textContent=m;};if(window.lifeReply){window.lifeReply.send(text,{kind:'idea',sheet:'ideas',filename:id+'.md'}).then(function(){say('送った。統括の見回りで拾われる。');},function(){say('送れなかった。統括チャットに貼る。');});}else if(navigator.clipboard){navigator.clipboard.writeText(text).then(function(){say('コピーした。統括チャットに貼る。');});}});})();</script>
`;
  // Idea の中はメニュー（2026-12-19 計画シート outputs_shelf）: KNOWLEDGE MAP と IDEA。IDEA は 新規・溜めている・アーカイブ。押すまで中身は出さない
  const tab = (grp, k, lab) => `<button type="button" class="tab" data-tab="${grp}" data-k="${k}">${esc(lab)}</button>`;
  const pane = (grp, k, html) => `<div class="pane" data-pane="${grp}" data-k="${k}" hidden>${html}</div>`;
  const ideaInner = `<div class="tabs sub">${tab('idea', 'new', '新規')}${tab('idea', 'open', `溜めている ${ideaOpen.length}`)}${tab('idea', 'arc', `アーカイブ ${ideaDone.length}`)}</div>`
    + pane('idea', 'new', ideaForm) + pane('idea', 'open', ideaOpen.map(ideaRow).join('') || '<div class="row none">いま溜めている IDEA は無い。</div>') + pane('idea', 'arc', ideaDone.map(ideaRow).join('') || '<div class="row none">アーカイブは空。</div>');
  const ideaHtml = `<div class="row tabs">${kmSecs.length ? tab('top', 'km', 'KNOWLEDGE MAP') : ''}${tab('top', 'idea', 'IDEA')}</div>${kmSecs.length ? pane('top', 'km', kmSecs.map(secRow).join('')) : ''}${pane('top', 'idea', ideaInner)}
<script>(function(){document.addEventListener('click',function(ev){var b=ev.target&&ev.target.closest?ev.target.closest('button.tab'):null;if(!b)return;var g=b.getAttribute('data-tab'),k=b.getAttribute('data-k');var on=!b.classList.contains('on');
[].slice.call(document.querySelectorAll('button.tab[data-tab="'+g+'"]')).forEach(function(x){x.classList.toggle('on',on&&x===b);});[].slice.call(document.querySelectorAll('.pane[data-pane="'+g+'"]')).forEach(function(p){p.hidden=!(on&&p.getAttribute('data-k')===k);});
if(g==='top'&&k==='idea'&&on&&!document.querySelector('button.tab.on[data-tab="idea"]')){var f=document.querySelector('button.tab[data-tab="idea"][data-k="new"]');if(f)f.click();}});})();</script>`;
  // Answered・Delegated は Projects の中、Project間連絡の下に畳んで置く（2026-12-08 ユーザー指示。節の数を減らす）
  const inProjects = [
    ...(stale.length ? [`<div class="row" id="answered"><details class="more" data-fold="answered"><summary>Answered ${stale.filter(p.shown).length} 件</summary><div class="meta">答えた印（ボタン・ステータスの answered・計画シート）があるか、PR がマージ済みのカード。押さなくてよい。Action Required の数に入れない</div>${p.staleGroup(stale)}</details></div>`] : []),
    ...(delegated ? [`<div class="row" id="delegated"><details class="more" data-fold="delegated"><summary>Delegated ${dl.items.length} 件</summary>${delegated}</details></div>`] : []),
  ].join('');
  const nos = ['turn', 'cases', ...(outputsHtml ? ['outputs'] : []), 'idea', 'roles', ...(lapses.length + lapsesDone.length ? ['stuck'] : []), ...(o.env ? ['env'] : []), 'about', ...(linkSecs.length ? ['links'] : [])];
  // この環境: 入れた機能が使えるか。入口の 1 行は直す物がある時だけ（手元のサーバーでない所では、運用の機能だけを数える）
  const envFix = o.env ? needFix(o.env.rows).filter((r) => o.env.served || r.group === '回す') : []; const envN = envFix.length + (o.env ? o.env.drift.length + (o.env.conf.hub.length && o.env.conf.ask ? 1 : 0) : 0);
  const envTop = envN ? `<div class="row env-top"><a href="#env">この環境: 直す・選ぶ物が ${envN} 件（${esc([...envFix.map((r) => r.name), ...o.env.drift.map(() => '答えとのずれ')].slice(0, 2).join('・') || '手で直した手順書')}${envN > 2 ? ' ほか' : ''}）</a></div>` : '';
  const num = (id) => String(nos.indexOf(id) + 1).padStart(2, '0');
  const body = [
    envTop,
    fold('turn', num('turn'), 'Action Required', (turns.length ? trackLegend() : '') + (turnHtml || '<div class="row none">いま、人の返事を待っているものは無い。</div>'), nTurns ? `${nTurns} 件` : '', nTurns > 0, nTurns > 0 || progs.length > 0),
    fold('cases', num('cases'), 'Projects', builtStamp(o.now || new Date().toISOString()) + (rows.join('\n') || '<div class="row none">案件はまだ無い。<code>auto.mjs init &lt;名前&gt;</code> で始める。</div>') + inProjects + `<details class="more"${o.usage?.token?.brake ? ' open' : ''}><summary>Token（今週の使用量とトークン設定）${o.usage?.token?.brake ? '・自動ブレーキ中' : ''}</summary>${tokenSectionHtml(o.usage?.token)}</details>`, nProj ? `${nProj} プロジェクト` : ''),
    ...(outputsHtml ? [fold('outputs', num('outputs'), 'Outputs', outputsHtml, shelfRows.length ? `${caseRows.length} 案件${looseRows.length ? `・単体 ${looseRows.length}` : ''}` : '')] : []),
    fold('idea', num('idea'), 'Idea', ideaHtml, ideaOpen.length ? `${ideaOpen.length} 件` : ''),
    fold('roles', num('roles'), 'Roles', roles + (delegated ? '' : briefRow)),
    ...(lapses.length + lapsesDone.length || o.see ? [fold('stuck', num('stuck'), 'System Issues', `<div class="meta see-line"><b>${esc(seeText(o.see))}</b></div><div class="meta">AI 側の異常（書き忘れ・渡し忘れ・CI の止まり）。AI が自分で見つけて直す。人の番ではないので Action Required の数に入れない。数えるのは未解決だけで、解決済みは下に畳む</div>\n${lapses.length ? lapseHtml : `<div class="row none">未解決の止まりは無い。</div>${lapseHtml}`}`, lapses.length ? `${lapses.length} 件` : '', lapses.length > 0)] : []),
    ...(o.env ? [fold('env', num('env'), 'Environment', envHtml(o.env, esc), envN ? `直す ${envN} 件` : '', envN > 0)] : []),
    fold('about', num('about'), 'How It Works', `${c.origin ? `<div class="links">${p.link('原点（解きたかった課題と、選んだ方法）', c.origin)}</div>` : ''}${md(lead)}${whereHtml(o, c, p)}${baseDiagramsHtml(o.diagrams, p)}<details class="more"><summary>Architecture（しくみと構成図）</summary>${o.figure ? `${o.figure}<div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'structure')) : p.link('図のデータ', 'structure.graph.json')}</div>` : ''}${o.sequence ? `<div class="sec-title">Sequence（いつ、何が更新されるか）</div><div class="procbox seq" tabindex="0" role="group" aria-label="更新の順。横に送れる"${o.seqHead ? ` data-head="${o.seqHead}"` : ''}>${o.sequence}</div><div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'sequence')) : p.link('図のデータ', 'sequence.graph.json')}</div>` : ''}${rest}</details>${o.operation || o.operationText || (o.duties || []).length ? `<details class="more"><summary>Operation（回し方: だれが・いつ・何を）</summary>${o.operation && !o.placed ? `${o.operation}<div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'operation')) : p.link('図のデータ', 'operation.graph.json')}</div>` : ''}${dutiesHtml(o.duties)}${md(o.operationText || '')}</details>` : ''}${o.info || o.infoText ? `<details class="more"><summary>Information（情報の流れ: カード・付録・論文・資料・地図）</summary>${o.info ? `${o.info}<div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'info')) : p.link('図のデータ', 'info.graph.json')}</div>` : ''}${md(o.infoText || '')}</details>` : ''}${o.series || o.seriesText ? `<details class="more"><summary>Series（道具の関係と、ほかの PC への持っていき方）</summary>${o.series ? `${o.series}<div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'series')) : p.link('図のデータ', 'series.graph.json')}</div>` : ''}${md(o.seriesText || '')}</details>` : ''}
<div class="row">${p.form('', blank, true)}</div>`),
    ...(linkSecs.length ? [fold('links', num('links'), 'Links', linkSecs.map((x) => `<div class="row">${linkSecs.length > 1 ? `<div class="sec-title">${esc(x.title)}</div>` : ''}${[...(x.links || []), ...(x.more || [])].map(lk).join('')}</div>`).join(''), `${linkSecs.reduce((a, x) => a + (x.links || []).length, 0)} 件`)] : []),
  ].join('\n');
  // 上の数字欄は ≡ で選ぶ（端末が覚える）。使用量は見るだけの数字で、カードにはしない（2026-12-01 計画シート usage_meter_20261201）
  const lead2 = tilesHtml({ ar: nTurns, projects: (o.registry?.projects || []).length || (data.length ? 1 : 0), threads: (o.registry?.projects || []).reduce((a, x) => a + x.threads.length, 0), research: data.filter((d) => d.enabled !== false && d.state !== 'error').length, claude: o.usage?.claude || null, github: o.usage?.github || null, token: o.usage?.token || null, stance: stanceButtonsHtml('all', o.usage?.token?.global || { mode: 'careful', from: 'default' }) }, o.now || new Date().toISOString());
  const toc = [['turn', 'Action Required', nTurns], ['cases', 'Projects', 0], ...(outputsHtml ? [['outputs', 'Outputs', 0]] : []), ['idea', 'Idea', 0], ['roles', 'Roles', 0], ...(lapses.length + lapsesDone.length ? [['stuck', 'System Issues', lapses.length]] : []), ...(o.env ? [['env', 'Environment', envN]] : []), ['about', 'How It Works', 0], ...(linkSecs.length ? [['links', 'Links', 0]] : [])];
  const speakText = roomSummary({ ...o, data }).text.replace(/^#+ /gm, '').replace(/^- /gm, '').replace(/</g, '＜');
  // 読み上げは丸い ▶ だけにして、数字欄の ≡ の左に置く（2026-12-01 ユーザー）
  const speak = `<button type="button" class="speakbtn" data-speak title="読み上げ" aria-label="読み上げ">▶</button><script type="text/plain" id="speak-text">${speakText}</script>`;
  return p.page({ title: c.title || 'TAZUNA ダッシュボード', head: 'Overview', kicker: 'TAZUNA AUTO', lead: lead2.replace('<!--tools-->', speak), stampExtra: tokenPillHtml(o.usage?.token?.global || { mode: 'careful', from: 'default' }, o.usage?.token?.brake), toc, nav: '', body });
}

// 案件のページ（上から読む順）: 0 推進計画 → 1 条件 → 2 人の番 → 2 計画の図 → 3 決まったこと（日時順）→ 4 計画シート → 5 進め方の図（畳む）→ 6 入口
// 00 Charter: 推進計画（目的・目標・ステップと推進項目の状態・AI が決めたこと・次の起床）。案件の始めに人が 1 回決め、範囲の内は AI が決めて進む
const CH_WORD = { done: '済み', now: 'AI 進行中', you: '人待ち', todo: 'まだ' };
export function charterHtml(d, now) {
  const ch = d.charter;
  if (!ch) return '<div class="row none">推進計画（brief.yaml の targets・steps・ai_decides）がまだ無い。案件を始めるカードで目的・目標・ステップを決めると、ここに出る。</div>';
  const row = (k, v) => `<div class="row cond"><div class="k">${k}</div><div class="t">${v}</div></div>`;
  const ul = (xs) => (xs.length ? `<ul class="rules">${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<span class="meta">なし</span>');
  const bar = (s) => `<span class="chbar" aria-hidden="true">${s.items.map((x) => `<i class="${x.state}"></i>`).join('')}</span>`;
  const items = (xs) => xs.map((x) => `<li class="${x.state}"><b>${esc(x.id)}</b> ${esc(x.title)}　<span class="meta">${CH_WORD[x.state]}${x.wait ? `・${esc(x.wait)}` : ''}</span></li>`).join('');
  const steps = ch.steps.map((s) => `<div class="row chstep ${s.state}"><div class="k">${esc(s.id)}</div><div class="t"><b>${esc(s.title)}</b> ${bar(s)} <span class="meta">${s.done}/${s.total}${s.items.some((x) => x.state === 'you') ? `・人待ち ${s.items.filter((x) => x.state === 'you').length}` : ''}</span><ul class="rules">${items(s.items)}</ul></div></div>`).join('');
  const loose = ch.loose.length ? `<div class="row chstep"><div class="k">外</div><div class="t"><span class="meta">どのステップにも入っていない（AI が推進計画のどこかへ入れる）</span><ul class="rules">${items(ch.loose)}</ul></div></div>` : '';
  const ai = (d.decisions || []).filter((x) => x.by === 'AI').slice(0, 3);
  const w = d.keepGoing ? wakePlan(d.keepGoing, d.wakes, now || new Date().toISOString()) : null;
  const waits = [...ch.steps.flatMap((s) => s.items), ...ch.loose].filter((x) => x.state === 'you').length;
  return [
    row('目的', esc(ch.goal)),
    row('目標', ul(ch.targets)),
    `<div class="sec-title">ステップ</div>${steps}${loose}`,
    row('AI が決める', `${ul(ch.aiDecides)}<span class="meta">この範囲の内は人に聞かず、説明者のレポートで後から知らせる</span>`),
    row('人に聞く', `${ul(ch.stopAt)}<span class="meta">ほかに: 推進計画そのものを変えるとき・戻せないこと（公開・購入・外への送信）</span>`),
    row('AI が決めたこと', ai.length ? `<ul class="rules">${ai.map((x) => `<li>${esc(x.date)} ${esc(x.what)}${x.undo ? `　<span class="meta">${esc(x.undo)}</span>` : ''}</li>`).join('')}</ul>` : '<span class="meta">まだ無い</span>'),
    row('次の起床', w ? (w.book ? `${esc(noticeAt(w.at))}（${esc(w.why)}）` : esc(w.why)) : '<span class="meta">止まらずに進む設定（keep_going）が無い</span>'),
    row('聞いている件', waits ? `${waits} 件（その項目だけ待ち、ほかは進める）` : 'なし'),
  ].join('\n');
}

// 00 Conditions: 条件ファイルを読める表にし、良い答えの横に採点の印、下に統括の判断・直す案・「条件を直す」
export function conditionsHtml(d, p) {
  const b = d.brief; if (!b) return '<div class="row none">条件ファイルを読めなかった。</div>';
  const g = d.grades || { items: [], lead: [], proposals: [], fixes: [], graded: 0 };
  const list = (xs) => (isList(xs) && xs.length ? xs.map((x) => esc(x)).join(' ／ ') : '<span class="meta">なし</span>');
  const bud = b.budget || {}; const L = d.left;
  const used = L ? `（残り 案 ${L.plans}・巡 ${L.rounds}・${L.days} 日）` : '';
  const fr = b.frozen && typeof b.frozen === 'object' ? `凍結（${esc(b.frozen.since || '')}〜 ${esc(b.frozen.why || '')}）` : '';
  const state = b.enabled === false ? (fr || '止めている') : '動いている';
  const marks = (it) => (it.marks.length ? it.marks.map((m) => `<span class="mk" title="${esc(m.note)}">${esc(m.q === 'end' ? '終' : m.q)} ${esc(m.mark)}</span>`).join(' ') : '<span class="meta">未採点</span>');
  const row = (k, v) => `<div class="row cond"><div class="k">${k}</div><div class="t">${v}</div></div>`;
  const ga = g.items.length ? `<ul class="rules">${g.items.map((it) => `<li>${esc(it.text)}　${marks(it)}</li>`).join('')}</ul>` : list(b.good_answer);
  const lead = g.lead.length ? `<details class="more"><summary>統括の振り分け ${g.lead.filter((x) => x.mark === '✓').length} / ${g.lead.length} 件が合っていた</summary><ul class="rules">${g.lead.map((x) => `<li>${esc(x.mark)} ${esc(x.what)}　<span class="meta">${esc(x.did)}${x.did === x.should ? '' : ` → ${esc(x.should)}にすべき`}${x.why ? `・${esc(x.why)}` : ''}</span></li>`).join('')}</ul></details>` : '';
  const prop = g.proposals.length ? `<div class="row"><div class="k">直す案</div><ul class="rules">${g.proposals.map((x) => `<li><b>${esc(x.kind)}</b> ${esc(x.what)}${x.why ? `　<span class="meta">${esc(x.why)}</span>` : ''}</li>`).join('')}</ul></div>` : '';
  const todo = (d.gradeTodo || []).length ? `<p class="note">採点がまだ ${d.gradeTodo.length} 件（Evaluator の次の仕事）</p>` : '';
  return [
    row('目的', esc(b.goal || '')),
    row('やらないこと', list(b.out_of_scope)),
    row(`良い答え${g.graded ? `<span class="meta">　採点 ${g.graded} 回</span>` : ''}`, ga),
    ...(isList(b.approach) && b.approach.length ? [row('進め方', list(b.approach))] : []),
    row('予算', `案 ${esc(bud.plans)}・巡 ${esc(bud.rounds)}・${esc(bud.days)} 日${used}`),
    row('自動承認許容フォルダ', `${list(b.merge_without_asking)}<br><span class="meta">それ以外はすべて承認要</span>`),
    row('状態', state),
    lead, prop, todo,
    p.form(d.theme, b, false),
  ].join('\n');
}

export function renderCase(d, cfg, opt) {
  const p = roomParts(cfg, opt); const { c } = p;
  const ap = opt?.approvals || { waiting: [], decided: [], errors: [] };
  const fa = foldApprovals(ap.waiting.filter((a) => a.case === d.theme), opt?.today, mergedOf([d], opt?.merged), opt?.answered);
  const turns = [...fa.active.map((a) => p.approval(a)), ...p.turns(p.without(d, ap), '')];
  const rep = p.report(d);
  const open = (name) => (c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}', d.theme).replaceAll('{name}', name)) : p.link('図のデータ', `${name}.graph.json`));
  const svg = opt?.svg || graphSvg; const line = opt?.line || ((g) => graphSvg(g, undefined, PLAN_ARGS)); const n = d.counts || {};
  const sheets = ((c.sheets || {})[d.theme] || []).filter((x) => x && x.href);
  const who = [['lead', '統括'], ['res', '研究'], ['eval', 'Evaluator'], ['exp', '説明者']];
  const body = [
    p.sec('charter', '00', 'Charter', charterHtml(d, opt?.now)),
    p.sec('cond', '01', 'Conditions', conditionsHtml(d, p)),
    p.sec('turn', '02', 'Action Required', (turns.length ? trackLegend() : '') + (turns.join('\n') || '<div class="row none">この案件で、人の返事を待っているものは無い。</div>')),
    p.sec('plan', '03', 'Plan', d.graph ? `<div class="split"><div class="procbox" tabindex="0" role="group" aria-label="計画の工程。横に送れる">${line(d.graph)}</div><div class="aside"><div class="k">NOW</div><div class="nowq">${esc(d.now && d.now.length ? d.now.join('・') : '進行中の問いは無い')}</div><div class="tally"><div><span>✓ Done</span><span>${n.done || 0}</span></div><div><span>▶ Now</span><span>${n.now || 0}</span></div><div class="warn"><span>■ Action</span><span>${n.you || 0}</span></div><div><span>○ Next</span><span>${n.todo || 0}</span></div></div><div class="links">${open('plan')}</div></div></div>` : '<div class="row none">計画を読めなかった。</div>'),
    p.sec('decided', '04', 'Decisions', p.staleGroup(fa.stale) + (d.keepGoing ? `<div class="sec-title">常駐説明者</div>${p.explainer(d, opt?.now)}` : '') + p.decided([...ap.decided.filter((a) => a.case === d.theme).map((a) => ({ date: a.decided_at.slice(0, 10) || a.since, what: `${a.ask} → ${a.chose}${a.note ? `（条件: ${a.note}）` : ''}`, by: '人', undo: '' })), ...(d.decisions || [])].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1)).slice(0, 30)) || '<div class="row none">まだ無い。</div>'),
    p.sec('sheets', '05', 'Sheets', sheetBlock(sheets, opt?.sheetStates, p.link) || '<div class="row none">この案件の計画シートは無い。</div>'),
    p.sec('process', '06', 'Process', d.proc ? `<div class="cols">${who.map(([id, label]) => { const x = d.proc.nodes.find((y) => y.id === id) || {}; return `<div${x.props && x.props.state === 'now' ? ' class="on"' : ''}><div class="k">${label}</div><div class="t">${esc(x.sublabel || '')}</div></div>`; }).join('')}</div><details class="more"><summary>図を開く（Observer・Fast loop・Slow loop）</summary><div class="figbox">${svg(d.proc)}</div><div class="links">${open('process')}</div></details>` : ''),
    p.sec('files', '07', 'Files', `<div class="cols files">${rep ? `<a href="${esc(safeHref(rep))}"><div class="t">レポート</div><div class="k">読む</div></a>` : '<div><div class="t none">レポート</div><div class="k">まだ無い</div></div>'}<a href="${esc(p.fileHref(d.files.brief))}"><div class="t">条件ファイル</div><div class="k">目的・予算・任せる範囲</div></a><a href="${esc(p.fileHref(d.files.plan))}"><div class="t">計画ファイル</div><div class="k">問いと分岐</div></a><a href="${esc(p.fileHref(d.files.status))}"><div class="t">状態ファイル</div><div class="k">合否・決定・マージ</div></a></div>`),
    p.sec('token', '08', 'Token', stanceButtonsHtml(d.theme, opt?.usage?.token?.stances?.[d.theme] || { mode: 'careful', from: 'default' }) + (opt?.usage?.token?.effect?.[d.theme] ? `<div class="row"><div class="k">効き目</div><div class="t">${effectLines(opt.usage.token.effect[d.theme]).map((l) => esc(l.replace(/^効き目: /, ""))).join("<br>")}</div></div>` : '') + '<div class="meta">トークン設定は、自動ブレーキ > 入口の全体のボタンとここのボタン（後で押した方）> brief.yaml の token_mode > 既定の順で効く。ボタンは次の hub 当番（1 時間以内）で反映される。</div>'),
  ].join('\n');
  const script = c.reply_script && /^[\w./-]+$/.test(String(c.reply_script)) ? `<script src="${esc(c.reply_script)}"></script>` : '';
  const toc = [['charter', 'Charter', 0], ['cond', 'Conditions', (d.grades && d.grades.proposals.length) || 0], ['turn', 'Action Required', turns.length], ['plan', 'Plan', 0], ['decided', 'Decisions', 0], ['sheets', 'Sheets', 0], ['process', 'Process', 0], ['files', 'Files', 0], ['token', 'Token', 0]];
  return p.page({ title: d.theme, head: d.theme, kicker: 'CASE', home: '../index.html', lead: `${d.goal ? `<p class="goal">${esc(d.goal)}</p>` : ''}${rep ? `<div class="links lead">${p.link('レポートを読む', rep)}</div><div class="rate" data-rate data-theme="${esc(d.theme)}"><span class="meta">読んだあとで:</span><button type="button" data-rating="good">分かった</button><button type="button" data-rating="unclear">分かりにくい</button></div>` : ''}`, toc, nav: `<a class="back" href="../index.html">← ${esc(c.title || 'TAZUNA ダッシュボード')}</a>`, body, tail: script });
}

// ---- スキルの見える化（ROLES）— 役 → 使うスキル → 決まり（節ごとに要点 1 行）と指摘 ----
// 役は SKILL.md の frontmatter の role（1 つか [a, b]）と、room.json の role_skills { 役: [スキル名] } から決める
// 運用の役: 決まりの正本（スキルのフォルダからの相対）と、どこから読まれるか。ROLES に出す
export const OPS_ROLES = [
  { id: 'project-lead', label: 'project lead（プロジェクトの統括）', files: ['roles/project-lead.md', 'templates/ops/inbox.md'], what: '各プロジェクトの入口。受け取り箱を朝・夕に読み、担当へ渡す。カード・answered・Action Required の報告・定期実行の名前を守る', where: 'プロジェクト指示（立ち上げの bootstrap が「最初に roles/project-lead.md を読む」と貼る）と CLAUDE.md の印 tazuna:auto の間' },
  { id: 'hub-duty', label: 'hub-duty（hub 当番）', files: ['templates/ops/hub-duty.md'], what: '毎時、人の答えを拾って担当の印を付け、押したボタンのカードを確かめて決め、main が変わっていれば配信して秘書の台帳を書き直す', where: '定期実行「[Scheduled] P0 hub-duty」の中身（hub の ops/hub-duty.md を読む）' },
  { id: 'ops-check', label: 'ops-check（運用の点検）', files: ['templates/ops/ops-check.md', 'templates/ops/P0.md'], what: '毎朝、宣言（operations.json）と実際の定期実行の差を見て、止まった役を作り直す', where: '定期実行「[Scheduled] P0 ops-check」の中身と P0 のプロジェクト指示' },
  { id: 'qa', label: 'qa（品質担当）', files: ['roles/qa.md'], what: '人の目から見て壊れているもの（古いカードが残る・IDEA に担当が無い・答えが担当へ渡らない・直されない止まり）を点検 e2e see で見つけ、本番で再現して直し切る。新しい仕組みは作らない', where: '登録の一覧で role: qa のスレッド 1 つ。hub 当番の回の e2e see --mail が箱へ知らせる' },
  { id: 'secretary', label: 'secretary（秘書）', files: ['templates/secretary/duet.md', 'templates/secretary/copy.md'], what: '台帳を読んで人に知らせ、人が声か文字で選んだカードだけボタンを押す。台帳を Drive に作り直すのは別の定期実行', where: 'Claude duet のカスタム指示（duet.md を貼る）と、定期実行「[Scheduled] P0 secretary-copy」（copy.md）' },
];
export const ROLE_IDS = { 統括: 'lead', 研究: 'res', Evaluator: 'eval', 説明者: 'exp', lead: 'lead', res: 'res', eval: 'eval', exp: 'exp' };
const frontOf = (text) => { const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text)); const f = {}; if (!m) return f; for (const l of m[1].split(/\r?\n/)) { const k = /^([\w-]+):\s*(.*)$/.exec(l); if (k) f[k[1]] = inline(k[2]); } return f; };
const bodyOf = (text) => String(text).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
const plain = (t) => String(t).replace(/`([^`]*)`/g, '$1').replace(/\*\*([^*]*)\*\*/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[-*>]\s+|^\d+\.\s+|^\|\s*/, '').replace(/\s*\|\s*/g, '・').trim();
const cut = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
// 節ごとの要点: ## 見出しと、その下の最初の文（コード・表の区切り・空行は飛ばす）
export function skillSections(text) {
  const out = []; let cur = null; let fence = false;
  for (const l of bodyOf(text).split(/\r?\n/)) {
    if (/^```/.test(l.trim())) { fence = !fence; continue; }
    if (fence) continue;
    const h = /^##\s+(.+)$/.exec(l);
    if (h) { cur = { head: plain(h[1]), line: '' }; out.push(cur); continue; }
    if (cur && !cur.line && l.trim() && !/^#/.test(l) && !/^\|?\s*-{3,}/.test(l.trim())) cur.line = cut(plain(l), 70);
  }
  return out;
}
// SKILL.md の frontmatter `pages: [{label: 名前, path: スキルのフォルダからの相対パス}]`。ダッシュボードのスキルの欄に「全文・指摘」と並べて開けるページ。
// .md は指摘のページと同じ描き方（skills/<名前>--<ファイル名>.html）、.html は写し（skills/<名前>/<path>）。フォルダの外へ出る・無い・ほかの種類は載せない
export function skillPagesOf(raw, dir) {
  const out = [];
  for (const x of [].concat(Array.isArray(raw) ? raw : [])) {
    if (!x || typeof x !== 'object') continue;
    const path = norm(String(x.path || '')); const label = String(x.label || '').trim();
    if (!label || !path || path.startsWith('/') || path.split('/').includes('..') || !/\.(md|html)$/i.test(path) || !existsSync(join(dir, path))) continue;
    const md = /\.md$/i.test(path); const stem = path.replace(/\.[^.]+$/, '').replace(/\//g, '-');
    out.push({ label, path, kind: md ? 'md' : 'html', stem });
  }
  return out;
}
// ダッシュボード（room/index.html）から見たページの場所
export const skillPageHref = (sk, pg) => (pg.kind === 'md' ? `skills/${sk.name}--${pg.stem}.html` : `skills/${sk.name}/${pg.path}`);
export function loadSkills(root, map) {
  const skills = [];
  if (!root || !existsSync(root)) return skills;
  const extra = {}; for (const [r, names] of Object.entries(map || {})) for (const n of [].concat(names || [])) (extra[String(n)] ||= []).push(String(r));
  for (const name of readdirSync(root).sort()) {
    const f = join(root, name, 'SKILL.md'); if (!existsSync(f)) continue;
    const text = readFileSync(f, 'utf8'); const fm = frontOf(text);
    const roles = [...new Set([...[].concat(fm.role || []), ...(extra[name] || [])].map((r) => ROLE_IDS[String(r)]).filter(Boolean))];
    if (!roles.length) continue;
    skills.push({ name, roles, description: String(fm.description || ''), sections: skillSections(text), path: norm(join(root, name, 'SKILL.md')), text, dir: join(root, name), pages: skillPagesOf(fm.pages, join(root, name)) });
  }
  return skills;
}
// 配る束の印（📦）: 書き出し表（entries[].from）に SKILL.md かスキルのフォルダが載っていれば packaged
export function markPackaged(skills, manifestFile, skillsRoot) {
  if (!manifestFile || !existsSync(manifestFile)) return skills;
  let m; try { m = JSON.parse(readFileSync(manifestFile, 'utf8')); } catch { return skills; }
  const froms = new Set((m.entries || []).map((e) => norm(String(e.from || '')).replace(/\/$/, '')));
  const rootRel = norm(String(skillsRoot || '')).replace(/\/$/, '');
  for (const sk of skills) sk.packaged = froms.has(`${rootRel}/${sk.name}`) || froms.has(`${rootRel}/${sk.name}/SKILL.md`);
  return skills;
}
// frontmatter の pages を書く: .md は指摘のページと同じ描き方、.html は写し（同じ名前の .json があれば一緒に）
export function writeSkillPages(sk, sd, cfg) {
  for (const pg of sk.pages || []) {
    const from = join(sk.dir, pg.path);
    if (pg.kind === 'md') { writeFileSync(join(sd, `${sk.name}--${pg.stem}.html`), renderSkillRedpen({ name: `${sk.name}--${pg.stem}`, description: `${sk.name} の「${pg.label}」`, text: readFileSync(from, 'utf8'), fileName: `${sk.name}/${pg.path}` }, cfg)); continue; }
    const to = join(sd, sk.name, pg.path); mkdirSync(dirname(to), { recursive: true }); cpSync(from, to);
    const js = from.replace(/\.html$/i, '.json'); if (existsSync(js)) cpSync(js, to.replace(/\.html$/i, '.json'));
  }
}
// 指摘のページ: 原文をブロックごとに出し、押したブロックにひとことを付けて送る（受け口が無ければコピー）
export function renderSkillRedpen(sk, cfg) {
  const c = cfg || {}; const blocks = []; let fence = null;
  for (const l of bodyOf(sk.text).split(/\r?\n/)) {
    if (/^```/.test(l.trim())) { if (fence) { blocks.push({ k: 'pre', t: fence.join('\n') }); fence = null; } else fence = []; continue; }
    if (fence) { fence.push(l); continue; }
    if (!l.trim()) continue;
    const h = /^(#{1,4})\s+(.+)$/.exec(l);
    if (h) { blocks.push({ k: `h${Math.min(h[1].length + 1, 4)}`, t: h[2] }); continue; }
    if (/^\|?\s*:?-{3,}/.test(l.trim())) continue;
    blocks.push({ k: /^\s*([-*]|\d+\.)\s/.test(l) ? 'li' : /^\s*\|/.test(l) ? 'tr' : 'p', t: l.trim() });
  }
  const fileName = sk.fileName || 'SKILL.md';
  const label = `skill-${sk.name}`;
  const art = blocks.map((b, i) => `<div class="blk ${b.k}" data-n="${i + 1}"><span class="n">#${i + 1}</span>${b.k === 'pre' ? `<pre>${esc(b.t)}</pre>` : `<span class="t">${esc(b.t).replace(/^[-*]\s+/, '・').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')}</span>`}</div>`).join('\n');
  const script = c.reply_script && /^[\w./-]+$/.test(String(c.reply_script)) ? `<script src="${esc(c.reply_script)}"></script>` : '';
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>指摘 ${esc(sk.name)}</title><style>
:root{--ink:#1a1a1a;--sub:#666;--line:#ddd;--red:#c0392b;--bg:#fff}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.75 system-ui,"Hiragino Sans","Noto Sans JP",sans-serif}
header{background:#111;color:#eee;padding:12px 16px}header a{color:#eee}header h1{font-size:17px;margin:4px 0 0;letter-spacing:.04em}
main{max-width:820px;margin:0 auto;padding:12px 16px 120px}.lead{color:var(--sub);font-size:13.5px}
.blk{position:relative;padding:4px 8px 4px 38px;border-left:3px solid transparent;cursor:pointer;overflow-wrap:anywhere}
.blk:hover{background:#faf6f5}.blk .n{position:absolute;left:4px;top:5px;font:11px/1.4 ui-monospace,monospace;color:#aaa}
.blk.h2 .t{font-size:19px;font-weight:700}.blk.h3 .t{font-size:16.5px;font-weight:700}.blk.h4 .t{font-weight:700}.blk.li{padding-left:52px}.blk.tr .t{font-family:ui-monospace,monospace;font-size:12.5px}
.blk pre{margin:0;white-space:pre-wrap;font-size:12.5px;background:#f6f6f6;padding:6px}
.blk.on{border-left-color:var(--red);background:#fdf0ee}.blk.on .n{color:var(--red);font-weight:700}
.note{display:block;width:100%;box-sizing:border-box;margin:4px 0 6px;font:inherit;font-size:14px;border:1px solid var(--red);padding:6px}
.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid var(--line);padding:10px 16px}
.bar textarea{width:100%;box-sizing:border-box;font:inherit;font-size:14px;height:44px}.bar button{margin-top:6px;background:var(--red);color:#fff;border:0;padding:8px 16px;font-size:15px;border-radius:4px}
.bar .cnt{color:var(--sub);font-size:13px;margin-left:10px}
</style></head><body><header><a href="../index.html">← ${esc(c.title || 'ダッシュボード')}</a><h1>指摘: ${esc(sk.name)}</h1></header><main>
<p class="lead">${esc(sk.description)}<br>直したい所を押して、ひとこと書く。いちばん下の「送信する」で AI に届き、AI が ${esc(fileName)} を直す PR を出す。</p>
<article id="doc" data-label="${esc(label)}" data-file="${esc(fileName)}">
${art}
</article></main>
<div class="bar"><textarea id="all" placeholder="全体への指摘（任意）"></textarea><button type="button" id="send">送信する（コピーも）</button><span class="cnt" id="cnt">指摘 0 件</span></div>
<script>
(function(){var doc=document.getElementById('doc'),KEY='redpen-'+doc.dataset.label;var notes={};try{notes=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}
function save(){try{localStorage.setItem(KEY,JSON.stringify(notes))}catch(e){}document.getElementById('cnt').textContent='指摘 '+Object.keys(notes).filter(function(k){return notes[k]}).length+' 件'}
function open(b){if(b.querySelector('.note'))return;var t=document.createElement('textarea');t.className='note';t.placeholder='#'+b.dataset.n+' へのひとこと';t.value=notes[b.dataset.n]||'';t.addEventListener('click',function(e){e.stopPropagation()});t.addEventListener('input',function(){notes[b.dataset.n]=t.value;b.classList.toggle('on',!!t.value.trim());save()});b.appendChild(t);t.focus()}
doc.querySelectorAll('.blk').forEach(function(b){if(notes[b.dataset.n]){b.classList.add('on');open(b)}b.addEventListener('click',function(){open(b)})});save();
function text(){var L=['【直し】'+doc.dataset.label];var a=document.getElementById('all').value.trim();L.push('全体への指摘: '+(a||'(なし)'));L.push('## 指摘');Object.keys(notes).sort(function(x,y){return x-y}).forEach(function(n){var v=(notes[n]||'').trim();if(!v)return;var b=doc.querySelector('[data-n="'+n+'"]');var ex=(b.querySelector('.t,pre').textContent||'').replace(/\\s+/g,' ').slice(0,40);L.push('#'+n+' 「'+ex+'」 '+v.replace(/\\s*\\n\\s*/g,' '))});L.push('---');L.push('上の指摘を反映して '+doc.dataset.file+' を直す PR を出してください。');return L.join('\\n')}
document.getElementById('send').addEventListener('click',function(){var t=text();try{navigator.clipboard&&navigator.clipboard.writeText(t)}catch(e){}if(window.lifeReply){window.lifeReply.send(t,{kind:'redpen',sheet:doc.dataset.label,done:'AI へ送りました。スレッドで「送った」と伝えてください'}).catch(function(){})}else{alert('コピーしました。AI に貼ってください')}});
})();
</script>${script}</body></html>`;
}

// ---- レポート（.md）を読める HTML にする ----
// 見出し・段落・箇条書き（- * 1.）・表・引用・コード（``` と `）・太字・リンク・画像・区切り線だけを読む。生の HTML は字として出す
// link(href) で同じフォルダの .md へのリンクを .html へ書き換える
export function mdToHtml(text, link = (h) => h) {
  const inl = (t) => {
    const codes = [];
    let x = String(t).replace(/`([^`]+)`/g, (m, c) => { codes.push(`<code>${esc(c)}</code>`); return `\u0000${codes.length - 1}\u0000`; });
    x = esc(x)
      .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (m, alt, src) => `<img src="${esc(safeHref(link(src.replace(/&amp;/g, '&'))))}" alt="${alt}" loading="lazy">`)
      .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (m, label, href) => `<a href="${esc(safeHref(link(href.replace(/&amp;/g, '&'))))}">${label}</a>`)
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, '$1<i>$2</i>');
    return x.replace(/\u0000(\d+)\u0000/g, (m, i) => codes[Number(i)]);
  };
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  const out = []; const L = String(text).replace(/\r\n?/g, '\n').split('\n'); const toc = [];
  let i = 0; const slug = (t, n) => `h-${n}`;
  while (i < L.length) {
    const l = L[i];
    if (!l.trim()) { i++; continue; }
    const fence = l.match(/^\s*(```|~~~)/);
    if (fence) { const buf = []; i++; while (i < L.length && !L[i].trim().startsWith(fence[1])) buf.push(L[i++]); i++; out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`); continue; }
    const h = l.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) { const n = h[1].length; const id = slug(h[2], toc.length); if (n === 2) toc.push([id, h[2]]); out.push(`<h${Math.min(n + 1, 6)} id="${id}">${inl(h[2])}</h${Math.min(n + 1, 6)}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\s*\|/.test(l) && i + 1 < L.length && /^\s*\|?\s*:?-{2,}/.test(L[i + 1])) {
      const head = cells(l); i += 2; const rows = [];
      while (i < L.length && /^\s*\|/.test(L[i])) rows.push(cells(L[i++]));
      out.push(`<div class="tbl"><table><thead><tr>${head.map((c) => `<th>${inl(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inl(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^\s*>/.test(l)) { const buf = []; while (i < L.length && /^\s*>/.test(L[i])) buf.push(L[i++].replace(/^\s*>\s?/, '')); out.push(`<blockquote>${mdToHtml(buf.join('\n'), link).html}</blockquote>`); continue; }
    const li = /^\s*([-*+]|\d+[.)])\s+/;
    if (li.test(l)) {
      const ordered = /^\s*\d/.test(l); const items = [];
      while (i < L.length && (li.test(L[i]) || (/^\s{2,}\S/.test(L[i]) && items.length))) { if (li.test(L[i])) items.push(L[i].replace(li, '')); else items[items.length - 1] += ` ${L[i].trim()}`; i++; }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((x) => `<li>${inl(x.replace(/^\[([ xX])\]\s+/, (m, c) => (c === ' ' ? '☐ ' : '☑ ')))}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    const buf = [];
    while (i < L.length && L[i].trim() && !/^(#{1,6}\s|\s*```|\s*~~~|\s*>|\s*\|)/.test(L[i]) && !li.test(L[i])) buf.push(L[i++].trim());
    if (!buf.length) { buf.push(L[i++].trim()); }
    out.push(`<p>${buf.map(inl).join('<br>')}</p>`);
  }
  return { html: out.join('\n'), toc };
}
const REPORT_COPY = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.json', '.html', '.csv', '.pdf']);
const REPORT_CSS = '<style>.md{line-height:1.8}.md h2,.md h3,.md h4{margin:1.6em 0 .5em}.md .tbl{overflow-x:auto;margin:1em 0}.md table{border-collapse:collapse;font-size:14px;min-width:100%}.md th,.md td{border:1px solid var(--line,#ddd);padding:6px 8px;text-align:left;vertical-align:top}.md th{background:var(--soft,rgba(0,0,0,.04))}.md img{max-width:100%;height:auto}.md pre{overflow-x:auto;padding:12px;background:var(--soft,rgba(0,0,0,.04))}.md blockquote{margin:1em 0;padding-left:12px;border-left:3px solid var(--line,#ddd)}</style>';
// 案件ごとに <out>/<案件>/ へ: 入口の .md → index.html、同じフォルダのほかの .md → <名前>.html、絵・データ（REPORT_COPY）はそのまま写す
export function buildReports(dir, out, configPath) {
  const cfgFile = configPath || join(dir, 'room.json');
  const cfg = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, 'utf8')) : {};
  const tpl = existsSync(join(ROOM, 'room.html')) ? readFileSync(join(ROOM, 'room.html'), 'utf8') : undefined;
  const home = cfg.page_base ? String(cfg.page_base) : '../../../room/';
  const done = [];
  const themes = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'brief.yaml'))).map((d) => d.name).sort() : [];
  for (const theme of themes) {
    let brief; try { brief = parseBrief(readFileSync(join(dir, theme, 'brief.yaml'), 'utf8')); } catch (e) { continue; }
    const entry = String(brief?.report?.entry || '');
    if (!/\.md$/i.test(entry) || !existsSync(entry)) continue;
    const src = dirname(entry); const dst = join(out, theme); mkdirSync(dst, { recursive: true });
    const mds = readdirSync(src).filter((f) => /\.md$/i.test(f));
    const name = (f) => (f === basename(entry) ? 'index.html' : f === 'index.md' ? 'index_.html' : f.replace(/\.md$/i, '.html'));
    const link = (h) => { const m = String(h).match(/^([^:/?#]+\.md)(#.*)?$/i); return m && mds.includes(m[1]) ? `${name(m[1])}${m[2] || ''}` : h; };
    // 絵・データを先に写し、頁はその上に書く（同じ名前の .html があっても頁が勝つ）
    let files = 0;
    const copy = (from, to) => { for (const e of readdirSync(from, { withFileTypes: true })) { if (e.name.startsWith('.') || e.name === 'node_modules') continue; const a = join(from, e.name); const b = join(to, e.name); if (e.isDirectory()) copy(a, b); else if (REPORT_COPY.has(extname(e.name).toLowerCase())) { mkdirSync(to, { recursive: true }); cpSync(a, b); files++; } } };
    copy(src, dst);
    const p = roomParts(cfg, { template: tpl });
    for (const f of mds) {
      const text = readFileSync(join(src, f), 'utf8');
      const r = mdToHtml(text.replace(/^#\s+.+$/m, ''), link); // 最初の「# 題」は頁の見出しに出す
      const h1 = (text.match(/^#\s+(.+)$/m) || [])[1] || theme;
      const nav = `<a class="back" href="${esc(safeHref(home))}">← ${esc(cfg.title || 'TAZUNA ダッシュボード')}</a>${name(f) !== 'index.html' ? `<a class="back" href="index.html">← ${esc(theme)} の入口</a>` : ''}`;
      const html = p.page({ title: `${theme} — ${h1}`, head: h1, kicker: 'REPORT', home: safeHref(home), lead: `<div class="links lead">${p.link('案件のページ', `${home.replace(/\/?$/, '/')}${theme}/`)}${p.link('ダッシュボード', home)}</div>`, toc: r.toc.map(([id, t]) => [id, t, 0]), nav, body: `${REPORT_CSS}<section id="report"><div class="md">${r.html}</div></section>${reportAsk(theme, name(f))}` });
      writeFileSync(join(dst, name(f)), html);
    }
    done.push({ theme, pages: mds.length, files, out: norm(dst) });
  }
  return done;
}

// マージ済みの PR 番号の一覧（任意）: --merged <file> か <dir>/merged.json。中身は [1234, 1240] か { "merged": [...] }
// レポートへの指摘（人 → 統括）。受け口 window.lifeReply があれば送り、無ければコピーする。統括が見回りで読み、説明者か研究へ回す
export function reportAsk(theme, page) {
  const id = `report_${theme}`;
  return `<section id="ask" class="ask"><h2>このレポートへの指摘</h2><p>直してほしい所・やり直してほしい所を書く。統括が読んで、説明者（書き直し）か研究（検討のやり直し）へ回す。</p><textarea id="ask-text" rows="5" style="width:100%"></textarea><p><label><input type="radio" name="ask-kind" value="直す" checked> レポートを直す</label> <label><input type="radio" name="ask-kind" value="やり直す"> 検討をやり直す</label></p><button type="button" id="ask-send">送る</button><div class="said" id="ask-said"></div><script>(function(){var b=document.getElementById('ask-send');if(!b)return;b.addEventListener('click',function(){var t=document.getElementById('ask-text').value.trim();if(!t)return;var k=(document.querySelector('input[name=ask-kind]:checked')||{}).value||'直す';var text='# レポートへの指摘: ${esc(theme)} / ${esc(page)}\\n\\n- 種類: '+k+'\\n\\n'+t+'\\n';var say=function(m){document.getElementById('ask-said').textContent=m;};if(window.lifeReply){window.lifeReply.send(text,{kind:'report',filename:'${esc(id)}.md'}).then(function(){say('送った。hub 当番（毎時）が拾い、統括が朝・夕に読む。');},function(){say('送れなかった。統括チャットに貼る。');});}else if(navigator.clipboard){navigator.clipboard.writeText(text).then(function(){say('コピーした。統括チャットに貼る。');});}});})();</script></section>`;
}

export function loadMerged(dir, file) {
  const f = file || join(dir, 'merged.json');
  if (!existsSync(f)) { if (file) throw new Error(`${file} が無い`); return []; }
  const v = JSON.parse(readFileSync(f, 'utf8')); const xs = isList(v) ? v : isList(v?.merged) ? v.merged : null;
  if (!xs) throw new Error(`${f}: PR 番号の一覧（[1234, …]）で書く`);
  return xs.map(Number).filter((n) => Number.isInteger(n) && n > 0);
}
// 見回りの監査に要るものを読む（room と audit で同じ）
// 起動用 URL の id と、鍵の入っている P（鍵が 1 つも見えない所では null＝鍵は見ない。値は読まない）
export function fireStateOf(dir, env = process.env) {
  let ids = null; try { ids = JSON.parse(readFileSync(join(dir, 'fire.json'), 'utf8')); } catch { return { ids: null, keys: null }; }
  const names = Object.keys(env).filter((k) => /^TAZUNA_FIRE(_P\d+)?$/.test(k) && env[k]);
  if (!names.length) return { ids, keys: null };
  const keys = Object.keys(ids).filter((P) => env[`TAZUNA_FIRE_${P}`] || new RegExp(`(?:^|[\\s,;])${P}[=:]`).test(env.TAZUNA_FIRE || ''));
  return { ids, keys };
}
export function auditInputs(dir, today) {
  const approvals = loadApprovals(dir);
  const data = roomData(dir, today, approvals);
  const threads = loadThreads(dir);
  const registry = withCases(loadRegistry(dir), data, threads.list);
  const patrol = loadPatrol(dir); const ops = loadOps(dir); const answered = answeredFor(dir, patrol, approvals, threads);
  // 役の止まりにも答えの印を渡す（2026-12-24: audit・nudge だけ answered を渡しておらず、担当が answered に書いた古いカードの記録 1 件で「受け取り箱が 20 時間動いていない」と出続けた。画面の数え方とそろえる）
  return { kind: hubKind(dir), fire: fireStateOf(dir), ideas: loadIdeas(dir), oldFiles: oldFilesOf(dir), staleOutputs: staleOutputsOf(dir), approvals, data, threads, registry, answered, today, live: loadLive(dir, threads), patrol, merged: mergedOf(data, [...loadMerged(dir), ...mergedFromGit(dir, (approvals.waiting || []).map((x) => x.pr))]), ops, duties: opsStatus(ops, { dir, patrol, answered, approvals, threads, registry }), mail: openMailOf(dir, registry), seen: seenOf(dir, registry), e2e: e2eAuditOf(dir), infra: infraOf(dir).issues };
}
// インフラの見張り（2026-12-12 計画シート infra_token_20261212）: usage ブランチの実測から、地層図の材料と止まり。読めなければ空
export function infraOf(dir, now = new Date().toISOString(), fetch = false, triggers = null) {
  try { const cfg = readJsonFile(join(dir, 'room.json')) || {}; const c = usageConfig(cfg); const rows = loadClaudeRows(dir, c, fetch);
    // 定期実行の役のスレッド（ステータスに scheduled がある・role が受け取り箱など）は引き継ぎの目安から外す（2026-12-21 q10）
    try { c.scheduled_threads = [...(c.scheduled_threads || []), ...loadThreads(dir).list.filter((t) => t.scheduled || ROLE_LABEL.test(String(t.role || ''))).map((t) => t.id)]; } catch { /* ステータスなし */ }
    let ref = null; try { const cl = loadClaude(dir, dir, { now, c, duties: [], places: sheetPlaces(dir) }); if (cl?.last && Date.parse(cl.last.at) >= weekStart(Date.parse(now), c)) ref = { pct: Number(cl.last.pct), at: cl.last.at }; else if (cl && Number.isFinite(cl.pct)) ref = { pct: cl.pct, at: now }; } catch { /* git なし */ }
    return infraIssues(rows, c, now, ref, { triggers }); } catch { return { strata: null, issues: [] }; }
}
// 成果物の欄の最終版（room.json の sections[].scan と links[].src・2026-12-09 人「古いレポートはちゃんと整理する」）:
// scan（リポジトリ直下からの「フォルダ/*」）の下にあるのに、どのリンクの src にもならないフォルダ＝古い版の残り。src が無いのは載せた先が消えた
// 成果の棚（2026-12-19 計画シート outputs_shelf_20261219）: 案件ごとに 4 つの成果（①常駐レポート ②コード解析 ③リポジトリ解析 ④資料）を置き場所から拾う。
//   cfg.shelf = { explain_dir（説明ページ・資料の公開スライス。中の <案件>/** の paper・storyboard・present・deck.json を拾う）, diagrams_dir・diagrams_href（図の置き場と、図ツールで開く URL の頭。<案件> を名前に含む *code_map*.json を ② に、*repo*・*graph*.json を ③ に） }
//   reports_dir・reports_href（技術レポート <案件>_<日付>/ を ④ の論文に）、cases（案件ごとに足す成果。AI が直せる）。
//   拾えない成果と「この案件には要らない」は room.json の shelf.cases か brief.yaml の outputs: { report|code|repo|paper|tree|storyboard|present: <URL か none> } で足す
export const SHELF_SLOTS = ['report', 'code', 'repo', 'docs'];
export const SHELF_DOCS = ['paper', 'tree', 'storyboard', 'present'];
export function shelfFilesOf(themes, shelf = {}) {
  const out = {}; const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const ls = (d) => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  for (const t of themes) {
    const r = { docs: {} };
    if (shelf.explain_dir) {
      const base = join(String(shelf.explain_dir), t); const dirs = new Map();
      const walk = (d, rel, depth) => { for (const e of ls(d)) { const q = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) { if (depth < 2) walk(join(d, e.name), q, depth + 1); continue; }
        const k = e.name === 'paper.html' ? 'paper' : e.name === 'storyboard.html' ? 'storyboard' : e.name === 'present.html' ? 'present' : e.name === 'deck.json' ? 'tree' : ''; if (!k) continue;
        const folder = rel; if (!dirs.has(folder)) dirs.set(folder, {}); dirs.get(folder)[k] = q; } };
      walk(base, '', 0);
      // 部品ごとに、番号のいちばん新しいフォルダのものを最終版とみなす（論文は q13・発表は q13d のように分かれていてよい）
      for (const [, parts] of [...dirs.entries()].sort((a, b) => natural(a[0], b[0]))) Object.assign(r.docs, parts);
    }
    // 技術レポート（reports_dir の <案件>_<日付>/interactive/index.html）は ④ の論文に。いちばん新しい日付のもの
    if (shelf.reports_dir && !r.docs.paper) { const rs = ls(String(shelf.reports_dir)).filter((e) => e.isDirectory() && e.name.startsWith(`${t}_`) && existsSync(join(String(shelf.reports_dir), e.name, 'interactive', 'index.html'))).map((e) => e.name).sort(natural); if (rs.length) r.reportsPaper = rs[rs.length - 1]; }
    if (shelf.diagrams_dir) for (const e of ls(String(shelf.diagrams_dir))) {
      if (!e.isFile() || !/\.json$/.test(e.name) || !e.name.includes(t) || /proposals/.test(e.name)) continue;
      if (/code_map/.test(e.name)) r.code = r.code || e.name; else if (/repo|graph/.test(e.name)) r.repo = r.repo || e.name;
    }
    out[t] = r;
  }
  return out;
}
// カードの索引（2026-12-25 計画シート info_ripen）: 説明ページの置き場（shelf.explain_dir）の <名>/cards.json の cards（名前のあるカードの題・熟成の印・分野の語・付録）を全部拾う。
//   Outputs の行の「付録 N」とカードの題の検索、全案件の索引 cards_index.json（知識の地図・再整理の提案が読む）の元
export function shelfCardsOf(shelf = {}) {
  const out = {}; if (!shelf.explain_dir) return out;
  let dirs = []; try { dirs = readdirSync(String(shelf.explain_dir), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { return out; }
  for (const k of dirs) {
    let cs; try { cs = JSON.parse(readFileSync(join(String(shelf.explain_dir), k, 'cards.json'), 'utf8')).cards; } catch { continue; }
    const cards = (Array.isArray(cs) ? cs : []).filter((x) => x && x.id).map((x) => ({ id: String(x.id), sec: String(x.sec || ''), title: String(x.title || ''), state: String(x.state || 'checked'), topics: (Array.isArray(x.topics) ? x.topics : []).map(String), appendix: (Array.isArray(x.appendix) ? x.appendix : []).filter((a) => a && a.href).map((a) => ({ label: String(a.label || ''), href: String(a.href) })), hash: String(x.hash || ''), updated: String(x.updated || '') }));
    if (cards.length) out[k] = cards;
  }
  return out;
}
// 全案件のカードの索引（cards_index.json）: { cases: { <名>: { href, cards: [{ id, title, state, topics, appendix, href, … }] } } }。付録とカードの場所は開ける URL にする
export function cardsIndexOf(cardsBy = {}, explainBase = '') {
  const cases = {};
  for (const [k, cards] of Object.entries(cardsBy)) {
    const base = explainBase ? `${String(explainBase).replace(/\/?$/, '/')}${k}/` : '';
    const abs = (h) => (/^(https?:)?\/\//.test(h) || h.startsWith('/') || !base ? h : base + h);
    cases[k] = { href: base ? `${base}index.html` : '', cards: cards.map((x) => ({ ...x, href: base ? `${base}index.html#c-${x.id}` : `#c-${x.id}`, appendix: x.appendix.map((a) => ({ label: a.label, href: abs(a.href) })) })) };
  }
  return { note: '全案件のカードの索引（名前のあるカード）。説明ページの置き場の cards.json から、配信のたびに作り直す', cases };
}
// 再整理の提案（2026-12-25 計画シート info_ripen）: 案件が終わるたびに、全案件のカード・領域のレポートの節・知識の地図・資料を読み、
//   重なり・古いもの・まとめられる案件・地図との関連を洗い出す。何も書き換えない（--write で <dir>/tidy.json だけ書く）。
//   提案は 2 種類: do = 消さない変更（名前・分野の語・印・関連を足す。AI が進めて後から報告）／ask = まとめる・移す・消す（カード 1 件で人に聞く）。
//   置き場は room.json の shelf（explain_dir）と tidy（areas_dir = 節のある .md のフォルダ・section = 節の見出しの頭（既定「## 案件:」）・map = 知識の地図の graph JSON・map_types = 地図の語にする箱の種類）
export const TIDY = { overlap: 0.7, section: 0.4, section_n: 4, cases: 0.5, memo_days: 30, old_days: 30 };
// 題の重なり（tazuna-explain の report.mjs の titleOverlap と同じ数え方。2 文字ずつの組の Dice 係数）
export function tidyOverlap(a, b) {
  const g = (t) => { const x = String(t || '').replace(/\*\*|[\s、。・「」（）()\[\]:：,.]/g, ''); const m = new Map(); for (let i = 0; i < x.length - 1; i++) { const k = x.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const A = g(a), B = g(b); let n = 0, na = 0, nb = 0; for (const v of A.values()) na += v; for (const v of B.values()) nb += v; for (const [k, v] of A) n += Math.min(v, B.get(k) || 0);
  return na + nb ? (2 * n) / (na + nb) : 0;
}
const tidyKey = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s・_\-/]/g, '');
// 読む物を集める: { cards: { <案件>: [カード] }, unnamed: { <案件>: 名前の無い枚数 }, groups, sections: [{ file, title }], map: [語] | null, docs: [{ case, file, ref, why }] }
export function tidyInputs(cfg = {}) {
  const shelf = cfg.shelf || {}; const t = cfg.tidy || {};
  const cards = shelfCardsOf(shelf); const unnamed = {}; const docs = [];
  const ls = (d) => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  const rj = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
  for (const e of shelf.explain_dir ? ls(String(shelf.explain_dir)) : []) {
    if (!e.isDirectory()) continue; const base = join(String(shelf.explain_dir), e.name); const idx = rj(join(base, 'cards.json')); if (!idx) continue;
    const n = Object.keys(idx.hash || {}).length - (cards[e.name] || []).length; if (n > 0) unnamed[e.name] = n;
    // 資料（<案件>/<部品>/deck.json）の箱が指すカード: 写した後で変わった・索引に無い
    const by = new Map((cards[e.name] || []).map((c) => [c.id, c]));
    for (const p of ls(base)) {
      if (!p.isDirectory()) continue; const dk = rj(join(base, p.name, 'deck.json')); if (!dk) continue;
      const seenRef = new Set();
      for (const nd of (dk.graph && dk.graph.nodes) || []) {
        const pr = nd && nd.props; if (!pr || pr.proposal || !Array.isArray(pr.cards)) continue;
        for (const ref of pr.cards) {
          const [cs, id] = String(ref).includes('#') ? String(ref).split('#') : ['', String(ref)]; const c = cs && cs !== e.name ? ((cards[cs] || []).find((x) => x.id === id)) : by.get(id);
          const why = !c ? 'missing' : pr.cards_seen && pr.cards_seen[ref] && pr.cards_seen[ref] !== c.hash ? 'changed' : c.state === 'old' ? 'old' : ''; const k = `${ref}:${why}`;
          if (why && !seenRef.has(k)) { seenRef.add(k); docs.push({ case: e.name, file: `${e.name}/${p.name}/deck.json`, ref: String(ref), title: c ? c.title : '', why }); }
        }
      }
    }
  }
  const head = String(t.section || '## 案件:'); const sections = [];
  for (const e of t.areas_dir ? ls(String(t.areas_dir)) : []) {
    if (!e.isFile() || !/\.md$/.test(e.name)) continue; let txt = ''; try { txt = readFileSync(join(String(t.areas_dir), e.name), 'utf8'); } catch { continue; }
    for (const l of txt.split('\n')) if (l.startsWith(head)) sections.push({ file: e.name, title: l.slice(head.length).trim() });
  }
  let map = null; const mg = t.map ? rj(String(t.map)) : null;
  if (mg) { const types = new Set((Array.isArray(t.map_types) && t.map_types.length ? t.map_types : ['category', 'topic', 'keyword']).map(String)); map = ((mg.graph && mg.graph.nodes) || mg.nodes || []).filter((n) => n && n.name && types.has(String(n.type || n.kind || ''))).map((n) => String(n.name)); }
  return { cards, unnamed, groups: Array.isArray(shelf.groups) ? shelf.groups : [], titles: shelf.titles || {}, sections, map, docs };
}
// 提案を作る。only = 終わった案件（その案件が関わる提案だけにする）。today は YYYY-MM-DD
export function tidyPlan(inp, { today = new Date().toISOString().slice(0, 10), only = '' } = {}) {
  const todo = []; const ask = []; const all = Object.entries(inp.cards || {}).flatMap(([k, cs]) => cs.map((c) => ({ ...c, case: k })));
  const days = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || '')); return m ? Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`)) / 86400000) : -1; };
  const at = (c) => `${c.case}#${c.id}`; const live = all.filter((c) => c.state !== 'old');
  const groupOf = (k) => (inp.groups.find((g) => (g.rows || []).includes(k)) || {}).title || '';
  // do: 名前の無いカード・分野の語の無いカード
  for (const [k, n] of Object.entries(inp.unnamed || {})) todo.push({ kind: 'name', cases: [k], text: `${k}: 名前の無いカードが ${n} 枚。台本のカードに id（英小文字・数字・-）を付ける`, why: '名前が無いと、索引・検索・資料の「元」・この提案に入らない' });
  for (const k of Object.keys(inp.cards || {})) { const no = inp.cards[k].filter((c) => c.state !== 'old' && !c.topics.length); if (no.length) todo.push({ kind: 'topics', cases: [k], cards: no.map((c) => `${k}#${c.id}`), text: `${k}: 分野の語（topics）の無いカードが ${no.length} 枚。地図の語から選んで付ける`, why: '分野の語で、他の案件・知識の地図とつながる' }); }
  // do: 地図との関連（地図に無い語・語が同じ別の案件）
  const byTopic = new Map(); for (const c of live) for (const tp of c.topics) { const k = tidyKey(tp); if (!byTopic.has(k)) byTopic.set(k, { word: tp, cards: [] }); byTopic.get(k).cards.push(c); }
  if (inp.map) {
    const names = new Set(inp.map.map(tidyKey)); const off = [...byTopic.entries()].filter(([k]) => !names.has(k)).map(([, v]) => v);
    if (off.length) todo.push({ kind: 'map', cases: [...new Set(off.flatMap((v) => v.cards.map((c) => c.case)))], words: off.map((v) => v.word), text: `知識の地図に無い分野の語が ${off.length} 個: ${off.slice(0, 8).map((v) => v.word).join('・')}${off.length > 8 ? ' ほか' : ''}。地図の語に合わせるか、地図へ足すよう地図の持ち主に頼む`, why: '語がそろうと、地図からカードへ行ける' });
  }
  for (const v of byTopic.values()) { const cs = [...new Set(v.cards.map((c) => c.case))]; if (cs.length < 2 || new Set(cs.map(groupOf)).size === 1 && groupOf(cs[0])) continue; todo.push({ kind: 'related', cases: cs, word: v.word, cards: v.cards.map(at), text: `分野の語「${v.word}」が ${cs.length} 案件にある（${cs.join('・')}）。たがいのカードに関連（付録のリンク）を足す`, why: '関連する情報を、次の案件で作り直さないため' }); }
  // do: メモのまま・資料の元
  { const m = all.filter((c) => c.state === 'memo' && days(c.updated) >= TIDY.memo_days); const by = {}; for (const c of m) (by[c.case] = by[c.case] || []).push(c); for (const [k, cs] of Object.entries(by)) todo.push({ kind: 'memo', cases: [k], cards: cs.map(at), text: `${k}: メモのまま ${TIDY.memo_days} 日を超えたカードが ${cs.length} 枚（${cs.slice(0, 3).map((c) => c.title).join('／')}）。確かめて印を外すか、「古い」の印にする`, why: '確かめていない情報が残ると、誤りの元になる' }); }
  { const by = {}; for (const d of inp.docs || []) (by[d.file] = by[d.file] || []).push(d); const ja = { changed: '写した後でカードが変わった', missing: 'カードが索引に無い', old: 'カードが「古い」の印' }; for (const [f, ds] of Object.entries(by)) todo.push({ kind: 'doc', cases: [ds[0].case], file: f, refs: ds.map((d) => `${d.ref}（${ja[d.why]}）`), text: `資料 ${f}: 元のカードとずれた箱がある（${ds.slice(0, 4).map((d) => `${d.title || d.ref}＝${ja[d.why]}`).join('／')}）。カードを読んで資料を直し、写し終えた印を付け直す`, why: '資料が古いカードのままだと、発表と正本が食い違う' }); }
  // ask: 題の重なり（同じ案件の中は組み立ての警告に出るので、ここは案件をまたぐ組だけ）
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) { const a = live[i], b = live[j]; if (a.case === b.case) continue; const r = tidyOverlap(a.title, b.title); if (r >= TIDY.overlap) ask.push({ kind: 'overlap', act: 'まとめる', cases: [a.case, b.case], cards: [at(a), at(b)], text: `カードの題が近い（重なり ${Math.round(r * 100)}%）: ${a.case}「${a.title}」と ${b.case}「${b.title}」。1 枚にまとめ、片方は「古い」の印にして新しい方を指す`, why: '半分重なる情報が 2 か所にあると、片方だけ直されて食い違う' }); }
  // ask: 古い印のカード
  { const o = all.filter((c) => c.state === 'old' && days(c.updated) >= TIDY.old_days); const by = {}; for (const c of o) (by[c.case] = by[c.case] || []).push(c); for (const [k, cs] of Object.entries(by)) ask.push({ kind: 'old', act: '消す', cases: [k], cards: cs.map(at), text: `${k}:「古い」の印のまま ${TIDY.old_days} 日を超えたカードが ${cs.length} 枚（${cs.slice(0, 3).map((c) => c.title).join('／')}）。資料が指していなければ台本から消す（履歴には残る）`, why: '古いものが残ると、読み違いの元になる' }); }
  // ask: 領域のレポートの節の重なり
  { const S = inp.sections || []; const seen = new Set(); for (let i = 0; i < S.length; i++) { const grp = [S[i]]; if (seen.has(i)) continue; for (let j = i + 1; j < S.length; j++) if (!seen.has(j) && grp.some((x) => tidyOverlap(x.title, S[j].title) >= TIDY.section)) { grp.push(S[j]); seen.add(j); } if (grp.length > 1) ask.push({ kind: 'sections', act: 'まとめる', cases: [], files: [...new Set(grp.map((x) => x.file))], sections: grp.map((x) => x.title), text: `レポートの節の題が近い ${grp.length} 節（${[...new Set(grp.map((x) => x.file))].join('・')}）: ${grp.map((x) => `「${x.title}」`).join(' ')}。中身をカードへ移し、節は入口の 1 つにまとめる`, why: '同じ分野の節が並ぶと、どれが最新か読み手に分からない' }); } }
  // ask: 同じファイルで、同じ語（英字 3 字以上・カタカナ 3 字以上）を題に持つ節が section_n 以上並ぶ
  { const S = inp.sections || []; const by = new Map(); for (const x of S) for (const w of new Set(String(x.title).match(/[A-Za-z][A-Za-z0-9]{2,}|[ァ-ヶー]{3,}/g) || [])) { const k = `${x.file}\n${w}`; if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
    const done = new Set(); for (const [k, grp] of [...by.entries()].sort((a, b) => b[1].length - a[1].length)) { const [file, w] = k.split('\n'); const rest = grp.filter((x) => !done.has(`${file}\n${x.title}`)); if (rest.length < TIDY.section_n) continue; rest.forEach((x) => done.add(`${file}\n${x.title}`)); ask.push({ kind: 'sections', act: 'まとめる', cases: [], files: [file], sections: rest.map((x) => x.title), text: `${file}:「${w}」の節が ${rest.length} つ並ぶ: ${rest.map((x) => `「${x.title}」`).join(' ')}。中身をカードへ移し、節は入口の 1 つにまとめる`, why: '同じ分野の節が並ぶと、どれが最新か読み手に分からない' }); } }
  // ask: まとめられる案件（分野の語が半分以上同じ）
  { const ks = Object.keys(inp.cards || {}); const tp = (k) => new Set(inp.cards[k].filter((c) => c.state !== 'old').flatMap((c) => c.topics.map(tidyKey))); for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) { const A = tp(ks[i]), B = tp(ks[j]); if (A.size < 2 || B.size < 2 || (groupOf(ks[i]) && groupOf(ks[i]) === groupOf(ks[j]))) continue; const n = [...A].filter((x) => B.has(x)).length; const r = n / Math.min(A.size, B.size); if (r >= TIDY.cases) ask.push({ kind: 'cases', act: 'まとめる', cases: [ks[i], ks[j]], text: `案件 ${ks[i]} と ${ks[j]} は分野の語が ${n} 個同じ（少ない方の ${Math.round(r * 100)}%）。入口を 1 つにまとめるか、Outputs の同じテーマに並べる`, why: '同じ話の入口が分かれると、探しにくい' }); } }
  const keep = (x) => !only || x.kind === 'sections' || (x.cases || []).includes(only);
  const title = (k) => inp.titles[k] || k;
  return { note: '再整理の提案。do = 消さない変更（AI が進めて後から報告）／ask = まとめる・移す・消す（カード 1 件で人に聞く）', at: today, only, counts: { cases: Object.keys(inp.cards || {}).length, cards: all.length, unnamed: Object.values(inp.unnamed || {}).reduce((a, b) => a + b, 0), sections: (inp.sections || []).length, map: inp.map ? inp.map.length : null }, do: todo.filter(keep), ask: ask.filter(keep), titles: Object.fromEntries([...new Set([...todo, ...ask].flatMap((x) => x.cases || []))].map((k) => [k, title(k)])) };
}
// 消さない変更だけか（AI が人に聞かずにマージしてよいかの検査・権限移譲 tidy-additive）: rows = git の name-status の行（[状態, パス]）、before/after = cards.json の中身を返す関数。
//   通るのは、台本と説明ページの置き場（tidy.scripts_dir・shelf.explain_dir）の中の追加と変更だけで、どの cards.json でもカードが減らず、名前のあるカードが消えないとき
export function tidyAdditive(rows, cfg = {}, before = () => null, after = () => null) {
  const errs = []; const norm = (d) => String(d || '').replace(/\\/g, '/').replace(/\/?$/, '/'); const roots = [cfg.tidy && cfg.tidy.scripts_dir, cfg.shelf && cfg.shelf.explain_dir].filter(Boolean).map(norm);
  if (!roots.length) return ['room.json に tidy.scripts_dir か shelf.explain_dir が無い'];
  if (!rows.length) errs.push('変更が無い');
  for (const [st, f] of rows) {
    if (!roots.some((r) => String(f).startsWith(r))) { errs.push(`${f}: 台本・説明ページの置き場の外`); continue; }
    if (!/^[AM]/.test(st)) { errs.push(`${f}: 消す・移す変更（${st}）は人に聞く`); continue; }
    if (!/(^|\/)cards\.json$/.test(f) || st[0] !== 'M') continue;
    const b = before(f), a = after(f); if (!b || !a) { errs.push(`${f}: 読めない`); continue; }
    const ids = (x) => new Set((Array.isArray(x.cards) ? x.cards : []).map((c) => String(c.id))); const A = ids(a); const gone = [...ids(b)].filter((k) => !A.has(k));
    if (gone.length) errs.push(`${f}: 名前のあるカードが消えた（${gone.join('・')}）。消さずに「古い」の印にする`);
    if (Object.keys(a.hash || {}).length < Object.keys(b.hash || {}).length) errs.push(`${f}: カードが ${Object.keys(b.hash || {}).length} 枚から ${Object.keys(a.hash || {}).length} 枚に減った`);
  }
  return errs;
}
export function tidyText(p) {
  const L = [`再整理の提案（${p.at}${p.only ? `・終わった案件 ${p.only}` : ''}）`, `読んだ物: ${p.counts.cases} 案件・名前のあるカード ${p.counts.cards} 枚（名前の無いカード ${p.counts.unnamed} 枚）・レポートの節 ${p.counts.sections}・地図の語 ${p.counts.map == null ? '（地図の場所が未設定）' : p.counts.map}`, ''];
  L.push(`■ AI が進める（消さない変更）${p.do.length} 件`); p.do.forEach((x, i) => L.push(`  ${i + 1}. ${x.text}`)); if (!p.do.length) L.push('  なし');
  L.push('', `■ 人に聞く（まとめる・移す・消す）${p.ask.length} 件 — カード 1 件にまとめて出す`); p.ask.forEach((x, i) => L.push(`  ${i + 1}. [${x.act}] ${x.text}`)); if (!p.ask.length) L.push('  なし（カードは出さない）');
  return L.join('\n');
}
// 1 案件の 4 つの成果: state は have（ある）・none（まだ無い・グレー）・na（要らない・点線）。files は shelfFilesOf の 1 件、brief は条件ファイル
export function shelfOf(d, files = {}, c = {}, reportHref = '') {
  // 足す成果: room.json の shelf.cases.<案件>（AI が直せる）に、条件ファイルの outputs（人が書く）を重ねる
  const fromCfg = (c.shelf && c.shelf.cases && c.shelf.cases[d.theme]) || {};
  const set = { ...fromCfg, ...((d.brief && typeof d.brief.outputs === 'object' && !Array.isArray(d.brief.outputs)) ? d.brief.outputs : {}) };
  const ov = (k) => (set[k] === undefined ? undefined : String(set[k]).trim());
  const exBase = c.explain_base ? `${String(c.explain_base).replace(/\/?$/, '/')}${d.theme}/` : '';
  const dg = (name) => (c.shelf && c.shelf.diagrams_href ? `${c.shelf.diagrams_href}${name}` : '');
  const one = (k, auto) => { const v = ov(k); if (v === 'none') return { state: 'na' }; if (v) return { state: 'have', href: v }; return auto ? { state: 'have', href: auto } : { state: 'none' }; };
  const docs = Object.fromEntries(SHELF_DOCS.map((k) => { const q = (files.docs || {})[k]; const rp = k === 'paper' && !q && files.reportsPaper && c.shelf && c.shelf.reports_href ? `${c.shelf.reports_href}${files.reportsPaper}/` : ''; if (rp) return [k, one(k, rp)]; const auto = q ? (k === 'tree' && c.diagram_tool ? String(c.diagram_tool).split('?')[0] + `?src=../../${String(c.shelf?.explain_src || 'pub/explain/')}${d.theme}/${q}` : exBase ? exBase + q : '') : ''; return [k, one(k, auto)]; }));
  const dState = Object.values(docs).some((x) => x.state === 'have') ? 'have' : ov('docs') === 'none' || Object.values(docs).every((x) => x.state === 'na') ? 'na' : 'none';
  const firstDoc = SHELF_DOCS.map((k) => docs[k]).find((x) => x.state === 'have');
  return { report: one('report', reportHref), code: one('code', files.code ? dg(files.code) : ''), repo: one('repo', files.repo ? dg(files.repo) : ''), docs: { state: dState, href: firstDoc ? firstDoc.href : '', parts: docs } };
}
// 案件に属さない成果（リポジトリ・コードの図・説明ページ・講演・技術レポート）も 1 件 1 行で棚に並べる（2026-12-20 人「少なくとも全部載せて」）。
//   拾う元: diagrams（diagrams.json の id が repo-／code- の図）・explain_dir の案件でないフォルダ・talks_dir（talks_href）の <id>/・reports_dir の案件でない <名>_<日付>/、
//   それに shelf.items（{ <名>: { title, p, date, report|code|repo|paper|tree|storyboard|present: <URL> } }。拾えない物と P・題の上書き。AI が直せる）
export function shelfLooseOf(themes = [], shelf = {}, c = {}, diagrams = []) {
  const cases = new Set(themes); const items = new Map(); const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const ls = (d) => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  const day = (path) => { try { return execFileSync('git', ['log', '-1', '--format=%cs', '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const get = (k) => { if (!items.has(k)) items.set(k, { key: k, title: '', p: '', date: '', links: {} }); return items.get(k); };
  const later = (it, dt) => { if (dt && dt > it.date) it.date = dt; };
  const tool = c.diagram_tool ? String(c.diagram_tool).split('?')[0] : '';
  for (const g of diagrams) {
    const m = /^(repo|code)-/.exec(String(g.id || '')); if (!m || !g.url) continue;
    const name = String(g.src || '').split('/').pop().replace(/\.json$/, '').replace(/_(code_map|repo_map|graph)$/, '') || g.id;
    const it = get(name); it.links[m[1]] = g.url; it.title = it.title || g.title || ''; if (!it.p && /^P\d+$/.test(String(g.scope || ''))) it.p = g.scope; if (g.src) later(it, day(g.src));
  }
  const titleOf = (f) => { try { const t = /<title>([^<]*)<\/title>/i.exec(readFileSync(f, 'utf8')); return t ? t[1].trim() : ''; } catch { return ''; } };
  if (shelf.explain_dir) for (const e of ls(String(shelf.explain_dir))) {
    if (!e.isDirectory() || cases.has(e.name)) continue; const base = join(String(shelf.explain_dir), e.name); const it = get(e.name);
    const href = (q) => (c.explain_base ? `${String(c.explain_base).replace(/\/?$/, '/')}${e.name}/${q}` : '');
    if (existsSync(join(base, 'index.html'))) { it.links.report = href(''); it.title = it.title || titleOf(join(base, 'index.html')); }
    const parts = {}; const walk = (d, rel, depth) => { for (const x of ls(d)) { const q = rel ? `${rel}/${x.name}` : x.name; if (x.isDirectory()) { if (depth < 2) walk(join(d, x.name), q, depth + 1); continue; }
      const k = x.name === 'paper.html' ? 'paper' : x.name === 'storyboard.html' ? 'storyboard' : x.name === 'present.html' ? 'present' : x.name === 'deck.json' ? 'tree' : ''; if (k && rel) (parts[rel] = parts[rel] || {})[k] = q; } };
    walk(base, '', 0);
    for (const [, ps] of Object.entries(parts).sort((a, b) => natural(a[0], b[0]))) for (const [k, q] of Object.entries(ps)) it.links[k] = k === 'tree' && tool ? `${tool}?src=../../${String(shelf.explain_src || 'pub/explain/')}${e.name}/${q}` : href(q);
    later(it, day(base));
  }
  if (shelf.talks_dir) for (const e of ls(String(shelf.talks_dir))) {
    if (!e.isDirectory() || e.name.startsWith('_')) continue; const base = join(String(shelf.talks_dir), e.name); const it = get(e.name); const h = shelf.talks_href ? `${String(shelf.talks_href).replace(/\/?$/, '/')}${e.name}/` : '';
    if (existsSync(join(base, 'interactive', 'present.html')) && h) it.links.present = `${h}present.html`;
    if (existsSync(join(base, 'deck.json'))) { if (tool && shelf.talks_src) it.links.tree = `${tool}?src=../../${String(shelf.talks_src).replace(/\/?$/, '/')}${e.name}/deck.json`; try { const dk = JSON.parse(readFileSync(join(base, 'deck.json'), 'utf8')); it.title = it.title || String((dk.project && dk.project.title) || dk.title || (dk.brief && dk.brief.title) || ''); } catch { /* 題は無くてよい */ } }
    later(it, day(base));
  }
  if (shelf.reports_dir && shelf.reports_href) for (const e of ls(String(shelf.reports_dir))) {
    const m = /^(.+)_(\d{8})$/.exec(e.name); if (!e.isDirectory() || !m || cases.has(m[1]) || !existsSync(join(String(shelf.reports_dir), e.name, 'interactive', 'index.html'))) continue;
    const it = get(e.name); it.links.paper = `${shelf.reports_href}${e.name}/`; it.title = it.title || titleOf(join(String(shelf.reports_dir), e.name, 'interactive', 'index.html')); later(it, day(join(String(shelf.reports_dir), e.name)));
  }
  for (const [k, v] of Object.entries((shelf.items && typeof shelf.items === 'object') ? shelf.items : {})) {
    if (cases.has(k) || !v || typeof v !== 'object') continue; const it = get(k);
    for (const [f, x] of Object.entries(v)) { if (f === 'title' || f === 'p' || f === 'date') { if (x) it[f] = String(x); } else if (SHELF_SLOTS.includes(f) || SHELF_DOCS.includes(f)) it.links[f] = String(x); }
  }
  return [...items.values()].filter((it) => Object.keys(it.links).length).map((it) => {
    const one = (k) => (it.links[k] === 'none' ? { state: 'na' } : it.links[k] ? { state: 'have', href: it.links[k] } : { state: 'none' });
    const parts = Object.fromEntries(SHELF_DOCS.map((k) => [k, one(k)])); const first = SHELF_DOCS.map((k) => parts[k]).find((x) => x.state === 'have');
    return { key: it.key, title: it.title, p: it.p, date: it.date, slots: { report: one('report'), code: one('code'), repo: one('repo'), docs: { state: first ? 'have' : 'none', href: first ? first.href : '', parts } } };
  });
}
export function staleOutputsOf(dir) {
  let secs = []; try { secs = JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')).sections || []; } catch { return []; }
  if (!secs.some((s) => s.scan || (s.links || []).some((l) => l.src))) return [];
  let root; try { root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return []; }
  const out = [];
  for (const s of secs) {
    const srcs = (s.links || []).map((l) => l.src).filter(Boolean).map((x) => String(x).replace(/\/+$/, ''));
    for (const x of srcs) if (!existsSync(join(root, x))) out.push({ section: s.title, path: x, why: 'missing' });
    for (const g of [].concat(s.scan || [])) {
      const base = String(g).replace(/\/\*$/, '').replace(/\/+$/, ''); const d = join(root, base); if (!existsSync(d)) continue;
      for (const e of readdirSync(d, { withFileTypes: true })) { if (!e.isDirectory()) continue; const x = `${base}/${e.name}`; if (!srcs.some((y) => y === x || y.startsWith(`${x}/`))) out.push({ section: s.title, path: x, why: 'old' }); }
    }
  }
  return out.slice(0, 20);
}
// 引っ越し前の置き場所（room.json の old_dirs。置き場所からの相対パス）に残ったファイル
export function oldFilesOf(dir) {
  let olds = []; try { olds = JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')).old_dirs || []; } catch { return []; }
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else out.push(p); } };
  for (const o of olds) { const d = join(dir, o); if (existsSync(d)) walk(d); }
  return out.slice(0, 20);
}
// 監査の「いま」: --now があればそれ。--today が今日でなければ、その日の終わり（試しや作り直しで結果が変わらないように）
const nowFor = (now, today) => now || (today === new Date().toISOString().slice(0, 10) ? new Date().toISOString() : `${today}T23:59:59Z`);
// 人が答えた印（room・secretary・audit で同じもの）: ボタンの記録・ステータスの answered/answers・計画シートの回答
export function answeredFor(dir, patrol, approvals, ths) {
  const answered = answeredOf(patrol, ths.list);
  // git の本文の名指しは答えの印にしない（カードを出した側の「カード X を待つ」でも当たり、待っているカードを畳んでいた。2026-12-06）。System Issues の手がかりにだけ使う
  answered.git = answeredFromGit(dir, approvals.waiting);
  for (const [k, at] of Object.entries(sheetRepliesFromGit(dir))) if (!answered.sheets[k] || at > answered.sheets[k]) answered.sheets[k] = at;
  return answered;
}
// room と secretary で同じ入力（数え方をそろえる）
export function roomInputs(dir, today, mergedFile, now) {
  const approvals = loadApprovals(dir);
  const data = roomData(dir, today, approvals);
  const ths = loadThreads(dir);
  const registry = withCases(loadRegistry(dir), data, ths.list);
  const merged = mergedOf(data, [...loadMerged(dir, mergedFile), ...mergedFromGit(dir, (approvals.waiting || []).map((x) => x.pr))]);
  const patrol = loadPatrol(dir); const answered = answeredFor(dir, patrol, approvals, ths);
  const live = loadLive(dir, ths);
  const sheetStatesMap = sheetStates(dir, answered);
  const reverts = revertsFromGit(dir, registry, '30 days ago');
  let claudeMd; try { claudeMd = readFileSync(join(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'CLAUDE.md'), 'utf8'); } catch { claudeMd = undefined; }
  const delegation = loadDelegation(dir, claudeMd); delegation.used = delegationUse(dir, delegation.items);
  const opsDecl = loadOps(dir); const duties = opsStatus(opsDecl, { dir, patrol, answered, threads: ths, registry, now: nowFor(now, today) });
  const openPrs = process.env.TAZUNA_NO_GH ? [] : openPrsFromGh(dir, nowFor(now, today)); // カードの無いマージ待ち PR（2026-12-07 human_turn）
  const prOwners = prOwnersOf(dir);
  const lapses = audit({ ops: opsDecl, ideas: loadIdeas(dir), oldFiles: oldFilesOf(dir), staleOutputs: staleOutputsOf(dir), now: nowFor(now, today), patrol, openPrs, pr_owners: prOwners, approvals, threads: ths, registry, data, live, merged, answered, today, duties, mail: openMailOf(dir, registry), seen: seenOf(dir, registry), e2e: e2eAuditOf(dir), infra: infraOf(dir).issues, fire: fireStateOf(dir) }); /* e2e・infra・fire も（2026-12-17: CLI の audit は 11 件・画面と台帳は 7 件だった） */ // mail・seen も（2026-12-06: CLI の audit にだけあり、ダッシュボードと台帳に読まれない mail が出ていなかった）
  // 説明の記録（tazuna-explain の build --log / collect が書く）。無ければ空
  let explain = { packs: [], ratings: [] }; try { if (existsSync(join(dir, 'explain.json'))) explain = JSON.parse(readFileSync(join(dir, 'explain.json'), 'utf8')); } catch { /* 読めなければ空のまま */ }
  return { today, now: nowFor(now, today), questions: loadQuestions(dir, ths), approvals, data, threads: ths, registry, merged, answered, live, lapses, sheetStates: sheetStatesMap, reverts, delegation, explain, duties, openPrs };
}
// 使用量メーター（上の数字欄）: GitHub は usage ブランチ、Claude はコミットと定期実行の宣言と手入力から（usage.mjs）。読めなくても作るのは止めない
function roomUsage(dir, cfg, now) {
  const c = usageConfig(cfg); const at = now || new Date().toISOString();
  let duties = []; try { duties = JSON.parse(readFileSync(join(dir, 'operations.json'), 'utf8')).duties || []; } catch { /* 宣言なし */ }
  let github = null; let claude = null;
  try { github = loadGithub(dir, c); } catch { /* 無い */ }
  try { claude = loadClaude(dir, dir, { now: at, c, duties, places: sheetPlaces(dir) }); } catch { /* git なし */ }
  // トークン: セッションごとの実測（usage ブランチの claude.json）の今週の内訳と、今のトークン設定
  let token = null;
  try {
    const rows = loadClaudeRows(dir, c, false);
    const weekPct = claude && claude.last && Date.parse(claude.last.at) >= weekStart(Date.parse(at), c) ? claude.last.pct : null;
    const tb = tokenBreakdown(rows, c, at, weekPct);
    const brake = readJsonFile(join(dir, 'token_mode.json'));
    const gl = tokenStanceOf(dir, 'all', c);
    let strata = null; try { strata = infraIssues(rows, c, at, weekPct !== null ? { pct: weekPct, at: claude.last.at } : (claude && Number.isFinite(claude.pct) ? { pct: claude.pct, at } : null)).strata; } catch { /* 材料が足りない */ }
    token = { ...tb, strata, brake: !!(brake && brake.on !== false), brakeMode: brake?.mode || 'save', brakeWhy: brake?.reason || '', stance: STANCES[gl.mode].name, global: gl, stances: {} };
    token.effect = {};
    const ss = tokenSessions(dir);
    for (const t of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'brief.yaml'))).map((d) => d.name) : []) {
      token.stances[t] = tokenStanceOf(dir, t, c);
      try { token.effect[t] = caseEffect(dir, t, rows, ss, c); } catch { /* 案件のファイルが読めない */ }
    }
  } catch { /* 無い */ }
  return { github, claude, token };
}
// これまでの成果の棚（2026-12-22 別 PC の報告「これまでやった作業がダッシュボードに出ない」）: room.json に shelf が無いと Outputs は何も拾わなかった。
//   手元のサーバーの型では、サーバーが出しているフォルダ（説明ページ・講演・技術レポート）をそのまま棚にする（room.json は書かない・表示だけ）
export function shelfDefault(dir) {
  const cur = loadSetup(dir); if (!['local', 'workstation'].includes(cur.answers?.dashboard)) return null;
  const root = gitRoot(dir) || resolve(dir, '..', '..'); const pages = servePages(root, cur, cur.server || {});
  const at = (u) => pages.find((g) => g.url === u); const shelf = {}; let explainBase = '';
  if (at('/pub/explain/')) { shelf.explain_dir = at('/pub/explain/').dir; explainBase = '/pub/explain/'; }
  if (at('/pub/talks/')) { shelf.talks_dir = at('/pub/talks/').dir; shelf.talks_href = '/pub/talks/'; }
  if (at('/pub/reports/')) { shelf.reports_dir = at('/pub/reports/').dir; shelf.reports_href = '/pub/reports/'; }
  return Object.keys(shelf).length ? { shelf, explain_base: explainBase } : null;
}
function buildRoom(dir, out, configPath, today, mergedFile, now) {
  const cfgFile = configPath || join(dir, 'room.json');
  const cfg = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, 'utf8')) : {};
  if (!cfg.shelf) { const d = shelfDefault(dir); if (d) { cfg.shelf = d.shelf; if (!cfg.explain_base && d.explain_base) cfg.explain_base = d.explain_base; } }
  const read = (name) => (existsSync(join(ROOM, name)) ? readFileSync(join(ROOM, name)) : null);
  const seq = read('sequence.json'); // 構成図の下に出すシーケンス図（いつ、何が更新されるか）
  const inf = read('info.json'); // 情報の流れ（カードが正本・付録・論文 → ツリー → 資料・索引・再整理。2026-12-25 計画シート info_ripen）
  const ser = read('series.json'); // シリーズの道具の関係と、ほかの PC への持っていき方
  const ops = read('operation.json'); // 回し方（hub 当番・各統括・秘書。だれが・いつ・何を）
  const fig = read('structure.json'); // 構成図も図のデータから図エンジンで絵にして埋める（画像ファイルは持たない）
  const engine = findEngine(cfg.engine ? resolve(dirname(cfgFile), String(cfg.engine)) : null);
  const svg = (g) => graphSvg(g, engine);
  const line = (g) => graphSvg(g, engine, PLAN_ARGS);
  const { approvals, data, threads: ths, registry, merged, answered, live, lapses, sheetStates: shs, reverts, delegation, explain, duties, openPrs } = roomInputs(dir, today, mergedFile, now);
  // 配置（setup.json があるとき）: Operation 図の箱に「どこで・置き場所・最後に書いた人と時刻」を書き込み、How It Works の先頭に出す
  const setup = loadSetup(dir);
  const placed = setup.exists && setup.places.length ? placeStatus(setup.places, { dir, patrol: loadPatrol(dir), threads: ths, now: now || new Date().toISOString(), server: setup.server }) : null;
  // スキルを読む場所: 既定はリポジトリの .claude/skills（設定なしでも、配った先の ROLES にスキルが出る）。false で出さない
  const skillsRoot = cfg.skills_root === false ? null : String(cfg.skills_root || '.claude/skills');
  const skills = loadSkills(skillsRoot ? resolve(skillsRoot) : null, cfg.role_skills);
  markPackaged(skills, cfg.package_manifest ? resolve(String(cfg.package_manifest)) : null, skillsRoot);
  const base = { env: setup.exists ? envInputs(dir) : null, see: loadPatrol(dir).see, diagrams: loadDiagrams(dir), diagramGraph: (it) => (it.src && existsSync(it.src) && statSync(it.src).size < 400000 ? JSON.parse(readFileSync(it.src, 'utf8')) : null), usage: roomUsage(dir, cfg, now), duties, mail: mailBoard(dir, now), ideas: loadIdeas(dir), shelfCards: cfg.shelf ? shelfCardsOf(cfg.shelf) : {}, shelfFiles: cfg.shelf ? shelfFilesOf((data || []).map((d) => d.theme).filter(Boolean), cfg.shelf) : {}, shelfLoose: cfg.shelf ? shelfLooseOf((data || []).map((d) => d.theme).filter(Boolean), cfg.shelf, cfg, loadDiagrams(dir).items.filter((x) => !x.builtin)) : [], explain, delegation, reverts, sheetStates: shs, skills, skillPages: skills.length > 0, today, svg, line, approvals, registry, merged, answered, data, threads: ths, live, openPrs, questions: loadQuestions(dir, ths), lapses, template: read('room.html')?.toString('utf8'), concept: read('concept.md')?.toString('utf8') || '', info: inf ? svg(JSON.parse(inf.toString('utf8'))) : '', infoText: read('info.md')?.toString('utf8') || '', series: ser ? svg(JSON.parse(ser.toString('utf8'))) : '', seriesText: read('series.md')?.toString('utf8') || '', operation: ops ? svg(placeGraph(JSON.parse(ops.toString('utf8')), placed || [])) : '', placed, operationText: read('operation.md')?.toString('utf8') || '', figure: fig ? svg(JSON.parse(fig.toString('utf8'))) : '', sequence: seq ? graphSvg(JSON.parse(seq.toString('utf8')), engine, ['--font', '22']) : '', seqHead: seq ? headBand(JSON.parse(seq.toString('utf8'))) : 0 };
  cfg.pr_owners = prOwnersOf(dir);
  const html = renderRoom(data, cfg, { ...base, rel: (p) => norm(relative(dirname(out), p)) });
  // 検査（2026-12-06）: 待っているカードが Action Required に出ていない・閉じた所に入っているなら、書かずに落とす（カードが埋もれるのを道具で防ぐ）
  const miss = arMissing(html, humanTurns({ ...base, data }).active);
  if (miss.length) throw new Error(`待っているカードが Action Required の開いた所に出ていない: ${miss.join(', ')}`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  writeFileSync(join(dirname(out), 'built.txt'), `${(/var ROOM_BUILT = "([^"]+)"/.exec(html) || [])[1] || ''}\n`); // 開いている画面が 1 分ごとに見る配信の時刻（roomFresh）
  if (Object.keys(base.shelfCards || {}).length) writeFileSync(join(dirname(out), 'cards_index.json'), `${JSON.stringify(cardsIndexOf(base.shelfCards, cfg.explain_base || ''), null, 1)}\n`);
  const sum = roomSummary(base); writeFileSync(join(dirname(out), 'summary.md'), sum.text); writeFileSync(join(dirname(out), 'summary.json'), `${JSON.stringify(sum.snapshot, null, 1)}\n`);
  if (fig) writeFileSync(join(dirname(out), 'structure.graph.json'), fig);
  if (ser) writeFileSync(join(dirname(out), 'series.graph.json'), ser);
  if (inf) writeFileSync(join(dirname(out), 'info.graph.json'), inf);
  if (seq) writeFileSync(join(dirname(out), 'sequence.graph.json'), seq);
  for (const n of ['screen', 'explain_parts']) { const g = read(`${n}.json`); if (g) writeFileSync(join(dirname(out), `${n}.graph.json`), g); } // 基準図（画面の構成・説明ページの部品）。Base Diagrams から図ツールで開く
  if (ops) writeFileSync(join(dirname(out), 'operation.graph.json'), `${JSON.stringify(placeGraph(JSON.parse(ops.toString('utf8')), placed || []), null, 1)}\n`);
  if (skills.length) { const sd = join(dirname(out), 'skills'); mkdirSync(sd, { recursive: true }); for (const sk of skills) { writeFileSync(join(sd, `${sk.name}.html`), renderSkillRedpen(sk, cfg)); writeSkillPages(sk, sd, cfg); } }
  // IDEA の絵と図（idea.png・idea.json）を写す。ダッシュボードの Idea から開く
  if (existsSync(join(dir, 'ideas'))) for (const x of base.ideas) for (const f of ['idea.png', 'idea.svg', 'idea.json', 'clean.svg', 'clean.json']) { const src = join(dir, 'ideas', x.name, f); if (existsSync(src)) { mkdirSync(join(dirname(out), 'ideas', x.name), { recursive: true }); cpSync(src, join(dirname(out), 'ideas', x.name, f)); } }
  for (const d of data) {
    const sub = join(dirname(out), d.theme);
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, 'index.html'), renderCase(d, cfg, { ...base, rel: (p) => norm(relative(sub, p)) }));
    if (d.graph) writeFileSync(join(sub, 'plan.graph.json'), `${JSON.stringify(d.graph, null, 1)}\n`);
    if (d.proc) writeFileSync(join(sub, 'process.graph.json'), `${JSON.stringify(d.proc, null, 1)}\n`);
  }
  return html.length;
}

// 端末から 1 行読む（--ask 用。readline を使わず同期で）
function readLine() {
  const out = []; const b = Buffer.alloc(1);
  for (;;) {
    let n = 0; try { n = readSync(0, b, 0, 1); } catch (e) { if (e.code === 'EAGAIN') continue; break; }
    if (!n || b[0] === 10) break; out.push(b[0]);
  }
  return Buffer.from(out).toString('utf8').replace(/\r$/, '');
}

// mail を「済み」にするだけの変更か（2026-11-30 P4 の依頼 merge_mail_status）: front matter の status を open から done／declined に変え、末尾に返事を足すだけ。本文の書き換え・ほかの front matter の変更は誤り
export function mailCloseCheck(oldText, newText, path = '') {
  const norm = (t) => String(t).replace(/\r\n/g, '\n');
  const pp = String(path).replace(/\\/g, '/').split('/'); const o = mailWithFront(norm(oldText), pp[pp.length - 2] || '?', pp[pp.length - 1] || ''); const n = norm(newText); // 頭の無い mail は、読んだ印で足した頭も込みで比べる
  const st = (t) => (t.match(/^---\n[\s\S]*?^status:[ \t]*(\S+)[ \t]*$/m) || [])[1];
  const os = st(o); const ns = st(n);
  // 頭の無い mail に頭を足して done／declined にするだけ（2026-12-06: 写しが頭なしで置き、本文の末尾に「済み」を書いても open のままだった）。本文はそのまま・頭の項目は決まった名前だけ・返事の 1 行は要らない
  const oldBody = norm(oldText);
  if (!/^---\n[\s\S]*?^status:/m.test(oldBody)) {
    const h = /^---\n([\s\S]*?)\n---\n?/.exec(n);
    if (h && ['done', 'declined'].includes(ns)) {
      const keys = h[1].split('\n').filter((l) => l.trim()).map((l) => (/^([a-z_]+):/.exec(l) || [])[1]);
      const rest = n.slice(h[0].length);
      if (keys.every((k) => ['to', 'from', 'kind', 'status', 'at', 'date', 'reply_to', 'read_at'].includes(k)) && rest.replace(/\s+$/, '').startsWith(oldBody.replace(/^---\n[\s\S]*?\n---\n?/, '').replace(/\s+$/, ''))) return '';
    }
  }
  if (!['open', 'read'].includes(os)) return `元の status が open／read でない（${os || '無い'}）`;
  // 受け取り箱の読んだ印（2026-11-30 lead_mail_20261130）: open → read（知らせは done）と read_at の 1 行だけ。返事は要らない
  // 渡した印: read の mail に handed の 1 行だけ足す（open → read・read_at と同じ回でもよい）
  const hd = (/^handed:[ \t]*(\S+[ \t]+[\w-]+)[ \t]*$/m.exec(mailHead(n)) || [])[1];
  if (hd && !/^handed:/m.test(mailHead(o)) && ns === 'read') {
    const ra0 = (/^read_at:[ \t]*(\S+)[ \t]*$/m.exec(mailHead(n)) || [])[1];
    const base0 = os === 'open' && ra0 && !/^read_at:/m.test(mailHead(o)) ? o.replace(/^(status:[ \t]*)open[ \t]*$/m, `$1read\nread_at: ${ra0}`) : os === 'read' ? o : '';
    const want = base0 && (/^read_at:.*$/m.test(mailHead(base0)) ? base0.replace(/^(read_at:.*)$/m, `$1\nhanded: ${hd}`) : base0.replace(/^(status:.*)$/m, `$1\nhanded: ${hd}`));
    if (want && n.replace(/\s+$/, '') === want.replace(/\s+$/, '')) return '';
  }
  // 送り直しの印: handed の行（時刻と渡した先）だけを書き直す
  if (hd && /^handed:/m.test(mailHead(o)) && os === 'read' && ns === 'read' && n.replace(/^handed:.*$/m, '').replace(/\s+$/, '') === o.replace(/^handed:.*$/m, '').replace(/\s+$/, '')) return '';
  const ra = (/^read_at:[ \t]*(\S+)[ \t]*$/m.exec(mailHead(n)) || [])[1];
  const marked = os === 'open' && ra && !/^read_at:/m.test(mailHead(o)) ? o.replace(/^(status:[ \t]*)open[ \t]*$/m, `$1${ns}\nread_at: ${ra}`) : '';
  if (marked && (ns === 'read' || (ns === 'done' && /^kind:[ \t]*notice[ \t]*$/m.test(o))) && n.replace(/\s+$/, '') === marked.replace(/\s+$/, '')) return '';
  if (!['done', 'declined'].includes(ns)) return `新しい status が done／declined でない（${ns || '無い'}）`;
  const re = new RegExp(`^(status:[ \\t]*)${os}[ \\t]*$`, 'm');
  const b0 = marked && n.includes(`read_at: ${ra}`) ? marked : o; const hm = /^---\n[\s\S]*?\n---/.exec(b0); // status は頭の中だけ書き換える（本文の「status: open」に当たらない）
  const base = (hm ? hm[0].replace(new RegExp(`^(status:[ \\t]*)(${os}|read)[ \\t]*$`, 'm'), `$1${ns}`) + b0.slice(hm[0].length) : b0.replace(re, `$1${ns}`)).replace(/\s+$/, '');
  if (!n.startsWith(base)) return '本文か front matter の status 以外が変わっている（末尾への追記だけにする）';
  if (!n.slice(base.length).trim()) return '返事が無い（末尾に 1 行以上足す。返事の本体は送り主の箱へ新しいファイルで）';
  return '';
}

// ---- トークン設定（2026-12-04 計画シート token_budget_20261204）----
// セッションの実測は毎日 1 回、Haiku の定期実行が list_events で読み、token-add で usage ブランチの claude.json に足す。
// ここは「どのセッションが誰か」の一覧・案件ごとのトークン設定の決め方・自動ブレーキ・ボタンの反映。
const readJsonFile = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// 集めるセッション: registry のスレッドの session・スレッドのステータスの session。同じ session は 1 件
// brief.yaml の threads: から「スレッドの code → 案件」（registry に cases が無いスレッドも案件に結び付ける）
export function caseOfThreads(dir) {
  const m = {};
  for (const d of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    const f = join(dir, d.name, 'brief.yaml'); if (!d.isDirectory() || !existsSync(f)) continue;
    let b = null; try { b = parseBrief(readFileSync(f, 'utf8')); } catch { continue; }
    for (const code of isList(b?.threads) ? b.threads.map(String) : []) m[code.toUpperCase()] ||= d.name;
  }
  return m;
}
export function tokenSessions(dir, trigs = null) {
  const reg = loadRegistry(dir); const th = loadThreads(dir); const out = []; const seen = new Set(); const byCode = caseOfThreads(dir);
  const norm = (id) => String(id || '').replace(/^cse_/, 'session_'); // 同じセッションが cse_ と session_ の両方の名前で出る
  const add = (x) => { if (x.session && !seen.has(norm(x.session))) { seen.add(norm(x.session)); out.push(x); } };
  for (const x of triggerSessions(trigs || [])) add(x); // 定期実行（インフラ）を先に。スレッドとして登録されていてもインフラに数える
  for (const p of reg.projects) {
    for (const t of p.threads) {
      const st = th.list.find((x) => statusOfThread(x, t));
      add({ session: t.session || st?.session || '', label: t.label || t.role, project: p.code || p.id, case: (t.cases || [])[0] || byCode[String(t.code || '').toUpperCase()] || '', thread: t.code || '', kind: isScheduled(t, st) ? 'duty' : 'thread' });
    }
  }
  for (const st of th.list) add({ session: st.session || '', label: st.role, project: '', case: byCode[String(st.id || '').toUpperCase()] || '', thread: st.id, kind: isScheduled(null, st) ? 'duty' : 'thread' });
  return out;
}
// 案件（brief.yaml のある場所）か、registry のスレッドの code か。トークン設定の材料を集める。code が all なら全体のトークン設定（全体のボタン > 既定）
export function tokenStanceOf(dir, code, c, o = {}) {
  const name = String(code || ''); const brake = readJsonFile(join(dir, 'token_mode.json'));
  const tm = o.file || readJsonFile(join(dir, 'token_modes.json')) || {}; const modes = tm.modes || {}; const aiAll = tm.ai || {};
  const all = modes.all?.mode ? modes.all : null; const br = brake && brake.on !== false ? brake : null;
  if (name === 'all') return effectiveStance({ brake: br, all }, c);
  const reg = loadRegistry(dir); const thread = reg.projects.flatMap((p) => p.threads).find((t) => t.code && t.code.toLowerCase() === name.toLowerCase());
  const keys = [name, ...(thread ? (thread.cases || []) : [])];
  let button = null; let buttonAt = null; for (const k of keys) if (k && k !== 'all' && modes[k]?.mode) { button = modes[k].mode; buttonAt = modes[k].at || null; break; }
  let brief = null; for (const k of keys) { const f = join(dir, k, 'brief.yaml'); if (/^[\w.-]+$/.test(k) && existsSync(f)) { try { brief = parseBrief(readFileSync(f, 'utf8')).token_mode || null; } catch { /* 読めない */ } if (brief) break; } }
  let ai = null; for (const k of keys) if (k && aiAll[k]?.mode) { ai = aiAll[k]; break; }
  return effectiveStance({ brake: br, all, button, buttonAt, ai, brief, rules: thread?.rules?.token_mode || null }, c);
}
// AI が案件のトークン設定を決める（token-ai）: token_modes.json の ai.<案件> に { mode, at, why, under: その時の全体のトークン設定 }。全体のトークン設定が変わると古い判断は効かない（AI が token-plan で決め直す）
export function setAiStance(dir, target, mode, why, now = new Date().toISOString()) {
  const f = join(dir, 'token_modes.json'); const cur = readJsonFile(f) || {}; const g = cur.modes?.all?.mode || '';
  if (!aiAllowed(g || 'careful', mode)) throw new Error(`全体のトークン設定 ${g || '未設定（既定 careful）'} のとき AI が付けてよいのは ${AI_RANGE[g || 'careful'].join('・')}`);
  if (!String(why || '').trim()) throw new Error('--why（理由 1 行）が要る。ダッシュボードと案件ページに出る');
  const ai = { ...(cur.ai || {}) }; ai[target] = { mode, at: now, why: String(why).trim(), under: g };
  writeFileSync(f, `${JSON.stringify({ note: cur.note || TOKEN_MODES_NOTE, modes: cur.modes || {}, ai }, null, 2)}\n`);
  return ai[target];
}
// AI が決める材料（token-plan）: 全体のトークン設定・AI が付けてよいトークン設定・案件ごとの今のトークン設定と決め手・人が選んだか・優先・締切・人待ち・今週の費用
export function tokenPlan(dir, c, now = new Date().toISOString()) {
  const gl = tokenStanceOf(dir, 'all', c); const tm = readJsonFile(join(dir, 'token_modes.json')) || {}; const g = tm.modes?.all?.mode || '';
  const cases = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'brief.yaml'))).map((d) => d.name) : [];
  let rows = []; try { rows = loadClaudeRows(dir, c, false); } catch { /* 無い */ } const ss = tokenSessions(dir);
  const out = cases.map((t) => {
    let b = {}; try { b = parseBrief(readFileSync(join(dir, t, 'brief.yaml'), 'utf8')) || {}; } catch { /* 読めない */ }
    const st = tokenStanceOf(dir, t, c); const stat = readJsonFile(join(dir, t, 'status.json')) || {}; const pl = readJsonFile(join(dir, t, 'plan.json')) || {};
    const qs = isList(pl.questions) ? pl.questions : []; let cost = null; try { cost = caseEffect(dir, t, rows, ss, c).cost; } catch { /* 無い */ }
    return { case: t, mode: st.rest ? 'rest' : st.mode, from: st.from, why: st.why || '', human: st.from === 'button', enabled: b.enabled !== false, priority: b.priority ?? null, deadline: b.deadline || '', waiting_human: qs.filter((q) => q.status === 'waiting' || q.status === 'asked').length, open: qs.filter((q) => q.status !== 'done').length, updated: stat.updated || stat.last_wake || '', cost };
  });
  return { global: gl.mode, global_from: gl.from, brake: gl.from === 'brake', range: AI_RANGE[g || 'careful'], under: g, cases: out };
}
// 全体のボタンが「ガンガン」なら自動ブレーキは切る（人が使うと決めた）。「だいじに」「つかうな」・未設定は room.json の brake_pct どおり
export function globalMode(dir) { const m = (readJsonFile(join(dir, 'token_modes.json')) || {}).modes?.all?.mode; return STANCES[m] ? m : null; }
// 自動ブレーキ 1 回: 見込みが上限以上ならオン。オンになった・解けたときだけファイルを書き、知らせる 1 行を返す（変わらなければ null）
export function tokenBrakeStep(dir, estimate, c, now) {
  const f = join(dir, 'token_mode.json'); const prev = readJsonFile(f); const was = prev && prev.on !== false ? prev.mode : null;
  const b = tokenBrake(estimate, estimate?.method !== 'slope' && globalMode(dir) === 'go' ? { ...c, brake_pct: null } : c); // 送った % の見込み（ペース調整）は全体のボタンがガンガンでも動く（2026-12-09 人の目標「リセットの前後 1 時間で使い切る」が上）。前の方法の見込みはガンガンなら切る
  if (b.on && b.mode !== was) { writeFileSync(f, `${JSON.stringify({ mode: b.mode, on: true, at: now, projected: b.projected, gap_h: b.gap_h ?? null, threshold: b.threshold, reason: b.reason }, null, 2)}\n`); return { ...b, line: `トークンのペース調整: ${b.reason}。全案件を「${STANCES[b.mode].name}」にした（知らせるだけ・ボタンより強い）` }; }
  if (!b.on && was) { rmSync(f); return { ...b, line: `トークンのペース調整を解いた: ${b.reason || `見込み ${b.projected ?? '不明'}%`}。案件ごとのトークン設定に戻った` }; }
  return { ...b, line: null };
}
// 余裕のときの案件の候補（2026-12-09 計画シート usage_suggest_20261209・人「週の前半は不要。週の後半から、使う側に入ったら提案」）:
//   週の後半で、ペース調整が「ガンガン」（リセットまでに使い切れない見込み）のときだけ、残りに収まる候補を 3 件まで選び、カード 1 枚（候補＋見送る）にする。1 日 1 枚まで
//   材料: System Issues・止めた案件・IDEA（まだ誰も拾っていないもの）・週のまとめの深掘り候補・トークン効率の見直し。目安の使用量（週の %）は SUGGEST_COST（room.json usage.suggest_cost で上書き）
export const SUGGEST_COST = { issues: 5, paused: 15, idea: 10, weekly: 8, tokens: 5 };
const SUGGEST_KIND = { issues: 'System Issues', paused: '止めた案件', idea: 'IDEA', weekly: '週のまとめ', tokens: '仕組みの改善' };
const shortTitle = (x, n = 24) => { const t = String(x || '').replace(/[`*#]/g, '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
export function suggestSources(dir, o = {}) {
  const out = []; const cost = { ...SUGGEST_COST, ...(o.cost || {}) };
  if (o.issues > 0) out.push({ kind: 'issues', title: `System Issues の ${o.issues} 件を片付ける`, cost: cost.issues });
  for (const d of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory()) : []) {
    const f = join(dir, d.name, 'brief.yaml'); if (!existsSync(f)) continue; const raw = readFileSync(f, 'utf8');
    const en = /^enabled:\s*false(.*)$/m.exec(raw); if (!en || /終え|完了/.test(en[1])) continue; // 止めた案件だけ（終えたものは出さない）
    let b = {}; try { b = parseBrief(raw) || {}; } catch { continue; }
    out.push({ kind: 'paused', title: `再開: ${shortTitle(b.goal, 22)}`, project: b.project || '', cost: cost.paused, ref: d.name });
  }
  const ideas = join(dir, 'ideas');
  for (const d of existsSync(ideas) ? readdirSync(ideas).sort().reverse() : []) {
    const f = join(ideas, d, 'note.md'); if (!existsSync(f)) continue; const t = readFileSync(f, 'utf8');
    if (!/^status:\s*new\s*$/m.test(t)) continue; const h = (/^#\s+(.+)$/m.exec(t) || [])[1]; if (!h) continue;
    out.push({ kind: 'idea', title: shortTitle(h.replace(/^P\d+\s+/, '')), project: (/^to:\s*(P\d+)/m.exec(t) || [])[1] || '', cost: cost.idea, ref: d });
  }
  const wk = o.weekly || join(dir, '..', '..', 'outputs', 'research', 'weekly');
  const last = existsSync(wk) ? readdirSync(wk).filter((x) => /^\d{4}-W\d{2}\.md$/.test(x)).sort().pop() : null;
  if (last) { const t = readFileSync(join(wk, last), 'utf8'); const sec = (/^##\s*深掘り候補\s*$([\s\S]*?)(?=^##\s|$(?![\s\S]))/m.exec(t) || [])[1] || '';
    sec.split('\n').map((l) => (/^\s*[-*]\s+(.+)$/.exec(l) || [])[1]).filter(Boolean).forEach((x) => out.push({ kind: 'weekly', title: `調べる: ${shortTitle(x, 22)}`, cost: cost.weekly, ref: last })); }
  out.push({ kind: 'tokens', title: 'トークン効率を見直す（重い作業を軽くする）', cost: cost.tokens });
  return out.filter((x) => !CARD_JARGON.test(x.title));
}
// 出すか・何を出すか。出さないときは { skip: 理由 }
export function suggestCard(estimate, brake, sources, o = {}) {
  const now = o.now || new Date().toISOString(); const t = Date.parse(now);
  if (!estimate || estimate.method !== 'slope' || !estimate.reset_at || !estimate.graph) return { skip: '送った % の見込みが無い' };
  const ws = Number(estimate.graph.ws); const end = Date.parse(estimate.reset_at);
  if (!(end > ws) || (t - ws) / (end - ws) < 0.5) return { skip: '週の前半（候補は週の後半から）' };
  if (!brake || brake.mode !== 'go') return { skip: '使い切る見込み（ペース調整がガンガンでない）' };
  const left = Math.max(0, 100 - Math.round(Number(estimate.projected)));
  const fit = sources.filter((x) => x.cost <= left); if (!fit.length) return { skip: `残り ${left}% に収まる候補が無い` };
  const pick = []; const order = ['issues', 'paused', 'idea', 'weekly', 'tokens'];
  for (const k of order) { const x = fit.find((y) => y.kind === k); if (x && pick.length < 3) pick.push(x); }
  for (const x of fit) if (pick.length < 3 && !pick.includes(x)) pick.push(x);
  const day = new Date(t + 9 * HOUR_MS).toISOString().slice(0, 10); const id = `p0-token-suggest-${day.replace(/-/g, '')}`;
  if (o.exists && o.exists(id)) return { skip: '今日はもう出した' };
  const use = pick.reduce((a, x) => Math.max(a, x.cost), 0);
  return { card: {
    id, from: 'P0 hub-duty', ask: `余りそうな使用量（目安 ${left}%）で始める案件を選ぶ`,
    options: [...pick.map((x) => x.title), '見送る'],
    then: [...pick.map((x) => `始める（目安 ${x.cost}%）。担当の統括が進め方を決めて立ち上げる`), '今日は何も足さない。明日また残りを見て出す'],
    recommended: 0, reason: '残りに収まり、効き目が大きい順に並べた',
    purpose: 'リセットまでに使い切れない分を、役に立つ案件に回すため',
    detail: pick.map((x, i) => `- 候補 ${i + 1}: ${SUGGEST_KIND[x.kind]}${x.project ? `（${x.project}）` : ''}・目安 ${x.cost}%`).join('\n'),
    brief: { now: [`リセットまでに ${Math.round(Number(estimate.projected))}% まで使う見込み`, `使い残しの目安は ${left}%`],
      issue: ['使い残した分は次の週に持ち越せない'],
      plan: ['残りに収まる候補を 3 件まで出す', '選んだものだけ始める（このカードが承認）'],
      effect: [`効果: 使い残し ${left}% のうち最大 ${use}% を使える`, '影響: カードは 1 日 1 枚まで'] },
    diagram: { base: 'screen-dashboard', focus: ['turn', 'idea'] }, chat: 'none', // 定期実行が出すのでチャットの判断カードは無い（答えは受け取り箱から P0 の統括へ届く）
    since: day, state: 'waiting' }, picks: pick, left };
}
const HOUR_MS = 3600000;
// 定期実行の間引き（全体のトークン設定で決める。定期実行そのものは書き換えない＝人の許可が要らない）。skip なら理由の 1 行、回すなら null
//   hub-duty: 毎時起き・奇数時は休み（T3）。つかうな のときは UTC 4 の倍数の時だけ回す（= 4 時間おき。間の回も休みの形で起きて割引を保つ）
export function tokenGate(dir, role, c, now) {
  const st = tokenStanceOf(dir, 'all', c); const h = new Date(now).getUTCHours();
  if (role === 'hub-duty' && st.mode === 'save' && h % 4 !== 0) return `間引き: 全体のトークン設定が「つかうな」（${STANCE_FROM[st.from]}）なので hub 当番は 4 時間おき。この回（UTC ${h} 時）は休む`;
  return null;
}
// 秘書の伝言の「トークン設定: …」（mail/<P>/*.md）。時刻は頭の at（無ければファイル名の日付）。秘書の写しの PR は自動でマージされるので、人の承認は要らない
export function stanceMailOf(dir) {
  const out = []; const mail = join(dir, 'mail'); if (!existsSync(mail)) return out;
  for (const P of readdirSync(mail)) { let fs = []; try { fs = readdirSync(join(mail, P)).filter((x) => x.endsWith('.md')); } catch { continue; }
    for (const f of fs) { const text = readFileSync(join(mail, P, f), 'utf8'); if (!/^\s*(?:[-*]\s*)?(?:トークン設定|構え)[:：]/m.test(text) || !parseTokenMode(text)) continue;
      const at = (/^at:\s*["']?([0-9T:\-+.Z ]{10,})/m.exec(text) || [])[1] || `${f.slice(0, 10)}T00:00:00Z`; if (Number.isNaN(Date.parse(at))) continue;
      out.push({ path: `mail/${P}/${f}`, at: new Date(Date.parse(at)).toISOString().replace(/\.\d{3}Z$/, 'Z'), text }); } }
  return out;
}
// ボタンの記録（target・mode）を token_modes.json に反映。同じ対象は新しい時刻のものが勝ち、今の記録より古い・同じ時刻は読み飛ばす。known = 受け付ける対象
export function applyTokenModes(dir, records, known, o = {}) {
  const f = join(dir, 'token_modes.json'); const cur = readJsonFile(f) || {}; const modes = { ...(cur.modes || {}) }; const done = []; const skipped = [];
  for (const r of records.slice().sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    const x = parseTokenMode(r.text);
    if (!x || !r.at) { skipped.push(`${r.path}: 形が違う`); continue; }
    if (!known(x.target)) { skipped.push(`${r.path}: ${x.target} は案件でもスレッドでもない`); continue; }
    if (modes[x.target]?.at && String(modes[x.target].at) >= String(r.at)) continue;
    modes[x.target] = { mode: x.mode, at: r.at }; done.push(`${x.target === 'all' ? '全体' : x.target}=${x.mode}`);
  }
  if (done.length && !o.dry) writeFileSync(f, `${JSON.stringify({ note: cur.note || TOKEN_MODES_NOTE, modes, ...(cur.ai ? { ai: cur.ai } : {}) }, null, 2)}\n`);
  return { done, skipped, file: { ...cur, modes } };
}
// トークン設定の記録（受け口のブランチ token_mode/*.md と秘書の mail の「トークン設定:」）を読む。rdir があればそのフォルダ（試し用）
export function tokenRecords(dir, ref = 'origin/review-replies', rdir = null) {
  const sub = `${sheetPlaces(dir).replies}token_mode/`; let recs = [];
  if (rdir) recs = (existsSync(join(rdir, 'token_mode')) ? readdirSync(join(rdir, 'token_mode')) : []).map((n) => ({ path: n, at: recordAt(n), text: readFileSync(join(rdir, 'token_mode', n), 'utf8') }));
  else {
    const run = (a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    recs = run(['ls-tree', '-r', '--full-tree', '--name-only', ref, '--', sub]).split('\n').filter(Boolean).slice(-50).map((n) => ({ path: n, at: recordAt(n), text: run(['show', `${ref}:${n}`]) }));
  }
  return [...recs, ...stanceMailOf(dir)];
}
export function tokenKnown(dir) { const reg = loadRegistry(dir); const codes = new Set(reg.projects.flatMap((p) => p.threads.map((t) => String(t.code || '').toLowerCase()).filter(Boolean))); return (t) => t === 'all' || codes.has(String(t).toLowerCase()) || (/^[\w.-]+$/.test(t) && existsSync(join(dir, t, 'brief.yaml'))); }
export const TOKEN_MODES_NOTE = 'ダッシュボードのボタンで選んだトークン設定（auto.mjs token-mode-apply が書く）。対象は案件の名前かスレッドの code。all は入口の「全体のトークン設定」。ai は AI が全体のトークン設定の範囲で付けた案件のトークン設定（token-ai。under はその時の全体のトークン設定）';
// 案件のトークンの効き目（案件ページ・turn）: セッションの費用を起床・マージ・済んだ問いで割り、lean_since（型を入れた日）の前後に分ける
export function caseEffect(dir, theme, rows, sessions, c) {
  const st = readJsonFile(join(dir, theme, 'status.json')) || {}; const pl = readJsonFile(join(dir, theme, 'plan.json')) || {};
  // 結び付け: ステータス・registry の session、行に書かれた case、行の名前に案件名（集める定期実行がセッションの題で書いた行）
  const ids = [...new Set([...sessions.filter((x) => x.case === theme && x.session).map((x) => x.session), ...(rows || []).filter((r) => r.case === theme || new RegExp(`(^|\\s)${theme.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(String(r.label || ''))).map((r) => r.session)])];
  const s = caseTokenStats(rows, ids, isList(st.wakes) ? st.wakes : [], (isList(st.merges) ? st.merges : []).map((m) => `${m.date}T12:00:00Z`), c.lean_since || '');
  const qs = isList(pl.questions) ? pl.questions : []; const done = qs.filter((q) => q.status === 'done').length;
  const cost = s.before.cost + s.after.cost;
  return { ...s, sessions: ids.length, cost: Math.round(cost * 100) / 100, done_questions: done, per_question: done ? Math.round((cost / done) * 100) / 100 : null };
}
const usd = (x) => (x === null || x === undefined ? '—' : `$${Number(x).toFixed(x >= 10 ? 0 : 1)}`);
const pctOf = (x) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`);
export const effectLines = (e) => (!e || !e.sessions ? ['効き目: まだ測れない（この案件のスレッドのステータスに session が無い）']
  : [`効き目: 合計 ${usd(e.cost)}・済んだ問い ${e.done_questions}（1 問あたり ${usd(e.per_question)}）`,
    ...(e.since ? [`型の前（〜${e.since.slice(0, 10)}）: 1 起床 ${usd(e.before.per_wake)}・1 マージ ${usd(e.before.per_done)}・Opus ${pctOf(e.before.opus_share)}`,
      `型の後: 1 起床 ${usd(e.after.per_wake)}・1 マージ ${usd(e.after.per_done)}・Opus ${pctOf(e.after.opus_share)}（起床 ${e.after.wakes} 回）`]
      : [`1 起床 ${usd(e.before.per_wake)}・1 マージ ${usd(e.before.per_done)}・Opus ${pctOf(e.before.opus_share)}`])]);
// Evaluator の機械で済む確かめ: 依頼・成果の md に `バッククォート` で書いたパスがあるか、中身が壊れていないか（JSON・JS・Python）。AI を使わない
export function precheck(root, text) {
  const paths = [...new Set([...String(text || '').matchAll(/`([^`\s]+\.[A-Za-z0-9]{1,6})(?::\d+)?`/g)].map((m) => m[1]).filter((x) => !/^https?:/.test(x) && !x.includes('<')))];
  const out = [];
  for (const rel of paths) {
    const f = resolve(root, rel); if (!existsSync(f)) { out.push({ path: rel, ok: false, why: '無い' }); continue; }
    const ext = extname(f).toLowerCase(); let why = '';
    try {
      if (ext === '.json') JSON.parse(readFileSync(f, 'utf8'));
      else if (['.mjs', '.js', '.cjs'].includes(ext)) execFileSync(process.execPath, ['--check', f], { stdio: ['ignore', 'ignore', 'pipe'] });
      else if (ext === '.py') execFileSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1],encoding="utf-8").read())', f], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) { why = String(e.stderr || e.message).split('\n').find((l) => l.trim()) || '壊れている'; }
    out.push({ path: rel, ok: !why, why: why || 'ある' });
  }
  return out;
}
// ---- 新しいプロジェクトを足す（add-project・2026-12-08 計画シート new_project_20261208）----
// 登録の置き場所（registry・room.json の pr_owners・fire.json・秘書向けの表・mail の箱）へ一度に書く。人が貼る文も作る。
// 承認は増やさない: 足すのは新しい P と rules の空の統括だけ（任せる範囲は広がらない）。--check が 0 なら AI がマージしてよい（delegation merge-add-project）
// always_ask は既にあるプロジェクトの統括の分を写す（無ければ最小の組）
export const NEW_PROJECT_ASK = ['.github/**', 'CLAUDE.md', '.claude/**', 'tools/**'];
export function addProjectEdits(texts, o) {
  const P = String(o.P || '').toUpperCase(); const err = [];
  if (!/^P\d+$/.test(P)) err.push(`番号は P<数字>（${o.P || '無い'}）`);
  if (!/^[a-z][a-z0-9-]*$/.test(String(o.name || ''))) err.push(`--name は英小文字とハイフン（例 ra-kas）`);
  if (!o.label) err.push('--label が無い（表示名。例「RA・KAS」）');
  const reg = JSON.parse(texts.registry || '{"projects":[]}');
  if ((reg.projects || []).some((p) => String(p.code).toUpperCase() === P)) err.push(`${P} は registry.json に既にある`);
  if (err.length) return { err };
  const out = {};
  const lead = (reg.projects || []).flatMap((p) => p.threads || []).find((t) => /-00$/.test(String(t.code || '')) && Array.isArray(t.rules?.always_ask));
  const ask = lead ? lead.rules.always_ask : NEW_PROJECT_ASK;
  reg.projects = [...(reg.projects || []), { id: o.name.replace(/-/g, '_'), code: P, name: o.name, label: o.label, ...(o.purpose ? { purpose: o.purpose } : {}),
    threads: [{ role: `${P} lead`, label: `${P} 統括`, code: `${P}-00`, kind: 'role', url: o.url || '', rules: { merge_without_asking: [], always_ask: ask, enabled: true, why: '新しいプロジェクト（任せることはまだ無い）' } }] }];
  out.registry = `${JSON.stringify(reg, null, 2)}\n`;
  const paths = (o.paths || []).filter(Boolean);
  if (texts.room && paths.length) { const lines = texts.room.split('\n'); let at = -1; lines.forEach((l, i) => { if (/^\s*\{\s*"project":\s*"P\d+",\s*"paths":/.test(l)) at = i; });
    if (at >= 0) { if (!/,\s*$/.test(lines[at])) lines[at] = `${lines[at].replace(/\s*$/, '')},`; lines.splice(at + 1, 0, `    { "project": "${P}", "paths": ${JSON.stringify(paths).replace(/","/g, '", "')} }`); out.room = lines.join('\n'); } }
  if (o.trigger) { const f = JSON.parse(texts.fire || '{}'); f[P] = o.trigger; out.fire = `${JSON.stringify(f, null, 2)}\n`; }
  if (texts.primer) { const lines = texts.primer.split('\n'); let at = -1; lines.forEach((l, i) => { if (/^\|\s*P\d+\s*\|/.test(l)) at = i; });
    if (at >= 0) { lines.splice(at + 1, 0, `| ${P} | ${o.label} | ${o.purpose || o.label} |`); out.primer = lines.join('\n'); } }
  out.seen = '';
  return { out, P };
}
// 登録の PR が「新しい P を足すだけ」か。base・head は { registry, room, fire, primer } の文
export function addProjectCheck(base, head, files) {
  const bad = []; const ok = new Set(['registry', 'room', 'fire', 'primer', 'keep']);
  for (const [k, f] of files) if (!ok.has(k)) bad.push(`${f}: 登録の置き場所ではない`);
  let added = [];
  try { const b = JSON.parse(base.registry || '{"projects":[]}'); const h = JSON.parse(head.registry || base.registry || '{"projects":[]}');
    const bc = new Set((b.projects || []).map((p) => p.code)); added = (h.projects || []).filter((p) => !bc.has(p.code));
    const same = (h.projects || []).filter((p) => bc.has(p.code)); if (JSON.stringify(same) !== JSON.stringify(b.projects || [])) bad.push('registry.json: 既にあるプロジェクトが変わっている');
    for (const p of added) { if (!/^P\d+$/.test(p.code)) bad.push(`registry.json: 番号が P<数字> でない（${p.code}）`); for (const t of p.threads || []) if ((t.rules?.merge_without_asking || []).length) bad.push(`registry.json: ${t.code} の merge_without_asking が空でない（任せる範囲が広がる）`); }
  } catch (e) { bad.push(`registry.json が読めない（${e.message}）`); }
  const codes = new Set(added.map((p) => p.code));
  // 受け取り箱の id だけを後から足す PR（new-project.md 手順 3）: registry に既にある P で、fire.json にまだ行が無い P を足すのは通す
  let regCodes = new Set(); try { regCodes = new Set((JSON.parse(head.registry || base.registry || '{"projects":[]}').projects || []).map((p) => p.code)); } catch { /* 上で誤りにした */ }
  let fireAdd = []; try { if (head.fire !== undefined) { const b = JSON.parse(base.fire || '{}'); fireAdd = Object.keys(JSON.parse(head.fire)).filter((k) => !(k in b)); } } catch { /* 下で誤りにする */ }
  const fireOnly = !codes.size && fireAdd.length && files.every(([k]) => k === 'fire') && fireAdd.every((k) => regCodes.has(k));
  if (fireOnly) fireAdd.forEach((k) => codes.add(k));
  if (!codes.size && files.length) bad.push('新しいプロジェクトが無い（受け取り箱の id だけなら、registry にある P の行を fire.json に足すだけにする）');
  if (head.room !== undefined) { try { const b = JSON.parse(base.room); const h = JSON.parse(head.room); const bo = b.pr_owners || []; const ho = h.pr_owners || [];
    const { pr_owners: _a, ...br } = b; const { pr_owners: _b, ...hr } = h; if (JSON.stringify(br) !== JSON.stringify(hr)) bad.push('room.json: pr_owners の外が変わっている');
    if (JSON.stringify(ho.slice(0, bo.length)) !== JSON.stringify(bo)) bad.push('room.json: 既にある持ち場が変わっている');
    for (const r of ho.slice(bo.length)) if (!codes.has(r.project)) bad.push(`room.json: 新しくない P の持ち場（${r.project}）`); } catch (e) { bad.push(`room.json が読めない（${e.message}）`); } }
  if (head.fire !== undefined) { try { const b = JSON.parse(base.fire || '{}'); const h = JSON.parse(head.fire); for (const k of Object.keys(h)) { if (k in b) { if (h[k] !== b[k]) bad.push(`fire.json: ${k} が変わっている`); } else if (!codes.has(k) || !/^trig_\w+$/.test(h[k])) bad.push(`fire.json: ${k} の足し方が違う（新しく足す P か、registry にある P だけ）`); } for (const k of Object.keys(b)) if (!(k in h)) bad.push(`fire.json: ${k} が消えた`); } catch (e) { bad.push(`fire.json が読めない（${e.message}）`); } }
  if (head.primer !== undefined) { const bl = (base.primer || '').split('\n'); const hl = head.primer.split('\n'); const extra = hl.filter((l, i, a) => a.indexOf(l) === i && !bl.includes(l));
    if (hl.length - bl.length !== extra.length || bl.some((l) => !hl.includes(l))) bad.push('secretary_primer.md: 行を足す以外の変更がある');
    for (const l of extra) if (!/^\|\s*P\d+\s*\|/.test(l)) bad.push(`secretary_primer.md: プロジェクトの表の行でない（${l.slice(0, 30)}）`); }
  return bad;
}
// 人に渡す 1 枚（プロジェクト指示と最初の 1 文）
export function addProjectSheet(dir, P, name, label) {
  return [`# ${P} ${name}（${label}）を立てる — 人の作業`, '',
    `1. claude.ai でプロジェクトを作る。名前「${P} ${name}」、リポジトリはこのリポジトリ（tazuna の入ったもの）を付ける。`, '',
    '2. プロジェクト指示に貼る:', '---- ここから ----',
    `${P} ${name}（${label}）の統括。最初に .claude/skills/tazuna-auto/roles/project-lead.md を読み、そのとおりに動く。受け渡し場所は ${dir}/（地図は ${dir}/README.md）。`, '---- ここまで ----', '',
    '3. 最初のスレッドに貼る（1 文）:', '---- ここから ----',
    `${dir}/ops/new-project.md を読み、${P} ${name}（${label}）を立ち上げて`, '---- ここまで ----', '',
    'このあと AI が進め、鍵を入れる手順（約 3 分）をカードで出す。最後に推進計画のカードに答えると自律研究が始まる。', ''].join('\n');
}
export function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const flags = new Set(['--off', '--on', '--only', '--edited', '-m', '--message', '--project', '--every', '--dir', '--run', '--targets', '--triggers', '--today', '--out', '--config', '--request', '--merged', '--now', '--context', '--root', '--records', '--path', '--to', '--prev', '--snap', '--answer', '--reset', '--host', '--port', '--replies-dir', '--ref', '--prefix', '--fallback', '--verify-url', '--reply', '--name', '--label', '--paths', '--trigger', '--purpose', '--url', '--case']);
  const rest = argv.filter((a, i) => !flags.has(a) && !flags.has(argv[i - 1]));
  const [cmd, theme, ...files] = rest;
  const dir = opt('--dir') || DEFAULT_DIR;
  const today = opt('--today') || new Date().toISOString().slice(0, 10);
  if (cmd === 'room') {
    try {
      const out = opt('--out') || join(dir, 'room.html');
      // 浅い clone ではマージ済みの PR を git の履歴から拾えず、答え済みのカードが畳まれない（2026-11-28 に 11 件残った）。履歴を足してから作る
      let shallow = false; // git でないフォルダは黙って通す
      try { shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true'; } catch { /* git が無い */ }
      if (shallow) { try { execFileSync('git', ['fetch', '-q', '--unshallow', 'origin'], { cwd: dir, stdio: 'ignore', timeout: 120000 }); console.error('浅い clone だったので履歴を取った（マージ済みの PR を拾うため）'); } catch { console.error('⚠ 浅い clone のまま（履歴を取れなかった）。マージ済みの PR のカードが残ることがある'); } }
      const n = buildRoom(dir, out, opt('--config'), today, opt('--merged'), opt('--now'));
      console.log(`✓ ${out} を書きました（${Math.round(n / 1024)} KB）。ブラウザで開いてください`);
      return 0;
    } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'turn') { // 起きたらこれ 1 本（2026-12-04 auto_tokens）: answers --apply → check → next → wake --record をまとめ、モデルと作り直すかを足して短く出す。AI はこの出力だけ読む
    if (!theme) { console.error('使い方: auto.mjs turn <テーマ> [--context <今の文脈のトークン数>] [--no-record]'); return 2; }
    const self = fileURLToPath(import.meta.url);
    const run = (args) => { try { return execFileSync(process.execPath, [self, ...args, '--dir', dir, '--today', today], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return String(e.stdout || ''); } };
    const keep = (s, re, n) => s.split('\n').filter((l) => re.test(l)).slice(0, n);
    const ans = run(['answers', theme, '--apply']); const chk = run(['check', theme]); const nxt = run(['next', theme]);
    const wk = run(['wake', theme, ...(argv.includes('--no-record') ? [] : ['--record'])]);
    const L = [`■ ${theme} の今回（${today}）`];
    L.push(...keep(ans, /^✓/, 3));
    L.push(...keep(chk, /^(✗|■|予算の残り|✓)/, 3));
    L.push(...keep(nxt, /^(◆|→|■)/, 4));
    L.push(...keep(wk, /^予約/, 1));
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {});
    const st = tokenStanceOf(dir, theme, c);
    if (st.rest) L.push(`休む（AI の判断: ${st.why || '理由なし'}）。この回は進めず、ステータスに「休み中」と書いて終わる`);
    let bm = null; try { bm = parseBrief(readFileSync(join(dir, theme, 'brief.yaml'), 'utf8')).models; } catch { /* 無い */ }
    const m = autoModels(st.mode, bm);
    L.push(`モデル（トークン設定 ${STANCES[st.mode].name}）: ${Object.entries(m).map(([k, v]) => `${AUTO_ROLES[k]} ${v}`).join('・')}。研究・Evaluator・説明者（作る）は Agent ツールのサブエージェントに model を付けて出し、要約 5 行だけ受け取る`);
    let rows = []; try { rows = loadClaudeRows(dir, c, false); } catch { /* 無い */ }
    const ss = tokenSessions(dir); const ctxArg = Number(opt('--context'));
    const mine = [...ss.filter((x) => x.case === theme).map((x) => x.session), ...rows.filter((r) => r.case === theme || String(r.label || '').split(/\s+/).includes(theme)).map((r) => r.session)];
    const last = rows.filter((r) => mine.includes(r.session)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).pop();
    const ctx = Number.isFinite(ctxArg) && ctxArg > 0 ? ctxArg : Number(last?.context || 0);
    const man = (x) => `${Math.round(x / 10000)} 万トークン`;
    L.push(ctx > c.fat_tokens ? `作り直す: 文脈 ${man(ctx)} > ${man(c.fat_tokens)}。要点をステータスに書き、統括に新しいスレッドを頼んで引き継ぐ` : `作り直さない（文脈 ${ctx ? man(ctx) : '不明'}・上限 ${man(c.fat_tokens)}）`);
    try { L.push(...effectLines(caseEffect(dir, theme, rows, ss, c)).slice(0, 1)); } catch { /* 読めない */ }
    console.log(L.join('\n'));
    return /^✗/m.test(chk) ? 1 : 0;
  }
  if (cmd === 'precheck') { // precheck <md…>: Evaluator の前に、成果の md に書いたファイルがあるか・壊れていないかを AI を使わずに確かめる。0 = 全部 ✓
    const mds = [theme, ...files].filter(Boolean);
    if (!mds.length) { console.error('使い方: auto.mjs precheck <依頼か成果の md…> [--root <リポジトリ>]'); return 2; }
    const root = opt('--root') || '.'; let bad = 0; let n = 0;
    for (const md of mds) {
      if (!existsSync(md)) { console.log(`✗ ${md}: 無い`); bad++; continue; }
      for (const r of precheck(root, readFileSync(md, 'utf8'))) { n++; if (!r.ok) bad++; console.log(`${r.ok ? '✓' : '✗'} ${r.path}: ${r.why}`); }
    }
    console.log(n ? `${n - bad}/${n} が通った（中身の正しさは Evaluator が読む）` : '確かめるパスが無い（md に `パス` で書く）');
    return bad ? 1 : 0;
  }
  if (cmd === 'wake') { // 止まらずに進む案件の次の起床。--record で今を status.json の wakes に足す。0 = 予約する／1 = 予約しない
    if (!theme) { console.error('使い方: auto.mjs wake <テーマ> [--record] [--now ISO]'); return 2; }
    const { brief, plan, status } = load(dir, theme);
    const now = opt('--now') || new Date().toISOString();
    const r = lint(brief, plan, status, opt('--now') ? now.slice(0, 10) : today); // --now を渡したら日数もその日で数える（試験が回す日で変わらない）
    if (files.includes('--record')) { status.wakes = [...(isList(status.wakes) ? status.wakes : []), now].slice(-50); writeFileSync(join(dir, theme, 'status.json'), JSON.stringify(status, null, 2) + '\n'); }
    // 人待ちだけで止まっているときも予約する（答えを読みに起きる。聞いたターンで予約しないと、答えても再開しない）
    if (r.errors.length || r.stops.length > r.waitStops) { console.log(`予約しない: ${[...r.errors, ...r.stops][0]}（止まる理由を人へ 1 つにまとめて伝える）`); return 1; }
    const w = wakePlan(brief.keep_going, status.wakes, now);
    console.log(w.book ? `予約する: ${w.at}（${w.why}）` : `予約しない: ${w.why}`);
    if (w.book) console.log(`起きたらまず答えを読む: auto.mjs inbox <プロジェクト>（カード・ダッシュボードのボタン・計画シート）→ 答えがあれば waiting_human から外して decisions に 1 行 → auto.mjs next ${theme}`);
    return w.book ? 0 : 1;
  }
  if (cmd === 'explained') { // 常駐説明者が書いた記録: explained <テーマ> "<何を書いたか>"。status.json の explained と wakes に今を足し、次の起床を出す（2026-11-29 計画シート autonomy_log_20261129）
    const what = files.filter((x) => !x.startsWith('--') && x !== opt('--now')).join(' ').trim();
    if (!theme || !what) { console.error('使い方: auto.mjs explained <テーマ> "<何を書いたか（1 行）>" [--now ISO]'); return 2; }
    const { brief, status } = load(dir, theme);
    const now = opt('--now') || new Date().toISOString();
    status.explained = [...(isList(status.explained) ? status.explained : []), { at: now, what: short(what, 120) }].slice(-50);
    status.wakes = [...(isList(status.wakes) ? status.wakes : []), now].slice(-50);
    writeFileSync(join(dir, theme, 'status.json'), JSON.stringify(status, null, 2) + '\n');
    const w = wakePlan(brief.keep_going, status.wakes, now);
    console.log(`✓ 記録した（${noticeAt(now)}）。${w.book ? `次に起きる: ${w.at}` : `予約しない: ${w.why}`}`);
    return 0;
  }
  if (cmd === 'patrol') { // 見回り 1 回: 見つけた記録（--records <JSON 一覧 [{ path, at }]>。無ければ 0 件）を patrol.json に足し、last_run を今にする
    try {
      const now = opt('--now') || new Date().toISOString();
      if (!Number.isFinite(ms(now))) { console.error('誤り: --now は ISO の時刻'); return 2; }
      const rf = opt('--records'); let found = [];
      if (rf) { const v = JSON.parse(readFileSync(rf, 'utf8')); found = isList(v) ? v : isList(v?.records) ? v.records : null; if (!found) { console.error('誤り: --records は [{ "path", "at" }] の一覧'); return 2; } }
      const prev = loadPatrol(dir);
      if (prev.errors.length) { prev.errors.forEach((e) => console.error(`誤り: ${e}`)); return 1; }
      const r = mergePatrol(prev, found, now);
      mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'patrol.json'), patrolJson(r.patrol));
      r.errors.forEach((e) => console.log(`✗ ${e}`));
      const open = r.patrol.records.filter((x) => !x.handed);
      console.log(`✓ 見回りを記録した（${now}）。新しい記録 ${r.added} 件・まだ渡していない記録 ${open.length} 件`);
      open.forEach((x) => console.log(`■ ${x.path}${recordCard(x.path) ? `（カード ${recordCard(x.path)}）` : ''}`));
      return r.errors.length ? 1 : 0;
    } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'ledger-put') { // 秘書の台帳をその場で書き直す: ledger-put --text <説明文のファイル> --commit "<%cI> <%h>" [--repo <owner/repo>]。鍵・台帳が無ければ何もしない（0 で終わる）。書けなかった時だけ 1
    const tf = opt('--text'); if (!tf || !existsSync(tf)) { console.error('使い方: node auto.mjs ledger-put --text <説明文のファイル> --commit "<%cI> <%h>" [--repo <owner/repo>]'); return 2; }
    const r = ledgerPut(readFileSync(tf, 'utf8'), { commit: opt('--commit') || '', repo: opt('--repo') || '' });
    if (r.ok) { console.log(`✓ 秘書の台帳を書き直した（${r.at || '今'}）`); return 0; }
    if (r.skip) { console.log(`- 台帳はその場で書かない: ${r.skip}`); return 0; }
    console.log(`✗ ${r.error}（定期の写しが次の回に写す）`); return 1;
  }
  if (cmd === 'ledger') { // 写しを確かめた印（台帳を書く役が毎回。変わらなかった回も残す）
    const now = opt('--now') || new Date().toISOString();
    const prev = loadPatrol(dir);
    const r = markLedger(prev, opt('--name'), opt('--source'), opt('--copied'), now, { label: opt('--label'), source_at: opt('--source-at'), input_at: opt('--input-at') });
    if (r.error) { console.error(`誤り: ${r.error}`); return 1; }
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'patrol.json'), patrolJson(r.patrol));
    const ok = sameSha(opt('--source'), opt('--copied'));
    console.log(`${ok ? '✓' : '✗'} 台帳「${opt('--name')}」を確かめた（${now}）。元 ${String(opt('--source')).slice(0, 7)}・写し ${String(opt('--copied') || 'なし').slice(0, 7)}${ok ? '' : '（追いついていない）'}`);
    return ok ? 0 : 1;
  }
  if (cmd === 'ledger-note') { // 秘書が読む「台帳の確認時刻」の本文を出す（書き換えない）
    process.stdout.write(ledgerNote(loadPatrol(dir).ledgers, opt('--now') || new Date().toISOString())); return 0;
  }
  if (cmd === 'patrol-hand') { // 記録を担当へ渡した印を付ける
    const now = opt('--now') || new Date().toISOString();
    const prev = loadPatrol(dir);
    if (!prev.exists) { console.error('誤り: patrol.json が無い（先に patrol）'); return 1; }
    const r = handPatrol(prev, opt('--path'), opt('--to'), now);
    if (r.error) { console.error(`誤り: ${r.error}`); return 1; }
    writeFileSync(join(dir, 'patrol.json'), patrolJson(r.patrol));
    console.log(`✓ ${opt('--path')} を ${opt('--to')} へ渡した（${now}）`);
    return 0;
  }
  if (cmd === 'duty') { // hub 当番の決まった処理: 拾う・担当の code を付ける・止まりを数える。AI は結果の JSON を見て PR と配信だけ行う。終わりのコード 0
    const ref = opt('--ref') || 'origin/review-replies'; const prefix = opt('--prefix'); // 既定は受け口のブランチ全体（記録の名前の形だけで拾う）
    const refOk = loadSetup(dir).answers.receiver === 'server' && ['local', 'workstation'].includes(loadSetup(dir).answers.dashboard) && !opt('--ref') ? true : ensureRemoteRef(dir, ref);
    const su = loadSetup(dir); const localMode = !opt('--ref') && su.answers.receiver === 'server' && ['local', 'workstation'].includes(su.answers.dashboard);
    let found = []; if (opt('--replies-dir') || localMode) found = localReplies(dir, opt('--replies-dir')); else try { found = execFileSync('git', ['ls-tree', '-r', '--full-tree', '--name-only', ref, ...(prefix ? [prefix] : [])], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter((x) => /\/\d{8}T\d{6}Z_[^/]+$/.test(x)).map((path) => ({ path })); } catch { /* 受け口が無ければ 0 件 */ }
    const readRec = (p) => (opt('--replies-dir') || localMode ? readFileSync(join(opt('--replies-dir') || join(dir, LOCAL, 'replies'), p), 'utf8') : execFileSync('git', ['show', `${ref}:${p}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    const ideasAdded = importIdeas(dir, found.map((x) => x.path), readRec);
    const inp = auditInputs(dir, today); const now = nowFor(opt('--now'), today);
    const r = dutyRun(inp.patrol, found, { now, approvals: inp.approvals, registry: inp.registry, fallback: opt('--fallback') });
    if (r.ran) writeFileSync(join(dir, 'patrol.json'), patrolJson(r.patrol));
    const answerMails = []; { const cards = [...(inp.approvals?.waiting || []), ...(inp.approvals?.decided || [])];
      for (const h of r.handed) { const id = recordCard(h.path); const c = cards.find((x) => x.id === id) || {}; let rc = ''; let rn = ''; try { const t = readRec(h.path); rc = recordChose(t); rn = recordNote(t); } catch { /* 記録が読めなければカードの答え */ } const note = rn || c.note || ''; const m = answerMail(dir, { id, chose: rc || c.chose, note, merge: !!(note && c.pr && c.merge_on === (rc || c.chose)), ask: c.ask, record: h.path, to: h.to, thread: c.thread, now }); if (m) answerMails.push(m); } } // 答えは記録から（カードはまだ waiting で chose が無い。2026-12-07 本文が「?」）
    const lapses = openLapses(audit({ ...inp, patrol: r.patrol, now, openPrs: ghOpenPrs(dir, now) }));
    const ring = ringOf(r.handed, inp.registry);
    const mr = mailRing(inp.mail, r.patrol, inp.registry, now); // 鳴らし忘れの保険（1 時間読まれない依頼の宛先を鳴らし直す）
    if (mr.files.length) { r.patrol = { ...r.patrol, mail: { rung: { ...(r.patrol.mail?.rung || {}), ...Object.fromEntries(mr.files.map((f) => [f, now])) } } }; r.ran = true; writeFileSync(join(dir, 'patrol.json'), patrolJson(r.patrol)); }
    for (const x of mr.ring) if (!ring.some((y) => y.project === x.project)) ring.push(x);
    const todo = [liveDue(inp.live, inp.threads, inp.registry, now, inp.kind), ...ledgerDue(r.patrol, now)].filter(Boolean);
    console.log(JSON.stringify({ todo, ran: r.ran, answer_mail: answerMails, ideas_added: ideasAdded, ideas_removed: ideasAdded.removed || [], mail_rung: mr.files, ref_ok: refOk, patrol_changed: r.ran, added: r.added, handed: r.handed, ring, lapses: lapses.length, lapse_kinds: [...new Set(lapses.map((x) => x.kind))] }));
    return 0;
  }
  if (cmd === 'triggers') { // 定期実行の点検: list_triggers の結果（JSON）を operations.json と照らす。✗ か消す物があれば 1
    const f = argv[1]; if (!f || !existsSync(f)) { console.log('使い方: auto.mjs triggers <list_triggers の結果.json> --dir <hub>（all_in_account: true で全ページを 1 つの配列か { data: [] } に）'); return 2; }
    const ops = loadOps(dir); let v; try { v = JSON.parse(readFileSync(f, 'utf8')); } catch { console.log(`✗ ${f} が JSON として読めない`); return 2; }
    const list = Array.isArray(v) ? v : (v.data || []);
    const codes = (loadRegistry(dir).projects || []).map((p) => p.code).filter(Boolean);
    const r = triggerCheck(ops, list, codes);
    if (argv.includes('--json')) console.log(JSON.stringify(r, null, 1)); else process.stdout.write(triggerText(r));
    return ops.errors.length || r.ng.length || r.drop.length ? 1 : 0;
  }
  if (cmd === 'ops') { // 運用の宣言の点検: 役ごとの最終実行と止まり。止まりがあれば 1
    const ops = loadOps(dir); if (!ops.exists) { console.log(`operations.json が無い（${dir}）。auto.mjs bootstrap --dir ${dir} --init でひな形を置く`); return 1; }
    const pt0 = loadPatrol(dir); const th0 = loadThreads(dir);
    const st = opsStatus(ops, { dir, patrol: pt0, answered: answeredFor(dir, pt0, loadApprovals(dir), th0), threads: th0, registry: loadRegistry(dir), now: nowFor(opt('--now'), today) });
    if (argv.includes('--json')) console.log(JSON.stringify(st, null, 1)); else process.stdout.write(opsText(ops, st));
    return ops.errors.length || st.some((d) => d.lapse) ? 1 : 0;
  }
  if (cmd === 'setup') { // 立ち上げ: 状態遷移で 1 問ずつ聞き、答えたら setup.json・room.json を書き、配置を確かめる。--check は ✗ があれば 1
    const flow = loadFlow(); const cur = loadSetup(dir);
    if (cur.errors.length) { cur.errors.forEach((e) => console.log(`✗ ${e}`)); return 1; }
    const prev = { ...cur.answers }; // 書き出しで「選び直したか」を見るため
    const det = detectAnswers(dir, flow, cur.answers); cur.answers = det.answers; // 0 いまを調べる（まだ答えの無い状態だけ埋める）
    const ver = (() => { try { return readFileSync('tools/tazuna/VERSION', 'utf8').trim(); } catch { return '?'; } })();
    const env = `tazuna ${ver}・Node ${process.versions.node}・${dir}/setup.json ${cur.exists ? 'あり' : 'なし'}・operations.json ${existsSync(join(dir, 'operations.json')) ? 'あり' : 'なし'}`;
    let changed = false;
    if (opt('--reset')) { delete cur.answers[opt('--reset')]; changed = true; }
    for (const kv of String(opt('--answer') || '').split(',').filter(Boolean)) {
      const [k, v] = kv.split('='); const r = answer(flow, cur.answers, k.trim(), String(v || '').trim());
      if (r.error) { console.log(`✗ ${r.error}`); return 2; }
      cur.answers = r.answers; changed = true;
    }
    if (argv.includes('--defaults')) {
      // 統括・担当の問い（leads）に答えていない古い入れ方で、ダッシュボードが手元のサーバーなら、★ の claude-ai でなくアプリのセッション（local）を入れる
      //   （2026-12-22 別 PC の報告: 上げたときに claude-ai が入り、ローカル型なのにクラウド型の手順書が置かれた）
      if (!cur.answers.leads && ['local', 'workstation'].includes(cur.answers.dashboard)) cur.answers = { ...cur.answers, leads: 'local' };
      cur.answers = withDefaults(flow, cur.answers); changed = true;
    }
    const finish = () => { // 書き出す → 確かめる（--preview は書かずに変わるものだけ）
      const dry = argv.includes('--preview');
      const { places, changes } = writeSetup(dir, flow, cur, { prev, dry });
      if (dry) { process.stdout.write(`\n## 変わるもの（--preview・まだ書いていない）\n${changes.length ? changes.map((c) => `・${c.file}　${c.what}`).join('\n') : '・なし'}\n`); return null; }
      let ops = null;
      if (cur.answers.use === 'auto') { // 運用の宣言のひな形を置く（あれば触らない）。貼る文は bootstrap が出す
        const tpl = join(SKILL_DIR, 'templates'); mkdirSync(join(dir, 'ops'), { recursive: true });
        if (!existsSync(join(dir, 'operations.json'))) writeFileSync(join(dir, 'operations.json'), readFileSync(join(tpl, 'operations.json')));
        syncHubTemplates(dir, undefined, { kind: runPattern(dir, { root: gitRoot(dir) }).kind }).forEach((x) => console.log(x));
        ops = loadOps(dir);
      }
      const st = placeStatus(places, { dir, patrol: loadPatrol(dir), threads: loadThreads(dir), server: cur.server });
      process.stdout.write(`\n## 変えたもの\n${changes.length ? changes.map((c) => `・${c.file}　${c.what}`).join('\n') : '・なし'}\n`);
      if (JSON.stringify(prev) !== JSON.stringify(cur.answers)) forgetChecks(dir); // 答えを変えた: 運用の機能は前の答えでの記録なので「前は動いていた」に数えない
      if (!process.env.TAZUNA_NO_TRY) { // 書いたら、その場で小さく動かして「使える・足りない」を出す（上げる時は install.mjs が最後に 1 回だけ回す）
        console.log('\n## 試す（この環境で動くか。AI は使わない）'); spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'features', '--dir', dir, '--try'], { stdio: 'inherit', timeout: 600000 });
        console.log(`\n人がすること（定期実行・サーバー・秘書の入れ方）の全文: node .claude/skills/tazuna-auto/bin/auto.mjs setup --dir ${dir} --todo`);
      }
      return st;
    };
    if (argv.includes('--ask')) { // 端末で 1 問ずつ番号を選ぶ（Enter は ★推奨）
      for (let st = nextState(flow, cur.answers); st; st = nextState(flow, cur.answers)) {
        process.stdout.write(setupText(flow, cur, env, dir, det.notes)); det.notes = [];
        if (st.type === 'text') { process.stdout.write('文字（Enter で既定）> '); const t = readLine().trim() || st.default; const r = answer(flow, cur.answers, st.id, t); cur.answers = r.answers || answer(flow, cur.answers, st.id, st.default).answers; console.log(cur.answers[st.id]); continue; }
        process.stdout.write('番号（Enter で ★）> ');
        const os = optionsFor(st, dir); const n = Number(readLine().trim()); const o = os[n - 1] || os.find((x) => x.id === st.default) || os[0];
        cur.answers = answer(flow, cur.answers, st.id, o.id).answers; console.log(o.label);
      }
      finish(); return 0;
    }
    if (argv.includes('--todo')) { process.stdout.write(todoText(cur.answers, cur.server, dir, cur.answers.use === 'auto' ? loadOps(dir) : null, cronText)); return 0; } // 人がすることの全文
    if (argv.includes('--check')) {
      const st = placeStatus(cur.places, { dir, patrol: loadPatrol(dir), threads: loadThreads(dir), server: cur.server });
      if (argv.includes('--json')) console.log(JSON.stringify(st, null, 1)); else process.stdout.write(cur.exists ? placeText(st) : `setup.json が無い。auto.mjs setup --dir ${dir} で立ち上げる\n`);
      return !cur.exists || st.some((x) => x.lapse) ? 1 : 0;
    }
    if (argv.includes('--json')) { console.log(JSON.stringify({ answers: cur.answers, next: nextState(flow, cur.answers), states: activeStates(flow, cur.answers).map((x) => x.id) }, null, 1)); return 0; }
    process.stdout.write(setupText(flow, cur, env, dir, det.notes));
    if ((changed || argv.includes('--write') || argv.includes('--preview')) && !nextState(flow, cur.answers)) finish();
    else if (changed && !argv.includes('--preview')) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'setup.json'), `${JSON.stringify({ answers: cur.answers, server: cur.server, places: cur.places, ...(cur.explain_paths ? { explain_paths: cur.explain_paths } : {}), ...(cur.features_off ? { features_off: cur.features_off } : {}) }, null, 2)}\n`); }
    return 0;
  }
  if (cmd === 'link-repo') { // 別のリポジトリのセッションへ台帳の道具をつなぐ: link-repo <そのリポジトリ> [--project P2]
    const repo = resolve(theme || ''); if (!existsSync(join(repo, '.git'))) { console.log(`✗ ${repo} は git のリポジトリでない`); return 1; }
    const r = linkRepo(repo, resolve(dir), fileURLToPath(import.meta.url), String(opt('--project') || '').toUpperCase());
    if (r.changed) writeFileSync(r.file, r.text); console.log(`${r.changed ? '✓' : '・'} ${r.file} の印（tazuna:link）の間${r.changed ? 'を書いた' : 'は今のまま'}。そのリポジトリのセッションはこれで台帳の道具を絶対パスで呼べる`); return 0;
  }
  if (cmd === 'land') { // 1 台完結の PC で変更を入れる: land -m "<文>" <ファイル…>（自動の種類は検査して main へ・それ以外は別ブランチ＋カード）
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim(); const msg = opt('-m') || opt('--message');
    const fs0 = argv.slice(argv.indexOf('land') + 1).filter((x, i, a) => !x.startsWith('-') && !['-m', '--message', '--dir'].includes(a[i - 1])).map((f) => resolve(f));
    if (!msg || !fs0.length) { console.log('使い方: land --dir <hub> -m "<文>" <ファイル…>'); return 2; }
    const plan = landPlan(top, dir, fs0); if (!plan.items.length) { console.log('・変わったファイルが無い'); return 0; }
    if (plan.auto) { const bad = landChecks(top, dir, plan); if (bad.length) { console.log(`✗ 自動の種類だが検査が落ちた（直してからもう一度）:\n  ${bad.join('\n  ')}`); return 1; }
      const r = commitRetry(top, msg, plan.items.map((x) => join(top, x.file))); console.log(r.ok ? `✓ 自動でマージしてよい種類（${[...new Set(plan.items.map((x) => x.kind))].join('・')}）。検査を通して main にコミットした` : `✗ ${r.error}`); return r.ok ? 0 : 1; }
    const r = landBranch(top, plan.items.map((x) => x.file), msg); if (!r.ok) { console.log(`✗ ${r.error}`); return 1; }
    console.log(`・人に聞く変更（${plan.other.slice(0, 3).join('・')}${plan.other.length > 3 ? ' ほか' : ''}）。ブランチ ${r.branch} にコミットし、作業ツリーからは外した`);
    console.log(`次: カードを出す（approvals/<id>.json に "branch": "${r.branch}", "sha": "${r.sha}", "merge_on": "<入れる選択肢>"）。人がボタンで押すと手元のサーバーが main へ入れてブランチを消す`); return 0;
  }
  if (cmd === 'commit') { // コミット（ほかのセッションの書き込み中は待って入れ直す）: commit -m "<文>" [ファイル…]
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim(); const msg = opt('-m') || opt('--message');
    if (!msg) { console.log('使い方: commit --dir <hub> -m "<文>" [ファイル…]'); return 2; }
    const fs0 = argv.slice(argv.indexOf('commit') + 1).filter((x, i, a) => !x.startsWith('-') && !['-m', '--message', '--dir'].includes(a[i - 1])).map((f) => resolve(f));
    const r = commitRetry(top, msg, fs0); console.log(r.ok ? `✓ コミットした${r.tries > 1 ? `（${r.tries} 回目）` : ''}` : `✗ ${r.error}`); return r.ok ? 0 : 1;
  }
  if (cmd === 'serve-autostart') { // ダッシュボードのサーバーをログオン時に起こすスクリプトを <hub>/.local/ に書き、登録の 1 行を出す（登録は人。OS の設定のため）
    let root = '.'; try { root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* git なし */ }
    const su = loadSetup(dir); const r = serveAutostart(dir, { root, host: opt('--host') || (su.answers.dashboard === 'workstation' ? '0.0.0.0' : ''), port: opt('--port') || '', replies: argv.includes('--replies') });
    mkdirSync(dirname(r.file), { recursive: true }); writeFileSync(r.file, r.text); if (!/\.cmd$/.test(r.file)) { try { execFileSync('chmod', ['+x', r.file]); } catch { /* 無くてもよい */ } }
    console.log(`✓ ${r.file} を書いた（ダッシュボードのサーバー${argv.includes('--replies') ? 'と受け口の見張り' : ''}を、セッションと関係なく動かす）`);
    console.log(`次（人が 1 回）: ログオン時に起こすよう登録する\n  ${r.register}\n確かめる: ${r.check}　（今すぐ立てるなら ${r.file} を 1 回開く）`); return 0;
  }
  if (cmd === 'serve') { // 手元のサーバー: /room/（ダッシュボード・1 分ごとに作り直す）・/sheets/（server.sheets）・POST /api/reply（.local/replies/ へ）
    const cur = loadSetup(dir); const host = opt('--host') || cur.server.host; const port = Number(opt('--port') || cur.server.port);
    const srv = serve({ dir, host, port, server: { host, port }, build: (o) => buildRoom(dir, o, opt('--config'), new Date().toISOString().slice(0, 10)), onEnv: (v) => new Promise((done) => { const c = envCommand(v, dir); if (!c) return done({ ok: false, error: '知らない操作' }); execFile(process.execPath, [fileURLToPath(import.meta.url), ...c], { timeout: 600000, encoding: 'utf8', windowsHide: true, env: { ...process.env, TAZUNA_NO_TRY: '1' } }, (e, out) => done(e && (e.code !== 1 || v.do === 'answer') ? { ok: false, error: String(out || e.message).trim().split('\n').pop().slice(0, 200) } : { ok: true })); }), onRecord: () => deliverPending(dir), onApproval: (text, path) => { markDelivered(dir, path); return deliverLocal(dir, applyApproval(dir, `---\nlocal: 1\n---\n\n${text}\n`, path, '', new Date().toISOString(), true)); } }); // 押した答えはその場でカードを決め、担当のプロジェクトの箱へ答えを置き、担当のアプリのセッションへ名前で送る
    srv.on('listening', () => console.log(`✓ http://${host === '0.0.0.0' ? (cur.server.name || '<この PC の名前>') : host}:${port}/room/ を開く（止めるのは Ctrl+C）。入れる PC: この PC${(cur.server.allow || []).length ? `・${cur.server.allow.join('・')}` : 'だけ'}`));
    srv.on('error', (e) => { console.error(`立てられなかった: ${e.message}`); process.exit(1); });
    // 道具が上がったら自分で立ち直る（2026-12-22 別 PC の報告: 上げてもダッシュボードが古い。サーバーは立てた時の道具のまま画面を作っていた）
    const code0 = toolCode(); const mark = () => { try { writeFileSync(join(dir, LOCAL, 'serve.json'), `${JSON.stringify({ pid: process.pid, code: code0, at: new Date().toISOString() })}\n`); } catch { /* 書けなくても動く */ } };
    srv.on('listening', mark);
    setInterval(() => { if (toolCode() === code0) return; console.log('・道具が新しくなったので、新しい版で立て直す'); srv.close(() => { spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore', cwd: process.cwd() }).unref(); process.exit(0); }); setTimeout(() => process.exit(0), 5000).unref(); }, SERVE_CODE_MS).unref?.();
    return null;
  }
  if (cmd === 'bootstrap') { // 立ち上げ: 作るプロジェクトと貼る文を出す。--init で operations.json と ops/ のひな形を置く（あれば触らない）
    const f = join(dir, 'operations.json');
    if (argv.includes('--init')) {
      const tpl = join(SKILL_DIR, 'templates'); mkdirSync(join(dir, 'ops'), { recursive: true });
      if (!existsSync(f)) { writeFileSync(f, readFileSync(join(tpl, 'operations.json'))); console.log(`✓ ${f} を置いた（ひな形）`); } else console.log(`・${f} はそのまま`);
      syncHubTemplates(dir, undefined, { kind: runPattern(dir, { root: gitRoot(dir) }).kind }).forEach((x) => console.log(x));
    }
    const ops = loadOps(dir); if (!ops.exists) { console.log(`operations.json が無い。--init でひな形を置く: node .claude/skills/tazuna-auto/bin/auto.mjs bootstrap --dir ${dir} --init`); return 1; }
    process.stdout.write(bootstrapText(ops, dir, (p) => { try { return readFileSync(join(dir, p), 'utf8'); } catch { return `（${p} が読めない）`; } }));
    return ops.errors.length ? 1 : 0;
  }
  if (cmd === 'usage-github') { // 使用量メーター: GitHub の今月の分数を読み、JSON 1 行で出す（鍵 BILLING_READ_TOKEN があれば請求 API、無ければ GITHUB_TOKEN で実行記録から推定）
    const c = usageConfig((() => { try { return JSON.parse(readFileSync(join(dir, 'room.json'), 'utf8')); } catch { return {}; } })());
    readGithub({ user: opt('--user'), repo: opt('--repo'), now: opt('--now') || new Date().toISOString(), included: Number(opt('--included')) || c.included_minutes, billingToken: process.env.BILLING_READ_TOKEN || '', runToken: process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '' })
      .then((r) => { console.log(JSON.stringify(r)); process.exit(0); }, (e) => { console.error(`誤り: ${e.message}`); process.exit(1); });
    return null;
  }
  if (cmd === 'token-sessions') { // 集めるセッションの一覧（JSON）。毎日の Haiku の定期実行が、これを list_events で読む
    const tf = opt('--triggers'); const trigs = tf ? readJsonFile(tf) : null; if (tf && !trigs) { console.error(`✗ ${tf} が読めない（list_triggers の結果を JSON で保存する）`); return 1; }
    console.log(JSON.stringify(tokenSessions(dir, trigs), null, 1)); return 0;
  }
  if (cmd === 'infra-check') { // インフラの見張り（2026-12-12）: 見込みが目安を超えた・モデルが設定と違う・続くセッションが太った。--mail で担当のプロジェクトへ依頼（1 日 1 通・同じ題は置かない）
    const now = opt('--now') || new Date().toISOString();
    // 今の定期実行の一覧（list_triggers の結果）。渡せば、一覧に無い定期実行の古い行では依頼を作らない（2026-12-23 P0: 消した古い P1 inbox の行で依頼が出た）
    let trig = null; if (opt('--triggers')) { try { const j = JSON.parse(readFileSync(opt('--triggers'), 'utf8')); trig = new Set((Array.isArray(j) ? j : j.data || j.triggers || []).map((x) => x.id).filter(Boolean)); } catch (e) { console.error(`✗ --triggers が読めない: ${e.message}`); return 1; } }
    const r = infraOf(dir, now, !argv.includes('--no-fetch'), trig);
    if (argv.includes('--json')) { console.log(JSON.stringify(r.issues, null, 1)); return 0; }
    const sd = r.strata; if (sd) console.log(`インフラ: 今週 ${sd.k ? `${Math.round(sd.infra.actual * sd.k * 10) / 10}%` : `$${Math.round(sd.infra.actual)}`} → 見込み ${sd.infra.pct !== null ? `${sd.infra.pct}%` : `$${Math.round(sd.infra.projected)}`}（目安 ${sd.infra.budget}%）`);
    if (!r.issues.length) { console.log('✓ インフラの止まりなし'); return 0; }
    for (const x of r.issues) console.log(`✗ ${x.project} ${x.what}`);
    if (!argv.includes('--mail')) return 0;
    const day = new Date(Date.parse(now) + 9 * HOUR).toISOString().slice(0, 10); const byP = {};
    for (const x of r.issues) (byP[x.project || 'P0'] ||= []).push(x);
    for (const [P, xs] of Object.entries(byP)) {
      const d = join(dir, 'mail', P); const dup = existsSync(d) && readdirSync(d).some((f) => f.startsWith(`${day}_P0_インフラの使用量`));
      if (dup) { console.log(`- ${P}: 今日はもう送った`); continue; }
      /* 同じ役の依頼が未済（open・read）なら出し直さない（2026-12-17 P0: P2 の返事待ちの件を毎朝出し直していた）。新しい役の分だけ送る */
      const pend = loadMail(dir, P).filter((m) => (m.status === 'open' || m.status === 'read') && m.kind !== 'reply').map((m) => { try { return readFileSync(join(dir, m.file), 'utf8'); } catch { return ''; } }).filter((t) => /^topic:\s*infra-usage\s*$/m.test(t)).join('\n');
      const xn = pend ? xs.filter((x) => !pend.includes(String(x.who || x.what))) : xs;
      if (!xn.length) { console.log(`- ${P}: 同じ件の依頼が未済（返事待ち）`); continue; }
      const body = `朝の集計（インフラの見張り）からの自動の依頼です。人の作業はありません。\n\n${xn.map((x) => `- ${x.what}`).join('\n')}\n\n直したら、1 日後の実測（get_session の usage.cost_usd・last_served_model）を返事に書いてください。その場しのぎにせず、定期実行を作る手順・パッケージにも入れてください。`;
      console.log(`✓ ${mailAdd(dir, P, { from: 'P0', title: 'インフラの使用量を減らす（自動の見張り）', body, now, kind: 'ask', extra: { topic: 'infra-usage' } })}`);
    }
    return 0;
  }
  if (cmd === 'token-add') { // token-add <rows.json>: 実測の行を usage ブランチの claude.json へ足して push（github.json と同じ置き場。35 日分を残す）
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {}); const add = readJsonFile(String(theme || ''));
    const rows = Array.isArray(add) ? add : add?.rows;
    if (!Array.isArray(rows)) { console.error('使い方: node auto.mjs token-add <rows.json>（[{ at, session, label, project, case, thread, kind, cost, by_model, context }]）'); return 2; }
    const now = opt('--now') || new Date().toISOString();
    const git = (args, input) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    try { git(['fetch', '-q', 'origin', `+refs/heads/${c.branch}:refs/remotes/origin/${c.branch}`]); } catch { /* ブランチがまだ無い */ }
    const merged = mergeRows(loadClaudeRows(dir, c, false), rows, c, now);
    const body = `${JSON.stringify({ updated_at: now, rows: merged })}\n`;
    if (argv.includes('--dry-run')) { console.log(`rows ${merged.length}（書かない）`); return 0; }
    try {
      const blob = git(['hash-object', '-w', '--stdin'], body).trim();
      let parent = ''; try { parent = git(['rev-parse', '-q', '--verify', `refs/remotes/origin/${c.branch}`]).trim(); } catch { /* 初回 */ }
      // github.json も同じブランチにあるので残す（ツリーに足す）
      let other = ''; try { other = git(['ls-tree', `origin/${c.branch}`]); } catch { /* 無い */ }
      const entries = other.split('\n').filter((l) => l && !l.endsWith(`\t${c.claude_file}`)).map((l) => `${l}\n`).join('') + `100644 blob ${blob}\t${c.claude_file}\n`;
      const tree2 = git(['mktree'], entries).trim();
      const commit = execFileSync('git', ['commit-tree', tree2, ...(parent ? ['-p', parent] : []), '-m', `usage: claude ${now}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git(['push', '-q', 'origin', `${commit}:refs/heads/${c.branch}`]);
    } catch (e) { console.error(`置けなかった: ${String(e.stderr || e.message).slice(0, 200)}`); return 1; }
    console.log(`✓ ${c.branch}:${c.claude_file} に ${rows.length} 行を足した（全部で ${merged.length} 行）`); return 0;
  }
  if (cmd === 'token-mode') { // token-mode <案件の名前かスレッドの code>: 今のトークン設定とその決まりを出す（スレッドは起動のときに読んで従う）
    if (!theme) { console.error('使い方: node auto.mjs token-mode <案件の名前かスレッドの code> [--dir tazuna/hub] [--no-fetch]'); return 2; }
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {});
    // すぐ効く（2026-12-06 計画シート secretary_ideas4_20261206 ④）: main に入るのを待たず、受け口の新しいボタンの記録と秘書の「トークン設定:」も読む（読めなければ main のまま）
    let file = null; if (!argv.includes('--no-fetch')) { try { try { execFileSync('git', ['fetch', '-q', 'origin', 'review-replies'], { cwd: dir, stdio: 'ignore', timeout: 30000 }); } catch { /* 古いまま読む */ } const r = applyTokenModes(dir, tokenRecords(dir, opt('--ref') || 'origin/review-replies', opt('--replies-dir')), tokenKnown(dir), { dry: true }); if (r.done.length) { file = r.file; console.log(`（main にまだ入っていないボタン・秘書のトークン設定を先に効かせた: ${r.done.join('・')}）`); } } catch { /* 受け口が無い */ } }
    const st = tokenStanceOf(dir, theme, c, { file }); console.log(`${theme}\n${stanceText(st).trimEnd()}`);
    if (st.mode === 'save') console.log(`- 文脈が ${Math.round(c.fat_tokens / 10000)} 万トークンを超えたら、要点をステータスに書いて新しいスレッドへ移る（統括に頼む）`);
    return 0;
  }
  if (cmd === 'token-plan') { // AI が案件のトークン設定を決める材料: 全体のトークン設定・付けてよいトークン設定・案件ごとの今・人が選んだか・優先・締切・人待ち・費用。決めたら token-ai で書く
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {}); const pl = tokenPlan(dir, c, opt('--now') || new Date().toISOString());
    if (argv.includes('--json')) { console.log(JSON.stringify(pl, null, 1)); return 0; }
    console.log(`全体のトークン設定: ${STANCES[pl.global].name}（${STANCE_FROM[pl.global_from]}）${pl.brake ? '・自動ブレーキ中（AI の判断は効かない）' : ''}\nAI が付けてよいトークン設定: ${pl.range.join('・')}（rest = 休む。件数は決めない。本当に要るものだけ進める）\n人が案件のボタンで選んだ案件（★）は変えない。決めたら: node auto.mjs token-ai <案件> <トークン設定> --why "<理由 1 行>"（token_modes.json だけの PR は自動でマージしてよい）`);
    for (const x of pl.cases) console.log(`${x.human ? '★' : '-'} ${x.case}: 今 ${x.mode}（${STANCE_FROM[x.from]}${x.why ? `: ${x.why}` : ''}）${x.enabled ? '' : '・止めてある'}${x.priority !== null ? `・優先 ${x.priority}` : ''}${x.deadline ? `・締切 ${x.deadline}` : ''}・残りの問い ${x.open}（人待ち ${x.waiting_human}）${x.updated ? `・最後 ${String(x.updated).slice(0, 10)}` : ''}${x.cost !== null ? `・費用 $${x.cost}` : ''}`);
    return 0;
  }
  if (cmd === 'token-ai') { // token-ai <案件> <go|careful|save|rest> --why "<理由>": AI の判断を token_modes.json の ai へ。全体のトークン設定の範囲の外は断る
    const mode = argv.slice(argv.indexOf('token-ai') + 2).find((x) => !x.startsWith('--')) || ''; const t = String(theme || '');
    if (!t || !['go', 'careful', 'save', 'rest'].includes(mode)) { console.error('使い方: node auto.mjs token-ai <案件> <go|careful|save|rest> --why "<理由 1 行>" [--dir tazuna/hub]'); return 2; }
    if (!tokenKnown(dir)(t)) { console.error(`✗ ${t} は案件（brief.yaml）でもスレッドの code でもない`); return 1; }
    try { const r = setAiStance(dir, t, mode, opt('--why'), opt('--now') || new Date().toISOString()); console.log(`✓ ${t} = ${mode}（${r.why}・全体 ${r.under || '未設定'}）`); return 0; } catch (e) { console.error(`✗ ${e.message}`); return 1; }
  }
  if (cmd === 'token-brake') { // 自動ブレーキ: 見込みが brake_pct 以上なら全案件を「つかうな」に。変わったときだけ知らせる 1 行を出す（--now・--projected で試せる）
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {}); const now = opt('--now') || new Date().toISOString();
    let est = null;
    if (opt('--projected') !== null) est = { projected: Number(opt('--projected')) };
    else { try { let duties = []; try { duties = JSON.parse(readFileSync(join(dir, 'operations.json'), 'utf8')).duties || []; } catch { /* 宣言なし */ } est = loadClaude(dir, dir, { now, c, duties, places: sheetPlaces(dir) }); } catch { /* git なし */ } }
    const r = tokenBrakeStep(dir, est, c, now);
    if (r.line) console.log(r.line); else console.error(`変わらない（${r.reason || `見込み ${r.projected ?? '不明'}%`}・ペース調整 ${r.on ? STANCES[r.mode]?.name : 'なし'}）`);
    return 0;
  }
  if (cmd === 'token-suggest') { // 余裕のときの案件の候補: 出すときだけカードを --out（既定は一時フォルダ）に書き、そのパスを 1 行出す。出さないときは理由を標準エラーへ（--now で試せる）
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {}); const now = opt('--now') || new Date().toISOString();
    let est = null; try { let duties = []; try { duties = JSON.parse(readFileSync(join(dir, 'operations.json'), 'utf8')).duties || []; } catch { /* 宣言なし */ } est = loadClaude(dir, dir, { now, c, duties, places: sheetPlaces(dir) }); } catch { /* git なし */ }
    let issues = 0; try { issues = audit({ ...auditInputs(dir, now.slice(0, 10)), now, openPrs: ghOpenPrs(dir, now) }).length; } catch { /* 読めない */ }
    const room = readJsonFile(join(dir, 'room.json')) || {};
    const r = suggestCard(est, tokenBrake(est, c), suggestSources(dir, { issues, cost: room.usage?.suggest_cost }), { now, exists: (id) => existsSync(join(dir, 'approvals', `${id}.json`)) });
    if (r.skip) { console.error(`出さない: ${r.skip}`); return 0; }
    const out = opt('--out') || join(mkdtempSync(join(tmpdir(), 'suggest-')), `${r.card.id}.json`);
    writeFileSync(out, `${JSON.stringify(r.card, null, 1)}\n`); console.log(out); return 0;
  }
  if (cmd === 'token-gate') { // token-gate <役>: 全体のトークン設定で、この回を休むか。休むなら 1 行を出す（何も出なければ回す）。--now で試せる
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {}); const line = tokenGate(dir, theme, c, opt('--now') || new Date().toISOString());
    if (line) console.log(line); else console.error('回す');
    return 0;
  }
  if (cmd === 'token-mode-apply') { // ボタンの記録（受け口のブランチ token_mode/*.md の target・mode）を token_modes.json へ反映。変わったら 1 行ずつ出す
    let recs = []; try { recs = tokenRecords(dir, opt('--ref') || 'origin/review-replies', opt('--replies-dir')); } catch (e) { console.error(`受け口を読めなかった: ${String(e.message).split('\n')[0]}`); return 1; }
    const r = applyTokenModes(dir, recs, tokenKnown(dir));
    r.skipped.forEach((x) => console.error(`・読み飛ばし ${x}`));
    r.done.forEach((x) => console.log(`トークン設定を変えた: ${x}`));
    if (!r.done.length) console.error('変わったトークン設定は無い');
    return 0;
  }
  if (cmd === 'inbox') { // 統括の宿題: inbox <P1 など>。何も書き換えない。宿題があれば 1・無ければ 0
    if (!/^[A-Za-z]\d+(-[A-Za-z]?\d+)?$/.test(String(theme || ''))) { console.error('使い方: node auto.mjs inbox <P1 など> [--dir tazuna/hub]'); return 2; }
    const inp = auditInputs(dir, today); const P = String(theme).toUpperCase().split('-')[0];
    let settled = null; // 運用のプロジェクト（P0）の受け取り箱: ボタンの記録をその場で決めて配信する（指示文の WAKE replies に頼らない）
    if (argv.includes('--mark') && P === 'P0' && !argv.includes('--no-settle')) { const host = e2eOrigin(dir); const t = opt('--now') || new Date().toISOString(); settled = settleReplies(dir, { now: t, verifyUrl: host ? `${host}/api/verify` : '', prs: process.env.TAZUNA_NO_GH ? [] : openPrsFromGh(dir, t) }); }
    const tNow = opt('--now') || new Date().toISOString(); const su0 = loadSetup(dir);
    const relayOn = relayMode({ argv, env: process.env, local: ['local', 'workstation'].includes(su0.answers.dashboard), mounts: ['/mnt/project-files', '/mnt/attach/project-files'].map((x) => existsSync(x)) });
    let relayPrev = ''; try { relayPrev = String(JSON.parse(readFileSync(join(dir, 'mail', P, '_seen.json'), 'utf8')).relay || ''); } catch { /* まだ無い */ }
    const relayN = relayOn ? relayPending(loadMail(dir, P).map((m) => ({ ...m, direct: directOf(m, P, inp) })), tNow).length : 0; const relayGo = relayN > 0 && relayDue(relayPrev, tNow);
    const noHand = argv.includes('--no-hand') || relayOn; const settledPrs = (inp.approvals?.decided || []).map((x) => x.pr).filter(Boolean); const markOpt = { noHand, relay: relayGo ? tNow : (relayDue(relayPrev, tNow) ? '' : relayPrev), settled: answerSettled(inp, [...(inp.merged || []), ...(settledPrs.length ? mergedFromGit(dir, settledPrs) : [])]) };
    const marked = argv.includes('--mark') ? markMailRead(dir, P, tNow, markOpt) : null; // 受け取り箱: 読んだ印と起きた記録
    // 受け取りの確定（2026-12-09・やめるときは --no-claim）: 読んだ印の PR を道具がその場でマージして「この回が受け取った」を確かにする。ほぼ同時に起きた別の回は同じファイルでぶつかってマージできず、
    //   その回は渡さずに終える（先にマージできた 1 つの回だけが渡す）。GitHub が無い所（ローカル型）では何もしない
    let claim = null; let mine = marked;
    if (marked && !argv.includes('--no-claim') && !process.env.TAZUNA_NO_GH) {
      const sh = (c, a, cwd = dir) => String(execFileSync(c, a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }));
      let top = ''; let slug = ''; try { top = sh('git', ['rev-parse', '--show-toplevel']).trim(); slug = (/github\.com[:/]([^/]+\/[^/.\s]+?)(?:\.git)?\s*$/.exec(sh('git', ['remote', 'get-url', 'origin'])) || [])[1] || ''; } catch { /* git・リモートが無い */ }
      const rel = top ? relative(top, join(resolve(dir), 'mail')).split('\\').join('/') : '';
      // 作業中の変更がある作業ツリーでは何もしない（受け取り箱の作業ツリーは mail の印だけが変わる）
      const clean = () => { try { return sh('git', ['status', '--porcelain'], top).split('\n').filter((l) => l.trim()).every((l) => l.slice(3).replace(/^"|"$/g, '').startsWith(rel)); } catch { return false; } };
      if (slug && clean()) {
        for (let k = 0; k < 2 && !(claim && claim.ok); k++) {
          try {
            if (k) { sh('git', ['fetch', '-q', 'origin', 'main'], top); sh('git', ['checkout', '-q', '--detach', 'origin/main'], top); mine = markMailRead(dir, P, new Date().toISOString(), markOpt); if (!mine.length) { sh('git', ['checkout', '-q', '--', rel], top); claim = { ok: false, pr: claim ? claim.pr : 0 }; break; } }
            if (!sh('git', ['status', '--porcelain', '--', rel], top).trim()) { claim = { ok: true, pr: 0 }; break; }
            if (seenOnlyQuiet(dir, P, sh('git', ['status', '--porcelain', '--', rel], top), (f) => sh('git', ['show', `HEAD:${rel}/${P}/${f}`], top), new Date().toISOString())) { sh('git', ['checkout', '-q', '--', rel], top); claim = { ok: true, pr: 0 }; break; }
            const br = `claude/inbox-${P.toLowerCase()}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            sh('git', ['checkout', '-q', '-b', br], top); sh('git', ['add', '-A', '--', rel], top); sh('git', ['commit', '-q', '-m', `${P} 受け取り箱: 読んだ印と起きた記録`], top); sh('git', ['push', '-q', 'origin', `HEAD:refs/heads/${br}`], top);
            const n = openPr(sh, slug, ['api', '-X', 'POST', `repos/${slug}/pulls`, '-f', `title=${P} 受け取り箱: 読んだ印と起きた記録`, '-f', `head=${br}`, '-f', 'base=main', '-f', 'body=受け取り箱の道具（inbox --mark --claim）が付けた、mail の読んだ印・E2E の返事・起きた記録だけ。']);
            let ok = false; for (let j = 0; j < 3 && !ok; j++) { try { ok = JSON.parse(sh('gh', ['api', '-X', 'PUT', `repos/${slug}/pulls/${n}/merge`, '-f', 'merge_method=squash'])).merged === true; } catch (e) { if (/conflict/i.test(String(e.stderr || e.stdout || e.message))) break; execFileSync('sleep', ['3']); } }
            claim = { ok, pr: n };
            if (!ok) { try { sh('gh', ['api', '-X', 'PATCH', `repos/${slug}/pulls/${n}`, '-f', 'state=closed']); } catch { /* 閉じられなくても中身の無い PR は数えない */ } }
          } catch (e) { claim = { ok: false, pr: 0, why: String(e.stderr || e.message).trim().split('\n').pop().slice(0, 120) }; }
        }
        try { sh('git', ['fetch', '-q', 'origin', 'main'], top); sh('git', ['checkout', '-q', '--detach', 'origin/main'], top); } catch { /* 手元の版で続ける */ }
        if (claim && !claim.ok) mine = [];
      }
    }
    const b = inboxOf(P, { ...inp, today, now: nowFor(opt('--now'), today), mail: loadMail(dir, P), ideas: loadIdeas(dir) }); b.now = nowFor(opt('--now'), today);
    if (mine && !mine.star) { try { mine.star = JSON.parse(readFileSync(join(dir, 'mail', P, '_seen.json'), 'utf8')).star || {}; } catch { /* 印なし */ } } // 受け取りを譲った回: 先の回が載せた印を main から読む
    if (marked) b.marked = mine;
    if (relayOn) b.relay = true;
    if (argv.includes('--mark')) markOthers(b.mail, mine || [], b.now);
    if (claim) console.log(claim.ok ? `■ 受け取った（読んだ印${claim.pr ? `の PR #${claim.pr} を道具がマージ済み` : 'は増えていない'}）。手順 3 の印の PR は、この後に付ける渡した印・返事の分だけでよい` : `■ ほかの回が先に受け取った（読んだ印の PR がぶつかった${claim.why ? `・${claim.why}` : ''}）。この回は渡さない・知らせない。下の一覧に「→ 必ず渡す」が無ければ、何も書かずに終える`);
    b.sent = sentAsks(dir, P);
    if (settled && (settled.decided.length || settled.skipped.length || settled.error || settled.asked.length)) process.stdout.write(`■ ボタンの決定（道具が済ませた）: 決めた ${settled.decided.length} 件${settled.asked.length ? `・質問と説明の依頼 ${settled.asked.length} 件を担当の箱へ` : ''}${settled.pr ? `・PR #${settled.pr} をマージ` : ''}${settled.merged.length ? `・カードの PR ${settled.merged.map((m) => `#${m.pr}${m.ok ? ' マージ' : `（${m.why}）`}`).join('・')}` : ''}${settled.deployed ? `・配信 ${settled.deployed}` : ''}${settled.skipped.length ? `・見送り ${settled.skipped.length} 件` : ''}${settled.error ? `・✗ ${settled.error}` : ''}。${settled.error && (settled.files || []).length ? `道具の PR が途中で止まった${settled.pr ? `（#${settled.pr} が開いていればそれをマージ）` : ''}。main に無ければ、次のファイルを全部、この回の PR に入れてマージする（1 つも落とさない。答えの mail を落とすと担当へ届かない）:\n${settled.files.map((f) => `    ${f}`).join('\n')}` : 'この件で AI がすることは無い'}\n`);
    { const su = loadSetup(dir); if (su.answers.receiver === 'server' && ['local', 'workstation'].includes(su.answers.dashboard)) b.local = `${dir}/${LOCAL}/replies/`; }
    if (argv.includes('--json')) console.log(JSON.stringify(b, null, 1)); else process.stdout.write(inboxText(b));
    if (relayOn) { const sess = (directTarget(inp, { code: `${P}-INBOX` }) || {}).session || ''; console.log(relayN === 0 ? '■ 渡す道具の無い回: 渡す相手のいる連絡は無い。印の PR だけ出して終える' : claim && !claim.ok ? '■ 渡す道具の無い回: ほかの回が先に受け取った。予約は作らずに終える' : relayGo ? relayText(P, relayN, sess) : `■ 渡す道具の無い回: 続きの受け取り箱は ${RELAY_GAP_MIN} 分以内に起こしてある（${relayPrev}）。予約は作らずに終える`); }
    else if (argv.includes('--no-hand')) { const left = b.mail.filter((m) => (m.status || 'open') === 'open' && handKind(m)).length; console.log(`■ 渡す道具の無い回（--no-hand）: 渡す相手のいる mail ${left} 件は読んだ印を付けずに残した。次の回（渡す道具のある回）が拾う。この回は印の PR だけ出して終える`); }
    return b.answers.length + b.mail.length + b.ideas.length ? 1 : 0;
  }
  if (cmd === 'audit') { // 止まり（AI 側）を出す。何も書き換えない。終わりのコードはいつも 0
    try {
      const inp = auditInputs(dir, today); const tNow = nowFor(opt('--now'), today);
      // 開いている PR も見る（ダッシュボードと同じ数え方にする。2026-12-09: 画面と CLI で件数が食い違った）
      const openPrs = process.env.TAZUNA_NO_GH ? [] : openPrsFromGh(dir, tNow);
      const items = audit({ ...inp, now: tNow, openPrs, pr_owners: prOwnersOf(dir) });
      if (argv.includes('--json')) console.log(JSON.stringify(items, null, 1));
      else process.stdout.write(auditText(items));
    } catch (e) { console.error(`誤り: ${e.message}`); }
    return 0;
  }
  if (cmd === 'nudge') { // 書き忘れの催促: 止まり（AI 側）のうちスレッドの分を、プロジェクトごとに mail/<P>/<日付>_hub_nudge.md へ 1 件にまとめて置く（日本時間 7 時以降・1 日 1 回。2026-11-29 計画シート secretary_delay_20261129）
    try {
      const now = nowFor(opt('--now'), today);
      const reg = loadRegistry(dir); const n = nudgeFiles(dir, audit({ ...auditInputs(dir, today), now, openPrs: ghOpenPrs(dir, now) }), now, reg);
      n.forEach((f) => console.log(`✓ ${f}`)); const qa = qaOf(reg); if (qa && n.some((f) => norm(f).includes(`/mail/${qa.P}/`))) console.log(`次: マージの後に auto.mjs ring ${qa.P}（品質担当 ${qa.code} をその場で起こす）`); if (!n.length) console.log('催促は無い（7 時前・今日は置き済み・書き忘れ無しのどれか）');
      return 0;
    } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'reports') { // レポートの入口が .md の案件を、読める HTML にする（配信のたびに呼ぶ。入口のパスは今いる場所から読む）
    const out = opt('--out');
    if (!out) { console.error('誤り: --out <書き出す場所> が要る'); return 2; }
    try {
      const r = buildReports(dir, out, opt('--config'));
      r.forEach((x) => console.log(`✓ ${x.theme}: ${x.pages} 頁・ファイル ${x.files} 件 → ${x.out}`));
      if (!r.length) console.log('入口が .md の案件は無い');
      return 0;
    } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'secretary') { // 秘書への説明文を書く（--out）。--prev に前回の snapshot、--snap に今回の snapshot を書く。リサーチは <dir>/research.md
    try {
      const inp = roomInputs(dir, today, opt('--merged'), opt('--now'));
      const rd = (f) => (f && existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);
      const rf = join(dir, 'research.md');
      inp.secMail = secretaryMailOf(dir, opt('--now') || new Date().toISOString());
      inp.paused = pausedOf(dir);
      inp.ideas = loadIdeas(dir);
      { const t0 = Date.parse(opt('--now') || new Date().toISOString()); inp.e2eRuns = e2eRuns(dir).filter((x) => x.at && t0 - Date.parse(x.at) <= 2 * 864e5).map((x) => x.run).slice(-3); }
      const r = secretaryText(inp, rd(opt('--prev')), existsSync(rf) ? readFileSync(rf, 'utf8') : '');
      if (opt('--out')) writeFileSync(opt('--out'), r.text); else process.stdout.write(r.text);
      if (opt('--snap')) writeFileSync(opt('--snap'), `${JSON.stringify(r.snapshot, null, 1)}\n`);
      return 0;
    } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'summary-diff') { // 前回と今回の summary.json の差を 1 行ずつ出す（無ければ何も出さない）
    try { const rd = (f) => (f && existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null); for (const l of summaryDiff(rd(theme), rd(files[0]))) console.log(l); return 0; } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'decide') { // 見回りが使う。受け口のブランチの押した記録のうち、カードがまだ waiting のものを確かめて decided にする（JSON 1 行）
    const o = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : ''; };
    const ref = o('--ref') || 'origin/review-replies';
    let paths = [];
    try { paths = execFileSync('git', ['ls-tree', '-r', '--full-tree', '--name-only', ref], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).split('\n').filter((x) => RECORD.test(x)); } catch { console.log(JSON.stringify({ ok: false, error: `${ref} が読めない`, decided: [], skipped: [] })); return 1; }
    const todo = pendingRecords(dir, paths);
    const key = process.env.APPROVAL_SIGN_KEY || '';
    const decided = []; const skipped = [];
    for (const p of todo) {
      const text = execFileSync('git', ['show', `${ref}:${p}`], { cwd: dir, encoding: 'utf8' });
      let trusted = false;
      if (!key) {
        const url = o('--verify-url');
        if (!url) { skipped.push({ path: p, error: '鍵も --verify-url も無い' }); continue; }
        let v; try { v = JSON.parse(execFileSync('curl', ['-sS', '--max-time', '20', '-X', 'POST', '-H', 'content-type: application/json', '--data-binary', JSON.stringify({ path: p }), url], { encoding: 'utf8' })); } catch (e) { skipped.push({ path: p, error: `確かめられない: ${String(e.message).split('\n')[0]}` }); continue; }
        if (!v || v.ok !== true) { skipped.push({ path: p, error: `受け口が答えない: ${(v && v.error) || '形が違う'}` }); continue; } // 受け口の不具合と、署名の不一致を分ける
        trusted = v.valid === true;
        if (!trusted) { skipped.push({ path: p, error: '署名が合わない（受け口で確かめた）' }); continue; }
      }
      if (argv.includes('--dry-run')) { decided.push({ path: p, dry: true }); continue; }
      const r = applyApproval(dir, text, p, key, o('--now') || new Date().toISOString(), trusted);
      (r.ok ? decided : skipped).push({ path: p, ...r });
    }
    console.log(JSON.stringify({ ok: true, decided, skipped }));
    return 0;
  }
  if (cmd === 'approve') { // 1 件だけ確かめる（CI・やり直し用）。人が押した記録を確かめ、カードを「決まった」にして、結果を JSON 1 行で出す
    const o = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : ''; };
    const r = applyApproval(dir, existsSync(o('--reply')) ? readFileSync(o('--reply'), 'utf8') : '', o('--path'), process.env.APPROVAL_SIGN_KEY || '', o('--now') || new Date().toISOString());
    console.log(JSON.stringify(r));
    return r.ok ? 0 : 1;
  }
  if (cmd === 'primer') { // 秘書向けの「仕組み」の 1 枚を出す: primer [--out <ファイル>] [--version]（版だけ）
    const r = primerText(dir);
    if (argv.includes('--version')) { console.log(r.version); return 0; }
    if (opt('--out')) writeFileSync(opt('--out'), r.text); else process.stdout.write(r.text);
    return 0;
  }
  if (cmd === 'base-fig') { // 基準図の変わる箱に色を付けた図（graph JSON）を書く: base-fig <基準図の id> --focus a,b [--label id=1行目\\n2行目]… [--edge from,to,文]… --out <json>
    //   計画シート・説明の図は新しく描かず、基準図にこれで色を付ける（今と案の 2 枚）。続けて diagram_shot.mjs で絵にする
    let root = opt('--root'); if (!root) { try { root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { root = ''; } }
    const it = loadDiagrams(dir, root).items.find((x) => x.id === argv[1]);
    if (!it || !it.src || !existsSync(it.src)) { console.log(`✗ 基準図「${argv[1] || ''}」が無い（auto.mjs diagrams で一覧）`); return 1; }
    const g = JSON.parse(readFileSync(it.src, 'utf8')); const ids = new Set((g.nodes || []).map((n) => n.id));
    const all = (k) => argv.flatMap((x, i) => (x === k && argv[i + 1] ? [argv[i + 1]] : []));
    const focus = String(opt('--focus') || '').split(',').filter(Boolean);
    const labels = Object.fromEntries(all('--label').map((x) => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1).replace(/\\n/g, '\n')]; }));
    const edges = all('--edge').map((x) => { const [from, to, ...l] = x.split(','); return { from, to, label: l.join(',') }; });
    const bad = [...focus, ...Object.keys(labels), ...edges.flatMap((e) => [e.from, e.to])].filter((x) => !ids.has(x));
    if (bad.length) { console.log(`✗ 基準図「${it.title}」に無い箱: ${[...new Set(bad)].join('・')}（箱: ${[...ids].join('・')}）`); return 1; }
    if (!opt('--out')) { console.log('✗ --out <json> が要る'); return 1; }
    writeFileSync(opt('--out'), JSON.stringify(baseFig(g, focus, { labels, edges }), null, 1));
    console.log(`✓ ${opt('--out')}（基準図「${it.title}」・変わる箱 ${focus.length}）。次: diagram_shot.mjs で絵にする`); return 0;
  }
  if (cmd === 'tidy') { // 再整理の提案（案件が終わるたびに）: tidy [--case <終わった案件>] [--write] [--json] ｜ tidy --check [--ref origin/main]。書き換えるのは --write の <dir>/tidy.json だけ。人に聞く提案があれば 2・無ければ 0
    let cfg = {}; try { cfg = JSON.parse(readFileSync(opt('--config') || join(dir, 'room.json'), 'utf8')); } catch { /* 無い */ }
    if (!cfg.shelf) { const sd = shelfDefault(dir); if (sd) cfg.shelf = sd.shelf; }
    if (!cfg.shelf || !cfg.shelf.explain_dir) { console.error('誤り: room.json の shelf.explain_dir（説明ページの置き場）が無い'); return 1; }
    if (argv.includes('--check')) { // 消さない変更だけの PR か: tidy --check [--ref origin/main]。0 = AI がマージしてよい
      const ref = opt('--ref') || 'origin/main'; const g = (a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
      let rows; try { rows = g(['diff', '--name-status', `${ref}...HEAD`]).split('\n').filter(Boolean).map((l) => { const c = l.split('\t'); return [c[0], c[c.length - 1]]; }); } catch (e) { console.error(`誤り: git の差分を読めない（${ref}）`); return 1; }
      const rd = (fn) => { try { return JSON.parse(fn()); } catch { return null; } };
      const errs = tidyAdditive(rows, cfg, (f) => rd(() => g(['show', `${ref}:${f}`])), (f) => rd(() => g(['show', `HEAD:${f}`])));
      errs.forEach((e) => console.log(`✗ ${e}`)); if (!errs.length) console.log(`✓ 消さない変更だけ（${rows.length} ファイル）。AI がマージしてよい`);
      return errs.length ? 1 : 0;
    }
    const plan = tidyPlan(tidyInputs(cfg), { today, only: opt('--case') || '' });
    if (argv.includes('--write')) writeFileSync(join(dir, 'tidy.json'), `${JSON.stringify(plan, null, 1)}\n`);
    console.log(argv.includes('--json') ? JSON.stringify(plan) : tidyText(plan));
    return plan.ask.length ? 2 : 0;
  }
  if (cmd === 'diagrams') { // 基準図の台帳を検査し、一覧を出す: diagrams [--root <リポジトリの頭>]（重複・図の実在）
    let root = opt('--root'); if (!root) { try { root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { root = ''; } }
    const dg = loadDiagrams(dir, root);
    dg.errors.forEach((e) => console.log(`✗ ${e}`));
    dg.items.forEach((x) => console.log(`・${x.id}　${x.class}／${x.scope}　${x.title}${x.builtin ? '（道具に付属）' : ''}`));
    console.log(`基準図 ${dg.items.length} 枚・まだ無い図 ${dg.want.length} 枚`);
    return dg.errors.length ? 1 : 0;
  }
  if (cmd === 'delegation') { // 権限移譲の表を検査し、一覧を出す（CLAUDE.md の見出しの実在も確かめる）
    let claudeMd; try { claudeMd = readFileSync(join(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'CLAUDE.md'), 'utf8'); } catch { claudeMd = undefined; }
    const dl = loadDelegation(dir, claudeMd); const used = delegationUse(dir, dl.items);
    dl.errors.forEach((e) => console.log(`✗ ${e}`));
    dl.items.forEach((x) => console.log(`・${x.id}　${x.what}（${x.who}・${DELEGATION_KINDS[x.kind]}）${used[x.id] ? `　30 日で ${used[x.id]} 回` : ''}`));
    console.log(`任せたこと ${dl.items.length} 件`);
    return dl.errors.length ? 1 : 0;
  }
  if (cmd === 'thread-merge') { // スレッドの承認条件で、人に聞かずにマージしてよいか（0 = よい）
    const reg = loadRegistry(dir);
    const reasons = [...reg.errors, ...threadCanMerge(reg, theme || '', files)];
    if (reasons.length) { reasons.forEach((s) => console.log(`✗ ${s}`)); console.log('→ 人に承認を求めてください'); return 1; }
    console.log('✓ このスレッドの承認条件の中です。検査が通れば人に聞かずにマージしてよい'); return 0;
  }
  if (cmd === 'ring') { // 起動用 URL で受け取り箱を起こす: ring <P…|open> [--min 分] [--why 文]。open は status: open の mail がある P 全部（mail を置いた・返事をマージした後に回す。hub 当番は毎回 --min 5 で鳴らし直す）
    const reg = loadRegistry(dir); const args = argv.slice(argv.indexOf('ring') + 1).filter((x, i, a) => !x.startsWith('--') && !(a[i - 1] || '').startsWith('--'));
    const Ps = args.includes('open') ? ringTargets(openMailOf(dir, reg), opt('--now') || new Date().toISOString(), Number(opt('--min') || 0), argv.includes('--force') ? {} : seenOf(dir, reg)) : args.map((x) => x.toUpperCase()).filter((x) => /^P\d+$/.test(x));
    if (!Ps.length) { console.log(`鳴らす先なし（open の mail が無いか、受け取り箱が見た後のものだけ。${RING_QUIET} 分たてば鳴らし直す。今すぐは --force）`); return 0; }
    let bad = 0; for (const P of Ps) { const r = ringFire(dir, P, { why: opt('--why') || '', gap: argv.includes('--force') ? 0 : RING_GAP }); console.log(`${r.result === 'ok' ? '✓' : ['nokey', 'recent'].includes(r.result) ? '・' : '✗'} ${P} ${r.result === 'nokey' ? '鍵なし（定期の回が拾う）' : r.result === 'noid' ? 'fire.json に受け取り箱の id が無い（立ち上げ途中なら ops/new-project.md 手順 3。朝夕の回が拾う）' : r.result === 'recent' ? `${RING_GAP} 分以内に起こしたので起こし直さない（同時に動かせる作業の上限を守る。起きた回が新しい mail も読む）` : r.result}${r.session ? ` ${r.session}` : ''}`); if (!['ok', 'nokey', 'recent'].includes(r.result)) bad++; }
    return bad ? 1 : 0;
  }
  if (cmd === 'tohub-copy') { // 秘書の伝言を mail へ写す（鍵で to-hub を読む・AI の Drive の道具は使わない）。起こされた P0 の受け取り箱が WAKE tohub で回す
    const r = tohubCopy(dir); if (r.result === 'nokey') { console.log('・鍵なし（TAZUNA_DRIVE_SA・TAZUNA_TOHUB_FOLDER）。写しの定期実行の回が拾う'); return 0; }
    r.copied.forEach((f) => console.log(`✓ ${f}`)); (r.ideas || []).forEach((f) => console.log(`✓ ideas/${f}/note.md（IDEA）`)); r.skipped.forEach((f) => console.log(`✗ ${f}`)); console.log(r.copied.length ? `次: この ${r.copied.length} 件だけの PR を作り、mail-close が 0 ならマージ → ring open` : (r.ideas || []).length ? '' : '写すものなし');
    if ((r.ideas || []).length) console.log(`次: IDEA ${r.ideas.length} 件は mail と別の PR（ideas/ だけ・merge-ideas）でマージし、統括へ「新しい IDEA: <題>。担当を決めて taken・taken_by を書く」と渡す（to があればその P が候補）`); return r.skipped.length ? 1 : 0;
  }
  if (cmd === 'sync') { // 取り込み: sync [ブランチ…]（既定 main review-replies）。止まらない取り方（syncRefs）。取れなくても手元の版で続ける
    const refs = [theme, ...files].filter((a) => a && !a.startsWith('--')); const res = syncRefs(dir, refs.length ? refs : ['main', 'review-replies']);
    for (const r of res) console.log(r.ok ? `✓ ${r.ref} を取り込んだ（${r.how === 'light' ? '中身抜き' : '通常'}・${r.sec} 秒）` : `✗ ${r.ref} を取り込めなかった（${r.sec} 秒で打ち切り・2 回）。手元の版で続ける。止めずに次の手順へ進み、最後の 1 行に「取り込めなかった: ${r.ref}」と書く`);
    return res.every((r) => r.ok) ? 0 : 1;
  }
  if (cmd === 'mail-confirm') { // 依頼元が結果を確かめて返事を閉じる: mail-confirm <mail/P/返事.md> --checked "<何を見たか>" | --redo "<何が済んでいないか>"
    try { const r = mailConfirm(dir, theme || '', { checked: String(opt('--checked') || '').replace(/\s*\n\s*/g, ' '), redo: String(opt('--redo') || '').replace(/\s*\n\s*/g, ' '), from: opt('--from') || '', now: opt('--now') || new Date().toISOString() });
      console.log(r.already ? `・ もう確かめてある ${r.file}` : r.asked ? `✓ 頼み直した ${r.asked}（元の返事は閉じた）。マージ後に ring open` : `✓ 確かめて閉じた ${r.file}`); return 0;
    } catch (e) { console.error(`✗ ${e.message}\n使い方: node auto.mjs mail-confirm mail/<P>/<返事>.md --checked "<何を見て確かめたか>"（済んでいなければ --redo "<何が済んでいないか>"）[--dir tazuna/hub]`); return 1; }
  }
  if (cmd === 'mail-add') { // 新しい mail を正しい頭つきで置く: mail-add <P> --from <secretary|P1…> --title "<題>" (--body "<本文>" | --body-file <f>) [--kind ask|notice] [--now ISO]。秘書の写しはこれで置く（2026-12-06 手で書いた写しに頭が無かった）
    const P = String(theme || '').toUpperCase(); const from = opt('--from') || ''; const title = opt('--title') || '';
    const bf = opt('--body-file'); const body = bf ? readFileSync(bf, 'utf8') : (opt('--body') || '');
    if (!/^(P\d+|S)$/.test(P) || !from || !title.trim() || !body.trim()) { console.error('使い方: node auto.mjs mail-add <P> --from <送り主> --title "<題>" (--body "<本文>" | --body-file <ファイル>) [--kind ask|notice] [--for <担当のスレッドの番号>] [--dir tazuna/hub]'); return 2; }
    { const g = askGate(dir, P, from, opt('--now') || new Date().toISOString()); if (g.length && !argv.includes('--checked')) { console.log(`✗ ${from} の箱に ${P} から最近の mail が ${g.length} 件ある。頼む前に開いて、相手の今の状態（定期実行の指示文は get_trigger・ファイルは origin/main）を確かめる。確かめてまだ要るときだけ --checked を付けて置き直す`); g.forEach((x) => console.log(`  - ${x}`)); return 1; } }
    const thread = opt('--thread'); const kind = opt('--kind') || 'ask'; const topic = opt('--topic') || '';
    const forT = String(opt('--for') || '').toUpperCase(); // 担当のスレッドの番号（例 P2-50）。相手の統括は入れ替わり、どの担当へ渡すかを選べないことがある（2026-12-10 P2 への依頼が統括で 4 時間止まった）
    if (forT && !(new RegExp(`^${P}-[A-Z0-9]+$`).test(forT))) { console.log(`✗ --for は宛先のプロジェクトのスレッドの番号（例 ${P}-10）`); return 1; }
    if (topic && !/^[a-z0-9][a-z0-9-]{1,40}$/.test(topic)) { console.log('✗ --topic は英小文字・数字・- の短い名前（例 direct-answer）'); return 1; }
    if (kind === 'ask' && /^P\d+$/.test(from) && !topic) { console.log('✗ --topic <案件の名前（例 direct-answer）> が無い。方針が変わったとき、この案件で出した依頼をまとめて取り下げるのに使う（mail-withdraw）。同じ案件の依頼には同じ名前を付ける'); return 1; }
    if (kind === 'ask' && /^P\d+$/.test(from) && !thread && !argv.includes('--no-thread')) { console.log('✗ --thread <頼むスレッドの id（cmsg_…）> が無い。返事が来たら受け取り箱がそのスレッドをすぐ起こすのに使う（2026-12-06 P2 の返事に 1 時間気づかなかった）。スレッドが無い依頼だけ --no-thread'); return 1; }
    const r = mailAdd(dir, P, { from, title, body, kind, now: opt('--now') || new Date().toISOString(), extra: { thread, topic, for: forT } }); console.log(`✓ ${r}`); return 0;
  }
  if (cmd === 'mail-withdraw') { // その案件で出した、済んでいない依頼を全部取り下げる: mail-withdraw <案件の名前> --from <P> --why "<理由>"。--list で出している依頼の一覧だけ
    const from = String(opt('--from') || '').toUpperCase(); const why = opt('--why') || '';
    if (argv.includes('--list') && /^P\d+$/.test(from)) { const s = sentAsks(dir, from); s.forEach((m) => console.log(`${m.topic || '（案件の名前なし）'}\t${m.file}\t${m.title}`)); console.log(`済んでいない依頼 ${s.length} 件`); return 0; }
    if (!theme || !/^P\d+$/.test(from) || !why.trim()) { console.error('使い方: node auto.mjs mail-withdraw <案件の名前> --from <P> --why "<理由>" [--dir tazuna/hub]　／　mail-withdraw --list --from <P>'); return 2; }
    const r = mailWithdraw(dir, from, String(theme), why, opt('--now') || new Date().toISOString()); r.forEach((x) => console.log(`✓ ${x}`)); console.log(r.length ? `取り下げ ${r.length} 件を置いた。PR にしてマージし、ring open で相手を起こす` : `案件 ${theme} の済んでいない依頼は無い`); return 0;
  }
  if (cmd === 'idea-add') { // IDEA を置く: idea-add --from <secretary|P1…> --title "<題>" (--body "<本文>" | --body-file <f>) [--to P3] [--now ISO]。PR は ideas/ だけ（merge-ideas）
    const from = opt('--from') || ''; const title = opt('--title') || ''; const bf = opt('--body-file'); const body = bf ? readFileSync(bf, 'utf8') : (opt('--body') || ''); const to = String(opt('--to') || '').toUpperCase();
    if (!from || !title.trim() || (to && !/^P\d+$/.test(to))) { console.error('使い方: node auto.mjs idea-add --from <送り主> --title "<題>" (--body "<本文>" | --body-file <ファイル>) [--to P<番号>] [--dir tazuna/hub]'); return 2; }
    console.log(`✓ ideas/${addIdea(dir, { from, to, title, body, now: opt('--now') || new Date().toISOString() })}/note.md`); return 0;
  }
  if (cmd === 'live-mark') { // 許可待ちの印（受け取り箱が、統括から届いた 1 行で）: live-mark <P> <スレッドの id（cmsg_…）かセッションの id> --title "<題名>" [--need "<何の許可か>"] [--now ISO]
    const P = String(theme || ''); const key = files[0];
    if (!/^P\d+$/i.test(P) || !/^[\w-]{6,}$/.test(String(key || ''))) { console.error('使い方: auto.mjs live-mark <P> <スレッドの id（cmsg_…）かセッションの id> --title "<題名>" [--need "<何の許可か>"]'); return 2; }
    const now = opt('--now') || new Date().toISOString(); const f = join(dir, 'threads', `${P.toLowerCase()}-wait.json`);
    const st = liveMark(existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}, P, key, { title: opt('--title') || '', need: opt('--need') || '', url: /^session_/.test(key) ? `https://claude.ai/code/${key}` : '' }, now);
    const errs = lintThread(st, `threads/${P.toLowerCase()}-wait.json`); if (errs.length) { errs.forEach((x) => console.error(`✗ ${x}`)); return 1; }
    writeFileSync(f, `${JSON.stringify(st, null, 2)}\n`);
    console.log(`✓ ${f} に印を付けた（${key}）。→ ステータスだけの PR をマージし、その場で配信する（できなければ hub 当番の毎時の回で載る）`);
    return 0;
  }
  if (cmd === 'live-targets') { // hub 当番が get_session で読むセッションの一覧: live-targets [--today YYYY-MM-DD]
    const r = liveTargets(loadThreads(dir), opt('--today') || new Date().toISOString().slice(0, 10), { registry: loadRegistry(dir), ops: loadOps(dir) });
    console.log(JSON.stringify(r.sessions));
    if (r.missing.length) console.error(`（ステータスに session が無く読めないスレッド ${r.missing.length} 件: ${r.missing.join('・')}。System Issues に出る）`);
    return 0;
  }
  if (cmd === 'live-session') { // 全プロジェクトのスレッドの状態を写す（hub 当番）: live-session <list_sessions の結果の JSON（ページの配列可・- で標準入力）> [--now ISO]
    const src = theme; if (!src) { console.error('使い方: auto.mjs live-session <list_sessions の結果を保存した JSON ファイル（- で標準入力）> [--now ISO]'); return 2; }
    let pages; try { const raw = src === '-' ? readFileSync(0, 'utf8') : readFileSync(src, 'utf8'); try { pages = JSON.parse(raw); } catch (e) { pages = appSessionLines(raw); if (!pages.length) throw e; } } catch (e) { console.error(`✗ 一覧が読めない: ${e.message}`); return 1; }
    const now = opt('--now') || new Date().toISOString(); const f = join(dir, 'threads', `${LIVE_FILE}.json`);
    const before = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; const was = new Set(Object.entries(before.live || {}).filter(([, v]) => v === 'blocked').map(([k]) => k));
    const st = liveSession(pages, sessionKeys(loadThreads(dir), loadRegistry(dir)), now);
    const errs = lintThread(st, `threads/${LIVE_FILE}.json`); if (errs.length) { errs.forEach((x) => console.error(`✗ ${x}`)); return 1; }
    writeFileSync(f, `${JSON.stringify(st, null, 2)}\n`);
    const added = Object.entries(st.live).filter(([k, v]) => v === 'blocked' && !was.has(k));
    console.log(`✓ ${f}: ${st.now}・新しく人を待つ ${added.length} 件`);
    console.log(added.length ? '→ ステータスだけの PR をマージし、その場で配信する（手順 5）' : '→ ステータスだけの PR をマージする（変わっていなければ PR は要らない）');
    return 0;
  }
  if (cmd === 'live-put') { // スレッドの一覧を統括のステータスへ写す: live-put <P> <list_threads の結果の JSON ファイル | -> [--now ISO]（2026-12-07 human_turn）
    const P = String(theme || ''); const src = files[0];
    if (!/^P\d+$/i.test(P) || !src) { console.error('使い方: auto.mjs live-put <P 番号> <list_threads の結果を保存した JSON ファイル（- で標準入力）> [--now ISO]'); return 2; }
    const f = join(dir, 'threads', `${P.toLowerCase()}-00.json`);
    if (!existsSync(f)) { console.error(`✗ ${f} が無い（統括のステータスを先に書く）`); return 1; }
    let list; try { list = JSON.parse(src === '-' ? readFileSync(0, 'utf8') : readFileSync(src, 'utf8')); } catch (e) { console.error(`✗ 一覧が読めない: ${e.message}`); return 1; }
    const now = opt('--now') || new Date().toISOString();
    const r = livePut(JSON.parse(readFileSync(f, 'utf8')), list, now);
    const errs = lintThread(r.status, `threads/${P.toLowerCase()}-00.json`); if (errs.length) { errs.forEach((x) => console.error(`✗ ${x}`)); return 1; }
    writeFileSync(f, `${JSON.stringify(r.status, null, 2)}\n`);
    const b = Object.values(r.status.live).filter((x) => x === 'blocked').length;
    console.log(`✓ ${f} に ${Object.keys(r.status.live).length} スレッドを写した（入力待ち ${b} 件・新しく ${r.added.length} 件）`);
    if (r.added.length) console.log('→ 新しい入力待ちがある。ステータスだけの PR をマージしたら、その場で配信する（bash .github/scripts/deploy_private_viewer.sh。できなければ hub 当番を起こす）');
    else console.log('→ ステータスだけの PR をマージする（配信は hub 当番の回でよい）');
    return 0;
  }
  // 受け取り箱の回の終わり方（2026-12-25 P1 の提案）: 人の作業が無い回が「対応待ち」で終わり、P1 では確認待ちのスレッドが 12 本たまった。
  //   ★ の 1 行は update_type を result にし、終わる前に自分のスレッドを閉じる（閉じても次の起動・伝言は届く。閉じた後に起こされたスレッドが動いたことを 12/25 に一覧で確かめた）
  const INBOX_END = '\n■ 終わり方: この回に人の作業は無い。★ の 1 行を書くときは post_message の update_type を "result" にする（"needs_you"・"ready"・"progress" にしない）。最後に set_thread_resolved（resolved: true）で自分のスレッドを閉じ、no_reply_needed で終える（閉じても次の起動・伝言は届く）。\n';
  if (cmd === 'inbox-run') { // 受け取り箱の 1 回を 2 コマンドにまとめる（2026-12-13 インフラの見張り: 続くセッションの受け取り箱が 1 回に 20 回ほど道具を呼び、そのたびに 30 万トークンを読み直していた）
    //   inbox-run <P>                      取り込み（main の最新へ）→ inbox <P> --mark（読んだ印の PR は inbox がマージする）。出力の「→ 必ず渡す」を渡したら次へ
    //   inbox-run <P> --handed <mail…>     渡した印（mail-hand --to lead）を別の作業ツリーで PR にし、mail-close が 0 ならマージ。返事・依頼が open なら ring open
    const P = String(theme || '').toUpperCase(); if (!/^P\d+$/.test(P)) { console.error('使い方: node auto.mjs inbox-run <P> [--handed <mail/P/…md>…] [--dir tazuna/hub]'); return 2; }
    const self = fileURLToPath(import.meta.url); const sh = (c, a, cwd = dir) => String(execFileSync(c, a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }));
    let top = ''; let slug = ''; try { top = sh('git', ['rev-parse', '--show-toplevel']).trim(); slug = (/github\.com[:/]([^/]+\/[^/.\s]+?)(?:\.git)?\s*$/.exec(sh('git', ['remote', 'get-url', 'origin'])) || [])[1] || ''; } catch { /* git・リモートが無い */ }
    const hi = argv.indexOf('--handed');
    if (hi < 0) {
      if (top && slug && !process.env.TAZUNA_NO_GH) {
        const ref = ['+refs/heads/main:refs/remotes/origin/main', '+refs/heads/review-replies:refs/remotes/origin/review-replies'];
        let got = false; for (let k = 0; k < 2 && !got; k++) { try { execFileSync('timeout', ['120', 'git', 'fetch', '-q', '--filter=blob:none', 'origin', ...ref], { cwd: top, stdio: 'ignore' }); got = true; } catch { /* もう一度 */ } }
        if (!got) console.log('・取り込めなかった（手元の版で続ける）');
        if (!sh('git', ['status', '--porcelain', '--untracked-files=no'], top).trim()) { try { sh('git', ['checkout', '-q', '--detach', 'origin/main'], top); } catch { /* 手元の版で続ける */ } } else console.log('・作業中の変更があるので main へ切り替えない');
      }
      const pass = argv.slice(2);
      try { process.stdout.write(sh(process.execPath, [self, 'inbox', P, '--mark', ...pass], top || dir)); process.stdout.write(INBOX_END); return 0; }
      catch (e) { process.stdout.write(String(e.stdout || '')); process.stdout.write(INBOX_END); return e.status === 1 ? 0 : (e.status || 1); }
    }
    const files = argv.slice(hi + 1).filter((a) => /^mail\//.test(a)); if (!files.length) { console.error('--handed のあとに渡した mail（mail/<P>/…md）を並べる'); return 2; }
    const now = opt('--now') || new Date().toISOString();
    process.on('exit', () => process.stdout.write(INBOX_END)); // --handed の回も同じ終わり方を出す
    if (!slug || process.env.TAZUNA_NO_GH) { for (const f of files) { const r = mailHand(dir, f, 'lead', now); console.log(r.already ? `= 渡し済み ${r.file}` : `✓ 渡した印 ${r.file}`); } return 0; }
    const hub = relative(top, resolve(dir)).split('\\').join('/'); const tmp = mkdtempSync(join(tmpdir(), 'inbox-run-')); const wt = join(tmp, 'wt'); const br = `claude/${P.toLowerCase()}-inbox-hand-${Date.now().toString(36)}`;
    try {
      sh('git', ['fetch', '-q', 'origin', 'main'], top); sh('git', ['worktree', 'add', '-q', '--detach', wt, 'origin/main'], top);
      for (const f of files) { const r = mailHand(join(wt, hub), f, 'lead', now); console.log(r.already ? `= 渡し済み ${r.file}` : `✓ 渡した印 ${r.file}`); }
      if (!sh('git', ['status', '--porcelain'], wt).trim()) { console.log('・印はもう付いていた'); return 0; }
      sh('git', ['add', '-A'], wt); sh('git', ['commit', '-q', '-m', `hub: ${P} inbox 渡した印`], wt);
      try { sh(process.execPath, [self, 'mail-close', '--dir', join(wt, hub)], wt); } catch (e) { console.log(`✗ mail-close が通らない（${String(e.stdout || '').trim().split('\n').pop()}）。PR は作らない`); return 1; }
      sh('git', ['push', '-q', 'origin', `HEAD:refs/heads/${br}`], wt);
      const n = openPr(sh, slug, ['api', '-X', 'POST', `repos/${slug}/pulls`, '-f', `title=hub: ${P} inbox 渡した印`, '-f', `head=${br}`, '-f', 'base=main', '-f', 'body=受け取り箱の mail の印だけ（権限移譲 merge-mail-close）。']);
      let merged = false; for (let k = 0; k < 5 && !merged; k++) { try { merged = JSON.parse(sh('gh', ['api', '-X', 'PUT', `repos/${slug}/pulls/${n}/merge`, '-f', 'merge_method=squash'])).merged === true; } catch { execFileSync('sleep', [String(3 * (k + 1))]); } }
      console.log(merged ? `✓ 渡した印を入れた（PR #${n} マージ済み）` : `✗ PR #${n} を作ったがマージできなかった`);
      return merged ? 0 : 1;
    } catch (e) { console.log(`✗ 渡した印を入れられなかった（${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 160)}）`); return 1; } finally { try { sh('git', ['worktree', 'remove', '--force', wt], top); } catch { /* 無ければよい */ } rmSync(tmp, { recursive: true, force: true }); }
  }
  if (cmd === 'mail-hand') { // 担当へ渡した印: mail-hand <mail/P3/…md> --to <lead|スレッドの id>。PR は mail-close が 0 ならマージしてよい
    try { const r = mailHand(dir, theme, opt('--to'), opt('--now') || new Date().toISOString(), argv.includes('--again')); console.log(r.already ? `= 渡し済み ${r.file}（送り直したときは --again）` : `✓ 渡した印 ${r.file}${r.again ? '（送り直し）' : ''}`); return 0; } catch (e) { console.error(`✗ ${e.message}`); return 1; }
  }
  if (cmd === 'mail-reply') { // 依頼を片づける: mail-reply <mail/P1/…md> --body "<返事>" [--from P1] [--declined]。送り主の箱へ返事を新しく置き、元を done（declined）にして末尾に 1 行。どの状態（open・read・頭なし）からでも mail-close を通る形にする（2026-12-06 E2E: 手の sed が status: read を探し、open のまま返事だけ出した）
    const f = String(theme || ''); const body = opt('--body') || '';
    if (!/^mail\/[A-Za-z]\d*\/[^/]+\.md$/.test(f) || !body.trim()) { console.error('使い方: node auto.mjs mail-reply mail/<P>/<ファイル>.md --body "<返事>" [--from <自分の P>] [--declined] [--dir tazuna/hub]'); return 2; }
    try { const r = mailReply(dir, f, body, { from: opt('--from'), declined: argv.includes('--declined'), now: opt('--now') || new Date().toISOString() }); console.log(`✓ ${r.closed}（${r.status}）\n✓ ${r.reply}（返事）`); return 0; } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'fire-receiver') { // 受け口が押した直後に hub の受け取り箱を起こすように鍵を入れる: fire-receiver [--dry-run]（入れた後の配信から効く）
    const r = fireReceiver(dir, { dry: argv.includes('--dry-run') });
    if (!r.ok) { console.log(`✗ ${r.why}（入れないときは hub 当番の回が拾う）`); return 1; }
    console.log(r.dry ? `✓ 入れられる: ${r.P}（${r.trigger}）` : `✓ 入れた: 受け口が押した直後に ${r.P} を起こす（次の配信から）`); return 0;
  }
  if (cmd === 'tohub-worker') { // 秘書の to-hub の見張り（Cloudflare Worker）を置く・直す: tohub-worker [--dry-run]
    const r = tohubWorkerDeploy(dir, { dry: argv.includes('--dry-run') });
    if (!r.ok) { console.log(`✗ ${r.why}（鍵が無い環境では置かない。hub 当番の 2 時間おきの回が拾う）`); return 1; }
    console.log(r.dry ? `✓ 置ける: ${TOHUB_WORKER}・${r.P} の受け取り箱（${r.trigger}）を起こす・1 分おき` : `✓ 置いた: ${TOHUB_WORKER}（1 分おきに to-hub を見て ${r.P} を起こす）`); return 0;
  }
  if (cmd === 'features') { // この環境で、入れた機能が使えるか: 見る（要る物があるか）/ --try（小さく動かす・AI は使わない）/ --only <id> / --off <id>・--on <id>（今は使わない・使う）/ --edited keep|replace（手で直した手順書の扱い）/ --all / --json
    const e = envState(dir); const o = { root: e.root, checks: e.checks }; const id = opt('--off') || opt('--on');
    if (id) { if (!setOff(dir, id, !!opt('--off'))) { console.log(`✗ 機能「${id}」は無い`); return 2; } console.log(`✓ ${id} を${opt('--off') ? '「今は使わない」にした（次からは聞かない。戻すのは --on）' : '「使う」に戻した'}`); }
    if (opt('--edited')) { const how = opt('--edited'); if (!['keep', 'replace'].includes(how)) { console.log('✗ --edited は keep か replace'); return 2; } const back = resolveConflict(dir, e.root, how); console.log(how === 'keep' ? `✓ 自分の版へ戻した ${back.length} 件（新しいひな形は <名前>.new）。次からも残す` : '✓ 新しい版を使う。次からも置き換える（元はよける）'); }
    const show = (rows) => { const gaps = featureGaps(e.root); if (argv.includes('--json')) console.log(JSON.stringify({ version: toolVersion(), rows, drift: e.drift, gaps }, null, 1)); else process.stdout.write(featuresText(rows, { version: toolVersion(), from: loadRecord(dir).from || '', drift: e.drift, conf: conflicts(dir, e.root), gaps, hub: norm(dir), cmd: `node ${norm(relative(process.cwd(), fileURLToPath(import.meta.url)))}`, all: argv.includes('--all') })); return rows.some((r) => r.state === 'broken') || gaps.length ? 1 : 0; };
    if (!argv.includes('--try')) return show(featureRows(dir, o));
    if (opt('--only') && !featureRows(dir, o).some((r) => r.id === opt('--only'))) { console.log(`✗ 機能「${opt('--only')}」は無い`); return 2; }
    tryFeatures(dir, { ...o, only: opt('--only'), version: toolVersion(), log: argv.includes('--json') ? () => {} : (x) => console.log(x) }).then((rows) => { process.exitCode = show(rows); }, (x) => { console.error(`誤り: ${x.message}`); process.exitCode = 1; });
    return null;
  }
  if (cmd === 'pattern') { // 運用の型（クラウド・GitHub 型／ワークステーション・ローカル型）と、型で変わる所の表
    console.log(patternText(runPattern(dir, { root: execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }))); return 0;
  }
  if (cmd === 'upgrade-check') { // 上げた後の点検: 無くなったコマンドの呼び出し・同じ節が 2 つ・運用の型。--triggers に定期実行の指示文（list_triggers の結果か [{name,prompt}]）
    let root = '.'; try { root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* git なし */ }
    const r = upgradeCheck(dir, { root, triggers: opt('--triggers') ? JSON.parse(readFileSync(opt('--triggers'), 'utf8')) : null });
    console.log(patternText(r.pattern));
    // 手順書のひな形の型が、いま判定した型と違えば置き直す（2026-12-22 別 PC: ローカル型と判定したのにクラウド型の手順書が出た）
    if (existsSync(join(dir, 'ops')) && (hubKind(dir) ? hubKind(dir) !== r.pattern.kind : r.pattern.kind === 'local')) { const was = hubKind(dir) || '記録なし'; syncHubTemplates(dir, undefined, { kind: r.pattern.kind }).forEach((x) => console.log(x)); console.log(`✓ 手順書のひな形を ${r.pattern.kind === 'local' ? 'ローカル型' : 'クラウド型'} で置き直した（前は ${was}）`); }
    (r.notes || []).forEach((x) => console.log(`・${x}`)); r.setup.forEach((x) => console.log(`! 設定が要る: ${x}`)); r.bad.forEach((x) => console.log(`✗ ${x}`));
    if (!opt('--triggers')) console.log('・定期実行の指示文は見ていない（クラウドは list_triggers の結果、アプリの定期実行は [{"name":…,"prompt":…}] を --triggers に渡す）');
    if (r.ok) console.log('✓ 無くなったコマンドの呼び出し・同じ節の重なり・セッションの名前の重なりは無い'); return r.ok ? 0 : 1;
  }
  if (cmd === 'names') { // セッションの名前の点検（local 型の宛先は名前）: 同じ名前・片方を含む名前があれば ✗
    const bad = sessionNameIssues(dir); bad.forEach((x) => console.log(`✗ ${x}`)); if (!bad.length) console.log('✓ セッションの名前に重なりは無い'); return bad.length ? 1 : 0;
  }
  if (cmd === 'bg-clean') { // 使い捨てのセッションを終わらせる: bg-clean [--after 秒] [--bin claude] [id…]（id が無ければ記録の 3 分より古い残り）
    const after = Number(opt('--after') || 0); if (after > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(after, 600) * 1000);
    const ids = argv.slice(argv.indexOf('bg-clean') + 1).filter((x, i, a) => !x.startsWith('--') && !['--after', '--bin', '--dir'].includes(a[i - 1]));
    const done = bgClean(ids.length ? ids : bgOld(), { bin: opt('--bin') || claudeBin() }); console.log(`✓ 使い捨てのセッションを ${done.length} 件終わらせた`); return 0;
  }
  if (cmd === 'send-local') { // 同じ PC のアプリのセッションへ名前で 1 回送る（手元の呼び鈴）: send-local <P|スレッドの code|"セッションの名前"> [--why 文]
    const to = argv.slice(argv.indexOf('send-local') + 1).filter((x, i, a) => !x.startsWith('--') && !(a[i - 1] || '').startsWith('--'))[0] || ''; const name = /^P\d+$/i.test(to) ? leadAppName(dir, to) : /^p\d+-\d+$/i.test(to) ? appSessionName(dir, to) : to;
    const r = ringLocal(name, { why: opt('--why') || '' }); console.log(`${r.result === 'ok' ? '✓' : '✗'} ${name || to} ${r.result}`); return r.result === 'ok' ? 0 : 1;
  }
  if (cmd === 'watch-replies') { // 受け口の見張り（AI ではない）: 置かれた答えを担当へ渡す。--once で 1 回、既定は --every 秒（10）ごとに回り続ける
    const tick = () => { for (const r of deliverPending(dir)) console.log(`${r.ok && r.delivered === 'ok' ? '✓' : '・'} ${r.path} ${r.ok ? `${r.id} → ${r.to}（${r.name || '名前なし'}）${r.delivered}` : r.error}`); };
    tick(); if (argv.includes('--once')) return 0;
    setInterval(tick, Math.max(3, Number(opt('--every') || 10)) * 1000); return null;
  }
  if (cmd === 'e2e') { // 外からの通し試験: e2e start [--run id] [--from P3] [--targets P0,P1] | kick <run> | result <run|open> [--write] | due | check [--triggers <list_triggers.json>] | lint（決まりは <hub>/e2e/README.md）
    const sub = theme || ''; const id = files[0] || '';
    if (sub === 'start') { const r = e2eStart(dir, { run: opt('--run') || e2eRunId(), from: (opt('--from') || 'P3').toUpperCase(), thread: opt('--thread') || '', targets: (opt('--targets') || '').split(',').filter(Boolean) }); r.files.forEach((f) => console.log(`✓ ${f}`)); console.log(`次: この ${r.files.length} 件だけの PR を作り、e2e lint が 0 ならマージ → e2e kick ${r.run}`); return 0; }
    if (sub === 'kick') { const k = e2eKick(dir, id); const rec = e2eRecord(dir, id); rec.kicked = k.kicked; rec.kicked_at = k.at; writeFileSync(join(dir, E2E_DIR, 'runs', `${id}.json`), `${JSON.stringify(rec, null, 2)}\n`); for (const [r, v] of Object.entries(k.kicked)) console.log(`${v === 'ok' ? '✓' : '✗'} ${r} ${v}`); console.log(`次: 記録（${E2E_DIR}/runs/${id}.json）を e2e の PR でマージ。出口は hub 当番が e2e result open で見る（自分で見るなら e2e result ${id}）`); return 0; }
    if (sub === 'result') {
      const recs = id === 'open' ? e2eRuns(dir).filter((x) => x.state === 'started') : [e2eRecord(dir, id)].filter(Boolean);
      if (!recs.length) { console.log(id === 'open' ? '待っている試験は無い' : `${id} の記録が無い`); return 0; }
      let code = 0;
      for (const rec of recs) {
        const html = e2eRoomHtml({ host: e2eOrigin(dir) }); let last = ''; try { last = execFileSync('git', ['log', '-1', '--format=%cI', '--', 'threads'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* git なし */ }
        const next = e2eEval(dir, rec, { ledger: e2eLedgerHas(rec.run, process.env, dir), room: html === null ? null : html.includes(rec.show || e2eCard(rec.run)), answeredShown: html === null ? null : e2eAnsweredShown(dir, html, { lastStatus: last }) });
        console.log(e2eText(next)); if (argv.includes('--write') && next.state !== 'started') writeFileSync(join(dir, E2E_DIR, 'runs', `${rec.run}.json`), `${JSON.stringify(next, null, 2)}\n`);
        code = Math.max(code, next.state === 'failed' ? 1 : next.state === 'started' ? 2 : 0);
      }
      return code;
    }
    if (sub === 'due') { const d = e2eDue(dir, { root: execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim(), ref: opt('--ref') || 'origin/main' }); if (!d.commits.length) { console.log(`✓ 最後に通った試験（${d.since.slice(0, 16)}）の後に連絡の仕組みの変更は無い`); return 0; } console.log(`✗ E2E を回していない仕組みの変更 ${d.commits.length} 件（${d.since.slice(0, 16)} の後）`); d.commits.slice(0, 10).forEach((c) => console.log(`  - ${c}`)); console.log('次: e2e check → e2e start → マージ → e2e kick'); return 1; }
    if (sub === 'check') { let tr = null; if (opt('--triggers')) tr = JSON.parse(readFileSync(opt('--triggers'), 'utf8')); const r = e2eCheck(dir, { triggers: tr, root: execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim() }); r.notes.forEach((x) => console.log(`✓ ${x}`)); r.bad.forEach((x) => console.log(`✗ ${x}`)); if (!tr) { console.log('✗ 定期実行の指示文を見ていない（クラウドは list_triggers の結果、アプリの定期実行は [{"name":…,"prompt":…}] の JSON を --triggers に渡す。指示文を見ずに他のプロジェクトのことを言わない）'); return 1; } return r.ok ? 0 : 1; }
    if (sub === 'regress') { // 回帰テストを 1 回で: 道具のテスト → 見える不具合の点検 → 仕組みを変えた後の通し試験が済んでいるか。仕組みを変える PR はこれが ✓ になってから完了と言う
      const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim(); let bad = 0;
      const tests = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'test_auto.mjs');
      if (existsSync(tests) && !argv.includes('--no-tests')) { try { const o = execFileSync(process.execPath, [tests], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }); console.log(`✓ 道具のテスト ${(o.trim().split('\n').pop() || '').trim()}`); } catch (e) { bad++; console.log(`✗ 道具のテストが落ちた\n${String(e.stdout || '').split('\n').filter((l) => l.startsWith('✗')).slice(0, 10).join('\n')}`); } }
      const list = e2eSee(dir, { now: nowFor(opt('--now'), today), today }); list.forEach((x) => console.log(`✗ ${x.label}: ${x.what}`)); if (!list.length) console.log('✓ 見える不具合は無い'); bad += list.length;
      const exp = join(root, 'tools', 'tazuna', 'export.mjs'); // 書き出しの検査（開発元だけ。配った先には無い）: 試験データに置き場所の文字が入ると本線の検査が落ちる
      if (existsSync(exp) && !argv.includes('--no-tests')) { const deny = join(root, 'repo_' + 'info', 'deny_words.json'); const out = mkdtempSync(join(tmpdir(), 'regress-')); try { execFileSync(process.execPath, [exp, ...(existsSync(deny) ? ['--deny', deny] : []), '--out', out, '--check-only', '--allow-no-license'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }); console.log('✓ 書き出しの検査'); } catch (e) { bad++; console.log(`✗ 書き出しの検査: ${String(e.stdout || e.message).split('\n').filter((l) => l.startsWith('✗')).slice(0, 3).join(' / ')}`); } }
      const due = e2eDue(dir, { root }).commits; if (due.length) console.log(`→ 次: 通し試験を回す（auto.mjs e2e check --triggers … → e2e start → マージ → e2e kick → e2e result。${E2E_DIR}/README.md）`);
      console.log(bad ? `✗ 回帰テスト: ${bad} 件。直してからもう一度` : '✓ 回帰テスト: 全部通った'); return bad ? 1 : 0;
    }
    if (sub === 'see') { // 見える不具合の点検: e2e see [--mail] [--from P0] [--json]。--mail で品質担当の箱へ知らせを置く（中身が変わったときだけ）
      const now = nowFor(opt('--now'), today); const list = e2eSee(dir, { now, today });
      if (argv.includes('--json')) console.log(JSON.stringify(list, null, 1)); else { list.forEach((x) => console.log(`✗ ${x.label}: ${x.what}`)); if (!list.length) console.log('✓ 見える不具合は無い'); }
      if (argv.includes('--mail')) { // 記録（patrol.json の see）を書き、基準を満たした回は品質担当へ 1 回だけ知らせる
        const pt = loadPatrol(dir); const r = seeState(pt.see, list.length, now); pt.see = r.state; writeFileSync(join(dir, 'patrol.json'), patrolJson(pt)); console.log(seeText(r.state, now));
        const o = qaOwner(dir); if (r.reached && o) console.log(`✓ ${mailAdd(dir, o.P, { from: String(opt('--from') || 'P0').toUpperCase(), title: 'QA: 基準を満たした（見える不具合 0 件が続いた）', kind: 'notice', now, body: `見える不具合 0 件が ${SEE_OK_H} 時間続いた。品質担当（${o.code}）は人へ 1 回だけ報告して止まる（roles/qa.md）。\n` })} を置いた`);
      }
      if (argv.includes('--mail')) { const m = e2eSeeMail(dir, list, { now, from: String(opt('--from') || 'P0').toUpperCase() }); console.log(m ? `✓ ${m} を置いた。mail だけの PR を mail-close が 0 ならマージし、ring open で起こす` : '知らせは置かない（変わっていない・品質担当が登録されていない・0 件）'); }
      return list.length ? 1 : 0;
    }
    if (sub === 'lint') { // E2E の試しだけの PR か（自動マージの前の検査）
      const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim(); const hub = relative(top, resolve(dir)).split('\\').join('/');
      const gb = gitBase(top, opt('--ref') || ''); const lines = gb.lines(); const bad = [];
      if (!lines.length) bad.push(`${gb.label} からの差分が無い`);
      for (const l of lines) {
        const [k, f] = l.split('\t'); const rel = f.startsWith(`${hub}/`) ? f.slice(hub.length + 1) : ''; const x = (() => { try { return readFileSync(join(top, f), 'utf8'); } catch { return ''; } })();
        if (/^e2e\/runs\/e2e-[\w-]+\.json$/.test(rel) && 'AM'.includes(k)) { console.log(`✓ ${f}（記録）`); continue; }
        if (/^approvals\/test-e2e-[\w-]+\.json$/.test(rel) && k === 'A' && !/"(pr|merge_on)"/.test(x)) { console.log(`✓ ${f}（試しのカード）`); continue; }
        if (/^mail\/(P\d+|S)\/[^/]+\.md$/.test(rel) && k === 'A' && /^status:[ \t]*open[ \t]*$/m.test(x) && (/^kind:[ \t]*e2e[ \t]*$/m.test(x) || (/^kind:[ \t]*notice[ \t]*$/m.test(x) && /^# E2E e2e-/m.test(x)))) { console.log(`✓ ${f}（試しの mail）`); continue; }
        bad.push(`${f}: E2E の試しでない`);
      }
      bad.forEach((b) => console.log(`✗ ${b}`)); console.log(bad.length ? 'E2E の試しだけの PR ではない（人の承認を待つ）' : `E2E の試しだけ ${lines.length} 件`); return bad.length ? 1 : 0;
    }
    console.error('使い方: e2e start | kick <run> | result <run|open> [--write] | due | check [--triggers f] | lint'); return 2;
  }
  if (cmd === 'add-project') { // 新しいプロジェクトを足す（手順は <dir>/ops/new-project.md）。--check は登録の PR が新しい P を足すだけかを確かめる（0 なら AI がマージしてよい）
    const top = (() => { try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return resolve(dir, '..', '..'); } })();
    const rel = (f) => relative(top, resolve(dir, f)).split('\\').join('/');
    const where = { registry: 'registry.json', room: 'room.json', fire: 'fire.json', primer: 'secretary_primer.md' };
    if (argv.includes('--check')) {
      const gb = gitBase(top, opt('--ref') || ''); const ref = gb.label;
      const lines = gb.lines(); const files = []; const base = {}; const head = {};
      for (const l of lines) { const [k, f] = l.split('\t'); const key = Object.keys(where).find((x) => rel(where[x]) === f) || (k === 'A' && new RegExp(`^${rel('mail')}/P\\d+/\\.keep$`).test(f) ? 'keep' : 'other'); files.push([key, f]);
        if (where[key]) { base[key] = gb.show(f) ?? ''; head[key] = readFileSync(join(top, f), 'utf8'); } }
      if (!base.registry) base.registry = gb.show(rel('registry.json')) ?? '{"projects":[]}';
      const bad = lines.length ? addProjectCheck(base, head, files) : [`${ref} からの差分が無い`];
      files.forEach(([k, f]) => console.log(`${k === 'other' ? '✗' : '✓'} ${f}`)); bad.forEach((e) => console.log(`✗ ${e}`));
      console.log(bad.length ? '新しいプロジェクトを足すだけの PR ではない（人の承認を待つ）' : '新しいプロジェクトを足すだけ（AI がマージしてよい）'); return bad.length ? 1 : 0;
    }
    const P = String(theme || '').toUpperCase(); const read = (k) => { try { return readFileSync(join(dir, where[k]), 'utf8'); } catch { return ''; } };
    const texts = Object.fromEntries(Object.keys(where).map((k) => [k, read(k)]));
    if (opt('--trigger') && JSON.parse(texts.registry || '{"projects":[]}').projects?.some((p) => p.code === P)) { // 2 回目: 定期実行の id だけ足す
      if (!/^trig_\w+$/.test(opt('--trigger'))) { console.log('✗ --trigger は trig_…'); return 1; }
      const f = JSON.parse(texts.fire || '{}'); if (f[P] && f[P] !== opt('--trigger')) console.log(`・${P} の定期実行を ${f[P]} から付け替える`); f[P] = opt('--trigger'); writeFileSync(join(dir, 'fire.json'), `${JSON.stringify(f, null, 2)}\n`); console.log(`✓ ${rel('fire.json')} に ${P}`); return 0; }
    const r = addProjectEdits(texts, { P, name: opt('--name'), label: opt('--label'), purpose: opt('--purpose'), url: opt('--url'), trigger: opt('--trigger'), paths: String(opt('--paths') || '').split(',').map((x) => x.trim()) });
    if (r.err) { r.err.forEach((e) => console.log(`✗ ${e}`)); return 1; }
    for (const k of Object.keys(where)) if (r.out[k] !== undefined) { writeFileSync(join(dir, where[k]), r.out[k]); console.log(`✓ ${rel(where[k])}`); }
    mkdirSync(join(dir, 'mail', P), { recursive: true }); writeFileSync(join(dir, 'mail', P, '.keep'), ''); console.log(`✓ ${rel(`mail/${P}/.keep`)}（受け取り箱）`);
    if (!r.out.room) console.log('・持ち場（--paths）が無いので room.json は変えていない');
    console.log(`\n次: この変更だけの PR を出し、add-project --check が 0 ならマージ。続きは ${rel('ops/new-project.md')}\n`); process.stdout.write(addProjectSheet(dir, P, opt('--name'), opt('--label'))); return 0;
  }
  if (cmd === 'mail-close') { // mail を済みにするだけの PR か（自動マージの前の検査・権限移譲 merge-mail-close）: --ref（既定 origin/main）からの差分が <dir>/mail/*/*.md の変更だけで、どれも mailCloseCheck を通ること
    const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    const top = git(['rev-parse', '--show-toplevel']).trim();
    const mailDir = relative(top, resolve(dir, 'mail')).split('\\').join('/');
    const gb = gitBase(top, opt('--ref') || ''); const lines = gb.lines();
    const bad = [];
    if (!lines.length) bad.push(`${gb.label} からの差分が無い`);
    for (const l of lines) {
      const [k, f] = l.split('\t');
      const esc = mailDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`^${esc}/[^/]+/_seen\\.json$`).test(f) && 'AM'.includes(k)) { try { if (Number.isFinite(ms(JSON.parse(readFileSync(join(top, f), 'utf8')).seen))) { console.log(`✓ ${f}（起きた記録）`); continue; } } catch { /* 下で誤り */ } bad.push(`${f}: 起きた記録の形でない`); continue; }
      if (k === 'A' && new RegExp(`^${esc}/[^/]+/[^/]+\\.md$`).test(f)) { const x = readFileSync(join(top, f), 'utf8'); if (/^kind:[ \t]*reply[ \t]*$/m.test(x) && /^reply_to:[ \t]*\S+/m.test(x) && /^status:[ \t]*open[ \t]*$/m.test(x)) { console.log(`✓ ${f}（返事）`); continue; } const box = f.split('/').slice(-2)[0]; if (/^kind:[ \t]*(ask|notice)[ \t]*$/m.test(x) && new RegExp(`^to:[ \\t]*${box}[ \\t]*$`, 'm').test(x) && /^from:[ \t]*(P\d+|secretary)[ \t]*$/m.test(x) && /^status:[ \t]*open[ \t]*$/m.test(x) && /^at:[ \t]*\S+/m.test(x) && /^#\s+\S/m.test(x)) { console.log(`✓ ${f}（プロジェクト間の依頼・知らせ）`); continue; } bad.push(`${f}: 足してよいのは返事（kind: reply・reply_to・status: open）か、P どうしの依頼・知らせ（kind: ask|notice・to が箱と同じ・from: P<番号>・status: open・at・見出し）だけ`); continue; }
      if (k !== 'M' || !new RegExp(`^${mailDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^/]+/[^/]+\\.md$`).test(f)) { bad.push(`${f}: mail の変更（M）ではない（${k}）`); continue; }
      const e = mailCloseCheck(gb.show(f) ?? '', readFileSync(join(top, f), 'utf8'), f);
      if (e) bad.push(`${f}: ${e}`); else console.log(`✓ ${f}`);
    }
    bad.forEach((e) => console.log(`✗ ${e}`));
    console.log(bad.length ? 'mail を済みにするだけの PR ではない（人の承認を待つ）' : `mail を済みにするだけ ${lines.length} 件`);
    return bad.length ? 1 : 0;
  }
  if (cmd === 'threads') { // スレッドのステータスを検査して、統括が読む一覧を出す（古い順ではなく登録の順）
    const th = loadThreads(dir, { strict: true }); const reg = loadRegistry(dir);
    const dropped = argv.includes('--allow-drop') ? [] : answeredDropped(dir, { base: opt('--base') || 'origin/main' });
    const known = new Set(reg.projects.flatMap((x) => x.threads.flatMap((t) => [...namesOf(t), ...(t.code ? [`#${t.code.toLowerCase()}`] : [])])));
    const bad = [...th.errors, ...dropped, ...threadSessionErrors(dir), ...(known.size ? th.list.filter((t) => t.id !== LIVE_FILE && !/-wait$/.test(t.id)).filter((t) => !known.has(t.role) && !known.has(`#${t.id}`) && ![...known].some((k) => t.role.startsWith(`${k}（`))).map((t) => `threads: role「${t.role}」は登録の一覧に無い`) : [])];
    bad.forEach((e) => console.log(`✗ ${e}`));
    th.list.forEach((t) => console.log(`${t.waiting ? '■' : '▶'} ${t.role}（${t.updated}）　${t.now}${t.waiting ? `　人待ち: ${t.waiting}` : ''}${t.next ? `　次: ${t.next}` : ''}`));
    console.log(`ステータス ${th.list.length} 件`);
    return bad.length ? 1 : 0;
  }
  if (cmd === 'draw-list' || cmd === 'draw-show' || cmd === 'draw-put') { // 手描きメモの「AI に頼む」（AI に送る道）: draw-list（返事待ちの頼み）／draw-show <記録>（頼みと今の図）／draw-put <記録> <返事.json>（review-replies に置く → 人の画面に薄い案）
    const sh = (c, a) => String(execFileSync(c, a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }));
    const ref = opt('--ref') || 'origin/review-replies';
    if (!argv.includes('--no-fetch')) { try { sh('git', ['fetch', '-q', '--filter=blob:none', 'origin', 'review-replies']); } catch { /* 手元の版で続ける */ } }
    const show = (p) => sh('git', ['show', `${ref}:${p}`]);
    if (cmd === 'draw-list') {
      let all = []; try { all = sh('git', ['ls-tree', '-r', '--full-tree', '--name-only', ref]).split('\n').filter((x) => DRAW_REC.test(x) || /_answer\.json$/.test(x)); } catch { console.log(`✗ ${ref} が読めない`); return 1; }
      const todo = pendingDraws(all, show, opt('--now') || new Date().toISOString());
      if (!todo.length) { console.log('✓ 返事待ちのメモの図の頼みは無い'); return 0; }
      for (const d of todo) console.log(`■ ${d.path}\n   頼み: ${d.say.slice(0, 200)}${d.page ? `（資料 ${d.page}${d.slide ? ` ${d.slide}` : ''}）` : ''}\n   → draw-show で読み、返事を draw-put で置く`);
      return 0;
    }
    const rec = argv[1] || ''; if (!DRAW_REC.test(rec)) { console.log('✗ 記録の場所が違う（…/page-edit_memo-ai/<時刻>_page-edit.md）'); return 1; }
    if (cmd === 'draw-show') { let t = ''; try { t = show(rec); } catch { console.log(`✗ ${rec} が読めない`); return 1; } const bl = [...t.matchAll(/```json\n([\s\S]*?)\n```/g)].map((x) => x[1]); console.log(bl.join('\n')); return 0; }
    let a; try { a = JSON.parse(readFileSync(argv[2], 'utf8')); } catch { console.log('✗ 返事の JSON が読めない'); return 1; }
    const v = drawAnswer(a); if (v.bad.length) { for (const b of v.bad) console.log(`✗ ${b}`); return 1; }
    if (argv.includes('--check')) { console.log(`✓ 置ける形（箱 ${v.out.nodes.length}・矢印 ${v.out.edges.length}・消す ${v.out.remove.length}）`); return 0; }
    const slug = (/github\.com[:/]([^/]+\/[^/.\s]+?)(?:\.git)?\s*$/.exec(sh('git', ['remote', 'get-url', 'origin'])) || [])[1] || ''; if (!slug) { console.log('✗ リポジトリの名前が読めない'); return 1; }
    const to = rec.replace(/_page-edit\.md$/, '_answer.json');
    try { sh('gh', ['api', '-X', 'PUT', `repos/${slug}/contents/${to}`, '-f', `message=draw: answer ${(DRAW_REC.exec(rec) || [])[1]}`, '-f', `content=${Buffer.from(JSON.stringify(v.out)).toString('base64')}`, '-f', 'branch=review-replies']); }
    catch (e) { console.log(`✗ 置けなかった（${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 160)}）`); return 1; }
    console.log(`✓ 返事を置いた（${to}）。人の画面に 15 秒以内に薄い案が出る。この頼みの mail があれば済みにする`); return 0;
  }
  if (cmd === 'card-put') { // カードを 1 枚、別のブランチ（claude/card-<id>）の「カードだけの PR」で出してマージする: card-put <カード.json> [--body-file <PR の説明の頭に足す文>] [--probe]
    // 2026-12-08: スレッドは決められた 1 本のブランチにしか出せず、道具の PR を開いているとカードだけの PR を作れなかった（ダッシュボードにカードが出ない）。
    //   作業中のブランチには触らない（別の作業ツリーで origin/main から作る）。GitHub が無い所（ローカル型）は <dir>/approvals/ に置くだけ。--probe は出せるかだけを確かめる（何も作らない）
    const sh = (c, a, cwd = dir) => String(execFileSync(c, a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }));
    let top = ''; let slug = ''; try { top = sh('git', ['rev-parse', '--show-toplevel']).trim(); slug = (/github\.com[:/]([^/]+\/[^/.\s]+?)(?:\.git)?\s*$/.exec(sh('git', ['remote', 'get-url', 'origin'])) || [])[1] || ''; } catch { /* git・リモートが無い */ }
    if (argv.includes('--probe')) {
      if (!slug) { console.log('✓ GitHub が無い（ローカル型）: カードは approvals/ に置くだけで出る'); return 0; }
      try { sh('git', ['push', '--dry-run', 'origin', 'HEAD:refs/heads/claude/card-probe']); console.log('✓ カードだけの PR を別のブランチで出せる'); return 0; } catch (e) { console.log(`✗ 別のブランチへ出せない（${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 120)}）。カードが出せないスレッドは、統括か品質担当に代わりに出してもらう`); return 1; }
    }
    const src = rest[1]; if (!src || !existsSync(src)) { console.error('使い方: node auto.mjs card-put <カード.json> [--body-file <文>] [--probe] [--dir tazuna/hub]'); return 2; }
    let card; try { card = JSON.parse(readFileSync(src, 'utf8')); } catch { console.log('✗ カードが JSON として読めない'); return 1; }
    const id = String(card.id || ''); if (!APPROVAL_ID.test(id) || card.state !== 'waiting') { console.log('✗ id が無い・形が違う、または state が waiting でない'); return 1; }
    const tmp = mkdtempSync(join(tmpdir(), 'card-put-')); mkdirSync(join(tmp, 'approvals')); writeFileSync(join(tmp, 'approvals', `${id}.json`), `${JSON.stringify(card, null, 1)}\n`);
    const chk = loadApprovals(tmp); chk.errors.push(...(chk.thin || []).flatMap((t) => t.why.map((w) => `${t.id}: ${w}`))); let dgs = null; try { dgs = loadDiagrams(dir, top || undefined); } catch { dgs = null; }
    const thin = cardThin(card, dgs); const bad = [...chk.errors, ...(sheetMissing(card) ? [`${id}: 計画シートを聞くカードなのにシートの URL が無い。sheet に計画シートの URL を書く（ダッシュボードのカードにリンクが出る）`] : []), ...(thin.length ? [`${id}: 説明が足りない: ${thin.join('／')}。人が判断できる形にしてから出す（基準図の一覧は auto.mjs diagrams）`] : []), ...chk.waiting.filter((x) => !cardRouteHint(x)).map((x) => `${x.id}: どのプロジェクトのカードか分からない`)];
    if (bad.length) { bad.forEach((e) => console.log(`✗ ${e}`)); return 1; }
    if (existsSync(join(dir, 'approvals', `${id}.json`))) { console.log(`✗ ${id} は既にある（変更は人の承認が要る）`); return 1; }
    if (!slug) { mkdirSync(join(dir, 'approvals'), { recursive: true }); cpSync(join(tmp, 'approvals', `${id}.json`), join(dir, 'approvals', `${id}.json`)); console.log(`✓ approvals/${id}.json を置いた（GitHub が無いので PR は作らない）`); return 0; }
    const hub = relative(top, resolve(dir)).split('\\').join('/'); const br = `claude/card-${id}`.slice(0, 80); const wt = join(tmp, 'wt');
    try {
      sh('git', ['fetch', '-q', 'origin', 'main'], top); sh('git', ['worktree', 'add', '-q', '--detach', wt, 'origin/main'], top);
      mkdirSync(join(wt, hub, 'approvals'), { recursive: true }); cpSync(join(tmp, 'approvals', `${id}.json`), join(wt, hub, 'approvals', `${id}.json`));
      sh('git', ['add', '-A'], wt); sh('git', ['commit', '-q', '-m', `カード: ${id}`], wt); sh('git', ['push', '-q', 'origin', `HEAD:refs/heads/${br}`], wt);
      const head = String(opt('--body-file') && existsSync(opt('--body-file')) ? readFileSync(opt('--body-file'), 'utf8') : '').trim();
      const n = openPr(sh, slug, ['api', '-X', 'POST', `repos/${slug}/pulls`, '-f', `title=カード: ${id}`, '-f', `head=${br}`, '-f', 'base=main', '-f', `body=${head ? `${head}\n\n` : ''}承認待ちのカードを 1 件足すだけ（${id}）。`]);
      let merged = false; for (let k = 0; k < 5 && !merged; k++) { try { merged = JSON.parse(sh('gh', ['api', '-X', 'PUT', `repos/${slug}/pulls/${n}/merge`, '-f', 'merge_method=squash'])).merged === true; } catch { execFileSync('sleep', [String(3 * (k + 1))]); } }
      console.log(merged ? `✓ カード ${id} を出した（PR #${n} マージ済み）。次: 配信する（人に見せるカードはその場で）` : `✗ PR #${n} を作ったがマージできなかった。開いて確かめる`);
      return merged ? 0 : 1;
    } catch (e) { console.log(`✗ カードを出せなかった（${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 160)}）`); return 1; } finally { try { sh('git', ['worktree', 'remove', '--force', wt], top); } catch { /* 無ければよい */ } rmSync(tmp, { recursive: true, force: true }); }
  }
  if (cmd === 'answer-put') { // 人がチャット・スレッドで答えたカードを、ステータスに書いてマージし、その場で配信する（1 回で）: answer-put <ステータスの id> <カードの id> "<人の答え>" [--no-deploy]
    // 2026-12-09 ユーザー「チャットで答えたのに、ダッシュボードのカードが残り ① も塗られない」: ステータスの書き直し・マージ・配信を手で 3 つに分けていて、配信までの数分〜2 時間ずれた。
    //   作業中のブランチには触らない（別の作業ツリーで origin/main から）。GitHub が無い所（ローカル型）はファイルを書き直すだけ
    const [sid, cid, ansText] = [rest[1], rest[2], rest[3]];
    if (!sid || !cid || !ansText || !APPROVAL_ID.test(String(cid))) { console.error('使い方: node auto.mjs answer-put <ステータスの id（threads/<id>.json）> <カードの id> "<人の答え>" [--no-deploy] [--dir tazuna/hub]'); return 2; }
    const sh = (c, a, cwd = dir) => String(execFileSync(c, a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }));
    let top = ''; let slug = ''; try { top = sh('git', ['rev-parse', '--show-toplevel']).trim(); slug = (/github\.com[:/]([^/]+\/[^/.\s]+?)(?:\.git)?\s*$/.exec(sh('git', ['remote', 'get-url', 'origin'])) || [])[1] || ''; } catch { /* git・リモートが無い */ }
    const write = (file) => { if (!existsSync(file)) return `threads/${sid}.json が無い`; let st; try { st = JSON.parse(readFileSync(file, 'utf8')); } catch { return 'ステータスが JSON として読めない'; }
      writeFileSync(file, `${JSON.stringify(answerApply(st, cid, ansText, today), null, 1)}\n`); const t = mkdtempSync(join(tmpdir(), 'answer-chk-')); mkdirSync(join(t, 'threads')); cpSync(file, join(t, 'threads', `${sid}.json`)); const er = loadThreads(t, { strict: true }).errors || []; rmSync(t, { recursive: true, force: true }); return er.join('／'); };
    if (!slug) { const er = write(join(dir, 'threads', `${sid}.json`)); console.log(er ? `✗ ${er}` : `✓ threads/${sid}.json に答えを書いた（GitHub が無いので PR は作らない）`); return er ? 1 : 0; }
    const hub = relative(top, resolve(dir)).split('\\').join('/'); const tmp = mkdtempSync(join(tmpdir(), 'answer-put-')); const wt = join(tmp, 'wt'); const br = `claude/answer-${cid}-${Date.now().toString(36)}`.slice(0, 90);
    try {
      sh('git', ['fetch', '-q', 'origin', 'main'], top); sh('git', ['worktree', 'add', '-q', '--detach', wt, 'origin/main'], top);
      const er = write(join(wt, hub, 'threads', `${sid}.json`)); if (er) { console.log(`✗ ${er}`); return 1; }
      if (!sh('git', ['status', '--porcelain'], wt).trim()) console.log('・ステータスには書いてあった（配信だけする）');
      else {
        sh('git', ['add', '-A'], wt); sh('git', ['commit', '-q', '-m', `hub: thread status ${sid}（カード ${cid} に答えた）`], wt); sh('git', ['push', '-q', 'origin', `HEAD:refs/heads/${br}`], wt);
        const n = openPr(sh, slug, ['api', '-X', 'POST', `repos/${slug}/pulls`, '-f', `title=hub: thread status ${sid}（カード ${cid} に答えた）`, '-f', `head=${br}`, '-f', 'base=main', '-f', `body=スレッドのステータスだけ（人がチャットで答えたカード ${cid} を answered・answers に書く）。`]);
        let merged = false; for (let k = 0; k < 5 && !merged; k++) { try { merged = JSON.parse(sh('gh', ['api', '-X', 'PUT', `repos/${slug}/pulls/${n}/merge`, '-f', 'merge_method=squash'])).merged === true; } catch { execFileSync('sleep', [String(3 * (k + 1))]); } }
        if (!merged) { console.log(`✗ PR #${n} を作ったがマージできなかった。開いて確かめる`); return 1; }
        console.log(`✓ カード ${cid} の答えをステータス ${sid} に書いた（PR #${n} マージ済み）`);
      }
      if (argv.includes('--no-deploy')) return 0;
      const dep = join(wt, '.github', 'scripts', 'deploy_private_viewer.sh'); if (!existsSync(dep)) { console.log('・配信の道具が無い（次の配信で畳まれる）'); return 0; }
      try { sh('git', ['fetch', '-q', 'origin', 'main'], top); sh('git', ['checkout', '-q', '--detach', 'origin/main'], wt); sh('bash', [dep], wt); console.log('✓ 配信した（ダッシュボードのカードは「チャットで答えた」に畳まれる）'); const sp = join(wt, '.github', 'scripts', 'secretary_push.sh'); if (existsSync(sp)) { try { sh('bash', [sp], wt); console.log('✓ 秘書の台帳も書き直した'); } catch (e) { console.log(`・秘書の台帳は書き直せなかった（${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 120)}）。次の配信で書き直す`); } } }
      catch (e) { console.log(`・配信できなかった（${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 120)}）。hub 当番を 1 回起こす（次の配信で畳まれる）`); }
      return 0;
    } catch (e) { console.log(`✗ 答えを書けなかった（${String(e.stderr || e.message).trim().split('\n').pop().slice(0, 160)}）`); return 1; } finally { try { sh('git', ['worktree', 'remove', '--force', wt], top); } catch { /* 無ければよい */ } rmSync(tmp, { recursive: true, force: true }); }
  }
  if (cmd === 'approvals') { // 承認待ちの一覧を検査する。--only-waiting を付けると、決まった件が混ざっていても誤りにする（自動マージの前の検査）
    const ap = loadApprovals(dir);
    // 新しく足すカード（--only-waiting）は振り分けの手がかりが要る: id の頭のプロジェクトの番号（p3-…）・from の番号（P3・P3-10）・案件（case）・thread のどれか。無いとダッシュボードで「その他」に落ちる
    const bad = [...ap.errors, ...(ap.thin || []).flatMap((t) => t.why.map((w) => `${t.id}: ${w}`)), ...(argv.includes('--only-waiting') ? [...ap.decided.filter((a) => rest.slice(1).includes(`${a.id}.json`)).map((a) => `${a.id}: 決まった件は AI が足せない`), ...ap.waiting.filter((a) => !cardRouteHint(a)).map((a) => `${a.id}: どのプロジェクトのカードか分からない（「その他」に出てしまう）。id を「p<番号>-…」で始めるか、from にプロジェクトの番号（例「P3 tazuna-build」）を書く`)] : [])];
    bad.forEach((e) => console.log(`✗ ${e}`));
    ap.waiting.forEach((a) => console.log(`■ ${a.id}　${a.case || a.from}　${a.ask}`));
    console.log(`承認待ち ${ap.waiting.length} 件・決まった ${ap.decided.length} 件`);
    return bad.length ? 1 : 0;
  }
  if (!cmd || !theme || !/^[\w.-]+$/.test(theme)) {
    console.log('使い方: node auto.mjs <init|check|next|now|answers|can-merge> <テーマ> [ファイル…] [--request <依頼名>] [--dir tazuna/hub] [--today YYYY-MM-DD]\n        node auto.mjs room [--dir tazuna/hub] [--out <file>] [--config <room.json>]\nテーマ名は英数字と . _ - だけ');
    return 2;
  }
  try {
    if (cmd === 'init') {
      const base = join(dir, theme);
      if (existsSync(join(base, 'brief.yaml'))) { console.error(`誤り: ${base} には既に brief.yaml があります（上書きしません）`); return 1; }
      mkdirSync(join(base, 'inbox'), { recursive: true });
      for (const f of ['plan.json']) cpSync(join(TEMPLATES, f), join(base, f));
      // 常駐説明者の既定は立ち上げの答え（setup.json の explainer）: on＝ひな形のまま・light＝2 時間おき 1 日 4 回・off＝keep_going を書かない
      const ex = loadSetup(dir).answers.explainer;
      let bt = readFileSync(join(TEMPLATES, 'brief.yaml'), 'utf8').replace('THEME', theme);
      if (ex === 'light') bt = bt.replace(/^keep_going: .*$/m, 'keep_going: { every_hours: 2, per_day: 4, notice_hours: 2, explainer: own }  # 2 時間おきは割引が切れるので、1 回に呼ぶ道具をまとめる');
      if (ex === 'off') bt = bt.replace(/^keep_going: .*\n/m, '');
      // 説明者の置き場は、聞かずにマージしてよい場所として最初から brief に書く（2026-12-09 P4 の依頼・人「他の PC でも説明者レポートが聞かずにマージされるように」）。
      // brief に全部載るので人から見え、止めるときは brief から消す。既存の案件の brief は変えない
      if (/^keep_going: .*explainer:/m.test(bt)) { const ep = explainPaths(dir, theme); bt = bt.replace(/^merge_without_asking: \[(.*)\]/m, (m0, cur) => `merge_without_asking: [${[...cur.split(',').map((x) => x.trim()).filter(Boolean), ...ep].join(', ')}]  # 説明者の置き場（setup.json の explain_paths。要らなければ消す）`); }
      writeFileSync(join(base, 'brief.yaml'), bt);
      const st = JSON.parse(readFileSync(join(TEMPLATES, 'status.json'), 'utf8'));
      st.started = today;
      writeFileSync(join(base, 'status.json'), JSON.stringify(st, null, 2) + '\n');
      writeFileSync(join(base, 'inbox', '.gitkeep'), '');
      // 常駐レポートの台本も最初から置く（2026-12-25 計画シート info_ripen: 最初から型どおりのカードで始め、調べた結果はカードへ足す）。説明の道具が隣に無ければ何もしない
      if (/^keep_going: .*explainer:/m.test(bt)) { const tool = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tazuna-explain', 'bin', 'explain.mjs'); const sd = String(explainPaths(dir, theme)[0] || '').replace(/\/\*\*$/, '');
        // 置き場は今いる所（リポジトリの頭）から見た場所。受け渡し場所が今いる所の外（試し・別のリポジトリ）なら、絶対の場所のときだけ置く
        if (sd && (isAbsolute(sd) || !relative(process.cwd(), resolve(dir)).startsWith('..')) && existsSync(tool) && !existsSync(join(sd, 'explain.json'))) { try { execFileSync(process.execPath, [tool, 'init', sd, '--id', theme], { stdio: 'ignore' }); console.log(`✓ ${sd}/explain.json に常駐レポートの台本（カードのひな形）を置きました。調べた結果はここへカードを足します`); } catch { /* 置けなくても案件は始められる */ } } }
      console.log(`✓ ${base} に雛形を置きました。まず人が brief.yaml の goal を書いてください`);
      return 0;
    }
    const { base, brief, plan, status } = load(dir, theme);
    const r = lint(brief, plan, status, today);
    if (cmd === 'check') {
      for (const [f, name] of [[join(base, 'now.md'), 'now.md'], [join(dir, 'corrections.md'), 'corrections.md']]) {
        if (existsSync(f) && readFileSync(f, 'utf8').length > SHORT_MAX) r.errors.push(`${name} が ${SHORT_MAX} 字を超えています（毎回読む 1 枚なので短くする。古い訂正は手順書へ移す）`);
      }
      r.errors.push(...loadGrades(base).errors);
      r.errors.forEach((e) => console.log(`✗ ${e}`));
      r.stops.forEach((s) => console.log(`■ 止まる: ${s}`));
      r.notes.forEach((s) => console.log(`・${s}`));
      if (r.left) console.log(`予算の残り: 案 ${r.left.plans}・巡 ${r.left.rounds}・日 ${r.left.days}`);
      if (r.errors.length) return 1;
      if (r.stops.length) return 3;
      console.log('✓ 進めてよい');
      return 0;
    }
    if (cmd === 'now') {
      const f = join(base, 'now.md');
      const t = nowMd(theme, brief, plan, status, r.held);
      writeFileSync(f, t);
      console.log(`✓ ${f} を書きました（${t.length} 字）`);
      return 0;
    }
    if (cmd === 'next') {
      if (r.errors.length) { r.errors.forEach((e) => console.log(`✗ ${e}`)); return 1; }
      r.stops.forEach((s) => console.log(`■ 止まる: ${s}`));
      r.notes.forEach((s) => console.log(`・${s}`));
      const d = decide(loadResults(base), brief, status, r.held);
      if (d.errors.length) { d.errors.forEach((e) => console.log(`✗ ${e}`)); return 1; }
      d.out.forEach((o) => console.log(`◆ ${o.text}`));
      const gr = loadGrades(base);
      if (gr.errors.length) { gr.errors.forEach((e) => console.log(`✗ ${e}`)); return 1; }
      const steps = [...nextSteps(plan, r.held, brief), ...gradeSteps(plan, gr.list)];
      steps.forEach((s) => console.log(`→ ${s}`));
      if (!steps.length) console.log('→ 残りの問いはありません。目的に答えが出たかを確かめ、レポートを仕上げます');
      const roomFile = join(dir, 'room.json');
      const pageBase = existsSync(roomFile) ? JSON.parse(readFileSync(roomFile, 'utf8')).page_base : '';
      if (pageBase) console.log(`・報告に付けるリンク（計画と今の位置）: ${pageBase}${theme}/`);
      if (brief.keep_going && (status.waiting_human || []).length) console.log(`・人待ちがある。このターンを終える前に auto.mjs wake ${theme} --record で次の起床を必ず予約する（起きたらまず答えを読む）`);
      return r.stops.length ? 3 : 0;
    }
    if (cmd === 'answers') { // 起床のたびに最初に回す: 人待ちの項目に答えが来たか。--apply で waiting_human から外し、decisions に人の決定として足す。0 = 答えが来た／1 = 来ていない
      const xs = answersOf(status, loadApprovals(dir), loadThreads(dir));
      const got = xs.filter((x) => x.answer);
      for (const x of xs) console.log(x.answer ? `✓ ${x.item || '案件'} ← 「${x.answer}」（${x.via}・カード ${x.card}）: ${x.ask}` : `… ${x.item || '案件'} はまだ答えが無い${x.card ? `（カード ${x.card}）` : '（カードの id を card に書くと拾える）'}: ${x.ask}`);
      if (!xs.length) console.log('人待ちは無い');
      if (got.length && files.includes('--apply')) {
        const done = new Set(got.map((x) => x.card));
        status.waiting_human = status.waiting_human.filter((w) => !(w && typeof w === 'object' && done.has(String(w.card || ''))));
        status.decisions = [...(isList(status.decisions) ? status.decisions : []), ...got.map((x) => ({ date: today, what: `${x.item ? `${x.item}: ` : ''}${x.ask} → ${x.answer}`, by: '人' }))];
        writeFileSync(join(base, 'status.json'), JSON.stringify(status, null, 2) + '\n');
        console.log(`→ ${got.length} 件を waiting_human から外し、decisions に書いた。答えに沿って plan.json を直して進める`);
      }
      return got.length ? 0 : 1;
    }
    if (cmd === 'can-merge') {
      const request = opt('--request');
      const heldNames = Object.keys(r.held).filter((k) => !(plan.questions || []).some((q) => String(q.id) === k)); // 問いの id で止めた分は依頼名ではない
      const reasons = [...r.errors, ...r.stops.map((s) => `止まる条件: ${s}`), ...canMerge(brief, files)];
      if (request && r.held[request]) reasons.push(`依頼 ${request} は止めています（${r.held[request]}）`);
      if (!request && heldNames.length) reasons.push(`止めている依頼があります（${heldNames.join('・')}）。どの依頼の変更かを --request <依頼名> で渡してください`);
      if (reasons.length) { reasons.forEach((s) => console.log(`✗ ${s}`)); console.log('→ 人に承認を求めてください'); return 1; }
      console.log('✓ 場所と予算の条件は満たしています。検査が通り、Evaluator が合格を出していればマージできます');
      return 0;
    }
    console.error(`誤り: 知らない命令 ${cmd}`);
    return 2;
  } catch (e) {
    console.error(`誤り: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) { const code = main(process.argv.slice(2)); if (code !== null) process.exit(code); } // serve は null（立てたまま）
