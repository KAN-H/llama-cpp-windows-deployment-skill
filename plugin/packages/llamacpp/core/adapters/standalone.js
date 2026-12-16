/**
 * Standalone HTTP adapter.
 *
 * Serves the same handlers as the DSH adapter over a loopback socket so the
 * panel works with no DSH installed. Transport only: guards and status
 * mapping live in `routes/dispatch.js` and are shared with the DSH adapter.
 *
 * Authentication: a token generated at start. A browser is opened with
 * `?token=...`; the client moves it to sessionStorage and sends it in the
 * `x-llamacpp-token` header afterwards. A GET may still carry the query token
 * so the first paint works without a header.
 */
import http from 'node:http';

import { handleRequest, sendJson } from '../routes/dispatch.js';
import { pickMethodSpec, resolveRouteGroup } from '../routes/match.js';
import { ROUTE_SPECS } from '../routes/registry.js';
import { isStaticPath, readStatic } from './static.js';

/**
 * @param {object} core result of createCore()
 * @param {{ token: string }} options
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createRequestListener(core, options = {}) {
  const token = options.token;
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('standalone token is required');
  }
  return async function listener(req, res) {
    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      pathname = '';
    }

    // The shell and its assets load before any token exists, so they are
    // served unauthenticated; only the API below requires one.
    if ((req.method === 'GET' || req.method === 'HEAD') && isStaticPath(pathname)) {
      const asset = readStatic(pathname);
      res.writeHead(asset.status, {
        'content-type': asset.contentType,
        'cache-control': 'no-store',
        'content-length': asset.body.length,
      });
      res.end(req.method === 'HEAD' ? undefined : asset.body);
      return;
    }

    const group = resolveRouteGroup(ROUTE_SPECS, pathname);
    if (!group) return sendJson(res, 404, { ok: false, error: 'not found' });
    const spec = pickMethodSpec(group.candidates, req.method);
    if (!spec) return sendJson(res, 405, { ok: false, error: `${group.candidates[0].method} only` });
    return handleRequest(core, spec, req, res, { token, params: group.params });
  };
}

/**
 * Start a loopback server.
 *
 * @param {{ core: object, token: string, host?: string, port?: number }} options
 * @returns {Promise<{ base: string, url: string, server: import('node:http').Server, close: () => Promise<void> }>}
 */
export async function startStandalone(options) {
  const { core, token, host: requestedHost = '127.0.0.1', port = 0 } = options;
  const host = requestedHost === 'localhost' ? '127.0.0.1' : requestedHost;
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new Error('standalone host must be a loopback address');
  }
  const server = http.createServer(createRequestListener(core, { token }));
  server.keepAliveTimeout = 5000;

  await new Promise((resolve, reject) => {
    const onError = (error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const address = server.address();
  const base = `http://${host === '::1' ? '[::1]' : host}:${address.port}`;
  return {
    base,
    url: `${base}/?token=${encodeURIComponent(token)}`,
    server,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
