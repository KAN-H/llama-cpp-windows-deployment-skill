import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapToken, createHost, REQUIRED_HEADER, TOKEN_HEADER } from './host.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function fakeFetch(record) {
  return async (url, init) => {
    record.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
}

test('a GET carries no action header and no body', async () => {
  const calls = [];
  const host = createHost({ fetchImpl: fakeFetch(calls) });
  await host.api('/api/dsh-llamacpp/status');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(calls[0].init.headers[REQUIRED_HEADER], undefined);
});

test('a POST carries the action header and JSON body', async () => {
  const calls = [];
  const host = createHost({ fetchImpl: fakeFetch(calls) });
  await host.api('/api/dsh-llamacpp/run', { method: 'POST', body: { action: 'diagnose' } });
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers[REQUIRED_HEADER], '1');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: 'diagnose' });
});

test('the standalone token rides on every call, and only when present', async () => {
  const calls = [];
  const withToken = createHost({ mode: 'standalone', base: 'http://127.0.0.1:9', getToken: () => 'abc', fetchImpl: fakeFetch(calls) });
  await withToken.api('/api/dsh-llamacpp/status');
  assert.equal(calls[0].url, 'http://127.0.0.1:9/api/dsh-llamacpp/status');
  assert.equal(calls[0].init.headers[TOKEN_HEADER], 'abc');

  const withoutToken = createHost({ mode: 'standalone', base: 'http://127.0.0.1:9/', fetchImpl: fakeFetch(calls) });
  await withoutToken.api('/api/dsh-llamacpp/status');
  assert.equal(calls[1].url, 'http://127.0.0.1:9/api/dsh-llamacpp/status', 'trailing slash must not double');
  assert.equal(calls[1].init.headers[TOKEN_HEADER], undefined);
});

test('a non-JSON error response is reported, not thrown', async () => {
  const host = createHost({
    fetchImpl: async () => ({ ok: false, status: 502, json: async () => { throw new Error('not json'); } }),
  });
  const res = await host.api('/api/dsh-llamacpp/status');
  assert.equal(res.ok, false);
  assert.equal(res.status, 502);
  assert.equal(res.body, null);
});

test('DSH registration uses both slots, main first; key and order match the shell contract', () => {
  const registered = [];
  const injects = [];
  const target = {
    slots: {
      inject(name, run) { injects.push(name); run(); },
      register(spec) { registered.push(spec); },
    },
  };
  const host = createHost({ mode: 'dsh' });
  host.registerPanel(target, { Panel: () => null, Icon: () => null });

  assert.deepEqual(injects, ['main', 'sidebar.panellist']);
  assert.deepEqual(registered[0], { name: 'main', key: 'llamacpp' });
  assert.equal(registered[1].name, 'sidebar.panellist');
  assert.equal(registered[1].id, 'llamacpp');
  assert.equal(registered[1].order, 22);
});

test('standalone registration mounts into a container and returns a disposer', () => {
  let mounted = null;
  const host = createHost({ mode: 'standalone' });
  const res = host.registerPanel({ mount: (view) => { mounted = view; return () => { mounted = null; }; } }, { Panel: 'P', Icon: 'I' });
  assert.equal(mounted, 'P');
  assert.equal(res.mode, 'standalone');
  res.dispose();
  assert.equal(mounted, null);
});

test('a host without slots or mount fails loudly instead of silently doing nothing', () => {
  assert.throws(() => createHost({ mode: 'dsh' }).registerPanel({}, { Panel: 1, Icon: 2 }), /slots/);
  assert.throws(() => createHost({ mode: 'standalone' }).registerPanel({}, { Panel: 1, Icon: 2 }), /mount/);
});

test('bootstrapToken moves the query token into sessionStorage and cleans the URL', () => {
  const store = new Map();
  let replaced = null;
  const win = {
    location: { search: '?token=secret', pathname: '/panel' },
    history: { replaceState: (_s, _t, url) => { replaced = url; } },
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, v); },
    },
  };
  assert.equal(bootstrapToken(win), 'secret');
  assert.equal(store.get('llamacpp.token'), 'secret');
  assert.equal(replaced, '/panel');
  // Second call (after the URL was cleaned) still returns the stored token.
  win.location.search = '';
  assert.equal(bootstrapToken(win), 'secret');
});

test('host.js reaches for no filesystem, process or subprocess API', () => {
  const source = fs.readFileSync(path.join(HERE, 'host.js'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//'))
    .join('\n');
  for (const banned of ['child_process', 'require(', 'process.env', 'node:fs', 'fs.readFileSync']) {
    assert.equal(source.includes(banned), false, `host.js must not use ${banned}`);
  }
});
