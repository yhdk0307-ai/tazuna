// process_line.js — §151 工程線: 箱の代わりにドットと線で工程を並べる配置（layout.algorithm: "process"）
//
// 純粋な計算だけ（DOM なし）。入力は箱（id・名前・2 行目・状態）と線（どの箱の後か）。出力はドットの位置・
// 字の行・線の道（SVG の path）・全体の大きさ。描くのは renderers/flat_svg.js。
//
// 形の決まり（ユーザーの言葉 2026-11-18）:
//   直列に並べる。分岐（同じ順番の箱が 2 つ以上）は並列の線に分かれて、また 1 本に戻る。
//   ドットは最初と最後を除き、いつも線の途中にある。右端まで行ったら折り返し、次の行は右から左へ進む。

export const PROCESS_STATES = ['done', 'now', 'wait', 'todo', 'fork', 'plain'];
const PROCESS_ALIAS = { you: 'wait', hold: 'wait', doing: 'now', active: 'now', open: 'todo', branch: 'fork' };

// 状態: props.state が第一。無ければ今の style（薄い＝完了・アクセント＝進行中・太い枠＝判断待ち・破線＝分岐）から読む。
// どちらも無い箱は plain（状態なし＝黒丸）。未着手（白抜き）は state: "todo" と書いたときだけ
export function processState(node) {
  const s = String(node?.props?.state ?? '').toLowerCase();
  if (PROCESS_STATES.includes(s)) return s;
  if (PROCESS_ALIAS[s]) return PROCESS_ALIAS[s];
  const st = node?.style || {};
  if (st.dash) return 'fork';
  if (st.accent) return 'now';
  if (Number(st.strokeWidth) >= 3) return 'wait';
  if (Number(st.opacity) < 1) return 'done';
  return 'plain';
}

// 順番（左から何列目か）: 前の箱がすべて終わる位置。輪になった線は無視する（先に見つけた順で切る）
export function processStages(nodes, edges) {
  const ids = nodes.map(n => n.id), has = new Set(ids);
  const pre = new Map(ids.map(id => [id, []]));
  for (const e of edges) {
    const a = String(e.from).split(':')[0], b = String(e.to).split(':')[0];
    if (a !== b && has.has(a) && has.has(b)) pre.get(b).push(a);
  }
  const rank = new Map(), onPath = new Set();
  const visit = id => {
    if (rank.has(id)) return rank.get(id);
    if (onPath.has(id)) return -1;   // 輪: この線は数えない
    onPath.add(id);
    let r = 0;
    for (const p of pre.get(id)) r = Math.max(r, visit(p) + 1);
    onPath.delete(id);
    rank.set(id, r);
    return r;
  };
  ids.forEach(visit);
  const stages = [];
  for (const id of ids) (stages[rank.get(id)] ||= []).push(id);
  return stages.filter(Boolean);
}

const procRound = v => Math.round(v * 10) / 10;

/**
 * @param {Array<{id:string,label?:string,sublabel?:string,state?:string}>} nodes  名前・2 行目は表示する言語に直した文字列
 * @param {Array<{from:string,to:string}>} edges
 * @param {{columns?:number|'all', width?:number, font?:number, measure:(s:string,px:number)=>number, wrap:(s:string,maxPx:number,px:number)=>string[]}} opt
 */
export function processLayout(nodes, edges, opt) {
  const F = opt.font || 15, S = F / 20, SUB = Math.round(F * 0.77 * 10) / 10;
  const R = procRound(8 * S), CURVE = procRound(18 * S), TURN = procRound(20 * S), CORNER = procRound(12 * S), GAP = procRound(1.5 * S);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const stages = processStages(nodes, edges);
  // columns: 'all' ＝ 折り返さず 1 行（横へ送って見る）
  const cols = Math.max(1, Math.min(opt.columns === 'all' ? Infinity : Number.isInteger(opt.columns) && opt.columns > 0 ? opt.columns : 4, stages.length || 1));
  // 列の幅: いちばん長い名前が 1 行で入る幅（上限 12 字ぶん・下限 7 字ぶん）。入らない名前は 2 行に折る
  const widest = Math.max(0, ...nodes.map(n => Math.max(opt.measure(n.label || '', F), opt.measure(n.sublabel || '', SUB))));
  // width（全体の幅）を決めたときは、その幅を列の数で割る（携帯の幅に合わせるとき）
  const colW = Number.isFinite(opt.width) && opt.width > 0
    ? procRound(Math.max((opt.width - TURN * 2) / cols, F * 5))
    : procRound(Math.min(Math.max(widest + CURVE * 2 + 10 * S, F * 7), F * 12));
  const LW = colW - CURVE * 2 - 8 * S;
  const clip = (s, px) => { let t = s; if (opt.measure(t, px) <= LW) return t; const cs = [...t]; while (cs.length > 1 && opt.measure(cs.join('') + '…', px) > LW) cs.pop(); return cs.join('') + '…'; };
  const text = new Map(nodes.map(n => {
    let lines = n.label ? opt.wrap(n.label, LW, F) : [];
    if (lines.length === 2) {   // 2 行になる名前は、ほぼ半分ずつに分ける（1 字だけの行を作らない）
      const even = opt.wrap(n.label, Math.min(LW, opt.measure(n.label, F) / 2 + F * 1.2), F);
      if (even.length === 2) lines = even;
    }
    if (lines.length > 2) lines = [lines[0], clip(lines.slice(1).join(''), F)];
    const sub = n.sublabel ? clip(n.sublabel, SUB) : '';
    return [n.id, { lines, sub, cut: lines.join('').endsWith('…') && !(n.label || '').endsWith('…') || sub !== (n.sublabel || '') }];
  }));
  const nl = Math.max(1, ...[...text.values()].map(t => t.lines.length));
  const anySub = [...text.values()].some(t => t.sub);
  const TEXT_H = procRound(8 * S + nl * F * 1.3 + (anySub ? SUB + 6 * S : 0));
  const H = procRound(R * 2 + TEXT_H + 12 * S);   // 並列の線どうしの間隔
  const ROW_GAP = procRound(14 * S);
  const width = procRound(TURN * 2 + cols * colW);
  const rows = [];
  for (let i = 0; i < stages.length; i += cols) rows.push(stages.slice(i, i + cols));
  const started = st => st.some(id => (byId.get(id).state || 'plain') !== 'todo');

  const cells = [], paths = [];
  const line = (d, on) => paths.push({ d, started: !!on });
  let y = R + 6 * S, prev = null;
  rows.forEach((row, ri) => {
    const dir = ri % 2 ? -1 : 1, maxK = Math.max(...row.map(s => s.length));
    const ty = procRound(y + (maxK - 1) * H / 2);
    const xIn = ci => procRound(dir > 0 ? TURN + ci * colW : width - TURN - ci * colW);
    if (prev) {   // 折り返し: 端で回って、逆向きに進む
      const pd = -dir, xe = procRound(pd > 0 ? width - TURN + CORNER : TURN - CORNER);
      line(`M${prev.x},${prev.y} H${procRound(xe - pd * CORNER)} Q${xe},${prev.y} ${xe},${procRound(prev.y + CORNER)} V${procRound(ty - CORNER)} Q${xe},${ty} ${procRound(xe - pd * CORNER)},${ty} H${xIn(0)}`, started(row[0]));
    }
    row.forEach((st, ci) => {
      const k = st.length, xin = xIn(ci), xout = procRound(xin + dir * colW), xm = procRound((xin + xout) / 2);
      const first = ri === 0 && ci === 0, last = ri === rows.length - 1 && ci === row.length - 1;
      const next = row[ci + 1] || (rows[ri + 1] && rows[ri + 1][0]);
      const on = started(st), onNext = next ? started(next) : on;
      st.forEach((id, i) => {
        const yy = procRound(ty + (i - (k - 1) / 2) * H), bent = Math.abs(yy - ty) > 0.01;
        const a = procRound(xm - dir * (R + GAP)), b = procRound(xm + dir * (R + GAP));   // ドットの手前と先で線を切る（白抜きの丸に線を通さない）
        if (!first) line(bent ? `M${xin},${ty} C${procRound(xin + dir * CURVE * 0.7)},${ty} ${procRound(xin + dir * CURVE * 0.3)},${yy} ${procRound(xin + dir * CURVE)},${yy} H${a}` : `M${xin},${ty} H${a}`, on);
        if (!last) line(bent ? `M${b},${yy} H${procRound(xout - dir * CURVE)} C${procRound(xout - dir * CURVE * 0.3)},${yy} ${procRound(xout - dir * CURVE * 0.7)},${ty} ${xout},${ty}` : `M${b},${yy} H${xout}`, onNext);
        const t = text.get(id), n = byId.get(id);
        const left = Math.min(xin, xout);
        cells.push({
          id, state: n.state || 'plain', x: xm, y: yy, r: R, lines: t.lines, sub: t.sub, cut: !!t.cut,
          labelY: procRound(yy + R + 8 * S + F), lineH: procRound(F * 1.3), subY: procRound(yy + R + 8 * S + t.lines.length * F * 1.3 + SUB + 2 * S),
          rect: { x: procRound(left + 4 * S), y: procRound(yy - R - 4 * S), w: procRound(colW - 8 * S), h: procRound(R * 2 + TEXT_H + 6 * S) },
        });
      });
      prev = { x: xout, y: ty };
    });
    y = procRound(y + maxK * H + ROW_GAP);
  });
  const height = procRound(y - ROW_GAP - 12 * S + 4 * S);
  return { cells, paths, stages, columns: cols, font: F, subFont: SUB, stroke: procRound(Math.max(1.5, 2.5 * S)), bounds: { x: 0, y: 0, w: width, h: Math.max(height, R * 2 + TEXT_H) } };
}
