"""Steady heat in a rod: assemble, solve, refine until converged."""
import numpy as np

from .grid import make_grid

TOL = 1e-6


def assemble_matrix(x):
    n = len(x)
    A = np.zeros((n, n))
    for i in range(n):
        A[i, i] = 2.0
    return A


def report(u):
    return float(u.max())


def run(n, verbose=False):
    x = make_grid(n)
    err = 1.0
    while True:
        A = assemble_matrix(x)
        u = np.linalg.solve(A, np.ones(len(x)))
        err = abs(u.max() - err)
        if err < TOL:
            break
        x = make_grid(len(x) * 2)
    if verbose:
        report(u)
    return u
