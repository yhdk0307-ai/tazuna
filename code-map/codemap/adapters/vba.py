"""VBA: エクスポートした .bas / .cls / .frm を行単位で読む軽量パーサ（追加の依存なし）。

拾うもの: モジュール（Attribute VB_Name）、Sub / Function / Property、呼び出し（Call x・x(…)・Mod.x・行頭の x 引数）、New クラス。
.cls / .frm はファイル全体を 1 つのクラスとして扱う。
"""
from __future__ import annotations

import re
from pathlib import Path

from ..ir import FileIR, Index, RawCall, RawImport, Symbol

_PROC = re.compile(r"^\s*(?:(?:Public|Private|Friend|Global)\s+)?(?:Static\s+)?(Sub|Function|Property\s+(?:Get|Let|Set))\s+(\w+)", re.I)
_END = re.compile(r"^\s*End\s+(Sub|Function|Property)\b", re.I)
_NAME = re.compile(r'^\s*Attribute\s+VB_Name\s*=\s*"([^"]+)"', re.I)
_CALL_KW = re.compile(r"\bCall\s+(?:(\w+)\.)?(\w+)", re.I)
_PAREN = re.compile(r"(?<![\w.])(?:(\w+)\.)?(\w+)\s*\(")
_NEW = re.compile(r"\bNew\s+(\w+)", re.I)
_STMT = re.compile(r"^\s*(?:(\w+)\.)?(\w+)(?:\s+(?!=)|$)")
_KEYWORDS = {w.lower() for w in """
If Then Else ElseIf End For Next Each In To Step Do Loop While Wend Until Select Case With Dim ReDim Preserve Set Let Get
Const Exit Return GoTo GoSub On Error Resume Option Explicit Private Public Friend Global Static Sub Function Property
Call New Not And Or Xor Mod Is Like Debug Print Attribute Implements Event RaiseEvent Type Enum Declare As Byval ByRef
Optional ParamArray Me Nothing True False Array Len Mid Left Right Trim CStr CInt CLng CDbl Val UBound LBound IsEmpty
IsNull IsNumeric MsgBox Format Chr Asc InStr Replace Split Join Abs Int Fix Sqr Round Now Date Time
""".split()}


def _strip(line: str) -> str:
    """文字列とコメントを消す。"""
    line = re.sub(r'"[^"]*"', '""', line)
    i = line.find("'")
    if i >= 0:
        line = line[:i]
    return re.sub(r"^\s*Rem\b.*", "", line, flags=re.I)


def _logical_lines(text: str):
    """行継続（ _）をつないで (行番号, 本文) を返す。"""
    buf, start = "", 0
    for no, raw in enumerate(text.splitlines(), 1):
        if not buf:
            start = no
        if raw.rstrip().endswith(" _"):
            buf += raw.rstrip()[:-2] + " "
            continue
        yield start, buf + raw
        buf = ""
    if buf:
        yield start, buf


class VbaAdapter:
    lang = "vba"
    exts = (".bas", ".cls", ".frm")
    self_names = ("Me",)
    global_names = True
    constructor = "Class_Initialize"

    def available(self):
        return True, ""

    def scan(self, path: Path, rel: str, module: str) -> FileIR:
        text = path.read_text(encoding="utf-8", errors="replace")
        f = FileIR(module, rel, self.lang)
        lines = list(_logical_lines(text))
        vb_name = next((m.group(1) for _, l in lines if (m := _NAME.match(l))), Path(rel).stem)
        owner = module
        if rel.lower().endswith((".cls", ".frm")):
            owner = f"{module}#{vb_name}"
            f.symbols.append(Symbol(owner, "class", vb_name, module, 1))
        current, comments = None, []
        for no, raw in lines:
            stripped = raw.strip()
            if stripped.startswith("'"):
                comments.append(stripped.lstrip("'").strip())
                continue
            code = _strip(raw)
            if m := _PROC.match(code):
                name = m.group(2)
                qual = f"{vb_name}.{name}" if owner != module else name
                current = f"{module}#{qual}"
                doc = next((c[:200] for c in comments if c), None)
                f.symbols.append(Symbol(current, "function", name, owner, no, doc))
                comments = []
                continue
            comments = []
            if _END.match(code):
                current = None
                continue
            if current is None or not code.strip():
                continue
            self._calls(code, f, current, no)
        return f

    def _calls(self, code: str, f: FileIR, caller: str, no: int):
        seen = set()

        def add(q, name):
            if name.lower() in _KEYWORDS or (q, name) in seen:
                return
            seen.add((q, name))
            f.calls.append(RawCall(caller, name, q, no))

        for m in _CALL_KW.finditer(code):
            add(m.group(1), m.group(2))
        for m in _NEW.finditer(code):
            add(None, m.group(1))
        for m in _PAREN.finditer(code):
            add(m.group(1), m.group(2))
        for part in code.split(":"):                  # 1 行に複数の文
            m = _STMT.match(part)
            if m and not re.match(r"^\s*(?:\w+\.)?\w+\s*=", part):
                add(m.group(1), m.group(2))

    def resolve_import(self, imp: RawImport, f: FileIR, index: Index) -> str | None:
        return None                                   # VBA に import は無い（公開名はプロジェクト全体で見える）
