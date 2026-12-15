// The router: it owns every path outside `/api`, on the History API. It knows
// the pages by path, follows links the page's own origin serves, and tells the
// app to render whenever the address changes.

/**
 * @typedef {object} Page
 * @property {string} title
 * @property {HTMLElement} node
 * @property {Node} [line] What the page puts in the dock above the places.
 * @property {() => HTMLElement | null | undefined} [focus] What takes the focus when the page opens, instead of its heading.
 * @property {() => void} [dispose] Lets go of the page's listeners and observers, once the page is replaced or was never shown.
 */

/**
 * @typedef {object} Context
 * @property {URL} url
 * @property {RegExpMatchArray} match
 */

/**
 * @typedef {object} Route
 * @property {RegExp} pattern Matched against the path.
 * @property {boolean} open Whether a signed-out visitor may see it.
 * @property {(context: Context) => Page | Promise<Page>} page
 */

/** @type {Route[]} */
const routes = [];

/** @type {() => void} */
let onChange = () => {};

/**
 * Adds a page.
 *
 * @param {string | RegExp} path A path, or a pattern for the whole path.
 * @param {(context: Context) => Page | Promise<Page>} page
 * @param {{ open?: boolean }} [options] `open` pages need no sign-in.
 */
export function addRoute(path, page, { open = false } = {}) {
  const pattern =
    typeof path === 'string'
      ? new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
      : path;
  routes.push({ pattern, open, page });
}

/**
 * The route for a path, or `undefined` for a path the UI does not know.
 *
 * @param {string} pathname
 * @returns {{ route: Route, match: RegExpMatchArray } | undefined}
 */
export function resolve(pathname) {
  for (const route of routes) {
    const match = pathname.match(route.pattern);
    if (match) return { route, match };
  }
  return undefined;
}

/**
 * Whether a signed-out visitor may see the path: only the account pages.
 *
 * @param {string} pathname
 */
export function isOpen(pathname) {
  return resolve(pathname)?.route.open ?? false;
}

/**
 * The address to go to after sign-in: `next` when it is a path of this site,
 * otherwise the Feed. A path starts with `/`, not `//` and not `/\`, and once
 * parsed (which drops tabs and newlines and reads `\` as `/`) it still names
 * this site's origin.
 *
 * @param {string | null | undefined} next
 */
export function safeNext(next) {
  if (!next?.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  const url = new URL(next, location.origin);
  if (url.origin !== location.origin) return '/';
  return url.pathname + url.search + url.hash;
}

/**
 * Goes to an address and renders it.
 *
 * @param {string} url A path with its query and fragment.
 * @param {{ replace?: boolean }} [options]
 */
export function navigate(url, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
  onChange();
}

/**
 * Starts routing: renders for the address now, and on every change of it.
 *
 * @param {() => void} render
 */
export function start(render) {
  onChange = render;
  addEventListener('popstate', render);
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target instanceof Element ? event.target.closest('a') : null;
    if (!target || target.target || target.hasAttribute('download')) return;
    const url = new URL(target.href, location.href);
    if (
      url.origin !== location.origin ||
      url.pathname === '/api' ||
      url.pathname.startsWith('/api/')
    )
      return;
    event.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  });
  render();
}
