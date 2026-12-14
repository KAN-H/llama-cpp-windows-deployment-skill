import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, inject, name } from '../../index.js';
import { planDshMounts, prefixOf } from './dsh.js';
import { ROUTE_SPECS } from '../routes/registry.js';

/** Minimal cordis-shaped context: records registrations, fakes the web server. */
function fakeCtx({ withWebServer = false, credentials } = {}) {
  const tools = new Map();
  const routes = [];
  const effects = [];
  const services = new Map();
  if (withWebServer) {
    services.set('webServer', {
      register(spec) {
        routes.push(spec);
        return () => {};
      },
    });
  }
  if (credentials) services.set('credentials', credentials);

  const ctx = {
    tools: {
      register(tool) {
        tools.set(tool.name, tool);
      },
    },
    get(serviceName) {
      return services.get(serviceName);
    },
    inject(deps, run) {
      if (deps.every((d) => services.has(d))) run(ctx);
    },
    effect(setup, label) {
      effects.push({ label, dispose: setup() });
    },
  };
  return { ctx, tools, routes, effects };
}

test('the plugin declares the expected identity and hard dependency', () => {
  assert.equal(name, 'llamacpp');
  assert.deepEqual(inject, ['tools']);
});

test('default config registers exactly six tools and no launch tool', () => {
  const { ctx, tools } = fakeCtx();
  apply(ctx, {});
  assert.deepEqual([...tools.keys()].sort(), [
    'llamacpp_audit', 'llamacpp_diagnose', 'llamacpp_guide',
    'llamacpp_params', 'llamacpp_status', 'llamacpp_update',
  ]);
});

test('allowLaunch adds the seventh tool', () => {
  const { ctx, tools } = fakeCtx();
  apply(ctx, { allowLaunch: true });
  assert.equal(tools.size, 7);
  assert.ok(tools.has('llamacpp_launch'));
});

test('a stray truthy value does not enable launching', () => {
  const { ctx, tools } = fakeCtx();
  apply(ctx, { allowLaunch: 'true' });
  assert.equal(tools.has('llamacpp_launch'), false);
});

test('every declared route is mounted on the host web server', () => {
  const { ctx, routes } = fakeCtx({ withWebServer: true });
  apply(ctx, {});
  const exact = new Set(routes.filter((r) => r.kind === 'exact').map((r) => r.path));
  const prefix = new Set(routes.filter((r) => r.kind === 'prefix').map((r) => r.path));
  for (const spec of ROUTE_SPECS) {
    if (spec.path.includes('/:')) assert.ok(prefix.has(prefixOf(spec.path)), `${spec.id}: missing prefix mount`);
    else assert.ok(exact.has(spec.path), `${spec.id}: missing exact mount`);
  }
  // The host throws on a duplicate (kind, path); the mount plan must not create one.
  assert.equal(new Set(routes.map((r) => `${r.kind} ${r.path}`)).size, routes.length);
  assert.equal(routes.length, planDshMounts().length);
});

function callRoute(handler, method, url, { body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const listeners = new Map();
    const req = {
      method,
      url,
      headers,
      on(event, cb) { listeners.set(event, cb); return req; },
      resume() {},
      destroy() {},
    };
    const res = {
      writeHead(status) { this.status = status; },
      end(text) {
        let json = null;
        try { json = JSON.parse(text); } catch { /* non-JSON */ }
        resolve({ status: this.status, json });
      },
    };
    handler(req, res);
    if (body !== undefined) {
      // readJson() registers its listeners synchronously before the first await.
      setImmediate(() => {
        listeners.get('data')?.(Buffer.from(JSON.stringify(body)));
        listeners.get('end')?.();
      });
    }
  });
}

test('GET and POST /jobs share one exact mount and pick the handler by method', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-dsh-data-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const { ctx, routes } = fakeCtx({ withWebServer: true });
  apply(ctx, { launcherRoot: '', userDataDir: dataDir });
  const jobsRoute = routes.find((r) => r.kind === 'exact' && r.path === '/api/dsh-llamacpp/jobs');
  assert.ok(jobsRoute, 'the jobs path is mounted exactly once for both verbs');

  const getRes = await callRoute(jobsRoute.handler, 'GET', '/api/dsh-llamacpp/jobs');
  assert.equal(getRes.status, 200);
  assert.equal(getRes.json.ok, true);
  assert.ok(Array.isArray(getRes.json.jobs));

  const postRes = await callRoute(jobsRoute.handler, 'POST', '/api/dsh-llamacpp/jobs', {
    headers: { 'x-dsh-llamacpp': '1' },
    body: { kind: 'download-llamacpp' },
  });
  assert.equal(postRes.status, 403);
  assert.equal(postRes.json.code, 'write_disabled');

  const missingHeader = await callRoute(jobsRoute.handler, 'POST', '/api/dsh-llamacpp/jobs', { body: { kind: 'download-llamacpp' } });
  assert.equal(missingHeader.status, 403);
  assert.match(missingHeader.json.error, /x-dsh-llamacpp/);

  const wrongMethod = await callRoute(jobsRoute.handler, 'DELETE', '/api/dsh-llamacpp/jobs');
  assert.equal(wrongMethod.status, 405);
});

test('the prefix mount resolves :id routes and 404s unknown subpaths', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-dsh-jobs-'));
  try {
    const { ctx, routes } = fakeCtx({ withWebServer: true });
    apply(ctx, { launcherRoot: root, userDataDir: path.join(root, 'data') });
    const jobsRoute = routes.find((r) => r.kind === 'exact' && r.path === '/api/dsh-llamacpp/jobs');
    const created = await callRoute(jobsRoute.handler, 'POST', '/api/dsh-llamacpp/jobs', {
      headers: { 'x-dsh-llamacpp': '1' },
      body: { kind: 'download-llamacpp' },
    });
    assert.equal(created.status, 403, 'writes stay off by default, so no job is queued');

    const jobsPrefix = routes.find((r) => r.kind === 'prefix' && r.path === '/api/dsh-llamacpp/jobs');
    assert.ok(jobsPrefix, 'the :id templates share one prefix mount');
    const missing = await callRoute(jobsPrefix.handler, 'GET', '/api/dsh-llamacpp/jobs/does-not-exist');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.code, 'not_found');
    const bad = await callRoute(jobsPrefix.handler, 'GET', '/api/dsh-llamacpp/jobs/..%2Fescape');
    assert.equal(bad.status, 400);
    const nowhere = await callRoute(jobsPrefix.handler, 'GET', '/api/dsh-llamacpp/jobs/x/y/z');
    assert.equal(nowhere.status, 404);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('without a web server the plugin still applies and exposes only tools', () => {
  const { ctx, tools, routes, effects } = fakeCtx();
  apply(ctx, {});
  assert.equal(routes.length, 0);
  assert.equal(effects.length, 0, 'no effect is created when the service is absent');
  assert.equal(tools.size, 6);
});

test('update tool previews and refuses to write when the switch is off', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-empty-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { ctx, tools } = fakeCtx();
  apply(ctx, { launcherRoot: root, allowLauncherWrites: false });
  const update = tools.get('llamacpp_update');

  const preview = await update.execute({});
  // No real launcher is reachable here, so a readable error is the correct shape.
  assert.equal(typeof preview.ok, 'boolean');

  const write = await update.execute({ apply: true });
  assert.equal(write.ok, false);
  assert.equal(write.code, 'action_disabled');
});

test('launch tool refuses when only the tool-side switch is on but the target is retired', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-empty-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { ctx, tools } = fakeCtx();
  apply(ctx, { launcherRoot: root, allowLaunch: true });
  const launch = tools.get('llamacpp_launch');
  const result = await launch.execute({ target: 'router' });
  assert.equal(result.ok, false);
  assert.match(String(result.error), /missing/i);
});

test('a missing web server or credentials service does not throw on apply', () => {
  const { ctx } = fakeCtx();
  assert.doesNotThrow(() => apply(ctx, { routerApiKeyEnv: 'DSH_TEST_ROUTER_KEY_NOT_SET' }));
});
