#!/usr/bin/env node
// externals_bootstrap.test.mjs — bin/bootstrap.mjs の EXTERNALS ステージ（外部サービスの自動発見・
// GRAPH_CONTRACT.md §36 / §22.10）の回帰検証。
//
// 使い方: cd tools/tazuna/engine && node verification/externals_bootstrap.test.mjs
// 依存ゼロ（node:fs / node:path / node:child_process / node:os のみ）。lib/externals_discovery.mjs
// 自体の単体検査は verification/externals_discovery.test.mjs（このファイルは触らない）。ここで見るのは
// 「発見エンジンを bootstrap.mjs の対話がどう使うか」——候補と証拠を見せて、人に選ばせているか。
//
// 守るのは 6 つ:
//  ① 候補が確度で層に分かれ、既定では「高」とカタログ既知だけが提示される
//     （ここでは中確度・カタログ未知の候補を1件混ぜ、それが**出ない**ことを見る）
//  ② 提示に証拠のファイル名と行番号が含まれる（採否を判断する材料が無ければ確定させないのと同じ）
//  ③ 「他にありますか」の問いが必ず出る（候補が0件でも出る——ここが抜けると URL の無いサービスが
//     永久に落ちる）
//  ④ 生成された rules.relations の to が key:... の形で、rules.externals のキーと対応する
//     （書いて終わりにせず、extract を通して実際にエッジになることまで見る）
//  ⑤ 既存の rules.externals にあるキーを二重に足さない（更新モード）
//  ⑥ --yes（非対話・既定値で素通し）で最後まで走り切り、かつ何も勝手に確定しない
//     （既定は「採用しない」——§22 全体の「勝手に確定しない」思想と同じ）

import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE_DIR = join(HERE, '..');
const BOOTSTRAP = join(ENGINE_DIR, 'bin', 'bootstrap.mjs');
const EXTRACT = join(ENGINE_DIR, 'bin', 'extract.mjs');

// 作業場所: 環境変数 DE_SCRATCHPAD があればそこ、無ければ OS の一時フォルダ（どの PC でもそのまま動く）。
const SCRATCHPAD = process.env.DE_SCRATCHPAD && existsSync(process.env.DE_SCRATCHPAD) ? process.env.DE_SCRATCHPAD : tmpdir();
const FIXTURE = join(SCRATCHPAD, 'externals_bootstrap_fixture');
const ZERO_FIXTURE = join(SCRATCHPAD, 'externals_bootstrap_zero_fixture');
const OUTDIR = join(SCRATCHPAD, 'externals_bootstrap_out');

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
// input === null は「答えを流し込まない」（--yes の完全非対話呼び出し）— bootstrap.test.mjs と
// 同じ流儀で stdin を 'ignore' にする（'pipe' のまま空を渡すのとは意味が違う）。
const run = (input, args) => execFileSync('node', args, input === null
  ? { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }
  : { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 30000 });

// ────────────────────────────── 対象リポジトリ ──────────────────────────────
// 証拠を3種類仕込む:
//  - CI の secrets.QIITA_TOKEN（ci-secret・確度 高・カタログ既知）
//  - CI の uses: cloudflare/pages-action（ci-action・確度 高・カタログ既知）
//  - 文書中の URL（doc-url・確度 中・カタログに**無い**ドメイン）→ 既定では隠れるはず
rmSync(FIXTURE, { recursive: true, force: true });
rmSync(ZERO_FIXTURE, { recursive: true, force: true });
rmSync(OUTDIR, { recursive: true, force: true });
mkdirSync(OUTDIR, { recursive: true });
const put = (rel, body) => {
  mkdirSync(dirname(join(FIXTURE, rel)), { recursive: true });
  writeFileSync(join(FIXTURE, rel), body);
};
put('.github/workflows/ci.yml', [
  'name: ci', 'jobs:', '  publish:', '    steps:',
  '      - uses: cloudflare/pages-action@v1',
  '        with:', '          apiToken: ${{ secrets.QIITA_TOKEN }}', '',
].join('\n'));
put('docs/notes.md', ['# Notes', '', 'See https://randomnewsxyz123.co/report for details.', ''].join('\n'));
put('src/index.js', 'export const m = 1;\n');

mkdirSync(join(ZERO_FIXTURE, 'src'), { recursive: true });
writeFileSync(join(ZERO_FIXTURE, 'src', 'index.js'), 'export const m = 1;\n');

// 各ケースで共通の§3b前段（layers確認・§2b INDEXスキップ・S3スコープ確認: .github=n, docs=n,
// src=y+既定4問）をまとめたヘルパ。
const PRE_GLOBALS = ['', '', 'n', 'n', 'y', '', '', '', ''];

// ────────────────────────────── ① 確度の層分け・既定表示 ──────────────────────────────
{
  // qiita/cloudflare を両方見送り、GLOBALS の残りも全部スキップして最後まで走らせる。
  const answers = [
    ...PRE_GLOBALS,
    '',              // visibility: 既定 private
    'n', 'n',        // qiita: 採用しない / cloudflare: 採用しない
    '',              // 「他に」ループ: 終了
    '', '',          // references / CI map: スキップ
    '',              // sourceRoot: スキップ（externals が空なので hrefs は聞かれない）
  ].join('\n') + '\n';
  const rulesA = join(OUTDIR, 'rules_layering.json');
  const log = run(answers, [BOOTSTRAP, FIXTURE, '--preset', 'generic', '--out', rulesA]);

  ok('① the interview reports how many candidates exist vs. how many are shown by default',
    /候補 3 件中 2 件を表示/.test(log), log.split('自動発見:')[1]?.slice(0, 60));

  ok('① only the "high confidence" group is shown here (both discovered services are cataloged and high-weight evidence) — the medium-confidence, non-cataloged host is NOT among them',
    /確度 高（機械可読な証拠あり）\s*── 2 件/.test(log)
    && !/確度 中/.test(log) && !/確度 低/.test(log),
    log.split('外部サービスの自動発見')[1]?.split('他に外部サービス')[0]);

  ok('① the non-cataloged, medium-confidence candidate (a random URL cited in prose) never appears in the interview at all — cataloged+high-confidence is the default filter, not "everything found"',
    !log.includes('randomnewsxyz123.co'), '');

  ok('① both cataloged high-confidence candidates (Qiita via CI secret, Cloudflare via CI action) DO appear, each with its suggested relation',
    /Qiita\s+\[qiita\]\s+→ 提案: publishes/.test(log) && /Cloudflare\s+\[cloudflare\]\s+→ 提案: hostedOn/.test(log),
    log.split('確度 高')[1]?.slice(0, 300));
}

// ────────────────────────────── ② 証拠にファイル名・行番号が付く ──────────────────────────────
{
  const answers = [...PRE_GLOBALS, '', 'n', 'n', '', '', '', ''].join('\n') + '\n';
  const rulesB = join(OUTDIR, 'rules_evidence.json');
  const log = run(answers, [BOOTSTRAP, FIXTURE, '--preset', 'generic', '--out', rulesB]);

  ok('② the CI-secret evidence for Qiita is shown WITH its file and line number, not just a claim',
    /根拠: \.github\/workflows\/ci\.yml:7\s+apiToken: \$\{\{ secrets\.QIITA_TOKEN \}\}/.test(log),
    log.split('Qiita')[1]?.split('\n').slice(0, 3).join('\n'));

  ok('② the CI-action evidence for Cloudflare is shown WITH its file and line number',
    /根拠: \.github\/workflows\/ci\.yml:5\s+- uses: cloudflare\/pages-action@v1/.test(log),
    log.split('Cloudflare')[1]?.split('\n').slice(0, 3).join('\n'));
}

// ────────────────────────────── ③ 「他にありますか」は必ず聞く ──────────────────────────────
{
  // 候補が実在するケース（①②で流用した fixture）でも、候補が0件のケースでも、
  // 同じ問いが必ず出ることを見る。
  const answersWith = [...PRE_GLOBALS, '', 'n', 'n', '', '', '', ''].join('\n') + '\n';
  const rulesC1 = join(OUTDIR, 'rules_ask_with.json');
  const logWith = run(answersWith, [BOOTSTRAP, FIXTURE, '--preset', 'generic', '--out', rulesC1]);
  ok('③ the "are there others?" question is asked even when candidates WERE found and all declined',
    /他に外部サービスはありますか？（無ければ Enter で終了）/.test(logWith), '');

  // --yes（非対話）でも、候補ゼロのプロジェクトでも、この問いの**印字**は必ず起きる
  // （auto では答えられないが、問い自体が省略されてはいけない——省略されると、この機能が
  // 存在すること自体を人が知る機会が無くなる）。
  const rulesC2 = join(OUTDIR, 'rules_ask_zero.json');
  const logZero = run(null, [BOOTSTRAP, ZERO_FIXTURE, '--preset', 'generic', '--yes', '--out', rulesC2]);
  ok('③ the "are there others?" question is printed even with ZERO discovered candidates — this is the only path a URL-less/token-less service (e.g. pixiv, real-repo measurement: 0 URLs, 8 prose mentions) can ever be declared',
    /候補 0 件中 0 件を表示/.test(logZero) && /他に外部サービスはありますか？（無ければ Enter で終了）/.test(logZero),
    logZero.split('自動発見')[1]?.slice(0, 200));
}

// ────────────────────────────── ④ relations の to が key:... で externals と対応する ──────────
{
  const answers = [
    ...PRE_GLOBALS,
    '',                          // visibility
    'y', '', '', '', '', '',     // qiita: 採用する。関係/表示名/公開/説明/カテゴリはすべて既定
    'y', '', '', '', '', '',     // cloudflare: 同上
    '',                          // 「他に」ループ: 終了
    '', '',                      // references / CI map: スキップ
    '',                          // hrefs ループ: 終了（externals が非空になったので聞かれる）
    '',                          // sourceRoot: スキップ
  ].join('\n') + '\n';
  const rulesD = join(OUTDIR, 'rules_relations.json');
  const log = run(answers, [BOOTSTRAP, FIXTURE, '--preset', 'generic', '--out', rulesD]);
  const D = JSON.parse(readFileSync(rulesD, 'utf8'));

  ok('④ accepting a candidate writes rules.externals[key] with baseUrl built from its representative host, and a category defaulted from the catalog (qiita→publishing, cloudflare→hosting)',
    JSON.stringify(D.externals?.qiita) === JSON.stringify({ baseUrl: 'https://qiita.com/', public: true, name: 'Qiita', category: 'publishing' })
    && JSON.stringify(D.externals?.cloudflare) === JSON.stringify({ baseUrl: 'https://cloudflare.com/', public: true, name: 'Cloudflare', category: 'hosting' }),
    JSON.stringify(D.externals));

  const extKeys = new Set(Object.keys(D.externals || {}));
  const toKeyOf = (to) => String(to).split(':')[0];
  ok('④ every auto-discovered relation\'s "to" is shaped "<key>:<something>", and <key> is a real key in rules.externals (so ~ext/<key>/<something> is never dangling)',
    (D.relations || []).length >= 2
    && D.relations.every((r) => /^[a-z0-9_.-]+:.+/.test(r.to) && extKeys.has(toKeyOf(r.to))),
    JSON.stringify((D.relations || []).map((r) => r.to)));

  ok('④ the evidence file used as "match" is the same file the interview showed as evidence — provenance is traceable back to what the human saw',
    (D.relations || []).some((r) => r.match === '.github/workflows/ci.yml' && r.to === 'qiita:qiita.com')
    && (D.relations || []).some((r) => r.match === '.github/workflows/ci.yml' && r.to === 'cloudflare:cloudflare.com'),
    JSON.stringify(D.relations));

  // 書いて終わりにしない — 実際に extract を通し、エッジと公開範囲に反映されることを見る。
  const graphD = join(OUTDIR, 'graph_relations.json');
  execFileSync('node', [EXTRACT, FIXTURE, '--rules', rulesD, '--out', graphD, '--no-descriptions'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const GD = JSON.parse(readFileSync(graphD, 'utf8'));
  ok('④ → extract really turns the auto-written relation into an edge from the evidence file to the external node named "<key>/<host>"',
    GD.graph.edges.some((e) => e.rel === 'publishes' && e.to === '~ext/qiita/qiita.com')
    && GD.graph.edges.some((e) => e.rel === 'hostedOn' && e.to === '~ext/cloudflare/cloudflare.com'),
    JSON.stringify(GD.graph.edges.filter((e) => e.to?.startsWith('~ext/'))));
}

// ────────────────────────────── ⑤ 既存の externals キーは二重に足さない ──────────────────────
{
  const existingRules = {
    scopes: [{ id: 'root', name: 'Root', layer: 'FOUNDATION', include: ['/**'] }],
    summaries: [{ id: 'overview_auto', title: 'Existing', layers: ['FOUNDATION', 'DEVELOPMENT', 'PUBLISH'] }],
    visibility: 'private',
    externals: { qiita: { baseUrl: 'https://qiita.com/', public: true, name: 'Qiita' } },
  };
  const rulesExisting = join(OUTDIR, 'rules_existing.json');
  writeFileSync(rulesExisting, JSON.stringify(existingRules, null, 2) + '\n', 'utf8');

  // 更新モード: 既存の catch-all スコープが全ファイルを覆うので S0-S3 は何も聞かない。
  // §3b は visibility(1) → EXTERNALS 自動発見（Qiita は既に登録済みなので出ないはず。
  // Cloudflare だけ採用する）→「他に」ループ終了 → references/CI map/hrefs/sourceRoot。
  const answers = [
    '',                        // visibility
    'y', '', '', '', '', '',   // cloudflare: 採用する（関係/表示名/公開/説明/カテゴリはすべて既定）
    '',                        // 「他に」ループ: 終了
    '', '',                    // references / CI map: スキップ
    '',                        // hrefs ループ: 終了
    '',                        // sourceRoot: スキップ
  ].join('\n') + '\n';
  const rulesDedup = join(OUTDIR, 'rules_dedup.json');
  const log = run(answers, [BOOTSTRAP, FIXTURE, '--rules', rulesExisting, '--out', rulesDedup]);
  const E = JSON.parse(readFileSync(rulesDedup, 'utf8'));

  ok('⑤ a service already declared in rules.externals is never re-shown as a discovery candidate, even though its evidence is still in the repo',
    !/🔌 Qiita/.test(log) && /候補 3 件中 1 件を表示/.test(log),
    log.split('自動発見')[1]?.slice(0, 120));

  ok('⑤ the pre-existing external is carried through UNCHANGED (byte-identical shape — no category retrofitted onto an entry nobody re-answered), and the newly accepted one is added alongside it with its catalog-defaulted category — nothing is dropped or duplicated',
    JSON.stringify(E.externals?.qiita) === JSON.stringify(existingRules.externals.qiita)
    && JSON.stringify(E.externals?.cloudflare) === JSON.stringify({ baseUrl: 'https://cloudflare.com/', public: true, name: 'Cloudflare', category: 'hosting' })
    && Object.keys(E.externals || {}).length === 2,
    JSON.stringify(E.externals));

  ok('⑤ no duplicate relation was written for Qiita (only one relation total: the freshly-accepted Cloudflare one)',
    (E.relations || []).filter((r) => r.to?.startsWith('qiita:')).length === 0
    && (E.relations || []).filter((r) => r.to?.startsWith('cloudflare:')).length === 1,
    JSON.stringify(E.relations));
}

// ────────────────────────────── ⑥ --yes は最後まで走り、何も勝手に確定しない ──────────────────
{
  const rulesF = join(OUTDIR, 'rules_auto.json');
  const log = run(null, [BOOTSTRAP, FIXTURE, '--preset', 'generic', '--yes', '--out', rulesF]);
  ok('⑥ --yes runs all the way to the end (reaches the final WRITE/VERIFY steps) without hanging on the new questions',
    log.includes('[4/4]') && log.includes('[4b/4]'), '');
  ok('⑥ --yes declines every discovered candidate by default (both show "見送り") — a fully unattended run must not silently commit externals/relations to a private repo\'s rules',
    (log.match(/→ 見送り/g) || []).length === 2, log.match(/→ 見送り/g));

  const F = JSON.parse(readFileSync(rulesF, 'utf8'));
  ok('⑥ consequently rules.externals/rules.relations stay absent — --yes alone never adds a service nobody looked at',
    !('externals' in F) && !('relations' in F), JSON.stringify({ externals: F.externals, relations: F.relations }));
}

// ZERO_FIXTURE（src/index.js 1 件だけ）に対する S1〜S3 の既定応答。実際に対話を流して確かめた
// 順（本ファイルの他のケースは FIXTURE 用の PRE_GLOBALS を使うが、ZERO_FIXTURE は第1階層が
// 違う＝聞かれる内容も違うので専用にする）: 層の確認 → INDEX 文書 → src を scope にするか →
// id → 表示名 → 層（推測できず空で進む） → 説明 → visibility。
const PRE_GLOBALS_ZERO = ['', '', '', '', '', '', '', ''];

// ────────────────────────────── ⑦ カテゴリを聞く（手動追加・既定/上書き/無印） ────────────────
// 2026-09-22 追加。§36 カテゴリ（帯分け＋アイコン）を「他にありますか」の手動追加でも聞くこと、
// 既定がカタログ由来であること、答えを上書きできること、カタログに無い相手は無印（category
// キー自体を書かない）のままでよいことを見る。あわせて §36.11 の「関係を書き出しますか」を
// 断る経路（n）が本当に何も書かないことも見る。
//
// ⚠ カテゴリ・関係の質問は「他にありますか」ループの**直後**ではなく S3b の一番最後
// （sourceRoot の後）にまとめて聞く（bin/bootstrap.mjs 側のコメント参照——直後に聞くと
// 後続の質問が軒並み 1 つずつずれ、bootstrap.test.mjs §22.8 の固定回答列が壊れることを
// 実測で確認したため、設計をそちらへ変更した）。よってこの答え列も「まず手動追加ループを
// 2 件分すべて終える → references/CI マップ/hrefs/sourceRoot を素通りする → 最後に
// 追加した順（x → unknownsvc）でカテゴリ・関係をまとめて聞かれる」という実際の順で書く。
{
  const answers = [
    ...PRE_GLOBALS_ZERO,
    // 手動追加ループ（この時点では id/baseUrl/公開/表示名/説明の 5 問だけ。カテゴリ・関係は無い）
    'x', 'https://x.com/sample_account', 'y', '', '',
    'unknownsvc', 'https://unknownsvc.example/', 'n', '', '',
    '',                          // 「他に」ループ: 終了
    '', '',                      // references / CI map: スキップ
    '',                          // hrefs ループ: 終了（externals が非空になったので聞かれる）
    '',                          // sourceRoot: スキップ
    // ── ここから S3b 最後の締め（manuallyAddedExternals = [x, unknownsvc] の順）──
    'commerce', 'n',             // x: カテゴリ(既定 publishing を上書き) / 関係は書かない
    '', '', '', '',              // unknownsvc: カテゴリ(空のまま) / 関係を書く(既定y) / rel(既定) / from(既定)
  ].join('\n') + '\n';
  const rulesG = join(OUTDIR, 'rules_category_manual.json');
  const log = run(answers, [BOOTSTRAP, ZERO_FIXTURE, '--preset', 'generic', '--out', rulesG]);
  const G = JSON.parse(readFileSync(rulesG, 'utf8'));

  ok('⑦ the manual "any others?" loop now asks for a category too, and an explicit answer overrides the catalog default (x → publishing by default, but "commerce" was typed)',
    G.externals?.x?.category === 'commerce', JSON.stringify(G.externals?.x));

  ok('⑦ a service unknown to the catalog, answered with Enter (no override), gets NO category key at all — the tool never fabricates one',
    !!G.externals?.unknownsvc && !('category' in G.externals.unknownsvc), JSON.stringify(G.externals?.unknownsvc));

  ok('⑦ declining the "add this as a relation?" question (n) writes no relation for that external',
    !(G.relations || []).some((r) => String(r.to).startsWith('x:')), JSON.stringify(G.relations));

  ok('⑦ accepting it with the defaults writes a declared:true relation (rel=publishes, from=".") for the uncataloged service',
    (G.relations || []).some((r) => r.declared === true && r.rel === 'publishes' && r.from === '.' && r.to === 'unknownsvc:unknownsvc.example'),
    JSON.stringify(G.relations));

  // 書いて終わりにしない — extract を通して、証拠ゼロでも実際に「線」になることを見る。
  const graphG = join(OUTDIR, 'graph_category_manual.json');
  execFileSync('node', [EXTRACT, ZERO_FIXTURE, '--rules', rulesG, '--out', graphG, '--no-descriptions'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const GG = JSON.parse(readFileSync(graphG, 'utf8'));

  ok('⑦ declining the relation ("x") leaves it entirely absent from the graph — no ~ext/x node exists (a relation is what materializes the external namespace node)',
    !GG.graph.nodes.some((n) => n.id === '~ext/x'), JSON.stringify(GG.graph.nodes.map((n) => n.id).filter((id) => id.startsWith('~ext/'))));

  const nodeUnknown = GG.graph.nodes.find((n) => n.id === '~ext/unknownsvc');
  // ⚠ bootstrap.mjs の自動 summary（overview_auto）は externals を持つと必ず
  //   externalsLayer（既定=一番上の層。ここでは "PUBLISH"）を全外部ノードへ付ける（applyExternalHrefs
  //   とは無関係な既存の挙動——view 生成時に nodes Map を直接書き換える）。これは今回のカテゴリ
  //   実装より前からある副作用なので、"layer:PUBLISH" が付くこと自体は正常。ここで見たいのは
  //   「カテゴリが無い相手に、カテゴリ由来の layer タグが増えていないか」だけ。
  const categoryLayerTags = ['layer:publishing', 'layer:commerce', 'layer:hosting', 'layer:registry', 'layer:ai', 'layer:identity', 'layer:data', 'layer:reference'];
  ok('⑦ the uncataloged, no-category external still gets its node (via the declared relation) with the unchanged default icon "folder" and no category-derived layer tag',
    !!nodeUnknown && nodeUnknown.icon === 'folder' && !(nodeUnknown.tags || []).some((t) => categoryLayerTags.includes(t)),
    JSON.stringify(nodeUnknown));

  const edgeUnknown = GG.graph.edges.find((e) => e.to === '~ext/unknownsvc/unknownsvc.example');
  ok('⑦ the declared (evidence-free) relation really becomes an edge, and its props.provenance is "human" — distinguishable from evidence-based edges (which carry no props at all)',
    !!edgeUnknown && edgeUnknown.rel === 'publishes' && edgeUnknown.from === '.' && edgeUnknown.props?.provenance === 'human',
    JSON.stringify(edgeUnknown));
}

// ────────────────────────────── ⑧ 証拠ゼロの関係を実データの形で塞ぐ（X/Zenn/YouTube/TikTok の回帰） ──
// 実測 2026-09-22: rg --fixed-strings でリポジトリ全体を走査しても X/Zenn/YouTube/TikTok の URL・
// トークンは 0 件だった（アカウントは実在するが、リポジトリのどこにも書かれていない）。この検査は
// 「他にありますか」の経路で人が答えたときに、①証拠が無くても relations が書かれる ②extract が
// それを本物のエッジにする ③ ~ext/<key> ノードが（証拠が無いのに）ちゃんと生まれ、href が付き、
// カテゴリ由来の icon/layer タグまで付く ④エッジの props.provenance が "human" で来歴が追える、
// の 4 つを実データに近い形（1 サービスだけの最小フィクスチャ）で固定する。
{
  const answers = [
    ...PRE_GLOBALS_ZERO,
    'x', 'https://x.com/sample_account', 'y', '', '',  // 手動追加ループ: id/baseUrl/公開/表示名/説明
    '',                          // 「他に」ループ: 終了
    '', '',                      // references / CI map: スキップ
    '',                          // hrefs ループ: 終了（externals が非空になったので聞かれる）
    '',                          // sourceRoot: スキップ
    // ── S3b 最後の締め（x だけ）: カテゴリ(既定=publishing のまま Enter) / 関係を書き出す(既定y) / rel(既定publishes) / from(既定.)
    '', '', '', '',
  ].join('\n') + '\n';
  const rulesH = join(OUTDIR, 'rules_declared_x.json');
  run(answers, [BOOTSTRAP, ZERO_FIXTURE, '--preset', 'generic', '--out', rulesH]);
  const H = JSON.parse(readFileSync(rulesH, 'utf8'));

  ok('⑧ X (0 evidence in the repo) still gets registered with its catalog-defaulted category "publishing"',
    H.externals?.x?.category === 'publishing', JSON.stringify(H.externals?.x));

  const graphH = join(OUTDIR, 'graph_declared_x.json');
  execFileSync('node', [EXTRACT, ZERO_FIXTURE, '--rules', rulesH, '--out', graphH, '--no-descriptions'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const HH = JSON.parse(readFileSync(graphH, 'utf8'));
  const nsNode = HH.graph.nodes.find((n) => n.id === '~ext/x');
  const edge = HH.graph.edges.find((e) => e.to === '~ext/x/x.com');

  ok('⑧ the namespace node exists despite zero repo evidence (materialized by the declared relation), carries props.href from rules.externals[x].baseUrl unbroken by the category work, and carries the catalog icon/layer tag (broadcast / layer:publishing)',
    !!nsNode && nsNode.props?.href === 'https://x.com/sample_account/' && nsNode.icon === 'broadcast' && (nsNode.tags || []).includes('layer:publishing'),
    JSON.stringify(nsNode));

  ok('⑧ the edge from "." to X is real and marked props.provenance:"human" (not silently dropped, not indistinguishable from an evidence-based edge)',
    !!edge && edge.rel === 'publishes' && edge.from === '.' && edge.props?.provenance === 'human',
    JSON.stringify(edge));
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const fails = results.filter((r) => !r.pass);
console.log(`\n${results.length - fails.length}/${results.length} passed`);
process.exit(fails.length ? 1 : 0);
