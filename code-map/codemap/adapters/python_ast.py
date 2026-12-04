"""Python: 標準の ast で読む（追加の依存なし）。"""
from __future__ import annotations

import ast
import re
from pathlib import Path

from ..ir import Decision, FileIR, Index, Loop, Marker, RawBase, RawCall, RawImport, Step, Symbol, first_line

# 数値ソルバの要所を見つける規則（名前は書かれたまま照合する）
SOLVE_LAST = {"solve", "lstsq", "inv", "pinv", "lu_solve", "cho_solve", "spsolve", "cg", "gmres", "bicgstab",
              "minres", "roots", "fsolve", "root", "brentq", "newton", "least_squares", "solve_banded"}
SOLVE_QUAL = re.compile(r"(^|\.)(linalg|np|numpy|scipy|optimize|sla|spla|la)(\.|$)")
ITERATIVE = {"cg", "gmres", "bicgstab", "minres", "fsolve", "root", "brentq", "newton", "least_squares"}
MESH_NAME = re.compile(r"mesh|grid|lattice|(^|_)panels?($|_)", re.I)
DISC_NAME = re.compile(r"influence|assembl|stiffness|_matrix$|^matrix|kernel", re.I)
MATRIX_VAR = re.compile(r"^(A|K|M|H|J|L|LHS|lhs|mat|matrix|Amat|stiff)$")
TOL_NAME = re.compile(r"tol|eps|err|resid|delta|conv", re.I)


def _short(node, n=60) -> str:
    t = ast.unparse(node)
    return t if len(t) <= n else t[: n - 1] + "…"


def _is_tolerance_test(test) -> tuple[bool, str | None]:
    """「何かが小さくなったら」の比較か（abs()/norm/許容誤差らしい名前を含む < か <=）。"""
    for c in ast.walk(test):
        if isinstance(c, ast.Compare) and any(isinstance(o, (ast.Lt, ast.LtE, ast.Gt, ast.GtE)) for o in c.ops):
            names = {getattr(x, "id", getattr(x, "attr", "")) for x in ast.walk(c) if isinstance(x, (ast.Name, ast.Attribute))}
            calls = {_dotted(x.func) or "" for x in ast.walk(c) if isinstance(x, ast.Call)}
            if any(k.endswith(("abs", "norm", "fabs")) for k in calls) or any(TOL_NAME.search(n) for n in names if n):
                return True, _short(c.comparators[-1], 30)
    return False, None


def _walk_no_nested_loops(loop):
    """loop の中の文を、内側のループ・関数には入らずにたどる。"""
    stack = list(loop.body) + list(getattr(loop, "orelse", []))
    while stack:
        n = stack.pop()
        if isinstance(n, (ast.For, ast.AsyncFor, ast.While, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        yield n
        stack.extend(ast.iter_child_nodes(n))


def _has_break(stmts) -> bool:
    for st in stmts:
        for x in ast.walk(st):
            if isinstance(x, (ast.For, ast.While, ast.FunctionDef)):
                break
            if isinstance(x, ast.Break):
                return True
    return False


def _dotted(node) -> str | None:
    """a.b.c の形の式を文字列に。それ以外は None。"""
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
        return ".".join(reversed(parts))
    return None


class _Walker(ast.NodeVisitor):
    def __init__(self, f: FileIR):
        self.f = f
        self.stack: list[tuple[str, str]] = []      # (記号 id, 修飾名)

    def _owner(self) -> str:
        return self.stack[-1][0] if self.stack else self.f.module

    def _mark(self, role, line, detail, **kw):
        self.f.markers.append(Marker(self._owner(), role, line, detail, **kw))

    def _def(self, node, kind):
        qual = f"{self.stack[-1][1]}.{node.name}" if self.stack else node.name
        sid = f"{self.f.module}#{qual}"
        self.f.symbols.append(Symbol(sid, kind, node.name, self._owner(), node.lineno,
                                     first_line(ast.get_docstring(node)), getattr(node, "end_lineno", None)))
        return sid, qual

    def visit_ClassDef(self, node):
        for d in node.decorator_list:
            self.visit(d)
        sid, qual = self._def(node, "class")
        for base in node.bases:
            name = _dotted(base)
            if name:
                q, _, n = name.rpartition(".")
                self.f.bases.append(RawBase(sid, n, q or None))
        self.stack.append((sid, qual))
        for stmt in node.body:
            self.visit(stmt)
        self.stack.pop()

    def visit_FunctionDef(self, node):
        for d in node.decorator_list + node.args.defaults + node.args.kw_defaults:
            if d is not None:
                self.visit(d)
        sid, qual = self._def(node, "function")
        self.stack.append((sid, qual))
        if MESH_NAME.search(node.name):
            self._mark("mesh", node.lineno, f"{node.name}（名前から）")
        elif DISC_NAME.search(node.name):
            self._mark("discretize", node.lineno, f"{node.name}（名前から）")
        for stmt in node.body:
            self.visit(stmt)
        self.stack.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def _loop(self, node, exit_scan):
        ok, thr = _is_tolerance_test(node.test) if isinstance(node, ast.While) else (False, None)
        if ok:
            self._mark("convergence", node.lineno, _short(node.test), threshold=thr, loop_line=node.lineno)
        for st in _walk_no_nested_loops(node):
            if isinstance(st, ast.If) and _has_break(st.body):
                ok, thr = _is_tolerance_test(st.test)
                if ok:
                    self._mark("convergence", st.lineno, _short(st.test), threshold=thr, loop_line=node.lineno)
        self.generic_visit(node)

    def visit_While(self, node):
        self._loop(node, True)

    def visit_For(self, node):
        self._loop(node, True)

    def visit_Assign(self, node):
        for t in node.targets:
            if isinstance(t, ast.Subscript) and isinstance(t.value, ast.Name) and MATRIX_VAR.match(t.value.id) and self.stack:
                self._mark("discretize", node.lineno, f"{_short(t, 30)} を組み立てる")
        self.generic_visit(node)

    def visit_Subscript(self, node):
        # 戻り値の dict を別の関数が out["key"] と読む箇所（インターフェース図の「誰が使うか」）
        if self.stack and isinstance(node.ctx, ast.Load) and isinstance(node.slice, ast.Constant) \
                and isinstance(node.slice.value, str):
            self.f.key_reads.append((self.stack[-1][0], node.slice.value, node.lineno))
        self.generic_visit(node)

    def visit_Import(self, node):
        for a in node.names:
            self.f.import_specs.append(a.name)
            # import a.b → 名前 a で a.b を束ねる（a.b.f() は修飾 "a.b" で引く）
            self.f.imports.append(RawImport(a.name, alias=a.asname or a.name, line=node.lineno))

    def visit_ImportFrom(self, node):
        names = [(a.name, a.asname or a.name) for a in node.names]
        if not node.level and node.module:
            self.f.import_specs.append(node.module)
        self.f.imports.append(RawImport(node.module or "", names, level=node.level, line=node.lineno))

    def visit_Call(self, node):
        name = _dotted(node.func)
        if name:
            q, _, n = name.rpartition(".")
            self.f.calls.append(RawCall(self._owner(), n, q or None, node.lineno))
            if n in SOLVE_LAST and q and SOLVE_QUAL.search(q):
                self._mark("solve", node.lineno, f"{name}（{'反復法 / iterative' if n in ITERATIVE else '直接法 / direct'}）")
        self.generic_visit(node)


def _calls_in(stmt) -> list[tuple[str, str | None]]:
    out = []
    for x in ast.walk(stmt):
        if isinstance(x, ast.Call) and (name := _dotted(x.func)):
            q, _, n = name.rpartition(".")
            out.append((n, q or None))
    return out


def _skeleton(stmts) -> list:
    """制御の骨組み。関数呼び出しのある文は Step、for/while は Loop、if は Decision。中身の無い枝は捨てる。"""
    out = []
    for st in stmts:
        if isinstance(st, (ast.For, ast.AsyncFor, ast.While)):
            body = [b for b in st.body if not (isinstance(b, ast.If) and _has_break(b.body) and not _calls_in(b))]
            exit_if = next((b for b in st.body if isinstance(b, ast.If) and _has_break(b.body)), None)
            label = (f"for {_short(st.target, 20)} in {_short(st.iter, 28)}" if not isinstance(st, ast.While)
                     else f"while {_short(st.test, 32)}")
            inner = _skeleton(body)
            if inner or exit_if is not None:
                out.append(Loop(st.lineno, label, inner, _short(exit_if.test, 40) if exit_if else None,
                                exit_if.lineno if exit_if else None))
        elif isinstance(st, ast.If):
            yes, no = _skeleton(st.body), _skeleton(st.orelse)
            if yes or no:
                out.append(Decision(st.lineno, _short(st.test, 40), yes, no))
        elif isinstance(st, (ast.With, ast.AsyncWith)):
            out.extend(_skeleton(st.body))
        elif isinstance(st, ast.Try):
            out.extend(_skeleton(st.body))
        elif isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        elif (raw := _calls_in(st)):
            out.append(Step(st.lineno, raw=raw, text=_short(st, 50), end_line=getattr(st, "end_lineno", None)))
    return out


ROS_CALLS = {"create_publisher": "pub", "create_subscription": "sub", "create_timer": "timer",
             "declare_parameter": "param", "create_service": "service", "create_client": "client"}


def _ros_facts(tree, module) -> list:
    """ROS2（rclpy）のノード: 発行・購読するトピック、タイマの周期、パラメータ。引数が文字列・数値で書かれている分だけ。"""
    out = []
    for cls in [n for n in ast.walk(tree) if isinstance(n, ast.ClassDef)]:
        name = None
        for c in ast.walk(cls):
            if isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute) and c.func.attr == "__init__" \
                    and c.args and isinstance(c.args[0], ast.Constant) and isinstance(c.args[0].value, str):
                name = c.args[0].value                       # super().__init__('node_name')
        for c in ast.walk(cls):
            if not (isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute) and c.func.attr in ROS_CALLS):
                continue
            kind = ROS_CALLS[c.func.attr]
            consts = [a.value for a in c.args if isinstance(a, ast.Constant)]
            item = {"kind": kind, "class": f"{module}#{cls.name}", "node": name or cls.name, "line": c.lineno}
            if kind in ("pub", "sub", "service", "client"):
                item["msg"] = ast.unparse(c.args[0]) if c.args else None
                item["topic"] = next((v for v in consts if isinstance(v, str)), None)
            elif kind == "timer":
                item["period_s"] = next((v for v in consts if isinstance(v, (int, float))), None)
                item["callback"] = ast.unparse(c.args[1]) if len(c.args) > 1 else None
            elif kind == "param":
                item["name"] = next((v for v in consts if isinstance(v, str)), None)
                item["default"] = ast.unparse(c.args[1]) if len(c.args) > 1 else None
            out.append(item)
    return out


def _find_def(tree, qualname):
    node = tree
    for p in qualname.split("."):
        node = next((n for n in getattr(node, "body", []) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
                     and n.name == p), None)
        if node is None:
            return None
    return node


def _interface(fn) -> dict:
    a = fn.args
    pos = a.posonlyargs + a.args
    defaults = [None] * (len(pos) - len(a.defaults)) + list(a.defaults)
    params = []
    for arg, d in list(zip(pos, defaults)) + list(zip(a.kwonlyargs, a.kw_defaults)):
        if arg.arg in ("self", "cls"):
            continue
        params.append({"name": arg.arg, "default": ast.unparse(d) if d is not None else None,
                       "annotation": ast.unparse(arg.annotation) if arg.annotation is not None else None,
                       "line": arg.lineno})
    kwvar = a.kwarg.arg if a.kwarg else None
    forwards = []
    if kwvar:
        for c in ast.walk(fn):
            if isinstance(c, ast.Call) and any(k.arg is None and isinstance(k.value, ast.Name) and k.value.id == kwvar
                                               for k in c.keywords):
                # 呼び出しで明示して渡している引数（位置の数と名前）は「先へ渡す」から外す
                forwards.append((c.lineno, kwvar, len(c.args), [k.arg for k in c.keywords if k.arg]))
    # 戻り値: dict(...) / {...} のキーと、その値の配列の形（np.zeros((3, 7)) なら "(3, 7)"）
    shapes = {}
    for st in ast.walk(fn):
        if isinstance(st, ast.Assign) and isinstance(st.value, ast.Call) and st.value.args:
            fname = _dotted(st.value.func) or ""
            if fname.rsplit(".", 1)[-1] in ("zeros", "ones", "empty", "full"):
                for t in st.targets:
                    names = [t] if isinstance(t, ast.Name) else (t.elts if isinstance(t, ast.Tuple) else [])
                    for nm in names:
                        if isinstance(nm, ast.Name):
                            sh = ast.unparse(st.value.args[0])
                            shapes[nm.id] = sh if sh.startswith("(") else f"({sh},)"
    keys, via, rline = [], [], None
    for st in ast.walk(fn):
        if isinstance(st, ast.Return) and st.value is not None:
            rline = st.lineno
            v = st.value
            if isinstance(v, ast.Call) and _dotted(v.func) == "dict":
                for k in v.keywords:
                    if k.arg:
                        keys.append({"name": k.arg, "line": st.lineno,
                                     "shape": shapes.get(k.value.id) if isinstance(k.value, ast.Name) else None})
            elif isinstance(v, ast.Dict):
                for k, val in zip(v.keys, v.values):
                    if isinstance(k, ast.Constant):
                        keys.append({"name": str(k.value), "line": st.lineno,
                                     "shape": shapes.get(val.id) if isinstance(val, ast.Name) else None})
            elif isinstance(v, ast.Name):                   # out = f(...); out.update(k=...); return out
                for a2 in ast.walk(fn):
                    if isinstance(a2, ast.Assign) and any(isinstance(t, ast.Name) and t.id == v.id for t in a2.targets) \
                            and isinstance(a2.value, ast.Call):
                        via.append((a2.lineno, v.id))
                    if isinstance(a2, ast.Call) and _dotted(a2.func) == f"{v.id}.update":
                        keys += [{"name": k.arg, "line": a2.lineno, "shape": None} for k in a2.keywords if k.arg]
            elif isinstance(v, ast.Call):
                via.append((st.lineno, None))
    return {"params": params, "forwards": forwards, "returns": {"keys": keys, "via": via, "line": rline},
            "doc": first_line(ast.get_docstring(fn))}


class PythonAdapter:
    lang = "python"
    exts = (".py",)
    self_names = ("self", "cls")
    global_names = False
    constructor = "__init__"

    def available(self):
        return True, ""

    def scan(self, path: Path, rel: str, module: str) -> FileIR:
        tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"), filename=rel)
        f = FileIR(module, rel, self.lang, first_line(ast.get_docstring(tree)))
        _Walker(f).visit(tree)
        consts = {t.id: ast.unparse(st.value) for st in tree.body if isinstance(st, ast.Assign)
                  and isinstance(st.value, ast.Constant) for t in st.targets if isinstance(t, ast.Name)}
        f.constants = {t.id: (ast.unparse(st.value), st.lineno) for st in tree.body if isinstance(st, ast.Assign)
                       and isinstance(st.value, ast.Constant) for t in st.targets
                       if isinstance(t, ast.Name) and t.id.isupper()}
        f.ros = _ros_facts(tree, module)
        for m in f.markers:
            if m.threshold in consts:
                m.threshold = f"{m.threshold} = {consts[m.threshold]}"
        return f

    def skeleton(self, path: Path, qualname: str) -> list | None:
        tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
        node, parts = tree, qualname.split(".")
        for p in parts:
            node = next((n for n in getattr(node, "body", []) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
                         and n.name == p), None)
            if node is None:
                return None
        return _skeleton(node.body)

    def extent(self, path: Path, qualname: str) -> tuple[int, int] | None:
        """関数・クラスの (最初の行（デコレータを含む）, 最後の行)。"""
        fn = _find_def(ast.parse(path.read_text(encoding="utf-8", errors="replace")), qualname)
        if fn is None:
            return None
        return min([fn.lineno] + [d.lineno for d in fn.decorator_list]), fn.end_lineno

    def interface(self, path: Path, qualname: str) -> dict | None:
        tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
        fn = _find_def(tree, qualname)
        return _interface(fn) if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)) else None

    def resolve_import(self, imp: RawImport, f: FileIR, index: Index) -> str | None:
        here = f.path.split("/")[:-1]
        if imp.level:
            base = here[: len(here) - (imp.level - 1)] if imp.level > 1 else here
            cands = [base + (imp.spec.split(".") if imp.spec else [])]
        else:
            parts = imp.spec.split(".")
            # ルート名（パッケージ名）から書かれた絶対 import と、ルート直下からの import の両方を試す
            cands = [parts, parts[1:]] if len(parts) > 1 else [parts]
            root = f.path.split("/")[0]
            cands = [[root] + c if c and c[0] != root else c for c in cands]
        for c in cands:
            p = "/".join(c)
            for cand in (f"{p}.py", f"{p}/__init__.py"):
                if cand in index.by_path:
                    return index.by_path[cand]
        return None
