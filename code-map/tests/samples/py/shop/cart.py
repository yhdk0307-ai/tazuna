"""Shopping cart."""
from .price import total


class Base:
    pass


class Cart(Base):
    """A cart that holds prices."""

    def __init__(self):
        self.items = []

    def add(self, p):
        self.items.append(p)
        return self.sum()

    def sum(self):
        return total(self.items)


def checkout(prices):
    c = Cart()
    return c
