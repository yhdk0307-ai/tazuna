#include <stdio.h>
#include "price.h"

static double items[16];
static int count;

double sum(void) { return total(items, count); }

double add(double p) {
    items[count++] = p;
    printf("%f\n", p);
    return sum();
}
