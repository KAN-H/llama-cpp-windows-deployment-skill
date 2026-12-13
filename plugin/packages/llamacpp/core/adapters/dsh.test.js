import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, inject, name } from '../../index.js';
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
  assert.equal(routes.length, ROUTE_SPECS.length);
  assert.deepEqual(routes.map((r) => r.path).sort(), ROUTE_SPECS.map((r) => r.path).sort());
  assert.ok(routes.every((r) => r.kind === 'exact'));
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
