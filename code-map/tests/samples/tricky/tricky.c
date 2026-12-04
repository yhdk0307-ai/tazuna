#include "price.h"
#include <stdio.h>
/* not_a_call(1) in comment */
static const char *msg = "total(  in string )";
#ifdef USE_FAST
#define SQUARE(x) ((x) * (x))
#endif
#ifdef __cplusplus
extern "C" {
#endif
/** Add two values. */
static inline int
add_values(int a,
           int b)
{
    if (a > b) { return helper(a); }
    return SQUARE(a) + obj.method(b) + p->fn(a);
}
#ifdef __cplusplus
}
#endif
struct point { int x; int y; };
int helper(int v) { return sizeof(v) + printf("%d)", v); }
