// layout.js — 幾何計算: ポート座標・直交エッジルーティング・等角投影・CJK折返し
// レンダラから独立。すべて論理座標系（flat 平面）で計算し、iso/webgl は投影関数を通す。

import { resolveEndpoint, layerById, groupRect } from './model.js';

// ─── ポート座標（論理座標） ───
export function portPoint(node, port) {
  const { x, y, w, h } = node;
  const t = port ? port.offset : 0.5;
  switch (port ? port.side : 'right') {
    case 'top': return { x: x + w * t, y, side: 'top' };
    case 'bottom': return { x: x + w * t, y: y + h, side: 'bottom' };
    case 'left': return { x, y: y + h * t, side: 'left' };
    case 'right': default: return { x: x + w, y: y + h * t, side: 'right' };
  }
}

const OUT = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };

// ポート未指定時: 相手方向に最も近い辺の中点を選ぶ
export function autoSide(node, towards) {
  const cx = node.x + node.w / 2, cy = node.y + node.h / 2;
  const dx = towards.x - cx, dy = towards.y - cy;
  if (Math.abs(dx) * node.h > Math.abs(dy) * node.w) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'bottom' : 'top';
}

// エッジ端点を解決 → { p: {x,y}, side, node }
export function endpointGeometry(model, ref, towards) {
  const ep = resolveEndpoint(model, ref);
  if (!ep) return null;
  if (ep.port) return { ...portPoint(ep.node, ep.port), node: ep.node };
  const side = autoSide(ep.node, towards || { x: ep.node.x, y: ep.node.y });
  return { ...portPoint(ep.node, { side, offset: 0.5 }), node: ep.node };
}

// ─── 直交ルーティング ───
// シンプルで予測可能な L/Z/コ字経路。waypoints 指定時はそれを優先。
// 列（行）間のギャップで曲げる: 向かい合う辺どうし（右→左 / 下→上 …）を結ぶときは、
// 折れ点を「出発辺と到着辺の中点」に置き、スタブがその中点を越えないよう詰める。
// これにより折れ線の縦（横）走行はノードの列（行）と列（行）の隙間に収まり、
// 遠い兄弟へ伸ばしても縦積みの兄弟の箱を貫通しない（GRAPH_CONTRACT §7.2）。
// ギャップが 2*stub より狭くても経路が逆走しない（クランプ）。
function facingMid(aPos, aDir, bPos, bDir, stub) {
  if (aDir === 0 || bDir === 0 || aDir === bDir) return null;   // 同じ向き or 軸違い＝対象外
  if (aDir > 0 ? bPos < aPos : bPos > aPos) return null;        // 相手が背後＝ギャップが無い
  const mid = (aPos + bPos) / 2;
  return {
    mid,
    a: aDir > 0 ? Math.min(aPos + stub, mid) : Math.max(aPos - stub, mid),
    b: bDir > 0 ? Math.min(bPos + stub, mid) : Math.max(bPos - stub, mid),
  };
}

export function routeOrthogonal(a, b, stub = 24) {
  const pts = [{ x: a.x, y: a.y }];
  const a2 = { x: a.x + OUT[a.side].x * stub, y: a.y + OUT[a.side].y * stub };
  const b2 = { x: b.x + OUT[b.side].x * stub, y: b.y + OUT[b.side].y * stub };
  const aH = a.side === 'left' || a.side === 'right';
  const bH = b.side === 'left' || b.side === 'right';
  const gap = aH && bH ? facingMid(a.x, OUT[a.side].x, b.x, OUT[b.side].x, stub)
    : (!aH && !bH ? facingMid(a.y, OUT[a.side].y, b.y, OUT[b.side].y, stub) : null);
  if (gap) { if (aH) { a2.x = gap.a; b2.x = gap.b; } else { a2.y = gap.a; b2.y = gap.b; } }
  pts.push(a2);
  if (aH && bH) {
    const mx = gap ? gap.mid : (a2.x + b2.x) / 2;
    pts.push({ x: mx, y: a2.y }, { x: mx, y: b2.y });
  } else if (!aH && !bH) {
    const my = gap ? gap.mid : (a2.y + b2.y) / 2;
    pts.push({ x: a2.x, y: my }, { x: b2.x, y: my });
  } else if (aH && !bH) {
    pts.push({ x: b2.x, y: a2.y });
  } else {
    pts.push({ x: a2.x, y: b2.y });
  }
  pts.push(b2, { x: b.x, y: b.y });
  return dedupe(pts);
}

// ─── 障害物回避の直交ルーティング（§7.4 リフトエッジ用・G10） ───
// 背景: nested の枠をまたぐリフトエッジは、枠の内側レイアウトが「枠の外から入ってくる線」を知らないため、
// 既定の L/Z 経路だと途中のブロックを真横に貫通し、ラベルもその箱に覆われて読めなくなっていた
// （final_5_lifted_zoom.png: lift~imports~build~tools/tool_y が tools/diagram_engine を貫く）。
// 少数の候補経路（L / Z / 障害物の辺に沿ったレーン）を列挙し「貫通 0 → 短い → 折れが少ない」で選ぶ。
const OBSTACLE_CLEARANCE = 10;   // 箱からこれだけ離れたところにレーンを引く
const MAX_ROUTE_OBSTACLES = 240; // これを超える図では回避を諦める（既定経路のまま・描画は止めない）
// §23.4 コネクタの値段。
// ⚠ ここで数える hits は **箱の貫通**であって線どうしの交差ではない（obstacleRects はノードの
//    矩形だけを返す）。2026-09-20 に「交差を無限に嫌うから画面を一周する線ができる」と考えて
//    有限コスト（直線距離の 0.9 倍まで）にしてみたが、**取り違えだった**: 安くなったのは
//    線どうしの交差ではなく**箱の貫通**で、実際に viewer (GitHub Pages) と Public Site を
//    線が突き抜けた。線が交差するのは読めるが、箱を突き抜けるのは読めない。**差し戻した。**
//    折れの値段を 30 → 150 に上げる案も試したが、実測で経路は 1 本も変わらなかったので
//    元の値のまま（候補の作り方の方が効いている）。回り道の本当の解は §23.3 の幹線集約。
const BOX_HIT_COST = 1e7;        // 箱の貫通（実質禁止）
const CORNER_COST = 30;          // 折れ 1 回の値段

// 折線が矩形群を通る本数（矩形は {x1,y1,x2,y2}・軸平行セグメントの帯で判定する）
export function pathHitCount(pts, rects, margin = 1) {
  let hits = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const sx1 = Math.min(a.x, b.x), sx2 = Math.max(a.x, b.x);
    const sy1 = Math.min(a.y, b.y), sy2 = Math.max(a.y, b.y);
    for (const r of rects) {
      if (sx1 < r.x2 - margin && sx2 > r.x1 + margin && sy1 < r.y2 - margin && sy2 > r.y1 + margin) hits++;
    }
  }
  return hits;
}

function pathLength(pts) {
  let t = 0;
  for (let i = 1; i < pts.length; i++) t += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
  return t;
}

export function routeAvoiding(aIn, bIn, rects, stub = 24) {
  // 端点は {x,y} だけに落とす（aGeom/bGeom は side/node も持つので、そのまま経路へ混ぜない）
  const a = { x: aIn.x, y: aIn.y, side: aIn.side }, b = { x: bIn.x, y: bIn.y, side: bIn.side };
  const p0 = { x: a.x, y: a.y }, p1 = { x: b.x, y: b.y };
  const base = routeOrthogonal(a, b, stub);
  if (!rects || !rects.length || rects.length > MAX_ROUTE_OBSTACLES) return base;
  const a2 = { x: a.x + OUT[a.side].x * stub, y: a.y + OUT[a.side].y * stub };
  const b2 = { x: b.x + OUT[b.side].x * stub, y: b.y + OUT[b.side].y * stub };
  const c = OBSTACLE_CLEARANCE;
  // レーン候補: 端点のスタブ位置 + 障害物の外側 + 全体 bbox の外側（必ず 1 本は通る逃げ道になる）
  const xs = new Set([a2.x, b2.x, (a2.x + b2.x) / 2]);
  const ys = new Set([a2.y, b2.y, (a2.y + b2.y) / 2]);
  let bx1 = Infinity, by1 = Infinity, bx2 = -Infinity, by2 = -Infinity;
  for (const r of rects) {
    xs.add(r.x1 - c); xs.add(r.x2 + c); ys.add(r.y1 - c); ys.add(r.y2 + c);
    bx1 = Math.min(bx1, r.x1); by1 = Math.min(by1, r.y1); bx2 = Math.max(bx2, r.x2); by2 = Math.max(by2, r.y2);
  }
  xs.add(bx1 - c); xs.add(bx2 + c); ys.add(by1 - c); ys.add(by2 + c);

  const cands = [base];
  cands.push(dedupe([p0, a2, { x: b2.x, y: a2.y }, b2, p1]));
  cands.push(dedupe([p0, a2, { x: a2.x, y: b2.y }, b2, p1]));
  for (const mx of [...xs].sort((p, q) => p - q)) cands.push(dedupe([p0, { ...a2 }, { x: mx, y: a2.y }, { x: mx, y: b2.y }, { ...b2 }, p1]));
  for (const my of [...ys].sort((p, q) => p - q)) cands.push(dedupe([p0, { ...a2 }, { x: a2.x, y: my }, { x: b2.x, y: my }, { ...b2 }, p1]));

  // 値段の内訳と、試して差し戻した案の記録は BOX_HIT_COST / CORNER_COST の宣言にある。
  let best = null;
  for (const pts of cands) {
    const score = pathHitCount(pts, rects) * BOX_HIT_COST + pathLength(pts) + pts.length * CORNER_COST;
    if (!best || score < best.score - 1e-9) best = { score, pts };
  }
  return best.pts;
}

// ラベルを置ける点を折線上から探す（矩形に覆われない点を、探索アンカーにいちばん近いところから採る）。
// 見つからなければアンカー点そのもの（従来どおり）。lifted なエッジのラベルが箱に隠れるのを防ぐ（G10）。
//
// §34（2026-09-21・可読性②-1）: アンカーは既定で折線の**弧長中点**（anchorT=0.5）だが、
// バスバー/幹線に乗るエッジは複数の線が経路の大部分（スパイン区間）を共有するため、
// 「中点にいちばん近い空き」を探すと**どの線のラベルも同じスパイン付近**に集まって
// 縦に積み上がる（ユーザー報告 2026-09-21: 「エッジのタグが左の縦線の上に乱立していて見にくい」）。
// 重なり自体は §32.8 で 0 にしたが、「重ならない」だけでは「どの線か分からない」ままだった。
// 直し方はユーザー指定どおり——ラベルを出元/受取先の**ブロック付近**（＝折線の端寄り）に
// 置く。呼び出し側（flat_svg.js）がエッジごとに「どちらの端がより空いているか」を実測して
// `anchorT` を渡す（0 に近いほど始点寄り＝出元、1 に近いほど終点寄り＝受取先）。
// この関数自体は矩形を避けるだけの汎用の純関数のまま（特定リポジトリ固有の値は一切見ない）。
//
// §34.8（ends・任意）: 弧長は「線に沿った近さ」で、**見た目の近さ**ではない。経路が遠回りする
// （出元から逆方向へ長く走ってから折り返して受取先へ入る）と、弧長では出元寄り（anchorT=0.15）の
// 点が、平面上では受取先のすぐそばに来る——「空いている側のブロック付近に置く」という意図と
// 逆になる。ends = { near:{x,y}, far:{x,y} }（寄せたい端と反対の端の、ブロックの中心）を渡すと、
// near より far に近い点は候補から外す（そういう点しか空いていないときだけ、従来どおり弧長で選ぶ）。
export function freeLabelPoint(pts, rects, w, h, anchorT = 0.5, ends = null) {
  const total = pathLength(pts);
  const anchor = polylinePointAt(pts, total * anchorT);
  const sideOk = ends && ends.near && ends.far
    ? (x, y) => Math.hypot(x - ends.near.x, y - ends.near.y) < Math.hypot(x - ends.far.x, y - ends.far.y)
    : () => true;
  rects = rects || [];
  if (!rects.length && sideOk(anchor.x, anchor.y)) return anchor;
  const covered = (x, y) => {
    const x1 = x - w / 2, x2 = x + w / 2, y1 = y - h / 2, y2 = y + h / 2;
    for (const r of rects) if (x1 < r.x2 && r.x1 < x2 && y1 < r.y2 && r.y1 < y2) return true;
    return false;
  };
  if (!covered(anchor.x, anchor.y) && sideOk(anchor.x, anchor.y)) return anchor;
  const STEP = 6;
  let best = null, bestAnySide = null;
  let acc = 0;
  const anchorLen = total * anchorT;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], q = pts[i];
    const segLen = Math.hypot(q.x - p.x, q.y - p.y);
    const horizontal = Math.abs(q.x - p.x) >= Math.abs(q.y - p.y);
    const steps = Math.max(1, Math.floor(segLen / STEP));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t;
      if (covered(x, y)) continue;
      const d = Math.abs((acc + segLen * t) - anchorLen);
      if (!bestAnySide || d < bestAnySide.d) bestAnySide = { d, x, y, horizontal };
      if (sideOk(x, y) && (!best || d < best.d)) best = { d, x, y, horizontal };
    }
    acc += segLen;
  }
  best = best || bestAnySide;
  if (best) return { x: best.x, y: best.y, horizontal: best.horizontal };
  if (!rects.length) return anchor;
  // 折線上のどこにも空きが無い場合（実測 2026-09-20: `references` 関係で CLAUDE.md→docs のような
  // 隣接する箱どうしの短い直結エッジができると、箱の隙間（59px）がラベル幅（97px）より狭く、
  // 折線上のどの点を選んでもラベルが両端の箱にかかる）。折線に**垂直**な方向へ段階的にずらして
  // 空きを探す — 行の中に収まらなければ行の外（上下）へ逃がすのはラベル配置の定石で、
  // 「隙間そのものを広げる」レイアウト側の変更より局所的（他の図の配置に影響しない）。
  const p0 = pts[0], p1 = pts[pts.length - 1];
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const segLenTotal = Math.hypot(dx, dy) || 1;
  const ux = -dy / segLenTotal, uy = dx / segLenTotal; // 垂直単位ベクトル
  // §149 半歩ずつ探す（行の間の狭い空きを飛び越えない）
  for (let k = 1; k <= 16; k++) {
    const d = k * (h + 4) / 2;
    for (const sign of [1, -1]) {
      const x = anchor.x + ux * d * sign, y = anchor.y + uy * d * sign;
      if (!covered(x, y)) return { x, y, horizontal: Math.abs(dx) >= Math.abs(dy) };
    }
  }
  return anchor;
}

function dedupe(pts) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i], q = out[out.length - 1];
    if (Math.abs(p.x - q.x) > 0.5 || Math.abs(p.y - q.y) > 0.5) out.push(p);
  }
  // 一直線上の中間点を除去
  for (let i = out.length - 2; i > 0; i--) {
    const a = out[i - 1], b = out[i], c = out[i + 1];
    if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) out.splice(i, 1);
  }
  return out;
}

// エッジの折線点列（論理座標）を返す
// ─── §23.3 幹線集約（fan-in trunk）────────────────────────────────────────────────
// 同じ行き先へ 3 本以上集まると、ルータは 1 本ずつ独立に経路を決めるので**別々の方向から
// 刺さる**（実測: host_private へ 6 本がバラバラに入っていた）。
// 行き先の手前に**共通のレーン**を 1 本引き、各線をそこへ降ろしてからレーン上を走らせる。
// レーンの区間は全部の線で重なるので、描画上は 1 本の幹に見える（新しい描画要素は要らない）。
const TRUNK_MIN = 3;      // これ以上集まったら幹線にする
const TRUNK_GAPS = [46, 84, 122, 160, 200];   // レーンを置く距離の候補（近い順に試す）
const TRUNK_TOLERANCE = 1.6;    // 幹線を通って良いのは、直接引くより 1.6 倍までのとき
const trunkCache = new WeakMap();

function trunkSignature(model) {
  // 位置が動いたら作り直す。node 数 × edge 数 は小さいので毎回作って構わない。
  let s = `${model.nodes.length}|${model.edges.length}`;
  for (const n of model.nodes) s += `|${n.x},${n.y},${n.w},${n.h}`;
  return s;
}

function edgeEnds(model, edge) {
  const bGuess = resolveEndpoint(model, edge.to);
  const a = endpointGeometry(model, edge.from, bGuess && { x: bGuess.node.x + bGuess.node.w / 2, y: bGuess.node.y + bGuess.node.h / 2 });
  if (!a) return null;
  const b = endpointGeometry(model, edge.to, { x: a.x, y: a.y });
  if (!b) return null;
  return { a, b };
}

// export: 検証から幹線の設計そのものを見るため（描画を再現しなくても members / lane を確かめられる）
export function computeTrunks(model) {
  const nodes = new Map(model.nodes.map(n => [n.id, n]));
  const byTarget = new Map();
  for (const e of model.edges) {
    if (!e.__lifted) continue;                       // 束ねるのは集約線だけ（手置きの経路は変えない）
    const t = String(e.to).split(':')[0];
    if (!byTarget.has(t)) byTarget.set(t, []);
    byTarget.get(t).push(e);
  }
  const plan = new Map();
  for (const [tid, edges] of byTarget) {
    const t = nodes.get(tid);
    if (!t || edges.length < TRUNK_MIN) continue;
    const srcs = edges.map(e => nodes.get(String(e.from).split(':')[0])).filter(Boolean);
    if (srcs.length < TRUNK_MIN) continue;
    const cx = t.x + t.w / 2, cy = t.y + t.h / 2;
    const mx = srcs.reduce((s, n) => s + n.x + n.w / 2, 0) / srcs.length;
    const my = srcs.reduce((s, n) => s + n.y + n.h / 2, 0) / srcs.length;
    const dx = mx - cx, dy = my - cy;
    // 送り手の重心がある側を第一候補に（回り込ませない）。その側が塞がっていたら他の側も試す。
    const first = Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? 'bottom' : 'top') : (dx > 0 ? 'right' : 'left');
    const opposite = { bottom: 'top', top: 'bottom', left: 'right', right: 'left' };
    const sides = [first, ...['bottom', 'top', 'right', 'left'].filter(s => s !== first && s !== opposite[first]), opposite[first]];
    const rects = model.nodes.filter(n => n.id !== tid)
      .map(n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + (n.collapsed ? 28 : n.h) }));

    let found = null;
    // ⚠ レーンは固定距離では置けない。実測（host_private）では既定の 46px のレーンが
    //   隣の箱 viewer (GitHub Pages) を横切っており、そこで諦めて**束ねられていなかった**。
    //   距離を何段か試し、それでも駄目なら側を変える。全部塞がっていたときだけ束ねない。
    outer:
    for (const side of sides) {
      const horiz = side === 'bottom' || side === 'top';
      for (const gap of TRUNK_GAPS) {
        const lane = side === 'bottom' ? t.y + t.h + gap
          : side === 'top' ? t.y - gap
            : side === 'right' ? t.x + t.w + gap : t.x - gap;
        const entry = side === 'bottom' ? { x: cx, y: t.y + t.h }
          : side === 'top' ? { x: cx, y: t.y }
            : side === 'right' ? { x: t.x + t.w, y: cy } : { x: t.x, y: cy };
        const junction = horiz ? { x: cx, y: lane } : { x: lane, y: cy };
        // 各線がレーンへ降りる点（送り手の中心座標。同じ点に重ならないよう最低 14px 離す）
        const drops = new Map();
        const used = [];
        for (const e of edges) {
          const s = nodes.get(String(e.from).split(':')[0]);
          if (!s) continue;
          let v = horiz ? s.x + s.w / 2 : s.y + s.h / 2;
          while (used.some(u => Math.abs(u - v) < 14)) v += 14;
          used.push(v);
          drops.set(e.id, v);
        }
        if (drops.size < TRUNK_MIN) continue;
        const lo = Math.min(...used, horiz ? junction.x : junction.y);
        const hi = Math.max(...used, horiz ? junction.x : junction.y);
        const laneSeg = horiz ? [{ x: lo, y: lane }, { x: hi, y: lane }] : [{ x: lane, y: lo }, { x: lane, y: hi }];
        // レーンも、レーンから箱へ入る枝も、箱を突き抜けてはいけない（§23.4）
        if (pathHitCount(laneSeg, rects) > 0) continue;
        if (pathHitCount([junction, entry], rects) > 0) continue;

        // ⚠ 幹線を使うかは**線ごと**に決め、**採用が 3 本に満たないなら幹線を作らない**。
        //   全部まとめて通すと、行き先のすぐ隣にいる送り手まで一度レーンまで降りて戻る
        //   （実測: app → host_private が x1.1 → x2.9、site → host_private が x1.2 → x2.7）。
        //   逆に 1〜2 本しか乗らなければ「幹」にならず、ただ遠回りした線が増えるだけ。
        const accepted = new Map();
        for (const e of edges) {
          const v = drops.get(e.id);
          if (typeof v !== 'number') continue;
          const g = edgeEnds(model, e);
          if (!g) continue;
          const er = obstacleRects(model, e);
          const lanePt = horiz ? { x: v, y: lane, side } : { x: lane, y: v, side };
          const viaTrunk = dedupe([...routeAvoiding(g.a, lanePt, er), junction, entry]);
          if (pathHitCount(viaTrunk, er) > 0) continue;
          const direct = routeAvoiding(g.a, g.b, er);
          if (pathLength(viaTrunk) > pathLength(direct) * TRUNK_TOLERANCE) continue;
          accepted.set(e.id, v);
        }
        if (accepted.size < TRUNK_MIN) continue;
        found = { side, horiz, lane, junction, entry, drops: accepted };
        break outer;
      }
    }
    if (!found) continue;
    plan.set(tid, found);
  }
  return plan;
}

function trunkPlan(model) {
  if (model.layout?.bundle === false) return new Map();   // §99 束ねない
  const sig = trunkSignature(model);
  const hit = trunkCache.get(model);
  if (hit && hit.sig === sig) return hit.plan;
  const plan = computeTrunks(model);
  trunkCache.set(model, { sig, plan });
  return plan;
}

// ─── バスバー（layer band port）── ユーザー提案「バスバーのイメージ」2026-09-21 ─────────────
// 帯（layer band）をまたぐ線が、帯ごとにバラバラな目的地へ思い思いの経路で長距離を走ると図が
// 煩雑になる（実測: overview_auto で帯をまたぐ線 10 本・直交経路の総長 6728px。Rules
// （FOUNDATION）から出る references ×N が DEVELOPMENT の帯を縦断して PUBLISH まで伸びていた）。
//
// §23.3 幹線集約（fan-in trunk）は「同じ行き先へ集まる」線を束ねるが、この煩雑さは
// **行き先がバラバラでも帯の境界を越える**線が原因で fan-in の形をしていないので trunk では
// 束ねられない。ユーザー提案どおり、**帯ごとに 1 個のポートを置き、帯をまたぐ線はすべて
// 「自分の帯のポート → 相手の帯のポート」で中継する**（箱→自分の帯のポート→相手の帯のポート→
// 相手の箱）。ポート間はどの帯の組合せでも同じスパイン（帯の外側を通る 1 本の直線）上を通るので、
// 描画上は複数の線が同じ区間を重ねて走る＝バスバーに見える（新しい描画要素を足さず trunk と
// 同じ「経路を重ねる」原理で束ねる）。
//
// 【設計判断1: ポートは何者か】グラフのノードではなく**描画のたびに計算する派生の点**（保存しない）。
// §6 のバイト安定はここでは自明に保たれる——モデルに何も足さないので stripDerived が剥がす
// ものも無い（新しい __derived マーカーそのものを作らない、が答え）。座標はノード位置
// （layoutByLayerBands が置いた x/y）と model.layout.direction だけから決まり、
// 層の数・名前など特定リポジトリ固有の値は一切参照しない＝他プロジェクトでも同じ関数で成り立つ。
//
// 【設計判断2: いつバスバーにするか】帯をまたぐ __lifted 辺が BUSBAR_MIN（3）本に満たなければ
// 作らない。§23.3 が「3 本未満は束ねない」と決めた前例と同じ理由——1〜2 本ならポートを経由する
// 方が素直な直線より遠回りになる。
// ⚠ 線ごとの採否（trunk の TRUNK_TOLERANCE のような倍率での足切り）は**実測の上で採らなかった**。
//   ある利用側の overview_auto で試したところ、束ねたい張本人（Rules→site/app/tool_a/
//   tool_x の4本＝ユーザーが「煩雑」と指摘した実例そのもの）が比 1.4〜4.3 で軒並み弾かれ、
//   残ったのは元々 trunk が面倒を見ていた別件だけだった。スパインは帯の**外周**（衝突しない
//   代わりに帯の反対側の箱は帯の幅ぶん遠回りする）なので、trunk のレーン（対象の直近に置ける）
//   と違って「遠くにいるからこそ長距離を引いていた箱」ほど弾かれる逆転が起きる。
//   → 帯またぎ線は**箱を貫通しない限りすべてバスへ乗せる**（貫通だけは §23.4 のとおり個別に
//   外す）。本物のバスバーも配線が長いからと一部だけ直結には戻さない——線ごとの最短性より、
//   全部が同じレールを通ることの一貫性を図の可読性として優先した（詳しい実測値は下記コード）。
//
// 【設計判断3: ポートの位置と本数】入口・出口を分けず、**帯ごとに 1 個の共有ポート**にした
// （帯へ出入りする線をまとめて 1 点で受ける）。分けなかった理由: 本数が少ないうちは点が2つに
// 増えるだけで見た目の得が無く、分けたときの新しい判断（どちらのポートを使うか）を増やして
// 実装と検査の両方を複雑にする。まず1点にまとめて実測し、混み合う図が実際に出てから分割を
// 検討する方が、いま確かめられない仮説に実装を割かずに済む。
// 位置は「積む向き（direction）と直交する軸」の外側に、帯をまたぐ全帯で共通の 1 本のスパイン
// （直線）を置く。direction が TB なら帯は縦に積まれる（along=y・cross=x）のでスパインは縦の
// 直線、LR なら帯は横に積まれる（along=x・cross=y）のでスパインは横の直線——`layoutByLayerBands`
// が「帯の中の流れは積む向きと直交させる」（§21.3）のと対になる向き。層が 2 つでも 5 つでも
// 同じ式でスパインの端が伸び縮みするだけ。cross 軸の最小側・最大側の両方を試し、**採用本数が
// 基準を満たす側の中から総経路長が短い方**を採る（trunk が対象ごとに近い側を選ぶのと同じ発想を、
// 線ごとではなく図全体で 1 回だけ行う——帯ごとに違う側のポートを持たせると「同じ帯なのに
// 2 か所から出入りする」ことになり、設計判断3の前段（1 帯 1 ポート）と矛盾するため）。
//
// 【設計判断4: ラベル】中継しても1本のポリラインのまま描く（新しいエッジオブジェクトを作らない）
// ので、ラベルは既存のどの派生エッジとも同じ「経路の中点」に1個だけ付く——分岐・二重表示は
// 構造上起きない（1本の <path> なので、既存の freeLabelPoint／polylineMidpoint がそのまま働く）。
//
// 【設計判断5: 2.5D/3D】flat と同じ edgePolyline をそのまま使う iso は自動的にバスバー経路を
// 継承する（弧長比で標高を補間する既存ロジックがそのまま働く）。webgl はもともと 2D ルータを
// 使わず箱の中心を直線で結ぶ（§23.3 の trunk も同様に webgl には及ばない）ので、バスバーも
// webgl には影響しない＝退行しない。
const BUSBAR_MIN = 3;
const BUSBAR_MARGINS = [60, 100, 140, 180, 220];  // スパインを置く候補（帯の外側からの距離。近い順）
const busCache = new WeakMap();

function busbarSignature(model) {
  let s = `${model.nodes.length}|${model.edges.length}|${model.layout?.direction || 'TB'}`;
  for (const n of model.nodes) s += `|${n.x},${n.y},${n.w},${n.h},${n.layer}`;
  return s;
}

// export: 検証からバスバーの設計そのものを見るため（描画を再現しなくても採否・スパイン位置を確かめられる）
export function computeBusbar(model) {
  const horizontal = (model.layout?.direction || 'TB') === 'LR';
  const byLayer = new Map();
  for (const n of model.nodes) {
    const l = n.layer || 'base';
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l).push(n);
  }
  if (byLayer.size < 2) return null;   // 帯が1つしか無い＝バスバーの意味が無い（layoutByLayerBands と同じ判定）

  const alongOf = n => horizontal ? n.x : n.y;
  const alongEndOf = n => horizontal ? n.x + n.w : n.y + n.h;
  const crossOf = n => horizontal ? n.y : n.x;
  const crossEndOf = n => horizontal ? n.y + n.h : n.x + n.w;
  const bands = new Map();
  for (const [l, ns] of byLayer) {
    const a1 = Math.min(...ns.map(alongOf)), a2 = Math.max(...ns.map(alongEndOf));
    bands.set(l, {
      along: (a1 + a2) / 2,
      crossMin: Math.min(...ns.map(crossOf)),
      crossMax: Math.max(...ns.map(crossEndOf)),
    });
  }
  const crossMinBase = Math.min(...[...bands.values()].map(b => b.crossMin));
  const crossMaxBase = Math.max(...[...bands.values()].map(b => b.crossMax));
  const alongsSorted = [...bands.values()].map(b => b.along).sort((p, q) => p - q);

  // 帯をまたぐ __lifted 辺だけが対象（手置き・通常の派生エッジの経路は変えない。§23.4 と同じ方針）
  const crossing = model.edges.filter(e => {
    if (!e.__lifted) return false;
    const fn = model.nodes.find(n => n.id === String(e.from).split(':')[0]);
    const tn = model.nodes.find(n => n.id === String(e.to).split(':')[0]);
    return fn && tn && (fn.layer || 'base') !== (tn.layer || 'base');
  });
  if (crossing.length < BUSBAR_MIN) return null;

  const allRects = model.nodes.map(n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + (n.collapsed ? 28 : n.h) }));

  // ⚠ 実測（ある実リポジトリの overview_auto・2026-09-21）でトランクと同じ「直接引くより 1.6 倍を超えて
  //   長くなる線は外す」という線ごとの許容を試したところ、束ねたい張本人だった
  //   Rules→site/app/tool_a/tool_x の4本（ユーザーが「煩雑」と指摘した実例そのもの）
  //   が比 1.4〜4.3 で軒並み弾かれ、残ったのはたまたま近くにいた別件（trunk が既に面倒を見ていた
  //   fan-in）だけだった。トランクのレーンは「対象の直近」に置けるので線ごとの回り道が小さいが、
  //   バスバーのスパインは**帯の外周**（=必ず衝突しない代わりに、帯の反対側にいる箱は帯の幅ぶん
  //   遠回りする）なので、同じ倍率基準をそのまま持ち込むと「束ねたい本人ほど弾かれる」
  //   （帯の反対側にいるからこそ長距離を引いていた＝そこが煩雑さの原因だった）逆転が起きる。
  //   → **線ごとの倍率での足切りをやめ、帯またぎ線は「箱を貫通しない限り全部バスへ乗せる」**。
  //   本物のバスバーも、配線が多少長くなるからといって特定の線だけ直結には戻さない——
  //   全部が同じレールを使うことの一貫性の方が、個々の線の最短性より図の可読性に効く。
  //   貫通だけは §23.4 のとおり実質禁止のまま個別に外す（安全側の足切りは維持）。
  const sideSpecs = [
    { key: 'min', crossBase: crossMinBase, dir: -1, side: horizontal ? 'bottom' : 'right' },
    { key: 'max', crossBase: crossMaxBase, dir: 1, side: horizontal ? 'top' : 'left' },
  ];

  // 左右（上下）どちら側にスパインを置くか: 通れる中で一番近い margin を側ごとに 1 つ選び、
  // 採用本数が基準（BUSBAR_MIN）を満たす側の中から、総経路長が短い方を採る
  // （§23.3 が対象ごとに近い側を選ぶのと同じ発想を、線ごとではなく図全体で 1 回だけ行う）。
  let bestPlan = null, bestPorts = null, bestLen = Infinity;
  for (const spec of sideSpecs) {
    for (const margin of BUSBAR_MARGINS) {
      const spineCross = spec.crossBase + spec.dir * margin;
      const spineSeg = horizontal
        ? [{ x: alongsSorted[0], y: spineCross }, { x: alongsSorted[alongsSorted.length - 1], y: spineCross }]
        : [{ x: spineCross, y: alongsSorted[0] }, { x: spineCross, y: alongsSorted[alongsSorted.length - 1] }];
      if (pathHitCount(spineSeg, allRects) > 0) continue;   // スパイン自体が箱を貫通するなら、この距離は諦める（§23.4）

      const ports = new Map();
      for (const [l, b] of bands) {
        ports.set(l, horizontal ? { x: b.along, y: spineCross, side: spec.side } : { x: spineCross, y: b.along, side: spec.side });
      }

      const plan = new Map();
      const usedLayers = new Set();
      let total = 0;
      for (const e of crossing) {
        const fn = model.nodes.find(n => n.id === String(e.from).split(':')[0]);
        const tn = model.nodes.find(n => n.id === String(e.to).split(':')[0]);
        const portA = ports.get(fn.layer || 'base'), portB = ports.get(tn.layer || 'base');
        const g = edgeEnds(model, e);
        if (!g) continue;
        const er = obstacleRects(model, e);
        const viaBus = dedupe([...routeAvoiding(g.a, portA, er), ...routeAvoiding(portB, g.b, er)]);
        if (pathHitCount(viaBus, er) > 0) continue;          // 箱の貫通は実質禁止（§23.4）——この線だけ直接ルートへ残す
        plan.set(e.id, viaBus);
        total += pathLength(viaBus);
        usedLayers.add(fn.layer || 'base'); usedLayers.add(tn.layer || 'base');
      }
      // ⚠ 採用が基準本数に満たないならこの margin は使わず、次の margin を試す（§23.3 のレーン距離
      //   探索と同じ理由: 個々の線の貫通がたまたまこの margin でだけ起きている場合がありうる）。
      //   満たしたら、この側ではこれ以上大きい margin を試さない——実測では margin を上げるほど
      //   総距離が単調に悪化するので、通った最小 margin がその側の最良解になる。
      if (plan.size >= BUSBAR_MIN) {
        if (total < bestLen) {
          bestPlan = plan; bestLen = total;
          // §32.9 ポートの印: 実際に使われた帯（bestPlan に載った線の両端の帯）だけを返す。
          // 使われていない帯にまで印を描くと「なぜここにも点があるのか」が余計な疑問を生む。
          bestPorts = new Map([...ports].filter(([l]) => usedLayers.has(l)));
        }
        break;
      }
    }
  }
  return bestPlan ? { plan: bestPlan, ports: bestPorts } : null;
}

// §32.9 ポートの印を描くための窓（検証・レンダラ共通）。computeBusbar と同じキャッシュを共有する。
function busbarResult(model) {
  if (model.layout?.bundle === false) return null;   // §99 束ねない（箱から箱へ直接）
  const sig = busbarSignature(model);
  const hit = busCache.get(model);
  if (hit && hit.sig === sig) return hit.result;
  const result = computeBusbar(model);
  busCache.set(model, { sig, result });
  return result;
}

// export: レンダラ（flat/iso）がポートの印を描くための窓。帯 id → {x,y,side}。無ければ null。
export function busbarPorts(model) { return busbarResult(model)?.ports || null; }

const LIFT_ROUTE_SIDES = ['top', 'right', 'bottom', 'left'];
function scoreRoute(pts, rects) {
  return pathHitCount(pts, rects) * BOX_HIT_COST + pathLength(pts) + pts.length * CORNER_COST;
}

// §23.4 実測（2026-09-20）: 帯の中のランクが箱の高さより狭い間隔で並ぶと、上下に隣接する箱が
// 挟むように重なり、**その脇を通る経路は「入る辺（entry side）」を変えないと存在しない**のに
// 既定は autoSide（相手の中心方向）で決めた 1 組の辺しか試していなかった（幹線 §23.3 は
// レーン距離を複数試すのに、単独の線は辺を 1 組しか試さない、という非対称があった）。
// ポート指定が無い端点だけ、両端の4辺の組み合わせ（最大16通り）を routeAvoiding へ渡して
// スコア最小（貫通 0 が最優先・BOX_HIT_COST が支配するので自然にそうなる）を選ぶ。
// ポート指定がある端点（人が指定した辺）はこれまで通り尊重し、辺を変えない。
function bestAvoidingRoute(model, edge, aGeom, bGeom, rects) {
  const aEp = resolveEndpoint(model, edge.from);
  const bEp = resolveEndpoint(model, edge.to);
  if (!aEp || !bEp || aEp.port || bEp.port) return routeAvoiding(aGeom, bGeom, rects);
  const aSides = [aGeom.side, ...LIFT_ROUTE_SIDES.filter(s => s !== aGeom.side)];
  const bSides = [bGeom.side, ...LIFT_ROUTE_SIDES.filter(s => s !== bGeom.side)];
  let best = null;
  for (const aSide of aSides) {
    const a = { ...portPoint(aEp.node, { side: aSide, offset: 0.5 }), node: aEp.node };
    for (const bSide of bSides) {
      const b = { ...portPoint(bEp.node, { side: bSide, offset: 0.5 }), node: bEp.node };
      const pts = routeAvoiding(a, b, rects);
      const score = scoreRoute(pts, rects);
      if (!best || score < best.score - 1e-9) best = { score, pts };
    }
  }
  return best ? best.pts : routeAvoiding(aGeom, bGeom, rects);
}

// ─── §23.4（2026-09-21 拡張）: 「普通の」エッジの自己貫通を防ぐ ──────────────────────
// 背景: 回避ルータ（bestAvoidingRoute/routeAvoiding）は __lifted エッジにしか使っていない
// （既存の派生/手置きエッジの経路を変えない、という §7.4 の設計判断をそのまま踏襲）。
// だが実測（ある実リポジトリの `imports` 図・126 本中 146 件 own-endpoint pierce）で分かったのは、
// これは「バスバーだけの問題」ではなく routeOrthogonal 自体の欠陥だったこと: ノードに
// 固定ポート（例: type:"output" の out=right/in=left）があると、相手が実際にはポートの
// 向きと逆側（例: 出口は右固定なのに相手は左下）にいる配置で、L/Z の「合流点」計算
// （facingMid が null を返す側＝相手が背後にいる側）が、出口スタブから相手側へ戻る区間で
// 自分自身の箱をそのまま横切る（出口→合流点の区間が、出口が乗っている箱の内側を通過する）。
// 直し方: 既存の見た目は変えない（回帰を避ける・§7.4 の設計判断を尊重）— routeOrthogonal の
// 結果が**自分の2端点**を貫通しないかだけを確かめ、貫通するときだけ routeAvoiding
// （自分の2端点だけを障害物にした回避）へフォールバックする。貫通しない大多数のエッジは
// 従来どおり routeOrthogonal のまま＝既存図のピクセルは変わらない。
function ownEndpointRects(aGeom, bGeom) {
  const out = [];
  if (aGeom.node) out.push({ x1: aGeom.node.x, y1: aGeom.node.y, x2: aGeom.node.x + aGeom.node.w, y2: aGeom.node.y + (aGeom.node.collapsed ? 28 : aGeom.node.h) });
  if (bGeom.node) out.push({ x1: bGeom.node.x, y1: bGeom.node.y, x2: bGeom.node.x + bGeom.node.w, y2: bGeom.node.y + (bGeom.node.collapsed ? 28 : bGeom.node.h) });
  return out;
}
export function safeOrthogonal(aGeom, bGeom) {
  const base = routeOrthogonal(aGeom, bGeom);
  const own = ownEndpointRects(aGeom, bGeom);
  if (!own.length || pathHitCount(base, own) === 0) return base;
  return routeAvoiding(aGeom, bGeom, own);
}

// ─── §67 #1 戻り線の通り道 ───
// layered の図で、行き先が出どころより流れの上手（TB なら上・LR なら左）にあり、ループを閉じる線＝戻り線。
// 出どころの右辺（LR なら下辺）から出て、その間の段にある箱と枠の外側の通り道を通り、行き先の同じ辺へ入る。
// 戻り線が何本もあれば、短いものほど内側の通り道を使う。手で引いた経由点（waypoints）がある線は触らない。
const BACK_GAP = 24, BACK_LANE = 16;
const backCache = new WeakMap();
function isBackEdge(model, edge) {
  if (model?.layout?.algorithm !== 'layered' || edge.waypoints?.length || edge.kind === 'straight' || edge.kind === 'curve') return null;
  const a = resolveEndpoint(model, edge.from)?.node, b = resolveEndpoint(model, edge.to)?.node;
  if (!a || !b || a === b) return null;
  const lr = model.layout.direction === 'LR';
  const up = lr ? b.x + b.w <= a.x : b.y + b.h <= a.y;
  return up ? { a, b, lr } : null;
}
function backLanes(model) {
  const sig = model.nodes.map(n => `${n.x},${n.y},${n.w},${n.h}`).join(';') + '|' + model.edges.length;
  const hit = backCache.get(model);
  if (hit && hit.sig === sig) return hit.lanes;
  // 上手を指すだけでは戻り線と呼ばない（帯の折り返し・層帯でも上を向く）。行き先から出どころへ
  // 他の線でたどり着ける＝その線がループを閉じているときだけ戻り線として回す。
  const key = r => String(r).split(':')[0];
  const adj = new Map();
  for (const e of model.edges) { const f = key(e.from); if (!adj.has(f)) adj.set(f, []); adj.get(f).push([key(e.to), e]); }
  const closesLoop = (e) => {
    const goal = key(e.from), seen = new Set([key(e.to)]), stack = [key(e.to)];
    while (stack.length) {
      const u = stack.pop();
      if (u === goal) return true;
      for (const [v, via] of adj.get(u) || []) if (via !== e && !seen.has(v)) { seen.add(v); stack.push(v); }
    }
    return false;
  };
  const list = [];
  for (const e of model.edges) { const g = isBackEdge(model, e); if (g && closesLoop(e)) list.push({ e, ...g }); }
  const span = (x) => x.lr ? (x.a.x - x.b.x) : (x.a.y - x.b.y);
  list.sort((p, q) => span(p) - span(q) || String(p.e.id).localeCompare(String(q.e.id)));
  const rects = [...model.nodes.map(n => ({ x: n.x, y: n.y, w: n.w, h: n.h })),
    ...(model.groups || []).map(g => { try { return groupRect(model, g); } catch { return null; } }).filter(Boolean)];
  const lanes = new Map();
  const taken = [];   // 既に使った通り道 { pos, lo, hi }
  // §69 列に折り返した図では、戻り線は自分の列の中（その列の箱と枠の外側）だけを回る。
  // 列＝x の範囲が重なり合う箱のかたまり（印の丸も含む）
  const cols = [];
  if (model.layout?.columns && model.layout.direction !== 'LR') {
    for (const n of [...model.nodes].sort((p, q) => p.x - q.x)) {
      const c = cols.at(-1);
      if (c && n.x < c.x2) { c.x2 = Math.max(c.x2, n.x + n.w); c.ids.add(n.id); } else cols.push({ x1: n.x, x2: n.x + n.w, ids: new Set([n.id]) });
    }
  }
  for (const x of list) {
    const col = cols.find(c => c.ids.has(x.a.id)) || null;
    // 間の範囲（流れ方向）にかかる箱と枠の外端
    const lo = x.lr ? x.b.x : x.b.y, hi = x.lr ? x.a.x + x.a.w : x.a.y + x.a.h;
    // 自分の 2 箱の外端から始め、すぐ外側（BACK_GAP×3 以内）に続く箱と枠だけを越えていく。
    // 離れた所にある箱（折り返した隣の列など）は越えない＝通り道が図の端まで飛ばない
    const side = r => x.lr ? { lo: r.y, hi: r.y + r.h } : { lo: r.x, hi: r.x + r.w };
    const near = rects.filter(r => { const rlo = x.lr ? r.x : r.y, rhi = x.lr ? r.x + r.w : r.y + r.h; return !(rhi < lo || rlo > hi); })
      .filter(r => !col || (r.x < col.x2 && r.x + r.w > col.x1));
    let edgeOut = Math.max(side(x.a).hi, side(x.b).hi);
    for (let grew = true; grew;) {
      grew = false;
      for (const r of near) { const sr = side(r); if (sr.lo < edgeOut + BACK_GAP * 3 && sr.hi > edgeOut) { edgeOut = sr.hi; grew = true; } }
    }
    let pos = edgeOut + BACK_GAP;
    for (const t of taken) if (t.col === col && !(t.hi < lo || t.lo > hi) && pos <= t.pos) pos = t.pos + BACK_LANE;
    taken.push({ pos, lo, hi, col });
    lanes.set(x.e, { pos, lr: x.lr });
  }
  backCache.set(model, { sig, lanes });
  return lanes;
}
export function backEdgeRoute(model, edge) {
  if (!isBackEdge(model, edge)) return null;
  const lane = backLanes(model).get(edge);
  if (!lane) return null;
  // LR は x と y を入れ替えて TB と同じ計算をする（右辺 ⇔ 下辺）
  const T = lane.lr ? (r) => ({ x: r.y, y: r.x, w: r.h, h: r.w }) : (r) => r;
  const P = lane.lr ? (p) => ({ x: p.y, y: p.x }) : (p) => p;
  const A = resolveEndpoint(model, edge.from).node, B = resolveEndpoint(model, edge.to).node;
  const a = T(A), b = T(B);
  const others = model.nodes.filter(n => n !== A && n !== B).map(T);
  const xa = a.x + a.w, xb = b.x + b.w, ya = a.y + a.h / 2, yb = b.y + b.h / 2;
  // 出どころ・行き先の段に他の箱があれば、横に走る線がそれを貫かないよう、段の外（下・上）へ一度ずらす
  const blockers = (y, x1) => others.filter(r => y > r.y - 1 && y < r.y + r.h + 1 && r.x + r.w > x1 && r.x < lane.pos);
  const stub = BACK_LANE;
  const pts = [{ x: xa, y: ya }];
  const hitA = blockers(ya, xa);
  if (hitA.length) {
    const yc = Math.max(a.y + a.h, ...hitA.map(r => r.y + r.h)) + BACK_GAP / 2;
    pts.push({ x: xa + stub, y: ya }, { x: xa + stub, y: yc }, { x: lane.pos, y: yc });
  } else pts.push({ x: lane.pos, y: ya });
  const hitB = blockers(yb, xb);
  if (hitB.length) {
    const yc = Math.min(b.y, ...hitB.map(r => r.y)) - BACK_GAP / 2;
    pts.push({ x: lane.pos, y: yc }, { x: xb + stub, y: yc }, { x: xb + stub, y: yb });
  } else pts.push({ x: lane.pos, y: yb });
  pts.push({ x: xb, y: yb });
  return pts.map(P);
}

// ─── §70 段を飛ばす線の通り道 ───
// TB の layered の図で、前向きの線が 2 段以上を飛ばし、今の通り道が途中の箱を貫くときだけ回す。
// 箱の配置は変えない。出どころの下から、途中の箱の左右の外のうち出どころに近い側へ寄せてまっすぐ下り、
// 行き先の手前で曲がって上から入る。それでも箱を貫くなら今の通り道のまま（悪くはしない）。
// 手で引いた経由点・直線/曲線・リフトエッジ・戻り線・LR の図は触らない（2026-10-25 ユーザー決定）。
export function skipEdgeRoute(model, edge, aGeom, bGeom, base) {
  if (model?.layout?.algorithm !== 'layered' || model.layout.direction === 'LR') return null;
  if (edge.waypoints?.length || edge.kind === 'straight' || edge.kind === 'curve' || edge.__lifted) return null;
  const A = aGeom.node, B = bGeom.node;
  if (!A || !B || A === B || B.y < A.y + A.h) return null;
  if (aGeom.side !== 'bottom' || bGeom.side !== 'top') return null;
  const R = n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h });
  const others = model.nodes.filter(n => n !== A && n !== B).map(R);
  if (!base || pathHitCount(base, others) === 0) return null;
  const ya = aGeom.y, yb = bGeom.y;
  // 途中の段の箱（出どころの下端と行き先の上端の間にかかるもの）
  const mids = others.filter(r => r.y2 > ya && r.y1 < yb);
  if (!mids.length) return null;
  const yS = ya + BACK_GAP / 2, yT = yb - BACK_GAP;
  if (yT <= yS) return null;
  const blocks = x => mids.some(r => x > r.x1 - 1 && x < r.x2 + 1 && r.y2 > yS && r.y1 < yT);
  // x から左右へ、途中の箱を続けて越えた先の通り道
  const lane = (x, dir) => {
    for (let guard = 0; guard < mids.length + 1 && blocks(x); guard++) {
      const hit = mids.filter(r => x > r.x1 - 1 && x < r.x2 + 1 && r.y2 > yS && r.y1 < yT);
      x = dir < 0 ? Math.min(...hit.map(r => r.x1)) - BACK_GAP : Math.max(...hit.map(r => r.x2)) + BACK_GAP;
    }
    return blocks(x) ? null : x;
  };
  const ax = aGeom.x, bx = bGeom.x;
  const cands = blocks(ax) ? [lane(ax, -1), lane(ax, 1)].filter(x => x !== null) : [ax];
  cands.sort((p, q) => Math.abs(p - ax) - Math.abs(q - ax) || p - q);
  for (const x of cands) {
    const pts = x === ax
      ? [{ x: ax, y: ya }, { x: ax, y: yT }, { x: bx, y: yT }, { x: bx, y: yb }]
      : [{ x: ax, y: ya }, { x: ax, y: yS }, { x, y: yS }, { x, y: yT }, { x: bx, y: yT }, { x: bx, y: yb }];
    const route = dedupe(pts);
    if (pathHitCount(route, others) === 0) return route;
  }
  return null;
}

// ─── §153 箱を貫く線の回り道 ───
// layered の図（TB・LR）で、今の通り道が出どころ・行き先以外の箱を貫く線だけ、回避の計算（§23.4。枠をまたぐ線と同じもの）で
// 引き直す。貫く数が減るときだけ採る（減らなければ今の通り道のまま＝悪くはしない）。貫かない線は 1px も変えない。
// 回り道が長くなっても回す（2026-11-20 ユーザー決定）。箱の配置は変えない。
export function detourRoute(model, edge, aGeom, bGeom, base) {
  if (!base || model?.layout?.detour === false) return base;
  const rects = obstacleRects(model, edge), h0 = pathHitCount(base, rects);
  if (h0 === 0) return base;
  const sig = model.nodes.map(n => `${n.x},${n.y},${n.w},${n.h}`).join(';') + '|' + base.map(p => `${p.x},${p.y}`).join(' ');
  let memo = detourCache.get(model);
  if (!memo) detourCache.set(model, memo = new Map());
  const hit = memo.get(edge);
  if (hit && hit.sig === sig) return hit.pts;
  let best = base, bh = h0;
  const alt = bestAvoidingRoute(model, edge, aGeom, bGeom, rects), ah = alt ? pathHitCount(alt, rects) : Infinity;
  if (ah < bh) { best = alt; bh = ah; }
  if (bh > 0) {
    // 辺を名指ししていない端は、4 辺の組み合わせを試す（bestAvoidingRoute と同じ決まり）
    const aEp = resolveEndpoint(model, edge.from), bEp = resolveEndpoint(model, edge.to);
    const free = aEp && bEp && !aEp.port && !bEp.port;
    const aS = free ? [aGeom.side, ...LIFT_ROUTE_SIDES.filter(x => x !== aGeom.side)] : [aGeom.side];
    const bS = free ? [bGeom.side, ...LIFT_ROUTE_SIDES.filter(x => x !== bGeom.side)] : [bGeom.side];
    let two = null;
    for (const sa of aS) for (const sb of bS) {
      const a = free ? { ...portPoint(aEp.node, { side: sa, offset: 0.5 }) } : aGeom, b = free ? { ...portPoint(bEp.node, { side: sb, offset: 0.5 }) } : bGeom;
      const r = twoLaneRoute(a, b, rects);
      if (r && (!two || r.len < two.len)) two = r;
    }
    if (two) { best = two.pts; bh = 0; }
  }
  memo.set(edge, { sig, pts: best });
  return best;
}
const detourCache = new WeakMap();
// 曲がり 1 回（通り道 1 本）で箱をよけられない線のための、通り道 2 本（縦 1 本・横 1 本）の回り道。
// 候補の通り道は、両端を包む範囲にかかる箱の外側（OBSTACLE_CLEARANCE）だけ。箱を 1 つも貫かない中でいちばん短いものを返す（無ければ null）。
function twoLaneRoute(aGeom, bGeom, rects, stub = 24) {
  if (!aGeom.side || !bGeom.side || rects.length > MAX_ROUTE_OBSTACLES) return null;
  const p0 = { x: aGeom.x, y: aGeom.y }, p1 = { x: bGeom.x, y: bGeom.y };
  const a2 = { x: p0.x + OUT[aGeom.side].x * stub, y: p0.y + OUT[aGeom.side].y * stub };
  const b2 = { x: p1.x + OUT[bGeom.side].x * stub, y: p1.y + OUT[bGeom.side].y * stub };
  const c = OBSTACLE_CLEARANCE, m = 4 * stub;
  const bx1 = Math.min(a2.x, b2.x) - m, bx2 = Math.max(a2.x, b2.x) + m, by1 = Math.min(a2.y, b2.y) - m, by2 = Math.max(a2.y, b2.y) + m;
  const xs = new Set(), ys = new Set();
  for (const r of rects) {
    if (r.x2 < bx1 || r.x1 > bx2 || r.y2 < by1 || r.y1 > by2) continue;
    xs.add(r.x1 - c); xs.add(r.x2 + c); ys.add(r.y1 - c); ys.add(r.y2 + c);
  }
  let best = null;
  for (const mx of xs) for (const my of ys) {
    for (const pts of [
      [p0, a2, { x: mx, y: a2.y }, { x: mx, y: my }, { x: b2.x, y: my }, b2, p1],
      [p0, a2, { x: a2.x, y: my }, { x: mx, y: my }, { x: mx, y: b2.y }, b2, p1],
    ]) {
      const route = dedupe(pts.map(q => ({ x: q.x, y: q.y })));
      const len = pathLength(route) + route.length * CORNER_COST;
      if (best && len >= best.len) continue;
      if (pathHitCount(route, rects) === 0) best = { len, pts: route };
    }
  }
  return best;
}

const TREE_LANE_GAP = 30;   // §139 layout_algos.js の WRAP_COL_GAP（60）の半分
export function edgePolyline(model, edge) {
  // §69 列をまたぐ線は、出どころから下の印（①②…）までだけを描く
  if (edge.__viaOut) { const { __viaOut, ...rest } = edge; return edgePolyline(model, { ...rest, to: __viaOut }); }
  const bGuess = resolveEndpoint(model, edge.to);
  const aGeom = endpointGeometry(model, edge.from, bGuess && { x: bGuess.node.x + bGuess.node.w / 2, y: bGuess.node.y + bGuess.node.h / 2 });
  if (!aGeom) return null;
  let bGeom = endpointGeometry(model, edge.to, { x: aGeom.x, y: aGeom.y });
  if (!bGeom) return null;
  // §89 layered の折り返し（LR の帯の行末→次の行頭、TB の列の下端→次の列の上端）は、行（列）の隙間を通す。
  // 向きだけで辺を選ぶと、行末から左へ出て同じ行の箱を貫く
  const wrap = !edge.waypoints?.length && model?.layout?.algorithm === 'layered' && wrapSides(model, edge, aGeom.node, bGeom.node);
  if (wrap) {
    const A = aGeom.node, B = bGeom.node;
    const pa = portPoint(A, { side: wrap[0], offset: 0.5 }), pb = portPoint(B, { side: wrap[1], offset: 0.5 });
    const mid = wrap[0] === 'bottom' ? (A.y + A.h + B.y) / 2 : (A.x + A.w + B.x) / 2;
    const wpts = wrap[0] === 'bottom'
      ? [{ x: pa.x, y: pa.y }, { x: pa.x, y: mid }, { x: pb.x, y: mid }, { x: pb.x, y: pb.y }]
      : [{ x: pa.x, y: pa.y }, { x: mid, y: pa.y }, { x: mid, y: pb.y }, { x: pb.x, y: pb.y }];
    return detourRoute(model, edge, { ...pa, node: A }, { ...pb, node: B }, wpts);   // §153
  }
  if (edge.waypoints && edge.waypoints.length) {
    // §46 リフトエッジの自動経路（バスバー・回避ルータ）は入る辺を自由に選ぶ（例: 同じ帯の隣どうしを
    // 下回りの U 字で結ぶ）。その経路を手直しで経由点に実体化したあと、端点だけ既定のポート辺へ
    // 戻すと、最後の足が**箱の中を通って反対側の辺へ**刺さる（架空の見本の図で実測: 下から来た線が
    // 箱を縦断して上辺に付いた）。だからリフトエッジは、端点を「隣の経由点を向く辺」に置く。
    // 通常の（手置き・派生）エッジは名指しのポートを尊重して従来どおり。
    const wps = edge.waypoints;
    // 既定の辺が既に経由点を向いているなら、そのまま（＝実体化しても端点は 1px も動かない）。
    const facing = (ref, w, fallback) => {
      const ep = edge.__lifted && resolveEndpoint(model, ref);
      if (!ep) return fallback;
      const side = autoSide(ep.node, w);
      return side === fallback.side ? fallback : { ...portPoint(ep.node, { side, offset: 0.5 }), node: ep.node };
    };
    const a = facing(edge.from, wps[0], aGeom), b = facing(edge.to, wps[wps.length - 1], bGeom);
    return [{ x: a.x, y: a.y }, ...wps.map(w => ({ x: w.x, y: w.y })), { x: b.x, y: b.y }];
  }
  // §67 #1 layered の戻り線（流れと逆向きの線）は、間の箱と枠の外の通り道を回す
  const back = backEdgeRoute(model, edge);
  if (back) return detourRoute(model, edge, aGeom, bGeom, back);
  if (edge.kind === 'straight' || edge.kind === 'curve') {
    // §62 ポートを名指しした曲線は、その辺の向きに出入りする（左右のポートなら横 S）。名指しが無ければ従来どおり離れた向きで決める
    const sideOf = (ref, g) => (String(ref).includes(':') && edge.kind === 'curve' ? { side: g.side } : {});
    return [{ x: aGeom.x, y: aGeom.y, ...sideOf(edge.from, aGeom) }, { x: bGeom.x, y: bGeom.y, ...sideOf(edge.to, bGeom) }];
  }
  // §139 木で葉を列に並べたとき、2 列目より先の葉への線は前の列の箱を貫く。
  //   そのときだけ、親の高さ（TB なら親の横）のまま行き先の列の手前まで進み、列の隙間を曲がって入る
  if (!edge.__lifted && model?.layout?.algorithm === 'tree') {
    const base = safeOrthogonal(aGeom, bGeom);
    const A = aGeom.node, B = bGeom.node;
    const others = model.nodes.filter(n => n !== A && n !== B && !n.__colMark).map(n => ({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + n.h }));
    const lr = model.layout.direction === 'LR';
    // §146 TB で親の下に字下げして積んだ葉（長い文の木 layout.node.wrap）: どの葉も、左の字下げを通って左辺へ横から入る（そろえる）
    if (A && B && !lr && model.layout.node?.wrap === true && B.x > A.x && B.x < A.x + A.w && B.y > A.y + A.h) {
      const laneX = B.x - TREE_LANE_GAP * 2 / 3, y0 = A.y + A.h + 12, yb = B.y + B.h / 2;
      const side = [{ x: aGeom.x, y: aGeom.y }, { x: aGeom.x, y: y0 }, { x: laneX, y: y0 }, { x: laneX, y: yb }, { x: B.x, y: yb }];
      if (pathHitCount(side, others) === 0) return side;
    }
    if (A && B && pathHitCount(base, others) > 0) {
      const lane = lr ? B.x - TREE_LANE_GAP : B.y - TREE_LANE_GAP;
      const route = lr
        ? [{ x: aGeom.x, y: aGeom.y }, { x: lane, y: aGeom.y }, { x: lane, y: bGeom.y }, { x: bGeom.x, y: bGeom.y }]
        : [{ x: aGeom.x, y: aGeom.y }, { x: aGeom.x, y: lane }, { x: bGeom.x, y: lane }, { x: bGeom.x, y: bGeom.y }];
      if (pathHitCount(route, others) === 0) return route;
    }
    return base;
  }
  // §70 段を飛ばして途中の箱を貫く線は、途中の箱の横を回す（TB の layered だけ）
  if (!edge.__lifted && model?.layout?.algorithm === 'layered') {
    const base = safeOrthogonal(aGeom, bGeom);
    return skipEdgeRoute(model, edge, aGeom, bGeom, base) || detourRoute(model, edge, aGeom, bGeom, base);
  }
  // §7.4 リフトエッジ（枠をまたぐ集約線）だけ障害物回避ルータを使う。
  // 通常の派生/手置きエッジの経路は一切変えない（既存 JSON・検証の幾何は不変）。
  if (edge.__lifted) {
    const rects = obstacleRects(model, edge);
    // バスバー: 帯をまたぐ線で、かつ採用されているなら最優先（同じ帯へ集まる他の線と
    // ポートを共有するので、行き先がバラバラでも§23.3のtrunkより広く束ねられる）。
    const busRoute = busbarResult(model)?.plan?.get(edge.id);
    if (busRoute) return busRoute;
    // §23.3 行き先に幹線があるなら、レーンへ降ろして幹線に合流させる。
    const tp = trunkPlan(model).get(String(edge.to).split(':')[0]);
    const drop = tp && tp.drops.get(edge.id);
    // plan には**幹線に乗ると決まった線だけ**が入っている（採否は computeTrunks で判定済み）。
    if (tp && typeof drop === 'number') {
      const lanePt = tp.horiz ? { x: drop, y: tp.lane, side: tp.side } : { x: tp.lane, y: drop, side: tp.side };
      return dedupe([...routeAvoiding(aGeom, lanePt, rects), tp.junction, tp.entry]);
    }
    return bestAvoidingRoute(model, edge, aGeom, bGeom, rects);
  }
  return safeOrthogonal(aGeom, bGeom);
}

// §89 折り返しの線か: ポートを名指ししていない・LR で行き先が左下の次の行（TB で右上の次の列）
function wrapSides(model, edge, A, B) {
  if ((!edge.__derivedPorts && (String(edge.from).includes(':') || String(edge.to).includes(':'))) || !A || !B) return null;   // 自動で付けた出入口（out / in）は名指しではない
  const lr = model.layout.direction === 'LR';
  if (lr && B.x + B.w <= A.x && B.y >= A.y + A.h) return ['bottom', 'top'];
  if (!lr && B.y + B.h <= A.y && B.x >= A.x + A.w) return ['right', 'left'];
  return null;
}

// 避けるべき障害物（全ノード）。
// §23.4（2026-09-21 改訂）: 以前は edge 自身の両端（from/to）をここで除外していた。
// 理由は「自分の端点には触れる必要があるので障害物にできない」だったが、実測すると
// この除外が**端点そのものではなく端点の内側**まで通行自由にしてしまい、線が自分の
// 繋ぎ先ブロックを内側から貫通する形が実データで 22 件見つかった
// （ユーザー報告 2026-09-21・`lift~links~kas~ls` が kas/ls 双方の内側 148px 相当・
// `lift~publishes~app~host_prod` が host_prod の内側 174px 相当、等）。
// 実際には「端点に触れる」ことと「端点の境界だけに触れる」ことは両立する——
// `portPoint` が返す座標は常にノードの**境界線上**（x===n.x や y===n.y+n.h 等）であり、
// `pathHitCount` の判定は `margin`（既定 1px）だけ内側に食い込んで初めて hit を数える
// （このファイル冒頭の判定式）。つまり境界に乗るだけの正しい経路は、両端を障害物に
// 含めても margin の分だけ余裕を持って hit 扱いされない。除外をやめても正しい経路は
// 通り続け、境界を越えて内側を走る経路だけが BOX_HIT_COST で弾かれるようになる
// （routeAvoiding / bestAvoidingRoute / trunk / busbar は全部ここを通るので、
// 一箇所の直しで §23.4 が言う「線は端点のブロックの内側を走ってはいけない」が
// 経路探索そのものの制約になる。個別の呼び出し側を直す必要はない）。
export function obstacleRects(model, edge) {
  const out = [];
  for (const n of model.nodes) {
    const h = n.collapsed ? 28 : n.h;
    out.push({ x1: n.x, y1: n.y, x2: n.x + n.w, y2: n.y + h });
  }
  return out;
}

export function polylinePath(pts, kind = 'orthogonal', radius = 8, jumps = null) {
  if (!pts || pts.length < 2) return '';
  if (kind === 'curve' && pts.length === 2) {
    const [a, b] = pts;
    // §51 離れている向きに沿って曲げる（横に離れていれば横 S、縦に離れていれば縦 S）。
    // 以前は常に横 S だったので、上下に並んだ箱どうしだと線が横へ膨らんでから戻っていた。
    const side = a.side || b.side;
    const vertical = side ? side === 'top' || side === 'bottom' : Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
    if (vertical) {
      const my = (a.y + b.y) / 2;
      return `M${a.x},${a.y} C${a.x},${my} ${b.x},${my} ${b.x},${b.y}`;
    }
    const mx = (a.x + b.x) / 2;
    return `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`;
  }
  if (kind === 'curve') {
    // §51 経由点つきの曲線は、点を通るなめらかな線（Catmull-Rom → 3 次ベジエ）
    let d = `M${pts[0].x},${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
      const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
      d += ` C${c1.x},${c1.y} ${c2.x},${c2.y} ${p2.x},${p2.y}`;
    }
    return d;
  }
  if (kind !== 'orthogonal' || (pts.length === 2 && !jumps?.length)) {
    return 'M' + pts.map(p => `${p.x},${p.y}`).join(' L');
  }
  // 直交折線の角を丸める。§154 jumps（[{ seg, x }]）があれば、横の区間のその位置に上へふくらむ小さな山を入れる
  const jr = jumps?.r || JUMP_R;
  const hop = (i) => {
    const a = pts[i], b = pts[i + 1], dir = Math.sign(b.x - a.x);
    const xs = (jumps || []).filter(j => j.seg === i).map(j => j.x).sort((p, q) => dir * (p - q));
    return xs.map(x => ` L${x - dir * jr},${a.y} A${jr},${jr} 0 0 ${dir > 0 ? 1 : 0} ${x + dir * jr},${a.y}`).join('');
  };
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], a = pts[i - 1], b = pts[i + 1];
    const r = Math.min(radius, dist(a, p) / 2, dist(p, b) / 2);
    const ua = unit(a, p), ub = unit(p, b);
    d += `${hop(i - 1)} L${p.x - ua.x * r},${p.y - ua.y * r} Q${p.x},${p.y} ${p.x + ub.x * r},${p.y + ub.y * r}`;
  }
  d += `${hop(pts.length - 2)} L${pts[pts.length - 1].x},${pts[pts.length - 1].y}`;
  return d;
}

// ─── §154 線の交わりを飛び越す ───
// 直交の線どうしが十字に交わる所で、横の線に小さな山を付ける（縦の線はそのまま）。純粋な計算。
// lines: [{ id, pts, from, to }]（描く座標の折れ線）。返り値: Map(id → [{ seg, x }])（seg ＝ pts[seg]→pts[seg+1] の横の区間）。
// 山を付けないもの: 出どころか行き先が同じ線どうし（枝分かれ・合流は交わりではない）・角や端から近い交わり・隣の山と重なる交わり。
export const JUMP_R = 5;
export function crossingJumps(lines, r = JUMP_R) {
  const key = v => String(v).split(':')[0];
  const H = [], V = [];
  for (const l of lines) {
    if (!l.pts || l.pts.length < 2) continue;
    for (let i = 0; i < l.pts.length - 1; i++) {
      const a = l.pts[i], b = l.pts[i + 1];
      if (Math.abs(a.y - b.y) < 0.01 && Math.abs(a.x - b.x) > 0.01) H.push({ l, i, y: a.y, x1: Math.min(a.x, b.x), x2: Math.max(a.x, b.x) });
      else if (Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) > 0.01) V.push({ l, x: a.x, y1: Math.min(a.y, b.y), y2: Math.max(a.y, b.y) });
    }
  }
  const out = new Map(), m = r + 8;   // 角の丸み（8）と山が重ならない余白
  for (const h of H) {
    const xs = [];
    for (const v of V) {
      if (v.l === h.l) continue;
      const hf = key(h.l.from), ht = key(h.l.to), vf = key(v.l.from), vt = key(v.l.to);
      if (hf === vf || ht === vt) continue;
      if (v.x <= h.x1 + m || v.x >= h.x2 - m || h.y <= v.y1 + r || h.y >= v.y2 - r) continue;
      xs.push(v.x);
    }
    if (!xs.length) continue;
    xs.sort((p, q) => p - q);
    const kept = [];
    for (const x of xs) if (!kept.length || x - kept.at(-1) >= 2 * r + 2) kept.push(x);
    if (!out.has(h.l.id)) out.set(h.l.id, []);
    for (const x of kept) out.get(h.l.id).push({ seg: h.i, x });
  }
  return out;
}

// 折線の弧長 len の位置の点を返す（0 <= len <= 全長。範囲外は端にクランプ）。
// polylineMidpoint（len=全長/2）と freeLabelPoint の探索アンカー（len=全長×anchorT）が共有する。
export function polylinePointAt(pts, len) {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    if (acc + seg >= len || i === pts.length - 1) {
      const t = seg > 0 ? Math.min(1, Math.max(0, (len - acc) / seg)) : 0;
      return {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
        horizontal: Math.abs(pts[i].x - pts[i - 1].x) >= Math.abs(pts[i].y - pts[i - 1].y),
      };
    }
    acc += seg;
  }
  return { ...pts[0], horizontal: true };
}

export function polylineMidpoint(pts) {
  return polylinePointAt(pts, pathLength(pts) / 2);
}

const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const unit = (a, b) => { const d = dist(a, b) || 1; return { x: (b.x - a.x) / d, y: (b.y - a.y) / d }; };

// ─── 等角投影（iso） ───
// 論理 (x, y) + 標高 elevation → 画面座標。x軸は右下がり30°、y軸は左下がり30°。
export const ISO = { cos: Math.cos(Math.PI / 6), sin: Math.sin(Math.PI / 6), scale: 0.72 };

export function isoProject(x, y, elevation = 0) {
  const s = ISO.scale;
  return {
    x: (x - y) * ISO.cos * s,
    y: (x + y) * ISO.sin * s - elevation,
  };
}

export function isoElevation(model, layerId) {
  return layerById(model, layerId).elevation;
}

// 論理矩形 → iso 平面上の菱形4点（時計回り: 上/右/下/左）
export function isoRect(x, y, w, h, elevation = 0) {
  return [
    isoProject(x, y, elevation),
    isoProject(x + w, y, elevation),
    isoProject(x + w, y + h, elevation),
    isoProject(x, y + h, elevation),
  ];
}

// ─── テキスト折返し（CJK対応） ───
// 既定の尺度は CJK 文字 = 2・それ以外 = 1（maxUnits もこの単位）。第 3 引数 measure(str) を渡すと
// その尺度で測る（flat レンダラは textWidthPx を渡し、折返しと … 省略を同じ物差しにする。
// 尺度がずれると「折返しでは入ると判断した行が省略では入らない」＝幅が余っているのに … が出る）。
//
// 折り目の候補:
//   - 空白（英文の単語境界）。折った所の空白は捨てる
//   - CJK 文字の前後（和文は 1 文字ごとに折れる）。英数字の連なり（"3"・"Excel"）は割らない
// 和文中の「3 つ」のような半角空白は強制改行ではなく、ただの折り目候補の 1 つ（貪欲に詰める）。
// 1 語が 1 行より長いときだけ文字単位で割る。行頭に来てはいけない約物（、。」など）は前の行へ付ける。
const RE_CJK = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef\u3040-\u30ff]/;
const NO_LINE_START = /^[、。，．,.)）」』】〕〉》！？!?:：;；ー〜ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ々]$/;
const defaultMeasure = s => measure(s);

function wrapTokens(rawLine) {
  // 空白の連なり / CJK 1 文字 / それ以外の連なり（英単語・数字）
  return rawLine.match(/\s+|[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef\u3040-\u30ff]|[^\s\u3000-\u9fff\uf900-\ufaff\uff00-\uffef\u3040-\u30ff]+/g) || [];
}

export function wrapText(text, maxUnits, measureFn = defaultMeasure) {
  if (!text) return [];
  const lines = [];
  for (const rawLine of String(text).split('\n')) {
    const out = [];
    let line = '';
    const fits = s => measureFn(s.trimEnd()) <= maxUnits;
    const flush = () => { out.push(line.trimEnd()); line = ''; };
    for (const tok of wrapTokens(rawLine)) {
      if (/^\s+$/.test(tok)) { if (line) line += tok; continue; }   // 行頭の空白は捨てる
      if (fits(line + tok)) { line += tok; continue; }
      if (NO_LINE_START.test(tok) && line) {
        // 約物は行頭に置かない: 前の行の最後の 1 文字（CJK）を連れて次の行へ送る
        const chars = [...line.trimEnd()];
        if (chars.length > 1 && RE_CJK.test(chars[chars.length - 1])) {
          const carry = chars.pop();
          line = chars.join(''); flush(); line = carry + tok; continue;
        }
        // 送れない（前が英数字など）ときは折らずに付ける
        line += tok; continue;
      }
      if (line.trim()) flush();
      line = '';
      if (fits(tok)) { line = tok; continue; }
      // 1 語が 1 行より長い → 文字単位で割る
      for (const ch of tok) {
        if (line && !fits(line + ch)) flush();
        line += ch;
      }
    }
    out.push(line.trimEnd());
    lines.push(...out);
  }
  return lines.filter((l, i, a) => l || i < a.length - 1);
}

function measure(s) {
  let u = 0;
  for (const ch of s) u += RE_CJK.test(ch) ? 2 : 1;
  return u;
}

export function snap(v, grid) { return grid > 0 ? Math.round(v / grid) * grid : v; }
