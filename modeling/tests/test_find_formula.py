#!/usr/bin/env python3
"""find_formula の検査（PySR 無しで動く。探索は決まった候補を返す関数に差し替える）。

  python3 tests/test_find_formula.py
"""
import csv
import json
import math
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import find_formula as ff  # noqa: E402

FAILS = []


def check(name, cond, detail=''):
    print(('✓ ' if cond else '✗ ') + name + (f'  {detail}' if detail and not cond else ''))
    if not cond:
        FAILS.append(name)


def make_table(d):
    """y = 2.5·exp(−x) + 0.3·g。g（条件）を 5 通りに振る。"""
    p = Path(d) / 't.csv'
    with open(p, 'w', newline='') as f:
        w = csv.writer(f); w.writerow(['g', 'x', 'y'])
        for g in (1, 2, 3, 4, 5):
            for i in range(12):
                x = 0.2 + 0.25 * i
                w.writerow([g, x, 2.5 * math.exp(-x) + 0.3 * g])
    return p


def fake(found):
    return lambda X, y, cfg: [dict(e) for e in found]


def main():
    with tempfile.TemporaryDirectory() as d:
        make_table(d)
        cfg_path = Path(d) / 'c.json'
        cfg_path.write_text(json.dumps({'table': 't.csv', 'target': 'y', 'inputs': ['x', 'g'],
                                        'holdout': {'column': 'g', 'values': [3]}, 'outside': {'column': 'g', 'values': [5]}}))
        cfg = ff.load_cfg(cfg_path)
        rows = ff.read_table(Path(d) / 't.csv')
        sp = ff.split(rows, cfg)
        check('行を 3 つに分ける（test を書かなければ 0 行）', (len(sp['fit']), len(sp['holdout']), len(sp['outside']), len(sp['test'])) == (36, 12, 12, 0))

        e1, _ = ff.compile_eq('2.5*exp(-x) + 0.3*g', ['x', 'g'])
        e2, _ = ff.compile_eq('2.4*exp(-x) + 0.31*g', ['x', 'g'])
        e3, _ = ff.compile_eq('2.4*exp(-x) + g**2*0.1', ['x', 'g'])
        check('定数だけ違う式は同じ形', ff.form_of(e1) == ff.form_of(e2))
        check('形の違う式は別の形', ff.form_of(e1) != ff.form_of(e3))
        check('定数を数える', ff.n_constants(e1) == 2)

        true = [{'seed': s, 'complexity': 9, 'equation': f'{2.5 + 0.001 * s}*exp(-x) + 0.3*g'} for s in (0, 1, 2)]
        long_ = [{'seed': 0, 'complexity': 15, 'equation': '2.5*exp(-x) + 0.3*g + 0.0*x*g'}]
        bad = [{'seed': s, 'complexity': 3, 'equation': '1.9 - 0.2*x'} for s in (0, 1, 2)]
        best, why, out = ff.run(cfg, base_dir=d, out=Path(d) / 'o', search=fake(true + long_ + bad))
        check('基準を満たす中でいちばん短い式を採る', bool(best) and best['complexity'] == 9, why)
        check('同じ形の種を数える', bool(best) and best['seeds_same_form'] == 3)
        rec = json.loads((Path(d) / 'o' / 'picked.json').read_text())
        check('記録に式・範囲・表のハッシュを書く', rec['picked']['equation'] == best['equation'] and 'x' in rec['valid_range'] and len(rec['table_sha256']) == 64)
        check('レポートと候補の表を書く', (Path(d) / 'o' / 'report.md').exists() and (Path(d) / 'o' / 'candidates.csv').exists())
        check('多項式の比較を添える', rec['baseline_polynomial']['terms'] == 10)

        best, why, _ = ff.run(cfg, base_dir=d, out=Path(d) / 'o2', search=fake(true[:1] + bad))
        check('精度を満たす式を見つけた種が 1 個だけなら採らない', best is None and '安定しない' in why, why)
        two = [true[0], {'seed': 1, 'complexity': 11, 'equation': '2.5/exp(x) + g*0.3 + 0.0001'}]
        best, why, o = ff.run(cfg, base_dir=d, out=Path(d) / 'o2b', search=fake(two + bad))
        rec2 = json.loads((o / 'picked.json').read_text())
        check('形が違っても 2 個の種が合格すれば短い方を採り、式どうしの開きを記録する',
              bool(best) and best['complexity'] == 9 and best['seeds_same_form'] == 1 and rec2['agreement_between_seeds']['holdout'] < 0.01, why)
        rough = [{'seed': s, 'complexity': 5, 'equation': '2.1*exp(-0.8*x) + 0.3*g'} for s in (0, 1, 2)]
        best, why, _ = ff.run(cfg, base_dir=d, out=Path(d) / 'o2c', search=fake(true + rough))
        check('合格していても、いちばん良い式よりずっと粗い短い式は採らない', bool(best) and best['complexity'] == 9, why)
        near = [{'seed': s, 'complexity': 5, 'equation': '2.49*exp(-x) + 0.3*g'} for s in (0, 1, 2)]
        best, why, _ = ff.run(cfg, base_dir=d, out=Path(d) / 'o2d', search=fake(true[:1] + near))
        check('いちばん良い式の誤差がほぼ 0 でも、表の値の 1 % 以内の短い式は落とさない', bool(best) and best['complexity'] == 5, why)
        pole = [{'seed': s, 'complexity': 4, 'equation': '2.5*exp(-x) + 0.3*g + 1e-6/(x - 3.0)'} for s in (0, 1, 2)]
        best, why, o = ff.run(cfg, base_dir=d, out=Path(d) / 'o2e', search=fake(true + pole))
        check('範囲のすぐ外で値が飛ぶ式は採らない', bool(best) and best['complexity'] == 9 and '外した' in why, why)
        rep_ = (o / 'report.md').read_text()
        rec3 = json.loads((o / 'picked.json').read_text())
        check('繰り返し出た形と、除く行の取り方の注意をレポートに書く', '繰り返し出た形' in rep_ and any('g が 1 つの値' in n for n in rec3['notes']))
        best, why, o = ff.run(cfg, base_dir=d, out=Path(d) / 'o2f', search=fake(true + rough))
        rec4 = json.loads((o / 'picked.json').read_text())
        check('合格した形どうしの開きを、範囲の中と外で記録する', rec4['spread_between_forms']['forms'] == 2 and rec4['spread_between_forms']['inside']['largest'])
        check('1〜2 行では R² を出さない', ff.score(ff.np.array([1.0, 2.0]), ff.np.array([1.1, 2.0]))['r2'] is None and ff.fmt({'r2': None, 'rmse': 0.1, 'maxrel': 0.05}) == '最大差 5%')
        best, why, _ = ff.run(cfg, base_dir=d, out=Path(d) / 'o3', search=fake(bad))
        check('精度を満たす式が無ければ採らない', best is None and '精度を満たす式が無い' in why, why)
        best, why, _ = ff.run(cfg, base_dir=d, out=Path(d) / 'o4', search=fake(true + [{'seed': 0, 'complexity': 1, 'equation': 'nonsense('}]))
        check('読めない式があっても止まらない', bool(best))

        cfg2 = dict(cfg); cfg2.pop('holdout')
        try:
            ff.run(cfg2, base_dir=d, out=Path(d) / 'o5', search=fake(true)); stopped = False
        except SystemExit:
            stopped = True
        check('除いておく行が無ければ止まる', stopped)

        # 物理の式の部品（blocks）・骨格（backbone）・定数の決め直し
        cfg3 = ff.load_cfg(cfg_path, {'blocks': {'blk_decay': 'exp(-x)'}, 'backbone': '2*blk_decay'})
        withb = [{'seed': s, 'complexity': 7, 'equation': f'{2.5 + 0.001 * s}*blk_decay + 0.3*g'} for s in (0, 1, 2)]
        only = [{'seed': s, 'complexity': 1, 'equation': 'blk_decay'} for s in (0, 1, 2)]
        seen = {}
        def spy(X, y, c):
            seen['names'], seen['X'] = ff.search_names(c), ff.with_blocks(X, c)
            return [dict(e) for e in withb + only + bad]
        best, why, o = ff.run(cfg3, base_dir=d, out=Path(d) / 'o6', search=spy)
        rec = json.loads((o / 'picked.json').read_text())
        rep = (o / 'report.md').read_text()
        check('部品の値の列が探索の候補に足される', seen['names'] == ['x', 'g', 'blk_decay'] and seen['X'].shape[1] == 3 and abs(seen['X'][0, 2] - math.exp(-seen['X'][0, 0])) < 1e-12)
        check('部品を使った式を採り、残った部品を記録する', bool(best) and rec['picked']['blocks_used'] == ['blk_decay'], why)
        check('入力の量だけで書いた式も残す', 'exp(-x)' in rec['picked']['equation_expanded'] and 'blk_decay' not in rec['picked']['equation_expanded'])
        check('部品だけでできた式を別に出す', '## 部品だけでできた式' in rep and '`blk_decay`' in rep)
        dg = rec['backbone']
        check('骨格の精度と、ずれが沿う入力を出す', dg['holdout']['maxrel'] > 0.1 and dg['by_input'][0]['input'] == 'g' and '## 骨格の式' in rep, str(dg['by_input'][0]))
        rf = rec['picked'].get('refit')
        if rf is None:
            print('  （SciPy が無いので定数の決め直しの検査は飛ばした）')
        else:
            ks = sorted(k['refit'] for k in rf['constants'])
            check('定数を決め直し、95 % の幅を出す', len(ks) == 2 and abs(ks[0] - 0.3) < 1e-6 and abs(ks[1] - 2.5) < 1e-6 and all(k['lo'] <= k['refit'] <= k['hi'] for k in rf['constants']) and '95 % の幅' in rep, str(rf))
        try:
            ff.run(ff.load_cfg(cfg_path, {'blocks': {'blk_z': 'exp(-zz)'}}), base_dir=d, out=Path(d) / 'o7', search=fake(true)); stopped = False
        except SystemExit:
            stopped = True
        check('部品が入力に無い量を使っていれば止まる', stopped)
        best, why, o = ff.run(cfg, base_dir=d, out=Path(d) / 'o8', search=fake(true + bad))
        rec = json.loads((o / 'picked.json').read_text())
        check('部品を書かなければ今までどおり', bool(best) and 'blocks' not in rec and 'backbone' not in rec and 'blocks_used' not in rec['picked'])
        check('最終評価の行が無ければ注意を書く', any('最終評価の行（test）が無い' in n for n in rec['notes']))

        # 最終評価の行（test）: 探索にも式選びにも使わず、採った後に 1 回だけ採点する
        cfg4 = ff.load_cfg(cfg_path, {'test': {'column': 'g', 'values': [4]}})
        sp4 = ff.split(rows, cfg4)
        check('行を 4 つに分ける', (len(sp4['fit']), len(sp4['holdout']), len(sp4['test']), len(sp4['outside'])) == (24, 12, 12, 12))
        seen4 = {}
        def spy4(X, y, c):
            seen4['n'] = len(y)
            return [dict(e) for e in true + bad]
        best, why, o = ff.run(cfg4, base_dir=d, out=Path(d) / 'o9', search=spy4)
        rec = json.loads((o / 'picked.json').read_text())
        rep = (o / 'report.md').read_text()
        cands = (o / 'candidates.csv').read_text()
        check('探索には式を決める行だけを渡す（最終評価の行を見せない）', seen4['n'] == 24, str(seen4))
        check('候補の表に最終評価の精度を出さない（見て選べないように）', 'test' not in cands.splitlines()[0])
        check('採った式だけを最終評価の行で採点し、記録とレポートに出す', bool(best) and rec['picked']['test']['maxrel'] < 0.01 and rec['rows']['test'] == 12 and '最終評価の行（test' in rep and not any('test）が無い' in n for n in rec['notes']), why)
        check('多項式も同じ最終評価の行で採点する（比べる条件をそろえる）', 'test' in rec['baseline_polynomial'])
    print(f"\n{'✗ ' + str(len(FAILS)) + ' 件 失敗' if FAILS else '✓ 全部通った'}")
    return 1 if FAILS else 0


if __name__ == '__main__':
    sys.exit(main())
