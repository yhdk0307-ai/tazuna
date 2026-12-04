// render.js — turns blocks into html strings.
import { theme } from './theme.js';

export function renderBlocks(blocks) { return blocks.map((b) => `<p class="${theme.p}">${b.t}</p>`).join(''); }
