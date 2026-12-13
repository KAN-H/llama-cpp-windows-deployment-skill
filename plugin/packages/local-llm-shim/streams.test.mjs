import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';

import { apply } from './index.js';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  if (!server.listening) return;
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
}

async function waitForListening(url) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${url}/shim/status`);
      if (response.ok) return response.json();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error('shim did not start');
}

const apiKeyEnv = 'DSH_SHIM_STREAM_TEST_KEY';
const previousKey = process.env[apiKeyEnv];
delete process.env[apiKeyEnv];

const upstreamRequests = [];
let disconnectedUpstream = false;
const upstream = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      data: [{ id: 'loaded-model', aliases: [], status: { value: 'loaded' } }],
    }));
    return;
  }

  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    upstreamRequests.push({
      authorization: req.headers.authorization,
      apiKey: req.headers['x-api-key'],
      cookie: req.headers.cookie,
      requestId: req.headers['x-request-id'],
    });
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });

    if (body.testDisconnect) {
      res.write('data: {"choices":[{"delta":{"content":"started"}}]}\n\n');
      const timer = setInterval(() => res.write('data: {"choices":[{"delta":{"content":"."}}]}\n\n'), 20);
      res.once('close', () => {
        clearInterval(timer);
        disconnectedUpstream = true;
      });
      return;
    }

    const first = Buffer.from('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
    const split = first.indexOf(Buffer.from('你')) + 1;
    res.write(first.subarray(0, split));
    setTimeout(() => {
      res.write(first.subarray(split));
      res.write('data: {"model":"loaded-model","usage":{"prompt_tokens":2,"completion_tokens":3}}\n\n');
      res.end('data: [DONE]\n\n');
    }, 120);
  });
});

let dispose;
let shim;
try {
  const upstreamPort = await listen(upstream);
  const context = {
    get: () => undefined,
    effect(callback) {
      dispose = callback();
      return () => dispose?.();
    },
  };
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);

  apply(context, {
    upstreamBaseURL: `http://127.0.0.1:${upstreamPort}/v1`,
    apiKeyEnv,
    host: '127.0.0.1',
    port,
    timeoutMs: 10000,
    probeTimeoutMs: 1000,
    // 假 ctx 永远没有 credentials 服务：不等，否则每个用例要多拖一个宽限期。
    credentialWaitMs: 0,
  });
  shim = `http://127.0.0.1:${port}`;
  await waitForListening(shim);

  const response = await fetch(`${shim}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer client-only-secret',
      'x-api-key': 'client-only-api-key',
      cookie: 'session=client-only',
      'x-request-id': 'stream-test',
    },
    body: JSON.stringify({ model: 'local-auto', stream: true }),
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const firstChunk = await reader.read();
  assert.equal(firstChunk.done, false);
  let streamText = decoder.decode(firstChunk.value, { stream: true });
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    streamText += decoder.decode(value, { stream: true });
  }
  streamText += decoder.decode();
  assert.match(streamText, /你好/);
  assert.match(streamText, /\[DONE\]/);
  assert.equal(upstreamRequests[0].authorization, undefined);
  assert.equal(upstreamRequests[0].apiKey, undefined);
  assert.equal(upstreamRequests[0].cookie, undefined);
  assert.equal(upstreamRequests[0].requestId, 'stream-test');

  const status = await fetch(`${shim}/shim/status`).then((res) => res.json());
  assert.equal(status.tokens['loaded-model'].promptTokens, 2);
  assert.equal(status.tokens['loaded-model'].completionTokens, 3);

  const cancelled = await fetch(`${shim}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'local-auto', stream: true, testDisconnect: true }),
  });
  const cancelledReader = cancelled.body.getReader();
  await cancelledReader.read();
  await cancelledReader.cancel();
  for (let attempt = 0; attempt < 50 && !disconnectedUpstream; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(disconnectedUpstream, true, 'client disconnect should close the upstream stream');

  console.log('Shim stream tests passed: credential filtering, SSE forwarding/usage, and disconnect cancellation.');
} finally {
  dispose?.();
  await close(upstream);
  if (previousKey === undefined) delete process.env[apiKeyEnv];
  else process.env[apiKeyEnv] = previousKey;
}
