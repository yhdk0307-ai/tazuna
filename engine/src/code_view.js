// code_view.js — 右ペイン・「開く」のコード表示（GitHub / VS Code 風）。依存ゼロの軽い色分け。
//
// 方針（GRAPH_CONTRACT §71）:
//  - 中身は textContent だけで組み立てる（§12.4。innerHTML は使わない）
//  - 色分けは 1 行ずつの簡単な字句分け。複数行にまたがるのはブロックコメントと三連引用符だけ追う
//  - 言語はパスの拡張子で決める。知らない拡張子は色分けせず、行番号と該当行の帯だけ付ける
//  - 抜粋（numbered）は各行の頭の番号を行番号の列へ移す。全文は 1 から数える

const CODE_KW = {
  py: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case',
  js: 'async await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield',
  c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool class namespace template typename public private protected virtual override new delete this using',
  vb: 'and as boolean byref byval call case const dim do double each else elseif end exit explicit false for function get if in integer is let long loop me new next not nothing object on option or private property public redim resume return select set single static step string sub then to true type until variant wend while with',
  sh: 'if then else elif fi for while do done case esac in function return local export',
};
const CODE_CONST = { py: 'True False None self cls', js: 'true false null undefined NaN Infinity', c: 'true false NULL nullptr', vb: '', sh: '' };
const CODE_EXT = {
  py: 'py', pyw: 'py', pyi: 'py',
  js: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', jsx: 'js',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', java: 'c', cs: 'c', go: 'c', rs: 'c', swift: 'c', kt: 'c',
  bas: 'vb', cls: 'vb', frm: 'vb', vb: 'vb', vba: 'vb', vbs: 'vb',
  sh: 'sh', bash: 'sh', zsh: 'sh', yml: 'sh', yaml: 'sh', toml: 'sh', ini: 'sh', cfg: 'sh', r: 'sh',
  json: 'json',
};
const codeSets = {};
const codeKwSet = lang => codeSets[lang] || (codeSets[lang] = { kw: new Set((CODE_KW[lang] || '').split(' ')), k: new Set((CODE_CONST[lang] || '').split(' ').filter(Boolean)) });

export function langOf(path) {
  const m = /\.([A-Za-z0-9]+)(?:[?#].*)?$/.exec(String(path || ''));
  return m ? CODE_EXT[m[1].toLowerCase()] || null : null;
}

// 1 行を [種類, 文字列] の列に分ける。state は行をまたぐ状態（'block' = /* */ の中・'"""' / "'''" = 三連引用符の中）
export function tokenizeLine(line, lang, state = null) {
  const out = [];
  const push = (t, s) => { if (s) out.push([t, s]); };
  let i = 0;
  const n = line.length;
  const closeAt = (end) => { const j = line.indexOf(end, i); return j < 0 ? -1 : j + end.length; };
  if (state) {
    const end = state === 'block' ? '*/' : state;
    const j = closeAt(end);
    if (j < 0) { push(state === 'block' ? 'com' : 'str', line); return { tokens: out, state }; }
    push(state === 'block' ? 'com' : 'str', line.slice(0, j)); i = j; state = null;
  }
  if (!lang) { push('', line.slice(i)); return { tokens: out, state: null }; }
  const { kw, k } = codeKwSet(lang);
  const lineCom = lang === 'py' || lang === 'sh' ? '#' : lang === 'vb' ? "'" : lang === 'json' ? null : '//';
  let plain = '';
  const flush = () => { push('', plain); plain = ''; };
  let prevWord = '';
  while (i < n) {
    const ch = line[i], rest = line.slice(i);
    if (lineCom && rest.startsWith(lineCom)) { flush(); push('com', rest); i = n; break; }
    if (lang === 'vb' && /^rem\b/i.test(rest) && !plain.trim()) { flush(); push('com', rest); i = n; break; }
    if (lang === 'c' || lang === 'js') {
      if (rest.startsWith('/*')) {
        flush(); const j = line.indexOf('*/', i + 2);
        if (j < 0) { push('com', rest); return { tokens: out, state: 'block' }; }
        push('com', line.slice(i, j + 2)); i = j + 2; continue;
      }
    }
    if (lang === 'py' && (rest.startsWith('"""') || rest.startsWith("'''"))) {
      flush(); const q = rest.slice(0, 3), j = line.indexOf(q, i + 3);
      if (j < 0) { push('str', rest); return { tokens: out, state: q }; }
      push('str', line.slice(i, j + 3)); i = j + 3; continue;
    }
    const quotes = lang === 'vb' ? '"' : lang === 'js' ? '"\'`' : '"\'';
    if (quotes.includes(ch)) {
      flush(); let j = i + 1;
      while (j < n && line[j] !== ch) j += line[j] === '\\' && lang !== 'vb' ? 2 : 1;
      push('str', line.slice(i, Math.min(n, j + 1))); i = Math.min(n, j + 1); continue;
    }
    if (lang === 'py' && ch === '@' && !plain.trim()) {
      const m = /^@[\w.]+/.exec(rest); if (m) { flush(); push('dec', m[0]); i += m[0].length; continue; }
    }
    const num = /^(?:0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rest);
    if (num && !/[\w]$/.test(plain)) { flush(); push('num', num[0]); i += num[0].length; continue; }
    const id = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (id) {
      const w = id[0], lw = lang === 'vb' ? w.toLowerCase() : w;
      const after = line.slice(i + w.length);
      let t = '';
      if (lang === 'json') t = k.has(w) || ['true', 'false', 'null'].includes(w) ? 'kw' : '';
      else if (kw.has(lw)) t = 'kw';
      else if (k.has(w)) t = 'const';
      else if (['def', 'class', 'function', 'sub'].includes(prevWord)) t = 'fn';
      else if (/^\s*\(/.test(after)) t = 'fn';
      if (t) { flush(); push(t, w); } else plain += w;
      prevWord = lw; i += w.length; continue;
    }
    plain += ch; if (!/\s/.test(ch)) prevWord = ''; i++;
  }
  flush();
  return { tokens: out, state: null };
}

// 抜粋の 1 行目「path:line」は見出しと重なるので落とす。各行の頭の番号（5 桁＋空白 2 つ）を行番号の列へ
function codeRows(text, numbered) {
  const lines = String(text).split('\n');
  if (!numbered) return lines.map((code, i) => ({ no: i + 1, code }));
  const rows = [];
  lines.forEach((ln, i) => {
    if (i === 0 && /^\S+:\d+$/.test(ln.trim())) return;
    const m = /^\s*(\d+) {1,2}(.*)$/.exec(ln) || /^\s*(\d+)$/.exec(ln);
    rows.push(m ? { no: Number(m[1]), code: m[2] ?? '' } : { no: null, code: ln });
  });
  return rows;
}

// コード表示の要素を作る。line があればその行に .de-open-hl と data-line を付け、開いたらそこへ送る
export function renderCode(text, { line = null, numbered = false, path = '' } = {}) {
  const lang = langOf(path);
  const pre = document.createElement('pre');
  pre.className = 'de-open-pre de-open-lines de-code';
  if (lang) pre.dataset.lang = lang;
  let state = null, hit = null;
  for (const r of codeRows(text, numbered)) {
    const row = document.createElement('div'); row.className = 'de-open-line';
    const ln = document.createElement('span'); ln.className = 'de-code-ln';
    ln.textContent = r.no == null ? '' : String(r.no);
    const lc = document.createElement('span'); lc.className = 'de-code-lc';
    const t = tokenizeLine(r.code, lang, state); state = t.state;
    for (const [kind, s] of t.tokens) {
      if (!kind) { lc.append(document.createTextNode(s)); continue; }
      const sp = document.createElement('span'); sp.className = 'de-tk-' + kind; sp.textContent = s; lc.append(sp);
    }
    if (!r.code) lc.textContent = '​';   // 空行も 1 行の高さを持たせる
    row.append(ln, lc);
    if (line != null && r.no === line && !hit) { row.classList.add('de-open-hl'); row.dataset.line = String(line); hit = row; }
    pre.appendChild(row);
  }
  if (hit) requestAnimationFrame(() => { if (hit.isConnected) hit.scrollIntoView({ block: 'center' }); });
  return pre;
}
