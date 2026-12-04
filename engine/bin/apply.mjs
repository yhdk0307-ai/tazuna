#!/usr/bin/env node
// apply.mjs — G12-A: 対話層 P1 の「適用」（GRAPH_CONTRACT.md §11.4）
//
//   node bin/apply.mjs --overlay overlay.json --proposals p.json --decisions d.json [--out overlay.json]
//                      [--graph graph.json] [--dry-run]
//
// AI は「外」にいる。会話はファイル（JSON）で往復する:
//   ① AI が *.proposals.json を書く（発話）
//   ② 人がブラウザで ✓/✗ を付け *.decisions.json を書き出す（返事）
//   ③ この apply.mjs が **accept された op だけ** を overlay へ書き込む
//   ④ node bin/extract.mjs … --overlay overlay.json --out graph.json で反映（従来手順のまま）
//
// 契約:
//   - 書き込み規則は §7.5 と完全に同一（bin/overlay_merge.mjs を extract.mjs と共有）
//   - **冪等・決定的**: 同じ入力を 2 回流せばバイト単位で同じ overlay になる
//   - 参照切れ（dangling）は **warning であって error ではない**（グラフが先に進んでいても読める）
//   - overlay 以外のファイルは絶対に書かない
//   - exit 1 は「入力ファイルが壊れている／引数が足りない」ときだけ
//
// Node 標準のみ・依存ゼロ・外部通信ゼロ。

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import process from 'node:process';
import {
  mergeNodeInto, mergeEdgeInto, mergeDiagramInto, viewId, describeOp,
} from './overlay_merge.mjs';

const USAGE = `Usage: node bin/apply.mjs --overlay <overlay.json> --proposals <p.proposals.json> --decisions <d.decisions.json>
                          [--out <overlay.json>] [--graph <graph.json>] [--dry-run]

  --overlay    書き込み先の overlay（存在しなければ新規に作る）
  --proposals  提案ファイル（§11.1）
  --decisions  判定ファイル（§11.2）。accept された op だけが適用される
  --tweaks     ブラウザで書き出した「手直し」の断片（§44）。人が動かした位置・経由点を
               overlay の同じビューへ id で重ねる（proposals/decisions とは独立に使える）
  --views      ブラウザで人が描いた図（§48）を**丸ごと** overlay の diagrams[] へ入れる。
               同じ id が既にあれば断る（上書きは --replace を付けたときだけ）
  --replace    --views で同じ id の図を置き換えてよい（描き直した図を持ち帰るとき）
  --out        書き込み先（既定: --overlay と同じ＝その場更新）
  --graph      生成 graph（任意）。参照先の実在確認と、生成エッジ/ビューを overlay へ写す元に使う
  --dry-run    何も書かずに「何が変わるか」だけ出す`;

// ────────────────────────────── CLI ──────────────────────────────

function parseArgs(argv) {
  const a = { overlay: null, proposals: null, decisions: null, tweaks: null, views: null, replace: false, out: null, graph: null, dryRun: false, help: false, unknown: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--overlay') a.overlay = argv[++i];
    else if (k === '--proposals') a.proposals = argv[++i];
    else if (k === '--decisions') a.decisions = argv[++i];
    else if (k === '--tweaks') a.tweaks = argv[++i];
    else if (k === '--views') a.views = argv[++i];
    else if (k === '--replace') a.replace = true;
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--graph') a.graph = argv[++i];
    else if (k === '--dry-run') a.dryRun = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else a.unknown.push(k);
  }
  return a;
}

function die(msg) { console.error(`apply: ${msg}`); process.exit(1); }

function readJSON(path, what) {
  let text;
  try { text = readFileSync(path, 'utf8'); }
  catch (err) { die(`${what} を読めません: ${path} (${err.code || err.message})`); }
  try { return { data: JSON.parse(text), text }; }
  catch (err) { die(`${what} が JSON として壊れています: ${path} — ${err.message}`); }
}

// 既存 overlay のインデント幅を保つ（overlay.json は 1 スペース）。
// これが無いと 1 回目の apply で全行が差分になり、冪等性の確認が目視できなくなる。
function detectIndent(text) {
  const m = text && text.match(/^\{\r?\n([ \t]+)"/);
  if (!m) return 1;
  return m[1][0] === '\t' ? '\t' : m[1].length;
}

// ────────────────────────────── overlay アクセサ ──────────────────────────────
// 配列/オブジェクトは「必要になったときだけ」作る。既存キーの位置は動かさない
// ＝ 2 回目の実行は同じ位置へ同じ値を書き戻すだけになり、出力がバイト安定する。
function arrOf(overlay, key) {
  if (!Array.isArray(overlay[key])) overlay[key] = [];
  return overlay[key];
}
const findById = (list, id) => list.find((x) => x && x.id === id);
const findView = (list, id) => list.find((d) => viewId(d) === id);

// ────────────────────────────── 適用 ──────────────────────────────

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); process.exit(0); }
  if (args.unknown.length) die(`未知の引数: ${args.unknown.join(' ')}\n${USAGE}`);
  // §44 --tweaks は proposals/decisions と独立に使える（人の手直しだけを持ち帰る経路）
  if (!args.overlay) die(`--overlay は必須です\n${USAGE}`);
  if (!args.tweaks && !args.views && (!args.proposals || !args.decisions)) {
    die(`--proposals / --decisions（または --tweaks / --views）が必要です\n${USAGE}`);
  }

  const overlayExists = existsSync(args.overlay);
  const overlayRaw = overlayExists ? readJSON(args.overlay, 'overlay') : { data: {}, text: null };
  const overlay = overlayRaw.data;
  if (!overlay || typeof overlay !== 'object' || Array.isArray(overlay)) die(`overlay がオブジェクトではありません: ${args.overlay}`);
  const indent = overlayExists ? detectIndent(overlayRaw.text) : 1;
  const trailingNL = overlayExists ? /\n$/.test(overlayRaw.text) : true;
  const before = overlayExists ? overlayRaw.text : null;
  const hadKey = new Set(Object.keys(overlay)); // 空セクションを勝手に増やさないための記録

  const pdoc = args.proposals ? readJSON(args.proposals, 'proposals').data : { proposals: [] };
  const ddoc = args.decisions ? readJSON(args.decisions, 'decisions').data : { decisions: [] };
  if (!Array.isArray(pdoc.proposals)) die(`proposals[] がありません: ${args.proposals}`);
  if (!Array.isArray(ddoc.decisions)) die(`decisions[] がありません: ${args.decisions}`);

  // ───────────── §44 手直しの取り込み ─────────────
  // ブラウザで生成図を動かした結果（位置・経由点）を overlay の同じビューへ **id で重ねる**。
  // ⚠ mergeDiagramInto は使わない: あれは「相手が生成図なら重ねる／そうでなければ丸ごと置換」で、
  //   overlay 側のエントリは生成図ではないので**置換**になり、前回までの手直しが消える。
  //   ここが欲しいのは常に「重ねる」なので、専用に書く。
  let tweakStat = null;
  if (args.tweaks) {
    const tdoc = readJSON(args.tweaks, 'tweaks').data;
    if (!Array.isArray(tdoc.diagrams)) die(`diagrams[] がありません: ${args.tweaks}`);
    if (!Array.isArray(overlay.diagrams)) overlay.diagrams = [];
    tweakStat = { views: 0, nodes: 0, edges: 0 };
    for (const view of tdoc.diagrams) {
      const id = viewId(view);
      if (!id) continue;
      let cur = overlay.diagrams.find((d) => viewId(d) === id);
      if (!cur) { cur = { meta: { id } }; overlay.diagrams.push(cur); }
      tweakStat.views++;
      for (const key of ['nodes', 'edges']) {
        const patch = Array.isArray(view[key]) ? view[key] : [];
        if (!patch.length) continue;
        if (!Array.isArray(cur[key])) cur[key] = [];
        for (const x of patch) {
          if (!x || x.id === undefined) continue;
          const i = cur[key].findIndex((y) => y && y.id === x.id);
          if (i !== -1) cur[key][i] = Object.assign({}, cur[key][i], x);
          else cur[key].push(x);
          tweakStat[key]++;
        }
      }
    }
  }

  // §48 人が描いた図を丸ごと入れる。手直し（--tweaks）は生成図への**差分**なので id で重ねるが、
  // こちらは図そのものが人の持ち物なので**丸ごと**入れる。黙った上書きは事故なので、同じ id が
  // あれば --replace が無い限り断る（ブラウザの相談文は、読み込んだ時点で既にあった図にだけ付ける）。
  // 生成図（select / meta.generated を持つ）は抽出器が作るものなので、ここからは入れない。
  let viewStat = null;
  if (args.views) {
    const vdoc = readJSON(args.views, 'views').data;
    if (!Array.isArray(vdoc.diagrams)) die(`diagrams[] がありません: ${args.views}`);
    if (!Array.isArray(overlay.diagrams)) overlay.diagrams = [];
    viewStat = { added: [], replaced: [] };
    for (const view of vdoc.diagrams) {
      const id = viewId(view);
      if (!id) die(`meta.id の無い図があります: ${args.views}`);
      if (view.select || view.meta?.generated) die(`'${id}' は生成図です（select / meta.generated）。人が描いた図だけを入れられます`);
      if (!Array.isArray(view.nodes) || !view.nodes.length) die(`'${id}' に箱がありません`);
      const i = overlay.diagrams.findIndex((d) => viewId(d) === id);
      if (i !== -1 && !args.replace) die(`'${id}' は overlay に既にあります。置き換えるなら --replace を付けてください`);
      if (i !== -1) { overlay.diagrams[i] = view; viewStat.replaced.push(id); }
      else { overlay.diagrams.push(view); viewStat.added.push(id); }
    }
  }

  // 参照先の実在確認（任意）。--graph が無いときは overlay 内だけで確認できる範囲に絞る。
  let gen = null;
  if (args.graph) {
    const g = readJSON(args.graph, 'graph').data;
    gen = {
      nodes: new Map((g.graph?.nodes || []).map((n) => [n.id, n])),
      edges: new Map((g.graph?.edges || []).map((e) => [e.id, e])),
      views: new Map((g.diagrams || []).map((d) => [viewId(d), d])),
    };
  }

  const byId = new Map(pdoc.proposals.map((p) => [p.id, p]));
  const applied = [];    // { ref, summary }
  const rejected = [];   // { ref, summary, reason }
  const deferred = [];   // { ref, summary }
  const dangling = [];   // { ref, summary, why }   ※ warning。適用できたものは applied にも載る
  const answers = [];    // { proposal, id, text }
  const warnings = [];   // それ以外の注意（生成物は消せない等）

  const hasNode = (id) => !!findById(arrOf(overlay, 'nodes'), id) || !!gen?.nodes.has(id);
  const hasEdge = (id) => !!findById(arrOf(overlay, 'edges'), id) || !!gen?.edges.has(id);

  // 生成側のエッジ/ビューへ部分更新をかけるには、まず overlay へ全体を写す
  // （§7.5 では edges / diagrams は「id で丸ごと置換」なので、部分だけ置くと元が消える）。
  function ensureOverlayEdge(id) {
    const list = arrOf(overlay, 'edges');
    const e = findById(list, id);
    if (e) return e;
    const g = gen?.edges.get(id);
    const fresh = g ? structuredClone(g) : { id };
    list.push(fresh);
    return fresh;
  }
  function ensureOverlayView(id) {
    const list = arrOf(overlay, 'diagrams');
    const d = findView(list, id);
    if (d) return d;
    const g = gen?.views.get(id);
    if (!g) return null;
    const fresh = structuredClone(g);
    list.push(fresh);
    return fresh;
  }

  for (const dec of ddoc.decisions) {
    const pid = dec?.proposal;
    const prop = byId.get(pid);
    if (!prop) {
      dangling.push({ ref: `${pid ?? '(proposal 無し)'}`, summary: '(この提案はファイルに無い)', why: `proposals に ${pid} がありません` });
      continue;
    }
    for (const ans of dec.answers || []) {
      if (ans && ans.id !== undefined) answers.push({ proposal: pid, id: ans.id, text: ans.text ?? '' });
    }
    for (const res of dec.results || []) {
      const i = res?.op;
      const ref = `${pid}#${i}`;
      const op = Array.isArray(prop.ops) ? prop.ops[i] : undefined;
      if (!op) {
        dangling.push({ ref, summary: '(この op は提案に無い)', why: `ops[${i}] が ${pid} にありません` });
        continue;
      }
      const summary = describeOp(op);
      const verdict = res.verdict;
      if (verdict === 'reject') { rejected.push({ ref, summary, reason: res.reason || '(理由なし)' }); continue; }
      if (verdict !== 'accept') { deferred.push({ ref, summary }); continue; } // defer / 未知の verdict は無視

      // ── accept: §7.5 の規則で overlay へ書く ──
      switch (op.op) {
        case 'set-props': {
          if (op.target === undefined || op.target === null) { dangling.push({ ref, summary, why: 'target がありません' }); break; }
          const kind = op.kind === 'edge' ? 'edge' : 'node';
          const exists = kind === 'edge' ? hasEdge(op.target) : hasNode(op.target);
          if (!exists && (gen || kind === 'edge')) {
            dangling.push({ ref, summary, why: `${kind} '${op.target}' が見つかりません（overlay へ新規エントリとして書きました）` });
          }
          if (kind === 'edge') {
            const e = ensureOverlayEdge(op.target);
            e.props = Object.assign(e.props || {}, op.props || {});
          } else {
            mergeNodeInto(arrOf(overlay, 'nodes'), { id: op.target, props: op.props || {} });
          }
          applied.push({ ref, summary });
          break;
        }
        case 'set-tags': {
          if (op.target === undefined || op.target === null) { dangling.push({ ref, summary, why: 'target がありません' }); break; }
          if (!hasNode(op.target) && gen) {
            dangling.push({ ref, summary, why: `node '${op.target}' が見つかりません（overlay へ新規エントリとして書きました）` });
          }
          const entry = mergeNodeInto(arrOf(overlay, 'nodes'), { id: op.target });
          const tags = new Set(entry.tags || []);
          for (const t of op.add || []) tags.add(t);
          for (const t of op.remove || []) {
            if (gen?.nodes.get(op.target)?.tags?.includes(t)) {
              // §7.5 の tags は「和集合」＝ overlay から消しても再抽出で戻る（rules を直すしかない）
              warnings.push(`${ref}: タグ '${t}' は生成側（rules）が付けています。overlay からは消せません — bin/rules を直してください`);
            }
            tags.delete(t);
          }
          if (tags.size) entry.tags = [...tags]; else delete entry.tags;
          if (!Object.keys(entry).some((k) => k !== 'id')) {
            // 何も残らないなら空エントリを残さない（冪等・ノイズ防止）
            const list = arrOf(overlay, 'nodes');
            list.splice(list.indexOf(entry), 1);
          }
          applied.push({ ref, summary });
          break;
        }
        case 'add-node': {
          const n = op.node;
          if (!n || n.id === undefined || n.id === null) { dangling.push({ ref, summary, why: 'node.id がありません' }); break; }
          if (n.parent !== undefined && n.parent !== null && !hasNode(n.parent) && gen) {
            dangling.push({ ref, summary, why: `parent '${n.parent}' が見つかりません（ノードは追加しました）` });
          }
          mergeNodeInto(arrOf(overlay, 'nodes'), n);
          applied.push({ ref, summary });
          break;
        }
        case 'add-edge': {
          const e = op.edge;
          if (!e || e.id === undefined || e.id === null) { dangling.push({ ref, summary, why: 'edge.id がありません' }); break; }
          const miss = [e.from, e.to].filter((r) => r !== undefined && !hasNode(String(r).split(':')[0]));
          if (miss.length && gen) {
            dangling.push({ ref, summary, why: `端点 ${miss.join(', ')} が見つかりません（エッジは追加しました）` });
          }
          mergeEdgeInto(arrOf(overlay, 'edges'), e);
          applied.push({ ref, summary });
          break;
        }
        case 'remove-edge': {
          const list = arrOf(overlay, 'edges');
          const idx = list.findIndex((x) => x && x.id === op.target);
          if (idx === -1) {
            dangling.push({ ref, summary, why: `overlay に edge '${op.target}' がありません（削除は no-op）` });
            if (gen?.edges.has(op.target)) {
              warnings.push(`${ref}: edge '${op.target}' は生成側（抽出器）のものです。overlay からは消せません — bin/rules を直してください`);
            }
            break;
          }
          list.splice(idx, 1);
          if (!list.length) delete overlay.edges;
          applied.push({ ref, summary });
          break;
        }
        case 'add-view': {
          const id = viewId(op.view);
          if (!id) { dangling.push({ ref, summary, why: 'view.meta.id がありません' }); break; }
          mergeDiagramInto(arrOf(overlay, 'diagrams'), structuredClone(op.view));
          applied.push({ ref, summary });
          break;
        }
        case 'set-view': {
          if (!op.view) { dangling.push({ ref, summary, why: 'view（対象 id）がありません' }); break; }
          const d = ensureOverlayView(op.view);
          if (!d) {
            dangling.push({ ref, summary, why: `view '${op.view}' が overlay にも graph にもありません（--graph を渡すと生成ビューへも当てられます）` });
            break;
          }
          Object.assign(d, structuredClone(op.patch || {}));
          applied.push({ ref, summary });
          break;
        }
        default:
          dangling.push({ ref, summary, why: `未知の op '${op.op}'（§11.1 の 7 語彙のみ）` });
      }
    }
  }

  // 空のセクションは書き出さない（提案を 1 つも適用しなければ overlay はバイト単位で不変）
  for (const k of ['nodes', 'edges', 'diagrams']) {
    if (Array.isArray(overlay[k]) && overlay[k].length === 0 && !hadKey.has(k)) delete overlay[k];
  }

  const outPath = args.out || args.overlay;
  const text = JSON.stringify(overlay, null, indent) + (trailingNL ? '\n' : '');
  const changed = before === null ? true : text !== before;

  if (!args.dryRun) {
    mkdirSync(dirname(outPath) || '.', { recursive: true });
    writeFileSync(outPath, text);
  }

  // ────────────────────────────── stderr サマリ（§11.4） ──────────────────────────────
  // AI が次のラウンドで読む。却下理由と質問への回答が「返事」の実体なので必ず出す。
  if (viewStat) {
    console.error(`apply: 図（§48）追加 ${viewStat.added.length} 件 [${viewStat.added.join(', ')}] / 置換 ${viewStat.replaced.length} 件 [${viewStat.replaced.join(', ')}]`);
  }
  if (tweakStat) {
    console.error(`apply: 手直し（§44）ビュー ${tweakStat.views} 件 / ノード ${tweakStat.nodes} 件 / エッジ ${tweakStat.edges} 件を overlay へ重ねました`);
  }
  console.error(`apply: 適用 ${applied.length} 件 / 却下 ${rejected.length} 件 / 参照切れ ${dangling.length} 件`
    + (deferred.length ? ` / 保留 ${deferred.length} 件` : '')
    + `  (proposals ${args.proposals}, decisions ${args.decisions})`);
  if (applied.length) {
    console.error('  applied:');
    for (const a of applied) console.error(`    ${a.ref}  ${a.summary}`);
  }
  if (rejected.length) {
    console.error('  rejected（AI への返事・却下理由）:');
    for (const r of rejected) console.error(`    ${r.ref}  ${r.summary}  — ${r.reason}`);
  }
  if (deferred.length) {
    console.error('  deferred（保留）:');
    for (const d of deferred) console.error(`    ${d.ref}  ${d.summary}`);
  }
  if (dangling.length) {
    console.error('  dangling（参照切れ・警告のみ）:');
    for (const d of dangling) console.error(`    ${d.ref}  ${d.summary}  — ${d.why}`);
  }
  if (warnings.length) {
    console.error('  warnings:');
    for (const w of warnings) console.error(`    ${w}`);
  }
  if (answers.length) {
    console.error('  answers（質問への回答）:');
    for (const a of answers) console.error(`    ${a.proposal} ${a.id}  — ${a.text}`);
  }
  if (!gen) console.error('  note: --graph を渡すと参照先（ノード/エッジ/ビューの実在）まで検査します');
  if (args.dryRun) {
    console.error(`  dry-run: ${outPath} は書き換えていません（${changed ? '差分あり' : '差分なし'}・${(text.length / 1024).toFixed(1)} KiB 相当）`);
  } else {
    console.error(`  wrote ${outPath} (${(text.length / 1024).toFixed(1)} KiB${changed ? '' : '・内容は不変'})`);
  }
}

main();
