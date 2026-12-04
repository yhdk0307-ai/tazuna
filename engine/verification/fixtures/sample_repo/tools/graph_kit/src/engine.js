// engine.js — reads a graph JSON and hands it to the layout.
import { layout } from './layout.js';
import { draw } from './render.js';

export function run(graph) { return draw(layout(graph)); }
