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
 * @property {{ id: number, designer: { id: number, name: string }, season: Season, category?: string, gender?: string, city?: { name: string } | null }} collection
 * @property {{ thumbnail: Rendition, full: Rendition }} renditions
 *
 * @typedef {object} ImagesPage
 * @property {ImageItem[]} items
 * @property {string | null} next_cursor `null` at the end of the list.
 */

const TERM = /** @type {Record<string, string>} */ ({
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

const CATEGORY = /** @type {Record<string, string>} */ ({
  ready_to_wear: 'Ready-to-Wear',
  haute_couture: 'Haute Couture',
  swim: 'Swim',
  bridal: 'Bridal',
});

const GENDER = /** @type {Record<string, string>} */ ({ women: 'Women', men: 'Men' });

/**
 * The line under an Image in One at a time: its category, gender and city, and
 * its kind when it is not a runway Image.
 *
 * @param {ImageItem} image
 */
export function placeLine(image) {
  const { category, gender, city } = image.collection;
  const { kind } = image.image_collection;
  return [
    category && CATEGORY[category],
    gender && GENDER[gender],
    city?.name,
    kind !== 'runway' && KIND[kind],
  ]
    .filter(Boolean)
    .join(' · ');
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
  const { designer, season, category, gender, city } = collection;
  const optionalText = (/** @type {unknown} */ v) => v === undefined || typeof v === 'string';
  return (
    optionalText(category) &&
    optionalText(gender) &&
    (city === undefined || city === null || (isRecord(city) && typeof city.name === 'string')) &&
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
 * Checks that what the API sent is one Image, so nothing else is drawn as one.
 *
 * @param {unknown} data
 * @returns {ImageItem}
 * @throws {ApiError} When it is not.
 */
export function asImage(data) {
  if (isImage(data)) return data;
  throw new ApiError({
    status: 200,
    code: 'internal',
    message: 'the site answered with something that is not an Image',
  });
}

/**
 * What the Image Collection an Image is in is called in the heading above its
 * list: a runway one is "the show", the others are named by their kind.
 *
 * @param {ImageItem} image
 */
export function showName(image) {
  const { kind } = image.image_collection;
  return kind === 'runway' ? 'show' : (KIND[kind] ?? 'show').toLowerCase();
}
