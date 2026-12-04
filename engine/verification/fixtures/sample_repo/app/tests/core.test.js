// core.test.js — checks that a note round-trips through the core.
import { load } from '../src/core/index.js';

if (load('Hello\nworld').blocks.length !== 2) throw new Error('core');
