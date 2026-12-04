// sample_graph.checks.mjs — 「抽出した図」を相手にするエディタの検査（verify.mjs から呼ぶ）
//
// 相手は架空のリポジトリ fixtures/sample_repo/ を bin/extract.mjs で抽出した fixtures/sample_graph.json
// （rules と overlay も fixtures/ にある。作り直し・差分検査は verification/sample_graph.mjs）。
//
// なぜ別ファイルか: 以前この種の検査（派生ノードのドラッグ昇格・接地枠・層帯・吹き出し・手直し・
// ロック・ペイン・…）は、開発元のリポジトリの実データでしか回っていなかった。道具の検査が道具の外の
// データに依存すると、道具だけを配った先では一度も回らない。そこで同じ形を持つ架空のリポジトリを
// 置き、**同じ判定式**をそこへ当て直した（数・id は見本に合わせて読み替えた。性質は変えていない）。
// 数が 900 行を超えるので verify.mjs 本体から分けた。共通の土台（ブラウザ・ok()・集計）は verify.mjs が
// 起こしたものをそのまま受け取る。
//
// 検査名の頭（g5 / g8 / g10 / g11 / g13 / g14a・g14b / g15 / §40 / §40.6 / §42 / §44〜§48 / g17〜g19 /
// g19b(§32.8) / g19c(§34) / g20 / g21 / g22a〜c / g37 / g39）は、元の検査と同じ番号を使っている。

import { readFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Model from '../src/model.js';
import * as Layout from '../src/layout.js';
import { openInspSec, openLeftPane, expandEntityTree, ENGINE_DIR } from './harness.mjs';
import { sampleGraphIsFresh, ensureSampleGraph, SAMPLE_OVERLAY } from './sample_graph.mjs';

export async function runSampleGraphChecks(S) {
  const { REPO, APP, ENGINE, BASE, browser, page, errors, ok } = S;
  // 見本の図（静的サーバの root から見たパス）と、その図の root（＝sample_repo/）を
  // interactive/index.html から見た相対パス（?root= に渡す。ファイルを「開く」検査が使う）。
  const SG = ENGINE + '/verification/fixtures/sample_graph.json';
  const ROOT = '../verification/fixtures/sample_repo/';
  const SAMPLE_REPO_URL = ENGINE + '/verification/fixtures/sample_repo';
  // 配った先（tazuna の engine/）には図そのものを同梱しない（private を宣言した構造図なので書き出しの検査が止める）。
  // 無ければ sample_repo から作る（抽出は決定的なので、開発元でコミットしたものと同じバイト列になる）
  ensureSampleGraph();

  // ── 見本そのもの: コミット済みの図が「いま抽出し直した図」と 1 バイトも違わない ──
  // （rules / overlay / sample_repo を直したのに図を作り直し忘れると、以下の検査は古い図を見ることになる）
  {
    const fr = sampleGraphIsFresh();
    ok('sample-graph: fixtures/sample_graph.json equals a fresh extraction of fixtures/sample_repo (rules + overlay) byte for byte — regenerate with `node verification/sample_graph.mjs`',
      fr.fresh, JSON.stringify(fr));
    const g = JSON.parse(readFileSync(join(REPO, SG), 'utf8'));
    const ids = new Set(g.diagrams.map(d => d.meta.id));
    const shape = {
      views: [...ids].join(','),
      scopes: g.graph.nodes.filter(n => n.type === 'scope').length,
      subScopes: g.graph.nodes.filter(n => n.type === 'scope' && n.parent).length,
      externals: g.graph.nodes.filter(n => n.type === 'external').length,
      rels: [...new Set(g.graph.edges.map(e => e.rel))].sort().join(','),
      visibility: g.project.visibility, publicOrigins: (g.project.publicOrigins || []).length,
    };
    ok('sample-graph: the fixture has the shape these checks rely on — dir / imports / nested / publishes / overview_auto / externals_auto / publish_flow views, nested scopes, externals, imports + links + publishes edges, and a private project with public origins',
      ['dir', 'imports', 'nested', 'publishes', 'overview_auto', 'externals_auto', 'publish_flow'].every(v => ids.has(v))
      && shape.subScopes >= 8 && shape.externals >= 5 && ['contains', 'imports', 'links', 'publishes'].every(r => shape.rels.includes(r))
      && shape.visibility === 'private' && shape.publicOrigins > 0,
      JSON.stringify(shape));
  }

  // ── G5 (2026-09-14): 派生/自動配置ノードをユーザが触ったら「手置き」へ昇格する（GRAPH_CONTRACT §2-1）──
  // 過去バグ: ドラッグ移動しても node.__derived/__autoPos が残り、projectToJSON の stripDerived が
  // ノードごと（__derived）／x/y だけ（__autoPos）剥がすため、保存 JSON にドラッグ結果が一切残らず、
  // save→reload・undo/redo の往復で位置が静かに元へ戻っていた（実リポジトリの構造図の Directory view で実測）。
  {
    await page.goto(`${BASE + APP}?src=${SG}`);
    await page.waitForTimeout(2500);
    await page.locator('.de-iconbar button[data-projection="flat"]').click();
    await page.waitForTimeout(500);
    await page.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await page.waitForTimeout(500);
    await page.locator('.de-iconbar button:has-text("Fit")').first().click();
    await page.waitForTimeout(300);
    // G15: ロックが既定 ON になったので、ドラッグを試す前に必ず解除する。
    // （解除し忘れると「ドラッグしても動かない」＝ G5 の回帰と区別が付かない失敗になる）
    await page.evaluate(() => window.diagramEditor.setLocked(false));
    await page.waitForTimeout(100);
    // 派生ノードの描画中心 client 座標を view.{x,y,k} から逆算し、実マウスでドラッグする
    const tgt = await page.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const n = ed.model.nodes.find(x => x.__derived && x.id !== '.');
      const rect = r.svg.getBoundingClientRect(), v = r.view;
      return { id: n.id, x: n.x, y: n.y, cx: rect.left + v.x + (n.x + n.w / 2) * v.k, cy: rect.top + v.y + (n.y + n.h / 2) * v.k, derived: !!n.__derived, auto: !!n.__autoPos };
    });
    await page.mouse.move(tgt.cx, tgt.cy); await page.mouse.down();
    await page.mouse.move(tgt.cx + 60, tgt.cy + 120, { steps: 8 }); await page.mouse.up();
    await page.waitForTimeout(500);
    const dragged = await page.evaluate(id => {
      const ed = window.diagramEditor; const n = ed.model.nodes.find(x => x.id === id);
      const saved = JSON.parse(ed.hist[ed.histIdx].json).diagrams.find(d => d.meta.id === 'dir');
      const sn = saved.nodes.find(x => x.id === id);
      return { liveX: n.x, liveY: n.y, liveDerived: !!n.__derived, liveAuto: !!n.__autoPos, savedNodes: saved.nodes.length,
        savedHasNode: !!sn, savedXY: sn && [sn.x, sn.y], savedEntityId: sn?.entityId, noDunder: !/"__[A-Za-z0-9_]*"\s*:/.test(JSON.stringify(saved)) };
    }, tgt.id);
    ok('g5: real-mouse drag of a DERIVED node promotes it to hand-placed: saved JSON keeps that node with the dragged x/y (+entityId), no __ leak, siblings not saved',
      tgt.derived && tgt.auto && !dragged.liveDerived && !dragged.liveAuto && dragged.savedHasNode && dragged.savedNodes === 1
      && dragged.savedXY[0] === dragged.liveX && dragged.savedXY[1] === dragged.liveY && (dragged.liveX !== tgt.x || dragged.liveY !== tgt.y)
      && dragged.savedEntityId === tgt.id && dragged.noDunder,
      JSON.stringify({ tgt, dragged }));
    // save→reload（保存 JSON をそのまま再ロード）: 位置が持続し、他ノードは派生のまま・エッジも描画される
    const draggedJson = await page.evaluate(() => window.diagramEditor.hist[window.diagramEditor.histIdx].json);
    await page.evaluate(j => window.diagramEditor.loadProject(j), draggedJson);
    await page.waitForTimeout(600);
    await page.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await page.waitForTimeout(400);
    const reloaded = await page.evaluate((id) => {
      const ed = window.diagramEditor, m = ed.model; const n = m.nodes.find(x => x.id === id);
      return { x: n?.x, y: n?.y, derived: !!n?.__derived, label: n?.label, type: n?.type, othersDerived: m.nodes.filter(x => x.id !== id && x.__derived).length,
        total: m.nodes.length, edges: m.edges.length, svgEdges: document.querySelectorAll('[data-renderer="flat"] [data-kind="edge"]').length };
    }, tgt.id);
    const stable = await page.evaluate(j => window.diagramEditor.hist[window.diagramEditor.histIdx].json === j, draggedJson);
    ok('g5: dragged position persists across save→reload; the other nodes stay derived (re-materialized label/type) and derived edges still render; byte-stable',
      reloaded.x === dragged.liveX && reloaded.y === dragged.liveY && !reloaded.derived && reloaded.label && reloaded.type === 'folder'
      && reloaded.othersDerived === reloaded.total - 1 && reloaded.edges > 0 && reloaded.svgEdges === reloaded.edges && stable,
      JSON.stringify({ reloaded, stable }));
    // Ctrl+Z: ドラッグ前のスナップショット＝派生に戻り元の自動配置位置へ
    await page.goto(`${BASE + APP}?src=${SG}`);
    await page.waitForTimeout(2500);
    await page.locator('.de-iconbar button[data-projection="flat"]').click();
    await page.waitForTimeout(400);
    await page.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await page.waitForTimeout(400);
    await page.locator('.de-iconbar button:has-text("Fit")').first().click();
    await page.waitForTimeout(300);
    const t2 = await page.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer; const n = ed.model.nodes.find(x => x.__derived && x.id !== '.');
      const rect = r.svg.getBoundingClientRect(), v = r.view;
      return { id: n.id, x: n.x, y: n.y, cx: rect.left + v.x + (n.x + n.w / 2) * v.k, cy: rect.top + v.y + (n.y + n.h / 2) * v.k };
    });
    await page.mouse.move(t2.cx, t2.cy); await page.mouse.down(); await page.mouse.move(t2.cx + 80, t2.cy + 100, { steps: 6 }); await page.mouse.up();
    await page.waitForTimeout(400);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(700);
    // undo は「スナップショット時に開いていた図」へ戻る（構造図の entry は overlay で
    // 'overview' になった）。ドラッグした 'dir' を明示的に開き直してからノードを見る
    // ＝ 図の entry / view 構成の変化でこのチェックが壊れないようにする。
    await page.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await page.waitForTimeout(300);
    const undone = await page.evaluate(id => { const n = window.diagramEditor.model.nodes.find(x => x.id === id); return { x: n.x, y: n.y, derived: !!n.__derived, auto: !!n.__autoPos }; }, t2.id);
    ok('g5: Ctrl+Z after the drag returns the node to derived/auto-positioned at its original layout position',
      undone.derived && undone.auto && undone.x === t2.x && undone.y === t2.y, JSON.stringify({ t2: { x: t2.x, y: t2.y }, undone }));
    // インスペクタ編集（w）でも昇格＝保存 JSON に残る（同じバグ族: __derived ノードの編集が保存で消える）
    await page.evaluate(id => window.diagramEditor.select({ kind: 'node', id }), t2.id);
    await page.waitForTimeout(300);
    // §8 の折りたたみ（詳細は既定 closed）で非表示だと fill() が 30 秒タイムアウトして走査ごと落ちる。
    // 「開いていなければ開く」helper を通してから触る（既定が open/closed どちらでも動く）。
    await openInspSec(page, '基本');
    const wInput = page.locator('.de-inspsec-body label:text-is("w") + input, label:text-is("w") + input').first();
    await wInput.fill('220'); await wInput.dispatchEvent('change');
    await page.waitForTimeout(400);
    const insp = await page.evaluate(id => {
      const ed = window.diagramEditor; const saved = JSON.parse(ed.hist[ed.histIdx].json).diagrams.find(d => d.meta.id === 'dir');
      const sn = saved.nodes.find(x => x.id === id); return { savedW: sn?.w, savedHasXY: !!sn && typeof sn.x === 'number', liveW: ed.model.nodes.find(x => x.id === id).w };
    }, t2.id);
    ok('g5: inspector edit (w) on a derived node also promotes it: saved JSON keeps the node with w=220 and its x/y',
      insp.savedW === 220 && insp.liveW === 220 && insp.savedHasXY, JSON.stringify(insp));
  }

  // ── 24. (G8) ↗ リンクバッジは Alt 無しのタップ/クリックで遷移する（タッチ端末の §7.4 ドリルダウン） ──
  // 過去バグ: flat の hitTest がバッジを知らず、ノード本体と同じ kind:'node' を返していた。編集モード（出荷物の既定）の
  // ノードクリックは「Alt 押下時だけ遷移」なので、Alt キーの無い携帯では nested ビューの ↗ を叩いても 1 段も潜れなかった
  //（生成された view~ リンクが実機で到達不能）。描画とヒット判定の幾何は linkBadgePoint() 1 本に集約する。
  {
    const beforeErr = errors.length;
    const mob = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    mob.on('pageerror', e => errors.push('g8-mobile: ' + e.message.slice(0, 160)));
    await mob.goto(`${BASE + APP}?src=${SG}`);
    await mob.waitForTimeout(2500);
    await mob.evaluate(() => window.diagramEditor.goToDiagram('nested'));
    await mob.waitForTimeout(600);
    await mob.locator('.de-iconbar button:has-text("Fit")').first().click();
    await mob.waitForTimeout(300);
    const g8pts = await mob.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const n = ed.model.nodes.find(x => x.id === 'tools');
      const rect = r.svg.getBoundingClientRect(), v = r.view;
      const c = (x, y) => ({ x: rect.left + v.x + x * v.k, y: rect.top + v.y + y * v.k });
      const b = r.linkBadgePoint(n);
      // 描画されたバッジ円とヒット幾何が同一（描画と判定を別々に書くとズレる）
      const circle = document.querySelector(`[data-renderer="flat"] [data-kind="node"][data-id="${CSS.escape(n.id)}"] circle`);
      const drawn = circle && { cx: +circle.getAttribute('cx'), cy: +circle.getAttribute('cy'), r: +circle.getAttribute('r') };
      return { mode: ed.mode, badge: c(b.x, b.y), body: c(n.x + n.w / 2, n.y + n.h / 2), link: n.link,
        geomSame: !!drawn && drawn.cx === b.x && drawn.cy === b.y && drawn.r === b.r,
        hitBadge: r.hitTest(c(b.x, b.y).x, c(b.x, b.y).y), hitBody: r.hitTest(c(n.x + n.w / 2, n.y + n.h / 2).x, c(n.x + n.w / 2, n.y + n.h / 2).y) };
    });
    await mob.touchscreen.tap(g8pts.badge.x, g8pts.badge.y);
    await mob.waitForTimeout(800);
    const g8afterBadge = await mob.evaluate(() => ({ cur: window.diagramEditor.currentId, virtual: window.diagramEditor.model.__virtual === true }));
    await mob.evaluate(() => window.diagramEditor.navBack());
    await mob.waitForTimeout(400);
    await mob.evaluate(() => window.diagramEditor.goToDiagram('nested'));
    await mob.waitForTimeout(400);
    await mob.locator('.de-iconbar button:has-text("Fit")').first().click();
    await mob.waitForTimeout(300);
    await mob.touchscreen.tap(g8pts.body.x, g8pts.body.y);   // 本体タップは従来通り「選択」で止まる（誤遷移しない）
    await mob.waitForTimeout(500);
    const g8afterBody = await mob.evaluate(() => ({ cur: window.diagramEditor.currentId, sel: window.diagramEditor.selection?.id }));
    await mob.close();
    const g8 = {
      mode: g8pts.mode, link: g8pts.link, geomSame: g8pts.geomSame,
      hitBadgeKind: g8pts.hitBadge?.kind, hitBodyKind: g8pts.hitBody?.kind,
      badgeTapDrills: g8afterBadge.cur === 'view~tools' && g8afterBadge.virtual,
      bodyTapSelectsOnly: g8afterBody.cur === 'nested' && g8afterBody.sel === 'tools',
    };
    ok('g8: on a touch device (390x844, hasTouch, edit mode) tapping the ↗ badge drills into view~tools without Alt; tapping the node body still only selects; badge draw/hit geometry is one function',
      g8.mode === 'edit' && g8.geomSame && g8.hitBadgeKind === 'link' && g8.hitBodyKind === 'node' && g8.badgeTapDrills && g8.bodyTapSelectsOnly && errors.length === beforeErr,
      JSON.stringify(g8));
  }

  // ── 25. (G10) リフト線の貫通 / 連結成分パッキング / 長いラベル / overlay の entityId ──
  // 背景（G8 の「報告のみ」4 件）: ①nested で tools を展開するとリフト線が tools/diagram_engine を貫き
  // `imports ×2` ラベルが箱に完全に隠れた ②Imports の Fit が k=0.275（13px ラベルが 3.6px）で読めない
  // ③170×44 の派生ノードで長いラベルがアイコン／サブラベルへ重なる ④overlay の overview ノード
  // `claude_md` に entityId が無く graph の CLAUDE.md と結びついていなかった。
  {
    const sampleGraphG10 = JSON.parse(readFileSync(join(REPO, SG), 'utf8'));

    // (a) nested + tools 展開: リフト線がどのノードの箱も通らず、ラベルもどの箱にも覆われない
    const rawNested = structuredClone(sampleGraphG10);
    rawNested.diagrams.find(d => d.meta.id === 'nested').select.expanded = ['tools'];
    const nestedProj = Model.normalizeProject(rawNested);
    const nestedD = nestedProj.diagrams.find(d => d.meta.id === 'nested');
    const nodeRects = nestedD.nodes.map(n => ({ id: n.id, x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h }));
    // G6 のサンプラと同じ「軸平行セグメントの帯」判定を 3px 刻みの点サンプルでも二重に確認する
    const sampleHits = (pts, skip) => {
      const bad = [];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 3));
        for (let s = 0; s <= steps; s++) {
          const x = a.x + (b.x - a.x) * (s / steps), y = a.y + (b.y - a.y) * (s / steps);
          for (const r of nodeRects) {
            if (skip.has(r.id)) continue;
            if (x > r.x1 + 1 && x < r.x2 - 1 && y > r.y1 + 1 && y < r.y2 - 1) bad.push(r.id);
          }
        }
      }
      return [...new Set(bad)];
    };
    const liftedEdges = nestedD.edges.filter(e => e.__lifted);
    const g10a = { lifted: liftedEdges.length, pierced: [], labelCovered: [] };
    for (const e of liftedEdges) {
      const pts = Layout.edgePolyline(nestedD, e);
      const ends = new Set([String(e.from).split(':')[0], String(e.to).split(':')[0]]);
      g10a.pierced.push(...sampleHits(pts, ends).map(id => `${e.id}→${id}`));
      const wchars = Math.max(...String(e.label).split('\n').map(s => s.length));
      const lw = Math.min(wchars, 24) * 6.4 + 14, lh = 16;
      const m = Layout.freeLabelPoint(pts, nodeRects, lw, lh);
      const bb = { x1: m.x - lw / 2, y1: m.y - lh / 2, x2: m.x + lw / 2, y2: m.y + lh / 2 };
      for (const r of nodeRects) if (bb.x1 < r.x2 && r.x1 < bb.x2 && bb.y1 < r.y2 && r.y1 < bb.y2) g10a.labelCovered.push(`${e.id}→${r.id}`);
    }
    ok('g10: in the nested view with `tools` expanded, every lifted edge path samples 0 points inside a non-endpoint node box and its label bbox is covered by no node',
      liftedEdges.length > 0 && g10a.pierced.length === 0 && g10a.labelCovered.length === 0, JSON.stringify(g10a));

    // (c) Imports / Publishes の Fit（1400×900 の実ブラウザ）: k と実ラベル px、重なり 0
    const fitPage = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    fitPage.on('pageerror', e => errors.push('g10-fit: ' + e.message.slice(0, 160)));
    await fitPage.goto(`${BASE + APP}?src=${SG}`);
    await fitPage.waitForTimeout(2500);
    const fitK = {};
    for (const id of ['imports', 'publishes']) {
      await fitPage.evaluate(v => window.diagramEditor.goToDiagram(v), id);
      await fitPage.waitForTimeout(500);
      await fitPage.locator('.de-iconbar button:has-text("Fit")').first().click();
      await fitPage.waitForTimeout(400);
      fitK[id] = await fitPage.evaluate(() => {
        const ed = window.diagramEditor, r = ed.renderer, b = r.stackedBounds(0);
        let overlaps = 0;
        const ns = ed.model.nodes;
        for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
          const p = ns[i], q = ns[j];
          if (Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x) > 0.01 && Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y) > 0.01) overlaps++;
        }
        // G13: 判定は k ではなく **画面上の実効ラベル px**（基準フォント × Fit 倍率）で行う。
        // k の閾値は「13px 基準で 6.5px」を意味していたが、基準を 15px へ上げると同じ可読性でも
        // k は下がる（箱が広くなるぶん Fit が引く）。守りたいのは倍率ではなく読める大きさ。
        const t = document.querySelector('[data-renderer="flat"] .de-node-label');
        const fontPx = t ? parseFloat(getComputedStyle(t).fontSize) : 0;
        return { k: +r.view.k.toFixed(3), fontPx, effectivePx: +(fontPx * r.view.k).toFixed(2),
          w: Math.round(b.w), h: Math.round(b.h), nodes: ns.length, overlaps };
      });
    }
    // ⚠ 2026-09-21: 「Fit したとき全部が 6.5px 以上で読める」という前提は、**リポジトリが育つと
    //   そもそも成り立たない**。既定の rel ビューは connectedOnly で該当ノードを全部出すので、
    //   ファイルが増えれば箱も増える。実測: Imports は 99 ノード・実効 6.44px で、閾値まで
    //   余裕 1%——この日ツール自身のソースを 4 本足しただけで割った。つまりこの検査は
    //   「道具が壊れた」ではなく「リポジトリが育った」で落ちる。
    //   ユーザー判断（2026-09-21）: **図は全件のまま**にして、検査の側を実態に合わせる
    //   （見たいときはズームする。上限を設けて勝手に間引くと、今度は「出ていないもの」が
    //   見えなくなる）。
    //   そこで守る不変条件を 2 つに分けた:
    //     ① どの大きさでも **箱が重ならない**（これはレイアウトの責任。緩めない）
    //     ② **小さい図は Fit で読める**（箱が FIT_READABLE_MAX 以下なら 6.5px 以上）
    //   大きい図に ② を求めない代わりに、①と「Fit が破綻していない（k > 0）」は必ず見る。
    const FIT_READABLE_MAX = 40;
    const fitJudge = Object.entries(fitK).map(([id, m]) => ({
      id, ...m,
      okOverlap: m.overlaps === 0,
      okFit: m.k > 0,
      okReadable: m.nodes > FIT_READABLE_MAX ? true : m.effectivePx >= 6.5,
      small: m.nodes <= FIT_READABLE_MAX,
    }));
    ok('g10: 1400×900 で既定ビューが破綻しない — どの大きさでも箱は重ならず、Fit も成立する。'
      + `ラベルが 6.5px 以上で読めることは箱 ${FIT_READABLE_MAX} 個以下の図にだけ求める`
      + '（大きい図は全件出してズームで読む＝ユーザー判断。枚数で間引くと「出ていないもの」が見えなくなる）',
      fitJudge.every(j => j.okOverlap && j.okFit && j.okReadable),
      JSON.stringify(fitJudge));

    // (d) 長いラベル: 自動幅は [w, 2.2w]、入らなければ … ＋ <title>、h<40 はサブラベルを描かない
    const rawDir = structuredClone(sampleGraphG10);
    rawDir.diagrams.find(d => d.meta.id === 'dir').select.expanded = ['tools', 'tools/graph_kit'];
    const dirProj = Model.normalizeProject(rawDir);
    const dirD = dirProj.diagrams.find(d => d.meta.id === 'dir');
    const baseW = rawDir.diagrams.find(d => d.meta.id === 'dir').layout.node.w;
    const longNode = dirD.nodes.find(n => n.id === 'tools/graph_kit/icon_pack_selection_table.json');
    const widthCase = {
      baseW,
      widened: longNode?.w,
      inRange: dirD.nodes.every(n => n.w >= baseW && n.w <= baseW * 2.2 + 0.001),
      fitsLabel: !!longNode && Model.textWidthPx(longNode.label) <= Model.labelBoxWidth(longNode.w, !!longNode.icon),
      savedHasNoNodes: JSON.parse(Model.projectToJSON(dirProj)).diagrams.find(d => d.meta.id === 'dir').nodes.length === 0,
    };
    await fitPage.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), rawDir);
    await fitPage.waitForTimeout(900);
    await fitPage.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await fitPage.waitForTimeout(500);
    await fitPage.locator('.de-iconbar button:has-text("Fit")').first().click();
    await fitPage.waitForTimeout(400);
    const render = await fitPage.evaluate(() => {
      const id = 'tools/graph_kit/icon_pack_selection_table.json';
      const g = document.querySelector(`[data-renderer="flat"] [data-kind="node"][data-id="${CSS.escape(id)}"]`);
      if (!g) return { found: false };
      const label = [...g.querySelectorAll('text.de-node-label')].map(t => t.textContent);
      const sub = g.querySelector('text.de-node-sublabel');
      const title = g.querySelector('title');
      const node = window.diagramEditor.model.nodes.find(n => n.id === id);
      // ラベルの描画範囲がアイコン（x+9 … x+27）へ食い込んでいないこと
      const icon = g.querySelector('g[data-icon], g');
      const lb = g.querySelector('text.de-node-label')?.getBBox?.();
      return {
        found: true, label, lines: label.length, w: node.w, h: node.h,
        sublabelDrawn: !!sub, titleText: title?.textContent || null,
        labelLeft: lb ? +(lb.x - node.x).toFixed(1) : null, hasIcon: !!node.icon, iconTag: icon?.tagName,
      };
    });
    const labelCase = {
      ...widthCase,
      lines: render.lines, sublabelDrawn: render.sublabelDrawn, title: render.titleText, labelLeft: render.labelLeft,
    };
    ok('g10: derived nodes auto-widen to fit their label (clamped to 2.2x) and the label is drawn to the right of the icon on a single line — nothing of it is saved',
      widthCase.inRange && widthCase.widened > baseW && widthCase.fitsLabel && widthCase.savedHasNoNodes
      && render.found && render.lines === 1 && render.labelLeft >= 27,
      JSON.stringify(labelCase));

    // (f) overlay: 生成された全体像の箱が graph のノードへ解決し、validateProject は warning 0・二重往復でバイト安定
    // 2026-09-19: 手書き overview（claude_md という手置き id を持っていた）は引退。
    // 同じ性質を、自動の全体像のスコープ箱（entityId = ~scope/rules）で見る。
    {
      const v = Model.validateProject(structuredClone(sampleGraphG10));
      const proj = Model.normalizeProject(structuredClone(sampleGraphG10));
      const ov = proj.diagrams.find(d => d.meta.id === 'overview_auto');
      const cm = ov?.nodes.find(n => n.id === '~scope/rules');
      const j1 = Model.projectToJSON(proj);
      const j2 = Model.projectToJSON(Model.normalizeProject(JSON.parse(j1)));
      const ovCase = {
        errors: v.errors.length, warnings: v.warnings.length,
        entityId: cm?.entityId, resolved: !!cm?.__entity, label: cm?.label,
        x: cm?.x, y: cm?.y, w: cm?.w, h: cm?.h, byteStable: j1 === j2,
        occurrences: Model.occurrencesOf(proj, '~scope/rules').length,
      };
      ok('g10: a generated summary box resolves to its graph node (label from the ledger, position from the layout), validateProject reports 0 warnings — derived nodes, derived group members and hand-added edges must all validate — and the file is byte-stable across a double round-trip',
        v.errors.length === 0 && v.warnings.length === 0 && cm?.entityId === '~scope/rules' && ovCase.resolved
        && cm.label === 'Rules' && typeof cm.x === 'number' && typeof cm.y === 'number'
        && ovCase.byteStable && ovCase.occurrences > 0, JSON.stringify(ovCase));
    }

    // (g) nested + 展開の実ブラウザ描画（スクショ・page error 0）
    const beforeErrG10 = errors.length;
    await fitPage.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), rawNested);
    await fitPage.waitForTimeout(900);
    await fitPage.evaluate(() => window.diagramEditor.goToDiagram('nested'));
    await fitPage.waitForTimeout(500);
    await fitPage.locator('.de-iconbar button:has-text("Fit")').first().click();
    await fitPage.waitForTimeout(400);
    const expandedFrames = await fitPage.evaluate(() => window.diagramEditor.model.groups.map(g => g.id));
    const drawn = await fitPage.evaluate(() => {
      const out = [];
      for (const g of document.querySelectorAll('[data-renderer="flat"] [data-kind="edge"]')) {
        const id = g.getAttribute('data-id');
        if (!id.startsWith('lift~')) continue;
        const t = g.querySelector('text.de-edge-label');
        const b = t?.getBBox?.();
        const covered = [...document.querySelectorAll('[data-renderer="flat"] [data-kind="node"] rect.de-node-shape')].some(r => {
          const n = r.getBBox();
          return b && b.x < n.x + n.width && n.x < b.x + b.width && b.y < n.y + n.height && n.y < b.y + b.height;
        });
        out.push({ id, label: t?.textContent, covered });
      }
      return out;
    });
    await fitPage.close();
    ok('g10: the rendered nested view with `tools` expanded (sub-frame present) draws every lifted label outside every node rect (browser getBBox), with 0 page errors',
      drawn.length > 0 && drawn.every(d => d.covered === false) && expandedFrames.includes('nested~tools')
      && errors.length === beforeErrG10, JSON.stringify({ frames: expandedFrames, drawn }));
  }

  // ── 26. (G11) §10 container を iso/webgl でも描く＋ 全体像のルート枠 / §9 説明の出どころ・鮮度バッジ ──
  // ⚠ 2026-09-19: 手書きの overview を引退させたので、この検査は **overview_auto**（宣言から
  //    自動生成される全体像）を見る。ルート枠はそちらが summaries[].frame で持つようになった
  //    ＝「枠が段積みプレートを全部囲む」という §10 の性質は実データで守られたまま。
  // 背景: ① container グループは flat でしか描かれず、要約図に「全体＝リポジトリ」を置けなかった
  // （G7 の LESSONS に「据え置き」と記録）②説明はほぼ空（13/871）で、誰が書いたかも分からなかった。
  {
    const g11 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g11.on('pageerror', e => errors.push('g11: ' + e.message.slice(0, 160)));
    const beforeErrG11 = errors.length;
    await g11.goto(`${BASE + APP}?src=${SG}`);
    await g11.waitForTimeout(2500);
    await g11.evaluate(() => window.diagramEditor.goToDiagram('overview_auto'));
    await g11.waitForTimeout(500);

    // (a) flat: ルート枠が 3 枚のプレート（段積み後）を全部囲む。かつプレートのクリックは
    //     これまで通り単層ページへ遷移する（枠が手前に来て遷移を奪わない＝hitTest の優先順位）
    await g11.locator('.de-iconbar button[data-projection="flat"]').click();
    await g11.waitForTimeout(600);
    await g11.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g11.waitForTimeout(400);
    // 2026-09-19: 手書き overview の引退にともない、この検査は自動の全体像を見る。
    // 自動の図は platform（層の帯）を持たない — 一度入れて撤回した。自動レイアウトは層を
    // 考慮せずグラフ構造で配置するため、各帯の外接矩形が重なって誤解させるため（extract.mjs
    // の summaryGroups に理由を残した）。プレートのクリック遷移は別の検査
    // 「flat: plate click enters single-layer page」が引き続きカバーしている。
    // ここで守るのは §10 の本体 ——「接地枠がメンバー全部を囲み、かつ中身のクリックを奪わない」。
    const flatGeo = await g11.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const frame = ed.model.groups.find(g => g.id === 'frame_overview_auto');
      const fr = r.rectOf(frame);
      const members = frame.members.map(id => ed.model.nodes.find(n => n.id === id)).filter(Boolean);
      const encloses = members.every(n => n.x >= fr.x && n.x + n.w <= fr.x + fr.w
        && n.y + r.dyOf(n.layer) >= fr.y && n.y + n.h + r.dyOf(n.layer) <= fr.y + fr.h);
      const toClient = (lx, ly) => {
        const s = r.svg.getBoundingClientRect();
        return { x: s.left + r.view.x + lx * r.view.k, y: s.top + r.view.y + ly * r.view.k };
      };
      const m0 = members[0];
      const onNode = toClient(m0.x + m0.w / 2, m0.y + m0.h / 2 + r.dyOf(m0.layer));
      const onFrame = toClient(fr.x + 6, fr.y + 6);                   // 枠だけの角
      return {
        // 枠に入るべきメンバー = 図に出ているスコープの箱（配信先 ~ext/* は枠の外）。
        // 2026-09-20: ここは 9 と直書きしていたので、対象のスコープを 9→11 に
        // 切り直しただけでツールの検査が落ちた。対象側の都合を検査に焼いていた＝守るべき
        // 不変条件は「枠のメンバーがスコープの箱と過不足なく一致する」ことなので、数はデータから取る。
        fr, memberCount: members.length, encloses,
        scopeCount: ed.model.nodes.filter(n => n.id.startsWith('~scope/')).length,
        hitOnNode: r.hitTest(onNode.x, onNode.y),
        hitOnFrame: r.hitTest(onFrame.x, onFrame.y),
        firstMember: m0.id,
      };
    });
    ok('g11: in flat the repository (`sample`) container frame encloses every member box, a click inside still reaches the node (the frame never steals what is on top of it), and a click on the frame edge alone selects the frame',
      flatGeo.encloses && flatGeo.memberCount === flatGeo.scopeCount && flatGeo.scopeCount >= 3
      && flatGeo.hitOnNode?.kind === 'node' && flatGeo.hitOnNode?.id === flatGeo.firstMember
      && flatGeo.hitOnFrame?.kind === 'group' && flatGeo.hitOnFrame?.id === 'frame_overview_auto',
      JSON.stringify({ encloses: flatGeo.encloses, members: flatGeo.memberCount, hitOnNode: flatGeo.hitOnNode, hitOnFrame: flatGeo.hitOnFrame }));

    // (b) iso: 接地面の輪郭（塗りなし・高さなし）として描かれ、ラベルはどのプレート／プレート名にも覆われない
    await g11.locator('.de-iconbar button[data-projection="iso"]').click();
    await g11.waitForTimeout(700);
    await g11.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g11.waitForTimeout(400);
    const isoGeo = await g11.evaluate(() => {
      const path = document.querySelector('[data-renderer="iso"] [data-kind="container"] path');
      const label = document.querySelector('[data-renderer="iso"] [data-kind="container-label"] text');
      const plateEls = [...document.querySelectorAll('[data-renderer="iso"] .de-plate')];
      const plateLabels = [...document.querySelectorAll('[data-renderer="iso"] .de-plate-label')];
      const rectOf = el => { const b = el.getBoundingClientRect(); return { x1: b.left, y1: b.top, x2: b.right, y2: b.bottom }; };
      const fr = path && rectOf(path);
      const hit = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
      const lb = label && rectOf(label);
      const covered = lb ? [...plateEls, ...plateLabels].filter(e => hit(lb, rectOf(e))).length : -1;
      // 論理座標でのフットプリント包含（iso は標高で持ち上がるので、囲いは接地面で判定する）
      const ed = window.diagramEditor;
      const frame = ed.model.groups.find(g => g.id === 'frame_overview_auto');
      const r = ed.renderer;
      const fRect = r.containers().find(c => c.group.id === 'frame_overview_auto');
      const plates = r.plates().map(p => p.rect);
      const enclosesLogical = plates.every(p => p.x >= fRect.rect.x && p.x + p.w <= fRect.rect.x + fRect.rect.w
        && p.y >= fRect.rect.y && p.y + p.h <= fRect.rect.y + fRect.rect.h);
      const groundElev = fRect.elev;
      return {
        hasPath: !!path, fill: path?.getAttribute('fill'), corners: (path?.getAttribute('d') || '').split('L').length,
        labelText: label?.textContent, covered, enclosesLogical, groundElev,
        layerElevs: (window.diagramEditor.model.layers || []).map(l => l.elevation ?? 0),
        spansPlates: fr && plateEls.every(e => { const p = rectOf(e); return p.x1 >= fr.x1 - 1 && p.x2 <= fr.x2 + 1 && p.y2 <= fr.y2 + 1; }),
        memberCount: frame?.members?.length,
        scopeCount: ed.model.nodes.filter(n => n.id.startsWith('~scope/')).length,
      };
    });
    ok('g11: iso draws the container as a stroke-only ground outline (4 corners at the lowest layer elevation, no fill/height) that spans every plate, with the label readable and covered by nothing',
      isoGeo.hasPath && isoGeo.fill === 'none' && isoGeo.corners === 4
      // §23 接地枠は**一番下の段の標高**に置く（0 ではない）。以前は min(..., 0) と書いていて
      // 枠だけが最下段よりさらに下へ離れて浮いていた。
      && isoGeo.groundElev === Math.min(...isoGeo.layerElevs)
      && isoGeo.enclosesLogical && isoGeo.spansPlates && isoGeo.labelText === 'sample' && isoGeo.covered === 0
      && isoGeo.memberCount === isoGeo.scopeCount && isoGeo.scopeCount >= 3,
      JSON.stringify(isoGeo));   // 枠に入るのはスコープの箱だけ（配信先 ~ext/* は枠の外）

    // (c) webgl: 接地面の線ループ + surfaceText（小さく muted）。クリック対象にしない。Fit で枠まで収まる
    await g11.locator('.de-iconbar button[data-projection="webgl"]').click();
    await g11.waitForTimeout(3000);
    await g11.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g11.waitForTimeout(600);
    const glGeo = await g11.evaluate(() => {
      const r = window.diagramEditor.renderer;
      let frame = null, label = null; const plateLabels = [];
      r.root.traverse(o => {
        if (o.userData.kind === 'container-frame') frame = o;
        if (o.userData.kind === 'container-label') label = o;
        if (o.userData.kind === 'plate-label') plateLabels.push(o);
      });
      if (!frame) return { frame: false };
      const pos = frame.geometry.attributes.position;
      const V = r.orbit.target.constructor;   // THREE.Vector3（モジュール内なので既存インスタンスから借りる）
      const ys = [], inView = [];
      for (let i = 0; i < pos.count; i++) {
        const v = new V(pos.getX(i), pos.getY(i), pos.getZ(i));
        ys.push(+v.y.toFixed(6));
        frame.localToWorld(v); v.project(r.camera);
        inView.push(Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1);
      }
      return {
        frame: true, points: pos.count, ys: [...new Set(ys)], loopClosed: pos.count === 5,
        isLine: frame.type === 'Line', pickable: frame.userData.nodeId !== undefined || (label?.userData.nodeId !== undefined),
        labelH: label?.userData.logicalH ?? null, plateLabelH: plateLabels[0]?.userData.logicalH ?? null,
        labelLaidFlat: label ? Math.abs(label.rotation.x + Math.PI / 2) < 1e-6 : false,
        allCornersInView: inView.every(Boolean), plateLabels: plateLabels.length,
        lowestElevY: +(Math.min(...(r.model.layers || []).map(l => l.elevation ?? 0)) * 0.02).toFixed(6),
      };
    });
    ok('g11: webgl draws the container as a closed flat line loop on the ground plane (single y = lowest elevation), labels it with a smaller surfaceText than the plate labels, never makes it pickable, and Fit keeps all 4 frame corners on screen',
      glGeo.frame && glGeo.isLine && glGeo.loopClosed && glGeo.ys.length === 1
      && glGeo.ys[0] === glGeo.lowestElevY   // §23 一番下の段の高さ（0 ではない）
      && glGeo.labelLaidFlat && glGeo.labelH > 0 && glGeo.labelH < glGeo.plateLabelH && glGeo.plateLabels === 3
      && !glGeo.pickable && glGeo.allCornersInView, JSON.stringify(glGeo));



    // (f) 抽出した図の source 説明をインスペクタで表示
    await g11.goto(`${BASE + APP}?src=${SG}`);
    await g11.waitForTimeout(2500);
    const real = await g11.evaluate(() => {
      const ed = window.diagramEditor;
      ed.goToDiagram('dir');
      const total = ed.project.graph.nodes.length;
      const withDesc = ed.project.graph.nodes.filter(n => n.props?.description).length;
      const fromSource = ed.project.graph.nodes.filter(n => n.props?.descriptionSource === 'source').length;
      const target = ed.model.nodes.find(n => {
        const e = ed.project.graph.nodes.find(g => g.id === (n.entityId || n.id));
        return e?.props?.descriptionSource === 'source';
      });
      if (target) ed.select({ kind: 'node', id: target.id });
      const badge = ed.inspector.querySelector('.de-desc-badge');
      const ta = ed.inspector.querySelector('.de-desc-input');
      // §9.4 不変条件: 生成 graph に human/ai は入らない（＝overlay 由来だけがそれを名乗る）
      const overlayIds = new Set(['.', 'tools', 'app', 'notes']);   // sample_repo_overlay.json が説明を書いた箱
      const badSource = ed.project.graph.nodes.filter(n => n.props?.descriptionSource === 'source' && overlayIds.has(n.id)).length;
      const fileFolder = ed.project.graph.nodes.filter(n => !['scope', 'external'].includes(n.type)).length;
      return { total, fileFolder, withDesc, fromSource, badge: badge?.textContent, text: ta?.value, id: target?.id, badSource };
    });
    await g11.close();
    ok('g11: the extracted sample graph carries harvested descriptions on most nodes (at least half of the files/folders with source provenance) and the inspector shows one with the ✓ 抽出 badge; overlay-described nodes never claim "source"',
      real.withDesc >= real.fileFolder / 2 && real.fromSource >= real.fileFolder / 2 && real.badge === '✓ 抽出' && (real.text || '').length > 0
      && real.badSource === 0 && errors.length === beforeErrG11,
      JSON.stringify({ ...real, text: (real.text || '').slice(0, 60) }));
  }

  // ── 28. (G13) 文字サイズ / ペインのリサイズ・折りたたみ / 誤テキスト選択の停止 / 使い方モーダル ──
  // 報告: 「箱の中の文字が小さすぎる」（基準 13px、Fit で実効 6.6px）・「左クリックで文字が青く選択される」・
  // 「他のプロジェクトで使う手順がアプリの中に無い」。ここで守るのは
  // ① 基準 15px と幅見積り（textWidthPx）が **同じ 1 つの数**から出ていること（ずれると … が出る/はみ出す）
  // ② 倍率を変えたらノードの幾何が追従すること ③ 設定が端末に残ること ④ ドラッグで文字を掴まないこと。
  {
    const g13 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g13.on('pageerror', e => errors.push('g13: ' + e.message.slice(0, 160)));
    const beforeErrG13 = errors.length;
    await g13.goto(`${BASE + APP}?src=${SG}`);
    await g13.waitForTimeout(2500);
    // この節は「幅を変えられるか」「畳めるか」を見るもので、**既定がどちらか**は対象外。
    // 左ペインは 2026-09-21 から既定で畳まれているので、開いた状態を作ってから測る。
    await openLeftPane(g13);
    await g13.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await g13.waitForTimeout(600);
    await g13.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g13.waitForTimeout(400);

    // 派生ノードの箱がラベル（省略後）を必ず含むか＝G10 の label-fit チェックを実測 bbox で行う版
    const labelFit = () => g13.evaluate(() => {
      const ed = window.diagramEditor;
      const byId = new Map(ed.model.nodes.map(n => [n.id, n]));
      const out = { checked: 0, overflow: [], font: 0, minBadgeGap: Infinity };
      for (const g of document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]')) {
        const n = byId.get(g.dataset.id); if (!n) continue;
        const ex = g.querySelector('[data-kind="expander"]');
        for (const t of g.querySelectorAll('text.de-node-label')) {
          const b = t.getBBox();
          out.checked++;
          out.font = parseFloat(getComputedStyle(t).fontSize);
          if (b.x < n.x - 0.6 || b.x + b.width > n.x + n.w + 0.6) out.overflow.push(`${n.id} ${b.width.toFixed(1)}/${n.w}`);
          // §7.1 の ▸N バッジ（LR ではラベルと同じ行）へ潜り込まないこと＝expanderReserve が効いているか
          if (ex) out.minBadgeGap = Math.min(out.minBadgeGap, ex.getBBox().x - (b.x + b.width));
        }
      }
      if (!Number.isFinite(out.minBadgeGap)) out.minBadgeGap = null;
      else out.minBadgeGap = +out.minBadgeGap.toFixed(1);
      return out;
    });

    // (a) 基準サイズ: .de-node-label の実測 font-size が 15px 以上（旧 13px から引き上げ）
    const base = await labelFit();

    // (b) View ▸ 文字サイズ ▸ 特大（1.45）: 字が大きくなり、箱の幅も追従してラベルがはみ出さない
    const widthsBefore = await g13.evaluate(() => Object.fromEntries(window.diagramEditor.model.nodes.map(n => [n.id, n.w])));
    await g13.locator('.de-menu[data-menu="View"] .de-menu-label').click();
    await g13.locator('.de-menu[data-menu="View"] .de-menu-item', { hasText: '特大' }).click();
    await g13.waitForTimeout(900);
    await g13.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g13.waitForTimeout(400);
    const big = await labelFit();
    const widthsAfter = await g13.evaluate(() => Object.fromEntries(window.diagramEditor.model.nodes.map(n => [n.id, n.w])));
    const widened = Object.keys(widthsAfter).filter(k => widthsAfter[k] > (widthsBefore[k] ?? 0)).length;

    // (c) 設定はリロードをまたいで残る（localStorage de-textscale）→ 標準へ戻す
    await g13.reload();
    await g13.waitForTimeout(2200);
    const afterReload = await g13.evaluate(() => {
      const t = document.querySelector('[data-renderer="flat"] .de-node-label, .de-node-label');
      return { stored: localStorage.getItem('de-textscale'), scale: window.diagramEditor.textScale,
        font: t ? parseFloat(getComputedStyle(t).fontSize) : null };
    });
    ok('g13: node labels are >= 15px at scale 1, View ▸ 文字サイズ scales the computed font-size, the derived boxes widen with it so every (ellipsised) label still sits inside its node and never slides under the ▸N badge, and the choice survives a reload',
      base.font >= 15 && base.checked > 5 && base.overflow.length === 0
      && big.font > base.font * 1.4 && big.overflow.length === 0 && widened > 0
      && base.minBadgeGap > 0 && big.minBadgeGap > 0
      && afterReload.stored === '1.45' && afterReload.scale === 1.45
      // §102 リロード後に最初に出る図が要約図（重要度で字をそろえる＝普通の段は 20px）のこともある。どちらでも 1.45 倍
      && [base.font, 20].some(f => Math.abs(afterReload.font - f * 1.45) < 0.6),
      JSON.stringify({ base: { font: base.font, checked: base.checked, overflow: base.overflow.slice(0, 3), minBadgeGap: base.minBadgeGap },
        big: { font: big.font, overflow: big.overflow.slice(0, 3), minBadgeGap: big.minBadgeGap }, widened, afterReload }));

    await g13.locator('.de-menu[data-menu="View"] .de-menu-label').click();
    await g13.locator('.de-menu[data-menu="View"] .de-menu-item', { hasText: '標準' }).click();
    await g13.waitForTimeout(900);

    // (d) 左右ペインの幅: 掴み手のドラッグで変わり、リロードをまたいで残る（min 180 / max 46vw でクランプ）
    const dragSplit = async (side, dx) => {
      const box = await g13.locator(`.de-hsplit[data-side="${side}"]`).boundingBox();
      const y = box.y + box.height * 0.15;                  // 中央はシェブロン（クリック領域）なので避ける
      await g13.mouse.move(box.x + box.width / 2, y);
      await g13.mouse.down();
      await g13.mouse.move(box.x + box.width / 2 + dx, y, { steps: 8 });
      await g13.mouse.up();
      await g13.waitForTimeout(300);
    };
    const paneW = () => g13.evaluate(() => ({
      left: Math.round(document.querySelector('.de-sidebar').getBoundingClientRect().width),
      right: Math.round(document.querySelector('.de-jsonpanel').getBoundingClientRect().width),
    }));
    const w0 = await paneW();
    await dragSplit('left', 90);
    await dragSplit('right', -70);
    const w1 = await paneW();
    await g13.reload();
    await g13.waitForTimeout(2200);
    const w2 = await paneW();
    const stored = await g13.evaluate(() => ({ l: localStorage.getItem('de-leftw'), r: localStorage.getItem('de-rightw') }));
    ok('g13: the left and right panes resize by dragging the vertical handle on their inner edge (clamped to 180px..46vw) and the widths persist across a reload',
      w1.left > w0.left + 60 && w1.right > w0.right + 40
      && Math.abs(w2.left - w1.left) <= 2 && Math.abs(w2.right - w1.right) <= 2
      && Number(stored.l) === w1.left && Number(stored.r) === w1.right,
      JSON.stringify({ w0, w1, w2, stored }));

    // (e) 折りたたみ: シェブロンで左をレール（~14px）へ、View ▸ ペイン で右を畳む。どちらもキャンバスは生きたまま
    const nodesBefore = await g13.evaluate(() => window.diagramEditor.model.nodes.length);
    await g13.locator('[data-role="pane-toggle-left"]').click();
    await g13.waitForTimeout(400);
    const leftRail = await g13.evaluate(() => ({
      w: Math.round(document.querySelector('.de-sidebar').getBoundingClientRect().width),
      railed: document.querySelector('.de-sidebar').classList.contains('de-railed'),
      canvas: document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]').length,
      reexpand: !!document.querySelector('[data-role="pane-toggle-left"]'),
    }));
    await g13.locator('[data-role="pane-toggle-left"]').click();   // 戻す
    await g13.waitForTimeout(300);
    await g13.locator('.de-menu[data-menu="View"] .de-menu-label').click();
    await g13.locator('.de-menu[data-menu="View"] .de-menu-item', { hasText: '右ペイン' }).click();
    await g13.waitForTimeout(400);
    const rightRail = await g13.evaluate(() => ({
      w: Math.round(document.querySelector('.de-jsonpanel').getBoundingClientRect().width),
      leftBack: Math.round(document.querySelector('.de-sidebar').getBoundingClientRect().width),
      canvas: document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]').length,
      nodes: window.diagramEditor.model.nodes.length,
      stored: JSON.parse(localStorage.getItem('de-rails') || '{}'),
    }));
    // View メニューのチェックマーク（開いている側に ✓）
    await g13.locator('.de-menu[data-menu="View"] .de-menu-label').click();
    const checks = await g13.evaluate(() => [...document.querySelectorAll('.de-menu[data-menu="View"] .de-menu-item')]
      .filter(m => m.textContent.includes('ペイン')).map(m => m.textContent.trim()));
    await g13.keyboard.press('Escape');
    await g13.evaluate(() => window.diagramEditor.closeMenus());
    await g13.locator('.de-menu[data-menu="View"] .de-menu-label').click();
    await g13.locator('.de-menu[data-menu="View"] .de-menu-item', { hasText: '右ペイン' }).click();
    await g13.waitForTimeout(300);
    ok('g13: the chevron collapses a pane to a ~14px rail (re-expand affordance stays clickable) and View ▸ 左ペイン / 右ペイン does the same with a check mark — the canvas keeps rendering the same nodes throughout',
      leftRail.railed && leftRail.w <= 16 && leftRail.canvas === rightRail.canvas && leftRail.reexpand
      && rightRail.w <= 16 && rightRail.leftBack > 100 && rightRail.nodes === nodesBefore
      && rightRail.stored.right === true && checks.length === 2
      && checks.some(c => c.startsWith('✓') && c.includes('左')) && checks.some(c => !c.startsWith('✓') && c.includes('右')),
      JSON.stringify({ leftRail, rightRail, checks, nodesBefore }));

    // (f) キャンバスのクリックドラッグでテキストが選択されない。JSON パネルの textarea は今まで通り選べる
    await g13.evaluate(() => window.getSelection().removeAllRanges());
    const vp = await g13.locator('.de-viewport').boundingBox();
    await g13.mouse.move(vp.x + 60, vp.y + 60);
    await g13.mouse.down();
    await g13.mouse.move(vp.x + vp.width - 80, vp.y + vp.height - 80, { steps: 12 });
    await g13.mouse.up();
    await g13.waitForTimeout(200);
    const canvasSel = await g13.evaluate(() => window.getSelection().toString());
    // ヘッダ（メニューバー）を横断するドラッグでも文字を掴まない
    await g13.mouse.move(20, 10); await g13.mouse.down();
    await g13.mouse.move(700, 44, { steps: 10 }); await g13.mouse.up();
    const chromeSel = await g13.evaluate(() => window.getSelection().toString());
    await g13.evaluate(() => window.diagramEditor.closeMenus());
    await g13.locator('.de-jsonpanel .de-tab[data-tab="json"]').click();
    await g13.waitForTimeout(400);
    const ta = await g13.locator('.de-jsonpanel .de-tabpane[data-tab="json"] textarea').boundingBox();
    await g13.mouse.move(ta.x + 12, ta.y + 12);
    await g13.mouse.down();
    await g13.mouse.move(ta.x + ta.width - 20, ta.y + 70, { steps: 10 });
    await g13.mouse.up();
    await g13.waitForTimeout(200);
    const taSel = await g13.evaluate(() => {
      const t = document.querySelector('.de-jsonpanel .de-tabpane[data-tab="json"] textarea');
      return { len: t.selectionEnd - t.selectionStart, text: t.value.slice(t.selectionStart, t.selectionEnd).slice(0, 20) };
    });
    ok('g13: click-dragging on the canvas (and across the menu bar) selects no text at all, while a drag inside the JSON textarea still selects normally',
      canvasSel === '' && chromeSel === '' && taSel.len > 5,
      JSON.stringify({ canvasSel, chromeSel, taSel }));
    await g13.close();
  }

  // ── 29. (G14-A) 実データ: §12.5 バイナリ／大きいテキスト・?root= だけで全ファイルが開ける ──
    // (g2) §12.5 バイナリは取りに行かない／大きいテキストは先頭だけ取る（実データ）
    // 2026-09-20 実測: 6.3 MiB の .lz4 を開くと 6.6 MB を全部落として UTF-8 で復号し、
    // 200 KB 分の文字化けを <pre> に出していた。グラフには props.ext も props.size も
    // 入っているのに、どちらも見ていなかった。見本には表示上限を超えるテキスト（data/request_log.txt）とバイナリ（data/archive.zip）を 1 件ずつ置いた。
    {
      const big = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      big.on('pageerror', e => errors.push('g14b: ' + e.message.slice(0, 160)));
      const wire = [];
      big.on('response', async (res) => {
        if (!/archive\.zip|request_log\.txt/.test(res.url())) return;
        let n = null; try { n = (await res.body()).length; } catch { /* 取れなくてよい */ }
        wire.push({ name: res.url().split('/').pop(), status: res.status(), bytes: n });
      });
      await big.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
      await big.waitForTimeout(2600);
      const r = await big.evaluate(async () => {
        const ed = window.diagramEditor;
        const out = {};
        const openIt = async (ID) => {
          const g = ed.project.graph.nodes.find(x => x.id === ID);
          if (!g) return null;
          ed.goToDiagram('view~' + g.parent);
          await new Promise(res => setTimeout(res, 600));
          ed.codeView = false;
          ed.selection = { kind: 'node', id: ID };
          ed.openSelectedNode();
          await new Promise(res => setTimeout(res, 1400));
          // §68 テキストは右ペインのコード表示、バイナリ等はモーダル
          const el = document.querySelector('.de-modal-overlay[data-role="open"] .de-open-body') || document.querySelector('.de-inspector[data-code-view] .de-open-body');
          const v = {
            state: el?.dataset.state, kind: el?.dataset.kind,
            chars: el?.querySelector('pre')?.textContent.length ?? 0,
            notes: [...(el?.querySelectorAll('.de-open-note') || [])].map(x => x.textContent).join(' | '),
            size: g.props?.size,
          };
          document.querySelector('.de-modal-overlay[data-role="open"]')?.remove();
          if (ed.codeView) { ed.codeView = false; ed.renderInspector(); }
          await new Promise(res => setTimeout(res, 150));
          return v;
        };
        out.bin = await openIt('data/archive.zip');
        out.bigText = await openIt('data/request_log.txt');
        return out;
      });
      await big.close();

      ok('g14b: §12.5 a binary file is NOT fetched at all — it says what it is and offers a download, instead of decoding megabytes into mojibake',
        r.bin?.kind === 'binary' && r.bin?.state === 'binary'
        && !wire.some(w => w.name.endsWith('.zip'))
        && /バイナリ/.test(r.bin?.notes || '') && /(KiB|MiB)/.test(r.bin?.notes || ''),   // 見本は 3 KiB（大きさを言うことを見る）
        JSON.stringify({ bin: r.bin, wire }));

      const got = wire.find(w => w.name === 'request_log.txt');
      // §35 独立検証（2026-09-21）で発見: 旧実装は res.status===206 だけで「切れた」と判定していた。
      // Range に応えるサーバ（本番含む）は要求範囲が全体を覆っていても 206 を返すため、
      // 小さいファイルでも「先頭 200KB のみ表示」という嘘の注記が出ていた（実測: 18KB の CLAUDE.md）。
      // 判定は Content-Range の総バイト数 vs 受信バイト数（editor.js 参照）——ここでは実際に
      // 「全体…のうち先頭…のみ表示」という、総量と受信量の**両方の実数**を含む文言が出ることを見る
      // （固定文言 "先頭 204800 バイトのみ表示" ではなく、Content-Range の値に応じて変わることの確認）。
      ok('g14b: §12.5 a text file larger than the display cap is fetched with a Range request — only the bytes that will be shown come down, and the note names both the total size and how much was fetched (from Content-Range, not just the 206 status)',
        got?.status === 206 && r.bigText?.state === 'text'
        && /全体 .*のうち/.test(r.bigText?.notes || '') && /先頭 .*のみ表示/.test(r.bigText?.notes || '')
        && (r.bigText?.size || 0) > 200 * 1024,
        JSON.stringify({ wire: got, notes: r.bigText?.notes, size: r.bigText?.size }));
    }

  {
    // (i) 抽出した図（sourceRoot を持たない）でも ?root= だけで全ファイルが開ける
    const g14r = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g14r.on('pageerror', e => errors.push('g14a-real: ' + e.message.slice(0, 160)));
    await g14r.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g14r.waitForTimeout(2500);
    const real = await g14r.evaluate(base => {
      const ed = window.diagramEditor;
      ed.goToDiagram('dir');
      // 「開く」と「中を見る」は同じ行に並ぶ（どちらも .de-open-btn）ので data-role で必ず区別する。
      // 区別しないと、フォルダで先頭に来る「中を見る」を「開く」だと読み違える（実際にそうなった）。
      const probe = id => {
        ed.select({ kind: 'node', id });
        const b = document.querySelector('.de-open-btn[data-role="open"]');
        const d = document.querySelector('.de-open-btn[data-role="drill"]');
        return { id, url: b?.dataset.openUrl || '', kind: b?.dataset.openKind || '', disabled: !!b?.disabled, drill: !!d };
      };
      const pick = (fn, n) => ed.model.nodes.filter(fn).slice(0, n).map(x => probe(x.id));
      const files = pick(n => n.props?.path && n.props?.ext, 3);          // 実体のあるファイル
      const folders = pick(n => n.props?.path && n.icon === 'folder', 3); // ディレクトリ
      // 抽出器のリポジトリ root は path:"" （＝ファイルではない）。外部ノード（~ext/…）はまだ href を
      // 持たない。どちらも「開けない」が正しい＝無効なボタンを出すが押させない。
      const rootNode = ed.model.nodes.find(n => n.id === '.');
      return { files, expected: files.map(o => `${base}/${o.id}`), folders, root: rootNode ? probe('.') : null };
    }, BASE + SAMPLE_REPO_URL);
    await g14r.close();
    ok('g14a: on the extracted sample graph (which carries no sourceRoot) ?root=<sample_repo> alone makes every extracted FILE node openable at its repo path, while folders offer 中を見る instead of a link that would always 404, and the repo root (props.path:"") stays disabled',
      real.files.length === 3 && real.files.every((o, i) => !o.disabled && o.url === real.expected[i] && !o.drill)
      && real.folders.length === 3 && real.folders.every(o => o.disabled && o.url === '' && o.drill)
      && (!real.root || (real.root.disabled === true)),
      JSON.stringify({ files: real.files.slice(0, 2), folders: real.folders.slice(0, 2), root: real.root }));
  }

  // ── 30. (G15) 実データ: §13.1 __visibility は派生フィールド ──
  {
    // 抽出した図は private を宣言し、公開オリジンを持ち、__visibility は保存に出ない
    const rawLG = readFileSync(join(REPO, SG), 'utf8');
    const pLG = Model.normalizeProject(JSON.parse(rawLG));
    const jLG1 = Model.projectToJSON(pLG);
    const jLG2 = Model.projectToJSON(Model.normalizeProject(JSON.parse(jLG1)));
    const derivedVis = pLG.diagrams.flatMap(d => d.nodes).filter(n => n.__visibility).length;
    const graphPublic = pLG.graph.nodes.filter(n => n.props?.visibility === 'public').length;
    ok('g15: §13.1 __visibility is a derived field — the extracted sample graph carries it on every diagram node in memory, declares private + publicOrigins, yet the saved JSON has no "__visibility" at all and stays byte-stable across a double round trip',
      derivedVis > 0 && graphPublic > 0 && pLG.project.visibility === 'private'
      && Array.isArray(pLG.project.publicOrigins) && pLG.project.publicOrigins.length > 0
      && !jLG1.includes('"__visibility"') && !/"__[A-Za-z0-9_]*"\s*:/.test(jLG1) && jLG1 === jLG2,
      JSON.stringify({ derivedVis, graphPublic, byteStable: jLG1 === jLG2 }));
  }

  // (B) ブラウザ: ロックモード（既定 ON）— 止まるもの／止まらないもの
  {
    const g15 = await browser.newPage({ viewport: { width: 1400, height: 900 } });   // 新しい context = localStorage 未設定
    g15.on('pageerror', e => errors.push('g15: ' + e.message.slice(0, 160)));
    const beforeErrG15 = errors.length;
    await g15.goto(`${BASE + APP}?src=${SG}`);
    await g15.waitForTimeout(2600);

    const boot = await g15.evaluate(() => {
      const ed = window.diagramEditor;
      const b = document.querySelector('.de-iconbar [data-role="toggle-lock"]');
      return {
        locked: ed.locked, stored: localStorage.getItem('de-locked'), canEdit: ed.canEditGeometry,
        btn: b && { text: b.textContent, hasSvg: !!b.querySelector('svg'), pressed: b.getAttribute('aria-pressed'), title: b.title },
      };
    });
    ok('g15: a first-time visitor (nothing in localStorage) starts LOCKED — canEditGeometry is false and the lock button (a line icon, not an emoji) reads as pressed',
      boot.locked === true && boot.stored === null && boot.canEdit === false
      && boot.btn?.text === '' && boot.btn?.hasSvg === true && boot.btn?.pressed === 'true' && /L/.test(boot.btn?.title || ''),
      JSON.stringify(boot));

    await g15.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await g15.waitForTimeout(800);
    await g15.locator('.de-iconbar button[data-projection="flat"]').first().click();
    await g15.waitForTimeout(300);
    await g15.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g15.waitForTimeout(400);

    // キャンバス内に確実に入っているノードの「左寄り中央」（↗ バッジ・▸N バッジを避ける）
    const pickNodePoint = () => g15.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const box = r.svg.getBoundingClientRect(), v = r.view;
      for (const n of ed.model.nodes) {
        const dy = r.dyOf ? r.dyOf(n.layer) : 0;
        const x = box.left + v.x + (n.x + n.w * 0.3) * v.k;
        const y = box.top + v.y + (n.y + dy + n.h * 0.5) * v.k;
        if (x < box.left + 30 || x > box.right - 30 || y < box.top + 30 || y > box.bottom - 30) continue;
        if (r.hitTest(x, y)?.kind !== 'node') continue;
        return { id: n.id, x, y, nx: n.x, ny: n.y };
      }
      return null;
    });
    const drag = await pickNodePoint();
    const jsonBeforeDrag = await g15.evaluate(() => window.diagramEditor.projectJSON());
    await g15.mouse.move(drag.x, drag.y);
    await g15.mouse.down();
    for (let i = 1; i <= 8; i++) { await g15.mouse.move(drag.x + i * 12, drag.y + i * 9); await g15.waitForTimeout(16); }
    await g15.mouse.up();
    await g15.waitForTimeout(350);
    const dragged = await g15.evaluate(id => {
      const ed = window.diagramEditor;
      const n = ed.model.nodes.find(x => x.id === id);
      return {
        x: n.x, y: n.y, sel: ed.selection && `${ed.selection.kind}:${ed.selection.id}`,
        inspector: [...document.querySelectorAll('.de-inspsec-head')].map(h => h.textContent.replace(/[▾▸]/g, '').trim()),
        // §24 読み取りモードで出るべきもの: 要約（種類/階層/…）。出てはいけないもの: 編集欄（基本）
        summary: [...document.querySelectorAll('.de-inspsum-k')].map(e => e.textContent.trim()),
        json: ed.projectJSON(),
      };
    }, drag.id);
    // 2026-09-20: この検査はもともと「ロック中でも『基本』が出る」ことを確かめていた。§24 で
    // 右ペインの既定を読み取りにしたので、確かめるべきことは逆になる —— 選択は生きていて
    // **要約は読める**が、**編集欄は出ない**。
    ok('g15: with the lock ON a real mouse drag across a node leaves its coordinates untouched and writes nothing to the saved JSON — the node is still selected and the inspector opens for READING (§24: summary yes, edit fields no)',
      dragged.x === drag.nx && dragged.y === drag.ny && dragged.sel === `node:${drag.id}`
      && dragged.summary.includes('種類') && !dragged.inspector.some(t => t.includes('基本'))
      && dragged.json === jsonBeforeDrag,
      JSON.stringify({ id: drag.id, before: [drag.nx, drag.ny], after: [dragged.x, dragged.y], sel: dragged.sel, secs: dragged.inspector, summary: dragged.summary, jsonSame: dragged.json === jsonBeforeDrag }));

    // ▸ 展開（ロック中でも効く）。クリック点は必ず hitTest が expander を返す位置を選ぶ
    const expander = await g15.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const box = r.svg.getBoundingClientRect();
      for (const g of document.querySelectorAll('[data-renderer="flat"] [data-kind="expander"]')) {
        const b = g.getBoundingClientRect();
        const x = b.left + b.width / 2, y = b.top + b.height / 2;
        if (x < box.left + 20 || x > box.right - 20 || y < box.top + 20 || y > box.bottom - 20) continue;
        if (r.hitTest(x, y)?.kind !== 'expander') continue;
        return { id: g.dataset.id, x, y, nodes: ed.model.nodes.length };
      }
      return null;
    });
    await g15.mouse.click(expander.x, expander.y);
    await g15.waitForTimeout(700);
    const expanded = await g15.evaluate(() => ({
      nodes: window.diagramEditor.model.nodes.length,
      expanded: (window.diagramEditor.model.select?.expanded || []).slice(),
    }));
    // パン（ロック中でも効く）
    const viewBefore = await g15.evaluate(() => ({ ...window.diagramEditor.renderer.view }));
    const blank = await g15.evaluate(() => {
      const b = window.diagramEditor.renderer.svg.getBoundingClientRect();
      return { x: b.left + 30, y: b.bottom - 30 };
    });
    await g15.mouse.move(blank.x, blank.y);
    await g15.mouse.down();
    await g15.mouse.move(blank.x + 70, blank.y - 50, { steps: 5 });
    await g15.mouse.up();
    await g15.waitForTimeout(250);
    const viewAfter = await g15.evaluate(() => ({ ...window.diagramEditor.renderer.view }));
    // ↗ ドリルダウン（ロック中でも効く）
    await g15.evaluate(() => window.diagramEditor.goToDiagram('nested'));
    await g15.waitForTimeout(1200);
    const badge = await g15.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      for (const n of ed.model.nodes) {
        const b = r.linkBadgePoint?.(n); if (!b) continue;
        const box = r.svg.getBoundingClientRect(), v = r.view, dy = r.dyOf ? r.dyOf(n.layer) : 0;
        const x = box.left + v.x + b.x * v.k, y = box.top + v.y + (b.y + dy) * v.k;
        if (x < box.left + 10 || x > box.right - 10 || y < box.top + 10 || y > box.bottom - 10) continue;
        if (r.hitTest(x, y)?.kind !== 'link') continue;
        return { id: n.id, x, y, current: ed.currentId };
      }
      return null;
    });
    await g15.mouse.click(badge.x, badge.y);
    await g15.waitForTimeout(900);
    const drilled = await g15.evaluate(() => ({ cur: window.diagramEditor.currentId, locked: window.diagramEditor.locked }));
    ok('g15: the lock never blocks reading — panning still moves the view, the ▸ toggle still expands children, and a click on the ↗ badge still drills into a virtual view (all while locked)',
      expanded.nodes > expander.nodes && expanded.expanded.includes(expander.id)
      && (viewAfter.x !== viewBefore.x || viewAfter.y !== viewBefore.y)
      && drilled.cur !== badge.current && String(drilled.cur).startsWith('view~') && drilled.locked === true,
      JSON.stringify({ expander: expander.id, nodes: [expander.nodes, expanded.nodes], panned: [viewBefore.x, viewAfter.x], drill: `${badge.current} -> ${drilled.cur}` }));

    // L キー / 🔒 ボタン / 端末への保存 / リロード後も維持。最後に「解除すれば動く」対比まで見る
    await g15.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await g15.waitForTimeout(700);
    await g15.keyboard.press('l');
    await g15.waitForTimeout(250);
    const afterKey = await g15.evaluate(() => ({
      locked: window.diagramEditor.locked, stored: localStorage.getItem('de-locked'),
      btn: document.querySelector('[data-role="toggle-lock"]').textContent,
      btnHasSvg: !!document.querySelector('[data-role="toggle-lock"] svg'),
      status: document.querySelector('.de-status')?.textContent || '',
    }));
    await g15.locator('[data-role="toggle-lock"]').click();
    await g15.waitForTimeout(250);
    const afterBtn = await g15.evaluate(() => ({ locked: window.diagramEditor.locked, stored: localStorage.getItem('de-locked') }));
    await g15.evaluate(() => window.diagramEditor.setLocked(false));
    await g15.reload();
    await g15.waitForTimeout(2600);
    await g15.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await g15.waitForTimeout(800);
    await g15.locator('.de-iconbar button[data-projection="flat"]').first().click();
    await g15.waitForTimeout(300);
    await g15.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g15.waitForTimeout(400);
    const reloaded = await g15.evaluate(() => ({ locked: window.diagramEditor.locked, canEdit: window.diagramEditor.canEditGeometry }));
    const drag2 = await pickNodePoint();
    await g15.mouse.move(drag2.x, drag2.y);
    await g15.mouse.down();
    for (let i = 1; i <= 6; i++) { await g15.mouse.move(drag2.x + i * 14, drag2.y + i * 8); await g15.waitForTimeout(16); }
    await g15.mouse.up();
    await g15.waitForTimeout(350);
    const moved = await g15.evaluate(id => {
      const n = window.diagramEditor.model.nodes.find(x => x.id === id);
      return { x: n.x, y: n.y, saved: JSON.parse(window.diagramEditor.projectJSON()) };
    }, drag2.id);
    const savedNode = (moved.saved.diagrams.find(d => (d.meta?.id || d.id) === 'dir')?.nodes || []).find(n => n.id === drag2.id);
    ok('g15: L and the lock button both toggle the lock and persist the choice (de-locked "0"/"1") — after a reload the editor comes back unlocked and the very same drag now moves the node and reaches the saved JSON',
      afterKey.locked === false && afterKey.stored === '0' && afterKey.btn === '' && afterKey.btnHasSvg === true && afterKey.status.includes('解除')
      && afterBtn.locked === true && afterBtn.stored === '1'
      && reloaded.locked === false && reloaded.canEdit === true
      && (moved.x !== drag2.nx || moved.y !== drag2.ny) && !!savedNode,
      JSON.stringify({ afterKey, afterBtn, reloaded, from: [drag2.nx, drag2.ny], to: [moved.x, moved.y], persisted: !!savedNode }));
    await g15.close();
  }

  // (E) 派生ノード（箱ごと伸びる側）と ▸N バッジの倍率追従 + 実データのサブラベル
  {
    const g15c = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g15c.on('pageerror', e => errors.push('g15c: ' + e.message.slice(0, 160)));
    await g15c.goto(`${BASE + APP}?src=${SG}`);
    await g15c.waitForTimeout(2600);
    await g15c.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await g15c.waitForTimeout(800);
    await g15c.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g15c.waitForTimeout(400);
    const scan = () => g15c.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const byId = new Map(ed.model.nodes.map(n => [n.id, n]));
      const out = { over: [], font: 0, expW: null, expRatioOk: true, minGap: Infinity, expInside: true, checked: 0, badgeClash: [] };
      const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
        * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
      for (const g of document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]')) {
        const n = byId.get(g.dataset.id); if (!n) continue;
        const h = n.collapsed ? 28 : n.h;
        const exG = g.querySelector('[data-kind="expander"]');
        const exRect = exG?.querySelector('rect');
        // §13.3 の 🔒/🌐 は 2026-09-26 に撤去した。ここでは「字を大きくしても復活しない」ことだけを見る
        // （以前はこの位置で ▸N・↗・来歴バッジとの重なりを測っていた。バッジが無くなったので
        //   重なりの検査ごと不要になり、代わりに 0 件であることの検査にした）
        if (g.querySelector('.de-vis-private, .de-vis-public')) out.badgeClash.push({ id: n.id, why: 'vis-badge-returned' });
        if (exRect) {
          const rr = r.expanderRect(n);
          const bb = exRect.getBBox();
          out.expW = +bb.width.toFixed(2);
          // 描画とヒット判定は 1 本の expanderRect（G6 則）
          if (!rr || Math.abs(rr.w - bb.width) > 0.2 || Math.abs(rr.x - bb.x) > 0.2) out.expRatioOk = false;
          if (bb.x < n.x - 0.5 || bb.x + bb.width > n.x + n.w + 0.5) out.expInside = false;
        }
        for (const t of g.querySelectorAll('text.de-node-label, text.de-node-sublabel')) {
          const b = t.getBBox();
          out.checked++;
          out.font = +parseFloat(getComputedStyle(t).fontSize).toFixed(2);
          const over = Math.max(n.x - b.x, (b.x + b.width) - (n.x + n.w), n.y - b.y, (b.y + b.height) - (n.y + h));
          if (over > 0.6) out.over.push({ id: n.id, cls: t.getAttribute('class'), over: +over.toFixed(1) });
          if (exRect) out.minGap = Math.min(out.minGap, exRect.getBBox().x - (b.x + b.width));
        }
      }
      if (!Number.isFinite(out.minGap)) out.minGap = null; else out.minGap = +out.minGap.toFixed(1);
      return out;
    });
    const setScaleC = async label => {
      await g15c.locator('.de-menu[data-menu="View"] .de-menu-label').click();
      await g15c.locator('.de-menu[data-menu="View"] .de-menu-item', { hasText: label }).click();
      await g15c.waitForTimeout(900);
      await g15c.locator('.de-iconbar button:has-text("Fit")').first().click();
      await g15c.waitForTimeout(400);
    };
    const normal = await scan();
    await setScaleC('特大');
    const big = await scan();
    ok('g15: at 特大 the derived boxes grow with the font — no label or sublabel leaves its box, the ▸N badge box scales by exactly the same 1.45 (expanderRect == the drawn rect, still inside the node), the label never slides under it, and the 🔒/🌐 badge stays inside the box without colliding with ▸N / ↗ / the provenance dot',
      normal.over.length === 0 && big.over.length === 0 && normal.checked > 5
      && normal.expW && big.expW && Math.abs(big.expW / normal.expW - 1.45) < 0.03
      && normal.expRatioOk && big.expRatioOk && normal.expInside && big.expInside
      && normal.minGap > 0 && big.minGap > 0
      && normal.badgeClash.length === 0 && big.badgeClash.length === 0,
      JSON.stringify({ normal, big: { over: big.over.slice(0, 3), font: big.font, expW: big.expW, minGap: big.minGap, badgeClash: big.badgeClash.slice(0, 3) } }));

    // §13: 実データ（private リポジトリ）でも箱にバッジは 1 つも出ない。
    // ⚠ 以前はここで「15/15 が 🔒・🌐 は 0」を確かめていた。その数字がまさに撤去の理由で、
    //   全箱に同じ錠が付くだけの表示になっていた（情報量がほぼ 0 のまま隅を占める）。
    const realBadges = await g15c.evaluate(() => ({
      nodes: document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]').length,
      vis: document.querySelectorAll('[data-renderer="flat"] .de-vis-private, [data-renderer="flat"] .de-vis-public').length,
      exposure: !!document.querySelector('.de-exposure'),
    }));
    ok('g15: on the extracted (private) sample graph no node carries a visibility badge (every box used to carry the same faint 🔒 — that sameness was the reason to drop it) and no exposure banner appears when it is served from a host the graph does not declare public',
      realBadges.vis === 0 && realBadges.nodes > 5 && !realBadges.exposure,
      JSON.stringify(realBadges));
    await setScaleC('標準');

    // 実データのサブラベル（親パス）は箱幅に合わせて詰められていないと隣の箱に被る
    await g15c.evaluate(() => window.diagramEditor.goToDiagram('imports'));
    await g15c.waitForTimeout(1500);
    await g15c.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g15c.waitForTimeout(500);
    const subs = await g15c.evaluate(() => {
      const ed = window.diagramEditor;
      const byId = new Map(ed.model.nodes.map(n => [n.id, n]));
      const out = [];
      for (const g of document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]')) {
        const n = byId.get(g.dataset.id); if (!n) continue;
        for (const t of g.querySelectorAll('text.de-node-sublabel')) {
          const b = t.getBBox();
          const over = Math.max(n.x - b.x, (b.x + b.width) - (n.x + n.w));
          if (over > 0.6) out.push({ id: n.id, over: +over.toFixed(1), w: n.w });
        }
      }
      return out;
    });
    ok('g15: sublabels (the parent path under the label) are clamped to the box like labels are — on the real Imports view no sublabel spills out of its node at 標準',
      subs.length === 0, JSON.stringify({ count: subs.length, worst: subs.sort((a, b) => b.over - a.over).slice(0, 3) }));
    await g15c.close();
  }

  // ─── §40 ホバーで説明を読む（右ペインを開かせない） ───────────────────────
  // ユーザーの目的は「図を見て構造と機能を理解する」こと。それには 1 箱ごとにクリック →
  // 右ペイン（画面が狭くなる）という往復が邪魔なので、ポインタを置けば説明が出るようにした。
  // ここで守りたいのは 4 点: ①説明が出る ②クリックが要らない（選択が変わらない）
  // ③何も足せない箱では出ない ④画面の外へ出ない。
  {
    const g40 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g40.on('pageerror', e => errors.push('g40: ' + e.message.slice(0, 160)));
    await g40.goto(`${BASE + APP}?src=${SG}`);
    await g40.waitForTimeout(2600);
    await g40.evaluate(() => window.diagramEditor.goToDiagram('overview_auto'));
    await g40.waitForTimeout(1200);
    // 要約図の既定投影は 2.5D なので、まず 2D に揃える（あとで 2.5D へ切り替えて両方を見る）
    await g40.locator('.de-iconbar button[data-projection="flat"]').click();
    await g40.waitForTimeout(600);
    await g40.locator('.de-iconbar button:has-text("Fit")').first().click();
    await g40.waitForTimeout(500);

    // 説明を持つノードの中心の client 座標を選ぶ。
    // ⚠ 座標は **DOM の getBoundingClientRect から取る**。論理座標 → 画面の式を検査側で書くと
    //   投影ごとに別式になり（2.5D は等角変換なので `x*k+view.x` では当たらない——実測で
    //   y が viewport の 64px 下に出て hitTest が null になった）、検査が投影の実装を二重に
    //   持つことになる。DOM の矩形なら flat / iso のどちらでも同じ手順で取れる。
    const pointOf = (want) => g40.evaluate((w) => {
      const ed = window.diagramEditor, r = ed.renderer;
      const vr = document.querySelector('.de-viewport').getBoundingClientRect();
      const descOf = (n) => {
        const ent = n.entityId ? (ed.project.graph?.nodes || []).find(g => g.id === n.entityId) : null;
        return (ent?.props?.description || n.props?.description || '').trim();
      };
      const byId = new Map(ed.model.nodes.map(n => [n.id, n]));
      for (const g of document.querySelectorAll('[data-kind="node"]')) {
        const n = byId.get(g.dataset.id); if (!n) continue;
        const d = descOf(n);
        if (w === 'desc' && !d) continue;
        const b = g.getBoundingClientRect();
        const x = b.left + b.width / 2, y = b.top + b.height / 2;
        if (x < vr.left + 10 || x > vr.right - 10 || y < vr.top + 10 || y > vr.bottom - 10) continue;
        if (r.hitTest(x, y)?.id !== n.id) continue;
        return { id: n.id, x, y, desc: d, label: n.label || '' };
      }
      return null;
    }, want);

    const readTip = () => g40.evaluate(() => {
      const t = document.querySelector('.de-tip');
      if (!t || t.hidden) return { shown: false };
      const vr = document.querySelector('.de-viewport').getBoundingClientRect();
      const tr = t.getBoundingClientRect();
      return {
        shown: true, for: t.dataset.for || null,
        head: t.querySelector('.de-tip-head')?.textContent || '',
        desc: t.querySelector('.de-tip-desc')?.textContent || '',
        path: t.querySelector('.de-tip-path')?.textContent || '',
        pointerEvents: getComputedStyle(t).pointerEvents,
        inside: tr.left >= vr.left - 0.5 && tr.right <= vr.right + 0.5 && tr.top >= vr.top - 0.5 && tr.bottom <= vr.bottom + 0.5,
        selection: window.diagramEditor.selection,
      };
    });

    const target = await pointOf('desc');
    const selBefore = await g40.evaluate(() => window.diagramEditor.selection);
    await g40.mouse.move(target.x - 40, target.y - 40);
    // 「置いた瞬間には出ない」は、直後に読みに行くと**検査側の往復時間**と競争になって当てにならない。
    // ページ内の MutationObserver で「出た瞬間」を記録し、経過時間そのものを測る。
    await g40.evaluate(() => {
      const t = document.querySelector('.de-tip');
      window.__tipAppearedMs = null;
      window.__tipT0 = performance.now();
      window.__tipObs?.disconnect();
      window.__tipObs = new MutationObserver(() => {
        if (!t.hidden && window.__tipAppearedMs === null) window.__tipAppearedMs = performance.now() - window.__tipT0;
      });
      window.__tipObs.observe(t, { attributes: true, attributeFilter: ['hidden'] });
    });
    await g40.mouse.move(target.x, target.y);
    await g40.waitForTimeout(450);
    const appearedMs = await g40.evaluate(() => { window.__tipObs?.disconnect(); return window.__tipAppearedMs; });
    const hovered = await readTip();
    ok('§40 箱にポインタを置くと説明が吹き出しで出る — クリックは要らず、選択も右ペインも変わらない（「右ペインを開くと画面が小さくなるし、一回動作がふえる」への対処）',
      hovered.shown && hovered.desc === target.desc && hovered.head.trim() !== '' /* §72 1 行目は種別（名前は箱で読める） */
      && hovered.for === target.id && JSON.stringify(hovered.selection) === JSON.stringify(selBefore),
      JSON.stringify({ id: target.id, desc: hovered.desc.slice(0, 40), head: hovered.head.slice(0, 40), selChanged: JSON.stringify(hovered.selection) !== JSON.stringify(selBefore) }));
    ok('§40 置いた瞬間には出ない — 出るまでに 100ms 以上の間がある（図の上を通り過ぎただけで吹き出しが点滅しないための遅延）。上限も見る: 400ms も待たされたら「置けば読める」とは言えない',
      typeof appearedMs === 'number' && appearedMs >= 100 && appearedMs < 400,
      `${appearedMs == null ? '出なかった' : Math.round(appearedMs) + 'ms'}`);
    ok('§40 吹き出しはポインタを受けない（受けると自分がカーソルの下に来て hitTest を奪い、出る→消えるを繰り返す）',
      hovered.pointerEvents === 'none', hovered.pointerEvents);

    // §41 内訳（列名・キー・拡張子の件数）は説明とは**別の行**に出る。
    // 説明の無いデータファイルでも中身が読めることと、内訳が説明欄を埋めてしまわないことの両方を見る。
    const compCase = await g40.evaluate(() => {
      const ed = window.diagramEditor;
      // 実データから「説明が無く内訳だけある」ノードを探す（= 以前はパスしか出せなかったもの）
      const hit = (ed.project.graph?.nodes || []).find(n => n.props?.composition && !n.props?.description);
      // ⚠ ここで図を移動しない。後続の「図を切り替えると吹き出しが消える」検査は
      //   *別の図へ移ること* が前提で、先にその図へ行くと goToDiagram が無処理で返り、
      //   mountRenderer が走らないので落ちる（実測 2026-09-27・この検査を足した直後）。
      if (!hit) return { found: false };
      return { found: true, id: hit.id, comp: hit.props.composition, hasDesc: 'description' in hit.props };
    });
    ok('§41 実データに「説明は無いが内訳はある」ノードがある（以前はパスしか出せなかった箱）',
      compCase.found && !compCase.hasDesc && /(列|キー|件)/.test(compCase.comp),
      JSON.stringify(compCase));

    // 空きスペースへ抜けたら消える
    await g40.mouse.move(6, 6);
    await g40.waitForTimeout(350);
    const offNode = await readTip();
    ok('§40 箱の外へ出れば消える', offNode.shown === false, JSON.stringify(offNode));

    // 画面の端: 吹き出しが viewport の外へ出ない（右下端の箱で折り返す）
    const edge = await g40.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const vr = document.querySelector('.de-viewport').getBoundingClientRect();
      const byId = new Map(ed.model.nodes.map(n => [n.id, n]));
      let best = null;
      for (const g of document.querySelectorAll('[data-kind="node"]')) {
        const n = byId.get(g.dataset.id); if (!n) continue;
        const b = g.getBoundingClientRect();
        const x = b.left + b.width / 2, y = b.top + b.height / 2;
        if (x > vr.right - 10 || y > vr.bottom - 10 || x < vr.left + 10 || y < vr.top + 10) continue;
        if (r.hitTest(x, y)?.id !== n.id) continue;
        const score = x + y;
        if (!best || score > best.score) best = { id: n.id, x, y, score };
      }
      return best;
    });
    await g40.mouse.move(edge.x, edge.y);
    await g40.waitForTimeout(450);
    const atEdge = await readTip();
    ok('§40 画面の端の箱でも吹き出しは viewport の中に収まる（はみ出す側では左／上へ折り返す）',
      atEdge.shown && atEdge.inside, JSON.stringify({ id: edge.id, shown: atEdge.shown, inside: atEdge.inside }));

    // 2.5D でも出る（見るための投影＝説明を読みたいのはむしろこちら）
    await g40.locator('.de-iconbar button[data-projection="iso"]').click();
    await g40.waitForTimeout(900);
    const isoPt = await pointOf('desc');
    await g40.mouse.move(isoPt.x, isoPt.y);
    await g40.waitForTimeout(450);
    const isoTip = await readTip();
    ok('§40 2.5D でも同じように出る（hitTest を持つ投影はどちらも対象）',
      isoTip.shown && !!isoTip.desc, JSON.stringify({ id: isoPt.id, shown: isoTip.shown, desc: isoTip.desc.slice(0, 30) }));

    // 図を切り替えたら残らない（mountRenderer が viewport を作り直すので器も貼り直す）
    await g40.locator('.de-iconbar button[data-projection="flat"]').click();
    await g40.waitForTimeout(600);
    const keep = await pointOf('desc');
    await g40.mouse.move(keep.x, keep.y);
    await g40.waitForTimeout(450);
    const beforeNav = await readTip();
    await g40.evaluate(() => window.diagramEditor.goToDiagram('dir'));
    await g40.waitForTimeout(900);
    const afterNav = await g40.evaluate(() => {
      const t = document.querySelector('.de-tip');
      return { exists: !!t, hidden: t ? t.hidden : null, inViewport: !!document.querySelector('.de-viewport > .de-tip') };
    });
    ok('§40 図を切り替えると吹き出しは消えるが、器は次の図でも生きている（mountRenderer が viewport を空にするので貼り直しが要る）',
      beforeNav.shown && afterNav.exists && afterNav.hidden === true && afterNav.inViewport,
      JSON.stringify(afterNav));
    await g40.close();
  }

  // (F) 携帯（390x844・hasTouch）: 既定ロックのままでも G8 のタップ・ドリルダウンが死んでいないこと
  {
    const g15m = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    g15m.on('pageerror', e => errors.push('g15m: ' + e.message.slice(0, 160)));
    await g15m.goto(`${BASE + APP}?src=${SG}`);
    await g15m.waitForTimeout(3000);
    await g15m.evaluate(() => window.diagramEditor.goToDiagram('nested'));
    await g15m.waitForTimeout(1400);
    const before = await g15m.evaluate(() => ({ locked: window.diagramEditor.locked, cur: window.diagramEditor.currentId }));
    const tap = await g15m.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const box = r.svg.getBoundingClientRect(), v = r.view;
      let badge = null, body = null;
      for (const n of ed.model.nodes) {
        const dy = r.dyOf ? r.dyOf(n.layer) : 0;
        const b = r.linkBadgePoint?.(n);
        if (b && !badge) {
          const x = box.left + v.x + b.x * v.k, y = box.top + v.y + (b.y + dy) * v.k;
          if (x > box.left + 8 && x < box.right - 8 && y > box.top + 8 && y < box.bottom - 8 && r.hitTest(x, y)?.kind === 'link') badge = { id: n.id, x, y };
        }
        if (!body) {
          const x = box.left + v.x + (n.x + n.w * 0.3) * v.k, y = box.top + v.y + (n.y + dy + n.h * 0.6) * v.k;
          if (x > box.left + 8 && x < box.right - 8 && y > box.top + 8 && y < box.bottom - 8 && r.hitTest(x, y)?.kind === 'node') body = { id: n.id, x, y, nx: n.x, ny: n.y };
        }
      }
      return { badge, body };
    });
    await g15m.touchscreen.tap(tap.badge.x, tap.badge.y);
    await g15m.waitForTimeout(1000);
    const drilled = await g15m.evaluate(() => window.diagramEditor.currentId);
    await g15m.evaluate(() => window.diagramEditor.goToDiagram('nested'));
    await g15m.waitForTimeout(1200);
    await g15m.touchscreen.tap(tap.body.x, tap.body.y);
    await g15m.waitForTimeout(400);
    const tapped = await g15m.evaluate(id => {
      const ed = window.diagramEditor;
      const n = ed.model.nodes.find(x => x.id === id);
      return { x: n?.x, y: n?.y, sel: ed.selection && ed.selection.id, cur: ed.currentId };
    }, tap.body.id);
    await g15m.close();
    ok('g15: on a 390x844 touch device the default lock does not break the G8 tap path — tapping the ↗ badge still drills into a virtual view, while tapping a node body only selects it (no move, no drill)',
      before.locked === true && String(drilled).startsWith('view~') && drilled !== before.cur
      && tapped.sel === tap.body.id && tapped.x === tap.body.nx && tapped.y === tap.body.ny && tapped.cur === 'nested',
      JSON.stringify({ before, drilled, tapped, body: tap.body.id }));
  }

  // ─── §44 手直し（生成図を人が直し、差分だけを持ち帰る）──────────────────
  // ユーザーの狙い「人が直した内容を保存し、AI に渡して検討し、JSON を書き直すループ」の入口。
  // ⚠ 2026-09-29 まで生成図は錠を外せなかった（外しても動かないのが分からないため）。断るのが
  //   正しかったのは**手直しに帰る場所が無かった**から。overlay へ id で重ねられる道が元から
  //   あったので、断るのをやめて記録する形にした。
  {
    const g44 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g44.on('pageerror', e => errors.push('g44: ' + e.message.slice(0, 160)));
    await g44.goto(`${BASE + APP}?src=${SG}`);
    await g44.waitForTimeout(2800);
    await g44.evaluate(() => { const ed = window.diagramEditor; ed.goToDiagram('overview_auto'); ed.setProjection('flat'); });
    await g44.waitForTimeout(900);

    const locked = await g44.evaluate(() => ({
      gen: window.diagramEditor.isGenerated, locked: window.diagramEditor.locked,
      canEdit: window.diagramEditor.canEditGeometry,
    }));
    await g44.locator('.de-iconbar button[title*="ロック"]').first().click();
    await g44.waitForTimeout(400);
    const unlocked = await g44.evaluate(() => ({
      locked: window.diagramEditor.locked, canEdit: window.diagramEditor.canEditGeometry,
      status: document.querySelector('.de-status')?.textContent || '',
    }));
    ok('§44 生成図でも錠を外せる（外すと手直しモード）— 既定はロックのままなので、読むだけの人は何も変わらない',
      locked.gen && locked.locked && !locked.canEdit && !unlocked.locked && unlocked.canEdit,
      JSON.stringify({ locked, canEdit: unlocked.canEdit }));
    ok('§44 手直しモードに入ったことと、書き出さないと消えることを同時に言う（「動かせる」だけ言うと黙って失う）',
      /手直し/.test(unlocked.status) && /書き出/.test(unlocked.status) && /消え/.test(unlocked.status),
      unlocked.status.slice(0, 80));

    const aiBtn = await g44.evaluate(() => {
      const lock = document.querySelector('.de-iconbar [data-role="toggle-lock"]');
      const next = lock?.nextElementSibling;
      return { role: next?.dataset.role, hidden: next?.hidden, lockTitle: lock?.title || '' };
    });
    // §48 以後は手描きの図でも出る（役目が「この図を AI に渡す」に変わる）。実際に描かれているかで見る
    const aiOnAuthored = await g44.evaluate(() => {
      const ed = window.diagramEditor;
      const hand = (ed.project.diagrams || []).find(d => !d.meta?.generated && !d.select);
      if (!hand) return null;
      const back = ed.model.meta.id; ed.goToDiagram(hand.meta.id);
      const b = document.querySelector('.de-iconbar [data-role="ask-ai-tweaks"]');
      const shown = !!b && b.getBoundingClientRect().width > 0;
      const title = b?.title || '';               // 図を戻す前に読む（戻すと生成図の説明に変わる）
      ed.goToDiagram(back); if (ed.projection !== 'flat') ed.setProjection('flat');
      return { view: hand.meta.id, gen: false, shown, title };
    });
    ok('§45 アイコンバーのロックの右隣に「AI に相談」があり、生成図では見えている',
      aiBtn.role === 'ask-ai-tweaks' && aiBtn.hidden === false, JSON.stringify(aiBtn));
    ok('§48 手描きの図でも 🤖 は出て、役目が「この図を AI に渡す」に変わる（手直しの相談は生成図だけ）',
      aiOnAuthored !== null && aiOnAuthored.shown === true && /AI に渡す/.test(aiOnAuthored.title), JSON.stringify(aiOnAuthored));
    ok('§44 生成図のロックの説明に「編集不可」と書かない（錠を外せば手直しできるので嘘になる）',
      !/編集不可/.test(aiBtn.lockTitle) && /手直し/.test(aiBtn.lockTitle), aiBtn.lockTitle);

    // 動かす → 差分だけが記録される
    const diff = await g44.evaluate(() => {
      const ed = window.diagramEditor;
      const n = ed.model.nodes[0];
      const before = { id: n.id, x: n.x, y: n.y };
      n.x = Math.round(n.x) + 40; n.y = Math.round(n.y) - 25;
      const e = ed.model.edges[0];
      e.waypoints = [{ x: 123, y: 456 }];
      ed.renderer.update(ed.model);
      const d = ed.tweakDiff();
      return { before, d, count: ed.tweakCount(), total: ed.model.nodes.length };
    });
    ok('§44 記録するのは**生成値との差だけ**（図全体を焼き込むと、複製と同じくその瞬間から自動更新に追随しなくなる）',
      diff.d.nodes.length === 1 && diff.d.edges.length === 1 && diff.count === 2 && diff.total > 5
      && diff.d.nodes[0].x === Math.round(diff.before.x) + 40,
      JSON.stringify({ moved: diff.d.nodes.length, waypoints: diff.d.edges.length, boxesInView: diff.total }));

    // 書き出す形が apply.mjs --tweaks の入力そのものであること（人が貼り替える工程を挟まない）
    const frag = await g44.evaluate(() => {
      const ed = window.diagramEditor;
      const d = ed.tweakDiff();
      return { meta: { id: ed.model.meta.id }, nodes: d.nodes, edges: d.edges };
    });
    ok('§44 書き出す断片は overlay の形そのもの（meta.id で対象ビューを指し、nodes/edges は id つき）',
      frag.meta.id === 'overview_auto' && frag.nodes.every(n => n.id && Number.isFinite(n.x) && Number.isFinite(n.y))
      && frag.edges.every(e => e.id && Array.isArray(e.waypoints)),
      JSON.stringify(frag).slice(0, 120));

    // §45 AI への相談文: 意図の手がかり（層・近くの箱）と、判定の 3 択と、apply に戻せる断片を持つ
    const review = await g44.evaluate(() => {
      const ed = window.diagramEditor;
      const text = ed.tweakReviewPrompt();
      const m = text && text.match(/```json\n([\s\S]*?)\n```/);
      let frag = null; try { frag = m && JSON.parse(m[1]); } catch { }
      return { text: text || '', frag, id: ed.model.nodes[0].id };
    });
    ok('§45 相談文は「rules / overlay / drop」の 3 択で問う（位置は症状で、原因が規則かもしれない）',
      /\*\*rules\*\*/.test(review.text) && /\*\*overlay\*\*/.test(review.text) && /\*\*drop\*\*/.test(review.text),
      review.text.slice(0, 80));
    ok('§45 動かした箱ごとに層と「誰の近くへ寄せたか」を添える（位置だけでは意図を推せない）',
      review.text.includes(review.id) && /層=/.test(review.text) && /近く/.test(review.text),
      review.text.split('\n').find(l => l.includes(review.id))?.slice(0, 120));
    ok('§45 相談文の JSON 断片は apply.mjs --tweaks の入力そのもの（AI が絞った結果をそのまま流し直せる）',
      review.frag?.diagrams?.[0]?.meta?.id === 'overview_auto' && review.frag.diagrams[0].nodes?.length === 1
      && review.frag.diagrams[0].edges?.length === 1, JSON.stringify(review.frag).slice(0, 120));
    ok('§47 相談文は「判定して返す」でなく「反映まで実行する」手順を、graph の rebuild から引いた実パスで渡す',
      /最後まで実行/.test(review.text)
      // rebuild のパスは**抽出した root（sample_repo/）から見た相対**で、graph に入っている
      && review.text.includes('node ../../../bin/apply.mjs --overlay ../sample_repo_overlay.json --tweaks')
      && review.text.includes('node ../../../bin/extract.mjs . --rules ../sample_repo_rules.json --overlay ../sample_repo_overlay.json --out ../sample_graph.json')
      && /PR/.test(review.text) && /\*\*rules\*\* と判定したものは\*\*変更せず\*\*/.test(review.text),
      review.text.split('\n').filter(l => /apply\.mjs|extract\.mjs/.test(l)).join(' | ').slice(0, 240));
    ok('§45 線は両端の箱の名前で言う（端点は "id:port" なので、port を落として引く）',
      !/（\? → \?/.test(review.text), review.text.split('\n').find(l => /経由点/.test(l))?.slice(0, 120));

    // 別の図へ移ると手直しの記録は持ち越さない（別の図の差分と混ざらない）
    const moved = await g44.evaluate(() => {
      const ed = window.diagramEditor;
      ed.goToDiagram('dir');
      return { cur: ed.currentId, count: ed.tweakCount() };
    });
    ok('§44 別の図へ移ったら手直しの記録は持ち越さない（図をまたいで差分が混ざらない）',
      moved.cur === 'dir' && moved.count === 0, JSON.stringify(moved));
    ok('§45 手直しが無ければ相談文は作らない（空の相談を AI に投げない）',
      await g44.evaluate(() => window.diagramEditor.tweakReviewPrompt() === null));
    await g44.close();
  }

  // ─── §48 頭の中の図をブロックで描いて AI に渡す ───────────────────────────
  // ユーザー:「ブラウザで図を作って、コピーしてプロンプトに貼り、どこに保存するかが決められる」。
  // ＋ で白紙 → パレットで描く → 🤖 → 名前と保存先 → 依頼文。依頼文の JSON は apply.mjs --views にそのまま通ること。
  {
    const g48 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g48.on('pageerror', e => errors.push('g48: ' + e.message.slice(0, 160)));
    await g48.goto(`${BASE + APP}?src=${SG}`);
    await g48.waitForTimeout(2800);
    await g48.evaluate(() => {
      const ed = window.diagramEditor;
      ed.addDiagram(); if (ed.locked) ed.toggleLock();
      ed.addNode('block', { x: 100, y: 100 }); ed.addNode('block', { x: 400, y: 100 });
      const [a, b] = ed.model.nodes; a.label = 'アイデア'; b.label = 'ナレッジ';
      ed.model.edges.push({ id: 'e1', from: `${a.id}:out`, to: `${b.id}:in`, label: '育つ', kind: 'orthogonal' });
      ed.commit();
    });
    await g48.locator('.de-iconbar [data-role="ask-ai-tweaks"]').click();
    await g48.waitForTimeout(300);
    const dlg = await g48.evaluate(() => {
      const o = document.querySelector('.de-modal-overlay[data-role="handoff"]');
      const radios = [...(o?.querySelectorAll('input[name="de-handoff-dest"]') || [])].map(r => ({ v: r.value, on: r.checked, dis: r.disabled }));
      return { open: !!o, radios };
    });
    ok('§48 手描きの図で 🤖 を押すと、名前と保存先（構造図に追加／独立した図）を選ぶダイアログが開き、既定は「構造図に追加」',
      dlg.open && dlg.radios.length === 2 && dlg.radios.find(r => r.v === 'overlay')?.on === true && dlg.radios.every(r => !r.dis), JSON.stringify(dlg));
    // 不正な id は AI に渡さず、その場で直してもらう
    await g48.fill('[data-role="handoff-id"]', 'わたしの図');
    await g48.click('[data-role="handoff-copy"]');
    const bad = await g48.evaluate(() => ({ err: document.querySelector('[data-role="handoff-err"]')?.textContent || '', still: !!document.querySelector('.de-modal-overlay[data-role="handoff"]') }));
    ok('§48 id が英数字でなければ依頼文を作らず、ダイアログに理由を出したまま止まる（ファイル名・URL に使うため）',
      bad.still && /英数字/.test(bad.err), JSON.stringify(bad));
    const P = await g48.evaluate(() => {
      const ed = window.diagramEditor;
      document.querySelector('.de-modal-overlay')?.remove();
      const pick = (t) => { const m = t.match(/```json\n([\s\S]*?)\n```/); return m && JSON.parse(m[1]); };
      const ov = ed.viewHandoffPrompt({ dest: 'overlay', id: 'idea_flow', title: 'アイデアが育つ流れ' });
      const fl = ed.viewHandoffPrompt({ dest: 'file', id: 'idea_flow', title: 'アイデアが育つ流れ' });
      ed.goToDiagram('publish_flow');
      const re = ed.viewHandoffPrompt({ dest: 'overlay', id: 'publish_flow', title: ed.model.meta.title });
      const dup = ed.viewHandoffPrompt({ dest: 'overlay', id: 'overview_auto', title: 'x' });
      return { ov, fl, re, dup, ovJ: pick(ov), flJ: pick(fl) };
    });
    ok('§48 「構造図に追加」の依頼文: 箱と線を言葉で並べ、apply --views と再抽出の実コマンドを持つ（新しい図なので --replace は付けない）',
      /アイデア/.test(P.ov) && /アイデア → ナレッジ：育つ/.test(P.ov)
      && P.ov.includes('apply.mjs --overlay ../sample_repo_overlay.json --views <作業用ファイル>`')
      && P.ov.includes('extract.mjs . --rules') && /PR/.test(P.ov) && /何も変更せず/.test(P.ov),
      P.ov.split('\n').filter(l => /apply|extract/.test(l)).join(' | ').slice(0, 220));
    ok('§48 読み込み時からある図（publish_flow）を渡すときだけ --replace を付ける（描き直し＝置き換え。新しい図は黙って上書きしない）',
      typeof P.re === 'string' && /--views <作業用ファイル> --replace/.test(P.re));
    ok('§48 既にある別の図の id は使わせない（overview_auto を潰さない）', typeof P.dup === 'object' && /既にあります/.test(P.dup.error), JSON.stringify(P.dup));
    ok('§48 「独立した図」の依頼文: 構造図と同じフォルダの <id>.json に、そのまま開ける project 形式で保存させる',
      P.fl.includes('`../idea_flow.json`') && P.flJ?.project?.entry === 'idea_flow'
      && P.flJ.diagrams?.[0]?.meta?.title === 'アイデアが育つ流れ', JSON.stringify(P.flJ?.project));
    // 依頼文の JSON は本物の apply.mjs にそのまま通る（AI が手で整形しなくてよい）
    const { mkdtempSync, writeFileSync: wf, readFileSync: rf, copyFileSync } = await import('node:fs');
    const { spawnSync } = await import('node:child_process');
    const tmp = mkdtempSync(join(tmpdir(), 'g48-'));
    const ovPath = join(tmp, 'overlay.json'); copyFileSync(SAMPLE_OVERLAY, ovPath);
    const vPath = join(tmp, 'v.json'); wf(vPath, JSON.stringify(P.ovJ));
    const r = spawnSync(process.execPath, [join(ENGINE_DIR, 'bin/apply.mjs'), '--overlay', ovPath, '--views', vPath], { encoding: 'utf8' });
    const got = r.status === 0 && JSON.parse(rf(ovPath, 'utf8')).diagrams.find(d => d.meta.id === 'idea_flow');
    ok('§48 依頼文の JSON は本物の apply.mjs --views にそのまま通り、overlay に図が丸ごと入る',
      !!got && got.nodes.length === 2 && got.edges.length === 1 && got.meta.title === 'アイデアが育つ流れ', `code=${r.status} ${r.stderr.slice(0, 160)}`);
    (await import('node:fs')).rmSync(tmp, { recursive: true, force: true });
    await g48.close();
  }

  // ─── §46 線の平行移動 ─────────────────────────────────────────────
  // ユーザー報告「線を平行移動させようとしても、頂点が作られて折れ線ができるだけ」。
  // 中点の ○ は常に頂点を足していた。水平・垂直の区間は区間ごと動かす。
  {
    const g46 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g46.on('pageerror', e => errors.push('g46: ' + e.message.slice(0, 160)));
    await g46.goto(`${BASE + APP}?src=${SG}`);
    await g46.waitForTimeout(2800);
    const pick = async () => g46.evaluate(() => {
      const ed = window.diagramEditor;
      if (ed.model.meta.id !== 'overview_auto') ed.goToDiagram('overview_auto');
      if (ed.projection !== 'flat') ed.setProjection('flat');
      if (ed.locked) ed.toggleLock();
      const r = ed.renderer;                     // 投影を切り替えると renderer が替わるので、その後で取る
      for (const e of ed.model.edges) {
        ed.select({ kind: 'edge', id: e.id }); ed.drawWaypointHandles();
        const pts = ed.wpHandles?.pts || [];
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          if (Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) > 60) {
            const s = r.svg.getBoundingClientRect(), mx = (a.x + b.x) / 2;
            // 掴む区間を画面の中央へ寄せる（見本の図ではこの線が画面の下端にあり、60px 下へ引くと
            // ポインタが画面の外へ出て、2 回目のドラッグがキャンバスに届かなかった）
            const v0 = r.getView();
            r.setView({ ...v0, x: s.width / 2 - mx * v0.k, y: s.height / 2 - a.y * v0.k });
            return { id: e.id, i, y: a.y, pts: pts.map(p => ({ x: p.x, y: p.y })),
              cx: s.left + r.view.x + mx * r.view.k, cy: s.top + r.view.y + a.y * r.view.k, k: r.view.k };
          }
        }
      }
      return null;
    });
    const drag = async (t, shift) => {
      await g46.mouse.move(t.cx, t.cy); if (shift) await g46.keyboard.down('Shift');
      await g46.mouse.down(); await g46.mouse.move(t.cx, t.cy + 60 * t.k, { steps: 6 }); await g46.mouse.up();
      if (shift) await g46.keyboard.up('Shift');
      await g46.waitForTimeout(200);
      return g46.evaluate((id) => {
        const ed = window.diagramEditor; ed.select({ kind: 'edge', id }); ed.drawWaypointHandles();
        return ed.wpHandles.pts.map(p => ({ x: p.x, y: p.y }));
      }, t.id);
    };
    await g46.waitForTimeout(600);
    const t = await pick();
    const after = t && await drag(t, false);
    const axisAligned = (ps) => ps.every((p, j) => j === 0 || Math.abs(p.x - ps[j - 1].x) < 0.5 || Math.abs(p.y - ps[j - 1].y) < 0.5);
    const same = (p, q) => Math.abs(p.x - q.x) < 0.5 && Math.abs(p.y - q.y) < 0.5;
    ok('§46 水平の区間の ○ を下へ引くと、区間ごと平行移動する（折れ線にならない＝全区間が水平/垂直のまま）',
      !!after && axisAligned(after) && after.some(p => p.y > t.y + 30),
      JSON.stringify({ before: t?.pts?.length, after: after?.length, aligned: after && axisAligned(after) }));
    ok('§46 平行移動しても線の両端は箱から離れない（端の区間は足を出して追従する）',
      !!after && same(after[0], t.pts[0]) && same(after[after.length - 1], t.pts[t.pts.length - 1]),
      JSON.stringify({ a: [t?.pts?.[0], after?.[0]], b: [t?.pts?.at(-1), after?.at(-1)] }));
    ok('§46 平行移動は手直しとして記録される（書き出せば overlay に残る）',
      await g46.evaluate((id) => window.diagramEditor.tweakDiff().edges.some(e => e.id === id), t?.id));
    // Shift＋ドラッグは従来どおり折れ点を足す
    const t2 = await pick();
    const bent = t2 && await drag(t2, true);
    ok('§46 Shift＋ドラッグは従来どおり折れ点を足す（斜めの線ができる＝区間移動ではない）',
      !!bent && !axisAligned(bent), JSON.stringify({ n: bent?.length }));
    // 実データの回帰: ○ を掴んで動かさずに離すと、実体化した自動ルートが残って手直しに数えられていた（15 本）
    await g46.reload(); await g46.waitForTimeout(2800);
    const t3 = await pick();
    for (const shift of [false, true]) {
      await g46.mouse.move(t3.cx, t3.cy); if (shift) await g46.keyboard.down('Shift');
      await g46.mouse.down(); await g46.mouse.up(); if (shift) await g46.keyboard.up('Shift');
      await g46.waitForTimeout(150);
    }
    const clicked = await g46.evaluate(() => window.diagramEditor.tweakCount());
    ok('§46 ○ を掴んで動かさずに離しただけの線は、手直しに数えない（実体化した自動ルートを残さない）',
      clicked === 0, JSON.stringify({ tweakCount: clicked }));
    await g46.close();
  }

  // ─── §42 スコープの入れ子（sub-scope）─────────────────────────────────
  // ユーザーの指摘「開いても、いくつのどういうグループに分かれているか／その役割が分からない」。
  // 128 ファイルのスコープを開くとディレクトリが 10 個並ぶだけで、6 個は説明も無かった。
  // ディレクトリは整理の都合であって役割ではないので、役割は §17 の scopes を**入れ子にして**宣言する。
  {
    const g42 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g42.on('pageerror', e => errors.push('g42: ' + e.message.slice(0, 160)));
    await g42.goto(`${BASE + APP}?src=${SG}`);
    await g42.waitForTimeout(2800);

    const overview = await g42.evaluate(() => {
      const ed = window.diagramEditor;
      ed.goToDiagram('overview_auto');
      return {
        boxes: ed.model.nodes.length,
        anySub: ed.model.nodes.some(n => (n.id || '').startsWith('~scope/') && n.id.split('/').length > 2),
      };
    });
    ok('§42 要約図には最上位のスコープだけが並ぶ（子スコープで全体像が膨れない）',
      overview.boxes > 5 && overview.boxes < 20 && !overview.anySub, JSON.stringify(overview));

    await g42.waitForTimeout(600);
    const drilled = await g42.evaluate(() => {
      const ed = window.diagramEditor;
      ed.goToDiagram('view~~scope/app');
      return {
        cur: ed.currentId,
        boxes: ed.model.nodes.map(n => ({ id: n.id, label: n.label, link: n.link,
          desc: (ed.describeTarget('node', n.id)?.desc || '').slice(0, 24) })),
        edges: ed.model.edges.map(e => ({ from: e.from, to: e.to, label: e.label })),
        frameLabel: (ed.model.groups || []).find(g => String(g.id).startsWith('frame_'))?.label || null,
        frameMembers: ((ed.model.groups || []).find(g => String(g.id).startsWith('frame_'))?.members || []).length,
      };
    });
    await g42.waitForTimeout(900);
    ok('§42 子スコープを持つ箱を掘ると、ファイルの木ではなく**役割の箱**が出る（それぞれ説明つき・さらに掘れる）',
      drilled.boxes.length === 6   // core / ui / store / api / tests / assets
      && drilled.boxes.every(b => b.id.startsWith('~scope/app/'))
      && drilled.boxes.every(b => !!b.desc && !!b.link),
      JSON.stringify(drilled.boxes.map(b => [b.label, b.desc])));
    // 箱どうしの関係が出ていること＝「どれが中心か」が読める
    // ⚠ 束ねた線の端点は**ポート**（`…:in` / `…:out`）なので、比較する前に落とす
    const endNode = (v) => String(v || '').split(':')[0];
    ok('§42 役割の箱どうしに関係の線が出る（子スコープの成員から出る線を親の箱まで持ち上げる）',
      drilled.edges.length >= 3 && drilled.edges.some(e => endNode(e.to) === '~scope/app/core')
      && drilled.edges.every(e => /×\d+/.test(e.label || '')),
      JSON.stringify(drilled.edges.map(e => `${e.from.split('/').pop()}→${e.to.split('/').pop()} ${e.label || ''}`)));

    // §43 掘った先にも「いま居る箱」の外枠が出る（System Overview の `sample` 枠と同じ形）
    ok('§43 掘った先は、いま見ている箱の名前を付けた枠で全体を囲う（System Overview のリポジトリ枠と同じ構成）',
      (drilled.frameLabel || '') === 'Notebook App' && drilled.frameMembers === drilled.boxes.length,
      JSON.stringify({ label: drilled.frameLabel, members: drilled.frameMembers, boxes: drilled.boxes.length }));

    // §42 **全**トップレベルスコープに適用されていること（1 つだけ直して終わりにしない）
    const sweep = await g42.evaluate(() => {
      const ed = window.diagramEditor;
      const tops = (ed.project.graph.nodes || []).filter(n => n.type === 'scope' && !n.parent);
      return tops.map(t => {
        ed.goToDiagram('view~' + t.id);
        const d = ed.model;
        const hasKids = (ed.project.graph.nodes || []).some(n => n.parent === t.id && n.type === 'scope');
        return {
          scope: t.name, hasKids, boxes: d.nodes.length,
          frame: (d.groups || []).find(g => String(g.id).startsWith('frame_'))?.label || null,
          allSub: d.nodes.every(n => String(n.id).startsWith('~scope/')),
          allDesc: d.nodes.every(n => !!(ed.describeTarget('node', n.id)?.desc)),
        };
      });
    });
    const withKids = sweep.filter(r => r.hasKids);
    ok('§42 子スコープはひとつの箱だけでなく**全ブロック**に入っている（掘ると役割の箱が出て、全部に説明がある）',
      withKids.length >= 4 && withKids.every(r => r.allSub && r.allDesc && r.boxes >= 2),
      JSON.stringify(withKids.map(r => `${r.scope}:${r.boxes}`)));
    ok('§43 外枠は**どのブロックを掘っても**出て、名前はそのブロックの名前（子スコープを持たないブロックでも）',
      sweep.length >= 9 && sweep.every(r => r.frame === r.scope),
      JSON.stringify(sweep.filter(r => r.frame !== r.scope).map(r => [r.scope, r.frame])));

    const leaf = await g42.evaluate(() => {
      const ed = window.diagramEditor;
      ed.goToDiagram('view~~scope/app/core');
      return { cur: ed.currentId, n: ed.model.nodes.length, files: ed.model.nodes.slice(0, 3).map(x => x.label) };
    });
    ok('§42 子スコープ（葉）を掘ると、そこはファイルになる',
      leaf.cur === 'view~~scope/app/core' && leaf.n >= 4 && leaf.files.some(f => /\.js$/.test(f)),
      JSON.stringify(leaf));

    // 前方一致: 親スコープを選ぶと子スコープの成員も入る
    const prefix = await g42.evaluate(() => {
      const ed = window.diagramEditor;
      const g = ed.project.graph;
      const members = g.nodes.filter(n => (n.props?.scope || '').startsWith('app'));
      const leafOnly = members.filter(n => n.props.scope !== 'app').length;
      // childCountOf（「中を見る」の件数）が子スコープの分も数えているか
      return { total: members.length, leafOnly, count: ed.model ? null : null,
        childCount: window.diagramEditor.project.graph.nodes.filter(n => n.id === '~scope/app').length };
    });
    ok('§42 所属は前方一致 — 親スコープの成員数には子スコープの成員も含まれる',
      prefix.total > 20 && prefix.leafOnly > 20, JSON.stringify(prefix));
    await g42.close();
  }

  // ─── §40.6 スマホ: タップした箱の説明を画面下部の帯に出す ────────────────
  // ホバーが無い端末では §40 の吹き出しが出せない。**既にしているタップ**に説明を乗せる。
  // ⚠ 撤去前の実測（390x844）: 箱をタップしても説明はどこにも出なかった——右ペインは既定で
  //   畳まれており（display:none）、開くと画面の 82% を覆う。PC より 1 手多く、図はほぼ見えない。
  {
    const g41 = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    g41.on('pageerror', e => errors.push('g41: ' + e.message.slice(0, 160)));
    await g41.goto(`${BASE + APP}?src=${SG}`);
    await g41.waitForTimeout(3000);
    await g41.evaluate(() => window.diagramEditor.goToDiagram('overview_auto'));
    await g41.waitForTimeout(1500);

    const readBar = () => g41.evaluate(() => {
      const bar = document.querySelector('.de-infobar');
      const br = bar.getBoundingClientRect();
      const vp = document.querySelector('.de-viewport').getBoundingClientRect();
      const rp = document.querySelector('.de-jsonpanel');
      return {
        shown: bar.dataset.shown, display: getComputedStyle(bar).display,
        head: bar.querySelector('.de-infobar-head')?.textContent || '',
        desc: bar.querySelector('.de-infobar-desc')?.textContent || '',
        barTop: br.top, barH: br.height, vpBottom: vp.bottom, vpH: vp.height,
        // 帯は viewport の**外**（下）にあること。図に重ねると指と場所を取り合う
        belowCanvas: br.height === 0 || br.top >= vp.bottom - 0.5,
        rightPanelOpen: rp ? (rp.getBoundingClientRect().width > 0 && getComputedStyle(rp).display !== 'none') : false,
        sel: window.diagramEditor.selection?.id ?? null,
      };
    });

    const beforeTap = await readBar();
    // 説明を持つ箱のうち**画面の一番下にあるもの**を選ぶ（親指が届く＝帯に隠れる場所）
    const bottomMost = await g41.evaluate(() => {
      const ed = window.diagramEditor, r = ed.renderer;
      const vr = document.querySelector('.de-viewport').getBoundingClientRect();
      const descOf = (n) => {
        const ent = n.entityId ? (ed.project.graph?.nodes || []).find(g => g.id === n.entityId) : null;
        return (ent?.props?.description || n.props?.description || '').trim();
      };
      const byId = new Map(ed.model.nodes.map(n => [n.id, n]));
      let best = null;
      for (const g of document.querySelectorAll('[data-kind="node"]')) {
        const n = byId.get(g.dataset.id); if (!n) continue;
        const d = descOf(n); if (!d) continue;
        const b = g.getBoundingClientRect();
        const x = b.left + b.width / 2, y = b.top + b.height / 2;
        if (x < vr.left + 10 || x > vr.right - 10 || y < vr.top + 10 || y > vr.bottom - 10) continue;
        if (r.hitTest(x, y)?.id !== n.id) continue;
        if (!best || y > best.y) best = { id: n.id, x, y, desc: d, label: n.label || '' };
      }
      return best;
    });
    // ⚠ その図でたまたま下端に箱があるかどうかに検査を委ねない（無いと「潜らない」が
    //   素通りして、検査があるのに何も見ていない状態になる）。**図を動かして、選ぶ箱を
    //   意図的に下端へ持っていく**ことで、帯に隠れる条件を毎回作る。
    const placed = await g41.evaluate(id => {
      const ed = window.diagramEditor, r = ed.renderer;
      const vp = document.querySelector('.de-viewport').getBoundingClientRect();
      let el = null;
      for (const g of document.querySelectorAll('[data-kind="node"]')) if (g.dataset.id === id) el = g;
      const b = el.getBoundingClientRect();
      const v = r.getView();
      r.setView({ ...v, y: v.y + ((vp.bottom - 24) - (b.top + b.height / 2)) });
      return true;
    }, bottomMost.id);
    await g41.waitForTimeout(400);
    const tapPt = await g41.evaluate(id => {
      let el = null;
      for (const g of document.querySelectorAll('[data-kind="node"]')) if (g.dataset.id === id) el = g;
      const b = el.getBoundingClientRect();
      const vp = document.querySelector('.de-viewport').getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, nearBottom: (b.top + b.height / 2) > vp.bottom - 60, placed: true };
    }, bottomMost.id);
    await g41.touchscreen.tap(tapPt.x, tapPt.y);
    await g41.waitForTimeout(900);
    const afterTap = await readBar();
    ok('§40.6 スマホでは箱をタップすると説明が画面下部の帯に出る — 右ペイン（開くと画面の 82% を覆う）を開かせない',
      afterTap.shown === '1' && afterTap.display !== 'none'
      && afterTap.desc === bottomMost.desc && afterTap.head.includes(bottomMost.label)
      && afterTap.rightPanelOpen === false,
      JSON.stringify({ head: afterTap.head, desc: afterTap.desc.slice(0, 30), rightPanelOpen: afterTap.rightPanelOpen }));
    ok('§40.6 帯は図の上に重ねず viewport の外（下）に置く — 吹き出しを触った点に出すと**指で隠れる**ので、出し先を変えるのがタッチ対応の本体',
      beforeTap.belowCanvas && afterTap.belowCanvas && afterTap.barH > 0,
      JSON.stringify({ barTop: Math.round(afterTap.barTop), vpBottom: Math.round(afterTap.vpBottom), barH: Math.round(afterTap.barH) }));
    ok('§40.6 選んでいないときは帯を出さない（キャンバスを常に狭めない）',
      beforeTap.shown === '0' && beforeTap.display === 'none' && beforeTap.vpH > afterTap.vpH,
      JSON.stringify({ before: beforeTap.display, vpBefore: Math.round(beforeTap.vpH), vpAfter: Math.round(afterTap.vpH) }));

    // 画面の一番下の箱をタップしても、その箱が帯の下に潜らない（親指が届く場所＝必ず起きる）
    const stillVisible = await g41.evaluate(id => {
      const vp = document.querySelector('.de-viewport').getBoundingClientRect();
      let el = null;
      for (const g of document.querySelectorAll('[data-kind="node"]')) if (g.dataset.id === id) el = g;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, vpBottom: vp.bottom, vpTop: vp.top, visible: r.bottom <= vp.bottom + 0.5 && r.top >= vp.top - 0.5 };
    }, bottomMost.id);
    ok('§40.6 画面下端の箱をタップしても、帯に潜らないよう図が必要な分だけ上がる（下端は親指が一番届く場所なので、これは稀ではなく毎回起きる）',
      placed && tapPt.nearBottom && stillVisible && stillVisible.visible,
      JSON.stringify({ id: bottomMost.id, tappedAt: Math.round(tapPt.y), nearBottom: tapPt.nearBottom, bottom: Math.round(stillVisible?.bottom), vpBottom: Math.round(stillVisible?.vpBottom) }));

    // §40.8 iOS Safari の下部ツールバー相当を作って、帯が「実際に見えている範囲」に収まるか見る。
    //
    // ⚠ これが「説明の長い箱は出るが他は出ない」の正体だった。`.de-app` が `height: 100vh` で、
    //   iOS の `100vh` は**ツールバーを含まない大きい方**の高さ＝レイアウト下端が常にツールバーの裏。
    //   実測（88px のツールバー想定）: 帯 139px の箱は 51px 見え、119px の箱は 31px、
    //   99px の 7 個はタイトル 1 行分の 11px、59〜79px の 3 個は**完全に隠れていた**。
    //   ヘッドレスにはブラウザ UI が無いので、**visual viewport を layout viewport より小さく**
    //   すり替えて同じ状況を作る（これが iOS で起きていることそのもの）。
    const TOOLBAR = 88;
    const shrunk = await g41.evaluate(async (toolbar) => {
      const vv = window.visualViewport;
      const full = window.innerHeight;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => full - toolbar });
      vv.dispatchEvent(new Event('resize'));
      await new Promise(r => setTimeout(r, 200));
      const ed = window.diagramEditor;
      // 説明が一番短い箱を選ぶ（＝帯が一番低い＝隠れやすい。壊れていたら真っ先に消えるもの）
      let shortest = null;
      for (const n of ed.model.nodes) {
        const c = ed.describeTarget('node', n.id);
        if (!c) continue;
        const len = (c.desc || '').length;
        if (!shortest || len < shortest.len) shortest = { id: n.id, len, label: n.label };
      }
      ed.select({ kind: 'node', id: shortest.id });
      await new Promise(r => setTimeout(r, 200));
      const bar = document.querySelector('.de-infobar').getBoundingClientRect();
      const app = document.querySelector('.de-app').getBoundingClientRect();
      return {
        visible: full - toolbar, appH: Math.round(app.height), barBottom: Math.round(bar.bottom),
        barH: Math.round(bar.height), box: shortest.label, descLen: shortest.len,
        fits: bar.bottom <= (full - toolbar) + 0.5,
        appFits: Math.round(app.height) <= full - toolbar + 0.5,
      };
    }, TOOLBAR);
    ok('§40.8 ブラウザの下部ツールバーで実際の表示領域が縮んでも、説明帯は見えている範囲に収まる（`100vh` は iOS ではツールバーを含まない高さなので、下端が常に裏に隠れていた）',
      shrunk.fits && shrunk.appFits && shrunk.barH > 0,
      JSON.stringify(shrunk));
    ok('§40.8 一番説明の短い箱（＝帯が一番低く、壊れていれば真っ先に消えるもの）で確かめている',
      shrunk.descLen < 60 && shrunk.barH < 100,
      JSON.stringify({ box: shrunk.box, descLen: shrunk.descLen, barH: shrunk.barH }));
    await g41.evaluate(() => {   // すり替えを戻す（以降の検査に影響させない）
      delete window.visualViewport.height;
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await g41.waitForTimeout(200);

    // ✕ は帯だけ閉じるのではなく選択そのものを外す（選ばれているのに何も出ていない状態を作らない）
    await g41.locator('.de-infobar-x').tap();
    await g41.waitForTimeout(500);
    const afterX = await readBar();
    ok('§40.6 ✕ は選択ごと外す（帯だけ閉じると「選ばれているのに何も出ていない」状態になる）',
      afterX.shown === '0' && afterX.display === 'none' && afterX.sel === null,
      JSON.stringify({ shown: afterX.shown, sel: afterX.sel }));
    await g41.close();

    // PC（ホバーできる端末）には出さない — そちらは §40 の吹き出しが担当する
    const g41d = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    g41d.on('pageerror', e => errors.push('g41d: ' + e.message.slice(0, 160)));
    await g41d.goto(`${BASE + APP}?src=${SG}`);
    await g41d.waitForTimeout(2600);
    await g41d.evaluate(() => window.diagramEditor.goToDiagram('overview_auto'));
    await g41d.waitForTimeout(1200);
    const desktopBar = await g41d.evaluate(() => {
      const ed = window.diagramEditor;
      const withDesc = ed.model.nodes.find(n => {
        const ent = n.entityId ? (ed.project.graph?.nodes || []).find(g => g.id === n.entityId) : null;
        return (ent?.props?.description || n.props?.description || '').trim();
      });
      ed.select({ kind: 'node', id: withDesc.id });
      const bar = document.querySelector('.de-infobar');
      return { shown: bar.dataset.shown, display: getComputedStyle(bar).display, h: bar.getBoundingClientRect().height };
    });
    ok('§40.6 ホバーできる端末（PC 幅・マウス）には帯を出さない — 出す／出さないは CSS の `(hover: none), (max-width: 720px)` に判定させ、JS で端末を当てにいかない',
      desktopBar.display === 'none' && desktopBar.h === 0 && desktopBar.shown === '1',
      JSON.stringify(desktopBar));
    await g41d.close();
  }

  // ── 31. (G17) 読むための操作: 2.5D のラベル / ダブルクリックで掘る / 関連だけ残す ──
  // 報告:「2.5D で字を大きくするとラベルが重なる」「ダブルクリックで掘れると思った。それが一番使う」
  //       「クリックしたら、つながっている相手だけ残して他は淡くしてほしい」。
  // ここで守るのは §15 の 3 つ。いずれも**抽出した図（隣接・重なり・フォーカスが実際に起きる大きさ）で数える**ことに意味がある
  // （fixture では隣接が無く、重なりもフォーカスも起きない＝守ったことにならない）。
  {
    const g17 = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    g17.on('pageerror', e => errors.push('g17: ' + e.message.slice(0, 160)));
    await g17.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g17.waitForTimeout(2800);

    // (a) §15.3 2.5D のラベルはどの文字サイズでも重ならない（全ビュー・実データ）
    const overlapAt = scale => g17.evaluate(async sc => {
      const ed = window.diagramEditor;
      let total = 0;
      const worst = [];
      for (const v of ed.project.diagrams.map(d => d.meta.id)) {
        ed.goToDiagram(v);
        ed.applyTextScale(sc, { persist: false });
        ed.setProjection('iso');
        await new Promise(r => setTimeout(r, 300));
        const boxes = [];
        for (const g of document.querySelectorAll('g[data-kind="node"]')) {
          const ts = [...g.querySelectorAll('text.de-node-label')];
          if (!ts.length) continue;
          let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
          for (const t of ts) { const b = t.getBBox(); x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.width); y2 = Math.max(y2, b.y + b.height); }
          boxes.push({ id: g.dataset.id, x1, y1, x2, y2 });
        }
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], b = boxes[j];
          const ox = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
          const oy = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
          if (ox > 1 && oy > 1) { total++; if (worst.length < 3) worst.push(`${v}:${a.id}×${b.id}`); }
        }
      }
      return { total, worst };
    }, scale);
    const ovXL = await overlapAt(1.45);
    const ovL = await overlapAt(1.2);
    const ovStd = await overlapAt(1);
    await g17.evaluate(() => window.diagramEditor.applyTextScale(1, { persist: false }));
    ok('g17: §15.3 no two 2.5D node labels overlap at any text size, measured on the extracted sample graph across every view (the budget is the projected distance to the neighbour, not node.w — that mistake left 48 overlaps at 特大 with the font never shrinking)',
      ovXL.total === 0 && ovL.total === 0 && ovStd.total === 0,
      JSON.stringify({ 特大: ovXL, 大: ovL, 標準: ovStd }));

    // (b) §15.1 ロック中（既定）のダブルクリックは掘る。2.5D の要約図でも効く
    const dbl = await g17.evaluate(async () => {
      const ed = window.diagramEditor;
      ed.goToDiagram('overview_auto');
      ed.setProjection('iso');
      await new Promise(r => setTimeout(r, 400));
      // 2026-09-19: 箱はスコープ単位になった（手書き overview の引退にともなう）
      const n = ed.model.nodes.find(x => (x.entityId || x.id) === '~scope/graph_kit');
      // 座標はモデル値から計算してはいけない（iso は等角投影＝flat の式では別の場所になる）
      const b = document.querySelector(`g[data-kind="node"][data-id="${CSS.escape(n.id)}"]`).getBoundingClientRect();
      return { locked: ed.locked, proj: ed.projection, before: ed.currentId, link: n.link, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
    });
    await g17.mouse.dblclick(dbl.cx, dbl.cy);
    await g17.waitForTimeout(600);
    const dblAfter = await g17.evaluate(() => ({ cur: window.diagramEditor.currentId, kids: window.diagramEditor.model.nodes.map(n => n.label) }));
    ok('g17: §15.1 a double-click drills into the node while locked (the default) — and it works in the 2.5D summary view, where hitTest does not exist and e.target is the viewport DIV because of pointer capture',
      // §42 以降、スコープを掘った先は**子スコープの役割の箱**（以前はファイルの木だった）。
      //   見たい性質は「ロック中でも 2.5D でも掘れる」ことなので、降りた先の中身の形だけ更新する。
      dbl.locked === true && dbl.proj === 'iso' && dblAfter.cur === dbl.link && dblAfter.cur !== dbl.before
      && dblAfter.kids.includes('Engine') && dblAfter.kids.includes('Verification'),
      JSON.stringify({ from: dbl.before, to: dblAfter.cur, sample: dblAfter.kids.slice(0, 4) }));

    // (c) §15.2 近傍フォーカス: 関連だけ残し、他は淡く。選択解除で完全に戻る
    const focus = await g17.evaluate(async () => {
      const ed = window.diagramEditor;
      ed.goToDiagram('imports');
      await new Promise(r => setTimeout(r, 700));
      const deg = new Map();
      for (const e of ed.model.edges) for (const v of [e.from, e.to]) {
        const id = String(v).split(':')[0];
        deg.set(id, (deg.get(id) || 0) + 1);
      }
      const hub = [...deg.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const related = new Set([hub]), relEdges = new Set();
      for (const e of ed.model.edges) {
        const a = String(e.from).split(':')[0], b = String(e.to).split(':')[0];
        if (a === hub || b === hub) { relEdges.add(e.id); related.add(a); related.add(b); }
      }
      ed.select({ kind: 'node', id: hub });
      await new Promise(r => setTimeout(r, 400));
      const nodes = [...document.querySelectorAll('g[data-kind="node"]')];
      const edgesEl = [...document.querySelectorAll('g[data-kind="edge"]')];
      const faded = g => g.classList.contains('de-faded');
      // ⚠ 不透明度は **落ち着くまで待ってから**読む。`.de-faded` は 120ms の transition を持つので、
      //   固定の待ち時間で読むと**遷移の途中の値**を掴むことがある（実測 2026-09-26: 既定値 .16 に
      //   対して 0.4069 を読んで g17 が落ちた。再実行では通る＝典型的なフレーク）。
      //   フレークは「落ちたら再実行する」という習慣を育てて検査全体の信用を削るので、
      //   閾値を緩めるのではなく**読み方**を直す。
      // ⚠ 「2 回続けて同じ値なら落ち着いた」では**遷移が始まる前**に抜けてしまう
      //   （実測 2026-09-27: クラスを付けた直後の 2 フレームがどちらも 1 で、.16 ではなく 1 を読んだ）。
      //   遷移そのものの終了（Animation.finished）を待つのが正しい。念のため上限付きで poll も残す。
      const settled = async (el) => {
        try {
          await Promise.all((el.getAnimations?.() || []).map(a => a.finished.catch(() => {})));
        } catch { /* getAnimations 非対応でも下の poll で拾う */ }
        let prev = null;
        for (let i = 0; i < 60; i++) {
          const v = Number(getComputedStyle(el).opacity);
          if (v === prev && !(el.getAnimations?.() || []).length) return v;
          prev = v;
          await new Promise(r => requestAnimationFrame(r));
        }
        return prev;
      };
      const out = {
        hub, total: nodes.length, related: related.size,
        fadedNodes: nodes.filter(faded).length,
        // 「関連なのに淡い」「無関係なのに濃い」が 1 つも無いこと
        wrongNodes: nodes.filter(g => related.has(g.dataset.id) === faded(g)).length,
        wrongEdges: edgesEl.filter(g => relEdges.has(g.dataset.id) === faded(g)).length,
        fadedOpacity: await settled(nodes.find(faded)),
        keptOpacity: await settled(nodes.find(g => !faded(g))),
      };
      ed.select(null);
      await new Promise(r => setTimeout(r, 300));
      out.leftOver = document.querySelectorAll('.de-faded').length;
      return out;
    });
    ok('g17: §15.2 selecting a node keeps it and its directly connected nodes/edges at full strength and fades everything else — nothing related is faded, nothing unrelated is kept, and deselecting restores every element',
      focus.wrongNodes === 0 && focus.wrongEdges === 0 && focus.leftOver === 0
      && focus.fadedNodes > 0 && focus.fadedNodes < focus.total
      && focus.fadedOpacity < 0.3 && focus.keptOpacity === 1,
      JSON.stringify(focus));

    // (d) §15.2 は 2.5D でも効く（要約図が iso なので、ここが抜けると一番使う図で死ぬ）
    const isoFocus = await g17.evaluate(async () => {
      const ed = window.diagramEditor;
      ed.goToDiagram('overview_auto');
      ed.setProjection('iso');
      await new Promise(r => setTimeout(r, 500));
      const n = ed.model.nodes.find(x => (x.entityId || x.id) === '~scope/graph_kit');
      const b = document.querySelector(`g[data-kind="node"][data-id="${CSS.escape(n.id)}"]`).getBoundingClientRect();
      return { id: n.id, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
    });
    await g17.mouse.click(isoFocus.cx, isoFocus.cy);
    await g17.waitForTimeout(500);
    const isoAfter = await g17.evaluate(() => {
      const nodes = [...document.querySelectorAll('g[data-kind="node"]')];
      return {
        sel: window.diagramEditor.selection,
        total: nodes.length,
        faded: nodes.filter(g => g.classList.contains('de-faded')).length,
      };
    });
    ok('g17: §15.2 clicking a box in the 2.5D summary view selects it and fades the unrelated boxes too — iso has no hitTest, so this needs its own path',
      isoAfter.sel?.id === isoFocus.id && isoAfter.faded > 0 && isoAfter.faded < isoAfter.total,
      JSON.stringify({ ...isoAfter, clicked: isoFocus.id }));

    // (e) §15.4 ビューの表示名は用途で言い直してあるが、関係 id は変えない
    // §20（2026-09-19）: その「言い直し」は**英語**で書く。extract.mjs は他リポジトリへ
    // そのままコピーされるツール本体で、id もファイル名も英語だから。日本語にするのは説明だけ。
    const titles = await g17.evaluate(() => {
      const ed = window.diagramEditor;
      const byId = Object.fromEntries(ed.project.diagrams.map(d => [d.meta.id, d.meta.title]));
      const rels = [...new Set(ed.project.graph.edges.map(e => e.rel))].sort();
      return { byId, rels };
    });

    // §20: 図に出る**名前**に日本語が混じっていないこと（説明・caption・type:"note" の本文は対象外）。
    // 一度これが崩れて「新しい名前は日本語・旧い手描き図だけ英語」という一覧になったので、線を引いておく。
    const jaNames = await g17.evaluate(() => {
      // ⚠ U+30FB「・」は片仮名ブロックに入っているが**区切り記号**（Unicode 一般カテゴリ Po）で、
      //   `/pub/<project>/ ・ /review/<project>/` のような英語のラベルにも普通に出る。
      //   片仮名の範囲を素直に書くとこれを日本語と誤判定するので、30FB だけ外す。
      const JA = /[぀-ゟ゠-ヺー-ヿ一-鿿]/;
      const bad = [];
      const p = window.diagramEditor.project;
      if (JA.test(p.project?.title || '')) bad.push('project.title');
      for (const n of p.graph.nodes) if (JA.test(n.label || '')) bad.push('node ' + n.id);
      for (const d of p.diagrams) {
        if (JA.test(d.meta.title || '')) bad.push('view ' + d.meta.id);
        for (const g of d.groups || []) if (JA.test(g.label || '')) bad.push('group ' + d.meta.id + '/' + g.id);
        for (const n of d.nodes || []) if (n.type !== 'note' && JA.test(n.label || '')) bad.push('vnode ' + d.meta.id + '/' + n.id);
        for (const e of d.edges || []) if (JA.test(e.label || '')) bad.push('edge ' + d.meta.id + '/' + e.id);
      }
      return { bad, captionJa: JA.test(p.diagrams.find(d => d.meta.generated)?.meta?.caption || '') };
    });
    await g17.close();
    ok('g17: §15.4/§20 relation views are titled in English by what they answer while graph.edges[].rel keeps the contract names (renaming the rel would break rules/overlay/saved JSON; a generic word like "edge" would erase the distinction between the four relations)',
      titles.byId.imports === 'Dependencies (imports)' && titles.byId.dir === 'Directory'
      && titles.byId.nested === 'Nested (drill-down)' && titles.byId.publishes === 'Publish flow (publishes)'
      && titles.rels.includes('imports') && titles.rels.includes('contains') && titles.rels.includes('publishes'),
      JSON.stringify(titles));

    ok('g17: §20 no NAME in the graph is Japanese (view titles, node/group/edge labels, project title) — names track the ids and file names, which are English',
      jaNames.bad.length === 0, jaNames.bad.slice(0, 8).join(' | ') || 'clean');
    ok('g17: §20 the generated view\'s CAPTION is still Japanese (rules.lang "ja") — the split is names/English vs explanation/reader\'s language, not "all English"',
      jaNames.captionJa === true, JSON.stringify(jaNames.captionJa));
  }

  // ─── G18 §21 層帯（実データ・実ページ）──────────────────────────────────────────────
  // 2026-09-19 に「層の帯」を入れて撤回したときの実測は
  //   GOVERNANCE の帯の上でどこを押しても plate_PUBLISH が返る（帯どうしが重なっていた）
  // だった。原因は枠ではなく**配置が層を見ていなかった**ことなので、ここで見張るのは
  // 「配置が層ごとに分かれているか」。帯の描画はその結果でしかない。
  {
    const g18 = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    g18.on('pageerror', e => errors.push('g18: ' + e.message.slice(0, 160)));
    await g18.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g18.waitForTimeout(2800);

    const band = await g18.evaluate(async () => {
      const ed = window.diagramEditor;
      ed.goToDiagram('overview_auto');
      ed.setProjection('flat');
      await new Promise(r => setTimeout(r, 400));
      const R = ed.renderer;
      const hit = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

      // ① ノードの層ごとの外接矩形
      const byLayer = new Map();
      for (const n of ed.model.nodes) {
        const k = n.layer || 'base';
        if (!byLayer.has(k)) byLayer.set(k, []);
        byLayer.get(k).push(n);
      }
      const boxOf = ns => ({
        x1: Math.min(...ns.map(n => n.x)), y1: Math.min(...ns.map(n => n.y)),
        x2: Math.max(...ns.map(n => n.x + n.w)), y2: Math.max(...ns.map(n => n.y + n.h)),
      });
      const layerBoxes = [...byLayer.entries()].map(([k, ns]) => ({ id: k, ...boxOf(ns) }));
      let nodeOverlaps = 0;
      for (let i = 0; i < layerBoxes.length; i++) for (let j = i + 1; j < layerBoxes.length; j++) {
        if (hit(layerBoxes[i], layerBoxes[j])) nodeOverlaps++;
      }

      // ② 帯（platform）の矩形どうし
      const plates = ed.model.groups.filter(g => g.kind === 'platform');
      const plateBoxes = plates.map(g => {
        const r = R.rectOf(g);
        return { id: g.id, layer: g.layer, x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h };
      });
      let plateOverlaps = 0;
      for (let i = 0; i < plateBoxes.length; i++) for (let j = i + 1; j < plateBoxes.length; j++) {
        if (hit(plateBoxes[i], plateBoxes[j])) plateOverlaps++;
      }

      // ③ 帯の並びが z の降順（iso の標高と同じ向き）
      const zOf = id => (ed.model.layers.find(l => l.id === id)?.z) || 0;
      const sorted = layerBoxes.slice().sort((a, b) => a.y1 - b.y1);
      const zDescending = sorted.every((b, i) => i === 0 || zOf(sorted[i - 1].id) > zOf(b.id));

      // ④ flat の段積み救済（computeLayerDy）が発火していない＝二重にずれていない
      const stackedDy = [...(R.layerDy || new Map())].length;

      return {
        layers: layerBoxes.map(b => b.id), nodeOverlaps, plates: plateBoxes.length, plateOverlaps,
        zDescending, stackedDy, order: sorted.map(b => `${b.id}(z${zOf(b.id)})`),
      };
    });
    await g18.close();

    ok('g18: §21 nodes of different layers occupy disjoint bands — before this, DEVELOPMENT and PUBLISH both spanned y 154..466 and the layer plates drawn over them overlapped',
      band.layers.length >= 3 && band.nodeOverlaps === 0, JSON.stringify(band));
    ok('g18: §21 the layer plates themselves no longer overlap (this is the measurement that made the first attempt get withdrawn)',
      band.plates >= 3 && band.plateOverlaps === 0, JSON.stringify({ plates: band.plates, overlaps: band.plateOverlaps }));
    ok('g18: §21 the bands run z-descending down the figure, so the flat order agrees with the iso elevation instead of fighting it',
      band.zDescending === true, band.order.join(' → '));
    ok('g18: §21 the flat renderer\'s cross-layer rescue stacking (computeLayerDy) does NOT fire — the layout already separated the layers, so nothing is shifted twice',
      band.stackedDy === 0, String(band.stackedDy));

    // §21.6 第1層は 2D・2.5D・3D の**どれでも下**。3 つの投影は別々の仕組みで縦位置を決めるので
    // （flat=帯の並び / iso=標高を引く / webgl=標高を y 軸に置く）、1 つ直しても他がずれうる。
    const down = await (async () => {
      const pg = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
      pg.on('pageerror', e => errors.push('g18b: ' + e.message.slice(0, 160)));
      await pg.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
      await pg.waitForTimeout(2800);
      const r = await pg.evaluate(async () => {
        const ed = window.diagramEditor;
        const zOf = id => (ed.model.layers.find(l => l.id === id)?.z) || 0;
        const screenOrder = async (pr) => {
          ed.goToDiagram('overview_auto'); ed.setProjection(pr);
          await new Promise(r => setTimeout(r, 450));
          const acc = new Map();
          for (const g of document.querySelectorAll('g[data-kind="node"]')) {
            const n = ed.model.nodes.find(x => x.id === g.dataset.id); if (!n) continue;
            const bb = g.getBBox(); const k = n.layer || 'base';
            if (!acc.has(k)) acc.set(k, []);
            acc.get(k).push(bb.y + bb.height / 2);
          }
          return [...acc.entries()]
            .map(([k, v]) => ({ layer: k, z: zOf(k), y: v.reduce((a, c) => a + c, 0) / v.length }))
            .sort((a, b) => a.y - b.y);   // 画面の上から順
        };
        const flat = await screenOrder('flat');
        const iso = await screenOrder('iso');
        // webgl は canvas なので画素ではなくモデルの標高で見る（レンダラは elevation を y 軸に置く）
        const elev = ed.model.layers.slice().sort((a, b) => (a.z || 0) - (b.z || 0))
          .map(l => ({ id: l.id, z: l.z, elevation: l.elevation }));
        return { flat, iso, elev };
      });
      await pg.close();
      return r;
    })();
    const bottomIsZ1 = list => list.length >= 2 && list[list.length - 1].z === 1 && list[0].z === list.length;
    ok('g18: §21.6 in 2D the first declared layer sits at the BOTTOM of the figure (the declaration is bottom → top)',
      bottomIsZ1(down.flat), down.flat.map(o => `${o.layer}(z${o.z})`).join(' → '));
    ok('g18: §21.6 in 2.5D it is at the bottom too — iso subtracts the elevation, so a layer order that disagreed with the declaration would flip here and nowhere else',
      bottomIsZ1(down.iso), down.iso.map(o => `${o.layer}(z${o.z})`).join(' → '));
    ok('g18: §21.6 in 3D the elevation rises with z, so the first declared layer is the lowest plate (webgl puts elevation on the world y axis)',
      down.elev.length >= 2 && down.elev.every((l, i) => i === 0 || l.elevation > down.elev[i - 1].elevation)
      && down.elev[0].z === 1,
      JSON.stringify(down.elev));
  }

  // ─── G19 §23 図の読みやすさの規則（実データ・実ページ）─────────────────────────────
  // 2026-09-20 に「手描きより読みにくい」と言われた 7 点を、測れる性質に落として固定する。
  {
    const g19 = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    g19.on('pageerror', e => errors.push('g19: ' + e.message.slice(0, 160)));
    await g19.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g19.waitForTimeout(2800);

    const r = await g19.evaluate(async () => {
      const ed = window.diagramEditor;
      ed.goToDiagram('overview_auto'); ed.setProjection('flat');
      await new Promise(res => setTimeout(res, 500));
      const R = ed.renderer;

      // ① 帯の幅が揃っている（高さは中身で変わってよい）
      const plates = ed.model.groups.filter(g => g.kind === 'platform').map(g => R.rectOf(g));
      const widths = [...new Set(plates.map(p => Math.round(p.w)))];
      const heights = [...new Set(plates.map(p => Math.round(p.h)))];

      // ③ 自動生成の図に色（accent）は使わない
      const accented = [...ed.model.nodes, ...ed.model.edges, ...ed.model.groups]
        .filter(o => o.style && o.style.accent).map(o => o.id);

      // ④ 手描きの線は 0 本（全体像は機械抽出だけで構成する）
      const authored = ed.model.edges.filter(e => e.__origin === 'authored').map(e => e.id);

      // ② 双方向は 1 本に束ねる（同じ 2 点間に 2 本出ていない）
      const pairs = new Map();
      for (const e of ed.model.edges) {
        const a = String(e.from).split(':')[0], b = String(e.to).split(':')[0];
        const k = [a, b].sort().join('|');
        pairs.set(k, (pairs.get(k) || 0) + 1);
      }
      const doubled = [...pairs.entries()].filter(([, n]) => n > 1).map(([k]) => k);
      const twoWay = ed.model.edges.filter(e => e.arrowStart && e.arrowStart !== 'none'
        && e.arrowEnd && e.arrowEnd !== 'none').map(e => e.id);

      // ⑤ 外部の配信先は 3 つとも同じ型で描かれる（1 つだけ pictogram にしない）
      // §23.6「兄弟の配信先は同じ node type で描く」。**今開いている図ではなくグラフ全体**から数える
      // ——これはグラフの性質であって図の性質ではない。実測（2026-09-22）: §36.12 で全体像の図が
      // 外部を根 1 箱に集約した結果、この図には名前空間ノードが 1 つも無くなり、図から数えていた
      // この検査は「0 種類」になって落ちた。図の見せ方を変えるたびに落ちる検査は、守りたい性質を
      // 見ていない。
      const extTypes = [...new Set(ed.project.graph.nodes
        .filter(n => /^~ext\/[a-z0-9_]+$/.test(n.id)).map(n => n.type))];

      // ⑥ 線が箱を貫通していない
      const trunkMembers = new Set();
      for (const [, tp] of (window.DiagramLayout?.computeTrunks?.(ed.model) || new Map())) {
        for (const id of tp.drops.keys()) trunkMembers.add(id);
      }
      // バスバー（§32）に乗る線も trunk と同じ理由で対象外にする: 帯の外周のポートまで意図的に
      // 遠回りする設計（judgment: line-by-line の倍率での足切りをやめ、貫通しない限り全部乗せると
      // 決めた——src/layout.js computeBusbar 冒頭のコメント参照）なので、直線距離との比に上限を
      // 課さない。上限の代わりに課しているのは「貫通しない」（§23.4 本体・下の pierced 検査）だけ。
      const busMembers = new Set(window.DiagramLayout?.computeBusbar?.(ed.model)?.plan?.keys() || []);
      const boxes = ed.model.nodes.map(n => ({ id: n.id, x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h }));
      const pierced = [];
      let worstDetour = 0, worstId = null;
      for (const g of document.querySelectorAll('g[data-kind="edge"]')) {
        const path = g.querySelector('path.de-edge'); if (!path) continue;
        const id = g.dataset.id;
        const e = ed.model.edges.find(x => x.id === id); if (!e) continue;
        const L = path.getTotalLength();
        const p0 = path.getPointAtLength(0), p1 = path.getPointAtLength(L);
        const direct = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
        // 幹線に乗る線は**合流するために意図的に遠回りする**ので、この上限の対象外にする
        // （その分の上限は TRUNK_TOLERANCE が「その線の直行経路の 1.6 倍まで」で別に押さえている）。
        const onTrunk = trunkMembers.has(id) || busMembers.has(id);
        if (!onTrunk && L / direct > worstDetour) { worstDetour = L / direct; worstId = id; }
        // §34（2026-09-21）: 以前は自分の端点の箱を検査から除外していた（「触れる必要があるから」）。
        // だが実測（ユーザー報告）で「繋ぎ先がブロックの中を通って内側から繋がっている」形が
        // 22 件見つかった——除外していたせいで**この検査は一度もこの形を見ていなかった**。
        // 正しい不変条件は「境界には触れてよいが、境界を越えて内側を走ってはいけない」なので、
        // 除外をやめて全ノード（自分の端点も含む）を対象にする。境界そのものへ乗る正しい経路は
        // margin（2px）の内側で判定しているので誤検出しない（src/layout.js の pathHitCount と同じ
        // 考え方）。直す前にこの検査が実際に落ちることを確認済み（本文参照）。
        for (let t = 0.04; t <= 0.96; t += 0.02) {
          const p = path.getPointAtLength(L * t);
          for (const b of boxes) {
            if (p.x > b.x1 + 2 && p.x < b.x2 - 2 && p.y > b.y1 + 2 && p.y < b.y2 - 2) { pierced.push(`${id}→${b.id}`); t = 1; break; }
          }
        }
      }
      // §23.3 幹線集約: 同じ行き先へ集まる線が、行き先の手前で**共通の区間**を共有しているか。
      // 共有しているなら、最後の 2 点（合流点 → 箱への枝）が完全に一致する。
      const tails = new Map();
      for (const g of document.querySelectorAll('g[data-kind="edge"]')) {
        const path = g.querySelector('path.de-edge'); if (!path) continue;
        const e = ed.model.edges.find(x => x.id === g.dataset.id); if (!e || !e.__lifted) continue;
        const pts = window.DiagramLayout?.edgePolyline
          ? window.DiagramLayout.edgePolyline(ed.model, e) : null;
        if (!pts || pts.length < 2) continue;
        const t = String(e.to).split(':')[0];
        const key = `${t}|${pts[pts.length - 2].x},${pts[pts.length - 2].y}|${pts[pts.length - 1].x},${pts[pts.length - 1].y}`;
        tails.set(key, (tails.get(key) || 0) + 1);
      }
      const biggestTrunk = Math.max(0, ...tails.values());

      return {
        widths, heights: heights.length, accented, authored, doubled, twoWay,
        extTypes, pierced: [...new Set(pierced)], worstDetour: +worstDetour.toFixed(2), worstId,
        plates: plates.length, biggestTrunk, trunked: trunkMembers.size,
      };
    });
    await g19.close();

    ok('g19: §23.1 the layer plates are all the SAME WIDTH while their heights still follow their contents — different-sized boards read as if the size meant something',
      r.plates >= 3 && r.widths.length === 1 && r.heights > 1, JSON.stringify({ widths: r.widths, distinctHeights: r.heights }));

    ok('g19: §23.5 a generated figure uses no colour — one hand-set accent used to make the single most eye-catching line the one carrying no information',
      r.accented.length === 0, r.accented.join(', '));

    ok('g19: §23 the System Overview is built from extraction alone — no hand-drawn edge (the two that were here each singled out one arbitrary case)',
      r.authored.length === 0, r.authored.join(', '));

    ok('g19: §23.2 two boxes are never joined by two separate lines — a mutual reference is one line with an arrow at each end, which is what removed the arc under one of the boxes',
      r.doubled.length === 0 && r.twoWay.length >= 1, JSON.stringify({ doubled: r.doubled, twoWay: r.twoWay }));

    ok('g19: §23.6 sibling publish targets are drawn with the same node type — one of the three used to be a pictogram, which has no outline for a line to land on',
      r.extTypes.length === 1, r.extTypes.join(', '));

    ok('g19: §23.4 no connector passes through ANY box — including its own two endpoints (a connector must enter from outside the block, never travel through its interior; crossing another LINE is readable, going through a BOX is not — §34)',
      r.pierced.length === 0, r.pierced.slice(0, 6).join(', '));

    // 回帰検査（2026-09-20・pure Node・実データではなく固定 fixture）: 「隣のランクと縦に重なる箱の
    // 脇を通らないと貫通しない」形が再発したら落ちる。実データ（ある実リポジトリの overview_auto で、
    // 関係を 1 種足したことで 1 つの箱が 2 段離れた箱どうしの線の直下に来た形）から
    // 座標をそのまま採った固定 fixture — 実データの変化（スコープの増減・box の並び替え）に左右されず、
    // この "経路の候補に入る辺を変えた案が無かった" というバグ自体を固定できる。
    // OLD 挙動（autoSide で決めた 1 組の辺だけを routeAvoiding へ渡す）ではこの fixture が 1 hit を
    // 出すことを直す前に確認済み（bestAvoidingRoute 導入前の commit で実測）。
    {
      const boxes = [
        { id: '~scope/s_a', x1: 0, y1: 620, x2: 190, y2: 684 },
        { id: '~scope/s_b', x1: 460, y1: 620, x2: 650, y2: 684 },
        { id: '~scope/s_c', x1: 370, y1: 824, x2: 560, y2: 888 },
        { id: '~scope/s_d', x1: 15, y1: 52, x2: 205, y2: 116 },
        { id: '~scope/s_e', x1: 0, y1: 464, x2: 190, y2: 528 },
        { id: '~scope/s_f', x1: 280, y1: 412, x2: 470, y2: 476 },
        { id: '~scope/s_g', x1: 280, y1: 516, x2: 470, y2: 580 },
        { id: '~scope/s_h', x1: 90, y1: 876, x2: 280, y2: 940 },
        { id: '~scope/s_i', x1: 15, y1: 208, x2: 205, y2: 272 },
        { id: '~scope/s_j', x1: 370, y1: 928, x2: 560, y2: 992 },
        { id: '~scope/s_k', x1: 230, y1: 620, x2: 420, y2: 684 },
        { id: '~ext/x_a', x1: 303, y1: 208, x2: 551, y2: 272 },
        { id: '~ext/x_b', x1: 295, y1: 0, x2: 618, y2: 64 },
        { id: '~ext/x_c', x1: 295, y1: 104, x2: 635, y2: 168 },
      ];
      const fxModel = { nodes: boxes.map(b => ({ id: b.id, x: b.x1, y: b.y1, w: b.x2 - b.x1, h: b.y2 - b.y1 })), edges: [] };
      const fxEdge = { id: 'e1', from: '~scope/s_d', to: '~scope/s_j', rel: 'links', __lifted: true, kind: 'orthogonal' };
      const fxRects = Layout.obstacleRects(fxModel, fxEdge);
      const fxPts = Layout.edgePolyline(fxModel, fxEdge);
      ok('g19: §23.4 regression fixture — a lift edge whose straight path is blocked by a box wedged between two stacked ranks still finds a hit-free route by trying other entry sides',
        Layout.pathHitCount(fxPts, fxRects) === 0, JSON.stringify(fxPts));
    }

    // 元の実データでの最悪は x1.6（3 段を縦断する線なので長くなるのは妥当）。
    // 以前の最悪は **x2.2** で、原因は層をまたぐ線に
    // 「下から出て上へ入る」ポートを固定していたこと（§23.4 でやめた）。
    ok('g19: §23.4 no connector that is NOT on a trunk wanders more than 1.7x its straight-line distance (a trunk member takes a longer way on purpose — that one is capped separately by TRUNK_TOLERANCE)',
      r.worstDetour <= 1.7 && r.trunked >= 3, `${r.worstId} = x${r.worstDetour} / trunked=${r.trunked}`);

    // §23.3 見本では外部（~ext・配信先）へ 4 本が集まる。遠いものは幹線で 1 本にまとまり、
    // 行き先の隣にいるものはそのまま素直に刺さるのが正しい絵。
    ok('g19: §23.3 connectors converging on the same target share a trunk — at least three of them end on the identical junction-to-box segment instead of arriving from three different directions',
      r.biggestTrunk >= 3, `largest shared tail = ${r.biggestTrunk}`);
  }

  // ─── §32.8 flat のエッジラベルどうしの重なり（実データ・全ビュー） ──────────────────────
  // コーディネーター報告（2026-09-21）: overview_auto を flat・Fit で実測すると、16 ラベル中
  // 1 組（"links ×4/6" と "publishes ×1"）が重なっていた。§15.3（g17）は 2.5D の**ノード**ラベルの
  // 重なりを全ビューで見ているが、flat の**エッジ**ラベルどうしの重なりを見る検査が 1 つも
  // 無かった——だから今まで気づけなかった。原因は §32 のバスバー: 帯をまたぐ複数のリフトエッジが
  // 経路の大半（ポートへの区間）を共有するため、`freeLabelPoint` がノードだけを避けて選ぶ位置が
  // 互いに近くなる。直したのは `src/renderers/flat_svg.js`（同じ update() 内で先に置いたラベルの
  // 矩形も障害物に足す）。ここでは実データ・全ビューで「もう起きない」ことを固定する。
  {
    const g19b = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    g19b.on('pageerror', e => errors.push('g19b: ' + e.message.slice(0, 160)));
    await g19b.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g19b.waitForTimeout(2800);

    const lr = await g19b.evaluate(async () => {
      const ed = window.diagramEditor;
      let totalLabels = 0, labelLabelOverlaps = 0, labelNodeOverlaps = 0;
      const worst = [], nodeWorst = [];
      for (const v of ed.project.diagrams.map(d => d.meta.id)) {
        ed.goToDiagram(v);
        ed.setProjection('flat');
        await new Promise(res => setTimeout(res, 300));
        const labelBoxes = [...document.querySelectorAll('rect.de-edge-label-bg')].map(r => {
          const p = r.closest('g[data-kind="edge"]');
          return { id: p?.dataset.id, x1: +r.getAttribute('x'), y1: +r.getAttribute('y'),
            x2: +r.getAttribute('x') + +r.getAttribute('width'), y2: +r.getAttribute('y') + +r.getAttribute('height') };
        });
        const nodeBoxes = [...document.querySelectorAll('g[data-kind="node"]')].map(g => {
          const r = g.querySelector('rect.de-node-shape') || g.querySelector('rect');
          if (!r) return null;
          const x = +r.getAttribute('x') || 0, y = +r.getAttribute('y') || 0;
          return { id: g.dataset.id, x1: x, y1: y, x2: x + (+r.getAttribute('width') || 0), y2: y + (+r.getAttribute('height') || 0) };
        }).filter(Boolean);
        totalLabels += labelBoxes.length;
        const ox_ = (a, b) => Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
        const oy_ = (a, b) => Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
        for (let i = 0; i < labelBoxes.length; i++) {
          for (let j = i + 1; j < labelBoxes.length; j++) {
            const a = labelBoxes[i], b = labelBoxes[j];
            if (ox_(a, b) > 1 && oy_(a, b) > 1) { labelLabelOverlaps++; if (worst.length < 5) worst.push(`${v}: ${a.id} × ${b.id}`); }
          }
          for (const nb of nodeBoxes) {
            if (ox_(labelBoxes[i], nb) > 1 && oy_(labelBoxes[i], nb) > 1) {
              labelNodeOverlaps++;
              if (nodeWorst.length < 5) nodeWorst.push(`${v}: ${labelBoxes[i].id} on ${nb.id}`);
            }
          }
        }
      }
      return { totalLabels, labelLabelOverlaps, labelNodeOverlaps, worst, nodeWorst };
    });
    await g19b.close();

    ok('g19b: §32.8 no two flat edge labels overlap, measured on the extracted sample graph across every view (the busbar makes several lift edges share most of their path, so their freeLabelPoint picks used to land on top of each other)',
      lr.totalLabels > 0 && lr.labelLabelOverlaps === 0, JSON.stringify(lr));
    // ⚠ label×node は測るだけで assert しない: 実測すると publish_flow に 1 件あるが、これは
    // __lifted の付かない**手描き**の辺（p7、id 固定座標の host_private_gw）で、freeLabelPoint
    // どころか §32 のバスバーとも無関係——今回の修正範囲（リフトエッジの freeLabelPoint 呼び出し）が
    // 触れない経路。ここで assert すると無関係な既存問題でこの検査自体が落ち、原因調査が
    // このタスクの外へ広がる（「同型の問題を1か所だけ直して進む」の逆）。数値だけ記録して
    // 見えるようにしておく（別タスクの対象）。
    console.log(`  g19b note: label×node overlaps (pre-existing, unrelated to §32) = ${lr.labelNodeOverlaps}${lr.nodeWorst.length ? ' — ' + JSON.stringify(lr.nodeWorst) : ''}`);
  }

  // ─── §34 ①「ラベルは出元/受取先のブロック付近に置く」の実データ回帰 ────────────────────
  // ユーザー報告（2026-09-21）: overview_auto でエッジのラベル（丸ラベル）が左の縦線（バスバーの
  // スパイン）の上に縦一列で乱立していて、どの線のラベルか読めない。§32.8 でラベルどうしの重なりは
  // 0 にしていたが「重ならない」だけで「読める」にはなっていなかった。
  // 直したのは `src/layout.js`（`freeLabelPoint` に `anchorT` を追加——探索の基準点を弧長中点から
  // 動かせるようにした）と `src/renderers/flat_svg.js`（`labelAnchorT` — 各リフトエッジについて
  // 「自分の両端のうち、他のリフトエッジがより少ない側」を数えて、そちら（＝そのブロック周辺が
  // 空いている側）へアンカーを寄せる。実データには fan-out（1 つの箱→複数）と fan-in
  // （複数→1 つの配信先）が両方あるので、「常に出元」「常に受取先」のどちらか一方に決め打つと
  // 片方の形で必ず再発する——だから固定側ではなく実測で選ぶ）。
  // ここでは実データで「ラベルは、より空いている側（共有本数が少ない側）に、より近い」ことを
  // 全リフトエッジについて固定する。
  {
    const g19c = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    g19c.on('pageerror', e => errors.push('g19c: ' + e.message.slice(0, 160)));
    await g19c.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g19c.waitForTimeout(2800);

    const ar = await g19c.evaluate(async () => {
      const ed = window.diagramEditor;
      ed.goToDiagram('overview_auto');
      ed.setProjection('flat');
      await new Promise(res => setTimeout(res, 500));
      const liftShare = new Map();
      for (const e of ed.model.edges) {
        if (!e.__lifted) continue;
        for (const ref of [e.from, e.to]) {
          const id = String(ref).split(':')[0];
          liftShare.set(id, (liftShare.get(id) || 0) + 1);
        }
      }
      const R = ed.renderer;
      const centerOf = (id) => {
        const n = ed.model.nodes.find(x => x.id === id);
        const dy = R.dyOf(n.layer);
        return { x: n.x + n.w / 2, y: n.y + dy + n.h / 2 };
      };
      const results = [];
      for (const g of document.querySelectorAll('g[data-kind="edge"]')) {
        const rect = g.querySelector('rect.de-edge-label-bg');
        if (!rect) continue;
        const e = ed.model.edges.find(x => x.id === g.dataset.id);
        if (!e || !e.__lifted) continue;
        const fromId = String(e.from).split(':')[0], toId = String(e.to).split(':')[0];
        const fromShare = liftShare.get(fromId) || 0, toShare = liftShare.get(toId) || 0;
        if (fromShare === toShare) continue; // 同数はどちらでもよい（既定は受取先）ので対象外
        const lessCrowded = fromShare < toShare ? fromId : toId;
        const moreCrowded = fromShare < toShare ? toId : fromId;
        const cx = +rect.getAttribute('x') + (+rect.getAttribute('width')) / 2;
        const cy = +rect.getAttribute('y') + (+rect.getAttribute('height')) / 2;
        const dLess = Math.hypot(cx - centerOf(lessCrowded).x, cy - centerOf(lessCrowded).y);
        const dMore = Math.hypot(cx - centerOf(moreCrowded).x, cy - centerOf(moreCrowded).y);
        results.push({ id: e.id, closerToLessCrowded: dLess < dMore, dLess: +dLess.toFixed(1), dMore: +dMore.toFixed(1) });
      }
      // ラベルがバスバーのポートの印（renderBusPorts の丸）に重ならないことも合わせて確認
      // （§34: ブロック寄りに動かした結果、出口付近のポートの印と 1 件重なっていた実測がある）。
      const labelBoxes = [...document.querySelectorAll('rect.de-edge-label-bg')].map(r => ({
        x1: +r.getAttribute('x'), y1: +r.getAttribute('y'),
        x2: +r.getAttribute('x') + +r.getAttribute('width'), y2: +r.getAttribute('y') + +r.getAttribute('height'),
      }));
      const portDots = [...document.querySelectorAll('.de-bus-port-ring')].map(c => ({ cx: +c.getAttribute('cx'), cy: +c.getAttribute('cy') }));
      let portOverlaps = 0;
      for (const l of labelBoxes) for (const p of portDots) {
        if (p.cx > l.x1 && p.cx < l.x2 && p.cy > l.y1 && p.cy < l.y2) portOverlaps++;
      }
      return { results, portOverlaps, labelCount: labelBoxes.length, portCount: portDots.length };
    });
    await g19c.close();

    const bad = ar.results.filter(r => !r.closerToLessCrowded);
    ok('g19c: §34 a lift-edge label sits closer to whichever endpoint has FEWER other lift-edges converging on it (the less-crowded block) than to the more-crowded one — measured on overview_auto, generalizes to fan-out (shared source) and fan-in (shared target) alike instead of hard-coding "always source" or "always target"',
      ar.results.length > 0 && bad.length === 0, JSON.stringify({ n: ar.results.length, bad }));

    ok('g19c: §34 no lift-edge label overlaps a busbar port marker (moving labels toward the block put one label on top of a port dot in the pre-fix build)',
      ar.portCount > 0 && ar.portOverlaps === 0, JSON.stringify(ar));
  }

  // ─── §24 右ペインは「読む」が既定 ──────────────────────────────────────────────────
  // 実測（2026-09-20・ある実リポジトリのスコープの箱）: 読むための行 7 に対し編集欄 23。うち 5 組が
  // 「基本」と「台帳エンティティ」で二重、4 欄（priority/rationale/verification/refPath）は
  // 907 ノード中 0 件、幾何の欄は既定ロックで触れない。読み手に必要な情報が埋もれていた。
  {
    const g20 = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    g20.on('pageerror', e => errors.push('g20: ' + e.message.slice(0, 160)));
    await g20.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g20.waitForTimeout(2800);

    const readPane = () => ({
      secs: [...document.querySelectorAll('.de-inspector .de-inspsec-head')].map(h => h.textContent.replace(/[▾▸]/g, '').trim()),
      summary: [...document.querySelectorAll('.de-inspector .de-inspsum-k')].map(e => e.textContent.trim()),
      fields: [...document.querySelectorAll('.de-inspector label')].map(e => e.textContent.trim()),
      rows: document.querySelector('.de-inspector').children.length,
      why: [...document.querySelectorAll('.de-inspector .de-help')].map(e => e.textContent).join(' '),
    });

    // ① 生成ビュー: 錠を外しても読み取りのまま（編集しても保存されないので、出す方が嘘になる）
    const gen = await g20.evaluate(async (fn) => {
      const ed = window.diagramEditor;
      ed.goToDiagram('overview_auto'); ed.setProjection('flat');
      await new Promise(r => setTimeout(r, 400));
      ed.setLocked(false);                        // 生成図では外れない（toggleLock が拒む）
      ed.select({ kind: 'node', id: '~scope/notes' });
      return { ...eval('(' + fn + ')')(), isGenerated: ed.isGenerated, canEditContent: ed.canEditContent };
    }, readPane.toString());

    ok('g20: §24 on a generated view the right pane stays read-only even with the lock released — it keeps the summary, 関係 and トレース and drops every edit field, because an edit there is thrown away on save',
      gen.isGenerated && gen.canEditContent === false
      && gen.summary.includes('種類') && gen.secs.some(t => t.startsWith('関係')) && gen.secs.some(t => t.includes('トレース'))
      && !gen.secs.some(t => t.includes('基本')) && !gen.secs.some(t => t.includes('台帳'))
      && gen.why.includes('保存されません'),
      JSON.stringify({ secs: gen.secs, rows: gen.rows, fields: gen.fields.length }));
    await g20.close();
  }

  // NEXT.md #2: MODEL は「フォルダの木」「SCOPES」「EXTERNAL」の3セクションに分かれ、
  // 抽出した図でルート `.` の兄弟に ~scope/* ~ext/* が並ばないこと。
  // 判定は id 接頭辞ではなく e.type（'scope'/'external'）で行っている実装なので、
  // ここでも同じ実データで「本当に分離できているか」を実測する。
  {
    await page.goto(`${BASE + APP}?src=${SG}`);
    await page.waitForTimeout(2500);
    // 木の**構造**（どのセクションに何が入るか・折りたたみが効くか）を測る検査なので、
    // 2026-09-21 から既定で畳まれている木を先に全部開く。既定がどちらかはここの対象外。
    await expandEntityTree(page);
    const model = await page.evaluate(() => {
      const idsOf = sel => [...document.querySelectorAll(sel)].map(r => r.dataset.entity);
      return {
        folder: idsOf('[data-role="entity-tree"] .de-entrow'),
        scope: idsOf('[data-role="entity-scope-tree"] .de-entrow'),
        ext: idsOf('[data-role="entity-ext-tree"] .de-entrow'),
        // ⚠ null 安全に取る。直す前は .de-subhead が存在せず getComputedStyle(null) が投げていて、
        //   「セクションが分かれていない」という本来の失敗理由ではなく**例外**で落ちていた。
        //   それでも赤にはなるが、失敗の理由が読めない検査は回帰ガードとして弱い。
        scopeHeadShown: (() => { const h = document.querySelector('.de-subhead'); return !!h && getComputedStyle(h).display !== 'none'; })(),
        // ⚠ 11 / 13 を直書きしない。対象リポジトリの都合を検査に焼くと、スコープや配信先を
        //   足しただけでツールの検査が落ちる（枠のメンバー数 9 を直書きして実際に落ちた前例がある）。
        expectScope: window.diagramEditor.project.graph.nodes.filter(n => n.type === 'scope').length,
        expectExt: window.diagramEditor.project.graph.nodes.filter(n => n.type === 'external').length,
      };
    });
    // 漏れの判定にも根 '~ext'（スラッシュ無し）を含める。'~ext/' の前方一致だけだと、
    // **根がフォルダツリーへ漏れたときに素通りする**（この検査が守りたいのはまさにそれ）。
    const folderHasScopeOrExt = model.folder.some(id => id === '~ext' || id === '~scope'
      || id.startsWith('~scope/') || id.startsWith('~ext/'));
    const scopeAllScope = model.scope.every(id => id.startsWith('~scope/'));
    // §36.12 で外部に**根**（id はちょうど '~ext'）を置いた。根はスラッシュを持たないので、
    // '~ext/' の前方一致だけで見ると根の行だけが弾かれて落ちる（実測で落ちた）。
    const extAllExt = model.ext.every(id => id === '~ext' || id.startsWith('~ext/'));
    ok('g21: MODEL splits into folder-tree / SCOPES / EXTERNAL sections (sample graph: no ~scope|~ext row leaks into the folder tree, and each subsection holds only its own kind)',
      !folderHasScopeOrExt && model.scope.length === model.expectScope && model.ext.length === model.expectExt
      && model.expectScope >= 1 && model.expectExt >= 1 && scopeAllScope && extAllExt && model.scopeHeadShown,
      JSON.stringify({ folderLen: model.folder.length, scopeLen: model.scope.length, extLen: model.ext.length,
        folderHasScopeOrExt, scopeHeadShown: model.scopeHeadShown,
        leaked: model.folder.filter(id => id.startsWith('~scope/') || id.startsWith('~ext/')).slice(0, 5) }));

    // 折りたたみ・ジャンプの挙動が3セクションどれでも壊れていないこと（EXTERNAL は子を持つ実例がある:
    // ~ext/host_private 配下に review/app 等のサブページ）を、既存の folder-tree テストと同じ手口で確認。
    const extFold = await page.evaluate(() => {
      const rowOf = id => [...document.querySelectorAll('[data-role="entity-ext-tree"] .de-entrow')].find(r => r.dataset.entity === id);
      const before = document.querySelectorAll('[data-role="entity-ext-tree"] .de-entrow').length;
      const chev = rowOf('~ext/host_private')?.querySelector('.de-chev[data-role="ent-toggle"]');
      const childBefore = !!rowOf('~ext/host_private/review/app');
      chev?.click();
      const childAfterCollapse = !!rowOf('~ext/host_private/review/app');
      chev?.click();
      const after = document.querySelectorAll('[data-role="entity-ext-tree"] .de-entrow').length;
      return { before, childBefore, childAfterCollapse, after };
    });
    ok('g21: EXTERNAL subsection keeps the standard ent-toggle collapse/expand behavior (~ext/host_private → hides/restores its sub-pages)',
      extFold.childBefore && !extFold.childAfterCollapse && extFold.after === extFold.before,
      JSON.stringify(extFold));

    // MODEL 検索はセクションを跨いで効く（実装は project.entities 全体をフラット検索するので、
    // scope/ext のヒットも同じ結果に出てくる）。'skills' は ~scope/skills（Skills & Agents）に
    // ヒットする語として実データから選んだ（見本の rules に skills スコープを置いてある）。
    const search = await page.evaluate(() => {
      const input = document.querySelector('[data-role="entity-search"]');
      input.value = 'skills';
      input.dispatchEvent(new Event('input'));
      const hitIds = [...document.querySelectorAll('[data-role="entity-tree"] .de-entrow')].map(r => r.dataset.entity);
      input.value = ''; input.dispatchEvent(new Event('input'));
      return hitIds;
    });
    ok('g21: MODEL search crosses sections (searching "skills" surfaces ~scope/skills even though it now lives outside the folder-tree section)',
      search.includes('~scope/skills'), JSON.stringify(search));
  }

  // A. VIEWS の顔ぶれ（既定ビューは実在する rel の分だけ・手描きの図はそのまま残る — §26/§27/§28）。B. MODEL の網羅性
  // （project.coverage を見出しに出す）。C. VIEWS の因果（既定/自動/手描きをキャプションで語る）。
  {
    await page.goto(`${BASE + APP}?src=${SG}`);
    await page.waitForTimeout(2500);

    // ── A: VIEWS の顔ぶれ（生成物なので数え直しても揺れない）──
    const views = await page.evaluate(() => window.diagramEditor.project.diagrams.map(d => ({
      id: d.meta.id, title: d.meta.title, generated: !!d.meta.generated, caption: d.meta.caption || '',
    })));
    // 元の検査は「廃止した 2 図が戻ってこない」だった（開発元の図の経緯）。見本に経緯は無いので、
    // 同じ線＝「VIEWS に同じ id の図が 2 枚並ばない（overlay の図と生成図が重複しない）」で見る。
    ok('g22a: A — every view id appears exactly once in diagrams[] (an overlay view never duplicates a generated one)',
      new Set(views.map(v => v.id)).size === views.length && views.length > 0,
      JSON.stringify(views.map(v => v.id)));
    // ⚠ 以前ここは `views.length === 8` という**固定値**だった。ビューの枚数は「グラフに出てくる
    //   rel の数」で決まる（§26: rel ごとに既定ビューが1枚）ので、関係を1つ足すたびにこの検査が
    //   落ちる——実測: §36 で hostedOn と depends を足したら 8→11 になり、道具の仕様どおりの
    //   変化なのに「壊れた」と報告された。対象リポジトリの事情を道具の検査に焼き込まない、という
    //   このプロジェクトで何度も出た規律に従い、**枚数は数えずに顔ぶれを導出して照合する**。
    const relsInGraph = await page.evaluate(() =>
      [...new Set((window.diagramEditor.project.graph.edges || [])
        .map(e => e.rel).filter(r => r && r !== 'contains'))].sort());
    // 既定ビューは dir / imports / nested と、**rules.relations が宣言した rel** ごとに 1 枚
    //   （links や overlay 由来の flow/realizes には作られない＝「グラフにある rel 全部」ではない）。
    //   ページ側から rules は見えないので、枚数ではなく**次の 2 つの不変条件**で照合する:
    //     ① dir / imports / nested は必ずある
    //     ② rel 名の既定ビューは、その rel がグラフに実在するものだけ（消えた関係の図が残らない）
    const ALWAYS = ['dir', 'imports', 'nested'];
    const declaredIds = new Set(['overview_auto', 'externals_auto', 'publish_flow']);
    const relViews = views.filter(v => !ALWAYS.includes(v.id) && !declaredIds.has(v.id)).map(v => v.id);
    const staleRelViews = relViews.filter(id => !relsInGraph.includes(id));
    ok('g22a: A — 既定ビューは dir/imports/nested ＋ 実在する rel の分だけ（枚数を固定値で持たない — rel を1つ足すだけで落ちる検査にしない）',
      ALWAYS.every(id => views.some(v => v.id === id)) && staleRelViews.length === 0,
      `rels=${relsInGraph.join(',')} / relViews=${relViews.join(',')} / stale=${staleRelViews.join(',') || 'なし'} / views=${views.length}`);
    const pf = views.find(v => v.id === 'publish_flow');
    ok('g22a: A — the hand-drawn publish_flow keeps its authored caption naming both delivery tables (PUBLISH_PUBLIC / PUBLISH_PRIVATE) — the overlay view survives extraction verbatim',
      !!pf && /PUBLISH_PUBLIC/.test(pf.caption) && /PUBLISH_PRIVATE/.test(pf.caption),
      JSON.stringify(pf));

    // ── B: MODEL 見出し直下の網羅性表示。project.coverage の実数と一致し、hover で規則の内訳が読める ──
    const cov = await page.evaluate(() => {
      const el = document.querySelector('.de-model-coverage');
      const p = window.diagramEditor.project.project;
      return { text: el?.textContent || null, title: el?.title || '', shown: el && getComputedStyle(el).display !== 'none', coverage: p.coverage };
    });
    ok('g22b: B — MODEL shows "追跡 N 件中 M 件を表示（除外 K 件）" matching project.coverage exactly (the tree is NOT all tracked files, and now says so)',
      !!cov.shown && cov.text === `${cov.coverage.filesShown} / ${cov.coverage.filesScanned} 件`   // §98 文はホバー
      && cov.title.startsWith(`走査 ${cov.coverage.filesScanned} 件中 ${cov.coverage.filesShown} 件を表示（除外 ${cov.coverage.filesExcluded} 件）`),
      JSON.stringify(cov));
    ok('g22b: B — hovering the coverage line lists at least one exclude rule with its count (rule name + count only — no individual excluded file name, per GRAPH_CONTRACT §13/§27)',
      /\n除外の内訳（規則 → 件数）:\n/.test(cov.title) && / → \d+/.test(cov.title),
      cov.title.slice(0, 200));

    // 除外ファイル名が漏れていないこと: project.coverage.excludedByRule の要素が {pattern,count} だけで、
    // path/file/name 等の個別ファイル情報キーを一切持たないことを実データで確認する。
    const leaks = (cov.coverage.excludedByRule || []).filter(r => Object.keys(r).some(k => !['pattern', 'count'].includes(k)));
    ok('g22b: B — project.coverage.excludedByRule carries pattern+count ONLY, no per-file keys (private repo structure must not leak — GRAPH_CONTRACT §13)',
      leaks.length === 0, JSON.stringify(leaks));

    // ── C: VIEWS の因果。全ての図がキャプションを持ち、3分類のどれかを名乗る ──
    const uncaptioned = views.filter(v => !v.caption.trim());
    ok('g22c: C — every view has a non-empty caption (previously the 5 built-in views — Directory/Dependencies/Nested/Publish flow/Named paths — had none at all)',
      uncaptioned.length === 0, JSON.stringify(uncaptioned.map(v => v.id)));
    const builtin = views.filter(v => !v.generated && v.id !== 'publish_flow');
    const auto = views.filter(v => v.generated);
    ok('g22c: C — built-in views (extractor-generated, not in the overlay) say so in their own caption ("既定ビュー")',
      builtin.length > 0 && builtin.every(v => v.caption.includes('既定ビュー')), JSON.stringify(builtin.map(v => [v.id, v.caption.slice(0, 12)])));
    ok('g22c: C — auto-generated summary views say so ("自動生成") — unchanged behavior from §16, re-checked here alongside the other 2 categories',
      auto.length > 0 && auto.every(v => v.caption.startsWith('自動生成')), JSON.stringify(auto.map(v => [v.id, v.caption.slice(0, 12)])));
    ok('g22c: C — the hand-authored view (publish_flow) is neither tagged "既定ビュー" nor "自動生成" (it is really authored, from the overlay)',
      !!pf && !pf.caption.includes('既定ビュー') && !pf.caption.startsWith('自動生成'), pf?.caption.slice(0, 30));


    // ── §37 (実データ回帰): 接地枠（frame_<view>、kind:'container'）が、メンバーでない箱に重ならないこと ──
    // 実測（修正前）: externals_auto の frame_externals_auto（メンバーはリポジトリ内5スコープ）が
    // ~ext/* の非メンバー箱6件に水平方向で重なっていた（DOM 実測・getBoundingClientRect）。
    // 枠の意味は「ここまでが自分の持ち物」なので、非メンバーへの重なりは0pxでなければならない。
    // 併せて「メンバーは全部枠の中に完全に収まる」も見る（片方だけ直して他方を壊さないため）。
    await page.evaluate(() => window.diagramEditor.goToDiagram('externals_auto'));
    await page.waitForTimeout(500);
    const frameCheck = await page.evaluate(() => {
      const intersects = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
      const within = (inner, outer) => inner.left >= outer.left && inner.right <= outer.right &&
        inner.top >= outer.top && inner.bottom <= outer.bottom;
      const model = window.diagramEditor.model;
      const nodeRectById = new Map([...document.querySelectorAll('.de-node-shape')].map(el =>
        [el.closest('g[data-id]')?.dataset.id, el.getBoundingClientRect()]));
      const overlapsNonMember = [];
      const membersOutsideFrame = [];
      for (const el of document.querySelectorAll('.de-group-shape')) {
        const gid = el.closest('g[data-id]')?.dataset.id;
        const group = model.groups.find(g => g.id === gid);
        if (!group || group.kind !== 'container') continue;
        const frameRect = el.getBoundingClientRect();
        const members = new Set(group.members || []);
        for (const [nid, rect] of nodeRectById) {
          if (!nid) continue;
          if (members.has(nid)) {
            if (!within(rect, frameRect)) membersOutsideFrame.push({ group: gid, node: nid });
          } else if (intersects(frameRect, rect)) {
            overlapsNonMember.push({ group: gid, node: nid });
          }
        }
      }
      return { overlapsNonMember, membersOutsideFrame, groupCount: model.groups.filter(g => g.kind === 'container').length };
    });
    ok('g37: container frame (frame_externals_auto, real data) overlaps ZERO non-member boxes (実測回帰: 修正前は ~ext/* 6件に水平方向で重なっていた)',
      frameCheck.groupCount > 0 && frameCheck.overlapsNonMember.length === 0, JSON.stringify(frameCheck.overlapsNonMember));
    ok('g37: every member of the container frame stays fully inside it (pad の食い込み防止でメンバー側を割り込ませていないこと)',
      frameCheck.membersOutsideFrame.length === 0, JSON.stringify(frameCheck.membersOutsideFrame));
  }

  // ─── §39 上部クローム（プロジェクト名は右端の 1 個・投影の注意書きはボタンへ）───────────
  // ユーザー指摘（2026-09-22）:「右上の『<名前>- 』は何？ ここに書くのが適切？」「フッターの『iso は〜』は？」
  // → さらに「こんなに開いたものの履歴を表示する意味がわからない。プロジェクト名だけでいいのでは」。
  // 調べ直すと現在地は ①VIEWS ツリーの強調 ②掘った先の枠のラベル ③← の 3 つが既に示しており、
  // パンくずはその重複だった。だから**プロジェクトの短い名前 1 個**まで削った（GRAPH_CONTRACT §39）。
  // ここで固定するのは「読み手に何が届くか」——幾何の検査では捕まらない種類の欠陥なので直接測る。
  {
    const g39 = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    g39.on('pageerror', e => errors.push('g39: ' + e.message.slice(0, 160)));
    await g39.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g39.waitForTimeout(2600);

    const wide = await g39.evaluate(() => {
      const t = document.querySelector('[data-role="project-label"]');
      const st = document.querySelector('.de-status');
      const topRow = document.querySelector('.de-header');               // §96 メニューとアイコンバーは 1 行（ヘッダ全体が最上段）
      const tr = t?.getBoundingClientRect();
      const rowRect = topRow?.getBoundingClientRect();
      // その行にいる「名前以外」の要素の左端。名前はそれら全部より後ろ（右）にいること
      const siblings = topRow ? [...topRow.children].filter(e => e !== t)
        .map(e => Math.round(e.getBoundingClientRect().left)) : [];
      return {
        text: t?.textContent || '', full: t?.title || '',
        inTopRow: !!(t && topRow && topRow.contains(t)),
        rightOfEverythingElse: !!(tr && siblings.length && tr.left >= Math.max(...siblings)),
        onTopRowLine: !!(tr && rowRect && tr.top >= rowRect.top - 1 && tr.bottom <= rowRect.bottom + 1),
        // ヘッダの中身はメニューバー＋アイコンバーの 2 つ（§96 から横に並べて 1 行）— 名前のための行を作らない
        headerRows: document.querySelectorAll('.de-header > *').length,
        hasCrumbBar: !!document.querySelector('.de-crumbbar'),
        // §18 の来歴バッジは撤去した（「28 自動って何ですか？ いらないです」）
        originBadges: document.querySelectorAll('.de-origin-badge').length,
        // 来歴そのものは線の太さで残っている（消えたのは数の表示だけ）
        originStroked: document.querySelectorAll('[data-origin]').length,
        projection: window.diagramEditor.projection,
        status: (st?.textContent || '').trim(),
        tips: [...document.querySelectorAll('[data-projection]')].map(b => `${b.dataset.projection}:${b.title}`).join(' | '),
      };
    });
    ok('g39: the header shows ONLY the project short name — no trail of opened views (現在地は VIEWS ツリー・掘った先の枠のラベル・← が示す。履歴は重複だった)',
      wide.text === 'sample' && !wide.text.includes('›') && wide.full.length > wide.text.length,
      JSON.stringify({ text: wide.text, full: wide.full }));
    ok('g39: that label sits at the RIGHT END OF THE TOP ROW of the header, after everything else on it (行を増やさない＝キャンバスの高さを常時削らない／操作系の横位置が名前の長さで動かない)',
      wide.inTopRow && wide.rightOfEverythingElse && wide.onTopRowLine && wide.headerRows === 3 /* §99 tazuna・メニュー・アイコンの 3 つが 1 行に並ぶ（子要素の数） */ && !wide.hasCrumbBar,
      JSON.stringify(wide));
    ok('g39/§18: the origin COUNT badge is gone from the header, while origin itself is still carried by line weight (消したのは数の表示だけで、来歴の情報は残っている)',
      wide.originBadges === 0 && wide.originStroked > 0,
      JSON.stringify({ originBadges: wide.originBadges, originStroked: wide.originStroked }));
    // §58 以後、最初に開く図は 2D。2.5D の図を開いたときの性質を見るため、ここで 2.5D に切り替えてから読む
    const isoOpen = await g39.evaluate(() => { const ed = window.diagramEditor; ed.setStatus(''); ed.setProjection('iso');
      return { projection: ed.projection, status: (document.querySelector('.de-status')?.textContent || '').trim() }; });
    ok('g39: with a 2.5D view open, the status bar is NOT occupied by a projection notice (常時居座ると本当のメッセージと区別が付かない)',
      isoOpen.projection === 'iso' && !/ビュー専用/.test(isoOpen.status), JSON.stringify(isoOpen));
    ok('§58 最初に開く図（System Overview）は 2D で始まる', wide.projection === 'flat', JSON.stringify({ projection: wide.projection }));
    ok('g39: the projection buttons carry that explanation in their tooltip instead (性質は「選ぶ場所」に書く)',
      /flat:.*2D/.test(wide.tips) && /iso:.*見るための投影/.test(wide.tips) && /webgl:.*見るための投影/.test(wide.tips), wide.tips);
    await g39.close();

    // 携帯幅: 短い名前なので切れない。実測の回帰: 以前は `.de-title{max-width:30vw}` ＋ 長い題名で
    // 「<名前> —」だけが残り、何の情報も伝えていなかった。
    const g39m = await browser.newPage({ viewport: { width: 390, height: 780 } });
    g39m.on('pageerror', e => errors.push('g39m: ' + e.message.slice(0, 160)));
    await g39m.goto(`${BASE + APP}?src=${SG}&root=${ROOT}`);
    await g39m.waitForTimeout(2600);
    const narrow = await g39m.evaluate(() => {
      const e = document.querySelector('[data-role="project-label"]');
      return { text: e?.textContent || '', clipped: e ? e.scrollWidth > e.clientWidth + 1 : null,
        docOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
    });
    ok('g39: on a phone the project name is shown whole, not cut to "<name> —" (副題を出さないので切れようがない)',
      narrow.text === 'sample' && narrow.clipped === false && !narrow.docOverflowX, JSON.stringify(narrow));
    await g39m.close();
  }
}
