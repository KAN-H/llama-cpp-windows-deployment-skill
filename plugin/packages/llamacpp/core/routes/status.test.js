import test from 'node:test';
import assert from 'node:assert/strict';
import { createCore } from '../core.js';
import { ROUTE_SPECS } from './registry.js';

const offlineProbe = async () => ({ generatedAt: 'T', ports: [], warnings: ['offline'] });

test('status merges capabilities and is callable without any host', async () => {
  const core = createCore({ config: { launcherRoot: '' }, services: { probe: offlineProbe } });
  const result = await core.handlers.getStatus();

  assert.equal(result.ok, true);
  assert.deepEqual(result.status.warnings, ['offline']);
  assert.equal(result.status.capabilities.allowLaunch, false);
  assert.equal(result.status.capabilities.allowLauncherWrites, false);
  assert.equal(result.status.capabilities.launchTargets.length, 5);
});

test('status reports a readable error instead of throwing when the probe fails', async () => {
  const core = createCore({
    config: {},
    services: { probe: async () => { throw new Error('probe exploded'); } },
  });
  const result = await core.handlers.getStatus();

  assert.equal(result.ok, false);
  assert.match(result.error, /probe exploded/);
});

test('handlers never expose a name the registry does not declare', () => {
  const core = createCore({ config: {}, services: { probe: offlineProbe } });
  const declared = new Set(ROUTE_SPECS.map((r) => r.handler));
  for (const name of Object.keys(core.handlers)) {
    assert.ok(declared.has(name), `handler "${name}" is not in the route registry`);
  }
});
