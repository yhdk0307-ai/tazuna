// node .claude/skills/tazuna-explain/tests/test_explain.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, build, planDiagram, parseReply, parseEdit, stats, logPack, mdLite, initScript, nameCards } from '../bin/explain.mjs';
import { checkReport, buildReport, treeDiagram, chartSvg, circled, cardStamps, pageRev } from '../bin/report.mjs';
import { reportToDeck, deckDiff, genOf, tableData, checkShape } from '../bin/deck.mjs';
import { createHash } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'explain-'));
mkdirSync(join(dir, 'box', 'inner'), { recursive: true });
writeFileSync(join(dir, 'box', 'inner', 'a.txt'), 'x');
writeFileSync(join(dir, 'map.json'), JSON.stringify({ project: { id: 'm', entry: 'tree' }, graph: { nodes: [{ id: 'box' }, { id: 'box/inner', parent: 'box' }] }, diagrams: [{ meta: { id: 'tree' }, select: { roots: ['.'], expanded: [] } }] }));
writeFileSync(join(dir, 'shot0.png'), 'x');
writeFileSync(join(dir, 'idea.json'), JSON.stringify({ meta: { id: 'idea' }, nodes: [{ id: 'flow' }] }));
const good = () => ({
  id: 't1', title: '題', plan: { stages: ['一', '二'], now: 1 },
  maps: { repo: { file: 'map.json' }, idea: { file: 'idea.json' } },
  steps: [
    { stage: 'plan', map: 'plan', focus: 's2', text: '今は二つ目です。' },
    { stage: 'map', map: 'repo', view: 'tree', focus: 'box', text: '地図では box です。' },
    { stage: 'abstract', map: 'idea', focus: 'flow', text: '流れはこうです。' },
    { stage: 'concrete', map: 'repo', view: 'tree', focus: 'box/inner', path: 'box/inner/a.txt:1', text: '実物はここです。' },
    { stage: 'summary', map: 'repo', view: 'tree', focus: 'box', text: 'まとめです。' },
  ],
});
const opt = { base: dir, root: dir };
const errs = (s) => check(s, opt).errors;

assert.deepEqual(errs(good()), [], '良い台本は合格');
{ const s = good(); s.steps.splice(3, 1); assert.ok(errs(s).some((e) => /抽象の歩には具体の歩を対で/.test(e)), '抽象の後に具体が無いと落ちる'); }
{ const s = good(); s.steps[3].path = 'box/none'; assert.ok(errs(s).some((e) => /リポジトリに無い/.test(e)), '無いパスは落ちる'); }
{ const s = good(); delete s.steps[3].path; assert.ok(errs(s).some((e) => /path/.test(e)), '具体に path が要る'); }
{ const s = good(); s.steps[1].focus = 'nope'; assert.ok(errs(s).some((e) => /地図 repo に無い/.test(e)), '地図に無い箱は落ちる'); }
{ const s = good(); s.steps.reverse(); assert.ok(errs(s).some((e) => /最初の歩/.test(e)), '最初は plan'); }
{ const s = good(); [s.steps[1], s.steps[2]] = [s.steps[2], s.steps[1]]; assert.ok(errs(s).some((e) => /順番が戻っている|抽象の歩には/.test(e)), '順番が戻ると落ちる'); }
{ const s = good(); s.steps[0].text = 'あ'.repeat(81); assert.ok(errs(s).some((e) => /80 字/.test(e)), '読み上げは 80 字まで'); }
{ const s = good(); s.steps.splice(4, 0, { stage: 'abstract', map: 'idea', focus: 'flow', text: 'もう一つ。' }, { stage: 'concrete', map: 'repo', view: 'tree', focus: 'box', path: 'box', text: '実物。' }); assert.ok(!errs(s).some((e) => /順番|対で/.test(e)), '具体 → 次の抽象は順番としては可'); }

{ const s = good(); s.steps.splice(2, 2, { stage: 'abstract', map: 'idea', focus: 'flow', pair: 'a', text: '一つ目。' }, { stage: 'abstract', map: 'idea', focus: 'flow', pair: 'b', text: '二つ目。' }, { stage: 'concrete', map: 'repo', view: 'tree', focus: 'box', pair: 'a', path: 'box', text: '実物一。' }, { stage: 'concrete', map: 'repo', view: 'tree', focus: 'box/inner', pair: 'b', path: 'box/inner', text: '実物二。' }); assert.deepEqual(errs(s), [], '抽象をまとめ、pair で具体をまとめてよい'); s.steps[4].pair = 'x'; assert.ok(errs(s).some((e) => /対で/.test(e)), 'pair の相手が無いと落ちる'); }
{ const s = good(); const ab = (k) => [{ stage: 'abstract', map: 'idea', focus: 'flow', text: '抽象。' }, { stage: 'concrete', map: 'repo', view: 'tree', focus: 'box', path: 'box', text: '具体。' }]; s.steps.splice(4, 0, ...ab(1), ...ab(2)); assert.ok(errs(s).some((e) => /切り替え/.test(e)), '地図の切り替えが多いと落ちる'); }

// 工程線: now より前は done
const pd = planDiagram({ stages: ['a', 'b', 'c'], now: 1 });
assert.deepEqual(pd.nodes.map((n) => n.props.state), ['done', 'now', 'todo']);

// 組み立て: ページ・工程線・写した地図
const out = join(dir, 'out');
const r = build(good(), { ...opt, out, tool: '../tool/index.html' });
assert.equal(r.built, true);
const html = readFileSync(join(out, 'index.html'), 'utf8');
assert.ok(html.includes('explain-data') && html.includes('../tool/index.html') && html.includes('box/inner/a.txt:1'));
assert.ok(existsSync(join(out, 'plan.json')) && existsSync(join(out, 'map_repo.json')));
{ const s = good(); s.steps.pop(); assert.equal(build(s, { ...opt, out: join(dir, 'bad') }).built, false, '不合格なら組み立てない'); }

// 返事と集計
const rep = parseReply('---\nexplain: t1\nkind: explain\n---\nrating: unclear\nstage: concrete\nheard: 3/5\nseconds: 90\n\n## 直したい所\n- [4 concrete] 行が欲しい\n\n## ひとこと\nなし');
assert.deepEqual([rep.id, rep.rating, rep.stage, rep.pens, rep.seconds], ['t1', 'unclear', 'concrete', 1, 90]);
let log = logPack({ packs: [], ratings: [] }, { id: 't1', check: { errors: 0 } });
log.ratings.push({ ...rep, date: '2026-11-22' });
assert.equal(stats(log).card, false, '1 回ではカードを出さない');
log.ratings.push({ ...rep, date: '2026-11-23' });
const st = stats(log);
assert.equal(st.card, true, '同じ段に 2 回でカード'); assert.equal(st.byStage.concrete, 2); assert.equal(st.passed, 1);
log.last_card = '2026-11-23'; assert.equal(stats(log).card, false, 'カードを出した日より前は数えない');
// 上書きでも「いつ・何回・何を」を残す。--thread・--url を省いた回は前の値を引き継ぐ（2026-12-09 P4）
{
  let lg = logPack({ packs: [{ id: 'p', date: '2026-11-29', thread: 'T', url: 'U' }] }, { id: 'p', thread: '', url: '', note: 'Q1 を足した' }, new Date('2026-12-09T01:00:00Z'));
  let r = lg.packs[0]; assert.deepEqual([r.thread, r.url, r.builds, r.note, r.updated], ['T', 'U', 2, 'Q1 を足した', '2026-12-09T01:00:00.000Z']);
  lg = logPack(lg, { id: 'p', thread: 'T2', url: '' }, new Date('2026-12-09T02:00:00Z')); r = lg.packs[0];
  assert.deepEqual([r.thread, r.url, r.builds, r.note], ['T2', 'U', 3, 'Q1 を足した']);
  assert.equal(logPack({ packs: [] }, { id: 'n' }).packs[0].builds, 1, '初めては 1 回');
}

// ---- 静的なカード型レポート（① 概要 → ② 前提 → ③-1 研究内容 → ③-2 成果物）----
const rpt = () => ({
  id: 'r1', title: '題', plan: { stages: ['一', '二'], now: 0 },
  overview: { background: ['**散っていた**'], purpose: ['1 か所にする'], done: ['作った'] },
  maps: { repo: { file: 'map.json' }, idea: { file: 'idea.json' } },
  premise: [{ title: '構成', figure: { tree: { map: 'repo', root: '.', open: ['box'] }, focus: ['box/inner'] } }],
  findings: [{ title: '流れ', figure: { map: 'idea', focus: ['flow'] } }, { title: '実物', path: 'box/inner/', images: [{ file: 'shot0.png', caption: '実物の画面' }] }],
  results: [{ title: '成果', path: 'box/inner/a.txt', images: [{ file: 'shot0.png', caption: '成果の画面' }] }],
});
const rerr = (s) => checkReport(s, opt).errors;
assert.deepEqual(rerr(rpt()), [], '良いレポートは合格');
{ const s = rpt(); s.overview.background = ['散っていた']; assert.ok(rerr(s).some((e) => /ハイライト/.test(e)), '概要に重要語のハイライトが要る'); }
{ const s = rpt(); s.overview.purpose = ['あ'.repeat(61)]; assert.ok(rerr(s).some((e) => /60 字/.test(e)), '概要は 1 行 60 字まで'); }
{ const s = rpt(); delete s.overview.done; assert.ok(rerr(s).some((e) => /実施内容/.test(e)), '概要は 背景・目的・実施内容の 3 つ'); }
{ const s = rpt(); s.findings.pop(); assert.ok(rerr(s).some((e) => /具体/.test(e)), '抽象の図の後に具体（path）が要る'); }
{ const s = rpt(); s.premise[0].figure.focus = ['nope']; assert.ok(rerr(s).some((e) => /地図 repo に無い/.test(e)), '地図に無い箱は落ちる'); }
{ const s = rpt(); delete s.premise[0].figure; assert.ok(rerr(s).some((e) => /全体像の図/.test(e)), '前提に全体像の図が要る'); }
{ const s = rpt(); s.results[0].path = 'none'; assert.ok(rerr(s).some((e) => /リポジトリに無い/.test(e)), '無いパスは落ちる'); }
{ const t = treeDiagram({ graph: { nodes: [{ id: 'box', parent: '.' }, { id: 'box/inner', parent: 'box' }, { id: 'box/inner/a.txt', parent: 'box/inner' }] } }, { root: '.', open: ['box'] }); assert.deepEqual(t.nodes.map((n) => n.id), ['.', 'box', 'box/inner'], '木はフォルダだけ・開いた所の子まで'); assert.equal(t.edges.length, 2); }
{
  const out2 = join(dir, 'rout');
  const r = await buildReport(rpt(), { ...opt, out: out2, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  assert.ok(r.built, '図エンジンが無くても組み立てる'); assert.ok(r.warnings.some((w) => /図エンジン/.test(w)));
  const h = readFileSync(join(out2, 'index.html'), 'utf8');
  assert.ok(h.includes('<b>散っていた</b>') && h.includes('③-1') && h.includes('box/inner/') && h.includes('class="card'), 'カードとハイライトが出る');
  const bad = rpt(); bad.findings = []; assert.equal((await buildReport(bad, { ...opt, out: join(dir, 'rbad'), mdLite, planDiagram })).built, false, '不合格なら組み立てない');
}

// レポートへの直し（ページの「AI に送る」）
{
  const e = parseEdit('---\nexplain: r1\nkind: explain-edit\n---\n\n# レポートへの直し: 題\n\n## AI に直させる\n- [premise:0 構成] もっと短く\n\n## 並び\n- overview:0 概要\n- premise:1 プロセス\n- premise:0 構成\n\n## 質問\n- [findings:1 ① 依頼の実物] 「宛先ごとのフォルダ」 誰ごと？\n\n## メモ\n- [results:0 地図] 表も見せたい\n\n## 新しいカード\n- [mine:1 after:premise:1] README の例 — 表の 1 行を見せたい\n');
  assert.equal(e.id, 'r1'); assert.equal(e.head, '題', '題の行'); assert.deepEqual(e.regen, [{ key: 'premise:0', title: '構成', text: 'もっと短く' }], 'AI に直させる'); assert.deepEqual(e.order, ['overview:0', 'premise:1', 'premise:0']);
  assert.deepEqual(e.asks, [{ key: 'findings:1', title: '① 依頼の実物', quote: '宛先ごとのフォルダ', q: '誰ごと？' }]);
  assert.deepEqual(e.memos, [{ key: 'results:0', title: '地図', text: '表も見せたい' }]);
  assert.deepEqual(e.added, [{ key: 'mine:1', after: 'premise:1', title: 'README の例', text: '表の 1 行を見せたい' }], '足したカード');
}
// グラフ（chart）: ❶ の印を点に付け、説明文で引く（2026-11-30）
{
  const s = rpt(); delete s.results[0].images; s.results[0].chart = { kind: 'line', x: [1, 2, 3], series: [{ name: '差', y: [3, 1, 0.5] }], ylabel: '差 mm', marks: [{ n: 1, x: 2 }] }; s.results[0].points = ['❶ で 1 mm を切る'];
  assert.deepEqual(rerr(s), [], 'グラフに ❶ を付けて文で引けば合格');
  { const t = JSON.parse(JSON.stringify(s)); t.results[0].points = ['下がる']; assert.ok(rerr(t).some((e) => /❶ を説明文/.test(e)), '印を文で引かないと不合格'); }
  { const t = JSON.parse(JSON.stringify(s)); t.results[0].chart.marks = []; assert.ok(rerr(t).some((e) => /❶ の印（marks）が無い/.test(e)), '印の無いグラフは不合格'); }
  { const t = JSON.parse(JSON.stringify(s)); t.results[0].chart.series[0].y = [1, 2]; assert.ok(rerr(t).some((e) => /y の数/.test(e)), 'x と y の数が違うと不合格'); }
  const svg = chartSvg(s.results[0].chart); assert.ok(svg.startsWith('<svg') && svg.includes('❶') && svg.includes('polyline'), 'グラフは SVG で ❶ が載る');
  assert.ok(chartSvg({ kind: 'bar', x: ['A', 'B'], series: [{ y: [1, 2] }], marks: [{ n: 2, x: 'B' }] }).includes('<rect') , '棒グラフ');
  assert.equal(circled(1) + circled(3) + circled(11), '❶❸⓫');
}
// 画像のカード（images）: 台本のフォルダから見た場所・拡張子・組むと img/ に写る・無ければ警告
{
  writeFileSync(join(dir, 'shot.png'), 'x');
  const s = rpt(); s.results[0].images = [{ file: 'shot.png', caption: 'できた所' }];
  { const t = rpt(); delete t.results[0].images; t.results[0].points = ['言葉の表だけ']; assert.deepEqual(rerr(t), [], '図のないカードはどの段にも置ける（2026-12-12。前は ③ で不合格）'); }
  assert.deepEqual(rerr(s), [], 'images は合格');
  const r = await buildReport(s, { ...opt, out: join(dir, 'rimg'), engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  assert.ok(r.built && existsSync(join(dir, 'rimg', 'img', 'shot.png')), '画像が img/ に写る');
  assert.ok(readFileSync(join(dir, 'rimg', 'index.html'), 'utf8').includes('src="img/shot.png"'), '画像がカードに出る');
  assert.ok(!r.warnings.some((w) => /images/.test(w)), '画像があれば警告なし');
  const b = rpt(); b.results[0].images = [{ file: 'nope.png', caption: 'x' }, { file: 'a.txt' }];
  assert.ok(rerr(b).some((e) => /nope\.png.*無い/.test(e)) && rerr(b).some((e) => /png・jpg/.test(e)), '無い画像・画像でないものは落ちる');
  { const t = rpt(); delete t.findings[1].images; delete t.results[0].images; t.findings[1].figure = { map: 'idea', focus: ['flow'] }; t.results[0].figure = { map: 'idea', focus: ['flow'] }; assert.ok(checkReport(t, opt).warnings.some((w) => /images/.test(w)), '画像のカードが無いと警告'); }
}
// カードの中のアニメ（anim）: 図のあるカードだけ・箱は図に在るもの・読み上げ 80 字
{ const s = rpt(); s.findings[0].anim = [{ focus: ['flow'], say: '流れです。' }]; assert.deepEqual(rerr(s), [], 'anim は合格'); }
{ const s = rpt(); s.findings[0].anim = [{ focus: ['nope'], say: 'x' }]; assert.ok(rerr(s).some((e) => /図に無い/.test(e)), 'anim の箱は図に在るもの'); }
{ const s = rpt(); s.findings[1].anim = [{ focus: [], say: 'x' }]; assert.ok(rerr(s).some((e) => /図（figure）のあるカード/.test(e)), 'anim は図のあるカードだけ'); }
{ const s = rpt(); s.findings[0].anim = [{ focus: ['flow'], say: 'あ'.repeat(81) }]; assert.ok(rerr(s).some((e) => /80 字/.test(e)), 'anim の読み上げは 80 字まで'); }
{ const h = readFileSync(join(dir, 'rout', 'index.html'), 'utf8'); assert.ok(h.includes('data-key="premise:0"') && h.includes("'list'") && h.includes('report-meta') && h.includes('class="grip"') && h.includes('id="addcard"'), '並べ替え・直しの一覧・送る・カードを足す が入る'); }
{ // 説明レポートの直し方は資料のページと同じ（2026-12-12）: 別アプリの名前は出さない・右上の道具・長押し・rev・記録の見出し
  const h = readFileSync(join(dir, 'rout', 'index.html'), 'utf8'); const OLD = '\u8d64\u30da\u30f3';
  assert.ok(!h.includes(OLD), 'ページに人の別アプリの名前（' + OLD + '）が出ない');
  assert.ok(h.includes('💬 付箋') && h.includes('data-role') && h.includes("'直し 0'") && h.includes('tz-tools') && h.includes('tz-panel') && h.includes('AI に送る'), '右上の付箋・直し・一覧・AI に送る');
  assert.ok(!h.includes('id="askbtn"') && !h.includes('class="regen"') && !h.includes('class="pen"') && !h.includes('id="tray"'), '古い赤い質問ボタン・✦・✎・下の盆は無い');
  assert.ok(h.includes('}, 550)') && h.includes("e.pointerType === 'mouse'"), '長押し（550ms）で直す');
  assert.ok(h.includes('レポートへの直し: ') && h.includes('kind: explain-edit'), '記録の題の行は新しい形');
  const meta = JSON.parse(/<script id="report-meta" type="application\/json">([\s\S]*?)<\/script>/.exec(h)[1]);
  assert.match(meta.rev, /^[0-9a-f]{12}$/, 'rev（中身の指紋）が report-meta に入る');
  assert.equal(meta.rev, pageRev(rpt()), '同じ台本なら同じ rev');
  const t = rpt(); t.overview.done = ['**変えた** 実施内容']; assert.notEqual(pageRev(t), meta.rev, '台本の文が変わると rev が変わる');
  assert.ok(!/\b20\d\d-\d\d-\d\dT\d\d:/.test(h), 'HTML に組み立て時刻を入れない');
}
{ // 旧い見出しの記録も読める（語はコード値で書く）
  const OLD = '\u8d64\u30da\u30f3';
  const e = parseEdit('---\nexplain: r1\nkind: explain-edit\n---\n\n# レポートへの' + OLD + ': 題\n\n## 並び\n- a:0 a\n');
  assert.equal(e.head, '題'); assert.deepEqual(e.order, ['a:0']);
  assert.equal(parseReply('---\nexplain: t1\nkind: explain\n---\nrating: good\n\n## ' + OLD + '\n- [1 x] あ\n\n## ひとこと\nなし').pens, 1, '旧い評価の見出しも数える');
}
{ const h = readFileSync(join(dir, 'rout', 'index.html'), 'utf8'); assert.ok(h.includes('id="todeck"') && h.includes('id="deckbox"'), '資料にする が入る'); }
{ const e = parseEdit('---\nexplain: r1\nkind: explain-edit\n---\n\n## 資料にする\n- 社内プレゼン PPTX\n- 論文調 Word\n'); assert.deepEqual(e.deck, ['社内プレゼン PPTX', '論文調 Word'], '資料にするを読む'); }
{ // レポート → deck.json: 主張・柱・根拠・章・スライド・traces
  const { deck, cards } = await reportToDeck(rpt(), { base: dir, root: dir, engineDir: '/nonexistent', planDiagram });
  const ns = deck.graph.nodes; const kinds = (k) => ns.filter((n) => n.props.kind === k);
  assert.equal(deck.project.tazuna.doc_type, 'research'); assert.equal(deck.project.tazuna.stage, 2);
  assert.equal(kinds('claim').length, 1); assert.equal(kinds('pillar').length, cards, 'カード 1 枚 = 柱 1 つ');
  assert.equal(kinds('slide').length, cards + 2, '表紙・概要 ＋ カードごとに 1 枚');
  assert.ok(ns.every((n) => !/\*\*/.test(n.name)), '太字の印は外す');
  const ids = new Set(ns.map((n) => n.id)); assert.equal(ids.size, ns.length, 'id は重ならない');
  assert.ok(deck.graph.edges.every((e) => ids.has(e.from) && ids.has(e.to)), '線の両端がある');
  assert.ok(deck.graph.edges.some((e) => e.rel === 'traces'), '根拠 → スライドの traces');
}
{ // 元のカード: 名前（id）のあるカードから起こしたスライドは props.cards でそのカードを指し、起こした時のハッシュを持つ（cards.json の hash と同じ作り）
  const s = rpt(); s.findings[0].id = 'part-01';
  const { deck } = await reportToDeck(s, { base: dir, root: dir, engineDir: '/nonexistent', planDiagram });
  const withCards = deck.graph.nodes.filter((n) => n.props.cards);
  assert.equal(withCards.length, 1); assert.deepEqual(withCards[0].props.cards, ['part-01']); assert.equal(withCards[0].props.kind, 'slide');
  assert.equal(withCards[0].props.cards_seen['part-01'], createHash('sha1').update(JSON.stringify(s.findings[0])).digest('hex').slice(0, 12));
  const n = { ...withCards[0], props: { ...withCards[0].props } }; const g = genOf(n); n.props.cards_seen = { 'part-01': 'x' };
  assert.equal(genOf(n), g, '写し終えた印を付け直しても、人が直した扱いにしない');
}
{ // 論文型: 要旨・背景・方法・結果・考察。読み上げ（話し言葉）はノートに入れない
  const s = rpt(); s.findings[0].anim = [{ focus: ['flow'], say: 'ここが流れです。' }];
  const { deck } = await reportToDeck(s, { base: dir, root: dir, engineDir: '/nonexistent', planDiagram, chapter: 'paper' });
  const secs = deck.graph.nodes.filter((n) => n.props.kind === 'chapter').map((n) => n.props.section);
  assert.deepEqual(secs, ['表紙', '要旨', '背景', '方法', '結果', '考察'].filter((x) => secs.includes(x)), '論文の章の順');
  assert.equal(deck.project.tazuna.chapter_type, 'paper');
  assert.ok(!deck.graph.nodes.some((n) => /ここが流れ/.test(n.props.notes || '')), '論文に読み上げを入れない');
  await assert.rejects(reportToDeck(rpt(), { base: dir, root: dir, engineDir: '/nonexistent', planDiagram, chapter: 'x' }));
}
{ // 表のあるカード・表だけのカード → 表の部品（三線表）と根拠。形の検査を通る（2026-12-22 別 PC の報告）
  const s = rpt();
  s.results[0].points = ['要点'];
  s.results[0].table = { head: ['項目', '前', '後'], rows: [['速さ', '10 秒', '2 秒'], ['', '20 秒', '3 秒'], ['[量](https://x/)', '1']], caption: '前後の比べ' };
  s.results.push({ title: '表だけ', table: { head: ['軸', '値'], rows: [['a', '1']] } });
  const { deck } = await reportToDeck(s, { base: dir, root: dir, engineDir: '/nonexistent', planDiagram, chapter: 'paper' });
  const tabs = deck.graph.nodes.filter((n) => n.props.part === 'axis_table');
  assert.equal(tabs.length, 2, '表は 2 つとも資料に移る');
  const d = tabs[0].props.data;
  assert.equal(d.label_head, '項目'); assert.deepEqual(d.cols, ['前', '後']); assert.equal(d.rules, 'three');
  assert.deepEqual(d.rows.map((r) => r.label), ['速さ', '速さ', '量'], '空の先頭は前の行を引き継ぐ・リンクは外す');
  assert.deepEqual(d.rows[2].cells, ['1', ''], '足りない升は空で埋める');
  assert.equal(tabs[0].props.figure_type, '表'); assert.equal(tabs[0].name, '前後の比べ');
  const ns = new Map(deck.graph.nodes.map((n) => [n.id, n.props.kind]));
  assert.ok(deck.graph.edges.filter((e) => e.rel === 'traces').every((e) => ns.get(e.from) === 'evidence' && ns.get(e.to) === 'slide'), '柱 → スライドの線は引かない');
  assert.equal(tableData({ head: ['一つ'], rows: [['a']] }), null, '1 列の表は移さない');
  assert.throws(() => checkShape([{ id: 'p', props: { kind: 'pillar' } }, { id: 's', props: { kind: 'slide' } }], [{ id: 'f', rel: 'traces', from: 'p', to: 's' }]), /形の誤り/);
}
// カードの右上（2026-11-30 人）: 更新日時と 🔗（path・links を畳む）。変わったカードだけ日時が進み、最新に印
{
  const out = join(dir, 'rfoot'); const s = rpt(); s.results[0].links = [{ label: '確認ページ', href: 'https://example.com/' }];
  const t0 = new Date('2026-11-30T03:00:00Z'), t1 = new Date('2026-12-01T03:00:00Z');
  mkdirSync(out, { recursive: true }); const a = cardStamps(s, out, t0);
  assert.equal(a.stamps['results:0'], '2026-11-30 12:00', '日本時間');
  writeFileSync(join(out, 'cards.json'), JSON.stringify(a.stampFile));
  const s2 = rpt(); s2.results[0].links = s.results[0].links; s2.results[0].points = ['変えた'];
  const b = cardStamps(s2, out, t1);
  assert.equal(b.stamps['findings:0'], '2026-11-30 12:00', '変わらないカードは前の日時');
  assert.equal(b.stamps['results:0'], '2026-12-01 12:00', '変えたカードは今の日時'); assert.equal(b.newest, '2026-12-01 12:00');
  const r = await buildReport(s, { ...opt, out, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  assert.ok(r.built && /class="cmeta"/.test(html) && /更新 \d\d-\d\d \d\d:\d\d/.test(html) && !/cfoot/.test(html), '右上に更新日時（足は無い）');
  assert.ok(html.includes('href="https://example.com/"') && /<details class="lk"><summary[^>]*>🔗<\/summary><div class="pop">[^]*📁 <code>box\/inner\/a\.txt/.test(html), '🔗 を押すとリンクと場所');
  assert.ok(existsSync(join(out, 'cards.json')), 'cards.json を書く');
}
// 既定は題＋主となる図だけ。根拠と図の説明は「▸ 根拠 N」で開く・番号と種類は tag（2026-12-08 explain_overview_20261208）
{
  const out = join(dir, 'rfold'); const s = rpt();
  s.results[0].chart = { kind: 'bar', x: ['a', 'b'], series: [{ name: 'v', y: [1, 2] }], ylabel: '値 (m)', marks: [{ n: 1, x: 'b', series: 0 }], caption: '❶ 図の説明' }; s.results[0].tag = 'Q7';
  await buildReport(s, { ...opt, out, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  const art = (k) => new RegExp(`<article class="([^"]*)"[^>]*data-key="${k}"[^]*?</article>`).exec(html);
  const r0 = art('results:0');
  assert.ok(r0 && !/\bopen\b/.test(r0[1]) && /class="more"[^>]*aria-expanded="false"/.test(r0[0]) && /<div class="why">/.test(r0[0]), '図のあるカードは根拠を畳む');
  assert.ok(/· Q7</.test(r0[0]), 'tag は左上の小さな字');
  const f0 = art('findings:0'); assert.ok(f0 && /\bopen\b/.test(f0[1]), '図の無いカードは開いたまま');
  assert.ok(html.includes('id="openall"'), '左に「すべて開く」');
}

// ---- 人が直した文（2026-12-04 計画シート report_edit_20261204）----
{
  const { applyEdits, parseEdits, textHash, getPath } = await import('../bin/report.mjs');
  const s = rpt();
  const out = join(dir, 'edit_out'); mkdirSync(out, { recursive: true });
  const r0 = await buildReport(s, { ...opt, out, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  const html0 = readFileSync(join(out, 'index.html'), 'utf8');
  assert.ok(r0.built && /class="ee" data-p="findings\.0\.title" data-src="/.test(html0) && /data-p="overview\.done\.0"/.test(html0), '文に data-p と data-src が付く');
  assert.ok(!/class="regen"/.test(html0) && html0.includes('AI へ（直させる）'), '「AI に直させる」は付箋に畳んだ（カードごとのボタンは無い）');
  const pth = 'overview.purpose.0'; const from = s.overview.purpose[0];
  const md = ['---', 'kind: explain-edit', '---', '', '## 直し', '- ' + JSON.stringify({ p: pth, from, to: '人が直した文' }), '- ' + JSON.stringify({ p: 'overview.done.0', from: 'ちがう元', to: 'x' }), '- 壊れた行', '', '## メモ', '- [a] b'].join('\n');
  const eds = parseEdits(md); assert.equal(eds.length, 2, '壊れた行と他の節は読まない');
  const res = applyEdits(s, eds);
  assert.equal(res.applied.length, 1); assert.equal(res.conflicts.length, 1, '元の文が違うものは衝突として返す');
  assert.equal(getPath(s, pth), '人が直した文'); assert.equal(s.human[pth], textHash('人が直した文'));
  assert.equal(applyEdits(s, [{ p: pth, from, to: '人が直した文' }]).already.length, 1, '二度目は「もう入っている」');
  assert.ok(!checkReport(s, opt).warnings.some((w) => /人の文/.test(w)), '直したままなら警告なし');
  s.overview.purpose[0] = 'AI が書き換えた';
  assert.ok(checkReport(s, opt).warnings.some((w) => /人の文 overview\.purpose\.0 が書き換わっている/.test(w)), 'AI が書き換えたら警告');
  s.overview.purpose[0] = '人が直した文';
  const out2 = join(dir, 'edit_out2'); mkdirSync(out2, { recursive: true });
  await buildReport(s, { ...opt, out: out2, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  assert.ok(/data-p="overview\.purpose\.0" data-src="[^"]*" data-human/.test(readFileSync(join(out2, 'index.html'), 'utf8')), '人の文に data-human（鉛筆印）');
}
// ---- 2026-12-12 別 PC の指摘: show（見せる点）・lead（題の下の結論）・リンク・図の拡大縮小・図のないカード ----
{
  const { safeHref } = await import('../bin/report.mjs');
  const out = join(dir, 'rshow'); const s = rpt();
  s.findings[0].lead = '結論は **1 行** で [詳しい表](https://example.com/a?x=1&y=2) を見る';
  s.findings[0].show = ['見せる点 1 は [相対](../x/index.html) へ', '見せる点 2'];
  s.findings[0].points = ['詳しい説明 1', '詳しい説明 2']; s.findings[0].text = '本文';
  s.findings[1].show = ['実物の要点']; s.findings[1].points = ['実物の詳しい説明'];            // 図のないカード（path と画像だけ）でも畳める
  s.results[0].lead = '危ない [x](javascript:alert(1)) と [y](data:text/html,a) と [z](//evil.example/)';
  s.results[0].points = ['畳まれない（show も fold も無い・図も無い）']; delete s.results[0].images;
  assert.deepEqual(rerr(s), [], 'show・lead を使っても合格');
  await buildReport(s, { ...opt, out, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  const art = (k) => new RegExp(`<article class="([^"]*)"[^>]*data-key="${k}"[^]*?</article>`).exec(html);
  const f0 = art('findings:0'); const f1 = art('findings:1'); const r0 = art('results:0');
  assert.ok(f0 && /<p class="ee lead" data-p="findings\.0\.lead"/.test(f0[0]), '題の下に lead（直せる文）');
  assert.ok(/<a href="https:\/\/example\.com\/a\?x=1&amp;y=2" target="_blank" rel="noopener">詳しい表<\/a>/.test(f0[0]) && /<a href="\.\.\/x\/index\.html"/.test(f0[0]), 'リンクは押せる（http(s) と相対）');
  assert.ok(f0[0].indexOf('class="show"') < f0[0].indexOf('class="more"') && /data-p="findings\.0\.show\.1"/.test(f0[0]), 'show は畳まず、「詳しく」の前に出る');
  assert.ok(!/\bopen\b/.test(f0[1]) && /aria-expanded="false">詳しく 2/.test(f0[0]) && /<div class="why"><ul><li class="ee" data-p="findings\.0\.points\.0"/.test(f0[0]), '詳しい説明（points・text）は畳む');
  assert.ok(f1 && !/\bopen\b/.test(f1[1]) && /class="show"/.test(f1[0]), '図のないカードでも show があれば詳しい説明を畳む');
  assert.ok(r0 && /\bopen\b/.test(r0[1]), 'show も図も無い古い形は今までどおり開いたまま');
  assert.ok(!/href="javascript|href="data:|href="\/\/evil/i.test(html), 'javascript: data: // のリンクは作らない');
  assert.ok(r0[0].includes('[x](javascript:alert(1))'), '危ないリンクは文字のまま出る');
  assert.equal(safeHref('javascript:alert(1)'), null); assert.equal(safeHref(' https://a'), null); assert.equal(safeHref('JaVaScRiPt:x'), null); assert.equal(safeHref('/\\evil'), null);
  assert.equal(safeHref('https://a.example/x'), 'https://a.example/x'); assert.equal(safeHref('a/b.html#c'), 'a/b.html#c');
  assert.ok(/class="zfig"><div class="zbar"[^]*data-z="in"[^]*data-z="out"[^]*data-z="fit"[^]*data-z="one"/.test(html) || !/class="zfig"/.test(html), '図に拡大縮小のボタン（図エンジンが無い環境では図なし）');
  assert.ok(html.includes('.zfig') && html.includes("closest('button[data-z]')"), '拡大縮小のスタイルとスクリプトを埋める');
  // 決定的（時刻などを入れない）
  const out2 = join(dir, 'rshow2'); mkdirSync(out2, { recursive: true }); writeFileSync(join(out2, 'cards.json'), readFileSync(join(out, 'cards.json')));
  await buildReport(s, { ...opt, out: out2, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  assert.equal(readFileSync(join(out2, 'index.html'), 'utf8'), html, '同じ台本は同じページ');
  // 後ろ向きの互換: 新しいキーが無ければ、今までと同じカードの作り（図があれば畳む・図が無ければ開く）
  const old = rpt(); old.findings[0].points = ['p']; old.findings[1].points = ['q'];
  const out3 = join(dir, 'rold'); await buildReport(old, { ...opt, out: out3, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  const h3 = readFileSync(join(out3, 'index.html'), 'utf8');
  assert.ok(!/class="show"|class="ee lead"|>詳しく/.test(h3), '新しいキーが無ければ show・lead・「詳しく」は出ない');
  assert.ok(/aria-expanded="false">根拠 1/.test(h3), '根拠のボタンは今までどおり');
  // fold で決められる・形の検査
  { const t = rpt(); t.findings[0].fold = 'yes'; t.findings[0].show = 'a'; t.findings[0].lead = 3; const e = rerr(t); assert.ok(e.some((x) => /fold/.test(x)) && e.some((x) => /show/.test(x)) && e.some((x) => /lead/.test(x)), 'lead・show・fold の形を検査'); }
  { const t = rpt(); t.findings[1].points = ['a']; t.findings[1].fold = true; const o4 = join(dir, 'rfold2'); await buildReport(t, { ...opt, out: o4, engineDir: join(dir, 'no-engine'), mdLite, planDiagram }); assert.ok(!/\bopen\b/.test(new RegExp('<article class="([^"]*)"[^>]*data-key="findings:1"').exec(readFileSync(join(o4, 'index.html'), 'utf8'))[1]), 'fold: true なら図が無くても畳む'); }
  // 作法の警告は show・lead も見る（リンクの URL の _ は式の疑いにしない）
  const { craftWarnings } = await import('../bin/craft.mjs');
  const w = craftWarnings([{ at: 'c', card: { title: '主題が **1 つ** だと分かった', lead: '[x](https://a.example/a_b_c) を見る', show: ['bulb_L を変えた'] } }], { table: null });
  assert.ok(w.some((x) => x.startsWith('[W_MATH_INLINE]')) && w.length === 1, 'show の添え字は警告・URL の _ は警告しない');
  // deck: show は要点・lead は先頭の結論
  const { deck: dk } = await reportToDeck(s, { base: dir, root: dir, engineDir: '/nonexistent', planDiagram });
  const sl = dk.graph.nodes.find((n) => n.id === 's_f1'); assert.ok(sl && sl.props.lead.startsWith('結論は 1 行') && !sl.props.lead.includes(']('), 'deck: lead が結論・リンクは文字だけ');
}
console.log('ok tazuna-explain');

// 文の作法（RESEARCH.md §10・資料と同じ W_* の規則）と式の組版（2026-12-05 P4 の指摘）
{
  const { craftWarnings, mathInlineHit } = await import('../bin/craft.mjs');
  const { mathHtml, inlineMath } = await import('../bin/math.mjs');
  for (const n of ['cad_kit を使う', 'boat_model と hull_mesh', '`D_over_L` はコード', '$L_{bulb}$ を伸ばす']) assert.equal(mathInlineHit(n), null, n);
  for (const r of ['D_over_L が大きい', 'bulb_L を伸ばす', 'tau_D', 'x^2 に比例']) assert.ok(mathInlineHit(r), r);
  const ws = craftWarnings([{ at: 'c1', card: { title: '結果（2026-12-01）', points: ['bulb_L を変えた', ''], chart: { marks: [{ n: 1 }], caption: '①の区間' } } }], { table: { replace: [{ from: '当てはめ', to: 'フィッティング' }] } });
  for (const code of ['W_TITLE_PAREN', 'W_EMPTY_BULLET', 'W_MATH_INLINE', 'W_MARK_MIX']) assert.ok(ws.some((w) => w.startsWith(`[${code}]`)), code);
  assert.ok(craftWarnings([{ at: 'c2', card: { title: '式', text: '当てはめた' } }], { table: { replace: [{ from: '当てはめ', to: 'フィッティング' }] } }).some((w) => w.startsWith('[W_WORDING]')));
  assert.ok(craftWarnings([{ at: 'c3', card: { title: '図', figure: { caption: 'あ'.repeat(100) } } }], { table: null }).some((w) => w.startsWith('[W_CAPTION_LONG]')));
  assert.equal(craftWarnings([{ at: 'c4', card: { title: '主題が **1 つ** だと分かった', points: ['$D/L$ が大きい'] } }], { table: null }).length, 0);
  // 題は主張の 1 文（2026-12-08 explain_overview_20261208）
  const { titleClaimHit } = await import('../bin/craft.mjs');
  for (const ok of ['人と AI が **同じモデルで船体を設計できる** と確認', '0 次元の浸水面積は **CAD より 14〜20 % 小さい**', '船体を CAD で作り **4 隻とも基準 OK**', '17 部品中 13 部品で形が一致']) assert.equal(titleClaimHit(ok), null, ok);
  for (const ng of ['Q7: 船体の細部を **人と AI で同じ設計に**', '欠けている所 **2 つ**', 'あ'.repeat(41) + 'た']) assert.ok(titleClaimHit(ng), ng);
  assert.ok(craftWarnings([{ at: 'c5', card: { title: '欠けている所 2 つ' } }], { table: null }).some((w) => w.startsWith('[W_TITLE_CLAIM]')));
  assert.equal(mathHtml('L_{bulb}'), '<span class="mth"><i>L</i><sub>bulb</sub></span>');
  assert.ok(mathHtml('D/L').includes('mth-f'));
  assert.ok(inlineMath('値 $x^2$ と $100').includes('<sup>2</sup>') && inlineMath('値 $x^2$ と $100').includes('$100'));
  console.log('ok craft・math');
}
{ // 資料を起こした後は deck.json が正本: 差だけ出し、取り込み直しでは人が直した・足したノードを残す（2026-12-06）
  const mk = (label) => { const n = { id: 's1', label, props: { kind: 'slide' } }; n.props.gen = genOf(n); return n; };
  const prev = { graph: { nodes: [mk('元'), { id: 'h', label: '人が足した', props: { kind: 'point' } }], edges: [{ from: 's1', to: 'h' }] } };
  const next = { graph: { nodes: [mk('レポートで変わった')], edges: [] }, diagrams: [] };
  let d = deckDiff(prev, next); assert.deepEqual(d.changed, ['s1']); assert.deepEqual(d.human, ['h']); assert.equal(d.deck.graph.nodes[0].label, 'レポートで変わった'); assert.equal(d.deck.graph.edges.length, 1);
  prev.graph.nodes[0].label = '人が直した'; d = deckDiff(prev, next); assert.deepEqual(d.edited, ['s1']); assert.equal(d.deck.graph.nodes[0].label, '人が直した');
  console.log('ok deck の差と取り込み直し');
}
{ // 評価に「どこで分からないか」を残す: card・確認問（quiz）・詳しく/リンクを開いた記録（2026-12-13 depth_fit Q2）
  const { quizAnswer } = await import('../bin/report.mjs');
  assert.equal(quizAnswer({ choices: ['あ', 'い'], answer: 'い' }), 1); assert.equal(quizAnswer({ choices: ['あ', 'い'], answer: 0 }), 0); assert.equal(quizAnswer({ choices: ['あ'], answer: 'う' }), -1);
  const q2 = [{ q: '何をした？', choices: ['A', 'B'], answer: 'B' }, { q: '次は？', choices: ['C', 'D', 'E'], answer: 2 }];
  { const s = rpt(); s.quiz = q2; assert.equal(rerr(s).length, 0, '2 問の quiz は通る'); }
  { const s = rpt(); s.quiz = [{ q: 'x', choices: ['a', 'b'], answer: 'z' }, ...q2]; assert.ok(rerr(s).some((e) => /quiz 1: answer/.test(e)), '答えが選択肢に無いと落ちる'); }
  { const s = rpt(); s.quiz = [q2[0]]; assert.ok(checkReport(s, opt).warnings.some((w) => /2〜3 問/.test(w)), '1 問は警告'); }
  const s = rpt(); s.quiz = q2; const out = join(dir, 'rquiz');
  assert.ok((await buildReport(s, { ...opt, out, engineDir: join(dir, 'no-engine'), mdLite, planDiagram })).built);
  const h = readFileSync(join(out, 'index.html'), 'utf8');
  assert.ok(h.includes('id="rcard"') && h.includes('data-a="1"') && h.includes('data-a="2"') && h.includes('name="q1"'), '評価カードにカードの選択と確認問が出る');
  assert.ok(h.includes("'card: '") && h.includes("'quiz: '") && h.includes("'opened: '") && h.includes("'l3: '"), '送る記録に card・quiz・opened・l3 の行');
  const rep = parseReply('---\nexplain: t1\nkind: explain\n---\nrating: unclear\nstage: findings\ncard: findings:1\nquiz: 1/2\nquiz_miss: 2\nopened: findings:0,results:0\nl3: 3\nheard: -\nseconds: 80\n\n## 直したい所\n- なし\n\n## ひとこと\nなし');
  assert.deepEqual([rep.card, rep.quiz, rep.quiz_miss, rep.opened, rep.l3], ['findings:1', { ok: 1, of: 2 }, [2], ['findings:0', 'results:0'], 3]);
  const old = parseReply('---\nexplain: t1\nkind: explain\n---\nrating: good\nstage: -\nheard: -\nseconds: 5\n\n## ひとこと\nなし');
  assert.deepEqual([old.card, old.quiz, old.opened, old.l3], [null, null, null, null], '古い記録は null');
  const st = stats({ packs: [], ratings: [rep, { ...rep, quiz: { ok: 2, of: 2 }, quiz_miss: [], opened: [], l3: 0 }, old] });
  assert.deepEqual([st.byCard, st.quiz, st.qmiss, st.depth], [{ 'findings:1': 2 }, { rated: 2, ok: 3, of: 4 }, { 2: 1 }, { rated: 2, opened: 2, l3: 3 }]);
  console.log('ok 評価の card・quiz・opened・l3');
}

// 表（table）・コードの横に解説（code）・用語のホバー（terms）（2026-12-20 depth_fit Q7 版 E）
{
  writeFileSync(join(dir, 'src.py'), Array.from({ length: 40 }, (_, k) => `x${k + 1} = ${k + 1}`).join('\n'));
  const s = rpt();
  s.terms = { RAO: '波 1 m あたりの揺れ（m/m）' };
  s.findings[0].lead = 'RAO を出す。`RAO` は触らない';
  s.findings.push({ title: '段とファイルの対応を確認', table: { head: ['段', 'ファイル'], rows: [['格子', 'a.py'], ['解く', 'b.py']], hl: [1] } });
  s.findings.push({ title: '解く所は 3 塊と確認', code: { path: 'src.py', from: 1, to: 40, blocks: [{ from: 3, to: 5, label: '条件設定' }, { from: 6, to: 30, label: '行列を組む', note: '長い塊は畳む' }] } });
  assert.deepEqual(rerr(s), [], '表・コード・用語は合格');
  const b1 = structuredClone(s); b1.findings.at(-2).table.rows[0] = ['一つだけ']; assert.ok(rerr(b1).some((e) => /table の 1 行目/.test(e)), '列の数が違う表は不合格');
  const b2 = structuredClone(s); b2.findings.at(-1).code.blocks[1].from = 4; assert.ok(rerr(b2).some((e) => /重なる/.test(e)), '重なる塊は不合格');
  const b3 = structuredClone(s); b3.findings.at(-1).code.to = 99; assert.ok(rerr(b3).some((e) => /ファイルの行/.test(e)), '行の外は不合格');
  const b4 = structuredClone(s); b4.terms = { 無い語: '説明' }; assert.ok(checkReport(b4, opt).warnings.some((w) => /本文に出てこない/.test(w)), '使わない語は警告');
  const r = await buildReport(s, { ...opt, out: join(dir, 'rcode'), engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  assert.ok(r.built);
  const h = readFileSync(join(dir, 'rcode', 'index.html'), 'utf8');
  assert.ok(h.includes('<table class="tb">') && h.includes('<tr class="hl">'), '表が出て強調の行に印');
  assert.ok(h.includes('class="cn"><b>条件設定</b>') && /⋮ \d+ 行/.test(h), 'コードの横に解説・長い塊は畳む');
  assert.ok(h.includes('<span class="term" tabindex="0" data-tip="波 1 m あたりの揺れ（m/m）">RAO</span>'), '用語に印');
  assert.ok(h.includes('<code>RAO</code>'), '<code> の中は触らない');
  console.log('ok 表・コード・用語');
}

// 共通の用語集: tazuna/hub/terms.json → 道具の初期値の順（2026-12-20 他の PC でも）
{
  const { sharedTerms } = await import('../bin/report.mjs');
  assert.ok(Object.keys(sharedTerms(dir).terms).includes('PR'), 'hub の表が無ければ初期値');
  mkdirSync(join(dir, 'tazuna', 'hub'), { recursive: true });
  writeFileSync(join(dir, 'tazuna', 'hub', 'terms.json'), JSON.stringify({ terms: { 共通語: '共通の意味' } }));
  assert.deepEqual(sharedTerms(dir).terms, { 共通語: '共通の意味' }, 'hub の表があればそれ');
  const s = rpt(); s.findings[0].lead = '共通語を使う';
  await buildReport(s, { ...opt, out: join(dir, 'rshared'), engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  assert.ok(readFileSync(join(dir, 'rshared', 'index.html'), 'utf8').includes('data-tip="共通の意味">共通語</span>'), '組むと共通の表が当たる');
  console.log('ok 共通の用語集');
}
// カードは情報の置き場（2026-12-25 計画シート info_ripen）: 名前 id・熟成の印 state・分野の語 topics・付録 appendix・枚数は縛らず重なりを見る
{
  const { titleOverlap, CARD_ID } = await import('../bin/report.mjs');
  assert.ok(CARD_ID.test('part-07') && !CARD_ID.test('PART 07'), 'id の形');
  assert.ok(titleOverlap('監視型の船体は **CFRP が向く**', '監視型の船体は CFRP が向く') === 1 && titleOverlap('船体は CFRP が向く', '市場は 2030 年に倍になる') < 0.3, '題の重なり');
  { const s = rpt(); for (let k = 0; k < 9; k++) s.results.push({ title: `成果 ${'あいうえおかきくけ'[k]} の置き場ができた`, path: 'box' }); assert.ok(!rerr(s).some((e) => /枚まで/.test(e)), '枚数の上限は無い'); }
  { const s = rpt(); s.results.push({ ...s.results[0] }); assert.ok(checkReport(s, opt).warnings.some((w) => /^W_OVERLAP/.test(w)), '同じ題の 2 枚は重なりの警告'); s.results[s.results.length - 1].state = 'old'; assert.ok(!checkReport(s, opt).warnings.some((w) => /^W_OVERLAP/.test(w)), '古いカードは重なりに数えない'); }
  { const s = rpt(); s.findings[0].id = 'a-1'; s.findings[1].id = 'a-1'; assert.ok(rerr(s).some((e) => /id「a-1」/.test(e)), '同じ名前は不合格'); s.findings[1].id = 'A 2'; assert.ok(rerr(s).some((e) => /英小文字/.test(e)), '名前の形'); }
  { const s = rpt(); s.findings[0].id = 'a-1'; assert.ok(checkReport(s, opt).warnings.some((w) => /名前（id）の無いカード/.test(w)), '一部だけ名前があると警告'); }
  { const s = rpt(); s.findings[0].state = 'draft'; assert.ok(rerr(s).some((e) => /state/.test(e)), '知らない印は不合格'); }
  { const s = rpt(); s.findings[0].appendix = [{ label: '表', file: 'appendix/none.md' }]; assert.ok(rerr(s).some((e) => /付録のファイルが見つからない/.test(e)), '無い付録は不合格'); s.findings[0].appendix = [{ label: '表', href: 'javascript:alert(1)' }]; assert.ok(rerr(s).some((e) => /付録の href/.test(e)), '危ない href は不合格'); }
  mkdirSync(join(dir, 'appendix'), { recursive: true });
  writeFileSync(join(dir, 'appendix', 'makers.md'), '# 会社の表\n\n| 会社 | 国 |\n|---|---|\n| A | 日本 |\n');
  writeFileSync(join(dir, 'appendix', 'data.csv'), 'a,b\n1,2\n');
  const s = rpt();
  Object.assign(s.findings[0], { id: 'f-1', topics: ['machine', 'pump'], appendix: [{ label: '会社の表', file: 'appendix/makers.md' }, { label: '元データ', file: 'appendix/data.csv' }, { label: '採点レポート', href: 'https://example.com/doc' }] });
  s.results.push({ id: 'r-memo', state: 'memo', title: 'まだ確かめていない話が 1 つある', path: 'box' }, { id: 'r-old', state: 'old', title: '前の見立ては置き換えた', path: 'box' });
  assert.deepEqual(rerr(s), [], '名前・印・付録つきの台本は合格');
  const out = join(dir, 'rripen');
  await buildReport(s, { ...opt, out, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  assert.ok(html.includes('data-id="f-1"') && html.includes('href="appendix/makers.html"') && html.includes('href="appendix/data.csv"') && html.includes('付録: 採点レポート'), 'カードに名前と付録のリンク');
  assert.ok(html.includes('st-memo') && html.includes('st-old') && html.includes('id="c-r-memo"') && html.includes('メモ・古い 2 枚を出す'), 'メモ・古いは畳んでボタンで出す');
  assert.ok(readFileSync(join(out, 'appendix', 'makers.html'), 'utf8').includes('<table') && existsSync(join(out, 'appendix', 'data.csv')), '付録を置く（md は HTML に）');
  const idx = JSON.parse(readFileSync(join(out, 'cards.json'), 'utf8')).cards;
  assert.deepEqual(idx.map((c) => [c.id, c.state]), [['f-1', 'checked'], ['r-memo', 'memo'], ['r-old', 'old']], '索引に名前のあるカード');
  assert.ok(idx[0].hash && idx[0].updated && idx[0].topics.includes('pump') && idx[0].appendix[0].href === 'appendix/makers.html', '索引にハッシュ・更新・分野・付録');
  { // 付録の md（2026-12-25 v1.89.2）: リンク・番号つき・入れ子・コードの囲み・表の中のリンク
    const h = mdLite('- 親 [出典](https://ex.com/a_(b)?x=1&y=2)\n  - 子 **太字**\n- 次\n\n1. 一\n\n2. 二\n\n```txt\n | 図 <b>\n```\n\n| 名 | 出典 |\n|---|---|\n| A\\|B | [**表**](https://ex.com/t) |\n\n[悪い](javascript:alert(1)) と https://ex.com/raw。');
    assert.ok(h.includes('href="https://ex.com/a_(b)?x=1&amp;y=2" target="_blank" rel="noopener">出典</a>'), 'リンク（URL の中の括弧と &）');
    assert.ok(/<li>親 .*<ul><li>子 <b>太字<\/b><\/li><\/ul><\/li><li>次<\/li>/.test(h), '入れ子の箇条書き');
    assert.ok(h.includes('<ol><li>一</li><li>二</li></ol>'), '空行をはさんだ番号つきも 1 つ');
    assert.ok(h.includes('<pre><code data-lang="txt"> | 図 &lt;b&gt;</code></pre>'), 'コードの囲みは字のまま');
    assert.ok(h.includes('<td>A|B</td>') && h.includes('<b>表</b></a></td>'), '表の中のリンクと太字');
    assert.ok(!/javascript:/i.test(h) && h.includes('>https://ex.com/raw</a>。'), '危ないリンクは外す・裸の URL もリンク');
    assert.ok(mdLite('<!-- 注\n2 行 -->\n本文') === '<p>本文</p>', '書き手向けの注は出さない');
    writeFileSync(join(dir, 'appendix', 'more.md'), '[会社の表](makers.md) [外](other.md)\n\n```mermaid\nflowchart TB\n```\n');
    const t = JSON.parse(JSON.stringify(s)); t.findings[0].appendix.push({ label: '続き', file: 'appendix/more.md' });
    const o = join(dir, 'rripen2'); const b1 = await buildReport(t, { ...opt, out: o, engineDir: join(dir, 'no-engine'), mdLite, planDiagram, back: '../room/?a=1&b=2', backLabel: '入口' });
    const a = readFileSync(join(o, 'appendix', 'more.html'), 'utf8'); assert.ok(a.includes('href="makers.html"') && a.includes('href="other.md"'), '付録どうしのリンクだけ .html へ');
    assert.ok(b1.warnings.some((w) => /mermaid/.test(w)), 'mermaid は警告');
    const b2 = await buildReport(t, { ...opt, out: o, engineDir: join(dir, 'no-engine'), mdLite, planDiagram });
    assert.ok(readFileSync(join(o, 'index.html'), 'utf8').includes('<a class="back" href="../room/?a=1&amp;b=2">← 入口</a>') && b2.warnings.some((w) => /戻り先/.test(w)), '戻り先を付け忘れても前の版から引き継ぐ');
  }
  console.log('ok カードの名前・印・付録・重なり');
}
{
  // 案件を始めるときの台本（2026-12-25）: 検査に通り、名前つきのメモのカードが各節に 1 枚。2 回目は上書きしない
  const d = join(dir, 'newcase'); const r = initScript(d, { title: '汚れの調査', goal: '掃除の周期の目安を知る' });
  const sc = JSON.parse(readFileSync(r.file, 'utf8')); const c = checkReport(sc, { base: d, root: dir });
  assert.ok(r.made && sc.id === 'newcase' && c.errors.length === 0, 'ひな形が検査に通る: ' + c.errors.join('／'));
  assert.deepEqual(['premise', 'findings', 'results'].map((k) => [sc[k][0].id, sc[k][0].state]), [['base-01', 'memo'], ['find-01', 'memo'], ['out-01', 'memo']]);
  assert.ok(existsSync(join(d, 'appendix')) && initScript(d).made === false, '付録の置き場・上書きしない');
  console.log('ok 案件を始めるときの台本');
}
{
  // 今ある台本に名前を付ける: 名前のあるカードは変えず、重ならない番号を振る
  const sc = { premise: [{ title: 'a' }], findings: [{ id: 'find-01', title: 'b' }, { title: 'c' }, { title: 'd' }], results: [{ title: 'e' }] };
  assert.equal(nameCards(sc), 4);
  assert.deepEqual([sc.premise[0].id, ...sc.findings.map((c) => c.id), sc.results[0].id], ['base-01', 'find-01', 'find-02', 'find-03', 'out-01']);
  assert.equal(nameCards(sc), 0); assert.equal(Object.keys(sc.findings[1])[0], 'id');
  console.log('ok 今ある台本に名前を付ける');
}
{
  // 名前・分野の語を付けただけでは更新日時もハッシュも変わらない。中身を直すと変わる
  const d = mkdtempSync(join(tmpdir(), 'stamp-')); const sc = { premise: [], findings: [{ title: 'a', points: ['x'] }], results: [] };
  const s1 = cardStamps(sc, d, new Date('2026-01-01T00:00:00Z')).stampFile; writeFileSync(join(d, 'cards.json'), JSON.stringify(s1));
  const s2 = cardStamps({ ...sc, findings: [{ id: 'find-01', topics: ['pump'], title: 'a', points: ['x'] }] }, d, new Date('2026-02-01T00:00:00Z')).stampFile;
  assert.deepEqual([s2.hash, s2.cards[0].updated], [s1.hash, '2026-01-01 09:00']);
  const s3 = cardStamps({ ...sc, findings: [{ id: 'find-01', title: 'a', points: ['y'] }] }, d, new Date('2026-02-01T00:00:00Z')).stampFile;
  assert.notEqual(s3.cards[0].hash, s2.cards[0].hash); assert.equal(s3.cards[0].updated, '2026-02-01 09:00');
  console.log('ok 名前と分野の語は更新に数えない');
}
