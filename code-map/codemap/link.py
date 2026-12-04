"""呼び出し先・取り込み先・継承元を解決する（全言語共通の規則）。

解決できたものだけが線になる。外部ライブラリ・動的な呼び出しなど解けないものは数だけ返す。
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field

from .ir import Adapter, FileIR, Index

EXTERNAL = "~external"


@dataclass
class Links:
    imports: Counter = field(default_factory=Counter)     # (from モジュール, to モジュール) → 回数
    calls: Counter = field(default_factory=Counter)       # (caller, callee) → 回数
    bases: set = field(default_factory=set)               # (クラス, 継承元)
    sites: dict = field(default_factory=dict)            # (caller, 行) → [callee]（フローチャートが使う）
    unresolved_calls: int = 0
    unresolved_imports: int = 0


def _bindings(f: FileIR, ad: Adapter, index: Index, links: Links) -> dict[str, str]:
    """このファイルの中で使える名前 → モジュール id / 記号 id / EXTERNAL。"""
    b: dict[str, str] = {}
    for imp in f.imports:
        target = ad.resolve_import(imp, f, index)
        if target is None:
            links.unresolved_imports += 1
            for _, local in imp.names:
                b[local] = EXTERNAL
            if imp.alias:
                b[imp.alias] = EXTERNAL
            continue
        if target != f.module:
            links.imports[(f.module, target)] += 1
        if imp.alias:
            b[imp.alias] = target
        for name, local in imp.names:
            if name == "*":
                for k, v in index.top.get(target, {}).items():
                    b.setdefault(k, v)
                continue
            sym = index.top.get(target, {}).get(name)
            sub = _submodule(index, target, name)
            b[local] = sym or sub or EXTERNAL
    return b


def _submodule(index: Index, module: str, name: str) -> str | None:
    """from pkg import mod の mod がモジュールなら、その id。"""
    f = index.files.get(module)
    if f is None:
        return None
    base = f.path.rsplit("/", 1)[0] if f.path.endswith("__init__.py") else None
    if base is None:
        return None
    for cand in (f"{base}/{name}.py", f"{base}/{name}/__init__.py"):
        if cand in index.by_path:
            return index.by_path[cand]
    return None


def _as_callable(index: Index, target: str, ad: Adapter) -> str:
    """クラスを呼んだらコンストラクタへ（無ければクラスそのもの）。"""
    s = index.symbols.get(target)
    if s is not None and s.kind == "class" and ad.constructor:
        return index.members.get(target, {}).get(ad.constructor, target)
    return target


def _lookup(call, f: FileIR, ad: Adapter, index: Index, b: dict[str, str]) -> str | None:
    q, name = call.qualifier, call.name
    if q is None:
        # 外側の関数・クラスの中 → モジュール直下 → 取り込んだ名前 → 他モジュールの公開名
        scope = index.symbols.get(call.caller)
        while scope is not None:
            if scope.kind == "class":
                hit = index.members.get(scope.id, {}).get(name)
                if hit and ad.lang == "vba":       # VBA はクラス内のプロシージャを修飾なしで呼べる
                    return hit
            scope = index.symbols.get(scope.parent)
        hit = index.top.get(f.module, {}).get(name) or b.get(name)
        if hit:
            return None if hit == EXTERNAL else _as_callable(index, hit, ad)
        if ad.global_names:
            cands = [c for c in index.global_defs.get((ad.lang, name), []) if index.symbols[c].kind != "class" or ad.constructor]
            if len(cands) == 1:
                return _as_callable(index, cands[0], ad)
        return None
    head = q.split(".")[0]
    if q in ad.self_names:
        cls = index.enclosing_class(call.caller)
        return index.members.get(cls, {}).get(name) if cls else None
    target = b.get(q) or b.get(head) or index.top.get(f.module, {}).get(q)
    if target is None and ad.global_names:
        # VBA の Module.Proc: 修飾がモジュール名
        for mod, ff in index.files.items():
            if ff.lang == ad.lang and mod.rsplit("/", 1)[-1].rsplit(".", 1)[0].lower() == q.lower():
                target = mod
                break
    if target is None or target == EXTERNAL:
        return None
    if target in index.files:                      # モジュール.名前
        hit = index.top.get(target, {}).get(name)
        return _as_callable(index, hit, ad) if hit else None
    s = index.symbols.get(target)
    if s is not None and s.kind == "class":        # クラス.メソッド
        return index.members.get(target, {}).get(name)
    return None


def link(files: list[FileIR], adapters: dict[str, Adapter]) -> tuple[Index, Links]:
    index = Index(files)
    links = Links()
    for f in files:
        ad = adapters[f.lang]
        b = _bindings(f, ad, index, links)
        for call in f.calls:
            hit = _lookup(call, f, ad, index, b)
            if hit and hit != call.caller:
                links.calls[(call.caller, hit)] += 1
                links.sites.setdefault((call.caller, call.line), []).append(hit)
            elif not hit:
                links.unresolved_calls += 1
        for base in f.bases:
            fake = type("C", (), {"caller": base.cls, "name": base.name, "qualifier": base.qualifier})
            hit = _lookup(fake, f, ad, index, b)
            if hit:
                # コンストラクタに向いたら元のクラスへ戻す
                hit = index.enclosing_class(hit) or hit
                if hit != base.cls:
                    links.bases.add((base.cls, hit))
    return index, links
