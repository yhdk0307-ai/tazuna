#!/usr/bin/env node
// focus.test.mjs — 連動表示の focus（GRAPH_CONTRACT.md §124）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/focus.test.mjs
// 設計: DOM を使わない純粋な関数（lineRangeOf・focusOfNode・nodesForLine・createFocusBus）だけを確かめる。表示は verify.mjs の §124。

import { lineRangeOf, focusOfNode, nodeForFocus, nodesForLine, createFocusBus } from '../src/focus.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const N = (id, path, line, lineEnd) => ({ id, props: { path, line, ...(lineEnd ? { lineEnd } : {}) } });
const nodes = [
  N('mod', 'a.py', 1, 100), N('cls', 'a.py', 10, 60), N('fn', 'a.py', 20, 30), N('fc1', 'a.py', 22, 24),
  N('dia', 'a.py', 40), N('other', 'b.py', 1, 50), { id: 'nopath', props: {} },
];
const ids = a => a.map(n => n.id).join(',');

ok('§124: the range is line..lineEnd, or one line without lineEnd', JSON.stringify(lineRangeOf(nodes[1])) === '{"path":"a.py","line":10,"lineEnd":60}' && lineRangeOf(nodes[4]).lineEnd === 40 && lineRangeOf(nodes[6]) === null);
ok('§124: a bad lineEnd (before line) falls back to one line', lineRangeOf(N('x', 'a.py', 5, 3)).lineEnd === 5);
ok('§124: focus of a box', JSON.stringify(focusOfNode(nodes[2], 'diagram')) === '{"nodeId":"fn","entityId":null,"path":"a.py","line":20,"lineEnd":30,"from":"diagram"}');
ok('§124: focus of a one-line box has no lineEnd', focusOfNode(nodes[4]).lineEnd === null);
ok('§124: a line gives the boxes that contain it, innermost first', ids(nodesForLine(nodes, 'a.py', 23)) === 'fc1,fn,cls,mod', ids(nodesForLine(nodes, 'a.py', 23)));
ok('§124: only boxes of the same file', ids(nodesForLine(nodes, 'b.py', 23)) === 'other');
ok('§124: a one-line box matches only its own line', ids(nodesForLine(nodes, 'a.py', 40)) === 'dia,cls,mod');
{
  const flat = [N('p', 'c.py', 10), N('q', 'c.py', 20), N('r', 'c.py', 30)];
  ok('§124: without a containing box, the nearest line wins', ids(nodesForLine(flat, 'c.py', 18)) === 'q' && ids(nodesForLine(flat, 'c.py', 15)) === 'p' && ids(nodesForLine(flat, 'c.py', 99)) === 'r');
}
{
  const ns = [{ id: 'v1', entityId: 'E1' }, { id: 'v2', entityId: 'E2' }];
  ok('§125: a focus finds its box by box id, else by ledger id (another diagram)', nodeForFocus(ns, { nodeId: 'v2' })?.id === 'v2' && nodeForFocus(ns, { nodeId: 'x', entityId: 'E1' })?.id === 'v1' && nodeForFocus(ns, { nodeId: 'x' }) === null);
}
ok('§126: nearest:false gives only containing boxes', nodesForLine([N('p', 'c.py', 10)], 'c.py', 15, { nearest: false }).length === 0 && ids(nodesForLine(nodes, 'a.py', 23, { nearest: false })) === 'fc1,fn,cls,mod');
ok('§124: no path or no line gives nothing', nodesForLine(nodes, '', 3).length === 0 && nodesForLine(nodes, 'a.py', 0).length === 0 && nodesForLine(nodes, 'z.py', 3).length === 0);
{
  const bus = createFocusBus('t', () => {});
  const f = bus.publish({ nodeId: 'fn' });
  ok('§124: the bus works without BroadcastChannel and stamps the sender', f.src === bus.id && f.nodeId === 'fn');
  bus.close();
}
if (typeof BroadcastChannel === 'function') {
  const got = [];
  const a = createFocusBus('t2', f => got.push(['a', f.nodeId]));
  const b = createFocusBus('t2', f => got.push(['b', f.nodeId]));
  a.publish({ nodeId: 'x' });
  await new Promise(r => setTimeout(r, 50));
  ok('§124: another window receives the focus, the sender does not', JSON.stringify(got) === '[["b","x"]]', JSON.stringify(got));
  a.close(); b.close();
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra && !r.pass ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
