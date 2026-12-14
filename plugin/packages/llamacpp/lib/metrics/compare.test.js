import test from 'node:test';
import assert from 'node:assert/strict';
import { compareMetrics } from './compare.js';

function rec(ts, model, paramsHash, build, metrics, extra = {}) {
  return {
    ts,
    model,
    paramsHash,
    build,
    ctx: 65536,
    kv: 'q8_0/q8_0',
    nCpuMoe: 24,
    mtp: { type: null, nMax: null },
    metrics: {
      decodeTps: null, prefillTps: null, vramMiB: null, commitGiB: null, draftAcceptance: null,
      ...metrics,
    },
    source: 'probe',
    note: '',
    negative: false,
    ...extra,
  };
}

test('default view compares the same model across parameter sets (newest vs previous)', () => {
  const records = [
    rec('2026-12-12T14:00:00Z', 'Qwen3', 'pA', 'b1', { decodeTps: 60, prefillTps: 1000, vramMiB: 14000, commitGiB: 20, draftAcceptance: 0.5 }),
    rec('2026-12-12T13:00:00Z', 'Qwen3', 'pB', 'b1', { decodeTps: 57.4, prefillTps: 967, vramMiB: 14974, commitGiB: 22, draftAcceptance: 0.45 }),
    rec('2026-12-12T12:00:00Z', 'Other', 'pC', 'b1', { decodeTps: 10 }),
  ];
  const result = compareMetrics(records, {});
  assert.equal(result.ok, true);
  assert.equal(result.view, 'params');
  assert.equal(result.dimension, 'paramsHash');
  assert.equal(result.model, 'Qwen3');
  assert.equal(result.groups.length, 2);
  assert.equal(result.pair.a.key, 'pA');
  assert.equal(result.pair.b.key, 'pB');
  const decode = result.pair.diffs.decodeTps;
  assert.equal(decode.a, 60);
  assert.equal(decode.b, 57.4);
  assert.equal(decode.delta, 2.6);
  assert.equal(decode.pct, 4.53);
  assert.equal(decode.direction, 'up');
  assert.equal(decode.better, true);
  assert.equal(decode.regressed, false);
  const vram = result.pair.diffs.vramMiB;
  assert.equal(vram.delta, -974);
  assert.equal(vram.direction, 'down');
  assert.equal(vram.better, true, 'lower VRAM is better');
  assert.equal(vram.regressed, false);
  assert.equal(result.pair.diffs.prefillTps.direction, 'up');
  assert.equal(result.negative, false);
});

test('regressions and negative records are flagged', () => {
  const records = [
    rec('2026-12-12T15:00:00Z', 'Qwen3', 'new', 'b1', { decodeTps: 40, prefillTps: 967, vramMiB: 16000 }),
    rec('2026-12-12T14:00:00Z', 'Qwen3', 'old', 'b1', { decodeTps: 57.4, prefillTps: 967, vramMiB: 14974 }),
  ];
  const result = compareMetrics(records, { view: 'params' });
  assert.equal(result.pair.diffs.decodeTps.direction, 'down');
  assert.equal(result.pair.diffs.decodeTps.better, false);
  assert.equal(result.pair.diffs.decodeTps.regressed, true);
  assert.equal(result.pair.diffs.vramMiB.direction, 'up');
  assert.equal(result.pair.diffs.vramMiB.better, false);
  assert.equal(result.pair.diffs.vramMiB.regressed, true);
  assert.equal(result.pair.diffs.prefillTps.direction, 'flat');
  assert.equal(result.pair.diffs.prefillTps.better, null);
  assert.equal(result.negative, true);
  assert.deepEqual(result.pair.flags.map((flag) => flag.metric).sort(), ['decodeTps', 'vramMiB']);

  const marked = compareMetrics([
    rec('2026-12-12T15:00:00Z', 'Qwen3', 'new', 'b1', { decodeTps: 60 }, { negative: true }),
    rec('2026-12-12T14:00:00Z', 'Qwen3', 'old', 'b1', { decodeTps: 57 }),
  ], { view: 'params' });
  assert.equal(marked.negative, true);
  assert.ok(marked.pair.flags.some((flag) => flag.metric === 'record' && flag.side === 'a'));
});

test('missing dimensions name the side instead of inventing numbers', () => {
  const records = [
    rec('2026-12-12T15:00:00Z', 'Qwen3', 'new', 'b1', { decodeTps: 60, prefillTps: 1000, vramMiB: null, commitGiB: null }),
    rec('2026-12-12T14:00:00Z', 'Qwen3', 'old', 'b1', { decodeTps: 57.4, prefillTps: 967, vramMiB: 14974, commitGiB: 22 }),
  ];
  const result = compareMetrics(records, { view: 'params' });
  assert.equal(result.pair.diffs.vramMiB.delta, null);
  assert.equal(result.pair.diffs.vramMiB.direction, 'unknown');
  assert.equal(result.pair.diffs.vramMiB.better, null);
  assert.deepEqual(result.pair.diffs.vramMiB.missing, ['a']);
  assert.deepEqual(result.pair.missing, [
    { metric: 'vramMiB', sides: ['a'] },
    { metric: 'commitGiB', sides: ['a'] },
    { metric: 'draftAcceptance', sides: ['a', 'b'] },
  ]);
  assert.equal(result.pair.diffs.vramMiB.a, null);
  assert.equal(result.pair.diffs.vramMiB.b, 14974);
  assert.equal(result.negative, false, 'missing data is not a regression');
});

test('cross-model and cross-build views group by their own dimension', () => {
  const records = [
    rec('2026-12-12T16:00:00Z', 'ModelB', 'p1', 'b2', { decodeTps: 70 }),
    rec('2026-12-12T15:00:00Z', 'ModelA', 'p1', 'b1', { decodeTps: 60 }),
    rec('2026-12-12T14:00:00Z', 'ModelA', 'p2', 'b2', { decodeTps: 50 }),
    rec('2026-12-12T13:00:00Z', 'ModelA', 'p3', 'b1', { decodeTps: 40 }),
  ];
  const byModel = compareMetrics(records, { view: 'model' });
  assert.equal(byModel.dimension, 'model');
  assert.deepEqual(byModel.groups.map((group) => group.key), ['ModelB', 'ModelA']);
  assert.equal(byModel.pair.a.key, 'ModelB');
  assert.equal(byModel.pair.b.key, 'ModelA');
  assert.equal(byModel.pair.diffs.decodeTps.delta, 10);

  const byBuild = compareMetrics(records, { view: 'build', model: 'ModelA' });
  assert.equal(byBuild.dimension, 'build');
  assert.deepEqual(byBuild.groups.map((group) => group.key), ['b1', 'b2']);
  assert.equal(byBuild.pair.a.key, 'b1');
  assert.equal(byBuild.pair.b.key, 'b2');
  assert.equal(byBuild.pair.diffs.decodeTps.delta, 10, 'newest record of b1 (60) vs newest of b2 (50)');
});

test('explicit groups, not enough groups and unknown keys are handled', () => {
  const records = [
    rec('2026-12-12T16:00:00Z', 'Qwen3', 'p1', 'b1', { decodeTps: 60 }),
    rec('2026-12-12T15:00:00Z', 'Qwen3', 'p2', 'b1', { decodeTps: 50 }),
    rec('2026-12-12T14:00:00Z', 'Qwen3', 'p3', 'b1', { decodeTps: 40 }),
  ];
  const picked = compareMetrics(records, { view: 'params', aKey: 'p3', bKey: 'p1' });
  assert.equal(picked.pair.a.key, 'p3');
  assert.equal(picked.pair.b.key, 'p1');
  assert.equal(picked.pair.diffs.decodeTps.delta, -20);
  const onlyA = compareMetrics(records, { view: 'params', aKey: 'p2' });
  assert.equal(onlyA.pair.a.key, 'p2');
  assert.equal(onlyA.pair.b.key, 'p1');
  const bad = compareMetrics(records, { view: 'params', aKey: 'nope' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'bad_request');

  const single = compareMetrics([records[0]], { view: 'params' });
  assert.equal(single.ok, true);
  assert.equal(single.pair, null);
  assert.equal(single.note, 'need_at_least_two_groups');
  assert.equal(single.negative, false);

  assert.equal(compareMetrics([], {}).note, 'no_records');
  assert.equal(compareMetrics(records, { view: 'params', model: 'missing' }).note, 'no_records_for_model');
});
