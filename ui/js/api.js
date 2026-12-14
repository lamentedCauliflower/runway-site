// The one way the UI talks to the backend: a `fetch` wrapper that sends JSON
// and only the parameters that are set, and turns every failure into one
// typed error.

/** The status of an error that is no answer at all: the request never got one. */
export const OFFLINE = 0;

/** How long a call waits for the site before it gives up, in milliseconds. */
export const DEADLINE_MS = 30_000;

/** The one error every failed call to the API throws, whatever went wrong. */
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
 * @property {AbortSignal} [signal] Gives up the call when it aborts.
 * @property {number} [timeoutMs] The deadline for the whole call; default `DEADLINE_MS`.
 */

/**
 * Whether a value is a plain object, for reading JSON that came off the wire.
 *
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads an API error body, `{ "error": { "code", "message", "guidance" } }`,
 * keeping only what has the right type.
 *
 * @param {unknown} data
 * @returns {{ code?: string, message?: string, guidance?: string }}
 */
function failureOf(data) {
  const failure = isRecord(data) ? data.error : undefined;
  if (!isRecord(failure)) return {};
  const text = (/** @type {unknown} */ value) => (typeof value === 'string' ? value : undefined);
  return {
    code: text(failure.code),
    message: text(failure.message),
    guidance: text(failure.guidance),
  };
}

/**
 * Calls the API, giving up after a deadline or when `signal` aborts.
 *
 * @param {string} method
 * @param {string} path Under `/api`, such as `/sign-in`.
 * @param {Options} [options]
 * @returns {Promise<unknown>} The JSON body, or `null` for a 204.
 * @throws {ApiError}
 */
export async function api(
  method,
  path,
  { query, body, handleUnauthorized = true, signal, timeoutMs = DEADLINE_MS } = {},
) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const giveUp = signal ? AbortSignal.any([deadline, signal]) : deadline;

  /** @type {Response} */
  let response;
  /** The body, or `undefined` when it is not JSON. @type {unknown} */
  let data = null;
  try {
    response = await fetch(`/api${path}${queryString(query)}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: giveUp,
    });
    if (response.status !== 204) {
      try {
        data = await response.json();
      } catch (error) {
        if (giveUp.aborted) throw error;
        data = undefined;
      }
    }
  } catch {
    const timedOut = deadline.aborted;
    throw new ApiError({
      status: OFFLINE,
      code: timedOut ? 'timeout' : signal?.aborted ? 'aborted' : 'offline',
      message: timedOut ? 'the site did not answer in time' : 'the site did not answer',
    });
  }

  if (response.status === 204) return null;
  if (response.ok) {
    if (data === undefined) {
      throw new ApiError({
        status: response.status,
        code: 'internal',
        message: 'the site answered with something that is not JSON',
      });
    }
    return data;
  }

  const failure = failureOf(data);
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
 * Calls the API with GET.
 *
 * @param {string} path
 * @param {Options['query']} [query]
 */
export const get = (path, query) => api('GET', path, { query });

/**
 * Whatever was thrown, as an `ApiError`: one that is already is kept, anything
 * else becomes an `internal` one, so a page can always say what happened.
 *
 * @param {unknown} error
 */
export function asApiError(error) {
  if (error instanceof ApiError) return error;
  return new ApiError({
    status: 500,
    code: 'internal',
    message: error instanceof Error ? error.message : 'something unexpected happened',
  });
}
