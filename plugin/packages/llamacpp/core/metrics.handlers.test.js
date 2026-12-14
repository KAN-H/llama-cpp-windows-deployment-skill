import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCore } from './core.js';
import { statusFor } from './routes/dispatch.js';
import { ROUTE_SPECS } from './routes/registry.js';

function tempWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-metrics-core-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(path.join(root, 'launcher'), { recursive: true });
  return { root, dataDir };
}

function liveStub() {
  return {
    ok: true,
    unavailable: false,
    at: '2026-12-12T14:00:00.000Z',
    base: 'http://127.0.0.1:8082',
    sources: { props: true, models: true, metrics: true },
    props: { model_alias: 'Q1 Qwen2.5-5B-32K', build_info: 'b13265 (d6d4bb970)', n_ctx: 32768 },
    model: { activeId: 'Q1 Qwen2.5-5B-32K', activeState: 'loaded', models: [] },
    params: { 'ctx-size': 32768, 'cache-type-k': 'q8_0', 'cache-type-v': 'q8_0', 'n-cpu-moe': 24, 'draft-max': 2, 'draft-mtp': true },
    prometheus: null,
    errors: {},
  };
}

test('a successful real smoke request writes a complete metrics record (decode/prefill/VRAM)', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  const overridesFile = path.join(root, 'launcher', 'preset-overrides.json');
  fs.writeFileSync(overridesFile, JSON.stringify({
    models: {
      'Q1 Qwen2.5-5B-32K': {
        params: { 'n-cpu-moe': 24 },
        tuning: { measured: [{ 'n-cpu-moe': 24, tps: 73.5 }, { 'n-cpu-moe': 30, tps: 60 }] },
      },
    },
  }), 'utf8');
  const overridesBefore = fs.readFileSync(overridesFile);

  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir, allowLaunch: true, routerApiKey: 'fixture-key' },
    services: {
      runInferenceSmoke: async () => ({
        ok: true,
        model: 'Q1 Qwen2.5-5B-32K',
        reply: 'OK',
        usage: { prompt_tokens: 36, completion_tokens: 2 },
        timings: { prompt_per_second: 967, predicted_per_second: 73.556, draft_n: 10, draft_n_accepted: 5 },
        elapsedMs: 1928,
      }),
      collectLiveMetrics: async () => liveStub(),
      probeSystemUsage: async () => ({ ok: true, vramMiB: 14974, commitGiB: 33.2, errors: {} }),
      detectEnvironment: async () => ({
        gpu: { name: 'RTX 5060 Ti 16GB', driver: '610.62' },
        cpu: { model: 'U7 270K' },
        memoryGiB: 47.4,
      }),
      readOverridesTuning: (await import('../lib/metrics/overrides.js')).readOverridesTuning,
    },
  });

  const smoke = await core.handlers.runSmokeTest({ note: 'baseline', negative: false });
  assert.equal(smoke.ok, true);
  assert.equal(smoke.metrics.recorded, true);
  assert.equal(smoke.metrics.ts, new Date(smoke.metrics.ts).toISOString());

  const metrics = await core.handlers.getMetrics({ query: new URLSearchParams() });
  assert.equal(metrics.ok, true);
  assert.equal(metrics.records.length, 1);
  const record = metrics.records[0];
  assert.equal(record.model, 'Q1 Qwen2.5-5B-32K');
  assert.match(record.paramsHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(record.build, 'b13265 (d6d4bb970)');
  assert.deepEqual(record.hw, { gpu: 'RTX 5060 Ti 16GB', driver: '610.62', cpu: 'U7 270K', ramGiB: 47.4 });
  assert.equal(record.ctx, 32768);
  assert.equal(record.kv, 'q8_0/q8_0');
  assert.equal(record.nCpuMoe, 24);
  assert.deepEqual(record.mtp, { type: 'draft-mtp', nMax: 2 });
  assert.deepEqual(record.metrics, {
    decodeTps: 73.556,
    prefillTps: 967,
    vramMiB: 14974,
    commitGiB: 33.2,
    draftAcceptance: 0.5,
  });
  assert.equal(record.source, 'probe');
  assert.equal(record.note, 'baseline');
  assert.deepEqual(record.measured, { source: 'preset-overrides.json', nCpuMoe: 24, tps: 73.5, points: 2 });
  assert.equal(metrics.summary.total, 1);
  assert.equal(metrics.live.overrides.matchedTps, 73.5);
  assert.deepEqual(fs.readFileSync(overridesFile), overridesBefore, 'preset-overrides.json must stay byte-identical');
  assert.ok(fs.existsSync(path.join(dataDir, 'metrics.jsonl')));
});

test('GET /metrics degrades to live.unavailable when the router is unreachable and still lists stored records', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'metrics.jsonl'), `${JSON.stringify({
    ts: '2026-12-12T10:00:00.000Z', model: 'M', paramsHash: 'sha256:aa', build: 'b1',
    metrics: { decodeTps: 50, prefillTps: 900, vramMiB: 1, commitGiB: 1, draftAcceptance: null },
  })}\n`, 'utf8');
  const core = createCore({
    config: { launcherRoot: root, userDataDir: dataDir },
    services: {
      collectLiveMetrics: async () => ({
        ok: true, unavailable: true, at: 'T', sources: { props: false, models: false, metrics: false },
        props: null, model: null, params: null, prometheus: null, errors: { props: 'ECONNREFUSED' },
      }),
      readOverridesTuning: () => ({ ok: true, found: false, measured: [], matchedTps: null }),
    },
  });
  const result = await core.handlers.getMetrics({ query: { model: 'M', limit: '10' } });
  assert.equal(result.ok, true);
  assert.equal(result.live.unavailable, true);
  assert.equal(result.live.overrides, null);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].metrics.decodeTps, 50);
  assert.equal(statusFor(ROUTE_SPECS.find((spec) => spec.id === 'metrics'), result), 200);
});

test('metrics/compare answers the default params view and rejects bad views with 400', async (t) => {
  const { root, dataDir } = tempWorkspace(t);
  fs.mkdirSync(dataDir, { recursive: true });
  const lines = [
    { ts: '2026-12-12T13:00:00.000Z', model: 'Qwen3', paramsHash: 'pB', build: 'b1', metrics: { decodeTps: 57.4, prefillTps: 967, vramMiB: 14974 } },
    { ts: '2026-12-12T14:00:00.000Z', model: 'Qwen3', paramsHash: 'pA', build: 'b1', metrics: { decodeTps: 60, prefillTps: 1000, vramMiB: 14000 } },
  ];
  fs.writeFileSync(path.join(dataDir, 'metrics.jsonl'), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');
  const core = createCore({ config: { launcherRoot: root, userDataDir: dataDir }, services: {} });
  const compare = await core.handlers.compareMetricsAction({});
  assert.equal(compare.ok, true);
  assert.equal(compare.view, 'params');
  assert.equal(compare.pair.a.key, 'pA');
  assert.equal(compare.pair.b.key, 'pB');
  assert.equal(compare.pair.diffs.decodeTps.delta, 2.6);
  assert.equal(compare.pair.diffs.decodeTps.direction, 'up');
  assert.equal(compare.negative, false);

  const badView = await core.handlers.compareMetricsAction({ view: 'nonsense' });
  assert.equal(badView.ok, false);
  assert.equal(badView.code, 'bad_request');
  const spec = ROUTE_SPECS.find((route) => route.id === 'metrics-compare');
  assert.equal(spec.guard, 'action');
  assert.equal(statusFor(spec, badView), 400);

  const missing = await core.handlers.compareMetricsAction({ view: 'params', aKey: 'nope' });
  assert.equal(missing.ok, false);
  assert.equal(statusFor(spec, missing), 400);
});

test('the metrics routes are declared with the expected guards', () => {
  const get = ROUTE_SPECS.find((route) => route.id === 'metrics');
  assert.equal(get.method, 'GET');
  assert.equal(get.path, '/api/dsh-llamacpp/metrics');
  assert.equal(get.guard, 'read');
  const compare = ROUTE_SPECS.find((route) => route.id === 'metrics-compare');
  assert.equal(compare.method, 'POST');
  assert.equal(compare.path, '/api/dsh-llamacpp/metrics/compare');
});
