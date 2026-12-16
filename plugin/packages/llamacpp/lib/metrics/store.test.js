import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMetricsStore, DEFAULT_MAX_BYTES, DEFAULT_MAX_PER_MODEL } from './store.js';

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-metrics-store-'));
  return path.join(dir, 'metrics.jsonl');
}

function record(index, model = 'Qwen3', extra = {}) {
  return {
    ts: new Date(Date.UTC(2026, 11, 12, 14, 0, index)).toISOString(),
    model,
    paramsHash: `sha256:${String(index).padStart(64, '0')}`,
    build: 'b13265',
    hw: { gpu: null, driver: null, cpu: null, ramGiB: null },
    ctx: 4096,
    kv: 'q8_0/q8_0',
    nCpuMoe: 24,
    mtp: { type: null, nMax: null },
    metrics: { decodeTps: 50 + (index % 10), prefillTps: 900, vramMiB: 12000, commitGiB: 20, draftAcceptance: null },
    source: 'probe',
    note: '',
    negative: false,
    ...extra,
  };
}

test('appends newest last and lists newest first, filtering by model', () => {
  const file = tempFile();
  const store = createMetricsStore({ file });
  store.append(record(1, 'A'));
  store.append(record(2, 'B'));
  store.append(record(3, 'A'));
  const all = store.list();
  assert.deepEqual(all.map((item) => item.ts), [record(3, 'A').ts, record(2, 'B').ts, record(1, 'A').ts]);
  assert.deepEqual(store.list({ model: 'B' }).map((item) => item.model), ['B']);
  assert.equal(store.list({ limit: 2 }).length, 2);
  const summary = store.summary();
  assert.equal(summary.total, 3);
  assert.deepEqual(summary.models, { A: 2, B: 1 });
  assert.equal(summary.rollup, null);
  assert.deepEqual(summary.limits, { maxPerModel: DEFAULT_MAX_PER_MODEL, maxBytes: DEFAULT_MAX_BYTES });
  assert.ok(fs.existsSync(file));
});

test('500 injected records keep the newest 200 for the model and leave one rollup line', () => {
  const file = tempFile();
  const store = createMetricsStore({ file });
  for (let i = 1; i <= 500; i += 1) store.append(record(i));
  const kept = store.list();
  assert.equal(kept.length, 200);
  assert.equal(kept[0].ts, record(500).ts, 'newest record first');
  assert.equal(kept[199].ts, record(301).ts, 'oldest kept record is 301');
  assert.equal(kept.some((item) => item.ts === record(300).ts), false);
  const summary = store.summary();
  assert.equal(summary.total, 200);
  assert.equal(summary.models.Qwen3, 200);
  assert.equal(summary.rollup.type, 'rollup');
  assert.equal(summary.rollup.trimmed, 300);
  assert.deepEqual(summary.rollup.byModel, { Qwen3: 300 });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 201, '200 records + 1 rollup line');
  assert.equal(JSON.parse(lines[0]).type, 'rollup');
});

test('the total byte cap trims the oldest records globally and keeps the rollup', () => {
  const file = tempFile();
  const big = 'x'.repeat(600);
  // Each record is ~800 bytes; cap at ~2.5KB so only a couple survive.
  const store = createMetricsStore({ file, maxPerModel: 200, maxBytes: 2500 });
  for (let i = 1; i <= 10; i += 1) store.append(record(i, i % 2 ? 'A' : 'B', { note: big }));
  const kept = store.list();
  assert.ok(kept.length >= 1 && kept.length < 10, `expected trimming, kept ${kept.length}`);
  const size = fs.statSync(file).size;
  assert.ok(size <= 2500, `file is ${size} bytes, cap is 2500`);
  assert.equal(kept[0].ts, record(10, 'B').ts, 'newest survives');
  const summary = store.summary();
  assert.equal(summary.bytes, size);
  assert.equal(summary.rollup.trimmed, 10 - kept.length);
  // cumulative rollup across appends still adds up
  store.append(record(11, 'A', { note: big }));
  const after = store.summary();
  assert.equal(after.total + after.rollup.trimmed, 11);
});

test('per-model caps apply independently and corrupt lines are skipped', () => {
  const file = tempFile();
  const store = createMetricsStore({ file, maxPerModel: 2 });
  for (let i = 1; i <= 4; i += 1) store.append(record(i, 'A'));
  store.append(record(5, 'B'));
  fs.appendFileSync(file, '\n{not json}\n', 'utf8');
  const kept = store.list();
  assert.deepEqual(kept.map((item) => item.model), ['B', 'A', 'A']);
  assert.deepEqual(kept.filter((item) => item.model === 'A').map((item) => item.ts), [record(4, 'A').ts, record(3, 'A').ts]);
  assert.deepEqual(store.summary().models, { B: 1, A: 2 });
  assert.equal(store.summary().rollup.trimmed, 2);
  assert.throws(() => store.append(null), /object/);
});

test('a record without ts or model gets safe defaults', () => {
  const file = tempFile();
  const store = createMetricsStore({ file, now: () => new Date('2026-12-12T15:00:00Z') });
  const result = store.append({ metrics: { decodeTps: 1 } });
  assert.equal(result.record.ts, '2026-12-12T15:00:00.000Z');
  assert.equal(result.record.model, 'unknown');
  assert.equal(store.list()[0].model, 'unknown');
});
