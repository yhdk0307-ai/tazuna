// deck.mjs — 説明ページ（カードのレポート）から、資料の正本 deck.json を起こす（2026-11-23）。
//
// レポートで人と AI が育てた中身を、tazuna-docs の資料（構成ツリー・ストーリーボード・PPTX）へ渡す橋渡し。
//   カードの物語の順                    → deck.json
//   題・リード                           → 主張（claim）・表紙
//   前提・研究内容・成果物のカード         → 柱（pillar）と根拠（evidence）＝構成ツリー
//                                        → 章・スライド（図＋説明）。図は PNG にして figures/ に置く
//   概要（背景・目的・実施内容）          → 概要のスライド（3 列）
//   アニメの読み上げ・実物の場所           → スライドのノート（話す原稿）
// 段は 2（骨子）にする。AI が起こした下書きなので、人が構成ツリーとストーリーボードで直してから本文へ進む。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { figureSvg, reportContext } from './report.mjs';

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const plain = (s) => String(s ?? '').replace(/\*\*/g, '').replace(/`/g, '').trim();
// レポートの段 → 型 research の章立て（表紙・概要・構成・原理・まとめ）
// chapter: report（研究報告型 → PPTX）／ paper（論文型 → Word。要旨・背景・方法・結果・考察）
const CHAPTERS = {
  report: [
    { sec: 'premise', id: 'ch_premise', name: '前提', section: '構成' },
    { sec: 'findings', id: 'ch_findings', name: '研究内容', section: '原理' },
    { sec: 'results', id: 'ch_results', name: '成果物', section: 'まとめ' },
  ],
  paper: [
    { sec: 'premise', id: 'ch_premise', name: '方法', section: '方法' },
    { sec: 'findings', id: 'ch_findings', name: '結果', section: '結果' },
    { sec: 'results', id: 'ch_results', name: '考察', section: '考察' },
  ],
};

// 図の中で光らせる箱を、PNG にしても残るよう SVG の中に書く
function withFocus(svg, focus) {
  if (!focus.length) return svg;
  const sel = focus.map((f) => `g[data-kind="node"][data-id="${String(f).replace(/["\\]/g, '\\$&')}"] rect`).join(',');
  return svg.replace(/(<svg[^>]*>)/, `$1<style>${sel}{stroke:#c0392b!important;stroke-width:3px!important;fill:#fdf0ee!important}</style>`);
}

// カードの表 → 表の部品（axis_table・三線表）。先頭の列の見出しを label_head、残りを列に、各行の先頭をラベルに。
// 先頭が空の行は前の行のラベルを引き継ぐ（2026-12-22 別 PC の報告: 表が資料に移らず、論文がほぼ文だけになった）
export function tableData(t, unlink = (x) => x, warnings = [], where = '') {
  if (!t || !arr(t.head).length || !arr(t.rows).length) return null;
  const cell = (x) => plain(unlink(x == null ? '' : String(x)));
  const head = arr(t.head).map(cell);
  if (head.length < 2) { warnings.push(`表の列が 1 つだけなので資料に移さない（${where}）`); return null; }
  let prev = '';
  const rows = arr(t.rows).map((r) => { const cs = arr(r).map(cell); const label = cs[0] || prev; prev = label; const cells = cs.slice(1, head.length); while (cells.length < head.length - 1) cells.push(''); return { label, cells }; });
  return { label_head: head[0], cols: head.slice(1), rows, rules: 'three' };
}

// 書く前の形の検査（deck_model.py と同じ決まりの要点）: id が重ならない・線の両端がある・traces は根拠／要素 → スライドだけ
export function checkShape(nodes, edges) {
  const kind = new Map(nodes.map((n) => [n.id, n.props.kind])); const errs = [];
  if (kind.size !== nodes.length) errs.push('id が重なっている');
  for (const e of edges) {
    if (!kind.has(e.from) || !kind.has(e.to)) errs.push(`${e.id}: 線の端が無い`);
    else if (e.rel === 'traces' && (!['evidence', 'point'].includes(kind.get(e.from)) || kind.get(e.to) !== 'slide')) errs.push(`${e.id}: traces は 根拠(evidence)・要素(point) → スライド(slide) だけ（${kind.get(e.from)} → ${kind.get(e.to)}）`);
  }
  if (errs.length) throw new Error(`資料の形の誤り: ${errs.join(' / ')}`);
}

export async function reportToDeck(script, { base = '.', root = '.', engineDir, planDiagram, date, chapter = 'report' } = {}) {
  if (!CHAPTERS[chapter]) throw new Error(`chapter は report か paper（${chapter}）`);
  const warnings = [];
  const ctx = await reportContext(script, { base, root, engineDir, planDiagram, warnings });
  const nodes = []; const edges = []; const figures = [];
  const node = (id, name, props) => { nodes.push({ id, name: plain(name), props }); return id; };
  const contains = (from, to) => edges.push({ id: `c_${to}`, rel: 'contains', from, to });
  const id = String(script.id);

  node('deck', script.title, { kind: 'deck', audience: '[要確認: 聞き手]', minutes: 0, change: '[要確認: 聞き手に起こしたい変化]', date: date || '' });
  node('claim', script.title, { kind: 'claim' });

  // 表紙・概要
  const slides = [];
  contains('deck', node('ch_cover', '表紙', { kind: 'chapter', section: '表紙' }));
  contains('ch_cover', node('s_cover', script.title, { kind: 'slide', layout: 'cover', minutes: 0.5 }));
  if (script.lead) contains('s_cover', node('s_cover_t1', script.lead, { kind: 'text', role: '内容' }));
  const ov = script.overview || {};
  if (chapter === 'paper') {
    // 要旨（段落 1 つ）と、背景（背景・目的）の章
    contains('deck', node('ch_abstract', '要旨', { kind: 'chapter', section: '要旨' }));
    contains('ch_abstract', node('s_abstract', '要旨', { kind: 'slide', layout: 'message', minutes: 1, expects_from: false, ...(script.lead ? { lead: plain(script.lead) } : {}) }));
    ['background', 'purpose', 'done'].forEach((k) => arr(ov[k]).forEach((p, j) => contains('s_abstract', node(`s_abstract_${k}${j + 1}`, p, { kind: 'text', role: '内容' }))));
    contains('deck', node('ch_background', '背景', { kind: 'chapter', section: '背景' }));
    [['background', '背景'], ['purpose', '目的']].forEach(([k, name]) => {
      if (!arr(ov[k]).length) return;
      contains('ch_background', node(`s_${k}`, name, { kind: 'slide', layout: 'message', minutes: 1, expects_from: false }));
      arr(ov[k]).forEach((p, j) => contains(`s_${k}`, node(`s_${k}_t${j + 1}`, p, { kind: 'text', role: '内容' })));
    });
  } else {
    contains('deck', node('ch_overview', '概要', { kind: 'chapter', section: '概要' }));
    contains('ch_overview', node('s_overview', '概要', { kind: 'slide', layout: 'columns3', minutes: 1, columns: ['背景', '目的', '実施内容'], expects_from: false }));
    ['background', 'purpose', 'done'].forEach((k, col) => arr(ov[k]).forEach((p, j) => contains('s_overview', node(`s_overview_${k}${j + 1}`, p, { kind: 'text', role: '内容', column: col }))));
  }

  // 前提・研究内容・成果物: 1 カード = 柱 1 つ・スライド 1 枚
  let n = 0;
  for (const ch of CHAPTERS[chapter]) {
    const cards = arr(script[ch.sec]); if (!cards.length) continue;
    contains('deck', node(ch.id, ch.name, { kind: 'chapter', section: ch.section }));
    cards.forEach((c, i) => {
      n += 1; const k = `${ch.sec.slice(0, 1)}${i + 1}`; const sid = `s_${k}`; const pid = `p_${k}`;
      contains('claim', node(pid, c.title, { kind: 'pillar' }));
      const unlink = (t) => String(t ?? '').replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1');
      const pts = [...arr(c.show), ...arr(c.points)].map(unlink);
      const figOk = c.figure && ctx.render;
      const tab = tableData(c.table, unlink, warnings, c.title);
      const sp = { kind: 'slide', layout: figOk || tab ? 'figure_text' : ch.sec === 'results' ? 'summary' : 'message', minutes: 1 };
      if (c.lead) sp.lead = plain(unlink(c.lead)); else if (pts[0]) sp.lead = plain(pts[0]);
      // 要点の無いカード（表だけなど）は、題か表の題から根拠を 1 つ作る（柱 → スライドの線は形の誤り・2026-12-22 別 PC の報告）
      if (!pts.length) pts.push(plain(unlink(c.lead || (c.table && c.table.caption) || c.title)));
      const notes = [...(chapter === 'paper' ? [] : arr(c.anim).map((a) => plain(a.say))), ...arr(c.path).map((p) => `実物: ${p}`), c.text ? plain(c.text) : ''].filter(Boolean);
      if (notes.length) sp.notes = notes.join('\n');
      // 元のカード: 名前（id）のあるカードから起こしたスライドは、そのカードを指す（確認ビュー・論文ビューの「元 ▸」。cards_seen は起こした時のカードのハッシュ）
      if (c.id) { sp.cards = [String(c.id)]; sp.cards_seen = { [String(c.id)]: createHash('sha1').update(JSON.stringify(c)).digest('hex').slice(0, 12) }; }
      contains(ch.id, node(sid, c.title, sp));
      pts.forEach((p, j) => {
        const eid = `e_${k}_${j + 1}`; contains(pid, node(eid, p, { kind: 'evidence' }));
        edges.push({ id: `f_${eid}_${sid}`, rel: 'traces', from: eid, to: sid });
        if (j > 0) contains(sid, node(`${sid}_t${j + 1}`, p, { kind: 'text', role: '内容' }));
      });
      if (tab) contains(sid, node(`tab_${k}`, (c.table && c.table.caption) || c.title, { kind: 'figure', figure_type: '表', part: 'axis_table', data: tab }));
      if (figOk) {
        const { svg, focus } = figureSvg(c.figure, ctx);
        if (svg) {
          const fid = `fig_${k}`;
          contains(sid, node(fid, c.figure.caption || c.title, { kind: 'figure', figure_type: 'ダイアグラム', image: `figures/${fid}.png`, source: 'drawn' }));
          figures.push({ id: fid, svg: withFocus(svg, focus) });
        }
      }
    });
  }
  checkShape(nodes, edges);
  const minutes = nodes.filter((x) => x.props.kind === 'slide').reduce((a, x) => a + (x.props.minutes || 0), 0);
  nodes[0].props.minutes = minutes;
  const deck = {
    project: { id: `DECK-${id}`, title: plain(script.title), entry: 'logic_tree', description: `説明ページ ${id} から起こした下書き`,
      tazuna: { format: 'deck', version: 1, doc_type: 'research', chapter_type: chapter, stage: 2, source: { explain: id, imported_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') } } },
    graph: { nodes, edges },
    diagrams: [],
  };
  return { deck, figures, warnings, cards: n };
}

// SVG → PNG（ヘッドレスの Chromium）。playwright が無ければ SVG だけ置く
async function toPng(figs, dir) {
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { try { ({ chromium } = await import('playwright')); } catch { return false; } }
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ deviceScaleFactor: 2 });
    for (const f of figs) {
      await p.setContent(`<!doctype html><html><body style="margin:0;background:#fff">${f.svg}</body></html>`);
      const el = await p.$('svg'); if (el) await el.screenshot({ path: join(dir, `${f.id}.png`) });
    }
  } finally { await b.close(); }
  return true;
}

// 起こした時の中身の印（props.gen）。今の中身の印と違えば、人が資料の側で直したノード（2026-12-06 計画シート secretary_ideas4_20261206 ②）
export const genOf = (n) => createHash('sha1').update(JSON.stringify({ ...n, props: { ...(n.props || {}), gen: undefined, cards_seen: undefined } })).digest('hex').slice(0, 10);
// 前の deck.json と、レポートから起こし直した deck の差。update なら、人が直したノードと人が足したノード（gen の無いもの）とその線を残して混ぜる
export function deckDiff(prev, next) {
  const old = new Map((prev?.graph?.nodes || []).map((n) => [n.id, n])); const neu = new Map(next.graph.nodes.map((n) => [n.id, n]));
  const edited = [...old.values()].filter((n) => n.props?.gen && genOf(n) !== n.props.gen).map((n) => n.id);
  const human = [...old.values()].filter((n) => !n.props?.gen && !neu.has(n.id)).map((n) => n.id);
  const added = [...neu.keys()].filter((id) => !old.has(id));
  const removed = [...old.values()].filter((n) => n.props?.gen && !neu.has(n.id)).map((n) => n.id);
  const changed = [...neu.values()].filter((n) => old.has(n.id) && !edited.includes(n.id) && old.get(n.id).props?.gen && old.get(n.id).props.gen !== n.props.gen).map((n) => n.id);
  const keep = new Set([...edited, ...human]);
  const nodes = [...next.graph.nodes.map((n) => (keep.has(n.id) ? old.get(n.id) : n)), ...human.map((id) => old.get(id))];
  const ids = new Set(nodes.map((n) => n.id)); const ek = (e) => `${e.from}|${e.to}|${e.type || e.kind || ''}`;
  const edges = [...next.graph.edges]; const seen = new Set(edges.map(ek));
  for (const e of prev?.graph?.edges || []) if ((keep.has(e.from) || keep.has(e.to)) && ids.has(e.from) && ids.has(e.to) && !seen.has(ek(e))) { edges.push(e); seen.add(ek(e)); }
  return { edited, human, added, removed, changed, deck: { ...next, graph: { ...next.graph, nodes, edges }, diagrams: prev?.diagrams?.length ? prev.diagrams : next.diagrams } };
}
export async function writeDeck(script, { base, root, out, engineDir, planDiagram, date, chapter, update = false } = {}) {
  const r = await reportToDeck(script, { base, root, engineDir, planDiagram, date, chapter });
  for (const n of r.deck.graph.nodes) n.props = { ...(n.props || {}), gen: genOf(n) };
  const file0 = join(out, 'deck.json');
  if (existsSync(file0)) { // 起こした後は deck.json が正本: 差だけ出し、--update のときだけ人が直していないノードを取り込み直す
    const d = deckDiff(JSON.parse(readFileSync(file0, 'utf8')), r.deck);
    if (!update) return { ...r, diff: d, wrote: false, file: resolve(file0) };
    r.deck = d.deck; r.diff = d;
  }
  const fdir = join(out, 'figures'); mkdirSync(fdir, { recursive: true });
  for (const f of r.figures) writeFileSync(join(fdir, `${f.id}.svg`), f.svg);
  const png = r.figures.length ? await toPng(r.figures, fdir) : true;
  if (!png) r.warnings.push('playwright が無いので図を PNG にできない（figures/*.svg だけ置いた。PPTX では図が枠になる）');
  const file = join(out, 'deck.json');
  writeFileSync(file, JSON.stringify(r.deck, null, 1) + '\n');
  return { ...r, wrote: true, file: resolve(file) };
}
