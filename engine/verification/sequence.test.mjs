#!/usr/bin/env node
// sequence.test.mjs — シーケンス図（GRAPH_CONTRACT.md §152・layout.algorithm: "sequence"）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/sequence.test.mjs
// データは架空のやりとり（fixtures/sequence.json・登場者 5・やりとり 10・場面 3）。

import { readFileSync } from 'node:fs';
import { sequenceLayout, SEQUENCE_REPEAT } from '../src/sequence.js';
import { renderSvg } from '../bin/lib/render_svg.mjs';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const FIX = JSON.parse(readFileSync(new URL('./fixtures/sequence.json', import.meta.url), 'utf8'));
const measure = (s, px) => [...s].reduce((a, c) => a + (c.charCodeAt(0) < 256 ? 0.56 : 1) * px, 0);
const actors = FIX.nodes.map(n => ({ id: n.id, label: n.label, sublabel: n.sublabel || '', accent: !!n.style?.accent }));
const msgs = FIX.edges.map(e => ({ id: e.id, from: e.from, to: e.to, label: e.label, dash: !!e.style?.dash }));
const lay = (o = {}, a = actors, m = msgs, g = FIX.groups) => sequenceLayout(a, m, g, { font: 20, measure, ...o });
const L = lay();
const box = id => L.boxes.find(b => b.id === id), arr = id => L.arrows.find(a => a.id === id), frame = id => L.frames.find(f => f.id === id);

// 登場者
ok('§152 登場者は配列の順に左から並び、同じ高さ・同じ幅・同じ間隔', L.boxes.map(b => b.id).join() === 'owner,board,files,lead,worker'
  && new Set(L.boxes.map(b => b.rect.y)).size === 1 && new Set(L.boxes.map(b => b.rect.w)).size === 1
  && L.boxes.every((b, i) => i === 0 || Math.abs(b.cx - L.boxes[i - 1].cx - L.column) < 0.2));
ok('§152 箱は隣と重ならない', L.boxes.every((b, i) => i === 0 || b.rect.x >= L.boxes[i - 1].rect.x + L.boxes[i - 1].rect.w));
ok('§152 縦の線は登場者ごとに 1 本。箱の下から図の下まで', L.lifelines.length === 5 && L.lifelines.every((l, i) => l.x === L.boxes[i].cx && l.y1 === L.boxes[i].rect.y + L.boxes[i].rect.h && l.y2 === L.bounds.h));
ok('§152 置いてある x・y を読まない（座標を付けても同じ配置）', JSON.stringify(lay({}, actors.map((a, i) => ({ ...a, x: 900 - i * 50, y: i * 300 })))) === JSON.stringify(L));

// やりとり
ok('§152 やりとりは配列の順に上から並ぶ（同じ高さに 2 本ない）', L.arrows.map(a => a.id).join() === FIX.edges.map(e => e.id).join() && L.arrows.every((a, i) => i === 0 || a.y > L.arrows[i - 1].y));
ok('§152 矢印は出す側の縦の線から受ける側の縦の線へ引く', arr('m1').x1 === box('lead').cx && arr('m1').x2 === box('worker').cx && arr('m2').x1 === box('worker').cx && arr('m2').x2 === box('files').cx && arr('m2').dir === -1);
ok('§161 字は矢印の真ん中の線の上の札（ダッシュボードと同じ）', L.arrows.filter(a => !a.self && a.label).every(a => a.labelX === Math.round((a.x1 + a.x2) / 2 * 10) / 10 && a.anchor === 'middle' && a.pill && a.pill.y < a.y && a.pill.y + a.pill.h > a.y && Math.abs(a.pill.x + a.pill.w / 2 - a.labelX) < 0.2));
ok('§152 字は矢印の長さに入る（列の幅を字に合わせて広げる）', L.arrows.filter(a => !a.self).every(a => measure(a.label, L.msgFont) <= Math.abs(a.x2 - a.x1)));
ok('§152 破線の指定（style.dash）は破線の矢印になる', arr('m4').dash && arr('m7').dash && !arr('m1').dash);
ok('§152 自分から自分へのやりとりは、右へ出て戻る輪。字は輪の右', arr('m9').self && arr('m9').x1 === box('lead').cx && arr('m9').pill.x > arr('m9').x1 && arr('m9').headY > arr('m9').y);
const wide = lay({}, actors, [...msgs, { id: 'mx', from: 'lead', to: 'worker', label: 'a very long message label that needs a much wider column than the box' }]);
ok('§152 長い字のやりとりがあれば、列の幅が広がる', wide.column > L.column && measure('a very long message label that needs a much wider column than the box', wide.msgFont) <= wide.column);
ok('§152 登場者でない箱を指す線は描かない', lay({}, actors, [...msgs, { id: 'zz', from: 'lead', to: 'nobody', label: 'x' }]).arrows.length === L.arrows.length);

// 場面
ok('§161 場面は横いっぱいの帯 1 本。含むやりとりは帯の下に並び、次の帯より上にある', L.frames.length === 3 && L.frames.every(f => f.band && f.rect.w > L.bounds.w * 0.95)
  && FIX.groups.every(g => g.edges.every(id => { const a = arr(id), f = frame(g.id), nx = L.frames[L.frames.indexOf(f) + 1]; return a.y - L.msgFont > f.rect.y + f.rect.h && (!nx || a.y < nx.rect.y); })));
ok('§152 枠は上から場面の順に並び、重ならない', L.frames.every((f, i) => i === 0 || f.rect.y >= L.frames[i - 1].rect.y + L.frames[i - 1].rect.h));
ok('§161 見出しは帯の中。最初のやりとりより上にある（矢印と重ならない）', L.frames.every(f => f.titleY > f.rect.y && f.titleY < f.rect.y + f.rect.h && f.titleY < arr(FIX.groups.find(g => g.id === f.id).edges[0]).labelY - L.msgFont * 0.5));
ok('§161 見出しは既定で帯の真ん中に 1 つ（ダッシュボードの形）', L.repeat === 0 && L.frames.every(f => f.titleXs.length === 1 && Math.abs(f.titleXs[0] + measure(f.label, L.font) / 2 - L.bounds.w / 2) < 1));
ok(`§152 layout.width を書けばその幅ごとに繰り返す`, (() => { const R = lay({ width: SEQUENCE_REPEAT }); return R.frames.every(f => f.titleXs.length >= 2); })());
ok('§152 繰り返した見出しは帯の右からはみ出さない', L.frames.every(f => f.titleXs.every(x => x + measure(f.label, L.font) <= f.rect.x + f.rect.w)));
ok('§152 width: 0 で見出しは 1 回だけ・width で繰り返す幅を変えられる', lay({ width: 0 }).frames.every(f => f.titleXs.length === 1) && lay({ width: 200 }).frames[0].titleXs.length > L.frames[0].titleXs.length);
ok('§152 場面に入らないやりとりは、枠の外に順番どおり置く', arr('m10').y > frame('s3').rect.y + frame('s3').rect.h);
const mixed = lay({}, actors, msgs, [{ id: 'sB', label: 'B', edges: ['m5', 'm6'] }, { id: 'sA', label: 'A', edges: ['m1', 'm2'] }]);
ok('§152 場面の順は、やりとりに初めて出た順（groups の順ではない）', mixed.frames.map(f => f.id).join() === 'sA,sB');
ok('§152 図の高さは最後のやりとりより下・幅は登場者の数 × 列の幅より広い', L.bounds.h > arr('m10').y && L.bounds.w >= 5 * L.column);

// 字の大きさ
const L30 = lay({ font: 30 });
ok('§152 字を大きくすると、図も同じ割合で大きくなる', Math.abs(L30.bounds.w / L.bounds.w - 1.5) < 0.08 && L30.msgFont > L.msgFont);

// 書き出し
const svg = renderSvg(FIX, { font: 20 }), body = svg.replace(/<style>[\s\S]*?<\/style>/, '');
const count = re => (body.match(re) || []).length;
ok('§152 書き出し: 登場者 5・縦の線 5・矢印 10・枠 3 を描き、ふつうの線と札は描かない', count(/class="de-seq-actor"/g) === 5 && count(/class="de-seq-lane"/g) === 5 && count(/class="de-seq-line"/g) === 10 && count(/class="de-seq-frame"/g) === 3
  && !/class="de-edge"/.test(body) && !/de-edge-label-bg/.test(body), [count(/class="de-seq-actor"/g), count(/class="de-seq-lane"/g), count(/class="de-seq-line"/g), count(/class="de-seq-frame"/g)].join());
ok('§161 書き出し: 見出しは場面ごとに 1 回', count(/class="de-seq-title"[^>]*>1 Work goes on/g) === 1);
ok('§152 書き出し: 字の大きさは名前 20px・やりとり 17px', /class="de-seq-name"[^>]*font-size:\s*20px/.test(body) && /class="de-seq-label"[^>]*font-size:\s*17px/.test(body));
ok('§152 書き出し: 矢印も薄くしない決まりと、明るい・暗いの色を持つ', /de-seq-msg/.test(svg) && /prefers-color-scheme:\s*dark/.test(svg));
ok('§152 書き出し: アクセントの登場者はアクセントの枠', /data-id="owner"[^>]*><rect class="de-node-shape accent"/.test(body));
const phone = renderSvg(FIX, { font: 20, width: 200 });
ok('§152 書き出しの width で、見出しを繰り返す幅を変えられる', (phone.match(/class="de-seq-title"/g) || []).length > count(/class="de-seq-title"/g));
ok('§152 指定の無い図は今までどおり箱で描く', (() => { const j = structuredClone(FIX); delete j.layout.algorithm; j.nodes.forEach((n, i) => Object.assign(n, { x: 20 + i * 240, y: 20, w: 200, h: 90 })); const s = renderSvg(j).replace(/<style>[\s\S]*?<\/style>/, ''); return /de-node-shape/.test(s) && !/de-seq-line/.test(s); })());
ok('§152 元の JSON は書き換えない', (() => { const j = structuredClone(FIX), before = JSON.stringify(j); renderSvg(j, { width: 200 }); return JSON.stringify(j) === before; })());

// §160 状態の札
{
  const st = lay({}, actors, [...msgs.slice(0, 2), { id: 'z1', state: true, from: msgs[1].to, to: msgs[1].to, label: 'open', sub: 'request file' }, ...msgs.slice(2)], []);
  const z = st.arrows.find(a => a.id === 'z1'), prev = st.arrows.find(a => a.id === msgs[1].id), next = st.arrows.find(a => a.id === msgs[2].id);
  const lane = st.lifelines.find(l => l.id === msgs[1].to);
  ok('§160 状態の札はその登場者の縦の線の上（札の真ん中が縦の線）', z.state && Math.abs(z.rect.x + z.rect.w / 2 - lane.x) < 0.2, JSON.stringify(z.rect));
  ok('§160 状態の札は順番どおりの高さ（前のやりとりの下・次のやりとりの上）', prev.y < z.rect.y && z.rect.y + z.rect.h < next.y - st.msgFont);
  ok('§160 状態の札は自分の列の幅に収まる', z.rect.w <= st.column - 8);
  const svgS = renderSvg({ ...structuredClone(FIX), edges: [...FIX.edges, { id: 'z9', kind: 'state', on: FIX.nodes[0].id, label: 'done', sublabel: 'file' }] }, { font: 20 }).replace(/<style>[\s\S]*?<\/style>/, '');
  ok('§160 書き出し: kind: "state" は角丸の札と 2 行の字で描き、矢印は増えない', /data-id="z9" class="de-seq-state"><rect class="de-seq-state-box"/.test(svgS) && />done</.test(svgS) && />file</.test(svgS) && (svgS.match(/class="de-seq-line"/g) || []).length === 10);
}

ok('§161 長い見出しは繰り返しても間があく（字の幅＋余白より詰めない）', (() => { const t = 'A very long scene title that is wider than the repeat width of the phone'; const Z = lay({}, actors, msgs, [{ id: 'sz', label: t, edges: ['m1'] }]); const f = Z.frames[0], w = measure(t, Z.font); return f.titleXs.length >= 1 && f.titleXs.every((x, i) => i === 0 || x - f.titleXs[i - 1] >= w + 40); })());

const fail = results.filter(r => !r.pass);
for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name}${r.pass || !r.extra ? '' : `  — ${r.extra}`}`);
console.log(`\n${results.length - fail.length}/${results.length} passed`);
process.exit(fail.length ? 1 : 0);
