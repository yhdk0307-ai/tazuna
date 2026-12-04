import { total } from './price.mjs';

class Base {}

export class Cart extends Base {
  constructor() { super(); this.items = []; }
  add(p) { this.items.push(p); return this.sum(); }
  sum() { return total(this.items); }
}

export function checkout() { return new Cart(); }
