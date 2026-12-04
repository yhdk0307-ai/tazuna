// export.mjs — copies the files listed in the manifest into a package folder.
import { readFileSync } from 'node:fs';
import { run } from '../graph_kit/src/engine.js';

export const files = () => JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')).files;
export const preview = (g) => run(g);
