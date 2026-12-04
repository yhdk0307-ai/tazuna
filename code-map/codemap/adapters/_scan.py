"""C・JavaScript の軽い読み手の共通部分（Python 標準だけ。追加の導入なしで、どの PC でも同じ結果）。

読み手が拾うのは 関数・クラス・取り込み・呼び出し・継承 だけなので、構文木までは作らない。
mask() でコメントと文字列の中身を空白に置き換え（位置と改行はそのまま）、残りを { } と ( ) の対応で読む。
"""
from __future__ import annotations

import bisect
import re

IDENT = r"[A-Za-z_$][\w$]*"
_REGEX_BEFORE = set("(,=:[!&|?{};+-*%<>~^")                       # この記号の後の / は正規表現（JS）


class Source:
    """原文・覆った文・コメントの一覧（(終わりの位置, 本文)）と、位置 → 行の変換。"""

    def __init__(self, text: str, js: bool = False):
        self.text = text
        self.masked, self.comments = mask(text, js)
        self._starts = [0] + [m.end() for m in re.finditer("\n", text)]

    def line(self, pos: int) -> int:
        return bisect.bisect_right(self._starts, pos)

    def leading_comment(self, pos: int) -> str | None:
        """pos のすぐ上の行で終わり、間に空白しかないコメントの 1 行目（記号を外した本文）。"""
        want = self.line(pos) - 1
        for end, body in self.comments:
            if self.line(end) == want and not self.text[end:pos].strip():
                for mark in ("/**", "/*", "*/", "//"):
                    body = body.replace(mark, "")
                lines = [l.strip().lstrip("*").strip() for l in body.splitlines()]
                return next((l[:200] for l in lines if l), None)
        return None


_REGEX_AFTER_WORD = {"return", "typeof", "case", "do", "else", "in", "of", "yield", "await", "void", "delete", "throw", "new"}


def mask(text: str, js: bool = False) -> tuple[str, list[tuple[int, str]]]:
    """コメントと文字列の中身を空白にした文と、コメントの一覧。JS のテンプレート文字列の ${...} の中は残す。"""
    out, comments = list(text), []
    i, n = 0, len(text)
    last, word = "", ""                                             # 直前の意味のある文字・語（正規表現の見分け用）
    depth, resume = 0, []                                           # { の深さと、${ を開いた深さ（テンプレートへ戻る所）

    def blank(a, b):
        for k in range(a, b):
            if out[k] != "\n":
                out[k] = " "

    def template(j):
        """` の中を j から読む。${ か閉じの ` の位置を返す（中身は空白にする）。"""
        start = j
        while j < n and text[j] != "`" and not text.startswith("${", j):
            j += 2 if text[j] == "\\" else 1
        blank(start, min(j, n))
        return j

    def after_template(j):
        nonlocal depth
        if j < n and text[j] == "`":
            return j + 1
        resume.append(depth)                                        # ${ の中はコードとして読む
        depth += 1
        return j + 2

    while i < n:
        c = text[i]
        if text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            comments.append((j, text[i:j]))
            blank(i, j)
            i = j
            continue
        if text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            comments.append((j, text[i:j]))
            blank(i, j)
            i = j
            continue
        if js and c == "`":
            i, last = after_template(template(i + 1)), "a"
            continue
        if js and c == "}" and resume and resume[-1] == depth - 1:
            depth = resume.pop()
            i, last = after_template(template(i + 1)), "a"
            continue
        regex = js and c == "/" and (last in _REGEX_BEFORE or last == "" or word in _REGEX_AFTER_WORD)
        if c in "\"'" or (c == "`" and not js) or regex:
            j = i + 1
            while j < n and text[j] != c:
                if text[j] == "\\":
                    j += 1
                elif text[j] == "\n":
                    break                                           # 閉じていない（C のマクロ等）。行の終わりで止める
                elif regex and text[j] == "[":                      # 正規表現の [...] の中の / は区切りではない
                    while j < n and text[j] not in "]\n":
                        j += 2 if text[j] == "\\" else 1
                j += 1
            j = min(j + 1, n)
            if regex:                                               # /re/gi の gi も中身とみなす
                while j < n and text[j].isalpha():
                    j += 1
                blank(i + 1, j)
            else:
                blank(i + 1, j - 1)                                 # 引用符は残す（"..." が文字列だと分かるように）
            i, last, word = j, "a", ""
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        if c.isalnum() or c in "_$":
            word = word + c if last and (last.isalnum() or last in "_$") else c
        elif not c.isspace():
            word = ""
        if not c.isspace():
            last = c
        i += 1
    return "".join(out), comments


def match_close(s: str, i: int) -> int:
    """s[i] の開き括弧（( [ {）に対応する閉じ括弧の位置。無ければ文の終わり。"""
    pairs = {"(": ")", "[": "]", "{": "}"}
    stack = [pairs[s[i]]]
    for j in range(i + 1, len(s)):
        ch = s[j]
        if ch in pairs:
            stack.append(pairs[ch])
        elif ch in ")]}":
            if stack and ch == stack[-1]:
                stack.pop()
                if not stack:
                    return j
    return len(s) - 1


def back(s: str, k: int) -> int:
    """k から左へ空白を飛ばした位置（無ければ -1）。"""
    while k >= 0 and s[k] in " \t\r\n":
        k -= 1
    return k


def calls(src: Source, a: int, b: int, keywords: set[str]):
    """[a, b) の中の呼び出し: (名前, 修飾, 位置)。

    修飾は「obj.f()」「obj->f()」の obj（単純な名前か this のとき。ほかは "<expr>"）。
    「f(...) {」は定義（関数・メソッド）なので呼び出しにしない。JS の String.raw`...` も呼び出しとみなす。
    obj.catch() のような名前は、obj. が付いていれば語（keywords）でも呼び出し。
    """
    s = src.masked
    for m in re.finditer(rf"(?<![\w$#])({IDENT})\s*(?:\?\.\s*)?([(`])", s[a:b]):
        pos, name = a + m.start(1), m.group(1)
        if m.group(2) == "(":
            nxt = match_close(s, a + m.end() - 1) + 1
            while nxt < len(s) and s[nxt] in " \t\r\n":
                nxt += 1
            if nxt < len(s) and s[nxt] == "{":
                continue
        k = back(s, pos - 1)
        arrow = k >= 1 and s[k - 1:k + 1] == "->"
        if k < 0 or not (s[k] == "." and s[k - 2:k + 1] != "..." or arrow):   # ...f() は広げるだけ
            if name not in keywords:
                yield name, None, pos
            continue
        k = back(s, k - (2 if arrow else 1))
        if k >= 0 and s[k] == "?":                                  # a?.f()
            k = back(s, k - 1)
        e = k + 1
        while k >= 0 and (s[k].isalnum() or s[k] in "_$"):
            k -= 1
        obj = s[k + 1:e]
        k = back(s, k)
        chained = k >= 0 and (s[k] == "." and s[k - 2:k + 1] != "..." or s[k - 1:k + 1] == "->")   # ...xs.map() は連鎖ではない
        simple = re.fullmatch(IDENT, obj) and obj != "super" and not chained
        yield name, obj if simple else "<expr>", pos
