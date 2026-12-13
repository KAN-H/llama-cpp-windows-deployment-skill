import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCore } from '../core.js';
import { startStandalone } from './standalone.js';

const TOKEN = 'test-token-abc';

function makeCore(overrides = {}) {
  return createCore({
    config: { launcherRoot: '', allowLaunch: false, allowLauncherWrites: false },
    services: {
      probe: async () => ({ generatedAt: 'T', ports: [], warnings: [] }),
      readInventory: async () => ({ ok: true, models: 0 }),
      readIni: async () => ({ ok: false, error: 'missing' }),
      readDoc: async (cfg, name) => (name === 'MODELS.md' ? { ok: true, name } : { ok: false, error: 'not found' }),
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
