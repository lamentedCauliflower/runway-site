// The UI's entry: the routes, and what happens when the address changes.

import { asApiError, setUnauthorizedHandler } from './api.js';
import { resetBoards } from './boards.js';
import { must } from './dom.js';
import { arrive, markPlace, onSignOut, setLine, showDock } from './frame.js';
import { resetMarks } from './marks.js';
import { accountPage } from './pages/account.js';
import { boardPage } from './pages/board.js';
import { boardsPage } from './pages/boards.js';
import { collectionPage } from './pages/collection.js';
import { confirmEmailPage } from './pages/confirm-email.js';
import { designerPage } from './pages/designer.js';
import { designersPage } from './pages/designers.js';
import { feedPage } from './pages/feed.js';
import { imagePage } from './pages/image.js';
import { likesPage } from './pages/likes.js';
import { notFound } from './pages/not-found.js';
import { resetPasswordPage } from './pages/reset-password.js';
import { setNotice, signInPage } from './pages/sign-in.js';
import { signUpPage } from './pages/sign-up.js';
import { verifyEmailPage } from './pages/verify-email.js';
import {
  addRoute,
  forgetPages,
  isOpen,
  keepWith,
  navigate,
  pageShown,
  resolve,
  restoredPage,
  safeNext,
  start,
} from './router.js';
import { currentUser, refreshSession, setUser, signOut } from './session.js';
import { failure, SITE } from './words.js';

const main = must('#page');

// The account pages need no sign-in. The pages behind the places come later.
addRoute('/sign-in', signInPage, { open: true });
addRoute('/sign-up', signUpPage, { open: true });
addRoute('/verify-email', verifyEmailPage, { open: true });
addRoute('/reset-password', resetPasswordPage, { open: true });
addRoute('/confirm-email', confirmEmailPage);
addRoute('/', feedPage);
addRoute('/designers', designersPage);
addRoute(/^\/designers\/(\d+)$/, designerPage);
addRoute(/^\/collections\/(\d+)$/, collectionPage);
addRoute('/likes', likesPage);
addRoute('/boards', boardsPage);
addRoute(/^\/boards\/(\d+)$/, boardPage);
addRoute('/account', accountPage);
addRoute(/^\/images\/(\d+)$/, imagePage);

/** The sign-in address that brings the User back to where they are. */
function signInUrl() {
  const back = location.pathname + location.search + location.hash;
  return `/sign-in?${new URLSearchParams({ next: back })}`;
}

/** Lets go of what belongs to the User who was signed in, so the next one sees none of it. */
function forgetUser() {
  resetBoards();
  resetMarks();
}

/**
 * @param {boolean} ended Whether the User was signed in until now.
 */
function sendToSignIn(ended) {
  setUser(null);
  forgetUser();
  forgetPages();
  if (ended) setNotice('Your session ended. Sign in again.');
  navigate(signInUrl(), { replace: true });
}

setUnauthorizedHandler(() => {
  if (!isOpen(location.pathname)) sendToSignIn(currentUser() !== null);
});

// `signOut` never throws: the User is signed out here whichever way it went.
onSignOut(() => {
  signOut()
    .then(() => {
      forgetUser();
      forgetPages();
      navigate('/sign-in');
    })
    .catch((error) => {
      console.error(error);
      showFailure(error);
    });
});

let latest = 0;
let first = true;
/** The page on screen, which lets go of its listeners and observers when another replaces it. @type {import("./router.js").Page | undefined} */
let shown;
keepWith(() => shown?.save?.());

/** Puts a failure on the page in place of whatever is there, which is let go of. @param {unknown} error */
function showFailure(error) {
  shown?.dispose?.();
  shown = undefined;
  setLine(null);
  main.replaceChildren(failure(asApiError(error), render).node);
}

async function draw() {
  const mine = ++latest;
  const url = new URL(location.href);
  const moved = !first;
  first = false;

  // What Back or Forward brings back of this history entry, if it was kept.
  const restored = restoredPage();
  /** @type {import('./router.js').Page} */
  let page;
  const was = currentUser() !== null;
  try {
    const user = await refreshSession();
    if (mine !== latest) return;
    if (!user && !isOpen(url.pathname)) return sendToSignIn(was);
    if (user && url.pathname === '/sign-in') {
      return navigate(safeNext(url.searchParams.get('next')), { replace: true });
    }
    const found = resolve(url.pathname);
    page = found
      ? await found.route.page({ url, match: found.match, restored: restored?.state })
      : notFound();
  } catch (error) {
    if (mine !== latest) return;
    page = failure(asApiError(error), render);
  }
  if (mine !== latest) return page.dispose?.();

  shown?.dispose?.();
  shown = page;
  main.replaceChildren(page.node);
  document.title = `${page.title} · ${SITE}`;
  arrive();
  showDock(currentUser()?.display_name ?? null);
  setLine(page.line ?? null);
  markPlace(url.pathname);
  pageShown();
  page.attached?.();
  scrollTo(0, restored?.y ?? 0);
  if (moved && !(restored && page.restoreFocus?.())) {
    const target = page.focus?.() ?? page.node.querySelector('h1') ?? main;
    /** @type {HTMLElement} */ (target).focus({ preventScroll: true });
  }
}

/** Draws the page for the address. Whatever goes wrong shows as the page's failure. */
function render() {
  draw().catch((error) => {
    console.error(error);
    showFailure(error);
  });
}

start(render);
