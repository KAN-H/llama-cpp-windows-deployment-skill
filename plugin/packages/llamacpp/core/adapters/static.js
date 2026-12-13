/**
 * Static assets for the host-less shell.
 *
 * A closed whitelist, not a directory server: five fixed URLs, no traversal,
 * no directory listing. The panel bundle is derived in memory from the same
 * source as the DSH panel, without writing into the installed package.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderStandalone } from '../../clients/panel/build.mjs';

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
    '/panel.js': path.join(PANEL_DIR, '..', '..', 'client.js'),
    '/vendor/react.js': path.join(PANEL_DIR, 'vendor', 'react.production.min.js'),
    '/vendor/react-dom.js': path.join(PANEL_DIR, 'vendor', 'react-dom.production.min.js'),
  };
}

/**
 * Cache the derived bundle once per process.
 */
let cachedStandalone;
function standaloneBundle() {
  if (!cachedStandalone) cachedStandalone = Buffer.from(renderStandalone(), 'utf8');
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
    body = pathname === '/panel.js' ? standaloneBundle() : fs.readFileSync(file);
  } catch (error) {
    console.error(`[llamacpp] failed to load ${pathname}: ${String(error?.message ?? error)}`);
    return { status: 500, contentType: 'text/plain; charset=utf-8', body: Buffer.from('asset unavailable; see server log') };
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
