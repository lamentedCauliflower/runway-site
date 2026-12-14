// The loading state: it counts its seconds, as a camera counts a long exposure.

import { h } from './dom.js';

/** Gives up counting after this long, in case the page is never shown. */
const GIVE_UP_MS = 120_000;

/**
 * The loading line: a label and the seconds counted since it was made.
 *
 * @param {string} [label]
 * @returns {HTMLElement}
 */
export function timer(label = 'Loading') {
  const seconds = h('span', { class: 's', 'aria-hidden': 'true' }, ['0.0 s']);
  const node = h('p', { class: 'timer' }, [h('span', {}, [label]), ' ', seconds]);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const started = performance.now();
  let shown = false;

  function tick() {
    if (node.isConnected) shown = true;
    else if (shown || performance.now() - started > GIVE_UP_MS) return;
    const elapsed = (performance.now() - started) / 1000;
    // Under reduced motion the count moves once a second, in whole seconds.
    seconds.textContent = calm ? `${Math.floor(elapsed)} s` : `${elapsed.toFixed(1)} s`;
    setTimeout(tick, calm ? 1000 : 100);
  }
  tick();
  return node;
}
