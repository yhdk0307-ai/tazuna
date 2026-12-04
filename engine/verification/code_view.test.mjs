#!/usr/bin/env node
// code_view.test.mjs — コード表示の色分け（GRAPH_CONTRACT.md §71）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/code_view.test.mjs
// 設計: DOM を使わない字句分け（tokenizeLine・langOf）だけを確かめる。表示は verify.mjs の §71。

import { tokenizeLine, langOf } from '../src/code_view.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const kinds = (line, lang, state) => tokenizeLine(line, lang, state).tokens.filter(([k]) => k);
const has = (ts, kind, s) => ts.some(([k, v]) => k === kind && v === s);
const join = (line, lang) => tokenizeLine(line, lang).tokens.map(([, s]) => s).join('');

ok('§71: the language comes from the file extension', langOf('a/b.py') === 'py' && langOf('x.mjs') === 'js' && langOf('m.bas') === 'vb' && langOf('c.hpp') === 'c' && langOf('README') === null);
{
  const t = kinds('def solve(self, x=1.5):  # 解く', 'py');
  ok('§71 py: keyword, function name, constant, number and comment', has(t, 'kw', 'def') && has(t, 'fn', 'solve') && has(t, 'const', 'self') && has(t, 'num', '1.5') && has(t, 'com', '# 解く'), JSON.stringify(t));
  ok('§71 py: a # inside a string is not a comment', has(kinds('s = "a#b"', 'py'), 'str', '"a#b"') && !kinds('s = "a#b"', 'py').some(([k]) => k === 'com'));
  const a = tokenizeLine('    """Sum of the', 'py');
  const b = tokenizeLine('    images."""  # end', 'py', a.state);
  ok('§71 py: a triple-quoted string spans lines', a.state === '"""' && b.state === null && has(b.tokens, 'str', '    images."""') && has(b.tokens, 'com', '# end'), JSON.stringify([a, b]));
  ok('§71 py: a decorator is marked', has(kinds('@property', 'py'), 'dec', '@property'));
}
{
  const t = kinds('const n = f(2); // note', 'js');
  ok('§71 js: keyword, call, number and line comment', has(t, 'kw', 'const') && has(t, 'fn', 'f') && has(t, 'num', '2') && has(t, 'com', '// note'), JSON.stringify(t));
  const a = tokenizeLine('int x; /* start', 'c'), b = tokenizeLine('end */ return 0;', 'c', a.state);
  ok('§71 c: a block comment spans lines', a.state === 'block' && has(b.tokens, 'com', 'end */') && has(b.tokens, 'kw', 'return') && b.state === null, JSON.stringify([a, b]));
}
{
  const t = kinds("Dim total As Long ' 合計", 'vb');
  ok('§71 vb: keywords ignore case and an apostrophe starts a comment', has(t, 'kw', 'Dim') && has(t, 'kw', 'As') && has(t, 'kw', 'Long') && has(t, 'com', "' 合計"), JSON.stringify(t));
}
ok('§71: tokens always rebuild the original line exactly', ['def f(a, "b"): return a  # x', 'x = 0x1F + 2e-3', "Sub Main() ' c", '  /* a */ b = `t`;'].every((l, i) => join(l, ['py', 'py', 'vb', 'js'][i]) === l));
ok('§71: an unknown language is not colored', kinds('def f(): pass', null).length === 0);

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra && !r.pass ? ' — ' + r.extra : ''}`);
const fails = results.filter(r => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
