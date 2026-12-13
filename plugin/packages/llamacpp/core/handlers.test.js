import test from 'node:test';
import assert from 'node:assert/strict';
import { createCore } from './core.js';
import { ROUTE_SPECS } from './routes/registry.js';

test('every route declared in the registry has a handler on the core', () => {
  const core = createCore({ config: {}, services: {} });
  for (const route of ROUTE_SPECS) {
    assert.equal(
      typeof core.handlers[route.handler],
      'function',
      `${route.id}: core.handlers.${route.handler} is missing`,
    );
  }
});

test('a failing collaborator yields ok:false instead of throwing', async () => {
  const core = createCore({
    config: {},
    services: { readInventory: () => { throw new Error('boom'); } },
  });
  const result = await core.handlers.getInventory();
  assert.equal(result.ok, false);
  assert.match(result.error, /boom/);
});

test('a json read action returns the parsed payload, not just a flag', async () => {
  const core = createCore({
    config: {},
    services: {
      runHubCommand: async () => ({
        ok: true, exitCode: 0, timedOut: false, elapsedMs: 4,
        text: '{"ok": true, "models": [{"rel": "m", "tunables": []}]}',
        truncated: false, charCount: 48,
      }),
    },
  });
  const wrapped = await core.handlers.runAction({ action: 'params-json' });
  assert.equal(wrapped.ok, true);
  assert.equal(wrapped.result.json, true, 'the route is marked machine-readable');
  assert.equal(wrapped.result.data.ok, true, 'the parsed payload must be present');
  assert.equal(wrapped.result.data.models[0].rel, 'm');
});

test('a json read action with unparsable output still reports the text', async () => {
  const core = createCore({
    config: {},
    services: {
      runHubCommand: async () => ({
        ok: false, exitCode: 1, timedOut: false, elapsedMs: 4,
        text: 'Traceback (most recent call last): boom',
        truncated: false, charCount: 35,
      }),
    },
  });
  const wrapped = await core.handlers.runAction({ action: 'params-json' });
  assert.equal(wrapped.result.data, undefined);
  assert.match(wrapped.result.text, /boom/);
});

test('a disabled write never reaches the CLI', async () => {
  let calls = 0;
  const core = createCore({
    config: { allowLauncherWrites: false },
    services: { applyParamChange: async () => { calls += 1; return { ok: true }; } },
  });
  const result = await core.handlers.applyParam({ rel: 'm', key: 'ctx-size', value: 1 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'write_disabled');
  assert.equal(calls, 0, 'the CLI must not be invoked when writes are disabled');
});

test('router knob writes are gated by the same switch', async () => {
  let calls = 0;
  const core = createCore({
    config: { allowLauncherWrites: false },
    services: { applyRouterKnob: async () => { calls += 1; return { ok: true }; } },
  });
  const result = await core.handlers.applyRouterKnob({ key: 'sleep-idle-seconds', value: '900' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'write_disabled');
  assert.equal(calls, 0);
});

test('launch is refused when disabled, and a retired target is refused even when enabled', async () => {
  let launched = 0;
  const track = () => { launched += 1; return { ok: true }; };

  const off = createCore({ config: { allowLaunch: false }, services: { launchLauncher: track } });
  const refused = await off.handlers.runAction('launch:router');
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'action_disabled');

  const on = createCore({
    config: { allowLaunch: true },
    services: { launchLauncher: track, targetAvailable: () => false },
  });
  const missing = await on.handlers.runAction('launch:qwen');
  assert.equal(missing.ok, false);
  assert.match(missing.error, /missing/);

  assert.equal(launched, 0, 'no console window may be opened in either case');
});

test('router actions report key_missing rather than guessing a credential', async () => {
  const core = createCore({ config: { allowLaunch: true, routerApiKeyEnv: 'NO_SUCH_KEY_VAR' }, services: {} });
  for (const call of [
    () => core.handlers.routerLoad({ model: 'x' }),
    () => core.handlers.routerUnload({ model: 'x' }),
    () => core.handlers.routerWake({ model: 'x' }),
  ]) {
    const result = await call();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'key_missing');
  }
});

test('the key itself never appears in a router payload', async () => {
  const secret = 'sk-should-never-leak';
  const core = createCore({
    config: { allowLaunch: true, routerApiKey: secret },
    services: { listRouterModels: async (cfg, key, source) => ({ ok: true, keySource: source, models: [] }) },
  });
  const result = await core.handlers.routerModels();
  assert.equal(result.ok, true);
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('opening an unknown target is refused without touching the shell', async () => {
  let opened = 0;
  const core = createCore({ config: {}, services: { openWithShell: () => { opened += 1; return { ok: true }; } } });
  const result = await core.handlers.runAction('open:nope');
  assert.equal(result.ok, true, 'the action itself is allowed');
  assert.equal(result.result.ok, false);
  assert.equal(opened, 0);
});

test('stop needs a known target or a valid port', async () => {
  const core = createCore({ config: { allowLaunch: true }, services: { stopPortService: async () => ({ ok: true }) } });
  const noPort = await core.handlers.stopService({});
  assert.equal(noPort.ok, false);
  assert.equal(noPort.code, 'bad_port');

  const badTarget = await core.handlers.stopService({ target: 'nope' });
  assert.equal(badTarget.code, 'target_unknown');
});
