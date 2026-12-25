// report.mjs — 静的な説明レポート（カード型）。台本に overview があるとき explain.mjs が使う。
//
// 物語の順: ① 概要（背景・目的・実施内容）→ ② 前提（構成・プロセスの全体像）→ ③-1 研究内容（抽象 → 具体）・③-2 成果物。
// 図はブラウザなしで SVG にして埋める（図エンジンの render_svg）。カードは角丸で、左右 2 段以上に並ぶ。
// 読み上げ・ツアーはまだ載せない（2026-11-23 人の指示: まず静的に説明できるものを作る）。
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, copyFileSync } from 'node:fs';
import { resolve, join, basename, dirname, relative } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { craftWarnings } from './craft.mjs';
import { inlineMath, MATH_CSS } from './math.mjs';
const IMG_EXT = /\.(png|jpe?g|webp|svg|gif)$/i;

// ページの中で動く部分（直す・付箋・並べ替え・直しの一覧と AI に送る）。組み立て時にページへ埋め込む
// 共通の殻（左ペインを畳む・目次のアイコン）。開発元と入れた先は <repo>/tools/tazuna/ui、公開パッケージの中は <pkg>/ui。無ければ殻なし
const TZ_UI = [fileURLToPath(new URL('../../../../tools/tazuna/ui', import.meta.url)), fileURLToPath(new URL('../../../ui', import.meta.url))].find((d) => existsSync(join(d, 'shell.css')));
const tzShell = (f) => (TZ_UI ? readFileSync(join(TZ_UI, f), 'utf8') : '');
const CLIENT = readFileSync(fileURLToPath(new URL('./report_client.js', import.meta.url)), 'utf8').replace(/<\/script/gi, '<\\/script');

export const SECTIONS = [
  { id: 'overview', no: '①', label: '概要', en: 'OVERVIEW', hint: '背景・目的・実施内容' },
  { id: 'premise', no: '②', label: '前提', en: 'PREMISE', hint: '構成・プロセスの全体像' },
  { id: 'findings', no: '③-1', label: '研究内容', en: 'FINDINGS', hint: 'Findings（抽象 → 具体）' },
  { id: 'results', no: '③-2', label: '成果物', en: 'RESULTS', hint: 'Results' },
];
// カードの名前・熟成の印・付録（2026-12-25）。memo = まだ確かめていない／checked = 確かめた（既定）／old = 新しいカードに置き換えた
export const CARD_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const CARD_STATES = { memo: 'メモ', checked: '', old: '古い' };
const APPX_FILE = /^(?!\/)(?!.*\.\.)[^\\]+$/;
export const OVERLAP_MIN = 0.7;
// 題の重なり: 飾り（** や空白・句読点）を除いた 2 文字ずつの組が、どれだけ共通か（0〜1。Dice 係数）
export function titleOverlap(a, b) {
  const g = (t) => { const x = String(t || '').replace(/\*\*|[\s、。・「」（）()\[\]:：,.]/g, ''); const m = new Map(); for (let i = 0; i < x.length - 1; i++) { const k = x.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const A = g(a), B = g(b); let n = 0, na = 0, nb = 0; for (const v of A.values()) na += v; for (const v of B.values()) nb += v; for (const [k, v] of A) n += Math.min(v, B.get(k) || 0);
  return na + nb ? (2 * n) / (na + nb) : 0;
}
// 案件を始めるときの台本のひな形（2026-12-25 計画シート info_ripen）: 最初からカード型で、各節に名前つきの「メモ」のカードを 1 枚ずつ置く。
//   調べた結果は文章の記録でなく、ここへカードを足していく（細かい表・出典は appendix/ の付録へ）。検査（checkReport）に通る形で返す
export function scriptSkeleton(id, title = '', goal = '') {
  const t = String(title || id); const memo = (cid, ttl, pt) => ({ id: cid, state: 'memo', topics: [], title: ttl, points: [pt] });
  return { id: String(id), title: t, lead: '（分かったことを 1 文で。**重要語**は太字）',
    overview: { background: ['（なぜ調べるか。**重要語**を太字で）'], purpose: [goal ? String(goal).slice(0, 56) : '（何が分かれば終わりか）'], done: ['（したこと。カードを足すたびに直す）'] },
    premise: [memo('base-01', '（前提: 全体の構成・進め方）', '前提が分かったら書き、印 memo を外す')],
    findings: [memo('find-01', '（分かったことを 1 枚に 1 つ。題は主張で書く）', '調べた結果はここへ足す。名前（id）は題を直しても変えない')],
    results: [memo('out-01', '（成果物を 1 枚に 1 つ）', '細かい表・出典・一回限りのレポートは付録（appendix）に置き、カードから指す')] };
}
export const REPORT_LIMITS = { point: 60, points: 4, cards: 8, list: 6, anim: 8, rows: 12, code: 14 };
const OV = [['background', '背景'], ['purpose', '目的'], ['done', '実施内容']];

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const plain = (s) => String(s).replace(/\*\*/g, '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 重要語は **…** で太字（数秒で分かるように。マーカーは引かない・2026-11-23 人）、`…` はパス
// 直せる文（2026-12-04 計画シート report_edit_20261204）: data-p は台本（explain.json）の中の場所、data-src は元の文（**…** つき）。
// ページでダブルクリックして直した文は「元の文 → 直した文」として AI に送られ、`explain.mjs apply-edits` が台本へ入れる。人の文（script.human）は鉛筆印
export const textHash = (t) => createHash('sha1').update(String(t)).digest('hex').slice(0, 12);
const ed = (script, tag, p, src, cls = '') => `<${tag} class="ee${cls ? ` ${cls}` : ''}" data-p="${esc(p)}" data-src="${esc(src)}"${script?.human && p in script.human ? ' data-human' : ''}>${inl(src)}</${tag}>`;
// 用語（script.terms = { 語: "意味・単位" }）: 本文に出た語に点線を引き、ホバー（スマホはタップ）で意味と単位を出す（2026-12-20 人「RAO とか、説明や単位をホバーで」）。<code> の中は触らない
let TERM_RE = null; let TERMS = {};
export function setTerms(t) {
  TERMS = t && typeof t === 'object' ? t : {}; const ks = Object.keys(TERMS).filter((k) => k && typeof TERMS[k] === 'string').sort((a, b) => b.length - a.length);
  TERM_RE = ks.length ? new RegExp(`(?<![A-Za-z0-9_])(${ks.map((k) => esc(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![A-Za-z0-9_])`, 'g') : null;
}
const termOf = (h) => { for (const [k, v] of Object.entries(TERMS)) if (esc(k) === h) return v; return ''; };
function withTerms(html) {
  if (!TERM_RE) return html; let inCode = 0;
  return html.split(/(<[^>]+>)/).map((x) => {
    if (x.startsWith('<')) { if (/^<code\b/.test(x)) inCode++; else if (x === '</code>') inCode = Math.max(0, inCode - 1); return x; }
    return inCode ? x : x.replace(TERM_RE, (m) => `<span class="term" tabindex="0" data-tip="${esc(termOf(m))}">${m}</span>`);
  }).join('');
}
const inl1 = (t) => withTerms(inlineMath(esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>'))); // $…$ は式として組む（math.mjs）
// 文の中のリンク [文字](URL)（2026-12-12）。通すのは http(s) と相対の場所だけ。javascript: や data: などは、リンクにせず文字のまま出す
export const LINK_RE = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
export const safeHref = (u) => { const x = String(u); if (/^https?:\/\/\S+$/i.test(x)) return x; if (/^[a-z][a-z0-9+.-]*:/i.test(x) || /^[\\/][\\/]|^\\/.test(x) || /[\s\u0000-\u001f]/.test(x)) return null; return x; };
const inl = (t) => {
  const s = String(t ?? ''); let out = ''; let last = 0;
  for (const m of s.matchAll(LINK_RE)) {
    out += inl1(s.slice(last, m.index)); const h = safeHref(m[2]);
    out += h ? `<a href="${esc(h)}" target="_blank" rel="noopener">${inl1(m[1])}</a>` : inl1(m[0]); last = m.index + m[0].length;
  }
  return out + inl1(s.slice(last));
};

// ---- 検査 ----
// 確認問の正解の番号（0 から）。answer は選択肢の文か番号。合わなければ -1
export function quizAnswer(x) { const ch = arr(x?.choices).map(String); if (typeof x?.answer === 'number') return Number.isInteger(x.answer) && x.answer >= 0 && x.answer < ch.length ? x.answer : -1; return ch.indexOf(String(x?.answer ?? '')); }
const quizHtml = (qz) => (qz.length ? `<div class="quiz"><b>確認問</b>${qz.map((x, k) => `<fieldset data-q="${k}" data-a="${quizAnswer(x)}"><legend>${k + 1}. ${inl(String(x.q))}</legend>${arr(x.choices).map((c, j) => `<label><input type="radio" name="q${k}" value="${j}"> ${inl(String(c))}</label>`).join('')}</fieldset>`).join('')}</div>` : '');
export function checkReport(script, { base = '.', root = '.' } = {}) {
  const errors = []; const warnings = [];
  if (!script?.id || !/^[\w.-]+$/.test(String(script.id))) errors.push('id は英数字・_・-・. で書く（記録と返事のフォルダ名になる）');
  if (!script?.title) errors.push('title（題）が無い');
  const ov = script?.overview || {};
  for (const [k, name] of OV) {
    const pts = arr(ov[k]);
    if (!pts.length) errors.push(`① 概要の ${name}（overview.${k}）が無い`);
    if (pts.length > REPORT_LIMITS.points) errors.push(`① 概要の ${name} は ${REPORT_LIMITS.points} 行まで（いま ${pts.length}）`);
    pts.forEach((p) => { if (plain(p).length > REPORT_LIMITS.point) errors.push(`① 概要の ${name}: 1 行 ${REPORT_LIMITS.point} 字まで（「${plain(p).slice(0, 16)}…」${plain(p).length} 字）。数秒で読める短さにする`); });
  }
  if (!OV.some(([k]) => arr(ov[k]).some((p) => /\*\*[^*]+\*\*/.test(p)))) errors.push('① 概要に重要語のハイライト（**語**）が 1 つも無い');
  // 確認問（quiz: [{ q, choices, answer }]・2〜3 問。answer は正しい選択肢の文か、0 から数えた番号）。評価カードに出し、何問合ったかを記録に残す（2026-12-13 depth_fit Q2）
  if (script?.quiz !== undefined) {
    const qz = arr(script.quiz);
    if (!Array.isArray(script.quiz)) errors.push('quiz は [{ q, choices, answer }] の配列で書く');
    else if (qz.length < 2 || qz.length > 3) warnings.push(`quiz は 2〜3 問にする（いま ${qz.length} 問）`);
    qz.forEach((x, k) => { if (!x?.q) errors.push(`quiz ${k + 1}: q（問い）が無い`); const ch = arr(x?.choices); if (ch.length < 2) errors.push(`quiz ${k + 1}: choices は 2 つ以上`); if (quizAnswer(x) < 0) errors.push(`quiz ${k + 1}: answer が choices のどれでもない（選択肢の文か 0 から数えた番号）`); });
  }
  // 人が直した文（script.human = { 場所: 文のハッシュ }）を AI が書き換えていないか（2026-12-04）。書き換わっていたら人の直しが消えた疑い
  for (const [pth, h] of Object.entries(script?.human || {})) {
    const v = getPath(script, pth);
    if (v === undefined) warnings.push(`人の文 ${pth} が台本に無い（消えた疑い）`);
    else if (textHash(v) !== h) warnings.push(`人の文 ${pth} が書き換わっている（人が直した文は上書きしない。直したいときは人の直しとして apply-edits で入れる）`);
  }
  if (script?.terms !== undefined) {
    if (!script.terms || typeof script.terms !== 'object' || Array.isArray(script.terms)) errors.push('terms は { 語: "意味・単位" } で書く');
    else for (const [k, x] of Object.entries(script.terms)) { if (typeof x !== 'string' || !x.trim()) errors.push(`terms の「${k}」に意味が無い`); else if (x.length > 120) warnings.push(`terms の「${k}」が長い（${x.length} 字）。120 字まで`); if (!JSON.stringify({ ...script, terms: undefined }).includes(k)) warnings.push(`terms の「${k}」が本文に出てこない`); }
  }
  const maps = {};
  for (const [k, m] of Object.entries(script?.maps || {})) {
    const f = m?.file ? resolve(base, String(m.file)) : null;
    if (!f || !existsSync(f)) { errors.push(`地図 ${k}: file が見つからない（${m?.file || '未指定'}）`); continue; }
    try { maps[k] = readJson(f); } catch (e) { errors.push(`地図 ${k}: JSON が読めない（${e.message}）`); }
  }
  const ids = (o) => { const s = new Set(); for (const n of o?.graph?.nodes || []) s.add(String(n.id)); for (const d of o?.diagrams || (o?.meta ? [o] : [])) for (const n of d?.nodes || []) s.add(String(n.id)); return s; };
  const card = (c, at) => {
    if (!c?.title) errors.push(`${at}: title が無い`);
    // カードは情報の置き場（2026-12-25 計画シート info_ripen）: 変わらない名前 id・熟成の印 state・分野の語 topics・付録 appendix
    if (c?.id != null && !CARD_ID.test(String(c.id))) errors.push(`${at}: id（カードの名前）は英小文字・数字・- で書く（例 part-07。並べ替えても題を直しても変えない）`);
    if (c?.state != null && !CARD_STATES[c.state]) errors.push(`${at}: state（熟成の印）は ${Object.keys(CARD_STATES).join(' / ')} のどれか`);
    if (c?.topics != null && (!Array.isArray(c.topics) || c.topics.some((x) => typeof x !== 'string' || !x.trim()))) errors.push(`${at}: topics（分野の語）は文字の配列で書く`);
    if (c?.appendix != null && !Array.isArray(c.appendix)) errors.push(`${at}: appendix（付録）は [{ label, file | href }] で書く`);
    for (const a of arr(c?.appendix)) {
      if (!a?.label || (!a?.file && !a?.href)) errors.push(`${at}: appendix は { label, file | href } で書く（label と、file か href が要る）`);
      else if (a.file && (!APPX_FILE.test(String(a.file)) || !existsSync(resolve(base, String(a.file))))) errors.push(`${at}: 付録のファイルが見つからない（${a.file}）。台本のフォルダの appendix/ に置く`);
      else if (a.href && !safeHref(String(a.href))) errors.push(`${at}: 付録の href は http(s):// か相対の場所で書く（${a.href}）`);
    }
    if (c?.lead != null && typeof c.lead !== 'string') errors.push(`${at}: lead（題の下の結論 1〜2 行）は文字で書く`);
    else if (c?.lead && plain(c.lead).length > REPORT_LIMITS.point * 2) warnings.push(`${at}: lead が長い（${plain(c.lead).length} 字）。1〜2 行にする`);
    if (c?.show != null && (!Array.isArray(c.show) || c.show.some((x) => typeof x !== 'string'))) errors.push(`${at}: show（見せる要点）は文字の配列で書く`);
    else if (arr(c?.show).length > REPORT_LIMITS.points) warnings.push(`${at}: show が ${arr(c.show).length} 行ある。見せる点は ${REPORT_LIMITS.points} 行まで（詳しくは points へ）`);
    if (c?.fold != null && typeof c.fold !== 'boolean') errors.push(`${at}: fold は true か false`);
    for (const p of arr(c?.points)) if (plain(p).length > REPORT_LIMITS.point * 2) warnings.push(`${at}: 長い行がある（${plain(p).length} 字）。分けると読みやすい`);
    const fg = c?.figure;
    if (fg) {
      const key = fg.tree?.map || fg.map;
      if (fg.plan) { if (!script.plan) errors.push(`${at}: figure.plan を使うなら台本に plan（title・stages・now）を書く`); }
      else if (!key || !maps[key]) errors.push(`${at}: figure の地図「${key || ''}」が maps に無い`);
      else { const have = ids(maps[key]); for (const f of [...arr(fg.focus), ...arr(fg.tree?.open), ...arr(fg.tree?.root).filter((r) => r !== '.')]) if (!have.has(String(f))) errors.push(`${at}: 「${f}」が地図 ${key} に無い`); }
    }
    const an = arr(c?.anim);
    if (an.length) {
      if (!fg) errors.push(`${at}: anim は図（figure）のあるカードに付ける`);
      if (an.length > REPORT_LIMITS.anim) errors.push(`${at}: anim は ${REPORT_LIMITS.anim} 歩まで（いま ${an.length}）`);
      const key = fg?.tree?.map || fg?.map; const have = fg?.plan ? new Set((script.plan?.stages || []).map((_, k) => `s${k + 1}`)) : key && maps[key] ? ids(maps[key]) : null;
      an.forEach((a, k) => {
        if (!a?.say) errors.push(`${at}: anim ${k + 1} 歩目に say（読み上げの文）が無い`);
        else if (String(a.say).length > 80) errors.push(`${at}: anim ${k + 1} 歩目の読み上げは 80 字まで（いま ${String(a.say).length}）`);
        if (have) for (const f of arr(a?.focus)) if (!have.has(String(f))) errors.push(`${at}: anim ${k + 1} 歩目の「${f}」が図に無い`);
      });
    }
    for (const p of arr(c?.path)) { const q = String(p).replace(/:\d+(-\d+)?$/, ''); if (!existsSync(resolve(root, q))) errors.push(`${at}: path「${p}」がリポジトリに無い`); }
    // 画像（実物の見た目: CAD・画面・グラフ）。file は台本のフォルダから見た場所
    for (const l of arr(c?.links)) if (!l?.href) errors.push(`${at}: links は { label, href } で書く（href が無い）`);
    // 表（table: { head, rows, hl, caption }）。比べる・対応を見せる中身は文でなく表に（2026-12-20 人「計算ステップのどこ → どのファイル」の対応）
    const tb = c?.table;
    if (tb) {
      const hd = arr(tb.head); const rs = arr(tb.rows);
      if (!hd.length || !rs.length) errors.push(`${at}: table に head（列の名前）と rows（[[…], …]）が要る`);
      rs.forEach((r, k) => { if (!Array.isArray(r) || r.length !== hd.length) errors.push(`${at}: table の ${k + 1} 行目の数（${arr(r).length}）が head の数（${hd.length}）と違う`); });
      for (const h of arr(tb.hl)) if (!(Number.isInteger(h) && h >= 0 && h < rs.length)) errors.push(`${at}: table の hl は 0 から数えた行の番号で書く（「${h}」）`);
      if (rs.length > REPORT_LIMITS.rows) warnings.push(`${at}: table が ${rs.length} 行ある。${REPORT_LIMITS.rows} 行までにする`);
    }
    // コードの横に解説（code: { path, from, to, blocks: [{ from, to, label, note }] }）。塊ごとに「何をする所か」を横に書く（2026-12-20 人「ブロックの地図がコードのどこか分からない」）
    const cd = c?.code;
    if (cd) {
      const f = String(cd.path || ''); const ab = resolve(root, f);
      if (!f || !existsSync(ab) || statSync(ab).isDirectory()) errors.push(`${at}: code の path「${f}」がリポジトリのファイルに無い`);
      else {
        const n = readFileSync(ab, 'utf8').split('\n').length; const a = Number(cd.from ?? 1); const b = Number(cd.to ?? n);
        if (!(a >= 1 && b >= a && b <= n)) errors.push(`${at}: code の from・to（${a}〜${b}）がファイルの行（1〜${n}）の外`);
        const bl = arr(cd.blocks);
        if (!bl.length) errors.push(`${at}: code に blocks（[{ from, to, label, note }]）が無い。塊ごとに何をする所かを書く`);
        let last = 0;
        bl.forEach((x, k) => {
          if (!x?.label) errors.push(`${at}: code の塊 ${k + 1} に label（何をする所か）が無い`);
          if (!(x?.from >= a && x?.to >= x?.from && x?.to <= b)) errors.push(`${at}: code の塊 ${k + 1}（${x?.from}〜${x?.to}）が from・to の外`);
          else if (x.from <= last) errors.push(`${at}: code の塊 ${k + 1} が前の塊と重なる（上から順に書く）`);
          else last = x.to;
        });
      }
    }
    for (const im of arr(c?.images)) {
      const f = String(im?.file || '');
      if (!f) errors.push(`${at}: images に file が無い`);
      else if (!IMG_EXT.test(f)) errors.push(`${at}: images の「${f}」は png・jpg・webp・svg・gif にする`);
      else if (!existsSync(resolve(base, f))) errors.push(`${at}: images の「${f}」が無い（台本のフォルダから見た場所で書く）`);
      if (im && !im.caption) warnings.push(`${at}: images の「${f}」に caption（何を見る画像か）が無い`);
      for (const mk of arr(im?.marks)) if (!(mk?.x >= 0 && mk?.x <= 100 && mk?.y >= 0 && mk?.y <= 100)) errors.push(`${at}: images の「${f}」の marks は x・y を画像に対する % (0〜100) で書く`);
    }
    // グラフ（chart）: データがあるときだけ。❶❷ を点に付け、説明文（points・text・caption）で同じ番号を引く（2026-11-30 人「グラフも ❶❷ 付けた説明文と共に」）
    const ch = c?.chart;
    if (ch) {
      const xs = arr(ch.x); const ss = arr(ch.series);
      if (!xs.length || !ss.length) errors.push(`${at}: chart に x（横軸の値）と series（[{ name, y }]）が要る`);
      ss.forEach((sr, k) => { if (arr(sr?.y).length !== xs.length) errors.push(`${at}: chart の series ${k + 1} の y の数（${arr(sr?.y).length}）が x の数（${xs.length}）と違う`); if (arr(sr?.y).some((v) => !Number.isFinite(Number(v)))) errors.push(`${at}: chart の series ${k + 1} の y に数でない値がある`); });
      if (ch.kind && !['line', 'bar'].includes(ch.kind)) errors.push(`${at}: chart の kind は line か bar`);
      if (!ch.ylabel) errors.push(`${at}: chart に ylabel（縦軸の名前と単位）が無い`);
      if (!arr(ch.marks).length) errors.push(`${at}: chart に ❶ の印（marks）が無い。本文が指す点に ❶❷ を付けて、説明文で引く`);
      arr(ch.marks).forEach((mk) => { if (!xs.some((x) => String(x) === String(mk?.x))) errors.push(`${at}: chart の印 ${circled(mk?.n)} の x「${mk?.x}」が x に無い`); });
    }
    // 印（❶❷）は説明文で引く: グラフ・画像に付けた番号が、points・text・caption のどこにも無いと不合格
    const said = [c?.lead || '', ...arr(c?.show), ...arr(c?.points), c?.text || '', ch?.caption || '', ...arr(c?.images).map((im) => im?.caption || '')].join(' ');
    for (const mk of [...arr(ch?.marks), ...arr(c?.images).flatMap((im) => arr(im?.marks))]) if (!said.includes(circled(mk?.n))) errors.push(`${at}: 印 ${circled(mk?.n)} を説明文（points・text・caption）で引いていない`);
  };
  for (const s of SECTIONS.slice(1)) {
    const cards = arr(script?.[s.id]);
    if (!cards.length) { errors.push(`${s.no} ${s.label}（${s.id}）のカードが無い`); continue; }
    cards.forEach((c, i) => card(c, `${s.no} ${s.label} ${i + 1} 枚目`));
  }
  {
    const all = SECTIONS.slice(1).flatMap((sec) => arr(script?.[sec.id]).map((c, i) => ({ at: `${sec.no} ${sec.label} ${i + 1} 枚目`, c })));
    const seen = new Map();
    for (const { at, c } of all) { if (c?.id == null) continue; const k = String(c.id); if (seen.has(k)) errors.push(`${at}: id「${k}」が ${seen.get(k)} と同じ。カードの名前は 1 枚に 1 つ`); else seen.set(k, at); }
    if (seen.size && seen.size < all.length) warnings.push(`名前（id）の無いカードが ${all.length - seen.size} 枚ある。論文・資料・地図から指せるよう、全部のカードに id を付ける`);
    // 枚数は縛らない。カードどうしが重ならないこと（MECE）を見る: 題が近い 2 枚は 1 枚にまとめるか、違いが題で分かるように直す
    const live = all.filter(({ c }) => c?.title && c?.state !== 'old');
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) { const r = titleOverlap(live[i].c.title, live[j].c.title); if (r >= OVERLAP_MIN) warnings.push(`W_OVERLAP ${live[i].at} と ${live[j].at}: 題が近い（重なり ${Math.round(r * 100)}%）。同じ話なら 1 枚にまとめ、違う話なら題で違いが分かるようにする`); }
  }
  // 始めたばかりの案件（その節が全部メモのカード）は、図・具体が無くても組める（警告にする。2026-12-25: まとまり切っていない情報も足して育てる）
  const young = (cs) => cs.length > 0 && cs.every((c) => c?.state === 'memo'); const need = (cs, msg) => (young(cs) ? warnings : errors).push(young(cs) ? `${msg}（メモの間は通す。確かめたら足す）` : msg);
  if (!arr(script?.premise).some((c) => c?.figure)) need(arr(script?.premise), '② 前提に全体像の図（figure）が 1 枚も無い');
  // ③ は抽象 → 具体: 図だけのカード（抽象）の後には、実物の path を持つカード（具体）が要る
  const fd = arr(script?.findings);
  if (!fd.some((c) => c?.figure)) need(fd, '③-1 研究内容に抽象の図（figure）が 1 枚も無い');
  fd.forEach((c, i) => { if (c?.figure && !c.path && !fd.slice(i + 1).some((x) => x?.path || x?.code)) errors.push(`③-1 研究内容 ${i + 1} 枚目: 抽象の図の後に、実物の path を持つ具体のカードを置く`); });
  if (!fd.some((c) => c?.path || c?.code)) need(fd, '③-1 研究内容に具体（実物の path か code）が 1 つも無い');
  // 図のないカードはどの段にも置ける（2026-12-12 別 PC の指摘: 言葉の表・早見表を置けなかった）。形・画面・グラフで見せられる成果は、文より図か画像にする（下の警告）
  if (!SECTIONS.slice(1).some((sec) => arr(script?.[sec.id]).some((c) => arr(c?.images).length))) warnings.push('画像（images）のカードが 1 枚も無い。形・画面・グラフなど目で見て分かる成果は、文より画像で見せる（できた所と、止まった所を並べる）');
  // 文の作法（tazuna-docs/RESEARCH.md §10。資料と同じ W_* の規則。警告だけ）
  warnings.push(...craftWarnings([
    ...OV.map(([k, name]) => ({ at: `① 概要の ${name}`, card: { points: arr(ov[k]) } })),
    ...SECTIONS.slice(1).flatMap((sec) => arr(script?.[sec.id]).map((c, i) => ({ at: `${sec.no} ${sec.label} ${i + 1} 枚目`, card: c }))),
  ]));
  return { errors, warnings };
}

// ---- 図（SVG）----
let renderSvg = null;
async function engine(root, dir) {
  if (renderSvg) return renderSvg;
  // 図エンジンの場所: --engine で渡すか、リポジトリの tools/diagram_engine（開発元）・tools/tazuna/engine（入れた先）・engine（パッケージの中）を探す
  const f = (dir ? [dir] : [join(root, 'tools/diagram_engine'), join(root, 'tools/tazuna/engine'), join(root, 'engine')]).map((d) => resolve(d, 'bin/lib/render_svg.mjs')).find((x) => existsSync(x));
  if (!f) return null;
  ({ renderSvg } = await import(pathToFileURL(f).href));
  return renderSvg;
}
// 構造の地図から、全体像の小さな木を作る（root の子 → open の子。focus を光らせる）
export function treeDiagram(map, { root = '.', open = [], focus = [], files = false, direction = 'TB' } = {}) {
  const ns = map?.graph?.nodes || []; const by = new Map(ns.map((n) => [String(n.id), n]));
  const parents = new Set(ns.map((n) => n.parent).filter(Boolean).map(String));
  const kids = (p) => ns.filter((n) => String(n.parent) === p && (files || parents.has(String(n.id)))).map((n) => String(n.id));
  const sel = [root, ...kids(root)];
  for (const o of arr(open)) { let a = o; const chain = []; while (a && a !== root && !sel.includes(a)) { chain.unshift(a); a = by.get(a)?.parent; } sel.push(...chain); for (const k of kids(o)) if (!sel.includes(k)) sel.push(k); }
  const name = (id) => (id === '.' ? String(map?.project?.title || map?.project?.id || 'root').split(/[\s—(（]/)[0] : by.get(id)?.name || id.split('/').pop());
  const nodes = sel.map((id) => ({ id, type: 'block', label: name(id) }));
  const edges = sel.filter((id) => id !== root && sel.includes(String(by.get(id)?.parent))).map((id, i) => ({ id: `t${i}`, from: String(by.get(id).parent), to: id }));
  return { meta: { id: 'tree', title: 'tree', projection: 'flat', theme: 'mono-light', grid: 10 }, layout: { algorithm: 'layered', direction }, layers: [{ id: 'base', label: 'base', z: 0 }], nodes, edges, focus: arr(focus).map(String) };
}
export function figureSvg(fg, ctx) {
  if (!ctx.render) return { svg: '', focus: [] };
  let d; let focus = arr(fg.focus).map(String);
  if (fg.plan) { d = ctx.planDiagram(ctx.script.plan); focus = focus.length ? focus : [`s${(ctx.script.plan.now ?? 0) + 1}`]; }
  else if (fg.tree) { d = treeDiagram(ctx.maps[fg.tree.map], { ...fg.tree, focus }); }
  else { const o = ctx.maps[fg.map]; d = o.diagrams ? { ...o, project: { ...(o.project || {}), entry: fg.view || o.project?.entry } } : o; }
  // 線に両端の箱の id を付ける（アニメで、光った箱どうしを結ぶ線も光らせるため）
  const dg = d.diagrams ? d.diagrams.find((x) => x.meta?.id === (fg.view || d.project?.entry)) || d.diagrams[0] : d;
  const ends = new Map((dg?.edges || []).map((e) => [String(e.id), [String(e.from), String(e.to)]]));
  const tagEdges = (svg) => svg.replace(/data-kind="edge" data-id="([^"]+)"/g, (m, id) => { const e = ends.get(id.replace(/&quot;/g, '"')); return e ? `${m} data-from="${esc(e[0])}" data-to="${esc(e[1])}"` : m; });
  try { return { svg: tagEdges(ctx.render(d, { view: fg.view, font: fg.font || 15, columns: fg.plan ? 'all' : undefined })), focus }; } catch (e) { ctx.warnings.push(`図を描けない（${e.message}）`); return { svg: '', focus: [] }; }
}
// 実物の中身: フォルダなら子の一覧（地図の説明つき）
function listing(p, ctx) {
  const abs = resolve(ctx.root, String(p).replace(/:\d+(-\d+)?$/, ''));
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return '';
  const desc = new Map(); for (const m of Object.values(ctx.maps)) for (const n of m?.graph?.nodes || []) if (n?.props?.description) desc.set(String(n.id), String(n.props.description));
  const rel = String(p).replace(/\/$/, '');
  const names = readdirSync(abs).filter((n) => !n.startsWith('.')).sort((a, b) => (statSync(join(abs, b)).isDirectory() - statSync(join(abs, a)).isDirectory()) || a.localeCompare(b));
  const rows = names.slice(0, REPORT_LIMITS.list).map((n) => { const d = statSync(join(abs, n)).isDirectory(); const t = desc.get(`${rel}/${n}`) || ''; return `<tr><td><code>${esc(n)}${d ? '/' : ''}</code></td><td>${esc(t.length > 70 ? t.slice(0, 70) + '…' : t)}</td></tr>`; });
  if (names.length > REPORT_LIMITS.list) rows.push(`<tr><td colspan="2" class="mut">ほか ${names.length - REPORT_LIMITS.list} 件</td></tr>`);
  return rows.length ? `<table class="ls">${rows.join('')}</table>` : '';
}

// 台本の中の場所（overview.done.0 / findings.1.points.0 / results.0.title）から文を取る・入れる
const pathParts = (p) => String(p).split('.');
export function getPath(script, p) {
  let o = script; for (const k of pathParts(p)) { if (o == null) return undefined; o = Array.isArray(o) ? o[Number(k)] : o[k]; }
  return typeof o === 'string' ? o : undefined;
}
function setPath(script, p, v) {
  const ks = pathParts(p); const last = ks.pop(); let o = script;
  for (const k of ks) o = Array.isArray(o) ? o[Number(k)] : o?.[k];
  if (o == null || typeof o[Array.isArray(o) ? Number(last) : last] !== 'string') return false;
  o[Array.isArray(o) ? Number(last) : last] = v; return true;
}
// ページで人が直した文（「元の文 → 直した文」）を台本へ入れる。元の文が台本と違えば入れずに衝突として返す（AI や別の人が先に直した）。
// 入れた文は script.human に場所とハッシュを足す（AI が後で書き換えないための印。check が見張る）
export function applyEdits(script, edits) {
  const applied = []; const conflicts = []; const already = [];
  for (const e of edits) {
    const cur = getPath(script, e.p);
    if (cur === undefined) { conflicts.push({ ...e, why: '台本にその場所が無い' }); continue; }
    if (cur === e.to) { already.push(e); script.human = { ...(script.human || {}), [e.p]: textHash(e.to) }; continue; }
    if (cur !== e.from) { conflicts.push({ ...e, why: '台本の文が、直す前の文と違う（先に直されている）', now: cur }); continue; }
    setPath(script, e.p, e.to); script.human = { ...(script.human || {}), [e.p]: textHash(e.to) }; applied.push(e);
  }
  return { applied, conflicts, already };
}
// 返事（kind: explain-edit）の「## 直し」の行（- {"p":…,"from":…,"to":…}）を読む
export function parseEdits(md) {
  const out = []; let on = false;
  for (const l of String(md).split('\n')) {
    if (/^##\s/.test(l)) { on = /^##\s*直し\s*$/.test(l); continue; }
    if (!on || !/^-\s*\{/.test(l)) continue;
    try { const o = JSON.parse(l.replace(/^-\s*/, '')); if (typeof o.p === 'string' && typeof o.from === 'string' && typeof o.to === 'string') out.push(o); } catch { /* 読めない行は飛ばす */ }
  }
  return out;
}

// 丸数字（❶〜⑳）。説明文とグラフ・画像の印をそろえる
export const circled = (n) => { const k = Number(n); return k >= 1 && k <= 10 ? String.fromCodePoint(0x2775 + k) : k >= 11 && k <= 20 ? String.fromCodePoint(0x24EB + k - 11) : `(${n})`; };
// グラフ（chart）を SVG にする: 折れ線（line・x は数）か棒（bar・x は名前）。色はモノトーン＋アクセント 1 色、印 ❶ は赤
export function chartSvg(ch) {
  const W = 560, H = 280, L = 56, R = 16, T = 16, B = 44; const pw = W - L - R, ph = H - T - B;
  const xs = arr(ch.x); const ss = arr(ch.series); const bar = ch.kind === 'bar' || xs.some((x) => !Number.isFinite(Number(x)));
  const ys = ss.flatMap((s) => arr(s.y).map(Number)).filter(Number.isFinite); if (!xs.length || !ys.length) return '';
  let y0 = Math.min(0, ...ys), y1 = Math.max(...ys); if (y1 === y0) y1 = y0 + 1; const pad = (y1 - y0) * 0.08; y1 += pad; if (y0 < 0) y0 -= pad;
  const yp = (v) => T + ph - ((v - y0) / (y1 - y0)) * ph;
  const xn = xs.map(Number); const xa = Math.min(...xn), xb = Math.max(...xn);
  const xp = (i) => bar ? L + (i + 0.5) * (pw / xs.length) : L + (xb === xa ? pw / 2 : ((xn[i] - xa) / (xb - xa)) * pw);
  const fmt = (v) => Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? Number(v).toExponential(1) : String(+Number(v).toFixed(2));
  const tick = Array.from({ length: 5 }, (_, k) => y0 + ((y1 - y0) * k) / 4);
  const col = (k) => (k === 0 ? 'var(--ink,#222)' : ['#8a8a8a', '#b5b5b5', '#5f5f5f'][(k - 1) % 3]);
  const g = [];
  g.push(...tick.map((v) => `<line x1="${L}" x2="${W - R}" y1="${yp(v)}" y2="${yp(v)}" stroke="#e5e5e5"/><text x="${L - 6}" y="${yp(v) + 4}" text-anchor="end" font-size="11" fill="#666">${esc(fmt(v))}</text>`));
  const every = Math.max(1, Math.ceil(xs.length / 8));
  g.push(...xs.map((x, i) => (i % every ? '' : `<text x="${xp(i)}" y="${H - B + 16}" text-anchor="middle" font-size="11" fill="#666">${esc(String(x))}</text>`)));
  g.push(`<line x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}" stroke="#999"/><line x1="${L}" x2="${L}" y1="${T}" y2="${T + ph}" stroke="#999"/>`);
  if (ch.xlabel) g.push(`<text x="${L + pw / 2}" y="${H - 6}" text-anchor="middle" font-size="12" fill="#444">${esc(ch.xlabel)}</text>`);
  if (ch.ylabel) g.push(`<text x="14" y="${T + ph / 2}" text-anchor="middle" font-size="12" fill="#444" transform="rotate(-90 14 ${T + ph / 2})">${esc(ch.ylabel)}</text>`);
  ss.forEach((s, k) => {
    const y = arr(s.y).map(Number);
    if (bar) { const bw = (pw / xs.length) * 0.7 / ss.length; y.forEach((v, i) => { const x = xp(i) - (pw / xs.length) * 0.35 + k * bw; g.push(`<rect x="${x}" y="${Math.min(yp(v), yp(0))}" width="${bw - 1}" height="${Math.abs(yp(0) - yp(v))}" fill="${col(k)}"/>`); }); }
    else g.push(`<polyline fill="none" stroke="${col(k)}" stroke-width="${k === 0 ? 2.2 : 1.6}" points="${y.map((v, i) => `${xp(i)},${yp(v)}`).join(' ')}"/>`);
  });
  if (ss.length > 1) g.push(...ss.map((s, k) => `<g transform="translate(${L + 8 + k * 120},${T + 4})"><rect width="14" height="3" y="5" fill="${col(k)}"/><text x="18" y="10" font-size="11" fill="#444">${esc(s.name || '')}</text></g>`));
  for (const mk of arr(ch.marks)) {
    const i = xs.findIndex((x) => String(x) === String(mk.x)); if (i < 0) continue;
    const s = ss[Number(mk.series) || 0] || ss[0]; const v = Number(arr(s.y)[i]); const cx = bar ? xp(i) : xp(i); const cy = yp(v);
    g.push(`<circle cx="${cx}" cy="${cy}" r="4" fill="var(--acc,#c0392b)"/><text x="${cx > W - R - 28 ? cx - 7 : cx + 7}" y="${cy < T + 18 ? cy + 20 : cy - 7}"${cx > W - R - 28 ? ' text-anchor="end"' : ''} font-size="16" font-weight="700" fill="var(--acc,#c0392b)">${circled(mk.n)}</text>`);
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ch.ylabel || 'グラフ')}" font-family="inherit">${g.join('')}</svg>`;
}

// ページの中身の指紋（台本のカードの文・並び）。作り直して台本が変わると変わる。ページの「反映済み」の判定に使う（時刻は入れない）
export const pageRev = (script) => textHash(JSON.stringify(['overview', 'premise', 'findings', 'results'].map((k) => script[k] ?? null)));

// 直す操作の見た目（資料のページの page_edit.css と同じ作り。説明レポートは別の道具なので小さく写してある）
const EDIT_CSS = `.tz-ui,.tz-ui *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
.tz-ui{--paper:var(--bg);--accent:#c0392b;font-family:inherit;color:var(--ink);line-height:1.5;font-size:14px}
.tz-ui button{font:inherit;font-size:13px;min-height:36px;padding:6px 12px;border:1px solid var(--line);border-radius:6px;background:var(--paper);color:var(--ink);cursor:pointer}
.tz-ui button.pri,.tz-ui button.on{background:var(--ink);color:var(--paper);border-color:var(--ink)}
.tz-ui button.dan{color:var(--accent)}.tz-ui button:disabled{opacity:.45;cursor:default}
.tz-tools{position:fixed;top:10px;right:10px;z-index:70;display:flex;gap:6px;align-items:center}
.tz-tools .cnt b{font-weight:700}.tz-tools .cnt.unsent{border-color:var(--accent)}.tz-tools .cnt.unsent b{color:var(--accent)}
.grid{position:relative}.ee{-webkit-touch-callout:none}
.tz-sticky-mode,.tz-sticky-mode *{cursor:copy!important}
.tz-pin{position:absolute;z-index:6;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50% 50% 50% 4px;background:#f5d64e;border:1px solid #c9a915;color:#5a4a00;font:700 12px/24px ui-monospace,monospace;text-align:center;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.2)}
.tz-pin.memo{background:#fff6c8}.tz-pin.sent{opacity:.6}
.tz-note{position:fixed;z-index:80;width:min(300px,calc(100vw - 20px));background:#fff8cf;border:1px solid #d9c46a;border-radius:6px;padding:10px;box-shadow:0 4px 18px rgba(0,0,0,.18);color:#222}
.tz-note .hd{font-size:12px;color:#6b5c10;margin-bottom:6px}
.tz-note textarea{width:100%;min-height:84px;font-family:inherit;font-size:15px;line-height:1.5;border:1px solid #d9c46a;border-radius:4px;padding:6px 8px;background:#fffdf0;color:#222}
.tz-note .seg{display:flex;gap:4px;margin:6px 0}.tz-note .seg button{flex:1;min-height:30px;padding:3px 6px;font-size:12px}
.tz-note .row{display:flex;gap:6px;justify-content:flex-end;margin-top:6px}
.tz-out{display:block;width:100%;box-sizing:border-box;min-height:8em;max-height:40vh;overflow:auto;resize:vertical;font:12px/1.5 var(--mono,monospace);margin:8px 0 4px}.tz-panel{position:fixed;top:56px;right:10px;z-index:75;width:min(420px,calc(100vw - 20px));max-height:calc(100dvh - 120px);overflow:auto;background:var(--paper);border:1px solid var(--line);border-radius:8px;padding:12px;box-shadow:0 6px 24px rgba(0,0,0,.16)}
.tz-panel[hidden],.tz-note[hidden]{display:none}
.tz-panel .hd{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:6px}.tz-panel .hd small{color:var(--sub)}
.tz-panel ul{list-style:none;margin:0;padding:0}
.tz-panel li{display:flex;gap:8px;align-items:flex-start;padding:7px 0;border-bottom:1px solid var(--line);font-size:13px;cursor:pointer}
.tz-panel li .bd{flex:1;min-width:0;word-break:break-word}.tz-panel li .wh{display:block;color:var(--sub);font-size:11px}
.tz-panel li del{color:var(--sub)}.tz-panel li .st{flex:none;font-size:11px;white-space:nowrap;padding-top:2px}
.tz-panel li .st.unsent{color:var(--accent)}.tz-panel li .st.sent{color:var(--sub)}.tz-panel li .st.done{color:#0a7}
.tz-panel li button{flex:none;min-height:26px;padding:2px 8px;font-size:11px}
.tz-panel .msg{font-size:13px;margin:8px 0;padding:6px 8px;border-radius:4px;background:var(--soft)}.tz-panel .msg.ng{color:var(--accent)}
.tz-panel .row{display:flex;gap:6px;justify-content:flex-end;margin-top:10px;flex-wrap:wrap}
.tz-panel textarea{width:100%;min-height:30vh;font:12px/1.5 ui-monospace,monospace}
@media (max-width:899px){.tz-tools{top:auto;bottom:12px}.tz-panel{top:auto;bottom:60px;max-height:calc(100dvh - 130px)}}
@media print{.tz-ui,.tz-pin,.zbar{display:none!important}}`;

// 表（table）: 1 行目が列の名前。hl の行を強調する
function tableHtml(t) {
  const hl = new Set(arr(t.hl).map(Number));
  return `<figure class="tb"><table class="tb"><thead><tr>${arr(t.head).map((h) => `<th>${inl(String(h))}</th>`).join('')}</tr></thead><tbody>${arr(t.rows).map((r, k) => `<tr${hl.has(k) ? ' class="hl"' : ''}>${arr(r).map((x) => `<td>${inl(String(x ?? ''))}</td>`).join('')}</tr>`).join('')}</tbody></table>${t.caption ? `<figcaption>${inl(t.caption)}</figcaption>` : ''}</figure>`;
}
// コードの横に解説（code）: 塊ごとに左にコード・右に「何をする所か」。長い塊は頭と尻だけ見せ、間を「⋮ n 行」に畳む
function codeHtml(cd, ctx) {
  const f = resolve(ctx.root, String(cd.path)); if (!existsSync(f)) return '';
  const L = readFileSync(f, 'utf8').split('\n'); const a = Number(cd.from ?? 1); const b = Number(cd.to ?? L.length);
  const keep = Number(cd.cut ?? REPORT_LIMITS.code);
  const lines = (x, y) => { const out = []; const n = y - x + 1; const show = n <= keep ? [[x, y]] : [[x, x + Math.ceil(keep / 2) - 1], [y - Math.floor(keep / 2) + 1, y]];
    show.forEach(([p, q], k) => { if (k) out.push(`<span class="ln cut">⋮ ${show[1][0] - show[0][1] - 1} 行</span>`); for (let j = p; j <= q; j++) out.push(`<span class="ln"><i>${j}</i>${esc(L[j - 1] ?? '')}</span>`); });
    return out.join(''); };
  const rows = []; let at = a;
  for (const x of arr(cd.blocks)) {
    if (x.from > at) rows.push(`<div class="cb gap"><pre>${lines(at, x.from - 1)}</pre><div></div></div>`);
    rows.push(`<div class="cb"><pre>${lines(x.from, x.to)}</pre><div class="cn"><b>${inl(String(x.label))}</b><span class="cl">L${x.from}${x.to > x.from ? `–${x.to}` : ''}</span>${x.note ? `<p>${inl(String(x.note))}</p>` : ''}</div></div>`);
    at = x.to + 1;
  }
  if (at <= b) rows.push(`<div class="cb gap"><pre>${lines(at, b)}</pre><div></div></div>`);
  return `<figure class="code"><div class="cpath"><code>${esc(String(cd.path))}</code> L${a}–${b}</div>${rows.join('')}${cd.caption ? `<figcaption>${inl(cd.caption)}</figcaption>` : ''}</figure>`;
}

let figNo = 0;
function cardHtml(c, sec, i, ctx) {
  const parts = [];
  let style = '';
  if (c.figure) {
    const { svg, focus } = figureSvg(c.figure, ctx);
    if (svg) {
      const id = `f${++figNo}`;
      style = focus.length ? `<style>${focus.map((f) => `#${id}:not(.anim-on) g[data-kind="node"][data-id="${CSS_ESC(f)}"] rect`).join(',')}{stroke:var(--acc)!important;stroke-width:3px!important;fill:var(--accbg)!important}</style>` : '';
      const key = c.figure.tree?.map || c.figure.map; const m = key && ctx.script.maps?.[key];
      const open = m?.url && !c.figure.plan ? `<a class="open" href="${esc(ctx.tool)}?src=${encodeURIComponent(m.url)}${c.figure.view || c.figure.tree ? `&view=${encodeURIComponent(c.figure.view || 'dir')}` : ''}${arr(c.figure.focus)[0] ? `&node=${encodeURIComponent(arr(c.figure.focus)[0])}` : ''}" target="_blank" rel="noopener">図ツールで開く ↗</a>` : '';
      // アニメ（anim）: 図の箱を順に光らせながら読み上げる。ページの ▶ で動く
      const anim = arr(c.anim).length ? ` data-anim="${esc(JSON.stringify(arr(c.anim).map((a) => ({ focus: arr(a.focus).map(String), say: String(a.say || '') }))))}"` : '';
      const play = anim ? `<div class="animbar"><button class="play" type="button">▶ 読み上げて見る</button><span class="saying"></span></div>` : '';
      const zbar = `<div class="zbar" role="group" aria-label="図の拡大縮小"><button type="button" data-z="out" title="小さく">−</button><span class="zv">全体</span><button type="button" data-z="in" title="大きく">＋</button><button type="button" data-z="fit" title="カードの幅に合わせる">幅に合わせる</button><button type="button" data-z="one" title="原寸">原寸</button></div>`;
      parts.push(`<div class="zfig">${zbar}<figure id="${id}"${anim}>${svg}${c.figure.caption || open ? `<figcaption>${c.figure.caption ? `<span class="cap">${inl(c.figure.caption)}</span>` : ''}${open}</figcaption>` : ''}</figure></div>${play}`);
    }
  }
  if (c.chart) parts.push(`<figure class="chart">${chartSvg(c.chart)}${c.chart.caption ? `<figcaption>${inl(c.chart.caption)}</figcaption>` : ''}</figure>`);
  if (c.table) parts.push(tableHtml(c.table));
  if (c.code) parts.push(codeHtml(c.code, ctx));
  const ims = arr(c.images);
  const imMarks = (im) => arr(im.marks).map((mk) => `<span class="imk" style="left:${Number(mk.x)}%;top:${Number(mk.y)}%">${circled(mk.n)}</span>`).join('');
  if (ims.length) parts.push(`<div class="imgs${ims.length > 1 ? ' two' : ''}">${ims.map((im) => `<figure class="img"><a href="img/${esc(basename(String(im.file)))}" target="_blank" rel="noopener"><img src="img/${esc(basename(String(im.file)))}" alt="${esc(plain(im.caption || ''))}" loading="lazy">${imMarks(im)}</a>${im.caption ? `<figcaption>${inl(im.caption)}</figcaption>` : ''}</figure>`).join('')}</div>`);
  // 既定はタイトル＋主となる図だけ。根拠（箇条書き・文・場所の表）と図の説明は畳む（2026-12-08 人「1 画面に出せる案件を増やす」）
  const why = [];
  const pts = arr(c.points); if (pts.length) why.push(`<ul>${pts.map((p, k) => ed(ctx.script, 'li', `${sec.id}.${i}.points.${k}`, p)).join('')}</ul>`);
  if (c.text) why.push(ed(ctx.script, 'p', `${sec.id}.${i}.text`, c.text));
  for (const p of arr(c.path)) if (c.list !== false) why.push(listing(p, ctx));
  const hasFig = parts.length > 0;
  // 見せる要点（show）は畳まない。show があれば、図の有無によらず詳しい説明（points・text・場所の表）を畳む。show が無い古い台本は今までどおり（図があれば畳む・無ければ開く）。fold: true / false で決めてもよい
  const shown = arr(c.show);
  if (shown.length) parts.push(`<ul class="show">${shown.map((p, k) => ed(ctx.script, 'li', `${sec.id}.${i}.show.${k}`, p)).join('')}</ul>`);
  const caps = (c.figure?.caption ? 1 : 0) + (c.chart?.caption ? 1 : 0) + ims.filter((im) => im.caption).length;
  const fold = !!(why.length || caps) && (typeof c.fold === 'boolean' ? c.fold : hasFig || shown.length > 0);
  if (why.length || caps) parts.push(`<button class="more" type="button" aria-expanded="${fold ? 'false' : 'true'}">${shown.length ? '詳しく' : '根拠'}${pts.length ? ` ${pts.length}` : ''}${caps ? '・図の説明' : ''}</button><div class="why">${why.join('')}</div>`);
  // カードの右上（2026-11-30 人「フッターはうっとおしい。右上に。リンクはアイコンだけで押すと出る。更新は左上の見出しと同じ大きさ」）:
  // 更新日時（日本時間）と、場所（path）・リンク（links）を 🔗 の中に畳む
  const st = ctx.stamps?.[`${sec.id}:${i}`] || '';
  const lk = [...arr(c.path).map((p) => `<span>📁 <code>${esc(p)}</code></span>`), ...arr(c.links).map((l) => `<a href="${esc(String(l?.href || ''))}" target="_blank" rel="noopener">${esc(String(l?.label || l?.href || ''))} ↗</a>`), ...arr(c.appendix).map((a) => `<a class="appx" href="${esc(appxHref(a))}" target="_blank" rel="noopener">付録: ${esc(String(a?.label || ''))} ↗</a>`), ...(arr(c.topics).length ? [`<span class="tp">分野: ${arr(c.topics).map((x) => esc(String(x))).join('・')}</span>`] : [])];
  const meta = st || lk.length ? `<div class="cmeta">${st ? `<span class="upd${st === ctx.newest ? ' new' : ''}" title="更新 ${esc(st)}（日本時間）">更新 ${esc(st.slice(5))}</span>` : ''}${lk.length ? `<details class="lk"><summary title="場所とリンク">🔗</summary><div class="pop">${lk.join('')}</div></details>` : ''}</div>` : '';
  const tag = c.figure && !c.path ? '抽象' : c.path && !c.figure ? '具体' : c.figure && c.path ? '抽象 → 具体' : '';
  const stl = CARD_STATES[c.state] || '';
  return `<article class="card${c.wide ? ' wide' : ''}${fold ? '' : ' open'}${stl ? ` st-${c.state}` : ''}"${i === 0 ? ` id="${sec.id}"` : ''} data-sec="${sec.id}" data-i="${i}" data-key="${sec.id}:${i}"${c.id ? ` data-id="${esc(String(c.id))}"` : ''}>${c.id ? `<a class="anch" id="c-${esc(String(c.id))}"></a>` : ''}${style}${meta}<div class="chip"><button class="grip" type="button" title="つかんで動かす">⋮⋮</button>${esc(sec.label)}${c.tag ? ` · ${esc(String(c.tag))}` : ''}${tag && sec.id === 'findings' ? ` · ${tag}` : ''}${stl ? ` · <b class="st">${stl}</b>` : ''}</div>${ed(ctx.script, 'h3', `${sec.id}.${i}.title`, c.title || '')}${c.lead ? ed(ctx.script, 'p', `${sec.id}.${i}.lead`, c.lead, 'lead') : ''}${parts.join('')}</article>`;
}
// 付録の場所: file は組み立て先の appendix/<名前>（.md は .html にして置く）、href はそのまま
export const appxHref = (a) => (a?.file ? `appendix/${basename(String(a.file)).replace(/\.md$/i, '.html')}` : String(a?.href || ''));
const CSS_ESC = (s) => String(s).replace(/["\\]/g, '\\$&');

// 図を描くための道具一式（地図・図エンジン）。資料への橋渡し（deck.mjs）も使う
// 共通の用語集: --terms の表 → <root>/tazuna/hub/terms.json → 道具に付けた初期値（terms.default.json）の順で 1 つ。台本の terms が上書きする（2026-12-20 人「他の PC でも」）
export function sharedTerms(root = '.', file) {
  for (const f of [file && resolve(String(file)), resolve(root, 'tazuna/hub/terms.json'), fileURLToPath(new URL('../terms.default.json', import.meta.url))]) {
    if (!f || !existsSync(f)) continue;
    try { const d = readJson(f); return { file: f, terms: d.terms || d }; } catch { return { file: f, terms: {} }; }
  }
  return { file: null, terms: {} };
}
export async function reportContext(script, { base = '.', root = '.', tool, engineDir, planDiagram, warnings = [], termsFile } = {}) {
  const maps = {}; for (const [k, m] of Object.entries(script.maps || {})) maps[k] = readJson(resolve(base, String(m.file)));
  const render = await engine(root, engineDir);
  if (!render) warnings.push('図エンジン（render_svg.mjs）が見つからない。図なしで組む（--engine で場所を渡す）');
  figNo = 0; setTerms({ ...sharedTerms(root, termsFile).terms, ...(script.terms || {}) });
  return { script, maps, render, root, tool: String(tool || script.tool || '../../../tools/diagram_drawer/index.html'), warnings, planDiagram };
}

// カードごとの更新日時（日本時間）。中身（JSON）のハッシュで前の組み立て（<out>/cards.json）と比べ、変わったカードだけ今の時刻にする。
// 台本のカードに updated を書けばそれを使う。いちばん新しい日時のカードの足に「最新」を付ける
// 手描きメモの入口（左下の ✏）。図ツールと同じ場所の memo.js を読む 1 行。保存先は IDEA
export const memoTag = (tool) => { const t = String(tool || '').split('?')[0].replace(/[^/]*$/, ''); return t ? `\n<script src="${t.replace(/"/g, '')}memo.js" data-to="idea"></script>` : ''; };
export function cardStamps(script, out, now = new Date()) {
  const jst = new Date(now.getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  let old = {}; try { old = out && existsSync(join(out, 'cards.json')) ? JSON.parse(readFileSync(join(out, 'cards.json'), 'utf8')).hash || {} : {}; } catch { old = {}; }
  const stamps = {}; const hash = {}; const cards = [];
  for (const sec of SECTIONS.slice(1)) arr(script[sec.id]).forEach((c, i) => {
    // 名前（id）と分野の語（topics）は中身に数えない: 付けただけで「更新」や、資料の「元が変わった」にならないように（2026-12-25 全案件の移行）。full は数えていた頃の控えを引き継ぐため
    const sha = (x) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 12); const { id: _i, topics: _t, ...body } = c || {}; const h = sha(body), full = sha(c);
    stamps[`${sec.id}:${i}`] = hash[h] = String(c?.updated || old[h] || old[full] || jst);
    if (c?.id) cards.push({ id: String(c.id), sec: sec.id, title: plain(String(c.title || '')), state: c.state || 'checked', topics: arr(c.topics).map(String), appendix: arr(c.appendix).map((a) => ({ label: String(a?.label || ''), href: appxHref(a) })), hash: h, updated: hash[h] });
  });
  const newest = Object.values(stamps).sort().pop() || '';
  return { stamps, newest, stampFile: { note: 'カードの中身のハッシュ → 更新日時（日本時間）。explain.mjs build が書く。cards は名前（id）のあるカードの索引（論文・資料・地図が、元のカードと「元が変わった」を知るのに使う）', hash, ...(cards.length ? { cards } : {}) } };
}

// 案件のセット（set.json・tazuna-docs の SET.md）: 発表資料・論文へのタブ。選ばなかった部品は薄く出し、押すと「作る」の依頼文をコピー
const SET_PARTS = [['slides', '発表資料'], ['paper', '論文'], ['report', '常駐レポート']];
export function setTabs(setFile, out) {
  if (!setFile || !existsSync(setFile)) return '';
  let d; try { d = JSON.parse(readFileSync(setFile, 'utf8')); } catch { return ''; }
  const chosen = Array.isArray(d.chosen) ? d.chosen : [], parts = d.parts || {}, title = d.title || basename(dirname(setFile));
  return '<nav class="settabs">' + SET_PARTS.map(([k, label]) => {
    if (k === 'report') return `<b>${esc(label)}</b>`;
    const v = parts[k]?.view;
    if (chosen.includes(k) && v) return `<a href="${esc(relative(resolve(out), resolve(dirname(setFile), v)).split('\\').join('/'))}">${esc(label)}</a>`;
    const ask = `案件「${title}」に${label}を作って（${basename(setFile)} の chosen に ${k} を足す）`;
    return `<a class="off" href="#" title="まだ作っていません。押すと「作る」の依頼文をコピーします" data-ask="${esc(ask)}" onclick="try{navigator.clipboard.writeText(this.dataset.ask)}catch(e){};this.textContent='依頼文をコピーしました';return false">${esc(label)}</a>`;
  }).join('') + '</nav>';
}

export async function buildReport(script, { base = '.', root = '.', out, tool, engineDir, mdLite, planDiagram, back, backLabel, termsFile } = {}) {
  const res = checkReport(script, { base, root });
  if (res.errors.length) return { ...res, built: false };
  const ctx = await reportContext(script, { base, root, tool, engineDir, planDiagram, warnings: res.warnings, termsFile });
  Object.assign(ctx, cardStamps(script, out));
  const ov = script.overview;
  const overview = `<article class="card wide ov" id="overview" data-sec="overview" data-i="0" data-key="overview:0"><div class="chip"><button class="grip" type="button" title="つかんで動かす">⋮⋮</button>概要</div><div class="cols">${OV.map(([k, name]) => `<div><h3>${name}</h3><ul>${arr(ov[k]).map((p, j) => ed(script, 'li', `overview.${k}.${j}`, p)).join('')}</ul></div>`).join('')}</div></article>`;
  // 段の見出しは中央に置かず、左のメニューに出す。カードは 1 つの格子に詰めて並べる（2026-11-23 人）
  const cards = [overview, ...SECTIONS.slice(1).flatMap((s) => arr(script[s.id]).map((c, i) => cardHtml(c, s, i, ctx)))];
  let report = '';
  if (script.report && mdLite) { const f = resolve(base, String(script.report)); if (existsSync(f)) report = mdLite(readFileSync(f, 'utf8')); else res.warnings.push(`report が見つからない（${script.report}）`); }
  mkdirSync(out, { recursive: true });
  const imgs = SECTIONS.slice(1).flatMap((sec) => arr(script[sec.id]).flatMap((c) => arr(c.images)));
  if (imgs.length) { mkdirSync(join(out, 'img'), { recursive: true }); for (const im of imgs) copyFileSync(resolve(base, String(im.file)), join(out, 'img', basename(String(im.file)))); }
  const appx = SECTIONS.slice(1).flatMap((sec) => arr(script[sec.id]).flatMap((c) => arr(c.appendix))).filter((a, i, l) => a?.file && l.findIndex((b) => b?.file === a.file) === i); // 何枚かのカードが同じ付録を指しても 1 回だけ
  if (appx.length) {
    // 付録どうしの .md へのリンクは、組み立てた .html へ向ける
    const mds = new Set(appx.map((a) => basename(String(a.file))).filter((n) => /\.md$/i.test(n)));
    const appxLink = (h) => { const m = /^(?:\.\/)?([^:/?#]+\.md)(#.*)?$/i.exec(h); return m && mds.has(m[1]) ? `${m[1].replace(/\.md$/i, '.html')}${m[2] || ''}` : h; };
    mkdirSync(join(out, 'appendix'), { recursive: true });
    for (const a of appx) {
      const f = resolve(base, String(a.file)); const name = basename(String(a.file));
      if (/\.md$/i.test(name) && mdLite) {
        const md = readFileSync(f, 'utf8');
        if (/^\s*```+\s*mermaid/m.test(md)) res.warnings.push(`付録 ${name}: mermaid の図は描けず、元の文字のまま出る。図ツールの JSON にしてカードの figure に載せる`);
        writeFileSync(join(out, 'appendix', name.replace(/\.md$/i, '.html')), appendixPage(String(a.label), mdLite(md, appxLink), String(script.title)));
      }
      else copyFileSync(f, join(out, 'appendix', name));
    }
  }
  // 戻り先（--back-link か台本の back）を付け忘れた作り直しで、戻るリンクが黙って消えないようにする: 前の版の戻り先を引き継いで知らせる
  if (!back && !script.back && existsSync(join(out, 'index.html'))) {
    const m = /<a class="back" href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/.exec(readFileSync(join(out, 'index.html'), 'utf8'));
    if (m) { const un = (t) => t.replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); back = un(m[1]); backLabel = backLabel || un(m[2]).replace(/^\s*←\s*/, '').trim(); res.warnings.push(`戻り先の指定が無いので、前の版の戻り先（${back}）を引き継いだ。台本の back に書くと毎回要らない`); }
  }
  writeFileSync(join(out, 'cards.json'), JSON.stringify(ctx.stampFile, null, 1) + '\n');
  writeFileSync(join(out, 'index.html'), reportPage({ hidden: SECTIONS.slice(1).reduce((n, sec) => n + arr(script[sec.id]).filter((c) => CARD_STATES[c?.state]).length, 0), back: String(back || script.back || ''), backLabel: String(backLabel || script.back_label || 'ダッシュボード'), tool: ctx.tool, settabs: setTabs(script.set ? resolve(base, String(script.set)) : (existsSync(resolve(base, 'set.json')) ? resolve(base, 'set.json') : (existsSync(resolve(base, '..', 'set.json')) ? resolve(base, '..', 'set.json') : '')), out), rev: pageRev(script), id: String(script.id), title: String(script.title), lead: String(script.lead || ''), deck: script.deck ? String(script.deck) : '', tree: script.tree ? String(script.tree) : '', paper: script.paper ? String(script.paper) : '', quiz: quizHtml(arr(script.quiz)) }, cards.join('\n'), report));
  return { ...res, built: true, out };
}

// 付録 1 件のページ（細かい表・出典・一回限りのレポート）。カードの 🔗 から開く
const appendixPage = (label, html, title) => `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(label)}</title>
<style>body{font:16px/1.8 system-ui,sans-serif;color:#1c1c1a;background:#fbfaf7;margin:0}main{max-width:900px;margin:0 auto;padding:24px 16px 80px}a.bk{font-size:13px;color:#555}h1{font-size:22px}h3{font-size:20px;margin:1.8em 0 .5em}h4{font-size:18px;margin:1.6em 0 .5em}h5{font-size:16px;margin:1.4em 0 .4em}table{border-collapse:collapse;display:block;overflow-x:auto}td,th{border:1px solid #cfcbc2;padding:4px 8px;font-size:14px;text-align:left}code{background:#efece4;padding:0 4px}pre{overflow-x:auto;background:#efece4;padding:12px;line-height:1.5;font-size:13px}pre code{padding:0}img{max-width:100%}blockquote{margin:1em 0;padding-left:12px;border-left:3px solid #cfcbc2}a{overflow-wrap:anywhere}small.of{color:#666}</style></head>
<body><main><a class="bk" href="../index.html">← ${esc(title)}</a><h1>${esc(label)}</h1><small class="of">付録</small>${html}</main></body></html>
`;
function reportPage(d, body, reportHtml) {
  // 見た目はダッシュボード（tazuna-auto の room）と同じ: 左に暗いメニュー、右に白い本文。PC 向け（携帯では上に帯）
  return `<!doctype html>
<html lang="ja" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(d.title)}</title>
<style>
:root{--ink:#14201a;--sub:#7a8580;--body:#2f3a34;--line:#e6e9e7;--hero:#0e1a15;--hero2:#1a2b24;--mint:#7fd1ae;--dim:#8fa39a;--acc:#1f4d3a;--bg:#fff;--soft:#f3f5f3;--accbg:#e8f3ee;--page:#f7f7f5}
*{box-sizing:border-box}html{background:var(--page);scroll-behavior:smooth}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.7 Inter,-apple-system,"Hiragino Sans","Noto Sans JP","Yu Gothic UI",sans-serif}
a{color:var(--acc);text-underline-offset:3px}
.shell{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh}
.side{background:var(--hero);color:#dfe7e2;position:sticky;top:0;height:100vh;padding:40px 28px;display:flex;flex-direction:column;gap:32px;overflow-y:auto}
.brand{display:flex;flex-direction:column;gap:6px;color:#fff;text-decoration:none;font-weight:300;font-size:18px;letter-spacing:.34em}
.brand small{font-size:11px;letter-spacing:.3em;color:var(--dim)}
.side .label{font-size:11px;letter-spacing:.26em;color:var(--dim);margin-bottom:8px}
/* 1 つ上へ戻る（共通の殻 tools/tazuna/ui/shell.css の .tz-back と同じ形。狭い画面は ← だけ） */
.side a.back{color:var(--mint);font-size:12px;line-height:1.5;letter-spacing:.04em;text-decoration:none;margin-bottom:-18px}.side a.back:hover{color:#fff}
.toc{display:flex;flex-direction:column;gap:2px}
.toc a{display:flex;align-items:center;padding:9px 0 9px 14px;border-left:2px solid transparent;color:#c9d4cd;text-decoration:none;font-size:12px;letter-spacing:.22em}
.toc a .tz-t{display:flex;flex-direction:column}.toc a small{font-size:12px;letter-spacing:.06em;color:var(--dim);margin-top:2px}
.toc a:hover,.toc a.on{color:#fff;border-left-color:var(--mint)}
.side .stamp{margin-top:auto;font-size:12px;line-height:1.7;color:var(--dim)}
.pane{padding:32px 32px 64px;max-width:1400px}
.top h1{font-size:26px;margin:0 0 4px;line-height:1.4}.top .lead{margin:0 0 16px;font-size:16px;color:var(--body)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(420px,100%),1fr));grid-auto-rows:4px;gap:0 10px;align-items:start}
.card{min-width:0;overflow-wrap:anywhere;position:relative;background:var(--bg);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin-bottom:10px;scroll-margin-top:16px}
.card.wide{grid-column:1/-1}.grid:not(.all) .card.st-memo,.grid:not(.all) .card.st-old{display:none}.card.st-old{opacity:.6}.card.st-memo{border-style:dashed}.chip .st{color:var(--acc);letter-spacing:0}.anch{position:absolute;top:-70px}.chip{font-size:11px;letter-spacing:.12em;color:var(--sub)}.card h3{font-size:16px;margin:1px 0 6px}
.card p.lead{margin:0 0 6px;font-size:14px;color:var(--body);font-weight:600}.card ul.show{margin:4px 0 2px}.card a{word-break:break-all}
.zfig{position:relative}.zbar{display:flex;justify-content:flex-end;gap:2px;align-items:center;font-size:11px;margin:0 0 2px;opacity:.75}.zbar:hover,.zbar:focus-within{opacity:1}.zbar button{font:inherit;font-size:12px;min-width:28px;min-height:26px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:var(--ink);cursor:pointer}.zbar button:hover{background:var(--soft)}.zbar .zv{min-width:34px;text-align:center;color:var(--sub)}
.zfig figure{touch-action:pan-x pan-y;overscroll-behavior:contain}
.card ul{margin:2px 0;padding-left:1.2em}.card li{margin:1px 0}.card p{margin:4px 0}
.card b{font-weight:700;color:var(--ink)}
.card:not(.open) .why,.card:not(.open) figcaption .cap,.card:not(.open) figure.img figcaption,.card:not(.open) figure.chart figcaption{display:none}.card .more{all:unset;cursor:pointer;display:inline-block;margin:6px 0 0;font-size:11px;letter-spacing:.12em;color:var(--sub);border:1px solid var(--line);border-radius:999px;padding:2px 10px}.card .more::before{content:'▸ '}.card.open .more::before{content:'▾ '}.card .more:hover{color:var(--ink);border-color:var(--sub)}.card .why{margin-top:4px}.card:not(.open):has(.more){padding-bottom:10px}
.ov .cols{display:grid;grid-template-columns:repeat(3,1fr);gap:0}.ov .cols>div{padding:0 16px}.ov .cols>div:first-child{padding-left:0}.ov .cols>div+div{border-left:1px solid var(--line)}
.ov h3{font-size:12px;color:var(--acc);margin:0 0 4px;letter-spacing:.2em}.ov li{font-size:15px}
figure{margin:4px 0 6px;border:1px solid var(--line);border-radius:10px;padding:6px;background:#fff;overflow:auto;max-height:520px}
figure svg{display:block;max-width:100%;height:auto;margin:0 auto}
.imgs{display:grid;gap:8px;margin:4px 0 6px}.imgs.two{grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}figure.img{max-height:none;padding:4px}figure.img img{display:block;width:100%;height:auto;border-radius:6px}figure.img figcaption{font-size:13px;margin-top:4px}figure.img a{position:relative;display:block}.imk{position:absolute;transform:translate(-50%,-50%);color:var(--acc);font-size:22px;font-weight:700;text-shadow:0 0 3px #fff,0 0 3px #fff}figure.chart{max-height:none}
figcaption{font-size:12px;color:var(--sub);display:flex;justify-content:space-between;gap:8px;margin-top:2px}figcaption .open{color:var(--acc);text-decoration:none;white-space:nowrap}
.path{font-size:13px;margin:6px 0 2px}.cmeta{position:absolute;right:34px;top:12px;display:flex;align-items:center;gap:8px;font-size:11px;letter-spacing:.12em;color:var(--sub)}.cmeta .upd.new{color:var(--acc);font-weight:600}.cmeta .lk{position:relative}.cmeta summary{list-style:none;cursor:pointer;font-size:13px;line-height:1}.cmeta summary::-webkit-details-marker{display:none}.cmeta .pop{position:absolute;right:0;top:20px;z-index:20;min-width:220px;max-width:min(420px,80vw);background:var(--bg);border:1px solid var(--line);border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.12);padding:8px 10px;display:flex;flex-direction:column;gap:4px;letter-spacing:0;font-size:12px}.card code{background:var(--soft);padding:1px 6px;border-radius:4px;font-size:.9em}
.term{position:relative;border-bottom:1px dotted var(--sub);cursor:help}.term:hover::after,.term:focus::after{content:attr(data-tip);position:absolute;left:0;top:calc(100% + 4px);z-index:20;width:max-content;max-width:min(280px,70vw);white-space:normal;font:400 12.5px/1.5 system-ui,sans-serif;color:var(--ink);background:var(--bg,#fff);border:1px solid var(--line);border-radius:6px;padding:6px 8px;box-shadow:0 2px 8px #0002}.term:focus{outline:none}
figure.tb,figure.code{max-height:none;padding:4px;overflow-x:auto}table.tb{border-collapse:collapse;width:100%;font-size:13.5px}table.tb th{text-align:left;font-weight:600;border-top:1.5px solid var(--ink);border-bottom:1px solid var(--ink);padding:4px 8px;white-space:nowrap}table.tb td{overflow-wrap:normal;border-bottom:1px solid var(--line);padding:4px 8px;vertical-align:top}table.tb tr:last-child td{border-bottom:1.5px solid var(--ink)}table.tb tr.hl td{background:var(--accbg)}
.cpath{font-size:12px;color:var(--sub);margin:0 0 4px}.cb{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:10px;border-top:1px solid var(--line);padding:4px 0}.cb pre{margin:0;font:11.5px/1.45 ui-monospace,monospace;overflow-x:auto;white-space:pre}.cb .ln{display:block}.cb .ln i{display:inline-block;width:3.2em;color:var(--sub);font-style:normal;user-select:none}.cb .ln.cut{color:var(--sub)}.cb.gap pre{opacity:.45}.cb:not(.gap){border-left:3px solid var(--acc);padding-left:6px}.cn b{display:block;font-size:14px}.cn .cl{font-size:11px;color:var(--sub)}.cn p{margin:4px 0 0;font-size:13px}@media (max-width:640px){.cb{grid-template-columns:1fr}}
table.ls{border-collapse:collapse;width:100%;font-size:12.5px}table.ls td{border-top:1px solid var(--line);padding:3px 6px;vertical-align:top}table.ls td:first-child{white-space:nowrap;width:1%}.mut{color:var(--sub)}
.ee{cursor:text}.ee:hover{background:var(--soft);border-radius:4px}.ee.editing{outline:2px solid var(--mint);background:#fff;border-radius:4px}.ee.edited::after,.ee[data-human]::after{content:' ✎';color:var(--acc);font-size:11px}.ee.edited{background:var(--accbg);border-radius:4px}
.grip{all:unset;cursor:grab;color:var(--sub);font-size:13px;letter-spacing:-2px;margin-right:8px;padding:0 2px;user-select:none}.grip:hover{color:var(--acc)}
.card.dragging{opacity:.45;outline:2px dashed var(--acc)}
.animbar{display:flex;align-items:center;gap:10px;margin:-2px 0 6px}.animbar .play{font:inherit;font-size:13px;padding:5px 14px;border-radius:999px;border:1px solid var(--hero);background:#fff;color:var(--hero);cursor:pointer}.animbar .play:hover,.animbar .play.on{background:var(--hero);color:#fff}.animbar .saying{flex:1;min-height:1.5em;font-size:14px;color:var(--ink)}
figure.anim-on g[data-kind="node"],figure.anim-on g[data-kind="edge"]{opacity:.22;transition:opacity .35s}figure.anim-on g[data-kind="node"].lit{opacity:1}figure.anim-on g[data-kind="node"].lit rect{stroke:#c0392b!important;stroke-width:3px!important;fill:#fdf3f2!important}figure.anim-on g[data-kind="edge"].lit{opacity:1}
.card.mine{border-style:dashed;border-color:#b9c2bd}.card.mine .ed{outline:none;min-height:1.6em}.card.mine h3.ed:empty::before{content:'題（クリックして書く）';color:var(--sub);font-weight:400}.card.mine p.ed:empty::before{content:'メモ（クリックして書く）';color:var(--sub)}.card.mine .del{all:unset;position:absolute;right:34px;top:8px;cursor:pointer;color:var(--sub)}
#deckbox{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:30;background:var(--bg);border:1px solid var(--line);border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.18);padding:18px 20px;width:min(360px,calc(100vw - 32px));display:flex;flex-direction:column;gap:8px;font-size:14px}#deckbox[hidden]{display:none}#deckbox textarea{min-height:60px;font:inherit;border:1px solid var(--line);border-radius:8px;padding:6px 8px}#deckbox .row{display:flex;gap:8px;justify-content:flex-end}#deckbox .row button{all:unset;cursor:pointer;padding:6px 14px;border-radius:999px;border:1px solid var(--line)}#deckbox .row [data-a=send]{background:var(--hero);color:#fff;border-color:var(--hero)}#deckbox .msg{font-size:12px;color:var(--sub)}.addhint{grid-column:1/-1;font-size:12px;color:var(--sub);text-align:center;padding:6px 0 14px}.side .add{all:unset;cursor:pointer;font-size:12px;letter-spacing:.12em;color:#c9d4cd;border:1px solid #3a4a42;border-radius:999px;padding:6px 14px;text-align:center}.side .add:hover{color:#fff;border-color:var(--mint)}
.rate label{margin-right:12px}.rate select,.rate textarea{font:inherit;font-size:14px;background:var(--soft);color:var(--ink);border:1px solid var(--line);border-radius:8px}.rate textarea{width:100%;min-height:56px;margin-top:6px}
.rate .quiz{margin:2px 0 10px}.rate fieldset{border:0;padding:0;margin:6px 0}.rate legend{font-size:14px;padding:0;margin-bottom:2px}.rate fieldset label{display:block;margin:1px 0}.rate #rcard{display:block;margin-top:6px;max-width:100%}.rate #rcard[hidden]{display:none}
.rate button{margin-top:8px;font:inherit;padding:7px 18px;border-radius:999px;border:0;background:var(--hero);color:#fff;cursor:pointer}.rate .msg{color:var(--sub);font-size:13px;margin-top:6px}
details.report .tbl{overflow-x:auto}details.report table{border-collapse:collapse;font-size:13px}details.report th,details.report td{border:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}details.report summary{cursor:pointer;font-weight:700}
@media (max-width:899px){.shell{display:block}.side{position:sticky;height:auto;padding:0 12px;flex-direction:row;align-items:center;gap:12px;z-index:5;overflow-x:auto;scrollbar-width:none}.side::-webkit-scrollbar{display:none}.side .label,.side .stamp,.brand small{display:none}.side a.back{flex:none;font-size:0;margin:0}.side a.back::before{content:"←";font-size:16px}.brand{font-size:12px;letter-spacing:.24em;flex:none}.toc{flex-direction:row;gap:0}.toc a{padding:12px 8px;border-left:0;border-bottom:2px solid transparent;font-size:11px;letter-spacing:.14em;white-space:nowrap}.toc a:hover,.toc a.on{border-bottom-color:var(--mint)}.toc a small{display:none}.side .add{flex:none;padding:4px 10px;font-size:11px;letter-spacing:.06em}.grid{grid-template-columns:minmax(0,1fr)}.pane{padding:16px}.ov .cols{grid-template-columns:1fr}.ov .cols>div{padding:0!important;border:0!important}}
${MATH_CSS}
${EDIT_CSS}
.settabs{display:flex;gap:16px;font-size:13px;margin:0 0 10px;flex-wrap:wrap}.settabs a{color:var(--muted);text-decoration:none}.settabs b{border-bottom:1px solid currentColor}.settabs a.off{opacity:.45;border-bottom:1px dashed currentColor}
${tzShell('shell.css')}
</style></head><body><div class="shell">
<aside class="side">${TZ_UI ? '<button class="tz-fold-btn" type="button" aria-label="メニューを畳む・開く" title="メニューを畳む・開く"><i class="tz-ic" data-ic="pane"></i></button>' : ''}${d.back ? `<a class="back" href="${esc(d.back)}">← ${esc(d.backLabel)}</a>` : ''}<a class="brand" href="#top">TAZUNA<small>REPORTS</small></a>
<div><div class="label">CONTENTS</div><nav class="toc" aria-label="目次">${SECTIONS.map((s) => `<a href="#${s.id}" data-sec="${s.id}" title="${s.label}"><i class="tz-ic" data-ic="${s.id}"></i><span class="tz-t">${s.en}<small>${s.no} ${s.label}</small></span></a>`).join('')}<a href="#rate" data-sec="rate" title="分かりましたか"><i class="tz-ic" data-ic="rate"></i><span class="tz-t">RATING<small>分かりましたか</small></span></a></nav></div>
<button class="add" type="button" id="openall">すべて開く</button>${d.hidden ? `<button class="add" type="button" id="showstate" data-n="${d.hidden}">メモ・古い ${d.hidden} 枚を出す</button>` : ''}<button class="add" type="button" id="addcard">＋ カードを足す</button><button class="add" type="button" id="todeck">資料にする</button>${d.deck ? `<a class="add" href="${esc(d.deck)}">資料を見る</a>` : ''}${d.tree ? `<a class="add" href="${esc(d.tree)}" target="_blank" rel="noopener">構成ツリー</a>` : ''}${d.paper ? `<a class="add" href="${esc(d.paper)}" download>Word を取る</a>` : ''}<div class="stamp">${esc(d.id)}</div></aside>
<div class="pane">${d.settabs || ''}<header class="top" id="top"><h1>${esc(d.title)}</h1>${d.lead ? `<p class="lead">${inl(d.lead)}</p>` : ''}</header>
<main class="grid">
${body}
<div class="addhint">文はダブルクリック（スマホは長押し）で直せます（直した所は ✎）。右上の 💬 付箋でカードやページ全体に指摘を付け、「直し」から AI に送ります。空いた所をダブルクリックすると、そこにメモのカードを足せます</div>
<article class="card wide rate" id="rate" data-sec="rate"><h3>分かりましたか？</h3>
<label><input type="radio" name="r" value="good" checked> 分かった</label><label><input type="radio" name="r" value="unclear"> 分かりにくい</label>
<select id="rcard" hidden><option value="">（分かりにくかったカードを 1 つ選ぶ）</option></select>
${d.quiz || ''}<textarea id="rnote" placeholder="ひとこと（任意）"></textarea><button id="send" type="button">送る</button><div class="msg" id="msg"></div></article>
${reportHtml ? `<details class="report card wide"><summary>詳しく（レポート）</summary>${reportHtml}</details>` : ''}
</main></div></div>
<div id="deckbox" hidden><b>このレポートから資料を起こす</b><label><input type="checkbox" value="構成ツリー・ストーリーボード" checked disabled> 構成ツリー・ストーリーボード</label><label><input type="checkbox" value="社内プレゼン PPTX" checked> 社内プレゼン PPTX</label><label><input type="checkbox" value="コンサル風 PPTX"> コンサル風 PPTX</label><label><input type="checkbox" value="論文調 Word"> 論文調 Word</label><textarea placeholder="聞き手・持ち時間・伝えたいこと（任意）"></textarea><div class="row"><button type="button" data-a="send">AI に頼む</button><button type="button" data-a="cancel">やめる</button></div><div class="msg"></div></div>
<script id="report-meta" type="application/json">${JSON.stringify({ id: d.id, title: d.title, rev: d.rev }).replace(/</g, '\\u003c')}</script>
<script>
${CLIENT}
</script>${TZ_UI ? `<script>\n${tzShell('shell.js')}\n</script>` : ''}${memoTag(d.tool)}
</body></html>
`;
}
