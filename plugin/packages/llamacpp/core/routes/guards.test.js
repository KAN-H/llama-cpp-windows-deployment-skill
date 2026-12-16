import test from 'node:test';
import assert from 'node:assert/strict';
import { hasActionHeader, isSameOrigin, REQUIRED_HEADER } from './guards.js';
import { actionStatus, paramStatus } from './registry.js';

test('same-origin: a matching origin passes', () => {
  assert.equal(isSameOrigin({ headers: { origin: 'http://127.0.0.1:3080', host: '127.0.0.1:3080' } }), true);
});

test('same-origin: a foreign origin is rejected', () => {
  assert.equal(isSameOrigin({ headers: { origin: 'http://evil.example', host: '127.0.0.1:3080' } }), false);
});

test('same-origin: a malformed origin is rejected, not thrown', () => {
  assert.equal(isSameOrigin({ headers: { origin: 'not a url', host: '127.0.0.1:3080' } }), false);
});

test('same-origin: cross-site fetch metadata is rejected even without Origin', () => {
  assert.equal(isSameOrigin({ headers: { 'sec-fetch-site': 'cross-site' } }), false);
});

test('same-origin: same-origin / same-site / none and header-less requests pass', () => {
  for (const site of ['same-origin', 'same-site', 'none']) {
    assert.equal(isSameOrigin({ headers: { 'sec-fetch-site': site } }), true, site);
  }
  assert.equal(isSameOrigin({}), true);
  assert.equal(isSameOrigin(undefined), true);
});

test('action header must be exactly "1"', () => {
  assert.equal(hasActionHeader({ headers: { [REQUIRED_HEADER]: '1' } }), true);
  for (const value of ['0', 'true', '', undefined]) {
    assert.equal(hasActionHeader({ headers: { [REQUIRED_HEADER]: value } }), false, String(value));
  }
});

test('action failure codes map to the documented statuses', () => {
  assert.equal(actionStatus('launch_disabled'), 403);
  assert.equal(actionStatus('write_disabled'), 403);
  assert.equal(actionStatus('stop_not_verified'), 403);
  assert.equal(actionStatus('key_missing'), 403);
  assert.equal(actionStatus('model_not_found'), 404);
  assert.equal(actionStatus('router_rejected'), 409);
  assert.equal(actionStatus('out_of_range'), 409);
  assert.equal(actionStatus('router_unreachable'), 502);
  assert.equal(actionStatus('stop_failed'), 502);
  assert.equal(actionStatus('bad_port'), 400);
  assert.equal(actionStatus('something-new'), 400);
});

test('parameter failure codes map to the documented statuses', () => {
  for (const code of ['write_disabled', 'token_required', 'token_expired', 'token_mismatch', 'file_changed']) {
    assert.equal(paramStatus(code), 403, code);
  }
  assert.equal(paramStatus('out_of_range'), 400);
  assert.equal(paramStatus(undefined), 400);
});
