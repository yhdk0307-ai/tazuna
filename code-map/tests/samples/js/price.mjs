const round_price = (x) => Math.floor(x * 100) / 100;

/** Sum of item prices. */
export function total(items) {
  return round_price(items.reduce((a, b) => a + b, 0));
}
