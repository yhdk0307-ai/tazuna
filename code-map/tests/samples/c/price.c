#include "price.h"

static double round_price(double x) { return (long)(x * 100) / 100.0; }

/* Sum of item prices. */
double total(const double *items, int n) {
    double s = 0;
    for (int i = 0; i < n; i++) s += items[i];
    return round_price(s);
}
