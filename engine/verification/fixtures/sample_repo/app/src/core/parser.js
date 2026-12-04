// parser.js — turns markdown-ish text into a list of blocks.
import { trimLines } from './util.js';

export function parse(text) { return trimLines(text).map((t) => ({ t })); }
