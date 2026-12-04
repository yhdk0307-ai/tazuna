// model.js — the note model (title, blocks, tags).
import { slug } from './util.js';

export class Note { constructor(blocks) { this.blocks = blocks; this.id = slug(blocks[0]?.t || 'note'); } }
