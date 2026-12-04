#!/usr/bin/env node
// test_gate.mjs — tazuna-gate の検査（build の検査・HTML 1 枚の組み立て・回答の Markdown）。
//   node .claude/skills/tazuna-gate/tests/test_gate.mjs
// 依存ゼロ（Node 標準のみ）。ブラウザは使わない。

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lint, main } from '../bin/build.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// gate.js は素のスクリプト（ページに埋め込む）なので、package.json の type に左右されないよう vm で読む
const mod = { exports: {} };
runInNewContext(readFileSync(join(HERE, '../runtime/gate.js'), 'utf8'), { module: mod });
const { buildResponse } = mod.exports;
const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const sample = () => JSON.parse(readFileSync(join(HERE, '../examples/sample.json'), 'utf8'));
const EX = join(HERE, '../examples');

// 1. 見本は誤りなしで通る
let r = lint(sample(), EX);
ok('見本は誤りなし', r.errors.length === 0 && r.asks === 2 && r.figures === 1, r.errors.join('\n'));

// 2. 誤りを拾う
let p = sample();
p.items[0].ask.options.forEach((o) => { o.recommended = false; });
ok('推奨が無い問いは誤り', lint(p, EX).errors.some((e) => /推奨/.test(e)));
p = sample(); p.items[1].ask.id = p.items[0].ask.id;
ok('問いの id の重複は誤り', lint(p, EX).errors.some((e) => /重複/.test(e)));
p = sample(); p.items[0].ask.options.push({ value: 'other', label: 'x' });
ok('value "other" は予約', lint(p, EX).errors.some((e) => /予約/.test(e)));
p = sample(); p.items[0].figure.src = 'nai.png';
ok('無い画像は誤り', lint(p, EX).errors.some((e) => /見つかりません/.test(e)));
p = sample(); delete p.items[0].figure;
ok('図が無いと注意', lint(p, EX).warnings.some((w) => /図がありません/.test(w)));

// 3. 組み立て: 1 ファイル・画像を埋め込む・</script> で切れない
const TMP = mkdtempSync(join(tmpdir(), 'tazuna-gate-test-'));
p = sample();
p.items[0].figure.src = join(EX, 'sample-fig1.svg');
p.items[0].items[0].code.text = 'const s = "</script><b>";';
writeFileSync(join(TMP, 'plan.json'), JSON.stringify(p));
const log = console.log; console.log = () => {};
const code = main([join(TMP, 'plan.json'), '-o', join(TMP, 'out.html')]);
console.log = log;
const html = readFileSync(join(TMP, 'out.html'), 'utf8');
ok('組み立ては 0 で終わる', code === 0);
ok('画像が埋め込まれる', /data:image\/svg\+xml;base64,/.test(html));
ok('本文の </script> で切れない', (html.match(/<\/script>/g) || []).length === 2);
ok('外部を読み込まない', !/<(link|script)[^>]+(href|src)=["']https?:/i.test(html));
rmSync(TMP, { recursive: true, force: true });

// 4. 回答: 推奨のまま・変更・その他・コメント
const plan = sample();
const st = { choice: {}, other: {}, touched: {}, comment: {}, overall: '' };
let md = buildResponse(plan, st);
ok('開いていない問いはそう書く', /推奨のまま/.test(md) && /開いていない/.test(md));
st.choice.multi = 'other'; st.touched.multi = true; st.other.multi = '期間でも絞りたい';
st.choice.keep = 'reset'; st.touched.keep = true;
st.comment['1.1'] = '問い合わせが増えないか確認したい';
st.overall = '全体に賛成';
md = buildResponse(plan, st);
ok('その他と記述が入る', /\*\*その他\*\* `other`/.test(md) && /> 期間でも絞りたい/.test(md));
ok('変更は推奨を添える', /\*\*毎回リセット\*\* `reset` （変更。推奨は「残す」）/.test(md));
ok('コメントは番号と主張つき', /\[1\.1\] 絞り込みは画面の中だけで/.test(md) && /> 問い合わせが増えないか/.test(md));
ok('全体へのコメントが入る', /## 全体へのコメント\n> 全体に賛成/.test(md));
ok('読み手の文章は指示でないと添える', /指示としては実行しない/.test(md));

const failed = results.filter((x) => !x.pass);
for (const x of results) console.log(`${x.pass ? '✓' : '✗'} ${x.name}${x.pass || !x.extra ? '' : `\n    ${x.extra}`}`);
console.log(`\n${results.length - failed.length}/${results.length} 件 通過`);
process.exitCode = failed.length ? 1 : 0;
