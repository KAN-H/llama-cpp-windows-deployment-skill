/**
 * Path matching shared by both adapters.
 *
 * Exact paths win over `:param` templates, and among templates the one with
 * the most segments wins (`/jobs/:id/log` beats `/jobs/:id`). A template only
 * ever captures a single non-empty segment, so `:id` cannot smuggle a slash
 * past the handler's job-id validation.
 */

/** @returns {Record<string, string>|null} captured params, or null when the path does not match. */
export function matchPath(template, pathname) {
  if (template === pathname) return {};
  if (!template.includes(':')) return null;
  const t = template.split('/');
  const p = String(pathname || '').split('/');
  if (t.length !== p.length) return null;
  const params = {};
  for (let i = 0; i < t.length; i += 1) {
    const segment = t[i];
    if (segment.startsWith(':')) {
      if (!p[i]) return null;
      try {
        params[segment.slice(1)] = decodeURIComponent(p[i]);
      } catch {
        return null;
      }
    } else if (segment !== p[i]) {
      return null;
    }
  }
  return params;
}

/**
 * All specs that serve `pathname` (one per method), plus the captured params.
 * @param {Array<{id: string, method: string, path: string}>} specs
 * @returns {{ path: string, params: Record<string, string>, candidates: object[] }|null}
 */
export function resolveRouteGroup(specs, pathname) {
  const exact = specs.filter((spec) => !spec.path.includes(':') && spec.path === pathname);
  if (exact.length) return { path: pathname, params: {}, candidates: exact };
  let best = null;
  for (const spec of specs) {
    if (!spec.path.includes(':')) continue;
    const params = matchPath(spec.path, pathname);
    if (!params) continue;
    const segments = spec.path.split('/').length;
    if (!best || segments > best.segments) best = { path: spec.path, params, segments };
  }
  if (!best) return null;
  return {
    path: best.path,
    params: best.params,
    candidates: specs.filter((spec) => spec.path === best.path),
  };
}

/** HEAD is answered by the GET spec, like dispatch.js does for a single spec. */
export function pickMethodSpec(candidates, method) {
  const verb = String(method || '').toUpperCase();
  const direct = candidates.find((spec) => spec.method === verb);
  if (direct) return direct;
  if (verb === 'HEAD') return candidates.find((spec) => spec.method === 'GET') || null;
  return null;
}
