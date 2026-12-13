import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createCore } from './core.js';
import { handleRequest } from './routes/dispatch.js';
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

test('the logs route returns the envelope consumed by the panel', async () => {
  const core = createCore({
    config: { logFiles: ['sample.log'] },
    services: {
      resolveLauncherRoot: () => ({ root: '', rootExists: false, source: 'unset' }),
      targetAvailable: () => false,
      tailLines: () => ({ exists: true, bytes: 3, lines: ['log'] }),
    },
  });
  const spec = ROUTE_SPECS.find((route) => route.id === 'logs');
  const res = {
    writeHead(status) { this.status = status; },
    end(body) { this.body = JSON.parse(body); },
  };
  await handleRequest(core, spec, { method: 'GET', headers: {}, url: spec.path }, res);

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.logs.configured, 1);
  assert.deepEqual(res.body.logs.files[0].lines, ['log']);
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

test('unsupported structured preview reports an incompatible launcher', async () => {
  const core = createCore({
    config: {},
    services: {
      runHubCommand: async () => ({
        ok: false, exitCode: 2, timedOut: false, elapsedMs: 4, truncated: false,
        text: 'usage: llama-hub [options]\nllama-hub: error: unrecognized arguments: --json\n',
      }),
    },
  });
  const result = await core.handlers.runAction({ action: 'params-json' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'launcher_contract_old');
  assert.match(result.error, /启动器版本过旧或不兼容/);
  assert.match(result.error, /--json/);

  const unrelated = createCore({
    config: {},
    services: {
      runHubCommand: async () => ({
        ok: false, exitCode: 2, timedOut: false, elapsedMs: 4, truncated: false,
        text: 'launcher: error: unrecognized arguments: --different\n',
      }),
    },
  });
  const otherResult = await unrelated.handlers.runAction({ action: 'params-json' });
  assert.equal(otherResult.ok, true);
  assert.equal(otherResult.result.code, undefined);
  assert.equal(otherResult.result.ok, false);
});

test('unsupported parameter planning reports an incompatible launcher', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-contract-'));
  try {
    const entry = path.join(root, 'fake-launcher.cjs');
    fs.writeFileSync(entry, "process.stderr.write('update_launchers.py: error: unrecognized arguments: --param-plan sample ctx-size 1024 --json\\n'); process.exitCode = 2;\n");
    const core = createCore({ config: { launcherRoot: root, entryScript: 'fake-launcher.cjs', pythonPath: process.execPath } });
    const result = await core.handlers.planParam({ rel: 'sample', key: 'ctx-size', value: 1024 });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'launcher_contract_old');
    assert.match(result.error, /启动器版本过旧或不兼容/);
    assert.match(result.error, /--param-plan/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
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

test('router model arguments cannot echo the resolved API key', async () => {
  const secret = 'fixture-router-secret';
  let authorization;
  const server = http.createServer((req, res) => {
    authorization = req.headers.authorization;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      data: [{ id: 'model', status: { value: 'loaded', args: ['--api-key', secret] } }],
    }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const core = createCore({
      config: { routerBase: `http://127.0.0.1:${server.address().port}`, routerApiKey: secret },
      services: {
        resolveLauncherRoot: () => ({ root: '', rootExists: false, source: 'unset' }),
        targetAvailable: () => false,
      },
    });
    const result = await core.handlers.routerModels();
    assert.equal(result.ok, true);
    assert.equal(authorization, `Bearer ${secret}`);
    assert.equal(JSON.stringify(result).includes(secret), false);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('router management success and errors cannot echo the resolved API key', async () => {
  const secret = 'fixture-router-secret';
  const authorizations = [];
  const server = http.createServer((req, res) => {
    authorizations.push(req.headers.authorization);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/models/load') {
      res.end(JSON.stringify({ success: true, nested: { [secret]: secret } }));
    } else {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { message: `fixture failure ${secret}`, type: 'test' } }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const core = createCore({
      config: {
        routerBase: `http://127.0.0.1:${server.address().port}`,
        routerApiKey: secret,
        allowLaunch: true,
      },
      services: {
        resolveLauncherRoot: () => ({ root: '', rootExists: false, source: 'unset' }),
        targetAvailable: () => false,
        readFreshness: () => ({ ok: true, stale: false }),
      },
    });
    const results = [
      await core.handlers.routerLoad({ model: 'model' }),
      await core.handlers.routerUnload({ model: 'model' }),
      await core.handlers.routerWake({ model: 'model' }),
    ];
    assert.deepEqual(results.map((result) => result.ok), [true, false, false]);
    assert.deepEqual(authorizations, Array(3).fill(`Bearer ${secret}`));
    assert.equal(JSON.stringify(results).includes(secret), false);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('DSH credentials resolve the key for all router operations', async () => {
  const secret = 'fixture-router-key';
  const calls = [];
  const action = (name) => async (_cfg, key, model) => {
    calls.push({ name, key, model });
    return { ok: true };
  };
  const core = createCore({
    config: { allowLaunch: true, routerApiKeyEnv: 'FIXTURE_ROUTER_KEY' },
    services: {
      resolveLauncherRoot: () => ({ root: '', rootExists: false, source: 'unset' }),
      targetAvailable: () => false,
      readFreshness: () => ({ ok: true, stale: false }),
      credentials: {
        async resolve(name) {
          assert.equal(name, 'FIXTURE_ROUTER_KEY');
          return { value: secret };
        },
      },
      listRouterModels: async (_cfg, key, source) => {
        calls.push({ name: 'list', key, source });
        return { ok: true, models: [] };
      },
      loadRouterModel: action('load'),
      unloadRouterModel: action('unload'),
      wakeRouterModel: action('wake'),
    },
  });

  const results = [
    await core.handlers.routerModels(),
    await core.handlers.routerLoad({ model: 'fixture' }),
    await core.handlers.routerUnload({ model: 'fixture' }),
    await core.handlers.routerWake({ model: 'fixture' }),
  ];

  assert.ok(results.every((result) => result.ok));
  assert.equal(results[0].keyReady, true);
  assert.deepEqual(calls.map((call) => call.name), ['list', 'load', 'unload', 'wake']);
  assert.ok(calls.every((call) => call.key === secret));
  assert.equal(calls[0].source, 'service');
  assert.equal(JSON.stringify(results).includes(secret), false);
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
