/**
 * Router（llama-server router 模式）模型管理：列表 / 加载 / 卸载 / 唤醒。
 *
 * 依据（本机实测，llama.cpp b12843；与上游 tools/server/server-models.cpp 逐条对齐）：
 *
 *   GET  /v1/models        （也接受 /models）→ { data: [ { id, aliases, status } ] }
 *     status = { value, args, preset?, exit_code?, failed? }
 *       value ∈ downloading | incomplete | downloaded | unloaded | loading | loaded | sleeping
 *       failed=true + exit_code=n 只在 is_failed()（= unloaded && exit_code != 0）时出现
 *   POST /models/load      { model }   → { success: true }
 *   POST /models/unload    { model }   → { success: true }
 *
 * ⚠️ `sleeping` 不是 `unloaded`（2026-12-01 修）：
 *   `--sleep-idle-seconds` 到点后子实例**仍在跑、权重已释放**，状态是 `sleeping`。
 *   上游 `server-models.h::is_running()` 把 SLEEPING 算 running，所以
 *   `POST /models/load` 对它必然回 400 "model is already running" —— 这不是故障，
 *   是「模型已经驻留」。想让它变 loaded，正确做法是**让一条真实推理请求穿过 router**
 *   （`ensure_model_ready()` 对 SLEEPING 直接返回，注释原文：child is sleeping but
 *   still running; new request will wake it up），见 `wakeRouterModel()`。
 *
 *   错误体形状（上游 res_err）：HTTP status = error.code，body =
 *     { error: { code, message, type } }
 *   ⇒ 只把 `HTTP 400` 抛给用户等于丢掉唯一有用的信息，必须带出 `error.message`。
 *
 * Router 以 `--models-max 1` 运行：加载新模型 = 自动换出旧模型（实测 A loaded →
 * load B → 最终只有 B loaded）。所以"切换模型"就是一次 load，不需要重启进程/端口。
 *
 * 纪律：
 *   - API key 只在内存里用，**绝不进入返回值/日志/错误串**；返回体统一过 redactDeep。
 *   - 只允许 http: + 配置里的 routerBase（不接受请求参数当 URL）。
 */

import http from 'node:http';
import { redactDeep } from './redact.js';
import { L } from './msg.js';

const LIST_TIMEOUT_MS = 6000;
const ACTION_TIMEOUT_MS = 20000;
/** 唤醒 = 真跑一次前向：实测 ≈24 s，留足余量（不许比模型加载还短）。 */
const WAKE_TIMEOUT_MS = 120000;
const MAX_ARGS = 80;
const MAX_UPSTREAM_MESSAGE = 300;

/**
 * 发一个 JSON 请求（仅 http、仅配置内 base）。
 * @returns {Promise<{ ok: boolean, status: number, json: any, text: string,
 *                     error?: string, upstreamMessage?: string|null, upstreamType?: string|null }>}
 */
function requestJson(base, method, pathname, { key, body, timeoutMs }) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(pathname, base.replace(/\/+$/, '') + '/');
    } catch (error) {
      resolve({ ok: false, status: 0, json: null, text: '', error: L("URL 非法：{0}{1}", [base, pathname]) });
      return;
    }
    if (target.protocol !== 'http:') {
      resolve({ ok: false, status: 0, json: null, text: '', error: L("只允许 http: 端点（收到 {0}）", [target.protocol]) });
      return;
    }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = { accept: 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    if (payload) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = payload.length;
    }
    const request = http.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || 80,
      path: `${target.pathname}${target.search}`,
      method,
      headers,
      timeout: Math.max(1000, Math.trunc(timeoutMs)),
    }, (response) => {
      let raw = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { if (raw.length < 512 * 1024) raw += chunk; });
      response.on('end', () => {
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
        const status = response.statusCode ?? 0;
        const ok = status >= 200 && status < 300;
        // 上游错误体是 { error: { code, message, type } }。把 message 带出来，
        // 否则面板只能显示 "HTTP 400"，完全无法区分 "already running" / "not found"。
        const upstream = ok ? { message: null, type: null } : readUpstreamError(json);
        resolve({
          ok,
          status,
          json,
          text: raw.slice(0, 4096),
          error: ok ? undefined : (status === 401 ? L("鉴权失败（router API key 不对）") : `HTTP ${status}`),
          upstreamMessage: upstream.message,
          upstreamType: upstream.type,
        });
      });
    });
    request.on('timeout', () => request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    request.on('error', (error) => {
      resolve({ ok: false, status: 0, json: null, text: '', error: String(error?.code ?? error?.message ?? error) });
    });
    if (payload) request.write(payload);
    request.end();
  });
}

/** 从上游错误体里取出 message/type（长度截断，永不回显 key）。 */
function readUpstreamError(json) {
  const raw = json && typeof json === 'object' ? json.error : null;
  if (raw && typeof raw === 'object') {
    const message = typeof raw.message === 'string' ? raw.message.trim().slice(0, MAX_UPSTREAM_MESSAGE) : '';
    const type = typeof raw.type === 'string' ? raw.type : null;
    return { message: message || null, type };
  }
  if (typeof raw === 'string' && raw.trim()) {
    return { message: raw.trim().slice(0, MAX_UPSTREAM_MESSAGE), type: null };
  }
  return { message: null, type: null };
}

/** 把上游的 "model is already running" 识别成幂等成功（不是故障）。 */
function isAlreadyRunning(response) {
  return response.status === 400 && /already running/i.test(response.upstreamMessage || '');
}

/** 把上游的 "model is not running" 识别成幂等成功（卸载时）。 */
function isNotRunning(response) {
  return response.status === 400 && /\bis not running\b/i.test(response.upstreamMessage || '');
}

/**
 * 把一次失败的管理动作归类成面板能渲染的 code。
 * 注意上游有**两种** not found：
 *   - /models/load|unload 用 ERROR_TYPE_NOT_FOUND → 404 "model is not found"
 *   - 推理请求用 ERROR_TYPE_INVALID_REQUEST → 400 "model 'X' not found"
 * 两种都归到 model_not_found。
 */
function classifyFailure(response, extra = {}) {
  const message = response.upstreamMessage || null;
  const base = { model: extra.model, status: response.status, upstreamMessage: message, ...extra };
  const lower = (message || '').toLowerCase();
  if (response.status === 0) {
    return { ...base, ok: false, code: 'router_unreachable', error: response.error || L("连接不上 router"), hint: L("确认 8082 的 models-config.bat 正在运行。") };
  }
  if (response.status === 401 || response.status === 403) {
    return { ...base, ok: false, code: 'auth_failed', error: response.error || `HTTP ${response.status}`, hint: L("router 开了 --api-key：检查 DSH credentials 里的 key。") };
  }
  if (response.status === 404 || /not found/i.test(lower)) {
    return { ...base, ok: false, code: 'model_not_found', error: message || L("router 不认识这个模型"), hint: L("模型 id 必须与 models-config.ini 的 preset 名或某个 alias 完全一致。") };
  }
  if (response.status >= 500) {
    return { ...base, ok: false, code: 'router_error', error: message || `HTTP ${response.status}` };
  }
  return { ...base, ok: false, code: 'router_rejected', error: message || `HTTP ${response.status}` };
}

function normalizeModel(item) {
  const status = item && typeof item.status === 'object' && item.status ? item.status : {};
  const rawValue = typeof status.value === 'string' ? status.value.trim().toLowerCase() : '';
  const value = rawValue || 'unknown';
  const args = Array.isArray(status.args) ? status.args.slice(0, MAX_ARGS).map(String) : [];
  const loaded = value === 'loaded';
  const loading = value === 'loading';
  const sleeping = value === 'sleeping';
  const downloading = value === 'downloading';
  const incomplete = value === 'incomplete';
  // `failed` 不是 status.value 的取值：上游只在 is_failed()（unloaded && exit_code != 0）
  // 时才额外下发 status.failed / status.exit_code。
  const failed = status.failed === true;
  const exitCode = status.exit_code === undefined || status.exit_code === null
    ? null
    : Number(status.exit_code);
  // 上游 is_running() = loaded | loading | sleeping。sleeping 也算 running。
  const running = loaded || loading || sleeping;
  return {
    id: String(item?.id ?? ''),
    aliases: Array.isArray(item?.aliases) ? item.aliases.slice(0, 8).map(String) : [],
    status: value,
    statusValue: value,
    loaded,
    loading,
    sleeping,
    downloading,
    incomplete,
    failed,
    exitCode: Number.isFinite(exitCode) ? exitCode : null,
    running,
    // 能调 /models/load：没在跑、也不是正在下载。downloaded（已下好没跑）也算。
    canLoad: !running && !downloading,
    // 能调 /models/unload：上游允许 running（含 sleeping）与 downloading。
    canUnload: running || downloading,
    args: redactDeep(args),
  };
}

/** 统一错误返回（永不回显 key）。 */
function failure(error, extra = {}) {
  return { ok: false, error: String(error), ...extra };
}

function redactRouterResult(value, key, maskKeys = false) {
  const cleaned = redactDeep(value);
  if (typeof key !== 'string' || !key) return cleaned;
  const hideKey = (item) => {
    if (typeof item === 'string') return item.split(key).join('[redacted]');
    if (Array.isArray(item)) return item.map(hideKey);
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([name, child]) => [
        maskKeys ? name.split(key).join('[redacted]') : name,
        hideKey(child),
      ]));
    }
    return item;
  };
  return hideKey(cleaned);
}

/**
 * GET /v1/models → 归一化列表。
 * @param {object} cfg 规范化配置
 * @param {string} key router API key（可为空：本机若没配 --api-key 也能列）
 * @param {string} keySource 'service'|'env'|'config'|'none'
 */
export async function listRouterModels(cfg, key, keySource) {
  const response = await requestJson(cfg.routerBase, 'GET', '/v1/models', { key, timeoutMs: LIST_TIMEOUT_MS });
  if (!response.ok) {
    return redactRouterResult(failure(response.error || L("读不到 router 模型列表"), {
      code: response.status === 401 ? 'auth_failed' : 'router_unreachable',
      status: response.status,
      upstreamMessage: response.upstreamMessage ?? null,
      hint: response.status === 401
        ? L("router 开了 --api-key：插件需要从 credentials 服务或 routerApiKeyEnv 拿到 key（不会展示它的值）。")
        : L("确认 8082 的 models-config.bat 正在运行。"),
    }), key);
  }
  const list = Array.isArray(response.json?.data) ? response.json.data
    : Array.isArray(response.json?.models) ? response.json.models
      : Array.isArray(response.json) ? response.json : [];
  const models = list.map(normalizeModel).filter((item) => item.id);
  const loadedModel = models.find((item) => item.loaded) || null;
  const sleepingModel = models.find((item) => item.sleeping) || null;
  // active = 真正会服务下一条请求的模型：loaded 优先，否则 sleeping（会被请求唤醒）。
  // 这是面板与工具判断「有没有模型可用」的唯一正确口径 —— 别只看 loadedId。
  const activeModel = loadedModel || sleepingModel || null;
  const activeState = loadedModel ? 'loaded' : sleepingModel ? 'sleeping' : null;
  return redactRouterResult({
    ok: true,
    generatedAt: new Date().toISOString(),
    base: cfg.routerBase,
    keySource: keySource || 'none',
    loadedId: loadedModel ? loadedModel.id : null,
    sleepingId: sleepingModel ? sleepingModel.id : null,
    activeId: activeModel ? activeModel.id : null,
    activeState,
    loadingId: (models.find((item) => item.loading) || {}).id || null,
    models,
  }, key);
}

/**
 * POST /models/load → 开始加载（异步；调用后需轮询列表看 loading/loaded）。
 *
 * 幂等：模型处于 loaded / sleeping（上游 is_running() 含 SLEEPING）时，上游会回
 * 400 "model is already running"。那不是失败，是「已经驻留」—— 返回 ok:true +
 * alreadyRunning:true，让面板说人话，而不是把一条正常状态渲染成红色「加载失败」。
 *
 * @param {object} cfg
 * @param {string} key
 * @param {string} model
 */
export async function loadRouterModel(cfg, key, model) {
  const id = String(model || '').trim();
  if (!id) return { ok: false, code: 'model_required', error: L("缺少 model（模型 id）。") };
  const response = await requestJson(cfg.routerBase, 'POST', '/models/load', { key, body: { model: id }, timeoutMs: ACTION_TIMEOUT_MS });
  if (!response.ok) {
    if (isAlreadyRunning(response)) {
      return redactRouterResult({
        ok: true,
        model: id,
        alreadyRunning: true,
        state: 'loaded-or-sleeping',
        accepted: false,
        hint: L("模型已经驻留（可能在睡眠中），不需要再加载。睡眠中的模型会在下一条真实请求到达时自动唤醒（首字约 +24 s）。"),
        upstreamMessage: response.upstreamMessage,
      }, key);
    }
    return redactRouterResult(classifyFailure(response, { model: id }), key);
  }
  const success = response.json?.success !== false;
  return redactRouterResult({
    ok: success,
    model: id,
    accepted: true,
    hint: success ? L("已提交加载（异步）：router 会先卸载旧模型（--models-max 1），随后 loading → loaded。") : L("router 拒绝加载。"),
    raw: redactRouterResult(response.json ?? null, key, true),
  }, key);
}

/**
 * POST /models/unload → 卸载模型。
 * 幂等：已经卸载时上游回 400 "model is not running" → ok:true + alreadyUnloaded。
 * @param {object} cfg
 * @param {string} key
 * @param {string} model
 */
export async function unloadRouterModel(cfg, key, model) {
  const id = String(model || '').trim();
  if (!id) return { ok: false, code: 'model_required', error: L("缺少 model（模型 id）。") };
  const response = await requestJson(cfg.routerBase, 'POST', '/models/unload', { key, body: { model: id }, timeoutMs: ACTION_TIMEOUT_MS });
  if (!response.ok) {
    if (isNotRunning(response)) {
      return redactRouterResult({
        ok: true, model: id, alreadyUnloaded: true,
        hint: L("这个模型本来就没有在跑（未加载或已卸载）。"),
        upstreamMessage: response.upstreamMessage,
      }, key);
    }
    return redactRouterResult(classifyFailure(response, { model: id }), key);
  }
  return redactRouterResult({ ok: response.json?.success !== false, model: id, hint: L("已卸载：端口 8082 仍在，只是没有 loaded 模型。") }, key);
}

/**
 * 唤醒一个 sleeping 的模型。
 *
 * 原理（上游 server-models.cpp）：`ensure_model_ready()` 遇到 SLEEPING 直接返回，
 * 注释是 "child is sleeping but still running; new request will wake it up"；
 * `server-queue.cpp` 里队列空闲超时进入 sleeping，收到新任务就 `exiting sleeping state`。
 * 所以唤醒 = **发一条最小推理请求**，不是调 /models/load（那条会被 400
 * "model is already running" 挡住，因为 is_running() 含 SLEEPING）。
 *
 * 边界：
 *   - 只发 1 个 token（max_tokens:1），不记录 prompt/响应正文，只记耗时与结果。
 *   - 超时 120 s（实测唤醒 ≈24 s）。
 *   - 如果模型其实是 unloaded，router 会顺带 autoload（models_autoload 默认 true）——
 *     这仍然符合用户意图（"我要用它"），所以不额外拦。
 *
 * @returns {Promise<{ok: boolean, model: string, elapsedMs: number, woke?: boolean,
 *                    code?: string, error?: string, usage?: object|null, hint?: string}>}
 */
export async function wakeRouterModel(cfg, key, model) {
  const id = String(model || '').trim();
  if (!id) return { ok: false, code: 'model_required', error: L("缺少 model（模型 id）。") };
  const started = Date.now();
  // content 不能是空串：多数 chat template 会拒（400 "empty content"）。
  // 用单个字符把 prompt token 压到最小；输出限制 1 token。
  const response = await requestJson(cfg.routerBase, 'POST', '/v1/chat/completions', {
    key,
    body: {
      model: id,
      messages: [{ role: 'user', content: '.' }],
      max_tokens: 1,
      stream: false,
      temperature: 0,
    },
    timeoutMs: WAKE_TIMEOUT_MS,
  });
  const elapsedMs = Date.now() - started;
  if (!response.ok) {
    const classified = classifyFailure(response, { model: id });
    return redactRouterResult({ ...classified, elapsedMs }, key);
  }
  // 只取 usage 的数字，不碰任何正文。
  const usage = response.json?.usage && typeof response.json.usage === 'object'
    ? {
      promptTokens: Number(response.json.usage.prompt_tokens) || 0,
      completionTokens: Number(response.json.usage.completion_tokens) || 0,
    }
    : null;
  return redactRouterResult({
    ok: true,
    model: id,
    elapsedMs,
    woke: true,
    usage,
    hint: L("已发送唤醒请求（耗时 {0} s）：模型现在应当已从 sleeping 转为 loaded。", [Math.round(elapsedMs / 100) / 10]),
  }, key);
}

/** router 健康快查（不需要 key）。 */
export async function routerHealth(cfg) {
  const response = await requestJson(cfg.routerBase, 'GET', '/health', { key: '', timeoutMs: 2500 });
  return { ok: response.ok && response.json?.status === 'ok', status: response.status, error: response.error };
}
