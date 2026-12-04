#!/usr/bin/env node
// lang.test.mjs — §106 表示言語（日本語 ⇄ 英語）の切り出しの検証
// 使い方:  cd tools/diagram_engine && node verification/lang.test.mjs（ブラウザ不要）
import { langText } from '../src/model.js';

const cases = [
  ['構成\nStructure', '構成', 'Structure'],
  ['重力加速度\nGravitational acceleration\nGRAV = 9.80665', '重力加速度\nGRAV = 9.80665', 'Gravitational acceleration\nGRAV = 9.80665'],
  ['↑ 使う側 / user', '↑ 使う側', '↑ user'],
  ['drift_free.py\n中核 / Core', 'drift_free.py\n中核', 'drift_free.py\nCore'],
  ['漂流力 / Drift force — 平均漂流力を求める', '漂流力 — 平均漂流力を求める', 'Drift force — 平均漂流力を求める'],
  ['周波数ごと（呼ぶ側が回す）/ per frequency', '周波数ごと（呼ぶ側が回す）', 'per frequency'],
  ['tools/diagram_engine', 'tools/diagram_engine', 'tools/diagram_engine'],   // 片方しかない語はそのまま
  ['計算する\nfoo_bar(x)', '計算する\nfoo_bar(x)', '計算する\nfoo_bar(x)'],   // コードの行は英語と見なさない
  ['Core', 'Core', 'Core'],
];
let fail = 0;
for (const [src, ja, en] of cases) {
  const gj = langText(src, 'ja'), ge = langText(src, 'en');
  const pass = gj === ja && ge === en;
  if (!pass) fail++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${JSON.stringify(src)}${pass ? '' : `  ja=${JSON.stringify(gj)} en=${JSON.stringify(ge)}`}`);
}
console.log(`\n${cases.length - fail}/${cases.length} passed`);
process.exit(fail ? 1 : 0);
