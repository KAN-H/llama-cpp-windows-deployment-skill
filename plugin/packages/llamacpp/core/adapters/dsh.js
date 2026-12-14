/**
 * DSH adapter: mounts the shared core on the host web server.
 *
 * Deliberately thin. The only DSH-specific decisions are (a) which service
 * provides the web server, (b) that no extra token is required because the
 * host already gates the origin and the client sends the action header,
 * (c) how several route specs fold onto the host's registration table.
 * Everything else is `handleRequest`, shared with the standalone server.
 *
 * The host keys routes by (kind, path): registering the same exact path twice
 * throws. Specs that share a path with different methods (GET/POST `/jobs`)
 * are therefore merged into one exact handler that picks the spec by method,
 * and `:param` templates are mounted as one prefix per static stem and
 * resolved per request.
 */
import { handleRequest, sendJson } from '../routes/dispatch.js';
import { pickMethodSpec, resolveRouteGroup } from '../routes/match.js';
import { ROUTE_SPECS } from '../routes/registry.js';

/** `/api/x/jobs/:id/log` -> `/api/x/jobs` (the static stem a prefix route claims). */
export function prefixOf(templatePath) {
  const index = templatePath.indexOf('/:');
  return index < 0 ? templatePath : templatePath.slice(0, index);
}

function pathnameOf(req) {
  try {
    return new URL(req.url || '/', 'http://127.0.0.1').pathname;
  } catch {
    return '';
  }
}

/**
 * Group the specs into host mount points. Exported for the adapter test so
 * the mount plan can be asserted without a web server.
 * @param {Array<object>} [specs]
 * @returns {Array<{ kind: 'exact'|'prefix', path: string, specs: object[] }>}
 */
export function planDshMounts(specs = ROUTE_SPECS) {
  const groups = new Map();
  for (const spec of specs) {
    const templated = spec.path.includes('/:');
    const mountPath = templated ? prefixOf(spec.path) : spec.path;
    const key = `${templated ? 'prefix' : 'exact'}:${mountPath}`;
    let group = groups.get(key);
    if (!group) {
      group = { kind: templated ? 'prefix' : 'exact', path: mountPath, specs: [] };
      groups.set(key, group);
    }
    group.specs.push(spec);
  }
  return [...groups.values()];
}

/**
 * Register every declared route on `ctx.get('webServer')`.
 * Returns disposers, or an empty array when the host has no web server
 * (tools-only deployments).
 *
 * @param {any} ctx cordis context that can reach the web server
 * @param {object} core createCore() result
 * @returns {Array<() => void>}
 */
export function mountDshRoutes(ctx, core) {
  const server = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
  if (!server?.register) return [];

  return planDshMounts().map((group) => server.register({
    kind: group.kind,
    path: group.path,
    handler: (req, res) => {
      const pathname = pathnameOf(req);
      const resolved = resolveRouteGroup(group.specs, pathname);
      if (!resolved) return sendJson(res, 404, { ok: false, error: 'not found' });
      const spec = pickMethodSpec(resolved.candidates, req.method);
      if (!spec) return sendJson(res, 405, { ok: false, error: `${resolved.candidates[0].method} only` });
      return handleRequest(core, spec, req, res, { token: '', params: resolved.params });
    },
  }));
}
