// layout.js — places nodes on a grid.
export function layout(g) { return g.nodes.map((n, i) => ({ ...n, x: i * 200, y: 0 })); }
