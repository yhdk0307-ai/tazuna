"""Price rules."""


def round_price(x):
    return int(x * 100) / 100


def total(items):
    """Sum of item prices."""
    return round_price(sum(items))
