// ui.test.js — checks the html produced by the renderer.
import { renderBlocks } from '../src/ui/render.js';

if (!renderBlocks([{ t: 'x' }]).includes('<p')) throw new Error('ui');
