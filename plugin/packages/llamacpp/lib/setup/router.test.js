import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveManagedIniPath, runInferenceSmoke, startManagedRouter, waitForHealth } from './router.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-router-'));
}

function fixture() {
  const root = tempDir();
  const launcherRoot = path.join(root, 'deploy');
  fs.mkdirSync(path.join(launcherRoot, 'launcher'), { recursive: true });
  fs.writeFileSync(path.join(launcherRoot, 'llama-server.exe'), 'MZ');
  const ini = path.join(launcherRoot, 'models', 'models-config.ini');
  fs.mkdirSync(path.dirname(ini), { recursive: true });
  fs.writeFileSync(ini, '[*]\nctx-size = 2048\n');
  fs.writeFileSync(path.join(launcherRoot, 'launcher', 'preset-overrides.json'), JSON.stringify({ ini_path: ini }));
  return { root, launcherRoot, ini, userDataDir: path.join(root, 'userdata') };
}

test('resolveManagedIniPath follows preset-overrides.json ini_path and falls back to models/', () => {
  const f = fixture();
  try {
    assert.equal(resolveManagedIniPath(f.launcherRoot), f.ini);
    fs.rmSync(path.join(f.launcherRoot, 'launcher', 'preset-overrides.json'));
    assert.equal(resolveManagedIniPath(f.launcherRoot), path.join(f.launcherRoot, 'models', 'models-config.ini'));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('startManagedRouter spawns llama-server with the generated ini and records the pid', async () => {
  const f = fixture();
  try {
    let spawned;
    const result = await startManagedRouter({
      launcherRoot: f.launcherRoot, port: 8082, userDataDir: f.userDataDir,
    }, {
      spawnImpl: (exe, args, opts) => {
        spawned = { exe, args, opts };
        return { pid: 4242, unref() {} };
      },
      probePort: async () => ({ listening: false }),
      waitHealth: async () => ({ ok: true, status: 200 }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.pid, 4242);
    assert.equal(result.port, 8082);
    assert.equal(spawned.exe, path.join(f.launcherRoot, 'llama-server.exe'));
    assert.deepEqual(spawned.args, ['--models-preset', f.ini, '--host', '127.0.0.1', '--port', '8082']);
    const record = JSON.parse(fs.readFileSync(path.join(f.userDataDir, 'router.json'), 'utf8'));
    assert.equal(record.pid, 4242);
    assert.equal(record.port, 8082);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('startManagedRouter brackets an IPv6 host in the health URL', async () => {
  const f = fixture();
  try {
    let health;
    const result = await startManagedRouter({ launcherRoot: f.launcherRoot, port: 8082, host: '::1' }, {
      spawnImpl: () => ({ pid: 4243, unref() {} }),
      probePort: async () => ({ listening: false }),
      waitHealth: async (options) => {
        health = options;
        return { ok: true, status: 200 };
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.baseUrl, 'http://[::1]:8082');
    assert.equal(health.baseUrl, 'http://[::1]:8082');
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('a missing binary, missing ini or busy port each fail with a specific hint', async () => {
  const f = fixture();
  try {
    const noBinary = await startManagedRouter({ launcherRoot: path.join(f.root, 'empty'), port: 8082 }, {});
    assert.equal(noBinary.ok, false);
    assert.equal(noBinary.code, 'binary_missing');

    fs.rmSync(f.ini);
    const noIni = await startManagedRouter({ launcherRoot: f.launcherRoot, port: 8082 }, { probePort: async () => ({ listening: false }) });
    assert.equal(noIni.ok, false);
    assert.equal(noIni.code, 'ini_missing');
    assert.match(noIni.hint, /models-config\.ini/);

    fs.mkdirSync(path.dirname(f.ini), { recursive: true });
    fs.writeFileSync(f.ini, '[*]\n');
    const busy = await startManagedRouter({ launcherRoot: f.launcherRoot, port: 8082 }, { probePort: async () => ({ listening: true }) });
    assert.equal(busy.ok, false);
    assert.equal(busy.code, 'port_busy');
    assert.equal(busy.port, 8082);
    assert.match(busy.hint, /占用/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('an unhealthy router is killed and reported as router_unhealthy', async () => {
  const f = fixture();
  try {
    const killed = [];
    const result = await startManagedRouter({ launcherRoot: f.launcherRoot, port: 8082 }, {
      spawnImpl: () => ({ pid: 777, unref() {} }),
      probePort: async () => ({ listening: false }),
      waitHealth: async () => ({ ok: false, error: 'timeout' }),
      killTree: (pid) => killed.push(pid),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'router_unhealthy');
    assert.equal(result.pid, 777);
    assert.deepEqual(killed, [777]);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('waitForHealth polls until ok, and returns false on timeout/abort', async () => {
  let calls = 0;
  const ok = await waitForHealth({
    baseUrl: 'http://127.0.0.1:8082', timeoutMs: 2000, intervalMs: 5,
    getJson: async () => {
      calls += 1;
      return calls < 3 ? { ok: false, status: 503, json: null } : { ok: true, status: 200, json: { status: 'ok' } };
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(calls, 3);

  const timedOut = await waitForHealth({
    baseUrl: 'http://x', timeoutMs: 1000, intervalMs: 5,
    getJson: async () => ({ ok: false, status: 503, json: null }),
  });
  assert.equal(timedOut.ok, false);

  const controller = new AbortController();
  controller.abort();
  const aborted = await waitForHealth({ baseUrl: 'http://x', signal: controller.signal, getJson: async () => ({ ok: true, json: {} }) });
  assert.equal(aborted.aborted, true);
});

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const pathname = new URL(url).pathname;
    calls.push({ pathname, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    const handler = routes[pathname];
    if (!handler) throw new Error(`unexpected ${pathname}`);
    const result = handler(init);
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => result.body,
    };
  };
  return { impl, calls };
}

test('runInferenceSmoke loads the model and returns the reply with usage and timings', async () => {
  const { impl, calls } = fakeFetch({
    '/models/load': () => ({ status: 200, body: { success: true } }),
    '/v1/chat/completions': () => ({
      status: 200,
      body: {
        choices: [{ message: { content: 'OK' } }],
        usage: { completion_tokens: 1, prompt_tokens: 10 },
        timings: { predicted_per_second: 42 },
      },
    }),
  });
  const result = await runInferenceSmoke({ routerBase: 'http://127.0.0.1:8082', model: 'Q1 Qwen2.5-5B-32K', fetchImpl: impl });
  assert.equal(result.ok, true);
  assert.equal(result.reply, 'OK');
  assert.equal(result.model, 'Q1 Qwen2.5-5B-32K');
  assert.equal(result.usage.completion_tokens, 1);
  assert.equal(result.timings.predicted_per_second, 42);
  assert.deepEqual(calls.map((call) => call.pathname), ['/models/load', '/v1/chat/completions']);
  assert.deepEqual(calls[0].body, { model: 'Q1 Qwen2.5-5B-32K' });
});

test('runInferenceSmoke discovers the model from /v1/models when none is named', async () => {
  const { impl, calls } = fakeFetch({
    '/v1/models': () => ({ status: 200, body: { data: [{ id: 'Q1 Qwen2.5-5B-32K' }] } }),
    '/v1/chat/completions': () => ({ status: 200, body: { choices: [{ message: { content: 'OK' } }] } }),
  });
  const result = await runInferenceSmoke({ routerBase: 'http://127.0.0.1:8082', fetchImpl: impl });
  assert.equal(result.ok, true);
  assert.equal(result.model, 'Q1 Qwen2.5-5B-32K');
  assert.deepEqual(calls.map((call) => call.pathname), ['/v1/models', '/v1/chat/completions']);
});

test('runInferenceSmoke distinguishes no model, failed load, failed inference and unreachable router', async () => {
  const noModel = await runInferenceSmoke({
    routerBase: 'http://x', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }),
  });
  assert.equal(noModel.ok, false);
  assert.equal(noModel.code, 'no_model');

  const findLoadFail = await runInferenceSmoke({
    routerBase: 'http://x', model: 'm',
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ error: { message: 'oom' } }) }),
  });
  assert.equal(findLoadFail.code, 'model_load_failed');
  assert.match(findLoadFail.error, /oom/);

  const { impl } = fakeFetch({
    '/models/load': () => ({ status: 200, body: { success: true } }),
    '/v1/chat/completions': () => ({ status: 500, body: { error: { message: 'decode failed' } } }),
  });
  const inference = await runInferenceSmoke({ routerBase: 'http://x', model: 'm', fetchImpl: impl });
  assert.equal(inference.code, 'inference_failed');
  assert.match(inference.error, /decode failed/);

  const unreachable = await runInferenceSmoke({
    routerBase: 'http://x', model: 'm',
    fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); },
  });
  assert.equal(unreachable.ok, false);
  assert.equal(unreachable.code, 'router_unreachable');
  assert.match(unreachable.hint, /Router 已启动/);
});

test('runInferenceSmoke sends an API key as a bearer token when one is configured', async () => {
  const headers = [];
  const fetchImpl = async (url, init) => {
    headers.push(init.headers);
    return {
      ok: true, status: 200,
      json: async () => (new URL(url).pathname === '/v1/chat/completions'
        ? { choices: [{ message: { content: 'OK' } }] }
        : { success: true }),
    };
  };
  const result = await runInferenceSmoke({ routerBase: 'http://x', model: 'm', apiKey: 'secret', fetchImpl });
  assert.equal(result.ok, true);
  assert.ok(headers.every((item) => item.authorization === 'Bearer secret'));
});
