// 説明ページの文の作法の検査（tazuna-docs/RESEARCH.md §10。資料の検査 W_* と同じ規則。2026-12-05 P4 の指摘:
//   deck の無いプロジェクトでは作法が効かなかった）。警告だけ（不合格にはしない）。依存なし（言い換え表は tazuna-wording があれば読む）
import { MATH_SPAN_RE } from './math.mjs';

export const PAREN_RE = /[（(][^）)]*[）)]/;                       // 題の括弧の注釈
export const OTHER_MARKS_RE = /[①-⑳]|[（(]\d{1,2}[）)]/;          // ❶ の印と別の番号の系統
// 題は単独で分かる主張の 1 文（2026-12-08 計画シート explain_overview_20261208）:
//   誰が・何で ＋ 何を ＋ どうなった（数・状態）＋ 結び。30 字目安・40 字まで。Q7・できた所 などの頭は tag へ
//   結びは普通の文（〜が増えた／〜になる）。「〜と判明」は使わない（2026-12-25 人の指示）
export const TITLE_MAX = 40;
export const TITLE_HEAD_RE = /^[^\s:：]{1,8}[:：]/;
export const TITLE_END_RE = /([うくぐすずつぬぶむゆるたいだ]|確認|一致|合格|成功|決定|完了|済み|必要|不要|可能|同じ|OK|NG)$/;
export function titleClaimHit(title) {
  const t = plainTitle(title);
  if (!t) return null;
  if (TITLE_HEAD_RE.test(t)) return `頭の「${TITLE_HEAD_RE.exec(t)[0]}」は tag へ（左上の小さな字に出る）`;
  if ([...t].length > TITLE_MAX) return `${[...t].length} 字（${TITLE_MAX} 字まで。30 字目安）`;
  if (/と?判明$/.test(t)) return '「〜と判明」は使わない（普通の文で終える。例: 〜が増えた／〜になる／〜できた）';
  if (!TITLE_END_RE.test(t) || /\d\s*つ$/.test(t)) return '結びが無い（普通の文で終える。例: 〜が増えた／〜になる／〜できた／〜で止まる／〜に決めた）';
  return null;
}
const plainTitle = (s) => String(s ?? '').replace(/\*\*/g, '').replace(/[\s。、.]+$/, '').trim();
export const CAPTION_MAX_LINES = 2; export const CAPTION_LINE_CHARS = 45;
const SUB_TOKEN_RE = /(?<![\w/.])[A-Za-zͰ-Ͽ]{1,6}_[\w{Ͱ-Ͽ][\w{}Ͱ-Ͽ]*/g;
const POW_RE = /[A-Za-z0-9)\]]\^[A-Za-z0-9{(-]/;
// 添え字・べき乗を地の文で書いた疑いの語（無ければ null）。snake_case の名前（全部小文字で、_ で切った各部が 2 字以上: cad_kit）・`…`・$…$ は外す
export function mathInlineHit(text) {
  const t = String(text || '').replace(/`[^`]*`/g, '').replace(MATH_SPAN_RE, '');
  for (const m of t.matchAll(SUB_TOKEN_RE)) {
    const tok = m[0];
    if (tok === tok.toLowerCase() && tok.split('_').every((x) => x.length >= 2)) continue;
    return tok;
  }
  const p = POW_RE.exec(t); return p ? p[0] : null;
}
const chars = (s) => [...String(s)].reduce((n, c) => n + (c.charCodeAt(0) > 0xff ? 1 : 0.5), 0);
export const captionLines = (cap) => String(cap || '').split('\n').filter((x) => x.trim()).reduce((n, x) => n + Math.max(1, Math.ceil(chars(x) / CAPTION_LINE_CHARS)), 0);

let wordingTable = null;
try { const w = await import('../../tazuna-wording/bin/wording.mjs'); wordingTable = w.loadTable(); } catch { /* tazuna-wording が無い環境 */ }

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const plain = (s) => String(s ?? '').replace(/\*\*/g, '');
// cards: [{ at: '③-1 研究内容 2 枚目', card }]。返すのは「[W_…] 場所: 中身」の行
export function craftWarnings(cards, { table = wordingTable } = {}) {
  const out = []; const w = (code, at, msg) => out.push(`[${code}] ${at}: ${msg}`);
  for (const { at, card: c } of cards) {
    if (!c) continue;
    const title = plain(c.title || '');
    if (PAREN_RE.test(title)) w('W_TITLE_PAREN', at, `題に括弧の注釈がある（${PAREN_RE.exec(title)[0]}）。題は主題だけ、日付・版は本文か表へ`);
    if (c.title) { const hit = titleClaimHit(c.title); if (hit) w('W_TITLE_CLAIM', at, `題を主張の 1 文に（誰が・何で ＋ 何を ＋ どうなった ＋ 結び）: ${hit}`); }
    const pts = [...arr(c.show), ...arr(c.points)];
    if (pts.some((p) => !plain(p).trim())) w('W_EMPTY_BULLET', at, '空の行がある（消す）');
    const caps = [c.figure?.caption, c.chart?.caption, ...arr(c.images).map((im) => im?.caption)].filter(Boolean);
    const unlink = (t) => String(t ?? '').replace(/\]\([^)\s]*\)/g, ']'); // リンクの URL は式の疑いから外す
    const texts = [title, plain(c.lead || ''), ...pts.map(plain), plain(c.text || ''), ...caps.map(plain)].map(unlink);
    for (const t of texts) { const hit = mathInlineHit(t); if (hit) { w('W_MATH_INLINE', at, `添え字・べき乗を地の文で書いているようです（${hit}…）。式は $…$ で書く（例 $L_{bulb}$・$D/L$）`); break; } }
    for (const cap of caps) { const n = captionLines(plain(cap)); if (n > CAPTION_MAX_LINES) { w('W_CAPTION_LONG', at, `図の下の注が約 ${n} 行（2 行以内。図に書けることは図へ）`); break; } }
    const marked = [...arr(c.chart?.marks), ...arr(c.images).flatMap((im) => arr(im?.marks))].length > 0;
    const said = texts.join(' ');
    if (marked && OTHER_MARKS_RE.test(said)) w('W_MARK_MIX', at, `❶ の印と別の番号（${OTHER_MARKS_RE.exec(said)[0]}）が 1 枚に混ざっている（番号の系統は 1 つ。要素は名前で呼ぶ）`);
    if (table) for (const r of table.replace || []) if (r.from && said.includes(r.from) && !said.includes(r.to)) w('W_WORDING', at, `「${r.from}」→「${r.to}」${r.note ? `（${r.note}）` : ''}（言い換え表）`);
  }
  return out;
}
