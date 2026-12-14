// The one way the UI talks to the backend: a `fetch` wrapper that sends JSON
// and only the parameters that are set, and turns every failure into one
// typed error.

/** The status of an error that is no answer at all: the request never got one. */
export const OFFLINE = 0;

export class ApiError extends Error {
  /**
   * @param {object} fields
   * @param {number} fields.status HTTP status, or `OFFLINE` (0) when nothing answered.
   * @param {string} fields.code The API's error code, `offline` or `internal`.
   * @param {string} fields.message
   * @param {string} [fields.guidance] The sentence the API sends with a refused password.
   * @param {number} [fields.retryAfter] Seconds from `Retry-After`, 0 when absent.
   */
  constructor({ status, code, message, guidance, retryAfter = 0 }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.guidance = guidance;
    this.retryAfter = retryAfter;
  }

  /** Whether trying the same request again may work. */
  get retryable() {
    return [OFFLINE, 500, 502, 504].includes(this.status);
  }
}

/** @type {() => void} */
let onUnauthorized = () => {};

/**
 * Sets what happens when a call finds the session gone (401 `unauthorized`).
 *
 * @param {() => void} handler
 */
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

/**
 * The query string for the parameters that are set: a missing, `null` or empty
 * one is left out, never sent empty.
 *
 * @param {Record<string, string | number | boolean | null | undefined>} [parameters]
 * @returns {string} `?a=1&b=2`, or an empty string.
 */
export function queryString(parameters = {}) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(parameters)) {
    if (value === undefined || value === null || value === '') continue;
    if (typeof value === 'number' && Number.isNaN(value)) continue;
    query.set(name, String(value));
  }
  const text = query.toString();
  return text ? `?${text}` : '';
}

/**
 * @typedef {object} Options
 * @property {Record<string, string | number | boolean | null | undefined>} [query]
 * @property {unknown} [body] Sent as JSON.
 * @property {boolean} [handleUnauthorized] Run the 401 handler; default true.
 */

/**
 * Calls the API.
 *
 * @param {string} method
 * @param {string} path Under `/api`, such as `/sign-in`.
 * @param {Options} [options]
 * @returns {Promise<any>} The JSON body, or `null` for a 204.
 * @throws {ApiError}
 */
export async function api(method, path, { query, body, handleUnauthorized = true } = {}) {
  /** @type {Response} */
  let response;
  try {
    response = await fetch(`/api${path}${queryString(query)}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError({ status: OFFLINE, code: 'offline', message: 'the site did not answer' });
  }

  if (response.status === 204) return null;
  /** @type {any} */
  const data = await response.json().catch(() => null);
  if (response.ok) return data;

  const failure = data?.error ?? {};
  const error = new ApiError({
    status: response.status,
    code: failure.code ?? 'internal',
    message: failure.message ?? response.statusText,
    guidance: failure.guidance,
    retryAfter: Number(response.headers.get('retry-after')) || 0,
  });
  if (error.status === 401 && error.code === 'unauthorized' && handleUnauthorized) {
    onUnauthorized();
  }
  throw error;
}

/**
 * @param {string} path
 * @param {Options['query']} [query]
 */
export const get = (path, query) => api('GET', path, { query });
