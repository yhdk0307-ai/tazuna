#!/usr/bin/env node
// search_index.test.mjs — MODEL の検索（GRAPH_CONTRACT.md §79）の恒久検証スイート
//
// 使い方: cd tools/diagram_engine && node verification/search_index.test.mjs
// データは架空の小さな箱の一覧。

import { normalizeText, buildSearchIndex, searchIndex } from '../src/search_index.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const ents = [
  { id: 'calc/enthalpy', name: 'エンタルピー計算', props: { nameEn: 'Enthalpy', path: 'calc/steam_table.py', description: '圧力と温度からエンタルピーを求める' } },
  { id: 'calc/turbine', name: 'タービン仕事', props: { nameEn: 'Turbine work', path: 'calc/turbine.py', description: '入口と出口のエンタルピ差から仕事を出す' } },
  { id: 'calc/pump', name: 'ポンプ', tags: ['component'], props: { path: 'calc/pump.py', aliases: ['給水 / feed water', '昇圧'] } },
  { id: 'io/read_mesh', name: 'read_mesh', props: { path: 'io/mesh_reader.py', description: 'Read the hull mesh file' } },
  { id: 'cfg', name: 'ＣＦＧ設定' },
];
const idx = buildSearchIndex(ents);
const ids = q => searchIndex(idx, q).map(h => h.e.id);
const hit = (q, id) => searchIndex(idx, q).find(h => h.e.id === id);

ok('normalize: 全角→半角・大文字→小文字・カタカナ→ひらがな・長音を落とす',
  normalizeText('ＣＦＧ エンタルピー') === 'cfg えんたるぴ', normalizeText('ＣＦＧ エンタルピー'));
ok('ひらがなでカタカナの名前に当たる（長音の有無も吸収）', ids('えんたるぴ')[0] === 'calc/enthalpy', JSON.stringify(ids('えんたるぴ')));
ok('説明だけに当たる箱も出て、どこで当たったかが分かる', hit('えんたるぴ', 'calc/turbine')?.field === 'description'
  && hit('えんたるぴ', 'calc/turbine').snippet.includes('エンタルピ'), JSON.stringify(hit('えんたるぴ', 'calc/turbine')));
ok('名前で当たった箱は説明で当たった箱より上に来る', ids('えんたるぴ').indexOf('calc/enthalpy') < ids('えんたるぴ').indexOf('calc/turbine'));
ok('英名で当たる（大小は無視）', hit('TURBINE', 'calc/turbine')?.field !== undefined && ids('turbine')[0] === 'calc/turbine');
ok('タグで当たる', hit('component', 'calc/pump')?.field === 'tag');
ok('ファイル名で当たる', hit('steam_table', 'calc/enthalpy')?.field === 'file');
ok('打ち間違い 1 字を拾う（置換・脱字・余計な字）',
  ids('turbime').includes('calc/turbine') && ids('turbne').includes('calc/turbine') && ids('turbbine').includes('calc/turbine'),
  JSON.stringify([ids('turbime'), ids('turbne'), ids('turbbine')]));
ok('2 字違いは拾わない', !ids('turbxxe').includes('calc/turbine'), JSON.stringify(ids('turbxxe')));
ok('近い一致は「近い」の印が付き、ちょうどの一致より下に来る', hit('turbime', 'calc/turbine')?.fuzzy === true && hit('turbine', 'calc/turbine')?.fuzzy === false);
ok('2 字以下の語は打ち間違いを拾わない（拾うと何にでも当たる）', !ids('px').length, JSON.stringify(ids('px')));
ok('空白で区切った語は全部当たる箱だけ', JSON.stringify(ids('mesh read')) === JSON.stringify(['io/read_mesh']), JSON.stringify(ids('mesh read')));
ok('全角の打ち込みでも当たる', ids('ｃｆｇ')[0] === 'cfg' && ids('ポンプ')[0] === 'calc/pump');
ok('別名（props.aliases）で当たる。意味検索の代わり', hit('昇圧', 'calc/pump')?.field === 'alias' && hit('feed', 'calc/pump')?.fieldLabel === '別名', JSON.stringify(hit('昇圧', 'calc/pump')));
ok('空の検索は何も返さない', searchIndex(idx, '   ').length === 0);

let fail = 0;
for (const r of results) { console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.pass ? '' : ' — ' + r.extra}`); if (!r.pass) fail++; }
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
