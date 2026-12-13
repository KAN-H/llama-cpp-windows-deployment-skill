#!/usr/bin/env node
/**
 * Standalone entry: serve the panel with no DSH.
 *
 *   node bin/serve.mjs --root <launcherRoot> [--port 8099] [--no-open]
 *
 * Prints the URL with a one-time token and opens the browser. The token is
 * regenerated on every start; it only ever protects the loopback API, never
 * the static shell.
 */
import crypto from 'node:crypto';
import path from 'node:path';

import { createCore } from '../core/core.js';
import { createJobStore } from '../core/jobs/store.js';
import { startStandalone } from '../core/adapters/standalone.js';

function parseArgs(argv) {
  const out = { root: '', port: 8099, open: true, allowLaunch: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') out.root = argv[++i] || '';
    else if (arg === '--port') out.port = Number(argv[++i] || 8099);
    else if (arg === '--no-open') out.open = false;
    else if (arg === '--allow-launch') out.allowLaunch = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const token = crypto.randomBytes(24).toString('base64url');

const core = createCore({
  config: {
    launcherRoot: args.root ? path.resolve(args.root) : '',
    allowLaunch: args.allowLaunch,
    allowLauncherWrites: false,
    logPath: '',
  },
});

// A restart must not leave a spinner behind: anything mid-flight is reported
// as interrupted the next time the jobs view loads.
try {
  const store = createJobStore({ dir: path.resolve('.jobs') });
  const recovered = store.recover();
  if (recovered.length) console.log(`marked ${recovered.length} interrupted job(s)`);
} catch (error) {
  console.warn(`job recovery skipped: ${String(error?.message ?? error)}`);
}

const server = await startStandalone({ core, token, port: args.port });
console.log(`llama.cpp panel (standalone): ${server.base}`);
console.log(`open: ${server.url}`);
if (!args.root) {
  console.log('note: --root not given, so launcherRoot is empty. The panel will explain what is missing.');
}

if (args.open && process.platform === 'win32') {
  const { spawn } = await import('node:child_process');
  spawn(`start "" "${server.url}"`, { shell: true, detached: true, stdio: 'ignore' }).unref();
}

const shutdown = async () => {
  await server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
