import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { matchMeasuredTps, readOverridesTuning } from './overrides.js';

function fixture(overrides) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-metrics-'));
  fs.mkdirSync(path.join(root, 'launcher'), { recursive: true });
  const file = path.join(root, 'launcher', 'preset-overrides.json');
  fs.writeFileSync(file, JSON.stringify(overrides, null, 2), 'utf8');
  return { root, file };
}

test('reads tuning.measured by model key, id or alias without changing the file', () => {
  const { root, file } = fixture({
    version: 2,
    models: {
      'Qwen3.6-35B-A3B-UD-Q4_K_XL': {
        id: 'Q1 Qwen3.6',
        alias: ['qwen'],
        params: { 'n-cpu-moe': 34 },
        tuning: { measured: [{ 'n-cpu-moe': 30, tps: 47 }, { 'n-cpu-moe': 34, tps: 48 }] },
      },
    },
  });
  const before = fs.readFileSync(file);
  const byKey = readOverridesTuning({ launcherRoot: root, model: 'Qwen3.6-35B-A3B-UD-Q4_K_XL' });
  assert.equal(byKey.ok, true);
  assert.equal(byKey.found, true);
  assert.equal(byKey.modelKey, 'Qwen3.6-35B-A3B-UD-Q4_K_XL');
  assert.equal(byKey.measured.length, 2);
  assert.equal(byKey.matchedTps, 48);
  assert.equal(readOverridesTuning({ launcherRoot: root, model: 'Q1 Qwen3.6', nCpuMoe: 30 }).matchedTps, 47);
  assert.equal(readOverridesTuning({ launcherRoot: root, model: 'qwen' }).matchedTps, 48);
  assert.equal(readOverridesTuning({ launcherRoot: root, model: 'missing' }).found, false);
  assert.deepEqual(fs.readFileSync(file), before, 'preset-overrides.json must stay byte-identical');
});

test('missing or malformed preset-overrides.json degrades without throwing', () => {
  const missing = readOverridesTuning({ launcherRoot: path.join(os.tmpdir(), 'no-such-llamacpp-root'), model: 'x' });
  assert.equal(missing.ok, false);
  assert.equal(missing.found, false);
  assert.deepEqual(missing.measured, []);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llamacpp-metrics-bad-'));
  fs.mkdirSync(path.join(root, 'launcher'));
  fs.writeFileSync(path.join(root, 'launcher', 'preset-overrides.json'), '{broken', 'utf8');
  const malformed = readOverridesTuning({ launcherRoot: root, model: 'x' });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.error, 'invalid JSON');
  assert.equal(readOverridesTuning({}).found, false);
});

test('matchMeasuredTps prefers the exact n-cpu-moe point and otherwise the best point', () => {
  const measured = [{ 'n-cpu-moe': 24, tps: 40 }, { 'n-cpu-moe': 30, tps: 48 }, { tps: 44 }];
  assert.equal(matchMeasuredTps(measured, 30), 48);
  assert.equal(matchMeasuredTps(measured, 99), 48);
  assert.equal(matchMeasuredTps(measured, null), 48);
  assert.equal(matchMeasuredTps([], 30), null);
  assert.equal(matchMeasuredTps(null, 30), null);
});
