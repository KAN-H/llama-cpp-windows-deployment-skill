import test from 'node:test';
import assert from 'node:assert/strict';
import { ROUTE_SPECS } from './registry.js';

/**
 * Expected values are transcribed from spec.md §5.1, not from the
 * implementation: this list is the contract, so a rename or a dropped route
 * has to be a deliberate edit here too.
 */
const EXPECTED = [
  ['status', 'GET', '/api/dsh-llamacpp/status'],
  ['run', 'POST', '/api/dsh-llamacpp/run'],
  ['logs', 'GET', '/api/dsh-llamacpp/logs'],
  ['inventory', 'GET', '/api/dsh-llamacpp/inventory'],
  ['ini', 'GET', '/api/dsh-llamacpp/ini'],
  ['docs', 'GET', '/api/dsh-llamacpp/docs'],
  ['param-plan', 'POST', '/api/dsh-llamacpp/param/plan'],
  ['param-apply', 'POST', '/api/dsh-llamacpp/param/apply'],
  ['launch-menu', 'GET', '/api/dsh-llamacpp/launch-menu'],
  ['launch-choice', 'POST', '/api/dsh-llamacpp/launch-choice'],
  ['router-models', 'GET', '/api/dsh-llamacpp/router-models'],
  ['router-load', 'POST', '/api/dsh-llamacpp/router/load'],
  ['router-unload', 'POST', '/api/dsh-llamacpp/router/unload'],
  ['router-wake', 'POST', '/api/dsh-llamacpp/router/wake'],
  ['router-knob', 'GET', '/api/dsh-llamacpp/router-knob'],
  ['router-knob-plan', 'POST', '/api/dsh-llamacpp/router-knob/plan'],
  ['router-knob-apply', 'POST', '/api/dsh-llamacpp/router-knob/apply'],
  ['port-owners', 'GET', '/api/dsh-llamacpp/port-owners'],
  ['service-stop', 'POST', '/api/dsh-llamacpp/service/stop'],
];

test('route registry exposes exactly the 19 agreed routes', () => {
  assert.equal(ROUTE_SPECS.length, 19);
  assert.deepEqual(
    ROUTE_SPECS.map((r) => [r.id, r.method, r.path]),
    EXPECTED,
  );
});

test('route ids and paths are unique', () => {
  const ids = new Set(ROUTE_SPECS.map((r) => r.id));
  const paths = new Set(ROUTE_SPECS.map((r) => r.path));
  assert.equal(ids.size, ROUTE_SPECS.length);
  assert.equal(paths.size, ROUTE_SPECS.length);
});

test('every route declares which guard it needs', () => {
  for (const route of ROUTE_SPECS) {
    assert.ok(
      ['read', 'action', 'param'].includes(route.guard),
      `${route.id}: unexpected guard "${route.guard}"`,
    );
  }
});
