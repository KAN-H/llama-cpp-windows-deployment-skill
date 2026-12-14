import test from 'node:test';
import assert from 'node:assert/strict';
import { matchPath, pickMethodSpec, resolveRouteGroup } from './match.js';
import { ROUTE_SPECS } from './registry.js';

test('matchPath captures one segment per :param and refuses slashes or empty segments', () => {
  assert.deepEqual(matchPath('/a/:id/b', '/a/123/b'), { id: '123' });
  assert.deepEqual(matchPath('/a/:id', '/a/hello%20world'), { id: 'hello world' });
  assert.equal(matchPath('/a/:id', '/a/'), null);
  assert.equal(matchPath('/a/:id', '/a/1/2'), null);
  assert.equal(matchPath('/a/:id', '/a/%E0%A4%A'), null, 'malformed percent-escape is not a match');
  assert.equal(matchPath('/a/b', '/a/c'), null);
  assert.deepEqual(matchPath('/a/b', '/a/b'), {});
});

test('resolveRouteGroup prefers exact paths, then the most specific template', () => {
  const exact = resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/jobs');
  assert.deepEqual(exact.candidates.map((spec) => spec.id), ['jobs-list', 'jobs-submit']);
  assert.deepEqual(exact.params, {});

  const byId = resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/jobs/job-abc');
  assert.deepEqual(byId.candidates.map((spec) => spec.id), ['job-get']);
  assert.deepEqual(byId.params, { id: 'job-abc' });

  const log = resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/jobs/job-abc/log');
  assert.deepEqual(log.candidates.map((spec) => spec.id), ['job-log']);
  assert.deepEqual(log.params, { id: 'job-abc' });

  const cancel = resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/jobs/job-abc/cancel');
  assert.deepEqual(cancel.candidates.map((spec) => spec.id), ['job-cancel']);

  assert.equal(resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/jobs/job-abc/unknown'), null);
  assert.equal(resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/nope'), null);
});

test('pickMethodSpec matches the verb, maps HEAD to GET, and refuses others', () => {
  const group = resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/jobs');
  assert.equal(pickMethodSpec(group.candidates, 'GET').id, 'jobs-list');
  assert.equal(pickMethodSpec(group.candidates, 'POST').id, 'jobs-submit');
  assert.equal(pickMethodSpec(group.candidates, 'HEAD').id, 'jobs-list');
  assert.equal(pickMethodSpec(group.candidates, 'PUT'), null);

  const logs = resolveRouteGroup(ROUTE_SPECS, '/api/dsh-llamacpp/logs');
  assert.equal(pickMethodSpec(logs.candidates, 'POST'), null);
});
