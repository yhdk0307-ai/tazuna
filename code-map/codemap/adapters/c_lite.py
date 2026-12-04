"""C: 自前の軽い読み手（Python 標準だけ）。関数定義と #include "..." を拾う（構造体はクラスとして扱わない）。"""
from __future__ import annotations

import posixpath
import re
from pathlib import Path

from ..ir import FileIR, Index, RawCall, RawImport, Symbol
from ._scan import IDENT, Source, back, calls, match_close

KEYWORDS = {"if", "for", "while", "switch", "return", "sizeof", "_Alignof", "alignof", "defined",
            "do", "else", "case", "goto", "typeof", "__typeof__", "_Generic", "_Static_assert", "static_assert",
            "__attribute__", "__declspec", "__asm__", "asm", "volatile", "__volatile__"}
_INCLUDE = re.compile(r'^[ \t]*#[ \t]*include[ \t]*"([^"\n]+)"', re.M)
_NOT_FUNC = re.compile(r"\b(struct|union|enum|typedef)\b|=")      # 引数がマクロの形で見る（引数の前だけ）


def _blank_preproc(s: str) -> str:
    """#if・#define などの行（\\ で続く行も）を空白にする。位置と改行はそのまま。"""
    out = list(s)
    for m in re.finditer(r"^[ \t]*#(?:[^\n]*\\\n)*[^\n]*", s, re.M):
        for k in range(m.start(), m.end()):
            if out[k] != "\n":
                out[k] = " "
    return "".join(out)


class CAdapter:
    lang = "c"
    exts = (".c", ".h")
    self_names = ()
    global_names = True
    constructor = None

    def available(self):
        return True, ""

    def scan(self, path: Path, rel: str, module: str) -> FileIR:
        text = path.read_text(encoding="utf-8", errors="replace")
        src = Source(text)
        f = FileIR(module, rel, self.lang)
        for m in _INCLUDE.finditer(text):
            f.imports.append(RawImport(m.group(1), line=src.line(m.start())))
        s = _blank_preproc(src.masked)
        self._top(src, s, 0, len(s), f)
        return f

    def _top(self, src: Source, s: str, a: int, b: int, f: FileIR):
        """[a, b) の一番外の { } を見る。関数定義なら記号にし、extern "C" { } の中はそのまま続ける。"""
        start, i = a, a
        while i < b:
            ch = s[i]
            if ch in ";}":
                start = i + 1
            elif ch in "([":
                i = match_close(s, i)
            elif ch == "{":
                end = match_close(s, i)
                head = s[start:i]
                if re.fullmatch(r'\s*extern\s*"\s*"\s*', head):
                    self._top(src, s, i + 1, end, f)
                else:
                    self._function(src, s, head, start, i, end, f)
                start, i = end + 1, end
            i += 1

    def _function(self, src: Source, s: str, head: str, start: int, lb: int, rb: int, f: FileIR):
        k = back(s, lb - 1)
        if k >= start and s[k] != ")":                              # int f PARAMS { … }（引数がマクロ）
            m = re.search(rf"\w\s+({IDENT})\s+[A-Z][A-Z0-9_]*\s*$", head)
            if m and m.group(1) not in KEYWORDS and not _NOT_FUNC.search(head):
                self._add(src, s, f, m.group(1), start + len(head) - len(head.lstrip()), lb, rb)
            return
        if k < start:
            return
        depth = 0
        while k >= start:                                           # 引数の ( まで戻る
            depth += {")": 1, "(": -1}.get(s[k], 0)
            if depth == 0:
                break
            k -= 1
        before = s[start:k]                                         # 戻り値の型と名前（struct point *f(...) は関数）
        m = re.search(rf"({IDENT})\s*$", before)
        if m is None or m.group(1) in KEYWORDS or re.search(r"=|\btypedef\b", before):
            return
        self._add(src, s, f, m.group(1), start + len(head) - len(head.lstrip()), lb, rb)   # 宣言の頭（戻り値の型）から

    def _add(self, src: Source, s: str, f: FileIR, name: str, at: int, lb: int, rb: int):
        sid = f"{f.module}#{name}"
        if all(x.id != sid for x in f.symbols):                     # #if と #else に同じ関数があれば 1 つ
            f.symbols.append(Symbol(sid, "function", name, f.module, src.line(at), src.leading_comment(at)))
        for callee, q, pos in calls(src, lb + 1, rb, KEYWORDS):
            f.calls.append(RawCall(sid, callee, None if q is None else "<expr>", src.line(pos)))   # obj.f() は解かない

    def resolve_import(self, imp: RawImport, f: FileIR, index: Index) -> str | None:
        here = posixpath.dirname(f.path)
        for cand in (posixpath.normpath(posixpath.join(here, imp.spec)),
                     posixpath.normpath(posixpath.join(f.path.split("/")[0], imp.spec))):
            if cand in index.by_path:
                return index.by_path[cand]
        return None
