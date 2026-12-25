// usage.mjs — 使用量メーター（2026-12-01 計画シート usage_meter_20261201）。依存ゼロ（Node 18+）。
//   GitHub Actions: 請求 API（読み取り専用の鍵）の実測。鍵が無ければ実行記録からの推定。結果は usage ブランチの github.json 1 つ。
//   Claude: 人が送った週の % の直近の傾き（土日は学んだ倍率）で延ばす（2026-12-09 usage_est_20261209）。送った % が無い間だけ、
//           動いたセッション（コミットの Claude-Session 行）× 時間 × モデルの重み ＋ 定期実行の宣言（operations.json）× 倍率。入力は受け口（replies/usage/）か秘書の伝言（mail/*/ の「Claude 使用量: 42%」）。
//   ダッシュボードは上の数字欄（≡ で選ぶ）に数字だけを出す（説明は指を置いたときの title。2026-12-01 ユーザー「数字の下は不要」）。何かを止めたり、人に聞いたりはしない（見るだけの数字）。
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
export const USAGE_DEFAULTS = {
  branch: 'usage', file: 'github.json', every_hours: 20, // GitHub を読み直す間隔（Actions に相乗りするので、これより短い回は何もしない）
  included_minutes: 2000, // 無料枠（個人の Free）。Pro は 3,000
  weights: { haiku: 1, sonnet: 3, opus: 5 }, default_model: 'opus', // 手で頼んだスレッドのモデル（分からないので既定）
  duty_minutes: 4, // 定期実行 1 回のおおよその稼働（分）
  full_points: 1000, // 手入力が無い間の仮の換算: 7 日で この点数 = 100%（Opus 200 時間）。最初の手入力で置き換わる
  stale_days: 7, // 手入力がこれより古いと「◯ 日前」を目立たせる（カードにはしない）
  reset: null, // 週の上限が戻る時刻 { dow: 0〜6（日〜土）, hour, tz: 時差（時間）}。claude.ai の使用量の画面の「◯（金）にリセット」。無ければ直近 7 日で数える
  inputs: [], // 設定に書いた手入力 [{ at, pct }]（立ち上げのときの 1 回目など）
  // トークン設定（2026-12-04 計画シート token_budget_20261204）
  claude_file: 'claude.json', // usage ブランチの、セッションごとの実測の置き場（{ rows: [...] }）
  fat_tokens: 200000, // 文脈がこれを超えたスレッドは要点を渡して新しいスレッドへ移る
  pace_window_h: 1, // ペース調整: 100% に届く時刻がリセットの前後この時間以内なら何もしない（2026-12-09 人の目標）
  pace_save_h: 6, // これより早く届く見込みなら「つかうな」（1〜6 時間早いなら「だいじに」・遅れれば「ガンガン」）
  brake_pct: 80, // 週の見込み（幅が無いとき）がこれ以上で、全案件を「つかうな」にする（知らせるだけ）。null で自動ブレーキを切る
  keep_days: 35, // 実測の行を残す日数
  token_mode: 'careful', // 何も選ばない案件の既定のトークン設定
  // インフラ（常に回る仕組み）の見張り（2026-12-12 計画シート infra_token_20261212）
  infra_budget_pct: 10, infra_role_day_usd: 1, // インフラの目安（週の %）。見込みがこれを超えたら System Issues に出し、担当のプロジェクトへ直しの依頼を送る
  infra_threads: [], // 定期実行のほかにインフラに数えるスレッドの code（例 運用の点検）。定期実行（kind: infra）と番人（watcher）はいつもインフラ
};
export const STANCES = {
  go: { name: 'ガンガン', model: 'Opus 可・並列のサブエージェントも可', schedule: '定期実行は今のまま', work: '速さ優先' },
  careful: { name: 'だいじに', model: '普段は Sonnet・難所だけ Opus', schedule: '定期実行の間隔を伸ばす', work: '作業はまとめて 1 回で行う・文脈が 20 万トークンを超えたら引き継ぐ' },
  save: { name: 'つかうな', model: 'Haiku か Sonnet', schedule: 'hub 当番のほかの定期実行は止める', work: '重要・急ぎの案件だけ進め、ほかは待つ' },
};
// 自律研究の役ごとのモデル（2026-12-04 計画シート auto_tokens_20261204）。トークン設定で一段上下する。brief.yaml の models: で役ごとに上書きできる
// lead=統括 research=研究 eval=Evaluator think=説明者の考える側（何を言うか・構成） make=説明者の作る側（台本の組み立て・ビルド） read=起きて答えを読むだけの回
export const AUTO_ROLES = { lead: '統括', research: '研究', eval: 'Evaluator', think: '説明者（考える）', make: '説明者（作る）', read: '起きて読むだけ' };
export const AUTO_MODELS = {
  go: { lead: 'opus', research: 'opus', eval: 'sonnet', think: 'opus', make: 'sonnet', read: 'haiku' },
  careful: { lead: 'sonnet', research: 'opus', eval: 'sonnet', think: 'opus', make: 'sonnet', read: 'haiku' },
  save: { lead: 'sonnet', research: 'sonnet', eval: 'sonnet', think: 'sonnet', make: 'sonnet', read: 'haiku' },
};
export function autoModels(mode, override) {
  const base = { ...(AUTO_MODELS[mode] || AUTO_MODELS.careful) };
  const ok = (m) => ['opus', 'sonnet', 'haiku'].includes(String(m || '').toLowerCase());
  if (mode !== 'save' && override && typeof override === 'object') for (const [k, v] of Object.entries(override)) if (AUTO_ROLES[k] && ok(v)) base[k] = String(v).toLowerCase(); // つかうな（ブレーキ）は上書きより強い
  return base;
}
// 案件ごとの効き目: その案件のセッションの費用（累計の差）を、起床の回数と済んだ問いの数で割る。since（型を入れた日）の前後に分ける
export function caseTokenStats(rows, sessions, wakes, doneDates, since) {
  const ids = new Set(sessions); const by = {};
  for (const r of rows || []) if (r && ids.has(r.session) && Number.isFinite(Date.parse(r.at))) (by[r.session] ||= []).push(r);
  const cut = since ? Date.parse(since) : NaN; const part = { before: { cost: 0, opus: 0 }, after: { cost: 0, opus: 0 } };
  for (const rs of Object.values(by)) {
    rs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    let prev = { cost: 0, by_model: {} };
    for (const r of rs) {
      const d = Math.max(0, Number(r.cost || 0) - Number(prev.cost || 0));
      const op = Object.entries(r.by_model || {}).filter(([m]) => /opus/i.test(m)).reduce((a, [, v]) => a + Number(v || 0), 0) - Object.entries(prev.by_model || {}).filter(([m]) => /opus/i.test(m)).reduce((a, [, v]) => a + Number(v || 0), 0);
      const k = Number.isFinite(cut) && Date.parse(r.at) >= cut ? 'after' : 'before';
      part[k].cost += d; part[k].opus += Math.max(0, op); prev = r;
    }
  }
  const cnt = (xs) => { const b = (xs || []).filter((x) => Number.isFinite(cut) && Date.parse(x) < cut).length; return { before: Number.isFinite(cut) ? b : (xs || []).length, after: Number.isFinite(cut) ? (xs || []).length - b : 0 }; };
  const w = cnt(wakes); const q = cnt(doneDates);
  const per = (c, n) => (n > 0 ? Math.round((c / n) * 100) / 100 : null);
  const side = (k) => ({ cost: Math.round(part[k].cost * 100) / 100, opus_share: part[k].cost > 0 ? Math.round((part[k].opus / part[k].cost) * 100) / 100 : null, wakes: w[k], done: q[k], per_wake: per(part[k].cost, w[k]), per_done: per(part[k].cost, q[k]) });
  return { since: since || '', before: side('before'), after: side('after') };
}
// 直前のリセットの時刻（ミリ秒）。reset が無ければ 7 日前
export function weekStart(t, c) {
  const r = c.reset; if (!r || r.dow === undefined) return t - 7 * DAY;
  const tz = Number(r.tz ?? 9) * HOUR; const local = new Date(t + tz);
  let x = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), Number(r.hour || 0)) - tz;
  x -= ((local.getUTCDay() - Number(r.dow) + 7) % 7) * DAY;
  if (x > t) x -= 7 * DAY;
  return x;
}
export const usageConfig = (cfg) => ({ ...USAGE_DEFAULTS, ...((cfg && cfg.usage) || {}), weights: { ...USAGE_DEFAULTS.weights, ...((cfg && cfg.usage && cfg.usage.weights) || {}) } });

const git = (cwd, args, timeout = 20000) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout, maxBuffer: 64 * 1024 * 1024 }); } catch { return null; } };
const fetchRef = (cwd, name) => git(cwd, ['fetch', '-q', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`], 30000) !== null;
const monthOf = (iso) => String(iso).slice(0, 7);
const daysIn = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };

// ---- GitHub ----
// 月の使った分数から、月末の見込み（今月の経過日数で割って月の日数を掛ける）
export function projectMonth(used, now) {
  const ym = monthOf(now); const t = new Date(now);
  const elapsed = Math.max((t - Date.parse(`${ym}-01T00:00:00Z`)) / DAY, 0.25);
  return Math.round((used / elapsed) * daysIn(ym));
}
// 請求 API（GET /users/{u}/settings/billing/usage）の usageItems から、今月の Actions の分数を足す
export function minutesFromBilling(items, ym) {
  return Math.round((items || []).filter((x) => String(x.product || '').toLowerCase() === 'actions' && /minute/i.test(String(x.unitType || '')) && String(x.date || '').slice(0, 7) === ym).reduce((a, x) => a + Number(x.quantity || 0), 0));
}
// 実行記録からの推定: 1 回ごとに始まり〜終わりを分に切り上げて足す（ジョブごとの切り上げの近似。このリポジトリだけ・他のリポジトリは入らない）
export function minutesFromRuns(runs, ym) {
  return (runs || []).filter((r) => String(r.run_started_at || r.created_at || '').slice(0, 7) === ym && r.status === 'completed' && r.conclusion !== 'skipped')
    .reduce((a, r) => a + Math.max(1, Math.ceil((Date.parse(r.updated_at) - Date.parse(r.run_started_at || r.created_at)) / 60000) || 0), 0);
}
async function getJson(url, token) {
  const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (!res.ok) throw new Error(`${res.status} ${url.replace(/\?.*/, '')}`);
  return res.json();
}
// 1 回読む。鍵（BILLING_READ_TOKEN）があれば請求 API、無ければ（または失敗したら）GITHUB_TOKEN で実行記録から推定
export async function readGithub({ user, repo, now, included, billingToken, runToken }) {
  const ym = monthOf(now); const out = { fetched_at: now, month: ym, included_min: included };
  if (billingToken && user) {
    try {
      const [y, m] = ym.split('-').map(Number);
      const j = await getJson(`https://api.github.com/users/${user}/settings/billing/usage?year=${y}&month=${m}`, billingToken);
      return { ...out, source: 'billing', used_min: minutesFromBilling(j.usageItems, ym), projected_min: projectMonth(minutesFromBilling(j.usageItems, ym), now) };
    } catch (e) { out.billing_error = String(e.message).slice(0, 120); }
  }
  if (!repo) return { ...out, source: 'none' };
  const runs = [];
  for (let page = 1; page <= 20; page++) {
    const j = await getJson(`https://api.github.com/repos/${repo}/actions/runs?created=%3E%3D${ym}-01&per_page=100&page=${page}`, runToken);
    runs.push(...(j.workflow_runs || [])); if (!j.workflow_runs || j.workflow_runs.length < 100) break;
  }
  const used = minutesFromRuns(runs, ym);
  return { ...out, source: 'runs', used_min: used, projected_min: projectMonth(used, now), runs: runs.length };
}
// usage ブランチの github.json（無ければ null）
export function loadGithub(cwd, c = USAGE_DEFAULTS, fetch = true) {
  if (fetch) fetchRef(cwd, c.branch);
  const s = git(cwd, ['show', `origin/${c.branch}:${c.file}`]);
  try { return s ? JSON.parse(s) : null; } catch { return null; }
}

// ---- Claude ----
// コミットからセッションごとの時刻を集める: { session: [時刻…] }
export function sessionsFromLog(text) {
  const out = {}; let at = '';
  for (const line of String(text || '').split('\n')) {
    const d = /^@@ (\S+)$/.exec(line); if (d) { at = d[1]; continue; }
    const s = /^Claude-Session:\s*(\S+)/.exec(line.trim()); if (s && at) (out[s[1]] ||= []).push(at);
  }
  return out;
}
// 点数: セッションは（コミットのあった 30 分の枠 × 30 分）× 重み。定期実行は cron の回数 × 稼働 × 重み
export function claudePoints(sessions, duties, c, from, to) {
  const w = (m) => c.weights[String(m || c.default_model).toLowerCase()] ?? c.weights[c.default_model];
  let pts = 0; let hours = 0; let n = 0;
  for (const ts of Object.values(sessions)) {
    const byDay = {};
    for (const t of ts) { const x = Date.parse(t); if (x >= from && x < to) (byDay[new Date(x).toISOString().slice(0, 10)] ||= []).push(x); }
    if (Object.keys(byDay).length) n++;
    // 動いた時間は「コミットのあった 30 分の枠の数 × 30 分」（最初と最後の間を全部数えると、1 日中開いたままのセッションが膨らむ）
    for (const xs of Object.values(byDay)) { const h = new Set(xs.map((x) => Math.floor(x / (HOUR / 2)))).size / 2; hours += h; pts += h * w(); }
  }
  for (const d of duties || []) { const runs = cronRunsPerDay(d.cron) * ((to - from) / DAY); const h = (runs * c.duty_minutes) / 60; hours += h; pts += h * w(d.model || 'sonnet'); }
  return { points: pts, hours, sessions: n };
}
// cron の 1 日あたりの回数（分・時・曜日だけを見るおおよそ）
export function cronRunsPerDay(expr) {
  const f = String(expr || '').replace(/^CRON_TZ=\S+\s+/, '').trim().split(/\s+/); if (f.length < 5) return 0;
  const count = (s, max) => (s === '*' ? max : s.split(',').reduce((a, p) => { const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(p); if (!m) return a; const lo = m[1] === '*' ? 0 : Number(m[1]); const hi = m[2] ? Number(m[2]) : m[1] === '*' || m[3] ? max - 1 : lo; return a + Math.floor((hi - lo) / Number(m[3] || 1)) + 1; }, 0));
  const dow = f[4] === '*' ? 7 : count(f[4], 7);
  return count(f[0], 60) * count(f[1], 24) * (dow / 7);
}
// 手入力: [{ at, pct, via }] 新しい順
export function parseUsageInput(text) {
  const m = /claude[_ ]?(?:week[_ ]?pct|使用量)\s*[:：]\s*(\d{1,3}(?:\.\d+)?)\s*%?/i.exec(String(text || ''));
  return m ? Math.min(Number(m[1]), 100) : null;
}
export function loadInputs(cwd, dir, places) {
  const out = [];
  const replies = String(places?.replies || 'docs/reviews/replies/').replace(/\/*$/, '/');
  fetchRef(cwd, 'review-replies');
  const ls = git(cwd, ['ls-tree', '-r', '--full-tree', '--name-only', 'origin/review-replies', '--', `${replies}usage/`]) || '';
  for (const f of ls.split('\n').filter(Boolean).slice(-80)) {
    const at = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(f); const pct = parseUsageInput(git(cwd, ['show', `origin/review-replies:${f}`]));
    if (at && pct !== null) out.push({ at: `${at[1]}-${at[2]}-${at[3]}T${at[4]}:${at[5]}:${at[6]}Z`, pct, via: 'ダッシュボード' });
  }
  const local = join(dir, '.local', 'replies', 'usage'); // 手元の受け口（serve）
  if (existsSync(local)) for (const f of readdirSync(local)) { const at = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(f); const pct = parseUsageInput(readFileSync(join(local, f), 'utf8')); if (at && pct !== null) out.push({ at: `${at[1]}-${at[2]}-${at[3]}T${at[4]}:${at[5]}:${at[6]}Z`, pct, via: 'ダッシュボード' }); }
  const mail = join(dir, 'mail'); // 秘書の伝言（to-hub → mail/<P>/<日付>_secretary_*.md）
  if (existsSync(mail)) for (const P of readdirSync(mail)) { const d = join(mail, P); let fs = []; try { fs = readdirSync(d).filter((x) => x.endsWith('.md')); } catch { continue; } for (const f of fs) { const s = readFileSync(join(d, f), 'utf8'); const pct = parseUsageInput(s); if (pct === null) continue; const at = (/^(?:at|date|sent):\s*["']?([0-9T:\-+.Z ]{10,})/m.exec(s) || [])[1] || `${f.slice(0, 10)}T00:00:00Z`; if (!Number.isNaN(Date.parse(at))) out.push({ at: new Date(Date.parse(at)).toISOString(), pct, via: '秘書' }); } }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
// ---- 送った % から推定する（2026-12-09 計画シート usage_est_20261209・4 件とも推奨）----
// 物差しは人が送った週の %。速さ（%/時）は平日と土日で別々に持つ（2026-12-09 人「平日に多く使うからといって土日に倍率がかかるわけではない」）:
//   直近 3 点の傾き（今週の速さ）は、その区間が主に平日なら平日の速さ、主に土日なら土日の速さとして使う。
//   もう一方は過去の送信の区間から最小二乗で出した、その曜日の種類の実測の平均（o.rd・o.re）。無ければ直近の速さ。
// % が下がったらそこから新しい期間（リセット券）。cuModel はページのグラフでも toString で同じものを動かす（外の名前を使わない・ES5）。
export function cuModel(pts, o) {
  var H = 3600000;
  var isWe = function (x) { var d = new Date(x + o.tz * H).getUTCDay(); return d === 0 || d === 6; };
  var weFrac = function (a, b) { var we = 0, all = 0; for (var x = a; x < b; x += H) { var part = (Math.min(b, x + H) - x) / H; all += part; if (isWe(x)) we += part; } return all > 0 ? we / all : 0; };
  var slope = function (seg) { if (seg.length < 2) return null; var g = seg[Math.max(0, seg.length - 3)], f = seg[seg.length - 1], h = (f.t - g.t) / H; return h >= 0.5 ? { r: (f.p - g.p) / h, we: weFrac(g.t, f.t) >= 0.5, span: h } : null; };
  var d = 0; for (var i = 1; i < pts.length; i++) if (pts[i].p < pts[i - 1].p) d = i;
  var per = pts.slice(d); var start = d > 0 ? per[0].t : o.ws; var sl = slope(per);
  if (!sl && per.length === 1 && d === 0) { var h1 = (per[0].t - o.ws) / H; if (h1 >= 1) sl = { r: per[0].p / h1, we: weFrac(o.ws, per[0].t) >= 0.5 }; }
  if (!sl && d > 0) sl = slope(pts.slice(0, d));
  if (!sl && o.prev !== null && o.prev !== undefined) sl = { r: o.prev, we: false };
  var rd = null, re = null;
  if (sl) { var r = Math.max(0, sl.r); if (sl.we) { re = r; rd = o.rd !== null && o.rd !== undefined ? o.rd : r; } else { rd = r; re = o.re !== null && o.re !== undefined ? o.re : r; } }
  else if (o.rd !== null && o.rd !== undefined && o.re !== null && o.re !== undefined) { rd = o.rd; re = o.re; }
  // 送ってから時間がたつほど、直近の傾きを過去の実測の速さへ寄せる（2026-12-10 人「74% なのに 100% と出た」: 昼の 17 時間の速さ 1.85%/時を 31 時間延ばして外した）。
  //   重み = 傾きを測った時間 :（今 − 最後に送った時刻）。過去の実測（o.rd・o.re）が無ければ寄せない
  if (sl && sl.span && o.now && per.length) { var gap = Math.max(0, (o.now - per[per.length - 1].t) / H), wN = sl.span / (sl.span + gap);
    if (!sl.we && o.rd !== null && o.rd !== undefined) rd = rd * wN + o.rd * (1 - wN);
    if (sl.we && o.re !== null && o.re !== undefined) re = re * wN + o.re * (1 - wN); }
  var last = per.length ? per[per.length - 1] : { t: start, p: 0 };
  var at = function (t) { if (rd === null) return null; var s = last.p; for (var x = last.t; x < t; x += H) s += ((Math.min(t, x + H) - x) / H) * (isWe(x) ? re : rd); return s; };
  var hit = null; if (rd !== null && last.p < 100) for (var x = last.t; x <= o.end; x += H) if (at(x) >= 100) { hit = x; break; }
  return { per: per, start: start, rate: rd === null ? null : (sl ? (sl.we ? re : rd) : rd), rd: rd, re: re, last: last, at: at, hit: hit };
}
// 曜日の種類ごとの実測の速さ（%/時）: 同じ期間の中の続いた 2 回の送信（2〜72 時間・下がっていない）を
// 「平日の時間 × rd ＋ 土日の時間 × re = 増えた %」で最小二乗。どちらの時間も 12 時間に満たなければ学ばない（null）
export function dayRates(asc, c) {
  const tz = Number(c.reset?.tz ?? 9); let a = 0; let b = 0; let d = 0; let y1 = 0; let y2 = 0; let n = 0; let swd = 0; let swe = 0;
  for (let i = 1; i < asc.length; i++) {
    const p = asc[i - 1]; const q = asc[i]; const h = (q.t - p.t) / HOUR;
    if (q.p < p.p || h < 2 || h > 72 || weekStart(p.t, c) !== weekStart(q.t, c)) continue;
    let wd = 0; let we = 0; for (let x = p.t; x < q.t; x += HOUR) { const day = new Date(x + tz * HOUR).getUTCDay(); const part = (Math.min(q.t, x + HOUR) - x) / HOUR; if (day === 0 || day === 6) we += part; else wd += part; }
    const y = q.p - p.p; a += wd * wd; b += wd * we; d += we * we; y1 += wd * y; y2 += we * y; n++; swd += wd; swe += we;
  }
  const det = a * d - b * b;
  if (swd < 12 || swe < 12 || Math.abs(det) < 1e-9) return { rd: null, re: null, n, learned: false };
  const rd = (d * y1 - b * y2) / det; const re = (a * y2 - b * y1) / det;
  if (!(rd > 0) || !(re > 0)) return { rd: null, re: null, n, learned: false };
  return { rd: Math.round(rd * 100) / 100, re: Math.round(re * 100) / 100, n, learned: true };
}
// 週ごとの使い方の揺れ（2026-12-10 人「週によって AI 活用を頑張る時と頑張らない時がある。それも統計的にとらえて学習して」）:
//   過去の週ごとの平均の速さ（期間の最初の点〜最後の点、12 時間以上）を並べ、平均と揺れ（変動係数）を出す。
//   今週の平均の速さ（リセット 0% から、途中リセットならその点から）と比べた「今週の調子」を、観測した時間が短いほど 1 に寄せて掛ける
export function weekLevel(asc, c, t) {
  const H = HOUR; const ws = weekStart(t, c); const byW = new Map();
  for (const x of asc) { const w = weekStart(x.t, c); if (!byW.has(w)) byW.set(w, []); byW.get(w).push(x); }
  const rateOf = (pts, w0, useZero) => { if (!pts.length) return null; let d = 0; for (let i = 1; i < pts.length; i++) if (pts[i].p < pts[i - 1].p) d = i; const per = pts.slice(d);
    const f = d === 0 && useZero ? { t: w0, p: 0 } : per[0]; const l = per[per.length - 1]; const h = (l.t - f.t) / H; return h >= 12 ? { r: (l.p - f.p) / h, h } : null; };
  const past = [...byW.entries()].filter(([w]) => w < ws).map(([w, pts]) => rateOf(pts, w, true)).filter(Boolean).map((x) => x.r).filter((r) => r > 0);
  const mean = past.length ? past.reduce((a, b) => a + b, 0) / past.length : null;
  const sd = past.length >= 2 ? Math.sqrt(past.reduce((a, b) => a + (b - mean) ** 2, 0) / (past.length - 1)) : null;
  const cur = rateOf((byW.get(ws) || []).filter((x) => x.t <= t), ws, true);
  const k = cur ? cur.h / (cur.h + 24) : 0; // 観測 24 時間で半分だけ信じる
  const factor = mean && cur ? Math.max(0.3, Math.min(3, 1 + k * (cur.r / mean - 1))) : 1;
  return { weeks: past.length, mean: mean === null ? null : Math.round(mean * 100) / 100, cv: mean && sd !== null ? Math.round((sd / mean) * 100) / 100 : null, now: cur ? Math.round(cur.r * 100) / 100 : null, factor: Math.round(factor * 100) / 100 };
}
// 外れ方から学ぶ（2026-12-10 人「外れるのは仕方ないが、回を重ねるごとに賢く学習していく仕組みを」）:
//   送るたびに「その前までの送信だけで、その時刻の % を当てたら何点外れたか」を数え直す（速さ・寄せ方も、その時点で分かっていたものだけで）。
//   見込みの幅は外れ方（伸びに対する割合）の平均から決める（3 回たまるまでは ±35%）。速さそのものも送るほど区間が増えて最小二乗で育つ
export function learnErrors(asc, c) {
  const tz = Number(c.reset?.tz ?? 9); const errs = [];
  for (let i = 2; i < asc.length; i++) {
    const q = asc[i]; const before = asc.slice(0, i); const ws = weekStart(q.t, c); const L = before[before.length - 1];
    if (L.t < ws || q.p < L.p) continue; // 週をまたいだ・途中でリセットした回は数えない
    const fit = dayRates(before, c); const f = weekLevel(before, c, q.t).factor; const m = cuModel(before.filter((x) => x.t >= ws), { ws, end: ws + 7 * DAY, rd: fit.rd === null ? null : fit.rd * f, re: fit.re === null ? null : fit.re * f, tz, prev: null, now: q.t });
    if (m.rate === null) continue; const pred = Math.min(100, m.at(q.t)); const grow = Math.max(3, Math.abs(pred - L.p));
    errs.push({ at: new Date(q.t).toISOString(), real: q.p, pred: Math.round(pred), miss: Math.round(Math.abs(pred - q.p)), rel: Math.abs(pred - q.p) / grow });
  }
  const recent = errs.slice(-8); const n = recent.length;
  const band = n >= 3 ? Math.min(0.8, Math.max(0.15, recent.reduce((a, x) => a + x.rel, 0) / n)) : 0.35;
  return { n: errs.length, miss: n ? Math.round(recent.reduce((a, x) => a + x.miss, 0) / n) : null, band: Math.round(band * 100) / 100, last: errs[errs.length - 1] || null };
}
// 推定 % と見込み。送った % があれば cuModel、無ければ前の方法（コミットの点数 × 倍率）
export function claudeEstimate({ sessions, duties, inputs, now, c }) {
  const t = Date.parse(now); const ws = weekStart(t, c);
  const week = claudePoints(sessions, duties, c, ws, t);
  const all = [...(inputs || []), ...((c.inputs || []).map((x) => ({ ...x, via: x.via || '設定' })))].filter((x) => x && !Number.isNaN(Date.parse(x.at)) && Date.parse(x.at) <= t).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const last = all[0] || null;
  const base = { sessions: week.sessions, hours: Math.round(week.hours), last, last_days: last ? Math.floor((t - Date.parse(last.at)) / DAY) : null };
  const asc = all.slice().reverse().map((x) => ({ t: Date.parse(x.at), p: Math.min(100, Number(x.pct)) }));
  const tz = Number(c.reset?.tz ?? 9); const fit0 = dayRates(asc, c); const wl = weekLevel(asc, c, t);
  const fit = { ...fit0, rd: fit0.rd === null ? null : Math.round(fit0.rd * wl.factor * 100) / 100, re: fit0.re === null ? null : Math.round(fit0.re * wl.factor * 100) / 100 }; // 過去の平均の速さに今週の調子を掛ける
  const end = c.reset ? ws + 7 * DAY : t; const pws = weekStart(ws - 1, c);
  const prev = cuModel(asc.filter((x) => x.t >= pws && x.t < ws), { ws: pws, end: ws, rd: fit.rd, re: fit.re, tz, prev: null }).rate;
  const m = cuModel(asc.filter((x) => x.t >= ws), { ws, end, rd: fit.rd, re: fit.re, tz, prev, now: t });
  if (m.rate !== null) {
    const lr = learnErrors(asc, c); const left = c.reset ? Math.max(0, Math.min(1, (end - t) / (7 * DAY))) : 0; const band = c.band !== undefined && c.band !== null ? Number(c.band) : Math.min(0.8, Math.round((lr.band + (wl.cv || 0) * left * 0.5) * 100) / 100); const now0 = m.at(t); // 週の揺れの分は、週の残りが多いほど幅を広げる
    // 100% と出すのは人が 100% を送ったときだけ（推定は 99% まで。2026-12-10 推定の 100% を実際と取り違えた）
    const pct = m.last.p >= 100 ? 100 : Math.min(99, Math.max(Math.round(now0), Math.round(m.last.p))); const stale_h = Math.round((t - m.last.t) / HOUR);
    const proj = m.at(end); const grow = proj - m.last.p;
    return { ...base, method: 'slope', pct, stale_h, learn: lr, week: wl, projected: Math.round(proj), lo: Math.round(m.last.p + grow * (1 - band)), hi: Math.round(m.last.p + grow * (1 + band)), calibrated: m.per.length > 0, rate: Math.round(m.rate * 100) / 100, rd: Math.round(m.rd * 100) / 100, re: Math.round(m.re * 100) / 100, days: fit, hit_at: m.hit ? new Date(m.hit).toISOString() : null, reset_at: c.reset ? new Date(end).toISOString() : null, need_rate: c.reset && end > t ? Math.round(Math.max(0, 100 - pct) / ((end - t) / HOUR) * 100) / 100 : null,
      graph: { ws, end, now: t, start: m.start, rd: fit.rd, re: fit.re, tz, prev, band, pts: asc.filter((x) => x.t >= ws) } };
  }
  // 送った % が無い: コミットの点数 × 倍率（前の方法）
  let factor = 100 / c.full_points; let calibrated = false;
  if (last) { const at = Date.parse(last.at); const p = claudePoints(sessions, duties, c, weekStart(at, c), at).points; if (p > 0) { factor = last.pct / p; calibrated = true; } }
  let pct = Math.round(week.points * factor);
  if (last && Date.parse(last.at) >= ws) pct = Math.max(pct, Math.round(last.pct));
  const elapsed = (t - ws) / DAY;
  const projected = c.reset ? Math.round(pct * 7 / Math.max(elapsed, 0.5)) : Math.round(claudePoints(sessions, duties, c, t - DAY, t).points * 7 * factor);
  return { ...base, method: 'points', pct, projected, calibrated, reset_at: c.reset ? new Date(ws + 7 * DAY).toISOString() : null, days: fit };
}
export function loadClaude(cwd, dir, { now, c, duties, places }) {
  const log = git(cwd, ['log', '--since=15 days ago', '--format=@@ %cI%n%B', 'HEAD']) || '';
  return claudeEstimate({ sessions: sessionsFromLog(log), duties, inputs: loadInputs(cwd, dir, places), now, c });
}

// ---- トークン設定（案件ごとの使用量・自動ブレーキ・トークン設定）----
// usage ブランチの claude.json（無ければ空）。行: { at, session, label, project, case, thread, kind: thread|duty, cost, by_model, context }
export function loadClaudeRows(cwd, c = USAGE_DEFAULTS, fetch = true) {
  if (fetch) fetchRef(cwd, c.branch);
  const s = git(cwd, ['show', `origin/${c.branch}:${c.claude_file}`]);
  try { const v = s ? JSON.parse(s) : null; return Array.isArray(v?.rows) ? v.rows : []; } catch { return []; }
}
// 行を足す（同じ session・at は 1 件）。keep_days より古い行は落とす。新しい順ではなく時刻の順
export function mergeRows(old, add, c, now) {
  const cut = Date.parse(now) - c.keep_days * DAY; const seen = new Set(); const out = [];
  for (const r of [...(add || []).slice().reverse(), ...(old || []).slice().reverse()]) {
    if (!r || !r.session || Number.isNaN(Date.parse(r.at)) || !(Number(r.cost) >= 0) || Date.parse(r.at) < cut) continue;
    const k = `${r.session}|${r.at}`; if (seen.has(k)) continue; seen.add(k); out.push(r);
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
// セッションごとの今週の費用 = 最新の累計 − 週の始まり以前の最後の累計（週の中で始まったセッションは 0 を引く）。
// weekPct は人が入れた週の % の最新（あれば、各取り分 = 取り分 × weekPct）
export function tokenBreakdown(rows, cfg, now, weekPct = null) {
  const c = cfg && cfg.fat_tokens !== undefined ? cfg : usageConfig(cfg); const t = Date.parse(now); const ws = weekStart(t, c);
  const by = {}; for (const r of rows || []) if (r && r.session && Number.isFinite(Date.parse(r.at)) && Date.parse(r.at) <= t) (by[r.session] ||= []).push(r);
  const sessions = [];
  for (const [id, rs] of Object.entries(by)) {
    rs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const last = rs[rs.length - 1]; const before = rs.filter((r) => Date.parse(r.at) <= ws).pop();
    const cost = Math.max(0, Number(last.cost || 0) - (before ? Number(before.cost || 0) : 0));
    sessions.push({ session: id, label: last.label || id, project: projectOf(last), infra: isInfraRow(last, c), case: last.case || '', thread: last.thread || '', kind: last.kind || 'thread', cost, context: Number(last.context || 0), at: last.at, model: Object.entries(last.by_model || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || '' });
  }
  const total = sessions.reduce((a, x) => a + x.cost, 0);
  const share = (cost) => (total > 0 ? cost / total : 0);
  const pct = (cost) => (Number.isFinite(weekPct) && weekPct !== null ? Math.round(share(cost) * weekPct * 10) / 10 : null);
  const group = (keyOf) => { const m = {}; for (const x of sessions) { const k = keyOf(x); if (!k) continue; m[k] = (m[k] || 0) + x.cost; } return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([key, cost]) => ({ key, cost, share: share(cost), pct: pct(cost) })); };
  const top = sessions.slice().sort((a, b) => b.cost - a.cost).slice(0, 10).map((x) => ({ ...x, share: share(x.cost), pct: pct(x.cost) }));
  const fat = sessions.filter((x) => x.context > c.fat_tokens && t - Date.parse(x.at) <= 7 * DAY).sort((a, b) => b.context - a.context);
  return { week_start: new Date(ws).toISOString(), fat_tokens: c.fat_tokens, total, projects: group((x) => x.project), cases: group((x) => x.case), top, fat, sessions: sessions.length };
}
// 自動ブレーキ: 週の見込み（claudeEstimate の projected・%）が brake_pct 以上ならオン
export function tokenBrake(estimate, cfg) {
  const c = cfg && cfg.brake_pct !== undefined ? cfg : usageConfig(cfg);
  const off = c.brake_pct === null || c.brake_pct === false; // 人が切った（room.json の usage.brake_pct: null）
  // ペース調整（2026-12-09 人「ベストは当たらないことではなく、リセットの前後 1 時間以内に使い切ること」）:
  //   見込みで 100% に届く時刻とリセットの差でトークン設定を決める。早すぎる → 抑える、遅すぎる・届かない → 使う、前後 pace_window_h 以内 → 何もしない
  //   早さが pace_save_h（既定 6）時間を超えたら「つかうな」、pace_window_h（既定 1）を超えたら「だいじに」、遅れが pace_window_h を超えたら「ガンガン」
  if (estimate && estimate.method === 'slope' && estimate.reset_at) {
    const reset = Date.parse(estimate.reset_at); const hit = estimate.hit_at ? Date.parse(estimate.hit_at) : null;
    const gap = hit === null ? Infinity : (hit - reset) / HOUR; const win = Number(c.pace_window_h ?? 1); const sv = Number(c.pace_save_h ?? 6);
    // 幅の中に 100% が入っていればトークン設定は変えない（2026-12-09 人「今ガンガンで使ってちょうど 100% くらいなら、ガンガンで使えばいい」）。
    //   見込みの速さは今のトークン設定で出た速さなので、幅（lo〜hi）が 100% をまたぐうちは今のままで目標に届く。下端も 100% を超える（早く届くのが確か）ときだけ抑え、上端も届かないときだけ使う
    const lo = Number(estimate.lo); const hi = Number(estimate.hi); const inBand = Number.isFinite(lo) && Number.isFinite(hi) && lo <= 100 && hi >= 100;
    const mode = off || inBand ? null : -gap > sv ? 'save' : -gap > win ? 'careful' : gap > win ? 'go' : null;
    const when = hit === null ? 'リセットまでに 100% に届かない' : `100% はリセットの ${Math.abs(gap).toFixed(1)} 時間${gap < 0 ? '前' : '後'}`;
    return { on: !!mode, mode, projected: Number(estimate.projected), threshold: off ? null : win, basis: 'pace', gap_h: Number.isFinite(gap) ? Math.round(gap * 10) / 10 : null, reason: inBand ? `${when}・見込みの幅 ${lo}〜${hi}% に 100% が入るので今のトークン設定のまま` : `${when}（目標はリセットの前後 ${win} 時間）` };
  }
  // 幅が無い（前の方法）: 今までどおり見込みが brake_pct 以上で「つかうな」
  const val = Number(estimate && estimate.projected); const ok = Number.isFinite(val);
  const on = !off && ok && val >= c.brake_pct;
  return { on, mode: on ? 'save' : null, projected: ok ? val : null, threshold: off ? null : c.brake_pct, basis: 'mid', reason: ok ? `週の見込み ${val}% が ${c.brake_pct}% 以上` : '' };
}
// 有効なトークン設定。src = { brake?: { mode }, all?: { mode, at }, button?: mode, buttonAt?: 時刻, brief?: mode, rules?: mode } の優先順（上ほど強い）:
//   自動ブレーキ > 全体のボタンと案件のボタン（後で押した方）> brief.yaml > registry の rules > 既定
//   全体のボタン（2026-12-06 人の指示「節約とガンガンをダッシュボードで切り替えたい」）は token_modes.json の modes.all
// AI の判断（2026-12-06 計画シート secretary_ideas4_20261206 ④・人の回答「件数は AI に任せる」「全体のトークン設定の範囲で上げ下げ両方」）:
//   全体のトークン設定ごとに AI が案件に付けてよいトークン設定。rest = 休む（トークン設定は save のまま、その案件は進めない）。人の案件のボタン（全体より後に押した）は AI より強い
export const AI_RANGE = { go: ['go', 'careful'], careful: ['go', 'careful', 'save', 'rest'], save: ['careful', 'save', 'rest'] };
export const aiAllowed = (global, mode) => (AI_RANGE[STANCES[global] ? global : 'careful'] || []).includes(mode);
export function effectiveStance(src, c = USAGE_DEFAULTS) {
  const ok = (m) => (STANCES[m] ? m : null);
  if (ok(src?.brake?.mode)) return { mode: src.brake.mode, from: 'brake' };
  const all = src?.all && ok(src.all.mode) ? src.all : null; const button = ok(src?.button);
  const humanCase = button && (!all || (src.buttonAt && String(src.buttonAt) > String(all.at || '')));
  if (humanCase) return { mode: button, from: 'button' };
  const g = all ? all.mode : (ok(c.token_mode) || 'careful'); const ai = src?.ai;
  if (ai && String(ai.under || '') === (all ? all.mode : '') && String(ai.at || '') >= String(all?.at || '') && aiAllowed(g, ai.mode)) return { mode: ai.mode === 'rest' ? 'save' : ai.mode, from: 'ai', rest: ai.mode === 'rest', why: String(ai.why || ''), at: String(ai.at || '') };
  if (all) return { mode: all.mode, from: 'all' };
  const pick = [['button', button], ['brief', ok(src?.brief)], ['rules', ok(src?.rules)]].find((x) => x[1]);
  return pick ? { mode: pick[1], from: pick[0] } : { mode: ok(c.token_mode) || 'careful', from: 'default' };
}
export const STANCE_FROM = { brake: '自動ブレーキ', all: '全体のボタン', button: 'ボタン', ai: 'AI の判断', brief: 'brief.yaml', rules: 'registry の rules', default: '既定' };
export const stanceText = (st) => { const x = STANCES[st.mode]; return `${st.rest ? `休む（AI の判断: ${st.why || '理由なし'}）。この回は進めず、ステータスに「休み中」と書いて終わる。人の答え・急ぎが来たら AI が戻す\n` : ''}トークン設定: ${x.name}（${st.mode}・決め手: ${STANCE_FROM[st.from]}${st.from === 'ai' && st.why && !st.rest ? `・${st.why}` : ''}）\n- モデル: ${x.model}\n- 定期実行: ${x.schedule}\n- 進め方: ${x.work}\n`; };
// ボタンの記録（target: / mode:）か、秘書の伝言の 1 行「トークン設定: <全体か案件名> <ガンガン|だいじに|つかうな>」（2026-12-06 人の指示「秘書から一言でも切り替えたい」）
const STANCE_WORDS = { go: 'go', careful: 'careful', save: 'save', ガンガン: 'go', がんがん: 'go', だいじに: 'careful', 大事に: 'careful', つかうな: 'save', 使うな: 'save', 節約: 'save' };
export const parseTokenMode = (text) => {
  const s = String(text || ''); const t = /^\s*target:\s*(\S+)/m.exec(s); const m = /^\s*mode:\s*(go|careful|save)\s*$/m.exec(s);
  if (t && m) return { target: t[1], mode: m[1] };
  const j = /^\s*(?:[-*]\s*)?(?:トークン設定|構え)[:：]\s*(\S+)\s+(\S+?)\s*[。.]?\s*$/m.exec(s);
  if (j && STANCE_WORDS[j[2]]) return { target: /^(全体|all|全部)$/.test(j[1]) ? 'all' : j[1], mode: STANCE_WORDS[j[2]] };
  return null;
};

// ---- ダッシュボードの上の数字欄 ----
export const TILES = [
  ['ar', 'Action Required'], ['projects', 'Projects'], ['threads', 'Threads'], ['research', 'Auto Research'], ['claude', 'Claude Usage'], ['github', 'GitHub Usage'], ['token', 'Token'],
];
export const TILES_DEFAULT = ['ar', 'claude', 'github'];
// 見込み（このペースで期間の終わりに何 %）の印: 簡単な眼鏡
const EYE = '<svg class="eye" viewBox="0 0 24 12" width="20" height="10" aria-label="見込み" role="img"><title>見込み（このペースで期間の終わりに）</title><circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="18" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.5 5.5q1.5-1.5 3 0" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
// 📈 グラフ（2026-12-09 計画シート usage_est_20261209）: 今の期間の送った %（点）と、今の見込み（灰の破線と帯）。
// 入力欄に数を入れると、送った後の見込み（橙の線と帯）を先に描く（cuModel を同じ式でページの中で動かす）
export function cuGraphJs(g) {
  const data = JSON.stringify({ ws: g.ws, end: g.end, now: g.now, rd: g.rd, re: g.re, tz: g.tz, prev: g.prev, band: g.band, pts: g.pts }).replace(/</g, '\\u003c');
  return `<script>(function(){var M=${cuModel.toString()};var D=${data};var box=document.getElementById('cu-graph'),btn=document.getElementById('cu-gbtn'),inp=document.getElementById('cu-pct');if(!box||!btn)return;var H=36e5;
function jst(t){var d=new Date(t+D.tz*H);return (d.getUTCMonth()+1)+'/'+d.getUTCDate()+' '+d.getUTCHours()+'時';}
function draw(){var raw=inp&&inp.value!==''?Number(inp.value):null;var v=raw!==null&&raw>=0&&raw<=100?raw:null;var o={ws:D.ws,end:D.end,rd:D.rd,re:D.re,tz:D.tz,prev:D.prev};var now=Math.max(D.now,Date.now());var a=M(D.pts,o);var b=v===null?null:M(D.pts.concat([{t:now,p:v}]),o);
var x0=a.start-3*H,x1=D.end,W=320,Hh=180,L=30,R=8,T=10,B=22;var X=function(t){return L+(W-L-R)*(t-x0)/Math.max(1,x1-x0)};var Y=function(p){return T+(Hh-T-B)*(1-Math.min(125,Math.max(0,p))/125)};
var s='<svg viewBox="0 0 '+W+' '+Hh+'" width="100%" role="img" aria-label="使用量の見込み">';[0,50,100].forEach(function(p){s+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+Y(p)+'" y2="'+Y(p)+'" stroke="currentColor" stroke-opacity="'+(p===100?.6:.15)+'"/><text x="'+(L-4)+'" y="'+(Y(p)+4)+'" font-size="10" text-anchor="end" fill="currentColor">'+p+'</text>';});
s+='<line x1="'+X(now)+'" x2="'+X(now)+'" y1="'+T+'" y2="'+(Hh-B)+'" stroke="currentColor" stroke-opacity=".3" stroke-dasharray="2 3"/><text x="'+X(now)+'" y="'+(T+8)+'" font-size="10" text-anchor="middle" fill="currentColor">いま</text><text x="'+L+'" y="'+(Hh-8)+'" font-size="10" fill="currentColor">'+jst(a.start)+'</text><text x="'+(W-R)+'" y="'+(Hh-8)+'" font-size="10" text-anchor="end" fill="currentColor">リセット '+jst(x1)+'</text>';
function line(m,col,dash){if(m.rd===null)return'';var n=24,up=[],dn=[],mid=[];for(var i=0;i<=n;i++){var t=m.last.t+(x1-m.last.t)*i/n,p=m.at(t),g=p-m.last.p;mid.push(X(t)+','+Y(p));up.push(X(t)+','+Y(m.last.p+g*(1+D.band)));dn.unshift(X(t)+','+Y(m.last.p+g*(1-D.band)));}return '<polygon points="'+up.concat(dn).join(' ')+'" fill="'+col+'" fill-opacity=".12"/><polyline points="'+mid.join(' ')+'" fill="none" stroke="'+col+'" stroke-width="2"'+(dash?' stroke-dasharray="5 4"':'')+'/>';}
var nowP=a.at(now);if(nowP!==null){s+='<rect x="'+X(x1-H)+'" y="'+T+'" width="'+(X(x1)-X(x1-H))+'" height="'+(Hh-T-B)+'" fill="#2c7a39" fill-opacity=".12"/><line x1="'+X(now)+'" y1="'+Y(nowP)+'" x2="'+X(x1)+'" y2="'+Y(100)+'" stroke="#2c7a39" stroke-width="1.5" stroke-dasharray="1 3"/>';}s+=line(a,'#888',true);if(b)s+=line(b,'#d9480f',false);a.per.forEach(function(q){s+='<circle cx="'+X(q.t)+'" cy="'+Y(q.p)+'" r="3.5" fill="#d9480f"/>';});if(b)s+='<circle cx="'+X(now)+'" cy="'+Y(v)+'" r="4.5" fill="none" stroke="#d9480f" stroke-width="2"/>';s+='</svg>';
function say(m,lab){if(m.rd===null)return lab+': 出せない（送った % が足りない）';var e=Math.round(m.at(x1)),f=function(p){return p>100?'100 超':p};return lab+': リセット時 '+f(e)+'%（'+f(Math.round(m.last.p+(e-m.last.p)*(1-D.band)))+'〜'+f(Math.round(m.last.p+(e-m.last.p)*(1+D.band)))+'%）'+(m.hit?'・100% は '+jst(m.hit)+' ごろ':'・100% には届かない');}
s+='<div class="meta" style="margin-top:4px">灰の破線 = '+say(a,'今の見込み')+(b?'<br><span style="color:#d9480f">橙 = '+say(b,'送った後')+'</span>':'<br>数を入れると、送った後の線（橙）を先に描く')+(nowP!==null&&x1>now?'<br><span style="color:#2c7a39">緑の点線 = 目標（リセットの前後 1 時間で 100%）。必要な速さ '+(Math.max(0,100-nowP)/((x1-now)/H)).toFixed(1)+'%/時</span>':'')+'<br>点 = 送った %。これからの速さ: 平日 '+(a.rd===null?'—':a.rd.toFixed(1))+'%/時・土日 '+(a.re===null?'—':a.re.toFixed(1))+'%/時（直近の傾きと、もう一方は過去の実測の平均）</div>';box.innerHTML=s;}
window.cuDraw=draw;btn.addEventListener('click',function(){box.hidden=!box.hidden;btn.setAttribute('aria-expanded',String(!box.hidden));if(!box.hidden)draw();});if(inp)inp.addEventListener('input',function(){if(!box.hidden)draw();});})();</script>`;
}
export function tilesHtml(v, now) {
  const jst = (iso) => { const d = new Date(Date.parse(iso) + 9 * HOUR); return `${'日月火水木金土'[d.getUTCDay()]} ${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
  const age = (iso) => { const h = (Date.parse(now) - Date.parse(iso)) / HOUR; return h < 1 ? 'さっき' : h < 48 ? `${Math.round(h)} 時間前` : `${Math.round(h / 24)} 日前`; };
  const tile = (id, label, val, small, note, cls = '') => `<div class="stat${cls ? ` ${cls}` : ''}" data-tile="${id}"${note ? ` title="${esc(String(note).replace(/<[^>]+>/g, ''))}"` : ''}><div class="k">${esc(label)}</div><div class="v">${val}<small>${small}</small></div></div>`;
  const g = v.github; const gp = g && g.used_min !== undefined ? Math.round((g.used_min / (g.included_min || USAGE_DEFAULTS.included_minutes)) * 100) : null;
  const gpp = g && g.projected_min !== undefined ? Math.round((g.projected_min / (g.included_min || USAGE_DEFAULTS.included_minutes)) * 100) : null;
  const cl = v.claude; const tk = v.token;
  const tkTop = tk && tk.projects && tk.projects[0];
  const tiles = {
    token: tk && tkTop ? tile('token', 'Token', tkTop.pct !== null ? `${Math.round(tkTop.pct)}<span class="pc">%</span>` : `${Math.round(tkTop.share * 100)}<span class="pc">%</span>`, esc(tkTop.key), `今週の最多は ${tkTop.key}（${tkTop.pct !== null ? '週の使用量のうち' : '案件の中の取り分'}）・トークン設定: ${tk.stance || 'だいじに'}${tk.brake ? '・自動ブレーキ中（全案件つかうな）' : ''}`, tk.brake ? 'warn' : '') : tile('token', 'Token', '—', '', 'まだ集めていない（毎日の Haiku の定期実行を待つ）'),
    ar: tile('ar', 'Action Required', v.ar, '', '', v.ar ? 'warn' : ''),
    projects: tile('projects', 'Projects', v.projects, '', ''),
    threads: tile('threads', 'Threads', v.threads, '', ''),
    research: tile('research', 'Auto Research', v.research, '', '動いている案件'),
    claude: cl ? tile('claude', 'Claude Usage', `${cl.method === 'slope' && cl.stale_h >= 6 ? '≈' : ''}${cl.pct}<span class="pc">%</span>`, `${EYE}${cl.projected}%`, cl.method === 'slope' ? `送った % の傾きで推定・${cl.reset_at ? `${jst(cl.reset_at)} のリセット時 ${cl.lo}〜${cl.hi}%` : '直近 7 日'}${cl.hit_at ? `・100% は ${jst(cl.hit_at)} ごろ` : '・リセットまでに 100% に届かない'}${cl.need_rate !== undefined && cl.need_rate !== null ? `・目標（リセットで 100%）の速さ ${cl.need_rate}%/時` : ''}・これからの速さ 平日 ${cl.rd}%/時・土日 ${cl.re}%/時${cl.days?.learned ? `（直近の傾きと、過去 ${cl.days.n} 区間の実測）` : '（どちらも直近の傾き）'}${cl.week?.mean ? `・今週の調子 ×${cl.week.factor}（過去 ${cl.week.weeks} 週の平均 ${cl.week.mean}%/時・週ごとの揺れ ±${Math.round((cl.week.cv || 0) * 100)}%）` : ''}${cl.learn?.miss !== null && cl.learn?.miss !== undefined ? `・外れ方 平均 ${cl.learn.miss} 点（${cl.learn.n} 回の送信から学習・幅 ±${Math.round(cl.learn.band * 100)}%）` : ''}・入力 ${cl.last.pct}%（<span class="${cl.last_days >= USAGE_DEFAULTS.stale_days ? 'old' : ''}">${cl.stale_h >= 6 ? `${cl.stale_h} 時間前・≈ は推定` : `${cl.last_days} 日前`}</span>）` : `${cl.calibrated ? '推定' : '仮の推定'}・${cl.reset_at ? `${jst(cl.reset_at)} にリセット` : '直近 7 日'}・${cl.sessions} セッション ${cl.hours} 時間・${cl.last ? `入力 ${cl.last.pct}%（<span class="${cl.last_days >= USAGE_DEFAULTS.stale_days ? 'old' : ''}">${cl.last_days} 日前</span>）` : '入力なし'}`, cl.projected >= 80 ? 'warn' : '') : tile('claude', 'Claude Usage', '—', '', '推定できない'),
    github: gp !== null ? tile('github', 'GitHub Usage', `${gp}<span class="pc">%</span>`, `${EYE}${gpp}%`, `${g.used_min} / ${g.included_min} 分・${g.source === 'billing' ? '請求の実測' : '実行記録の推定（このリポジトリだけ）'}・${age(g.fetched_at)}`, gpp >= 80 ? 'warn' : '') : tile('github', 'GitHub Usage', '—', '', 'まだ読んでいない（鍵の登録か、Actions の次の回を待つ）'),
  };
  const menu = `<details class="tilemenu"><summary aria-label="メニュー（全体のトークン設定・表示する数字）" title="全体のトークン設定・表示する数字"><span></span><span></span><span></span></summary><div class="tm">${v.stance ? `${v.stance}<div class="k" style="margin-top:12px">表示する数字</div>` : '<div class="k">表示する数字</div>'}${TILES.map(([id, label]) => `<label><input type="checkbox" data-tpick="${id}"> ${esc(label)}</label>`).join('')}<div class="k" style="margin-top:12px">Claude の使用量（claude.ai の 設定 › 使用量 の週の %）</div><div class="tin"><input type="number" id="cu-pct" min="0" max="100" inputmode="numeric" placeholder="例 42"> % <button type="button" id="cu-send" style="white-space:nowrap">送る</button>${cl && cl.graph ? ' <button type="button" id="cu-gbtn" aria-expanded="false" title="送る前と送った後の見込みの線" style="white-space:nowrap">📈</button>' : ''}</div><div class="said" id="cu-said"></div>${cl && cl.graph ? '<div id="cu-graph" hidden></div>' : ''}<div class="meta">週 1 回くらい。入れなくても推定は出続ける。秘書に「Claude 使用量 42%」と言っても入る</div></div></details>`;
  const js = `<script>(function(){/* 開いたメニューの箱は、外側を押すか Esc で閉じる（2026-12-09 ユーザー指示） */document.addEventListener('click',function(e){document.querySelectorAll('details.tilemenu[open]').forEach(function(d){if(!d.contains(e.target))d.open=false;});});document.addEventListener('keydown',function(e){if(e.key==='Escape')document.querySelectorAll('details.tilemenu[open]').forEach(function(d){d.open=false;});});var K='tazuna-tiles',def=${JSON.stringify(TILES_DEFAULT)},pick;try{pick=JSON.parse(localStorage.getItem(K)||'null')}catch(e){}if(!Array.isArray(pick)||!pick.length)pick=def;var box=document.getElementById('stats');function show(){var n=0;box.querySelectorAll('[data-tile]').forEach(function(t){var on=pick.indexOf(t.getAttribute('data-tile'))>=0;t.hidden=!on;if(on)n++;});box.style.setProperty('--n',Math.max(n,1));document.querySelectorAll('[data-tpick]').forEach(function(c){c.checked=pick.indexOf(c.getAttribute('data-tpick'))>=0;});}show();document.querySelectorAll('[data-tpick]').forEach(function(c){c.addEventListener('change',function(){var id=c.getAttribute('data-tpick');pick=pick.filter(function(x){return x!==id});if(c.checked)pick.push(id);var order=${JSON.stringify(TILES.map((x) => x[0]))};pick.sort(function(a,b){return order.indexOf(a)-order.indexOf(b)});try{localStorage.setItem(K,JSON.stringify(pick))}catch(e){}show();});});var b=document.getElementById('cu-send');if(b)b.addEventListener('click',function(){var v=Number(document.getElementById('cu-pct').value);var say=function(m){document.getElementById('cu-said').textContent=m;};if(!(v>=0&&v<=100)||document.getElementById('cu-pct').value===''){say('0〜100 の数を入れる');return;}var d=new Date();var id='usage_'+d.toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';var text='# Claude 使用量\\n\\nclaude_week_pct: '+v+'\\n';if(window.lifeReply){b.disabled=true;window.lifeReply.send(text,{kind:'usage',sheet:'usage',filename:id+'.md'}).then(function(){say(window.cuDraw?'送った。グラフの橙の線が新しい見込み（数字欄は次の配信で直る）。':'送った。次の配信（1 時間以内）で推定が直る。');},function(){b.disabled=false;say('送れなかった。秘書に「Claude 使用量 '+v+'%」と言う。');});}else{say('この画面からは送れない。秘書に「Claude 使用量 '+v+'%」と言う。');}});})();</script>`;
  const gjs = cl && cl.graph ? cuGraphJs(cl.graph) : '';
  return `<div class="statbar"><div class="tbar"><!--tools-->${menu}</div><div class="stats" id="stats">${TILES.map(([id]) => tiles[id]).join('')}</div></div>${js}${gjs}`;
}

// ---- ダッシュボードの Token の節・案件ページのトークン設定のボタン ----
const fmtK = (n) => `${Math.round(n / 1000)}k`;
export function tokenSectionHtml(tk, stanceNote = '') {
  // 2026-12-12 計画シート infra_token_20261212: 先頭に地層図（インフラ／プロジェクト／案件・見込みつき）。下は多く使っている所 5 件と、太ったスレッドの件数（押すと一覧）
  if (!tk || !tk.sessions) return '<div class="row none">まだ集めていない。毎日 1 回、朝の定期実行が各セッションの実測を usage ブランチへ置く（tazuna/hub/ops/token-collect.md）。</div>';
  const k = tk.strata?.k || null; const amt = (x) => (k ? `${Math.round(x.cost * k * 10) / 10}%` : `$${x.cost.toFixed(0)}`);
  const where = (x) => [x.project || '', x.infra ? 'インフラ' : '作業'].filter(Boolean).join('・');
  return [
    tk.brake ? `<div class="row warn">ペース調整中: ${esc(tk.brakeWhy || '')}。全案件を「${esc(STANCES[tk.brakeMode]?.name || 'つかうな')}」にしている（知らせるだけ。リセットの前後 1 時間で使い切る見込みに戻ると自動で解ける）。</div>` : '',
    tk.strata ? strataHtml(tk.strata) : '',
    `<div class="sec-title">多く使っている所（今週・上位 5）</div>${tk.top.slice(0, 5).map((x, i) => `<div class="row"><div class="k">${i + 1}</div><div class="t">${esc(x.label)}（${esc(where(x))}）　${amt(x)}${x.context > tk.fat_tokens ? `　<span class="meta" style="color:#d97706">文脈 ${fmtK(x.context)}</span>` : ''}${x.model ? `　<span class="meta">${esc(x.model.replace(/^claude-/, ''))}</span>` : ''}</div></div>`).join('') || '<div class="row none">なし</div>'}`,
    `<details class="more"><summary>文脈が ${fmtK(tk.fat_tokens)} を超えるスレッド ${tk.fat.length} 件（要点を渡して新しいスレッドへ移る）</summary>${tk.fat.map((x) => `<div class="row"><div class="k">${esc(x.project || '—')}</div><div class="t">${esc(x.label)}　<span class="meta">文脈 ${fmtK(x.context)}</span></div></div>`).join('') || '<div class="row none">なし</div>'}</details>`,
    `<div class="meta">今週（${esc(String(tk.week_start).slice(0, 10))} から）測ったセッション ${tk.sessions} 件${stanceNote ? `・${esc(stanceNote)}` : ''}</div>`,
  ].join('');
}
// 案件ページ: 今のトークン設定（決め手つき）と 3 つのボタン。押すと受け口へ { target, mode } を送る（hub 当番の token-mode-apply が token_modes.json に書く）
//   theme が all のときはダッシュボードの入口の「全体のトークン設定」（全案件・hub 当番の間隔・自動ブレーキに効く）
// 最終更新の右に出す今の全体のトークン設定（角丸の印。押すと ≡ メニューを開く。2026-12-08 ユーザー指示）
export function tokenPillHtml(st, brake = false) {
  const x = STANCES[st.mode] || STANCES.careful;
  return `<button type="button" class="tokpill" data-open-menu title="全体のトークン設定（≡ メニューで変える）">トークン ${esc(st.rest ? '休む' : x.name)}${brake ? '（自動ブレーキ中）' : ''}</button><script>(function(){var b=document.querySelector('.tokpill[data-open-menu]');if(!b)return;b.addEventListener('click',function(){var m=document.querySelector('details.tilemenu');if(m){m.open=true;m.scrollIntoView({block:'nearest'});}});})();</script>`;
}
export function stanceButtonsHtml(theme, st) {
  const x = STANCES[st.mode]; const all = theme === 'all';
  const btn = Object.entries(STANCES).map(([m, v]) => (m === st.mode ? `<button type="button" data-stance="${m}" data-now="1" aria-pressed="true" style="background:transparent;color:inherit;border:2px solid currentColor">✓ ${esc(v.name)}（いま）</button>` : `<button type="button" data-stance="${m}">${esc(v.name)}</button>`)).join(' ');
  const label = all ? '全体のトークン設定' : 'いまのトークン設定'; const who = all ? '全体' : theme;
  const extra = all ? `・hub 当番 ${st.mode === 'save' ? '2 時間おき' : '毎時'}・自動ブレーキ ${st.mode === 'go' ? '切' : '入'}` : '';
  return `<div class="row" id="stance" data-theme="${esc(theme)}" data-cur="${esc(st.mode)}"><div class="k">${label}</div><div class="t"><b>${esc(st.rest ? '休む' : x.name)}</b> <span class="meta">（${esc(STANCE_FROM[st.from] || '既定')}${st.from === 'ai' && st.why ? `: ${esc(st.why)}` : ''}）${esc(x.model)}・${esc(x.work)}${esc(extra)}</span><div style="margin-top:6px">${btn}</div><div class="said" id="stance-said"></div></div></div><script>(function(){var box=document.getElementById('stance');if(!box)return;box.querySelectorAll('[data-stance]').forEach(function(b){b.addEventListener('click',function(){var m=b.getAttribute('data-stance');var say=function(t){document.getElementById('stance-said').textContent=t;};if(b.getAttribute('data-now')){say('いまもう「'+b.textContent.replace(/^✓ |（いま）$/g,'')+'」。変えるときは別のボタンを押す。');return;}var d=new Date();var id='token_mode_'+d.toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';var text='# トークン設定\\n\\ntarget: '+box.getAttribute('data-theme')+'\\nmode: '+m+'\\n';if(window.lifeReply){var names=${JSON.stringify(Object.fromEntries(Object.entries(STANCES).map(([k, v]) => [k, v.name])))};var cur=box.querySelector('b');var was=cur?cur.textContent:'';box.querySelectorAll('[data-stance]').forEach(function(x){x.disabled=true;});say('送っている…');window.lifeReply.send(text,{kind:'token_mode',sheet:'token_mode',filename:id+'.md'}).then(function(){box.querySelectorAll('[data-stance]').forEach(function(x){x.disabled=false;});if(cur)cur.textContent=names[m]+'（受け付けた）';say('受け付けた（'+new Date().toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit'})+'）。各スレッドは次に起きたときから「'+names[m]+'」で動く。この画面の表示が正式に変わるのは次の配信（1 時間以内）。人の PR・マージは要らない。');},function(e){box.querySelectorAll('[data-stance]').forEach(function(x){x.disabled=false;});if(cur)cur.textContent=was;say('送れなかった（'+(e&&e.message||'通信')+'）。統括チャットに「${esc(who)} を '+names[m]+' に」と伝える。');});}else{say('この画面からは送れない。統括チャットに「${esc(who)} を '+m+' に」と伝える。');}});});})();</script>`;
}

// ---- インフラの見張りと地層図（2026-12-12 計画シート infra_token_20261212）----
// 人の要望: インフラ（定期実行など常に回る仕組み）とそれ以外・プロジェクト別・案件別の量が分かり、見込みつきの地層図で見る。
//   見込みは「曜日ごとの過去の実績 → 今週の見込み → 毎日、実績で補正」（人の回答）。
export const projectOf = (r) => r?.project || ((/^p(\d+)\b/i.exec(String(r?.thread || '')) || [])[1] ? `P${/^p(\d+)/i.exec(r.thread)[1]}` : '');
export const isInfraRow = (r, c) => !!r && (r.kind === 'infra' || r.kind === 'watcher' || (c?.infra_threads || []).includes(r.thread));
const famOf = (m) => (/(opus|sonnet|haiku|fable)/i.exec(String(m || '')) || [])[1]?.toLowerCase() || '';
// 定期実行の一覧（list_triggers の data）→ 集める相手。続くセッションは persistent_session_id、毎回新しい回は最後の回（回数を掛けて 1 日分にする）
export function triggerSessions(trigs) {
  const list = Array.isArray(trigs) ? trigs : (trigs?.data || []); const out = [];
  for (const t of list) {
    if (!t || t.enabled === false || !t.cron_expression) continue; // 1 回だけの予約・止めたものは数えない
    const name = String(t.name || t.id || ''); const project = (/\bP\d+\b/.exec(name) || [''])[0];
    const want = t.derived_state?.model || t.model || '';
    const base = { label: name, project, case: '', thread: '', kind: 'infra', trigger: t.id || '', want_model: want, runs_per_day: Math.round(cronRunsPerDay(t.cron_expression) * 100) / 100 };
    if (t.persist_session && t.persistent_session_id) out.push({ ...base, session: t.persistent_session_id, per_run: false });
    else if (t.last_run?.session_id) out.push({ ...base, session: t.last_run.session_id, per_run: true });
  }
  return out;
}
// 日ごとの費用（$）を層ごとに: 同じセッションの続いた 2 行の差を、その間の時間で日に配る。
//   最初の行（それまでの累計）は日に配らない（いつ使ったか分からない）。毎回新しい回（per_run）は 1 回分 × 1 日の回数
//   日は今週の始まりからの番号（前の週は負）。covered はデータのある日
export function dailyCosts(rows, c, now, keyOf) {
  const t = Date.parse(now); const ws = weekStart(t, c); const by = {}; let first = Infinity;
  for (const r of rows || []) { const x = Date.parse(r?.at); if (!r?.session || !Number.isFinite(x) || x > t) continue; (by[r.session] ||= []).push(r); first = Math.min(first, x); }
  const days = {}; const covered = new Set();
  const put = (d, k, v) => { (days[d] ||= {}); days[d][k] = (days[d][k] || 0) + v; };
  const dayOf = (x) => Math.floor((x - ws) / DAY);
  for (const rs of Object.values(by)) {
    rs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (let i = 0; i < rs.length; i++) {
      const cur = rs[i]; const xc = Date.parse(cur.at); const k = keyOf(cur);
      if (cur.per_run) { put(dayOf(xc), k, Number(cur.cost || 0) * Math.max(1, Number(cur.runs_per_day || 1))); covered.add(dayOf(xc)); continue; }
      if (i === 0) continue;
      const prev = rs[i - 1]; const xp = Date.parse(prev.at); const v = Math.max(0, Number(cur.cost || 0) - Number(prev.cost || 0)); const span = xc - xp;
      if (span <= 0) continue;
      for (let x = xp; x < xc;) { const d = dayOf(x); const end = Math.min(xc, ws + (d + 1) * DAY); put(d, k, v * (end - x) / span); covered.add(d); x = end; }
    }
  }
  return { ws, days, covered: [...covered].sort((a, b) => a - b), last: Math.max(...Object.values(by).map((rs) => Date.parse(rs[rs.length - 1].at)), ws) };
}
// 今週の見込み（層ごと・$）: base = 曜日ごとの過去の実績の平均（無ければ過去の日の平均 → 今週の速さ）。
//   補正 f = 今週の実績 ÷ base で期待した量（経過が短いほど 1 に寄せる: 経過日数 /（経過日数 + 1））。残り = base × f
export function weekForecast(daily, keys) {
  const { days, covered, ws, last } = daily; const e = Math.max(0, Math.min(7, (last - ws) / DAY)); const fe = Math.floor(e); const frac = e - fe;
  const past = covered.filter((d) => d < 0);
  const out = {};
  for (const k of keys) {
    const v = (d) => (days[d]?.[k] || 0);
    const slot = (d) => ((d % 7) + 7) % 7;
    const allPast = past.length ? past.reduce((a, d) => a + v(d), 0) / past.length : null;
    // 曜日ごとの平均は、日数が少ないうちは全体の平均へ寄せる（1 日だけ大きい日に引きずられない: (n × 曜日の平均 + 2 × 全体の平均) / (n + 2)）
    const base = [...Array(7)].map((_, i) => { const xs = past.filter((d) => slot(d) === i); if (!xs.length) return allPast; const m = xs.reduce((a, d) => a + v(d), 0) / xs.length; return (xs.length * m + 2 * allPast) / (xs.length + 2); });
    let A = 0; for (let d = 0; d < fe; d++) A += v(d); A += v(fe) * (frac > 0 ? 1 : 0); // 今日の分（集めた時刻まで）
    const rateNow = e >= 0.5 ? A / e : null;
    const b = base.map((x) => (x === null ? (rateNow ?? 0) : x));
    let E = 0; for (let d = 0; d < fe; d++) E += b[d]; E += b[Math.min(6, fe)] * frac;
    const w = e / (e + 1); const fRaw = E > 0 ? A / E : 1; const f = Math.max(0.3, Math.min(3, 1 + w * (fRaw - 1)));
    const cum = [0]; for (let d = 0; d < 7; d++) { if (d < fe) cum.push(cum[d] + v(d)); else if (d === fe) cum.push(A + b[d] * (1 - frac) * f); else cum.push(cum[d] + b[d] * f); }
    out[k] = { actual: A, projected: cum[7], factor: Math.round(f * 100) / 100, base: b, cum };
  }
  return { ws, elapsed: e, layers: out };
}
// 地層図の材料: 3 つの分け方（インフラ／プロジェクト／案件）と、$ を週の % にする倍率（人が送った % ÷ その時刻までの実測 $）
export function strataData(rows, c, now, ref = null) {
  const views = {
    infra: (r) => (isInfraRow(r, c) ? 'インフラ' : (projectOf(r) || 'その他')),
    project: (r) => projectOf(r) || 'その他',
    case: (r) => r.case || 'その他',
  };
  const out = { views: {} }; let k = null;
  for (const [name, keyOf] of Object.entries(views)) {
    const dc = dailyCosts(rows, c, now, keyOf); const keys = [...new Set(Object.values(dc.days).flatMap((x) => Object.keys(x)))];
    const fc = weekForecast(dc, keys);
    if (name === 'infra') {
      const tot = (d) => keys.reduce((a, kk) => a + (fc.layers[kk].cum[Math.max(0, Math.min(7, d))] || 0), 0);
      if (ref && Number.isFinite(ref.pct) && ref.pct > 0) { const x = Math.min(fc.elapsed, Math.max(0, (Date.parse(ref.at) - dc.ws) / DAY)); const i = Math.floor(x); const dol = tot(i) + (tot(i + 1) - tot(i)) * (x - i); if (dol > 0) k = ref.pct / dol; }
      out.days = Object.keys(dc.days).length; out.elapsed = fc.elapsed; out.ws = dc.ws;
    }
    out.views[name] = { keys: keys.sort((a, b) => (a === 'インフラ' ? -1 : b === 'インフラ' ? 1 : fc.layers[b].projected - fc.layers[a].projected)), layers: fc.layers };
  }
  // 分け方で見込みの合計がずれないよう、プロジェクト・案件の見込み（今より先の分）を「インフラ／作業」の合計にそろえる
  const totOf = (v, f) => Object.values(v.layers).reduce((a, x) => a + f(x), 0); const P0 = totOf(out.views.infra, (x) => x.projected);
  for (const n of ['project', 'case']) { const v = out.views[n]; const A = totOf(v, (x) => x.actual); const P = totOf(v, (x) => x.projected); const sc = P - A > 0 ? Math.max(0, P0 - A) / (P - A) : 1;
    const fe = Math.floor(out.elapsed); for (const L of Object.values(v.layers)) { L.cum = L.cum.map((q, d) => (d > fe ? L.actual + (q - L.actual) * sc : q)); L.projected = L.cum[7]; } }
  out.k = k; // $ → %（null なら $ のまま見せる）
  const L = out.views.infra.layers; const sum = (f) => Object.values(L).reduce((a, x) => a + f(x), 0);
  out.total = { actual: sum((x) => x.actual), projected: sum((x) => x.projected) };
  out.infra = { actual: L['インフラ']?.actual || 0, projected: L['インフラ']?.projected || 0, budget: c.infra_budget_pct };
  out.infra.pct = k ? Math.round(out.infra.projected * k * 10) / 10 : null;
  out.pct = k ? Math.round(out.total.projected * k) : null;
  return out;
}
// インフラの見張り: 見込みが目安を超えた・設定と実際のモデルが違う・続くセッションの文脈が太った。担当のプロジェクトつき
// 定期実行の役の名前（[Scheduled] <P> <役>・旧名【定期実行】・受け取り箱）。2026-12-21 q10
export const ROLE_LABEL = /\[Scheduled\]|【定期実行】|受け取り箱|\binbox\b|hub-duty|hub 当番/i;
// 依頼の元にする行の新しさ（2026-12-23 P0: 朝の集計がほかのプロジェクトを読めなかった日に、前の日の行で依頼が出た）。
//   その日に測れた行（INFRA_FRESH_H 時間以内）だけで、モデル・量の依頼を作る。見込み（地層図）は今までどおり全部の行で出す
export const INFRA_FRESH_H = 20;
export function infraIssues(rows, c, now, ref = null, o = {}) {
  const t = Date.parse(now); const out = []; const sd = strataData(rows, c, now, ref);
  const live = o.triggers instanceof Set ? o.triggers : null; // 今の定期実行の id。一覧に無い定期実行の行は使わない
  const latest = {}; for (const r of rows || []) if (isInfraRow(r, c) && Date.parse(r.at) <= t && t - Date.parse(r.at) <= INFRA_FRESH_H * 3600000 && !(live && r.trigger && !live.has(r.trigger))) { const k = r.trigger || r.session; if (!latest[k] || Date.parse(latest[k].at) < Date.parse(r.at)) latest[k] = r; }
  const roles = Object.values(latest);
  // 役ごとの 1 日の量（直近の差・毎回新しい回は 1 回 × 回数）
  const perDay = (r) => { const dc = dailyCosts((rows || []).filter((x) => x.session === r.session), c, now, () => 'x'); const ds = dc.covered.filter((d) => d < Math.floor(sd.elapsed) + 1).slice(-3); return ds.length ? ds.reduce((a, d) => a + (dc.days[d]?.x || 0), 0) / ds.length : 0; };
  if (sd.infra.pct !== null && sd.infra.pct > c.infra_budget_pct) {
    const top = roles.map((r) => ({ r, d: perDay(r) })).sort((a, b) => b.d - a.d)[0];
    out.push({ kind: 'budget', project: top?.r.project || 'P0', who: top?.r.label || 'インフラ', what: `インフラの今週の見込みが ${sd.infra.pct}%（目安 ${c.infra_budget_pct}%）。いちばん多いのは ${top?.r.label || '—'}（1 日 約 $${Math.round(top?.d || 0)}）。1 回に呼ぶ道具を減らす・起きる回数を減らすで直す` });
  }
  for (const r of roles) {
    const used = famOf(Object.entries(r.by_model || {}).sort((a, b) => b[1] - a[1])[0]?.[0]); const want = famOf(r.want_model);
    if (want && used && want !== used) out.push({ kind: 'model', project: r.project || 'P0', who: r.label, what: r.per_run
      ? `${r.label} は設定が ${want} なのに、実際は ${used} で動いている。毎回新しいセッションの定期実行は設定に関係なくプロジェクトのモデルで動くので、継続セッションへ結び直す（専用のスレッドを ${want} に切り替え、そこから同じ指示文で定期実行を作り直して古い方を消す・立ち上げ手順 3）`
      : `${r.label} は設定が ${want} なのに、実際は ${used} で動いている。続くセッションのモデルを ${want} に切り替える（立ち上げ手順 3）` });
    // 文脈が太っていても 1 日の量が小さければ出さない（2026-12-13: 続くセッションは文脈が減らないので、呼ぶ回数を減らして直しても毎日同じ依頼が出てしまう）
    // 2026-12-15: 文脈の大きさ（fat_tokens）では出さない。続くセッションの文脈は自動でまとまるまで増え、人の作業なしに戻す道が無い（直せない知らせになる）。額（1 日の目安）だけで出す
    const d = !r.per_run ? perDay(r) : 0;
    // 役ごとの目安（room.json の usage.infra_roles: { "<役の名前の一部>": <1 日の $> }。2026-12-14 人がカードで hub 当番を「2 時間おき」と選び、目安をその形に合わせた。無い役は infra_role_day_usd）
    const lim = Object.entries(c.infra_roles || {}).find(([k]) => String(r.label || '').includes(k))?.[1] ?? (c.infra_role_day_usd ?? 1);
    if (d > lim) out.push({ kind: 'context', project: r.project || 'P0', who: r.label, what: `${r.label} は続くセッションで、1 回に ${Math.round(Number(r.context) / 1000)}k トークンを読み直している（1 日 約 $${d.toFixed(1)}）。1 回に呼ぶ道具を減らす（まとめる・裏で回さない・終わる前に知らせを読み切る。受け取り箱は inbox-run）か、起きる回数を減らす` });
  }
  // 2026-12-17 トークン効率 T4: 文脈の大きいスレッド。1 時間以上あいて起きるたびに文脈を丸ごと書き直す（実測 1 回 $2〜3・スレッドの費用の 33〜47%）。
  // 新しいスレッドへ引き継ぐと説明者は 1 回 $2〜2.7 → 全体で $0.8（Sonnet・文脈 14 万）。決まりは roles/project-lead.md 9（20 万で引き継ぐ）。ここは守られていないものを出す
  const lastTh = {}; for (const r of rows || []) if (r.kind === 'thread' && Date.parse(r.at) <= t && t - Date.parse(r.at) <= DAY) { if (!lastTh[r.session] || Date.parse(lastTh[r.session].at) < Date.parse(r.at)) lastTh[r.session] = r; }
  const lim = c.handoff_tokens ?? 250000;
  // 2026-12-21 トークン効率 q10: 定期実行の役（受け取り箱・hub 当番・写し）の続くセッションは引き継がない（継続が最安。40 万で自動でまとまる）。
  // 役のスレッドは文脈の大きさでなく額（1 日の量）で見て、目安を超えたら「呼ぶ回数・道具を減らす」を出す
  const infraSess = new Set(roles.map((r) => r.session));
  const isRole = (r) => infraSess.has(r.session) || ROLE_LABEL.test(String(r.label || '')) || (c.infra_threads || []).includes(r.thread) || (c.scheduled_threads || []).includes(String(r.thread || '').toLowerCase());
  for (const r of Object.values(lastTh)) if (isRole(r)) {
    if (infraSess.has(r.session)) continue; // 定期実行の行で額を見ている
    const d = perDay(r); const rl = Object.entries(c.infra_roles || {}).find(([k]) => String(r.label || '').includes(k))?.[1] ?? (c.infra_role_day_usd ?? 1);
    if (d > rl) out.push({ kind: 'context', project: projectOf(r) || 'P0', who: r.label, what: `${r.label} は定期の役の続くセッションで、1 日 約 $${d.toFixed(1)}（目安 $${rl}・文脈 ${Math.round(Number(r.context) / 1000)}k）。新しいスレッドへは引き継がず、1 回に呼ぶ道具を減らすか、起きる回数を減らす` });
  }
  for (const r of Object.values(lastTh)) if (!isRole(r) && Number(r.context) > lim) out.push({ kind: 'handoff', project: projectOf(r) || 'P0', who: r.label, what: `${r.label} の文脈が ${Math.round(Number(r.context) / 1000)}k（目安 ${Math.round(lim / 1000)}k）。1 時間以上あいて起きるたびに全部を書き直す（1 回 $2〜3）。区切りで いま・次・決めたこと をステータスに書き、統括に新しいスレッドを頼む（roles/project-lead.md 9）` });
  return { strata: sd, issues: out };
}
// 地層図（SVG）。今より右は見込み（薄く）。3 つの分け方はラジオで切り替える（JS なし）
export function strataHtml(sd) {
  if (!sd || !sd.days) return '';
  const W = 440, H = 200, X0 = 34, Y0 = 10, PW = 396, PH = 160; const k = sd.k; const unit = k ? '%' : '$';
  const pal = ['#3b6ea8', '#7f9fc4', '#a4bcd5', '#c9d6e3', '#5b8bbf', '#94b0cf', '#b7c9dc', '#dfe7f0'];
  const top = Math.max(k ? 100 : 0, ...Object.values(sd.views).map((v) => Object.values(v.layers).reduce((a, x) => a + x.projected, 0) * (k || 1)));
  const x = (d) => X0 + PW * d / 7; const y = (v) => Y0 + PH * (1 - v / (top || 1));
  const dowJ = ['日', '月', '火', '水', '木', '金', '土']; const ws = new Date(sd.ws + 9 * 3600000);
  const grid = (k ? [0, 25, 50, 75, 100] : [0, top / 2, top]).map((v) => `<line x1="${X0}" x2="${X0 + PW}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#ddd"/><text x="${X0 - 4}" y="${(y(v) + 3).toFixed(1)}" font-size="9" text-anchor="end" fill="#666">${k ? v : Math.round(v)}${unit}</text>`).join('');
  const lab = [...Array(8)].map((_, i) => `<text x="${x(i).toFixed(1)}" y="${Y0 + PH + 12}" font-size="9" text-anchor="middle" fill="#444">${dowJ[(ws.getUTCDay() + i) % 7]}</text>`).join('');
  const now = x(sd.elapsed);
  const svg = (v) => { let base = Array(8).fill(0); const polys = v.keys.map((kk, i) => { const L = v.layers[kk]; const topv = L.cum.map((c0, d) => base[d] + c0 * (k || 1)); const col = kk === 'インフラ' ? '#9aa0a6' : pal[i % pal.length];
      const pts = topv.map((q, d) => `${x(d).toFixed(1)},${y(q).toFixed(1)}`).join(' ') + ' ' + base.map((q, d) => `${x(d).toFixed(1)},${y(q).toFixed(1)}`).reverse().join(' '); base = topv; return `<polygon points="${pts}" fill="${col}" stroke="#fff" stroke-width=".5"><title>${esc(kk)}: 今 ${(L.actual * (k || 1)).toFixed(1)}${unit}・見込み ${(L.projected * (k || 1)).toFixed(1)}${unit}</title></polygon>`; });
    const leg = v.keys.map((kk, i) => `<span class="lg"><i style="background:${kk === 'インフラ' ? '#9aa0a6' : pal[i % pal.length]}"></i>${esc(kk)}</span>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="今週の使用量の地層図">${grid}${polys.join('')}<rect x="${now.toFixed(1)}" y="${Y0}" width="${Math.max(0, X0 + PW - now).toFixed(1)}" height="${PH}" fill="#fff" opacity=".45"/><line x1="${now.toFixed(1)}" x2="${now.toFixed(1)}" y1="${Y0}" y2="${Y0 + PH}" stroke="#d97706" stroke-dasharray="3 2"/><text x="${(now + 3).toFixed(1)}" y="${Y0 + 9}" font-size="9" fill="#d97706">今 → 見込み</text>${lab}</svg><div class="lgs">${leg}</div>`; };
  const names = { infra: 'インフラ／作業', project: 'プロジェクト', case: '案件' };
  const radios = Object.keys(names).map((n, i) => `<input type="radio" name="strata" id="st-${n}"${i ? '' : ' checked'}><label for="st-${n}">${names[n]}</label>`).join('');
  const panes = Object.keys(names).map((n) => `<div class="st-pane st-${n}">${svg(sd.views[n])}</div>`).join('');
  const f = (v) => (k ? `${Math.round(v * k * 10) / 10}%` : `$${Math.round(v)}`);
  const over = sd.infra.pct !== null && sd.infra.pct > sd.infra.budget;
  return `<style>.strata .st-pane{display:none}#st-infra:checked~.st-infra,#st-project:checked~.st-project,#st-case:checked~.st-case{display:block}.strata input{display:none}.strata label{display:inline-block;border:1px solid #bbb;border-radius:12px;padding:1px 8px;margin:0 4px 6px 0;font-size:12px;cursor:pointer}.strata input:checked+label{border-color:#222;font-weight:bold}.strata .lgs{font-size:11px;margin-top:2px}.strata .lg{margin-right:8px;white-space:nowrap}.strata .lg i{display:inline-block;width:9px;height:9px;margin-right:3px;vertical-align:middle}</style>`
    + `<div class="strata">${radios}${panes}<div class="meta">今週ここまで ${f(sd.total.actual)}・リセット時の見込み ${f(sd.total.projected)}／インフラ ${f(sd.infra.actual)} → 見込み ${f(sd.infra.projected)}（目安 ${sd.infra.budget}%）${over ? '・<b>目安を超える見込み</b>' : ''}</div>`
    + `<div class="meta">見込みは曜日ごとの過去の実績に、今週の実績で補正を掛けて毎日出し直す。${k ? '% は送った週の % で $ を換算（測れていないセッションの分は比例で配る）' : '週の % がまだ無いので $ で出す'}</div></div>`;
}
