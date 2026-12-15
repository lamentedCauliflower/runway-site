// The Feed's order and filters, read as a sentence in the dock. Each phrase
// opens its choices in a panel; a choice goes to the new address, which keeps it.

import { api, asApiError, queryString } from './api.js';
import { asCities, asDesigner, asSeasons, seasonName, TERM } from './catalogue.js';
import { h } from './dom.js';
import { say } from './frame.js';
import { choose, chooseDesigner } from './panel.js';
import { saysOf } from './words.js';

/** The order and the filters the address may carry, in the order the API reads them. */
export const FILTERS = [
  'kind',
  'designer',
  'season_year',
  'season_term',
  'category',
  'gender',
  'city',
  'order',
];

/** @typedef {Partial<Record<(typeof FILTERS)[number], string>>} Filters Only what is set. */

const CATEGORY = /** @type {Record<string, string>} */ ({
  ready_to_wear: 'Ready-to-Wear',
  haute_couture: 'Haute Couture',
  swim: 'Swim',
  bridal: 'Bridal',
});
const GENDER = /** @type {Record<string, string>} */ ({ women: 'Women', men: 'Men' });
const KIND = /** @type {Record<string, string>} */ ({
  runway: 'Runway',
  details: 'Details',
  atmosphere: 'Atmosphere',
  backstage: 'Backstage',
  lookbook: 'Lookbook',
});
/** A term as a filter: the whole year is a term of its own there. */
const TERM_FILTER = /** @type {Record<string, string>} */ ({ ...TERM, year_only: 'Year alone' });

/** The kind a Feed shows when none is set, and the order it has. */
const DEFAULT_KIND = 'runway';
const DEFAULT_ORDER = 'shuffle';

/**
 * The filters the address sets: only what has a value.
 *
 * @param {URLSearchParams} params
 * @returns {Filters}
 */
export function filtersOf(params) {
  return Object.fromEntries(
    FILTERS.map((name) => [name, params.get(name)]).filter(([, value]) => value),
  );
}

/**
 * The address of the Feed with the filters: what is not set stays out, and so
 * does what is the default.
 *
 * @param {Filters} filters
 */
export function feedAddress(filters) {
  const { kind, order, ...rest } = filters;
  return `/${queryString({
    ...rest,
    kind: kind === DEFAULT_KIND ? undefined : kind,
    order: order === DEFAULT_ORDER ? undefined : order,
  })}`;
}

/**
 * The Season phrase's words: a year, a term, or both.
 *
 * @param {Filters} filters
 * @returns {string | null}
 */
function seasonWords({ season_year: year, season_term: term }) {
  if (year && term) return seasonName({ year: Number(year), term });
  if (year) return year;
  if (term) return `every ${TERM_FILTER[term] ?? term}`;
  return null;
}

/**
 * Asks which choice the User makes for a filter, or `undefined` when none.
 *
 * @param {string} which
 * @param {Filters} filters
 * @param {HTMLElement} opener
 * @returns {Promise<Filters | undefined>}
 */
async function pick(which, filters, opener) {
  /**
   * @param {object} choice
   * @param {string} choice.label
   * @param {import('./panel.js').Entry[]} choice.entries
   * @param {'kind' | 'order' | 'category' | 'gender' | 'city'} choice.key
   * @param {string} [choice.fallback] What an unset filter is.
   */
  const one = async ({ label, entries, key, fallback = '' }) => {
    const value = await choose({ label, entries, current: filters[key] ?? fallback, opener });
    if (value === undefined) return undefined;
    return { ...filters, [key]: value === fallback ? undefined : value };
  };
  /** @param {Record<string, string>} names @param {string} any */
  const named = (names, any) => [
    { value: '', text: any },
    ...Object.entries(names).map(([value, text]) => ({ value, text })),
  ];

  switch (which) {
    case 'kind':
      return one({
        label: 'Kind of image',
        entries: [
          ...Object.entries(KIND).map(([value, text]) => ({ value, text })),
          { value: 'all', text: 'Every kind' },
        ],
        key: 'kind',
        fallback: DEFAULT_KIND,
      });
    case 'order':
      return one({
        label: 'Order',
        entries: [
          { value: DEFAULT_ORDER, text: 'Shuffled, from a fresh place each time' },
          { value: 'newest', text: 'Newest Season first' },
        ],
        key: 'order',
        fallback: DEFAULT_ORDER,
      });
    case 'category':
      return one({
        label: 'Category',
        entries: named(CATEGORY, 'Every Category'),
        key: 'category',
      });
    case 'gender':
      return one({ label: 'Women or men', entries: named(GENDER, 'Both'), key: 'gender' });
    case 'city': {
      const cities = asCities(await api('GET', '/cities'));
      return one({
        label: 'City',
        entries: [
          { value: '', text: 'Every City' },
          ...cities.map((c) => ({ value: String(c.id), text: `${c.name}, ${c.country}` })),
        ],
        key: 'city',
      });
    }
    case 'designer': {
      const value = await chooseDesigner(filters.designer, opener);
      return value === undefined ? undefined : { ...filters, designer: value || undefined };
    }
    case 'season': {
      const seasons = asSeasons(await api('GET', '/seasons'));
      const years = [...new Set(seasons.map((s) => String(s.year)))];
      const terms = Object.keys(TERM_FILTER).filter((t) => seasons.some((s) => s.term === t));
      const value = await choose({
        label: 'Season',
        entries: [
          { value: '|', text: 'Every Season' },
          { head: 'One Season' },
          ...seasons.map((s) => ({
            value: `${s.year}|${s.term}`,
            text: seasonName(s),
          })),
          { head: 'A whole year' },
          ...years.map((year) => ({ value: `${year}|`, text: year })),
          { head: 'One term, every year' },
          ...terms.map((t) => ({ value: `|${t}`, text: TERM_FILTER[t] })),
        ],
        current: `${filters.season_year ?? ''}|${filters.season_term ?? ''}`,
        opener,
      });
      if (value === undefined) return undefined;
      const [year, term] = value.split('|');
      return { ...filters, season_year: year || undefined, season_term: term || undefined };
    }
    default:
      return undefined;
  }
}

/**
 * The line for a Feed with these filters.
 *
 * @param {Filters} filters
 * @param {(next: Filters, focus: string) => void} go Opens the Feed with other filters.
 * @returns {{ node: HTMLElement, phrase: (which: string) => HTMLElement | null }}
 */
export function feedLine(filters, go) {
  const season = seasonWords(filters);
  const kind = filters.kind ?? DEFAULT_KIND;
  /** @type {[string, string, string][]} */
  const said = [
    ['kind', kind === 'all' ? 'Images of every kind' : `${KIND[kind] ?? kind} images`, ''],
  ];
  if (filters.designer) said.push(['designer', `by Designer ${filters.designer}`, ' ']);
  if (season) said.push(['season', `from ${season}`, ' ']);
  if (filters.category)
    said.push(['category', CATEGORY[filters.category] ?? filters.category, ', ']);
  if (filters.gender) said.push(['gender', GENDER[filters.gender] ?? filters.gender, ', ']);
  if (filters.city) said.push(['city', `shown in City ${filters.city}`, ', ']);
  said.push(['order', filters.order === 'newest' ? 'newest Season first' : 'shuffled', ', ']);

  /** @type {[string, string][]} */
  const unset = [];
  if (!filters.designer) unset.push(['designer', 'Designer']);
  if (!season) unset.push(['season', 'Season']);
  if (!filters.category) unset.push(['category', 'Category']);
  if (!filters.gender) unset.push(['gender', 'Women or men']);
  if (!filters.city) unset.push(['city', 'City']);

  /** @param {{ which: string, text: string, className: string }} options */
  const button = ({ which, text, className }) =>
    h('button', { type: 'button', class: className, 'data-filter': which }, [text]);

  const sentence = h('p', { class: 'sentence' }, [
    ...said.flatMap(([which, text, glue]) => [glue, button({ which, text, className: 'phrase' })]),
    '.',
  ]);
  const narrow = unset.length
    ? h('p', { class: 'narrow' }, [
        'Narrow it by ',
        ...unset.flatMap(([which, text], i) => [
          i ? ', ' : '',
          button({ which, text, className: 'quiet' }),
        ]),
      ])
    : null;
  const node = h('div', { class: 'feedline', role: 'group', 'aria-label': 'Order and filters' }, [
    sentence,
    narrow,
  ]);

  node.addEventListener('click', async (event) => {
    const opener = /** @type {HTMLElement | null} */ (
      event.target instanceof Element ? event.target.closest('[data-filter]') : null
    );
    if (!opener) return;
    const which = opener.dataset.filter ?? '';
    try {
      const next = await pick(which, filters, opener);
      if (next) go(next, which);
    } catch (error) {
      say(saysOf(asApiError(error)));
    }
  });

  return {
    node,
    phrase: (which) => node.querySelector(`[data-filter="${which}"]`),
  };
}

/**
 * Names a Designer or a City that the address holds as an id, in its phrase,
 * once the API says what it is. Until then the id stands, and so it does when
 * the API cannot say: the promise then rejects, for the caller to handle.
 *
 * @param {Filters} filters
 * @param {(which: string) => HTMLElement | null} phrase
 */
export async function nameThem(filters, phrase) {
  const isId = (/** @type {string | undefined} */ value) => /^\d+$/.test(value ?? '');
  /** @param {{ which: string, text: string }} options */
  const write = ({ which, text }) => {
    const target = phrase(which);
    if (target) target.textContent = text;
  };
  await Promise.all([
    isId(filters.designer) &&
      api('GET', `/designers/${filters.designer}`, { handleUnauthorized: false }).then((found) =>
        write({ which: 'designer', text: `by ${asDesigner(found).name}` }),
      ),
    isId(filters.city) &&
      api('GET', '/cities', { handleUnauthorized: false }).then((answer) => {
        const city = asCities(answer).find((c) => String(c.id) === filters.city);
        if (city) write({ which: 'city', text: `shown in ${city.name}` });
      }),
  ]);
}
