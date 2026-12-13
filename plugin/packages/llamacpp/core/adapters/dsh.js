/**
 * DSH adapter: mounts the shared core on the host web server.
 *
 * Deliberately thin. The only DSH-specific decisions are (a) which service
 * provides the web server, (b) that no extra token is required because the
 * host already gates the origin and the client sends the action header.
 * Everything else is `handleRequest`, shared with the standalone server.
 */
import { ROUTE_SPECS } from '../routes/registry.js';
import { handleRequest } from '../routes/dispatch.js';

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

  return ROUTE_SPECS.map((spec) => server.register({
    kind: 'exact',
    path: spec.path,
    handler: (req, res) => handleRequest(core, spec, req, res, { token: '' }),
  }));
}
