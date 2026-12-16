/**
 * 端到端回归：上游模型处于 `sleeping` 时，shim 必须把它当成「可用」。
 *
 * 这是 2026-12-01 那次故障的验收脚本：
 *   `--sleep-idle-seconds 900` 到点后子实例进入 sleeping（进程还在、权重已释放）。
 *   旧 shim 只认 `loaded`，于是 /shim/status.loaded=null → 整个 8090 回 503，
 *   DSH 的 local-auto 全线不可用，尽管下一跳请求本来就能把它唤醒。
 *
 * 断言：
 *   1. /shim/status：loaded=null（严格语义保留）、active.id=休眠模型、activeState=sleeping
 *   2. /shim/context：休眠期仍从 status.args 读出 --ctx-size，source=upstream
 *   3. POST /v1/chat/completions {model:"local-auto"} → 200，且转发时把 model 改写成休眠模型 id
 *   4. 显式 model=<休眠模型 id> → 200，且不改写（as-is-sleeping）
 *   5. 只有 sleeping、全 unloaded 时，显式请求也不再 503
 *
 * 零外部依赖：自带假上游，不连 8082、不碰 8090。
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';

import { apply } from './index.js';

const SLEEPING_ID = 'sleeping-model';
const OTHER_ID = 'other-model';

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
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${url}/shim/status`);
      if (response.ok) return response.json();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error('shim did not start');
}

/** 假上游：状态由测试用例随时切换。 */
let modelState = 'sleeping';
const seenBodies = [];
const upstream = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      data: [
        { id: OTHER_ID, aliases: [], status: { value: 'unloaded' } },
        {
          id: SLEEPING_ID,
          aliases: ['sleeping-alias'],
          status: {
            value: modelState,
            args: ['llama-server.exe', '--ctx-size', '262144'],
          },
        },
      ],
    }));
    return;
  }
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seenBodies.push(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-test',
      model: body.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  });
});

const keyEnv = 'DSH_SHIM_SLEEPING_TEST_KEY';
delete process.env[keyEnv];

const upstreamPort = await listen(upstream);
const shimPort = await (async () => {
  // 用一个临时端口：先 listen 拿到号，交给 apply
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);
  return port;
})();
const BASE = `http://127.0.0.1:${shimPort}`;

// 假 ctx：effect 立刻执行并**保存 disposer**，收尾时一定要调 —— 否则 shim 的
// http server 还挂在事件循环上，process.exit() 会撞 libuv 的 async.c 断言
// （Windows 上表现为退出码 -1073740791，看起来像测试挂了）。
let dispose;
const ctx = {
  get: () => undefined,
  effect(callback) {
    dispose = callback();
    return () => dispose?.();
  },
  logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }),
};

apply(ctx, {
  upstreamBaseURL: `http://127.0.0.1:${upstreamPort}/v1`,
  port: shimPort,
  host: '127.0.0.1',
  apiKeyEnv: keyEnv,
  credentialWaitMs: 0,
  detectTtlMs: 0,
});

let failures = 0;
let checks = 0;
function check(label, cond, detail) {
  checks += 1;
  if (cond) {
    console.log(`  ✓ ${label}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${label}${detail === undefined ? '' : ` — ${detail}`}`);
  }
}
function eq(label, actual, expected) {
  check(label, actual === expected, `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}

try {
  const initial = await waitForListening(BASE);

  console.log('[1] 只有 sleeping：/shim/status 语义');
  eq('loaded 仍是严格 null（向后兼容）', initial.loaded, null);
  eq('active 指向休眠模型', initial.active?.id, SLEEPING_ID);
  eq('activeState = sleeping', initial.activeState, 'sleeping');
  eq('sleeping 数组里有它', initial.sleeping?.length, 1);
  eq('resolvedModel = active（不再 null）', initial.resolvedModel, SLEEPING_ID);
  check('candidates 标出 sleeping', JSON.stringify(initial.candidates).includes('sleeping'));

  console.log('[2] 休眠期 /shim/context 仍给真实窗口');
  const ctxBody = await (await fetch(`${BASE}/shim/context`)).json();
  eq('contextWindow 来自 --ctx-size', ctxBody.contextWindow, 262144);
  eq('source = upstream（可直接采用）', ctxBody.source, 'upstream');
  eq('activeState = sleeping', ctxBody.activeState, 'sleeping');
  eq('active.id 是休眠模型', ctxBody.active?.id, SLEEPING_ID);

  console.log('[3] local-auto 在休眠期不再 503');
  const autoRes = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'local-auto', messages: [{ role: 'user', content: 'hi' }] }),
  });
  eq('HTTP 200（修复前是 503）', autoRes.status, 200);
  const autoBody = await autoRes.json();
  eq('返回体 model 已被改写为休眠模型 id', autoBody.model, SLEEPING_ID);

  console.log('[4] 显式请求休眠模型：原样转发，不改写');
  seenBodies.length = 0;
  const explicitRes = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: SLEEPING_ID, messages: [{ role: 'user', content: 'hi' }] }),
  });
  eq('HTTP 200', explicitRes.status, 200);
  eq('body.model 原样', seenBodies[0]?.model, SLEEPING_ID);

  console.log('[5] 只有 sleeping 时显式请求「另一个未加载模型」也不再 503');
  seenBodies.length = 0;
  const otherRes = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: OTHER_ID, messages: [{ role: 'user', content: 'hi' }] }),
  });
  eq('HTTP 200（透传给 router 自己加载）', otherRes.status, 200);
  eq('body.model 是用户要的那个（没被改写成休眠模型）', seenBodies[0]?.model, OTHER_ID);

  console.log('[6] 全 unloaded + local-auto：仍然 503（无法猜目标）');
  modelState = 'unloaded';
  // 强制刷新探测：detectTtlMs 有 1.5 s 缓存，直接改假上游状态会被缓存挡住。
  // （这不影响结论 —— 缓存里的 sleeping 仍然是"可用"，所以 [6] 必须真的重探。）
  await (await fetch(`${BASE}/shim/probe`)).json();
  const downRes = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'local-auto', messages: [{ role: 'user', content: 'hi' }] }),
  });
  eq('HTTP 503', downRes.status, 503);
  const downBody = await downRes.json();
  check('503 里有可读的原因码', String(downBody?.error?.code ?? downBody?.code ?? '') !== '',
    JSON.stringify(downBody));

  console.log('[7] loaded 恢复后 local-auto 回到原行为');
  modelState = 'loaded';
  await (await fetch(`${BASE}/shim/probe`)).json();
  const loadedStatus = await (await fetch(`${BASE}/shim/status`)).json();
  eq('activeState = loaded', loadedStatus.activeState, 'loaded');
  eq('loaded 有值', loadedStatus.loaded?.id, SLEEPING_ID);
} finally {
  dispose?.();
  await close(upstream);
}

console.log();
if (failures > 0) {
  console.log(`FAILED ${failures}/${checks}`);
  process.exitCode = 1;
} else {
  console.log(`休眠回归：${checks}/${checks} 通过`);
  process.exitCode = 0;
}
