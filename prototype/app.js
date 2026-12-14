// The prototype of runway-site's UI: one ES module the browser runs as it is,
// with no build step. It talks only to /api on its own origin (README.md).

const SITE = 'runway';
const GUIDANCE =
  'Choose a long password you do not use anywhere else, at least 15 characters; a password manager can make and remember one for you.';

/* ---------- helpers ---------- */

const RAW = Symbol('raw');
const raw = (s) => ({ [RAW]: s });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const out = (v) => (v == null || v === false ? '' : Array.isArray(v) ? v.map(out).join('') : v[RAW] ?? esc(v));
const html = (strings, ...vals) => raw(strings.reduce((s, str, i) => s + str + (i < vals.length ? out(vals[i]) : ''), ''));
const el = (h) => {
  const t = document.createElement('template');
  t.innerHTML = (h[RAW] ?? h).trim();
  return t.content.firstElementChild;
};
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const bool = (b) => (b ? 'true' : 'false');
let uid = 0;

/* ---------- the catalogue's codes, named ---------- */

const TERM = { spring_summer: 'Spring / Summer', fall_winter: 'Fall / Winter', prefall: 'Prefall', cruise: 'Cruise', year_only: 'Year alone' };
const CATEGORY = { ready_to_wear: 'Ready-to-Wear', haute_couture: 'Haute Couture', swim: 'Swim', bridal: 'Bridal' };
const GENDER = { women: 'Women', men: 'Men' };
const KIND = { runway: 'Runway', details: 'Details', atmosphere: 'Atmosphere', backstage: 'Backstage', lookbook: 'Lookbook' };
const seasonName = (s) => (s.term === 'year_only' ? `${s.year}` : `${TERM[s.term]} ${s.year}`);
const placeLine = (c) => [CATEGORY[c.category], GENDER[c.gender], c.city?.name].filter(Boolean).join(' · ');
const kindWord = (kind) => (kind === 'runway' ? 'Look' : KIND[kind]);
const lookName = (img) => `${kindWord(img.image_collection.kind)} ${img.position + 1}`;
const altText = (img) => `${img.collection.designer.name}, ${seasonName(img.collection.season)}, ${lookName(img)}`;
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const wait = (s) => (s > 90 ? count(Math.ceil(s / 60), 'minute') : count(Math.max(1, s), 'second'));

/* ---------- the API ---------- */

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw { status: 0, code: 'offline', message: 'the site did not answer' };
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.ok) return data;
  const e = data?.error ?? {};
  const err = {
    status: res.status,
    code: e.code ?? 'internal',
    message: e.message ?? res.statusText,
    guidance: e.guidance,
    retryAfter: Number(res.headers.get('retry-after')) || 0,
  };
  if (err.code === 'unauthorized' && me) signedOut();
  throw err;
}
// An unset filter is left out of the query, as a browser's GET form would.
const query = (q) => {
  const p = new URLSearchParams(Object.entries(q).filter(([, v]) => v != null && v !== ''));
  return p.size ? `?${p}` : '';
};
const get = (path, q = {}) => api('GET', path + query(q));

const BAD_LINK = {
  invalid_filter: 'it asks for a filter the catalogue doesn’t have',
  invalid_order: 'it asks for an order the Feed doesn’t have',
  invalid_cursor: 'it points to a place in a list that this site never gave out',
  invalid_limit: 'it asks for a page size the site doesn’t give',
};
function says(err) {
  switch (err.status) {
    case 0: return 'The site didn’t answer. Check your connection, then try again.';
    case 400: return `This link is wrong: ${BAD_LINK[err.code] ?? 'the site can’t read part of it'}.`;
    case 404: return 'There’s nothing here: it doesn’t exist, or the catalogue has taken it out.';
    case 429: return `Too many tries for now. Wait ${wait(err.retryAfter)}, then try again.`;
    case 502: return 'The catalogue isn’t answering right now.';
    case 504: return 'The catalogue took too long to answer.';
    default: return 'Something went wrong on the site.';
  }
}
const retryable = (err) => !err.status || [0, 500, 502, 504].includes(err.status);
const SAYS = {
  invalid_credentials: 'That email address and password don’t match an account.',
  user_disabled: 'This account is disabled. Ask the person who runs the site.',
  invalid_email: 'That isn’t an email address the site can use.',
  invalid_display_name: 'A name is 1 to 50 characters.',
  invalid_name: 'A Board’s name is 1 to 100 characters.',
  board_name_taken: 'You already have a Board with that name.',
  wrong_password: 'That password isn’t right.',
  invalid_token: 'This link doesn’t work: it’s unknown, used already, or too old.',
  password_too_short: 'That password is too short: it needs at least 15 characters.',
  password_too_long: 'That password is too long: 1024 characters at most.',
  password_too_common: 'That password is too common, or has turned up in a data breach. Choose another.',
};
const fieldSays = (err) =>
  err.code === 'password_too_common' && /email/.test(err.message)
    ? 'A password can’t be your email address, or the part before the @.'
    : SAYS[err.code] ?? says(err);

/* ---------- what the User has done in this tab ---------- */

let me; // the signed-in User; undefined until /api/me answers, null when signed out
const known = new Map(); // Image id → the Image item as the API last gave it
const marks = new Map(); // Image id → { liked, board_ids } as the User last set them here
const boardNames = new Map();
let boardsCache = null;
const myBoards = () =>
  (boardsCache ??= get('/boards').then(
    (r) => {
      for (const b of r.items) boardNames.set(b.id, b.name);
      return r.items;
    },
    (err) => {
      boardsCache = null;
      throw err;
    },
  ));
const view = {
  get: () => (localStorage.getItem('view') === 'one' ? 'one' : 'grid'),
  set: (v) => {
    localStorage.setItem('view', v);
    dispatchEvent(new Event('view'));
  },
};

const marked = (img) => ({ ...img, ...marks.get(img.id) });
function setMark(id, change) {
  const m = marked(known.get(id));
  marks.set(id, { liked: m.liked, board_ids: m.board_ids, ...change });
  for (const node of $$(`[data-id="${id}"]`)) paint(node);
  dispatchEvent(new CustomEvent('mark', { detail: id }));
}
function paint(node) {
  const img = marked(known.get(Number(node.dataset.id)));
  const n = img.board_ids.length;
  const names = img.board_ids.map((b) => boardNames.get(b));
  for (const b of $$('.like', node)) {
    b.setAttribute('aria-pressed', bool(img.liked));
    b.textContent = img.liked ? 'Liked' : 'Like';
  }
  for (const b of $$('.save', node)) {
    b.classList.toggle('yours', n > 0);
    b.textContent = n ? `On ${count(n, 'Board')}` : 'Save';
  }
  for (const m of $$('.marks', node)) m.textContent = [img.liked && 'Liked', n && `On ${count(n, 'Board')}`].filter(Boolean).join(' · ');
  for (const m of $$('.on', node)) m.textContent = n && names.every(Boolean) ? `On ${names.join(', ')}` : '';
}

async function toggleLike(id) {
  const was = marked(known.get(id)).liked;
  setMark(id, { liked: !was });
  try {
    await api(was ? 'DELETE' : 'PUT', `/images/${id}/like`);
  } catch (err) {
    setMark(id, { liked: was });
    tell(`${lookName(known.get(id))} isn’t ${was ? 'un-Liked' : 'Liked'}. ${says(err)}`);
  }
}
async function toggleSave(id, board) {
  const flip = (on) => {
    const ids = marked(known.get(id)).board_ids.filter((b) => b !== board);
    setMark(id, { board_ids: on ? [...ids, board] : ids });
  };
  const on = marked(known.get(id)).board_ids.includes(board);
  flip(!on);
  boardsCache = null;
  try {
    await api(on ? 'DELETE' : 'PUT', `/boards/${board}/saves/${id}`);
  } catch (err) {
    flip(on);
    tell(`${lookName(known.get(id))} ${on ? 'is still on' : 'isn’t on'} ${boardNames.get(board) ?? 'that Board'}. ${says(err)}`);
  }
}

/* ---------- the dock: where you are, and the way to the rest ---------- */

const main = document.getElementById('page');
const dock = document.getElementById('dock');
// Frames size themselves to the room above the dock, measured while it is open.
new ResizeObserver(() => dock.classList.contains('tucked') || document.documentElement.style.setProperty('--dock-h', `${dock.offsetHeight}px`)).observe(dock);
let tellTimer;
function tell(text, action) {
  const p = $('.status', dock);
  p.replaceChildren(text);
  if (action) {
    const b = el(html`<button class="btn" type="button">${action.label}</button>`);
    b.onclick = () => {
      p.replaceChildren();
      action.run();
    };
    p.append(' ', b);
  }
  clearTimeout(tellTimer);
  tellTimer = setTimeout(() => p.replaceChildren(), action ? 12000 : 7000);
}
const paintMe = () => ($('.me', dock).textContent = me.display_name);
const viewSwitch = () =>
  html`<p class="views" role="group" aria-label="See the Images">${[['grid', 'Grid'], ['one', 'One at a time']].map(
    ([v, t]) => html`<button type="button" class="btn" data-view="${v}" aria-pressed="${bool(view.get() === v)}">${t}</button>`,
  )}</p>`;
let lastY = 0;
addEventListener('scroll', () => {
  dock.classList.toggle('tucked', scrollY > lastY && scrollY > 200);
  lastY = scrollY;
}, { passive: true });
$('.sign-out', dock).onclick = async () => {
  try {
    await api('POST', '/sign-out');
  } catch {
    // Signed out on this side either way.
  }
  me = null;
  marks.clear();
  pages.clear();
  boardsCache = null;
  go('/sign-in');
};

/* ---------- the router ---------- */

const OPEN = /^\/(sign-in|sign-up|verify-email|reset-password)$/;
const pages = new Map(); // history key → the page as it was left, so Back finds its place
let seq = 0;
let key = 0;
let top = 0;

function go(url, replace = false) {
  if (!replace) stash();
  history[replace ? 'replaceState' : 'pushState']({ key: (key = ++top) }, '', url);
  render();
}
function stash() {
  const node = main.firstElementChild;
  if (node && !node.classList.contains('loading-page')) pages.set(key, { node, y: scrollY });
  for (const k of [...pages.keys()].slice(0, -8)) pages.delete(k);
}
addEventListener('popstate', (e) => {
  stash();
  key = e.state?.key ?? 0;
  const hit = me && pages.get(key);
  if (!hit) return render();
  pages.delete(key);
  show(hit.node);
  requestAnimationFrame(() => scrollTo(0, hit.y));
});
function signedOut() {
  me = null;
  pages.clear();
  if (!OPEN.test(location.pathname)) {
    go(`/sign-in${query({ next: location.pathname + location.search + location.hash })}`, true);
  }
}
const safeNext = (n) => (n && n.startsWith('/') && !n.startsWith('//') ? n : '/');

function show(node) {
  main.replaceChildren(node);
  document.title = node.dataset.title ? `${node.dataset.title} · ${SITE}` : SITE;
  $('.line', dock).replaceChildren(...(node.line ? [node.line] : []));
  for (const b of $$('[data-view]')) b.setAttribute('aria-pressed', bool(b.dataset.view === view.get()));
  for (const n of $$('[data-id]', node)) if (known.has(Number(n.dataset.id))) paint(n);
  const path = location.pathname;
  for (const a of $$('.places a', dock)) {
    const href = a.getAttribute('href');
    const here = path === href || (href !== '/' && path.startsWith(`${href}/`));
    if (here) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  dock.hidden = !me;
}

async function render() {
  const mine = ++seq;
  const url = new URL(location.href);
  const route = ROUTES.find(([re]) => re.test(url.pathname));
  const [re, page] = route ?? [null, notFoundPage];
  if (!OPEN.test(url.pathname) && !me) {
    return go(`/sign-in${query({ next: url.pathname + url.search + url.hash })}`, true);
  }
  if (me && /^\/sign-(in|up)$/.test(url.pathname)) return go('/', true);
  const waiting = el(html`<div class="loading-page"></div>`);
  waiting.append(timer());
  main.replaceChildren(waiting);
  scrollTo(0, 0);
  let node;
  try {
    node = await page({
      params: re ? url.pathname.match(re).slice(1) : [],
      q: url.searchParams,
      hash: new URLSearchParams(url.hash.slice(1)),
    });
  } catch (err) {
    if (err.code === 'unauthorized') return;
    if (!err.status) console.error(err);
    node = errorPage(err);
  }
  if (mine === seq) show(node);
}

document.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]');
  if (act) {
    const id = Number(act.closest('[data-id]').dataset.id);
    return act.dataset.act === 'like' ? toggleLike(id) : openSave(id);
  }
  const v = e.target.closest('[data-view]');
  if (v) {
    view.set(v.dataset.view);
    for (const b of $$('[data-view]')) b.setAttribute('aria-pressed', bool(b.dataset.view === v.dataset.view));
    return;
  }
  const reveal = e.target.closest('.reveal');
  if (reveal) {
    const input = $('input', reveal.closest('.pw'));
    const shown = input.type === 'password';
    input.type = shown ? 'text' : 'password';
    reveal.setAttribute('aria-pressed', bool(shown));
    reveal.textContent = shown ? 'Hide' : 'Show';
    return;
  }
  const a = e.target.closest('a[href]');
  if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (a.target || a.origin !== location.origin || a.hasAttribute('download')) return;
  e.preventDefault();
  go(a.pathname + a.search + a.hash);
});
// A photograph exposes as it arrives: it comes up out of the dark once.
document.addEventListener('load', (e) => e.target.tagName === 'IMG' && e.target.classList.add('in'), true);
document.addEventListener('animationend', (e) => e.target.classList?.remove('in'), true);
document.addEventListener('error', (e) => {
  if (e.target.tagName === 'IMG') e.target.closest('.shot .pic, .thumb, .cover')?.classList.add('broken');
}, true);

/* ---------- shared pieces ---------- */

// Counts the seconds a request has been open, as a camera counts a long exposure.
function timer(label = 'Loading') {
  const node = el(html`<p class="timer"><span>${label}</span> <span class="s" aria-hidden="true">0.0 s</span></p>`);
  const t0 = performance.now();
  let seen = false;
  const tick = () => {
    if (node.isConnected) seen = true;
    else if (seen || performance.now() - t0 > 120000) return;
    $('.s', node).textContent = `${((performance.now() - t0) / 1000).toFixed(1)} s`;
    setTimeout(tick, 100);
  };
  tick();
  return node;
}

// Type set on the arc a light leaves across a long exposure: used where the site has
// no photograph to show, signed out or with nothing in a list. The arc starts on the
// axis (60 of 1000 is 6vw) and climbs to the right edge.
function curve(text, tag = 'h1') {
  const id = `arc${++uid}`;
  const size = Math.min(170, 970 / (text.length * 0.8));
  return html`<${raw(tag)} class="curve"><svg viewBox="0 0 1000 440" preserveAspectRatio="xMinYMax meet" aria-hidden="true" focusable="false"><path id="${id}" d="M60 400A2000 2000 0 0 1 1000 170" fill="none"/><text font-size="${size.toFixed(1)}"><textPath href="#${id}" textLength="950" lengthAdjust="spacingAndGlyphs">${text}</textPath></text></svg><span class="sr">${text}</span></${raw(tag)}>`;
}
const door = (title, body) => el(html`<div class="door" data-title="${title}">${curve(title)}<div class="low">${body}</div></div>`);
const emptyNode = (title, text) => el(html`<div class="empty">${curve(title, 'p')}<p class="text">${text}</p></div>`);

function thumb(img) {
  if (!img) return html`<span class="thumb none">No image to show</span>`;
  const t = img.renditions.thumbnail;
  return html`<span class="thumb"><img src="${t.url}" width="${t.width}" height="${t.height}" alt="" loading="lazy" decoding="async"></span>`;
}

function gridItem(img) {
  const t = img.renditions.thumbnail;
  const c = img.collection;
  return el(html`<article class="shot" data-id="${img.id}" data-r="${t.height / t.width}">
    <a class="pic" href="/images/${img.id}"><img src="${t.url}" width="${t.width}" height="${t.height}" alt="${altText(img)}" loading="lazy" decoding="async"></a>
    <p class="marks"></p>
    <div class="over">
      <p class="who"><a href="/designers/${c.designer.id}">${c.designer.name}</a></p>
      <p class="when"><a href="/collections/${c.id}">${seasonName(c.season)}</a> · ${lookName(img)}</p>
      <p class="acts"><button type="button" class="btn like" data-act="like">Like</button> <button type="button" class="btn save" data-act="save">Save</button></p>
    </div>
  </article>`);
}

function frame(img, alone = false) {
  const f = img.renditions.full;
  const c = img.collection;
  const link = alone
    ? html`href="${f.url}" target="_blank" rel="noopener" title="Open the full photograph"`
    : html`href="/images/${img.id}"`;
  return el(html`<article class="frame" data-id="${img.id}" style="--r:${f.width / f.height}">
    <a class="pic" ${link} style="background-image:url('${img.renditions.thumbnail.url}')"><img src="${f.url}" width="${f.width}" height="${f.height}" alt="${altText(img)}" ${alone ? '' : raw('loading="lazy"')} decoding="async"></a>
    <div class="data">
      <p class="marker">${lookName(img)}</p>
      <p class="who"><a href="/designers/${c.designer.id}">${c.designer.name}</a></p>
      <p class="when"><a href="/collections/${c.id}">${seasonName(c.season)}</a></p>
      <p class="small">${placeLine(c)}${img.image_collection.kind === 'runway' ? '' : ` · ${KIND[img.image_collection.kind]}`}</p>
      <p class="acts"><button type="button" class="btn like" data-act="like">Like</button> <button type="button" class="btn save" data-act="save">Save</button></p>
      <p class="on small"></p>
    </div>
  </article>`);
}

// A whole show at once: every image of the first page laid over the others, each
// at 1/(n+1) so the stack is their mean, as a long exposure of the runway would be.
function exposure(imgs) {
  const first = imgs[0];
  const last = imgs[imgs.length - 1];
  const kind = first.image_collection.kind;
  const words = kind === 'runway' ? 'Looks' : KIND[kind];
  const span = imgs.length > 1 ? `${words} ${first.position + 1} to ${last.position + 1}` : lookName(first);
  return el(html`<figure class="exposure">
    <div class="stack" role="img" aria-label="${span}, laid over each other">${imgs.map(
      (img, i) => html`<img src="${img.renditions.thumbnail.url}" alt="" style="opacity:${(1 / (i + 1)).toFixed(4)}">`,
    )}</div>
    <figcaption>${span}, laid over each other</figcaption>
  </figure>`);
}

const failTitle = (err) => (err.status === 400 ? 'Wrong link' : [0, 502, 504].includes(err.status) ? 'No answer' : 'Something broke');
// A list that fails before it shows anything says so as large as an empty list would.
function failNode(err, badLink, retry, alone = false) {
  const node = el(alone
    ? html`<div class="fail empty">${curve(failTitle(err), 'p')}<p class="text">${says(err)}</p></div>`
    : html`<div class="fail"><p class="err">${says(err)}</p></div>`);
  if (err.status === 400 && badLink) node.append(el(html`<p><a class="btn" href="${badLink.href}">${badLink.text}</a></p>`));
  else if (retryable(err)) {
    const p = el(html`<p><button class="btn" type="button">Try again</button></p>`);
    p.firstElementChild.onclick = retry;
    node.append(p);
  }
  return node;
}

/* ---------- lists, paged by cursor ---------- */

function pager({ load, draw, empty, end, badLink, done }) {
  const tail = el(html`<div class="tail" aria-live="polite"></div>`);
  const st = { cursor: undefined, ended: false, busy: false, error: null, count: 0, pages: 0 };
  const near = () => tail.isConnected && tail.getBoundingClientRect().top < innerHeight + 1600;
  new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && more(), { rootMargin: '0px 0px 1600px 0px' }).observe(tail);
  async function more() {
    if (st.busy || st.ended || st.error) return;
    st.busy = true;
    tail.replaceChildren(timer());
    try {
      const page = await load(st.cursor);
      draw(page.items, st.pages++ === 0);
      st.count += page.items.length;
      st.cursor = page.next_cursor;
      st.ended = page.next_cursor == null;
    } catch (err) {
      st.error = err;
    }
    st.busy = false;
    if (st.error?.code === 'unauthorized') return;
    if (st.error) {
      tail.replaceChildren(failNode(st.error, badLink, () => {
        st.error = null;
        more();
      }, st.count === 0));
    } else if (st.ended) {
      tail.replaceChildren(st.count ? el(html`<p class="end">${typeof end === 'function' ? end() : end}</p>`) : empty());
      done?.();
    } else {
      // A short page, even an empty one, still has a cursor: keep going while the end is near.
      tail.replaceChildren();
      requestAnimationFrame(() => near() && more());
    }
  }
  return { tail, st };
}

const GAP = 8;
const COLUMN = 236;
function imageList({ load, empty, end, badLink, keep, onDrop, onFirst, current, expected }) {
  const root = el(html`<section class="images"><div class="items"></div></section>`);
  const box = root.firstElementChild;
  const items = [];
  let mode = view.get();
  let p;
  let width = 0;
  let cw;
  let hs;
  const cap = () => parseFloat(getComputedStyle(box).getPropertyValue('--cap')) || 0;
  const node = (img) => {
    known.set(img.id, img);
    const n = mode === 'grid' ? gridItem(img) : frame(img);
    if (img.id === current) n.classList.add('current');
    paint(n);
    return n;
  };
  const ghosts = () => {
    const n = p?.st.ended && expected ? Math.min(12, expected() - items.length) : 0;
    return Array.from({ length: Math.max(0, n) }, () => el(html`<div class="ghost" data-r="1.5" aria-hidden="true"></div>`));
  };
  function place(nodes) {
    if (mode !== 'grid' || !box.clientWidth) return;
    if (!hs || box.clientWidth !== width) {
      width = box.clientWidth;
      const cols = Math.max(2, Math.round((width + GAP) / (COLUMN + GAP)));
      cw = (width - GAP * (cols - 1)) / cols;
      hs = Array(cols).fill(0);
      nodes = [...box.children];
    }
    const extra = cap();
    for (const n of nodes) {
      const h = cw * Number(n.dataset.r) + (n.classList.contains('ghost') ? 0 : extra);
      const c = hs.indexOf(Math.min(...hs));
      Object.assign(n.style, { width: `${cw}px`, height: `${h}px`, transform: `translate(${c * (cw + GAP)}px, ${hs[c]}px)` });
      hs[c] += h + GAP;
    }
    box.style.height = `${Math.max(0, ...hs) - GAP}px`;
  }
  function redraw() {
    box.className = `items ${mode}`;
    box.style.height = '';
    hs = null;
    box.replaceChildren(...items.map(node), ...ghosts());
    place([...box.children]);
  }
  new ResizeObserver(() => box.clientWidth !== width && place([])).observe(box);
  addEventListener('view', () => {
    const anchor = root.isConnected && [...box.children].find((n) => {
      const r = n.getBoundingClientRect();
      return n.dataset.id && r.bottom > 80 && r.top < innerHeight;
    });
    mode = view.get();
    redraw();
    if (anchor) $(`[data-id="${anchor.dataset.id}"]`, box)?.scrollIntoView({ block: 'start' });
  });
  // ponytail: the listener outlives the page; fine for a prototype's few pages.
  addEventListener('mark', (e) => {
    const i = keep ? items.findIndex((x) => x.id === e.detail) : -1;
    if (i < 0 || keep(marked(items[i]))) return;
    const [img] = items.splice(i, 1);
    $(`[data-id="${img.id}"]`, box)?.remove();
    hs = null;
    place([...box.children]);
    onDrop?.(img, i);
  });
  p = pager({
    load,
    empty,
    end,
    badLink,
    draw(page, first) {
      items.push(...page);
      const nodes = page.map(node);
      box.append(...nodes);
      place(nodes);
      if (first) onFirst?.(page);
    },
    done() {
      const g = ghosts();
      box.append(...g);
      place(g);
    },
  });
  box.className = `items ${mode}`;
  root.append(p.tail);
  return {
    root,
    items,
    put(img, i) {
      items.splice(i, 0, img);
      redraw();
    },
  };
}

/* ---------- dialogs, low and to the left like the dock ---------- */

function panel(label, ...content) {
  const d = el(html`<dialog class="panel" aria-label="${label}"><div class="inner"></div></dialog>`);
  $('.inner', d).append(...content);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => e.target === d && d.close());
  d.showModal();
  return d;
}

function choose(label, options, current) {
  return new Promise((resolve) => {
    const list = el(html`<ul class="choices">${options.map((o) =>
      o.head
        ? html`<li class="group">${o.head}</li>`
        : html`<li><button type="button" class="choice" data-v="${o.value}" aria-pressed="${bool(o.value === current)}">${o.text}</button></li>`,
    )}</ul>`);
    const done = el(html`<p class="close"><button type="button" class="quiet">Close</button></p>`);
    const d = panel(label, el(html`<h2>${label}</h2>`), list, done);
    let picked;
    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      picked = b.dataset.v;
      d.close();
    });
    done.onclick = () => d.close();
    d.addEventListener('close', () => resolve(picked));
  });
}

function chooseDesigner(current) {
  return new Promise((resolve) => {
    const form = el(html`<form class="find"><label for="pick-q">Find a Designer</label><input id="pick-q" name="q" type="search" autocomplete="off" placeholder="Any part of a name"></form>`);
    const list = el(html`<ul class="choices"></ul>`);
    const d = panel('Designer', el(html`<h2>Designer</h2>`), form, list);
    let picked;
    let n = 0;
    let t;
    const draw = async () => {
      const mine = ++n;
      try {
        const r = await get('/designers', { q: form.q.value.trim() });
        if (mine !== n) return;
        const all = [{ id: '', name: 'Any Designer' }, ...r.items.slice(0, 10)];
        list.replaceChildren(...all.map((x) => el(html`<li><button type="button" class="choice" data-v="${x.id}" aria-pressed="${bool(String(x.id) === (current ?? ''))}">${x.name}</button></li>`)));
      } catch (err) {
        if (mine === n) list.replaceChildren(el(html`<li class="err">${says(err)}</li>`));
      }
    };
    form.q.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(draw, 200);
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      $('[data-v]:not([data-v=""])', list)?.click();
    });
    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      picked = b.dataset.v;
      d.close();
    });
    d.addEventListener('close', () => resolve(picked));
    draw();
  });
}

function confirmPanel(title, text, yes) {
  return new Promise((resolve) => {
    const body = el(html`<div><p>${text}</p><p class="acts"><button type="button" class="btn go">${yes}</button> <button type="button" class="btn">Keep it</button></p></div>`);
    const d = panel(title, el(html`<h2>${title}</h2>`), body);
    let ok = false;
    const [yesButton, noButton] = $$('button', body);
    yesButton.onclick = () => {
      ok = true;
      d.close();
    };
    noButton.onclick = () => d.close();
    noButton.focus();
    d.addEventListener('close', () => resolve(ok));
  });
}

async function openSave(id) {
  const img = known.get(id);
  const list = el(html`<ul class="choices boards-pick"></ul>`);
  const form = el(html`<form class="new-board"><label for="nb-${++uid}">A new Board</label><span class="row-in"><input id="nb-${uid}" name="name" required maxlength="100" autocomplete="off"><button class="btn">Make it and Save</button></span><p class="msg" role="status"></p></form>`);
  const done = el(html`<p class="close"><button type="button" class="btn">Done</button></p>`);
  const d = panel('Save to Boards', el(html`<h2>Save ${lookName(img)} by ${img.collection.designer.name} to</h2>`), list, form, done);
  done.firstElementChild.onclick = () => d.close();
  const draw = (all) => {
    const on = marked(known.get(id)).board_ids;
    list.replaceChildren(...all.map((b) => el(html`<li><button type="button" class="choice pick" data-b="${b.id}" aria-pressed="${bool(on.includes(b.id))}">${b.name}</button></li>`)));
    if (!all.length) list.replaceChildren(el(html`<li class="note">You have no Boards yet. Name one below.</li>`));
  };
  let all = [];
  list.replaceChildren(el(html`<li></li>`));
  list.firstElementChild.append(timer());
  try {
    all = await myBoards();
    draw(all);
  } catch (err) {
    list.replaceChildren(el(html`<li class="err">${says(err)}</li>`));
  }
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-b]');
    if (!b) return;
    await toggleSave(id, Number(b.dataset.b));
    draw(all);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('.msg', form);
    msg.className = 'msg';
    msg.replaceChildren();
    try {
      const b = await api('POST', '/boards', { name: form.elements.namedItem('name').value.trim() });
      boardNames.set(b.id, b.name);
      all = [b, ...all];
      form.reset();
      await toggleSave(id, b.id);
      draw(all);
    } catch (err) {
      if (err.code === 'unauthorized') return;
      msg.className = 'msg err';
      msg.textContent = fieldSays(err);
    }
  });
}

/* ---------- the Feed ---------- */

const FILTERS = ['kind', 'designer', 'season_year', 'season_term', 'category', 'gender', 'city', 'order'];

function feedLine(f, names) {
  const season =
    f.season_year && f.season_term ? seasonName({ year: f.season_year, term: f.season_term })
      : f.season_year ? f.season_year
        : f.season_term ? `every ${TERM[f.season_term] ?? f.season_term}` : null;
  const parts = [
    ['kind', f.kind === 'all' ? 'Images of every kind' : `${KIND[f.kind ?? 'runway'] ?? f.kind} images`, ''],
    f.designer && ['designer', `by ${names.designer ?? '…'}`, ' '],
    season && ['season', `from ${season}`, ' '],
    f.category && ['category', CATEGORY[f.category] ?? f.category, ', '],
    f.gender && ['gender', GENDER[f.gender] ?? f.gender, ', '],
    f.city && ['city', `shown in ${names.city ?? '…'}`, ', '],
    ['order', f.order === 'newest' ? 'newest Season first' : 'shuffled', ', '],
  ].filter(Boolean);
  const unset = [
    !f.designer && ['designer', 'Designer'],
    !season && ['season', 'Season'],
    !f.category && ['category', 'Category'],
    !f.gender && ['gender', 'Women or men'],
    !f.city && ['city', 'City'],
  ].filter(Boolean);
  const line = el(html`<div class="feedline">
    <p class="sentence">${parts.map(([k, t, sep]) => html`${sep}<button type="button" class="phrase" data-filter="${k}">${t}</button>`)}.</p>
    ${unset.length ? html`<p class="narrow">Narrow it by ${unset.map(([k, t], i) => html`${i ? ', ' : ''}<button type="button" class="quiet" data-filter="${k}">${t}</button>`)}</p>` : ''}
    ${viewSwitch()}
  </div>`);
  line.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    try {
      const next = await pickFilter(b.dataset.filter, f);
      if (next) go(`/${query(next)}`);
    } catch (err) {
      tell(says(err));
    }
  });
  return line;
}

async function pickFilter(which, f) {
  const any = (value) => value || undefined;
  const pick = async (label, options, key, fallback = '') => {
    const v = await choose(label, options, f[key] ?? fallback);
    return v === undefined ? undefined : { ...f, [key]: any(v === fallback ? '' : v) };
  };
  const named = (names, anyText) => [{ value: '', text: anyText }, ...Object.entries(names).map(([value, text]) => ({ value, text }))];
  switch (which) {
    case 'kind':
      return pick('Kind of image', [...named(KIND, '').slice(1), { value: 'all', text: 'Every kind' }], 'kind', 'runway');
    case 'order':
      return pick('Order', [
        { value: 'shuffle', text: 'Shuffled, from a fresh place each time' },
        { value: 'newest', text: 'Newest Season first' },
      ], 'order', 'shuffle');
    case 'category':
      return pick('Category', named(CATEGORY, 'Every Category'), 'category');
    case 'gender':
      return pick('Women or men', named(GENDER, 'Both'), 'gender');
    case 'city': {
      const { items } = await get('/cities');
      return pick('City', [{ value: '', text: 'Every City' }, ...items.map((c) => ({ value: String(c.id), text: `${c.name}, ${c.country}` }))], 'city');
    }
    case 'designer': {
      const v = await chooseDesigner(f.designer);
      return v === undefined ? undefined : { ...f, designer: any(v) };
    }
    case 'season': {
      const { items } = await get('/seasons');
      const years = [...new Set(items.map((s) => s.year))];
      const terms = Object.keys(TERM).filter((t) => items.some((s) => s.term === t));
      const now = `${f.season_year ?? ''}|${f.season_term ?? ''}`;
      const v = await choose('Season', [
        { value: '|', text: 'Every Season' },
        { head: 'One Season' },
        ...items.map((s) => ({ value: `${s.year}|${s.term}`, text: seasonName(s) })),
        { head: 'A whole year' },
        ...years.map((y) => ({ value: `${y}|`, text: `${y}` })),
        { head: 'One term, every year' },
        ...terms.map((t) => ({ value: `|${t}`, text: TERM[t] })),
      ], now);
      if (v === undefined) return undefined;
      const [year, term] = v.split('|');
      return { ...f, season_year: any(year), season_term: any(term) };
    }
  }
}

async function feedPage({ q }) {
  const f = Object.fromEntries(FILTERS.map((k) => [k, q.get(k)]).filter(([, v]) => v));
  const names = {};
  const node = el(html`<div class="page feed" data-title="Feed"><h1 class="sr">The Feed</h1></div>`);
  const list = imageList({
    load: (cursor) => get('/images', { ...f, cursor }),
    empty: () => emptyNode('Nothing fits', 'No Image fits every filter in the line below. Change one of them, or open the Feed without filters from Feed in the dock.'),
    end: 'That’s every Image that fits.',
    badLink: { href: '/', text: 'Open the Feed without it' },
  });
  node.append(list.root);
  node.line = feedLine(f, names);
  const lookups = [];
  if (/^\d+$/.test(f.designer ?? '')) {
    lookups.push(get(`/designers/${f.designer}`).then((d) => (names.designer = d.name), () => (names.designer = `Designer ${f.designer}`)));
  }
  if (/^\d+$/.test(f.city ?? '')) {
    lookups.push(get('/cities').then(
      (r) => (names.city = r.items.find((c) => String(c.id) === f.city)?.name ?? `City ${f.city}`),
      () => (names.city = `City ${f.city}`),
    ));
  }
  if (lookups.length) {
    Promise.all(lookups).then(() => {
      const fresh = feedLine(f, names);
      node.line.replaceWith(fresh);
      node.line = fresh;
    });
  }
  return node;
}

/* ---------- Designers ---------- */

function designerList(text) {
  const root = el(html`<section class="names ${text ? 'ranked' : 'az'}"><ol class="rows"></ol></section>`);
  const ol = root.firstElementChild;
  let letter = '';
  const p = pager({
    load: (cursor) => get('/designers', { q: text, cursor }),
    draw(page) {
      for (const d of page) {
        const initial = d.name.charAt(0).toUpperCase();
        if (!text && initial !== letter) {
          letter = initial;
          ol.append(el(html`<li class="letter" aria-hidden="true">${letter}</li>`));
        }
        ol.append(el(html`<li><a class="row" href="/designers/${d.id}">${thumb(d.cover)}<span class="name">${d.name}</span></a></li>`));
      }
    },
    empty: () => emptyNode('No Designers', 'The catalogue has no Designers to show yet.'),
    end: text ? 'That’s every Designer, the closest name first.' : 'That’s every Designer.',
    badLink: { href: '/designers', text: 'Open the Designers from A' },
  });
  root.append(p.tail);
  return root;
}

async function designersPage({ q }) {
  const text = q.get('q') ?? '';
  const node = el(html`<div class="page designers" data-title="Designers">
    <header class="head">
      <h1 class="huge">Designers</h1>
      <form class="find" role="search"><label for="find-q">Find one by name; the closest comes first</label><input id="find-q" name="q" type="search" autocomplete="off" value="${text}" placeholder="Any part of a name"></form>
    </header>
    <div class="slot"></div>
  </div>`);
  const form = $('form', node);
  const slot = $('.slot', node);
  slot.append(designerList(text));
  let t;
  form.addEventListener('submit', (e) => e.preventDefault());
  form.q.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const now = form.q.value.trim();
      history.replaceState(history.state, '', `/designers${query({ q: now })}`);
      slot.replaceChildren(designerList(now));
    }, 250);
  });
  return node;
}

async function designerPage({ params: [id] }) {
  const d = await get(`/designers/${id}`);
  // An id merged into another Designer answers with the one it became.
  if (String(d.id) !== id) history.replaceState(history.state, '', `/designers/${d.id}`);
  const all = query({ designer: d.id, kind: 'all', order: 'newest' });
  return el(html`<div class="page designer" data-title="${d.name}">
    <header class="head split">
      <div class="words">
        <h1 class="huge">${d.name}</h1>
        <p class="sub">${count(d.collections.length, 'Collection')}, newest first. <a href="/${raw(all)}">See every image of ${d.name} in the Feed</a></p>
      </div>
      ${d.cover ? html`<a class="cover" href="/images/${d.cover.id}"><img src="${d.cover.renditions.thumbnail.url}" width="${d.cover.renditions.thumbnail.width}" height="${d.cover.renditions.thumbnail.height}" alt="${altText(d.cover)}"></a>` : ''}
    </header>
    <ol class="collections">${d.collections.map((c) => html`<li><a class="row" href="/collections/${c.id}">${thumb(c.cover)}<span><span class="season">${seasonName(c.season)}</span><span class="small">${placeLine(c)}</span></span></a></li>`)}</ol>
  </div>`);
}

/* ---------- a Collection and its show ---------- */

async function collectionPage({ params: [id], q }) {
  const c = await get(`/collections/${id}`);
  const ics = c.image_collections;
  const show = ics.find((x) => String(x.id) === q.get('ic')) ?? ics.find((x) => x.kind === 'runway') ?? ics[0];
  const tab = (x) => {
    const same = ics.filter((y) => y.kind === x.kind);
    return same.length > 1 ? `${KIND[x.kind]} ${same.indexOf(x) + 1}` : KIND[x.kind];
  };
  const node = el(html`<div class="page collection" data-title="${c.designer.name}, ${seasonName(c.season)}">
    <header class="head split">
      <div class="words">
        <p class="sub top"><a href="/designers/${c.designer.id}">${c.designer.name}</a></p>
        <h1 class="huge">${seasonName(c.season)}</h1>
        <p class="sub">${placeLine(c)}</p>
        <p class="tabs">${ics.map((x) => html`<a href="/collections/${c.id}${raw(query({ ic: x.id }))}" ${x === show ? raw('aria-current="page"') : ''}>${tab(x)}</a> `)}</p>
      </div>
      <div class="exposure-slot"></div>
    </header>
  </div>`);
  if (!show) {
    node.append(emptyNode('No images', 'The catalogue has no images of this Collection to show.'));
    return node;
  }
  const list = imageList({
    load: (cursor) => get(`/image-collections/${show.id}/images`, { cursor }),
    empty: () => emptyNode('No images', 'The catalogue has no images of this kind to show.'),
    end: show.kind === 'runway' ? 'End of the show.' : 'That’s every image of this kind.',
    badLink: { href: `/collections/${c.id}`, text: 'Open the show from its first look' },
    onFirst: (page) => page.length && $('.exposure-slot', node).replaceChildren(exposure(page)),
  });
  node.append(list.root);
  node.line = el(html`<div>${viewSwitch()}</div>`);
  return node;
}

async function imagePage({ params: [id] }) {
  const img = await get(`/images/${id}`);
  known.set(img.id, img);
  const c = img.collection;
  const node = el(html`<div class="page image" data-title="${altText(img)}"></div>`);
  const big = frame(img, true);
  big.classList.add('big');
  node.append(big);
  node.append(el(html`<h2 class="show-head">The ${img.image_collection.kind === 'runway' ? 'show' : KIND[img.image_collection.kind].toLowerCase()}, in order: <a href="/collections/${c.id}${raw(query({ ic: img.image_collection.id }))}">${c.designer.name}, ${seasonName(c.season)}</a></h2>`));
  const list = imageList({
    load: (cursor) => get(`/image-collections/${img.image_collection.id}/images`, { cursor }),
    current: img.id,
    empty: () => emptyNode('Nothing else', 'The catalogue shows no other image of this set.'),
    end: img.image_collection.kind === 'runway' ? 'End of the show.' : 'That’s every image of this kind.',
  });
  node.append(list.root);
  node.line = el(html`<div>${viewSwitch()}</div>`);
  myBoards().then(() => paint(big), () => {});
  return node;
}

/* ---------- what is yours ---------- */

async function likesPage() {
  const node = el(html`<div class="page likes" data-title="Likes">
    <header class="head"><h1 class="huge"><span class="yours-type">Likes</span></h1><p class="sub">Newest Like first. Only you see them.</p></header>
  </div>`);
  const list = imageList({
    load: (cursor) => get('/likes', { cursor }),
    keep: (img) => img.liked,
    onDrop: (img, i) => tell(`${lookName(img)} by ${img.collection.designer.name} left your Likes.`, {
      label: 'Like it again',
      run: async () => {
        await toggleLike(img.id);
        if (marked(img).liked) list.put(img, i);
      },
    }),
    empty: () => emptyNode('Nothing Liked yet', 'Like an Image anywhere on the site and it shows up here, newest first.'),
    end: 'That’s every Like.',
    badLink: { href: '/likes', text: 'Open your Likes from the newest' },
  });
  node.append(list.root);
  node.line = el(html`<div>${viewSwitch()}</div>`);
  return node;
}

async function boardsPage() {
  boardsCache = null;
  const all = await myBoards();
  const node = el(html`<div class="page boards-page" data-title="Boards">
    <header class="head">
      <h1 class="huge">Boards</h1>
      <p class="sub">The one Saved to last comes first. Only you see them.</p>
      <form class="new-board"><label for="nb-page">A new Board</label><span class="row-in"><input id="nb-page" name="name" required maxlength="100" autocomplete="off"><button class="btn">Make it</button></span><p class="msg" role="status"></p></form>
    </header>
    ${all.length ? html`<ol class="boards">${all.map((b) => html`<li><a class="tile" href="/boards/${b.id}">${thumb(b.cover)}<span class="name">${b.name}</span><span class="small">${count(b.save_count, 'Save')}</span></a></li>`)}</ol>` : ''}
  </div>`);
  if (!all.length) node.append(emptyNode('No Boards yet', 'Name one above, or make one while you Save an Image.'));
  const form = $('form', node);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('.msg', form);
    try {
      await api('POST', '/boards', { name: form.elements.namedItem('name').value.trim() });
      boardsCache = null;
      go('/boards', true);
    } catch (err) {
      if (err.code === 'unauthorized') return;
      msg.className = 'msg err';
      msg.textContent = fieldSays(err);
    }
  });
  return node;
}

async function boardPage({ params: [id] }) {
  boardsCache = null;
  const b = (await myBoards()).find((x) => String(x.id) === id);
  if (!b) throw { status: 404, code: 'not_found', message: 'no such Board' };
  let total = b.save_count;
  const node = el(html`<div class="page board" data-title="${b.name}">
    <header class="head">
      <h1 class="huge"><span class="yours-type name">${b.name}</span></h1>
      <p class="sub"><span class="n">${count(total, 'Save')}</span>, newest first. Only you see this Board.</p>
      <p class="tools"><button type="button" class="btn rename">Rename</button> <button type="button" class="btn delete">Delete this Board</button></p>
    </header>
  </div>`);
  const recount = (by) => {
    total += by;
    $('.n', node).textContent = count(total, 'Save');
  };
  const hiddenNote = () => {
    const hidden = total - list.items.length;
    return `${hidden === 1 ? 'One more Save is' : `${hidden} more Saves are`} on this Board, but the catalogue has taken ${hidden === 1 ? 'that Image' : 'those Images'} out for now. ${hidden === 1 ? 'It comes' : 'They come'} back here if the catalogue puts ${hidden === 1 ? 'it' : 'them'} back.`;
  };
  const list = imageList({
    load: (cursor) => get(`/boards/${b.id}/saves`, { cursor }),
    keep: (img) => img.board_ids.includes(b.id),
    expected: () => total,
    onDrop: (img, i) => {
      recount(-1);
      tell(`${lookName(img)} by ${img.collection.designer.name} left ${b.name}.`, {
        label: 'Put it back',
        run: async () => {
          await toggleSave(img.id, b.id);
          if (!marked(img).board_ids.includes(b.id)) return;
          recount(1);
          list.put(img, i);
        },
      });
    },
    empty: () => (total > 0 ? el(html`<p class="end">${hiddenNote()}</p>`) : emptyNode('An empty Board', `Save an Image to ${b.name} from the Feed or any list, and it shows up here.`)),
    end: () => (total > list.items.length ? hiddenNote() : 'That’s every Save on this Board.'),
    badLink: { href: `/boards/${b.id}`, text: 'Open the Board from its newest Save' },
  });
  node.append(list.root);
  node.line = el(html`<div>${viewSwitch()}</div>`);
  $('.rename', node).onclick = () => {
    const form = el(html`<form><label for="rn-${++uid}">Name</label><span class="row-in"><input id="rn-${uid}" name="name" required maxlength="100" autocomplete="off" value="${b.name}"><button class="btn">Rename</button></span><p class="msg" role="status"></p></form>`);
    const d = panel('Rename the Board', el(html`<h2>Rename ${b.name}</h2>`), form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const r = await api('PATCH', `/boards/${b.id}`, { name: form.elements.namedItem('name').value.trim() });
        b.name = r.name;
        boardNames.set(b.id, r.name);
        boardsCache = null;
        $('.name', node).textContent = r.name;
        node.dataset.title = r.name;
        document.title = `${r.name} · ${SITE}`;
        d.close();
      } catch (err) {
        if (err.code === 'unauthorized') return;
        $('.msg', form).className = 'msg err';
        $('.msg', form).textContent = fieldSays(err);
      }
    });
  };
  $('.delete', node).onclick = async () => {
    const saves = total === 0 ? 'It has no Saves.'
      : `${total === 1 ? 'Its one Save goes' : `Its ${total} Saves go`} with it, for good. The Images stay Liked, and stay on your other Boards.`;
    const ok = await confirmPanel(`Delete ${b.name}?`, saves, 'Delete it');
    if (!ok) return;
    try {
      await api('DELETE', `/boards/${b.id}`);
      boardsCache = null;
      go('/boards', true);
      tell(`${b.name} is deleted.`);
    } catch (err) {
      if (err.code !== 'unauthorized') tell(`${b.name} isn’t deleted. ${says(err)}`);
    }
  };
  return node;
}

/* ---------- accounts ---------- */

const pwField = (name, label, ac, guide = false) => {
  const id = `${name}-${++uid}`;
  return html`<div class="pw"><label for="${id}">${label}</label><span class="row-in"><input id="${id}" type="password" name="${name}" autocomplete="${ac}" required ${guide ? raw(`aria-describedby="g-${id}"`) : ''}><button type="button" class="btn reveal" aria-pressed="false">Show</button></span>${guide ? html`<small class="guide" id="g-${id}">${GUIDANCE}</small>` : ''}</div>`;
};

// Sends a form as JSON and says what the API answered, beside the button.
function wire(form, run) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('.msg', form);
    const button = $('button:not([type=button])', form);
    msg.className = 'msg';
    msg.replaceChildren();
    button.disabled = true;
    try {
      await run(Object.fromEntries(new FormData(form)), msg);
    } catch (err) {
      if (err.code !== 'unauthorized') {
        msg.className = 'msg err';
        // err.guidance is left out: it already stands under every new-password field.
        msg.replaceChildren(fieldSays(err));
      }
    } finally {
      button.disabled = false;
    }
  });
  return form;
}

function resendForm(email = '') {
  const form = el(html`<form class="f-resend"><label for="rs-${++uid}">Send the verification link again to</label><span class="row-in"><input id="rs-${uid}" type="email" name="email" autocomplete="email" required value="${email}"><button class="btn">Send it</button></span><p class="msg" role="status"></p></form>`);
  return wire(form, async (data, msg) => {
    await api('POST', '/verify-email/resend', data);
    msg.textContent = `If ${data.email} has an account waiting to be verified, a new link is on its way. It works for 24 hours.`;
  });
}

let notice = '';
async function signInPage({ q }) {
  const next = safeNext(q.get('next'));
  const said = notice;
  notice = '';
  const node = door('Sign in', html`
    ${said ? html`<p class="msg">${said}</p>` : ''}
    <p class="lead">The catalogue opens only to signed-in accounts.</p>
    <form class="f-sign-in">
      <label for="si-email">Email address</label><input id="si-email" type="email" name="email" autocomplete="username" required>
      ${pwField('password', 'Password', 'current-password')}
      <p class="acts"><button class="btn go">Sign in</button></p>
      <p class="msg" role="status"></p>
    </form>
    <p class="links"><a href="/reset-password">Forgot the password?</a> · <a href="/sign-up">Make an account</a></p>`);
  wire($('form', node), async (data, msg) => {
    try {
      me = await api('POST', '/sign-in', data);
    } catch (err) {
      if (err.code !== 'email_not_verified') throw err;
      msg.className = 'msg err';
      msg.replaceChildren('This address isn’t verified yet. Follow the link in the mail sent when you signed up, or ask for a new one.');
      $('.f-resend', node)?.remove();
      $('form', node).after(resendForm(data.email));
      return;
    }
    paintMe();
    myBoards().catch(() => {});
    go(next, true);
  });
  return node;
}

async function signUpPage() {
  const node = door('Make an account', html`
    <form class="f-sign-up">
      <label for="su-email">Email address</label><input id="su-email" type="email" name="email" autocomplete="email" required>
      <label for="su-name">Your name</label><input id="su-name" name="display_name" autocomplete="nickname" required maxlength="50" aria-describedby="su-name-g">
      <small class="guide" id="su-name-g">The site greets you by it. Only you ever see it.</small>
      ${pwField('password', 'Password', 'new-password', true)}
      <p class="acts"><button class="btn go">Sign up</button></p>
      <p class="msg" role="status"></p>
    </form>
    <p class="links">Have an account? <a href="/sign-in">Sign in</a></p>`);
  wire($('form', node), async (data) => {
    await api('POST', '/sign-up', data);
    node.replaceWith(door('Check your mail', html`
      <p class="lead">A mail is on its way to ${data.email}.</p>
      <p>If the address is new here, the mail has a link that verifies it, good for 24 hours; follow it, then sign in. If the address already has an account, the mail says so instead.</p>
      <p class="links"><a href="/sign-in">Sign in</a></p>`));
  });
  return node;
}

async function verifyPage({ hash }) {
  const token = hash.get('token');
  if (!token) {
    const node = door('No link', html`<p class="lead">This page needs the link from your verification mail.</p>`);
    $('.low', node).append(resendForm());
    return node;
  }
  try {
    await api('POST', '/verify-email', { token });
  } catch (err) {
    if (err.code !== 'invalid_token') throw err;
    const node = door('Link not valid', html`<p class="lead">This link doesn’t work: it’s unknown, used already, or more than 24 hours old.</p>`);
    $('.low', node).append(resendForm());
    return node;
  }
  history.replaceState(history.state, '', '/verify-email');
  return door('Verified', html`<p class="lead">Your address is verified.</p><p class="acts"><a class="btn go" href="/sign-in">Sign in</a></p>`);
}

async function resetPage({ hash }) {
  const token = hash.get('token');
  if (!token) {
    const node = door('Forgotten password', html`
      <form class="f-reset">
        <label for="rp-email">Your account’s email address</label><input id="rp-email" type="email" name="email" autocomplete="email" required>
        <p class="acts"><button class="btn go">Send me a link</button></p>
        <p class="msg" role="status"></p>
      </form>
      <p class="links"><a href="/sign-in">Sign in</a></p>`);
    wire($('form', node), async (data, msg) => {
      await api('POST', '/password-reset', data);
      msg.textContent = `If ${data.email} has an account, a mail with a link is on its way. The link works for an hour.`;
    });
    return node;
  }
  const node = door('New password', html`
    <form class="f-new-password">
      ${pwField('new_password', 'New password', 'new-password', true)}
      <p class="acts"><button class="btn go">Set the password</button></p>
      <p class="msg" role="status"></p>
    </form>`);
  wire($('form', node), async (data) => {
    try {
      await api('POST', '/password-reset/confirm', { token, new_password: data.new_password });
    } catch (err) {
      if (err.code !== 'invalid_token') throw err;
      node.replaceWith(door('Link not valid', html`<p class="lead">This link doesn’t work: it’s unknown, used already, or more than an hour old.</p><p class="acts"><a class="btn go" href="/reset-password">Ask for a new one</a></p>`));
      return;
    }
    history.replaceState(history.state, '', '/reset-password');
    me = null;
    dock.hidden = true;
    node.replaceWith(door('Password set', html`<p class="lead">Your password is changed, and every session has ended, here and elsewhere. Sign in with the new one.</p><p class="acts"><a class="btn go" href="/sign-in">Sign in</a></p>`));
  });
  return node;
}

async function confirmEmailPage({ hash }) {
  const token = hash.get('token');
  if (!token) return door('No link', html`<p class="lead">This page needs the link from the mail sent to your new address.</p>`);
  try {
    const r = await api('POST', '/me/email/confirm', { token });
    history.replaceState(history.state, '', '/confirm-email');
    me = { ...me, email: r.email };
    return door('Address changed', html`<p class="lead">Your account’s address is now ${r.email}.</p><p class="acts"><a class="btn go" href="/account">Your account</a></p>`);
  } catch (err) {
    if (err.code === 'email_taken') return door('Address taken', html`<p class="lead">That address has an account of its own now, so yours can’t move to it. Your address stays ${me.email}.</p>`);
    if (err.code === 'invalid_token') return door('Link not valid', html`<p class="lead">This link doesn’t work: it’s unknown, used already, more than 24 hours old, or for another account. Ask for a new one from <a href="/account">your account</a>.</p>`);
    throw err;
  }
}

async function accountPage() {
  me = await api('GET', '/me');
  paintMe();
  const node = el(html`<div class="page account" data-title="Your account">
    <header class="head"><h1 class="huge"><span class="yours-type name">${me.display_name}</span></h1><p class="sub">Signed in as <span class="email">${me.email}</span>. Only you see the name above.</p></header>
    <div class="forms">
      <form class="f-name"><h2>Your name</h2><label for="ac-name">The site greets you by it</label><span class="row-in"><input id="ac-name" name="display_name" required maxlength="50" autocomplete="nickname" value="${me.display_name}"><button class="btn">Change it</button></span><p class="msg" role="status"></p></form>
      <form class="f-password"><h2>Password</h2>
        <input class="sr" tabindex="-1" aria-hidden="true" autocomplete="username" value="${me.email}" readonly>
        ${pwField('current_password', 'Current password', 'current-password')}
        ${pwField('new_password', 'New password', 'new-password', true)}
        <p class="acts"><button class="btn">Change the password</button></p><p class="msg" role="status"></p></form>
      <form class="f-email"><h2>Email address</h2><label for="ac-email">A new address</label><span class="row-in"><input id="ac-email" type="email" name="email" required autocomplete="email"><button class="btn">Send a link to it</button></span><p class="msg" role="status"></p></form>
      <form class="f-delete"><h2>Delete the account</h2><p>Your Likes and Boards go at once and for good, and you are signed out.</p>
        ${pwField('password', 'Your password', 'current-password')}
        <p class="acts"><button class="btn">Delete my account</button></p><p class="msg" role="status"></p></form>
    </div>
  </div>`);
  wire($('.f-name', node), async (data, msg) => {
    me = await api('PATCH', '/me', data);
    paintMe();
    $('.head .name', node).textContent = me.display_name;
    msg.textContent = 'Changed.';
  });
  wire($('.f-password', node), async (data, msg) => {
    await api('PUT', '/me/password', data);
    $('.f-password', node).reset();
    msg.textContent = 'Changed. Your other sessions have ended; this one stays.';
  });
  wire($('.f-email', node), async (data, msg) => {
    await api('POST', '/me/email', data);
    msg.textContent = `A link is on its way to ${data.email}. Nothing changes until you follow it, within 24 hours; ${me.email} is told too.`;
  });
  wire($('.f-delete', node), async (data) => {
    const ok = await confirmPanel('Delete your account?', 'Your Likes and Boards go at once and for good. This can’t be undone.', 'Delete it');
    if (!ok) return;
    await api('DELETE', '/me', data);
    me = null;
    marks.clear();
    pages.clear();
    notice = 'Your account is deleted, with its Likes and Boards.';
    go('/sign-in', true);
  });
  return node;
}

/* ---------- when there is no page ---------- */

function notFoundPage() {
  return door('Not here', html`<p class="lead">The site has no page at this address.</p><p class="acts"><a class="btn go" href="/">Open the Feed</a></p>`);
}

function errorPage(err) {
  if (err.status === 404) {
    return door('Not here', html`<p class="lead">${says(err)}</p><p class="acts"><a class="btn go" href="/">Open the Feed</a></p>`);
  }
  if (err.status === 400) {
    return door('Wrong link', html`<p class="lead">${says(err)}</p><p class="acts"><a class="btn go" href="${location.pathname}">Open it without the rest</a></p>`);
  }
  const node = door(failTitle(err), html`
    <p class="lead">${err.status === undefined ? 'Something broke in this page.' : says(err)}</p>
    <p class="acts"><button type="button" class="btn go">Try again</button></p>`);
  $('.acts button', node).onclick = () => (me === undefined ? location.reload() : render());
  return node;
}

const ROUTES = [
  [/^\/$/, feedPage],
  [/^\/designers$/, designersPage],
  [/^\/designers\/(\d+)$/, designerPage],
  [/^\/collections\/(\d+)$/, collectionPage],
  [/^\/images\/(\d+)$/, imagePage],
  [/^\/likes$/, likesPage],
  [/^\/boards$/, boardsPage],
  [/^\/boards\/(\d+)$/, boardPage],
  [/^\/account$/, accountPage],
  [/^\/sign-in$/, signInPage],
  [/^\/sign-up$/, signUpPage],
  [/^\/verify-email$/, verifyPage],
  [/^\/reset-password$/, resetPage],
  [/^\/confirm-email$/, confirmEmailPage],
];

history.replaceState({ key }, '');
try {
  me = await api('GET', '/me');
  paintMe();
  myBoards().catch(() => {});
} catch (err) {
  if (err.code === 'unauthorized') me = null;
  else show(errorPage(err));
}
if (me !== undefined) render();
