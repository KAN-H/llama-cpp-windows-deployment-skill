import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from './config.js';

test('defaults are safe: both switches off, no host path, documented limits', () => {
  const cfg = normalizeConfig();
  assert.equal(cfg.allowLaunch, false);
  assert.equal(cfg.allowLauncherWrites, false);
  assert.equal(cfg.launcherRoot, '');
  assert.equal(cfg.entryScript, 'launcher/llama_hub.py');
  assert.equal(cfg.routerBase, 'http://127.0.0.1:8082');
  assert.equal(cfg.timeoutMs, 60000);
  assert.equal(cfg.maxOutputChars, 16000);
  assert.equal(cfg.routerApiKeyEnv, 'LOCAL_LLM_8082_API_KEY');
  assert.deepEqual(cfg.ports, { gemma4: 8080, embed: 8081, router: 8082, qwen: 8084, cpu: 8086 });
  assert.deepEqual(cfg.logFiles, []);
});

test('only the boolean true enables a switch', () => {
  const cfg = normalizeConfig({ allowLaunch: 'true', allowLauncherWrites: 1 });
  assert.equal(cfg.allowLaunch, false);
  assert.equal(cfg.allowLauncherWrites, false);
});

test('out-of-range numbers are clamped, and a bad port falls back', () => {
  const cfg = normalizeConfig({ timeoutMs: 500, maxOutputChars: 10, ports: { router: 70000 } });
  assert.equal(cfg.timeoutMs, 5000);
  assert.equal(cfg.maxOutputChars, 4000);
  assert.equal(cfg.ports.router, 8082);
});

test('a valid port override wins and keeps the other defaults', () => {
  const cfg = normalizeConfig({ ports: { router: 9099 } });
  assert.equal(cfg.ports.router, 9099);
  assert.equal(cfg.ports.cpu, 8086);
});

test('quoted paths are unquoted and blank strings do not shadow defaults', () => {
  const cfg = normalizeConfig({ launcherRoot: '  "C:/models/llama"  ', entryScript: '   ' });
  assert.equal(cfg.launcherRoot, 'C:/models/llama');
  assert.equal(cfg.entryScript, 'launcher/llama_hub.py');
});

test('a non-array logFiles value is dropped rather than iterated', () => {
  const cfg = normalizeConfig({ logFiles: 'a.log' });
  assert.deepEqual(cfg.logFiles, []);
});
