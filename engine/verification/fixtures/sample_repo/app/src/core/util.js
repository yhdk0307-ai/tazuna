// util.js — small string helpers shared by the core.
export const trimLines = (s) => String(s).split('\n').map((l) => l.trim()).filter(Boolean);
export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-');
