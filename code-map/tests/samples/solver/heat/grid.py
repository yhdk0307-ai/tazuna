"""Grid for a 1-D rod."""
import numpy as np


def make_grid(n):
    """Equally spaced nodes."""
    return np.linspace(0.0, 1.0, n)
