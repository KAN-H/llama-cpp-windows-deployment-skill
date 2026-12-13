/**
 * Panel host seam.
 *
 * The panel is one implementation. What differs between hosts is only:
 *   - where the API lives and which credential header it needs;
 *   - how a panel gets registered (DSH slots vs a standalone DOM mount).
 *
 * Everything else — views, formatting, state — is host-agnostic and must not
 * reach for `window`, `process`, `fs` or a subprocess. A static test enforces
 * that this file stays free of them.
 */

export const REQUIRED_HEADER = 'x-dsh-llamacpp';
export const TOKEN_HEADER = 'x-llamacpp-token';
const TOKEN_STORAGE_KEY = 'llamacpp.token';

/**
 * Read the bootstrap token from the URL and move it to sessionStorage so it
 * stops appearing in history, then strip it from the address bar.
 *
 * @param {{ location?: { search?: string, pathname?: string }, history?: { replaceState: Function }, sessionStorage?: Storage }} [win]
 * @returns {string} the token in effect (may be empty)
 */
export function bootstrapToken(win) {
  const w = win || (typeof window !== 'undefined' ? window : undefined);
  if (!w) return '';
  let token = '';
  try {
    const params = new URLSearchParams(w.location?.search || '');
    token = params.get('token') || '';
  } catch { /* no URL search */ }
  if (token) {
    try { w.sessionStorage?.setItem(TOKEN_STORAGE_KEY, token); } catch { /* private mode */ }
    try {
      const clean = w.location.pathname || '/';
      w.history?.replaceState?.({}, '', clean);
    } catch { /* history unavailable */ }
    return token;
  }
  try {
    return w.sessionStorage?.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

/**
 * @param {{ mode?: 'dsh'|'standalone', base?: string, getToken?: () => string, fetchImpl?: Function }} [options]
 */
export function createHost(options = {}) {
  const mode = options.mode === 'standalone' ? 'standalone' : 'dsh';
  const base = String(options.base || '').replace(/\/+$/, '');
  const getToken = typeof options.getToken === 'function' ? options.getToken : () => '';
  const doFetch = options.fetchImpl || (typeof fetch === 'function' ? fetch : undefined);

  /**
   * Call one of the declared routes.
   * @param {string} path absolute route path, e.g. '/api/dsh-llamacpp/status'
   * @param {{ method?: 'GET'|'POST', body?: object, signal?: AbortSignal }} [init]
   * @returns {Promise<{ ok: boolean, status: number, body: any }>}
   */
  async function api(path, init = {}) {
    if (!doFetch) throw new Error('fetch is unavailable in this host');
    const method = init.method || 'GET';
    const headers = {};
    let body;
    if (method === 'POST') {
      headers['content-type'] = 'application/json';
      headers[REQUIRED_HEADER] = '1';
      body = JSON.stringify(init.body ?? {});
    }
    const token = getToken();
    if (token) headers[TOKEN_HEADER] = token;

    const url = `${base}${path}`;
    const response = await doFetch(url, { method, headers, body, signal: init.signal });
    let parsed = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    return { ok: response.ok, status: response.status, body: parsed };
  }

  /**
   * Register the panel with whichever host is present.
   *
   * DSH: two slot registrations (main + sidebar icon), main first.
   * Standalone: mount into a container element.
   *
   * @param {{ slots?: any, container?: any }} target
   * @param {{ Panel: Function, Icon: Function, key?: string, order?: number, label?: string }} panel
   * @returns {{ mode: string, dispose?: Function }}
   */
  function registerPanel(target, panel) {
    const key = panel.key || 'llamacpp';
    if (mode === 'dsh') {
      if (!target?.slots?.register) throw new Error('DSH host has no slots service');
      target.slots.inject('main', () => target.slots.register({ name: 'main', key }, panel.Panel));
      target.slots.inject('sidebar.panellist', () => target.slots.register({
        name: 'sidebar.panellist',
        id: key,
        order: panel.order ?? 22,
        label: panel.label || 'Local models',
      }, panel.Icon));
      return { mode };
    }
    if (!target?.mount) throw new Error('standalone host has no mount function');
    return { mode, dispose: target.mount(panel.Panel) };
  }

  return { mode, base, api, registerPanel, bootstrapToken };
}
