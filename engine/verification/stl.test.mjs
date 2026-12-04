#!/usr/bin/env node
// stl.test.mjs — §78 STL の読み取りと測定（stl.js）の検証
//
// 使い方:  cd tools/diagram_engine && node verification/stl.test.mjs
// ブラウザ不要・Node 標準のみ。binary/ASCII・外寸・体積・閉じ判定・壊れたファイル・URL 判定を確かめる。

import { parseStl, measureStl, isStlUrl, StlError, boundaryEdges, rpyMatrix, poseOf, placementFromPose, partsFromPose, stlResultsUrl, stlResultsOf, stlLinkProject, creasedNormals } from '../src/stl.js';
import { validateProject } from '../src/model.js';

const results = [];
const ok = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));

// 原点から (sx, sy, sz) の直方体。12 面・外向き
function boxTris(sx, sy, sz, ox = 0, oy = 0, oz = 0) {
  const v = (i, j, k) => [ox + i * sx, oy + j * sy, oz + k * sz];
  const quads = [
    [v(0,0,0), v(0,1,0), v(1,1,0), v(1,0,0)],   // 底 -z
    [v(0,0,1), v(1,0,1), v(1,1,1), v(0,1,1)],   // 上 +z
    [v(0,0,0), v(1,0,0), v(1,0,1), v(0,0,1)],   // -y
    [v(0,1,0), v(0,1,1), v(1,1,1), v(1,1,0)],   // +y
    [v(0,0,0), v(0,0,1), v(0,1,1), v(0,1,0)],   // -x
    [v(1,0,0), v(1,1,0), v(1,1,1), v(1,0,1)],   // +x
  ];
  const tris = [];
  for (const [a, b, c, d] of quads) tris.push([a, b, c], [a, c, d]);
  return tris;
}
function toBinary(tris, header = 'test') {
  const buf = new ArrayBuffer(84 + tris.length * 50);
  const dv = new DataView(buf);
  new TextEncoder().encodeInto(header, new Uint8Array(buf, 0, 80));
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.flat().forEach((x, k) => dv.setFloat32(84 + i * 50 + 12 + k * 4, x, true)));
  return buf;
}
function toAscii(tris, name = 'cube') {
  const s = `solid ${name}\n` + tris.map(t => ` facet normal 0 0 0\n  outer loop\n${t.map(p => `   vertex ${p.join(' ')}`).join('\n')}\n  endloop\n endfacet`).join('\n') + `\nendsolid ${name}\n`;
  return new TextEncoder().encode(s).buffer;
}

// 1. binary の直方体 10×20×30 mm
{
  const s = parseStl(toBinary(boxTris(10, 20, 30, 5, -5, 1)));
  const m = measureStl(s.positions);
  ok('binary: 形式と面数', s.format === 'binary' && s.triangles === 12, `${s.format} ${s.triangles}`);
  ok('binary: ヘッダの名前', s.name === 'test', s.name);
  ok('binary: 外寸 10×20×30', near(m.size[0], 10) && near(m.size[1], 20) && near(m.size[2], 30), m.size.join(','));
  ok('binary: 最小の角 (5,-5,1)', near(m.min[0], 5) && near(m.min[1], -5) && near(m.min[2], 1), m.min.join(','));
  ok('binary: 体積 6000 mm³（原点から離れていても同じ）', near(m.volume, 6000, 1e-5), m.volume);
  ok('binary: 表面積 2200 mm²', near(m.area, 2200, 1e-5), m.area);
  ok('binary: 閉じている', m.closed && m.openEdges === 0 && !m.inverted);
}
// 2. ASCII
{
  const s = parseStl(toAscii(boxTris(10, 10, 10)));
  const m = measureStl(s.positions);
  ok('ascii: 形式と面数・名前', s.format === 'ascii' && s.triangles === 12 && s.name === 'cube');
  ok('ascii: 体積 1000 mm³', near(m.volume, 1000), m.volume);
}
// 3. "solid" で始まる binary（実在する書き出し方）を binary と読む
{
  const s = parseStl(toBinary(boxTris(1, 1, 1), 'solid exported by cad'));
  ok('solid で始まる binary を binary と判定', s.format === 'binary' && s.triangles === 12);
}
// 4. 穴あき（1 面を抜く）→ 閉じていない
{
  const m = measureStl(parseStl(toBinary(boxTris(10, 10, 10).slice(1))).positions);
  ok('穴あき: 閉じていない・穴の縁 3 辺', !m.closed && m.openEdges === 3, `open=${m.openEdges}`);
}
// 4b. 穴の縁の線分（§78.3）: 1 面を抜いた立方体は 3 本、閉じた立方体は 0 本
{
  const holed = boundaryEdges(parseStl(toBinary(boxTris(10, 10, 10).slice(1))).positions);
  const closed = boundaryEdges(parseStl(toBinary(boxTris(10, 10, 10))).positions);
  const zs = []; for (let i = 2; i < holed.length; i += 3) zs.push(holed[i]);
  ok('穴の縁: 抜いた面の 3 辺だけが線分になる（底面 z=0）', holed.length === 18 && zs.every(z => z === 0) && closed.length === 0, `n=${holed.length / 6} closed=${closed.length / 6}`);
}
// 5. 内向きの面 → 体積は絶対値・inverted
{
  const tris = boxTris(2, 2, 2).map(([a, b, c]) => [a, c, b]);
  const m = measureStl(parseStl(toBinary(tris)).positions);
  ok('内向き: 体積は 8・inverted', near(m.volume, 8) && m.inverted && m.closed);
}
// 6. 壊れたファイル
const throws = (name, buf, re) => {
  try { parseStl(buf); ok(name, false, '例外が出ない'); }
  catch (e) { ok(name, e instanceof StlError && re.test(e.message), e.message); }
};
throws('空ファイル', new ArrayBuffer(0), /空/);
throws('形式不明（大きさが合わない binary）', toBinary(boxTris(1, 1, 1)).slice(0, 500), /形式が分かりません/);
throws('ASCII に vertex なし', new TextEncoder().encode('solid x\nendsolid x\n').buffer, /vertex/);
throws('ASCII の vertex が 3 の倍数でない', new TextEncoder().encode('solid x\nvertex 0 0 0\nvertex 1 0 0\nendsolid\n').buffer, /3 の倍数/);
throws('数でない座標', new TextEncoder().encode('solid x\nvertex 0 0 0\nvertex 1 0 0\nvertex a 1 0\nendsolid\n').buffer, /数でない/);
{
  const b = toBinary(boxTris(1, 1, 1)); new DataView(b).setFloat32(84 + 12, NaN, true);
  throws('binary の NaN', b, /数でない/);
}
// 7. URL 判定
ok('isStlUrl: 相対パス', isStlUrl('../../data/cad/hull.STL'));
ok('isStlUrl: クエリ付き', isStlUrl('a/b.stl?v=2#x'));
ok('isStlUrl: JSON は false', !isStlUrl('graph.json') && !isStlUrl(null) && !isStlUrl('x.stl.json'));
// 8. 速さ: 20 万面（binary 約 10 MB）
{
  const tris = [];
  for (let i = 0; tris.length < 200000; i++) tris.push(...boxTris(1, 1, 1, i * 2, 0, 0));
  const buf = toBinary(tris.slice(0, 199992));
  const t0 = performance.now();
  const m = measureStl(parseStl(buf).positions);
  const ms = performance.now() - t0;
  ok('20 万面を 3 秒以内で読んで測る', ms < 3000 && m.closed, `${ms.toFixed(0)} ms`);
}

// 9. 配置（§78.5）: x_world = R·x_stl + pos。rpy は固定軸 X→Y→Z（R = Rz·Ry·Rx）
{
  const near = (a, b, e = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < e);
  const R = rpyMatrix([90, 0, 90]);   // 固定軸で X に 90° → Z に 90°: x 軸は (0,1,0)、y 軸は (0,0,1) へ
  ok('rpy の順番: 固定軸 X→Y→Z（URDF と同じ）', near(R.map(r => r[0]), [0, 1, 0]) && near(R.map(r => r[1]), [0, 0, 1]), JSON.stringify(R));
  const m = { min: [0, 0, 0], max: [20, 10, 4] };   // 中心 c = (10, 5, 2)
  const p0 = poseOf({ m, pos: [0, 0, 0], rot: [0, 0, 0] });
  ok('配置: 動かしていなければ pos = 0', near(p0.pos, [0, 0, 0]) && near(p0.rot, [0, 0, 0]), JSON.stringify(p0));
  const p1 = poseOf({ m, pos: [5, 0, 30], rot: [0, 0, 90] });   // 中心まわりに Z 90°: R·c = (-5, 10, 2)
  ok('配置: 中心まわりの回転を pos に畳み込む（c + t − R·c）', near(p1.pos, [20, -5, 30]) && near(p1.rot, [0, 0, 90]), JSON.stringify(p1));
  // x_world = R·x_stl + pos が画面の置き方（中心まわりに回して t ずらす）と一致する
  const x = [20, 10, 4], Rz = rpyMatrix([0, 0, 90]);
  const viaPose = [0, 1, 2].map(k => Rz[k][0] * x[0] + Rz[k][1] * x[1] + Rz[k][2] * x[2] + p1.pos[k]);
  const c = [10, 5, 2], d = x.map((v, k) => v - c[k]);
  const viaScreen = [0, 1, 2].map(k => Rz[k][0] * d[0] + Rz[k][1] * d[1] + Rz[k][2] * d[2] + c[k] + [5, 0, 30][k]);
  ok('配置: x_world = R·x_stl + pos が画面の位置と同じ', near(viaPose, viaScreen, 1e-6), JSON.stringify({ viaPose, viaScreen }));
  const back = placementFromPose(m, p1);
  ok('配置: 書き出し → 読み戻しで同じ t と rot', near(back.pos, [5, 0, 30], 1e-6) && near(back.rot, [0, 0, 90]), JSON.stringify(back));
  const odd = poseOf({ m, pos: [1, 2, 3], rot: [12.5, -30, 47] });
  const back2 = placementFromPose(m, odd);
  ok('配置: 任意の角度でも往復できる（0.001 mm で丸めた範囲）', near(back2.pos, [1, 2, 3], 2e-3), JSON.stringify(back2));
  const arr = partsFromPose([{ file: 'arm.stl', pos: [1, 2, 3], rot: [0, 0, 90] }, { file: 'arm.stl' }], 'http://h/data/robot/pose.json');
  ok('?pose=: 配列を読み、file は JSON の場所から見た URL・pos と rot の省略は 0', arr.length === 2 && arr[0].url === 'http://h/data/robot/arm.stl' && near(arr[1].pos, [0, 0, 0]), JSON.stringify(arr));
  const rob = partsFromPose({ links: [{ name: 'base', meshes: [{ file: '../parts/b.stl', pos: [0, 0, 0], rot: [0, 0, 0] }] }, { name: 'arm', meshes: [{ file: 'a.stl' }] }] }, 'http://h/r/robot.json');
  ok('?pose=: robot.json の links[].meshes[] も読む', rob.length === 2 && rob[0].url === 'http://h/parts/b.stl' && rob[1].link === 'arm', JSON.stringify(rob));
  let e1 = ''; try { partsFromPose({ x: 1 }, 'http://h/'); } catch (e) { e1 = e.message; }
  let e2 = ''; try { partsFromPose([{ file: 'a.stl', pos: [1, 2] }], 'http://h/'); } catch (e) { e2 = e.message; }
  ok('?pose=: 形が違う・pos が 3 つでないときは理由を出す', /形が違います/.test(e1) && /数 3 つ/.test(e2), e1 + ' / ' + e2);
}

// 10. 解析結果（§78.6）
{
  ok('結果の json の場所: <STL>.json（クエリは落とす）', stlResultsUrl('http://h/a/b/hull.stl?v=2') === 'http://h/a/b/hull.stl.json');
  const j = { version: 1, results: [
    { label: '照合結果 / check', kind: 'html', href: 'check.html?src=index.json&hull=base', ok: true, summary: '排水量 +0.10%', at: '2026-10-29T23:00Z' },
    { label: '検査', href: '../print/p.html', ok: false },
    { label: 'メモ', kind: 'note', ok: null },
    { label: '外', href: 'https://evil.example/x.html', ok: true },
    { href: 'x.html' },
  ] };
  const r = stlResultsOf(j, 'http://h/a/b/hull.stl', 'http://h');
  ok('結果: href は STL からの相対で URL にする・ok は 3 値', r.items.length === 3 && r.items[0].url === 'http://h/a/b/check.html?src=index.json&hull=base'
    && r.items[1].url === 'http://h/a/print/p.html' && r.items[0].ok === true && r.items[1].ok === false && r.items[2].ok === null, JSON.stringify(r));
  ok('結果: 別オリジンの href と label の無い項目は飛ばす・html 以外はリンクにしない', r.skipped === 2 && r.items[2].url === null, JSON.stringify(r));
  let e = ''; try { stlResultsOf({ version: 2, results: [] }, 'http://h/a.stl', 'http://h'); } catch (x) { e = x.message; }
  ok('結果: version が違うときは理由を出す', /version 1/.test(e), e);
}

// 11. URL の STL から一時プロジェクト（§78.7）
{
  const { project, files } = stlLinkProject(['http://h/a/c.stl', 'http://h/b/c.stl', 'http://h/a/c.stl']);
  ok('§78.7 一時プロジェクト: 同じ URL は 1 件・別の場所の同じ名前は (2)・検証エラーなし',
    files.map(f => f.id).join('|') === 'c.stl|c.stl (2)|c.stl' && project.graph.nodes.length === 3 && validateProject(project).errors.length === 0
    && project.graph.nodes[1].props.href === 'http://h/a/c.stl', JSON.stringify(files));
}

// §97 creasedNormals: ゆるい折れ（10°）はなめらかに、直角は角のまま
{
  // 2 枚の三角形が x=0 の辺を共有。a = 傾き 10° の屋根、b = 直角に折れた壁
  const tri = (...p) => p.flat();
  const s10 = Math.sin(10 * Math.PI / 180), c10 = Math.cos(10 * Math.PI / 180);
  const roof = new Float32Array([...tri([0,0,0],[0,1,0],[-1,0,0]), ...tri([0,0,0],[c10,0,-s10],[0,1,0])]);
  const nr = creasedNormals(roof, 35);
  // 共有点 (0,0,0) の法線は 2 面の平均＝ z からおよそ 5° 傾く
  const tilt = Math.acos(nr[2]) * 180 / Math.PI;
  ok('creased: 10° fold is averaged at the shared vertex', tilt > 3 && tilt < 7, tilt.toFixed(2));
  const wall = new Float32Array([...tri([0,0,0],[0,1,0],[-1,0,0]), ...tri([0,0,0],[0,0,-1],[0,1,0])]);
  const nw = creasedNormals(wall, 35);
  ok('creased: 90° fold keeps the face normal', Math.abs(nw[2] - 1) < 1e-6 && Math.abs(nw[11]) < 1e-6, [nw[2], nw[11]].join(','));
  ok('creased: same length as positions', nw.length === wall.length);
}

let fail = 0;
for (const r of results) {
  if (!r.pass) fail++;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra !== '' ? `  (${r.extra})` : ''}`);
}
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
