#!/usr/bin/env node
// tazuna-explain — 説明の台本（explain.json）を検査し、読み上げと図の光る枠が同期する説明ページ（HTML 1 枚）を組む。
//
//   node explain.mjs init    <台本のフォルダ> [--id <名前>] [--title <題>] [--goal <目的>]   … 案件を始めるときの台本（各節にメモのカード 1 枚・付録の置き場）
//   node explain.mjs name-cards <台本.json…>   … 今ある台本の名前の無いカードに名前（base-01・find-01・out-01 …）を付ける（移行用）
//   node explain.mjs check   <台本.json> [--root <リポジトリ>]
//   node explain.mjs build   <台本.json> --out <フォルダ> [--root <リポジトリ>] [--tool <図ツールの URL>] [--back-link <上の頁の URL> --back-label <名前>] [--terms <用語集.json>] [--log <記録.json> --thread <名前> --url <配信先の URL>]
//   node explain.mjs deck    <台本.json> --out <資料のフォルダ> [--root <リポジトリ>] [--chapter report|paper] [--force]   … レポートから deck.json（tazuna-docs の正本）を起こす
//   node explain.mjs collect --log <記録.json> --git-ref <ref> --prefix <返事のフォルダ> [--repo <リポジトリ>]
//   node explain.mjs stats   --log <記録.json> [--json]
//
// 依存なし（node だけ）。図は図ツール（diagram engine の interactive/index.html）を iframe で開き、
// 同じオリジンなら window.diagramEditor に台本の歩をツアーとして入れて光らせる。届かないときは文だけで進む。
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, resolve, join, basename, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkReport, buildReport, applyEdits, parseEdits, scriptSkeleton } from './report.mjs';
import { craftWarnings } from './craft.mjs';
import { writeDeck } from './deck.mjs';

// ---- 5 段（抽象 → 具体）。順番の検査とページの段の表示で使う ----
export const STAGES = [
  { id: 'plan', label: '今どこ', long: '全体計画の中の今の工程' },
  { id: 'map', label: '地図の位置', long: 'いつもの地図の中の位置' },
  { id: 'abstract', label: '中身', long: '中身（抽象の図）' },
  { id: 'concrete', label: '具体', long: '具体（実物のフォルダ・ファイル・行）' },
  { id: 'summary', label: 'まとめ', long: '地図に戻って、変わったことを 1 文で' },
];
const RANK = Object.fromEntries(STAGES.map((s, i) => [s.id, i]));
export const LIMITS = { steps: 12, say: 80, switches: 4 };

const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const spoken = (st) => String(st.say || st.text || '');

// 地図のファイルを読み、図の id と箱の id を集める（project 形・図 1 枚の形のどちらも読む）
export function mapIndex(obj) {
  const diagrams = Array.isArray(obj?.diagrams) ? obj.diagrams : obj?.meta ? [obj] : [];
  const views = new Set(diagrams.map((d) => d?.meta?.id).filter(Boolean));
  const nodes = new Set();
  for (const n of obj?.graph?.nodes || []) if (n?.id) nodes.add(String(n.id));
  for (const d of diagrams) for (const n of d?.nodes || []) if (n?.id) { nodes.add(String(n.id)); if (n.entityId) nodes.add(String(n.entityId)); }
  return { views, nodes, entry: obj?.project?.entry || diagrams[0]?.meta?.id || null };
}

// 全体計画（plan.stages）を工程線の図にする。今の工程は state: now、前は done、後は todo
export function planDiagram(plan) {
  const stages = (plan?.stages || []).map(String);
  const now = Number.isInteger(plan?.now) ? plan.now : 0;
  const nodes = stages.map((s, i) => ({ id: `s${i + 1}`, type: 'block', label: s, ...(plan?.notes?.[i] ? { sublabel: String(plan.notes[i]) } : {}), props: { state: i < now ? 'done' : i === now ? 'now' : 'todo' } }));
  const edges = nodes.slice(1).map((n, i) => ({ id: `p${i + 1}`, from: nodes[i].id, to: n.id }));
  return { meta: { id: 'plan', title: String(plan?.title || '全体計画'), projection: 'flat', theme: 'mono-light', grid: 10 }, layout: { algorithm: 'process', columns: Math.min(Math.max(stages.length, 1), 5) }, layers: [{ id: 'base', label: 'base', z: 0 }], nodes, edges };
}

// ---- 検査 ----
export function check(script, { base = '.', root = '.' } = {}) {
  const errors = []; const warnings = [];
  const steps = Array.isArray(script?.steps) ? script.steps : [];
  if (!script?.id || !/^[\w.-]+$/.test(String(script.id))) errors.push('id は英数字・_・-・. で書く（記録と返事のフォルダ名になる）');
  if (!script?.title) errors.push('title（題）が無い');
  if (!steps.length) errors.push('steps が空');
  if (steps.length > LIMITS.steps) errors.push(`歩は ${LIMITS.steps} まで（いま ${steps.length}）。数分で聞ける長さにする`);
  // 地図
  const maps = {};
  if (script?.plan) maps.plan = mapIndex(planDiagram(script.plan));
  for (const [k, m] of Object.entries(script?.maps || {})) {
    const f = m?.file ? resolve(base, String(m.file)) : null;
    if (!f || !existsSync(f)) { errors.push(`地図 ${k}: file が見つからない（${m?.file || '未指定'}）`); continue; }
    try { maps[k] = mapIndex(readJson(f)); } catch (e) { errors.push(`地図 ${k}: JSON が読めない（${e.message}）`); }
  }
  steps.forEach((st, i) => {
    const at = `歩 ${i + 1}`;
    if (!(st?.stage in RANK)) { errors.push(`${at}: stage は ${STAGES.map((s) => s.id).join(' / ')} のどれか`); return; }
    if (!st.text) errors.push(`${at}: text（画面の文）が無い`);
    if (spoken(st).length > LIMITS.say) errors.push(`${at}: 読み上げの文は ${LIMITS.say} 字まで（いま ${spoken(st).length}）。長いなら歩を分ける`);
    const mp = maps[st.map];
    if (!st.map || !mp) errors.push(`${at}: map「${st.map || ''}」が地図に無い（plan か maps のキー）`);
    else {
      if (st.view && !mp.views.has(String(st.view))) errors.push(`${at}: view「${st.view}」が地図 ${st.map} に無い`);
      if (st.focus && !mp.nodes.has(String(st.focus))) errors.push(`${at}: focus「${st.focus}」が地図 ${st.map} に無い（光らせる箱は地図に在るものだけ）`);
      if (!st.focus) warnings.push(`${at}: focus が無い（図だけを見せる）`);
    }
    if (st.stage === 'concrete') {
      if (!st.path) errors.push(`${at}: 具体の歩には path（実物のフォルダ・ファイル。行は file:行）が要る`);
      else { const p = String(st.path).replace(/:\d+(-\d+)?$/, ''); if (!existsSync(resolve(root, p))) errors.push(`${at}: path「${st.path}」がリポジトリに無い`); }
    }
    if (st.stage === 'abstract' && steps[i + 1]?.stage !== 'concrete' && !(st.pair && steps.slice(i + 1).some((x) => x?.stage === 'concrete' && x.pair === st.pair))) errors.push(`${at}: 抽象の歩には具体の歩を対で置く（すぐ後に置くか、pair を同じにした具体の歩を後に置く）`);
    if (i > 0) {
      const a = RANK[steps[i - 1]?.stage]; const b = RANK[st.stage];
      const back = steps[i - 1]?.stage === 'concrete' && st.stage === 'abstract';
      if (a !== undefined && b < a && !back) errors.push(`${at}: 順番が戻っている（${steps[i - 1].stage} → ${st.stage}）。抽象 → 具体の順にする（具体 → 次の抽象だけは可）`);
    }
  });
  if (steps.length && steps[0]?.stage !== 'plan') errors.push('最初の歩は stage: plan（全体計画の中の今どこ）');
  if (steps.length && steps[0]?.stage === 'plan' && !script?.plan) errors.push('plan（全体計画: title・stages・now）が無い');
  if (steps.length && steps[steps.length - 1]?.stage !== 'summary') errors.push('最後の歩は stage: summary（地図に戻ってまとめ）');
  if (!steps.some((s) => s?.stage === 'concrete')) errors.push('具体の歩が 1 つも無い（抽象だけの説明にしない）');
  // 図の切り替えは少なく: 地図が変わるたびに人は位置を見失う（2026-11-22 ユーザー「プロセスと構造図が毎回切り替わるとついていけない」）
  const switches = steps.filter((s, i) => i > 0 && s?.map !== steps[i - 1]?.map).length;
  if (switches > LIMITS.switches) errors.push(`地図の切り替えが ${switches} 回（${LIMITS.switches} 回まで）。同じ地図の歩をまとめる（抽象をまとめて話し、具体をまとめて見せる。pair で対にする）`);
  warnings.push(...craftWarnings(steps.map((st, i) => ({ at: `歩 ${i + 1}`, card: { text: st?.text || '' } })))); // 文の作法（RESEARCH.md §10）
  return { errors, warnings };
}

// ---- 組み立て ----
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// md → HTML（付録・レポート）。見出し・段落・表・引用・入れ子の箇条書き・番号つき・コードの囲み（```）・リンク・画像・太字を読む。生の HTML は字として出す
// link(href) でリンク先を書き換えられる（付録どうしの .md → .html）
export function mdLite(text, link = (h) => h) {
  const safe = (h) => (/^\s*(javascript|data|vbscript):/i.test(h) ? '#' : h);
  const un = (t) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const HREF = '((?:[^()\\s]|\\([^()\\s]*\\))+)(?:\\s+&quot;.*?&quot;)?'; // URL の中の (…) は 1 段まで
  const IMG = new RegExp(`!\\[([^\\]]*)\\]\\(${HREF}\\)`, 'g'); const LINK = new RegExp(`\\[([^\\[\\]]+)\\]\\(${HREF}\\)`, 'g');
  const inl = (t) => {
    const keep = []; const hold = (h) => `\u0000${keep.push(h) - 1}\u0000`;
    const a = (href, label) => { const h = safe(link(un(href))); return `${hold(`<a href="${esc(h)}"${/^https?:/i.test(h) ? ' target="_blank" rel="noopener"' : ''}>`)}${label}${hold('</a>')}`; };
    const x = esc(String(t).replace(/`([^`]+)`/g, (m, c) => hold(`<code>${esc(c)}</code>`)))
      .replace(IMG, (m, alt, src) => hold(`<img src="${esc(safe(link(un(src))))}" alt="${alt}" loading="lazy">`))
      .replace(LINK, (m, label, href) => a(href, label))
      .replace(/(^|[\s（(、。])(https?:\/\/[^\s<>（）、。\u0000]+)/g, (m, pre, u) => { const end = /(?:[.,;:)]|&gt;|&quot;)+$/.exec(u)?.[0] || ''; const url = u.slice(0, u.length - end.length); return `${pre}${a(url, url)}${end}`; })
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    return x.replace(/\u0000(\d+)\u0000/g, (m, i) => keep[Number(i)]);
  };
  const cells = (r) => r.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((x) => x.trim().replace(/\\\|/g, '|'));
  const LI = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/; const FENCE = /^\s*(```+|~~~+)\s*(\S*)/;
  const L = String(text).replace(/\r\n?/g, '\n').split('\n'); const out = []; let i = 0;
  const width = (t) => t.replace(/\t/g, '    ').length;
  // 箇条書き 1 段。字下げが深い行は中の段、字下げだけの行は前の項目の続き
  const listAt = (ind) => {
    const first = LI.exec(L[i]); const ord = /\d/.test(first[2]); const items = []; const start = ord ? parseInt(first[2], 10) : 1;
    while (i < L.length) {
      const m = LI.exec(L[i]);
      if (m) {
        const w = width(m[1]);
        if (w < ind) break;
        if (w >= ind + 2 && items.length) { items[items.length - 1] += listAt(w); continue; }
        if (/\d/.test(m[2]) !== ord) break;
        items.push(inl(m[3].replace(/^\[([ xX])\]\s+/, (q, c) => (c === ' ' ? '☐ ' : '☑ ')))); i++; continue;
      }
      if (L[i].trim() && /^\s{2,}/.test(L[i]) && !FENCE.test(L[i]) && items.length) { items[items.length - 1] += ` ${inl(L[i].trim())}`; i++; continue; }
      // 空行をはさんでも、次が同じ段の項目なら 1 つの箇条書き（番号が 1 に戻らない）
      if (!L[i].trim()) { let j = i; while (j < L.length && !L[j].trim()) j++; const n = j < L.length && LI.exec(L[j]); if (n && width(n[1]) >= ind && (width(n[1]) >= ind + 2 || /\d/.test(n[2]) === ord)) { i = j; continue; } }
      break;
    }
    const tag = ord ? 'ol' : 'ul';
    return `<${tag}${start > 1 ? ` start="${start}"` : ''}>${items.map((x) => `<li>${x}</li>`).join('')}</${tag}>`;
  };
  while (i < L.length) {
    const l = L[i];
    if (!l.trim()) { i++; continue; }
    const f = FENCE.exec(l);
    if (f) { const buf = []; i++; while (i < L.length && !L[i].trim().startsWith(f[1])) buf.push(L[i++]); i++; out.push(`<pre><code${f[2] ? ` data-lang="${esc(f[2])}"` : ''}>${esc(buf.join('\n'))}</code></pre>`); continue; }
    if (/^\s*<!--/.test(l)) { let j = i; while (j < L.length && !L[j].includes('-->')) j++; if (j < L.length && /-->\s*$/.test(L[j])) { i = j + 1; continue; } } // 書き手向けの注（コメント）は出さない
    const h = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (h) { const n = Math.min(h[1].length + 2, 5); out.push(`<h${n}>${inl(h[2])}</h${n}>`); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\s*\|/.test(l)) {
      const rows = []; while (i < L.length && /^\s*\|/.test(L[i])) rows.push(L[i++]);
      const [hd, ...b] = rows.filter((r) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r)); if (hd == null) continue;
      out.push(`<div class="tbl"><table><thead><tr>${cells(hd).map((x) => `<th>${inl(x)}</th>`).join('')}</tr></thead><tbody>${b.map((r) => `<tr>${cells(r).map((x) => `<td>${inl(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); continue;
    }
    if (/^\s*>/.test(l)) { const buf = []; while (i < L.length && /^\s*>/.test(L[i])) buf.push(L[i++].replace(/^\s*>\s?/, '')); out.push(`<blockquote>${mdLite(buf.join('\n'), link)}</blockquote>`); continue; }
    const li = LI.exec(l); if (li) { out.push(listAt(width(li[1]))); continue; }
    out.push(`<p>${inl(l.trim())}</p>`); i++;
  }
  return out.join('\n');
}

export function build(script, { base = '.', root = '.', out, tool } = {}) {
  const res = check(script, { base, root });
  if (res.errors.length) return { ...res, built: false };
  mkdirSync(out, { recursive: true });
  const maps = {};
  if (script.plan) { writeFileSync(join(out, 'plan.json'), JSON.stringify(planDiagram(script.plan), null, 1)); maps.plan = { url: 'plan.json' }; }
  for (const [k, m] of Object.entries(script.maps || {})) {
    if (m.url) { maps[k] = { url: String(m.url) }; continue; }
    const name = `map_${k}.json`; copyFileSync(resolve(base, String(m.file)), join(out, name)); maps[k] = { url: name };
  }
  let report = '';
  if (script.report) { const f = resolve(base, String(script.report)); if (existsSync(f)) report = mdLite(readFileSync(f, 'utf8')); else res.warnings.push(`report が見つからない（${script.report}）`); }
  const data = { id: String(script.id), title: String(script.title), lead: String(script.lead || ''), tool: String(tool || script.tool || '../../../tools/diagram_drawer/index.html'), maps, stages: STAGES, steps: script.steps.map((s) => ({ stage: s.stage, map: s.map, view: s.view || null, focus: s.focus || null, title: s.title || '', text: s.text, say: s.say || '', path: s.path || '' })) };
  writeFileSync(join(out, 'index.html'), page(data, report));
  return { ...res, built: true, out };
}

function page(d, reportHtml) {
  const secs = d.steps.map((s, i) => {
    const st = d.stages.find((x) => x.id === s.stage);
    return `<section class="step" data-i="${i}" data-stage="${s.stage}"><div class="chip">${i + 1} · ${esc(st.label)}</div>${s.title ? `<h3>${esc(s.title)}</h3>` : ''}<p class="txt">${esc(s.text)}</p>${s.path ? `<div class="path">📁 <code>${esc(s.path)}</code></div>` : ''}<button class="pen" type="button" title="この段の直したい所">✎</button><textarea class="pennote" placeholder="この段で分かりにくい所・直してほしい所" hidden></textarea></section>`;
  }).join('\n');
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(d.title)}</title>
<style>
:root{--bg:#fbfbfa;--fg:#1f1f1f;--mut:#6b6b6b;--line:#dedcd7;--card:#fff;--acc:#d9822b;--accbg:#fdf1e4}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.7 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif}
header{padding:14px 16px 6px}h1{font-size:20px;margin:0 0 4px}.lead{margin:0;color:var(--fg);font-weight:600}
.stages{display:flex;gap:4px;padding:8px 16px;overflow-x:auto}.stages span{flex:1;min-width:64px;text-align:center;font-size:12px;padding:4px 6px;border-radius:6px;border:1px solid var(--line);color:var(--mut);white-space:nowrap}
.stages span.on{border-color:var(--acc);background:var(--accbg);color:var(--fg);font-weight:700}
.ctl{display:flex;gap:8px;padding:6px 16px;align-items:center;flex-wrap:wrap}.ctl button{font:inherit;font-size:14px;padding:6px 12px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg)}
.ctl button.main{background:var(--acc);border-color:var(--acc);color:#fff}.ctl .pos{color:var(--mut);font-size:13px}
.wrap{display:grid;grid-template-columns:minmax(280px,420px) 1fr;gap:12px;padding:0 16px 16px}
.fig{position:sticky;top:8px;height:calc(100vh - 140px);border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--card)}
.fig iframe{width:100%;height:100%;border:0}.fig .nofig{padding:16px;color:var(--mut)}
.steps{order:-1}.step{position:relative;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:0 0 10px;cursor:pointer}
.step.on{border-color:var(--acc);box-shadow:0 0 0 2px var(--accbg)}.chip{font-size:12px;color:var(--mut)}.step h3{font-size:16px;margin:2px 0}
.step .txt{margin:4px 0}.step .s.say{background:var(--accbg);border-radius:3px}.path{font-size:13px}.path code{background:var(--accbg);padding:1px 6px;border-radius:4px}
.pen{position:absolute;right:8px;top:6px;border:0;background:none;color:var(--mut);font-size:16px;cursor:pointer}.pennote{width:100%;min-height:56px;margin-top:6px;font:inherit;font-size:14px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
.rate{margin:0 16px 16px;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}.rate h2{font-size:16px;margin:0 0 6px}
.rate label{margin-right:12px}.rate select,.rate textarea{font:inherit;font-size:14px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:6px}.rate textarea{width:100%;min-height:56px;margin-top:6px}
.rate button{margin-top:8px;font:inherit;padding:8px 16px;border-radius:8px;border:0;background:var(--acc);color:#fff}.rate .msg{color:var(--mut);font-size:13px;margin-top:6px}
details.report .tbl{overflow-x:auto}details.report table{border-collapse:collapse;font-size:14px}details.report th,details.report td{border:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}details.report{margin:0 16px 24px;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 12px}details.report summary{cursor:pointer;font-weight:700}
@media (max-width:760px){.wrap{grid-template-columns:1fr}.fig{position:sticky;top:0;height:46vh;z-index:2}.steps{order:0}}
</style></head><body>
<header><h1>${esc(d.title)}</h1>${d.lead ? `<p class="lead">${esc(d.lead)}</p>` : ''}</header>
<div class="stages">${d.stages.map((s) => `<span data-stage="${s.id}" title="${esc(s.long)}">${esc(s.label)}</span>`).join('')}</div>
<div class="ctl"><button class="main" id="play" type="button">▶ 読み上げて進む</button><button id="prev" type="button">◀</button><button id="next" type="button">▶</button><span class="pos" id="pos"></span></div>
<div class="wrap"><div class="fig" id="fig"><iframe id="tool" title="図" loading="eager"></iframe></div><div class="steps">${secs}</div></div>
<div class="rate" id="rate"><h2>分かりましたか？</h2>
<label><input type="radio" name="r" value="good" checked> 分かった</label><label><input type="radio" name="r" value="unclear"> 分かりにくい</label>
<select id="rstage"><option value="">（分かりにくかった段）</option>${d.stages.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join('')}</select>
<textarea id="rnote" placeholder="ひとこと（任意）"></textarea><button id="send" type="button">送る</button><div class="msg" id="msg"></div></div>
${reportHtml ? `<details class="report"><summary>詳しく（レポート）</summary>${reportHtml}</details>` : ''}
<script id="explain-data" type="application/json">${JSON.stringify(d).replace(/</g, '\\u003c')}</script>
<script>
(() => {
  const D = JSON.parse(document.getElementById('explain-data').textContent);
  const $ = (s) => document.querySelector(s); const steps = [...document.querySelectorAll('.step')];
  const frame = $('#tool'); const t0 = Date.now(); let cur = -1; let playing = false; let heard = new Set(); let loaded = null; let token = 0; let localIdx = [];
  const abs = (u) => new URL(u, location.href).href;
  // 図ツール: 最初の地図で開く。同じオリジンなら window.diagramEditor に歩をツアーとして入れる
  const first = D.steps[0];
  frame.src = D.tool + '?embed=1&src=' + encodeURIComponent(abs(D.maps[first.map].url));
  const ed = () => { try { return frame.contentWindow && frame.contentWindow.diagramEditor; } catch { return null; } };
  const cache = {};
  const fetchMap = async (k) => (cache[k] ||= fetch(abs(D.maps[k].url)).then((r) => r.json()));
  const wrap = (o) => (o.diagrams ? o : { project: { id: o.meta.id, title: o.meta.title, entry: o.meta.id }, diagrams: [o] });
  async function show(i) {
    const st = D.steps[i]; const e = ed(); if (!e) return;
    // 中央の図だけを見せるのは図ツールの ?embed=1（GRAPH_CONTRACT・2026-11-23）。上部メニュー・左右のペインは出ない。
    // 吹き出しの中の送り・点・数も隠す（送りはこのページが持つ。図ツールの中の数は地図ごとの歩で、ページの数と合わない）
    try { const doc = frame.contentDocument; if (doc && !doc.getElementById('explain-css')) { const c = doc.createElement('style'); c.id = 'explain-css'; c.textContent = '.de-tour-head,.de-tour-dots,.de-tour-nav,.de-tour-count{display:none!important}'; doc.head.appendChild(c); } } catch {}
    try {
      if (loaded !== st.map) {
        const o = JSON.parse(JSON.stringify(wrap(await fetchMap(st.map))));
        o.project.theme = 'light';   // レポートなのでライト（2026-11-23 ユーザー）
        const idx = D.steps.map((s, k) => [s, k]).filter(([s]) => s.map === st.map);
        // 畳んだ木の図（select.expanded）でも光らせる箱が見えるよう、箱の親を開いておく（大きな木のまま見せる・PC 向け）
        const par = {}; for (const n of (o.graph && o.graph.nodes) || []) if (n.parent) par[n.id] = n.parent;
        for (const [s] of idx) {
          const dg = o.diagrams.find((x) => x.meta.id === s.view); if (!dg || !dg.select || !Array.isArray(dg.select.expanded) || !s.focus) continue;
          for (let a = par[s.focus]; a && a !== '.'; a = par[a]) if (!dg.select.expanded.includes(a)) dg.select.expanded.push(a);
        }
        o.project.tours = [{ id: 'explain', name: D.title, steps: idx.map(([s]) => ({ view: s.view || o.project.entry || o.diagrams[0].meta.id, ...(s.focus ? { focus: s.focus } : {}), note: s.path ? '📁 ' + s.path : (s.title || D.stages.find((x) => x.id === s.stage).label) })) }];
        localIdx = idx.map(([, k]) => k);
        if (e.loadProject(o, { autosave: false }) === false) { console.warn('図を読めない', st.map); return; }
        loaded = st.map;
      }
      const local = localIdx.indexOf(i);
      if (local < 0) return;
      e.tourAuto = false; e.startTour('explain', local);
    } catch (err) { console.warn('図を動かせない', err); }
  }
  function mark(i) {
    steps.forEach((s, k) => s.classList.toggle('on', k === i));
    document.querySelectorAll('.stages span').forEach((s) => s.classList.toggle('on', s.dataset.stage === D.steps[i].stage));
    $('#pos').textContent = (i + 1) + ' / ' + D.steps.length;
    steps[i].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  // 読み上げ: 文を「。」で切り、読んでいる文に色を付ける
  const voice = () => { const vs = (speechSynthesis.getVoices() || []).filter((v) => /^ja/i.test(v.lang)); const sc = (v) => (/Natural|Neural|Online/.test(v.name) ? 3 : /Google/.test(v.name) ? 2 : /Enhanced|Premium/.test(v.name) ? 1 : 0); return vs.sort((a, b) => sc(b) - sc(a))[0] || null; };
  function speak(i, done) {
    const p = steps[i].querySelector('.txt'); const said = D.steps[i].say || D.steps[i].text;
    const parts = said.split(/(?<=[。！？!?])/).map((x) => x.trim()).filter(Boolean);
    if (!D.steps[i].say) p.innerHTML = parts.map((x) => '<span class="s">' + x.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</span>').join('');
    const spans = [...p.querySelectorAll('.s')]; const my = token; let k = 0;
    if (!('speechSynthesis' in window)) { setTimeout(() => my === token && done(), 3000); return; }
    const one = () => {
      if (my !== token) return; spans.forEach((s, j) => s.classList.toggle('say', j === k));
      if (k >= parts.length) { spans.forEach((s) => s.classList.remove('say')); heard.add(i); return done(); }
      const u = new SpeechSynthesisUtterance(parts[k]); u.lang = 'ja-JP'; const v = voice(); if (v) u.voice = v; u.rate = 1.05;
      u.onend = () => { k++; setTimeout(one, 150); }; u.onerror = () => { k++; one(); };
      speechSynthesis.speak(u);
    };
    one();
  }
  async function go(i, auto) {
    if (i < 0 || i >= D.steps.length) { stop(); return; }
    cur = i; token++; try { speechSynthesis.cancel(); } catch {}
    mark(i); await show(i);
    if (auto) setTimeout(() => speak(i, () => { if (playing) go(i + 1, true); }), 300);
  }
  function stop() { playing = false; token++; try { speechSynthesis.cancel(); } catch {} $('#play').textContent = '▶ 読み上げて進む'; }
  $('#play').onclick = () => { if (playing) return stop(); playing = true; $('#play').textContent = '⏸ 止める'; try { speechSynthesis.speak(new SpeechSynthesisUtterance('')); } catch {} go(cur < 0 || cur >= D.steps.length - 1 ? 0 : cur, true); };
  $('#prev').onclick = () => { stop(); go(Math.max(0, cur - 1), false); };
  $('#next').onclick = () => { stop(); go(Math.min(D.steps.length - 1, cur + 1), false); };
  steps.forEach((s, k) => s.addEventListener('click', (ev) => { if (ev.target.closest('.pen,.pennote')) return; stop(); go(k, false); }));
  steps.forEach((s) => { s.querySelector('.pen').onclick = () => { const t = s.querySelector('.pennote'); t.hidden = !t.hidden; if (!t.hidden) t.focus(); }; });
  // 図ツールが読めたら最初の歩を光らせる
  frame.addEventListener('load', () => { let n = 0; const w = setInterval(() => { if (ed() && ed().project) { clearInterval(w); if (cur < 0) go(0, false); else show(cur); } else if (++n > 40) { clearInterval(w); if (cur < 0) mark(0), (cur = 0); } }, 250); });
  // 評価と直したい所: 配信側の受け口（window.lifeReply）があれば送る。無ければコピーする
  $('#send').onclick = async () => {
    const r = document.querySelector('input[name=r]:checked').value; const notes = steps.map((s, k) => [k, s.querySelector('.pennote').value.trim()]).filter(([, v]) => v);
    const text = ['---', 'explain: ' + D.id, 'kind: explain', '---', '', '# 説明の評価: ' + D.title, '', 'rating: ' + r, 'stage: ' + ($('#rstage').value || '-'), 'heard: ' + heard.size + '/' + D.steps.length, 'seconds: ' + Math.round((Date.now() - t0) / 1000), '', '## 直したい所', ...(notes.length ? notes.map(([k, v]) => '- [' + (k + 1) + ' ' + D.steps[k].stage + '] ' + v.replace(/\\n/g, ' ')) : ['- なし']), '', '## ひとこと', $('#rnote').value.trim() || 'なし'].join('\\n');
    const msg = $('#msg'); const btn = $('#send'); btn.disabled = true; setTimeout(() => { btn.disabled = false; }, 10000); msg.style.color = ''; let failed = '';
    if (window.lifeReply && window.lifeReply.send) { msg.textContent = '送っています…'; try { await window.lifeReply.send(text, { kind: 'explain', filename: 'explain_' + D.id + '.md', done: '送りました' }); msg.textContent = '送りました。貼り直しは要りません。数分で担当の AI に届きます。'; return; } catch (e) { failed = String((e && e.message) || '通信'); } }
    const head = failed ? '送れませんでした（' + failed + '）。' : '';
    try { await navigator.clipboard.writeText(text); msg.textContent = head + 'コピーしたので、AI との会話に貼ってください。'; } catch { msg.textContent = head + text; }
    if (failed) msg.style.color = '#b42318';
  };
})();
</script>
</body></html>
`;
}

// ---- 記録（説明ごとの検査と、人の評価）----
const loadLog = (f) => (existsSync(f) ? readJson(f) : { packs: [], ratings: [] });
const saveLog = (f, log) => writeFileSync(f, JSON.stringify(log, null, 2) + '\n');
// 同じ id の行は置き換える（ページは 1 枚を上書きで育てる）。ただし「いつ・何回・何を直したか」は残す（2026-12-09 P4 の依頼: 上書きだと更新が見えない）:
//   updated（ISO の日時）・builds（組んだ回数）・note（何を直したか 1 行。build --note）。--thread・--url を省いた回は前の値を残す
export function logPack(log, entry, now = new Date()) {
  const prev = (log.packs || []).find((p) => p.id === entry.id) || {};
  const packs = (log.packs || []).filter((p) => p.id !== entry.id);
  const keep = Object.fromEntries(['thread', 'url', 'note'].filter((k) => !entry[k] && prev[k]).map((k) => [k, prev[k]]));
  const row = { ...entry, ...keep, updated: now.toISOString(), builds: (Number(prev.builds) || (prev.id ? 1 : 0)) + 1 };
  if (!row.note) delete row.note;
  return { ...log, packs: [...packs, row], ratings: log.ratings || [] };
}
export function parseReply(text) {
  const g = (k) => (new RegExp('^' + k + ':\\s*(.+)$', 'm').exec(text) || [])[1]?.trim();
  // 見出しは「## 直したい所」（旧い記録の見出しも読む。語は人の別アプリの名前なので、書かずにコード値で持つ）
  const pens = (/## (?:直したい所|\u8d64\u30da\u30f3)\n([\s\S]*?)(\n## |$)/.exec(text) || [])[1] || '';
  const note = ((/## ひとこと\n([\s\S]*)$/.exec(text) || [])[1] || '').trim();
  // card・quiz・quiz_miss・opened・l3 は 2026-12-13 から（depth_fit Q2）。古い記録には無いので null
  const list = (k) => { const v = g(k); return v == null ? null : v === '-' ? [] : v.split(',').map((x) => x.trim()).filter(Boolean); };
  const qz = /^(\d+)\/(\d+)$/.exec(g('quiz') || '');
  return { note: note === 'なし' ? '' : note, id: g('explain'), rating: g('rating'), stage: g('stage') === '-' ? null : g('stage') || null, card: g('card') === '-' ? null : g('card') || null, quiz: qz ? { ok: Number(qz[1]), of: Number(qz[2]) } : null, quiz_miss: list('quiz_miss')?.map(Number) ?? null, opened: list('opened'), l3: g('l3') == null ? null : Number(g('l3')) || 0, heard: g('heard') || null, seconds: Number(g('seconds')) || null, pens: pens.split('\n').filter((l) => /^- \[/.test(l)).length };
}
// レポートへの直し（並び・直し・AI に直させる・メモ・新しいカード）。ページの「AI に送る」が送る 1 通を読む。
// 題の行は「# レポートへの直し: 題」（旧い記録の題の行も読む）
export function parseEdit(text) {
  const g = (k) => (new RegExp('^' + k + ':\\s*(.+)$', 'm').exec(text) || [])[1]?.trim();
  const sec = (h) => ((new RegExp('## ' + h + '\\n([\\s\\S]*?)(\\n## |$)').exec(text) || [])[1] || '').split('\n').filter((l) => /^- /.test(l)).map((l) => l.slice(2));
  const item = (l) => { const m = /^\[([^\s\]]+)(?: ([^\]]*))?\]\s*(.*)$/.exec(l); return m ? { key: m[1], title: m[2] || '', text: m[3] } : { key: '', title: '', text: l }; };
  const asks = sec('質問').map(item).map((a) => { const m = /^「([\s\S]*?)」\s*(.*)$/.exec(a.text); return { key: a.key, title: a.title, quote: m ? m[1] : '', q: m ? m[2] : a.text }; });
  // 新しいカード: 「- [mine:1 after:premise:1] 題 — メモ」（after は直前にある台本のカード）
  const added = sec('新しいカード').map((l) => { const m = /^\[(\S+) after:(\S+)\]\s*(.*?)(?: — (.*))?$/.exec(l); return m ? { key: m[1], after: m[2] === '-' ? null : m[2], title: m[3], text: m[4] || '' } : { key: '', after: null, title: l, text: '' }; });
  const regen = sec('AI に直させる').map(item).map((m) => ({ key: m.key, title: m.title, text: m.text }));
  const head = (/^#\s*レポートへの(?:直し|\u8d64\u30da\u30f3):\s*(.*)$/m.exec(text) || [])[1]?.trim() || '';
  return { id: g('explain'), kind: g('kind'), head, regen, order: sec('並び').map((l) => l.split(' ')[0]), asks, memos: sec('メモ').map(item).map((m) => ({ key: m.key, title: m.title, text: m.text })), added, deck: sec('資料にする') };
}
export function stats(log) {
  const rs = log.ratings || [];
  const good = rs.filter((r) => r.rating === 'good').length;
  const unclear = rs.filter((r) => r.rating === 'unclear');
  const byStage = {}; for (const r of unclear) if (r.stage) byStage[r.stage] = (byStage[r.stage] || 0) + 1;
  const packs = log.packs || [];
  const passed = packs.filter((p) => p.check && p.check.errors === 0).length;
  const pens = rs.reduce((a, r) => a + (r.pens || 0), 0);
  // 決まりを直すカードの候補: 分かりにくいが 2 回、または同じ段に 2 回（最後にカードを出した日より後だけ数える）
  const since = log.last_card || '';
  const fresh = unclear.filter((r) => String(r.date || '') > since);
  const fb = {}; for (const r of fresh) if (r.stage) fb[r.stage] = (fb[r.stage] || 0) + 1;
  const card = fresh.length >= 2 || Object.values(fb).some((n) => n >= 2);
  // どのカードで分からなくなったか・確認問の正答・どこまで降りたか（2026-12-13 から。記録の無い古い評価は数えない）
  const byCard = {}; for (const r of unclear) if (r.card) byCard[r.card] = (byCard[r.card] || 0) + 1;
  const qz = rs.filter((r) => r.quiz); const quiz = { rated: qz.length, ok: qz.reduce((a, r) => a + r.quiz.ok, 0), of: qz.reduce((a, r) => a + r.quiz.of, 0) };
  const qmiss = {}; for (const r of qz) for (const n of r.quiz_miss || []) qmiss[n] = (qmiss[n] || 0) + 1;
  const dr = rs.filter((r) => Array.isArray(r.opened)); const depth = { rated: dr.length, opened: dr.reduce((a, r) => a + r.opened.length, 0), l3: dr.reduce((a, r) => a + (r.l3 || 0), 0) };
  return { packs: packs.length, passed, rated: rs.length, good, unclear: unclear.length, byStage, byCard, quiz, qmiss, depth, pens, card };
}

// 今ある台本のカードに名前を付ける（移行用）: 名前の無いカードに、節ごとの頭（base-・find-・out-）＋番号を、今ある名前と重ならないように振る。名前のあるカードは変えない
export function nameCards(script) {
  const pre = { premise: 'base', findings: 'find', results: 'out' }; const used = new Set(); let n = 0;
  for (const k of Object.keys(pre)) for (const c of Array.isArray(script[k]) ? script[k] : []) if (c && c.id) used.add(String(c.id));
  for (const [k, p] of Object.entries(pre)) { let i = 1; const cs = Array.isArray(script[k]) ? script[k] : [];
    cs.forEach((c, at) => { if (!c || c.id) return; let id; do { id = `${p}-${String(i++).padStart(2, '0')}`; } while (used.has(id)); used.add(id); cs[at] = { id, ...c }; n++; }); }
  return n;
}
// 台本のひな形を置く（あれば触らない）。auto.mjs init（案件の立ち上げ）もこれを呼ぶ
export function initScript(dir, { id, title, goal } = {}) {
  const file = join(dir, 'explain.json'); if (existsSync(file)) return { made: false, file };
  mkdirSync(join(dir, 'appendix'), { recursive: true });
  writeFileSync(file, JSON.stringify(scriptSkeleton(id || basename(dir), title, goal), null, 1) + '\n'); writeFileSync(join(dir, 'appendix', '.gitkeep'), '');
  return { made: true, file };
}

// ---- CLI ----
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : d; };
  const pos = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));
  const root = resolve(opt('--root', '.'));
  const report = (r) => { for (const e of r.errors) console.log('✗ ' + e); for (const w of r.warnings) console.log('△ ' + w); };
  if (cmd === 'check' || cmd === 'build') {
    const f = pos[0]; if (!f) { console.error(`usage: explain.mjs ${cmd} <台本.json>`); process.exit(2); }
    const script = readJson(f); const base = dirname(resolve(f));
    // overview がある台本は静的なカード型レポート（① 概要 → ② 前提 → ③-1 研究内容 → ③-2 成果物）。steps だけの台本は読み上げ版
    const isReport = !!script.overview;
    const n = isReport ? ['premise', 'findings', 'results'].reduce((a, k) => a + (script[k] || []).length, 1) : (script.steps || []).length;
    if (cmd === 'check') { const r = isReport ? checkReport(script, { base, root }) : check(script, { base, root }); report(r); console.log(r.errors.length ? `不合格 ${r.errors.length} 件` : `合格（${isReport ? `カード ${n} 枚` : `${n} 歩`}）`); process.exit(r.errors.length ? 1 : 0); }
    const out = opt('--out'); if (!out) { console.error('--out が要る'); process.exit(2); }
    const r = isReport ? await buildReport(script, { base, root, out: resolve(out), tool: opt('--tool'), back: opt('--back-link'), backLabel: opt('--back-label'), termsFile: opt('--terms'), engineDir: opt('--engine') ? resolve(opt('--engine')) : undefined, mdLite, planDiagram }) : build(script, { base, root, out: resolve(out), tool: opt('--tool') }); report(r);
    const logf = opt('--log');
    if (logf) { saveLog(logf, logPack(loadLog(logf), { id: String(script.id), title: String(script.title), thread: opt('--thread', ''), url: opt('--url', ''), date: new Date().toISOString().slice(0, 10), steps: n, kind: isReport ? 'report' : 'tour', note: opt('--note', ''), check: { errors: r.errors.length, warnings: r.warnings.length } })); }
    console.log(r.built ? `✓ ${relative(process.cwd(), join(resolve(out), 'index.html'))}` : `不合格 ${r.errors.length} 件（組み立てなかった）`);
    process.exit(r.built ? 0 : 1);
  } else if (cmd === 'init') { // 案件を始めるときの台本: init <台本のフォルダ> [--id <名前>] [--title <題>] [--goal <目的>]。あれば書かない
    const d = pos[0]; if (!d) { console.error('usage: explain.mjs init <台本のフォルダ> [--id <名前>] [--title <題>] [--goal <目的>]'); process.exit(2); }
    const r = initScript(resolve(d), { id: opt('--id'), title: opt('--title'), goal: opt('--goal') });
    console.log(r.made ? `✓ ${relative(process.cwd(), r.file)} を置いた（各節にメモのカード 1 枚・付録は appendix/）。調べた結果はここへカードを足す` : `誤り: ${relative(process.cwd(), r.file)} は既にある（上書きしない）`);
    process.exit(r.made ? 0 : 1);
  } else if (cmd === 'name-cards') { // 今ある台本のカードに名前を付ける: name-cards <台本.json…>。名前のあるカードは変えない
    if (!pos.length) { console.error('usage: explain.mjs name-cards <台本.json…>'); process.exit(2); }
    for (const f of pos) { const raw = readFileSync(f, 'utf8'); const sc = JSON.parse(raw); const n = nameCards(sc); const ind = (/^\{\r?\n([ \t]+)"/.exec(raw) || [])[1] ?? ' ';
      if (n) writeFileSync(f, JSON.stringify(sc, null, ind) + '\n'); console.log(`${n ? '✓' : '・'} ${relative(process.cwd(), resolve(f))}: 名前を付けたカード ${n} 枚`); }
  } else if (cmd === 'apply-edits') {
    // 人がページで直した文（返事の「## 直し」）を台本へ入れる。元の文が台本と違うものは入れずに出す。入れた文は script.human に印（ハッシュ）を付ける
    const f = pos[0]; const r = pos[1]; if (!f || !r) { console.error('usage: explain.mjs apply-edits <台本.json> <返事.md> [--dry-run]'); process.exit(2); }
    const script = readJson(f); const edits = parseEdits(readFileSync(r, 'utf8'));
    if (!edits.length) { console.log('「## 直し」の行が無い'); process.exit(0); }
    const res = applyEdits(script, edits);
    for (const e of res.applied) console.log(`✓ ${e.p}: ${e.to}`);
    for (const e of res.already) console.log(`＝ ${e.p}: もう台本にある`);
    for (const e of res.conflicts) console.log(`✗ ${e.p}: ${e.why}${e.now ? `（いま: ${e.now}）` : ''}`);
    if (!rest.includes('--dry-run') && (res.applied.length || res.already.length)) writeFileSync(f, JSON.stringify(script, null, 1) + '\n');
    process.exit(res.conflicts.length ? 1 : 0);
  } else if (cmd === 'deck') {
    // レポート → 資料の正本 deck.json（構成ツリー・ストーリーボード・PPTX は tazuna-docs の build.py で作る）
    const f = pos[0]; const out = opt('--out'); if (!f || !out) { console.error('usage: explain.mjs deck <台本.json> --out <資料のフォルダ> [--update]'); process.exit(2); }
    const script = readJson(f); if (!script.overview) { console.error('カード型のレポート（overview のある台本）だけ資料にできる'); process.exit(2); }
    const base = dirname(resolve(f)); const res = checkReport(script, { base, root }); report(res); if (res.errors.length) process.exit(1);
    const r = await writeDeck(script, { base, root, out: resolve(out), engineDir: opt('--engine') ? resolve(opt('--engine')) : undefined, planDiagram, date: new Date().toISOString().slice(0, 10), chapter: opt('--chapter', 'report'), update: rest.includes('--update') });
    for (const w of r.warnings) console.log('△ ' + w);
    if (r.diff) { const d = r.diff; const L = (k, xs) => xs.length && console.log(`${k} ${xs.length}: ${xs.join('・')}`); L('レポートで変わった', d.changed); L('レポートで増えた', d.added); L('レポートから消えた', d.removed); L('人が直したので残す', d.edited); L('人が足したので残す', d.human);
      if (!r.wrote) { console.log(d.changed.length + d.added.length + d.removed.length ? '書いていない（deck.json が正本）。取り込み直すなら --update（人が直した・足したノードは残す）' : '差は無い'); process.exit(0); } }
    console.log(`✓ ${relative(process.cwd(), r.file)}（カード ${r.cards} 枚 → スライド ${r.deck.graph.nodes.filter((x) => x.props.kind === 'slide').length} 枚・図 ${r.figures.length} 枚）`);
    console.log(opt('--chapter') === 'paper' ? '次: python <tazuna-docs>/build.py <deck.json> --sync-views --docx（論文調 Word）' : '次: python <tazuna-docs>/build.py <deck.json> --sync-views --pptx（構成ツリー・ストーリーボード・3 ビュー・PPTX）');
  } else if (cmd === 'collect') {
    const logf = opt('--log'); const ref = opt('--git-ref'); const prefix = String(opt('--prefix', '')).replace(/\/?$/, '/'); const repo = opt('--repo', '.');
    if (!logf || !ref) { console.error('usage: explain.mjs collect --log <記録.json> --git-ref <ref> --prefix <返事のフォルダ>'); process.exit(2); }
    const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
    const all = git('ls-tree', '-r', '--name-only', ref, '--', prefix).split('\n');
    const files = all.filter((p) => /\/explain_[^/]+\/[^/]+\.md$/.test(p));
    const log = loadLog(logf); const seen = new Set([...(log.ratings || []), ...(log.edits || [])].map((r) => r.file)); let added = 0;
    // レポートへの直し（並び・質問・AI に直させる・メモ）: 記録に足し、まだ直していないものを出す（直したら edits[].done に日付を書く）
    for (const p of all.filter((x) => /\/explain-edit_[^/]+\/[^/]+\.md$/.test(x))) {
      if (seen.has(p)) continue;
      const e = parseEdit(git('show', `${ref}:${p}`)); if (!e.id) continue;
      const m = /(\d{4})(\d{2})(\d{2})T/.exec(basename(p));
      (log.edits ||= []).push({ id: e.id, date: m ? `${m[1]}-${m[2]}-${m[3]}` : '', file: p, order: e.order, asks: e.asks, regen: e.regen, memos: e.memos, added: e.added, deck: e.deck, done: null });
    }
    for (const e of (log.edits || []).filter((x) => !x.done)) {
      console.log(`▶ 直し ${e.id}（${e.date}・${e.file}）`);
      if (e.order.length) console.log(`  並び: ${e.order.join(' → ')}`);
      for (const a of e.asks) console.log(`  質問 [${a.key} ${a.title}] 「${a.quote}」 ${a.q}`);
      for (const m of e.regen || []) console.log(`  AI に直させる [${m.key} ${m.title}] ${m.text}`);
      for (const m of e.memos) console.log(`  メモ [${m.key} ${m.title}] ${m.text}`);
      if ((e.deck || []).length) console.log(`  資料にする: ${e.deck.join('・')}（explain.mjs deck → tazuna-docs の build.py。Word は --chapter paper → --docx）`);
      for (const a of e.added || []) console.log(`  新しいカード（${a.after || '先頭'} の後）${a.title}${a.text ? ' — ' + a.text : ''}`);
    }
    for (const p of files) {
      if (seen.has(p)) continue;
      const r = parseReply(git('show', `${ref}:${p}`)); if (!r.id || !r.rating) continue;
      // 送るボタンの二度押しは 1 件に数える（同じ説明・同じ評価・同じ段・同じ文）
      if ((log.ratings || []).some((x) => x.id === r.id && x.rating === r.rating && x.stage === r.stage && (x.card || null) === r.card && (x.note || '') === r.note && x.pens === r.pens)) { seen.add(p); continue; }
      const m = /(\d{4})(\d{2})(\d{2})T/.exec(basename(p));
      (log.ratings ||= []).push({ ...r, date: m ? `${m[1]}-${m[2]}-${m[3]}` : '', file: p }); added++;
    }
    saveLog(logf, log); console.log(`評価 ${added} 件を足した（合計 ${log.ratings.length} 件）`);
  } else if (cmd === 'stats') {
    const logf = opt('--log'); if (!logf) { console.error('--log が要る'); process.exit(2); }
    const lg = loadLog(logf); const s = stats(lg);
    if (rest.includes('--json')) console.log(JSON.stringify(s));
    else console.log(`説明 ${s.packs} 件（検査合格 ${s.passed}）　評価 ${s.rated} 件: 分かった ${s.good}・分かりにくい ${s.unclear}${Object.keys(s.byStage).length ? `（${Object.entries(s.byStage).map(([k, v]) => `${k} ${v}`).join('・')}）` : ''}${Object.keys(s.byCard).length ? `　分かりにくいカード: ${Object.entries(s.byCard).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('・')}` : ''}${s.quiz.rated ? `　確認問 ${s.quiz.ok}/${s.quiz.of}（${s.quiz.rated} 件${Object.keys(s.qmiss).length ? `・外れ ${Object.entries(s.qmiss).map(([k, v]) => `問${k} ${v}`).join('・')}` : ''}）` : ''}${s.depth.rated ? `　詳しくを開いた ${s.depth.opened}・リンク ${s.depth.l3}（${s.depth.rated} 件）` : ''}　直したい所 ${s.pens} 件　レポートへの直し ${(lg.edits || []).length} 通（未対応 ${(lg.edits || []).filter((e) => !e.done).length}）${s.card ? '\n→ 決まりを直すカードを出す時（SKILL.md「直し続ける」）' : ''}`);
  } else {
    console.error('usage: explain.mjs init|check|build|deck|collect|stats …'); process.exit(2);
  }
}
