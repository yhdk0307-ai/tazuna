#!/usr/bin/env node
// extract.mjs — G3: repository graph extractor (GRAPH_CONTRACT.md §4)
//
// Node standard library only (no dependencies). Walks a repo directory tree and
// produces a project JSON (project + graph{nodes,edges} + diagrams[]) that
// tools/tazuna/engine/interactive/index.html can load directly.
//
// Usage:
//   node bin/extract.mjs <rootDir> [--rules <rules.json>] [--out <graph.json>] [--max-depth N]
//
// See GRAPH_CONTRACT.md §1/§2 (graph + view shapes) and §4 (this extractor's contract).

import { readFileSync, existsSync, statSync, readdirSync, writeFileSync, mkdirSync, openSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, dirname, basename, resolve as pathResolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
// §7.5 のマージ規則（bin/apply.mjs と共有・Node 標準のみ）
import { applyOverlay } from './overlay_merge.mjs';
import { globMatch, parseIgnoreFile, matchExcludePattern, isAlwaysSkipped } from './lib/glob.mjs';
// GRAPH_CONTRACT.md §12.5 が「このパスは binary/image/html/text のどれとして開くか」を既に持って
// いる（ブラウザ側の openKindOfPath）。抽出器が「中身を読みに行ってよいか」を決める判定も本質的に
// 同じ問いなので、ここでも同じ関数を使う（同じ判定を2か所に書かない — CLAUDE.md 作業規律）。
// model.js はブラウザ専用に見えるが実体は DOM 非依存の純関数モジュール（トップレベル import 無し・
// document 参照は typeof ガード付き）なので Node からそのまま import できる。src/ 配下は編集しない
// （読み取り専用の import のみ）。
import { openKindOfPath } from '../src/model.js';

// ────────────────────────────── CLI args ──────────────────────────────

const DEFAULT_PREVIEW_BYTES = 4096;

function parseArgs(argv) {
  const args = {
    rootDir: null, rules: null, out: null, maxDepth: Infinity, overlay: null, descriptions: true,
    // GRAPH_CONTRACT.md §12.5: --preview (bare) turns previews on at the default cap;
    // --preview=N turns them on and EXPLICITLY overrides the cap (previewBytes stays
    // null for the bare form so rules.preview.maxBytes can still apply — see main()).
    preview: false, previewBytes: null,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rules') { args.rules = argv[++i]; }
    else if (a === '--out') { args.out = argv[++i]; }
    else if (a === '--max-depth') { args.maxDepth = Number(argv[++i]); }
    else if (a === '--overlay') { args.overlay = argv[++i]; }
    else if (a === '--no-descriptions') { args.descriptions = false; }
    else if (a === '--preview') { args.preview = true; args.previewBytes = null; }
    else if (a.startsWith('--preview=')) { args.preview = true; args.previewBytes = Number(a.slice('--preview='.length)); }
    else rest.push(a);
  }
  args.rootDir = rest[0];
  return args;
}

// ────────────────────────────── glob matching ──────────────────────────────
// bin/lib/glob.mjs へ一本化した（2026-09-19）。bootstrap.mjs が「この一群は既にどのスコープに
// 入っているか」を数えるのに同じ一致規則が要る。別実装だと、対話が「カバー済み」と言った範囲と
// ここが実際に割り当てる範囲がずれる。

// parseIgnoreFile / isExcluded も bin/lib/glob.mjs へ（同上の理由: bootstrap.mjs が同じ除外で走査する）。

// ────────────────────────────── §36 カテゴリ（汎用の帯分け＋アイコン） ──────────────────────────────
// bin/rules/service_catalog.json の categories[]/services[].category を「外部サービスの名前空間
// ノード（~ext/<key>）」の icon・layer タグへ橋渡しする。カタログはこの道具に同梱される汎用データで、
// 利用側固有の情報は一切書かない（利用側の rules ファイルの rules.externals[key].category/icon が
// あれば、そちらを常に優先する）。読めなくても抽出は止めない（カタログはあくまで既定値の辞書）。
let SERVICE_CATALOG_CACHE = null;
function loadServiceCatalog() {
  if (SERVICE_CATALOG_CACHE) return SERVICE_CATALOG_CACHE;
  const p = join(dirname(fileURLToPath(import.meta.url)), 'rules', 'service_catalog.json');
  try { SERVICE_CATALOG_CACHE = JSON.parse(readFileSync(p, 'utf8')); }
  catch { SERVICE_CATALOG_CACHE = { categories: [], services: [] }; }
  return SERVICE_CATALOG_CACHE;
}
// 優先順位: rules.externals[key].category（明示）→ カタログの services[].category（既定）→ 無印(null)。
function categoryForExternal(ns, cfg, catalog) {
  if (cfg && typeof cfg.category === 'string' && cfg.category) return cfg.category;
  const svc = (catalog.services || []).find((s) => s.key === ns);
  return svc?.category ?? null;
}
// 優先順位: rules.externals[key].icon（明示）→ カタログの categories[].icon（category から）→ null
// （null のときは呼び出し側が既存の icon（既定 'folder'）を保つ）。
function iconForExternal(cfg, categoryKey, catalog) {
  if (cfg && typeof cfg.icon === 'string' && cfg.icon) return cfg.icon;
  if (!categoryKey) return null;
  const cat = (catalog.categories || []).find((c) => c.key === categoryKey);
  return cat?.icon || null;
}

// ────────────────────────────── rules ──────────────────────────────

function loadRules(rulesPath) {
  if (!rulesPath) return { exclude: [], roles: [], relations: [], sourceRoot: undefined, preview: null, hrefs: [], externals: null, visibility: undefined, summaries: [], scopes: [], lang: 'en' };
  const raw = JSON.parse(readFileSync(rulesPath, 'utf8'));
  return {
    exclude: raw.exclude || [],
    roles: raw.roles || [],
    relations: raw.relations || [],
    // GRAPH_CONTRACT.md §12.5 — all four are optional; omitted keys must produce byte-identical
    // output to before this feature existed (§12.5 / task contract).
    sourceRoot: typeof raw.sourceRoot === 'string' ? raw.sourceRoot : undefined,
    preview: raw.preview && typeof raw.preview === 'object' ? raw.preview : null,
    hrefs: Array.isArray(raw.hrefs) ? raw.hrefs : [],
    externals: raw.externals && typeof raw.externals === 'object' ? raw.externals : null,
    // §13 — 'public' | 'private'. Anything else (including absent) means "not declared" and the
    // extractor emits no visibility keys at all.
    visibility: raw.visibility === 'public' || raw.visibility === 'private' ? raw.visibility : undefined,
    // §16 — 要約図の宣言。無ければ何も生成しない（既存の抽出はバイト同一のまま）。
    summaries: Array.isArray(raw.summaries) ? raw.summaries : [],
    // §17 — 管理対象の区分け（スコープ）。無ければスコープノードを 1 つも作らない。
    scopes: Array.isArray(raw.scopes) ? raw.scopes : [],
    // §20 — 生成する**説明文**の言語（'en' 既定 / 'ja'）。名前（ビュー名・ラベル）は
    // 対象の id やファイル名と揃えるので常に英語で、これには従わない。
    lang: SUMMARY_CAPTION[raw.lang] ? raw.lang : 'en',
  };
}

// §13: the origins a rules file declares world-readable — every rules.externals entry with
// "public": true, reduced to its URL origin. These are what publicHostExposure() matches the
// page's own origin against, and what marks href-bearing nodes as public.
function collectPublicOrigins(externals) {
  const out = [];
  for (const cfg of Object.values(externals || {})) {
    if (!cfg || cfg.public !== true || typeof cfg.baseUrl !== 'string') continue;
    try {
      const o = new URL(cfg.baseUrl).origin;
      if (!out.includes(o)) out.push(o);
    } catch { /* baseUrl が URL でない rules は無視（hrefs 側で検出される） */ }
  }
  return out.sort();
}

// §13: nodes whose props.href points at a declared-public origin are public; in a private
// project every other node stays private by inheritance (resolved in the browser by
// visibilityOf(), so nothing needs to be written per node). Returns the count for the summary.
function applyPublicVisibility(nodes, publicOrigins) {
  if (!publicOrigins.length) return 0;
  let n = 0;
  for (const node of nodes.values()) {
    const href = node.props?.href;
    if (!href) continue;
    let origin;
    try { origin = new URL(href).origin; } catch { continue; }
    if (!publicOrigins.includes(origin)) continue;
    node.props.visibility = 'public';
    n++;
  }
  return n;
}

// Returns the first rule that assigns type/icon/role (backward-compat "first match wins" for
// display), but UNIONS `tags` from every matching rule (GRAPH_CONTRACT.md §7.5 roles[].tags —
// a node can sit under several tag-bearing globs, e.g. a file under both "tools/**" and a
// broader layer glob, and should carry every matching layer tag, not just the first).
function matchRole(relPath, isDir, roles) {
  let typeRule = null;
  const tagSet = new Set();
  for (const rule of roles) {
    if (!globMatch(rule.match, relPath, isDir)) continue;
    if (!typeRule && (rule.type || rule.icon || rule.role)) typeRule = rule;
    if (Array.isArray(rule.tags)) for (const t of rule.tags) tagSet.add(t);
  }
  if (!typeRule && !tagSet.size) return null;
  return {
    type: typeRule?.type,
    icon: typeRule?.icon,
    role: typeRule?.role,
    tags: tagSet.size ? [...tagSet] : undefined,
  };
}

// ────────────────────────────── id helpers ──────────────────────────────

function toPosix(p) { return p.split('\\').join('/'); }
// GRAPH_CONTRACT.md §1/§4: id = repo-relative path, root itself = '.', never contains ':'
// (':' collides with the edge-endpoint 'nodeId:portId' syntax that resolveEndpoint()/renderers split on).
function nodeId(relPath) { const p = toPosix(relPath); return p === '' ? '.' : p; }
function slug(str) {
  return str.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'PROJECT';
}

// ────────────────────────────── walk ──────────────────────────────

// 開発メモ 項目5-B（網羅性）: 除外したディレクトリの中身も**件数だけ**数える（ファイル名は持たない）。
// walkDir は除外に当たった時点で降りるのをやめるので、配下に何件あったかは別途数え直さないと
// 分からない。ノードは作らない＝グラフを太らせない・除外されたファイル名も一切残さない。
function countFilesRecursive(absDir) {
  let n = 0;
  let entries;
  try { entries = readdirSync(absDir, { withFileTypes: true }); } catch { return 0; }
  for (const d of entries) {
    if (isAlwaysSkipped(d.name)) continue;
    if (d.isDirectory()) n += countFilesRecursive(join(absDir, d.name));
    else n += 1;
  }
  return n;
}

function walk(rootDir, rules, maxDepth, counters) {
  const nodes = new Map(); // id -> node
  const edges = new Map(); // id -> edge
  const fileList = []; // { relPath, absPath } for import/link/relation scanning
  const dirSet = new Set(); // ids that are directories (§9.2 description harvesting)

  const gitignorePath = join(rootDir, '.gitignore');
  const ignorePatterns = existsSync(gitignorePath)
    ? parseIgnoreFile(readFileSync(gitignorePath, 'utf8'))
    : [];
  const excludePatterns = rules.exclude.map((p) => ({ pattern: p, negate: false }));
  const allPatterns = [...ignorePatterns, ...excludePatterns];

  const rootName = basename(pathResolve(rootDir)) || 'root';
  const rootId = nodeId('');
  dirSet.add(rootId);
  nodes.set(rootId, {
    id: rootId, type: 'folder', name: rootName,
    icon: 'folder',
    props: { path: '', ext: '', size: 0, role: null },
  });

  function makeNode(relPath, dirent, absPath) {
    const isDir = dirent.isDirectory();
    const id = nodeId(relPath);
    const parentRel = dirname(relPath);
    const parentId = parentRel === '.' ? rootId : nodeId(parentRel);
    const baseType = isDir ? 'folder' : 'file';
    const role = matchRole(toPosix(relPath), isDir, rules.roles);
    const ext = isDir ? '' : (relPath.includes('.') ? relPath.slice(relPath.lastIndexOf('.')) : '');
    let size = 0;
    try { size = isDir ? 0 : statSync(absPath).size; } catch { /* ignore */ }
    const node = {
      id,
      type: (role && role.type) ? role.type : baseType,
      name: basename(relPath),
      parent: parentId,
      props: { path: toPosix(relPath), ext, size, role: role ? (role.role || role.type || null) : null },
    };
    if (role && role.tags && role.tags.length) node.tags = role.tags;
    // 同名ノード（例: 公開スライスの interactive/ が 8 個）を図の中で区別できるよう、親パスをサブラベルに持つ。
    // ルート直下は親が '.' なので付けない。
    const parentPath = toPosix(relPath).includes('/') ? toPosix(relPath).slice(0, toPosix(relPath).lastIndexOf('/')) : '';
    if (parentPath) node.sublabel = parentPath + '/';
    // Folders keep the folder icon even when a roles glob matches them (type/props.role still
    // apply) — only files get the role's icon. Otherwise e.g. "src/**"→icon:"code" paints the
    // src/ folder itself with a code icon, which reads as a file in the tree.
    const icon = isDir ? 'folder' : (role ? role.icon : undefined);
    if (icon) node.icon = icon;
    nodes.set(id, node);
    if (isDir) dirSet.add(id);
    else fileList.push({ relPath: toPosix(relPath), absPath, type: node.type });
    return { node, isDir };
  }

  function addContainsEdge(parentId, childId) {
    const id = `contains~${parentId}~${childId}`;
    if (!edges.has(id)) edges.set(id, { id, rel: 'contains', from: parentId, to: childId });
  }

  function walkDir(dirAbs, dirRel, depth) {
    let entries;
    try { entries = readdirSync(dirAbs, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of entries) {
      if (isAlwaysSkipped(dirent.name)) continue;   // bin/lib/glob.mjs と共有（bootstrap.mjs も同じ集合を使う）
      const relPath = dirRel ? dirRel + '/' + dirent.name : dirent.name;
      const absPath = join(dirAbs, dirent.name);
      const isDir = dirent.isDirectory();
      const hitPattern = matchExcludePattern(toPosix(relPath), isDir, allPatterns);
      if (hitPattern !== null) {
        // §27 (coverage): このパターンで何件のファイルが落ちたかを数える。ディレクトリ丸ごとの
        // 除外は、ここで降りるのをやめる代わりに countFilesRecursive で配下のファイル数だけを
        // 数えて同じパターンへ加算する（ファイル名は持たない・件数だけ）。
        const n = isDir ? countFilesRecursive(absPath) : 1;
        if (counters) {
          counters.filesExcluded += n;
          counters.excludedByPattern[hitPattern] = (counters.excludedByPattern[hitPattern] || 0) + n;
        }
        continue;
      }
      const entryDepth = relPath.split('/').length; // depth of THIS entry (root's children = 1)
      if (entryDepth > maxDepth) continue;
      const { node, isDir: nodeIsDir } = makeNode(relPath, dirent, absPath);
      if (counters && !nodeIsDir) counters.filesIncluded += 1;
      const parentRel = dirname(relPath);
      const parentId = parentRel === '.' ? rootId : nodeId(parentRel);
      addContainsEdge(parentId, node.id);
      if (isDir) walkDir(absPath, relPath, depth + 1);
    }
  }

  walkDir(pathResolve(rootDir), '', 1);
  return { nodes, edges, fileList, rootId, dirSet };
}

// ────────────────────────────── imports / links ──────────────────────────────

const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const RESOLVE_EXTS = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '/index.js', '/index.mjs', '/index.ts', '/__init__.py'];

function resolveToFile(candidateBase) {
  for (const ext of RESOLVE_EXTS) {
    const candidate = candidateBase + ext;
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch { /* not found, try next */ }
  }
  return null;
}

function resolveJsSpecifier(specifier, fromDir) {
  if (!specifier.startsWith('.') && !specifier.startsWith('/')) return null; // bare/external
  const base = specifier.startsWith('/') ? specifier : pathResolve(fromDir, specifier);
  return resolveToFile(base);
}

function resolvePySpecifier(specifier, fromDir, rootDir) {
  let spec = specifier.trim();
  let leadingDots = 0;
  while (spec.startsWith('.')) { leadingDots++; spec = spec.slice(1); }
  const parts = spec.split('.').filter(Boolean);
  const relPathPy = parts.join('/');
  const bases = [];
  if (leadingDots > 0) {
    let dir = fromDir;
    for (let i = 1; i < leadingDots; i++) dir = dirname(dir);
    bases.push(join(dir, relPathPy));
  } else {
    // 絶対 import（`from pyrankine.bem import …`）。
    // ⚠ **パッケージの root はリポジトリ直下とは限らない。** 実測 2026-09-27:
    //   `tools/tool_x/pkg/tests/*.py` が `from pkg.bem import …` と書いており、
    //   実体は `tools/tool_x/pkg/bem.py`。`fromDir` と `rootDir` の 2 か所しか見て
    //   いなかったため 1 本も解決せず、**検証コードがソルバ本体に依存している**という
    //   このリポジトリで一番大事な関係が図から丸ごと落ちていた（sub-scope 間のエッジ 0 本）。
    //   python は実行ディレクトリを sys.path に入れるので、`fromDir` から `rootDir` まで
    //   遡って「そこを root と見なしたら当たるか」を順に試すのが実際の解決規則に近い。
    let dir = fromDir;
    for (let guard = 0; guard < 64; guard++) {
      bases.push(join(dir, relPathPy));
      if (dir === rootDir) break;
      const up = dirname(dir);
      if (up === dir || !up.startsWith(rootDir)) break;   // rootDir の外へは出ない
      dir = up;
    }
    bases.push(join(rootDir, relPathPy));
  }
  for (const base of bases) {
    const hit = resolveToFile(base);
    if (hit) return hit;
  }
  return null;
}

function extractImportsFromFile(file, rootDir, nodesById, edges, counters) {
  const { relPath, absPath } = file;
  const ext = relPath.includes('.') ? relPath.slice(relPath.lastIndexOf('.')) : '';
  const isPython = ext === '.py';
  // 実測 2026-09-21: exclude をほぼ全廃したある実リポジトリ（1648 ファイル）で抽出が 58s → 13s に縮んだ主因は
  // ここだった。この判定（JS/Python 以外は読まない）は前から存在したが、**読んでから**判定していた
  // ため、対象外の拡張子（PNG 等の画像も含め全ファイル）を毎回 readFileSync(utf8) で丸読みしていた。
  // 「読む/読まない」は読む前に決める — 読んでから捨てるのでは中身を読まないことにならない。
  if (!JS_EXTS.has(ext) && !isPython) return;
  let text;
  try { text = readFileSync(absPath, 'utf8'); } catch { return; }
  const specifiers = [];
  if (JS_EXTS.has(ext)) {
    const patterns = [
      /\bimport\s+[\s\S]*?\bfrom\s+["']([^"']+)["']/g,
      /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
      /\bimport\s+["']([^"']+)["']/g,
      /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
      /\bexport\s+[\s\S]*?\bfrom\s+["']([^"']+)["']/g,
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(text))) specifiers.push(m[1]);
    }
  } else if (isPython) {
    const patterns = [
      /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm,
      /^\s*from\s+([.\w]+)\s+import\b/gm,
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(text))) {
        for (const part of m[1].split(',')) specifiers.push(part.trim());
      }
    }
  } else {
    return;
  }
  const fromDir = dirname(absPath);
  const fromId = nodeId(relPath);
  for (const spec of specifiers) {
    if (!spec) continue;
    const resolved = isPython ? resolvePySpecifier(spec, fromDir, rootDir) : resolveJsSpecifier(spec, fromDir);
    if (!resolved) { counters.unresolvedImports++; continue; }
    const targetRel = toPosix(relative(rootDir, resolved));
    if (targetRel.startsWith('..')) { counters.unresolvedImports++; continue; }
    const toId = nodeId(targetRel);
    if (!nodesById.has(toId)) { counters.unresolvedImports++; continue; }
    const id = `imports~${fromId}~${toId}`;
    if (!edges.has(id)) edges.set(id, { id, rel: 'imports', from: fromId, to: toId });
  }
}

function extractLinksFromFile(file, rootDir, nodesById, edges, counters) {
  const { relPath, absPath } = file;
  if (!relPath.endsWith('.md')) return;
  let text;
  try { text = readFileSync(absPath, 'utf8'); } catch { return; }
  const re = /!?\[[^\]]*\]\(([^)]+)\)/g;
  const fromDir = dirname(absPath);
  const fromId = nodeId(relPath);
  let m;
  while ((m = re.exec(text))) {
    let target = m[1].trim();
    // drop optional "title" part: (path "title") or (path 'title')
    const spaceIdx = target.search(/\s+["']/);
    if (spaceIdx !== -1) target = target.slice(0, spaceIdx).trim();
    if (!target || target.startsWith('http:') || target.startsWith('https:') || target.startsWith('mailto:') || target.startsWith('#')) continue;
    target = target.split('#')[0].split('?')[0];
    if (!target) continue;
    const absTarget = pathResolve(fromDir, target);
    let resolved = null;
    try { if (statSync(absTarget).isFile()) resolved = absTarget; } catch { /* not found */ }
    if (!resolved) { counters.unresolvedLinks++; continue; }
    const targetRel = toPosix(relative(rootDir, resolved));
    if (targetRel.startsWith('..')) { counters.unresolvedLinks++; continue; }
    const toId = nodeId(targetRel);
    if (!nodesById.has(toId)) { counters.unresolvedLinks++; continue; }
    const id = `links~${fromId}~${toId}`;
    if (!edges.has(id)) edges.set(id, { id, rel: 'links', from: fromId, to: toId });
  }
}

// ────────────────────────────── rules.relations ──────────────────────────────

function resolveTemplateValue(value, rootDir, externalNodes, nodesById) {
  const trimmed = value.trim();
  const absCandidate = pathResolve(rootDir, trimmed);
  if (existsSync(absCandidate)) {
    const rel = toPosix(relative(rootDir, absCandidate));
    // ファイルシステムに実在するだけでは足りない — `rules.exclude` で除外されたパス
    // （実測: 構造図 JSON は自己参照を避けるため exclude
    // されている）は existsSync は true でも graph にノードが無く、参照すると dangling になる。
    // links/imports が `nodesById.has(toId)` で確かめているのと同じ確認をここでも行う。
    if (!rel.startsWith('..') && nodesById.has(nodeId(rel))) return { id: nodeId(rel) };
  }
  // External nodes (GRAPH_CONTRACT.md §4): id = ~ext/<namespace>/<name> — never ':' (§1).
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx !== -1) {
    const prefix = trimmed.slice(0, colonIdx);
    const name = trimmed.slice(colonIdx + 1);
    const id = `~ext/${prefix}/${name}`.replace(/:/g, '_'); // defensive: strip any further ':' from captured text
    // §16: 名前空間そのものをノードにし、その配下として親子を張る。外部ノードだけが平らだと
    // ① 要約図で配信先が 9 個の箱に散らばる（宛先は実際には 3 つしかない）
    // ② ドリルダウン（§7.4 は子の有無で判定）が外部にだけ効かない
    // の 2 つが起きる。リポジトリ側と同じ形にそろえる。
    const nsId = `~ext/${prefix}`.replace(/:/g, '_');
    // §36.12 外部の名前空間の上に **1 つだけ根**を置く（リポジトリ側のフォルダ根と同じ形）。
    // これがあると「外部をまとめて 1 箱で見る」図が、特別扱いのコードなしに書ける——
    // 図は根 `~ext` を選ぶだけでよく、エッジの集約（ownerIn の親たどり）が自然に効く。
    // ユーザー要望（2026-09-22）:「配信先を集約 1 箱にする」。全体像の図に公開先が 9 個
    // 並ぶ必要は無いが、「外へ出ていく」という事実は 1 本残したい、という分担。
    if (!externalNodes.has(EXT_ROOT)) {
      // ⚠ ここに description を書かないこと。`--no-descriptions`（説明を一切出さない指定）は
      //   「description/source/basis のキーがどこにも無い」ことを契約にしており、根に固定文を
      //   持たせると無条件でそれを破る（実測: extract.test.mjs の該当チェックが落ちた）。
      //   名前だけで意味が通るようにしてある。
      externalNodes.set(EXT_ROOT, { id: EXT_ROOT, type: 'external', name: 'External services', icon: 'world',
        props: { external: '*' } });
    }
    if (!externalNodes.has(nsId)) {
      externalNodes.set(nsId, { id: nsId, type: 'external', name: prefix, icon: 'folder', parent: EXT_ROOT, props: { external: prefix } });
    }
    if (!externalNodes.has(id)) {
      externalNodes.set(id, { id, type: 'external', name, parent: nsId, props: { external: prefix } });
    }
    return { id };
  }
  // 既存のパスでも "prefix:name" でもない ＝ 解決できない参照。GRAPH_CONTRACT.md §4 の
  // 一般則（"解決できない参照は捨てる（warning をログ）"）は links/imports と同じ扱い。
  // 以前はここで `~ext/other/<文字列>` を無条件に合成していたが、それは「テンプレートの
  // 書き手が意図して外部名を書いた」場合と「正規表現が本文から拾った文字列がたまたま
  // 実在パスでも prefix:name でもなかった」場合を区別できず、後者（例: rel:"references"
  // で CLAUDE.md のバッククォート片から拾ったが実在しないパス）でも箱ができてしまっていた。
  // 呼び出し側で null を見て「その行はエッジにしない・unresolvedRelations として数える」。
  return null;
}

// rule.pattern は行単位の正規表現。以前は `line.match(re)` を使っていたため、`g` フラグ付きでも
// **1 行に複数マッチしてもキャプチャグループが得られない**（`String.prototype.match` は g 付きだと
// フルマッチの配列を返し、グループを捨てる仕様）。実測: CLAUDE.md には 1 行に複数のバッククォート
// パスがある行が実在する（例: 「`.claude/skills/` およびブートストラップ（`docs/bootstraps/`）」）。
// `matchAll`（常に `g` 付きで呼ぶ）に切り替え、1 行から複数の一致を拾えるようにする。
// 既存の `pattern: "^...$"` 系の規則（配信ワークフローの MAP 行）は 1 行に高々 1 致なので挙動は不変。
function matchesForLine(re, line) {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g';
  return [...line.matchAll(new RegExp(re.source, flags))];
}

function applyRelationRules(relations, rootDir, fileList, nodesById, edges, externalNodes, counters) {
  for (const rule of relations) {
    let produced = 0;

    // §36.11 declared: true — 証拠が 1 件もリポジトリに無いが、人が面談で「知っている」と答えた
    // 関係（bin/bootstrap.mjs の EXTERNALS「他にありますか」経路）。実測（2026-09-22）: X /
    // Zenn / YouTube / TikTok のような「アカウントはあるがリポジトリ内に URL もトークンも
    // 一度も書かれていない」相手は、証拠ベースの rule（match+pattern でファイルを走査する
    // 下の通常経路）には**原理的に**乗らない——証拠が無いのだから当然マッチしない。
    // それでも面談は毎回「他にありますか」と聞くのに、答えを書き出す先が無かったのが穴。
    //
    // 通常の rule と同じ relations[] 配列に置けるようにし、match/pattern を持たない代わりに
    // from/to を**そのまま**（$1 等のテンプレート展開なし——そもそも一致した行が無い）解決する。
    // 再抽出のたびに rules.json から無条件に 1 本作り直すので、証拠ベースの rule のように
    // 「リポジトリの中身が変わったら黙って消える」ことがない（rules.json 自体を消さない限り消えない）。
    // 生成したエッジには props.provenance:"human" を立てる——GRAPH_CONTRACT.md §1 のノード props
    // が最初から想定している語彙（description/rationale/…/provenance/…）を、エッジ側でも
    // 同じ意味で使う。これが「証拠由来」と「人の宣言由来」を後から区別する唯一の目印になる
    // （証拠ベースの edge には props 自体を付けない＝無印は「証拠から来た」と読める）。
    if (rule.declared === true) {
      const from = resolveTemplateValue(String(rule.from ?? ''), rootDir, externalNodes, nodesById);
      const to = resolveTemplateValue(String(rule.to ?? ''), rootDir, externalNodes, nodesById);
      if (from && to) {
        const id = `${rule.rel}~${from.id}~${to.id}`;
        if (!edges.has(id)) edges.set(id, { id, rel: rule.rel, from: from.id, to: to.id, props: { provenance: 'human' } });
        counters.relations[rule.rel] = (counters.relations[rule.rel] || 0) + 1;
        produced = 1;
      } else {
        counters.unresolvedRelations[rule.rel] = (counters.unresolvedRelations[rule.rel] || 0) + 1;
      }
      if (!produced) {
        console.error(`  ⚠ relations[${rule.rel} → ${rule.to}] (declared・証拠なし): from/to を解決できませんでした`);
        counters.deadRelationRules = (counters.deadRelationRules || 0) + 1;
      }
      continue;
    }

    // この規則が 1 本でも線を作ったか。作らなかった規則は**黙って消えた関係**になる。
    //
    // ⚠ §36 の面談は証拠の行をそのまま pattern にして規則を作る。便利な反面、
    //   `uses: cloudflare/pages-action@v1` の @v1 が @v2 になるようなよくある変更で
    //   一致しなくなり、図から線が 1 本消える——それが誰にも気づかれないのが困る。
    //   ここで件数を見て、0 なら理由の候補まで添えて言う（ファイルが無いのか、
    //   ファイルはあるが行が変わったのか、を分けて言わないと直しようがない）。
    const matchingFiles = fileList.filter((f) => globMatch(rule.match, f.relPath, false));
    const re = new RegExp(rule.pattern, rule.flags || '');
    for (const file of matchingFiles) {
      // rule.match は glob で書くので、書き手が "**/*" のような広い glob を書けば意図せず画像等も
      // 拾える。他プロジェクトでも使う汎用ツールなので、拡張子ベースの防御を1つ通しておく
      // （isBinaryOrImagePath — §12.5 の openKindOfPath 参照）。
      if (isBinaryOrImagePath(file.relPath)) continue;
      let text;
      try { text = readFileSync(file.absPath, 'utf8'); } catch { continue; }
      for (const line of text.split(/\r?\n/)) {
        for (const m of matchesForLine(re, line)) {
          const subst = (tpl) => tpl.replace(/\$([1-9])/g, (_, d) => m[Number(d)] ?? '');
          const fromVal = subst(rule.from);
          const toVal = subst(rule.to);
          const from = resolveTemplateValue(fromVal, rootDir, externalNodes, nodesById);
          const to = resolveTemplateValue(toVal, rootDir, externalNodes, nodesById);
          if (!from || !to) { counters.unresolvedRelations[rule.rel] = (counters.unresolvedRelations[rule.rel] || 0) + 1; continue; }
          const id = `${rule.rel}~${from.id}~${to.id}`;
          if (!edges.has(id)) edges.set(id, { id, rel: rule.rel, from: from.id, to: to.id });
          counters.relations[rule.rel] = (counters.relations[rule.rel] || 0) + 1;
          produced++;
        }
      }
    }
    if (!produced) {
      const why = matchingFiles.length === 0
        ? `match '${rule.match}' に当たるファイルが無い`
        : `${matchingFiles.length} 件のファイルに当たったが、pattern に一致する行が無い（行の中身が変わった可能性）`;
      console.error(`  ⚠ relations[${rule.rel} → ${rule.to}]: 線を 1 本も作れなかった — ${why}`);
      counters.deadRelationRules = (counters.deadRelationRules || 0) + 1;
    }
  }
}

// ────────────────────────────── open: preview / href (GRAPH_CONTRACT.md §12.5) ──────────────────────────────
// G14-B — the extractor side of "open" (§12 ノードの実体を開く). Three independent, additive
// pieces, each a no-op when its rules key / CLI flag is absent (so existing outputs, and rules
// files that don't opt in, stay byte-identical):
//   1. rules.sourceRoot -> project.sourceRoot            (applied directly in main())
//   2. --preview[=bytes] + rules.preview                 (applyPreviews, below)
//   3. rules.hrefs + rules.externals -> props.href        (applyFileHrefs / applyExternalHrefs)

// 2026-09-21: 「読みに行ってよいか」を拡張子から決める判定はこの1つに一本化した
// （tools/tazuna/engine/GRAPH_CONTRACT_33.part.md §33 参照。CLAUDE.md「同型の問題を1か所だけ
// 直さない」規律）。以前はここに独自の拡張子集合（BINARY_EXTS）を持っていたが、GRAPH_CONTRACT.md
// §12.5 の openKindOfPath（ブラウザが「開く」ときに binary/image/html/text のどれとして扱うかの
// 判定）と別々に保守しており、2つがズレる余地があった。openKindOfPath は src/model.js が唯一の
// export で中身の集合（OPEN_BINARY_EXTS 等）は公開していないため、ここでは戻り値だけを見る。
// kind が binary/image のものは中身を読まない（説明抽出・preview・import/link 走査の3か所すべて
// がこれに従う）。拡張子だけでは新奇なバイナリを取りこぼすので、readForPreview の NUL バイト
// sniff（下記）が最終防衛。
// ⚠ 旧 BINARY_EXTS には openKindOfPath 側に無い拡張子（.tar .jar .class .exe .dll .so .dylib
// .pyc .o .a）があった。単一の判定に寄せる方針を優先し、それらの拡張が要るなら src/model.js の
// OPEN_BINARY_EXTS 側で足す変更として §33 に書いた（src/ はこのタスクの担当外）。
function isBinaryOrImagePath(relPath) {
  const kind = openKindOfPath(relPath);
  return kind === 'binary' || kind === 'image' || kind === 'stl';   // §78 STL は 3D 表示で開く。テキストとして読まない
}

// Reads at most `maxBytes` (+1 sentinel byte, to detect truncation without reading the whole
// file) via a bounded pread — never loads a huge file fully into memory just to preview its head.
// Returns { binary: true } if a NUL byte appears in the first 1KB (or the requested window, if
// smaller), else { binary: false, buf, truncated }.
function readForPreview(absPath, maxBytes) {
  const probeLen = Math.max(1024, maxBytes) + 1;
  const fd = openSync(absPath, 'r');
  let buf, bytesRead;
  try {
    buf = Buffer.alloc(probeLen);
    bytesRead = readSync(fd, buf, 0, probeLen, 0);
  } finally {
    closeSync(fd);
  }
  const probe = buf.subarray(0, Math.min(bytesRead, 1024));
  if (probe.includes(0)) return { binary: true };
  const truncated = bytesRead > maxBytes;
  return { binary: false, buf: buf.subarray(0, Math.min(bytesRead, maxBytes)), truncated };
}

// A byte cap can land mid-UTF-8-character. Walk back from the end over continuation bytes
// (0x80..0xBF) until a lead byte (or ASCII byte); if that lead byte declares a sequence length
// longer than the bytes actually remaining in `buf`, the sequence was cut — drop it entirely so
// `.toString('utf8')` never has to guess (Node would otherwise silently emit U+FFFD).
function trimIncompleteUtf8(buf) {
  const len = buf.length;
  for (let back = 1; back <= 4 && back <= len; back++) {
    const byte = buf[len - back];
    if ((byte & 0xc0) === 0x80) continue; // continuation byte — keep walking back
    let seqLen;
    if ((byte & 0x80) === 0x00) seqLen = 1;
    else if ((byte & 0xe0) === 0xc0) seqLen = 2;
    else if ((byte & 0xf0) === 0xe0) seqLen = 3;
    else if ((byte & 0xf8) === 0xf0) seqLen = 4;
    else seqLen = 1; // stray continuation-less high bit; not valid UTF-8 either way
    if (seqLen > back) return buf.subarray(0, len - back); // sequence needs more bytes than we have
    break; // complete sequence (or plain ASCII) — nothing to trim
  }
  return buf;
}

// Strip control characters (keep \n and \t — GRAPH_CONTRACT.md §12.5).
function stripControlChars(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

// For each text file matched by rules.preview.match (or every file, if rules.preview.match is
// absent), embeds up to opts.maxBytes of its head as props.preview / props.previewTruncated.
// opts is null when --preview was not passed on the CLI (feature fully off — GRAPH_CONTRACT.md
// §12.5: "既定 off"). Returns { count, bytes } for the stderr summary.
function applyPreviews(fileList, nodesById, opts) {
  if (!opts) return { count: 0, bytes: 0 };
  const { maxBytes, match } = opts;
  let count = 0;
  let bytes = 0;
  for (const file of fileList) {
    if (match && !match.some((g) => globMatch(g, file.relPath, false))) continue;
    if (isBinaryOrImagePath(file.relPath)) continue;
    const node = nodesById.get(nodeId(file.relPath));
    if (!node) continue;
    let probe;
    try { probe = readForPreview(file.absPath, maxBytes); } catch { continue; }
    if (probe.binary) continue;
    const text = stripControlChars(trimIncompleteUtf8(probe.buf).toString('utf8'));
    if (!node.props) node.props = {};
    node.props.preview = text;
    if (probe.truncated) node.props.previewTruncated = true;
    count++;
    bytes += Buffer.byteLength(text, 'utf8');
  }
  return { count, bytes };
}

// rules.hrefs / rules.externals template substitution: only ${path} and ${name} are defined
// (GRAPH_CONTRACT.md §12.5) — anything else is left as literal text rather than guessed at.
function applyHrefTemplate(tpl, vars) {
  return tpl.replace(/\$\{(\w+)\}/g, (m, key) => (key in vars ? vars[key] : m));
}

// rules.hrefs: first match wins (array order), applies to real file/folder nodes only
// (external nodes have no props.path and are handled by applyExternalHrefs instead).
function applyFileHrefs(nodes, hrefs, dirSet) {
  if (!hrefs || !hrefs.length) return 0;
  let count = 0;
  for (const n of nodes.values()) {
    if (!n.props || typeof n.props.path !== 'string' || !n.props.path) continue; // skip external nodes + root
    const relPath = n.props.path;
    const isDir = dirSet.has(n.id);
    const rule = hrefs.find((r) => r && r.match && globMatch(r.match, relPath, isDir));
    if (!rule || !rule.url) continue;
    n.props.href = applyHrefTemplate(rule.url, { path: relPath, name: n.name });
    // §82 hrefs の行の "label" は「開く」ボタンの文言になる（例: "コード解析を開く"）
    if (typeof rule.label === 'string' && rule.label.trim()) n.props.openLabel = rule.label.trim();
    count++;
  }
  return count;
}

// Joins an externals baseUrl + the rest of an external node's id without doubling '/'.
function joinBaseUrl(baseUrl, rest) {
  const b = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  const r = rest.startsWith('/') ? rest.slice(1) : rest;
  return b + r;
}

// rules.externals: an external node id is always `~ext/<namespace>/<rest>` (§1/§4) — split off
// the namespace and look it up. Nodes under a namespace with no rules.externals entry are left
// without a href (§12.1: "1〜3 のどれも無いノードは「開く」を出さない").
function applyExternalHrefs(nodes, externals) {
  if (!externals) return 0;
  let count = 0;
  const PREFIX = '~ext/';
  for (const n of nodes.values()) {
    if (n.type !== 'external' || typeof n.id !== 'string' || !n.id.startsWith(PREFIX)) continue;
    const rest = n.id.slice(PREFIX.length);
    const slashIdx = rest.indexOf('/');
    // §16: 名前空間ノード（~ext/<ns>）は配信先そのもの＝baseUrl の root を開く。
    // ここで continue すると、要約図に出る「配信先の箱」だけが開けない相手になる。
    const ns = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
    const path = slashIdx === -1 ? '' : rest.slice(slashIdx + 1);
    const cfg = externals[ns];
    if (!cfg || !cfg.baseUrl) continue;
    if (!n.props) n.props = {};
    n.props.href = joinBaseUrl(cfg.baseUrl, path);
    count++;
    // 開発メモ §4: 名前空間ノードは id（"host_prod" 等）がそのまま name になっていたため、
    // 図から見てもホストの正体が読めなかった。rules.externals[ns].name/description を
    // 名前空間ノード（rest に '/' が無い＝配信先そのもの）にだけ載せる。子ノード（個々の
    // 配信パス）は最後のパス segment が既に十分説明的なので触らない。scopes（applyScopes）と
    // 同じ流儀で descriptionSource は付けない — rules.json という「宣言」であって
    // harvestDescriptions が拾う「抽出」ではないため、§9 の鮮度追跡（source/ai/human）の
    // 対象外（scopes.description も同様に無印）。
    if (slashIdx === -1) {
      if (cfg.name) n.name = cfg.name;
      if (cfg.description) n.props.description = cfg.description;
      // §36 カテゴリ: 名前空間ノード（~ext/<ns>）にだけ icon と tags:["layer:<category>"] を付ける。
      // ⚠ 配下の個別ノード（~ext/<ns>/<name>）には付けない——グラフを汚さない、という原則を
      //   description と同じ流儀で守る。これにより図の layerBy:"tag:layer:" が外部にも効き、
      //   カテゴリごとに帯が分かれる（従来の externalsLayer は「配信先をまとめて1段」だったので、
      //   これで初めて「公開先」「課金・取引」「実行基盤」…が別の帯になる）。
      const catalog = loadServiceCatalog();
      const category = categoryForExternal(ns, cfg, catalog);
      const icon = iconForExternal(cfg, category, catalog);
      if (icon) n.icon = icon; // rules.externals[key].icon が明示されていれば iconForExternal がそれを返す＝最優先
      if (category) {
        const tag = `layer:${category}`;
        if (!n.tags) n.tags = [];
        if (!n.tags.includes(tag)) n.tags.push(tag);
      }
    }
  }
  return count;
}

// ────────────── description harvesting (GRAPH_CONTRACT.md §9.2 — source 層) ──────────────
// 「リポジトリ自身から機械的に取れる 1 行」だけを生成 graph に入れる（AI 不要・決定的）。
// human / ai の説明は overlay 側にあり、ここでは絶対に作らない（§9.4 の不変条件）。
// 取得できなければ props.description キー自体を作らない（空文字列を置かない）。

const DESC_MAX = 120;           // 正規化後の上限（… を含めてこの長さに収める）
const DESC_HEAD_BYTES = 65536;  // 説明は必ず先頭にある。巨大ファイルを丸読みしない
const DESC_JSON_MAX = 2 * 1024 * 1024; // JSON.parse する上限（top-level description のため全文が要る）

function shortHash(text) {
  return createHash('sha1').update(String(text), 'utf8').digest('hex').slice(0, 8);
}

// 実測 2026-09-21（開発メモ 項目「除外の原則廃止」）: 旧実装は `readFileSync(absPath)` で**全体**を
// 読んでから `limit` へ切っていた。`limit` という名前なのに全読みしていたのは巨大ファイルに対して
// 「必要な分だけ取る」（§12.5 の readForPreview と同じ方針）になっていなかったため。
// pread で先頭 `limit` バイトだけを取る（readForPreview と同じ形。ここでは preview 用の
// NUL バイトsniffは不要 — 呼び出し元（harvestDescriptions）は既に DESCRIBERS のキー
// （.md/.js/.py/.json/.yml 等のテキスト系拡張子）でしか呼んでおらず、バイナリはここへ来ない）。
function readTextHead(absPath, limit = DESC_HEAD_BYTES) {
  let fd;
  try {
    const st = statSync(absPath);
    if (!st.isFile()) return null;
    const len = Math.min(st.size, limit);
    if (len === 0) return '';
    fd = openSync(absPath, 'r');
    const buf = Buffer.alloc(len);
    const bytesRead = readSync(fd, buf, 0, len, 0);
    return trimIncompleteUtf8(buf.subarray(0, bytesRead)).toString('utf8');
  } catch { return null; } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed / never opened */ } }
  }
}

// 1 行化 → 先頭の markdown / JSDoc マーカー除去 → 120 字で切る。
// 記号だけになったもの（`# ---` など）は「説明なし」として捨てる。
function normalizeDesc(raw) {
  if (raw == null) return null;
  let s = String(raw).replace(/\p{Cc}/gu, ' ');
  // インライン markdown を落として「読める 1 行」にする（残すと `**` や `](…)` が説明に紛れ込む）
  s = s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')   // 画像 → alt
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')    // リンク → テキスト
    .replace(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, '$1') // wiki リンク
    .replace(/\*\*([\s\S]+?)\*\*/g, '$1')       // 太字
    .replace(/__([^_\s][\s\S]*?)__/g, '$1')     // 太字（_ 記法・__init__ 等を壊さないよう非空白始まり限定）
    .replace(/\*\*/g, '')                       // 閉じ忘れの残骸
    .replace(/(^|[\s(（「『【])\*([^*\n]+?)\*(?=$|[\s)）」』】。、，,.!?])/g, '$1$2') // 斜体（対で囲まれたものだけ）
    .replace(/`/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 8; i++) {
    const t = s.replace(/^(?:#{1,6}|>+|[*+\-–—]|\/\/+|\/\*+|\*)\s*/, '');
    if (t === s) break;
    s = t;
  }
  s = s.replace(/\s*\*+\/\s*$/, '').trim();
  if (!s || !/[\p{L}\p{N}]/u.test(s)) return null;
  return clipDesc(s);
}

// 語／文の切れ目で切って … を足す（… 込みで DESC_MAX 以内）。
function clipDesc(s) {
  if (s.length <= DESC_MAX) return s;
  const head = s.slice(0, DESC_MAX - 1);
  const sentence = head.match(/^[\s\S]*[。．！？!?]/);
  let cut = sentence && sentence[0].length >= 40 ? sentence[0] : null;
  if (!cut) {
    const sp = head.lastIndexOf(' ');
    cut = sp >= 40 ? head.slice(0, sp) : head;
  }
  return cut.replace(/[\s、，,・:：;；(（[【]+$/, '') + '…';
}

// 最初の 1 文。ただし「et al.」「e.g.」等の略語・見出し番号（`1.`）では切らない
// （実測: `Ahn et al.` `1.` という説明が生まれた）。短すぎる候補は次の区切りまで伸ばす。
const SENTENCE_ABBR = /(?:^|[\s(（])(?:et al|e\.g|i\.e|cf|vs|resp|approx|Fig|No|Vol|Dr|Mr|Ms|Mrs|St|etc|ibid|pp|al)\.$/i;
const MIN_SENTENCE = 6; // 「1.」「2.」のような見出し番号だけを弾く長さ（日本語の短文は活かす）

function firstSentence(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  const re = /[。！？]|[.!?](?=\s|$)/g;
  let m;
  while ((m = re.exec(s))) {
    const cand = s.slice(0, m.index + 1);
    if (cand.trim().length < MIN_SENTENCE) continue;        // `1.` のような見出し番号・極端に短い断片
    if (SENTENCE_ABBR.test(cand)) continue;                 // 略語のピリオド
    // イニシャル（"J. Smith"）。⚠ 括弧の直後も見る——実測 2026-09-27: `Python port of
    // GFMS.F (H. Iwashita…` が `(H.` で切れた。空白のみを境界にしていたため。
    if (/[\s(（[【]\p{Lu}\.$/u.test(cand)) continue;
    return cand.trim();
  }
  return s.trim();
}

function splitFrontmatter(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  return m ? { front: m[1], body: text.slice(m[0].length) } : { front: '', body: text };
}

// YAML frontmatter の `description:`（同一行の値 / `|`・`>` ブロックスカラーの双方）
function frontmatterValue(front, key) {
  if (!front) return null;
  const lines = front.split(/\r?\n/);
  const re = new RegExp(`^${key}\\s*:\\s*(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    let v = m[1].trim();
    if (/^[|>][-+]?$/.test(v) || v === '') {
      const block = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (!lines[j].trim()) { if (block.length) break; else continue; }
        if (!/^\s/.test(lines[j])) break;
        block.push(lines[j].trim());
      }
      v = block.join(' ');
    }
    v = v.replace(/^['"]|['"]$/g, '').trim();
    return v || null;
  }
  return null;
}

// `**Version**: 1.3` のような「太字キー: 値」のメタ行。文書の説明ではないので、
// 後ろに本文があるなら読み飛ばす（実測: Document ID / Date / Version が説明になっていた）。
const META_LINE = /^>?\s*(?:\*\*[^*\n]{1,30}\*\*\s*[:：]|\*[^*\n]{1,40}[:：][^*\n]{0,40}\*(?:\s|$))/;

// 最初の「段落」＝見出し・バッジ画像・水平線・表・HTML コメントを飛ばした最初の非空行の連なり。
// 行頭の引用記号 `>` は落として繋ぐ（繋いだ途中に `>` が残ると読めない）。
function firstParagraph(md) {
  const paragraphs = [];
  let buf = [];
  const flush = () => { if (buf.length) paragraphs.push(buf); buf = []; };
  for (const raw of String(md || '').split(/\r?\n/)) {
    const line = raw.trim().replace(/^>+\s*/, '');
    if (!line) { flush(); if (paragraphs.length >= 4) break; continue; }
    if (/^(?:```|~~~)/.test(line)) { flush(); break; }
    if (/^#{1,6}\s/.test(line)) { flush(); continue; }
    if (!buf.length && /^(?:!\[|\[!\[|<!--|<|-{3,}$|={3,}$|\|)/.test(line)) continue;
    if (buf.length && /^\|/.test(line)) { flush(); continue; }
    buf.push(line);
  }
  flush();
  // メタ行（**Version**: 1.0 / *Last Updated: …*）だけの段落は説明ではない。本文の段落まで送る。
  const pick = paragraphs.find((p) => p.some((l) => !META_LINE.test(l))) || paragraphs[0] || [];
  const firstReal = pick.findIndex((l) => !META_LINE.test(l));
  return (firstReal > 0 ? pick.slice(firstReal) : pick).join(' ').trim();
}

function describeMarkdown(text) {
  const { front, body } = splitFrontmatter(text);
  const fd = frontmatterValue(front, 'description');
  if (fd) return { value: fd, raw: fd };
  const idx = body.search(/^#{1,6}\s+\S/m);
  if (idx === -1) return null;
  const after = body.slice(idx).replace(/^#{1,6}\s+.*(?:\r?\n|$)/, '');
  const para = firstParagraph(after);
  if (!para) return null;
  return { value: firstSentence(para), raw: para };
}

// 先頭のブロックコメント `/** … */` または `//` 連続行（shebang は飛ばす）
function leadingComment(text) {
  let s = String(text).replace(/^﻿/, '');
  if (s.startsWith('#!')) s = s.slice(s.indexOf('\n') + 1);
  s = s.replace(/^\s+/, '');
  if (s.startsWith('/*')) {
    const end = s.indexOf('*/');
    return end === -1 ? s.slice(0, 4000) : s.slice(0, end + 2);
  }
  if (s.startsWith('//')) {
    const out = [];
    for (const line of s.split(/\r?\n/)) {
      if (!/^\s*\/\//.test(line)) break;
      out.push(line);
    }
    return out.join('\n');
  }
  return null;
}

// ツール指示行（eslint/ts/prettier/…）は説明ではない
const JS_NOISE = /^(?:eslint|jshint|jslint|globals?\b|prettier|@ts-|c8\b|istanbul|@license|@copyright|Copyright|SPDX-|=+$|-+$)/i;

// 折り返された行を 1 つの段落へ戻す。
// ⚠ 日本語は語間に空白を入れないので、CJK どうしの継ぎ目では空白を入れない
//   （入れると「…付加質量・ 減衰…」のような不自然な隙間が説明に残る）。
const CJK_END = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。、）」』】・…]$/u;
const CJK_START = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}（「『【]/u;
function joinWrapped(lines) {
  let out = '';
  for (const raw of lines) {
    const line = String(raw).trim();
    if (!line) continue;
    if (!out) { out = line; continue; }
    out += (CJK_END.test(out) && CJK_START.test(line)) ? line : ' ' + line;
  }
  return out;
}

// docstring / 先頭コメントの**最初の段落**（空行まで）。行単位で切らないための共通処理。
//
// ⚠ 段落なら何でも繋ぐ、ではない。**見出し行の直後に本文が続く**書き方はよくあり、
//   素直に繋ぐと「…設計書 — ビルドスクリプト数値はすべて…」のような一続きの別物ができる
//   （実測 2026-09-27: `doc/build_doc.mjs`）。繋ぐのは**折り返された行だけ**にする。
//   見分け方: 折り返された行は右端まで届いているので**長い**。見出し行は短い。
//   実測で 40 字を境にすると、英語の docstring（73 字で折り返し）は繋がり、
//   日本語の見出し（30 字前後）は繋がらない。
const WRAP_MIN = 40;
function leadingParagraph(lines) {
  const para = [];
  for (const raw of lines) {
    const line = String(raw).trim();
    if (!line) { if (para.length) break; continue; }
    // 直前の行が短ければ、そこで文は終わっている＝続きではない
    if (para.length && para[para.length - 1].length < WRAP_MIN) break;
    para.push(line);
  }
  return joinWrapped(para);
}

function describeJs(text) {
  const block = leadingComment(text);
  if (!block) return null;
  const lines = block.split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\/\*+|\*\/|\*|\/\/+)\s?/, '').replace(/\s*\*+\/\s*$/, '').trim())
    .filter(Boolean);
  const tag = lines.find((l) => /^@file(?:overview)?\b/.test(l));
  if (tag) {
    const v = tag.replace(/^@file(?:overview)?\s*/, '').trim();
    if (v) return { value: v, raw: v };
  }
  // ⚠ 1 行目だけを取らない。折り返された文が改行で切れ、`…with the mirror images the` のような
  //   尻切れの説明になる（実測 2026-09-27: tool_x の英語 docstring で多発）。
  //   段落へ戻してから**最初の 1 文**を取る（firstSentence は略語のピリオドを避ける）。
  const from = lines.findIndex((l) => !/^@/.test(l) && !JS_NOISE.test(l));
  if (from < 0) return null;
  const para = leadingParagraph(lines.slice(from).filter((l) => !JS_NOISE.test(l)));
  return para ? { value: firstSentence(para), raw: para } : null;
}

function describePy(text) {
  const lines = String(text).split(/\r?\n/);
  let i = 0;
  while (i < lines.length && (!lines[i].trim() || lines[i].trim().startsWith('#'))) i++;
  const rest = lines.slice(i).join('\n');
  const m = rest.match(/^[rubRUBfF]{0,2}("""|''')([\s\S]*?)\1/);
  if (!m) return null;
  // ⚠ describeJs と同じ理由で 1 行目だけを取らない（折り返しで文が切れる）
  const para = leadingParagraph(m[2].split(/\r?\n/));
  return para ? { value: firstSentence(para), raw: para } : null;
}

function describeJson(text) {
  let obj;
  try { obj = JSON.parse(text); } catch { return null; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const d = obj.description;
  return typeof d === 'string' && d.trim() ? { value: d, raw: d } : null;
}

// 先頭のコメントブロック内の最初の「中身のある」# 行だけ（本文に入ったら諦める）
function describeYaml(text) {
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith('#')) return null;
    const v = line.replace(/^#+\s*/, '').trim();
    if (v && /[\p{L}\p{N}]/u.test(v)) return { value: v, raw: v };
  }
  return null;
}

const FOLDER_DESC_FILES = ['README.md', 'readme.md', 'CLAUDE.md'];

function describeFolder(absDir) {
  for (const name of FOLDER_DESC_FILES) {
    const text = readTextHead(join(absDir, name));
    if (text == null) continue;
    const { front, body } = splitFrontmatter(text);
    const fd = frontmatterValue(front, 'description');
    if (fd) return { value: fd, raw: fd, file: name };
    const para = firstParagraph(body);
    if (!para) continue;
    return { value: firstSentence(para), raw: para, file: name };
  }
  return null;
}

// ────────────── §41 中身の内訳（props.composition） ──────────────
// 「説明」ではなく「**数えたら分かること**」。データファイルとフォルダには書き手の意図が
// どこにも書かれていないことが多く、実測 2026-09-27 では tool_x の 129 件のうち
// 51 件（.csv 19・.json 15・フォルダ 10 ほか）が説明ゼロ＝図の上ではパスしか出ていなかった。
// 列名・キー・拡張子の内訳は**機械が中身から決定的に取れる**ので、それを出す。
//
// ⚠ `description` には入れない。混ぜると「説明が無い」ことが**見えなくなる**——
//   カバレッジが埋まったように見えて、実際には誰も意図を書いていない状態が隠れる。
//   別のキーにして UI でも淡色の別行に出し、欠落は欠落のまま数えられるようにする。
// ⚠ `--no-descriptions` では出さない（harvestDescriptions の中で作るので自動的にそうなる）。

const COMP_MAX_COLS = 6;      // 並べる列名・キーの上限（多いと 1 行に収まらない）
const COMP_MAX_EXTS = 4;      // フォルダの内訳に出す拡張子の種類

// CSV/TSV の 1 行を分ける（引用符の中の区切りは無視する最小限の実装）
function splitDelimited(line, delim) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; continue; }
    if (c === delim && !q) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function composeDelimited(text, delim, truncated) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return null;
  const head = splitDelimited(lines[0], delim);
  if (head.length < 2) return null;                       // 1 列だけなら「表」と呼ぶ価値が薄い
  const numeric = head.every((h) => h !== '' && !Number.isNaN(Number(h)));
  const rows = Math.max(0, lines.length - (numeric ? 0 : 1));
  const rowText = `${rows}${truncated ? '+' : ''} 行`;
  if (numeric) return `${head.length} 列 / ${rowText}（見出し行なし）`;
  const shown = head.slice(0, COMP_MAX_COLS).filter(Boolean);
  const more = head.length > shown.length ? ` 他 ${head.length - shown.length}` : '';
  return `列 ${head.length}: ${shown.join(', ')}${more} / ${rowText}`;
}

function composeJson(text) {
  let obj;
  try { obj = JSON.parse(text); } catch { return null; }
  if (Array.isArray(obj)) {
    const first = obj.find((x) => x && typeof x === 'object' && !Array.isArray(x));
    const keys = first ? Object.keys(first).slice(0, COMP_MAX_COLS) : [];
    return `${obj.length} 件の配列${keys.length ? `（各要素のキー: ${keys.join(', ')}）` : ''}`;
  }
  if (!obj || typeof obj !== 'object') return null;
  const keys = Object.keys(obj);
  if (!keys.length) return null;
  const shown = keys.slice(0, COMP_MAX_COLS);
  const more = keys.length > shown.length ? ` 他 ${keys.length - shown.length}` : '';
  return `キー ${keys.length}: ${shown.join(', ')}${more}`;
}

// フォルダは「直下に何が何件あるか」。⚠ 数えるのは**ノードとして残っている子**だけ＝
// 除外されたファイルは件数にも名前にも出ない（§13/§27）。
// ⚠ サブフォルダを「拡張子なしのファイル」と混ぜない（実測: `data` が
//   「1 件（（拡張子なし） 1）」と出て、中身がフォルダ 1 つであることが読めなかった）。
function composeFolder(kids) {
  if (!kids || !kids.length) return null;
  const byExt = new Map();
  let dirs = 0;
  for (const k of kids) {
    if (k.isDir) { dirs++; continue; }
    const i = String(k.name).lastIndexOf('.');
    const ext = i > 0 ? String(k.name).slice(i).toLowerCase() : '拡張子なし';
    byExt.set(ext, (byExt.get(ext) || 0) + 1);
  }
  const sorted = [...byExt].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shown = sorted.slice(0, COMP_MAX_EXTS).map(([e, n]) => `${e} ${n}`);
  const rest = sorted.length - shown.length;
  const parts = [];
  if (dirs) parts.push(`フォルダ ${dirs}`);
  parts.push(...shown);
  if (rest) parts.push(`他 ${rest} 種`);
  if (!parts.length) return null;
  return `${kids.length} 件（${parts.join(' / ')}）`;
}

const COMPOSERS = {
  '.csv': (t, o) => composeDelimited(t, ',', o.truncated),
  '.tsv': (t, o) => composeDelimited(t, '\t', o.truncated),
  '.json': (t) => composeJson(t),
};

const DESCRIBERS = {
  '.md': describeMarkdown, '.markdown': describeMarkdown,
  '.js': describeJs, '.mjs': describeJs, '.cjs': describeJs, '.ts': describeJs, '.tsx': describeJs, '.jsx': describeJs,
  '.py': describePy,
  '.json': describeJson,
  '.yml': describeYaml, '.yaml': describeYaml,
};

// 生成ノードへ props.description / descriptionSource:"source" / descriptionBasis を入れる。
// 返り値の basis マップは overlay（ai/human）の鮮度判定（§9.3）に使う。
function harvestDescriptions(rootDir, nodes, dirSet) {
  // 子の一覧。名前だけでなく**フォルダかどうか**も持つ（§41 の内訳でサブフォルダを
  // 「拡張子なしのファイル」と混ぜないため）。
  const childNames = new Map();
  for (const n of nodes.values()) {
    if (!n.parent) continue;
    if (!childNames.has(n.parent)) childNames.set(n.parent, []);
    childNames.get(n.parent).push({ name: n.name, isDir: dirSet.has(n.id) });
  }
  const basisOf = new Map();
  const stats = { folder: 0, file: 0, byExt: {} };
  for (const n of nodes.values()) {
    if (!n.props || typeof n.props.path !== 'string') continue; // external ノード等
    const abs = n.props.path ? join(rootDir, n.props.path) : rootDir;
    const isDir = dirSet.has(n.id);
    let hit = null, basisText = null, comp = null;
    if (isDir) {
      hit = describeFolder(abs);
      const kids = (childNames.get(n.id) || []).slice();
      // ⚠ 基準ハッシュ（§9.3）は**従来と同じ作り方**を保つ: 名前だけを既定の順で並べる。
      //   並べ方を変えるとファイルが何も変わっていないのに overlay の説明が一斉に「要再確認」に
      //   なる（実測: localeCompare へ変えた版で stale が 39→50 に増えた）。
      basisText = (hit ? hit.raw : '') + '\n' + kids.map((k) => k.name).sort().join('\n');
      comp = composeFolder(kids);                        // §41 何が何件あるか
    } else {
      const ext = String(n.props.ext || '').toLowerCase();
      const fn = DESCRIBERS[ext];
      const cfn = COMPOSERS[ext];
      if (fn || cfn) {
        // 1 ファイルにつき読むのは 1 回。json だけは top-level を見るために上限が別（全文が要る）
        const isJson = ext === '.json';
        const limit = isJson ? DESC_JSON_MAX : DESC_HEAD_BYTES;
        let size = 0;
        try { size = statSync(abs).size; } catch { size = 0; }
        const text = isJson && size > limit ? null : readTextHead(abs, limit);
        if (text != null) {
          if (fn) { try { hit = fn(text); } catch { hit = null; } }
          if (cfn) { try { comp = cfn(text, { truncated: size > limit }); } catch { comp = null; } }
        }
      }
      if (hit) basisText = hit.raw;
    }
    if (comp) { n.props.composition = comp; stats.composition = (stats.composition || 0) + 1; }
    if (basisText != null) basisOf.set(n.id, shortHash(basisText));
    const value = hit ? normalizeDesc(hit.value) : null;
    if (!value) continue;
    n.props.description = value;
    n.props.descriptionSource = 'source';
    n.props.descriptionBasis = basisOf.get(n.id);
    if (isDir) stats.folder++;
    else { stats.file++; const e = n.props.ext || '(none)'; stats.byExt[e] = (stats.byExt[e] || 0) + 1; }
  }
  return { basisOf, stats };
}

// §9.3 鮮度: overlay 由来（ai / human）の説明が、いま取れる基準ハッシュと食い違っていたら
// 生成側に descriptionStale:true を立てる。**overlay ファイルは絶対に書き換えない**。
function flagStaleDescriptions(output, basisOf) {
  let stale = 0;
  for (const n of output.graph.nodes) {
    const p = n.props;
    if (!p || (p.descriptionSource !== 'ai' && p.descriptionSource !== 'human') || !p.descriptionBasis) continue;
    const current = basisOf.get(n.id);
    if (current && current !== p.descriptionBasis) { p.descriptionStale = true; stale++; }
  }
  return stale;
}

// ────────────────────────────── views ──────────────────────────────

function baseView(meta, select, layout) {
  return { meta, select, layout, layers: [{ id: 'base' }], nodes: [], edges: [], groups: [] };
}

// GRAPH_CONTRACT.md §7.1 (layout.node — compact default derived-node size) and §7.3
// (progressive expansion — a depth-1 default view with an explicit, empty `expanded[]` so the
// tree starts collapsed and views/toggles the same way whether or not the viewer has expanded
// anything yet).
// G13: ラベルの基準を 13px → 15px（サブラベル 10 → 11px）へ上げたので、2 行（サブラベル＋ラベル）が
// 収まる高さも一緒に上げる。44 のままだと flat レンダラの sublabelMinH() を割り、親パスが
// ツールチップへ落ちて箱から消える。幅は deriveViews がラベル実測から自動で広げる（§7.1 追補）。
const DEFAULT_VIEW_NODE_SIZE = { w: 170, h: 50 };

// G17: ビューの表示名。**関係の id（imports/publishes/links/contains）は変えない** —
// これらは graph.edges[].rel の値で、rules・overlay・保存済み JSON が依存する契約語だから。
// 変えるのは**人が VIEWS 一覧で読む名前**だけ。
//
// 「imports は一般的か？」への答え: 依存グラフの用語としては正確で一般的（実際 import 文から
// 採った関係そのもの）。ただし **一覧に並ぶ見出しとしては「何が分かる図か」を伝えていない**。
// 逆に edge / related to のような汎用語に替えると、contains・links・publishes と区別が
// つかなくなり**情報が減る**ので採らない。関係名は括弧で残し、頭に用途を置く形にした。
//
// ⚠ **名前は英語で書く**（2026-09-19）。一度ここを日本語にしたが、このファイルは
// 他リポジトリへそのままコピーされる**可搬なツール本体**なので、日本語を焼き込むと
// 配布先で読めない名前が出る。id・ファイル名が英語である以上、それを指す名前も英語で揃える。
// 説明文（caption）は読み手の言語なので rules の `lang` で切り替える（下の CAPTION）。
const REL_VIEW_TITLE = {
  imports: 'Dependencies (imports)',
  publishes: 'Publish flow (publishes)',
  links: 'References (links)',
  contains: 'Containment (contains)',
  references: 'Named paths (references)',
};
const relViewTitle = rel => REL_VIEW_TITLE[rel] || `Relation: ${rel}`;

// rel ごとに「何から抽出したか」の一文。`links`/`imports`/`contains` は抽出器の組み込みなので
// ここに持つ（GRAPH_CONTRACT.md §26）。rules.relations[*] で足したカスタム rel（`publishes`
// `references` 等）は rules 側の description を使う（buildSummaryViews に渡される relDescriptions）。
// summaryCaption はここと relDescriptions を突き合わせ、**その図に実際に出ている rel だけ**を書く
// （固定文字列にすると他プロジェクトへコピーしたとき rules 次第で嘘になる — §23.7 と同じ理由）。
const REL_BUILTIN_DESCRIPTION = {
  en: {
    links: 'Markdown relative links/images',
    imports: 'JS/TS/Python import or require statements',
    contains: 'folder → child (always drawn as nesting, never as a line)',
  },
  ja: {
    links: 'Markdown の相対リンク・画像記法',
    imports: 'JS/TS/Python の import・require 文',
    contains: 'フォルダ→子（常に入れ子で表現し、線にはしない）',
  },
};

// 自動生成の図に必ず載せる説明文。**名前ではなく読み手への説明**なので、名前と違って
// 読み手の言語で書く。rules の `lang`（既定 'en'）で選ぶ。未知の言語は 'en' に落とす。
// 追加するときは両方書くこと — 片方だけだと配布先で説明が消える。
// c.relSources: [[rel, description], …]（その図に実際に出ている rel だけ・rel の英字 id で昇順）。
// 空配列 ＝ その図はそもそもどの rel も候補にしていない（rels: を書かなかった等）ので根拠の文は出さない。
const relSourcesSentence = (lang, relSources) => {
  if (!relSources.length) return '';
  const parts = relSources.map(([rel, desc]) => `${rel}=${desc || rel}`);
  return lang === 'ja'
    ? `線は抽出したものだけ: ${parts.join(' / ')}。表や散文で言及しているだけの関係は線にならない。`
    : `Lines are only what was extracted: ${parts.join(' / ')}. A relation only mentioned in a table or prose text does not become a line.`;
};
// 開発メモ 項目5-C（VIEWS の因果）: 自動生成の図はキャプションで「なぜあるか」を語るのに、
// 既定ビュー（dir/imports/nested と、rules.relations から1本ずつ作られる rel ビュー）には
// キャプションが1つも無く、非対称だった（実測 2026-09-20: 構造図 JSON の9枚中、
// caption を持つのは自動生成2枚と手描き1枚だけ）。既定ビューも同じ場所（meta.caption）に
// 「これは抽出器が必ず作る・手描きではない」を書く。読み手の言語（rules.lang）で切り替える
// のは summaryCaption と同じ流儀。他プロジェクトへコピーしても意味が通るよう、rel 名だけを
// 引数に取り、特定リポジトリ固有の図名は焼き込まない。
const BUILTIN_VIEW_CAPTION = {
  en: relLabel => `Default view — the extractor always generates this from graph.edges (${relLabel}). Not hand-authored; re-extracting rebuilds it unless an overlay entry for this view id deliberately overrides it.`,
  ja: relLabel => `既定ビュー — 抽出器が graph.edges の関係（${relLabel}）から必ず作る。手描きではない。overlay がこの図の id を明示的に上書きしない限り、再抽出のたびに作り直される。`,
};
const builtinViewCaption = (lang, relLabel) => (BUILTIN_VIEW_CAPTION[lang] || BUILTIN_VIEW_CAPTION.en)(relLabel);
// nested は contains(入れ子)＋他の関係(1本へ束ねて集約)の合成なので、単一 rel の文言では説明しきれない。
const BUILTIN_NESTED_CAPTION = {
  en: 'Default view — the extractor always generates this (drill-down: "contains" is drawn as nesting, every other relation is lifted to one line per box pair). Not hand-authored; rebuilt on every extraction.',
  ja: '既定ビュー — 抽出器が必ず作る（"contains" は入れ子で表し、他の関係は箱の対ごとに1本へ束ねてドリルダウンさせる）。手描きではない。再抽出のたびに作り直される。',
};
const builtinNestedCaption = lang => BUILTIN_NESTED_CAPTION[lang] || BUILTIN_NESTED_CAPTION.en;

const SUMMARY_CAPTION = {
  en: c => (c.byScope
    ? `Auto-generated: ${c.count} declared scope(s)`
    : `Auto-generated: top ${c.count} by ${c.byDegree ? 'number of relations' : 'subtree size'}`
      + ` under ${c.isRoot ? 'the first level' : c.root}`)
    + (c.externals ? ` plus ${c.externals} publish target(s)` : '') + '. '
    + (c.lifted
      ? `The ${c.lifted} line(s) bundle relations between descendants (×N = how many). `
      : 'No relation crosses this level — that is a fact about the data, not a gap in the diagram. ')
    + (c.dropped ? `${c.dropped} box(es) with no line of these kinds are left out. ` : '')
    + (c.unlifted ? `${c.unlifted} relation(s) could NOT be drawn here: an endpoint belongs to no box (a node in no scope). ` : '')
    + 'Rebuilt on every extraction. '
    + relSourcesSentence('en', c.relSources || []),
  ja: c => (c.byScope
    ? `自動生成: 宣言されたスコープ ${c.count} 件`
    : `自動生成: ${c.isRoot ? '第1階層' : c.root + ' の直下'}`
      + `から${c.byDegree ? '関係の多い' : '中身の大きい'}順に ${c.count} 件`)
    + (c.externals ? `＋配信先 ${c.externals} 件` : '') + '。'
    + (c.lifted
      ? `線 ${c.lifted} 本は子孫どうしの関係を束ねたもの（×N＝本数）。`
      : 'この階層をまたぐ関係は 1 本も無い（図の不備ではなく、互いに参照していないという事実）。')
    + (c.dropped ? `この種類の線が1本も無い箱 ${c.dropped} 件は出していない。` : '')
    + (c.unlifted ? `端点がどの箱にも属さないため**この図に載せられなかった関係が ${c.unlifted} 本**ある（どのスコープにも割り当てられていないノードが端点）。` : '')
    + '再抽出のたびに作り直される。'
    + relSourcesSentence('ja', c.relSources || []),
};
const summaryCaption = (lang, c) => (SUMMARY_CAPTION[lang] || SUMMARY_CAPTION.en)(c);

// ────────────────────────────── §17 スコープ（管理対象の区分け） ──────────────────────────────
// 「この一群をひとつのサブシステムと呼ぶ」という人の宣言。フォルダ階層とは**一致しない**ので
// parent では表せない（実例: App は build/dev/app（制作）と
// build/publish/app（完成品）に分かれていて、階層だけ見ても同じものの 2 面だと分からない）。
//
// なぜ要約図より先にこれが要るか:
//   要約図の箱を「部分木の大きい順に上位 N 件」で選ぶと、**ファイルが増えて順位が変われば
//   箱の顔ぶれが変わる**。会話で「あの箱を直して」と言った箱が翌週は別物、という事故になる。
//   箱を scope にすれば id が人の宣言に固定される＝**チャットから id で指せる**。
//
// include は glob。先頭 / はリポジトリ直下に固定（§16.6）。`/x/**` は x 自身も含む。
// 1 ノードが複数の scope に当たったら**宣言順で最初のものが勝つ**（決定的）。
const SCOPE_PREFIX = '~scope/';
// §36.12 外部の根。名前空間（~ext/<key>）はすべてこの子になる。
const EXT_ROOT = '~ext';

// §42 スコープの入れ子。`scopes[].parent` に親の**完全 id** を書くと、その子になる。
// 完全 id は `親/自分` で合成する（宣言側は短い id を書けばよく、綴り違いが起きない）。
// 実測の動機（2026-09-27・ツール X）: 128 ファイルのスコープを開くと**ディレクトリが
// 10 個並ぶだけ**で、6 個は説明も無い。ディレクトリは「整理の都合」であって役割ではないので、
// 何がいくつに分かれているのか・それぞれ何のためかが読めなかった。
// 役割の宣言は §17 の scopes が既に持っている仕組みなので、**同じ概念を再帰的に使う**。
function fullScopeId(sc, byShortId) {
  const parent = typeof sc.parent === 'string' && sc.parent ? sc.parent : null;
  return parent ? `${parent}/${sc.id}` : sc.id;
}
export function scopeDepth(id) { return String(id || '').split('/').length - 1; }
// 所属判定は**前方一致**。`tool_x` は `tool_x/solver` の成員も含む
// （`tool_x_old` のような別スコープを拾わないよう、区切りまで含めて比べる）。
export function inScope(nodeScope, wantScope) {
  if (!nodeScope || !wantScope) return false;
  return nodeScope === wantScope || String(nodeScope).startsWith(`${wantScope}/`);
}
// 自分から先祖へ（`a/b/c` → ['a/b/c', 'a/b', 'a']）。箱が親スコープしか出していない図で、
// 子スコープの成員から出る線を**親の箱まで持ち上げる**のに使う。
export function scopeChain(full) {
  const parts = String(full || '').split('/').filter(Boolean);
  const out = [];
  for (let i = parts.length; i > 0; i--) out.push(parts.slice(0, i).join('/'));
  return out;
}

function applyScopes(nodes, scopes) {
  if (!scopes.length) return { created: 0, assigned: 0 };
  const valid = scopes.filter(sc => sc && typeof sc.id === 'string');
  const withFull = valid.map((sc, i) => ({ sc, full: fullScopeId(sc), order: i }));
  const known = new Set(withFull.map(x => x.full));
  for (const x of withFull) {
    if (x.sc.parent && !known.has(x.sc.parent)) {
      console.error(`  ⚠ scopes[${x.full}]: parent '${x.sc.parent}' が宣言されていない（親無しとして扱う）`);
    }
  }
  // ⚠ **深い方から先に当てる**。宣言順だけで決めると、親が先に書いてあるだけで子が一生当たらない
  //   ——「宣言順で最初が勝つ」という既存の規則（§17）は同じ深さの中で今まで通り効かせ、
  //   深さの違いはそれより優先する。並べ替えは安定なので結果は決定的。
  const ordered = withFull.slice().sort((a, b) => scopeDepth(b.full) - scopeDepth(a.full) || a.order - b.order);
  let assigned = 0;
  for (const node of nodes.values()) {
    const rel = node.props?.path;
    if (typeof rel !== 'string' || !rel) continue;        // root 自身・外部ノードは対象外
    const isDir = node.icon === 'folder';
    for (const { sc, full } of ordered) {
      if (!Array.isArray(sc.include)) continue;
      if (!sc.include.some(pat => globMatch(pat, rel, isDir))) continue;
      node.props.scope = full;
      assigned++;
      break;
    }
  }
  let created = 0;
  for (const { sc, full } of withFull) {
    const id = SCOPE_PREFIX + full;
    if (nodes.has(id)) continue;
    const node = {
      id, type: 'scope', name: sc.name || sc.id,
      icon: sc.icon || 'box',
      props: { scope: full, role: 'scope' },
    };
    // 親のスコープノードの子にする＝ MODEL の木も VIEWS の掘り下げも入れ子で辿れる
    if (sc.parent && known.has(sc.parent)) node.parent = SCOPE_PREFIX + sc.parent;
    if (sc.description) node.props.description = sc.description;
    if (sc.layer) node.tags = [`layer:${sc.layer}`];
    nodes.set(id, node);
    created++;
  }
  return { created, assigned };
}

// ────────────────────────────── §30 スコープの「意味」検査（開発メモ 項目6） ──────────────────────────────
// これまでの検査（verify.mjs 236件・extract.test.mjs 112件…）は幾何と不変条件（幅・重なり・貫通・
// 迂回・バイト安定・公開範囲）に偏っていて、「この箱は意味があるか」を見る検査が 1 つも無かった
// （2026-09-20 のユーザー指摘7点は全部これが原因）。ここはその代理指標。
//
// **抽出のたびに警告として出す**だけで、抽出は止めない（既存の `unresolved imports` 等と同じ
// 流儀 — 人が読んで直すかどうかを決める。scopes を汎用の抽出器機能として持つプロジェクトなら
// どこでも意味を持つので、特定リポジトリ固有の検査（verification/ 配下）ではなくここに置く）。
// 実測・閾値の根拠は GRAPH_CONTRACT.md §30 参照。

// 30.1 箱の重み: 1 スコープに割り当てられた**実ファイル数**（.gitkeep を除く。ディレクトリは
// 数えない — フォルダの器の数は中身の量を表さない）。閾値未満なら警告。
//
// 実測（構造図 JSON、2026-09-20）: [advisory=1, site=5, ls=24, docs=28, ra=30, skills=37,
// rules=37, kas=42, tool_x=45, tool_a=57, app=400]。5→24 の間だけが際立った
// 隙間（4.8倍。他はどこも 2倍未満）なので、そこに線を引く。「本物」側の最小値 24 に寄せすぎると
// 将来わずかに縮んだだけの健全なスコープを誤検知するので、隙間の低い側に寄せた 10 を選んだ
// （9 でも 20 でも同じ2件が引っかかる。10 は境界から離れた安全域にある）。
const SCOPE_WEIGHT_MIN = 10;

// §42 重みは**完全 id** で持ち、子の分は親にも積む（親の箱は子を含む集合なので）。
function computeScopeWeights(nodes, scopes) {
  const weight = new Map(scopes.filter((sc) => sc && typeof sc.id === 'string').map((sc) => [fullScopeId(sc), 0]));
  for (const n of nodes.values()) {
    if (n.type === 'scope') continue;                // 箱自身も props.scope=自分の id を持つ（applyScopes）。数えない
    if (n.icon === 'folder') continue;                // フォルダは数えない（§30.1）
    const sc = n.props?.scope;
    if (!sc) continue;
    if (n.name === '.gitkeep') continue;
    for (const anc of scopeChain(sc)) if (weight.has(anc)) weight.set(anc, weight.get(anc) + 1);
  }
  return weight;
}

// §42 ⚠ 重み・孤立の検査は**最上位スコープだけ**に当てる。§30 の閾値（10 ファイル）は
//   「サブシステム」の実測から決めたもので、その内訳である子スコープに当てると
//   `doc`(6) `data`(4) のような正常な区分けが軒並み警告になる。
//   子スコープに効く検査は別に用意した（checkScopeEmpty＝1 件も当たらない宣言）。
const topLevelScopes = (scopes) => scopes.filter((sc) => sc && typeof sc.id === 'string' && !sc.parent);

function checkScopeWeights(nodes, allScopes) {
  const scopes = topLevelScopes(allScopes);
  const weight = computeScopeWeights(nodes, scopes);
  const warnings = [];
  for (const sc of scopes) {
    const w = weight.get(sc.id) ?? 0;
    if (w < SCOPE_WEIGHT_MIN) {
      warnings.push(`scope '${sc.id}' (${sc.name || sc.id}) has only ${w} file(s) (< ${SCOPE_WEIGHT_MIN}) — does this box still deserve to exist on its own?`);
    }
  }
  return warnings;
}

// 30.2 include の重なり: あるスコープの include が実際に一致するパスの集合が、別スコープの
// それに**完全に**含まれていたら警告（2026-09-20 に app/site で実在: site の include
// `/build/publish/**` は、その配下が app の `/build/publish/app/**` だけだったせいで
// app に 100% 飲み込まれていた）。
//
// ⚠ 割り当て結果（宣言順で先勝ち）ではなく、**各スコープの include を独立に評価した一致集合**を
// 比べる。割り当て結果だけを見ると、先に宣言したスコープが常に勝つので「もう一方は常に 0 件」
// にしかならず、"重なっている" という事実そのものが消えてしまう（先勝ちの結果は正常に見える）。
function scopeMatchedPaths(nodes, sc) {
  const out = new Set();
  for (const n of nodes.values()) {
    const rel = n.props?.path;
    if (typeof rel !== 'string' || !rel) continue;   // root 自身・外部ノードは対象外（applyScopes と同じ）
    if (sc.include.some((pat) => globMatch(pat, rel, n.icon === 'folder'))) out.add(rel);
  }
  return out;
}

function checkScopeOverlap(nodes, scopes) {
  const withPaths = scopes
    .filter((sc) => sc && typeof sc.id === 'string' && Array.isArray(sc.include))
    .map((sc) => ({ id: fullScopeId(sc), parent: sc.parent || null, set: scopeMatchedPaths(nodes, sc) }));
  const warnings = [];
  const reported = new Set();
  for (const a of withPaths) {
    if (a.set.size === 0) continue;
    for (const b of withPaths) {
      if (a.id === b.id) continue;
      // §42 比べるのは**同じ段どうし**だけ（最上位どうし、または同じ親を持つ兄弟どうし）。
      //
      // 親子は「部分集合」なのが正しい形なので比べない。段をまたぐ比較も鳴らさない——
      // 実測 2026-09-28: `app/scenes ⊆ ls` が 8 件挙がったが、これは親の段（`app` vs `ls`）で
      // **宣言順により既に決着している**話で、子の側では何も判断できない（深さ優先で子が勝つのが
      // 意図どおり）。鳴らしても直しようがない警告は、本当の重なりを埋もれさせるだけ。
      if ((a.parent || null) !== (b.parent || null)) continue;
      let subset = true;
      for (const p of a.set) { if (!b.set.has(p)) { subset = false; break; } }
      if (!subset) continue;
      const equal = a.set.size === b.set.size;
      // 完全一致は A⊆B と B⊆A の両方が成り立つので、片方向だけ 1 回報告する（ペアの id を
      // ソートしたキーで重複排除）。部分集合（A⊊B）は向きが意味を持つので向きごとに報告する。
      const key = equal ? ['eq', ...[a.id, b.id].sort()].join('~') : `sub~${a.id}~${b.id}`;
      if (reported.has(key)) continue;
      reported.add(key);
      warnings.push(equal
        ? `scope '${a.id}' and '${b.id}' match exactly the same ${a.set.size} path(s) — one of the two includes is redundant`
        : `scope '${a.id}''s include is fully covered by '${b.id}' (${a.set.size} path(s)) — '${a.id}' never owns a path '${b.id}' would not also match`);
    }
  }
  return warnings;
}

// 30.3 孤立: contains 以外の線が 1 本も繋がっていないスコープ（開発メモ 項目3で使ったのと同じ
// 定義をスコープ単位に一般化した。項目3実測: 線を足す前は 14 箱中 4 箱、足した後は 1 箱）。
function scopeOfNode(id, nodes) {
  let cur = id, guard = 0;
  while (cur && guard++ < 1000) {
    const n = nodes.get(cur);
    if (!n) return null;
    if (n.props?.scope) return n.props.scope;
    cur = n.parent;
  }
  return null;
}

function checkScopeIsolation(nodes, edges, allScopes) {
  const scopes = topLevelScopes(allScopes);
  const connected = new Set();
  for (const e of edges.values()) {          // ⚠ Map なので .values()（degreeOf と同じ理由）
    if (!e.rel || e.rel === 'contains') continue;
    const a = scopeOfNode(e.from, nodes), b = scopeOfNode(e.to, nodes);
    if (a && b && a !== b) {
      // §42 子スコープどうしが繋がっていれば、その親どうしも繋がっている
      for (const x of scopeChain(a)) connected.add(x);
      for (const x of scopeChain(b)) connected.add(x);
    }
  }
  const ids = scopes.filter((sc) => sc && typeof sc.id === 'string').map((sc) => fullScopeId(sc));
  const isolated = ids.filter((id) => !connected.has(id));
  return { isolated, total: ids.length };
}

// 30.1〜30.3 をまとめて実行し、コンソール向けの警告文字列にする（main() から呼ぶ）。
// §42 宣言したのに 1 件も当たらないスコープ。手書きの sub-scope で一番起きる事故（綴り違い・
// パスの移動）で、黙っていると「空の箱」が図に出続ける。最上位・子の区別なく当てる。
function checkScopeEmpty(nodes, scopes) {
  const warnings = [];
  for (const sc of scopes) {
    if (!sc || typeof sc.id !== 'string' || !Array.isArray(sc.include) || !sc.include.length) continue;
    if (scopeMatchedPaths(nodes, sc).size === 0) {
      warnings.push(`scope '${fullScopeId(sc)}' の include はどのパスにも当たらない（${sc.include.join(', ')}）— 綴り違いか、対象が移動した`);
    }
  }
  return warnings;
}

function checkScopeSemantics(nodes, edges, scopes) {
  const warnings = [...checkScopeWeights(nodes, scopes), ...checkScopeOverlap(nodes, scopes), ...checkScopeEmpty(nodes, scopes)];
  const { isolated, total } = checkScopeIsolation(nodes, edges, scopes);
  if (isolated.length) {
    warnings.push(`${isolated.length}/${total} scope(s) have no relation besides containment: ${isolated.join(', ')}`);
  }
  return warnings;
}

// ────────────────────────────── §16 要約図（summaries） ──────────────────────────────
// 「要約図」＝ 何百ものノードから**十数個だけ**を選んで全体を語る図。これまで人が手で
// 置いていたため、ファイルが増減しても追随しなかった（実測: 第 1 階層 14 件に対し手書きは
// 9 件で、.agents が増えたことに誰も気づいていなかった）。
//
// 何が自動化でき、何ができないか（手書き 4 枚を実測して分かったこと）:
//  ・**できる**: どの箱を出すか（部分木の大きさで順位付け）／どう層に分けるか（roles[].tags の
//    `layer:` が既に付いている＝機械可読）／どう並べるか（既存の自動レイアウト）／降り口（§7.4）
//  ・**できない**: 層の切り方そのものの命名と、`governs` のような**意味のエッジ名**。
//    どちらもリポジトリのどこにも書かれていないので、rules か overlay に人が書く。
//
// ⚠ 手書き 4 枚のうち graph に紐づいていたのは overview だけ（9/9）。他は 12〜25% で、
//    残りは KAS/RA/KP のような**ファイルとして存在しない概念**や `build/*/interactive/` の
//    ような**glob**だった。だから自動生成は overview 型と内訳型の 2 つに限る。概念図は
//    グラフから作れないので overlay に残す。**置き換えではなく並べて出す**のはこのため。
const SUMMARY_NODE_SIZE = { w: 190, h: 64 };

// 子孫の数（＝その箱がどれだけの中身を代表しているか）。要約図の重要度はこれで決める。
function subtreeSizes(nodes) {
  const size = new Map();
  for (const n of nodes.values()) {
    let p = n.parent;
    for (let guard = 0; p && guard < 1000; guard++) {
      size.set(p, (size.get(p) || 0) + 1);
      p = nodes.get(p)?.parent;
    }
  }
  return size;
}

// エッジの本数（関係の多さ）。rank:"degree" 用。
// ⚠ edges は **Map（id → edge）** なので、必ず .values() を回す。for...of を直に回すと
//    [id, edge] の組が来て e.rel が undefined になり、全件を黙って読み飛ばす（実際にそれで
//    キャプションの本数が 0 と出た）。
function degreeOf(edges) {
  const deg = new Map();
  for (const e of edges.values()) {
    if (e.rel === 'contains') continue;          // 包含は「関係の多さ」ではない
    deg.set(e.from, (deg.get(e.from) || 0) + 1);
    deg.set(e.to, (deg.get(e.to) || 0) + 1);
  }
  return deg;
}

// 要約図のグループ（接地枠と層の帯）。
//  ・frame … 「ここまでがこのリポジトリ」を表す接地枠（§10 container）。配信先（~ext/…）は
//    **外**なので入れない — 枠の意味が「自分の持ち物」から「画面に出ているもの全部」へ薄まる。
//  ・platform … 層ごとの帯。flat では層が段積みで暗示されるだけなので、帯が無いと
//    「どこからどこまでが同じ層か」が見えない。手書きの要約図が持っていたのと同じ役割で、
//    クリックするとその層だけのページへ入れる（レンダラ側の既存機能）。
function summaryGroups(spec, ids, externals, nodes) {
  const out = [];
  if (spec.frame) {
    out.push({
      id: `frame_${spec.id}`, kind: 'container',
      label: spec.frame.label || spec.frame,
      pad: Number.isFinite(spec.frame.pad) ? spec.frame.pad : 110,
      members: ids.filter(id => !externals.includes(id)),
    });
  }
  // §21 層の帯（platform）。2026-09-19 に一度入れて**撤回し**、レイアウトを層対応にしてから戻した。
  //   撤回した理由: 当時の自動レイアウトは層を見ずにグラフ構造だけで配置していたので、異なる層の
  //   ノードが空間的に入り混じり **各帯の外接矩形が重なった**（実測: GOVERNANCE の帯の上でどこを
  //   押しても plate_PUBLISH が返った）。原因は枠ではなく配置だったので、枠だけ消しても層は見えない
  //   ままだった。いまは layoutByLayerBands（src/layout_algos.js §21）が層ごとに帯へ分けるので、
  //   外接矩形は互いに素になる。**帯の重なりは回帰チェックで見張っている**（verify g18）。
  if (spec.layerBy && Array.isArray(spec.layers) && spec.layers.length) {
    const layerOf = id => {
      const tags = nodes.get(id)?.tags || [];
      const prefix = String(spec.layerBy).slice(4);
      const t = tags.find(s => typeof s === 'string' && s.startsWith(prefix));
      return t ? t.slice(prefix.length) : null;
    };
    const members = new Map();
    for (const id of ids) {
      // 配信先（~ext/…）は externalsLayer で段を与えているので、そちらも帯に入れる
      const l = layerOf(id) || (externals.includes(id) ? spec.externalsLayer : null);
      if (!l) continue;
      if (!members.has(l)) members.set(l, []);
      members.get(l).push(id);
    }
    // 宣言順が先、宣言に無い層は id 順であとに続ける（Map の挿入順に依存させない＝決定的）。
    // **宣言に無い層にも帯を出す**: 出さないと、その層の箱だけ帯の外に浮いて「どこにも属して
    // いない」と読める。タグの付け忘れは図に出したい情報であって、隠す情報ではない。
    const order = [...spec.layers.filter(l => members.has(l)),
      ...[...members.keys()].filter(l => !spec.layers.includes(l)).sort()];
    // 層が 1 つしか無い図では帯を出さない（全体を囲うだけになり frame と二重になる）
    if (order.length >= 2) {
      for (const l of order) out.push({ id: `plate_${l}`, kind: 'platform', label: l, layer: l, members: members.get(l) });
    }
  }
  return out;
}

// §21: 段の順は**宣言する**。宣言しないと applyLayerBy が「ノードに最初に現れた順」で z を振るので、
// スコープが 1 つ増えただけで段の上下が入れ替わる（実測: 土台であるはずの GOVERNANCE が最上段に
// 来ていた）。宣言は**下から上**（先頭が土台）。elevation は model 側が z から埋める。
// 宣言に無い層は applyLayerBy が最上段へ足す＝タグの付け忘れが図に出る。
function summaryLayers(spec) {
  const order = Array.isArray(spec.layers) ? spec.layers.filter(s => typeof s === 'string' && s) : [];
  if (!order.length) return [{ id: 'base' }];
  return order.map((id, i) => ({ id, label: id, z: i + 1 }));
}

function buildSummaryViews(summaries, nodes, edges, rootId, lang = 'en', relDescriptions = {}) {
  if (!summaries.length) return [];
  const size = subtreeSizes(nodes);
  const deg = degreeOf(edges);
  const childrenOf = new Map();
  for (const n of nodes.values()) {
    if (!n.parent) continue;
    if (!childrenOf.has(n.parent)) childrenOf.set(n.parent, []);
    childrenOf.get(n.parent).push(n.id);
  }
  const views = [];
  for (const spec of summaries) {
    if (!spec || typeof spec.id !== 'string') continue;
    const root = typeof spec.root === 'string' ? spec.root : rootId;
    if (!nodes.has(root)) {
      console.error(`  ⚠ summaries[${spec.id}]: root '${root}' is not in the graph — skipping this view`);
      continue;
    }
    // §17: boxes:"scopes" なら箱の単位は「人が宣言したスコープ」。順位で選ばないので
    // **箱の顔ぶれがファイルの増減で変わらない＝ id が会話で使える**（§16 の弱点の解消）。
    const byScope = spec.boxes === 'scopes';
    // §42 要約図の箱は**最上位のスコープだけ**。子スコープまで並べると全体像の図が膨れ、
    // 「いくつの部分に分かれているか」という要約図の役目が壊れる（子は掘った先で見る）。
    let cand = byScope
      ? [...nodes.values()].filter(n => n.type === 'scope' && !n.parent).map(n => n.id)
      : [...(childrenOf.get(root) || [])];
    // hide: 図に出したくないもの（設定ファイル・ロックファイル等）。手書きがやっていた
    // 「ノイズの間引き」を**宣言に出す**ことで、なぜ消えているのかが追える。
    const hide = Array.isArray(spec.hide) ? spec.hide : [];
    if (hide.length) {
      cand = cand.filter(id => {
        const n = nodes.get(id);
        const rel = n?.props?.path || id;
        return !hide.some(pat => globMatch(pat, rel, n?.icon === 'folder'));
      });
    }
    let ids;
    if (byScope) {
      ids = cand.sort();                                  // 宣言がすべて。順位で間引かない
    } else {
      const rank = spec.pick?.rank === 'degree' ? deg : size;
      // 同点は id の辞書順で決める＝**決定的**（再抽出で並びが揺れない）
      cand.sort((a, b) => (rank.get(b) || 0) - (rank.get(a) || 0) || (a < b ? -1 : a > b ? 1 : 0));
      const top = Number.isFinite(spec.pick?.top) ? spec.pick.top : cand.length;
      ids = cand.slice(0, Math.max(0, top)).sort();       // select.ids は安定させるため昇順で焼く
    }
    // includeExternals: 配信先（~ext/…）も箱として出す。「作ったものがどこへ出ていくか」は
    // 要約図の主役の一つで、手書きの System Overview も viewer を 1 箱として置いていた。
    // 外部ノードはパスを持たないので roles の層タグが当たらない＝層は spec で名指しする。
    // 出すのは**名前空間ノードだけ**（~ext/viewer など）。配下の個別の宛先は lift が
    // 「publishes ×N」の 1 本へ束ねてくれるので、箱が宛先の数だけ増えない。
    // includeExternals: true = 外部の名前空間をすべて出す／配列 = その rel で繋がっている
    // 相手だけを出す。
    //
    // ⚠ 配列で絞れるようにしたのは、§36 で外部を 3 件から 8 件へ増やしたとき、
    //   `true` の図（System Overview）に**全部が自動で流れ込んで混雑が戻った**から。
    //   「外部の全体像は専用の図（externals_auto）で見る／Overview は配信先だけ」という
    //   分担を、宣言で書けるようにする。実測: この絞りが無いと Overview は箱 19・
    //   ラベル同士の重なり 4 になり、§34 の可読性チェック（g19c）が落ちた。
    const extAll = [...nodes.values()].filter(n => /^~ext\/[^/]+$/.test(n.id)).map(n => n.id).sort();
    let externals = [];
    // "aggregate" = 外部を **根 1 箱**にまとめる（§36.12）。全体像の図で公開先が 9 個並ぶのを避けつつ、
    // 「外へ出ていく」事実は残す。エッジは ownerIn の親たどりで根に集まるので、特別な集約処理は要らない。
    if (spec.includeExternals === 'aggregate') {
      externals = nodes.has(EXT_ROOT) ? [EXT_ROOT] : [];
    } else if (Array.isArray(spec.includeExternals)) {
      const want = new Set(spec.includeExternals);
      const reach = new Set();
      for (const e of edges.values()) {
        if (!want.has(e.rel)) continue;
        const ns = String(e.to).startsWith('~ext/') ? '~ext/' + String(e.to).slice(5).split('/')[0] : null;
        if (ns) reach.add(ns);
      }
      externals = extAll.filter(id => reach.has(id));
    } else if (spec.includeExternals) {
      externals = extAll;
    }
    const select = { ids: [...ids, ...externals], lift: spec.lift !== false };
    if (Array.isArray(spec.rels) && spec.rels.length) select.rels = [...spec.rels];
    // 層分けは roles[].tags の `layer:` をそのまま使う（§7.5 select.layerBy）
    if (typeof spec.layerBy === 'string') select.layerBy = spec.layerBy;
    // 外部ノードへ層タグを後付けする（グラフ側を汚さず、この図の select にだけ効かせる）
    const extraLayer = typeof spec.externalsLayer === 'string' ? spec.externalsLayer : null;
    if (extraLayer && externals.length) {
      for (const id of externals) {
        const n = nodes.get(id);
        const tag = `layer:${extraLayer}`;
        if (!n.tags) n.tags = [];
        if (!n.tags.includes(tag)) n.tags.push(tag);
      }
    }
    // 束ねた後に線が何本になるかを**ここで数えて**キャプションに書く。0 本のときに
    // 「壊れている」ではなく「本当に関係が無い」と分かるようにするため（実測: outputs の
    // 子どうしを横断する関係は 0 件だった＝各サブシステムの成果物は互いを参照していない）。
    const shownSet = new Set(select.ids);
    const ownerIn = gid => {
      let cur = gid;
      for (let guard = 0; cur && guard < 1000; guard++) {
        if (shownSet.has(cur)) return cur;
        const sc = nodes.get(cur)?.props?.scope;         // §17（model.js の liftEdges と同じ順）
        // §42 子スコープの成員でも、図に出ているのが親の箱ならそこまで持ち上げる
        if (sc) for (const anc of scopeChain(sc)) if (shownSet.has(SCOPE_PREFIX + anc)) return SCOPE_PREFIX + anc;
        cur = nodes.get(cur)?.parent;
      }
      return null;
    };
    const relFilter = Array.isArray(spec.rels) && spec.rels.length ? new Set(spec.rels) : null;
    let droppedIsolated = 0;
    const liftedKeys = new Set();
    // この図に**載せられなかった**線を数える。端点がどの箱にも属さない（＝どのスコープにも
    // 割り当てられていない）と ownerIn が null を返し、線は黙って消える。
    //
    // ⚠ 黙って消すと「抽出器のログは depends=3 と言うのに図には 2 本しかない」という状態に
    //   なり、読み手は figure を信じてよいのか分からなくなる（実測: ある実リポジトリの package.json は
    //   どのスコープにも属さないので、npm への依存が 1 本まるごと図から落ちていた）。
    //   幾何の検査が全部緑でも意味が落ちている、というこのプロジェクトで何度も出た形なので、
    //   件数をキャプションに出して読み手に知らせる。
    let unlifted = 0;
    for (const e of edges.values()) {          // ⚠ Map なので .values()（degreeOf と同じ理由）
      if (!e.rel || e.rel === 'contains') continue;
      if (relFilter && !relFilter.has(e.rel)) continue;
      const a = ownerIn(e.from), b = ownerIn(e.to);
      // byScope の図では「どのノードも何かのスコープに属するはず」なので、owner が無い＝
      // スコープ割当の漏れ＝**直せる欠落**。一方 top-N の図では、選ばれなかった箱が端点に
      // なるのは設計どおり（12 件だけ選んだのだから残りは出ない）ので数えない
      // ——実測でここを区別せずに数えたら outputs_auto が「169 本落ちている」と言い、
      // 設計どおりの間引きを欠陥のように見せていた。
      if (!a || !b) { if (byScope) unlifted++; continue; }
      if (a === b) continue;
      liftedKeys.add(`${e.rel}~${a}~${b}`);
    }
    if (unlifted) {
      console.error(`  ⚠ summaries[${spec.id}]: ${unlifted} 本の関係が、端点がどの箱にも属さないため図に載らない`
        + `（どのスコープにも割り当てられていないノードが端点。scopes を足すか include を広げると載る）`);
    }
    // dropIsolated: この図で線が 1 本も繋がらない箱を落とす。
    //
    // 「外部との関係だけを見る図」のように rels を絞った図では、宣言されたスコープの多くが
    // その関係を 1 本も持たない。全部並べると**孤立した箱が主役になって関係が読めなくなる**
    // （§23 で苦労して 4→1 まで減らした孤立箱が、rels を絞った図で復活する）。
    // 箱を落としても他の箱の線は変わらない——落とすのは定義上 1 本も線が無い箱だけなので、
    // ownerIn の行き先がそこだったエッジは元から 1 本も無い。
    if (spec.dropIsolated) {
      const connected = new Set();
      for (const k of liftedKeys) {
        const parts = k.split('~');                      // rel~a~b（id に ~ を含む外部ノードがあるので再構成する）
        const rel = parts[0];
        const rest = k.slice(rel.length + 1);
        for (const id of select.ids) {
          if (rest === id || rest.startsWith(id + '~') || rest.endsWith('~' + id)) connected.add(id);
        }
      }
      const before = select.ids.length;
      select.ids = select.ids.filter(id => connected.has(id));
      for (let i = externals.length - 1; i >= 0; i--) if (!connected.has(externals[i])) externals.splice(i, 1);
      droppedIsolated = before - select.ids.length;
    }
    // どの rel が実際にこの図の線として出ているか（0 本の rel はキャプションに書かない —
    // 「なぜこの rel の説明が無いのか」を読み手が気にしなくて済むように）。rel 名で昇順にして決定的。
    const shownRels = [...new Set([...liftedKeys].map(k => k.slice(0, k.indexOf('~'))))].sort();
    const relSources = shownRels.map(rel => [rel, relDescriptions[rel] || null]);
    views.push({
      meta: {
        id: spec.id,
        title: spec.title || spec.id,
        projection: spec.projection || 'flat',
        // §18.2: この図は宣言から作られた＝**その場では直せない**ことをツールに伝える印。
        // 直したいときの出口は「規則を直す」か「複製して手描きにする」の 2 つ（editor 側）。
        generated: true,
        generatedFrom: spec.id,
        // 自動生成であることと、選び方を図の上に必ず書く。手書き図と並ぶので、
        // どちらを見ているのか分からなくなるのが一番困る。
        // 名前と違い caption は**読み手の言語**なので rules の `lang` に従う（既定 en）。
        caption: spec.caption || summaryCaption(lang, {
          byScope, count: ids.length, externals: externals.length, lifted: liftedKeys.size,
          dropped: droppedIsolated, unlifted,
          root, isRoot: root === rootId, byDegree: spec.pick?.rank === 'degree', relSources,
        }),
      },
      select,
      // §99 要約図は線を控えめに（選んだ箱の線だけ濃く）・束ねずに箱から箱へ。rules の layout で上書きできる
      layout: Object.assign({ algorithm: 'layered', direction: 'TB', node: { ...SUMMARY_NODE_SIZE }, quietEdges: true, bundle: false, sizing: 'importance' }, spec.layout || {}),
      layers: summaryLayers(spec), nodes: [], edges: [],
      // frame: 「ここまでがこのリポジトリ」を表す接地枠（§10 container）。配信先（~ext/…）は
      // **外**なので入れない — 枠の意味が「自分の持ち物」から「画面に出ているもの全部」へ
      // 薄まってしまう。手書きの要約図が持っていた frame_sample と同じ役割。
      groups: summaryGroups(spec, select.ids, externals, nodes),   // select.ids = スコープ＋配信先
    });
  }
  return views;
}

function buildViews(rootId, relationRels, lang = 'en') {
  const views = [];
  // Tree/TB grows wide fast (many wide levels); LR reads as an indented outline instead.
  // depth:1 + expanded:[] (§7.3): starts shallow (root's direct children only); the viewer
  // expands folders on demand instead of dumping the whole tree at once.
  views.push(baseView(
    { id: 'dir', title: 'Directory', projection: 'flat', caption: builtinViewCaption(lang, 'contains') },
    { roots: [rootId], depth: 1, rels: ['contains'], expanded: [] },
    { algorithm: 'tree', direction: 'LR', nodeSep: 16, rankSep: 140, node: { ...DEFAULT_VIEW_NODE_SIZE } },
  ));
  // connectedOnly: relation views select by rel only (no roots/neighborsOf), so without it
  // every graph node that never carries that rel would still be derived and rendered as an
  // isolated, unpositioned-looking dot (GRAPH_CONTRACT.md §2 select.connectedOnly).
  // The Imports view's select.types is finalized by the caller once the
  // file-like type set (incl. role overrides) is known; seed with 'file' here.
  views.push(baseView(
    { id: 'imports', title: relViewTitle('imports'), caption: builtinViewCaption(lang, 'imports') },
    { rels: ['imports'], types: ['file'], connectedOnly: true },
    { algorithm: 'layered', direction: 'LR', node: { ...DEFAULT_VIEW_NODE_SIZE } },
  ));
  // GRAPH_CONTRACT.md §7.4: nested = 「root の中身を枠の中に並べ、子を持つブロックは
  // クリックでその場生成の view~<id> へ潜る」FFBD/IBD 風の既定ビュー。contains は枠の入れ子で
  // 表現されるので線にはならず、他の rel は「異なるブロックの子孫どうし」を 1 本へ集約して出る。
  views.push(baseView(
    { id: 'nested', title: 'Nested (drill-down)', caption: builtinNestedCaption(lang) },
    { roots: [rootId], depth: 1, mode: 'nested', rels: [...new Set(['contains', 'imports', 'links', ...relationRels])] },
    { algorithm: 'nested', inner: 'layered', direction: 'LR', node: { ...DEFAULT_VIEW_NODE_SIZE } },
  ));
  for (const rel of relationRels) {
    views.push(baseView(
      { id: rel, title: relViewTitle(rel), caption: builtinViewCaption(lang, rel) },
      { rels: [rel], connectedOnly: true },
      { algorithm: 'layered', direction: 'LR', node: { ...DEFAULT_VIEW_NODE_SIZE } },
    ));
  }
  return views;
}

// ────────────────────────────── overlay merge (GRAPH_CONTRACT.md §7.5) ──────────────────────────────
// Separates generated (re-derivable) graph data from hand-authored overlay data so re-extracting
// never destroys manual work: `node bin/extract.mjs <root> --rules r.json --overlay overlay.json
// --out graph.json`. Merge order is generated → overlay (overlay always wins). Deterministic:
// iterates the overlay arrays in file order only, no Set/Map iteration whose order could vary
// with input, and no randomness.
//
// 規則の実装は bin/overlay_merge.mjs に一本化してある（G12-A）。bin/apply.mjs（§11.4 の適用）が
// **同じ関数**を使うため＝「エディタで見えている形」と「apply が書く形」が構造的にずれない。

// ────────────────────────────── main ──────────────────────────────

function main() {
  const t0 = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const usage = 'Usage: node bin/extract.mjs <rootDir> [--rules <rules.json>] [--overlay <overlay.json>] [--out <graph.json>] [--max-depth N]';
  if (args.rootDir === '--help' || args.rootDir === '-h') { console.log(usage); process.exit(0); }
  if (!args.rootDir) {
    console.error(usage);
    process.exit(1);
  }
  const rootDir = pathResolve(args.rootDir);
  // A missing/non-directory root used to walk nothing and still write an "empty but valid" graph
  // with exit 0 (e.g. `extract.mjs --help` produced a bogus "--help graph"). Fail loudly instead.
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    console.error(`extract: rootDir is not a directory: ${rootDir}\n${usage}`);
    process.exit(1);
  }
  const rules = loadRules(args.rules);
  // §27 (coverage) のカウンタは walk() の除外判定と同じループで数える必要があるので、他の
  // カウンタより前に作って walk() へ渡す（他のカウンタは import/link 抽出など walk() の後段で使う）。
  const counters = {
    unresolvedImports: 0, unresolvedLinks: 0, relations: {}, unresolvedRelations: {},
    filesIncluded: 0, filesExcluded: 0, excludedByPattern: {},
  };
  const { nodes, edges, fileList, rootId, dirSet } = walk(rootDir, rules, args.maxDepth, counters);

  for (const file of fileList) {
    extractImportsFromFile(file, rootDir, nodes, edges, counters);
    extractLinksFromFile(file, rootDir, nodes, edges, counters);
  }

  const externalNodes = new Map();
  applyRelationRules(rules.relations, rootDir, fileList, nodes, edges, externalNodes, counters);
  for (const [id, n] of externalNodes) nodes.set(id, n);

  // G14-B / GRAPH_CONTRACT.md §12.5 — "open": props.href (rules.hrefs + rules.externals) and
  // props.preview (--preview + rules.preview). Both are additive and no-ops when their rules
  // key / CLI flag is absent, so an unconfigured rules.json still round-trips byte-identical.
  const hrefFileCount = applyFileHrefs(nodes, rules.hrefs, dirSet);
  const hrefExtCount = applyExternalHrefs(nodes, rules.externals);
  let previewOpts = null;
  if (args.preview) {
    const maxBytes = args.previewBytes != null
      ? args.previewBytes
      : (rules.preview && typeof rules.preview.maxBytes === 'number' ? rules.preview.maxBytes : DEFAULT_PREVIEW_BYTES);
    const match = rules.preview && Array.isArray(rules.preview.match) ? rules.preview.match : null;
    previewOpts = { maxBytes, match };
  }
  const previewStats = applyPreviews(fileList, nodes, previewOpts);
  // §13: must run after the hrefs above — public-ness is derived from where a node's href points.
  const publicOrigins = rules.visibility ? collectPublicOrigins(rules.externals) : [];
  const publicNodeCount = rules.visibility ? applyPublicVisibility(nodes, publicOrigins) : 0;

  // Recompute the file-like type set now that all nodes (incl. role overrides) exist.
  const fileLikeTypes = new Set(['file']);
  for (const file of fileList) {
    const n = nodes.get(nodeId(file.relPath));
    if (n) fileLikeTypes.add(n.type);
  }
  // §17 スコープ: ノードへ props.scope を付け、スコープ自身もノードにする。
  // 要約図（§16）がこれを箱の単位に使うので、要約図を作るより前に済ませる。
  const scopeStat = applyScopes(nodes, rules.scopes);
  const relationRels = [...new Set(rules.relations.map((r) => r.rel))];
  const views = buildViews(rootId, relationRels, rules.lang);
  // patch the imports view's types with the fully-computed file-like type set
  const importsView = views.find((v) => v.meta.id === 'imports');
  importsView.select.types = [...fileLikeTypes];
  // §16 要約図。宣言が無ければ 0 件＝既存の抽出結果はバイト同一のまま
  // §26: rel の根拠説明 = 組み込み（links/imports/contains、抽出器が持つ）＋ rules.relations[*].description
  // （publishes/references 等のカスタム rel、rules 側が持つ）。同じ rel 名を複数の relations 規則が
  // 使う場合は最初に description を書いた規則が勝つ（配信ワークフローの publishes 規則が複数あるのと同型）。
  const relDescriptions = { ...(REL_BUILTIN_DESCRIPTION[rules.lang] || REL_BUILTIN_DESCRIPTION.en) };
  for (const r of rules.relations) {
    if (r.description && !relDescriptions[r.rel]) relDescriptions[r.rel] = r.description;
  }
  const summaryViews = buildSummaryViews(rules.summaries, nodes, edges, rootId, rules.lang, relDescriptions);
  views.push(...summaryViews);

  const rootName = basename(rootDir) || 'root';
  const output = {
    project: {
      id: 'DGP-' + slug(rootName), title: `${rootName} graph`, entry: 'dir',
      // §12.5: only emitted when rules.sourceRoot is set, so rules files that don't opt in
      // produce byte-identical output to before this key existed.
      ...(rules.sourceRoot ? { sourceRoot: rules.sourceRoot } : {}),
      // §13: the visibility of the repo this graph describes, and the origins the rules file
      // declares as world-readable. Both only appear when rules.visibility is set, so existing
      // rules files keep producing byte-identical output.
      ...(rules.visibility ? { visibility: rules.visibility } : {}),
      ...(rules.visibility && publicOrigins.length ? { publicOrigins } : {}),
      // §27 (coverage) — 開発メモ 項目5-B。MODEL の木は全ファイルの一覧ではない（rules.exclude が
      // 明示的に外した場所がある）。それ自体がどこにも出ていないと「これで全部だ」と誤読される
      // ので、走査件数・表示件数・除外の内訳をメタ情報として持つ。⚠ 個々の除外ファイル名は
      // 持たせない（件数とパターン名だけ）— private リポジトリの構造そのものを漏らさないため
      // （GRAPH_CONTRACT.md §13 と同じ理由。public_sync_guard.mjs は件数だけの JSON なら通す）。
      // §47 作り直し方。手直しの相談文（§45）を受けた AI が、apply → 再抽出まで自分で回せるように
      // **この graph を作ったときの引数**を root からの相対パスで持つ。--overlay と --out の両方が
      // あるとき（＝手直しの帰る場所がある運用）だけ出す。無ければ従来とバイト同一。
      ...(args.overlay && args.out ? { rebuild: {
        extract: toPosix(relative(rootDir, fileURLToPath(import.meta.url))),
        ...(args.rules ? { rules: toPosix(relative(rootDir, pathResolve(args.rules))) } : {}),
        overlay: toPosix(relative(rootDir, pathResolve(args.overlay))),
        out: toPosix(relative(rootDir, pathResolve(args.out))),
      } } : {}),
      coverage: {
        filesScanned: counters.filesIncluded + counters.filesExcluded,
        filesShown: counters.filesIncluded,
        filesExcluded: counters.filesExcluded,
        excludedByRule: Object.entries(counters.excludedByPattern)
          .map(([pattern, count]) => ({ pattern, count }))
          .sort((a, b) => (b.count - a.count) || a.pattern.localeCompare(b.pattern)),
      },
    },
    graph: { nodes: [...nodes.values()], edges: [...edges.values()] },
    diagrams: views,
  };

  // §9.2 source 層の説明（AI 不要・決定的）。--no-descriptions で丸ごと飛ばせる（速度/デバッグ用）。
  let desc = null;
  if (args.descriptions) desc = harvestDescriptions(rootDir, nodes, dirSet);

  let overlay = null;
  if (args.overlay) {
    overlay = JSON.parse(readFileSync(args.overlay, 'utf8'));
    applyOverlay(output, overlay);
  }
  // §9.3 鮮度判定は overlay マージ後（ai / human の説明は overlay 由来）。
  const staleCount = desc ? flagStaleDescriptions(output, desc.basisOf) : 0;

  const json = JSON.stringify(output, null, 1);
  if (args.out) {
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, json);
  } else {
    process.stdout.write(json);
  }

  // ── stderr summary (post-overlay: reflects what was actually written) ──
  const elapsed = Date.now() - t0;
  const nodeTypeCounts = {};
  for (const n of output.graph.nodes) nodeTypeCounts[n.type] = (nodeTypeCounts[n.type] || 0) + 1;
  const edgeRelCounts = {};
  for (const e of output.graph.edges) edgeRelCounts[e.rel] = (edgeRelCounts[e.rel] || 0) + 1;
  console.error(`extract: ${output.graph.nodes.length} nodes, ${output.graph.edges.length} edges, ${elapsed}ms`
    + (overlay ? ' (overlay applied)' : ''));
  // §27 (coverage) — 開発メモ 項目5-B。「N nodes」だけだと、対象ファイルのうち何件を見せているか
  // が分からない。除外内訳は上位 5 パターンまで（残りは他 M 件とまとめる。全パターンは
  // project.coverage.excludedByRule に全部入っている）。
  {
    const cov = output.project.coverage;
    const top = cov.excludedByRule.slice(0, 5).map(({ pattern, count }) => `${pattern}=${count}`);
    const restN = cov.excludedByRule.length - 5;
    console.error(`  coverage: ${cov.filesShown}/${cov.filesScanned} files shown (excluded ${cov.filesExcluded})`
      + (top.length ? ` — by rule: ${top.join(', ')}${restN > 0 ? `, … other ${restN} rule(s)` : ''}` : ''));
  }
  console.error('  nodes by type: ' + Object.entries(nodeTypeCounts).map(([k, v]) => `${k}=${v}`).join(', '));
  console.error('  edges by rel:  ' + Object.entries(edgeRelCounts).map(([k, v]) => `${k}=${v}`).join(', '));
  const unresolvedRelTotal = Object.values(counters.unresolvedRelations).reduce((a, b) => a + b, 0);
  console.error(`  unresolved imports: ${counters.unresolvedImports}, unresolved md links: ${counters.unresolvedLinks}`
    + (unresolvedRelTotal ? `, unresolved relations: ${unresolvedRelTotal} (${Object.entries(counters.unresolvedRelations).map(([k, v]) => `${k}=${v}`).join(', ')})` : ''));
  if (scopeStat.created) {
    console.error(`  scopes: ${scopeStat.created} declared, ${scopeStat.assigned} node(s) assigned`
      + ` (${nodes.size - scopeStat.created - scopeStat.assigned} left unassigned)`);
    // §30 (開発メモ 項目6): 幾何ではなく「意味」の警告。抽出は止めない。
    const semanticWarnings = checkScopeSemantics(nodes, edges, rules.scopes);
    if (semanticWarnings.length) {
      console.error(`  ⚠ scope semantics: ${semanticWarnings.length} warning(s) (開発メモ #6 — meaning, not geometry)`);
      for (const w of semanticWarnings) console.error(`    - ${w}`);
    }
  }
  if (desc) {
    const total = output.graph.nodes.filter((n) => n.props && n.props.description).length;
    const byExt = Object.entries(desc.stats.byExt).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(', ');
    console.error(`  descriptions: ${total}/${output.graph.nodes.length} total — source ${desc.stats.folder + desc.stats.file}`
      + ` (folders ${desc.stats.folder}, files ${desc.stats.file}${byExt ? ': ' + byExt : ''}), stale(ai/human) ${staleCount}`);
    // §41 内訳は説明とは別枠。説明ゼロのノードのうち何件が内訳だけでも語れるようになったかを出す
    // （説明カバレッジの数字は動かさない＝「誰も意図を書いていない」ことが隠れない）。
    const comp = output.graph.nodes.filter((n) => n.props && n.props.composition).length;
    const compOnly = output.graph.nodes.filter((n) => n.props && n.props.composition && !n.props.description).length;
    if (comp) console.error(`  composition (§41 数えて分かる内訳・説明とは別枠): ${comp} nodes — うち説明が無いもの ${compOnly}`);
    // overlay の説明に来歴（descriptionSource）や基準（descriptionBasis）が無いと §9.3 の鮮度判定が効かない。
    // 今この瞬間の基準ハッシュを出しておき、overlay へ書き写せば次回から ⚠ が効くようにする。
    const untracked = output.graph.nodes.filter((n) => n.props && n.props.description
      && n.props.descriptionSource !== 'source' && !n.props.descriptionBasis && desc.basisOf.has(n.id));
    if (untracked.length) {
      const sample = untracked.slice(0, 3).map((n) => `${n.id}=${desc.basisOf.get(n.id)}`).join(', ');
      console.error(`  overlay descriptions without descriptionBasis: ${untracked.length}`
        + ` (staleness not tracked — write descriptionSource:"ai"|"human" + descriptionBasis into the overlay; current basis e.g. ${sample})`);
    }
  } else {
    console.error('  descriptions: skipped (--no-descriptions)');
  }
  if (previewOpts) {
    console.error(`  previews: ${previewStats.count} files, +${(previewStats.bytes / 1024).toFixed(1)} KiB`);
  }
  if (hrefFileCount || hrefExtCount) {
    console.error(`  hrefs: ${hrefFileCount + hrefExtCount} nodes (${hrefFileCount} file/folder via rules.hrefs, ${hrefExtCount} external via rules.externals)`);
  }
  if (rules.visibility) {
    console.error(`  visibility: project=${rules.visibility}, ${publicNodeCount} node(s) public via ${publicOrigins.length} declared public origin(s)${publicOrigins.length ? ` (${publicOrigins.join(', ')})` : ''}`);
  }
  if (args.out) console.error(`  wrote ${args.out} (${(json.length / 1024).toFixed(1)} KiB)`);
}

main();
