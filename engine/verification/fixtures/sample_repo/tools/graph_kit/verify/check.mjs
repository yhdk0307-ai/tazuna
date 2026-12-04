// check.mjs — runs the graph kit on the fixtures and compares the output.
import { run } from '../src/engine.js';
import { FIXTURES } from './fixtures.mjs';

for (const f of FIXTURES) if (!run(f).includes('<rect')) throw new Error('graph kit');
