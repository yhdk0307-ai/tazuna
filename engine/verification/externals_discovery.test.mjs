#!/usr/bin/env node
// externals_discovery.test.mjs — 外部サービス発見（GRAPH_CONTRACT.md §36）の回帰チェック
//
// 使い方: node verification/externals_discovery.test.mjs
//
// ここに収めるのは**実際に起きた誤りの回帰**。§36 の設計の肝は「使っている」と
// 「言及しただけ」を分けることなので、分け損なった実例をそのまま検査にしてある。
// 合成のフィクスチャで書いてあるのは、ある実リポジトリの中身が変わってもこの検査が壊れないようにするため
// （道具のテストに対象リポジトリの事情を焼き込まない）。

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import {
  discoverExternals, matchesAlias, isIgnoredHost, serviceForHost,
  registrableKey, fileKindOf, EVIDENCE_WEIGHT, CONFIDENCE_OF, EXTERNAL_RELS,
} from '../bin/lib/externals_discovery.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CATALOG = JSON.parse(readFileSync(join(HERE, '..', 'bin', 'rules', 'service_catalog.json'), 'utf8'));

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};

// ─── フィクスチャ ────────────────────────────────────────────────────────
function makeRepo(files) {
  const root = mkdtempSync(join(tmpdir(), 'de-ext-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, body);
  }
  return root;
}
const run = (root, opts = {}) => discoverExternals({ root, catalog: CATALOG, ...opts });
const find = (res, key) => res.candidates.find(c => c.key === key);

// ─── 1. 証拠の強さの順序（§36.3）─────────────────────────────────────────
ok('重み: ci-secret > ci-action > manifest-dep > config-url > doc-url > prose-name',
  EVIDENCE_WEIGHT['ci-secret'] > EVIDENCE_WEIGHT['ci-action']
  && EVIDENCE_WEIGHT['ci-action'] > EVIDENCE_WEIGHT['manifest-dep']
  && EVIDENCE_WEIGHT['manifest-dep'] > EVIDENCE_WEIGHT['config-url']
  && EVIDENCE_WEIGHT['config-url'] > EVIDENCE_WEIGHT['doc-url']
  && EVIDENCE_WEIGHT['doc-url'] > EVIDENCE_WEIGHT['prose-name']);

// 2026-09-21 の実測で直した線引き: config-url は「高」ではない。
// リサーチ元 URL を並べただけの .yaml が『設定ファイル』に見えるため、引用元が
// 軒並み「確度 高・depends」に化けていた（codezine.jp / forbesjapan.com / mit.edu ほか）。
ok('§36.3 「高」は CI と依存マニフェストまで — 設定ファイル中の URL は「高」にしない（引用元が依存に化けた実測の回帰）',
  CONFIDENCE_OF(EVIDENCE_WEIGHT['ci-secret']) === 'high'
  && CONFIDENCE_OF(EVIDENCE_WEIGHT['manifest-dep']) === 'high'
  && CONFIDENCE_OF(EVIDENCE_WEIGHT['config-url']) !== 'high',
  `config-url=${EVIDENCE_WEIGHT['config-url']} → ${CONFIDENCE_OF(EVIDENCE_WEIGHT['config-url'])}`);

// ─── 2. CI の secrets は CI のファイルに限る ─────────────────────────────
{
  const root = makeRepo({
    '.github/workflows/publish.yml': 'jobs:\n  a:\n    steps:\n      - env:\n          T: ${{ secrets.QIITA_TOKEN }}\n',
    'docs/howto.md': 'CI では `secrets.STRIPE_SECRET_KEY` のように書く、という説明。\n',
    'src/notes.js': '// secrets.OPENAI_API_KEY をここに書いてはいけない、という注意書き\n',
  });
  const res = run(root);
  ok('§36.3 secrets.X は .github/workflows でだけ証拠になる（自分のソースやテストの中の同じ字面を最強の証拠にしない）',
    find(res, 'qiita')?.strongestKind === 'ci-secret'
    && !find(res, 'stripe')
    && !find(res, 'openai'),
    `qiita=${find(res, 'qiita')?.strongestKind} stripe=${!!find(res, 'stripe')} openai=${!!find(res, 'openai')}`);
  rmSync(root, { recursive: true, force: true });
}

// ─── 3. ロックファイルは登録所だけ（他人の funding を自分の課金導線にしない）───
{
  const root = makeRepo({
    'package-lock.json': JSON.stringify({
      packages: {
        'node_modules/x': {
          resolved: 'https://registry.npmjs.org/x/-/x-1.0.0.tgz',
          funding: { type: 'patreon', url: 'https://www.patreon.com/someone' },
          homepage: 'https://stripe.com/docs',
        },
      },
    }, null, 2),
  });
  const res = run(root);
  ok('§36.3 ロックファイルからは登録所だけを拾う — 依存パッケージの funding/homepage は拾わない（Patreon を「確度 高の課金導線」と誤認した実測の回帰）',
    find(res, 'npm')?.strongestKind === 'manifest-dep'
    && !find(res, 'patreon')
    && !find(res, 'stripe'),
    `npm=${find(res, 'npm')?.strongestKind} patreon=${!!find(res, 'patreon')} stripe=${!!find(res, 'stripe')}`);
  rmSync(root, { recursive: true, force: true });
}

// ─── 3.5 URL を 1 つも書かない依存マニフェスト（§36.13）─────────────────
// 実測 2026-09-25: ある実リポジトリの tools/<solver>/requirements.txt は capytaine / numpy / scipy /
// numba を固定しているのに PyPI が候補にすら挙がらなかった。ロックファイル経路が拾うのは
// 「ロックファイル中の登録所の URL」で、requirements.txt は名前の列＝URL が 1 行も無い。
{
  const root = makeRepo({
    'tools/solver/requirements.txt': '# BEM\ncapytaine==3.0.0\nnumpy>=2.4\n',
  });
  const res = run(root);
  const py = find(res, 'pypi');
  ok('§36.13 URL を 1 つも書かない依存マニフェストから登録所を拾う（requirements.txt の PyPI が丸ごと落ちた実測の回帰）',
    py && py.strongestKind === 'manifest-dep' && py.confidence === 'high' && py.suggestedRel === 'depends',
    `pypi=${py?.strongestKind}/${py?.confidence}/${py?.suggestedRel}`);
  ok('§36.13 証拠は依存の実行とファイル名を指す（人が現物を見に行ける）',
    py?.evidence?.[0]?.file === 'tools/solver/requirements.txt' && py.evidence[0].line === 2
    && py.evidence[0].text.includes('capytaine==3.0.0'),
    JSON.stringify(py?.evidence?.[0] || null));
  ok('§36.13 依存マニフェストのパッケージ名から別のサービスを推測しない（依存名は第三者の名前の塊）',
    !find(res, 'stripe') && !find(res, 'openai') && res.candidates.length === 1,
    `候補=${res.candidates.map(c => c.key).join(',')}`);
  rmSync(root, { recursive: true, force: true });
}
{
  // 依存が 1 件も無い manifest で依存をでっち上げない（dep 行を必須にする理由）
  const root = makeRepo({
    'requirements.txt': '# まだ何も要らない\n-r other.txt\n',
    'pyproject.toml': '[project]\nname = "x"\n',
    'package.json': JSON.stringify({ name: 'x', dependencies: {} }, null, 2),
  });
  const res = run(root);
  ok('§36.13 依存が空のマニフェストからは登録所を拾わない（雛形だけの pyproject.toml / 空の dependencies）',
    !find(res, 'pypi') && !find(res, 'npm'),
    `pypi=${!!find(res, 'pypi')} npm=${!!find(res, 'npm')}`);
  rmSync(root, { recursive: true, force: true });
}
{
  // カタログの depManifests そのものの健全性（死んだ辞書を置かない）
  const keys = new Set((CATALOG.services || []).map(s => s.key));
  const ms = CATALOG.depManifests || [];
  ok('カタログの depManifests は実在する登録所を指し、file と dep を持つ',
    ms.length > 0 && ms.every(m => m.file && m.dep && keys.has(m.service)),
    `${ms.length} 件`);
  ok('depManifests が指すのは registry: true のサービスだけ（登録所以外を依存マニフェストの行先にしない）',
    ms.every(m => (CATALOG.services || []).find(s => s.key === m.service)?.registry === true));
  ok('depManifests の dep は正規表現として成立する',
    ms.every(m => { try { new RegExp(m.dep); return true; } catch { return false; } }));
}

// ─── 4. URL が 1 件も無いサービスを散文から拾う（この設計の存在理由）───────
{
  const root = makeRepo({
    'docs/plan.md': '# 宣伝計画\n\npixiv に投稿してから TikTok に短尺を上げる。\n',
  });
  const res = run(root);
  const px = find(res, 'pixiv'), tt = find(res, 'tiktok');
  ok('§36.4 URL が 1 件も無いサービスも散文から候補に挙がる（URL 抽出だけの実装では pixiv と TikTok が丸ごと落ちた実測の回帰）',
    px && tt && px.strongestKind === 'prose-name' && tt.strongestKind === 'prose-name',
    `pixiv=${px?.strongestKind} tiktok=${tt?.strongestKind}`);
  ok('§36.4 散文だけの証拠は確度を「低」にする（機械には「使っている」と断定できない）',
    px.confidence === 'low' && tt.confidence === 'low');
  rmSync(root, { recursive: true, force: true });
}

// ─── 5. ありふれた英単語の別名で誤検出しない ─────────────────────────────
{
  const root = makeRepo({
    'settings.yaml': 'labels:\n  - "priority:medium"\nseverity:\n  medium: "中くらい"\n',
    'app.py': 'f = lambda x: x + 1\n',
  });
  const res = run(root);
  ok('§36.4 ありふれた英単語は別名にしない — "priority:medium" や Python の lambda を拾わない（medium を 123 件誤検出した実測の回帰）',
    !find(res, 'medium') && !find(res, 'aws'),
    `medium=${!!find(res, 'medium')} aws=${!!find(res, 'aws')}`);
  rmSync(root, { recursive: true, force: true });
}
ok('§36.4 語の途中に埋もれた一致は別名として数えない（note が notebook に当たらない）',
  matchesAlias('zenn に書く', 'zenn') && !matchesAlias('notebook を開く', 'note'));
ok('§36.4 日本語の別名は語境界が無いので部分一致で見る',
  matchesAlias('はてなブックマークで伸びた', 'はてな'));

// ─── 6. ノイズになるホストを候補にしない ─────────────────────────────────
ok('§36.3 予約 TLD（RFC 6761）は TLD ごと無視する — フィクスチャのホストを個別に列挙しない（elsewhere.test が漏れた実測の回帰）',
  isIgnoredHost('elsewhere.test', CATALOG) && isIgnoredHost('pub.test', CATALOG)
  && isIgnoredHost('anything.invalid', CATALOG) && isIgnoredHost('foo.localhost', CATALOG));
ok('§36.3 語彙・規格のホストは外部サービスではない（SVG の xmlns や JSON-LD の語彙）',
  isIgnoredHost('www.w3.org', CATALOG) && isIgnoredHost('schema.org', CATALOG)
  && isIgnoredHost('json-schema.org', CATALOG));
ok('§36.3 ホストらしくない断片を候補にしない（本文中の "https://..." という書き方の説明から "." を拾った実測の回帰）',
  (() => {
    const root = makeRepo({ 'doc.md': '自動リンクは <https://...> と書く。\n' });
    const res = run(root);
    const bad = res.candidates.filter(c => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(c.key) && c.key !== 'github');
    rmSync(root, { recursive: true, force: true });
    return bad.length === 0;
  })());

// ─── 7. 既にモデル化済みの配信先を二重に候補にしない ─────────────────────
{
  const root = makeRepo({ 'ci.yml': 'url: https://my-site.pages.dev/pub/x\n' });
  const withKnown = run(root, { knownOrigins: ['https://my-site.pages.dev/'] });
  const without = run(root);
  ok('§36.5 rules.externals が既に宣言している配信先は候補から外す（同じ宛先が二重に箱にならない）',
    !withKnown.candidates.some(c => c.hosts.includes('my-site.pages.dev'))
    && without.candidates.some(c => c.hosts.includes('my-site.pages.dev')),
    `known=${withKnown.candidates.length} / unknown=${without.candidates.length}`);
  rmSync(root, { recursive: true, force: true });
}

// ─── 8. 除外されたファイルの名前を出さない（§13/§27）────────────────────
{
  const root = makeRepo({
    'public/a.md': 'https://qiita.com/x\n',
    'secret_dir/b.md': 'https://zenn.dev/y\n',
  });
  const skip = (name, rel, isDir) => rel === 'secret_dir' || rel.startsWith('secret_dir/');
  const res = run(root, { skip });
  const allFiles = res.candidates.flatMap(c => c.evidence.map(e => e.file));
  ok('§13/§27 除外されたファイルは名前も中身も結果に出ない（非公開リポジトリの構造を漏らさない）',
    allFiles.length > 0 && !allFiles.some(f => f.includes('secret_dir')) && !find(res, 'zenn'),
    `files=${[...new Set(allFiles)].join(',')}`);
  rmSync(root, { recursive: true, force: true });
}

// ─── 9. 証拠は人が確かめられる形で返る ───────────────────────────────────
{
  const root = makeRepo({ '.github/workflows/w.yml': 'a\nb\nkey: ${{ secrets.QIITA_TOKEN }}\n' });
  const res = run(root);
  const e = find(res, 'qiita').evidence[0];
  ok('§36.3 証拠はファイル名・行番号・原文の断片を持つ（人が現物を見に行ける＝確定させないための最低条件）',
    e.file === '.github/workflows/w.yml' && e.line === 3 && e.text.includes('QIITA_TOKEN'),
    `${e.file}:${e.line}`);
  rmSync(root, { recursive: true, force: true });
}

// ─── 10. 関係の語彙とカタログの健全性 ────────────────────────────────────
ok('§36.2 関係の語彙は 5 つ（publishes / depends / hostedOn / sellsOn / cites）',
  EXTERNAL_RELS.length === 5 && EXTERNAL_RELS.includes('publishes') && EXTERNAL_RELS.includes('cites')
  && EXTERNAL_RELS.includes('hostedOn') && EXTERNAL_RELS.includes('sellsOn'));
// 向きの検査: 矢印は「このリポジトリ → 外部」に引くので、語もその向きで読めること。
ok('§36.2 関係語は出元→行先の向きで読んで正しい語にする（hosts/sells のような逆に読める語を使わない）',
  !EXTERNAL_RELS.includes('hosts') && !EXTERNAL_RELS.includes('sells'));
ok('カタログの defaultRel はすべて語彙の中にある',
  (CATALOG.services || []).every(s => EXTERNAL_RELS.includes(s.defaultRel)),
  (CATALOG.services || []).filter(s => !EXTERNAL_RELS.includes(s.defaultRel)).map(s => s.key).join(',') || 'すべて適合');
ok('カタログの key は重複しない',
  new Set((CATALOG.services || []).map(s => s.key)).size === (CATALOG.services || []).length);
ok('カタログの各サービスは hosts か aliases か tokens のどれかで拾える（拾えない項目は死んだ辞書）',
  (CATALOG.services || []).every(s => (s.hosts || []).length || (s.aliases || []).length || (s.tokens || []).length));
ok('registry: true の指定があるのは登録所だけ（ロックファイルから拾ってよい相手）',
  (CATALOG.services || []).filter(s => s.registry).every(s => ['npm', 'pypi', 'crates', 'dockerhub'].includes(s.key)));

// ─── 11. ファイル種別の判定 ──────────────────────────────────────────────
ok('ファイル種別: CI / ロックファイル / 文書 / 設定 を分ける',
  fileKindOf('.github/workflows/a.yml', CATALOG) === 'ci'
  && fileKindOf('package-lock.json', CATALOG) === 'lockfile'
  && fileKindOf('docs/a.md', CATALOG) === 'doc'
  && fileKindOf('scripts/a.py', CATALOG) === 'config');
ok('ホストのまとめ方: 2 段 TLD（co.jp 等）を 1 ラベル多く取る',
  registrableKey('a.b.example.co.jp') === 'example.co.jp' && registrableKey('a.b.example.com') === 'example.com');
ok('サブドメインは親サービスに寄せる（pages.dev 配下は Cloudflare）',
  serviceForHost('anything.pages.dev', CATALOG)?.key === 'cloudflare'
  && serviceForHost('api.openai.com', CATALOG)?.key === 'openai');

// ─── 12. カテゴリ（§36 とは別軸。相手の種類→帯分け＋アイコン）の健全性 ─────
// 2026-09-22 追加。カテゴリはこの検査を書く前は存在しなかった（category フィールド自体が
// 無かった）ので、ここに収めた検査は追加前に必ず落ちることを確かめてから書いた
// （TypeError: Cannot read properties of undefined (reading 'length') / find(...) が category
//   を持たない で失敗、等）。
ok('カタログは少なくとも8つの汎用カテゴリを持つ（publishing/commerce/hosting/registry/ai/identity/data/reference）',
  ['publishing', 'commerce', 'hosting', 'registry', 'ai', 'identity', 'data', 'reference']
    .every((k) => (CATALOG.categories || []).some((c) => c.key === k)),
  (CATALOG.categories || []).map((c) => c.key).join(','));
ok('カテゴリの key は重複しない',
  new Set((CATALOG.categories || []).map((c) => c.key)).size === (CATALOG.categories || []).length);
ok('各カテゴリは name・icon・layer を持つ（帯分けとアイコン付けの両方に使うため）',
  (CATALOG.categories || []).every((c) => c.name && c.icon && c.layer),
  JSON.stringify((CATALOG.categories || []).filter((c) => !c.name || !c.icon || !c.layer)));
ok('カタログの各 service の category はカテゴリ表に実在する（無印 null は許容——このリポジトリの棚卸しに無い種類まで無理に割り当てない）',
  (CATALOG.services || []).every((s) => s.category == null || (CATALOG.categories || []).some((c) => c.key === s.category)),
  (CATALOG.services || []).filter((s) => s.category != null && !(CATALOG.categories || []).some((c) => c.key === s.category)).map((s) => s.key).join(','));
ok('カタログの service は原則すべて category を持つ（無印はカタログの死角——今回は identity 以外の 7 カテゴリが全 service をカバーする）',
  (CATALOG.services || []).every((s) => s.category != null),
  (CATALOG.services || []).filter((s) => s.category == null).map((s) => s.key).join(',') || 'すべて適合');

// discoverExternals の候補が category をカタログから引き継ぐこと（§36 の発見エンジン側の検査）。
{
  const root = makeRepo({ 'docs/pay.md': '決済は https://stripe.com/docs を使う。\n' });
  const res = run(root);
  const stripeCat = find(res, 'stripe')?.category;
  rmSync(root, { recursive: true, force: true });
  ok('discoverExternals の候補はカタログの category を引き継ぐ（Stripe → commerce）',
    stripeCat === 'commerce', `stripe.category=${stripeCat}`);
}
{
  // カタログに無いホストは category が null になる（当て推量しない）。
  const root = makeRepo({ 'docs/x.md': 'https://randomnewsxyz123.co/report を見た。\n' });
  const res = run(root);
  const unknown = res.candidates.find((c) => c.key === 'randomnewsxyz123.co');
  rmSync(root, { recursive: true, force: true });
  ok('カタログに無い相手の category は null（当て推量しない）',
    unknown && unknown.category === null, JSON.stringify(unknown));
}

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
