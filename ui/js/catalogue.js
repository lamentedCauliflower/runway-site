// The catalogue's Images as the UI reads them: their types, their names in
// words, and the one check that what came off the wire is a page of Images.

import { ApiError, isRecord } from './api.js';

/**
 * @typedef {object} Rendition
 * @property {string} url
 * @property {number} width
 * @property {number} height
 *
 * @typedef {object} Season
 * @property {number} year
 * @property {string} term
 *
 * @typedef {object} ImageItem
 * @property {number} id
 * @property {number} position 0-based place in its Image Collection.
 * @property {{ id: number, kind: string }} image_collection
 * @property {{ id: number, designer: { id: number, name: string }, season: Season }} collection
 * @property {{ thumbnail: Rendition, full: Rendition }} renditions
 *
 * @typedef {object} ImagesPage
 * @property {ImageItem[]} items
 * @property {string | null} next_cursor `null` at the end of the list.
 */

/** The Season terms the API names, each with the words the site uses. */
export const TERM = /** @type {Record<string, string>} */ ({
  spring_summer: 'Spring / Summer',
  fall_winter: 'Fall / Winter',
  prefall: 'Prefall',
  cruise: 'Cruise',
});

const KIND = /** @type {Record<string, string>} */ ({
  details: 'Details',
  atmosphere: 'Atmosphere',
  backstage: 'Backstage',
  lookbook: 'Lookbook',
});

/**
 * A Season in words: `year_only` is the year alone.
 *
 * @param {Season} season
 */
export function seasonName({ year, term }) {
  const name = TERM[term];
  return name ? `${name} ${year}` : `${year}`;
}

/**
 * The Image's place in its show: a runway Image is a "Look", the others are
 * named by their kind.
 *
 * @param {ImageItem} image
 */
export function lookName(image) {
  const { kind } = image.image_collection;
  return `${KIND[kind] ?? 'Look'} ${image.position + 1}`;
}

/**
 * The alt text of an Image: Designer, Season, Look n.
 *
 * @param {ImageItem} image
 */
export function altText(image) {
  const { designer, season } = image.collection;
  return `${designer.name}, ${seasonName(season)}, ${lookName(image)}`;
}

/** @param {unknown} value @returns {value is Rendition} */
const isRendition = (value) =>
  isRecord(value) &&
  typeof value.url === 'string' &&
  typeof value.width === 'number' &&
  typeof value.height === 'number' &&
  value.width > 0 &&
  value.height > 0;

/** @param {unknown} value @returns {value is ImageItem} */
function isImage(value) {
  if (!isRecord(value) || typeof value.id !== 'number' || typeof value.position !== 'number')
    return false;
  const { image_collection: ic, collection, renditions } = value;
  if (!isRecord(ic) || typeof ic.id !== 'number' || typeof ic.kind !== 'string') return false;
  if (!isRecord(collection) || typeof collection.id !== 'number') return false;
  const { designer, season } = collection;
  return (
    isRecord(designer) &&
    typeof designer.id === 'number' &&
    typeof designer.name === 'string' &&
    isRecord(season) &&
    typeof season.year === 'number' &&
    typeof season.term === 'string' &&
    isRecord(renditions) &&
    isRendition(renditions.thumbnail) &&
    isRendition(renditions.full)
  );
}

/**
 * Checks that what the API sent is a page of Images, so nothing else is drawn as one.
 *
 * @param {unknown} data
 * @returns {ImagesPage}
 * @throws {ApiError} When it is not.
 */
export function asImagesPage(data) {
  if (
    isRecord(data) &&
    Array.isArray(data.items) &&
    data.items.every(isImage) &&
    (data.next_cursor === null || typeof data.next_cursor === 'string')
  ) {
    return { items: data.items, next_cursor: data.next_cursor };
  }
  throw new ApiError({
    status: 200,
    code: 'internal',
    message: 'the site answered with something that is not a page of Images',
  });
}

/**
 * @param {string} what
 * @returns {ApiError}
 */
const notA = (what) =>
  new ApiError({
    status: 200,
    code: 'internal',
    message: `the site answered with something that is not ${what}`,
  });

/**
 * @typedef {{ id: number, name: string }} Designer
 * @typedef {{ id: number, name: string, country: string }} City
 */

/** @param {unknown} value @returns {value is Designer} */
const isDesigner = (value) =>
  isRecord(value) && typeof value.id === 'number' && typeof value.name === 'string';

/** @param {unknown} value @returns {value is City} */
const isCity = (value) =>
  isDesigner(value) && 'country' in value && typeof value.country === 'string';

/** @param {unknown} value @returns {value is Season} */
const isSeason = (value) =>
  isRecord(value) && typeof value.year === 'number' && typeof value.term === 'string';

/**
 * The `items` of a list answer, each one checked by `is`.
 *
 * @template T
 * @param {unknown} data
 * @param {(value: unknown) => value is T} is
 * @param {string} what
 * @returns {T[]}
 * @throws {ApiError} When it is not a list of them.
 */
function listOf(data, is, what) {
  if (isRecord(data) && Array.isArray(data.items) && data.items.every(is)) return data.items;
  throw notA(what);
}

/**
 * Checks that the API sent a Designer.
 *
 * @param {unknown} data
 * @returns {Designer}
 * @throws {ApiError} When it is not a Designer.
 */
export function asDesigner(data) {
  if (isDesigner(data)) return data;
  throw notA('a Designer');
}

/**
 * Checks that the API sent a list of Designers.
 *
 * @param {unknown} data
 * @returns {Designer[]}
 * @throws {ApiError} When it is not a list of Designers.
 */
export const asDesigners = (data) => listOf(data, isDesigner, 'a list of Designers');

/**
 * Checks that the API sent a list of Cities.
 *
 * @param {unknown} data
 * @returns {City[]}
 * @throws {ApiError} When it is not a list of Cities.
 */
export const asCities = (data) => listOf(data, isCity, 'a list of Cities');

/**
 * Checks that the API sent a list of Seasons.
 *
 * @param {unknown} data
 * @returns {Season[]}
 * @throws {ApiError} When it is not a list of Seasons.
 */
export const asSeasons = (data) => listOf(data, isSeason, 'a list of Seasons');
