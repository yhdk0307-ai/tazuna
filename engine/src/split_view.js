// split_view.js — 2 列の分割表示（GRAPH_CONTRACT.md §126）
//
// 左の列 = 構成図（上）・計算フロー（下）、右の列 = 解説（上）・コード（下）。
// 各枠は同じ図ツールを ?pane= で 1 枠だけ表示した iframe（§125）。枠どうしの連動は §124 の focus。
// 左右の境界と、各列の上下の境界はそれぞれドラッグで動かせ、位置は端末（localStorage）に残す。

export const SPLIT_KEY = 'de-split';
export const SPLIT_PANES = [['diagram', 'flow'], ['text', 'code']];   // [左の列, 右の列] × [上, 下]
// §127 携帯のタブ（1 枠ずつ）。順番は読む順
export const SPLIT_TABS = [['diagram', '構成図'], ['flow', 'フロー'], ['text', '解説'], ['code', 'コード']];

const clamp = (v, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(0.85, Math.max(0.15, n)) : d; };

// 保存形を正す: on（分割しているか）・x（左の列の幅の割合）・yl / yr（左右の列の上の枠の高さの割合）・tab（携帯で出す枠）
export function normSplit(v) {
  const o = v && typeof v === 'object' ? v : {};
  return { on: !!o.on, x: clamp(o.x, 0.5), yl: clamp(o.yl, 0.55), yr: clamp(o.yr, 0.38), tab: SPLIT_TABS.some(([k]) => k === o.tab) ? o.tab : 'diagram' };
}
export function readSplit() {
  try { return normSplit(JSON.parse(localStorage.getItem(SPLIT_KEY) || 'null')); } catch { return normSplit(null); }
}
export function saveSplit(st) {
  try { localStorage.setItem(SPLIT_KEY, JSON.stringify(normSplit(st))); } catch { /* 保存できなくても動く */ }
}

// 計算フローの枠に出す図: project.panes.flow → id か名前に flow / フロー を含む図（仮想ビューは除く）→ 無ければ null
export function flowViewOf(proj) {
  const ds = proj?.diagrams || [];
  const want = proj?.project?.panes?.flow;
  if (want && ds.some(d => d.meta?.id === want)) return want;
  const real = ds.filter(d => d.meta?.id && !String(d.meta.id).includes('~'));
  const hit = real.find(d => /(^|[^a-z])flow([^a-z]|$)/i.test(d.meta.id) && !/chart/i.test(d.meta.id))
    || real.find(d => /flow/i.test(d.meta.id)) || real.find(d => /フロー|flow/i.test(d.meta.title || ''));
  return hit ? hit.meta.id : null;
}

// 分割の器を作る。urls = { diagram, flow, text, code }。state は normSplit の形。onChange(state) で保存する。
// mobile: 携帯（§127）。4 枠とも読み込んだまま 1 枠だけ見せ、上のタブで切り替える（選択は枠どうしの連動で保たれる）
export function mountSplit(host, { urls, state, onChange, mobile = false }) {
  const st = normSplit(state);
  const root = document.createElement('div'); root.className = 'de-split' + (mobile ? ' de-split-mobile' : ''); root.dataset.role = 'split';
  const tabs = document.createElement('div'); tabs.className = 'de-split-tabs'; tabs.dataset.role = 'split-tabs';
  const showTab = (k) => {
    st.tab = k; root.dataset.tab = k;
    for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.tab === k));
  };
  for (const [k, label] of SPLIT_TABS) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'de-split-tab'; b.dataset.tab = k; b.textContent = label;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => { showTab(k); onChange?.(normSplit(st)); });
    tabs.appendChild(b);
  }
  root.appendChild(tabs);
  showTab(st.tab);
  const frames = {};
  const cols = SPLIT_PANES.map((pair, ci) => {
    const col = document.createElement('div'); col.className = 'de-split-col'; col.dataset.col = ci ? 'right' : 'left';
    const [a, b] = pair.map(kind => {
      const f = document.createElement('iframe'); f.className = 'de-split-pane'; f.dataset.pane = kind;
      f.title = kind; f.src = urls[kind]; frames[kind] = f; return f;
    });
    const h = document.createElement('div'); h.className = 'de-split-h'; h.dataset.role = `split-h-${ci ? 'right' : 'left'}`;
    h.title = 'ドラッグで上下の大きさを変える';
    col.append(a, h, b);
    return { col, top: a, h, key: ci ? 'yr' : 'yl' };
  });
  const v = document.createElement('div'); v.className = 'de-split-v'; v.dataset.role = 'split-v'; v.title = 'ドラッグで左右の幅を変える';
  root.append(cols[0].col, v, cols[1].col);
  const apply = () => {
    cols[0].col.style.flex = `0 0 calc(${(st.x * 100).toFixed(2)}% - 3px)`;
    for (const c of cols) c.top.style.flex = `0 0 calc(${(st[c.key] * 100).toFixed(2)}% - 3px)`;
  };
  apply();
  // 境界のドラッグ。iframe の上でもポインタを取りこぼさないよう、ドラッグ中は iframe を押せなくする
  const drag = (el, compute) => el.addEventListener('pointerdown', e => {
    e.preventDefault(); root.classList.add('de-split-drag');
    const move = ev => { compute(ev); apply(); };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      root.classList.remove('de-split-drag'); onChange?.(normSplit(st));
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  });
  drag(v, ev => { const r = root.getBoundingClientRect(); st.x = clamp((ev.clientX - r.left) / (r.width || 1), st.x); });
  for (const c of cols) drag(c.h, ev => { const r = c.col.getBoundingClientRect(); st[c.key] = clamp((ev.clientY - r.top) / (r.height || 1), st[c.key]); });
  host.appendChild(root);
  return { el: root, frames, state: st, destroy() { root.remove(); } };
}
