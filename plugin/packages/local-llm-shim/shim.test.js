import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { apply, capacityOf, decideRoute, parseModels, resolveConfig } from './index.js';

test('model selection preserves loaded and sleeping router behavior', () => {
  const parsed = parseModels({
    data: [
      { id: 'loaded', aliases: ['alias'], status: { value: 'loaded' } },
      { id: 'sleeping', status: { value: 'sleeping', args: ['--ctx-size', '65536'] } },
      { id: 'other', status: { value: 'unloaded' } },
    ],
  });
  const config = resolveConfig({});
  assert.deepEqual(config.prefer, []);
  const loaded = { ...parsed, loaded: parsed.loaded[0], error: null };
  assert.equal(decideRoute('local-auto', loaded, config).model, 'loaded');
  assert.equal(decideRoute('other', loaded, config).model, 'loaded');
  const sleeping = { ...parsed, loaded: null, error: null };
  assert.equal(decideRoute('local-auto', sleeping, config).model, 'sleeping');
  assert.equal(decideRoute('other', sleeping, config).model, 'other');
  assert.equal(capacityOf(parsed.sleeping[0]), 65536);
});

test('the unauthenticated shim refuses non-loopback hosts and credential-bearing upstream URLs', () => {
  assert.equal(resolveConfig({ host: 'localhost' }).host, '127.0.0.1');
  assert.throws(() => resolveConfig({ host: '0.0.0.0' }), /loopback/i);
  assert.throws(() => resolveConfig({ upstreamBaseURL: 'http://user:password@localhost/v1' }), /upstream/i);
  assert.throws(() => resolveConfig({ upstreamBaseURL: 'http://localhost/v1?token=value' }), /upstream/i);
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.closeAllConnections();
  server.close();
  await closed;
}

test('model-list and diagnostics do not reveal upstream credentials or request queries', async (t) => {
  const secret = 'fixture-router-secret';
  const querySecret = 'fixture-query-secret';
  const modelId = `loaded-${secret}`;
  let forwardedModel;
  const upstream = createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ id: modelId, status: { value: 'loaded', args: ['--api-key', secret] } }],
      }));
      return;
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      forwardedModel = JSON.parse(Buffer.concat(chunks).toString('utf8')).model;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  const upstreamPort = await listen(upstream);
  const probe = createServer();
  const shimPort = await listen(probe);
  await close(probe);

  let dispose;
  const ctx = {
    get: (name) => name === 'credentials' ? { resolve: async () => secret } : undefined,
    effect(callback) { dispose = callback(); },
  };
  t.after(async () => {
    dispose?.();
    await close(upstream);
  });
  apply(ctx, {
    upstreamBaseURL: `http://127.0.0.1:${upstreamPort}/v1`,
    host: '127.0.0.1',
    port: shimPort,
    credentialWaitMs: 0,
  });
  const base = `http://127.0.0.1:${shimPort}`;
  let response;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      response = await fetch(`${base}/v1/models`);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  assert.ok(response, 'shim started');
  assert.equal(response.status, 200);
  const modelsText = await response.text();
  assert.equal(modelsText.includes(secret), false);
  assert.equal(JSON.parse(modelsText).data[0].id, 'loaded-[redacted]');
  const diagnostics = await fetch(`${base}/shim/requests?token=${querySecret}`).then((res) => res.text());
  assert.equal(diagnostics.includes(secret), false);
  assert.equal(diagnostics.includes(querySecret), false);
  const status = await fetch(`${base}/shim/status`).then((res) => res.text());
  assert.equal(status.includes(secret), false);
  const chat = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'local-auto' }),
  });
  assert.equal(chat.status, 200);
  assert.equal(forwardedModel, modelId, 'redaction must not change the model sent upstream');
});
