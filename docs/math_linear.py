"""式（props.math）を組版する。行形式の文字（例 `R = 1/2 ρ S V^2`・`τ_D`・`\\frac{a}{b}`）を木にして、
Word / PowerPoint の数式（OMML）と HTML（sub・sup・分数）に書き出す。標準ライブラリだけ。

書ける形（行形式・TeX の一部）:
  a_b  a^b  a_b^c        下付き・上付き（相手は 1 つの塊。複数文字は {…} か (…) でまとめる）
  a/b  (a+b)/(c+d)       分数（(…) は分数の中では括弧を外す）
  \\frac{a}{b}  \\sqrt{x}  \\tau \\Delta \\sum \\cdot \\times …   TeX のよく使う命令
  {…}                    見えないまとめ
"""
import html
import re

GREEK = {
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ε", "varepsilon": "ε", "zeta": "ζ", "eta": "η",
    "theta": "θ", "iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ", "pi": "π", "rho": "ρ",
    "sigma": "σ", "tau": "τ", "upsilon": "υ", "phi": "φ", "varphi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω",
    "Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Pi": "Π", "Sigma": "Σ", "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω",
    "sum": "Σ", "prod": "Π", "int": "∫", "partial": "∂", "infty": "∞", "cdot": "·", "times": "×", "pm": "±",
    "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "ne": "≠", "neq": "≠", "approx": "≈", "propto": "∝", "to": "→",
    "rightarrow": "→", "nabla": "∇", "degree": "°",
}
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
_TOK = re.compile(r"\\[A-Za-z]+|[A-Za-z]+|\d+(?:\.\d+)?|\s+|.", re.S)


def tokens(s):
    return [t for t in _TOK.findall(s or "")]


class _P:
    def __init__(self, s):
        self.t, self.i = tokens(s), 0

    def peek(self):
        while self.i < len(self.t) and self.t[self.i].isspace():
            self.i += 1
        return self.t[self.i] if self.i < len(self.t) else None

    def take(self):
        t = self.peek()
        self.i += 1
        return t

    def seq(self, end=None):
        """塊の並び。end（")" か "}"）で止まる。空白は区切りとして残す（" " の atom）。"""
        out = []
        while True:
            if self.i < len(self.t) and self.t[self.i].isspace():
                self.i += 1
                if out and out[-1] != ("sp",):
                    out.append(("sp",))
                continue
            t = self.peek()
            if t is None or t == end:
                break
            if t in (")", "}") and end is None:   # 閉じ忘れ・余りは文字のまま
                self.take()
                out.append(("atom", t))
                continue
            if t == "/" and out:
                self.take()
                while out and out[-1] == ("sp",):
                    out.pop()
                num = out.pop() if out else ("atom", "")
                while self.peek() is not None and self.t[self.i].isspace():
                    self.i += 1
                den = self.item()
                out.append(("frac", _unparen(num), _unparen(den)))
                continue
            out.append(self.item())
        while out and out[-1] == ("sp",):
            out.pop()
        return out

    def base(self):
        t = self.take()
        if t is None:
            return ("atom", "")
        if t == "(":
            inner = self.seq(")")
            if self.peek() == ")":
                self.take()
            return ("paren", inner)
        if t == "{":
            inner = self.seq("}")
            if self.peek() == "}":
                self.take()
            return ("group", inner)
        if t.startswith("\\") and len(t) > 1:
            name = t[1:]
            if name == "frac":
                a, b = self.base(), self.base()
                return ("frac", _unparen(a), _unparen(b))
            if name == "sqrt":
                return ("sqrt", self.base())
            if name in ("left", "right"):
                return ("atom", "")
            return ("atom", GREEK.get(name, name))
        return ("atom", t)

    def script_arg(self):
        t = self.peek()
        if t in ("-", "+", "−"):
            self.take()
            b = self.base()
            return ("group", [("atom", t), b])
        return self.base()

    def item(self):
        b = self.base()
        sub = sup = None
        while self.i < len(self.t) and self.t[self.i] in ("_", "^"):
            op = self.take()
            arg = self.script_arg()
            if op == "_":
                sub = arg
            else:
                sup = arg
        if sub is not None and sup is not None:
            return ("subsup", b, sub, sup)
        if sub is not None:
            return ("sub", b, sub)
        if sup is not None:
            return ("sup", b, sup)
        return b


def _unparen(n):
    return ("group", n[1]) if n[0] == "paren" else n


def parse(s):
    return _P(s).seq()


def has_structure(s):
    """組版で見た目が変わる式か（添え字・分数・TeX 命令がある）。"""
    return bool(re.search(r"[_^/\\]", s or ""))


# ── HTML ──

def to_html(s):
    """<span class="mth">…</span>（sub・sup・分数は CSS の .mth-f）。"""
    return '<span class="mth">' + "".join(_h(n) for n in parse(s)) + "</span>"


def _h(n):
    k = n[0]
    if k == "sp":
        return " "
    if k == "atom":
        a = n[1]
        return f"<i>{html.escape(a)}</i>" if re.fullmatch(r"[A-Za-z]|[α-ωϕϑ]", a) else html.escape(a)
    if k == "group":
        return "".join(_h(x) for x in n[1])
    if k == "paren":
        return "(" + "".join(_h(x) for x in n[1]) + ")"
    if k == "sub":
        return _h(n[1]) + "<sub>" + _h(n[2]) + "</sub>"
    if k == "sup":
        return _h(n[1]) + "<sup>" + _h(n[2]) + "</sup>"
    if k == "subsup":
        return _h(n[1]) + '<span class="mth-ss"><sup>' + _h(n[3]) + "</sup><sub>" + _h(n[2]) + "</sub></span>"
    if k == "frac":
        return '<span class="mth-f"><span>' + _h(n[1]) + "</span><span>" + _h(n[2]) + "</span></span>"
    if k == "sqrt":
        return '√<span class="mth-r">' + _h(n[1]) + "</span>"
    return ""


MATH_CSS = (".mth{font-family:'Cambria Math','STIX Two Math','Times New Roman',serif;white-space:nowrap}"
            ".mth i{font-style:italic}.mth sub,.mth sup{font-size:.7em}"
            ".mth-f{display:inline-flex;flex-direction:column;vertical-align:middle;text-align:center;font-size:.85em;line-height:1.15}"
            ".mth-f>span:first-child{border-bottom:1px solid currentColor;padding:0 .15em}"
            ".mth-ss{display:inline-flex;flex-direction:column;vertical-align:middle;font-size:.7em;line-height:1}"
            ".mth-ss sub,.mth-ss sup{font-size:1em}.mth-r{border-top:1px solid currentColor}")


# ── OMML（Word・PowerPoint 共通の数式の XML）──

def to_omml(s, run_props=""):
    """<m:oMath> の中身（m:r・m:sSub など）を XML の文字列で返す。run_props は m:r に入れる rPr（a:rPr か w:rPr）の XML。"""
    return "".join(_o(n, run_props) for n in parse(s))


def _r(text, rp):
    var = bool(re.fullmatch(r"[A-Za-z]|[α-ωϕϑ]", text))   # 1 文字の変数は斜体、ほかは立体
    sty = "" if var else '<m:rPr><m:sty m:val="p"/></m:rPr>'
    if rp.startswith("<a:rPr "):   # PowerPoint は a:rPr の i で斜体を決める
        rp = rp.replace("<a:rPr ", f'<a:rPr i="{1 if var else 0}" ', 1)
    return f"<m:r>{sty}{rp}<m:t xml:space=\"preserve\">{html.escape(text, quote=False)}</m:t></m:r>"


def _e(nodes, rp):
    return "<m:e>" + "".join(_o(x, rp) for x in nodes) + "</m:e>"


def _o(n, rp):
    k = n[0]
    if k == "sp":
        return ""   # 数式は演算子の前後の空きを自分で取る
    if k == "atom":
        return _r(n[1], rp) if n[1] else ""
    if k == "group":
        return "".join(_o(x, rp) for x in n[1])
    if k == "paren":
        return "<m:d><m:dPr/>" + _e(n[1], rp) + "</m:d>"
    if k == "sub":
        return f"<m:sSub><m:sSubPr/>{_e([n[1]], rp)}<m:sub>{_o(n[2], rp)}</m:sub></m:sSub>"
    if k == "sup":
        return f"<m:sSup><m:sSupPr/>{_e([n[1]], rp)}<m:sup>{_o(n[2], rp)}</m:sup></m:sSup>"
    if k == "subsup":
        return f"<m:sSubSup><m:sSubSupPr/>{_e([n[1]], rp)}<m:sub>{_o(n[2], rp)}</m:sub><m:sup>{_o(n[3], rp)}</m:sup></m:sSubSup>"
    if k == "frac":
        return f"<m:f><m:fPr/><m:num>{_o(n[1], rp)}</m:num><m:den>{_o(n[2], rp)}</m:den></m:f>"
    if k == "sqrt":
        return f'<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>{_e([n[1]], rp)}</m:rad>'
    return ""
