/** DSH loopback proxy that follows the router's loaded or sleeping model. */

import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline, Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/** Cordis 插件名（loader 诊断用）。 */
export const name = 'local-llm-shim';

/**
 * 无硬依赖：本行不消费任何 service，也不会因为 deployment 没挂 settings/credentials
 * 而不进激活状态。凭据通过 `ctx.get('credentials')` 软取；服务可能晚于本插件激活，
 * 启动窗口内由 `awaitCredentialsService` 等待（见文件头「启动竞态」）。
 */
export const inject = [];

/* ────────────────────────────── 配置 ────────────────────────────── */

const DEFAULTS = Object.freeze({
  upstreamBaseURL: 'http://127.0.0.1:8082/v1',
  apiKeyEnv: 'LOCAL_LLM_8082_API_KEY',
  host: '127.0.0.1',
  port: 8090,
  detectTtlMs: 1500,
  timeoutMs: 1800000,
  probeTimeoutMs: 8000,
  credentialWaitMs: 10000,
  maxBodyBytes: 64 * 1024 * 1024,
  policy: 'stick',
  autoAliases: ['local-auto', 'local', 'auto'],
  prefer: [],
  fallbackContextWindow: 32768,
});

const MAX_CREDENTIAL_WAIT_MS = 60000;
const CREDENTIAL_POLL_MS = 100;

function str(value, fallback) {
  const s = typeof value === 'string' ? value.trim() : '';
  return s === '' ? fallback : s;
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** 0 合法（表示关闭）；超过 max 时夹到 max，避免误配成「等几个小时」。 */
function nonNegativeInt(value, fallback, max) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) return fallback;
  return Math.min(n, max);
}

function strList(value, fallback) {
  if (!Array.isArray(value)) return fallback;
  const out = value.filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
  return out.length > 0 ? out : fallback;
}

export function resolveConfig(config = {}) {
  const policy = str(config.policy, DEFAULTS.policy);
  const requestedHost = str(config.host, DEFAULTS.host);
  const host = requestedHost.toLowerCase() === 'localhost' ? '127.0.0.1' : requestedHost;
  if (!['127.0.0.1', '::1'].includes(host)) {
    throw new Error('shim host must be a loopback address');
  }
  const upstreamBaseURL = str(config.upstreamBaseURL, DEFAULTS.upstreamBaseURL).replace(/\/+$/, '');
  let upstream;
  try {
    upstream = new URL(upstreamBaseURL);
  } catch {
    throw new Error('invalid upstream URL');
  }
  if (!['http:', 'https:'].includes(upstream.protocol) || upstream.username || upstream.password
    || upstream.search || upstream.hash) {
    throw new Error('upstream URL must be HTTP(S) without credentials, query, or fragment');
  }
  return {
    upstreamBaseURL,
    apiKeyEnv: str(config.apiKeyEnv, DEFAULTS.apiKeyEnv),
    host,
    port: positiveInt(config.port, DEFAULTS.port),
    detectTtlMs: positiveInt(config.detectTtlMs, DEFAULTS.detectTtlMs),
    timeoutMs: positiveInt(config.timeoutMs, DEFAULTS.timeoutMs),
    probeTimeoutMs: positiveInt(config.probeTimeoutMs, DEFAULTS.probeTimeoutMs),
    credentialWaitMs: nonNegativeInt(config.credentialWaitMs, DEFAULTS.credentialWaitMs, MAX_CREDENTIAL_WAIT_MS),
    maxBodyBytes: positiveInt(config.maxBodyBytes, DEFAULTS.maxBodyBytes),
    policy: ['strict', 'adaptive'].includes(policy) ? policy : 'stick',
    autoAliases: strList(config.autoAliases, [...DEFAULTS.autoAliases]),
    prefer: strList(config.prefer, [...DEFAULTS.prefer]),
    fallbackContextWindow: positiveInt(config.fallbackContextWindow, DEFAULTS.fallbackContextWindow),
  };
}

/* ─────────────────────── 纯函数（导出便于单测） ─────────────────────── */

/**
 * 从一个上游模型条目里读出**真正生效**的上下文窗口（token）。
 *
 * ⚠️ 关键教训（2026-11-20 实测）：llama.cpp router 的 `context_length` 是
 * **模型的训练上限**（`n_ctx_train`，例：262144），而真正生效的是启动参数
 * `--ctx-size` / `meta.n_ctx`（例：141312）。先取 `context_length` 会把窗口
 * 高估 1.8 倍，而高估正是这个特性要修的病。所以可信度顺序为：
 *   meta.n_ctx → status.args(--ctx-size/-c) → context_window → context
 *   → context_length / meta.n_ctx_train（仅当上面都没有时的兜底推断）
 *
 * @param {any} model - `/v1/models` 的一项。
 * @returns {number|undefined} 正整数，或 undefined 表示读不到。
 */
export function capacityOf(model) {
  if (model === null || typeof model !== 'object') return undefined;
  // 1) 实际加载的窗口
  const effective = [model.meta?.n_ctx];
  for (const value of effective) {
    if (isCapacity(value)) return value;
  }
  // 2) 启动参数里的 --ctx-size / -c
  const fromArgs = capacityFromArgs(model.status?.args);
  if (fromArgs !== undefined) return fromArgs;
  // 3) 网关扩展字段
  for (const value of [model.context_window, model.context]) {
    if (isCapacity(value)) return value;
  }
  // 4) 训练上限：只能当上限猜测，且必须如实标注来源不可靠
  for (const value of [model.context_length, model.meta?.n_ctx_train]) {
    if (isCapacity(value)) return value;
  }
  return undefined;
}

/** 正整数字段判定。 */
function isCapacity(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** 从启动参数里读 `--ctx-size 65536` / `--ctx-size=65536` / `-c 65536`。 */
function capacityFromArgs(args) {
  if (!Array.isArray(args)) return undefined;
  for (let i = 0; i < args.length; i += 1) {
    const flag = String(args[i]);
    if (!flag.startsWith('--ctx-size') && flag !== '-c') continue;
    const raw = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1) : args[i + 1];
    const parsed = Number(raw);
    if (isCapacity(parsed)) return parsed;
  }
  return undefined;
}

/**
 * 判断 `capacityOf` 的读数是否来自"实际加载"而非训练上限。
 * `/shim/context` 用它标 `source`：`upstream` 才是可直接采用的实测值。
 * @param {any} model
 * @returns {'effective'|'training-limit'|'none'}
 */
export function capacityKind(model) {
  if (model === null || typeof model !== 'object') return 'none';
  if (isCapacity(model.meta?.n_ctx) || capacityFromArgs(model.status?.args) !== undefined) return 'effective';
  if (isCapacity(model.context_window) || isCapacity(model.context)) return 'effective';
  if (isCapacity(model.context_length) || isCapacity(model.meta?.n_ctx_train)) return 'training-limit';
  return 'none';
}

/**
 * 从上游 `/v1/models` 载荷里解析出「已加载」「休眠中」与「全部候选」。
 *
 * llama.cpp router 的每项形如：
 *   { id, aliases: [...], status: { value: "loaded" | "sleeping" | "unloaded", args: [...] }, ... }
 * `status.value` 是本方案唯一的权威判据 —— 不要用 `object`、`owned_by`
 * 或"第一个元素"去猜。
 *
 * ⚠️ `sleeping` 必须单独收：它是「进程还在、权重已释放」，下一条请求会把它唤醒。
 * 把它当 unloaded 会让「有模型可用」变成「503 全线不可用」。
 *
 * @param {any} payload
 * @returns {{loaded: any[], sleeping: any[], all: any[]}}
 */
export function parseModels(payload) {
  const data = Array.isArray(payload?.data) ? payload.data : [];
  const all = data.filter((m) => m !== null && typeof m === 'object' && typeof m.id === 'string');
  const statusOf = (m) => String(m?.status?.value ?? '').toLowerCase();
  const loaded = all.filter((m) => statusOf(m) === 'loaded');
  const sleeping = all.filter((m) => statusOf(m) === 'sleeping');
  return { loaded, sleeping, all };
}

/** 按 prefer 子串优先级排序候选项；无命中者保持原序并排在后面。 */
export function rankCandidates(candidates, prefer) {
  const needles = Array.isArray(prefer) ? prefer : [];
  const scored = candidates.map((model, index) => {
    const rank = needles.findIndex((needle) => String(model.id).includes(needle));
    return { model, index, rank: rank === -1 ? Number.MAX_SAFE_INTEGER : rank };
  });
  scored.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));
  return scored.map((s) => s.model);
}

/** 某个请求 model 是否命中该模型（id 或任一 alias）。 */
export function matchesModel(requested, model) {
  if (typeof requested !== 'string' || requested === '') return false;
  if (requested === model.id) return true;
  const aliases = Array.isArray(model.aliases) ? model.aliases : [];
  return aliases.some((alias) => alias === requested);
}

/**
 * 决定这次请求该转发给哪个 model。纯函数，便于单测。
 *
 * @param {string|undefined} requested 请求体里的 model 字段
 * @param {{loaded: any|null, sleeping?: any[], all: any[], error: string|null}} probe 探测结果
 * @param {{autoAliases: string[], prefer: string[], policy: string}} config
 * @returns {{model: string|null, mode: string, note: string}}
 */
export function decideRoute(requested, probe, config) {
  const want = typeof requested === 'string' ? requested.trim() : '';
  const isAuto = want === '' || config.autoAliases.includes(want);

  // sleeping 可以是数组（detect 的正常形状），也容忍单个对象（手工调用）。
  const sleepingRaw = probe?.sleeping;
  const sleepingList = Array.isArray(sleepingRaw) ? sleepingRaw : (sleepingRaw ? [sleepingRaw] : []);

  const loaded = probe?.loaded ?? null;
  const bestSleeping = sleepingList.length > 0 ? (rankCandidates(sleepingList, config.prefer)[0] ?? null) : null;
  // active = 真正会服务请求的那个：loaded 优先，否则休眠中的那个（下一条请求会唤醒它）。
  const active = loaded ?? bestSleeping;
  const activeState = loaded ? 'loaded' : (bestSleeping ? 'sleeping' : null);

  // 探测本身失败（上游不可达 / 鉴权失败）：一律 503 并如实给出原因。
  // 不"猜着转发"—— 那样调用方只会收到一个更难懂的连接错误。
  if (probe?.error) {
    return { model: null, mode: 'no-loaded-model', note: `上游探测失败：${probe.error}` };
  }

  // ── 自动别名 / 省略 model：跟随 active ──────────────────────────────
  if (isAuto) {
    if (active === null) {
      return {
        model: null,
        mode: 'no-loaded-model',
        note: '上游 /v1/models 里既没有 loaded 也没有 sleeping 模型（router 未加载模型？）',
      };
    }
    const activeId = active.id;
    if (activeState === 'loaded') {
      return {
        model: activeId,
        mode: want === '' ? 'auto-empty' : 'auto-alias',
        note: `跟随当前已加载模型 ${activeId}`,
      };
    }
    return {
      model: activeId,
      mode: 'auto-wake-sleeping',
      note: `当前只有休眠模型 ${activeId}：透传给它，由 router 唤醒（首字约 +24 s）`,
    };
  }

  // ── 显式请求的就是 active 本身：原样转发 ────────────────────────────
  if (active !== null && matchesModel(want, active)) {
    return activeState === 'loaded'
      ? { model: active.id, mode: 'as-is-loaded', note: `请求的 ${want} 即当前已加载模型` }
      : { model: active.id, mode: 'as-is-sleeping', note: `请求的 ${want} 当前休眠（权重已释放）：这条请求本身会唤醒它` };
  }

  // ── 显式请求的是别的模型 ────────────────────────────────────────────
  const all = Array.isArray(probe.all) ? probe.all : [];
  const target = rankCandidates(all, config.prefer).find((m) => matchesModel(want, m));
  if (target === undefined) {
    // 上游根本不认识这个 model：原样转发，让上游自己报 400，比我们伪造更诚实。
    return { model: want, mode: 'unknown-model-passthrough', note: `上游无此模型：${want}` };
  }
  if (config.policy === 'strict') {
    return { model: want, mode: 'strict-passthrough', note: `policy=strict：原样转发 ${want}` };
  }
  // 没有 loaded（只有 sleeping / 全 unloaded）时**必须**透传：改写无处可改，
  // 而且 router 自己会 ensure_model_ready + 唤醒/加载。这是「休眠后 503」的修复点。
  // 注意 activeState === null（全 unloaded）也走这条：显式指定了就交给 router 加载。
  if (config.policy === 'adaptive' || activeState !== 'loaded') {
    return {
      model: want,
      mode: 'autoload-passthrough',
      note: config.policy === 'adaptive'
        ? `policy=adaptive：原样转发 ${want}，由 router 换出/加载`
        : `当前没有 loaded 模型（${activeState === 'sleeping' ? '只有 sleeping' : '全部 unloaded'}）：原样转发 ${want}，由 router 唤醒/加载`,
    };
  }
  return {
    model: loaded.id,
    mode: 'rewritten-unloaded',
    note: `请求的 ${want} 当前未加载，改写为已加载的 ${loaded.id}（policy=stick，避免隐式卸载重载）`,
  };
}

/* ──────────── 只读 GET（探测用的小响应） ──────────── */

/**
 * @param {string} url
 * @param {Record<string,string>} headers
 * @param {number} timeoutMs
 * @returns {Promise<{status:number, text:string}>}
 */
function getText(url, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (error) {
      reject(new Error(`非法 URL: ${url}（${String(error && error.message)}）`));
      return;
    }
    const send = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(parsed, { method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
      res.on('error', reject);
    });
    const timer = setTimeout(() => req.destroy(new Error(`上游超时 ${timeoutMs}ms：${url}`)), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    req.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    req.on('close', () => clearTimeout(timer));
    req.end();
  });
}

function redactCredential(value, credential) {
  if (typeof credential !== 'string' || credential === '') return value;
  if (typeof value === 'string') return value.split(credential).join('[redacted]');
  if (Array.isArray(value)) return value.map((item) => redactCredential(item, credential));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      redactCredential(key, credential),
      redactCredential(item, credential),
    ]));
  }
  return value;
}

/* ─────────────────────────── 主插件 ─────────────────────────── */

/**
 * @param {any} ctx Cordis Context
 * @param {Record<string, unknown>} [rawConfig]
 */
export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig);
  const activatedAt = Date.now();
  /** dispose 后置位：让等待中的循环退出，且此后不再向上游发任何请求。 */
  let disposed = false;
  /** credentials 服务就绪记录；只记毫秒数，绝不记凭据内容。同一对象挂进 state.credentials。 */
  const credentialGate = { waitMs: config.credentialWaitMs, readyAfterMs: null };
  /** 进程环境里的 key（credentials 服务之外的兜底来源）。 */
  function envCredential(keyEnv) {
    if (typeof process !== 'undefined' && process.env) {
      const fromEnv = process.env[keyEnv];
      if (typeof fromEnv === 'string' && fromEnv !== '') return fromEnv;
    }
    return undefined;
  }

  /**
   * 取 `credentials` 服务。该服务的 fiber 要异步读完凭据文件才 ACTIVE，而本插件无 inject
   * 会先激活，所以「激活后 credentialWaitMs 内、且还从未见过该服务」时轮询等待；
   * 其余情形立即返回（见文件头「启动竞态」）。
   * @returns {Promise<any|undefined>}
   */
  async function awaitCredentialsService() {
    let service = ctx.get('credentials');
    if (service === undefined && credentialGate.readyAfterMs === null && config.credentialWaitMs > 0) {
      const deadline = activatedAt + config.credentialWaitMs;
      while (!disposed && service === undefined && Date.now() < deadline) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, Math.min(CREDENTIAL_POLL_MS, Math.max(1, deadline - Date.now())));
          timer.unref?.();
        });
        service = ctx.get('credentials');
      }
    }
    return service;
  }

  /**
   * 由 DSH `credentials` 服务解析凭据，并说明来源与等待时长（供首次探测留痕）。
   * **作用域在 apply 内**：模块级变量会让同一进程的两个实例互相覆盖。
   * 服务未就绪但环境变量已给 key 时直接用环境变量，不为等服务而拖慢请求。
   * @param {string} keyEnv
   * @returns {Promise<{ value: string|undefined, source: 'service'|'env'|'none', waitedMs: number }>}
   */
  async function lookupCredential(keyEnv) {
    const startedWaiting = Date.now();
    let credentials = ctx.get('credentials');
    if (credentials === undefined) {
      const early = envCredential(keyEnv);
      if (early !== undefined) return { value: early, source: 'env', waitedMs: 0 };
      credentials = await awaitCredentialsService();
    }
    const waitedMs = Date.now() - startedWaiting;
    if (credentials !== undefined) {
      credentialGate.readyAfterMs ??= Date.now() - activatedAt;
      if (typeof credentials.resolve === 'function') {
        try {
          const resolved = await credentials.resolve(keyEnv);
          const value = typeof resolved === 'string'
            ? resolved
            : (resolved !== null && typeof resolved === 'object' && typeof resolved.value === 'string'
              ? resolved.value
              : undefined);
          if (value) return { value, source: 'service', waitedMs };
        } catch {
          // 回落到进程环境
        }
      }
    }
    const fromEnv = envCredential(keyEnv);
    return fromEnv === undefined
      ? { value: undefined, source: 'none', waitedMs }
      : { value: fromEnv, source: 'env', waitedMs };
  }

  /**
   * @param {string} keyEnv
   * @returns {Promise<string|undefined>}
   */
  async function resolveCredential(keyEnv) {
    return (await lookupCredential(keyEnv)).value;
  }

  /** 运行时可观测状态：/shim/status 与日志都读它。 */
  const state = {
    startedAt: new Date().toISOString(),
    config: {
      upstreamBaseURL: config.upstreamBaseURL,
      host: config.host,
      port: config.port,
      policy: config.policy,
      detectTtlMs: config.detectTtlMs,
      autoAliases: config.autoAliases,
      prefer: config.prefer,
      apiKeyEnv: config.apiKeyEnv,
      credentialWaitMs: config.credentialWaitMs,
    },
    listening: false,
    listenError: null,
    upstreamReachable: null,
    probeError: null,
    /** 严格 loaded（向后兼容：旧消费者仍可只看这个）。 */
    loaded: null,
    /** 休眠中的模型（进程还在、权重已释放；下一条请求会唤醒）。 */
    sleeping: [],
    /** 真正会服务下一条请求的模型：loaded 优先，否则按 prefer 排第一的 sleeping。 */
    active: null,
    /** 'loaded' | 'sleeping' | null —— active 的状态。 */
    activeState: null,
    /** 当前路由策略（stick | strict | adaptive），方便诊断面直接看。 */
    policy: config.policy,
    candidates: [],
    lastDetectedAt: null,
    requests: 0,
    failedRequests: 0,
    sseStreams: 0,
    rewritten: 0,
    forwardedAsIs: 0,
    rejected: 0,
    tokens: {},
    lastDecision: null,
    /** credentials 服务就绪情况：waitMs=等待上限，readyAfterMs=激活后多久见到服务（null=还没见到）。 */
    credentials: credentialGate,
    /** 激活即做的那次探测的结果：是否带 key、key 来源、等了多久。只含布尔/毫秒/来源名，无凭据。 */
    startupProbe: null,
  };

  /* ─────────────────── 请求日志（用于定位"谁在打"） ───────────────────
   *
   * 为什么需要它：2026-10-01 排查"llama.cpp 窗口反复出现 unauthorized: Invalid API Key"
   * 时，无法确定是**哪个组件**在无凭据地探测 `/v1/models` 之类的受保护端点。
   * 记录每条进来的请求「路径 + 是否带 Authorization 头 + 返回状态」就能锁定来源。
   *
   * 安全纪律：**只记"有没有 Authorization 头"这个布尔量，绝不记它的内容**，
   * 也不记查询串以外的任何请求体。
   *
   * ⚠️ 注意覆盖范围：本 shim 只监听 127.0.0.1:8090，所以它只能记录**打到它自己**的
   * 请求。如果那个 401 是别的组件直接打 8082 造成的，这里看不到 —— 那种情况需要把
   * 那个组件改为指向本 shim，或在 8082 前另设一层代理。
   */
  const REQUEST_LOG_LIMIT = 200;
  const requestLog = [];
  /** 记一条请求。`patch` 用于落响应到达后的状态码。 */
  function logRequest(patch, create) {
    if (create !== undefined) {
      requestLog.push(create);
      if (requestLog.length > REQUEST_LOG_LIMIT) requestLog.splice(0, requestLog.length - REQUEST_LOG_LIMIT);
      return requestLog[requestLog.length - 1];
    }
    if (patch !== undefined && requestLog.length > 0) Object.assign(requestLog[requestLog.length - 1], patch);
    return undefined;
  }
  /** 从原始请求头判定"有没有携带凭据"。绝不返回凭据本身。 */
  function authPresence(headers) {
    const raw = headers?.authorization ?? headers?.['x-api-key'];
    if (raw === undefined || raw === null) return 'none';
    const s = String(raw);
    // 只暴露形态，不暴露内容：前缀 + 长度区间。
    const scheme = /^Bearer\s/i.test(s) ? 'Bearer' : 'other';
    return `${scheme}:${s.length > 40 ? 'long' : s.length > 0 ? 'short' : 'empty'}`;
  }

  /**
   * 探测缓存。`cache.at === 0` 表示从未成功探测过；usedKey/keySource 说明产生该结果的那次探测是否带了 key。
   * `sleeping` 是数组（/shim/status 要列出来），`active` 是"真正会响应请求的那个"。
   */
  let cache = {
    at: 0, loaded: null, sleeping: [], active: null, activeState: null, all: [],
    error: null, usedKey: null, keySource: null, credentialWaitedMs: null,
  };

  /** 探测上游当前已加载模型（带 TTL 缓存）。 */
  async function detect(force) {
    const now = Date.now();
    if (!force && cache.at !== 0 && cache.error === null && now - cache.at < config.detectTtlMs) {
      return cache;
    }
    const credential = await lookupCredential(config.apiKeyEnv);
    // 等凭据期间被 dispose：不再向上游发任何请求（否则会在上游留下一次无 key 的 401）。
    if (disposed) return cache;
    const key = credential.value;
    const headers = { accept: 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    try {
      const res = await getText(`${config.upstreamBaseURL}/models`, headers, config.probeTimeoutMs);
      if (res.status === 401 || res.status === 403) {
        throw new Error(`上游鉴权失败 HTTP ${res.status}（检查凭据 ${config.apiKeyEnv}）`);
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`上游 /v1/models HTTP ${res.status}`);
      }
      const parsed = parseModels(JSON.parse(res.text));
      const rankedLoaded = rankCandidates(parsed.loaded, config.prefer);
      const rankedSleeping = rankCandidates(parsed.sleeping, config.prefer);
      const loaded = rankedLoaded[0] ?? null;
      // active = loaded 优先，否则休眠中的第一个：它才是"下一条请求真正会服务"的模型。
      const active = loaded ?? rankedSleeping[0] ?? null;
      const activeState = loaded ? 'loaded' : (rankedSleeping.length > 0 ? 'sleeping' : null);
      cache = {
        at: now, loaded, sleeping: rankedSleeping, active, activeState,
        all: parsed.all, error: null,
        usedKey: Boolean(key), keySource: credential.source, credentialWaitedMs: credential.waitedMs,
      };
      state.upstreamReachable = true;
      state.probeError = null;
      state.loaded = loaded === null ? null : { id: loaded.id, aliases: loaded.aliases ?? [] };
      state.sleeping = rankedSleeping.map((m) => ({ id: m.id, aliases: m.aliases ?? [] }));
      state.active = active === null ? null : { id: active.id, aliases: active.aliases ?? [] };
      state.activeState = activeState;
      state.candidates = rankCandidates(parsed.all, config.prefer)
        .map((m) => ({ id: m.id, status: String(m?.status?.value ?? 'unknown') }));
      state.lastDetectedAt = new Date().toISOString();
    } catch (error) {
      const detail = redactCredential(String((error && error.message) || error), key);
      // 失败时保留上一次的候选清单，避免诊断面突然空掉。
      cache = {
        at: now, loaded: null, sleeping: [], active: null, activeState: null, all: cache.all,
        error: detail,
        usedKey: Boolean(key), keySource: credential.source, credentialWaitedMs: credential.waitedMs,
      };
      state.upstreamReachable = false;
      state.probeError = detail;
      state.loaded = null;
      state.sleeping = [];
      state.active = null;
      state.activeState = null;
    }
    return cache;
  }

  /** 累计 token（来源：SSE 末尾的 usage，或非流式 JSON 的 usage）。 */
  function addUsage(modelId, usage) {
    if (usage === null || typeof usage !== 'object') return;
    const prompt = Number(usage.prompt_tokens);
    const completion = Number(usage.completion_tokens);
    if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return;
    const key = String(modelId || 'unknown');
    const bucket = state.tokens[key]
      ?? (state.tokens[key] = { calls: 0, promptTokens: 0, completionTokens: 0, cachedPromptTokens: 0 });
    bucket.calls += 1;
    if (Number.isFinite(prompt)) bucket.promptTokens += prompt;
    if (Number.isFinite(completion)) bucket.completionTokens += completion;
    const cached = Number(usage?.prompt_tokens_details?.cached_tokens);
    if (Number.isFinite(cached)) bucket.cachedPromptTokens += cached;
  }

  function sendJson(res, status, payload) {
    const body = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(body.length),
      'cache-control': 'no-store',
    });
    res.end(body);
  }

  async function sendDiagnostic(res, payload) {
    const key = await resolveCredential(config.apiKeyEnv);
    if (!disposed && !res.destroyed) sendJson(res, 200, redactCredential(payload, key));
  }

  /** OpenAI 风格错误体。**绝不回显 Authorization 或上游原始错误体。** */
  function sendError(res, status, message, code) {
    sendJson(res, status, {
      error: { message, type: 'invalid_request_error', code: code ?? String(status) },
    });
  }

  /** 收集请求体（带上限，防畸形请求吃内存）。 */
  function readBody(req, limitBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > limitBytes) {
          reject(new Error(`请求体超过上限 ${limitBytes} 字节`));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  function usageMonitor(onUsage) {
    const decoder = new StringDecoder('utf8');
    let pending = '';

    function inspectLine(line) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (payload === '' || payload === '[DONE]') return;
      try {
        const parsed = JSON.parse(payload);
        if (parsed?.usage) onUsage(parsed?.model, parsed.usage);
      } catch {
        // Ignore non-JSON SSE data; the original bytes still pass through.
      }
    }

    return new Transform({
      transform(chunk, _encoding, callback) {
        try {
          pending += decoder.write(chunk);
          let newline = pending.indexOf('\n');
          while (newline !== -1) {
            inspectLine(pending.slice(0, newline));
            pending = pending.slice(newline + 1);
            newline = pending.indexOf('\n');
          }
          if (pending.length > (1 << 20)) pending = pending.slice(-4096);
          callback(null, chunk);
        } catch (error) {
          callback(error);
        }
      },
      flush(callback) {
        try {
          pending += decoder.end();
          if (pending) inspectLine(pending);
          callback();
        } catch (error) {
          callback(error);
        }
      },
    });
  }

  /**
   * 转发到上游并把响应（含 SSE）管道回去。
   * **流式路径绝不 buffer 整个响应** —— 否则 DSH 的逐 token 渲染与首字节延迟全毁。
   * body 由调用方读好后传入，保证同一个请求体只读一次。
   *
   * @param {any} req 客户端请求（只用 method/url/headers）
   * @param {any} res
   * @param {Buffer|null} body 已读出的请求体；GET 时为 null
   * @param {string|null} modelOverride 要写进 body 的 model；null = 不改写
   */
  async function forward(req, res, body, modelOverride) {
    const key = await resolveCredential(config.apiKeyEnv);
    // 等凭据期间被 dispose：别再向上游发请求（连接此时已被 closeAllConnections 断开）。
    if (disposed) {
      res.destroy();
      return;
    }
    const upstream = new URL(config.upstreamBaseURL);
    const headers = forwardHeaders(req.headers, upstream.host);
    if (key) headers.authorization = `Bearer ${key}`;

    let outgoing = body;
    let wireModel = modelOverride;
    if (body !== null && body.length > 0) {
      try {
        const parsed = JSON.parse(body.toString('utf8'));
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (modelOverride !== null) parsed.model = modelOverride;
          else if (typeof parsed.model === 'string') wireModel = parsed.model;
          // 请求上游在流式响应末尾附带 usage —— 本地 token 计量的唯一零侵入办法。
          if (parsed.stream === true && parsed.stream_options === undefined) {
            parsed.stream_options = { include_usage: true };
          }
          outgoing = Buffer.from(JSON.stringify(parsed), 'utf8');
        }
      } catch {
        // 非 JSON 体原样透传，让上游决定怎么报错。
      }
    }
    if (outgoing !== null) headers['content-length'] = String(outgoing.length);

    // upstream base 已含 /v1（如 http://127.0.0.1:8082/v1），客户端路径是
    // /v1/chat/completions → 去掉一个 /v1 前缀再拼，目标是 /v1/chat/completions。
    const suffix = String(req.url ?? '/').replace(/^\/v1(?=\/|$)/, '');
    const target = new URL(config.upstreamBaseURL + suffix);
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      const upstreamReq = send(target, { method: req.method, headers }, (upstreamRes) => {
        const contentType = String(upstreamRes.headers['content-type'] ?? '');
        const streaming = contentType.includes('text/event-stream');
        if (streaming) state.sseStreams += 1;
        res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders(upstreamRes.headers, streaming));

        if (!streaming) {
          const chunks = [];
          upstreamRes.on('data', (chunk) => chunks.push(chunk));
          upstreamRes.on('end', () => {
            const raw = Buffer.concat(chunks);
            const status = upstreamRes.statusCode ?? 0;
            if (status >= 200 && status < 300) {
              try {
                const parsed = JSON.parse(raw.toString('utf8'));
                addUsage(wireModel ?? parsed?.model, parsed?.usage);
              } catch { /* 忽略解析失败 */ }
            }
            res.end(raw);
            done();
          });
          upstreamRes.on('error', () => { res.end(); done(); });
          return;
        }

        pipeline(
          upstreamRes,
          usageMonitor((model, usage) => addUsage(wireModel ?? model, usage)),
          res,
          () => done(),
        );
      });

      upstreamReq.setTimeout(config.timeoutMs, () => {
        upstreamReq.destroy(new Error(`上游超时 ${config.timeoutMs}ms`));
      });
      upstreamReq.on('error', (error) => {
        const detail = String((error && error.message) || error);
        state.failedRequests += 1;
        if (res.headersSent) res.end();
        else sendError(res, 502, `local-llm-shim: 上游不可达（${config.upstreamBaseURL}）：${detail}`, 'upstream_unreachable');
        done();
      });

      // 客户端断开 → 立刻掐掉上游，避免本地算力白烧。
      req.on('aborted', () => upstreamReq.destroy(new Error('client aborted')));
      res.on('close', () => {
        if (!res.writableEnded) upstreamReq.destroy(new Error('client closed'));
      });

      upstreamReq.end(outgoing === null || outgoing.length === 0 ? undefined : outgoing);
    });
  }

  /** 请求入口。 */
  async function handle(req, res) {
    const path = String(req.url ?? '/').split('?')[0];

    // 诊断面自身的请求也记录（但用短路径，避免日志把 /shim/* 刷满）。
    const isDiag = path.startsWith('/shim/');
    logRequest(undefined, {
      at: new Date().toISOString(),
      method: req.method ?? '?',
      path,
      query: String(req.url ?? '').includes('?') ? '[redacted]' : '',
      auth: authPresence(req.headers),
      userAgent: typeof req.headers?.['user-agent'] === 'string' ? String(req.headers['user-agent']).slice(0, 80) : '',
      status: null,
      note: isDiag ? 'diagnostics' : '',
    });
    // 响应结束时回填状态码。
    const originalWriteHead = res.writeHead.bind(res);
    res.writeHead = function patchedWriteHead(statusCode, ...rest) {
      logRequest({ status: statusCode });
      return originalWriteHead(statusCode, ...rest);
    };

    // ── 诊断面（非 OpenAI 协议，独立路径） ──────────────────────────
    if (path === '/shim/status') {
      const probe = await detect(false);
      const active = probe.active ?? null;
      await sendDiagnostic(res, {
        ...state,
        // 向后兼容：旧消费者把 resolvedModel 当「当前会服务请求的模型」。
        // 现在它就是 active（loaded 优先，其次 sleeping）—— 比只报 loaded 更正确：
        // sleeping 时下一条请求也会由它服务（只是要等唤醒）。
        resolvedModel: active === null ? null : active.id,
        activeState: probe.activeState ?? null,
        loadedState: probe.loaded === null ? null : 'loaded',
        policy: config.policy,
        probeCacheAgeMs: cache.at === 0 ? null : Date.now() - cache.at,
        // 只带最近 30 条，避免 /shim/status 变大；完整日志在 /shim/requests。
        recentRequests: requestLog.slice(-30),
      });
      return;
    }
    if (path === '/shim/requests') {
      await sendDiagnostic(res, {
        total: requestLog.length,
        limit: REQUEST_LOG_LIMIT,
        entries: requestLog,
      });
      return;
    }
    if (path === '/shim/probe') {
      const probe = await detect(true);
      const asRef = (m) => (m === null || m === undefined ? null : { id: m.id, aliases: m.aliases ?? [] });
      await sendDiagnostic(res, {
        ok: cache.error === null,
        error: cache.error,
        loaded: asRef(probe.loaded),
        sleeping: (probe.sleeping ?? []).map(asRef),
        active: asRef(probe.active),
        activeState: probe.activeState ?? null,
        policy: config.policy,
        candidates: state.candidates,
      });
      return;
    }

    // 当前 active 模型的**真实上下文窗口** —— DSH 侧动态预算的唯一真源。
    // 读不到就回退 fallbackContextWindow（永不 5xx），让调用方总能继续。
    //
    // ⚠️ 用 active 而不是 loaded：模型处于 sleeping 时权重已释放，但
    // `status.args` 里的 `--ctx-size` 仍在，所以窗口照样读得出来。若这里退回
    // loaded，DSH 的 capacityProbe 在休眠期就会拿不到窗口而回退到声明值。
    if (path === '/shim/context') {
      const probe = await detect(false);
      const active = probe.active ?? null;
      const activeState = probe.activeState ?? null;
      const kind = active === null ? 'none' : capacityKind(active);
      const measured = kind === 'none' ? undefined : capacityOf(active);
      const fallback = config.fallbackContextWindow;
      await sendDiagnostic(res, {
        // loaded 保留严格语义（向后兼容）；active 是"真正会服务请求"的那个。
        loaded: probe.loaded === null ? null : { id: probe.loaded.id, aliases: probe.loaded.aliases ?? [] },
        active: active === null ? null : { id: active.id, aliases: active.aliases ?? [] },
        activeState,
        contextWindow: measured ?? fallback,
        // upstream = 实际加载的窗口（可直接采用）；training-limit = 只有模型的训练上限，
        // 不可信，调用方应忽略并沿用自身配置；fallback = 完全读不到。
        source: active === null
          ? 'no-loaded-model'
          : kind === 'effective' ? 'upstream' : kind === 'training-limit' ? 'training-limit' : 'fallback',
        fallbackContextWindow: fallback,
        probeError: cache.error,
        probeCacheAgeMs: cache.at === 0 ? null : Date.now() - cache.at,
        at: Date.now(),
      });
      return;
    }

    // ── /v1/models：原样透传上游列表（DSH 的"拉取可用模型"会用到） ──
    if (path === '/v1/models' && (req.method === 'GET' || req.method === 'HEAD')) {
      const key = await resolveCredential(config.apiKeyEnv);
      if (disposed) {
        res.destroy();
        return;
      }
      const headers = { accept: 'application/json' };
      if (key) headers.authorization = `Bearer ${key}`;
      try {
        const upstreamRes = await getText(`${config.upstreamBaseURL}/models`, headers, 15000);
        let payload;
        try {
          payload = redactCredential(JSON.parse(upstreamRes.text), key);
        } catch {
          sendError(res, 502, 'local-llm-shim: invalid JSON from upstream model list', 'invalid_upstream_json');
          return;
        }
        const buf = Buffer.from(JSON.stringify(payload), 'utf8');
        res.writeHead(upstreamRes.status, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': String(buf.length),
          'cache-control': 'no-store',
        });
        res.end(buf);
      } catch (error) {
        sendError(res, 502, `local-llm-shim: 拉取上游模型列表失败：${String((error && error.message) || error)}`, 'upstream_unreachable');
      }
      return;
    }

    // ── 其余全部按 OpenAI 兼容面转发 ────────────────────────────────
    state.requests += 1;

    let body = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try {
        body = await readBody(req, config.maxBodyBytes);
      } catch (error) {
        state.failedRequests += 1;
        sendError(res, 413, `local-llm-shim: ${String((error && error.message) || error)}`, 'body_too_large');
        return;
      }
    }

    let requested;
    if (body !== null && body.length > 0) {
      try {
        const parsed = JSON.parse(body.toString('utf8'));
        if (typeof parsed?.model === 'string') requested = parsed.model;
      } catch { /* 非 JSON 体：交给上游报错 */ }
    }

    const probe = await detect(false);
    const decision = decideRoute(requested, probe, config);
    state.lastDecision = {
      at: new Date().toISOString(),
      path,
      requested: requested ?? null,
      mode: decision.mode,
      resolved: decision.model,
      note: decision.note,
    };

    if (decision.model === null) {
      state.rejected += 1;
      sendError(
        res,
        503,
        `local-llm-shim: 无法解析目标模型 —— ${decision.note}。`
        + `请确认本机 llama.cpp router 在 ${config.upstreamBaseURL} 运行；`
        + '用 /shim/status 看 candidates（全是 unloaded 时，把请求的 model 写成具体 preset id '
        + '即可由 router 自动加载；auto 别名需要至少一个 loaded 或 sleeping 模型才解析得出目标）。',
        'no_loaded_model',
      );
      return;
    }

    // 只有"我们决定改写"的模式才替换 body 里的 model。
    // 保持原样的：as-is-loaded / as-is-sleeping / strict-passthrough /
    //              unknown-model-passthrough / autoload-passthrough
    // （后两者的 body 里本来就有显式 model，不能再动 —— router 要靠它选目标）。
    const override = (decision.mode === 'auto-empty' || decision.mode === 'auto-alias'
      || decision.mode === 'auto-wake-sleeping' || decision.mode === 'rewritten-unloaded')
      ? decision.model
      : null;
    if (override === null) state.forwardedAsIs += 1;
    else state.rewritten += 1;

    await forward(req, res, body, override);
  }

  /**
   * 激活即做的首次探测：预热缓存，并把「这次探测带没带 key、key 从哪来、等了多久」留成一行日志
   * 和 `/shim/status.startupProbe`。上游启用 --api-key 时，无 key 的探测会在其窗口记一次
   * `unauthorized: Invalid API Key`；有了这行，就能区分「shim 自己发的」与「别的组件发的」。
   * 绝不抛出；日志里只出现环境变量名，不出现任何凭据内容。
   */
  async function startupProbe() {
    try {
      const probe = await detect(true);
      if (disposed) return;
      const keyed = probe.usedKey === true;
      const waited = probe.credentialWaitedMs ?? 0;
      state.startupProbe = {
        at: new Date().toISOString(),
        ok: probe.error === null,
        error: probe.error,
        usedKey: keyed,
        keySource: probe.keySource,
        credentialWaitedMs: probe.credentialWaitedMs,
        credentialsReadyAfterMs: credentialGate.readyAfterMs,
      };
      let keyNote;
      if (keyed) {
        keyNote = probe.keySource === 'service'
          ? `key 来自 credentials 服务${waited > 0 ? `（等其就绪 ${waited}ms）` : ''}`
          : 'key 来自进程环境变量';
      } else if (credentialGate.readyAfterMs !== null) {
        keyNote = `⚠ 未带 key（credentials 服务已就绪但没有 ${config.apiKeyEnv}，环境变量也没有；上游若启用 --api-key 会记一次 401）`;
      } else if (credentialGate.waitMs > 0) {
        keyNote = `⚠ 未带 key（credentials 服务在 ${credentialGate.waitMs}ms 内未就绪，环境变量 ${config.apiKeyEnv} 也没有；上游若启用 --api-key 会记一次 401）`;
      } else {
        keyNote = `⚠ 未带 key（credentialWaitMs=0 不等 credentials 服务，环境变量 ${config.apiKeyEnv} 也没有；上游若启用 --api-key 会记一次 401）`;
      }
      console.log(probe.error === null
        ? `[local-llm-shim] 首次探测 OK：${probe.loaded ? '已加载模型' : '未加载模型'}；${keyNote}`
        : `[local-llm-shim] 首次探测失败：${probe.error}；${keyNote}`);
    } catch (error) {
      console.error(`[local-llm-shim] 首次探测异常：${String((error && error.message) || error)}`);
    }
  }

  // server 在使用前创建（handle 已提升为函数声明，安全）。
  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      state.failedRequests += 1;
      const detail = String((error && error.message) || error);
      if (res.headersSent) res.end();
      else sendError(res, 500, `local-llm-shim: 内部错误：${detail}`, 'shim_internal');
    });
  });

  /* ─────────────────────────── 生命周期 ─────────────────────────── */

  // 所有副作用都属于本 fiber：stop/update/undefine 时 disposer 释放监听。
  ctx.effect(() => {
    const onError = (error) => {
      state.listening = false;
      state.listenError = String((error && error.message) || error);
      console.error(`[local-llm-shim] 监听 ${config.host}:${config.port} 失败：${state.listenError}`);
    };
    const onClientError = (_error, socket) => {
      if (socket && !socket.destroyed) socket.destroy();
    };

    disposed = false;
    server.on('error', onError);
    server.on('clientError', onClientError);

    // 激活即监听：必须早于任何 agent 的首次模型调用，否则 pi-ai 会 ECONNREFUSED。
    // 绑定失败**不抛出**（避免整棵树加载失败把 DSH 拖下水），只把原因留在
    // /shim/status 与日志里；此时下游会连不上，报错是可读的。
    try {
      server.listen(config.port, config.host, () => {
        state.listening = true;
        state.listenError = null;
        console.log(
          `[local-llm-shim] 监听 http://${config.host}:${config.port}/v1 → 上游 ${config.upstreamBaseURL}`
          + `（policy=${config.policy}，autoAliases=${config.autoAliases.join('/')}）`,
        );
      });
    } catch (error) {
      onError(error);
    }

    void startupProbe();

    return () => {
      disposed = true;
      state.listening = false;
      server.removeListener('error', onError);
      server.removeListener('clientError', onClientError);
      try {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      } catch { /* 旧版本 node 没有该方法 */ }
      try {
        server.close();
      } catch { /* 已关闭 */ }
    };
  }, 'local-llm-shim: listen and detect');
}

/* ─────────── 请求头处理（纯函数，导出便于单测） ─────────── */

/** 客户端请求头 → 上游请求头：仅透传安全元数据，不接收客户端凭据。 */
function forwardHeaders(headers, upstreamHost) {
  const out = {};
  const allowed = new Set(['accept', 'content-type', 'user-agent', 'x-request-id']);
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (!allowed.has(lower)) continue;
    out[key] = value;
  }
  out.host = upstreamHost;
  // 强制 identity：我们逐块解析 SSE 行，不做 content-encoding 解压；
  // 让上游压缩会让 usage 嗅探失效。
  out['accept-encoding'] = 'identity';
  return out;
}

/**
 * 上游响应头 → 客户端响应头：丢 hop-by-hop 与长度
 * （流式由 node 分块；非流式我们整块写出，node 会自己算）。
 */
function responseHeaders(headers, streaming) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === 'connection' || lower === 'transfer-encoding' || lower === 'content-length'
      || lower === 'keep-alive' || lower === 'content-encoding') continue;
    out[key] = value;
  }
  if (streaming) {
    out['cache-control'] = 'no-cache, no-transform';
    out['x-accel-buffering'] = 'no';
  }
  return out;
}

export { forwardHeaders, responseHeaders };
