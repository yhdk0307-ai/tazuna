// render.js — draws placed nodes as svg rectangles.
import { slug } from '../../../app/src/core/util.js';

export function draw(nodes) { return nodes.map((n) => `<rect id="${slug(n.id)}" x="${n.x}"/>`).join(''); }
