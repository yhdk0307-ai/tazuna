#!/usr/bin/env node
// bootstrap.mjs — 対話で rules.json を作る／更新する（GRAPH_CONTRACT.md §22）
//
// 使い方:
//   node bin/bootstrap.mjs <対象ディレクトリ> --out bin/rules/<名前>.json      # 新規（対話）
//   node bin/bootstrap.mjs <対象ディレクトリ> --rules bin/rules/x.json          # 更新（差分だけ聞く）
//   node bin/bootstrap.mjs <対象ディレクトリ> --preset webapp --yes --out r.json # 非対話（既定を採用）
//   共通: --exclude <glob>（繰り返し可）… 走査の**前に**外す。rules.exclude にも書く（extract も同じ範囲を外す）
//         --next-hint <文>        … 最後の「次にこれを叩くと図ができます」の代わりに出す 1 行（'' なら出さない）。
//                                   この CLI を包む入口（例: repo-map）が、自分の次の手順を案内するときに使う
//
// なぜ CLI か:
//   このツールは「起動時に一度だけ展開するもの」ではなく「**リポジトリのこの部分に適用して**」と
//   いう使い方をする。対象を変えるたびに走るので、配布先の PC でも素で動くこと（Node 標準のみ・
//   依存ゼロ・外部通信ゼロ）が要件。AI がいなくても回る。
//
// 何を作るか:
//   rules.json の `layers`（段の順）・`scopes`（管理対象の区分け）・`summaries`（要約図の宣言）。
//   図そのものは作らない — 図は extract.mjs が rules から生成する（§16）。
//
// 状態遷移（--yes なら全部既定で素通り）:
//   S0  SCAN    対象を走査して第1階層と規模を出す
//   S1  KIND    「どういうものに適用しますか」→ 3 層のプリセットを選ぶ
//   S2  LAYERS  「この 3 層でよいですか」→ 名前を編集できる（**宣言は下から上**）
//   S2b INDEX   「構成要素を一覧している文書はありますか」→ 見出し・表・箇条書きから箱の候補を
//               拾って見せ、選んだものを**複数フォルダにまたがる**スコープにする（新規のみ。§22.7）
//   S3  SCOPES  「中のサブシステムの構成はこれで問題ないですか」→ 採否・名前・層を確認
//   S3b GLOBALS 「線」「配信先」「公開範囲」「実体の開き先」を聞く（すべて空なら書かない。§22.8）。
//               配信先はまず lib/externals_discovery.mjs で証拠つき候補を発見して確度で層に
//               分けて見せ、採否と関係を1件ずつ聞いてから、最後に必ず手動追加も聞く（§22.10）
//   S4  WRITE   rules.json を書き、次に叩くコマンドを出す
//   S4b VERIFY  実際に extract を走らせ、箱の重み・重なり・孤立の警告を見せる（§22.9）
//
// 更新モード（--rules）: S1/S2 は既存を保持し、S2b は行わず（§22.7 の理由）、
// S3 は**既存 scopes に入っていない分だけ**聞く。S3b は既存の宣言を初期値として見せ、
// 増分だけ聞く。

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, basename, resolve, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { globMatch, parseIgnoreFile, isExcluded, isAlwaysSkipped } from './lib/glob.mjs';
import { discoverExternals, EXTERNAL_RELS } from './lib/externals_discovery.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTRACT_PATH = join(HERE, 'extract.mjs');
const CATALOG_PATH = join(HERE, 'rules', 'service_catalog.json');

// ────────────────────────────── §22.1 3 層のプリセット ──────────────────────────────
// **宣言は下から上**（先頭が土台＝2D でも 2.5D/3D でも一番下に来る。§21.6）。
// `hint` は「この名前のフォルダはたぶんこの層」という**対話が見せる初期値**でしかない。
// 当たっているかどうかは人が S3 で確かめる — 当てにいくと、外したときに黙って間違う。
const PRESETS = {
  generic: {
    label: '汎用リポジトリ（ドキュメント・ツール・成果物が同居する）',
    // 第1層は「基盤」＝ここから何かを作るための土台（規範・能力・知識）。
    // GOVERNANCE という名前にしていたが、知識や資料まで入ると規範を指す語では説明できない。
    layers: ['FOUNDATION', 'DEVELOPMENT', 'PUBLISH'],
    hint: {
      FOUNDATION: ['.github', '.claude', '.agents', 'docs', 'knowledge', 'ideas', 'data',
        'CLAUDE.md', 'Makefile', 'scripts', 'ci'],
      PUBLISH: ['public', 'publish', 'site', 'dist', 'pages', 'www', 'release'],
    },
  },
  embedded: {
    label: '組み込みシステム開発',
    layers: ['SOURCES', 'ONTOLOGY', 'APPLICATIONS'],
    hint: {
      SOURCES: ['src', 'lib', 'drivers', 'hal', 'bsp', 'firmware', 'vendor', 'third_party', 'kernel'],
      ONTOLOGY: ['model', 'models', 'schema', 'schemas', 'ontology', 'spec', 'specs', 'interfaces', 'idl'],
      APPLICATIONS: ['app', 'apps', 'application', 'examples', 'demo', 'samples', 'tools'],
    },
  },
  webapp: {
    label: 'Web アプリケーション',
    layers: ['FOUNDATION', 'BACKEND', 'FRONTEND'],
    hint: {
      FOUNDATION: ['.github', 'infra', 'deploy', 'ops', 'config', 'docs', 'scripts', 'ci'],
      BACKEND: ['server', 'api', 'backend', 'services', 'service', 'db', 'database', 'migrations', 'worker'],
      FRONTEND: ['web', 'client', 'frontend', 'ui', 'app', 'public', 'assets', 'static', 'components'],
    },
  },
  custom: { label: '自分で決める', layers: [], hint: {} },
};

const DEFAULT_EXCLUDE = [
  'node_modules', 'dist', 'build', '.venv', '__pycache__', '.git',
  '*.png', '*.jpg', '*.jpeg', '*.gif', '*.webp', '*.pdf', '*.zip', '*.lock',
];

// ────────────────────────────── §22.7 INDEX（構成要素の索引文書）──────────────────────────────
// 開発メモ 項目7・穴1: 「何を 1 つの箱にすべきか」の助けが無い問題。ある実リポジトリで分かった正解は
// 「フォルダではなく、そのプロジェクト自身が持っている索引文書」だった（CLAUDE.md のサブシステム表）。
// フォルダから起草すると KAS のように**フォルダを横断する塊**が箱にならない。
//
// 候補ファイルは存在確認するだけ（中身は見せてから聞く。§22.7 の対話が読む）。
const INDEX_DOC_CANDIDATES = [
  'CLAUDE.md', 'README.md', 'ARCHITECTURE.md',
  'docs/ARCHITECTURE.md', 'docs/README.md', '.github/ARCHITECTURE.md',
];

// 表の行（先頭セルが `**太字**` そのもの）: ある実リポジトリの CLAUDE.md で実測すると、この条件だけで
// サブシステム表の 8 行（KAS/RA/KP/SW/DP/LS/MS/DG）を**ノイズ 0 件**で拾えた
// （表ヘッダ行・他の表は先頭セルが太字ではないため一致しない）。
const TABLE_ROW_RE = /^\s*\|\s*\*\*([^|*]{1,60}?)\*\*\s*\|(.*)$/;
// 定義列挙形の箇条書き（`- **名前**: 説明`）。太字を短く（≤40字）・直後にコロンを要求する
// ことで「文全体を太字にした強調」を除く。⚠ 実測（ある実リポジトリの CLAUDE.md）では該当プロジェクトの
// 実際のサブシステム候補は 0 件（既に表で拾えている）で、拾えるのは無関係な箇条書き 8 件
// （「原則」「目的」等）だった。**それでもノイズとして許容する**——候補は選ばせるだけで
// 確定させないので、拾いすぎても人が選ばなければ実害が無い。逆に見出し（`## X`）は
// 1 文書に平均十数件あり、しかも大半が本文の節見出しでサブシステム名ではなかった
// （実測: ある実リポジトリの CLAUDE.md で 16 件、そのうち箱になり得るのは 0）ので、見出しは拾わない
// （§22.7 の実装判断: 表と箇条書きだけにする）。
const BULLET_RE = /^[-*]\s+\*\*([^*]{1,40}?)\*\*[:：]\s*(.*)$/;

// ────────────────────────────── §22.8 GLOBALS（線・配信先・公開範囲）──────────────────────────
// 開発メモ 項目7・穴2: relations/externals/hrefs/visibility/sourceRoot を一切聞いていない問題。
// CI の配信マップ（配信ワークフローの MAP 行）は「相対パス｜相対パス」の1行1件という
// 素朴な記法が実在する（実測）ので、汎用の行パターンとして自動検出を試す。
// ⚠ 1 ファイルに複数の配信先（例: MAP_B と MAP_A）が同じ記法で混在していると、
//    この単純な「ファイル全体を 1 つの配信先に割り当てる」検出では正しく分けられない
//    （そのリポジトリ自身がそうで、3 つの外部ノードへ手で 3 規則に分けている）。だから検出できても
//    必ず注意書きを出す（自動化の限界を隠さない。§30 の作業規律5「検査の前提を疑う」と同じ姿勢）。
const PUBLISH_MAP_LINE_RE = /^\s*([A-Za-z0-9_./-]+)\|([A-Za-z0-9_./-]+)\s*$/;

// ────────────────────────────── 走査 ──────────────────────────────
// extract.mjs の走査とは別実装（あちらは CLI で import できない）。ここで要るのは
// 「第1階層ごとに何ファイルあるか」だけなので、素朴な数え上げで足りる。
// ⚠ ただし**除外は extract と 1 文字も違ってはいけない**。違うと、対話が「ここをスコープに
//    しますか」と聞いたフォルダを extract が 1 件も出さない、という食い違いになる。
//    実際、最初の実装は .gitignore を読んでいなくて `scratchpad/`（追跡外）をスコープ候補に
//    出した。rules.exclude と .gitignore の両方を、同じ bin/lib/glob.mjs で当てる。
function makeSkip(root, exclude) {
  const ignores = [];
  for (const f of ['.gitignore', '.ignore']) {
    const p = join(root, f);
    if (existsSync(p)) { try { ignores.push(...parseIgnoreFile(readFileSync(p, 'utf8'))); } catch { /* 読めなければ無視 */ } }
  }
  return (name, rel, isDir) => isAlwaysSkipped(name)
    || exclude.some(p => globMatch(p, rel, isDir)) || isExcluded(rel, isDir, ignores);
}

function scan(root, skip) {
  const counts = new Map();   // 第1階層の名前 → { files, dirs, isDir }
  let total = 0;
  const walk = (abs, rel, top) => {
    let entries;
    try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip(e.name, r, e.isDirectory())) continue;
      const t = top || e.name;
      if (!counts.has(t)) counts.set(t, { files: 0, dirs: 0, isDir: false });
      if (e.isDirectory()) {
        counts.get(t).dirs++;
        if (!top) counts.get(t).isDir = true;
        walk(join(abs, e.name), r, t);
      } else {
        counts.get(t).files++;
        total++;
      }
    }
  };
  walk(root, '', null);
  return { counts, total };
}

// ────────────────────────────── §22.7 索引文書の走査 ──────────────────────────────
function findIndexDocCandidates(root) {
  return INDEX_DOC_CANDIDATES.filter((p) => existsSync(join(root, p)));
}

// テキストから箱の候補を拾う。**確定させない**——拾えた根拠（行番号・原文の断片）を
// 呼び出し側が人に見せ、選ばせる（タスク指示の「勝手に確定しない」）。
function extractIndexCandidates(text) {
  const out = [];
  const seen = new Set();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = TABLE_ROW_RE.exec(line);
    const b = !t ? BULLET_RE.exec(line) : null;
    const m = t || b;
    if (!m) continue;
    const name = m[1].trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    // 根拠として見せる断片: 表なら行全体、箇条書きなら説明の頭
    const snippet = (t ? line : (m[2] || '')).trim().replace(/\s+/g, ' ').slice(0, 80);
    out.push({ name, snippet, line: i + 1, source: t ? 'table' : 'bullet' });
  }
  return out;
}

// ────────────────────────────── 対話 ──────────────────────────────
// ⚠ `rl.question` を素で使ってはいけない。**パイプで流し込むと入力を取りこぼす**:
//   非 TTY の readline は行を一気に line イベントで吐くので、1 問目が解決してから 2 問目を
//   登録するまでの間に流れた行が**聞き手なしで捨てられる**。実際、2 問目で無限に待って
//   「unsettled top-level await」で落ちた。asyncIterator は行をキューに溜めるので取りこぼさない。
// EOF に達したら以後は既定値を返す（短いパイプでも止まらずに最後まで走る）。
function makeAsk(auto) {
  if (auto) return { ask: async (_q, def) => def, close: () => {} };
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  const lines = rl[Symbol.asyncIterator]();
  let eof = false;
  return {
    ask: async (q, def) => {
      const prompt = `${q}${def !== undefined && def !== '' ? ` [${def}]` : ''}: `;
      process.stdout.write(prompt);
      if (eof) { process.stdout.write(`${def ?? ''}\n`); return def; }
      const { value, done } = await lines.next();
      if (done) { eof = true; process.stdout.write(`${def ?? ''}\n`); return def; }
      const a = String(value).trim();
      if (!process.stdin.isTTY) process.stdout.write(`${a || (def ?? '')}\n`);
      return a === '' ? def : a;
    },
    close: () => rl.close(),
  };
}

const say = (...a) => console.log(...a);
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
// §22.10 EXTERNALS: 証拠の原文断片（externals_discovery.mjs の evidence.text）をそのまま
// relations[].pattern に使うための正規表現エスケープ。原文は一般のテキストなので `.` `*` 等の
// 正規表現特殊文字を含みうる——エスケープを忘れると「証拠として見せた行」と「実際に当たる行」が
// ずれる（後者が広すぎたり、正規表現エラーで一致しなくなったりする）。
const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ────────────────────────────── §22.7 宣言順の検査 ──────────────────────────────
// 開発メモ 項目7・穴1 の警告部分: 「宣言順が効く（先に当たったスコープが勝つ）。子を親より
// 先に宣言する必要がある場面を対話が自動で処理するか、人に警告すること」。§22.6（1フォルダの
// 分割）は分割した子を必ず親の前に push するので自動で満たすが、§22.7（索引文書から複数の
// フォルダにまたがるスコープを作る）は人が include を手で書くため、範囲が入れ子でも
// 宣言順が逆になりうる。ここは**自動で並べ替えない**——include が文字列 glob なので
// 「本当に包含関係か」は簡易な前方一致でしか判定できず、誤って並べ替えると意図と違う
// スコープに実ファイルが吸われる。だから警告に留める（人が判断する）。
function includeBase(glob) {
  return String(glob).replace(/^\//, '').replace(/\/\*\*$/, '').replace(/\/\*$/, '').replace(/\*$/, '');
}
function checkScopeOrder(scopes) {
  const warnings = [];
  for (let i = 0; i < scopes.length; i++) {
    for (let j = i + 1; j < scopes.length; j++) {
      const a = scopes[i], b = scopes[j];
      for (const ga of a.include || []) {
        const ba = includeBase(ga);
        if (!ba) continue;
        for (const gb of b.include || []) {
          const bb = includeBase(gb);
          if (!bb || bb === ba) continue;
          if (bb.startsWith(`${ba}/`)) {
            warnings.push(`'${b.id}' (${gb}) は '${a.id}' (${ga}) の内側ですが、宣言が後です。`
              + `先に当たったスコープが勝つので、このままでは '${b.id}' に入るはずのファイルが '${a.id}' に吸われます — `
              + `scopes 配列で '${b.id}' を '${a.id}' より前へ動かしてください。`);
          }
        }
      }
    }
  }
  return warnings;
}

function parseArgs(argv) {
  const args = { root: null, rules: null, out: null, preset: null, yes: false, title: null, exclude: [], nextHint: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rules') args.rules = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--preset') args.preset = argv[++i];
    else if (a === '--title') args.title = argv[++i];
    else if (a === '--yes' || a === '-y') args.yes = true;
    // 包む側（例: repo-map）が「このリポジトリの中身ではないもの」（配った道具・書き出した図）を
    // **走査の前に**外すための口。後から rules を書き換えて外すと、走査はそれを数えたまま
    // スコープ候補（中身が道具だけの箱）を出してしまい、包む側がそれを消して回る羽目になる。
    else if (a === '--exclude') { const v = argv[++i]; if (v) args.exclude.push(v); }
    else if (a === '--next-hint') args.nextHint = argv[++i] ?? '';
    else if (!a.startsWith('-') && !args.root) args.root = a;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.root) {
    say('使い方: node bin/bootstrap.mjs <対象ディレクトリ> [--rules 既存.json] [--out 出力.json] [--preset generic|embedded|webapp|custom] [--yes] [--exclude <glob>]... [--next-hint <文>]');
    process.exit(2);
  }
  const root = resolve(args.root);
  if (!existsSync(root)) { say(`対象が見つかりません: ${root}`); process.exit(2); }

  const existing = args.rules && existsSync(args.rules)
    ? JSON.parse(readFileSync(args.rules, 'utf8')) : null;
  const updating = !!existing;
  const out = args.out || args.rules;
  if (!out) { say('--out（新規）か --rules（更新）のどちらかが要ります'); process.exit(2); }

  const { ask, close } = makeAsk(args.yes);
  const baseExclude = (existing && Array.isArray(existing.exclude) && existing.exclude.length)
    ? existing.exclude : DEFAULT_EXCLUDE;
  // --exclude は既存（または既定）の後ろへ足す。既にあるものは重ねない＝更新で何度流しても増えない
  const exclude = [...baseExclude, ...args.exclude.filter((p, i, a) => !baseExclude.includes(p) && a.indexOf(p) === i)];

  try {
    // ── S0 SCAN ───────────────────────────────────────────────────────────────
    say(`\n[1/4] 走査: ${root}`);
    const skipForScan = makeSkip(root, exclude);
    if (args.exclude.length) say(`  除外（--exclude）: ${args.exclude.join(', ')}`);
    const { counts, total } = scan(root, skipForScan);
    const tops = [...counts.entries()]
      .map(([name, c]) => ({ name, ...c }))
      .sort((a, b) => b.files - a.files || (a.name < b.name ? -1 : 1));
    say(`  ファイル ${total} 件・第1階層 ${tops.length} 件`);
    for (const t of tops.slice(0, 20)) say(`    ${t.isDir ? '📁' : '📄'} ${t.name.padEnd(28)} ${String(t.files).padStart(5)} files`);
    if (tops.length > 20) say(`    … 他 ${tops.length - 20} 件`);
    if (!total) { say('  走査できるファイルがありません（exclude が広すぎる可能性）'); process.exit(1); }

    // ── S1 KIND / S2 LAYERS ───────────────────────────────────────────────────
    let layers;
    let summary = existing?.summaries?.[0] || null;
    if (updating && Array.isArray(summary?.layers) && summary.layers.length) {
      layers = summary.layers.slice();
      say(`\n[2/4] 段: 既存の宣言をそのまま使います — ${layers.join(' → ')}（下から上）`);
    } else {
      say('\n[2/4] どういうものに適用しますか？');
      const keys = Object.keys(PRESETS);
      keys.forEach((k, i) => say(`  ${i + 1}) ${PRESETS[k].label}${PRESETS[k].layers.length ? `  — ${PRESETS[k].layers.join(' / ')}` : ''}`));
      let key = args.preset && PRESETS[args.preset] ? args.preset : null;
      if (!key) {
        const pick = await ask('  番号', '1');
        key = keys[Math.max(0, Math.min(keys.length - 1, Number(pick) - 1))] || 'generic';
      }
      layers = PRESETS[key].layers.slice();
      if (!layers.length) {
        const s = await ask('  段の名前を下から上の順にカンマ区切りで', 'FOUNDATION,DEVELOPMENT,PUBLISH');
        layers = String(s).split(',').map(x => x.trim()).filter(Boolean);
      } else {
        say(`\n  この 3 層でよいですか？（**下から上**。先頭が土台で、2D でも 2.5D/3D でも一番下に来ます）`);
        layers.forEach((l, i) => say(`    第${i + 1}層  ${l}`));
        const s = await ask('  変えるならカンマ区切りで（そのままなら Enter）', layers.join(','));
        layers = String(s).split(',').map(x => x.trim()).filter(Boolean);
      }
      if (layers.length < 2) { say('  段は 2 つ以上必要です'); process.exit(2); }
    }
    const presetKey = args.preset && PRESETS[args.preset] ? args.preset
      : (Object.keys(PRESETS).find(k => PRESETS[k].layers.join() === layers.join()) || 'custom');
    const hints = PRESETS[presetKey]?.hint || {};
    // §22.5 層の推測は**当たったかどうかを区別して返す**。
    // ⚠ 以前は外したときも黙って第2層を返していた。新規プロジェクトで試したら `build/` が
    //    DEVELOPMENT に入り、**PUBLISH の段が空のまま**図ができた — 推測が外れたことが
    //    どこにも出ないので、人は直す機会すら持てなかった。
    //    当たったときだけ既定として出し、外したときは既定を出さずに必ず選ばせる。
    const guessLayer = (name) => {
      for (const [l, names] of Object.entries(hints)) if (names.includes(name)) return { layer: l, sure: true };
      return { layer: layers[Math.min(1, layers.length - 1)], sure: false };
    };
    const unsure = [];   // --yes のときは聞けないので、最後にまとめて警告する
    // §3 SCOPES より前に宣言する: §2b INDEX がここへ**先に**（子として）押し込むので、
    // 後段のフォルダ由来のスコープ（親の受け皿になりがち）は自動的に宣言順で後ろに来る
    // （§22.7 の宣言順の懸念を、この配置そのもので解消する。人手の並べ替えは要らない）。
    const scopes = updating ? (existing.scopes || []).map(s => ({ ...s })) : [];

    // 層を 1 つ選ばせる（フォルダのスコープでも、§22.7 の索引文書由来のスコープでも共通）。
    // `hintName` はヒント辞書と突き合わせる名前（フォルダ名、または索引文書の候補名）。
    const pickLayer = async (hintName) => {
      const g = guessLayer(hintName);
      if (g.sure) {
        const a = await ask(`      どの層？ (${layers.join(' / ')})`, g.layer);
        return layers.includes(a) ? a : g.layer;
      }
      // 推測できていない。**既定を出さずに必ず選ばせる**（既定を出すと当たったように見える）。
      say(`      ⚠ フォルダ名からは層を推測できませんでした`);
      let a = await ask(`      どの層ですか？ ${layers.map((l, i) => `${i + 1}=${l}`).join(' / ')}`, '');
      if (/^\d+$/.test(a)) a = layers[Math.max(0, Math.min(layers.length - 1, Number(a) - 1))];
      if (layers.includes(a)) return a;
      unsure.push(`${hintName} → ${g.layer}`);
      return g.layer;
    };

    // 1 つのスコープを聞き取る（第1階層でも、そこから切り出した子でも同じ手順）。
    const askScope = async (path, idDef, nameDef, include) => {
      const id = slug(await ask('      id（チャットから指すときの名前・英小文字）', idDef));
      const name = await ask('      表示名（英語）', nameDef);
      const layer = await pickLayer(path.split('/').pop());
      const desc = await ask('      説明（日本語で可・空でも可）', '');
      const sc = { id, name, layer, include: [include] };
      if (desc) sc.description = desc;
      return sc;
    };

    // ── S2b INDEX（§22.7）──────────────────────────────────────────────────────
    // 開発メモ 項目7・穴1。**更新モードでは行わない**: 索引文書由来のスコープは
    // include が複数フォルダにまたがりうるため、宣言順（このスコープを先に push すること）で
    // 正しさが決まる。既存 rules に対する更新で末尾に追記すると、既存の親スコープより
    // 後ろに来て子が親へ吸われる事故になりうる。新規ブートストラップだけの機能にして、
    // 更新で足したいときは手で `scopes` の並びを編集してもらう（§22.7 の判断）。
    let indexDocPath = null;   // §3b GLOBALS の references 規則の既定値として使い回す
    if (!updating) {
      say('\n[2b/4] このプロジェクトの構成要素（サブシステム）を一覧している文書はありますか？');
      const found = findIndexDocCandidates(root);
      say(found.length ? `  見つかりました: ${found.join(', ')}` : '  README.md / CLAUDE.md / ARCHITECTURE.md は見つかりませんでした');
      const docPath = await ask('  文書のパス（無ければ Enter でスキップ）', found[0] || '');
      const docAbs = docPath ? join(root, docPath) : null;
      if (docAbs && existsSync(docAbs)) {
        indexDocPath = docPath;
        const text = readFileSync(docAbs, 'utf8');
        const candidates = extractIndexCandidates(text);
        if (!candidates.length) {
          say('  この文書から箱の候補を拾えませんでした（表の行「| **名前** | … |」・箇条書き「- **名前**: …」のどちらの形式にも合いませんでした）');
        } else {
          say(`\n  ${docPath} から ${candidates.length} 件の候補を拾いました（根拠つき・まだ何も確定していません）:`);
          candidates.forEach((c, i) => say(`    ${String(i + 1).padStart(2)}) ${c.name.padEnd(20)} — "${c.snippet}"  (L${c.line})`));
          const pick = await ask('\n  箱にするものを選んでください（番号をカンマ区切り・無ければ Enter でスキップ）', '');
          const idxs = String(pick).split(',').map(s => Number(s.trim()) - 1).filter(i => Number.isInteger(i) && i >= 0 && i < candidates.length);
          for (const i of idxs) {
            const c = candidates[i];
            say(`\n  📄 ${c.name}  （出典: ${docPath} L${c.line}）`);
            const id = slug(await ask('      id（チャットから指すときの名前・英小文字）', slug(c.name)));
            const name = await ask('      表示名（英語）', c.name);
            const layer = await pickLayer(c.name);
            // §22.7: サブシステムはフォルダ横断になりうる（ある利用側の KAS = docs_kb/ + ideas/ +
            // out/portfolio/）。1 つの箱に複数の include を割り当てられるよう、
            // カンマ区切りで複数パスを聞く。
            const incRaw = await ask('      include（このスコープに入れるフォルダ/ファイルの glob。複数はカンマ区切り。例: /docs_kb/**, /ideas/**）', '');
            const include = String(incRaw).split(',').map(s => s.trim()).filter(Boolean);
            if (!include.length) { say('      ⚠ include が空なので見送ります'); continue; }
            const desc = await ask('      説明（日本語で可・空でも可）', '');
            const sc = { id, name, layer, include };
            if (desc) sc.description = desc;
            scopes.push(sc);
            say(`      → scope '${id}' を追加（include=${JSON.stringify(include)}）`);
          }
        }
      } else if (docPath) {
        say(`  ⚠ 見つかりません: ${docPath}（スキップします）`);
      }
    }

    // 第1階層フォルダの直下（第2階層）を、ファイル数つきで数える
    const childrenOf = (topName) => {
      const out = [];
      let es; try { es = readdirSync(join(root, topName), { withFileTypes: true }); } catch { return out; }
      for (const e of es.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!e.isDirectory()) continue;
        const rel = `${topName}/${e.name}`;
        if (skipForScan(e.name, rel, true)) continue;
        let n = 0;
        const walk = (a, r) => {
          let xs; try { xs = readdirSync(a, { withFileTypes: true }); } catch { return; }
          for (const x of xs) {
            const rr = `${r}/${x.name}`;
            if (skipForScan(x.name, rr, x.isDirectory())) continue;
            if (x.isDirectory()) walk(join(a, x.name), rr); else n++;
          }
        };
        walk(join(root, rel), rel);
        out.push({ name: e.name, files: n });
      }
      return out.sort((a, b) => b.files - a.files || a.name.localeCompare(b.name));
    };

    // ── S3 SCOPES ─────────────────────────────────────────────────────────────
    // その第1階層のうち、既に scopes（更新モードの既存分・§22.7 の索引文書由来の分）の
    // include に当たるファイルを数える。
    // ⚠ **割合を丸めて見せてはいけない**。473 件中 472 件が当たっている状態を「100%」と
    //    表示して、同じ画面で「スコープにしますか」と聞いていた（ある実リポジトリで実際に出た）。
    //    当たっていない実物を数件そのまま出すほうが、人は判断できる。
    const coverage = (topName, isDir) => {
      const misses = [];
      let hit = 0, all = 0;
      const covered = r => scopes.some(s => (s.include || []).some(p => globMatch(p, r, false)));
      const walk = (a, rel) => {
        let es; try { es = readdirSync(a, { withFileTypes: true }); } catch { return; }
        for (const e of es.sort((x, y) => x.name.localeCompare(y.name))) {
          const r = `${rel}/${e.name}`;
          if (skipForScan(e.name, r, e.isDirectory())) continue;
          if (e.isDirectory()) walk(join(a, e.name), r);
          else { all++; if (covered(r)) hit++; else if (misses.length < 40) misses.push(r); }
        }
      };
      if (isDir) walk(join(root, topName), topName);
      else { all = 1; if (covered(topName)) hit = 1; else misses.push(topName); }
      return { hit, all, misses, full: all > 0 && hit === all };
    };

    say(`\n[3/4] 中のサブシステムの構成です。これで問題ないですか？`);
    if (updating) say('  （更新モード: 既存のスコープに入っていないものだけ聞きます）');
    else if (scopes.length) say(`  （§2b で ${scopes.length} 件のスコープを先に置きました。入っていない分だけ聞きます）`);
    let asked = 0, added = 0;
    for (const t of tops) {
      if (t.files === 0) continue;                   // 空フォルダは聞かない
      const cov = scopes.length ? coverage(t.name, t.isDir) : null;
      if (cov?.full) continue;                       // 全部いずれかのスコープに入っている
      asked++;
      say(`\n  ${t.isDir ? '📁' : '📄'} ${t.name}  ${t.files} file(s)`);
      if (cov && cov.hit) {
        // 「ほぼ入っている」ときは**入っていない実物**を見せる。新しいスコープを足すより、
        // 既存スコープの include を伸ばすのが正解であることが多い。
        say(`    既存スコープに入っていないのは ${cov.all - cov.hit}/${cov.all} 件:`);
        for (const m of cov.misses.slice(0, 6)) say(`      - ${m}`);
        if (cov.misses.length > 6) say(`      … 他 ${cov.misses.length - 6} 件`);
      }
      // 既定は「フォルダなら採る・直下の単体ファイルなら採らない」。
      // ⚠ 最初は「3 ファイル未満は採らない」にしていたが、これは間違いだった:
      //    docs/（2 件）や workers/（2 件）のような**構造としては一人前の第1階層**が
      //    --yes で黙って落ちた。第1階層のフォルダは大きさに関係なく構造の単位で、
      //    小さいのは「まだ育っていない」だけ。逆に直下の単体ファイル（README.md・
      //    .gitignore など）はサブシステムではないので既定で見送る。
      // 既に一部が既存スコープに入っているなら、既定は「採らない」。
      // ⚠ ここを一律 y にしていたとき、ある実リポジトリで **473 件中 472 件が既存スコープに入っている
      //    `outputs` を丸ごと新しいスコープにしてしまった**（--yes で）。ほぼ入っている塊の
      //    正解はたいてい「既存スコープの include を伸ばす」であって、重なる箱を足すことではない。
      const takeDef = (t.isDir && !(cov && cov.hit)) ? 'y' : 'n';
      const take = String(await ask('    スコープにしますか (y/n)', takeDef)).toLowerCase();
      if (!take.startsWith('y')) continue;
      added++;

      // §22.6 1 つのフォルダを複数のスコープに割る。
      // ⚠ 以前は「第1階層 1 つ＝スコープ 1 つ」しか作れなかった。ある実リポジトリの第1層は
      //    `.claude/skills/**` を `.claude/**` から切り出しているが、その形は対話から
      //    出てこず、rules を手で書くしかなかった。
      //    切り出した子は**親より先に**宣言する（スコープは宣言順で最初に当たったものが勝つので、
      //    親の `/X/**` が先に来ると子が丸ごと飲み込まれる）。親は残りの受け皿として後ろに置く。
      let picked = [];
      if (t.isDir) {
        const kids = childrenOf(t.name).filter(k => k.files > 0);
        if (kids.length >= 2) {
          say(`    中に ${kids.length} 個あります: ${kids.slice(0, 8).map(k => `${k.name}(${k.files})`).join(' ')}${kids.length > 8 ? ' …' : ''}`);
          const sp = String(await ask('    別々のスコープに分けたいものはありますか（名前をカンマ区切り・無ければ Enter）', '')).trim();
          if (sp) {
            const want = sp.split(',').map(s => s.trim()).filter(Boolean);
            picked = kids.filter(k => want.includes(k.name));
            const miss = want.filter(w => !kids.some(k => k.name === w));
            if (miss.length) say(`    ⚠ 見つからないので無視します: ${miss.join(', ')}`);
          }
        }
      }

      for (const k of picked) {
        const path = `${t.name}/${k.name}`;
        say(`\n    📁 ${path}  ${k.files} file(s)  ← 切り出し`);
        scopes.push(await askScope(path, slug(k.name), k.name, `/${path}/**`));
      }
      const parentHint = picked.length ? `${t.name}（切り出した ${picked.length} 件を除いた残り）` : t.name;
      if (picked.length) say(`\n    📁 ${parentHint}`);
      const sc = await askScope(t.name, slug(t.name), t.name, t.isDir ? `/${t.name}/**` : `/${t.name}`);
      const dup = scopes.findIndex(s => s.id === sc.id);
      if (dup >= 0) scopes[dup] = { ...scopes[dup], ...sc, include: [...new Set([...(scopes[dup].include || []), ...sc.include])] };
      else scopes.push(sc);
    }
    if (!asked) say('  新しく増えたものはありません（既存のスコープで全部カバーされています）');
    else if (!added) say(`  追加はありませんでした（${asked} 件を見送り）`);
    if (unsure.length) {
      // --yes では聞けないので、**推測で置いた分を必ず名指しする**。黙って第2層へ入れると
      // 「PUBLISH の段が空の図」ができて、人はその原因に気づけない。
      say(`\n  ⚠ 層を推測で置いたものが ${unsure.length} 件あります。確かめてください:`);
      for (const u of unsure) say(`      ${u}`);
    }
    if (!scopes.length) { say('\n  スコープが 1 つも無いので rules は書きません'); process.exit(1); }

    // ⚠ 開発メモ 項目7・穴1「宣言順が効く」の警告部分。§22.6（1フォルダの分割）は子を必ず親より
    //    先に push するので自動で満たすが、§22.7（索引文書由来の複数フォルダにまたがるスコープ）は
    //    include を人が手で書くため、範囲が入れ子でも順序が逆になりうる。ここで検査して警告する
    //    （自動で並べ替えない理由は checkScopeOrder の定義コメント参照）。
    const orderWarnings = checkScopeOrder(scopes);
    if (orderWarnings.length) {
      say(`\n  ⚠ 宣言順が怪しい組み合わせが ${orderWarnings.length} 件あります（先に当たったスコープが勝つため）:`);
      for (const w of orderWarnings) say(`      - ${w}`);
    }

    // ── S3b GLOBALS（§22.8）─────────────────────────────────────────────────────
    // 開発メモ 項目7・穴2: relations/externals/hrefs/visibility/sourceRoot を一切聞いていない
    // 問題。rules を手で書くしかなく、新しい対象でも必ず「線が少ない」「公開範囲の宣言漏れ」が
    // 起きる。更新モードでも聞く（配信先は運用が進むほど増える）——**既存の値は初期値として
    // 見せ、増分だけ聞く**（S3 のフォルダ確認と同じ流儀）。
    say('\n[3b/4] 線（relations）・配信先（externals）・公開範囲（visibility）・実体の開き先（hrefs/sourceRoot）');

    // 公開範囲（§13）。**最優先で聞く**——これは安全に関わる（private のプロジェクトの構造が
    // 公開ホストから読める状態を検知できるかどうかが、この 1 語の宣言にかかっている）。
    // 既定は必ず安全側（private）。
    let visibility;
    {
      const visDefault = existing?.visibility === 'public' ? 'public' : 'private';
      const visAns = String(await ask('  このリポジトリは公開されていますか？ (public/private)', visDefault)).toLowerCase();
      visibility = visAns.startsWith('pub') ? 'public' : 'private';
    }

    // 配信先（externals・§12.5/§13.4/§36）。まず証拠つきで自動発見し（§22.10）、それから手で補う。
    const externals = { ...(existing?.externals || {}) };
    // relations は §22.10 の自動発見が publishes/depends/... の根拠エッジを足すため、
    // 従来より前で宣言する（後段の references・CI 配信マップ検出は同じ配列へ追記を続ける）。
    const relations = [...(existing?.relations || [])];

    // §36 カテゴリ（汎用の帯分け＋アイコン。関係の種類=defaultRel とは別軸）用のカタログ。
    // S3b の複数箇所（採用した候補・手動追加の締め）から参照するので、ここで一度だけ読む。
    const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'));
    const byKey = new Map((catalog.services || []).map((s) => [s.key, s]));
    const categoryKeys = (catalog.categories || []).map((c) => c.key);
    // 人に選ばせる時は既定をカタログの service.category から出す——空でも可（無印なら extract.mjs
    // はカタログの既定へフォールバックするので、ここで無理に決め打たない）。
    const askCategory = async (defCategory) => {
      const ans = await ask(`      カテゴリ (${categoryKeys.join('/')} / 空でも可)`, defCategory || '');
      return categoryKeys.includes(ans) ? ans : '';
    };
    // §36.11 — 手動で追加した（＝証拠が無い）配信先の id を集めておく。カテゴリと「証拠なしの
    // 関係」はここでは聞かず、S3b 全体の最後（sourceRoot の後）でまとめて聞く（手動追加ループの
    // コメント参照——直後に聞くと後続の質問が軒並み 1 つずつずれ、既存の対話シナリオが壊れる）。
    const manuallyAddedExternals = [];

    // ── §22.10 EXTERNALS（外部サービスの自動発見。GRAPH_CONTRACT.md §36）─────────────────
    // lib/externals_discovery.mjs は**確定しない**——返すのは候補と証拠（ファイル名・行番号）
    // だけで、採否と関係の種類は人が決める。§22.7 INDEX と同じ思想: 候補と証拠を見せて、
    // 人に選ばせる。
    {
      const knownOrigins = Object.values(externals).map((v) => v.baseUrl).filter(Boolean);
      const { candidates, stats } = discoverExternals({ root, skip: skipForScan, catalog, knownOrigins });
      // 既定で見せるのは「確度 高」＋「カタログで正体が分かるもの」だけ（discover_externals.mjs の
      // 既定と同じ基準）。ある実リポジトリの実測で候補は 279 件あり、全部見せると読まれない一覧になる。
      // 既に externals に入っているキー（更新モードの既存分）は二重に見せない。
      const shown = candidates.filter((c) => (c.confidence === 'high' || c.inCatalog) && !externals[c.key]);
      say(`\n  外部サービスの自動発見: ${stats.filesScanned} ファイルを走査 / 候補 ${candidates.length} 件中 ${shown.length} 件を表示`
        + '（確度 高、またはカタログで正体が分かるものだけ。残りは隠しています）');
      for (const grp of ['high', 'medium', 'low']) {
        const g = shown.filter((c) => c.confidence === grp);
        if (!g.length) continue;
        const head = {
          high: '確度 高（機械可読な証拠あり）',
          medium: '確度 中（URL はあるが引用かもしれない）',
          low: '確度 低（名前の言及だけ）',
        }[grp];
        say(`\n  ── ${head} ── ${g.length} 件`);
        for (const c of g) {
          say(`    🔌 ${c.name}  [${c.key}]  → 提案: ${c.suggestedRel}`);
          if (c.hosts.length) say(`        ホスト: ${c.hosts.join(', ')}`);
          // 証拠は必ずファイル名・行番号つきで見せる（人が現物を確認できることが
          // 「確定させない」の最低条件）。
          for (const e of c.evidence.slice(0, 3)) say(`        根拠: ${e.file}:${e.line}  ${e.text.slice(0, 70)}`);
          if (c.evidenceCount > 3) say(`        …他 ${c.evidenceCount - 3} 件の証拠`);
          const accept = String(await ask('      採用しますか？ (y/n)', 'n')).toLowerCase().startsWith('y');
          if (!accept) { say('      → 見送り'); continue; }
          const relAns = await ask(`      関係の種類 (${EXTERNAL_RELS.join('/')})`, c.suggestedRel);
          const rel = EXTERNAL_RELS.includes(relAns) ? relAns : c.suggestedRel;
          // baseUrl は代表ホストから組み立てる。候補自身に URL 証拠が無ければ（例: CI の
          // secrets だけが証拠）カタログの正準ホストへ落ちる。
          const host = c.hosts[0] || (byKey.get(c.key)?.hosts || [])[0];
          if (!host) { say('      ⚠ 代表ホストが無いので baseUrl を作れません。あとで手で足してください'); continue; }
          const baseUrl = `https://${host}/`;
          const name = await ask('      表示名', c.name);
          const pub = String(await ask('      世界に公開されていますか？ (y/n)', 'y')).toLowerCase().startsWith('y');
          const desc = await ask('      説明（一言・空でも可）', '');
          const category = await askCategory(c.category || byKey.get(c.key)?.category);
          externals[c.key] = {
            baseUrl, public: pub, name, ...(desc ? { description: desc } : {}), ...(category ? { category } : {}),
          };
          say(`      → externals.${c.key} 追加（baseUrl=${baseUrl}${category ? `, category=${category}` : ''}）`);
          // 最も強い証拠のファイルを関係の match に使う（例: CI の secrets が証拠なら、
          // そのワークフローファイル）。pattern は証拠の原文そのものなので、当たる行は
          // 必ず「人に見せた行」と同じ。to は "<key>:<代表ホスト>" — ~ext/<key>/<host> が生える。
          const strongest = c.evidence[0];
          if (strongest) {
            relations.push({
              rel, match: strongest.file,
              pattern: escapeRe(strongest.text || c.name),
              from: strongest.file, to: `${c.key}:${host}`,
              description: `${strongest.file}:${strongest.line} の証拠（自動発見・${strongest.kind}）から追加`,
            });
            say(`      → relations に '${rel}'（${strongest.file} → ${c.key}:${host}）を追加`);
          }
        }
      }

      // 必ず最後に聞く。URL もトークンもカタログの別名も無いサービスは機械には見つけられない
      // （実測: pixiv は URL が1件も無く、散文の言及8件だけだった）。手で足せる導線が無いと、
      // そこが永久に欠ける——候補が0件でもこの問いだけは必ず出す。
      //
      // ⚠ カテゴリと「証拠なしの関係」は**ここでは聞かない**——このループの直後に質問を足すと、
      //   続く references / CI マップ / hrefs / sourceRoot の質問がまるごと 1 つずつずれる
      //   （既存の対話シナリオが壊れることを実際に確認した）。S3b の一番最後（sourceRoot の後、
      //   manuallyAddedExternals を使うブロック）でまとめて聞く。
      say('\n  他に外部サービスはありますか？（無ければ Enter で終了）');
      for (;;) {
        const raw = await ask('    配信先 id（英小文字。終了は Enter）', '');
        if (!raw) break;
        const id = slug(raw);
        if (externals[id]) { say(`      ⚠ '${id}' は既に登録済みです（二重に追加しません）`); continue; }
        const baseUrl = await ask('      baseUrl（例: https://example.pages.dev/）', '');
        if (!baseUrl) { say('      ⚠ baseUrl が空なので見送ります（§12.1: 間違った href を作るくらいなら作らない方がよい）'); continue; }
        const pub = String(await ask('      世界に公開されていますか？ (y/n)', 'n')).toLowerCase().startsWith('y');
        const name = await ask('      表示名（人が読む名前）', id);
        const desc = await ask('      説明（一言・空でも可）', '');
        externals[id] = { baseUrl, public: pub, name, ...(desc ? { description: desc } : {}) };
        say(`      → externals.${id} 追加`);
        manuallyAddedExternals.push(id);
      }
    }

    // 線（relations）。imports/links/contains は抽出器の組み込みなので聞かない。ここで聞くのは
    // §26 の教訓そのもの: 「md リンク・import・CI の MAP だけでは線が足りず、索引文書が
    // バッククォートで名指ししているパスを拾うと孤立が減った」——**同じ問いを新しい対象にもする**。
    {
      // §2b で拾った索引文書があれば既定に出す（ある実リポジトリでは CLAUDE.md が索引と参照の両方を
      // 兼ねていた。同じ文書を指すことが多いので、Enter だけで妥当な規則が足せる）。
      const refDefault = indexDocPath || '';
      const refAns = await ask('  他ファイルのパスをバッククォート等で直接名指ししている文書はありますか？（無ければ Enter）', refDefault);
      if (refAns && existsSync(join(root, refAns))) {
        relations.push({
          rel: 'references', match: refAns,
          pattern: '`(?!/)([A-Za-z0-9_.*<>-]+/[A-Za-z0-9_./*<>-]*)`', flags: 'g',
          from: refAns, to: '$1',
          description: `${refAns} がバッククォートで名指ししたパス`,
        });
        say(`  → relations に 'references'（${refAns}）を追加。解決できない参照は抽出時に自動で捨てます`);
      } else if (refAns) {
        say(`  ⚠ 見つかりません: ${refAns}（スキップします）`);
      }

      // CI の配信マップ（publishes）。「相対パス|相対パス」形式の行を汎用に検出する。
      // ⚠ **これが通用しない書式は多い**——通用しないときは正直に「手で書いてください」と言う
      //    （開発メモ 項目7の指示どおり。無理に汎用パーサを広げない）。
      const ciAns = await ask('  配信の対応表（CI ワークフロー等）はありますか？パスを教えてください（無ければ Enter）', '');
      if (ciAns) {
        const ciAbs = join(root, ciAns);
        if (!existsSync(ciAbs)) {
          say(`  ⚠ 見つかりません: ${ciAns}（スキップします）`);
        } else {
          const ciLines = readFileSync(ciAbs, 'utf8').split(/\r?\n/);
          const hits = ciLines.filter((l) => PUBLISH_MAP_LINE_RE.test(l));
          if (!hits.length) {
            say(`  この文書からは "相対パス|相対パス" 形式の行を検出できませんでした。`
              + `rules.relations の publishes 規則は手で書いてください（書き方は BOOTSTRAP.md の rules.relations を参照）`);
          } else {
            say(`  "src|dest" 形式の行が ${hits.length} 件見つかりました（例: ${hits.slice(0, 3).map((l) => l.trim()).join(' / ')}）`);
            say('  ⚠ この検出はファイル内の該当行を**全部同じ配信先**として扱います。複数の配信先が同じ書式で'
              + '混在するファイル（ある実リポジトリの配信ワークフローがそう）では、行ごとに配信先が変わる分だけ手で規則を分けてください');
            const extIds = Object.keys(externals);
            if (!extIds.length) {
              say('  ⚠ externals が無いのでこの規則は追加できません（さきに配信先を登録してください）');
            } else {
              const extId = await ask(`  どの配信先ですか？ (${extIds.join(' / ')} / 追加しないなら Enter)`, '');
              if (extId && externals[extId]) {
                relations.push({
                  rel: 'publishes', match: ciAns,
                  pattern: PUBLISH_MAP_LINE_RE.source, from: '$1', to: `${extId}:$2`,
                  description: `${ciAns} の配信マップ行（src|dest）`,
                });
                say(`  → relations に 'publishes'（${ciAns} → ${extId}）を追加`);
              }
            }
          }
        }
      }
    }

    // 実体を開くための設定（§12）。§12.1「間違った href を作るくらいなら href を作らない方が
    // よい」を守る——URL が空なら足さない。
    const hrefs = [...(existing?.hrefs || [])];
    {
      const extIds = Object.keys(externals);
      if (extIds.length) {
        say('  公開スライス（interactive/ 相当）の URL 対応はありますか？（無ければ Enter で終了）');
        for (;;) {
          const match = await ask('    match glob（例: build/publish/foo/interactive/*）', '');
          if (!match) break;
          const extId = await ask(`    どの配信先ですか？ (${extIds.join(' / ')})`, extIds[0]);
          if (!externals[extId]) { say(`    ⚠ 見つかりません: ${extId}（スキップします）`); continue; }
          const suffix = await ask('    URL のパス部分（${name} が使えます。baseUrl の後ろに続けます。例: pub/foo/${name}）', '');
          if (!suffix) { say('    ⚠ URL が空なので見送ります（§12.1）'); continue; }
          const base = externals[extId].baseUrl.replace(/\/$/, '');
          const url = `${base}/${String(suffix).replace(/^\//, '')}`;
          hrefs.push({ match, url });
          say(`    → hrefs に追加: ${match} → ${url}`);
        }
      }
    }

    let sourceRoot = existing?.sourceRoot;
    {
      const srAns = await ask('  ローカルで実体を開く配信基点（sourceRoot。空なら省略）', sourceRoot || '');
      sourceRoot = srAns || undefined;
    }

    // ── §22.10b 手動追加した配信先の締め（カテゴリ・証拠なしの関係。§36.11）───────────────────
    // S3b の**一番最後**に置く。理由: 手動追加ループ（「他に外部サービスはありますか」）の
    // 直後にこれを聞くと、続く references/CI マップ/hrefs/sourceRoot の質問が軒並み 1 つずつ
    // ずれ、既存の対話シナリオ（bootstrap.test.mjs §22.8 の固定回答列）が壊れることを実測で
    // 確認した。ここなら「この機能を知らない既存シナリオ」は manuallyAddedExternals が空のまま
    // 素通りするので影響が無い。
    //
    // 採用した候補（証拠あり）は既に強い証拠つきの relations が 1 本入っているので対象外——
    // ここで聞くのは「証拠が 1 件も無いのに人が手で登録した」相手だけ。実測 2026-09-22:
    // X / Zenn / YouTube / TikTok はアカウントが実在するのにリポジトリ内の URL・トークンが
    // 0 件で、この経路以外に関係を書く場所が無かった。
    if (manuallyAddedExternals.length) {
      say('\n  さきほど手動で追加した配信先について、カテゴリと関係を確認します（各1件ずつ）。');
      for (const id of manuallyAddedExternals) {
        if (!externals[id]) continue; // 見送られた（baseUrl 空等）分は対象にしない
        say(`\n    🔌 ${externals[id].name || id}  [${id}]`);
        const category = await askCategory(byKey.get(id)?.category);
        if (category) { externals[id].category = category; say(`      → category=${category}`); }
        // §36.11 declared relation — 証拠ファイルは無いが、人が面談で「知っている」と答えた関係
        // （bin/extract.mjs の applyRelationRules の rule.declared===true 経路）。match/pattern を
        // 持たないので、再抽出のたびにファイル走査なしで無条件に 1 本作り直す——証拠ベースの
        // 規則と違い、リポジトリの中身が変わっても消えない。
        const wantRel = String(await ask(
          '      この配信先との関係を書き出しますか？（証拠ファイルは無いが、人として知っている関係）(y/n)', 'y',
        )).toLowerCase().startsWith('y');
        if (!wantRel) continue;
        const relAns = await ask(`      関係の種類 (${EXTERNAL_RELS.join('/')})`, 'publishes');
        const rel = EXTERNAL_RELS.includes(relAns) ? relAns : 'publishes';
        const fromAns = await ask('      関係の起点（リポジトリ内のパス。リポジトリ全体なら "."）', '.');
        const from = fromAns || '.';
        let host = id;
        try { host = new URL(externals[id].baseUrl).hostname || id; } catch { /* baseUrl は追加時に必須チェック済みだが念のため id へ落ちる */ }
        relations.push({
          rel, from, to: `${id}:${host}`, declared: true,
          description: '対話で人が宣言した関係（証拠ファイルなし）',
        });
        say(`      → relations に '${rel}'（証拠なし・人の宣言。${from} → ${id}:${host}）を追加`);
      }
    }

    // ── S4 WRITE ──────────────────────────────────────────────────────────────
    const title = args.title || existing?.summaries?.[0]?.title || `${basename(root)} — System Overview`;
    // ⚠ 既存の宣言があるときは**キーの並びを保つ**。`Object.assign({既定}, 既存, {…})` と書くと
    //    既定が先頭へ並び直り、`title` が末尾へ飛ぶ。中身は同じなのに毎回ファイルが書き換わって、
    //    更新の git 差分が意味の無い行の入れ替えで埋まる（ある実リポジトリで実際に出た）。
    const SUMMARY_DEFAULTS = {
      id: 'overview_auto',
      title, layers,
      projection: 'iso',
      boxes: 'scopes',
      layerBy: 'tag:layer:',
      rels: ['imports', 'links'],
      layout: { algorithm: 'layered', direction: 'TB' },
      frame: { label: basename(root), pad: 110 },
    };
    const merged = summary ? { ...summary } : {};
    for (const [k, v] of Object.entries(SUMMARY_DEFAULTS)) if (!(k in merged)) merged[k] = v;
    merged.title = title; merged.layers = layers;   // 既存キーへの代入は位置を変えない
    // §3b GLOBALS で足した rel を要約図にも反映する。線を規則へ足しただけでは図に出ない
    // （summaries[].rels に無い rel は select されない）——ある実リポジトリの references/publishes と
    // 同じ扱いを対話でも保つ。**既存の並びは崩さず、足りない分だけ末尾に足す**。
    const relKinds = [...new Set(['imports', 'links', ...relations.map((r) => r.rel)])];
    merged.rels = Array.isArray(merged.rels) ? merged.rels.slice() : [];
    for (const k of relKinds) if (!merged.rels.includes(k)) merged.rels.push(k);
    // externals を宣言したら要約図にも出す（ある実リポジトリの overview_auto と同じ: includeExternals +
    // externalsLayer=一番上の層。既に人が明示しているならそちらを優先し、上書きしない）。
    if (Object.keys(externals).length) {
      if (!('includeExternals' in merged)) merged.includeExternals = true;
      if (!('externalsLayer' in merged)) merged.externalsLayer = layers[layers.length - 1];
    }
    summary = merged;

    // ⚠ **roles には一切触らない**。最初は「スコープごとに layer: タグのロールを生やす」実装に
    //    していたが、確かめたら**要らなかった**: 要約図に出るのはスコープノードで、その層タグは
    //    applyScopes が `scopes[].layer` から直接付けている（roles を全部消しても層 3 枚・帯 3 枚が
    //    そのまま出ることを実測で確認）。
    //    要らないどころか害があった — extract は一致した全ルールの tags を**合併**するので
    //    （matchRole）、手で書いた層タグの上に同じ意味のタグが重なる。ある実リポジトリの手書き rules に
    //    対して走らせたら **21 本の重複ロール**を足していた。roles は人が育てる場所なので、
    //    対話ブートストラップが書き込む場所ではない。
    const rules = Object.assign({}, existing || {}, {
      exclude,
      // ⚠ キーを並べ替えない。以前は `{...rest, layer}` と書き直していて、既存の
      //    `{id,name,icon,layer,description,include}` が `{...,layer}` 末尾へ動き、**中身は
      //    まったく同じなのに毎回ファイルが書き換わっていた**（更新の git 差分が意味の無い
      //    行の入れ替えで埋まる）。人が書いた並びはそのまま残す。
      scopes,
      summaries: [summary, ...(existing?.summaries || []).slice(1)],
      // §3b GLOBALS（開発メモ 項目7・穴2）。visibility は**必ず**書く（安全側の既定を対話が
      // 保証する）。他は空なら足さない（既存の rules に無用な空配列/空オブジェクトを増やさない）。
      visibility,
      ...(Object.keys(externals).length ? { externals } : {}),
      ...(relations.length ? { relations } : {}),
      ...(hrefs.length ? { hrefs } : {}),
      ...(sourceRoot ? { sourceRoot } : {}),
    });

    // 中身が変わらないなら**書かない**。更新モードで「何も増えていない」ときに毎回ファイルの
    // mtime が動くと、git の差分は空なのに変更したように見えて、次の人が読み違える。
    const text = JSON.stringify(rules, null, 2) + '\n';
    // 比べるのは**中身**であって整形ではない。テキスト比較にしていたとき、手で書いた rules
    // （インデントや改行の癖が違う）に対して「何も増えていない」のに毎回書き換わっていた。
    const unchanged = existsSync(out) && (() => {
      try { return JSON.stringify(JSON.parse(readFileSync(out, 'utf8'))) === JSON.stringify(rules); } catch { return false; }
    })();
    if (!unchanged) {
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, text, 'utf8');
    }
    say(`\n[4/4] ${unchanged ? '変更なし（書き換えていません）' : '書きました'}: ${out}`);
    say(`  段   : ${layers.join(' → ')}（下から上）`);
    say(`  範囲 : ${scopes.length} スコープ — ${scopes.map(s => s.id).join(', ')}`);
    if (args.nextHint !== null) {
      // 包む側が自分の手順を案内する（エンジンの置き場所に依存したコマンドを見せない）
      if (args.nextHint) say(`\n  次: ${args.nextHint}`);
    } else {
      // コマンドは**今いる場所から**叩ける形で出す（以前は bin/extract.mjs 固定で、エンジンの
      // フォルダ以外から叩くとそのままでは動かなかった）
      const extractRel = relative(process.cwd(), EXTRACT_PATH).split(sep).join('/') || EXTRACT_PATH;
      say('\n  次にこれを叩くと図ができます:');
      say(`    node ${extractRel} ${args.root} --rules ${out} --out graph.json`);
      say('    python3 -m http.server 8931   # → 図エンジンの interactive/index.html?src=<graph.json への相対パス>');
    }

    // ── S4b VERIFY（§22.9）─────────────────────────────────────────────────────
    // 開発メモ 項目7・穴3: 対話は rules を書いて終わっていた。§30 で抽出器が「箱の重み」
    // 「重なり」「孤立」を意味の警告として出すようになったので（`checkScopeSemantics`）、
    // 書いた rules を対話の最後で実際に抽出まで走らせ、その場で見せる。直す機会を、
    // 次に extract を手で叩くまで待たせない。抽出そのものは既に「警告は出すが止めない」
    // 方針（§30）なので、ここでの失敗は rules が本当に壊れているときだけ。
    // 一時ファイルに出す（プロジェクトの中に生成物を残さない）。
    say('\n[4b/4] 検証: 実際に抽出して意味の警告を確認します');
    {
      const tmpDir = mkdtempSync(join(tmpdir(), 'diagram-bootstrap-verify-'));
      try {
        const tmpGraph = join(tmpDir, 'graph.json');
        const res = spawnSync('node', [EXTRACT_PATH, args.root, '--rules', out, '--out', tmpGraph, '--no-descriptions'],
          { encoding: 'utf8' });
        if (res.error || res.status !== 0) {
          say('  ⚠ 検証のための抽出が失敗しました（rules.json 自体は上に書いたとおりです）:');
          const msg = (res.error ? res.error.message : res.stderr) || '(no output)';
          for (const l of msg.trim().split('\n').slice(0, 15)) say(`    ${l}`);
        } else {
          // extract.mjs の stderr サマリをそのまま見せる（§27 coverage・nodes/edges 内訳・
          // unresolved・そして §30 の「⚠ scope semantics」——箱の重み・重なり・孤立）。
          for (const l of (res.stderr || '').trim().split('\n')) say(`  ${l}`);
        }
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  } finally {
    close();
  }
}

main();
