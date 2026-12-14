import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { renderStandalone } from '../../clients/panel/build.mjs';
import { createCore } from '../core.js';
import { createRequestListener, startStandalone } from './standalone.js';

const TOKEN = 'test-token-abc';

function makeCore(overrides = {}) {
  return createCore({
    config: { launcherRoot: '', allowLaunch: false, allowLauncherWrites: false, routerApiKey: 'fixture-key' },
    services: {
      resolveLauncherRoot: () => ({ root: '', rootExists: false, source: 'unset' }),
      targetAvailable: () => false,
      readFreshness: () => ({ ok: true, stale: false }),
      probe: async () => ({ generatedAt: 'T', ports: [], warnings: [] }),
      readInventory: async () => ({ ok: true, models: 0 }),
      readIni: async () => ({ ok: false, error: 'missing' }),
      readDoc: async (cfg, name) => (name === 'MODELS.md' ? { ok: true, name } : { ok: false, error: 'not found' }),
      readLaunchMenus: async () => ({ ok: true, targets: [] }),
      readRouterKnobs: async () => ({ ok: true, knobs: [] }),
      planRouterKnob: async () => ({ ok: false, code: 'bad_request' }),
      listPortOwners: async () => ({ ok: true, owners: [] }),
      listRouterModels: async () => ({ ok: false, code: 'router_unreachable', error: 'fixture offline' }),
      runHubCommand: async (o) => ({
        ok: true, exitCode: 0, timedOut: false, elapsedMs: 1, text: `ran ${o.args.join(' ')}`,
        truncated: false, charCount: 4,
      }),
      planParamChange: async () => ({ ok: true, plan: { key: 'ctx-size' }, token: 'p' }),
      ...overrides,
    },
  });
}

/** Raw http.request keeps forbidden headers (Origin) usable. */
function request(base, method, path, { headers = {}, body } = {}) {
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* non-JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

async function withServer(core, run) {
  const server = await startStandalone({ core, token: TOKEN });
  try {
    return await run(server);
  } finally {
    await server.close();
  }
}

const authed = { 'x-llamacpp-token': TOKEN };
const post = { ...authed, 'x-dsh-llamacpp': '1', 'content-type': 'application/json' };

test('status is served with the query token (first paint) and with the header', async () => {
  await withServer(makeCore(), async (server) => {
    const viaQuery = await request(server.base, 'GET', `/api/dsh-llamacpp/status?token=${TOKEN}`);
    assert.equal(viaQuery.status, 200);
    assert.equal(viaQuery.json.ok, true);
    assert.equal(viaQuery.json.status.capabilities.allowLaunch, false);

    const viaHeader = await request(server.base, 'GET', '/api/dsh-llamacpp/status', { headers: authed });
    assert.equal(viaHeader.status, 200);
  });
});

test('a missing or wrong token is 401', async () => {
  await withServer(makeCore(), async (server) => {
    const none = await request(server.base, 'GET', '/api/dsh-llamacpp/status');
    assert.equal(none.status, 401);
    assert.equal(none.json.ok, false);

    const wrong = await request(server.base, 'GET', '/api/dsh-llamacpp/status', { headers: { 'x-llamacpp-token': 'nope' } });
    assert.equal(wrong.status, 401);
  });
});

test('standalone listeners reject missing or blank tokens', () => {
  for (const token of ['', ' ', null, undefined]) {
    assert.throws(() => createRequestListener(makeCore(), { token }), /token/i);
  }
});

test('standalone refuses non-loopback hosts before creating a socket', async () => {
  const createServer = http.createServer;
  http.createServer = () => { throw new Error('attempted to create a socket'); };
  try {
    await assert.rejects(
      startStandalone({ core: makeCore(), token: TOKEN, host: '0.0.0.0' }),
      /loopback/i,
    );
  } finally {
    http.createServer = createServer;
  }
});

test('localhost resolves to the IPv4 loopback address', async () => {
  const server = await startStandalone({ core: makeCore(), token: TOKEN, host: 'localhost' });
  try {
    assert.equal(new URL(server.base).hostname, '127.0.0.1');
    assert.equal((await request(server.base, 'GET', '/api/dsh-llamacpp/status', { headers: authed })).status, 200);
  } finally {
    await server.close();
  }
});

test('IPv6 loopback produces a usable URL', async (t) => {
  let server;
  try {
    server = await startStandalone({ core: makeCore(), token: TOKEN, host: '::1' });
  } catch (error) {
    if (error.code !== 'EAFNOSUPPORT' && error.code !== 'EADDRNOTAVAIL') throw error;
    t.skip(`IPv6 loopback unavailable: ${error.code}`);
    return;
  }
  try {
    assert.equal(new URL(server.base).hostname, '[::1]');
    const response = await fetch(`${server.base}/api/dsh-llamacpp/status`, { headers: authed });
    assert.equal(response.status, 200);
  } finally {
    await server.close();
  }
});

test('the panel sends its token only to same-origin API requests and preserves headers', async () => {
  const calls = [];
  const storage = new Map();
  const window = {
    location: new URL(`http://127.0.0.1:1234/?token=${TOKEN}`),
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    history: {
      replaceState: (_state, _title, url) => { window.location = new URL(url, window.location); },
    },
    fetch: async (input, init) => { calls.push({ input, init }); },
  };
  const bundle = renderStandalone();
  const end = bundle.indexOf('\n})();\n') + '\n})();\n'.length;
  assert.ok(end > '\n})();\n'.length);
  vm.runInNewContext(bundle.slice(0, end), { window, URL, URLSearchParams, Headers, Request });

  await window.fetch('/api/dsh-llamacpp/status', { headers: new Headers({ 'x-existing': 'kept' }) });
  let headers = new Headers(calls.at(-1).init.headers);
  assert.equal(headers.get('x-existing'), 'kept');
  assert.equal(headers.get('x-llamacpp-token'), TOKEN);

  const apiRequest = new Request('http://127.0.0.1:1234/api/dsh-llamacpp/status', {
    headers: { 'x-request': 'kept' },
  });
  await window.fetch(apiRequest);
  headers = new Headers(calls.at(-1).init.headers);
  assert.equal(headers.get('x-request'), 'kept');
  assert.equal(headers.get('x-llamacpp-token'), TOKEN);

  await window.fetch(apiRequest, { headers: { 'x-override': 'kept' } });
  headers = new Headers(calls.at(-1).init.headers);
  assert.equal(headers.get('x-request'), null);
  assert.equal(headers.get('x-override'), 'kept');
  assert.equal(headers.get('x-llamacpp-token'), TOKEN);

  for (const url of [
    'https://external.invalid/api/dsh-llamacpp/status',
    'http://127.0.0.1:1235/api/dsh-llamacpp/status',
    '/vendor/react.js',
    '/api/dsh-llamacpp-other/status',
  ]) {
    await window.fetch(url);
    assert.equal(new Headers(calls.at(-1).init?.headers).get('x-llamacpp-token'), null, url);
  }
});

test('a cross-site origin is rejected before the handler runs', async () => {
  await withServer(makeCore(), async (server) => {
    const res = await request(server.base, 'GET', '/api/dsh-llamacpp/status', {
      headers: { ...authed, origin: 'http://evil.example' },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'cross-origin denied');
  });
});

test('POST without the action header is 403', async () => {
  await withServer(makeCore(), async (server) => {
    const res = await request(server.base, 'POST', '/api/dsh-llamacpp/run', {
      headers: { ...authed, 'content-type': 'application/json' },
      body: { action: 'diagnose' },
    });
    assert.equal(res.status, 403);
    assert.match(res.json.error, /x-dsh-llamacpp/);
  });
});

test('a read action runs through the CLI seam and returns 200', async () => {
  await withServer(makeCore(), async (server) => {
    const res = await request(server.base, 'POST', '/api/dsh-llamacpp/run', { headers: post, body: { action: 'diagnose' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.result.ok, true);
    assert.match(res.json.result.text, /--diagnose/);
  });
});

test('parameter view receives an actionable incompatible-launcher error', async () => {
  const core = makeCore({
    runHubCommand: async () => ({
      ok: false, exitCode: 2, timedOut: false, elapsedMs: 1, truncated: false,
      text: 'llama-hub: error: unrecognized arguments: --json\n',
    }),
  });
  await withServer(core, async (server) => {
    const res = await request(server.base, 'POST', '/api/dsh-llamacpp/run', {
      headers: post,
      body: { action: 'params-json' },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.code, 'launcher_contract_old');
    assert.match(res.json.error, /启动器版本过旧或不兼容/);
  });
});

test('a disabled action is 403 and never reaches the CLI', async () => {
  let calls = 0;
  const core = makeCore({ runHubCommand: async () => { calls += 1; return { ok: true }; } });
  await withServer(core, async (server) => {
    const res = await request(server.base, 'POST', '/api/dsh-llamacpp/run', {
      headers: post,
      body: { action: 'launch:router' },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, 'action_disabled');
    assert.equal(calls, 0);
  });
});

test('parameter preflight is reachable and its failure code maps to the status', async () => {
  const ok = makeCore();
  await withServer(ok, async (server) => {
    const res = await request(server.base, 'POST', '/api/dsh-llamacpp/param/plan', {
      headers: post,
      body: { rel: 'm', key: 'ctx-size', value: 65536 },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
  });

  const blocked = makeCore({ planParamChange: async () => ({ ok: false, code: 'file_changed', error: 'changed' }) });
  await withServer(blocked, async (server) => {
    const res = await request(server.base, 'POST', '/api/dsh-llamacpp/param/plan', { headers: post, body: {} });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, 'file_changed');
  });
});

test('read routes map their own failures: ini 404, inventory 503, docs 404', async () => {
  const core = makeCore({ readInventory: async () => ({ ok: false, error: 'no root' }) });
  await withServer(core, async (server) => {
    assert.equal((await request(server.base, 'GET', '/api/dsh-llamacpp/ini', { headers: authed })).status, 404);
    assert.equal((await request(server.base, 'GET', '/api/dsh-llamacpp/inventory', { headers: authed })).status, 503);
    assert.equal((await request(server.base, 'GET', '/api/dsh-llamacpp/docs?name=MODELS.md', { headers: authed })).status, 200);
    assert.equal((await request(server.base, 'GET', '/api/dsh-llamacpp/docs?name=nope.md', { headers: authed })).status, 404);
  });
});

test('an offline upstream is 200 with ok:false, not a 404', async () => {
  const core = makeCore({
    listRouterModels: async () => ({ ok: false, code: 'key_missing', error: 'no key' }),
  });
  await withServer(core, async (server) => {
    const res = await request(server.base, 'GET', '/api/dsh-llamacpp/router-models', { headers: authed });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, false);
    assert.equal(res.json.code, 'key_missing');
  });
});

test('unknown path is 404 and wrong method is 405', async () => {
  await withServer(makeCore(), async (server) => {
    assert.equal((await request(server.base, 'GET', '/api/dsh-llamacpp/nope', { headers: authed })).status, 404);
    assert.equal((await request(server.base, 'PUT', '/api/dsh-llamacpp/status', { headers: authed })).status, 405);
  });
});

test('all 19 declared routes are mounted', async () => {
  const core = makeCore({
    readLaunchMenus: async () => ({ ok: true, targets: [] }),
    readRouterKnobs: async () => ({ ok: true, knobs: [] }),
    listPortOwners: async () => ({ ok: true, owners: [] }),
  });
  await withServer(core, async (server) => {
    const { ROUTE_SPECS } = await import('../routes/registry.js');
    for (const spec of ROUTE_SPECS) {
      const res = spec.method === 'GET'
        ? await request(server.base, 'GET', spec.path, { headers: authed })
        : await request(server.base, 'POST', spec.path, { headers: post, body: {} });
      // A declared route answers JSON; only an unmounted path or a wrong verb
      // avoids that. A read route may legitimately report 404 for missing data.
      assert.ok(res.json !== null, `${spec.id} did not answer JSON (status ${res.status})`);
      assert.notEqual(res.status, 405, `${spec.id} rejected its own method`);
      assert.notEqual(res.status, 501, `${spec.id} has no handler`);
    }
  });
});

test('a body over the 16 KB cap is 413, not a crash', async () => {
  await withServer(makeCore(), async (server) => {
    const res = await request(server.base, 'POST', '/api/dsh-llamacpp/run', {
      headers: post,
      body: { action: 'diagnose', pad: 'x'.repeat(20 * 1024) },
    });
    assert.equal(res.status, 413);
  });
});

test('the shell and its assets are served without a token', async () => {
  await withServer(makeCore(), async (server) => {
    const shell = await request(server.base, 'GET', '/');
    assert.equal(shell.status, 200);
    assert.match(shell.text, /\/panel\.js/);
    assert.match(shell.text, /--dsw-alias-bg-base/);

    const panel = await request(server.base, 'GET', '/panel.js');
    assert.equal(panel.status, 200);
    assert.match(panel.text, /__llamacppToken/, 'the generated entry adds the token header');
    assert.match(panel.text, /id: '@kan-h\/dsh-llamacpp'/, 'the same bundle the DSH host loads');

    assert.equal((await request(server.base, 'GET', '/vendor/react.js')).status, 200);
    assert.equal((await request(server.base, 'GET', '/vendor/react-dom.js')).status, 200);
  });
});

test('no path outside the whitelist is readable', async () => {
  await withServer(makeCore(), async (server) => {
    for (const path of ['/package.json', '/../package.json', '/vendor/../package.json', '/core/config.js']) {
      const res = await request(server.base, 'GET', path);
      assert.equal(res.json?.ok, false, `${path} must not be served`);
      assert.equal(res.status, 404, path);
    }
  });
});

test('repeated asset requests stay identical and do not race', async () => {
  await withServer(makeCore(), async (server) => {
    const [a, b] = await Promise.all([
      request(server.base, 'GET', '/panel.js'),
      request(server.base, 'GET', '/panel.js'),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.text, b.text, 'the derived bundle must not change between requests');
  });
});

test('the standalone panel does not write into its installed package', async () => {
  const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-package-'));
  const installed = path.join(temp, 'package');
  try {
    fs.cpSync(packageDir, installed, {
      recursive: true,
      filter: (source) => !path.relative(packageDir, source).split(path.sep).some((part) => (
        part === 'node_modules' || part === 'dist'
      )),
    });
    const adapter = await import(pathToFileURL(path.join(installed, 'core', 'adapters', 'standalone.js')).href);
    const listener = adapter.createRequestListener({ handlers: {} }, { token: TOKEN });
    const res = {
      writeHead(status) { this.status = status; },
      end(body) { this.body = body; },
    };

    await listener({ method: 'GET', url: '/panel.js', headers: {} }, res);

    assert.equal(res.status, 200);
    assert.match(res.body.toString(), /@kan-h\/dsh-llamacpp/);
    assert.equal(fs.existsSync(path.join(installed, 'dist')), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('standalone startup leaves unrelated working-directory job data untouched', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-startup-'));
  const entry = fileURLToPath(new URL('../../bin/serve.mjs', import.meta.url));
  try {
    for (const existing of [true, false]) {
      const cwd = path.join(temp, existing ? 'existing' : 'empty');
      const jobs = path.join(cwd, '.jobs');
      const sentinel = '{"id":"unrelated","state":"running","createdAt":"2000-01-01"}\n';
      fs.mkdirSync(cwd);
      if (existing) {
        fs.mkdirSync(jobs);
        fs.writeFileSync(path.join(jobs, 'unrelated.json'), sentinel);
      }

      const child = spawn(process.execPath, [entry, '--no-open', '--port', '0'], {
        cwd,
        env: { ...process.env, LLAMACPP_ROOT: '', NODE_OPTIONS: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const closed = new Promise((resolve) => child.once('close', resolve));
      let timeout;
      try {
        let output = '';
        let errors = '';
        child.stderr.on('data', (chunk) => { errors += chunk.toString(); });
        await new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('standalone startup timed out')), 10000);
          child.once('error', reject);
          child.once('exit', (code) => reject(new Error(`standalone exited ${code}: ${errors}`)));
          child.stdout.on('data', (chunk) => {
            output += chunk.toString();
            if (output.includes('llama.cpp panel (standalone):')) resolve();
          });
        });

        if (existing) {
          assert.equal(fs.readFileSync(path.join(jobs, 'unrelated.json'), 'utf8'), sentinel);
          assert.deepEqual(fs.readdirSync(jobs), ['unrelated.json']);
        } else {
          assert.equal(fs.existsSync(jobs), false);
        }
      } finally {
        clearTimeout(timeout);
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await closed;
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('jobs run over HTTP: submit, poll by :id, read the log, and 404/400 for bad ids', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-jobs-http-'));
  try {
    const launcherRoot = path.join(dataDir, 'deploy');
    fs.mkdirSync(launcherRoot, { recursive: true });
    const core = createCore({
      config: { launcherRoot, userDataDir: path.join(dataDir, 'data'), allowLauncherWrites: true, routerApiKey: 'fixture-key' },
      services: {
        targetAvailable: () => false,
        installLlamaCpp: async ({ progress, log }) => {
          progress({ phase: 'download', pct: 50, detail: 'a.zip' });
          log('fixture download');
          return { ok: true, version: 'v', build: 'b1', variant: 'cpu', assets: ['a.zip'] };
        },
      },
    });
    await withServer(core, async (server) => {
      const created = await request(server.base, 'POST', '/api/dsh-llamacpp/jobs', {
        headers: post, body: { kind: 'download-llamacpp', input: { variant: 'cpu' } },
      });
      assert.equal(created.status, 200);
      const id = created.json.job.id;

      let job = null;
      for (let i = 0; i < 200; i += 1) {
        const res = await request(server.base, 'GET', `/api/dsh-llamacpp/jobs/${id}`, { headers: authed });
        assert.equal(res.status, 200);
        job = res.json.job;
        if (job.state === 'succeeded') break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(job.state, 'succeeded');
      assert.equal(job.result.build, 'b1');

      const logRes = await request(server.base, 'GET', `/api/dsh-llamacpp/jobs/${id}/log?tail=20`, { headers: authed });
      assert.equal(logRes.status, 200);
      assert.match(logRes.json.lines.join('\n'), /fixture download/);

      const list = await request(server.base, 'GET', '/api/dsh-llamacpp/jobs', { headers: authed });
      assert.equal(list.json.jobs.length, 1);

      assert.equal((await request(server.base, 'GET', '/api/dsh-llamacpp/jobs/no-such-job', { headers: authed })).status, 404);
      assert.equal((await request(server.base, 'GET', '/api/dsh-llamacpp/jobs/..%2Fescape', { headers: authed })).status, 400);
      assert.equal((await request(server.base, 'POST', `/api/dsh-llamacpp/jobs/${id}/cancel`, { headers: post, body: {} })).status, 409);
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('setup routes answer over HTTP and keep the write/launch switches', async () => {
  const core = makeCore({
    collectSetupState: async () => ({ ok: true, nextStep: 'install-llamacpp', steps: [], capabilities: {} }),
    detectEnvironment: async () => ({ ok: true, recommendation: { variant: 'cpu' }, warnings: [] }),
  });
  await withServer(core, async (server) => {
    const state = await request(server.base, 'GET', '/api/dsh-llamacpp/setup/state', { headers: authed });
    assert.equal(state.status, 200);
    assert.equal(state.json.nextStep, 'install-llamacpp');

    const detect = await request(server.base, 'POST', '/api/dsh-llamacpp/setup/detect', { headers: post, body: {} });
    assert.equal(detect.status, 200);
    assert.equal(detect.json.recommendation.variant, 'cpu');

    const install = await request(server.base, 'POST', '/api/dsh-llamacpp/setup/install-llamacpp', {
      headers: post, body: { variant: 'cpu' },
    });
    assert.equal(install.status, 403);
    assert.equal(install.json.code, 'write_disabled');

    const router = await request(server.base, 'POST', '/api/dsh-llamacpp/setup/start-router', { headers: post, body: {} });
    assert.equal(router.status, 403);
    assert.equal(router.json.code, 'launch_disabled');

    const smoke = await request(server.base, 'POST', '/api/dsh-llamacpp/setup/smoke', { headers: post, body: {} });
    assert.equal(smoke.status, 403);
    assert.equal(smoke.json.code, 'launch_disabled');

    const missingHeader = await request(server.base, 'POST', '/api/dsh-llamacpp/setup/detect', { headers: authed, body: {} });
    assert.equal(missingHeader.status, 403);
  });
});

test('profile-append dry-run is reachable over HTTP while apply needs the write switch', async () => {
  const calls = [];
  const core = makeCore({
    appendProfilePatch: (options) => {
      calls.push(options);
      return { ok: true, dryRun: options.apply !== true, applied: options.apply === true, diff: [] };
    },
  });
  await withServer(core, async (server) => {
    const dry = await request(server.base, 'POST', '/api/dsh-llamacpp/setup/profile-append', {
      headers: post, body: { profilePath: 'C:/profile/cordis.patch.yml' },
    });
    assert.equal(dry.status, 200);
    assert.equal(dry.json.dryRun, true);
    assert.equal(calls[0].profilePath, 'C:/profile/cordis.patch.yml');

    const apply = await request(server.base, 'POST', '/api/dsh-llamacpp/setup/profile-append', {
      headers: post, body: { profilePath: 'C:/profile/cordis.patch.yml', apply: true },
    });
    assert.equal(apply.status, 403);
    assert.equal(apply.json.code, 'write_disabled');
    assert.equal(calls.length, 1);
  });
});

test('standalone launcher writes require an explicit CLI opt-in', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-writes-'));
  const entry = fileURLToPath(new URL('../../bin/serve.mjs', import.meta.url));
  try {
    for (const allowWrites of [false, true]) {
      const args = [entry, '--no-open', '--port', '0', '--root', temp];
      if (allowWrites) args.push('--allow-writes');
      const child = spawn(process.execPath, args, {
        cwd: temp,
        env: { ...process.env, LLAMACPP_ROOT: '', NODE_OPTIONS: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const closed = new Promise((resolve) => child.once('close', resolve));
      let timeout;
      try {
        let output = '';
        let errors = '';
        child.stderr.on('data', (chunk) => { errors += chunk.toString(); });
        const url = await new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('standalone startup timed out')), 10000);
          child.once('error', reject);
          child.once('exit', (code) => reject(new Error(`standalone exited ${code}: ${errors}`)));
          child.stdout.on('data', (chunk) => {
            output += chunk.toString();
            const match = output.match(/open: (http[^\s]+)/);
            if (match) resolve(new URL(match[1]));
          });
        });
        const headers = { 'x-llamacpp-token': url.searchParams.get('token') };
        const status = await request(url.origin, 'GET', '/api/dsh-llamacpp/status', { headers });
        assert.equal(status.json.status.capabilities.allowLauncherWrites, allowWrites);

        const result = await request(url.origin, 'POST', '/api/dsh-llamacpp/param/apply', {
          headers: { ...headers, 'x-dsh-llamacpp': '1' },
          body: {},
        });
        if (allowWrites) assert.notEqual(result.json.code, 'write_disabled');
        else assert.equal(result.json.code, 'write_disabled');
      } finally {
        clearTimeout(timeout);
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await closed;
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
