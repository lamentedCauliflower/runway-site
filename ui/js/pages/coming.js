import { h } from '../dom.js';
import { door } from '../words.js';

/**
 * A place whose page has not been built yet, so the dock never leads to a
 * "not found".
 *
 * @param {string} title
 */
export function coming(title) {
  return () => door(title, [h('p', { class: 'lead' }, ['This page is coming.'])]);
}
