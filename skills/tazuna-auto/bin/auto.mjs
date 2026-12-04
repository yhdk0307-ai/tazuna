#!/usr/bin/env node
// auto.mjs — tazuna-auto の道具（雛形を置く・形を検査する・次の作業を出す・AI がマージしてよいかを判定する）。
//   node auto.mjs init <テーマ> [--dir tazuna/hub]
//   node auto.mjs check <テーマ> [--dir …] [--today YYYY-MM-DD]
//   node auto.mjs next <テーマ> [--dir …]
//   node auto.mjs can-merge <テーマ> <ファイル…> [--dir …] [--today YYYY-MM-DD]
//   node auto.mjs room [--dir …] [--out <dir>/room.html] [--config <dir>/room.json] [--today YYYY-MM-DD] [--merged <PR 番号の JSON 一覧>]
//   node auto.mjs reports [--dir …] --out <dir>   レポートの入口が .md の案件を、読める HTML にする（<out>/<案件>/index.html）
//   node auto.mjs now <テーマ> [--dir …]   案件の入口 now.md（各役が毎回読む短い 1 枚）を状態ファイルから書く
//   node auto.mjs patrol [--dir …] [--records <[{ path, at }] の JSON>] [--now ISO]   見回り 1 回を patrol.json に書く
//   node auto.mjs patrol-hand [--dir …] --path <記録のパス> --to <スレッドの code> [--now ISO]   記録を担当へ渡した印
//   node auto.mjs ledger [--dir …] --name <台帳> --source <元の SHA> --copied <台帳の 2 行目の SHA> [--label <名>] [--source-at ISO] [--input-at ISO] [--now ISO]   写しを確かめた印（patrol.json の ledgers）
//   node auto.mjs ledger-note [--dir …] [--now ISO]   秘書が読む「台帳の確認時刻」の本文（最後に確かめた時刻・元のコミット・入力元の最終更新・判定）
//   node auto.mjs audit [--dir …] [--now ISO] [--json]   止まり（AI 側）を出す（書き換えない・終わりのコードはいつも 0）
//   node auto.mjs setup [--dir …] [--answer <状態>=<選択肢>[,…]] [--defaults] [--ask] [--reset <状態>] [--write] [--check] [--json]   立ち上げ（状態遷移のインタビュー）と配置の点検
//   node auto.mjs serve [--dir …] [--host 127.0.0.1] [--port 8765]   ダッシュボード・計画シート・回答の受け口を手元で立てる
//   node auto.mjs watch <P> [--dir …] [--source git|dir] [--every 30] [--max 3300]   番人の見張り: 自分宛ての mail・ボタンの記録が来るまで AI を使わずに待ち、来たら 1 行出して終わる
// 依存ゼロ（Node 18+ の標準のみ）。ファイルを書くのは init・room・now・reports・patrol・patrol-hand・ledger だけ。

import { execFileSync } from 'node:child_process';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { effectiveStance, loadClaude, loadClaudeRows, loadGithub, mergeRows, parseTokenMode, readGithub, STANCES, stanceButtonsHtml, stanceText, tilesHtml, tokenBreakdown, tokenBrake, tokenSectionHtml, usageConfig, weekStart } from './usage.mjs';

import { enOf, activeStates, answer, detectAnswers, optionsFor, loadFlow, loadSetup, localReplies, LOCAL, nextState, placeGraph, placeStatus, placeText, serve, setupText, todoText, withDefaults, writeSetup } from './setup.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATES = join(HERE, '../templates');
const ROOM = join(HERE, '../room');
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
    ...(b.keep_going && typeof b.keep_going === 'object' ? [`keep_going: { every_hours: ${n(b.keep_going.every_hours, 1)}, per_day: ${n(b.keep_going.per_day, 8)}, notice_hours: ${n(b.keep_going.notice_hours, 2)}, explainer: ${['own', 'shared', 'researcher'].includes(b.keep_going.explainer) ? b.keep_going.explainer : 'own'} }`] : []),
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
      for (const k of ['every_hours', 'per_day', 'notice_hours']) if (!posInt(kg[k])) errors.push(`brief: keep_going.${k} は 1 以上の整数にしてください`);
      if (!KG_EXPLAINER.includes(kg.explainer)) errors.push(`brief: keep_going.explainer は ${KG_EXPLAINER.join(' / ')} のどれか`);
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
// 答えを読む（起床のたびに最初に）: 人待ち（waiting_human）の札が決まったか（ダッシュボードのボタン）、スレッドのステータスの answers（チャットのカード）に答えがあるか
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
export function lintApproval(a, name) {
  const e = []; const at = name || (a && a.id) || '?';
  if (!a || typeof a !== 'object' || Array.isArray(a)) return [`${at}: 中身がオブジェクトでない`];
  if (!APPROVAL_ID.test(String(a.id || ''))) e.push(`${at}: id は英数字・_・.・- だけ（80 字まで）`);
  else if (name && name !== `${a.id}.json`) e.push(`${at}: ファイル名は <id>.json にする`);
  if (!String(a.ask || '').trim()) e.push(`${at}: ask（何を決めてほしいか）が無い`);
  if (!isList(a.options) || !a.options.length || a.options.some((x) => typeof x !== 'string' || !x.trim())) e.push(`${at}: options（選択肢）を 1 つ以上書く`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.since || ''))) e.push(`${at}: since は YYYY-MM-DD`);
  if (a.pr !== undefined && a.pr !== null && !Number.isInteger(a.pr)) e.push(`${at}: pr は番号（整数）`);
  if (a.merge_on !== undefined && (!Number.isInteger(a.pr) || !isList(a.options) || !a.options.includes(a.merge_on))) e.push(`${at}: merge_on は options のどれかで、pr が要る`);
  if (a.due !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(a.due))) e.push(`${at}: due（いつまでに答えてほしいか）は YYYY-MM-DD`);
  // 予告の札: notice_until（この時刻まで止められなければ進む）。ボタンは「止める」1 つだけ
  if (a.notice_until !== undefined && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(a.notice_until)) || Number.isNaN(Date.parse(a.notice_until)))) e.push(`${at}: notice_until は YYYY-MM-DDTHH:MM+09:00（この時刻まで止められなければ進む）`);
  else if (a.notice_until !== undefined && (!isList(a.options) || a.options.length !== 1)) e.push(`${at}: 予告の札の options は「止める」1 つだけ`);
  if (a.blocks !== undefined && (typeof a.blocks !== 'string' || !a.blocks.trim())) e.push(`${at}: blocks は「これが決まるまで何が止まるか」を 1 行で書く`);
  if (a.role !== undefined && !ROLE_KEYS.includes(a.role)) e.push(`${at}: role は ${ROLE_KEYS.join('・')} のどれか（改善案の札に書く）`);
  if (a.sha !== undefined && !/^[0-9a-f]{40}$/.test(String(a.sha))) e.push(`${at}: sha は 40 桁`);
  // card（任意）: 同じ件をチャットに出した判断カードの id。ダッシュボードで答えたら、担当スレッドがこのカードを閉じる（2026-11-29 計画シート answer_both_20261129）
  if (a.card !== undefined && !/^[\w-]{6,80}$/.test(String(a.card))) e.push(`${at}: card は判断カードの id（英数字と _ -）`);
  if (a.then !== undefined && (!isList(a.then) || !isList(a.options) || a.then.length !== a.options.length || a.then.some((x) => typeof x !== 'string'))) e.push(`${at}: then は options と同じ数の「押すと何が起きるか」（1 行ずつ）`);
  if (a.recommended !== undefined && (!Number.isInteger(a.recommended) || !isList(a.options) || a.recommended < 0 || a.recommended >= a.options.length)) e.push(`${at}: recommended は options の番号（0 から）`);
  for (const k of ['reason', 'detail', 'sheet']) if (a[k] !== undefined && (typeof a[k] !== 'string' || !a[k].trim())) e.push(`${at}: ${k} は文字で書く`);
  if (a.state === 'waiting') { if ('chose' in a || 'decided_at' in a || 'by' in a) e.push(`${at}: 待ちの件に chose・decided_at・by は書けない`); }
  else if (a.state === 'decided') { if (!isList(a.options) || !a.options.includes(a.chose)) e.push(`${at}: chose は options のどれか`); }
  else e.push(`${at}: state は waiting か decided`);
  return e;
}
export function loadApprovals(dir) {
  const base = join(dir, 'approvals'); const out = { waiting: [], decided: [], errors: [] };
  if (!existsSync(base)) return out;
  for (const name of readdirSync(base).filter((n) => n.endsWith('.json')).sort()) {
    let a; try { a = JSON.parse(readFileSync(join(base, name), 'utf8')); } catch (e) { out.errors.push(`${name}: JSON として読めない`); continue; }
    const e = lintApproval(a, name);
    if (e.length) { out.errors.push(...e); continue; }
    const x = { id: a.id, from: String(a.from || ''), case: a.case ? String(a.case) : '', request: a.request ? String(a.request) : '', ask: String(a.ask), options: a.options.map(String), pr: a.pr || null, merge_on: a.merge_on ? String(a.merge_on) : '', blocks: a.blocks ? String(a.blocks) : '', due: a.due ? String(a.due) : '', role: a.role ? String(a.role) : '', sha: a.sha ? String(a.sha) : '', thread: a.thread ? String(a.thread) : '', card: a.card ? String(a.card) : '', then: isList(a.then) ? a.then.map(String) : [], recommended: Number.isInteger(a.recommended) ? a.recommended : -1, reason: a.reason ? String(a.reason) : '', detail: a.detail ? String(a.detail) : '', sheet: a.sheet ? String(a.sheet) : '', notice_until: a.notice_until ? String(a.notice_until) : '', since: a.since, chose: a.chose ? String(a.chose) : '', decided_at: a.decided_at ? String(a.decided_at) : '' };
    out[a.state].push(x);
  }
  // 押す順: ほかを止めている件（blocks あり）が上、同じなら古い順
  out.waiting.sort((a, b) => (!!b.blocks - !!a.blocks) || (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
  return out;
}

// 人が押した記録（受け口が置いたファイル）を確かめて、札を「決まった」にする。動かすのは CI だけ。
//   記録の形: ---\n…\nsig: <hex>\n---\n\n{"id":"…","chose":"…"}\n   署名 = HMAC-SHA256(鍵, "<path>\n<本文>")
// 鍵は受け口と CI だけが持つ。AI は記録の置き場に書けても、署名は作れない。
export function signReply(key, path, text) { return createHmac('sha256', key).update(`${path}\n${text}`).digest('hex'); }
// trusted = 署名は別の場所で確かめ済み（受け口の /api/verify・手元のサーバーの本人の PC からの押下）
// 受け口のブランチの押した記録（<どこか>/approvals/<stamp>_<札の id>.md。置き場の上の階層は受け口の設定しだい）
const RECORD = /(?:^|\/)approvals\/[0-9]{8}T[0-9]{6}Z_([A-Za-z0-9][A-Za-z0-9_.-]*)\.md$/;
// 札が waiting のまま残っている記録だけ（古い順・同じ札は最初の 1 件）
export function pendingRecords(dir, paths) {
  const seen = new Set(); const out = [];
  for (const p of [...paths].sort()) {
    const m = RECORD.exec(p); if (!m || seen.has(m[1])) continue;
    const f = join(dir, 'approvals', `${m[1]}.json`);
    if (!existsSync(f)) continue;
    let a; try { a = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
    if (a.state !== 'waiting') continue;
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
  if (!existsSync(file)) return bad(`札が無い: ${id}`);
  let a; try { a = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return bad('札が読めない'); }
  if (lintApproval(a, `${id}.json`).length) return bad('札の形が違う');
  if (a.state !== 'waiting') return bad(`もう決まっている: ${id}`);
  if (!a.options.includes(body.chose)) return bad('選択肢に無い答え');
  const next = { ...a, state: 'decided', chose: body.chose, decided_at: now, by: 'human', ...(path ? { record: path } : {}) };
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return { ok: true, id, chose: body.chose, pr: a.pr || null, merge: !!a.pr && a.merge_on === body.chose, sha: a.sha || '', ask: a.ask };
}

// 役ごとの物差し。記録（status.json・results/・札）から数えるだけで、判断はしない
//   統括:      人に聞いた回数 / 人待ちの日数（札の since から決まるまで）/ AI が自分で進めたマージ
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
//   名前を英語へ変えている途中でも、古い札・ステータスの名前が担当へ届くように
export const namesOf = (t) => [t?.role, t?.label, ...(Array.isArray(t?.aliases) ? t.aliases : []), enOf(t?.role)].filter((x) => x !== undefined && x !== null && String(x).trim()).map(String);
// ダッシュボードで英語名の横に添える日本語（label）。無ければ空
const labelTag = (t) => (t && t.label && t.label !== (t.role || t.name) ? `<small class="lbl" style="opacity:.6;font-weight:400;margin-left:.4em">${esc(t.label)}</small>` : '');
export const isNamed = (t, name) => !!name && namesOf(t).includes(String(name));
const codeOf = (s) => String((/(?:^|[^A-Za-z0-9])([A-Za-z]\d+-[A-Za-z]?\d+)(?![A-Za-z0-9])/.exec(String(s || '')) || [])[1] || '').toUpperCase();
// 札（from）がスレッド t のものか: from の中の code が t の code と同じ、または from が t の名前のどれか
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
    if (pr.wake !== undefined && !wakeOf(pr)) { out.errors.push(`registry.json: ${pr.id} の wake は { "type": "watcher" } か { "type": "interval", "every_min": 分 }`); continue; }
    out.projects.push({ id: String(pr.id), code: pr.code ? String(pr.code) : '', name: String(pr.name || pr.id), ...(pr.label ? { label: String(pr.label) } : {}), threads, ...(pr.bell ? { bell: pr.bell } : {}), ...(pr.wake ? { wake: wakeOf(pr) } : {}) });
  }
  out.projects.sort(byCode);
  return out;
}

// スレッドのステータス: <dir>/threads/<id>.json = { role, updated: "YYYY-MM-DD", now, next?, waiting? }
// 各スレッドが自分の 1 件だけを書き、統括とダッシュボードが読む。書けるキーはこの 5 つだけ（どれも 1 行の文字）
const THREAD_KEYS = ['role', 'updated', 'now', 'next', 'waiting', 'live', 'answered', 'answers', 'url', 'scheduled', 'session'];
// 定期待ちのスレッド（2026-11-30 P4 の依頼 scheduled-thread-names）: 定期実行・番人の続くスレッド。止まっていても人を待っていない。
// 印は registry かステータスの scheduled（いつ起きるかの 1 行。例「7:40・18:40 JST」）か、題名の頭の「[Scheduled]」「【定期実行】」
export const SCHED_MARK = /^\s*(?:\[Scheduled\]|【定期実行】)/i;
export const isScheduled = (t, st) => !!(t?.scheduled || st?.scheduled || namesOf(t || {}).some((n) => SCHED_MARK.test(n)) || SCHED_MARK.test(String(st?.role || '')));
export function lintThread(t, at = 'thread') {
  const e = []; const line = (x) => typeof x === 'string' && x.trim() && !/[\r\n]/.test(x) && x.length <= 200;
  if (!t || typeof t !== 'object' || isList(t)) return [`${at}: { role, updated, now } の形で書く`];
  for (const k of Object.keys(t)) if (!THREAD_KEYS.includes(k)) e.push(`${at}: 書けるのは ${THREAD_KEYS.join('・')} だけ（${k} は不可）`);
  if (!line(t.role)) e.push(`${at}: role（役割の名前）が無い`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(t.updated || ''))) e.push(`${at}: updated は YYYY-MM-DD`);
  if (!line(t.now)) e.push(`${at}: now（いましていること）を 1 行（200 字まで）で書く`);
  for (const k of ['next', 'waiting', 'scheduled']) if (t[k] !== undefined && t[k] !== '' && !line(t[k])) e.push(`${at}: ${k} は 1 行（200 字まで）の文字（無いときは空か書かない）`);
  // live（任意・統括だけが書く）: 自分のプロジェクトのスレッド一覧の状態を写す。{ "<スレッドの URL に含まれる id>": "working" など }
  if (t.live !== undefined) {
    if (!t.live || typeof t.live !== 'object' || isList(t.live) || Object.keys(t.live).length > 100) e.push(`${at}: live は { "スレッドの id": "状態" } の形で 100 件まで`);
    else for (const [k, x] of Object.entries(t.live)) if (!/^[\w-]{6,}$/.test(k) || !LIVE_STATES.includes(x)) e.push(`${at}: live の ${k} は ${LIVE_STATES.join('・')} のどれか`);
  }
  // answered（任意）: スレッドのカードや文字で人がもう答えた札の id。ダッシュボードはその札を「答え済み」に畳む（札のファイルは書き換えない）
  // url（任意）: そのスレッドを開く URL。registry に無いスレッドも、このファイルだけで PROJECTS に出る（withCases）
  if (t.url !== undefined && !/^https:\/\/[^\s"<>]{1,300}$/.test(String(t.url))) e.push(`${at}: url は https で始まる 1 行`);
  // session（任意）: このスレッド自身のセッション id（get_session で分かる）。トークンの集計が、セッションの実測をスレッドへ結び付けるために読む
  if (t.session !== undefined && !/^[\w-]{8,80}$/.test(String(t.session))) e.push(`${at}: session はセッションの id（英数字と _ -）`);
  if (t.answered !== undefined && (!isList(t.answered) || t.answered.length > 100 || t.answered.some((x) => typeof x !== 'string' || !/^[\w.-]{1,80}$/.test(x)))) e.push(`${at}: answered は札の id の一覧（100 件まで）`);
  // answers（任意）: チャットのカードで人が選んだ答え { "札の id": "選んだ選択肢" }。ダッシュボードはその札を「チャットで答えた（…）」に畳む
  if (t.answers !== undefined && (!t.answers || typeof t.answers !== 'object' || isList(t.answers) || Object.keys(t.answers).length > 100 || Object.entries(t.answers).some(([k, v]) => !/^[\w.-]{1,80}$/.test(k) || typeof v !== 'string' || !v.trim() || v.length > 200 || /[\r\n]/.test(v)))) e.push(`${at}: answers は { "札の id": "選んだ答え（1 行）" }（100 件まで）`);
  return e;
}
// スレッドがいま動いているか（任意）。<dir>/live.json = { "at": "YYYY-MM-DDTHH:MM", "threads": { "<スレッドの URL に含まれる id>": "working" | "blocked" | "review_ready" | "done"（待機中） | "resolved"（完了） | "stopped" | "failed" } }
// 統括などが自分のプロジェクトの一覧から書き写す。読めないものは無視する（表示は更新日の印に戻る）
export const LIVE_STATES = ['working', 'blocked', 'review_ready', 'done', 'resolved', 'stopped', 'failed'];
// 他のプロジェクトの統括は、自分のステータスファイルの live に同じ形で書く（ステータスだけの PR で届く）。両方あれば足し合わせる
export function loadLive(dir, th) {
  const threads = {}; let at = ''; const ats = {}; // ats: 鍵ごとに、その状態を書き写した日（新しい方が勝つ。古い入力待ちを信じ続けないため 2026-11-30）
  const f = join(dir, 'live.json');
  if (existsSync(f)) {
    let v = null; try { v = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { v = null; }
    for (const [k, x] of Object.entries((v && v.threads) || {})) if (/^[\w-]{6,}$/.test(k) && LIVE_STATES.includes(x)) threads[k] = x;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(v?.at || ''))) at = v.at;
    for (const k of Object.keys(threads)) ats[k] = at.slice(0, 10);
  }
  for (const t of th?.list || []) for (const [k, x] of Object.entries(t.live || {})) {
    const d = String(t.updated || '').slice(0, 10);
    if (ats[k] && d && d < ats[k]) continue; // より新しい写しがある
    threads[k] = x; ats[k] = d || ats[k] || '';
  }
  return { at, threads, ats };
}
export function loadThreads(dir) {
  const sub = join(dir, 'threads'); const out = { list: [], errors: [] };
  if (!existsSync(sub)) return out;
  for (const f of readdirSync(sub).filter((x) => x.endsWith('.json')).sort()) {
    let t; try { t = JSON.parse(readFileSync(join(sub, f), 'utf8')); } catch (e) { out.errors.push(`threads/${f}: JSON として読めない`); continue; }
    const e = lintThread(t, `threads/${f}`);
    if (!/^[A-Za-z0-9][\w.-]*\.json$/.test(f)) e.push(`threads/${f}: ファイル名は英数字と . _ -`);
    if (out.list.some((x) => x.role === t?.role)) e.push(`threads/${f}: role「${t.role}」のファイルが 2 つある`);
    if (e.length) { out.errors.push(...e); continue; }
    out.list.push({ id: f.replace(/\.json$/, '').toLowerCase(), role: t.role, updated: t.updated, now: t.now, next: t.next || '', waiting: t.waiting || '', live: t.live || {}, answered: t.answered || [], answers: t.answers || {}, url: t.url || '', ...(t.scheduled ? { scheduled: t.scheduled } : {}), ...(t.session ? { session: String(t.session) } : {}) });
  }
  return out;
}

// ---- Action Required に出すもの（表示だけ。札のファイルは書き換えない。札を決まったにするのは人のボタンだけ）----
// 札を畳む: id が test- で始まる試しの札・pr がマージ済みの札・since から STALE_DAYS 日以上たった札。数には入れない
//   マージ済みの PR は、案件の status.json の merges と、任意の一覧（--merged <file> か <dir>/merged.json。PR 番号の JSON 一覧）から取る
export const STALE_DAYS = 7;
//   answered: 人がもう答えた印（見回りの記録 patrol.json から answeredOf で作る）。ボタンを押した札・回答を送った計画シートの札は
//   「答え済み（反映待ち）」として畳む。札を decided にするのは CI だけなので、ファイルはそのまま
// 予告の時刻を日本時間の「M/D HH:MM」で出す
export function noticeAt(t) { const d = new Date(Date.parse(t) + 9 * 3600e3); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; }
export function foldApprovals(waiting, today, merged, answered, now = Date.now()) {
  const done = new Set([...(merged || [])].map(Number)); const active = []; const stale = [];
  const ans = answered || { cards: {}, sheets: {} };
  const after = (t, a) => t && (!a.since || String(t).slice(0, 10) >= String(a.since).slice(0, 10));
  // シートの名前: 札の sheet（URL）から。無ければ id が「<名前>-sheet」なら、答えのあるシートのうち「<名前>_」で始まるもの（例: tazuna_setup-sheet → tazuna_setup_20261127）
  const sheetOf = (a) => (/([^/]+)\.html(?:[?#].*)?$/.exec(String(a.sheet || '')) || [])[1] || (/^(.+)-sheet$/.exec(String(a.id)) ? Object.keys(ans.sheets || {}).filter((k) => k.startsWith(`${/^(.+)-sheet$/.exec(String(a.id))[1]}_`)).sort().pop() || '' : '');
  // 置き換わった札: スレッドのステータスの waiting が札の id を名指ししていれば、そのスレッドの今の人待ちはその札だけ。
  // 同じスレッドの他の札（ステータスの日付より前に出したもの）は答え済みとみなす（スレッドのカードで答えたのに answered を書き忘れた分。2026-11-28）
  const ids = new Set((waiting || []).map((a) => String(a.id)));
  const superseded = {};
  for (const c of ans.current || []) {
    const named = (String(c.waiting || '').match(/[A-Za-z0-9][\w.-]*/g) || []).filter((w) => ids.has(w));
    for (const n of named) {
      const url = ((waiting || []).find((a) => String(a.id) === n) || {}).thread;
      if (!url) continue;
      for (const a of waiting) if (a.thread === url && !named.includes(String(a.id)) && (!a.since || !c.updated || String(a.since) <= String(c.updated))) superseded[a.id] = n;
    }
  }
  // 後の札に答えた: 同じスレッドで後から出した札に人が答えていれば、それより前の札も答え済みとみなす（スレッドは順に聞くため。2026-11-28）
  for (const b of waiting || []) {
    if (!b.thread || !after(ans.cards[b.id], b)) continue;
    for (const a of waiting) if (a !== b && a.thread === b.thread && a.since && b.since && String(a.since) < String(b.since) && !superseded[a.id]) superseded[a.id] = b.id;
  }
  for (const a of waiting || []) {
    const age = today && a.since ? Math.round((dayOf(today) - dayOf(a.since)) / 864e5) : 0;
    const why = /^test-/.test(String(a.id)) ? '試しの札' : superseded[a.id] ? `新しい札 ${superseded[a.id]} に置き換わった（同じスレッド）` : a.notice_until && Date.parse(a.notice_until) <= now ? '予告の時刻を過ぎた（止められなかったので進めた）' : a.pr && done.has(Number(a.pr)) ? `#${a.pr} はマージ済み` : after(ans.cards[a.id], a) && ans.chat?.[a.id] ? `チャットで答えた（${ans.chat[a.id]}）` : after(ans.cards[a.id], a) ? '答え済み（反映待ち）' : sheetOf(a) && after(ans.sheets[sheetOf(a)], a) ? '計画シートで答え済み' : age >= STALE_DAYS ? `${age} 日前の札` : '';
    if (why) stale.push({ ...a, why }); else active.push(a);
  }
  return { active, stale };
}
// 見回りの記録から「人がもう答えた」印を作る: { cards: { 札の id: 押した時刻 }, sheets: { シート名: 送った時刻 } }
//   threads（任意・loadThreads の list）: ステータスの answered にある札は、そのステータスの日付で答え済み
export function answeredOf(patrol, threads) {
  const cards = {}; const sheets = {}; const current = []; const chat = {};
  for (const t of threads || []) for (const id of [...(t.answered || []), ...Object.keys(t.answers || {})]) cards[id] = cards[id] > t.updated ? cards[id] : t.updated;
  for (const t of threads || []) for (const [id, v] of Object.entries(t.answers || {})) chat[id] = v;
  for (const t of threads || []) if (t.waiting) current.push({ waiting: String(t.waiting), updated: t.updated });
  for (const r of patrol?.records || []) {
    const at = r.at || recordAt(r.path); const id = recordCard(r.path);
    const p = norm(String(r.path || '')).split('/');
    if (id) cards[id] = cards[id] > at ? cards[id] : at;
    else if (p.length >= 2) { const k = p[p.length - 2]; sheets[k] = sheets[k] > at ? sheets[k] : at; }
  }
  return { cards, sheets, current, chat };
}
// git の履歴からマージ済みの PR 番号を拾う（squash の題の末尾「(#1234)」と、マージコミットの「Merge pull request #1234」）。git が無ければ空
export function mergedFromGit(dir) {
  try {
    const log = execFileSync('git', ['log', '--format=%s', '-n', '5000'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return [...log.matchAll(/\(#(\d+)\)\s*$|^Merge pull request #(\d+)/gm)].map((m) => Number(m[1] || m[2]));
  } catch { return []; }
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
// 受け口（review-replies）にある計画シートの回答: { シート名: 最後に送った時刻 }。見回りの記録が遅れても、答えたシートの札を畳めるように
// origin/<名> が無ければ、その枝だけ取ってくる。1 本の枝だけを clone した場所では `git fetch origin <名>` が origin/<名> を作らず、
//   受け口が「0 件」に見えて答えが拾えなかった（2026-11-23）。取れなければ false
export function ensureRemoteRef(dir, ref) {
  const run = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try { run(['rev-parse', '-q', '--verify', `${ref}^{commit}`]); return true; } catch { /* 無い */ }
  const m = /^origin\/(.+)$/.exec(String(ref)); if (!m) return false;
  try { run(['fetch', '-q', 'origin', `+refs/heads/${m[1]}:refs/remotes/origin/${m[1]}`]); run(['rev-parse', '-q', '--verify', `${ref}^{commit}`]); return true; } catch { return false; }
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

// git の履歴から「札に答えて動いた」印を拾う（書き忘れを機械で埋める）。札の since 以降に main に入ったコミットのうち:
//   ・説明文に札の id があり、札・ステータス・見回りの記録以外も変えたもの（答えを受けて出した PR。札を出すコミットや「まだ待っている」と書くステータスは数えない）
//   ・役 brief の札（承認条件を直すか）なら、その案件の brief.yaml を変えたもの
// 返すのは { 札の id: コミットの日付 }。git が無ければ空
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
      const day = String(date).slice(0, 10);
      for (const a of ws) {
        if (day < String(a.since).slice(0, 10)) continue;
        const own = files.length && files.every((x) => x.startsWith(`${pre}approvals/`) || x.startsWith(`${pre}threads/`) || x === `${pre}patrol.json` || x === `${pre}summary.md`); // 札を出す・ステータスを書くだけのコミットは数えない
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
// スレッドのステータスの waiting から、札の無い人待ちを拾う（足し忘れの受け皿）。札が 1 枚でもそのスレッドを指していれば出さない
const NO_WAIT = /^(?:(?:なし|無し|ない|-|—|ー|none|n\/a)(?:[（(、。:：\s].*)?)?$/i; // 「なし（…）」のように後ろに説明が付いても無し
// ステータスの人待ちの賞味期限: 書き直しが THREAD_WAIT_DAYS 日より古い人待ちは Action Required に出さない（答えたのにスレッドが
// waiting を消し忘れたものが残り続けるため。2026-11-28）。代わりに System Issues の「ステータスの書き忘れ」に出し、統括が書き直させる
export const THREAD_WAIT_DAYS = 3;
export const LIVE_DAYS = 2; // スレッドの一覧の写し（live）を信じる日数
const waitOld = (st, today) => !!(today && st.updated && (dayOf(today) - dayOf(st.updated)) / 864e5 > THREAD_WAIT_DAYS);
export function threadWaits(o, old = false) {
  const all = [...(o.approvals?.waiting || []), ...(o.approvals?.decided || []).filter((a) => o.today && a.decided_at && String(a.decided_at).slice(0, 10) >= String(o.today))];
  const projects = o.registry?.projects || [];
  const out = [];
  // スレッドの一覧で入力待ち（live の blocked）のスレッドは、本当に人を待っている。古い人待ちでも Action Required に残す（2026-11-29 P2 の連絡）
  // ただし写しが LIVE_DAYS 日より古い入力待ちは信じない（11/20 の live.json の blocked が 10 日残り、答えた後も Action Required に出続けた。2026-11-30）
  const liveFresh = (k) => { const d = o.live?.ats?.[k]; return !o.today || !d || (dayOf(o.today) - dayOf(d)) / 864e5 <= LIVE_DAYS; };
  // 定期待ちのスレッド（isScheduled）の blocked は次の定期実行を待っているだけ。人待ちに数えない（2026-11-30 P4 の依頼）
  const schedUrls = [...projects.flatMap((p) => (p.threads || []).filter((t) => isScheduled(t, (o.threads?.list || []).find((x) => statusOfThread(x, t)))).map((t) => t.url)), ...(o.threads?.list || []).filter((x) => isScheduled(null, x)).map((x) => x.url)].filter(Boolean);
  const blockedKeys = Object.entries(o.live?.threads || {}).filter(([k, v]) => v === 'blocked' && liveFresh(k) && !schedUrls.some((u) => u.includes(k))).map(([k]) => k);
  // waiting に書いた札（「札 <id>」）が決まった・その PR がマージ済みなら、人待ちは済み（スレッドが waiting を消し忘れても畳む。2026-11-30）
  const decidedIds = new Set([...(o.approvals?.decided || [])].map((a) => a.id));
  const mergedSet = new Set([...(o.merged || [])].map(Number));
  const cardDone = (w) => { const ids = [...String(w || '').matchAll(/札\s*([\w-]+)/g)].map((x) => x[1]); return ids.length > 0 && ids.every((id) => decidedIds.has(id) || [...(o.approvals?.waiting || [])].some((a) => a.id === id && a.pr && mergedSet.has(Number(a.pr)))); };
  const isBlocked = (url) => !!url && blockedKeys.some((k) => url.includes(k));
  const hasCard = (url, t) => all.some((a) => (url && a.thread === url) || fromThread(a, t));
  for (const st of o.threads?.list || []) {
    if (NO_WAIT.test(String(st.waiting || '').trim()) || cardDone(st.waiting)) continue;
    let pr = null; let rt = null;
    for (const p of projects) { const t = p.threads.find((x) => statusOfThread(st, x)); if (t) { pr = p; rt = t; break; } }
    const code = rt?.code || (/^[a-z]\d+-[a-z]?\d+$/i.test(String(st.id || '')) ? String(st.id).toUpperCase() : '');
    if (!pr && code) pr = projects.find((p) => p.code && code.startsWith(`${p.code}-`)) || null;
    const url = rt?.url || (all.find((a) => fromThread(a, rt || { role: st.role, code }) && a.thread) || {}).thread || '';
    if ((waitOld(st, o.today) && !isBlocked(url)) !== old) continue; // old=false: 新しい人待ち＋入力待ちのスレッドの人待ち（Action Required）。old=true: 古い人待ちだけ（System Issues）
    if (hasCard(url, rt || { role: st.role, code })) continue;
    out.push({ role: st.role, label: rt?.label || '', code, project: pr ? pr.name : '', url, waiting: String(st.waiting), updated: st.updated });
  }
  // 札も waiting も無いのに一覧で入力待ちのスレッド（スレッドで聞いて札を書き忘れた分）を、仮の人待ちとして出す
  if (!old) for (const p of projects) for (const t of p.threads || []) {
    if (!isBlocked(t.url) || out.some((w) => w.url === t.url || (t.code && w.code === t.code))) continue;
    const st = (o.threads?.list || []).find((x) => statusOfThread(x, t));
    if (st && !NO_WAIT.test(String(st.waiting || '').trim())) continue; // waiting があれば上で扱った（札があって出さなかった分も含む）
    if (hasCard(t.url, t)) continue;
    out.push({ role: t.role, label: t.label || '', code: t.code || '', project: p.name || '', url: t.url, waiting: '入力待ち（スレッドで聞いている。札が無いので、中身はスレッドを開いて確かめる）', updated: o.live?.at ? String(o.live.at).slice(0, 10) : (st?.updated || '') });
  }
  return out;
}
// ---- 置き場所: 札・人待ち・止まりを「プロジェクト › スレッド」に振り分ける（表示だけ）----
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
  const r = (x.url && hitT((t) => t.url && t.url === x.url))
    || (x.role && hitT((t) => isNamed(t, x.role)))
    || (code && hitT((t) => t.code && t.code.toUpperCase() === code))
    || (x.case && hitT((t) => (t.cases || []).includes(x.case)));
  if (r) return { pcode: r.p.code || r.p.id, pname: r.p.name, tcode: r.t.code || '', trole: r.t.role };
  const base = (u) => String(u || '').split('?')[0];
  // from の「P3 統括」のようなプロジェクトの番号（スレッドの code ではない）
  const pfrom = (PCODE_IN.exec(String(x.from || '')) || [])[1] || '';
  // URL の ? の前（チャンネル）で探すときは、そのチャンネルを統括（-00）に持つプロジェクトを先に選ぶ。
  //   別プロジェクトのスレッドの URL が一時的に同じチャンネルを指しても、登録の順で前のプロジェクトへ吸われないように（2026-11-29 P3 の札が P0 に出た件）
  const chan = x.url && String(x.url).includes('?') ? base(x.url) : '';
  const p = (x.case && ps.find((q) => (q.cases || []).includes(x.case)))
    || (x.project && ps.find((q) => q.code === x.project || q.id === x.project))
    || (code && ps.find((q) => q.code && code.startsWith(`${q.code.toUpperCase()}-`)))
    || (pfrom && ps.find((q) => q.code && q.code.toUpperCase() === pfrom.toUpperCase()))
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
    g.count = g.threads.reduce((a, t) => a + t.items.length, 0);
  }
  return groups;
}

// ---- 見回りと止まり（§10）----
// 見回りの記録: <dir>/patrol.json = { last_run: ISO, records: [{ path, at, seen, handed, to }] }
//   記録（人が押した・書いた）が通る段: 記録済み（at）→ 統括が読んだ（seen）→ 担当へ渡した（handed・to）→（札なら）CI が決まったにする
export const PATROL_H = 3; // 見回りがこれより空いたら止まり
export const HAND_H = 2; // 読んだ記録をこれより長く渡していなければ止まり
export const APPLY_H = 2; // 押された札がこれより長く待ちのままなら止まり
export const STATUS_H = 24; // 動いているスレッドのステータスがこれより古ければ止まり
const HOUR = 3600000;
const isoOf = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const ms = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(String(x || '')) ? Date.parse(`${x}T00:00:00Z`) : Date.parse(String(x || '')));
const hoursAgo = (now, t) => Math.floor((ms(now) - t) / HOUR);
// 記録のファイル名の頭の時刻（20261121T070134Z_…）
export function recordAt(path) {
  const m = /(?:^|\/)(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z[^/]*$/.exec(norm(String(path || '')));
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : '';
}
// ボタンの記録（…/approvals/<時刻>_<札の id>.md）なら札の id。ほかの記録（シート・レポートへの指摘）は空
export function recordCard(path) {
  const p = norm(String(path || '')).split('/');
  const m = p.length >= 2 && p[p.length - 2] === 'approvals' ? /^\d{8}T\d{6}Z_(.+)\.md$/.exec(p[p.length - 1]) : null;
  return m && APPROVAL_ID.test(m[1]) ? m[1] : '';
}
const recPath = (p) => typeof p === 'string' && p.trim() && p.length <= 300 && !/[\r\n]/.test(p) && !norm(p).startsWith('/') && !norm(p).split('/').includes('..');
// hub の決まり（ひな形から置く手順書）を置く・新しくする（2026-12-04）: ops/*.md・mail/README.md・ideas/README.md。
//   置いたときのひな形と中身の指紋を <dir>/ops/.templates.json に残し、次に立ち上げ（setup・bootstrap --init）を回したとき、
//   手で変えていないものはパッケージの新しいひな形に置き換える（他の PC で更新しても新しい決まりが効く）。手で変えたものは置き換えず、知らせるだけ
export const HUB_TEMPLATES = [['ops', null], ['mail', 'README.md'], ['ideas', 'README.md']];
export function syncHubTemplates(dir, tplDir = join(SKILL_DIR, 'templates')) {
  const h = (b) => createHmac('sha256', 'tpl').update(b).digest('hex').slice(0, 16);
  const rf = join(dir, 'ops', '.templates.json'); let rec = {}; try { rec = JSON.parse(readFileSync(rf, 'utf8')); } catch { /* 初回 */ }
  const out = []; let changed = false;
  for (const [sub, only] of HUB_TEMPLATES) {
    const src = join(tplDir, sub); if (!existsSync(src)) continue;
    for (const n of only ? [only] : readdirSync(src).filter((x) => x.endsWith('.md'))) {
      const from = join(src, n); if (!existsSync(from)) continue; const key = `${sub}/${n}`; const to = join(dir, sub, n);
      const t = readFileSync(from); const th = h(t);
      if (!existsSync(to)) { mkdirSync(join(dir, sub), { recursive: true }); writeFileSync(to, t); rec[key] = { tpl: th, file: th }; changed = true; out.push(`✓ ${to} を置いた`); continue; }
      const fh = h(readFileSync(to)); const r = rec[key];
      if (fh === th) { if (!r || r.tpl !== th) { rec[key] = { tpl: th, file: th }; changed = true; } continue; }
      if (r && r.file === fh) { writeFileSync(to, t); rec[key] = { tpl: th, file: th }; changed = true; out.push(`✓ ${to} を新しいひな形にした`); continue; }
      out.push(`・${to} は手で変えてあるので置き換えない。パッケージのひな形（${join(tplDir, sub, n)}）と見比べて、新しい決まりを取り込む`);
    }
  }
  if (changed) { mkdirSync(join(dir, 'ops'), { recursive: true }); writeFileSync(rf, `${JSON.stringify(rec, null, 1)}\n`); }
  return out;
}
// IDEA の取り込み（2026-12-04）: 受け口に届いた IDEA（<replies>/ideas/<時刻>_<名前>.md）を <dir>/ideas/<日本時間の日付>_<時刻>/note.md へ置く（status: new）。
//   取り込んだ記録の名前は <dir>/ideas/.imported に 1 行ずつ残す（30 日で消した後に同じ記録をまた取り込まない）。hub 当番の duty が毎回行う。置いたフォルダ名の一覧を返す
export function importIdeas(dir, paths, read) {
  const base = join(dir, 'ideas'); const lf = join(base, '.imported');
  const done = new Set(existsSync(lf) ? readFileSync(lf, 'utf8').split('\n').map((x) => x.trim()).filter(Boolean) : []); const out = [];
  for (const p of [...paths].sort()) {
    const m = /(?:^|\/)ideas\/(\d{8})T(\d{6})Z_[^/]+\.md$/.exec(norm(p)); const key = basename(p); if (!m || done.has(key)) continue;
    let t = ''; try { t = String(read(p) || ''); } catch { continue; } if (!t.trim()) continue;
    const at = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}T${m[2].slice(0, 2)}:${m[2].slice(2, 4)}:${m[2].slice(4)}Z`;
    const date = new Date(ms(at) + 9 * 3600e3).toISOString().slice(0, 10); const name = `${date}_${m[2]}`;
    const body = t.replace(/^---\n[\s\S]*?\n---\n?/, '').trim().replace(/^#\s*IDEA:\s*/m, '# ');
    mkdirSync(join(base, name), { recursive: true });
    writeFileSync(join(base, name, 'note.md'), `---\nstatus: new\ntaken_by: ""\nlink: ""\ndate: ${date}\nsource: ${norm(p)}\n---\n${body}\n`);
    done.add(key); out.push(name);
  }
  if (out.length) writeFileSync(lf, `${[...done].sort().join('\n')}\n`);
  return out;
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
    out.push({ name: e, title, status, taken_by: v('taken_by'), link: v('link'), date: v('date') || e.slice(0, 10), png: existsSync(join(base, e, 'idea.png')), json: existsSync(join(base, e, 'idea.json')) });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
export function loadPatrol(dir) {
  const f = join(dir, 'patrol.json'); const out = { last_run: '', records: [], ledgers: {}, mail: { rung: {} }, errors: [], exists: existsSync(f) };
  if (!out.exists) return out;
  let v; try { v = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { out.errors.push('patrol.json: JSON として読めない'); return out; }
  if (v && Number.isFinite(ms(v.last_run))) out.last_run = String(v.last_run);
  for (const [k, l] of Object.entries(v?.ledgers && typeof v.ledgers === 'object' ? v.ledgers : {})) if (l && Number.isFinite(ms(l.checked))) out.ledgers[k] = { source: String(l.source || ''), copied: String(l.copied || ''), checked: String(l.checked), ...(Number.isFinite(ms(l.behind)) ? { behind: String(l.behind) } : {}), ...['label', 'source_at', 'input_at'].reduce((o, k) => (l[k] ? { ...o, [k]: String(l[k]) } : o), {}) };
  for (const [k, at] of Object.entries(v?.mail?.rung && typeof v.mail.rung === 'object' ? v.mail.rung : {})) if (Number.isFinite(ms(at))) out.mail.rung[k] = String(at);
  for (const r of isList(v?.records) ? v.records : []) {
    if (!r || !recPath(r.path) || !Number.isFinite(ms(r.at))) { out.errors.push(`patrol.json: 読めない記録 ${JSON.stringify(r).slice(0, 80)}`); continue; }
    out.records.push({ path: norm(r.path), at: String(r.at), seen: r.seen ? String(r.seen) : '', handed: r.handed ? String(r.handed) : null, to: r.to ? String(r.to) : null });
  }
  return out;
}
const patrolJson = (p) => `${JSON.stringify({ last_run: p.last_run, records: p.records.map((r) => ({ path: r.path, at: r.at, seen: r.seen, handed: r.handed || null, to: r.to || null })), ...(p.ledgers && Object.keys(p.ledgers).length ? { ledgers: p.ledgers } : {}), ...(p.mail && Object.keys(p.mail.rung || {}).length ? { mail: { rung: p.mail.rung } } : {}) }, null, 2)}\n`;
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
  return { patrol: { last_run: prev.last_run, records: prev.records || [], mail: prev.mail, ledgers: { ...(prev.ledgers || {}), [name]: { source: String(source), copied: String(copied || ''), checked: now, ...(behind ? { behind } : {}), ...(extra.label ? { label: String(extra.label) } : {}), ...(Number.isFinite(ms(extra.source_at)) ? { source_at: String(extra.source_at) } : {}), ...(Number.isFinite(ms(extra.input_at)) ? { input_at: String(extra.input_at) } : {}) } } } };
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
  return { patrol: { last_run: now, records: keep, ledgers: prev?.ledgers || {}, mail: prev?.mail }, added, errors };
}
// 記録を担当へ渡した印を付ける（to は渡したスレッドの code。統括が自分で片づけた記録は統括の code）
export function handPatrol(prev, path, to, now) {
  if (!CODE.test(String(to || ''))) return { error: 'to は渡したスレッドの code（英数字と -・12 字まで）' };
  const records = (prev?.records || []).map((r) => ({ ...r }));
  const r = records.find((x) => x.path === norm(String(path || '')));
  if (!r) return { error: `patrol.json に無い記録: ${path}（先に patrol で足す）` };
  r.handed = now; r.to = String(to);
  return { patrol: { last_run: prev.last_run, records, ledgers: prev.ledgers || {}, mail: prev.mail } };
}

// 統括の宿題（自分宛て）: hub 当番が拾った答え・プロジェクト間の依頼・拾った IDEA・人の番の札を、プロジェクト（P1 など）ごとに出す
//   答えが済む印: 札の PR がマージ済み・担当のステータスの answered に札の id（シートならシート名）がある。INBOX_DAYS 日より古い記録は出さない
export const INBOX_DAYS = 7;
export function inboxOf(project, o) {
  const P = String(project || '').toUpperCase().split('-')[0];
  const projOf = (c) => String(c || '').toUpperCase().split('-')[0];
  const now = o.now || new Date().toISOString();
  const ap = o.approvals || { waiting: [], decided: [] }; const cards = [...(ap.waiting || []), ...(ap.decided || [])];
  const merged = new Set([...(o.merged || [])].map(Number));
  const acted = new Set((o.threads?.list || []).flatMap((t) => t.answered || []));
  const placeP = (a) => (placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case }, o.registry) || {}).pcode || '';
  const answers = [];
  for (const r of o.patrol?.records || []) {
    if (ms(now) - ms(r.at) > INBOX_DAYS * 24 * HOUR || r.to === 'lead') continue; // to: lead は統括が自分で片づけた印（2026-11-23 まで）
    const id = recordCard(r.path); const a = id ? cards.find((x) => x.id === id) : null;
    const parts = norm(r.path).split('/'); const sheet = id ? '' : parts[parts.length - 2] || '';
    const pc = r.to && r.to !== 'lead' ? projOf(r.to) : a ? placeP(a) : '';
    if (pc !== P) continue;
    if (a && ((a.pr && merged.has(Number(a.pr))) || acted.has(a.id))) continue;
    if (!a && (acted.has(sheet) || acted.has(id))) continue;
    const sa = !a ? cardOfSheet(cards, sheet) : null; // シートの答えは、それを聞いた札の id を answered に書いても済み（2026-11-30: 札の id だけ書いて統括の宿題に残った）
    if (sa && ((sa.pr && merged.has(Number(sa.pr))) || acted.has(sa.id))) continue;
    const k = id || sheet; const i = answers.findIndex((x) => (x.card || x.sheet) === k);
    const row = { path: r.path, at: r.at, to: r.to || '', card: id, sheet, ask: a ? a.ask : '' };
    if (i < 0) answers.push(row); else if (ms(r.at) >= ms(answers[i].at)) answers[i] = row; // 同じ札・シートは最新の記録だけ
  }
  const mail = (o.mail || []).filter((m) => m.status === 'open' || (m.status === 'read' && m.kind !== 'notice'));
  const ideas = (o.ideas || []).filter((x) => x.status === 'taken' && projOf(x.taken_by) === P);
  const turn = foldApprovals(ap.waiting, o.today, merged, o.answered || answeredOf(o.patrol, o.threads?.list), ms(now)).active.filter((a) => placeP(a) === P); // ダッシュボードと同じ数え方
  return { project: P, answers, mail, ideas, turn };
}
// hub/mail/<P>/ の依頼（1 件 1 ファイル・頭に status）
export function loadMail(dir, project) {
  const d = join(dir, 'mail', String(project || '').toUpperCase()); if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith('.md')).sort().map((f) => {
    const t = readFileSync(join(d, f), 'utf8'); const fm = (/^---\n([\s\S]*?)\n---/.exec(t) || [])[1] || '';
    const v = (k) => ((new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm) || [])[1] || '').replace(/\s+#.*$/, '').trim();
    return { file: `mail/${String(project).toUpperCase()}/${f}`, status: v('status') || 'open', kind: v('kind') || 'ask', reply_to: v('reply_to'), read_at: v('read_at'), from: v('from'), date: v('date'), at: v('at'), title: ((/^#\s+(.+)$/m.exec(t.replace(/^---[\s\S]*?---/, '')) || [])[1] || f).trim() };
  });
}
// 読まれていない mail（status: open）の届いた時刻: 書いた側の at → git に足されたコミットの時刻 → date の日本時間 0 時。遅い方を取る（浅い clone の境界で新しく出るのは、見逃しより誤報を避ける側）
// 止まりの物差し（2026-11-30 計画シート lead_mail_20261130）: 未読 MAIL_H 時間（hub 当番が 1 時間で鳴らし直した後も読まれない）・返事なし MAIL_REPLY_D 日・受け取り箱の起きた記録 SEEN_H 時間
export const MAIL_H = 3; export const MAIL_REPLY_D = 3; export const SEEN_H = 14;
// 受け取り箱の起きた記録（mail/<P>/_seen.json。inbox <P> --mark が毎回書く。宛先が 0 件でも）
export function seenOf(dir, registry) {
  const out = {};
  for (const p of registry?.projects || []) {
    const P = String(p.code || '').toUpperCase(); if (!/^P\d+$/.test(P)) continue;
    try { const v = JSON.parse(readFileSync(join(dir, 'mail', P, '_seen.json'), 'utf8')); if (Number.isFinite(ms(v.seen))) out[P] = String(v.seen); } catch { /* まだ無い */ }
  }
  return out;
}
// 受け取り箱が読んだ印を付ける: open → read（kind: notice は done）・read_at。起きた記録も書く。付けたファイルの一覧を返す
export function markMailRead(dir, P, now) {
  const d = join(dir, 'mail', P); if (!existsSync(d)) mkdirSync(d, { recursive: true });
  const done = [];
  for (const m of loadMail(dir, P).filter((x) => x.status === 'open')) {
    const f = join(dir, m.file); let t = readFileSync(f, 'utf8');
    t = t.replace(/^status:.*$/m, `status: ${m.kind === 'notice' ? 'done' : 'read'}`);
    if (!/^read_at:/m.test(t)) t = t.replace(/^(status:.*)$/m, `$1\nread_at: ${now}`);
    writeFileSync(f, t); done.push(m.file);
  }
  writeFileSync(join(d, '_seen.json'), `${JSON.stringify({ seen: now })}\n`);
  return done;
}
// 秘書の伝言の行方と、秘書への返事（mail/S/）: 新しい MAIL_REPLY_D 日分
export function secretaryMailOf(dir, now) {
  const recent = (m) => { const t = Math.max(...[m.at, m.read_at, /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? `${m.date}T00:00:00+09:00` : ''].map(ms).filter(Number.isFinite), 0); return ms(now) - t <= MAIL_REPLY_D * 24 * HOUR; };
  const sent = []; let boxes = []; try { boxes = readdirSync(join(dir, 'mail')).filter((x) => /^P\d+$/.test(x)); } catch { /* mail が無い */ }
  for (const P of boxes) for (const m of loadMail(dir, P)) if (/^secretary$/i.test(m.from) && recent(m)) sent.push({ ...m, to: P });
  const replies = loadMail(dir, 'S').filter((m) => m.status !== 'done' && m.status !== 'declined' && recent(m));
  return { sent, replies };
}
export function openMailOf(dir, registry) {
  const out = [];
  for (const p of registry?.projects || []) {
    const P = String(p.code || '').toUpperCase(); if (!/^P\d+$/.test(P)) continue;
    for (const m of loadMail(dir, P).filter((x) => x.status === 'open' || x.status === 'read')) {
      let git = ''; try { git = execFileSync('git', ['log', '-1', '--diff-filter=A', '--format=%cI', '--', join('mail', P, m.file.split('/').pop())], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* git が無い */ }
      const c = [m.at, git, /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? `${m.date}T00:00:00+09:00` : ''].filter((x) => Number.isFinite(ms(x)));
      if (c.length) out.push({ project: P, file: m.file, from: m.from, title: m.title, status: m.status, kind: m.kind, read_at: m.read_at, since: new Date(Math.max(...c.map(ms))).toISOString() });
    }
  }
  return out;
}
export function inboxText(b) {
  const L = [`${b.project} の宿題（hub）`];
  L.push(`■ 答え（人が押した・書いた）${b.answers.length} 件${b.answers.length ? '　済んだら自分のステータスの answered に札の id（シートならシート名）を足す' : ''}`);
  b.answers.forEach((x) => L.push(`  - ${x.card ? `札 ${x.card}` : `シート ${x.sheet}`}（${String(x.at).slice(0, 16)}・${x.to || '担当未定'}）${x.ask ? `　${x.ask}` : ''}\n    ${b.local ? `cat ${b.local}${x.path}` : `git show origin/review-replies:${x.path}`}`));
  L.push(`■ プロジェクト間の依頼・返事 ${b.mail.length} 件${b.marked && b.marked.length ? `（いま ${b.marked.length} 件に読んだ印を付けた）` : ''}`); b.mail.forEach((m) => L.push(`  - ${m.kind === 'reply' ? '返事' : m.kind === 'notice' ? '知らせ' : '依頼'}: ${m.title}（${m.from || '?'}・${m.status}）　${m.file}`));
  L.push(`■ 拾った IDEA ${b.ideas.length} 件`); b.ideas.forEach((x) => L.push(`  - ${x.title}（${x.taken_by}）　ideas/${x.name}/`));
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
  return {
    open: rows.filter((r) => (r.status === 'open' || r.status === 'read')),
    done: rows.filter((r) => r.status !== 'open' && r.status !== 'read' && age(r) <= MAIL_DROP_DAYS * day),
  };
}
export function mailHtml(b, fileHref) {
  const row = (r) => `<div class="row mail${(r.status === 'open' || r.status === 'read') ? '' : ' done'}"><div class="who"><span class="meta">${r.at ? esc(noticeAt(r.at)) : '?'}</span>　<b>${esc(r.from || '?')} → ${esc(r.to)}</b>　<span class="meta">${esc(r.status)}${r.status !== 'open' && r.updated ? `・${esc(noticeAt(r.updated))}` : ''}</span></div><div class="body">${fileHref ? `<a href="${esc(fileHref(r.file))}">${esc(r.title)}</a>` : esc(r.title)}</div></div>`;
  // 届いた時刻（日本時間）で MAIL_BLOCK_H 時間ごとの束。新しい束が上
  const H = MAIL_BLOCK_H * HOUR; const J = 9 * HOUR; const blocks = new Map();
  for (const r of [...b.open, ...b.done].sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))) {
    const k = r.at ? Math.floor((ms(r.at) + J) / H) * H - J : NaN; const key = Number.isFinite(k) ? k : -1;
    if (!blocks.has(key)) blocks.set(key, []); blocks.get(key).push(r);
  }
  const head = (k) => { if (k < 0) return '時刻不明'; const f = noticeAt(new Date(k).toISOString()); const to = noticeAt(new Date(k + H).toISOString()).split(' ')[1]; return `${f}〜${to === '00:00' ? '24:00' : to}`; };
  const html = [...blocks.entries()].map(([k, rs]) => { const n = rs.filter((r) => r.status === 'open').length; return `<details class="more mail-block" data-fold="mail-${k}"><summary>${esc(head(k))}　${rs.length} 件${n ? `（open ${n}）` : ''}</summary>${rs.map(row).join('')}</details>`; }).join('');
  return `<div class="meta">プロジェクト間の連絡（hub/mail）。届いた時刻（日本時間）で ${MAIL_BLOCK_H} 時間ごとに束ね、新しい束が上。押すと開く。open の mail はずっと残り、済んだものは薄く出て ${MAIL_DROP_DAYS} 日で消える</div>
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
    const bad = !d || !/^[\w.-]+$/.test(String(d.id || '')) || !String(d.cron || '').trim() || !String(d.prompt || '').trim() || !String(d.project || '').trim();
    if (bad) { out.errors.push(`operations.json: duties は { id, project, thread, role, cron, prompt, what }: ${JSON.stringify(d).slice(0, 60)}`); continue; }
    if (d.seen && !/^(patrol|handoff|thread:.+|git:.+)$/.test(String(d.seen))) { out.errors.push(`operations.json: ${d.id} の seen は patrol / handoff / thread:<役割名> / git:<パス>`); continue; }
    if (out.duties.some((x) => x.id === d.id)) { out.errors.push(`operations.json: id「${d.id}」が 2 つある`); continue; }
    if (d.model !== undefined && !OPS_MODELS.includes(String(d.model))) { out.errors.push(`operations.json: ${d.id} の model は ${OPS_MODELS.join('・')} のどれか`); continue; }
    if (d.new_session !== undefined && typeof d.new_session !== 'boolean') { out.errors.push(`operations.json: ${d.id} の new_session は true か false（true = 定期実行が回のたびに新しいセッションで動く）`); continue; }
    out.duties.push({ id: String(d.id), project: String(d.project), thread: String(d.thread || ''), role: String(d.role || d.id), cron: String(d.cron), prompt: String(d.prompt), what: String(d.what || ''), seen: d.seen ? String(d.seen) : '', max_gap_h: Number(d.max_gap_h) > 0 ? Number(d.max_gap_h) : 0, model: d.model ? String(d.model) : '', ...(d.new_session !== undefined ? { new_session: d.new_session } : {}) });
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
    else if (d.seen === 'handoff') { const open = (o.patrol?.records || []).filter((r) => r && r.at && !r.handed).map((r) => r.at).sort(); seen = open[0] || now; }
    else if (d.seen.startsWith('thread:')) { const k = d.seen.slice(7); seen = ((o.threads?.list || []).find((t) => t.role === k || enOf(t.role) === k || t.id === k.toLowerCase() || (o.registry?.projects || []).some((p) => p.threads.some((x) => isNamed(x, k) && statusOfThread(t, x)))) || {}).updated || ''; }
    else if (d.seen.startsWith('git:')) { const g = gitAt(d.seen.slice(4)); seen = g && Number.isFinite(ms(g)) ? new Date(ms(g)).toISOString() : ''; }
    const gap = seen ? Math.floor((ms(now) - ms(seen)) / HOUR) : null;
    const lapse = !d.seen ? '' : !seen ? 'まだ一度も動いた記録が無い' : d.max_gap_h && gap > d.max_gap_h ? `最終実行から ${gap} 時間（${d.max_gap_h} 時間おきの約束）` : '';
    return { ...d, seen, gap, lapse };
  });
}
// cron を読める形に（CRON_TZ=… M H * * D の決まった形だけ。ほかはそのまま）
export function cronText(c) {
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
      '- そのスレッドで定期実行を 1 つ作る。番人（inbox）のほかは、回のたびに新しいセッションで動かし（create_new_session_on_fire）、モデルを必ず明示する（hub 当番は Sonnet・秘書の写しと token-collect は Haiku・点検と週のまとめは Sonnet）。番人だけは続くセッションの Haiku。名前は「[Scheduled] <project> <role>」（ぱっと見で何をするか分かる言葉。例「[Scheduled] P0 hub-duty」）、時刻は cron、中身は「<prompt のファイル> を読んで、そのとおりに 1 回行う」。',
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

// 計画シートの名前（autonomy_log_20261129）から、そのシートを聞いた札を探す。札の sheet は URL（…/<名前>.html）か名前そのもの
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
  const pl = a ? placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case }, registry) : cs ? (placeOf({ case: cs }, registry) || (/^explain_/.test(sheet) ? placeOf({ role: 'explainer' }, registry) : null)) : null;
  return pl ? (pl.tcode || `${pl.pcode}-00`) : fallback;
}
// 呼び鈴（2026-11-29 計画シート answer_both_20261129）: 渡した答えのあるプロジェクトの統括を起こす。registry の bell（その統括が購読する PR 番号）を返す
//   hub 当番がその PR にコメントを 1 つ書くと、統括が起きて inbox を読み、担当スレッドへ渡す。bell の無いプロジェクトは朝夕の受け取り箱で拾う
// 呼び鈴の型（registry の bell）: 数・"2219" ＝ GitHub の PR。{ type: "github-pr", pr } も同じ。{ type: "none", every_min } ＝ 呼び鈴なし（受け取り箱が決まった間隔で見に行く・GitHub の無い所）
// 起こし方（2026-12-01 ユーザー選択・registry のプロジェクトの wake）: watcher ＝ 番人（続くセッションが auto.mjs watch で待つ。session に番人のセッション）、
//   interval ＝ 受け取り箱が every_min 分おきに見に行く（続くセッションを置けない所）。書かなければ番人。呼び鈴（bell）は使わない（届かなかった）
export function wakeOf(p) {
  const w = p && p.wake; if (w === undefined || w === null) return { type: 'watcher' };
  if (typeof w === 'object' && w.type === 'watcher') return { type: 'watcher', ...(w.session ? { session: String(w.session) } : {}), ...(w.source && ['git', 'dir'].includes(w.source) ? { source: w.source } : {}) };
  if (typeof w === 'object' && w.type === 'interval') return { type: 'interval', every_min: Number(w.every_min) || 60 };
  return null;
}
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
// 番人（2026-12-01 ユーザー選択）: プロジェクトは外から起こせない（GitHub の通知・別プロジェクトの伝言・定期実行の起動はどれも届かない）。
//   そこで各プロジェクトの続くセッション 1 つが、裏で watch を動かして待つ。watch は AI を使わずに mail/<P>/ の open と受け口の記録を見張り、
//   来たら 1 行出して終わる → 終わったことで番人のセッションが起きる → 受け取り箱の手順 → 同じプロジェクトのスレッドへ伝言で渡す。
// 起こすかどうか: 前に知らせていない open の mail がある・知らせて 6 時間たっても open のまま（WAKE remind）・受け口の記録の先頭が変わった。知らせた内容と時刻は state に残す
export const WATCH_REMIND_H = 6; // 開いたままの mail を、知らせてから何時間でもう一度知らせるか（2026-12-03: 渡しそこねた催促が埋もれた）
export function watchCheck(cur, state, now = Date.now(), remindH = WATCH_REMIND_H) {
  const seen = new Set(state?.open || []); const fresh = (cur.open || []).filter((f) => !seen.has(f));
  if (fresh.length) return { wake: 'mail', files: fresh };
  const told = state?.told || {}; const since = (f) => ms(told[f] || state?.at || 0);
  const stale = (cur.open || []).filter((f) => seen.has(f) && now - since(f) >= remindH * HOUR); // 知らせたのにまだ open（読んで片づけていない）
  if (stale.length) return { wake: 'remind', files: stale };
  if (state && state.replies !== undefined && cur.replies && cur.replies !== state.replies) return { wake: 'replies', files: [] };
  return { wake: null, files: [] };
}
// 今の姿: source git ＝ リモートの main と受け口のブランチ（GitHub でなくてもよい）、dir ＝ 手元のフォルダ（hub/.local/replies へ答えが届く形）
function watchSnapshot(dir, P, source, branch) {
  if (source === 'dir') {
    const open = loadMail(dir, P).filter((m) => m.status === 'open').map((m) => m.file);
    const rd = join(dir, LOCAL, 'replies'); let replies = '';
    try { const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])); replies = String(walk(rd).length); } catch { /* まだ無い */ }
    return { open, replies };
  }
  const git = (...a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  git('fetch', '-q', 'origin', 'main'); git('fetch', '-q', 'origin', branch);
  const base = `${dir.replace(/\\/g, '/').replace(/\/$/, '')}/mail/${P}/`;
  const files = git('ls-tree', '--name-only', 'origin/main', base).split('\n').filter((f) => f.endsWith('.md'));
  const open = files.filter((f) => /^status:\s*open\b/m.test((/^---\n([\s\S]*?)\n---/.exec(git('show', `origin/main:${f}`)) || [])[1] || '')).map((f) => `mail/${P}/${basename(f)}`);
  return { open, replies: git('rev-parse', `origin/${branch}`) };
}
// 番人の生きている印（2026-12-04）: watch が 30 分ごとに空のコミットを refs/heads/<WATCH_REF>/<P> へ押す（AI を使わない。そのブランチ専用なので押し直してよい）。
//   ダッシュボードは印の時刻で「番人が止まっている」を出す。git でない手元のサーバー（source dir）では押さない
// 見張りの上限 55 分（2026-12-04）: 番人の会話の読み直しの割引（キャッシュ）は 1 時間で切れる。2 時間おきに起きると毎回全部書き直し（約 11 万トークン）になるので、1 時間より前に起きて割引の内に収める
export const WATCH_MAX_S = 3300;
export const WATCH_REF = 'watch'; export const WATCH_BEAT_MIN = 30; export const WATCH_BEAT_H = 1.5;
function watchBeat(P) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 'watch', GIT_AUTHOR_EMAIL: 'watch@localhost', GIT_COMMITTER_NAME: 'watch', GIT_COMMITTER_EMAIL: 'watch@localhost' };
  try {
    const sha = execFileSync('git', ['commit-tree', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', '-m', `beat ${P} ${new Date().toISOString()}`], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    execFileSync('git', ['push', '-q', '-f', 'origin', `${sha}:refs/heads/${WATCH_REF}/${P}`], { stdio: 'ignore', timeout: 60000 });
  } catch { /* 押せなくても見張りは続ける（ダッシュボードに「印なし」と出る） */ }
}
// 生きている印を読む: { P: 最後の印の時刻 }。印のブランチを取り込んでから読む（取り込めなければ手元にある分）
export function beatsOf(dir) {
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 });
  try { git('fetch', '-q', 'origin', `+refs/heads/${WATCH_REF}/*:refs/remotes/origin/${WATCH_REF}/*`); } catch { /* オフライン */ }
  const out = {};
  try { for (const l of git('for-each-ref', '--format=%(refname:lstrip=4) %(committerdate:iso-strict)', `refs/remotes/origin/${WATCH_REF}`).split('\n')) { const [P, at] = l.trim().split(' '); if (/^P\d+$/i.test(P || '') && Number.isFinite(ms(at))) out[P.toUpperCase()] = at; } } catch { /* git なし */ }
  return out;
}
// 番人の見張りを回す: 自分宛てが来るまで待つ（AI を使わない）。来たら「WAKE mail <ファイル…>」「WAKE remind <ファイル…>」「WAKE replies」、
//   見張り自身（auto.mjs）が main で新しくなったら「UPDATE」（番人は main に合わせて動かし直す）、上限で「TIMEOUT」を 1 行出して 0
export async function runWatch(P, dir, o = {}) {
  const su = loadSetup(dir);
  const source = o.source || (su.answers.receiver === 'server' && ['local', 'workstation'].includes(su.answers.dashboard) ? 'dir' : 'git');
  const every = Math.max(1, Number(o.every) || 30) * 1000; const max = Math.max(1, Number(o.max) || WATCH_MAX_S) * 1000; // 上限は呼ぶ側の待ち時間（claude.ai の裏の実行は 2 時間）より短く
  const branch = o.branch || 'review-replies';
  const sf = o.state || join(tmpdir(), `tazuna-watch-${P}-${Buffer.from(resolve(dir)).toString('hex').slice(-16)}.json`);
  let state = null; try { state = JSON.parse(readFileSync(sf, 'utf8')); } catch { /* 初回 */ }
  const save = (c, woke = []) => { // told: mail ごとに最後に知らせた時刻（もう一度知らせる間隔を測る）
    const at = new Date().toISOString(); const prev = state?.told || {}; const told = {};
    for (const f of c.open) told[f] = woke.includes(f) ? at : prev[f] || state?.at || at;
    state = { open: c.open, replies: c.replies, told, at };
    try { writeFileSync(sf, JSON.stringify(state)); } catch { /* 書けなくても続ける */ }
  };
  // 人の回答（受け口のブランチ）を見るのは hub 当番の番人（P0）だけ。hub 当番が担当のプロジェクトの mail へ置くので、他のプロジェクトは自分の mail だけを見る（2026-12-01: IDEA や他の案件の回答のたびに全部の番人が起きていた）
  const withReplies = o.replies ?? P === 'P0';
  const snap = () => { const c = watchSnapshot(dir, P, source, branch); return withReplies ? c : { ...c, replies: '' }; };
  const code = () => { try { return execFileSync('git', ['rev-parse', 'origin/main:.claude/skills/tazuna-auto/bin/auto.mjs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const start = Date.now(); let cur = snap(); const code0 = source === 'git' ? code() : ''; let beatAt = 0;
  if (!state) state = { open: [], replies: cur.replies }; // 初回: 今ある open は知らせる（まだ誰も読んでいない）。記録は今を起点にする
  console.log(`WATCH ${P} ${source} ${new Date().toISOString()}`);
  for (;;) {
    if (source === 'git' && Date.now() - beatAt >= WATCH_BEAT_MIN * 60000) { watchBeat(P); beatAt = Date.now(); }
    const r = watchCheck(cur, state);
    if (r.wake) { save(cur, r.files); console.log(`WAKE ${r.wake}${r.files.length ? ' ' + r.files.join(' ') : ''}`); return 0; }
    if (state.replies !== cur.replies || state.open.some((f) => !cur.open.includes(f))) save(cur); // 読まれて減った分は忘れる
    if (code0 && code() && code() !== code0) { save(cur); console.log('UPDATE'); return 0; } // 見張りの道具が新しくなった（snap が main を取り込み済み）
    if (Date.now() - start >= max) { console.log('TIMEOUT'); return 0; }
    await new Promise((ok) => setTimeout(ok, every)); cur = snap();
  }
}
export function dutyRun(prev, found, o) {
  const now = o.now; const cutoff = prev.last_run ? ms(prev.last_run) - 24 * HOUR : 0;
  const have = new Set((prev.records || []).map((r) => r.path));
  const fresh = (found || []).filter((x) => { const at = recordAt(x.path); const id = recordCard(x.path); return at && !have.has(norm(x.path)) && ms(at) >= cutoff && !/^test-/.test(id) && !/\/replies\/(?:usage|token_mode)\//.test(norm(x.path)); }); // 使用量の手入力・構えのボタンはダッシュボードが直接読む（誰にも渡さない）
  const due = fresh.length > 0 || !prev.last_run || ms(now) - ms(prev.last_run) > 2 * HOUR;
  if (!due) return { patrol: prev, added: 0, handed: [], ran: false };
  let { patrol } = mergePatrol(prev, fresh, now); const handed = [];
  for (const x of fresh) { const to = ownerOf(x.path, o.approvals, o.registry, o.fallback || 'P0-00'); const r = handPatrol(patrol, x.path, to, now); if (!r.error) { patrol = r.patrol; handed.push({ path: norm(x.path), to }); } }
  return { patrol, added: fresh.length, handed, ran: true };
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

// 番人の見張りの生きている印（watch/<P> の最後の時刻）。止まりは System Issues にも出る
function beatsHtml(bs, now) {
  const ks = Object.keys(bs || {}).sort(); if (!ks.length) return '';
  const row = (P) => { const h = (ms(now) - ms(bs[P])) / HOUR; return `<tr><td>${esc(P)}</td><td>${esc(jstAt(bs[P]))}</td><td>${h > WATCH_BEAT_H ? `<b>止まっている</b>（${Math.floor(h)} 時間）` : '動いている'}</td></tr>`; };
  return `<div class="sec-title">番人の見張り（30 分ごとの印。${WATCH_BEAT_H} 時間途切れたら止まり）</div><table><thead><tr><th>プロジェクト</th><th>最後の印（日本時間）</th><th>状態</th></tr></thead><tbody>${ks.map(row).join('')}</tbody></table>`;
}
// 止まり（AI 側）: 人の番ではなく、AI の書き忘れ・渡し忘れ・CI の止まり。表示と知らせだけで、何も書き換えない
//   o = { now, patrol, approvals, threads, registry（withCases 済み）, data, live }
//   返すのは [{ kind, label, who, what, since, project, thread }]（project・thread は分かるときの code）
export const LAPSE = { explainer: '常駐説明者が書いていない', patrol: '見回りが止まっている', unhanded: '記録が担当に渡っていない', unapplied: '押したのに反映されていない', status: 'ステータスの書き忘れ', report: '統括への報告・ステータス更新が遅れている', asleep: '止まらずに進む案件が起きていない', oldpath: '古い置き場所に書かれた', link: 'リンク切れの疑い', duty: '宣言した役が動いていない', ledger: '台帳の写しが止まっている', mail: '宛先が mail を読んでいない', mailslow: '頼まれた側の返事が遅れている', inbox: '受け取り箱が止まっている', watch: '番人の見張りが止まっている' };
const LAPSE_FIX = { explainer: '人の操作は要らない。統括が説明者のスレッドを起こし（無ければ立てて registry に登録し）、auto.mjs explained で書いた記録を残させる', patrol: '人の操作は要らない。統括が見回りを回せば消える', unhanded: '人の操作は要らない。統括が担当のスレッドへ渡せば消える', unapplied: '人の操作は要らない。統括が CI の止まった理由を確かめる（直せないときだけ札にする）', status: '人の操作は要らない。統括がそのスレッドにステータスを書き直させる', report: '人の操作は要らない。統括がそのスレッドに報告とステータスの書き直しをさせる', asleep: '人の操作は要らない。統括が見回りで担当のスレッドを起こし、次の起床を予約させる', oldpath: '人の操作は要らない。統括が中身を新しい置き場所へ移し、書いたスレッドに場所が変わったことを伝える', link: '人の操作は要らない。統括が registry.json の URL を札の場所に直せば消える', duty: '人の操作は要らない。運用の点検が定期実行を作り直す（auto.mjs ops・bootstrap）。直せないときだけ札にする', ledger: '人の操作は要らない。統括が写しの役（hub 当番・写しの定期実行）を起こし、取り込み（fetch）と Drive への書き込みの失敗を直す', mail: '人の操作は要らない。運用の点検がそのプロジェクトの受け取り箱（番人を回す続くセッション）を確かめ、無ければ作る（ops-check.md）', mailslow: '人の操作は要らない。宛先の受け取り箱が担当スレッドへ催促する（できない・見送りは declined と返事 1 行）', inbox: '人の操作は要らない。運用の点検がそのプロジェクトの受け取り箱を作り直し、番人（auto.mjs watch）を回させる（ops-check.md）', watch: '人の操作は要らない。そのプロジェクトの保険の定期実行（朝夕。P0 は毎時）が見張りを動かし直す。急ぐときは人がそのプロジェクトの番人のスレッドに「見張りを動かし直して」と書く' };
// 次の起床（keep_going）: 今日（日本時間）の起床が per_day 未満なら、最後の起床から every_hours 後（過ぎていれば今）に予約する
export function wakePlan(kg, wakes, now) {
  if (!kg) return { book: false, why: '条件ファイルに keep_going が無い（止まらずに進む案件ではない）' };
  const t = ms(now); const day = (x) => new Date(ms(x) + 9 * 3600e3).toISOString().slice(0, 10);
  const today = (wakes || []).filter((x) => day(x) === day(now)).length;
  if (today >= kg.per_day) return { book: false, today, why: `今日の起床が ${today} 回で上限（${kg.per_day} 回）。明日の朝に統括の見回りが起こす` };
  const last = (wakes || []).length ? ms(wakes[wakes.length - 1]) : 0;
  const at = new Date(Math.max(t, last + kg.every_hours * HOUR)).toISOString();
  return { book: true, today, at, why: `今日 ${today}/${kg.per_day} 回` };
}
export function audit(o) {
  const now = o.now || new Date().toISOString(); const out = [];
  const reg = o.registry || { projects: [] };
  const add = (kind, who, what, since, place) => out.push({ kind, label: LAPSE[kind], who, what, since: since || '', project: place?.pcode || '', thread: place?.tcode || '' });
  const pt = o.patrol || { last_run: '', records: [] };
  const ap = o.approvals || { waiting: [], decided: [] };
  const leadPlace = null; // 見回りは置き場所全体で 1 つ（どのプロジェクトの統括かは決めない）ので「その他」に出す
  const inUse = (ap.waiting || []).length + (ap.decided || []).length + (o.threads?.list || []).length > 0;
  // 1. 見回り: 記録が無い（札やステータスを使い始めているのに）・最後の見回りが PATROL_H 時間より前
  if (!pt.last_run) { if (inUse) add('patrol', '統括', '見回りの記録（patrol.json）が無い。まだ一度も見回っていない', '', leadPlace); }
  else if (ms(now) - ms(pt.last_run) > PATROL_H * HOUR) add('patrol', '統括', `最後の見回りから ${hoursAgo(now, ms(pt.last_run))} 時間たっている（${PATROL_H} 時間おきの約束）`, pt.last_run, leadPlace);
  const merged = new Set([...(o.merged || [])].map(Number));
  const cardOf = (id) => [...(ap.waiting || []), ...(ap.decided || [])].find((a) => a.id === id);
  const cardPlace = (a) => placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case }, reg);
  // 2. 読んだが渡していない記録
  for (const r of pt.records || []) {
    if (r.handed || !r.seen || ms(now) - ms(r.seen) <= HAND_H * HOUR) continue;
    const a = cardOf(recordCard(r.path));
    add('unhanded', '統括', `記録 ${r.path}${a ? `（「${short(a.ask, 40)}」への答え）` : ''} を読んだが、担当のスレッドへ渡していない`, r.seen, a ? cardPlace(a) : leadPlace);
  }
  // 3. 押されたのに札が待ちのまま（CI が動いていない・失敗した）。札を出し直した後の古い記録は数えない
  for (const a of ap.waiting || []) {
    const rs = (pt.records || []).filter((r) => recordCard(r.path) === a.id && String(r.at).slice(0, 10) >= String(a.since)).sort((x, y) => ms(y.at) - ms(x.at));
    if (!rs.length || ms(now) - ms(rs[0].at) <= APPLY_H * HOUR) continue;
    add('unapplied', 'CI', `「${short(a.ask, 60)}」は押されたが（${rs.length} 回）、札がまだ待ちのまま。札を決める見回り（auto.mjs decide）が動いていないか、受け口の確認が通らない`, rs[0].at, cardPlace(a));
    //    中身はもう片付いている（PR がマージ済み・答えを担当へ渡し済み）なら、札の印だけの遅れなので「解決済み」として畳む
    const fixed = a.pr && merged.has(Number(a.pr)) ? `#${a.pr} はマージ済み` : rs[0].handed ? `答えは ${rs[0].to === 'lead' ? '統括' : rs[0].to || '担当のスレッド'} へ渡し済み（${String(rs[0].handed).slice(0, 10)}）。残りは札の印だけ（次の見回りで決まる）` : '';
    if (fixed) out[out.length - 1].resolved = fixed;
  }
  // 3b. ステータスの人待ちが古いまま（Action Required からは外した分）。答えたなら waiting を空に、まだ待つなら札を出させる
  for (const w of threadWaits({ approvals: ap, threads: o.threads, registry: reg, live: o.live, merged: o.merged, today: String(now).slice(0, 10) }, true)) {
    add('status', `${w.code ? `${w.code} ` : ''}${w.role}`, `人待ち「${short(w.waiting, 50)}」が ${w.updated} から書き直されていない（${THREAD_WAIT_DAYS} 日を過ぎたので Action Required から外した。答え済みなら waiting を空に、まだ待つなら札を出す）`, w.updated, placeOf({ code: w.code, role: w.role, url: w.url }, reg));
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
    if (newest <= upd) continue;
    const t0 = ths[0];
    add('report', ths.map((t) => t.code || t.role).join('・'), `案件 ${d.theme} の状態は ${newest} に変わったが、受け持つスレッドのステータスは ${upd} のまま`, newest, placeOf({ code: t0.code, role: t0.role, case: d.theme }, reg));
  }
  // 5b. 止まらずに進む案件（keep_going）が起きていない: 進められる状態なのに、最後の起床から every_hours の 2 倍より長い
  for (const d of o.data || []) {
    if (!d.keepGoing || d.enabled === false || (d.state !== 'go' && !d.waitOnly)) continue; // 人待ちだけで止まっている案件も、答えを読みに起きる約束
    const w = wakePlan(d.keepGoing, d.wakes, now);
    if (!w.book || !d.wakes.length || ms(now) - ms(d.wakes[d.wakes.length - 1]) <= 2 * d.keepGoing.every_hours * HOUR) continue;
    const ths = (reg.projects || []).flatMap((p) => p.threads.filter((t) => (t.cases || []).includes(d.theme)));
    add('asleep', ths.map((t) => t.code || t.role).join('・') || d.theme, `案件 ${d.theme} は ${hoursAgo(now, ms(d.wakes[d.wakes.length - 1]))} 時間起きていない（${d.keepGoing.every_hours} 時間おきの約束）`, d.wakes[d.wakes.length - 1], ths[0] ? placeOf({ code: ths[0].code, role: ths[0].role, case: d.theme }, reg) : null);
  }
  // 5b'. 常駐説明者（keep_going）が書いていない: 一度も起きていない／研究のマージの後に書いていない（2026-11-29 計画シート autonomy_log_20261129）
  for (const d of o.data || []) {
    if (d.enabled === false) continue;
    const e = explainerOf(d, now); if (!e || !(e.never || e.stale)) continue;
    const ths = (reg.projects || []).flatMap((p) => p.threads.filter((t) => (t.cases || []).includes(d.theme)));
    add('explainer', ths.map((t) => t.code || t.role).join('・') || d.theme, e.never ? `案件 ${d.theme} は常駐説明者（keep_going）の約束があるのに、起きた記録も書いた記録も無い（${d.started} 開始）` : e.quiet >= EXPLAIN_WAKES ? `案件 ${d.theme} は説明者が最後に書いてから ${e.quiet} 回起きたが、途中経過を書いていない` : `案件 ${d.theme} は ${e.lastMerge} にマージか AI の判断があったが、説明者がその後に書いていない`, e.never ? d.started : e.lastMerge, ths[0] ? placeOf({ code: ths[0].code, role: ths[0].role, case: d.theme }, reg) : null);
  }
  // 5c. 古い置き場所（引っ越し前の場所）にファイルがある: 場所が変わったのを知らないスレッドが書いた
  for (const x of o.oldFiles || []) add('oldpath', '統括', `${x} が古い置き場所にある（新しい置き場所へ移す）`, '', null);
  // 6. リンク切れの疑い: 札の thread（スレッドが自分で書いた場所）と、登録の一覧の同じ役割の url が違う
  //    （登録の URL を推定で書いたときに起きた。ダッシュボードの「スレッドで答える」が開けない）
  const chanOf = (u) => (/\/project\/([^/?#]+)/.exec(String(u || '')) || [])[1] || '';
  const thOf = (u) => (/[?&]thread=([^&#]+)/.exec(String(u || '')) || [])[1] || '';
  //    役割ごとに一番新しい札だけで比べる（スレッドを立て直すと、古い札は前のスレッドを指したままなので）
  const seenLink = new Set(); const latest = {};
  for (const a of [...(ap.waiting || []), ...(ap.decided || [])]) if (a.thread && a.from && String(a.since || '') >= String(latest[a.from]?.since || '')) latest[a.from] = a;
  for (const a of Object.values(latest)) {
    for (const pr of reg.projects || []) for (const t of pr.threads) {
      if (!isNamed(t, a.from) || !t.url || seenLink.has(t.url)) continue; // 名前だけで比べる（code だと同じ役の別スレッドの札まで「切れ」と出る）
      const bad = (chanOf(a.thread) && chanOf(t.url) && chanOf(a.thread) !== chanOf(t.url)) || (thOf(a.thread) && thOf(t.url) && thOf(a.thread) !== thOf(t.url));
      if (!bad) continue; seenLink.add(t.url);
      add('link', `${t.code ? `${t.code} ` : ''}${t.role}`, `登録の一覧の URL が、札「${short(a.ask, 30)}」にスレッドが書いた場所と違う。登録の URL が切れている疑い（registry.json を直す）`, a.since, placeOf({ code: t.code, role: t.role }, reg));
    }
  }
  // 登録のスレッドの URL が別プロジェクトのチャンネル（統括の場所）を指している。札やステータスがそちらのプロジェクトに出てしまう
  for (const { p, t, other } of crossChannel(reg)) add('link', `${t.code ? `${t.code} ` : ''}${t.role}`, `登録の URL が ${other.code || other.id}（${other.name}）のチャンネルを指している。${p.code || p.id} のスレッドの URL に直す（registry.json）。そのままだと札が別のプロジェクトに出る`, '', { pcode: p.code || p.id, tcode: t.code || '' });
  // 写しの確かめ（patrol.json の ledgers）: 確かめが LEDGER_H 時間止まった・確かめた時点で元と写しが違う
  for (const [k, l] of Object.entries(pt.ledgers || {})) {
    if (ms(now) - ms(l.checked) > LEDGER_H * HOUR) add('ledger', k, `台帳「${k}」の確かめが ${hoursAgo(now, ms(l.checked))} 時間止まっている（${LEDGER_H} 時間おきの約束。元が変わらない日でも確かめは毎回残る）`, l.checked, leadPlace);
    else if (!sameSha(l.source, l.copied) && ms(now) - ms(l.behind || l.checked) > LEDGER_LAG_H * HOUR) add('ledger', k, `台帳「${k}」が元に ${hoursAgo(now, ms(l.behind || l.checked))} 時間追いついていない（元 ${String(l.source).slice(0, 7)}・写し ${String(l.copied || 'なし').slice(0, 7)}）。書き込みか取り込みが失敗している`, l.behind || l.checked, leadPlace);
  }
  // 読まれていない mail: 届いてから MAIL_H 時間たっても status: open のまま。そのプロジェクトの受け取り箱（番人）が無い・止まっている（2026-11-30 P3 に受け手が無く、P0 の問いが拾われなかった）
  for (const m of o.mail || []) {
    if ((m.status || 'open') === 'open' && ms(now) - ms(m.since) > MAIL_H * HOUR) add('mail', m.project, `${m.file}（${m.from || '?'} から「${m.title}」）が ${hoursAgo(now, ms(m.since))} 時間読まれていない（hub 当番が鳴らし直した後も）。${m.project} の受け取り箱が無いか止まっている`, m.since, { pcode: m.project, tcode: '' });
    else if (m.status === 'read' && m.kind !== 'notice' && ms(now) - ms(m.read_at || m.since) > MAIL_REPLY_D * 24 * HOUR) add('mailslow', m.project, `${m.file}（${m.from || '?'} から「${m.title}」）は読まれたが ${Math.floor((ms(now) - ms(m.read_at || m.since)) / (24 * HOUR))} 日返事が無い`, m.read_at || m.since, { pcode: m.project, tcode: '' });
  }
  // 受け取り箱の起きた記録が SEEN_H 時間途切れた（記録がまだ無いプロジェクトは、読まれない依頼の方で見つける）
  for (const [P, at] of Object.entries(o.seen || {})) if (ms(now) - ms(at) > SEEN_H * HOUR) add('inbox', P, `${P} の受け取り箱が ${hoursAgo(now, ms(at))} 時間起きていない（番人が起きるたびと朝夕の回で記録が残るはず）`, at, { pcode: P, tcode: '' });
  // 番人の生きている印（refs/heads/watch/<P>）が WATCH_BEAT_H 時間途切れた: 見張りが止まっている（コンテナの入れ替わり・裏の実行が切れた）
  for (const [P, at] of Object.entries(o.beats || {})) if (ms(now) - ms(at) > WATCH_BEAT_H * HOUR) add('watch', P, `${P} の番人の見張りが ${hoursAgo(now, ms(at))} 時間止まっている（印は 30 分ごとのはず）。次の保険の定期実行までは自分宛てに気づかない`, at, { pcode: P, tcode: '' });
  // 宣言した役（operations.json）が最終実行から max_gap_h を超えた・一度も動いていない
  for (const d of o.duties || []) if (d.lapse) add('duty', d.role || d.id, `${d.role || d.id}（${d.id}）: ${d.lapse}`, d.seen || '', d.project && d.project !== '*' ? { pcode: d.project, tcode: d.thread || '' } : null);
  return out;
}
// System Issues を「いまも続いている」と「解決済み（畳む）」に分ける
export function openLapses(items) { return (items || []).filter((x) => !x.resolved); }
// 書き忘れの催促を mail へ置く（auto.mjs nudge）。置いたファイルの一覧を返す。日本時間 7 時前・同じ日に置き済みのプロジェクトは置かない
export const NUDGE_KINDS = ['status', 'report', 'unhanded', 'asleep', 'explainer'];
export function nudgeFiles(dir, items, now) {
  const jst = new Date(ms(now) + 9 * 3600e3); if (jst.getUTCHours() < 7) return [];
  const date = jst.toISOString().slice(0, 10); const by = {};
  openLapses(items).filter((x) => NUDGE_KINDS.includes(x.kind) && /^P\d+$/i.test(x.project || '')).forEach((x) => { (by[x.project.toUpperCase()] ||= []).push(x); });
  const out = [];
  for (const [P, xs] of Object.entries(by)) {
    const d = join(dir, 'mail', P); const f = join(d, `${date}_hub_nudge.md`);
    if (existsSync(f)) continue;
    mkdirSync(d, { recursive: true });
    writeFileSync(f, `---\nto: ${P}\nfrom: hub\nstatus: open\ndate: ${date}\n---\n# ステータスの書き忘れ ${xs.length} 件（hub 当番から・1 日 1 回）\n\n担当のスレッドにステータス（tazuna/hub/threads/<id>.json）を書き直させる。答え済みなら waiting を空に、まだ待つなら札を出す。済んだら status を done にする。\n\n${xs.map((x) => `- ${x.label}［${x.who}${x.thread && !String(x.who).includes(x.thread) ? `・${x.thread}` : ''}］${x.what}${x.since ? `（${x.since} から）` : ''}`).join('\n')}\n\n## 返事（宛先が末尾に追記）\n`);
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
        keepGoing: brief.keep_going && typeof brief.keep_going === 'object' && !isList(brief.keep_going) ? brief.keep_going : null, wakes: isList(status.wakes) ? status.wakes.map(String) : [],
        explained: (isList(status.explained) ? status.explained : []).filter((x) => x && x.at).map((x) => ({ at: String(x.at), what: String(x.what || '') })), started: String(status.started || ''),
        aiMerges: (isList(status.merges) ? status.merges : []).filter((m) => m && String(m.by || '').startsWith('AI')).map((m) => ({ date: String(m.date || ''), pr: Number(m.pr) || 0, what: String(m.summary || m.what || (isList(m.files) ? m.files.join('・') : '')), basis: m.basis ? String(m.basis) : '' })),
        state: r.errors.length ? 'error' : r.stops.length ? 'stop' : 'go', waitOnly: !r.errors.length && r.stops.length > 0 && r.stops.length === r.waitStops,
        errors: r.errors, stops: r.stops, notes: r.notes, left: r.left,
        waiting: (status.waiting_human || []).map((w) => ({ ask: askOf(w), options: w && typeof w === 'object' && Array.isArray(w.options) ? w.options.map(String) : [], request: requestOf(w), link: w && typeof w === 'object' && w.link ? String(w.link) : '', recommended: w && typeof w === 'object' && Number.isInteger(w.recommended) ? w.recommended : undefined, then: w && typeof w === 'object' && Array.isArray(w.then) ? w.then.map(String) : undefined })),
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
  // 押した札は、この端末に覚えておき、次の配信（ページの作り直し）までは「押した・反映待ち」として薄くする
  //   （配信は 1 時間おきなので、押した直後に開き直しても札が残って見えるのを防ぐ。作り直した後はページの判定に任せる）
  var PKEY = 'room-pressed'; var pressed = {}; try { pressed = JSON.parse(localStorage.getItem(PKEY) || '{}'); } catch (e) {}
  function savePressed() { try { localStorage.setItem(PKEY, JSON.stringify(pressed)); } catch (e) {} }
  var built = typeof ROOM_BUILT === 'string' ? ROOM_BUILT : '';
  [].forEach.call(document.querySelectorAll('.built[data-built]'), function (el) {
    var age = (Date.now() - Date.parse(el.getAttribute('data-built'))) / 36e5;
    if (age > 2) { el.classList.add('old'); el.textContent += '　— ' + Math.floor(age) + ' 時間更新されていない（配信が止まっているかも。どのスレッドでも「更新して」と書けば数分で直る）'; }
  });
  Object.keys(pressed).forEach(function (id) {
    var p = pressed[id]; if (!p || !p.at || (built && built > p.at)) { delete pressed[id]; return; }
    [].forEach.call(document.querySelectorAll('[data-approval="' + id + '"]'), function (row) {
      row.dataset.sent = '1'; row.style.opacity = '0.45';
      [].forEach.call(row.querySelectorAll('[data-choose]'), function (x) { x.disabled = true; });
      say(row, '「' + p.chose + '」で押した。次の配信（1 時間おき）で消える');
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
//   状態系のマージ（札・ステータス・計画シートなど delegation の paths のあるもの）は 1 行ずつ並べず、回数だけ（delegationUse）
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
  const stale = !never && ((lastMerge && (!last || String(last.at).slice(0, 10) < lastMerge) && ms(now) - Date.parse(`${lastMerge}T23:59:59Z`) > 2 * d.keepGoing.every_hours * HOUR) || quiet >= EXPLAIN_WAKES);
  return { last, next: d.enabled !== false && w.book ? w.at : '', why: w.why, never, stale, quiet, lastMerge, count: ex.length };
}

// cfg（room.json）: title・board・file_base・pr_base・page_base・diagram_tool・reply_script・reports{案件: URL}・sections[{title, links[{label, href, note}]}]・explain_base（説明ページの URL の頭。explain.json の説明を Outputs に並べる）。全部省略できる
function roomParts(cfg, opt) {
  const c = cfg || {}; const o = opt || {};
  const fileHref = (p) => safeHref(c.file_base ? String(c.file_base) + p : (o.rel ? o.rel(p) : p));
  // 札の詳細: 1 行 1 段落、「- 」で始まる行は箇条書き
  const lines = (text) => { const out = []; let li = []; const fl = () => { if (li.length) { out.push(`<ul>${li.join('')}</ul>`); li = []; } }; for (const l of String(text).split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) { if (l.startsWith('- ')) { li.push(`<li>${prText(l.slice(2))}</li>`); continue; } fl(); out.push(`<p>${prText(l)}</p>`); } fl(); return out.join(''); };
  const link = (label, href) => `<a href="${esc(safeHref(href))}">${esc(label)}</a>`;
  // リンクの名前は「開くもの」で決める: スレッド（URL に thread=）なら「スレッドで答える」、ダッシュボード内の案件のページなら「案件のページを開く」
  const dest = (u) => (/[?&]thread=/.test(String(u)) ? { label: 'スレッドで答える', then: 'スレッドのカードで押す' } : /\/room\/[^/]+\/?$/.test(String(u)) ? { label: '案件のページを開く', then: '案件のページで確かめる' } : { label: '開く', then: '' });
  const prText = (t) => esc(t).replace(/#(\d+)/g, (m, n) => (c.pr_base ? `<a href="${esc(safeHref(String(c.pr_base) + n))}">#${n}</a>` : m));
  // 人の番: 返事待ち（どのスレッドのカードかへのリンク付き）と、案件全体を止めている理由
  const turns = (d, more) => { const it = caseItems(d); return [
    // 札と同じ見た目（問い → 選択肢の看板 → リンク）。選択肢はスレッドのカードへのリンク（押せばスレッドがすぐ起きる）
    ...it.waits.map((w) => { const rec = Number.isInteger(w.recommended) ? w.recommended : -1;
      // 札と同じ: 推奨は色を反転して「推奨」の印、then があれば「押すと何が起きるか」
      const inner = (x, i) => `<span class="lab">${esc(x)}</span>${i === rec ? '<span class="tag">推奨</span>' : ''}<span class="then">${prText((w.then || [])[i] || (c.board && w.link ? dest(w.link).then : ''))}</span>`;
      const pick = (x, i) => { const cls = `opt${i === rec ? ' rec' : ''}`; return !c.board ? `<button type="button" class="${cls}" data-pick="${esc(x)}">${inner(x, i)}</button>` : w.link ? `<a class="${cls}" href="${esc(safeHref(w.link))}">${inner(x, i)}</a>` : `<div class="${cls}">${inner(x, i)}</div>`; };
      return `<div class="row turn" data-turn data-theme="${esc(d.theme)}" data-ask="${esc(w.ask)}"><div class="who">${esc([d.theme, w.request].filter(Boolean).join(' › '))}</div><div class="body"><div class="q">${prText(w.ask)}</div>
${(w.options || []).length ? `<div class="ans opts">${w.options.map(pick).join('')}${c.board && w.link ? `<a class="opt other" href="${esc(safeHref(w.link))}"><span class="lab">その他</span><span class="then">選択肢以外は、${esc(dest(w.link).label)}</span></a>` : ''}</div>` : ''}${c.board || !(w.options || []).length ? '' : '<div class="ans"><input type="text" placeholder="その他・ひとこと" aria-label="返事"><button type="button" data-pick="">返事を送る</button></div>'}${w.request ? `<div class="meta">止めているのは依頼 ${esc(w.request)} だけ。ほかは進んでいる</div>` : ''}<div class="links">${w.link && !(c.board && (w.options || []).length) ? link(dest(w.link).label, w.link) : ''}${more || ''}</div></div></div>`; }),
    ...it.stops.map((s) => `<div class="row turn"><div class="who">${esc(d.theme)}</div><div class="body"><div class="q">止まっている: ${prText(s)}</div></div></div>`),
  ]; };
  // 札の無い人待ち（スレッドのステータスの waiting から。表示だけ）
  const threadWait = (w) => `<div class="row turn" data-thread-wait="${esc(w.code || w.role)}" data-ask="${esc(w.waiting)}"><div class="who">${esc([w.project, `${w.code ? `${w.code} ` : ''}${w.role}`].filter(Boolean).join(' › '))}</div><div class="body"><div class="q">スレッドの人待ち: ${prText(w.waiting)}</div><div class="meta">札が無いので、スレッドのステータス（${esc(w.updated)} 更新）から出した</div><div class="ans opts">${w.url ? `<a class="opt" href="${esc(safeHref(w.url))}"><span class="lab">スレッドで答える</span><span class="then">選択肢はスレッドにある。押すとスレッドを開く</span></a>` : '<div class="opt"><span class="lab">スレッドで答える</span><span class="then">選択肢はスレッドにある（スレッドの URL が未登録）</span></div>'}</div></div></div>`;
  // 済み・古い札（畳む。数に入れない）
  const staleGroup = (xs) => (xs.length ? `<details class="more stale" data-fold="stale"><summary>済み・古い札 ${xs.length} 件</summary>${xs.map((a) => approval(a).replace('<div class="body">', `<div class="body"><div class="meta">${esc(a.why)}・押さなくてよい（札のファイルはそのまま）</div>`)).join('\n')}</details>` : '');
  // 承認待ち 1 件。ボタンは受け口と決める役（見回りの decide か手元のサーバー）がそろった場所（room.json の approve: true）でだけ出す
  const where = (a) => { const pr = (o.registry?.projects || []).find((x) => x.threads.some((t) => fromThread(a, t))); return [pr ? pr.name : '', a.from, a.case && a.case !== a.from ? a.case : '', a.request].filter(Boolean).join(' › '); };
  // 札 1 件: 問い → 選択肢ごとに「押すと何が起きるか」（推奨に印）→ 推奨の理由 → 詳細（畳む）→ 計画シート・PR・スレッド
  const approval = (a, no) => {
    const then = a.then || []; const rec = Number.isInteger(a.recommended) ? a.recommended : -1;
    // 選択肢 1 つ = 縦長の札（看板）。札全体がボタンで、中に名前と「押すと何が起きるか」
    const inner = (x, i) => `<span class="lab">${esc(x)}</span>${i === rec ? '<span class="tag">推奨</span>' : ''}<span class="then">${prText(then[i] || '')}${a.merge_on === x && a.pr ? `${then[i] ? '。' : ''}#${a.pr} をマージする` : ''}</span>`;
    const opt = (x, i) => c.approve ? `<button type="button" class="opt${i === rec ? ' rec' : ''}" data-choose="${esc(x)}">${inner(x, i)}</button>` : `<div class="opt${i === rec ? ' rec' : ''}">${inner(x, i)}</div>`;
    // 選択肢は横に並べる（かんばん風）。最後の列は「その他」＝スレッドで答える
    const other = a.thread ? `<a class="opt other" href="${esc(safeHref(a.thread))}"><span class="lab">その他</span><span class="then">選択肢以外は、スレッドで答える</span></a>` : '';
    const opts = c.approve || then.some((x) => x) || rec >= 0 ? `<div class="ans opts">${a.options.map(opt).join('')}${other}</div>` : `<div class="meta">選択肢: ${esc(a.options.join(' ／ '))}</div>${a.thread ? `<div class="links">${link('スレッドで答える', a.thread)}</div>` : ''}`;
    return `<div class="row turn" data-approval="${esc(a.id)}" data-ask="${esc(a.ask)}"><div class="who">${no ? `<span class="ord">${String(no).padStart(2, '0')}</span>` : ''}${esc(where(a))}</div><div class="body"><div class="q">${a.notice_until ? `<b>予告</b>（${esc(noticeAt(a.notice_until))} に進む・止めるなら押す）　` : ''}${prText(a.ask)}${a.pr && !String(a.ask).includes(`#${a.pr}`) ? `　${prText(`#${a.pr}`)}` : ''}</div>
${opts}${a.reason ? `<div class="why">推奨の理由: ${prText(a.reason)}</div>` : ''}${a.detail ? `<details class="more det"><summary>詳細</summary>${lines(a.detail)}</details>` : ''}${a.sheet ? `<div class="links">${link('計画シートで答える', a.sheet)}</div>` : ''}</div></div>`;
  };
  // 一覧に載っている件は、案件の「人の返事待ち」の行と二重に出さない
  const without = (d, ap) => ({ ...d, waiting: caseItems(d, ap.waiting).waits });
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
    .replace('{{LEAD}}', () => `${builtStamp(o.now || new Date().toISOString())}${v.lead || ''}`)
    .replace('{{TOC}}', () => (v.toc || []).map(([id, label, n]) => `<a href="#${id}">${esc(label)}${n ? `<span class="badge">${n}</span>` : ''}</a>`).join(''))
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
  return { c, o, fileHref, link, prText, explainer, turns, threadWait, staleGroup, approval, without, form, decided, report, page, sec, stat };
}
const caseHref = (theme) => `${theme}/index.html`;

// 入口（1 列・上から読む順）: ①人の番（押す順に番号）→ ②案件（プロジェクト › スレッド › 案件）→ ③成果物 → ④働きぶり（3 役と承認条件）→ ⑤この仕組み（畳む）。決まったことは案件のページに出す
// 要約: 読み上げ・変化の知らせ・Claude チャットに渡す文。snapshot は前回との差を取るための形
// スレッドの状態の札（1 つだけ）: 承認待ち（この役の札がある・一覧で人待ち）→ 対応中（一覧で動いている・今日ステータス更新）→ 待機中 → 完了。手がかりが無ければ空。画面と要約で同じものを使う
// 案件の人の番: 返事待ち（札に載っている依頼は除く）と、止まっている理由
export function caseItems(d, waiting) {
  const ws = (d.waiting || []).filter((w) => !(waiting || []).some((a) => a.case === d.theme && a.request && a.request === w.request));
  // 人が自分で止めた（enabled: false・凍結）案件は、返事待ちも止まり（予算超えなど）も人の番に出さない（Projects の案件の行で分かる）。読めない誤りだけは出す
  if (d.enabled === false) return { waits: [], stops: [...(d.errors || [])] };
  return { waits: ws, stops: [...(d.errors || []), ...(d.stops || []).filter((s) => !s.startsWith('人の返事待ち') && !s.startsWith('enabled が false'))] };
}
// スレッドのステータス: 役割の名前か、ファイル名（code の小文字）で引く
const statusOf = (t, o) => (o.threads?.list || []).find((x) => statusOfThread(x, t));
const STATE_JA = { wait: '承認待ち', on: '対応中', sched: '定期待ち', idle: '待機中', end: '完了' };
export function threadState(t, o) {
  // 承認待ちは Action Required と同じ数え方だけで決める（この役の札・この役の人待ち・この役が持つ案件の人待ち）。スレッド一覧の blocked などだけでは承認待ちにしない
  const act = foldApprovals(o.approvals?.waiting, o.today, mergedOf(o.data, o.merged), o.answered).active;
  const cases = new Set(t.cases || []);
  const you = act.filter((a) => (fromThread(a, t) && !a.case) || (a.case && cases.has(a.case))).length
    + threadWaits(o).filter((w) => isNamed(t, w.role) || (t.code && w.code === t.code)).length
    + (o.data || []).filter((d) => cases.has(d.theme)).reduce((n, d) => { const it = caseItems(d, o.approvals?.waiting); return n + it.waits.length + it.stops.length; }, 0);
  const lv = (Object.entries(o.live?.threads || {}).find(([k]) => t.url && t.url.includes(k)) || [])[1];
  const st = statusOf(t, o);
  const age = st && o.today ? Math.round((Date.parse(o.today) - Date.parse(st.updated)) / 864e5) : null;
  const cls = you ? 'wait' : isScheduled(t, st) && lv !== 'working' && lv !== 'resolved' ? 'sched' : lv === 'blocked' || lv === 'review_ready' || lv === 'failed' ? 'idle' : lv === 'working' || (!lv && age !== null && age <= 0) ? 'on' : lv === 'resolved' ? 'end' : lv || age !== null ? 'idle' : '';
  return { cls, you, label: cls ? STATE_JA[cls] : '' };
}
export function roomSummary(o) {
  const ap = o.approvals || { waiting: [] }; const today = o.today || '';
  const st = (t) => threadState(t, o).label;
  const { active, stale } = foldApprovals(ap.waiting, today, mergedOf(o.data, o.merged), o.answered);
  const tw = threadWaits(o);
  const cs = (o.data || []).flatMap((d) => { const it = caseItems(d, ap.waiting); return [...it.waits.map((w) => `${d.theme}: ${w.ask}`), ...it.stops.map((x) => `${d.theme}: 止まっている: ${x}`)]; });
  const n = active.length + tw.length + cs.length;
  const snap = { date: today, approvals: active.map((a) => ({ id: a.id, ask: a.ask, rec: a.recommended >= 0 ? a.options[a.recommended] : '' })), threads: {} };
  const L = [`# ダッシュボードの要約（${today}）`, '', `## Action Required ${n ? `${n} 件` : 'なし'}`];
  active.forEach((a, i) => L.push(`${i + 1}. ${a.ask}${a.recommended >= 0 ? `（推奨: ${a.options[a.recommended]}）` : ''}`));
  tw.forEach((w, i) => L.push(`${active.length + i + 1}. スレッドの人待ち（${w.code ? `${w.code} ` : ''}${w.role}）: ${w.waiting}`));
  cs.forEach((x, i) => L.push(`${active.length + tw.length + i + 1}. ${x}`));
  if (!n) L.push('いま、人の返事を待っているものは無い。');
  if (stale.length) L.push(`（済み・古い札 ${stale.length} 件は数に入れない）`);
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
  for (const a of cur.approvals) if (!p.approvals.some((x) => x.id === a.id)) out.push(`札が増えた: ${a.ask}`);
  for (const a of p.approvals) if (!cur.approvals.some((x) => x.id === a.id)) out.push(`札が片づいた: ${a.ask}`);
  for (const [k, t] of Object.entries(cur.threads)) { const b = p.threads?.[k]?.state; if (b !== undefined && b !== t.state) out.push(`${k} ${t.role}: ${b || '印なし'} → ${t.state || '印なし'}`); }
  return out;
}
// ---- 秘書への連絡（音声で聞く。secretary の説明文になる）----
// 決まり（人の指示 2026-11-22）: 先頭に「連絡:」の行（無ければ「連絡: なし」）。入れるのは 返事待ち（何を・いつまでに・推奨と理由）・前回から変わったこと・止まっていること/失敗。
//   件数は Action Required と同じ数え方（答え済み・マージ済み・試しの札は数えない）。1 項目は短い文。PR 番号やファイル名は「詳しく」へ回す。
//   要約の下に「リサーチ」と「詳しく」。毎回まるごと書き直す（古い連絡を残さない）
const VOICE_MAX = 70;
export function voiceText(s) {
  let t = String(s || '')
    .replace(/(?:PR\s*)?#\d+\s*(?:を|の|は)?/g, '')
    .replace(/[\w.-]*\/[\w./-]+/g, '')
    .replace(/\b[\w-]+\.(?:json|md|html|ya?ml|mjs|js|py|sh|png|stl)\b/g, '')
    .replace(/[（(]\s*[）)]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length > VOICE_MAX) t = `${t.slice(0, VOICE_MAX - 1)}…`;
  return t;
}
const mdOf = (iso) => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${Number(m[1])}/${Number(m[2])}` : ''; };
export function secretaryText(o, prev, research) {
  const ap = o.approvals || { waiting: [] }; const today = o.today || '';
  const { active, stale } = foldApprovals(ap.waiting, today, mergedOf(o.data, o.merged), o.answered);
  const tw = threadWaits(o);
  const cs = (o.data || []).flatMap((d) => { const it = caseItems(d, ap.waiting); return [...it.waits.map((w) => ({ theme: d.theme, text: w.ask })), ...it.stops.map((x) => ({ theme: d.theme, text: `止まっている: ${x}`, stop: true }))]; });
  const n = active.length + tw.length + cs.filter((x) => !x.stop).length + cs.filter((x) => x.stop).length;
  const lp = openLapses(o.lapses);
  const sum = roomSummary(o);
  const snap = { ...sum.snapshot, count: n, lapses: lp.length };
  const C = [];
  for (const a of active) {
    const rec = a.recommended >= 0 ? a.options[a.recommended] : '';
    C.push(`連絡: 返事待ち。${voiceText(a.ask)}${a.due ? `。${mdOf(a.due)} までに` : a.blocks ? '。急ぎ' : ''}${rec ? `。推奨は「${voiceText(rec)}」` : ''}${a.reason ? `、${voiceText(a.reason)}` : ''}`);
  }
  for (const w of tw) C.push(`連絡: 返事待ち。${voiceText(w.label || w.role)}が、${voiceText(w.waiting)}`);
  for (const x of cs) C.push(x.stop ? `連絡: 止まっている。${x.theme}、${voiceText(x.text.replace(/^止まっている: /, ''))}` : `連絡: 返事待ち。${x.theme}、${voiceText(x.text)}`);
  if (prev) {
    if (prev.count !== undefined && prev.count !== n) C.push(`連絡: 返事待ちが ${prev.count} 件から ${n} 件になった`);
    for (const l of summaryDiff(prev, snap).slice(0, 6)) C.push(`連絡: 変わった。${voiceText(l.replace(/^札が増えた: /, '新しい返事待ち、').replace(/^札が片づいた: /, '片づいた、'))}`);
  }
  if (lp.length) {
    const by = {}; for (const x of lp) by[x.label] = (by[x.label] || 0) + 1;
    for (const [k, v] of Object.entries(by)) C.push(`連絡: AI 側の止まり。「${k}」が ${v} 件`);
  }
  const sm = o.secMail || { sent: [], replies: [] };
  for (const m of sm.replies) C.push(`連絡: 秘書への返事。${voiceText(m.title)}`);
  if (!C.length) C.push('連絡: なし');
  // 時刻は日本時間で書く（音声で聞く人の時計）
  const jst = Number.isFinite(ms(o.now)) ? new Date(ms(o.now) + 9 * HOUR) : null;
  const at = jst ? `${jst.getUTCMonth() + 1}/${jst.getUTCDate()} ${String(jst.getUTCHours()).padStart(2, '0')}:${String(jst.getUTCMinutes()).padStart(2, '0')} 日本時間` : mdOf(today);
  const L = [...C, '', `# 要約（${at}）`, '', `返事待ち（Action Required）は ${n ? `${n} 件` : 'なし'}。${stale.length ? `答え済み・マージ済み・試しの札 ${stale.length} 件は数えていない。` : ''}`];
  const pj = sum.text.split('\n## プロジェクト\n')[1];
  if (pj) L.push('', '## プロジェクト', pj.trim().replace(/、承認待ち \d+（[^）]*）/g, '')); // 件数は上の返事待ちだけにそろえる
  L.push('', '---', '', String(research || '# リサーチ\n\nまだ無い。').trim());
  // 詳しく（more details）: 番号・ファイル名も含めて全部
  const D = ['', '---', '', '# 詳しく（more details 用）', '', `## 返事待ち ${n} 件（ダッシュボードの Action Required と同じ）`];
  for (const a of active) {
    D.push('', `### ${a.ask}`, `- 出したスレッド: ${a.from || '?'}（${a.since || ''}）${a.due ? `・期限 ${a.due}` : ''}${a.pr ? `・PR #${a.pr}` : ''}`);
    if (a.blocks) D.push(`- 止まっているもの: ${a.blocks}`);
    a.options.forEach((x, i) => D.push(`- 案 ${i + 1}${i === a.recommended ? '（推奨）' : ''}: ${x}${a.then[i] ? ` → ${a.then[i]}` : ''}`));
    if (a.reason) D.push(`- 推奨の理由: ${a.reason}`);
    if (a.detail) D.push(a.detail);
    if (a.sheet) D.push(`- 計画シート: ${a.sheet}`);
  }
  for (const w of tw) D.push('', `### スレッドの人待ち: ${w.code ? `${w.code} ` : ''}${w.role}（${w.updated}）`, `- ${w.waiting}`);
  for (const x of cs) D.push('', `### 案件 ${x.theme}`, `- ${x.text}`);
  if (stale.length) D.push('', `## 数えていない札 ${stale.length} 件`, ...stale.map((a) => `- ${a.ask}（${a.why}）`));
  if (lp.length) D.push('', `## AI 側の止まり ${lp.length} 件`, ...lp.map((x) => `- ${x.label}（${x.who}）: ${x.what}`));
  if (sm.sent.length || sm.replies.length) {
    D.push('', '## 秘書の伝言の行方（3 日分）');
    for (const m of sm.sent) D.push(`- ${m.title} → ${m.to}: ${m.status === 'open' ? '届いた（まだ読まれていない）' : m.status === 'read' ? '読まれた（返事待ち）' : m.status === 'declined' ? '見送り' : '済み'}`);
    for (const m of sm.replies) D.push(`- 秘書への返事（${m.from || '?'}）: ${m.title}　${m.file}`);
  }
  D.push('', '## スレッドごとの今');
  for (const t of o.threads?.list || []) {
    D.push('', `### ${t.id.toUpperCase()} ${t.role}（${t.updated} 更新）`, `- いま: ${t.now}`);
    if (t.next) D.push(`- 次: ${t.next}`);
    if (t.waiting) D.push(`- 人待ち: ${t.waiting}`);
  }
  return { text: `${[...L, ...D].join('\n')}\n`, snapshot: snap };
}
// 説明ページ（tazuna-explain）の働きぶり: 説明の数・検査の合格・分かった率・分かりにくかった段・赤ペン
export function explainLine(log) {
  const packs = (log && log.packs) || []; const rs = (log && log.ratings) || [];
  if (!packs.length && !rs.length) return '説明ページはまだ無い（tazuna-explain）';
  const good = rs.filter((r) => r.rating === 'good').length; const by = {};
  for (const r of rs) if (r.rating === 'unclear' && r.stage) by[r.stage] = (by[r.stage] || 0) + 1;
  const names = { plan: '今どこ', map: '地図の位置', abstract: '中身', concrete: '具体', summary: 'まとめ' };
  const pens = rs.reduce((a, r) => a + (r.pens || 0), 0);
  return `説明ページ ${packs.length} 件（検査合格 ${packs.filter((p) => p.check && p.check.errors === 0).length}）　分かった ${good} / ${rs.length} 回${Object.keys(by).length ? `　分かりにくかった段: ${Object.entries(by).map(([k, v]) => `${names[k] || k} ${v}`).join('・')}` : ''}　赤ペン ${pens} 件`;
}
// 最終更新の時刻（JST）。開いた端末の時計で STALE_BUILT_H 時間より古ければ赤くする（配信が止まっても人が気づける・2026-11-23 ユーザー指示）
export const STALE_BUILT_H = 2; // ROOM_JS の中の「age > 2」と同じ値にしておく
export function builtStamp(iso) {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return '';
  return `<div class="built" data-built="${esc(new Date(t).toISOString())}">最終更新 ${esc(noticeAt(new Date(t).toISOString()))}（日本時間）</div>`;
}
export function renderRoom(data, cfg, opt0) {
  // 案件を条件ファイルの project:・threads: で Projects に載せた一覧を使う（何度かけても同じ）
  const opt = { ...(opt0 || {}), registry: withCases(opt0?.registry, data, opt0?.threads?.list), merged: mergedOf(data, opt0?.merged) };
  const p = roomParts(cfg, opt); const { c, o } = p;
  const ap = o.approvals || { waiting: [], decided: [], errors: [] };
  const { active, stale } = foldApprovals(ap.waiting, o.today, o.merged, o.answered);
  // Action Required: プロジェクト › スレッドごとにまとめる（組の中は押す順のまま）。番号は画面に出る順
  const reg = o.registry;
  const turns = [
    ...active.map((a) => ({ a, place: placeOf({ url: a.thread, role: a.from, from: a.from, case: a.case }, reg) })),
    ...threadWaits(o).map((w) => ({ w, place: placeOf({ code: w.code, role: w.role, url: w.url }, reg) })),
    ...[...ap.errors, ...(o.registry?.errors || [])].map((e) => ({ html: `<div class="row turn"><b>承認待ちの一覧</b>　読めない: ${esc(e)}</div>`, place: null })),
    ...data.flatMap((d) => p.turns(p.without(d, ap), d.graph ? p.link('案件のページを開く', caseHref(d.theme)) : '').map((html) => ({ html, place: placeOf({ case: d.theme, project: d.brief?.project === undefined ? '' : String(d.brief.project) }, reg) }))),
  ];
  let no = 0;
  // プロジェクトごとに畳む（Projects と同じ形）。見出しの右に件数
  const grouped = (items, one, key, all = false) => groupByPlace(items, reg, all).map((g, gi) => `<details class="row proj prj" id="${key}-${esc(g.code || gi)}" data-fold="${key}-${esc(g.code || g.name || gi)}"><summary><h3>${g.code ? `<span class="code">${esc(g.code)}</span>` : ''}${esc(g.name)}${labelTag((reg?.projects || []).find((x) => (x.code || x.id) === g.code))}</h3><span class="meta"><b class="cnt${g.count ? ' hot' : ''}">${g.count}</b> 件</span></summary>\n${g.count ? '' : '<div class="meta">人の番はありません</div>\n'}${g.threads.map((t) => `${t.key ? `<div class="grp-t">${t.code ? `<span class="code">${esc(t.code)}</span>` : ''}${esc(t.role || t.code)}<span class="meta">${t.items.length} 件</span></div>\n` : ''}${t.items.map(one).join('\n')}`).join('\n')}</details>`).join('\n');
  const turnHtml = grouped(turns, (x) => (x.a ? p.approval(x.a, ++no) : x.w ? p.threadWait(x.w) : x.html), 'ar', true);
  // 止まり（AI 側）: 人の番ではないので数に入れない。あるときだけ節を出す
  //   いまも続いているものだけを数え、解決済み（中身は片付き、札の印だけ遅れている等）は Action Required の済みの札と同じく畳む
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
    const dec = ap.decided.filter((a) => fromThread(a, t) && !a.case).map((a) => ({ date: a.decided_at.slice(0, 10) || a.since, what: `${a.ask} → ${a.chose}`, by: '人', undo: '' })).sort((a, b) => (a.date < b.date ? 1 : -1));
    const st = statusOf(t, o);
    const stat = st ? `<div class="tstat"><div><span class="meta">${esc(st.updated)}</span>　${esc(st.now)}</div>${st.waiting && !NO_WAIT.test(String(st.waiting).trim()) ? `<div class="warn">承認待ち: ${esc(st.waiting)}</div>` : ''}${st.next ? `<div class="meta">次: ${esc(st.next)}</div>` : ''}</div>` : '';
    // 状態の札（1 つだけ）: 承認待ち（この役の札がある・一覧で人待ち）→ 対応中（一覧で動いている・今日ステータス更新）→ 待機中 → 完了。手がかりが無ければ出さない
    const mark = state ? `<span class="live ${state}">${{ wait: `承認待ち${you ? ` ${you}` : ''}`, on: '対応中', sched: `定期待ち${t.scheduled || st?.scheduled ? `（${t.scheduled || st.scheduled}）` : ''}`, idle: '待機中', end: '完了' }[state]}</span>` : '';
    return `<div class="th"><span class="c-id code">${esc(t.code || '')}</span><div class="role c-ttl">${url ? p.link(t.role, url) : esc(t.role)}${labelTag(t)}${t.kind === 'case' ? '<span class="kind">案件</span>' : ''}</div><span class="c-st">${mark}</span><div class="tstat">${cs.map(caseLine).join('')}${same}${stat ? stat.replace(/^<div class="tstat">|<\/div>$/g, '') : ''}${t.rules ? `<details class="more rules-t"><summary>承認条件${t.rules.enabled ? '' : '（止めている）'}　自動承認許容フォルダ ${t.rules.merge_without_asking.length} か所</summary><ul class="rules"><li><b>自動承認</b>　${t.rules.merge_without_asking.map(esc).join(' ／ ') || 'なし'}</li><li class="meta">それ以外はすべて承認要</li>${(o.reverts || {})[t.code] ? `<li class="warn">任せた後に戻された ${o.reverts[t.code]} 件（30 日）</li>` : ''}</ul></details>` : ''}</div><div class="c-ln">${cs.map(caseLinks).join('')}${sheetList(t.role)}</div>${dec.length ? `<details class="more"><summary>決まったこと ${dec.length} 件</summary>${p.decided(dec)}</details>` : ''}</div>`;
  };
  const arCount = Object.fromEntries(groupByPlace(turns, reg, true).map((g) => [g.code || '', g.count]));
  const projects = (o.registry?.projects || []).map((pr) => {
    const direct = (pr.cases || []).map((x) => byTheme.get(x)).filter((d) => d && !placed.has(d.theme));
    direct.forEach((d) => placed.add(d.theme));
    const inner = [...pr.threads.map(threadRow), ...direct.map(caseRow)].join('\n'); const you = /class="live wait"/.test(inner); const on = (inner.match(/class="live on"/g) || []).length;
    const arN = arCount[pr.code || ''] || 0; const ruled = pr.threads.filter((t) => t.rules && t.rules.enabled && t.rules.merge_without_asking.length).length;
    return `<details class="row proj prj" data-fold="p-${esc(pr.id)}"><summary><h3>${pr.code ? `<span class="code">${esc(pr.code)}</span>` : ''}${esc(pr.name)}${labelTag(pr)}</h3><span class="meta">${pr.threads.length ? `${pr.threads.length} スレッド` : direct.length ? `案件 ${direct.length}` : 'スレッドは未登録'}${pr.threads.length ? `<span class="live idle" title="自動承認許容フォルダのあるスレッド">自動承認 ${ruled}/${pr.threads.length}</span>` : ''}${arN ? `<a class="live wait" href="#ar-${esc(pr.code)}" title="Action Required のこのプロジェクトの札へ">承認待ち ${arN}</a>` : you ? '<span class="live wait">承認待ちあり</span>' : ''}${on ? `<span class="live on">対応中 ${on}</span>` : ''}</span></summary><div class="pin">${inner}</div></details>`;
  });
  const loose = data.filter((d) => !placed.has(d.theme));
  const roleSet = new Set((o.registry?.projects || []).flatMap((pr) => pr.threads.map((t) => t.role)));
  const stray = ap.decided.filter((x) => !x.case && !roleSet.has(x.from)).map((x) => ({ date: x.decided_at.slice(0, 10) || x.since, what: `${x.ask} → ${x.chose}`, by: '人', undo: '', theme: x.from })).sort((x, y) => (x.date < y.date ? 1 : -1));
  // project: の無い案件は 1 行にまとめ、条件ファイルに project: を足すよう添える
  const rows0 = [...projects, ...(loose.length ? [`<details class="row proj prj" data-fold="p-unset"><summary><h3>プロジェクト未設定</h3><span class="meta">案件 ${loose.length}</span></summary><div class="pin"><div class="meta">条件ファイル（brief.yaml）に <code>project: &lt;プロジェクトの code&gt;</code> と <code>threads: [&lt;スレッドの code&gt;]</code> を足すと、そのプロジェクトの下に出る</div>${loose.map(caseRow).join('\n')}</div></details>`] : [])];
  // プロジェクト間の連絡（hub/mail）は「決まったこと」の下に畳んで置く（2026-11-30 ユーザー指示）
  const mb = o.mail || { open: [], done: [] }; const nMail = mb.open.length + mb.done.length;
  const mailRow = nMail ? [`<div class="row"><details class="more" data-fold="mail"><summary>Project間連絡 ${nMail} 件${mb.open.length ? `（open ${mb.open.length}）` : ''}</summary>${mailHtml(mb, c.file_base ? (f) => p.fileHref(`${c.hub_path || 'tazuna/hub'}/${f}`) : null)}</details></div>`] : [];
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
  const exps = ((o.explain || {}).packs || []).filter((x) => x.url || c.explain_base).slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).map((x) => ({ label: x.title || x.id, href: x.url || `${c.explain_base}${x.id}/`, note: `${x.date || ''}${x.steps ? ` · ${x.steps} 段` : ''}` }));
  const sections = [...(c.sections || []), ...(exps.length ? [{ title: '説明者レポート', links: exps }] : [])].map((s) => { const all = s.links || []; const rest = [...all.slice(3), ...(s.more || [])]; return `<div class="row"><div class="sec-title">${esc(s.title)}</div>${all.slice(0, 3).map(lk).join('')}${rest.length ? `<details class="more"><summary>ほか ${rest.length} 件</summary>${rest.map(lk).join('')}</details>` : ''}</div>`; });
  // 3 役と承認条件の働きぶり: 記録から数えた物差しと、改善案の札の数（待ち・決まった）
  const tot = (k, f) => data.reduce((a, d) => a + ((d.roles && d.roles[k] && d.roles[k][f]) || 0), 0);
  const imp = (k) => { const w = ap.waiting.filter((a) => a.role === k).length; const d = ap.decided.filter((a) => a.role === k).length; return `<div class="meta">改善案 ${w} 件${w ? '（上の Action Required）' : ''} ・ 決まった改善 ${d} 件</div>`; };
  const skill = (file, label) => (c.file_base && c.skill_dir ? p.link(label, `${c.skill_dir}/${file}`) : esc(label));
  // 役ごとに使うスキル: 開くと節ごとの要点 1 行。全文（file_base）と赤ペン（skills/<名前>.html）へのリンク
  const sks = (k) => (o.skills || []).filter((x) => x.roles.includes(k)).map((x) => `<details class="more skill"><summary>${x.packaged ? '📦 ' : ''}${esc(x.name)}<span class="meta">　${esc(cut(x.description.replace(/「.*$/, ''), 40))}</span></summary><ul class="rules">${x.sections.map((r) => `<li><b>${esc(r.head)}</b>${r.line ? `　${esc(r.line)}` : ''}</li>`).join('')}</ul><div class="links">${c.file_base ? p.link('全文', x.path) : ''}${o.skillPages ? ` ${p.link('赤ペン', `skills/${x.name}.html`)}` : ''}</div></details>`).join('');
  const roleRow = (k, label, file, text) => `<div class="row role"><h4>${skill(file, label)}</h4><div>${text}</div>${imp(k)}${sks(k)}</div>`;
  const roles = [
    roleRow('lead', 'lead（統括）', 'roles/coordinator.md', `人に聞いた ${tot('lead', 'asked')} 回　人待ち ${tot('lead', 'waitDays')} 日　自分で進めたマージ ${tot('lead', 'auto')} 件`),
    ...((o.skills || []).some((x) => x.roles.includes('res')) ? [roleRow('res', 'researcher（研究）', 'roles/researcher.md', `使うスキル ${(o.skills || []).filter((x) => x.roles.includes('res')).length} 個`)] : []),
    roleRow('eval', 'Evaluator', 'roles/evaluator.md', `合格の後に人が直しを求めた ${tot('eval', 'missed')} 件　直して通った ${tot('eval', 'fixed')} / ${tot('eval', 'retried')} 依頼`),
    roleRow('exp', 'explainer（説明者）', 'roles/explainer.md', `${tot('exp', 'total') ? `レポートが分かった ${tot('exp', 'good')} / ${tot('exp', 'total')} 回` : 'レポートの評価はまだ無い（案件のページの「分かった／分かりにくい」で付ける）'}<br>${explainLine(o.explain)}${data.some((d) => d.keepGoing) ? `<div class="sec-title">resident explainer（常駐説明者・keep_going の案件）</div>${data.filter((d) => d.keepGoing).map((d) => p.explainer(d, o.now)).join('')}` : ''}`),
    // 運用の役（研究の案件の外で回る役）: 決まりの正本へのリンク。ほかの PC でも同じファイルを読む（2026-11-28）
    `<div class="sec-title">運用の役</div>`,
    ...OPS_ROLES.map((r) => `<div class="row role"><h4>${r.files.map((f, i) => skill(f, i ? `（${f.split('/').pop()}）` : r.label)).join(' ')}</h4><div>${esc(r.what)}</div><div class="meta">読む場所: ${esc(r.where)}</div></div>`),
    `<div class="row role"><h4>承認条件</h4><div>案件ごとの条件ファイル（中身は各案件のページの 00 Conditions）。Evaluator が問いが済むたびに採点した ${tot('brief', 'graded')} 回　直す案 ${tot('brief', 'props')} 件　統括の振り分けが合っていた ${tot('brief', 'leadOk')} / ${tot('brief', 'leadAll')} 件${tot('brief', 'todo') ? `　採点がまだ ${tot('brief', 'todo')} 件` : ''}<br>自動承認許容フォルダのあるスレッド ${(o.registry?.projects || []).flatMap((x) => x.threads).filter((t) => t.rules && t.rules.enabled && t.rules.merge_without_asking.length).length} / ${(o.registry?.projects || []).flatMap((x) => x.threads).length} スレッド　任せた後に戻された ${Object.values(o.reverts || {}).reduce((a, x) => a + x, 0)} 件（30 日）</div>${imp('brief')}</div>`,
    ...((o.skills || []).some((x) => x.packaged) ? [`<p class="note">📦 = 配る束（書き出し表に載り、ほかの PC へ移る）のスキル ${(o.skills || []).filter((x) => x.packaged).length} 個。印の無いスキルはこのリポジトリだけで使う</p>`] : []),
  ].join('\n');
  const blank = { goal: '', out_of_scope: [], good_answer: ['出典がある', '計算は再現できる'], budget: { plans: 3, rounds: 2, days: 3 }, merge_without_asking: [], always_ask: ['tools/**', '.github/**'], report: { entry: '', forms: ['doc'] }, enabled: true };
  // 入口の節は畳んで出す（開いた形は端末が覚える）。見出しの横に件数
  const fold = (id, no, title, inner, cnt = '', hot = false) => `<section id="${id}"><details class="sec" data-fold="${id}"><summary><h2><span class="no">${no}</span>${esc(title)}</h2>${cnt ? `<span class="cnt${hot ? ' hot' : ''}">${esc(cnt)}</span>` : ''}</summary>${inner}</details></section>`;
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
  const delegated = dl.items.length ? `${autoLog}<div class="sec-title">任せたこと（正本は delegation.json）</div><div class="meta">人が AI に任せたこと。ここに無いことは任せていない（人に聞く）。足す・止めるは人。正本は delegation.json</div>${Object.keys(DELEGATION_KINDS).map((k) => { const xs = dl.items.filter((x) => x.kind === k); return xs.length ? `<div class="sec-title">${esc(DELEGATION_KINDS[k])} ${xs.length} 件</div>${xs.map(dlRow).join('')}` : ''; }).join('')}<div class="row"><div class="meta">任されていないこと（いつも人）: 条件ファイル・registry・CLAUDE.md・スキル・.github の変更／札を「決まった」にする／世界への公開／外部への書き込み／予算を超えること／案件を始める・止める</div></div><div class="row"><b>聞きすぎ</b>　${over.length} 件<span class="meta">（範囲内なのに人に聞いた。条件の採点から数える。3 件で「任せる事柄を足すか」の札）</span>${over.length ? `<ul class="rules">${over.map((x) => `<li>${esc(x.theme)}: ${esc(x.what)}</li>`).join('')}</ul>` : ''}</div>${dl.errors.length ? `<div class="row warn">${dl.errors.map(esc).join('<br>')}</div>` : ''}` : '';
  // IDEA: 人が思いついたことを送る入口と、置き場（ideas/）の一覧。送った文は受け口（review-replies の ideas/）へ届き、統括が見回りで置く
  const ideas = o.ideas || [];
  const ideaLabel = { new: '新しい', taken: '担当が作業中', done: '形になった', dropped: '見送り' };
  const ideaRow = (x) => `<div class="row idea"><div class="who"><b>${esc(x.title)}</b>　<span class="meta">${esc(x.date)}・${esc(ideaLabel[x.status])}${x.taken_by ? `・${esc(x.taken_by)}` : ''}</span></div><div class="links">${x.png ? p.link('絵', `ideas/${x.name}/idea.png`) : ''}${x.json && c.diagram_tool ? ` ${p.link('図ツールで開く', String(c.diagram_tool).split('?')[0] + `?src=../../room/ideas/${encodeURIComponent(x.name)}/idea.json`)}` : ''}${x.link ? ` ${p.link('形になった先', x.link)}` : ''}</div></div>`;
  const ideaOpen = ideas.filter((x) => x.status === 'new' || x.status === 'taken');
  const ideaDone = ideas.filter((x) => x.status === 'done' || x.status === 'dropped');
  const ideaHtml = `<div class="row"><div class="meta">思いついたことを書いて送る。図で伝えたいときは図ツールで描いて、その図も送る。hub 当番（毎時）が拾い、統括が朝・夕に担当へ渡す。急ぐときは統括チャットに「IDEA を送った」と一言。済んだもの・見送ったものは 30 日で消える</div>
<label>題<input type="text" id="idea-title" style="width:100%"></label><label>中身<textarea id="idea-text" rows="4" style="width:100%"></textarea></label>
<div class="links"><button type="button" id="idea-send">送る</button>${c.diagram_tool ? ` ${p.link('図ツールで描く', String(c.diagram_tool).split('?')[0] + '?new')}` : ''}</div><div class="said" id="idea-said"></div></div>
<script>(function(){var b=document.getElementById('idea-send');if(!b)return;b.addEventListener('click',function(){var h=document.getElementById('idea-title').value.trim();var t=document.getElementById('idea-text').value.trim();if(!h&&!t)return;var d=new Date();var id='idea_'+d.toISOString().replace(/[-:]/g,'').slice(0,15);var text='# IDEA: '+(h||'（題なし）')+'\\n\\n'+t+'\\n';var say=function(m){document.getElementById('idea-said').textContent=m;};if(window.lifeReply){window.lifeReply.send(text,{kind:'idea',sheet:'ideas',filename:id+'.md'}).then(function(){say('送った。統括の見回りで拾われる。');},function(){say('送れなかった。統括チャットに貼る。');});}else if(navigator.clipboard){navigator.clipboard.writeText(text).then(function(){say('コピーした。統括チャットに貼る。');});}});})();</script>
${ideaOpen.map(ideaRow).join('') || '<div class="row none">いま置いてある IDEA は無い。</div>'}${ideaDone.length ? `<details class="more"><summary>済んだ・見送った ${ideaDone.length} 件（30 日で消える）</summary>${ideaDone.map(ideaRow).join('')}</details>` : ''}`;
  const nos = ['turn', 'cases', ...(sections.length ? ['outputs'] : []), 'idea', 'roles', ...(delegated ? ['delegated'] : []), ...(lapses.length + lapsesDone.length ? ['stuck'] : []), 'about'];
  const num = (id) => String(nos.indexOf(id) + 1).padStart(2, '0');
  const body = [
    fold('turn', num('turn'), 'Action Required', (turnHtml || '<div class="row none">いま、人の返事を待っているものは無い。</div>') + p.staleGroup(stale), turns.length ? `${turns.length} 件` : '', turns.length > 0),
    fold('cases', num('cases'), 'Projects', builtStamp(o.now || new Date().toISOString()) + (rows.join('\n') || '<div class="row none">案件はまだ無い。<code>auto.mjs init &lt;名前&gt;</code> で始める。</div>') + `<details class="more"${o.usage?.token?.brake ? ' open' : ''}><summary>Token（今週の使用量と構え）${o.usage?.token?.brake ? '・自動ブレーキ中' : ''}</summary>${tokenSectionHtml(o.usage?.token)}</details>`, nProj ? `${nProj} プロジェクト` : ''),
    ...(sections.length ? [fold('outputs', num('outputs'), 'Outputs', sections.join('\n'))] : []),
    fold('idea', num('idea'), 'Idea', ideaHtml, ideaOpen.length ? `${ideaOpen.length} 件` : ''),
    fold('roles', num('roles'), 'Roles', roles),
    ...(delegated ? [fold('delegated', num('delegated'), 'Delegated', delegated, `${dl.items.length} 件`)] : []),
    ...(lapses.length + lapsesDone.length ? [fold('stuck', num('stuck'), 'System Issues', `<div class="meta">AI 側の異常（書き忘れ・渡し忘れ・CI の止まり）。AI が自分で見つけて直す。人の番ではないので Action Required の数に入れない。数えるのは未解決だけで、解決済みは下に畳む</div>\n${lapses.length ? lapseHtml : `<div class="row none">未解決の止まりは無い。</div>${lapseHtml}`}`, lapses.length ? `${lapses.length} 件` : '', lapses.length > 0)] : []),
    fold('about', num('about'), 'How It Works', `${md(lead)}${whereHtml(o, c, p)}<details class="more"><summary>Architecture（しくみと構成図）</summary>${o.figure ? `${o.figure}<div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'structure')) : p.link('図のデータ', 'structure.graph.json')}</div>` : ''}${o.sequence ? `<div class="sec-title">Sequence（いつ、何が更新されるか）</div><div class="procbox seq" tabindex="0" role="group" aria-label="更新の順。横に送れる"${o.seqHead ? ` data-head="${o.seqHead}"` : ''}>${o.sequence}</div><div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'sequence')) : p.link('図のデータ', 'sequence.graph.json')}</div>` : ''}${rest}</details>${o.operation || o.operationText || (o.duties || []).length ? `<details class="more"><summary>Operation（回し方: だれが・いつ・何を）</summary>${o.operation && !o.placed ? `${o.operation}<div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'operation')) : p.link('図のデータ', 'operation.graph.json')}</div>` : ''}${dutiesHtml(o.duties)}${beatsHtml(o.beats, o.now || new Date().toISOString())}${md(o.operationText || '')}</details>` : ''}${o.series || o.seriesText ? `<details class="more"><summary>Series（道具の関係と、ほかの PC への持っていき方）</summary>${o.series ? `${o.series}<div class="links">${c.diagram_tool ? p.link('図ツールで開く', String(c.diagram_tool).replaceAll('{theme}/', '').replaceAll('{name}', 'series')) : p.link('図のデータ', 'series.graph.json')}</div>` : ''}${md(o.seriesText || '')}</details>` : ''}
<div class="row">${p.form('', blank, true)}</div>`),
  ].join('\n');
  // 上の数字欄は ≡ で選ぶ（端末が覚える）。使用量は見るだけの数字で、札にはしない（2026-12-01 計画シート usage_meter_20261201）
  const lead2 = tilesHtml({ ar: turns.length, projects: (o.registry?.projects || []).length || (data.length ? 1 : 0), threads: (o.registry?.projects || []).reduce((a, x) => a + x.threads.length, 0), research: data.filter((d) => d.enabled !== false && d.state !== 'error').length, claude: o.usage?.claude || null, github: o.usage?.github || null, token: o.usage?.token || null }, o.now || new Date().toISOString());
  const toc = [['turn', 'Action Required', turns.length], ['cases', 'Projects', 0], ...(sections.length ? [['outputs', 'Outputs', 0]] : []), ['idea', 'Idea', 0], ['roles', 'Roles', 0], ...(delegated ? [['delegated', 'Delegated', 0]] : []), ...(lapses.length + lapsesDone.length ? [['stuck', 'System Issues', lapses.length]] : []), ['about', 'How It Works', 0]];
  const speakText = roomSummary({ ...o, data }).text.replace(/^#+ /gm, '').replace(/^- /gm, '').replace(/</g, '＜');
  // 読み上げは丸い ▶ だけにして、数字欄の ≡ の左に置く（2026-12-01 ユーザー）
  const speak = `<button type="button" class="speakbtn" data-speak title="読み上げ" aria-label="読み上げ">▶</button><script type="text/plain" id="speak-text">${speakText}</script>`;
  return p.page({ title: c.title || 'TAZUNA ダッシュボード', head: 'Overview', kicker: 'TAZUNA AUTO', lead: lead2.replace('<!--tools-->', speak), toc, nav: '', body });
}

// 案件のページ（上から読む順）: 0 推進計画 → 1 条件 → 2 人の番 → 2 計画の図 → 3 決まったこと（日時順）→ 4 計画シート → 5 進め方の図（畳む）→ 6 入口
// 00 Charter: 推進計画（目的・目標・ステップと推進項目の状態・AI が決めたこと・次の起床）。案件の始めに人が 1 回決め、範囲の内は AI が決めて進む
const CH_WORD = { done: '済み', now: 'AI 進行中', you: '人待ち', todo: 'まだ' };
export function charterHtml(d, now) {
  const ch = d.charter;
  if (!ch) return '<div class="row none">推進計画（brief.yaml の targets・steps・ai_decides）がまだ無い。案件を始める札で目的・目標・ステップを決めると、ここに出る。</div>';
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
    p.sec('turn', '02', 'Action Required', (turns.join('\n') || '<div class="row none">この案件で、人の返事を待っているものは無い。</div>') + p.staleGroup(fa.stale)),
    p.sec('plan', '03', 'Plan', d.graph ? `<div class="split"><div class="procbox" tabindex="0" role="group" aria-label="計画の工程。横に送れる">${line(d.graph)}</div><div class="aside"><div class="k">NOW</div><div class="nowq">${esc(d.now && d.now.length ? d.now.join('・') : '進行中の問いは無い')}</div><div class="tally"><div><span>✓ Done</span><span>${n.done || 0}</span></div><div><span>▶ Now</span><span>${n.now || 0}</span></div><div class="warn"><span>■ Action</span><span>${n.you || 0}</span></div><div><span>○ Next</span><span>${n.todo || 0}</span></div></div><div class="links">${open('plan')}</div></div></div>` : '<div class="row none">計画を読めなかった。</div>'),
    p.sec('decided', '04', 'Decisions', (d.keepGoing ? `<div class="sec-title">常駐説明者</div>${p.explainer(d, opt?.now)}` : '') + p.decided([...ap.decided.filter((a) => a.case === d.theme).map((a) => ({ date: a.decided_at.slice(0, 10) || a.since, what: `${a.ask} → ${a.chose}`, by: '人', undo: '' })), ...(d.decisions || [])].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1)).slice(0, 30)) || '<div class="row none">まだ無い。</div>'),
    p.sec('sheets', '05', 'Sheets', sheetBlock(sheets, opt?.sheetStates, p.link) || '<div class="row none">この案件の計画シートは無い。</div>'),
    p.sec('process', '06', 'Process', d.proc ? `<div class="cols">${who.map(([id, label]) => { const x = d.proc.nodes.find((y) => y.id === id) || {}; return `<div${x.props && x.props.state === 'now' ? ' class="on"' : ''}><div class="k">${label}</div><div class="t">${esc(x.sublabel || '')}</div></div>`; }).join('')}</div><details class="more"><summary>図を開く（Observer・Fast loop・Slow loop）</summary><div class="figbox">${svg(d.proc)}</div><div class="links">${open('process')}</div></details>` : ''),
    p.sec('files', '07', 'Files', `<div class="cols files">${rep ? `<a href="${esc(safeHref(rep))}"><div class="t">レポート</div><div class="k">読む</div></a>` : '<div><div class="t none">レポート</div><div class="k">まだ無い</div></div>'}<a href="${esc(p.fileHref(d.files.brief))}"><div class="t">条件ファイル</div><div class="k">目的・予算・任せる範囲</div></a><a href="${esc(p.fileHref(d.files.plan))}"><div class="t">計画ファイル</div><div class="k">問いと分岐</div></a><a href="${esc(p.fileHref(d.files.status))}"><div class="t">状態ファイル</div><div class="k">合否・決定・マージ</div></a></div>`),
    p.sec('token', '08', 'Token', stanceButtonsHtml(d.theme, opt?.usage?.token?.stances?.[d.theme] || { mode: 'careful', from: 'default' }) + '<div class="meta">構えは、全体のブレーキ > ここのボタン > brief.yaml の token_mode > 既定の順で効く。ボタンは数時間以内に反映される。</div>'),
  ].join('\n');
  const script = c.reply_script && /^[\w./-]+$/.test(String(c.reply_script)) ? `<script src="${esc(c.reply_script)}"></script>` : '';
  const toc = [['charter', 'Charter', 0], ['cond', 'Conditions', (d.grades && d.grades.proposals.length) || 0], ['turn', 'Action Required', turns.length], ['plan', 'Plan', 0], ['decided', 'Decisions', 0], ['sheets', 'Sheets', 0], ['process', 'Process', 0], ['files', 'Files', 0], ['token', 'Token', 0]];
  return p.page({ title: d.theme, head: d.theme, kicker: 'CASE', home: '../index.html', lead: `${d.goal ? `<p class="goal">${esc(d.goal)}</p>` : ''}${rep ? `<div class="links lead">${p.link('レポートを読む', rep)}</div><div class="rate" data-rate data-theme="${esc(d.theme)}"><span class="meta">読んだあとで:</span><button type="button" data-rating="good">分かった</button><button type="button" data-rating="unclear">分かりにくい</button></div>` : ''}`, toc, nav: `<a class="back" href="../index.html">← ${esc(c.title || 'TAZUNA ダッシュボード')}</a>`, body, tail: script });
}

// ---- スキルの見える化（ROLES）— 役 → 使うスキル → 決まり（節ごとに要点 1 行）と赤ペン ----
// 役は SKILL.md の frontmatter の role（1 つか [a, b]）と、room.json の role_skills { 役: [スキル名] } から決める
// 運用の役: 決まりの正本（スキルのフォルダからの相対）と、どこから読まれるか。ROLES に出す
export const OPS_ROLES = [
  { id: 'project-lead', label: 'project lead（プロジェクトの統括）', files: ['roles/project-lead.md', 'templates/ops/inbox.md'], what: '各プロジェクトの入口。受け取り箱を朝・夕に読み、担当へ渡す。札・answered・Action Required の報告・定期実行の名前を守る', where: 'プロジェクト指示（立ち上げの bootstrap が「最初に roles/project-lead.md を読む」と貼る）と CLAUDE.md の印 tazuna:auto の間' },
  { id: 'hub-duty', label: 'hub-duty（hub 当番）', files: ['templates/ops/hub-duty.md'], what: '毎時、人の答えを拾って担当の印を付け、押したボタンの札を確かめて決め、main が変わっていれば配信して秘書の台帳を書き直す', where: '定期実行「[Scheduled] P0 hub-duty」の中身（hub の ops/hub-duty.md を読む）' },
  { id: 'ops-check', label: 'ops-check（運用の点検）', files: ['templates/ops/ops-check.md', 'templates/ops/P0.md'], what: '毎朝、宣言（operations.json）と実際の定期実行の差を見て、止まった役を作り直す', where: '定期実行「[Scheduled] P0 ops-check」の中身と P0 のプロジェクト指示' },
  { id: 'secretary', label: 'secretary（秘書）', files: ['templates/secretary/duet.md', 'templates/secretary/copy.md'], what: '台帳を読んで人に知らせ、人が声か文字で選んだ札だけボタンを押す。台帳を Drive に作り直すのは別の定期実行', where: 'Claude duet のカスタム指示（duet.md を貼る）と、定期実行「[Scheduled] P0 secretary-copy」（copy.md）' },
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
export function loadSkills(root, map) {
  const skills = [];
  if (!root || !existsSync(root)) return skills;
  const extra = {}; for (const [r, names] of Object.entries(map || {})) for (const n of [].concat(names || [])) (extra[String(n)] ||= []).push(String(r));
  for (const name of readdirSync(root).sort()) {
    const f = join(root, name, 'SKILL.md'); if (!existsSync(f)) continue;
    const text = readFileSync(f, 'utf8'); const fm = frontOf(text);
    const roles = [...new Set([...[].concat(fm.role || []), ...(extra[name] || [])].map((r) => ROLE_IDS[String(r)]).filter(Boolean))];
    if (!roles.length) continue;
    skills.push({ name, roles, description: String(fm.description || ''), sections: skillSections(text), path: norm(join(root, name, 'SKILL.md')), text });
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
// 赤ペンのページ: 原文をブロックごとに出し、押したブロックにひとことを付けて送る（受け口が無ければコピー）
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
  const label = `skill-${sk.name}`;
  const art = blocks.map((b, i) => `<div class="blk ${b.k}" data-n="${i + 1}"><span class="n">#${i + 1}</span>${b.k === 'pre' ? `<pre>${esc(b.t)}</pre>` : `<span class="t">${esc(b.t).replace(/^[-*]\s+/, '・').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')}</span>`}</div>`).join('\n');
  const script = c.reply_script && /^[\w./-]+$/.test(String(c.reply_script)) ? `<script src="${esc(c.reply_script)}"></script>` : '';
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>赤ペン ${esc(sk.name)}</title><style>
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
</style></head><body><header><a href="../index.html">← ${esc(c.title || 'ダッシュボード')}</a><h1>赤ペン: ${esc(sk.name)}</h1></header><main>
<p class="lead">${esc(sk.description)}<br>直したい所を押して、ひとこと書く。いちばん下の「送信する」で AI に届き、AI が SKILL.md を直す PR を出す。</p>
<article id="doc" data-label="${esc(label)}">
${art}
</article></main>
<div class="bar"><textarea id="all" placeholder="全体への赤ペン（任意）"></textarea><button type="button" id="send">送信する（コピーも）</button><span class="cnt" id="cnt">指摘 0 件</span></div>
<script>
(function(){var doc=document.getElementById('doc'),KEY='redpen-'+doc.dataset.label;var notes={};try{notes=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}
function save(){try{localStorage.setItem(KEY,JSON.stringify(notes))}catch(e){}document.getElementById('cnt').textContent='指摘 '+Object.keys(notes).filter(function(k){return notes[k]}).length+' 件'}
function open(b){if(b.querySelector('.note'))return;var t=document.createElement('textarea');t.className='note';t.placeholder='#'+b.dataset.n+' へのひとこと';t.value=notes[b.dataset.n]||'';t.addEventListener('click',function(e){e.stopPropagation()});t.addEventListener('input',function(){notes[b.dataset.n]=t.value;b.classList.toggle('on',!!t.value.trim());save()});b.appendChild(t);t.focus()}
doc.querySelectorAll('.blk').forEach(function(b){if(notes[b.dataset.n]){b.classList.add('on');open(b)}b.addEventListener('click',function(){open(b)})});save();
function text(){var L=['【赤ペン回答】'+doc.dataset.label];var a=document.getElementById('all').value.trim();L.push('全体への赤ペン: '+(a||'(なし)'));L.push('## 指摘');Object.keys(notes).sort(function(x,y){return x-y}).forEach(function(n){var v=(notes[n]||'').trim();if(!v)return;var b=doc.querySelector('[data-n="'+n+'"]');var ex=(b.querySelector('.t,pre').textContent||'').replace(/\\s+/g,' ').slice(0,40);L.push('#'+n+' 「'+ex+'」 '+v.replace(/\\s*\\n\\s*/g,' '))});L.push('---');L.push('上の指摘を反映して SKILL.md を直す PR を出してください。');return L.join('\\n')}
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
export function auditInputs(dir, today) {
  const approvals = loadApprovals(dir);
  const data = roomData(dir, today, approvals);
  const threads = loadThreads(dir);
  const registry = withCases(loadRegistry(dir), data, threads.list);
  const patrol = loadPatrol(dir); const ops = loadOps(dir);
  return { oldFiles: oldFilesOf(dir), approvals, data, threads, registry, live: loadLive(dir, threads), patrol, merged: mergedOf(data, [...loadMerged(dir), ...mergedFromGit(dir)]), ops, duties: opsStatus(ops, { dir, patrol, threads, registry }), mail: openMailOf(dir, registry), seen: seenOf(dir, registry), beats: beatsOf(dir) };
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
// room と secretary で同じ入力（数え方をそろえる）
export function roomInputs(dir, today, mergedFile, now) {
  const approvals = loadApprovals(dir);
  const data = roomData(dir, today, approvals);
  const ths = loadThreads(dir);
  const registry = withCases(loadRegistry(dir), data, ths.list);
  const merged = mergedOf(data, [...loadMerged(dir, mergedFile), ...mergedFromGit(dir)]);
  const patrol = loadPatrol(dir); const answered = answeredOf(patrol, ths.list);
  for (const [id, day] of Object.entries(answeredFromGit(dir, approvals.waiting))) if (!answered.cards[id]) answered.cards[id] = day;
  for (const [k, at] of Object.entries(sheetRepliesFromGit(dir))) if (!answered.sheets[k] || at > answered.sheets[k]) answered.sheets[k] = at;
  const live = loadLive(dir, ths);
  const sheetStatesMap = sheetStates(dir, answered);
  const reverts = revertsFromGit(dir, registry, '30 days ago');
  let claudeMd; try { claudeMd = readFileSync(join(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'CLAUDE.md'), 'utf8'); } catch { claudeMd = undefined; }
  const delegation = loadDelegation(dir, claudeMd); delegation.used = delegationUse(dir, delegation.items);
  const opsDecl = loadOps(dir); const duties = opsStatus(opsDecl, { dir, patrol, threads: ths, registry, now: nowFor(now, today) });
  const beats = beatsOf(dir);
  const lapses = audit({ oldFiles: oldFilesOf(dir), now: nowFor(now, today), patrol, approvals, threads: ths, registry, data, live, merged, duties, beats });
  // 説明の記録（tazuna-explain の build --log / collect が書く）。無ければ空
  let explain = { packs: [], ratings: [] }; try { if (existsSync(join(dir, 'explain.json'))) explain = JSON.parse(readFileSync(join(dir, 'explain.json'), 'utf8')); } catch { /* 読めなければ空のまま */ }
  return { today, now: nowFor(now, today), approvals, data, threads: ths, registry, merged, answered, live, lapses, sheetStates: sheetStatesMap, reverts, delegation, explain, duties, beats };
}
// 使用量メーター（上の数字欄）: GitHub は usage ブランチ、Claude はコミットと定期実行の宣言と手入力から（usage.mjs）。読めなくても作るのは止めない
function roomUsage(dir, cfg, now) {
  const c = usageConfig(cfg); const at = now || new Date().toISOString();
  let duties = []; try { duties = JSON.parse(readFileSync(join(dir, 'operations.json'), 'utf8')).duties || []; } catch { /* 宣言なし */ }
  let github = null; let claude = null;
  try { github = loadGithub(dir, c); } catch { /* 無い */ }
  try { claude = loadClaude(dir, dir, { now: at, c, duties, places: sheetPlaces(dir) }); } catch { /* git なし */ }
  // トークン: セッションごとの実測（usage ブランチの claude.json）の今週の内訳と、今の構え
  let token = null;
  try {
    const rows = loadClaudeRows(dir, c, false);
    const weekPct = claude && claude.last && Date.parse(claude.last.at) >= weekStart(Date.parse(at), c) ? claude.last.pct : null;
    const tb = tokenBreakdown(rows, c, at, weekPct);
    const brake = readJsonFile(join(dir, 'token_mode.json'));
    token = { ...tb, brake: !!(brake && brake.on !== false), stance: STANCES[tokenStanceOf(dir, '', c).mode].name, stances: {} };
    for (const t of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'brief.yaml'))).map((d) => d.name) : []) token.stances[t] = tokenStanceOf(dir, t, c);
  } catch { /* 無い */ }
  return { github, claude, token };
}
function buildRoom(dir, out, configPath, today, mergedFile, now) {
  const cfgFile = configPath || join(dir, 'room.json');
  const cfg = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, 'utf8')) : {};
  const read = (name) => (existsSync(join(ROOM, name)) ? readFileSync(join(ROOM, name)) : null);
  const seq = read('sequence.json'); // 構成図の下に出すシーケンス図（いつ、何が更新されるか）
  const ser = read('series.json'); // シリーズの道具の関係と、ほかの PC への持っていき方
  const ops = read('operation.json'); // 回し方（hub 当番・各統括・秘書。だれが・いつ・何を）
  const fig = read('structure.json'); // 構成図も図のデータから図エンジンで絵にして埋める（画像ファイルは持たない）
  const engine = findEngine(cfg.engine ? resolve(dirname(cfgFile), String(cfg.engine)) : null);
  const svg = (g) => graphSvg(g, engine);
  const line = (g) => graphSvg(g, engine, PLAN_ARGS);
  const { approvals, data, threads: ths, registry, merged, answered, live, lapses, sheetStates: shs, reverts, delegation, explain, duties, beats } = roomInputs(dir, today, mergedFile, now);
  // 配置（setup.json があるとき）: Operation 図の箱に「どこで・置き場所・最後に書いた人と時刻」を書き込み、How It Works の先頭に出す
  const setup = loadSetup(dir);
  const placed = setup.exists && setup.places.length ? placeStatus(setup.places, { dir, patrol: loadPatrol(dir), threads: ths, now: now || new Date().toISOString(), server: setup.server }) : null;
  // スキルを読む場所: 既定はリポジトリの .claude/skills（設定なしでも、配った先の ROLES にスキルが出る）。false で出さない
  const skillsRoot = cfg.skills_root === false ? null : String(cfg.skills_root || '.claude/skills');
  const skills = loadSkills(skillsRoot ? resolve(skillsRoot) : null, cfg.role_skills);
  markPackaged(skills, cfg.package_manifest ? resolve(String(cfg.package_manifest)) : null, skillsRoot);
  const base = { usage: roomUsage(dir, cfg, now), duties, beats, mail: mailBoard(dir, now), ideas: loadIdeas(dir), explain, delegation, reverts, sheetStates: shs, skills, skillPages: skills.length > 0, today, svg, line, approvals, registry, merged, answered, data, threads: ths, live, lapses, template: read('room.html')?.toString('utf8'), concept: read('concept.md')?.toString('utf8') || '', series: ser ? svg(JSON.parse(ser.toString('utf8'))) : '', seriesText: read('series.md')?.toString('utf8') || '', operation: ops ? svg(placeGraph(JSON.parse(ops.toString('utf8')), placed || [])) : '', placed, operationText: read('operation.md')?.toString('utf8') || '', figure: fig ? svg(JSON.parse(fig.toString('utf8'))) : '', sequence: seq ? graphSvg(JSON.parse(seq.toString('utf8')), engine, ['--font', '22']) : '', seqHead: seq ? headBand(JSON.parse(seq.toString('utf8'))) : 0 };
  const html = renderRoom(data, cfg, { ...base, rel: (p) => norm(relative(dirname(out), p)) });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  const sum = roomSummary(base); writeFileSync(join(dirname(out), 'summary.md'), sum.text); writeFileSync(join(dirname(out), 'summary.json'), `${JSON.stringify(sum.snapshot, null, 1)}\n`);
  if (fig) writeFileSync(join(dirname(out), 'structure.graph.json'), fig);
  if (ser) writeFileSync(join(dirname(out), 'series.graph.json'), ser);
  if (seq) writeFileSync(join(dirname(out), 'sequence.graph.json'), seq);
  if (ops) writeFileSync(join(dirname(out), 'operation.graph.json'), `${JSON.stringify(placeGraph(JSON.parse(ops.toString('utf8')), placed || []), null, 1)}\n`);
  if (skills.length) { const sd = join(dirname(out), 'skills'); mkdirSync(sd, { recursive: true }); for (const sk of skills) writeFileSync(join(sd, `${sk.name}.html`), renderSkillRedpen(sk, cfg)); }
  // IDEA の絵と図（idea.png・idea.json）を写す。ダッシュボードの Idea から開く
  if (existsSync(join(dir, 'ideas'))) for (const x of base.ideas) for (const f of ['idea.png', 'idea.json']) { const src = join(dir, 'ideas', x.name, f); if (existsSync(src)) { mkdirSync(join(dirname(out), 'ideas', x.name), { recursive: true }); cpSync(src, join(dirname(out), 'ideas', x.name, f)); } }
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
export function mailCloseCheck(oldText, newText) {
  const norm = (t) => String(t).replace(/\r\n/g, '\n');
  const o = norm(oldText); const n = norm(newText);
  const st = (t) => (t.match(/^---\n[\s\S]*?^status:[ \t]*(\S+)[ \t]*$/m) || [])[1];
  const os = st(o); const ns = st(n);
  if (!['open', 'read'].includes(os)) return `元の status が open／read でない（${os || '無い'}）`;
  // 受け取り箱の読んだ印（2026-11-30 lead_mail_20261130）: open → read（知らせは done）と read_at の 1 行だけ。返事は要らない
  const ra = (/^read_at:[ \t]*(\S+)[ \t]*$/m.exec(n) || [])[1];
  const marked = os === 'open' && ra && !/^read_at:/m.test(o) ? o.replace(/^(status:[ \t]*)open[ \t]*$/m, `$1${ns}\nread_at: ${ra}`) : '';
  if (marked && (ns === 'read' || (ns === 'done' && /^kind:[ \t]*notice[ \t]*$/m.test(o))) && n.replace(/\s+$/, '') === marked.replace(/\s+$/, '')) return '';
  if (!['done', 'declined'].includes(ns)) return `新しい status が done／declined でない（${ns || '無い'}）`;
  const re = new RegExp(`^(status:[ \\t]*)${os}[ \\t]*$`, 'm');
  const base = (marked && n.includes(`read_at: ${ra}`) ? marked : o).replace(re, `$1${ns}`).replace(/\s+$/, '');
  if (!n.startsWith(base)) return '本文か front matter の status 以外が変わっている（末尾への追記だけにする）';
  if (!n.slice(base.length).trim()) return '返事が無い（末尾に 1 行以上足す。返事の本体は送り主の箱へ新しいファイルで）';
  return '';
}

// ---- トークンの構え（2026-12-04 計画シート token_budget_20261204）----
// セッションの実測は毎日 1 回、Haiku の定期実行が list_events で読み、token-add で usage ブランチの claude.json に足す。
// ここは「どのセッションが誰か」の一覧・案件ごとの構えの決め方・自動ブレーキ・ボタンの反映。
const readJsonFile = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// 集めるセッション: registry のスレッドの session・プロジェクトの番人（wake.session）・スレッドのステータスの session。同じ session は 1 件
export function tokenSessions(dir) {
  const reg = loadRegistry(dir); const th = loadThreads(dir); const out = []; const seen = new Set();
  const add = (x) => { if (x.session && !seen.has(x.session)) { seen.add(x.session); out.push(x); } };
  for (const p of reg.projects) {
    if (p.wake?.session) add({ session: p.wake.session, label: `${p.code || p.id} 番人`, project: p.code || p.id, case: '', kind: 'watcher' });
    for (const t of p.threads) {
      const st = th.list.find((x) => statusOfThread(x, t));
      add({ session: t.session || st?.session || '', label: t.label || t.role, project: p.code || p.id, case: (t.cases || [])[0] || '', thread: t.code || '', kind: isScheduled(t, st) ? 'duty' : 'thread' });
    }
  }
  for (const st of th.list) add({ session: st.session || '', label: st.role, project: '', case: '', thread: st.id, kind: isScheduled(null, st) ? 'duty' : 'thread' });
  return out;
}
// 案件（brief.yaml のある場所）か、registry のスレッドの code か。構えの材料を集める
export function tokenStanceOf(dir, code, c) {
  const name = String(code || ''); const brake = readJsonFile(join(dir, 'token_mode.json'));
  const modes = (readJsonFile(join(dir, 'token_modes.json')) || {}).modes || {};
  const reg = loadRegistry(dir); const thread = reg.projects.flatMap((p) => p.threads).find((t) => t.code && t.code.toLowerCase() === name.toLowerCase());
  const keys = [name, ...(thread ? (thread.cases || []) : [])];
  let button = null; for (const k of keys) if (modes[k]?.mode) { button = modes[k].mode; break; }
  let brief = null; for (const k of keys) { const f = join(dir, k, 'brief.yaml'); if (/^[\w.-]+$/.test(k) && existsSync(f)) { try { brief = parseBrief(readFileSync(f, 'utf8')).token_mode || null; } catch { /* 読めない */ } if (brief) break; } }
  return effectiveStance({ brake: brake && brake.on !== false ? brake : null, button, brief, rules: thread?.rules?.token_mode || null }, c);
}
// 自動ブレーキ 1 回: 見込みが上限以上ならオン。オンになった・解けたときだけファイルを書き、知らせる 1 行を返す（変わらなければ null）
export function tokenBrakeStep(dir, estimate, c, now) {
  const f = join(dir, 'token_mode.json'); const was = existsSync(f); const b = tokenBrake(estimate, c);
  if (b.on && !was) { writeFileSync(f, `${JSON.stringify({ mode: 'save', on: true, at: now, projected: b.projected, threshold: b.threshold, reason: `週の見込み ${b.projected}% が ${b.threshold}% 以上` }, null, 2)}\n`); return { ...b, line: `トークンの自動ブレーキをかけた: 週の見込み ${b.projected}%（上限 ${b.threshold}%）。全案件を「つかうな」にした。解除は見込みが下がったとき自動` }; }
  if (!b.on && was) { rmSync(f); return { ...b, line: `トークンの自動ブレーキを解いた: 週の見込み ${b.projected ?? '不明'}%（上限 ${b.threshold}%）。案件ごとの構えに戻った` }; }
  return { ...b, line: null };
}
// ボタンの記録（target・mode）を token_modes.json に反映。同じ対象は新しい時刻のものが勝ち、今の記録より古い・同じ時刻は読み飛ばす。known = 受け付ける対象
export function applyTokenModes(dir, records, known) {
  const f = join(dir, 'token_modes.json'); const cur = readJsonFile(f) || {}; const modes = { ...(cur.modes || {}) }; const done = []; const skipped = [];
  for (const r of records.slice().sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    const x = parseTokenMode(r.text);
    if (!x || !r.at) { skipped.push(`${r.path}: 形が違う`); continue; }
    if (!known(x.target)) { skipped.push(`${r.path}: ${x.target} は案件でもスレッドでもない`); continue; }
    if (modes[x.target]?.at && String(modes[x.target].at) >= String(r.at)) continue;
    modes[x.target] = { mode: x.mode, at: r.at }; done.push(`${x.target}=${x.mode}`);
  }
  if (done.length) writeFileSync(f, `${JSON.stringify({ note: 'ダッシュボードの案件ページのボタンで選んだ構え（auto.mjs token-mode-apply が書く）。対象は案件の名前かスレッドの code', modes }, null, 2)}\n`);
  return { done, skipped };
}
export function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const flags = new Set(['--dir', '--today', '--out', '--config', '--request', '--merged', '--now', '--records', '--path', '--to', '--prev', '--snap', '--answer', '--reset', '--host', '--port', '--replies-dir', '--ref', '--prefix', '--fallback', '--verify-url', '--reply']);
  const rest = argv.filter((a, i) => !flags.has(a) && !flags.has(argv[i - 1]));
  const [cmd, theme, ...files] = rest;
  const dir = opt('--dir') || DEFAULT_DIR;
  const today = opt('--today') || new Date().toISOString().slice(0, 10);
  if (cmd === 'room') {
    try {
      const out = opt('--out') || join(dir, 'room.html');
      // 浅い clone ではマージ済みの PR を git の履歴から拾えず、答え済みの札が畳まれない（2026-11-28 に 11 件残った）。履歴を足してから作る
      let shallow = false; // git でないフォルダは黙って通す
      try { shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true'; } catch { /* git が無い */ }
      if (shallow) { try { execFileSync('git', ['fetch', '-q', '--unshallow', 'origin'], { cwd: dir, stdio: 'ignore', timeout: 120000 }); console.error('浅い clone だったので履歴を取った（マージ済みの PR を拾うため）'); } catch { console.error('⚠ 浅い clone のまま（履歴を取れなかった）。マージ済みの PR の札が残ることがある'); } }
      const n = buildRoom(dir, out, opt('--config'), today, opt('--merged'), opt('--now'));
      console.log(`✓ ${out} を書きました（${Math.round(n / 1024)} KB）。ブラウザで開いてください`);
      return 0;
    } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'wake') { // 止まらずに進む案件の次の起床。--record で今を status.json の wakes に足す。0 = 予約する／1 = 予約しない
    if (!theme) { console.error('使い方: auto.mjs wake <テーマ> [--record] [--now ISO]'); return 2; }
    const { brief, plan, status } = load(dir, theme);
    const r = lint(brief, plan, status, today);
    const now = opt('--now') || new Date().toISOString();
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
      open.forEach((x) => console.log(`■ ${x.path}${recordCard(x.path) ? `（札 ${recordCard(x.path)}）` : ''}`));
      return r.errors.length ? 1 : 0;
    } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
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
    const ideasAdded = importIdeas(dir, found.map((x) => x.path), (p) => (opt('--replies-dir') || localMode ? readFileSync(join(opt('--replies-dir') || join(dir, LOCAL, 'replies'), p), 'utf8') : execFileSync('git', ['show', `${ref}:${p}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })));
    const inp = auditInputs(dir, today); const now = nowFor(opt('--now'), today);
    const r = dutyRun(inp.patrol, found, { now, approvals: inp.approvals, registry: inp.registry, fallback: opt('--fallback') });
    if (r.ran) writeFileSync(join(dir, 'patrol.json'), patrolJson(r.patrol));
    const lapses = openLapses(audit({ ...inp, patrol: r.patrol, now }));
    const ring = ringOf(r.handed, inp.registry);
    const mr = mailRing(inp.mail, r.patrol, inp.registry, now); // 鳴らし忘れの保険（1 時間読まれない依頼の宛先を鳴らし直す）
    if (mr.files.length) { r.patrol = { ...r.patrol, mail: { rung: { ...(r.patrol.mail?.rung || {}), ...Object.fromEntries(mr.files.map((f) => [f, now])) } } }; r.ran = true; writeFileSync(join(dir, 'patrol.json'), patrolJson(r.patrol)); }
    for (const x of mr.ring) if (!ring.some((y) => y.project === x.project)) ring.push(x);
    console.log(JSON.stringify({ ran: r.ran, ideas_added: ideasAdded, mail_rung: mr.files, ref_ok: refOk, patrol_changed: r.ran, added: r.added, handed: r.handed, ring, lapses: lapses.length, lapse_kinds: [...new Set(lapses.map((x) => x.kind))] }));
    return 0;
  }
  if (cmd === 'ops') { // 運用の宣言の点検: 役ごとの最終実行と止まり。止まりがあれば 1
    const ops = loadOps(dir); if (!ops.exists) { console.log(`operations.json が無い（${dir}）。auto.mjs bootstrap --dir ${dir} --init でひな形を置く`); return 1; }
    const st = opsStatus(ops, { dir, patrol: loadPatrol(dir), threads: loadThreads(dir), registry: loadRegistry(dir), now: nowFor(opt('--now'), today) });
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
    if (argv.includes('--defaults')) { cur.answers = withDefaults(flow, cur.answers); changed = true; }
    const finish = () => { // 書き出す → 確かめる（--preview は書かずに変わるものだけ）
      const dry = argv.includes('--preview');
      const { places, changes } = writeSetup(dir, flow, cur, { prev, dry });
      if (dry) { process.stdout.write(`\n## 変わるもの（--preview・まだ書いていない）\n${changes.length ? changes.map((c) => `・${c.file}　${c.what}`).join('\n') : '・なし'}\n`); return null; }
      let ops = null;
      if (cur.answers.use === 'auto') { // 運用の宣言のひな形を置く（あれば触らない）。貼る文は bootstrap が出す
        const tpl = join(SKILL_DIR, 'templates'); mkdirSync(join(dir, 'ops'), { recursive: true });
        if (!existsSync(join(dir, 'operations.json'))) writeFileSync(join(dir, 'operations.json'), readFileSync(join(tpl, 'operations.json')));
        syncHubTemplates(dir).forEach((x) => console.log(x));
        ops = loadOps(dir);
      }
      const st = placeStatus(places, { dir, patrol: loadPatrol(dir), threads: loadThreads(dir), server: cur.server });
      process.stdout.write(`\n## 変えたもの\n${changes.length ? changes.map((c) => `・${c.file}　${c.what}`).join('\n') : '・なし'}\n\n${todoText(cur.answers, cur.server, dir, ops, cronText)}\n## 8 確かめる（いまの配置）\n${placeText(st)}`);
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
    if (argv.includes('--check')) {
      const st = placeStatus(cur.places, { dir, patrol: loadPatrol(dir), threads: loadThreads(dir), server: cur.server });
      if (argv.includes('--json')) console.log(JSON.stringify(st, null, 1)); else process.stdout.write(cur.exists ? placeText(st) : `setup.json が無い。auto.mjs setup --dir ${dir} で立ち上げる\n`);
      return !cur.exists || st.some((x) => x.lapse) ? 1 : 0;
    }
    if (argv.includes('--json')) { console.log(JSON.stringify({ answers: cur.answers, next: nextState(flow, cur.answers), states: activeStates(flow, cur.answers).map((x) => x.id) }, null, 1)); return 0; }
    process.stdout.write(setupText(flow, cur, env, dir, det.notes));
    if ((changed || argv.includes('--write') || argv.includes('--preview')) && !nextState(flow, cur.answers)) finish();
    else if (changed && !argv.includes('--preview')) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'setup.json'), `${JSON.stringify({ answers: cur.answers, server: cur.server, places: cur.places }, null, 2)}\n`); }
    return 0;
  }
  if (cmd === 'serve') { // 手元のサーバー: /room/（ダッシュボード・1 分ごとに作り直す）・/sheets/（server.sheets）・POST /api/reply（.local/replies/ へ）
    const cur = loadSetup(dir); const host = opt('--host') || cur.server.host; const port = Number(opt('--port') || cur.server.port);
    const srv = serve({ dir, host, port, server: { host, port }, build: (o) => buildRoom(dir, o, opt('--config'), new Date().toISOString().slice(0, 10)), onApproval: (text, path) => applyApproval(dir, `---\nlocal: 1\n---\n\n${text}\n`, path, '', new Date().toISOString(), true) });
    srv.on('listening', () => console.log(`✓ http://${host === '0.0.0.0' ? (cur.server.name || '<この PC の名前>') : host}:${port}/room/ を開く（止めるのは Ctrl+C）。入れる PC: この PC${(cur.server.allow || []).length ? `・${cur.server.allow.join('・')}` : 'だけ'}`));
    srv.on('error', (e) => { console.error(`立てられなかった: ${e.message}`); process.exit(1); });
    return null;
  }
  if (cmd === 'bootstrap') { // 立ち上げ: 作るプロジェクトと貼る文を出す。--init で operations.json と ops/ のひな形を置く（あれば触らない）
    const f = join(dir, 'operations.json');
    if (argv.includes('--init')) {
      const tpl = join(SKILL_DIR, 'templates'); mkdirSync(join(dir, 'ops'), { recursive: true });
      if (!existsSync(f)) { writeFileSync(f, readFileSync(join(tpl, 'operations.json'))); console.log(`✓ ${f} を置いた（ひな形）`); } else console.log(`・${f} はそのまま`);
      syncHubTemplates(dir).forEach((x) => console.log(x));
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
    console.log(JSON.stringify(tokenSessions(dir), null, 1)); return 0;
  }
  if (cmd === 'token-add') { // token-add <rows.json>: 実測の行を usage ブランチの claude.json へ足して push（github.json と同じ置き場。35 日分を残す）
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {}); const add = readJsonFile(String(theme || ''));
    const rows = Array.isArray(add) ? add : add?.rows;
    if (!Array.isArray(rows)) { console.error('使い方: node auto.mjs token-add <rows.json>（[{ at, session, label, project, case, thread, kind, cost, by_model, context }]）'); return 2; }
    const now = opt('--now') || new Date().toISOString();
    const git = (args, input) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    try { git(['fetch', '-q', 'origin', `+refs/heads/${c.branch}:refs/remotes/origin/${c.branch}`]); } catch { /* 枝がまだ無い */ }
    const merged = mergeRows(loadClaudeRows(dir, c, false), rows, c, now);
    const body = `${JSON.stringify({ updated_at: now, rows: merged })}\n`;
    if (argv.includes('--dry-run')) { console.log(`rows ${merged.length}（書かない）`); return 0; }
    try {
      const blob = git(['hash-object', '-w', '--stdin'], body).trim();
      let parent = ''; try { parent = git(['rev-parse', '-q', '--verify', `refs/remotes/origin/${c.branch}`]).trim(); } catch { /* 初回 */ }
      // github.json も同じ枝にあるので残す（ツリーに足す）
      let other = ''; try { other = git(['ls-tree', `origin/${c.branch}`]); } catch { /* 無い */ }
      const entries = other.split('\n').filter((l) => l && !l.endsWith(`\t${c.claude_file}`)).map((l) => `${l}\n`).join('') + `100644 blob ${blob}\t${c.claude_file}\n`;
      const tree2 = git(['mktree'], entries).trim();
      const commit = execFileSync('git', ['commit-tree', tree2, ...(parent ? ['-p', parent] : []), '-m', `usage: claude ${now}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git(['push', '-q', 'origin', `${commit}:refs/heads/${c.branch}`]);
    } catch (e) { console.error(`置けなかった: ${String(e.stderr || e.message).slice(0, 200)}`); return 1; }
    console.log(`✓ ${c.branch}:${c.claude_file} に ${rows.length} 行を足した（全部で ${merged.length} 行）`); return 0;
  }
  if (cmd === 'token-mode') { // token-mode <案件の名前かスレッドの code>: 今の構えとその決まりを出す（スレッドは起動のときに読んで従う）
    if (!theme) { console.error('使い方: node auto.mjs token-mode <案件の名前かスレッドの code> [--dir tazuna/hub]'); return 2; }
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {});
    const st = tokenStanceOf(dir, theme, c); console.log(`${theme}\n${stanceText(st).trimEnd()}`);
    if (st.mode === 'save') console.log(`- 文脈が ${Math.round(c.fat_tokens / 10000)} 万トークンを超えたら、要点をステータスに書いて新しいスレッドへ移る（統括に頼む）`);
    return 0;
  }
  if (cmd === 'token-brake') { // 自動ブレーキ: 見込みが brake_pct 以上なら全案件を「つかうな」に。変わったときだけ知らせる 1 行を出す（--now・--projected で試せる）
    const c = usageConfig(readJsonFile(join(dir, 'room.json')) || {}); const now = opt('--now') || new Date().toISOString();
    let est = null;
    if (opt('--projected') !== null) est = { projected: Number(opt('--projected')) };
    else { try { let duties = []; try { duties = JSON.parse(readFileSync(join(dir, 'operations.json'), 'utf8')).duties || []; } catch { /* 宣言なし */ } est = loadClaude(dir, dir, { now, c, duties, places: sheetPlaces(dir) }); } catch { /* git なし */ } }
    const r = tokenBrakeStep(dir, est, c, now);
    if (r.line) console.log(r.line); else console.error(`変わらない（見込み ${r.projected ?? '不明'}%・上限 ${r.threshold}%・ブレーキ ${r.on ? 'オン' : 'オフ'}）`);
    return 0;
  }
  if (cmd === 'token-mode-apply') { // ボタンの記録（受け口の枝 token_mode/*.md の target・mode）を token_modes.json へ反映。変わったら 1 行ずつ出す
    const ref = opt('--ref') || 'origin/review-replies'; const rdir = opt('--replies-dir'); const sub = `${sheetPlaces(dir).replies}token_mode/`;
    let recs = [];
    try {
      if (rdir) recs = (existsSync(join(rdir, 'token_mode')) ? readdirSync(join(rdir, 'token_mode')) : []).map((n) => ({ path: n, at: recordAt(n), text: readFileSync(join(rdir, 'token_mode', n), 'utf8') }));
      else {
        const run = (a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
        recs = run(['ls-tree', '-r', '--full-tree', '--name-only', ref, '--', sub]).split('\n').filter(Boolean).slice(-50).map((n) => ({ path: n, at: recordAt(n), text: run(['show', `${ref}:${n}`]) }));
      }
    } catch (e) { console.error(`受け口を読めなかった（${ref}）: ${String(e.message).split('\n')[0]}`); return 1; }
    const reg = loadRegistry(dir); const codes = new Set(reg.projects.flatMap((p) => p.threads.map((t) => String(t.code || '').toLowerCase()).filter(Boolean)));
    const r = applyTokenModes(dir, recs, (t) => codes.has(t.toLowerCase()) || (/^[\w.-]+$/.test(t) && existsSync(join(dir, t, 'brief.yaml'))));
    r.skipped.forEach((x) => console.error(`・読み飛ばし ${x}`));
    r.done.forEach((x) => console.log(`構えを変えた: ${x}`));
    if (!r.done.length) console.error('変わった構えは無い');
    return 0;
  }
  if (cmd === 'watch') { // 番人の見張り（runWatch）。終わるまで待つので null を返す
    if (!/^[A-Za-z]\d+$/.test(String(theme || ''))) { console.error('使い方: node auto.mjs watch <P1 など> [--dir tazuna/hub] [--source git|dir] [--every 30] [--max 3300]'); return 2; }
    runWatch(String(theme).toUpperCase(), dir, { source: opt('--source'), every: opt('--every'), max: opt('--max'), branch: opt('--branch') }).then((c) => process.exit(c));
    return null;
  }
  if (cmd === 'inbox') { // 統括の宿題: inbox <P1 など>。何も書き換えない。宿題があれば 1・無ければ 0
    if (!/^[A-Za-z]\d+(-[A-Za-z]?\d+)?$/.test(String(theme || ''))) { console.error('使い方: node auto.mjs inbox <P1 など> [--dir tazuna/hub]'); return 2; }
    const inp = auditInputs(dir, today); const P = String(theme).toUpperCase().split('-')[0];
    const marked = argv.includes('--mark') ? markMailRead(dir, P, opt('--now') || new Date().toISOString()) : null; // 受け取り箱: 読んだ印と起きた記録
    const b = inboxOf(P, { ...inp, today, now: nowFor(opt('--now'), today), mail: loadMail(dir, P), ideas: loadIdeas(dir) });
    if (marked) b.marked = marked;
    { const su = loadSetup(dir); if (su.answers.receiver === 'server' && ['local', 'workstation'].includes(su.answers.dashboard)) b.local = `${dir}/${LOCAL}/replies/`; }
    if (argv.includes('--json')) console.log(JSON.stringify(b, null, 1)); else process.stdout.write(inboxText(b));
    return b.answers.length + b.mail.length + b.ideas.length ? 1 : 0;
  }
  if (cmd === 'audit') { // 止まり（AI 側）を出す。何も書き換えない。終わりのコードはいつも 0
    try {
      const inp = auditInputs(dir, today);
      const items = audit({ ...inp, now: nowFor(opt('--now'), today) });
      if (argv.includes('--json')) console.log(JSON.stringify(items, null, 1));
      else process.stdout.write(auditText(items));
    } catch (e) { console.error(`誤り: ${e.message}`); }
    return 0;
  }
  if (cmd === 'nudge') { // 書き忘れの催促: 止まり（AI 側）のうちスレッドの分を、プロジェクトごとに mail/<P>/<日付>_hub_nudge.md へ 1 件にまとめて置く（日本時間 7 時以降・1 日 1 回。2026-11-29 計画シート secretary_delay_20261129）
    try {
      const now = nowFor(opt('--now'), today);
      const n = nudgeFiles(dir, audit({ ...auditInputs(dir, today), now }), now);
      n.forEach((f) => console.log(`✓ ${f}`)); if (!n.length) console.log('催促は無い（7 時前・今日は置き済み・書き忘れ無しのどれか）');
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
      const r = secretaryText(inp, rd(opt('--prev')), existsSync(rf) ? readFileSync(rf, 'utf8') : '');
      if (opt('--out')) writeFileSync(opt('--out'), r.text); else process.stdout.write(r.text);
      if (opt('--snap')) writeFileSync(opt('--snap'), `${JSON.stringify(r.snapshot, null, 1)}\n`);
      return 0;
    } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'summary-diff') { // 前回と今回の summary.json の差を 1 行ずつ出す（無ければ何も出さない）
    try { const rd = (f) => (f && existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null); for (const l of summaryDiff(rd(theme), rd(files[0]))) console.log(l); return 0; } catch (e) { console.error(`誤り: ${e.message}`); return 1; }
  }
  if (cmd === 'decide') { // 見回りが使う。受け口のブランチの押した記録のうち、札がまだ waiting のものを確かめて decided にする（JSON 1 行）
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
  if (cmd === 'approve') { // 1 件だけ確かめる（CI・やり直し用）。人が押した記録を確かめ、札を「決まった」にして、結果を JSON 1 行で出す
    const o = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : ''; };
    const r = applyApproval(dir, existsSync(o('--reply')) ? readFileSync(o('--reply'), 'utf8') : '', o('--path'), process.env.APPROVAL_SIGN_KEY || '', o('--now') || new Date().toISOString());
    console.log(JSON.stringify(r));
    return r.ok ? 0 : 1;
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
  if (cmd === 'mail-close') { // mail を済みにするだけの PR か（自動マージの前の検査・権限移譲 merge-mail-close）: --ref（既定 origin/main）からの差分が <dir>/mail/*/*.md の変更だけで、どれも mailCloseCheck を通ること
    const ref = opt('--ref') || 'origin/main';
    const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    const top = git(['rev-parse', '--show-toplevel']).trim();
    const mailDir = relative(top, resolve(dir, 'mail')).split('\\').join('/');
    const lines = git(['-C', top, 'diff', '--name-status', `${ref}...HEAD`]).split('\n').filter(Boolean);
    const bad = [];
    if (!lines.length) bad.push(`${ref} からの差分が無い`);
    for (const l of lines) {
      const [k, f] = l.split('\t');
      const esc = mailDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`^${esc}/[^/]+/_seen\\.json$`).test(f) && 'AM'.includes(k)) { try { if (Number.isFinite(ms(JSON.parse(readFileSync(join(top, f), 'utf8')).seen))) { console.log(`✓ ${f}（起きた記録）`); continue; } } catch { /* 下で誤り */ } bad.push(`${f}: 起きた記録の形でない`); continue; }
      if (k === 'A' && new RegExp(`^${esc}/[^/]+/[^/]+\\.md$`).test(f)) { const x = readFileSync(join(top, f), 'utf8'); if (/^kind:[ \t]*reply[ \t]*$/m.test(x) && /^reply_to:[ \t]*\S+/m.test(x) && /^status:[ \t]*open[ \t]*$/m.test(x)) { console.log(`✓ ${f}（返事）`); continue; } bad.push(`${f}: 足してよいのは返事（kind: reply・reply_to・status: open）だけ`); continue; }
      if (k !== 'M' || !new RegExp(`^${mailDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^/]+/[^/]+\\.md$`).test(f)) { bad.push(`${f}: mail の変更（M）ではない（${k}）`); continue; }
      const e = mailCloseCheck(git(['-C', top, 'show', `${ref}:${f}`]), readFileSync(join(top, f), 'utf8'));
      if (e) bad.push(`${f}: ${e}`); else console.log(`✓ ${f}`);
    }
    bad.forEach((e) => console.log(`✗ ${e}`));
    console.log(bad.length ? 'mail を済みにするだけの PR ではない（人の承認を待つ）' : `mail を済みにするだけ ${lines.length} 件`);
    return bad.length ? 1 : 0;
  }
  if (cmd === 'threads') { // スレッドのステータスを検査して、統括が読む一覧を出す（古い順ではなく登録の順）
    const th = loadThreads(dir); const reg = loadRegistry(dir);
    const known = new Set(reg.projects.flatMap((x) => x.threads.flatMap((t) => [...namesOf(t), ...(t.code ? [`#${t.code.toLowerCase()}`] : [])])));
    const bad = [...th.errors, ...(known.size ? th.list.filter((t) => !known.has(t.role) && !known.has(`#${t.id}`) && ![...known].some((k) => t.role.startsWith(`${k}（`))).map((t) => `threads: role「${t.role}」は登録の一覧に無い`) : [])];
    bad.forEach((e) => console.log(`✗ ${e}`));
    th.list.forEach((t) => console.log(`${t.waiting ? '■' : '▶'} ${t.role}（${t.updated}）　${t.now}${t.waiting ? `　人待ち: ${t.waiting}` : ''}${t.next ? `　次: ${t.next}` : ''}`));
    console.log(`ステータス ${th.list.length} 件`);
    return bad.length ? 1 : 0;
  }
  if (cmd === 'approvals') { // 承認待ちの一覧を検査する。--only-waiting を付けると、決まった件が混ざっていても誤りにする（自動マージの前の検査）
    const ap = loadApprovals(dir);
    const bad = [...ap.errors, ...(argv.includes('--only-waiting') ? ap.decided.filter((a) => rest.slice(1).includes(`${a.id}.json`)).map((a) => `${a.id}: 決まった件は AI が足せない`) : [])];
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
      if (ex === 'light') bt = bt.replace(/^keep_going: .*$/m, 'keep_going: { every_hours: 2, per_day: 4, notice_hours: 2, explainer: own }');
      if (ex === 'off') bt = bt.replace(/^keep_going: .*\n/m, '');
      writeFileSync(join(base, 'brief.yaml'), bt);
      const st = JSON.parse(readFileSync(join(TEMPLATES, 'status.json'), 'utf8'));
      st.started = today;
      writeFileSync(join(base, 'status.json'), JSON.stringify(st, null, 2) + '\n');
      writeFileSync(join(base, 'inbox', '.gitkeep'), '');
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
      for (const x of xs) console.log(x.answer ? `✓ ${x.item || '案件'} ← 「${x.answer}」（${x.via}・札 ${x.card}）: ${x.ask}` : `… ${x.item || '案件'} はまだ答えが無い${x.card ? `（札 ${x.card}）` : '（札の id を card に書くと拾える）'}: ${x.ask}`);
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
