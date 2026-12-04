// client.js — fetches notes from the server.
import { load } from '../core/index.js';
import { ROUTES } from './routes.js';

export async function get(id) { return load(await (await fetch(ROUTES.note + id)).text()); }
