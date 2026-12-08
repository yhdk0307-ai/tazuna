// 式の組版（説明ページ用）。tazuna-docs の math_linear.py（資料の式）と同じ書き方を HTML にする。依存なし。
//   書ける形: a_b  a^b  a_b^c（相手は 1 つの塊。複数文字は {…} か (…)）・a/b（分数）・\frac{a}{b}・\sqrt{x}・\tau \Delta \sum \cdot …・{…}
//   説明ページでは文の中の $…$ を式として組む（例「$D/L$ が大きいほど」「$L_{bulb}$」）
export const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ',
  sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  sum: 'Σ', prod: 'Π', int: '∫', partial: '∂', infty: '∞', cdot: '·', times: '×', pm: '±',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', propto: '∝', to: '→',
  rightarrow: '→', nabla: '∇', degree: '°',
};
const TOK = /\\[A-Za-z]+|[A-Za-z]+|\d+(?:\.\d+)?|\s+|[\s\S]/g;
const isSp = (t) => /^\s+$/.test(t);
const unparen = (n) => (n[0] === 'paren' ? ['group', n[1]] : n);

class P {
  constructor(s) { this.t = String(s || '').match(TOK) || []; this.i = 0; }
  peek() { while (this.i < this.t.length && isSp(this.t[this.i])) this.i++; return this.i < this.t.length ? this.t[this.i] : null; }
  take() { const t = this.peek(); this.i++; return t; }
  seq(end = null) {
    const out = []; const sp = ['sp'];
    for (;;) {
      if (this.i < this.t.length && isSp(this.t[this.i])) { this.i++; if (out.length && out[out.length - 1][0] !== 'sp') out.push(sp); continue; }
      const t = this.peek();
      if (t === null || t === end) break;
      if ((t === ')' || t === '}') && end === null) { this.take(); out.push(['atom', t]); continue; }
      if (t === '/' && out.length) {
        this.take(); while (out.length && out[out.length - 1][0] === 'sp') out.pop();
        const num = out.length ? out.pop() : ['atom', ''];
        while (this.i < this.t.length && isSp(this.t[this.i])) this.i++;
        out.push(['frac', unparen(num), unparen(this.item())]); continue;
      }
      out.push(this.item());
    }
    while (out.length && out[out.length - 1][0] === 'sp') out.pop();
    return out;
  }
  base() {
    const t = this.take();
    if (t === null) return ['atom', ''];
    if (t === '(') { const inner = this.seq(')'); if (this.peek() === ')') this.take(); return ['paren', inner]; }
    if (t === '{') { const inner = this.seq('}'); if (this.peek() === '}') this.take(); return ['group', inner]; }
    if (t.startsWith('\\') && t.length > 1) {
      const name = t.slice(1);
      if (name === 'frac') { const a = this.base(); const b = this.base(); return ['frac', unparen(a), unparen(b)]; }
      if (name === 'sqrt') return ['sqrt', this.base()];
      if (name === 'left' || name === 'right') return ['atom', ''];
      return ['atom', GREEK[name] || name];
    }
    return ['atom', t];
  }
  scriptArg() { const t = this.peek(); if (t === '-' || t === '+' || t === '−') { this.take(); return ['group', [['atom', t], this.base()]]; } return this.base(); }
  item() {
    const b = this.base(); let sub = null; let sup = null;
    while (this.i < this.t.length && (this.t[this.i] === '_' || this.t[this.i] === '^')) { const op = this.take(); const a = this.scriptArg(); if (op === '_') sub = a; else sup = a; }
    if (sub && sup) return ['subsup', b, sub, sup];
    if (sub) return ['sub', b, sub];
    if (sup) return ['sup', b, sup];
    return b;
  }
}
export const parse = (s) => new P(s).seq();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function h(n) {
  switch (n[0]) {
    case 'sp': return ' ';
    case 'atom': return /^(?:[A-Za-z]|[α-ωϕϑ])$/.test(n[1]) ? `<i>${esc(n[1])}</i>` : esc(n[1]);
    case 'group': return n[1].map(h).join('');
    case 'paren': return `(${n[1].map(h).join('')})`;
    case 'sub': return `${h(n[1])}<sub>${h(n[2])}</sub>`;
    case 'sup': return `${h(n[1])}<sup>${h(n[2])}</sup>`;
    case 'subsup': return `${h(n[1])}<span class="mth-ss"><sup>${h(n[3])}</sup><sub>${h(n[2])}</sub></span>`;
    case 'frac': return `<span class="mth-f"><span>${h(n[1])}</span><span>${h(n[2])}</span></span>`;
    case 'sqrt': return `√<span class="mth-r">${h(n[1])}</span>`;
    default: return '';
  }
}
export const mathHtml = (s) => `<span class="mth">${parse(s).map(h).join('')}</span>`;
// 文の中の $…$（前後が空白でない）を式として組む。esc 済みの文を受け取る（$ は esc されない）
export const MATH_SPAN_RE = /\$(?=\S)([^$\n]*?\S)\$/g;
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
export const inlineMath = (escaped) => escaped.replace(MATH_SPAN_RE, (_, m) => mathHtml(unesc(m)));
export const MATH_CSS = ".mth{font-family:'Cambria Math','STIX Two Math','Times New Roman',serif;white-space:nowrap}"
  + '.mth i{font-style:italic}.mth sub,.mth sup{font-size:.7em}'
  + '.mth-f{display:inline-flex;flex-direction:column;vertical-align:middle;text-align:center;font-size:.85em;line-height:1.15}'
  + '.mth-f>span:first-child{border-bottom:1px solid currentColor;padding:0 .15em}'
  + '.mth-ss{display:inline-flex;flex-direction:column;vertical-align:middle;font-size:.7em;line-height:1}'
  + '.mth-ss sub,.mth-ss sup{font-size:1em}.mth-r{border-top:1px solid currentColor}';
