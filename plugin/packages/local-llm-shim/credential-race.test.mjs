/**
 * 启动竞态回归：credentials 服务晚于 shim 激活时，首次探测与早到的请求不得发出「无 key」请求。
 *
 * 背景见 index.js 文件头「启动竞态」：DSH 的 entry 并发激活，credentials 的 fiber 要异步读完凭据文件
 * 才 ACTIVE，而 shim `inject = []` 可能先激活 → ctx.get('credentials') 为 undefined → 启动探测不带 key →
 * 上游（llama.cpp --api-key）在其窗口记一次 `unauthorized: Invalid API Key`。
 *
 * 全部离线：假上游（无 Authorization 就回 401，并逐条记录）+ 假 ctx（credentials 服务延迟出现）。
 * 用法：node test-credential-race.mjs
 */

import { createServer } from 'node:http';
import { once } from 'node:events';

import { apply, resolveConfig } from './index.js';

const KEY_ENV = 'DSH_SHIM_RACE_TEST_KEY';
const KEY = 'race-test-secret-0123456789';
// 方案字样拆开写，避免被终端/日志的凭据脱敏误伤。
const AUTH_VALUE = `${'Bear'}${'er'} ${KEY}`;

let checks = 0;
let failures = 0;

function check(label, condition, detail) {
  checks += 1;
  if (condition) {
    console.log(`  ✓ ${label}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${label}${detail === undefined ? '' : ` — ${detail}`}`);
  }
}

function eq(label, actual, expected) {
  check(label, actual === expected, `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(15);
  }
  throw new Error(`等待超时：${label}`);
}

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

async function freePort() {
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);
  return port;
}

/** 假上游：requireKey 时无正确 Authorization 就回 401；每个请求都留一条记录。 */
function startUpstream({ requireKey }) {
  const log = [];
  const server = createServer((req, res) => {
    const auth = req.headers.authorization;
    const authed = auth === AUTH_VALUE;
    log.push({ method: req.method, path: req.url, hasAuth: auth !== undefined, authed });
    if (requireKey && !authed) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid API Key', type: 'authentication_error', code: 401 } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'loaded-model', aliases: [], status: { value: 'loaded' } }] }));
      return;
    }
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-test',
        model: 'loaded-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }));
    });
  });
  return { server, log };
}

/**
 * 假 ctx：appearAfterMs 毫秒后 `get('credentials')` 才返回服务（null = 永远没有）；
 * resolves=false 表示服务在、但不认这个凭据名。
 */
function makeCtx({ appearAfterMs = null, resolves = true } = {}) {
  const createdAt = Date.now();
  const disposers = [];
  const service = {
    async resolve(name) {
      return resolves && name === KEY_ENV ? KEY : undefined;
    },
  };
  return {
    get(name) {
      if (name !== 'credentials' || appearAfterMs === null) return undefined;
      return Date.now() - createdAt >= appearAfterMs ? service : undefined;
    },
    effect(callback) {
      const dispose = callback();
      if (typeof dispose === 'function') disposers.push(dispose);
      return () => dispose?.();
    },
    dispose() {
      for (const dispose of disposers.splice(0)) dispose();
    },
  };
}

/** 只截获 shim 自己的日志行（带 [local-llm-shim] 前缀），其余照常输出。 */
function captureShimLogs() {
  const lines = [];
  const original = { log: console.log, error: console.error };
  const wrap = (passthrough) => (...args) => {
    const text = args.map(String).join(' ');
    if (text.startsWith('[local-llm-shim]')) lines.push(text);
    else passthrough(...args);
  };
  console.log = wrap(original.log);
  console.error = wrap(original.error);
  return {
    lines,
    restore() {
      console.log = original.log;
      console.error = original.error;
    },
  };
}

async function boot({ requireKey = true, appearAfterMs = null, resolves = true, envKey, config = {} } = {}) {
  if (envKey === undefined) delete process.env[KEY_ENV];
  else process.env[KEY_ENV] = envKey;

  const upstream = startUpstream({ requireKey });
  const upstreamPort = await listen(upstream.server);
  const port = await freePort();
  const ctx = makeCtx({ appearAfterMs, resolves });
  const logs = captureShimLogs();
  const t0 = Date.now();
  apply(ctx, {
    upstreamBaseURL: `http://127.0.0.1:${upstreamPort}/v1`,
    apiKeyEnv: KEY_ENV,
    host: '127.0.0.1',
    port,
    probeTimeoutMs: 2000,
    ...config,
  });
  return {
    upstream,
    ctx,
    logs,
    t0,
    base: `http://127.0.0.1:${port}`,
    async stop() {
      ctx.dispose();
      logs.restore();
      await close(upstream.server);
      delete process.env[KEY_ENV];
    },
  };
}

/** 等首次探测的日志出现再读 /shim/status（此前不碰它：它自己会触发一次探测，污染计数）。 */
async function settleStartupProbe(s, timeoutMs = 8000) {
  await waitFor(() => s.logs.lines.some((l) => l.includes('首次探测')), timeoutMs, '首次探测日志');
  const elapsedMs = Date.now() - s.t0;
  const modelsRequests = s.upstream.log.filter((r) => r.path === '/v1/models').map((r) => ({ ...r }));
  const status = await fetch(`${s.base}/shim/status`).then((r) => r.json());
  return {
    elapsedMs,
    modelsRequests,
    status,
    line: s.logs.lines.find((l) => l.includes('首次探测')) ?? '',
  };
}

const keyless = (requests) => requests.filter((r) => !r.hasAuth).length;
const authed = (requests) => requests.filter((r) => r.authed).length;

async function scenario(label, fn) {
  console.log(`\n${label}`);
  try {
    await fn();
  } catch (error) {
    checks += 1;
    failures += 1;
    console.log(`  ✗ 场景异常 — ${String((error && error.stack) || error)}`);
  }
}

const stray = [];
process.on('unhandledRejection', (error) => stray.push(String((error && error.message) || error)));
process.on('uncaughtException', (error) => stray.push(String((error && error.message) || error)));

/* ───────────────────────── 场景 ───────────────────────── */

await scenario('[1] 对照组：credentialWaitMs=0（旧行为）+ credentials 服务 300ms 后才出现', async () => {
  const s = await boot({ appearAfterMs: 300, config: { credentialWaitMs: 0 } });
  let facts;
  try {
    facts = await settleStartupProbe(s);
  } finally {
    await s.stop();
  }
  eq('启动探测发出 1 次 /v1/models', facts.modelsRequests.length, 1);
  eq('其中无 key 的恰好 1 次（复现上游那行 401 的来源）', keyless(facts.modelsRequests), 1);
  eq('startupProbe.usedKey=false', facts.status.startupProbe.usedKey, false);
  eq('startupProbe.keySource=none', facts.status.startupProbe.keySource, 'none');
  check('日志明示「未带 key」与原因', /未带 key/.test(facts.line) && /credentialWaitMs=0/.test(facts.line), facts.line);
});

await scenario('[2] 修复：等待 credentials 服务（300ms 后出现）→ 启动探测带 key', async () => {
  const s = await boot({ appearAfterMs: 300, config: { credentialWaitMs: 5000 } });
  let facts;
  try {
    facts = await settleStartupProbe(s);
  } finally {
    await s.stop();
  }
  eq('上游收到的无 key 请求为 0', keyless(facts.modelsRequests), 0);
  eq('带 key 的探测恰好 1 次', authed(facts.modelsRequests), 1);
  eq('startupProbe.usedKey=true', facts.status.startupProbe.usedKey, true);
  eq('startupProbe.keySource=service', facts.status.startupProbe.keySource, 'service');
  eq('startupProbe.ok=true', facts.status.startupProbe.ok, true);
  check('探测确实等了服务就绪（≥250ms）', facts.elapsedMs >= 250, `${facts.elapsedMs}ms`);
  check('credentials.readyAfterMs 记录合理（200–3000ms）',
    facts.status.credentials.readyAfterMs >= 200 && facts.status.credentials.readyAfterMs <= 3000,
    String(facts.status.credentials.readyAfterMs));
  check('日志写明 key 来自 credentials 服务及等待时长', /key 来自 credentials 服务（等其就绪 \d+ms）/.test(facts.line), facts.line);
  check('状态与日志里没有凭据内容',
    !JSON.stringify(facts.status).includes(KEY) && !facts.line.includes(KEY));
});

await scenario('[3] 服务始终不出现且无环境变量：宽限期内不抢跑，期满才降级为无 key（兼容未开鉴权的上游）', async () => {
  const s = await boot({ requireKey: false, appearAfterMs: null, config: { credentialWaitMs: 400 } });
  let early;
  let facts;
  let chatStatus;
  try {
    await sleep(200);
    early = s.upstream.log.length;
    facts = await settleStartupProbe(s);
    chatStatus = await fetch(`${s.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'loaded-model' }),
    }).then((r) => r.status);
  } finally {
    await s.stop();
  }
  eq('宽限期内上游一个请求都没收到', early, 0);
  eq('期满后恰好 1 次探测（无 key）', keyless(facts.modelsRequests), 1);
  check('探测发生在宽限期之后（≥350ms）', facts.elapsedMs >= 350, `${facts.elapsedMs}ms`);
  eq('startupProbe.ok=true（上游未开鉴权时照常工作）', facts.status.startupProbe.ok, true);
  eq('startupProbe.usedKey=false', facts.status.startupProbe.usedKey, false);
  eq('credentials.readyAfterMs=null（从未见到服务）', facts.status.credentials.readyAfterMs, null);
  check('日志说明宽限期内服务未就绪', /400ms 内未就绪/.test(facts.line), facts.line);
  eq('期满后经 shim 的对话请求正常 200', chatStatus, 200);
});

await scenario('[4] 环境变量里已有 key、服务缺席：不等待，立即带 key 探测', async () => {
  const s = await boot({ envKey: KEY, appearAfterMs: null, config: { credentialWaitMs: 5000 } });
  let facts;
  try {
    facts = await settleStartupProbe(s);
  } finally {
    await s.stop();
  }
  eq('无 key 请求为 0', keyless(facts.modelsRequests), 0);
  eq('带 key 探测 1 次', authed(facts.modelsRequests), 1);
  eq('startupProbe.keySource=env', facts.status.startupProbe.keySource, 'env');
  eq('startupProbe.credentialWaitedMs=0', facts.status.startupProbe.credentialWaitedMs, 0);
  check('没有为等服务而拖慢（<1500ms）', facts.elapsedMs < 1500, `${facts.elapsedMs}ms`);
  check('日志写明 key 来自环境变量', /key 来自进程环境变量/.test(facts.line), facts.line);
});

await scenario('[5] credentials 服务已就绪但没有这个凭据：不等待，立即按无 key 探测（旧行为）', async () => {
  const s = await boot({ requireKey: false, appearAfterMs: 0, resolves: false, config: { credentialWaitMs: 5000 } });
  let facts;
  try {
    facts = await settleStartupProbe(s);
  } finally {
    await s.stop();
  }
  eq('无 key 探测 1 次', keyless(facts.modelsRequests), 1);
  eq('startupProbe.keySource=none', facts.status.startupProbe.keySource, 'none');
  check('credentials.readyAfterMs 已记录（服务确实就绪过）', facts.status.credentials.readyAfterMs !== null);
  check('没有无谓等待（<1500ms）', facts.elapsedMs < 1500, `${facts.elapsedMs}ms`);
  check('日志区分「服务就绪但没有该凭据」', /服务已就绪但没有/.test(facts.line), facts.line);
});

await scenario('[6] 等待凭据期间被 dispose：不再向上游发任何请求（含等待中的客户端请求）', async () => {
  const s = await boot({ appearAfterMs: null, config: { credentialWaitMs: 5000 } });
  let pending;
  let upstreamCount;
  let sawProbeLog;
  try {
    pending = fetch(`${s.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'some-model' }),
    }).then((r) => r.status, () => 'closed');
    await sleep(200);
    s.ctx.dispose();
    await sleep(400);
    upstreamCount = s.upstream.log.length;
    sawProbeLog = s.logs.lines.some((l) => l.includes('首次探测'));
  } finally {
    await s.stop();
  }
  const outcome = await pending;
  eq('上游一个请求都没收到', upstreamCount, 0);
  check('等待中的客户端请求没有被转发成功', outcome !== 200, String(outcome));
  eq('被 dispose 的实例不再写「首次探测」日志', sawProbeLog, false);
});

await scenario('[7] 窗口期内到达的客户端请求：等到凭据再转发，上游全程只见带 key 请求', async () => {
  const s = await boot({ appearAfterMs: 600, config: { credentialWaitMs: 5000 } });
  let chatStatus;
  let requests;
  try {
    chatStatus = await fetch(`${s.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'loaded-model' }),
    }).then((r) => r.status);
    requests = s.upstream.log.map((r) => ({ ...r }));
  } finally {
    await s.stop();
  }
  eq('对话请求 200（上游开了鉴权，无 key 必 401）', chatStatus, 200);
  eq('上游收到的无 key 请求为 0', keyless(requests), 0);
  check('探测与转发都已发生（≥2 条）', requests.length >= 2, `${requests.length} 条`);
});

await scenario('[8] resolveConfig(credentialWaitMs)', async () => {
  eq('默认 10000', resolveConfig({}).credentialWaitMs, 10000);
  eq('0 合法（关闭等待）', resolveConfig({ credentialWaitMs: 0 }).credentialWaitMs, 0);
  eq('正常值保留', resolveConfig({ credentialWaitMs: 2500 }).credentialWaitMs, 2500);
  eq('数字字符串可用', resolveConfig({ credentialWaitMs: '2500' }).credentialWaitMs, 2500);
  eq('负数回落默认', resolveConfig({ credentialWaitMs: -1 }).credentialWaitMs, 10000);
  eq('NaN/非数字回落默认', resolveConfig({ credentialWaitMs: 'abc' }).credentialWaitMs, 10000);
  eq('小数回落默认', resolveConfig({ credentialWaitMs: 1.5 }).credentialWaitMs, 10000);
  eq('超大值夹到 60000', resolveConfig({ credentialWaitMs: 1e9 }).credentialWaitMs, 60000);
});

check('没有未处理的异常/拒绝', stray.length === 0, stray.join(' | '));

console.log(`\n启动竞态回归：${checks - failures}/${checks} 通过。`);
process.exit(failures === 0 ? 0 : 1);
