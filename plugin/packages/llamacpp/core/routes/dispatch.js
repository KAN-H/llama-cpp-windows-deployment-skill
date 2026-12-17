/**
 * One request handler for both adapters.
 *
 * The standalone server looks up a spec by path and calls this; the DSH
 * adapter registers each spec's path and calls the very same function. Guards,
 * body limits and status mapping therefore exist once.
 */
import { redactDeep } from '../../lib/redact.js';
import { normalizeLang } from '../../lib/i18n.js';
import { runWithLang } from '../../lib/msg.js';
import { hasActionHeader, isSameOrigin, REQUIRED_HEADER } from './guards.js';
import { actionStatus, paramStatus } from './registry.js';

export const MAX_BODY = 16 * 1024;

export function sendJson(res, status, payload) {
  const body = JSON.stringify(redactDeep(payload ?? {}));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

const send = sendJson;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        // Drain instead of destroy: the caller is still writing, and a reset
        // would hide the 413 behind a socket error.
        req.resume();
        reject(new Error('body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

/** Route guard -> HTTP status for a result. */
export function statusFor(spec, result) {
  if (spec.guard === 'action') {
    if (result?.ok) return 200;
    if (result?.code === 'action_disabled') return 403;
    return actionStatus(result?.code);
  }
  if (spec.guard === 'param') {
    if (result?.ok) return 200;
    return paramStatus(result?.code);
  }
  if (spec.id === 'status') return 200;
  if (result?.ok === false) {
    // Only "the file is absent" is a 404. Endpoints that model an unavailable
    // upstream (router offline, no key yet) answer 200 with ok:false in the
    // body, like the DSH routes always did; a 404 there is both wrong and
    // noisy in the browser console.
    if (spec.id === 'inventory') return 503;
    if (spec.id === 'ini' || spec.id === 'docs') return 404;
    if (spec.id === 'i18n') return result.code === 'not_found' ? 404 : 400;
    if (spec.id === 'job-get' || spec.id === 'job-log') return result.code === 'not_found' ? 404 : 400;
    return 200;
  }
  return 200;
}

function queryOf(req) {
  try {
    return new URL(req.url || '/', 'http://127.0.0.1').searchParams;
  } catch {
    return new URLSearchParams();
  }
}

/** Request language: explicit `x-llamacpp-lang` header, else `?lang=`, else zh. */
function requestLang(req) {
  const raw = req.headers ? req.headers['x-llamacpp-lang'] : undefined;
  const fromHeader = Array.isArray(raw) ? raw[0] : raw;
  const fromQuery = queryOf(req).get('lang');
  return normalizeLang(fromHeader || fromQuery) || 'zh';
}

/**
 * @param {object} core createCore() result
 * @param {object} spec ROUTE_SPECS entry
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ token?: string, params?: Record<string, string> }} [options] token = '' disables the token check (DSH relies on its own origin+header guards)
 */
export async function handleRequest(core, spec, req, res, options = {}) {
  return runWithLang(requestLang(req), () => handleRequestInner(core, spec, req, res, options));
}

async function handleRequestInner(core, spec, req, res, options = {}) {
  const token = String(options.token || '');
  const params = options.params && typeof options.params === 'object' ? options.params : {};
  try {
    const methodOk = req.method === spec.method || (spec.method === 'GET' && req.method === 'HEAD');
    if (!methodOk) return send(res, 405, { ok: false, error: `${spec.method} only` });

    if (!isSameOrigin(req)) return send(res, 403, { ok: false, error: 'cross-origin denied' });

    if (token) {
      const queryToken = spec.method === 'GET' ? queryOf(req).get('token') : null;
      const allowed = req.headers['x-llamacpp-token'] === token || queryToken === token;
      if (!allowed) return send(res, 401, { ok: false, error: 'unauthorized' });
    }

    if (spec.method === 'POST' && !hasActionHeader(req)) {
      return send(res, 403, { ok: false, error: `missing ${REQUIRED_HEADER} header` });
    }

    const handler = core.handlers[spec.handler];
    if (typeof handler !== 'function') {
      return send(res, 501, { ok: false, error: `handler ${spec.handler} is not implemented` });
    }

    let result;
    if (spec.id === 'docs') {
      result = await handler(queryOf(req).get('name') || '');
    } else if (spec.method === 'POST') {
      const body = await readJson(req);
      // Route params win over a body field of the same name.
      result = await handler(Object.keys(params).length ? { ...body, params } : body);
    } else {
      // GET handlers that need `:id` or `?tail=` read them from this context;
      // the older zero-argument handlers simply ignore it.
      result = await handler({ params, query: queryOf(req) });
    }
    return send(res, statusFor(spec, result), result);
  } catch (error) {
    const message = String(error?.message ?? error);
    return send(res, message === 'body too large' ? 413 : 500, { ok: false, error: message });
  }
}
