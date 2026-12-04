// index.js — entry point of the core: wires the parser to the note model.
import { parse } from './parser.js';
import { Note } from './model.js';

export function load(text) { return new Note(parse(text)); }
