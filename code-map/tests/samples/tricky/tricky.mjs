import Default, { a, b as c } from './lib.mjs';
import * as ns from "./ns.mjs";
// fake(1) in comment
const s = `tmpl ${inner(1)} and fake2(`;
const re = /fake3\(/g;
/** Doubles. */
export default function main(x) {
  return ns.go(x).then((v) => v * 2);
}
export const twice = (x) =>
  helper(x)
  + helper(x);
const obj = { method() { return this.k(); } };
class A extends ns.Base {
  static async load() { return super.load(); }
  get size() { return count(); }
}
let one = 1, later = async () => { await run(); };
