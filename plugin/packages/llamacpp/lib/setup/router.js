/**
 * Managed Router start and the one-shot inference smoke test (T15).
 *
 * The public payload has no `models-config.bat` (that file is generated
 * ROUTER preset host-side in the private deployment); on an empty machine the
 * wizard starts `llama-server.exe --models-preset models-config.ini` itself so
 * the user never has to hand-edit a script. The PID is recorded in userData so
 * a later stop can find it; stopping itself reuses the verified port-owner
 * path in lib/procs.js (process name + exe path + --port must all match).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { httpGetJson, tcpProbe } from '../probe.js';
import { setupError } from './install-llamacpp.js';
import { killProcessTree } from './build.js';
import { L } from '../msg.js';

export function resolveManagedIniPath(launcherRoot) {
  const overridesPath = path.join(launcherRoot, 'launcher', 'preset-overrides.json');
  try {
    const overrides = JSON.parse(fs.readFileSync(overridesPath, 'utf8'));
    if (typeof overrides.ini_path === 'string' && overrides.ini_path.trim()) return overrides.ini_path.trim();
  } catch { /* fall through */ }
  return path.join(launcherRoot, 'models', 'models-config.ini');
}

function readRouterRecord(userDataDir) {
  if (!userDataDir) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(userDataDir, 'router.json'), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Poll `/health` until llama.cpp answers ok.
 * @param {{ baseUrl: string, timeoutMs?: number, intervalMs?: number, getJson?: Function, signal?: AbortSignal }} options
 */
export async function waitForHealth(options) {
  const { baseUrl, timeoutMs = 20000, intervalMs = 400, getJson = httpGetJson, signal } = options;
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  let last = null;
  for (;;) {
    if (signal?.aborted) return { ok: false, aborted: true };
    const probe = await getJson(`${baseUrl}/health`, { timeoutMs: 1500 });
    last = probe;
    if (probe.ok && probe.json && (probe.json.status === undefined || probe.json.status === 'ok')) {
      return { ok: true, status: probe.status };
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return { ok: false, error: last?.json?.error?.message || last?.error || 'timeout' };
}

/**
 * @param {{
 *   launcherRoot: string, port: number, host?: string, iniPath?: string, userDataDir?: string,
 *   timeoutMs?: number, signal?: AbortSignal,
 * }} options
 * @param {{ spawnImpl?: Function, probePort?: Function, waitHealth?: Function, killTree?: Function }} [deps]
 */
export async function startManagedRouter(options, deps = {}) {
  const {
    launcherRoot, port, host = '127.0.0.1', iniPath, userDataDir,
    timeoutMs = 20000, signal,
  } = options;
  const spawnImpl = deps.spawnImpl || spawn;
  const probePort = deps.probePort || tcpProbe;
  const waitHealth = deps.waitHealth || waitForHealth;
  const killTree = deps.killTree || killProcessTree;

  if (!launcherRoot) return { ok: false, code: 'launcher_root_missing', error: L("没有配置部署目录") };
  const portNumber = Math.trunc(Number(port));
  if (!(portNumber > 0 && portNumber < 65536)) return { ok: false, code: 'bad_port', error: L("端口无效：{0}", [port]) };
  const exe = path.join(launcherRoot, 'llama-server.exe');
  if (!fs.existsSync(exe)) {
    return {
      ok: false, code: 'binary_missing', error: L("找不到 llama-server.exe：{0}", [exe]),
      hint: L("先完成「安装 llama.cpp」（预编译下载或源码构建）。"),
    };
  }
  const ini = iniPath ? path.resolve(iniPath) : resolveManagedIniPath(launcherRoot);
  if (!ini || !fs.existsSync(ini)) {
    return {
      ok: false, code: 'ini_missing', error: L("找不到 Router 配置文件：{0}", [ini]),
      hint: L("先导入模型并让生成器写出 models-config.ini（参数视图「应用更新」，或 llama-hub --accept-new --yes）。"),
    };
  }
  if (signal?.aborted) return { ok: false, code: 'cancelled', error: L("已取消") };

  let occupied;
  try { occupied = await probePort(portNumber, { timeoutMs: 500 }); } catch (error) { occupied = { listening: false, error: String(error?.message ?? error) }; }
  if (occupied.listening) {
    return {
      ok: false, code: 'port_busy', port: portNumber,
      error: L("端口 {0} 已被占用", [portNumber]),
      hint: L("如果它是本插件启动的 Router，可直接复用或先停止；否则关闭占用程序或换端口。"),
    };
  }

  let child;
  try {
    child = spawnImpl(exe, ['--models-preset', ini, '--host', host, '--port', String(portNumber)], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
  } catch (error) {
    return { ok: false, code: 'spawn_failed', error: L("启动 llama-server.exe 失败：{0}", [String(error?.message ?? error)]) };
  }
  child.unref?.();
  const pid = child.pid ?? null;

  const hostForUrl = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const baseUrl = `http://${hostForUrl}:${portNumber}`;
  const health = await waitHealth({ baseUrl, timeoutMs, signal });
  if (!health.ok) {
    if (pid) { try { killTree(pid); } catch { /* gone */ } }
    if (health.aborted || signal?.aborted) return { ok: false, code: 'cancelled', error: L("启动已取消") };
    return {
      ok: false, code: 'router_unhealthy', pid, baseUrl,
      error: L("Router 启动后 /health 未就绪：{0}", [health.error || 'timeout']),
      hint: L("模型文件可能损坏、显存不足或端口被中途占用；检查模型与显存后重试。"),
    };
  }

  const record = { pid, port: portNumber, host, iniPath: ini, baseUrl, startedAt: new Date().toISOString() };
  if (userDataDir) {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.writeFileSync(path.join(userDataDir, 'router.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    } catch { /* the router is running; persistence is best effort */ }
  }
  return { ok: true, ...record, health };
}

/**
 * Ask the router to load the model and run one short chat completion.
 * @param {{
 *   routerBase: string, model?: string, apiKey?: string, timeoutMs?: number,
 *   fetchImpl?: Function, prompt?: string,
 * }} options
 */
export async function runInferenceSmoke(options) {
  const {
    routerBase, model, apiKey, timeoutMs = 120000, fetchImpl = fetch,
    prompt = 'Reply with the single word: OK',
  } = options;
  const base = String(routerBase || '').replace(/\/+$/, '');
  if (!base) return { ok: false, code: 'bad_request', error: L("缺少 routerBase") };
  if (typeof fetchImpl !== 'function') return { ok: false, code: 'bad_request', error: 'fetch is unavailable' };
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const started = Date.now();
  const request = async (url, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      let json = null;
      try { json = await response.json(); } catch { /* not json */ }
      return { response, json };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let modelId = model;
    if (!modelId) {
      const list = await request(`${base}/v1/models`, { method: 'GET' });
      if (!list.response.ok) {
        return { ok: false, code: 'router_unreachable', error: L("GET /v1/models 返回 HTTP {0}", [list.response.status]), elapsedMs: Date.now() - started };
      }
      modelId = list.json?.data?.[0]?.id || null;
      if (!modelId) return { ok: false, code: 'no_model', error: L("Router 没有配置任何模型"), elapsedMs: Date.now() - started };
    } else {
      const load = await request(`${base}/models/load`, { method: 'POST', headers, body: JSON.stringify({ model: modelId }) });
      if (!load.response.ok && load.response.status !== 400) {
        return {
          ok: false, code: 'model_load_failed',
          error: L("加载模型失败（HTTP {0}）：{1}", [load.response.status, load.json?.error?.message || JSON.stringify(load.json || {}).slice(0, 200)]),
          elapsedMs: Date.now() - started,
        };
      }
    }
    const completion = await request(`${base}/v1/chat/completions`, {
      method: 'POST', headers,
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 8,
        temperature: 0,
      }),
    });
    if (!completion.response.ok) {
      return {
        ok: false, code: 'inference_failed',
        error: L("推理请求失败（HTTP {0}）：{1}", [completion.response.status, completion.json?.error?.message || JSON.stringify(completion.json || {}).slice(0, 200)]),
        elapsedMs: Date.now() - started,
      };
    }
    const reply = String(completion.json?.choices?.[0]?.message?.content ?? '').trim();
    if (!reply) return { ok: false, code: 'inference_failed', error: L("模型返回了空内容"), elapsedMs: Date.now() - started };
    return {
      ok: true,
      model: modelId,
      reply,
      usage: completion.json?.usage ?? null,
      timings: completion.json?.timings ?? null,
      elapsedMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ok: false, code: 'router_unreachable',
      error: L("无法连接 Router（{0}）：{1}", [base, String(error?.message ?? error)]),
      hint: L("确认 Router 已启动（端口与 routerBase 一致）。"),
      elapsedMs: Date.now() - started,
    };
  }
}

export { readRouterRecord };
export { setupError };
