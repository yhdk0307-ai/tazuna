// renderer.js — Renderer インターフェースとレジストリ
// 各レンダラは投影方式1つを担当し、同一の正規化モデルを受け取って描画する。
//
// interface Renderer {
//   mount(model, container, ctx) : void   // container 内に描画面を構築
//   update(model)                : void   // モデル変更を反映（全再描画で可）
//   unmount()                    : void   // 描画面を破棄
//   exportSVG?()                 : string // SVG 文字列（SVG系レンダラのみ）
//   // エディタ連携（flat のみ必須）:
//   toLogical?(clientX, clientY) : {x,y}  // 画面座標→論理座標
//   hitTest?(clientX, clientY)   : {kind:'node'|'edge'|'port'|'group', id, portId?} | null
// }

const registry = new Map();

export function registerRenderer(name, factory) { registry.set(name, factory); }
export function createRenderer(name) {
  const f = registry.get(name);
  if (!f) throw new Error(`renderer '${name}' は未登録です（登録済み: ${[...registry.keys()].join(', ')}）`);
  return f();
}
export function rendererNames() { return [...registry.keys()]; }

export const SVG_NS = 'http://www.w3.org/2000/svg';

// SVG 生成マイクロヘルパー（arc2_outline_map.html の el() パターンを踏襲）
export function el(tag, attrs = {}, text) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
}

// ─── G17 近傍フォーカス（選択したものと、その相手だけを残して他を淡くする）───
// 目的は「構成とつながりを理解する」こと。全部が同じ濃さだと、どれがどれに繋がっているのかを
// 目で追わないと分からない。選択したノード／エッジと**直接つながっている**ものだけを
// 通常の濃さで残し、それ以外へ .de-faded を付ける（消さずに淡くするのは、全体の形が
// 分からなくなると位置関係の手がかりまで失われるため）。
//
// エッジの端点は "nodeId:portId" の形を取りうるので、必ず ':' の前だけを見る（§7.2）。
export function edgeEndId(v) { return String(v ?? '').split(':')[0]; }

export function neighbourhoodOf(model, sel) {
  const nodes = new Set(), edges = new Set();
  if (!sel || !model) return { nodes, edges };
  if (sel.kind === 'node') {
    nodes.add(sel.id);
    for (const e of model.edges || []) {
      const a = edgeEndId(e.from), b = edgeEndId(e.to);
      if (a !== sel.id && b !== sel.id) continue;
      edges.add(e.id); nodes.add(a); nodes.add(b);
    }
  } else if (sel.kind === 'edge') {
    const e = (model.edges || []).find(x => x.id === sel.id);
    if (!e) return { nodes, edges };
    edges.add(e.id); nodes.add(edgeEndId(e.from)); nodes.add(edgeEndId(e.to));
  } else {
    return { nodes, edges };   // グループ選択では淡くしない（対象が「つながり」ではない）
  }
  return { nodes, edges };
}

export function applyNeighbourFocus(world, model, sel) {
  const { nodes, edges } = neighbourhoodOf(model, sel);
  if (!nodes.size && !edges.size) return false;
  for (const g of world.querySelectorAll('g[data-kind="node"]')) {
    if (!nodes.has(g.dataset.id)) g.classList.add('de-faded');
  }
  for (const g of world.querySelectorAll('g[data-kind="edge"]')) {
    if (!edges.has(g.dataset.id)) g.classList.add('de-faded');
  }
  return true;
}

// §76 線を控えめに（layout.quietEdges: true）: 線の多い図（関数構成など）では、何も選んでいない
// ときは線を全部薄くし、選んだ箱につながる線だけを濃く戻す（.de-near）。既定は従来どおり。
// §144 線の多い図（線が箱の QUIET_RATIO 倍以上・QUIET_MIN 本以上）は、指定が無くても薄くする。quietEdges: false で濃く戻す。
//   フローチャートは分岐と戻りがあっても 1.3 倍前後なので濃いまま（矢印で流れを読むため）
const QUIET_RATIO = 1.5, QUIET_MIN = 8;
export function quietEdgesOn(model) {
  const q = model?.layout?.quietEdges;
  if (q === true || q === false) return q;
  const n = (model?.nodes || []).filter(x => !x.__colMark).length, e = (model?.edges || []).length;
  return e >= QUIET_MIN && e >= n * QUIET_RATIO;
}
export function applyQuietEdges(world, model, sel) {
  const on = quietEdgesOn(model);
  world.classList.toggle('de-quiet-edges', on);
  for (const e of world.querySelectorAll('.de-near')) e.classList.remove('de-near');
  if (!sel) return;   // §99 .de-near は束ねた線の札を出す目印にも使うので、quietEdges でなくても付ける
  const { edges } = neighbourhoodOf(model, sel);
  for (const g of world.querySelectorAll('g[data-kind="edge"]')) if (edges.has(g.dataset.id)) g.classList.add('de-near');
}

// §77 コメントの件数の印（💬 N）。anchor='corner' は (x, y) を右上の角として中心を角に乗せ、'left' は (x, y) から右へ伸ばす。
export function commentBadge(x, y, count, ref, anchor = 'corner') {
  const text = `💬 ${count}`;
  const w = 14 + String(count).length * 7 + 14, h = 18;
  const x0 = anchor === 'corner' ? x - w / 2 : x, y0 = anchor === 'corner' ? y - h / 2 : y;
  const g = el('g', { class: 'de-comment-badge', 'data-comment-kind': ref.kind, 'data-comment-id': ref.id });
  g.appendChild(el('rect', { x: x0, y: y0, width: w, height: h, rx: h / 2 }));
  g.appendChild(el('text', { x: x0 + w / 2, y: y0 + 13, 'text-anchor': 'middle' }, text));
  g.appendChild(el('title', {}, `コメント ${count} 件（選ぶと右ペインに出る）`));
  return g;
}

// ─── §38 図の説明（キャプション）は、既定では出さずに ⓘ ボタンだけ置く ───────
// ユーザー指摘（2026-09-22）:「図の下に『自動生成：宣言されたスコープ〜』みたいな注釈が
// いっぱい入っています。見苦しいので、もしコメントを入れるならアイコンボタンを入れて、
// それを押すと表示されるようにしましょう。基本的には…プロパティのところに Description を
// つけて、そこに書くべき」。
//
// 説明そのものは**右ペインのプロパティ（説明）が本籍**で、ここはその場で思い出すための
// 補助でしかない。だから既定は畳んだ状態＝図の邪魔をしない。
//   - ⓘ を押すと本文が開く（もう一度押すと閉じる）
//   - ホバーでも読めるよう <title> を入れる（SVG の text は折り返さないので、長い説明は
//     開いても 1 行になる。だから「本籍は右ペイン」という分担にしている）
// flat と iso の両方から呼ぶ＝同じ挙動を 2 か所に書かないため、ここに 1 つだけ置く。
export function captionBadge(caption, cx, y) {
  const g = el('g', { class: 'de-captionbox', 'data-kind': 'caption' });
  const btn = el('g', { class: 'de-caption-btn', role: 'button', tabindex: '0',
    'aria-label': '図の説明を開く', transform: `translate(${cx}, ${y})` });
  btn.appendChild(el('circle', { r: 8, cx: 0, cy: 0 }));
  btn.appendChild(el('text', { x: 0, y: 4, 'text-anchor': 'middle' }, 'i'));
  btn.appendChild(el('title', {}, caption));
  const body = el('text', { class: 'de-caption', x: cx, y: y + 22, 'text-anchor': 'middle' }, caption);
  const toggle = (ev) => {
    ev.stopPropagation();          // 背景クリック＝選択解除に食われないように
    g.classList.toggle('de-open');
    btn.setAttribute('aria-label', g.classList.contains('de-open') ? '図の説明を閉じる' : '図の説明を開く');
  };
  btn.addEventListener('click', toggle);
  btn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') toggle(ev); });
  g.appendChild(btn); g.appendChild(body);
  return g;
}
