"""言語に依らない中間表現（IR）とアダプタの契約。

アダプタの仕事は「ファイル 1 つ → 記号（module / class / function）と生の呼び出し・import・継承」を返すことだけ。
呼び出し先の解決は link.py が共通の規則で行い、言語ごとの差は Adapter の属性と resolve_import() で吸収する。
id の形: モジュール = ルートからの相対パス（ルート名つき）、記号 = "<モジュール id>#<修飾名>"。":" は使わない。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol


@dataclass
class Symbol:
    id: str
    kind: str                  # "class" | "function"（VBA の Sub/Function/Property も function）
    name: str
    parent: str                # モジュール id か、外側の記号 id
    line: int
    doc: str | None = None     # docstring・直前のコメントの 1 行目
    end_line: int | None = None   # 終わりの行（分かる言語だけ。props.lineEnd・コードの行から箱を引くため）


@dataclass
class RawCall:
    caller: str                # 呼んでいる記号の id（関数の外ならモジュール id）
    name: str                  # 呼ばれる名前（最後の部分）
    qualifier: str | None      # "mod.f()" の "mod"・"self.f()" の "self"。無ければ None
    line: int


@dataclass
class RawImport:
    spec: str                  # 書かれたままの取り込み先（"pkg.mod" / "./price.mjs" / "price.h"）
    names: list[tuple[str, str]] = field(default_factory=list)   # [(取り込む名前, 手元での名前)]
    alias: str | None = None   # モジュールそのものを束ねる名前（import x as y の y）
    level: int = 0             # Python の相対 import の点の数
    line: int = 0


@dataclass
class RawBase:
    cls: str                   # 継承する側のクラス id
    name: str
    qualifier: str | None = None


@dataclass
class Marker:
    """数値ソルバの要所（メッシュ作成・離散化・行列を解く・収束判定）。機械が規則で見つける。"""
    symbol: str                # 入っている関数の id（関数の外ならモジュール id）
    role: str                  # "mesh" | "discretize" | "solve" | "convergence"
    line: int
    detail: str                # "np.linalg.solve" / "abs(fn) < EPS0" など
    threshold: str | None = None   # 収束判定の閾値（書かれたまま）
    loop_line: int | None = None   # その判定が終わらせるループの行
    source: str = "rule"


@dataclass
class FileIR:
    module: str                # モジュール id
    path: str                  # ルートからの相対パス
    lang: str
    doc: str | None = None
    symbols: list[Symbol] = field(default_factory=list)
    imports: list[RawImport] = field(default_factory=list)
    calls: list[RawCall] = field(default_factory=list)
    bases: list[RawBase] = field(default_factory=list)
    markers: list[Marker] = field(default_factory=list)
    import_specs: list[str] = field(default_factory=list)   # 外部も含む取り込み先（種類の判定に使う）
    constants: dict = field(default_factory=dict)            # モジュール直下の大文字の定数 → (値, 行)
    ros: list = field(default_factory=list)                  # ROS のノード・トピック・タイマ・パラメータ（あれば）
    key_reads: list = field(default_factory=list)            # 関数の中で x["key"] と文字列のキーで読む箇所 (記号 id, キー, 行)


class Adapter(Protocol):
    lang: str
    exts: tuple[str, ...]
    self_names: tuple[str, ...]     # 自分のクラスを指す語（self / this / Me）
    global_names: bool              # 取り込まなくても別モジュールの公開名が見えるか（C・VBA は True）
    constructor: str | None         # クラス名を呼んだときに向ける関数名（__init__ / constructor / Class_Initialize）

    def available(self) -> tuple[bool, str]: ...                 # (使えるか, 使えないときの導入方法)
    def scan(self, path: Path, rel: str, module: str) -> FileIR: ...
    def resolve_import(self, imp: RawImport, f: FileIR, index: "Index") -> str | None: ...   # 取り込み先のモジュール id
    # 任意: 関数のインターフェース（無ければその言語のインターフェース図は作らない）
    # def interface(self, path: Path, qualname: str) -> dict | None: ...
    #   {"params": [{name, default, annotation, line, doc}], "forwards": [(line, kwvar)],
    #    "returns": {"keys": [{name, shape, line}], "via": [(line, var)], "line": n} }
    # 任意: フローチャートの骨組み（無ければその言語のフローチャートは作らない）
    # def skeleton(self, path: Path, qualname: str) -> list["Node"] | None: ...


# フローチャートの骨組み（言語に依らない）。flow.py が図にする
@dataclass
class Step:
    line: int
    calls: list[str] = field(default_factory=list)     # その行で呼ぶパッケージ内の記号 id（link で埋める）
    raw: list[tuple[str, str | None]] = field(default_factory=list)   # (名前, 修飾)
    text: str = ""
    end_line: int | None = None


@dataclass
class Loop:
    line: int
    label: str                 # "for k in range(n)" / "while True"
    body: list = field(default_factory=list)
    exit_test: str | None = None   # break を起こす条件（あれば）
    exit_line: int | None = None


@dataclass
class Decision:
    line: int
    test: str
    yes: list = field(default_factory=list)
    no: list = field(default_factory=list)


def first_line(text: str | None) -> str | None:
    if not text:
        return None
    for line in text.strip().splitlines():
        line = line.strip()
        if line:
            return line[:200]
    return None


class Index:
    """全ファイルの IR を引ける表。link.py とアダプタの resolve_import() が使う。"""

    def __init__(self, files: list[FileIR]):
        self.files = {f.module: f for f in files}
        self.by_path = {f.path: f.module for f in files}
        self.symbols: dict[str, Symbol] = {}
        self.top: dict[str, dict[str, str]] = {}          # モジュール id → {直下の名前: 記号 id}
        self.members: dict[str, dict[str, str]] = {}      # クラス id → {メソッド名: 記号 id}
        self.global_defs: dict[tuple[str, str], list[str]] = {}   # (言語, 名前) → 直下の記号 id
        for f in files:
            top = self.top.setdefault(f.module, {})
            for s in f.symbols:
                self.symbols[s.id] = s
                if s.parent == f.module:
                    top.setdefault(s.name, s.id)
                    self.global_defs.setdefault((f.lang, s.name), []).append(s.id)
                elif s.parent in self.symbols and self.symbols[s.parent].kind == "class":
                    self.members.setdefault(s.parent, {}).setdefault(s.name, s.id)

    def module_of(self, sym_id: str) -> str:
        return sym_id.split("#", 1)[0]

    def enclosing_class(self, sym_id: str) -> str | None:
        s = self.symbols.get(sym_id)
        while s is not None:
            if s.kind == "class":
                return s.id
            s = self.symbols.get(s.parent)
        return None
