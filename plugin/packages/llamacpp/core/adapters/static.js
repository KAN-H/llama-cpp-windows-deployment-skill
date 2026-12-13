/**
 * Static assets for the host-less shell.
 *
 * A closed whitelist, not a directory server: five fixed URLs, no traversal,
 * no directory listing. The panel bundle is generated once at start-up by
 * `clients/panel/build.mjs` so the browser and the DSH host always render the
 * same source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildStandalone } from '../../clients/panel/build.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PANEL_DIR = path.resolve(HERE, '..', '..', 'clients', 'panel');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

/** URL path -> file on disk. Nothing else is reachable. */
function files() {
  return {
    '/': path.join(PANEL_DIR, 'panel.html'),
    '/index.html': path.join(PANEL_DIR, 'panel.html'),
    '/panel.js': standaloneBundle(),
    '/vendor/react.js': path.join(PANEL_DIR, 'vendor', 'react.production.min.js'),
    '/vendor/react-dom.js': path.join(PANEL_DIR, 'vendor', 'react-dom.production.min.js'),
  };
}

/**
 * The derived bundle is built once per process. Rebuilding per request would
 * rewrite a ~190 KB file on every page load and let two concurrent responses
 * race on the same path.
 */
let cachedStandalone = '';
function standaloneBundle() {
  if (!cachedStandalone) cachedStandalone = buildStandalone().file;
  return cachedStandalone;
}

/**
 * @param {string} pathname
 * @returns {{ status: number, contentType: string, body: Buffer } | null}
 *   null when the path is not a static asset (the caller answers 404).
 */
export function readStatic(pathname) {
  const map = files();
  const file = map[pathname];
  if (!file) return null;
  let body;
  try {
    body = fs.readFileSync(file);
  } catch {
    return { status: 500, contentType: 'text/plain; charset=utf-8', body: Buffer.from('asset missing') };
  }
  return {
    status: 200,
    contentType: TYPES[path.extname(file)] || 'application/octet-stream',
    body,
  };
}

/** True for the paths this module owns, so the API router can defer. */
export function isStaticPath(pathname) {
  return Object.hasOwn(files(), pathname);
}
