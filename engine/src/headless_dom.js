// headless_dom.js — ブラウザの無い場所（node）で 2D の描き手を動かすための、要素の小さな代役（§149）
//
// 描き手（renderers/flat_svg.js）が使う分だけを持つ: 要素を作る・属性・子・class・style・data-*・
// 簡単な検索（タグ / .class / #id / [属性="値"] の組み合わせとカンマ区切り）・文字列への書き出し。
// 字の幅は描き手が計算で見積もるので、測る機能は要らない。依存なし・純粋（ブラウザでも読み込める）。

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = s => esc(s).replace(/"/g, '&quot;');

class Style {
  constructor(node) { this.node = node; this.map = new Map(); }
  setProperty(k, v) { if (v === '' || v == null) this.map.delete(k); else this.map.set(k, String(v)); this.sync(); }
  getPropertyValue(k) { return this.map.get(k) || ''; }
  removeProperty(k) { this.map.delete(k); this.sync(); }
  set cssText(text) {
    this.map.clear();
    for (const part of String(text).split(';')) { const i = part.indexOf(':'); if (i > 0) this.map.set(part.slice(0, i).trim(), part.slice(i + 1).trim()); }
    this.sync();
  }
  get cssText() { return [...this.map].map(([k, v]) => `${k}:${v}`).join(';'); }
  sync() { if (this.map.size) this.node.attrs.set('style', this.cssText); else this.node.attrs.delete('style'); }
}
const kebab = k => k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
const styleProxy = st => new Proxy(st, {
  get: (t, k) => (k in t ? (typeof t[k] === 'function' ? t[k].bind(t) : t[k]) : t.getPropertyValue(kebab(String(k)))),
  set: (t, k, v) => { if (k === 'cssText') t.cssText = v; else t.setProperty(kebab(String(k)), v); return true; },
});

class ClassList {
  constructor(node) { this.node = node; }
  list() { return (this.node.attrs.get('class') || '').split(/\s+/).filter(Boolean); }
  write(xs) { if (xs.length) this.node.attrs.set('class', xs.join(' ')); else this.node.attrs.delete('class'); }
  add(...cs) { const xs = this.list(); for (const c of cs) if (!xs.includes(c)) xs.push(c); this.write(xs); }
  remove(...cs) { this.write(this.list().filter(c => !cs.includes(c))); }
  contains(c) { return this.list().includes(c); }
  toggle(c, on) { const has = this.contains(c), want = on === undefined ? !has : !!on; if (want) this.add(c); else this.remove(c); return want; }
}

// 'a.b[c="d"], e' → [[{tag, id, classes, attrs}]]（子孫結合子は使わない）
function parseSelector(sel) {
  return String(sel).split(',').map(part => {
    const s = part.trim(), out = { tag: null, id: null, classes: [], attrs: [] };
    const re = /([.#]?)((?:\\.|[\w-])+)|\[([\w-]+)(?:=(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|([^\]]*)))?\]/g;
    let m;
    while ((m = re.exec(s))) {
      const un = v => v.replace(/\\(.)/g, '$1');
      if (m[3]) out.attrs.push([m[3], m[4] !== undefined ? un(m[4]) : m[5] !== undefined ? un(m[5]) : m[6]]);
      else if (m[1] === '.') out.classes.push(un(m[2]));
      else if (m[1] === '#') out.id = un(m[2]);
      else out.tag = m[2];
    }
    return out;
  });
}
const matches = (n, alts) => alts.some(s =>
  (!s.tag || s.tag === n.tagName) && (!s.id || n.attrs.get('id') === s.id)
  && s.classes.every(c => n.classList.contains(c))
  && s.attrs.every(([k, v]) => (v === undefined ? n.attrs.has(k) : n.attrs.get(k) === v)));

export class HElement {
  constructor(tag, doc) {
    this.tagName = tag; this.ownerDocument = doc; this.attrs = new Map(); this.childNodes = []; this.parentNode = null; this.text = null;
    this.style = styleProxy(new Style(this));
    this.classList = new ClassList(this);
    this.dataset = new Proxy({}, {
      get: (_, k) => this.attrs.get('data-' + kebab(String(k))),
      set: (_, k, v) => { this.attrs.set('data-' + kebab(String(k)), String(v)); return true; },
    });
    this.rect = { left: 0, top: 0, x: 0, y: 0, width: 1200, height: 800 };
  }
  setAttribute(k, v) { if (k === 'style') this.style.cssText = v; else this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { if (k === 'style') this.style.cssText = ''; else this.attrs.delete(k); }
  get children() { return this.childNodes; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get textContent() { return this.text != null ? this.text : this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) { for (const c of this.childNodes) c.parentNode = null; this.childNodes = []; this.text = v === '' || v == null ? null : String(v); }
  appendChild(c) { c.remove?.(); c.parentNode = this; this.childNodes.push(c); return c; }
  append(...cs) { for (const c of cs) this.appendChild(c); }
  insertBefore(c, ref) {
    c.remove?.(); c.parentNode = this;
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c);
    return c;
  }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...cs) { this.textContent = ''; this.append(...cs); }
  cloneNode(deep) {
    const n = new HElement(this.tagName, this.ownerDocument);
    for (const [k, v] of this.attrs) n.setAttribute(k, v);
    n.text = this.text;
    if (deep) for (const c of this.childNodes) n.appendChild(c.cloneNode(true));
    return n;
  }
  *walk() { for (const c of this.childNodes) { yield c; yield* c.walk(); } }
  querySelectorAll(sel) { const alts = parseSelector(sel); return [...this.walk()].filter(n => matches(n, alts)); }
  querySelector(sel) { const alts = parseSelector(sel); for (const n of this.walk()) if (matches(n, alts)) return n; return null; }
  closest(sel) { const alts = parseSelector(sel); for (let n = this; n; n = n.parentNode) if (matches(n, alts)) return n; return null; }
  getBoundingClientRect() { return { ...this.rect, right: this.rect.left + this.rect.width, bottom: this.rect.top + this.rect.height }; }
  get clientWidth() { return this.rect.width; }
  get clientHeight() { return this.rect.height; }
  addEventListener() {}
  removeEventListener() {}
  get outerHTML() {
    const a = [...this.attrs].map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
    // <style> の中身は HTML に埋めたときそのまま読まれるので、書き換えない（渡す側が < と & を入れない）
    const inner = this.text != null ? (this.tagName === 'style' ? this.text : esc(this.text)) : this.childNodes.map(c => c.outerHTML).join('');
    return inner === '' && this.tagName !== 'style' ? `<${this.tagName}${a}/>` : `<${this.tagName}${a}>${inner}</${this.tagName}>`;
  }
}

export function createHeadlessDocument({ width = 1200, height = 800 } = {}) {
  const doc = {
    createElementNS(_ns, tag) { const e = new HElement(tag, doc); e.rect.width = width; e.rect.height = height; return e; },
    createElement(tag) { return doc.createElementNS(null, tag); },
    styleSheets: [],
    baseURI: '',
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);
  return doc;
}
