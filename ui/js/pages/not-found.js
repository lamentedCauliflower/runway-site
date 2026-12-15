import { h } from '../dom.js';
import { door } from '../words.js';

/** The page for a path the UI does not know. */
export function notFound() {
  return door('Not found', [
    h('p', { class: 'lead' }, ['The site has no page at this address.']),
    h('p', { class: 'acts' }, [h('a', { class: 'btn go', href: '/' }, ['Open the Feed'])]),
  ]);
}
