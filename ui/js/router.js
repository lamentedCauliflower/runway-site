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
 * @property {() => unknown} [save] What the page needs to be drawn again just as it is, taken when the User leaves it: its own state, not its DOM. The router keeps it for a few recent history entries and gives it back as `Context.restored` when Back or Forward returns.
 * @property {() => void} [attached] Called once the page's node is on the screen, so a page that lays itself out from its size can do it before the scroll is restored.
 * @property {() => boolean} [restoreFocus] Called after a restore, to put focus on what the User had opened; `false` when there is nothing.
 */

/**
 * @typedef {object} Context
 * @property {URL} url
 * @property {RegExpMatchArray} match
 * @property {unknown} [restored] What the page's `save` gave when the User left it, when Back or Forward brings them to this history entry again.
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

// The state of the pages the User left, by history entry: Back finds a list as
// it was, as the prototype's router does with its few recent pages. Only the
// page's own state is kept, never its DOM, so a page that is left is let go of.

/** How many history entries keep their page. */
const KEPT = 8;

/** Every entry gets a key no other entry or load of the site has had. */
const loadId = Math.random().toString(36).slice(2);
let count = 0;
const newKey = () => `${loadId}-${++count}`;

/** The page of each history entry, as it was left. @type {Map<string, { state: unknown, y: number }>} */
const kept = new Map();
/** What gives the state of the page on screen. @type {() => unknown} */
let leaving = () => undefined;
/** The history entry whose page is on screen, if one is. @type {string | undefined} */
let onScreen;

/**
 * Says how to get the state of the page on screen, which is kept when the User leaves it.
 *
 * @param {() => unknown} save
 */
export function keepWith(save) {
  leaving = save;
}

/** Keeps the page on screen under its history entry, before the address changes. */
function stash() {
  if (onScreen === undefined) return;
  const state = leaving();
  kept.delete(onScreen);
  if (state !== undefined) kept.set(onScreen, { state, y: scrollY });
  for (const key of [...kept.keys()].slice(0, -KEPT)) kept.delete(key);
  onScreen = undefined;
}

/** The history entry the address is at now. @returns {string | undefined} */
function entry() {
  const key = history.state?.key;
  return typeof key === 'string' ? key : undefined;
}

/**
 * What the page of the history entry now was when it was left, and the scroll
 * position it was left at.
 *
 * @returns {{ state: unknown, y: number } | undefined}
 */
export function restoredPage() {
  const key = entry();
  return key === undefined ? undefined : kept.get(key);
}

/** Says the page of the history entry now is on screen: it is what the next `stash` keeps, and what was restored is spent. */
export function pageShown() {
  onScreen = entry();
  if (onScreen !== undefined) kept.delete(onScreen);
}

/** Lets go of every kept page, for a User who is no longer signed in. */
export function forgetPages() {
  kept.clear();
  onScreen = undefined;
}

/**
 * Goes to an address and renders it.
 *
 * @param {string} url A path with its query and fragment.
 * @param {{ replace?: boolean }} [options]
 */
export function navigate(url, { replace = false } = {}) {
  if (replace) {
    history.replaceState({ key: newKey() }, '', url);
    onScreen = undefined;
  } else {
    stash();
    history.pushState({ key: newKey() }, '', url);
  }
  onChange();
}

/**
 * Starts routing: renders for the address now, and on every change of it.
 *
 * @param {() => void} render
 */
export function start(render) {
  onChange = render;
  // The router puts the scroll back itself, where the page was left.
  history.scrollRestoration = 'manual';
  // A reload keeps the entry's old state, whose pages are gone: start it afresh.
  history.replaceState({ key: newKey() }, '');
  addEventListener('popstate', () => {
    stash();
    render();
  });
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
