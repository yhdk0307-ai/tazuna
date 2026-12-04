// sequence.js — §152 シーケンス図: 登場者を横に並べ、やりとりを上から下へ順に置く配置（layout.algorithm: "sequence"）
//
// 純粋な計算だけ（DOM なし）。入力は登場者（nodes・配列の順に左から）、やりとり（edges・配列の順に上から）、
// 場面（groups。含むやりとりの id を edges に持つ）。出力は箱・縦の線・矢印・場面の枠と見出しの位置。
// 描くのは renderers/flat_svg.js。置いてある x・y・w・h は読まない。
//
// 形の決まり（計画シート sequence_type_20261118 の回答）:
//   場面は横いっぱいの帯 1 本（§161 で枠から変更）。見出しは帯の中に置き、横に送っても見えるよう決まった幅ごとに繰り返す。
//   やりとりの字は札に入れず矢印の上。登場者の箱は上だけ。

const seqRound = v => Math.round(v * 10) / 10;
export const SEQUENCE_REPEAT = 390;   // 見出しを繰り返す幅の既定（携帯の幅）

/**
 * @param {Array<{id:string,label?:string,sublabel?:string,accent?:boolean}>} actors  名前・2 行目は表示する言語に直した文字列
 * @param {Array<{id:string,from:string,to:string,label?:string,dash?:boolean,accent?:boolean,state?:boolean,sub?:string}>} messages  state: §160 状態の札（from＝その登場者）
 * @param {Array<{id:string,label?:string,edges?:string[]}>} scenes
 * @param {{font?:number, width?:number, measure:(s:string,px:number)=>number}} opt  width: 見出しを繰り返す幅（0 で繰り返さない）
 */
export function sequenceLayout(actors, messages, scenes, opt) {
  const F = opt.font || 15, S = F / 20, SUB = seqRound(F * 0.77), MF = seqRound(F * 0.85), tw = opt.measure;
  // §161 やりとりの字はダッシュボードと同じく線の上の札（字間 .12em）。札の幅は字間ごと測る
  const lw = t => tw(t || '', MF) + [...(t || '')].length * MF * 0.12, PILL = seqRound(MF + 10 * S);
  const col = new Map(actors.map((a, i) => [a.id, i]));
  const end = r => String(r).split(':')[0];
  const msgs = messages.map(m => ({ ...m, a: col.get(end(m.from)), b: col.get(end(m.to)) })).filter(m => m.a != null && m.b != null);
  // 列の幅: いちばん広い箱と、やりとりの字（またぐ列の数で割る）が入る幅に全部の列をそろえる
  const hasSub = actors.some(a => a.sublabel);
  const BW = Math.max(6 * F, ...actors.map(a => Math.max(tw(a.label || '', F), tw(a.sublabel || '', SUB)) + 28 * S));
  const BH = hasSub ? F + SUB + 26 * S : F + 24 * S;
  let COL = BW + 24 * S;
  // §160 状態の札は自分の列の中に入る幅（隣の列へはみ出さない）
  const SW = m => Math.max(tw(m.label || '', MF), tw(m.sub || '', SUB)) + 28 * S;
  for (const m of msgs) {
    if (m.state) { COL = Math.max(COL, SW(m) + 16 * S); continue; }
    const span = Math.abs(m.a - m.b);
    if (span > 0) COL = Math.max(COL, (lw(m.label) + 44 * S) / span);
  }
  COL = seqRound(COL);
  const PADX = 16 * S, W = seqRound(PADX * 2 + Math.max(actors.length, 1) * COL), cx = i => seqRound(PADX + COL / 2 + i * COL);
  const top = 0, lifeTop = top + BH;
  const boxes = actors.map((a, i) => ({
    id: a.id, accent: !!a.accent, label: a.label || '', sub: a.sublabel || '', cx: cx(i),
    rect: { x: seqRound(cx(i) - BW / 2), y: top, w: seqRound(BW), h: seqRound(BH) },
    labelY: seqRound(top + (hasSub ? F + 8 * S : BH / 2 + F * 0.36)), subY: seqRound(top + F + 8 * S + SUB + 5 * S),
  }));
  // かたまり: やりとりを配列の順にたどり、初めて出た場面の順に並べる。場面に入らないやりとりは枠なしのかたまり
  const sceneOf = new Map();
  for (const s of scenes) for (const id of s.edges || []) if (!sceneOf.has(id)) sceneOf.set(id, s.id);
  const blocks = [], byKey = new Map();
  for (const m of msgs) {
    const key = sceneOf.get(m.id) ?? null;
    let b = key == null ? (blocks.at(-1)?.scene == null ? blocks.at(-1) : null) : byKey.get(key);
    if (!b) { b = { scene: key, msgs: [] }; blocks.push(b); if (key != null) byKey.set(key, b); }
    b.msgs.push(m);
  }
  // §161 場面の見出しは帯の真ん中に 1 つ（ダッシュボードの形）。layout.width を書いた図だけ、その幅ごとに左から繰り返す
  const HB = MF + 18 * S, ROW = MF + 30 * S, LOOP = 26 * S, repeat = opt.width > 0 ? opt.width : 0;
  let y = lifeTop + 14 * S;
  const frames = [], arrows = [];
  for (const b of blocks) {
    const sc = b.scene == null ? null : scenes.find(s => s.id === b.scene), y0 = y;
    // §161 場面は横いっぱいの帯 1 本（登場者の箱と同じ角丸の枠・名前の字）。やりとりは帯の下に並べ、囲まない
    const BAND = seqRound(F + 24 * S);
    if (sc) y += BAND + 12 * S;
    for (const m of b.msgs) {
      if (m.state) {   // §160 状態の札（UML の state invariant）: その高さで縦の線の上に角丸の札
        const x = cx(m.a), w = seqRound(SW(m)), h = seqRound(m.sub ? MF + SUB + 18 * S : MF + 14 * S), ty = seqRound(y + 8 * S);
        arrows.push({ id: m.id, state: true, accent: !!m.accent, label: m.label || '', sub: m.sub || '', x1: x, x2: x, y: seqRound(ty + h / 2),
          labelY: seqRound(m.sub ? ty + 7 * S + MF * 0.86 : ty + h / 2 + MF * 0.36), subY: seqRound(ty + 7 * S + MF + 4 * S + SUB * 0.86),
          rect: { x: seqRound(x - w / 2), y: ty, w, h } });
        y += h + 16 * S;
        continue;
      }
      const self = m.a === m.b, my = seqRound(y + MF + 12 * S), x1 = cx(m.a), x2 = cx(m.b), dir = Math.sign(x2 - x1) || 1;
      const pw = seqRound(lw(m.label) + 20 * S);
      arrows.push(self
        ? { id: m.id, self: true, dash: !!m.dash, accent: !!m.accent, label: m.label || '', x1, x2: x1, y: my, dir: -1,
            d: `M${x1},${my} h${seqRound(LOOP)} v${seqRound(14 * S)} H${seqRound(x1 + 9 * S)}`, headX: x1, headY: seqRound(my + 14 * S),
            labelX: seqRound(x1 + LOOP + 8 * S + pw / 2), labelY: seqRound(my + 7 * S + MF * 0.36), anchor: 'middle',
            pill: m.label ? { x: seqRound(x1 + LOOP + 8 * S), y: seqRound(my + 7 * S - PILL / 2), w: pw, h: PILL } : null,
            rect: { x: x1 - 6 * S, y: seqRound(my - MF - 8 * S), w: seqRound(LOOP + 20 * S + pw), h: seqRound(ROW + 14 * S) } }
        : { id: m.id, self: false, dash: !!m.dash, accent: !!m.accent, label: m.label || '', x1, x2, y: my, dir,
            d: `M${x1},${my} H${seqRound(x2 - dir * 9 * S)}`, headX: x2, headY: my,
            labelX: seqRound((x1 + x2) / 2), labelY: seqRound(my + MF * 0.36), anchor: 'middle',
            pill: m.label ? { x: seqRound((x1 + x2) / 2 - pw / 2), y: seqRound(my - PILL / 2), w: pw, h: PILL } : null,
            rect: { x: Math.min(x1, x2), y: seqRound(my - MF - 10 * S), w: Math.abs(x2 - x1), h: seqRound(MF + 20 * S) } });
      y += ROW + (self ? 14 * S : 0);
    }
    y += 10 * S;
    if (sc) {
      const title = sc.label || '', tW = tw(title, F), x0 = repeat > 0 ? 4 * S + 16 * S : (W - tW) / 2, xs = [];
      // 見出しは帯の真ん中に 1 つ。layout.width があればその幅ごとに繰り返す。帯の右からはみ出す分は置かない
      xs.push(seqRound(x0));
      // 長い見出しは字の幅＋余白ごとに（くっついて 1 行に見えないように）
      const step = Math.max(repeat, tW + 48 * S);
      if (repeat > 0) for (let x = x0 + step; x + tW <= W - 20 * S; x += step) xs.push(seqRound(x));
      frames.push({ id: sc.id, label: title, band: true, rect: { x: seqRound(4 * S), y: seqRound(y0), w: seqRound(W - 8 * S), h: BAND }, titleXs: xs, titleY: seqRound(y0 + BAND / 2 + F * 0.36) });
      y += 14 * S;
    } else y += 4 * S;
  }
  const bottom = seqRound(Math.max(y - (blocks.length ? 6 * S : 0), lifeTop + 40 * S));
  const lifelines = boxes.map(b => ({ id: b.id, x: b.cx, y1: seqRound(lifeTop), y2: bottom }));
  return { boxes, lifelines, frames, arrows, font: F, subFont: SUB, msgFont: MF, scale: S, column: COL, repeat, bounds: { x: 0, y: 0, w: W, h: bottom } };
}
