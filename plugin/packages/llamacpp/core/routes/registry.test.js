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

test('the first 19 routes keep their original ids, methods and paths', () => {
  assert.deepEqual(
    ROUTE_SPECS.slice(0, 19).map((r) => [r.id, r.method, r.path]),
    EXPECTED,
  );
});

test('the registry appends the jobs and setup routes without touching the legacy ones', () => {
  const appended = ROUTE_SPECS.slice(19).map((r) => [r.id, r.method, r.path]);
  assert.deepEqual(appended, [
    ['jobs-list', 'GET', '/api/dsh-llamacpp/jobs'],
    ['jobs-submit', 'POST', '/api/dsh-llamacpp/jobs'],
    ['job-get', 'GET', '/api/dsh-llamacpp/jobs/:id'],
    ['job-cancel', 'POST', '/api/dsh-llamacpp/jobs/:id/cancel'],
    ['job-log', 'GET', '/api/dsh-llamacpp/jobs/:id/log'],
    ['metrics', 'GET', '/api/dsh-llamacpp/metrics'],
    ['metrics-compare', 'POST', '/api/dsh-llamacpp/metrics/compare'],
    ['setup-state', 'GET', '/api/dsh-llamacpp/setup/state'],
    ['setup-detect', 'POST', '/api/dsh-llamacpp/setup/detect'],
    ['setup-install-llamacpp', 'POST', '/api/dsh-llamacpp/setup/install-llamacpp'],
    ['setup-build-llamacpp', 'POST', '/api/dsh-llamacpp/setup/build-llamacpp'],
    ['setup-install-payload', 'POST', '/api/dsh-llamacpp/setup/install-payload'],
    ['setup-profile-append', 'POST', '/api/dsh-llamacpp/setup/profile-append'],
    ['setup-import-model', 'POST', '/api/dsh-llamacpp/setup/import-model'],
    ['setup-start-router', 'POST', '/api/dsh-llamacpp/setup/start-router'],
    ['setup-smoke', 'POST', '/api/dsh-llamacpp/setup/smoke'],
    ['i18n', 'GET', '/api/dsh-llamacpp/setup/i18n/:lang'],
  ]);
  assert.equal(ROUTE_SPECS.length, 36);
});

test('route ids and method+path pairs are unique', () => {
  const ids = new Set(ROUTE_SPECS.map((r) => r.id));
  const pairs = new Set(ROUTE_SPECS.map((r) => `${r.method} ${r.path}`));
  assert.equal(ids.size, ROUTE_SPECS.length);
  assert.equal(pairs.size, ROUTE_SPECS.length);
});

test('every route declares which guard it needs', () => {
  for (const route of ROUTE_SPECS) {
    assert.ok(
      ['read', 'action', 'param'].includes(route.guard),
      `${route.id}: unexpected guard "${route.guard}"`,
    );
  }
});
