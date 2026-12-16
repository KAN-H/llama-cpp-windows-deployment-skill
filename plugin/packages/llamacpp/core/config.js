/**
 * Configuration normalization, host-agnostic.
 *
 * A wrong value must degrade to a readable default instead of failing the
 * plugin: this runs before any DSH context exists, so there is nowhere to
 * report a schema error. Anything that could silently disarm a safety switch
 * (truthy strings, bad ports) is normalized here, not at the call site.
 */

const DEFAULT_PORTS = { gemma4: 8080, embed: 8081, router: 8082, qwen: 8084, cpu: 8086 };
const DEFAULT_ENTRY = 'launcher/llama_hub.py';
const DEFAULT_ROUTER = 'http://127.0.0.1:8082';
const DEFAULT_SHIM = 'http://127.0.0.1:8090/shim/status';
const DEFAULT_KEY_ENV = 'LOCAL_LLM_8082_API_KEY';

const MIN_TIMEOUT = 5000;
const MIN_OUTPUT = 4000;

function clampInt(value, fallback, min, max) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function str(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/^["']|["']$/g, '');
  return trimmed || fallback;
}

function validPort(value, fallback) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 && n < 65536 ? n : fallback;
}

/**
 * @param {Record<string, unknown>} [config]
 * @returns {object} normalized config; never throws
 */
export function normalizeConfig(config) {
  const raw = config && typeof config === 'object' ? config : {};
  const rawPorts = raw.ports && typeof raw.ports === 'object' ? raw.ports : {};
  const ports = { ...DEFAULT_PORTS };
  for (const key of Object.keys(DEFAULT_PORTS)) {
    ports[key] = validPort(rawPorts[key], DEFAULT_PORTS[key]);
  }

  return {
    launcherRoot: str(raw.launcherRoot),
    entryScript: str(raw.entryScript, DEFAULT_ENTRY),
    pythonPath: str(raw.pythonPath),
    routerBase: str(raw.routerBase, DEFAULT_ROUTER).replace(/\/+$/, ''),
    shimStatusUrl: typeof raw.shimStatusUrl === 'string' && raw.shimStatusUrl.trim() === ''
      ? ''
      : str(raw.shimStatusUrl, DEFAULT_SHIM),
    ports,
    // Strict identity: a stray "true" string must not enable spawning or writes.
    allowLaunch: raw.allowLaunch === true,
    allowLauncherWrites: raw.allowLauncherWrites === true,
    routerApiKeyEnv: str(raw.routerApiKeyEnv, DEFAULT_KEY_ENV),
    routerApiKey: str(raw.routerApiKey),
    timeoutMs: clampInt(raw.timeoutMs, 60000, MIN_TIMEOUT, 600000),
    maxOutputChars: clampInt(raw.maxOutputChars, 16000, MIN_OUTPUT, 4_000_000),
    logFiles: Array.isArray(raw.logFiles) ? raw.logFiles.filter((f) => typeof f === 'string' && f.trim()) : [],
    logPath: str(raw.logPath),
    userDataDir: str(raw.userDataDir),
    profilePath: str(raw.profilePath),
  };
}
