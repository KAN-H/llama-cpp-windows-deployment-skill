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

// ---------------------------------------------------------------- setup / jobs

async function waitJob(core, id) {
  for (let i = 0; i < 300; i += 1) {
    const res = await core.handlers.getJob({ params: { id } });
    if (!res.ok) return res;
    if (['succeeded', 'failed', 'cancelled'].includes(res.job.state)) return res;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`job ${id} did not settle`);
}

function tempWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-setup-'));
  const dataDir = path.join(root, 'data');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, dataDir };
}

test('setup state reads the deployment and reports the next step plus switches', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLaunch: true, allowLauncherWrites: false },
    services: {
      probePort: async () => ({ listening: false }),
      httpGetJson: async () => ({ ok: false, status: 0, json: null }),
      probeLauncherContract: async () => { throw new Error('must not probe without a payload'); },
    },
  });
  const state = await core.handlers.getSetupState();
  assert.equal(state.ok, true);
  assert.equal(state.nextStep, 'install-llamacpp');
  assert.deepEqual(state.capabilities, { allowLaunch: true, allowLauncherWrites: false });

  const unset = createCore({ config: {}, services: {} });
  const missing = await unset.handlers.getSetupState();
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'launcher_root_missing');
});

test('setup detect returns the injected environment report', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  let seen;
  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, ports: { router: 9099 } },
    services: {
      detectEnvironment: async (options) => {
        seen = options;
        return { ok: true, gpu: null, recommendation: { variant: 'cpu', reason: 'fixture' }, warnings: [] };
      },
    },
  });
  const result = await core.handlers.detectSetup();
  assert.equal(result.ok, true);
  assert.equal(result.recommendation.variant, 'cpu');
  assert.equal(seen.launcherRoot, root);
  assert.equal(seen.ports.router, 9099);
});

test('install-llamacpp is gated by allowLauncherWrites and runs as a persisted job', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  let calls = 0;
  const services = {
    installLlamaCpp: async ({ progress, log }) => {
      calls += 1;
      progress({ phase: 'download', pct: 40, detail: 'fixture.zip' });
      log('downloading fixture.zip');
      return { ok: true, version: 'version: 1.1.1-dev (build 13263)', build: 'b13263', tag: 'b13263', variant: 'cpu-x64', assets: ['fixture.zip'] };
    },
  };
  const off = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: false }, services });
  const refused = await off.handlers.installLlamaCppJob({ variant: 'cpu' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'write_disabled');
  assert.equal(calls, 0);

  const on = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true }, services });
  const bad = await on.handlers.installLlamaCppJob({ variant: 'vulkan' });
  assert.equal(bad.code, 'bad_request');

  const submitted = await on.handlers.installLlamaCppJob({ variant: 'cpu', build: 'b13263' });
  assert.equal(submitted.ok, true);
  assert.equal(submitted.job.kind, 'download-llamacpp');
  const done = await waitJob(on, submitted.job.id);
  assert.equal(done.job.state, 'succeeded');
  assert.equal(done.job.result.version, 'version: 1.1.1-dev (build 13263)');
  assert.equal(done.job.progress.pct, 100);

  const record = JSON.parse(fs.readFileSync(path.join(dataDir, 'install-record.json'), 'utf8'));
  assert.equal(record.source, 'download');
  assert.equal(record.build, 'b13263');
  assert.equal(record.variant, 'cpu-x64');

  const logResult = await on.handlers.getJobLog({ params: { id: submitted.job.id }, query: { tail: '50' } });
  assert.equal(logResult.ok, true);
  assert.match(logResult.lines.join('\n'), /downloading fixture\.zip/);

  const list = await on.handlers.listJobs();
  assert.equal(list.ok, true);
  assert.equal(list.jobs[0].id, submitted.job.id);

  const late = await on.handlers.cancelJob({ params: { id: submitted.job.id } });
  assert.equal(late.ok, false);
  assert.equal(late.code, 'too_late');
});

test('jobs: unknown kind, unknown id and traversal ids are refused cleanly', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const core = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true }, services: {} });

  const unknownKind = await core.handlers.submitJob({ kind: 'mystery' });
  assert.equal(unknownKind.ok, false);
  assert.equal(unknownKind.code, 'job_kind_unknown');

  const unknownId = await core.handlers.getJob({ params: { id: 'download-llamacpp-nope' } });
  assert.equal(unknownId.ok, false);
  assert.equal(unknownId.code, 'not_found');

  const traversal = await core.handlers.getJob({ params: { id: '../../etc/passwd' } });
  assert.equal(traversal.ok, false);
  assert.equal(traversal.code, 'bad_request');

  const noId = await core.handlers.getJobLog({ params: {} });
  assert.equal(noId.code, 'bad_request');

  const cancelMissing = await core.handlers.cancelJob({ params: { id: 'missing-id' } });
  assert.equal(cancelMissing.ok, false);
  assert.equal(cancelMissing.code, 'not_found');
});

test('a running job can be cancelled and the handler sees the abort signal', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  let started;
  const startGate = new Promise((resolve) => { started = resolve; });
  let aborted = false;
  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true },
    services: {
      installLlamaCpp: ({ signal }) => new Promise((_resolve, reject) => {
        started();
        signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); });
      }),
    },
  });
  const submitted = await core.handlers.installLlamaCppJob({});
  await startGate;
  const cancelled = await core.handlers.cancelJob({ params: { id: submitted.job.id } });
  assert.equal(cancelled.ok, true);
  const done = await waitJob(core, submitted.job.id);
  assert.equal(done.job.state, 'cancelled');
  assert.equal(aborted, true);
});

test('install-payload defaults to a dry-run plan and only writes after apply', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const calls = [];
  let payloadResult = (options) => ({
    ok: true,
    entries: [{ name: 'llama_hub.py', action: 'create' }],
    conflicts: [],
    changed: options.apply ? [{ name: 'llama_hub.py', action: 'create' }] : undefined,
    unchanged: [],
    payload: { payloadVersion: 'p' },
  });
  const services = {
    installPayload: (options) => {
      calls.push(options);
      return payloadResult(options);
    },
  };
  const core = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true }, services });

  const plan = await core.handlers.installPayloadAction({});
  assert.equal(plan.ok, true);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.applied, false);
  assert.deepEqual(calls.map((item) => item.apply), [false]);

  const applied = await core.handlers.installPayloadAction({ apply: true });
  assert.equal(applied.ok, true);
  assert.equal(applied.job.kind, 'install-payload');
  const done = await waitJob(core, applied.job.id);
  assert.equal(done.job.state, 'succeeded');
  assert.deepEqual(calls.map((item) => [item.apply, item.force]), [[false, undefined], [true, false]]);

  // A modified file is not overwritten silently: the job fails with the conflict detail.
  payloadResult = () => ({
    ok: false, code: 'payload_conflict', error: '1 个载荷文件被修改过',
    conflicts: [{ name: 'llama_hub.py' }],
  });
  const conflict = await core.handlers.installPayloadAction({ apply: true, force: false });
  const failed = await waitJob(core, conflict.job.id);
  assert.equal(failed.job.state, 'failed');
  assert.equal(failed.job.error.code, 'payload_conflict');
  assert.equal(failed.job.error.detail.conflicts[0].name, 'llama_hub.py');
});

test('install-payload apply is refused when writes are disabled', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  let calls = 0;
  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: false },
    services: { installPayload: () => { calls += 1; return { ok: true }; } },
  });
  const applied = await core.handlers.installPayloadAction({ apply: true });
  assert.equal(applied.ok, false);
  assert.equal(applied.code, 'write_disabled');
  assert.equal(calls, 0, 'refused before any file is touched');
});

test('build-llamacpp validates its source and records imported builds', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  let seen;
  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true },
    services: {
      buildLlamaCpp: async (job) => {
        seen = job;
        job.progress({ phase: 'build', pct: 50 });
        return { ok: true, source: 'build', variant: 'cpu', version: 'version: fixture', files: 3 };
      },
    },
  });
  const missing = await core.handlers.buildLlamaCppJob({});
  assert.equal(missing.code, 'bad_request');

  const submitted = await core.handlers.buildLlamaCppJob({ sourceDir: 'C:/src/llama.cpp', variant: 'cpu', extra: 'ignored' });
  assert.equal(submitted.ok, true);
  const done = await waitJob(core, submitted.job.id);
  assert.equal(done.job.state, 'succeeded');
  assert.equal(seen.input.sourceDir, 'C:/src/llama.cpp');
  assert.equal(seen.input.extra, undefined, 'unknown fields are not forwarded to the job');

  const record = JSON.parse(fs.readFileSync(path.join(dataDir, 'install-record.json'), 'utf8'));
  assert.equal(record.source, 'build');
  assert.equal(record.version, 'version: fixture');
});

test('apply-update bootstraps a fresh deployment with --extract, then runs --accept-new with --chat', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const calls = [];
  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true },
    services: {
      runHubCommand: async (options) => {
        calls.push(options);
        return options.args.includes('--extract')
          ? { ok: true, exitCode: 0, timedOut: false, elapsedMs: 5, truncated: false, text: 'registry written\n', charCount: 17 }
          : { ok: true, exitCode: 0, timedOut: false, elapsedMs: 5, truncated: false, text: 'wrote models-config.ini\n', charCount: 26 };
      },
    },
  });
  const submitted = await core.handlers.submitJob({ kind: 'apply-update' });
  assert.equal(submitted.ok, true);
  const done = await waitJob(core, submitted.job.id);
  assert.equal(done.job.state, 'succeeded');
  assert.equal(done.job.result.extracted, true);
  assert.equal(done.job.result.chatDir, path.join(root, 'models'));
  assert.deepEqual(calls.map((call) => call.args), [
    ['--extract', '--chat', path.join(root, 'models')],
    ['--fix-moe', '--accept-new', '--yes', '--chat', path.join(root, 'models')],
  ]);
  assert.equal(calls[0].root, root);
  assert.match(done.job.result.tail, /models-config\.ini/);
});

test('apply-update skips --extract when the registry already defines launchers and surfaces exit 2', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  fs.mkdirSync(path.join(root, 'launcher'), { recursive: true });
  fs.writeFileSync(path.join(root, 'launcher', 'launcher-models.json'),
    JSON.stringify({ chat_dir: path.join(root, 'custom-models'), launchers: { cpu: {} } }));

  const calls = [];
  const ok = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true },
    services: {
      runHubCommand: async (options) => {
        calls.push(options);
        return { ok: true, exitCode: 0, timedOut: false, elapsedMs: 5, truncated: false, text: 'updated\n', charCount: 8 };
      },
    },
  });
  const first = await waitJob(ok, (await ok.handlers.submitJob({ kind: 'apply-update' })).job.id);
  assert.equal(first.job.state, 'succeeded');
  assert.equal(first.job.result.extracted, false);
  assert.deepEqual(calls.map((call) => call.args), [
    ['--fix-moe', '--accept-new', '--yes', '--chat', path.join(root, 'custom-models')],
  ]);

  const needsConfirm = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true },
    services: {
      runHubCommand: async () => ({ ok: false, exitCode: 2, timedOut: false, elapsedMs: 5, truncated: false, text: 'new model needs confirmation\n', charCount: 30 }),
    },
  });
  const second = await needsConfirm.handlers.submitJob({ kind: 'apply-update' });
  const failed = await waitJob(needsConfirm, second.job.id);
  assert.equal(failed.job.state, 'failed');
  assert.equal(failed.job.error.code, 'needs_confirm');
  assert.match(failed.job.error.hint, /DEC-001/);
  assert.equal(failed.job.error.detail.exitCode, 2);
});

test('profile-append passes profilePath, defaults from config, and gates writes', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const calls = [];
  const services = {
    appendProfilePatch: (options) => {
      calls.push(options);
      return { ok: true, dryRun: options.apply !== true, applied: options.apply === true, diff: [] };
    },
  };
  const profilePath = path.join(root, 'profile', 'cordis.patch.yml');
  const off = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, profilePath, allowLauncherWrites: false },
    services,
  });
  const plan = await off.handlers.profileAppend({});
  assert.equal(plan.ok, true);
  assert.equal(plan.dryRun, true);
  assert.equal(calls[0].profilePath, profilePath);
  assert.equal(calls[0].apply, false);

  const refused = await off.handlers.profileAppend({ apply: true, expectedSha: 'abc' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'write_disabled');
  assert.equal(calls.length, 1, 'no write call while the switch is off');

  const on = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true },
    services,
  });
  const noPath = await on.handlers.profileAppend({ apply: true });
  assert.equal(noPath.code, 'bad_request');

  const applied = await on.handlers.profileAppend({ apply: true, profilePath, expectedSha: 'abc' });
  assert.equal(applied.ok, true);
  assert.equal(applied.applied, true);
  assert.equal(calls[1].apply, true);
  assert.equal(calls[1].expectedSha, 'abc');
  assert.equal(calls[1].rows, undefined, 'rows are fixed to the suite default, never taken from the request');
});

test('import-model previews without writes, copies with writes, and validates source', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const calls = [];
  const chatDir = path.join(root, 'models');
  const services = {
    readChatDir: () => chatDir,
    planModelImport: (options) => ({ ok: true, source: options.source, destDir: path.join(options.chatDir, 'M'), files: [1] }),
    importModel: (options) => {
      calls.push(options);
      return { ok: true, destDir: path.join(options.chatDir, 'M'), copied: ['m.gguf'], warnings: [] };
    },
  };
  const off = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: false }, services });

  const plan = await off.handlers.importModelAction({ source: 'D:/models/m.gguf', plan: true });
  assert.equal(plan.ok, true);
  assert.equal(plan.destDir, path.join(chatDir, 'M'));
  const refused = await off.handlers.importModelAction({ source: 'D:/models/m.gguf' });
  assert.equal(refused.code, 'write_disabled');
  assert.equal(calls.length, 0);

  const on = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true }, services });
  const missing = await on.handlers.importModelAction({});
  assert.equal(missing.code, 'bad_request');
  const imported = await on.handlers.importModelAction({ source: 'D:/models/m.gguf' });
  assert.equal(imported.ok, true);
  assert.equal(calls[0].chatDir, chatDir);
  assert.equal(calls[0].source, 'D:/models/m.gguf');
});

test('start-router needs allowLaunch, reuses a healthy router and refuses non-loopback hosts', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const spawns = [];
  const services = {
    probePort: async () => ({ listening: false }),
    httpGetJson: async () => ({ ok: false, status: 0, json: null }),
    startManagedRouter: async (options) => {
      spawns.push(options);
      return { ok: true, pid: 4321, port: options.port, host: options.host, baseUrl: 'http://127.0.0.1:8082' };
    },
  };
  const off = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLaunch: false }, services });
  const refused = await off.handlers.startRouter({});
  assert.equal(refused.code, 'launch_disabled');

  const on = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLaunch: true }, services });
  const remote = await on.handlers.startRouter({ host: '0.0.0.0' });
  assert.equal(remote.code, 'bad_request');

  const started = await on.handlers.startRouter({});
  assert.equal(started.ok, true);
  assert.equal(started.pid, 4321);
  assert.equal(spawns[0].launcherRoot, root);
  assert.equal(spawns[0].port, 8082);
  assert.equal(spawns[0].userDataDir, dataDir);

  const reuseCore = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLaunch: true },
    services: {
      ...services,
      httpGetJson: async () => ({ ok: true, status: 200, json: { status: 'ok' } }),
      startManagedRouter: async () => { throw new Error('must not spawn when the router is already healthy'); },
    },
  });
  const reused = await reuseCore.handlers.startRouter({});
  assert.equal(reused.ok, true);
  assert.equal(reused.reused, true);
  assert.equal(reused.alreadyRunning, true);

  const healthUrls = [];
  const v6Core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLaunch: true },
    services: {
      ...services,
      httpGetJson: async (url) => {
        healthUrls.push(url);
        return { ok: true, status: 200, json: { status: 'ok' } };
      },
    },
  });
  const v6 = await v6Core.handlers.startRouter({ host: '::1' });
  assert.equal(v6.ok, true);
  assert.equal(v6.baseUrl, 'http://[::1]:8082');
  assert.equal(healthUrls[0], 'http://[::1]:8082/health');
});

test('smoke needs allowLaunch, passes the API key through and records success', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const seen = [];
  const services = {
    runInferenceSmoke: async (options) => {
      seen.push(options);
      return { ok: true, model: 'Q1 Qwen2.5-5B-32K', reply: 'OK', usage: {}, timings: {}, elapsedMs: 12 };
    },
    detectEnvironment: async () => ({ gpu: null, cpu: { model: 'test-cpu' }, memoryGiB: 16 }),
    collectLiveMetrics: async () => ({
      ok: true, unavailable: false, at: 'T', sources: { props: false, models: false, metrics: false },
      props: null, model: null, params: null, prometheus: null, errors: {},
    }),
    probeSystemUsage: async () => ({ ok: true, vramMiB: null, commitGiB: null, errors: {} }),
    readOverridesTuning: () => ({ ok: true, found: false, measured: [], matchedTps: null }),
  };
  const off = createCore({ config: { launcherRoot: root, userDataDir: dataDir, allowLaunch: false }, services });
  const refused = await off.handlers.runSmokeTest({});
  assert.equal(refused.code, 'launch_disabled');
  assert.equal(seen.length, 0);

  const on = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLaunch: true, routerApiKey: 'fixture-key' },
    services,
  });
  const result = await on.handlers.runSmokeTest({ model: 'Q1 Qwen2.5-5B-32K' });
  assert.equal(result.ok, true);
  assert.equal(seen[0].apiKey, 'fixture-key');
  assert.equal(seen[0].model, 'Q1 Qwen2.5-5B-32K');
  const record = JSON.parse(fs.readFileSync(path.join(dataDir, 'smoke.json'), 'utf8'));
  assert.equal(record.ok, true);
  assert.equal(record.model, 'Q1 Qwen2.5-5B-32K');
  assert.equal(JSON.stringify(result).includes('fixture-key'), false);

  const remoteBase = await on.handlers.runSmokeTest({ routerBase: 'http://evil.example:8082' });
  assert.equal(remoteBase.ok, false);
  assert.equal(remoteBase.code, 'bad_request');
  assert.equal(seen.length, 1, 'a non-loopback routerBase never reaches runInferenceSmoke');
  const withUserinfo = await on.handlers.runSmokeTest({ routerBase: 'http://user:pass@127.0.0.1:8082' });
  assert.equal(withUserinfo.code, 'bad_request');
  const loopback = await on.handlers.runSmokeTest({ routerBase: 'http://127.0.0.1:18082/' });
  assert.equal(loopback.ok, true);
  assert.equal(seen[1].routerBase, 'http://127.0.0.1:18082');

  const failingDataDir = path.join(root, 'data-failing');
  const failing = createCore({
    config: { launcherRoot: root, userDataDir: failingDataDir, allowLaunch: true },
    services: { runInferenceSmoke: async () => ({ ok: false, code: 'router_unreachable', error: 'offline' }) },
  });
  const failed = await failing.handlers.runSmokeTest({});
  assert.equal(failed.ok, false);
  assert.equal(fs.existsSync(path.join(failingDataDir, 'smoke.json')), false, 'a failed smoke writes no record');
});

test('apply accepts the confirmation-gated --accept-new only when the caller asks for it', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const calls = [];
  const services = {
    runHubCommand: async (options) => {
      calls.push(options);
      return { ok: true, exitCode: 0, timedOut: false, elapsedMs: 3, truncated: false, charCount: 5, text: 'done\n' };
    },
  };
  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLauncherWrites: true, entryScript: 'launcher/llama_hub.py' },
    services,
  });
  const plain = await core.handlers.runAction({ action: 'apply' });
  assert.equal(plain.ok, true);
  assert.deepEqual(calls[0].args, ['--fix-moe', '--yes']);
  const accepted = await core.handlers.runAction({ action: 'apply', acceptNew: true });
  assert.equal(accepted.ok, true);
  assert.deepEqual(calls[1].args, ['--fix-moe', '--yes', '--accept-new']);
});
