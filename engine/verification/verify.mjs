#!/usr/bin/env node
// verify.mjs — diagram_engine の恒久検証スイート（検証エージェントの実行基盤）
//
// 使い方:  cd tools/tazuna/engine && node build.mjs && node verification/verify.mjs
// 前提:    playwright-core + /opt/pw-browsers/chromium（Claude Code リモート環境に既設）
//
// 設計:
//  - 共通の土台（静的 HTTP サーバ・ブラウザ・ok()・集計）は harness.mjs。
//    特定リポジトリの実データで同じエディタを確かめる検査は、そのリポジトリ側で harness を
//    import して別ファイルに書く（ここには架空の見本データ＝verification/fixtures/ だけを置く）。
//  - チェックは「過去に実際に起きたバグの回帰」を最優先で収録する。
//    新しいバグを見つけたら ①ここに回帰チェックを追加し ②LESSONS.md に知見を追記する（削除しない）。
//  - OS ダーク設定を emulate してテーマ既定を検証する（実ユーザ環境の再現）

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// S4.0: model.js を直接 import して台帳ラウンドトリップの不変条件を node 側で断言する
// （projectToJSON はブラウザ window に露出しないため。src を直叩きするので build 生成物より厳密）
import * as Model from '../src/model.js';
// G6: 直交ルータの折線をブラウザ抜きで検算する（§7.2「兄弟の箱を貫通しない」の幾何アサーション）
import * as Layout from '../src/layout.js';
// G10: 連結成分パッキングを node 側で直接叩く。あわせて model.js のレイアウトエンジンを明示注入する
// （model.js の ③ 動的 import は非同期なので、最初の normalizeProject が格子フォールバックになり得る）
import * as LayoutAlgos from '../src/layout_algos.js';
Model.setLayoutEngine(LayoutAlgos.layoutGraph);
// §39 見出しの「短い名前」の切り出し規則。純関数なのでブラウザを起こさず node 側で表を当てる
// （editor.js は import しただけでは DOM に触らない）。
import { shortProjectName } from '../src/editor.js';
import { startSuite, openInspSec, openLeftPane, expandEntityTree } from './harness.mjs';
// 抽出した見本の図（fixtures/sample_graph.json）を相手にする検査。量が多いので別ファイルに置いた
import { runSampleGraphChecks } from './sample_graph.checks.mjs';

const S = await startSuite();
const { REPO, APP, ENGINE, ENGINE_REL, UP, BASE, browser, page, errors, consoleErrors, ok } = S;
// 手描き MBSE の見本（架空のリポジトリ構造。4 図・台帳 13 ent / 5 rel・entityId 付きノードを持つ）
const SAMPLE_JSON = ENGINE + '/verification/fixtures/sample_structure.json';
// 生成図（meta.generated）から始まる小さな見本。パレット系の検査は「生成図を開いた状態」から白紙の図を足す
const SAMPLE_GEN_JSON = ENGINE + '/verification/fixtures/sample_generated.json';

// 保存された JSON に**派生キー**が残っていないかを見るときは、必ず `/"__[A-Za-z0-9_]*"\s*:/`
// ——つまり**キー**（`"…":` の形）だけを見る形で書く。§1 の「`__` 始まりは派生」をそのまま読む述語。
// 同じ判定が page.evaluate の中（ブラウザ側）にもあるため、共有のヘルパは置かず正規表現を直に書く。
//
// ⚠ 実測 2026-09-25: 元は「`"__` という 3 文字を含むか」という素朴な部分一致で、**値**が `__` で
//   始まるだけでも当たっていた。実データに Python パッケージ（`tools/<solver>/<pkg>/`）が
//   入った途端に `"name": "__init__.py"` を拾い、g7 と g15 が**実装は正しいのに**落ちた。
//   偽陽性は「検査を緩める」方向の圧力になるので、緩めるのではなく**述語が言いたいことを
//   正確に書く**（派生キーの禁止であって、`__` という字面の禁止ではない）。
//   緩めた側の証明として、述語そのものの検査（キーは捕まえ、値の `__init__.py` は捕まえない）を
//   実データ側の検査（リポジトリ固有の g7）に置いてある。

// ── 1. 起動 & テーマ既定はライト（OS ダークでも） ──
await page.goto(BASE + APP);
await page.waitForTimeout(1200);
ok('boot: editor mounts', await page.evaluate(() => !!window.diagramEditor && !!document.querySelector('.de-iconbar')));
ok('theme: default is LIGHT even under OS dark', await page.evaluate(() => document.documentElement.dataset.theme === 'light'));

// ── 2. テーマ切替が 3D に即時反映される（過去バグ: webgl が初期化時の色を保持） ──
await page.locator('.de-iconbar button[data-projection="webgl"]').click();
await page.waitForTimeout(2200);
const bgBefore = await page.evaluate(() => window.diagramEditor.renderer.scene?.background?.getHexString?.() || null);
await page.getByRole('button', { name: '◐' }).click();
await page.waitForTimeout(1800);
const afterToggle = await page.evaluate(() => ({
  theme: document.documentElement.dataset.theme,
  bg: window.diagramEditor.renderer.scene?.background?.getHexString?.() || null,
}));
ok('theme: toggle switches to dark', afterToggle.theme === 'dark');
ok('theme: 3D scene re-renders with new colors', bgBefore && afterToggle.bg && bgBefore !== afterToggle.bg,
  `bg ${bgBefore} -> ${afterToggle.bg}`);
await page.getByRole('button', { name: '◐' }).click(); // 戻す
await page.waitForTimeout(1500);

// ── 3. 3D ラベル規約（過去バグ: エッジラベル被り / プレート名ビルボードが常時中心） ──
const labels3d = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  let occludedSprites = 0, plateLabelMeshes = 0, plateLabelSprites = 0;
  r.root.traverse(o => {
    if (o.isSprite && o.material?.depthTest) occludedSprites++;
    if (o.userData?.kind === 'plate-label') { o.isSprite ? plateLabelSprites++ : plateLabelMeshes++; }
  });
  return { occludedSprites, plateLabelMeshes, plateLabelSprites };
});
// 既定 example(ACC/flat単層) はプレート/エッジラベル無しの可能性 → Drilldown(3D) を読み込んで検証
await page.evaluate(() => {
  const ex = window.diagramEditor.options.examples.find(e => e.label.includes('Drilldown'));
  window.diagramEditor.loadProject(structuredClone(ex.data));
});
await page.waitForTimeout(2200);
const labels3d2 = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  let occludedSprites = 0, plateLabelMeshes = 0, plateLabelSprites = 0, plateLeaders = 0;
  r.root.traverse(o => {
    if (o.isSprite && o.material?.depthTest) occludedSprites++;
    if (o.userData?.kind === 'plate-label') { o.isSprite ? plateLabelSprites++ : plateLabelMeshes++; }
    if (o.userData?.kind === 'plate-leader') plateLeaders++;
  });
  return { occludedSprites, plateLabelMeshes, plateLabelSprites, plateLeaders };
});
ok('3D: edge labels are depth-tested (hide behind objects)', labels3d2.occludedSprites > 0, JSON.stringify(labels3d2));
ok('3D: plate labels are on-plate surface text (meshes), not billboards', labels3d2.plateLabelMeshes > 0 && labels3d2.plateLabelSprites === 0, JSON.stringify(labels3d2));
ok('3D: plate labels have no leader lines (drawn directly on the plate)', labels3d2.plateLeaders === 0, JSON.stringify(labels3d2));

// ── 3b. 3D エッジラベルは線より上へ浮く / プレートラベルは天面「左上角」に置く（回帰: 被り・中央張り付き） ──
// エッジピルは対応する線の中点より WG_BOX_H*S*0.7(=0.476) だけ上（three-y）へ持ち上げる。
// プレートラベル(surfaceText)はプレート矩形の左上（中心より -x かつ -z 側）に配置する。
const label3dGeom = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  const S = 0.02, WG_BOX_H = 34, lift = WG_BOX_H * S * 0.7;
  const lineMids = [], pills = [], plateLabels = [];
  // 折線の弧長中点（プロダクトの polylineMidpoint3D と同一算法）
  const arcMid = pos => {
    const V = []; for (let i = 0; i < pos.count; i++) V.push({ x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) });
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    let total = 0; const seg = []; for (let i = 1; i < V.length; i++) { const s = d(V[i], V[i - 1]); seg.push(s); total += s; }
    let acc = 0; const half = total / 2;
    for (let i = 0; i < seg.length; i++) { if (acc + seg[i] >= half) { const t = seg[i] ? (half - acc) / seg[i] : 0; return { x: V[i].x + (V[i + 1].x - V[i].x) * t, y: V[i].y + (V[i + 1].y - V[i].y) * t, z: V[i].z + (V[i + 1].z - V[i].z) * t }; } acc += seg[i]; }
    return V[V.length - 1];
  };
  r.root.traverse(o => {
    // エッジ接続線は T.Line（box/pedestal/形状の稜線は LineSegments）。前者のみを対象にする
    if (o.isLine && !o.isLineSegments && o.geometry?.attributes?.position?.count >= 2) {
      const mid = arcMid(o.geometry.attributes.position); if (mid) lineMids.push(mid);
    }
    if (o.userData?.kind === 'edge-label') pills.push({ x: o.position.x, y: o.position.y, z: o.position.z });
    if (o.userData?.kind === 'plate-label') plateLabels.push({ x: o.position.x, y: o.position.y, z: o.position.z });
  });
  // 各ピルが、いずれかの線の弧長中点に一致する（x,y,z すべて）こと
  let atMidOK = pills.length > 0;
  for (const p of pills) {
    const onSome = lineMids.some(l => Math.hypot(p.x - l.x, p.y - l.y, p.z - l.z) < 1e-3);
    if (!onSome) atMidOK = false;
  }
  // ⚠ 実際に描いた座標（viewModel）で見る。§23.1b で 3D は段を真上に積む＝描画用に
  //    帯のずれを引いた写しを使うので、r.model（編集側の真実）から期待値を組むとずれる。
  const m = r.viewModel || r.model;
  // プレートラベルは天面「左上角」に寝かせる＝論理(maxX,maxY)角=既定カメラで画面左上。
  // three 空間では x>center.x かつ z>center.z（P: logicalX→x, logicalY→z）。y はプレート面上（浮かせない）。
  // ⚠ 板の矩形は**宣言された platform グループがあればそれ**（§23.1 で幅を揃えた矩形。
  //    flattenBands が明示座標として焼いてある）。ノードの外接 ±60 で組み直すと、幅を揃えた分だけ
  //    中心がずれて「左上角にある」判定が外れる。無い層だけ従来の外接 ±60 に落とす。
  let topLeftOK = plateLabels.length > 0;
  for (const layer of m.layers) {
    const ns = m.nodes.filter(n => (n.layer || 'base') === layer.id);
    if (!ns.length) continue;
    const plate = (m.groups || []).find(g => g.kind === 'platform' && g.layer === layer.id
      && [g.x, g.y, g.w, g.h].every(v => typeof v === 'number'));
    const x1 = plate ? plate.x : Math.min(...ns.map(n => n.x)) - 60;
    const y1 = plate ? plate.y : Math.min(...ns.map(n => n.y)) - 60;
    const x2 = plate ? plate.x + plate.w : Math.max(...ns.map(n => n.x + n.w)) + 60;
    const y2 = plate ? plate.y + plate.h : Math.max(...ns.map(n => n.y + n.h)) + 60;
    const c = r.P((x1 + x2) / 2, (y1 + y2) / 2, layer.elevation);
    let best = null, bd = Infinity;
    // ⚠ 高さ（y）も入れて探す。§23.1b で板は**真上に積む**ので、3 枚の板は (x,z) が同じ。
    //    (x,z) だけで最近傍を採ると、どの層でも同じラベルが選ばれて判定が意味を失う。
    for (const pl of plateLabels) { const dd = Math.hypot(pl.x - c.x, pl.y - c.y, pl.z - c.z); if (dd < bd) { bd = dd; best = pl; } }
    // 左上角（+x/+z 象限）かつプレート面上（浮かせない＝y がプレート標高付近）
    if (!best || !(best.x > c.x + 1 && best.z > c.z + 1 && Math.abs(best.y - c.y) < 20)) topLeftOK = false;
  }
  return { pills: pills.length, plates: plateLabels.length, atMidOK, topLeftOK };
});
ok('3D: edge label pills sit at their line midpoint', label3dGeom.atMidOK, JSON.stringify(label3dGeom));
ok('3D: plate labels sit on the plate top-left corner (on-plate, not floating)', label3dGeom.topLeftOK, JSON.stringify(label3dGeom));

// ── 3c. プレートラベルはダークテーマでも判読できる（天面 --de-fill vs 文字色コントラスト >= 3:1） ──
// 地色チップを廃し、文字は --de-ink・地はプレート天面 --de-fill。ink↔fill は両テーマで反転するので可読。
// 回帰: 文字色を固定色や paper 近似にすると dark で天面と潰れる。実際に「描かれた字の色」と「実際の天面色」で測る。
await page.getByRole('button', { name: '◐' }).click(); // -> dark
await page.waitForTimeout(2200);
const plateContrast = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  let mesh = null; r.root.traverse(o => { if (o.userData?.kind === 'plate-label' && o.isMesh && !mesh) mesh = o; });
  if (!mesh) return { err: 'no plate-label mesh' };
  const canvas = mesh.material.map.image, ctx = canvas.getContext('2d');
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  // 地色なし＝文字は不透明画素。最も不透明な画素を代表的な文字色にする。
  let text = [0, 0, 0], amax = -1;
  for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > amax) { amax = d[i + 3]; text = [d[i], d[i + 1], d[i + 2]]; } }
  // 地色＝文字が実際に乗るプレート天面 --de-fill（任意の CSS 色を canvas で RGB へ解決）
  const resolve = (color) => { const cc = document.createElement('canvas'); cc.width = cc.height = 1; const x = cc.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 1, 1); const p = x.getImageData(0, 0, 1, 1).data; return [p[0], p[1], p[2]]; };
  const bg = resolve(getComputedStyle(document.documentElement).getPropertyValue('--de-fill').trim() || '#fff');
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const Lb = lum(bg), Lt = lum(text);
  return { bg, text, contrast: +(((Math.max(Lb, Lt) + 0.05) / (Math.min(Lb, Lt) + 0.05)).toFixed(2)) };
});
ok('3D: plate labels stay readable in dark theme (contrast >= 3:1)', plateContrast.contrast >= 3, JSON.stringify(plateContrast));
await page.getByRole('button', { name: '◐' }).click(); // -> light に戻す
await page.waitForTimeout(1800);

// ── 4. ?src= 読み込み（過去バグ: サブパスで絶対パス404 → 無言フォールバック） ──
await page.goto(`${BASE}${APP}?src=${encodeURIComponent(UP)}${SAMPLE_JSON.slice(1).replaceAll('/', '%2F')}`);
await page.waitForTimeout(1400);
ok('src: relative ?src= loads the sample structure', await page.evaluate(
  () => window.diagramEditor?.project?.project?.title === 'サンプル リポジトリ構造マップ'));

// ── 5. flat 多層レイヤ（過去バグ: iso 向け積層図が 2D で箱重なり） ──
await page.locator('.de-iconbar button[data-projection="flat"]').click();
await page.waitForTimeout(800);
const chips = await page.evaluate(() => {
  const bar = document.querySelector('[data-role="layer-nav"]');
  const r = window.diagramEditor.renderer;
  return {
    navExists: !!bar,
    hint: !!document.querySelector('[data-role="layer-hint"]'),
    filter: r.layerFilter,
    visibleNodes: document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]').length,
    total: r.model.nodes.length,
  };
});
// 既定は「全レイヤ」（段積み）。チップ廃止 → プレートクリックで単層へ。ヒント文言は削除済み。
ok('flat: defaults to 全レイヤ (null filter) on multi-layer', chips.filter === null, JSON.stringify(chips));
ok('flat: no plate-click hint text (removed; 全レイヤ view shows no nav bar)', !chips.hint, JSON.stringify(chips));
ok('flat: 全レイヤ renders all nodes (stacked)', chips.visibleNodes === chips.total, `${chips.visibleNodes}/${chips.total}`);
// プレート(platform グループ)クリックで単層ページへ → back で全レイヤへ
const layerNav = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  r.enterLayer('plate_dev'); // dev レイヤのプレート
  const single = { filter: r.layerFilter, nodes: document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]').length, dy: r.layerDy.size, back: !!document.querySelector('[data-role="layer-back"]') };
  document.querySelector('[data-role="layer-back"]').click();
  const all = { filter: r.layerFilter, nodes: document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]').length };
  return { single, all };
});
ok('flat: plate click enters single-layer page', layerNav.single.filter === 'dev' && layerNav.single.nodes === 5 && layerNav.single.dy === 0, JSON.stringify(layerNav.single));
ok('flat: single-layer page shows back button', layerNav.single.back);
ok('flat: back returns to 全レイヤ', layerNav.all.filter === null && layerNav.all.nodes === chips.total, JSON.stringify(layerNav.all));

// ── 5b. 全レイヤ = 標高順の段積み（バンド化・タイト間隔）で重ならない + hitTest 整合 ──
await page.waitForTimeout(300);
const banding = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  const dy = r.layerDy ? [...r.layerDy.values()] : [];
  const sortedAsc = dy.length >= 2 && dy.every((v, i) => i === 0 || v > dy[i - 1]);
  const m = r.model;
  // 描画矩形（論理 + レイヤ dy）が異なるレイヤ間で重ならないこと
  const rects = m.nodes.map(n => { const d = r.dyOf(n.layer); const h = n.collapsed ? 28 : n.h; return { layer: n.layer, x: n.x, y: n.y + d, w: n.w, h }; });
  let crossOverlap = 0;
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const a = rects[i], b = rects[j];
    if (a.layer === b.layer) continue;
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) crossOverlap++;
  }
  // 段積み時の hitTest（最上位レイヤ pub のノード viewer を dy 反映位置で叩く → ズレず当たる）
  const n = m.nodes.find(n => n.id === 'viewer');
  const d = r.dyOf(n.layer);
  const rect = r.svg.getBoundingClientRect();
  const cx = rect.left + r.view.x + (n.x + n.w / 2) * r.view.k;
  const cy = rect.top + r.view.y + (n.y + n.h / 2 + d) * r.view.k;
  const hit = r.hitTest(cx, cy);
  return { filter: r.layerFilter, dyCount: dy.length, sortedAsc, crossOverlap, dyViewer: d, hit: hit && hit.id };
});
ok('flat: 全レイヤ stacks layers into non-overlapping bands',
  banding.filter === null && banding.dyCount === 3 && banding.crossOverlap === 0, JSON.stringify(banding));
ok('flat: stacked hitTest maps client point to correct top-layer node',
  banding.dyViewer > 0 && banding.hit === 'viewer', JSON.stringify(banding));

// ── 5c. 段積みエッジは角丸カギ線（orthogonal・Q コーナー）で描く（回帰: 直線に戻さない） ──
const elbow = await page.evaluate(() => {
  const paths = [...document.querySelectorAll('[data-renderer="flat"] .de-edge')].map(p => p.getAttribute('d') || '');
  return { count: paths.length, allQ: paths.length > 0 && paths.every(d => /Q/.test(d)) };
});
ok('flat: stacked edges are rounded-elbow (orthogonal Q corners)', elbow.allQ, JSON.stringify(elbow));

// ── 6. 単層図（ACC）ではチップを出さない（回帰: 通常の SysML 図に影響しない） ──
await page.goto(BASE + APP);
await page.waitForTimeout(1200);
ok('flat: no layer-nav on single-layer diagram', await page.evaluate(
  () => !document.querySelector('[data-role="layer-nav"]')));

// ── 7. ドリルダウン & 失敗バナー（既存回帰） ──
await page.goto(`${BASE}${APP}?src=/no/such.json`);
await page.waitForTimeout(1200);
ok('src: bad url shows visible error banner', await page.evaluate(
  () => [...document.querySelectorAll('div')].some(d => d.textContent.includes('?src= の読み込みに失敗'))));
ok('src: bad url falls back to example', await page.evaluate(() => !!window.diagramEditor?.model?.meta?.title));

// ── 8. iso が 3D と同じピクトグラムを出す（既存回帰） ──
await page.evaluate(() => {
  const ex = window.diagramEditor.options.examples.find(e => e.label.includes('Foundry'));
  window.diagramEditor.loadProject(structuredClone(ex.data));
});
await page.waitForTimeout(500);
await page.locator('.de-iconbar button[data-projection="iso"]').click();
await page.waitForTimeout(700);
const isoShapes = await page.evaluate(() => document.querySelectorAll('[data-kind="iso-shape"]').length);
ok('iso: renders 3D pictograms', isoShapes >= 10, `iso-shapes=${isoShapes}`);

// ── 9. (V6) flat プレート実クリックで単層遷移（編集モードでも） ──
// 回帰: 公開 diagram_drawer は編集モードで動く。編集モードだと platform グループの
//       クリックが select 止まりで単層ページへ遷移しなかった（onPointerDown=platenav 分岐で修正）。
//       既存 5 は r.enterLayer() を直接呼ぶだけで、実マウス経路（pointerdown→up）を通していなかった。
await page.goto(`${BASE}${APP}?src=${encodeURIComponent(UP)}${SAMPLE_JSON.slice(1).replaceAll('/', '%2F')}`);
await page.waitForTimeout(1400);
await page.locator('.de-iconbar button[data-projection="flat"]').click();
await page.waitForTimeout(700);
const clickPt = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  const g = r.model.groups.find(g => g.id === 'plate_dev');
  const ns = r.model.nodes.filter(n => n.layer === g.layer);
  const x1 = Math.min(...ns.map(n => n.x)), y1 = Math.min(...ns.map(n => n.y));
  const dy = r.dyOf(g.layer);
  // プレート内・最上ノード行より上（プレート余白）を叩く＝ノードでなくグループに当てる
  const lx = x1 - 20, ly = y1 - 24 + dy;
  const rect = r.svg.getBoundingClientRect();
  const cx = rect.left + r.view.x + lx * r.view.k, cy = rect.top + r.view.y + ly * r.view.k;
  const hit = r.hitTest(cx, cy);
  return { cx, cy, hitGroup: hit && hit.kind === 'group' && hit.id === 'plate_dev', editable: window.diagramEditor.editable, filter: r.layerFilter };
});
await page.mouse.click(clickPt.cx, clickPt.cy);
await page.waitForTimeout(500);
const platenav = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  return { filter: r.layerFilter, back: !!document.querySelector('[data-role="layer-back"]'), nodes: document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]').length };
});
await page.evaluate(() => document.querySelector('[data-role="layer-back"]')?.click());
await page.waitForTimeout(400);
const platenavBack = await page.evaluate(() => window.diagramEditor.renderer.layerFilter);
ok('flat(V6): real mouse click on plate enters single-layer in EDIT mode',
  clickPt.editable === true && clickPt.hitGroup && clickPt.filter === null && platenav.filter === 'dev' && platenav.nodes === 5 && platenav.back,
  JSON.stringify({ clickPt: { hitGroup: clickPt.hitGroup, editable: clickPt.editable }, platenav }));
ok('flat(V6): 「← 全レイヤ」returns to all-layers after real-click drilldown', platenavBack === null, `filter=${platenavBack}`);

// ── 9b. (V6) flat 段積みエッジは対象へ「水平に」入る（最終セグメント水平・相手の左右辺へ） ──
// 回帰: エルボーを「縦→横」の L 字にして必ず水平入り＝矢印(marker-end)が下向きでなく横向きになる。
//       最終2点の y が一致（水平）し、終点 x が相手ノードの左辺 or 右辺に一致すること。
const elbowV6 = await page.evaluate(() => {
  const r = window.diagramEditor.renderer;
  const rows = [];
  for (const e of r.model.edges) {
    const fl = r.layerOf(e.from), tl = r.layerOf(e.to);
    if (fl === tl) continue; // 別レイヤ（段積み）だけが水平入り対象
    const pts = r.edgePoints(e); if (!pts || pts.length < 2) continue;
    const a = pts[pts.length - 2], b = pts[pts.length - 1];
    const tn = r.model.nodes.find(n => n.id === String(e.to).split(':')[0]);
    const dyT = r.dyOf(tl);
    rows.push({
      id: e.id,
      horizFinal: Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) > 1,
      entersSide: Math.abs(b.x - tn.x) < 0.5 || Math.abs(b.x - (tn.x + tn.w)) < 0.5,
      atMidY: Math.abs(b.y - (tn.y + tn.h / 2 + dyT)) < 0.5,
    });
  }
  return { count: rows.length, allHoriz: rows.length > 0 && rows.every(r => r.horizFinal && r.entersSide && r.atMidY), rows };
});
ok('flat(V6): stacked cross-layer edges enter target horizontally at its side',
  elbowV6.allHoriz, JSON.stringify(elbowV6));

// ── 9c. (V6) 3D エッジはピクトグラム頂点に接続し、上位レイヤ線は対象の上へ落ちる ──
// 回帰: 端点が nodeTop 標高（頭頂）に一致すること。別レイヤ線は中間頂点が両端より高い
//       （＝いったん立ち上げてから相手頂点へ落とす）こと。同一レイヤ線は端点直結（2頂点）。
await page.locator('.de-iconbar button[data-projection="webgl"]').click();
await page.waitForTimeout(2400);
const edge3d = await page.evaluate(() => {
  const r = window.diagramEditor.renderer, m = r.model;
  const midY = new Map(); for (const [id, elevMid] of r.nodeMid) midY.set(id, r.P(0, 0, elevMid).y);
  const lines = []; r.root.traverse(o => { if (o.isLine && !o.isLineSegments && o.geometry?.attributes?.position?.count >= 2) lines.push(o); });
  let endAtMidOK = true, straightOK = true, occludeOK = true, matched = 0;
  for (const e of m.edges) {
    const fn = m.nodes.find(n => n.id === String(e.from).split(':')[0]);
    const tn = m.nodes.find(n => n.id === String(e.to).split(':')[0]); if (!fn || !tn) continue;
    const fMid = midY.get(fn.id), tMid = midY.get(tn.id);
    const fc = r.nodeCenter.get(fn.id), tc = r.nodeCenter.get(tn.id);
    const A = r.P(fc.x, fc.y, 0), B = r.P(tc.x, tc.y, 0);
    let match = null;
    for (const L of lines) {
      const p = L.geometry.attributes.position, n = p.count;
      const p0 = { x: p.getX(0), y: p.getY(0), z: p.getZ(0) }, pN = { x: p.getX(n - 1), y: p.getY(n - 1), z: p.getZ(n - 1) };
      const near = (u, vx, vz) => Math.hypot(u.x - vx, u.z - vz) < 0.05;
      if ((near(p0, A.x, A.z) && near(pN, B.x, B.z)) || (near(p0, B.x, B.z) && near(pN, A.x, A.z))) { match = { L, p, n, p0, pN }; break; }
    }
    if (!match) continue;
    matched++;
    if (match.n !== 2) straightOK = false; // 直線＝2点（頂点上げ・カギ線なし）
    if (match.L.material?.depthTest === false) occludeOK = false; // depthTest 有効＝オブジェクトが線に優先
    const endMatchesMids = (Math.abs(match.p0.y - fMid) < 0.02 && Math.abs(match.pN.y - tMid) < 0.02) || (Math.abs(match.p0.y - tMid) < 0.02 && Math.abs(match.pN.y - fMid) < 0.02);
    if (!endMatchesMids) endAtMidOK = false;
  }
  return { matched, endAtMidOK, straightOK, occludeOK };
});
ok('3D: edges connect object centers with straight 2-point lines (nodeMid elevation)',
  edge3d.matched > 0 && edge3d.straightOK && edge3d.endAtMidOK, JSON.stringify(edge3d));
ok('3D: edge lines are depth-tested so objects occlude them',
  edge3d.occludeOK, JSON.stringify(edge3d));

// ── 10. (MBSE Stage 1) 4ペイン・エディタ: 図ツリー / 右パネルタブ / 関係パネル ──
// 3ペイン→4ペイン再構成。左に図一覧ツリー(nav-tree)、右をタブ化(props/json)、
// インスペクタ内に関係パネル(選択ノードの入出力エッジ+相互ジャンプ)を新設。
// 回帰観点: ①ツリーが全図を entry★付きで列挙 ②タブ collapse 機構が正しく反転
// ③ツリー行クリックで図遷移&.current 移動 ④関係パネル導出&相互ジャンプ
// ⑤link 親子でツリー字下げ ⑥サイクルでも全図1回ずつ(無限ループ/重複なし)
// ⑦MBSE UI 状態が保存形式(projectToJSON=project)へ漏れない(後方互換)。
await page.goto(`${BASE}${APP}?src=${encodeURIComponent(UP)}${SAMPLE_JSON.slice(1).replaceAll('/', '%2F')}`);
await page.waitForTimeout(1400);
const pane = await page.evaluate(() => {
  const ed = window.diagramEditor;
  // 図ツリー行のみを数える。entity 台帳ツリーの行も .de-navrow を共有する(+.de-entrow)ため、
  // 見本のように台帳を持つ図では素の .de-navrow 全数カウントに entity 行が混ざる。nav-tree に scope する。
  const rows = [...document.querySelectorAll('[data-role="nav-tree"] .de-navrow')];
  const q = s => document.querySelector(s);
  return {
    diagrams: ed.project.diagrams.length,
    navRows: rows.length,
    navTreeRole: !!q('[data-role="nav-tree"]'),
    starEntry: rows.filter(r => r.querySelector('.de-entrydoor')).map(r => r.dataset.diagram),
    entry: ed.project.project.entry,
    tabs: document.querySelectorAll('.de-jsonpanel .de-tab').length,
    inspectorInProps: !!q('.de-tabpane[data-tab="props"] .de-inspector'),
    jsonInJson: !!q('.de-tabpane[data-tab="json"] textarea'),
    propsCollapsed: q('.de-tabpane[data-tab="props"]').classList.contains('de-collapsed'),
    jsonCollapsed: q('.de-tabpane[data-tab="json"]').classList.contains('de-collapsed'),
    propTabActive: q('.de-tab[data-tab="props"]').classList.contains('active'),
  };
});
ok('mbse: nav-tree lists every diagram; entry marked with door 🚪 (one per diagram)',
  pane.navTreeRole && pane.navRows === pane.diagrams && pane.diagrams === 4 &&
  pane.starEntry.length === 1 && pane.starEntry[0] === pane.entry, JSON.stringify(pane));
ok('mbse: right panel = 2 tabs, default props visible / json collapsed',
  pane.tabs === 2 && pane.inspectorInProps && pane.jsonInJson &&
  !pane.propsCollapsed && pane.jsonCollapsed && pane.propTabActive, JSON.stringify(pane));

// タブ切替: JSON タブ実クリックで pane が反転（props に .de-collapsed / json から外れる）
await page.locator('.de-tab[data-tab="json"]').click();
await page.waitForTimeout(150);
const afterJson = await page.evaluate(() => ({
  props: document.querySelector('.de-tabpane[data-tab="props"]').classList.contains('de-collapsed'),
  json: document.querySelector('.de-tabpane[data-tab="json"]').classList.contains('de-collapsed'),
  jsonTabActive: document.querySelector('.de-tab[data-tab="json"]').classList.contains('active'),
  textareaVisible: document.querySelector('.de-tabpane[data-tab="json"] textarea').offsetParent !== null,
}));
await page.locator('.de-tab[data-tab="props"]').click();
await page.waitForTimeout(120);
const afterProps = await page.evaluate(() => ({
  props: document.querySelector('.de-tabpane[data-tab="props"]').classList.contains('de-collapsed'),
  json: document.querySelector('.de-tabpane[data-tab="json"]').classList.contains('de-collapsed'),
}));
ok('mbse: tab click reverses .de-collapsed between the two panes',
  afterJson.props && !afterJson.json && afterJson.jsonTabActive && afterJson.textareaVisible &&
  !afterProps.props && afterProps.json, JSON.stringify({ afterJson, afterProps }));

// ツリー行クリックで図遷移 & .current が移動（1行だけ current）
await openLeftPane(page);   // 既定で畳まれているので、人と同じ順序で先に開く
await page.locator('[data-role="left-tabs"] .de-tab[data-tab="diagram"]').click();   // §97 VIEWS はタブ
await page.locator('[data-role="nav-tree"] .de-navrow[data-diagram="publish_flow"]').click();
await page.waitForTimeout(500);
const navClick = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.de-navrow')];
  return { currentId: window.diagramEditor.currentId, cur: rows.filter(r => r.classList.contains('current')).map(r => r.dataset.diagram) };
});
ok('mbse: nav-row click navigates diagram; .current moves to exactly one row',
  navClick.currentId === 'publish_flow' && navClick.cur.length === 1 && navClick.cur[0] === 'publish_flow', JSON.stringify(navClick));

// 関係パネル: 最多次数ノードを選択→入出力エッジ数だけ .de-relrow が出る→行クリックで相手を選択
const rel = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const deg = new Map();
  for (const e of ed.model.edges) for (const end of [e.from, e.to]) { const id = end.split(':')[0]; deg.set(id, (deg.get(id) || 0) + 1); }
  let nid = null, mx = -1; for (const [id, d] of deg) if (d > mx) { mx = d; nid = id; }
  ed.select({ kind: 'node', id: nid });
  const rows = [...document.querySelectorAll('.de-relrow')];
  const expect = ed.model.edges.filter(e => e.from.split(':')[0] === nid || e.to.split(':')[0] === nid).length;
  const relPanel = !!document.querySelector('.de-relations[data-role="relations"]');
  const dirs = rows.map(r => r.querySelector('.de-reldir')?.textContent);
  const kindsOk = rows.every(r => !!r.querySelector('.de-relkind') && !!r.querySelector('.de-relother'));
  const firstEdge = ed.model.edges.find(e => e.from.split(':')[0] === nid || e.to.split(':')[0] === nid);
  const otherId = (firstEdge.from.split(':')[0] === nid ? firstEdge.to : firstEdge.from).split(':')[0];
  const before = ed.selection?.id;
  rows[0].click();
  const after = ed.selection?.id;
  return { nid, expect, rows: rows.length, relPanel, dirsOk: dirs.every(d => d === '→' || d === '←'), kindsOk, before, after, jumped: after === otherId };
});
ok('mbse: relations panel lists every in/out edge of the selected node',
  rel.relPanel && rel.rows === rel.expect && rel.expect >= 2 && rel.dirsOk && rel.kindsOk, JSON.stringify(rel));
ok('mbse: relation-row click jumps to the connected node (in-diagram mutual trace)',
  rel.jumped && rel.after !== rel.before, JSON.stringify(rel));

// link 親子でツリー字下げ（drilldown: top の子 robot_control / power_circuit が深い）
const forest = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const ex = ed.options.examples.find(e => e.label.includes('Drilldown'));
  ed.loadProject(structuredClone(ex.data));
  const rows = [...document.querySelectorAll('.de-navrow')];
  const pad = id => { const r = rows.find(x => x.dataset.diagram === id); return r ? parseInt(r.style.paddingLeft) : null; };
  return { navRows: rows.length, top: pad('top'), rc: pad('robot_control'), pc: pad('power_circuit') };
});
ok('mbse: nav-tree indents link-children below their parent',
  forest.navRows === 3 && forest.top != null && forest.rc > forest.top && forest.pc > forest.top, JSON.stringify(forest));

// サイクルでも buildDiagramForest が全図を1回ずつ描く（無限ループ/重複なし）
const cyc = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const proj = structuredClone(ed.options.examples.find(e => e.label.includes('Drilldown')).data);
  proj.diagrams.find(d => d.meta.id === 'robot_control').nodes[0].link = 'top'; // 逆リンク＝サイクル
  let err = null, rows = 0, ids = [];
  try { ed.loadProject(proj); ids = [...document.querySelectorAll('.de-navrow')].map(r => r.dataset.diagram); rows = ids.length; }
  catch (e) { err = e.message; }
  return { err, rows, unique: [...new Set(ids)].length, diagrams: proj.diagrams.length };
});
ok('mbse: buildDiagramForest is cycle-safe (every diagram shown once, no hang/dup)',
  cyc.err === null && cyc.rows === cyc.diagrams && cyc.unique === cyc.diagrams, JSON.stringify(cyc));

// 後方互換: MBSE の UI 状態(rightTab/navStack 等)は保存形式へ漏れない。project は {project,diagrams} のまま
await page.goto(`${BASE}${APP}?src=${encodeURIComponent(UP)}${SAMPLE_JSON.slice(1).replaceAll('/', '%2F')}`);
await page.waitForTimeout(1400);
const compat = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.setRightTab('json'); ed.goToDiagram('subsystems'); ed.select({ kind: 'node', id: ed.model.nodes[0].id }); ed.setRightTab('props');
  const str = JSON.stringify(ed.project);
  const leak = ['rightTab', 'navStack', 'currentId', 'panelState', 'current', 'navTree'].filter(k => str.includes('"' + k + '"'));
  // S4.0: 台帳キー(entities/relations/index)は in-memory に載る。SAMPLE_JSON は MBSE デモ台帳を
  // 持つので、entities/relations は正当なデータ＝UI 状態の「漏れ」ではない。
  // 検証対象はあくまで「UI 状態(rightTab/navStack 等)が保存形式へ漏れないこと」。
  return { keys: Object.keys(ed.project).sort(), leak, entLen: ed.project.entities.length, relLen: ed.project.relations.length };
});
ok('mbse: MBSE UI state does not leak into saved project form (backward compat)',
  // S4.0 以後 in-memory は {diagrams,entities,index,project,relations}。UI 状態は載らない。
  // SAMPLE_JSON は台帳デモを持つので entities/relations は正当なデータ（leak ではない）。
  // G1: 正本は graph。entities/relations は graph.nodes/edges への同一参照エイリアスとして残る。
  JSON.stringify(compat.keys) === JSON.stringify(['diagrams', 'entities', 'graph', 'index', 'project', 'relations']) &&
  // 見本の台帳は 13 entities / 5 relations（2026-09-13 の手描き例から形を引き継いだ架空データ）。
  compat.leak.length === 0 && compat.entLen === 13 && compat.relLen === 5, JSON.stringify(compat));

// ── 11. (MBSE Stage 2) node.props プロパティDB + 来歴バッジ ──
// 後方互換・スキーマ拡張のみ。node に任意 props(status/priority/description/rationale/
// verification/tags[]/provenance/refPath)。flat のみ provenance=doc/ai-assign/ai-draft で
// 左下に小バッジ(✓/▲/✎)。human・未設定はバッジなし。iso/webgl は props を無視して従来描画。
// 回帰観点: ①props がインスペクタUIで JSON へ往復(tags カンマ→配列) ②空にするとキー削除、
// 全空なら props ごと削除(保存形式に空 props が残らない) ③バッジは doc/assign/draft のみ・
// 通常ノード+pictogram/actor 両パスで描画・human/未設定は出ない ④【最重要】props 非保有の
// 既存図の保存形式に props が一切注入されない ⑤iso/webgl が props で壊れない。
const S2PROJ = {
  project: { id: 'DGP-s2', title: 's2', entry: 'd1' },
  diagrams: [{
    meta: { id: 'd1', title: 'S2', projection: 'flat' },
    nodes: [
      { id: 'n_doc', x: 60, y: 60, w: 150, h: 70, type: 'block', label: 'Doc', props: { provenance: 'doc' } },
      { id: 'n_assign', x: 260, y: 60, w: 150, h: 70, type: 'server', label: 'Assign', props: { provenance: 'ai-assign' } },
      { id: 'n_draft', x: 460, y: 60, w: 150, h: 70, type: 'db', label: 'Draft', props: { provenance: 'ai-draft', tags: ['a'] } },
      { id: 'n_human', x: 60, y: 200, w: 150, h: 70, type: 'block', label: 'Human', props: { provenance: 'human' } },
      { id: 'n_none', x: 260, y: 200, w: 150, h: 70, type: 'block', label: 'None' },
      { id: 'p_doc', x: 460, y: 200, w: 100, h: 100, type: 'pictogram', icon: 'cpu', label: 'Picto', props: { provenance: 'doc' } },
      { id: 'a_draft', x: 620, y: 200, w: 100, h: 100, type: 'actor', label: 'Actor', props: { provenance: 'ai-draft' } },
    ], edges: [], groups: [],
  }],
};
await page.goto(BASE + APP);
await page.waitForTimeout(1000);
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S2PROJ);
// §24 右ペインの編集欄は錠を外したときだけ出る。以下はインスペクタ越しの**編集**を試す検査なので、
// 読み取りモードのままでは欄が存在しない。既定が読み取りになる前は、この検査は
// 「既定状態で編集できる」という誤った前提の上で通っていた。
await page.evaluate(() => window.diagramEditor.setLocked(false));
await page.waitForTimeout(500);
// バッジ: flat の text グリフを数える。doc=✓(2: n_doc + p_doc) / ai-assign=▲(1) / ai-draft=✎(2: n_draft + a_draft)
const badges = await page.evaluate(() => {
  const texts = [...document.querySelectorAll('[data-renderer="flat"] text')].map(t => t.textContent);
  const g = { '✓': 0, '▲': 0, '✎': 0 };
  for (const t of texts) if (t in g) g[t]++;
  return g;
});
ok('mbse2: provenance badges render for doc/ai-assign/ai-draft only (incl pictogram/actor)',
  badges['✓'] === 2 && badges['▲'] === 1 && badges['✎'] === 2, JSON.stringify(badges));

// props 往復(インスペクタUI): n_none に status/provenance/description/tags を設定 → props に反映(tags 配列)
const rt = await page.evaluate(() => {
  const ed = window.diagramEditor, box = ed.inspector;
  const setField = (labelText, val) => {
    ed.select({ kind: 'node', id: 'n_none' });
    const l = [...box.querySelectorAll('label')].find(x => x.textContent.startsWith(labelText));
    const ctrl = l.nextElementSibling; ctrl.value = val; ctrl.dispatchEvent(new Event('change'));
    return ctrl.tagName;
  };
  const tags = { status: setField('status', 'draft'), prov: setField('provenance', 'ai-draft'), desc: setField('description', 'hi'), tag: setField('tags', 'x, y, z') };
  const node = ed.project.diagrams[0].nodes.find(n => n.id === 'n_none');
  return { props: node.props, descTag: tags.desc, provTag: tags.prov };
});
ok('mbse2: props edit round-trips via inspector (tags comma->array, textarea/select UIs)',
  rt.props && rt.props.status === 'draft' && rt.props.provenance === 'ai-draft' && rt.props.description === 'hi' &&
  Array.isArray(rt.props.tags) && rt.props.tags.join(',') === 'x,y,z' &&
  rt.descTag === 'TEXTAREA' && rt.provTag === 'SELECT', JSON.stringify(rt));

// 全フィールドを空へ → props ごと削除(保存形式に空 props が残らない)
const cleared = await page.evaluate(() => {
  const ed = window.diagramEditor, box = ed.inspector;
  const clear = (labelText) => {
    ed.select({ kind: 'node', id: 'n_none' });
    const l = [...box.querySelectorAll('label')].find(x => x.textContent.startsWith(labelText));
    const ctrl = l.nextElementSibling; ctrl.value = ''; ctrl.dispatchEvent(new Event('change'));
  };
  clear('status'); clear('provenance'); clear('description'); clear('tags');
  const node = ed.project.diagrams[0].nodes.find(n => n.id === 'n_none');
  return { hasProps: 'props' in node, jsonHasEmptyProps: /"props"\s*:\s*\{\s*\}/.test(JSON.stringify(ed.project)) };
});
ok('mbse2: clearing all fields removes props entirely (no empty props in saved form)',
  cleared.hasProps === false && cleared.jsonHasEmptyProps === false, JSON.stringify(cleared));

// 【最重要】props 非保有の既存図 → 保存形式に "props" が一切注入されない(後方互換)
const noInject = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const ex = ed.options.examples.find(e => e.label.includes('Foundry')) || ed.options.examples[0];
  ed.loadProject(structuredClone(ex.data));
  const anyProps = ed.project.diagrams.some(d => d.nodes.some(n => 'props' in n));
  const jsonHasProps = JSON.stringify(ed.project).includes('"props"');
  return { label: ex.label, anyProps, jsonHasProps };
});
ok('mbse2: props NOT injected into props-less existing diagrams (backward compat)',
  noInject.anyProps === false && noInject.jsonHasProps === false, JSON.stringify(noInject));

// iso/webgl が props で壊れない(無視して従来描画)
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S2PROJ);
await page.waitForTimeout(400);
await page.locator('.de-iconbar button[data-projection="iso"]').click();
await page.waitForTimeout(700);
const isoOk = await page.evaluate(() => document.querySelectorAll('[data-renderer="iso"] *').length > 0);
await page.locator('.de-iconbar button[data-projection="webgl"]').click();
await page.waitForTimeout(2200);
const webglOk = await page.evaluate(() => !!window.diagramEditor.renderer.scene);
ok('mbse2: iso/webgl unaffected by props (render, no crash)', isoOk && webglOk, `iso=${isoOk} webgl=${webglOk}`);

// ── 12. (MBSE Stage 3) 型付き意味関係 edge.rel ──
// 後方互換・スキーマ拡張のみ。edge に任意 rel(flow/realizes/generalizes/composes/aggregates/
// associates/depends/satisfies/verifies/refines/allocates/traces/signal/bus/itemFlow)。
// normalize は明示 preset 優先・無ければ rel から REL_PRESETS で見た目を導出(rel 自体は保持)。
// 回帰観点: ①rel→見た目が対応 preset を明示した場合と arrowStart/arrowEnd/line 完全一致
// ②明示 preset が rel 由来の見た目に勝つ(rel データは保持) ③未知 rel でも壊れず既定描画+warning
// ④rel を持たない既存図に rel/preset が一切注入されない(後方互換) ⑤インスペクタ rel select で
// 見た目即時変更&preset クリア&JSON 往復で rel 保持 ⑥satisfies/verifies/refines/allocates/traces
// が dependency(破線・開矢)の見た目を共有する。
const REL_VOCAB = ['flow','realizes','generalizes','composes','aggregates','associates','depends','satisfies','verifies','refines','allocates','traces','signal','bus','itemFlow'];
const REL_TO_PRESET = { flow:'flow', realizes:'realization', generalizes:'generalization', composes:'composition', aggregates:'aggregation', associates:'association', depends:'dependency', satisfies:'dependency', verifies:'dependency', refines:'dependency', allocates:'dependency', traces:'dependency', signal:'signal', bus:'bus', itemFlow:'item-flow' };
// 各 rel を rel 指定・対応 preset 指定でペア生成(id サフィックス _rel / _preset)。
const s3nodes = [{ id:'a', x:0, y:0, w:120, h:60, type:'block' }, { id:'b', x:300, y:0, w:120, h:60, type:'block' }];
const s3edges = [];
REL_VOCAB.forEach((rel, i) => {
  s3edges.push({ id: `e${i}_rel`, from:'a', to:'b', rel });
  s3edges.push({ id: `e${i}_preset`, from:'a', to:'b', preset: REL_TO_PRESET[rel] });
});
// 明示 preset 優先(rel=realizes だが preset=composition の見た目=菱形になる。rel は保持)
s3edges.push({ id:'e_both', from:'a', to:'b', rel:'realizes', preset:'composition' });
// 未知 rel は既定(arrow end)・壊れない
s3edges.push({ id:'e_unknown', from:'a', to:'b', rel:'frobnicate' });
const S3PROJ = { project:{ id:'DGP-s3', title:'s3', entry:'d1' }, diagrams:[{ meta:{ id:'d1', title:'S3', projection:'flat' }, nodes: s3nodes, edges: s3edges, groups:[] }] };
await page.goto(BASE + APP);
await page.waitForTimeout(1000);
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S3PROJ);
await page.waitForTimeout(400);
const s3 = await page.evaluate((vocab) => {
  const ed = window.diagramEditor;
  const em = new Map(ed.model.edges.map(e => [e.id, e]));
  const vis = e => ({ arrowStart: e.arrowStart, arrowEnd: e.arrowEnd, line: e.line });
  const same = (x, y) => x.arrowStart === y.arrowStart && x.arrowEnd === y.arrowEnd && x.line === y.line;
  // ① 各 rel の見た目が対応 preset と一致 + rel データ保持
  let mapOK = true, relKept = true; const mismatches = [];
  vocab.forEach((rel, i) => {
    const r = em.get(`e${i}_rel`), p = em.get(`e${i}_preset`);
    if (!same(vis(r), vis(p))) { mapOK = false; mismatches.push({ rel, r: vis(r), p: vis(p) }); }
    if (r.rel !== rel) relKept = false;
  });
  // ⑥ dependency 共有系(satisfies/verifies/refines/allocates/traces)が depends と同一見た目
  const depLook = vis(em.get(`e${vocab.indexOf('depends')}_rel`));
  const depShared = ['satisfies','verifies','refines','allocates','traces'].every(r => same(vis(em.get(`e${vocab.indexOf(r)}_rel`)), depLook));
  // ② 明示 preset 優先(composition の見た目=diamond start)・rel 保持
  const both = em.get('e_both'), compRef = vis(em.get(`e${vocab.indexOf('composes')}_preset`));
  const presetWins = same(vis(both), compRef) && both.arrowStart === 'diamond' && both.rel === 'realizes';
  // ③ 未知 rel: 既定の arrow end・壊れない
  const unk = em.get('e_unknown');
  const unknownDefault = unk && unk.arrowEnd === 'arrow' && unk.arrowStart === 'none' && unk.line === 'solid' && unk.rel === 'frobnicate';
  return { mapOK, relKept, depShared, depLook, presetWins, both: vis(both), unknownDefault, mismatches };
}, REL_VOCAB);
ok('mbse3: rel maps to same arrow/line as its explicit preset (all vocab) + rel preserved',
  s3.mapOK && s3.relKept, JSON.stringify({ mapOK: s3.mapOK, relKept: s3.relKept, mismatches: s3.mismatches }));
ok('mbse3: satisfies/verifies/refines/allocates/traces share dependency look (dashed open-arrow)',
  s3.depShared && s3.depLook.line === 'dashed' && s3.depLook.arrowEnd === 'arrow-open', JSON.stringify(s3.depLook));
ok('mbse3: explicit preset overrides rel-derived look (rel data still kept)',
  s3.presetWins, JSON.stringify({ both: s3.both, presetWins: s3.presetWins }));
ok('mbse3: unknown rel does not crash, falls back to default look (arrow end)',
  s3.unknownDefault, JSON.stringify({ unknownDefault: s3.unknownDefault }));

// ④【後方互換・最重要】rel を持たない既存図に rel/preset が注入されない
const s3noInject = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const ex = ed.options.examples.find(e => e.label.includes('Foundry')) || ed.options.examples[0];
  ed.loadProject(structuredClone(ex.data));
  const anyRel = ed.project.diagrams.some(d => (d.edges || []).some(e => 'rel' in e));
  const jsonHasRel = JSON.stringify(ed.project).includes('"rel"');
  return { label: ex.label, anyRel, jsonHasRel };
});
ok('mbse3: rel NOT injected into rel-less existing diagrams (backward compat)',
  s3noInject.anyRel === false && s3noInject.jsonHasRel === false, JSON.stringify(s3noInject));

// ⑤ インスペクタ rel select: 見た目即時変更 + preset クリア + JSON 往復で rel 保持
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S3PROJ);
await page.waitForTimeout(300);
const s3insp = await page.evaluate(() => {
  const ed = window.diagramEditor, box = ed.inspector;
  // associates エッジ(e5_rel: 無矢印・実線)を選び rel を depends(破線・開矢)へ変更
  ed.select({ kind: 'edge', id: 'e5_rel' });
  const before = (() => { const e = ed.model.edges.find(e => e.id === 'e5_rel'); return { rel: e.rel, arrowEnd: e.arrowEnd, line: e.line }; })();
  const relLabel = [...box.querySelectorAll('label')].find(l => l.textContent.startsWith('rel'));
  const sel = relLabel.nextElementSibling;
  const isSelect = sel.tagName === 'SELECT';
  const optCount = sel.options.length; // '' + 15 vocab = 16
  sel.value = 'depends'; sel.dispatchEvent(new Event('change'));
  const e = ed.model.edges.find(e => e.id === 'e5_rel');
  const after = { rel: e.rel, arrowEnd: e.arrowEnd, line: e.line, preset: e.preset };
  // 関係パネル: from ノード a を選ぶと rel 名が出る
  ed.select({ kind: 'node', id: 'a' });
  const relKinds = [...document.querySelectorAll('.de-relrow .de-relkind')].map(x => x.textContent);
  // JSON 往復: rel が保存形式に残る
  const jsonHasDepends = /"rel"\s*:\s*"depends"/.test(JSON.stringify(ed.project));
  return { isSelect, optCount, before, after, relKinds, jsonHasDepends };
});
ok('mbse3: inspector rel select changes look immediately + clears preset',
  s3insp.isSelect && s3insp.optCount === 16 &&
  s3insp.before.arrowEnd === 'none' && s3insp.before.line === 'solid' &&
  s3insp.after.rel === 'depends' && s3insp.after.arrowEnd === 'arrow-open' && s3insp.after.line === 'dashed' &&
  s3insp.after.preset === undefined, JSON.stringify(s3insp));
ok('mbse3: relations panel shows rel name + rel survives JSON round-trip',
  s3insp.relKinds.includes('depends') && s3insp.jsonHasDepends, JSON.stringify({ relKinds: s3insp.relKinds, jsonHasDepends: s3insp.jsonHasDepends }));

// ── 12. (MBSE Stage 4.0) グローバル台帳のデータ面（UIなし・後方互換） ──
// 最重要ハードゲート＝台帳を持たない既存図のラウンドトリップが S4.0 で完全 no-op であること。
// projectToJSON は window 非露出なので model.js を node で直叩きし、不変条件をバイト単位で断言する。
{
  const { normalizeProject, projectToJSON, validateProject,
    occurrencesOf, edgeOccurrencesOf, relationsOf, entityById, relationById, childEntities, rootEntities } = Model;
  const load = p => JSON.parse(readFileSync(join(REPO, p), 'utf8'));
  // NOTE: SAMPLE_JSON は MBSE デモ台帳を持つので ledger-less ではない。
  // no-op ハードゲートは真に台帳を持たない example 4 種で断言する。見本の台帳肯定回帰は別ブロック参照。
  const LEDGERLESS = [
    ['acc_sab', ENGINE + '/examples/acc_sab.json'],
    ['foundry', ENGINE + '/examples/foundry_ontology.json'],
    ['uml', ENGINE + '/examples/uml_semantics.json'],
    ['drilldown', ENGINE + '/examples/drilldown_project.json'],
  ];
  // (a) ハードゲート: 台帳なし図の保存形式に entities/relations/index/__ が一切出ず、二重往復でバイト安定
  const noop = LEDGERLESS.map(([label, p]) => {
    const raw = load(p);
    const json1 = projectToJSON(normalizeProject(structuredClone(raw)));
    const json2 = projectToJSON(normalizeProject(JSON.parse(json1)));
    const parsed = JSON.parse(json1);
    return {
      label,
      clean: !('entities' in parsed) && !('relations' in parsed) && !('graph' in parsed) && !('index' in parsed) && !/"__[A-Za-z0-9_]*"\s*:/.test(json1),
      stable: json1 === json2,
    };
  });
  ok('s40: ledger-less diagrams serialize with NO entities/relations/graph/index/__ (no-op hard gate)',
    noop.every(r => r.clean), JSON.stringify(noop));
  ok('s40: ledger-less round-trip is byte-stable across double pass',
    noop.every(r => r.stable), JSON.stringify(noop.map(r => ({ [r.label]: r.stable }))));

  // (b) 派生インデックスは Map・非シリアライズ。in-memory proj.index は Map 群であること
  {
    const proj = normalizeProject(load(SAMPLE_JSON));
    const idxIsMaps = proj.index && [proj.index.entities, proj.index.occurrences, proj.index.relByEntity].every(m => m instanceof Map);
    const serialized = projectToJSON(proj);
    ok('s40: derived index is Maps in-memory but never serialized',
      idxIsMaps && !serialized.includes('"index"') && !serialized.includes('"occurrences"'),
      JSON.stringify({ idxIsMaps, serHasIndex: serialized.includes('"index"') }));
  }

  // (c) entity-backed: 実体化(label←name/type/icon/props)・override 優先・実体化剥がし・entityId 残存・二重往復安定
  const S4 = {
    project: { id: 'DGP-s4', title: 's4', entry: 'd1' },
    entities: [
      { id: 'E1', type: 'server', name: 'Foundation', sublabel: 'core', icon: 'server', props: { status: 'baselined', provenance: 'doc', tags: ['x'] } },
      { id: 'E2', type: 'db', name: 'Ledger', icon: 'db', props: { status: 'draft' } },
      { id: 'E3', type: 'block', name: 'Child', parent: 'E1' },
    ],
    relations: [{ id: 'R1', rel: 'realizes', from: 'E1', to: 'E2' }],
    diagrams: [
      { meta: { id: 'd1', projection: 'flat' },
        nodes: [
          { id: 'n1', x: 0, y: 0, w: 1, h: 1, entityId: 'E1' },
          { id: 'n2', x: 9, y: 0, w: 1, h: 1, entityId: 'E2' },
          { id: 'nd', x: 0, y: 9, w: 1, h: 1, entityId: 'GHOST', label: 'Dangling' }, // dangling
        ],
        edges: [{ id: 'e1', from: 'n1', to: 'n2', relationId: 'R1' }], groups: [] },
      { meta: { id: 'd2', projection: 'flat' },
        nodes: [{ id: 'm1', x: 0, y: 0, w: 1, h: 1, entityId: 'E1', label: 'OverrideName' }], edges: [], groups: [] },
    ],
  };
  const proj4 = normalizeProject(structuredClone(S4));
  const n1 = proj4.diagrams[0].nodes.find(n => n.id === 'n1');
  const nd = proj4.diagrams[0].nodes.find(n => n.id === 'nd');
  const e1 = proj4.diagrams[0].edges.find(e => e.id === 'e1');
  const m1 = proj4.diagrams[1].nodes.find(n => n.id === 'm1');
  const materialize = {
    label: n1.label === 'Foundation', type: n1.type === 'server', icon: n1.icon === 'server', sublabel: n1.sublabel === 'core',
    props: n1.props.status === 'baselined' && n1.props.provenance === 'doc' && Array.isArray(n1.props.tags),
    inh: Array.isArray(n1.__inherited) && n1.__inherited.includes('label') && n1.__inherited.includes('icon'),
    override: m1.label === 'OverrideName' && !(m1.__inherited || []).includes('label'), // 明示 label は継承しない
    danglingGraceful: nd.label === 'Dangling' && !nd.__entity,
    relDerived: e1.rel === 'realizes' && e1.line === 'dashed' && e1.arrowEnd === 'triangle-open' && e1.__inheritedRel === true,
  };
  ok('s40: entity-backed nodes materialize label/type/icon/sublabel/props; override wins; dangling graceful; relationId derives look',
    Object.values(materialize).every(Boolean), JSON.stringify(materialize));

  // 実体化剥がし: 保存形式に __/実体化ラベルが消え entityId/relationId は残る・二重往復安定
  const s4out1 = projectToJSON(proj4);
  const s4out2 = projectToJSON(normalizeProject(JSON.parse(s4out1)));
  const parsed4 = JSON.parse(s4out1);
  const pn1 = parsed4.diagrams[0].nodes.find(n => n.id === 'n1');
  const pe1 = parsed4.diagrams[0].edges.find(e => e.id === 'e1');
  const strip = {
    entityIdKept: pn1.entityId === 'E1',
    inheritedLabelStripped: !('label' in pn1) && !('icon' in pn1) && !('type' in pn1),
    noDunder: !/"__[A-Za-z0-9_]*"\s*:/.test(s4out1),
    relationIdKept: pe1.relationId === 'R1' && !('rel' in pe1),
    // G1: 保存は常に graph.*（旧 entities/relations キーでは書き出さない）
    ledgerKept: Array.isArray(parsed4.graph.nodes) && parsed4.graph.nodes.length === 3 && parsed4.graph.edges.length === 1
      && !('entities' in parsed4) && !('relations' in parsed4),
    byteStable: s4out1 === s4out2,
  };
  ok('s40: projectToJSON strips materialized fields + __ but keeps entityId/relationId + ledger; byte-stable',
    Object.values(strip).every(Boolean), JSON.stringify(strip));

  // (d) 双方向トレース・ヘルパ: occurrence 2・relations・childEntities・rootEntities
  const helpers = {
    occE1: occurrencesOf(proj4, 'E1').length === 2,
    edgeOccR1: edgeOccurrencesOf(proj4, 'R1').length === 1,
    relE1: relationsOf(proj4, 'E1').map(r => r.id).join() === 'R1',
    entName: entityById(proj4, 'E2')?.name === 'Ledger',
    relRel: relationById(proj4, 'R1')?.rel === 'realizes',
    child: childEntities(proj4, 'E1').map(e => e.id).join() === 'E3',
    root: rootEntities(proj4).map(e => e.id).sort().join() === 'E1,E2',
  };
  ok('s40: trace helpers (occurrencesOf=2, relationsOf, childEntities, rootEntities) resolve via derived index',
    Object.values(helpers).every(Boolean), JSON.stringify(helpers));

  // (e) validateProject: 重複 entity.id/relation.id = error、dangling entityId/relationId・端点欠落 = warning（error にしない）
  const vDup = validateProject({ project: {}, entities: [{ id: 'E1' }, { id: 'E1' }], relations: [{ id: 'R1', from: 'E1', to: 'E1' }, { id: 'R1', from: 'E1', to: 'E1' }], diagrams: [{ meta: { id: 'd1' }, nodes: [], edges: [] }] });
  const vDangle = validateProject(S4); // dangling entityId 'GHOST' あり
  const valid = {
    dupEntityError: vDup.errors.some(e => e.includes('エンティティID重複')),
    dupRelError: vDup.errors.some(e => e.includes('関係ID重複')),
    danglingIsWarningNotError: vDangle.errors.length === 0 && vDangle.warnings.some(w => w.includes('GHOST')),
  };
  ok('s40: validateProject flags duplicate ids as error, dangling refs as warning (AI-editable, still loadable)',
    Object.values(valid).every(Boolean), JSON.stringify(valid));
}

// (f) ブラウザ: entity-backed プロジェクトを ?src なしで loadProject し 3投影で描画・page error 0・
//     materialized label が描画され、JSON タブ(toJSON)に __/index が出ず entityId は残る
await page.goto(BASE + APP);
await page.waitForTimeout(800);
const S4B = {
  project: { id: 'DGP-s4b', title: 's4b', entry: 'd1' },
  entities: [
    { id: 'E1', type: 'server', name: 'Foundation', sublabel: 'core', icon: 'server', props: { provenance: 'doc' } },
    { id: 'E2', type: 'db', name: 'Ledger', icon: 'db' },
  ],
  relations: [{ id: 'R1', rel: 'realizes', from: 'E1', to: 'E2' }],
  diagrams: [{
    meta: { id: 'd1', projection: 'flat' },
    nodes: [{ id: 'n1', x: 80, y: 80, w: 150, h: 70, entityId: 'E1' }, { id: 'n2', x: 340, y: 80, w: 150, h: 70, entityId: 'E2' }],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', relationId: 'R1' }], groups: [],
  }],
};
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S4B);
await page.waitForTimeout(500);
const s4flat = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const labels = [...document.querySelectorAll('[data-renderer="flat"] text')].map(t => t.textContent);
  ed.setRightTab('json');
  const jsonTab = ed.jsonArea.value; // toJSON(this.model)：台帳実体化を剥がした単図 JSON
  return {
    flatLabelsOK: labels.includes('Foundation') && labels.includes('Ledger'),
    jsonHasEntityId: jsonTab.includes('"entityId"'),
    jsonNoDunder: !/"__[A-Za-z0-9_]*"\s*:/.test(jsonTab),
    jsonNoIndex: !jsonTab.includes('"index"'),
    jsonNoMaterializedLabel: !/"label"\s*:\s*"Foundation"/.test(jsonTab), // 実体化ラベルは保存形式に出ない
  };
});
await page.locator('.de-iconbar button[data-projection="iso"]').click();
await page.waitForTimeout(700);
const s4iso = await page.evaluate(() => document.querySelectorAll('[data-renderer="iso"] *').length > 0);
await page.locator('.de-iconbar button[data-projection="webgl"]').click();
await page.waitForTimeout(2200);
const s4webgl = await page.evaluate(() => !!window.diagramEditor.renderer.scene);
ok('s40(browser): entity-backed project renders materialized labels in flat; iso/webgl no crash; JSON tab clean (entityId kept, no __/index/materialized label)',
  s4flat.flatLabelsOK && s4flat.jsonHasEntityId && s4flat.jsonNoDunder && s4flat.jsonNoIndex && s4flat.jsonNoMaterializedLabel && s4iso && s4webgl,
  JSON.stringify({ ...s4flat, s4iso, s4webgl }));

// ── 13. (MBSE Stage 4.1) 読取専用トレースUI（renderEntityTrace / jumpToOccurrence） ──
// entityId 参照ノード選択時、右 props ペインに「エンティティ・トレース」を表示（S4.0 台帳データ面の上の UI のみ）。
// 出現(Used in): occurrencesOf の全 {diagramId,nodeId}。現ノードは ◉ .current、他は ↗（クリックで図跨ぎジャンプ）。
// 関係台帳: relationsOf の型付き関係を →/← 相手entity名 rel名 で表示（クリックで相手出現図へ／相手未配置は disabled）。
// 回帰観点: ①entity-backed 選択で見出し+entity id/name+出現2行(◉/↗)+関係行 ②出現↗行クリックで別図へ遷移&ノード選択
// ③関係行クリックで相手エンティティの出現図へ遷移 ④dangling entityId は「未配置」表示で例外なし・相手未配置は disabled
// ⑤【後方互換・最重要】entityId を持たない既存図では見出しが一切出ない（S1-3 の props/関係パネルは継続）。
const S41 = {
  project: { id: 'DGP-s41', title: 'S4.1', entry: 'd1' },
  entities: [
    { id: 'E1', type: 'server', name: 'Foundation', sublabel: 'core', icon: 'server', props: { provenance: 'doc' } },
    { id: 'E2', type: 'db', name: 'Ledger', icon: 'db' },
    { id: 'E3', type: 'block', name: 'Orphan' }, // どの図にも未配置 → 関係行 disabled
  ],
  relations: [
    { id: 'R1', rel: 'realizes', from: 'E1', to: 'E2' },
    { id: 'R2', rel: 'depends', from: 'E1', to: 'E3' }, // E3 未配置 → disabled
  ],
  diagrams: [
    { meta: { id: 'd1', title: 'Diagram One', projection: 'flat' },
      nodes: [
        { id: 'n1', x: 80, y: 80, w: 150, h: 70, entityId: 'E1' },
        { id: 'n2', x: 340, y: 80, w: 150, h: 70, entityId: 'E2' },
        { id: 'nd', x: 80, y: 220, w: 150, h: 70, entityId: 'GHOST', label: 'Dangling' }, // dangling
      ], edges: [{ id: 'e1', from: 'n1', to: 'n2', relationId: 'R1' }], groups: [] },
    { meta: { id: 'd2', title: 'Diagram Two', projection: 'flat' },
      nodes: [{ id: 'm1', x: 120, y: 120, w: 150, h: 70, entityId: 'E1' }], edges: [], groups: [] },
  ],
};
await page.goto(BASE + APP);
await page.waitForTimeout(900);
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S41);
await page.waitForTimeout(400);
// ① 同一 entity(E1) を 2 図に配置。n1(E1) 選択でトレース見出し・entity id/name・出現2行(◉現在/↗別図)・関係台帳2行
const trace = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.select({ kind: 'node', id: 'n1' });
  const box = ed.inspector;
  const heading = [...box.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('エンティティ・トレース'));
  const idName = [...box.querySelectorAll('.de-help')].some(h => /entity:\s*E1.*Foundation/.test(h.textContent));
  const occ = [...box.querySelectorAll('[data-role="trace-occurrences"] .de-relrow')];
  const rel = [...box.querySelectorAll('[data-role="trace-relations"] .de-relrow')];
  return {
    heading, idName,
    occCount: occ.length,
    occDirs: occ.map(r => r.querySelector('.de-reldir').textContent),
    occCurrent: occ.map(r => r.classList.contains('current')),
    occTitles: occ.map(r => r.querySelector('.de-relother').textContent),
    relCount: rel.length,
    relKinds: rel.map(r => r.querySelector('.de-relkind').textContent),
    relDisabled: rel.map(r => r.disabled),
  };
});
ok('mbse41: entity-backed node shows trace heading + id/name + 2 occurrences (◉ current / ↗ other) + typed relations',
  trace.heading && trace.idName &&
  trace.occCount === 2 && trace.occDirs.join() === '◉,↗' &&
  trace.occCurrent[0] === true && trace.occCurrent[1] === false &&
  trace.occTitles.join() === 'Diagram One,Diagram Two' &&
  trace.relCount === 2 && trace.relKinds.join() === 'realizes,depends' &&
  trace.relDisabled[0] === false && trace.relDisabled[1] === true,
  JSON.stringify(trace));

// ② 出現↗行クリック → 別図(d2)へ遷移し該当ノード(m1)が選択される（相互トレース・図切替→選択順）
const occJump = await page.evaluate(() => {
  const box = window.diagramEditor.inspector;
  [...box.querySelectorAll('[data-role="trace-occurrences"] .de-relrow')].find(r => r.querySelector('.de-reldir').textContent === '↗').click();
  const ed = window.diagramEditor;
  return { currentId: ed.currentId, sel: ed.selection?.id, kind: ed.selection?.kind };
});
ok('mbse41: occurrence ↗ row jumps across diagrams (goToDiagram then select node)',
  occJump.currentId === 'd2' && occJump.sel === 'm1' && occJump.kind === 'node', JSON.stringify(occJump));

// ③ 関係台帳行クリック → 相手エンティティ(E2)の出現図(d1/n2)へ遷移
const relJump = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'node', id: 'n1' });
  const box = ed.inspector;
  [...box.querySelectorAll('[data-role="trace-relations"] .de-relrow')].find(r => r.querySelector('.de-relkind').textContent === 'realizes').click();
  return { currentId: ed.currentId, sel: ed.selection?.id };
});
ok('mbse41: relation-row click jumps to counterpart entity occurrence (E1→R1→E2 lands on d1/n2)',
  relJump.currentId === 'd1' && relJump.sel === 'n2', JSON.stringify(relJump));

// ④ dangling entityId(GHOST): 見出しは出るが「未配置」表示・出現リストなし・例外なし。相手未配置の関係行は disabled で無反応
const dangling = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'node', id: 'nd' });
  const box = ed.inspector;
  const heading = [...box.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('エンティティ・トレース'));
  const notPlaced = [...box.querySelectorAll('.de-help')].some(h => h.textContent.includes('GHOST') && h.textContent.includes('未配置'));
  const hasOccList = !!box.querySelector('[data-role="trace-occurrences"]');
  // 相手未配置(E3)の関係行 disabled クリックは currentId を変えない
  ed.select({ kind: 'node', id: 'n1' });
  const before = ed.currentId;
  const drow = [...box.querySelectorAll('[data-role="trace-relations"] .de-relrow')].find(r => r.disabled);
  drow?.click();
  return { heading, notPlaced, hasOccList, disabledNoop: ed.currentId === before && !!drow?.disabled };
});
ok('mbse41: dangling entityId shows 未配置 gracefully (heading, no occurrence list, no crash) + unplaced relation row disabled/no-op',
  dangling.heading && dangling.notPlaced && dangling.hasOccList === false && dangling.disabledNoop, JSON.stringify(dangling));

// ⑤【後方互換・最重要】entityId を持たない既存図では trace 見出しが一切出ない（S1-3 の props/関係パネルは継続）
const s41compat = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const ex = ed.options.examples.find(e => e.label.includes('Foundry')) || ed.options.examples[0];
  ed.loadProject(structuredClone(ex.data));
  ed.select({ kind: 'node', id: ed.model.nodes[0].id });
  const box = ed.inspector;
  return {
    label: ex.label,
    noTraceHeading: ![...box.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('エンティティ・トレース')),
    noTraceOcc: !box.querySelector('[data-role="trace-occurrences"]'),
    stillHasRelations: !!box.querySelector('.de-relations[data-role="relations"]'), // S1 関係パネルは継続
  };
});
ok('mbse41: NO trace UI on entityId-less existing diagrams; S1-3 relations panel still present (backward compat)',
  s41compat.noTraceHeading && s41compat.noTraceOcc && s41compat.stillHasRelations, JSON.stringify(s41compat));

// ── 14. (MBSE Stage 4.2) エンティティ階層ツリー＋検索ブラウザ（editor.js + theme.css のみ・保存形式不変） ──
// 左サイドバー最上部「エンティティ台帳」.de-entsec（既定 .de-collapsed）に検索 input[data-role=entity-search] と
// 階層ツリー .de-enttree[data-role=entity-tree]。rootEntities→childEntities を visited 付き再帰で描画（cycle 安全・字下げ depth*14+8px）。
// 各行 .de-entrow[data-entity] = name(.de-entname) + 出現数バッジ(.de-entcount ·N)。クリックで jumpToEntity（初出図・現在図優先／未配置は状態メッセージのみ）。
// 検索文字があれば name/id 部分一致でフラット絞り込み（先頭200件）。台帳が空なら .de-entsec は .de-collapsed で非表示（後方互換）。
// 回帰観点: ①階層＋字下げ＋出現数バッジ（多重配置=·2）②cycle 安全（相互 parent でハングせず各1回・取り残しはフラット）
// ③root 判定（parent 無し/dangling parent が root、子は字下げ）④検索フラット化＋クリアで復帰 ⑤配置済み→ジャンプ（現在図優先）／未配置→無遷移・状態のみ
// ⑥【後方互換・最重要】台帳なし図(Foundry)・見本 ?src では .de-entsec が collapsed かつ非表示(offsetParent null)。
const S42 = {
  project: { id: 'DGP-s42', title: 'S4.2', entry: 'd1' },
  entities: [
    { id: 'E-root', type: 'block', name: 'Root System' },              // root (parent 無し)
    { id: 'E-sub', type: 'server', name: 'Sub Module', parent: 'E-root' },
    { id: 'E-leaf', type: 'db', name: 'Leaf Store', parent: 'E-sub' }, // 未配置（どの図にも無い）
    { id: 'E-alt', type: 'block', name: 'Alt Root' },                  // 別 root
    { id: 'E-dp', type: 'block', name: 'Dangling Parent', parent: 'NOPE' }, // dangling parent → root
    { id: 'E-cycA', type: 'block', name: 'Cycle A', parent: 'E-cycB' }, // 相互参照
    { id: 'E-cycB', type: 'block', name: 'Cycle B', parent: 'E-cycA' },
  ],
  relations: [],
  diagrams: [
    { meta: { id: 'd1', title: 'Diagram One', projection: 'flat' },
      nodes: [
        { id: 'n1', x: 80, y: 80, w: 150, h: 70, entityId: 'E-root' },
        { id: 'n2', x: 300, y: 80, w: 150, h: 70, entityId: 'E-sub' }, // E-sub 出現1
        { id: 'n3', x: 80, y: 220, w: 150, h: 70, entityId: 'E-alt' },
      ], edges: [], groups: [] },
    { meta: { id: 'd2', title: 'Diagram Two', projection: 'flat' },
      nodes: [{ id: 'm1', x: 120, y: 120, w: 150, h: 70, entityId: 'E-sub' }], edges: [], groups: [] }, // E-sub 出現2
  ],
};
await page.goto(BASE + APP);
await page.waitForTimeout(900);
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S42);
await page.waitForTimeout(400);

// ① 階層ツリー描画＋字下げ＋出現数バッジ（cycle 安全＝7 entity が各1回・unique 7・ハングなし）
await expandEntityTree(page);   // 木の構造を測る検査なので、畳まれた既定を開いてから
const tree = await page.evaluate(() => {
  const sec = document.querySelector('.de-entsec');
  const rows = [...document.querySelectorAll('[data-role="entity-tree"] .de-entrow')];
  const byId = Object.fromEntries(rows.map(r => [r.dataset.entity, {
    name: r.querySelector('.de-entname').textContent,
    count: r.querySelector('.de-entcount').textContent,
    pl: parseInt(r.style.paddingLeft, 10),
  }]));
  return {
    secVisible: !sec.classList.contains('de-collapsed'),
    rowCount: rows.length,
    unique: new Set(rows.map(r => r.dataset.entity)).size,
    order: rows.map(r => r.dataset.entity),
    byId,
    hasSearch: !!document.querySelector('[data-role="entity-search"]'),
  };
});
ok('mbse42: entity ledger tree renders hierarchy with indentation + occurrence badges (multi-placed = ·2)',
  tree.secVisible && tree.hasSearch && tree.rowCount === 7 && tree.unique === 7 &&
  tree.byId['E-root'].pl === 6 && tree.byId['E-sub'].pl === 21 && tree.byId['E-leaf'].pl === 36 &&
  tree.byId['E-sub'].count === '·2' && tree.byId['E-root'].count === '·1' && tree.byId['E-leaf'].count === '',
  JSON.stringify(tree));

// ② cycle 安全＋root 判定: 相互 parent(E-cycA/E-cycB) はハングせず各1回フラット(pl 8)。parent 無し/dangling parent は root(pl 8)、子は字下げ
ok('mbse42: cycle-safe (mutual parent) + root detection (parentless/dangling-parent are roots, children indented)',
  tree.byId['E-cycA'].pl === 6 && tree.byId['E-cycB'].pl === 6 &&
  tree.byId['E-alt'].pl === 6 && tree.byId['E-dp'].pl === 6 &&
  tree.byId['E-sub'].pl > 8 && tree.byId['E-leaf'].pl > tree.byId['E-sub'].pl &&
  tree.rowCount === tree.unique && tree.rowCount === 7,
  JSON.stringify({ cycA: tree.byId['E-cycA'].pl, cycB: tree.byId['E-cycB'].pl, dp: tree.byId['E-dp'].pl, order: tree.order }));

// ③ 検索フラット化（name/id 部分一致）＋クリアで階層に復帰
await page.fill('[data-role="entity-search"]', 'sub');
await page.waitForTimeout(150);
const searched = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('[data-role="entity-tree"] .de-entrow')];
  return { ids: rows.map(r => r.dataset.entity), pls: rows.map(r => parseInt(r.style.paddingLeft, 10)) };
});
await page.fill('[data-role="entity-search"]', '');
await page.waitForTimeout(150);
const clearedCount = await page.evaluate(() => document.querySelectorAll('[data-role="entity-tree"] .de-entrow').length);
ok('mbse42: search flattens to name/id substring matches; clear returns to full hierarchy',
  searched.ids.length === 1 && searched.ids[0] === 'E-sub' && searched.pls[0] === 6 && clearedCount === 7,
  JSON.stringify({ searched, clearedCount }));

// ④ 配置済みクリック→初出図へジャンプ（現在図優先）。⑤ 未配置クリック→無遷移＋状態メッセージ・クラッシュなし
const jump = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.goToDiagram('d2'); // 現在 d2（E-sub は d2/m1 と d1/n2 に配置）→ 現在図優先で d2/m1
  document.querySelector('[data-role="entity-tree"] .de-entrow[data-entity="E-sub"]').click();
  const subJump = { currentId: ed.currentId, sel: ed.selection?.id };
  // E-root は d1 のみ → d1/n1 へ図跨ぎジャンプ
  document.querySelector('[data-role="entity-tree"] .de-entrow[data-entity="E-root"]').click();
  const rootJump = { currentId: ed.currentId, sel: ed.selection?.id, kind: ed.selection?.kind };
  // 未配置 E-leaf → 遷移せず状態メッセージのみ（例外なし）
  const before = ed.currentId;
  document.querySelector('[data-role="entity-tree"] .de-entrow[data-entity="E-leaf"]').click();
  return { subJump, rootJump, unplacedNoNav: ed.currentId === before, unplacedSel: ed.selection?.id };
});
ok('mbse42: placed entity click jumps to occurrence (current-diagram-first); unplaced entity click = no navigation + status only (no crash)',
  jump.subJump.currentId === 'd2' && jump.subJump.sel === 'm1' &&
  jump.rootJump.currentId === 'd1' && jump.rootJump.sel === 'n1' && jump.rootJump.kind === 'node' &&
  jump.unplacedNoNav === true,
  JSON.stringify(jump));

// ⑥【後方互換・最重要】台帳なし図(Foundry + ACC SAB)で .de-entsec が collapsed かつ非表示(offsetParent null / display none)
// NOTE: SAMPLE_JSON は MBSE デモ台帳を持つので ledger-less の代表から外し、真に台帳を持たない
//       2 example(Foundry/ACC SAB)で断言する。見本の「台帳あり=entsec 可視+ツリー描画」は別ブロックで肯定検証。
const compatLedgerLess = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const check = (needle) => {
    const ex = ed.options.examples.find(e => e.label.includes(needle));
    ed.loadProject(structuredClone(ex.data));
    const sec = document.querySelector('.de-entsec');
    return { label: ex.label, collapsed: sec.classList.contains('de-collapsed'), notVisible: sec.offsetParent === null, disp: getComputedStyle(sec).display };
  };
  return { compatFoundry: check('Foundry'), compatAcc: check('ACC SAB') };
});
const { compatFoundry, compatAcc } = compatLedgerLess;
ok('mbse42: ledger-less diagrams (Foundry + ACC SAB) keep .de-entsec collapsed AND not visible (backward compat)',
  compatFoundry.collapsed && compatFoundry.notVisible && compatFoundry.disp === 'none' &&
  compatAcc.collapsed && compatAcc.notVisible && compatAcc.disp === 'none',
  JSON.stringify({ compatFoundry, compatAcc }));

// ── 15. (MBSE Stage 4.3) Promote: node→entity / edge→relation ＋ de-dup 統合 ──
// editor.js: promoteNodeToEntity（entityId 採番→entity{name/type/sublabel/icon/props}→proj.entities push・
//   実体化フィールドを node から delete＝台帳から再実体化）／findSimilarNodes+mergeNodeIntoEntity（同名同型 de-dup）／
//   promoteEdgeToRelation（両端 entityId 前提・relationId 採番→proj.relations）／rebuildLedger（projectToJSON→normalizeProject 再構築・選択保持・pushHistory）。
// 回帰観点: ①node 昇格=entities+1・entityId 付与・実体化剥がし（保存 JSON は entityId のみ・二重化なし）・描画不変・trace 出現・byte 安定
//   ②de-dup=同名同型のみ候補・merge で occ=2・label 復元・sublabel override 保持・異名/異型は候補外
//   ③edge 昇格=両端未昇格で disabled・両端昇格で relations+1・relationId・見た目不変
//   ④undo=昇格/統合/edge の直後 undo で直前スナップショットへ byte 完全復帰（node/edge が図ローカルへ）
//   ⑤後方互換=ledger-less(?src)で昇格ボタンは出るが未押下なら entities/relations 空（注入なし）・ledger-less 二重往復 byte 安定（rebuildLedger no-op 不変条件）
//   ⑥theme 保持=ダークで昇格しても rebuildLedger 後もダークのまま（meta.theme 生存）
//   ⑦label 無しノード昇格は entity.name=node.id にフォールバック（documented・opt-in）
const S43 = () => ({
  project: { id: 'DGP-s43', title: 'S4.3', entry: 'd1' },
  diagrams: [
    { meta: { id: 'd1', title: 'Diagram One', projection: 'flat' },
      nodes: [
        { id: 'n1', x: 80, y: 80, w: 150, h: 70, type: 'server', label: 'Alpha', sublabel: 'core', icon: 'server', props: { provenance: 'doc', status: 'draft' } },
        { id: 'n2', x: 340, y: 80, w: 150, h: 70, type: 'db', label: 'Beta', icon: 'db' },
      ], edges: [{ id: 'e1', from: 'n1', to: 'n2', rel: 'realizes' }], groups: [] },
    { meta: { id: 'd2', title: 'Diagram Two', projection: 'flat' },
      nodes: [
        { id: 'm1', x: 120, y: 120, w: 150, h: 70, type: 'server', label: 'Alpha', sublabel: 'variant', icon: 'server' }, // same name+type as n1 → dedup candidate
        { id: 'm2', x: 340, y: 120, w: 150, h: 70, type: 'block', label: 'Alpha' },  // same name, diff type → NOT a candidate
        { id: 'm3', x: 120, y: 260, w: 150, h: 70, type: 'server', label: 'Gamma' }, // diff name → NOT a candidate
      ], edges: [], groups: [] },
  ],
});
await page.goto(BASE + APP);
await page.waitForTimeout(900);
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S43());
await page.waitForTimeout(400);

// ① node 昇格: 図ローカル n1 選択→「エンティティ化」→ entities+1・entityId・実体化剥がし・描画不変・trace 出現・保存 JSON 二重化なし
const s43prom = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.select({ kind: 'node', id: 'n1' });
  const before = [...document.querySelectorAll('[data-renderer="flat"] text')].map(t => t.textContent).sort();
  const btn = [...ed.inspector.querySelectorAll('button')].find(b => b.textContent.includes('エンティティ化'));
  const hadBtn = !!btn;
  btn.click();
  const n1 = ed.model.nodes.find(n => n.id === 'n1');
  const after = [...document.querySelectorAll('[data-renderer="flat"] text')].map(t => t.textContent).sort();
  ed.select({ kind: 'node', id: 'n1' });
  const box = ed.inspector;
  const traceHeading = [...box.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('エンティティ・トレース'));
  const savedJson = ed.hist[ed.histIdx].json;
  const saved = JSON.parse(savedJson);
  const sn1 = saved.diagrams[0].nodes.find(n => n.id === 'n1');
  const ent = saved.graph.nodes[0];
  return {
    hadBtn, entLen: ed.project.entities.length, entityId: n1.entityId,
    renderUnchanged: before.join('|') === after.join('|'), before,
    traceHeading,
    // 保存 JSON: n1 は entityId のみ（materialized 剥がし）・entity が name/type/sublabel/icon/props を保持
    savedNodeKeys: Object.keys(sn1).sort(),
    savedNodeCleanOfMaterialized: !('label' in sn1) && !('type' in sn1) && !('sublabel' in sn1) && !('icon' in sn1) && !('props' in sn1) && sn1.entityId === n1.entityId,
    entHoldsName: ent.name === 'Alpha' && ent.type === 'server' && ent.sublabel === 'core' && ent.icon === 'server' && ent.props?.provenance === 'doc',
    savedJson,
  };
});
// byte-stable double pass on the promoted project (Model は node 側で厳密検証)
const s43byte = (() => {
  const j1 = s43prom.savedJson;
  const p1 = Model.projectToJSON(Model.normalizeProject(JSON.parse(j1)));
  const p2 = Model.projectToJSON(Model.normalizeProject(JSON.parse(p1)));
  return { stable1: p1 === j1, stable2: p2 === p1 };
})();
ok('mbse43: node promote creates entity (+1), sets entityId, strips materialized fields (clean saved node), render unchanged, trace appears',
  s43prom.hadBtn && s43prom.entLen === 1 && /^E-/.test(s43prom.entityId) &&
  s43prom.savedNodeCleanOfMaterialized && s43prom.entHoldsName &&
  s43prom.renderUnchanged && s43prom.traceHeading,
  JSON.stringify({ ...s43prom, savedJson: undefined }));
ok('mbse43: promoted project serializes byte-stable across double pass (materialize→strip idempotent, no duplication)',
  s43byte.stable1 && s43byte.stable2, JSON.stringify(s43byte));

// ② de-dup: 同名同型 m1 のみ候補（異型 m2 / 異名 m3 は出ない）→統合で occ=2・label 復元・sublabel override 保持
const s43dedup = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'node', id: 'n1' });
  const box = ed.inspector;
  const rows = [...box.querySelectorAll('[data-role="dedup-candidates"] .de-relrow')];
  const labels = rows.map(r => r.querySelector('.de-relother')?.textContent);
  // 統合
  rows[0].querySelector('button').click();
  const m1 = ed.project.diagrams.find(d => d.meta.id === 'd2').nodes.find(n => n.id === 'm1');
  const occ = (ed.project.index.occurrences.get('E-1') || []).length;
  // 保存 JSON では照合キー(label/type)が剥がれ entityId のみ・sublabel override(variant)は残る。
  // 一方 live モデルは rebuildLedger の再実体化で label/type が復元される（＝描画は Alpha のまま）。この二面性を分けて検証。
  const saved = JSON.parse(ed.hist[ed.histIdx].json);
  const sm1 = saved.diagrams.find(d => d.meta.id === 'd2').nodes.find(n => n.id === 'm1');
  // m1 のレンダリング（d2 へ移動）: label が entity から復元、sublabel override(variant)は保持
  ed.goToDiagram('d2');
  const d2texts = [...document.querySelectorAll('[data-renderer="flat"] text')].map(t => t.textContent);
  return {
    candCount: rows.length, labels,
    m1entityId: m1.entityId, liveLabelMaterialized: m1.label === 'Alpha', // 再実体化で live は Alpha
    savedNoRawLabel: !('label' in sm1), savedNoRawType: !('type' in sm1), savedSublabelOverride: sm1.sublabel, savedEntityId: sm1.entityId,
    occ, d2HasAlpha: d2texts.includes('Alpha'), d2HasVariant: d2texts.includes('variant'), d2HasGamma: d2texts.includes('Gamma'),
  };
});
ok('mbse43: de-dup lists ONLY same-name+type (excludes diff-type m2 & diff-name m3); merge → occurrencesOf=2, saved node strips match-keys (entityId only) + sublabel override kept, live render restored',
  s43dedup.candCount === 1 && s43dedup.labels.length === 1 && /m1/.test(s43dedup.labels[0]) &&
  s43dedup.m1entityId === 'E-1' && s43dedup.savedEntityId === 'E-1' &&
  s43dedup.savedNoRawLabel && s43dedup.savedNoRawType && s43dedup.savedSublabelOverride === 'variant' &&
  s43dedup.liveLabelMaterialized &&
  s43dedup.occ === 2 && s43dedup.d2HasAlpha && s43dedup.d2HasVariant && s43dedup.d2HasGamma,
  JSON.stringify(s43dedup));

// ③ edge 昇格: n2 未昇格 → ボタン disabled+title。n2 昇格後 → 有効 → relations+1・relationId・見た目不変・「台帳関係」表示
const s43edgeDisabled = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'edge', id: 'e1' });
  const btn = [...ed.inspector.querySelectorAll('button')].find(b => b.textContent.includes('関係を台帳化'));
  return { present: !!btn, disabled: btn?.disabled, hasTitle: !!btn?.title };
});
const s43edgeProm = await page.evaluate(() => {
  const ed = window.diagramEditor;
  // n2 を昇格
  ed.select({ kind: 'node', id: 'n2' });
  [...ed.inspector.querySelectorAll('button')].find(b => b.textContent.includes('エンティティ化')).click();
  ed.select({ kind: 'edge', id: 'e1' });
  const e1b = ed.model.edges.find(e => e.id === 'e1');
  const lookBefore = { arrowEnd: e1b.arrowEnd, line: e1b.line };
  const btn = [...ed.inspector.querySelectorAll('button')].find(b => b.textContent.includes('関係を台帳化'));
  const enabledNow = !btn.disabled;
  btn.click();
  const e1 = ed.model.edges.find(e => e.id === 'e1');
  ed.select({ kind: 'edge', id: 'e1' });
  // S4.4 で「台帳関係」表示は .de-help ラベル → h3 見出し（renderRelationEditor）へ移動。.de-help は「R-1: from→to」を持つ。
  const ledgerLabel = [...ed.inspector.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('台帳関係'))
    && [...ed.inspector.querySelectorAll('.de-help')].some(h => /R-1/.test(h.textContent));
  return {
    enabledNow, relLen: ed.project.relations.length, relationId: e1.relationId,
    rel: ed.project.relations[0],
    lookUnchanged: e1.arrowEnd === lookBefore.arrowEnd && e1.line === lookBefore.line && e1.arrowEnd === 'triangle-open' && e1.line === 'dashed',
    ledgerLabel,
  };
});
ok('mbse43: edge promote disabled until both ends are entities; then relations+1, relationId set, look unchanged, 台帳関係 label shown',
  s43edgeDisabled.present && s43edgeDisabled.disabled && s43edgeDisabled.hasTitle &&
  s43edgeProm.enabledNow && s43edgeProm.relLen === 1 && /^R-/.test(s43edgeProm.relationId) &&
  s43edgeProm.rel.from === 'E-1' && s43edgeProm.rel.to === 'E-2' && s43edgeProm.rel.rel === 'realizes' &&
  s43edgeProm.lookUnchanged && s43edgeProm.ledgerLabel,
  JSON.stringify({ s43edgeDisabled, s43edgeProm }));

// ④ undo: edge昇格→merge→node昇格 の順に undo し、各スナップショットへ byte 完全復帰（最終は台帳空・node が図ローカルへ）
const s43undo = await page.evaluate(() => {
  const ed = window.diagramEditor;
  // 現在の履歴を末尾から3回 undo（edge昇格 / n2昇格 / merge … の逆順）まで戻して台帳が空になるところを探す
  let guard = 0;
  while (ed.project.entities.length > 0 && ed.histIdx > 0 && guard++ < 20) ed.undo();
  const n1 = ed.model.nodes.find(n => n.id === 'n1') || ed.project.diagrams[0].nodes.find(n => n.id === 'n1');
  return {
    entLen: ed.project.entities.length, relLen: ed.project.relations.length,
    n1HasLabel: !!n1 && 'label' in n1, n1HasType: !!n1 && 'type' in n1, n1EntityId: n1?.entityId,
  };
});
ok('mbse43: undo fully reverts promote/merge/edge — ledger empties, node returns to diagram-local (label/type back, entityId gone)',
  s43undo.entLen === 0 && s43undo.relLen === 0 && s43undo.n1HasLabel && s43undo.n1HasType && s43undo.n1EntityId === undefined,
  JSON.stringify(s43undo));

// ⑤ theme 保持: ダークへトグル→昇格→rebuildLedger 後もダークのまま（meta.theme=mono-dark 生存）
await page.goto(BASE + APP);
await page.waitForTimeout(700);
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S43());
await page.waitForTimeout(300);
await page.getByRole('button', { name: '◐' }).click();
await page.waitForTimeout(300);
const s43theme = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const beforeTheme = document.documentElement.dataset.theme;
  ed.select({ kind: 'node', id: 'n1' });
  [...ed.inspector.querySelectorAll('button')].find(b => b.textContent.includes('エンティティ化')).click();
  return { beforeTheme, afterTheme: document.documentElement.dataset.theme, metaTheme: ed.model.meta.theme };
});
ok('mbse43: dark theme survives promote (rebuildLedger preserves meta.theme; no flip to light)',
  s43theme.beforeTheme === 'dark' && s43theme.afterTheme === 'dark' && s43theme.metaTheme === 'mono-dark',
  JSON.stringify(s43theme));

// ⑦ label 無しノード昇格は entity.name=node.id フォールバック（documented・opt-in）
const s43nolabel = await page.evaluate(() => {
  const ed = window.diagramEditor;
  ed.loadProject({ project: { id: 'D', title: 'P', entry: 'd1' }, diagrams: [{ meta: { id: 'd1', projection: 'flat' }, nodes: [{ id: 'nolbl', x: 80, y: 80, w: 150, h: 70, type: 'block' }], edges: [], groups: [] }] });
  ed.select({ kind: 'node', id: 'nolbl' });
  [...ed.inspector.querySelectorAll('button')].find(b => b.textContent.includes('エンティティ化')).click();
  return { entName: ed.project.entities[0].name };
});
ok('mbse43: label-less node promote falls back to entity.name = node.id (documented, opt-in)',
  s43nolabel.entName === 'nolbl', JSON.stringify(s43nolabel));

// ⑥【後方互換・最重要】ledger-less(Foundry) で昇格ボタンは出るが未押下なら entities/relations 空（注入なし）＋ ledger-less 二重往復 byte 安定（rebuildLedger no-op 不変条件）
// NOTE: SAMPLE_JSON は MBSE デモ台帳を持つので ledger-less の代表を Foundry へ振り替え。
const s43compat = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const ex = ed.options.examples.find(e => e.label.includes('Foundry'));
  ed.loadProject(structuredClone(ex.data));
  ed.setLocked(false);              // §24「エンティティ化」は編集の入口なので読み取りモードでは出ない
  const nid = ed.model.nodes[0].id;
  ed.select({ kind: 'node', id: nid });
  const promoteBtn = [...ed.inspector.querySelectorAll('button')].some(b => b.textContent.includes('エンティティ化'));
  return { entLen: ed.project.entities.length, relLen: ed.project.relations.length, promoteBtn, savedJson: ed.hist[ed.histIdx].json };
});
// ledger-less の二重往復 byte 安定（rebuildLedger が台帳空なら no-op である不変条件）
const foundryStable = (() => {
  const j1 = s43compat.savedJson;
  const p1 = Model.projectToJSON(Model.normalizeProject(JSON.parse(j1)));
  return { stable: p1 === j1, noEntities: !/"entities"/.test(j1), noRelations: !/"relations"/.test(j1) };
})();
ok('mbse43: ledger-less (Foundry) shows promote button but injects NO entities/relations until pressed; ledger-less round-trip byte-stable (rebuildLedger no-op invariant)',
  s43compat.promoteBtn && s43compat.entLen === 0 && s43compat.relLen === 0 &&
  foundryStable.stable && foundryStable.noEntities && foundryStable.noRelations,
  JSON.stringify({ ...s43compat, savedJson: undefined, foundryStable }));

// ─── MBSE Stage 4.4: 台帳の編集（ledgerField → rebuildLedger で全出現へ伝播） ───
// 回帰観点: ① entity name 編集→2図の出現ノード label が一斉更新・保存で entity.name のみ更新（node は entityId のみ・二重化なし）・byte 安定
//   ② entity type 編集→両図の materialized type 更新・選択保持 ③ entity props(provenance=doc) 編集→両図に ✓ バッジ
//   ④ entity parent 編集→台帳ツリーの字下げが変わる ⑤ relation rel 編集: データ(rel/名前表示/保存)更新・選択保持（PASS）／見た目(arrow/line)更新（現状 BUG=赤ガード）
//   ⑥ 後方互換: ledger-less(Foundry)は node/edge 選択で台帳エディタ見出しが出ない・保存に entities/relations 無し
const S44 = () => ({
  project: { id: 'DGP-s44', title: 'S4.4', entry: 'd1' },
  entities: [
    { id: 'E-1', type: 'server', name: 'Alpha', sublabel: 'core', icon: 'server', props: { provenance: 'human' } },
    { id: 'E-2', type: 'db', name: 'Beta', icon: 'db' },
  ],
  relations: [{ id: 'R-1', rel: 'realizes', from: 'E-1', to: 'E-2' }],
  diagrams: [
    { meta: { id: 'd1', title: 'Diagram One', projection: 'flat' },
      nodes: [{ id: 'n1', x: 80, y: 90, w: 150, h: 70, entityId: 'E-1' }, { id: 'n2', x: 360, y: 90, w: 150, h: 70, entityId: 'E-2' }],
      edges: [{ id: 'e1', from: 'n1', to: 'n2', relationId: 'R-1' }], groups: [] },
    { meta: { id: 'd2', title: 'Diagram Two', projection: 'flat' },
      nodes: [{ id: 'm1', x: 120, y: 120, w: 150, h: 70, entityId: 'E-1' }], edges: [], groups: [] },
  ],
});
// ページ内 helper: 台帳セクション（見出しテキスト）配下の label を持つ input/select を返す（重複ラベル＝node override / edge 側と区別）
const LEDGER_FIELD_FN = `
  function ledgerFieldEl(box, headingText, labelText){
    const sec=[...box.querySelectorAll('.de-inspsec')].find(s=>s.querySelector('.de-inspsec-head') && s.querySelector('.de-inspsec-head').textContent.includes(headingText));
    if(!sec) return null;
    const body=sec.querySelector('.de-inspsec-body');
    if(!body) return null;
    // §8 の折りたたみ（詳細は既定 closed）。閉じていたら見出しを押して開いてから中を探す
    if(body.classList.contains('de-collapsed')) sec.querySelector('.de-inspsec-head').click();
    const l=[...body.querySelectorAll('label')].find(x=>x.textContent.includes(labelText));
    return l? l.nextElementSibling : null;
  }`;
await page.goto(BASE + APP);
await page.waitForTimeout(700);
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S44());
await page.waitForTimeout(300);

// ① entity name 編集→全出現へ伝播
const s44name = await page.evaluate((FN) => {
  eval(FN);
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'node', id: 'n1' });
  const headingPresent = [...ed.inspector.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('台帳エンティティ'));
  const nm = ledgerFieldEl(ed.inspector, '台帳エンティティ', 'name');
  const tag = nm.tagName;
  nm.value = 'AlphaRenamed'; nm.dispatchEvent(new Event('change', { bubbles: true }));
  const d1texts = [...document.querySelectorAll('[data-renderer="flat"] text')].map(t => t.textContent);
  // 選択保持 + インスペクタが編集値で再描画（node は materialized label=新名称）
  const selKind = ed.selection ? ed.selection.kind + ':' + ed.selection.id : null;
  ed.goToDiagram('d2');
  const d2texts = [...document.querySelectorAll('[data-renderer="flat"] text')].map(t => t.textContent);
  const saved = JSON.parse(ed.hist[ed.histIdx].json);
  const ent = saved.graph.nodes.find(e => e.id === 'E-1');
  const sn1 = saved.diagrams.find(d => d.meta.id === 'd1').nodes.find(n => n.id === 'n1');
  const sm1 = saved.diagrams.find(d => d.meta.id === 'd2').nodes.find(n => n.id === 'm1');
  return {
    headingPresent, tag,
    d1HasNew: d1texts.includes('AlphaRenamed'), d2HasNew: d2texts.includes('AlphaRenamed'),
    d1HasOld: d1texts.includes('Alpha'), selKind,
    entName: ent.name, n1NoLabel: !('label' in sn1), m1NoLabel: !('label' in sm1),
    n1Keys: Object.keys(sn1).sort(), savedJson: ed.hist[ed.histIdx].json,
  };
}, LEDGER_FIELD_FN);
const s44byte = (() => {
  const j1 = s44name.savedJson;
  const p1 = Model.projectToJSON(Model.normalizeProject(JSON.parse(j1)));
  const p2 = Model.projectToJSON(Model.normalizeProject(JSON.parse(p1)));
  return { stable1: p1 === j1, stable2: p2 === p1 };
})();
ok('mbse44: entity name edit propagates to ALL occurrences (both diagrams update); saved entity.name updated, nodes stay entityId-only (no label dup); selection preserved; byte-stable',
  s44name.headingPresent && s44name.d1HasNew && s44name.d2HasNew && !s44name.d1HasOld &&
  s44name.selKind === 'node:n1' && s44name.entName === 'AlphaRenamed' &&
  s44name.n1NoLabel && s44name.m1NoLabel && !s44name.n1Keys.includes('label') &&
  s44byte.stable1 && s44byte.stable2,
  JSON.stringify({ ...s44name, savedJson: undefined, s44byte }));

// ② entity type 編集→両図の materialized type 更新・選択保持（fresh load）
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S44());
await page.waitForTimeout(200);
const s44type = await page.evaluate((FN) => {
  eval(FN);
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'node', id: 'n1' });
  const sel = ledgerFieldEl(ed.inspector, '台帳エンティティ', 'type');
  const opts = [...sel.options].map(o => o.value);
  const tgt = opts.includes('db') ? 'db' : opts.find(o => o && o !== 'server');
  sel.value = tgt; sel.dispatchEvent(new Event('change', { bubbles: true }));
  const entType = ed.project.entities.find(e => e.id === 'E-1').type;
  const n1Type = ed.model.nodes.find(n => n.id === 'n1').type;
  const selKind = ed.selection ? ed.selection.kind + ':' + ed.selection.id : null;
  ed.goToDiagram('d2');
  const m1Type = ed.model.nodes.find(n => n.id === 'm1').type;
  return { tgt, entType, n1Type, m1Type, selKind };
}, LEDGER_FIELD_FN);
ok('mbse44: entity type edit updates ledger + materializes on ALL occurrences (both diagrams); selection preserved',
  s44type.entType === s44type.tgt && s44type.n1Type === s44type.tgt && s44type.m1Type === s44type.tgt && s44type.selKind === 'node:n1',
  JSON.stringify(s44type));

// ③ entity props provenance=doc 編集→両図に ✓ 来歴バッジ
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S44());
await page.waitForTimeout(200);
const s44prov = await page.evaluate((FN) => {
  eval(FN);
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'node', id: 'n1' });
  const sel = ledgerFieldEl(ed.inspector, '台帳エンティティ', 'provenance');
  sel.value = 'doc'; sel.dispatchEvent(new Event('change', { bubbles: true }));
  const entProv = ed.project.entities.find(e => e.id === 'E-1').props?.provenance;
  const d1Badge = [...document.querySelectorAll('[data-renderer="flat"] text')].filter(t => t.textContent === '✓').length;
  ed.goToDiagram('d2');
  const d2Badge = [...document.querySelectorAll('[data-renderer="flat"] text')].filter(t => t.textContent === '✓').length;
  return { entProv, d1Badge, d2Badge };
}, LEDGER_FIELD_FN);
ok('mbse44: entity props(provenance=doc) edit shows ✓ provenance badge on ALL occurrences (both diagrams)',
  s44prov.entProv === 'doc' && s44prov.d1Badge === 1 && s44prov.d2Badge === 1,
  JSON.stringify(s44prov));

// ④ entity parent 編集→台帳ツリーの字下げが変わる（E-1 を E-2 の子に）
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S44());
await page.waitForTimeout(200);
const s44parent = await page.evaluate((FN) => {
  eval(FN);
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'node', id: 'n1' });
  const sel = ledgerFieldEl(ed.inspector, '台帳エンティティ', 'parent');
  const opts = [...sel.options].map(o => o.value);
  sel.value = 'E-2'; sel.dispatchEvent(new Event('change', { bubbles: true }));
  const entParent = ed.project.entities.find(e => e.id === 'E-1').parent;
  // 台帳ツリー: E-2(root, pl=8) の下に E-1 が字下げ(pl>8)
  const rows = [...document.querySelectorAll('[data-role="entity-tree"] .de-entrow')];
  const pl = {};
  for (const r of rows) pl[r.dataset.entity] = parseInt(r.querySelector('.de-entname')?.style.paddingLeft) || parseInt(r.style.paddingLeft) || 0;
  return { entParent, opts, plE1: pl['E-1'], plE2: pl['E-2'], rowIds: rows.map(r => r.dataset.entity) };
}, LEDGER_FIELD_FN);
ok('mbse44: entity parent edit re-roots hierarchy (E-1 becomes child of E-2, indented deeper in ledger tree)',
  s44parent.entParent === 'E-2' && s44parent.plE1 > s44parent.plE2,
  JSON.stringify(s44parent));

// ⑤a relation rel 編集: データ(rel/名前表示/保存)更新・選択保持（PASS 部）
await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), S44());
await page.waitForTimeout(200);
const s44relData = await page.evaluate((FN) => {
  eval(FN);
  const ed = window.diagramEditor;
  ed.goToDiagram('d1'); ed.select({ kind: 'edge', id: 'e1' });
  const heading = [...ed.inspector.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('台帳関係'));
  const helpLine = [...ed.inspector.querySelectorAll('.de-help')].some(h => /R-1/.test(h.textContent) && /→/.test(h.textContent));
  const sel = ledgerFieldEl(ed.inspector, '台帳関係', 'rel');
  sel.value = 'composes'; sel.dispatchEvent(new Event('change', { bubbles: true }));
  const relData = ed.project.relations.find(r => r.id === 'R-1').rel;
  const selKind = ed.selection ? ed.selection.kind + ':' + ed.selection.id : null;
  const saved = JSON.parse(ed.hist[ed.histIdx].json);
  const savedRel = saved.graph.edges.find(r => r.id === 'R-1').rel;
  return { heading, helpLine, relData, selKind, savedRel };
}, LEDGER_FIELD_FN);
ok('mbse44: relation rel edit updates ledger data (rel + R-id→names help + saved) and preserves selection',
  s44relData.heading && s44relData.helpLine && s44relData.relData === 'composes' &&
  s44relData.selKind === 'edge:e1' && s44relData.savedRel === 'composes',
  JSON.stringify(s44relData));

// ⑤b【赤ガード＝既知バグ】relation rel 編集で edge の見た目(arrow/line)が新 rel に再導出されない
// 根本原因: stripLedgerArtifacts が __inheritedRel の rel は剥がすが rel 由来の arrowStart/arrowEnd/line を剥がさない →
//   保存 edge に旧 look が残り、resolveLedger(model.js:230) が「raw に arrow 明示あり」と判断して composes look を導出しない。
//   修正されれば composition(diamond/none/solid) へ更新され PASS になる。
const s44relLook = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const e1 = ed.model.edges.find(e => e.id === 'e1');
  return { arrowStart: e1.arrowStart, arrowEnd: e1.arrowEnd, line: e1.line };
});
ok('mbse44: relation rel edit re-derives edge look to match new rel (composes=diamond/none/solid) [fixed: __inheritedRelLook strip]',
  s44relLook.arrowStart === 'diamond' && s44relLook.arrowEnd === 'none' && s44relLook.line === 'solid',
  JSON.stringify({ ...s44relLook, expected: { arrowStart: 'diamond', arrowEnd: 'none', line: 'solid' }, note: 'fixed by stripping rel-derived look via __inheritedRelLook so normalize re-derives; see LESSONS S4.4' }));

// ⑥ 後方互換: ledger-less(Foundry)は node/edge 選択で台帳エディタ見出しが出ない・保存に entities/relations 無し
const s44compat = await page.evaluate(() => {
  const ed = window.diagramEditor;
  const ex = ed.options.examples.find(e => e.label.includes('Foundry'));
  ed.loadProject(structuredClone(ex.data));
  const n = ed.model.nodes[0]; ed.select({ kind: 'node', id: n.id });
  const hasEntEditor = [...ed.inspector.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('台帳エンティティ'));
  const e = ed.model.edges[0];
  let hasRelEditor = false;
  if (e) { ed.select({ kind: 'edge', id: e.id }); hasRelEditor = [...ed.inspector.querySelectorAll('.de-inspsec-head')].some(h => h.textContent.includes('台帳関係')); }
  const saved = ed.hist[ed.histIdx].json;
  return { hasEntEditor, hasRelEditor, hadEdge: !!e, savedNoEnt: !/"entities"/.test(saved), savedNoRel: !/"relations"/.test(saved) };
});
ok('mbse44: ledger-less (Foundry) shows NO 台帳エンティティ/台帳関係 editor on node/edge select; saved form has no entities/relations (backward compat)',
  !s44compat.hasEntEditor && !s44compat.hasRelEditor && s44compat.savedNoEnt && s44compat.savedNoRel,
  JSON.stringify(s44compat));

// ─── (sample MBSE demo ledger) 台帳投入後の肯定回帰 ───
// SAMPLE_JSON（verification/fixtures/sample_structure.json）は MBSE デモ台帳を持つ。ledger-less 前提テストは
// foundry/acc_sab へ振り替えた（上記）。ここは逆に「台帳が実際に機能する」ことの肯定検証:
//   (a) 台帳セクション可視 + 階層ツリー(E-repo→{E-outputs→E-dg/E-ms}, E-tools, E-viewer)が字下げ描画
//   (b) 双方向トレース: overview/tools(E-tools)=出現2(overview/tools, publish_flow/s_tool)、
//       subsystems/dg(E-dg)=出現2(outputs_detail/diagrams, subsystems/dg)+関係台帳2(realizes-in R-tool-dg / flow-out R-dg-viewer)
//   (c) 描画不変: entityId 付きノードの label が override のまま(台帳投入前と同一の見た目)
//   (d) projectToJSON が entities(6)/relations(3)保持・二重往復 byte 安定(node に label 二重化なし)
const ledgerPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
ledgerPage.on('pageerror', e => errors.push('sampleLedger:' + e.message.slice(0, 120)));
await ledgerPage.goto(BASE + APP + '?src=' + encodeURIComponent(SAMPLE_JSON));
await ledgerPage.waitForTimeout(1600);
// 台帳セクションは左ペインの中。左ペインは既定で畳まれている（可視性を測る検査なので先に開く）
await openLeftPane(ledgerPage);
await expandEntityTree(ledgerPage);   // 階層の字下げを測る検査なので、畳まれた既定を開いてから

// (a) 台帳セクション可視 + 階層字下げ
const ledgerTree = await ledgerPage.evaluate(() => {
  const sec = document.querySelector('.de-entsec');
  const rows = [...document.querySelectorAll('[data-role="entity-tree"] .de-entrow')];
  const pl = id => { const r = rows.find(x => x.dataset.entity === id); return r ? parseInt(r.style.paddingLeft) : null; };
  return {
    secVisible: !!sec && !sec.classList.contains('de-collapsed') && sec.offsetParent !== null,
    entCount: rows.length,
    ids: rows.map(r => r.dataset.entity).sort(),
    plRepo: pl('E-repo'), plOutputs: pl('E-outputs'), plTools: pl('E-tools'), plViewer: pl('E-viewer'), plDg: pl('E-dg'), plMs: pl('E-ms'),
  };
});
ok('sample-ledger: entity ledger section visible + hierarchy indented (E-repo → E-outputs → E-dg/E-ms; E-tools/E-viewer)',
  ledgerTree.secVisible && ledgerTree.entCount === 13 &&
  JSON.stringify(ledgerTree.ids) === JSON.stringify(['E-claude', 'E-dg', 'E-docs', 'E-github', 'E-ideas', 'E-knowledge', 'E-ms', 'E-outputs', 'E-ra', 'E-repo', 'E-sim', 'E-tools', 'E-viewer']) &&
  ledgerTree.plRepo < ledgerTree.plOutputs && ledgerTree.plOutputs === ledgerTree.plTools && ledgerTree.plTools === ledgerTree.plViewer &&
  ledgerTree.plOutputs < ledgerTree.plDg && ledgerTree.plDg === ledgerTree.plMs,
  JSON.stringify(ledgerTree));

// (menu 整理) 図ドロップダウン廃止・図ナビは左タブ(Diagram)へ。Diagram ペインヘッダに +/★。
const menuTidy = await ledgerPage.evaluate(() => {
  const navHead = document.querySelector('.de-lowpane[data-tab="diagram"] .de-sechead');
  const btns = navHead ? [...navHead.querySelectorAll('.de-btn-mini:not([data-role="tour"])')] : [];   // §95 ツアーのスピーカーは別に数える
  const acts = btns.map(b => b.textContent);
  return {
    noDiagramDropdown: !document.querySelector('.de-iconbar [data-role="diagrams"]') && !document.querySelector('.de-header select'),
    navHeadActs: acts,                       // ['＋','AI'] を期待（§82）
    entryDoorBtn: btns.some(b => b.querySelector('svg')), // §82 入口の設定は Edit メニューへ移した（見出しに絵のボタンは無い）
    navTreeRows: document.querySelectorAll('[data-role="nav-tree"] .de-navrow').length,
  };
});
ok('menu: diagram dropdown removed; 図 nav consolidated to Diagram tab with add + AI header actions (entry moved to Edit menu §82)',
  menuTidy.noDiagramDropdown && menuTidy.navHeadActs.length === 2 &&
  menuTidy.navHeadActs.includes('＋') && !menuTidy.entryDoorBtn && menuTidy.navHeadActs.includes('AI') && menuTidy.navTreeRows >= 1,
  JSON.stringify(menuTidy));

// (UI 刷新) メニューバー(File/Edit/View/Help)・アイコンバー・左タブ(Diagram/Palette)・折りたたみインスペクタ・Manual
const uiShell = await ledgerPage.evaluate(() => {
  const ed = window.diagramEditor;
  const menus = [...document.querySelectorAll('.de-menubar .de-menu-label')].map(b => b.textContent);
  const iconbtns = document.querySelectorAll('.de-iconbar .de-iconbtn').length;
  // 左下タブ: Palette へ切替→ADD NODE パレット可視
  ed.setLeftTab('palette');
  const paletteVisible = (() => { const p = document.querySelector('.de-lowpane[data-tab="palette"]'); return !!p && !p.classList.contains('de-collapsed') && !!p.querySelector('.de-palette'); })();
  ed.setLeftTab('diagram');
  const diagramVisible = !document.querySelector('.de-lowpane[data-tab="diagram"]').classList.contains('de-collapsed');
  // インスペクタ: node 選択→折りたたみセクション。§8 で詳細は既定 closed（要約のみ常時表示）なので
  // 「既定で閉じている → クリックで開く → もう一度で閉じる」を確認する。
  ed.select({ kind: 'node', id: 'tools' });
  // §24 この図は抽出器の生成ビューなので右ペインは読み取り（編集欄を出しても保存されない）。
  // 折りたたみの仕組みそのものは読み取りでも働く必要があるので、残るセクションで確認する。
  const secs = [...document.querySelectorAll('.de-inspsec-head')].map(h => h.textContent.replace(/^[▾▸]/, ''));
  const closedByDefault0 = document.querySelector('.de-inspsec-body').classList.contains('de-collapsed');
  const head0 = document.querySelector('.de-inspsec-head'); head0.click();
  const expanded0 = !document.querySelector('.de-inspsec-body').classList.contains('de-collapsed');
  head0.click();
  const collapsed0 = document.querySelector('.de-inspsec-body').classList.contains('de-collapsed');
  // 要約（種類/階層/種別/説明）は折りたたみの外に常時表示される
  const summaryAlwaysOn = !!document.querySelector('[data-role="inspector-summary"]')
    || [...document.querySelectorAll('.de-inspector *')].some(e => e.textContent.trim() === '種類');
  // Manual モーダル
  ed.showManual();
  const manualOpen = !!document.querySelector('.de-modal-overlay[data-role="manual"] .de-modal-body');
  document.querySelector('.de-modal-overlay')?.remove();
  return { menus, iconbtns, paletteVisible, diagramVisible, secs, closedByDefault0, expanded0, collapsed0, summaryAlwaysOn, manualOpen };
});
ok('ui: menubar File/Edit/View/Help + icon toolbar + left Diagram/Palette tabs + collapsible inspector + Manual modal',
  JSON.stringify(uiShell.menus) === JSON.stringify(['File', 'Edit', 'View', 'Help']) &&
  uiShell.iconbtns >= 8 && uiShell.paletteVisible && uiShell.diagramVisible &&
  uiShell.secs.some(t => t.startsWith('関係')) && uiShell.closedByDefault0 && uiShell.expanded0 && uiShell.collapsed0
    && uiShell.summaryAlwaysOn && uiShell.manualOpen,
  JSON.stringify(uiShell));

// (folder tree) 各行にフォルダアイコン(.de-folder-ic svg)、親行にシェブロン(.de-chev[data-role=ent-toggle])。折りたたみで子が隠れる。
const folderTree = await ledgerPage.evaluate(() => {
  const rowOf = id => [...document.querySelectorAll('[data-role="entity-tree"] .de-entrow')].find(r => r.dataset.entity === id);
  const before = document.querySelectorAll('[data-role="entity-tree"] .de-entrow').length;
  const repoRow = rowOf('E-repo'), outRow = rowOf('E-outputs');
  const hasIcon = !!repoRow?.querySelector('.de-folder-ic svg');
  const parentChev = outRow?.querySelector('.de-chev[data-role="ent-toggle"]');
  const chevText = parentChev?.textContent;
  parentChev?.click();                       // E-outputs を折りたたむ → E-dg/E-ms が消える
  const afterCollapse = { total: document.querySelectorAll('[data-role="entity-tree"] .de-entrow').length, dg: !!rowOf('E-dg'), ms: !!rowOf('E-ms') };
  rowOf('E-outputs')?.querySelector('.de-chev[data-role="ent-toggle"]')?.click(); // 展開し直し
  const afterExpand = document.querySelectorAll('[data-role="entity-tree"] .de-entrow').length;
  return { before, hasIcon, chevText, afterCollapse, afterExpand };
});
ok('folder-tree: rows show folder icon; parent chevron collapses children (E-outputs → hides E-dg/E-ms) and re-expands',
  folderTree.hasIcon && folderTree.chevText === '▾' &&
  folderTree.afterCollapse.total === folderTree.before - 3 && !folderTree.afterCollapse.dg && !folderTree.afterCollapse.ms && // E-outputs の子は E-dg/E-ms/E-ra の 3

  folderTree.afterExpand === folderTree.before,
  JSON.stringify(folderTree));

// (b) 双方向トレース + (c) 描画不変（override 保持）
const ledgerTrace = await ledgerPage.evaluate(() => {
  const ed = window.diagramEditor;
  const read = () => {
    const occ = [...document.querySelectorAll('[data-role="trace-occurrences"] .de-relrow')]
      .map(r => ({ dir: r.querySelector('.de-reldir').textContent, title: r.querySelector('.de-relother').textContent, node: r.querySelector('.de-relkind').textContent }));
    const rels = [...document.querySelectorAll('[data-role="trace-relations"] .de-relrow')]
      .map(r => ({ dir: r.querySelector('.de-reldir').textContent, other: r.querySelector('.de-relother').textContent, rel: r.querySelector('.de-relkind').textContent }));
    return { occ, rels };
  };
  // ⚠ このページが読んでいるのは SAMPLE_JSON（手描き MBSE の見本）で、抽出器が作る生成図ではない。
  //    **overview はこちらには今も存在する**。2026-09-19 に生成図側の手書き overview を引退させたとき、
  //    ここを同じものだと取り違えて書き換え、動いていた検査を壊した。ファイルが違うことを毎回確かめること。
  ed.goToDiagram('overview'); ed.select({ kind: 'node', id: 'tools' });
  const toolsLabel = ed.model.nodes.find(n => n.id === 'tools').label;
  const tools = read();
  ed.goToDiagram('subsystems'); ed.select({ kind: 'node', id: 'dg' });
  const dgLabel = ed.model.nodes.find(n => n.id === 'dg').label;
  const dg = read();
  return { toolsLabel, tools, dgLabel, dg };
});
ok('sample-ledger: bidirectional trace — E-tools occurs in 2 (overview/tools, publish_flow/s_tool); labels are overrides (render unchanged)',
  ledgerTrace.tools.occ.length === 2 &&
  ledgerTrace.tools.occ.some(o => o.node === 'tools' && o.dir === '◉') &&
  ledgerTrace.tools.occ.some(o => o.node === 's_tool' && o.dir === '↗') &&
  ledgerTrace.toolsLabel === 'tools/ diagram_engine',
  JSON.stringify({ occ: ledgerTrace.tools.occ, label: ledgerTrace.toolsLabel }));
ok('sample-ledger: bidirectional trace — E-dg occurs in 2 (outputs_detail/diagrams, subsystems/dg) + 2 relations (realizes-in, flow-out); label override kept',
  ledgerTrace.dg.occ.length === 2 &&
  ledgerTrace.dg.occ.some(o => o.node === 'dg' && o.dir === '◉') &&
  ledgerTrace.dg.occ.some(o => o.node === 'diagrams' && o.dir === '↗') &&
  ledgerTrace.dg.rels.length === 2 &&
  ledgerTrace.dg.rels.some(r => r.dir === '←' && r.rel === 'realizes') &&
  ledgerTrace.dg.rels.some(r => r.dir === '→' && r.rel === 'flow') &&
  ledgerTrace.dgLabel === 'DG /diagram',
  JSON.stringify({ occ: ledgerTrace.dg.occ, rels: ledgerTrace.dg.rels, label: ledgerTrace.dgLabel }));
await ledgerPage.close();

// (d) projectToJSON が台帳(6/3)を保持・二重往復 byte 安定・node に label 二重化なし（node-side, deterministic）
{
  const raw = JSON.parse(readFileSync(join(REPO, SAMPLE_JSON), 'utf8'));
  const v = Model.validateProject(raw);
  const p = Model.normalizeProject(structuredClone(raw));
  const json1 = Model.projectToJSON(p);
  const parsed = JSON.parse(json1);
  const jtool = parsed.diagrams.find(d => d.meta.id === 'overview').nodes.find(n => n.id === 'tools');
  const json2 = Model.projectToJSON(Model.normalizeProject(JSON.parse(json1)));
  // 二重化なし: 台帳由来フィールド(name/type/sublabel/icon/props)が node に焼き付いていないこと。
  // tools は override label のみ保持。台帳の name('diagram_engine（図解エンジン本体）')が node.label へ二重化されていない。
  const noDoubling = jtool.entityId === 'E-tools' && jtool.label === 'tools/ diagram_engine' && !('name' in jtool);
  ok('sample-ledger: projectToJSON keeps graph.nodes(13)/graph.edges(5) (legacy entities/relations migrated), byte-stable double round-trip, no label doubling',
    v.errors.length === 0 && Array.isArray(parsed.graph.nodes) && parsed.graph.nodes.length === 13 &&
    Array.isArray(parsed.graph.edges) && parsed.graph.edges.length === 5 && !('entities' in parsed) && !('relations' in parsed) &&
    json1 === json2 && noDoubling && Model.occurrencesOf(p, 'E-dg').length === 2 &&
    Model.rootEntities(p).map(e => e.id).sort().join() === 'E-repo,E-sim',
    JSON.stringify({ errors: v.errors.length, ents: parsed.graph?.nodes?.length, rels: parsed.graph?.edges?.length, stable: json1 === json2, noDoubling }));
}

// ── 20. (G1) graph 主体のデータ層（GRAPH_CONTRACT §1/§2/§6） ──
// データは全部 graph（graph.nodes/graph.edges＝単一の真実）、図は graph に対する
// select（絞り込み）+ layout（配置）の投影＝派生物。旧 entities/relations は別名として受理し保存は常に graph.*。
// 回帰観点: ①旧キー JSON が読めて graph.* で保存される ②既存 JSON 全件の二重往復バイト安定
//   ③select(roots/depth) の派生ノードが 3 投影で描画され保存に漏れない ④neighborsOf/hops・types/rels
//   ⑤手置きノードが派生に勝つ（x/y 保持） ⑥layout フック（layoutGraph(nodes,edges,opts)→Map）＋格子フォールバック
{
  const { normalizeProject, projectToJSON, validateProject, setLayoutEngine } = Model;
  const load = p => JSON.parse(readFileSync(join(REPO, p), 'utf8'));

  // (a) 旧 entities/relations キーの JSON が読めて、保存で graph.* になる（MIGRATION.md Part 4）
  const LEGACY = {
    project: { id: 'DGP-legacy', title: 'legacy', entry: 'd1' },
    entities: [{ id: 'E1', type: 'server', name: 'Alpha' }, { id: 'E2', type: 'db', name: 'Beta' }],
    relations: [{ id: 'R1', rel: 'realizes', from: 'E1', to: 'E2' }],
    diagrams: [{ meta: { id: 'd1', title: 'd1', projection: 'flat' },
      nodes: [{ id: 'n1', x: 0, y: 0, w: 10, h: 10, entityId: 'E1' }, { id: 'n2', x: 40, y: 0, w: 10, h: 10, entityId: 'E2' }],
      edges: [{ id: 'e1', from: 'n1', to: 'n2', relationId: 'R1' }], groups: [] }],
  };
  const pl = normalizeProject(structuredClone(LEGACY));
  const lj1 = projectToJSON(pl);
  const lj2 = projectToJSON(normalizeProject(JSON.parse(lj1)));
  const lp = JSON.parse(lj1);
  const legacyCase = {
    aliasSameRef: pl.entities === pl.graph.nodes && pl.relations === pl.graph.edges, // 既存コードは無改修で動く
    graphLoaded: pl.graph.nodes.length === 2 && pl.graph.edges.length === 1,
    materialized: pl.diagrams[0].nodes[0].label === 'Alpha' && pl.diagrams[0].edges[0].rel === 'realizes',
    savedAsGraph: Array.isArray(lp.graph?.nodes) && lp.graph.nodes.length === 2 && lp.graph.edges.length === 1,
    noLegacyKeys: !('entities' in lp) && !('relations' in lp),
    refsKept: lp.diagrams[0].nodes[0].entityId === 'E1' && lp.diagrams[0].edges[0].relationId === 'R1',
    byteStable: lj1 === lj2,
  };
  ok('g1: legacy entities/relations JSON loads (alias same-ref) and saves as graph.nodes/edges; refs kept; byte-stable',
    Object.values(legacyCase).every(Boolean), JSON.stringify(legacyCase));

  // (b) 既存 JSON 全件（examples/* + 手描きの見本）が二重往復でバイト安定（§6 ハードゲート）
  const ALL_JSON = [
    ['acc_sab', ENGINE + '/examples/acc_sab.json'],
    ['foundry', ENGINE + '/examples/foundry_ontology.json'],
    ['uml', ENGINE + '/examples/uml_semantics.json'],
    ['drilldown', ENGINE + '/examples/drilldown_project.json'],
    ['sample_structure', SAMPLE_JSON],
  ];
  const rt = ALL_JSON.map(([label, p]) => {
    const raw = load(p);
    const j1 = projectToJSON(normalizeProject(structuredClone(raw)));
    const j2 = projectToJSON(normalizeProject(JSON.parse(j1)));
    const j3 = projectToJSON(normalizeProject(JSON.parse(j2)));
    const parsed = JSON.parse(j1);
    const hadLedger = !!(raw.entities?.length || raw.relations?.length);
    return { label, stable: j1 === j2 && j2 === j3, noDunder: !/"__[A-Za-z0-9_]*"\s*:/.test(j1),
      graphOk: hadLedger ? (!!parsed.graph && !('entities' in parsed)) : !('graph' in parsed) };
  });
  ok('g1: every existing JSON (examples/* + sample_structure) is byte-stable across double round-trip, no __ leak',
    rt.every(r => r.stable && r.noDunder), JSON.stringify(rt.map(r => ({ [r.label]: r.stable && r.noDunder }))));
  ok('g1: ledger-ful JSON migrates to graph.* on save; graph-less JSON keeps NO graph key (byte-stable legacy)',
    rt.every(r => r.graphOk), JSON.stringify(rt.map(r => ({ [r.label]: r.graphOk }))));

  // 共通フィクスチャ: graph だけを持ち、4 つの view が select でそれぞれ違う投影を取る
  const G1FIX = {
    project: { id: 'DGP-g1', title: 'graph-primary', entry: 'g_tree' },
    graph: {
      nodes: [
        { id: 'E-root', type: 'block', name: 'Root' },
        { id: 'E-a', type: 'block', name: 'A', parent: 'E-root' },
        { id: 'E-b', type: 'server', name: 'B', parent: 'E-a' },
        { id: 'E-c', type: 'db', name: 'C', parent: 'E-a' },
        { id: 'E-deep', type: 'db', name: 'Deep', parent: 'E-b' },
        { id: 'E-out', type: 'db', name: 'Out' },
      ],
      edges: [
        { id: 'R-1', rel: 'flow', from: 'E-root', to: 'E-a' },
        { id: 'R-2', rel: 'depends', from: 'E-b', to: 'E-c' },
        { id: 'R-3', rel: 'depends', from: 'E-c', to: 'E-out' },
        { id: 'R-4', rel: 'traces', from: 'E-out', to: 'E-deep' },
      ],
    },
    diagrams: [
      { meta: { id: 'g_tree', title: 'Tree', projection: 'flat' }, select: { roots: ['E-root'], depth: 2 }, layout: { algorithm: 'tree' }, nodes: [], edges: [], groups: [] },
      { meta: { id: 'g_nb', title: 'Neighbors', projection: 'flat' }, select: { neighborsOf: 'E-c', hops: 1 }, nodes: [], edges: [], groups: [] },
      { meta: { id: 'g_types', title: 'Types', projection: 'flat' }, select: { types: ['db'], rels: ['depends'] }, nodes: [], edges: [], groups: [] },
      { meta: { id: 'g_hand', title: 'Hand', projection: 'flat' }, select: { roots: ['E-root'], depth: 2 },
        nodes: [{ id: 'E-a', x: 777, y: 333, w: 100, h: 40, label: 'HAND' }], edges: [], groups: [] },
    ],
  };
  const pg = normalizeProject(structuredClone(G1FIX));
  const view = id => pg.diagrams.find(d => d.meta.id === id);
  const nids = id => view(id).nodes.map(n => n.id).sort().join(',');
  const eids = id => view(id).edges.map(e => e.id).sort().join(',');

  // (c-1) select{roots,depth}: parent 階層を 2 段・両端が載っているエッジだけ合成・graph の name/type が実体化
  const dn = view('g_tree').nodes.find(n => n.id === 'E-b');
  const de = view('g_tree').edges.find(e => e.id === 'R-1');
  const derive = {
    nodes: nids('g_tree') === 'E-a,E-b,E-c,E-root',              // E-deep は depth 3・E-out は非子孫
    edges: eids('g_tree') === 'R-1,R-2',                          // R-3/R-4 は相手が図に無い
    derivedMark: dn.__derived === true && de.__derived === true,
    idIsGraphId: dn.entityId === 'E-b' && de.relationId === 'R-1',
    materialized: dn.label === 'B' && dn.type === 'server' && de.rel === 'flow',
    defaultWH: dn.w === 140 && dn.h === 60,                        // 既定 w/h（x/y は layout 側）
    autoPos: view('g_tree').nodes.every(n => typeof n.x === 'number' && typeof n.y === 'number' && n.__autoPos === true),
  };
  ok('g1: select{roots,depth} derives nodes/edges from graph (id=graph id, entityId/relationId set, __derived, materialized, default w/h + auto x/y)',
    Object.values(derive).every(Boolean), JSON.stringify(derive));

  // (d) neighborsOf/hops（無向 BFS）と types/rels フィルタ
  const filters = {
    nb: nids('g_nb') === 'E-b,E-c,E-out',       // E-c から 1 hop（無向）
    nbEdges: eids('g_nb') === 'R-2,R-3',
    types: nids('g_types') === 'E-c,E-deep,E-out', // type=db のみ（E-b=server は落ちる）
    rels: eids('g_types') === 'R-3',              // rel=depends のみ かつ両端が図にある R-3
    hops2: normalizeProject(Object.assign(structuredClone(G1FIX), {
      diagrams: [Object.assign(structuredClone(G1FIX.diagrams[1]), { select: { neighborsOf: 'E-c', hops: 2 } })],
    })).diagrams[0].nodes.map(n => n.id).sort().join(',') === 'E-b,E-c,E-deep,E-out',
  };
  ok('g1: select{neighborsOf,hops} does undirected BFS; {types} filters nodes; {rels} filters edges',
    Object.values(filters).every(Boolean), JSON.stringify(filters));

  // (e) 同 id の手置きノードが派生に勝つ（x/y・ラベル保持。不足フィールドだけ graph から実体化）
  const hand = view('g_hand').nodes.find(n => n.id === 'E-a');
  const handCase = {
    keepsXY: hand.x === 777 && hand.y === 333 && hand.w === 100 && hand.h === 40,
    keepsLabel: hand.label === 'HAND',
    notDerived: !hand.__derived && !hand.__autoPos,
    fillsFromGraph: hand.type === 'block' && hand.entityId === 'E-a',   // 不足分は graph から
    siblingsDerived: view('g_hand').nodes.filter(n => n.__derived).length === 3,
  };
  ok('g1: hand-placed node with the same id wins over the derived one (x/y + label kept, missing fields filled from graph)',
    Object.values(handCase).every(Boolean), JSON.stringify(handCase));

  // (c-3) 保存: 派生ノード/エッジは出ない・__autoPos の x/y と補填 entityId は剥がれる・graph は残る・二重往復安定
  const gj1 = projectToJSON(pg);
  const gj2 = projectToJSON(normalizeProject(JSON.parse(gj1)));
  const gp = JSON.parse(gj1);
  const savedHand = gp.diagrams.find(d => d.meta.id === 'g_hand').nodes;
  const saveCase = {
    noDerivedNodes: gp.diagrams.filter(d => d.meta.id !== 'g_hand').every(d => d.nodes.length === 0 && d.edges.length === 0),
    handKept: savedHand.length === 1 && savedHand[0].x === 777 && savedHand[0].y === 333 && savedHand[0].label === 'HAND',
    noInjectedEntityId: !('entityId' in savedHand[0]),   // 補填した entityId は保存へ漏らさない
    noDunder: !/"__[A-Za-z0-9_]*"\s*:/.test(gj1),
    graphKept: gp.graph.nodes.length === 6 && gp.graph.edges.length === 4,
    selectKept: !!gp.diagrams[0].select && gp.diagrams[0].layout.algorithm === 'tree', // 宣言は権威＝保存される
    byteStable: gj1 === gj2,
  };
  ok('g1: derived nodes/edges + __autoPos x/y never reach the saved JSON; select/layout declarations + graph are kept; byte-stable',
    Object.values(saveCase).every(Boolean), JSON.stringify(saveCase));

  // (f) layout フック: layoutGraph(nodes, edges, opts) → Map<id,{x,y}>（§3 の呼び出し契約）。
  //     未搭載時は決定的な格子フォールバック（NaN を作らない）＝G2 が届く前でも壊れない。
  let seen = null;
  setLayoutEngine((nodes, edges, opts) => {
    seen = {
      nodeShape: nodes.every(n => typeof n.id === 'string' && typeof n.w === 'number' && typeof n.h === 'number'),
      parentPassed: nodes.find(n => n.id === 'E-b')?.parent === 'E-a',
      edgeShape: edges.every(e => typeof e.from === 'string' && typeof e.to === 'string'),
      opts: Object.assign({}, opts),
    };
    return new Map(nodes.map((n, i) => [n.id, { x: 1000 + i * 10, y: 2000 }]));
  });
  const pgL = normalizeProject(structuredClone(G1FIX));
  const laidOut = pgL.diagrams.find(d => d.meta.id === 'g_tree').nodes;
  const handL = pgL.diagrams.find(d => d.meta.id === 'g_hand').nodes.find(n => n.id === 'E-a');
  const layoutCase = {
    called: !!seen && seen.nodeShape && seen.edgeShape && seen.parentPassed,
    optsPassed: seen.opts.algorithm === 'tree' && seen.opts.direction === 'TB' && seen.opts.nodeSep === 40 &&
      seen.opts.rankSep === 90 && seen.opts.seed === 1 && seen.opts.hierarchyRel === 'contains',
    applied: laidOut.every(n => n.x >= 1000 && n.y === 2000 && n.__autoPos === true),
    handUntouched: handL.x === 777 && handL.y === 333,       // 手置き x/y は動かさない
    strippedOnSave: !projectToJSON(pgL).includes('2000'),
  };
  ok('g1: layout hook calls layoutGraph(nodes,edges,opts)->Map<id,{x,y}> for x/y-less nodes only; hand x/y untouched; positions stripped on save',
    Object.values(layoutCase).every(Boolean), JSON.stringify(layoutCase));
  // エンジン不在/失敗（layout_algos.js が無い・export が欠けている・例外）は必ず格子フォールバックへ落ちる。
  // ※ G2 の src/layout_algos.js が同梱されても結果が変わらないよう、ここでは失敗エンジンを明示注入する。
  setLayoutEngine(() => { throw new Error('layout_algos.js not delivered'); });
  const pgG = normalizeProject(structuredClone(G1FIX));
  const grid = pgG.diagrams.find(d => d.meta.id === 'g_tree').nodes;
  const gridCase = {
    noNaN: grid.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)),
    deterministic: JSON.stringify(grid.map(n => [n.x, n.y])) ===
      JSON.stringify(normalizeProject(structuredClone(G1FIX)).diagrams[0].nodes.map(n => [n.x, n.y])),
    noOverlap: new Set(grid.map(n => `${n.x},${n.y}`)).size === grid.length,
  };
  gridCase.emptyMapAlsoFallsBack = (() => {
    setLayoutEngine(() => new Map());   // export はあるが位置を返さない場合も同じ扱い
    return normalizeProject(structuredClone(G1FIX)).diagrams[0].nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y));
  })();
  setLayoutEngine(null);
  ok('g1: without a working layout_algos.js the layout hook falls back to a deterministic grid (no NaN, no overlap, nothing crashes)',
    Object.values(gridCase).every(Boolean), JSON.stringify(gridCase));
  // G10: ここで壊したエンジンを必ず本物へ戻す。戻さないと以降の node 側チェック
  // （§7.2 の貫通サンプラ・§7.4 の nested/リフト・G10 のパッキング）が格子フォールバックの
  // 座標を測ってしまい、「実装ではなく前提」が理由で落ちる。以前は model.js の動的 import が
  // 偶然あとから再解決していたため見えていなかった。
  setLayoutEngine(LayoutAlgos.layoutGraph);

  // (g) select の参照切れは warning・never error
  const vSel = validateProject(Object.assign(structuredClone(G1FIX), {
    diagrams: [{ meta: { id: 'x', title: 'x' }, nodes: [], edges: [], select: { roots: ['GHOST'], neighborsOf: 'NOPE' } }],
  }));
  ok('g1: dangling select.roots/neighborsOf are warnings, never errors (graph stays editable mid-flight)',
    vSel.errors.length === 0 && vSel.warnings.some(w => w.includes('GHOST')) && vSel.warnings.some(w => w.includes('NOPE')),
    JSON.stringify({ errors: vSel.errors, warnings: vSel.warnings.filter(w => /GHOST|NOPE/.test(w)) }));

  globalThis.__G1FIX = G1FIX;
}

// (c-2) ブラウザ: 派生ノードが flat/iso/webgl の 3 投影で通常ノードとして描画され page error 0。
//       JSON タブ（toJSON）にも派生は出ない。
{
  await page.goto(BASE + APP);
  await page.waitForTimeout(900);
  const before = errors.length;
  const flat = await page.evaluate(fix => {
    const ed = window.diagramEditor;
    ed.loadProject(structuredClone(fix));
    ed.goToDiagram('g_tree');
    const ids = [...document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]')].map(g => g.dataset.id).sort();
    const labels = [...document.querySelectorAll('[data-renderer="flat"] .de-node-label')].map(t => t.textContent).sort();
    const edges = [...document.querySelectorAll('[data-renderer="flat"] [data-kind="edge"]')].map(g => g.dataset.id).sort();
    return { ids, labels, edges };
  }, globalThis.__G1FIX);
  await page.locator('.de-iconbar button[data-projection="iso"]').click();
  await page.waitForTimeout(900);
  const iso = await page.evaluate(() => [...document.querySelectorAll('[data-renderer="iso"] [data-kind="node"]')].map(g => g.dataset.id).sort());
  await page.locator('.de-iconbar button[data-projection="webgl"]').click();
  await page.waitForTimeout(2200);
  const webgl = await page.evaluate(() => {
    const ids = new Set();
    window.diagramEditor.renderer.root.traverse(o => { if (o.userData?.nodeId) ids.add(o.userData.nodeId); });
    return [...ids].sort();
  });
  await page.locator('.de-iconbar button[data-projection="flat"]').click();
  await page.waitForTimeout(900);
  const savedTab = await page.evaluate(() => {
    const ed = window.diagramEditor;
    ed.setRightTab('json');
    const single = ed.jsonArea?.value || '';
    return { single, project: ed.hist[ed.histIdx].json };
  });
  const want = 'E-a,E-b,E-c,E-root';
  const render3 = {
    flatIds: flat.ids.join(',') === want,
    flatLabels: flat.labels.join(',') === 'A,B,C,Root',    // graph の name が実体化して描かれる
    flatEdges: flat.edges.join(',') === 'R-1,R-2',
    isoIds: iso.join(',') === want,
    webglIds: webgl.join(',') === want,
    noNewPageErrors: errors.length === before,
    singleNoDerived: !!savedTab.single && !/"__[A-Za-z0-9_]*"\s*:/.test(savedTab.single) && JSON.parse(savedTab.single).nodes.length === 0,
    projectNoDerived: !/"__[A-Za-z0-9_]*"\s*:/.test(savedTab.project) && JSON.parse(savedTab.project).diagrams[0].nodes.length === 0,
  };
  ok('g1: derived nodes render as ordinary nodes in flat/iso/webgl (3 renderers unmodified) with no page errors; absent from JSON tab + saved project',
    Object.values(render3).every(Boolean), JSON.stringify(Object.assign({}, render3, { flat, iso, webgl })));
}

// ── 21. (G4) select.connectedOnly ＋ View▸Layout メニュー ＋ id 衝突ガード (GRAPH_CONTRACT.md §1/§2/§3) ──
// 背景: rel だけで絞る view（roots/neighborsOf 無し）は該当 rel を1本も持たない graph ノードまで
// 全部 derive してしまい、孤立ノードが画面を埋める（実測: 実リポジトリの抽出図の Imports が 849 nodes/114
// edges）。connectedOnly はエッジを1本も持たない派生ノードだけを落とす（手置きノードは対象外）。
// あわせて、抽出器の id を 'F:path' → 'path'（':' 禁止）へ変更した副作用の回帰も確認する
// （':' は resolveEndpoint の 'nodeId:portId' split と衝突し、旧 id では contains エッジが 1本も
// 描画されなかった＝実測 9 derived edges / 0 visible lines）。
{
  // (a) connectedOnly: 孤立した派生ノードは落ちる。手置きノード（例え孤立でも）は絶対に落ちない。
  const CONN_FIX = {
    project: { id: 'DGP-conn', title: 'conn', entry: 'v1' },
    graph: {
      nodes: [
        { id: 'A', type: 'block', name: 'A' },
        { id: 'B', type: 'block', name: 'B' },
        { id: 'C', type: 'block', name: 'C' }, // 孤立（どのエッジにも出てこない）→ 派生なら落ちる
        { id: 'D', type: 'block', name: 'D' }, // 孤立だが手置きノードとして view に置く → 絶対に残る
      ],
      edges: [{ id: 'e1', rel: 'depends', from: 'A', to: 'B' }],
    },
    diagrams: [{
      meta: { id: 'v1', title: 'v1', projection: 'flat' },
      select: { connectedOnly: true },
      nodes: [{ id: 'D', x: 5, y: 5, w: 100, h: 40, label: 'HandD' }], edges: [], groups: [],
    }],
  };
  const connProj = Model.normalizeProject(structuredClone(CONN_FIX));
  const v1 = connProj.diagrams.find(d => d.meta.id === 'v1');
  const v1ids = v1.nodes.map(n => n.id).sort();
  const connCase = {
    keepsConnectedDerived: v1ids.includes('A') && v1ids.includes('B'),
    dropsIsolatedDerived: !v1ids.includes('C'),
    keepsHandPlacedEvenIfIsolated: v1ids.includes('D') && v1.nodes.find(n => n.id === 'D').label === 'HandD' && !v1.nodes.find(n => n.id === 'D').__derived,
    edgeStillPresent: v1.edges.some(e => e.id === 'e1'),
    nodeCount: v1ids.length,
  };
  ok('g4: select.connectedOnly drops isolated DERIVED nodes but never drops hand-placed nodes',
    connCase.keepsConnectedDerived && connCase.dropsIsolatedDerived && connCase.keepsHandPlacedEvenIfIsolated &&
    connCase.edgeStillPresent && connCase.nodeCount === 3, JSON.stringify(connCase));

  // (b) legacy-guard: graph ノード id に ':' を含めると validateProject が warning を出す（error ではない）
  const COLON_FIX = {
    project: { id: 'DGP-colon', title: 'colon' },
    graph: { nodes: [{ id: 'bad:id', type: 'block', name: 'Bad' }], edges: [] },
    diagrams: [{ meta: { id: 'd1', title: 'd1' }, nodes: [], edges: [], groups: [] }],
  };
  const vColon = Model.validateProject(COLON_FIX);
  ok('g4: a graph node id containing \':\' produces a validate warning (collides with node:port endpoint syntax), never an error',
    vColon.errors.length === 0 && vColon.warnings.some(w => w.includes('bad:id') && w.includes('nodeId:portId')),
    JSON.stringify(vColon));
}

// (d) View ▸ Layout メニュー: 項目が揃っている・Grid 選択で Drilldown サンプルの座標が変わる・Ctrl+Z で戻る
{
  await page.goto(BASE + APP);
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const ed = window.diagramEditor;
    const ex = ed.options.examples.find(e => e.label.includes('Drilldown'));
    ed.loadProject(structuredClone(ex.data));
  });
  await page.waitForTimeout(600);
  await page.locator('.de-menu[data-menu="View"] .de-menu-label').click();
  await page.waitForTimeout(150);
  const menuItems = await page.evaluate(() => [...document.querySelectorAll('.de-menu[data-menu="View"] .de-menu-item, .de-menu[data-menu="View"] .de-menu-header')].map(el => el.textContent));
  const hasLayoutGroup = menuItems.some(t => t.includes('Layout'));
  const hasAlgoItems = ['Tree', 'Layered', 'Force', 'Grid', 'Radial', 'None'].every(a => menuItems.some(t => t.includes(a)));
  const hasDirItems = menuItems.some(t => t.includes('Direction: TB')) && menuItems.some(t => t.includes('Direction: LR'));
  const hasFreeze = menuItems.some(t => t.includes('Freeze layout'));
  const hasRelayout = menuItems.some(t => t.includes('Re-layout'));
  ok('g4: View menu has a Layout group (Tree/Layered/Force/Grid/Radial/None + Direction TB/LR + Freeze layout + Re-layout)',
    hasLayoutGroup && hasAlgoItems && hasDirItems && hasFreeze && hasRelayout, JSON.stringify(menuItems));

  const before = await page.evaluate(() => window.diagramEditor.model.nodes.map(n => ({ id: n.id, x: n.x, y: n.y })));
  await page.locator('.de-menu[data-menu="View"] .de-menu-item', { hasText: 'Grid' }).click();
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => window.diagramEditor.model.nodes.map(n => ({ id: n.id, x: n.x, y: n.y })));
  const noNaN = after.every(n => Number.isFinite(n.x) && Number.isFinite(n.y));
  const anyMoved = before.some(b => { const a = after.find(x => x.id === b.id); return a && (a.x !== b.x || a.y !== b.y); });
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(500);
  const restored = await page.evaluate(() => window.diagramEditor.model.nodes.map(n => ({ id: n.id, x: n.x, y: n.y })));
  const sameAsBefore = restored.length === before.length && before.every(b => { const r = restored.find(x => x.id === b.id); return r && r.x === b.x && r.y === b.y; });
  ok('g4: View▸Layout "Grid" changes node positions on the Drilldown example (no NaN) and Ctrl+Z restores them (undoable)',
    anyMoved && noNaN && sameAsBefore, JSON.stringify({ anyMoved, noNaN, sameAsBefore }));
}

// (e) Freeze layout: 保存 JSON に本物の x/y が書き込まれ、layout.algorithm が 'none' になる
{
  const FREEZE_FIX = {
    project: { id: 'DGP-frz', title: 'frz', entry: 'v1' },
    graph: {
      nodes: [{ id: 'A', type: 'block', name: 'A' }, { id: 'B', type: 'block', name: 'B' }],
      edges: [{ id: 'e1', rel: 'flow', from: 'A', to: 'B' }],
    },
    diagrams: [{ meta: { id: 'v1', title: 'v1', projection: 'flat' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'LR' }, nodes: [], edges: [], groups: [] }],
  };
  await page.goto(BASE + APP);
  await page.waitForTimeout(900);
  await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), FREEZE_FIX);
  await page.waitForTimeout(400);
  await page.evaluate(() => window.diagramEditor.freezeLayout());
  await page.waitForTimeout(400);
  const frz = await page.evaluate(() => {
    const ed = window.diagramEditor;
    const savedProj = JSON.parse(ed.hist[ed.histIdx].json);
    const d = savedProj.diagrams.find(x => x.meta.id === 'v1');
    const raw = JSON.stringify(d);
    return {
      layoutAlgorithm: d.layout?.algorithm,
      nodeCount: d.nodes.length,
      nodesHaveXY: d.nodes.every(n => typeof n.x === 'number' && typeof n.y === 'number'),
      noAutoPos: !raw.includes('__autoPos'),
      noDerived: !raw.includes('__derived'),
    };
  });
  ok('g4: Freeze layout writes real x/y into the saved JSON (nodes survive as hand-placed) and sets layout.algorithm to \'none\'',
    frz.layoutAlgorithm === 'none' && frz.nodeCount === 2 && frz.nodesHaveXY && frz.noAutoPos && frz.noDerived, JSON.stringify(frz));
}

// ── 22. (G6) §7.1 Freeze 是正 / §7.2 ツリーのポートとギャップ配線 / §7.3 段階展開 / §7.5 tags・layerBy・MODEL/VIEWS ──
// 背景（GRAPH_CONTRACT.md §7）: ①Freeze 後に Layout を選んでも 1px も動かなかった（旧実装は
// select の無い図でしか x/y を捨てなかった） ②LR ツリーの線が縦積みの兄弟の箱を貫通していた
// （ポートが無く autoSide が上下辺を選ぶため） ③深い木を depth だけで出すと巨大になり、
// 1 段ずつ開く手段が無かった ④overlay の layer: タグを iso/webgl の段へ写す手段が無かった。
{
  // 折線が「端点以外のノードの矩形」を通るかを判定する（直交折線＝軸平行セグメントの帯で見る）
  const piercedNodes = (d, edge, margin = 1) => {
    const pts = Layout.edgePolyline(d, edge);
    if (!pts) return ['<no-route>'];
    const ends = new Set([String(edge.from).split(':')[0], String(edge.to).split(':')[0]]);
    const hits = [];
    for (const n of d.nodes) {
      if (ends.has(n.id)) continue;
      const r = { x1: n.x + margin, y1: n.y + margin, x2: n.x + n.w - margin, y2: n.y + n.h - margin };
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const sx1 = Math.min(a.x, b.x), sx2 = Math.max(a.x, b.x);
        const sy1 = Math.min(a.y, b.y), sy2 = Math.max(a.y, b.y);
        if (sx1 < r.x2 && sx2 > r.x1 && sy1 < r.y2 && sy2 > r.y1) { hits.push(n.id); break; }
      }
    }
    return hits;
  };

  // (c) sample: root → 縦積み 3 兄弟（tree/LR）。派生エッジは out/in ポートで結ばれ、線は列間ギャップで曲がる
  const G6TREE = {
    project: { id: 'DGP-g6tree', title: 'tree ports', entry: 't1' },
    graph: {
      nodes: [
        { id: 'root', type: 'folder', name: 'root' },
        { id: 'a', type: 'folder', name: 'a', parent: 'root' },
        { id: 'b', type: 'folder', name: 'b', parent: 'root' },
        { id: 'c', type: 'folder', name: 'c', parent: 'root' },
      ],
      edges: [
        { id: 'contains~root~a', rel: 'contains', from: 'root', to: 'a' },
        { id: 'contains~root~b', rel: 'contains', from: 'root', to: 'b' },
        { id: 'contains~root~c', rel: 'contains', from: 'root', to: 'c' },
      ],
    },
    diagrams: [{
      meta: { id: 't1', title: 't1', projection: 'flat' },
      select: { roots: ['root'], depth: 1, rels: ['contains'] },
      layout: { algorithm: 'tree', direction: 'LR', nodeSep: 16, rankSep: 140, node: { w: 170, h: 44 } },
      nodes: [], edges: [], groups: [],
    }],
  };
  const pt = Model.normalizeProject(structuredClone(G6TREE));
  const t1 = pt.diagrams[0];
  const eA = t1.edges.find(e => e.id === 'contains~root~a');
  const rootN = t1.nodes.find(n => n.id === 'root'), aN = t1.nodes.find(n => n.id === 'a');
  const savedTree = Model.projectToJSON(pt);
  const treeCase = {
    endpointsHavePorts: t1.edges.every(e => String(e.from).endsWith(':out') && String(e.to).endsWith(':in')),
    parentPortRight: rootN.ports.some(p => p.id === 'out' && p.side === 'right' && p.__derived),
    childPortLeft: aN.ports.some(p => p.id === 'in' && p.side === 'left' && p.__derived),
    routable: !!Layout.edgePolyline(t1, eA),
    noSiblingPierced: t1.edges.every(e => piercedNodes(t1, e).length === 0),
    // 曲がり位置が列間ギャップの中（親の右辺〜子の左辺の間）にある
    bendsInGap: (() => {
      const pts = Layout.edgePolyline(t1, eA);
      const gapL = rootN.x + rootN.w, gapR = aN.x;
      return pts.slice(1, -1).every(p => p.x >= gapL && p.x <= gapR);
    })(),
    portsStrippedOnSave: !savedTree.includes('"ports"') && !/"__[A-Za-z0-9_]*"\s*:/.test(savedTree),
    byteStable: savedTree === Model.projectToJSON(Model.normalizeProject(JSON.parse(savedTree))),
  };
  ok('g6: tree/LR derived edges get synthesized out/in ports; the route bends in the column gap and pierces no sibling box; ports stripped on save',
    Object.values(treeCase).every(Boolean), JSON.stringify(treeCase));

  // (b) layout.node: 派生ノードの既定サイズがビュー単位で効く（未指定は従来既定 140x60）
  const noNodeSize = Model.normalizeProject(Object.assign(structuredClone(G6TREE), {
    diagrams: [Object.assign(structuredClone(G6TREE.diagrams[0]), { layout: { algorithm: 'tree', direction: 'LR' } })],
  })).diagrams[0].nodes;
  const sizeCase = {
    applied: t1.nodes.every(n => n.w === 170 && n.h === 44),
    defaultKept: noNodeSize.every(n => n.w === 140 && n.h === 60),
    notSaved: JSON.parse(savedTree).diagrams[0].nodes.length === 0,   // 派生ノードごと保存に出ない（宣言の layout.node は残る）
  };
  ok('g6: layout.node {w,h} sets the default size of that view\'s derived nodes (absent = 140x60)',
    Object.values(sizeCase).every(Boolean), JSON.stringify(sizeCase));


  // (d) §7.3 段階展開のデータ面: expanded[] は depth を超えて「その子だけ」を出す（孫は出ない）
  const G6EXP = {
    project: { id: 'DGP-g6exp', title: 'expand', entry: 'x1' },
    graph: {
      nodes: [
        { id: '.', type: 'folder', name: 'root' },
        { id: 'a', type: 'folder', name: 'a', parent: '.' },
        { id: 'b', type: 'folder', name: 'b', parent: '.' },
        { id: 'a/1', type: 'folder', name: 'a1', parent: 'a' },
        { id: 'a/2', type: 'file', name: 'a2', parent: 'a' },
        { id: 'a/1/x', type: 'file', name: 'a1x', parent: 'a/1' },
      ],
      edges: [
        { id: 'contains~.~a', rel: 'contains', from: '.', to: 'a' },
        { id: 'contains~.~b', rel: 'contains', from: '.', to: 'b' },
        { id: 'contains~a~a/1', rel: 'contains', from: 'a', to: 'a/1' },
        { id: 'contains~a~a/2', rel: 'contains', from: 'a', to: 'a/2' },
        { id: 'contains~a/1~a/1/x', rel: 'contains', from: 'a/1', to: 'a/1/x' },
      ],
    },
    diagrams: [{
      meta: { id: 'x1', title: 'x1', projection: 'flat' },
      select: { roots: ['.'], depth: 1, rels: ['contains'], expanded: ['a'] },
      layout: { algorithm: 'tree', direction: 'LR', nodeSep: 16, rankSep: 140, node: { w: 170, h: 44 } },
      nodes: [], edges: [], groups: [],
    }],
  };
  const px = Model.normalizeProject(structuredClone(G6EXP));
  const x1 = px.diagrams[0];
  const nodeOf = id => x1.nodes.find(n => n.id === id);
  const expCase = {
    ids: x1.nodes.map(n => n.id).sort().join(','),
    depthUnchanged: Model.normalizeProject(Object.assign(structuredClone(G6EXP), {
      diagrams: [Object.assign(structuredClone(G6EXP.diagrams[0]), { select: { roots: ['.'], depth: 1, rels: ['contains'] } })],
    })).diagrams[0].nodes.map(n => n.id).sort().join(',') === '.,a,b',
    toggleMetaCollapsed: nodeOf('b') === undefined || (nodeOf('a/1').__childCount === 1 && nodeOf('a/1').__expanded === false),
    toggleMetaExpanded: nodeOf('a').__childCount === 2 && nodeOf('a').__expanded === true,
    noToggleForLeaf: nodeOf('a/2').__childCount === undefined,
    savedKeepsExpanded: JSON.parse(Model.projectToJSON(px)).diagrams[0].select.expanded.join(',') === 'a',
    noDunderSaved: !/"__[A-Za-z0-9_]*"\s*:/.test(Model.projectToJSON(px)),
  };
  ok('g6: select.expanded[] adds ONLY the children of the listed nodes beyond depth (grandchildren stay hidden); depth semantics unchanged; expanded kept in saved JSON',
    expCase.ids === '.,a,a/1,a/2,b' && expCase.depthUnchanged && expCase.toggleMetaCollapsed && expCase.toggleMetaExpanded &&
    expCase.noToggleForLeaf && expCase.savedKeepsExpanded && expCase.noDunderSaved, JSON.stringify(expCase));

  // (e) §7.5 select.tags(OR) + layerBy: layer:XXX タグ → 図の layers[] を合成（保存には出さない）
  const G6TAG = {
    project: { id: 'DGP-g6tag', title: 'tags', entry: 'v1' },
    graph: {
      nodes: [
        { id: 'g1', type: 'block', name: 'Gov', tags: ['layer:GOVERNANCE'] },
        { id: 'd1', type: 'block', name: 'Dev', tags: ['layer:DEVELOPMENT'] },
        { id: 'p1', type: 'block', name: 'Pub', tags: ['layer:PUBLISH'] },
        { id: 'n1', type: 'block', name: 'None', tags: ['other'] },
      ],
      edges: [{ id: 'r1', rel: 'flow', from: 'g1', to: 'd1' }],
    },
    diagrams: [{
      meta: { id: 'v1', title: 'v1', projection: 'iso' },
      select: { tags: ['layer:GOVERNANCE', 'layer:DEVELOPMENT', 'layer:PUBLISH'], layerBy: 'tag:layer:' },
      layout: { algorithm: 'grid' }, nodes: [], edges: [], groups: [],
    }],
  };
  const ptag = Model.normalizeProject(structuredClone(G6TAG));
  const v1 = ptag.diagrams[0];
  const savedTag = JSON.parse(Model.projectToJSON(ptag));
  const layerOf = id => v1.nodes.find(n => n.id === id)?.layer;
  const tagCase = {
    tagsOR: v1.nodes.map(n => n.id).sort().join(',') === 'd1,g1,p1',     // other タグの n1 は落ちる
    layersSynthesized: ['GOVERNANCE', 'DEVELOPMENT', 'PUBLISH'].every(l => v1.layers.some(x => x.id === l)),
    assigned: layerOf('g1') === 'GOVERNANCE' && layerOf('d1') === 'DEVELOPMENT' && layerOf('p1') === 'PUBLISH',
    distinctElevation: new Set(['GOVERNANCE', 'DEVELOPMENT', 'PUBLISH'].map(l => Model.layerById(v1, l).elevation)).size === 3,
    firstAppearanceOrder: ['GOVERNANCE', 'DEVELOPMENT', 'PUBLISH'].map(l => Model.layerById(v1, l).z).join(',') === '1,2,3',
    notSaved: savedTag.diagrams[0].layers.every(l => l.id === 'base'),
    selectKept: savedTag.diagrams[0].select.layerBy === 'tag:layer:' && savedTag.diagrams[0].select.tags.length === 3,
  };
  ok('g6: select.tags[] filters by OR and select.layerBy:"tag:layer:" synthesizes one layers[] entry per distinct tag (stacked elevation), stripped from the saved JSON',
    Object.values(tagCase).every(Boolean), JSON.stringify(tagCase));
  globalThis.__G6 = { G6EXP, G6TAG, G6TREE };
}

// (a)(d)(e)(f)(g) ブラウザ側
{
  await page.goto(BASE + APP);
  await page.waitForTimeout(900);
  const beforeErr = errors.length;

  // (f) 左ペインの名称は MODEL / VIEWS（data-role は互換のため据え置き）
  const panes = await page.evaluate(() => ({
    model: document.querySelector('[data-role="left-tabs"] .de-tab[data-tab="model"]')?.textContent,   // §97 見出しはタブ
    noInnerH3: !document.querySelector('.de-entsec h3'),
    views: [...document.querySelectorAll('.de-tab')].map(b => b.textContent).filter(t => /DIAGRAMS/.test(t)).join(','),
    searchPlaceholder: document.querySelector('[data-role="entity-search"]')?.placeholder,
    rolesKept: !!document.querySelector('[data-role="entity-tree"]') && !!document.querySelector('[data-role="nav-tree"]'),
  }));
  ok('g6/§107: left panes are named FILES|ITEMS / DIAGRAMS (data-role attributes unchanged)',
    ['FILES', 'ITEMS'].includes(panes.model) && panes.noInnerH3 && panes.views === 'DIAGRAMS' && panes.searchPlaceholder === "検索…" && panes.rolesKept,
    JSON.stringify(panes));

  // (a) Freeze 後に Grid を選ぶと「全ノード」が動く（旧バグ: 1px も動かない）。Ctrl+Z で元通り。
  const FRZ = {
    project: { id: 'DGP-g6frz', title: 'frz', entry: 'v1' },
    graph: {
      nodes: [{ id: 'A', type: 'block', name: 'A' }, { id: 'B', type: 'block', name: 'B' }, { id: 'C', type: 'block', name: 'C' }],
      edges: [{ id: 'e1', rel: 'flow', from: 'A', to: 'B' }, { id: 'e2', rel: 'flow', from: 'B', to: 'C' }],
    },
    diagrams: [{ meta: { id: 'v1', title: 'v1', projection: 'flat' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'LR' }, nodes: [], edges: [], groups: [] }],
  };
  await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), FRZ);
  await page.waitForTimeout(400);
  await page.evaluate(() => window.diagramEditor.freezeLayout());
  await page.waitForTimeout(400);
  // Freeze 後に手で少しずらす（＝実運用の「固定してから微調整した図」）。この状態から Layout を
  // 選び直しても 1px も動かなかったのが §7.1 で直した症状。座標が偶然一致しないよう明示的にずらす。
  await page.evaluate(() => {
    const ed = window.diagramEditor;
    for (const n of ed.model.nodes) { n.x += 77; n.y += 55; ed.markHandPlaced(n); }
    ed.commit();
  });
  await page.waitForTimeout(300);
  const frozen = await page.evaluate(() => window.diagramEditor.model.nodes.map(n => ({ id: n.id, x: n.x, y: n.y, derived: !!n.__derived, auto: !!n.__autoPos })));
  await page.locator('.de-menu[data-menu="View"] .de-menu-label').click();
  await page.waitForTimeout(150);
  await page.locator('.de-menu[data-menu="View"] .de-menu-item', { hasText: 'Grid' }).click();
  await page.waitForTimeout(500);
  const afterGrid = await page.evaluate(() => window.diagramEditor.model.nodes.map(n => ({ id: n.id, x: n.x, y: n.y })));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(600);
  const restored = await page.evaluate(() => window.diagramEditor.model.nodes.map(n => ({ id: n.id, x: n.x, y: n.y })));
  const frzCase = {
    frozenHandPlaced: frozen.length === 3 && frozen.every(n => !n.derived && !n.auto && Number.isFinite(n.x)),
    allMoved: afterGrid.every(a => { const f = frozen.find(x => x.id === a.id); return f && (a.x !== f.x || a.y !== f.y); }),
    noNaN: afterGrid.every(a => Number.isFinite(a.x) && Number.isFinite(a.y)),
    undoRestores: restored.every(r => { const f = frozen.find(x => x.id === r.id); return f && r.x === f.x && r.y === f.y; }),
  };
  ok('g6: after Freeze layout, picking View▸Layout Grid re-places EVERY node (frozen/hand-placed included) and Ctrl+Z restores the frozen coordinates',
    Object.values(frzCase).every(Boolean), JSON.stringify({ frzCase, frozen: frozen.map(n => [n.x, n.y]), afterGrid: afterGrid.map(n => [n.x, n.y]) }));

  // pinned なノードは再配置から除外される（§7.1）
  const pinCase = await page.evaluate(() => {
    const ed = window.diagramEditor;
    const n = ed.model.nodes[0];
    n.pinned = true; ed.markHandPlaced(n);
    const before = { id: n.id, x: n.x, y: n.y };
    ed.setLayoutAlgorithm('radial');
    const after = ed.model.nodes.find(x => x.id === before.id);
    return { before, after: { x: after?.x, y: after?.y, pinned: after?.pinned },
      othersMoved: ed.model.nodes.filter(x => x.id !== before.id).length > 0 };
  });
  ok('g6: node.pinned === true keeps that node out of the re-layout (everything else is re-placed)',
    pinCase.after.pinned === true && pinCase.after.x === pinCase.before.x && pinCase.after.y === pinCase.before.y && pinCase.othersMoved,
    JSON.stringify(pinCase));

  // (d) ▸ グリフの実クリックで expanded が増え子が描かれる → ▾ で閉じると子孫 id も消える
  await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), globalThis.__G6.G6EXP);
  await page.waitForTimeout(500);
  const glyphs = await page.evaluate(() => ({
    rendered: [...document.querySelectorAll('[data-renderer="flat"] [data-kind="expander"]')].map(g => g.dataset.id).sort().join(','),
    texts: [...document.querySelectorAll('[data-renderer="flat"] [data-kind="expander"] text')].map(t => t.textContent).sort().join(','),
    nodes: [...document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]')].map(g => g.dataset.id).sort().join(','),
  }));
  const clickExpander = async id => {
    const p = await page.evaluate(nid => {
      const ed = window.diagramEditor, r = ed.renderer;
      const n = ed.model.nodes.find(x => x.id === nid);
      const b = r.expanderRect(n); if (!b) return null;
      const rect = r.svg.getBoundingClientRect(), v = r.view;
      return { x: rect.left + v.x + (b.x + b.w / 2) * v.k, y: rect.top + v.y + (b.y + b.h / 2) * v.k };
    }, id);
    if (!p) return false;
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(500);
    return true;
  };
  const clickedA1 = await clickExpander('a/1');
  const afterExpand = await page.evaluate(() => ({
    expanded: (window.diagramEditor.model.select.expanded || []).slice().sort().join(','),
    nodes: [...document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]')].map(g => g.dataset.id).sort().join(','),
    saved: JSON.parse(window.diagramEditor.hist[window.diagramEditor.histIdx].json).diagrams[0].select.expanded.slice().sort().join(','),
  }));
  const clickedA = await clickExpander('a');   // ▾ を押して閉じる → 子孫 'a/1' も expanded から消える
  const afterCollapse = await page.evaluate(() => ({
    expanded: (window.diagramEditor.model.select.expanded || []).join(','),
    nodes: [...document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]')].map(g => g.dataset.id).sort().join(','),
  }));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(600);
  const undoExpand = await page.evaluate(() => (window.diagramEditor.model.select.expanded || []).slice().sort().join(','));
  const expUI = {
    glyphs, clickedA1, afterExpand, clickedA, afterCollapse, undoExpand,
    glyphOnCollapsed: glyphs.rendered === 'a,a/1' && glyphs.texts.includes('▸1') && glyphs.texts.includes('▾2'),
    expandedByClick: afterExpand.expanded === 'a,a/1' && afterExpand.nodes === '.,a,a/1,a/1/x,a/2,b' && afterExpand.saved === 'a,a/1',
    collapseDropsDescendants: afterCollapse.expanded === '' && afterCollapse.nodes === '.,a,b',
    undoable: undoExpand === 'a,a/1',
  };
  ok('g6: clicking the ▸ glyph toggles select.expanded (children render, saved JSON keeps it); ▾ collapse also drops descendant ids; undoable',
    expUI.glyphOnCollapsed && expUI.expandedByClick && expUI.collapseDropsDescendants && expUI.undoable, JSON.stringify(expUI));

  // (e) iso/webgl が合成レイヤを段として積む
  const G6TAG = globalThis.__G6.G6TAG;
  await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), G6TAG);
  await page.waitForTimeout(700);
  const isoY = await page.evaluate(() => {
    const ed = window.diagramEditor;
    const ys = {};
    for (const g of document.querySelectorAll('[data-renderer="iso"] [data-kind="node"]')) {
      const b = g.getBBox ? g.getBBox() : null; if (b) ys[g.dataset.id] = Math.round(b.y);
    }
    return { ys, layers: ed.model.layers.map(l => [l.id, l.z, l.elevation]) };
  });
  await page.locator('.de-iconbar button[data-projection="webgl"]').click();
  await page.waitForTimeout(2200);
  // three のノード実体は group の入れ子（子メッシュの local position は 0）なのでワールド座標で測る
  const glY = await page.evaluate(() => {
    const T = window.__DE_THREE_NS__; const ys = {};
    const r = window.diagramEditor.renderer; r.root.updateMatrixWorld(true);
    r.root.traverse(o => {
      const id = o.userData?.nodeId; if (!id) return;
      const v = o.getWorldPosition(new T.Vector3());
      ys[id] = Math.max(ys[id] ?? -Infinity, Math.round(v.y * 100) / 100);
    });
    return ys;
  });
  const stackCase = {
    isoDistinct: new Set(Object.values(isoY.ys)).size === 3,
    webglDistinct: new Set(Object.values(glY)).size === 3,
    layers: isoY.layers, isoY: isoY.ys, glY,
  };
  ok('g6: iso and webgl stack the synthesized layerBy layers (3 distinct elevations, one per layer: tag)',
    stackCase.isoDistinct && stackCase.webglDistinct, JSON.stringify(stackCase));

  // (g) インスペクタの type select が抽出器の型（folder 等）を知っている
  await page.locator('.de-iconbar button[data-projection="flat"]').click();
  await page.waitForTimeout(400);
  await page.evaluate(p => window.diagramEditor.loadProject(structuredClone(p)), globalThis.__G6.G6TREE);
  await page.waitForTimeout(500);
  const typeSel = await page.evaluate(() => {
    const ed = window.diagramEditor;
    ed.select({ kind: 'node', id: 'root' });
    const labels = [...document.querySelectorAll('.de-inspector label')];
    const l = labels.find(x => x.textContent === 'type');
    const sel = l?.nextElementSibling;
    return { tag: sel?.tagName, value: sel?.value, hasFolder: [...(sel?.options || [])].some(o => o.value === 'folder'),
      optionCount: sel?.options.length, liveType: ed.model.nodes.find(n => n.id === 'root').type };
  });
  ok('g6: inspector type select knows the extractor types — a folder node shows "folder", not "block"',
    typeSel.tag === 'SELECT' && typeSel.value === 'folder' && typeSel.hasFolder && typeSel.liveType === 'folder', JSON.stringify(typeSel));
  ok('g6: no page errors during the G6 browser checks', errors.length === beforeErr, errors.slice(beforeErr).join(' | ') || 'clean');
}

// ── 23. (G7) §7.4 入れ子（FFBD/IBD）・遅延ドリルダウン・エッジのリフティング ──
// 背景（GRAPH_CONTRACT.md §7.4）: ①深い木を 1 枚に出すと読めないので「枠の中に子を並べ、
// 続きはクリックで潜る」形が要る ②潜り先のビューを事前生成すると JSON が膨らむので、
// クリック時に仮想ビュー（view~<nodeId>）を作って捨てる ③枠の中に閉じた関係線は情報量が無いので、
// 異なるブロックの子孫どうしのエッジは 1 本へ集約（リフティング）して本数だけ見せる。
{
  const rectOf = (d, g) => Model.groupRect(d, g);
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const inside = (r, n) => n.x >= r.x - 0.5 && n.y >= r.y - 0.5 && n.x + n.w <= r.x + r.w + 0.5 && n.y + n.h <= r.y + r.h + 0.5;

  // (a) 2 root ＋ 葉 root の nested ビュー: root ごとに container 1 枚・子は枠の中・枠どうしは重ならない
  const G7NEST = {
    project: { id: 'DGP-g7', title: 'nested', entry: 'n1' },
    graph: {
      nodes: [
        { id: 'ga', type: 'folder', name: 'A' }, { id: 'gb', type: 'folder', name: 'B' }, { id: 'gc', type: 'file', name: 'C' },
        { id: 'ga/1', type: 'folder', name: 'a1', parent: 'ga' }, { id: 'ga/2', type: 'folder', name: 'a2', parent: 'ga' },
        { id: 'ga/1/x', type: 'file', name: 'a1x', parent: 'ga/1' }, { id: 'ga/1/z', type: 'file', name: 'a1z', parent: 'ga/1' },
        { id: 'ga/2/y', type: 'file', name: 'a2y', parent: 'ga/2' },
        { id: 'gb/1', type: 'folder', name: 'b1', parent: 'gb' }, { id: 'gb/2', type: 'file', name: 'b2', parent: 'gb' },
        { id: 'gb/1/w', type: 'file', name: 'b1w', parent: 'gb/1' },
        { id: '~ext/out', type: 'external', name: 'out' },
      ],
      edges: [
        { id: 'contains~ga~ga/1', rel: 'contains', from: 'ga', to: 'ga/1' },
        { id: 'contains~ga~ga/2', rel: 'contains', from: 'ga', to: 'ga/2' },
        { id: 'contains~ga/1~ga/1/x', rel: 'contains', from: 'ga/1', to: 'ga/1/x' },
        { id: 'contains~ga/1~ga/1/z', rel: 'contains', from: 'ga/1', to: 'ga/1/z' },
        { id: 'contains~ga/2~ga/2/y', rel: 'contains', from: 'ga/2', to: 'ga/2/y' },
        { id: 'contains~gb~gb/1', rel: 'contains', from: 'gb', to: 'gb/1' },
        { id: 'contains~gb~gb/2', rel: 'contains', from: 'gb', to: 'gb/2' },
        { id: 'contains~gb/1~gb/1/w', rel: 'contains', from: 'gb/1', to: 'gb/1/w' },
        { id: 'imports~ga/1/x~ga/1/z', rel: 'imports', from: 'ga/1/x', to: 'ga/1/z' },   // ブロック ga/1 の中に閉じる → 描かない
        { id: 'imports~ga/1/x~ga/2/y', rel: 'imports', from: 'ga/1/x', to: 'ga/2/y' },   // 同じ枠の中の別ブロック → リフト ×1
        { id: 'imports~ga/1/x~gb/1/w', rel: 'imports', from: 'ga/1/x', to: 'gb/1/w' },   // 枠をまたぐ → リフト
        { id: 'imports~ga/1/z~gb/1/w', rel: 'imports', from: 'ga/1/z', to: 'gb/1/w' },   //   〃（同じ 2 ブロック間 → ×2 へ集約）
        { id: 'imports~ga/1~gb/2', rel: 'imports', from: 'ga/1', to: 'gb/2' },           // 両端が直接表示 → 通常の派生エッジのまま
        { id: 'imports~ga/2/y~~ext/out', rel: 'imports', from: 'ga/2/y', to: '~ext/out' }, // 表示外へ出る → 描かない
      ],
    },
    diagrams: [{
      meta: { id: 'n1', title: 'n1', projection: 'flat' },
      select: { roots: ['ga', 'gb', 'gc'], depth: 1, mode: 'nested', rels: ['contains', 'imports'] },
      layout: { algorithm: 'nested', inner: 'layered', direction: 'LR', node: { w: 170, h: 44 } },
      layers: [{ id: 'base' }], nodes: [], edges: [], groups: [],
    }],
  };
  const pn = Model.normalizeProject(structuredClone(G7NEST));
  const n1 = pn.diagrams[0];
  const gA = n1.groups.find(g => g.id === 'nested~ga'), gB = n1.groups.find(g => g.id === 'nested~gb');
  const rA = gA && rectOf(n1, gA), rB = gB && rectOf(n1, gB);
  const nOf = id => n1.nodes.find(n => n.id === id);
  const savedN = Model.projectToJSON(pn);
  const nestCase = {
    groups: n1.groups.map(g => g.id).sort().join(','),
    containersKind: n1.groups.every(g => g.kind === 'container' && g.__derived),
    rootsNotDrawnAsBoxes: !nOf('ga') && !nOf('gb'),
    leafRootIsPlainBlock: !!nOf('gc'),
    membersAreTheVisibleChildren: gA.members.slice().sort().join(',') === 'ga/1,ga/2' && gB.members.slice().sort().join(',') === 'gb/1,gb/2',
    childrenInside: !!rA && !!rB && inside(rA, nOf('ga/1')) && inside(rA, nOf('ga/2')) && inside(rB, nOf('gb/1')) && inside(rB, nOf('gb/2')),
    containersDoNotOverlap: !!rA && !!rB && !overlaps(rA, rB),
    leafRootOutsideContainers: !overlaps(rA, nOf('gc')) && !overlaps(rB, nOf('gc')),
    labelsFromGraph: gA?.label === 'A' && gB?.label === 'B',
    noNaN: n1.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)),
    drillLinks: nOf('ga/1').link === 'view~ga/1' && nOf('gb/1').link === 'view~gb/1' && nOf('gc').link === undefined,
    // 保存には container も view~ リンクも出ない（全部派生物）
    savedClean: !savedN.includes('nested~') && !savedN.includes('view~') && !/"__[A-Za-z0-9_]*"\s*:/.test(savedN),
    savedGroupsEmpty: JSON.parse(savedN).diagrams[0].groups.length === 0,
    byteStable: savedN === Model.projectToJSON(Model.normalizeProject(JSON.parse(savedN))),
  };
  ok('g7: select.mode "nested" derives ONE container group per root (visible children laid out inside by layout.inner, containers non-overlapping, leaf roots stay plain blocks); nothing of it is saved',
    nestCase.groups === 'nested~ga,nested~gb' && Object.values(nestCase).every(v => v === true || typeof v === 'string'), JSON.stringify(nestCase));

  // (b) エッジのリフティング: ブロック内に閉じるものは描かない・両端直接表示はそのまま・集約は count 付き
  const eOf = id => n1.edges.find(e => e.id === id);
  const twoWay = eOf('lift~imports~ga/1~gb/1');
  const liftCase = {
    liftedIds: n1.edges.filter(e => e.__lifted).map(e => e.id).sort().join(','),
    aggregated: twoWay?.label === 'imports ×2' && twoWay?.props?.count === 2,
    samples: (twoWay?.props?.samples || []).slice().sort().join(',') === 'imports~ga/1/x~gb/1/w,imports~ga/1/z~gb/1/w',
    withinFrame: eOf('lift~imports~ga/1~ga/2')?.props?.count === 1,     // 同じ枠の中でもブロックが違えばリフトする
    noIntraBlockEdge: !eOf('imports~ga/1/x~ga/1/z') && !n1.edges.some(e => e.id === 'lift~imports~ga/1~ga/1'),
    directPairKept: !!eOf('imports~ga/1~gb/2') && !eOf('imports~ga/1~gb/2').__lifted && !n1.edges.some(e => e.id === 'lift~imports~ga/1~gb/2'),
    outsideDropped: !n1.edges.some(e => e.id.includes('~ext/out')),
    relLookFromPreset: twoWay?.arrowEnd === 'arrow' && twoWay?.line === 'solid',
    containsNeverLifted: !n1.edges.some(e => e.__lifted && e.rel === 'contains'),
    noContainerEndpoints: n1.edges.every(e => nOf(String(e.from).split(':')[0]) && nOf(String(e.to).split(':')[0])),
  };
  ok('g7: edges are lifted onto the displayed blocks — one derived edge per (blockA, blockB, rel) labelled "rel ×N" with props.count/samples; edges inside one block or reaching outside the view are dropped; directly-displayed pairs keep their normal derived form; contains is never lifted',
    liftCase.liftedIds === 'lift~imports~ga/1~ga/2,lift~imports~ga/1~gb/1' && Object.values(liftCase).every(v => v === true || typeof v === 'string'),
    JSON.stringify(liftCase));

  // (c) ▸ で子を展開すると、その子は「親コンテナの中の sub-container」として入れ子になる（1 段）
  const G7SUB = structuredClone(G7NEST);
  G7SUB.diagrams[0].select.expanded = ['ga/1'];
  const ps = Model.normalizeProject(G7SUB);
  const s1 = ps.diagrams[0];
  const rOuter = s1.groups.find(g => g.id === 'nested~ga'), rInner = s1.groups.find(g => g.id === 'nested~ga/1');
  const ro = rOuter && rectOf(s1, rOuter), ri = rInner && rectOf(s1, rInner);
  const sNode = id => s1.nodes.find(n => n.id === id);
  const subCase = {
    groups: s1.groups.map(g => g.id).sort().join(','),
    subInsideParent: !!ro && !!ri && ri.x >= ro.x && ri.y >= ro.y && ri.x + ri.w <= ro.x + ro.w && ri.y + ri.h <= ro.y + ro.h,
    outerPadBigger: rOuter?.pad > rInner?.pad,
    parentLink: rInner?.__containerParent === 'nested~ga',
    grandchildrenDrawnInside: !!sNode('ga/1/x') && inside(ri, sNode('ga/1/x')) && inside(ri, sNode('ga/1/z')),
    siblingStillInOuterOnly: inside(ro, sNode('ga/2')) && !overlaps(ri, sNode('ga/2')),
    // 展開してコンテナになったノードは箱として描かれないので、閉じる ▾ は枠側に付く
    collapseToggleOnGroup: rInner?.__expanded === true && rInner?.__childCount === 2 && !sNode('ga/1'),
    intraEdgeNowDrawn: !!s1.edges.find(e => e.id === 'imports~ga/1/x~ga/1/z'),   // 中身が出たので閉じていたエッジが現れる
    stillLiftedToNewBlocks: !!s1.edges.find(e => e.id === 'lift~imports~ga/1/x~gb/1'),
  };
  ok('g7: expanding a child inside a container re-nests it as a sub-container (one level; deeper goes via drill-down), moves the ▾ collapse toggle onto the frame, and re-lifts the edges onto the newly visible blocks',
    subCase.groups === 'nested~ga,nested~ga/1,nested~gb' && Object.values(subCase).every(v => v === true || typeof v === 'string'), JSON.stringify(subCase));


  globalThis.__G7 = { G7NEST };
}

// ── 25. (G10) 連結成分パッキング / 長いラベル ──
// 背景: ③170×44 の派生ノードで長いラベルがアイコン／サブラベルへ重なった ②大きな図の Fit が読めない
// （成分ごとに詰めずに並べていた）。実データでの Fit・リフト線・overlay の検査はリポジトリ側の検査へ。
{
  // (b) 連結成分パッキング: 成分ごとに配置され、成分の bbox どうしが重ならず、決定的
  {
    const mk = (prefix, n) => ({
      nodes: Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, w: 120, h: 50 })),
      edges: Array.from({ length: n - 1 }, (_, i) => ({ from: `${prefix}${i}`, to: `${prefix}${i + 1}` })),
    });
    const a = mk('a', 5), b = mk('b', 4), c = mk('c', 3);
    const nodes = [...a.nodes, ...b.nodes, ...c.nodes];
    const edges = [...a.edges, ...b.edges, ...c.edges];
    const boxOf = (pos, list) => {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const n of list) { const p = pos.get(n.id); x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y); x2 = Math.max(x2, p.x + n.w); y2 = Math.max(y2, p.y + n.h); }
      return { x1, y1, x2, y2 };
    };
    const pack = {};
    for (const algorithm of ['layered', 'tree', 'force', 'radial']) {
      const p1 = LayoutAlgos.layoutGraph(nodes, edges, { algorithm, direction: 'LR', seed: 5 });
      const p2 = LayoutAlgos.layoutGraph(nodes, edges, { algorithm, direction: 'LR', seed: 5 });
      const boxes = [a, b, c].map(g => boxOf(p1, g.nodes));
      let overlap = 0;
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const u = boxes[i], v = boxes[j];
        if (Math.min(u.x2, v.x2) - Math.max(u.x1, v.x1) > 0.01 && Math.min(u.y2, v.y2) - Math.max(u.y1, v.y1) > 0.01) overlap++;
      }
      const deterministic = [...p1].every(([k, v]) => p2.get(k) && p2.get(k).x === v.x && p2.get(k).y === v.y);
      const W = Math.max(...boxes.map(x => x.x2)) - Math.min(...boxes.map(x => x.x1));
      const H = Math.max(...boxes.map(x => x.y2)) - Math.min(...boxes.map(x => x.y1));
      pack[algorithm] = { overlap, deterministic, aspect: +(W / H).toFixed(2) };
    }
    // 成分が 1 つのグラフでは結果が従来と同一（パッキング経路に入らない）
    const single = mk('s', 6);
    const before = LayoutAlgos.layoutGraph(single.nodes, single.edges, { algorithm: 'layered', direction: 'LR' });
    pack.singleComponentUntouched = before.get('s0').x === 0 && before.get('s0').y === 0;
    ok('g10: layoutGraph packs weakly-connected components separately for layered/tree/force/radial — component boxes never overlap, output is deterministic, and a single-component graph is untouched',
      Object.values(pack).every(v => v === true || (v.overlap === 0 && v.deterministic)), JSON.stringify(pack));
  }

  const fitPage = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  fitPage.on('pageerror', e => errors.push('g10-fit: ' + e.message.slice(0, 160)));
  await fitPage.goto(BASE + APP);
  await fitPage.waitForTimeout(1200);

  // (e) 上限（2.2×w）でも入らないラベルは … ＋ <title>。さらに h<40 の箱ではサブラベルを描かず title へ回す。
  {
    const longName = 'a_very_long_generated_module_name_that_never_fits_in_any_box.mjs';
    const mk = h => ({
      project: { id: 'DGP-g10', title: 'g10', entry: 'e1' },
      graph: { nodes: [{ id: 'root', type: 'folder', name: 'root' }, { id: 'root/x', type: 'file', name: longName, parent: 'root', icon: 'doc', sublabel: 'root/' }], edges: [{ id: 'contains~root~root/x', rel: 'contains', from: 'root', to: 'root/x' }] },
      diagrams: [{ meta: { id: 'e1', title: 'e1', projection: 'flat' }, select: { roots: ['root'], depth: 1, rels: ['contains'] }, layout: { algorithm: 'tree', direction: 'LR', node: { w: 170, h } }, nodes: [], edges: [], groups: [] }],
    });
    const read = () => {
      const g = document.querySelector('[data-renderer="flat"] [data-kind="node"][data-id="root/x"]');
      const n = window.diagramEditor.model.nodes.find(x => x.id === 'root/x');
      return { w: n.w, h: n.h, text: [...g.querySelectorAll('text.de-node-label')].map(t => t.textContent).join(''), title: g.querySelector('title')?.textContent || null, sub: !!g.querySelector('text.de-node-sublabel') };
    };
    await fitPage.evaluate(p => window.diagramEditor.loadProject(p), mk(44));
    await fitPage.waitForTimeout(700);
    const ell = await fitPage.evaluate(read);
    await fitPage.evaluate(p => window.diagramEditor.loadProject(p), mk(32));
    await fitPage.waitForTimeout(700);
    const shortBox = await fitPage.evaluate(read);
    const full = `root/${longName}`;
    ok('g10: a label that still does not fit at 2.2x is truncated with an ellipsis and the full text (with the parent path) goes into the <title> tooltip; a box shorter than two lines (h<40) drops the sublabel into that tooltip too',
      ell.w === Math.round(170 * 2.2) && ell.text.endsWith('…') && ell.title === full && ell.sub === true
      && shortBox.sub === false && shortBox.title === full && shortBox.text.endsWith('…'),
      JSON.stringify({ ell, shortBox }));
  }
  await fitPage.close();
}

// ── 26. (G11) §9 説明の出どころ・鮮度バッジ ──
// 背景: 説明はほぼ空で、誰が書いたかも分からなかった。来歴 4 状態のバッジと、人が書き直したときの層の切り替えを固定する。
{
  const g11 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g11.on('pageerror', e => errors.push('g11: ' + e.message.slice(0, 160)));
  await g11.goto(BASE + APP);
  await g11.waitForTimeout(1200);

  // (d) §9 インスペクタの来歴バッジ 4 状態（source / ai / ai+stale / human）＋ ツールチップ
  const badges = await g11.evaluate(() => {
    const ed = window.diagramEditor;
    const mk = (id, props) => ({ id, entityId: id, type: 'block', label: id, x: 20, y: 20, w: 120, h: 44, props });
    ed.loadProject({
      project: { id: 'DGP-g11', title: 'g11', entry: 'd1' },
      graph: {
        nodes: [
          { id: 'n_source', type: 'block', name: 'n_source', props: { description: '抽出した説明', descriptionSource: 'source', descriptionBasis: 'aabbccdd' } },
          { id: 'n_ai', type: 'block', name: 'n_ai', props: { description: 'AI の説明', descriptionSource: 'ai', descriptionBasis: 'aabbccdd' } },
          { id: 'n_stale', type: 'block', name: 'n_stale', props: { description: '古い AI の説明', descriptionSource: 'ai', descriptionBasis: 'aabbccdd', descriptionStale: true } },
          { id: 'n_human', type: 'block', name: 'n_human', props: { description: '人の説明', descriptionSource: 'human' } },
          { id: 'n_bare', type: 'block', name: 'n_bare', props: { description: '来歴なしの説明' } },
        ],
        edges: [],
      },
      diagrams: [{
        meta: { id: 'd1', title: 'd1' }, layers: [{ id: 'base' }], groups: [], edges: [],
        nodes: ['n_source', 'n_ai', 'n_stale', 'n_human', 'n_bare'].map((id, i) => ({ ...mk(id, undefined), y: 20 + i * 70 })),
      }],
    });
    const out = {};
    for (const id of ['n_source', 'n_ai', 'n_stale', 'n_human', 'n_bare']) {
      ed.select({ kind: 'node', id });
      const b = ed.inspector.querySelector('.de-desc-badge');
      out[id] = b ? { text: b.textContent, tip: (b.title || '').length, src: b.dataset.source } : null;
      // §8 の既存契約: label 'description（説明）' の次の要素は必ず textarea（mbse2 の検出方式）
      const l = [...ed.inspector.querySelectorAll('label')].find(x => x.textContent.startsWith('description'));
      out[id] && (out[id].nextIsTextarea = l?.nextElementSibling?.tagName === 'TEXTAREA');
    }
    return out;
  });
  ok('g11: the inspector shows a provenance badge for each of the 4 description sources (✓ 抽出 / ▲ AI / ⚠ AI・要再確認 / ✎ 人) with an explanatory tooltip, shows none for a description without provenance, and keeps label→textarea adjacency',
    badges.n_source?.text === '✓ 抽出' && badges.n_ai?.text === '▲ AI' && badges.n_stale?.text === '⚠ AI・要再確認'
    && badges.n_human?.text === '✎ 人' && badges.n_bare === null
    && [badges.n_source, badges.n_ai, badges.n_stale, badges.n_human].every(b => b.tip > 10 && b.nextIsTextarea),
    JSON.stringify(badges));

  // (e) インスペクタで説明を書き換えると human 層になり（⚠ は解消）、台帳の往復（保存形式）でも残る
  const edited = await g11.evaluate(() => {
    const ed = window.diagramEditor;
    ed.select({ kind: 'node', id: 'n_stale' });
    const ta = ed.inspector.querySelector('.de-desc-input');
    ta.value = '人が書き直した説明';
    ta.dispatchEvent(new Event('change'));
    // rebuildLedger は projectToJSON→normalizeProject の往復＝保存形式を通っている
    const n = ed.project.graph.nodes.find(x => x.id === 'n_stale');
    ed.select({ kind: 'node', id: 'n_stale' });
    const badge = ed.inspector.querySelector('.de-desc-badge');
    return { props: n.props, badge: badge?.textContent, json: /"descriptionSource":\s*"human"/.test(JSON.stringify(ed.project)) };
  });
  ok('g11: editing a description in the inspector flips descriptionSource to "human", clears descriptionStale, keeps the basis, survives the ledger round-trip and repaints the badge',
    edited.props?.description === '人が書き直した説明' && edited.props?.descriptionSource === 'human'
    && edited.props?.descriptionStale === undefined && edited.props?.descriptionBasis === 'aabbccdd'
    && edited.badge === '✎ 人' && edited.json, JSON.stringify(edited));
  await g11.close();
}

// ── 27. (G12-A) §11 対話層 P1 — PROPOSALS タブ / op 単位の ✓✗ / ゴーストプレビュー / 判定の書き出し ──
// 背景: AI はツールの「外」にいる。会話はファイル（JSON）で往復する。ブラウザは **提案を見せて
// 判定を記録するだけ** で、プロジェクトも overlay も書き換えない（書き込みは bin/apply.mjs）。
// ここで守らせたい不変条件は「読み込んでも判定を付けても projectToJSON がバイト安定」。
{
  const g12 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g12.on('pageerror', e => errors.push('g12: ' + e.message.slice(0, 160)));
  const beforeErrG12 = errors.length;
  const FIXTURE = join(REPO, ENGINE_REL + '/verification/fixtures/sample.proposals.json');
  await g12.goto(`${BASE + APP}?src=${SAMPLE_JSON}`);
  await g12.waitForTimeout(1200);
  // overview は iso 既定。ゴーストは flat の描画なので 2D へ寄せてから基準を取る
  await g12.locator('.de-iconbar button[data-projection="flat"]').click();
  await g12.waitForTimeout(400);
  await g12.evaluate(() => { try { localStorage.removeItem('de-proposal-verdicts'); } catch {} });

  // (a) PROPOSALS タブが VIEWS / PALETTE と並び、File ▸ Open proposals… の実ファイルピッカーで読める
  await openLeftPane(g12);   // PROPOSALS/VIEWS は左ペインの下段。既定で畳まれているので先に開く
  const tabsBefore = await g12.locator('[data-role="left-tabs"] .de-tab:not([hidden])').allTextContents();
  const baseline = await g12.evaluate(() => window.diagramEditor.projectJSON());
  await g12.locator('.de-menu[data-menu="File"] .de-menu-label').click();
  const fcPromise = g12.waitForEvent('filechooser');
  await g12.locator('.de-menu-item', { hasText: 'Open proposals' }).click();
  await (await fcPromise).setFiles(FIXTURE);
  await g12.waitForTimeout(500);
  const listed = await g12.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-role="proposal-list"] .de-proprow')];
    return {
      tab: document.querySelector('[data-role="left-tabs"] .de-tab.active')?.textContent,
      paneOpen: !document.querySelector('.de-tabpane[data-tab="proposals"]')?.classList.contains('de-collapsed'),
      file: document.querySelector('[data-role="proposals-file"]')?.textContent,
      rows: rows.map(r => ({ id: r.dataset.proposal, name: r.querySelector('.de-entname')?.textContent, count: r.querySelector('.de-propcount')?.textContent })),
      json: window.diagramEditor.projectJSON(),
    };
  });
  ok('g12/§60: the PROPOSALS tab is hidden until `File ▸ Open proposals…` loads a *.proposals.json through a real file picker (no network), and the tab lists every proposal with its op count and how many are already decided',
    ['FILES/DIAGRAMS', 'ITEMS/DIAGRAMS', 'DIAGRAMS'].includes(tabsBefore.join('/')) && listed.tab === 'PROPOSALS' && listed.paneOpen
    && listed.file === 'sample.proposals.json' && listed.rows.length === 2
    && listed.rows[0].id === 'P-0001' && listed.rows[0].count === '5 op・判定 0/5'
    && listed.rows[1].count === '3 op・判定 0/3' && listed.json === baseline,
    JSON.stringify({ tabs: tabsBefore, ...listed, json: undefined }));

  // (b) 提案を選ぶ → 右ペインに title/intent/rationale ＋ op 一覧（1 行表現・note・✓/✗・理由欄）＋ questions
  await g12.locator('.de-proprow[data-proposal="P-0001"]').click();
  await g12.waitForTimeout(400);
  const detail = await g12.evaluate(() => {
    const insp = document.querySelector('.de-inspector');
    const rows = [...insp.querySelectorAll('[data-role="op-list"] .de-oprow')];
    return {
      proposal: insp.dataset.proposal,
      meta: insp.querySelector('[data-role="proposal-meta"]')?.textContent || '',
      ops: rows.map(r => ({
        line: r.querySelector('.de-opline')?.textContent,
        note: r.querySelector('.de-opnote')?.textContent || null,
        accept: !!r.querySelector('[data-role="op-accept"]'),
        reject: !!r.querySelector('[data-role="op-reject"]'),
        reason: !!r.querySelector('[data-role="op-reason"]'),
      })),
      questions: [...insp.querySelectorAll('[data-role="question-list"] .de-qrow')]
        .map(q => ({ id: q.dataset.question, answer: !!q.querySelector('[data-role="q-answer"]') })),
      json: window.diagramEditor.projectJSON(),
    };
  });
  ok('g12: selecting a proposal fills the right pane with title / intent / rationale, one row per op carrying a human-readable one-liner + its note + ✓ / ✗ buttons + a reason input, and every question with an answer textarea',
    detail.proposal === 'P-0001' && detail.meta.includes('artifacts/ 周辺の説明') && detail.meta.includes('intent') && detail.meta.includes('rationale')
    && detail.ops.length === 5 && detail.ops.every(o => o.accept && o.reject && o.reason)
    && detail.ops[0].line === '説明を設定: E-outputs' && detail.ops[1].line === 'タグ追加: layer:PUBLISH → E-outputs' /* §74 番号は箱の名前の見出しへ */
    && detail.ops[2].line.startsWith('2. ノード追加: E-reports') && detail.ops[3].line === '3. エッジ追加: E-reports → E-viewer (publishes)'
    && detail.ops[0].note?.includes('publish.yml')
    && detail.questions.length === 2 && detail.questions.every(q => q.answer) && detail.json === baseline,
    JSON.stringify({ ...detail, meta: detail.meta.slice(0, 40), json: undefined }));

  // (c) キャンバスのプレビュー: 既存は accent リング、add-node / add-edge はゴースト（点線・半透明）
  const preview = await g12.evaluate(() => {
    const w = window.diagramEditor.renderer.world;
    return {
      rings: w.querySelectorAll('.de-preview-hit').length,
      ringIds: [...w.querySelectorAll('.de-preview-ring')].map(r => r.dataset.ring),
      ghostNodes: [...w.querySelectorAll('.de-ghost-node')].map(g => g.dataset.ghost),
      ghostEdges: w.querySelectorAll('.de-ghost-edge').length,
      dashed: getComputedStyle(w.querySelector('.de-ghost-shape')).strokeDasharray,
      opacity: getComputedStyle(w.querySelector('.de-ghost-layer')).opacity,
      inModel: window.diagramEditor.model.nodes.some(n => n.id === 'E-reports'),
      // 段積み（layerDy）を受けているか: ゴーストは親 outputs と同じ帯に居なければならない
      sameBand: (() => {
        const gb = w.querySelector('.de-ghost-node').getBoundingClientRect();
        const pb = w.querySelector('[data-kind="node"][data-id="outputs"]').getBoundingClientRect();
        return gb.bottom > pb.top && gb.top < pb.bottom;
      })(),
      json: window.diagramEditor.projectJSON(),
    };
  });
  await g12.locator('.de-iconbar button:has-text("Fit")').first().click();
  await g12.waitForTimeout(300);
  await g12.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g12a_proposals_tab.png') });
  await g12.locator('.de-jsonpanel').screenshot({ path: join(REPO, ENGINE + '/scratchpad/g12a_op_list.png') });
  ok('g12: the canvas preview rings the existing nodes an op touches and draws `add-node` / `add-edge` as dashed semi-transparent ghosts in the same stacked band as their parent — while the ghost never enters the model (preview is derived, not state)',
    preview.rings === 2 && preview.ringIds.sort().join(',') === 'outputs,viewer'
    && preview.ghostNodes.length === 1 && preview.ghostNodes[0] === 'E-reports'
    && preview.ghostEdges === 2 && /\d/.test(preview.dashed) && Number(preview.opacity) < 1
    && preview.sameBand && preview.inModel === false && preview.json === baseline,
    JSON.stringify({ ...preview, json: undefined }));

  // (d) 判定を付ける（✓ / ✗ ＋理由 ＋質問の回答）。プロジェクトはバイト単位で不変のまま
  await g12.locator('.de-oprow[data-op="0"] [data-role="op-accept"]').click();
  await g12.waitForTimeout(200);
  await g12.locator('.de-oprow[data-op="1"] [data-role="op-accept"]').click();
  await g12.waitForTimeout(200);
  await g12.locator('.de-oprow[data-op="4"] [data-role="op-reason"]').fill('推測で書かない（§9.3）');
  await g12.locator('.de-oprow[data-op="4"] [data-role="op-reject"]').click();
  await g12.waitForTimeout(200);
  await g12.locator('.de-qrow[data-question="Q1"] [data-role="q-answer"]').fill('Development');
  await g12.waitForTimeout(250);
  const verdicts = await g12.evaluate(() => ({
    rows: [...document.querySelectorAll('[data-role="op-list"] .de-oprow')].map(r => r.dataset.verdict || null),
    on: [...document.querySelectorAll('[data-role="op-list"] .de-opbtn.on')].map(b => b.dataset.role),
    count: document.querySelector('.de-proprow[data-proposal="P-0001"] .de-propcount')?.textContent,
    stored: JSON.parse(localStorage.getItem('de-proposal-verdicts') || '{}'),
    json: window.diagramEditor.projectJSON(),
    mutated: window.diagramEditor.proposalMutatedProject || null,
  }));
  ok('g12: ✓ / ✗ record a per-op verdict (with the reject reason and the question answer), the list count updates, the verdicts land in localStorage — and projectToJSON is still byte-identical to before the proposal was ever loaded (§11.5 hard gate)',
    JSON.stringify(verdicts.rows) === JSON.stringify(['accept', 'accept', null, null, 'reject'])
    && verdicts.on.length === 3 && verdicts.count === '5 op・判定 3/5'
    && verdicts.stored['sample.proposals.json::P-0001']?.results['4']?.reason === '推測で書かない（§9.3）'
    && verdicts.stored['sample.proposals.json::P-0001']?.answers?.Q1 === 'Development'
    && verdicts.json === baseline && verdicts.mutated === null,
    JSON.stringify({ ...verdicts, stored: undefined, json: undefined }));

  // (e) 判定を送る — §11.2 の形（判定済み op だけ・理由・回答）。ブラウザは overlay を書かない。
  // §108 送り先（window.lifeReply）があればそれへ送り、無ければクリップボードへコピー（ダウンロードはしない）
  const decisions = await g12.evaluate(async () => {
    const sent = [];
    window.lifeReply = { send: async (text, meta) => { sent.push({ text, meta }); } };
    document.querySelector('[data-role="export-decisions"]').click();
    for (let i = 0; i < 50 && !sent.length; i++) await new Promise(r => setTimeout(r, 20));
    delete window.lifeReply;
    let copied = null, dl = false;
    const origWrite = navigator.clipboard?.writeText;
    try { navigator.clipboard.writeText = async (t) => { copied = t; }; } catch { /* noop */ }
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.download) dl = true; };
    document.querySelector('[data-role="export-decisions"]').click();
    for (let i = 0; i < 50 && copied == null; i++) await new Promise(r => setTimeout(r, 20));
    HTMLAnchorElement.prototype.click = origClick;
    try { if (origWrite) navigator.clipboard.writeText = origWrite; } catch { /* noop */ }
    return { name: sent[0]?.meta?.filename, kind: sent[0]?.meta?.kind, text: sent[0]?.text ?? null, copiedSame: !!copied && copied.replace(/"at": "[^"]*"/g, '') === (sent[0]?.text ?? '#').replace(/"at": "[^"]*"/g, ''),   // at は押した時刻なので外して比べる
      copiedNull: copied == null, dl,
      json: window.diagramEditor.projectJSON() };
  });
  const dec = JSON.parse(decisions.text || '{}');
  const d1 = dec.decisions?.[0];
  ok('g12/§108: 判定を送る — window.lifeReply があれば kind:decisions で送り、無ければ同じ文をコピー（ダウンロードしない）。中身は §11.2 の形（判定済み op だけ・✗ の理由・回答）',
    decisions.name === 'sample.decisions.json' && decisions.kind === 'decisions' && decisions.copiedSame && !decisions.dl && dec.decisions?.length === 1 && d1.proposal === 'P-0001' && d1.by === 'human'
    && JSON.stringify(d1.results) === JSON.stringify([{ op: 0, verdict: 'accept' }, { op: 1, verdict: 'accept' }, { op: 4, verdict: 'reject', reason: '推測で書かない（§9.3）' }])
    && JSON.stringify(d1.answers) === JSON.stringify([{ id: 'Q1', text: 'Development' }])
    && decisions.json === baseline,
    JSON.stringify({ name: decisions.name, kind: decisions.kind, copiedSame: decisions.copiedSame, copiedNull: decisions.copiedNull, dl: decisions.dl, d1 }));

  // (f) プレビューは「別の提案を選ぶ」「選択を解く」で必ず消える（派生物なので後始末が要る）
  await g12.locator('.de-proprow[data-proposal="P-0002"]').click();
  await g12.waitForTimeout(350);
  const swapped = await g12.evaluate(() => ({
    ghosts: window.diagramEditor.renderer.world.querySelectorAll('.de-ghost-node').length,
    rings: window.diagramEditor.renderer.world.querySelectorAll('.de-preview-hit').length,
    proposal: document.querySelector('.de-inspector').dataset.proposal,
  }));
  await g12.locator('.de-proprow[data-proposal="P-0002"]').click();   // もう一度押す＝選択解除
  await g12.waitForTimeout(350);
  const cleared = await g12.evaluate(() => ({
    layer: !!window.diagramEditor.renderer.world.querySelector('#de-preview'),
    rings: window.diagramEditor.renderer.world.querySelectorAll('.de-preview-hit').length,
    proposal: document.querySelector('.de-inspector').dataset.proposal || null,
    summary: document.querySelector('.de-inspsummary')?.textContent || '',
  }));
  await g12.locator('.de-proprow[data-proposal="P-0001"]').click();
  await g12.waitForTimeout(300);
  await g12.locator('[data-role="left-tabs"] .de-tab[data-tab="diagram"]').click();
  await g12.waitForTimeout(350);
  const leftTab = await g12.evaluate(() => ({
    layer: !!window.diagramEditor.renderer.world.querySelector('#de-preview'),
    rings: window.diagramEditor.renderer.world.querySelectorAll('.de-preview-hit').length,
    json: window.diagramEditor.projectJSON(),
  }));
  ok('g12: switching to another proposal swaps the preview (P-0002 only rings the edge it removes, no ghosts), clicking the same row again clears it and restores the plain inspector, and leaving the PROPOSALS tab clears it too',
    swapped.ghosts === 0 && swapped.rings >= 1 && swapped.proposal === 'P-0002'
    && cleared.layer === false && cleared.rings === 0 && cleared.proposal === null && cleared.summary.includes('ビュー')
    && leftTab.layer === false && leftTab.rings === 0 && leftTab.json === baseline,
    JSON.stringify({ swapped, cleared: { ...cleared, summary: undefined }, leftTab: { ...leftTab, json: undefined } }));

  // (g) 判定はリロードをまたいで残る（localStorage・提案ファイル名 :: 提案 id）
  await g12.reload();
  await g12.waitForTimeout(1500);
  const restored = await g12.evaluate(async () => {
    const ed = window.diagramEditor;
    const raw = await (await fetch('../verification/fixtures/sample.proposals.json')).text();
    ed.loadProposals('sample.proposals.json', raw);
    ed.selectProposal('P-0001');
    const rows = [...document.querySelectorAll('[data-role="op-list"] .de-oprow')].map(r => r.dataset.verdict || null);
    return {
      rows,
      reason: document.querySelector('.de-oprow[data-op="4"] [data-role="op-reason"]')?.value,
      answer: document.querySelector('.de-qrow[data-question="Q1"] [data-role="q-answer"]')?.value,
      count: document.querySelector('.de-proprow[data-proposal="P-0001"] .de-propcount')?.textContent,
      mutated: ed.proposalMutatedProject || null,
    };
  });
  await g12.close();
  ok('g12: verdicts survive a full reload — they are keyed by proposal file name + proposal id in localStorage, so re-opening the same file restores the ✓ / ✗, the reject reason and the answers',
    JSON.stringify(restored.rows) === JSON.stringify(['accept', 'accept', null, null, 'reject'])
    && restored.reason === '推測で書かない（§9.3）' && restored.answer === 'Development'
    && restored.count === '5 op・判定 3/5' && restored.mutated === null
    && errors.length === beforeErrG12,
    JSON.stringify(restored));
}

// ── 28. (G13) 使い方モーダル ──
// 報告:「他のプロジェクトで使う手順がアプリの中に無い」。文字サイズ・ペインの検査は抽出済みの実データ（派生ノードの木）で行うのでリポジトリ側の検査へ。
{
  const beforeErrG13 = errors.length;
  // (g) Help ▸ 使い方: 他プロジェクトへの持ち出し手順・AI との往復が書いてあり、390px でも読めてスクロールする
  const g13m = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  g13m.on('pageerror', e => errors.push('g13-mobile: ' + e.message.slice(0, 160)));
  await g13m.goto(`${BASE + APP}?src=${SAMPLE_JSON}`);
  await g13m.waitForTimeout(1800);
  const noHScroll = await g13m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth
    && document.body.scrollWidth <= window.innerWidth);
  await g13m.evaluate(() => window.diagramEditor.showManual());
  await g13m.waitForTimeout(400);
  const manual = await g13m.evaluate(() => {
    const body = document.querySelector('.de-modal-overlay[data-role="manual"] .de-modal-body');
    const box = document.querySelector('.de-modal-overlay[data-role="manual"] .de-modal');
    const t = body.textContent;
    return {
      phrases: ['bin/extract.mjs', 'bin/rules', 'PROPOSALS', 'apply.mjs', 'graph.nodes', '文字サイズ'].filter(p => t.includes(p)),
      scrolls: body.scrollHeight > body.clientHeight + 20,
      fits: Math.round(box.getBoundingClientRect().width) <= 390,
      pre: !!body.querySelector('pre'),
      helpItem: [...document.querySelectorAll('.de-menu[data-menu="Help"] .de-menu-item')].map(m => m.textContent)[0] || null,
    };
  });
  await g13m.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g13_manual_mobile.png') });
  await g13m.evaluate(() => document.querySelector('.de-modal-overlay')?.remove());
  await g13m.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g13_mobile_390.png') });
  await g13m.close();
  ok('g13: Help ▸ 使い方 documents the graph model, the 3-step port to another repo (extract.mjs + bin/rules), a hand-written graph.json and the AI round-trip (PROPOSALS → apply.mjs) — and the modal fits and scrolls at 390px with no horizontal page scroll',
    manual.phrases.length === 6 && manual.scrolls && manual.fits && manual.pre && noHScroll
    && (manual.helpItem || '').includes('使い方') && errors.length === beforeErrG13,
    JSON.stringify({ ...manual, noHScroll }));
}

// ── 29. (G14-A) §12 ノードの実体を開く（open）: 開き先の優先順 / 表示の場合分け / セキュリティ不変条件 ──
// ここで守るのは §12.4 の 4 つ（破ると「図を見る」だけのツールが任意コード実行の踏み台になる）:
//  ① fetch は同一オリジンのみ ② iframe は sandbox="allow-scripts" のみ（allow-same-origin を併記しない）
//  ③ 取得内容は textContent にしか入れない ④ 開く操作でプロジェクトが 1 バイトも変わらない。
// あわせて「開けない」ときに黙らないこと（preview 退避／未公開の理由と対処）を実データで確認する。
{
  // ?root=（§12.1 の sourceRoot 上書き）だけで開ける形にした fixture。sourceRoot は JSON に書かない＝
  // URL パラメータの配線そのものを検証する。path はリポジトリ直下からの実在パス。
  const FIX = {
    project: { id: 'DGP-g14a', title: 'open fixture', entry: 'v1' },
    graph: {
      nodes: [
        { id: 'n-both', name: 'href と path の両方', props: { href: 'https://example.com/x.html', path: ENGINE_REL + '/README.md' } },
        { id: 'n-text', name: 'README.md', props: { path: ENGINE_REL + '/README.md' } },
        // §35: n-text は .md になったので、「非 .md のテキストは常に折り返して<pre>に収まる」
        // という §13 由来の不変条件は、.md ではない実ファイルで別途見る（build.mjs は長い行を含む）。
        { id: 'n-text-plain', name: 'build.mjs', props: { path: ENGINE_REL + '/build.mjs' } },
        { id: 'n-html', name: 'open_target.html', props: { path: ENGINE_REL + '/verification/fixtures/open_target.html' } },
        { id: 'n-gone', name: '未公開（preview あり）', props: { path: ENGINE_REL + '/__g14a_missing__.md', preview: 'G14A-PREVIEW-FALLBACK', previewTruncated: true } },
        { id: 'n-gone2', name: '未公開（preview なし）', props: { path: ENGINE_REL + '/__g14a_missing__.txt' } },
        { id: 'n-prev', name: '抜粋のみ', props: { preview: 'G14A-EXCERPT-ONLY', previewTruncated: true } },
        { id: 'n-none', name: '開き先なし' },
        // G16: フォルダ（path はあるが実体はディレクトリ）と、その子。配信はファイルしか置かないので
        // sourceRoot+path で URL を組むと必ず 404 になる ＝「開く」を出してはいけない相手。
        { id: 'n-dir', name: 'src', icon: 'folder', props: { path: ENGINE_REL + '/src', ext: '' } },
        { id: 'n-dir/a.js', name: 'a.js', parent: 'n-dir', props: { path: ENGINE_REL + '/README.md', ext: '.js' } },
        { id: 'n-dir/b.js', name: 'b.js', parent: 'n-dir', props: { path: ENGINE_REL + '/README.md', ext: '.js' } },
        // 空のフォルダ（子なし）＝「中を見る」も出さない
        { id: 'n-emptydir', name: 'empty', icon: 'folder', props: { path: ENGINE_REL + '/__g16_empty__', ext: '' } },
      ],
    },
    diagrams: [{ meta: { id: 'v1', title: 'fixture' }, nodes: [], select: {}, layout: { algorithm: 'grid' } }],
  };
  const g14 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g14.on('pageerror', e => errors.push('g14a: ' + e.message.slice(0, 160)));
  const beforeErrG14 = errors.length;
  await g14.goto(`${BASE + APP}?root=${UP}`);   // src なし＝example で起動し、fixture を流し込む
  await g14.waitForTimeout(1200);
  await g14.evaluate(f => window.diagramEditor.loadProject(f), FIX);
  await g14.waitForTimeout(400);

  // インスペクタ「開く」ボタンの状態（= openTargetOf の解決結果の UI 表現）
  const btnFor = id => g14.evaluate(nid => {
    window.diagramEditor.select({ kind: 'node', id: nid });
    const b = document.querySelector('.de-open-btn[data-role="open"]');   // 同じ行に「中を見る」も並ぶので role で選ぶ
    return b ? { url: b.dataset.openUrl || '', kind: b.dataset.openKind || '', disabled: !!b.disabled, title: b.title } : null;
  }, id);
  // §68 テキスト・抜粋は右ペインのコード表示に、それ以外はモーダルに出る。どちらでも同じ形で読む
  const openVia = async (id, how = 'click') => {
    await g14.evaluate(nid => { const ed = window.diagramEditor; ed.codeView = false; ed.select({ kind: 'node', id: nid }); }, id);
    if (how === 'key') await g14.keyboard.press('o');
    else await g14.locator('.de-open-btn[data-role="open"]').click();
    await g14.waitForTimeout(500);
    return g14.evaluate(() => {
      const ov = document.querySelector('.de-modal-overlay[data-role="open"]') || document.querySelector('.de-inspector[data-code-view]');
      if (!ov) return null;
      const body = ov.querySelector('.de-open-body');
      const frame = body.querySelector('iframe');
      const link = ov.querySelector('a[target="_blank"]');
      return {
        where: ov.classList.contains('de-inspector') ? 'pane' : 'modal',
        state: body.dataset.state || '', kind: body.dataset.kind, origin: body.dataset.origin,
        head: ov.querySelector('.de-modal-head') ? ov.querySelector('.de-modal-head').textContent
          : ov.querySelector('.de-code-head b').textContent + ov.querySelector('.de-open-head-path').textContent,
        text: body.textContent,
        pre: body.querySelector('pre')?.textContent || '',
        sandbox: frame ? frame.getAttribute('sandbox') : null,
        frameSrc: frame ? frame.getAttribute('src') : null,
        hasFrame: !!frame,
        rel: link ? link.getAttribute('rel') : null,
        guard: window.diagramEditor.lastOpenGuard,
        // §35: .md プレビュー用（それ以外のノードでは全部 null/空のまま）
        mdView: body.dataset.mdView || null,
        mdPreviewVisible: (() => { const p = body.querySelector('.de-md-preview'); return p ? p.style.display !== 'none' : null; })(),
        mdSourceVisible: (() => { const p = body.querySelector('.de-md-source'); return p ? p.style.display !== 'none' : null; })(),
        mdSourceText: body.querySelector('.de-md-source')?.textContent ?? null,
        mdH1: body.querySelector('.de-md-preview h1')?.textContent || null,
        mdHtmlHasP: !!body.querySelector('.de-md-preview p'),
        mdTableCellCount: body.querySelectorAll('.de-md-preview table td, .de-md-preview table th').length,
        mdCodeText: body.querySelector('.de-md-preview pre code')?.textContent || null,
        mdImgSrc: body.querySelector('.de-md-preview img')?.getAttribute('src') || null,
        mdLinkHrefs: [...body.querySelectorAll('.de-md-preview a')].map(a => a.getAttribute('href')),
        mdTaskboxCount: body.querySelectorAll('.de-md-preview input[type=checkbox]').length,
        mdScriptTags: body.querySelectorAll('.de-md-preview script, .de-md-preview iframe').length,
      };
    });
  };
  // ソース表示に切り替える（既定はプレビュー）。トグルは modal body 内の「ソース」ボタン。
  const switchToSource = () => g14.evaluate(() => {
    const btns = [...document.querySelectorAll('.de-modal-overlay[data-role="open"] .de-md-toggle .de-btn')];
    btns.find(b => b.textContent === 'ソース')?.click();
  });
  const closeModal = () => g14.evaluate(() => {
    document.querySelector('.de-modal-overlay')?.remove();
    const ed = window.diagramEditor; if (ed.codeView) { ed.codeView = false; ed.renderInspector(); }   // §68
  });

  const jsonBefore = await g14.evaluate(() => window.diagramEditor.projectJSON());

  // (a) §12.1 優先順: href > sourceRoot(?root=)+path > preview > なし
  const [bBoth, bText, bPrev, bNone] = [await btnFor('n-both'), await btnFor('n-text'), await btnFor('n-prev'), await btnFor('n-none')];
  ok('g14a: §12.1 open target priority — props.href wins over sourceRoot+path, ?root= supplies sourceRoot for path-only nodes, a preview-only node resolves to kind:preview, and a node with none of the three gets a disabled 開く button',
    bBoth?.url === 'https://example.com/x.html' && bBoth.kind === 'html' && !bBoth.disabled
    && bText?.url === `${BASE}${ENGINE}/README.md` && bText.kind === 'text' && !bText.disabled
    && bPrev?.kind === 'preview' && bPrev.url === '' && !bPrev.disabled && bPrev.title.includes('抜粋のみ')
    && bNone?.disabled === true && bNone.kind === ''
    && bBoth.title.includes('別オリジン') && bText.title.includes('同一オリジン'),
    JSON.stringify({ bBoth, bText, bPrev, bNone }));

  // (b) 同一オリジンのテキスト: 実ファイルを fetch して <pre> に textContent で載せる（O キーでも開く）。
  // n-text は README.md（.md）なので §35 のプレビュー（既定）+ ソース切替も同じ流れで確認する。
  const mText = await openVia('n-text', 'key');
  await g14.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g14a_text.png') });
  ok('g14a: §35 a .md file opens with a GitHub-style preview by default (real heading rendered as <h1>, no raw "# " left as text) and the toggle defaults to プレビュー',
    !!mText && mText.state === 'text' && !mText.hasFrame && mText.mdView === 'preview'
    && mText.mdPreviewVisible === true && mText.mdSourceVisible === false
    && mText.mdH1 === 'Diagram Engine' && mText.mdCodeText != null
    && mText.head.includes(ENGINE_REL + '/README.md'),
    JSON.stringify({ state: mText?.state, mdView: mText?.mdView, mdH1: mText?.mdH1, head: mText?.head }));

  const mTextSrc = await (async () => {
    await switchToSource();
    await g14.waitForTimeout(150);
    const v = await g14.evaluate(() => {
      const body = document.querySelector('.de-modal-overlay[data-role="open"] .de-open-body');
      return {
        mdView: body.dataset.mdView,
        previewVisible: body.querySelector('.de-md-preview').style.display !== 'none',
        sourceVisible: body.querySelector('.de-md-source').style.display !== 'none',
        sourceText: body.querySelector('.de-md-source').textContent,
      };
    });
    await g14.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g14a_text_source.png') });
    return v;
  })();
  ok('g14a: §35 switching to ソース shows the real, unmodified file content (the same fetch — textContent only, no rendering) and hides the preview',
    mTextSrc.mdView === 'source' && mTextSrc.previewVisible === false && mTextSrc.sourceVisible === true
    && mTextSrc.sourceText.includes('# Diagram Engine') && mTextSrc.sourceText.includes('宣言的ダイアグラム・エンジン'),
    JSON.stringify(mTextSrc));
  await closeModal();

  // (c) §12.4 iframe は sandbox="allow-scripts" のみ（allow-same-origin を併記しない＝不透明オリジン）
  const mHtml = await openVia('n-html');
  await g14.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g14a_html_iframe.png') });
  const framed = await g14.evaluate(() => {
    const f = document.querySelector('.de-open-body iframe');
    return f && f.contentDocument === null;   // 不透明オリジン: 親から中を触れない
  });
  await closeModal();
  ok('g14a: §12.4 an .html node renders in an iframe whose sandbox is exactly "allow-scripts" — never allow-same-origin — and the parent cannot reach into its document',
    !!mHtml && mHtml.state === 'html' && mHtml.sandbox === 'allow-scripts'
    && !/allow-same-origin/.test(mHtml.sandbox) && mHtml.frameSrc === `${BASE}${ENGINE}/verification/fixtures/open_target.html`
    && framed === true,
    JSON.stringify({ sandbox: mHtml?.sandbox, src: mHtml?.frameSrc, opaque: framed }));

  // (d) §12.4 別オリジン: 取得も iframe もしない。リンク（rel=noopener）だけ
  const mCross = await openVia('n-both');
  await g14.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g14a_cross_origin.png') });
  const xoRequests = await g14.evaluate(() => performance.getEntriesByType('resource').filter(e => e.name.includes('example.com')).map(e => e.name));
  await closeModal();
  ok('g14a: §12.4 a cross-origin href is neither fetched nor iframed — the modal shows only the URL and a 新しいタブで開く link with rel="noopener noreferrer"',
    !!mCross && mCross.state === 'cross-origin' && !mCross.hasFrame && xoRequests.length === 0
    && (mCross.rel || '').includes('noopener') && (mCross.rel || '').includes('noreferrer')
    && mCross.text.includes('別オリジン') && mCross.pre.includes('https://example.com/x.html'),
    JSON.stringify({ state: mCross?.state, rel: mCross?.rel, xoRequests }));

  // (e) 404: preview があれば抜粋へ退避、無ければ「どこなら開けるか」を書く（黙って空にしない）
  const mGone = await openVia('n-gone');
  await closeModal();
  const mGone2 = await openVia('n-gone2');
  await g14.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g14a_not_published.png') });
  await closeModal();
  ok('g14a: a 404 falls back to props.preview with a note saying the fetch failed; with no preview it explains the file is not published here and how to see it (local http + ?root=, or re-extract with --preview)',
    !!mGone && mGone.state === 'preview-fallback' && mGone.pre.includes('G14A-PREVIEW-FALLBACK')
    && mGone.text.includes('HTTP 404') && mGone.text.includes('抜粋')
    && !!mGone2 && mGone2.state === 'unavailable' && mGone2.text.includes('配信されていません')
    && mGone2.text.includes('?src=') && mGone2.text.includes('root=../') && mGone2.text.includes('--preview'),
    JSON.stringify({ gone: mGone?.state, gone2: mGone2?.state }));

  // (f) 抜粋のみのノード（url なし）
  const mPrev = await openVia('n-prev');
  await closeModal();
  ok('g14a: a preview-only node shows the excerpt in a <pre> with a 先頭 N バイトの抜粋 note and no fetch/iframe',
    !!mPrev && mPrev.state === 'preview' && mPrev.pre.includes('G14A-EXCERPT-ONLY')
    && mPrev.text.includes('先頭') && mPrev.text.includes('抜粋') && !mPrev.hasFrame,
    JSON.stringify({ state: mPrev?.state }));

  // (g) §12.4 開く操作はプロジェクトを変更しない（保存 JSON がバイト同一）＋ 自己検査も通っている
  const jsonAfter = await g14.evaluate(() => window.diagramEditor.projectJSON());
  ok('g14a: §12.4 opening nodes never mutates the project — projectToJSON is byte-identical before/after every open, and the editor’s own guard agrees',
    jsonBefore === jsonAfter && jsonBefore.length > 100 && mPrev?.guard?.ok === true,
    `${jsonBefore.length} vs ${jsonAfter.length}`);


  // (h) project.sourceRoot は「著作データ」＝保存→再読込で残る（?root= の上書きは JSON に書かない）
  const rt = await g14.evaluate(() => {
    const ed = window.diagramEditor;
    const raw = JSON.parse(ed.projectJSON());
    raw.project.sourceRoot = '../../../';   // 著作データとしての往復だけを見る（値は何でもよい）
    const first = JSON.stringify(raw, null, 2);
    ed.loadProject(first);
    const second = ed.projectJSON();
    return { stable: first === second, sourceRoot: JSON.parse(second).project.sourceRoot, noOverrideLeak: !('root' in JSON.parse(second).project) };
  });
  await g14.waitForTimeout(200);
  ok('g14a: project.sourceRoot is authored data — it survives a save→load round trip byte-stably, and the ?root= override never leaks into the saved JSON',
    rt.stable && rt.sourceRoot === '../../../' && rt.noOverrideLeak, JSON.stringify(rt));


  // (j) 390px: モーダルが収まり横スクロールを出さない／Esc・背景クリックで閉じる
  const g14m = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  g14m.on('pageerror', e => errors.push('g14a-mobile: ' + e.message.slice(0, 160)));
  await g14m.goto(`${BASE + APP}?root=${UP}`);
  await g14m.waitForTimeout(1500);
  await g14m.evaluate(f => window.diagramEditor.loadProject(f), FIX);
  await g14m.waitForTimeout(300);
  // §35: n-text（README.md）は .md になったのでプレビューが既定で出る。「非 md テキストの <pre> は
  // 常に折り返して自身の幅に収まる」という不変条件は n-text-plain（.md ではない実ファイル）で見る
  // ——.de-md 内のコードブロックは GitHub と同じく横スクロールを許す（要件3・折り返さないのが正しい）。
  await g14m.evaluate(() => { window.diagramEditor.select({ kind: 'node', id: 'n-text-plain' }); window.diagramEditor.openSelectedNode(); });
  await g14m.waitForTimeout(700);
  // §68 テキストは右ペインのコード表示に出る（携帯では右ペインがオーバーレイ）
  const mob = await g14m.evaluate(() => {
    const ov = document.querySelector('.de-inspector[data-code-view]');
    const pre = ov?.querySelector('pre');
    return {
      open: !!ov,
      fits: ov ? Math.round(ov.getBoundingClientRect().right) <= 390 : false,
      noHScroll: document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth,
      preNoHScroll: pre ? pre.scrollWidth <= pre.clientWidth + 1 : false,
      close: !!ov?.querySelector('[data-role="code-close"]'),
    };
  });
  await g14m.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g14a_mobile_390.png') });
  await g14m.evaluate(() => { const ed = window.diagramEditor; ed.codeView = false; ed.select({ kind: 'node', id: 'n-text' }); ed.openSelectedNode(); });
  await g14m.waitForTimeout(500);
  const modalBeforeEsc = await g14m.evaluate(() => !!document.querySelector('.de-modal-overlay'));
  await g14m.keyboard.press('Escape');
  await g14m.waitForTimeout(250);
  const closedByEsc = await g14m.evaluate(() => !document.querySelector('.de-modal-overlay'));
  await g14m.evaluate(() => { const ed = window.diagramEditor; ed.codeView = false; ed.select({ kind: 'node', id: 'n-text' }); ed.openSelectedNode(); });
  await g14m.waitForTimeout(500);
  await g14m.evaluate(() => document.querySelector('.de-modal-overlay')?.click());  // 背景クリック
  await g14m.waitForTimeout(250);
  const closedByBackdrop = await g14m.evaluate(() => !document.querySelector('.de-modal-overlay'));
  ok('g14a: at 390px the code pane fits (no horizontal page scroll, wrapped <pre>, a ✕ back to the summary), and the open modal closes with Escape or a backdrop click',
    mob.open && mob.fits && mob.noHScroll && mob.preNoHScroll && mob.close && modalBeforeEsc
    && closedByEsc && closedByBackdrop && errors.length === beforeErrG14,
    JSON.stringify({ ...mob, closedByEsc, closedByBackdrop }));

  // §35: .md（プレビュー既定）も 390px でページレベルの横スクロールは出さない。コードブロックが
  // 横スクロールするのは意図どおり（GitHub と同じ・要件3）なので、ここでは見ない。
  // 「プレビュー/ソース」トグルもモーダル幅に収まって押せること（要件6のモバイル確認）。
  await g14m.evaluate(() => { window.diagramEditor.select({ kind: 'node', id: 'n-text' }); window.diagramEditor.openSelectedNode(); });
  await g14m.waitForTimeout(700);
  const mdMob = await g14m.evaluate(() => {
    const ov = document.querySelector('.de-modal-overlay[data-role="open"]');
    const box = ov?.querySelector('.de-modal');
    const toggle = ov?.querySelector('.de-md-toggle');
    return {
      open: !!ov,
      fits: box ? Math.round(box.getBoundingClientRect().width) <= 390 : false,
      noHScroll: document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth,
      toggleFits: toggle ? toggle.getBoundingClientRect().right <= box.getBoundingClientRect().right + 1 : false,
      hasH1: !!ov?.querySelector('.de-md-preview h1'),
    };
  });
  await g14m.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g14a_mobile_390_md.png') });
  await g14m.evaluate(() => document.querySelector('.de-modal-overlay')?.remove());
  await g14m.close();
  ok('g14a: §35 the .md preview also fits at 390px — no page-level horizontal scroll, the プレビュー/ソース toggle stays inside the modal, and the heading renders',
    mdMob.open && mdMob.fits && mdMob.noHScroll && mdMob.toggleFits && mdMob.hasH1,
    JSON.stringify(mdMob));

  // (j2) G16 フォルダは「開く」対象ではなく「掘る」対象
  // 報告: System Overview で tools/tazuna/engine を選び「開く」を押すと必ず HTTP 404 になり、
  //       しかもエラーは「配信されていません」と**配信のせい**にしていた。右ペインは同じ画面で
  //       「種別: フォルダ」と出せていたので、ツールは知っていたのに open だけが見ていなかった。
  const dirBtns = await g14.evaluate(() => {
    const out = {};
    for (const id of ['n-dir', 'n-emptydir', 'n-dir/a.js']) {
      window.diagramEditor.select({ kind: 'node', id });
      const open = document.querySelector('.de-open-btn[data-role="open"]');
      const drill = document.querySelector('.de-open-btn[data-role="drill"]');
      out[id] = {
        openDisabled: !!open?.disabled, openTitle: open?.title || '',
        drill: drill ? { text: drill.textContent, count: drill.dataset.drillCount } : null,
      };
    }
    return out;
  });
  ok('g16: §12.1 a folder offers 中を見る (with its child count) instead of 開く — 開く is disabled and says so is a folder, an empty folder offers neither, and a real file is untouched',
    dirBtns['n-dir'].openDisabled === true
    && dirBtns['n-dir'].openTitle.includes('フォルダ') && dirBtns['n-dir'].openTitle.includes('中を見る')
    && dirBtns['n-dir'].drill?.count === '2' && dirBtns['n-dir'].drill.text.includes('中を見る（2）')
    && dirBtns['n-emptydir'].openDisabled === true && dirBtns['n-emptydir'].drill === null
    && dirBtns['n-emptydir'].openTitle.includes('この下には何もありません')
    && dirBtns['n-dir/a.js'].openDisabled === false && dirBtns['n-dir/a.js'].drill === null,
    JSON.stringify(dirBtns));

  // openTargetOf 側（純関数）でも同じ判定であること＝UI だけの見せかけではない
  const dirTarget = await g14.evaluate(() => {
    const all = window.diagramEditor.project.diagrams.flatMap(d => d.nodes);
    const linksOf = id => all.filter(n => (n.entityId || n.id) === id).map(n => n.link);
    return { dirHasLink: linksOf('n-dir'), fileHasLink: linksOf('n-dir/a.js') };
  });
  ok('g16: §7.4 the ↗ drill link is derived for any node whose entity has children — in every view, not only nested layouts (that gap is why a hand-placed summary view was a dead end)',
    dirTarget.dirHasLink.every(l => l === 'view~n-dir') && dirTarget.dirHasLink.length > 0
    && dirTarget.fileHasLink.every(l => !l), JSON.stringify(dirTarget));

  // 「中を見る」を実際に押すと、そのフォルダを root にした階層図へ降りる
  // ⚠ 基準は**ここで採り直す**。上の (h) が project.sourceRoot を足しているので、
  //    冒頭の jsonBefore と比べると 31 バイトずれる（それは (h) の意図した変更であって漏れではない）。
  const jsonBeforeDrill = await g14.evaluate(() => window.diagramEditor.projectJSON());
  const drilled = await g14.evaluate(async () => {
    window.diagramEditor.select({ kind: 'node', id: 'n-dir' });
    document.querySelector('.de-open-btn[data-role="drill"]').click();
    await new Promise(r => setTimeout(r, 300));
    const ed = window.diagramEditor;
    return { id: ed.currentId, labels: ed.model.nodes.map(n => n.label || n.id) };
  });
  ok('g16: pressing 中を見る descends into a view rooted at that folder, showing its children — the dead end reported on tools/tazuna/engine',
    drilled.id === 'view~n-dir' && drilled.labels.some(l => String(l).includes('a.js')),
    JSON.stringify(drilled));

  // §6/§12.4: 掘っても保存 JSON は 1 バイトも変わらない（仮想ビューも派生リンクも保存に出ない）
  const jsonAfterDrill = await g14.evaluate(() => window.diagramEditor.projectJSON());
  ok('g16: §6 drilling into a folder leaves the saved project byte-identical — the virtual view and the derived ↗ link are both stripped',
    jsonAfterDrill === jsonBeforeDrill, `len ${jsonAfterDrill.length} vs ${jsonBeforeDrill.length}`);
  await g14.evaluate(() => window.diagramEditor.navBack());

  // (k) Help に §12 の要点（優先順・どこで何が開けるか・?root=）が載っている
  const helpOpen = await g14.evaluate(() => {
    window.diagramEditor.showManual();
    const t = document.querySelector('.de-modal-overlay[data-role="manual"] .de-modal-body').textContent;
    document.querySelector('.de-modal-overlay')?.remove();
    return ['props.href', 'props.preview', 'sourceRoot', '?root=', 'サンドボックス', '公開済みのもの'].filter(p => t.includes(p));
  });
  await g14.close();
  ok('g14a: Help ▸ 使い方 explains 実体を開く — the href → sourceRoot+path → preview order, what is openable locally vs on the published viewer, and the ?root= tip',
    helpOpen.length === 6, JSON.stringify(helpOpen));
}

// ── 29b. (§35) Markdown プレビュー — GitHub 風レンダリング・安全性・切り詰め・相対解決を実ファイルで確認 ──
// ここは「記法ごとの変換」ではなく「実際にブラウザで開いて見える」ことだけを見る（記法自体の
// 単体検査は verification/markdown.test.mjs）。メモリ上の文字列ではなく**配信されたファイル**を開くのは、
// 実際の崩れ方（§35.6 のバイト境界切り詰め・相対画像の解決）が配信経路でしか起きないため。
// 見本は verification/fixtures/md/（架空）。200KB 超の日本語 md だけはその場で生成する（大きいのでコミットしない）。
{
  const g35 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g35.on('pageerror', e => errors.push('g35: ' + e.message.slice(0, 160)));
  await g35.goto(`${BASE + APP}?root=${UP}`);
  await g35.waitForTimeout(1200);

  // ② 用: 表示上限（Range bytes=0-204800）の切れ目が**必ず**コードフェンスの中（開きフェンスが奇数個）かつ
  // UTF-8 の 3 バイト文字の途中に来る日本語 md を作る（2026-09-21 の実測で崩れた条件をそのまま再現する）。
  const makeBigJaMarkdown = () => {
    const para = '日本語の段落です。図の検査のために長い本文を並べます。'.repeat(4);
    for (let pad = 0; pad < 12; pad++) {
      const head = '# 大きな日本語の文書\n\n' + 'x'.repeat(pad) + '\n\n';
      let body = '';
      for (let i = 1; Buffer.byteLength(head + body) < 150 * 1024; i++) body += `## 節 ${i}\n\n${para}\n\n\`\`\`js\nconst n${i} = ${i};\n\`\`\`\n\n`;
      let tail = '```text\n';
      while (Buffer.byteLength(head + body + tail) < 320 * 1024) tail += '閉じていないコードフェンスの中の行です。全角文字だけで埋めています。\n';
      tail += '```\n';
      const buf = Buffer.from(head + body + tail);
      const cont = i => (buf[i] & 0xC0) === 0x80;
      const fences = (buf.subarray(0, 204800).toString('utf8').match(/^```/gm) || []).length;
      if (cont(204800) && cont(204801) && fences % 2 === 1) return buf;
    }
    throw new Error('g35: could not place the 200KB cut inside a multi-byte character');
  };
  const { mkdirSync: mkdir35, writeFileSync: write35 } = await import('node:fs');
  const BIG35 = ENGINE_REL + '/scratchpad/g35/big_ja.md';   // scratchpad/ は .gitignore 済み
  mkdir35(join(REPO, ENGINE_REL + '/scratchpad/g35'), { recursive: true });
  write35(join(REPO, BIG35), makeBigJaMarkdown());

  const MD35 = ENGINE_REL + '/verification/fixtures/md';
  const FIX35 = {
    project: { id: 'DGP-g35', title: 'md preview fixture', entry: 'v1' },
    graph: {
      nodes: [
        // 表示上限（200KB）より十分小さい md。「切れていないのに切れたと出る」
        // 回帰（§12.5 2026-09-21 追記）が無いことをここで見る。
        { id: 'n-small', name: 'small.md', props: { path: `${MD35}/small.md` } },
        // 200KB 超の日本語 md（200KB で切ると必ずコードフェンス奇数個かつ UTF-8 マルチバイト境界の途中で切れる）。
        // 実際に truncated 判定が効くかをここで見る。
        { id: 'n-big-ja', name: 'big_ja.md', props: { path: BIG35 } },
        // 相対画像・相対リンクを持つ md（要件5の実地確認）。![Figure](../img/figure.svg) を含む。
        { id: 'n-relimg', name: 'page.md', props: { path: `${MD35}/guide/page.md` } },
        // GRAPH_CONTRACT.md: 表・コードブロック・リストを多く含む実ファイル（GitHub 調の見た目確認用）。
        { id: 'n-rich', name: 'GRAPH_CONTRACT.md', props: { path: ENGINE_REL + '/GRAPH_CONTRACT.md' } },
        // .svg を md を介さず直接開く（OPEN_IMAGE_EXTS 経由・§35 の対象外だが「実際に表示できるか」
        // をここで確かめる——ユーザー要望どおり）。
        { id: 'n-svg', name: 'figure.svg', props: { path: `${MD35}/img/figure.svg` } },
      ],
    },
    diagrams: [{ meta: { id: 'v1', title: 'fixture' }, nodes: [], select: {}, layout: { algorithm: 'grid' } }],
  };
  await g35.evaluate(f => window.diagramEditor.loadProject(f), FIX35);
  await g35.waitForTimeout(300);

  const openMd = async (id) => {
    await g35.evaluate(nid => { window.diagramEditor.select({ kind: 'node', id: nid }); window.diagramEditor.openSelectedNode(); }, id);
    await g35.waitForTimeout(900);
    const v = await g35.evaluate(() => {
      const body = document.querySelector('.de-modal-overlay[data-role="open"] .de-open-body');
      const notes = [...(body?.querySelectorAll('.de-open-note') || [])].map(x => x.textContent).join(' | ');
      const preview = body?.querySelector('.de-md-preview');
      return {
        state: body?.dataset.state, mdView: body?.dataset.mdView, notes,
        hasTruncatedMark: !!preview?.querySelector('.de-md-truncated'),
        previewText: preview?.textContent || '',
        hasReplacementChar: (preview?.textContent || '').includes('�'),
        h1: preview?.querySelector('h1')?.textContent || null,
        imgSrcs: [...(preview?.querySelectorAll('img') || [])].map(im => im.getAttribute('src')),
        linkHrefs: [...(preview?.querySelectorAll('a') || [])].map(a => a.getAttribute('href')),
        tableRows: preview?.querySelectorAll('table tr').length || 0,
        codeBlocks: preview?.querySelectorAll('pre code').length || 0,
      };
    });
    await g35.evaluate(() => document.querySelector('.de-modal-overlay')?.remove());
    await g35.waitForTimeout(150);
    return v;
  };

  // ① 小さい md: 「切れた」注記も .de-md-truncated も出ない（§12.5 2026-09-21 追記のバグ1の回帰）。
  // ⚠ 修正前は res.status===206 だけで判定していたため、小さい md（実測は 18KB 強）でも
  //   「先頭 204800 バイトのみ表示」という嘘の注記が出ていた——実際に落ちることを確認済み。
  const small = await openMd('n-small');
  await g35.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g35_small_md.png') });
  ok('g35: ① a small .md (well under the 200KB display cap) shows NO truncation note and no .de-md-truncated mark — the note used to appear unconditionally whenever the server answered with 206, even for tiny files',
    small.state === 'text' && small.notes === '' && !small.hasTruncatedMark && small.h1 === 'Sample Project',
    JSON.stringify(small));

  // ② 200KB 超の日本語 md（配信されたファイル）: truncated が効き、.de-md-truncated が出て、
  //   本文に U+FFFD（バイト境界で壊れた末尾文字）が残っていないこと（§12.5 バグ2の回帰）。
  // ⚠ 修正前は text.length（文字数）と OPEN_TEXT_MAX（バイト数）を直接比較していたため、
  //   日本語中心のファイルでは cut が false のままとなり、壊れた末尾がそのまま表示されていた
  //   （実測した表示末尾: "…MSM（状態遷移図）の時間�"）——実際に落ちることを確認済み。
  const bigJa = await openMd('n-big-ja');
  await g35.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g35_big_ja_md.png') });
  ok('g35: ② a >200KB Japanese .md is correctly detected as truncated (Content-Range, not char-length vs byte-count) — .de-md-truncated appears and no U+FFFD leaks into the rendered text',
    bigJa.state === 'text' && bigJa.hasTruncatedMark === true && bigJa.hasReplacementChar === false
    && /のうち|のみ表示/.test(bigJa.notes),
    JSON.stringify({ notes: bigJa.notes, hasTruncatedMark: bigJa.hasTruncatedMark, hasReplacementChar: bigJa.hasReplacementChar, tail: bigJa.previewText.slice(-80) }));

  // ③ 要件5: 実在する相対画像・相対リンクが実際に解決されて表示されること
  //   （fixtures/md/guide/page.md → ../img/figure.svg）。
  const relimg = await openMd('n-relimg');
  await g35.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g35_relative_image.png') });
  const expectSvgUrl = `${BASE}/${MD35}/img/figure.svg`;
  ok('g35: ③ a relative image path (../img/figure.svg) resolves against the .md\'s own URL and points at the real file',
    relimg.imgSrcs.includes(expectSvgUrl) && relimg.linkHrefs.includes(expectSvgUrl),
    JSON.stringify({ imgSrcs: relimg.imgSrcs, linkHrefs: relimg.linkHrefs, expect: expectSvgUrl }));
  // その画像が実際に描画できているか（0x0 のまま＝壊れているのを見逃さないよう naturalWidth を見る）。
  // openMd は確認のたびモーダルを閉じるので、ここでもう一度開き直して img の読み込みを待つ。
  await g35.evaluate(nid => { window.diagramEditor.select({ kind: 'node', id: nid }); window.diagramEditor.openSelectedNode(); }, 'n-relimg');
  await g35.waitForTimeout(900);
  const imgNatural = await g35.evaluate(async () => {
    const img = document.querySelector('.de-modal-overlay[data-role="open"] .de-md-preview img');
    if (!img) return null;
    if (!img.complete) await new Promise(res => { img.addEventListener('load', res, { once: true }); img.addEventListener('error', res, { once: true }); });
    return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, complete: img.complete };
  });
  await g35.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g35_relative_image_loaded.png') });
  await g35.evaluate(() => document.querySelector('.de-modal-overlay')?.remove());
  ok('g35: ③ the resolved relative image actually decodes and renders (naturalWidth/Height > 0, not a broken image icon)',
    !!imgNatural && imgNatural.naturalWidth > 0 && imgNatural.naturalHeight > 0,
    JSON.stringify(imgNatural));

  // ④ GitHub 調の見た目: 表・コードブロック・見出しを含む実ファイルで、それぞれが実際にレンダリングされる
  const rich = await openMd('n-rich');
  await g35.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g35_graph_contract.png') });
  ok('g35: ④ GRAPH_CONTRACT.md renders real headings, tables and fenced code blocks (not one big <pre>)',
    !!rich.h1 && rich.tableRows > 5 && rich.codeBlocks > 0,
    JSON.stringify({ h1: rich.h1, tableRows: rich.tableRows, codeBlocks: rich.codeBlocks }));

  // ⑤ .svg は md とは無関係に既に OPEN_IMAGE_EXTS 経由で表示される。
  //   ここでは「本当に画像としてデコードされて出る」ことを実データで確かめる（今回は未変更・確認のみ）。
  await g35.evaluate(nid => { window.diagramEditor.select({ kind: 'node', id: nid }); window.diagramEditor.openSelectedNode(); }, 'n-svg');
  await g35.waitForTimeout(700);
  const svgCheck = await g35.evaluate(async () => {
    const body = document.querySelector('.de-modal-overlay[data-role="open"] .de-open-body');
    const img = body?.querySelector('img.de-open-img');
    if (img && !img.complete) await new Promise(res => { img.addEventListener('load', res, { once: true }); img.addEventListener('error', res, { once: true }); });
    return { state: body?.dataset.state, hasImg: !!img, naturalWidth: img?.naturalWidth || 0, naturalHeight: img?.naturalHeight || 0, src: img?.getAttribute('src') || null };
  });
  await g35.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g35_svg_direct.png') });
  await g35.evaluate(() => document.querySelector('.de-modal-overlay')?.remove());
  ok('g35: ⑤ .svg opens as a real decoded <img> (confirms OPEN_IMAGE_EXTS still works — unchanged by this work, verified per user request)',
    svgCheck.state === 'image' && svgCheck.hasImg && svgCheck.naturalWidth > 0 && svgCheck.naturalHeight > 0,
    JSON.stringify(svgCheck));

  // §12.4 ハードゲート: ここまでの一連の md/svg open 操作でもプロジェクトは 1 バイトも変わらない
  const jsonBefore35 = await g35.evaluate(() => window.diagramEditor.projectJSON());
  await g35.evaluate(nid => { window.diagramEditor.select({ kind: 'node', id: nid }); window.diagramEditor.openSelectedNode(); }, 'n-rich');
  await g35.waitForTimeout(600);
  await g35.evaluate(() => document.querySelector('.de-modal-overlay')?.remove());
  const jsonAfter35 = await g35.evaluate(() => window.diagramEditor.projectJSON());
  ok('g35: §12.4 opening .md nodes never mutates the project (byte-identical before/after, same guard as non-md opens)',
    jsonBefore35 === jsonAfter35 && jsonBefore35.length > 50, `${jsonBefore35.length} vs ${jsonAfter35.length}`);

  await g35.close();
}

// ── 30. (G15) ロックモード（既定 ON）/ 文字を大きくしても箱から出ない / §13 公開範囲 ──
// 報告: 「読むつもりで触ったら箱が動いてしまう」「文字を大きくすると箱から字がはみ出す」
//       「private リポジトリの構造図が public な配信先に載っていたのにツールから分からなかった」。
// ここで守るのは
//  ① ロックは**形の編集だけ**を止め、閲覧（パン・選択・▸・↗・レイヤ遷移）は殺さないこと
//  ② ロックの既定が ON で、解除の選択が端末に残ること（＝既定値を変えたら実操作テストが黙って通らなくなる）
//  ③ 文字サイズを上げても**ラベルが箱の外へ出ない**こと（派生ノードは箱が伸び、手置きは字が縮む）
//  ④ §13 の公開範囲が**派生**であって保存形式に漏れないこと・露出検知が実際に赤帯を出すこと。

// (A) node 側: §13 の解決順・露出検知・派生の剥がしは純関数なのでブラウザ抜きで固定する
{
  const proj = { project: { visibility: 'private', publicOrigins: ['https://pub.test'] } };
  const order = {
    explicit: Model.visibilityOf(proj, { props: { visibility: 'public' } }),
    hrefPublic: Model.visibilityOf(proj, { props: { href: 'https://pub.test/a.html' } }),
    hrefOther: Model.visibilityOf(proj, { props: { href: 'https://elsewhere.test/a.html' } }),
    inherited: Model.visibilityOf(proj, { props: { path: 'x.md' } }),
    undeclared: Model.visibilityOf({ project: { title: 'no visibility' } }, { props: {} }),
    badHref: Model.visibilityOf(proj, { props: { href: 'not a url' } }),
  };
  ok('g15: §13.1 visibilityOf resolves in the declared order — explicit props.visibility > href landing on a declared public origin > project.visibility > null (a project that declares nothing judges nothing)',
    order.explicit === 'public' && order.hrefPublic === 'public' && order.hrefOther === 'private'
    && order.inherited === 'private' && order.undeclared === null && order.badHref === 'private',
    JSON.stringify(order));

  const exposure = {
    hit: Model.publicHostExposure(proj, 'https://pub.test'),
    otherOrigin: Model.publicHostExposure(proj, 'https://intranet.test'),
    publicProject: Model.publicHostExposure({ project: { visibility: 'public', publicOrigins: ['https://pub.test'] } }, 'https://pub.test'),
    undeclared: Model.publicHostExposure({ project: {} }, 'https://pub.test'),
    opaqueOrigin: Model.publicHostExposure(proj, 'null'),
  };
  ok('g15: §13.2 publicHostExposure fires only for a private project served from an origin that project itself declares public (public/undeclared projects, other origins and an opaque "null" origin stay silent)',
    exposure.hit === 'https://pub.test' && exposure.otherOrigin === null && exposure.publicProject === null
    && exposure.undeclared === null && exposure.opaqueOrigin === null, JSON.stringify(exposure));


  // 宣言しないプロジェクト（既存 example）は §13 が無かった頃と同じ形のまま
  const rawFoundry = readFileSync(join(REPO, ENGINE_REL + '/examples/foundry_ontology.json'), 'utf8');
  const pF = Model.normalizeProject(JSON.parse(rawFoundry));
  const jF = Model.projectToJSON(pF);
  ok('g15: a project that declares no visibility gets no visibility anywhere — no __visibility on its diagram nodes, no "visibility"/"publicOrigins" key in the saved JSON (§13 is opt-in and byte-neutral for existing diagrams)',
    pF.diagrams.every(d => d.nodes.every(n => n.__visibility === undefined))
    && !jF.includes('"visibility"') && !jF.includes('publicOrigins')
    && jF === Model.projectToJSON(Model.normalizeProject(JSON.parse(jF))));
}


// (C)(D) ブラウザ: ロックが止める「その他の編集」・§13 の赤帯・文字サイズ「特大」でも箱から字が出ない
//（既定 ON のロックそのものを派生ノードの木で確かめる検査はリポジトリ側の検査へ）
{
  // (C) ロックが止める「その他の編集」＋ §13 のバッジ・赤帯（軽い in-page fixture で）
  const LOCKFIX = {
    project: { id: 'DGP-g15lock', title: 'g15 lock fixture', entry: 'v1' },
    diagrams: [{
      meta: { id: 'v1', title: 'lock' },
      nodes: [
        { id: 'a', label: 'Alpha', x: 60, y: 60, w: 160, h: 60, type: 'block', ports: [{ id: 'out', side: 'right' }] },
        { id: 'b', label: 'Beta', x: 360, y: 60, w: 160, h: 60, type: 'block', ports: [{ id: 'in', side: 'left' }] },
      ],
      edges: [{ id: 'e1', from: 'a:out', to: 'b:in', kind: 'orthogonal' }],
    }],
  };
  const g15b = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g15b.on('pageerror', e => errors.push('g15b: ' + e.message.slice(0, 160)));
  await g15b.goto(BASE + APP);
  await g15b.waitForTimeout(1400);
  await g15b.evaluate(f => window.diagramEditor.loadProject(f), LOCKFIX);
  await g15b.waitForTimeout(400);
  const nodePt = (id, fx = 0.5, fy = 0.5) => g15b.evaluate(([i, ax, ay]) => {
    const ed = window.diagramEditor, r = ed.renderer;
    const n = ed.model.nodes.find(x => x.id === i);
    const b = r.svg.getBoundingClientRect(), v = r.view;
    return { x: b.left + v.x + (n.x + n.w * ax) * v.k, y: b.top + v.y + (n.y + n.h * ay) * v.k };
  }, [id, fx, fy]);

  await g15b.evaluate(() => window.diagramEditor.select({ kind: 'node', id: 'a' }));
  await g15b.keyboard.press('Delete');
  await g15b.waitForTimeout(200);
  await g15b.keyboard.press('Backspace');
  await g15b.waitForTimeout(200);
  const pa = await nodePt('a');
  await g15b.mouse.dblclick(pa.x, pa.y);
  await g15b.waitForTimeout(350);
  const noInline = await g15b.evaluate(() => !document.querySelector('.de-inline-edit'));
  // パレットで武装 → キャンバスを押しても追加されず、武装が解けて理由が出る
  await g15b.evaluate(() => window.diagramEditor.setLeftTab('palette'));   // §97 パレットは別の窓
  await g15b.waitForTimeout(250);
  const armed = await g15b.evaluate(() => {
    // §53 以後 Palette はアイコンだけ（名前は title / data-type）
    const b = [...document.querySelectorAll('.de-lowarea button')].find(x => x.dataset.type === 'block' || /block|ブロック/i.test(x.textContent + ' ' + x.title));
    b?.click();
    return window.diagramEditor.armedType;
  });
  const blank2 = await g15b.evaluate(() => {
    const b = window.diagramEditor.renderer.svg.getBoundingClientRect();
    return { x: b.left + b.width * 0.7, y: b.top + b.height * 0.8 };
  });
  await g15b.mouse.click(blank2.x, blank2.y);
  await g15b.waitForTimeout(300);
  const afterArm = await g15b.evaluate(() => ({
    n: window.diagramEditor.model.nodes.length, armed: window.diagramEditor.armedType,
    status: document.querySelector('.de-status')?.textContent || '',
  }));
  // ポートからのドラッグ（結線）も止まる
  const port = await g15b.evaluate(() => {
    const p = document.querySelector('[data-renderer="flat"] [data-kind="port"]');
    const b = p.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  const pb = await nodePt('b');
  await g15b.mouse.move(port.x, port.y);
  await g15b.mouse.down();
  await g15b.mouse.move(pb.x, pb.y, { steps: 6 });
  await g15b.mouse.up();
  await g15b.waitForTimeout(300);
  const blocked = await g15b.evaluate(() => ({
    nodes: window.diagramEditor.model.nodes.length, edges: window.diagramEditor.model.edges.length,
    ghost: !!document.querySelector('.de-ghost'),
  }));
  ok('g15: the lock also stops Delete/Backspace, double-click label editing and port-drag connecting, and an armed palette type disarms itself with a status line instead of silently doing nothing',
    blocked.nodes === 2 && blocked.edges === 1 && !blocked.ghost && noInline
    && armed === 'block' && afterArm.armed === null && /ロック/.test(afterArm.status),
    JSON.stringify({ blocked, noInline, armed, afterArm }));

  // §13 公開範囲は「問うたときに答える」だけ — 箱にバッジは描かず、インスペクタの行と露出警告で持つ
  const VISFIX = {
    project: { id: 'DGP-g15vis', title: 'g15 visibility', entry: 'v1', visibility: 'private', publicOrigins: [BASE] },
    graph: {
      nodes: [
        { id: 'pubnode', name: '公開されている頁', props: { href: `${BASE}/pub/x.html` } },
        { id: 'privnode', name: '非公開のノート', props: { path: 'notes/private/a.md' } },
        { id: 'explicit', name: '明示 public', props: { visibility: 'public' } },
      ],
    },
    diagrams: [{ meta: { id: 'v1', title: 'vis' }, nodes: [], select: { roots: ['pubnode', 'privnode', 'explicit'], depth: 0 }, layout: { algorithm: 'grid' } }],
  };
  await g15b.evaluate(f => window.diagramEditor.loadProject(f), VISFIX);
  await g15b.waitForTimeout(600);
  const vis = await g15b.evaluate(() => {
    const ed = window.diagramEditor;
    const rowFor = id => {
      ed.select({ kind: 'node', id });
      const r = [...document.querySelectorAll('.de-inspsum-row')].find(x => x.querySelector('.de-inspsum-k')?.textContent.includes('公開範囲'));
      return r ? r.querySelector('.de-inspsum-v').textContent : null;
    };
    return {
      // §13.3 箱のバッジは 2026-09-26 に撤去。名残（CSS クラス・絵文字）が 1 つも復活していない
      // ことを見る＝「消したものは消えたまま」の回帰
      visBadges: document.querySelectorAll('[data-renderer="flat"] .de-vis-private, [data-renderer="flat"] .de-vis-public').length,
      anyEmoji: [...document.querySelectorAll('[data-renderer="flat"] text')].some(t => /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(t.textContent)),
      rowPub: rowFor('pubnode'), rowPriv: rowFor('privnode'),
      exposure: document.querySelector('.de-exposure')?.textContent || null,
      saved: ed.projectJSON(),
      derived: ed.model.nodes.map(n => [n.id, n.__visibility]),
    };
  });
  await g15b.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g15_visibility.png') });
  ok('g15: §13.3 公開範囲は箱に描かない（ユーザー指摘「公開/非公開が表示されますが、それはいらないです」）— 錠も地球も絵文字も 0 個で、答えるのは右ペインの「公開範囲」行。__visibility は派生なので保存にも出ない',
    vis.visBadges === 0 && vis.anyEmoji === false
    && (vis.rowPub || '').includes('公開') && (vis.rowPriv || '').includes('非公開')
    && vis.derived.every(([, v]) => !!v) && !vis.saved.includes('__visibility'),
    JSON.stringify({ visBadges: vis.visBadges, anyEmoji: vis.anyEmoji, rowPub: vis.rowPub, rowPriv: vis.rowPriv }));

  // §13.2 露出検知: private × 自分が「公開」と宣言したオリジンから配信されている → 消えない赤帯
  const exposedText = vis.exposure;
  const PUBFIX = JSON.parse(JSON.stringify(VISFIX));
  PUBFIX.project.visibility = 'public';
  await g15b.evaluate(f => window.diagramEditor.loadProject(f), PUBFIX);
  await g15b.waitForTimeout(400);
  const afterPublic = await g15b.evaluate(() => !!document.querySelector('.de-exposure'));
  const OTHERFIX = JSON.parse(JSON.stringify(VISFIX));
  OTHERFIX.project.publicOrigins = ['https://somewhere-else.test'];
  await g15b.evaluate(f => window.diagramEditor.loadProject(f), OTHERFIX);
  await g15b.waitForTimeout(400);
  const afterOther = await g15b.evaluate(() => ({
    exposure: !!document.querySelector('.de-exposure'),
  }));
  // タイトル等に "visibility" という語を入れない（文字列検索で自分の fixture を誤検出する）
  const PLAINFIX = { project: { id: 'DGP-g15plain', title: '宣言なしの図', entry: 'v1' }, diagrams: [{ meta: { id: 'v1', title: 'x' }, nodes: [{ id: 'a', label: 'A', x: 20, y: 20, w: 140, h: 60 }], edges: [] }] };
  await g15b.evaluate(f => window.diagramEditor.loadProject(f), PLAINFIX);
  await g15b.waitForTimeout(400);
  const plain = await g15b.evaluate(() => {
    const saved = JSON.parse(window.diagramEditor.projectJSON());
    return {
      badges: document.querySelectorAll('.de-vis-public, .de-vis-private').length,
      exposure: !!document.querySelector('.de-exposure'),
      row: [...document.querySelectorAll('.de-inspsum-row')].some(x => x.textContent.includes('公開範囲')),
      savedKeys: Object.keys(saved.project),
    };
  });
  const expoConds = {
    bannerShown: !!exposedText,
    bannerNamesOrigin: !!exposedText && exposedText.includes(BASE),
    bannerSaysPrivate: !!exposedText && exposedText.includes('private'),
    goneForPublicProject: afterPublic === false,
    goneForUnlistedOrigin: afterOther.exposure === false,
    noBadgesAnywhere: plain.badges === 0,   // §13.3 撤去後: 宣言の有無にかかわらず箱にバッジは出ない
    undeclaredNoBanner: plain.exposure === false,
    undeclaredNoInspectorRow: !plain.row,
    undeclaredNoSavedKey: !plain.savedKeys.includes('visibility') && !plain.savedKeys.includes('publicOrigins'),
  };
  ok('g15: §13.2 a private project served from an origin it declares public raises the red exposure banner naming that origin — and the banner disappears for a public project, for an origin the project does not list, and for a project that declares nothing (the banner is a warning, so it stays even though §13.3 の箱のバッジは撤去した)',
    Object.values(expoConds).every(Boolean),
    JSON.stringify({ ...expoConds, exposed: (exposedText || '').slice(0, 50), savedKeys: plain.savedKeys }));

  // (D) 文字サイズ「特大」で箱から字が出ないこと（手置き＝w/h 固定の箱）
  const FONTFIX = {
    project: { id: 'DGP-g15font', title: 'g15 font fixture', entry: 'v1' },
    diagrams: [{
      meta: { id: 'v1', title: 'hand placed' },
      nodes: [
        { id: 'tiny', label: 'とても長い日本語のラベルがここに入る', x: 40, y: 40, w: 160, h: 24, type: 'block' },
        { id: 'small', label: 'A moderately long ASCII label here', x: 240, y: 40, w: 160, h: 30, type: 'block' },
        { id: 'mid', label: '中くらいの高さの箱', sublabel: 'docs/guides/', x: 440, y: 40, w: 180, h: 44, type: 'block', icon: 'folder' },
        { id: 'tall', label: 'Normal box with room', sublabel: 'tools/', x: 40, y: 140, w: 200, h: 80, type: 'block', icon: 'folder' },
        { id: 'coll', label: 'collapsed node', x: 300, y: 140, w: 160, h: 60, type: 'block', collapsed: true },
      ],
      edges: [],
    }],
  };
  // 箱の外へ出た距離（px）を測る。actor/pictogram は「枠なし」型なので対象外（ラベルは箱の外に置く設計）
  const overflowScan = () => g15b.evaluate(() => {
    const ed = window.diagramEditor;
    const byId = new Map(ed.model.nodes.map(n => [n.id, n]));
    const out = [];
    for (const g of document.querySelectorAll('[data-renderer="flat"] [data-kind="node"]')) {
      const n = byId.get(g.dataset.id); if (!n) continue;
      if (n.type === 'actor' || n.type === 'pictogram') continue;
      const h = n.collapsed ? 28 : n.h;
      for (const t of g.querySelectorAll('text.de-node-label, text.de-node-sublabel')) {
        const b = t.getBBox();
        const over = Math.max(n.x - b.x, (b.x + b.width) - (n.x + n.w), n.y - b.y, (b.y + b.height) - (n.y + h));
        if (over > 0.6) out.push({ id: n.id, cls: t.getAttribute('class'), over: +over.toFixed(1), w: n.w, h, font: +parseFloat(getComputedStyle(t).fontSize).toFixed(2), attr: t.getAttribute('font-size') });
      }
    }
    return out;
  });
  const setScale = async label => {
    await g15b.locator('.de-menu[data-menu="View"] .de-menu-label').click();
    await g15b.locator('.de-menu[data-menu="View"] .de-menu-item', { hasText: label }).click();
    await g15b.waitForTimeout(800);
  };
  await g15b.evaluate(f => window.diagramEditor.loadProject(f), FONTFIX);
  await g15b.waitForTimeout(400);
  const fixNormal = await overflowScan();
  await setScale('特大');
  const fixBig = await overflowScan();
  await g15b.screenshot({ path: join(REPO, ENGINE + '/scratchpad/g15_handplaced_xlarge.png') });
  // 手描きの見本（SAMPLE_JSON）でも同じことを見る
  await g15b.evaluate(async url => {
    const res = await fetch(url);
    window.diagramEditor.loadProject(await res.text());
  }, `${BASE}${SAMPLE_JSON}`);
  await g15b.waitForTimeout(900);
  await g15b.locator('.de-iconbar button[data-projection="flat"]').first().click();   // entry が iso の図でも flat で測る
  await g15b.waitForTimeout(500);
  const sampleBig = await overflowScan();
  await setScale('標準');
  ok('g15: at 文字サイズ 特大 a hand-placed box (fixed w/h, so it cannot grow) still keeps its label inside — the shrink-to-fit font is what the browser actually paints, not just what the ellipsis math assumed',
    fixNormal.length === 0 && fixBig.length === 0 && sampleBig.length === 0,
    JSON.stringify({ fixNormal, fixBig: fixBig.slice(0, 4), sampleBig: sampleBig.slice(0, 3) }));

  // Help に G15 の 2 つ（ロックの既定と解除・公開範囲の判定順と赤帯）が書いてあること
  const helpG15 = await g15b.evaluate(() => {
    window.diagramEditor.showManual();
    const t = document.querySelector('.de-modal-overlay[data-role="manual"] .de-modal-body').textContent;
    document.querySelector('.de-modal-overlay')?.remove();
    return ['ロック', '錠', '公開範囲', '地球', 'publicOrigins', '赤帯'].filter(p => t.includes(p));
  });
  ok('g15: Help ▸ 使い方 documents the lock (default ON, how to release it, what it does and does not stop) and the visibility badges (錠/地球, the resolution order and the exposure banner)',
    helpG15.length === 6, JSON.stringify(helpG15));
  await g15b.close();
}

// ─── §73 ?proposals= で提案ファイルを URL から開く（リンク 1 つで ✓ / ✗ まで）─────
{
  const g73 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g73.on('pageerror', e => errors.push('g73: ' + e.message.slice(0, 160)));
  const PF = ENGINE + '/verification/fixtures/sample.proposals.json';
  await g73.goto(`${BASE + APP}?src=${SAMPLE_JSON}&proposals=${PF}&proposal=P-0002`);
  await g73.waitForTimeout(1800);
  const st = await g73.evaluate(() => ({
    file: window.diagramEditor.proposalFileName, sel: window.diagramEditor.proposalSel,
    n: window.diagramEditor.proposals().length,
    tab: document.querySelector('[data-role="left-tabs"] .de-tab.active')?.textContent,
    accept: document.querySelectorAll('[data-role="op-accept"], .de-op-accept, button[data-verdict="accept"]').length,
  }));
  ok('§73 ?proposals=<パス>&proposal=<id> で、提案ファイルを読み込みその提案を選んだ状態で開く（PROPOSALS タブが出る）',
    st.file === 'sample.proposals.json' && st.sel === 'P-0002' && st.n === 2 && st.tab === 'PROPOSALS', JSON.stringify(st));
  // §74 op は「箱の名前＋提案された値」で読め、行を押すとその箱が選ばれる（右ペインは提案のまま）
  await g73.evaluate(() => window.diagramEditor.selectProposal('P-0001'));
  await g73.waitForTimeout(300);
  const op0 = await g73.evaluate(() => {
    const r = document.querySelector('.de-oprow[data-op="0"]');
    return { title: r?.querySelector('.de-optitle')?.textContent || '', value: r?.querySelector('.de-opvalue')?.textContent || '', link: !!r?.classList.contains('de-oprow-link') };
  });
  ok('§74 op の見出しは箱の名前、本文は提案された値そのもの（「プロパティ設定: <id>」だけでは判断できなかった）',
    op0.title.startsWith('0. ') && !op0.title.includes('E-outputs') && op0.value.startsWith('説明 ') && op0.value.length > 4 && op0.link, JSON.stringify(op0));
  await g73.locator('.de-oprow[data-op="0"] .de-optitle').click();
  await g73.waitForTimeout(500);
  const picked = await g73.evaluate(() => {
    const ed = window.diagramEditor, n = ed.selection && ed.model.nodes.find(x => x.id === ed.selection.id);
    return { ent: n?.entityId || n?.id || null, prop: ed.proposalSel, active: document.querySelector('.de-oprow.de-op-active')?.dataset.op };
  });
  ok('§74 op の行を押すと図のその箱が選ばれ、右ペインは提案のまま（どの op を見ているかに印）',
    picked.ent === 'E-outputs' && picked.prop === 'P-0001' && picked.active === '0', JSON.stringify(picked));
  // 他のオリジンは読まない
  const cross = await g73.evaluate(async () => {
    const ed = window.diagramEditor; const before = ed.proposalFileName;
    const r = await ed.loadProposalsFromUrl('https://example.invalid/x.proposals.json');
    return { r, same: ed.proposalFileName === before };
  });
  ok('§73 ?proposals= は同じサイトのファイルだけ読む（他のオリジンは読まずにステータスで知らせる）',
    cross.r === false && cross.same, JSON.stringify(cross));
  await g73.close();
}

// ─── §75 枠の幅をそろえる（layout.alignFrames）・集約線は数だけ（layout.liftLabel: "count"）─────
{
  const g75 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g75.on('pageerror', e => errors.push('g75: ' + e.message.slice(0, 160)));
  await g75.goto(BASE + APP);
  await g75.waitForTimeout(1000);
  const r = await g75.evaluate(async () => {
    const ed = window.diagramEditor;
    const nodes = [['a', 0, 0], ['b', 300, 0], ['c', 120, 200], ['d', 120, 400], ['e', 420, 400]]
      .map(([id, x, y]) => ({ id, label: id, x, y, w: 160, h: 44, type: 'block' }));
    const frames = (align) => ({ meta: { id: 'v' + align, title: 'x' }, layout: { algorithm: 'none', ...(align ? {} : { alignFrames: false }) }, nodes: structuredClone(nodes), edges: [],
      groups: [{ id: 'g1', kind: 'container', members: ['a', 'b'] }, { id: 'g2', kind: 'container', members: ['c'] }, { id: 'g3', kind: 'container', members: ['d', 'e'] }] });
    const widths = () => ['g1', 'g2', 'g3'].map(id => Math.round(document.querySelector(`[data-kind="group"][data-id="${id}"]`)?.getBBox?.().width || 0));
    ed.loadProject({ project: { id: 'P75', title: 'x', entry: 'v1' }, diagrams: [frames(false), frames(true)].map((d, i) => ({ ...d, meta: { id: 'v' + i, title: 'x' } })) });
    await new Promise(r => setTimeout(r, 300));
    ed.goToDiagram('v0'); await new Promise(r => setTimeout(r, 300)); const off = widths();
    ed.goToDiagram('v1'); await new Promise(r => setTimeout(r, 300)); const on = widths();
    // 集約線のラベル
    const graph = { nodes: [{ id: 'A', type: 'folder' }, { id: 'B', type: 'folder' }, { id: 'A/x', parent: 'A' }, { id: 'A/y', parent: 'A' }, { id: 'B/z', parent: 'B' }, { id: 'B/w', parent: 'B' }],
      edges: [{ id: 'c1', rel: 'calls', from: 'A/x', to: 'B/z' }, { id: 'c2', rel: 'calls', from: 'A/y', to: 'B/z' }, { id: 'i1', rel: 'imports', from: 'A/x', to: 'B/w' }] };
    const view = (extra) => ({ meta: { id: 'n' + (extra ? 1 : 0), title: 'n' }, select: { roots: ['A', 'B'], depth: 0, lift: true, rels: ['calls', 'imports'] }, layout: { algorithm: 'grid', ...(extra || {}) }, nodes: [], edges: [], groups: [] });
    ed.loadProject({ project: { id: 'P75b', title: 'x', entry: 'n0' }, graph, diagrams: [view(null), view({ liftLabel: 'count' })] });
    await new Promise(r => setTimeout(r, 300));
    ed.goToDiagram('n0'); await new Promise(r => setTimeout(r, 300));
    const lab0 = ed.model.edges.filter(e => e.__lifted).map(e => e.label).sort();
    ed.goToDiagram('n1'); await new Promise(r => setTimeout(r, 300));
    const lab1 = ed.model.edges.filter(e => e.__lifted).map(e => [e.label, e.props?.count]).sort();
    return { off, on, lab0, lab1 };
  });
  ok('§75/§87 縦に積んだ container 枠の幅は既定で一番広い枠にそろう（layout.alignFrames:false なら中身なりのまま）',
    new Set(r.on).size === 1 && r.on[0] > 0 && new Set(r.off).size > 1 && r.on[0] >= Math.max(...r.off), JSON.stringify(r));
  ok('§75 layout.liftLabel: "count" の図は、集約線のラベルが数だけで 1 本なら出さない（本数は props.count に残る）',
    JSON.stringify(r.lab0) === JSON.stringify(['calls ×2', 'imports ×1'])
      && r.lab1.some(([l, c]) => l === '×2' && c === 2) && r.lab1.some(([l, c]) => l === '' && c === 1), JSON.stringify(r));
  await g75.close();
}

// ─── §76 枠を塊として並べる（layout.groupBlocks）・線を控えめに（layout.quietEdges）・view-only・select 図の手置き link ───
{
  const g76 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g76.on('pageerror', e => errors.push('g76: ' + e.message.slice(0, 160)));
  await g76.goto(BASE + APP);
  await g76.waitForTimeout(1000);
  const r = await g76.evaluate(async () => {
    const ed = window.diagramEditor;
    const files = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'];
    const gn = [{ id: 'pkg', type: 'folder' }, { id: '~g/view', name: 'view only', parent: 'pkg', tags: ['view-only'] }];
    for (const f of files) gn.push({ id: `pkg/${f}`, parent: 'pkg' }, { id: `pkg/${f}#fn`, parent: `pkg/${f}` });
    const ge = [['f1', 'f3'], ['f2', 'f4'], ['f3', 'f5'], ['f4', 'f6'], ['f1', 'f2'], ['f6', 'f5']]
      .map(([a, b], i) => ({ id: 'c' + i, rel: 'calls', from: `pkg/${a}#fn`, to: `pkg/${b}#fn` }));
    const groups = [['G1', ['f1', 'f2']], ['G2', ['f3', 'f4']], ['G3', ['f5', 'f6']]]
      .map(([id, m]) => ({ id, kind: 'container', label: id, members: m.map(f => `pkg/${f}`) }));
    const view = (id, extra) => ({ meta: { id, title: id }, select: { ids: files.map(f => `pkg/${f}`), depth: 0, lift: true, rels: ['calls'] },
      layout: { algorithm: 'layered', direction: 'LR', ...extra }, nodes: [{ id: 'pkg/f1', link: 'other' }, { id: 'pkg/f9#extra', label: 'extra', link: 'other' }], edges: [], groups: structuredClone(groups) });
    ed.loadProject({ project: { id: 'P76', title: 'x', entry: 'on' }, graph: { nodes: gn, edges: ge },
      diagrams: [view('off', {}), view('on', { groupBlocks: true, quietEdges: true }), { meta: { id: 'other', title: 'other' }, nodes: [{ id: 'z', x: 0, y: 0 }], edges: [] }] });
    await new Promise(r => setTimeout(r, 300));
    const rects = () => ['G1', 'G2', 'G3'].map(id => { const b = document.querySelector(`[data-kind="group"][data-id="${id}"]`)?.getBBox(); return b && { x: b.x, y: b.y, w: b.width, h: b.height }; });
    const overlaps = rs => { let k = 0; for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) { const a = rs[i], b = rs[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) k++; } return k; };
    const inside = () => groups.every(g => { const b = document.querySelector(`[data-kind="group"][data-id="${g.id}"]`).getBBox();
      return g.members.every(id => { const n = ed.model.nodes.find(n => n.id === id); return n.x >= b.x && n.y >= b.y && n.x + n.w <= b.x + b.width && n.y + n.h <= b.y + b.height; }); });
    ed.goToDiagram('off'); await new Promise(r => setTimeout(r, 300));
    const quietOff = document.querySelector('.de-world')?.classList.contains('de-quiet-edges');
    ed.goToDiagram('on'); await new Promise(r => setTimeout(r, 300));
    const on = rects(), inOn = inside();
    const quietOn = document.querySelector('.de-world')?.classList.contains('de-quiet-edges');
    const lifted = ed.model.edges.filter(e => e.__lifted);
    const restOpacity = getComputedStyle(document.querySelector('g[data-kind="edge"]')).opacity;
    ed.select?.({ kind: 'node', id: 'pkg/f1' }); ed.renderer.setSelection({ kind: 'node', id: 'pkg/f1' }); await new Promise(r => setTimeout(r, 600));
    const near = [...document.querySelectorAll('g[data-kind="edge"].de-near')].map(g => g.dataset.id).sort();
    const nearOpacity = near.length ? getComputedStyle(document.querySelector('g[data-kind="edge"].de-near')).opacity : null;
    ed.renderer.setSelection(null);
    ed.entCollapsed = new Set(); ed.renderEntityTree();
    const tree = [...document.querySelectorAll('.de-entrow[data-entity]')].map(r => r.dataset.entity);
    ed.entSearch.value = 'view'; ed.renderEntityTree(); const hits = [...document.querySelectorAll('.de-entrow[data-entity]')].map(r => r.dataset.entity); ed.entSearch.value = ''; ed.renderEntityTree();
    const f1 = ed.model.nodes.find(n => n.id === 'pkg/f1'), extra = ed.model.nodes.find(n => n.id === 'pkg/f9#extra');
    const links = [f1?.link, extra?.link, Number.isFinite(extra?.x)];
    ed.activateNode(f1); await new Promise(r => setTimeout(r, 300)); const went = ed.model.meta.id;
    return { on, ov: overlaps(on), inOn, quietOff, quietOn, restOpacity, near, nearOpacity, lifted: lifted.map(e => [e.id, e.from, e.to]), tree, hits, links, went };
  });
  // §86 横長すぎる並び（1204×222）は 2 行目へ折れる。読む順（左から右・上から下）は G1 → G2 → G3 のまま
  const before = (a, b) => a.x + a.w <= b.x || a.y + a.h <= b.y;
  ok('§76 layout.groupBlocks: true で、枠どうしが重ならず中身は自分の枠の中・呼ぶ側の枠が先（G1 → G2 → G3、§86 で折れても読む順）',
    r.ov === 0 && r.inOn && r.on[0].x < r.on[1].x && before(r.on[1], r.on[2]) || (r.ov === 0 && r.inOn && before(r.on[0], r.on[1]) && before(r.on[1], r.on[2])), JSON.stringify(r));
  ok('§76 layout.quietEdges: true の図は何も選ばないと線が薄く、選んだ箱につながる線だけ濃く戻る（無指定の図は従来どおり）',
    !r.quietOff && r.quietOn && Number(r.restOpacity) < 0.5 && r.near.length >= 2 && Number(r.nearOpacity) === 1, JSON.stringify(r));
  ok('§76 tag "view-only" の箱は MODEL の木にも検索にも出ない',
    r.tree.includes('pkg/f1') && !r.tree.includes('~g/view') && !r.hits.includes('~g/view'), JSON.stringify({ tree: r.tree, hits: r.hits }));
  ok('§76 select のある図でも diagram.nodes の { id, link } が効く（選ばれた箱・選ばれていない手置きの箱とも。押すと図へ移る）',
    r.links[0] === 'other' && r.links[1] === 'other' && r.links[2] && r.went === 'other', JSON.stringify({ links: r.links, went: r.went }));
  await g76.close();
}

// ─── §77 コメント（箱と線・ブラウザに下書き・書き出し・?comments=・💬 の件数・AI への依頼文）─────
{
  const g77 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g77.on('pageerror', e => errors.push('g77: ' + e.message.slice(0, 160)));
  await g77.goto(BASE + APP);
  await g77.waitForTimeout(1000);
  const r = await g77.evaluate(async () => {
    const ed = window.diagramEditor;
    const proj = { project: { id: 'P77', title: 'x', entry: 'v' }, graph: { nodes: [{ id: 'A', name: 'Alpha' }, { id: 'B', name: 'Beta' }], edges: [{ id: 'r1', rel: 'flow', from: 'A', to: 'B' }] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'LR' }, nodes: [], edges: [] }] };
    try { localStorage.removeItem('de-comments:P77'); } catch { /* noop */ }
    ed.loadProject(structuredClone(proj));
    await new Promise(r => setTimeout(r, 300));
    const before = ed.projectJSON();
    const nA = ed.model.nodes.find(n => n.id === 'A');
    const eAB = ed.model.edges.find(e => (e.relationId || e.id) === 'r1');
    ed.select({ kind: 'node', id: 'A' }); await new Promise(r => setTimeout(r, 100));
    const ta = document.querySelector('[data-role="comment-input"]');
    ta.value = '入力ではなく出力では？';
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    await new Promise(r => setTimeout(r, 100));
    ed.addComment('edge', eAB, '向きが逆では？');
    ed.addComment('node', nA, 'もう 1 件');
    await new Promise(r => setTimeout(r, 200));
    const rows = [...document.querySelectorAll('.de-comment')].map(x => x.querySelector('.de-comment-text').textContent);
    const badgeA = document.querySelector('g[data-kind="node"][data-id="A"] .de-comment-badge text')?.textContent;
    const badgeE = document.querySelector(`g[data-kind="edge"][data-id="${eAB.id}"] .de-comment-badge text`)?.textContent;
    // 済にする → 数えない
    const second = ed.commentsList().find(c => c.text === 'もう 1 件');
    ed.setCommentResolved(second.id, true); await new Promise(r => setTimeout(r, 100));
    const badgeA2 = document.querySelector('g[data-kind="node"][data-id="A"] .de-comment-badge text')?.textContent;
    const svg = ed.renderer.exportSVG();
    const req = ed.commentRequestText(ed.openCommentsInView());
    const stored = JSON.parse(localStorage.getItem('de-comments:P77') || '{}');
    const after = ed.projectJSON();
    // 書き出し → 消す → 読み戻す（同じ id は上書き・プロジェクトは不変）
    const exported = JSON.stringify({ comments: ed.commentsList() });
    for (const c of [...ed.commentsList()]) ed.deleteComment(c.id);
    const emptied = ed.commentsList().length;
    ed.loadComments('P77.comments.json', exported); ed.loadComments('P77.comments.json', exported);
    const reloaded = ed.commentsList().length;
    ed.select(null); await new Promise(r => setTimeout(r, 100));
    const askAll = !!document.querySelector('[data-role="comment-ask-all"]');
    return { rows, badgeA, badgeE, badgeA2, svgHasBadge: svg.includes('de-comment-badge'), req, storedN: stored.comments?.length, same: before === after, emptied, reloaded, askAll };
  });
  ok('§77 箱と線にコメントを書け、ブラウザに残り、図の JSON は一字も変わらない',
    r.rows.includes('入力ではなく出力では？') && r.storedN === 3 && r.same, JSON.stringify(r).slice(0, 600));
  ok('§77 💬 の件数が箱の右上と線に出て、済にしたものは数えない。画像（SVG 書き出し）には出ない',
    r.badgeA === '💬 2' && r.badgeE === '💬 1' && r.badgeA2 === '💬 1' && !r.svgHasBadge, JSON.stringify(r).slice(0, 400));
  ok('§77 依頼文に箱・線とコメントの id が入り、済のコメントは入らない。図の右ペインから まとめて頼める',
    /\[C-[a-z0-9]+\] 入力ではなく出力では？/.test(r.req) && r.req.includes('線: Alpha → Beta') && !r.req.includes('もう 1 件') && r.askAll, r.req.slice(0, 500));
  ok('§77 書き出したファイルを読み戻すと元に戻り、同じ id は重ならない',
    r.emptied === 0 && r.reloaded === 3, JSON.stringify({ emptied: r.emptied, reloaded: r.reloaded }));
  // ?comments= で開く（同一オリジンだけ）
  await g77.goto(`${BASE}${APP}?comments=${encodeURIComponent(UP + ENGINE_REL + '/verification/fixtures/sample_comments.json')}`);
  await g77.waitForTimeout(1200);
  const u = await g77.evaluate(async () => {
    const ed = window.diagramEditor;
    const hit = ed.commentsList().some(c => c.id === 'C-fixture1' && c.text === '見本のコメント');
    const cross = await ed.loadCommentsFromUrl('https://example.com/x.comments.json');
    return { hit, cross };
  });
  ok('§77 ?comments= で書き出したファイルを開ける（同じサイトのファイルだけ）', u.hit && u.cross === false, JSON.stringify(u));
  await g77.close();
}

// ─── §78 STL を図ツールの画面で開く（ツリー／図の箱 → 中央に 3D・右ペインに寸法・メニューの ← で図へ）─────
// §78.3 中央に帯は置かない。← と Fit は上のメニュー。右ペインは見出し「部品 / 形状 / 表示 / 測る」。
// 色見本・メッシュ表示（面／面＋辺／辺）・穴の縁・Ctrl/⌘＋ダブルクリックと「＋」で部品を足す
{
  const g78 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g78.on('pageerror', e => errors.push('g79: ' + e.message.slice(0, 160)));
  await g78.goto(BASE + APP);
  await g78.waitForTimeout(1000);
  const href = ENGINE + '/verification/fixtures/cube_10mm.stl';
  const href2 = ENGINE + '/verification/fixtures/open_box.stl';
  const r = await g78.evaluate(async ([href, href2]) => {
    const ed = window.diagramEditor;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const q = s => document.querySelector(s);
    const proj = { project: { id: 'P78', title: 'x', entry: 'v' },
      graph: { nodes: [{ id: 'parts', name: 'parts' },
        { id: 'cube', name: 'cube_10mm.stl', props: { path: 'parts/cube_10mm.stl', href } },
        { id: 'obox', name: 'open_box.stl', props: { path: 'parts/open_box.stl', href: href2 } }],
        edges: [{ id: 'c1', rel: 'contains', from: 'parts', to: 'cube' }, { id: 'c2', rel: 'contains', from: 'parts', to: 'obox' }] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['contains'] }, layout: { algorithm: 'tree', direction: 'TB' }, nodes: [], edges: [] }] };
    ed.loadProject(structuredClone(proj));
    await wait(300);
    const before = ed.projectJSON();
    if (ed.paneLayout?.rails?.left) ed.toggleRail('left');
    ed.entCollapsed = new Set(); ed.renderEntityTree(); await wait(100);
    const row = q('.de-entrow[data-entity="cube"]');
    const rowKind = row?.dataset.openKind;
    const addBefore = !!q('[data-act="stl-add"]');
    row?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    for (let i = 0; i < 40 && !ed.stlOpen?.scene; i++) await wait(100);
    for (let i = 0; i < 30 && !q('[data-stl="1"] li.stl-res[data-res-for="cube"]'); i++) await wait(100);
    const resInEditor = q('[data-stl="1"] li.stl-res[data-res-for="cube"]')?.querySelectorAll('.stl-res-line').length || 0;
    const vpHidden = q('.de-viewport').hidden;
    const noBar = !q('[data-role="stl-host"] .stl-bar') && !q('[data-role="stl-back"]');
    const pane = q('[data-stl="1"] [data-role="stl-pane"]');
    const heads = [...(pane?.querySelectorAll('.stl-sec > h4') || [])].map(h => h.textContent);
    const size = [...(pane?.querySelectorAll('[data-role="stl-size"] tr') || [])].map(tr => tr.innerText.replace(/\s+/g, ' ').trim());
    const volume = pane?.querySelector('[data-role="stl-volume"]')?.textContent || '';
    const closedMark = pane?.querySelector('[data-sec="geometry"]')?.innerText.includes('閉じている');
    const parts = ed.stlOpen?.scene?.parts.length;
    // 色見本: 22px 角が部品の色で塗られ、16 進が並ぶ。色を変えると見本も部品も変わる
    const sw = pane?.querySelector('[data-act="color-swatch"]');
    const swRect = sw?.getBoundingClientRect();
    const swatch0 = { w: Math.round(swRect?.width), h: Math.round(swRect?.height), bg: getComputedStyle(sw).backgroundColor, hex: pane?.querySelector('[data-role="stl-color-hex"]')?.textContent };
    const pick = pane.querySelector('[data-act="color"]'); pick.value = '#ff0000'; pick.dispatchEvent(new Event('input'));
    const swatch1 = { bg: getComputedStyle(sw).backgroundColor, hex: pane.querySelector('[data-role="stl-color-hex"]').textContent, part: ed.stlOpen.scene.parts[0].color };
    const op = pane.querySelector('[data-act="opacity"]');
    op.value = '40'; op.dispatchEvent(new Event('input'));
    const opacity = ed.stlOpen.scene.parts[0].opacity;
    // メニューの状態: ← は使える（STL を閉じる）、投影・戻す・＋ は止まる
    const chrome = { back: !ed.backBtn.disabled, proj: Object.values(ed.projButtons).every(b => b.disabled) };
    // メニューの Fit が STL に効く（カメラが動く）
    const sc = ed.stlOpen.scene;
    sc.camera.position.multiplyScalar(5); sc.camera.updateMatrixWorld();
    const far = sc.camera.position.length();
    const fitBtn = [...document.querySelectorAll('.de-iconbtn')].find(b => b.textContent === 'Fit');
    fitBtn.click(); await wait(50);
    const fitWorks = sc.camera.position.length() < far * 0.5;
    // メッシュ表示: 面＋辺で辺の線が出る、辺だけで面が消える、面に戻る
    pane.querySelector('[data-role="stl-mesh-mode"] [data-mode="both"]').click(); await wait(50);
    const p0 = sc.parts[0];
    const mBoth = { mode: sc.meshMode, wire: !!p0.wire?.visible, face: p0.mesh.visible, pressed: q('[data-role="stl-mesh-mode"] [aria-pressed="true"]')?.dataset.mode };
    q('[data-role="stl-mesh-mode"] [data-mode="edge"]').click(); await wait(50);
    const mEdge = { wire: !!p0.wire?.visible, face: p0.mesh.visible };
    q('[data-role="stl-mesh-mode"] [data-mode="face"]').click(); await wait(50);
    const mFace = { wire: !!p0.wire?.visible, face: p0.mesh.visible };
    // 部品を足す: 表示中は .stl 行に「＋」。Ctrl＋ダブルクリックでも足せる（穴のある部品は縁が赤い線で出る）
    const addBtns = document.querySelectorAll('[data-act="stl-add"]').length;
    q('.de-entrow[data-entity="obox"] [data-act="stl-add"]').click();
    for (let i = 0; i < 40 && sc.parts.length < 2; i++) await wait(100);
    const p1 = sc.parts[1];
    const added = { n: sc.parts.length, holes: !!p1?.holes?.visible, holeSegs: (p1?.holes?.geometry.attributes.position.count || 0) / 2,
      listed: document.querySelectorAll('[data-stl="1"] .stl-parts li[data-part]').length, openWarn: q('[data-stl="1"] [data-sec="geometry"]')?.innerText.includes('閉じていない') };
    // §110 Parts は最初は畳む（見出しを押すと開く・もう一度で閉じる）
    const psec = () => q('[data-stl="1"] [data-sec="parts"]');
    const fold0 = psec()?.dataset.folded === '1' && psec().querySelector('h4').getAttribute('aria-expanded') === 'false' && !psec().querySelector('.stl-parts').offsetParent;
    psec().querySelector('h4').click(); await wait(50);
    const fold1 = !psec().dataset.folded && !!psec().querySelector('.stl-parts').offsetParent;
    psec().querySelector('h4').click(); await wait(50);
    const partsFold = { fold0, fold1, fold2: psec().dataset.folded === '1' };
    // §113 右の欄の項目名は JA/EN に関わらず英語
    const styleK = () => q('[data-stl="1"] [data-role="stl-look"]')?.parentElement.querySelector('.k')?.textContent;
    const ja0 = styleK(); ed.toggleLang(); await wait(150);
    const en1 = styleK(), head1 = q('[data-stl="1"] [data-sec="display"] > h4')?.textContent; ed.toggleLang(); await wait(150);
    partsFold.lang = { ja0, en1, head1, ja2: styleK() };
    q('[data-stl="1"] [data-act="holes"]').click(); await wait(50);
    const holesOff = sc.parts[1].holes.visible;   // §93.1 既定は出さない。押すと出る
    q('[data-stl="1"] .stl-parts li[data-part="obox"] [data-act="part-remove"]').click(); await wait(50);
    // 外した部品はツリーの「＋」がまた押せる（2026-10-28 不具合: ✓ のまま止まって足し直せなかった）
    const addBack = q('.de-entrow[data-entity="obox"] [data-act="stl-add"]');
    const readd = !!addBack && !addBack.disabled && addBack.textContent === '＋';
    q('.de-entrow[data-entity="obox"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, ctrlKey: true }));
    for (let i = 0; i < 40 && sc.parts.length < 2; i++) await wait(100);
    const ctrlAdd = ed.stlOpen?.scene === sc && sc.parts.length === 2;
    // §78.4 配置: 選んだ部品を数値で動かす・矢印キーで刻み・90° 回す・元へ。外寸は動かした後で測る
    q('[data-stl="1"] .stl-parts li[data-part="cube"]').click(); await wait(50);
    const pz = q('[data-stl="1"] [data-act="pos"][data-axis="2"]');
    pz.value = '30'; pz.dispatchEvent(new Event('change')); await wait(50);
    const cubeP = () => sc.parts.find(p => p.id === 'cube');
    const z30 = { pos: cubeP().pos.join(','), maxZ: sc.bounds().max[2] };
    const pz2 = q('[data-stl="1"] [data-act="pos"][data-axis="2"]'); pz2.focus();
    pz2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); await wait(50);
    const arrow = { z: cubeP().pos[2], keepFocus: document.activeElement?.dataset.focusKey === 'pos2' };
    q('[data-stl="1"] [data-act="rot90"][data-axis="0"]').click(); await wait(50);
    const rot = { rot: cubeP().rot.join(','), label: q('[data-stl="1"] [data-act="rot"][data-axis="0"]').value };
    q('[data-stl="1"] [data-act="place-reset"]').click(); await wait(50);
    const reset = cubeP().pos.every(v => v === 0) && cubeP().rot.every(v => v === 0) && sc.bounds().max[2] === 10;
    // §78.4 複製: ⧉ で同じ部品を全部品の右に 10 mm 空けて置く。表示中の部品のツリーの「＋」も複製
    q('[data-stl="1"] .stl-parts li[data-part="cube"] [data-act="part-dup"]').click(); await wait(50);
    const d2 = sc.parts.find(p => p.id === 'cube#2');
    const dup = { n: sc.parts.length, name: d2?.name, x: d2 && sc.partBounds(d2).min[0], sharedStl: d2?.stl === cubeP().stl };
    q('.de-entrow[data-entity="cube"] [data-act="stl-add"]').click(); await wait(50);
    const treeDup = sc.parts.some(p => p.id === 'cube#3');
    // メニューの ← で図へ戻る
    ed.backBtn.click(); await wait(200);
    const closed = !ed.stlOpen && !q('[data-role="stl-host"]') && !q('.de-viewport').hidden && !q('[data-act="stl-add"]')
      && Object.values(ed.projButtons).every(b => !b.disabled);
    // 図の箱からも「開く」で同じ表示になる
    const node = ed.model.nodes.find(n => (n.entityId || n.id) === 'cube');
    ed.select({ kind: 'node', id: node.id }); await wait(100);
    const openKind = q('[data-role="open"]')?.dataset.openKind;
    ed.openSelectedNode();
    for (let i = 0; i < 40 && !ed.stlOpen?.scene; i++) await wait(100);
    const viaBox = !!ed.stlOpen?.scene;
    ed.goToDiagram('v'); ed.closeStl(); await wait(100);
    return { partsFold, rowKind, addBefore, resInEditor, vpHidden, noBar, heads, size, volume, closedMark, parts, swatch0, swatch1, opacity, chrome, fitWorks,
      mBoth, mEdge, mFace, addBtns, added, holesOff, readd, ctrlAdd, z30, arrow, rot, reset, dup, treeDup, closed, openKind, viaBox, same: before === ed.projectJSON() };
  }, [href, href2]);
  ok('§78 ツリーの .stl をダブルクリックすると中央が 3D 表示（上の帯なし）、右ペインは「部品 / 配置 / 形状 / 表示 / 測る」で外寸は X・Y・Z の表',
    r.rowKind === 'stl' && !r.addBefore && r.resInEditor === 3 && r.vpHidden && r.noBar && r.parts === 1
    && r.heads.length === 5 && r.heads[0] === 'Display' && /^Parts/.test(r.heads[1]) && r.heads[2] === 'Placement' && r.heads[3] === 'Geometry' && r.heads[4] === 'Measure'
    && r.size[0] === 'mm X Y Z' && /^(外寸|Size) 10\.0+ 10\.0+ 10\.0+$/i.test(r.size[1]) && /1[.,]00 cm³/.test(r.volume) && r.closedMark,
    JSON.stringify(r).slice(0, 700));
  ok('§78.3 色見本は 22px 角で部品の色に塗られ 16 進が並ぶ。色を変えると見本・16 進・部品がそろって変わる。透明も効く',
    r.swatch0.w === 22 && r.swatch0.h === 22 && r.swatch0.bg === 'rgb(236, 234, 229)' && r.swatch0.hex === '#eceae5'   /* §100 マットホワイト */
    && r.swatch1.bg === 'rgb(255, 0, 0)' && r.swatch1.hex === '#ff0000' && r.swatch1.part === '#ff0000' && Math.abs(r.opacity - 0.4) < 1e-9,
    JSON.stringify({ s0: r.swatch0, s1: r.swatch1, o: r.opacity }));
  ok('§78.3 STL 表示中は上のメニューの ← と Fit が STL に効き、投影ボタンは止まる',
    r.chrome.back && r.chrome.proj && r.fitWorks && r.closed, JSON.stringify({ c: r.chrome, f: r.fitWorks, closed: r.closed }));
  ok('§78.3 メッシュ表示: 面＋辺で辺の線が出て、辺だけで面が消え、面に戻せる',
    r.mBoth.mode === 'both' && r.mBoth.wire && r.mBoth.face && r.mBoth.pressed === 'both' && r.mEdge.wire && !r.mEdge.face && !r.mFace.wire && r.mFace.face,
    JSON.stringify({ b: r.mBoth, e: r.mEdge, f: r.mFace }));
  ok('§110 CAD の右の欄の Parts は最初は畳まれ、見出しで開閉できる', r.partsFold?.fold0 && r.partsFold.fold1 && r.partsFold.fold2, JSON.stringify(r.partsFold));
  ok('§113 CAD の右の欄の項目名は JA/EN に関わらず英語（Style）、見出しも英語', r.partsFold?.lang?.ja0 === 'Style' && r.partsFold.lang.en1 === 'Style' && r.partsFold.lang.ja2 === 'Style' && r.partsFold.lang.head1 === 'Display', JSON.stringify(r.partsFold?.lang));
  ok('§78.3 部品を足す: 表示中は .stl 行に「＋」、Ctrl＋ダブルクリックでも足せる。外した部品は「＋」でまた足せる。穴のある部品は縁を赤い線で示し、消せる',
    r.addBtns === 2 && r.added.n === 2 && r.added.listed === 2 && !r.added.holes && r.added.holeSegs === 4 && r.added.openWarn && r.holesOff && r.readd && r.ctrlAdd,
    JSON.stringify({ a: r.addBtns, d: r.added, h: r.holesOff, re: r.readd, c: r.ctrlAdd }));
  ok('§78.4 配置: 数値で動かすと外寸が動いた後の形になり、矢印キーは刻みで動いて欄から外れない。90° 回転と「元へ」',
    r.z30.pos === '0,0,30' && r.z30.maxZ === 40 && r.arrow.z === 31 && r.arrow.keepFocus && r.rot.rot === '90,0,0' && r.rot.label === '90' && r.reset,
    JSON.stringify({ z: r.z30, a: r.arrow, r: r.rot, re: r.reset }));
  ok('§78.4 複製: ⧉ で同じ部品を全部品の右に 10 mm 空けて置く（読み直さない）。表示中の部品はツリーの「＋」でも複製',
    r.dup.n === 3 && r.dup.name === 'cube_10mm.stl (2)' && r.dup.x === 30 && r.dup.sharedStl && r.treeDup,
    JSON.stringify({ d: r.dup, t: r.treeDup }));
  ok('§78 図の箱の「開く」でも開ける。図の JSON は変わらない',
    r.openKind === 'stl' && r.viaBox && r.same, JSON.stringify({ k: r.openKind, v: r.viaBox, s: r.same }));
  await g78.close();
}

// ─── §78.1 ?src=*.stl の単独画面（同じ右の欄・?src= を繰り返すと部品を並べる）─────
{
  const s78 = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  s78.on('pageerror', e => errors.push('s78: ' + e.message.slice(0, 160)));
  await s78.goto(BASE + APP + '?src=' + encodeURIComponent(ENGINE + '/verification/fixtures/cube_10mm.stl') + '&src=' + encodeURIComponent(ENGINE + '/verification/fixtures/open_box.stl') + '&mode=stl-only');
  await s78.waitForFunction(() => window.stlViewer?.parts.length === 2, null, { timeout: 15000 }).catch(() => {});
  const r = await s78.evaluate(() => ({
    parts: window.stlViewer?.parts.map(p => p.name),
    heads: [...document.querySelectorAll('.stl-side .stl-sec > h4')].map(h => h.textContent).slice(1),
    size: document.querySelector('.stl-side [data-role="stl-size"] tr:nth-child(2)')?.innerText.replace(/\s+/g, ' ').trim(),
    swatch: !!document.querySelector('.stl-side [data-act="color-swatch"]'),
  }));
  ok('§78.1 ?src=*.stl を 2 つ並べると単独画面に 2 部品が出て、右の欄は図の画面と同じ見出し・表（外寸は 2 部品を合わせた大きさ）',
    r.parts?.length === 2 && /^Parts \(2\)\|Placement\|Geometry\|Measure$/.test(r.heads.join('|')) && /^(外寸|Size) 20\.0+ 10\.0+ 10\.0+$/i.test(r.size || '') && r.swatch,
    JSON.stringify(r));
  await s78.close();
}

// ─── §78.6 解析結果のリンク（STL の隣の任意ファイル <名前>.stl.json）─────
{
  const r6 = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  r6.on('pageerror', e => errors.push('r6: ' + e.message.slice(0, 160)));
  const cube = ENGINE + '/verification/fixtures/cube_10mm.stl', obox = ENGINE + '/verification/fixtures/open_box.stl';
  await r6.goto(BASE + APP + '?src=' + encodeURIComponent(cube));   // §97 結果は部品が 1 つのときだけ出す
  await r6.waitForFunction(() => window.stlViewer?.parts.length === 1 && document.querySelector('li.stl-res'), null, { timeout: 15000 }).catch(() => {});
  const r = await r6.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const sc = window.stlViewer;
    const resOf = id => document.querySelector(`li.stl-res[data-res-for="${CSS.escape(id)}"]`);
    const cubeId = sc.parts[0].id;
    const li = resOf(cubeId);
    const lines = [...(li?.querySelectorAll('.stl-res-line') || [])].map(l => l.textContent);
    const marks = [...(li?.querySelectorAll('[data-ok]') || [])].map(m => m.dataset.ok).join(',');
    const a = li?.querySelector('a[data-act="result-link"]');
    const link = a ? { href: a.href, target: a.target, rel: a.rel } : null;
    const sub = li?.querySelector('.stl-res-sub')?.textContent || '';
    const failMark = !!document.querySelector(`.stl-parts li[data-part="${CSS.escape(cubeId)}"] .n .stl-warn`);
    // §97 複製して 2 部品になると結果の行は出さない。json は 1 回しか取りに行かない
    document.querySelector(`.stl-parts li[data-part="${CSS.escape(cubeId)}"] [data-act="part-dup"]`).click();
    for (let i = 0; i < 20 && sc.parts.length < 2; i++) await wait(100);
    await wait(200);
    const dupRes = !document.querySelector('li.stl-res') && sc.parts.length === 2;
    const fetches = performance.getEntriesByType('resource').filter(e => e.name.endsWith('cube_10mm.stl.json')).length;
    return { lines, marks, link, sub, failMark, dupRes, fetches };
  });
  await r6.goto(BASE + APP + '?src=' + encodeURIComponent(obox));
  await r6.waitForFunction(() => window.stlViewer?.parts.length === 1, null, { timeout: 15000 }).catch(() => {});
  await r6.waitForTimeout(500);
  r.noneForObox = await r6.evaluate(() => window.stlViewer?.parts.length === 1 && !document.querySelector('li.stl-res'));
  ok('§78.6 STL の隣の <名前>.stl.json を読み、（部品が 1 つのとき）部品の行の下に ✓ / ✗ / – とリンク（STL からの相対・新しいタブ）・要約と日時を出す。別オリジンの href は出さない',
    r.lines.length === 3 && r.marks === 'true,false,null' && r.link?.href.endsWith('/verification/fixtures/open_target.html?x=1')
    && r.link.target === '_blank' && r.link.rel === 'noopener' && /排水量 \+0\.10%/.test(r.sub) && /\d+\/\d+ \d\d:\d\d/.test(r.sub) && r.failMark,
    JSON.stringify(r).slice(0, 600));
  ok('§78.6 結果の json が無い STL（404）には何も出さない。§97 部品が 2 つ以上なら結果の行は出さない。json は 1 回だけ取りに行く',
    r.noneForObox && r.dupRes && r.fetches === 1, JSON.stringify({ n: r.noneForObox, d: r.dupRes, f: r.fetches }));
  await r6.close();
}

// ─── §78.5 配置の往復（⧉ 配置をコピー → robot.json → ?pose= で並べ直す）・回転の数値（rpy）─────
{
  const p78 = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  p78.on('pageerror', e => errors.push('p78: ' + e.message.slice(0, 160)));
  const fx = ENGINE + '/verification/fixtures/sample.pose.json';
  await p78.goto(BASE + APP + '?pose=' + encodeURIComponent(fx) + '&mode=stl-only');
  await p78.waitForFunction(() => window.stlViewer?.parts.length === 3, null, { timeout: 15000 }).catch(() => {});
  const r = await p78.evaluate(async fx => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const sc = window.stlViewer, q = s => document.querySelector(s);
    const want = (await (await fetch(fx)).json()).links.flatMap(l => l.meshes);
    const got = JSON.parse(sc.poseJSON());
    const roundTrip = JSON.stringify(got) === JSON.stringify(want);
    const names = sc.parts.map(p => p.name);
    const b = sc.bounds();
    // ⧉ 配置をコピー: クリップボードが使えなくても、欄に同じ JSON が出る
    q('[data-act="pose-copy"]').click(); await wait(200);
    const ta = q('[data-role="stl-pose-text"]')?.value || '';
    const copied = ta === sc.poseJSON();
    // 回転の数値欄（度）。rpy は固定軸 X→Y→Z: open_box（20×10×5）を X 90°・Z 90° → 外寸は 5 × 20 × 10
    q('.stl-parts li[data-part^="base/"]').click(); await wait(50);
    for (const [k, v] of [[0, '90'], [2, '90']]) {
      const inp = q(`[data-act="rot"][data-axis="${k}"]`); inp.value = v; inp.dispatchEvent(new Event('change')); await wait(50);
    }
    const ob = sc.parts.find(p => p.id.startsWith('base/')), obb = sc.partBounds(ob);
    const rpy = [0, 1, 2].map(k => +(obb.max[k] - obb.min[k]).toFixed(6)).join(',');
    const stale = !q('[data-role="stl-pose-text"]');   // 配置を変えたら古い JSON の欄は消える
    // 任意の角度: 外寸は全頂点で測る（cube を Z 30° → 幅は 10(cos30+sin30) = 13.660）
    const cube = sc.parts.find(p => p.id.startsWith('arm/'));
    sc.selectPart(cube.id); await wait(50);
    const cb = sc.partBounds(cube);
    const odd = +(cb.max[0] - cb.min[0]).toFixed(3);
    return { names, roundTrip, got, minX: b.min[0], copied, rpy, stale, odd };
  }, fx);
  ok('§78.5 ?pose= で robot.json の links[].meshes[] を読んで並べ、同じ file は 2 つ目を (2) とし、書き出すと同じ配置に戻る',
    r.names.join('|') === 'open_box.stl|cube_10mm.stl|cube_10mm.stl (2)' && r.roundTrip && r.minX === 0, JSON.stringify(r).slice(0, 600));
  ok('§78.5 ⧉ 配置をコピーで JSON が欄に出る（クリップボードが使えない環境でも手でコピーできる）。配置を変えると古い欄は消える',
    r.copied && r.stale, JSON.stringify({ c: r.copied, s: r.stale }));
  ok('§78.5 回転を度の数値で入れられ、順番は URDF の rpy（固定軸 X→Y→Z）。任意の角度の外寸は全頂点で測る',
    r.rpy === '5,20,10' && r.odd === 13.66, JSON.stringify({ rpy: r.rpy, odd: r.odd }));
  await p78.goto(BASE + APP + '?pose=' + encodeURIComponent(ENGINE + '/verification/fixtures/no_such.pose.json'));
  await p78.waitForSelector('[data-role="stl-error"]', { timeout: 10000 }).catch(() => {});
  const bad = await p78.evaluate(() => document.querySelector('[data-role="stl-error"]')?.innerText || '');
  ok('§78.5 ?pose= が読めないときは白画面にせず理由と次の手を出す', /配置の JSON を読めません/.test(bad) && /HTTP 404/.test(bad), bad.slice(0, 200));
  await p78.close();
}

// ─── §78.7 LP の STL リンク（?src=*.stl / ?pose=）は図ツールの画面の中で開く（メニュー・左ペイン）─────
{
  const k78 = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  k78.on('pageerror', e => errors.push('k78: ' + e.message.slice(0, 160)));
  const cube = ENGINE + '/verification/fixtures/cube_10mm.stl', obox = ENGINE + '/verification/fixtures/open_box.stl';
  await k78.goto(BASE + APP);
  await k78.evaluate(() => localStorage.removeItem('diagram-engine-autosave'));
  await k78.goto(BASE + APP + '?src=' + encodeURIComponent(cube) + '&src=' + encodeURIComponent(obox));
  await k78.waitForFunction(() => window.stlViewer?.parts.length === 2, null, { timeout: 15000 }).catch(() => {});
  await k78.waitForTimeout(1800);   // 自動保存の待ち時間（1.5 秒）を越えても書かないことを見る
  const r = await k78.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const ed = window.diagramEditor, q = s => document.querySelector(s);
    const out = {
      menu: !!q('.de-menubar') && !!q('[data-role="stl-host"]'),
      leftOpen: !ed.paneLayout.rails.left,
      tree: [...document.querySelectorAll('.de-entrow')].map(r => r.querySelector('.de-entname')?.textContent),
      plus: document.querySelectorAll('.de-entrow [data-act="stl-add"][data-shown="1"]').length,
      parts: window.stlViewer.parts.map(p => p.name),
      saved: localStorage.getItem('diagram-engine-autosave'),
    };
    ed.navBack(); await wait(200);   // ← で部品の箱の図へ
    out.back = { host: !!q('[data-role="stl-host"]'), boxes: ed.model.nodes.map(n => n.label || n.entityId).sort() };
    return out;
  });
  ok('§78.7 ?src=*.stl は図ツールの画面（メニュー・左ペイン）の中で開き、左ペインに STL ▸ 部品の木、3D に全部品が並ぶ',
    r.menu && r.leftOpen && r.tree.slice(0, 3).join('|') === 'STL|cube_10mm.stl|open_box.stl' && r.plus === 2 && r.parts.length === 2,
    JSON.stringify(r).slice(0, 500));
  ok('§78.7 URL の STL から作った一時プロジェクトは自動保存しない。← で部品の箱の図に戻る',
    r.saved === null && !r.back.host && r.back.boxes.join('|') === 'STL|cube_10mm.stl|open_box.stl', JSON.stringify({ s: r.saved, b: r.back }));
  // ?pose= も同じ画面で、同じ配置に並べる
  const fx = ENGINE + '/verification/fixtures/sample.pose.json';
  await k78.goto(BASE + APP + '?pose=' + encodeURIComponent(fx));
  await k78.waitForFunction(() => window.stlViewer?.parts.length === 3, null, { timeout: 15000 }).catch(() => {});
  const p = await k78.evaluate(async fx => {
    const want = (await (await fetch(fx)).json()).links.flatMap(l => l.meshes);
    return { menu: !!document.querySelector('.de-menubar'), same: JSON.stringify(JSON.parse(window.stlViewer.poseJSON())) === JSON.stringify(want),
      names: window.stlViewer.parts.map(p => p.name) };
  }, fx);
  ok('§78.7 ?pose= も図ツールの画面の中で開き、書き出すと同じ配置に戻る（同じ file の 2 つ目は (2)）',
    p.menu && p.same && p.names.join('|') === 'open_box.stl|cube_10mm.stl|cube_10mm.stl (2)', JSON.stringify(p));
  // &graph= の構造図の中で開く（木は構造図のまま・祖先の段を開く・同じフォルダの他の STL も「＋」で足せる）
  const sg = ENGINE + '/verification/fixtures/stl_graph.json';
  await k78.goto(BASE + APP + '?src=' + encodeURIComponent(cube) + '&graph=' + encodeURIComponent(sg));
  await k78.waitForFunction(() => window.stlViewer?.parts.length === 1, null, { timeout: 15000 }).catch(() => {});
  const g = await k78.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const ed = window.diagramEditor;
    const rows = [...document.querySelectorAll('.de-entrow')].map(r => r.dataset.entity);
    const shown = [...document.querySelectorAll('.de-entrow [data-act="stl-add"]')].map(b => b.closest('.de-entrow').dataset.entity + ':' + (b.dataset.shown || '0'));
    document.querySelector('.de-entrow[data-entity="fixtures/open_box.stl"] [data-act="stl-add"]')?.click();
    for (let i = 0; i < 30 && window.stlViewer.parts.length < 2; i++) await wait(100);
    return { title: ed.project.project.title, rows, shown, parts: window.stlViewer.parts.map(p => p.id), menu: !!document.querySelector('.de-menubar') };
  });
  ok('§78.7 &graph= を足すとその構造図の木の中で開く（同じ STL の行が表示中・同じフォルダの他の STL も＋で足せる）',
    g.menu && /STL parts/.test(g.title) && g.rows.includes('fixtures/cube_10mm.stl') && g.shown.join('|') === 'fixtures/cube_10mm.stl:1|fixtures/open_box.stl:0'
    && g.parts.join('|') === 'fixtures/cube_10mm.stl|fixtures/open_box.stl', JSON.stringify(g));
  // &mode=stl-only は従来の単独画面（メニューなし）
  await k78.goto(BASE + APP + '?src=' + encodeURIComponent(cube) + '&mode=stl-only');
  await k78.waitForFunction(() => window.stlViewer?.parts.length === 1, null, { timeout: 15000 }).catch(() => {});
  const solo = await k78.evaluate(() => ({ menu: !!document.querySelector('.de-menubar'), side: !!document.querySelector('.stl-side') }));
  ok('§78.7 &mode=stl-only を付けたときだけ従来の単独画面（メニュー・左ペインなし）', !solo.menu && solo.side, JSON.stringify(solo));
  await k78.close();
}

// ─── §79 MODEL の検索（索引・どこで当たったか）─────────────────────────
{
  const g78 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g78.on('pageerror', e => errors.push('g79: ' + e.message.slice(0, 160)));
  await g78.goto(BASE + APP);
  await g78.waitForTimeout(1000);
  const r = await g78.evaluate(async () => {
    const ed = window.diagramEditor;
    ed.loadProject({ project: { id: 'P78', title: 'x', entry: 'v' },
      graph: { nodes: [{ id: 'calc', name: 'calc' }, { id: 'calc/h', parent: 'calc', name: 'エンタルピー計算', props: { description: '圧力と温度から求める' } },
        { id: 'calc/w', parent: 'calc', name: 'タービン仕事', props: { nameEn: 'Turbine work', description: 'エンタルピ差から仕事を出す' } },
        { id: 'calc/v', parent: 'calc', name: 'えんたるぴ（図だけ）', tags: ['view-only'] }], edges: [] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['-'] }, layout: { algorithm: 'grid' }, nodes: [], edges: [] }] });
    await new Promise(r => setTimeout(r, 300));
    const run = q => { ed.entSearch.value = q; ed.renderEntityTree();
      return { ids: [...ed.entTree.querySelectorAll('.de-entrow[data-entity]')].map(x => x.dataset.entity),
        why: [...ed.entTree.querySelectorAll('.de-entrow[data-entity]')].map(x => x.querySelector('.de-search-why')?.textContent || ''),
        count: ed.entTree.querySelector('.de-search-count')?.textContent }; };
    const a = run('えんたるぴ'), b = run('turbime');
    ed.entSearch.value = ''; ed.renderEntityTree();
    return { a, b };
  });
  ok('§79 MODEL 検索: ひらがなでカタカナの名前に当たり、説明で当たった箱には「説明「…」」が横に出る（view-only は出ない）',
    JSON.stringify(r.a.ids) === JSON.stringify(['calc/h', 'calc/w']) && r.a.why[0] === '' && r.a.why[1].startsWith('説明「') && r.a.count === '2 件', JSON.stringify(r.a));
  ok('§79 MODEL 検索: 打ち間違い 1 字でも英名で当たり、「近い」と出る', r.b.ids[0] === 'calc/w' && r.b.why[0].startsWith('英名（近い）'), JSON.stringify(r.b));
  await g78.close();
}

// ─── §80 ツアー（読む順番・project.tours）──────────────────────────────
{
  const g80 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g80.on('pageerror', e => errors.push('g80: ' + e.message.slice(0, 160)));
  const proj = { project: { id: 'P80', title: 'x', entry: 'ov',
      tours: [{ id: 'tour~main', name: 'はじめて読む / First read', steps: [
        { view: 'ov', note: 'まず全体を見る' },
        { view: 'ov', focus: 'A' },
        { view: 'fl', focus: 'B', note: '計算はここから' }] }] },
    graph: { nodes: [{ id: 'A', name: 'Alpha', props: { description: 'A の説明', path: 'src/a.py', line: 3, preview: 'def a():\n  pass' } }, { id: 'B', name: 'Beta' }, { id: 'C', name: 'Gamma' }],
      edges: [{ id: 'r1', rel: 'flow', from: 'A', to: 'B' }, { id: 'r2', rel: 'flow', from: 'B', to: 'C' }] },
    diagrams: [{ meta: { id: 'ov', title: '概要 / Overview' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'LR' }, nodes: [], edges: [] },
      { meta: { id: 'fl', title: '流れ / Flow' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'TB' }, nodes: [], edges: [] }] };
  await g80.goto(BASE + APP);
  await g80.waitForTimeout(1000);
  const r = await g80.evaluate(async (p) => {
    const ed = window.diagramEditor;
    const q = s => document.querySelector(`[data-role="${s}"]`);
    ed.loadProject(structuredClone(p)); await new Promise(r => setTimeout(r, 300));
    const before = { shown: !q('tour').hidden, json: JSON.parse(ed.projectJSON()).project.tours?.[0]?.steps?.length };
    q('tour').click(); await new Promise(r => setTimeout(r, 100));   // §90 メニュー下段「ツアー」→ 窓で選んで ▶ 再生
    before.start = !!q('tour-dialog') && !!q('tour-choice');
    q('tour-dialog-voice').checked = false; q('tour-dialog-auto').checked = false;
    q('tour-play').click(); await new Promise(r => setTimeout(r, 200));
    before.dialogGone = !q('tour-dialog');
    const s1 = { count: q('tour-count')?.textContent, note: q('tour-note')?.textContent, prevOff: q('tour-prev')?.disabled, sel: ed.selection };
    q('tour-next').click(); await new Promise(r => setTimeout(r, 200));
    const s2 = { count: q('tour-count')?.textContent, title: q('tour-title')?.textContent, note: q('tour-note')?.textContent, sel: ed.selection?.id, open: q('tour-open')?.textContent,
      faded: document.querySelectorAll('g[data-kind="node"].de-faded').length };
    q('tour-next').click(); await new Promise(r => setTimeout(r, 300));
    const s3 = { count: q('tour-count')?.textContent, view: ed.currentId, sel: ed.selection?.id, note: q('tour-note')?.textContent, nextOff: q('tour-next')?.disabled };
    q('tour-close').click(); await new Promise(r => setTimeout(r, 100));
    const closed = { start: !q('tour').hidden, count: !!q('tour-count') };
    ed.loadProject({ project: { id: 'P80b', title: 'y', entry: 'v' }, diagrams: [{ meta: { id: 'v', title: 'v' }, nodes: [{ id: 'z', x: 0, y: 0 }], edges: [] }] });
    await new Promise(r => setTimeout(r, 200));
    return { before, s1, s2, s3, closed, noTours: q('tour').hidden };
  }, proj);
  ok('§80 project.tours があるとメニュー下段に「ツアー」が出て、押すと選ぶ窓が開き、▶ 再生で窓が閉じる（§90）。保存しても tours は残る（無い図には出ない）',
    r.before.shown && r.before.start && r.before.dialogGone && r.before.json === 3 && r.noTours, JSON.stringify(r.before));
  ok('§80 歩ごとに図を移り、focus の箱を選んで周りを薄くし、note が無い歩は箱の説明を出す',
    r.s1.count === '1 / 3' && r.s1.note === 'まず全体を見る' && r.s1.prevOff && !r.s1.sel
      && r.s2.count === '2 / 3' && r.s2.title === 'Alpha' && r.s2.note === 'A の説明' && r.s2.sel === 'A' && r.s2.open === 'src/a.py:3 を開く' && r.s2.faded >= 1
      && r.s3.view === 'fl' && r.s3.sel === 'B' && r.s3.note === '計算はここから' && r.s3.nextOff, JSON.stringify(r));
  ok('§80 ✕ で閉じると再生バーが消え、「ツアー」ボタンだけに戻る', r.closed.start && !r.closed.count, JSON.stringify(r.closed));
  await g80.goto(`${BASE}${APP}?tour=tour~main&step=2`);
  await g80.waitForTimeout(800);
  const u = await g80.evaluate(async (p) => { const ed = window.diagramEditor; ed.loadProject(structuredClone(p)); ed.startTour('tour~main', 1); await new Promise(r => setTimeout(r, 200));
    return { count: document.querySelector('[data-role="tour-count"]')?.textContent, sel: ed.selection?.id }; }, proj);
  ok('§80 startTour(id, 歩) でその歩から始められる（URL の ?tour=&step= と同じ入口）', u.count === '2 / 3' && u.sel === 'A', JSON.stringify(u));
  // 何本もあるとき: 始める前も途中も選び直せる
  const m = await g80.evaluate(async (p) => {
    const ed = window.diagramEditor; const q = s => document.querySelector(`[data-role="${s}"]`);
    const p2 = structuredClone(p); p2.project.tours.push({ id: 'tour~flow', name: '計算を追う / Follow the calc', steps: [{ view: 'fl', focus: 'C' }, { view: 'fl', focus: 'B' }] });
    ed.loadProject(p2); await new Promise(r => setTimeout(r, 200));
    q('tour').click(); await new Promise(r => setTimeout(r, 100));
    const opts = [...document.querySelectorAll('[data-role="tour-choice"]')].map(b => b.dataset.tour);   // §90 窓に 1 本ずつ
    document.querySelector('[data-role="tour-choice"][data-tour="tour~flow"]').click();
    q('tour-dialog-voice').checked = false; q('tour-dialog-auto').checked = false;
    q('tour-play').click(); await new Promise(r => setTimeout(r, 200));
    const a = { count: q('tour-count')?.textContent, sel: ed.selection?.id, pick: q('tour-pick')?.value };
    q('tour-next').click(); await new Promise(r => setTimeout(r, 200));
    const pick1 = q('tour-pick'); pick1.value = 'tour~main'; pick1.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 200));
    const b = { count: q('tour-count')?.textContent, pick: q('tour-pick')?.value, view: ed.currentId };
    return { opts, a, b };
  }, proj);
  ok('§80 ツアーが何本もあると選べて、途中でも別のツアーの 1 歩目へ切り替えられる',
    m.opts.join() === 'tour~main,tour~flow' && m.a.count === '1 / 2' && m.a.sel === 'C' && m.a.pick === 'tour~flow'
      && m.b.count === '1 / 3' && m.b.pick === 'tour~main' && m.b.view === 'ov', JSON.stringify(m));
  await g80.close();
}

// ─── §81 開き先が図ツール自身の ?src=<json> なら、その図を今の画面で開く ─────────────
{
  const g81 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g81.on('pageerror', e => errors.push('g81: ' + e.message.slice(0, 160)));
  await g81.goto(BASE + APP);
  await g81.waitForTimeout(1000);
  const r = await g81.evaluate(async () => {
    const ed = window.diagramEditor;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const proj = { project: { id: 'P81', title: '元の図', entry: 'v' },
      graph: { nodes: [
        { id: 'G', name: 'pyrankine', props: { href: 'index.html?src=../verification/fixtures/diagram_link.json&tour=t1&step=2' } },
        { id: 'H', name: 'plain', props: { href: './?src=../verification/fixtures/diagram_link.json' } },
        { id: 'S', name: 'stl', props: { href: './?src=../verification/fixtures/cube_10mm.stl' } }], edges: [] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, select: { roots: ['G', 'H', 'S'], depth: 0 }, layout: { algorithm: 'grid' }, nodes: [], edges: [] }] };
    ed.loadProject(proj); await wait(1500);   // 元の図の自動保存（遅らせて書く）が済むのを待つ
    const saved0 = localStorage.getItem('diagram-engine-autosave');
    const nodeOf = ent => ed.model.nodes.find(n => n.entityId === ent || n.id === ent);
    ed.select({ kind: 'node', id: nodeOf('G').id }); await wait(100);
    const kinds = { G: document.querySelector('[data-open-kind]')?.dataset.openKind };
    ed.select({ kind: 'node', id: nodeOf('S').id }); await wait(100);
    kinds.S = document.querySelector('[data-open-kind]')?.dataset.openKind;
    ed.select({ kind: 'node', id: nodeOf('G').id }); await wait(100);
    ed.openSelectedNode(); await wait(600);
    const opened = { id: ed.project.project.id, view: ed.currentId, count: document.querySelector('[data-role="tour-count"]')?.textContent,
      sel: ed.selection?.id, codeView: !!ed.codeView, back: !document.querySelector('.de-btn[title*="戻る"]')?.disabled };
    ed.pushHistory(); await wait(1200);
    const saved1 = localStorage.getItem('diagram-engine-autosave');
    let presses = 0;   // 開いた図の中で移った分（ツアーの歩）を戻ってから、元の図へ
    while (ed.project.project.id !== 'P81' && presses < 5) { ed.navBack(); presses++; await wait(200); }
    const back = { presses, id: ed.project.project.id, view: ed.currentId, autosaveOff: !!ed.autosaveOff, stack: ed.projStack?.length || 0 };
    ed.select({ kind: 'node', id: nodeOf('H').id }); await wait(100);
    ed.openSelectedNode(); await wait(600);
    const plain = { id: ed.project.project.id, view: ed.currentId, tour: !!document.querySelector('[data-role="tour-count"]') };
    ed.navBack(); await wait(300);
    return { kinds, opened, savedSame: saved0 === saved1, back, plain, backId: ed.project.project.id };
  });
  ok('§81 開き先が図ツール自身＋?src=<json> の箱は「図」の種類になる（STL の ?src= は従来どおり）',
    r.kinds.G === 'diagram' && r.kinds.S !== 'diagram', JSON.stringify(r.kinds));
  ok('§81 「開く」でその図を今の画面に読み込み、&tour=&step= の歩から始める。コードとして右ペインに出さない',
    r.opened.id === 'DL-TARGET' && r.opened.view === 'b' && r.opened.count === '2 / 2' && r.opened.sel && !r.opened.codeView && r.opened.back, JSON.stringify(r.opened));
  ok('§81 開いた図は自動保存しない。← で元の図（と保存の設定）に戻る',
    r.savedSame && r.back.id === 'P81' && r.back.view === 'v' && !r.back.autosaveOff && r.back.stack === 0
      && r.plain.id === 'DL-TARGET' && r.plain.view === 'a' && !r.plain.tour && r.backId === 'P81', JSON.stringify(r));
  await g81.close();
}

// ─── §82 ボタンと文言（AI の字・入口は Edit メニュー・「開く」の文言）─────────────
{
  const g82 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g82.on('pageerror', e => errors.push('g82: ' + e.message.slice(0, 160)));
  await g82.goto(BASE + APP);
  await g82.waitForTimeout(1000);
  const r = await g82.evaluate(async () => {
    const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
    ed.loadProject({ project: { id: 'P82', title: 'x', entry: 'v' },
      graph: { nodes: [
        { id: 'G', name: 'g', props: { href: './?src=../verification/fixtures/diagram_link.json' } },
        { id: 'L', name: 'l', props: { href: './?src=../verification/fixtures/diagram_link.json', openLabel: 'コード解析を開く' } },
        { id: 'F', name: 'f', props: { href: 'https://example.com/a.txt' } }], edges: [] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, select: { roots: ['G', 'L', 'F'], depth: 0 }, layout: { algorithm: 'grid' }, nodes: [], edges: [] },
        { meta: { id: 'w', title: 'w' }, nodes: [{ id: 'z', x: 0, y: 0 }], edges: [] }] });
    await wait(300);
    const label = id => { ed.select({ kind: 'node', id }); return document.querySelector('[data-role="open"]')?.textContent; };
    const labels = { G: label('G'), L: label('L'), F: label('F') };
    const ai = [document.querySelector('[data-role="ask-ai-tweaks"]'), document.querySelector('[data-role="desc-ask-all"]')].map(b => b && b.textContent.trim() + (b.querySelector('svg') ? '+svg' : ''));
    const door = [...document.querySelectorAll('.de-sechead-acts button')].some(b => /入口/.test(b.title));
    ed.openDiagram('w'); ed.setEntryToCurrent(); await wait(50);
    return { labels, ai, door, entry: ed.project.project.entry };
  });
  ok('§82 「AI に頼む」は字の AI だけ（ロボットの絵なし）', r.ai.every(x => x === 'AI'), JSON.stringify(r.ai));
  ok('§82 「入口に設定」は VIEWS の見出しから外し、Edit メニューの setEntryToCurrent で設定できる', !r.door && r.entry === 'w', JSON.stringify(r));
  ok('§82 「開く」の文言: 開き先が図なら「図を開く」、props.openLabel があればそれ、ほかは「開く」',
    r.labels.G === '図を開く' && r.labels.L === 'コード解析を開く' && r.labels.F === '開く', JSON.stringify(r.labels));
  await g82.close();
}

// ─── §83 ダークモードの色（データが直に書いた明るい面・暗い字と線を読める色へ）──────────
{
  const g83 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g83.on('pageerror', e => errors.push('g83: ' + e.message.slice(0, 160)));
  await g83.goto(BASE + APP);
  await g83.waitForTimeout(1000);
  const r = await g83.evaluate(async () => {
    const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
    ed.loadProject({ project: { id: 'P83', title: 'x', entry: 'v' },
      graph: { nodes: [{ id: 'W', name: 'white' }, { id: 'Y', name: 'cream' }, { id: 'D', name: 'dark' }], edges: [] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, nodes: [
        { id: 'W', label: 'white', x: 0, y: 0, style: { fill: '#ffffff', stroke: '#111827', textColor: '#111827' } },
        { id: 'Y', label: 'cream', x: 200, y: 0, style: { fill: '#fefce8' } },
        { id: 'D', label: 'dark', x: 400, y: 0, style: { fill: '#1e3a8a', textColor: '#ffffff' } }], edges: [] }] });
    await wait(300);
    const lum = c => { const m = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(v => +v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
    const read = id => {
      const g = document.querySelector(`svg.de-canvas g[data-kind="node"][data-id="${id}"]`);
      const sh = g.querySelector('rect, path'); const tx = g.querySelector('text');
      const f = getComputedStyle(sh).fill, s = getComputedStyle(sh).stroke, t = getComputedStyle(tx).fill;
      const lf = lum(f), lt = lum(t);
      return { f, s, t, fillLum: lf, strokeLum: lum(s), contrast: (Math.max(lf, lt) + 0.05) / (Math.min(lf, lt) + 0.05) };
    };
    if (document.documentElement.dataset.theme === 'dark') { ed.toggleTheme(); await wait(200); }
    const light = { W: read('W'), D: read('D') };
    ed.toggleTheme(); await wait(300);
    const dark = { theme: document.documentElement.dataset.theme, W: read('W'), Y: read('Y'), D: read('D') };
    ed.toggleTheme(); await wait(100);
    return { light, dark };
  });
  const d = r.dark;
  ok('§83 ライトでは書いた色のまま（#fff の面）', r.light.W.fillLum > 0.95, JSON.stringify(r.light.W));
  ok('§83 ダークでは明るい面（#fff・#fefce8）が暗い面になる', d.theme === 'dark' && d.W.fillLum < 0.1 && d.Y.fillLum < 0.1, JSON.stringify(d));
  ok('§83 ダークでは暗い線（#111827）が明るくなる', d.W.strokeLum > 0.4, JSON.stringify(d.W));
  ok('§83 ダークでも字と面の明暗の差が 4.5 以上（暗い字は明るく・もともと暗い面はそのまま）',
    d.W.contrast >= 4.5 && d.Y.contrast >= 4.5 && d.D.contrast >= 4.5 && Math.abs(d.D.fillLum - r.light.D.fillLum) < 0.01, JSON.stringify(d));
  await g83.close();
}

// ─── §84 携帯で左右のペインが図を隠さない（右は下半分のシート・左は選んだら閉じる）──────────
{
  const g84 = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  g84.on('pageerror', e => errors.push('g84: ' + e.message.slice(0, 160)));
  await g84.goto(BASE + APP);
  await g84.waitForTimeout(1000);
  const r = await g84.evaluate(async () => {
    const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
    ed.loadProject({ project: { id: 'P84', title: 'x', entry: 'v' },
      graph: { nodes: [{ id: 'A', name: 'a' }, { id: 'B', name: 'b' }], edges: [] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, nodes: [{ id: 'A', label: 'a', x: 0, y: 0 }, { id: 'B', label: 'b', x: 0, y: 900 }], edges: [] },
        { meta: { id: 'w', title: 'w' }, nodes: [{ id: 'z', label: 'z', x: 0, y: 0 }], edges: [] }] });
    await wait(300);
    if (ed.panelState.json) ed.togglePanel('json');   // 右を開く（json:true が畳んだ状態）
    await wait(100);
    ed.select({ kind: 'node', id: 'B' }); await wait(200);
    const jp = ed.jsonPanel.getBoundingClientRect(), vp = ed.viewport.getBoundingClientRect();
    let nb = null; for (const g of ed.viewport.querySelectorAll('[data-kind="node"]')) if (g.dataset.id === 'B') nb = g.getBoundingClientRect();
    const sheet = { jpTop: jp.top, jpLeft: jp.left, jpW: jp.width, vpBottom: vp.bottom, nbTop: nb.top, nbBottom: nb.bottom, H: innerHeight, W: innerWidth };
    ed.togglePanel('json'); await wait(50);
    if (ed.panelState.sidebar) ed.togglePanel('sidebar');
    ed.select({ kind: 'node', id: 'A' }); await wait(50);
    const closedOnSelect = ed.panelState.sidebar;
    ed.togglePanel('sidebar'); ed.openDiagram('w'); await wait(50);
    const closedOnOpen = ed.panelState.sidebar;
    return { sheet, closedOnSelect, closedOnOpen };
  });
  const s = r.sheet;
  ok('§84 携帯の右ペインは下半分のシート（左端から右端まで・上半分は図）', s.jpLeft === 0 && Math.abs(s.jpW - s.W) < 2 && Math.abs(s.jpTop - s.H / 2) < 30, JSON.stringify(s));
  ok('§84 シートを開くと図の欄は上半分に縮み、選んだ箱はその中に見える', s.vpBottom <= s.jpTop + 1 && s.nbTop >= 0 && s.nbBottom <= s.vpBottom, JSON.stringify(s));
  ok('§84 携帯の左ペインは、箱を選ぶと閉じる・図を開くと閉じる', r.closedOnSelect === true && r.closedOnOpen === true, JSON.stringify(r));
  await g84.close();
}

// ─── §85 ツアーは左の ▶ から始め、図の下に浮かぶ再生バーで読む（自動送り・読み上げ）────────
{
  const proj85 = { project: { id: 'P85', title: 'x', entry: 'v', tours: [{ id: 't1', name: '全体 / Overview', steps: [
      { view: 'v', note: 'まず全体' }, { view: 'v', focus: 'A', note: 'A を見る' }, { view: 'v', focus: 'B', note: 'B を見る' }] }] },
    graph: { nodes: [{ id: 'A', name: 'Alpha' }, { id: 'B', name: 'Beta' }], edges: [{ id: 'e', rel: 'flow', from: 'A', to: 'B' }] },
    diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'TB' }, nodes: [], edges: [] }] };
  const run = async (vp) => {
    const pg = await browser.newPage({ viewport: vp, hasTouch: vp.width < 720 });
    pg.on('pageerror', e => errors.push('g85: ' + e.message.slice(0, 160)));
    await pg.goto(BASE + APP); await pg.waitForTimeout(1000);
    const r = await pg.evaluate(async (p) => {
      const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
      const q = s => document.querySelector(`[data-role="${s}"]`);
      const spoken = [];
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { if (u.text.trim()) spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 20); }, cancel() {} } });
      ed.loadProject(structuredClone(p)); await wait(300);
      if (ed.panelState.sidebar) ed.togglePanel('sidebar');
      const listInLeft = !ed.sidebar.querySelector('[data-role="tour-choice"]') && !!ed.sidebar.querySelector('[data-role="tour"] svg') && !ed.iconbar.querySelector('[data-role="tour"]');   // §95 入口は左ペイン下のスピーカー
      q('tour').click(); await wait(100);
      const dlg = q('tour-dialog')?.firstChild?.getBoundingClientRect();
      const dialog = { voiceOn: q('tour-dialog-voice').checked, autoOn: q('tour-dialog-auto').checked, inView: !!dlg && dlg.left >= 0 && dlg.right <= innerWidth };
      q('tour-dialog-voice').checked = false; q('tour-dialog-auto').checked = false;
      q('tour-play').click(); await wait(200);
      const bar = q('tourbar'), br = bar.getBoundingClientRect(), vr = ed.viewport.getBoundingClientRect();
      const inRight = !!ed.jsonPanel.querySelector('[data-role="tour-count"]');
      q('tour-next').click(); await wait(300);
      await wait(400);   // §95 吹き出しは箱を追って動く
      let nb = null; for (const g of ed.viewport.querySelectorAll('[data-kind="node"]')) if (g.dataset.id === ed.selection?.id) nb = g.getBoundingClientRect();
      const b2 = bar.getBoundingClientRect(), sp = q('tour-spot');
      const overlap = !!nb && !(b2.right <= nb.left || b2.left >= nb.right || b2.bottom <= nb.top || b2.top >= nb.bottom);
      const spot = sp && !sp.parentElement.hidden ? (() => { const r = sp.getBoundingClientRect(); return nb && r.left <= nb.left && r.right >= nb.right && r.top <= nb.top && r.bottom >= nb.bottom; })() : false;
      const layout = { listInLeft, inRight, barShown: !bar.hidden, barInMain: ed.main.contains(bar), overlap, spot, side: bar.dataset.side || '',
        b2L: b2.left, b2R: b2.right, b2T: b2.top, b2B: b2.bottom,
        barL: br.left, barR: br.right, barB: br.bottom, barT: br.top, vpL: vr.left, vpR: vr.right, vpB: vr.bottom, nodeB: nb?.bottom, sidebarClosed: ed.panelState.sidebar };
      const voiceOff = q('tour-voice').getAttribute('aria-pressed') === 'false' && spoken.length === 0;
      ed.tourDwellMs = () => 60;
      ed.tourGo(0); q('tour-auto').click(); await wait(600);
      const auto = { count: q('tour-count').textContent, label: q('tour-auto').textContent, on: ed.tourAuto };
      q('tour-voice').click(); await wait(100);
      const voice = { spoken: spoken.slice(), pressed: q('tour-voice').getAttribute('aria-pressed') };
      q('tour-close').click(); await wait(100);
      const closedNow = q('tourbar').hidden && !ed.main.classList.contains('de-touring');
      // §90 窓の既定（読み上げ・自動とも入）のまま ▶ 再生すると、1 歩目から読み上げる
      spoken.length = 0; ed.tourDwellMs = () => 60;
      q('tour').click(); await wait(100); q('tour-play').click(); await wait(250);
      const played = { voice: ed.tourVoice, auto: ed.tourAuto, first: spoken[0] || '' };
      ed.closeTour();
      return { layout, voiceOff, auto, voice, closed: closedNow, dialog, played };
    }, proj85);
    await pg.close();
    return r;
  };
  const pc = await run({ width: 1400, height: 900 });
  const L = pc.layout;
  ok('§95 ツアーの入口は左ペイン下のスピーカー（メニューには無い）。吹き出しは右ペインでなく図の欄の中に出る',
    L.listInLeft && !L.inRight && L.barShown && L.barInMain && L.b2L >= L.vpL && L.b2R <= L.vpR && L.b2B <= L.vpB + 1, JSON.stringify(L));
  ok('§95 指している箱は光る枠で囲まれ、吹き出しは箱の横に出て箱を隠さない', L.nodeB != null && !L.overlap && L.spot && !!L.side, JSON.stringify(L));
  ok('§85 「▶ 自動」で最後の歩まで進んで止まる', pc.auto.count === '3 / 3' && !pc.auto.on && /自動/.test(pc.auto.label), JSON.stringify(pc.auto));
  ok('§90 窓では読み上げ・自動とも既定で入。そのまま ▶ 再生すると 1 歩目から読む', pc.dialog.voiceOn && pc.dialog.autoOn && pc.dialog.inView && pc.played.voice && pc.played.auto && /まず全体/.test(pc.played.first), JSON.stringify([pc.dialog, pc.played]));
  ok('§85 読み上げを切って始めると読まない。🔈 で入れると、題と説明を読む', pc.voiceOff && pc.voice.pressed === 'true' && pc.voice.spoken.length === 1 && /B を見る/.test(pc.voice.spoken[0]), JSON.stringify(pc.voice));
  ok('§85 ✕ でバーが消える', pc.closed, JSON.stringify(pc));
  const ph = await run({ width: 390, height: 844 });
  ok('§90 携帯: 窓は画面の幅に収まり、▶ 再生で左ペインが閉じ、バーは画面の幅に収まる',
    ph.dialog.inView && ph.layout.sidebarClosed && ph.layout.b2L >= 0 && ph.layout.b2R <= 390 && !ph.layout.overlap && ph.layout.spot, JSON.stringify(ph.layout));
}

// ─── §129 ツアーの「⏸ 止める」は読み上げも自動送りも止める（読み直さない） ───
{
  const g129 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g129.on('pageerror', e => errors.push('g129: ' + e.message.slice(0, 160)));
  await g129.goto(BASE + APP); await g129.waitForTimeout(800);
  const r = await g129.evaluate(async () => {
    const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
    const q = s => document.querySelector(`[data-role="${s}"]`);
    // 本物に近い作り物: 読み終わるまで時間がかかり、cancel() で中断（onerror）になる
    const log = []; let cur = null;
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      getVoices: () => [],
      speak(u) { if (!u.text.trim()) return; log.push('speak:' + u.text.slice(0, 6)); cur = u; u._t = setTimeout(() => { if (cur === u) { cur = null; u.onend?.(); } }, 5000); },
      cancel() { log.push('cancel'); if (cur) { const u = cur; cur = null; clearTimeout(u._t); setTimeout(() => u.onerror?.({ error: 'interrupted' }), 5); } } } });
    ed.loadProject({ project: { id: 'P129', title: 'x', entry: 'v', tours: [{ id: 't', name: 't', steps: [
        { view: 'v', focus: 'A', note: 'いちばん目の歩の説明です' }, { view: 'v', focus: 'B', note: 'にばん目の歩の説明です' }] }] },
      graph: { nodes: [{ id: 'A', name: 'Alpha' }, { id: 'B', name: 'Beta' }], edges: [{ id: 'e', rel: 'flow', from: 'A', to: 'B' }] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'TB' }, nodes: [], edges: [] }] });
    await wait(200);
    ed.tourVoice = true; ed.tourAuto = true; ed.startTour('t'); await wait(250);
    const before = { label: q('tour-auto').textContent, speaks: log.filter(x => x.startsWith('speak')).length };
    const mark = log.length;
    q('tour-auto').click(); await wait(1200);
    const afterAuto = { label: q('tour-auto').textContent, auto: ed.tourAuto, i: ed.tour.i, after: log.slice(mark) };
    // 自動を切った状態で読み上げだけ（🔈 → 🔊）でも、読み上げ中は「⏸ 止める」で止まる
    q('tour-voice').click(); await wait(50); q('tour-voice').click(); await wait(250);
    const speakingLabel = q('tour-auto').textContent; const mark2 = log.length;
    q('tour-auto').click(); await wait(800);
    const afterVoice = { label: q('tour-auto').textContent, after: log.slice(mark2), auto: ed.tourAuto };
    ed.closeTour();
    return { before, afterAuto, speakingLabel, afterVoice };
  });
  ok('§129 tour: "⏸ 止める" while reading stops the voice and the auto advance, and does not read the step again',
    /止める/.test(r.before.label) && r.before.speaks === 1 && !r.afterAuto.auto && r.afterAuto.i === 0 && /自動/.test(r.afterAuto.label)
    && r.afterAuto.after.includes('cancel') && !r.afterAuto.after.some(x => x.startsWith('speak')), JSON.stringify(r));
  ok('§129 tour: with auto off, the button shows "⏸ 止める" while reading and stops the voice',
    /止める/.test(r.speakingLabel) && r.afterVoice.after.includes('cancel') && !r.afterVoice.after.some(x => x.startsWith('speak')) && /自動/.test(r.afterVoice.label) && !r.afterVoice.auto, JSON.stringify(r));
  await g129.close();
}

// ─── §95 ツアーの読み上げ: say を読む・無ければ説明を読みやすく整える ───────────────
{
  const g95 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g95.on('pageerror', e => errors.push('g95: ' + e.message.slice(0, 160)));
  await g95.goto(BASE + APP); await g95.waitForTimeout(800);
  const r = await g95.evaluate(async () => {
    const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
    const spoken = [];
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };   // 声を名指しできるよう、型を緩めた作り物
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      getVoices: () => [{ name: 'Plain', lang: 'ja-JP', localService: true }, { name: 'Microsoft Nanami Online (Natural)', lang: 'ja-JP', localService: false }, { name: 'Eng', lang: 'en-US' }],
      speak(u) { if (u.text.trim()) spoken.push({ text: u.text, voice: u.voice?.name }); setTimeout(() => u.onend && u.onend(), 10); }, cancel() {} } });
    ed.loadProject({ project: { id: 'P95', title: 'x', entry: 'v', tours: [{ id: 't', name: 't', steps: [
        { view: 'v', focus: 'A', note: 'pipeline.py（入口）→ solver_core.py / 本体', say: '' },
        { view: 'v', focus: 'B', note: '画面の説明', say: 'ビーの箱です。読み上げ用の文です。' }] }] },
      graph: { nodes: [{ id: 'A', name: 'モデル / Model' }, { id: 'B', name: 'Beta' }], edges: [{ id: 'e', rel: 'flow', from: 'A', to: 'B' }] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'TB' }, nodes: [], edges: [] }] });
    await wait(200);
    ed.tourVoice = true; ed.startTour('t'); await wait(200);
    const noteShown = document.querySelector('[data-role="tour-note"]').textContent;
    ed.tourGo(1); await wait(200);
    const dots = document.querySelectorAll('[data-role="tour-dots"] button').length;
    ed.closeTour();
    // §112 右の欄の説明にもツアーの説明（共用）と 🔊。読み上げはツアーと同じ整え方・同じ声
    const n0 = spoken.length;
    ed.select({ kind: 'node', id: ed.model.nodes.find(n => (n.entityId || n.id) === 'B').id }); await wait(150);
    const tourRow = document.querySelector('[data-role="desc-tour"]')?.textContent || '';
    const sp = document.querySelector('[data-role="desc-speak"]'); sp?.click(); await wait(150);
    // 箱の props.say があればそれが先（データ側の読み上げ文）
    ed.project.graph.nodes.find(x => x.id === 'B').props = { description: '説明', say: '箱の読み上げ文です。' };
    ed.select(null); ed.select({ kind: 'node', id: ed.model.nodes.find(n => (n.entityId || n.id) === 'B').id }); await wait(150);
    document.querySelector('[data-role="desc-speak"]')?.click(); await wait(150);
    const descSpoken = spoken.slice(n0);
    return { spoken, noteShown, dots, tourRow, hasSpeak: !!sp, descSpoken };
  });
  ok('§112 箱を選ぶと右の欄に、その箱を指すツアーの説明が出て、🔊 でツアーと同じ文・同じ声で読む。箱の props.say があればそれを読む',
    r.hasSpeak && /画面の説明/.test(r.tourRow) && r.descSpoken[0]?.text === 'ビーの箱です。読み上げ用の文です。' && r.descSpoken[0]?.voice === 'Microsoft Nanami Online (Natural)' && r.descSpoken[1]?.text === '箱の読み上げ文です。', JSON.stringify([r.tourRow, r.descSpoken]));
  ok('§95 読み上げは記号・拡張子・英語の併記を外して読む（画面の説明はそのまま）。自然な声を先に選ぶ',
    r.spoken[0]?.text === 'モデル。pipeline、入口から、solver core、本体' && r.spoken[0]?.voice === 'Microsoft Nanami Online (Natural)' && /pipeline\.py/.test(r.noteShown), JSON.stringify(r));
  ok('§95 歩に say があればそれを読む。進み具合の点は歩の数だけ', r.spoken[1]?.text === 'ビーの箱です。読み上げ用の文です。' && r.dots === 2, JSON.stringify(r));
  await g95.close();
}

// ─── §91 ペイン ⇄ 浮かぶパネル（▣）と STL の名前ラベル（引き出し線）───────────────────
{
  const g91 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g91.on('pageerror', e => errors.push('g91: ' + e.message.slice(0, 160)));
  await g91.goto(BASE + APP); await g91.waitForTimeout(1000);
  const href = ENGINE + '/verification/fixtures/cube_10mm.stl', href2 = ENGINE + '/verification/fixtures/open_box.stl';
  const r = await g91.evaluate(async ([href, href2]) => {
    const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
    const q = s => document.querySelector(s);
    localStorage.removeItem('de-float2'); localStorage.removeItem('de-float-pos4');   // §92 既定（図も STL もパネル）で確かめる
    const proj = { project: { id: 'P91', title: 'x', entry: 'v' },
      graph: { nodes: [{ id: 'parts', name: 'parts' }, { id: 'cube', name: 'cube_10mm.stl', props: { path: 'parts/cube_10mm.stl', href } },
        { id: 'obox', name: 'open_box.stl', props: { path: 'parts/open_box.stl', href: href2 } }],
        edges: [{ id: 'c1', rel: 'contains', from: 'parts', to: 'cube' }, { id: 'c2', rel: 'contains', from: 'parts', to: 'obox' }] },
      diagrams: [{ meta: { id: 'v', title: 'v' }, select: { rels: ['contains'] }, layout: { algorithm: 'tree', direction: 'TB' }, nodes: [], edges: [] }] };
    ed.loadProject(structuredClone(proj)); await wait(300);
    const before = ed.projectJSON();
    ed.applyFloat(); await wait(100);
    const diagram0 = { float: ed.body.classList.contains('de-float'), pressed: q('[data-role="toggle-float"]').getAttribute('aria-pressed'),
      head: getComputedStyle(q('[data-role="float-head-right"]')).display, radius: getComputedStyle(ed.jsonPanel).borderRadius,
      paper: getComputedStyle(ed.viewport).backgroundColor, bgImg: getComputedStyle(ed.viewport).backgroundImage, shadow: getComputedStyle(ed.jsonPanel).filter + ' ' + getComputedStyle(ed.jsonPanel).boxShadow, alpha: getComputedStyle(ed.jsonPanel).backgroundColor, blur: getComputedStyle(ed.jsonPanel).backdropFilter,
      grid: getComputedStyle(ed.viewport).getPropertyValue('--de-grid').trim(),
      node: getComputedStyle(document.querySelector('.de-viewport .de-node-shape')).filter };
    ed.body.classList.add('de-moving'); diagram0.gridMoving = getComputedStyle(ed.viewport).getPropertyValue('--de-grid').trim(); ed.body.classList.remove('de-moving');
    // ▣ でペインへ（図の欄が狭まる）、もう一度でパネルへ
    q('[data-role="toggle-float"]').click(); await wait(150);
    const mainW0 = ed.main.getBoundingClientRect().width, paneMode = !ed.body.classList.contains('de-float');
    q('[data-role="toggle-float"]').click(); await wait(150);
    diagram0.paneMode = paneMode;
    const jp = ed.jsonPanel, r0 = jp.getBoundingClientRect(), br = ed.body.getBoundingClientRect();
    const head = q('[data-role="float-head-right"]'), hr = head.getBoundingClientRect();
    const fire = (t, x, y, el) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
    fire('pointerdown', hr.left + 40, hr.top + 8, head); fire('pointermove', hr.left - 160, hr.top + 58, window); fire('pointerup', hr.left - 160, hr.top + 58, window);
    await wait(50);
    const r1 = jp.getBoundingClientRect();
    const panel = { float: ed.body.classList.contains('de-float'), pos: getComputedStyle(jp).position, mainW: ed.main.getBoundingClientRect().width, mainW0,
      head: getComputedStyle(head).display, inBody: r0.right <= br.right + 1 && r0.top >= br.top - 1,
      moved: Math.round(r1.left - r0.left) === -200 && Math.round(r1.top - r0.top) === 50, saved: JSON.parse(localStorage.getItem('de-float-pos4') || '{}').right };
    // §92 右のパネルの左の縁を左へ 80px 引くと 80px 広がる。左は MODEL と VIEWS が別の板
    const ew0 = jp.getBoundingClientRect(), edge = q('[data-role="float-edge-right"]'), er = edge.getBoundingClientRect();
    fire('pointerdown', er.left + 3, er.top + 100, edge); fire('pointermove', er.left - 77, er.top + 100, window); fire('pointerup', er.left - 77, er.top + 100, window);
    await wait(50);
    const ew1 = jp.getBoundingClientRect(), es = q('.de-entsec').getBoundingClientRect(), la = q('.de-lowarea').getBoundingClientRect();
    const edgeR = { wider: Math.round(ew1.width - ew0.width) === 80 && Math.round(ew1.right) === Math.round(ew0.right),
      saved: JSON.parse(localStorage.getItem('de-float-pos4') || '{}').right?.w === Math.round(ew1.width), split: getComputedStyle(q('.de-entsec')).backgroundColor === 'rgba(0, 0, 0, 0)' && la.height === 0 && es.height >= 0 };   // §97 左は透明な 1 枚・パレットは閉じている
    q('[data-role="float-head-right"] [data-role="float-min"]').click(); await wait(50);
    const minH = jp.getBoundingClientRect().height;
    q('[data-role="float-head-right"] [data-role="float-min"]').click(); await wait(50);
    const reH = jp.getBoundingClientRect().height;
    // STL の形は図の場面とは別に覚える。図の場面をペインにしても、STL は既定のパネル
    q('[data-role="toggle-float"]').click(); await wait(100);
    const diagramBack = !ed.body.classList.contains('de-float');
    localStorage.removeItem('de-float-pos4');   // パネルは既定の位置（左上・右）で
    if (ed.paneLayout?.rails?.left) ed.toggleRail('left');
    ed.entCollapsed = new Set(); ed.renderEntityTree(); await wait(100);
    q('.de-entrow[data-entity="cube"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    for (let i = 0; i < 40 && !ed.stlOpen?.scene; i++) await wait(100);
    q('.de-entrow[data-entity="obox"] [data-act="stl-add"]')?.click();
    for (let i = 0; i < 40 && (ed.stlOpen?.scene?.parts.length || 0) < 2; i++) await wait(100);
    await wait(200);
    const sc = ed.stlOpen.scene;
    const stlFloat = ed.body.classList.contains('de-float');
    const labels = [...document.querySelectorAll('[data-role="stl-labels"] g[data-part]')];
    const lab = labels.map(g => ({ id: g.dataset.part, text: g.querySelector('text').textContent, box: g.querySelector('rect.bg').getBoundingClientRect() }));
    const stage = ed.stlOpen.stage.getBoundingClientRect(), jr = ed.jsonPanel.getBoundingClientRect();
    // 名前の札は部品の画面上の外寸に重ならず、浮かぶパネルの下にも入らない
    const proj2 = (x, y, z) => { const v = new sc.T.Vector3(x, y, z).project(sc.camera); return { x: stage.left + (v.x + 1) / 2 * stage.width, y: stage.top + (1 - v.y) / 2 * stage.height }; };
    const b = sc.bounds(); let x1 = Infinity, x2 = -Infinity;
    for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) { const p = proj2(x, y, z); x1 = Math.min(x1, p.x); x2 = Math.max(x2, p.x); }
    const outside = lab.every(l => l.box.right <= x1 + 1 || l.box.left >= x2 - 1);
    const notUnderPanel = lab.every(l => l.box.right <= jr.left + 1);
    const pane = q('[data-stl="1"] [data-act="labels"]');
    const box = { checked: pane?.checked };
    pane.click(); await wait(80);
    const off = document.querySelectorAll('[data-role="stl-labels"] g[data-part]').length;
    ed.closeStl(); await wait(100);
    const afterStl = !ed.body.classList.contains('de-float');
    localStorage.setItem('de-float2', JSON.stringify({ diagram: false, stl: false })); localStorage.removeItem('de-float-pos4');
    return { diagram0, panel, edge: edgeR, minH, reH, diagramBack, stlFloat, lab: lab.map(l => l.text), outside, notUnderPanel, box, off, afterStl, same: before === ed.projectJSON() };
  }, [href, href2]);
  ok('§92 図の既定は浮かぶパネル（▣ が押されている・見出しが出る）。角は丸めず、右の窓は透明（§103）、地は白の無地（§166）。▣ でペインに戻せる',
    r.diagram0.float && r.diagram0.pressed === 'true' && r.diagram0.head === 'flex' && r.diagram0.radius === '0px'
      && r.diagram0.alpha === 'rgba(0, 0, 0, 0)' && !/blur/.test(r.diagram0.blur) && !/rgba\(20, 22, 26/.test(r.diagram0.shadow)   // §103 右の窓も左と同じく透明（影・ぼかしなし）
      && r.diagram0.bgImg === 'none' && r.diagram0.paper === 'rgb(255, 255, 255)' &&   // §166 地は白の無地（§98 の灰のグラデーションをやめた）
       r.diagram0.paneMode, JSON.stringify(r.diagram0));
  ok('§94/§110 図の地はグレーで方眼なし（箱を動かす間だけ方眼）。箱の影は近く薄い 1 段（§110 浮きを減らす）',
    r.diagram0.grid === 'transparent' && r.diagram0.gridMoving === '#cfd2d6' && (r.diagram0.node.match(/drop-shadow/g) || []).length === 1, JSON.stringify(r.diagram0));
  ok('§91 ▣ で浮かぶパネルになり、図は全幅に広がる。見出しを掴むと動き、位置を覚える',
    r.panel.float && r.panel.pos === 'absolute' && r.panel.mainW > r.panel.mainW0 + 200 && r.panel.head === 'flex' && r.panel.inBody && r.panel.moved
      && Number.isFinite(r.panel.saved?.x), JSON.stringify(r.panel));
  ok('§92 内側の縁をドラッグすると横幅が変わり、覚える。左は上下 2 枚の板（あいだに隙間）', r.edge.wider && r.edge.saved && r.edge.split, JSON.stringify(r.edge));
  ok('§91 ▾ でパネルを見出しだけにたたみ、もう一度で戻る', r.minH < 50 && r.reH > 200, JSON.stringify([r.minH, r.reH]));
  ok('§91 STL を開くと既定はパネル（図の場面をペインに戻しても）。閉じると図の形に戻る', r.diagramBack && r.stlFloat && r.afterStl, JSON.stringify(r));
  ok('§91 STL の部品に引き出し線つきの名前（.stl を除く）。札は模型の外で、浮かぶパネルの下に入らない',
    r.lab.slice().sort().join() === 'cube_10mm,open_box' && r.outside && r.notUnderPanel, JSON.stringify(r));
  ok('§91 右ペインの「名前ラベル」で消せる。開いても閉じても project は変わらない', r.box.checked && r.off === 0 && r.same, JSON.stringify(r.box));
  await g91.close();
}

// ─── §93 3D の見た目: 見せる／測る・単色＋強調色・分解スライダー ───────────────────
{
  const g93 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g93.on('pageerror', e => errors.push('g93: ' + e.message.slice(0, 160)));
  const f = n => encodeURIComponent(UP + ENGINE_REL + '/verification/fixtures/' + n);
  await g93.goto(`${BASE}${APP}?src=${f('cube_10mm.stl')}&src=${f('open_box.stl')}&explode=0.5`);
  await g93.waitForFunction(() => window.stlViewer?.parts?.length === 2, null, { timeout: 30000 }).catch(() => {});
  const r = await g93.evaluate(async () => {
    const v = window.stlViewer, wait = ms => new Promise(r => setTimeout(r, ms));
    const hex = p => '#' + p.material.color.getHexString();
    const o = { look: v.look, aces: v.renderer.toneMapping === v.T.ACESFilmicToneMapping, colors: v.parts.map(hex),
      explode: v.explode, slider: document.querySelector('[data-act="explode"]')?.value,
      asm: JSON.stringify(v.bounds()), shown: JSON.stringify(v.bounds({ shown: true })), pose: v.poseJSON() };
    // 木で選ぶと、その部品だけ強調色
    document.querySelectorAll('[data-role="stl-pane"] li[data-part]')[0]?.click(); await wait(50);
    o.sel = v.parts.map(hex);
    // 色分けに戻せる
    v.setColorMode('parts'); o.parts = v.parts.map(hex); v.setColorMode('mono');
    // 2 点距離を始めると測る＋組立に戻り、やめると見せるへ戻る
    v.setMeasuring(true); o.m = { look: v.look, explode: v.explode, shown: JSON.stringify(v.bounds({ shown: true })) };
    v.setMeasuring(false); o.back = v.look;
    // 測るの光は平ら（トーンマップなし）
    document.querySelector('[data-role="stl-look"] [data-look="measure"]')?.click(); await wait(50);
    o.measure = { look: v.look, aces: v.renderer.toneMapping === v.T.ACESFilmicToneMapping };
    return o;
  });
  ok('§93 3D の既定は「見せる」（ACES）。部品は単色で、読み込んだ直後はどれも強調しない',
    r.look === 'show' && r.aces && r.colors.every(c => c === '#eceae5'), JSON.stringify(r.colors));
  ok('§93 &explode=0.5 で分解して開く。外寸・配置は組立のまま、見えている枠だけ広がる',
    r.explode === 0.5 && r.slider === '50' && r.asm !== r.shown && /"pos":\[0,0,0\]/.test(r.pose), JSON.stringify({ asm: r.asm, shown: r.shown, s: r.slider, e: r.explode, pose: r.pose }));
  ok('§93 選んだ部品だけ強調色（#e0884a）。「部品ごとに色分け」で 8 色に戻る',
    r.sel.filter(c => c === '#e0884a').length === 1 && r.parts[0] === '#8fa7b8' && r.parts[1] === '#d39b6a', JSON.stringify([r.sel, r.parts]));
  ok('§93 計測の間は「測る」で組立の位置。やめると「見せる」へ戻る。測るボタンで平らな光',
    r.m.look === 'measure' && r.m.explode === 0 && r.m.shown === r.asm && r.back === 'show' && r.measure.look === 'measure' && !r.measure.aces, JSON.stringify([r.m, r.back, r.measure]));
  await g93.close();
}

// ─── §41 吹き出しの中の説明・内訳・パスの行分け ───────────────────────
// ホバーの吹き出し（§40）を実データで出す検査はリポジトリ側。ここでは架空の小さな図で行の分け方と出さない条件を固定する。
{
  const g40 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g40.on('pageerror', e => errors.push('g40: ' + e.message.slice(0, 160)));
  await g40.goto(BASE + APP);
  await g40.waitForTimeout(1200);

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

  // §41 吹き出しの中で、説明・内訳・パスが**別の行**として出ること（混ぜない）
  await g40.evaluate(() => window.diagramEditor.loadProject({
    project: { id: 'DGP-comp', title: 'comp', entry: 'v1' },
    graph: {
      nodes: [
        { id: 'tbl', name: 'table.csv', props: { path: 'data/table.csv', composition: '列 3: a, b, c / 12 行' } },
        { id: 'both', name: 'both.json', props: { path: 'data/both.json', description: '意図の説明', composition: 'キー 2: x, y' } },
      ],
    },
    diagrams: [{ meta: { id: 'v1', title: 'x' }, nodes: [], select: { roots: ['tbl', 'both'], depth: 0 }, layout: { algorithm: 'grid' } }],
  }));
  await g40.waitForTimeout(800);
  const rows = await g40.evaluate(async () => {
    const ed = window.diagramEditor;
    const out = {};
    for (const id of ['tbl', 'both']) {
      const c = ed.describeTarget('node', id);
      ed.showTip(c);
      const t = document.querySelector('.de-tip');
      out[id] = {
        head: t.querySelector('.de-tip-head')?.textContent || '',
        desc: t.querySelector('.de-tip-desc')?.textContent || '',
        comp: t.querySelector('.de-tip-comp')?.textContent || '',
        path: t.querySelector('.de-tip-path')?.textContent || '',
      };
      ed.hideTip();
    }
    return out;
  });
  ok('§72 吹き出しは「種別＋説明」だけ。説明の無い箱は「説明なし」と出し、内訳・パスは出さない（右ペインに残す）',
    rows.tbl.desc === '説明なし' && rows.tbl.comp === '' && rows.tbl.path === '' && rows.tbl.head !== '',
    JSON.stringify(rows.tbl));
  ok('§72 説明のある箱は説明だけを出す（内訳・パスは右ペインだけ）',
    rows.both.desc === '意図の説明' && rows.both.comp === '' && rows.both.path === '',
    JSON.stringify(rows.both));

  // §72 AI への説明依頼文: 対象・パス:行・前後の箱・返し方が入り、改行入りのラベルでも 1 行に収まる
  await g40.evaluate(() => window.diagramEditor.loadProject({
    project: { id: 'DGP-ask', title: 'ask', entry: 'v1' },
    graph: {
      nodes: [
        { id: 'a', name: 'A', props: { path: 'src/a.py', line: 12 } },
        { id: 'b', name: 'B', props: { path: 'src/b.py', line: 3, description: '人の説明', descriptionSource: 'human' } },
        { id: 'c', name: 'C', props: { path: 'src/c.py' } },
      ],
      edges: [{ id: 'r1', from: 'a', to: 'b' }, { id: 'r2', from: 'b', to: 'c' }],
    },
    diagrams: [{ meta: { id: 'v1', title: 'x' }, nodes: [
      { id: 'a', entityId: 'a', label: '前の\n箱', x: 40, y: 40, w: 160, h: 60 },
      { id: 'b', entityId: 'b', label: 'B', x: 260, y: 40, w: 160, h: 60 },
      { id: 'c', entityId: 'c', label: 'C', x: 480, y: 40, w: 160, h: 60 },
    ], edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'b', to: 'c' }] }],
  }));
  await g40.waitForTimeout(700);
  const ask = await g40.evaluate(() => {
    const ed = window.diagramEditor;
    const b = ed.model.nodes.find(n => n.id === 'b');
    ed.select({ kind: 'node', id: 'b' });
    return {
      text: ed.describeRequestText([b]),
      und: ed.undescribedNodes().map(n => n.id).sort(),
      btn: !!document.querySelector('[data-role="desc-ask"]'),
      all: !!document.querySelector('[data-role="desc-ask-all"]'),
    };
  });
  ok('§72 依頼文に パス:行・前後の箱・今の説明・返し方（set-props / descriptionSource:"ai"）が入る',
    ask.text.includes('src/b.py:3') && ask.text.includes('前の 箱') && !ask.text.includes('前の\n箱') && ask.text.includes('C')
      && ask.text.includes('人の説明') && ask.text.includes('set-props') && ask.text.includes('"descriptionSource": "ai"'),
    ask.text.slice(0, 600));
  ok('§72 図ごとの一括依頼は説明の無い箱だけを集める・右ペインと VIEWS にボタンがある',
    JSON.stringify(ask.und) === '["a","c"]' && ask.btn && ask.all, JSON.stringify(ask));

  // 何も足せない箱では出さない（説明もパスも無い手置きのノード）
  await g40.evaluate(() => window.diagramEditor.loadProject({
    project: { id: 'DGP-tip', title: 'tip', entry: 'v1' },
    diagrams: [{ meta: { id: 'v1', title: 'x' }, nodes: [{ id: 'bare', label: 'BARE', x: 60, y: 60, w: 200, h: 80, type: 'block' }], edges: [] }],
  }));
  await g40.waitForTimeout(700);
  const barePt = await g40.evaluate(() => {
    const g = document.querySelector('[data-kind="node"][data-id="bare"]');
    const b = g.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  await g40.mouse.move(barePt.x - 30, barePt.y - 30);
  await g40.mouse.move(barePt.x, barePt.y);
  await g40.waitForTimeout(500);
  const bareTip = await readTip();
  ok('§72 説明の無い手置きの箱でも、種別と「説明なし」の吹き出しを出す（説明が足りない箱が見えるように）',
    bareTip.shown === true && bareTip.desc === '説明なし' && bareTip.path === '', JSON.stringify(bareTip));
  await g40.close();
}

// ─── §49 Palette をノードとコネクタに分け、線も「選ぶ → クリック」で引く ─────────────
// ユーザー:「Palette からコネクタを選ぶにはどうすれば？」— 線はポートの小さな ○ からドラッグするしかなかった。
{
  const g49 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g49.on('pageerror', e => errors.push('g49: ' + e.message.slice(0, 160)));
  await g49.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await g49.waitForTimeout(2800);
  await g49.evaluate(() => {
    const ed = window.diagramEditor;
    ed.addDiagram(); if (ed.locked) ed.toggleLock();
    ed.setPaletteMode('system');   // §59 意味の種類（流れ・依存…）は System モードに並ぶ
    ed.addNode('block', { x: 160, y: 160 }); ed.addNode('block', { x: 520, y: 160 }); ed.addNode('block', { x: 340, y: 420 });
    ed.select(null); ed.renderer.update(ed.model);
  });
  // 人と同じ入口: アイコンバーの ＋（ノード追加・パレット）。左ペインは既定で畳んであるので、これが開くこと
  await g49.locator('.de-iconbar button[title*="パレット"]').first().click();
  await g49.waitForTimeout(300);
  ok('§49 アイコンバーの ＋ で、畳んである左ペインごと Palette が開く（以前は畳んだままタブだけ切り替わり、押しても何も見えなかった）',
    await g49.locator('.de-edge-palette button[data-preset="flow"]').isVisible());
  // 箱の画面座標は**ペインを開いた後で**取る（開くとキャンバスがずれ、先に取った座標は左ペインに当たる）
  const centers = await g49.evaluate(() => {
    const ed = window.diagramEditor, r = ed.renderer, s = r.svg.getBoundingClientRect();
    const at = (lx, ly) => ({ x: s.left + r.view.x + lx * r.view.k, y: s.top + r.view.y + ly * r.view.k });
    const pts = ed.model.nodes.map(n => ({ id: n.id, ...at(n.x + n.w / 2, n.y + n.h / 2) }));
    // 箱の無い場所: A の真下・C の高さ（論理座標で決める＝画面の外や左ペインに当たらない）
    const a0 = ed.model.nodes[0], c0 = ed.model.nodes[2];
    pts.push({ id: null, ...at(a0.x + a0.w / 2, c0.y + c0.h / 2) });
    return pts;
  });
  const pal = await g49.evaluate(() => ({
    heads: [...document.querySelectorAll('.de-tabpane[data-tab="palette"] .de-palpart:not([hidden]) h3')].map(h => h.textContent),
    edgeBtns: [...document.querySelectorAll('.de-edge-palette button')].map(b => b.dataset.preset),
  }));
  ok('§49/§59 Palette（System）は「System parts」と「Connector」に分かれ、コネクタは preset の語彙を全部並べる',
    pal.heads.join() === 'System parts,Connector' && pal.edgeBtns.length === 10
    && pal.edgeBtns.includes('dependency') && pal.edgeBtns.includes('composition'), JSON.stringify(pal));
  await g49.click('.de-edge-palette button[data-preset="dependency"]');
  const [A, B, C, EMPTY] = centers;
  await g49.mouse.click(A.x, A.y); await g49.waitForTimeout(100);
  const mid = await g49.evaluate(() => ({ src: window.diagramEditor.edgeSource, status: document.querySelector('.de-status')?.textContent || '' }));
  await g49.mouse.click(B.x, B.y); await g49.waitForTimeout(150);
  const e1 = await g49.evaluate(() => { const ed = window.diagramEditor; const e = ed.model.edges.at(-1); return { n: ed.model.edges.length, e, armed: ed.armedEdge }; });
  ok('§49 コネクタを選び、元の箱 → 先の箱とクリックすると、その種類の線が引ける（依存＝白抜き矢印・破線）',
    mid.src === A.id && /つなぐ先/.test(mid.status) && e1.n === 1 && e1.e.from === A.id && e1.e.to === B.id
    && e1.e.preset === 'dependency' && e1.e.arrowEnd === 'arrow-open' && e1.e.line === 'dashed', JSON.stringify({ mid, e1 }));
  // §56 で仕様変更: 1 本引いたら選択は外れる（選んだままだと箱をつかんでも動かせなかった）
  ok('§49/§56 1 本引いたらコネクタの選択は外れ、普通の操作に戻る（ボタンの強調も消える）',
    e1.armed === null && await g49.evaluate(() => document.querySelectorAll('.de-edge-palette button.armed').length === 0));
  // 元を選んだあと空白をクリック → 取り消し（線は増えない）
  await g49.click('.de-edge-palette button[data-preset="dependency"]');
  await g49.mouse.click(B.x, B.y); await g49.mouse.click(EMPTY.x, EMPTY.y); await g49.waitForTimeout(100);
  const cancel = await g49.evaluate(() => ({ src: window.diagramEditor.edgeSource, n: window.diagramEditor.model.edges.length }));
  await g49.mouse.click(B.x, B.y); await g49.mouse.click(C.x, C.y); await g49.waitForTimeout(100);
  const n2 = await g49.evaluate(() => window.diagramEditor.model.edges.length);
  // §56 線をつないだ後でも箱はドラッグで動く／コネクタを選んでいる途中でも、箱をドラッグすれば移動になる
  const ax0 = await g49.evaluate(() => window.diagramEditor.model.nodes[0].y);
  await g49.mouse.move(A.x, A.y); await g49.mouse.down(); await g49.mouse.move(A.x, A.y + 80, { steps: 8 }); await g49.mouse.up(); await g49.waitForTimeout(100);
  const ax1 = await g49.evaluate(() => window.diagramEditor.model.nodes[0].y);
  await g49.click('.de-edge-palette button[data-preset="flow"]');
  await g49.mouse.move(A.x, A.y + 80); await g49.mouse.down(); await g49.mouse.move(A.x, A.y + 160, { steps: 8 }); await g49.mouse.up(); await g49.waitForTimeout(100);
  const ax2 = await g49.evaluate(() => ({ y: window.diagramEditor.model.nodes[0].y, src: window.diagramEditor.edgeSource, edges: window.diagramEditor.model.edges.length }));
  ok('§56 線をつないだ後も箱はドラッグで動く。コネクタを選んでいる途中でも、箱をドラッグすれば移動（線の元にはしない）',
    ax1 > ax0 + 40 && ax2.y > ax1 + 40 && ax2.src === null && ax2.edges === n2, JSON.stringify({ ax0, ax1, ax2 }));
  ok('§49 元を選んだあと空白をクリックすると取り消し、そのあと別の 2 箱をつなげる', cancel.src === null && cancel.n === 1 && n2 === 2, JSON.stringify({ cancel, n2 }));
  await g49.keyboard.press('Escape');
  const esc = await g49.evaluate(() => ({ armed: window.diagramEditor.armedEdge, lit: document.querySelectorAll('.de-edge-palette button.armed').length }));
  ok('§49 Esc でコネクタの選択が外れる（ボタンの強調も消える）', esc.armed === null && esc.lit === 0, JSON.stringify(esc));
  // ロック中は引けない（黙って無視せず理由を言う）
  await g49.evaluate(() => { const ed = window.diagramEditor; ed.toggleLock(); });
  await g49.click('.de-edge-palette button[data-preset="flow"]');
  await g49.mouse.click(A.x, A.y); await g49.waitForTimeout(100);
  const locked = await g49.evaluate(() => ({ n: window.diagramEditor.model.edges.length, armed: window.diagramEditor.armedEdge, status: document.querySelector('.de-status')?.textContent || '' }));
  ok('§49 ロック中にコネクタで引こうとすると、引かずに解除方法を言う', locked.n === 2 && locked.armed === null && /ロック中は線を引けません/.test(locked.status), JSON.stringify(locked));
  await g49.close();
}

// ─── §50 置いた箱を自由に動かす・Shift＋ドラッグで線 ─────────────────────────────
// ユーザー:「パレットから Block を配置して自由に動かしたい／Shift を押すとコネクタをつなげたい」。
// 実測: 白紙の図がロックされたまま始まり、置くことも動かすこともできなかった（ロックは全体で共通）。
{
  const g50 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g50.on('pageerror', e => errors.push('g50: ' + e.message.slice(0, 160)));
  await g50.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await g50.waitForTimeout(2800);
  const st = await g50.evaluate(() => { const ed = window.diagramEditor; ed.addDiagram(); ed.setPaletteMode('system');
    return { locked: ed.locked, canEdit: ed.canEditGeometry, stored: localStorage.getItem('de-locked') }; });
  ok('§50 ＋ で作った白紙の図はロックを外した状態で始まる（描くための図）。「普段はロック」の保存設定は変えない',
    st.locked === false && st.canEdit === true && st.stored === null, JSON.stringify(st));
  await g50.locator('.de-iconbar button[title*="パレット"]').first().click();
  await g50.waitForTimeout(300);
  const vp = await g50.evaluate(() => { const r = document.querySelector('.de-viewport').getBoundingClientRect(); return { x: r.left + r.width * 0.35, y: r.top + r.height * 0.4, w: r.width, h: r.height }; });
  const dropAt = async (label, x, y) => {
    // §53 Palette はアイコンだけ（名前は title）なので、名前ではなく図形の種類で探す
    const bb = await g50.locator(`.de-palette:not(.de-edge-palette) button[data-type="${label.toLowerCase()}"]`).first().boundingBox();
    await g50.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await g50.mouse.down();
    await g50.mouse.move(x, y, { steps: 10 }); await g50.mouse.up(); await g50.waitForTimeout(150);
  };
  await dropAt('Block', vp.x, vp.y);
  await dropAt('Block', vp.x + 320, vp.y);
  const placed = await g50.evaluate(() => { const ed = window.diagramEditor;
    return { n: ed.model.nodes.length, ghost: !!document.querySelector('.de-drag-ghost'), armed: ed.armedType,
      a: ed.model.nodes[0] && { x: ed.model.nodes[0].x, w: ed.model.nodes[0].w }, b: ed.model.nodes[1] && { x: ed.model.nodes[1].x } }; });
  ok('§50 パレットの Block をキャンバスへドラッグ＆ドロップで置ける（落とした位置に置かれ、札は消え、置きっぱなしの武装も残らない）',
    placed.n === 2 && !placed.ghost && placed.armed === null && placed.b.x - placed.a.x > 200, JSON.stringify(placed));
  // 箱の中心（画面座標）
  const C = await g50.evaluate(() => { const ed = window.diagramEditor, r = ed.renderer, s = r.svg.getBoundingClientRect();
    return ed.model.nodes.map(n => ({ x: s.left + r.view.x + (n.x + n.w / 2) * r.view.k, y: s.top + r.view.y + (n.y + n.h / 2) * r.view.k, nx: n.x, ny: n.y })); });
  // 普通のドラッグ＝移動
  await g50.mouse.move(C[0].x, C[0].y); await g50.mouse.down(); await g50.mouse.move(C[0].x, C[0].y + 120, { steps: 8 }); await g50.mouse.up();
  await g50.waitForTimeout(150);
  const moved = await g50.evaluate(() => { const n = window.diagramEditor.model.nodes[0]; return { x: n.x, y: n.y }; });
  ok('§50 置いた箱はドラッグで自由に動く', moved.y > C[0].ny + 60 && Math.abs(moved.x - C[0].nx) < 25, JSON.stringify({ before: C[0], moved }));
  // Shift＋ドラッグ＝線（動かさない）
  const C2 = await g50.evaluate(() => { const ed = window.diagramEditor, r = ed.renderer, s = r.svg.getBoundingClientRect();
    return ed.model.nodes.map(n => ({ x: s.left + r.view.x + (n.x + n.w / 2) * r.view.k, y: s.top + r.view.y + (n.y + n.h / 2) * r.view.k, nx: n.x, ny: n.y })); });
  await g50.keyboard.down('Shift');
  await g50.mouse.move(C2[0].x, C2[0].y); await g50.mouse.down(); await g50.mouse.move(C2[1].x, C2[1].y, { steps: 10 }); await g50.mouse.up();
  await g50.keyboard.up('Shift'); await g50.waitForTimeout(150);
  const e1 = await g50.evaluate(() => { const ed = window.diagramEditor; const n = ed.model.nodes[0];
    return { edges: ed.model.edges.map(e => ({ from: e.from, to: e.to, preset: e.preset })), a: { x: n.x, y: n.y }, ghost: !!document.querySelector('.de-ghost') }; });
  ok('§50 Shift＋ドラッグで箱から箱へ線が引ける（箱は動かない。種類は既定の「流れ」）',
    e1.edges.length === 1 && e1.edges[0].from === 'n1' && e1.edges[0].to === 'n2' && e1.edges[0].preset === 'flow'
    && e1.a.x === C2[0].nx && e1.a.y === C2[0].ny && !e1.ghost, JSON.stringify(e1));
  // コネクタで種類を選んでいれば、Shift＋ドラッグもその種類で引く
  await g50.click('.de-edge-palette button[data-preset="composition"]');
  await g50.keyboard.down('Shift');
  await g50.mouse.move(C2[1].x, C2[1].y); await g50.mouse.down(); await g50.mouse.move(C2[0].x, C2[0].y, { steps: 10 }); await g50.mouse.up();
  await g50.keyboard.up('Shift'); await g50.waitForTimeout(150);
  const e2 = await g50.evaluate(() => window.diagramEditor.model.edges.at(-1));
  ok('§50 コネクタで種類を選んでいれば、Shift＋ドラッグもその種類で引く（全体–部分＝◆）',
    e2.preset === 'composition' && e2.arrowStart === 'diamond' && e2.from === 'n2' && e2.to === 'n1', JSON.stringify(e2));
  await g50.close();
}

// ─── §51 真円のノードと曲線のコネクタ ─────────────────────────────────
{
  const g51 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g51.on('pageerror', e => errors.push('g51: ' + e.message.slice(0, 160)));
  await g51.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await g51.waitForTimeout(2800);
  await g51.evaluate(() => window.diagramEditor.addDiagram());
  await g51.locator('.de-iconbar button[title*="パレット"]').first().click();
  await g51.waitForTimeout(300);
  const vp = await g51.evaluate(() => { const r = document.querySelector('.de-viewport').getBoundingClientRect(); return { x: r.left + r.width * 0.35, y: r.top + r.height * 0.3 }; });
  const drop = async (label, x, y) => {
    // §52 で表示名が日本語（円）になったので、名前ではなく図形の種類で探す
    const bb = await g51.locator(`.de-palette:not(.de-edge-palette) button[data-type="${label}"]`).first().boundingBox();
    await g51.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await g51.mouse.down();
    await g51.mouse.move(x, y, { steps: 10 }); await g51.mouse.up(); await g51.waitForTimeout(150);
  };
  await drop('circle', vp.x, vp.y);
  await drop('circle', vp.x + 60, vp.y + 320);
  const circ = await g51.evaluate(() => {
    const ed = window.diagramEditor, n = ed.model.nodes[0];
    const c = document.querySelector(`g[data-id="${n.id}"] circle.de-node-shape`);
    return { type: n.type, w: n.w, h: n.h, r: c && Number(c.getAttribute('r')), warn: document.querySelector('.de-status')?.textContent || '' };
  });
  ok('§51 Palette の Circle で真円のノードが置ける（幅＝高さ・SVG の circle で半径＝幅/2）',
    circ.type === 'circle' && circ.w === circ.h && circ.r === circ.w / 2 && !/未知の type/.test(circ.warn), JSON.stringify(circ));
  // 曲線コネクタ: 縦に並んだ 2 つの円をつなぐ → 縦 S（制御点が上下）
  const C = await g51.evaluate(() => { const ed = window.diagramEditor, r = ed.renderer, s = r.svg.getBoundingClientRect();
    return ed.model.nodes.map(n => ({ x: s.left + r.view.x + (n.x + n.w / 2) * r.view.k, y: s.top + r.view.y + (n.y + n.h / 2) * r.view.k })); });
  // §55 曲線は「経路」のアイコンで選ぶ（種類は流れのまま）
  await g51.click('.de-route-palette button[data-route="curve"]');
  await g51.mouse.click(C[0].x, C[0].y); await g51.mouse.click(C[1].x, C[1].y); await g51.waitForTimeout(150);
  const cv = await g51.evaluate(() => {
    const ed = window.diagramEditor, e = ed.model.edges.at(-1);
    const path = document.querySelector(`g[data-id="${e.id}"] path.de-edge`)?.getAttribute('d') || '';
    const m = path.match(/^M([\d.-]+),([\d.-]+) C([\d.-]+),([\d.-]+) ([\d.-]+),([\d.-]+) ([\d.-]+),([\d.-]+)$/);
    return { kind: e.kind, preset: e.preset, arrowEnd: e.arrowEnd, path, verticalS: !!m && Number(m[1]) === Number(m[3]) && Number(m[7]) === Number(m[5]) };
  });
  ok('§51/§59 「曲線」コネクタで引くと経路が曲線（kind:curve・Basic の素の線＝preset なし・矢印）になり、縦に並んだ箱どうしは縦向きの S で結ぶ',
    cv.kind === 'curve' && cv.preset === undefined && cv.arrowEnd === 'arrow' && / C/.test(cv.path) && cv.verticalS, JSON.stringify(cv));
  await g51.close();
}

// ─── §52 基本図形と書式パネル（PowerPoint の「図形」「図形の書式」に当たるもの）─────────────
// ユーザー:「まずは普通の図形を使ったダイアグラムがしっかり描けることが必要」。
{
  const g52 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g52.on('pageerror', e => errors.push('g52: ' + e.message.slice(0, 160)));
  await g52.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await g52.waitForTimeout(2800);
  await g52.evaluate(() => window.diagramEditor.addDiagram());
  await g52.locator('.de-iconbar button[title*="パレット"]').first().click();
  await g52.waitForTimeout(300);
  const pal = await g52.evaluate(() => ({
    heads: [...document.querySelectorAll('.de-palpart:not([hidden]) h3')].map(h => h.textContent),
    first: [...document.querySelectorAll('.de-palpart:not([hidden]) .de-palette button[data-type]')].slice(0, 7).map(b => b.dataset.type),
  }));
  ok('§52/§59 Palette は既定で Basic: 先頭は「Shapes」（四角・角丸・円・楕円・ひし形・三角・テキスト）、次に Connector',
    pal.heads[0] === 'Shapes' && pal.heads[1] === 'Connector'
    && JSON.stringify(pal.first) === JSON.stringify(['rect', 'rounded', 'circle', 'ellipse', 'diamond', 'triangle', 'text']), JSON.stringify(pal));
  const shapes = await g52.evaluate(() => {
    const ed = window.diagramEditor;
    const types = ['rect', 'rounded', 'circle', 'ellipse', 'diamond', 'triangle', 'text'];
    types.forEach((t, i) => ed.addNode(t, { x: 120 + (i % 4) * 200, y: 120 + Math.floor(i / 4) * 200 }));
    ed.renderer.update(ed.model);
    const tag = (id) => { const g = document.querySelector(`g[data-id="${id}"]`); const sh = g?.querySelector('.de-node-shape, .de-text-shape'); return sh ? `${sh.tagName}${sh.getAttribute('rx') ? ':rx' + sh.getAttribute('rx') : ''}` : null; };
    return { out: ed.model.nodes.map(n => ({ t: n.type, label: n.label, shape: tag(n.id) })), warn: document.querySelector('.de-status')?.textContent || '' };
  });
  const by = Object.fromEntries(shapes.out.map(x => [x.t, x]));
  ok('§52 基本図形はそれぞれの形で描かれる（四角=角なし・角丸・円・楕円・ひし形・三角・枠なしテキスト）。図形は文字なしで置き、テキストだけ「テキスト」',
    by.rect?.shape === 'rect:rx0' && /^rect:rx(?!0)/.test(by.rounded?.shape || '') && by.circle?.shape === 'circle' && /^ellipse/.test(by.ellipse?.shape || '')
    && by.diamond?.shape === 'path' && by.triangle?.shape === 'path' && by.text?.shape === 'rect'
    && by.rect.label === '' && by.text.label === 'Text' && !/未知の type/.test(shapes.warn), JSON.stringify(shapes.out));
  // 書式パネル: 四角を選ぶ → 先頭が「書式」で、開いている
  await g52.evaluate(() => { const ed = window.diagramEditor; ed.select({ kind: 'node', id: ed.model.nodes[0].id }); });
  await g52.waitForTimeout(200);
  const secs = await g52.evaluate(() => [...document.querySelectorAll('.de-inspsec-head')].map(h => ({ t: h.textContent.replace(/^[▸▾]/, ''), open: h.textContent.startsWith('▾') })));
  ok('§52 描く図で箱を選ぶと、Inspector の先頭は開いた「書式」。要約（エンティティ等）は末尾の「情報」へ',
    secs[0]?.t === 'Format' && secs[0]?.open && secs.at(-1)?.t === 'Info' && secs.some(x => x.t === '3D & Icon'), JSON.stringify(secs));
  // 書式の値が**画面に出る**こと（CSS のクラス指定に負けない）
  const look = await g52.evaluate(() => {
    const ed = window.diagramEditor, n = ed.model.nodes[0];
    ed.select(null);   // 選択中は選択の青枠が線の色より優先される（正しい）。書式そのものを見るため外す
    n.label = '見出し';
    n.style = { fill: '#ffcc00', stroke: '#cc0000', strokeWidth: 3, textColor: '#0000ff', fontSize: 24, bold: true };
    ed.renderer.update(ed.model);
    const g = document.querySelector(`g[data-id="${n.id}"]`), sh = g.querySelector('.de-node-shape'), t = g.querySelector('.de-node-label');
    const cs = getComputedStyle(sh), ct = getComputedStyle(t);
    return { fill: cs.fill, stroke: cs.stroke, sw: cs.strokeWidth, tfill: ct.fill, fs: ct.fontSize, fw: ct.fontWeight };
  });
  ok('§52 書式の塗り・線の色・太さ・文字の色・サイズ・太字が、計算後のスタイルとして実際に効く（属性だと CSS に負けて出なかった）',
    look.fill === 'rgb(255, 204, 0)' && look.stroke === 'rgb(204, 0, 0)' && look.sw === '3px'
    && look.tfill === 'rgb(0, 0, 255)' && look.fs === '24px' && Number(look.fw) >= 700, JSON.stringify(look));
  // 3D: 円は円柱（CylinderGeometry）、四角は箱
  await g52.evaluate(() => window.diagramEditor.setProjection('webgl'));
  await g52.waitForTimeout(1500);
  const geo = await g52.evaluate(() => {
    const ed = window.diagramEditor, r = ed.renderer, kinds = {};
    r.root?.traverse(o => { if (o.isMesh && o.userData.nodeId) { const n = ed.model.nodes.find(x => x.id === o.userData.nodeId); if (n) kinds[n.type] = o.geometry.type; } });
    return kinds;
  });
  ok('§52 3D では基本図形がその形の柱になる（円・楕円→円柱、ひし形→四角柱、三角→三角柱、四角→箱）',
    geo.circle === 'CylinderGeometry' && geo.ellipse === 'CylinderGeometry' && geo.diamond === 'CylinderGeometry'
    && geo.triangle === 'CylinderGeometry' && geo.rect === 'BoxGeometry', JSON.stringify(geo));
  await g52.close();
}

// ─── §53 サイズ変更ハンドル・複数選択・アイコンだけの Palette ─────────────────────
{
  const g53 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g53.on('pageerror', e => errors.push('g53: ' + e.message.slice(0, 160)));
  await g53.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await g53.waitForTimeout(2800);
  await g53.evaluate(() => { const ed = window.diagramEditor; ed.addDiagram();
    ed.addNode('rect', { x: 140, y: 160 }); ed.addNode('circle', { x: 340, y: 160 }); ed.addNode('rounded', { x: 540, y: 160 }); ed.select(null); });
  // ⚠ 右ペインの下に隠れない範囲に置く（右端に置くと Ctrl＋クリックが Inspector のボタンに当たる）
  await g53.locator('.de-iconbar button[title*="パレット"]').first().click();
  await g53.waitForTimeout(300);
  const pal = await g53.evaluate(() => [...document.querySelectorAll('.de-palette button')].map(b => ({ text: b.textContent.replace(/[─━┄⋯▶▷△◆◇●╭]/g, '').trim(), title: b.title })));
  ok('§53 Palette のボタンは文字なし（アイコン・線の形だけ）で、名前はホバー（title）に出る',
    pal.length >= 20 && pal.every(b => b.text === '' && b.title), JSON.stringify(pal.slice(0, 3)));
  const P = async () => g53.evaluate(() => { const ed = window.diagramEditor, r = ed.renderer, s = r.svg.getBoundingClientRect();
    const at = (lx, ly) => ({ x: s.left + r.view.x + lx * r.view.k, y: s.top + r.view.y + ly * r.view.k });
    return { nodes: ed.model.nodes.map(n => ({ id: n.id, ...at(n.x + n.w / 2, n.y + n.h / 2), se: at(n.x + n.w, n.y + n.h), e: at(n.x + n.w, n.y + n.h / 2), m: { x: n.x, y: n.y, w: n.w, h: n.h } })), empty: at(60, 100), far: at(700, 330) }; });
  let L = await P();
  // サイズ変更: 四角を選ぶ → 8 個のハンドル → 右下を引く
  await g53.mouse.click(L.nodes[0].x, L.nodes[0].y); await g53.waitForTimeout(100);
  const nh = await g53.evaluate(() => document.querySelectorAll('#de-rs-handles .de-rs-handle').length);
  await g53.mouse.move(L.nodes[0].se.x, L.nodes[0].se.y); await g53.mouse.down();
  await g53.mouse.move(L.nodes[0].se.x + 80, L.nodes[0].se.y + 40, { steps: 8 }); await g53.mouse.up(); await g53.waitForTimeout(150);
  const r1 = await g53.evaluate(() => { const n = window.diagramEditor.model.nodes[0]; return { x: n.x, y: n.y, w: n.w, h: n.h, handles: document.querySelectorAll('#de-rs-handles .de-rs-handle').length }; });
  ok('§53 選んだ箱には 8 方向のハンドルが出て、右下を引くと左上を固定したまま大きくなる（離した後もハンドルは残る）',
    nh === 8 && r1.w > L.nodes[0].m.w + 50 && r1.h > L.nodes[0].m.h + 20 && r1.x === L.nodes[0].m.x && r1.y === L.nodes[0].m.y && r1.handles === 8,
    JSON.stringify({ nh, before: L.nodes[0].m, after: r1 }));
  // 円は右辺だけ引いても真円のまま
  L = await P();
  await g53.mouse.click(L.nodes[1].x, L.nodes[1].y); await g53.waitForTimeout(100);
  await g53.mouse.move(L.nodes[1].e.x, L.nodes[1].e.y); await g53.mouse.down();
  await g53.mouse.move(L.nodes[1].e.x + 60, L.nodes[1].e.y, { steps: 6 }); await g53.mouse.up(); await g53.waitForTimeout(150);
  const c1 = await g53.evaluate(() => { const n = window.diagramEditor.model.nodes[1]; return { w: n.w, h: n.h }; });
  ok('§53 円は辺を 1 つ引いても真円のまま大きくなる（幅＝高さ）', c1.w === c1.h && c1.w > 120, JSON.stringify(c1));
  // 複数選択: Ctrl＋クリック ×2
  L = await P();
  await g53.mouse.click(L.nodes[0].x, L.nodes[0].y);
  await g53.keyboard.down('Control'); await g53.mouse.click(L.nodes[2].x, L.nodes[2].y); await g53.keyboard.up('Control');
  await g53.waitForTimeout(150);
  const m1 = await g53.evaluate(() => ({ multi: window.diagramEditor.multi, marked: document.querySelectorAll('.de-selected').length,
    count: document.querySelector('[data-role="multi-count"]')?.textContent || '', handles: document.querySelectorAll('#de-rs-handles .de-rs-handle').length }));
  ok('§53 Ctrl＋クリックで複数選択（全員に選択の印・Inspector に「2 個を選択中」・サイズ変更ハンドルは出さない）',
    m1.multi?.length === 2 && m1.marked === 2 && /2 selected/.test(m1.count) && m1.handles === 0, JSON.stringify(m1));
  // まとめて移動
  const before = await g53.evaluate(() => window.diagramEditor.model.nodes.map(n => ({ x: n.x, y: n.y })));
  await g53.mouse.move(L.nodes[2].x, L.nodes[2].y); await g53.mouse.down(); await g53.mouse.move(L.nodes[2].x, L.nodes[2].y + 100, { steps: 8 }); await g53.mouse.up();
  await g53.waitForTimeout(150);
  const after = await g53.evaluate(() => ({ pos: window.diagramEditor.model.nodes.map(n => ({ x: n.x, y: n.y })), multi: window.diagramEditor.multi?.length }));
  ok('§53 複数選択の 1 個を掴むと全員が同じだけ動き、選択は保たれる（選んでいない円は動かない）',
    after.pos[0].y - before[0].y >= 80 && after.pos[2].y - before[2].y === after.pos[0].y - before[0].y && after.pos[1].y === before[1].y && after.multi === 2,
    JSON.stringify({ before, after }));
  // まとめて書式
  const fmt = await g53.evaluate(() => { const ed = window.diagramEditor;
    const i = [...document.querySelectorAll('input[type="color"][data-style-key="fill"]')][0];
    i.value = '#00aa88'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change'));
    return ed.model.nodes.map(n => n.style?.fill || null); });
  ok('§53 複数選択中の書式（塗り）は選んだ全員に効き、選んでいない箱は変わらない', fmt[0] === '#00aa88' && fmt[2] === '#00aa88' && fmt[1] === null, JSON.stringify(fmt));
  // Shift＋クリックで外す（線は引かない）
  L = await P();
  const e0 = await g53.evaluate(() => window.diagramEditor.model.edges.length);
  await g53.keyboard.down('Shift'); await g53.mouse.click(L.nodes[0].x, L.nodes[0].y); await g53.keyboard.up('Shift');
  await g53.waitForTimeout(150);
  const sc = await g53.evaluate(() => ({ multi: window.diagramEditor.multi, sel: window.diagramEditor.selection?.id, edges: window.diagramEditor.model.edges.length }));
  ok('§53 Shift＋クリック（動かさずに離す）は選択の足し引き。線は増えない', sc.multi === null && sc.sel === L.nodes[2].id && sc.edges === e0, JSON.stringify(sc));
  // Shift＋空白ドラッグ＝範囲選択 → Delete でまとめて削除
  await g53.mouse.click(L.empty.x, L.empty.y);
  await g53.keyboard.down('Shift'); await g53.mouse.move(L.empty.x, L.empty.y); await g53.mouse.down();
  await g53.mouse.move(L.far.x, L.far.y + 200, { steps: 10 }); await g53.mouse.up(); await g53.keyboard.up('Shift');
  await g53.waitForTimeout(150);
  const mq = await g53.evaluate(() => ({ multi: window.diagramEditor.multi?.length, marquee: !!document.querySelector('.de-marquee') }));
  await g53.keyboard.press('Delete'); await g53.waitForTimeout(150);
  const left = await g53.evaluate(() => window.diagramEditor.model.nodes.length);
  ok('§53 Shift＋空白ドラッグで囲んだ箱をまとめて選び（枠は離すと消える）、Delete でまとめて消える',
    mq.multi === 3 && !mq.marquee && left === 0, JSON.stringify({ mq, left }));
  await g53.close();
}

// ─── §54 コピー＆貼り付け・整列・等間隔・重なり順 ─────────────────────────────
{
  const g54 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g54.on('pageerror', e => errors.push('g54: ' + e.message.slice(0, 160)));
  await g54.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await g54.waitForTimeout(2800);
  await g54.evaluate(() => { const ed = window.diagramEditor; ed.addDiagram();
    ed.addNode('rect', { x: 120, y: 140 }); ed.addNode('rounded', { x: 360, y: 220 }); ed.addNode('circle', { x: 640, y: 120 });
    ed.addEdge('n1', 'n2', 'flow'); ed.setMulti(['n1', 'n2']); });
  // コピー＆貼り付け（キーボード）
  await g54.locator('.de-viewport').hover();
  await g54.keyboard.press('Control+c'); await g54.keyboard.press('Control+v'); await g54.waitForTimeout(150);
  const p1 = await g54.evaluate(() => { const ed = window.diagramEditor;
    return { n: ed.model.nodes.length, e: ed.model.edges.length, multi: ed.multi, last: ed.model.edges.at(-1), a: ed.model.nodes[0], c: ed.model.nodes[3] }; });
  await g54.keyboard.press('Control+v'); await g54.waitForTimeout(150);
  const p2 = await g54.evaluate(() => { const ed = window.diagramEditor; return { n: ed.model.nodes.length, c: ed.model.nodes[5] }; });
  ok('§54 Ctrl+C / Ctrl+V で選んだ箱と、その間の線が写る（新しい id・20 ずらし・貼ったものが選ばれる）。続けて貼ると 40 ずれる',
    p1.n === 5 && p1.e === 2 && p1.multi?.length === 2 && p1.multi.every(id => !['n1', 'n2'].includes(id))
    && p1.last.from === p1.multi[0] && p1.last.to === p1.multi[1] && p1.c.x === p1.a.x + 20 && p1.c.y === p1.a.y + 20
    && p2.n === 7 && p2.c.x === p1.a.x + 40, JSON.stringify({ p1: { n: p1.n, e: p1.e, multi: p1.multi, last: p1.last && [p1.last.from, p1.last.to] }, p2: p2.n }));
  // 整列: 元の 3 個を選んで「左揃え」
  const minX = await g54.evaluate(() => { window.diagramEditor.setMulti(['n1', 'n2', 'n3']);
    return Math.min(...['n1', 'n2', 'n3'].map(id => window.diagramEditor.model.nodes.find(n => n.id === id).x)); });
  await g54.waitForTimeout(100);
  await g54.locator('[data-arrange="Align left"]').click(); await g54.waitForTimeout(100);
  const al = await g54.evaluate(() => ['n1', 'n2', 'n3'].map(id => window.diagramEditor.model.nodes.find(n => n.id === id).x));
  ok('§54 「左揃え」で選んだ箱の左端が、いちばん左の箱にそろう', al.every(x => x === minX), JSON.stringify({ minX, al }));
  // 等間隔: 横に並べ直してから「左右に等間隔」→ すき間が等しい
  const sp = await g54.evaluate(() => { const ed = window.diagramEditor; const ns = ['n1', 'n2', 'n3'].map(id => ed.model.nodes.find(n => n.id === id));
    ns[0].x = 40; ns[1].x = 260; ns[2].x = 700; ed.commit(); ed.align('hspace');
    const s = [...ns].sort((a, b) => a.x - b.x); return [s[1].x - (s[0].x + s[0].w), s[2].x - (s[1].x + s[1].w), s[0].x, s[2].x]; });
  ok('§54 「左右に等間隔」で両端は動かさず、間のすき間が等しくなる', Math.abs(sp[0] - sp[1]) <= 1 && sp[2] === 40 && sp[3] === 700, JSON.stringify(sp));
  // 重なり順: n1 を最前面 → 配列の末尾・DOM でも最後（同じ層の中）
  const z = await g54.evaluate(() => { const ed = window.diagramEditor; ed.select({ kind: 'node', id: 'n1' }); ed.reorder('front');
    const dom = [...document.querySelectorAll('g[data-kind="node"]')].map(g => g.dataset.id);
    const front = { arr: ed.model.nodes.at(-1).id, dom: dom.at(-1) };
    ed.reorder('back'); return { front, back: ed.model.nodes[0].id }; });
  ok('§54 最前面／最背面で描画順（同じ層の中の並び）が変わり、DOM の重なりにも出る', z.front.arr === 'n1' && z.front.dom === 'n1' && z.back === 'n1', JSON.stringify(z));
  // ロック中は貼らない
  const lockedPaste = await g54.evaluate(() => { const ed = window.diagramEditor; ed.setLocked(true, { persist: false }); return ed.model.nodes.length; });
  await g54.keyboard.press('Control+v'); await g54.waitForTimeout(100);
  const after = await g54.evaluate(() => window.diagramEditor.model.nodes.length);
  ok('§54 ロック中は Ctrl+V で貼らない（読んでいるだけの図を壊さない）', after === lockedPaste, JSON.stringify({ lockedPaste, after }));
  await g54.close();
}

// ─── §55 Palette の ＋・線の経路アイコン・スマホで置いたら左ペインを閉じる ─────────────────
{
  const g55 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g55.on('pageerror', e => errors.push('g55: ' + e.message.slice(0, 160)));
  await g55.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await g55.waitForTimeout(2800);
  await g55.locator('.de-iconbar button[title*="パレット"]').first().click();
  await g55.waitForTimeout(300);
  // §57 Palette の ＋ は撤去した（ユーザー判断）。無いことを確かめ、図は Diagram タブの ＋ で作る
  ok('§57 Palette に ＋（新しい図）ボタンは無い', await g55.evaluate(() => !document.querySelector('[data-role="palette-new-diagram"], .de-palette-new')));
  await g55.evaluate(() => window.diagramEditor.addDiagram());
  const routes = await g55.evaluate(() => [...document.querySelectorAll('.de-route-palette button')].map(b => ({ r: b.dataset.route, t: b.title, cur: b.classList.contains('current'), text: b.textContent.trim() })));
  ok('§55/§59 コネクタの先頭に経路のアイコン（直線・カギ線・角丸カギ線・曲線）が並び、文字なし・名前はホバー。既定は角丸カギ線',
    routes.map(r => r.r).join() === 'straight,elbow,orthogonal,curve' && routes.every(r => r.t && r.text === '') && routes[2].cur, JSON.stringify(routes));
  // 直線を選んで 2 箱をクリックでつなぐ → kind:straight。続けて Shift＋ドラッグも直線
  await g55.evaluate(() => { const ed = window.diagramEditor; ed.addNode('rect', { x: 140, y: 160 }); ed.addNode('rect', { x: 460, y: 160 }); ed.addNode('rect', { x: 300, y: 380 }); ed.select(null); });
  const C = await g55.evaluate(() => { const ed = window.diagramEditor, r = ed.renderer, s = r.svg.getBoundingClientRect();
    return ed.model.nodes.map(n => ({ x: s.left + r.view.x + (n.x + n.w / 2) * r.view.k, y: s.top + r.view.y + (n.y + n.h / 2) * r.view.k })); });
  await g55.click('.de-route-palette button[data-route="straight"]');
  await g55.mouse.click(C[0].x, C[0].y); await g55.mouse.click(C[1].x, C[1].y); await g55.waitForTimeout(100);
  await g55.keyboard.press('Escape');
  await g55.keyboard.down('Shift'); await g55.mouse.move(C[1].x, C[1].y); await g55.mouse.down(); await g55.mouse.move(C[2].x, C[2].y, { steps: 8 }); await g55.mouse.up(); await g55.keyboard.up('Shift');
  await g55.waitForTimeout(100);
  const ek = await g55.evaluate(() => window.diagramEditor.model.edges.map(e => ({ kind: e.kind, preset: e.preset })));
  ok('§55/§59 経路で「直線」を選ぶと、クリックでも Shift＋ドラッグでも直線で引ける（Basic は素の線＝preset なし）',
    ek.length === 2 && ek.every(e => e.kind === 'straight' && e.preset === undefined), JSON.stringify(ek));
  await g55.close();
  // スマホ: Palette から置いたら左ペインが閉じて図が空く／指のときはハンドルが大きい
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const m = await ctx.newPage();
  m.on('pageerror', e => errors.push('g55m: ' + e.message.slice(0, 160)));
  await m.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await m.waitForTimeout(2800);
  await m.evaluate(() => window.diagramEditor.addDiagram());
  await m.locator('.de-iconbar button[title*="パレット"]').first().click(); await m.waitForTimeout(300);
  const openW = await m.evaluate(() => document.querySelector('.de-sidebar').getBoundingClientRect().width);
  await m.locator('.de-palette button[data-type="rect"]').first().tap();
  await m.touchscreen.tap(330, 420); await m.waitForTimeout(300);
  const after = await m.evaluate(() => { const sb = document.querySelector('.de-sidebar'); const cs = getComputedStyle(sb);
    return { n: window.diagramEditor.model.nodes.length, hidden: cs.display === 'none' || cs.visibility === 'hidden' || sb.getBoundingClientRect().width < 2 || sb.getBoundingClientRect().right <= 0,
      handle: (() => { const h = document.querySelector('#de-rs-handles .de-rs-handle'); return h ? Number(h.getAttribute('width')) * window.diagramEditor.renderer.getView().k : 0; })() }; });
  ok('§55 スマホで Palette から箱を置くと、画面を覆っていた左ペインが閉じて図が空く（置いた箱をそのまま指で動かせる）',
    openW > 150 && after.n === 1 && after.hidden, JSON.stringify({ openW, after }));
  ok('§55 指で操作したときはサイズ変更ハンドルが大きい（画面上で 14px 以上）', after.handle >= 14, JSON.stringify(after));
  await ctx.close();
}

// ─── §24 右ペインは「読む」が既定（手描きの図） ──────────────────────────
// 実測（2026-09-20）: 読むための行 7 に対し編集欄 23。うち 5 組が「基本」と「台帳エンティティ」で二重、
// 4 欄（priority/rationale/verification/refPath）は 907 ノード中 0 件、幾何の欄は既定ロックで触れない。
// 生成ビューが読み取り専用のままであることは、抽出済みの実データでリポジトリ側の検査が見る。
{
  const g20 = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  g20.on('pageerror', e => errors.push('g20: ' + e.message.slice(0, 160)));
  await g20.goto(BASE + APP);
  await g20.waitForTimeout(1200);

  const readPane = () => ({
    secs: [...document.querySelectorAll('.de-inspector .de-inspsec-head')].map(h => h.textContent.replace(/[▾▸]/g, '').trim()),
    summary: [...document.querySelectorAll('.de-inspector .de-inspsum-k')].map(e => e.textContent.trim()),
    fields: [...document.querySelectorAll('.de-inspector label')].map(e => e.textContent.trim()),
    rows: document.querySelector('.de-inspector').children.length,
    why: [...document.querySelectorAll('.de-inspector .de-help')].map(e => e.textContent).join(' '),
  });

  // ② 手描きの図: 錠が ON なら読み取り、外せば編集欄が出る（同じ錠で読み書きを切り替える）
  const authored = await g20.evaluate(async (fn) => {
    const ed = window.diagramEditor;
    const ex = ed.options.examples.find(e => e.label.includes('Foundry'));
    ed.loadProject(structuredClone(ex.data));
    await new Promise(r => setTimeout(r, 300));
    const id = ed.model.nodes[0].id;
    const read = () => eval('(' + fn + ')')();
    ed.setLocked(true); ed.select({ kind: 'node', id }); ed.renderInspector();
    const locked = read();
    ed.setLocked(false); ed.select({ kind: 'node', id }); ed.renderInspector();
    const open = read();
    return { locked, open };
  }, readPane.toString());

  // §52 以後、手描きの図で錠を外したときの先頭の編集区画は「書式」（基本 → 書式・3D・アイコン・詳細に分けた）
  const EDIT_SEC = (t) => t.includes('基本') || t.includes('Format');
  ok('g20: §24 on a hand-drawn diagram the same lock switches the pane between reading and editing — locked shows no edit section, released shows it (書式)',
    !authored.locked.secs.some(EDIT_SEC) && authored.locked.summary.includes('種類')
    && authored.open.secs.some(EDIT_SEC),
    JSON.stringify({ locked: authored.locked.secs, open: authored.open.secs }));

  // ③④ 二重は「台帳に裏打ちされた手描きノード」でしか起きないので、その条件で測る。
  // Foundry は台帳を持たないため、ここで測っても何も起きない（最初はそれで測っていて、
  // 直す前でも通ってしまい検査になっていなかった）。SAMPLE_JSON は entityId 付き 13 ノードを持つ。
  const ledgerBacked = await g20.evaluate(async (fn) => {
    const ed = window.diagramEditor;
    const txt = await (await fetch('../verification/fixtures/sample_structure.json')).text();
    ed.loadProject(txt);
    await new Promise(r => setTimeout(r, 400));
    const d = ed.project.diagrams.find(x => !x.select && (x.nodes || []).some(n => n.entityId));
    ed.goToDiagram(d.meta.id);
    await new Promise(r => setTimeout(r, 300));
    const id = d.nodes.find(n => n.entityId).id;
    ed.setLocked(false); ed.select({ kind: 'node', id }); ed.renderInspector();
    return { ...eval('(' + fn + ')')(), id, canEditContent: ed.canEditContent };
  }, readPane.toString());

  ok('g20: §24 the four property fields that no node in 907 ever used are gone from the editor (the schema still reads them; only the place to type them was removed)',
    ledgerBacked.canEditContent
    && ['priority', 'rationale', 'verification', 'refPath'].every(k => !ledgerBacked.fields.some(f => f.startsWith(k))),
    JSON.stringify(ledgerBacked.fields));

  // ④ 同じ意味の欄が 2 つ出ない。台帳が正本なので、図ローカルの props セクションごと出さない。
  const dupes = ledgerBacked.fields.filter((f, i) => ledgerBacked.fields.indexOf(f) !== i);
  ok('g20: §24 on a LEDGER-BACKED node no field name appears twice — the diagram-local property section is suppressed entirely because graph.nodes holds the truth',
    dupes.length === 0 && !ledgerBacked.secs.some(t => t.includes('この図のみ')) && ledgerBacked.secs.some(t => t.includes('台帳')),
    JSON.stringify({ dupes, secs: ledgerBacked.secs }));

  await g20.close();
}

// §40.7 版の指紋・Help の 3 分類（既定ビュー／自動生成／手描き）。どちらも図の中身に依らない。
{
  await page.goto(BASE + APP);
  await page.waitForTimeout(1200);
  // Manual (Help) にも3分類の一般則が書いてあること。特定リポジトリの図名を決め打ちしていないか
  // （「既定ビュー」の一般則だけを言い、図名は built-in の名前そのもの＝汎用）も見る。
  const manual = await page.evaluate(() => {
    window.diagramEditor.showManual();
    const t = document.querySelector('.de-modal-body')?.textContent || '';
    document.querySelector('.de-modal-overlay')?.remove();
    return t;
  });
  ok('g22c: C — Help ▸ 使い方 explains the 3 view categories (built-in / generated / hand-authored) in one place, in general terms reusable by other projects',
    manual.includes('既定ビュー') && manual.includes('自動生成') && manual.includes('手描き') && !manual.includes('outputs_detail'),
    manual.length);

  // §40.7 版の指紋。「配信は成功しているのに新機能が出ない」が起きたとき、端末が前の版を
  // 掴んでいるのか実装が悪いのかを**利用者が自分で**切り分けられるようにするための値。
  const build = await page.evaluate(() => {
    window.diagramEditor.showManual();
    const code = document.querySelector('.de-modal-body [data-role="build-id"]')?.textContent || '';
    document.querySelector('.de-modal-overlay')?.remove();
    return { shown: code, global: window.__DE_BUILD__ || null };
  });
  const servedHtml = readFileSync(join(REPO, ENGINE_REL + '/interactive/index.html'), 'utf8');
  const inFile = (servedHtml.match(/window\.__DE_BUILD__ = '([0-9a-f]+)'/) || [])[1] || null;
  ok('§40.7 Help に版の指紋が出る — 配信された HTML に埋まっている値と一致する（「今どの版を見ているか」を利用者が確かめられる）',
    /^[0-9a-f]{7}$/.test(build.shown) && build.shown === build.global && build.shown === inFile,
    JSON.stringify({ ...build, inFile }));
  ok('§40.7 指紋は中身から決まる（時刻を混ぜない）— ソースが変わらなければ再ビルドしても同じ値になり、生成物だけの空差分が出ない',
    !/__DE_BUILD__ = '\d{4}-\d{2}-\d{2}/.test(servedHtml) && !/buildTime|builtAt/.test(servedHtml.slice(0, 200000)),
    inFile);
}

// ─── §39 プロジェクトの短い名前 ───────────────────────────────────────
// 見出しの表示そのものは実データ（長い題名を持つ生成図）でリポジトリ側の検査が見る。ここでは切り出し規則の表だけを固定する。
{
  // 切り出し規則そのもの（他プロジェクトの題名でも壊れないこと）。
  // ⚠ 割りすぎる方が害が大きい — 割らなければ題名がそのまま出るだけ（＝従来どおり）だが、
  //   割りすぎると名前の一部が消える。だから区切りには空白を要求している。
  const nameCases = [
    ['sample — repository structure map', 'sample'],   // 生成図の題名の形
    ['名前 | 副題', '名前'],
    ['Boat model: hull hydrostatics', 'Boat model'],
    ['plain title', 'plain title'],                // 区切りが無ければそのまま
    ['e-mail tool', 'e-mail tool'],                // 空白なしハイフンは割らない
    ['10:30 meeting', '10:30 meeting'],            // 時刻を割らない
    ['', ''],
  ];
  const nameNG = nameCases.filter(([i, e]) => shortProjectName(i) !== e)
    .map(([i, e]) => `${JSON.stringify(i)} → ${JSON.stringify(shortProjectName(i))} (expected ${JSON.stringify(e)})`);
  ok('g39: shortProjectName() splits "name — subtitle" but never splits inside a word or a time (割らなければ題名がそのまま出るだけなので、迷ったら割らない側に倒す)',
    nameNG.length === 0, nameNG.join(' / ') || `${nameCases.length} cases ok`);
}

// ─── §59 Palette のモード（Basic / System / Templates）・Basic の線種と先端・テンプレート・箱に直接書く・英語表記 ───
// ユーザー:「PALETTE に基本描画・システム図・テンプレートの切り替えを一番上に」「ダブルクリックすると緑の縁が出て扱えない。
// ダブルクリックか文字入力で箱に直接書かれるように」「メニューは英語に」
{
  const g59 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g59.on('pageerror', e => errors.push('g59: ' + e.message.slice(0, 160)));
  await g59.goto(`${BASE + APP}?src=${SAMPLE_GEN_JSON}`);
  await g59.waitForTimeout(2800);
  await g59.locator('.de-iconbar button[title*="パレット"]').first().click();
  await g59.waitForTimeout(300);
  const vis = () => g59.evaluate(() => ({
    modes: [...document.querySelectorAll('.de-palmode button')].map(b => `${b.textContent}${b.classList.contains('active') ? '*' : ''}`),
    heads: [...document.querySelectorAll('.de-palpart:not([hidden]) h3')].map(h => h.textContent),
    first: document.querySelector('.de-palette-root')?.firstElementChild?.className || '',
  }));
  const m0 = await vis();
  ok('§59 Palette の一番上にモード切り替え（Basic / System / Templates）。既定は Basic（Shapes ＋ Connector）',
    m0.first === 'de-palmode' && m0.modes.join() === 'Basic*,System,Templates' && m0.heads.join() === 'Shapes,Connector', JSON.stringify(m0));
  await g59.click('.de-palmode button[data-mode="system"]');
  const m1 = await vis();
  await g59.click('.de-palmode button[data-mode="templates"]');
  const m2 = await vis();
  const tpls = await g59.evaluate(() => [...document.querySelectorAll('.de-template-palette button')].map(b => ({ id: b.dataset.template, t: b.title, svg: !!b.querySelector('svg'), text: b.textContent.trim() })));
  const stored = await g59.evaluate(() => localStorage.getItem('de-palette-mode'));
  ok('§59 System は System parts ＋ Connector（意味の種類）、Templates はひな形 8 種のアイコン（名前はホバー）。選んだモードは端末に残る',
    m1.heads.join() === 'System parts,Connector' && m2.heads.join() === 'Templates' && tpls.length === 8 && tpls.every(t => t.svg && t.t && t.text === '')
    && tpls.map(t => t.id).join() === 'logic-tree,flowchart,sequence,knowledge-graph,mind-map,storyboard,swimlane,app-screen' && stored === 'templates',
    JSON.stringify({ m1, m2, tpls, stored }));
  // テンプレート: 生成図（System Overview）で押す → 新しい図を作ってそこに置く（生成図は再抽出で消えるため）
  const before = await g59.evaluate(() => ({ id: window.diagramEditor.currentId, gen: window.diagramEditor.isGenerated }));
  await g59.click('.de-template-palette button[data-template="flowchart"]'); await g59.waitForTimeout(300);
  const fc = await g59.evaluate(() => { const ed = window.diagramEditor;
    return { id: ed.currentId, types: ed.model.nodes.map(n => n.type), edges: ed.model.edges.map(e => `${e.kind}:${e.arrowEnd}:${e.label || ''}`), multi: ed.multi?.length, locked: ed.locked, proj: ed.projection }; });
  ok('§59 Templates ▸ Control flow: 生成図の上で押すと新しい図を作り、□→◇→□ のひな形（線は矢印つきカギ線・Yes/No）を置いて全部選んだ状態にする',
    before.gen && fc.id !== before.id && fc.types.join() === 'rounded,rect,diamond,rect,rect,rounded' && fc.edges.length === 5
    && fc.edges.every(e => e.startsWith('elbow:arrow')) && fc.edges.some(e => e.endsWith(':Yes')) && fc.multi === 6 && fc.locked === false && fc.proj === 'flat', JSON.stringify({ before, fc }));
  // 同じ図に続けて置くと、既存の中身の右に並ぶ（重ならない）
  const all = {};
  for (const id of ['logic-tree', 'sequence', 'knowledge-graph', 'mind-map', 'storyboard', 'swimlane', 'app-screen']) {
    const r = await g59.evaluate((tid) => { const ed = window.diagramEditor; const maxX = Math.max(...ed.model.nodes.map(n => n.x + n.w)); const n0 = ed.model.nodes.length;
      const ok = ed.insertTemplate(tid); const added = ed.model.nodes.slice(n0);
      return { ok, added: added.length, right: added.every(n => n.x >= maxX), types: [...new Set(added.map(n => n.type))].join('|') }; }, id);
    all[id] = r;
  }
  ok('§59 テンプレートは 8 種とも置ける。既存の中身の右に並べる（重ならない）',
    Object.values(all).every(r => r.ok && r.added > 0 && r.right) && all['knowledge-graph'].types === 'circle' && /ellipse/.test(all['mind-map'].types), JSON.stringify(all));
  const seq = await g59.evaluate(() => { const ed = window.diagramEditor; return ed.model.edges.filter(e => e.label === 'request' || e.label === 'result').map(e => `${e.kind}:${e.line}`); });
  ok('§59 シーケンス図のメッセージは水平の直線（戻りは破線）', seq.join() === 'straight:solid,straight:dashed', JSON.stringify(seq));
  const lt = await g59.evaluate(() => { const ed = window.diagramEditor; ed.addDiagram(); ed.insertTemplate('logic-tree');
    const by = Object.fromEntries(ed.model.nodes.map(n => [n.label, n])); const e = ed.model.edges[0];
    return { root: by.Issue.y, f: by['Factor A'].y, leaf: by['A-1'].y, center: Math.abs(by.Issue.x + by.Issue.w / 2 - (by['Factor B'].x + by['Factor B'].w / 2)), from: e.from.split(':')[1], to: e.to.split(':')[1] };
  });
  ok('§61 ロジックツリーは上から下へ（課題が上・要因・細目の順に下へ並び、線は下から出て上で受ける）',
    lt.root < lt.f && lt.f < lt.leaf && lt.center < 1 && lt.from === 'out' && lt.to === 'in', JSON.stringify(lt));

  const mm = await g59.evaluate(() => { const ed = window.diagramEditor; ed.addDiagram(); ed.insertTemplate('mind-map'); ed.renderer.update(ed.model);
    const c = ed.model.nodes.find(n => n.label === 'Theme');
    return { types: [...new Set(ed.model.nodes.map(n => n.type))].join(), paths: ed.model.edges.map(e => {
      const d = document.querySelector(`g[data-id="${e.id}"] path.de-edge`)?.getAttribute('d') || '';
      const m = d.match(/^M([\d.-]+),([\d.-]+) C([\d.-]+),([\d.-]+)/);
      return m ? { sx: +m[1], sy: +m[2], c1y: +m[4], side: Math.abs(+m[1] - c.x) < 1 ? 'L' : Math.abs(+m[1] - (c.x + c.w)) < 1 ? 'R' : '?' } : null; }) };
  });
  ok('§62 マインドマップは全部楕円。枝の線は中央の楕円の左右の辺から横向きに出る（上の枝も上の辺からは出ない）',
    mm.types === 'ellipse' && mm.paths.length === 6 && mm.paths.every(p => p && p.side !== '?' && p.c1y === p.sy), JSON.stringify(mm));

  const t63 = await g59.evaluate(() => {
    const ed = window.diagramEditor, put = (id) => { ed.addDiagram(); ed.insertTemplate(id); ed.renderer.update(ed.model); return ed.model; };
    const sb = put('storyboard');
    const ch = sb.nodes.filter(n => /^\d\. /.test(n.label)).map(n => ({ l: n.label, y: n.y, x: n.x }));
    const sw = put('swimlane');
    const lanes = sw.nodes.filter(n => n.w === 780).sort((a, b) => a.y - b.y);
    const gaps = lanes.slice(1).map((l, i) => l.y - (lanes[i].y + lanes[i].h));
    const edgesOnTop = sw.edges.every(e => { const g = document.querySelector(`g[data-id="${e.id}"] path.de-edge`); const pts = g?.getPointAtLength(g.getTotalLength() / 2);
      if (!pts) return false; const r = ed.renderer.svg.getScreenCTM(), w = ed.renderer.world.getScreenCTM();
      const sx = w.a * pts.x + w.e, sy = w.d * pts.y + w.f; const hit = document.elementFromPoint(sx, sy)?.closest('g[data-kind]');
      return hit?.dataset.kind === 'edge'; });
    const app = put('app-screen');
    const xs = [...new Set(app.nodes.map(n => n.x))].sort((a, b) => a - b), ys = [...new Set(app.nodes.map(n => n.y))].sort((a, b) => a - b);
    return { ch, gaps, fills: lanes.map(l => l.style?.fill), edgesOnTop, n: app.nodes.length, types: [...new Set(app.nodes.map(n => n.type))].join(),
      dx: xs.slice(1).map((x, i) => x - xs[i]), dy: ys.slice(1).map((y, i) => y - ys[i]) };
  });
  ok('§63 Storyboard は章を縦に並べ（1. Overview → 2. Purpose → 3. Content → 4. Summary）、章ごとにスライドを横へ',
    t63.ch.map(c => c.l).join('|') === '1. Overview|2. Purpose|3. Content|4. Summary' && t63.ch.every((c, i) => i === 0 || c.y > t63.ch[i - 1].y) && new Set(t63.ch.map(c => c.x)).size === 1, JSON.stringify(t63.ch));
  ok('§63 Swimlane はレーンの間に隙間が無く、レーンは塗らない（矢印がレーンの後ろに隠れない）',
    t63.gaps.every(g => g === 0) && t63.fills.every(f => f === 'none') && t63.edgesOnTop, JSON.stringify({ gaps: t63.gaps, fills: t63.fills, top: t63.edgesOnTop }));
  ok('§63 App screen はアプリの箱 9 個だけ（スマホの枠なし）。3×3 で等間隔',
    t63.n === 9 && t63.types === 'rounded' && t63.dx.length === 2 && t63.dx[0] === t63.dx[1] && t63.dy[0] === t63.dy[1] && t63.dx[0] === t63.dy[0], JSON.stringify(t63));

  // Basic の線: 線種「太」・先端「白抜き三角」・経路「カギ線（角あり）」を選んで 2 箱をクリック
  await g59.evaluate(() => { const ed = window.diagramEditor; ed.addDiagram(); ed.setPaletteMode('basic'); ed.addNode('rect', { x: 160, y: 160 }); ed.addNode('rect', { x: 520, y: 320 }); ed.select(null); });
  await g59.waitForTimeout(200);
  const C = await g59.evaluate(() => { const ed = window.diagramEditor, r = ed.renderer, s = r.svg.getBoundingClientRect();
    return ed.model.nodes.map(n => ({ x: s.left + r.view.x + (n.x + n.w / 2) * r.view.k, y: s.top + r.view.y + (n.y + n.h / 2) * r.view.k })); });
  await g59.click('.de-route-palette button[data-route="elbow"]');
  await g59.click('.de-line-palette button[data-line="thick"]');
  await g59.click('.de-head-palette button[data-head="triangle-open"]');
  const armed = await g59.evaluate(() => [...document.querySelectorAll('.de-palette-root button.armed')].map(b => b.dataset.route || b.dataset.line || b.dataset.head).join());
  await g59.mouse.click(C[0].x, C[0].y); await g59.mouse.click(C[1].x, C[1].y); await g59.waitForTimeout(150);
  const ln = await g59.evaluate(() => { const ed = window.diagramEditor, e = ed.model.edges.at(-1);
    ed.select(null);   // 選択の強調（.de-selected は太さ 2 !important）を外してから測る
    const p = document.querySelector(`g[data-id="${e.id}"] path.de-edge`); const cs = getComputedStyle(p);
    return { kind: e.kind, line: e.line, end: e.arrowEnd, preset: e.preset, w: parseFloat(cs.strokeWidth), d: p.getAttribute('d'), marker: p.getAttribute('marker-end') || '' }; });
  ok('§59 Basic: 経路・線種・先端をアイコンで選んで引ける（カギ線＝角が尖る・太線が画面上も太い・白抜き三角）',
    armed === 'elbow,thick,triangle-open' && ln.kind === 'elbow' && ln.line === 'thick' && ln.end === 'triangle-open' && ln.preset === undefined
    && ln.w > 2 && !/Q/.test(ln.d) && / L/.test(ln.d) && /triangle-open/.test(ln.marker), JSON.stringify({ armed, ln }));
  await g59.click('.de-line-palette button[data-line="longdash"]');
  await g59.mouse.click(C[1].x, C[1].y); await g59.mouse.click(C[0].x, C[0].y); await g59.waitForTimeout(150);
  const ld = await g59.evaluate(() => { const e = window.diagramEditor.model.edges.at(-1); const p = document.querySelector(`g[data-id="${e.id}"] path.de-edge`);
    return { line: e.line, dash: getComputedStyle(p).strokeDasharray, kind: e.kind }; });
  ok('§59 Basic: ダッシュ線（長い破線）が画面上も長い破線で出る（CSS に負けない）', ld.line === 'longdash' && /12/.test(ld.dash) && ld.kind === 'elbow', JSON.stringify(ld));

  // 箱に直接書く: 選んで打つ → 透明な入力が箱に重なる（枠なし）→ Enter で確定
  await g59.evaluate(() => { const ed = window.diagramEditor; ed.select({ kind: 'node', id: ed.model.nodes[0].id }); });
  await g59.keyboard.type('Lo');
  const ta = await g59.evaluate(() => { const t = document.querySelector('.de-inline-edit'); if (!t) return null; const cs = getComputedStyle(t);
    const n = window.diagramEditor.model.nodes[0], r = t.getBoundingClientRect(), k = window.diagramEditor.renderer.getView().k;
    return { tag: t.tagName, value: t.value, border: cs.borderTopWidth, bg: cs.backgroundColor, w: Math.round(r.width), nw: Math.round(n.w * k), locked: window.diagramEditor.locked }; });
  await g59.keyboard.press('Shift+Enter'); await g59.keyboard.type('rem'); await g59.keyboard.press('Enter'); await g59.waitForTimeout(150);
  const typed = await g59.evaluate(() => ({ label: window.diagramEditor.model.nodes[0].label, open: !!document.querySelector('.de-inline-edit'), locked: window.diagramEditor.locked }));
  ok('§59 箱を選んでそのまま打つと箱に直接書ける（枠も背景もない入力が箱にぴったり重なる。L を打ってもロックにならない）。Shift+Enter で改行・Enter で確定',
    ta?.tag === 'TEXTAREA' && ta.value === 'Lo' && ta.border === '0px' && /rgba\(0, 0, 0, 0\)|transparent/.test(ta.bg) && Math.abs(ta.w - ta.nw) <= 2 && ta.locked === false
    && typed.label === 'Lo\nrem' && !typed.open && typed.locked === false, JSON.stringify({ ta, typed }));
  // ダブルクリック → 今の文字を全選択で編集。Esc で取り消し
  const c0 = await g59.evaluate(() => { const ed = window.diagramEditor, r = ed.renderer, s = r.svg.getBoundingClientRect(), n = ed.model.nodes[1];
    return { x: s.left + r.view.x + (n.x + n.w / 2) * r.view.k, y: s.top + r.view.y + (n.y + n.h / 2) * r.view.k }; });
  await g59.mouse.dblclick(c0.x, c0.y); await g59.waitForTimeout(150);
  const dbl = await g59.evaluate(() => ({ open: !!document.querySelector('.de-inline-edit'), hidden: [...document.querySelectorAll(`g[data-id="${window.diagramEditor.model.nodes[1].id}"] text`)].every(t => t.style.visibility === 'hidden') }));
  await g59.keyboard.type('Title'); await g59.keyboard.press('Enter'); await g59.waitForTimeout(100);
  await g59.mouse.dblclick(c0.x, c0.y); await g59.waitForTimeout(100);
  await g59.keyboard.type('zzz'); await g59.keyboard.press('Escape'); await g59.waitForTimeout(100);
  const dl = await g59.evaluate(() => window.diagramEditor.model.nodes[1].label);
  ok('§59 ダブルクリックでも箱に直接書ける（書いている間は元の文字を隠す）。Esc は取り消し', dbl.open && dbl.hidden && dl === 'Title', JSON.stringify({ dbl, dl }));
  // 英語表記: Edit メニュー・配置
  const en = await g59.evaluate(() => ({
    edit: [...document.querySelectorAll('.de-menu')].map(m => m.textContent).join('|'),
    arrange: [...document.querySelectorAll('[data-arrange]')].map(b => b.dataset.arrange).slice(0, 2),
  }));
  ok('§59 見える所は英語（Palette・Inspector の Format / Arrange・Edit メニュー）',
    /Copy \(Ctrl\+C\)/.test(en.edit) && /Bring to front/.test(en.edit) && en.arrange.join() === 'Align left,Align center', JSON.stringify(en).slice(0, 400));
  await g59.close();
}

// ── §64 正本に反映: ファイルから開いた（?src=）プロジェクトの「読み込んでからの変更だけ」を AI に渡す ──
{
  // 純関数（node 側）: 変更なしなら判定だけ（図に出ていた提案を残した＝採用）。図に出ていない提案は判定しない
  const { diffProjects, formatProjectDiff } = await import('../src/project_diff.js');
  const raw64 = JSON.parse(readFileSync(join(REPO, ENGINE_REL + '/verification/fixtures/sample_reflect.json'), 'utf8'));
  const base64 = JSON.parse(Model.projectToJSON(Model.normalizeProject(raw64)));
  const none = diffProjects(base64, structuredClone(base64));
  ok('§64 差分: 変更なしなら「図に出ていた提案を残した＝採用」だけ。図に出ていない提案（人が見ていない）は判定しない',
    none.length === 1 && none[0].op === 'adopt' && none[0].id === 'x1', JSON.stringify(none));
  const cur64 = structuredClone(base64);
  cur64.graph.nodes.find(n => n.id === 'a2').props.owner = 'B';
  cur64.diagrams[0].nodes.find(n => n.id === 'b1').h = 80;
  const d2 = formatProjectDiff(diffProjects(base64, cur64)).join('\n');
  ok('§64 差分: props の値と大きさの変更は 1 行ずつ（a2: props.owner "A" → "B" ／ b1: 大きさ (200×60)→(200×80)）',
    d2.includes('- a2: props.owner "A" → "B"') && d2.includes('- b1: 大きさ (200×60)→(200×80)［図 tree］'), d2);

  const SRC64 = ENGINE + '/verification/fixtures/sample_reflect.json';
  const ctx64 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const g64 = await ctx64.newPage();
  g64.on('pageerror', e => errors.push('g64: ' + e.message.slice(0, 160)));
  await g64.goto(`${BASE + APP}?src=${SRC64}`);
  await g64.waitForTimeout(2000);
  const st0 = await g64.evaluate(() => { const ed = window.diagramEditor; return { src: ed.sourceFile, rs: ed.reflectSource(), n: ed.reflectChanges().filter(c => c.op !== 'adopt').length }; });
  ok('§64 ?src= で開くと、そのパスを正本として覚え、読み込んだ時点を差分の基準にする（まだ変更なし）',
    st0.src === SRC64 && st0.rs === SRC64 && st0.n === 0, JSON.stringify(st0));
  // 人が図で直す: 文言（箱に直接書く＝台帳から継承した文言の上書き）・移動・提案の箱を消す・新しい箱を a2 の下に足す
  await g64.evaluate(() => { const ed = window.diagramEditor; ed.select({ kind: 'node', id: 'a1' }); ed.inlineEdit(ed.model.nodes.find(n => n.id === 'a1')); });
  await g64.waitForTimeout(100);
  await g64.keyboard.press('Control+a'); await g64.keyboard.type('行き先を 1 つに決める'); await g64.keyboard.press('Enter');
  await g64.waitForTimeout(100);
  const saved64 = await g64.evaluate(() => JSON.parse(window.diagramEditor.projectJSON()).diagrams[0].nodes.find(n => n.id === 'a1').label);
  ok('§64 台帳から文言を継承している箱に直接書いても、保存形に残る（図の上書きになる。黙って消えない）', saved64 === '行き先を 1 つに決める', String(saved64));
  await g64.evaluate(() => {
    const ed = window.diagramEditor, m = ed.model;
    const a1 = m.nodes.find(n => n.id === 'a1'); a1.x += 40; a1.y += 20;
    ed.commit();
    ed.select({ kind: 'node', id: 'x1' }); ed.deleteSelection();
    ed.addNode('rect', { x: 360, y: 320 });
    const nn = m.nodes[m.nodes.length - 1]; nn.label = '宿の相場を調べる'; ed.commit();
    ed.addEdge('a2:out', nn.id + ':in', 'line');
  });
  const p64 = await g64.evaluate(() => window.diagramEditor.reflectPrompt());
  const newId = await g64.evaluate(() => window.diagramEditor.model.nodes[window.diagramEditor.model.nodes.length - 1].id);
  const jm = /```json\n([\s\S]*?)\n```/.exec(p64 || '');
  let j64 = null; try { j64 = JSON.parse(jm[1]); } catch { /* 下で落ちる */ }
  ok('§64 反映の依頼文は正本のパスを名指しし、変更だけを 1 行ずつ並べる（文言・移動・足した箱と親）',
    typeof p64 === 'string' && p64.includes('正本: `' + SRC64 + '`')
    && p64.includes('- a1: label "行き先を決める" → "行き先を 1 つに決める"［図 tree］')
    && p64.includes('- a1: 移動 (0,140)→(40,160)［図 tree］')
    && p64.includes(`- + ${newId} (rect) "宿の相場を調べる" parent a2［図 tree］`)
    && !/- 図の線/.test(p64) && !p64.includes('goal:') && !p64.includes('b1:'), p64);
  ok('§64 消した提案の箱は却下・図に出ていない提案は判定しない（props.proposal の汎用の印だけで決める）',
    p64.includes('✗ 却下 x1 "日程の候補も出す"') && !p64.includes('x2') && !p64.includes('c_x1'), p64);
  ok('§64 依頼文の JSON はそのまま読める（source と changes。人が書き換えずに渡せる）',
    j64?.source === SRC64 && Array.isArray(j64.changes) && j64.changes.some(c => c.op === 'reject' && c.id === 'x1')
    && j64.changes.some(c => c.op === 'label' && c.id === 'a1' && c.after === '行き先を 1 つに決める'), jm?.[1]?.slice(0, 300));
  // 🤖 のダイアログ: 「正本に反映」が既定で選ばれ、中身が見える。名前・id の欄は出さない
  await g64.evaluate(() => window.diagramEditor.askAi());
  const dlg = await g64.evaluate(() => {
    const o = document.querySelector('.de-modal-overlay[data-role="handoff"]');
    const r = o?.querySelector('[data-role="handoff-dest-reflect"]');
    return { checked: !!r?.checked, disabled: !!r?.disabled, pre: o?.querySelector('[data-role="reflect-preview"] pre')?.textContent || '',
      titleHidden: !!o?.querySelector('[data-role="handoff-title"]')?.closest('label')?.hidden, prop: !!o?.querySelector('[data-role="reflect-proposals"]') };
  });
  ok('§64 🤖 のダイアログは ?src= で開いたとき「正本に反映」を既定にし、送る変更をその場で見せる（名前・id の欄は隠す）',
    dlg.checked && !dlg.disabled && dlg.pre.includes('a1: 移動') && dlg.titleHidden && dlg.prop, JSON.stringify(dlg).slice(0, 300));
  // コピーできない所（埋め込み表示など）では、ダウンロードではなく選んでコピーできる欄を出す
  await g64.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } }); });
  await g64.locator('[data-role="handoff-copy"]').tap();
  await g64.waitForTimeout(200);
  const fb = await g64.evaluate(() => document.querySelector('.de-modal-overlay[data-role="copy-fallback"] textarea[data-role="copy-text"]')?.value || '');
  ok('§64 コピーできないときは選んでコピーできる欄に依頼文を出す（ダウンロードには頼らない）',
    fb.includes('# 正本への反映依頼') && fb.includes('✗ 却下 x1'), fb.slice(0, 200));
  // 元に戻すと差分も消える（基準は読み込んだ時点のまま・undo では取り直さない）
  await g64.evaluate(() => { document.querySelector('.de-modal-overlay')?.remove(); const ed = window.diagramEditor; for (let i = 0; i < 20; i++) ed.undo?.(); });
  const back = await g64.evaluate(() => window.diagramEditor.reflectChanges().filter(c => c.op !== 'adopt').length);
  ok('§64 undo で全部戻すと、送る変更も 0 件に戻る', back === 0, String(back));
  const hd = await g64.evaluate(() => { const ed = window.diagramEditor; ed.setLocked(false, { persist: false }); ed.select({ kind: 'node', id: 'b1' });
    return [...document.querySelectorAll('#de-rs-handles .de-rs-handle')].map(h => h.getAttribute('data-id')); });
  ok('§64 選択中のハンドルも箱の id（data-id）を持つ（埋め込み表示のコメントがハンドルに付いても箱が分かる）',
    hd.length === 8 && hd.every(x => x === 'b1'), JSON.stringify(hd));
  await ctx64.close();
  // 生成物（project.rebuild を持つ graph）は正本ではないので「正本に反映」を出さない
  const g64b = await browser.newPage();
  await g64b.goto(`${BASE + APP}?src=${SRC64}`);
  await g64b.waitForTimeout(1500);
  const gen = await g64b.evaluate(() => { const ed = window.diagramEditor; ed.project.project.rebuild = { extract: 'bin/extract.mjs', overlay: 'o.json', out: 'g.json' }; return ed.reflectSource(); });
  ok('§64 抽出器が作る graph（project.rebuild あり）では「正本に反映」を出さない（§47 の相談へ）', gen === null, String(gen));
  await g64b.close();
}

// ─── §34.8 リフトエッジのラベルは「見た目で」空いている側の端に近い（遠回りする経路） ──────────
// 回帰: 出元（共有 1 本）から反対方向へ長く走り、スパインを回って受取先（共有 4 本）の真上へ戻る
// 経路では、弧長の 15% 点（「出元寄り」）が平面上は受取先のそばに落ち、ラベルが混んだ側に付いていた。
// 架空のデータで同じ形を作る（waypoints で経路を固定）。
{
  const FIX347 = {
    project: { id: 'lift_detour', title: 'lift detour', entry: 'd' },
    diagrams: [{ meta: { id: 'd', projection: 'flat' }, layers: [{ id: 'main', label: 'Main', z: 0, elevation: 0 }], groups: [],
      nodes: [
        { id: 'hub', label: 'Hub', x: 520, y: 0, w: 190, h: 64, layer: 'main' },
        { id: 'far', label: 'Far', x: 780, y: 300, w: 190, h: 64, layer: 'main' },
        { id: 'p', label: 'P', x: 0, y: 500, w: 190, h: 64, layer: 'main' },
        { id: 'q', label: 'Q', x: 260, y: 500, w: 190, h: 64, layer: 'main' },
        { id: 'r', label: 'R', x: 520, y: 500, w: 190, h: 64, layer: 'main' },
      ],
      edges: [
        { id: 'detour', from: 'far', to: 'hub', label: 'detour ×1', __lifted: true,
          waypoints: [{ x: 875, y: 290 }, { x: -40, y: 290 }, { x: -60, y: 290 }, { x: -60, y: 84 }, { x: 615, y: 84 }] },
        { id: 'e1', from: 'p', to: 'hub', label: 'x ×1', __lifted: true },
        { id: 'e2', from: 'q', to: 'hub', label: 'x ×1', __lifted: true },
        { id: 'e3', from: 'r', to: 'hub', label: 'x ×1', __lifted: true },
      ] }],
  };
  const r347 = await page.evaluate(async (fix) => {
    const ed = window.diagramEditor;
    ed.loadProject(structuredClone(fix));
    ed.setProjection?.('flat');
    await new Promise(res => setTimeout(res, 300));
    const rect = document.querySelector('g[data-kind="edge"][data-id="detour"] rect.de-edge-label-bg');
    if (!rect) return null;
    const cx = +rect.getAttribute('x') + +rect.getAttribute('width') / 2, cy = +rect.getAttribute('y') + +rect.getAttribute('height') / 2;
    const c = id => { const n = ed.model.nodes.find(x => x.id === id); return { x: n.x + n.w / 2, y: n.y + n.h / 2 }; };
    return { t: ed.renderer.labelAnchorT(ed.model.edges.find(e => e.id === 'detour')),
      dLess: +Math.hypot(cx - c('far').x, cy - c('far').y).toFixed(1), dMore: +Math.hypot(cx - c('hub').x, cy - c('hub').y).toFixed(1) };
  }, FIX347);
  ok('§34.8 a lift-edge label on a detour route (long run away from the less-crowded end, back over the crowded end) still sits closer to the less-crowded block',
    r347 && r347.t < 0.5 && r347.dLess < r347.dMore, JSON.stringify(r347));
  // 純関数: ends を渡さなければ従来どおり弧長だけで選ぶ（既存の呼び出しは挙動不変）
  const pts347 = [{ x: 875, y: 300 }, { x: 875, y: 290 }, { x: -60, y: 290 }, { x: -60, y: 84 }, { x: 615, y: 84 }, { x: 615, y: 64 }];
  const near = { x: 875, y: 332 }, far = { x: 615, y: 32 };
  const pA = Layout.freeLabelPoint(pts347, [], 90, 16, 0.15);
  const pB = Layout.freeLabelPoint(pts347, [], 90, 16, 0.15, { near, far });
  const dn = p => Math.hypot(p.x - near.x, p.y - near.y), df = p => Math.hypot(p.x - far.x, p.y - far.y);
  ok('§34.8 freeLabelPoint(…, ends) skips points nearer the far block than the near one; without ends it keeps the plain arc-length anchor',
    dn(pA) > df(pA) && dn(pB) < df(pB), JSON.stringify({ pA, pB }));
}

// ─── ラベル折返し: 和文中の半角空白で折らない・折返しと … 省略の尺度を揃える ──────────────
{
  const jp = '入力は 3 つの表計算ファイルに、決まった形で揃っている';
  const wr = Layout.wrapText(jp, 30);
  ok('wrapText: CJK text with a half-width space wraps by character (no line ends at the lone space before a digit) and every line fits',
    wr.length === 2 && wr[0].startsWith('入力は 3 つ') && wr.every(l => [...l].reduce((u, ch) => u + (/[　-鿿＀-￯぀-ヿ]/.test(ch) ? 2 : 1), 0) <= 30),
    JSON.stringify(wr));
  ok('wrapText: no line starts with closing punctuation (、。)', Layout.wrapText('これは、テストです。終わり', 8).every(l => !/^[、。]/.test(l)),
    JSON.stringify(Layout.wrapText('これは、テストです。終わり', 8)));
  const en = Layout.wrapText('The quick brown fox jumps over the lazy dog', 12);
  ok('wrapText: English still wraps at word boundaries', en.join(' ') === 'The quick brown fox jumps over the lazy dog' && en.every(l => l.length <= 12) && !en.some(l => / $|^ /.test(l)),
    JSON.stringify(en));
  const px = 15, maxW = 260, meas = s => Model.textWidthPx(s, px);
  const ws = Layout.wrapText(jp + jp, maxW, meas);
  ok('wrapText(text, maxW, measure): with the renderer\'s px measure every line fits maxW (so ellipsize never fires on a wrapped line)',
    ws.length >= 2 && ws.every(l => meas(l) <= maxW), JSON.stringify(ws.map(l => [l, meas(l)])));
  const shot = await page.evaluate(async () => {
    const ed = window.diagramEditor;
    ed.loadProject({ project: { id: 'W', title: 'W', entry: 'd1' }, diagrams: [{ meta: { id: 'd1', projection: 'flat' }, groups: [], edges: [],
      nodes: [{ id: 'w1', x: 80, y: 80, w: 330, h: 90, type: 'block', label: '入力は 3 つの表計算ファイルに、決まった形で揃っている' }] }] });
    ed.setProjection?.('flat');
    await new Promise(res => setTimeout(res, 200));
    return [...document.querySelectorAll('g[data-kind="node"][data-id="w1"] text.de-node-label')].map(t => t.textContent);
  });
  ok('flat: a CJK label with a half-width space wraps inside a box with room — no "…" and the space is not a forced line break',
    shot.length >= 1 && !shot.some(l => l.includes('…')) && shot[0] !== '入力は 3', JSON.stringify(shot));
}

// ─── §65 見た目の表（tagStyles）と凡例 ───
// 架空の見本 fixtures/legend_source.json: 表 4 行（1 行は図に出ない）、Write log だけ人が色を付けている、
// 2 枚目の図は legend:false で表の 1 行を meta.tagStyles で上書きしている。
{
  const LEGEND_JSON = ENGINE + '/verification/fixtures/legend_source.json';
  const raw = readFileSync(join(REPO, LEGEND_JSON), 'utf8');
  const p = Model.normalizeProject(JSON.parse(raw));
  const [flow, quiet] = p.diagrams;
  const st = (d, id) => d.nodes.find(n => n.id === id)?.style || null;
  ok('§65 tagStyles: a box with a listed tag gets the style of the first matching row; a box without one gets nothing',
    st(flow, 'load')?.strokeWidth === 2 && st(flow, 'update')?.bold === true && st(flow, 'check')?.dash === '6 3' && st(flow, 'start') === null,
    JSON.stringify(flow.nodes.map(n => [n.id, n.style || null])));
  ok('§65 tagStyles: a style the person set by hand wins over the table',
    st(flow, 'log')?.stroke === '#2563eb', JSON.stringify(st(flow, 'log')));
  ok('§65 legend: rows are the tags shown in this diagram, in table order (an unused row is left out)',
    JSON.stringify((flow.__legend || []).map(r => r.label)) === JSON.stringify(['読み込み', '解く', '収束判定']),
    JSON.stringify(flow.__legend));
  ok('§65 meta.legend:false hides the legend but still styles boxes; meta.tagStyles overrides a row for that diagram',
    !quiet.__legend && st(quiet, 'update')?.fill === '#ffedd5' && st(quiet, 'load')?.strokeWidth === 2,
    JSON.stringify([quiet.__legend, st(quiet, 'update')]));
  const once = Model.projectToJSON(p);
  const twice = Model.projectToJSON(Model.normalizeProject(JSON.parse(once)));
  const noTable = JSON.parse(raw); delete noTable.project.tagStyles; for (const d of noTable.diagrams) delete d.meta.tagStyles;
  const a = JSON.parse(once); delete a.project.tagStyles; for (const d of a.diagrams) delete d.meta.tagStyles;
  ok('§65 save: styles from the table and legend rows are not saved (same JSON as without the table, stable on reload, no "__" keys)',
    once === twice && JSON.stringify(a) === JSON.stringify(JSON.parse(Model.projectToJSON(Model.normalizeProject(noTable))))
    && !/"__[A-Za-z0-9_]*"\s*:/.test(once), once.length);
  // 人が後から表の style を書き換えたら、それは人の style として保存に残る
  const p2 = Model.normalizeProject(JSON.parse(raw));
  p2.diagrams[0].nodes.find(n => n.id === 'check').style.stroke = '#000000';   // check は手置き（位置だけ）の箱
  const kept = JSON.parse(Model.projectToJSON(p2)).diagrams[0].nodes.find(n => n.id === 'check');
  ok('§65 save: a table style that the person then edits is kept as their own style',
    kept?.style?.stroke === '#000000', JSON.stringify(kept));

  await page.goto(`${BASE}${APP}?src=${encodeURIComponent(UP)}${LEGEND_JSON.slice(1).replaceAll('/', '%2F')}`);
  await page.waitForSelector('g[data-kind="node"][data-id="load"]');
  const r = await page.evaluate(() => {
    const ed = window.diagramEditor;
    const lg = document.querySelector('g[data-kind="legend"]');
    const bb = (e) => { const b = e?.getBBox(); return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null; };
    const box = bb(lg?.querySelector('rect.de-legend-frame'));
    const nodes = [...document.querySelectorAll('g[data-kind="node"]')].map(bb);
    const right = Math.max(...nodes.map(b => b.x + b.width));
    const top = Math.min(...nodes.map(b => b.y));
    const svg = ed.renderer?.exportSVG?.() || '';
    const vb = (svg.match(/viewBox="([^"]+)"/) || [])[1]?.split(' ').map(Number);
    const loadStroke = getComputedStyle(document.querySelector('g[data-kind="node"][data-id="load"] .de-node-shape')).stroke;
    return { rows: [...(lg?.querySelectorAll('[data-tag]') || [])].map(g => g.textContent), box, right, top, vb,
      inExport: svg.includes('data-kind="legend"'), loadStroke };
  });
  ok('§65 flat: the legend is drawn right of the boxes, top-aligned, with one row per shown tag',
    r.rows.join(',') === '読み込み,解く,収束判定' && r.box && r.box.x > r.right && Math.abs(r.box.y - r.top) < 2, JSON.stringify(r));
  ok('§65 flat: the box style from the table reaches the screen, and the exported SVG viewBox holds the legend',
    r.loadStroke === 'rgb(194, 65, 12)' && r.inExport && r.vb && r.vb[0] + r.vb[2] >= r.box.x + r.box.width, JSON.stringify(r));
  await page.evaluate(() => window.diagramEditor.goToDiagram('quiet'));
  await new Promise(res => setTimeout(res, 200));
  const q = await page.evaluate(() => !!document.querySelector('g[data-kind="legend"]'));
  ok('§65 flat: a diagram with meta.legend:false shows no legend', q === false, String(q));
}

// ─── §66 ソースの行へ飛ぶ（line・sourceUrl）───
// 見本は §65 と同じ。private の宣言と抜粋は配る見本に入れられない（書き出しの検査が止める）ので、ここで足す。
{
  const LEGEND_JSON = ENGINE + '/verification/fixtures/legend_source.json';
  const raw = JSON.parse(readFileSync(join(REPO, LEGEND_JSON), 'utf8'));
  const priv = structuredClone(raw); priv.project.visibility = 'private';
  priv.graph.nodes.find(n => n.id === 'update').props.preview = 'src/run.py:28\n   28  a = 1\n   29  b = 2\n   30  def update(x):\n   31      return x';
  const P = Model.normalizeProject(priv), Q = Model.normalizeProject(raw);
  const node = (p, id) => p.diagrams[0].nodes.find(n => n.id === id);
  const tp = Model.openTargetOf(P, node(P, 'update')), tq = Model.openTargetOf(Q, node(Q, 'load'));
  ok('§66 openTargetOf: line comes from props.line, and a private project with sourceUrl gets the URL of that line',
    tp?.line === 30 && tp?.lineUrl === 'https://example.com/acme/sim/blob/main/src/run.py#L30' && tp?.kind === 'preview',
    JSON.stringify(tp));
  ok('§66 openTargetOf: a box with only path + line (no preview, no sourceRoot) can still open — through the line URL only',
    Model.openTargetOf(P, node(P, 'load'))?.lineUrl?.endsWith('/src/run.py#L12') === true, JSON.stringify(Model.openTargetOf(P, node(P, 'load'))));
  ok('§66 openTargetOf: a project that is not private never builds the line URL (and with nothing else to open, offers nothing)',
    tq === null && !Model.sourceLineUrl(Q, 'src/run.py', 12), JSON.stringify(tq));
  ok('§66 sourceLineUrl: path segments are encoded, no line drops the #L part, a non-http template is refused',
    Model.sourceLineUrl(P, 'a b/c.py', 2) === 'https://example.com/acme/sim/blob/main/a%20b/c.py#L2'
    && Model.sourceLineUrl(P, 'c.py', null) === 'https://example.com/acme/sim/blob/main/c.py'
    && Model.sourceLineUrl({ project: { visibility: 'private', sourceUrl: 'javascript:alert(1)//${path}' } }, 'c.py', 1) === null,
    '');

  await page.goto(`${BASE}${APP}?src=${encodeURIComponent(UP)}${LEGEND_JSON.slice(1).replaceAll('/', '%2F')}&root=../verification/fixtures/sample_repo/`);
  await page.waitForSelector('g[data-kind="node"][data-id="load"]');
  const r = await page.evaluate(async (priv) => {
    const ed = window.diagramEditor;
    ed.loadProject(priv);
    await new Promise(res => setTimeout(res, 300));
    const openIt = async (id) => {
      ed.codeView = false;
      ed.selection = { kind: 'node', id };
      const before = ed.projectJSON();
      ed.openSelectedNode();
      await new Promise(res => setTimeout(res, 900));
      const ov = document.querySelector('.de-modal-overlay[data-role="open"]') || document.querySelector('.de-inspector[data-code-view]');
      const hl = ov?.querySelector('.de-open-hl');
      const pre = ov?.querySelector('pre');
      const a = ov?.querySelector('a.de-open-lineurl');
      const v = { state: ov?.querySelector('.de-open-body')?.dataset.state, hl: hl?.textContent, hlLine: hl?.dataset.line,
        visible: hl ? (() => { const h = hl.getBoundingClientRect(), b = ov.querySelector('.de-open-body').getBoundingClientRect();
          return h.top >= b.top - 1 && h.bottom <= b.bottom + 1 && h.top >= 0 && h.bottom <= innerHeight; })() : null,
        notes: [...(ov?.querySelectorAll('.de-open-note') || [])].map(x => x.textContent).join(' | '),
        href: a?.href, target: a?.target, rel: a?.rel, text: a?.textContent, head: ov?.querySelector('.de-open-head-path')?.textContent,
        same: before === ed.projectJSON() };
      if (ov?.classList.contains('de-modal-overlay')) ov.remove(); else { ed.codeView = false; ed.renderInspector(); }
      return v;
    };
    return { pv: await openIt('update'), full: await openIt('log'), only: await openIt('load') };
  }, priv);
  ok('§66 open (preview): the line with the matching number is marked and scrolled into view; the head shows path : line',
    r.pv.hl?.includes('def update(x)') && r.pv.hlLine === '30' && r.pv.visible === true && r.pv.head === 'src/run.py : 30', JSON.stringify(r.pv));
  ok('§66 open (whole file through sourceRoot): the Nth line of the fetched text is marked and in view',
    r.full.state === 'text' && r.full.hlLine === '3' && typeof r.full.hl === 'string' && r.full.visible === true, JSON.stringify(r.full));
  ok('§66 open: the line link opens in a new tab with noopener, says the line number, and opening changes nothing',
    r.pv.href === 'https://example.com/acme/sim/blob/main/src/run.py#L30' && r.pv.target === '_blank' && /noopener/.test(r.pv.rel || '')
    && r.pv.text.includes('30') && r.pv.same && r.full.same && r.only.same, JSON.stringify(r));
  ok('§66 open (nothing to show here): a note points to the line link, and the link is there',
    ['preview', 'unavailable'].includes(r.only.state) && !r.only.hl && r.only.notes.includes('ソースの行') && r.only.href?.endsWith('/src/run.py#L12'), JSON.stringify(r.only));
}

// ─── §68 「開く」のコードは右ペインに出る（図は左に残る）───
{
  const LEGEND_JSON = ENGINE + '/verification/fixtures/legend_source.json';
  const raw = JSON.parse(readFileSync(join(REPO, LEGEND_JSON), 'utf8'));
  const priv = structuredClone(raw); priv.project.visibility = 'private';
  priv.graph.nodes.find(n => n.id === 'update').props.preview = 'src/run.py:28\n   28  a = 1\n   29  b = 2\n   30  def update(x):\n   31      return x';
  await page.goto(`${BASE}${APP}?src=${encodeURIComponent(UP)}${LEGEND_JSON.slice(1).replaceAll('/', '%2F')}&root=../verification/fixtures/sample_repo/`);
  await page.waitForSelector('g[data-kind="node"][data-id="load"]');
  const r = await page.evaluate(async (priv) => {
    const ed = window.diagramEditor;
    ed.loadProject(priv);
    await new Promise(res => setTimeout(res, 300));
    const wait = (ms) => new Promise(res => setTimeout(res, ms));
    const pane = () => document.querySelector('.de-inspector[data-code-view]');
    const snap = () => ({ pane: !!pane(), modal: !!document.querySelector('.de-modal-overlay'), svg: !!document.querySelector('svg g[data-kind="node"]'),
      path: pane()?.querySelector('.de-open-head-path')?.textContent || null, hl: pane()?.querySelector('.de-open-hl')?.dataset.line || null });
    ed.codeView = false;
    ed.select({ kind: 'node', id: 'update' });
    const before = ed.projectJSON();
    ed.openSelectedNode(); await wait(600);
    const first = snap();
    ed.select({ kind: 'node', id: 'log' }); await wait(900);
    const second = snap();
    ed.select({ kind: 'node', id: 'start' }); await wait(300);   // 開けない箱 → 説明欄へ戻る
    const third = snap();
    ed.select({ kind: 'node', id: 'update' }); ed.openSelectedNode(); await wait(500);
    pane()?.querySelector('[data-role="code-close"]')?.click(); await wait(300);
    const closed = snap();
    return { first, second, third, closed, same: before === ed.projectJSON() };
  }, priv);
  ok('§68 open: code opens in the right pane (no modal), the diagram stays, and the line is marked',
    r.first.pane && !r.first.modal && r.first.svg && r.first.path === 'src/run.py : 30' && r.first.hl === '30', JSON.stringify(r.first));
  ok('§68 open: selecting another box switches the pane to that box’s code (whole file through sourceRoot)',
    r.second.pane && r.second.path === 'app/src/core/index.js : 3' && r.second.hl === '3', JSON.stringify(r.second));
  ok('§68 open: a box with nothing to open, or ✕, returns the pane to the summary; opening never changes the project',
    !r.third.pane && !r.closed.pane && r.same, JSON.stringify(r));
  // §71 掘り先の無い箱でもダブルクリックで開ける。コードは行番号の列・色分け付きで出る
  // 読む操作なのでロック中（既定）で確かめる。前の検査がロックを外していても戻す（persist しない）
  await page.evaluate(() => { const ed = window.diagramEditor; ed.setLocked(true, { persist: false }); if (ed.projection !== 'flat') ed.setProjection?.('flat'); ed.renderer.fit?.(); ed.codeView = false; ed.select(null); ed.renderInspector(); });
  await page.waitForTimeout(300);
  const ub = await page.locator('g[data-kind="node"][data-id="update"]').first().boundingBox();
  const at = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest?.('g[data-kind="node"]')?.dataset.id || null, [ub.x + ub.width / 2, ub.y + ub.height / 2]);
  await page.mouse.dblclick(ub.x + ub.width / 2, ub.y + ub.height / 2);
  await page.waitForTimeout(700);
  const dc = await page.evaluate(() => {
    const pane = document.querySelector('.de-inspector[data-code-view]');
    const hl = pane?.querySelector('.de-open-hl');
    return { pane: !!pane, modal: !!document.querySelector('.de-modal-overlay'), hl: hl?.dataset.line || null, can: window.diagramEditor.canEditGeometry,
      ln: hl?.querySelector('.de-code-ln')?.textContent || null, code: hl?.querySelector('.de-code-lc')?.textContent || null,
      kw: [...(hl?.querySelectorAll('.de-tk-kw') || [])].map(x => x.textContent), fn: [...(hl?.querySelectorAll('.de-tk-fn') || [])].map(x => x.textContent),
      lang: pane?.querySelector('pre.de-code')?.dataset.lang || null,
      noSelect: hl ? getComputedStyle(hl.querySelector('.de-code-ln')).userSelect : null,
      bg: pane ? getComputedStyle(pane.querySelector('pre.de-code')).backgroundColor : null,
      shadow: hl ? getComputedStyle(hl.querySelector('.de-code-lc')).textShadow : null };
  });
  ok('§71 open: double-clicking a box with no drill target but with code opens it in the right pane',
    dc.pane && !dc.modal && dc.hl === '30', JSON.stringify({ ...dc, at }));
  ok('§71 code view: line numbers sit in their own unselectable column and Python is colored (keyword, function name)',
    dc.ln === '30' && dc.code === 'def update(x):' && dc.kw.includes('def') && dc.fn.includes('update') && dc.lang === 'py' && dc.noSelect === 'none', JSON.stringify(dc));
  ok('§123 code view: dark background in the light theme and no glow (text-shadow) on the code', dc.bg === 'rgb(13, 17, 23)' && dc.shadow === 'none', JSON.stringify({ bg: dc.bg, shadow: dc.shadow }));
  // §124 連動表示: コードの行を押すと、その行を含む箱（無ければ近い箱）が光り、focus が別の窓へも届く。📌 中は受けない
  const fc = await page.evaluate(async () => {
    const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
    const got = []; const ch = new BroadcastChannel('de-focus:' + location.pathname); ch.onmessage = e => got.push(e.data);
    const pane = document.querySelector('.de-inspector[data-code-view]');
    const row = [...pane.querySelectorAll('.de-open-line')].find(r => r.querySelector('.de-code-ln')?.textContent === '28');
    const selBefore = ed.selection?.id;
    row.click(); await wait(150);
    const shape = document.querySelector('g[data-kind="node"][data-id="update"] .de-node-shape');
    const hit = { row: row.classList.contains('de-focus-line'), box: !!shape?.classList.contains('de-focus-hit'), inner: !!shape?.classList.contains('de-focus-inner'),
      stroke: shape ? getComputedStyle(shape).strokeWidth : null, keep: ed.selection?.id === selBefore, focus: ed.focus && { nodeId: ed.focus.nodeId, path: ed.focus.path, line: ed.focus.line, from: ed.focus.from },
      sent: got.map(f => [f.nodeId, f.line, f.from]) };
    pane.querySelector('[data-role="focus-pin"]').click();
    ed.receiveFocus({ nodeId: 'load', from: 'diagram' }); await wait(100);
    const pinned = { on: ed.focusPinned, sel: ed.selection?.id };
    document.querySelector('.de-inspector [data-role="focus-pin"]')?.click();
    ed.receiveFocus({ nodeId: null, path: 'src/run.py', line: 13, from: 'code' }); await wait(150);
    const followed = { on: ed.focusPinned, sel: ed.selection?.id, hit: !!document.querySelector('g[data-kind="node"][data-id="load"] .de-focus-hit') };
    got.length = 0; ed.select({ kind: 'node', id: 'check' }); await wait(150);
    const sel = { cleared: !document.querySelector('.de-focus-hit'), sent: got.map(f => [f.nodeId, f.path, f.line, f.from]) };
    ch.close();
    return { hit, pinned, followed, sel };
  });
  ok('§124 linked focus: clicking a code line marks the row and lights the box that holds it, without changing the selection',
    fc.hit.row && fc.hit.box && fc.hit.inner && parseFloat(fc.hit.stroke) >= 3 && fc.hit.keep, JSON.stringify(fc.hit));
  ok('§124 linked focus: the code line goes out as one focus (nodeId, path, line, from) to other windows',
    JSON.stringify(fc.hit.focus) === '{"nodeId":"update","path":"src/run.py","line":28,"from":"code"}' && JSON.stringify(fc.hit.sent) === '[["update",28,"code"]]', JSON.stringify(fc.hit));
  ok('§124 linked focus: 📌 stops following other windows; unpinned, a code line from another window selects and lights its box',
    fc.pinned.on === true && fc.pinned.sel !== 'load' && fc.followed.on === false && fc.followed.sel === 'load' && fc.followed.hit, JSON.stringify(fc));
  ok('§124 linked focus: selecting a box clears the lit boxes and sends that box’s focus',
    fc.sel.cleared && JSON.stringify(fc.sel.sent) === '[["check","src/run.py",41,"diagram"]]', JSON.stringify(fc.sel));
  const v = Model.validate({ meta: { id: 'd' }, select: { rels: ['flow'] }, nodes: [{ id: 'a', link: 'other' }], edges: [] });
  const v2 = Model.validate({ meta: { id: 'd' }, layout: { algorithm: 'layered' }, nodes: [{ id: 'a' }], edges: [] });
  const v3 = Model.validate({ meta: { id: 'd' }, layout: { algorithm: 'none' }, nodes: [{ id: 'a' }], edges: [] });
  ok('validate: no x/y warning in a select view or a view with an automatic layout; layout none still warns',
    !v.warnings.some(w => w.includes('x,y')) && !v2.warnings.some(w => w.includes('x,y')) && v3.warnings.some(w => w.includes('x,y')), JSON.stringify([v.warnings, v2.warnings, v3.warnings]));
}

// ─── §125 1 枠だけの表示（?pane=）と ⧉ の別窓。窓をまたいで focus が届く ───
{
  const LEGEND_JSON = ENGINE + '/verification/fixtures/legend_source.json';
  const U = `${BASE}${APP}?src=${encodeURIComponent(UP)}${LEGEND_JSON.slice(1).replaceAll('/', '%2F')}&root=../verification/fixtures/sample_repo/`;
  const c125 = await browser.newContext({ viewport: { width: 900, height: 760 } });
  // 抜粋（props.preview）と終わりの行を足した図を返す（sample_repo に src/run.py は無いため）
  const raw125 = JSON.parse(readFileSync(join(REPO, LEGEND_JSON), 'utf8'));
  const pv = 'src/run.py:28\n' + Array.from({ length: 15 }, (_, i) => `   ${28 + i}  ${28 + i === 30 ? 'def update(x):' : 28 + i === 41 ? 'def check(x):' : 'x = ' + (28 + i)}`).join('\n');
  for (const n of raw125.graph.nodes) if (n.id === 'update' || n.id === 'check') n.props.preview = pv;
  raw125.graph.nodes.find(n => n.id === 'update').props.lineEnd = 35;
  await c125.route(u => u.pathname.endsWith('/legend_source.json'), r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(raw125) }));
  const dp = await c125.newPage(), cp = await c125.newPage();
  for (const [n, x] of [['dp', dp], ['cp', cp]]) x.on('pageerror', e => errors.push('§125 ' + n + ': ' + e.message.slice(0, 160)));
  await dp.goto(U + '&pane=diagram'); await cp.goto(U + '&pane=code&node=update');
  await dp.waitForSelector('g[data-kind="node"][data-id="load"]'); await cp.waitForTimeout(1200);
  const look = x => x.evaluate(() => {
    const q = s => document.querySelector(s), vis = s => { const e = q(s); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; };
    return { header: vis('.de-header'), side: vis('.de-sidebar'), right: vis('.de-jsonpanel'), main: vis('.de-main'), bar: q('[data-role="solo-bar"] .de-solobar-t')?.textContent || null,
      pop: !!q('[data-role="solo-popout"]'), w: Math.round(q(getComputedStyle(q('.de-main')).display !== 'none' ? '.de-viewport' : '.de-jsonpanel').getBoundingClientRect().width),
      hl: q('.de-inspector[data-code-view] .de-open-hl')?.dataset.line || null, sel: window.diagramEditor.selection?.id || null };
  });
  const d0 = await look(dp), c0 = await look(cp);
  ok('§125 pane=diagram shows only the diagram (no header, no side panes) under a title bar, full width',
    !d0.header && !d0.side && !d0.right && d0.main && d0.bar === '構成図' && d0.w >= 890 && !d0.pop, JSON.stringify(d0));
  ok('§125 pane=code&node= shows only that box’s code, full width, with the line marked',
    !c0.header && !c0.main && c0.right && c0.bar === 'コード' && c0.w >= 890 && c0.hl === '30' && c0.sel === 'update', JSON.stringify(c0));
  await dp.evaluate(() => window.diagramEditor.select({ kind: 'node', id: 'check' })); await cp.waitForTimeout(700);
  const c1 = await look(cp);
  ok('§125 selecting a box in the diagram window switches the code window to that box’s code', c1.sel === 'check' && c1.hl === '41', JSON.stringify(c1));
  await cp.evaluate(() => [...document.querySelectorAll('.de-open-line')].find(r => r.querySelector('.de-code-ln')?.textContent === '33')?.click()); await dp.waitForTimeout(400);
  const d1 = await dp.evaluate(() => ({ hit: [...document.querySelectorAll('.de-focus-inner')].map(e => e.closest('g[data-kind="node"]')?.dataset.id), sel: window.diagramEditor.selection?.id }));
  ok('§125 clicking a line in the code window lights the box whose range holds it (line..lineEnd) in the diagram window', JSON.stringify(d1.hit) === '["update"]' && d1.sel === 'update', JSON.stringify(d1));
  await cp.click('[data-role="solo-pin"]');
  await dp.evaluate(() => window.diagramEditor.select({ kind: 'node', id: 'load' })); await cp.waitForTimeout(500);
  const c2 = await look(cp);
  ok('§125 📌 in the code window keeps its code when the diagram window selects another box', c2.sel === 'check' && c2.hl === '41', JSON.stringify(c2));
  // 普段の画面: コードの欄の ⧉ で、同じ図のコードだけの窓が開き、元の画面は説明の欄へ戻る
  const np = await c125.newPage(); await np.goto(U); await np.waitForSelector('g[data-kind="node"][data-id="load"]');
  await np.evaluate(async () => { const ed = window.diagramEditor; ed.select({ kind: 'node', id: 'update' }); ed.openSelectedNode(); await new Promise(r => setTimeout(r, 500)); });
  const [win] = await Promise.all([c125.waitForEvent('page'), np.click('.de-inspector [data-role="code-popout"]')]);
  await win.waitForTimeout(1500);
  const w0 = await look(win), back = await np.evaluate(() => !document.querySelector('.de-inspector[data-code-view]'));
  const wu = new URL(win.url());
  ok('§125 ⧉ on the code pane opens a code-only window for the same box, and the main pane returns to the description',
    wu.searchParams.get('pane') === 'code' && wu.searchParams.get('node') === 'update' && w0.bar === 'コード' && w0.hl === '30' && back, JSON.stringify({ url: win.url(), w0, back }));
  await c125.close();
}

// ─── §126 分割アイコンで 2 列（左 構成図／フロー・右 解説／コード）。境界は別々に動き、端末に残る ───
{
  const LEGEND_JSON = ENGINE + '/verification/fixtures/legend_source.json';
  const U = `${BASE}${APP}?src=${encodeURIComponent(UP)}${LEGEND_JSON.slice(1).replaceAll('/', '%2F')}&root=../verification/fixtures/sample_repo/`;
  const c126 = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const raw = JSON.parse(readFileSync(join(REPO, LEGEND_JSON), 'utf8'));
  const pv = 'src/run.py:28\n' + Array.from({ length: 15 }, (_, i) => `   ${28 + i}  ${28 + i === 41 ? 'def check(x):' : 'x = ' + (28 + i)}`).join('\n');
  for (const n of raw.graph.nodes) if (n.id === 'check') n.props.preview = pv;
  await c126.route(u => u.pathname.endsWith('/legend_source.json'), r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(raw) }));
  const sp = await c126.newPage(); sp.on('pageerror', e => errors.push('§126: ' + e.message.slice(0, 160)));
  await sp.goto(U); await sp.waitForSelector('g[data-kind="node"][data-id="load"]');
  await sp.click('[data-role="toggle-split"]'); await sp.waitForTimeout(2500);
  const geo = () => sp.evaluate(() => {
    const r = s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
    return { on: !!document.querySelector('[data-role="split"]'), pressed: document.querySelector('[data-role="toggle-split"]')?.getAttribute('aria-pressed'),
      host: r('[data-role="split"]'), d: r('iframe[data-pane="diagram"]'), f: r('iframe[data-pane="flow"]'), t: r('iframe[data-pane="text"]'), c: r('iframe[data-pane="code"]'),
      saved: JSON.parse(localStorage.getItem('de-split') || 'null'), header: !!document.querySelector('.de-header') && document.querySelector('.de-header').getBoundingClientRect().height > 0 };
  });
  const g0 = await geo();
  ok('§126 the split icon shows 4 panes in 2 columns: diagram over flow on the left, notes over code on the right, under the header',
    g0.on && g0.pressed === 'true' && g0.header && g0.d.x === g0.f.x && g0.t.x === g0.c.x && g0.d.x < g0.t.x && g0.d.y < g0.f.y && g0.t.y < g0.c.y && g0.c.h > g0.t.h && g0.saved?.on === true, JSON.stringify(g0));
  // 左右の境界を左へ、左の列の上下の境界を下へ。右の列の上下は動かない
  const drag = async (sel, dx, dy) => { const b = await sp.locator(sel).boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await sp.mouse.move(x, y); await sp.mouse.down(); await sp.mouse.move(x + dx / 2, y + dy / 2); await sp.mouse.move(x + dx, y + dy); await sp.mouse.up(); await sp.waitForTimeout(200); };
  await drag('[data-role="split-v"]', -280, 0); await drag('[data-role="split-h-left"]', 0, 150);
  const g1 = await geo();
  ok('§126 the left/right border and each column’s top/bottom border move separately by dragging',
    g1.d.w < g0.d.w - 200 && g1.t.w > g0.t.w + 200 && g1.d.h > g0.d.h + 100 && Math.abs(g1.t.h - g0.t.h) <= 2, JSON.stringify({ g0, g1 }));
  await sp.reload(); await sp.waitForTimeout(3000);
  const g2 = await geo();
  ok('§126 the split and the border positions are kept on the device (reload opens split as left)',
    g2.on && Math.abs(g2.d.w - g1.d.w) <= 3 && Math.abs(g2.d.h - g1.d.h) <= 3 && Math.abs(g2.saved.x - g1.saved.x) < 1e-6, JSON.stringify({ g1: g1.saved, g2: g2.saved }));
  const fr = k => sp.frames().find(x => new URL(x.url()).searchParams.get('pane') === k);
  await fr('diagram').evaluate(() => window.diagramEditor.select({ kind: 'node', id: 'check' })); await sp.waitForTimeout(900);
  const linked = await fr('code').evaluate(() => document.querySelector('.de-inspector[data-code-view] .de-open-hl')?.dataset.line || null);
  const txt = await fr('text').evaluate(() => window.diagramEditor.selection?.id || null);
  ok('§126 the panes are linked: selecting a box in the diagram pane moves the notes and code panes to it', linked === '41' && txt === 'check', JSON.stringify({ linked, txt }));
  await sp.click('[data-role="toggle-split"]'); await sp.waitForTimeout(300);
  const g3 = await geo();
  ok('§126 the icon again returns to the single view and remembers that', !g3.on && g3.pressed === 'false' && g3.saved.on === false && Math.abs(g3.saved.x - g1.saved.x) < 1e-6, JSON.stringify(g3));
  await c126.close();
}

// ─── §127 携帯の分割はタブで 1 枠ずつ。選択はタブをまたいで保たれる ───
{
  const LEGEND_JSON = ENGINE + '/verification/fixtures/legend_source.json';
  const U = `${BASE}${APP}?src=${encodeURIComponent(UP)}${LEGEND_JSON.slice(1).replaceAll('/', '%2F')}&root=../verification/fixtures/sample_repo/`;
  const c127 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const mp = await c127.newPage(); mp.on('pageerror', e => errors.push('§127: ' + e.message.slice(0, 160)));
  await mp.goto(U); await mp.waitForSelector('g[data-kind="node"][data-id="load"]');
  const btnVis = await mp.evaluate(() => { const b = document.querySelector('[data-role="toggle-split"]'); return !!b && getComputedStyle(b).display !== 'none'; });
  await mp.evaluate(() => window.diagramEditor.toggleSplit(true)); await mp.waitForTimeout(2500);
  const st = () => mp.evaluate(() => ({ tabs: [...document.querySelectorAll('.de-split-tab')].map(b => b.textContent), sel: document.querySelector('.de-split-tab[aria-selected="true"]')?.dataset.tab,
    shown: [...document.querySelectorAll('iframe.de-split-pane')].filter(f => f.getBoundingClientRect().height > 0).map(f => f.dataset.pane),
    w: Math.round(document.querySelector('iframe.de-split-pane[data-pane="' + document.querySelector('[data-role="split"]').dataset.tab + '"]').getBoundingClientRect().width),
    saved: JSON.parse(localStorage.getItem('de-split') || 'null')?.tab }));
  const s0 = await st();
  ok('§127 phone: the split icon is there and opens one pane at a time under 4 tabs (diagram first, full width)',
    btnVis && JSON.stringify(s0.tabs) === '["構成図","フロー","解説","コード"]' && s0.sel === 'diagram' && JSON.stringify(s0.shown) === '["diagram"]' && s0.w === 390, JSON.stringify({ btnVis, s0 }));
  const fr = k => mp.frames().find(x => new URL(x.url()).searchParams.get('pane') === k);
  await fr('diagram').evaluate(() => window.diagramEditor.select({ kind: 'node', id: 'log' })); await mp.waitForTimeout(800);
  await mp.click('.de-split-tab[data-tab="text"]'); await mp.waitForTimeout(300);
  const s1 = await st(), keep = await fr('text').evaluate(() => window.diagramEditor.selection?.id || null);
  ok('§127 phone: switching tabs shows that pane and keeps the selection made in another tab',
    s1.sel === 'text' && JSON.stringify(s1.shown) === '["text"]' && keep === 'log' && s1.saved === 'text', JSON.stringify({ s1, keep }));
  await mp.reload(); await mp.waitForTimeout(3000);
  const s2 = await st();
  ok('§127 phone: the split and the open tab come back after reload', s2.sel === 'text' && JSON.stringify(s2.shown) === '["text"]', JSON.stringify(s2));
  await c127.close();
}

// ─── §128 枠の無い図（計算フロー）は全員同じ大きさ。重要度は縁 ───
{
  const g128 = await browser.newPage({ viewport: { width: 1300, height: 700 } });
  g128.on('pageerror', e => errors.push('§128: ' + e.message.slice(0, 160)));
  await g128.goto(BASE + APP); await g128.waitForTimeout(900);
  const r = await g128.evaluate(async () => {
    const ed = window.diagramEditor;
    ed.loadProject({ project: { id: 'P128', title: 'x', entry: 'flow' },
      graph: { nodes: [{ id: 'a', name: '格子生成' }, { id: 'b', name: '影響係数計算', importance: 2 }, { id: 'c', name: '連立方程式求解', importance: 3 }, { id: 'd', name: 'RAO 算出' }],
        edges: [{ id: 'e1', rel: 'flow', from: 'a', to: 'b' }, { id: 'e2', rel: 'flow', from: 'b', to: 'c' }, { id: 'e3', rel: 'flow', from: 'c', to: 'd' }] },
      diagrams: [{ meta: { id: 'flow', title: 'flow' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'LR', sizing: 'importance' }, nodes: [], edges: [] }] });
    await new Promise(res => setTimeout(res, 400));
    return ['a', 'b', 'c', 'd'].map(id => {
      const g = document.querySelector(`g[data-kind="node"][data-id="${id}"]`), sh = g?.querySelector('.de-node-shape'), t = g?.querySelector('text');
      return { id, font: t ? getComputedStyle(t).fontSize : null, w: Math.round(sh?.getBBox().width || 0), h: Math.round(sh?.getBBox().height || 0), cls: sh?.getAttribute('class') || '', sw: sh ? getComputedStyle(sh).strokeWidth : null };
    });
  });
  const same = r.every(x => x.font === r[0].font && x.w === r[0].w && x.h === r[0].h);
  ok('§128 a diagram without frames (a flow) gives every box the same text size and box size, whatever the importance', same && r[0].font === '22px', JSON.stringify(r));
  ok('§128 importance shows as a thicker border instead (2 → de-imp-2, 3 → de-imp-3, thicker than plain)',
    /de-imp-2/.test(r[1].cls) && /de-imp-3/.test(r[2].cls) && !/de-imp/.test(r[0].cls) && parseFloat(r[2].sw) > parseFloat(r[1].sw) && parseFloat(r[1].sw) > parseFloat(r[0].sw), JSON.stringify(r.map(x => [x.cls, x.sw])));
  await g128.close();
}

// ─── §97 左は 1 枚の透明な窓（タブ MODEL / VIEWS）・パレットは別の窓・右は英語の見出しと図の要約 ───
{
  const g97 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g97.on('pageerror', e => errors.push('g97: ' + e.message.slice(0, 160)));
  await g97.goto(BASE + APP); await g97.waitForTimeout(900);
  await g97.evaluate(() => { localStorage.removeItem('de-float2'); localStorage.removeItem('de-float-pos4'); });
  await g97.goto(BASE + APP); await g97.waitForTimeout(900);
  const r = await g97.evaluate(async () => {
    const ed = window.diagramEditor; const wait = ms => new Promise(r => setTimeout(r, ms));
    const q = s => document.querySelector(s);
    ed.loadProject({ project: { id: 'P97', title: 'x', entry: 'v' },
      graph: { nodes: [{ id: 'A', name: 'Alpha' }, { id: 'B', name: 'Beta' }], edges: [{ id: 'e', rel: 'flow', from: 'A', to: 'B' }] },
      diagrams: [{ meta: { id: 'v', title: 'v', caption: '説明の文。'.repeat(20) }, select: { rels: ['flow'] }, layout: { algorithm: 'layered' }, nodes: [], edges: [] }] });
    await wait(300);
    localStorage.removeItem('de-float2'); ed.applyFloat(); await wait(100);   // harness はペインで始めるので、既定（パネル）へ
    const tabs = [...q('[data-role="left-tabs"]').querySelectorAll('.de-tab:not([hidden])')].map(b => b.textContent);
    const inHead = !!q('[data-role="float-head-left"] [data-role="left-tabs"]');
    const menuBorder = getComputedStyle(q('.de-menu-label')).borderTopWidth;
    const float = ed.body.classList.contains('de-float');
    const leftBg = getComputedStyle(q('[data-role="nav-tree"]').parentElement).backgroundColor;
    const entBg = getComputedStyle(q('.de-entsec')).backgroundColor, sbBg = getComputedStyle(ed.sidebar).backgroundColor;
    const halo = getComputedStyle(q('[data-role="nav-tree"]')).textShadow !== 'none';
    const jp = getComputedStyle(ed.body.querySelector(':scope > .de-jsonpanel')), rightShadow = jp.textShadow, rightBg = jp.backgroundColor;
    const palClosed = q('[data-role="palette-window"]').classList.contains('de-collapsed');
    q('[data-role="palette"]').disabled = false; q('[data-role="palette"]').click(); await wait(50);
    const pw = q('[data-role="palette-window"]'), pr = pw.getBoundingClientRect(), sr = ed.sidebar.getBoundingClientRect();
    const palOpen = !pw.classList.contains('de-collapsed') && !!pw.querySelector('.de-palette') && pr.height > 80 && Math.abs(pr.bottom - sr.bottom) < 3;
    q('[data-role="palette-close"]').click(); await wait(50);
    const palClosedAgain = pw.classList.contains('de-collapsed');
    ed.setSelection?.([]); ed.renderInspector?.(); await wait(50);
    const keys = [...document.querySelectorAll('.de-inspsummary .de-inspsum-k')].map(k => k.textContent);
    const cap = q('.de-caption-row'), cr = cap?.getBoundingClientRect(), cv = cap?.querySelector('.de-inspsum-v').getBoundingClientRect();
    return { tabs, inHead, menuBorder, float, leftBg, entBg, sbBg, halo, rightShadow, rightBg, palClosed, palOpen, palClosedAgain, keys,
      capFull: !!cap && Math.abs(cv.width - cr.width) < 2 && cv.top > cap.querySelector('.de-inspsum-k').getBoundingClientRect().bottom - 1 };
  });
  ok('§97/§107 左の窓の見出しの行がタブ（FILES･ITEMS / DIAGRAMS）。中の見出しは無い', r.inHead && ['FILES/DIAGRAMS', 'ITEMS/DIAGRAMS'].includes(r.tabs.join('/')), JSON.stringify(r));
  ok('§97 メニューの 4 つは □ の枠で囲む', r.menuBorder === '1px', r.menuBorder);
  ok('§166 浮かぶパネルのときも左の窓は反転色の固定ペイン（暗い地）で、字に縁取りは付けない（§97 の透明・縁取りをやめた）', r.float && r.sbBg === 'rgb(14, 26, 21)' && r.entBg === 'rgba(0, 0, 0, 0)' && r.leftBg === 'rgba(0, 0, 0, 0)' && !r.halo, JSON.stringify([r.float, r.leftBg, r.entBg, r.sbBg, r.halo]));
  ok('§148 右の窓の字に縁取り（text-shadow）を付けない・窓は透明のまま', r.float && r.rightShadow === 'none' && r.rightBg === 'rgba(0, 0, 0, 0)', JSON.stringify([r.float, r.rightShadow, r.rightBg]));
  ok('§97 パレットはアイコンで左下に窓が出て、× で閉じる', r.palClosed && r.palOpen && r.palClosedAgain, JSON.stringify(r));
  ok('§97 図の要約は 種類・数・説明だけで、説明は見出しの下に欄の幅いっぱい',
    JSON.stringify(r.keys) === JSON.stringify(['種類', '数', '説明']) && r.capFull, JSON.stringify([r.keys, r.capFull]));
  await g97.close();
}

// §110 地と光は全用途で 1 つ（2D の地＝CAD の舞台＝--de-stage）。キャンバスは透明で光が見える
{
  const g110 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g110.on('pageerror', e => errors.push('g110: ' + e.message.slice(0, 160)));
  await g110.goto(BASE + APP); await g110.waitForTimeout(900);
  await g110.evaluate(() => { localStorage.removeItem('de-float2'); });
  await g110.goto(BASE + APP); await g110.waitForTimeout(900);
  const r = await g110.evaluate(() => {
    const vp = document.querySelector('.de-viewport'), cv = document.querySelector('svg.de-canvas');
    const host = document.createElement('div'); host.className = 'de-stl-host';
    const body = document.querySelector('.de-body'); body.classList.add('de-stl-on', 'de-float'); body.appendChild(host);   // 地の CSS だけを見る
    const out = { float: body.classList.contains('de-float'), vp: getComputedStyle(vp).backgroundImage, stl: getComputedStyle(host).backgroundImage, vpC: getComputedStyle(vp).backgroundColor, stlC: getComputedStyle(host).backgroundColor, canvas: getComputedStyle(cv).backgroundColor };
    host.remove(); body.classList.remove('de-stl-on');
    return out;
  });
  ok('§110/§166 2D の地と CAD の舞台は同じ地（--de-stage・白の無地。灰のグラデーションはやめた）で、2D のキャンバスは透明',
    r.float && r.vp === 'none' && r.stl === 'none' && r.vpC === r.stlC && r.vpC === 'rgb(255, 255, 255)' && r.canvas === 'rgba(0, 0, 0, 0)', JSON.stringify(r).slice(0, 400));
  await g110.close();
}

// §122/§133 浮かぶパネル: 右の欄の下端は左の欄の下端とそろい、上端も左とそろう（縦に長い）・幅は既定 300px 以下
{
  const g122 = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  g122.on('pageerror', e => errors.push('g122: ' + e.message.slice(0, 160)));
  await g122.goto(BASE + APP); await g122.waitForTimeout(900);
  const r = await g122.evaluate(async () => {
    localStorage.removeItem('de-float2'); localStorage.removeItem('de-float-pos4');
    window.diagramEditor.applyFloat(); await new Promise(r => setTimeout(r, 200));   // harness はペインで始めるので、既定（パネル）へ
    const b = sel => { const e = document.querySelector(sel); if (!e) return null; const q = e.getBoundingClientRect(); return { top: Math.round(q.top), bottom: Math.round(q.bottom), w: Math.round(q.width) }; };
    return { float: document.querySelector('.de-body').classList.contains('de-float'), hdr: Math.round(document.querySelector('.de-header').getBoundingClientRect().bottom), left: b('.de-body > .de-sidebar'), right: b('.de-body > .de-jsonpanel'), screen: window.diagramEditor.layoutScreenNow?.() };
  });
  ok('§132 詰める形は左右のパネルの外の空きで測る（1500×900 でパネルありなら 3:2 より縦長）', r.screen > 0.3 && r.screen < 1.5, String(r.screen));
  ok('§122/§166 左の欄は上のツールバーの下から下端までの固定ペイン、右の欄はその高さの中に収まる（浮いたまま）', r.float && r.left && r.right && r.left.top === r.hdr && r.left.bottom >= 895 && r.right.bottom <= r.left.bottom, JSON.stringify(r));
  ok('§133 左右とも既定の幅は 300px（右は縦に長い）', r.right && r.left && r.right.top - r.left.top <= 14 && r.right.w === 300 && r.left.w === 300, JSON.stringify(r));
  await g122.close();
}

// §120 携帯（≤720px）でも 2D の地は同じ光（--de-stage）・キャンバスは透明（以前は無地の紙色だった）
{
  const g120 = await browser.newPage({ viewport: { width: 390, height: 844 } });
  g120.on('pageerror', e => errors.push('g120: ' + e.message.slice(0, 160)));
  await g120.goto(BASE + APP); await g120.waitForTimeout(900);
  const r = await g120.evaluate(() => {
    const vp = document.querySelector('.de-viewport'), cv = document.querySelector('svg.de-canvas');
    return { float: document.querySelector('.de-body').classList.contains('de-float'), vp: getComputedStyle(vp).backgroundImage, vpC: getComputedStyle(vp).backgroundColor, canvas: getComputedStyle(cv).backgroundColor };
  });
  ok('§120/§166 携帯の幅でも 2D の地は --de-stage（白の無地）で、キャンバスは透明',
    r.vp === 'none' && r.vpC === 'rgb(255, 255, 255)' && r.canvas === 'rgba(0, 0, 0, 0)', JSON.stringify(r).slice(0, 300));
  await g120.close();
}

// §149 ブラウザなしの書き出し（bin/lib/render_svg.mjs）は、画面の描き手と同じ絵になる:
// 同じ JSON を画面で開いて書き出した SVG と、node で書き出した SVG で、箱・線・字の位置と中身が一致する
{
  const { renderSvg } = await import('../bin/lib/render_svg.mjs');
  const g149 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g149.on('pageerror', e => errors.push('g149: ' + e.message.slice(0, 160)));
  await g149.goto(`${BASE}${APP}?src=${UP}${ENGINE_REL}/verification/fixtures/sample_structure.json`); await g149.waitForTimeout(1200);
  const shots = await g149.evaluate(async () => {
    const ed = window.diagramEditor, out = [];
    const json = ed.projectJSON();
    for (const d of ed.project.diagrams.slice(0, 4)) {
      ed.openDiagram?.(d.meta.id); await new Promise(r => setTimeout(r, 250));
      if (ed.renderer?.exportSVG && ed.renderer.svg?.dataset.renderer === 'flat') out.push({ id: d.meta.id, svg: ed.renderer.exportSVG() });
    }
    return { json, out };
  });
  const num = v => Math.round(parseFloat(v) * 10) / 10;
  const at = (tag, k) => { const m = new RegExp(`\\s${k}="([^"]*)"`).exec(tag); return m ? m[1] : ''; };
  const parts = svg => {
    const body = svg.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<defs>[\s\S]*?<\/defs>/, '');
    return {
      boxes: [...body.matchAll(/<rect[^>]*class="de-node-shape[^>]*>/g)].map(m => ['x', 'y', 'width', 'height'].map(k => num(at(m[0], k))).join(',')),
      lines: [...body.matchAll(/<path[^>]*class="de-edge"[^>]*>/g)].map(m => at(m[0], 'd')),
      texts: [...body.matchAll(/<text[^>]*class="de-(?:node|edge)-label[^>]*>([^<]*)/g)].map(m => `${num(at(m[0], 'x'))},${num(at(m[0], 'y'))}:${m[1]}`),
    };
  };
  let same = 0; const diffs = [];
  for (const s of shots.out) {
    const a = parts(s.svg), b = parts(renderSvg(JSON.parse(shots.json), { view: s.id }));
    const bad = ['boxes', 'lines', 'texts'].filter(k => a[k].length === 0 && k !== 'lines' || JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    if (bad.length) { const k = bad[0], i = a[k].findIndex((v, j) => v !== b[k][j]); diffs.push(`${s.id}.${k}[${i}] 画面=${a[k][i]} node=${b[k][i]}（${a[k].length}/${b[k].length}）`); } else same++;
  }
  ok('§149 ブラウザなしで書き出した絵は、画面の書き出しと箱・線・字の位置と中身が一致する（見本の図）',
    shots.out.length >= 2 && same === shots.out.length, `${same}/${shots.out.length} ${diffs.join(' | ').slice(0, 400)}`);
  await g149.close();
}

// §151 工程線（layout.algorithm: "process"）: 画面でもドットと線で描き、押すと選べる・動かせない・書き出しと同じ絵
{
  const { renderSvg } = await import('../bin/lib/render_svg.mjs');
  const g151 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g151.on('pageerror', e => errors.push('g151: ' + e.message.slice(0, 160)));
  await g151.goto(`${BASE}${APP}?src=${UP}${ENGINE_REL}/verification/fixtures/process_line.json`); await g151.waitForTimeout(1200);
  const r = await g151.evaluate(async () => {
    const ed = window.diagramEditor, w = ed.renderer.world;
    const dot = w.querySelector('[data-kind="node"][data-id="S7"] .de-proc-dot').getBoundingClientRect();
    const before = ed.projectJSON();
    const at = { clientX: dot.x + dot.width / 2, clientY: dot.y + dot.height / 2, bubbles: true, button: 0, pointerId: 1 };
    const hit = ed.renderer.hitTest(at.clientX, at.clientY);
    const svgEl = ed.renderer.svg;
    svgEl.dispatchEvent(new PointerEvent('pointerdown', at));
    svgEl.dispatchEvent(new PointerEvent('pointermove', { ...at, clientX: at.clientX + 80, clientY: at.clientY + 40 }));
    svgEl.dispatchEvent(new PointerEvent('pointerup', { ...at, clientX: at.clientX + 80, clientY: at.clientY + 40 }));
    await new Promise(r => setTimeout(r, 200));
    return {
      dots: w.querySelectorAll('.de-proc-dot').length, boxes: w.querySelectorAll('.de-node-shape').length, edges: w.querySelectorAll('.de-edge').length,
      hit, sel: ed.selection, selected: !!w.querySelector('[data-id="S7"] .de-proc-hit.de-selected'), same: ed.projectJSON() === before,
      handles: !!w.querySelector('#de-rs-handles'), svg: ed.renderer.exportSVG(), json: before,
      nowFill: getComputedStyle(w.querySelector('[data-id="S7"] .de-proc-dot')).fill, doneFill: getComputedStyle(w.querySelector('[data-id="S1"] .de-proc-dot')).fill,
    };
  });
  ok('§151 画面でも工程線はドット 9 つと線で描き、箱と箱の線は描かない', r.dots === 9 && r.boxes === 0 && r.edges === 0, JSON.stringify({ dots: r.dots, boxes: r.boxes, edges: r.edges }));
  ok('§151 ドットを押すとその箱を選ぶ（選んだ印が付く）。引いても動かず、JSON は変わらない・大きさのつまみは出ない',
    r.hit?.kind === 'node' && r.hit.id === 'S7' && r.sel?.id === 'S7' && r.selected && r.same && !r.handles, JSON.stringify({ hit: r.hit, sel: r.sel, selected: r.selected, same: r.same, handles: r.handles }));
  ok('§151 進行中のドットはアクセント色・完了のドットは線の色（別の色）', r.nowFill !== r.doneFill && /rgb/.test(r.nowFill), `${r.nowFill} / ${r.doneFill}`);
  const pick = svg => ({ dots: [...svg.matchAll(/<circle[^>]*class="de-proc-dot"[^>]*>/g)].map(m => ['cx', 'cy', 'r'].map(k => Math.round(parseFloat((new RegExp(`\\s${k}="([^"]*)"`).exec(m[0]) || [])[1]) * 10) / 10).join(',')),
    lines: [...svg.matchAll(/<path[^>]*class="de-proc-line[^>]*>/g)].map(m => (/\sd="([^"]*)"/.exec(m[0]) || [])[1]),
    texts: [...svg.matchAll(/<text[^>]*class="de-proc-(?:label|sub)"[^>]*>([^<]*)/g)].map(m => m[1]) });
  const a = pick(r.svg), b = pick(renderSvg(JSON.parse(r.json)));
  ok('§151 ブラウザなしの書き出しは、画面の工程線とドット・線・字が一致する', a.dots.length === 9 && JSON.stringify(a) === JSON.stringify(b),
    `${a.dots.length}/${b.dots.length} ${a.lines.length}/${b.lines.length} ${a.texts.length}/${b.texts.length} ${a.dots[0]}|${b.dots[0]}`);
  await g151.close();
}

// §152 シーケンス図（layout.algorithm: "sequence"）: 画面でも同じ絵・押すと選ぶ・動かせない・書き出しと一致
{
  const { renderSvg } = await import('../bin/lib/render_svg.mjs');
  const g152 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  g152.on('pageerror', e => errors.push('g152: ' + e.message.slice(0, 160)));
  await g152.goto(`${BASE}${APP}?src=${UP}${ENGINE_REL}/verification/fixtures/sequence.json`); await g152.waitForTimeout(1200);
  const r = await g152.evaluate(async () => {
    const ed = window.diagramEditor, w = ed.renderer.world, svgEl = ed.renderer.svg;
    const before = ed.projectJSON();
    const svg0 = ed.renderer.exportSVG(), opacity = getComputedStyle(w.querySelector('[data-kind="edge"][data-id="m1"]')).opacity;   // 選ぶ前の絵
    const press = async (sel, drag) => {
      const b = w.querySelector(sel).getBoundingClientRect();
      const at = { clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, bubbles: true, button: 0, pointerId: 1 };
      const hit = ed.renderer.hitTest(at.clientX, at.clientY);
      svgEl.dispatchEvent(new PointerEvent('pointerdown', at));
      if (drag) svgEl.dispatchEvent(new PointerEvent('pointermove', { ...at, clientX: at.clientX + 80, clientY: at.clientY + 40 }));
      svgEl.dispatchEvent(new PointerEvent('pointerup', drag ? { ...at, clientX: at.clientX + 80, clientY: at.clientY + 40 } : at));
      await new Promise(r => setTimeout(r, 200));
      return { hit, sel: ed.selection };
    };
    const node = await press('[data-kind="node"][data-id="lead"] .de-node-shape', true);
    const nodeMark = !!w.querySelector('[data-id="lead"] .de-node-shape.de-selected'), handles = !!w.querySelector('#de-rs-handles');
    const edge = await press('[data-kind="edge"][data-id="m2"] .de-seq-hit', true);
    return {
      actors: w.querySelectorAll('.de-seq-actor').length, lines: w.querySelectorAll('.de-seq-line').length, frames: w.querySelectorAll('.de-seq-frame').length, plain: w.querySelectorAll('.de-edge').length,
      node, nodeMark, handles, edge, edgeMark: !!w.querySelector('[data-id="m2"] .de-seq-line.de-selected'), wp: !!w.querySelector('#de-wp-handles'),
      same: ed.projectJSON() === before, svg: svg0, json: before, opacity,
    };
  });
  ok('§152 画面でもシーケンス図は登場者 5・矢印 10・枠 3 で描き、ふつうの線は描かない', r.actors === 5 && r.lines === 10 && r.frames === 3 && r.plain === 0, JSON.stringify({ a: r.actors, l: r.lines, f: r.frames, p: r.plain }));
  ok('§152 登場者を押すと選ぶ。引いても動かず、大きさのつまみは出ない', r.node.hit?.kind === 'node' && r.node.sel?.id === 'lead' && r.nodeMark && !r.handles, JSON.stringify({ n: r.node, m: r.nodeMark, h: r.handles }));
  ok('§152 矢印を押すとそのやりとりを選ぶ。曲げるつまみは出ず、JSON は変わらない', r.edge.hit?.kind === 'edge' && r.edge.sel?.kind === 'edge' && r.edge.sel.id === 'm2' && r.edgeMark && !r.wp && r.same, JSON.stringify({ e: r.edge, m: r.edgeMark, wp: r.wp, same: r.same }));
  ok('§152 矢印は薄くならない（線が多い図の「静かな線」から外す）', r.opacity === '1', r.opacity);
  const pick = svg => ({ lines: [...svg.matchAll(/<path[^>]*class="de-seq-line"[^>]*>/g)].map(m => (/\sd="([^"]*)"/.exec(m[0]) || [])[1]),
    texts: [...svg.matchAll(/<text[^>]*class="de-seq-(?:name|sub|label|title)"[^>]*>([^<]*)/g)].map(m => m[1]),
    frames: [...svg.matchAll(/<rect[^>]*class="de-seq-frame"[^>]*>/g)].map(m => ['x', 'y', 'width', 'height'].map(k => (new RegExp(`\\s${k}="([^"]*)"`).exec(m[0]) || [])[1]).join(',')) });
  const a = pick(r.svg), b = pick(renderSvg(JSON.parse(r.json)));
  ok('§152 ブラウザなしの書き出しは、画面のシーケンス図と矢印・字・枠が一致する', a.lines.length === 10 && JSON.stringify(a) === JSON.stringify(b),
    `${a.lines.length}/${b.lines.length} ${a.texts.length}/${b.texts.length} ${a.frames[0]}|${b.frames[0]}`);
  await g152.close();
}

// §157 アイデアの入口: ?new で白紙 → ペンで描く → 画像を貼る → AI に送る（受け口は偽物）
{
  const g157 = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  g157.on('pageerror', e => errors.push('g157: ' + e.message.slice(0, 160)));
  await g157.addInitScript(() => { window.__sent = []; window.lifeReply = { send: (t, o) => { window.__sent.push({ t, o }); return Promise.resolve({ ok: true }); } }; });
  await g157.goto(`${BASE}${APP}?new`); await g157.waitForTimeout(1000);
  const blank = await g157.evaluate(() => ({ n: window.diagramEditor.model.nodes.length, pen: window.diagramEditor.armedType, send: !document.querySelector('[data-role="send-idea"]').hidden }));
  ok('§157 ?new は白紙の図で開き、ペンを持ち、「AI に送る」を出す', blank.n === 0 && blank.pen === 'ink' && blank.send, JSON.stringify(blank));
  const vb = await (await g157.$('.de-viewport')).boundingBox();
  const cx = vb.x + vb.width / 2, cy = vb.y + vb.height / 2;
  await g157.mouse.move(cx - 120, cy); await g157.mouse.down();
  for (let i = 0; i <= 24; i++) await g157.mouse.move(cx - 120 + i * 10, cy + 40 * Math.sin(i / 4));
  await g157.mouse.up();
  const ink = await g157.evaluate(() => { const n = window.diagramEditor.model.nodes[0]; return n && { type: n.type, pts: n.points.length, inside: n.points.every(q => q[0] >= 0 && q[1] >= 0 && q[0] <= n.w && q[1] <= n.h), size: n.inkSize, w: n.w, h: n.h, drawn: !!window.diagramEditor.renderer.world.querySelector(`[data-id="${n.id}"] .de-pen-line`) }; });
  ok('§157 ペンの線は 1 つの箱（type: ink）に点の並びで入り、点は箱の中・描いた絵が出る', ink?.type === 'ink' && ink.pts >= 10 && ink.inside && ink.size[0] === ink.w && ink.drawn, JSON.stringify(ink));
  const img = await g157.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 1600; c.height = 800; c.getContext('2d').fillRect(0, 0, 1600, 800);
    const bl = await new Promise(ok => c.toBlob(ok, 'image/png'));
    const id = await window.diagramEditor.addImage(bl);
    const n = window.diagramEditor.model.nodes.find(x => x.id === id);
    return { type: n.type, w: n.w, h: n.h, jpeg: n.src.startsWith('data:image/jpeg'), shown: !!window.diagramEditor.renderer.world.querySelector(`[data-id="${id}"] image`) };
  });
  ok('§157 貼った画像は type: image の箱（長い辺 800px に縮めた data URL・表示は幅 400）', img.type === 'image' && img.w === 400 && img.h === 200 && img.jpeg && img.shown, JSON.stringify(img));
  await g157.click('[data-role="send-idea"]'); await g157.waitForTimeout(300);
  const sent = await g157.evaluate(() => { const s = window.__sent[0]; const m = s && /```json\n([\s\S]*)\n```/.exec(s.t); const j = m && JSON.parse(m[1]); return s && { o: s.o, types: j?.diagrams?.[0]?.nodes?.map(n => n.type) }; });
  ok('§157 「AI に送る」は kind: idea・sheet: ideas で、本文に図の JSON（ink と image）を入れる', sent?.o?.kind === 'idea' && sent.o.sheet === 'ideas' && JSON.stringify(sent.types) === '["ink","image"]', JSON.stringify(sent));
  await g157.goto(`${BASE}${APP}`); await g157.waitForTimeout(800);
  const plain = await g157.evaluate(() => ({ n: window.diagramEditor.model.nodes.length, send: document.querySelector('[data-role="send-idea"]')?.hidden }));
  ok('§157 ? なしで開いたときは今までどおり（見本の図・「AI に送る」は出さない）', plain.n > 0 && plain.send === true, JSON.stringify(plain));
  await g157.close();
}

// §158 埋め込み: 外から歩を指定する tourStep・歩が変わったら de:tourstep・歩の zoom で箱に寄せる（携帯の幅）
{
  const g158 = await browser.newPage({ viewport: { width: 390, height: 760 } });
  g158.on('pageerror', e => errors.push('g158: ' + e.message.slice(0, 160)));
  const nodes = Array.from({ length: 24 }, (_, i) => ({ id: 'N' + i, name: 'Box ' + i }));
  const edges = nodes.slice(1).map((n, i) => ({ id: 'e' + i, rel: 'flow', from: 'N' + Math.floor(i / 3), to: n.id }));
  const proj = { project: { id: 'P158', title: 'x', entry: 'ov',
      tours: [{ id: 't', name: 't', steps: [{ view: 'ov', note: '全体' }, { view: 'ov', focus: 'N20', zoom: true }, { view: 'ov', focus: 'N5' }, { view: 'ov', focus: 'N7', zoom: 1.5 }] }] },
    graph: { nodes, edges }, diagrams: [{ meta: { id: 'ov', title: 'ov' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'TB' }, nodes: [], edges: [] }] };
  await g158.goto(BASE + APP); await g158.waitForTimeout(1000);
  const r = await g158.evaluate(async (p) => {
    const ed = window.diagramEditor, got = [];
    window.addEventListener('de:tourstep', e => got.push(e.detail));
    ed.loadProject(structuredClone(p)); await new Promise(r => setTimeout(r, 300));
    const k0 = ed.renderer.view.k;
    const s1 = ed.tourStep(1);
    const s2 = ed.tourStep(2); await new Promise(r => setTimeout(r, 200));
    const box = id => document.querySelector(`[data-kind="node"][data-id="${id}"] .de-node-shape`).getBoundingClientRect();
    const vp = ed.renderer.container.getBoundingClientRect();
    const b2 = box('N20'), k2 = ed.renderer.view.k;
    const centered = Math.abs(b2.left + b2.width / 2 - (vp.left + vp.width / 2)) < 2 && Math.abs(b2.top + b2.height / 2 - (vp.top + vp.height / 2)) < 2;
    ed.tourStep(3); const k3 = ed.renderer.view.k;
    ed.tourStep(4); const k4 = ed.renderer.view.k;
    const back = ed.tourStep(9);
    return { s1, s2, k0, k2, k3, k4, w2: b2.width, vw: vp.width, centered, back, got: got.map(d => `${d.tour}:${d.step}/${d.n}:${d.focus}`) };
  }, proj);
  ok('§158 tourStep(n) で外から歩を指定でき（1 から・範囲外は端）、歩が変わるたびに de:tourstep が出る',
    r.s1 === 1 && r.s2 === 2 && r.back === 4 && JSON.stringify(r.got) === JSON.stringify(['t:1/4:null', 't:2/4:N20', 't:3/4:N5', 't:4/4:N7', 't:4/4:N7']), JSON.stringify(r));
  ok('§158 zoom: true の歩は箱を真ん中に寄せ、図の欄の幅の 4 割ほどまで拡大する（全体表示より大きい）',
    r.centered && r.k2 > r.k0 && r.w2 > r.vw * 0.35 && r.w2 < r.vw * 0.5, JSON.stringify(r));
  ok('§158 zoom の無い歩は倍率を変えず、数の zoom はその倍率', r.k3 === r.k2 && r.k4 === 1.5, JSON.stringify(r));
  await g158.close();
}

// §159 埋め込み（?embed=1）: 中央の図とツアーの吹き出しだけ・ライト固定。無いときは今まで通り
{
  const proj = { project: { id: 'P159', title: 'x', entry: 'ov', theme: 'dark',
      tours: [{ id: 't', name: 't', steps: [{ view: 'ov', note: '全体' }, { view: 'ov', focus: 'B' }] }] },
    graph: { nodes: [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }], edges: [{ id: 'e', rel: 'flow', from: 'A', to: 'B' }] },
    diagrams: [{ meta: { id: 'ov', title: 'ov' }, select: { rels: ['flow'] }, layout: { algorithm: 'layered', direction: 'TB' }, nodes: [], edges: [] }] };
  const look = async (q) => {
    const g = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    g.on('pageerror', e => errors.push('g159: ' + e.message.slice(0, 160)));
    await g.goto(BASE + APP + q); await g.waitForTimeout(1000);
    const r = await g.evaluate(async (p) => {
      const ed = window.diagramEditor;
      ed.loadProject(structuredClone(p)); await new Promise(r => setTimeout(r, 300));
      ed.tourStep(2); await new Promise(r => setTimeout(r, 200));
      const shown = sel => [...document.querySelectorAll(sel)].some(el => el.offsetParent !== null || getComputedStyle(el).position === 'fixed' && getComputedStyle(el).display !== 'none');
      const vp = document.querySelector('.de-viewport').getBoundingClientRect();
      return { theme: document.documentElement.dataset.theme,
        hidden: ['.de-header', '.de-sidebar', '.de-hsplit', '.de-jsonpanel', '.de-status'].filter(s => !shown(s)),
        tour: shown('.de-tourbar'), node: !!document.querySelector('[data-kind="node"][data-id="B"]'), vw: Math.round(vp.width), vh: Math.round(vp.height) };
    }, proj);
    await g.close(); return r;
  };
  const e = await look('?embed=1'), n = await look('');
  ok('§159 ?embed=1 はメニュー・左右の窓・つまみ・状態行を出さず、図が画面いっぱい・ツアーの吹き出しは出る',
    e.hidden.length === 5 && e.tour && e.node && e.vw >= 1090, JSON.stringify(e));
  ok('§159 ?embed=1 はプロジェクトが dark でもライト。無いときは今まで通り（dark・メニューあり）',
    e.theme === 'light' && n.theme === 'dark' && !n.hidden.includes('.de-header') && n.tour, JSON.stringify({ e, n }));
}

// §161 シーケンス図の登場者の行は、下へ送っても画面の上に残る（携帯の幅）
{
  const g161 = await browser.newPage({ viewport: { width: 390, height: 700 } });
  g161.on('pageerror', e => errors.push('g161: ' + e.message.slice(0, 160)));
  await g161.goto(`${BASE}${APP}?embed=1&src=${UP}${ENGINE_REL}/verification/fixtures/sequence.json`); await g161.waitForTimeout(1200);
  const r = await g161.evaluate(async () => {
    const R = window.diagramEditor.renderer, row = document.querySelector('.de-seq-headrow'), top = () => document.querySelector('.de-seq-actor rect').getBoundingClientRect().top;
    const vp = R.container.getBoundingClientRect();
    const t0 = top(), s0 = row.classList.contains('de-stuck');
    R.setView({ k: 1.2, x: 0, y: -250 }); await new Promise(r => setTimeout(r, 80));
    const t1 = top(), s1 = row.classList.contains('de-stuck'), box = document.querySelector('.de-seq-actor rect').getBoundingClientRect();
    const hit = R.hitTest(box.left + box.width / 2, box.top + box.height / 2);
    R.fit(); await new Promise(r => setTimeout(r, 80));
    return { vpTop: vp.top, t0, s0, t1, s1, hit, s2: row.classList.contains('de-stuck') };
  });
  ok('§161 下へ送ると登場者の行が画面の上に残り（帯つき）、押せば選べる。送らなければ元の位置で帯は出ない',
    !r.s0 && r.t0 > r.vpTop + 6 && r.s1 && Math.abs(r.t1 - (r.vpTop + 6)) < 1.5 && r.hit?.kind === 'node' && !r.s2, JSON.stringify(r));
  await g161.close();
}

// §162 メモの表示: ?memo=1 は道具と保存だけ → 手描き・矢印・四角 → 保存（受け口は偽物）。スライドの枠は掴めない
{
  const g162 = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  g162.on('pageerror', e => errors.push('g162: ' + e.message.slice(0, 160)));
  await g162.addInitScript(() => { window.__sent = []; window.lifeReply = { send: (t, o) => { window.__sent.push({ t, o }); return Promise.resolve({ ok: true }); } }; });
  await g162.goto(`${BASE}${APP}?memo=1&to=idea`); await g162.waitForTimeout(1000);
  const open = await g162.evaluate(() => ({ hdr: getComputedStyle(document.querySelector('.de-header')).display, side: getComputedStyle(document.querySelector('.de-sidebar')).display,
    tools: [...document.querySelectorAll('.de-memobar [data-tool]')].map(b => b.dataset.tool).join(','), pen: window.diagramEditor.armedType, slide: window.diagramEditor.model.nodes.map(n => n.id).join(','), theme: window.diagramEditor.resolveTheme(),
    bg: getComputedStyle(document.querySelector('.de-viewport')).backgroundImage + '|' + getComputedStyle(document.querySelector('.de-viewport')).backgroundColor, title: !!document.querySelector('.de-memo-title'), saves: [...document.querySelectorAll('.de-memofoot [data-role^="memo-save"]')].length }));
  ok('§162 ?memo=1 はメニューと左右の窓を出さず、道具 8 つ＋画像とペンを持った白紙で開く（いつもスライドの枠・地は 1 色・題の欄なし・保存は 1 つ）',
    open.hdr === 'none' && open.side === 'none' && open.tools === 'select,pen,line,arrow,shape,text,connect,erase' && open.pen === 'ink' && open.slide === 'slide' && open.theme === 'light' && open.bg === 'none|rgb(247, 246, 243)' && !open.title && open.saves === 1, JSON.stringify(open));
  const vb = await (await g162.$('.de-viewport')).boundingBox();
  const cx = vb.x + vb.width / 2, cy = vb.y + vb.height / 2;
  await g162.mouse.move(cx - 100, cy); await g162.mouse.down();
  for (let i = 0; i <= 20; i++) await g162.mouse.move(cx - 100 + i * 8, cy + 30 * Math.sin(i / 3));
  await g162.mouse.up();
  await g162.click('[data-role="memo-arrow"]');
  await g162.mouse.move(cx - 60, cy + 80); await g162.mouse.down(); await g162.mouse.move(cx + 20, cy + 100, { steps: 5 }); await g162.mouse.up();
  await g162.click('[data-role="memo-line"]');
  await g162.mouse.move(cx - 60, cy + 120); await g162.mouse.down(); await g162.mouse.move(cx + 20, cy + 140, { steps: 5 }); await g162.mouse.up();
  await g162.click('[data-role="memo-shape"]'); await g162.click('.de-memo-pop [data-role="memo-rect"]'); await g162.mouse.click(cx + 90, cy + 100);
  const drawn = await g162.evaluate(() => { const E = window.diagramEditor; return { nodes: E.model.nodes.map(n => n.type + (n.points ? n.points.length : '')).join(','), rect: E.model.nodes.at(-1).style?.fill, ports: E.model.nodes.at(-1).ports.length,
    tool: document.querySelector('.de-memobar [aria-pressed="true"][data-tool]')?.dataset.tool }; });
  ok('§162 手描き・矢印（5 点）・直線（2 点）は ink、四角は塗らない箱。箱を置いたら「選ぶ」に戻る',
    /^rect,ink\d+,ink5,ink2,rect$/.test(drawn.nodes) && drawn.rect === 'transparent' && drawn.ports === 0 && drawn.tool === 'select', JSON.stringify(drawn));
  await g162.mouse.move(vb.x + 40, vb.y + vb.height / 2); await g162.mouse.down(); await g162.mouse.move(vb.x + 120, vb.y + vb.height / 2 + 40, { steps: 4 }); await g162.mouse.up();
  const still = await g162.evaluate(() => { const n = window.diagramEditor.model.nodes[0]; return { id: n.id, x: n.x, y: n.y, sel: window.diagramEditor.selection?.id || null }; });
  ok('§162 スライドの枠（id: slide・960×540）は掴めず動かない', still.id === 'slide' && still.x === 0 && still.y === 0 && still.sel !== 'slide', JSON.stringify(still));
  await g162.click('[data-role="memo-text"]'); await g162.mouse.click(cx - 150, cy - 120); await g162.waitForTimeout(250);
  const typing = await g162.evaluate(() => ({ ed: !!window.diagramEditor.inlineEditor, tag: document.activeElement?.tagName }));
  await g162.keyboard.type('あ'); await g162.keyboard.press('Escape'); await g162.waitForTimeout(100);
  await g162.evaluate(() => { const E = window.diagramEditor; const i = E.model.nodes.findIndex(n => n.type === 'text'); if (i >= 0) { E.model.nodes.splice(i, 1); E.commit(); } });
  ok('§162 文字は置いたらすぐ打てる（入力欄が開く）', typing.ed && typing.tag === 'TEXTAREA', JSON.stringify(typing));
  // 消しゴム: 直線の上を縦になぞると、その 1 本だけ消える。戻すで帰る（上で画面を動かしたので、線の今の位置を図から取る）
  await g162.click('[data-role="memo-erase"]');
  const lp = await g162.evaluate(() => { const E = window.diagramEditor, n = E.model.nodes.find(x => x.points?.length === 2), v = E.renderer.getView(), r = E.viewport.getBoundingClientRect(); return { x: r.left + v.x + (n.x + n.w / 2) * v.k, y: r.top + v.y + (n.y + n.h / 2) * v.k }; });
  await g162.mouse.move(lp.x, lp.y - 20); await g162.mouse.down(); await g162.mouse.move(lp.x, lp.y + 20, { steps: 8 }); await g162.mouse.up();
  const er = await g162.evaluate(() => { const E = window.diagramEditor; const a = E.model.nodes.map(n => n.type + (n.points ? n.points.length : '')).join(','); E.undo(); return { a, b: E.model.nodes.map(n => n.type + (n.points ? n.points.length : '')).join(','), tool: document.querySelector('.de-memobar [aria-pressed="true"][data-tool]')?.dataset.tool }; });
  ok('§162 消しゴムは、なぞった線を 1 本だけ消す（枠は残る・戻すで帰る・道具は持ったまま）', /^rect,ink\d+,ink5,rect$/.test(er.a) && /^rect,ink\d+,ink5,ink2,rect$/.test(er.b) && er.tool === 'erase', JSON.stringify(er));
  await g162.click('[data-role="memo-save"]'); await g162.waitForTimeout(300);
  const sent = await g162.evaluate(() => { const s = window.__sent[0]; const m = s && /```json\n([\s\S]*)\n```/.exec(s.t); const j = m && JSON.parse(m[1]); return s && { o: s.o, title: s.t.split('\n')[0], to: /\n宛先: (\S+)/.exec(s.t)?.[1], svg: /```svg\n<svg[\s\S]*?<\/svg>\n```/.test(s.t), pen: /\.de-pen-line\s*\{[^}]*stroke/.test(s.t), n: j?.diagrams?.[0]?.nodes?.length, said: document.querySelector('.de-memo-said').textContent }; });
  ok('§162 保存は kind: idea で、題・宛先・絵（SVG）・図の JSON を 1 通に入れ、画面に結果を出す',
    sent?.o?.kind === 'idea' && sent.o.sheet === 'ideas' && /^# 手描きメモ \d{4}-\d\d-\d\d \d\d:\d\d$/.test(sent.title) && sent.to === 'idea' && sent.svg && sent.pen && sent.n === 5 && /保存しました/.test(sent.said), JSON.stringify(sent));
  // 資料のスライドから開いたとき（to が page:…）は、保存のときに行き先を選ぶ
  await g162.goto('about:blank'); await g162.goto(`${BASE}${APP}?memo=1#to=${encodeURIComponent('page:docs/talks/demo/deck.json#s2')}`); await g162.waitForTimeout(1000);   // 入口（memo.js）と同じ渡し方（# に行き先）
  await g162.evaluate(() => { window.__sent.length = 0; });
  await g162.mouse.move(cx - 100, cy); await g162.mouse.down(); await g162.mouse.move(cx, cy + 40, { steps: 6 }); await g162.mouse.up();
  const btns = await g162.evaluate(() => [...document.querySelectorAll('.de-memofoot [data-role^="memo-save"] .de-memo-l')].map(b => b.textContent).join('|'));
  await g162.click('[data-role="memo-save"]'); await g162.waitForTimeout(300);
  await g162.click('[data-role="memo-save-idea"]'); await g162.waitForTimeout(300);
  const two = await g162.evaluate(() => { const [a, b] = window.__sent; const j = a && JSON.parse((/```json\n([\s\S]*?)\n```/.exec(a.t) || [])[1] || 'null'); return { ka: a?.o?.kind, fa: a?.o?.filename, page: j?.page, item: j?.items?.[0]?.kind, slide: j?.items?.[0]?.slide, svg: /```svg\n<svg/.test(a?.t || ''), kb: b?.o?.kind, sb: b?.o?.sheet, to: /\n宛先: (\S+)/.exec(b?.t || '')?.[1] }; });
  ok('§162 スライドから開くと保存が 2 つ: 「このスライドへ」はページの直しの道（正本・スライド・絵つき）、「IDEA へ」は今までどおり',
    btns === 'IDEA へ保存|このスライドへ保存' && two.ka === 'page-edit' && two.fa === 'page-edit_demo.md' && two.page === 'docs/talks/demo/deck.json' && two.item === 'memo' && two.slide === 's2' && two.svg && two.kb === 'idea' && two.sb === 'ideas' && two.to === 'page:docs/talks/demo/deck.json#s2', btns + ' ' + JSON.stringify(two));
  // 携帯: 縦は道具も下の列も 1 行。横にしたら枠を描く場所に合わせ直し、道具は左右の縦の列へ
  await g162.setViewportSize({ width: 390, height: 700 }); await g162.waitForTimeout(500);
  const geo = () => g162.evaluate(() => { const E = window.diagramEditor, r = E.viewport.getBoundingClientRect(), v = E.renderer.getView(), q = s => document.querySelector(s).getBoundingClientRect();
    const rows = s => new Set([...document.querySelectorAll(s + ' .de-memo-btn')].map(b => Math.round(b.getBoundingClientRect().top))).size;
    const over = [...document.querySelectorAll('.de-memofoot .de-memo-btn, .de-memobar .de-memo-btn')].filter(b => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > innerWidth + 1).length;
    return { top: rows('.de-memobar'), foot: rows('.de-memofoot'), over, in: v.x >= -1 && v.y >= -1 && v.x + 960 * v.k <= r.width + 1 && v.y + 540 * v.k <= r.height + 1, fill: Math.max(960 * v.k / r.width, 540 * v.k / r.height) > 0.9, barL: q('.de-memobar').right <= r.left + 1, footR: q('.de-memofoot').left >= r.right - 1, vw: Math.round(r.width) }; });
  const port = await geo();
  await g162.setViewportSize({ width: 760, height: 340 }); await g162.waitForTimeout(600);
  const land = await geo();
  ok('§162 携帯の縦: 道具は 1 行・下の列も 1 行で、字がはみ出さない。スライドの枠は描く場所の中', port.top === 1 && port.foot === 1 && port.over === 0 && port.in && port.fill, JSON.stringify(port));
  ok('§162 携帯の横: 道具は左・保存は右の縦の列になり、枠は向きを変えた後も描く場所いっぱいに合う', land.barL && land.footR && land.over === 0 && land.in && land.fill && land.vw > 500, JSON.stringify(land));
  await g162.close();
}

// §163 メモの道具: 箱の字が箱と動く・図形の窓・つなぐ線・色と太さ・回す・複製と重なり・グループ・そろえる・保存した絵・携帯の帯
{
  const g163 = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  g163.on('pageerror', e => errors.push('g163: ' + e.message.slice(0, 160)));
  await g163.addInitScript(() => { window.__sent = []; window.lifeReply = { send: (t, o) => { window.__sent.push({ t, o }); return Promise.resolve({ ok: true }); } }; });
  await g163.goto(`${BASE}${APP}?memo=1&to=idea`); await g163.waitForTimeout(1000);
  const vb = await (await g163.$('.de-viewport')).boundingBox();
  const cx = vb.x + vb.width / 2, cy = vb.y + vb.height / 2;
  const at = i => g163.evaluate(i => { const E = window.diagramEditor, n = E.model.nodes.filter(x => x.id !== 'slide')[i], v = E.renderer.getView(), r = E.viewport.getBoundingClientRect(); return { x: r.left + v.x + (n.x + n.w / 2) * v.k, y: r.top + v.y + (n.y + n.h / 2) * v.k }; }, i);
  const put = async (k, x, y) => { await g163.click('[data-role="memo-shape"]'); await g163.click(`.de-memo-pop [data-role="memo-${k}"]`); await g163.mouse.click(x, y); };
  await g163.click('[data-role="memo-shape"]'); await g163.waitForTimeout(100);
  const pop = await g163.evaluate(() => [...document.querySelectorAll('.de-memo-pop [data-role]')].map(b => b.dataset.role.replace('memo-', '')).join(','));
  await g163.keyboard.press('Escape'); await g163.mouse.click(cx + 380, cy + 230);
  await put('rect', cx - 150, cy - 60);
  // 箱の上で「文字」→ 新しい部品を置かず、箱の字になる。動かすと字もついてくる
  await g163.click('[data-role="memo-text"]'); await g163.mouse.click(cx - 150, cy - 60); await g163.waitForTimeout(300);
  await g163.keyboard.type('hako'); await g163.keyboard.press('Enter'); await g163.waitForTimeout(150);
  const a0 = await at(0);
  await g163.mouse.move(a0.x, a0.y); await g163.mouse.down(); await g163.mouse.move(a0.x + 30, a0.y + 60, { steps: 5 }); await g163.mouse.up();
  const box = await g163.evaluate(() => { const ns = window.diagramEditor.model.nodes.filter(n => n.id !== 'slide'); return { n: ns.length, type: ns[0].type, label: ns[0].label, y: ns[0].y, texts: ns.filter(n => n.type === 'text').length }; });
  ok('§163 図形の窓は 7 種。箱の上で「文字」を使うと箱の字になり、箱を動かすと字も動く（文字の部品は増えない）',
    pop === 'rect,rounded,ellipse,triangle,diamond,callout,db' && box.n === 1 && box.type === 'rect' && box.label === 'hako' && box.texts === 0 && box.y > 200, pop + ' ' + JSON.stringify(box));
  // 吹き出し・円柱・ひし形を置き、つなぐ線で 1 本
  await put('callout', cx + 60, cy - 120); await put('db', cx + 240, cy - 120); await put('diamond', cx - 330, cy - 120);
  await g163.click('[data-role="memo-connect"]');
  const a = await at(0), b = await at(1);
  await g163.mouse.click(a.x, a.y); await g163.waitForTimeout(80); await g163.mouse.click(b.x, b.y); await g163.waitForTimeout(150);
  const con = await g163.evaluate(() => { const E = window.diagramEditor, e = E.model.edges[0], ns = E.model.nodes.filter(n => n.id !== 'slide'); return { types: ns.map(n => n.type).join(','), labels: ns.slice(1).map(n => n.label).join('|'), e: e && [e.from === ns[0].id, e.to === ns[1].id, e.kind, e.arrowEnd].join(','), path: (() => { const ed = document.querySelector('.de-viewport path.de-edge'), sl = document.querySelector('.de-viewport g[data-id="slide"]'); return !!ed && !!sl && !!(sl.compareDocumentPosition(ed) & Node.DOCUMENT_POSITION_FOLLOWING); })(), tool: document.querySelector('.de-memobar [aria-pressed="true"][data-tool]')?.dataset.tool }; });
  ok('§163 吹き出し・円柱・ひし形は字なしで置け、つなぐ線は元→先の順に押すとまっすぐな矢印を 1 本引いて（スライドの枠より上に描く）「選ぶ」に戻る',
    con.types === 'rect,callout,db,diamond' && con.labels === '||' && con.e === 'true,true,straight,arrow' && con.path && con.tool === 'select', JSON.stringify(con));
  // 選んだものの帯: 色・塗り・太さ・字の大きさ・回す
  await g163.mouse.click(cx + 380, cy + 230); await g163.waitForTimeout(80);
  const hid = await g163.evaluate(() => getComputedStyle(document.querySelector('.de-memosel')).display);
  await g163.mouse.click(a.x, a.y); await g163.waitForTimeout(120);
  const bar = await g163.evaluate(() => ({ disp: getComputedStyle(document.querySelector('.de-memosel')).display, align: getComputedStyle(document.querySelector('[data-role="memo-align"]')).display, tip: getComputedStyle(document.querySelector('.de-tip')).display }));
  const pick = async (role, item) => { await g163.click(`[data-role="${role}"]`); await g163.click(`.de-memo-pop [data-role="${item}"]`); };
  await pick('memo-fill', 'memo-fill-e8862e'); await pick('memo-stroke', 'memo-stroke-2f6fd0'); await pick('memo-width', 'memo-width-5'); await pick('memo-font', 'memo-font-28');
  await g163.click('[data-role="memo-rot-r"]'); await g163.click('[data-role="memo-rot-r"]'); await g163.waitForTimeout(80);
  const sty = await g163.evaluate(() => { const E = window.diagramEditor, n = E.model.nodes.find(x => x.label === 'hako'); return { s: [n.style.fill, n.style.stroke, n.style.strokeWidth, n.style.fontSize].join(','), rot: n.rotate, tf: document.querySelector(`.de-viewport g[data-id="${n.id}"]`)?.getAttribute('transform') || '', hs: document.querySelector('#de-rs-handles')?.getAttribute('transform') || '', sel: E.selection?.id === n.id }; });
  ok('§163 帯は選んだ間だけ出る。色・塗り・太さ・字の大きさが style に入り、回すと rotate（15° ずつ）で箱もつまみも回る（選んだまま）',
    hid === 'none' && bar.disp !== 'none' && bar.align === 'none' && bar.tip === 'none' && sty.s === '#e8862e,#2f6fd0,5,28' && sty.rot === 30 && /rotate\(30 /.test(sty.tf) && /rotate\(30 /.test(sty.hs) && sty.sel, hid + JSON.stringify(bar) + JSON.stringify(sty));
  // 回した箱も、見えている所を押せば選べる（当たりも回る）
  const hit = await g163.evaluate(() => { const E = window.diagramEditor, n = E.model.nodes.find(x => x.label === 'hako'), c = { x: n.x + n.w / 2, y: n.y + n.h / 2 }, t = 30 * Math.PI / 180, d = n.w / 2 - 6;
    const inside = { x: c.x + d * Math.cos(t), y: c.y + d * Math.sin(t) }, outside = { x: n.x + n.w - 3, y: n.y + 3 }; const v = E.renderer.getView(), r = E.viewport.getBoundingClientRect(), h = p => E.renderer.hitTest(r.left + v.x + p.x * v.k, r.top + v.y + p.y * v.k)?.id || null; return { in: h(inside), out: h(outside), id: n.id }; });
  ok('§163 回した箱の当たりは絵と同じ（回した先の端は当たり、回す前の角は外れる）', hit.in === hit.id && hit.out !== hit.id, JSON.stringify(hit));
  // 複製・重なり・そろえる・グループ
  await g163.click('[data-role="memo-dup"]'); await g163.waitForTimeout(100);
  const dup = await g163.evaluate(() => { const E = window.diagramEditor, ns = E.model.nodes.filter(n => n.label === 'hako'); return { n: ns.length, rot: ns[1]?.rotate, fill: ns[1]?.style?.fill }; });
  await g163.evaluate(() => { const E = window.diagramEditor; E.setMulti(E.model.nodes.filter(n => ['callout', 'db', 'diamond'].includes(n.type)).map(n => n.id)); E.memoSelSync(); });
  const alignShown = await g163.evaluate(() => getComputedStyle(document.querySelector('[data-role="memo-align"]')).display);
  await pick('memo-align', 'memo-align-top'); await pick('memo-align', 'memo-align-dx');
  const al = await g163.evaluate(() => { const ns = window.diagramEditor.model.nodes.filter(n => ['callout', 'db', 'diamond'].includes(n.type)).sort((a, b) => a.x - b.x); return { ys: new Set(ns.map(n => n.y)).size, gaps: [ns[1].x - ns[0].x - ns[0].w, ns[2].x - ns[1].x - ns[1].w] }; });
  await g163.click('[data-role="memo-group"]'); await g163.click('[data-role="memo-back"]'); await g163.waitForTimeout(80);
  await g163.mouse.click(cx + 380, cy + 230); await g163.waitForTimeout(80);
  const d0 = await g163.evaluate(() => { const E = window.diagramEditor, n = E.model.nodes.find(x => x.type === 'diamond'), v = E.renderer.getView(), r = E.viewport.getBoundingClientRect(); return { x: r.left + v.x + (n.x + 6) * v.k, y: r.top + v.y + (n.y + n.h / 2) * v.k }; });
  await g163.mouse.click(d0.x, d0.y); await g163.waitForTimeout(100);
  const grp = await g163.evaluate(() => { const E = window.diagramEditor; return { order: E.model.nodes.map(n => n.type).join(','), g: new Set(E.model.nodes.filter(n => n.group).map(n => n.group)).size, gn: E.model.nodes.filter(n => n.group).length, multi: (E.multi || []).length }; });
  ok('§163 複製は書式と向きごと写す。そろえる（上・横に等間隔）、グループは 1 つ押すと全部が選ばれ、後ろへはスライドの枠のすぐ上',
    dup.n === 2 && dup.rot === 30 && dup.fill === '#e8862e' && alignShown !== 'none' && al.ys === 1 && Math.abs(al.gaps[0] - al.gaps[1]) <= 1 && /^rect,(callout|db|diamond),(callout|db|diamond),(callout|db|diamond),rect,rect$/.test(grp.order) && grp.g === 1 && grp.gn === 3 && grp.multi === 3, JSON.stringify({ dup, alignShown, al, grp }));
  // 保存した絵にも色と向きが出る
  await g163.mouse.click(cx + 380, cy + 230); await g163.click('[data-role="memo-save"]'); await g163.waitForTimeout(300);
  const sv = await g163.evaluate(() => { const s = window.__sent[0]; const svg = s && (/```svg\n([\s\S]*?)\n```/.exec(s.t) || [])[1] || ''; const j = s && JSON.parse((/```json\n([\s\S]*)\n```/.exec(s.t) || [])[1] || 'null'); const n = j?.diagrams?.[0]?.nodes?.find(x => x.label === 'hako'); return { rot: /rotate\(30 /.test(svg), fill: /#e8862e/i.test(svg), hs: /de-rs-handle/.test(svg), jrot: n?.rotate, edges: j?.diagrams?.[0]?.edges?.length }; });
  ok('§163 保存した絵（SVG）と図の JSON に、色・向き・つなぐ線が入る（つまみは入らない）', sv.rot && sv.fill && !sv.hs && sv.jrot === 30 && sv.edges === 1, JSON.stringify(sv));
  // 携帯の縦: 帯は道具の列の下に 1 行（横へ送れる）。箱を 2 回続けて押すと字を書ける
  const sp = await browser.newPage({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  sp.on('pageerror', e => errors.push('g163sp: ' + e.message.slice(0, 160)));
  await sp.goto(`${BASE}${APP}?memo=1&to=idea`); await sp.waitForTimeout(900);
  await sp.tap('[data-role="memo-shape"]'); await sp.tap('.de-memo-pop [data-role="memo-rect"]'); await sp.tap('.de-viewport'); await sp.waitForTimeout(300);
  const spb = await sp.evaluate(() => { const q = s => document.querySelector(s).getBoundingClientRect(), s = q('.de-memosel'), t = q('.de-memobar'); const rows = new Set([...document.querySelectorAll('.de-memosel .de-memo-btn')].filter(b => getComputedStyle(b).display !== 'none').map(b => Math.round(b.getBoundingClientRect().top))).size; return { below: s.top >= t.bottom - 1, inW: s.left >= 0 && s.right <= innerWidth + 1, rows, h: Math.round(s.height) }; });
  const vr = await (await sp.$('.de-viewport')).boundingBox();
  await sp.touchscreen.tap(vr.x + vr.width / 2, vr.y + vr.height / 2); await sp.waitForTimeout(120); await sp.touchscreen.tap(vr.x + vr.width / 2, vr.y + vr.height / 2); await sp.waitForTimeout(350);
  const spt = await sp.evaluate(() => document.activeElement?.tagName);
  ok('§163 携帯の縦: 帯は道具の列の下に 1 行で画面の幅に収まる。箱を 2 回続けて押すと字を書ける', spb.below && spb.inW && spb.rows === 1 && spb.h < 70 && spt === 'TEXTAREA', JSON.stringify(spb) + ' ' + spt);
  await sp.close(); await g163.close();
}

// §164 続きを描く（?memo=1&src=…#re=<前のメモ>）と、入口 memo.js の行き先の自動決め（data-to="auto"）
{
  const FIX = APP.replace(/interactive\/index\.html$/, 'verification/fixtures/');
  const g164 = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  g164.on('pageerror', e => errors.push('g164: ' + e.message.slice(0, 160)));
  await g164.addInitScript(() => { window.__sent = []; window.lifeReply = { send: (t, o) => { window.__sent.push({ t, o }); return Promise.resolve({ ok: true }); } }; });
  await g164.goto(`${BASE}${APP}?memo=1&src=../verification/fixtures/memo_idea.json#to=idea&re=2026-12-14_090000`); await g164.waitForTimeout(1300);
  const re0 = await g164.evaluate(() => { const E = window.diagramEditor; return { bar: !!document.querySelector('.de-memobar'), hdr: getComputedStyle(document.querySelector('.de-header')).display, nodes: E.model.nodes.map(n => n.id + ':' + (n.label || '')).join(','), slides: E.model.nodes.filter(n => n.id === 'slide').length, re: E.memoRe }; });
  const vb = await (await g164.$('.de-viewport')).boundingBox();
  await g164.mouse.move(vb.x + vb.width / 2 + 150, vb.y + vb.height / 2 + 120); await g164.mouse.down(); await g164.mouse.move(vb.x + vb.width / 2 + 230, vb.y + vb.height / 2 + 150, { steps: 6 }); await g164.mouse.up();
  await g164.click('[data-role="memo-save"]'); await g164.waitForTimeout(300);
  const re1 = await g164.evaluate(() => { const s = window.__sent[0]; const j = s && JSON.parse((/```json\n([\s\S]*)\n```/.exec(s.t) || [])[1] || 'null'); return s && { kind: s.o.kind, re: /\n続き: (\S+)\n/.exec(s.t)?.[1], n: j?.diagrams?.[0]?.nodes?.map(n => n.type).join(','), said: document.querySelector('.de-memo-said')?.textContent || '' }; });
  ok('§164 ?memo=1&src=…#re=<前のメモ> は前のメモをメモの表示で開き（枠は 1 つ）、描き足して保存すると「続き: <前のメモ>」つきで送る',
    re0.bar && re0.hdr === 'none' && /slide:,n\d+:mae/.test(re0.nodes) && re0.slides === 1 && re0.re === '2026-12-14_090000' && re1?.kind === 'idea' && re1.re === '2026-12-14_090000' && /^rect,rect,ink\d*$/.test(re1.n) && /書き換え/.test(re1.said), JSON.stringify({ re0, re1 }));
  await g164.goto('about:blank'); await g164.goto(`${BASE}${APP}?memo=1#to=idea&re=${encodeURIComponent('../x')}`); await g164.waitForTimeout(900);
  const bad = await g164.evaluate(() => window.diagramEditor.memoRe);
  ok('§164 re は IDEA のフォルダ名の形（日付_時刻）だけを受ける', bad === '', JSON.stringify(bad));
  // 入口: data-to="auto" は、ページの編集の設定（#tz-edit の page）が deck.json ならそのスライドへ、無ければ IDEA
  const opened = async (file) => { await g164.goto(`${BASE}${FIX}memo_host/${file}`); await g164.waitForSelector('.tz-memo-fab'); await g164.evaluate(() => { window.scrollTo(0, document.body.scrollHeight); window.__url = ''; window.open = (u) => { window.__url = u; return { closed: false, close() {} }; }; });
    await g164.waitForTimeout(100); await g164.click('.tz-memo-fab'); return g164.evaluate(() => ({ url: decodeURIComponent(window.__url), bottom: getComputedStyle(document.querySelector('.tz-memo-fab')).bottom })); };
  const deckPage = await opened('present.html'), plain = await opened('plain.html');
  ok('§164 入口（memo.js）の data-to="auto": 資料のページは「page:<正本>#<見えているスライド>」で開き ✏ を帯の上へ、設定の無いページは IDEA',
    /interactive\/(index\.html)?\?memo=1#to=page:docs\/talks\/demo\/deck\.json#s2$/.test(deckPage.url) && deckPage.bottom === '56px' && /\?memo=1#to=idea$/.test(plain.url) && plain.bottom === '14px', JSON.stringify({ deckPage, plain }));
  await g164.close();
}

// §165 AI に頼む（💬）: 言葉と今の図を送る → 返事を確かめて薄く重ねる → 入れる／やめる。受け口が無ければ依頼文のコピーと貼り付け
{
  const g165 = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  g165.on('pageerror', e => errors.push('g165: ' + e.message.slice(0, 160)));
  await g165.addInitScript(() => { window.__asked = []; window.__sent = [];
    window.lifeReply = { send: (t, o) => { window.__sent.push({ t, o }); return Promise.resolve({ ok: true }); },
      draw: (p) => { window.__asked.push(p); if (/だめ/.test(p.say)) return Promise.resolve({ ok: false, error: 'cap', message: '今月の上限に達しました' });
        const have = p.nodes[0]?.id; return Promise.resolve({ ok: true, note: '流れを 2 つ足しました', usd: 0.03, month_usd: 0.5, cap_usd: 6.5,
          nodes: [{ id: 'a1', type: 'rounded', label: '受注', x: 500, y: 100, w: 150, h: 70, fill: '', stroke: '' }, { id: 'a2', type: 'db', label: '保存', x: 2000, y: 100, w: 150, h: 70, fill: '#e8862e', stroke: '' }, { id: 'a3', type: 'star', label: 'x', x: 0, y: 0, w: 10, h: 10 }, { id: have, type: 'rect', label: 'かぶる', x: 0, y: 0, w: 10, h: 10 }],
          edges: [{ from: 'a1', to: 'a2' }, { from: have, to: 'a1' }, { from: 'a1', to: 'zz' }], remove: p.selected.concat(['slide']) }); } }; });
  await g165.goto(`${BASE}${APP}?memo=1&to=idea`); await g165.waitForTimeout(1000);
  const vb = await (await g165.$('.de-viewport')).boundingBox();
  await g165.click('[data-role="memo-shape"]'); await g165.click('.de-memo-pop [data-role="memo-rect"]'); await g165.mouse.click(vb.x + vb.width / 2 - 250, vb.y + vb.height / 2);
  await g165.mouse.click(vb.x + vb.width - 60, vb.y + vb.height - 60);   // 選ぶのをやめる
  await g165.click('[data-role="memo-ai"]'); await g165.waitForTimeout(100);
  const hint0 = await g165.evaluate(() => document.querySelector('.de-memo-ai-hint').textContent);
  await g165.fill('.de-memo-ai-say', '受注から保存までの流れ'); await g165.click('[data-role="memo-ai-send"]'); await g165.waitForTimeout(250);
  const pv = await g165.evaluate(() => { const E = window.diagramEditor, p = window.__asked[0], ns = E.model.nodes.filter(n => n.id !== 'slide'); const vis = r => !document.querySelector(`[data-role="${r}"]`).hidden;
    return { asked: [p.say, p.nodes.length, p.nodes[0].type, 'style' in p.nodes[0], p.selected.length].join(','), types: ns.map(n => n.type).join(','), op: ns.slice(1).map(n => n.style.opacity).join(','), x2: ns[2].x, fill2: ns[2].style.fill, edges: E.model.edges.length, eop: E.model.edges.map(e => e.style?.opacity).join(','), slide: !!E.model.nodes.find(n => n.id === 'slide'),
      btn: [vis('memo-ai-send'), vis('memo-ai-yes'), vis('memo-ai-no')].join(','), said: document.querySelector('.de-memo-ai-said').textContent, undo: E.history?.length ?? E.undoStack?.length ?? null }; });
  ok('§165 「頼む」は言葉と今の図（字・位置・大きさだけ）を送り、返事を確かめて（知らない形・かぶる id・知らない id の線・選んでいない部品を消す指示は落とす・枠の中へ寄せる）薄く重ねる',
    /図ぜんたい/.test(hint0) && pv.asked === '受注から保存までの流れ,1,rect,false,0' && pv.types === 'rect,rounded,db' && pv.op === '0.45,0.45' && pv.x2 === 810 && pv.fill2 === '#e8862e' && pv.edges === 2 && pv.eop === '0.45,0.45' && pv.slide && pv.btn === 'false,true,true' && /流れを 2 つ足しました/.test(pv.said) && /0\.03 ドル/.test(pv.said), JSON.stringify(pv));
  await g165.click('[data-role="memo-ai-no"]'); await g165.waitForTimeout(100);
  const no = await g165.evaluate(() => { const E = window.diagramEditor; return { n: E.model.nodes.length, e: E.model.edges.length }; });
  await g165.click('[data-role="memo-ai-send"]'); await g165.waitForTimeout(250); await g165.click('[data-role="memo-ai-yes"]'); await g165.waitForTimeout(150);
  const yes = await g165.evaluate(() => { const E = window.diagramEditor, ns = E.model.nodes.filter(n => n.id !== 'slide'); const r = { n: ns.length, e: E.model.edges.length, op: ns.map(n => n.style?.opacity).filter(x => x != null).length + E.model.edges.filter(e => e.style?.opacity != null).length, multi: (E.multi || []).length, say: document.querySelector('.de-memo-ai-say').value }; E.undo(); r.undo = E.model.nodes.filter(n => n.id !== 'slide').length; E.redo(); return r; });
  ok('§165 「やめる」は案を消して元の図に戻し、「入れる」は濃くして図に入れる（戻す 1 回分・入れた部品を選んだ状態）', no.n === 2 && no.e === 0 && yes.n === 3 && yes.e === 2 && yes.op === 0 && yes.multi === 2 && yes.say === '' && yes.undo === 1, JSON.stringify({ no, yes }));
  // 選んでから頼むと、その部品だけを置き換えられる（消す部品はもっと薄く見せ、入れると消える）。断られたら理由を出す。案のまま保存しても案は入らない
  const a0 = await g165.evaluate(() => { const E = window.diagramEditor, n = E.model.nodes.find(x => x.type === 'rect' && x.id !== 'slide'), v = E.renderer.getView(), r = E.viewport.getBoundingClientRect(); return { x: r.left + v.x + (n.x + n.w / 2) * v.k, y: r.top + v.y + (n.y + n.h / 2) * v.k, id: n.id }; });
  await g165.click('[data-role="memo-select"]'); await g165.mouse.click(a0.x, a0.y); await g165.waitForTimeout(100);
  const hint1 = await g165.evaluate(() => document.querySelector('.de-memo-ai-hint').textContent);
  await g165.fill('.de-memo-ai-say', '清書して'); await g165.click('[data-role="memo-ai-send"]'); await g165.waitForTimeout(250);
  const rp = await g165.evaluate((id) => { const E = window.diagramEditor; return { sel: window.__asked.at(-1).selected.join(), op: E.model.nodes.find(n => n.id === id)?.style?.opacity }; }, a0.id);
  await g165.click('[data-role="memo-save"]'); await g165.waitForTimeout(300);
  const sv = await g165.evaluate((id) => { const s = window.__sent[0]; const j = s && JSON.parse((/```json\n([\s\S]*)\n```/.exec(s.t) || [])[1] || 'null'); const ns = j?.diagrams?.[0]?.nodes || []; return { n: ns.length, kept: ns.some(n => n.id === id), op: ns.filter(n => n.style?.opacity != null).length }; }, a0.id);
  await g165.fill('.de-memo-ai-say', 'だめな頼み'); await g165.click('[data-role="memo-ai-send"]'); await g165.waitForTimeout(200);
  const bad = await g165.evaluate(() => ({ said: document.querySelector('.de-memo-ai-said').textContent, cls: document.querySelector('.de-memo-ai-said').className, paste: document.querySelector('.de-memo-ai-paste').hidden }));
  ok('§165 選んでから頼むとその部品が送られ、消す案はもっと薄く見せる。決めていない案は保存に入らない。断られたら理由を赤で出す（コピーの道には落とさない）',
    /選んだ 1 個/.test(hint1) && rp.sel === a0.id && rp.op === 0.2 && sv.n === 4 && sv.kept && sv.op === 0 && /上限/.test(bad.said) && /bad/.test(bad.cls) && bad.paste, JSON.stringify({ hint1, rp, sv, bad }));
  // 受け口が無い所: 依頼文をコピーし、貼った返事（JSON）を同じように重ねる
  const g165b = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  await g165b.addInitScript(() => { window.__copied = ''; Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } }, configurable: true }); });
  await g165b.goto(`${BASE}${APP}?memo=1&to=idea`); await g165b.waitForTimeout(1000);
  await g165b.click('[data-role="memo-ai"]'); await g165b.fill('.de-memo-ai-say', '箱を 1 つ'); await g165b.click('[data-role="memo-ai-send"]'); await g165b.waitForTimeout(300);
  const cp = await g165b.evaluate(() => ({ text: window.__copied, paste: !document.querySelector('.de-memo-ai-paste').hidden }));
  await g165b.fill('.de-memo-ai-paste', '```json\n{"note":"1 つ","nodes":[{"id":"a1","type":"rect","label":"箱","x":100,"y":100,"w":150,"h":70,"fill":"","stroke":""}],"edges":[],"remove":[]}\n```'); await g165b.click('[data-role="memo-ai-paste"]'); await g165b.waitForTimeout(150);
  await g165b.click('[data-role="memo-ai-yes"]'); await g165b.waitForTimeout(100);
  const pasted = await g165b.evaluate(() => window.diagramEditor.model.nodes.filter(n => n.id !== 'slide').map(n => n.type + ':' + n.label + ':' + (n.style?.opacity ?? '')).join(','));
  ok('§165 受け口が無い所は依頼文（頼みと今の図の JSON つき）をコピーし、AI の返事（JSON）を貼ると同じように図に入る',
    /図を描いてください/.test(cp.text) && /"say":"箱を 1 つ"/.test(cp.text) && cp.paste && pasted === 'rect:箱:', JSON.stringify({ len: cp.text.length, paste: cp.paste, pasted }));
  // 「AI に送る」道（その場で返す受け口は無い）: 頼みを送る → 待つ（急かせる）→ 返事が置かれたら薄い案
  const g165c = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  g165c.on('pageerror', e => errors.push('g165c: ' + e.message.slice(0, 160)));
  await g165c.addInitScript(() => { window.__sent = []; window.__polls = 0;
    window.lifeReply = { send: (t, o) => { window.__sent.push({ t, o }); return Promise.resolve({ ok: true, path: 'docs/reviews/replies/page-edit_memo-ai/20261216T020000Z_page-edit.md' }); },
      drawn: (path) => { window.__polls++; return Promise.resolve(window.__ready ? { ok: true, note: '担当が描きました', nodes: [{ id: 'b1', type: 'rounded', label: '案', x: 300, y: 200, w: 150, h: 70, fill: '', stroke: '' }], edges: [], remove: [] } : { ok: true, pending: true, path }); } }; });
  await g165c.goto(`${BASE}${APP}?memo=1&to=page:docs/talks/demo/deck.json%23s02`); await g165c.waitForTimeout(1000);
  await g165c.evaluate(() => { window.diagramEditor.memoAiEvery = 150; });
  await g165c.click('[data-role="memo-ai"]'); await g165c.fill('.de-memo-ai-say', '流れを描いて'); await g165c.click('[data-role="memo-ai-send"]'); await g165c.waitForTimeout(500);
  const w1 = await g165c.evaluate(() => { const m = window.__sent[0]; const bl = [...m.t.matchAll(/```json\n([\s\S]*?)\n```/g)].map(x => JSON.parse(x[1]));
    return { kind: m.o.kind, file: m.o.filename, head: bl[0], say: bl[1].say, nudge: !document.querySelector('[data-role="memo-ai-nudge"]').hidden, said: document.querySelector('.de-memo-ai-said').textContent, polls: window.__polls, kept: !!localStorage.getItem('de-memo-ai-wait'), n: window.diagramEditor.model.nodes.length }; });
  await g165c.click('[data-role="memo-ai-nudge"]'); await g165c.waitForTimeout(100); await g165c.click('[data-role="memo-ai-nudge"]'); await g165c.waitForTimeout(100);
  const w2 = await g165c.evaluate(() => ({ sent: window.__sent.length, item: JSON.parse(/```json\n([\s\S]*?)\n```/.exec(window.__sent[1].t)[1]).items[0] }));
  await g165c.evaluate(() => { window.__ready = true; }); await g165c.waitForTimeout(500);
  const w3 = await g165c.evaluate(() => { const E = window.diagramEditor, b = E.model.nodes.find(n => n.label === '案'); return { op: b?.style?.opacity, yes: !document.querySelector('[data-role="memo-ai-yes"]').hidden, nudge: !document.querySelector('[data-role="memo-ai-nudge"]').hidden, kept: !!localStorage.getItem('de-memo-ai-wait') }; });
  ok('§165 その場で返す受け口が無く「AI に送る」道がある所は、頼みをページの直しと同じ形（宛先の正本とスライド・頼み・今の図）で送って待ち、返事が置かれたら薄い案を出す',
    w1.kind === 'page-edit' && w1.file === 'page-edit_memo-ai.md' && w1.head.page === 'docs/talks/demo/deck.json' && w1.head.items[0].kind === 'draw' && w1.head.items[0].slide === 's02' && w1.say === '流れを描いて' && /担当の AI に頼みました/.test(w1.said) && w1.polls >= 1 && w1.kept && w3.op === 0.45 && w3.yes && !w3.nudge && !w3.kept, JSON.stringify({ w1, w3 }));
  ok('§165 待っている間は「急かす」で担当を起こし直せる（頼みの記録を指す 1 通・1 分に 1 回まで）',
    w1.nudge && w2.sent === 2 && w2.item.kind === 'nudge' && /_page-edit\.md$/.test(w2.item.record), JSON.stringify({ w1: w1.nudge, w2 }));
  await g165c.close();
  await g165b.close(); await g165.close();
}

// §166 画面の型をそろえる: 左ペインは反転色で上のツールバーと L 字・2D は無地・「← 1 つ上へ」・3D の格子と軸・メモの左ペイン
{
  const srcOf = f => `?src=${encodeURIComponent(UP)}${(ENGINE + '/verification/fixtures/' + f).slice(1).replaceAll('/', '%2F')}`;
  const g166 = await browser.newPage({ viewport: { width: 1400, height: 850 } });
  g166.on('pageerror', e => errors.push('g166: ' + e.message.slice(0, 160)));
  await g166.goto(`${BASE}${APP}${srcOf('sample_structure.json')}&back=${encodeURIComponent('../../room/')}`); await g166.waitForTimeout(1500);
  await g166.evaluate(async () => { localStorage.removeItem('de-float2'); localStorage.removeItem('de-float-pos4'); window.diagramEditor.applyFloat(); await new Promise(r => setTimeout(r, 300)); });   // harness はペインで始めるので、既定（浮かぶパネル）へ
  const side = await g166.evaluate(() => { const sb = document.querySelector('.de-sidebar'), hd = document.querySelector('.de-header').getBoundingClientRect(), r = sb.getBoundingClientRect(), cs = getComputedStyle(sb);
    const vp = getComputedStyle(document.querySelector('.de-viewport')), back = document.querySelector('[data-role="back-link"]'), jp = getComputedStyle(document.querySelector('.de-jsonpanel'));
    return { bg: cs.backgroundColor, ink: cs.color, left: Math.round(r.left), topGap: Math.round(r.top - hd.bottom), full: Math.round(r.bottom) >= innerHeight - 30,
      vpBg: vp.backgroundImage + '|' + vp.backgroundColor, back: back ? back.getAttribute('href') : null, backFirst: sb.firstElementChild === back, backText: back?.textContent,
      rightBg: jp.backgroundColor, tab: getComputedStyle(document.querySelector('.de-sidebar .de-tab')).color }; });
  ok('§166 左ペインは反転色（暗い地・明るい字）で、画面の左端から上のツールバーの下まで L 字につながる。右のペインは明るいまま',
    side.bg === 'rgb(14, 26, 21)' && side.ink === 'rgb(223, 231, 226)' && side.left === 0 && side.topGap === 0 && side.full && /rgba?\(0, 0, 0, 0\)|rgba?\(251|rgb\(251/.test(side.rightBg), JSON.stringify(side));
  ok('§166 2D の地は白の無地（グラデーションなし）', side.vpBg === 'none|rgb(255, 255, 255)', side.vpBg);
  ok('§166 back=<URL> があれば左ペインのいちばん上に「← 1 つ上へ」', /room\/$/.test(side.back || '') && side.backFirst && side.backText === '← 1 つ上へ', JSON.stringify([side.back, side.backFirst, side.backText]));
  await g166.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark')); await g166.waitForTimeout(300);
  const dk = await g166.evaluate(() => ({ sb: getComputedStyle(document.querySelector('.de-sidebar')).backgroundColor, vp: getComputedStyle(document.querySelector('.de-viewport')).backgroundColor }));
  ok('§166 ◐（ダーク）でも左ペインは同じ暗い地、2D の地は暗い無地', dk.sb === 'rgb(14, 26, 21)' && dk.vp === 'rgb(27, 28, 30)', JSON.stringify(dk));
  await g166.goto(`${BASE}${APP}${srcOf('sample_structure.json')}`); await g166.waitForTimeout(1200);
  ok('§166 back が無ければ「← 1 つ上へ」は出さない・javascript: は捨てる', await g166.evaluate(() => !document.querySelector('[data-role="back-link"]')));
  await g166.goto(`${BASE}${APP}${srcOf('sample_structure.json')}&back=${encodeURIComponent('javascript:alert(1)')}`); await g166.waitForTimeout(1200);
  ok('§166 back の行き先が javascript: ならリンクを出さない', await g166.evaluate(() => !document.querySelector('[data-role="back-link"]')));
  // 3D（STL）: 床の格子と XYZ 軸
  await g166.goto(`${BASE}${APP}${srcOf('cube_10mm.stl')}`); await g166.waitForTimeout(2500);
  const g3 = await g166.evaluate(() => { const sc = window.diagramEditor.stlOpen?.scene; if (!sc) return null;
    return { grid: !!sc.grid && sc.grid.visible, gridZ: sc.grid && sc.grid.position.z < sc.bounds({ shown: true }).min[2], axes: sc.axScene?.children.length || 0, stage: getComputedStyle(document.querySelector('.de-stl-host')).backgroundColor }; });
  ok('§166 3D（STL）は模型の最下面に床の格子を置き、隅の XYZ 軸（矢 3 本＋字 3 つ＋原点）を持ち、地は白の無地', g3 && g3.grid && g3.gridZ && g3.axes === 7 && g3.stage === 'rgb(255, 255, 255)', JSON.stringify(g3));
  await g166.close();
  // 手描きメモ: 広い画面は 1 本の左ペイン（上に「← 戻る」・道具 2 列・下に保存）、900px 未満は今までの上の帯
  const m166 = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  m166.on('pageerror', e => errors.push('m166: ' + e.message.slice(0, 160)));
  await m166.addInitScript(() => { window.lifeReply = { send: () => Promise.resolve({ ok: true }) }; });
  await m166.goto(`${BASE}${APP}?memo=1#to=${encodeURIComponent('page:docs/talks/demo/deck.json#s2')}`); await m166.waitForTimeout(1000);
  const memoGeo = () => m166.evaluate(() => { const q = r => document.querySelector(`[data-role="${r}"]`).getBoundingClientRect(), vp = document.querySelector('.de-viewport').getBoundingClientRect();
    const pane = getComputedStyle(document.querySelector('.de-app')).backgroundImage, save = getComputedStyle(document.querySelector('[data-role="memo-save"]'));
    const tools = [...document.querySelectorAll('.de-memobar [data-tool]')].map(b => b.getBoundingClientRect());
    return { back: [Math.round(q('memo-close').left), Math.round(q('memo-close').top)], backText: document.querySelector('[data-role="memo-close"] .de-memo-b').textContent, cols: new Set(tools.map(t => Math.round(t.left))).size,
      vpLeft: Math.round(vp.left), saveBottom: Math.round(q('memo-save').bottom), saveBg: save.backgroundColor, ideaBottom: Math.round(q('memo-save-idea').bottom), pane };
  });
  const wide = await memoGeo();
  ok('§166 メモは広い画面で 1 本の左ペイン: いちばん上に「← 戻る」、道具は 2 列、下に保存 2 つ（このスライドへ保存は差し色の地）、描く面は右に広い',
    wide.back[1] < 20 && wide.backText === '← 戻る' && wide.cols === 2 && wide.vpLeft === 112 && wide.saveBg === 'rgb(31, 77, 58)' && wide.saveBottom > 700 && wide.ideaBottom < wide.saveBottom, JSON.stringify(wide));
  await m166.setViewportSize({ width: 800, height: 600 }); await m166.waitForTimeout(400);
  const narrow = await m166.evaluate(() => ({ barTop: Math.round(document.querySelector('.de-memobar').getBoundingClientRect().top), footBottom: Math.round(document.querySelector('.de-memofoot').getBoundingClientRect().bottom), vpLeft: Math.round(document.querySelector('.de-viewport').getBoundingClientRect().left), backShown: getComputedStyle(document.querySelector('.de-memo-b')).display }));
  ok('§166 メモは 900px 未満では今までの上の帯（道具）＋下の列（保存）に戻り、「← 戻る」は出さない', narrow.barTop < 20 && narrow.footBottom > 570 && narrow.vpLeft === 0 && narrow.backShown === 'none', JSON.stringify(narrow));
  await m166.close();
}

// ─── 抽出した見本の図（架空の sample_repo）で、生成図まわりのエディタの性質を確かめる ───
// 詳細は sample_graph.checks.mjs の冒頭。
await runSampleGraphChecks(S);

ok('no page errors across all checks', errors.length === 0, errors.join(' | ') || 'clean');
// G4: バンドル済み index.html は layoutGraph が同一スコープにあるため、ネイティブ ESM 動的 import
// の probe（③）には絶対に到達しない＝'./layout_algos.js' への 404 fetch が発生しない回帰ガード。
const layoutAlgos404 = consoleErrors.filter(e => e.url.includes('layout_algos'));
ok('no console 404 for layout_algos.js during load (native-ESM probe never fires inside the bundle)',
  layoutAlgos404.length === 0, JSON.stringify(layoutAlgos404));

await S.finish();
