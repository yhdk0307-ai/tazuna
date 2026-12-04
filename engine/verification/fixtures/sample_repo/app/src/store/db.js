// db.js — saves notes to local storage.
import { Note } from '../core/model.js';
import { remember } from './cache.js';

export function save(note) { remember(note.id, note); return note instanceof Note; }
