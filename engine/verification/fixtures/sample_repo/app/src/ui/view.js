// view.js — renders one note into the page.
import { load } from '../core/index.js';
import { renderBlocks } from './render.js';

export function show(el, text) { el.innerHTML = renderBlocks(load(text).blocks); }
