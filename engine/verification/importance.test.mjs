#!/usr/bin/env node
// importance.test.mjs — §102 箱の重要度（graph.nodes[].importance）の検証
// 使い方:  cd tools/diagram_engine && node verification/importance.test.mjs（ブラウザ不要）
import { normalizeProject, IMPORTANCE, sizeByImportance, TIER_FONT } from '../src/model.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const raw = {
  meta: { id: 'DGP-imp', title: 'imp' },
  graph: { nodes: [
    { id: 'a', name: 'A', importance: 3 }, { id: 'b', name: 'B', props: { importance: 2 } },
    { id: 'c', name: 'C' }, { id: 'd', name: 'D', importance: 3 },
  ], edges: [] },
  diagrams: [{ meta: { id: 'v', title: 'v' }, select: { types: [] , all: true }, layout: { algorithm: 'grid', node: { w: 100, h: 50 } },
    layers: [{ id: 'base' }], nodes: [{ id: 'd', x: 0, y: 0, w: 100, h: 50 }], edges: [], groups: [] }],
};
const p = normalizeProject(raw);
const d = p.diagrams[0];
const by = Object.fromEntries(d.nodes.map(n => [n.id, n]));
ok('§102 主役（3）の派生の箱は 1.6 倍・字の上限 1.4 倍', by.a && by.a.w === 160 && by.a.h === 80 && by.a.__fontScale === IMPORTANCE[3].font, JSON.stringify(by.a && { w: by.a.w, h: by.a.h, f: by.a.__fontScale }));
ok('§102 重要（2）は props.importance でも読み 1.3 倍', by.b && by.b.h === 65 && by.b.__fontScale === IMPORTANCE[2].font, JSON.stringify(by.b && { h: by.b.h }));
ok('§102 重要度の無い箱はそのまま', by.c && by.c.h === 50 && !by.c.__fontScale);
ok('§102 手置きの箱は大きさを変えず字の上限だけ上げる', by.d && by.d.w === 100 && by.d.h === 50 && by.d.__fontScale === IMPORTANCE[3].font);

// §102 layout.sizing: "importance" — 同じ重要度は同じ大きさ・同じ字。帯の図で枠に入らない 1 箱は主役
const d2 = { layout: { algorithm: 'layered', sizing: 'importance' }, groups: [{ id: 'g', band: 'left', members: ['x', 'y'] }],
  nodes: [{ id: 'x', label: '短い', w: 10, h: 10 }, { id: 'y', label: 'とても長い名前の箱です\nEnglish name', w: 10, h: 10 }, { id: 'm', label: 'model', w: 10, h: 10 }] };
sizeByImportance(d2);
const [x, y, m] = d2.nodes;
ok('§102 同じ重要度の箱は同じ幅・高さ・字', x.w === y.w && x.h === y.h && x.__tierFont === TIER_FONT[1] && y.__tierFont === TIER_FONT[1], JSON.stringify({ x: [x.w, x.h], y: [y.w, y.h] }));
ok('§102 帯の図で枠に入らない 1 箱は主役（字が一番大きい）', m.__tierFont === TIER_FONT[3] && m.w >= x.w, JSON.stringify({ m: [m.w, m.h, m.__tierFont] }));
const before = JSON.stringify(d2.nodes.map(n => [n.w, n.h])); sizeByImportance(d2);
ok('§102 何度当てても同じ大きさ（保存しても大きくならない）', JSON.stringify(d2.nodes.map(n => [n.w, n.h])) === before);
const d3 = { layout: {}, nodes: [{ id: 'z', label: 'a', w: 10, h: 10 }] }; sizeByImportance(d3);
ok('§102 sizing の無い図は触らない', d3.nodes[0].w === 10 && !d3.nodes[0].__tierFont);

// §111 同じ枠の箱は、枠で一番高い重要度に全員そろう。他の枠を丸ごと含む外枠は数えない・主役はそのまま
const d4 = { layout: { algorithm: 'layered', sizing: 'importance' },
  groups: [{ id: 'all', members: ['p', 'q', 'r'] }, { id: 'out', band: 'right', members: ['p', 'q'] }, { id: 'in', band: 'left', members: ['r'] }],
  nodes: [{ id: 'p', label: '付加質量', importance: 2, w: 10, h: 10 }, { id: 'q', label: '漂流力', w: 10, h: 10 },
    { id: 'r', label: '波向き', w: 10, h: 10 }, { id: 's', label: 'model', w: 10, h: 10 }] };
sizeByImportance(d4);
const [p4, q4, r4, s4] = d4.nodes;
ok('§111 同じ枠の箱は枠で一番高い重要度にそろう（重要が 1 つあれば全員重要）', p4.__tierFont === TIER_FONT[2] && q4.__tierFont === TIER_FONT[2] && p4.w === q4.w && p4.h === q4.h, JSON.stringify([p4.__tierFont, q4.__tierFont]));
ok('§111 外枠（他の枠を含む）は数えない・別の枠と主役はそのまま', r4.__tierFont === TIER_FONT[1] && s4.__tierFont === TIER_FONT[3], JSON.stringify([r4.__tierFont, s4.__tierFont]));

let fail = 0;
// §128 枠の無い図（計算フロー）は全員ふつうの大きさ。重要度は縁（__emph）で見せる。中に積む入れ物（主役）はそのまま
const d5 = { layout: { algorithm: 'layered', sizing: 'importance', direction: 'LR' },
  nodes: [{ id: 'f1', label: '格子生成', w: 260, h: 70 }, { id: 'f2', label: '影響係数計算', importance: 2, w: 260, h: 70 },
    { id: 'f3', label: '連立方程式求解', importance: 3, w: 260, h: 70 }, { id: 'f4', label: 'RAO 算出', w: 260, h: 70 }] };
sizeByImportance(d5);
ok('§128 枠の無い図では重要度が違っても同じ字・同じ箱', d5.nodes.every(n => n.__tierFont === TIER_FONT[1] && n.w === d5.nodes[0].w && n.h === d5.nodes[0].h), JSON.stringify(d5.nodes.map(n => [n.__tierFont, n.w, n.h])));
ok('§128 重要度は縁の印（__emph）に残る', d5.nodes.map(n => n.__emph || 0).join() === '0,2,3,0');
sizeByImportance(d5);
ok('§128 当て直しても同じ（印も増えない）', d5.nodes.map(n => n.__emph || 0).join() === '0,2,3,0' && d5.nodes.every(n => n.__tierFont === TIER_FONT[1]));
const d6 = { layout: { algorithm: 'layered', sizing: 'importance' }, nodes: [{ id: 'h', label: 'host', w: 10, h: 10 }, { id: 'k', label: 'kid', inside: 'h', w: 10, h: 10 }] };
sizeByImportance(d6);
ok('§128 枠の無い図でも中に積む入れ物は主役のまま', d6.nodes[0].__tierFont === TIER_FONT[3] && !d6.nodes[0].__emph, JSON.stringify(d6.nodes.map(n => n.__tierFont)));

for (const r of results) { if (!r.pass) fail++; console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra !== '' ? `  (${r.extra})` : ''}`); }
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
