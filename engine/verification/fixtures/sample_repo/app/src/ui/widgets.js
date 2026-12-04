// widgets.js — buttons and the tag picker.
import { slug } from '../core/util.js';

export const tagButton = (tag) => `<button data-tag="${slug(tag)}">${tag}</button>`;
