#!/usr/bin/env node
// test_auto.mjs — tazuna-auto の検査（条件ファイルの読み取り・形の検査・予算・分岐の決まり・マージの判定）。
//   node .claude/skills/tazuna-auto/tests/test_auto.mjs
// 依存ゼロ（Node 標準のみ）。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shelfOf, shelfLooseOf, shelfCardsOf, cardsIndexOf, seenOnlyQuiet, SEEN_QUIET_H, cardThin, sheetUrlOf, sheetMissing, inboxText, askGate, settleReplies, cardSignal, cardTrack, ANSWERED_DAYS, stanceMailOf, tokenGate, globalMode, tokenSessions, tokenStanceOf, tokenBrakeStep, applyTokenModes, charterOf, charterHtml, answersOf, stepOf, EXPLAIN_WAKES, cardOfSheet, mailCloseCheck, namesOf, isNamed, fromThread, statusOfThread, autonomyLog, explainerOf, BASIS_SINCE, crossChannel, leadChannel, ringOf, nudgeFiles, loadOps, opsStatus, cronText, triggerCheck, bootstrapText, dutyRun, ownerOf, inboxOf, loadMail, mailBoard, mailHtml, explainLine, loadIdeas, wakePlan, noticeAt, loadDelegation, loadDiagrams, overAsks, lintRules, threadCanMerge, sheetBlock, sheetName, sheetPlaces, answeredFromGit, openLapses, threadState, lintGrade, loadGrades, gradeSteps, gradeSummary, conditionsHtml, secretaryText, pausedOf, voiceText, loadSkills, markPackaged, skillSections, renderSkillRedpen, skillPagesOf, skillPageHref, writeSkillPages, caseItems, answeredOf, mergedFromGit, audit, auditText, groupByPlace, handPatrol, markLedger, openMailOf, sameSha, ledgerNote, loadPatrol, mergePatrol, bellOf, mailWithFront, mailIsOpen, mailAdd, ringFire, ringTargets, mailReply, importIdeas, ideaFigure, memoTag, syncHubTemplates, mailRing, markMailRead, seenOf, secretaryMailOf, placeOf, recordAt, recordCard, buildReports, foldApprovals, mdToHtml, threadWaits, withCases, builtStamp, summaryDiff, roomSummary, applyApproval, pendingRecords, signReply, canMerge, decide, decisionsOf, findEngine, globToRe, graphSvg, lint, lintApproval, lintThread, loadApprovals, loadLive, loadRegistry, loadThreads, briefToYaml, main, nextSteps, parseBrief, planGraph, procGraph, questionState, renderCase, renderRoom, roleStats, roomData, answeredFor, arMissing, humanTurns, e2eStart, e2eEval, e2eAnsweredShown, tohubCopy, e2eKick, e2eCheck, e2eRunId, e2eCard, e2eText, mailHand, answerMail, recordChose, HAND_MIN, mailSteps, mailStalled, MAIL_STALL_H, setAiStance, tokenPlan, syncRefs, needsHand, handKind, byLedger, leadStalled, mailConfirm, needsConfirm , baseFig, FOCUS_STYLE, liveSession, sessionKeys, liveTargets, liveDue, liveWaitText, liveMark, suggestSources, suggestCard, fireStateOf, lintApproval as lintApprovalS } from '../bin/auto.mjs';
import { auditInputs as auditInputsT } from '../bin/auto.mjs';
import { weekLevel, learnErrors, weekStart, claudeEstimate, cuModel, dayRates, cuGraphJs, claudePoints, cronRunsPerDay, tokenBreakdown, tokenBrake, effectiveStance, mergeRows, parseTokenMode, stanceButtonsHtml, tokenSectionHtml, STANCES, minutesFromBilling, minutesFromRuns, parseUsageInput, projectMonth, sessionsFromLog, tilesHtml, usageConfig, tokenPillHtml } from '../bin/usage.mjs';
import { activeStates as suActive, allowed as suAllowed, answer as suAnswer, loadFlow, loadSetup, localReplies, nextState, placeGraph, placesFor, placeStatus, replyPath, serve as suServe, withDefaults, writeSetup } from '../bin/setup.mjs';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const quiet = (fn) => { const l = console.log; const e = console.error; const out = []; console.log = (s) => out.push(s); console.error = (s) => out.push(s); try { return [fn(), out.join('\n')]; } finally { console.log = l; console.error = e; } };

// 1. 条件ファイルの読み取り
const b0 = parseBrief(`# 見出し
goal: 熱交換器の汚れ係数の目安を知る   # 後ろの注記
out_of_scope: []
good_answer:
  - 出典がある
  - 計算は再現できる
budget: { plans: 3, rounds: 2, days: 3 }
merge_without_asking: [docs/research/**, notes/*.md]
always_ask: [tools/**]
report: { entry: docs/research/hx/index.html, forms: [doc, model] }
enabled: true
`);
ok('文字・一覧・入れ子を読む', b0.goal === '熱交換器の汚れ係数の目安を知る' && b0.good_answer.length === 2 && b0.budget.rounds === 2 && b0.report.forms[1] === 'model' && b0.enabled === true && b0.out_of_scope.length === 0, JSON.stringify(b0));
let threw = false; try { parseBrief('goal\n'); } catch { threw = true; }
ok('読めない行は誤り', threw);

// 2. パスの照合
ok('** は階層を越える', globToRe('docs/research/**').test('docs/research/a/b.md') && !globToRe('docs/research/**').test('docs/other/b.md'));
ok('* は階層を越えない', globToRe('notes/*.md').test('notes/a.md') && !globToRe('notes/*.md').test('notes/x/a.md'));
ok('**/ は 0 階層にも当たる', globToRe('**/brief.yaml').test('brief.yaml') && globToRe('**/brief.yaml').test('a/b/brief.yaml'));

// 3. 形の検査と予算
const plan = () => ({ questions: [{ id: 'Q1', ask: '先行事例は何か', status: 'doing', next: [{ who: '研究', do: '文献を 5 件読む', plan: 'A' }] }, { id: 'Q2', ask: '式は合うか', status: 'todo' }], forks: [] });
const status = () => ({ started: '2026-01-10', round: 1, plans_used: ['A'], merges: [], waiting_human: [] });
let r = lint(b0, plan(), status(), '2026-01-10');
ok('正しい形は誤りなし・止まらない', r.errors.length === 0 && r.stops.length === 0 && r.left.days === 2, JSON.stringify(r));
r = lint(b0, plan(), status(), '2026-01-13');
ok('日数を超えたら止まる', r.stops.some((s) => /日数/.test(s)));
r = lint(b0, plan(), { ...status(), round: 3 }, '2026-01-10');
ok('巡の数を超えたら止まる', r.stops.some((s) => /巡/.test(s)));
r = lint(b0, plan(), { ...status(), round: 3, rounds: { 'a-001': 2, 'a-002': 1 } }, '2026-01-10');
ok('巡を依頼ごとに数えると、各依頼が予算内なら止まらない', r.errors.length === 0 && !r.stops.some((s) => /巡/.test(s)) && r.left.rounds === 0, JSON.stringify(r));
r = lint(b0, plan(), { ...status(), rounds: { 'a-001': 2, 'a-002': 3 } }, '2026-01-10');
ok('依頼ごとの巡が予算を超えたら、その依頼だけを止める（案件は止めない）', r.stops.length === 0 && /巡/.test(r.held['a-002'] || '') && !r.held['a-001'] && r.notes.some((s) => /a-002/.test(s)), JSON.stringify(r));
r = lint(b0, plan(), { ...status(), waiting_human: [{ ask: 'もう 1 巡使うか', request: 'a-002' }] }, '2026-01-10');
ok('依頼名つきの人待ちは、その依頼だけを止める', r.stops.length === 0 && /もう 1 巡/.test(r.held['a-002'] || ''), JSON.stringify(r));
r = lint(b0, plan(), { ...status(), waiting_human: ['方針を変えるか', { ask: '選ぶ', options: ['A', 'B'] }] }, '2026-01-10');
ok('依頼名の無い人待ちは、案件全体を止める', r.stops.length === 2 && Object.keys(r.held).length === 0, JSON.stringify(r));
r = lint(b0, plan(), { ...status(), rounds: { 'a-001': 0 } }, '2026-01-10');
ok('rounds の値が整数でなければ誤り', r.errors.some((s) => /rounds/.test(s)));
r = lint({ ...b0, enabled: false }, plan(), status(), '2026-01-10');
ok('enabled: false で止まる', r.stops.some((s) => /enabled/.test(s)));
r = lint({ ...b0, goal: 'ここに「何が分かれば終わりか」を 1〜3 文で書く' }, plan(), status(), '2026-01-10');
ok('雛形のままの goal は誤り', r.errors.some((e) => /goal/.test(e)));
r = lint({ ...b0, merge_without_asking: ['**'] }, plan(), status(), '2026-01-10');
ok('「全部」をマージ可にはできない', r.errors.some((e) => /全部/.test(e)));
r = lint({ ...b0, report: { entry: 'x', forms: ['slides'] } }, plan(), status(), '2026-01-10');
ok('知らないレポートの形は誤り', r.errors.some((e) => /slides/.test(e)));

// 4. 分岐の決まり
const fork = (o) => ({ id: 'F1', at: 'Q1', options: ['A 文献', 'B 計算'], undo_cost: '小', human: '未確認', ...o });
let p = plan(); p.forks = [fork({ chose: 'B', why: '出典が少ない', branch: 'auto/hx/F1-B' })];
r = lint(b0, p, status(), '2026-01-10');
ok('小: 選んで進み、事後の確認待ちと出る', r.errors.length === 0 && r.stops.length === 0 && r.notes.some((s) => /事後/.test(s)), JSON.stringify(r));
p = plan(); p.forks = [fork({ chose: 'B' })];
{ // 取り込みを止まらせない（2026-12-08 受け取り箱が git fetch で 10 分以上止まり何もせず終わった）
  const calls = []; const run = (args) => { calls.push(args.join(' ')); };
  const r1 = syncRefs('.', ['main', 'review-replies'], { run, has: (r) => r === 'main' });
  ok('取り込み: まだ無いブランチは中身抜きで取り、本線は通常で取る', r1.every((x) => x.ok) && r1[0].how === 'full' && r1[1].how === 'light' && calls.some((c) => /--filter=blob:none origin \+refs\/heads\/review-replies/.test(c)) && !calls.some((c) => /--filter=blob:none.*heads\/main/.test(c)));
  let n = 0; const r2 = syncRefs('.', ['main'], { run: (args) => { if (args[0] === 'fetch' && n++ === 0) throw new Error('timeout'); }, has: () => true });
  ok('取り込み: 止まったら打ち切って中身抜きでやり直す', r2[0].ok && r2[0].how === 'light');
  const r3 = syncRefs('.', ['x'], { run: (args) => { if (args[0] === 'fetch') throw new Error('timeout'); }, has: () => false });
  ok('取り込み: 2 回とも取れなければ ✗ を返す（黙って止まらない）', r3[0].ok === false);
  const here2 = dirname(fileURLToPath(import.meta.url));
  ok('受け取り箱の手順: 取り込みは sync（ひな形も同じ）', [join(here2, '..', 'templates', 'ops', 'inbox.md')].every((f) => /auto\.mjs sync main review-replies/.test(readFileSync(f, 'utf8'))));
}
{ // 起きた記録だけの PR を間引く（2026-12-17 トークン効率の研究）
  const d = mkdtempSync(join(tmpdir(), 'seenq-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  const prev = JSON.stringify({ seen: '2026-12-17T00:00:00Z', v: '1.0.0' }); const head = () => prev;
  const cur = (o) => writeFileSync(join(d, 'mail', 'P3', '_seen.json'), JSON.stringify({ seen: '2026-12-17T01:00:00Z', v: '1.0.0', ...o }));
  const one = ' M tazuna/hub/mail/P3/_seen.json\n';
  cur({});
  ok('起きた記録: 時刻だけの変化・3 時間以内・未読なしなら PR を作らない', SEEN_QUIET_H === 3 && seenOnlyQuiet(d, 'P3', one, head, '2026-12-17T01:00:00Z'));
  ok('起きた記録: 前の記録から 3 時間たてば書く（生きている印）', !seenOnlyQuiet(d, 'P3', one, head, '2026-12-17T03:00:01Z'));
  ok('起きた記録: ほかのファイルも変わっていれば書く', !seenOnlyQuiet(d, 'P3', one + ' M tazuna/hub/mail/P3/a.md\n', head, '2026-12-17T01:00:00Z') && !seenOnlyQuiet(d, 'P3', ' M tazuna/hub/mail/P4/_seen.json\n', head, '2026-12-17T01:00:00Z'));
  cur({ v: '1.0.1' }); ok('起きた記録: 道具の版・載せた印が変われば書く', !seenOnlyQuiet(d, 'P3', one, head, '2026-12-17T01:00:00Z'));
  cur({}); ok('起きた記録: 前の記録が読めなければ書く', !seenOnlyQuiet(d, 'P3', one, () => { throw new Error('x'); }, '2026-12-17T01:00:00Z'));
  writeFileSync(join(d, 'mail', 'P3', 'a.md'), '---\nto: P3\nfrom: P4\nkind: ask\nstatus: open\nat: 2026-12-17T00:30:00Z\n---\n# 題\n\n本文\n');
  ok('起きた記録: 箱に未読が残っていれば書く（呼び鈴・止まりの判定を変えない）', !seenOnlyQuiet(d, 'P3', one, head, '2026-12-17T01:00:00Z'));
  rmSync(d, { recursive: true, force: true });
}
{ // 渡す道具の無い回は読んだ印を付けない・頼んだスレッドつきの返事も渡す（2026-12-09 返事 11 件が渡らなかった）
  const d = mkdtempSync(join(tmpdir(), 'nohand-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  const put = (n, kind, extra = '') => writeFileSync(join(d, 'mail', 'P3', n), `---\nto: P3\nfrom: P4\nkind: ${kind}\nstatus: open\nat: 2026-12-09T00:00:00Z\n${extra}---\n# 題 ${n}\n\n本文\n`);
  put('a.md', 'ask'); put('r.md', 'reply', 'thread: cmsg_x\n'); put('r2.md', 'reply'); put('n.md', 'notice');
  const got = markMailRead(d, 'P3', '2026-12-09T00:01:00Z', { noHand: true }).map((f) => f.split('/').pop()).sort();
  ok('受け取り箱: 渡す道具の無い回は、渡す相手のいる mail を open のまま残す', got.join() === 'n.md,r2.md' && /status: open/.test(readFileSync(join(d, 'mail', 'P3', 'a.md'), 'utf8')) && /status: open/.test(readFileSync(join(d, 'mail', 'P3', 'r.md'), 'utf8')));
  ok('受け取り箱: 頼んだスレッドつきの返事は、読んだら渡す相手がいる', needsHand({ status: 'read', kind: 'reply', thread: 'cmsg_x', read_at: '2026-12-09T00:00:00Z' }) && !needsHand({ status: 'read', kind: 'reply', read_at: '2026-12-09T00:00:00Z' }) && !handKind({ kind: 'notice' }));
  rmSync(d, { recursive: true, force: true });
}
{ // 秘書宛ての連絡は「止まり」に数えない（2026-12-09 ユーザー「止まり 21 は不具合では」: 全部秘書宛てで、読んだ印が付かないだけだった）
  const now = '2026-12-09T00:00:00Z';
  ok('Project間連絡: 秘書宛ては止まりに数えない・受け取り箱のある宛先は 6 時間で止まり', !mailStalled({ to: 'S', status: 'open', at: '2026-12-06T00:00:00Z' }, now) && mailStalled({ to: 'P1', status: 'open', at: '2026-12-08T00:00:00Z' }, now) && !mailStalled({ to: 'P1', status: 'read', at: '2026-12-08T00:00:00Z' }, now));
  ok('Project間連絡: 秘書宛ての段は「置いた → 台帳に載る」', mailSteps({ to: 'S', from: 'P3', status: 'open', at: now }).length === 2 && /台帳/.test(mailSteps({ to: 'S', from: 'P3', at: now })[1][0]));
  const it = audit({ now, today: '2026-12-09', mail: [{ project: 'P1', file: 'mail/P1/x.md', from: 'P3', title: '題', status: 'open', kind: 'ask', since: '2026-12-08T00:00:00Z' }] });
  ok('Project間連絡: 画面の止まりと同じ mail は System Issues にも出る', it.some((x) => x.kind === 'mail'));
}
{ // 統括へ渡したまま進まない依頼は、受け取り箱が自分で片づける（2026-12-09 P0 の箱で 6 件が 5〜8 日そのまま）
  const now = '2026-12-09T00:00:00Z'; const m = { file: 'mail/P0/a.md', from: 'P4', title: '題', kind: 'ask', status: 'read', read_at: '2026-12-01T00:00:00Z', handed: '2026-12-01T00:01:00Z lead' };
  ok('受け取り箱: 渡したまま 24 時間の依頼を数える（渡したばかり・返事・済みは数えない）', leadStalled(m, now) && !leadStalled({ ...m, handed: '2026-12-08T12:00:00Z lead' }, now) && !leadStalled({ ...m, kind: 'reply' }, now) && !leadStalled({ ...m, status: 'done' }, now));
  const txt = inboxText({ project: 'P0', now, answers: [], mail: [m], ideas: [], turn: [] });
  ok('受け取り箱: 一覧に「自分で片づける」手順が出る', /渡したまま 24 時間たった依頼 1 件/.test(txt) && /idea-add/.test(txt) && /--declined/.test(txt));
  const it = audit({ now, today: '2026-12-09', mail: [{ project: 'P0', file: 'mail/P0/r.md', from: 'P2', title: '返事', status: 'read', kind: 'reply', read_at: '2026-12-01T00:00:00Z', since: '2026-12-01T00:00:00Z' }] });
  ok('System Issues: 頼んだスレッドの無い返事に「返事が無い」と出さない', !it.some((x) => x.kind === 'mailslow'));
}
{ // 依頼元が結果を確かめて閉じる（2026-12-09 ユーザー「依頼したら、必ず依頼元が確認する仕組みも」）
  const d = mkdtempSync(join(tmpdir(), 'confirm-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  const put = (n) => writeFileSync(join(d, 'mail', 'P3', n), `---\nto: P3\nfrom: P4\nkind: reply\nstatus: read\nread_at: 2026-12-09T01:00:00Z\nat: 2026-12-09T00:50:00Z\nthread: cmsg_x\ntopic: t1\n---\n# 返事: 写しを直す\n\n直しました（#1）。\n`);
  put('a.md'); put('b.md'); const before = readFileSync(join(d, 'mail', 'P3', 'a.md'), 'utf8');
  let err = ''; try { mailConfirm(d, 'mail/P3/a.md', { checked: 'ok' }); } catch (e) { err = e.message; }
  ok('確かめ: 何を見たかを書かないと閉じられない', /何を見て確かめたか/.test(err));
  mailConfirm(d, 'mail/P3/a.md', { checked: 'PR #1 がマージ済み・本番の画面で写しの時刻が今日', now: '2026-12-09T02:00:00Z' });
  const after = readFileSync(join(d, 'mail', 'P3', 'a.md'), 'utf8');
  ok('確かめ: 確かめた 1 行を足して済みにする（mail-close を通る形）', /status: done/.test(after) && /確かめた: PR #1/.test(after) && mailCloseCheck(before, after, 'mail/P3/a.md') === '');
  const r = mailConfirm(d, 'mail/P3/b.md', { redo: '本番の画面の写しが昨日のまま', now: '2026-12-09T02:00:00Z' });
  const asked = loadMail(d, 'P4');
  ok('確かめ: 済んでいなければ相手の箱へ頼み直す（同じ頼んだスレッド・案件の名前）', asked.length === 1 && asked[0].kind === 'ask' && asked[0].thread === 'cmsg_x' && asked[0].topic === 't1' && /やり直し/.test(asked[0].title) && /やり直しを頼んだ/.test(readFileSync(join(d, 'mail', 'P3', 'b.md'), 'utf8')) && !!r.asked);
  const m = { project: 'P3', file: 'mail/P3/c.md', from: 'P4', title: '返事', kind: 'reply', thread: 'cmsg_x', since: '2026-12-09T00:50:00Z' };
  const au = (x, now) => audit({ now, today: now.slice(0, 10), mail: [{ ...m, ...x }] }).some((y) => y.kind === 'unconfirmed');
  ok('確かめ: 読んだまま 24 時間・確かめずに閉じた返事は System Issues、確かめた返事・前からある返事は出ない', au({ status: 'read', read_at: '2026-12-09T01:00:00Z' }, '2026-12-10T02:00:00Z') && !au({ status: 'read', read_at: '2026-12-09T01:00:00Z' }, '2026-12-09T05:00:00Z') && au({ status: 'done', read_at: '2026-12-09T01:00:00Z' }, '2026-12-09T05:00:00Z') && !au({ status: 'done', confirmed: true, read_at: '2026-12-09T01:00:00Z' }, '2026-12-10T05:00:00Z') && !au({ status: 'read', read_at: '2026-12-08T01:00:00Z' }, '2026-12-10T05:00:00Z') && !needsConfirm({ ...m, thread: '', status: 'read', read_at: '2026-12-09T01:00:00Z' }));
  ok('確かめ: 受け取り箱の一覧に「依頼元が確かめる返事」が出る', /依頼元が確かめる返事 1 件/.test(inboxText({ project: 'P3', now: '2026-12-09T03:00:00Z', answers: [], mail: [{ ...m, status: 'read', read_at: '2026-12-09T01:00:00Z' }], ideas: [], turn: [] })));
  rmSync(d, { recursive: true, force: true });
}
{ // 呼び名: スキル・役の手順・ひな形に「枝」「札」を残さない（2026-12-09 ユーザー指示。決まりを書いた行だけは除く）
  const here = dirname(fileURLToPath(import.meta.url));
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
  const files = [join(here, '..', 'SKILL.md'), ...walk(join(here, '..', 'roles')), ...walk(join(here, '..', 'templates'))];
  const bad = files.flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, n) => [f, n + 1, l]).filter(([, , l]) => /札(?!幌)|(?<![\u4e00-\u9fff])枝(?![\u4e00-\u9fff])/.test(l) && !/「枝」|「札」/.test(l)));
  ok('呼び名: スキル・役の手順・ひな形に「枝」「札」が残っていない' + (bad[0] ? '（' + bad[0][0] + ':' + bad[0][1] + '）' : ''), bad.length === 0);
}
ok('選んだら理由とブランチが要る', lint(b0, p, status(), '2026-01-10').errors.length === 2);
p = plan(); p.forks = [fork({ undo_cost: '中' })];
ok('中: 並行する 2 案が要る', lint(b0, p, status(), '2026-01-10').errors.some((e) => /parallel/.test(e)));
p = plan(); p.forks = [fork({ undo_cost: '中', parallel: ['A', 'B'] })];
r = lint(b0, p, status(), '2026-01-10');
ok('中: 並行なら止まらない', r.errors.length === 0 && r.stops.length === 0 && r.notes.some((s) => /並行/.test(s)));
p = plan(); p.forks = [fork({ undo_cost: '大', chose: 'B', why: 'x', branch: 'y' })];
r = lint(b0, p, status(), '2026-01-10');
ok('大: 了承の前に選ぶのは誤りで、止まる', r.errors.some((e) => /了承/.test(e)) && r.stops.some((s) => /大/.test(s)));
p = plan(); p.forks = [fork({ undo_cost: '大', human: '了承', chose: 'B', why: 'x', branch: 'y' })];
r = lint(b0, p, status(), '2026-01-10');
ok('大: 了承の後は進める', r.errors.length === 0 && r.stops.length === 0);
p = plan(); p.forks = [fork({ at: 'Q9' })];
ok('無い問いを指す分岐は誤り', lint(b0, p, status(), '2026-01-10').errors.some((e) => /Q9/.test(e)));

// 5. マージの判定
ok('入っている場所だけなら通る', canMerge(b0, ['docs/research/hx/a.md', 'notes/b.md']).length === 0);
ok('入っていない場所は通らない', canMerge(b0, ['src/a.py']).some((s) => /入っていません/.test(s)));
ok('always_ask が勝つ', canMerge({ ...b0, merge_without_asking: ['tools/**'] }, ['tools/x.js']).some((s) => /必ず人に聞く/.test(s)));
ok('条件ファイル自身は必ず人に聞く', canMerge({ ...b0, merge_without_asking: ['tazuna/**'], always_ask: [] }, ['tazuna/hub/hx/brief.yaml']).some((s) => /必ず人に聞く/.test(s)));
ok('AI への指示のファイルは必ず人に聞く', canMerge({ ...b0, merge_without_asking: ['.claude/**', '*.md'], always_ask: [] }, ['.claude/skills/x/SKILL.md', 'CLAUDE.md']).length === 2);
ok('.. で外へ出るパスは通らない', canMerge(b0, ['docs/research/../../tools/x.js']).some((s) => /\.\./.test(s)));
ok('ファイルなしは通らない', canMerge(b0, []).length === 1);

// 6. 次の作業
const steps = nextSteps(plan());
ok('次の作業が出る', steps.length === 2 && /研究: 文献を 5 件読む［案 A］/.test(steps[0]) && /未定/.test(steps[1]), steps.join('|'));

// 7. 入口（init → check → can-merge）
const TMP = mkdtempSync(join(tmpdir(), 'tazuna-auto-test-'));
let [code, out] = quiet(() => main(['init', 'hx', '--dir', TMP, '--today', '2026-01-10']));
ok('init は雛形を置く', code === 0 && /started": "2026-01-10/.test(readFileSync(join(TMP, 'hx/status.json'), 'utf8')) && /docs\/research\/hx\//.test(readFileSync(join(TMP, 'hx/brief.yaml'), 'utf8')), out);
[code] = quiet(() => main(['init', 'hx', '--dir', TMP]));
ok('init は上書きしない', code === 1);
ok('init は説明者の置き場を聞かずにマージの場所に書く', /merge_without_asking: \[docs\/explain\/hx\/\*\*, docs\/explain\/interactive\/hx\/\*\*, .*explain\.json\]/.test(readFileSync(join(TMP, 'hx/brief.yaml'), 'utf8')), readFileSync(join(TMP, 'hx/brief.yaml'), 'utf8').split('\n').find((l) => l.startsWith('merge_without')));
[code, out] = quiet(() => main(['check', 'hx', '--dir', TMP, '--today', '2026-01-10']));
ok('雛形のままでは check が通らない', code === 1 && /goal/.test(out), out);
const bp = join(TMP, 'hx/brief.yaml');
writeFileSync(bp, readFileSync(bp, 'utf8').replace(/^goal: .*$/m, 'goal: 汚れ係数の目安を知る').replace(/^merge_without_asking: \[(.*?)\]/m, 'merge_without_asking: [docs/research/**, $1]'));
[code, out] = quiet(() => main(['check', 'hx', '--dir', TMP, '--today', '2026-01-10']));
ok('goal を書けば check が通る', code === 0 && /進めてよい/.test(out), out);
[code] = quiet(() => main(['can-merge', 'hx', 'docs/research/hx/index.html', '--dir', TMP, '--today', '2026-01-10']));
ok('can-merge: 場所が合えば 0', code === 0);
[code] = quiet(() => main(['can-merge', 'hx', 'tools/a.js', '--dir', TMP, '--today', '2026-01-10']));
ok('can-merge: 合わなければ 1', code === 1);
[code, out] = quiet(() => main(['can-merge', 'hx', 'docs/research/hx/index.html', '--dir', TMP, '--today', '2026-02-01']));
ok('can-merge: 予算切れなら 1', code === 1 && /日数/.test(out), out);
[code] = quiet(() => main(['check', '../x', '--dir', TMP]));
ok('テーマ名に / は使えない', code === 2);
rmSync(TMP, { recursive: true, force: true });

// ---- 図（計画と今の位置・進め方）と、決まったこと ----
{
  const plan = { questions: [
    { id: 'Q1', ask: '条件は何か', title: '使用条件', status: 'done' },
    { id: 'Q2', ask: '方式は何か', title: '方式<b>', status: 'doing', request: 'r-2', after: ['Q1'], next: [{ who: '研究', do: 'x' }] },
    { id: 'Q3', ask: 'とても長い問いの文をそのまま箱に出すと収まらない', status: 'todo', after: ['F1'] },
    { id: 'Q9', ask: 'やめた', status: 'dropped' },
  ], forks: [{ id: 'F1', at: 'Q1', ask: '作り方', title: '作り方', options: ['案 B: 分割', '案 C: 型'], undo_cost: '小', chose: '案 B: 分割', why: 'w', branch: 'b', human: '未確認', date: '2026-01-12' }] };
  const g = planGraph('t', plan, { 'r-2': '人の返事待ち: どうするか' });
  const n = (id) => g.nodes.find((x) => x.id === id) || {};
  ok('計画の図: 工程線（1 行）で、状態は props と 2 行目に入る', g.layout.algorithm === 'process' && g.layout.columns === 'all' && n('Q1').label === 'Q1 使用条件' && n('Q1').props.state === 'done' && n('Q2').props.state === 'you' && n('Q2').sublabel === '判断待ち' && n('Q3').label.startsWith('Q3') && n('F1').label === 'F1 作り方' && n('F1').props.state === 'fork' && n('F1').sublabel === '案 Bで進行・戻せる' && !n('Q9').id, JSON.stringify(g.nodes.map((x) => [x.label, x.sublabel])));
  ok('計画の図: after の順に上から下へ並び、線は after から引く', n('goal').y < n('Q1').y && n('Q1').y < n('Q2').y && n('Q2').y === n('F1').y && n('F1').y < n('Q3').y && g.edges.some((e) => e.from === 'goal' && e.to === 'Q1') && g.edges.some((e) => e.from === 'F1' && e.to === 'Q3') && g.edges.some((e) => e.from === 'Q1' && e.to === 'F1'), JSON.stringify(g.edges));
  ok('計画の図: 長い名前は切り、1 段は 2 つまで', n('Q3').label.length <= '○ Q3 '.length + 7 && new Set(g.nodes.map((x) => x.x)).size <= 3);
  const wide = planGraph('t', { questions: ['A', 'B', 'C'].map((id) => ({ id, ask: id, status: 'todo' })) }, {});
  ok('計画の図: 同じ段に 3 つあれば 2 行に分ける', new Set(wide.nodes.filter((x) => x.id !== 'goal').map((x) => x.y)).size === 2);
  const loop = planGraph('t', { questions: [{ id: 'A', ask: 'a', status: 'todo', after: ['B'] }, { id: 'B', ask: 'b', status: 'todo', after: ['A'] }] }, {});
  ok('計画の図: after が輪になっていても止まらない', loop.nodes.length === 3);
  const svg = graphSvg(g);
  ok('図の SVG: 図エンジンの書き出しで描き、字を HTML として解釈させず、外を読まない', (!findEngine() || (svg.startsWith('<svg') && svg.includes('de-svg') && svg.includes('判断待ち'))) && !svg.includes('<b>') && !/href=|<image|<script/i.test(svg), svg.slice(0, 120));
  ok('図の SVG: 2 行目（状態）を名前の下に出す指定を図のデータに書く', g.layout?.node?.sub === 'below');
  ok('図の SVG: 図エンジンが無ければ絵の代わりに注記を出す（落ちない）', graphSvg(g, null).includes('図エンジンが見つからない') && findEngine(join(tmpdir(), 'no-such-engine')) === findEngine());
  const pg = procGraph('t', { budget: { plans: 3, rounds: 2, days: 7 } }, plan, { merges: [{}, {}], waiting_human: [{ ask: 'x' }] }, [{ verdict: 'pass' }, { verdict: 'fail' }, { verdict: 'pass' }], {});
  const pn = (id) => pg.nodes.find((x) => x.id === id).sublabel;
  ok('進め方の図: 箱の 2 行目に今の数が出る', pn('you') === '返事待ち 1 件' && pn('brief') === '3 案・2 巡・7 日' && pn('lead') === '問い 1 / 3 済み' && pn('res') === '作業中 1 件' && pn('state') === 'マージ 2 件' && pn('eval') === '合格 2・不合格 1' && pn('exp') === '待ち', JSON.stringify(pg.nodes.map((x) => x.sublabel)));
  const ds = decisionsOf(plan, { decisions: [{ date: '2026-01-13', what: '日を 7 日にした', by: '人' }, { date: '2026-01-10', what: '古い', by: 'AI', undo: '戻せる' }] });
  ok('決まったこと: 人の決定と AI の分岐を新しい順に並べる', ds.length === 3 && ds[0].what === '日を 7 日にした' && ds[0].by === '人' && ds[1].what === '分岐 F1: 案 B: 分割' && ds[1].by === 'AI' && ds[1].undo === '戻せる' && ds[2].what === '古い', JSON.stringify(ds));
  const B = { goal: 'g', out_of_scope: [], good_answer: [], budget: { plans: 3, rounds: 2, days: 3 }, merge_without_asking: [], always_ask: [], report: { entry: 'r/index.html', forms: ['doc'] }, enabled: true };
  const S = { started: '2026-01-10', round: 1, plans_used: ['A'], merges: [] };
  const e1 = lint(B, { questions: [{ id: 'Q1', ask: 'a', status: 'todo', after: ['Q7'] }, { id: 'Q2', ask: 'b', status: 'todo', after: 'Q1' }] }, S, '2026-01-10').errors;
  ok('検査: after は一覧で、ある問い・分岐だけを指す', e1.some((x) => x.includes('Q1 の after「Q7」')) && e1.some((x) => x.includes('Q2 の after は一覧')), JSON.stringify(e1));
  const r2 = lint(B, plan, { ...S, decisions: [{ date: '1/13', what: 'x', by: '人' }] }, '2026-01-10');
  ok('検査: decisions の形が違えば誤り、title が無ければ知らせる', r2.errors.some((x) => x.includes('decisions')) && r2.notes.some((x) => x.includes('Q3 に title')) && lint(B, plan, { ...S, decisions: [{ date: '2026-01-13', what: 'x', by: '人' }] }, '2026-01-10').errors.length === 0, JSON.stringify(r2));
}

// ---- ダッシュボード ----
{
  const { mkdtempSync, writeFileSync: w, readFileSync: rd, existsSync: ex } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join: j } = await import('node:path');
  const d = mkdtempSync(j(tmpdir(), 'room-'));
  main(['init', 'alpha', '--dir', d, '--today', '2026-01-10']);
  main(['init', 'beta', '--dir', d, '--today', '2026-01-10']);
  w(j(d, 'alpha', 'brief.yaml'), rd(j(d, 'alpha', 'brief.yaml'), 'utf8').replace(/^goal:.*$/m, 'goal: 汚れ係数の<目安>を知る'));
  const st = JSON.parse(rd(j(d, 'alpha', 'status.json'), 'utf8'));
  st.waiting_human = [{ ask: '#12 を <b>直して</b> よいか', options: ['直す', '直さない'] }]; st.log = ['2026-01-10 始めた', '2026-01-11 1 巡目が済んだ']; st.merges = [{ date: '2026-01-11', pr: 7, summary: '表を足した' }];
  w(j(d, 'alpha', 'status.json'), JSON.stringify(st));
  w(j(d, 'beta', 'plan.json'), '{ こわれた');
  const data = roomData(d, '2026-01-11');
  const a = data.find((x) => x.theme === 'alpha'); const b = data.find((x) => x.theme === 'beta');
  ok('ダッシュボード: 案件フォルダを全部読む', data.length === 2 && a && b, JSON.stringify(data.map((x) => x.theme)));
  ok('ダッシュボード: 人待ちの案件は「止まる」になる', a.state === 'stop' && a.waiting.length === 1 && a.left.days === 1, JSON.stringify(a));
  ok('ダッシュボード: 読めない案件は誤りとして出し、ほかは出し続ける', b.state === 'error' && b.errors.length === 1);
  let html = renderRoom(data, {}, { today: '2026-01-11', rel: (p) => `REL/${p}` });
  let cpage = renderCase(a, {}, { today: '2026-01-11', rel: (p) => `REL/${p}` });
  ok('ダッシュボード: 文字は HTML として解釈させない', cpage.includes('汚れ係数の&lt;目安&gt;を知る') && html.includes('&lt;b&gt;直して&lt;/b&gt;') && !html.includes('<b>直して</b>'));
  ok('ダッシュボード: 設定が無ければ飛び先は相対パス', cpage.includes(`href="REL/${a.files.brief}"`) && cpage.includes(`href="REL/${a.files.plan}"`) && !html.includes('href="#12"'));
  ok('ダッシュボード: 細かい状態と出来事の一覧は出さず、更新日だけを出す', !html.includes('1 巡目が済んだ') && !html.includes('予算の残り') && html.includes('2026-01-11 更新') && !html.includes('未解決'));
  {
    const d0 = { theme: 'beta', brief: { outputs: { repo: 'none', code: 'https://v.example/code.json' } } };
    const sh = shelfOf(d0, { docs: { paper: 'q2/paper.html', present: 'q3/present.html' } }, { explain_base: 'https://v.example/ex/' }, 'https://v.example/rep/');
    ok('成果の棚: 置き場所から拾い、条件ファイルの outputs で足す・要らないを点線に', sh.report.state === 'have' && sh.code.href === 'https://v.example/code.json' && sh.repo.state === 'na' && sh.docs.state === 'have' && sh.docs.parts.paper.href === 'https://v.example/ex/beta/q2/paper.html' && sh.docs.parts.storyboard.state === 'none');
    const sh2 = shelfOf({ theme: 'gamma' }, { docs: {}, reportsPaper: 'gamma_20260101' }, { shelf: { reports_href: 'https://v.example/rp/', cases: { gamma: { code: 'https://v.example/c.json', repo: 'none' } } } });
    ok('成果の棚: 技術レポートを論文に・room.json の shelf.cases で足す', sh2.docs.parts.paper.href === 'https://v.example/rp/gamma_20260101/' && sh2.code.href === 'https://v.example/c.json' && sh2.repo.state === 'na');
    { // カードの索引: 置き場の <名>/cards.json を拾い、行に「付録 N」とカードの検索、全案件の索引に開ける URL
      const tmpC = mkdtempSync(join(tmpdir(), 'cards-')); mkdirSync(join(tmpC, 'ex', 'alpha'), { recursive: true }); mkdirSync(join(tmpC, 'ex', 'empty'));
      writeFileSync(join(tmpC, 'ex', 'alpha', 'cards.json'), JSON.stringify({ hash: {}, cards: [{ id: 'part-01', sec: 'findings', title: '汚れは 3 か月で 2 倍', state: 'memo', topics: ['伝熱'], appendix: [{ label: '測定の表', href: 'appendix/t.html' }], hash: 'h1' }, { id: 'part-02', title: '掃除で元に戻る', appendix: [{ label: '測定の表', href: 'appendix/t.html' }, { label: '外の報告', href: 'https://v.example/r' }] }, { title: '名前なし' }] }));
      const cb = shelfCardsOf({ explain_dir: join(tmpC, 'ex') }); const ix = cardsIndexOf(cb, 'https://v.example/ex');
      ok('カードの索引: 名前のあるカードだけ拾い、場所は開ける URL', Object.keys(cb).join() === 'alpha' && cb.alpha.length === 2 && ix.cases.alpha.cards[0].href === 'https://v.example/ex/alpha/index.html#c-part-01' && ix.cases.alpha.cards[0].appendix[0].href === 'https://v.example/ex/alpha/appendix/t.html' && ix.cases.alpha.cards[1].appendix[1].href === 'https://v.example/r');
      const hc = renderRoom(data, { explain_base: 'https://v.example/ex/' }, { today: '2026-01-11', rel: (p) => `REL/${p}`, shelfCards: cb });
      const row = hc.slice(hc.indexOf('id="out-alpha"')); const rowEnd = row.slice(0, row.indexOf('card-hits') + 900);
      ok('成果の棚: 付録のある行に「付録 N」（同じ付録は 1 回）と、検索で出るカード', rowEnd.includes('data-open="appx"') && rowEnd.includes('付録 2 ▾') && rowEnd.includes('class="chips appx" hidden') && rowEnd.includes('index.html#c-part-01') && rowEnd.includes('汚れは 3 か月で 2 倍') && rowEnd.includes('メモ') && hc.includes('カードの題') && !html.includes('class="card-hits"'));
    }
    const tmpL = mkdtempSync(join(tmpdir(), 'loose-')); mkdirSync(join(tmpL, 'ex', 'solo', 'deck'), { recursive: true }); writeFileSync(join(tmpL, 'ex', 'solo', 'index.html'), '<title>単体の説明</title>'); writeFileSync(join(tmpL, 'ex', 'solo', 'deck', 'deck.json'), '{}'); mkdirSync(join(tmpL, 'ex', 'gamma'));
    const loose = shelfLooseOf(['gamma'], { explain_dir: join(tmpL, 'ex'), explain_src: 'pub/ex/', items: { extra: { p: 'P9', present: 'https://v.example/x.html' }, gamma: { present: 'https://v.example/g.html' } } }, { explain_base: 'https://v.example/ex/', diagram_tool: 'https://v.example/dt/?src=a' }, [{ id: 'repo-zz', scope: 'P2', title: 'ZZ の構造図', src: 'd/zz_repo_map.json', url: 'https://v.example/zz' }, { id: 'system-x', url: 'https://v.example/s' }]);
    const lk = Object.fromEntries(loose.map((x) => [x.key, x]));
    ok('成果の棚: 案件の外の成果も 1 件 1 行（図・説明ページ・shelf.items。案件と仕組みの図は除く）', lk.zz && lk.zz.slots.repo.href === 'https://v.example/zz' && lk.zz.p === 'P2' && lk.solo && lk.solo.title === '単体の説明' && lk.solo.slots.report.href === 'https://v.example/ex/solo/' && lk.solo.slots.docs.parts.tree.href === 'https://v.example/dt/?src=../../pub/ex/solo/deck/deck.json' && lk.extra && lk.extra.p === 'P9' && lk.extra.slots.docs.state === 'have' && !lk.gamma && !lk['system-x'] && !lk.x);
  }
  const order = ['<span class="no">01</span>Action Required', '<span class="no">02</span>Projects', '<span class="no">03</span>Outputs', '<span class="no">04</span>Idea', '<span class="no">05</span>Roles', '<span class="no">06</span>How It Works'].map((x) => html.indexOf(x));
  ok('ダッシュボード: Outputs は案件ごとの棚（①〜④の印・検索と並び替え）', html.includes('id="out-alpha"') && html.includes('id="shelf-q"') && html.includes('id="shelf-sort"') && html.includes('chip none') && html.includes('②コード'));
  ok('ダッシュボード: Idea はメニュー（押すまでフォームを出さない）', html.includes('data-tab="top" data-k="idea"') && /data-pane="idea" data-k="new" hidden>/.test(html));
  ok('ダッシュボード: 入口は上から ①人の番 ②案件 ③役の働き ④仕組み の順で、決まったことの節と「写し」の説明は出さない', order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])) && !html.includes('</span>Decisions') && !html.includes('写し') && !html.includes('Questions Done'), order.join(','));
  ok('ダッシュボード: ROLES に運用の役（プロジェクトの統括・hub 当番・運用の点検・秘書）と決まりの正本', ['プロジェクトの統括', 'hub 当番', '運用の点検', '秘書'].every((x) => html.includes(`${x}`)) && html.includes('運用の役') && html.includes('読む場所'));
  ok('ダッシュボード: 入口の案件は今の位置と数を出し、案件のページへ飛ぶ', html.includes('href="alpha/index.html"') && html.includes('調べること 1 件中 0 件済み') && !/「Q\d/.test(html) && html.includes('href="alpha/index.html#plan"') && html.includes('href="alpha/index.html#decided"') && !html.includes('<form data-brief data-theme="alpha"'));
  {
    const apx = { waiting: [], decided: [{ id: 'z', from: 't', case: 'alpha', request: '', ask: 'もう 1 巡使うか', options: ['使う'], pr: null, thread: '', since: '2026-01-09', chose: '使う', decided_at: '2026-01-10T03:00:00Z' }], errors: [] };
    const cx = renderCase(a, { sheets: { alpha: [{ label: 'S1', href: 'https://v.example/s1.html' }] } }, { today: '2026-01-11', approvals: apx });
    ok('案件のページ: 計画シートと、ボタンで決まったことを出す', cx.includes('href="https://v.example/s1.html"') && cx.includes('もう 1 巡使うか → 使う') && !cx.includes('写し'));
  }
  const corder = ['<span class="no">00</span>Charter', '<span class="no">01</span>Conditions', '<span class="no">02</span>Action Required', '<span class="no">03</span>Plan', '<span class="no">04</span>Decisions', '<span class="no">05</span>Sheets', '<span class="no">06</span>Process', '<span class="no">07</span>Files'].map((x) => cpage.indexOf(x));
  ok('案件のページ: 上から 推進計画・条件・番・計画の図・決まったこと・進め方・入口 の順', corder.every((x, i) => x >= 0 && (i === 0 || x > corder[i - 1])) && (!findEngine() || cpage.includes('de-svg')) && cpage.includes('href="../index.html"') && cpage.includes('href="plan.graph.json"'), corder.join(','));
  {
    const hg = renderRoom(data, { shelf: { fold_explain: true, titles: { alpha: '題アルファ' }, groups: [{ title: 'テーマ甲', rows: ['alpha', 'solo2', 'nope'] }], links: { alpha: [{ label: '確認', href: 'https://v.example/rv' }] } }, sections: [{ title: '重なる欄', place: 'shelf', links: [{ label: 'X', href: 'https://v.example/x' }] }, { title: '残る欄', links: [{ label: 'Y', href: 'https://v.example/y' }] }] }, { today: '2026-01-11', shelfLoose: [{ key: 'solo2', title: '単体2', p: 'P9', date: '2026-01-01', slots: { report: { state: 'none' }, code: { state: 'none' }, repo: { state: 'none' }, docs: { state: 'none', parts: {} } } }, { key: 'solo3', title: '単体3', p: '', date: '', slots: { report: { state: 'none' }, code: { state: 'none' }, repo: { state: 'none' }, docs: { state: 'none', parts: {} } } }] });
    const gi = hg.indexOf('class="row shelf-group"'); const ge = hg.indexOf('</details>', gi);
    ok('成果の棚: 最初はグループの行だけ（1 件のグループも）・分け方は 案件・日付・P・名前・「ある・まだ無い」の説明なし・検索は畳む', hg.indexOf('id="out-solo3"') > hg.lastIndexOf('<details class="row shelf-group"') && !/id="shelf-list">\s*<div class="row shelf"/.test(hg) && hg.includes('value="case"') && hg.includes('value="name"') && !hg.includes('>まだ無い<') && /id="shelf-q"[^>]*hidden/.test(hg) && hg.includes('data-yomi='));
    ok('成果の棚: shelf.groups でテーマごとに畳み、中は今の行・割り当ての無い行は単独・題と追加の入口・重なる欄は「全体」から外す', gi > 0 && hg.slice(gi, ge).includes('id="out-alpha"') && hg.slice(gi, ge).includes('id="out-solo2"') && hg.slice(gi, ge).includes('2 件') && hg.includes('題アルファ') && hg.includes('https://v.example/rv') && !hg.includes('重なる欄') && hg.includes('残る欄'));
  }
  html = renderRoom(data, { title: 'T<x>', file_base: 'https://h.example/r/blob/main/', pr_base: 'https://h.example/r/pull/', reports: { alpha: 'https://v.example/rep/' }, sections: [{ title: '成果', links: [{ label: 'L', href: 'javascript:alert(1)', note: 'n' }, { label: 'M', href: 'https://v.example/m' }] }] }, { today: '2026-01-11' });
  const cset = { file_base: 'https://h.example/r/blob/main/', diagram_tool: 'https://v.example/tool/?src=../room/{theme}/{name}.graph.json', reply_script: '/_reply/reply.js' };
  cpage = renderCase(a, cset, { today: '2026-01-11' });
  ok('ダッシュボード: 設定があれば URL で飛ぶ（条件ファイル・PR・レポート）', cpage.includes(`href="https://h.example/r/blob/main/${a.files.brief}"`) && html.includes('href="https://h.example/r/pull/12"') && html.includes('href="https://v.example/rep/"'));
  ok('案件のページ: 設定があれば図ツールと受け口へつなぐ', cpage.includes('href="https://v.example/tool/?src=../room/alpha/plan.graph.json"') && renderCase(a, { ...cset, reply_script: 'https://x.example/a.js' }, {}).includes('<script src=') === false);
  ok('ダッシュボード: 危ないリンクは捨て、題名も文字として出す', !html.includes('javascript:') && html.includes('href="https://v.example/m"') && html.includes('T&lt;x&gt;'));
  const out = j(d, 'out', 'index.html');
  const code = main(['room', '--dir', d, '--out', out, '--today', '2026-01-11']);
  const page = ex(out) ? rd(out, 'utf8') : '';
  ok('ダッシュボード: room は 1 ファイルを書き、外を読みに行かない', code === 0 && page.includes('alpha') && (!findEngine() || page.includes('de-svg')) && page.includes('href="structure.graph.json"') && ex(j(d, 'out', 'structure.graph.json')) && page.includes('何を最適化するか') && page.indexOf('何を最適化するか') < page.indexOf('<summary>Architecture') && !/<script[^>]*\ssrc=|src="https?:|<link|fetch\(|XMLHttpRequest/i.test(page.replace("fetch('built.txt?t='", '')) /* 隣の built.txt（配信の時刻）だけは読む。外は読まない */, `code=${code}`);
  const cp = ex(j(d, 'out', 'alpha', 'index.html')) ? rd(j(d, 'out', 'alpha', 'index.html'), 'utf8') : '';
  ok('ダッシュボード: 入力欄は条件ファイルの今の値で始まる', cp.includes('<form data-brief data-theme="alpha">') && cp.includes('汚れ係数の&lt;目安&gt;を知る</textarea>') && page.includes('data-new') && page.includes('function briefToYaml') && cp.includes('function briefToYaml'));
  const gj = ex(j(d, 'out', 'alpha', 'plan.graph.json')) ? JSON.parse(rd(j(d, 'out', 'alpha', 'plan.graph.json'), 'utf8')) : {};
  ok('ダッシュボード: room は案件ごとのページと図のデータも書き、外を読みに行かない', (!findEngine() || cp.includes('de-svg')) && (gj.nodes || []).some((n) => n.id === 'Q1') && ex(j(d, 'out', 'alpha', 'process.graph.json')) && ex(j(d, 'out', 'beta', 'index.html')) && !/<script[^>]*\ssrc=|src="https?:|<link|fetch\(|XMLHttpRequest/i.test(cp.replace("fetch('built.txt?t='", '')) /* 隣の built.txt（配信の時刻）だけは読む。外は読まない */);
  // 入力欄が書く文は、道具がそのまま読める
  const src = { goal: '流量 # と圧力の\n関係を知る', out_of_scope: ['量産', '[括弧] から始まる'], good_answer: ['出典がある'], budget: { plans: 2, rounds: 3, days: 7 }, merge_without_asking: ['docs/research/**', 'docs/a,b/**'], always_ask: ['tools/**'], report: { entry: 'docs/r/index.html', forms: ['doc', 'model'] }, enabled: false };
  const back = parseBrief(briefToYaml(src));
  ok('ダッシュボード: 入力欄が書く条件ファイルは読み戻せる', back.goal === '流量 ＃ と圧力の 関係を知る' && back.out_of_scope.length === 2 && back.out_of_scope[1] === '括弧] から始まる' && back.budget.days === 7 && back.merge_without_asking[1] === 'docs/a b/**' && back.report.forms[1] === 'model' && back.enabled === false, JSON.stringify(back));
  const ap = parseBrief(briefToYaml({ ...src, approach: ['5 部品すべてで試す', '', '差 ±0.2 mm 以内'] }));
  ok('進め方: 人が書いた approach は読み戻せ、空なら書かない', ap.approach && ap.approach.length === 2 && ap.approach[1] === '差 ±0.2 mm 以内' && !/approach/.test(briefToYaml(src)) && cp.includes('name="approach"'), JSON.stringify(ap.approach));
  ok('進め方: approach が文の一覧でなければ検査で止まる', lint({ ...back, approach: 'ひとつの文' }, { questions: [] }, { started: '2026-01-01', round: 1, plans_used: [], merges: [] }, '2026-01-02').errors.some((e) => e.includes('approach')) && !lint({ ...back, approach: ['a'] }, { questions: [] }, { started: '2026-01-01', round: 1, plans_used: [], merges: [] }, '2026-01-02').errors.some((e) => e.includes('approach')));
  const empty = parseBrief(briefToYaml({}));
  ok('ダッシュボード: 空の入力でも形は壊れない', empty.budget.plans === 3 && Array.isArray(empty.out_of_scope) && empty.out_of_scope.length === 0 && empty.enabled === true, JSON.stringify(empty));
  st.waiting_human = [{ ask: 'どちらにするか', options: ['A 案', 'B 案'] }];
  w(j(d, 'alpha', 'status.json'), JSON.stringify(st));
  const a2 = roomData(d, '2026-01-11').find((x) => x.theme === 'alpha');
  const h2 = renderRoom([a2], {}, { today: '2026-01-11' });
  ok('ダッシュボード: 選択肢つきの人待ちは、止まる理由にもボタンにもなる', a2.state === 'stop' && a2.stops.some((x) => x.includes('どちらにするか')) && h2.includes('data-pick="A 案"') && h2.includes('data-ask="どちらにするか"'), JSON.stringify(a2.stops));
  st.waiting_human = [{ ask: 'もう 1 巡使うか', options: ['使う', '進める'], request: 'a-002', link: 'https://c.example/t?x=1' }];
  w(j(d, 'alpha', 'status.json'), JSON.stringify(st));
  const a3 = roomData(d, '2026-01-11').find((x) => x.theme === 'alpha');
  const h3 = renderRoom([a3], { board: true }, { today: '2026-01-11' });
  ok('ダッシュボード: 依頼だけの人待ちは案件を止めず、カードへのリンクを出す', a3.state === 'go' && h3.includes('href="https://c.example/t?x=1"') && h3.includes('依頼 a-002 だけ'), a3.state);
  ok('案件のページ: 人の返事が止めている問いは「人の番」になる', (() => { const pl = { questions: [{ id: 'Q1', ask: 'a', status: 'doing', request: 'a-002' }, { id: 'Q2', ask: 'b', status: 'doing', request: 'a-003' }] }; return questionState(pl.questions[0], { 'a-002': '人の返事待ち: x' }) === 'you' && questionState(pl.questions[1], { 'a-003': '巡の予算を超えました' }) === 'todo' && questionState(pl.questions[1], {}) === 'now'; })());
  ok('ダッシュボード: ボードがある場所では返事のボタンを出さない', !h3.includes('data-pick') && renderRoom([a3], {}, { today: '2026-01-11' }).includes('data-pick="使う"'));
  ok('ダッシュボード: 案件が無くても書ける', main(['room', '--dir', j(d, 'none'), '--out', j(d, 'out', 'empty.html')]) === 0 && rd(j(d, 'out', 'empty.html'), 'utf8').includes('案件はまだ無い'));
}

// Evaluator の合否から次の一手を決める
{
  const st = { ...status(), rounds: { 'a-001': 1, 'a-002': 2, 'a-003': 1, 'a-004': 1 }, merges: [{ date: '2026-01-10', pr: 3, request: 'a-004' }] };
  const res = [
    { request: 'a-001', verdict: 'pass' },
    { request: 'a-002', verdict: 'fail', fails: [{ where: '表 2', why: '出典が無い' }] },
    { request: 'a-003', verdict: 'fail', fails: [{ where: '式 1', why: '単位が違う' }] },
    { request: 'a-004', verdict: 'pass' },
  ];
  const d = decide(res, b0, st, {});
  const act = Object.fromEntries(d.out.map((o) => [o.request, o.act]));
  ok('合否: 合格はマージ、巡が残る不合格はもう 1 巡、使い切った不合格は未解決', d.errors.length === 0 && act['a-001'] === 'merge' && act['a-003'] === 'retry' && act['a-002'] === 'unresolved', JSON.stringify(d));
  ok('合否: マージ済みの依頼は出さない', !('a-004' in act));
  ok('合否: 止めている依頼は進めない', decide(res, b0, st, { 'a-001': '人の返事待ち' }).out.find((o) => o.request === 'a-001').act === 'hold');
  ok('合否: 形が違うファイルは誤り', decide([{ file: 'x.json' }, { request: 'a', verdict: 'fail' }], b0, st, {}).errors.length === 2);
  const { mkdirSync: mk, writeFileSync: w, readFileSync: rd } = await import('node:fs');
  const d2 = mkdtempSync(join(tmpdir(), 'auto-res-'));
  main(['init', 'gamma', '--dir', d2, '--today', '2026-01-10']);
  w(join(d2, 'gamma', 'brief.yaml'), rd(join(d2, 'gamma', 'brief.yaml'), 'utf8').replace(/^goal:.*$/m, 'goal: 目安を知る').replace(/^merge_without_asking:.*$/m, 'merge_without_asking: [docs/research/**]'));
  const s2 = JSON.parse(rd(join(d2, 'gamma', 'status.json'), 'utf8'));
  s2.rounds = { 'a-001': 1 }; s2.waiting_human = [{ ask: '続けるか', request: 'a-002' }];
  w(join(d2, 'gamma', 'status.json'), JSON.stringify(s2));
  mk(join(d2, 'gamma', 'results'), { recursive: true });
  w(join(d2, 'gamma', 'results', 'a-001.json'), JSON.stringify({ request: 'a-001', verdict: 'pass' }));
  const [c1, o1] = quiet(() => main(['next', 'gamma', '--dir', d2, '--today', '2026-01-10']));
  ok('next: 依頼だけ止めているときは進めてよく、合格の一手を出す', c1 === 0 && o1.includes('a-001: 合格') && o1.includes('a-002 だけ止めています'), `${c1}\n${o1}`);
  const [c2] = quiet(() => main(['check', 'gamma', '--dir', d2, '--today', '2026-01-10']));
  ok('check: 依頼だけ止めているときは 0', c2 === 0);
  const [c3, o3] = quiet(() => main(['can-merge', 'gamma', 'docs/research/a.md', '--dir', d2, '--today', '2026-01-10']));
  ok('can-merge: 止めている依頼があるのに依頼名を渡さなければ通さない', c3 === 1 && o3.includes('--request'), o3);
  const [c4] = quiet(() => main(['can-merge', 'gamma', 'docs/research/a.md', '--request', 'a-001', '--dir', d2, '--today', '2026-01-10']));
  const [c5] = quiet(() => main(['can-merge', 'gamma', 'docs/research/a.md', '--request', 'a-002', '--dir', d2, '--today', '2026-01-10']));
  ok('can-merge: 止めていない依頼は通り、止めている依頼は通らない', c4 === 0 && c5 === 1, `${c4} ${c5}`);
  rmSync(d2, { recursive: true, force: true });
}

// 承認待ちの一覧
{
  const d3 = mkdtempSync(join(tmpdir(), 'auto-ap-'));
  mkdirSync(join(d3, 'approvals'));
  const w = { id: 'a1', from: 'thread-x', case: 'alpha', request: 'r-001', ask: 'もう 1 巡使うか', options: ['使う', '使わない'], pr: 12, thread: 'https://h.example/t', since: '2026-01-10', state: 'waiting' };
  const put = (name, v) => writeFileSync(join(d3, 'approvals', name), typeof v === 'string' ? v : JSON.stringify(v));
  put('a1.json', w);
  put('a0.json', { ...w, id: 'a0', case: '', request: '', pr: undefined, since: '2026-01-09', state: 'decided', chose: '使う', decided_at: '2026-01-10T03:00:00Z', by: 'human' });
  ok('承認待ち: 形が正しければ誤りなし', lintApproval(w, 'a1.json').length === 0);
  ok('承認待ち: 待ちの件に chose は書けない', lintApproval({ ...w, chose: '使う' }).length === 1);
  ok('承認待ち: 決まった件の chose は選択肢のどれか', lintApproval({ ...w, state: 'decided', chose: '別' }).length === 1);
  ok('承認待ち: id・ファイル名・選択肢・日付・pr を見る', lintApproval({ ...w, id: '../x' }).length === 1 && lintApproval(w, 'b.json').length === 1 && lintApproval({ ...w, options: [] }).length === 1 && lintApproval({ ...w, since: '1/10' }).length === 1 && lintApproval({ ...w, pr: '12' }).length === 1);
  let ap = loadApprovals(d3);
  ok('承認待ち: 待ちと決まった件に分けて読む', ap.waiting.length === 1 && ap.decided.length === 1 && ap.errors.length === 0 && ap.waiting[0].pr === 12);
  const dd = { theme: 'alpha', waiting: [{ ask: 'もう 1 巡使うか', options: ['使う'], request: 'r-001' }, { ask: '別の件', options: [], request: 'r-002' }], decisions: [], counts: {}, errors: [], stops: [] };
  const h = renderRoom([dd], {}, { today: '2026-01-11', approvals: ap });
  ok('承認待ち: 入口の先頭に出て、同じ依頼の行は二重に出さない', h.includes('data-approval="a1"') && h.replace(/data-q-ask="[^"]*"/g, '').split('もう 1 巡使うか').length === 5 && !h.includes('別の件') && !h.includes('data-choose'), String(h.split('もう 1 巡使うか').length));
  ok('承認待ち: 案件の外で決まった件は、入口では畳んで出す', h.includes('決まったこと 1 件（案件の外）') && h.includes('もう 1 巡使うか → 使う'));
  {
    const reg = { projects: [{ id: 'p1', name: 'P1', threads: [{ role: 'thread-x', url: 'https://h.example/t', cases: ['alpha'] }, { role: 'thread-y', url: '', cases: [] }] }], errors: [] };
    const apx = { waiting: [{ ...ap.waiting[0], id: 'old', since: '2026-01-01', blocks: '' }, { ...ap.waiting[0], id: 'blk', since: '2026-01-09', blocks: '問い 3' }].sort((x, y) => (!!y.blocks - !!x.blocks)), decided: [{ ...ap.decided[0], from: 'thread-x', case: 'alpha' }], errors: [] };
    const cfgx = { sheets: { alpha: [{ label: 'S1', href: 'https://v.example/s1.html' }] }, sections: [{ title: 'T', links: [1, 2, 3, 4].map((i) => ({ label: `L${i}`, href: `https://v.example/${i}` })), more: [{ label: 'M', href: 'https://v.example/m' }] }] };
    const hx = renderRoom([{ ...dd, graph: {} }], cfgx, { today: '2026-01-11', approvals: apx, registry: reg });
    ok('入口: 止めている件が上で番号が付き、場所（プロジェクト › 役割 › 案件）と止まるものを出す', hx.indexOf('data-approval="blk"') < hx.indexOf('data-approval="old"') && hx.includes('<span class="ord">01</span>P1 › thread-x › alpha › r-001') && !hx.includes('止まるもの'));
    ok('入口: 数字はプロジェクト数とスレッド数、案件はプロジェクト › スレッドの下に並ぶ', hx.includes('>Projects<') && hx.includes('>Threads<') && hx.indexOf('<h3>P1</h3>') < hx.indexOf('thread-x</a>') && hx.indexOf('thread-x</a>') < hx.indexOf('<h4>') && !hx.includes('案件なし') && hx.includes('data-fold="p-p1"') && hx.includes('href="alpha/index.html#sheets"'));
    ok('入口: 成果物は主なもの 3 つまでで、残りは畳む', hx.includes('</span>Outputs') && hx.includes('ほか 2 件') && hx.indexOf('L3') < hx.indexOf('ほか 2 件') && hx.indexOf('ほか 2 件') < hx.indexOf('L4'));
  }
  {
    const reg2 = { projects: [{ id: 'p1', name: 'P1', threads: [{ role: 'r-a', kind: 'case', url: '', cases: ['alpha'] }, { role: 'r-b', kind: 'case', url: '', cases: ['alpha'] }] }], errors: [] };
    const h2 = renderRoom([{ ...dd, graph: {} }], {}, { today: '2026-01-11', approvals: { waiting: [], decided: [], errors: [] }, registry: reg2 });
    ok('入口: 同じ案件を複数のスレッドが受け持つとき、中身は 1 回だけで 2 回目は名前だけ', h2.split('調べること ').length === 2 && h2.includes('（上と同じ案件）') && !h2.includes('案件なし'));
  }
  ok('承認待ち: 選択肢ごとの結果・推奨・詳細の箇条書き・計画シートを出す', (() => { const w = { ...ap.waiting[0], then: ['続ける', '止める'], recommended: 0, reason: '小さい', detail: '- 背景 #12\n- 止まるもの', sheet: 'https://v.example/s.html', options: ['使う', 'やめる'] }; const hy = renderRoom([dd], { approve: true, pr_base: 'https://g.example/pull/' }, { today: '2026-01-11', approvals: { waiting: [w], decided: [], errors: [] } }); return hy.includes('<span class="lab">使う</span><span class="tag">推奨</span><span class="then">続ける') && hy.includes('推奨の理由: 小さい') && hy.includes('<summary>詳しく</summary><ul><li>背景 <a href="https://g.example/pull/12">#12</a></li>') && hy.includes('>計画シートを開く<') && hy.indexOf('>計画シートを開く<') < hy.indexOf('data-choose="使う"') && hy.includes('data-choose="やめる"'); })());
  ok('承認待ち: then の数が選択肢と違う・recommended が範囲外なら誤り', lintApproval({ id: 'x', ask: 'a', options: ['a', 'b'], then: ['1'], since: '2026-01-01', state: 'waiting' }).length === 1 && lintApproval({ id: 'x', ask: 'a', options: ['a'], recommended: 1, since: '2026-01-01', state: 'waiting' }).length === 1);
  ok('スレッドのカード: 対応中・待機中、手がかりが無ければ出さない', (() => { const rg = { projects: [{ id: 'p', code: 'P1', name: 'n', threads: [{ role: 'r1', url: 'https://x/?thread=abcdef123', kind: 'role', cases: [] }, { role: 'r2', url: 'https://x/?thread=zzzzzz999', kind: 'role', cases: [] }, { role: 'r3', url: '', kind: 'role', cases: [] }] }], errors: [] }; const hz = renderRoom([], {}, { today: '2026-01-11', approvals: { waiting: [], decided: [], errors: [] }, registry: rg, live: { at: '', threads: { abcdef123: 'working' } }, threads: { list: [{ role: 'r2', updated: '2026-01-08', now: 'x', next: '', waiting: '' }], errors: [] } }); return hz.includes('<span class="live on">対応中</span>') && hz.includes('<span class="live idle">待機中</span>') && !hz.includes('ステータスなし') && hz.includes('対応中 1'); })());
  ok('スレッドのカード: 他のプロジェクトの統括はステータスの live で一覧の状態を渡す', (() => { const dl = join(TMP, 'live1'); mkdirSync(join(dl, 'threads'), { recursive: true }); writeFileSync(join(dl, 'live.json'), JSON.stringify({ at: '2026-01-11T10:00', threads: { aaaaaa111: 'working' } })); writeFileSync(join(dl, 'threads', 'p1-00.json'), JSON.stringify({ role: 'P1 統括', updated: '2026-01-11', now: '一覧を写した', live: { bbbbbb222: 'blocked' } })); const th = loadThreads(dl); const lv = loadLive(dl, th); return th.errors.length === 0 && lv.threads.aaaaaa111 === 'working' && lv.threads.bbbbbb222 === 'blocked' && lintThread({ role: 'x', updated: '2026-01-11', now: 'y', live: { bbbbbb222: 'busy' } }).length === 1 && lintThread({ role: 'x', updated: '2026-01-11', now: 'y', live: ['a'] }).length === 1; })());
  ok('要約と差: カードの増減とスレッドの状態の変化だけを出す', (() => { const a = { approvals: [{ id: 'x', ask: '古い', rec: '' }], threads: { 'P1-10': { role: 'r', state: '待機中' }, 'P1-20': { role: 's', state: '対応中' } } }; const b = { approvals: [{ id: 'y', ask: '新しい', rec: '' }], threads: { 'P1-10': { role: 'r', state: '承認待ち' }, 'P1-20': { role: 's', state: '対応中' } } }; const d = summaryDiff(a, b); const rg = { projects: [{ id: 'p', code: 'P1', name: 'n', threads: [{ role: 'r1', code: 'P1-10', url: 'https://x/?thread=abc', kind: 'role', cases: [] }, { role: 'r2', code: 'P1-20', url: '', kind: 'role', cases: [] }] }], errors: [] }; const sm = roomSummary({ today: '2026-01-11', approvals: { waiting: [{ id: 'z', from: 'r2', ask: 'q', options: ['a'], recommended: -1 }] }, registry: rg, live: { threads: { abc: 'working' } } }); return d.length === 3 && d.includes('カードが増えた: 新しい') && d.includes('カードが片づいた: 古い') && d.includes('P1-10 r: 待機中 → 承認待ち') && sm.text.includes('Action Required 1 件') && sm.text.includes('対応中 1（r1）') && sm.text.includes('承認待ち 1（r2）') && sm.snapshot.threads['P1-10'].state === '対応中'; })());
  ok('承認待ち: ボタンは approve: true の場所でだけ出す', renderRoom([dd], { approve: true }, { today: '2026-01-11', approvals: ap }).includes('data-choose="使う"'));
  const [k1] = quiet(() => main(['approvals', '--dir', d3]));
  const [k2, o2] = quiet(() => main(['approvals', 'a0.json', '--only-waiting', '--dir', d3]));
  ok('approvals: 正しければ 0、決まった件を足そうとすると 1', k1 === 0 && k2 === 1 && o2.includes('a0'), `${k1} ${k2} ${o2}`);
  {
    const path = 'replies/approvals/20260111T000000Z_a1.md';
    const mk = (text, key = 'k1', pth = path) => `---\nsheet: approvals\nkind: a1\nsig: ${signReply(key, pth, text)}\n---\n\n${text}\n`;
    const t1 = JSON.stringify({ id: 'a1', chose: '使う' });
    const now = '2026-01-11T00:00:05Z';
    ok('承認: 鍵が違う・path が違う・署名が無い記録は通さない', !applyApproval(d3, mk(t1, 'other'), path, 'k1', now).ok && !applyApproval(d3, mk(t1, 'k1', 'x.md'), path, 'k1', now).ok && !applyApproval(d3, `---\nsheet: approvals\n---\n\n${t1}\n`, path, 'k1', now).ok && !applyApproval(d3, mk(t1), path, '', now).ok);
    ok('承認: 選択肢に無い答え・無いカードは通さない', !applyApproval(d3, mk(JSON.stringify({ id: 'a1', chose: '別' })), path, 'k1', now).ok && !applyApproval(d3, mk(JSON.stringify({ id: 'zz', chose: '使う' })), path, 'k1', now).ok && loadApprovals(d3).waiting.length === 1);
    put('a2.json', { ...w, id: 'a2', merge_on: '使う', sha: 'a'.repeat(40) });
    const r2 = applyApproval(d3, mk(JSON.stringify({ id: 'a2', chose: '使わない' })), path, 'k1', now);
    ok('承認: merge_on でない答えはマージしない', r2.ok && r2.merge === false && r2.pr === 12);
    const r1 = applyApproval(d3, mk(t1), path, 'k1', now);
    const ap1 = loadApprovals(d3);
    ok('承認: 正しい記録でカードが決まる（merge_on が無ければマージしない）', r1.ok && r1.chose === '使う' && r1.merge === false && ap1.waiting.length === 0 && ap1.decided.some((x) => x.id === 'a1' && x.chose === '使う' && x.decided_at === now));
    ok('承認: 決まったカードはもう一度決められない', !applyApproval(d3, mk(t1), path, 'k1', now).ok);
    put('a4.json', { ...w, id: 'a4', merge_on: '使う', sha: 'c'.repeat(40) });
    const t4 = JSON.stringify({ id: 'a4', chose: '使う', note: ' テストを足して  から ' });
    const r4 = applyApproval(d3, mk(t4), path, 'k1', now);
    ok('条件付き: 条件はカードに残り、merge_on の答えでも自動マージしない', r4.ok && r4.note === 'テストを足して から' && r4.merge === false && loadApprovals(d3).decided.some((x) => x.id === 'a4' && x.note === 'テストを足して から'));
    const A = await import('../bin/auto.mjs');
    ok('条件付き: 記録から条件を読む（無ければ空）', A.recordNote(mk(t4)) === 'テストを足して から' && A.recordNote(mk(t1)) === '');
    { const mdir = join(d3, 'mailt'); mkdirSync(mdir, { recursive: true }); const m = A.answerMail(mdir, { id: 'a4', chose: '使う', note: 'テストを足して', merge: true, ask: 'q', to: 'P3', now });
      const b = readFileSync(join(mdir, m), 'utf8');
      ok('条件付き: 答えの mail に条件と「自動マージしていない」が入る', b.includes('**条件付き**: テストを足して') && b.includes('使う（条件: テストを足して）') && b.includes('自動マージはしていない')); }
    ok('条件付き: 待ちのカードに note は書けない・長すぎる note は通さない', A.lintApproval({ ...w, note: 'x' }, 'a1.json').length === 1 && A.lintApproval({ ...w, state: 'decided', chose: '使う', note: 'x'.repeat(201) }, 'a1.json').length === 1);
    put('a3.json', { ...w, id: 'a3', merge_on: '使う', sha: 'b'.repeat(40) });
    const r3 = applyApproval(d3, mk(JSON.stringify({ id: 'a3', chose: '使う' })), path, 'k1', now);
    ok('承認: merge_on の答えなら pr と sha を返す', r3.ok && r3.merge === true && r3.pr === 12 && r3.sha === 'b'.repeat(40));
    ok('承認待ち: merge_on は選択肢のどれかで pr が要る・sha は 40 桁', lintApproval({ ...w, merge_on: '別' }).length === 1 && lintApproval({ ...w, pr: undefined, merge_on: '使う' }).length === 1 && lintApproval({ ...w, sha: 'abc' }).length === 1);
  }
  writeFileSync(join(d3, 'registry.json'), JSON.stringify({ projects: [{ id: 'p1', threads: [{ role: 'r1', cases: ['alpha'] }, { url: 'x' }] }, { id: 'b ad' }] }));
  const rg = loadRegistry(d3);
  ok('登録の一覧: 役割の無いスレッドと id の違うプロジェクトは誤りにして、ほかは読む', rg.projects.length === 1 && rg.projects[0].name === 'p1' && rg.projects[0].threads.length === 1 && rg.errors.length === 2);
  ok('承認待ち: blocks は 1 行の文字', lintApproval({ ...w, blocks: '' }).length === 1 && lintApproval({ ...w, blocks: '問い 3' }).length === 0);
  put('bad.json', '{');
  ap = loadApprovals(d3);
  const [k3] = quiet(() => main(['approvals', '--dir', d3]));
  ok('承認待ち: 読めないファイルは誤りにして、ほかは読む', ap.errors.length === 1 && ap.decided.length === 5 && k3 === 1);
  rmSync(d3, { recursive: true, force: true });
}

// 役ごとの物差し・改善案のカード・レポートの評価
{
  const st = { decisions: [{ date: '2026-01-02', what: 'a', by: '人' }, { date: '2026-01-03', what: 'b', by: 'AI' }], waiting_human: [{ what: 'x' }], merges: [{ by: 'AI（統括）' }, { by: '人' }], rounds: { 'r-1': 2, 'r-2': 1, 'r-3': 3 }, reworks: [{ date: '2026-01-04', request: 'r-2', what: '図が違う' }], ratings: [{ date: '2026-01-05', rating: 'good' }, { date: '2026-01-06', rating: 'unclear' }] };
  const res = [{ request: 'r-1', verdict: 'pass' }, { request: 'r-2', verdict: 'pass' }, { request: 'r-3', verdict: 'fail' }];
  const aps = { waiting: [{ case: 'alpha', since: '2026-01-08' }, { case: 'other', since: '2026-01-01' }], decided: [{ case: 'alpha', since: '2026-01-01', decided_at: '2026-01-03T10:00:00Z' }] };
  const r = roleStats('alpha', st, res, aps, '2026-01-11');
  ok('物差し: 統括は 人に聞いた回数・人待ちの日数・自分で進めたマージ を数える', r.lead.asked === 2 && r.lead.waitDays === 5 && r.lead.auto === 1, JSON.stringify(r.lead));
  ok('物差し: Evaluator は 見逃し と 直して通った依頼 を数える', r.eval.missed === 1 && r.eval.retried === 2 && r.eval.fixed === 1, JSON.stringify(r.eval));
  ok('物差し: 説明者は レポートの評価 を数える', r.exp.good === 1 && r.exp.total === 2);
  const z = roleStats('alpha', {}, [], undefined, '2026-01-11');
  ok('物差し: 記録が無ければ 0', z.lead.asked === 0 && z.lead.waitDays === 0 && z.eval.missed === 0 && z.exp.total === 0);
  const w = { id: 'i1', from: 'r1', ask: '聞く', options: ['使う', '使わない'], since: '2026-01-10', state: 'waiting' };
  ok('改善案のカード: role は決まった名前だけ', lintApproval({ ...w, role: 'eval' }).length === 0 && lintApproval({ ...w, role: 'boss' }).length === 1);
  const d = { theme: 'alpha', roles: r, files: { brief: 'b', plan: 'p', status: 's' }, counts: {}, decisions: [], waiting: [], errors: [], stops: [] };
  const html = renderRoom([d], { file_base: 'https://example.com/f/', skill_dir: 'skills/auto' }, { today: '2026-01-11', approvals: { waiting: [{ ...w, role: 'eval', case: '', request: '', blocks: '', pr: null }], decided: [], errors: [] } });
  ok('ダッシュボード: Roles の節に 3 役と承認条件の数字、改善案の数、手順書へのリンクを出す', html.includes('人に聞いた 2 回') && html.includes('レポートが分かった 1 / 2 回') && html.includes('改善案 1 件') && html.includes('skills/auto/roles/evaluator.md') && html.includes('<h4>承認条件</h4>'));
}

// スレッドのステータス
{
  const t = { role: 'r1', updated: '2026-01-10', now: '図を直している' };
  ok('ステータス: 形の検査（決まったキーだけ・1 行・日付）', lintThread(t).length === 0 && lintThread({ ...t, next: '次', waiting: '返事' }).length === 0 && lintThread({ ...t, state: 'decided' }).length === 1 && lintThread({ ...t, now: 'a\nb' }).length === 1 && lintThread({ ...t, updated: '1/10' }).length === 1 && lintThread([]).length === 1);
  const d4 = mkdtempSync(join(tmpdir(), 'auto-th-'));
  mkdirSync(join(d4, 'threads'));
  writeFileSync(join(d4, 'threads', 'a.json'), JSON.stringify({ ...t, waiting: '<b>返事</b>' }));
  writeFileSync(join(d4, 'threads', 'b.json'), JSON.stringify(t));
  writeFileSync(join(d4, 'threads', 'c.json'), '{');
  const th = loadThreads(d4);
  ok('ステータス: 読めないファイルと同じ役割の 2 つ目は誤りにして、ほかは読む', th.list.length === 1 && th.errors.length === 2, JSON.stringify(th.errors));
  const [k] = quiet(() => main(['threads', '--dir', d4]));
  ok('ステータス: threads は誤りがあれば 1 で終わる', k === 1);
  const html = renderRoom([], {}, { today: '2026-01-11', registry: { projects: [{ id: 'p1', name: 'p1', threads: [{ role: 'r1', url: '', cases: [] }, { role: 'r2', url: '', cases: [] }] }] }, threads: th });
  ok('ダッシュボード: スレッドの行にステータスを出す（文字として）', html.includes('図を直している') && html.includes('承認待ち: &lt;b&gt;返事&lt;/b&gt;') && html.split('class="tstat"><div>').length === 2);
  rmSync(d4, { recursive: true, force: true });
}

// シリーズの図（道具の関係と持っていき方）
{
  const html = renderRoom([], {}, { today: '2026-01-11', series: '<svg id="ser"></svg>', seriesText: '## 関係\n- 土台は <b>1 つ</b>' });
  ok('ダッシュボード: How It Works にシリーズの図と説明を畳んで出す', html.includes('<summary>Series') && html.includes('<svg id="ser">') && html.includes('土台は &lt;b&gt;1 つ&lt;/b&gt;') && html.includes('series.graph.json'));
  ok('ダッシュボード: シリーズの図が無ければ節を出さない', !renderRoom([], {}, { today: '2026-01-11' }).includes('<summary>Series'));
}

// 登録の一覧: 並び順の印（code）と、役割・案件の区別（kind）
{
  const d5 = mkdtempSync(join(tmpdir(), 'auto-reg-'));
  writeFileSync(join(d5, 'registry.json'), JSON.stringify({ projects: [
    { id: 'b', code: 'P10', name: 'B', threads: [{ role: 'x', code: 'P10-C01', kind: 'case' }, { role: 'lead', code: 'P10-00' }, { role: 'n' }] },
    { id: 'a', code: 'P2', name: 'A', threads: [] },
    { id: 'c', name: 'C', threads: [{ role: 'bad', kind: 'other' }, { role: 'bad2', code: 'あ' }] },
  ] }));
  const rg = loadRegistry(d5);
  ok('登録の一覧: code の順に並べ（数字として）、code の無いものは後ろ', rg.projects.map((x) => x.id).join() === 'a,b,c' && rg.projects[1].threads.map((t) => t.role).join() === 'lead,x,n');
  ok('登録の一覧: kind は role（既定）か case、違う値と code の形の違いは誤り', rg.projects[1].threads[1].kind === 'case' && rg.projects[1].threads[0].kind === 'role' && rg.errors.length === 2 && rg.projects[2].threads.length === 0);
  const html = renderRoom([], {}, { today: '2026-01-11', registry: rg });
  ok('ダッシュボード: プロジェクトとスレッドに code を出し、案件のスレッドに印を付ける', html.includes('<span class="code">P2</span>A') && html.includes('<span class="c-id code">P10-C01</span>') && html.split('<span class="kind">案件</span>').length === 2 && html.includes('スレッドは未登録'));
  rmSync(d5, { recursive: true, force: true });
}

// 14. Action Required: カードの無い人待ち・済み／古いカードを畳む・案件を条件ファイルから Projects へ・レポートの .md
{
  const ap0 = (o) => ({ id: 'x', from: 'r1', case: '', request: '', ask: '聞く', options: ['はい', 'いいえ'], pr: null, merge_on: '', blocks: '', role: '', sha: '', thread: '', then: [], recommended: -1, reason: '', detail: '', sheet: '', since: '2026-01-10', ...o });
  const rg = { projects: [{ id: 'p', code: 'P1', name: 'PJ', threads: [{ role: 'r1', code: 'P1-10', kind: 'role', url: 'https://x/?thread=t1', cases: [] }, { role: 'r2', code: 'P1-20', kind: 'role', url: 'https://x/?thread=t2', cases: [] }] }], errors: [] };
  const th = { list: [
    { id: 'p1-10', role: 'r1', updated: '2026-01-10', now: 'a', next: '', waiting: 'OK がほしい' },
    { id: 'p1-20', role: 'r2', updated: '2026-01-10', now: 'b', next: '', waiting: 'マージの返事' },
    { id: 'p1-30', role: 'r3', updated: '2026-01-10', now: 'c', next: '', waiting: 'なし（CI は停止中）' },
    { id: 'p1-c05', role: 'r5', updated: '2026-01-10', now: 'd', next: '', waiting: '' },
  ], errors: [] };
  // r1 はカードがある（スレッドの URL で指す）ので出さない。r2 だけ仮のカードになる。「なし」と空は出さない
  const ap = { waiting: [ap0({ from: '別の名前', thread: 'https://x/?thread=t1' })], decided: [], errors: [] };
  const tw = threadWaits({ today: '2026-01-11', approvals: ap, registry: rg, threads: th });
  ok('カードの無い人待ち: カードが指しているスレッドと「なし」は出さず、残りを code とプロジェクト付きで出す', tw.length === 1 && tw[0].role === 'r2' && tw[0].code === 'P1-20' && tw[0].project === 'PJ' && tw[0].url === 'https://x/?thread=t2');
  { // 賞味期限: 3 日より古い人待ちは Action Required から外し、old=true（System Issues）側にだけ出る
    const t4 = threadWaits({ today: '2026-01-14', approvals: ap, registry: rg, threads: th });
    const o4 = threadWaits({ today: '2026-01-14', approvals: ap, registry: rg, threads: th }, true);
    ok('カードの無い人待ち: 3 日を過ぎた人待ちは Action Required から外し、古い側にだけ出す', t4.length === 0 && o4.length === 1 && o4[0].code === 'P1-20' && threadWaits({ today: '2026-01-13', approvals: ap, registry: rg, threads: th }).length === 1, JSON.stringify([t4, o4]));
  }
  { // 2026-11-30: 決まったカードを waiting に書いたままの人待ち・古い一覧の写し（live）の入力待ちは出さない
    const th2 = { list: [{ id: 'p1-20', role: 'r2', updated: '2026-01-10', now: 'b', waiting: 'マージの返事（カード zz-1）' }], errors: [] };
    const apd = { waiting: [], decided: [ap0({ id: 'zz-1', state: 'decided', thread: 'https://x/?thread=other' })], errors: [] };
    ok('カードの無い人待ち: waiting のカードが決まっていれば出さない', threadWaits({ today: '2026-01-11', approvals: apd, registry: rg, threads: th2 }).length === 0 && threadWaits({ today: '2026-01-11', approvals: { waiting: [], decided: [], errors: [] }, registry: rg, threads: th2 }).length === 1);
    const apm = { waiting: [ap0({ id: 'zz-1', pr: 77, thread: 'https://x/?thread=other' })], decided: [], errors: [] };
    ok('カードの無い人待ち: waiting のカードの PR がマージ済みなら出さない', threadWaits({ today: '2026-01-11', approvals: apm, registry: rg, threads: th2, merged: [77] }).length === 0);
    const empty = { list: [], errors: [] }; const none = { waiting: [], decided: [], errors: [] };
    const lv = (d) => ({ at: `${d}T10:00`, threads: { t2: 'blocked' }, ats: { t2: d } });
    ok('入力待ち（live）: 2 日以内の写しだけ信じ、古い写しの blocked で仮の人待ちを出さない', threadWaits({ today: '2026-01-11', approvals: none, registry: rg, threads: empty, live: lv('2026-01-10') }).length === 1 && threadWaits({ today: '2026-01-11', approvals: none, registry: rg, threads: empty, live: lv('2026-01-01') }).length === 0);
    const lvc = { ...lv('2026-01-10'), info: { t2: { title: 'r2', at: '2026-01-10T11:00:00Z' } } };
    const thc = (c, w = '') => ({ list: [{ id: 'p1-20', role: 'r2', updated: '2026-01-10', now: 'b', waiting: w, clear_at: c }], errors: [] });
    ok('入力待ち（live）: スレッドが最後の動きより後に clear_at（人を待っていない）を書けば出さない（2026-12-08）', threadWaits({ today: '2026-01-11', approvals: none, registry: rg, threads: thc('2026-01-10T12:00Z'), live: lvc }).length === 0 && threadWaits({ today: '2026-01-11', approvals: none, registry: rg, threads: thc('2026-01-10T10:00Z'), live: lvc }).length === 1 && threadWaits({ today: '2026-01-11', approvals: none, registry: rg, threads: thc('2026-01-10T12:00Z', '何か待ち'), live: lvc }).length === 1 && lintThread({ role: 'x', updated: '2026-01-11', now: 'y', clear_at: 'きのう' }).length === 1);
    const dl = join(TMP, 'live-new'); mkdirSync(join(dl, 'threads'), { recursive: true }); writeFileSync(join(dl, 'live.json'), JSON.stringify({ at: '2026-01-05T10:00', threads: { aaaaaa111: 'blocked', cccccc333: 'blocked' } })); writeFileSync(join(dl, 'threads', 'p1-00.json'), JSON.stringify({ role: 'P1 統括', updated: '2026-01-11', now: 'x', live: { aaaaaa111: 'done' } })); writeFileSync(join(dl, 'threads', 'p1-01.json'), JSON.stringify({ role: 'P1 古い', updated: '2026-01-01', now: 'x', live: { cccccc333: 'working' } }));
    const l2 = loadLive(dl, loadThreads(dl));
    ok('loadLive: 鍵ごとに新しい写しが勝ち、写した日を ats に持つ', l2.threads.aaaaaa111 === 'done' && l2.ats.aaaaaa111 === '2026-01-11' && l2.threads.cccccc333 === 'blocked' && l2.ats.cccccc333 === '2026-01-05', JSON.stringify(l2));
  }
  const h = renderRoom([], {}, { today: '2026-01-11', approvals: ap, registry: rg, threads: th });
  // 2026-12-06: ボタンの無い人待ちは System Issues（nocard）へ回す。2026-12-22 人「ダッシュボードしか見ない」: Action Required にも「人の返事待ち」で出して数える
  ok('カードの無い人待ち: Action Required に「人の返事待ち」で出して数え、System Issues にも「ボタンの無い人待ち」として出す', h.includes('data-elsewhere="thread-nocard"') && /Action Required<\/div><div class="v">2</.test(h) && audit({ now: '2026-01-11T12:00:00Z', today: '2026-01-11', approvals: ap, registry: rg, threads: th, patrol: { last_run: '2026-01-11T11:00:00Z', records: [] } }).some((x) => x.kind === 'nocard' && /マージの返事/.test(x.what)));
  // 畳む: 試しのカード・マージ済みの PR（一覧から・案件の merges から）・7 日以上前
  const ws = [ap0({ id: 'test-a' }), ap0({ id: 'b', pr: 11 }), ap0({ id: 'c', pr: 12, case: 'k' }), ap0({ id: 'd', since: '2026-01-01' }), ap0({ id: 'e', pr: 13 })];
  const f = foldApprovals(ws, '2026-01-11', [11]);
  ok('カードを畳む: 試し・マージ済みだけ畳む。7 日以上前のカードは畳まずに待ちの日数を付ける', f.active.map((a) => a.id).join() === 'c,d,e' && f.stale.map((a) => a.id).join() === 'test-a,b' && f.stale[1].why.includes('#11') && f.active[1].age === 10);
  const dk = { theme: 'k', files: { brief: 'k/brief.yaml', plan: 'k/plan.json', status: 'k/status.json' }, goal: 'g', enabled: true, state: 'go', errors: [], stops: ['enabled が false です（人が止めています）'], notes: [], waiting: [], unresolved: 0, updated: '', brief: { project: 'P1' }, done: 0, total: 0, report: '', recent: [{ date: '2026-01-10', text: 'マージ #12', pr: 12 }], graph: null, counts: {}, proc: null, decisions: [], now: [] };
  const h2 = renderRoom([dk], {}, { today: '2026-01-11', approvals: { waiting: ws, decided: [], errors: [] }, registry: rg, merged: [11] });
  ok('カードを畳む: 案件の merges にある PR も済み。畳んだカードは「済み・古いカード」にまとめ、数に入れない（人が止めた案件も数えない）', h2.includes('答え済み・マージ済みのカード 3 件') && /Action Required<\/div><div class="v">2</.test(h2) && h2.includes('data-approval="e"') && h2.includes('10 日待ち') && h2.indexOf('id="answered"') > h2.indexOf('id="turn"') && !h2.slice(h2.indexOf('id="turn"'), h2.indexOf('id="cases"')).includes('答え済み・マージ済みのカード') && !h2.includes('enabled が false'));
  { // 回帰（2026-12-06）: waiting_human に card がある案件の行は、ボタン付きのカード 1 枚だけ。カードが待ちなら Action Required は開き、組も開く
    const dq = { ...dk, theme: 'q', enabled: true, stops: [], brief: { project: 'P1' }, recent: [], waiting: [{ ask: 'Q5 体積の線をどうするか', options: [], request: '', card: 'vol' }] };
    const card = ap0({ id: 'vol', ask: '体積の線を 1e-5 にするか', case: 'q', since: '2026-01-10' });
    const hq = renderRoom([dq], {}, { today: '2026-01-11', approvals: { waiting: [card], decided: [], errors: [] }, registry: rg });
    ok('回帰: waiting_human に card がある案件の行は出さず、ボタン付きのカード 1 枚だけ', hq.split('data-approval="vol"').length === 2 && !hq.includes('Q5 体積の線') && /Action Required<\/div><div class="v">1</.test(hq) && arMissing(hq, [card]).length === 0 && hq.includes('track-legend'));
    const ht = humanTurns({ today: '2026-01-11', approvals: { waiting: [], decided: [], errors: [] }, registry: rg, data: [dq] });
    ok('回帰: カードが無く選択肢も無い案件の人待ちは Action Required に数えず、ボタン無しとして分ける', ht.n === 0 && ht.noButton.length === 1 && ht.noButton[0].kind === 'case');
    ok('検査: カードが Action Required に無い・閉じた節にある・済みの束にあるときは arMissing が拾う', arMissing('<section id="turn"><details class="sec" data-fold="turn">x</details></section>', [card]).join() === 'vol' && arMissing(hq.replace('data-approval="vol"', 'data-x'), [card]).join() === 'vol' && arMissing('<section id="turn"><details class="sec" data-fold="turn" open><details class="row proj prj" id="ar-P1"><summary>s</summary><div data-approval="vol"></div></details></details></section>', [card]).join() === 'vol');
  }
  ok('カードを畳む: 要約の件数も同じ', roomSummary({ today: '2026-01-11', approvals: { waiting: ws, decided: [], errors: [] }, registry: rg, data: [dk], merged: [11] }).text.includes('## Action Required 2 件'));
  // Projects: 条件ファイルの project: と threads:
  const cs = [
    { ...dk, theme: 'a1', brief: { project: 'P1', threads: ['P1-10', 'P1-C05', 'P1-C09'] }, recent: [] },
    { ...dk, theme: 'a2', brief: { project: 'p' }, recent: [] },
    { ...dk, theme: 'a3', brief: {}, recent: [] },
  ];
  const w = withCases(rg, cs, th.list);
  const pj = w.projects[0];
  ok('Projects: 一覧にあるスレッドへ付け、無いスレッドは code と（ステータスの役割名か）案件名で足す', pj.threads.find((t) => t.code === 'P1-10').cases.includes('a1') && pj.threads.find((t) => t.code === 'P1-C05').role === 'r5' && pj.threads.find((t) => t.code === 'P1-C09').role === 'a1' && pj.threads.map((t) => t.code).join() === 'P1-10,P1-20,P1-30,P1-C05,P1-C09');
  ok('Projects: registry に無いスレッドも、ステータス（p<N>-<名>.json）があれば P<N> の下に出す（承認条件なし＝すべて聞く）', pj.threads.find((t) => t.code === 'P1-30')?.role === 'r3' && pj.threads.find((t) => t.code === 'P1-30').auto === true && !pj.threads.find((t) => t.code === 'P1-30').rules);
  ok('lintThread: url は https の 1 行だけ', !lintThread({ role: 'r', updated: '2026-01-01', now: 'a', url: 'https://x/?thread=t' }).length && lintThread({ role: 'r', updated: '2026-01-01', now: 'a', url: 'javascript:x' }).length === 1);
  ok('Projects: スレッドを書かない案件はプロジェクトの直下、project の無い案件は未設定。元の一覧は変えず、何度かけても同じ', pj.cases.join() === 'a2' && w.unset.join() === 'a3' && rg.projects[0].threads.length === 2 && JSON.stringify(withCases(w, cs, th.list).projects) === JSON.stringify(w.projects));
  const h3 = renderRoom(cs, { report_md: 'https://v.example/pub/research' }, { today: '2026-01-11', registry: rg, threads: th });
  ok('Projects: 「プロジェクト未設定」に project: を足す案内を出し、RESEARCH 欄と「未登録」は出さない', h3.includes('プロジェクト未設定') && h3.includes('project: &lt;プロジェクトの code&gt;') && !h3.includes('RESEARCH') && !h3.includes('未登録') && h3.includes('<span class="c-id code">P1-C09</span>'));
  const h4 = renderRoom([{ ...cs[0], report: 'docs/research/a1/index.md' }, { ...cs[1], report: 'docs/x.html' }], { report_md: 'https://v.example/pub/research', file_base: 'https://g.example/blob/' }, { today: '2026-01-11', registry: rg, threads: th });
  ok('レポート: 入口が .md なら report_md ＋案件名/ へ、ほかはファイルへ', h4.includes('href="https://v.example/pub/research/a1/"') && h4.includes('href="https://g.example/blob/docs/x.html"'));
  ok('条件ファイル: project と threads を読み・検査し・書き戻す', (() => { const b = parseBrief(`${briefToYaml({ ...b0, project: 'P3', threads: ['P3-C01', 'P3-C02'] })}`); const l1 = lint(b, plan(), status(), '2026-01-10'); const l2 = lint({ ...b, threads: 'P3' }, plan(), status(), '2026-01-10'); return b.project === 'P3' && b.threads.join() === 'P3-C01,P3-C02' && !l1.errors.length && l2.errors.some((e) => e.includes('threads')); })());
  // レポートの .md → HTML（同じフォルダの .md は .html へ、絵は写す）
  const md = mdToHtml('# 題\n\n| a | b |\n|---|---|\n| [q1](q1.md) | **太** |\n\n- 一\n- 二 `c<d>`\n\n![図](fig.png)\n\n<script>x</script>', (hh) => hh.replace(/^q1\.md$/, 'q1.html'));
  ok('レポート: 表・太字・箇条書き・コード・画像を読み、.md のリンクを書き換え、生の HTML は字にする', md.html.includes('<a href="q1.html">q1</a>') && md.html.includes('<b>太</b>') && md.html.includes('<li>二 <code>c&lt;d&gt;</code></li>') && md.html.includes('<img src="fig.png"') && md.html.includes('&lt;script&gt;'));
  const d6 = mkdtempSync(join(tmpdir(), 'auto-rep-')); const cwd = process.cwd();
  try {
    process.chdir(d6);
    mkdirSync('auto/k1', { recursive: true }); mkdirSync('docs/k1/img', { recursive: true }); mkdirSync('auto/k2', { recursive: true });
    writeFileSync('auto/k1/brief.yaml', 'goal: g\nreport: { entry: docs/k1/index.md, forms: [doc] }\n');
    writeFileSync('auto/k2/brief.yaml', 'goal: g\nreport: { entry: docs/k2/index.html, forms: [doc] }\n');
    writeFileSync('docs/k1/index.md', '# 入口\n\n## 要約\n[詳しく](q1.md#a) ![](img/f.svg)\n');
    writeFileSync('docs/k1/q1.md', '# Q1\n本文 [戻る](index.md)\n');
    writeFileSync('docs/k1/img/f.svg', '<svg/>'); writeFileSync('docs/k1/note.py', 'x');
    writeFileSync('auto/room.json', JSON.stringify({ page_base: 'https://v.example/room/', title: 'DB' }));
    const [res, log] = quiet(() => main(['reports', '--dir', 'auto', '--out', 'site/pub/research']));
    const idx = readFileSync('site/pub/research/k1/index.html', 'utf8'); const q1 = readFileSync('site/pub/research/k1/q1.html', 'utf8');
    ok('reports: 入口の .md を index.html に、ほかの .md を <名前>.html にし、絵を写し、ダッシュボードと案件のページへ戻れる', res === 0 && idx.includes('href="q1.html#a"') && idx.includes('src="img/f.svg"') && q1.includes('href="index.html"') && readFileSync('site/pub/research/k1/img/f.svg', 'utf8') === '<svg/>' && idx.includes('href="https://v.example/room/"') && idx.includes('href="https://v.example/room/k1/"') && idx.includes('<h1>入口</h1>') && !existsSync('site/pub/research/k1/note.py') && !existsSync('site/pub/research/k2') && log.includes('k1'));
  } finally { process.chdir(cwd); rmSync(d6, { recursive: true, force: true }); }
}

// 15. 見回りと止まり（AI 側）・Action Required をプロジェクト › スレッドで組にする
{
  const R = 'replies/approvals/20260111T010203Z_c1.md';
  ok('記録: ファイル名から時刻とカードの id を読む（approvals の下だけ）', recordAt(R) === '2026-01-11T01:02:03Z' && recordCard(R) === 'c1' && recordCard('replies/sheet_x/20260111T010203Z_reply.md') === '' && recordAt('x/y.md') === '');
  let m = mergePatrol({ records: [] }, [{ path: R }, { path: 'a/20260111T020000Z_reply.md', at: '2026-01-11T02:00:00Z' }, { path: '../x.md', at: '2026-01-11T00:00:00Z' }, { path: 'nope.md' }], '2026-01-11T03:00:00Z');
  ok('見回り: 記録を足し（時刻が無ければファイル名から）、読めないものは誤りにし、last_run を今にする', m.added === 2 && m.errors.length === 2 && m.patrol.last_run === '2026-01-11T03:00:00Z' && m.patrol.records.every((r) => r.seen === '2026-01-11T03:00:00Z' && r.handed === null && r.to === null) && m.patrol.records[0].at === '2026-01-11T01:02:03Z');
  const m2 = mergePatrol(m.patrol, [{ path: R }], '2026-01-11T05:00:00Z');
  ok('見回り: 前からある記録は足さず、読んだ時刻（seen）も変えない', m2.added === 0 && m2.patrol.records.length === 2 && m2.patrol.records[0].seen === '2026-01-11T03:00:00Z' && m2.patrol.last_run === '2026-01-11T05:00:00Z');
  const h = handPatrol(m2.patrol, R, 'P1-10', '2026-01-11T05:10:00Z');
  ok('見回り: 渡した印（handed・to）。無い記録と code でない宛先は誤り', h.patrol.records[0].handed === '2026-01-11T05:10:00Z' && h.patrol.records[0].to === 'P1-10' && !!handPatrol(m2.patrol, 'x.md', 'P1-10', 'n').error && !!handPatrol(m2.patrol, R, 'あ', 'n').error);
  ok('見回り: 渡して 30 日たった記録は落とす', mergePatrol(h.patrol, [], '2026-02-20T00:00:00Z').patrol.records.length === 1);

  // 写しの確かめ（2026-11-30）: 元が変わらない日は誤警報を出さず、確かめが止まった・追いついていないときだけ止まり
  {
    const L = markLedger({ last_run: 'x', records: [] }, 'assets', '67b9c26aaa', '67b9c26', '2026-01-11T05:00:00Z').patrol;
    const lap = (now, l = L) => audit({ patrol: { ...l, last_run: now }, now, approvals: { waiting: [], decided: [] } }).filter((x) => x.kind === 'ledger');
    ok('写しの確かめ: 一致して確かめたばかりなら止まりなし（写した時刻が古くても）', lap('2026-01-11T06:00:00Z').length === 0 && sameSha('67b9c26aaa', '67b9c26') && !sameSha('67b9c26', '8362723'));
    ok('写しの確かめ: 確かめが 3 時間を超えて止まったら止まり', lap('2026-01-11T09:00:00Z').length === 1);
    const bad = markLedger({ records: [] }, 'secretary', 'b3f04d1', '1d2614e', '2026-01-11T05:00:00Z').patrol;
    ok('写しの確かめ: 写しを起こした直後（1 時間以内）の違いは止まりにしない', lap('2026-01-11T05:10:00Z', bad).length === 0);
    const bad2 = markLedger(bad, 'secretary', 'b3f04d1', '1d2614e', '2026-01-11T06:30:00Z').patrol;
    ok('写しの確かめ: 同じ元のまま 1 時間を超えて違えば止まり（最初に見た時刻から数える）', bad2.ledgers.secretary.behind === '2026-01-11T05:00:00Z' && lap('2026-01-11T06:30:00Z', bad2).length === 1);
    {
      const A = markLedger({ records: [] }, 'assets', '67b9c26', '67b9c26', '2026-01-11T05:00:00Z', { label: '資産台帳', source_at: '2026-01-10T08:00:00Z', input_at: '2026-01-11T03:00:00Z' }).patrol;
      const n = ledgerNote(A.ledgers, '2026-01-11T05:00:00Z');
      ok('確認時刻: 3 つの時刻と判定（入力元が 2 時間より新しければ「元に反映されていない」）', /最後に確かめた時刻: 2026-01-11T05:00:00Z/.test(n) && /元のコミット: 2026-01-10T08:00:00Z 67b9c26/.test(n) && /入力元の最終更新: 2026-01-11T03:00:00Z/.test(n) && /判定: 元に反映されていない/.test(n));
      const B = markLedger({ records: [] }, 'assets', '67b9c26', '67b9c26', '2026-01-11T05:00:00Z', { source_at: '2026-01-10T08:00:00Z', input_at: '2026-01-10T07:00:00Z' }).patrol;
      ok('確認時刻: 変化がないだけなら正常', /判定: 正常（写した時刻が古くても/.test(ledgerNote(B.ledgers, '2026-01-11T05:00:00Z')) && /判定: 写しが止まっている/.test(ledgerNote(B.ledgers, '2026-01-11T09:00:00Z')));
    }
    ok('写しの確かめ: 追いつけば behind は消える', !markLedger(bad2, 'secretary', 'b3f04d1', 'b3f04d1', '2026-01-11T07:00:00Z').patrol.ledgers.secretary.behind);
    ok('写しの確かめ: patrol.json の書き直しで ledgers が残る', mergePatrol(L, [], '2026-01-11T07:00:00Z').patrol.ledgers.assets.copied === '67b9c26' && !!markLedger({}, 'a b', 'x', '', 'n').error);
  }

  // やりとりの物差し（2026-11-30 lead_mail_20261130）: 未読 3 時間・返事なし 3 日・受け取り箱の起きた記録 14 時間・鳴らし忘れは 1 時間で 1 回鳴らし直す
  {
    const d = mkdtempSync(join(tmpdir(), 'mail-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true }); mkdirSync(join(d, 'mail', 'S'), { recursive: true });
    writeFileSync(join(d, 'mail', 'P3', 'a.md'), '---\nto: P3\nfrom: P0\nstatus: open\ndate: 2026-01-10\nat: 2026-01-10T00:10:00Z\n---\n# 問い\n');
    writeFileSync(join(d, 'mail', 'P3', 'b.md'), '---\nto: P3\nfrom: P0\nstatus: done\ndate: 2026-01-01\n---\n# 済み\n');
    writeFileSync(join(d, 'mail', 'P3', 'c.md'), '---\nto: P3\nfrom: secretary\nkind: notice\nstatus: open\ndate: 2026-01-10\nat: 2026-01-10T00:10:00Z\n---\n# 知らせ\n');
    const reg = { projects: [{ code: 'P3', bell: 2219, threads: [] }, { code: 'P0', threads: [] }, { code: 'P5', bell: { type: 'none', every_min: 15 }, threads: [] }] };
    const m = openMailOf(d, reg);
    const lap = (now, k = 'mail', mm = m, seen = {}) => audit({ mail: mm, seen, now, patrol: { last_run: now, records: [] }, approvals: { waiting: [], decided: [] } }).filter((x) => x.kind === k);
    ok('未読: open だけ数え、15 分までは止まりにしない', m.length === 2 && lap('2026-01-10T00:25:00Z').length === 0);
    ok('未読: 15 分を超えたら宛先のプロジェクトの止まり（分で書く）', lap('2026-01-10T00:30:00Z').length === 2 && lap('2026-01-10T00:30:00Z')[0].project === 'P3' && /20 分読まれていない/.test(lap('2026-01-10T00:30:00Z')[0].what));
    ok('呼び鈴の型: 数は GitHub の PR・none は鳴らさない・無ければ null', bellOf(reg.projects[0]).pr === 2219 && bellOf(reg.projects[2]).type === 'none' && bellOf(reg.projects[1]) === null && bellOf({ bell: { type: 'github-pr', pr: '7' } }).pr === 7);
    const r1 = mailRing(m, { mail: { rung: {} } }, reg, '2026-01-10T00:40:00Z');
    const r2 = mailRing(m, { mail: { rung: {} } }, reg, '2026-01-10T01:20:00Z');
    ok('鳴らし忘れ: 1 時間までは鳴らさない・過ぎたら宛先の呼び鈴を 1 つ', r1.ring.length === 0 && r2.ring.length === 1 && r2.ring[0].bell === 2219 && r2.files.length === 2);
    ok('鳴らし忘れ: 一度鳴らし直した依頼はもう鳴らさない', mailRing(m, { mail: { rung: Object.fromEntries(r2.files.map((f) => [f, 'x'])) } }, reg, '2026-01-10T05:00:00Z').ring.length === 0);
    ok('鳴らし忘れ: 呼び鈴の無い宛先（運用・ローカル）は鳴らさない', mailRing([{ project: 'P0', file: 'mail/P0/x.md', status: 'open', since: '2026-01-10T00:00:00Z' }, { project: 'P5', file: 'mail/P5/x.md', status: 'open', since: '2026-01-10T00:00:00Z' }], {}, reg, '2026-01-10T05:00:00Z').ring.length === 0);
    const done = markMailRead(d, 'P3', '2026-01-10T01:00:00Z');
    const after = loadMail(d, 'P3');
    ok('読んだ印: 依頼は read・知らせは done・read_at が付く', done.length === 2 && after.find((x) => x.file.endsWith('a.md')).status === 'read' && after.find((x) => x.file.endsWith('c.md')).status === 'done' && after.find((x) => x.file.endsWith('a.md')).read_at === '2026-01-10T01:00:00Z');
    ok('起きた記録: _seen.json に残り、14 時間途切れたら止まり', seenOf(d, reg).P3 === '2026-01-10T01:00:00Z' && lap('2026-01-10T14:00:00Z', 'inbox', [], seenOf(d, reg)).length === 0 && lap('2026-01-10T15:30:00Z', 'inbox', [], seenOf(d, reg)).length === 1);
    const m2 = openMailOf(d, reg);
    ok('返事なし: read のまま 3 日で止まり（知らせは数えない）', m2.length === 1 && lap('2026-01-12T00:00:00Z', 'mailslow', m2).length === 0 && lap('2026-01-13T02:00:00Z', 'mailslow', m2).length === 1 && lap('2026-01-13T02:00:00Z', 'mail', m2).length === 0);
    writeFileSync(join(d, 'mail', 'S', 'r.md'), '---\nto: S\nfrom: P3\nkind: reply\nstatus: open\ndate: 2026-01-10\nat: 2026-01-10T02:00:00Z\n---\n# 伝言は直した\n');
    const sm = secretaryMailOf(d, '2026-01-10T03:00:00Z');
    ok('秘書: 伝言の行方（知らせ c は済み）と秘書への返事', sm.sent.length === 1 && sm.sent[0].status === 'done' && sm.replies.length === 1 && secretaryMailOf(d, '2026-01-20T00:00:00Z').replies.length === 0);
    ok('patrol.json: 鳴らし直した記録が書き直しで残る', mergePatrol({ records: [], mail: { rung: { 'mail/P3/a.md': '2026-01-10T01:00:00Z' } } }, [], '2026-01-10T02:00:00Z').patrol.mail.rung['mail/P3/a.md'] === '2026-01-10T01:00:00Z');
    rmSync(d, { recursive: true, force: true });
  }

  // 英語の名前（2026-11-29 english_names_20261129）: code が鍵。旧名（label・aliases）のカード・ステータスも同じスレッドに届く
  {
    const en = { projects: [{ id: 'ops', code: 'P0', name: 'tazuna-ops', label: 'tazuna 運用', cases: [], threads: [{ role: 'hub-duty', label: 'hub 当番', aliases: ['当番'], code: 'P0-10', kind: 'role', url: 'https://x/c/Z?thread=hd', cases: [] }] }], errors: [] };
    const t = en.projects[0].threads[0];
    ok('英語の名前: role・label・aliases のどれでも同じスレッド', namesOf(t).join('|') === 'hub-duty|hub 当番|当番' && isNamed(t, 'hub 当番') && isNamed(t, 'hub-duty') && !isNamed(t, 'hub'));
    ok('英語の名前: カードの from は旧名でも code 入りでも届き、別の code には届かない', fromThread({ from: 'hub 当番' }, t) && fromThread({ from: 'P0-10 なにか' }, t) && !fromThread({ from: 'P0-1' }, t) && !fromThread({ from: 'P0-100 x' }, t));
    ok('英語の名前: ステータスはファイル名の code か名前で当たる', statusOfThread({ id: 'p0-10', role: '別名' }, t) && statusOfThread({ id: 'x', role: 'hub 当番' }, t) && !statusOfThread({ id: 'x', role: 'y' }, t));
    ok('英語の名前: 置き場所は旧名でも同じスレッド', placeOf({ role: 'hub 当番' }, en).tcode === 'P0-10' && placeOf({ role: 'hub-duty' }, en).tcode === 'P0-10');
    const th = { list: [{ id: 'p0-10', role: 'hub-duty', updated: '2026-01-10', waiting: '答えて（カード a1）' }] };
    ok('英語の名前: 旧名のカードがあれば、改名後のステータスの人待ちを二重に出さない', threadWaits({ today: '2026-01-11', approvals: { waiting: [{ from: 'hub 当番' }], decided: [] }, registry: en, threads: th }).length === 0 && threadWaits({ today: '2026-01-11', approvals: { waiting: [], decided: [] }, registry: en, threads: th }).length === 1);
    const os = opsStatus({ duties: [{ id: 'hub-duty', project: 'P0', thread: 'P0-10', role: 'hub 当番', cron: '0 * * * *', prompt: 'x.md', seen: 'thread:hub 当番', what: '', max_gap_h: 0 }] }, { threads: th, registry: en, now: '2026-01-10T12:00:00Z', patrol: {} });
    ok('英語の名前: 当番の表の thread:<旧名> は改名後のステータスを読む', os[0].seen === '2026-01-10', JSON.stringify(os));
  }
  const card = (o) => ({ id: 'c1', from: 'r1', case: '', request: '', ask: '聞く', options: ['はい'], pr: null, merge_on: '', blocks: '', role: '', sha: '', thread: '', then: [], recommended: -1, reason: '', detail: '', sheet: '', since: '2026-01-11', ...o });
  const rg = { projects: [
    { id: 'p1', code: 'P1', name: 'PJ1', cases: [], threads: [{ role: 'r1', code: 'P1-10', kind: 'role', url: 'https://x/c/A?thread=aaaaaa1', cases: [] }, { role: 'r2', code: 'P1-20', kind: 'role', url: 'https://x/c/A?thread=bbbbbb2', cases: ['k1'] }] },
    { id: 'p2', code: 'P2', name: 'PJ2', cases: ['k2'], threads: [{ role: 'lead', code: 'P2-00', kind: 'role', url: 'https://x/c/B', cases: [] }] },
  ], errors: [] };
  ok('置き場所: URL・役割・from の code・案件の順で探し、分からなければプロジェクトだけ（URL の ? の前・案件）か null', placeOf({ url: 'https://x/c/A?thread=bbbbbb2' }, rg).tcode === 'P1-20' && placeOf({ role: 'r1' }, rg).tcode === 'P1-10' && placeOf({ from: 'P1-20 なにか' }, rg).tcode === 'P1-20' && placeOf({ case: 'k1' }, rg).tcode === 'P1-20' && placeOf({ url: 'https://x/c/B?thread=zzz' }, rg).pcode === 'P2' && placeOf({ url: 'https://x/c/B?thread=zzz' }, rg).tcode === '' && placeOf({ case: 'k2' }, rg).pcode === 'P2' && placeOf({ role: '?' }, rg) === null);
  // 2026-11-29: P0 の hub 当番の URL が一時的に P3 のチャンネルを指し、P3 統括のカードが P0 に出た
  const rgx = { projects: [
    { id: 'p0', code: 'P0', name: 'PJ0', cases: [], threads: [{ role: 'P0 統括', code: 'P0-00', kind: 'role', cases: [] }, { role: 'hub', code: 'P0-10', kind: 'role', url: 'https://x/c/C?thread=hub1', cases: [] }] },
    { id: 'p3', code: 'P3', name: 'PJ3', cases: [], threads: [{ role: '統括', code: 'P3-00', kind: 'role', url: 'https://x/c/C', cases: [] }, { role: 'r', code: 'P3-10', kind: 'role', url: 'https://x/c/C?thread=t1', cases: [] }] },
  ], errors: [] };
  ok('置き場所: 未登録のスレッドのカードは、from のプロジェクト番号（P3 統括）かチャンネルの統括のプロジェクトへ（登録の順で前のプロジェクトへ吸われない）', placeOf({ url: 'https://x/c/C?thread=new', role: 'P3 統括', from: 'P3 統括' }, rgx).pcode === 'P3' && placeOf({ url: 'https://x/c/C?thread=new', role: 'x', from: 'x' }, rgx).pcode === 'P3');
  const cc = crossChannel(rgx);
  ok('登録の検査: 別プロジェクトのチャンネルを指すスレッドの URL を見つけ、System Issues（link）に出す', cc.length === 1 && cc[0].t.code === 'P0-10' && audit({ registry: rgx, now: '2026-11-29T00:00:00Z' }).some((x) => x.kind === 'link' && x.thread === 'P0-10' && x.project === 'P0') && crossChannel(rg).length === 0);
  const gs = groupByPlace([{ n: 1, place: null }, { n: 2, place: placeOf({ role: 'r2' }, rg) }, { n: 3, place: placeOf({ case: 'k2' }, rg) }, { n: 4, place: placeOf({ role: 'r1' }, rg) }, { n: 5, place: placeOf({ role: 'r2' }, rg) }], rg);
  ok('組: プロジェクトとスレッドは登録の順、組の中は渡した順、その他は最後', gs.map((g) => `${g.code || g.name}:${g.count}`).join() === 'P1:3,P2:1,その他:1' && gs[0].threads.map((t) => `${t.code}=${t.items.map((x) => x.n).join('')}`).join() === 'P1-10=4,P1-20=25');

  const th = { list: [{ id: 'p1-10', role: 'r1', updated: '2026-01-09', now: 'a', next: '', waiting: '' }, { id: 'p1-20', role: 'r2', updated: '2026-01-10', now: 'b', next: '', waiting: '' }], errors: [] };
  const base = { registry: rg, threads: th, approvals: { waiting: [card()], decided: [] }, data: [], live: { threads: {} } };
  const kinds = (xs) => xs.map((x) => x.kind).sort().join();
  ok('止まり: カードやステータスを使っているのに patrol.json が無ければ「見回りが止まっている」', kinds(audit({ ...base, now: '2026-01-11T10:00:00Z', patrol: { last_run: '', records: [] } })) === 'patrol' && audit({ registry: rg, now: '2026-01-11T10:00:00Z' }).length === 0);
  const pt = (o) => ({ last_run: '2026-01-11T08:00:00Z', records: [], ...o });
  ok('止まり: カードの thread と登録の URL が違えば「リンク切れの疑い」（役割ごとに一番新しいカードで比べる）', (() => {
    const R = (u) => ({ projects: [{ id: 'X', code: 'X', name: 'X', threads: [{ code: 'X-10', role: '係', url: u }] }] });
    const card = (id, since, th) => ({ id, from: '係', ask: '問い', options: ['a'], since, thread: th, state: 'waiting' });
    const good = 'https://h.example/project/chan_A?thread=cmsg_A1'; const old = 'https://h.example/project/chan_A?thread=cmsg_A0';
    const one = (u, cards) => audit({ registry: R(u), approvals: { waiting: cards, decided: [] }, patrol: { last_run: '2026-01-11T09:00:00Z', records: [] }, now: '2026-01-11T10:00:00Z' }).filter((x) => x.kind === 'link').length;
    return one('https://h.example/project/chan_B?thread=cmsg_B1', [card('c1', '2026-01-10', good)]) === 1 && one(good, [card('c0', '2026-01-01', old), card('c1', '2026-01-10', good)]) === 0;
  })());
  ok('止まり: 見回りは 5 時間まで止まりにしない', audit({ ...base, now: '2026-01-11T12:59:00Z', patrol: pt() }).length === 0 && kinds(audit({ ...base, now: '2026-01-11T13:01:00Z', patrol: pt() })) === 'patrol');
  const rec = { path: R, at: '2026-01-11T07:00:00Z', seen: '2026-01-11T08:00:00Z', handed: null, to: null };
  let a = audit({ ...base, now: '2026-01-11T10:30:00Z', patrol: pt({ last_run: '2026-01-11T10:00:00Z', records: [rec] }) });
  ok('止まり: 読んで 2 時間渡していない記録と、押されて 2 時間たっても待ちのカードを出し、カードの置き場所（スレッド）に付ける', kinds(a) === 'unapplied,unhanded' && a.every((x) => x.thread === 'P1-10' && x.project === 'P1') && a.find((x) => x.kind === 'unapplied').who === 'CI');
  a = audit({ ...base, now: '2026-01-11T09:30:00Z', patrol: pt({ last_run: '2026-01-11T09:00:00Z', records: [{ ...rec, at: '2026-01-11T08:00:00Z', handed: '2026-01-11T08:10:00Z', to: 'P1-10' }] }) });
  ok('止まり: 渡した記録・押して 2 時間以内のカードは出さない', a.length === 0);
  a = audit({ ...base, approvals: { waiting: [card({ since: '2026-01-12' })], decided: [] }, now: '2026-01-12T10:30:00Z', patrol: pt({ last_run: '2026-01-12T10:00:00Z', records: [{ ...rec, handed: 'x', to: 'P1-10' }] }) });
  ok('止まり: カードを出し直した日より前の記録では「反映されていない」にしない', a.length === 0);
  ok('止まり: 押したのに反映されていないカードでも、PR がマージ済み・答えを担当へ渡し済みなら「解決済み」にし、数えない', (() => {
    const p0 = pt({ last_run: '2026-01-11T10:00:00Z', records: [{ ...rec, handed: '2026-01-11T08:10:00Z', to: 'P1-10' }] });
    const x = audit({ ...base, now: '2026-01-11T10:30:00Z', patrol: p0 }).find((y) => y.kind === 'unapplied');
    const y = audit({ ...base, approvals: { waiting: [card({ pr: 77 })], decided: [] }, merged: [77], now: '2026-01-11T10:30:00Z', patrol: pt({ last_run: '2026-01-11T10:00:00Z', records: [{ ...rec, seen: null }] }) }).find((z) => z.kind === 'unapplied');
    const z = audit({ ...base, now: '2026-01-11T10:30:00Z', patrol: pt({ last_run: '2026-01-11T10:00:00Z', records: [{ ...rec, seen: null }] }) }).find((w) => w.kind === 'unapplied');
    return /P1-10 へ渡し済み/.test(x?.resolved) && y?.resolved === '#77 はマージ済み' && !z?.resolved && openLapses([x, y, z]).length === 1 && /解決済み 2 件/.test(auditText([x, y, z]));
  })());
  const live = { threads: { aaaaaa1: 'working', bbbbbb2: 'done' } };
  a = audit({ ...base, approvals: { waiting: [], decided: [] }, live, now: '2026-01-11T12:00:00Z', patrol: pt({ last_run: '2026-01-11T11:00:00Z' }) });
  ok('止まり: 動いているスレッドのステータスが古い（日付の終わりから 24 時間）。待機中のスレッドは見ない', kinds(a) === 'status' && a[0].thread === 'P1-10' && /2026-01-09/.test(a[0].what) && audit({ ...base, approvals: { waiting: [], decided: [] }, live, now: '2026-01-10T23:00:00Z', patrol: pt({ last_run: '2026-01-10T22:00:00Z' }) }).length === 0);
  ok('止まり: 次が「なし」・人待ち無しの終わったスレッドはステータスが古くても出さない（一覧の写しが working でも。次が残るなら出す・2026-12-16）', (() => {
    const lv = { threads: { aaaaaa1: 'working' } }; const w = (next) => ({ ...th, list: th.list.map((t) => t.id === 'p1-10' ? { ...t, next } : t) });
    const q = (next) => audit({ ...base, threads: w(next), approvals: { waiting: [], decided: [] }, live: lv, now: '2026-01-11T12:00:00Z', patrol: pt({ last_run: '2026-01-11T11:00:00Z' }) });
    return q('なし（終わり）').length === 0 && kinds(q('続きを書く')) === 'status';
  })());
  const dk = { theme: 'k1', recent: [{ date: '2026-01-11', text: 'マージ #3' }], decisions: [] };
  a = audit({ ...base, approvals: { waiting: [], decided: [] }, data: [dk], now: '2026-01-11T12:00:00Z', patrol: pt({ last_run: '2026-01-11T11:00:00Z' }) });
  ok('止まり: 案件の状態がスレッドのステータスより新しい日なら「報告・ステータス更新が遅れている」。同じ日・ステータスの無い案件は出さない', kinds(a) === 'report' && a[0].thread === 'P1-20' && audit({ ...base, approvals: { waiting: [], decided: [] }, data: [{ ...dk, recent: [{ date: '2026-01-10' }] }, { ...dk, theme: 'k9' }], now: '2026-01-11T12:00:00Z', patrol: pt({ last_run: '2026-01-11T11:00:00Z' }) }).length === 0);
  ok('止まり: ステータスの UTC 時刻は JST の日にして案件の日付と比べる（UTC 20 時＝翌日の JST 5 時なら遅れにしない・2026-12-17）', (() => {
    const t2 = (u) => ({ ...th, list: th.list.map((t) => t.id === 'p1-20' ? { ...t, updated: u } : t) });
    const q = (u) => audit({ ...base, threads: t2(u), approvals: { waiting: [], decided: [] }, data: [dk], now: '2026-01-11T12:00:00Z', patrol: pt({ last_run: '2026-01-11T11:00:00Z' }) });
    return q('2026-01-10T20:00:00Z').length === 0 && kinds(q('2026-01-10T10:00:00Z')) === 'report';
  })());
  ok('止まり: 文の一覧（無ければ「なし」）', /止まり（AI 側） 1 件\n- 統括への報告/.test(auditText(a)) && auditText([]).includes('なし'));

  // 画面: Action Required の組・番号・止まりの節
  const ws = [card({ id: 'x1', from: 'r2', since: '2026-01-10' }), card({ id: 'x2', from: 'r1', since: '2026-01-09', blocks: '止まる' }), card({ id: 'x3', from: '誰か', since: '2026-01-10' }), card({ id: 'x4', from: 'r2', since: '2026-01-11' })];
  const ap = { waiting: ws, decided: [], errors: [] };
  const lp = audit({ ...base, approvals: ap, data: [dk], now: '2026-01-11T12:00:00Z', patrol: pt({ last_run: '2026-01-11T11:00:00Z' }) });
  const html = renderRoom([], {}, { today: '2026-01-11', approvals: ap, registry: rg, threads: th, lapses: lp });
  const at = (s) => html.indexOf(s);
  {
    const rg2 = { ...rg, projects: [...rg.projects, { id: 'e', code: 'P9', name: 'PJ9', threads: [] }] };
    const h2 = renderRoom([], {}, { today: '2026-01-11', approvals: ap, registry: rg2, threads: th, lapses: [] });
    {
    const ans = answeredOf({ records: [{ path: 'r/approvals/20260111T070000Z_k1.md' }, { path: 'r/plan_a/20260111T080000Z_reply.md' }, { path: 'r/approvals/20260105T070000Z_k3.md' }] });
    const w = [{ id: 'k1', since: '2026-01-10' }, { id: 'k2', since: '2026-01-10', sheet: 'https://h/x/plan_a.html' }, { id: 'k3', since: '2026-01-10' }, { id: 'k4', since: '2026-01-10' }];
    const f = foldApprovals(w, '2026-01-11', [], ans);
    ok('カードを畳む: ボタンを押したカード・回答を送った計画シートのカードは答え済み。カードを出し直す前の記録では畳まない', f.active.map((a) => a.id).join() === 'k3,k4' && /答え済み/.test(f.stale[0].why) && /計画シート/.test(f.stale[1].why));
    { // カードに sheet が無くても、id「<名>-sheet」から回答済みの計画シート「<名>_…」を推して畳む
      const as = answeredOf({ records: [{ path: 'r/plan_b_20260110/20260111T080000Z_reply.md' }] });
      const fs = foldApprovals([{ id: 'plan_b-sheet', since: '2026-01-10' }, { id: 'plan_c-sheet', since: '2026-01-10' }], '2026-01-11', [], as);
      ok('カードを畳む: sheet の無い「<名>-sheet」のカードは、回答済みの計画シート「<名>_…」で畳む', fs.active.map((a) => a.id).join() === 'plan_c-sheet' && /計画シート/.test(fs.stale[0]?.why || ''), JSON.stringify(fs));
    }
    { // 置き換わったカード: ステータスの waiting がカードを名指ししていれば、同じスレッドの古いカードは畳む。別スレッドのカードは畳まない
      const u = 'https://h/?thread=t9';
      const ws2 = [{ id: 'q-old', since: '2026-01-08', thread: u }, { id: 'q-mid', since: '2026-01-09', thread: u }, { id: 'q-new', since: '2026-01-10', thread: u }, { id: 'z-other', since: '2026-01-08', thread: 'https://h/?thread=t8' }];
      const fq = foldApprovals(ws2, '2026-01-11', [], answeredOf({ records: [] }, [{ updated: '2026-01-10', waiting: '継ぎ目をどう直すか（カード q-new）' }]));
      // 2026-12-06: 置き換わり（別のカードの名指し・後のカードへの答え）では畳まない。カード p4-c14-vol が 3 日埋もれた
      ok('カードを畳む: ステータスが別のカードを名指ししても、答えの印の無いカードは畳まない', fq.active.map((a) => a.id).join() === 'q-old,q-mid,q-new,z-other' && fq.stale.length === 0, JSON.stringify(fq));
      const fa = foldApprovals(ws2, '2026-01-11', [], answeredOf({ records: [] }, [{ updated: '2026-01-11', waiting: 'なし', answered: ['q-mid'] }]));
      ok('カードを畳む: 同じスレッドの後のカードに答えても、前のカードは畳まない（答えたカードだけ畳む）', fa.active.map((a) => a.id).join() === 'q-old,q-new,z-other', JSON.stringify(fa.active));
    }
    const a2 = answeredOf({ records: [] }, [{ updated: '2026-01-11', answered: ['k4'] }]);
    ok('カードを畳む: スレッドのステータスの answered にあるカードは答え済み', foldApprovals(w, '2026-01-11', [], a2).active.map((a) => a.id).join() === 'k1,k2,k3' && lintThread({ role: 'r', updated: '2026-01-11', now: 'x', answered: ['k4'] }).length === 0 && lintThread({ role: 'r', updated: '2026-01-11', now: 'x', answered: 'k4' }).length === 1);
    { // 入れた先のリポジトリの履歴に頼らない（2026-11-23: 新しいリポジトリで落ちていた）。試しの履歴を作って拾う
      const g = mkdtempSync(join(tmpdir(), 'mg-')); const run = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t', ...a], { cwd: g, stdio: 'ignore' });
      run('init', '-q'); run('commit', '-q', '--allow-empty', '-m', 'x を直す (#12)'); run('commit', '-q', '--allow-empty', '-m', 'Merge pull request #34 from a/b');
      const got = mergedFromGit(g); rmSync(g, { recursive: true, force: true });
      const none = mkdtempSync(join(tmpdir(), 'mn-')); const empty = mergedFromGit(none); rmSync(none, { recursive: true, force: true });
      ok('カードを畳む: git の履歴からマージ済みの PR を拾う（無い所では空）', got.includes(12) && got.includes(34) && empty.length === 0, JSON.stringify([got, empty]));
    }
  }
  {
    const d = { theme: 'k', enabled: false, errors: [], stops: ['日数が予算を超えました（8 / 7 日）'], waiting: [{ ask: 'x' }] };
    const it = caseItems(d, []); const on = caseItems({ ...d, enabled: true }, []);
    ok('案件の人の番: 人が止めた（凍結）案件は予算超えも返事待ちも出さない', it.waits.length === 0 && it.stops.length === 0 && on.stops.length === 1 && on.waits.length === 1);
  }
  {
    const w = [{ id: 's1', from: 'r1', ask: 'PR #12 をマージするか（a/b.md を直す）', options: ['マージする', '待つ'], then: [], recommended: 0, reason: '検査が通った', since: '2026-01-10', due: '2026-01-12', blocks: '', pr: 12, detail: '', sheet: '', thread: '' }, { id: 'test-x', from: 'r1', ask: '試し', options: ['a'], then: [], recommended: -1, since: '2026-01-10' }];
    const o = { today: '2026-01-11', now: '2026-01-11T03:00:00Z', approvals: { waiting: w, decided: [], errors: [] }, registry: rg, threads: { list: [], errors: [] }, data: [], lapses: [] };
    const r = secretaryText(o, null, '# リサーチ\n\nx');
    const top = r.text.split('\n# 要約')[0];
    ok('秘書: 先頭は「連絡:」の行。返事待ちは期限・推奨・理由つき、PR 番号とファイル名は連絡に出さず詳しくへ回す。試しのカードは数えない', /^連絡: 返事待ち。/.test(r.text) && top.includes('1/12 までに') && top.includes('推奨は「マージする」') && !/#12|a\/b\.md/.test(top) && r.text.includes('# 詳しく') && r.text.includes('PR #12') && r.text.includes('## Action Required 1 件') && r.text.includes('1/11 12:00 日本時間') && r.snapshot.count === 1);
    const r2 = secretaryText({ ...o, approvals: { waiting: [], decided: [], errors: [] } }, r.snapshot, '');
    ok('秘書: 通し試験の番号は台帳の末尾に 1 行だけ出す（R4 が通るように。無ければ出さない）', secretaryText({ ...o, e2eRuns: ['e2e-12082221'] }, null, '').text.includes('e2e-12082221') && !r.text.includes('通し試験の番号'));
    ok('秘書: 前回から変わったことを連絡に出し、何も無ければ「連絡: なし」', r2.text.includes('1 件から 0 件') && r2.text.includes('片づいた') && secretaryText({ ...o, approvals: { waiting: [], decided: [], errors: [] } }, null, '').text.startsWith('連絡: なし') && r.text.indexOf('# リサーチ') < r.text.indexOf('# 詳しく'));
    const ps = [{ name: '裏の見張り', why: '高い', since: '2026-01-05', resume: '番人が止まったら' }];
    const r3 = secretaryText({ ...o, paused: ps }, r.snapshot, '');
    const r4 = secretaryText({ ...o, paused: [] }, r3.snapshot, '');
    ok('秘書: 節約で止めているものを名前・理由・いつから・再開条件で要約に出し、増えた・消えたを連絡に出す', r3.text.includes('## 節約で止めているもの 1 件') && r3.text.includes('- 裏の見張り: 高い。1/5 から。再開: 番人が止まったら') && r3.text.includes('連絡: 節約で止めた。裏の見張り') && r3.text.indexOf('節約で止めているもの') < r3.text.indexOf('# リサーチ') && r4.text.includes('連絡: 再開した。裏の見張り') && r.text.includes('## 節約で止めているもの なし'));
    {
      const pd = mkdtempSync(join(tmpdir(), 'paused-'));
      const none = pausedOf(pd);
      writeFileSync(join(pd, 'paused.json'), JSON.stringify({ items: [{ name: 'a', why: 'b', since: '2026-01-01', resume: 'c' }, { why: '名前なしは飛ばす' }] }));
      writeFileSync(join(pd, 'token_mode.json'), JSON.stringify({ on: true, at: '2026-01-02T00:00:00Z', projected: 90, threshold: 80, reason: '週の見込み 90% が 80% 以上' }));
      const two = pausedOf(pd);
      ok('秘書: 止めたものは paused.json と自動ブレーキから読み、ファイルが無ければ 0 件', none.length === 0 && two.length === 2 && two[0].name.includes('ペース調整') && two[0].resume.includes('1 時間') && two[1].name === 'a');
    }
    ok('秘書: 音声向けの短い文（番号・パスを落とし、長いと切る）', voiceText('PR #1893 を docs/x.md で直す') === 'で直す' && voiceText('あ'.repeat(130)).length === 100);
  }
  {
    const t = { role: 'rX', code: 'P1-90', url: 'https://h/?thread=abcdef1' };
    const base0 = { today: '2026-01-11', approvals: { waiting: [], decided: [], errors: [] }, registry: rg, threads: { list: [], errors: [] }, data: [], live: { threads: { abcdef1: 'blocked' } } };
    const w = [{ id: 'q1', from: 'rX', ask: 'x', options: ['a'], then: [], recommended: 0, since: '2026-01-10' }];
    ok('PROJECTS の承認待ち: Action Required と同じ数え方（スレッド一覧の blocked だけでは承認待ちにしない・答え済みは数えない）', threadState(t, base0).cls === 'idle' && threadState(t, { ...base0, approvals: { waiting: w, decided: [], errors: [] } }).cls === 'wait' && threadState(t, { ...base0, approvals: { waiting: w, decided: [], errors: [] }, answered: { cards: { q1: '2026-01-11' }, sheets: {} } }).cls === 'idle');
    // 定期待ち（2026-11-30 P4 の依頼）: 定期実行が起こす続くスレッドは、止まっていても人待ちにしない
    const ts = { ...t, scheduled: '7:40・18:40 JST' }; const rgS = { projects: [{ id: 'p1', code: 'P1', name: 'P1', threads: [ts] }] };
    const tn = { role: '[Scheduled] P1 inbox', code: 'P1-91', url: 'https://h/?thread=abcdef2' }; const rgN = { projects: [{ id: 'p1', code: 'P1', name: 'P1', threads: [tn] }] };
    ok('定期待ち: scheduled か題名の印があれば「定期待ち」で、blocked を Action Required に数えない', threadState(ts, { ...base0, registry: rgS }).cls === 'sched' && threadState(tn, { ...base0, registry: rgN, live: { threads: { abcdef2: 'blocked' } } }).cls === 'sched' && threadWaits({ ...base0, registry: rgS }).length === 0 && threadWaits({ ...base0, registry: { projects: [{ id: 'p1', code: 'P1', name: 'P1', threads: [t] }] } }).length === 1);
    ok('定期待ち: カードがあれば承認待ちが勝つ', threadState(ts, { ...base0, registry: rgS, approvals: { waiting: w, decided: [], errors: [] } }).cls === 'wait');
    ok('定期待ち: ステータスの scheduled は 1 行', lintThread({ role: 'r', updated: '2026-01-01', now: 'x', scheduled: '7:40 JST' }).length === 0 && lintThread({ role: 'r', updated: '2026-01-01', now: 'x', scheduled: 'a\nb' }).length === 1);
  }
  {
    // 書き忘れを機械で埋める: カードに答えて動いたコミット（カードの id を書いた・brief.yaml を直した）を git から拾う
    const g = mkdtempSync(join(tmpdir(), 'ans-')); const d = join(g, 'auto');
    const at = '2026-12-08T03:00:00Z'; // 時刻を固定する（回す時刻・端末の時間帯で結果が変わらない。2026-12-08 ワークステーションで 2 件落ちた）
    const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: g, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, TZ: 'Asia/Tokyo' } });
    const put = (p, t) => { mkdirSync(join(g, p, '..'), { recursive: true }); writeFileSync(join(g, p), t); };
    git('init', '-q');
    put('auto/approvals/k-a.json', '{}'); put('auto/approvals/k-b.json', '{}'); put('auto/approvals/k-c.json', '{}'); git('add', '-A'); git('commit', '-qm', 'カード k-a k-b k-c を出す');
    put('auto/threads/x.json', '{}'); git('add', '-A'); git('commit', '-qm', 'ステータス（カード k-c はまだ待ち）');
    put('auto/cz/brief.yaml', 'a: 1'); git('add', '-A'); git('commit', '-qm', '条件を直す');
    put('out/r.md', 'x'); git('add', '-A'); git('commit', '-qm', '答えを受けて直す（カード k-a）');
    const today = at.slice(0, 10);
    const w = [{ id: 'k-a', since: today }, { id: 'k-b', since: today, case: 'cz', role: 'brief' }, { id: 'k-c', since: today }];
    const r = answeredFromGit(d, w);
    ok('カードの書き忘れ: id を書いた PR・brief.yaml を直した PR がマージされたら答え済み。カードを出すだけ・ステータスだけのコミットでは畳まない', r['k-a'] === today && r['k-b'] === today && !r['k-c'] && Object.keys(answeredFromGit(tmpdir(), w)).length === 0);
    // 回帰（2026-12-06 カード p4-c14-vol）: カードを出した側のコミットがカード id を名指ししても、待ちのまま（git は手がかりだけ）
    const af = answeredFor(d, { records: [] }, { waiting: w }, { list: [] });
    ok('回帰: カード id を名指ししたコミットがあってもカードは畳まない（git の手がかりは System Issues 用に残す）', !af.cards['k-a'] && af.git['k-a'] === today && foldApprovals(w, today, [], af).active.map((a) => a.id).join() === 'k-a,k-b,k-c');
    rmSync(g, { recursive: true, force: true });
  }
  ok('Action Required: 人の番が 0 件のプロジェクトも行を出す（件数 0）', h2.includes('data-fold="ar-P9"><summary><h3><span class="code">P9</span>PJ9</h3><span class="meta"><b class="cnt">0</b> 件</span>') && !h2.includes('data-fold="si-P9"'));
  }
  ok('Action Required: プロジェクトごとに畳み（件数つき）、スレッドで組にし、組の中は押す順。置き場所の無いカードは「その他」', html.includes('<details class="row proj prj" id="ar-P1" data-fold="ar-P1" open><summary><h3><span class="code">P1</span>PJ1</h3><span class="meta"><b class="cnt hot">3</b> 件</span></summary>') && html.includes('<div class="grp-t"><span class="code">P1-20</span>r2<span class="meta">2 件</span></div>') && at('data-approval="x2"') < at('data-approval="x1"') && at('data-approval="x1"') < at('data-approval="x4"') && at('data-approval="x4"') < at('その他</h3><span class="meta"><b class="cnt hot">1</b> 件') && at('その他</h3><span class="meta"><b class="cnt hot">1</b> 件') < at('data-approval="x3"'));
  ok('Action Required: 番号は画面に出る順', [...html.matchAll(/data-approval="(x\d)"[^>]*><div class="who"><span class="ord">(\d+)<\/span>/g)].map((m) => `${m[1]}=${m[2]}`).join() === 'x2=01,x1=02,x4=03,x3=04');
  ok('止まり: Roles の後に System Issues の節を出し、Action Required の数に入れない', at('id="stuck"') > at('id="roles"') && at('id="stuck"') < at('id="about"') && html.includes('data-lapse="report"') && /Action Required<\/div><div class="v">4</.test(html) && html.includes('System Issues</h2>') && html.includes('<span class="no">02</span>Projects'));
  ok('止まり: 無ければ節を出さない', !renderRoom([], {}, { today: '2026-01-11', approvals: ap, registry: rg, threads: th, lapses: [] }).includes('id="stuck"'));
  ok('要約: System Issues は別の見出しで、Action Required の数に入れない', (() => { const t = roomSummary({ today: '2026-01-11', approvals: ap, registry: rg, threads: th, lapses: lp }).text; return t.includes('## Action Required 4 件') && t.includes('## System Issues 1 件（AI 側の止まり。人の番ではない）'); })());

  // コマンド: patrol → patrol-hand → audit（終わりのコードはいつも 0）
  const d7 = mkdtempSync(join(tmpdir(), 'auto-patrol-'));
  try {
    writeFileSync(join(d7, 'recs.json'), JSON.stringify([{ path: R }]));
    const [c1] = quiet(() => main(['patrol', '--dir', d7, '--records', join(d7, 'recs.json'), '--now', '2026-01-11T03:00:00Z']));
    const [c2] = quiet(() => main(['patrol-hand', '--dir', d7, '--path', R, '--to', 'P1-10', '--now', '2026-01-11T03:05:00Z']));
    const pj = loadPatrol(d7);
    const [c3, j] = quiet(() => main(['audit', '--dir', d7, '--now', '2026-01-11T09:00:00Z', '--json']));
    const [c4] = quiet(() => main(['patrol-hand', '--dir', d7, '--path', 'nope.md', '--to', 'P1-10']));
    ok('コマンド: patrol が patrol.json を書き、patrol-hand が渡した印を付け、audit は JSON を出して 0 で終わる', c1 === 0 && c2 === 0 && pj.records[0].to === 'P1-10' && pj.last_run === '2026-01-11T03:00:00Z' && c3 === 0 && Array.isArray(JSON.parse(j)) && c4 === 1);
  } finally { rmSync(d7, { recursive: true, force: true }); }
}


// スキルの見える化（ROLES）: frontmatter の role と room.json の role_skills・節ごとの要点・指摘のページ
{
  const root = mkdtempSync(join(tmpdir(), 'skills-'));
  const mk = (n, fm, body) => { mkdirSync(join(root, n)); writeFileSync(join(root, n, 'SKILL.md'), `---\nname: ${n}\n${fm}description: ${n} の説明\n---\n${body}`); };
  mk('a-model', 'role: 研究\n', '# A\n\n## 1. 原則\n\n- モデルは **1 つ**\n\n## 2. 組み方\n```\ncode\n```\n途中で実測値を入れない\n');
  mk('b-doc', '', '## 段取り\n| 段 | 何 |\n|---|---|\n| 0 | 聞く |\n');
  mk('c-none', '', '## x\ny\n');
  const sk = loadSkills(root, { 説明者: ['b-doc'] });
  ok('スキル: role と role_skills の両方から役が付く', sk.length === 2 && sk[0].roles[0] === 'res' && sk[1].roles[0] === 'exp', JSON.stringify(sk.map((x) => [x.name, x.roles])));
  ok('スキル: 節ごとの要点（コードを飛ばし、記号を外す）', sk[0].sections.length === 2 && sk[0].sections[0].line === 'モデルは 1 つ' && sk[0].sections[1].line === '途中で実測値を入れない', JSON.stringify(sk[0].sections));
  const h = renderSkillRedpen(sk[0], { reply_script: '/_reply/reply.js' });
  ok('スキル: 指摘のページは原文をブロックに分け、受け口を読む', h.includes('data-label="skill-a-model"') && (h.match(/class="blk /g) || []).length === 6 && h.includes('src="/_reply/reply.js"'));
  const html = renderRoom([], {}, { skills: sk, skillPages: true });
  ok('スキル: ROLES に研究の役とスキルが出る', html.includes('研究') && html.includes('a-model') && html.includes('skills/a-model.html'));
  rmSync(root, { recursive: true, force: true });
}

{ // スキルの pages: frontmatter の {label, path} から、.md は指摘と同じ描き方のページ・.html は写し。外へ出る・無い・ほかの種類は載せない
  const root = mkdtempSync(join(tmpdir(), 'skpg-'));
  mkdirSync(join(root, 'x', 'sub'), { recursive: true });
  writeFileSync(join(root, 'x', 'SKILL.md'), '---\nname: x\nrole: 研究\ndescription: x の説明\npages: [{label: 手順, path: PROC.md}, {label: 型, path: sub/idx.html}, {label: 外, path: ../y.md}, {label: 無い, path: none.md}, {label: 種類違い, path: a.txt}]\n---\n## 節\n本文\n');
  writeFileSync(join(root, 'x', 'PROC.md'), '# 手順\n\n## 順番\n\n- 1 つ目\n');
  writeFileSync(join(root, 'x', 'a.txt'), 'a'); writeFileSync(join(root, 'y.md'), 'y');
  writeFileSync(join(root, 'x', 'sub', 'idx.html'), '<!doctype html><title>型</title>'); writeFileSync(join(root, 'x', 'sub', 'idx.json'), '{}');
  const [sk] = loadSkills(root);
  ok('スキルの pages: 載るのは中にある .md と .html だけ', JSON.stringify(sk.pages.map((q) => [q.label, q.kind, skillPageHref(sk, q)])) === JSON.stringify([['手順', 'md', 'skills/x--PROC.html'], ['型', 'html', 'skills/x/sub/idx.html']]), JSON.stringify(sk.pages));
  ok('スキルの pages: frontmatter に無ければ空', skillPagesOf(undefined, root).length === 0 && skillPagesOf('x', root).length === 0);
  const out = mkdtempSync(join(tmpdir(), 'skpo-')); writeSkillPages(sk, out, { reply_script: '/_reply/reply.js' });
  const md = readFileSync(join(out, 'x--PROC.html'), 'utf8');
  ok('スキルの pages: .md は指摘のページと同じ描き方で、直す先はそのファイル', md.includes('data-label="skill-x--PROC"') && md.includes('data-file="x/PROC.md"') && md.includes('src="/_reply/reply.js"') && (md.match(/class="blk /g) || []).length === 3, md.slice(0, 80));
  ok('スキルの pages: .html は同じ名前の .json と一緒に写す', existsSync(join(out, 'x', 'sub', 'idx.html')) && existsSync(join(out, 'x', 'sub', 'idx.json')));
  const html = renderRoom([], {}, { skills: [sk], skillPages: true });
  ok('スキルの pages: ROLES の欄に全文・指摘と並んでリンクが出る', html.includes('href="skills/x--PROC.html">手順<') && html.includes('href="skills/x/sub/idx.html">型<') && html.includes('skills/x.html'));
  rmSync(root, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true });
}

{ // markPackaged: 書き出し表に載るスキルだけ 📦
  const d = mkdtempSync(join(tmpdir(), 'pk-'));
  for (const n of ['a', 'b', 'c']) { mkdirSync(join(d, 'sk', n), { recursive: true }); writeFileSync(join(d, 'sk', n, 'SKILL.md'), `---\nname: ${n}\nrole: 研究\n---\n## 節\n本文\n`); }
  writeFileSync(join(d, 'm.json'), JSON.stringify({ entries: [{ from: 'sk/a/SKILL.md' }, { from: 'sk/b' }] }));
  const sks = markPackaged(loadSkills(join(d, 'sk')), join(d, 'm.json'), 'sk');
  ok('スキル: 書き出し表に載るものだけ 📦', JSON.stringify(sks.map((x) => [x.name, x.packaged])) === '[["a",true],["b",true],["c",false]]', JSON.stringify(sks.map((x) => [x.name, x.packaged])));
}
// 条件の採点（2026-11-22 brief_eval_20261122）
{
  const g1 = { kind: 'conditions', question: 'Q1', date: '2026-01-02', by: 'Evaluator', good_answer: [{ text: '出典', mark: '✓' }, { text: '再現', mark: '△', note: '測れない' }], lead: [{ what: '縮尺を決めた', did: '自分で', should: '自分で', mark: '✓' }, { what: '予算超え', did: '自分で', should: '人へ', mark: '✗' }], proposals: [{ kind: '書き直す', what: '再現の測り方を書く', why: 'Q1 で △' }] };
  ok('条件の採点: 正しい形は通り、ファイル名と印を確かめる', !lintGrade(g1, '条件-Q1.json').length && lintGrade(g1, '条件-Q2.json').length === 1 && lintGrade({ ...g1, good_answer: [{ text: 'x', mark: 'OK' }] }, '条件-Q1.json').length === 1 && lintGrade({ ...g1, lead: [{ what: 'x', did: '勝手に', should: '人へ', mark: '✓' }] }, '条件-Q1.json').length === 1);
  const plan = { questions: [{ id: 'Q1', status: 'done' }, { id: 'Q2', status: 'done' }, { id: 'Q3', status: 'dropped' }] };
  const st = gradeSteps(plan, [g1]);
  ok('条件の採点: 済んだ問いで採点がまだのものと、案件の終わりを次の仕事に出す', st.length === 2 && st[0].startsWith('Q2') && st[1].includes('条件-end.json') && gradeSteps(plan, [g1, { ...g1, question: 'Q2' }, { ...g1, question: 'end' }]).length === 0, JSON.stringify(st));
  const sum = gradeSummary({ good_answer: ['出典がある', '再現できる'] }, plan, [{ ...g1, question: 'end', proposals: [] }, g1]);
  ok('条件の採点: 良い答えごとに問いの順で印を並べ、end があれば直す案は end のもの', sum.items[1].marks.map((m) => m.q + m.mark).join() === 'Q1△,end△' && sum.proposals.length === 0 && sum.lead.length === 4 && sum.graded === 2, JSON.stringify(sum.items));
  const d = mkdtempSync(join(tmpdir(), 'grade-')); mkdirSync(join(d, 'results'));
  writeFileSync(join(d, 'results', '条件-Q1.json'), JSON.stringify(g1)); writeFileSync(join(d, 'results', '条件-Q2.json'), '{ こわれ');
  const lg = loadGrades(d);
  ok('条件の採点: results/条件-*.json だけを読み、壊れたものは誤りに出す', lg.list.length === 1 && lg.errors.length === 1);
  rmSync(d, { recursive: true, force: true });
  const p = { form: () => '<form data-brief></form>' };
  const h = conditionsHtml({ theme: 't', brief: { goal: '<目的>', out_of_scope: ['会社の情報'], good_answer: ['出典がある', '再現できる'], budget: { plans: 2, rounds: 1, days: 5 }, merge_without_asking: ['out/**'], always_ask: ['tools/**'], enabled: false, frozen: { since: '2026-11-21', why: '節約' } }, left: { plans: 1, rounds: 0, days: 3 }, grades: gradeSummary({ good_answer: ['出典がある', '再現できる'] }, plan, [g1]), gradeTodo: ['Q2'] }, p);
  ok('00 Conditions: 目的・やらないこと・印・予算の残り・凍結・統括の振り分け・直す案・条件を直すを出す', h.includes('&lt;目的&gt;') && h.includes('会社の情報') && h.includes('Q1 △') && h.includes('残り 案 1') && h.includes('凍結（2026-11-21') && h.includes('1 / 2 件が合っていた') && h.includes('人へにすべき') && h.includes('書き直す') && h.includes('採点がまだ 1 件') && h.includes('<form data-brief>'));
}

// 計画シートの回答の状態（2026-11-22 ユーザー依頼: 答えたものか残っているものかを分かるように）
{
  const link = (l, h) => `<a href="${h}">${l}</a>`;
  const xs = [{ label: 'A', href: 'https://v/review/sheets/a_1.html' }, { label: 'B', href: 'https://v/review/sheets/b_2.html' }];
  const h1 = sheetBlock(xs, { a_1: '反映済み' }, link);
  ok('計画シート: 未回答の数を見出しに出し、答えたものは畳む', sheetName(xs[0].href) === 'a_1' && h1.includes('未回答 1 件') && h1.includes('全 2 件') && h1.includes('答えたもの 1 件') && h1.indexOf('>B<') < h1.indexOf('答えたもの'));
  const h2 = sheetBlock(xs, { a_1: '反映済み', b_2: '回答済み' }, link);
  { const d = mkdtempSync(join(tmpdir(), 'sp-')); const a = sheetPlaces(d); writeFileSync(join(d, 'room.json'), JSON.stringify({ sheet_places: { replies: 'x/replies', index: 'x/i.html' } })); const b = sheetPlaces(d); rmSync(d, { recursive: true });
    ok('計画シート: 置き場所は room.json の sheet_places（無ければ docs/reviews/）', a.replies === 'docs/reviews/replies/' && a.index === 'docs/reviews/index.html' && b.replies === 'x/replies/' && b.index === 'x/i.html', JSON.stringify([a, b])); }
  ok('計画シート: すべて答えたら「すべて回答済み」で畳む', h2.includes('2 件（すべて回答済み）') && !h2.includes(' open>') && sheetBlock([], {}, link) === '');
}

// スレッドの承認条件（2026-11-22 all_threads_20261122）
{
  const reg = { projects: [{ threads: [{ code: 'P3-20', rules: { merge_without_asking: ['data/diagrams/**'], always_ask: ['tools/**'], enabled: true } }, { code: 'P3-30' }, { code: 'P3-40', rules: { merge_without_asking: ['x/**'], always_ask: [], enabled: false } }] }] };
  ok('スレッドの条件: 任せる場所だけ通し、聞く場所・条件なし・止めたスレッドは通さない', !threadCanMerge(reg, 'p3-20', ['data/diagrams/a.json']).length && threadCanMerge(reg, 'P3-20', ['tools/a.js']).length === 1 && threadCanMerge(reg, 'P3-20', ['a/brief.yaml']).length === 1 && threadCanMerge(reg, 'P3-30', ['x']).length === 1 && threadCanMerge(reg, 'P3-40', ['x/a']).length === 1 && threadCanMerge(reg, 'P9', ['x']).length === 1);
  ok('スレッドの条件: 形を確かめる', !lintRules(undefined, 'r').length && !lintRules({ merge_without_asking: ['a/**'], why: 'x' }, 'r').length && lintRules({ merge_without_asking: ['../a'] }, 'r').length === 1 && lintRules({ foo: 1 }, 'r').length === 1 && lintRules({ enabled: 'yes' }, 'r').length === 1);
}

// 基準図の台帳（2026-12-07）
{
  const d = mkdtempSync(join(tmpdir(), 'dgm-'));
  const a = { id: 'sys-a', class: '仕組み', scope: '共通', title: '回し方', src: 'a.json', covers: ['当番'] };
  writeFileSync(join(d, 'a.json'), '{}');
  writeFileSync(join(d, 'diagrams.json'), JSON.stringify({ diagrams: [a, { ...a, id: 'sys-b', title: '別の図', src: 'b.json' }, { ...a, id: 'sys-a' }, { ...a, id: 'sys-c', class: 'ほか', title: 'c', src: 'c.json', covers: [] }], want: [{ title: '足りない図' }] }));
  const dg = loadDiagrams(d, d);
  ok('基準図: 同じ話題を 2 枚が持つ・id の重なり・分類の誤り・図が無い、は誤り', dg.items.filter((x) => !x.builtin).length === 3 && dg.items.filter((x) => x.builtin).length === 7 && loadDiagrams(join(d, 'none')).items.length === 7 && dg.want.length === 1 && dg.errors.some((e) => e.includes('話題「当番」')) && dg.errors.some((e) => e.includes('2 つある')) && dg.errors.some((e) => e.includes('class')) && dg.errors.some((e) => e.includes('b.json が無い')), JSON.stringify(dg.errors));
  rmSync(d, { recursive: true, force: true });
}

// 権限移譲の表（2026-11-22 delegation_20261122）
{
  const d = mkdtempSync(join(tmpdir(), 'dlg-'));
  const ok1 = { id: 'merge-a', what: 'A', who: '全', kind: 'merge', since: '2026-11-01', by: '人', check: 'c', stop: 's', rule: '見出し A' };
  writeFileSync(join(d, 'delegation.json'), JSON.stringify({ items: [ok1, { ...ok1, id: 'merge-b', rule: '無い見出し' }, { ...ok1, id: 'merge-a' }, { ...ok1, id: 'x-c', kind: 'magic' }, { ...ok1, id: 'x-d', check: '' }] }));
  const dl = loadDelegation(d, '# t\n### 見出し A（2026）\n');
  ok('権限移譲: 正しい行だけ読み、見出しの無い・id の重なり・種類・欠けは誤り', dl.items.length === 1 && dl.items[0].id === 'merge-a' && dl.errors.length === 4, JSON.stringify(dl.errors));
  rmSync(d, { recursive: true, force: true });
  const oa = overAsks([{ theme: 't', grades: { lead: [{ what: 'a', did: '人へ', should: '自分で' }, { what: 'b', did: '自分で', should: '人へ' }, { what: 'c', did: '人へ', should: '人へ' }] } }, { theme: 'u' }]);
  ok('権限移譲: 聞きすぎ（人へ にしたが 自分で にすべき）だけ数える', oa.length === 1 && oa[0].what === 'a' && oa[0].theme === 't');
}

// 止まらずに進む（2026-11-22 keep_going_20261122）
{
  const kg = { every_hours: 1, per_day: 8, notice_hours: 2, explainer: 'own' };
  const base = { goal: 'g', out_of_scope: [], good_answer: [], budget: { plans: 1, rounds: 1, days: 1 }, merge_without_asking: [], always_ask: [], report: { entry: 'a.md', forms: ['doc'] }, enabled: true };
  const y = briefToYaml({ ...base, wait_for_human: ['目的を変える'], keep_going: kg });
  const back = parseBrief(y);
  ok('keep_going: 書いて読み戻せる（大分岐も）', back.keep_going.per_day === 8 && back.keep_going.explainer === 'own' && back.wait_for_human[0] === '目的を変える', y);
  const plan0 = { questions: [{ id: 'Q1', ask: 'a', status: 'open' }], forks: [] };
  const errs = (b) => lint(b, plan0, {}, '2026-11-22').errors.filter((e) => /keep_going|wait_for_human/.test(e));
  ok('keep_going: 形を確かめる', !errs({ ...base, keep_going: kg }).length && errs({ ...base, keep_going: { ...kg, per_day: 0 } }).length === 1 && errs({ ...base, keep_going: { ...kg, explainer: 'x' } }).length === 1 && errs({ ...base, wait_for_human: 'x' }).length === 1);
  const w1 = wakePlan(kg, ['2026-11-22T01:00:00Z'], '2026-11-22T01:30:00Z');
  const w2 = wakePlan(kg, Array.from({ length: 8 }, (_, i) => `2026-11-22T0${i}:00:00Z`), '2026-11-22T09:00:00Z');
  const w3 = wakePlan(kg, ['2026-11-21T10:00:00Z'], '2026-11-22T01:00:00Z');
  ok('起床: 最後から 1 時間後・日本時間の 1 日 8 回まで・過ぎていれば今', w1.book && w1.at === '2026-11-22T02:00:00.000Z' && !w2.book && w3.book && w3.at === '2026-11-22T01:00:00.000Z' && !wakePlan(null, [], '2026-11-22T00:00:00Z').book);
  const n = { id: 'n1', ask: 'a', options: ['止める'], since: '2026-11-22', state: 'waiting', notice_until: '2026-11-22T13:00+09:00' };
  ok('予告のカード: 形（時刻・止める 1 つ）', !lintApproval(n).length && lintApproval({ ...n, notice_until: 'あとで' }).length === 1 && lintApproval({ ...n, options: ['止める', '進む'] }).length === 1);
  const f = foldApprovals([n], '2026-11-22', [], undefined, Date.parse('2026-11-22T04:01:00Z'));
  const g = foldApprovals([n], '2026-11-22', [], undefined, Date.parse('2026-11-22T03:59:00Z'));
  ok('予告のカード: 時刻を過ぎたら畳む・前は人の番に出る', f.stale.length === 1 && /予告/.test(f.stale[0].why) && g.active.length === 1 && noticeAt(n.notice_until) === '11/22 13:00');
  const data = [{ theme: 't', enabled: true, state: 'go', keepGoing: kg, wakes: ['2026-11-22T00:00:00Z'] }];
  ok('起きていない: 2 時間を超えたら System Issues', audit({ now: '2026-11-22T03:00:00Z', data, patrol: { last_run: '2026-11-22T03:00:00Z', records: [] } }).some((x) => x.kind === 'asleep') && !audit({ now: '2026-11-22T01:30:00Z', data, patrol: { last_run: '2026-11-22T01:30:00Z', records: [] } }).some((x) => x.kind === 'asleep'));
  const held = [{ ...data[0], wakeHold: { until: '2026-11-23T00:00:00Z', why: '数字が明朝まで来ない' } }];
  ok('起きていない: wake_hold の間は出さない・過ぎて起きなければ出す', !audit({ now: '2026-11-22T03:00:00Z', data: held, patrol: { last_run: '2026-11-22T03:00:00Z', records: [] } }).some((x) => x.kind === 'asleep') && audit({ now: '2026-11-23T03:00:00Z', data: held, patrol: { last_run: '2026-11-23T03:00:00Z', records: [] } }).some((x) => x.kind === 'asleep'));
}

// IDEA（2026-11-22 hub_20261122）
{
  const d = mkdtempSync(join(tmpdir(), 'idea-'));
  const put = (n, t) => { mkdirSync(join(d, 'ideas', n), { recursive: true }); writeFileSync(join(d, 'ideas', n, 'note.md'), t); };
  put('2026-11-20_a', '---\nstatus: taken   # 拾った\ntaken_by: P3-20\ndate: 2026-11-20\n---\n# ペンを足す\n');
  put('2026-11-21_b', '---\nstatus: what\n---\n本文だけ\n');
  mkdirSync(join(d, 'ideas', 'x'), { recursive: true });
  const xs = loadIdeas(d);
  ok('IDEA: note.md の状態・担当・題を読み、新しい順・知らない状態は new・note の無いものは数えない', xs.length === 2 && xs[0].name === '2026-11-21_b' && xs[0].status === 'new' && xs[0].title === '2026-11-21_b' && xs[1].status === 'taken' && xs[1].taken_by === 'P3-20' && xs[1].title === 'ペンを足す', JSON.stringify(xs));
  rmSync(d, { recursive: true, force: true });
}

{
  const none = explainLine({ packs: [], ratings: [] });
  const some = explainLine({ packs: [{ id: 'a', check: { errors: 0 } }, { id: 'b', check: { errors: 2 } }], ratings: [{ rating: 'good', pens: 1 }, { rating: 'unclear', stage: 'concrete', pens: 2 }] });
  ok('ROLES 説明者: 説明ページの数・検査合格・分かった率・分かりにくかった段・指摘', /まだ無い/.test(none) && /説明ページ 2 件（検査合格 1）/.test(some) && /分かった 1 \/ 2 回/.test(some) && /具体 1/.test(some) && /指摘 3 件/.test(some), some);
}

// 統括の宿題（2026-11-23 hub_duty_20261123）
{
  const reg = { projects: [{ code: 'P1', name: 'a', threads: [{ code: 'P1-00', role: 'P1 統括' }, { code: 'P1-20', role: '週次' }] }, { code: 'P2', name: 'b', threads: [{ code: 'P2-00', role: 'P2 統括' }] }] };
  const card = (id, from, extra = {}) => ({ id, from, ask: `${id} の問い`, since: '2026-11-22', ...extra });
  const approvals = { waiting: [card('c1', '週次'), card('c2', '週次', { pr: 9 }), card('c3', 'P2 統括'), card('c4', '週次')], decided: [] };
  const rec = (t, id, to) => ({ path: `docs/reviews/replies/approvals/${t}_${id}.md`, at: `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(9, 11)}:${t.slice(11, 13)}:${t.slice(13, 15)}Z`, seen: '', handed: null, to });
  const patrol = { last_run: '', records: [rec('20261122T010000Z', 'c1', null), rec('20261122T020000Z', 'c1', 'P1-20'), rec('20261122T010000Z', 'c2', null), rec('20261122T010000Z', 'c3', null), rec('20261101T010000Z', 'c4', null), rec('20261122T030000Z', 'c4', 'lead')] };
  const b = inboxOf('P1', { now: '2026-11-23T00:00:00Z', today: '2026-11-23', registry: reg, approvals, patrol, merged: [9], threads: { list: [] }, mail: [{ status: 'open', title: 'x' }, { status: 'done', title: 'y' }], ideas: [{ status: 'taken', taken_by: 'P1-20', title: 'i' }, { status: 'taken', taken_by: 'P2-00', title: 'j' }] });
  ok('inbox: 自分のプロジェクトの答えだけ・同じカードは最新 1 件・マージ済み・古い・統括が片づけた記録は出さない', b.answers.length === 1 && b.answers[0].card === 'c1' && b.answers[0].to === 'P1-20' && b.mail.length === 1 && b.ideas.length === 1, JSON.stringify(b));
  const c = inboxOf('P1', { now: '2026-11-23T00:00:00Z', today: '2026-11-23', registry: reg, approvals, patrol, merged: [9], threads: { list: [{ answered: ['c1'] }] } });
  ok('inbox: ステータスの answered にカードがあれば済み', c.answers.length === 0);
  {
    const rs = { last_run: '', records: [{ path: 'docs/reviews/replies/plan_x_20261129/20261129T074612Z_reply.md', at: '2026-11-22T05:00:00Z', to: 'P1-00' }] };
    const ap2 = { waiting: [{ id: 'p1-plan-x-sheet', sheet: 'https://v/review/sheets/plan_x_20261129.html' }], decided: [] };
    const s1 = inboxOf('P1', { now: '2026-11-23T00:00:00Z', today: '2026-11-23', registry: reg, approvals: ap2, patrol: rs, merged: [], threads: { list: [] } });
    const s2 = inboxOf('P1', { now: '2026-11-23T00:00:00Z', today: '2026-11-23', registry: reg, approvals: ap2, patrol: rs, merged: [], threads: { list: [{ answered: ['p1-plan-x-sheet'] }] } });
    ok('inbox: シートの答えは、それを聞いたカードの id を answered に書いても済み', s1.answers.length === 1 && s2.answers.length === 0, JSON.stringify([s1.answers, s2.answers]));
    ok('cardOfSheet: URL でも名前でも引ける・名前の一部では引かない', cardOfSheet([{ id: 'a', sheet: 'https://v/x/plan_x_20261129.html' }, { id: 'b', sheet: 'fb_1' }], 'plan_x_20261129')?.id === 'a' && cardOfSheet([{ id: 'b', sheet: 'fb_1' }], 'fb_1')?.id === 'b' && cardOfSheet([{ id: 'b', sheet: 'x_fb_1' }], 'fb_1') === null);
  }
  const d = mkdtempSync(join(tmpdir(), 'mail-')); mkdirSync(join(d, 'mail', 'P4'), { recursive: true });
  writeFileSync(join(d, 'mail', 'P4', '2026-11-21_P3_x.md'), '---\nto: P4\nfrom: P3\nstatus: open   # 待ち\n---\n# 刷ってほしい\n');
  const m = loadMail(d, 'p4');
  ok('inbox: mail/<P>/ の状態・送り元・題を読む', m.length === 1 && m[0].status === 'open' && m[0].from === 'P3' && m[0].title === '刷ってほしい', JSON.stringify(m));
  // ダッシュボードの Mail（2026-11-30）: 全宛先を 12 時間ごとの束に。open はずっと、済みは 3 日で消える
  {
    const e = mkdtempSync(join(tmpdir(), 'mailb-'));
    const put = (P, f, st, at) => { mkdirSync(join(e, 'mail', P), { recursive: true }); writeFileSync(join(e, 'mail', P, f), `---\nto: ${P}\nfrom: P3\nstatus: ${st}\nat: ${at}\n---\n# ${f}\n`); };
    put('P0', 'a.md', 'open', '2026-01-01T00:00:00Z'); put('P1', 'b.md', 'done', '2026-01-19T00:00:00Z'); put('P1', 'c.md', 'done', '2026-01-17T00:00:00Z'); put('P2', 'd.md', 'declined', '2025-12-01T00:00:00Z');
    const mb = mailBoard(e, '2026-01-20T00:00:00Z');
    ok('Mail: 開いたものは古くても出す・済みは 3 日まで出し、それより古いものは出さない', mb.open.length === 1 && mb.open[0].to === 'P0' && mb.done.map((x) => x.title).join() === 'b.md,c.md', JSON.stringify(mb));
    put('P4', 'r.md', 'read', '2025-12-01T00:00:00Z');
    const mr = mailBoard(e, '2026-01-20T00:00:00Z');
    ok('Mail: 読んだだけ（read）はまだ開いている側に出す', mr.open.some((x) => x.status === 'read') && !mr.done.some((x) => x.status === 'read'), JSON.stringify(mr));
    rmSync(join(e, 'mail', 'P4'), { recursive: true, force: true });
    const h = mailHtml(mb, (f) => `https://x/${f}`);
    { const st = mailSteps({ kind: 'ask', from: 'secretary', to: 'P3', status: 'read', at: '2026-12-06T10:00:00Z', read_at: '2026-12-06T10:02:00Z', handed: '2026-12-06T10:05:00Z cmsg_x' });
      const st2 = mailSteps({ kind: 'notice', status: 'open', at: '2026-12-06T10:00:00Z' }, '2026-12-06T10:01:00Z');
      const now = '2026-12-06T17:00:00Z'; const stall = { status: 'open', at: '2026-12-06T10:00:00Z', from: 'P1', to: 'P2', title: 't', file: 'mail/P2/a.md', kind: 'ask' };
      const hh = mailHtml({ open: [stall], done: [], seen: {}, now }, null);
      ok('連絡の段の印: 置いた→箱が起きた→読んだ→渡した→済み（知らせは渡したが無い・箱の起きた時刻で「起きた」）・読まれないまま 6 時間で赤', st.map((x) => x[0].replace(/^.*?(置いた|受け取り箱が起きた|受け取り箱が読んだ|担当スレッドへ渡した|済み)$/, '$1')).join('>') === '置いた>受け取り箱が起きた>受け取り箱が読んだ>担当スレッドへ渡した>済み' && st.filter((x) => x[1]).length === 4 && st2.length === 4 && st2[1][1] === '2026-12-06T10:01:00Z' && !st2[2][1] && MAIL_STALL_H === 6 && mailStalled(stall, now) && !mailStalled(stall, '2026-12-06T15:00:00Z') && /class="row mail stall"/.test(hh) && /読まれていない 7 時間/.test(hh) && /class="sig"/.test(hh) && st[0][0] === '秘書が置いた' && st[2][0] === 'P3の受け取り箱が読んだ' && /P1 → P2/.test(hh)); }
    ok('Mail: 12 時間ごとの束（畳んだまま・件数）・時刻（日本時間）・送り元 → 宛先・題のリンク', !h.includes('<details open') && h.includes('1/1 00:00〜12:00　1 件（open 1）') && h.includes('1/19 00:00〜12:00　1 件<') && h.includes('P3 → P0') && h.includes('href="https://x/mail/P0/a.md"'), h.slice(0, 400));
    rmSync(e, { recursive: true, force: true });
  }
  rmSync(d, { recursive: true, force: true });
}

// 運用の宣言・立ち上げ・hub 当番（2026-11-23 p0_ops_20261123）
{
  const d = mkdtempSync(join(tmpdir(), 'ops-'));
  writeFileSync(join(d, 'operations.json'), JSON.stringify({ projects: [{ code: 'P0', name: '運用', instruction: 'ops/P0.md' }, { code: 'x' }], duties: [
    { id: 'hub', project: 'P0', thread: 'P0-10', role: '当番', cron: '16 * * * *', prompt: 'ops/h.md', seen: 'patrol', max_gap_h: 3, model: 'sonnet' },
    { id: 'm', project: 'P0', cron: '1 * * * *', prompt: 'x', model: 'gpt' },
    { id: 'chk', project: 'P0', thread: 'P0-30', role: '点検', cron: 'CRON_TZ=Asia/Tokyo 20 9 * * *', prompt: 'ops/c.md', seen: 'thread:点検', max_gap_h: 30 },
    { id: 'w', project: 'P0', thread: 'P0-20', role: '週次', cron: 'CRON_TZ=Asia/Tokyo 50 6 * * 1', prompt: 'ops/w.md', seen: 'git:x', max_gap_h: 200 },
    { id: 'in', project: '*', role: '受け取り箱', cron: 'CRON_TZ=Asia/Tokyo 40 7,18 * * *', prompt: 'ops/i.md', model: 'haiku' },
    { id: 'bad', project: 'P0', cron: '1 * * * *', prompt: 'x', seen: 'nope' }] }));
  const ops = loadOps(d);
  ok('ops: 読める役と誤りを分ける', ops.projects.length === 1 && ops.duties.length === 4 && ops.errors.length === 3 && ops.duties[0].model === 'sonnet', JSON.stringify(ops.errors));
  const st = opsStatus(ops, { now: '2026-11-23T12:00:00Z', patrol: { last_run: '2026-11-23T07:00:00Z' }, threads: { list: [] }, gitAt: () => '2026-11-23T06:51:00+09:00' });
  ok('ops: 最終実行と止まり（間隔超え・記録なし・点検しない役）', /5 時間/.test(st[0].lapse) && /一度も/.test(st[1].lapse) && !st[2].lapse && st[2].seen === '2026-11-22T21:51:00.000Z' && !st[3].lapse && !st[3].seen, JSON.stringify(st.map((x) => x.lapse)));
  ok('cron を読める形に', cronText('16 * * * *') === '毎時 16 分' && cronText('CRON_TZ=Asia/Tokyo 40 7,18 * * *') === '毎日 7:40・18:40' && cronText('CRON_TZ=Asia/Tokyo 50 6 * * 1') === '月曜 6:50');
  const bt = bootstrapText(ops, 'hub', () => '指示文');
  ok('bootstrap: プロジェクト指示・最初の 1 文・各統括の定期実行', /## P0 運用/.test(bt) && /指示文/.test(bt) && /役 3 件/.test(bt) && /hub\/ops\/h\.md/.test(bt) && /各プロジェクトの統括/.test(bt) && /hub\/ops\/i\.md/.test(bt), bt);
  ok('bootstrap: モデルを決めた役は「モデル Sonnet」「モデルは Haiku にして」を書く', /当番[^\n]*モデル Sonnet/.test(bt) && /モデルは Haiku にして/.test(bt), bt.slice(-400));
  const a = audit({ now: '2026-11-23T12:00:00Z', patrol: { last_run: '2026-11-23T12:00:00Z', records: [] }, duties: st });
  ok('audit: 止まった役は System Issues（duty）', a.filter((x) => x.kind === 'duty').length === 2);
  rmSync(d, { recursive: true, force: true });
  const reg = { projects: [{ code: 'P1', name: 'a', threads: [{ code: 'P1-20', role: '週次' }] }] };
  const approvals = { waiting: [{ id: 'c1', from: '週次', ask: 'q', since: '2026-11-22', sheet: 'https://x/review/sheets/s1.html' }], decided: [] };
  ok('ownerOf: カードの担当・シートは sheet を持つカード・分からなければ既定', ownerOf('r/approvals/20261122T010000Z_c1.md', approvals, reg, 'P0-00') === 'P1-20' && ownerOf('r/s1/20261122T010000Z_reply.md', approvals, reg, 'P0-00') === 'P1-20' && ownerOf('r/zz/20261122T010000Z_reply.md', approvals, reg, 'P0-00') === 'P0-00');
  const prev = { last_run: '2026-11-23T11:00:00Z', records: [{ path: 'r/approvals/20261122T010000Z_c1.md', at: '2026-11-22T01:00:00Z', seen: 'x', handed: 'x', to: 'P1-20' }] };
  const found = [{ path: 'r/approvals/20261122T010000Z_c1.md' }, { path: 'r/s1/20261123T113000Z_reply.md' }, { path: 'r/approvals/20261123T113000Z_test-a.md' }, { path: 'r/old/20261101T000000Z_reply.md' }];
  const r = dutyRun(prev, found, { now: '2026-11-23T12:00:00Z', approvals, registry: reg, fallback: 'P0-00' });
  ok('dutyRun: 新しい記録だけ足して担当の印（試しのカード・1 日より古い・既にあるものは除く）', r.ran && r.added === 1 && r.handed.length === 1 && r.handed[0].to === 'P1-20' && r.patrol.last_run === '2026-11-23T12:00:00Z', JSON.stringify(r));
  const q = dutyRun(prev, [], { now: '2026-11-23T12:00:00Z', approvals, registry: reg });
  ok('dutyRun: 新しい記録が無く 2 時間以内なら何もしない', !q.ran && q.patrol === prev);
}

ok('最終更新: 日本時間で出し、古さは開いた端末で赤くする（印 data-built）', builtStamp('2026-11-23T12:05:00Z').includes('最終更新 11/23 21:05') && builtStamp('2026-11-23T12:05:00Z').includes('data-built="2026-11-23T12:05:00.000Z"') && builtStamp('x') === '' && renderRoom([], {}, { today: '2026-01-11', now: '2026-01-11T00:00:00Z' }).includes('class="built"'));
// 11. 立ち上げ（状態遷移）と配置
{
  const flow = loadFlow();
  ok('setup: 最初は「使い方」を聞き、道具だけならほかは聞かない', nextState(flow, {}).id === 'use' && nextState(flow, { use: 'tools' }) === null && suActive(flow, { use: 'tools' }).length === 1);
  const a1 = withDefaults(flow, { use: 'auto' });
  ok('setup: ★ で答えると全部入り（claude.ai・この PC のサーバー・受け口あり・秘書はチャット）', a1.leads === 'claude-ai' && a1.schedule === 'claude-ai' && a1.dashboard === 'local' && a1.receiver === 'server' && a1.secretary === 'chat' && nextState(flow, a1) === null, JSON.stringify(a1));
  const a2 = suAnswer(flow, a1, 'dashboard', 'file').answers;
  ok('setup: ファイルに選び直すと受け口の答えは消え、受け口は聞かない', !('receiver' in a2) && nextState(flow, a2) === null);
  ok('setup: 無い状態・無い選択肢は誤り', !!suAnswer(flow, a1, 'nope', 'x').error && !!suAnswer(flow, a1, 'dashboard', 'mars').error);
  const ws = suAnswer(flow, a1, 'dashboard', 'workstation').answers;
  const pl = placesFor({ ...ws, secretary: 'duet' }, { port: 8765, name: 'ws01' }, 'hub', [{ id: 'secb', node: 'secb', role: '秘書への連絡', where: '手で決めた', store: 'Drive', seen: 'manual', keep: true }, { id: 'extra', node: 'x', role: '別の役', where: 'どこか', seen: 'manual' }]);
  ok('setup: 配置は答えから作り、keep の行と知らない行は残す。duet なら「秘書から統括へ」', pl.find((p) => p.id === 'secb').where === '手で決めた' && pl.some((p) => p.id === 'extra') && pl.some((p) => p.id === 'secr') && /ws01:8765/.test(pl.find((p) => p.id === 'dash').where), JSON.stringify(pl.map((p) => p.id)));
  const tmp = mkdtempSync(join(tmpdir(), 'auto-setup-'));
  mkdirSync(join(tmp, 'hub', '.local', 'replies', 's1'), { recursive: true }); writeFileSync(join(tmp, 'hub', '.local', 'replies', 's1', '20261128T010000Z_reply.md'), 'x');
  writeFileSync(join(tmp, 'seen.json'), JSON.stringify({ by: '当番', at: '2026-11-28T00:00:00Z' }));
  const st = placeStatus([{ id: 'duty', node: 'duty', role: 'hub 当番', where: 'x', seen: 'patrol', max_gap_h: 3 }, { id: 'f', node: 'f', role: 'f', where: 'x', seen: 'file:seen.json' }, { id: 'n', node: 'n', role: 'n', where: 'x', seen: 'file:none.json' }, { id: 'dash', node: 'dash', role: 'd', where: 'ワークステーション', seen: 'manual' }, { id: 'r', node: 'r', role: 'r', where: 'x', seen: 'dir:hub/.local/replies' }],
    { root: tmp, patrol: { last_run: '2026-11-27T00:00:00Z' }, now: '2026-11-28T01:00:00Z', server: { allow: [] } });
  ok('setup: 止まり（時間切れ・まだ動いていない・ワークステーションの allow が空）と、file / dir の最後', /25 時間/.test(st[0].lapse) && !st[1].lapse && st[1].by === '当番' && /まだ/.test(st[2].lapse) && /allow/.test(st[3].lapse) && !!st[4].at && !st[4].lapse, JSON.stringify(st.map((x) => x.lapse)));
  const g = { meta: { size: { w: 900, h: 800 } }, nodes: [{ id: 'duty', label: 'hub 当番', x: 100, y: 100, w: 240, h: 100 }, { id: 'secr', label: '秘書から統括へ', x: 0, y: 0, w: 240, h: 100, props: { place_only: true } }, { id: 'you', label: '人', x: 0, y: 0 }], edges: [{ id: 'e', from: 'secr:t', to: 'duty' }, { id: 'f', from: 'you', to: 'duty' }] };
  const pg = placeGraph(g, [{ ...st[0], node: 'duty', at: '2026-11-27T00:00:00Z' }]);
  ok('配置の図: 箱の 2 行目は「どこで · 時刻」、止まりは ✗、使わない place_only の箱と線は消す', pg.nodes.find((n) => n.id === 'duty').label === '✗ hub 当番' && /^x · 11\/27/.test(pg.nodes.find((n) => n.id === 'duty').sublabel) && !pg.nodes.some((n) => n.id === 'secr') && pg.edges.length === 1 && pg.meta.size.w > 900, JSON.stringify(pg.nodes[0]));
  ok('配置の図: 配置が無ければ place_only だけ消して、ほかはそのまま', placeGraph(g, []).nodes.length === 2 && placeGraph(g, []).nodes[0].x === 100);
  ok('受け口: 置き場所の名前は安全な文字だけ（../ を通さない）', replyPath('../../etc', 'reply', new Date('2026-11-28T01:02:03Z')) === '_.._etc/20261128T010203Z_reply.md' && /^a_b\/\d{8}T\d{6}Z_xy\.md$/.test(replyPath('a b', 'x/y')));
  ok('受け口: 入れるのはこの PC と allow の IP だけ', suAllowed('127.0.0.1', []) && suAllowed('::ffff:10.0.0.5', ['10.0.0.5']) && !suAllowed('10.0.0.6', ['10.0.0.5']));
  ok('受け口: 届いた答えを duty が読む形（<シート>/<時刻>_<種類>.md）で一覧にする', localReplies(join(tmp, 'hub')).length === 1 && localReplies(join(tmp, 'hub'))[0].path === 's1/20261128T010000Z_reply.md');
  const cur = { answers: a1, server: { port: 8765 }, places: [] }; writeSetup(join(tmp, 'hub'), flow, cur, { root: tmp });
  const ld = loadSetup(join(tmp, 'hub')); const room = JSON.parse(readFileSync(join(tmp, 'hub', 'room.json'), 'utf8'));
  ok('setup の書き出し: setup.json・room.json（受け口と URL）・.local の .gitignore', ld.answers.dashboard === 'local' && ld.places.length >= 6 && room.reply_script === '/_reply/reply.js' && room.page_base === 'http://127.0.0.1:8765/room/' && existsSync(join(tmp, 'hub', '.local', '.gitignore')));
  writeFileSync(join(tmp, 'hub2.json'), '{}'); mkdirSync(join(tmp, 'h2'), { recursive: true }); writeFileSync(join(tmp, 'h2', 'room.json'), '{"title":"x","page_base":"https://例"}');
  writeSetup(join(tmp, 'h2'), flow, { answers: { ...a1, dashboard: 'cloud' }, server: {}, places: [] }, { root: tmp });
  ok('setup の書き出し: 非公開のホストのときは人が書いた room.json に触らない', readFileSync(join(tmp, 'h2', 'room.json'), 'utf8') === '{"title":"x","page_base":"https://例"}');
  // サーバー: 受け口に答えを送ると .local/replies に 1 件。外へ出るパスは 404
  const srv = suServe({ dir: join(tmp, 'hub'), root: tmp, host: '127.0.0.1', port: 0, build: (f) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, '<html><body>room</body></html>'); } });
  await new Promise((r) => srv.on('listening', r)); const port = srv.address().port; const base = `http://127.0.0.1:${port}`;
  const post = await fetch(`${base}/api/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '## Decisions\n1. a', sheet: 'plan_x', kind: 'reply' }) }).then((r) => r.json());
  const page = await fetch(`${base}/room/`).then((r) => r.text()); const esc2 = await fetch(`${base}/room/%2e%2e/%2e%2e/setup.json`).then((r) => r.status);
  srv.closeAllConnections(); await new Promise((r) => srv.close(r));
  ok('サーバー: /api/reply で届き、/room/ に reply.js を差し込み、外のファイルは 404', post.ok && localReplies(join(tmp, 'hub')).some((x) => x.path.startsWith('plan_x/')) && /\/_reply\/reply\.js/.test(page) && esc2 === 404, JSON.stringify(post));
  // 見回りの決定（v1.2.0）: waiting のカードの記録だけを拾う・確かめ済みなら鍵なしで decided・手元のサーバーはその場で決める
  const hd = join(tmp, 'hd'); mkdirSync(join(hd, 'approvals'), { recursive: true });
  const card = (id, state) => writeFileSync(join(hd, 'approvals', `${id}.json`), JSON.stringify({ id, from: 'x', request: 'y', ask: 'z', options: ['使う', '使わない'], since: '2026-11-28', state }));
  card('w1', 'waiting'); card('d1', 'decided');
  const R = 'replies/approvals';
  const pend = pendingRecords(hd, [`${R}/20261128T010000Z_w1.md`, `${R}/20261128T000000Z_w1.md`, `${R}/20261128T000000Z_d1.md`, `${R}/20261128T000000Z_none.md`, 'replies/x/20261128T000000Z_w1.md']);
  ok('decide: waiting のカードの記録だけ、同じカードは古い 1 件だけ拾う', pend.length === 1 && pend[0].endsWith('000000Z_w1.md'), JSON.stringify(pend));
  const tr = applyApproval(hd, `---\nsheet: approvals\n---\n\n${JSON.stringify({ id: 'w1', chose: '使う' })}\n`, pend[0], '', '2026-11-28T00:00:00Z', true);
  ok('decide: 受け口で確かめ済み（trusted）なら鍵なしで decided にし、記録のパスを残す', tr.ok && JSON.parse(readFileSync(join(hd, 'approvals', 'w1.json'), 'utf8')).record === pend[0], JSON.stringify(tr));
  ok('decide: trusted でなければ鍵なしは今までどおり通さない', !applyApproval(hd, `---\na: 1\n---\n\n{}\n`, 'p', '', '2026-11-28T00:00:00Z').ok);
  const st2 = opsStatus({ duties: [{ id: 'inbox', seen: 'handoff', max_gap_h: 14 }] }, { now: '2026-11-28T20:00:00Z', patrol: { records: [{ path: 'a', at: '2026-11-28T01:00:00Z', handed: null }, { path: 'b', at: '2026-11-28T00:00:00Z', handed: '2026-11-28T02:00:00Z' }] } });
  const st3 = opsStatus({ duties: [{ id: 'inbox', seen: 'handoff', max_gap_h: 14 }] }, { now: '2026-11-28T20:00:00Z', patrol: { records: [{ path: 'b', at: '2026-11-28T00:00:00Z', handed: '2026-11-28T02:00:00Z' }] } });
  ok('ops: 受け取り箱（seen handoff）は渡していない答えが約束より古いと止まり、全部渡し済みなら止まりなし', st2[0].lapse && !st3[0].lapse, JSON.stringify([st2[0].lapse, st3[0].lapse]));
  { // audit・nudge の役の止まりも、担当が answered に書いたカードの記録は渡し済みと数える（2026-12-24: audit だけ answered を渡しておらず 20 時間と出続けた）
    const ad = join(tmp, 'audit-ans'); mkdirSync(join(ad, 'threads'), { recursive: true }); mkdirSync(join(ad, 'approvals'), { recursive: true });
    writeFileSync(join(ad, 'operations.json'), JSON.stringify({ duties: [{ id: 'inbox', project: '*', role: 'inbox', cron: '40 7 * * *', prompt: 'ops/inbox.md', seen: 'handoff', max_gap_h: 14 }] }));
    writeFileSync(join(ad, 'patrol.json'), JSON.stringify({ last_run: '2026-12-01T00:00:00Z', records: [{ path: 'replies/approvals/20261201T000000Z_x-old-1.md', at: '2026-12-01T00:00:00Z', handed: null }] }));
    const lapseOf = () => { try { return (auditInputsT(ad, '2026-12-24').duties.find((d) => d.id === 'inbox') || {}).lapse; } catch (e) { return `誤り ${e.message}`; } };
    const before = lapseOf();
    writeFileSync(join(ad, 'threads', 't1.json'), JSON.stringify({ role: 't1', updated: '2026-12-02', now: 'x', answered: ['x-old-1'], answers: { 'x-old-1': '済み' } }));
    const after = lapseOf();
    ok('audit: 担当が answered に書いたカードの記録で受け取り箱を止まりにしない（画面と同じ数え方）', !!before && !after, JSON.stringify([before, after]));
  }
  card('w2', 'waiting'); writeFileSync(join(hd, 'setup.json'), readFileSync(join(tmp, 'hub', 'setup.json')));
  const srv2 = suServe({ dir: hd, root: tmp, host: '127.0.0.1', port: 0, build: (f) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, '<html><body>room</body></html>'); }, onApproval: (text, path) => applyApproval(hd, `---\nlocal: 1\n---\n\n${text}\n`, path, '', '2026-11-28T00:00:00Z', true) });
  await new Promise((r) => srv2.on('listening', r));
  const pr2 = await fetch(`http://127.0.0.1:${srv2.address().port}/api/reply`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: JSON.stringify({ id: 'w2', chose: '使わない' }), sheet: 'approvals', kind: 'w2' }) }).then((r) => r.json());
  srv2.close();
  ok('サーバー: 承認ボタンは手元のサーバーがその場でカードを decided にする', pr2.decided?.ok && JSON.parse(readFileSync(join(hd, 'approvals', 'w2.json'), 'utf8')).state === 'decided', JSON.stringify(pr2));
  // 受け口のひな形 /api/verify: 正しい署名だけ valid・置き場の外のパスは 400（fetch を差し替えて試す）
  {
    const { onRequestPost } = await import('../templates/receiver/functions/api/verify.js');
    const key = 'k-test'; const p0 = 'replies/approvals/20261128T000000Z_w9.md'; const text = JSON.stringify({ id: 'w9', chose: '使う' });
    const rec = (sig) => `---\nsheet: approvals\nsig: ${sig}\n---\n\n${text}\n`;
    const env = { REPLY_HOST: 'h.example', REPLY_REPO: 'o/r', REPLY_ALLOWED_EMAIL: ['a', 'example.invalid'].join('@'), REPLY_GITHUB_TOKEN: 't', REPLY_SIGN_KEY: key };
    const call = async (path, body) => { const f0 = globalThis.fetch; globalThis.fetch = async () => new Response(body); try { return await (await onRequestPost({ request: new Request('https://h.example/api/verify', { method: 'POST', headers: { 'cf-access-authenticated-user-email': ['a', 'example.invalid'].join('@') }, body: JSON.stringify({ path }) }), env })).json(); } finally { globalThis.fetch = f0; } };
    const good = await call(p0, rec(signReply(key, p0, text))); const bad = await call(p0, rec(signReply('other', p0, text))); const out = await call('replies/x/../approvals/20261128T000000Z_w9.md', rec(''));
    const f1 = globalThis.fetch; globalThis.fetch = async () => new Response(rec(signReply(key, p0, text)));
    const svc = await (await onRequestPost({ request: new Request('https://h.example/api/verify', { method: 'POST', headers: { 'cf-access-jwt-assertion': 'x' }, body: JSON.stringify({ path: p0 }) }), env })).json();
    const none = await (await onRequestPost({ request: new Request('https://h.example/api/verify', { method: 'POST', body: JSON.stringify({ path: p0 }) }), env })).json();
    globalThis.fetch = f1;
    ok('受け口のひな形: /api/verify はサービストークン（メールなし・Access の印あり）でも答え、印が無ければ 403', svc.valid === true && none.error === 'access', JSON.stringify([svc, none]));
    ok('受け口のひな形: /api/verify は正しい署名だけ valid、置き場の外は 400', good.valid === true && bad.valid === false && out.ok === false, JSON.stringify([good, bad, out]));
  }
  rmSync(tmp, { recursive: true, force: true });
}

// 16. 書き忘れの催促（nudge）: 7 時前は置かない・プロジェクトごとに 1 件・同じ日は 1 回
{
  const dn = mkdtempSync(join(tmpdir(), 'nudge-'));
  const its = [{ kind: 'status', label: 'ステータスの書き忘れ', who: 'X', what: 'w', since: '2026-11-20', project: 'P2', thread: 'P2-10' }, { kind: 'patrol', label: '見回り', who: 'h', what: 'w', project: '' }];
  const early = nudgeFiles(dn, its, '2026-11-28T21:00:00Z');
  const first = nudgeFiles(dn, its, '2026-11-29T00:00:00Z');
  const again = nudgeFiles(dn, its, '2026-11-29T05:00:00Z');
  ok('催促は 7 時以降・1 日 1 回・スレッドの分だけ', early.length === 0 && first.length === 1 && again.length === 0 && /from: hub/.test(readFileSync(first[0], 'utf8')) && first[0].split('\\').join('/').endsWith('P2/2026-11-29_hub_nudge.md'), JSON.stringify(first));
  rmSync(dn, { recursive: true, force: true });
}

// 17. 入力待ち（live の blocked）は、古い人待ちでも・カードや waiting が無くても Action Required に出す（2026-11-29 P2 の連絡）
{
  const reg = { projects: [{ name: 'P2', code: 'P2', threads: [{ role: 'A', code: 'P2-10', url: 'https://x/?thread=cmsg_AAAAAAAA' }, { role: 'B', code: 'P2-50', url: 'https://x/?thread=cmsg_BBBBBBBB' }, { role: 'C', code: 'P2-60', url: 'https://x/?thread=cmsg_CCCCCCCC' }] }] };
  const threads = { list: [{ id: 'p2-10', role: 'A', updated: '2026-11-20', waiting: 's29 の OK' }, { id: 'p2-60', role: 'C', updated: '2026-11-20', waiting: '古い人待ち' }] };
  const live = { threads: { cmsg_AAAAAAAA: 'blocked', cmsg_BBBBBBBB: 'blocked' } };
  const o = { approvals: { waiting: [] }, threads, registry: reg, live, today: '2026-11-29' };
  const ar = threadWaits(o); const sys = threadWaits(o, true);
  ok('入力待ちは古くても Action Required・カードの無い入力待ちは仮の人待ち・入力待ちでない古いものは System Issues', ar.some((w) => w.code === 'P2-10') && ar.some((w) => w.code === 'P2-50' && /入力待ち/.test(w.waiting)) && !ar.some((w) => w.code === 'P2-60') && sys.some((w) => w.role === 'C') && !sys.some((w) => w.role === 'A'), JSON.stringify({ ar, sys }));
  const withCard = threadWaits({ ...o, approvals: { waiting: [{ from: 'B', thread: 'https://x/?thread=cmsg_BBBBBBBB' }] } });
  ok('カードがあれば入力待ちの仮の人待ちは出さない', !withCard.some((w) => w.code === 'P2-50'), JSON.stringify(withCard));
}

// 両方で答える（2026-11-29 計画シート answer_both_20261129）
{
  ok('ダッシュボードのカードの card（判断カードの id）を書ける・形が違えば誤り', !lintApproval({ id: 'x1', ask: 'a', options: ['A'], since: '2026-11-29', state: 'waiting', card: 'cmsg_01ABCdef' }).length && lintApproval({ id: 'x1', ask: 'a', options: ['A'], since: '2026-11-29', state: 'waiting', card: 'bad id!' }).length === 1);
  ok('ステータスの answers（チャットで選んだ答え）を書ける・形が違えば誤り', !lintThread({ role: 'R', updated: '2026-11-29', now: 'n', answers: { x1: 'A' } }).length && lintThread({ role: 'R', updated: '2026-11-29', now: 'n', answers: ['x1'] }).length === 1);
  const ans = answeredOf({ records: [] }, [{ updated: '2026-11-29', answered: [], answers: { x1: 'A 案' } }]);
  const f = foldApprovals([{ id: 'x1', ask: 'a', options: ['A 案'], since: '2026-11-29' }], '2026-11-29', [], ans);
  ok('チャットで答えたカードは「チャットで答えた（選んだ答え）」で畳む', !f.active.length && f.stale[0]?.why === 'チャットで答えた（A 案）', JSON.stringify(f));
  const reg = { projects: [{ code: 'P1', bell: 2301 }, { code: 'P2' }] };
  const ring = ringOf([{ to: 'P1-C03' }, { to: 'P1-00' }, { to: 'P2-10' }], reg);
  ok('呼び鈴は渡した答えのあるプロジェクトだけ・1 回ずつ・bell の無いプロジェクトは鳴らさない', ring.length === 1 && ring[0].project === 'P1' && ring[0].bell === 2301, JSON.stringify(ring));
}

// AI が自分でしたことの記録・常駐説明者（2026-11-29 計画シート autonomy_log_20261129）
{
  const st = (decisions) => ({ started: '2026-11-20', round: 1, rounds: {}, plans_used: 1, merges: [], waiting_human: [], decisions });
  const e1 = lint({ goal: 'g', budget: { plans: 3, rounds: 2, days: 30 }, merge_without_asking: [], always_ask: [], report: { entry: 'r.md', forms: ['doc'] }, enabled: true }, { questions: [] }, st([{ date: BASIS_SINCE, what: '進めた', by: 'AI' }]), BASIS_SINCE).errors;
  const e2 = lint({ goal: 'g', budget: { plans: 3, rounds: 2, days: 30 }, merge_without_asking: [], always_ask: [], report: { entry: 'r.md', forms: ['doc'] }, enabled: true }, { questions: [] }, st([{ date: '2026-11-21', what: '古い', by: 'AI' }, { date: BASIS_SINCE, what: '進めた', by: 'AI', basis: 'decide-cost', pr: 12 }]), BASIS_SINCE).errors;
  ok('AI の判断は basis が必須（BASIS_SINCE から）・古い記録は無くてよい', e1.some((x) => x.includes('basis')) && !e2.some((x) => x.includes('basis') || x.includes('pr ')), JSON.stringify([e1, e2]));
  const log = autonomyLog([{ theme: 't', decisions: [{ date: '2026-11-29', what: 'A', by: 'AI', basis: 'decide-cost' }, { date: '2026-11-29', what: 'H', by: '人' }], aiMerges: [{ date: '2026-11-28', pr: 5, what: 'M' }] }], '2026-11-29');
  ok('記録は AI の判断と案件のマージだけ・新しい順・マージの決まりは既定で merge-case', log.length === 2 && log[0].what === 'A' && log[1].basis === 'merge-case', JSON.stringify(log));
  const kg = { every_hours: 1, per_day: 8 };
  const never = explainerOf({ theme: 't', keepGoing: kg, wakes: [], explained: [], started: '2026-11-21', aiMerges: [] }, '2026-11-29T07:00:00Z');
  const fresh = explainerOf({ theme: 't', keepGoing: kg, wakes: [], explained: [], started: '2026-11-29', aiMerges: [] }, '2026-11-29T07:00:00Z');
  const stale = explainerOf({ theme: 't', keepGoing: kg, wakes: ['2026-11-27T00:00:00Z'], explained: [{ at: '2026-11-27T00:00:00Z', what: 'w' }], started: '2026-11-21', aiMerges: [{ date: '2026-11-28' }] }, '2026-11-29T07:00:00Z');
  ok('説明者: 一度も起きていない・始めた日は猶予・マージの後に書いていない', never.never && !fresh.never && !fresh.stale && stale.stale && !explainerOf({ theme: 't', keepGoing: null }, '2026-11-29T07:00:00Z'), JSON.stringify([never, fresh, stale]));
  const fin = explainerOf({ theme: 't', keepGoing: kg, wakes: [], explained: [], started: '2026-11-21', aiMerges: [], done: 3, total: 3 }, '2026-11-29T07:00:00Z');
  ok('説明者: 完了した案件は止まりにしない', fin.finished && !fin.never && !fin.stale && !fin.next, JSON.stringify(fin));
  { const reg = { projects: [{ code: 'P3', threads: [{ code: 'P3-50', role: 'explainer', cases: [] }] }, { code: 'P4', threads: [{ code: 'P4-C14', role: 'R', cases: ['sc'] }] }] };
    ok('説明ページの感想は案件のスレッドへ・案件でなければ説明者へ', ownerOf('r/explain_sc/20261130T021327Z_explain.md', { waiting: [], decided: [] }, reg, 'P0-00') === 'P4-C14' && ownerOf('r/explain_hub_x/20261130T021327Z_explain.md', { waiting: [], decided: [] }, reg, 'P0-00') === 'P3-50'); }
  ok('「戻して」の記録は案件を受け持つスレッドへ', ownerOf('review/replies/undo_t/20261129T070000Z_undo.md', { waiting: [], decided: [] }, { projects: [{ code: 'P3', threads: [{ code: 'P3-C21', role: 'R', cases: ['t'] }] }] }, 'P0-00') === 'P3-C21');
}

{
  const o = '---\nto: P0\nfrom: P4\nstatus: open\n---\n# 題\n本文\n\n## 返事\n';
  ok('mail-close: status を done にして返事を足すだけなら通る', mailCloseCheck(o, o.replace('status: open', 'status: done') + '済み\n') === '' && mailCloseCheck(o, o.replace('status: open', 'status: declined') + '見送り\n') === '');
  ok('mail-close: 本文の書き換え・返事なし・open のまま・元が open でないは誤り', !!mailCloseCheck(o, o.replace('status: open', 'status: done').replace('本文', '別') + 'x') && !!mailCloseCheck(o, o.replace('status: open', 'status: done')) && !!mailCloseCheck(o, o + 'x') && !!mailCloseCheck(o.replace('open', 'done'), o.replace('open', 'done') + 'x'));
  { const r = o.replace('status: open', 'status: read\nread_at: 2026-01-10T01:00:00Z');
    ok('mail-close: 受け取り箱の読んだ印（read と read_at だけ）は通る・知らせは done で通る', mailCloseCheck(o, r) === '' && mailCloseCheck(o.replace('status: open', 'kind: notice\nstatus: open'), o.replace('status: open', 'kind: notice\nstatus: done\nread_at: 2026-01-10T01:00:00Z')) === '');
    ok('mail-close: read から done（返事 1 行）は通る・read に本文の追記は誤り', mailCloseCheck(r, r.replace('status: read', 'status: done') + '済み\n') === '' && !!mailCloseCheck(o, r + 'x')); }
}

// 推進計画（charter・2026-11-30 計画シート charter_20261130）
{
  const bt = `goal: 部品を移す
out_of_scope: []
good_answer: []
budget: { plans: 3, rounds: 2, days: 9 }
merge_without_asking: [out/**]
always_ask: []
report: { entry: out/index.md, forms: [doc] }
targets:
  - 30 点のうち 24 点が一致・12/14 まで
steps:
  - { id: S1, title: 型ごと, items: [Q1] }
  - { id: S2, title: 回避案, items: [Q2, Q3] }
ai_decides:
  - 項目の順番とやり直し
wait_for_human:
  - 公開する
keep_going: { every_hours: 1, per_day: 8, notice_hours: 2, explainer: own }
enabled: true
`;
  const b = parseBrief(bt);
  const pl = { questions: [{ id: 'Q1', title: '型', ask: 'a', status: 'done' }, { id: 'Q2', title: '首', ask: 'b', status: 'doing', next: [{ who: '研究', do: '回避案を試す' }] }, { id: 'Q3', title: '肩', ask: 'c', status: 'doing', next: [{ who: '研究', do: 'fillet' }] }, { id: 'Q4', title: '照合', ask: 'd', status: 'todo', step: 'S2' }], forks: [] };
  const st = { started: '2026-11-25', round: 1, plans_used: [], merges: [], waiting_human: [{ ask: 'fillet をやめてよいか', item: 'Q3', card: 'p4-x' }] };
  const r = lint(b, pl, st, '2026-11-30');
  ok('推進計画: 目標・ステップ・AI が決めること を読み、人待ちは項目 Q3 だけを止める（案件は止めない）', !r.errors.length && !r.stops.length && String(r.held.Q3).startsWith('人の返事待ち') && stepOf(b, pl.questions[3]) === 'S2', JSON.stringify(r));
  const bad = lint({ ...b, steps: [{ id: 'S1', title: 'x', items: ['Q9'] }] }, pl, st, '2026-11-30');
  ok('推進計画: 計画に無い推進項目・知らないステップは誤り、ステップ外の問いは知らせ', bad.errors.some((e) => e.includes('Q9')) && lint(b, { ...pl, questions: [...pl.questions, { id: 'Q5', ask: 'e', status: 'todo', step: 'S9' }] }, st, '2026-11-30').errors.some((e) => e.includes('S9')) && lint({ ...b, steps: [{ id: 'S1', title: 'x', items: ['Q1'] }] }, pl, st, '2026-11-30').notes.some((n) => n.includes('Q2 はどのステップにも')));
  const ns = nextSteps(pl, r.held, b);
  ok('次の作業: ステップの順に出し、人待ちの項目は「この項目だけ待つ」', ns[0].startsWith('［S2］Q2（doing）研究: 回避案を試す') && ns.some((x) => x.startsWith('［S2］Q3（人待ち）この項目だけ待つ')) && !ns.some((x) => x.includes('研究: fillet')), ns.join(' | '));
  const ch = charterOf(b, pl, r.held);
  ok('推進計画の形: ステップごとの済み数と項目の状態', ch.steps[0].state === 'done' && ch.steps[1].done === 0 && ch.steps[1].total === 3 && ch.steps[1].items.find((x) => x.id === 'Q3').state === 'you' && ch.steps[1].items.find((x) => x.id === 'Q2').state === 'now' && ch.targets.length === 1);
  const h = charterHtml({ charter: ch, decisions: [{ date: '2026-11-30', what: '腕の前は面を直して再試行', by: 'AI', undo: '戻せる' }], keepGoing: b.keep_going, wakes: ['2026-11-30T10:00:00Z'] }, '2026-11-30T10:30:00Z');
  ok('00 Charter: 目的・目標・ステップ・人待ち・AI が決めたこと・次の起床を出す', h.includes('部品を移す') && h.includes('24 点') && h.includes('回避案') && h.includes('人待ち') && h.includes('fillet をやめてよいか') && h.includes('腕の前は面を直して') && h.includes('11/30 20:00') && h.includes('1 件（その項目だけ待ち') && charterHtml({ charter: null }).includes('まだ無い'));
  const back = parseBrief(briefToYaml(b));
  ok('推進計画: ダッシュボードの書き出しで targets・steps・ai_decides が残る', back.targets[0] === b.targets[0] && back.steps[1].items.join() === 'Q2,Q3' && back.ai_decides[0] === '項目の順番とやり直し', briefToYaml(b));
  const an = answersOf(st, { decided: [{ id: 'p4-x', chose: 'やめてよい' }] }, { list: [] });
  const an2 = answersOf(st, { decided: [] }, { list: [{ answers: { 'p4-x': 'だめ' } }] });
  ok('答えを読む: ダッシュボードで決まったカード・チャットの答え（ステータスの answers）を項目に結び付ける', an[0].answer === 'やめてよい' && an[0].via === 'ダッシュボード' && an[0].item === 'Q3' && an2[0].answer === 'だめ' && an2[0].via === 'チャット' && !answersOf(st, { decided: [] }, { list: [] })[0].answer);
  // answers --apply: 人待ちを外し、人の決定として残す
  const dir = mkdtempSync(join(tmpdir(), 'ch-')); mkdirSync(join(dir, 'c1', 'inbox'), { recursive: true }); mkdirSync(join(dir, 'approvals'));
  writeFileSync(join(dir, 'c1', 'brief.yaml'), bt); writeFileSync(join(dir, 'c1', 'plan.json'), JSON.stringify(pl)); writeFileSync(join(dir, 'c1', 'status.json'), JSON.stringify(st));
  writeFileSync(join(dir, 'approvals', 'p4-x.json'), JSON.stringify({ id: 'p4-x', from: 'x', case: 'c1', ask: 'fillet をやめてよいか', options: ['やめてよい', 'だめ'], since: '2026-11-30', state: 'decided', chose: 'やめてよい', decided_at: '2026-11-30T11:00:00Z', by: 'human', record: 'r.md' }));
  const [code, out] = quiet(() => main(['answers', 'c1', '--apply', '--dir', dir, '--today', '2026-11-30']));
  const st2 = JSON.parse(readFileSync(join(dir, 'c1', 'status.json'), 'utf8'));
  ok('answers --apply: 答えが来た項目を waiting_human から外し、decisions に人の決定として足す', code === 0 && out.includes('Q3 ← 「やめてよい」') && st2.waiting_human.length === 0 && st2.decisions[0].by === '人' && st2.decisions[0].what.includes('やめてよい'), out);
  rmSync(dir, { recursive: true, force: true });
  // 常駐説明者: AI の判断の後・起床 3 回のあいだ書かなければ「書いていない」
  const ex = (o) => explainerOf({ keepGoing: b.keep_going, explained: [{ at: '2026-11-29T01:00:00Z', what: 'x' }], wakes: [], aiMerges: [], decisions: [], started: '2026-11-25', total: 3, done: 1, ...o }, '2026-11-30T12:00:00Z');
  ok('常駐説明者: AI が決めた後と、書かずに 3 回起きたら「書いていない」。書いていれば出ない', ex({ decisions: [{ date: '2026-11-30', by: 'AI', what: 'y' }] }).stale === false && ex({ decisions: [{ date: '2026-11-29', by: 'AI', what: 'y' }], explained: [{ at: '2026-11-28T01:00:00Z', what: 'x' }] }).stale === true && ex({ wakes: ['2026-11-29T02:00:00Z', '2026-11-29T03:00:00Z', '2026-11-29T04:00:00Z'] }).stale === true && ex({ wakes: ['2026-11-29T02:00:00Z'] }).stale === false && EXPLAIN_WAKES === 3);
}

// ---- 答えたあとの再開（2026-11-30 計画シート charter_20261130・P0）----
{
  const bt = `goal: g
out_of_scope: []
good_answer: []
budget: { plans: 3, rounds: 2, days: 30 }
merge_without_asking: [out/**]
always_ask: []
report: { entry: out/index.md, forms: [doc] }
steps:
  - { id: S1, title: 型, items: [Q1] }
  - { id: S2, title: 回避, items: [Q2, Q3] }
keep_going: { every_hours: 1, per_day: 8, notice_hours: 2, explainer: own }
enabled: true
`;
  const b = parseBrief(bt);
  const pl = { questions: [{ id: 'Q1', title: 'a', ask: 'a', status: 'doing', next: [{ who: '研究', do: 'd1' }] }, { id: 'Q2', title: 'b', ask: 'b', status: 'todo' }, { id: 'Q3', title: 'c', ask: 'c', status: 'todo' }] };
  const S = { started: '2026-11-30', round: 1, plans_used: [], merges: [] };
  const r = lint(b, pl, { ...S, waiting_human: [{ ask: '回避をどうするか', step: 'S2' }] }, '2026-11-30');
  ok('再開: step を書いた人待ちはそのステップの問いだけを止め、案件は止めない', !r.errors.length && !r.stops.length && r.held.Q2 && r.held.Q3 && !r.held.Q1, JSON.stringify(r));
  const rAll = lint(b, pl, { ...S, waiting_human: ['全体の問い'] }, '2026-11-30');
  ok('再開: 項目の無い人待ちは案件を止め、推進計画のある案件では知らせる', rAll.stops.length === 1 && rAll.waitStops === 1 && rAll.notes.some((x) => x.includes('聞いた項目だけ')));
  const d = mkdtempSync(join(tmpdir(), 'resume-')); mkdirSync(join(d, 'sc'), { recursive: true });
  writeFileSync(join(d, 'sc', 'brief.yaml'), bt); writeFileSync(join(d, 'sc', 'plan.json'), JSON.stringify(pl)); writeFileSync(join(d, 'sc', 'status.json'), JSON.stringify({ ...S, waiting_human: ['全体の問い'] }));
  const [code, out] = quiet(() => main(['wake', 'sc', '--dir', d, '--now', '2026-11-30T01:00:00Z']));
  ok('再開: 人待ちだけで止まっていても起床を予約し、起きたらまず答えを読むと出す', code === 0 && out.includes('予約する') && out.includes('まず答えを読む'), out);
  const [, o2] = quiet(() => main(['next', 'sc', '--dir', d]));
  ok('再開: next は人待ちのある案件で「起床を必ず予約する」と出す', o2.includes('必ず予約する'), o2);
  const sc = roomData(d, '2026-11-30').find((x) => x.theme === 'sc');
  ok('再開: 人待ちだけで止まる案件は waitOnly', sc.state === 'stop' && sc.waitOnly === true);
  const lap = audit({ now: '2026-11-30T09:00:00Z', data: [{ ...sc, wakes: ['2026-11-30T01:00:00Z'] }], registry: { projects: [] } });
  ok('再開: 人待ちで寝たままの案件を audit の「起きていない」が見つける', lap.some((x) => x.kind === 'asleep'), JSON.stringify(lap));
  rmSync(d, { recursive: true, force: true });
}

{
  { const t = mkdtempSync(join(tmpdir(), 'tpl-')); const d = mkdtempSync(join(tmpdir(), 'hub-')); mkdirSync(join(t, 'ops')); writeFileSync(join(t, 'ops', 'inbox.md'), 'v1');
    const a = syncHubTemplates(d, t); writeFileSync(join(t, 'ops', 'inbox.md'), 'v2'); const b = syncHubTemplates(d, t); const v2 = readFileSync(join(d, 'ops', 'inbox.md'), 'utf8');
    writeFileSync(join(d, 'ops', 'inbox.md'), 'mine'); writeFileSync(join(t, 'ops', 'inbox.md'), 'v3'); const c = syncHubTemplates(d, t);
    ok('ひな形: 無ければ置き、手で変えていなければ新しいひな形にし、手で変えたものは置き換えない', a.length === 1 && v2 === 'v2' && b.length === 1 && readFileSync(join(d, 'ops', 'inbox.md'), 'utf8') === 'mine' && /置き換えない/.test(c.join())); }
  { const d = mkdtempSync(join(tmpdir(), 'idea-')); const rec = 'docs/reviews/replies/ideas/20261201T143417Z_idea.md'; const txt = '---\nsheet: ideas\nkind: idea\n---\n\n# IDEA: HTML共創レポート\n\n本文\n';
    const a = importIdeas(d, [rec, 'docs/reviews/replies/x/20261201T143417Z_y.md'], () => txt); const b = importIdeas(d, [rec], () => txt); const l = loadIdeas(d);
    ok('IDEA: 受け口の記録を ideas/<日付>_<時刻>/ に new で置き、二度は置かない', a.join() === '2026-12-01_143417' && b.length === 0 && l.length === 1 && l[0].status === 'new' && l[0].title === 'HTML共創レポート');
    const delRec = 'docs/reviews/replies/ideas/20261202T010000Z_idea.md'; const delTxt = '---\nsheet: ideas\nkind: idea\n---\n\n# IDEA を消す\n\n消す: 2026-12-01_143417\n';
    const r1 = importIdeas(d, [rec, delRec], (q) => (q === delRec ? delTxt : txt)); const r2 = importIdeas(d, [rec, delRec], (q) => (q === delRec ? delTxt : txt));
    const left = loadIdeas(d).length; const bad = importIdeas(d, ['docs/reviews/replies/ideas/20261202T020000Z_idea.md'], () => '# IDEA を消す\n\n消す: ../x\n');
    ok('IDEA: 「消す: <名前>」の記録はそのフォルダを消し（置いた一覧には入れず removed に出す）、二度は消さず、元の記録をもう一度取り込まない。名前の形でないものは消さない', r1.length === 0 && r1.removed.join() === '2026-12-01_143417' && left === 0 && r2.length === 0 && r2.removed.length === 0 && bad.removed.length === 0 && bad.length === 1, JSON.stringify([r1, r1.removed, r2.removed, bad])); }
  { const A = await import('../bin/auto.mjs');
    ok('ボタンの記録: カードを出した日（日本時間）より前の記録は、同じ id で出し直したカードに当てない（2026-12-17）', A.recordBeforeCard('x/approvals/20261215T010000Z_p3-a.md', { since: '2026-12-16' }) === true && A.recordBeforeCard('x/approvals/20261215T160000Z_p3-a.md', { since: '2026-12-16' }) === false && A.recordBeforeCard('x/approvals/20261215T010000Z_p3-a.md', { since: '' }) === false); }
  { const A = await import('../bin/auto.mjs'); const r = mkdtempSync(join(tmpdir(), 'dead-')); mkdirSync(join(r, 'tazuna', 'hub', 'threads'), { recursive: true });
    const dp = A.deadPaths('tazuna/auto/threads/p2-30.json・p2-40.json を読み、tazuna/hub/threads/p1-wait.json と mail/<P>/x.md tazuna/hub/mail/<P>/a.md', r);
    ok('E2E の点検: 定期実行の指示文が、入れ物のフォルダごと無い置き場所を指していたら出す（作る前のファイル・<P> の形は出さない・2026-12-17 P2 の tazuna/auto/）', dp.join() === 'tazuna/auto/threads/p2-30.json', JSON.stringify(dp)); }
  { const A = await import('../bin/auto.mjs'); const d = mkdtempSync(join(tmpdir(), 'am-'));
    const a = A.answerMail(d, { id: 'p3-addproject-check-merge-5928b', chose: 'x', to: 'P3', now: '2026-12-17T00:00:00Z' }); const b = A.answerMail(d, { id: 'p3-addproject-check-merge-5928', chose: 'x', to: 'P3', now: '2026-12-17T00:00:00Z' }); const c = A.answerMail(d, { id: 'p3-addproject-check-merge-5928', chose: 'x', to: 'P3', now: '2026-12-17T00:00:00Z' });
    ok('答えの mail: 「もうある」は題の全文で比べる（id の頭が同じ・40 字を超える別のカードの答えも置く。同じカードは二度置かない・2026-12-17）', !!a && !!b && c === '', JSON.stringify([a, b, c]));
    mkdirSync(join(d, 'mail', 'P5'), { recursive: true }); const f = join(d, 'mail', 'P5', '2026-12-17_P3_x.md');
    const t0 = '---\nto: P5\nfrom: P3\nkind: ask\nstatus: open\nfor: P5-00\n---\n# x\n\n例:\nstatus: open\nread_at: 2026-12-15T00:00:00Z\nhanded: 2026-12-15T00:00:00Z lead\n'; writeFileSync(f, t0);
    A.markMailRead(d, 'P5', '2026-12-17T01:00:00Z'); const t1 = readFileSync(f, 'utf8'); const m = A.loadMail(d, 'P5')[0];
    const h = A.mailHand(d, 'mail/P5/2026-12-17_P3_x.md', 'lead', '2026-12-17T01:01:00Z'); const t2 = readFileSync(f, 'utf8');
    ok('mail の印: 本文に head を引用した行（status・read_at・handed）があっても、読んだ印・渡した印は頭に付き、mail-close も通る（2026-12-17）', m.status === 'read' && m.read_at === '2026-12-17T01:00:00Z' && h.already === false && /\nread_at: 2026-12-17T01:00:00Z\nhanded: 2026-12-17T01:01:00Z lead\n/.test(t2.split('---')[1] + '\n') && A.mailCloseCheck(t0, t1, 'mail/P5/x.md') === '' && A.mailCloseCheck(t0, t2, 'mail/P5/x.md') === '', JSON.stringify(t2)); }
  { const A = await import('../bin/auto.mjs'); const d = mkdtempSync(join(tmpdir(), 'e2ecopy-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
    writeFileSync(join(d, 'mail', 'P3', '2026-12-21_secretary_to-hub_P3_E2E.md'), '---\nto: P3\nfrom: secretary\nkind: ask\nstatus: open\nat: 2026-12-21T00:00:00Z\n---\n# to-hub_P3_E2E e2e-12210006\n\n宛先: P3\n');
    writeFileSync(join(d, 'mail', 'P3', '2026-12-21_P0_ask.md'), '---\nto: P3\nfrom: P0\nkind: ask\nstatus: open\nat: 2026-12-21T00:00:00Z\n---\n# ふつうの依頼\n\n本文\n');
    A.markMailRead(d, 'P3', '2026-12-23T00:00:00Z', { noHand: true }); const st = Object.fromEntries(A.loadMail(d, 'P3').map((m) => [m.title, m.status]));
    ok('受け取り箱: 秘書の to-hub から写した通し試験の連絡（kind ask・題に E2E e2e-）は読んだ回に済みにする。ふつうの依頼は済みにしない（2026-12-23）', st['to-hub_P3_E2E e2e-12210006'] === 'done' && st['ふつうの依頼'] !== 'done', JSON.stringify(st)); }
  { const d = mkdtempSync(join(tmpdir(), 'idea-del2-')); const a1 = importIdeas(d, ['x/ideas/20261201T010000Z_idea.md'], () => '# IDEA: 残す\n\nふつうのメモ\n');
    const a2 = importIdeas(d, ['x/ideas/20261201T020000Z_idea.md'], () => `# IDEA: 引用\n\n例の書き方:\n消す: ${a1[0]}\n`);
    ok('IDEA: ふつうの IDEA の本文に「消す: <名前>」の行があっても消さない（消すのは「# IDEA を消す」の記録だけ・2026-12-17）', a1.length === 1 && a2.length === 1 && a2.removed.length === 0 && loadIdeas(d).length === 2, JSON.stringify([a1, a2])); }
  { const A = await import('../bin/auto.mjs'); const s = A.drawAnswer({ nodes: [{ id: 'b1', type: 'rect', x: '50', y: '40', w: '100', h: '60' }] }); const z = A.drawAnswer({ nodes: [{ id: 'b2', type: 'rect', x: 10, y: 10, w: 0, h: 50 }] });
    const pd = A.pendingDraws(['a/../page-edit_memo-ai/20261216T020000Z_page-edit.md'], () => '', '2026-12-16T03:00:00Z');
    ok('メモの図の頼み: 文字の数は数として確かめ（"50"+"100" を外と誤らない）、幅・高さ 0 は ✗、.. を含む記録は拾わない（2026-12-17）', s.bad.length === 0 && s.out.nodes[0].w === 100 && z.bad.some((x) => /0 より大きく/.test(x)) && pd.length === 0, JSON.stringify([s.bad, z.bad, pd])); }
  { const d = mkdtempSync(join(tmpdir(), 'idea-')); writeFileSync(join(d, 'room.json'), JSON.stringify({ pr_owners: [{ project: 'P7', paths: ['docs/talks/**'] }] }));
    const fig = JSON.stringify({ diagrams: [{ nodes: [{ id: 'slide', type: 'rect' }, { id: 'ink1', type: 'ink' }] }] });
    const txt = `# 手描きの題\n\n手描きメモ。\n\n宛先: page:docs/talks/t1/deck.json#s3\n\n\`\`\`svg\n<svg viewBox="0 0 9 9"><path d="M0 0"/></svg>\n\`\`\`\n\n\`\`\`json\n${fig}\n\`\`\`\n`;
    const a = importIdeas(d, ['x/ideas/20261214T090000Z_idea.md'], () => txt); const dir = join(d, 'ideas', a[0]); const note = readFileSync(join(dir, 'note.md'), 'utf8'); const l = loadIdeas(d)[0];
    const bad = ideaFigure('```svg\n<svg onload="x()"></svg>\n```\n\n```json\n{"a":1}\n```');
    ok('IDEA: 手描きメモは絵を idea.svg・図を idea.json に分け、note.md は文だけ。スライド宛ては持ち場の P を候補にする',
      readFileSync(join(dir, 'idea.json'), 'utf8').trim() === fig && /^<svg/.test(readFileSync(join(dir, 'idea.svg'), 'utf8')) && !/```|宛先/.test(note) && /\nto: P7\npage: docs\/talks\/t1\/deck\.json\nslide: s3\n/.test(note) && l.svg && l.json && l.slide === 's3' && l.title === '手描きの題');
    ok('IDEA: 仕掛けのある絵（on〜=・script）と図でない JSON は取り出さない', bad.svg === '' && bad.json === '' && /"a":1/.test(bad.text));
    // 続きを描いたメモ: 前のメモを書き換える（新しい 1 件にしない）。清書は消し、済みは「新しい」へ戻す
    const fig2 = JSON.stringify({ diagrams: [{ nodes: [{ id: 'slide', type: 'rect' }, { id: 'ink1', type: 'ink' }, { id: 'n2', type: 'rect' }] }] });
    writeFileSync(join(dir, 'clean.svg'), '<svg/>'); writeFileSync(join(dir, 'note.md'), note.replace('status: new', 'status: done'));
    const txt2 = `# 手描きメモ 2\n\n宛先: idea\n\n続き: ${a[0]}\n\n\`\`\`svg\n<svg viewBox="0 0 9 9"><path d="M1 1"/></svg>\n\`\`\`\n\n\`\`\`json\n${fig2}\n\`\`\`\n`;
    const c2 = importIdeas(d, ['x/ideas/20261215T010000Z_idea.md'], () => txt2); const note2 = readFileSync(join(dir, 'note.md'), 'utf8');
    const c3 = importIdeas(d, ['x/ideas/20261215T020000Z_idea.md'], () => txt2.replace(a[0], '2026-01-01_000000'));
    ok('IDEA: 「続き: <前のメモ>」は前のメモの絵と図を書き換え、清書を消して「新しい」へ戻す（題・スライド宛ては残る）。前のメモが無ければ新しい 1 件（何の続きかの 1 行は残す）',
      c2.length === 1 && c2[0] === a[0] && loadIdeas(d).length === 2 && readFileSync(join(dir, 'idea.json'), 'utf8').trim() === fig2 && /M1 1/.test(readFileSync(join(dir, 'idea.svg'), 'utf8')) && !existsSync(join(dir, 'clean.svg')) && /\nstatus: new\n/.test(note2) && /\nupdated: 2026-12-15\n---/.test(note2) && /slide: s3/.test(note2) && /# 手描きの題/.test(note2) && c3.length === 1 && c3[0] !== a[0] && /続き: 2026-01-01_000000/.test(readFileSync(join(d, 'ideas', c3[0], 'note.md'), 'utf8')), JSON.stringify({ c2, c3, note2 })); }
}

// 使用量メーター（2026-12-01 usage_meter_20261201）
{
  const uc = usageConfig({ usage: { full_points: 100 } });
  ok('使用量: 設定は既定に重ねる', uc.full_points === 100 && uc.weights.opus === 5 && uc.included_minutes === 2000);
  ok('使用量: 月末見込みは経過日数で伸ばす', projectMonth(100, '2026-12-11T00:00:00Z') === 310);
  ok('使用量: 請求 API は今月の Actions の分だけ足す', minutesFromBilling([{ product: 'actions', unitType: 'Minutes', date: '2026-12-01T00:00:00Z', quantity: 12.4 }, { product: 'actions', unitType: 'Minutes', date: '2026-11-30T00:00:00Z', quantity: 99 }, { product: 'packages', unitType: 'GigabyteHours', date: '2026-12-01', quantity: 5 }], '2026-12') === 12);
  ok('使用量: 実行記録は 1 回ごとに分へ切り上げる', minutesFromRuns([{ status: 'completed', conclusion: 'success', run_started_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:01:10Z' }, { status: 'completed', conclusion: 'skipped', run_started_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:01Z' }, { status: 'in_progress', run_started_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:01Z' }], '2026-12') === 2);
  ok('使用量: cron の 1 日の回数', cronRunsPerDay('56 * * * *') === 24 && cronRunsPerDay('CRON_TZ=Asia/Tokyo 40 7,18 * * *') === 2 && Math.abs(cronRunsPerDay('50 6 * * 1') - 1 / 7) < 1e-9 && cronRunsPerDay('4 9-21/3 * * *') === 5);
  ok('使用量: 手入力の読み取り（受け口・秘書）', parseUsageInput('claude_week_pct: 42') === 42 && parseUsageInput('Claude 使用量：55%') === 55 && parseUsageInput('なし') === null);
  const ss = sessionsFromLog('@@ 2026-12-01T00:00:00Z\nx\nClaude-Session: https://a\n@@ 2026-12-01T00:40:00Z\nClaude-Session: https://a\n@@ 2026-12-01T01:00:00Z\nno');
  ok('使用量: コミットからセッションの時刻', ss['https://a'] && ss['https://a'].length === 2);
  const t = Date.parse('2026-12-02T00:00:00Z');
  const pt = claudePoints(ss, [], uc, t - 7 * 864e5, t);
  ok('使用量: 動いた時間は 30 分の枠の数', pt.hours === 1 && pt.points === 5 && pt.sessions === 1);
  const e0 = claudeEstimate({ sessions: ss, duties: [], inputs: [], now: '2026-12-02T00:00:00Z', c: uc });
  ok('使用量: 入力なしは仮の換算', e0.pct === 5 && !e0.calibrated);
  const e1 = claudeEstimate({ sessions: ss, duties: [], inputs: [{ at: '2026-12-01T12:00:00Z', pct: 40, via: 'ダッシュボード' }], now: '2026-12-02T00:00:00Z', c: uc });
  ok('使用量: 送った % から傾きで延ばす（1 点なら期間の始まりからの平均）', e1.calibrated && e1.method === 'slope' && e1.pct >= 40 && e1.pct <= 45 && e1.last_days === 0, JSON.stringify(e1));
  const cr = usageConfig({ usage: { reset: { dow: 5, hour: 1, tz: 9 }, full_points: 100 } });
  ok('使用量: 週の始まりは直前の金 1:00 JST', new Date(weekStart(Date.parse('2026-12-01T13:00:00Z'), cr)).toISOString() === '2026-11-26T16:00:00.000Z' && new Date(weekStart(Date.parse('2026-12-03T16:30:00Z'), cr)).toISOString() === '2026-12-03T16:00:00.000Z');
  const e2 = claudeEstimate({ sessions: ss, duties: [], inputs: [], now: '2026-12-02T00:00:00Z', c: { ...cr, inputs: [{ at: '2026-12-01T12:00:00Z', pct: 88 }] } });
  ok('使用量: 設定の入力・リセットまでの見込み', e2.calibrated && e2.pct >= 88 && e2.reset_at === '2026-12-03T16:00:00.000Z' && e2.projected > 88 && e2.lo <= e2.projected && e2.hi >= e2.projected);
  const th = tilesHtml({ ar: 2, projects: 1, threads: 3, research: 1, claude: e1, github: { fetched_at: '2026-12-01T00:00:00Z', used_min: 500, projected_min: 1700, included_min: 2000, source: 'billing' } }, '2026-12-02T00:00:00Z');
  ok('使用量: ≡ の箱は外側を押すか Esc で閉じる', th.includes("details.tilemenu[open]") && th.includes("e.key==='Escape'"));
  ok('使用量: 数字欄は 7 つ・≡ と入力欄つき', (th.match(/data-tile=/g) || []).length === 7 && th.includes('tilemenu') && th.includes('cu-send') && th.includes('25<span class="pc">%</span>') && th.includes('class="eye"') && th.includes('85%') && th.includes('stat warn" data-tile="github"'));

  // 送った % の並び（2026-12-09 計画シート usage_est_20261209）
  {
    const H = 3600e3; const ws = Date.parse('2026-12-03T16:00:00Z'); const o = { ws, end: ws + 7 * 864e5, rd: null, re: null, tz: 9, prev: null };
    const mon = Date.parse('2026-12-06T15:00:00Z'); // 月 0:00 JST
    const pts = [{ t: mon + 10 * H, p: 10 }, { t: mon + 20 * H, p: 20 }, { t: mon + 30 * H, p: 30 }];
    const m = cuModel(pts, o);
    ok('見積もり: 直近 3 点の傾きで延ばす', Math.abs(m.rate - 1) < 1e-9 && Math.abs(m.at(mon + 40 * H) - 40) < 1e-9 && m.hit === null && cuModel(pts.map((x) => ({ t: x.t, p: x.p + 30 })), o).hit === mon + 70 * H);
    const d = cuModel([...pts, { t: mon + 40 * H, p: 5 }], o);
    ok('見積もり: % が下がったらそこから新しい期間（前の傾きを借りる）', d.start === mon + 40 * H && d.per.length === 1 && Math.abs(d.rate - 1) < 1e-9 && Math.abs(d.at(mon + 50 * H) - 15) < 1e-9);
    const fri = Date.parse('2026-12-04T05:00:00Z'); const sat = Date.parse('2026-12-04T15:00:00Z'); // 金 14:00・土 0:00 JST
    const wk = cuModel([{ t: fri, p: 0 }, { t: sat, p: 10 }], { ...o, rd: 0.3, re: 2 });
    ok('見積もり: 平日の直近の傾きと、土日の実測の速さを別々に積む（倍率を掛けない）', Math.abs(wk.rd - 1) < 1e-9 && wk.re === 2 && Math.abs(wk.at(sat + 10 * H) - 30) < 1e-9);
    const wk2 = cuModel([{ t: sat, p: 10 }, { t: sat + 10 * H, p: 40 }], { ...o, rd: 0.5, re: 1 });
    { // 2026-12-10 人「74% なのに 100%」「回を重ねるごとに賢く」「週によって頑張る時と頑張らない時がある」
      const cR = usageConfig({ usage: { reset: { dow: 5, hour: 1, tz: 9 } } }); const w0 = weekStart(Date.parse('2026-12-04T16:00:00Z'), cR);
      const old = [{ t: w0 - 6 * 864e5, p: 10 }, { t: w0 - 3 * 864e5, p: 40 }]; // 先週: 0.5%/時くらい
      const busy = [...old, { t: w0 + 24 * H, p: 30 }, { t: w0 + 48 * H, p: 60 }]; // 今週: 1.25%/時
      const wl = weekLevel(busy, cR, w0 + 48 * H);
      ok('見積もり: 週の調子は過去の週の平均と比べ、観測が短いほど 1 に寄せて掛ける', wl.weeks === 1 && wl.factor > 1.3 && wl.factor < 2.5 && weekLevel(old, cR, w0 + 2 * H).factor === 1);
      const sent = [{ t: w0 + 10 * H, p: 10 }, { t: w0 + 20 * H, p: 30 }, { t: w0 + 27 * H, p: 43 }];
      const e = claudeEstimate({ sessions: [], duties: [], inputs: sent.map((x) => ({ at: new Date(x.t).toISOString(), pct: x.p })), now: new Date(w0 + 80 * H).toISOString(), c: cR });
      ok('見積もり: 推定は 99% まで（100% は送ったときだけ）・送ってから 6 時間で ≈ を付ける', e.pct <= 99 && e.stale_h === 53 && tilesHtml({ ar: 0, projects: 1, threads: 1, research: 0, claude: e, github: null }, new Date(w0 + 80 * H).toISOString()).includes('≈'));
      const lr = learnErrors([{ t: w0 + 1 * H, p: 1 }, { t: w0 + 11 * H, p: 11 }, { t: w0 + 21 * H, p: 21 }, { t: w0 + 31 * H, p: 41 }, { t: w0 + 41 * H, p: 51 }], cR);
      ok('見積もり: 送るたびに、その前までで当てたときの外れを数え、幅を決める', lr.n === 3 && lr.miss !== null && lr.band >= 0.15 && lr.band <= 0.8); }
    ok('見積もり: 直近の傾きが土日なら土日の速さ、平日は実測の平均', wk2.re === 3 && wk2.rd === 0.5);
    const asc = []; let p = 0; for (let h = 0; h < 7 * 24; h += 6) { const t = ws + h * H; const day = new Date(t + 9 * H).getUTCDay(); asc.push({ t, p }); p += (day === 0 || day === 6 ? 0.2 : 0.1) * 6; }
    const f = dayRates(asc, usageConfig({ usage: { reset: { dow: 5, hour: 1, tz: 9 } } }));
    ok('見積もり: 平日・土日の速さを送信の区間から学ぶ', f.learned && Math.abs(f.rd - 0.1) < 0.02 && Math.abs(f.re - 0.2) < 0.03, JSON.stringify(f));
    ok('見積もり: データが少なければ学ばない', !dayRates(pts, usageConfig({ usage: { reset: { dow: 5, hour: 1, tz: 9 } } })).learned);
    const ec = claudeEstimate({ sessions: {}, duties: [], inputs: pts.map((x) => ({ at: new Date(x.t).toISOString(), pct: x.p })), now: new Date(mon + 40 * H).toISOString(), c: usageConfig({ usage: { reset: { dow: 5, hour: 1, tz: 9 } } }) });
    const gj = cuGraphJs(ec.graph); const th2 = tilesHtml({ ar: 0, projects: 0, threads: 0, research: 0, claude: ec, github: null }, new Date(mon + 40 * H).toISOString());
    ok('見積もり: グラフのボタンと同じ式をページへ渡す', ec.method === 'slope' && ec.projected === 97 && gj.includes('function cuModel') && th2.includes('cu-gbtn') && th2.includes('cu-graph') && th2.includes('平日 1%/時'));
  }
}

// トークン設定（2026-12-04 計画シート token_budget_20261204）
{
  const cr = usageConfig({ usage: { reset: { dow: 5, hour: 1, tz: 9 } } });
  const now = '2026-12-04T10:00:00Z'; // 金 19:00 JST。週の始まりは 12/4 1:00 JST = 12/3 16:00Z
  const row = (session, at, cost, over = {}) => ({ at, session, label: session, project: 'P1', case: '', thread: '', kind: 'thread', cost, by_model: { 'claude-opus': cost }, context: 1000, ...over });
  const rows = [
    row('a', '2026-12-03T10:00:00Z', 100), row('a', '2026-12-04T09:00:00Z', 130, { context: 250000, case: 'case-a' }), // 週の前 100・今 130 → 30
    row('b', '2026-12-04T05:00:00Z', 50, { project: 'P3' }), // 週の中で始まった → 50
    row('c', '2026-12-04T09:00:00Z', 20, { project: 'P3', kind: 'duty', case: 'case-a' }),
  ];
  const tb = tokenBreakdown(rows, cr, now, 60);
  ok('トークン: 週の費用は最新 − 週の始まり以前の最後（週内に始まったら 0 を引く）', tb.top.find((x) => x.session === 'a').cost === 30 && tb.top.find((x) => x.session === 'b').cost === 50 && tb.total === 100, JSON.stringify(tb.top.map((x) => [x.session, x.cost])));
  ok('トークン: プロジェクト別・案件別・上位は多い順', tb.projects[0].key === 'P3' && tb.projects[0].cost === 70 && tb.cases[0].key === 'case-a' && tb.cases[0].cost === 50 && tb.top[0].session === 'b');
  ok('トークン: 週の % の手入力があれば取り分に掛ける', tb.projects[0].pct === 42 && tokenBreakdown(rows, cr, now).projects[0].pct === null);
  ok('トークン: 文脈が fat_tokens を超えたものを一覧に', tb.fat.length === 1 && tb.fat[0].session === 'a' && tokenBreakdown(rows, usageConfig({ usage: { fat_tokens: 300000 } }), now).fat.length === 0);
  ok('トークン: 上位は 10 件まで', tokenBreakdown(Array.from({ length: 15 }, (_, i) => row(`s${i}`, '2026-12-04T09:00:00Z', i + 1)), cr, now).top.length === 10);
  ok('トークン: 行を足すと同じ session・時刻は 1 件・古い行は落ちる', mergeRows([row('a', '2026-12-04T09:00:00Z', 1), row('z', '2026-10-01T00:00:00Z', 9)], [row('a', '2026-12-04T09:00:00Z', 2)], cr, now).length === 1 && mergeRows([], [row('z', '2026-10-01T00:00:00Z', 9)], cr, now).length === 0);
  ok('トークン: 幅の無い見込みは brake_pct 以上でつかうな', tokenBrake({ projected: 80 }, cr).on && tokenBrake({ projected: 80 }, cr).mode === 'save' && !tokenBrake({ projected: 79 }, cr).on && !tokenBrake(null, cr).on && tokenBrake({ projected: 50 }, usageConfig({ usage: { brake_pct: 50 } })).on);
{ const R = '2026-12-10T16:00:00Z'; const at = (h) => new Date(Date.parse(R) + h * 3600e3).toISOString(); const e = (h) => ({ method: 'slope', reset_at: R, hit_at: h === null ? null : at(h), projected: 100 });
  ok('トークン: 見込みの幅に 100% が入れば今のトークン設定のまま（人「ガンガンでちょうど 100% ならガンガンでいい」）', !tokenBrake({ ...e(-2.3), projected: 104, lo: 83, hi: 126 }, cr).on && tokenBrake({ ...e(-2.3), projected: 104, lo: 83, hi: 126 }, cr).reason.includes('今のトークン設定') && tokenBrake({ ...e(-8), projected: 130, lo: 110, hi: 150 }, cr).mode === 'save' && tokenBrake({ ...e(null), projected: 70, lo: 60, hi: 85 }, cr).mode === 'go');
  ok('トークン: ペース調整はリセットの前後 1 時間で使い切るのが目標（早い→抑える・遅い→使う）', tokenBrake(e(-8), cr).mode === 'save' && tokenBrake(e(-2.3), cr).mode === 'careful' && !tokenBrake(e(-0.5), cr).on && !tokenBrake(e(0.9), cr).on && tokenBrake(e(3), cr).mode === 'go' && tokenBrake(e(null), cr).mode === 'go' && !tokenBrake(e(-8), usageConfig({ usage: { brake_pct: null } })).on); }
ok('トークン: brake_pct が null ならブレーキは切れたまま', !tokenBrake({ projected: 150 }, usageConfig({ usage: { brake_pct: null } })).on);
  ok('トークン: トークン設定の優先は ブレーキ > ボタン > brief > rules > 既定', effectiveStance({ brake: { mode: 'save' }, button: 'go', brief: 'go', rules: 'go' }).mode === 'save' && effectiveStance({ button: 'go', brief: 'save' }).from === 'button' && effectiveStance({ brief: 'save', rules: 'go' }).from === 'brief' && effectiveStance({ rules: 'go' }).from === 'rules' && effectiveStance({}).mode === 'careful' && effectiveStance({ brief: 'ふつう' }).from === 'default');
  ok('トークン: ボタンの記録の読み取り', JSON.stringify(parseTokenMode('# x\n\ntarget: case-a\nmode: save\n')) === '{"target":"case-a","mode":"save"}' && parseTokenMode('mode: fast\ntarget: a') === null);
  ok('トークン: 案件ページのボタンは 3 つ・今のトークン設定は印つきで、押すと「いまもう」と出る', (stanceButtonsHtml('case-a', { mode: 'careful', from: 'default' }).match(/data-stance=/g) || []).length === 3 && stanceButtonsHtml('case-a', { mode: 'careful', from: 'default' }).includes('data-stance="careful" data-now="1"') && stanceButtonsHtml('case-a', { mode: 'careful', from: 'default' }).includes('いまもう') && stanceButtonsHtml('case-a', { mode: 'go', from: 'button' }).includes("kind:'token_mode'"));
  { // 余裕のときの案件の候補（2026-12-09 計画シート usage_suggest_20261209）
    const d = mkdtempSync(join(tmpdir(), 'sug-')); mkdirSync(join(d, 'ideas', 'x1'), { recursive: true }); mkdirSync(join(d, 'old')); mkdirSync(join(d, 'done')); mkdirSync(join(d, 'wk'));
    writeFileSync(join(d, 'ideas', 'x1', 'note.md'), '---\nstatus: new\nto: P3\n---\n# P3 研究の新しい置き場を作る\n');
    writeFileSync(join(d, 'old', 'brief.yaml'), 'goal: 船の試作の材料を選ぶ\nproject: P3\nenabled: false   # 止めた\n');
    writeFileSync(join(d, 'done', 'brief.yaml'), 'goal: 終わった件\nenabled: false   # 人が「終える」を選んだ\n');
    writeFileSync(join(d, 'wk', '2026-W50.md'), '# 週\n## 深掘り候補\n- 海の規則を調べる\n');
    const src = suggestSources(d, { issues: 2, weekly: join(d, 'wk') });
    const ws = Date.parse('2026-12-04T16:00:00Z'); const est = (proj) => ({ method: 'slope', projected: proj, reset_at: '2026-12-10T16:00:00Z', graph: { ws } });
    const go = { mode: 'go' };
    const late = suggestCard(est(70), go, src, { now: '2026-12-09T03:00:00Z' });
    const ids = new Set(); const again = suggestCard(est(70), go, src, { now: '2026-12-09T03:00:00Z', exists: (i) => (ids.add(i), true) });
    const card = late.card || {}; const lint = lintApprovalS ? lintApprovalS(card, 'x.json') : [];
    ok('候補: 週の後半・使い残す見込みのときだけ 3 件＋見送る（止めた・IDEA・System Issues から、終えた案件は出さない）',
      src.some((x) => x.kind === 'paused') && !src.some((x) => /終わった/.test(x.title)) && src.some((x) => x.kind === 'idea') && src.some((x) => x.kind === 'weekly')
      && card.options?.length === 4 && card.options[3] === '見送る' && card.then.length === 4 && /^p0-token-suggest-20261209$/.test(card.id)
      && suggestCard(est(70), go, src, { now: '2026-12-06T03:00:00Z' }).skip.includes('前半')
      && suggestCard(est(98), { mode: null }, src, { now: '2026-12-09T03:00:00Z' }).skip.includes('ガンガン')
      && suggestCard(est(97), go, src, { now: '2026-12-09T03:00:00Z' }).skip.includes('収まる') && again.skip.includes('今日'), JSON.stringify(late).slice(0, 300) + JSON.stringify(lint));
    rmSync(d, { recursive: true, force: true }); }
  ok('トークン: 節と数字欄', tokenSectionHtml({ ...tb, brake: true }).includes('ペース調整中') && tokenSectionHtml(null).includes('まだ集めていない') && tilesHtml({ ar: 0, projects: 1, threads: 1, research: 0, claude: null, github: null, token: { ...tb, brake: true, stance: 'つかうな' } }, now).includes('stat warn" data-tile="token"'));
  // ファイルを読む部分
  const td = mkdtempSync(join(tmpdir(), 'tok-'));
  try {
    mkdirSync(join(td, 'case-a')); writeFileSync(join(td, 'case-a', 'brief.yaml'), 'goal: g\ntoken_mode: save\n');
    mkdirSync(join(td, 'threads'));
    writeFileSync(join(td, 'registry.json'), JSON.stringify({ projects: [{ id: 'p1', code: 'P1', name: 'x', wake: { type: 'watcher', session: 'session_watcher01' }, threads: [{ role: 'lead', code: 'P1-00', kind: 'role', cases: ['case-a'], session: 'session_lead0001' }, { role: 'duty', code: 'P1-10', kind: 'role', scheduled: '毎時', cases: [], rules: { token_mode: 'go' } }] }] }));
    writeFileSync(join(td, 'threads', 'p1-10.json'), JSON.stringify({ role: 'duty', updated: '2026-12-04', now: 'x', session: 'session_duty00001' }));
    writeFileSync(join(td, 'threads', 'x.json'), JSON.stringify({ role: 'other', updated: '2026-12-04', now: 'x', session: 'bad id' }));
    const ts = tokenSessions(td);
    ok('トークン: 集めるセッションは registry・ステータスから（同じものは 1 件。古い registry の wake は読まない）', ts.length === 2 && !ts.some((x) => x.session === 'session_watcher01') && ts.find((x) => x.session === 'session_lead0001').case === 'case-a' && ts.find((x) => x.session === 'session_duty00001').kind === 'duty', JSON.stringify(ts));
    ok('トークン: ステータスの session は形を検査する', lintThread({ role: 'r', updated: '2026-12-04', now: 'x', session: 'bad id' }).length === 1 && lintThread({ role: 'r', updated: '2026-12-04', now: 'x', session: 'session_01abcdef' }).length === 0);
    ok('トークン: 案件のトークン設定は brief・スレッドは rules（案件は brief が先）', tokenStanceOf(td, 'case-a', usageConfig({})).from === 'brief' && tokenStanceOf(td, 'P1-10', usageConfig({})).mode === 'go' && tokenStanceOf(td, 'P1-00', usageConfig({})).mode === 'save' && tokenStanceOf(td, 'P1-99', usageConfig({})).from === 'default');
    const ap = applyTokenModes(td, [{ path: 'a', at: '2026-12-04T01:00:00Z', text: 'target: case-a\nmode: go\n' }, { path: 'b', at: '2026-12-04T02:00:00Z', text: 'target: nothing\nmode: go\n' }, { path: 'c', at: '2026-12-04T03:00:00Z', text: 'target: P1-10\nmode: save\n' }], (t) => t === 'case-a' || t === 'P1-10');
    ok('トークン: ボタンの反映は対象を確かめ、同じ記録は二度書かない', ap.done.length === 2 && ap.skipped.length === 1 && tokenStanceOf(td, 'case-a', usageConfig({})).from === 'button' && applyTokenModes(td, [{ path: 'a', at: '2026-12-04T01:00:00Z', text: 'target: case-a\nmode: save\n' }], () => true).done.length === 0);
    const cfg = usageConfig({});
    const b1 = tokenBrakeStep(td, { projected: 90 }, cfg, '2026-12-04T10:00:00Z');
    ok('トークン: ブレーキは入った回だけ知らせ、全案件が つかうな になる', b1.line && existsSync(join(td, 'token_mode.json')) && tokenStanceOf(td, 'case-a', cfg).mode === 'save' && tokenStanceOf(td, 'P1-10', cfg).from === 'brake' && tokenBrakeStep(td, { projected: 95 }, cfg, '2026-12-04T11:00:00Z').line === null);
    const b2 = tokenBrakeStep(td, { projected: 40 }, cfg, '2026-12-04T12:00:00Z');
    ok('トークン: 見込みが下がると解け、案件ごとのトークン設定に戻る', b2.line && !existsSync(join(td, 'token_mode.json')) && tokenStanceOf(td, 'P1-10', cfg).mode === 'save');
    const [code, out] = quiet(() => main(['token-mode', 'P1-99', '--dir', td]));
    ok('トークン: token-mode はトークン設定と決まりの表を出す', code === 0 && out.includes('だいじに') && out.includes('Sonnet') && out.includes('20 万'), out);
    const [, out2] = quiet(() => main(['token-sessions', '--dir', td]));
    ok('トークン: token-sessions は JSON を出す', JSON.parse(out2).length === 2);
    // 全体のボタン（2026-12-06 人の指示「節約とガンガンをダッシュボードで切り替えたい」）
    const g1 = applyTokenModes(td, [{ path: 'g', at: '2026-12-04T13:00:00Z', text: 'target: all\nmode: save\n' }], (t) => t === 'all');
    ok('全体のトークン設定: all の記録を受け、後で押した全体のボタンが案件のボタン・brief に勝つ', g1.done[0] === '全体=save' && globalMode(td) === 'save' && tokenStanceOf(td, 'P1-10', cfg).from === 'all' && tokenStanceOf(td, 'case-a', cfg).mode === 'save' && tokenStanceOf(td, 'all', cfg).mode === 'save');
    applyTokenModes(td, [{ path: 'h', at: '2026-12-04T14:00:00Z', text: 'target: case-a\nmode: go\n' }], () => true);
    ok('全体のトークン設定: その後に押した案件のボタンは案件だけ勝つ', tokenStanceOf(td, 'case-a', cfg).from === 'button' && tokenStanceOf(td, 'P1-10', cfg).from === 'all');
    ok('全体のトークン設定: つかうな では hub 当番は 4 時間おき（偶数時も休む・定期実行は書き換えない）', /4 時間おき/.test(tokenGate(td, 'hub-duty', cfg, '2026-12-04T13:56:00Z') || '') && /4 時間おき/.test(tokenGate(td, 'hub-duty', cfg, '2026-12-04T14:56:00Z') || '') && tokenGate(td, 'hub-duty', cfg, '2026-12-04T16:56:00Z') === null && tokenGate(td, 'watch', cfg, '2026-12-04T13:56:00Z') === null);
    ok('全体のトークン設定: つかうな は節約で止めたものに自動で 1 件', pausedOf(td).some((x) => /全体のトークン設定/.test(x.name)));
    applyTokenModes(td, [{ path: 'i', at: '2026-12-04T15:00:00Z', text: 'target: all\nmode: go\n' }], (t) => t === 'all');
    ok('全体のトークン設定: ガンガン では自動ブレーキがかからず、hub 当番は毎時', tokenBrakeStep(td, { projected: 99 }, cfg, '2026-12-04T15:10:00Z').line === null && !existsSync(join(td, 'token_mode.json')) && tokenGate(td, 'hub-duty', cfg, '2026-12-04T15:56:00Z') === null && !pausedOf(td).some((x) => /全体のトークン設定/.test(x.name)));
    mkdirSync(join(td, 'mail', 'P0'), { recursive: true }); writeFileSync(join(td, 'mail', 'P0', '2026-12-04_secretary_stance.md'), '---\nto: P0\nfrom: secretary\nat: 2026-12-04T16:00:00Z\n---\n# 節約\nトークン設定: 全体 つかうな\n');
    const sm = stanceMailOf(td); const g3 = applyTokenModes(td, sm, (t) => t === 'all');
    ok('秘書の一言: mail のトークン設定を時刻つきで反映し、二度は書かない', sm.length === 1 && sm[0].at === '2026-12-04T16:00:00Z' && g3.done[0] === '全体=save' && globalMode(td) === 'save' && applyTokenModes(td, stanceMailOf(td), () => true).done.length === 0);
    // AI が案件のトークン設定を決める（2026-12-06 計画シート secretary_ideas4_20261206 ④: 件数は AI・全体の範囲で上げ下げ両方・人の案件ボタンが勝つ）
    applyTokenModes(td, [{ path: 'j', at: '2026-12-04T18:00:00Z', text: 'target: all\nmode: save\n' }], (t) => t === 'all');
    setAiStance(td, 'P1-10', 'rest', '急ぎでない', '2026-12-04T18:10:00Z'); setAiStance(td, 'case-a', 'careful', '人の答えが来た', '2026-12-04T18:11:00Z');
    let refused = false; try { setAiStance(td, 'case-a', 'go', 'x', '2026-12-04T18:12:00Z'); } catch { refused = true; }
    const r1 = tokenStanceOf(td, 'P1-10', cfg); const r2 = tokenStanceOf(td, 'case-a', cfg); const plan = tokenPlan(td, cfg);
    applyTokenModes(td, [{ path: 'k', at: '2026-12-04T19:00:00Z', text: 'target: all\nmode: careful\n' }], (t) => t === 'all');
    const kept = JSON.parse(readFileSync(join(td, 'token_modes.json'), 'utf8')).ai;
    ok('AI のトークン設定: つかうな の範囲で休む・だいじにへ上げる、範囲の外（ガンガン）は断る、全体が変わると古い判断は効かない、ボタンの反映で ai を消さない', r1.from === 'ai' && r1.rest && r1.mode === 'save' && r2.from === 'ai' && r2.mode === 'careful' && refused && plan.range.includes('rest') && plan.cases.some((x) => x.case === 'case-a' && x.mode === 'careful') && tokenStanceOf(td, 'case-a', cfg).from === 'all' && kept && kept['P1-10'].under === 'save');
    ok('AI のトークン設定: 全体より後に押した人の案件ボタンは AI に勝つ', effectiveStance({ all: { mode: 'save', at: '1' }, button: 'go', buttonAt: '3', ai: { mode: 'rest', at: '2', under: 'save' } }).from === 'button' && effectiveStance({ all: { mode: 'save', at: '1' }, button: 'go', buttonAt: '0', ai: { mode: 'rest', at: '2', under: 'save' } }).from === 'ai');
    ok('秘書の一言: 「トークン設定: 全体 つかうな」「トークン設定: case-a ガンガン」を読む', parseTokenMode('トークン設定: 全体 つかうな').target === 'all' && parseTokenMode('- トークン設定：case-a ガンガン。').mode === 'go' && parseTokenMode('トークン設定: 全体 ふつう') === null);
    ok('全体のトークン設定: 最終更新の右の印に今の設定を出す', /トークン ガンガン/.test(tokenPillHtml({ mode: 'go', from: 'all' })) && /builtrow/.test(builtStamp('2026-12-08T00:00:00Z', tokenPillHtml({ mode: 'go', from: 'all' }))) && !/builtrow/.test(builtStamp('2026-12-08T00:00:00Z')));
    ok('全体のトークン設定: 入口のボタンは target all を送る', /data-theme="all"/.test(stanceButtonsHtml('all', { mode: 'go', from: 'all' })) && /全体のトークン設定/.test(stanceButtonsHtml('all', { mode: 'go', from: 'all' })));
  } finally { rmSync(td, { recursive: true, force: true }); }
}

// 自律研究のトークン効率の型（2026-12-04 計画シート auto_tokens_20261204）
{
  const A = await import('../bin/auto.mjs'); const U = await import('../bin/usage.mjs');
  const w = A.wakePlan({ every_minutes: 55, per_day: 8 }, ['2026-12-05T01:00:00Z'], '2026-12-05T01:10:00Z');
  ok('起床: every_minutes 55 なら 55 分後・割引の注意なし', w.at === '2026-12-05T01:55:00.000Z' && !/割引/.test(w.why), JSON.stringify(w));
  const w2 = A.wakePlan({ every_hours: 1, per_day: 8 }, ['2026-12-05T01:00:00Z'], '2026-12-05T01:10:00Z');
  ok('起床: 1 時間おきは割引が切れる注意を出す', /割引/.test(w2.why), w2.why);
  const lk = lint(parseBrief('goal: x\nout_of_scope: []\ngood_answer: [a]\nmerge_without_asking: []\nalways_ask: []\nbudget: { plans: 1, rounds: 1, days: 1 }\nkeep_going: { every_minutes: 55, per_day: 8, notice_hours: 2, explainer: own }\n'), { questions: [] }, {}, '2026-12-05');
  ok('lint: keep_going.every_minutes を受け付ける', !lk.errors.some((e) => /keep_going/.test(e)), lk.errors.join(' / '));
  const m = U.autoModels('careful'); ok('モデル: だいじに は研究と説明者（考える）が Opus・統括と Evaluator は Sonnet・読むだけ Haiku', m.research === 'opus' && m.think === 'opus' && m.lead === 'sonnet' && m.eval === 'sonnet' && m.make === 'sonnet' && m.read === 'haiku');
  ok('モデル: brief の models で上書き・つかうなは上書きより強い', U.autoModels('careful', { research: 'sonnet' }).research === 'sonnet' && U.autoModels('save', { research: 'opus' }).research === 'sonnet');
  const rows = [
    { at: '2026-12-03T00:00:00Z', session: 's1', cost: 10, by_model: { 'claude-opus-5-5': 9 } },
    { at: '2026-12-06T00:00:00Z', session: 's1', cost: 14, by_model: { 'claude-opus-5-5': 10, 'claude-sonnet-5-5': 3 } },
    { at: '2026-12-06T00:00:00Z', session: 'x', cost: 99, by_model: {} },
  ];
  const s = U.caseTokenStats(rows, ['s1'], ['2026-12-02T00:00:00Z', '2026-12-03T00:00:00Z', '2026-12-05T06:00:00Z', '2026-12-06T00:00:00Z'], ['2026-12-02T12:00:00Z', '2026-12-06T12:00:00Z'], '2026-12-05T00:00:00Z');
  ok('効き目: 型の前後で費用・1 起床あたり・Opus の割合を分ける', s.before.cost === 10 && s.after.cost === 4 && s.before.per_wake === 5 && s.after.per_wake === 2 && s.after.opus_share === 0.25 && s.before.done === 1 && s.after.done === 1, JSON.stringify(s));
  const d = mkdtempSync(join(tmpdir(), 'lean-'));
  mkdirSync(join(d, 'cx')); writeFileSync(join(d, 'cx', 'brief.yaml'), 'goal: x\nthreads: [P9-C01]\n');
  writeFileSync(join(d, 'registry.json'), JSON.stringify({ projects: [{ id: 'p9', code: 'P9', name: 'p9', threads: [{ role: 'r', code: 'P9-C01', session: 'sess-9' }] }] }));
  ok('トークン: brief.yaml の threads から案件に結び付ける', A.tokenSessions(d).some((x) => x.session === 'sess-9' && x.case === 'cx'), JSON.stringify(A.tokenSessions(d)));
  writeFileSync(join(d, 'out.md'), '成果: `cx/brief.yaml` と `cx/none.json`');
  const pc = A.precheck(d, readFileSync(join(d, 'out.md'), 'utf8'));
  ok('precheck: md に書いたパスの有無を AI なしで確かめる', pc.length === 2 && pc[0].ok && !pc[1].ok, JSON.stringify(pc));
  rmSync(d, { recursive: true, force: true });
}

{ // 定期実行の点検（2026-12-05）: 重複・一覧に無い・無い・モデル空・時刻違い・止まった古い版・tazuna の外
  const ops = { duties: [
    { id: 'hub', project: 'P0', role: 'hub-duty', cron: '56 * * * *', model: 'sonnet' },
    { id: 'inbox', project: '*', role: 'inbox', cron: 'CRON_TZ=Asia/Tokyo 40 7,18 * * *', cron_by: { P0: 'CRON_TZ=Asia/Tokyo 40 * * * *' }, model: 'haiku' }] };
  const T = (id, name, cron, enabled, model) => ({ id, name, cron_expression: cron, enabled, model });
  const r = triggerCheck(ops, [
    T('a', '[Scheduled] P0 hub-duty', '56 * * * *', true, 'claude-sonnet-5-5'),
    T('b', '[Scheduled] P0 inbox', 'CRON_TZ=Asia/Tokyo 40 * * * *', true, 'claude-haiku-5-5'),
    T('c', '[Scheduled] P1 inbox', 'CRON_TZ=Asia/Tokyo 40 7,18 * * *', true, ''),
    T('d', '[Scheduled] P1 inbox', 'CRON_TZ=Asia/Tokyo 40 7,18 * * *', true, 'claude-haiku-5-5'),
    T('e', '[Scheduled] P1 extra', '0 1 * * *', true, 'claude-haiku-5-5'),
    T('f', '[Scheduled] P2 inbox', 'old', false, 'claude-haiku-5-5'),
    T('g', 'Morning brief', '13 23 * * *', true, ''),
    { id: 'h', name: '[Scheduled] P0 once', cron_expression: '', run_once_at: 'x', enabled: true }], ['P0', 'P1', 'P2']);
  const ng = r.ng.join('\n');
  ok('triggers: 重複・モデル空・一覧に無い・無い', /重複: \[Scheduled\] P1 inbox が 2 本/.test(ng) && /モデル空/.test(ng) && /一覧に無い: \[Scheduled\] P1 extra/.test(ng) && /無い: \[Scheduled\] P2 inbox/.test(ng), ng);
  ok('triggers: cron_by の時刻は合格・止まった版は消す候補・tazuna の外と一回きりは数えない', r.ok.includes('[Scheduled] P0 inbox') && r.ok.includes('[Scheduled] P0 hub-duty') && r.drop.length === 1 && /P2 のスレッドで delete_trigger/.test(r.drop[0]) && r.outside.join() === 'Morning brief' && r.counts.on === 6, JSON.stringify(r));
}

// 連絡の通り道の全パターン検査（2026-12-06）: 道具で防ぐ穴
{
  const bare = '宛先: P3\n\n定期の仕事のモデル（秘書より）\n';
  const fixed = mailWithFront(bare, 'P3', '2026-12-05_secretary_x.md');
  ok('形の崩れた mail: 頭が無くても open と見る', mailIsOpen(bare) && mailIsOpen('---\nto: P3\n---\n# x\n') && !mailIsOpen('---\nstatus: read\n---\n'));
  ok('形の崩れた mail: 読んだ印の前に頭を足す（送り元はファイル名・中身は変えない）', /^---\nto: P3\nfrom: secretary\nkind: ask\nstatus: open\n---\n宛先: P3/.test(fixed) && mailWithFront(fixed, 'P3') === fixed);
  const d = mkdtempSync(join(tmpdir(), 'mailfront-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  writeFileSync(join(d, 'mail', 'P3', '2026-12-05_secretary_x.md'), bare);
  const before = loadMail(d, 'P3')[0];
  const marked = markMailRead(d, 'P3', '2026-12-06T00:00:00Z'); const after = readFileSync(join(d, 'mail', 'P3', '2026-12-05_secretary_x.md'), 'utf8');
  ok('形の崩れた mail: inbox --mark で read になり、次から宿題に残り続けない', before.status === 'open' && marked.length === 1 && loadMail(d, 'P3')[0].status === 'read' && /read_at: 2026-12-06/.test(after));
  ok('形の崩れた mail: その印だけの PR は mail-close を通る', mailCloseCheck(bare, after, 'tazuna/hub/mail/P3/2026-12-05_secretary_x.md') === '' && mailCloseCheck(bare, after.replace('宛先', '宛て'), 'tazuna/hub/mail/P3/2026-12-05_secretary_x.md') !== '');
  rmSync(d, { recursive: true, force: true });
  { // 片づけの道具: open のまま（読んだ印が main に無い）でも、頭の無い秘書の mail でも、mail-close を通る形で done と返事を置く
    const d = mkdtempSync(join(tmpdir(), 'mailreply-')); mkdirSync(join(d, 'mail', 'P1'), { recursive: true }); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
    const orig = '---\nto: P1\nfrom: P3\nkind: ask\nstatus: open\nat: 2026-12-05T15:17:00Z\n---\n# E2E 試し\n本文\n';
    writeFileSync(join(d, 'mail', 'P1', '2026-12-06_P3_e2e-test.md'), orig);
    const r = mailReply(d, 'mail/P1/2026-12-06_P3_e2e-test.md', '受け取った', { now: '2026-12-05T15:20:00Z' });
    const closed = readFileSync(join(d, 'mail', 'P1', '2026-12-06_P3_e2e-test.md'), 'utf8'); const rep = readFileSync(join(d, r.reply), 'utf8');
    const bare = '宛先: P3\n\n秘書の伝言\n'; writeFileSync(join(d, 'mail', 'P3', '2026-12-05_secretary_x.md'), bare);
    const r2 = mailReply(d, 'mail/P3/2026-12-05_secretary_x.md', 'わかった', { now: '2026-12-05T15:21:00Z', from: 'P3' });
    ok('片づけの道具 mail-reply: open からでも done＋返事（送り主の箱・kind: reply・reply_to）で、mail-close を通る', r.reply === 'mail/P3/2026-12-06_P1_re-e2e-test.md' && mailCloseCheck(orig, closed) === '' && /kind: reply\nreply_to: mail\/P1\/2026-12-06_P3_e2e-test.md\nstatus: open/.test(rep));
    ok('片づけの道具 mail-reply: 秘書（頭の無い mail）への返事は mail/S/ へ・二度目は断る', r2.reply.startsWith('mail/S/') && mailCloseCheck(bare, readFileSync(join(d, 'mail', 'P3', '2026-12-05_secretary_x.md'), 'utf8'), 'tazuna/hub/mail/P3/2026-12-05_secretary_x.md') === '' && (() => { try { mailReply(d, 'mail/P1/2026-12-06_P3_e2e-test.md', 'x'); return false; } catch { return true; } })());
    rmSync(d, { recursive: true, force: true });
  }
  { // mail-close: 日本語の名前の mail を済みにする PR を通す（git の diff が名前を化かして「M ではない」と誤っていた）
    const g = mkdtempSync(join(tmpdir(), 'mailclosejp-')); const run = (...a) => execFileSync('git', a, { cwd: g, stdio: 'ignore' });
    try {
      run('init', '-q'); mkdirSync(join(g, 'hub', 'mail', 'P3'), { recursive: true }); mkdirSync(join(g, 'hub', 'mail', 'S'), { recursive: true });
      const f = join(g, 'hub', 'mail', 'P3', '2026-12-05_secretary_E2E試し.md');
      writeFileSync(f, '---\nto: P3\nfrom: secretary\nkind: ask\nstatus: open\nat: 2026-12-05T15:18:06Z\n---\n# 試し\n本文\n');
      run('add', '.'); run('-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-qm', 'a'); run('update-ref', 'refs/remotes/origin/main', 'HEAD');
      mailReply(join(g, 'hub'), 'mail/P3/2026-12-05_secretary_E2E試し.md', '受け取った', { from: 'P3', now: '2026-12-05T15:48:00Z' });
      run('add', '.'); run('-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-qm', 'b');
      let rc = 0; try { execFileSync('node', [join(dirname(fileURLToPath(import.meta.url)), '../bin/auto.mjs'), 'mail-close', '--dir', join(g, 'hub')], { cwd: g, stdio: 'ignore' }); } catch (e) { rc = e.status; }
      ok('mail-close: 日本語の名前の秘書の mail を済みにする PR を通す', rc === 0);
    } finally { rmSync(g, { recursive: true, force: true }); }
  }
}

{ // 2026-12-06 秘書の写しが頭なしで置かれ、済みと書いても open のまま起こされ続けた
  const bare = '宛先: P3\n\n定期の仕事\n\n済み。統括が読んで対応済み（12/5）。\n';
  const fixed = '---\nto: P3\nfrom: secretary\nkind: notice\nstatus: done\n---\n' + bare;
  const P = 'tazuna/hub/mail/P3/2026-12-05_secretary_x.md';
  ok('頭なし mail: 頭を足して done にするだけなら mail-close が通す（返事の行は要らない）', mailCloseCheck(bare, fixed, P) === '' && mailCloseCheck(bare, fixed.replace('status: done', 'status: declined'), P) === '');
  ok('頭なし mail: 本文の書き換え・open のまま・知らない項目は通さない', !!mailCloseCheck(bare, fixed.replace('定期', '別'), P) && !!mailCloseCheck(bare, fixed.replace('status: done', 'status: open'), P) && !!mailCloseCheck(bare, fixed.replace('kind: notice', 'evil: x'), P));
  const d = mkdtempSync(join(tmpdir(), 'mailadd-'));
  const f = mailAdd(d, 'P3', { from: 'secretary', title: '定期の 仕事', body: '宛先: P3\n本文', now: '2026-12-05T21:00:00Z' });
  const f2 = mailAdd(d, 'P3', { from: 'secretary', title: '定期の 仕事', body: 'x', now: '2026-12-05T21:00:00Z' });
  const m = loadMail(d, 'P3');
  ok('mail-add: 頭（to・from・kind・status: open・at）付きで置き、同じ名前は -2 にする', f === 'mail/P3/2026-12-06_secretary_定期の仕事.md' && f2.endsWith('-2.md') && m.every((x) => x.head && x.status === 'open' && x.from === 'secretary'));
  writeFileSync(join(d, 'mail', 'P3', '2026-12-05_secretary_bare.md'), bare);
  const issues = audit({ now: '2026-12-05T21:05:00Z', mail: openMailOf(d, { projects: [{ code: 'P3', threads: [] }] }).concat([{ project: 'P3', file: 'mail/P3/2026-12-05_secretary_bare.md', head: false, from: 'secretary', title: 'bare', status: 'open', since: '2026-12-05T21:04:00Z' }]) });
  ok('頭なし mail: 時間を待たずに System Issues（mailhead）に出る・頭のある mail は出ない', JSON.stringify(issues).includes('mailhead') && !JSON.stringify(issues).includes('定期の仕事.md）に front'));
}
{ // 2026-12-06 起動用 URL で受け取り箱を起こす（ring）
  const d = mkdtempSync(join(tmpdir(), 'ring-')); writeFileSync(join(d, 'fire.json'), JSON.stringify({ P3: 'trig_01ABC', P1: 'trig_01DEF' }));
  let seen = null; const run = (cmd, args, o) => { seen = { cmd, args, input: o.input }; return '{"claude_code_session_id":"cse_1"}\n200'; };
  const r = ringFire(d, 'P3', { env: { TAZUNA_FIRE_P3: 'k-secret' }, run });
  ok('ring: 定期実行の fire API を鍵付きで呼ぶ。鍵は引数に載せず標準入力で渡す', r.result === 'ok' && r.session === 'cse_1' && seen.args.includes('https://api.anthropic.com/v1/claude_code/routines/trig_01ABC/fire') && !seen.args.join(' ').includes('k-secret') && seen.input.includes('Bearer k-secret'));
  ok('ring: 鍵が無い P は nokey・定期実行の id が無い P は noid・200 以外は誤り', ringFire(d, 'P1', { env: {}, run }).result === 'nokey' && ringFire(d, 'P9', { env: { TAZUNA_FIRE_P9: 'x' }, run }).result === 'noid' && ringFire(d, 'P3', { env: { TAZUNA_FIRE_P3: 'x' }, run: () => '{}\n401' }).result === 'http 401');
  ok('ring: 鍵は TAZUNA_FIRE 1 つに P0=… P1=… と並べてもよい', ringFire(d, 'P1', { env: { TAZUNA_FIRE: 'P3=a\nP1=k-one' }, run }).result === 'ok' && seen.input.includes('Bearer k-one') && ringFire(d, 'P1', { env: { TAZUNA_FIRE: 'P3=a' }, run }).result === 'nokey');
  const mail = [{ project: 'P3', status: 'open', since: '2026-12-06T01:00:00Z' }, { project: 'P3', status: 'open', since: '2026-12-06T01:01:00Z' }, { project: 'P1', status: 'read', since: '2026-12-06T00:00:00Z' }, { project: 'P2', status: 'open', since: '2026-12-06T01:09:00Z' }];
  ok('ring open: open の mail がある P を 1 回ずつ。--min より新しいだけの P は待つ', JSON.stringify(ringTargets(mail, '2026-12-06T01:10:00Z')) === '["P2","P3"]' && JSON.stringify(ringTargets(mail, '2026-12-06T01:10:00Z', 5)) === '["P3"]');
  ok('ring open: 箱が起きた後の mail だけ鳴らす。見た後も open の mail は 30 分たつまで鳴らし直さない（鳴らし合い止め）', JSON.stringify(ringTargets(mail, '2026-12-06T01:10:00Z', 0, { P3: '2026-12-06T01:05:00Z', P2: '2026-12-06T01:05:00Z' })) === '["P2"]' && JSON.stringify(ringTargets(mail, '2026-12-06T01:36:00Z', 0, { P3: '2026-12-06T01:05:00Z', P2: '2026-12-06T01:20:00Z' })) === '["P3"]');
}
// E2E（外からの通し試験。2026-12-06 計画シート e2e_routes_20261206）
{
  const d = mkdtempSync(join(tmpdir(), 'e2e-')); writeFileSync(join(d, 'fire.json'), JSON.stringify({ P0: 'trig_a', P1: 'trig_b' }));
  const now = '2026-12-06T04:00:00Z'; const r = e2eStart(d, { run: 'e2e-t1', from: 'P3', now });
  ok('E2E start: 各 P へ kind: e2e の mail・秘書へ知らせ・試しのカード・記録を置く', r.files.length === 6 && r.files.includes('approvals/test-e2e-t1.json') && r.files.includes('approvals/test-e2e-t1-show.json') && loadMail(d, 'P0').some((m) => m.kind === 'e2e' && m.status === 'open') && loadMail(d, 'S').some((m) => m.kind === 'notice'));
  { // settleReplies: 受け取り箱の道具の中でボタンを決める
    const d3 = mkdtempSync(join(tmpdir(), 'settle-')); mkdirSync(join(d3, 'approvals'));
    writeFileSync(join(d3, 'approvals', 'x-1.json'), JSON.stringify({ id: 'x-1', from: 'P3', case: 't', ask: '試し', options: ['はい', 'いいえ'], since: '2026-12-06', state: 'waiting', pr: 7, merge_on: 'はい', sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }));
    const calls = []; const rec = 'replies/approvals/20261206T072900Z_x-1.md';
    const run = (cmd, args) => { calls.push(`${cmd} ${args.join(' ')}`); const a = args.join(' ');
      if (cmd === 'git' && a.startsWith('ls-tree')) return `${rec}\n`;
      if (cmd === 'git' && a.startsWith('show')) return '---\nsig: x\n---\n\n{"id":"x-1","chose":"はい"}\n';
      if (cmd === 'git' && a.startsWith('rev-parse')) return d3;
      if (cmd === 'git' && a.startsWith('remote')) return 'https://github.com/o/r\n';
      if (cmd === 'curl') return '{"ok":true,"valid":true}';
      if (cmd === 'gh' && a.includes('/pulls/7/files')) return '[{"filename":"a.md"}]';
      if (cmd === 'gh' && a.includes('check-runs')) return '{"check_runs":[]}';
      if (cmd === 'gh' && /pulls\/7$/.test(a)) return '{"state":"open","draft":false,"head":{"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","repo":{"full_name":"o/r"}},"base":{"ref":"main","repo":{"full_name":"o/r"}}}';
      if (cmd === 'gh' && a.includes('pulls -f')) return '{"number":99}';
      return ''; };
    const r = settleReplies(d3, { run, now: '2026-12-06T07:30:00Z', verifyUrl: 'https://h/api/verify' });
    const card = JSON.parse(readFileSync(join(d3, 'approvals', 'x-1.json'), 'utf8'));
    const none = settleReplies(d3, { run, verifyUrl: 'https://h/api/verify' });
    ok('settleReplies: 確かめて決め・カードの PR をマージし・merge_on の PR を条件どおりマージ・二度は決めない', card.state === 'decided' && card.chose === 'はい' && r.pr === 99 && r.merged[0]?.ok === true && calls.some((c) => c.includes('pulls/7/merge')) && none.decided.length === 0 && !none.error, JSON.stringify(r)); }
  { // 道具の PR が途中で止まった回: 手で PR にするファイルの全部（カードと答えの mail）を返す
    const d4 = mkdtempSync(join(tmpdir(), 'settle-')); mkdirSync(join(d4, 'approvals'));
    writeFileSync(join(d4, 'approvals', 'test-e2e-9.json'), JSON.stringify({ id: 'test-e2e-9', from: 'E2E P4', ask: '試し', options: ['受けた'], since: '2026-12-08', state: 'waiting' }));
    const run = (cmd, args) => { const a = args.join(' ');
      if (cmd === 'git' && a.startsWith('ls-tree')) return 'replies/approvals/20261208T072900Z_test-e2e-9.md\n';
      if (cmd === 'git' && a.startsWith('show')) return '---\nsig: x\n---\n\n{"id":"test-e2e-9","chose":"受けた"}\n';
      if (cmd === 'git' && a.startsWith('rev-parse')) return d4;
      if (cmd === 'git' && a.startsWith('remote')) return 'https://github.com/o/r\n';
      if (cmd === 'git' && a.includes('push')) throw new Error('push できない');
      if (cmd === 'curl') return '{"ok":true,"valid":true}';
      return ''; };
    const r = settleReplies(d4, { run, now: '2026-12-08T07:30:00Z', verifyUrl: 'https://h/api/verify' });
    ok('settleReplies: 道具の PR が途中で止まったら、手で入れるファイル（カードと答えの mail）を全部返す', r.error === 'push できない' && !r.pr && (r.files || []).some((f) => /approvals\/test-e2e-9\.json$/.test(f)) && (r.files || []).some((f) => /mail\/P4\/.*test-e2e-9\.md$/.test(f)), JSON.stringify(r));
    rmSync(d4, { recursive: true, force: true }); }
  { // ダッシュボードの答えを担当 P の箱へ（2026-12-07 P4: handed だけで届かなかった）
    const d5 = mkdtempSync(join(tmpdir(), 'ans-'));
    const m1 = answerMail(d5, { id: 'p4-c21-fea', chose: 'A', ask: '形は', record: 'replies/approvals/x.md', to: 'P4-21', thread: 'https://claude.ai/code/project/c?thread=cmsg_01Abc', now: '2026-12-06T22:45:00Z' });
    const m2 = answerMail(d5, { id: 'p4-c21-fea', chose: 'A', to: 'P4', now: '2026-12-06T23:00:00Z' });
    const t = m1 ? readFileSync(join(d5, m1), 'utf8') : '';
    const mm = loadMail(d5, 'P4')[0] || {};
    ok('answerMail: 担当 P の箱に依頼（from P0・thread 付き・open）を置き、同じカードは二度置かない・宛先が無ければ置かない', /^mail\/P4\//.test(m1) && m2 === '' && /^from: P0$/m.test(t) && /^thread: cmsg_01Abc$/m.test(t) && /「A」/.test(t) && mm.status === 'open' && answerMail(d5, { id: 'z', to: '' }) === '', `${m1} ${m2} ${t}`); }
  { const rec = '---\nsheet: approvals\nkind: p3-x\n---\n\n{"id":"p3-x","chose":"推奨のまま進める"}\n';
    const d6 = mkdtempSync(join(tmpdir(), 'ans2-')); const m = answerMail(d6, { id: 'p3-x', to: 'P3', now: '2026-12-07T01:00:00Z' }); const t = readFileSync(join(d6, m), 'utf8');
    ok('recordChose: ボタンの記録から答えを読む・answerMail は答えが無くても「?」を書かない（2026-12-07）', recordChose(rec) === '推奨のまま進める' && recordChose('---\na: 1\n---\nなし') === '' && !/「\?」/.test(t) && /記録を読む/.test(t), t); }
  { const d4 = mkdtempSync(join(tmpdir(), 'gate-')); mailAdd(d4, 'P3', { from: 'P2', title: '直した', body: '済み', kind: 'notice', now: '2026-12-06T07:00:00Z' });
    ok('askGate: 自分の箱に相手から 24 時間以内の mail があれば止める（未読は日数によらず）', askGate(d4, 'P2', 'P3', '2026-12-06T08:00:00Z').length === 1 && askGate(d4, 'P2', 'P3', '2026-12-08T08:00:00Z').length === 1 && (markMailRead(d4, 'P3', '2026-12-06T07:10:00Z'), askGate(d4, 'P2', 'P3', '2026-12-08T08:00:00Z').length === 0) && askGate(d4, 'P1', 'P3', '2026-12-06T08:00:00Z').length === 0); }
  { const d5 = mkdtempSync(join(tmpdir(), 'thr-')); const f = mailAdd(d5, 'P2', { from: 'P3', title: '直して', body: 'b', now: '2026-12-06T07:00:00Z', extra: { thread: 'cmsg_x' } });
  { const d7 = mkdtempSync(join(tmpdir(), 're2-')); const f1 = mailAdd(d7, 'P2', { from: 'P3', title: '同じ題', body: 'b', now: '2026-12-05T07:00:00Z' }); const f2 = mailAdd(d7, 'P2', { from: 'P3', title: '同じ題', body: 'b', now: '2026-12-06T07:00:00Z' });
    const a = mailReply(d7, f1, '1', { now: '2026-12-06T08:00:00Z' }); const b = mailReply(d7, f2, '2', { now: '2026-12-06T08:10:00Z' });
    ok('mail-reply: 同じ日・同じ題の 2 通目の返事は名前に -2 を足して置く（2026-12-15）', a.reply !== b.reply && /-2\.md$/.test(b.reply) && loadMail(d7, 'P3').length === 2, `${a.reply} ${b.reply}`); }
    const r = mailReply(d5, f, '直した', { now: '2026-12-06T07:10:00Z' }); const back = loadMail(d5, 'P3')[0];
    ok('mail の thread: 返事に写り、受け取り箱の一覧に「今すぐ渡す」が出る', back.thread === 'cmsg_x' && /cmsg_x へ今すぐ message_thread/.test(inboxText({ project: 'P3', answers: [], mail: [back], ideas: [], turn: [] }))); }
    { const A2 = await import('../bin/auto.mjs'); const handed = { file: 'mail/P3/y.md', title: '返事: 直して', from: 'P2', kind: 'reply', thread: 'cmsg_x', status: 'read', read_at: '2026-12-06T07:20:00Z', handed: '2026-12-06T07:21:00Z cmsg_x' }; const e2e = { file: 'mail/P3/x_re-E2E.md', title: '返事: E2E e2e-1', from: 'P1', kind: 'reply', status: 'read', read_at: '2026-12-06T07:20:00Z' };
      const txt = inboxText({ project: 'P3', now: '2026-12-06T08:00:00Z', answers: [], mail: [handed, e2e], ideas: [], turn: [] });
      ok('受け取り箱の一覧: 渡した印のある mail に「今すぐ渡す」を出さない・読み済みですることの無い返事は 1 行にまとめる（2026-12-09）', !/今すぐ message_thread/.test(txt) && /することの無い返事 1 件は省いた/.test(txt) && !/E2E e2e-1/.test(txt) && A2.inboxQuiet(e2e) && !A2.inboxQuiet({ ...e2e, status: 'open' }) && !A2.inboxQuiet({ ...e2e, kind: 'ask' }), txt); }
    { const A3 = await import('../bin/auto.mjs'); const dq = mkdtempSync(join(tmpdir(), 'qan-'));
      const fq = mailAdd(dq, 'P3', { from: 'P0', title: 'QA: 見える不具合 1 件', body: 'b', kind: 'notice', now: '2026-12-09T10:58:00Z', extra: { see: 'abc' } }); const fn = mailAdd(dq, 'P3', { from: 'P0', title: 'ただの知らせ', body: 'b', kind: 'notice', now: '2026-12-09T10:58:00Z' });
      const left = markMailRead(dq, 'P3', '2026-12-09T11:00:00Z', { noHand: true }); const st0 = loadMail(dq, 'P3').map((m) => [m.title, m.status]);
      markMailRead(dq, 'P3', '2026-12-09T11:05:00Z'); const ms2 = loadMail(dq, 'P3'); const q = ms2.find((m) => /QA/.test(m.title)); const n = ms2.find((m) => /ただ/.test(m.title));
      mailHand(dq, q.file, 'lead', '2026-12-09T11:06:00Z'); const q2 = loadMail(dq, 'P3').find((m) => /QA/.test(m.title));
      ok('品質担当あての知らせ（see）: 渡す道具の無い回は open のまま・読んだ回は read で「必ず渡す」・渡した印で静かになる。ただの知らせは今までどおり done（2026-12-09）', st0.find((x) => /QA/.test(x[0]))[1] === 'open' && n.status === 'done' && q.status === 'read' && needsHand(q) && !needsHand(n) && !!q2.handed && !needsHand(q2) && A3.inboxQuiet(q2) && fq && fn && left, JSON.stringify([st0, q, q2])); }
  ok('E2E start: 試しのカードの since は日付（読めないカードにしない）', JSON.parse(readFileSync(join(d, 'approvals/test-e2e-t1.json'), 'utf8')).since === '2026-12-06');
  ok('E2E: 番号は日本時間・カードは test- で始まる（畳まれて Action Required に出ない）', e2eRunId('2026-12-06T04:15:00Z') === 'e2e-12061315' && e2eCard('e2e-t1') === 'test-e2e-t1');
  const marked = markMailRead(d, 'P1', '2026-12-06T04:01:00Z');
  const back = loadMail(d, 'P3').find((m) => m.kind === 'reply');
  ok('E2E: 受け取り箱は kind: e2e の mail に道具がその場で返事し、元を done にする', marked.length === 2 && back && /E2E 受けた/.test(readFileSync(join(d, back.file), 'utf8')) && loadMail(d, 'P1').every((m) => m.status === 'done'));
  const rec = JSON.parse(readFileSync(join(d, 'e2e', 'runs', 'e2e-t1.json'), 'utf8'));
  const ev = e2eEval(d, rec, { now: '2026-12-06T04:05:00Z', ledger: '', room: false });
  ok('E2E result: 出口を見て、読まれた P1 は ✓・P0 は ✗・3 時間までは待つ', ev.routes['R1:P1'].ok && ev.routes['R2:P1'].ok && !ev.routes['R1:P0'].ok && ev.state === 'started' && /✗ R1:P0/.test(e2eText(ev)));
  ok('E2E result: 3 時間で来なければ failed', e2eEval(d, rec, { now: '2026-12-06T07:30:00Z', ledger: '', room: false }).state === 'failed');
  markMailRead(d, 'P0', '2026-12-06T04:02:00Z');
  mailAdd(d, 'P3', { from: 'secretary', title: 'to-hub_P3_E2E e2e-t1', body: 'x', now });
  const a = JSON.parse(readFileSync(join(d, 'approvals', 'test-e2e-t1.json'), 'utf8')); writeFileSync(join(d, 'approvals', 'test-e2e-t1.json'), JSON.stringify({ ...a, state: 'decided', chose: '受けた', decided_at: now }));
  { const d2 = mkdtempSync(join(tmpdir(), 'tohub-')); const env = { TAZUNA_TOHUB_FOLDER: 'f', TAZUNA_DRIVE_SA: 'x' };
    const files = [{ id: 'd1', name: 'to-hub_P3_相談' }, { id: 'd2', name: 'メモ' }];
    const r = tohubCopy(d2, { env, now: '2026-12-06T07:00:00Z', list: () => files, read: (f) => (f.id === 'd1' ? '宛先: P2\n本文' : '宛先なし') });
    const again = tohubCopy(d2, { env, now: '2026-12-06T07:01:00Z', list: () => files, read: (f) => (f.id === 'd1' ? '宛先: P2\n本文' : '宛先なし') });
    ok('tohub-copy: 宛先の箱へ from: secretary・tohub: <id> で写し、二度は写さない・宛先が読めない書類は写さない', r.copied.length === 1 && /^mail\/P2\//.test(r.copied[0]) && /tohub: d1/.test(readFileSync(join(d2, r.copied[0]), 'utf8')) && /from: secretary/.test(readFileSync(join(d2, r.copied[0]), 'utf8')) && r.skipped.length === 1 && again.copied.length === 0 && tohubCopy(d2, { env: {} }).result === 'nokey'); }
  { const d3 = mkdtempSync(join(tmpdir(), 'tohub-idea-')); const env = { TAZUNA_TOHUB_FOLDER: 'f', TAZUNA_DRIVE_SA: 'x' };
    const files = [{ id: 'i1', name: 'IDEA 資料を一本に' }, { id: 'i2', name: 'メモ' }];
    const rd = (f) => (f.id === 'i1' ? '宛先: IDEA P3\n資料を一本の流れに' : '宛先: IDEA\nなにか');
    const r = tohubCopy(d3, { env, now: '2026-12-06T10:41:00Z', list: () => files, read: rd }); const again = tohubCopy(d3, { env, now: '2026-12-06T10:42:00Z', list: () => files, read: rd });
    const l = loadIdeas(d3); const x = l.find((y) => y.to === 'P3');
    const b = inboxOf('P3', { now: '2026-12-06T11:00:00Z', ideas: l, mail: [], patrol: { records: [] } });
    ok('秘書のアイデア: 宛先: IDEA の書類は mail でなく ideas/ に new・from: secretary・to（担当の候補）で置き、二度は置かず、候補の P の宿題に出る', r.copied.length === 0 && r.ideas.length === 2 && again.ideas.length === 0 && x && x.status === 'new' && x.from === 'secretary' && x.title === '資料を一本に' && !/宛先/.test(readFileSync(join(d3, 'ideas', x.name, 'note.md'), 'utf8').split('---')[2]) && b.ideas.length === 1 && /担当の候補/.test(inboxText(b))); }
  { const opts = { now: '2026-12-06T04:10:00Z', ledger: now, room: true, answeredShown: { shown: [], built: now } };
    const before = e2eEval(d, { ...rec, kicked: { R5: 'ok' } }, opts);
    const am = answerMail(d, { id: 'test-e2e-t1', chose: '受けた', to: rec.from, kind: 'notice', now });
    const f2 = join(d, am); writeFileSync(f2, readFileSync(f2, 'utf8').replace(/^status: open$/m, `status: done\nread_at: ${now}`));
    const good = readFileSync(f2, 'utf8'); writeFileSync(f2, good.replace('「受けた」', '「?」')); const bad = e2eEval(d, { ...rec, kicked: { R5: 'ok' } }, opts).routes.R8; writeFileSync(f2, good);
    ok('E2E result: R8 は答えの mail が試験役の箱に置かれて読まれるまで ✗、8 経路そろえば ok', before.state !== 'ok' && before.routes.R8.ok === false && e2eEval(d, { ...rec, kicked: { R5: 'ok' } }, opts).state === 'ok');
    ok('E2E result: R8 は mail の答えの文が押した答えと違えば ✗（2026-12-07「?」）', bad.ok === false && /答えの文/.test(bad.why), JSON.stringify(bad)); }
  const R7 = (S) => e2eEval(d, { ...rec, kicked: { R5: 'ok' } }, { now: '2026-12-06T04:10:00Z', ledger: now, room: true, answeredShown: S }).routes.R7;
  ok('E2E R7: チャットで答えたカードが画面に残っていれば ✗（配信前なら「配信待ち」）', !R7({ shown: ['p9-x'], built: now }).ok && /答えたのに出ている: p9-x/.test(R7({ shown: ['p9-x'], built: now }).why) && /配信待ち/.test(R7({ shown: ['p9-x'], built: now, waitingDeploy: true }).why) && !R7(null).ok);
  { const t = join(d, 'threads'); mkdirSync(t, { recursive: true }); writeFileSync(join(t, 'p9-00.json'), JSON.stringify({ role: 'P9 統括', now: 'x', updated: '2026-12-06', answered: ['p9-a'] }));
    const html = (inStale) => `<div data-built="2026-12-06T04:00:00Z"></div><section id="turn"><details class="sec" data-fold="turn" open>${inStale ? '<details class="more stale"><summary>済み</summary>' : ''}<div data-approval="p9-a"></div>${inStale ? '</details>' : ''}<div data-approval="p9-b"></div></details></section>`;
    ok('E2E R7: 画面の Action Required から answered のカードだけを拾う（済みの束の中・答えていないカードは数えない）', e2eAnsweredShown(d, html(false)).shown.join() === 'p9-a' && e2eAnsweredShown(d, html(true)).shown.length === 0 && e2eAnsweredShown(d, html(false), { lastStatus: '2026-12-06T05:00:00Z' }).waitingDeploy === true); }
  const k = e2eKick(d, 'e2e-t1', { env: { TAZUNA_FIRE_P0: 'k' }, exec: () => 'x\n200', tohub: () => ({ result: 'nokey' }), press: () => ({ result: 'ok' }) });
  ok('E2E kick: 各 P を起動用 URL で起こし、鍵の無い P・to-hub は nokey、受け口は押す', k.kicked['R1:P0'] === 'ok' && k.kicked['R1:P1'] === 'nokey' && k.kicked.R3 === 'nokey' && k.kicked.R5 === 'ok');
  const c = e2eCheck(d, { env: { TAZUNA_FIRE: 'P0=x' }, triggers: [{ id: 'trig_a', enabled: true, prompt: 'tazuna/hub/ops/inbox.md の手順', model: 'claude-haiku-5-5' }, { id: 'trig_b', enabled: true, prompt: 'watch P1 を run_in_background で', model: 'claude-sonnet-5-5' }], root: d });
  { const cc = (prompt) => e2eCheck(d, { env: { TAZUNA_FIRE: 'P0=x' }, triggers: [{ id: 'trig_a', enabled: true, prompt, model: 'claude-haiku-5-5' }], root: d }).bad.some((x) => /P0: 指示文に直送の段/.test(x));
    ok('E2E check: 受け取り箱の指示文に直送の段（create_trigger）が残っていれば ✗（統括経由にそろえる）', cc('inbox.md の手順。◆ 直送 が出たら create_trigger') && !cc('inbox.md の手順。渡したら mail-hand')); }
  ok('E2E check: 鍵の抜け・古い指示文（番人の指示が残っている）・モデルのずれを数える', !c.ok && c.bad.some((x) => /P1: 鍵が無い/.test(x)) && c.bad.some((x) => /P1: 古い番人の指示が残っている/.test(x)) && c.bad.some((x) => /P1: モデル/.test(x)) && !c.bad.some((x) => /^P0/.test(x)));
  mkdirSync(join(d, 'e2e'), { recursive: true }); writeFileSync(join(d, 'e2e', 'escapes.json'), JSON.stringify([{ what: 'P0 の受け取り箱が旧指示文で mail を読まない', case: '' }]));
  ok('E2E check: 取りこぼし（escapes.json）に捕まえる試しが無いうちは通さない', e2eCheck(d, { env: { TAZUNA_FIRE: 'P0=x P1=y' }, root: d }).bad.some((x) => /取りこぼし/.test(x)));
  rmSync(d, { recursive: true, force: true });
}

// 2026-12-06 食い違いの直し: カードと同じ問いの案件の人待ちは二重に出さない・案件のページへ戻るだけのリンクは答え先にしない・ステータスで答えたダッシュボードのカードは「チャットで答えた」
{
  const ap = { waiting: [{ id: 'k1', case: 'cz', ask: 'q', options: ['作る', '作らない'], since: '2026-01-01' }], decided: [] };
  const dd = (link) => [{ theme: 'cz', waiting: [{ ask: 'q2', options: ['作らない', '作る'], request: 'r1', link }], stops: [], errors: [] }];
  ok('人の番: 同じ案件・同じ選択肢の人待ちはカードと二重に出さない', caseItems(dd('https://c.example/t?thread=1')[0], ap.waiting).waits.length === 0);
  const solo = [{ theme: 'cy', waiting: [{ ask: 'q3', options: ['A', 'B'], link: 'https://v.example/room/cy/' }], stops: [], errors: [] }];
  const ht = humanTurns({ approvals: { waiting: [], decided: [] }, data: solo, today: '2026-01-02' });
  ok('人の番: 案件のページへ戻るだけの人待ちは Action Required に出さず System Issues へ（ループしない）', ht.cases.length === 0 && ht.noButton.some((x) => x.text === 'q3'));
  const h = renderRoom(solo.map((x) => ({ ...x, state: 'stop' })), { board: true }, { today: '2026-01-02' });
  ok('人の番: 案件のページへ戻るリンクを選択肢にしない', !/<a class="opt[^"]*" href="https:\/\/v\.example\/room\/cy\/"/.test(h));
  const f = foldApprovals(ap.waiting, '2026-01-03', [], answeredOf({ records: [] }, [{ updated: '2026-01-02', answered: ['k1'], answers: {} }]));
  ok('人の番: ステータスの answered で畳んだカードは「チャットで答えた」（反映待ちと言わない）', f.stale[0]?.why === 'チャットで答えた', f.stale[0]?.why);
}

// 2026-12-06 カードの状態の印（計画シート card_status_20261206）
{
  const ans = answeredOf({ records: [{ path: 'r/approvals/20261206T060200Z_k9.md', at: '2026-12-06T06:02:00Z', seen: '2026-12-06T06:05:00Z', handed: '' }] }, [{ updated: '2026-12-06', answered: ['k8'], answers: {} }]);
  const b = cardSignal({ id: 'k9', card: 'cmsg_x', pr: 5 }, ans, new Set());
  ok('印: ボタンで押した答えは 5 段で、渡す前なら 3 段目から ○', b.chat && b.by === 'board' && b.steps.length === 5 && b.steps.map((x) => !!x[1]).join() === 'true,true,false,false,false', JSON.stringify(b));
  const c = cardSignal({ id: 'k8', pr: 7 }, ans, new Set([7]));
  ok('印: チャットで答えた件は 答えた・決まった、card が無ければチャットは ○', !c.chat && c.by === 'chat' && c.steps.every((x) => x[1]));
  const st = [{ id: 'o1', ask: 'q', options: ['a'], since: '2026-11-20', why: '#1 はマージ済み' }, { id: 'o2', ask: 'q', options: ['a'], since: '2026-12-05', why: '#2 はマージ済み' }];
  const h = renderRoom([], {}, { today: '2026-12-06', approvals: { waiting: [{ id: 'w1', from: 'x', ask: 'q', options: ['a'], since: '2026-12-06', card: 'cmsg_y' }], decided: [], errors: [] } });
  ok('印: Action Required に工程の凡例（①〜⑤と工程名）とカードの印を出す', h.includes('track-legend') && h.includes('スレッドが受けた') && !h.includes('答えるのはここのボタン') && h.includes('data-sig="none"') && /<span class="dot"[^>]*>1<\/span>/.test(h));
  { // 2026-12-07 ユーザー指摘: 押した後もカードが消えず「進行中」の 1 行で工程を追える。数には入れない。決まったら消える
    const w9 = { id: 'k9', from: 'x', ask: '押した問い', options: ['a'], since: '2026-12-06', card: 'cmsg_x' };
    const hp = renderRoom([], {}, { today: '2026-12-06', now: '2026-12-06T07:00:00Z', answered: ans, approvals: { waiting: [w9], decided: [], errors: [] } });
    const sec = hp.slice(hp.indexOf('id="turn"'), hp.indexOf('id="cases"'));
    ok('進行中: 押したカードは Action Required に data-progress の 1 行で残り、数えない', sec.includes('data-progress="k9"') && !sec.includes('data-approval="k9"') && !/class="cnt hot">\d+ 件/.test(sec) && arMissing(hp, []).length === 0);
    const dz = { ...w9, state: 'decided', decided_at: '2026-12-06T06:06:00Z' };
    const hd = renderRoom([], {}, { today: '2026-12-06', now: '2026-12-06T07:00:00Z', answered: ans, approvals: { waiting: [], decided: [dz], errors: [] } });
    ok('進行中: 決まったら行は消え、④ は済みとして塗る', !hd.includes('data-progress="k9"') && cardTrack(cardSignal(dz, ans, new Set()))[3][1] === '済み');
    const ans2 = answeredOf({ records: [{ path: 'r/approvals/20261206T060200Z_k9.md', at: '2026-12-06T06:02:00Z', seen: '2026-12-06T06:05:00Z', handed: '2026-12-06T06:07:00Z' }] }, [{ updated: '2026-12-06T06:10:00Z', answered: ['k9'], answers: {} }]);
    const hf = renderRoom([], {}, { today: '2026-12-06', now: '2026-12-06T07:00:00Z', answered: ans2, approvals: { waiting: [], decided: [dz], errors: [] } });
    ok('進行中: 全工程が済んだら行は消える', !hf.includes('data-progress="k9"'));
    const ho = renderRoom([], {}, { today: '2026-12-20', now: '2026-12-20T07:00:00Z', answered: ans, approvals: { waiting: [w9], decided: [], errors: [] } });
    ok('進行中: 答えてから 7 日を過ぎたら出さない', !ho.includes('data-progress="k9"'));
    { // 2026-12-19: チャットで答えた日はステータスの書き直しで新しくなり、11 月のカードが「進行中」に 14 行残っていた
      const A1 = await import('../bin/auto.mjs');
      const wOld = { ...w9, id: 'k8', since: '2026-11-20', pr: 99 };
      const ansC = answeredOf({ records: [] }, [{ updated: '2026-12-19T00:00:00Z', answered: ['k8', 'k9'], answers: { k8: 'マージする', k9: 'マージする' } }]);
      const hc = renderRoom([], {}, { today: '2026-12-19', now: '2026-12-19T07:00:00Z', answered: ansC, approvals: { waiting: [wOld, { ...w9, since: '2026-12-15', pr: 98 }], decided: [], errors: [] } });
      ok('進行中: カードを出した日から 14 日を過ぎた行は出さない（新しいカードは出す）', A1.PROGRESS_SINCE_DAYS === 14 && !hc.includes('data-progress="k8"') && hc.includes('data-progress="k9"'));
      ok('画面: 開いている画面は 1 分ごとと戻ったときに配信の時刻（built.txt）を見て、新しければ読み直す（書きかけがあれば読み直さない）', (() => { const hs = renderRoom([], {}, { today: '2026-12-19', now: '2026-12-19T07:00:00Z', template: '{{BODY}}{{SCRIPT}}', approvals: { waiting: [], decided: [], errors: [] } }); return A1.ROOM_FRESH_MIN === 1 && hs.includes('var ROOM_BUILT = "2026-12-19T07:00:00Z"') && hs.includes("fetch('built.txt?t='") && hs.includes('setInterval(roomFresh, 1 * 60000)') && hs.includes('t > built') && hs.includes("addEventListener('visibilitychange', roomFresh)"); })());
    }
  }
  { // 2026-12-07 ユーザー「その他はどこが出している？」: カードの無いマージ待ち PR は、説明の project thread のリンクでプロジェクトへ振り分ける
    const rgp = { projects: [{ id: 'a', code: 'P0', name: 'zero', threads: [{ role: 'lead', code: 'P0-00', url: 'https://claude.ai/code/project/chan_A?thread=t0', kind: 'role', cases: [] }] }, { id: 'b', code: 'P2', name: 'two', threads: [{ role: 'lead', code: 'P2-00', url: 'https://claude.ai/code/project/chan_B?thread=t2', kind: 'role', cases: [] }] }], errors: [] };
    const hq = renderRoom([], {}, { today: '2026-12-07', registry: rgp, approvals: { waiting: [], decided: [], errors: [] }, openPrs: [{ number: 91, title: 'x', url: 'https://github.com/o/r/pull/91', updated: '2026-12-06T00:00:00Z', thread: 'https://claude.ai/code/project/chan_B?thread=zz' }, { number: 92, title: 'y', url: 'https://github.com/o/r/pull/92', updated: '2026-12-06T00:00:00Z' }] });
    const sq = hq.slice(hq.indexOf('id="turn"'), hq.indexOf('id="cases"')); const p2 = sq.indexOf('id="ar-P2"'); const oth = sq.indexOf('その他');
    ok('PR のマージ待ち: project thread のリンクでプロジェクトへ、リンクの無い PR だけ「その他」', p2 > 0 && sq.indexOf('#91') > p2 && oth > p2 && sq.indexOf('#91') < oth && sq.indexOf('#92') > oth, `${p2} ${oth} ${sq.indexOf('#91')} ${sq.indexOf('#92')}`);
  }
  const tb = cardTrack(b); ok('印: ボタンの答えは塗った工程まで ❶❷ で、③ から白', tb.map((x) => !!x[1]).join() === 'true,true,false,false,false');
  const tc = cardTrack(c); ok('印: チャットで承認した件は ② ③ を飛ばし ① ④ ⑤ を塗る', tc.map((x) => x[2] || !!x[1]).join() === 'true,skip,skip,true,true', JSON.stringify(tc));
  const rgo = { projects: [{ id: 'a', code: 'P0', name: 'zero', threads: [{ role: 'r0', code: 'P0-1', url: '', kind: 'role', cases: [] }] }, { id: 'b', code: 'P1', name: 'one', threads: [{ role: 'r1', code: 'P1-1', url: '', kind: 'role', cases: [] }] }], errors: [] };
  const ho = renderRoom([], {}, { today: '2026-12-06', registry: rgo, approvals: { waiting: [{ id: 'w2', from: 'r1', ask: 'q', options: ['a'], since: '2026-12-06' }], decided: [], errors: [] } });
  const tz = ho.slice(ho.indexOf('id="turn"'));
  ok('印: Action Required は P0→P4 の順（件数のある組を上へ寄せない）', tz.indexOf('id="ar-P0"') > 0 && tz.indexOf('id="ar-P0"') < tz.indexOf('id="ar-P1"'));
  const au = audit({ approvals: { waiting: [{ id: 'n1', from: 'x', ask: 'q', options: ['a'], since: '2026-12-06', state: 'waiting' }], decided: [] }, today: '2026-12-06', now: '2026-12-06T00:00:00Z' });
  { // 2026-12-15 人「回答したかを問うカードに計画シートのリンクも出して」: sheet が無くても link・detail の URL を拾い、選択肢の上に「計画シートを開く」
    const U = 'https://v.example/review/sheets/x_20261215.html';
    ok('シート: sheet をそのまま使う', sheetUrlOf({ sheet: U }) === U);
    ok('シート: link から拾う', sheetUrlOf({ link: U }) === U);
    ok('シート: detail の文中から拾う', sheetUrlOf({ detail: `- シート: ${U}\n- 次` }) === U);
    ok('シート: 計画シートを聞くのに URL が無いと止める', sheetMissing({ id: 'p3-y-sheet', ask: 'q' }) && !sheetMissing({ id: 'p3-y-sheet', link: U }) && !sheetMissing({ id: 'p3-z', ask: 'マージする？' }) && sheetMissing({ id: 'p3-z', ask: '計画シート「x」に答える' }) && !sheetMissing({ id: 'p3-z', ask: '計画シートを聞くカードの直しをマージするか' }));
    const d = mkdtempSync(join(tmpdir(), 'sheetlink-')); mkdirSync(join(d, 'approvals'));
    writeFileSync(join(d, 'approvals', 'p3-y-sheet.json'), JSON.stringify({ id: 'p3-y-sheet', from: 'P3 y', request: '計画シート', ask: '計画シートに回答したか', options: ['回答した', 'あとで'], link: U, since: '2026-12-01', state: 'waiting' }));
    const ap = loadApprovals(d); ok('シート: 読み込みで sheet に入る', ap.waiting[0]?.sheet === U, JSON.stringify(ap));
    rmSync(d, { recursive: true, force: true });
  }
  { // 2026-12-09 人「現状・課題・効果や影響もよくわからない。基準図はどれ？」: 説明の足りないカードは出す前に止め、出ているものは System Issues
    const full = { id: 'p3-x', from: 'P3 x', ask: 'q', options: ['a'], since: '2026-12-10', state: 'waiting', brief: { now: ['今は A'], issue: ['B が困る'], plan: ['C にする'], effect: ['人の作業 2 回→0 回'] }, diagram: { base: 'system-operation', focus: ['duty'] } };
    ok('説明: そろったカードは通る', cardThin(full).length === 0 && lintApproval(full, 'p3-x.json').length === 0, JSON.stringify(lintApproval(full, 'p3-x.json')));
    const { diagram: _d, ...noFig } = full; ok('説明: 基準図の無いカードは止める', cardThin(noFig).some((x) => x.includes('基準図')) && lintApproval(noFig, 'p3-x.json').some((x) => x.includes('説明が足りない')));
    ok('説明: 効果・影響の無いカードは止める', cardThin({ ...full, brief: { ...full.brief, effect: undefined } }).some((x) => x.includes('効果')));
    ok('説明: brief の無いカードは止める', cardThin({ ...full, brief: undefined }).length >= 2);
    ok('説明: 変わる箱の無い基準図は止める', cardThin({ ...full, diagram: { base: 'system-operation' } }).some((x) => x.includes('変わる箱')));
    ok('説明: 合う図が無いときは理由を書けば通る', cardThin({ ...full, diagram: { none: 'P2 の成果物の図がまだ無い' } }).length === 0 && lintApproval({ ...full, diagram: { none: 'P2 の成果物の図がまだ無い' } }, 'p3-x.json').length === 0);
    ok('説明: 台帳に無い基準図は止める', cardThin(full, { items: [{ id: 'other' }] }).some((x) => x.includes('台帳に無い')) && cardThin(full, { items: [{ id: 'system-operation' }] }).length === 0);
    ok('説明: 試しのカードと知らせは見ない', cardThin({ id: 'test-e2e-1-show' }).length === 0 && cardThin({ id: 'p3-n', notice_until: '2026-12-11' }).length === 0);
    ok('説明: 前の日付のカードは台帳の検査では止めない', lintApproval({ ...noFig, since: '2026-12-09' }, 'p3-x.json').length === 0);
    const at = audit({ approvals: { waiting: [{ ...noFig, since: '2026-12-09', card: 'cmsg_abcdef' }, { ...full, id: 'p3-y', card: 'cmsg_abcdef' }], decided: [] }, today: '2026-12-09', now: '2026-12-09T00:00:00Z' }).filter((x) => x.kind === 'thincard');
    ok('説明: 出ている足りないカードは System Issues（thincard）', at.length === 1 && JSON.stringify(at).includes('p3-x'), JSON.stringify(at).slice(0, 300));
  }
  { // 秘書の台帳をその場で書き直す（AI を起こさない）
    const A8 = await import('../bin/auto.mjs'); const calls = []; let stored = '';
    const http = (mime) => (args, input) => { calls.push(args.join(' ')); const u = args.find((x) => x.startsWith('https://')); if (args.includes('PATCH')) { stored = input; return '{"id":"L1","modifiedTime":"2026-12-09T01:00:00Z"}'; } if (u.includes('fields=parents')) return '{"parents":["F0"]}'; if (u.includes('files?q=')) return JSON.stringify({ files: [{ id: 'L1', mimeType: mime }] }); return stored; };
    const env = { TAZUNA_TOHUB_FOLDER: 'T', TAZUNA_DRIVE_SA: '{}' };
    const r = A8.ledgerPut('連絡: なし\n# 詳しく', { env, commit: '2026-12-09T01:00:00Z abc1234', repo: 'o/r', now: '2026-12-09T01:00:05Z', http: http('text/plain') });
    ok('台帳: 今ある台帳の中身を入れ替え、読み直して確かめる', r.ok && stored.split('\n')[1] === '写した時刻: 2026-12-09T01:00:05Z 元のコミット: 2026-12-09T01:00:00Z abc1234' && stored.includes('連絡: なし') && calls.some((c) => c.includes('uploadType=media')), JSON.stringify(r));
    ok('台帳: 鍵が無ければ何もしない', !!A8.ledgerPut('x', { env: {} }).skip);
    ok('台帳: Google ドキュメントの台帳は書かない（定期の写しに任せる）', !!A8.ledgerPut('x', { env, http: http('application/vnd.google-apps.document') }).skip);
  }
  { // 2026-12-09 人「Action Required のその他の 2 件ってなに？」: 説明の検査に落ちたカードは人の番に「読めない」と出さず、System Issues（直し手 = 出したスレッド）へ
    const A7 = await import('../bin/auto.mjs'); const d = mkdtempSync(join(tmpdir(), 'thin-ar-')); mkdirSync(join(d, 'approvals'));
    writeFileSync(join(d, 'approvals', 'p4-x-end.json'), JSON.stringify({ id: 'p4-x-end', from: 'P4 x', ask: '閉じる?', options: ['閉じる'], since: '2026-12-09', state: 'waiting', detail: '長い説明' }));
    writeFileSync(join(d, 'approvals', 'p4-bad.json'), JSON.stringify({ id: 'p4-bad', from: 'P4 x', since: '2026-12-09', state: 'waiting' }));
    const ap = A7.loadApprovals(d);
    ok('説明の誤り: 人の番（waiting）にも「読めない」（errors）にも入れず thin へ', ap.thin.length === 1 && ap.thin[0].id === 'p4-x-end' && !ap.waiting.some((x) => x.id === 'p4-x-end') && !ap.errors.some((e) => e.includes('p4-x-end')), JSON.stringify(ap).slice(0, 300));
    ok('形の誤り: errors のまま', ap.errors.some((e) => e.includes('p4-bad')));
    const au7 = A7.audit({ approvals: ap, today: '2026-12-09', now: '2026-12-09T00:00:00Z' });
    ok('説明の誤り: System Issues に出したスレッドの名で出る', au7.some((x) => x.kind === 'thincard' && x.who === 'P4 x' && x.what.includes('p4-x-end')) && au7.some((x) => x.kind === 'badcard'), JSON.stringify(au7).slice(0, 300));
    const h7 = A7.renderRoom([], {}, { today: '2026-12-09', approvals: ap, registry: { projects: [], errors: [] } });
    ok('説明の誤り: Action Required に「読めない」の行を出さない', !h7.slice(h7.indexOf('id="turn"'), h7.indexOf('id="cases"')).includes('読めない'));
    ok('説明の誤り: 出す前の検査（lintApproval）は今までどおり止める', A7.lintApproval({ id: 'p4-x-end', from: 'P4 x', ask: '閉じる?', options: ['閉じる'], since: '2026-12-09', state: 'waiting', detail: '長い説明' }, 'p4-x-end.json').length > 0);
  }
  { const A9 = await import('../bin/auto.mjs'); ok('E2E R4: 文字だけの台帳は中身を直接読む・Google ドキュメントは書き出して読む', A9.ledgerReadUrl({ id: 'x', mimeType: 'text/plain' }).endsWith('/x?alt=media') && A9.ledgerReadUrl({ id: 'x', mimeType: 'application/vnd.google-apps.document' }).includes('/export?')); }
  { const c = (id, card) => ({ id, from: 'P3 x', ask: '入れるか', options: ['a', 'b'], since: '2026-12-16', state: 'waiting', ...(card ? { card } : {}) });
    const f = (w) => audit({ approvals: { waiting: w, decided: [] }, today: '2026-12-16', now: '2026-12-16T10:00:00Z' }).filter((x) => x.kind === 'nochat').length;
    ok('nochat: card の無いカードを -02 で出し直し（card 入り）たら古い方は出さない（2026-12-16）', f([c('p3-x-a')]) === 1 && f([c('p3-x-a'), c('p3-x-a-02', 'cmsg_1')]) === 0); }
  ok('印: チャットに出ていないカードは System Issues（nochat）', JSON.stringify(au).includes('nochat'), JSON.stringify(au).slice(0, 200));
  ok('印: 答え済みは 7 日より前を画面から外す', ANSWERED_DAYS === 7 && st.length === 2);
}

// 受け取り箱の短い回し方（2026-12-13 インフラの見張り: 続くセッションが 1 回に 20 回ほど道具を呼んでいた）
{
  const d = mkdtempSync(join(tmpdir(), 'irun-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  writeFileSync(join(d, 'mail', 'P3', 'a.md'), '---\nto: P3\nfrom: P0\nkind: ask\nstatus: read\nread_at: 2026-12-13T00:00:00Z\nat: 2026-12-13T00:00:00Z\n---\n# 題\n\n本文\n');
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'auto.mjs'); const env = { ...process.env, TAZUNA_NO_GH: '1' };
  let code = 0; try { execFileSync(process.execPath, [bin, 'inbox-run', 'x'], { env, stdio: 'pipe' }); } catch (e) { code = e.status; }
  ok('inbox-run: P の番号が無ければ使い方（2）', code === 2);
  const out = String(execFileSync(process.execPath, [bin, 'inbox-run', 'P3', '--handed', 'mail/P3/a.md', '--dir', d], { env, cwd: d, encoding: 'utf8' }));
  ok('inbox-run --handed: GitHub が無い所では渡した印を付けるだけ', /✓ 渡した印/.test(out) && /^handed: .* lead$/m.test(readFileSync(join(d, 'mail', 'P3', 'a.md'), 'utf8')), out);
  const o2 = String(execFileSync(process.execPath, [bin, 'inbox-run', 'P3', '--dir', d, '--no-claim'], { env, cwd: d, encoding: 'utf8' }));
  ok('inbox-run: inbox --mark の一覧を出す（起きた記録を書く）', existsSync(join(d, 'mail', 'P3', '_seen.json')), o2.slice(0, 200));
  ok('inbox-run: 終わり方（update_type は result・自分のスレッドを閉じる）を最後に出す（2026-12-25 P1）', /終わり方/.test(o2) && /set_thread_resolved/.test(o2) && /終わり方/.test(out), o2.slice(-200));
}

// 担当へ渡した印（2026-12-06 秘書の伝言が既読のまま渡らなかった）
{
  const d = mkdtempSync(join(tmpdir(), 'hand-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  const o = '---\nto: P3\nfrom: secretary\nkind: ask\nstatus: open\nat: 2026-12-06T10:43:00Z\n---\n# 題\n\n本文\n';
  writeFileSync(join(d, 'mail', 'P3', 'a.md'), o);
  let threw = false; try { mailHand(d, 'mail/P3/a.md', 'lead'); } catch { threw = true; }
  ok('mail-hand: open の mail には付けない（先に読む）', threw);
  markMailRead(d, 'P3', '2026-12-06T10:45:00Z'); const r1 = readFileSync(join(d, 'mail', 'P3', 'a.md'), 'utf8');
  mailHand(d, 'mail/P3/a.md', 'lead', '2026-12-06T10:46:00Z'); const r2 = readFileSync(join(d, 'mail', 'P3', 'a.md'), 'utf8');
  ok('mail-hand: read の mail に handed の 1 行', /^handed: 2026-12-06T10:46:00Z lead$/m.test(r2) && mailHand(d, 'mail/P3/a.md', 'lead').already);
  ok('mail-close: 読んだ後に handed だけ足すのは通る・open から一度に read＋handed も通る', mailCloseCheck(r1, r2) === '' && mailCloseCheck(o, r2) === '');
  ok('mail-close: handed と一緒に本文を変えると誤り', !!mailCloseCheck(r1, r2.replace('本文', '別')));
  const m = loadMail(d, 'P3')[0];
  const now = new Date(Date.parse('2026-12-06T10:45:00Z') + (HAND_MIN + 1) * 60000).toISOString();
  const items = (hd) => audit({ approvals: { waiting: [], decided: [] }, threads: { list: [] }, registry: { projects: [] }, data: [], patrol: {}, mail: [{ ...m, project: 'P3', handed: hd, since: m.at }], now });
  ok('audit: 読んで渡していない mail は HAND_MIN 分で System Issues・渡せば消える', items('').some((x) => x.kind === 'mailhand') && !items('2026-12-06T10:46:00Z lead').some((x) => x.kind === 'mailhand'));
  rmSync(d, { recursive: true, force: true });
}

// 見張り（Worker）の mail の止まり: open・読んだが渡していない・写っていない書類を 10/20/40 分の回だけ
{
  const { lapses } = await import('../templates/tohub_worker.js');
  const t0 = Date.parse('2026-12-06T10:45:00Z'); const at = (min) => t0 + min * 60000 + 5000;
  const mk = (P, fm) => ({ path: `tazuna/hub/mail/${P}/x.md`, text: `---\n${fm}\n---\n# 題\n` });
  const mails = [mk('P3', 'kind: ask\nstatus: read\nread_at: 2026-12-06T10:45:00Z\ntohub: DOC1'), mk('P2', 'kind: ask\nstatus: open\nat: 2026-12-06T10:45:00Z'), mk('P1', 'kind: reply\nstatus: read\nread_at: 2026-12-06T10:45:00Z')];
  const docs = [{ id: 'DOC1', name: 'a', createdTime: '2026-12-06T10:45:00Z' }, { id: 'DOC2', name: 'b', createdTime: '2026-12-06T10:45:00Z' }];
  const h10 = lapses(mails, docs, at(10)); const h11 = lapses(mails, docs, at(11));
  ok('見張り: 10 分の回に「渡していない」「open」「写っていない」を起こし、返事と写った書類は除く・次の回は起こさない', h10.some((x) => x.P === 'P3' && /^unhanded/.test(x.why)) && h10.some((x) => x.P === 'P2' && /^open/.test(x.why)) && h10.some((x) => x.P === 'P0' && /^uncopied/.test(x.why) && /b/.test(x.path)) && h10.length === 3 && h11.length === 0);
  const handed = [mk('P3', 'kind: ask\nstatus: read\nread_at: 2026-12-06T10:45:00Z\nhanded: 2026-12-06T10:46:00Z lead')];
  ok('見張り: 渡した印があれば起こさない', lapses(handed, [], at(20)).length === 0);
}

// 人の作業をダッシュボードに必ず出す（2026-12-07 human_turn）
{
  const A = await import('../bin/auto.mjs');
  const r = A.livePut({ role: '統括', updated: '2026-12-01', now: 'x', live: {} }, { sessions: [
    { thread_id: 'cmsg_aaaaaa1', state: 'blocked', last_activity_at: '2026-12-07T00:10:00Z', title: '判断待ち' },
    { thread_id: 'cmsg_bbbbbb2', state: 'working', last_activity_at: '2026-12-06T23:30:00Z', title: '許可待ち' },
    { thread_id: 'cmsg_cccccc3', state: 'working', last_activity_at: '2026-12-07T00:15:00Z', title: '動いている' }] }, '2026-12-07T00:20:00Z');
  ok('live-put: 入力待ちと 20 分動きの無い working を blocked に写し、時刻と題名を残す', r.status.live.cmsg_aaaaaa1 === 'blocked' && r.status.live.cmsg_bbbbbb2 === 'blocked' && r.status.live_info.cmsg_bbbbbb2.stalled === true && r.status.live.cmsg_cccccc3 === 'working' && r.status.live_at === '2026-12-07T00:20' && r.status.updated === '2026-12-07' && r.added.length === 2);
  ok('live-put: 書いたステータスは検査を通る', A.lintThread(r.status).length === 0, A.lintThread(r.status).join(' / '));
  ok('PR: AI がマージしてよい種類だけなら人待ちにしない', A.isAutoPr(['tazuna/hub/approvals/x.json', 'tazuna/hub/threads/p3-00.json']) && !A.isAutoPr(['tazuna/hub/approvals/x.json', '.claude/skills/a.md']) && !A.isAutoPr([]));
  { // card-put（2026-12-08: 道具の PR を開いているスレッドがカードを出せなかった）。GitHub の無い所では approvals/ に置くだけ
    const d = mkdtempSync(join(tmpdir(), 'card-put-t-')); const f = join(d, 'c.json'); const mute = console.log; const logs = []; console.log = (x) => logs.push(String(x));
    try {
      writeFileSync(f, JSON.stringify({ id: 'p3-x-ask', from: 'P3 x', ask: 'する?', options: ['する', 'まだ'], recommended: 0, since: '2026-12-08', state: 'waiting' }));
      const r0 = A.main(['card-put', f, '--dir', join(d, 'hub')]); ok('card-put: 説明（現状・課題・対策・効果・基準図）の無いカードは出さない', r0 === 1 && logs.some((x) => x.includes('説明が足りない')) && !existsSync(join(d, 'hub', 'approvals', 'p3-x-ask.json')), logs.join('|'));
      writeFileSync(f, JSON.stringify({ id: 'p3-x-ask', from: 'P3 x', ask: 'する?', options: ['する', 'まだ'], recommended: 0, since: '2026-12-08', state: 'waiting', brief: { now: ['今は A'], issue: ['B が困る'], plan: ['C にする'], effect: ['人の作業 2 回→0 回'] }, diagram: { base: 'system-operation', focus: ['duty'] } }));
      const r1 = A.main(['card-put', f, '--dir', join(d, 'hub')]); const r2 = A.main(['card-put', f, '--dir', join(d, 'hub')]);
      writeFileSync(f, JSON.stringify({ id: 'p3-x-done', from: 'P3 x', ask: 'する?', options: ['する'], since: '2026-12-08', state: 'decided' }));
      const r3 = A.main(['card-put', f, '--dir', join(d, 'hub')]); const r4 = A.main(['card-put', '--probe', '--dir', join(d, 'hub')]);
      console.log = mute;
      ok('card-put: GitHub の無い所ではカードを approvals/ に置く・同じ id は置かない・決まったカードは置かない・--probe は 0', r1 === 0 && existsSync(join(d, 'hub', 'approvals', 'p3-x-ask.json')) && r2 === 1 && r3 === 1 && r4 === 0, logs.join(' / '));
    } finally { console.log = mute; }
  }
  ok('PR: カードがある PR は出さない', A.prsWithoutCard([{ number: 1, title: 'a' }, { number: 2, title: 'b' }], [{ id: 'c', pr: 1 }]).map((x) => x.number).join() === '2');
  const reg = { projects: [{ code: 'P3', name: 'P3 x', threads: [{ role: '統括', code: 'P3-00', url: 'https://claude.ai/code/project/chan_X?thread=cmsg_lead00' }] }] };
  const threads = { list: [{ id: 'p3-00', role: '統括', updated: '2026-12-07', now: 'x', waiting: '', live: r.status.live, live_info: r.status.live_info, live_at: r.status.live_at, answered: [], answers: {}, url: '' }] };
  const live = A.loadLive(join(tmpdir(), 'none-human-turn'), threads);
  const ht = A.humanTurns({ approvals: { waiting: [], decided: [] }, threads, registry: reg, live, today: '2026-12-07', openPrs: [{ number: 9, title: 'p', url: 'https://github.com/o/r/pull/9' }] });
  ok('Action Required: 登録に無い入力待ちのスレッドを題名とリンクで出し、カードの無い PR は説明待ち（数えない）', ht.elsewhere.length === 1 && ht.n === 1 && ht.noButton.filter((x) => x.w && x.w.empty).length === 1 && ht.explain.length === 1 && ht.explain[0].r.number === 9 && ht.elsewhere.some((x) => x.kind === 'thread' && x.w.role === '許可待ち' && /許可待ちかも/.test(x.w.waiting) && x.w.url === 'https://claude.ai/code/project/chan_X?thread=cmsg_bbbbbb2'));
  { // 2026-12-07 ユーザー「スレッドを開くと受け取り箱が開き、どこをどう判断していいか分からない」: 定期実行のスレッドと題名の無い写しは出さない
    const r2 = A.livePut({ role: '統括', updated: '2026-12-01', now: 'x', live: {} }, { sessions: [{ thread_id: 'cmsg_sched01', state: 'blocked', last_activity_at: '2026-12-07T00:10:00Z', title: '[Scheduled] P3 inbox' }, { thread_id: 'cmsg_real001', state: 'blocked', last_activity_at: '2026-12-07T00:10:00Z', title: '本番配信の OK' }] }, '2026-12-07T00:20:00Z');
    const th2 = { list: [{ id: 'p3-00', role: '統括', updated: '2026-12-07', now: 'x', waiting: '', live: { ...r2.status.live, cmsg_notitle: 'blocked' }, live_info: r2.status.live_info, live_at: r2.status.live_at, answered: [], answers: {}, url: '' }] };
    const h2 = A.humanTurns({ approvals: { waiting: [], decided: [] }, threads: th2, registry: reg, live: A.loadLive(join(tmpdir(), 'none-human-turn2'), th2), today: '2026-12-07' });
    const urls = h2.elsewhere.map((x) => x.w?.url || '').join(' ');
    ok('Action Required: 定期実行のスレッド・題名の無い写しは「スレッドで待っている」に出さない', !urls.includes('cmsg_sched01') && !urls.includes('cmsg_notitle'), urls);
    ok('Action Required: カードも人待ちの記載も無い入力待ちは人に出さず、System Issues で統括に直させる（2026-12-08）', !urls.includes('cmsg_real001') && h2.noButton.some((x) => x.w && x.w.empty && x.w.url.includes('cmsg_real001')) && A.audit({ now: '2026-12-07T00:20:00Z', today: '2026-12-07', approvals: { waiting: [], decided: [] }, threads: th2, registry: reg, live: A.loadLive(join(tmpdir(), 'none-human-turn2'), th2) }).some((x) => x.kind === 'nocard' && /問いの文で終えただけ/.test(x.what)));
    { // 2026-12-22 人（秘書経由）「なんでアクションリクワイアドに出ないんだっけ？ダッシュボードしか見ないから」: カードの無い人待ちも Action Required に出して数える
      const th3 = { list: [{ id: 'p2-20', role: '週次', updated: '2026-12-07', now: 'x', waiting: 'X 日次の承認', live: {}, answered: [], answers: {}, url: '' }] };
      const reg3 = { projects: [{ code: 'P2', name: 'P2 x', threads: [{ role: '週次', code: 'P2-20' }] }] };
      const h3 = A.humanTurns({ approvals: { waiting: [], decided: [] }, threads: th3, registry: reg3, live: A.loadLive(join(tmpdir(), 'none-human-turn3'), th3), today: '2026-12-07' });
      const html3 = A.renderRoom([], {}, { approvals: { waiting: [], decided: [], errors: [] }, threads: th3, registry: reg3, live: A.loadLive(join(tmpdir(), 'none-human-turn3'), th3), today: '2026-12-07' });
      const au3 = A.audit({ now: '2026-12-07T00:20:00Z', today: '2026-12-07', approvals: { waiting: [], decided: [] }, threads: th3, registry: reg3, live: A.loadLive(join(tmpdir(), 'none-human-turn3'), th3) });
      ok('Action Required: カードの無い人待ち（リンク・入力待ちの写し無し）も「人の返事待ち」で出して数え、担当へのカード依頼（System Issues）も残す', h3.n === 1 && h3.elsewhere.some((x) => x.nocard && x.w.waiting === 'X 日次の承認') && html3.includes('data-elsewhere="thread-nocard"') && html3.includes('data-q="thread-P2-20"') && au3.some((x) => x.kind === 'nocard' && /人の返事待ち/.test(x.what)), JSON.stringify([h3.n, au3.map((x) => x.kind)])); }
    ok('説明待ち: カードの無いマージ待ち PR は 3 時間で System Issues に出る', [2, 4].map((h) => A.audit({ now: `2026-12-07T0${h}:00:00Z`, today: '2026-12-07', approvals: { waiting: [], decided: [] }, threads: { list: [] }, registry: reg, openPrs: [{ number: 9, title: 'p', updated: '2026-12-07T00:00:00Z' }] }).filter((x) => x.kind === 'nocard' && /PR/.test(x.who || '')).length).join() === '0,1');
  }
  const thl = { list: [{ id: 'hub-live', role: 'スレッドの状態の写し（hub 当番）', updated: '2026-12-07', now: 'x', waiting: '', live: {}, live_at: '2026-12-07T00:30', answered: [], answers: {}, url: '' }] }; const lvl = A.loadLive(join(tmpdir(), 'none-hl'), thl);
  const la = A.audit({ now: '2026-12-07T14:00:00Z', registry: reg, threads: thl, live: lvl, approvals: { waiting: [], decided: [] }, patrol: { last_run: '2026-12-07T13:00:00Z', records: [] } });
  const la0 = A.audit({ now: '2026-12-07T01:00:00Z', registry: reg, threads: thl, live: lvl, approvals: { waiting: [], decided: [] }, patrol: { last_run: '2026-12-07T00:30:00Z', records: [] } });
  ok('System Issues: 写しが 12 時間より古いと live に出る（新しければ出ない）', la.some((x) => x.kind === 'live') && !la0.some((x) => x.kind === 'live'));
}

// 質問する・説明つきのカード（2026-12-07 計画シート ar_explain_20261207）
{
  const A = await import('../bin/auto.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'ar-q-'));
  const reg = { projects: [{ id: 'p0', code: 'P0', name: 'ops', threads: [{ role: 'P0 lead', code: 'P0-00', url: 'https://claude.ai/code/project/chan_Z?thread=cmsg_lead0' }] }, { id: 'p3', code: 'P3', name: 'build', threads: [{ role: 'P3 lead', code: 'P3-00', url: 'https://claude.ai/code/project/chan_Y?thread=cmsg_lead3' }, { role: 'docs', code: 'P3-10', url: 'https://claude.ai/code/project/chan_Y?thread=cmsg_docs1' }] }], errors: [] };
  ok('質問: ステータスの qa は { 鍵: 答え } だけ通る', !A.lintThread({ role: 'r', updated: '2026-12-07', now: 'x', qa: { 'p3-a': 'はい' } }).length && A.lintThread({ role: 'r', updated: '2026-12-07', now: 'x', qa: { 'p3-a': '' } }).length > 0);
  const rules = [{ project: 'P0', paths: ['tazuna/hub/ops/**'] }, { project: 'P3', paths: ['.claude/**', 'CLAUDE.md', '.githooks/**'] }];
  ok('PR の担当の推定: 当たったファイルの多いプロジェクト・無ければ空', A.prGuess(['.githooks/pre-push', '.claude/settings.json', 'CLAUDE.md'], rules) === 'P3' && A.prGuess(['x/y.md'], rules) === '' && A.prPlace({ number: 1, files: ['CLAUDE.md'] }, reg, rules)?.guess === true && A.prPlace({ number: 1, thread: 'https://claude.ai/code/project/chan_Y?thread=cmsg_docs1' }, reg, rules)?.tcode === 'P3-10');
  const ap = { waiting: [{ id: 'p3-card', from: 'docs', ask: '図を直すか', options: ['直す'], thread: 'https://claude.ai/code/project/chan_Y?thread=cmsg_docs1', since: '2026-12-07' }], decided: [], errors: [] };
  const rec = 'replies/questions/20261207T010000Z_p3-card.md';
  const m1 = A.questionMail(dir, rec, `---\nsheet: questions\n---\n\n${JSON.stringify({ key: 'p3-card', question: 'これを選ぶと何が困る？ #12', ask: '図を直すか' })}\n`, { now: '2026-12-07T01:00:00Z', registry: reg, approvals: ap });
  const t1 = m1 ? readFileSync(join(dir, m1), 'utf8') : '';
  ok('質問: 担当の P の箱へ kind ask・qkey・thread・record つきで置く', /^mail\/P3\//.test(m1) && t1.includes('qkey: p3-card') && t1.includes('thread: cmsg_docs1') && t1.includes(`record: ${rec}`) && t1.includes('qa'), m1);
  ok('質問: 同じ記録は二度拾わない・古い記録は拾わない', A.pendingQuestions(dir, [rec, 'replies/questions/20261207T020000Z_p3-card.md', 'replies/questions/20261101T000000Z_old.md'], '2026-12-07T03:00:00Z').join() === 'replies/questions/20261207T020000Z_p3-card.md');
  { // ページの直し（2026-12-12 計画シート deck_direct_edit_20261212）: 正本の場所から担当の P とスレッドを決めて箱へ置く
    const rg = JSON.parse(JSON.stringify(reg)); rg.projects[1].threads[1].rules = { merge_without_asking: ['docs/talks/demo/**'] };
    const pr = [{ project: 'P3', paths: ['docs/talks/**'] }];
    const per = 'docs/reviews/replies/page-edit_demo/20261212T050000Z_page-edit.md';
    const txt = `---\nsheet: page-edit_demo\nkind: page-edit\n---\n\n# ページへの直し（見本）\n\n正本: \`docs/talks/demo/deck.json\`\n\n## やること\n1. そのまま入れる\n\n\`\`\`json\n{"page": "docs/talks/demo/deck.json", "items": [\n {"kind":"edit","id":"t1","part":"text","before":"a","after":"b"},\n {"kind":"ask","slide":"s2","text":"短く"}]}\n\`\`\`\n`;
    ok('ページの直し: 記録の名前で拾い、古いもの・ほかの記録は拾わない', A.pendingPageEdits(dir, [per, 'docs/reviews/replies/x/20261212T050000Z_reply.md', 'docs/reviews/replies/page-edit_demo/20261101T000000Z_page-edit.md'], '2026-12-12T06:00:00Z').join() === per);
    const pm1 = A.pageEditMail(dir, per, txt, { now: '2026-12-12T05:01:00Z', registry: rg, rules: pr }); const pt = pm1 ? readFileSync(join(dir, pm1), 'utf8') : '';
    ok('ページの直し: 正本を持つ P の箱へ、正本を受け持つスレッドと記録つきで、件数と JSON を写して置く', /^mail\/P3\//.test(pm1) && pt.includes('thread: cmsg_docs1') && pt.includes(`record: ${per}`) && pt.includes('書き換え 1 件・位置 0 件・付箋 1 件') && pt.includes('"after":"b"'), pm1);
    ok('ページの直し: 置いた記録は二度拾わない', A.pendingPageEdits(dir, [per], '2026-12-12T06:00:00Z').length === 0);
    const pm2 = A.pageEditMail(dir, 'r/page-edit_x/20261212T050000Z_page-edit.md', txt.replace(/docs\/talks\/demo/g, 'zz/q'), { now: '2026-12-12T05:01:00Z', registry: rg, rules: pr });
    ok('ページの直し: 担当が分からない正本は P0 の統括へ（スレッドなし）', /^mail\/P0\//.test(pm2) && !readFileSync(join(dir, pm2), 'utf8').includes('thread:'));
    ok('ページの直し: リポジトリの外を指す正本は置かない', A.pageEditMail(dir, 'r/p/20261212T050000Z_page-edit.md', txt.replace(/docs\/talks\/demo\/deck.json/g, '../x.json'), { registry: rg, rules: pr }) === '');
    const mer = 'docs/reviews/replies/page-edit_demo/20261212T053000Z_page-edit.md';
    const mtxt = `---\nsheet: page-edit_demo\nkind: page-edit\n---\n\n# ページへの手描きメモ: 手描きメモ 2026-12-12 14:30\n\n正本: \`docs/talks/demo/deck.json\`　スライド: \`s2\`\n\n\`\`\`json\n{"page":"docs/talks/demo/deck.json","items":[{"kind":"memo","slide":"s2","title":"手描きメモ"}]}\n\`\`\`\n\n## やること\n\n\`\`\`svg\n<svg><path class="INKMARK"/></svg>\n\`\`\`\n\n\`\`\`json\n{"diagrams":[]}\n\`\`\`\n`;
    const mm = A.pageEditMail(dir, mer, mtxt, { now: '2026-12-12T05:31:00Z', registry: rg, rules: pr }); const mt = mm ? readFileSync(join(dir, mm), 'utf8') : '';
    ok('ページへの手描きメモ: 資料の担当の箱へスレッド・記録・スライドつきで置き、絵は mail に写さない', /^mail\/P3\//.test(mm) && mt.includes('thread: cmsg_docs1') && mt.includes(`record: ${mer}`) && mt.includes('スライドは s2') && mt.includes('手描きメモ') && !mt.includes('INKMARK'), mm); }
  { // 別 PC の報告（2026-12-12）: 前の版の資料ビューの記録（deck-edit・JSON の deck）も担当へ／見回りは統括へ回さない／手元の受け口でも置く
    const rg = JSON.parse(JSON.stringify(reg)); rg.projects[1].threads[1].rules = { merge_without_asking: ['docs/talks/demo/**'] };
    const old = 'r/deck-edit_demo/20261212T060000Z_deck-edit.md';
    ok('古い資料の直し: deck-edit の記録も拾う', A.pendingPageEdits(dir, [old], '2026-12-12T06:30:00Z').join() === old);
    const om = A.pageEditMail(dir, old, `---\nsheet: deck-edit_demo\n---\n\n# 資料への直し\n\n\`\`\`json\n{"deck": "docs/talks/demo/deck.json", "items": [{"kind":"edit","id":"t1","before":"a","after":"b"}]}\n\`\`\`\n`, { now: '2026-12-12T06:01:00Z', registry: rg, rules: [{ project: 'P3', paths: ['docs/talks/**'] }] });
    const pr = [{ project: "P3", paths: ["docs/talks/**"] }];
    { // 手描きメモの「AI に頼む」（AI に送る道）: 頼みは図ツールの担当（資料から開いたメモはその正本の担当）へ、急かしは mail にせず起こし直す
      const dr = 'docs/reviews/replies/page-edit_memo-ai/20261216T020000Z_page-edit.md';
      const dtx = (head, pay) => `---\nsheet: page-edit_memo-ai\nkind: page-edit\n---\n\n# 手描きメモから AI への頼み\n\n\`\`\`json\n${JSON.stringify(head)}\n\`\`\`\n${pay ? `\n\`\`\`json\n${JSON.stringify(pay)}\n\`\`\`\n` : ''}`;
      const d1 = A.pageEditMail(dir, dr, dtx({ page: 'docs/talks/demo/deck.json', items: [{ kind: 'draw', say: '流れを描いて', slide: 's02' }] }, { say: '流れを描いて', nodes: [], edges: [], selected: [] }), { now: '2026-12-16T02:00:30Z', registry: rg, rules: pr }); const d1t = d1 ? readFileSync(join(dir, d1), 'utf8') : '';
      ok('メモの図の頼み: 資料から開いたメモは正本の担当の箱へ、頼みの文・記録・返し方（draw-show・draw-put）つきで置く', /^mail\/P3\//.test(d1) && d1t.includes('thread: cmsg_docs1') && d1t.includes(`record: ${dr}`) && d1t.includes('「流れを描いて」') && d1t.includes(`draw-put ${dr}`) && d1t.includes('スライド s02'), d1);
      const d2 = A.pageEditMail(dir, dr.replace('020000', '020100'), dtx({ page: '', items: [{ kind: 'draw', say: 'x' }] }), { now: '2026-12-16T02:01:30Z', registry: rg, rules: [{ project: 'P3', paths: ['tools/diagram_engine/**'] }] });
      ok('メモの図の頼み: 資料の無いメモは図ツールを受け持つ P の箱へ置く', /^mail\/P3\//.test(d2), d2);
      const ng = dr.replace('020000', '020500'); const ntx = dtx({ page: '', items: [{ kind: 'nudge', record: dr }] });
      ok('メモの図の頼み: 急かしは mail にせず、10 分以内なら頼みの mail を持つ P を返す（古い急かし・知らない記録は返さない）', A.pageEditMail(dir, ng, ntx, { registry: rg, rules: pr }) === '' && A.drawNudgeTo(dir, ng, ntx, '2026-12-16T02:06:00Z') === 'P3' && A.drawNudgeTo(dir, ng, ntx, '2026-12-16T03:00:00Z') === '' && A.drawNudgeTo(dir, ng, dtx({ page: '', items: [{ kind: 'nudge', record: dr.replace('020000', '999999') }] }), '2026-12-16T02:06:00Z') === '');
      const pd = A.pendingDraws([dr, dr.replace('020000', '020100'), dr.replace('020000', '020100').replace('_page-edit.md', '_answer.json'), ng], (q) => (q === ng ? ntx : dtx({ page: '', items: [{ kind: 'draw', say: '流れ' }] })), '2026-12-16T03:00:00Z');
      ok('メモの図の頼み: 返事待ちは、返事の無い頼みだけ（返事を置いた頼み・急かしは出さない）', pd.length === 1 && pd[0].path === dr && pd[0].say === '流れ', JSON.stringify(pd));
      const good = A.drawAnswer({ note: 'ok', nodes: [{ id: 'a1', type: 'rounded', label: '受注', x: 100, y: 100, w: 150, h: 70, fill: '#e8862e', stroke: 'red' }], edges: [{ from: 'a1', to: 'n1' }], remove: [] });
      const ng2 = A.drawAnswer({ nodes: [{ id: 'a1', type: 'star', x: 900, y: 100, w: 150, h: 70 }, { id: 'a1', type: 'rect', x: 'a', y: 0, w: 1, h: 1 }] });
      ok('メモの図の頼み: 返事は置く前に確かめる（知らない形・重なる id・数でない位置・スライドの外は ✗。色は #rrggbb だけ残す）', good.bad.length === 0 && good.out.nodes[0].fill === '#e8862e' && good.out.nodes[0].stroke === '' && ng2.bad.length >= 4, JSON.stringify(ng2.bad));
    }
    ok('古い資料の直し: JSON の deck から資料の担当スレッドへ', /^mail\/P3\//.test(om) && readFileSync(join(dir, om), 'utf8').includes('thread: cmsg_docs1'), om);
    const dr = A.dutyRun({ records: [], last_run: '2026-12-12T05:00:00Z' }, [{ path: 'docs/reviews/replies/page-edit_x/20261212T060000Z_page-edit.md' }], { now: '2026-12-12T06:10:00Z', approvals: { waiting: [], decided: [] }, registry: rg });
    ok('見回り: ページの直しは統括へ回さない（受け取り箱が担当へ置く）', dr.handed.length === 0);
    const d3 = mkdtempSync(join(tmpdir(), 'pe-local-')); const rp = join(d3, '.local', 'replies', 'page-edit_demo'); mkdirSync(rp, { recursive: true });
    writeFileSync(join(d3, 'registry.json'), JSON.stringify(rg)); writeFileSync(join(d3, 'room.json'), JSON.stringify({ pr_owners: [{ project: 'P3', paths: ['docs/talks/**'] }] }));
    writeFileSync(join(rp, '20261212T060000Z_page-edit.md'), `---\nsheet: page-edit_demo\n---\n\n# ページへの直し\n\n\`\`\`json\n{"page": "docs/talks/demo/deck.json", "items": []}\n\`\`\`\n`);
    const dp = A.deliverPending(d3, { now: '2026-12-12T06:01:00Z', run: () => '', env: {} });
    ok('手元の受け口: ページの直しを担当の箱へ置き、二度は置かない', dp.length === 1 && /^mail\/P3\//.test(dp[0].mail || '') && A.deliverPending(d3, { now: '2026-12-12T06:02:00Z', run: () => '', env: {} }).length === 0, JSON.stringify(dp));
    const S = await import('../bin/setup.mjs'); const d4 = mkdtempSync(join(tmpdir(), 'pages-'));
    mkdirSync(join(d4, 'docs', 'explain', 'interactive'), { recursive: true }); mkdirSync(join(d4, 'docs', 'talks'), { recursive: true });
    const pg = S.servePages(d4, { explain_paths: ['docs/explain/**'] });
    ok('手元のサーバー: 説明ページと資料を /pub/ で配る（ある所だけ・資料は id の下の interactive）', pg.length === 2 && pg[0].url === '/pub/explain/' && pg[1].url === '/pub/talks/' && pg[1].sub === 'interactive', JSON.stringify(pg));
    ok('手元のサーバー: server.pages があればそれを使う', S.servePages(d4, {}, { pages: [{ url: '/x', dir: 'docs' }] })[0].url === '/x/'); }
  const pm = A.prExplainMail(dir, { number: 77, title: 'hook', files: ['CLAUDE.md'] }, { now: '2026-12-07T01:00:00Z', registry: reg, rules });
  ok('カードの無い PR: 推定した担当へ説明つきのカードを頼み、二度は頼まない', /^mail\/P3\//.test(pm) && readFileSync(join(dir, pm), 'utf8').includes('qkey: pr-77') && A.prExplainMail(dir, { number: 77, title: 'hook', files: ['CLAUDE.md'] }, { now: '2026-12-07T02:00:00Z', registry: reg, rules }) === '' && A.prExplainMail(dir, { number: 78, title: 'x', files: ['zz'] }, { registry: reg, rules }) === '');
  const ths = { list: [{ id: 'p3-10', role: 'docs', updated: '2026-12-07', now: 'x', waiting: '', live: {}, answered: [], answers: {}, url: '', qa: { 'p3-card': '困るのは図の再配信だけ' } }], errors: [] };
  const qs = A.loadQuestions(dir, ths);
  ok('質問: 届いた質問と担当の答えを鍵ごとに読む', qs['p3-card']?.asks?.[0]?.q === 'これを選ぶと何が困る？ #12' && qs['p3-card'].answer === '困るのは図の再配信だけ' && qs['pr-77']?.explain === true, JSON.stringify(qs));
  const h = renderRoom([], { approve: true, board: true, pr_owners: rules }, { today: '2026-12-07', now: '2026-12-07T03:00:00Z', approvals: ap, registry: reg, threads: ths, questions: qs, openPrs: [{ number: 77, title: 'hook', url: 'https://github.com/o/r/pull/77', updated: '2026-12-07T00:00:00Z', files: ['CLAUDE.md'] }] });
  const ar = h.slice(h.indexOf('data-approval="p3-card"'));
  ok('Action Required: カードの行に質問する・担当スレッド・質問と答え', ar.includes('data-q="p3-card"') && ar.includes('class="qa-ask"') && ar.includes('>担当スレッド<') && ar.includes('困るのは図の再配信だけ') && h.includes('data-q-owner="P3-10"'));
  { const rec2 = 'replies/questions/20261207T020000Z_p3-card.md';
    const m2 = A.questionMail(dir, rec2, `---\nsheet: questions\n---\n\n${JSON.stringify({ key: 'p3-card', question: 'スレッドで回答済', done: true, ask: '図を直すか' })}\n`, { now: '2026-12-07T02:00:00Z', registry: reg, approvals: ap });
    const t2 = m2 ? readFileSync(join(dir, m2), 'utf8') : '';
    ok('回答済: 担当の箱へ「答えを確かめて反映して」を置き、選択肢は書かない', /^mail\/P3\//.test(m2) && t2.includes('confirm: 1') && t2.includes('qkey: p3-card') && t2.includes('answered') && !/chose:/.test(t2), m2);
    const qs2 = A.loadQuestions(dir, ths);
    ok('回答済: 質問の欄には数えず、確認中として読む', qs2['p3-card'].confirm?.at === '2026-12-07T02:00:00Z' && qs2['p3-card'].asks.length === 1);
    ok('回答済: 押したら工程の ① 答えた が塗られる（② 以降は担当が確かめてから）', A.cardTrack({ by: '', steps: [], confirm: '2026-12-07T02:00:00Z' })[0][1] === '2026-12-07T02:00:00Z' && !A.cardTrack({ by: '', steps: [], confirm: 'x' })[1][1] && !A.cardTrack({ by: '', steps: [] })[0][1]);
    const h2 = renderRoom([], { approve: true, board: true }, { today: '2026-12-07', now: '2026-12-07T03:00:00Z', approvals: ap, registry: reg, threads: ths, questions: qs2 });
    const ar2 = h2.slice(h2.indexOf('data-approval="p3-card"'));
    ok('回答済: カードの行は「質問する」の右に「確認中」（押せない）と確認中の 1 行', /class="qa-ask">質問する<\/button><button type="button" class="qa-done" disabled/.test(ar2) && ar2.includes('<b>確認中</b> スレッドで回答済と押した'));
    const h3 = renderRoom([], { approve: true, board: true }, { today: '2026-12-07', now: '2026-12-07T03:00:00Z', approvals: ap, registry: reg, threads: ths, questions: qs });
    ok('回答済: 押す前は「回答済」ボタン', /class="qa-ask">質問する<\/button><button type="button" class="qa-done" title="[^"]*">回答済</.test(h3.slice(h3.indexOf('data-approval="p3-card"')))); }
  ok('Action Required: カードの無い PR は「説明待ち」で推定の印・GitHub は小さく・質問できる', h.includes('data-elsewhere="pr-77"') && h.includes('prog-tag" title="カードが出るまで追跡として出す。件数には入れない">説明待ち') && /<b class="cnt hot">1<\/b> 件/.test(h) && h.includes('class="guess"') && h.includes('>GitHub<') && h.includes('data-q="pr-77"') && h.includes('担当に「何を・なぜ・押すとどうなる」を書いたカードを頼んだ'));
  rmSync(dir, { recursive: true, force: true });
}

// カードの「詳しく」: 現状・課題・対策と根拠 の 3 段と、基準図の変わる箱（2026-12-07 人の指示）
{
  const A = await import('../bin/auto.mjs');
  const c0 = { id: 'p3-brief', state: 'waiting', ask: '見張りの間隔を変えるか', options: ['変える', '今のまま'], since: '2026-12-07' };
  const br = { now: ['見張りは伝言を見る番人'], issue: ['回数が多い'], plan: ['5 分おきにする', '伝言は急がない'] };
  ok('詳しく: brief は 3 段とも 1〜3 行・45 字まで、diagram は base と focus', !A.lintApproval({ ...c0, brief: br, diagram: { base: 'system-operation', focus: ['watch'] } }).length && A.lintApproval({ ...c0, brief: { now: ['a'] } }).length === 2 && A.lintApproval({ ...c0, brief: { ...br, now: ['あ'.repeat(46)] } }).length === 1 && A.lintApproval({ ...c0, brief: { ...br, plan: ['1', '2', '3', '4'] } }).length === 1 && A.lintApproval({ ...c0, diagram: { focus: ['x'] } }).length === 1);
  ok('詳しく: effect（効果・影響）は任意で 1〜2 行、数字の無い行は通さない', !A.lintApproval({ ...c0, brief: { ...br, effect: ['効果: 対応 1h→10 秒', '影響: トークン +$0.01/回'] } }).length && A.lintApproval({ ...c0, brief: { ...br, effect: ['できることが増える'] } }).length === 1 && A.lintApproval({ ...c0, brief: { ...br, effect: ['1', '2', '3'] } }).length === 1);
  { const he = renderRoom([], { approve: true }, { today: '2026-12-07', approvals: { waiting: [{ ...c0, from: 'P3', brief: { ...br, effect: ['効果: 対応 1h→10 秒'] } }], decided: [], errors: [] } });
    ok('詳しく: 効果・影響は 3 段の下・選択肢ごとに「条件付き」', he.indexOf('<div class="brief-h">効果・影響</div><ul><li>効果: 対応 1h→10 秒</li>') > he.indexOf('<div class="brief-h">対策と根拠</div>') && he.includes('<button type="button" class="cond" data-cond="変える"') && he.includes('data-cond="今のまま"')); }
  const g = { nodes: [{ id: 'you', label: '人', x: 0, y: 0, w: 100, h: 50, style: { accent: true } }, { id: 'watch', label: '見張り', x: 0, y: 100, w: 100, h: 50 }], edges: [] };
  let seen = null;
  const h = renderRoom([], { approve: true }, { today: '2026-12-07', approvals: { waiting: [{ ...c0, from: 'P3', brief: br, diagram: { base: 'system-operation', focus: ['watch'] } }, { ...c0, id: 'p3-plain', from: 'P3' }], decided: [], errors: [] }, diagrams: { items: [{ id: 'system-operation', title: '回し方', url: 'https://example.com/op', src: 'x.json' }], want: [], errors: [] }, diagramGraph: () => g, svg: (x) => { seen = x; return '<svg data-t="1"></svg>'; } });
  const one = h.slice(h.indexOf('data-approval="p3-brief"'), h.indexOf('data-approval="p3-plain"'));
  ok('詳しく: 畳んだ中に 3 つの見出しと箇条書き・図・図ツールへのリンク', one.includes('<summary>詳しく</summary>') && ['現状', '課題', '対策と根拠'].every((x) => one.includes(`<div class="brief-h">${x}</div>`)) && one.includes('<li>伝言は急がない</li>') && one.includes('<svg data-t="1">') && one.includes('変わる箱: 見張り') && one.includes('https://example.com/op'));
  ok('詳しく: 色は変わる箱だけ（元の図の色は外す）・brief の無いカードには出さない', seen && seen.nodes.find((n) => n.id === 'watch').style.fill === FOCUS_STYLE.fill && !seen.nodes.find((n) => n.id === 'you').style.accent && g.nodes[0].style.accent === true && !h.slice(h.indexOf('data-approval="p3-plain"')).split('data-approval=')[0].includes('<summary>詳しく</summary>'));
}

// 秘書の台帳はダッシュボードと同じ節・同じ順（2026-12-08 計画シート secretary_tasks_20261208）
{
  const w = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, from: 'r1', ask: `件 ${i} を決める`, options: ['a'], then: [], recommended: -1, since: '2026-01-10' }));
  const o = { today: '2026-01-11', now: '2026-01-11T03:00:00Z', approvals: { waiting: w, decided: [], errors: [] }, registry: { projects: [] }, threads: { list: [], errors: [] }, data: [], lapses: [{ label: '止まり', who: 'P0', what: 'x' }], ideas: [{ name: 'i1', title: '案 A', status: 'new', date: '2026-01-09', to: '' }, { name: 'i2', title: '案 B', status: 'done', date: '2026-01-08', to: '' }], secMail: { sent: [], replies: [{ title: 'E2E e2e-1', file: 'a.md' }, { title: '返事: 図の件', file: 'b.md' }] } };
  const r = secretaryText(o, null, '');
  const notes = r.text.split('\n# 要約')[0].split('\n').filter((l) => l.startsWith('連絡:'));
  const order = ['## Action Required 7 件', '## Projects', '## Answered', '## Idea 1 件', '## System Issues 1 件', '## 節約で止めているもの', '# リサーチ', '# 詳しく'].map((h) => r.text.indexOf(h));
  ok('秘書の台帳: 節の名前と順はダッシュボードと同じ（Action Required → Projects → Answered → Idea → System Issues）', order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), JSON.stringify(order));
  ok('秘書の台帳: 連絡は 5 行まで（あふれた分は 1 行にまとめる）・試しの返事は出さない・済んだ Idea は数えない', notes.length === 5 && /^連絡: ほかに返事待ち \d+ 件/.test(notes[4]) && !r.text.includes('E2E') && r.text.includes('返事: 図の件') && !r.text.includes('案 B') && r.snapshot.replies.length === 1);
  const r2 = secretaryText({ ...o, approvals: { waiting: [], decided: [], errors: [] } }, r.snapshot, '');
  ok('秘書の台帳: 前に伝えた返事・変わらない止まりの件数は、連絡にくり返さない', !r2.text.split('\n# 要約')[0].includes('秘書への返事') && !r2.text.split('\n# 要約')[0].includes('AI 側の止まり') && r2.text.includes('## Action Required なし'));
}

// カードの振り分け: from がプロジェクトの名前・id の頭がプロジェクトの番号でも「その他」に落とさない（2026-12-08 人の指示）
{
  const A = await import('../bin/auto.mjs');
  const reg = { projects: [{ id: 'p0', code: 'P0', name: 'ops', label: '運用', threads: [] }, { id: 'p3', code: 'P3', name: 'build', label: 'tazuna 構築', threads: [] }] };
  ok('置き場所: from がプロジェクトの名前・呼び名、または id が p<番号>- で始まれば、そのプロジェクトへ', placeOf({ from: 'tazuna 構築', case: 'tazuna', id: 'x-1' }, reg)?.pcode === 'P3' && placeOf({ from: '誰か', id: 'p3-card-1' }, reg)?.pcode === 'P3' && placeOf({ from: 'P0 lead', id: 'p3-card-1' }, reg)?.pcode === 'P0' && placeOf({ from: '誰か', id: 'card-1' }, reg) === null);
  ok('置き場所: 新しいカードの検査は、手がかり（id の頭・from の番号・case・thread）が無ければ止める', A.cardRouteHint({ id: 'p3-a', from: 'x' }) && A.cardRouteHint({ id: 'a', from: 'P3 build' }) && A.cardRouteHint({ id: 'a', from: 'x', case: 'demo' }) && !A.cardRouteHint({ id: 'a', from: 'tazuna 構築' }));
  const h = renderRoom([], { approve: true, board: true }, { today: '2026-12-08', approvals: { waiting: [{ id: 'p3-sheet', from: 'tazuna 構築', case: 'tazuna', ask: 'シートに答える', options: ['回答した'], since: '2026-12-08' }], decided: [], errors: [] }, registry: reg });
  ok('Action Required: そのカードは P3 の組に出て、「その他」の組は出ない', /id="ar-P3"[\s\S]*data-approval="p3-sheet"/.test(h) && !h.includes('data-fold="ar-その他"'), (h.match(/id="ar-[^"]*"/g) || []).join(','));
}

// 秘書が仕組みを知る 1 枚: How It Works から要約を作り、手で書く決まりに差し込む（2026-12-08 人の指示）
{
  const A = await import('../bin/auto.mjs');
  const d = mkdtempSync(join(tmpdir(), 'primer-'));
  const a = A.primerText(d);
  writeFileSync(join(d, 'secretary_primer.md'), `# 仕組み\n\n決まり 1\n\n${A.PRIMER_MARK}\n\n## 決まり 2\n- x\n`);
  const b = A.primerText(d); const b2 = A.primerText(d);
  ok('仕組みの 1 枚: 決まりが無くても要約だけで出る・画面と流れと図の一覧が入る', a.text.startsWith('# tazuna の仕組み（秘書向け）\n版: ') && a.text.includes('### ダッシュボードの画面（上から順）') && a.text.includes('- Action Required: ') && a.text.includes('### 連絡と答えの流れ') && a.text.includes('ダッシュボードの画面の構成（画面）'));
  ok('仕組みの 1 枚: 決まりの印の行に要約を差し込み、版は中身のハッシュ（同じ中身なら同じ・変われば変わる）', b.text.indexOf('決まり 1') < b.text.indexOf('## しくみの要約') && b.text.indexOf('## しくみの要約') < b.text.indexOf('## 決まり 2') && !b.text.includes(A.PRIMER_MARK) && b.version === b2.version && a.version !== b.version && b.text.split('\n')[1].startsWith(`版: ${b.version}`) && [...b.text].length < 6000);
  rmSync(d, { recursive: true, force: true });
}

// ステータスの書き直しで answered・answers が消えたら止める（2026-12-24: 丸ごと書き直して答えた印 2 件が消えた）
{
  const A = await import('../bin/auto.mjs');
  const r = mkdtempSync(join(tmpdir(), 'drop-')); const g = (...a) => execFileSync('git', a, { cwd: r, stdio: 'ignore' });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  const td = join(r, 'hub', 'threads'); mkdirSync(td, { recursive: true }); writeFileSync(join(r, 'hub', 'registry.json'), '{}');
  writeFileSync(join(td, 'x1.json'), JSON.stringify({ role: 'x', now: 'a', answered: ['c1', 'c2'], answers: { c1: '入れる' } })); g('add', '-A'); g('commit', '-qm', 'base');
  const tmp2 = mkdtempSync(join(tmpdir(), 'drop-chk-')); mkdirSync(join(tmp2, 'threads'));
  writeFileSync(join(tmp2, 'threads', 'x1.json'), JSON.stringify({ role: 'x', now: 'b', answered: ['c1'] }));
  const bad = A.answeredDropped(tmp2, { base: 'HEAD', cwd: r });
  writeFileSync(join(tmp2, 'threads', 'x1.json'), JSON.stringify({ role: 'x', now: 'b', answered: ['c1', 'c2', 'c3'], answers: { c1: '入れる' } }));
  const good = A.answeredDropped(tmp2, { base: 'HEAD', cwd: r });
  ok('ステータス: 書き直しで前の版の answered の id が消えたら ✗（一時フォルダでもリポジトリの同じ名前と比べる）・足すだけなら通す', bad.length === 1 && /c2/.test(bad[0]) && good.length === 0, JSON.stringify([bad, good]));
  rmSync(r, { recursive: true, force: true }); rmSync(tmp2, { recursive: true, force: true });
}
// 置き損ねた答えの mail の置き直し（2026-12-08: 決定の PR が分かれて答えの mail だけ落ち、担当へ届かなかった）
{
  const A = await import('../bin/auto.mjs');
  const d = mkdtempSync(join(tmpdir(), 'ansmail-')); mkdirSync(join(d, 'approvals'), { recursive: true }); mkdirSync(join(d, 'threads'), { recursive: true });
  const card = (id, x) => writeFileSync(join(d, 'approvals', `${id}.json`), JSON.stringify({ id, from: 'E2E P4', ask: '試し', options: ['受けた'], since: '2026-12-08', state: 'decided', chose: '受けた', decided_at: '2026-12-08T02:00:00Z', by: 'human', record: `r/approvals/20261208T020000Z_${id}.md`, ...x }));
  card('test-e2e-a', {}); card('test-e2e-old', { decided_at: '2026-12-06T02:00:00Z' }); card('test-e2e-got', {});
  writeFileSync(join(d, 'threads', 'p4-c21.json'), JSON.stringify({ role: 'sim', now: 'x', next: 'y', waiting: '', answered: ['test-e2e-got'], updated: '2026-12-08' }));
  const r1 = A.missingAnswerMails(d, { now: '2026-12-08T03:00:00Z' }); const r2 = A.missingAnswerMails(d, { now: '2026-12-08T03:05:00Z' });
  ok('答えの mail: 24 時間以内にボタンで決まったのに mail が無いカードだけ置き直す（古い・受け取り済み・2 回目は置かない）', r1.length === 1 && /test-e2e-a/.test(r1[0]) && /^mail\/P4\//.test(r1[0]) && r2.length === 0, JSON.stringify([r1, r2]));
  card('test-e2e-own', { owner: 'p4-c21x' }); const r3 = A.missingAnswerMails(d, { now: '2026-12-08T03:10:00Z' });
  const m3 = A.loadMail(d, 'P4').find((m) => m.title === 'ダッシュボードの答え test-e2e-own');
  const m1 = A.loadMail(d, 'P4').find((m) => m.title === 'ダッシュボードの答え test-e2e-a');
  ok('答えの mail: 担当のある試しのカード（e2e start --thread）は依頼で置き、受け取り箱が渡す（R9。知らせだと渡さず必ず ✗ だった）', r3.length === 1 && m3?.kind === 'ask' && A.handKind(m3) && m1?.kind === 'notice', JSON.stringify([r3, m3?.kind, m1?.kind]));
  { let threw = ''; try { A.e2eStart(d, { run: 'e2e-bad', targets: ['P4'], thread: 'cmsg_01AbC' }); } catch (e) { threw = e.message; } ok('試し: --thread にステータスの無い値（スレッドの URL・cmsg）を渡したら始めない', /ステータス/.test(threw), threw); }
  rmSync(d, { recursive: true, force: true });
}
// 答えの渡し先（2026-12-08）: 道具が担当を引いて出し、渡すのは統括
{
  const A = await import('../bin/auto.mjs');
  const now = '2026-12-08T01:00:30Z';
  const reg = { projects: [{ id: 'cad', code: 'P4', name: 'cad', threads: [{ role: 'P4 lead', code: 'P4-00' }, { role: 'sim', code: 'P4-C21', url: 'https://example.test/p?thread=cmsg_AAA' }] }] };
  const th = (ans) => ({ list: [{ id: 'p4-00', session: 'session_LEAD0001', answered: [] }, { id: 'p4-c21', session: 'session_SIM00001', answered: ans }, { id: 'p4-c22', answered: [] }] });
  const ap = { waiting: [], decided: [{ id: 'p4-c21-x', from: 'P4-C21 sim', ask: 'どう進めるか', state: 'decided' }, { id: 'p4-c22-y', from: 'P4-C22 other', ask: 'y', state: 'decided' }] };
  const mail = (h) => [{ file: 'mail/P4/a.md', status: 'read', kind: 'ask', from: 'P0', title: 'ダッシュボードの答え p4-c21-x', read_at: '2026-12-08T00:59:00Z', handed: h, thread: '' }];
  const b = A.inboxOf('P4', { now, approvals: ap, threads: th([]), registry: reg, mail: mail('') }); const t = inboxText(b);
  { // 番号の無い from のカード: 人待ちにカードの id を書いたスレッド・カードの owner から担当を引く。カードを読み込んでも owner は残る
    const thW = { list: [{ id: 'p4-00', session: 'session_LEAD0001', answered: [] }, { id: 'p4-c23', session: 'session_WAIT0001', waiting: '進め方（カード p4-plain-z）', answered: [] }, { id: 'p4-c21', session: 'session_SIM00001', answered: [] }] };
    const m1 = { title: 'ダッシュボードの答え p4-plain-z', thread: '' }; const m2 = { title: 'ダッシュボードの答え test-e2e-1', thread: '' };
    const apW = { waiting: [], decided: [{ id: 'p4-plain-z', from: 'P4 cad-kit' }, { id: 'test-e2e-1', from: 'E2E P4', owner: 'p4-c21' }] };
    const dd = mkdtempSync(join(tmpdir(), 'owner-')); mkdirSync(join(dd, 'approvals'), { recursive: true });
    writeFileSync(join(dd, 'approvals', 'test-e2e-1.json'), JSON.stringify({ id: 'test-e2e-1', from: 'E2E P4', ask: '試し', owner: 'P4-C21', options: ['受けた'], since: '2026-12-08', state: 'waiting' }));
    const la = A.loadApprovals(dd); rmSync(dd, { recursive: true, force: true });
    ok('直送: 担当は、人待ちにカードの id を書いたスレッド・カードの owner からも引ける（読み込んでも owner が残る）', A.directOf(m1, 'P4', { approvals: apW, threads: thW, registry: reg }).to?.session === 'session_WAIT0001' && A.directOf(m2, 'P4', { approvals: apW, threads: thW, registry: reg }).to?.session === 'session_SIM00001' && (la.waiting[0] || {}).owner === 'p4-c21', JSON.stringify(la));
  }
  ok('渡し先: 答えの mail には担当の名前だけを出し、受け取り箱は ★ の 1 行で統括へ知らせる（直送の値は出さない）', t.includes('◆ 渡す先（mail/P4/a.md）: 担当 p4-c21') && t.includes('★') && !t.includes('create_trigger') && !t.includes('persistent_session_id'), t);
  { // 統括へ知らせる 1 行（v1.48.0）: 渡す先のスレッドと「そのまま渡す」まで書く
    { const mF = { file: 'mail/P4/f.md', status: 'read', kind: 'ask', from: 'P3', title: '依頼 f', read_at: '2026-12-08T00:59:00Z', handed: '', thread: 'cmsg_P3QA', for: 'P4-C21' }; const dF = A.directOf(mF, 'P4', { approvals: ap, threads: th([]), registry: reg }); const lF = A.leadLine('P4', [{ ...mF, direct: dF }]);
      ok('統括へ: 依頼の頭に担当（for）があれば、その担当のスレッドを渡す先に書く（送り主側の thread は書かない）', dF.to?.id === 'p4-c21' && lF.includes('（渡す先 cmsg_AAA）') && !lF.includes('cmsg_P3QA'), JSON.stringify(dF) + lF); }
    const l2 = A.leadLine('P2', [{ from: 'P3', kind: 'ask', title: '依頼 w', thread: 'cmsg_P3QA', direct: { dest: 'cmsg_P3QA' } }]);
    ok('統括へ: ほかの P からの依頼の thread（送り主側のスレッド）は渡す先に書かない', !l2.includes('cmsg_P3QA') && !l2.includes('渡す先'), l2);
    const l1 = A.leadLine('P3', [{ from: 'P1', kind: 'reply', title: '返事: x', thread: 'cmsg_QA1' }, { from: 'secretary', title: 'y', direct: { dest: 'cmsg_BBB' } }]); const l0 = A.leadLine('P3', [{ from: 'P0', title: 'z' }]);
    ok('統括へ: 1 行に渡す先のスレッドと「そのまま渡す・返事も渡す」が入る（渡す先が分からない mail だけなら今までの 1 行）', l1.startsWith('統括へ（事務連絡）: P3 に P1から「返事: x」（渡す先 cmsg_QA1）、秘書から「y」（渡す先 cmsg_BBB）。') && l1.includes('そのまま渡す（返事・知らせも）') && l0 === '統括へ（事務連絡）: P3 に P0から「z」。' && l1.length < 115, l1 + l0);
    ok('統括へ: 答えの mail は、担当のステータスの URL から渡す先のスレッドを引いて 1 行に書く', t.includes('（渡す先 cmsg_AAA）'), t);
  }
  { // 渡す道具の無い回の中継（v1.47.0）: 起動用 URL で起きた回は渡さず、続きの受け取り箱を 1 回だけの予約で起こす
    const bR = A.inboxOf('P4', { now, approvals: ap, threads: th([]), registry: reg, mail: mail('') }); bR.relay = true; const tR = inboxText(bR);
    ok('中継: 渡す道具の無い回の一覧には「必ず渡す」「★」「渡す先」を出さない', !tR.includes('必ず渡す') && !tR.includes('★') && !tR.includes('◆ 渡す先'), tR);
    const rt = A.relayText('P4', 2, 'session_INBOX001'); const rt0 = A.relayText('P4', 1, '');
    ok('中継: 予約の手順に続きの受け取り箱のセッション・1 回だけ・--no-relay が入る（分からなければ list_triggers で引く）', rt.includes('create_trigger') && rt.includes('session_INBOX001') && rt.includes('run_once_at') && rt.includes('--no-relay') && rt0.includes('list_triggers で、名前に「P4 inbox」'), rt + rt0);
    ok('中継: 中継に入るのは --relay を付けた回だけ（置き場所の有無では見分けない。起こされた回は予約の道具も持たないため・--no-relay が勝つ）', A.relayMode({ argv: ['--mark', '--relay'], env: { TAZUNA_NO_GH: '1' }, mounts: [true] }) && !A.relayMode({ argv: ['--mark'], env: {}, mounts: [false, false] }) && !A.relayMode({ argv: ['--mark', '--no-relay', '--relay'] }) && !A.relayMode({ argv: ['--relay'] }) && !A.relayMode({ argv: [] }));
    const t0 = '2026-12-10T02:00:00Z'; const pend = A.relayPending([{ status: 'open', kind: 'ask', title: 'a' }, { status: 'open', kind: 'e2e', title: 'E2E e2e-1' }, { status: 'read', kind: 'ask', title: 'b', read_at: '2026-12-10T01:00:00Z' }, { status: 'read', kind: 'ask', title: 'c', read_at: '2026-12-10T01:00:00Z', handed: '2026-12-10T01:30:00Z lead', direct: { card: 'x', got: false } }, { status: 'read', kind: 'ask', title: 'd', read_at: '2026-12-10T01:00:00Z', handed: '2026-12-10T01:55:00Z lead', direct: { card: 'y', got: false } }, { status: 'read', kind: 'ask', title: 'e', read_at: '2026-12-10T01:00:00Z', handed: '2026-12-10T01:00:00Z lead', direct: { card: 'z', got: true } }], t0).map((m) => m.title).join('');
    ok('中継: 起こす理由になるのは、読んでいない依頼・読んだまま渡していない依頼・渡して 20 分たっても担当が受け取っていない答え（試験・受け取り済みは数えない）', pend === 'abc', pend);
    ok('中継: 同じ箱を起こすのは 10 分に 1 回まで', A.relayDue('', t0) && A.relayDue('2026-12-10T01:49:00Z', t0) && !A.relayDue('2026-12-10T01:55:00Z', t0));
    const dR = mkdtempSync(join(tmpdir(), 'relay-')); mkdirSync(join(dR, 'mail', 'P4'), { recursive: true });
    writeFileSync(join(dR, 'mail', 'P4', 'q.md'), '---\nto: P4\nfrom: P3\nkind: ask\nstatus: open\nat: 2026-12-10T01:00:00Z\n---\n# 頼み\n\n本文\n');
    const mk = A.markMailRead(dR, 'P4', t0, { noHand: true, relay: t0 }); const seenR = JSON.parse(readFileSync(join(dR, 'mail', 'P4', '_seen.json'), 'utf8')); const left = readFileSync(join(dR, 'mail', 'P4', 'q.md'), 'utf8'); rmSync(dR, { recursive: true, force: true });
    ok('中継: 渡す道具の無い回は依頼に読んだ印を付けず、起こした時刻を起きた記録に残す', mk.length === 0 && seenR.relay === t0 && /^status: open$/m.test(left), JSON.stringify([mk, seenR]));
  }
  const b2 = A.inboxOf('P4', { now, approvals: ap, threads: th([]), registry: reg, mail: mail('2026-12-08T00:59:30Z p4-c21') }); const t2 = inboxText(b2);
  const b3 = A.inboxOf('P4', { now, approvals: ap, threads: th(['p4-c21-x']), registry: reg, mail: mail('2026-12-08T00:59:30Z p4-c21') });
  ok('渡し先: 渡したのに担当が answered を書いていなければ送り直しと出し、書いたら出さない', t2.includes('送り直し') && !inboxText(b3).includes('◆'), t2);
  const m4 = [{ file: 'mail/P4/c.md', status: 'read', kind: 'ask', from: 'P1', title: '頼み', read_at: '2026-12-08T00:59:00Z', handed: '', thread: '' }];
  const t4 = inboxText(A.inboxOf('P4', { now, approvals: ap, threads: th([]), registry: reg, mail: m4 }));
  ok('渡し先: 依頼・相談には担当を出さず、★ の 1 行で統括へ', !t4.includes('◆') && t4.includes('★') && t4.includes('P1から「頼み」'), t4);
  const o5 = { approvals: ap, threads: th([]), merged: [] };
  ok('止まり: 渡して 20 分たっても担当が answered を書かなければ「答えを担当が受け取っていない」', A.answerUngot(mail('2026-12-08T00:30:00Z p4-c21')[0], o5, now) && !A.answerUngot(mail('2026-12-08T00:50:00Z p4-c21')[0], o5, now) && !A.answerUngot(mail('2026-12-08T00:30:00Z p4-c21')[0], { ...o5, threads: th(['p4-c21-x']) }, now) && A.LAPSE.ungot.length > 0);
  const d = mkdtempSync(join(tmpdir(), 'direct-')); mkdirSync(join(d, 'mail', 'P4'), { recursive: true });
  writeFileSync(join(d, 'mail', 'P4', 'a.md'), '---\nto: P4\nfrom: P0\nkind: ask\nstatus: read\nread_at: 2026-12-08T00:59:00Z\n---\n# ダッシュボードの答え p4-c21-x\n');
  const h1 = A.mailHand(d, 'mail/P4/a.md', 'p4-c21', '2026-12-08T01:00:00Z'); const h2 = A.mailHand(d, 'mail/P4/a.md', 'p4-c21', '2026-12-08T01:06:00Z'); const h3 = A.mailHand(d, 'mail/P4/a.md', 'p4-c21', '2026-12-08T01:06:00Z', true);
  ok('渡した印: 送り直し（--again）は時刻だけ書き直し、付けなければ今までどおり変えない', !h1.already && h2.already && h3.again && readFileSync(join(d, 'mail', 'P4', 'a.md'), 'utf8').includes('handed: 2026-12-08T01:06:00Z p4-c21') && !readFileSync(join(d, 'mail', 'P4', 'a.md'), 'utf8').includes('01:00:00Z'));
  rmSync(d, { recursive: true, force: true });
}


// 新しいプロジェクトを足す（add-project・2026-12-08 new_project_20261208）
{
  const { addProjectEdits, addProjectCheck } = await import('../bin/auto.mjs');
  const base = { registry: JSON.stringify({ projects: [{ code: 'P0', name: 'ops', threads: [] }] }, null, 2) + '\n',
    room: '{\n  "pr_owners": [\n    { "project": "P0", "paths": ["a/**"] }\n  ],\n  "title": "x"\n}\n', fire: '{\n  "P0": "trig_a"\n}\n', primer: '| 番号 | 名前 |\n|---|---|\n| P0 | 運用 | 回す |\n' };
  const r = addProjectEdits(base, { P: 'p5', name: 'ra-kas', label: 'RA・KAS', paths: ['k/**'], trigger: 'trig_b' });
  ok('add-project: 登録を一度に書く', r.P === 'P5' && JSON.parse(r.out.registry).projects[1].threads[0].rules.merge_without_asking.length === 0 && JSON.parse(r.out.room).pr_owners[1].project === 'P5' && JSON.parse(r.out.fire).P5 === 'trig_b' && /\| P5 \| RA・KAS \|/.test(r.out.primer));
  ok('add-project: 既にある番号は止める', addProjectEdits({ registry: r.out.registry }, { P: 'P5', name: 'x', label: 'x' }).err?.length === 1);
  const files = [['registry', 'r'], ['room', 'o'], ['fire', 'f'], ['primer', 'p'], ['keep', 'mail/P5/.keep']];
  ok('add-project --check: 足すだけは通す', addProjectCheck(base, { registry: r.out.registry, room: r.out.room, fire: r.out.fire, primer: r.out.primer }, files).length === 0);
  const wide = JSON.parse(r.out.registry); wide.projects[1].threads[0].rules.merge_without_asking = ['**'];
  ok('add-project --check: 任せる範囲を広げたら止める', addProjectCheck(base, { registry: JSON.stringify(wide) }, [['registry', 'r']]).length > 0);
  ok('add-project --check: 既にある持ち場を変えたら止める', addProjectCheck(base, { registry: r.out.registry, room: r.out.room.replace('a/**', 'b/**') }, [['registry', 'r'], ['room', 'o']]).length > 0);
  ok('add-project --check: 登録済みの P の受け取り箱の id だけを後から足すのは通す', addProjectCheck({ ...base, registry: r.out.registry }, { fire: r.out.fire }, [['fire', 'f']]).length === 0);
  ok('add-project --check: registry に無い P の id は止める', addProjectCheck(base, { fire: '{"P0":"trig_a","P9":"trig_z"}' }, [['fire', 'f']]).length > 0);
  ok('add-project --check: 既にある id を替えたら止める', addProjectCheck({ ...base, registry: r.out.registry }, { fire: '{"P0":"trig_x","P5":"trig_b"}' }, [['fire', 'f']]).length > 0);
  ok('add-project --check: 置き場所でないファイルは止める', addProjectCheck(base, { registry: r.out.registry }, [['registry', 'r'], ['other', 'x.md']]).length > 0);
}

{ // hub 当番が get_session の結果から全スレッドの状態を写す（2026-12-09 live_session_20261209-02）
  const now = '2026-12-09T01:00:00Z';
  const pages = [{ ccr: { id: 'session_aaa1', title: 'P1-10 仕組み', origin: 'claude-in-hearth', updated_at: '2026-12-08T16:48:00Z', status_bucket: 'SESSION_STATUS_BUCKET_BLOCKED', post_turn_summary: { needs_action: '「差し替えてよい」で承認' } } },
    { ccr: { id: 'session_bbb2', title: '登録に無い', origin: 'claude-in-hearth', updated_at: '2026-12-09T00:30:00Z', status_bucket: 'SESSION_STATUS_BUCKET_WORKING' } },
    { ccr: { id: 'session_ccc3', title: '手元の', origin: 'desktop_app', updated_at: '2026-12-09T00:59:00Z', status_bucket: 'SESSION_STATUS_BUCKET_BLOCKED' } },
    { ccr: { id: 'session_ddd4', title: '古い', origin: 'claude-in-hearth', updated_at: '2026-11-01T00:00:00Z', status_bucket: 'SESSION_STATUS_BUCKET_BLOCKED' } }];
  const th = { list: [{ id: 'p1-10', role: '仕組み', updated: '2026-12-08', waiting: '', session: 'session_aaa1', url: 'https://claude.ai/code/project/chan_P1?thread=cmsg_p1ten' }, { id: 'p1-11', role: 'x', updated: '2026-12-09', waiting: '' }, { id: 'p1-12', role: 'y', updated: '2026-11-01', waiting: '', session: 'session_zzz' }] };
  const st = liveSession(pages, sessionKeys(th, {}), now);
  ok('live-session: 登録のあるスレッドは thread の id・無いものはセッションの id と URL・手元のセッションと 7 日より古いものは写さない・何を押すかを写す', st.live.cmsg_p1ten === 'blocked' && st.live_info.cmsg_p1ten.need === '「差し替えてよい」で承認' && st.live.session_bbb2 === 'blocked' && st.live_info.session_bbb2.stalled === true && st.live_info.session_bbb2.url === 'https://claude.ai/code/session_bbb2' && !st.live.session_ccc3 && !st.live.session_ddd4 && !lintThread(st, 'threads/hub-live.json').length, JSON.stringify(st));
  const tg = liveTargets(th, '2026-12-09');
  ok('live-targets: 7 日以内のステータスの session だけ・session の無いものは missing', tg.sessions.join() === 'session_aaa1' && tg.missing.join() === 'p1-11', JSON.stringify(tg));
  ok('人待ちの文: 何を押すかがあればそれ', liveWaitText({ need: 'A で承認' }) === '何を押すか: A で承認' && /Allow/.test(liveWaitText({ stalled: true })));
}

{ // 許可待ちの印（統括 → 受け取り箱 → live-mark）と、同じ日は写した時刻の新しい方が勝つ
  const m = liveMark({}, 'P1', 'cmsg_p1perm', { title: 'P1-10 仕組み', need: '指示文の変更の許可' }, '2026-12-09T01:00:00Z');
  const m2 = liveMark(m, 'P1', 'cmsg_p1two', { title: 'b' }, '2026-12-10T02:00:00Z');
  ok('live-mark: 印を付け、24 時間より古い印は消す', m.live.cmsg_p1perm === 'blocked' && m.live_info.cmsg_p1perm.need === '指示文の変更の許可' && !lintThread(m, 'threads/p1-wait.json').length && !m2.live.cmsg_p1perm && m2.live.cmsg_p1two === 'blocked', JSON.stringify(m2));
  const later = { list: [{ id: 'hub-live', updated: '2026-12-09', live: { cmsg_p1perm: 'working' }, live_at: '2026-12-09T02:00' }, { id: 'p1-wait', updated: '2026-12-09', live: m.live, live_info: m.live_info, live_at: m.live_at }] };
  const before = { list: [{ id: 'hub-live', updated: '2026-12-09', live: { cmsg_p1perm: 'working' }, live_at: '2026-12-09T00:30' }, { id: 'p1-wait', updated: '2026-12-09', live: m.live, live_info: m.live_info, live_at: m.live_at }] };
  ok('写し: 同じ日は時刻の新しい方が勝つ（許可が済んだ後の毎時の写しで印が外れる）', loadLive(join(tmpdir(), 'none-mark'), later).threads.cmsg_p1perm === 'working' && loadLive(join(tmpdir(), 'none-mark'), before).threads.cmsg_p1perm === 'blocked');
}

{ // 基準図の変わる箱は橙で塗る（計画シートの今と案・カードの詳しく）
  const g = baseFig({ nodes: [{ id: 'a', label: 'A', style: { accent: true } }, { id: 'b', label: 'B' }], edges: [] }, ['b'], { labels: { b: 'B\n変わる' }, edges: [{ from: 'a', to: 'b', label: '読む' }] });
  ok('基準図の変わる箱だけ橙・前の印は消す・足した線は橙', g.nodes[1].style.fill === FOCUS_STYLE.fill && !g.nodes[0].style.accent && !g.nodes[0].style.fill && g.nodes[1].label === 'B\n変わる' && g.edges.length === 1, JSON.stringify(g));
}

{ // カードの文の型: 詳しくは brief の 3 段・内部の言葉を出さない（この日より後のカードだけ）
  const base = { id: 'p1-x', from: 'P1 lead', ask: '受け取り箱の手順を 1 段足してよいか', options: ['足してよい', '足さない'], since: '2026-12-09', state: 'waiting' };
  const bad1 = lintApproval({ ...base, detail: '- 足す 1 段は create_trigger を呼ぶ' }); const bad2 = lintApproval({ ...base, brief: { now: ['出力に「◆ 直送」が出る'], issue: ['届かない'], plan: ['足す'] } });
  const good = lintApproval({ ...base, brief: { now: ['答えは統括が担当へ渡している'], issue: ['統括が止まると届かない'], plan: ['受け取り箱が担当へ直接渡す'] } }); const old = lintApproval({ ...base, since: '2026-12-08', detail: 'create_trigger' });
  ok('カードの文: 詳しくが brief でない・内部の言葉があるカードは ✗、普通の言葉の 3 段は通り、前からあるカードは見ない', bad1.some((x) => /brief/.test(x)) && bad1.some((x) => /create_trigger/.test(x)) && bad2.some((x) => /◆/.test(x)) && !good.length && !old.length, JSON.stringify([bad1, bad2, good, old]));
}

{ // 出した依頼の取り下げ: 案件の名前で引いて、済んでいない依頼の箱へ取り下げを置く
  const A = await import('../bin/auto.mjs'); const d = mkdtempSync(join(tmpdir(), 'wd-'));
  const f1 = mailAdd(d, 'P1', { from: 'P3', title: '1 段を足す', body: 'x', now: '2026-12-08T01:00:00Z', extra: { topic: 'direct-answer' } }); mailAdd(d, 'P2', { from: 'P3', title: '別の件', body: 'x', now: '2026-12-08T01:00:00Z', extra: { topic: 'other' } });
  const s0 = A.sentAsks(d, 'P3'); const w = A.mailWithdraw(d, 'P3', 'direct-answer', '届かないと分かった', '2026-12-08T02:00:00Z'); const s1 = A.sentAsks(d, 'P3');
  const got = loadMail(d, 'P1').find((m) => m.withdraws); const txt = inboxText({ ...A.inboxOf('P1', { now: '2026-12-08T02:01:00Z', approvals: { waiting: [], decided: [] }, threads: { list: [] }, registry: { projects: [] }, mail: loadMail(d, 'P1') }), sent: s0 });
  ok('取り下げ: 案件の名前で済んでいない依頼を引き、同じ箱へ取り下げを置く（2 度は置かない・受けた側と出した側の一覧に出る）', s0.length === 2 && w.length === 1 && got && got.withdraws === f1 && s1.length === 1 && s1[0].topic === 'other' && !A.mailWithdraw(d, 'P3', 'direct-answer', 'x').length && txt.includes('✂ 取り下げ') && txt.includes('自分が出して、まだ済んでいない依頼 2 件') && txt.includes('mail-withdraw'), txt);
  rmSync(d, { recursive: true, force: true });
}

{ // 自分で自分を修正する仕組み（2026-12-08 QA）: 閉じる答えは決まった・IDEA の重複と担当なし・受け取り済みは渡し済み・基準の数え方
  const A = await import('../bin/auto.mjs');
  const card = { id: 'c1', pr: 10, since: '2026-12-07' }; const ans = (v) => ({ inChat: { c1: '2026-12-08' }, chat: { c1: v }, recs: {} });
  const fin = (v) => A.cardSignal(card, ans(v), new Set()).steps.pop()[1];
  ok('カード: チャットで「閉じる・取り下げ」と答えた PR のカードは決まった、「マージする」はマージまで待つ', fin('マージせず閉じる') === '済み' && fin('取り下げ（#10 は閉じた）') === '済み' && fin('マージする') === '');
  const d = mkdtempSync(join(tmpdir(), 'qa-')); const note = (n, st, to = '') => { mkdirSync(join(d, 'ideas', n), { recursive: true }); writeFileSync(join(d, 'ideas', n, 'note.md'), `---\nstatus: ${st}\ntaken_by: ""\nfrom: secretary\n${to}at: 2026-12-08T00:00:00Z\ntohub: T1\n---\n# 題\n`); };
  note('2026-12-08_090000', 'new'); note('2026-12-08_090100', 'taken'); const ideas = A.loadIdeas(d);
  ok('IDEA: 同じ伝言から 2 件できたら進んだ方だけを出す', ideas.length === 1 && ideas[0].status === 'taken');
  const lap = (now) => A.audit({ now, ideas: [{ name: 'x', title: '題', status: 'new', at: '2026-12-08T00:00:00Z', date: '2026-12-08', to: '' }] }).filter((x) => x.kind === 'idea').length;
  ok('IDEA: 担当が決まらないまま 6 時間で System Issues に出る', lap('2026-12-08T05:00:00Z') === 0 && lap('2026-12-08T07:00:00Z') === 1);
  const rec = { path: 'docs/reviews/replies/s1_20261208/20261208T000000Z_reply.md', at: '2026-12-08T00:00:00Z', seen: '2026-12-08T00:10:00Z' };
  const un = (got) => A.audit({ now: '2026-12-08T12:00:00Z', patrol: { last_run: '2026-12-08T11:59:00Z', records: [rec] }, approvals: { waiting: [{ id: 's1-sheet', sheet: 'https://x/review/sheets/s1_20261208.html', since: '2026-12-08' }], decided: [] }, answered: { cards: {}, sheets: {}, chat: {}, recs: {}, inChat: got } }).filter((x) => x.kind === 'unhanded').length;
  ok('渡し忘れ: 担当が受け取った（answered に書いた）計画シートの回答は「渡していない」に数えない', un({}) === 1 && un({ 's1-sheet': '2026-12-08' }) === 0);
  const s1 = A.seeState(null, 0, '2026-12-08T00:00:00Z'); const s2 = A.seeState(s1.state, 0, '2026-12-09T00:00:00Z'); const s3 = A.seeState(s2.state, 0, '2026-12-09T02:00:00Z'); const s4 = A.seeState(s3.state, 2, '2026-12-09T04:00:00Z');
  ok('基準: 見える不具合 0 件が 24 時間続いたら 1 回だけ知らせ、1 件でも出たら数え直す', !s1.reached && s2.reached && !s3.reached && !!s3.state.done_at && !s4.state.green_since && !s4.state.done_at);
  const fake = () => '{"claude_code_session_id":"cse_x"}\n200'; mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'fire.json'), '{"P9":"trig_abc"}'); const env = { TAZUNA_FIRE_P9: 'k' };
  const r1 = A.ringFire(d, 'P9', { env, run: fake, gap: 10, now: 1e12 }); const r2 = A.ringFire(d, 'P9', { env, run: fake, gap: 10, now: 1e12 + 60000 }); const r3 = A.ringFire(d, 'P9', { env, run: fake, gap: 10, now: 1e12 + 11 * 60000 }); const r4 = A.ringFire(d, 'P9', { env, run: fake, now: 1e12 + 12 * 60000 });
  ok('起こし直し: 同じ受け取り箱は 10 分のうちに 2 度起こさない（通し試験と --force は起こす）', r1.result === 'ok' && r2.result === 'recent' && r3.result === 'ok' && r4.result === 'ok');
  rmSync(d, { recursive: true, force: true });
}

// ワークステーション・ローカル型（2026-12-08 別 PC で上げた結果の不具合）
{
  const L = await import('../bin/auto.mjs'); const S = await import('../bin/setup.mjs');
  const g = mkdtempSync(join(tmpdir(), 'ws-')); const d = join(g, 'hub'); mkdirSync(join(d, 'threads'), { recursive: true });
  execFileSync('git', ['init', '-q', g]);
  writeFileSync(join(d, 'setup.json'), JSON.stringify({ answers: { use: 'auto', leads: 'local', dashboard: 'workstation', wake: 'resume', secretary: 'file' } }));
  writeFileSync(join(d, 'room.json'), JSON.stringify({ page_base: 'http://ws01:9000/room/' }));
  writeFileSync(join(d, 'registry.json'), JSON.stringify({ projects: [{ id: 'p1', code: 'P1', name: 'a', threads: [{ role: '統括', code: 'P1-00' }, { role: '資料作成', code: 'P1-10' }] }, { id: 'p2', code: 'P2', name: 'b', threads: [{ role: '統括', code: 'P2-00' }, { role: '資料作成', code: 'P2-10' }] }] }));
  const app = '0b9e2f4a-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
  writeFileSync(join(d, 'threads', 'p2-00.json'), JSON.stringify({ role: '統括', updated: '2026-12-08', now: 'x', session: app, session_name: 'P2-00 b-lead' }));
  const pt = L.runPattern(d, { root: g, env: {} });
  ok('型: 手元のサーバー・アプリのセッション・GitHub 無しは local 型で、起こし方は直接・秘書はファイル・送り先は http', pt.kind === 'local' && !pt.github && pt.sessions === 'app' && pt.wake === 'send' && pt.secretary === 'file' && pt.scheme === 'http', JSON.stringify(pt));
  ok('身元: アプリのセッションの id（UUID）を受け、宛先はセッションの名前（ステータスの session_name）', L.sessionKind(app) === 'app' && L.sessionKind('session_01Abc') === 'cloud' && L.leadAppName(d, 'P2') === 'P2-00 b-lead' && L.leadAppName(d, 'P1') === '');
  const calls = []; const run = (bin, args) => { calls.push([bin, ...args]); return ''; };
  const rr = L.ringFire(d, 'P2', { run, why: 'x' });
  ok('起こし方: 起動用 URL が無ければ、使い捨ての claude --bg（Haiku）が統括のセッションへ名前で送る（--resume は使わない・写しができるだけ）', rr.result === 'ok' && rr.via === 'send' && calls[0][0] === L.claudeBin() && calls[0].includes('--bg') && !calls[0].includes('--resume') && calls[0].includes('--model') && calls[0].includes('haiku') && calls[0].includes('--allowedTools=SendMessage') && calls[0].some((x) => /宛先のセッション名「P2-00 b-lead」/.test(x)), JSON.stringify([rr, calls]));
  ok('起こし方: claude が「信頼していないフォルダ」と断ったら ok にしない（終わりの番号は 0 でも）', L.ringLocal('P2-00 b-lead', { run: () => 'Workspace not trusted. Run `claude` in /x once and accept the trust prompt, then retry.\n' }).result.startsWith('untrusted'));
  ok('起こし方: 名前の無い宛先には送らない', L.ringLocal('', { run }).result === 'noname');
  { const st = L.lintThread({ role: 'x', updated: '2026-12-08', now: 'y', session_name: 'P2-00 b-lead' }, 'p2-00'); ok('ステータス: session_name を書ける', !(st || []).some((x) => /session_name/.test(x)), JSON.stringify(st)); }
  // 名前の重なりの点検（宛先が名前なので、同じ名前・含む名前は取り違える）
  writeFileSync(join(d, 'threads', 'p2-10.json'), JSON.stringify({ role: '資料作成', updated: '2026-12-08', now: 'x', session_name: 'P2-00 b-lead (old)' }));
  ok('名前の点検: 片方がもう片方を含む名前（「…」と「… (old)」）を知らせる', L.sessionNameIssues(d).some((x) => /含む/.test(x)) && L.upgradeCheck(d, { root: g }).bad.some((x) => /含む/.test(x)), JSON.stringify(L.sessionNameIssues(d)));
  writeFileSync(join(d, 'threads', 'p2-10.json'), JSON.stringify({ role: '資料作成', updated: '2026-12-08', now: 'x', session_name: 'P2-10 b-docs' }));
  ok('名前の点検: 重ならなければ空', L.sessionNameIssues(d).length === 0, JSON.stringify(L.sessionNameIssues(d)));
  ok('起こし方: セッションの id が無い P は定期の回に任せる', L.ringFire(d, 'P1', { run }).result === 'noid');
  ok('催促の宛先: 同じ役名のスレッドが 2 つでも、番号のプロジェクトの方を選ぶ', L.placeOf({ code: 'P2-10', role: '資料作成' }, JSON.parse(readFileSync(join(d, 'registry.json'), 'utf8'))).pcode === 'P2' && L.placeOf({ role: '資料作成', from: 'P2 資料作成' }, JSON.parse(readFileSync(join(d, 'registry.json'), 'utf8'))).pcode === 'P2');
  // 答えをすぐ渡す: 押した答え → 答えの mail を担当の箱へ・担当のアプリのセッションを起こす
  mkdirSync(join(d, 'approvals'), { recursive: true });
  writeFileSync(join(d, 'approvals', 'p2-x.json'), JSON.stringify({ id: 'p2-x', from: 'P2 統括', ask: '進める？', options: ['はい', 'いいえ'], since: '2026-12-08', state: 'waiting' }));
  const calls2 = []; const res = L.applyApproval(d, '---\nlocal: 1\n---\n\n{"id":"p2-x","chose":"はい"}\n', '.local/replies/approvals/x.md', '', '2026-12-08T10:00:00Z', true);
  const dl = L.deliverLocal(d, res, { now: '2026-12-08T10:00:00Z', run: (b, a) => { calls2.push(a); return ''; } });
  ok('ダッシュボードの答え: 押したらその場で担当のプロジェクトの箱へ答えを置き、統括のアプリのセッションへ名前で送る（読んだ・渡した印つき）', dl.delivered === 'ok' && dl.name === 'P2-00 b-lead' && /^mail\/P2\//.test(dl.mail) && calls2.length === 1 && calls2[0].includes('--allowedTools=SendMessage') && /handed:/.test(readFileSync(join(d, dl.mail), 'utf8')), JSON.stringify(dl));
  // 受け口の見張り（AI ではない）: 自前の受け口が .local/replies/approvals/ に置いた答えを、まだ渡していないものだけ渡す
  writeFileSync(join(d, 'approvals', 'p2-y.json'), JSON.stringify({ id: 'p2-y', from: 'P2 統括', ask: '次も？', options: ['はい', 'いいえ'], since: '2026-12-08', state: 'waiting' }));
  mkdirSync(join(d, '.local', 'replies', 'approvals'), { recursive: true });
  writeFileSync(join(d, '.local', 'replies', 'approvals', '20261208T101000Z_p2-y.md'), '---\nsheet: approvals\nreceived: 2026-12-08T10:10:00Z\n---\n{"id":"p2-y","chose":"はい"}\n');
  const calls3 = []; const run3 = (b, a) => { calls3.push(a); return ''; };
  const dp = L.deliverPending(d, { now: '2026-12-08T10:10:05Z', run: run3 }); const dp2 = L.deliverPending(d, { now: '2026-12-08T10:10:15Z', run: run3 });
  ok('受け口の見張り: 置かれた答えを 1 回だけ担当へ渡す（2 回目は渡さない）', dp.length === 1 && dp[0].ok && dp[0].delivered === 'ok' && dp2.length === 0 && calls3.length === 1, JSON.stringify([dp, dp2]));
  // 試しの宛先 0 件・設定が無くても指示文を照らす・消えたコマンド
  ok('試し: 起動用 URL の設定が無ければ登録の全プロジェクトを宛先にする', JSON.stringify(L.e2eStart(d, { run: 'e2e-ws1', now: '2026-12-08T10:00:00Z' }).files.filter((f) => /^mail\/P\d\//.test(f)).map((f) => f.split('/')[1])) === '["P1","P2"]');
  { const e = mkdtempSync(join(tmpdir(), 'ws0-')); let threw = false; try { L.e2eStart(e, { run: 'e2e-0' }); } catch { threw = true; } ok('試し: 宛先が 0 件なら始めない', threw); }
  const ck = L.e2eCheck(d, { triggers: [{ name: '[Scheduled] P2 inbox', prompt: 'node .claude/skills/tazuna-auto/bin/auto.mjs watch P2 を回す' }], root: g });
  ok('点検: 起動用 URL の設定が無くても、渡した指示文を照らし、無くなったコマンドを見つける', !ck.ok && ck.bad.some((x) => /無くなったコマンド「auto\.mjs watch」/.test(x)) && !ck.bad.some((x) => /fire\.json が無い/.test(x)), JSON.stringify(ck.bad));
  mkdirSync(join(d, 'ops'), { recursive: true }); writeFileSync(join(d, 'ops', 'inbox.md'), '1. `node auto.mjs watch P1` を回す\n');
  writeFileSync(join(g, 'CLAUDE.md'), '# x\n\n### 決まり A\n本文\n\n### 決まり A\n本文\n');
  const uc = L.upgradeCheck(d, { root: g });
  ok('上げた後の点検: 手順書の無くなったコマンドと、同じ節が 2 つ並ぶのを知らせる', uc.bad.some((x) => /ops\/inbox\.md: 無くなったコマンド「auto\.mjs watch」/.test(x)) && uc.bad.some((x) => /同じ節「決まり A」/.test(x)), JSON.stringify(uc.bad));
  // 送り先は URL の書き方に合わせる
  const sent = []; L.e2ePress('e2e-ws1', { host: L.e2eOrigin(d), run: (b, a) => { sent.push(a.find((x) => /api\/reply/.test(x))); return 'x\n200'; } });
  ok('試し: ダッシュボードを押す送り先は http の手元のサーバーにも合わせる', sent[0] === 'http://ws01:9000/api/reply?e2e=test-e2e-ws1', sent[0]);
  // 秘書がファイル: to-hub/ に置いた伝言を写し、台帳.md で届いたかを見る
  mkdirSync(join(d, 'secretary', 'to-hub'), { recursive: true });
  const th = L.e2eTohub('e2e-ws1', 'P2', {}, d); const cp = L.tohubCopy(d, { env: {}, now: '2026-12-08T10:05:00Z' });
  writeFileSync(join(d, 'secretary', '台帳.md'), '連絡: E2E e2e-ws1\n');
  ok('秘書の試し: 作業場所のファイルで伝言を置き・写し・台帳で確かめる（Drive も GitHub も無し）', th.result === 'ok' && cp.copied.length === 1 && /^mail\/P2\//.test(cp.copied[0]) && typeof L.e2eLedgerHas('e2e-ws1', {}, d) === 'string' && L.e2eLedgerHas('e2e-ws1', {}, d) !== '' && L.tohubCopy(d, { env: {} }).copied.length === 0, JSON.stringify([th, cp]));
  // リモートが無い git: 手元の変更を見る
  const due = L.e2eDue(d, { root: g });
  ok('回し忘れ: リモートが無い git でも落ちずに、手元の変更を見る', Array.isArray(due.commits) && due.commits.some((x) => /手元/.test(x)), JSON.stringify(due));
  // 立ち上げ: 人が書いた URL は残す・前の版の節は消す
  ok('立ち上げ: 人が書いた URL（受け口の前の入口）は書き換えない', S.setupLikeUrl('http://ws01:9000/room/', { name: 'ws01' }) && !S.setupLikeUrl('https://gate.example/tazuna/room/') && !S.setupLikeUrl('http://gate:80/tazuna/room/'));
  const dd = S.dedupeSections('### 古い名前\n- 同じ本文の 1 行目です\n- 同じ本文の 2 行目です\n\n### 新しい名前\n- 同じ本文の 1 行目です\n- 同じ本文の 2 行目です\n- 足した行です\n', { keep: ['新しい名前'] });
  ok('立ち上げ: 名前の変わった前の版の節（本文がほぼ同じ）を消し、今の版の節を残す', dd.removed.join() === '古い名前' && /### 新しい名前/.test(dd.text) && !/### 古い名前/.test(dd.text));
  // 間隔なし: 起こす仕組みを置かない案件は「起きていない」を出さない
  ok('案件: keep_going.waker: none は起床を予約せず、条件の検査も通る', L.wakePlan({ every_hours: 1, per_day: 8, waker: 'none' }, [], '2026-12-08T00:00:00Z').book === false && !L.lint(L.parseBrief('goal: g\nout_of_scope: []\ngood_answer: []\nbudget: { plans: 3, rounds: 2, days: 30 }\nmerge_without_asking: []\nalways_ask: []\nreport: { entry: out/index.md, forms: [doc] }\nkeep_going: { every_hours: 1, per_day: 8, notice_hours: 2, explainer: own, waker: none }\nenabled: true\n'), { questions: [] }, { started: '2026-12-08', round: 0, plans_used: [], merges: [] }, '2026-12-08').errors.some((x) => /waker/.test(x)));
  rmSync(g, { recursive: true, force: true });
}

// 成果物の欄の最終版（2026-12-09）: scan の下で src に載らないフォルダ＝古い版・src が無い＝リンク切れ
{
  const root = mkdtempSync(join(tmpdir(), 'stale-')); const hub = join(root, 'hub');
  mkdirSync(join(root, 'reports', 'a_new'), { recursive: true }); mkdirSync(join(root, 'reports', 'a_old'), { recursive: true }); mkdirSync(hub, { recursive: true });
  writeFileSync(join(hub, 'room.json'), JSON.stringify({ sections: [{ title: 'R', scan: 'reports/*', links: [{ label: 'n', href: 'x', src: 'reports/a_new/interactive' }, { label: 'g', href: 'y', src: 'tools/gone' }] }] }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const { staleOutputsOf } = await import('../bin/auto.mjs');
  const st = staleOutputsOf(hub);
  ok('staleOutputs: 載っていない古い版を出す', st.some((x) => x.path === 'reports/a_old' && x.why === 'old') && !st.some((x) => x.path === 'reports/a_new'), JSON.stringify(st));
  ok('staleOutputs: 最終版のフォルダが無いのを出す', st.some((x) => x.path === 'tools/gone' && x.why === 'missing'), JSON.stringify(st));
  ok('staleOutputs: audit に出る', audit({ staleOutputs: st, today: '2026-12-09' }).some((x) => x.kind === 'staleout'));
  rmSync(root, { recursive: true, force: true });
}

{ // 2026-12-09: 長い状態文で役が消える・閉じた PR の人待ち・答えの渡し先（カードのスレッド）
  const d = mkdtempSync(join(tmpdir(), 'zero-')); mkdirSync(join(d, 'threads'), { recursive: true });
  writeFileSync(join(d, 'threads', 'p0-30.json'), JSON.stringify({ role: 'ops-check', updated: '2026-12-09', now: 'あ'.repeat(276), next: '1 行目\n2 行目' }));
  const th = loadThreads(d); const strict = loadThreads(d, { strict: true });
  ok('ステータス: 長い now は読むときに 200 字へ畳み、役を落とさない', th.errors.length === 0 && th.list.length === 1 && th.list[0].now.length === 200 && th.list[0].next === '1 行目 2 行目' && th.long.length === 2, JSON.stringify(th));
  ok('ステータス: 書く側の検査（strict）は長い now を今までどおり止める', strict.errors.length >= 1 && strict.list.length === 0);
  const rg = { projects: [{ code: 'P2', name: 'P2', threads: [{ code: 'P2-00', role: 'P2 統括', url: '' }] }] };
  const ths = { list: [{ id: 'p2-00', role: 'P2 統括', updated: '2026-12-09', now: 'x', waiting: 'PR #4253 のマージをオーナーが OK するか', answered: [] }] };
  const ap = { waiting: [], decided: [], errors: [] };
  const prs = (ns) => { const a = []; Object.defineProperty(a, 'allOpen', { value: new Set(ns) }); return a; };
  ok('カードの無い人待ち: 挙げた PR がもう開いていなければ出さない', threadWaits({ today: '2026-12-09', approvals: ap, registry: rg, threads: ths, openPrs: prs([10]) }).length === 0);
  ok('カードの無い人待ち: PR がまだ開いていれば出す・一覧を取れなかった回も出す', threadWaits({ today: '2026-12-09', approvals: ap, registry: rg, threads: ths, openPrs: prs([4253]) }).length === 1 && threadWaits({ today: '2026-12-09', approvals: ap, registry: rg, threads: ths, openPrs: [] }).length === 1);
  const txt = inboxText({ project: 'P1', answers: [], ideas: [], turn: [], mail: [{ file: 'mail/P1/a.md', title: 'ダッシュボードの答え p1-x', from: 'P0', kind: 'ask', status: 'read', handed: '2026-12-08T23:28:48Z lead', direct: { card: 'p1-x', to: null, lead: { id: 'p1-00' }, got: false, cmsg: 'cmsg_abc123' } }] });
  ok('受け取り箱: 担当を引けない答えも、カードのスレッドを渡す先に出す', /カードを出したスレッド cmsg_abc123/.test(txt) && /送り直し/.test(txt), txt);
  { // hub 当番の写しが始まったら: 統括の古い入力待ちは信じない・session の無いステータスは決まりの日以後に書き直した分だけ
    const dl = mkdtempSync(join(tmpdir(), 'hublive-')); mkdirSync(join(dl, 'threads'), { recursive: true });
    writeFileSync(join(dl, 'threads', 'p1-00.json'), JSON.stringify({ role: 'P1 統括', updated: '2026-12-08', now: 'x', live: { bbbbbb222: 'blocked', cccccc333: 'working' }, live_at: '2026-12-08T13:30' }));
    writeFileSync(join(dl, 'threads', 'p1-wait.json'), JSON.stringify({ role: 'P1 許可待ち', updated: '2026-12-08', now: 'x', live: { dddddd444: 'blocked' }, live_at: '2026-12-08T13:30' }));
    const before = loadLive(dl, loadThreads(dl));
    writeFileSync(join(dl, 'threads', 'hub-live.json'), JSON.stringify({ role: 'スレッドの状態の写し（hub 当番）', updated: '2026-12-09', now: 'x', live: { eeeeee555: 'blocked' }, live_at: '2026-12-09T03:00' }));
    const after = loadLive(dl, loadThreads(dl));
    ok('一覧の写し: hub 当番の写しがあれば、統括が手で写した古い入力待ちは信じない（許可待ちの印は残す）', before.threads.bbbbbb222 === 'blocked' && !after.threads.bbbbbb222 && after.threads.cccccc333 === 'working' && after.threads.dddddd444 === 'blocked' && after.threads.eeeeee555 === 'blocked', JSON.stringify(after.threads));
    const tl = { list: [{ id: 'p0-30', role: 'ops-check', updated: '2026-12-09', waiting: '' }, { id: 'p2-20', role: 'a', updated: '2026-12-07', waiting: '' }, { id: 'p4-c25', role: 'b', updated: '2026-12-09', waiting: '' }, { id: 'p1-c01', role: 'c', updated: '2026-12-09', waiting: '' }] };
    const lt = liveTargets(tl, '2026-12-09', { ops: { duties: [{ thread: 'P0-30' }] }, registry: { projects: [{ code: 'P1', threads: [{ code: 'P1-C01', role: 'c', url: 'https://claude.ai/code/session_01ABCdef' }] }] } });
    ok('一覧の写し: session の無いステータスは、定期の役・古い書き直し・登録から引ける分を数えない', lt.missing.join() === 'p4-c25' && lt.sessions.join() === 'session_01ABCdef', JSON.stringify(lt));
    rmSync(dl, { recursive: true, force: true });
  }
  rmSync(d, { recursive: true, force: true });
}

{ // 2026-12-09: 読んだまま渡していない mail を起こし直す・出し直したカードの古い方は数えない
  const m1 = { project: 'P4', status: 'read', kind: 'ask', from: 'P3', title: 'x', read_at: '2026-12-09T02:05:00Z', since: '2026-12-09T02:05:00Z' };
  ok('ring: 読んだまま渡していない mail は 10 分後から起こし直す（受け取り箱が見て 30 分は待つ・6 時間まで）', ringTargets([m1], '2026-12-09T03:00:00Z', 0, { P4: '2026-12-09T02:06:00Z' }).join() === 'P4' && ringTargets([m1], '2026-12-09T02:20:00Z', 0, { P4: '2026-12-09T02:06:00Z' }).length === 0 && ringTargets([m1], '2026-12-09T09:00:00Z', 0, { P4: '2026-12-09T02:06:00Z' }).length === 0 && ringTargets([{ ...m1, handed: '2026-12-09T02:06:00Z lead' }], '2026-12-09T03:00:00Z', 0, {}).length === 0);
  const thin = { id: 'p4-x-end', from: 'P4-X', ask: 'q', since: '2026-12-09', why: ['w'] };
  const au = (w) => audit({ now: '2026-12-09T05:00:00Z', today: '2026-12-09', approvals: { waiting: w, decided: [], errors: [], thin: [thin] }, registry: { projects: [] }, threads: { list: [] } }).filter((x) => x.kind === 'thincard').length;
  ok('説明の足りないカード: 出し直したカード（-02）があれば古い方は数えない', au([]) === 1 && au([{ id: 'p4-x-end-02', from: 'P4-X', ask: 'q', since: '2026-12-09', state: 'waiting' }]) <= 1 && audit({ now: '2026-12-09T05:00:00Z', today: '2026-12-09', approvals: { waiting: [{ id: 'p4-x-end-02', from: 'P4-X', ask: 'q', since: '2026-12-08', state: 'waiting' }], decided: [], errors: [], thin: [thin] }, registry: { projects: [] }, threads: { list: [] } }).filter((x) => x.kind === 'thincard').length === 0);
}

{ // 2026-12-09 統括「同じ知らせが別々のセッションから 4 回来た」: ほかの回が読んだばかりの mail は、この回は渡さない
  const A = await import('../bin/auto.mjs');
  const mk = (x) => ({ project: 'P3', file: 'mail/P3/a.md', status: 'read', kind: 'ask', from: 'P0', title: 'スレッドで回答済 p3-x', read_at: '2026-12-09T07:22:00Z', since: '2026-12-09T07:21:00Z', ...x });
  const txt = (mail, mine, now) => A.inboxText({ project: 'P3', answers: [], ideas: [], turn: [], mail: A.markOthers(mail, mine, now), now });
  const t1 = txt([mk()], [], '2026-12-09T07:23:00Z'); const t2 = txt([mk()], ['mail/P3/a.md'], '2026-12-09T07:23:00Z'); const t3 = txt([mk()], [], '2026-12-09T07:40:00Z'); const t4 = txt([mk({ handed: '2026-12-09T07:22:30Z lead' })], [], '2026-12-09T07:23:00Z');
  ok('受け取り箱: ほかの回が読んだばかりの mail は渡さず知らせない（自分が読んだ分・10 分たった分は渡す）', t1.includes('ほかの回が受け取って渡している最中') && !t1.includes('★') && !t1.includes('必ず渡す') && t2.includes('★') && t2.includes('必ず渡す') && t3.includes('★') && !t4.includes('ほかの回'), t1);
}

{ // 2026-12-09 人「この 3 件ってなに？なんでその他？」: 鍵がセッションの id の入力待ちは、ステータスの session から持ち主を引く
  const rg = { projects: [{ code: 'P4', name: 'cad-kit', url: 'https://claude.ai/code/project/chan_P4', threads: [{ code: 'P4-C14', role: 'solidcraft-trial', label: 'P4-C14 試し' }] }] };
  const th = { list: [{ id: 'p4-c14', role: 'solidcraft-trial', updated: '2026-12-09', waiting: '', answered: ['p4-c14-old'], session: 'session_c14aaa' }, { id: 'p4-c24', role: 'P4-C24 図面の読み書きを付ける（自分で登録）', updated: '2026-12-09', waiting: '', answered: [], session: 'session_c24bbb' }] };
  const live = { threads: { session_c14aaa: 'blocked', session_c24bbb: 'blocked' }, ats: {}, src: { session_c14aaa: 'hub-live', session_c24bbb: 'hub-live' }, info: { session_c14aaa: { title: 'P4-C14 試し', need: '下書きを確かめる', url: 'https://claude.ai/code/session_c14aaa' }, session_c24bbb: { title: 'P4-C24 図面', need: 'PR をマージしてよいか', url: 'https://claude.ai/code/session_c24bbb' } } };
  const ap = { waiting: [{ id: 'p4-c14-old', from: 'P4-C14 試し', ask: '古い', state: 'waiting' }, { id: 'p4-c24-merge', from: 'P4-C24 図面の読み書きを付ける', ask: 'マージ', state: 'waiting' }], decided: [], errors: [] };
  const w = threadWaits({ today: '2026-12-09', approvals: ap, registry: rg, threads: th, live });
  ok('スレッドで待っている: セッションの id の写しは持ち主のプロジェクトに振り分け、まだ答えていないカードがある件は二重に出さない', w.length === 1 && w[0].code === 'P4-C14' && w[0].project === 'cad-kit' && /下書き/.test(w[0].waiting), JSON.stringify(w));
  { const A2 = await import('../bin/auto.mjs'); const r = A2.answerApply({ role: 'x', updated: '2026-12-08', waiting: 'マージするか（カード p3-a）', answered: ['p3-old'] }, 'p3-a', 'マージする', '2026-12-09'); const r2 = A2.answerApply({ role: 'x', waiting: '別件（カード p3-b）' }, 'p3-a', 'まだ', '2026-12-09');
    ok('answer-put: 答えを answered・answers に書き、そのカードを名指しした人待ちだけ空にする', r.answered.join() === 'p3-old,p3-a' && r.answers['p3-a'] === 'マージする' && r.waiting === '' && r.updated === '2026-12-09' && r2.waiting === '別件（カード p3-b）' && A2.answerApply(r, 'p3-a', 'マージする', '2026-12-09').answered.length === 2); }
  // 2026-12-09 人「こういうのにも回答済ボタンをだしてほしい」
  const A = await import('../bin/auto.mjs');
  const base = { today: '2026-12-09', approvals: { waiting: [], decided: [], errors: [] }, registry: rg, threads: th, live };
  const k = A.threadQKey(w[0]);
  const h0 = A.humanTurns({ ...base, now: '2026-12-09T07:00:00Z', questions: {} });
  const h1 = A.humanTurns({ ...base, now: '2026-12-09T07:30:00Z', questions: { [k]: { asks: [], confirm: { at: '2026-12-09T07:10:00Z', P: 'P4' } } } });
  const h2 = A.humanTurns({ ...base, now: '2026-12-09T20:00:00Z', questions: { [k]: { asks: [], confirm: { at: '2026-12-09T07:10:00Z', P: 'P4' } } } });
  const c14 = (xs) => xs.filter((x) => x.w.code === 'P4-C14').length;
  ok('回答済（スレッドで待っている）: 押したら 12 時間は数から外して確認中に畳み、過ぎてもまだ待っていれば元に戻る', k === 'thread-P4-C14' && c14(h0.elsewhere) === 1 && c14(h1.elsewhere) === 0 && c14(h1.confirming) === 1 && h1.n === h0.n - 1 && c14(h2.elsewhere) === 1 && c14(h2.confirming) === 0, JSON.stringify([h0.n, h1.n, h2.n]));
  const r0 = renderRoom([], { approve: true, board: true }, { ...base, now: '2026-12-09T07:00:00Z', questions: {} });
  const r1 = renderRoom([], { approve: true, board: true }, { ...base, now: '2026-12-09T07:30:00Z', questions: { [k]: { asks: [], confirm: { at: '2026-12-09T07:10:00Z', P: 'P4' } } } });
  const seg = r0.slice(r0.indexOf('data-q="thread-P4-C14"')); 
  ok('回答済（スレッドで待っている）: 行に回答済ボタンが出て、押した後は確認中の行になる', r0.includes('data-q="thread-P4-C14"') && seg.slice(0, 1500).includes('class="qa-done"') && r1.includes('data-elsewhere="thread-confirming"') && !r1.includes('<b>スレッドで待っている</b>: 下書き'), '');
  { const d2 = mkdtempSync(join(tmpdir(), 'thdone-')); mkdirSync(join(d2, 'mail', 'P4'), { recursive: true });
    const m = A.questionMail(d2, 'replies/questions/20261209T071000Z_thread-P4-C14.md', `---\nsheet: questions\n---\n\n${JSON.stringify({ key: 'thread-P4-C14', question: 'スレッドで回答済', done: true, ask: '下書きを確かめる', owner: 'P4-C14', thread: 'https://claude.ai/code/project/chan_P4?thread=cmsg_c14' })}\n`, { now: '2026-12-09T07:10:00Z', registry: rg, approvals: base.approvals });
    const t = m ? readFileSync(join(d2, m), 'utf8') : '';
    ok('回答済（スレッドで待っている）: 担当の箱へ「答えを確かめて waiting を空に」を置く', /^mail\/P4\//.test(m) && t.includes('confirm: 1') && t.includes('qkey: thread-P4-C14') && t.includes('waiting を空に'), m + t.slice(0, 200));
    ok('回答済（スレッドで待っている）: 置いた mail から確認中として読む', A.loadQuestions(d2, { list: [] })['thread-P4-C14']?.confirm?.at === '2026-12-09T07:10:00Z'); }
}

// 1 台完結の PC（Windows・リモートなし・2026-12-09）
{
  const L = await import('../bin/auto.mjs'); const S = await import('../bin/setup.mjs');
  const g = mkdtempSync(join(tmpdir(), 'one-')); const d = join(g, 'hub'); mkdirSync(join(d, 'mail', 'P1'), { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', g, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } });
  git('init', '-q'); writeFileSync(join(d, 'mail', 'P1', 'a.md'), '---\nstatus: open\n---\n# a\n'); git('add', '-A'); git('commit', '-q', '-m', 'x');
  writeFileSync(join(d, 'mail', 'P1', 'b.md'), 'new\n'); writeFileSync(join(d, 'mail', 'P1', 'a.md'), '---\nstatus: read\n---\n# a\n');
  const gb = L.gitBase(g);
  ok('基準: origin/main が無ければ手元の HEAD とまだコミットしていない変更（足したファイルも）を見る（例外で止まらない）', gb.local && gb.ref === 'HEAD' && gb.lines().some((l) => /^M\thub\/mail\/P1\/a\.md$/.test(l)) && gb.lines().some((l) => /^A\thub\/mail\/P1\/b\.md$/.test(l)) && /status: open/.test(gb.show('hub/mail/P1/a.md')), JSON.stringify(gb.lines()));
  { let rc = 0; try { execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '../bin/auto.mjs'), 'mail-close', '--dir', d], { cwd: g, stdio: 'pipe' }); } catch (e) { rc = e.status; } ok('mail-close: リモートの無い git でも例外で止まらず、点検の結果（0 か 1）で終わる', rc === 0 || rc === 1, String(rc)); }
  { let rc = 0; try { execFileSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '../bin/auto.mjs'), 'add-project', '--check', '--dir', d], { cwd: g, stdio: 'pipe' }); } catch (e) { rc = e.status; } ok('add-project --check: リモートの無い git でも例外で止まらない', rc === 0 || rc === 1, String(rc)); }
  // 持ち運び: スクリプトの場所は fileURLToPath で取る（Windows では URL の pathname が /C:/… になる）
  { const src = [readFileSync(fileURLToPath(import.meta.url), 'utf8'), readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../bin/auto.mjs'), 'utf8'), readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../bin/setup.mjs'), 'utf8')].join('\n');
    ok('持ち運び: import.meta.url の pathname でパスを作らない（Windows で /C:/… になる）', !/new URL\(import\.meta\.url\)\.pathname|`file:\/\/\$\{process\.argv\[1\]\}`/.test(src.replace(/ok\('持ち運び[^\n]*\n/, ''))); }
  // アプリのスレッド一覧の状態
  const lp = L.livePut({}, [{ thread_id: 'abc123456', state: 'idle' }, { thread_id: 'def123456', state: 'running', last_activity_at: '2026-12-09T09:59:00Z' }, { thread_id: 'ghi123456', state: 'requires_action' }], '2026-12-09T10:00:00Z');
  ok('live-put: アプリの状態（idle・running・入力待ち）を受ける', lp.status.live.abc123456 === 'done' && lp.status.live.def123456 === 'working' && lp.status.live.ghi123456 === 'blocked', JSON.stringify(lp.status.live));
  // 常駐の役
  writeFileSync(join(d, 'operations.json'), JSON.stringify({ projects: [{ code: 'P0', name: 'ops' }], duties: [{ id: 'serve', project: 'P0', thread: 'x', role: 'dashboard-server', resident: true, prompt: 'ops/serve.md', what: 'ダッシュボードのサーバー' }] }));
  const ops = L.loadOps(d);
  ok('operations.json: 時刻の無い常駐の役（resident: true）を書け、定期実行の点検では探さない', !ops.errors.length && ops.duties[0].resident && L.cronText(ops.duties[0].cron) === '常駐（時刻なし）' && !L.triggerCheck(ops, [], ['P0']).ng.some((x) => /dashboard-server/.test(x)), JSON.stringify([ops.errors, L.triggerCheck(ops, [], ['P0']).ng]));
  // ステータスの card・統括の名前
  ok('ステータス: card を書いたら、どこに書く項目かを示す', L.lintThread({ role: 'P1 lead', updated: '2026-12-09', now: 'x', card: 'p1-a' }, 'p1-00').some((x) => /approvals\/<id>\.json/.test(x)));
  mkdirSync(join(d, 'threads'), { recursive: true });
  writeFileSync(join(d, 'threads', 'p1-00.json'), JSON.stringify({ role: '統括', updated: '2026-12-09', now: 'x' })); writeFileSync(join(d, 'threads', 'p2-00.json'), JSON.stringify({ role: '統括', updated: '2026-12-09', now: 'y' }));
  ok('ステータス: 番号のファイル（p1-00・p2-00）どうしは同じ役の名前でも誤りにしない', L.loadThreads(d).errors.length === 0 && L.loadThreads(d).list.length === 2, JSON.stringify(L.loadThreads(d).errors));
  ok('登録: 立ち上げが書く統括の名前にプロジェクトの番号が入る', S.registryFor({ roles: 'lead' }, null).registry.projects[0].threads[0].role === 'P1 lead' && S.registryFor({ roles: 'lead' }, null).registry.projects[0].threads[0].label === 'P1 統括');
  // 入れ物を作業フォルダにした定期実行
  const uc = L.upgradeCheck(d, { root: g, triggers: [{ name: '[Scheduled] P0 inbox', prompt: 'x', cwd: 'C:\\Users\\a\\tazuna-pkg' }] });
  ok('上げた後の点検: パッケージの入れ物を作業フォルダにした定期実行を知らせる', uc.bad.some((x) => /入れ物/.test(x)), JSON.stringify(uc.bad));
  // ログオン時に起こす・別のリポジトリ・同時コミット
  const sa = L.serveAutostart(d, { root: g, platform: 'win32', node: 'C:\\node.exe', replies: true });
  ok('サーバー: ログオン時に起こすスクリプトと登録の 1 行（Windows は schtasks）', /serve-start\.cmd$/.test(sa.file) && /cd \/d /.test(sa.text) && /watch-replies/.test(sa.text) && / serve --dir /.test(sa.text) && /schtasks \/Create \/SC ONLOGON/.test(sa.register), sa.text + sa.register);
  const other = join(g, 'other'); mkdirSync(other); writeFileSync(join(other, 'CLAUDE.md'), '# 手で書いた\n');
  const lr = L.linkRepo(other, d, '/x/.claude/skills/tazuna-auto/bin/auto.mjs', 'P2'); writeFileSync(lr.file, lr.text); const lr2 = L.linkRepo(other, d, '/x/.claude/skills/tazuna-auto/bin/auto.mjs', 'P2');
  ok('別のリポジトリ: CLAUDE.md の印の間に台帳と道具の絶対パスを書き、印の外は残す・2 回目は変えない', /# 手で書いた/.test(lr.text) && lr.text.includes(`--dir "${d}"`) && /inbox P2/.test(lr.text) && !lr2.changed);
  let n = 0; const cr = L.commitRetry(g, 'm', [], { run: () => { n++; if (n < 3) { const e = new Error('fatal: Unable to create \'x/.git/index.lock\': File exists.'); throw e; } return ''; }, wait: () => {} });
  ok('コミット: ほかのセッションが書き込み中（index.lock）なら待って入れ直す', cr.ok && cr.tries === 3, JSON.stringify(cr));
  rmSync(g, { recursive: true, force: true });
}

// 1 台完結の PC で「自動でマージしてよい」をどう読むか（2026-12-09 計画シート local_automerge_20261209 の A）
{
  const L = await import('../bin/auto.mjs'); const AUTO = join(dirname(fileURLToPath(import.meta.url)), '../bin/auto.mjs');
  const g = mkdtempSync(join(tmpdir(), 'land-')); const d = join(g, 'hub'); mkdirSync(join(d, 'threads'), { recursive: true }); mkdirSync(join(d, 'approvals')); mkdirSync(join(g, 'tools'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
  const git = (...a) => execFileSync('git', ['-C', g, ...a], { encoding: 'utf8', env }).trim();
  const land = (...a) => { try { return { rc: 0, out: execFileSync(process.execPath, [AUTO, 'land', '--dir', d, ...a], { cwd: g, encoding: 'utf8', env }) }; } catch (e) { return { rc: e.status, out: String(e.stdout) }; } };
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 't'); git('config', 'user.email', 't@x'); writeFileSync(join(g, 'tools', 'a.js'), 'x\n'); writeFileSync(join(d, 'registry.json'), '{}\n'); git('add', '-A'); git('commit', '-q', '-m', 'x');
  ok('land の種類: ステータス・カードの追加・mail・計画シートは自動、道具・カードの書き換えは人', L.landKind('hub/threads/p1-00.json', 'hub', 'M') === 'status' && L.landKind('hub/approvals/p1-a.json', 'hub', 'A') === 'card' && !L.landKind('hub/approvals/p1-a.json', 'hub', 'M') && L.landKind('hub/mail/P2/x.md', 'hub', 'A') === 'mail' && L.landKind('docs/reviews/a_20261209.html', 'hub', 'A') === 'sheet' && L.landKind('sheets/a.html', 'hub', 'A', 'sheets') === 'sheet' && !L.landKind('docs/reviews/x/a.html', 'hub', 'A') && !L.landKind('tools/a.js', 'hub', 'M') && !L.landKind('CLAUDE.md', 'hub', 'M'));
  writeFileSync(join(d, 'threads', 'p1-10.json'), JSON.stringify({ role: '試し', updated: '2026-12-09', now: 'x' }));
  const r1 = land('-m', 's', join(d, 'threads', 'p1-10.json'));
  ok('land: 自動の種類（ステータス）は検査を通して main に直接コミットする', r1.rc === 0 && git('log', '-1', '--format=%s') === 's' && !git('status', '--porcelain'), r1.out);
  writeFileSync(join(d, 'threads', 'p1-11.json'), JSON.stringify({ role: '試し', card: 'p1-a' }));
  const r2 = land('-m', 'bad', join(d, 'threads', 'p1-11.json'));
  ok('land: 自動の種類でも検査が落ちればコミットしない', r2.rc === 1 && git('log', '-1', '--format=%s') === 's', r2.out);
  rmSync(join(d, 'threads', 'p1-11.json'));
  writeFileSync(join(g, 'tools', 'a.js'), 'y\n');
  const r3 = land('-m', 'tool', join(g, 'tools', 'a.js')); const br = (/ブランチ (tazuna\/land-\S+)/.exec(r3.out) || [])[1] || ''; const sha = (/"sha": "([0-9a-f]{40})"/.exec(r3.out) || [])[1] || '';
  ok('land: 人に聞く変更は別ブランチにコミットし、作業ツリーと main は元のまま', r3.rc === 0 && br && readFileSync(join(g, 'tools', 'a.js'), 'utf8') === 'x\n' && git('log', '-1', '--format=%s') === 's' && git('show', `${br}:tools/a.js`) === 'y', r3.out);
  writeFileSync(join(d, 'approvals', 'p1-land.json'), JSON.stringify({ id: 'p1-land', from: 'P1 統括', ask: '道具の直しを入れるか', options: ['入れる', 'まだ'], branch: br, sha, merge_on: '入れる', since: '2026-12-09', state: 'waiting' }));
  ok('カード: pr の代わりに手元のブランチ（branch）で merge_on を書ける', !L.lintApproval(JSON.parse(readFileSync(join(d, 'approvals', 'p1-land.json'), 'utf8')), 'p1-land.json', { split: true }).hard.length);
  git('add', '-A'); git('commit', '-q', '-m', 'card');
  const res = L.applyApproval(d, `---\nlocal: 1\n---\n\n${JSON.stringify({ id: 'p1-land', chose: '入れる' })}\n`, 'r.md', '', '2026-12-09T10:00:00Z', true);
  ok('ボタン: merge_on が押されたら merge とブランチを返す', res.ok && res.merge && res.branch === br, JSON.stringify(res));
  const m = L.landMerge(d, br, sha, { msg: 'p1-land' });
  ok('ボタン: 手元のサーバーがブランチを main へ入れ、ブランチを消す（人「消す」）', m.ok && readFileSync(join(g, 'tools', 'a.js'), 'utf8') === 'y\n' && !git('branch', '--list', br), JSON.stringify(m));
  ok('ボタン: sha がカードと違えば入れない', !L.landMerge(d, 'tazuna/land-x', 'a'.repeat(40)).ok);
  rmSync(g, { recursive: true, force: true });
}

// 2026-12-25 System Issues 13 件: 浅い clone（新しいセッション）ではマージ済みの古い PR が git の履歴に無く、カードが「長く待っている」に戻った。
//   開いている PR の全部（allOpen）で閉じたカードを畳む・浅い clone の境目のコミットを仕組みの変更に数えない
{ const A = await import('../bin/auto.mjs');
  const open = Object.defineProperty([], 'allOpen', { value: new Set([501]) }); // カードの要る PR は 0 件（状態系の PR だけが開いている回）
  const cards = [{ id: 'p9-old-100', from: 'P9', pr: 100, ask: '古い PR をマージするか', options: ['マージする'], since: '2026-12-01' }, { id: 'p9-new-501', from: 'P9', pr: 501, ask: '開いている PR をマージするか', options: ['マージする'], since: '2026-12-01' }];
  const f = A.foldApprovals(cards, '2026-12-25', [], null, Date.now(), open.allOpen);
  ok('浅い clone: 開いていない PR のカードは、git の履歴に無くても畳み、開いている PR のカードは残す', f.active.map((x) => x.id).join() === 'p9-new-501' && /開いていない/.test(f.stale[0]?.why || ''), JSON.stringify(f));
  const items = A.audit({ now: '2026-12-25T00:00:00Z', today: '2026-12-25', openPrs: open, approvals: { waiting: cards, decided: [], errors: [] }, registry: { projects: [] }, threads: { list: [], errors: [] }, patrol: { last_run: '2026-12-25T00:00:00Z', records: [] } });
  ok('浅い clone: audit はカードの要る PR が 0 件の回でも、閉じた PR のカードを「長く待っている」に出さない', !items.some((x) => x.kind === 'oldcard' && /p9-old-100/.test(x.what)), JSON.stringify(items.filter((x) => x.kind === 'oldcard')));
  const dec = { ...cards[0], decided_at: '2026-12-24T15:00:00Z', chose: 'マージする' };
  const items2 = A.audit({ now: '2026-12-25T00:00:00Z', today: '2026-12-25', openPrs: open, approvals: { waiting: [], decided: [dec], errors: [] }, registry: { projects: [] }, threads: { list: [], errors: [] }, patrol: { last_run: '2026-12-25T00:00:00Z', records: [{ path: 'replies/approvals/20261224T140000Z_p9-old-100.md', at: '2026-12-24T14:00:00Z', seen: '2026-12-24T14:10:00Z', handed: null }] } });
  ok('浅い clone: 決まって PR も閉じたカードの答えは「担当に渡っていない」に出さない', !items2.some((x) => x.kind === 'unhanded'), JSON.stringify(items2.filter((x) => x.kind === 'unhanded')));
  // 浅い clone の境目
  const src = mkdtempSync(join(tmpdir(), 'shsrc-')); const g = (a, c = src) => execFileSync('git', a, { cwd: c, stdio: 'ignore' });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@x']); g(['config', 'user.name', 't']);
  mkdirSync(join(src, 'hub', 'mail', 'P1'), { recursive: true }); mkdirSync(join(src, 'hub', 'e2e', 'runs'), { recursive: true });
  writeFileSync(join(src, 'hub', 'fire.json'), '{}'); writeFileSync(join(src, 'hub', 'e2e', 'runs', 'e2e-1.json'), JSON.stringify({ run: 'e2e-1', at: '2026-01-01T00:00:00Z', state: 'passed', routes: [] }));
  g(['add', '.']); g(['commit', '-q', '-m', 'one']);
  for (const k of [2, 3]) { writeFileSync(join(src, 'hub', 'mail', 'P1', `m${k}.md`), 'x'); g(['add', '.']); g(['commit', '-q', '-m', `mail ${k}`]); }
  const dst = mkdtempSync(join(tmpdir(), 'shdst-')); rmSync(dst, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${src}`, dst], { stdio: 'ignore' });
  const due = A.e2eDue(join(dst, 'hub'), { root: dst, since: '2000-01-01T00:00:00Z' });
  ok('浅い clone: 境目のコミット（mail だけ）を「連絡の仕組みを変えた」に数えない', due.commits.length === 0, JSON.stringify(due));
  rmSync(src, { recursive: true, force: true }); rmSync(dst, { recursive: true, force: true });
}

// 2026-12-25 P0: ステータスの「いま」の「PR 9123 で人の答え待ち」が、答え・マージの後も台帳に載り、統括が「承認待ち」と人に伝えた
{ const A = await import('../bin/auto.mjs');
  const t = { now: '型は PR 9123 で人の答え待ち', answered: ['p3-c30-merge-9123'], answers: { 'p3-c30-merge-9123': '入れる' } };
  ok('いまの文: 答え済みのカードの PR を待つと書いた文に「答え済み」を足す', A.nowAnswered(t) === '型は PR 9123 で人の答え待ち（答え済み: 入れる）', A.nowAnswered(t));
  ok('いまの文: 番号の後に待ちが無い文・答えていない番号は変えない', A.nowAnswered({ now: 'PR 9123 を入れた。判断待ちだけ数える', answered: ['p3-c30-merge-9123'] }) === 'PR 9123 を入れた。判断待ちだけ数える' && A.nowAnswered({ now: 'PR 9124 で人の答え待ち', answered: ['p3-c30-merge-9123'] }) === 'PR 9124 で人の答え待ち');
  ok('いまの文: answer-put で書く版も正す', /答え済み: 入れる/.test(A.answerApply({ now: '型は PR 9123 で人の答え待ち', answered: [] }, 'p3-c30-merge-9123', '入れる', '2026-12-25').now));
}

const failed = results.filter((x) => !x.pass);
{
  const A = await import('../bin/auto.mjs');
  const base = { project: 'P4', status: 'read', kind: 'ask', from: 'P3', read_at: '2026-01-10T00:00:00Z', since: '2026-01-10T00:00:00Z' };
  const mm = [{ ...base, file: 'mail/P4/w.md', title: '取り下げ: 古い依頼', withdraws: 'mail/P4/old.md' }, { ...base, project: 'P3', from: 'secretary', file: 'mail/P3/e.md', title: 'to-hub_P3_E2E e2e-01100000' }, { ...base, file: 'mail/P4/a.md', title: '本当の依頼' }];
  const it = A.audit({ mail: mm, seen: {}, now: '2026-01-14T00:00:00Z', patrol: { last_run: '2026-01-14T00:00:00Z', records: [] }, approvals: { waiting: [], decided: [] } }).filter((x) => x.kind === 'mailslow');
  ok('返事なし: 取り下げ（withdraws）と通し試験の mail は 3 日たっても数えない・本当の依頼だけ数える', it.length === 1 && /a\.md/.test(it[0].what), JSON.stringify(it.map((x) => x.what)));
}
{
  const A = await import('../bin/auto.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const d = mkdtempSync(join(tmpdir(), 'sess-')); mkdirSync(join(d, 'threads'));
  const w = (f, o) => writeFileSync(join(d, 'threads', f), JSON.stringify(o));
  w('a.json', { role: 'A', updated: '2026-12-12', now: 'x' }); w('b.json', { role: 'B', updated: '2026-12-12', now: 'x', session: 'cmsg_0123456789' });
  w('c.json', { role: 'C', updated: '2026-12-12', now: 'x', session: 'session_0123456789' }); w('d.json', { role: 'D', updated: '2026-12-01', now: 'x' }); w('hub-live.json', { role: 'L', updated: '2026-12-12', now: 'x' });
  const e = A.threadSessionErrors(d);
  const d2 = mkdtempSync(join(tmpdir(), 'sess2-')); mkdirSync(join(d2, 'threads'));
  writeFileSync(join(d2, 'threads', 'x.json'), JSON.stringify({ role: 'X', updated: '2026-12-12', now: 'x' })); writeFileSync(join(d2, 'threads', 'y.json'), JSON.stringify({ role: 'Y', updated: '2026-12-12', now: 'x', url: 'https://claude.ai/code/x' }));
  const e2 = A.threadSessionErrors(d2);
  ok('ステータスの検査: 手元だけの型（写しも claude.ai の URL も無い）は session を求めず、claude.ai のスレッドだけ求める', e2.length === 1 && /y\.json/.test(e2[0]), JSON.stringify(e2));
  ok('ステータスの検査: session が無い・cmsg を書いたものは ✗（12/9 より前と hub-live と正しい id は通す）', e.length === 2 && /a\.json/.test(e[0]) && /b\.json/.test(e[1]), JSON.stringify(e));
  const now = Date.parse('2026-12-12T13:00:00Z');
  ok('E2E: 流している最中（2 時間以内・結果なし）の試験を拾い、古いものと結果の出たものは拾わない', A.e2eLive([{ state: 'ok', at: '2026-12-12T12:50:00Z' }, { state: 'started', at: '2026-12-12T12:30:00Z' }], now)?.at === '2026-12-12T12:30:00Z' && A.e2eLive([{ state: 'started', at: '2026-12-12T10:00:00Z' }], now) === null && A.e2eLive([{ state: 'ok', at: '2026-12-12T12:30:00Z' }], now) === null);
}
{ const A = await import('../bin/auto.mjs');
  // 別 PC（Windows・ローカル型）の報告 2026-12-12: 型に合う手順書・手で直した手順書を残す・claude.exe・使い捨てのセッションを終わらせる
  const t = mkdtempSync(join(tmpdir(), 'tplk-')); mkdirSync(join(t, 'ops'), { recursive: true }); mkdirSync(join(t, 'ops-local'), { recursive: true });
  writeFileSync(join(t, 'ops', 'inbox.md'), 'cloud inbox\nPR を作る\n'); writeFileSync(join(t, 'ops', 'drive-key.md'), 'cloud only\n'); writeFileSync(join(t, 'ops', 'P0.md'), 'same\n');
  writeFileSync(join(t, 'ops-local', 'inbox.md'), 'local inbox\nland で入れる\n'); writeFileSync(join(t, 'ops-local', '_skip.txt'), '# x\ndrive-key.md\n');
  const dl = mkdtempSync(join(tmpdir(), 'hubl-')); A.syncHubTemplates(dl, t, { kind: 'local', env: {} });
  ok('手順書: ローカル型には ops-local の手順書を置き、クラウドだけの手順書は置かない（同じものはそのまま）', readFileSync(join(dl, 'ops', 'inbox.md'), 'utf8').startsWith('local') && !existsSync(join(dl, 'ops', 'drive-key.md')) && existsSync(join(dl, 'ops', 'P0.md')));
  const dc = mkdtempSync(join(tmpdir(), 'hubc-')); A.syncHubTemplates(dc, t, { kind: 'cloud', env: {} }); A.syncHubTemplates(dc, t, { kind: 'local', env: {} });
  ok('手順書: クラウド型で置いた手で変えていない手順書は、型がローカルに変わると置き換わる', readFileSync(join(dc, 'ops', 'inbox.md'), 'utf8').startsWith('local'));
  writeFileSync(join(dl, 'ops', 'inbox.md'), 'local inbox\n自分の足し\n'); writeFileSync(join(t, 'ops-local', 'inbox.md'), 'local inbox v2\nland で入れる\n');
  const k1 = A.syncHubTemplates(dl, t, { kind: 'local', env: { TAZUNA_KEEP_EDITED: '1', TAZUNA_UPGRADE_BACKUP: join(dl, 'bk') } });
  ok('手順書: 手で変えたものを残す設定では置き換えず、新しいひな形を .new に置いて差分の行数を出す（上げるときのよけも効かない）', readFileSync(join(dl, 'ops', 'inbox.md'), 'utf8').includes('自分の足し') && readFileSync(join(dl, 'ops', 'inbox.md.new'), 'utf8').includes('v2') && k1.some((x) => /残した.*ひな形だけの行 2・こちらだけの行 2/.test(x)), JSON.stringify(k1));
  const k2 = A.syncHubTemplates(dl, t, { kind: 'local', env: {} });
  ok('手順書: 残す設定は .templates.json に残り、次の立ち上げでも残す', JSON.parse(readFileSync(join(dl, 'ops', '.templates.json'), 'utf8'))._keep_edited === true && readFileSync(join(dl, 'ops', 'inbox.md'), 'utf8').includes('自分の足し') && k2.some((x) => /残した/.test(x)));
  ok('claude: Windows は PATH と .local\\bin から claude.exe を探す・指定があればそれ・ほかは claude', A.claudeBin({ PATH: 'C:\\a;C:\\b\\', USERPROFILE: 'C:\\Users\\u' }, 'win32', (x) => x === 'C:\\b\\claude.exe') === 'C:\\b\\claude.exe' && A.claudeBin({ PATH: 'C:\\a', USERPROFILE: 'C:\\Users\\u' }, 'win32', (x) => x === 'C:\\Users\\u\\.local\\bin\\claude.exe') === 'C:\\Users\\u\\.local\\bin\\claude.exe' && A.claudeBin({ PATH: '' }, 'win32', () => false) === 'claude.exe' && A.claudeBin({ TAZUNA_CLAUDE_BIN: 'D:\\c.exe' }, 'win32') === 'D:\\c.exe' && A.claudeBin({}, 'linux') === 'claude');
  ok('使い捨て: --bg の出力から id を読む', A.bgSessionId('Started background session 1b2c3d4e-0000-4000-8000-0123456789ab\n') === '1b2c3d4e-0000-4000-8000-0123456789ab' && A.bgSessionId('started. `claude attach bg_7x2k9` to watch') === 'bg_7x2k9' && A.bgSessionId('') === '');
  const rec = join(mkdtempSync(join(tmpdir(), 'bg-')), 'bg.json'); const calls = []; const spawned = [];
  writeFileSync(rec, JSON.stringify([{ id: 'old1', at: '2026-12-12T00:00:00Z' }, { id: 'new1', at: '2026-12-12T00:09:00Z' }]));
  const r = A.ringLocal('P2-00 x', { run: (b, a) => { calls.push([b, ...a]); return a[0] === '--bg' ? 'id 1b2c3d4e-0000-4000-8000-0123456789ab' : ''; }, env: { TAZUNA_CLAUDE_BIN: 'cl' }, rec, now: Date.parse('2026-12-12T00:10:00Z'), spawnClean: (id, bin) => spawned.push([id, bin]) });
  const left = JSON.parse(readFileSync(rec, 'utf8')).map((x) => x.id);
  ok('使い捨て: 送ったら裏で片づけを起こし（stop → rm）、3 分より古い残りはその場で終わらせる', r.result === 'ok' && r.id && spawned.length === 1 && spawned[0][1] === 'cl' && calls.some((c) => c[1] === 'stop' && c[2] === 'old1') && calls.some((c) => c[1] === 'rm' && c[2] === 'old1') && !calls.some((c) => c[2] === 'new1') && JSON.stringify(left) === JSON.stringify(['new1', '1b2c3d4e-0000-4000-8000-0123456789ab']), JSON.stringify([r, calls, left]));
  const nf = A.ringLocal('P2-00 x', { run: () => { const e = new Error('spawn claude.exe ENOENT'); e.code = 'ENOENT'; throw e; }, env: { TAZUNA_CLAUDE_BIN: 'claude.exe' }, rec, spawnClean: () => 0 });
  ok('使い捨て: claude が見つからなければ noclaude と、置き場所の書き方を出す', nf.result.startsWith('noclaude') && /TAZUNA_CLAUDE_BIN/.test(nf.result));
}
{ const A = await import('../bin/auto.mjs');
  const reg = { projects: [{ id: 'X', code: 'X', name: 'X', threads: [{ code: 'X-10', role: 'docs', url: 'https://h.example/project/chan_A?thread=cmsg_OLD' }] }] };
  const card = { id: 'c1', from: 'docs', ask: '問い', options: ['a'], since: '2026-01-10', thread: 'https://h.example/project/chan_A?thread=cmsg_SUB', state: 'waiting' };
  const run = (list) => A.audit({ registry: reg, threads: { list }, approvals: { waiting: [card], decided: [] }, patrol: { last_run: '2026-01-11T09:00:00Z', records: [] }, now: '2026-01-11T10:00:00Z' }).filter((x) => x.kind === 'link').length;
  ok('リンク切れ: 同じ役の名前でカードを出した子スレッド（ステータスに url がある）は切れと言わない・知らない場所なら言う', run([{ id: 'x-sub', url: 'https://h.example/project/chan_A?thread=cmsg_SUB' }]) === 0 && run([]) === 1);
}
{ const A = await import('../bin/auto.mjs');
  const reg = { projects: [{ id: 'X', code: 'X', name: 'X', threads: [{ code: 'X-20', role: '見張り', url: 'https://h.example/project/chan_A?thread=cmsg_W' }] }] };
  const th = { list: [{ id: 'x-20', role: '見張り', updated: '2026-01-11', waiting: 'PR 9 のマージ（カード x-merge）' }] };
  const card = { id: 'x-merge', from: '別の名前', ask: '問い', options: ['a'], since: '2026-01-11', state: 'waiting', pr: 9 };
  const tw = (w) => A.threadWaits({ approvals: { waiting: w, decided: [] }, threads: th, registry: reg, today: '2026-01-11' }).length;
  ok('人待ち: waiting に書いたカードが今あれば、カードの from が別の名前でもボタンの無い人待ちにしない（無ければ出す）', tw([card]) === 0 && tw([]) === 1);
}
{ const A = await import('../bin/auto.mjs');
  const R = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ok: v }]));
  const base = { 'R1:P1': true, 'R2:P1': true, R3: true, R5: true };
  ok('E2E: 起こせなかった P の R1・R2 だけが ✗ の試験は変更を確かめたと数える（ほかの ✗・起こせた P の ✗ は数えない）',
    A.e2eCovers({ state: 'ok' }) && A.e2eCovers({ state: 'failed', kicked: { 'R1:P1': 'ok', 'R1:P5': 'http 400' }, routes: R({ ...base, 'R1:P5': false, 'R2:P5': false }) })
    && !A.e2eCovers({ state: 'failed', kicked: { 'R1:P1': 'ok', 'R1:P5': 'ok' }, routes: R({ ...base, 'R1:P5': false }) })
    && !A.e2eCovers({ state: 'failed', kicked: { 'R1:P5': 'http 400' }, routes: R({ ...base, R3: false, 'R1:P5': false }) })
    && !A.e2eCovers({ state: 'started', routes: {} }));
}
{ const A = await import('../bin/auto.mjs');
  const d = mkdtempSync(join(tmpdir(), 'seerep-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  writeFileSync(join(d, 'registry.json'), JSON.stringify({ projects: [{ id: 'build', code: 'P3', threads: [{ code: 'P3-90', role: 'qa' }] }] }));
  const L = [{ kind: 'nochat', label: 'x', what: 'カード a がチャットに出ていない' }, { kind: 'e2e', label: 'y', what: '変更 1 件の後に E2E を回していない' }];
  const f1 = A.e2eSeeMail(d, L, { now: '2026-12-13T08:00:00Z' });
  const p1 = join(d, f1.replace(/^.*?(mail\/)/, '$1')); const p1b = existsSync(p1) ? p1 : join(d, f1);
  writeFileSync(p1b, readFileSync(p1b, 'utf8').replace(/^status: open$/m, 'status: done'));
  const f2 = A.e2eSeeMail(d, [L[0]], { now: '2026-12-13T10:00:00Z' }); // 減っただけ → 置かない
  const f3 = A.e2eSeeMail(d, [...L, { kind: 'mail', label: 'z', what: 'mail/P5/x が 18 分読まれていない' }], { now: '2026-12-13T12:00:00Z' }); // 新しい件 → 置く
  ok('e2eSeeMail: 済みにした知らせと同じ件だけなら 24 時間は置き直さない・新しい件があれば置く', !!f1 && !f2 && !!f3, `${f1}|${f2}|${f3}`); }
{ const A = await import('../bin/auto.mjs');
  const d = mkdtempSync(join(tmpdir(), 'star-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  writeFileSync(join(d, 'mail', 'P3', 'a.md'), '---\nto: P3\nfrom: P0\nkind: ask\nstatus: open\nat: 2026-12-13T15:00:00Z\n---\n# 依頼 a\n\n本文\n');
  const m1 = A.markMailRead(d, 'P3', '2026-12-13T15:03:00Z');
  const o1 = A.markOthers(A.loadMail(d, 'P3'), m1, '2026-12-13T15:03:00Z').find((m) => /a\.md$/.test(m.file));
  const m2 = A.markMailRead(d, 'P3', '2026-12-13T15:14:00Z'); // 11 分後の別の回（渡した印はまだ無い）
  const o2 = A.markOthers(A.loadMail(d, 'P3'), m2, '2026-12-13T15:14:00Z').find((m) => /a\.md$/.test(m.file));
  const m3 = A.markMailRead(d, 'P3', '2026-12-13T15:40:00Z'); // 37 分後: 載せ直す
  const o3 = A.markOthers(A.loadMail(d, 'P3'), m3, '2026-12-13T15:40:00Z').find((m) => /a\.md$/.test(m.file));
  ok('受け取り箱: 「統括へ」の 1 行に載せた mail は 30 分の間ほかの回が載せ直さない（過ぎたら載せ直す）', o1 && !o1.other && o2 && o2.other === true && o3 && !o3.other && m1.starred.length === 1 && m2.starred.length === 0 && m3.starred.length === 1, JSON.stringify([o1 && o1.other, o2 && o2.other, o3 && o3.other, m1.starred, m2.starred, m3.starred])); }
{ const A = await import('../bin/auto.mjs');
  const rules = [{ project: 'P5', case: true, paths: ['tazuna/hub/ra_kas/**'] }, { project: 'P3', paths: ['tazuna/**', '.claude/**'] }];
  ok('PR の担当の推定: 案件のフォルダだけの PR は広い持ち場より案件のプロジェクト', A.prGuess(['tazuna/hub/ra_kas/status.json'], rules) === 'P5' && A.prGuess(['tazuna/hub/room.json', '.claude/x.md'], rules) === 'P3' && A.prGuess(['tazuna/hub/ra_kas/status.json'], rules.slice(1)) === 'P3', A.prGuess(['tazuna/hub/ra_kas/status.json'], rules));
  const d = mkdtempSync(join(tmpdir(), 'prown-')); mkdirSync(join(d, 'ra_kas'), { recursive: true }); writeFileSync(join(d, 'ra_kas', 'brief.yaml'), 'goal: x\nproject: P5\n'); writeFileSync(join(d, 'room.json'), JSON.stringify({ pr_owners: [{ project: 'P3', paths: ['tazuna/**'] }] }));
  const po = A.prOwnersOf(d);
  ok('PR の担当の表: 条件ファイルの project から案件の行を先頭に足す', po.length === 2 && po[0].project === 'P5' && po[0].case === true && po[0].paths.some((x) => /ra_kas\/\*\*$/.test(x)) && po[1].project === 'P3', JSON.stringify(po));
  const ops = { duties: [{ id: 'inbox', role: 'inbox', seen: 'handoff', max_gap_h: 14, project: '*' }] };
  const pat = { records: [{ path: 'replies/approvals/20261212T071731Z_p3-x-merge-1.md', at: '2026-12-12T07:17:31Z', seen: '2026-12-12T07:56:52Z', handed: null }] };
  const s0 = A.opsStatus(ops, { patrol: pat, now: '2026-12-13T16:00:00Z', gitAt: () => '' })[0];
  const s1 = A.opsStatus(ops, { patrol: pat, answered: { inChat: { 'p3-x-merge-1': '2026-12-12T08:00:00Z' } }, now: '2026-12-13T16:00:00Z', gitAt: () => '' })[0];
  ok('役の動き: 担当が answered に書いたカードの記録は「渡していない」に数えない', !!s0.lapse && !s1.lapse, `${s0.lapse}|${s1.lapse}`); }
{ const A = await import('../bin/auto.mjs');
  const d = mkdtempSync(join(tmpdir(), 'star2-')); mkdirSync(join(d, 'mail', 'P3'), { recursive: true });
  writeFileSync(join(d, 'mail', 'P3', 'a.md'), '---\nto: P3\nfrom: P0\nkind: ask\nstatus: open\nat: 2026-12-13T15:00:00Z\n---\n# 依頼 a\n\n本文\n');
  A.markMailRead(d, 'P3', '2026-12-13T15:03:00Z'); const m2 = A.markMailRead(d, 'P3', '2026-12-13T15:40:00Z'); const m3 = A.markMailRead(d, 'P3', '2026-12-13T16:20:00Z');
  const a = A.loadMail(d, 'P3').find((m) => /a\.md$/.test(m.file));
  ok('受け取り箱: 2 回載せても渡した印の無い mail は 3 回目に道具が「統括へ渡した」印を付けて載せ直さない', m2.starred.length === 1 && m3.starred.length === 0 && /lead$/.test(a.handed || '') && !A.needsHand(a), JSON.stringify([m2.starred, m3.starred, a.handed])); }
{ const A = await import('../bin/auto.mjs');
  const d = mkdtempSync(join(tmpdir(), 'seepr-')); mkdirSync(join(d, 'approvals')); mkdirSync(join(d, 'threads'));
  writeFileSync(join(d, 'registry.json'), JSON.stringify({ projects: [{ id: 'tazuna', code: 'P3', threads: [{ code: 'P3-00', name: 'P3 統括', status: 'p3-00' }] }] }));
  writeFileSync(join(d, 'approvals', 'p3-x.json'), JSON.stringify({ id: 'p3-x', from: 'P3 統括', ask: 'x を入れるか', options: ['入れる', 'やめる'], pr: 9001, merge_on: '入れる', since: '2026-12-12', state: 'waiting', request: 'r', then: ['a', 'b'], reason: 'r', brief: { now: ['今は x'], issue: ['y が困る'], plan: ['z を直す'], effect: ['テスト 1/1'] }, diagram: { none: '合う図が無い' } }));
  writeFileSync(join(d, 'threads', 'p3-00.json'), JSON.stringify({ role: 'P3 統括', now: 'x', next: 'y', waiting: '', updated: '2026-12-12', answered: ['p3-x'], answers: { 'p3-x': '入れる' } }));
  const s0 = A.e2eSee(d, { now: '2026-12-13T06:00:00Z', openPrs: [9001] }).filter((x) => x.kind === 'progress');
  const s1 = A.e2eSee(d, { now: '2026-12-13T06:00:00Z', openPrs: [1] }).filter((x) => x.kind === 'progress');
  ok('見える不具合: チャットで答えたカードの PR が閉じられていれば「進行中に残る」に数えない', s0.length === 1 && s1.length === 0, `${s0.length}|${s1.length}`); }
{ const A = await import('../bin/auto.mjs'); // 2026-12-25: e2e see・催促・見回りは audit に開いている PR を渡しておらず、浅い clone でマージ済み PR のカードが「長く待っている」に出続けた
  const d = mkdtempSync(join(tmpdir(), 'seeold-')); mkdirSync(join(d, 'approvals')); mkdirSync(join(d, 'threads'));
  writeFileSync(join(d, 'registry.json'), JSON.stringify({ projects: [{ id: 'tazuna', code: 'P3', threads: [{ code: 'P3-00', name: 'P3 統括', status: 'p3-00' }] }] }));
  writeFileSync(join(d, 'approvals', 'p3-old.json'), JSON.stringify({ id: 'p3-old', from: 'P3 統括', ask: '古い PR を入れるか', options: ['入れる', 'やめる'], pr: 4242, merge_on: '入れる', since: '2026-11-20', state: 'waiting', request: 'r', then: ['a', 'b'] }));
  writeFileSync(join(d, 'threads', 'p3-00.json'), JSON.stringify({ role: 'P3 統括', now: 'x', next: 'y', waiting: '', updated: '2026-12-12' }));
  const old = (o) => A.e2eSee(d, { now: '2026-12-13T06:00:00Z', openPrs: o }).filter((x) => x.kind === 'oldcard' || /p3-old/.test(x.what));
  ok('見える不具合: 開いていない PR のカードは、git の履歴に無くても「長く待っている」に出さない（開いていれば出す）', old([1]).length === 0 && old([4242]).length > 0, `${old([1]).length}|${old([4242]).length}`); }
for (const x of results) console.log(`${x.pass ? '✓' : '✗'} ${x.name}${x.pass || !x.extra ? '' : `\n    ${x.extra}`}`);
{ // hub 当番の次の手（v1.50.1）
  const reg = { projects: [{ code: 'P0' }] }; const now = '2026-12-10T15:00:00Z';
  ok('hub 当番: 写し（手順 2d）が 1 時間より古い・無いと duty の todo に出る。新しければ出ない。使っていない環境では出ない',
    /手順 2d.*723 分前/.test(liveDue({ stamps: { 'hub-live': '2026-12-10T02:57' } }, { list: [] }, reg, now)) && liveDue({ stamps: { 'hub-live': '2026-12-10T14:40' } }, { list: [] }, reg, now) === '' && /53 分前/.test(liveDue({ stamps: { 'hub-live': '2026-12-10T14:07' } }, { list: [] }, reg, now)) && /まだ無い/.test(liveDue({ stamps: {} }, { list: [{ id: 'a', session: 'session_x' }] }, reg, now)) && liveDue({ stamps: {} }, { list: [{ id: 'a' }] }, reg, now) === '');
}
{ // 統括への 1 行: cmsg を引けない担当は番号と役の名前で書く（v1.50.2）
  const A = await import('../bin/auto.mjs');
  const l = A.leadLine('P2', [{ from: 'P0', title: 'ダッシュボードの答え x', kind: 'ask', direct: { to: { id: 'p2-50', role: 'SEO', cmsg: '' }, dest: '' } }]);
  const l2 = A.leadLine('P2', [{ from: 'P0', title: 'y', kind: 'ask', direct: { to: { id: 'p2-50', role: 'SEO', cmsg: 'cmsg_abc' }, dest: 'cmsg_abc' } }]);
  ok('統括へ: 担当は分かるが cmsg を引けないとき、1 行に番号と役の名前で渡す先が出る（cmsg があればそちら）', l.includes('渡す先 スレッド「P2-50 SEO」') && l.includes('そのまま渡してください') && l2.includes('渡す先 cmsg_abc') && !l2.includes('題名で探す'), l);
}
{ // 台帳の確かめの知らせと、見える不具合の記録（see）を落とさない（v1.50.4）
  const A = await import('../bin/auto.mjs'); const now = '2026-12-11T17:20:00Z';
  const pt = { last_run: now, records: [], mail: { rung: {} }, see: { at: now, n: 0, green_since: now, done_at: '' }, ledgers: { assets: { source: 'a7448b8', copied: 'a7448b8', checked: '2026-12-11T14:02:00Z', label: '資産台帳' }, secretary: { source: '1ed2681', copied: '1ed2681', checked: '2026-12-11T17:04:00Z' } } };
  const d = A.ledgerDue(pt, now);
  ok('hub 当番: 確かめが 30 分より古い台帳だけ duty の todo に出る', d.length === 1 && d[0].includes('資産台帳') && d[0].includes('198 分前') && d[0].includes('--name assets'), d.join('|'));
  const m = A.markLedger(pt, 'assets', 'a7448b8', 'a7448b8', now, {}).patrol; const g = A.mergePatrol(pt, [], now).patrol;
  ok('見回り: 台帳の印・見回りの記録を書いても、見える不具合の記録（see）が消えない', !!m.see && m.see.green_since === now && !!g.see && A.ledgerDue(m, now).length === 0, JSON.stringify(m.see));
}

// インフラの見張りと地層図（2026-12-12 計画シート infra_token_20261212）
{
  const U = await import('../bin/usage.mjs');
  const c = { ...usageConfig({ usage: { reset: { dow: 5, hour: 1, tz: 9 } } }), infra_threads: ['P0-30'] };
  const ts = U.triggerSessions({ data: [
    { id: 't1', name: '[Scheduled] P0 hub-duty', enabled: true, cron_expression: '56 * * * *', persist_session: true, persistent_session_id: 'session_h', derived_state: { model: 'claude-sonnet-5-5' } },
    { id: 't2', name: '[Scheduled] P0 morning', enabled: true, cron_expression: 'CRON_TZ=Asia/Tokyo 30 6 * * *', persist_session: false, last_run: { session_id: 'cse_m' }, derived_state: { model: 'claude-haiku-5-5' } },
    { id: 't3', name: 'Thread reminder', enabled: true, cron_expression: '', run_once_at: '2026-12-15T00:00:00Z' },
  ] });
  ok('インフラ: 定期実行の一覧から集める相手（続くセッション・毎回新しい回は回数つき・1 回だけの予約は外す）', ts.length === 2 && ts[0].session === 'session_h' && ts[0].runs_per_day === 24 && ts[0].project === 'P0' && ts[1].per_run && ts[1].runs_per_day === 1 && ts.every((x) => x.kind === 'infra'), JSON.stringify(ts));
  // 2 週分: 前の週の金〜木に毎日 インフラ $10・P3 $20（土日は P3 $5）。今週は金の 1 日だけ インフラ $20・P3 $20
  const ws = U.weekStart(Date.parse('2026-12-12T03:00:00Z'), c); const D = 86400000; const rows = [];
  let h = 0; let p = 0;
  for (let d = -8; d <= 1; d++) { const at = new Date(ws + d * D + 3600000).toISOString(); const dow = new Date(ws + d * D + 9 * 3600000).getUTCDay();
    rows.push({ at, session: 'session_h', label: '[Scheduled] P0 hub-duty', project: 'P0', kind: 'infra', cost: h, by_model: { 'claude-opus-5-5': h }, context: 400000, want_model: 'claude-sonnet-5-5' });
    rows.push({ at, session: 'w', label: '作業', project: '', thread: 'p3-qa', kind: 'thread', cost: p, by_model: { 'claude-opus-5-5': p }, context: 1000 });
    h += d >= 0 ? 20 : 10; p += dow === 0 || dow === 6 ? 5 : 20; }
  const now = new Date(ws + 1 * D + 3600000).toISOString();
  const sd = U.strataData(rows, c, now, { pct: 10, at: now });
  const inf = sd.views.infra.layers['インフラ']; const p3 = sd.views.infra.layers.P3;
  ok('地層図: スレッドの code からプロジェクトを決め、インフラと作業に分ける', !!inf && !!p3 && sd.views.infra.keys[0] === 'インフラ', JSON.stringify(sd.views.infra.keys));
  ok('見込み: 曜日ごとの過去の実績 × 今週の補正（実績が過去の 2 倍なら見込みも増える）', inf.factor > 1.3 && inf.projected > 7 * 10 && inf.projected < 7 * 20 + 1, JSON.stringify({ f: inf.factor, p: inf.projected, a: inf.actual }));
  ok('見込み: 3 つの分け方で合計がそろう', ['project', 'case'].every((n) => Math.abs(Object.values(sd.views[n].layers).reduce((a, x) => a + x.projected, 0) - sd.total.projected) < 0.01));
  ok('見込み: 送った週の % で $ を % にする', sd.k && Math.abs(sd.total.actual * sd.k - 10) < 0.6, JSON.stringify({ k: sd.k, a: sd.total.actual }));
  const r = U.infraIssues(rows, c, now, { pct: 10, at: now });
  ok('見張り: 目安超え・設定と違うモデル・太った続くセッションを担当のプロジェクトつきで出す', ['budget', 'model', 'context'].every((k) => r.issues.some((x) => x.kind === k && x.project === 'P0')), JSON.stringify(r.issues.map((x) => x.kind)));
  ok('見張り: 文脈の小さいスレッドは引き継ぎを出さない', !r.issues.some((x) => x.kind === 'handoff'));
  { // 2026-12-23 P0: その日に測れていない行・今の一覧に無い定期実行の行では依頼を作らない
    const tr = rows.map((x) => (x.session === 'session_h' ? { ...x, trigger: 'trig_old' } : x));
    const gone = U.infraIssues(tr, c, now, { pct: 10, at: now }, { triggers: new Set(['trig_new']) }).issues.filter((x) => x.kind === 'model');
    const late = U.infraIssues(rows, c, new Date(Date.parse(now) + 21 * 3600000).toISOString(), { pct: 10, at: now }).issues.filter((x) => x.kind === 'model');
    ok('見張り: 今の定期実行の一覧に無い行・その日に測れていない行ではモデルの依頼を作らない', gone.length === 0 && late.length === 0, JSON.stringify([gone.length, late.length])); }
  { const big = rows.concat([{ at: now, session: 'w2', label: '大きいスレッド', project: 'P3', thread: 'p3-x', kind: 'thread', cost: 5, by_model: { 'claude-opus-5-5': 5 }, context: 300000 }, { at: new Date(Date.parse(now) - 2 * D).toISOString(), session: 'w3', label: '古いスレッド', project: 'P3', kind: 'thread', cost: 5, by_model: {}, context: 300000 }]);
    const hs = U.infraIssues(big, c, now, { pct: 10, at: now }).issues.filter((x) => x.kind === 'handoff');
    ok('見張り: 文脈が 25 万を超えたスレッド（1 日以内）に引き継ぎを出す（T4）', hs.length === 1 && hs[0].project === 'P3' && /300k/.test(hs[0].what) && /project-lead/.test(hs[0].what), JSON.stringify(hs));
    { const role = big.concat([{ at: now, session: 'r1', label: 'P4 許可待ちの知らせ（統括から受け取り箱へ）', project: 'P4', thread: 'p4-wait', kind: 'thread', cost: 5, by_model: {}, context: 300000 }, { at: now, session: 'r2', label: '[Scheduled] P2 inbox', project: 'P2', thread: 'p2-in', kind: 'thread', cost: 5, by_model: {}, context: 300000 }, { at: now, session: 'r3', label: '作業 3', project: 'P3', thread: 'p3-y', kind: 'thread', cost: 5, by_model: {}, context: 300000 }]);
      const is = U.infraIssues(role, { ...c, scheduled_threads: ['p3-y'] }, now, { pct: 10, at: now }).issues;
      ok('見張り: 定期の役の続くセッション（受け取り箱・[Scheduled]・ステータスに scheduled）には引き継ぎを出さない（2026-12-21 q10）', !is.some((x) => x.kind === 'handoff' && /受け取り箱|Scheduled|作業 3/.test(x.who)) && is.some((x) => x.kind === 'handoff' && x.who === '大きいスレッド'), JSON.stringify(is.map((x) => [x.kind, x.who]))); }
    ok('見張り: 引き継ぎの目安は usage.handoff_tokens で変えられる', !U.infraIssues(big, { ...c, handoff_tokens: 400000 }, now, { pct: 10, at: now }).issues.some((x) => x.kind === 'handoff')); }
  { const pr = rows.map((x) => (x.session === 'session_h' ? { ...x, per_run: true } : x)); const m = U.infraIssues(pr, c, now, { pct: 10, at: now }).issues.find((x) => x.kind === 'model');
    ok('見張り: 毎回新しい定期実行のモデル違いには「継続セッションへ結び直す」と書く（2026-12-21 q10）', !!m && /継続セッションへ結び直す/.test(m.what) && !/継続セッションへ結び直す/.test(r.issues.find((x) => x.kind === 'model')?.what || ''), m?.what); }
  ok('見張り: 目安の内なら出さない', !U.infraIssues(rows, { ...c, infra_budget_pct: 100 }, now, { pct: 10, at: now }).issues.some((x) => x.kind === 'budget'));
  ok('見張り: 役ごとの目安（usage.infra_roles）の内なら、太った続くセッションを出さない（ほかの役は今までどおり）', !U.infraIssues(rows, { ...c, infra_roles: { 'hub-duty': 1000 } }, now, { pct: 10, at: now }).issues.some((x) => x.kind === 'context') && U.infraIssues(rows, { ...c, infra_roles: { 'secretary-copy': 1000 } }, now, { pct: 10, at: now }).issues.some((x) => x.kind === 'context'));
  ok('見張り: 文脈が小さくても額が目安を超えれば出す・助言に「まっさら」を書かない（2026-12-15）', U.infraIssues(rows.map((x) => ({ ...x, context: 1000 })), c, now, { pct: 10, at: now }).issues.some((x) => x.kind === 'context') && !r.issues.some((x) => /まっさら/.test(x.what)), JSON.stringify(r.issues.map((x) => x.what)));
  const html = tokenSectionHtml({ ...tokenBreakdown(rows, c, now, 10), strata: sd });
  ok('Token 欄: 先頭に地層図（3 つの分け方）・上位 5 件・太ったスレッドは畳む', html.indexOf('class="strata"') < html.indexOf('多く使っている所') && html.includes('st-project') && html.includes('st-case') && /<details class="more"><summary>文脈が/.test(html));
  const d0 = mkdtempSync(join(tmpdir(), 'infra-'));
  const ss = tokenSessions(d0, { data: [{ id: 't1', name: '[Scheduled] P2 inbox', enabled: true, cron_expression: '40 7 * * *', persist_session: true, persistent_session_id: 'cse_x' }] });
  ok('集める相手: 定期実行を先に・cse_ と session_ は同じセッション', ss.length === 1 && ss[0].kind === 'infra' && ss[0].project === 'P2');
  rmSync(d0, { recursive: true, force: true });
}
{ // 起こせない受け取り箱（2026-12-12 P5 立ち上げ: fire.json に id が無く返事が届かなかった）
  const reg = { projects: [{ code: 'P0' }, { code: 'P5' }] };
  const w = (fire) => audit({ now: '2026-12-12T07:00:00Z', registry: reg, fire }).filter((x) => x.kind === 'wakeid');
  const a = w({ ids: { P0: 'trig_01A' }, keys: null });
  ok('起こせない: fire.json に id の無い P だけ出す（鍵が見えない所では鍵を見ない）', a.length === 1 && a[0].project === 'P5' && /fire\.json/.test(a[0].what));
  const b = w({ ids: { P0: 'trig_01A', P5: 'trig_01B' }, keys: ['P0'] });
  ok('起こせない: 鍵の無い P を出す', b.length === 1 && /TAZUNA_FIRE_P5/.test(b[0].what));
  ok('起こせない: fire.json の無い環境は見ない', w(null).length === 0 && w({ ids: null }).length === 0);
  const d = mkdtempSync(join(tmpdir(), 'fire-')); writeFileSync(join(d, 'fire.json'), JSON.stringify({ P0: 'trig_01A', P5: 'trig_01B' }));
  const s1 = fireStateOf(d, {}); const s2 = fireStateOf(d, { TAZUNA_FIRE_P0: 'x', TAZUNA_FIRE: 'P5=y' });
  ok('fireStateOf: 鍵が 1 つも無ければ null・TAZUNA_FIRE の並べ書きも数える', s1.keys === null && s2.keys.join() === 'P0,P5');
  rmSync(d, { recursive: true, force: true });
}
{ const A = await import('../bin/auto.mjs'); const d = mkdtempSync(join(tmpdir(), 'settle-'));
  A.mailAdd(d, 'P3', { from: 'P0', title: 'ダッシュボードの答え c-merged', body: 'b', now: '2026-12-15T00:00:00Z' }); A.mailAdd(d, 'P3', { from: 'P0', title: 'ダッシュボードの答え c-acted', body: 'b', now: '2026-12-15T00:00:00Z' }); A.mailAdd(d, 'P3', { from: 'P0', title: 'ダッシュボードの答え c-open', body: 'b', now: '2026-12-15T00:00:00Z' });
  const o = { approvals: { waiting: [], decided: [{ id: 'c-merged', state: 'decided', pr: 7100 }, { id: 'c-acted', state: 'decided' }, { id: 'c-open', state: 'decided', pr: 9 }] }, threads: { list: [{ id: 'x', answered: ['c-acted'] }] } };
  A.markMailRead(d, 'P3', '2026-12-15T01:00:00Z', { settled: A.answerSettled(o, [7100]) }); const st = Object.fromEntries(A.loadMail(d, 'P3').map((m) => [m.title.split(' ')[1], m.status]));
  ok('受け取り箱: 済んだカード（PR マージ済み・answered 済み）の答えの mail は道具が自分で済みにし、まだの答えは渡す（2026-12-15）', st['c-merged'] === 'done' && st['c-acted'] === 'done' && st['c-open'] === 'read', JSON.stringify(st));
  rmSync(d, { recursive: true, force: true }); }
{ const A = await import('../bin/auto.mjs'); const d = mkdtempSync(join(tmpdir(), 'conf-'));
  const f = A.mailAdd(d, 'P0', { from: 'P3', title: '直して', body: 'b', now: '2026-12-16T00:00:00Z' }); const r = A.mailReply(d, f, '確かめた: 回っている。停止は解消済み。', { now: '2026-12-16T01:00:00Z' });
  const before = A.loadMail(d, 'P3').find((m) => m.file === r.reply); const c = A.mailConfirm(d, r.reply, { checked: 'audit に件が無いことを確かめた' }); const after = A.loadMail(d, 'P3').find((m) => m.file === r.reply);
  ok('mail-confirm: 返事の本文が送り主の「確かめた:」で始まっても確かめ済みとみなさず、依頼元が閉じられる（2026-12-16）', !before.confirmed && !c.already && after.status === 'done' && after.confirmed, JSON.stringify({ b: before.confirmed, c, s: after.status }));
  rmSync(d, { recursive: true, force: true }); }
{ const w = [{ id: 'p3-m-7780', since: '2026-01-10' }, { id: 'p3-m-7780-02', since: '2026-01-11' }, { id: 'p3-m-778', since: '2026-01-10' }, { id: 'p4-step', since: '2026-01-10' }, { id: 'p4-step2', since: '2026-01-11' }];
  const f = foldApprovals(w, '2026-01-11', []);
  ok('カードを畳む: 出し直した -02・番号つきが待っていれば古い方は数えない。数字で終わる id は「-」付きだけ（778 と 7780 を取り違えない・2026-12-17）', f.active.map((a) => a.id).join() === 'p3-m-7780-02,p3-m-778,p4-step2' && f.stale.every((a) => /出し直し済み/.test(a.why)), JSON.stringify(f.active.map((a) => a.id))); }
ok('秘書: 音声向けの文は「PR 7643 で」も消し、「12/17」の日付は残す（2026-12-17）', voiceText('PR 7643 で直す') === 'で直す' && voiceText('数え方の直し PR #7800 を入れるか') === '数え方の直し を入れるか' && voiceText('12/17 の見直し案 3 つを採るか').includes('12/17'), JSON.stringify([voiceText('PR 7643 で直す'), voiceText('数え方の直し PR #7800 を入れるか')]));
{ const A = await import('../bin/auto.mjs'); const d = mkdtempSync(join(tmpdir(), 'settle2-'));
  const f = A.mailAdd(d, 'P3', { from: 'P0', title: 'ダッシュボードの答え c-st', body: 'b', now: '2026-12-15T00:00:00Z' }); const r = A.mailReply(d, f, '受けました。answered に入れた。', { from: 'P3', now: '2026-12-15T01:00:00Z' });
  A.mailAdd(d, 'P0', { from: 'P3', title: 'ダッシュボードの答え c-no', body: 'b', now: '2026-12-15T00:00:00Z' });
  const o = { approvals: { waiting: [], decided: [{ id: 'c-st', pr: 7100 }, { id: 'c-no' }] }, threads: { list: [] } };
  A.markMailRead(d, 'P0', '2026-12-15T02:00:00Z', { settled: A.answerSettled(o, [7100]) }); const st = Object.fromEntries(A.loadMail(d, 'P0').map((m) => [m.title, m.status]));
  ok('受け取り箱: 担当からの返事（返事: ダッシュボードの答え）も、カードが済んでいれば依頼元の道具が閉じる。決まった一覧のカードは state が無くても決まったとみなす（2026-12-17 P0: 34 通）', st['返事: ダッシュボードの答え c-st'] === 'done' && st['ダッシュボードの答え c-no'] === 'read', JSON.stringify(st));
  rmSync(d, { recursive: true, force: true }); }
{ const A0 = await import('../bin/auto.mjs'); ok('返事の人待ち: 「人の判断が要る」「人の OK 待ち」を拾い、ふつうの文は拾わない', A0.HUMAN_ASK_RE.test('定期実行の作り直しは人の判断が要る。') && A0.HUMAN_ASK_RE.test('人の OK 待ち') && !A0.HUMAN_ASK_RE.test('人の作業はない')); }
{ const A = await import('../bin/auto.mjs'); const d = mkdtempSync(join(tmpdir(), 'qa1221-'));
  const reg = { projects: [{ code: 'P1', name: 'a', threads: [{ role: 'x', code: 'P1-10', url: 'https://claude.ai/code/project/chan_AAA?thread=cmsg_1' }] }, { code: 'P3', name: 'b', threads: [{ role: 'qa', code: 'P3-90', url: 'https://claude.ai/code/project/chan_BBB?thread=cmsg_2' }] }] };
  const pl = A.prPlace({ number: 1, thread: 'https://claude.ai/code/project/chan_AAA?thread=cmsg_unknown', files: ['.githooks/pre-push'] }, reg, [{ project: 'P3', paths: ['.githooks/**'] }]);
  ok('PR の担当: 一覧に無いスレッドでも、リンクのプロジェクトへ（変えたファイルの推定より先・2026-12-21）', pl && pl.pcode === 'P1' && !pl.guess, JSON.stringify(pl));
  const its = [{ kind: 'mailslow', label: '返事が遅れている', who: 'P0', what: 'w', project: 'P0' }, { kind: 'infra', label: 'インフラ', who: 'h', what: 'w', project: 'P0' }];
  const f1 = A.nudgeFiles(d, its, '2026-12-21T00:00:00Z', reg); const txt = f1.length ? readFileSync(f1[0], 'utf8') : '';
  const f2 = A.nudgeFiles(mkdtempSync(join(tmpdir(), 'qa1221b-')), [its[1]], '2026-12-21T00:00:00Z', reg);
  ok('催促: 止まりがあれば品質担当（role: qa）へ全部を 1 件で（for 付き・1 日 1 回）。インフラだけの日は置かない（2026-12-21）', f1.length === 1 && f1[0].split('\\').join('/').endsWith('P3/2026-12-21_hub_nudge.md') && /\nfor: P3-90\n/.test(txt) && txt.includes('全部 2 件') && f2.length === 0 && A.nudgeFiles(d, its, '2026-12-21T03:00:00Z', reg).length === 0, txt.slice(0, 200));
  const ops = { duties: [{ id: 'inbox', role: 'inbox', seen: 'handoff', max_gap_h: 14, project: '*' }] }; const pat = { records: [{ path: 'r/replies/sheet_x_20261219/20261219T151554Z_reply.md', at: '2026-12-19T15:15:54Z', handed: null }] };
  const apv = { waiting: [], decided: [{ id: 'p3-sheet-x', sheet: '/review/sheets/sheet_x_20261219' }] };
  const s0 = A.opsStatus(ops, { patrol: pat, approvals: apv, now: '2026-12-20T15:00:00Z', gitAt: () => '' })[0]; const s1 = A.opsStatus(ops, { patrol: pat, approvals: apv, answered: { inChat: { 'p3-sheet-x': true } }, now: '2026-12-20T15:00:00Z', gitAt: () => '' })[0];
  ok('役の動き: 計画シートの答えも、そのシートを指すカードが answered にあれば渡し済み（2026-12-21）', !!s0.lapse && !s1.lapse, `${s0.lapse}|${s1.lapse}`);
  rmSync(d, { recursive: true, force: true }); }
{ const A = await import('../bin/auto.mjs');
  // 2026-12-22 別 PC（ローカル型）の報告: アプリのセッション（local_…）の許可待ちがダッシュボードに出ない・写しと検査が促し合う
  const d = mkdtempSync(join(tmpdir(), 'loc-')); mkdirSync(join(d, 'threads')); mkdirSync(join(d, 'ops'));
  writeFileSync(join(d, 'setup.json'), JSON.stringify({ answers: { use: 'auto', dashboard: 'local', leads: 'local' } })); writeFileSync(join(d, 'ops', '.templates.json'), JSON.stringify({ _kind: 'local' }));
  writeFileSync(join(d, 'threads', 'a.json'), JSON.stringify({ role: 'A', updated: '2026-12-20', now: 'x' })); writeFileSync(join(d, 'threads', 's.json'), JSON.stringify({ role: '[Scheduled] P0 hub-duty', updated: '2026-12-20', now: 'x', scheduled: '毎時' }));
  ok('ローカル型: ステータスに session が無い・定期実行のスレッドでも検査は誤りにしない（型は上げた時の判定で決める）', A.hubKind(d) === 'local' && A.threadSessionErrors(d).length === 0, JSON.stringify(A.threadSessionErrors(d)));
  ok('アプリのセッションの状態: 入力待ち→人を待つ・作業中→動いている・それ以外→済み', A.appState('入力待ち') === 'blocked' && A.appState('作業中') === 'working' && A.appState('完了') === 'done' && A.APP_SESSION.test('local_ab-12'));
  const now = '2026-12-22T01:00:00Z'; const none = { waiting: [], decided: [], errors: [] };
  const put = (rows) => { const st = A.liveSession(A.appSessionLines(rows), A.sessionKeys(A.loadThreads(d), A.loadRegistry(d)), now); writeFileSync(join(d, 'threads', 'hub-live.json'), JSON.stringify(st)); const th = A.loadThreads(d); return A.renderRoom([], {}, { today: '2026-12-22', now, approvals: none, registry: A.loadRegistry(d), threads: th, live: A.loadLive(d, th) }); };
  const h1 = put('local_aa11  資料を直す  入力待ち\nlocal_bb22  図  作業中');
  ok('ローカル型の写し: 許可待ちのアプリのセッションは Action Required に何を押すか付きで出て数える', h1.includes('data-elsewhere="thread-app"') && /アプリのセッション「資料を直す」を開いて/.test(h1) && /Action Required<\/div><div class="v">1</.test(h1));
  const h2 = put('local_aa11  資料を直す  完了\nlocal_bb22  図  作業中');
  ok('ローカル型の写し: 許可を済ませたら次の写しで一覧から外れる', !h2.includes('data-elsewhere="thread-app"') && /Action Required<\/div><div class="v">0</.test(h2));
  ok('ローカル型の写し: 写しのファイルができても検査は session を求めない', A.threadSessionErrors(d).length === 0);
  ok('hub 当番の促し: ローカル型はアプリのセッション一覧から写す手順を出す', /アプリのセッション一覧/.test(A.liveDue({}, { list: [{ id: 'a', session: 'local_aa11', updated: '2026-12-21' }] }, { projects: [{ id: 'P0' }] }, now, 'local')));
  const t = mkdtempSync(join(tmpdir(), 'tplk2-')); mkdirSync(join(t, 'ops')); mkdirSync(join(t, 'ops-local')); writeFileSync(join(t, 'ops', 'P0.md'), 'cloud PR\n'); writeFileSync(join(t, 'ops-local', 'P0.md'), 'local land\n');
  const dl = mkdtempSync(join(tmpdir(), 'hubk-')); A.syncHubTemplates(dl, t, { kind: 'local', env: {} });
  ok('上げたとき: ローカル型の判定を記録し、手順書のひな形もローカル型で出す', A.hubKind(dl) === 'local' && readFileSync(join(dl, 'ops', 'P0.md'), 'utf8').startsWith('local'));
  const sd = A.shelfDefault(d); ok('これまでの成果: 手元のサーバーの型は room.json の shelf が無くても、サーバーが出すフォルダを棚にする（無ければ出さない）', sd === null || typeof sd.shelf === 'object');
  rmSync(d, { recursive: true, force: true }); rmSync(dl, { recursive: true, force: true }); rmSync(t, { recursive: true, force: true }); }
{ const A = await import('../bin/auto.mjs');
  // 2026-12-22 秘書の知らせ: 答えたカード（answered）のあとの新しい人待ちが、そのカードを理由に Action Required に出なかった
  const reg = { projects: [{ id: 'P9', code: 'P9', name: 'x', threads: [{ role: 'P9-C1 試し', code: 'P9-C1', url: '' }] }] };
  const card = { id: 'p9-c1-start', from: 'P9-C1 試し', thread: 'https://example.invalid/t1', ask: 'どこから始めるか', options: ['a', 'b'], since: '2026-12-22' };
  const st = (answered) => ({ list: [{ id: 'p9-c1', role: 'P9-C1 試し', updated: '2026-12-22', now: 'x', waiting: '人が刷って合い方を知らせる', answered }], errors: [] });
  const w = (answered) => A.threadWaits({ today: '2026-12-22', approvals: { waiting: [card], decided: [], errors: [] }, registry: reg, threads: st(answered) });
  ok('人待ち: 答えたカード（answered）は「ボタンがある」に数えず、そのあとの人待ちを Action Required に出す', w(['p9-c1-start']).length === 1 && w([]).length === 0, JSON.stringify([w(['p9-c1-start']).length, w([]).length]));
}
{ const A = await import('../bin/auto.mjs');
  // 再整理の提案（2026-12-25 計画シート info_ripen）: 消さない変更（do）と、まとめる・消す（ask）に分ける
  const d = mkdtempSync(join(tmpdir(), 'tidy-')); const ex = join(d, 'ex'); for (const k of ['alpha/deck', 'beta', 'gamma']) mkdirSync(join(ex, k), { recursive: true }); mkdirSync(join(d, 'areas'));
  const cj = (k, cards, extra = 0) => writeFileSync(join(ex, k, 'cards.json'), JSON.stringify({ hash: Object.fromEntries([...cards, ...Array(extra).fill(0)].map((_, i) => [`h${i}`, 'x'])), cards }));
  cj('alpha', [{ id: 'foul-01', title: '汚れは 3 か月で 2 倍になる', topics: ['伝熱', '保守'], hash: 'new', updated: '2026-01-10 09:00' }, { id: 'memo-01', title: '洗い方の候補', state: 'memo', topics: ['保守'], updated: '2025-11-01 09:00' }, { id: 'gone-01', title: '前の見積もり', state: 'old', topics: ['伝熱'], updated: '2025-10-01 09:00' }, { id: 'bare-01', title: '題だけ', updated: '2026-01-10 09:00' }], 2);
  cj('beta', [{ id: 'foul-02', title: '汚れは 3 か月で 2 倍になった', topics: ['伝熱', '保守', '地図に無い語'], updated: '2026-01-10 09:00' }]);
  cj('gamma', [{ id: 'far-01', title: 'まったく別の話', topics: ['保守'], updated: '2026-01-10 09:00' }]);
  writeFileSync(join(ex, 'alpha', 'deck', 'deck.json'), JSON.stringify({ graph: { nodes: [{ id: 's1', props: { cards: ['foul-01', 'none-09'], cards_seen: { 'foul-01': 'before' } } }] } }));
  writeFileSync(join(d, 'areas', 'heat.md'), '# 熱\n## 案件: HX の汚れ\n## 案件: HX 徹底調査\n## 案件: HX の差分\n## 案件: 掃除と HX\n## 案件: ポンプ\n');
  writeFileSync(join(d, 'map.json'), JSON.stringify({ graph: { nodes: [{ id: 'a', type: 'topic', name: '伝熱' }, { id: 'b', type: 'keyword', name: '保守' }, { id: 'c', type: 'entry', name: '地図に無い語' }] } }));
  const cfg = { shelf: { explain_dir: ex, groups: [] }, tidy: { areas_dir: join(d, 'areas'), map: join(d, 'map.json') } };
  const inp = A.tidyInputs(cfg); const p = A.tidyPlan(inp, { today: '2026-01-11' }); const kinds = (l) => l.map((x) => x.kind).sort().join();
  ok('再整理: 読む物（名前の無い枚数・節・地図の語・資料のずれ）', inp.unnamed.alpha === 2 && inp.sections.length === 5 && inp.map.length === 2 && inp.docs.map((x) => x.why).sort().join() === 'changed,missing', JSON.stringify([inp.unnamed, inp.sections.length, inp.map, inp.docs]));
  ok('再整理: 消さない変更は do（名前・分野の語・地図・関連・メモ・資料）', kinds(p.do) === 'doc,map,memo,name,related,topics' && p.do.find((x) => x.kind === 'related').cases.join() === 'alpha,gamma,beta'.split(',').sort().join() && p.do.find((x) => x.kind === 'map').words.join() === '地図に無い語', kinds(p.do) + JSON.stringify(p.do.find((x) => x.kind === 'related')));
  ok('再整理: まとめる・消すは ask（案件をまたぐ題の重なり・古い印・同じ語の節 4 つ・分野の語が同じ案件）', kinds(p.ask) === 'cases,old,overlap,sections' && p.ask.find((x) => x.kind === 'sections').sections.length === 4 && p.ask.find((x) => x.kind === 'overlap').cards.join() === 'alpha#foul-01,beta#foul-02', kinds(p.ask));
  ok('再整理: もう同じテーマに並んでいる案件は「まとめる」に出さない', !A.tidyPlan({ ...inp, groups: [{ title: '熱', rows: ['alpha', 'beta'] }] }, { today: '2026-01-11' }).ask.some((x) => x.kind === 'cases'));
  const g = A.tidyPlan(inp, { today: '2026-01-11', only: 'gamma' }); ok('再整理: --case は、その案件が関わる提案と節だけ', kinds(g.do) === 'related' && kinds(g.ask) === 'sections', kinds(g.do) + '/' + kinds(g.ask));
  { const c2 = { shelf: { explain_dir: 'docs/ex/out' }, tidy: { scripts_dir: 'docs/ex' } }; const B = { hash: { a: 1, b: 1 }, cards: [{ id: 'k-1' }] };
    const run = (rows, aft) => A.tidyAdditive(rows, c2, () => B, () => aft);
    ok('再整理: 消さない変更だけの検査（置き場の中の追加と変更・カードが減らない・名前が消えない）', run([['M', 'docs/ex/x/explain.json'], ['A', 'docs/ex/out/x/appendix/t.html'], ['M', 'docs/ex/out/x/cards.json']], { hash: { a: 1, b: 1, c: 1 }, cards: [{ id: 'k-1' }, { id: 'k-2' }] }).length === 0
      && run([['D', 'docs/ex/x/old.md']], B).length === 1 && run([['M', 'tools/a.js']], B).length === 1 && run([['R100', 'docs/ex/y/explain.json']], B).length === 1
      && run([['M', 'docs/ex/out/x/cards.json']], { hash: { a: 1, b: 1 }, cards: [] })[0].includes('k-1') && run([['M', 'docs/ex/out/x/cards.json']], { hash: { a: 1 }, cards: [{ id: 'k-1' }] }).length === 1 && run([], B).length === 1); }
  writeFileSync(join(d, 'room.json'), JSON.stringify(cfg)); const [code, out] = quiet(() => A.main(['tidy', '--dir', d, '--today', '2026-01-11', '--write']));
  ok('再整理: コマンドは人に聞く提案があれば 2 で終わり、--write は tidy.json だけ書く', code === 2 && out.includes('■ 人に聞く') && JSON.parse(readFileSync(join(d, 'tidy.json'), 'utf8')).ask.length === 4 && A.tidyPlan(A.tidyInputs({ shelf: { explain_dir: join(d, 'none') } }), {}).ask.length === 0, String(code));
  rmSync(d, { recursive: true, force: true }); }
{ const A = await import('../bin/auto.mjs');
  // 案件を始めると、常駐レポートの台本（カードのひな形）も置く（2026-12-25 計画シート info_ripen）
  const d = mkdtempSync(join(tmpdir(), 'init-')); const hub = join(d, 'hub'); mkdirSync(hub); writeFileSync(join(hub, 'setup.json'), JSON.stringify({ explain_paths: [`${d.split('\\').join('/')}/ex/{theme}/**`] }));
  const [code, out] = quiet(() => A.main(['init', 'fouling', '--dir', hub])); const f = join(d, 'ex', 'fouling', 'explain.json');
  const has = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  ok('立ち上げ: init は常駐レポートの台本も置く（名前つきのメモのカード・付録の置き場）', code === 0 && has && has.id === 'fouling' && has.findings[0].id === 'find-01' && has.findings[0].state === 'memo' && existsSync(join(d, 'ex', 'fouling', 'appendix')) && out.includes('explain.json'), out);
  rmSync(d, { recursive: true, force: true }); }
console.log(`\n${results.length - failed.length}/${results.length} 件`);
process.exit(failed.length ? 1 : 0);
