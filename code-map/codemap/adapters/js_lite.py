"""JavaScript: 自前の軽い読み手（Python 標準だけ）。関数・クラス・メソッド・ES import を拾う（require は最小限）。

{ ごとに直前の書き出し（head）を見て、クラス・関数・メソッド・const f = () => を見分ける。
呼び出しは、その位置を含むいちばん内側の名前つき関数のものとする。
"""
from __future__ import annotations

import posixpath
import re
from pathlib import Path

from ..ir import FileIR, Index, RawBase, RawCall, RawImport, Symbol
from ._scan import IDENT, Source, back, calls, match_close

KEYWORDS = {"if", "for", "while", "switch", "catch", "with", "function", "return", "typeof", "void", "delete",
            "in", "of", "await", "yield", "async", "super", "require", "import", "new", "else", "do", "try"}
_P = r"\((?:.|\n)*\)"                                                 # 引数（中の括弧は気にしない）
_EXPORT = r"^\s*(?:export\s+(?:default\s+)?)?"
_CLASS = re.compile(_EXPORT + rf"class\s+({IDENT})(?:\s+extends\s+((?:.|\n)+?))?\s*$")
_FUNC = re.compile(_EXPORT + rf"(?:async\s+)?function\b\s*\*?\s*({IDENT})\s*{_P}\s*$")
_DECL = rf"^\s*(?:(?:export\s+)?(?:const|let|var)\s+)?({IDENT})\s*=\s*(?:async\b\s*)?"   # const の無い形は a = 1, f = ... の 2 つ目以降
_VAR_FUNC = re.compile(_DECL + rf"function\b\s*\*?\s*(?:{IDENT})?\s*{_P}\s*$")
_VAR_ARROW = re.compile(_DECL + rf"(?:{IDENT}|{_P})\s*=>\s*$")
_METHOD = re.compile(rf"^\s*(?:(?:static|async|get|set)\s+|\*\s*)*(#?{IDENT})\s*{_P}\s*$")
_ARROW_EXPR = re.compile(rf"(?:(?<![\w$.])(?:const|let|var)\s+|,\s*)({IDENT})\s*=\s*(?:async\b\s*)?(?:{IDENT}|\([^()]*\))\s*=>\s*(?=[^\s{{])")
_IMPORT = re.compile(r"(?<![\w$.])import\s*(?:([^;'\"()]*?)\s*from\s*)?(['\"])")


def _head_start(s: str, i: int) -> int:
    """s[i] の { の書き出しの頭。; { } , か、外側の開き括弧まで戻る（間の ( ) は飛ばす）。"""
    depth, k = 0, i - 1
    while k >= 0:
        ch = s[k]
        if ch in ")]":
            depth += 1
        elif ch in "([":
            if depth == 0:
                break
            depth -= 1
        elif depth == 0 and ch in ";{},":
            break
        k -= 1
    return k + 1


def _in_decl(s: str, a: int, m) -> bool:
    """const・let・var の文の中か（「, f = () =>」の f を名前つき関数とみなしてよいか）。"""
    if re.match(r"\s*(?:export\s+)?(?:const|let|var)\b", m.group(0)):
        return True
    depth, k = 0, a - 1
    while k >= 0:                                                   # 文の頭まで戻る（; か } か外側の開き括弧）
        ch = s[k]
        if ch in ")]":
            depth += 1
        elif ch in "([{":
            if depth == 0:
                break
            depth -= 1
        elif depth == 0 and ch in ";}":
            break
        elif ch == "}":
            depth += 1
        k -= 1
    return re.match(r"\s*(?:export\s+)?(?:const|let|var)\b", s[k + 1:a]) is not None


def _expr_end(s: str, i: int) -> int:
    """アロー関数の式の本体の終わり（; か、括弧の外の改行か、外側の閉じ括弧）。"""
    depth = 0
    for k in range(i, len(s)):
        ch = s[k]
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            if depth == 0:
                return k
            depth -= 1
        elif depth == 0 and ch in ";,":
            return k
        elif depth == 0 and ch == "\n":
            prev, nxt = back(s, k), k
            while nxt < len(s) and s[nxt].isspace():
                nxt += 1
            if not (prev >= 0 and s[prev] in "+-*/%&|^<>=?:.(" or nxt < len(s) and s[nxt] in "+-*/%&|^<>=?:."):
                return k                                            # 行が演算子で続いていなければ、そこで終わり
    return len(s)


class JsAdapter:
    lang = "javascript"
    exts = (".js", ".mjs", ".cjs", ".jsx")
    self_names = ("this",)
    global_names = False
    constructor = "constructor"

    def available(self):
        return True, ""

    def scan(self, path: Path, rel: str, module: str) -> FileIR:
        text = path.read_text(encoding="utf-8", errors="replace")
        src = Source(text, js=True)
        s = src.masked
        f = FileIR(module, rel, self.lang)
        self._imports(src, f)
        arrows = {m.end(): m for m in _ARROW_EXPR.finditer(s)}
        spans: list[tuple[int, int, str]] = []                      # (始め, 終わり, 記号 id)
        found: list[tuple[int, Symbol]] = []
        stack: list[tuple[int, str | None, str]] = []              # (閉じる位置, 記号 id, 修飾名)

        def scope():
            for _, sid, qual in reversed(stack):
                if sid is not None:
                    return sid, qual
            return module, ""

        def add(kind, name, at, doc_at, body):
            owner, prefix = scope()
            qual = f"{prefix}.{name}" if prefix else name
            sid = f"{module}#{qual}"
            doc = src.leading_comment(doc_at) if doc_at is not None else None
            if all(x.id != sid for _, x in found):                  # 同じ名前が 2 度あれば最初のもの
                found.append((at, Symbol(sid, kind, name, owner, src.line(at), doc)))
            spans.append((body[0], body[1], sid))
            return sid, qual

        for i, ch in enumerate(s):
            while stack and stack[-1][0] < i:
                stack.pop()
            if i in arrows and _in_decl(s, arrows[i].start(), arrows[i]):   # const f = (x) => x * 2
                m, end = arrows[i], _expr_end(s, i)
                sid, qual = add("function", m.group(1), m.start(1), None, (i, end))   # const f = の説明は拾わない（今まで通り）
                stack.append((end, sid, qual))
            if ch != "{":
                continue
            end = match_close(s, i)
            a = _head_start(s, i)
            head = s[a:i]
            lead = a + len(head) - len(head.lstrip())               # 書き出しの頭（export を含む）
            sid = qual = None
            if m := _CLASS.match(head):
                sid, qual = add("class", m.group(1), a + m.start(1), lead, (i, end))
                self._base(f, sid, m.group(2))
            elif m := _FUNC.match(head):
                sid, qual = add("function", m.group(1), a + m.start(1), lead, (i, end))
            elif ((m := _VAR_FUNC.match(head)) or (m := _VAR_ARROW.match(head))) and _in_decl(s, a, m):
                sid, qual = add("function", m.group(1), a + m.start(1), None, (i, end))
            elif (m := _METHOD.match(head)) and m.group(1) not in KEYWORDS:
                sid, qual = add("function", m.group(1), a + m.start(1), lead, (i, end))
            stack.append((end, sid, qual or ""))

        f.symbols.extend(sym for _, sym in sorted(found, key=lambda x: x[0]))
        spans.sort(key=lambda x: x[0])
        for name, q, pos in calls(src, 0, len(s), KEYWORDS):
            caller = module
            for a, b, sid in spans:                                 # いちばん内側（後に始まるもの）が勝つ
                if a > pos:
                    break
                if pos <= b:
                    caller = sid
            f.calls.append(RawCall(caller, name, q, src.line(pos)))
        return f

    @staticmethod
    def _base(f: FileIR, sid: str, expr: str | None):
        expr = (expr or "").strip()
        if re.fullmatch(IDENT, expr):
            f.bases.append(RawBase(sid, expr))
        elif m := re.fullmatch(rf"({IDENT})\s*\.\s*({IDENT})", expr):
            f.bases.append(RawBase(sid, m.group(2), m.group(1)))

    @staticmethod
    def _imports(src: Source, f: FileIR):
        s, text = src.masked, src.text
        for m in _IMPORT.finditer(s):
            q = m.end() - 1
            close = s.find(s[q], q + 1)
            if close < 0:
                continue
            imp = RawImport(text[q + 1:close], line=src.line(m.start()))
            clause = (m.group(1) or "").strip()
            if b := re.search(r"\{([^}]*)\}", clause):              # import { a, b as c }
                for part in b.group(1).split(","):
                    names = part.split()
                    if len(names) == 3 and names[1] == "as":
                        imp.names.append((names[0], names[2]))
                    elif len(names) == 1:
                        imp.names.append((names[0], names[0]))
                clause = clause[:b.start()] + clause[b.end():]
            if ns := re.search(rf"\*\s*as\s+({IDENT})", clause):    # import * as ns
                imp.alias = ns.group(1)
                clause = clause[:ns.start()] + clause[ns.end():]
            if d := re.match(rf"\s*({IDENT})\s*(?:,|$)", clause):  # import x from
                imp.names.insert(0, ("default", d.group(1)))
            f.imports.append(imp)

    def resolve_import(self, imp: RawImport, f: FileIR, index: Index) -> str | None:
        if not imp.spec.startswith("."):
            return None                                            # パッケージ（node_modules）は外部
        base = posixpath.normpath(posixpath.join(posixpath.dirname(f.path), imp.spec))
        for cand in [base] + [base + e for e in self.exts] + [f"{base}/index{e}" for e in self.exts]:
            if cand in index.by_path:
                return index.by_path[cand]
        return None
