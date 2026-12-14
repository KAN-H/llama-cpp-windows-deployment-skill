/**
 * Metrics collector (T08).
 *
 * Reads llama-server `/props`, `/v1/models` (model status + args) and the
 * Prometheus `/metrics` endpoint, folds response `timings` into one record
 * matching spec §5.4, and hashes the effective parameters. Every upstream
 * call degrades to "no data" instead of throwing: the server may be down,
 * keyed, or an older build with a different metric prefix.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { spawnCapture } from '../procs.js';
import { parsePrometheus, summarizePrometheus } from './prometheus.js';

export const SOURCES = ['panel', 'standalone', 'cli', 'probe'];

const NON_PARAM_KEYS = new Set([
  'model', 'alias', 'host', 'port', 'models-preset', 'api-key', 'api-keys',
  'log-file', 'log-verbosity', 'metrics',
]);

function round(value, digits = 3) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toFinite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function firstNumber(candidates) {
  for (const value of candidates) {
    if (Number.isFinite(Number(value)) && value !== null && value !== undefined && value !== '') return Number(value);
  }
  return null;
}

/** Deterministic JSON: object keys sorted recursively. */
export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
  return out;
}

/** `sha256:<hex>` over the canonical effective parameters. */
export function hashParams(params) {
  const source = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  const canonical = canonicalize(source);
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`;
}

/** Drop transport-only flags so port/host/log switches never change the hash. */
export function pickEffectiveParams(params) {
  const out = {};
  if (!params || typeof params !== 'object') return out;
  for (const key of Object.keys(params)) {
    if (NON_PARAM_KEYS.has(key)) continue;
    out[key] = params[key];
  }
  return out;
}

function parseScalar(raw) {
  const text = String(raw);
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  if (text === 'true') return true;
  if (text === 'false') return false;
  return text;
}

/** Parse llama-server CLI args from `/v1/models` status.args. */
export function parseArgsParams(args) {
  const out = {};
  const list = Array.isArray(args) ? args.map(String) : [];
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i];
    if (!arg.startsWith('-')) continue;
    const key = arg.replace(/^--?/, '');
    if (!key) continue;
    const next = list[i + 1];
    if (next !== undefined && !/^--?[A-Za-z]/.test(next)) {
      out[key] = parseScalar(next);
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return pickEffectiveParams(out);
}

export function normalizeHw(hw) {
  const source = hw && typeof hw === 'object' ? hw : {};
  const gpuObj = source.gpu && typeof source.gpu === 'object' ? source.gpu : null;
  const cpuObj = source.cpu && typeof source.cpu === 'object' ? source.cpu : null;
  return {
    gpu: typeof source.gpu === 'string' ? source.gpu : (gpuObj?.name ?? null),
    driver: source.driver ?? gpuObj?.driver ?? null,
    cpu: typeof source.cpu === 'string' ? source.cpu : (cpuObj?.model ?? null),
    ramGiB: round(toFinite(source.ramGiB ?? source.memoryGiB)),
  };
}

function normalizeLiveModel(item) {
  const statusObj = item && typeof item.status === 'object' && item.status ? item.status : null;
  const rawStatus = statusObj && typeof statusObj.value === 'string'
    ? statusObj.value
    : (typeof item?.status === 'string' ? item.status : 'unknown');
  const status = String(rawStatus || 'unknown').trim().toLowerCase() || 'unknown';
  const args = Array.isArray(statusObj?.args) ? statusObj.args.map(String) : [];
  return {
    id: String(item?.id ?? ''),
    aliases: Array.isArray(item?.aliases) ? item.aliases.slice(0, 8).map(String) : [],
    status,
    loaded: status === 'loaded',
    sleeping: status === 'sleeping',
    params: parseArgsParams(args),
  };
}

async function readResponseText(response) {
  try {
    if (response && typeof response.text === 'function') return await response.text();
    if (response && typeof response.json === 'function') return JSON.stringify(await response.json());
  } catch {
    return '';
  }
  return '';
}

/**
 * Probe the live router. Never throws.
 *
 * @param {{ routerBase?: string, apiKey?: string, fetchImpl?: Function, timeoutMs?: number }} [options]
 */
export async function collectLiveMetrics(options = {}) {
  const {
    routerBase = '',
    apiKey,
    fetchImpl = (typeof fetch === 'function' ? fetch : null),
    timeoutMs = 4000,
  } = options;
  const base = String(routerBase || '').replace(/\/+$/, '');
  const result = {
    ok: true,
    unavailable: true,
    at: new Date().toISOString(),
    base: base || null,
    sources: { props: false, models: false, metrics: false },
    props: null,
    model: null,
    params: null,
    prometheus: null,
    errors: {},
  };
  if (!base || typeof fetchImpl !== 'function') {
    result.errors.transport = 'routerBase or fetch unavailable';
    return result;
  }
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  const request = async (pathname) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(200, Number(timeoutMs) || 4000));
    try {
      const response = await fetchImpl(base + pathname, { method: 'GET', headers, signal: controller.signal });
      const status = Number(response?.status ?? 0);
      if (response?.ok === false || status >= 400) {
        return { ok: false, status, error: `HTTP ${status || 'error'}` };
      }
      const text = await readResponseText(response);
      return { ok: true, status, text };
    } catch (error) {
      const message = error?.name === 'AbortError' ? 'timeout' : String(error?.message ?? error);
      return { ok: false, status: 0, error: message };
    } finally {
      clearTimeout(timer);
    }
  };

  const propsResponse = await request('/props');
  if (propsResponse.ok) {
    try {
      const json = JSON.parse(propsResponse.text);
      result.props = {
        model_alias: json?.model_alias ?? null,
        model_path: json?.model_path ?? null,
        build_info: json?.build_info ?? null,
        n_ctx: toFinite(json?.n_ctx ?? json?.default_generation_settings?.n_ctx),
        total_slots: toFinite(json?.total_slots),
        is_sleeping: json?.is_sleeping === true,
      };
      result.sources.props = true;
    } catch {
      result.errors.props = 'invalid JSON';
    }
  } else {
    result.errors.props = propsResponse.error;
  }

  const modelsResponse = await request('/v1/models');
  if (modelsResponse.ok) {
    try {
      const json = JSON.parse(modelsResponse.text);
      const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
      const models = list.map(normalizeLiveModel).filter((item) => item.id);
      const loaded = models.find((item) => item.loaded) || null;
      const sleeping = models.find((item) => item.sleeping) || null;
      const active = loaded || sleeping || null;
      result.model = {
        activeId: active ? active.id : null,
        activeState: loaded ? 'loaded' : sleeping ? 'sleeping' : null,
        models: models.map(({ id, aliases, status, loaded: isLoaded, sleeping: isSleeping }) => ({
          id, aliases, status, loaded: isLoaded, sleeping: isSleeping,
        })),
      };
      result.sources.models = true;
      if (active) result.params = active.params;
    } catch {
      result.errors.models = 'invalid JSON';
    }
  } else {
    result.errors.models = modelsResponse.error;
  }

  const metricsResponse = await request('/metrics');
  if (metricsResponse.ok) {
    try {
      result.prometheus = summarizePrometheus(parsePrometheus(metricsResponse.text));
      result.sources.metrics = true;
    } catch (error) {
      result.errors.metrics = String(error?.message ?? error);
    }
  } else {
    result.errors.metrics = metricsResponse.error;
  }

  result.unavailable = !(result.sources.props || result.sources.models || result.sources.metrics);
  return result;
}

/**
 * Build one record in the spec §5.4 shape.
 *
 * @param {{
 *   now?: Date, live?: object|null, timings?: object|null, usage?: object|null,
 *   model?: string, build?: string, params?: object, hw?: object, source?: string,
 *   note?: string, negative?: boolean, overrides?: object|null,
 * }} input
 */
export function buildMetricsRecord(input = {}) {
  const {
    now = new Date(),
    live = null,
    timings = null,
    model,
    build,
    params,
    hw,
    source = 'probe',
    note = '',
    negative = false,
    overrides = null,
  } = input;
  const props = live && live.props ? live.props : null;
  const liveModel = live && live.model ? live.model : null;
  const liveParams = live && live.params ? live.params : null;
  const effective = pickEffectiveParams(params && typeof params === 'object' ? params : (liveParams || {}));
  const timingsObj = timings && typeof timings === 'object' ? timings : {};
  const prometheus = live && live.prometheus ? live.prometheus : null;
  const system = live && live.system ? live.system : null;

  const ctx = firstNumber([
    effective['ctx-size'],
    props?.n_ctx,
    props?.default_generation_settings?.n_ctx,
  ]);
  const kvK = effective['cache-type-k'] ?? null;
  const kvV = effective['cache-type-v'] ?? null;
  const nCpuMoe = toFinite(effective['n-cpu-moe']);
  const draftMax = toFinite(effective['draft-max']);
  const draftType = effective['draft-mtp'] ? 'draft-mtp'
    : ((effective['draft-model'] || effective['md']) ? 'draft-model' : null);

  const draftN = toFinite(timingsObj.draft_n);
  const draftAccepted = toFinite(timingsObj.draft_n_accepted);
  const draftAcceptance = round(
    draftN !== null && draftN > 0 && draftAccepted !== null
      ? draftAccepted / draftN
      : (prometheus ? prometheus.draftAcceptance : null),
  );

  const metrics = {
    decodeTps: round(firstNumber([timingsObj.predicted_per_second, prometheus?.predictedTokensPerSecond])),
    prefillTps: round(firstNumber([timingsObj.prompt_per_second, prometheus?.promptTokensPerSecond])),
    vramMiB: round(firstNumber([system?.vramMiB])),
    commitGiB: round(firstNumber([system?.commitGiB])),
    draftAcceptance,
  };

  const paramsForName = effective;
  const fallbackModel = paramsForName.alias
    || (paramsForName.model ? path.basename(String(paramsForName.model), '.gguf') : null)
    || liveModel?.activeId
    || props?.model_alias
    || 'unknown';
  const record = {
    ts: now instanceof Date ? now.toISOString() : new Date(now).toISOString(),
    model: String(model || props?.model_alias || fallbackModel),
    paramsHash: hashParams(effective),
    build: build ? String(build) : (props?.build_info ? String(props.build_info) : null),
    hw: normalizeHw(hw),
    ctx,
    kv: kvK || kvV ? `${kvK ?? '?'}/${kvV ?? '?'}` : null,
    nCpuMoe,
    mtp: { type: draftType, nMax: draftMax },
    metrics,
    source: SOURCES.includes(source) ? source : 'probe',
    note: note ? String(note).slice(0, 500) : '',
    negative: negative === true,
  };
  if (overrides && overrides.ok === true && overrides.found === true && Array.isArray(overrides.measured) && overrides.measured.length) {
    record.measured = {
      source: 'preset-overrides.json',
      nCpuMoe,
      tps: overrides.matchedTps ?? null,
      points: overrides.measured.length,
    };
  }
  return record;
}

/**
 * Best-effort system usage while a model is loaded: GPU memory of
 * llama-server processes (nvidia-smi) and Windows commit size (PowerShell).
 * Any failure leaves the field null.
 */
export async function probeSystemUsage(options = {}) {
  const {
    run = spawnCapture,
    timeoutMs = 5000,
    platform = process.platform,
  } = options;
  const out = { ok: true, vramMiB: null, commitGiB: null, errors: {} };
  try {
    const result = await run('nvidia-smi', [
      '--query-compute-apps=pid,process_name,used_memory',
      '--format=csv,noheader,nounits',
    ], timeoutMs);
    if (result && result.status === 0) {
      let sum = 0;
      let seen = false;
      for (const line of String(result.stdout || '').split(/\r?\n/)) {
        const parts = line.split(',').map((part) => part.trim());
        if (parts.length < 3) continue;
        if (!/llama-server/i.test(parts[1])) continue;
        const memory = Number(parts[2]);
        if (Number.isFinite(memory)) {
          sum += memory;
          seen = true;
        }
      }
      if (seen) out.vramMiB = Math.round(sum);
    } else if (result) {
      out.errors.vram = String(result.stderr || '').split(/\r?\n/).find((line) => line.trim()) || `nvidia-smi exit ${result.status}`;
    }
  } catch (error) {
    out.errors.vram = String(error?.message ?? error);
  }
  if (platform === 'win32') {
    try {
      const result = await run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-Process -Name 'llama-server' -ErrorAction SilentlyContinue | Measure-Object -Property PrivateMemorySize64 -Sum).Sum",
      ], timeoutMs);
      const bytes = Number(String(result?.stdout || '').trim());
      if (result && result.status === 0 && Number.isFinite(bytes) && bytes > 0) {
        out.commitGiB = round(bytes / 1024 ** 3, 2);
      }
    } catch (error) {
      out.errors.commit = String(error?.message ?? error);
    }
  }
  return out;
}
