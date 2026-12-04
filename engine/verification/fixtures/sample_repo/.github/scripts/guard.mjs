// guard.mjs — refuses to publish a slice that declares itself private.
import { readFileSync } from 'node:fs';

export function isPrivate(path) {
  return JSON.parse(readFileSync(path, 'utf8')).visibility === 'private';
}
