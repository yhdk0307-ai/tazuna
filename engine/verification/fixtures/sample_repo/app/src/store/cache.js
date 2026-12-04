// cache.js — an in-memory cache in front of the db.
const mem = new Map();
export const remember = (k, v) => mem.set(k, v);
