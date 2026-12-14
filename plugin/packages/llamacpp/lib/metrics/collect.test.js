import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMetricsRecord,
  canonicalize,
  collectLiveMetrics,
  hashParams,
  normalizeHw,
  parseArgsParams,
  pickEffectiveParams,
  probeSystemUsage,
} from './collect.js';

function fakeResponse(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text) };
}

function liveFetch() {
  return async (url) => {
    if (url.endsWith('/props')) {
      return fakeResponse(200, {
        model_alias: 'Qwen3.6-35B-A3B-UD-Q4_K_XL',
        model_path: 'D:/models/qwen.gguf',
        build_info: 'b13265 (d6d4bb970)',
        total_slots: 2,
        default_generation_settings: { n_ctx: 262144 },
      });
    }
    if (url.endsWith('/v1/models')) {
      return fakeResponse(200, {
        data: [
          {
            id: 'Q1 Qwen2.5-5B-64K',
            aliases: ['qwen'],
            status: {
              value: 'loaded',
              args: ['-m', 'D:/models/qwen.gguf', '--host', '127.0.0.1', '--port', '8082', '--ctx-size', '262144',
                '--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0', '--n-cpu-moe', '34', '--draft-max', '2',
                '--draft-mtp', '--api-key', 'secret-key', '--metrics'],
            },
          },
          { id: 'other', status: { value: 'unloaded' } },
        ],
      });
    }
    if (url.endsWith('/metrics')) {
      return fakeResponse(200, [
        '# TYPE llamacpp:prompt_tokens_total counter',
        'llamacpp:prompt_tokens_total 36',
        'llamacpp:tokens_predicted_total 2',
        'llamacpp:predicted_tokens_seconds 73.556',
        'llamacpp:prompt_tokens_seconds 967',
        'llamacpp:spec_decode_num_draft_tokens_total 10',
        'llamacpp:spec_decode_num_accepted_tokens_total 5',
      ].join('\n'));
    }
    return fakeResponse(404, { error: 'not found' });
  };
}

test('params hashing is canonical and prefixed', () => {
  assert.deepEqual(canonicalize({ b: 1, a: { d: 2, c: 3 } }), { a: { c: 3, d: 2 }, b: 1 });
  const one = hashParams({ 'ctx-size': 262144, 'cache-type-k': 'q8_0' });
  const two = hashParams({ 'cache-type-k': 'q8_0', 'ctx-size': 262144 });
  assert.equal(one, two);
  assert.match(one, /^sha256:[0-9a-f]{64}$/);
  assert.notEqual(one, hashParams({ 'ctx-size': 131072, 'cache-type-k': 'q8_0' }));
  assert.equal(hashParams(null), hashParams({}));
});

test('server args are parsed and transport flags are excluded from the hash input', () => {
  const params = parseArgsParams([
    '-m', 'D:/models/qwen.gguf', '--host', '127.0.0.1', '--port', '8082', '--ctx-size', '262144',
    '--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0', '--n-cpu-moe', '34', '--sleep-idle-seconds', '-1',
    '--draft-mtp', '--models-preset', 'x.ini', '--api-key', 'secret', '--metrics',
  ]);
  assert.equal(params['ctx-size'], 262144);
  assert.equal(params['cache-type-k'], 'q8_0');
  assert.equal(params['n-cpu-moe'], 34);
  assert.equal(params['sleep-idle-seconds'], -1);
  assert.equal(params['draft-mtp'], true);
  for (const dropped of ['model', 'host', 'port', 'models-preset', 'api-key', 'metrics']) {
    assert.equal(dropped in params, false, `${dropped} must not be part of effective params`);
  }
  assert.deepEqual(pickEffectiveParams({ 'ctx-size': 1, port: 1, host: 'x' }), { 'ctx-size': 1 });
});

test('collectLiveMetrics gathers props, models, params and prometheus without leaking the key', async () => {
  const live = await collectLiveMetrics({ routerBase: 'http://127.0.0.1:8082/', apiKey: 'secret-key', fetchImpl: liveFetch() });
  assert.equal(live.ok, true);
  assert.equal(live.unavailable, false);
  assert.deepEqual(live.sources, { props: true, models: true, metrics: true });
  assert.equal(live.props.model_alias, 'Qwen3.6-35B-A3B-UD-Q4_K_XL');
  assert.equal(live.props.build_info, 'b13265 (d6d4bb970)');
  assert.equal(live.props.n_ctx, 262144);
  assert.equal(live.model.activeId, 'Q1 Qwen2.5-5B-64K');
  assert.equal(live.model.activeState, 'loaded');
  assert.equal(live.params['ctx-size'], 262144);
  assert.equal(live.params['n-cpu-moe'], 34);
  assert.equal(live.params['api-key'], undefined);
  assert.equal(live.prometheus.predictedTokensPerSecond, 73.556);
  assert.equal(live.prometheus.draftAcceptance, 0.5);
  assert.equal(JSON.stringify(live).includes('secret-key'), false);
});

test('unreachable upstream degrades to unavailable instead of throwing', async () => {
  const offline = await collectLiveMetrics({
    routerBase: 'http://127.0.0.1:9',
    fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); },
  });
  assert.equal(offline.ok, true);
  assert.equal(offline.unavailable, true);
  assert.equal(offline.props, null);
  assert.equal(offline.model, null);
  assert.equal(offline.prometheus, null);
  assert.match(offline.errors.props, /ECONNREFUSED/);

  const unauthorized = await collectLiveMetrics({
    routerBase: 'http://127.0.0.1:8082',
    fetchImpl: async () => fakeResponse(401, { error: 'unauthorized' }),
  });
  assert.equal(unauthorized.ok, true);
  assert.equal(unauthorized.unavailable, true);
  assert.equal(unauthorized.errors.models, 'HTTP 401');

  const noFetch = await collectLiveMetrics({ routerBase: 'http://127.0.0.1:8082', fetchImpl: null });
  assert.equal(noFetch.unavailable, true);
});

test('buildMetricsRecord produces the spec shape from live data and timings', async () => {
  const live = await collectLiveMetrics({ routerBase: 'http://127.0.0.1:8082', fetchImpl: liveFetch() });
  live.system = { vramMiB: 14974, commitGiB: 33.2 };
  const hw = { gpu: { name: 'RTX 5060 Ti 16GB', driver: '610.62' }, cpu: { model: 'U7 270K' }, memoryGiB: 47.4 };
  const record = buildMetricsRecord({
    now: new Date('2026-12-12T14:00:00Z'),
    live,
    timings: { prompt_per_second: 967, predicted_per_second: 57.4, draft_n: 100, draft_n_accepted: 49 },
    hw,
    source: 'panel',
    note: 'baseline',
    overrides: { ok: true, found: true, measured: [{ 'n-cpu-moe': 34, tps: 58.1 }], matchedTps: 58.1 },
  });
  assert.equal(record.ts, '2026-12-12T14:00:00.000Z');
  assert.equal(record.model, 'Qwen3.6-35B-A3B-UD-Q4_K_XL');
  assert.match(record.paramsHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(record.build, 'b13265 (d6d4bb970)');
  assert.deepEqual(record.hw, { gpu: 'RTX 5060 Ti 16GB', driver: '610.62', cpu: 'U7 270K', ramGiB: 47.4 });
  assert.equal(record.ctx, 262144);
  assert.equal(record.kv, 'q8_0/q8_0');
  assert.equal(record.nCpuMoe, 34);
  assert.deepEqual(record.mtp, { type: 'draft-mtp', nMax: 2 });
  assert.deepEqual(record.metrics, {
    decodeTps: 57.4,
    prefillTps: 967,
    vramMiB: 14974,
    commitGiB: 33.2,
    draftAcceptance: 0.49,
  });
  assert.equal(record.source, 'panel');
  assert.equal(record.negative, false);
  assert.deepEqual(record.measured, { source: 'preset-overrides.json', nCpuMoe: 34, tps: 58.1, points: 1 });
});

test('missing timings or unavailable upstream leaves metric fields null, never invented', () => {
  const record = buildMetricsRecord({
    now: new Date('2026-12-12T14:05:00Z'),
    live: { ok: true, unavailable: true, props: null, model: null, params: null, prometheus: null, errors: {} },
    timings: null,
    model: 'Qwen3',
    params: { 'ctx-size': 4096, 'cache-type-k': 'q8_0', 'cache-type-v': 'q8_0' },
    source: 'not-a-source',
  });
  assert.equal(record.model, 'Qwen3');
  assert.equal(record.build, null);
  assert.equal(record.ctx, 4096);
  assert.equal(record.kv, 'q8_0/q8_0');
  assert.equal(record.nCpuMoe, null);
  assert.deepEqual(record.mtp, { type: null, nMax: null });
  assert.deepEqual(record.metrics, { decodeTps: null, prefillTps: null, vramMiB: null, commitGiB: null, draftAcceptance: null });
  assert.equal(record.source, 'probe');
  assert.equal(record.negative, false);
  assert.deepEqual(record.hw, { gpu: null, driver: null, cpu: null, ramGiB: null });
  assert.equal(normalizeHw(null).gpu, null);
});

test('probeSystemUsage sums llama-server GPU memory and reads Windows commit size', async () => {
  const calls = [];
  const run = async (command, args) => {
    calls.push(command);
    if (command === 'nvidia-smi') {
      return {
        status: 0,
        stdout: '1234, llama-server.exe, 14974\n4321, python.exe, 300\n9999, llama-server.exe, 2\n',
        stderr: '',
      };
    }
    if (command === 'powershell.exe') {
      return { status: 0, stdout: '35651584000\r\n', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'missing' };
  };
  const usage = await probeSystemUsage({ run, platform: 'win32' });
  assert.equal(usage.ok, true);
  assert.equal(usage.vramMiB, 14976);
  assert.equal(usage.commitGiB, 33.2);
  assert.deepEqual(calls, ['nvidia-smi', 'powershell.exe']);
  assert.match(calls[1], /powershell\.exe/);
});

test('probeSystemUsage degrades to nulls when the tools are missing', async () => {
  const usage = await probeSystemUsage({
    platform: 'win32',
    run: async () => ({ status: 1, stdout: '', stderr: 'not found' }),
  });
  assert.equal(usage.ok, true);
  assert.equal(usage.vramMiB, null);
  assert.equal(usage.commitGiB, null);
  assert.ok(usage.errors.vram);
});
