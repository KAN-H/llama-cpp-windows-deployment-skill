/**
 * Transport guards shared by both adapters.
 *
 * These are pure functions over a minimal request shape ({ headers }) so they
 * can be unit-tested without a socket, and so the DSH adapter and the
 * standalone server cannot drift on what "same origin" means.
 */

/** Header a POST must carry. A browser cross-site form cannot set it. */
export const REQUIRED_HEADER = 'x-dsh-llamacpp';

/**
 * Same-origin check: reject a request whose fetch metadata or Origin header
 * points somewhere else. Missing headers (curl, same-process tests) pass,
 * matching the previous behaviour.
 *
 * @param {{ headers?: Record<string, string|string[]|undefined> }} req
 * @returns {boolean}
 */
export function isSameOrigin(req) {
  const headers = (req && req.headers) || {};
  const site = headers['sec-fetch-site'];
  if (typeof site === 'string' && !['same-origin', 'same-site', 'none'].includes(site)) return false;

  const origin = headers.origin;
  if (typeof origin === 'string' && origin) {
    try {
      return new URL(origin).host === headers.host;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * POST guard: the custom header must be exactly "1".
 * @param {{ headers?: Record<string, string|string[]|undefined> }} req
 * @returns {boolean}
 */
export function hasActionHeader(req) {
  const headers = (req && req.headers) || {};
  return headers[REQUIRED_HEADER] === '1';
}
