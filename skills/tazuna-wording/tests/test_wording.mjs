// node .claude/skills/tazuna-wording/tests/test_wording.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, loadTable } from '../bin/wording.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wording-'));
const repoTable = path.join(dir, 'wording.json');
fs.writeFileSync(repoTable, JSON.stringify({ replace: [{ from: '当てはめ', to: '合わせ込み' }, { from: '社内略称', to: '一般名' }] }));
const t = loadTable(repoTable);
assert.equal(t.replace.find((r) => r.from === '当てはめ').to, '合わせ込み', 'リポジトリの表が勝つ');
assert.ok(t.replace.some((r) => r.from === '社内略称'), 'リポジトリの行が足される');
assert.ok(t.readings.some((r) => r.term === 'RMS'), '種の読みが入る');

const f = path.join(dir, 'plot.py');
fs.writeFileSync(f, 'ax.set_title("当てはめの結果")\nax.set_xlabel("高い電流")\n# 「戻らない」でなく「戻りきらない」\n');
const hits = check([dir], t);
assert.deepEqual(hits.map((h) => [h.line, h.from]), [[1, '当てはめ'], [2, '高い電流']], '作図のコードの語を拾い、言い換え済みの行は拾わない');
console.log('✓ test_wording');
