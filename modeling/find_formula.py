#!/usr/bin/env python3
"""find_formula — 表（CSV）から、短い式の候補を探して確かめる。

  python3 find_formula.py <設定.json> [--out <フォルダ>] [--seeds 0,1,2] [--quick] [--reuse] [--no-install]

流れ（1 回の実行で全部する）:
  1. 表を「式を決める行」「除いておく行（式を選ぶ）」「最終評価の行（test）」「範囲の外の行（参考）」に分ける
     test の行は探索にも式選びにも使わず、式を採った後に 1 回だけ採点する（汎化性能の評価）
  2. 乱数の種を変えて式を探す（探索は PySR。種ごとに別のプロセスで、同じ種なら同じ結果になる設定）
  3. 候補を、使わなかった行で採点する（R²・最大差）
  4. 除いた行の精度の基準を満たし、いちばん良い式の誤差の near_best 倍以内の中で、いちばん短い式を採る
     （基準を満たす式を見つけた種が少なければ採らない）
     同じ形が何個の種で出たか・種ごとの合格式どうしの差も記録する（形をどこまで信じてよいかの目安）
  5. 候補の表（candidates.csv）・採った式の記録（picked.json）・レポート（report.md）・図（parity.png）を書く

物理の式が既にあるとき（設定の blocks・backbone。考え方は HyMech: Rossi ほか, Comput. Chem. Eng. 210 (2026) 109634）:
  ・blocks = 物理の式を項ごとに分けた部品。値を列にして探索の候補に足す（使うか捨てるかは探索が決める）
  ・backbone = 今の物理の式。除いた行での精度と「どの入力のどこでずれるか」をレポートに出す（ずれの診断）
  ・採った式の定数を決め直し、95 % の幅を出す（幅が広い定数 = データで決まっていない）

設定の形は README.md。探索の中身を差し替えたいとき（テストなど）は run(cfg, search=関数) を使う。
PySR が無ければ、使うときにだけ pip で入れる（約 2.3GB・初回 約 5 分。--no-install で止める）。
"""
import argparse
import csv
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import sysconfig
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path


# ── 部品を入れる（使うときにだけ） ──
VENV = Path.home() / '.cache/tazuna/formula'


def os_managed():
    """pip install を断る Python か（PEP 668 の印がある・仮想環境でない）"""
    return sys.prefix == sys.base_prefix and (Path(sysconfig.get_path('stdlib')) / 'EXTERNALLY-MANAGED').exists()


def add_parts():
    """PySR（numpy も付いてくる）を入れる。"""
    print('PySR を入れます（約 2.3GB。初回の実行で Julia と探索エンジンを落とすので約 5 分かかります）…', flush=True)
    if not os_managed():
        subprocess.check_call([sys.executable, '-m', 'pip', 'install', '-q', 'pysr'])
        return
    # OS が管理する Python は pip を断る → 専用の入れ場所を作り、同じ命令をそこで動かし直す
    py = VENV / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if not py.exists():
        try:
            subprocess.check_call([sys.executable, '-m', 'venv', str(VENV)])
        except subprocess.CalledProcessError:
            shutil.rmtree(VENV, ignore_errors=True)
            raise SystemExit('✗ この Python は部品を足せない（OS が管理している）。Ubuntu・Debian なら sudo apt install python3-venv を 1 回回してから、もう一度')
    subprocess.check_call([str(py), '-m', 'pip', 'install', '-q', 'pysr'])
    raise SystemExit(subprocess.call([str(py), str(Path(__file__).resolve()), *sys.argv[1:]]))


try:
    import numpy as np
except ImportError:
    if __name__ != '__main__' or '--no-install' in sys.argv:
        raise SystemExit('✗ numpy が入っていない。入れるには: python3 -m pip install numpy')
    add_parts()
    import numpy as np

DEFAULTS = {
    'operators': {'binary': ['+', '-', '*', '/'], 'unary': ['exp', 'sqrt', 'square']},
    'maxsize': 20,
    'niterations': 100,
    'seeds': [0, 1, 2],
    'criteria': {'r2': 0.95, 'maxrel': 0.10, 'min_seeds': 2, 'near_best': 2.0, 'rmse_floor': 0.01, 'edge': 0.10, 'edge_blowup': 10.0},
    'poly_degree': 3,
}


# ── 表の読み込みと分け方 ──
def read_table(path):
    with open(path, newline='', encoding='utf-8-sig') as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise SystemExit(f'✗ 表が空: {path}')
    return rows


def _match(row, rule):
    """rule = {"column": 列, "values": [値…]} か {"column": 列, "min": 下限, "max": 上限}。"""
    if not rule:
        return False
    v = row[rule['column']]
    if 'values' in rule:
        return v in [str(x) for x in rule['values']] or _num(v) in [x for x in rule['values'] if isinstance(x, (int, float))]
    x = _num(v)
    return (rule.get('min', -math.inf) <= x <= rule.get('max', math.inf))


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return math.nan


def split(rows, cfg):
    """行を fit（式を決める）・holdout（除いておく・式を選ぶ＝検証用）・test（最終評価用・選びに使わない）・
    outside（範囲の外・参考）に分ける。"""
    out = {'fit': [], 'holdout': [], 'test': [], 'outside': []}
    for r in rows:
        if _match(r, cfg.get('outside')):
            out['outside'].append(r)
        elif _match(r, cfg.get('test')):
            out['test'].append(r)
        elif _match(r, cfg.get('holdout')):
            out['holdout'].append(r)
        else:
            out['fit'].append(r)
    if not out['holdout']:
        raise SystemExit('✗ 除いておく行（holdout）が 0 行。使わなかった条件で確かめないと、式を採れない')
    if len(out['fit']) < 2 * max(1, len(cfg['inputs'])) + 4:
        raise SystemExit(f"✗ 式を決める行が {len(out['fit'])} 行しかない。点を増やすか、入力の量を減らす")
    return out


def xy(rows, cfg):
    X = np.array([[_num(r[c]) for c in cfg['inputs']] for r in rows], dtype=float).reshape(len(rows), len(cfg['inputs']))
    y = np.array([_num(r[cfg['target']]) for r in rows], dtype=float)
    return X, y


# ── 物理の式の部品（blocks）と骨格（backbone） ──
def block_exprs(cfg):
    """部品の式（入力の量だけで書いた sympy の式）。名前 → 式。前に書いた部品は後の部品の中で使える。"""
    sp = _sympy()
    loc = {n: sp.Symbol(n) for n in cfg['inputs']}
    out = {}
    for name, text in (cfg.get('blocks') or {}).items():
        if name in loc:
            raise SystemExit(f'✗ 部品の名前 {name} が入力の量か他の部品と重なっている')
        e = sp.sympify(text, locals={**loc, **out})
        extra = e.free_symbols - set(loc.values())
        if extra:
            raise SystemExit(f"✗ 部品 {name} が入力の量に無い量を使っている: {', '.join(sorted(map(str, extra)))}（inputs に足す）")
        out[name] = e
    return out


def search_names(cfg):
    """探索に渡す列の名前（入力の量 ＋ 部品）。"""
    return list(cfg['inputs']) + list((cfg.get('blocks') or {}).keys())


def with_blocks(X, cfg):
    """入力の量の行列に、部品の値の列を足す。"""
    be = block_exprs(cfg)
    if not be:
        return X
    sp = _sympy()
    syms = [sp.Symbol(n) for n in cfg['inputs']]
    cols = []
    for name, e in be.items():
        with np.errstate(all='ignore'):
            v = np.broadcast_to(np.asarray(sp.lambdify(syms, e, 'numpy')(*[X[:, i] for i in range(X.shape[1])]), dtype=float), (X.shape[0],))
        if not np.isfinite(v).all():
            raise SystemExit(f'✗ 部品 {name} の値が、表の行のどこかで数にならない（0 で割る・負の平方根など）')
        cols.append(v)
    return np.column_stack([X, *cols])


def expand(expr, cfg):
    """部品の名前を、部品の式（入力の量だけの式）に置き換える。"""
    be = block_exprs(cfg)
    sp = _sympy()
    return expr.xreplace({sp.Symbol(n): e for n, e in be.items()}) if be else expr


def diagnose(parts, cfg, bins=4):
    """骨格の式（backbone）の精度と、どの入力のどこでずれるか。
    入力ごとに行を値の順に bins 個に分け、区間ごとの「表の値 − 骨格」の平均と最大（表の最大値に対する割合）を出す。
    区間の間で平均の差が大きい入力 = ずれがその量に沿って変わっている = 直す項の手がかり。"""
    if not cfg.get('backbone'):
        return None
    _, f = compile_eq(cfg['backbone'], cfg['inputs'], cfg)
    out = {'equation': cfg['backbone'], **{k: score(y, f(X)) for k, (X, y) in parts.items() if len(y)}}
    X, y = parts['fit']
    res = (y - f(X)) / (float(np.max(np.abs(y))) or 1e-300)
    by = []
    for i, n in enumerate(cfg['inputs']):
        order = np.argsort(X[:, i], kind='stable')
        rows = []
        for ch in np.array_split(order, min(bins, len(order))):
            if len(ch):
                rows.append({'lo': float(X[ch, i].min()), 'hi': float(X[ch, i].max()), 'mean': float(res[ch].mean()), 'max': float(np.max(np.abs(res[ch])))})
        by.append({'input': n, 'swing': float(max(r['mean'] for r in rows) - min(r['mean'] for r in rows)), 'bins': rows})
    out['by_input'] = sorted(by, key=lambda b: -b['swing'])
    return out


def refit_constants(best, parts, cfg, samples=500):
    """採った式の定数を、式を決めた行で決め直し、95 % の幅を出す（形と定数を分けて確かめる）。
    幅が値に比べて広い定数は、データで決まっていない。SciPy が無ければ何もしない（None）。"""
    try:
        from scipy.optimize import curve_fit
    except ImportError:
        return None
    sp = _sympy()
    expr = sp.sympify(best['equation'], locals={n: sp.Symbol(n) for n in search_names(cfg)})
    consts = sorted(expr.atoms(sp.Float), key=str)
    if not consts:
        return {'constants': [], 'note': '定数が無い式'}
    ps = [sp.Symbol(f'_p{i}') for i in range(len(consts))]
    ex = expand(expr.xreplace(dict(zip(consts, ps))), cfg)
    syms = [sp.Symbol(n) for n in cfg['inputs']]
    g = sp.lambdify(syms + ps, ex, 'numpy')
    X, y = parts['fit']

    def model(Xt, *p):
        with np.errstate(all='ignore'):
            return np.broadcast_to(np.asarray(g(*Xt, *p), dtype=float), (Xt.shape[1],)).copy()
    p0 = [float(c) for c in consts]
    try:
        popt, pcov = curve_fit(model, X.T, y, p0=p0, maxfev=20000)
    except Exception as ex_:   # 決め直しが収束しない = 形が定数を決めきれていない（論文でも診断の印として使う）
        return {'constants': [], 'note': f'定数の決め直しが収束しなかった（{str(ex_)[:60]}）'}
    sd = np.sqrt(np.clip(np.diag(pcov), 0, None)) if np.isfinite(pcov).all() else np.full(len(popt), math.inf)
    rec = {'constants': [{'picked': a, 'refit': float(b), 'lo': float(b - 1.96 * s), 'hi': float(b + 1.96 * s),
                          'rel_width': (float(2 * 1.96 * s / abs(b)) if b else math.inf)} for a, b, s in zip(p0, popt, sd)]}
    if np.isfinite(pcov).all():   # 定数の幅が、除いた行の式の値にどれだけ響くか（定数を幅の中で振った 95 % の帯の幅）
        Xh, yh = parts['holdout']
        P = np.random.default_rng(0).multivariate_normal(popt, pcov, samples)
        V = np.array([model(Xh.T, *p) for p in P])
        V = V[np.isfinite(V).all(1)]
        if len(V) >= 20:
            band = np.quantile(V, 0.975, 0) - np.quantile(V, 0.025, 0)
            rec['band_holdout'] = float(np.max(band) / (float(np.max(np.abs(yh))) or 1e-300))
        rec['refit_holdout'] = score(yh, model(Xh.T, *popt))
    return rec


# ── 式の評価・採点・形 ──
def _sympy():
    import sympy
    return sympy


def compile_eq(equation, names, cfg=None):
    """式の文字列（sympy で読める形）を numpy の関数にする。返す式は書かれたまま（部品の名前が残る）で、
    関数は入力の量（names）だけから計算する（cfg に部品があれば、部品の式に置き換えてから計算する）。"""
    sp = _sympy()
    syms = [sp.Symbol(n) for n in names]
    loc = {n: s for n, s in zip(names, syms)}
    if cfg and cfg.get('blocks'):
        loc.update({n: sp.Symbol(n) for n in cfg['blocks']})
    expr = sp.sympify(equation, locals=loc)
    # 定数は有効 6 桁に丸める。記録に残す式そのものを採点するため（丸める前の式で採点しない）
    expr = expr.xreplace({a: sp.Float(a, 6) for a in expr.atoms(sp.Float)})
    f = sp.lambdify(syms, expand(expr, cfg) if cfg else expr, 'numpy')

    def call(X):
        with np.errstate(all='ignore'):
            v = f(*[X[:, i] for i in range(X.shape[1])])
        return np.broadcast_to(np.asarray(v, dtype=float), (X.shape[0],)).copy()
    return expr, call


def form_of(expr):
    """定数を全部 c に置き換えた「式の形」。定数の値だけが違う式は同じ形になる。"""
    sp = _sympy()
    c = sp.Symbol('c')
    # 0.5 乗・2 乗などの指数は形の一部なので残す。それ以外の小数は c にする
    def rep(e):
        if e.is_Float:
            return c
        if e.is_Pow:
            return sp.Pow(rep(e.base), e.exp if e.exp.is_Rational else rep(e.exp), evaluate=False)
        if e.args:
            return e.func(*[rep(a) for a in e.args], evaluate=False)
        return e
    return str(rep(expr))


def n_constants(expr):
    return sum(1 for a in _sympy().preorder_traversal(expr) if a.is_Float)


def score(y, p):
    if len(y) == 0:
        return None
    ok = np.isfinite(p)
    if not ok.all():
        return {'r2': -math.inf if len(y) >= 3 else None, 'rmse': math.inf, 'maxrel': math.inf}
    ss = float(((y - y.mean()) ** 2).sum()) or 1e-300
    # 1〜2 行では R² に意味が無い（分母がほぼ 0 になり −1e299 のような値が出る）。差だけで見る
    return {'r2': (1 - float(((y - p) ** 2).sum()) / ss) if len(y) >= 3 else None, 'rmse': float(np.sqrt(((y - p) ** 2).mean())),
            'maxrel': float(np.max(np.abs(y - p)) / (np.max(np.abs(y)) or 1e-300))}


def poly_baseline(parts, cfg):
    """比較: 全部の入力の多項式（最小二乗）。項の数と各部分の精度を返す。"""
    from itertools import combinations_with_replacement
    deg = cfg['poly_degree']
    n = len(cfg['inputs'])
    terms = [t for d in range(deg + 1) for t in combinations_with_replacement(range(n), d)]

    def feats(X):
        return np.column_stack([np.prod(X[:, list(t)], axis=1) if t else np.ones(len(X)) for t in terms])
    Xf, yf = parts['fit']
    coef, *_ = np.linalg.lstsq(feats(Xf), yf, rcond=None)
    return {'terms': len(terms), 'degree': deg, **{k: score(y, feats(X) @ coef) for k, (X, y) in parts.items() if len(y)}}


# ── 探索（PySR） ──
def ensure_pysr(install=True):
    try:
        import pysr  # noqa: F401
        return
    except ImportError:
        if not install:
            raise SystemExit('✗ PySR が入っていない。入れるには: python3 -m pip install pysr（約 2.3GB・初回の実行で Julia を落とすので約 5 分）')
    add_parts()


def pysr_search(args):
    """1 つの種で探索する。別プロセスで呼ぶ（種ごとに同じ結果になるよう、直列・決定的な設定）。"""
    X, y, names, seed, cfg = args
    from pysr import PySRRegressor
    una = list(cfg['operators'].get('unary', []))
    nest = {u: {v: 0 for v in una if v in ('exp', 'sqrt', 'square', 'log')} for u in una if u in ('exp', 'sqrt', 'square', 'log')}
    m = PySRRegressor(niterations=cfg['niterations'], maxsize=cfg['maxsize'],
                      binary_operators=list(cfg['operators']['binary']), unary_operators=una,
                      nested_constraints=nest or None, model_selection='best',
                      deterministic=True, parallelism='serial', random_state=int(seed),
                      progress=False, verbosity=0, temp_equation_file=True)
    m.fit(X, y, variable_names=list(names))
    return [{'seed': int(seed), 'complexity': int(r.complexity), 'equation': str(r.sympy_format)} for _, r in m.equations_.iterrows()]


def search_all(X, y, cfg, install=True):
    ensure_pysr(install)
    jobs = [(with_blocks(X, cfg), y, search_names(cfg), s, cfg) for s in cfg['seeds']]
    import multiprocessing as mp
    with ProcessPoolExecutor(max_workers=min(len(jobs), os.cpu_count() or 1), mp_context=mp.get_context('spawn')) as ex:
        return [e for res in ex.map(pysr_search, jobs) for e in res]


# ── 採点と選び方 ──
def near_samples(Xf, widen, n=4000, seed=0):
    """式を決めた行のまわりの点（各行の入力を、範囲の幅 × widen まで独立にずらす）。
    入力どうしがつながっている表（例: 同じ周波数を 2 通りに無次元化した列）で、ありえない組み合わせを作らないよう、
    箱の中を一様には振らない。正だけ・負だけの量は 0 をまたがせない（またぐと 1/x の式を全部落としてしまう）。"""
    lo, hi = Xf.min(0), Xf.max(0)
    w = hi - lo
    lo2 = np.where(lo > 0, np.maximum(lo - widen * w, lo / (1 + widen)), lo - widen * w)
    hi2 = np.where(hi < 0, np.minimum(hi + widen * w, hi / (1 + widen)), hi + widen * w)
    r = np.random.default_rng(seed)
    P = Xf[r.integers(0, len(Xf), n)] + (2 * r.random((n, Xf.shape[1])) - 1) * widen * w
    return np.clip(P, lo2, hi2)


def zero_denominator(expr, names, P):
    """式の中の分母（負のべき乗の底）が、点 P の中で符号を変えるか。変えるなら、その間に分母が 0 になる所がある。
    幅の狭い飛びは、点を振って値を見るだけでは見逃すので、分母そのものを調べる。"""
    sp = _sympy()
    syms = [sp.Symbol(n) for n in names]
    for sub in sp.preorder_traversal(expr):
        if sub.is_Pow and sub.exp.is_negative and sub.base.free_symbols:
            with np.errstate(all='ignore'):
                b = np.broadcast_to(np.asarray(sp.lambdify(syms, sub.base, 'numpy')(*[P[:, i] for i in range(P.shape[1])]), dtype=float), (P.shape[0],))
            b = b[np.isfinite(b)]
            if len(b) and b.min() <= 0 <= b.max():
                return True
    return False


def evaluate(found, parts, cfg):
    cands = []
    cr = cfg['criteria']
    yscale = float(np.max(np.abs(parts['fit'][1]))) or 1e-300
    edge = near_samples(parts['fit'][0], cr['edge']) if cr.get('edge') else None
    for e in found:
        try:
            expr, f = compile_eq(e['equation'], cfg['inputs'], cfg)
        except Exception as ex:  # 読めない式は候補にしない（理由は残す）
            cands.append({**e, 'error': str(ex)[:80]})
            continue
        c = {**e, 'equation': str(expr), 'form': form_of(expr), 'constants': n_constants(expr)}
        if cfg.get('blocks'):   # どの部品が残ったか・部品だけでできた式か（＝物理の式の組み直し）
            names = {str(s) for s in expr.free_symbols}
            c['blocks_used'] = [b for b in cfg['blocks'] if b in names]
            c['blocks_only'] = bool(c['blocks_used']) and names <= set(cfg['blocks']) and c['constants'] == 0
            c['equation_expanded'] = str(expand(expr, cfg))
        for k, (X, y) in parts.items():
            c[k] = score(y, f(X)) if len(y) else None
        if edge is not None:   # 範囲のすぐ外で値が飛ぶ式（分母が 0 になる所がすぐ外にある等）を見分ける
            v = f(edge)
            c['edge_ok'] = bool(np.isfinite(v).all() and np.max(np.abs(v)) <= cr['edge_blowup'] * yscale and not zero_denominator(expand(expr, cfg), cfg['inputs'], edge))
        cands.append(c)
    good = [c for c in cands if 'form' in c]
    seeds_of = {}
    for c in good:
        seeds_of.setdefault(c['form'], set()).add(c['seed'])
    for c in good:
        c['seeds_same_form'] = len(seeds_of[c['form']])
    return cands


def pick(cands, cfg, yscale=0.0):
    """除いた行の精度を満たす中でいちばん短い式を採る。精度を満たす式を見つけた種が min_seeds 未満なら採らない。"""
    cr = cfg['criteria']
    good = [c for c in cands if 'form' in c and c['holdout']]
    acc = [c for c in good if (c['holdout']['r2'] is None or c['holdout']['r2'] >= cr['r2']) and c['holdout']['maxrel'] <= cr['maxrel']]
    wild = [c for c in acc if c.get('edge_ok') is False]
    acc = [c for c in acc if c.get('edge_ok') is not False]
    if wild and not acc:
        return None, f"精度を満たす式は {len(wild)} 個あるが、どれも範囲のすぐ外で値が飛ぶ（分母が 0 になる所が近い。演算から割り算を減らす・入力の量を見直す）", acc
    if not acc:
        return None, '除いた行の精度を満たす式が無い（入力の量が足りない・点が足りない・演算が合っていない）', acc
    seeds = {c['seed'] for c in acc}
    if len(seeds) < cr['min_seeds']:
        return None, f"精度を満たす式を見つけた種が {len(seeds)}/{len(cfg['seeds'])}（探索が安定しない。探索を長くする・入力の量を絞る・演算を減らす）", acc
    # 基準ぎりぎりの粗い式を採らないよう、合格の中でいちばん良い式の誤差の near_best 倍以内に絞ってから短さで選ぶ
    # 除いた行が少ないと、いちばん良い式の誤差がほぼ 0 になり、短い式が全部落ちる。誤差の下限（表の最大値 × rmse_floor）を置く
    floor = max(min(c['holdout']['rmse'] for c in acc), cr.get('rmse_floor', 0) * yscale) * cr.get('near_best', math.inf)
    near = [c for c in acc if c['holdout']['rmse'] <= floor] or acc
    best = min(near, key=lambda c: (c['complexity'], c['holdout']['rmse'], -c['seeds_same_form']))
    why = f"除いた行の精度を満たし、いちばん良い式の誤差の {cr.get('near_best', '∞')} 倍以内で、いちばん短い式"
    if wild:
        why += f"（範囲のすぐ外で値が飛ぶ式 {len(wild)} 個は外した）"
    return best, why, acc


def agreement(acc, parts, cfg):
    """種ごとの「合格した中でいちばん短い式」どうしが、どれだけ違う値を出すか（最大の開き ÷ 表の最大値）。
    範囲の外でこの開きが大きければ、外では式を信じない。"""
    per = {}
    for c in sorted(acc, key=lambda c: (c['complexity'], c['holdout']['rmse'])):
        per.setdefault(c['seed'], c)
    if len(per) < 2:
        return None
    out = {'seeds': len(per)}
    for k in ('holdout', 'outside'):
        X, y = parts[k]
        if not len(y):
            continue
        P = np.array([compile_eq(c['equation'], cfg['inputs'], cfg)[1](X) for c in per.values()])
        out[k] = float(np.max(P.max(0) - P.min(0)) / (np.max(np.abs(y)) or 1e-300))
    return out


def holdout_notes(sp, cfg):
    """除いておく行の取り方の注意。除いた行の中で 1 つの値しか取らない入力があると、その入力を使わない式でも合格してしまう。"""
    notes = []
    for n in cfg['inputs']:
        if len({r[n] for r in sp['holdout']}) < 2 <= len({r[n] for r in sp['fit']}):
            notes.append(f"除いておく行の中で {n} が 1 つの値しか取らない。{n} を使わない式でも合格する。{n} が 2 つ以上の値を取るように除く行を選ぶ")
    if len(sp['holdout']) < 5:
        notes.append(f"除いておく行が {len(sp['holdout'])} 行だけ。合格の判定が甘くなる（5 行以上を目安に）")
    if not sp.get('test'):
        notes.append("最終評価の行（test）が無い。除いておいた行は式選びに使ったので、その精度は汎化性能の評価にならない。条件ごとに test を分ける")
    elif len(sp['test']) < 5:
        notes.append(f"最終評価の行（test）が {len(sp['test'])} 行だけ。汎化性能の見積もりがぶれる（5 行以上を目安に）")
    return notes


def spread_of_forms(acc, parts, cfg, widen=0.3, top=5):
    """合格した式（形ごとに 1 つ）どうしが、入力の範囲の中と少し外（幅の widen 倍）でどれだけ違う値を出すか。
    開きが大きい所 = 式がまだ決まっていない所 = 点を足す候補。"""
    per = {}
    for c in sorted(acc, key=lambda c: c['holdout']['rmse']):
        per.setdefault(c['form'], c)
    if len(per) < 2:
        return None
    Xf, yf = parts['fit']
    ys = float(np.max(np.abs(yf))) or 1e-300
    fs = [compile_eq(c['equation'], cfg['inputs'], cfg)[1] for c in per.values()]
    out = {'forms': len(per), 'widen': widen}
    for k, w in (('inside', 0.03), ('outside', widen)):
        P = near_samples(Xf, w, n=2000, seed=1)
        V = np.array([f(P) for f in fs])
        V[~np.isfinite(V)] = np.nan
        d = (np.nanmax(V, 0) - np.nanmin(V, 0)) / ys
        d = np.where(np.isnan(V).any(0), np.inf, d)
        order, wd = [], (Xf.max(0) - Xf.min(0)) + 1e-300
        for i in np.argsort(-d):   # 近い点ばかり並べない（どの入力も幅の 10 % 以内の点は 1 つにまとめる）
            if all(np.max(np.abs(P[i] - P[j]) / wd) > 0.10 for j in order):
                order.append(i)
            if len(order) >= top:
                break
        out[k] = {'median': float(np.median(d)), 'p95': float(np.quantile(d, 0.95)),
                  'largest': [{'spread': float(d[i]), **{n: float(P[i, j]) for j, n in enumerate(cfg['inputs'])}} for i in order]}
    return out


# ── 出力 ──
def fmt(s):
    if not s:
        return '—'
    return (f"R² {s['r2']:.3f}・" if s['r2'] is not None else '') + f"最大差 {100 * s['maxrel']:.0f}%"


def write_outputs(out, cfg, parts, cands, best, why, base, secs, table_path, agree=None, notes=(), spread=None, diag=None, refit=None):
    out.mkdir(parents=True, exist_ok=True)
    good = sorted([c for c in cands if 'form' in c], key=lambda c: (c['complexity'], c['seed']))
    with open(out / 'candidates.csv', 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['seed', 'complexity', 'constants', 'seeds_same_form', 'fit_r2', 'holdout_r2', 'holdout_maxrel', 'outside_r2', 'outside_maxrel', 'equation', 'form'])
        for c in good:
            g = lambda k, m: '' if not c.get(k) or c[k][m] is None else f"{c[k][m]:.4f}"
            w.writerow([c['seed'], c['complexity'], c['constants'], c['seeds_same_form'], g('fit', 'r2'), g('holdout', 'r2'), g('holdout', 'maxrel'), g('outside', 'r2'), g('outside', 'maxrel'), c['equation'], c['form']])
    Xf = parts['fit'][0]
    rng = {n: [float(Xf[:, i].min()), float(Xf[:, i].max())] for i, n in enumerate(cfg['inputs'])}
    shown = cfg['table']   # 記録・レポートには設定に書いたパスを出す（人の PC の絶対パスを残さない）
    rec = {'target': cfg['target'], 'inputs': cfg['inputs'], 'picked': None, 'reason': why,
           'criteria': cfg['criteria'], 'valid_range': rng, 'rows': {k: int(len(v[1])) for k, v in parts.items()},
           'table': shown, 'table_sha256': hashlib.sha256(Path(table_path).read_bytes()).hexdigest(),
           'baseline_polynomial': base, 'seeds': cfg['seeds'], 'seconds': None if secs is None else round(secs, 1), 'agreement_between_seeds': agree,
           'notes': list(notes), 'spread_between_forms': spread}
    if cfg.get('blocks'):
        rec['blocks'] = dict(cfg['blocks'])
    if diag:
        rec['backbone'] = diag
    if best:
        rec['picked'] = {k: best[k] for k in ('equation', 'form', 'complexity', 'constants', 'seed', 'seeds_same_form', 'fit', 'holdout', 'test', 'outside', 'blocks_used', 'equation_expanded') if k in best}
        if refit:
            rec['picked']['refit'] = refit
    (out / 'picked.json').write_text(json.dumps(rec, ensure_ascii=False, indent=1), encoding='utf-8')

    L = [f"# 式の探索: {cfg['target']}", '',
         f"- 表: `{shown}`（式を決める {len(parts['fit'][1])} 行・除いておく {len(parts['holdout'][1])} 行・最終評価 {len(parts['test'][1]) if 'test' in parts else 0} 行・範囲の外 {len(parts['outside'][1])} 行）",
         f"- 入力の量: {', '.join(cfg['inputs'])}",
         *([f"- 物理の式の部品（候補に足した）: " + '、'.join(f"{n} = `{t}`" for n, t in cfg['blocks'].items())] if cfg.get('blocks') else []),
         f"- 探索: 種 {cfg['seeds']}・" + ('前の探索の結果を使い、選び直しだけした' if secs is None else f'{secs:.0f} 秒'), '']
    if best:
        L += ['## 採った式', '', '```', f"{cfg['target']} = {best['equation']}", '```', '',
              '| | 精度 |', '|---|---|', f"| 式を決めた行 | {fmt(best['fit'])} |", f"| 除いておいた行（式選びに使った） | {fmt(best['holdout'])} |",
              f"| **最終評価の行（test・探索にも選びにも使っていない）** | {fmt(best.get('test')) if best.get('test') else '— 無し（汎化性能は未評価）'} |",
              f"| 範囲の外（参考） | {fmt(best.get('outside'))} |",
              f"| 比較: {base['degree']} 次の多項式 {base['terms']} 項（除いておいた行） | {fmt(base.get('holdout'))} |",
              *([f"| 比較: 同じ多項式（最終評価の行） | {fmt(base.get('test'))} |"] if base.get('test') else []), '',
              f"- 定数 {best['constants']} 個・複雑さ {best['complexity']}・同じ形が出た種 {best['seeds_same_form']}/{len(cfg['seeds'])}"
              + ('（形が繰り返し出た。形そのものを手がかりにしてよい）' if best['seeds_same_form'] >= 2 else '（形は 1 回だけ。近似式として使い、形に意味を読みすぎない）'),
              *([f"- 種ごとの合格式どうしの開き: 除いておいた行 {100 * agree['holdout']:.0f}%" + (f"・範囲の外 {100 * agree['outside']:.0f}%" if 'outside' in agree else '') + '（表の最大値に対して。大きい所では式を信じない）'] if agree else []),
              '- 使ってよい範囲（式を決めた行の入力の最小〜最大）: ' + '、'.join(f"{n} {a:.3g}〜{b:.3g}" for n, (a, b) in rng.items()), '']
        if cfg.get('blocks'):
            L[-1:-1] = [f"- 残った部品: {'、'.join(best.get('blocks_used') or []) or 'なし（部品を使わない式が選ばれた）'}",
                        f"- 入力の量だけで書いた式: `{cfg['target']} = {best.get('equation_expanded')}`"]
        if refit and refit.get('constants'):
            L += ['### 定数の決め直しと 95 % の幅', '', '| 採った値 | 決め直した値 | 95 % の幅 | 幅 ÷ 値 |', '|---|---|---|---|']
            L += [f"| {k['picked']:.6g} | {k['refit']:.6g} | {k['lo']:.4g}〜{k['hi']:.4g} | {('∞' if not math.isfinite(k['rel_width']) else f'{100 * k["rel_width"]:.0f}%')}{'（決まっていない）' if k['rel_width'] > 1 else ''} |" for k in refit['constants']]
            L += ['', '- ' + (f"定数を幅の中で振ったときの式の値の帯: 除いておいた行で最大 {100 * refit['band_holdout']:.1f}%（表の最大値に対して）・" if 'band_holdout' in refit else '')
                  + f"決め直した定数での精度（除いておいた行）: {fmt(refit.get('refit_holdout'))}。採点と記録は「採った値」のまま", '']
        elif refit and refit.get('note'):
            L += [f"- 定数の決め直し: {refit['note']}", '']
    else:
        L += ['## 式は採らなかった', '', f'- 理由: {why}',
              f"- 比較: {base['degree']} 次の多項式 {base['terms']} 項（除いておいた行） {fmt(base.get('holdout'))}", '']
    n_seeds = len(cfg['seeds'])
    if diag:
        pc1 = lambda v: f'{100 * v:+.1f}%'
        L += ['## 骨格の式（今の物理の式）とずれの診断', '', '```', f"{cfg['target']} ≈ {diag['equation']}", '```', '',
              f"- 骨格の精度: 式を決めた行 {fmt(diag.get('fit'))}・除いておいた行 {fmt(diag.get('holdout'))}" + (f"・最終評価の行 {fmt(diag.get('test'))}" if diag.get('test') else ''),
              '- ずれ（表の値 − 骨格。表の最大値に対する割合）を、入力ごとに値の小さい順に区間で見たもの。上の入力ほど、ずれがその量に沿って変わる:', '',
              '| 入力 | 区間ごとの平均（小さい値 → 大きい値） | 平均の開き | 最大のずれ |', '|---|---|---|---|']
        L += [f"| {b['input']} | " + ' → '.join(pc1(r['mean']) for r in b['bins']) + f" | {100 * b['swing']:.1f}% | {100 * max(r['max'] for r in b['bins']):.0f}% |" for b in diag['by_input']] + ['']
    if cfg.get('blocks'):
        bo = {}
        for c in good:   # 部品だけでできた式 = 物理の式を探索が組み直したもの。骨格と同じ形が出れば、骨格は的外れでない
            if c.get('blocks_only') and c['holdout'] and (c['form'] not in bo or c['holdout']['rmse'] < bo[c['form']]['holdout']['rmse']):
                bo[c['form']] = c
        L += ['## 部品だけでできた式（定数なし。物理の式の組み直し）', '']
        if bo:
            L += ['| 複雑さ | 同じ形の種 | 除いた行 | 式 |', '|---|---|---|---|']
            L += [f"| {c['complexity']} | {c['seeds_same_form']}/{n_seeds} | {fmt(c['holdout'])} | `{c['equation']}` |" for c in sorted(bo.values(), key=lambda c: c['complexity'])] + ['']
        else:
            L += ['- 出なかった（探索は部品を組み合わせただけの式を残さなかった。部品がずれに関係していないか、足りない）', '']
    rep_forms = {}
    for c in good:   # 半分より多い種で出た形 = 形そのものが手がかりになる式。精度で採った式とは別に出す
        ok = c['holdout'] and c['holdout']['maxrel'] <= cfg['criteria']['maxrel']
        if ok and c['seeds_same_form'] * 2 > n_seeds and (c['form'] not in rep_forms or c['holdout']['rmse'] < rep_forms[c['form']]['holdout']['rmse']):
            rep_forms[c['form']] = c
    if rep_forms:
        L += ['## 繰り返し出た形（形を読むための式。値を使う式は上の「採った式」）', '', '| 複雑さ | 同じ形の種 | 除いた行 | 式 |', '|---|---|---|---|']
        L += [f"| {c['complexity']} | {c['seeds_same_form']}/{n_seeds} | {fmt(c['holdout'])} | `{c['equation']}` |" for c in sorted(rep_forms.values(), key=lambda c: c['complexity'])] + ['']
    if spread:
        pc = lambda v: '∞' if not math.isfinite(v) else f'{100 * v:.0f}%'
        L += [f"## 合格した {spread['forms']} 形どうしの開き（点を足すならここ）", '',
              f"- 範囲の中: 中央 {pc(spread['inside']['median'])}・95% 点 {pc(spread['inside']['p95'])}／各行から幅の {spread['widen']} 倍までずらした点: 中央 {pc(spread['outside']['median'])}・95% 点 {pc(spread['outside']['p95'])}（表の最大値に対して）",
              '- 範囲の中で開きが大きい所（表の行のすぐ近くの点）:', '',
              '| 開き | ' + ' | '.join(cfg['inputs']) + ' |', '|---|' + '---|' * len(cfg['inputs'])]
        L += [f"| {pc(r['spread'])} | " + ' | '.join(f"{r[n]:.3g}" for n in cfg['inputs']) + ' |' for r in spread['inside']['largest']] + ['']
    if notes:
        L += ['## 注意', ''] + [f'- {n}' for n in notes] + ['']
    L += ['## 候補（短い順・形ごとに、除いた行の精度がいちばん良いもの）', '', '| 複雑さ | 定数 | 同じ形の種 | 除いた行 | 範囲の外 | 式 |', '|---|---|---|---|---|---|']
    seen = {}
    for c in good:
        if c['form'] not in seen or c['holdout']['rmse'] < seen[c['form']]['holdout']['rmse']:
            seen[c['form']] = c
    for c in sorted(seen.values(), key=lambda c: c['complexity']):
        mark = ' ★' if best and c['form'] == best['form'] else (' ✗外で飛ぶ' if c.get('edge_ok') is False else '')
        L.append(f"| {c['complexity']}{mark} | {c['constants']} | {c['seeds_same_form']}/{len(cfg['seeds'])} | {fmt(c['holdout'])} | {fmt(c.get('outside'))} | `{c['equation']}` |")
    (out / 'report.md').write_text('\n'.join(L) + '\n', encoding='utf-8')
    if best:
        plot(out / 'parity.png', cfg, parts, best)


def plot(path, cfg, parts, best):
    try:
        import matplotlib
        matplotlib.use('Agg')
        import matplotlib.pyplot as plt
        from matplotlib import font_manager as fm
    except ImportError:
        print('  （matplotlib が無いので parity.png は作らない。図が要るなら pip install matplotlib）', file=sys.stderr)
        return
    jp = next((f.name for f in fm.fontManager.ttflist if any(k in f.name for k in ('Noto Sans CJK', 'IPAGothic', 'IPAexGothic', 'Yu Gothic', 'Hiragino', 'Meiryo', 'TakaoGothic'))), None)
    if jp:
        plt.rcParams['font.family'] = jp
    lab = {'fit': '式を決めた行', 'holdout': '除いておいた行（選び）', 'test': '最終評価の行', 'outside': '範囲の外（参考）'} if jp else {'fit': 'fit', 'holdout': 'validation', 'test': 'test', 'outside': 'outside'}
    col = {'fit': '#257de0', 'holdout': '#f47230', 'test': '#8e44ad', 'outside': '#00b894'}
    _, f = compile_eq(best['equation'], cfg['inputs'], cfg)
    fig, ax = plt.subplots(figsize=(5.2, 5), dpi=200)
    lo, hi = math.inf, -math.inf
    for k in ('fit', 'holdout', 'test', 'outside'):
        if k not in parts:
            continue
        X, y = parts[k]
        if not len(y):
            continue
        p = f(X)
        ax.plot(y, p, 'o', ms=4.5, color=col[k], mec='white', mew=0.6, label=lab[k])
        lo, hi = min(lo, y.min(), p.min()), max(hi, y.max(), p.max())
    ax.plot([lo, hi], [lo, hi], color='#999999', lw=1)
    ax.set_xlabel(('表の値: ' if jp else 'table: ') + cfg['target'], color='#666666')
    ax.set_ylabel('式の値' if jp else 'formula', color='#666666')
    ax.grid(color='#e6e6e6', lw=0.6); ax.set_axisbelow(True)
    for s in ('top', 'right'):
        ax.spines[s].set_visible(False)
    ax.legend(frameon=False, fontsize=9)
    fig.tight_layout(); fig.savefig(path); plt.close(fig)


# ── 入口 ──
def load_cfg(path, over=None):
    raw = json.loads(Path(path).read_text(encoding='utf-8'))
    cfg = {**DEFAULTS, **raw, **(over or {})}
    cfg['criteria'] = {**DEFAULTS['criteria'], **raw.get('criteria', {})}
    cfg['operators'] = {**DEFAULTS['operators'], **raw.get('operators', {})}
    for k in ('table', 'target', 'inputs'):
        if k not in cfg:
            raise SystemExit(f'✗ 設定に {k} が無い')
    cfg['criteria']['min_seeds'] = min(cfg['criteria']['min_seeds'], len(cfg['seeds']))
    return cfg


def run(cfg, base_dir='.', out=None, search=None, install=True, reuse=False):
    table = Path(base_dir) / cfg['table']
    rows = read_table(table)
    clash = [b for b in (cfg.get('blocks') or {}) if b in rows[0]]
    if clash:
        raise SystemExit(f"✗ 部品の名前が表の列と重なっている: {', '.join(clash)}（部品の名前を変える）")
    miss = [c for c in [cfg['target'], *cfg['inputs']] if c not in rows[0]]
    if miss:
        raise SystemExit(f"✗ 表に列が無い: {', '.join(miss)}")
    sp = split(rows, cfg)
    parts = {k: xy(v, cfg) for k, v in sp.items()}
    test = parts.pop('test')   # 最終評価の行は、式を採り終わるまで誰にも見せない（探索・採点・選び・開き・定数の決め直しのどれにも使わない）
    t = time.time()
    out = Path(out or (Path(base_dir) / 'out' / f"formula_{cfg['target']}"))
    raw = out / 'found.json'   # 探索の生の結果。基準だけ変えて選び直すとき（--reuse）は探索し直さない
    if reuse and raw.exists():
        found = json.loads(raw.read_text(encoding='utf-8'))
        t = None   # 探索はしていない（レポートには「前の探索の結果を使った」と書く）
    else:
        found = (search or (lambda X, y, c: search_all(X, y, c, install)))(parts['fit'][0], parts['fit'][1], cfg)
        out.mkdir(parents=True, exist_ok=True)
        raw.write_text(json.dumps(found, ensure_ascii=False), encoding='utf-8')
    cands = evaluate(found, parts, cfg)
    best, why, acc = pick(cands, cfg, float(np.max(np.abs(parts['holdout'][1]))))
    agree = agreement(acc, parts, cfg)
    notes = holdout_notes(sp, cfg)
    for n in notes:
        print('⚠ ' + n, file=sys.stderr)
    spread = spread_of_forms(acc, parts, cfg)
    refit = refit_constants(best, parts, cfg) if best else None
    parts['test'] = test   # ここから先は選び終わった後。採った式・多項式・骨格を同じ行・同じ指標で 1 回だけ採点する
    if best and len(test[1]):
        best['test'] = score(test[1], compile_eq(best['equation'], cfg['inputs'], cfg)[1](test[0]))
    base = poly_baseline(parts, cfg)
    diag = diagnose(parts, cfg)
    write_outputs(out, cfg, parts, cands, best, why, base, None if t is None else time.time() - t, table, agree, notes, spread, diag, refit)  # 記録には設定に書いたままの表のパスを残す
    return best, why, out


def main(argv=None):
    ap = argparse.ArgumentParser(description='表（CSV）から短い式の候補を探して確かめる')
    ap.add_argument('config')
    ap.add_argument('--out')
    ap.add_argument('--seeds', help='例: 0,1,2')
    ap.add_argument('--quick', action='store_true', help='試し（探索を 1/4 に短くする）')
    ap.add_argument('--reuse', action='store_true', help='前の探索の結果（found.json）を使い、採点と選び直しだけする')
    ap.add_argument('--no-install', action='store_true', help='PySR が無いとき、自分で入れずに止まる')
    a = ap.parse_args(argv)
    over = {}
    if a.seeds:
        over['seeds'] = [int(s) for s in a.seeds.split(',')]
    cfg = load_cfg(a.config, over)
    if a.quick:
        cfg['niterations'] = max(10, cfg['niterations'] // 4)
    best, why, out = run(cfg, base_dir=Path(a.config).resolve().parent, out=a.out, install=not a.no_install, reuse=a.reuse)
    if best:
        print(f"✓ 採った式: {cfg['target']} = {best['equation']}")
        print(f"  除いておいた行 {fmt(best['holdout'])}・同じ形の種 {best['seeds_same_form']}/{len(cfg['seeds'])}")
    else:
        print(f'△ 式は採らなかった: {why}')
    print(f'  {out}/report.md')
    return 0 if best else 2


if __name__ == '__main__':
    sys.exit(main())
